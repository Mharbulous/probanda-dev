// The time review page (build plan slice 7): the page built from a fixture day, its navigation, and
// the listener that serves it. Every fixture is synthetic: no real matter, client or date of work.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const { reviewDateClaim } = await import("../build/time-pipeline/review-date.js");
const { timePipelineSet, timePipelineWriteIf } = await import("../build/time-pipeline/backend.js");
const { timeReviewReadDay, timeReviewSaveEvidence, timeReviewStageDay } = await import("../build/time-review/tools.js");
const { GATE_SOURCES } = await import("../build/time-review/sources.js");
const { loadShell, shownCaptureIds } = await import("../build/time-review/page.js");
const { wholePage } = await import("./helpers/time-review-page.mjs");
const { closeReviewPages, serveReviewPage, waitClick } = await import("../build/time-review/server.js");
const { default: REVIEW_JS } = await import("../build/time-review/templates/review.js.js");
const { kvRequestObserver } = await import("../build/kv/backend.js");
const { pythonStarts } = await import("../build/python-spawn.js");

const HERE = dirname(fileURLToPath(import.meta.url));
const SNAPSHOT = join(HERE, "fixtures", "time-review-page.snapshot.html");
const DAY1 = "2030-01-02";
const DAY2 = "2030-01-03";
const CAPTURE = "cap-0001";

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/** A scratch device: a config file naming a case data root and a free page port. */
async function device(t) {
  const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "coclerk-review-page-")));
  const root = join(scratch, "0. CASE DATA");
  mkdirSync(root, { recursive: true });
  const config = join(scratch, "probanda.json");
  writeFileSync(config, JSON.stringify({ case_data_root: root, page_ports: { timekeeping: await freePort() } }));
  const env = { ...process.env, COCLERK_CONFIG_PATH: config };
  t.after(async () => {
    await closeReviewPages();
    rmSync(scratch, { recursive: true, force: true });
  });
  return { env, seams: { env }, scratch };
}

const sources = GATE_SOURCES.map((source) => ({ source, status: "fetched" }));
const rows1 = [
  { source: "gcal_events", id: "e1", summary: "Synthetic call with <b>Mr Example</b>", start: "09:00" },
  { source: "syncopaid_captures", id: "2030-01-02T09:05:00Z", capture_id: CAPTURE, window_title: "Synthetic window" },
];

function block(overrides = {}) {
  return {
    start: "09:00",
    end: "09:30",
    matter: "Synthetic Matter A",
    description: "Synthetic work",
    matter_basis: "evidence_names_matter",
    bill_basis: [],
    evidence: [{ source: "gcal_events", ref: "e1" }],
    ...overrides,
  };
}

function stageDay(f, date, rows, blocks) {
  assert.equal(timeReviewSaveEvidence(date, sources, rows, f.seams).status, "saved");
  const claim = reviewDateClaim(date, "test:page", f.seams);
  assert.equal(claim.status, "claimed");
  assert.equal(timeReviewStageDay(date, claim.token, blocks, f.seams).status, "staged");
}

/** Two days, three matters-worth of blocks: flagged and unflagged on both matters. */
function fixtureDays(f) {
  stageDay(f, DAY1, rows1, [
    block(),
    block({
      start: "09:30",
      end: "10:15",
      matter: "Synthetic Matter B",
      description: "Inferred <script>alert(1)</script> work",
      matter_basis: "indirect_only",
      bill_basis: ["description_inferred"],
      evidence: [
        { source: "syncopaid_captures", ref: "2030-01-02T09:05:00Z" },
        { source: "gcal_events", ref: "e9" },
      ],
    }),
    block({ start: "10:15", end: "11:00", matter: "Synthetic Matter A", description: "More work", matter_basis: "no_evidence", bill_basis: ["no_evidence"], evidence: [] }),
  ]);
  stageDay(f, DAY2, [{ source: "gcal_events", id: "e2", summary: "Another synthetic call" }], [block({ start: "13:00", end: "13:30", matter: "Synthetic Matter B", matter_basis: "no_evidence", bill_basis: [], evidence: [] }), block({ start: "14:00", end: "14:10", matter: "Synthetic Matter A", matter_basis: "presumption", evidence: [{ source: "gcal_events", ref: "e2" }] })]);
  const reading = { kind: "capture_reading", capture_id: CAPTURE, read_at: "2030-01-02T18:00:00.000Z", reading: { on_screen: "A synthetic letter draft", identifiers: [], unchanged: false, unreadable: false }, answers: [{ asked: "Which file?", answer: "A synthetic file" }] };
  timePipelineSet("item", `capture_reading:${CAPTURE}`, JSON.stringify(reading), { expect_absent: true }, f.env);
}

