// A generic key-value store in local SQLite files: one table, kv_store
// (namespace, key, value JSON, updated_at), reached through the host Python
// sqlite3 module like the other local backends. It holds no knowledge of what
// a namespace or key means; each caller names its own file, label, timeout and
// advice for a killed write.
//
// Multi-device mode (#318, stage 1): when `device_id` is supplied, every write
// goes ONLY to `<dir>/<stem>/<device_id>.db` (one writer per file, never
// touching the legacy `<dir>/<stem>.db`), deletes write a tombstone row under
// the internal namespace `\x00tombstone`, and every read merges the legacy file
// (read-only) with every `*.db` in `<dir>/<stem>/` by newest `updated_at`.

import { existsSync, readdirSync, statSync } from "node:fs";
import { extname, join } from "node:path";

import { pythonDriverFile } from "../python-driver.js";
import { type PythonDriverOptions, runPythonDriver, runPythonDriverAsync } from "../python-spawn.js";
import { SYNC_GUARD_PY } from "../sync-guard.js";

const PY_HELPER = String.raw`
import datetime, hashlib, io, json, os, pathlib, re, sqlite3, sys

${SYNC_GUARD_PY}

READ_OPS = ("get", "list", "export", "dump")
TOMBSTONE_NS = "\x00tombstone"
DEVICE_ID_RE = re.compile(r"^[A-Za-z0-9_-]+$")

SCHEMA = """
CREATE TABLE IF NOT EXISTS kv_store (
  namespace TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (namespace, key)
);
CREATE INDEX IF NOT EXISTS idx_kv_prefix ON kv_store(namespace, key);
""".strip()


def now_iso():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def next_iso(prev_ts=None):
    """UTC ISO-8601 timestamp strictly greater than prev_ts (causal monotonicity across
    same-millisecond writes and clock skew between devices)."""
    now = now_iso()
    if prev_ts is None or now > prev_ts:
        return now
    try:
        dt = datetime.datetime.fromisoformat(prev_ts.replace("Z", "+00:00"))
        bumped = dt + datetime.timedelta(milliseconds=1)
        out = bumped.astimezone(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
        if out > prev_ts:
            return out
    except ValueError:
        pass
    return prev_ts + "1"


def escape_like(s):
    return s.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def tombstone_key(namespace, key):
    return namespace + "\x00" + key


def store_dir(db_path):
    return os.path.splitext(db_path)[0]


def resolve_write_path(db_path, device_id):
    if device_id:
        if not DEVICE_ID_RE.fullmatch(device_id):
            raise SystemExit("invalid device_id: %r" % (device_id,))
        return os.path.join(store_dir(db_path), device_id + ".db")
    return db_path


def read_db_paths(db_path):
    """Every existing SQLite file for this store: the legacy single file (if present)
    plus every *.db file in its per-device subfolder, sorted by name."""
    paths = []
    if os.path.isfile(db_path):
        paths.append(db_path)
    folder = store_dir(db_path)
    if os.path.isdir(folder):
        for name in sorted(os.listdir(folder)):
            if name.lower().endswith(".db"):
                full = os.path.join(folder, name)
                if os.path.isfile(full):
                    paths.append(full)
    return paths


def open_ro(db_path):
    uri = pathlib.Path(os.path.abspath(db_path)).as_uri() + "?mode=ro"
    return sqlite3.connect(uri, uri=True)


def has_kv_table(con):
    row = con.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'kv_store'"
    ).fetchone()
    return row is not None


def connect(db_path):
    d = os.path.dirname(os.path.abspath(db_path))
    if d:
        os.makedirs(d, exist_ok=True)
    con = sqlite3.connect(db_path)
    con.execute("PRAGMA journal_mode = DELETE")
    con.executescript(SCHEMA)
    return con


def other_tables(db_path):
    """True when the file holds any table but kv_store. Opens read-only and never creates."""
    if not os.path.isfile(db_path):
        return False
    con = open_ro(db_path)
    try:
        row = con.execute(
            "SELECT count(*) FROM sqlite_master WHERE type = 'table' "
            "AND name <> 'kv_store' AND substr(name, 1, 7) <> 'sqlite_'"
        ).fetchone()
        return row[0] > 0
    finally:
        con.close()


UPSERT = (
    "INSERT INTO kv_store (namespace, key, value, updated_at) VALUES (?, ?, ?, ?) "
    "ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
)


def put_live(con, namespace, key, value, ts, use_tombstones):
    con.execute(UPSERT, (namespace, key, value, ts))
    if use_tombstones:
        con.execute(
            "DELETE FROM kv_store WHERE namespace = ? AND key = ?",
            (TOMBSTONE_NS, tombstone_key(namespace, key)),
        )


def put_delete(con, namespace, key, ts, use_tombstones):
    con.execute("DELETE FROM kv_store WHERE namespace = ? AND key = ?", (namespace, key))
    if use_tombstones:
        con.execute(UPSERT, (TOMBSTONE_NS, tombstone_key(namespace, key), "", ts))


def _apply_winner(winners, key, is_tombstone, value, updated_at, source_name):
    rank = (updated_at, 1 if is_tombstone else 0, source_name)
    prev = winners.get(key)
    if prev is None or rank > prev[0]:
        winners[key] = (rank, is_tombstone, value, updated_at)


def _scan_key_con(con, source_name, namespace, key, winners):
    if not has_kv_table(con):
        return
    row = con.execute(
        "SELECT value, updated_at FROM kv_store WHERE namespace = ? AND key = ?",
        (namespace, key),
    ).fetchone()
    if row is not None:
        _apply_winner(winners, key, False, row[0], row[1], source_name)
    trow = con.execute(
        "SELECT updated_at FROM kv_store WHERE namespace = ? AND key = ?",
        (TOMBSTONE_NS, tombstone_key(namespace, key)),
    ).fetchone()
    if trow is not None:
        _apply_winner(winners, key, True, None, trow[0], source_name)


def merged_key_state(other_paths, write_con, write_name, namespace, key):
    """Returns (value_or_None, latest_updated_at_or_None) for one key across all DBs."""
    winners = {}
    for p in other_paths:
        con = open_ro(p)
        try:
            _scan_key_con(con, os.path.basename(p), namespace, key, winners)
        finally:
            con.close()
    if write_con is not None:
        _scan_key_con(write_con, write_name, namespace, key, winners)
    hit = winners.get(key)
    if hit is None:
        return None, None
    _, is_tombstone, value, updated_at = hit
    return (None if is_tombstone else value), updated_at


def _scan_namespace_con(con, source_name, namespace, prefix, winners):
    if not has_kv_table(con):
        return
    if prefix:
        rows = con.execute(
            "SELECT key, value, updated_at FROM kv_store WHERE namespace = ? AND key LIKE ? ESCAPE '\\'",
            (namespace, escape_like(prefix) + "%"),
        ).fetchall()
    else:
        rows = con.execute(
            "SELECT key, value, updated_at FROM kv_store WHERE namespace = ?",
            (namespace,),
        ).fetchall()
    for key, value, updated_at in rows:
        _apply_winner(winners, key, False, value, updated_at, source_name)
    tprefix = tombstone_key(namespace, prefix)
    trows = con.execute(
        "SELECT key, updated_at FROM kv_store WHERE namespace = ? AND key LIKE ? ESCAPE '\\'",
        (TOMBSTONE_NS, escape_like(tprefix) + "%"),
    ).fetchall()
    ns_prefix_len = len(namespace) + 1
    for tkey, updated_at in trows:
        _apply_winner(winners, tkey[ns_prefix_len:], True, None, updated_at, source_name)


def merged_namespace_state(other_paths, write_con, write_name, namespace, prefix=""):
    """Returns (live_dict, latest_ts_dict) for namespace (+ optional prefix) across all DBs."""
    winners = {}
    for p in other_paths:
        con = open_ro(p)
        try:
            _scan_namespace_con(con, os.path.basename(p), namespace, prefix, winners)
        finally:
            con.close()
    if write_con is not None:
        _scan_namespace_con(write_con, write_name, namespace, prefix, winners)
    live = {}
    latest_ts = {}
    for key, (_, is_tombstone, value, updated_at) in winners.items():
        latest_ts[key] = updated_at
        if not is_tombstone:
            live[key] = value
    return live, latest_ts


def sha256_text(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def denied(deny, key):
    return bool(deny) and key.startswith(tuple(deny))


def apply_writes(other_paths, con, write_name, writes, use_tombstones):
    """Apply sets and deletes inside an active transaction on con."""
    counts = {"sets": 0, "deletes": 0}
    seen_ts = {}
    for entry in writes:
        ns = entry["namespace"]
        key = entry["key"]
        pair = (ns, key)
        if pair in seen_ts:
            prev_ts = seen_ts[pair]
        else:
            _, prev_ts = merged_key_state(other_paths, con, write_name, ns, key)
        ts = next_iso(prev_ts)
        seen_ts[pair] = ts
        if entry["op"] == "set":
            put_live(con, ns, key, entry["value"], ts, use_tombstones)
            counts["sets"] += 1
        elif entry["op"] == "delete":
            put_delete(con, ns, key, ts, use_tombstones)
            counts["deletes"] += 1
        else:
            con.rollback()
            raise SystemExit("unknown write op: %r" % entry["op"])
    return counts


def apply_if(other_paths, con, write_name, checks, writes, use_tombstones):
    """All of the writes (sets and deletes, any namespace) land in ONE transaction, and only if every
    check still holds against the merged view: a check names (namespace, key) and either expect_sha256
    (the stored value still hashes to it) or expect_absent. BEGIN IMMEDIATE takes the write lock before
    the first read, so no other local process changes a checked key between the compare and the writes.
    A failed check rolls everything back and replies {stale: true}."""
    con.execute("BEGIN IMMEDIATE")
    for check in checks:
        val, _ = merged_key_state(other_paths, con, write_name, check["namespace"], check["key"])
        if check.get("expect_absent"):
            stale = val is not None
        else:
            stale = val is None or sha256_text(val) != check.get("expect_sha256")
        if stale:
            con.rollback()
            return {"stale": True}
    counts = apply_writes(other_paths, con, write_name, writes, use_tombstones)
    con.commit()
    return {"ok": True, **counts}


def delete_if(other_paths, con, write_name, namespace, key, expect_sha256, use_tombstones):
    """Delete a key only if its merged value still hashes to expect_sha256, in one transaction."""
    result = apply_if(
        other_paths,
        con,
        write_name,
        [{"namespace": namespace, "key": key, "expect_sha256": expect_sha256}],
        [{"op": "delete", "namespace": namespace, "key": key}],
        use_tombstones,
    )
    return {"stale": True} if result.get("stale") else {"ok": True, "deleted": True}


def set_if(other_paths, con, write_name, namespace, key, value, expect_sha256, expect_absent, use_tombstones):
    """Write only if the merged value is still the one the caller read: its
    SHA-256 matches expect_sha256, or with expect_absent the key is absent.
    BEGIN IMMEDIATE takes the write lock before the read, so a second local process
    cannot write between the compare and the write."""
    con.execute("BEGIN IMMEDIATE")
    val, prev_ts = merged_key_state(other_paths, con, write_name, namespace, key)
    if expect_absent:
        stale = val is not None
    else:
        stale = val is None or sha256_text(val) != expect_sha256
    if stale:
        con.rollback()
        return {"stale": True}
    put_live(con, namespace, key, value, next_iso(prev_ts), use_tombstones)
    con.commit()
    return {"ok": True, "sha256": sha256_text(value)}


def merge_ids_value(current_raw, key, add, drop_prefix, line_no):
    current = []
    if current_raw is not None:
        try:
            current = json.loads(current_raw)
        except ValueError:
            raise SystemExit("line %d: merge target %r does not hold JSON" % (line_no, key))
        if not isinstance(current, list) or any(not isinstance(x, str) for x in current):
            raise SystemExit(
                "line %d: merge target %r is not a JSON array of strings" % (line_no, key)
            )
    kept = [x for x in current if not (drop_prefix and x.startswith(drop_prefix))]
    seen = set(kept)
    for item in add:
        if item not in seen:
            kept.append(item)
            seen.add(item)
    return kept


def bulk_apply(other_paths, con, write_name, namespace, path, expect, use_tombstones, deny=()):
    """Apply a whole JSONL file of writes to one namespace in ONE transaction.
    Reading the file here rather than through tool arguments is what makes a
    58k-row import possible; one transaction is what makes it one process
    instead of 58k. Any bad line raises before the commit, so the caller either
    gets the whole file or none of it.
    With no expect it previews: the same work, rolled back, reporting the net
    effect on the namespace and the fingerprint of the bytes it read. With
    expect it commits only if those match, which is what makes the counts a
    hook shows the practitioner true."""
    if not os.path.isfile(path):
        raise SystemExit("file not found: %s" % path)
    with open(path, "rb") as fh:
        data = fh.read()
    con.execute("BEGIN IMMEDIATE")
    before, latest_ts = merged_namespace_state(other_paths, con, write_name, namespace)
    after = dict(before)
    counts = {"lines": 0, "sets": 0, "deletes": 0, "merges": 0, "deleted_by_prefix": 0}
    with io.TextIOWrapper(io.BytesIO(data), encoding="utf-8") as fh:
        for line_no, raw in enumerate(fh, 1):
            raw = raw.strip()
            if not raw:
                continue
            try:
                entry = json.loads(raw)
            except ValueError as exc:
                raise SystemExit("line %d is not valid JSON: %s" % (line_no, exc))
            counts["lines"] += 1
            op = entry.get("op")
            if op == "set":
                key = entry["key"]
                val = entry["value"]
                ts = next_iso(latest_ts.get(key))
                put_live(con, namespace, key, val, ts, use_tombstones)
                latest_ts[key] = ts
                after[key] = val
                counts["sets"] += 1
            elif op == "delete":
                key = entry["key"]
                ts = next_iso(latest_ts.get(key))
                put_delete(con, namespace, key, ts, use_tombstones)
                latest_ts[key] = ts
                after.pop(key, None)
                counts["deletes"] += 1
            elif op == "delete_prefix":
                prefix = entry["prefix"]
                matching = [k for k in list(after.keys()) if k.startswith(prefix)]
                for key in matching:
                    ts = next_iso(latest_ts.get(key))
                    put_delete(con, namespace, key, ts, use_tombstones)
                    latest_ts[key] = ts
                    del after[key]
                counts["deleted_by_prefix"] += len(matching)
            elif op == "merge":
                key = entry["key"]
                kept = merge_ids_value(
                    after.get(key),
                    key,
                    entry.get("add") or [],
                    entry.get("drop_prefix") or "",
                    line_no,
                )
                ts = next_iso(latest_ts.get(key))
                if kept:
                    val = json.dumps(kept, ensure_ascii=False, separators=(",", ":"))
                    put_live(con, namespace, key, val, ts, use_tombstones)
                    after[key] = val
                else:
                    put_delete(con, namespace, key, ts, use_tombstones)
                    after.pop(key, None)
                latest_ts[key] = ts
                counts["merges"] += 1
            else:
                raise SystemExit("line %d has unknown op %r" % (line_no, op))
    touched = sorted(
        key for key in set(before) | set(after)
        if denied(deny, key) and before.get(key) != after.get(key)
    )
    if touched:
        con.rollback()
        return {"denied": touched}
    effect = {
        "added": sum(key not in before for key in after),
        "replaced": sum(key in before and before[key] != value for key, value in after.items()),
        "removed": sum(key not in after for key in before),
        "file_sha256": hashlib.sha256(data).hexdigest(),
    }
    if expect is None:
        con.rollback()
    elif any(expect.get(name) != value for name, value in effect.items()):
        raise SystemExit("nothing was written: the file would now do %s, not what was approved; preview it again" % json.dumps(effect))
    else:
        con.commit()
    return {**counts, **effect, "applied": expect is not None}


def export(paths, namespace, prefix, path, deny=()):
    """The read twin of bulk_apply: write every key under prefix to a JSONL
    file of bulk_apply "set" lines, sorted by key, so an export re-applies as
    it stands. The rows go to a file the caller named, never back through tool
    output. A key under a deny prefix refuses the export before the file is opened."""
    live, _ = merged_namespace_state(paths, None, "", namespace, prefix)
    rows = sorted(live.items())
    touched = [key for key, _ in rows if denied(deny, key)]
    if touched:
        return {"denied": touched}
    parent = os.path.dirname(os.path.abspath(path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    items = 0
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        for key, value in rows:
            line = {"op": "set", "key": key, "value": value}
            fh.write(json.dumps(line, ensure_ascii=False, separators=(",", ":")) + "\n")
            items += 1
    return {"items": items, "path": path}


def dump(paths, namespaces):
    out = {}
    for namespace in namespaces:
        live, _ = merged_namespace_state(paths, None, "", namespace)
        out[namespace] = [{"key": k, "value": v} for k, v in sorted(live.items())]
    return {"namespaces": out}


def apply(other_paths, con, write_name, writes, use_tombstones):
    """Sets and deletes across namespaces in ONE transaction: all land or none."""
    con.execute("BEGIN IMMEDIATE")
    counts = apply_writes(other_paths, con, write_name, writes, use_tombstones)
    con.commit()
    return counts


def main():
    req = json.load(sys.stdin)
    op = req["op"]
    db_path = req["db_path"]
    device_id = req.get("device_id") or None
    write_path = resolve_write_path(db_path, device_id)
    existing_paths = read_db_paths(db_path)

    # A placeholder still arriving is never opened; a write never lands in one copy of a split
    # store (sync-guard.ts). A read of a split store still works.
    for p in existing_paths:
        refuse_not_downloaded(p)
    if os.path.abspath(write_path) not in {os.path.abspath(p) for p in existing_paths}:
        refuse_not_downloaded(write_path)
    if op not in READ_OPS:
        refuse_split_copies(write_path, os.path.basename(write_path))

    # exclusive: the caller keeps nothing but kv_store in this file, so a file
    # holding any other table is refused before it is touched.
    if req.get("exclusive") and any(other_tables(p) for p in existing_paths):
        return {"other_tables": True}

    if op in READ_OPS:
        if op == "dump":
            return dump(existing_paths, req["namespaces"])
        namespace = req["namespace"]
        if op == "get":
            val, _ = merged_key_state(existing_paths, None, "", namespace, req["key"])
            return {"value": val}
        if op == "list":
            prefix = req.get("prefix") or ""
            live, _ = merged_namespace_state(existing_paths, None, "", namespace, prefix)
            return {"items": [{"key": k, "value": v} for k, v in sorted(live.items())]}
        if op == "export":
            deny = req.get("deny_prefixes") or ([req["deny_prefix"]] if req.get("deny_prefix") else [])
            return export(existing_paths, namespace, req.get("prefix") or "", req["path"], deny)
        raise SystemExit("unknown op: %s" % op)

    if op == "init":
        con = connect(write_path)
        con.close()
        return {"ok": True}

    use_tombstones = bool(device_id) or os.path.isdir(store_dir(db_path))
    write_abs = os.path.abspath(write_path)
    other_paths = [p for p in existing_paths if os.path.abspath(p) != write_abs]
    write_name = os.path.basename(write_path)

    con = connect(write_path)
    try:
        if op == "apply":
            return apply(other_paths, con, write_name, req["writes"], use_tombstones)
        if op == "apply_if":
            return apply_if(other_paths, con, write_name, req["checks"], req["writes"], use_tombstones)
        namespace = req["namespace"]
        if op == "set":
            con.execute("BEGIN IMMEDIATE")
            _, prev_ts = merged_key_state(other_paths, con, write_name, namespace, req["key"])
            put_live(con, namespace, req["key"], req["value"], next_iso(prev_ts), use_tombstones)
            con.commit()
            return {"ok": True}
        if op == "set_if":
            return set_if(
                other_paths, con, write_name, namespace, req["key"], req["value"],
                req.get("expect_sha256"), bool(req.get("expect_absent")), use_tombstones,
            )
        deny = req.get("deny_prefixes") or ([req["deny_prefix"]] if req.get("deny_prefix") else [])
        if op == "delete_if":
            if denied(deny, req["key"]):
                return {"denied": [req["key"]]}
            return delete_if(other_paths, con, write_name, namespace, req["key"], req["expect_sha256"], use_tombstones)
        if op == "delete":
            if denied(deny, req["key"]):
                return {"denied": [req["key"]]}
            con.execute("BEGIN IMMEDIATE")
            val, prev_ts = merged_key_state(other_paths, con, write_name, namespace, req["key"])
            put_delete(con, namespace, req["key"], next_iso(prev_ts), use_tombstones)
            con.commit()
            return {"ok": True, "deleted": val is not None}
        if op == "bulk_apply":
            return bulk_apply(other_paths, con, write_name, namespace, req["path"], req.get("expect"), use_tombstones, deny)
        raise SystemExit("unknown op: %s" % op)
    finally:
        con.close()


print(json.dumps(main()))
`.trim();

