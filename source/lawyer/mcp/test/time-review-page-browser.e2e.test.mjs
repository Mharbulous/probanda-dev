// The time review page in a real browser: the shell opens, each day's cards arrive when that day is
// shown, a screenshot is asked for only when its slide shows, and every control still works (the
// navigation, the matter filter, the date picker, the clear badge, every act, the TimeCamp line the
// state poll refreshes). Every fixture is synthetic. A machine with neither Chrome nor Edge skips
// visibly, naming the paths it looked in.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";

const { BROWSERS, CANDIDATES, withBrowser } = await import("./helpers/browser.mjs");
const { reviewDateClaim } = await import("../build/time-pipeline/review-date.js");
const { timeReviewRecordTimecamp, timeReviewSaveEvidence, timeReviewStageDay } = await import("../build/time-review/tools.js");
const { GATE_SOURCES } = await import("../build/time-review/sources.js");
const { closeReviewPages, serveReviewPage, waitClick } = await import("../build/time-review/server.js");

const DAY1 = "2030-04-01";
const DAY2 = "2030-04-02";
const A = "Synthetic Matter A";
const B = "Synthetic Matter B";
// A 1x1 PNG, so the browser decodes what it is sent.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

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

const sources = GATE_SOURCES.map((source) => ({ source, status: "fetched" }));
const block = (start, end, matter, extra = {}) => ({ start, end, matter, description: `Synthetic work ${start}`, matter_basis: "evidence_names_matter", bill_basis: [], evidence: [], ...extra });

function stageDay(seams, date, rows, blocks) {
  assert.equal(timeReviewSaveEvidence(date, sources, rows, seams).status, "saved");
  const claim = reviewDateClaim(date, "test:browser", seams);
  assert.equal(timeReviewStageDay(date, claim.token, blocks, seams).status, "staged");
}