test("the page built from a fixture day matches the stored snapshot", async (t) => {
  const f = await device(t);
  fixtureDays(f);
  const page = await wholePage(f.seams, "/t/ID/img/");
  if (process.env.UPDATE_SNAPSHOT === "1" || !existsSync(SNAPSHOT)) {
    mkdirSync(dirname(SNAPSHOT), { recursive: true });
    writeFileSync(SNAPSHOT, page);
  }
  assert.equal(page, readFileSync(SNAPSHOT, "utf-8"));
  // Text from the store never reaches the page as markup.
  assert.ok(!page.includes("<script>alert"));
  assert.ok(!page.includes("<b>Mr Example"));
  assert.match(page, /Synthetic letter draft|synthetic letter draft/);
  assert.match(page, /A synthetic file/);
  assert.match(page, /\/t\/ID\/img\/cap-0001/);
});

test("the page is the same text every time it is built from the same store", async (t) => {
  const f = await device(t);
  fixtureDays(f);
  const page = await wholePage(f.seams);
  assert.equal(page, await wholePage(f.seams));
  assert.ok(!page.includes("<img"));
});

test("read_day lists every screenshot the page shows, and a capture with no screenshot shows a plain line", async (t) => {
  const f = await device(t);
  const rows = [
    { source: "syncopaid_captures", kind: "line", ids: ["m1", "m2", "m3"], capture_ids: ["cap-a", "cap-b", "cap-c"], summary: "Synthetic window" },
  ];
  const shots = [
    { source: "syncopaid_captures", ref: "m1" },
    { source: "syncopaid_captures", ref: "m3" },
  ];
  stageDay(f, DAY1, rows, [block({ evidence: shots })]);
  const none = { kind: "capture_reading", capture_id: "cap-c", read_at: "2030-01-02T18:00:00.000Z", screenshot_state: "SelfSuppressed", answers: [] };
  timePipelineSet("item", "capture_reading:cap-c", JSON.stringify(none), { expect_absent: true }, f.env);

  const day = timeReviewReadDay(DAY1, f.seams);
  assert.deepEqual(day.blocks.flatMap((b) => shownCaptureIds(b, day.evidence)), ["cap-a", "cap-c"]);
  assert.deepEqual(Object.keys(day.readings), ["cap-a", "cap-c"]);
  assert.equal(day.readings["cap-a"], null);

  const page = await wholePage(f.seams, "/t/ID/img/");
  assert.match(page, /\/t\/ID\/img\/cap-a"/);
  assert.ok(!page.includes("/t/ID/img/cap-c"), "a capture with no screenshot gets no image");
  assert.match(page, /SyncoPaid kept no screenshot of capture cap-c \(SelfSuppressed\)\./);
});

test("a card shows its screenshots above its evidence, and a card with only screenshots has no Evidence heading", async (t) => {
  const f = await device(t);
  fixtureDays(f);
  stageDay(f, "2030-01-04", rows1, [block({ evidence: [{ source: "syncopaid_captures", ref: "2030-01-02T09:05:00Z" }] })]);
  const served = await serveReviewPage(null, f.env);
  const [, both] = (await (await fetch(`${served.url}day/${DAY1}`)).json()).cards.map((c) => c.html);
  assert.ok(both.indexOf("<h2>Screenshots</h2>") < both.indexOf("<h2>Evidence</h2>"), both);
  const [onlyShots] = (await (await fetch(`${served.url}day/2030-01-04`)).json()).cards.map((c) => c.html);
  assert.ok(onlyShots.includes("<h2>Screenshots</h2>"));
  assert.ok(!onlyShots.includes("<h2>Evidence</h2>"), onlyShots);
});

test("read_day given the screenshot folder lists the shown screenshots not in it, never one SyncoPaid kept no screenshot of", async (t) => {
  const f = await device(t);
  const rows = [
    { source: "syncopaid_captures", kind: "line", ids: ["m1", "m2", "m3"], capture_ids: ["cap-a", "cap-b", "cap-c"], summary: "Synthetic window" },
  ];
  const shots = ["m1", "m2", "m3"].map((ref) => ({ source: "syncopaid_captures", ref }));
  stageDay(f, DAY1, rows, [block({ evidence: shots })]);
  const none = { kind: "capture_reading", capture_id: "cap-c", read_at: "2030-01-02T18:00:00.000Z", screenshot_state: "SelfSuppressed", answers: [] };
  timePipelineSet("item", "capture_reading:cap-c", JSON.stringify(none), { expect_absent: true }, f.env);
  const screens = join(f.scratch, "syncopaid-screens");
  mkdirSync(screens);
  writeFileSync(join(screens, "cap-a.png"), "png");

  assert.deepEqual(timeReviewReadDay(DAY1, f.seams, "rows", screens).missing_screenshots, ["cap-b"]);
  assert.ok(!("missing_screenshots" in timeReviewReadDay(DAY1, f.seams)));
  assert.throws(() => timeReviewReadDay(DAY1, f.seams, "rows", f.scratch), /time_review__read_day: screens_dir must be an existing folder named syncopaid-screens/);
});

// The script is loaded as a function body so a test can call the pure navigation it defines.
const nav = new Function(`${REVIEW_JS}\nreturn { nextId, firstOnDate };`)();

const items = [
  { id: "1", date: DAY1, matter: "A", flagged: false },
  { id: "2", date: DAY1, matter: "B", flagged: true },
  { id: "3", date: DAY1, matter: "A", flagged: true },
  { id: "4", date: DAY2, matter: "B", flagged: true },
  { id: "5", date: DAY2, matter: "A", flagged: false },
];

test("Next flagged goes to the next flagged block across all matters", () => {
  assert.equal(nav.nextId(items, "1", "", true, 1), "2");
  assert.equal(nav.nextId(items, "2", "", true, 1), "3");
  assert.equal(nav.nextId(items, "4", "", true, 1), null);
});

test("Next flagged honours the matter filter", () => {
  assert.equal(nav.nextId(items, "1", "A", true, 1), "3");
  assert.equal(nav.nextId(items, "3", "A", true, 1), null);
  assert.equal(nav.nextId(items, "1", "B", true, 1), "2");
  assert.equal(nav.nextId(items, "2", "B", true, 1), "4");
  // The block on screen need not belong to the filtered matter.
  assert.equal(nav.nextId(items, "2", "A", true, 1), "3");
});

test("Previous and Next step through blocks in order within the filter", () => {
  assert.equal(nav.nextId(items, "3", "", false, -1), "2");
  assert.equal(nav.nextId(items, "5", "A", false, -1), "3");
  assert.equal(nav.nextId(items, "1", "", false, -1), null);
  assert.equal(nav.nextId(items, "3", "A", false, 1), "5");
  assert.equal(nav.nextId(items, "5", "", false, 1), null);
  assert.equal(nav.nextId(items, null, "B", false, 1), "2");
});

test("the date picker lands on the day's first block that passes the filter", () => {
  assert.equal(nav.firstOnDate(items, DAY2, ""), "4");
  assert.equal(nav.firstOnDate(items, DAY2, "A"), "5");
  assert.equal(nav.firstOnDate(items, "2031-01-01", ""), null);
});

test("the template is the same script the page carries, and the page has the controls", async (t) => {
  const f = await device(t);
  fixtureDays(f);
  const page = await wholePage(f.seams);
  assert.ok(page.includes(REVIEW_JS));
  for (const id of ["date-picker", "matter-filter", "prev", "next", "next-flagged"]) assert.ok(page.includes(`id="${id}"`), id);
  // Slice 8 adds Approve, Correct and Write off; slice 9 adds Split here, Merge with next and Unmerge.
  for (const label of ["Approve", "Correct", "Write off", "Merge with next", "Unmerge"]) assert.ok(page.replace(REVIEW_JS, "").includes(`>${label}</button>`), label);
  assert.ok(page.replace(REVIEW_JS, "").includes(">Split here</button>"), "Split here sits beside the screenshots");
});

test("building the page calls no model and reads no file", () => {
  const source = readFileSync(join(HERE, "..", "build", "time-review", "page.js"), "utf-8");
  const imports = [...source.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(imports.length > 0);
  for (const name of imports) {
    assert.ok(!/^node:(fs|child_process|net|http|https)|anthropic|openai|fetch/i.test(name), `page.js imports ${name}`);
  }
  assert.ok(!/\bfetch\(|readFileSync|createReadStream|spawn|execSync|execFile/.test(source));
});

test("the listener serves the page, a screenshot on request and a click, and refuses what it must", async (t) => {
  const f = await device(t);
  fixtureDays(f);
  const screens = join(f.scratch, "syncopaid-screens");
  mkdirSync(screens);
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  writeFileSync(join(screens, `${CAPTURE}.png`), png);
  writeFileSync(join(f.scratch, "secret.png"), "secret");

  await assert.rejects(serveReviewPage(join(f.scratch, "elsewhere"), f.env), /syncopaid-screens/);
  const served = await serveReviewPage(screens, f.env);
  assert.equal(served.screenshots, true);
  assert.equal(served.blocks, 5);
  assert.match(served.url, /^http:\/\/127\.0\.0\.1:\d+\/t\/[A-Za-z0-9_-]{32}\/$/);

  const page = await fetch(served.url);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /default-src 'none'/);
  assert.ok(!(await page.text()).includes("<article"));
  const day = await fetch(`${served.url}day/${DAY1}`);
  assert.equal(day.status, 200);
  assert.ok((await day.text()).includes(`img/${CAPTURE}`));

  const image = await fetch(`${served.url}img/${CAPTURE}`);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
  assert.equal((await fetch(`${served.url}img/..%2Fsecret`)).status, 404);
  assert.equal((await fetch(`${served.url}img/secret`)).status, 404);
  assert.equal((await fetch(`${served.url}img/missing-cap`)).status, 404);

  // A click is saved, read once, and gone.
  const post = (body) => fetch(`${served.url}click`, { method: "POST", body: JSON.stringify(body) });
  assert.equal((await post({ act: "ping", block: `${DAY1}:001` })).status, 200);
  assert.equal((await post({ act: "Bad Act" })).status, 400);
  assert.equal((await post({ act: "ping", block: "nope" })).status, 400);
  const clicked = await waitClick({ ...f.env, COCLERK_TIME_REVIEW_WAIT_MS: "2000" });
  assert.equal(clicked.status, "clicked");
  assert.equal(clicked.act, "ping");
  assert.equal(clicked.block, `${DAY1}:001`);
  const again = await waitClick({ ...f.env, COCLERK_TIME_REVIEW_WAIT_MS: "50" });
  assert.equal(again.status, "pending");

  // Serving again drops the old link and any unread click.
  assert.equal((await post({ act: "stale_one" })).status, 200);
  const second = await serveReviewPage(undefined, f.env);
  assert.equal(second.screenshots, false);
  assert.equal((await fetch(served.url)).status, 410);
  assert.equal((await waitClick({ ...f.env, COCLERK_TIME_REVIEW_WAIT_MS: "50" })).status, "pending");
  assert.ok(!(await (await fetch(`${second.url}day/${DAY1}`)).text()).includes("<img"));
  assert.equal((await fetch(`${second.url}img/${CAPTURE}`)).status, 404);
  // A host that answers the images itself (SyncoPaid) says so in its user agent, and gets the image addresses.
  const hosted = await fetch(`${second.url}day/${DAY1}`, { headers: { "user-agent": "Mozilla/5.0 HostImages/1" } });
  assert.ok((await hosted.text()).includes(`img/${CAPTURE}`));
});

test("served with no write-back, an approved card shows no write line; served as before, it waits for the write (issue 288)", async (t) => {
  const f = await device(t);
  fixtureDays(f);
  await assert.rejects(serveReviewPage(undefined, f.env, "no"), /write_back/);
  const lineAfterApprove = async (writeBack, block) => {
    const served = await serveReviewPage(undefined, f.env, writeBack);
    const posted = await fetch(`${served.url}click`, { method: "POST", body: JSON.stringify({ act: "approve", block }) });
    assert.equal(posted.status, 200);
    const state = await (await fetch(`${served.url}state`)).json();
    return state.blocks[block].timecamp_text;
  };
  assert.equal(await lineAfterApprove(false, `${DAY1}:001`), "");
  const stored = (await loadShell({ env: f.env })).blocks.find((b) => b.id === `${DAY1}:001`);
  assert.equal(stored.state, "approved");
  assert.equal(stored.timecamp, undefined);
  assert.equal(await lineAfterApprove(undefined, `${DAY2}:002`), "Waiting for the session to write this to TimeCamp.");
});

const clock = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** Three days of about 2,000 evidence rows each, as real days are sized, with `perDay` blocks on each. */
function largeDays(f, perDay = 1) {
  const days = ["2030-02-04", "2030-02-05", "2030-02-06"];
  for (const date of days) {
    const rows = Array.from({ length: 2000 }, (_, i) => ({ source: "gcal_events", id: `e${i}`, summary: `Synthetic event ${i}`, start: "09:00" }));
    const blocks = Array.from({ length: perDay }, (_, i) => block({ start: clock(480 + i * 10), end: clock(490 + i * 10), evidence: [{ source: "gcal_events", ref: `e${i + 1}` }] }));
    stageDay(f, date, rows, blocks);
  }
  return days;
}

/** Records every store read made while `during` runs. */
async function readsDuring(t, during) {
  const seen = [];
  kvRequestObserver.see = (request, mode) => seen.push({ op: request.op, key: request.key, prefix: request.prefix, mode });
  t.after(() => delete kvRequestObserver.see);
  const result = await during();
  delete kvRequestObserver.see;
  return { seen, result };
}

/** A click changes the store, so the next request reads it again rather than answering from memory. */
async function changeStore(served) {
  assert.equal((await fetch(`${served.url}click`, { method: "POST", body: JSON.stringify({ act: "ping" }) })).status, 200);
}

/** The most the first response may weigh with 150 blocks staged: the template, its script and one
 * index line a block. The page it replaces weighed 820,000 bytes with 144. */
const FIRST_RESPONSE_MAX_BYTES = 64 * 1024;

test("the first response holds no card, reads no day's evidence and no screenshot reading, and stays small", async (t) => {
  const f = await device(t);
  const days = largeDays(f, 50);
  const served = await serveReviewPage(undefined, f.env);
  await changeStore(served);
  const { seen, result: body } = await readsDuring(t, async () => (await fetch(served.url)).text());
  assert.ok(seen.length > 0);
  for (const r of seen) {
    assert.ok(r.op === "list" && (r.prefix === "block:" || r.prefix === "review_date:"), `the first response read ${JSON.stringify(r)}`);
  }
  assert.ok(Buffer.byteLength(body) < FIRST_RESPONSE_MAX_BYTES, `the first response is ${Buffer.byteLength(body)} bytes`);
  assert.ok(!body.includes("<article"));
  assert.ok(!body.includes("<img"));
  assert.ok(!body.includes("Synthetic event"));
  for (const d of days) assert.ok(body.includes(`<option value="${d}">`), d);
  assert.equal(JSON.parse(/id="review-index">(.*?)<\/script>/.exec(body)[1]).length, 150);
});

test("a day's cards come from the day endpoint with their evidence and readings, and no image is inlined", async (t) => {
  const f = await device(t);
  fixtureDays(f);
  const screens = join(f.scratch, "syncopaid-screens");
  mkdirSync(screens);
  const served = await serveReviewPage(screens, f.env);
  const { seen, result: day } = await readsDuring(t, async () => (await fetch(`${served.url}day/${DAY1}`)).json());
  assert.equal(day.date, DAY1);
  assert.deepEqual(day.cards.map((c) => c.id), [`${DAY1}:001`, `${DAY1}:002`, `${DAY1}:003`]);
  const [first, second] = day.cards.map((c) => c.html);
  // The evidence row the first block cites, and the reading of the screenshot the second cites.
  assert.match(first, /Synthetic call with &lt;b&gt;Mr Example&lt;\/b&gt;/);
  assert.match(second, /A synthetic file/);
  // A screenshot is an address the script sets when its slide shows: no src, no embedded image.
  const base = new URL(served.url).pathname;
  assert.ok(second.includes(`<img data-src="${base}img/${CAPTURE}"`));
  for (const html of day.cards.map((c) => c.html)) {
    assert.ok(!/<img[^>]*\ssrc=/.test(html));
    assert.ok(!html.includes("data:image"));
  }
  // Only this day's evidence is read, and the readings in one read.
  for (const r of seen) {
    const evidence = r.op === "get" && r.key === `day_evidence:${DAY1}`;
    const readings = r.op === "list" && r.prefix === "capture_reading:";
    const shell = r.op === "list" && (r.prefix === "block:" || r.prefix === "review_date:");
    assert.ok(evidence || readings || shell, `the day endpoint read ${JSON.stringify(r)}`);
  }
  assert.equal(seen.filter((r) => r.op === "get").length, 1);
  assert.equal(seen.filter((r) => r.prefix === "capture_reading:").length, 1);

  assert.deepEqual((await (await fetch(`${served.url}day/2031-01-01`)).json()).cards, []);
  assert.equal((await fetch(`${served.url}day/not-a-date`)).status, 404);
});

test("the page, a day and the state poll read the store without holding the event loop", async (t) => {
  const f = await device(t);
  fixtureDays(f);
  const served = await serveReviewPage(undefined, f.env);
  await changeStore(served);
  const { seen } = await readsDuring(t, async () => {
    await fetch(served.url);
    await fetch(`${served.url}day/${DAY1}`);
    await fetch(`${served.url}state`);
  });
  assert.ok(seen.length > 0);
  for (const r of seen) assert.equal(r.mode, "async", JSON.stringify(r));
});

test("a second day opened in an unchanged store starts Python once, for that day's evidence", async (t) => {
  const f = await device(t);
  fixtureDays(f);
  const served = await serveReviewPage(undefined, f.env);
  await fetch(served.url);
  await fetch(`${served.url}day/${DAY1}`);
  const starts = pythonStarts.count;
  await fetch(served.url);
  await fetch(`${served.url}day/${DAY1}`);
  assert.equal(pythonStarts.count, starts);
  await fetch(`${served.url}day/${DAY2}`);
  assert.equal(pythonStarts.count, starts + 1);
});

test("the page's state poll reads the block records and the review dates, never a day's evidence", async (t) => {
  const f = await device(t);
  const days = largeDays(f);
  const served = await serveReviewPage(undefined, f.env);
  await changeStore(served);
  const { seen, result: state } = await readsDuring(t, async () => (await fetch(`${served.url}state`)).json());
  assert.deepEqual(Object.keys(state.blocks).sort(), days.map((d) => `${d}:001`));
  assert.deepEqual(Object.keys(state.clear).sort(), days);
  assert.ok(seen.length > 0);
  for (const r of seen) {
    assert.ok(r.op === "list" && (r.prefix === "block:" || r.prefix === "review_date:"), `state read ${JSON.stringify(r)}`);
  }
});

test("an unchanged store answers the state poll without starting Python; a click makes it read again", async (t) => {
  const f = await device(t);
  fixtureDays(f);
  const served = await serveReviewPage(undefined, f.env);
  const first = await (await fetch(`${served.url}state`)).json();
  const starts = pythonStarts.count;
  assert.deepEqual(await (await fetch(`${served.url}state`)).json(), first);
  assert.equal(pythonStarts.count, starts);
  const posted = await fetch(`${served.url}click`, { method: "POST", body: JSON.stringify({ act: "approve", block: `${DAY1}:001` }) });
  assert.equal(posted.status, 200);
  const after = await (await fetch(`${served.url}state`)).json();
  assert.equal(after.blocks[`${DAY1}:001`].timecamp_text, "Waiting for the session to write this to TimeCamp.");
});

test("the script asks for a screenshot only when its slide shows", () => {
  assert.match(REVIEW_JS, /img\.src = img\.getAttribute\("data-src"\)/);
});

test("a hidden tab does not poll", () => {
  assert.match(REVIEW_JS, /function refresh\(\) \{\s*if \(document\.hidden\) return;/);
});

test("a matter saved once with its client number and once without is one option in the Matter filter", async (t) => {
  const f = await device(t);
  stageDay(f, DAY1, rows1, [block({ matter: "L0001" })]);
  const stored = (await loadShell({ env: f.env })).blocks[0];
  const old = { ...stored, id: `${DAY2}:001`, date: DAY2, matter: "9999.L0001" };
  timePipelineWriteIf("item", `block:${DAY2}:001`, JSON.stringify(old), { expect_absent: true }, f.env);
  const page = await wholePage(f.seams);
  const filter = /<select id="matter-filter"[^>]*>([\s\S]*?)<\/select>/.exec(page)[1];
  assert.deepEqual([...filter.matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]), ["", "L0001"]);
});