function helperFile(): string {
  return pythonDriverFile("kv-sqlite", PY_HELPER);
}

/** The per-device subfolder for a store whose legacy single-file path is `dbPath` (e.g. `foo.db` -> `foo`). */
export function kvStoreDir(dbPath: string): string {
  const ext = extname(dbPath);
  return ext ? dbPath.slice(0, -ext.length) : dbPath;
}

/** True when either the legacy single file or any `*.db` in its per-device subfolder exists on disk.
 * When `nonEmpty` is true, at least one of them must have size > 0. */
export function hasKvStore(dbPath: string, nonEmpty = false): boolean {
  const ok = (p: string): boolean => {
    try {
      const st = statSync(p);
      return st.isFile() && (!nonEmpty || st.size > 0);
    } catch {
      return false;
    }
  };
  if (ok(dbPath)) return true;
  const dir = kvStoreDir(dbPath);
  if (!existsSync(dir)) return false;
  try {
    return readdirSync(dir).some((name) => name.toLowerCase().endsWith(".db") && ok(join(dir, name)));
  } catch {
    return false;
  }
}

/** A text that changes whenever a file of the store is written, added or removed: each file's
 * path, size, and modified and changed times. Opens no database, so a caller can skip a read when
 * it is unchanged. Taken before the read, a write landing during the read changes it again. */
