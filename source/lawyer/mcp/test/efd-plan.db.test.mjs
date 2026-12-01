// The EFD plan (examination for discovery plan) kind: a general Writing on _NoVenue's shipped
// `efd-plan.md` layout, read here into the fixture's firm overlay (helpers/general-writing-fixture.mjs).
// Its four projections print the examination details, the preliminaries, the topics with their goals,
// questions and exhibits, and the table of exhibits shown. It is internal: no gate row, no Deliver.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { generalWritingFixture, NO_VENUE_TREE } from "./helpers/general-writing-fixture.mjs";
import { knowledgeFile } from "./helpers/knowledge-fixture.mjs";
import { boardDataOf } from "./fixtures/forms-render-seeds.mjs";

const { submissionFormsRender } = await import("../build/submission/forms.js");
const { extractJsonBlock } = await import("../build/knowledge/declared-layout.js");

const SHIPPED = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "skills", "draft", "references", "CAN", "BC", "_NoVenue", "Documents", "efd-plan.md");
const DOCS = "draft/CAN/FX/_NoVenue/Documents";
const CLIENT = { clientName: "Ada Client", clientNo: "0001", matterNo: "L0000" };
const NOW = "2026-12-01 10:00";
const TITLE = "Examination for Discovery Plan for Doe, Jane";

const render = (g, id) => ({ ...submissionFormsRender(g.dbPath, id, CLIENT, "mockup", undefined, undefined, undefined, NOW), board: boardDataOf(g.dbPath, id, CLIENT, NOW) });
const markdownOf = (result) => result.documents.find((d) => d.document_type === "General_writing").markdown;
const headerOf = (md) => md.slice(0, md.indexOf("\n---\n") + "\n---\n".length);
const openItemsOf = (result) => result.board.criteria.find((c) => c.id === "open-items");
const lineIndex = (md, re) => md.split("\n").findIndex((l) => re.test(l));
/** The preliminaries: from the ground rules to the first topic heading. */
const preliminariesOf = (md) => md.slice(md.indexOf("Ground rules:"), md.indexOf("\n## "));

const TERMS = "{party:52}* = the Company | corporation\n{party:51} = Mr. Other | person";
const SOURCES = [
  "{exhibit:61} = 3.12 | Supply Agreement dated 3 May 2021 | {party:51},{party:52}",
  "{exhibit:60} = 9.99 | Not this copy | {party:51},{party:52}",
  "{exhibit:62} = 1.3 | Invoice No. 7 dated 1 June 2021 | {party:52}",
].join("\n");
const TOPICS = `# The supply agreement

goal: admit-fact | The Company signed the agreement on 3 May 2021

goal: request-production | Board minutes approving the agreement

You signed the agreement on behalf of the Company? [NOCC para. 33]

Who negotiated the agreement?

# Delivery

goal: information | The dates of each delivery

When was the first delivery made?

Who received it?

{exhibit:60}

Is that your signature on page 4?

# Payment

goal: exhaust-memory | Every payment made

{exhibit:62}

Was this invoice paid?

Is there any other payment you recall?`;

/** An EFD plan on proceeding 5 (Vancouver Registry, S-123456): Ada the client Plaintiff, Bert and
 * Northwind the two Defendants. Documents 60 and 61 are two copies of one document, 61 the best;
 * 62 is alone in its group. `prose` holds the slots to write; a null value leaves the slot unwritten. */
async function plan(t, prose = {}) {
  const g = await generalWritingFixture(t);
  g.f.local(`${DOCS}/kinds.local.json`, {
    kinds: [{ file: "efd-plan", name: "EFD plan", recipient: "internal", aliases: [{ name: "efd_plan", source: "agent", ref: "L0000", recorded: "2026-12-01" }] }],
  });
  g.f.local(`${DOCS}/efd-plan.md`, knowledgeFile(null, extractJsonBlock(readFileSync(SHIPPED, "utf-8"), SHIPPED, true)));
  await g.execute(`
INSERT INTO proceedings (id, matter_reference, forum, registry, file_number) VALUES (5, 'L0000', NULL, 'Vancouver', 'S-123456');
INSERT INTO parties (id, proceeding_id, name, role, ordinal, is_client, case_party_id) VALUES
  (50, 5, 'Ada Client', 'Plaintiff', 1, 1, 1), (51, 5, 'Bert Other', 'Defendant', 2, 0, 2), (52, 5, 'Northwind Trading Inc.', 'Defendant', 3, 0, NULL);
INSERT INTO documents (id, proceeding_id, label, is_best_copy) VALUES (60, 5, 'Supply Agreement', 0), (61, 5, 'Supply Agreement', 1), (62, 5, 'Invoice 7', 0);
`);
  const { filing_id: id } = await g.create({ proceeding_id: 5, tree: NO_VENUE_TREE, kind: "efd_plan", recipient: "internal", title: TITLE });
  const slots = { witness: "Jane Doe", preparation: "Read the Company's List of Documents.\n\nOrder the transcript of the first examination.", terms_defined: TERMS, exhibit_sources: SOURCES, topics: TOPICS, ...prose };
  for (const [slot, text] of Object.entries(slots)) if (text !== null) await g.prose(id, slot, text);
  return { g, id };
}

