// The Remember box on the time review page: a card whose evidence is only calls with one number
// offers it, and a ticked Approve or Correct hands the session that number and the block's matter
// through time_review__wait_click, for /timecamping to save as a presumption. The server decides
// the number and the matter from the stored block; the click only asks. Every fixture is synthetic.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { reviewDateClaim } = await import("../build/time-pipeline/review-date.js");
const { timeReviewReadDay, timeReviewSaveEvidence, timeReviewStageDay } = await import("../build/time-review/tools.js");
const { GATE_SOURCES } = await import("../build/time-review/sources.js");
const { timePipelineList } = await import("../build/time-pipeline/backend.js");
const { wholePage } = await import("./helpers/time-review-page.mjs");
const { closeReviewPages, serveReviewPage, waitClick } = await import("../build/time-review/server.js");

const DAY = "2030-03-04";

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

async function device(t) {
  const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "coclerk-review-remember-")));
  const root = join(scratch, "0. CASE DATA");
  mkdirSync(root, { recursive: true });
  const config = join(scratch, "probanda.json");
  writeFileSync(config, JSON.stringify({ case_data_root: root, page_ports: { timekeeping: await freePort() } }));
  const env = { ...process.env, COCLERK_CONFIG_PATH: config, COCLERK_TIME_REVIEW_WAIT_MS: "2000" };
  t.after(async () => {
    await closeReviewPages();
    rmSync(scratch, { recursive: true, force: true });
  });
  return { env, seams: { env } };
}

const sources = GATE_SOURCES.map((source) => ({ source, status: "fetched" }));
const call = (number) => ({ number, direction: "Incoming", name: null, known_as: [], provider: "telus", result: "answered", seconds: 60 });
const line = (id, numbers) => ({
  source: "telus_calls", kind: "line", ids: numbers.map((_, i) => `${id}-${i}`), count: numbers.length,
  start: `${DAY}T16:00:00Z`, end: `${DAY}T16:05:00Z`, abuts: "-", summary: "Synthetic call", calls: numbers.map(call),
});

/** One block per case, each citing its own evidence. */
const CASES = {
  "001": { rows: [line("a", ["+1 604 555 0100", "16045550100"]), line("b", ["(604) 555-0100"])], refs: ["a-0", "b-0"] },
  "002": { rows: [line("c", ["+16045550100", "+16045550199"])], refs: ["c-0"] },
  "003": { rows: [line("d", [null])], refs: ["d-0"] },
  "004": { rows: [line("e", ["15"])], refs: ["e-0"] },
  "005": { rows: [line("f", ["+16045550100"])], refs: ["f-0"], other: true },
};

function stage(f) {
  const rows = [...Object.values(CASES).flatMap((c) => c.rows), { source: "gcal_events", id: "g1", summary: "Synthetic event" }];
  assert.equal(timeReviewSaveEvidence(DAY, sources, rows, f.seams).status, "saved");
  const claim = reviewDateClaim(DAY, "test:remember", f.seams);
  const blocks = Object.values(CASES).map((c, i) => ({
    start: `0${i + 1}:00`,
    end: `0${i + 1}:30`,
    matter: "L0001",
    description: `Synthetic call ${i + 1}`,
    matter_basis: "identifier_leap_uncovered",
    bill_basis: [],
    evidence: [...c.refs.map((ref) => ({ source: "telus_calls", ref })), ...(c.other ? [{ source: "gcal_events", ref: "g1" }] : [])],
  }));
  assert.equal(timeReviewStageDay(DAY, claim.token, blocks, f.seams).status, "staged");
}

async function poster(f) {
  const served = await serveReviewPage(undefined, f.env);
  return (body) => fetch(`${served.url}click`, { method: "POST", body: JSON.stringify(body) });
}

const cardOf = (page, n) => new RegExp(`<article class="card" data-id="${DAY}:${n}"[\\s\\S]*?</article>`).exec(page)[0];
const correct = (n, matter, extra = {}) => ({ act: "correct", block: `${DAY}:${n}`, matter, description: "Synthetic call", start: "01:00", end: "01:30", ...extra });

test("calls logged as +1 604 555 0100, 16045550100 and (604) 555-0100 are one number, and the card offers to remember it", async (t) => {
  const f = await device(t);
  stage(f);
  const card = cardOf(await wholePage(f.seams), "001");
  assert.match(card, /<input type="checkbox" class="f-remember"> Remember \+1 604-555-0100 for this matter/);
});

test("no Remember box for two numbers, a withheld number, an internal extension or other evidence", async (t) => {
  const f = await device(t);
  stage(f);
  const page = await wholePage(f.seams);
  for (const n of ["002", "003", "004", "005"]) assert.ok(!cardOf(page, n).includes("f-remember"), n);
});

test("personal is always in the Correct matter list", async (t) => {
  const f = await device(t);
  stage(f);
  for (const n of ["001", "002"]) assert.match(cardOf(await wholePage(f.seams), n), /<option value="personal">personal<\/option>/);
});

test("Correct to personal with the box ticked hands the session the number and personal", async (t) => {
  const f = await device(t);
  stage(f);
  const post = await poster(f);
  assert.equal((await post(correct("001", "personal", { remember: true }))).status, 200);
  const clicked = await waitClick(f.env);
  assert.deepEqual(clicked.remember, { number: "6045550100", matter: "personal" });
});

test("Approve with the box ticked hands the session the block's own matter", async (t) => {
  const f = await device(t);
  stage(f);
  const post = await poster(f);
  assert.equal((await post({ act: "approve", block: `${DAY}:001`, remember: true })).status, 200);
  assert.deepEqual((await waitClick(f.env)).remember, { number: "6045550100", matter: "L0001" });
});

test("a click without the tick carries no remember", async (t) => {
  const f = await device(t);
  stage(f);
  const post = await poster(f);
  assert.equal((await post({ act: "approve", block: `${DAY}:001` })).status, 200);
  const clicked = await waitClick(f.env);
  assert.equal(clicked.status, "clicked");
  assert.ok(!("remember" in clicked));
});

test("remember on a block that does not qualify, on a write-off or not true is refused, and nothing is saved", async (t) => {
  const f = await device(t);
  stage(f);
  const post = await poster(f);
  const before = timeReviewReadDay(DAY, f.seams).blocks;
  const refused = [
    { act: "approve", block: `${DAY}:002`, remember: true },
    { act: "approve", block: `${DAY}:005`, remember: true },
    { act: "write_off", block: `${DAY}:001`, reason: "Synthetic", remember: true },
    { act: "approve", block: `${DAY}:001`, remember: "yes" },
    correct("003", "personal", { remember: true }),
  ];
  for (const body of refused) assert.equal((await post(body)).status, 400, JSON.stringify(body));
  assert.deepEqual(timeReviewReadDay(DAY, f.seams).blocks, before);
  assert.deepEqual(timePipelineList("item", "page_click:", f.env).items, []);
});