export function kvStoreMarker(dbPath: string): string {
  const dir = kvStoreDir(dbPath);
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((name) => name.toLowerCase().endsWith(".db")).sort().map((name) => join(dir, name));
  } catch {
    files = [];
  }
  return [dbPath, ...files]
    .map((p) => {
      try {
        const st = statSync(p);
        return `${p}|${st.size}|${st.mtimeMs}|${st.ctimeMs}`;
      } catch {
        return `${p}|none`;
      }
    })
    .join("\n");
}

export type KvOp = "get" | "set" | "set_if" | "list" | "delete" | "delete_if" | "bulk_apply" | "export" | "dump" | "apply" | "apply_if" | "init";

/** One write of an `apply` call. */
export interface KvWrite {
  op: "set" | "delete";
  namespace: string;
  key: string;
  value?: string;
}

export interface BulkApplyExpect {
  added: number;
  replaced: number;
  removed: number;
  file_sha256: string;
}

export interface KvRequest {
  op: KvOp;
  db_path: string;
  /** This device's id (device-identity.ts): writes go only to `<stem>/<device_id>.db`; legacy `db_path` stays read-only. */
  device_id?: string;
  namespace?: string;
  key?: string;
  value?: string;
  prefix?: string;
  path?: string;
  /** bulk_apply: commit only if the file's net effect and fingerprint match; absent, preview. */
  expect?: BulkApplyExpect;
  /** dump: the namespaces to return, each as [{key, value}] sorted by key. */
  namespaces?: string[];
  /** apply: sets and deletes across namespaces, applied in one transaction. */
  writes?: KvWrite[];
  /** Refuse a file holding any table but kv_store: the reply is then {other_tables: true}. */
  exclusive?: boolean;
  /** set_if: write only if the stored value's SHA-256 (of its UTF-8 text) is this; else {stale: true}. */
  expect_sha256?: string;
  /** set_if: write only if the key is absent; else {stale: true}. */
  expect_absent?: boolean;
  /** delete, delete_if, bulk_apply, export: a key starting with this, touched, refuses the call with {denied: [keys]} and writes nothing. */
  deny_prefix?: string;
  /** The same, for several prefixes. */
  deny_prefixes?: string[];
  /** apply_if: every check must still hold; then the writes land in one transaction. Else {stale: true}. */
  checks?: KvCheck[];
}