/** DAY1: 001 A with two screenshots, 002 A, 003 B flagged. DAY2: 001 A flagged, 002 B. */
async function servedStore(t) {
  const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "coclerk-review-browser-")));
  const root = join(scratch, "0. CASE DATA");
  mkdirSync(root, { recursive: true });
  const config = join(scratch, "probanda.json");
  writeFileSync(config, JSON.stringify({ case_data_root: root, page_ports: { timekeeping: await freePort() } }));
  const env = { ...process.env, COCLERK_CONFIG_PATH: config };
  const seams = { env };
  t.after(async () => {
    await closeReviewPages();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  stageDay(
    seams,
    DAY1,
    [
      { source: "gcal_events", id: "e1", summary: "Synthetic call" },
      { source: "gcal_events", id: "e2", summary: "Another synthetic call" },
      // Local-time strings with no zone, so the clock a split reads is the same on any machine.
      { source: "syncopaid_captures", id: "cap1", capture_id: "cap1", captured_at: `${DAY1}T09:10:00` },
      { source: "syncopaid_captures", id: "cap2", capture_id: "cap2", captured_at: `${DAY1}T09:35:00` },
    ],
    [
      block("09:00", "10:00", A, { evidence: [{ source: "gcal_events", ref: "e1" }, { source: "syncopaid_captures", ref: "cap1" }, { source: "syncopaid_captures", ref: "cap2" }] }),
      block("10:00", "10:30", A, { evidence: [{ source: "gcal_events", ref: "e2" }] }),
      block("10:30", "11:00", B, { matter_basis: "no_evidence", bill_basis: ["no_evidence"] }),
    ]
  );
  stageDay(seams, DAY2, [{ source: "gcal_events", id: "e3", summary: "A third synthetic call" }], [
    block("09:00", "09:30", A, { matter_basis: "no_evidence", bill_basis: ["no_evidence"] }),
    block("09:30", "10:00", B, { evidence: [{ source: "gcal_events", ref: "e3" }] }),
  ]);
  const screens = join(scratch, "syncopaid-screens");
  mkdirSync(screens);
  for (const id of ["cap1", "cap2"]) writeFileSync(join(screens, `${id}.png`), PNG);
  return { seams, served: await serveReviewPage(screens, env) };
}

/** The page as the test drives it: what it asked the listener for, and what it shows. */
function pageDriver(cdp) {
  const requests = [];
  const problems = [];
  cdp.on((msg) => {
    if (msg.method === "Network.requestWillBeSent") requests.push(new URL(msg.params.request.url).pathname);
    if (msg.method === "Runtime.exceptionThrown") problems.push(`exception: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
    if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") problems.push(`console.error: ${msg.params.args.map((a) => a.value ?? a.description).join(" ")}`);
    // The browser asks for /favicon.ico by itself; the listener has never served one.
    const own = msg.method === "Log.entryAdded" && !(msg.params.entry.url ?? "").endsWith("/favicon.ico");
    if (own && msg.params.entry.level === "error") problems.push(`log: ${msg.params.entry.text} ${msg.params.entry.url ?? ""}`);
  });
  const run = async (expression) => {
    const { result, exceptionDetails } = await cdp.send("Runtime.evaluate", { returnByValue: true, awaitPromise: true, expression: `JSON.stringify((() => { ${expression} })() ?? null)` });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return JSON.parse(result.value);
  };
  /** Polls until `expression` returns true, through a reload (whose evaluations fail until the new page is up). */
  const until = async (expression, what, timeoutMs = 15_000) => {
    const started = Date.now();
    for (;;) {
      try {
        if ((await run(expression)) === true) return;
      } catch {
        // The page is between documents.
      }
      if (Date.now() - started > timeoutMs) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
      await sleep(100);
    }
  };
  const SHOWN = `const c = document.querySelector(".card:not([hidden])");`;
  return {
    requests,
    problems,
    run,
    until,
    shown: () => run(`${SHOWN} return c ? c.dataset.id : null;`),
    text: (cls) => run(`${SHOWN} return c ? c.querySelector(".${cls}").textContent : null;`),
    /** Clicks a control on the page (an id) or on the shown card (a class), and waits for `id` to
     * show, or with `id` null for any other card than the one shown before. Returns the id shown. */
    click: async (target, id, { reload = false } = {}) => {
      const before = await run(`${SHOWN} return c ? c.dataset.id : null;`);
      if (reload) await run(`window.__before = true;`);
      await run(target.startsWith("#") ? `document.querySelector("${target}").click();` : `${SHOWN} c.querySelector(".${target}").click();`);
      const reloaded = reload ? "window.__before === undefined && " : "";
      const wanted = id === null ? `c.dataset.id !== ${JSON.stringify(before)}` : `c.dataset.id === ${JSON.stringify(id)}`;
      await until(`${SHOWN} return ${reloaded}!!c && ${wanted};`, `${id ?? "another card"} after ${target}`);
      return run(`${SHOWN} return c.dataset.id;`);
    },
    choose: (select, value) => run(`const s = document.getElementById("${select}"); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event("change"));`),
    fill: (cls, value) => run(`${SHOWN} c.querySelector(".${cls}").value = ${JSON.stringify(value)};`),
    note: () => run(`return document.getElementById("nav-note").textContent;`),
  };
}

const id = (date, n) => `${date}:${String(n).padStart(3, "0")}`;

if (BROWSERS.length === 0) {
  test("the time review page works in a browser", (t) => {
    t.skip(`no Chrome or Edge found; looked in: ${CANDIDATES.map(([, path]) => path).filter(Boolean).join("; ")} (or set CHROME_PATH)`);
  });
}

for (const [name, executable] of BROWSERS) {
  test(`the time review page loads each day when shown and every control works in ${name}`, { timeout: 180_000 }, async (t) => {
    const { seams, served } = await servedStore(t);
    const base = new URL(served.url).pathname;
    const dayAsks = (date) => pageRequests().filter((p) => p === `${base}day/${date}`).length;
    const imageAsks = () => pageRequests().filter((p) => p.startsWith(`${base}img/`));
    let pageRequests;

    await withBrowser(executable, async (cdp) => {
      const page = pageDriver(cdp);
      pageRequests = () => page.requests;
      for (const domain of ["Runtime", "Log", "Network", "Page"]) await cdp.send(`${domain}.enable`);
      await cdp.send("Page.navigate", { url: served.url });

      // The first card shows with its day's cards fetched, and only the shown slide's screenshot.
      await page.until(`const c = document.querySelector(".card:not([hidden])"); return !!c;`, "the first card");
      assert.equal(await page.shown(), id(DAY1, 1));
      assert.deepEqual(await page.run(`return JSON.parse(document.getElementById("review-index").textContent).filter((i) => i.flagged).map((i) => i.id);`), [id(DAY1, 3), id(DAY2, 1)]);
      assert.equal(dayAsks(DAY1), 1);
      assert.equal(dayAsks(DAY2), 0);
      assert.equal(await page.text("shot-count"), "1 of 2");
      await page.until(`const i = document.querySelector(".card:not([hidden]) .shot:not([hidden]) img"); return i.complete && i.naturalWidth === 1;`, "the first screenshot");
      assert.deepEqual(imageAsks(), [`${base}img/cap1`]);
      await page.click("shot-next", id(DAY1, 1));
      await page.until(`return document.querySelector(".card:not([hidden]) .shot-count").textContent === "2 of 2";`, "the second slide");
      await page.until(`const i = document.querySelector(".card:not([hidden]) .shot:not([hidden]) img"); return i.complete && i.naturalWidth === 1;`, "the second screenshot");
      assert.deepEqual(imageAsks(), [`${base}img/cap1`, `${base}img/cap2`]);
      assert.equal(await page.run(`return document.getElementById("day-clear").textContent;`), "This day is not clear");

      // Next and Previous cross into the next day, which is fetched once.
      await page.click("#next", id(DAY1, 2));
      await page.click("#next", id(DAY1, 3));
      await page.click("#next", id(DAY2, 1));
      assert.equal(dayAsks(DAY2), 1);
      await page.click("#prev", id(DAY1, 3));
      assert.equal(dayAsks(DAY1), 1);

      // Next flagged with the matter filter.
      await page.choose("matter-filter", B);
      await page.run(`document.getElementById("next-flagged").click();`);
      await page.until(`return document.getElementById("nav-note").textContent === "No further block matches.";`, "no further flagged B block");
      await page.choose("matter-filter", A);
      await page.until(`const c = document.querySelector(".card:not([hidden])"); return c.dataset.id === ${JSON.stringify(id(DAY1, 1))};`, "the first A block on the day");
      await page.click("#next-flagged", id(DAY2, 1));
      await page.choose("matter-filter", "");

      // The date picker.
      await page.choose("date-picker", DAY1);
      await page.until(`return document.querySelector(".card:not([hidden])").dataset.id === ${JSON.stringify(id(DAY1, 1))};`, "the picker's day");

      // Merge with next, then Unmerge. The page opens the block each click made or restored.
      assert.match(await page.click("act-merge", null, { reload: true }), new RegExp(`^${DAY1}:\\d{3}$`));
      assert.equal(await page.text("act-undo"), "Unmerge");
      await page.click("act-undo", id(DAY1, 1), { reload: true });

      // Split here at the second screenshot, then Unsplit.
      await page.click("shot-next", id(DAY1, 1));
      await page.until(`return document.querySelector(".card:not([hidden]) .shot-count").textContent === "2 of 2";`, "the second slide again");
      await page.click("act-split", null, { reload: true });
      assert.equal(await page.text("act-undo"), "Unsplit");
      assert.match(await page.run(`return document.querySelector(".card:not([hidden])").textContent;`), new RegExp(`split from ${id(DAY1, 1)}`));
      await page.click("act-undo", id(DAY1, 1), { reload: true });

      // Approve with matter A chosen goes on to the next flagged A block, as Next flagged would: it skips
      // DAY1:003 (flagged, B) for DAY2:001 (flagged, A), and keeps the matter filter.
      const kept = () => page.run(`return [document.getElementById("matter-filter").value, document.getElementById("date-picker").value];`);
      await page.choose("date-picker", DAY1);
      await page.choose("matter-filter", A);
      await page.click("#next", id(DAY1, 2));
      await page.click("act-approve", id(DAY2, 1), { reload: true });
      assert.deepEqual(await kept(), [A, DAY2], "the reload keeps the matter filter and moves to the next flagged block");
      assert.equal(await page.run(`return location.hash.includes("&next");`), false, "a manual reload does not advance again");
      // Back on the approved block, the state poll brings the TimeCamp line the session records, with no reload.
      await page.click("#prev", id(DAY1, 2));
      assert.match(await page.text("review-text"), /^Approved by practitioner at /);
      assert.equal(await page.text("tc-text"), "Waiting for the session to write this to TimeCamp.");
      await page.run(`window.__stayed = true;`);
      timeReviewRecordTimecamp(id(DAY1, 2), "saved", undefined, seams);
      await page.until(`return document.querySelector(".card:not([hidden]) .tc-text").textContent === "Saved to TimeCamp.";`, "the refreshed TimeCamp line", 10_000);
      assert.equal(await page.run(`return window.__stayed === true;`), true);

      // Approve with no further flagged block of the matter stays on the block and says so; a manual
      // reload then stays too.
      await page.choose("matter-filter", B);
      await page.choose("date-picker", DAY2);
      await page.until(`return document.querySelector(".card:not([hidden])").dataset.id === ${JSON.stringify(id(DAY2, 2))};`, "the B block on the second day");
      await page.click("act-approve", id(DAY2, 2), { reload: true });
      assert.equal(await page.note(), "No further block matches.");
      assert.deepEqual(await kept(), [B, DAY2]);
      await page.run(`window.__before = true; location.reload();`);
      await page.until(`const c = document.querySelector(".card:not([hidden])"); return window.__before === undefined && !!c && c.dataset.id === ${JSON.stringify(id(DAY2, 2))};`, "the same block after a manual reload");
      assert.equal(await page.note(), "");

      // Correct with matter B chosen.
      await page.choose("matter-filter", B);
      await page.choose("date-picker", DAY1);
      await page.until(`return document.querySelector(".card:not([hidden])").dataset.id === ${JSON.stringify(id(DAY1, 3))};`, "the B block on the first day");
      await page.run(`document.querySelector(".card:not([hidden]) .act-correct-open").click();`);
      await page.fill("f-description", "Corrected synthetic work");
      await page.click("correct-save", id(DAY1, 3), { reload: true });
      assert.deepEqual(await kept(), [B, DAY1], "the reload keeps the matter filter and the date");
      assert.match(await page.text("review-text"), /^Corrected by practitioner at /);
      assert.equal(await page.text("desc"), "Corrected synthetic work");

      // A fragment naming a matter that is no option falls back to all matters; a plain deep link opens its block.
      const reloadTo = async (hash, shownId) => {
        await page.run(`window.__before = true; location.hash = ${JSON.stringify(hash)}; location.reload();`);
        await page.until(`const c = document.querySelector(".card:not([hidden])"); return window.__before === undefined && !!c && c.dataset.id === ${JSON.stringify(shownId)};`, `${shownId} after loading #${hash}`);
      };
      await reloadTo(`${id(DAY1, 2)}?m=${encodeURIComponent("No Such Matter")}`, id(DAY1, 2));
      assert.equal(await page.run(`return document.getElementById("matter-filter").selectedIndex;`), 0);
      await reloadTo(id(DAY1, 3), id(DAY1, 3));
      assert.deepEqual(await kept(), ["", DAY1]);
      await page.choose("matter-filter", "");

      // Write off, on the other day; that leaves DAY2 with no flagged block but not judged.
      await page.choose("date-picker", DAY2);
      await page.until(`return document.querySelector(".card:not([hidden])").dataset.id === ${JSON.stringify(id(DAY2, 1))};`, "the second day");
      await page.run(`document.querySelector(".card:not([hidden]) .act-writeoff-open").click();`);
      await page.fill("f-reason", "Synthetic goodwill");
      await page.click("writeoff-save", id(DAY2, 1), { reload: true });
      assert.match(await page.text("review-text"), /^Written off by practitioner at .* Reason: Synthetic goodwill$/);
      assert.equal(await page.run(`return document.getElementById("day-clear").textContent;`), "This day is not clear");

      assert.deepEqual(page.problems, [], "expected no console error, uncaught exception or failed load");
    });
  });
}