test("an EFD plan prints its header, title block, checklist, preliminaries, topics, closing questions and exhibit table, with no date, addressee, Re or H1", async (t) => {
  const { g, id } = await plan(t);
  const result = render(g, id);
  const md = markdownOf(result);
  const header = headerOf(md);
  assert.match(header, /^Document Type: EFD plan$/m);
  assert.match(header, new RegExp(`^Document Name: ${TITLE}$`, "m"));
  assert.doesNotMatch(header, /Document Date/);
  assert.doesNotMatch(md, /^# /m);
  assert.doesNotMatch(md, /^(To|Re|cc):/m);

  assert.match(md, /^<hr>\*\*Examination for Discovery\*\*\nof Jane Doe( 🧐)?\n<hr>$/m);
  assert.match(md, /^Time: \[date and time the examination is scheduled to commence\]$/m);
  assert.match(md, /^Location: \[address where the examination will be conducted\]$/m);
  assert.match(md, /^- \[ \] A copy of the pleadings\n- \[ \] Read the Company's List of Documents\.\n- \[ \] Order the transcript of the first examination\.( 🧐)?$/m);

  assert.match(md, /^- \[ \] You are a party to this proceeding, Vancouver Registry, Court File No\. S-123456\?$/m);
  assert.match(md, /^- \[ \] For convenience, I'd like to refer to Northwind Trading Inc\. as 'the Company'\. Will you understand which corporation I am talking about when I say 'the Company'\?$/m);
  assert.match(md, /^- \[ \] For convenience, I'd like to refer to Bert Other as 'Mr\. Other'\. Will you understand which person I am talking about when I say 'Mr\. Other'\?$/m);

  assert.match(
    md,
    /^## The supply agreement\n\nGoals:\n- \[ \] Admit a specific fact: The Company signed the agreement on 3 May 2021\n- \[ \] Request production of a document: Board minutes approving the agreement\n\n- \[ \] 1\. You signed the agreement on behalf of the Company\? \(NOCC para\. 33\)$/m
  );
  assert.match(md, /^Goals:\n- \[ \] Provide specific information: The dates of each delivery$/m);
  assert.match(md, /^Goals:\n- \[ \] Exhaust memory: Every payment made$/m);
  assert.match(md, /^- \[ \] 8\. .*documents.*not yet produced/m);
  assert.match(md, /^- \[ \] 9\. .*correct or add to/m);
  assert.match(md, /^- \[ \] 10\. .*reserve.*continue/m);
  assert.match(md, /^\| Description \| Source \| Number \|$/m);

  const open = openItemsOf(result);
  assert.deepEqual([open.state, open.items], ["met", []]);
});

test("Time and Location print from their slots", async (t) => {
  const { g, id } = await plan(t, { time: "10:00 a.m. on 3 March 2027", location: "Fixture Reporting, 1 Main Street, Vancouver" });
  const md = markdownOf(render(g, id));
  assert.match(md, /^Time: 10:00 a\.m\. on 3 March 2027( 🧐)?$/m);
  assert.match(md, /^Location: Fixture Reporting, 1 Main Street, Vancouver( 🧐)?$/m);
  assert.doesNotMatch(md, /scheduled to commence|will be conducted/);
});

test("with no interpreter, the ground rules are the court reporter's alone and never ask the witness to swear or affirm", async (t) => {
  const { g, id } = await plan(t);
  const prelim = preliminariesOf(markdownOf(render(g, id)));
  assert.match(prelim, /court reporter/);
  assert.doesNotMatch(prelim, /interpret/i);
  assert.doesNotMatch(prelim, /swear|affirm/i);
});

test("with an interpreter, the ground rules ask for answers in the witness's own language after the full interpretation, and never mention swearing or affirming", async (t) => {
  const { g, id } = await plan(t, { interpreter: "Mandarin, Lee Interpreting" });
  const prelim = preliminariesOf(markdownOf(render(g, id)));
  assert.match(prelim, /own language/);
  assert.match(prelim, /interpreter has finished/);
  assert.match(prelim, /do not understand a question, or the interpretation/);
  assert.doesNotMatch(prelim, /swear|affirm/i);
});

test("questions in parts of 2, 3 and 2 number 1 to 7 across the parts, and the closing questions 8 to 10 follow the last part", async (t) => {
  const { g, id } = await plan(t);
  const md = markdownOf(render(g, id));
  const numbers = [...md.matchAll(/^- \[ \] (\d+)\. /gm)].map((m) => Number(m[1]));
  assert.deepEqual(numbers, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.ok(lineIndex(md, /^- \[ \] 3\. When was the first delivery made\?$/) > lineIndex(md, /^## Delivery$/));
  assert.ok(lineIndex(md, /^- \[ \] 6\. Was this invoice paid\?$/) > lineIndex(md, /^## Payment$/));
  assert.ok(lineIndex(md, /^- \[ \] 8\. /) > lineIndex(md, /^- \[ \] 7\. Is there any other payment you recall\?/));
});

test("an exhibit token between questions 4 and 5 prints its subsection there, and the exhibit table lists each exhibit once in the order shown, in three columns", async (t) => {
  const { g, id } = await plan(t, { topics: `${TOPICS}\n\n{exhibit:61}\n\nAnything else?` });
  const md = markdownOf(render(g, id));
  const ex = lineIndex(md, /^### Ex\. ___ \*\*The Defendants' document 3\.12 - Supply Agreement dated 3 May 2021\*\*$/);
  assert.ok(ex > lineIndex(md, /^- \[ \] 4\. Who received it\?$/));
  assert.ok(ex < lineIndex(md, /^- \[ \] 5\. Is that your signature on page 4\?$/));
  const table = md.slice(md.indexOf("## Exhibits shown")).split("\n## ")[0].split("\n").filter((l) => l.startsWith("|"));  assert.deepEqual(table, [
    "| Description | Source | Number |",
    "|---|---|---|",
    "| Supply Agreement dated 3 May 2021 | The Defendants' document | 3.12 |",
    "| Invoice No. 7 dated 1 June 2021 | The Company's document | 1.3 |",
  ]);
});

test("a joint list's exhibit is the Defendants' document and a partial list's the examinee's, each numbered from the best copy, not the token's own row", async (t) => {
  const { g, id } = await plan(t);
  const md = markdownOf(render(g, id));
  assert.match(md, /^### Ex\. ___ \*\*The Defendants' document 3\.12 - Supply Agreement dated 3 May 2021\*\*$/m);
  assert.match(md, /^### Ex\. ___ \*\*The Company's document 1\.3 - Invoice No\. 7 dated 1 June 2021\*\*$/m);
  assert.doesNotMatch(md, /9\.99|Not this copy/);
});

test("a partial list's exhibit with no examinee short name defined is an open item", async (t) => {
  const { g, id } = await plan(t, { terms_defined: "{party:51} = Mr. Other | person" });
  const result = render(g, id);
  const open = openItemsOf(result);
  assert.equal(open.state, "unmet");
  assert.deepEqual(open.items, ["examinee short name not defined in terms_defined"]);
});

test("an unknown goal key is an open item", async (t) => {
  const { g, id } = await plan(t, { topics: "# Background\n\ngoal: admit-everything | Everything\n\nWhere do you live?" });
  const open = openItemsOf(render(g, id));
  assert.equal(open.state, "unmet");
  assert.deepEqual(open.items, ['topics goal key "admit-everything" unknown']);
});

test("an EFD plan is internal: no gate row, no Deliver job, and a Deliver an earlier save left on it is skipped as internal", async (t) => {
  const { g, id } = await plan(t);
  const board = render(g, id).board;
  assert.deepEqual(board.criteria.map((c) => c.id), ["open-items", "counsel-review"]);
  assert.equal(board.tickets.find((tk) => tk.title === "Deliver"), undefined);
  await g.execute(
    `INSERT INTO tickets (proceeding_id, filing_id, title, intent, kind, priority, billing_anchor, created)
       VALUES (5, ${id}, 'Deliver', 'Send this letter to its recipients and record it as sent.', 'work', 0, 'L0000|efd plan', '2026-12-01T09:00');`
  );
  const deliver = render(g, id).board.tickets.find((tk) => tk.title === "Deliver");
  assert.deepEqual(deliver.dispatch_skips, [{ reason: "practitioner_own" }, { reason: "internal" }]);
});
