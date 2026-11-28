// The two file-sync guards every local store shares (#323), as one Python fragment each store's
// helper interpolates into its own PY_HELPER, as staged-store.ts is, and the same name test in
// TypeScript for callers outside a helper.
//
// - A sync conflict copy beside a store: the names a copy of `<stem><ext>` takes, case-insensitively.
//   `<stem>-<computer name><ext>` is Microsoft's sync conflict copy (Microsoft support article
//   fd47ce5e-8dd0-465e-9e3a-461e1a3cf613, "Duplicate files in" Microsoft's cloud storage).
//   `<stem> (<anything>)<ext>` is Dropbox's conflicted copy (help.dropbox.com/organize/conflicted-copy)
//   and the numbered copy Windows makes when both files are kept (The Old New Thing, 2019-06-04).
//   `<stem> - Copy<ext>` and `<stem> - Copy (n)<ext>` are File Explorer's copy within one folder
//   (its NamingTemplates CopyNameTemplate default, "%s - Copy").
//   Never a copy: a backup `<stem><ext>.bak-*`, which does not end in <ext>, and a staging sibling
//   `coclerk_<store>_replace_*` (staged-store.ts), which does not start with <stem>.
// - A store that has not finished downloading: a cloud-only placeholder of Microsoft's file sync carries
//   FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS (0x400000) or FILE_ATTRIBUTE_OFFLINE (0x1000), the test
//   resolve_authority_source.py already makes for authority files. Opening or copying one would read
//   a file still arriving, so it is refused first, for a read as for a write. Python reports the
//   attributes only on Windows; elsewhere the check passes.

import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, extname } from "node:path";

const COPY_SUFFIX = /^(?:-.+| - copy(?: \(\d+\))?| \(.+\))$/;

/** The sync conflict copies beside dbPath, by name, sorted. */
export function syncSplitCopies(dbPath: string): string[] {
  const dir = dirname(dbPath);
  const ext = extname(dbPath).toLowerCase();
  const stem = basename(dbPath).slice(0, -ext.length || undefined).toLowerCase();
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => {
      const name = f.toLowerCase();
      if (!name.startsWith(stem) || !name.endsWith(ext)) return false;
      return COPY_SUFFIX.test(name.slice(stem.length, name.length - ext.length));
    })
    .sort();
}

/** Defines CLOUD_ONLY, split_copies, refuse_split_copies and refuse_not_downloaded. Needs os and re imported. */
export const SYNC_GUARD_PY = String.raw`
CLOUD_ONLY = 0x400000 | 0x1000

SPLIT_SUFFIX = re.compile(r'-.+| - copy(?: \(\d+\))?| \(.+\)')


def split_copies(db_path):
    """The sync conflict copies beside db_path, by name, sorted (sync-guard.ts)."""
    folder, name = os.path.split(db_path)
    stem, ext = os.path.splitext(name.lower())
    if not os.path.isdir(folder or '.'):
        return []
    return sorted(f for f in os.listdir(folder or '.') if f.lower().startswith(stem) and f.lower().endswith(ext)
                  and len(f) > len(stem) + len(ext) and SPLIT_SUFFIX.fullmatch(f.lower()[len(stem):len(f) - len(ext)]))


def refuse_split_copies(db_path, what):
    """Refuses a write while a sync conflict copy sits beside db_path, naming each copy."""
    copies = split_copies(db_path)
    if copies:
        where = "beside it are" if os.path.exists(db_path) else "it is missing, and in its place are"
        raise SystemExit(
            f"sync_conflict_copies: the file sync has split {what} at {db_path}: {where} {', '.join(copies)}. "
            "Each copy may hold changes the others lack. Nothing was written. Writes stay refused until the "
            "practitioner has chosen which copy to keep and that folder holds only the one file.")


def refuse_not_downloaded(path):
    """Refuses before path is opened or copied when it is a cloud-only placeholder."""
    try:
        attributes = getattr(os.stat(path), 'st_file_attributes', 0)
    except OSError:
        return
    if attributes & CLOUD_ONLY:
        raise SystemExit(
            f"not_downloaded: {path} has not finished downloading to this computer. Nothing was read or written. "
            'Open its folder in File Explorer, right-click the file, choose "Always keep on this device", '
            "wait until it shows as downloaded, and retry.")
`.trim();