for (const [name, executable] of BROWSERS) {
  test(`a screenshot not in the folder says why, and Try again shows it once it is there, in ${name}`, { timeout: 120_000 }, async (t) => {
    const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "coclerk-review-browser-")));
    const root = join(scratch, "0. CASE DATA");
    mkdirSync(root, { recursive: true });
    const config = join(scratch, "probanda.json");
    writeFileSync(config, JSON.stringify({ case_data_root: root, page_ports: { timekeeping: await freePort() } }));
    const env = { ...process.env, COCLERK_CONFIG_PATH: config };
    t.after(async () => {
      await closeReviewPages();
      rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });
    stageDay({ env }, DAY1, [{ source: "syncopaid_captures", id: "cap1", capture_id: "cap1", captured_at: `${DAY1}T09:10:00` }], [block("09:00", "09:30", A, { evidence: [{ source: "syncopaid_captures", ref: "cap1" }] })]);
    const screens = join(scratch, "syncopaid-screens");
    mkdirSync(screens);
    const served = await serveReviewPage(screens, env);

    await withBrowser(executable, async (cdp) => {
      const page = pageDriver(cdp);
      for (const domain of ["Runtime", "Log", "Network", "Page"]) await cdp.send(`${domain}.enable`);
      await cdp.send("Page.navigate", { url: served.url });
      const SLIDE = `const s = document.querySelector(".card:not([hidden]) .shot:not([hidden])");`;
      await page.until(`${SLIDE} const m = s && s.querySelector(".shot-missing"); return !!m && !m.hidden && m.textContent !== "";`, "the missing-screenshot line");
      assert.equal(
        await page.run(`${SLIDE} return s.querySelector(".shot-missing").textContent;`),
        "This screenshot has not been unlocked on this computer. Ask Claude to unlock this day's screenshots, then click Try again."
      );
      assert.equal(await page.run(`${SLIDE} return s.querySelector("img").hidden;`), true);

      writeFileSync(join(screens, "cap1.png"), PNG);
      await page.run(`${SLIDE} s.querySelector(".shot-retry").click();`);
      await page.until(`${SLIDE} const i = s.querySelector("img"); return !i.hidden && i.complete && i.naturalWidth === 1;`, "the screenshot after Try again");
      assert.equal(await page.run(`${SLIDE} return s.querySelector(".shot-missing").hidden;`), true);
      // The two 404s the browser logs for the missing file are the only problems.
      assert.deepEqual(page.problems.filter((p) => !/404/.test(p)), []);
    });
  });
}