/** One condition of an `apply_if` call. */
export interface KvCheck {
  namespace: string;
  key: string;
  expect_sha256?: string;
  expect_absent?: boolean;
}

export interface KvCallOptions {
  label: string;
  timeoutMs: number;
  timeoutAdvice?: string;
  env: NodeJS.ProcessEnv;
}

/** export writes a file but never the store, so it counts as a read. */
// READ_OPS in the helper above is the same list.
export function isKvRead(op: KvOp): boolean {
  return op === "get" || op === "list" || op === "export" || op === "dump";
}

/** Test seam: sees each request runKv and runKvAsync send, and which of the two sent it, as the
 * time review page's read tests do. */
export const kvRequestObserver: { see?: (request: KvRequest, mode: "sync" | "async") => void } = {};

function driverCall(request: KvRequest, options: KvCallOptions): PythonDriverOptions {
  return {
    label: options.label,
    driver: helperFile(),
    payload: JSON.stringify(request),
    env: options.env,
    timeoutMs: options.timeoutMs,
    timeoutAdvice: options.timeoutAdvice,
  };
}

export function runKv(request: KvRequest, options: KvCallOptions): Record<string, unknown> {
  kvRequestObserver.see?.(request, "sync");
  return runPythonDriver(driverCall(request, options)) as Record<string, unknown>;
}

/** runKv without holding the event loop, for a read a page listener makes. */
export function runKvAsync(request: KvRequest, options: KvCallOptions): Promise<Record<string, unknown>> {
  kvRequestObserver.see?.(request, "async");
  return runPythonDriverAsync(driverCall(request, options)) as Promise<Record<string, unknown>>;
}