for (const [name, executable] of BROWSERS) {
  test(`a ticked Remember box sends the call number with the Approve in ${name}`, { timeout: 120_000 }, async (t) => {
    const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "coclerk-review-browser-")));
    const root = join(scratch, "0. CASE DATA");
    mkdirSync(root, { recursive: true });
    const config = join(scratch, "probanda.json");
    writeFileSync(config, JSON.stringify({ case_data_root: root, page_ports: { timekeeping: await freePort() } }));
    const env = { ...process.env, COCLERK_CONFIG_PATH: config, COCLERK_TIME_REVIEW_WAIT_MS: "5000" };
    t.after(async () => {
      await closeReviewPages();
      rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });
    const call = { number: "+16045550100", direction: "Incoming", name: null, known_as: [], provider: "telus", result: "answered", seconds: 60 };
    const line = { source: "telus_calls", kind: "line", ids: ["c1"], count: 1, start: `${DAY1}T16:00:00Z`, end: `${DAY1}T16:01:00Z`, abuts: "-", summary: "Synthetic call", calls: [call] };
    stageDay({ env }, DAY1, [line], [block("09:00", "09:30", A, { matter_basis: "identifier_leap_uncovered", evidence: [{ source: "telus_calls", ref: "c1" }] })]);
    const served = await serveReviewPage(undefined, env);

    await withBrowser(executable, async (cdp) => {
      const page = pageDriver(cdp);
      for (const domain of ["Runtime", "Log", "Network", "Page"]) await cdp.send(`${domain}.enable`);
      await cdp.send("Page.navigate", { url: served.url });
      await page.until(`const c = document.querySelector(".card:not([hidden])"); return !!c;`, "the call card");
      await page.run(`document.querySelector(".card:not([hidden]) .f-remember").click();`);
      await page.click("act-approve", id(DAY1, 1), { reload: true });
      assert.deepEqual((await waitClick(env)).remember, { number: "6045550100", matter: A });
      assert.deepEqual(page.problems, [], "expected no console error, uncaught exception or failed load");
    });
  });
}
