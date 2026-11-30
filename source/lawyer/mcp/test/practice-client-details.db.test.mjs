// The client details import end to end (plan of 2026-11-29): a synthetic export read into the
// firm-wide contacts. Rows match matters by number first and by name only when both numbers
// are missing, joint clients split, a bracketed contact person is tied to the organization, an
// uncertain group is written only on its own answer, a refused group stays unwritten with its
// question, a repeat writes nothing twice, and a birth date never leaves the spreadsheet.
// Every name, number and detail is made up.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import { xlsxBytes } from "./helpers/xlsx-fixture.mjs";

const { PracticeStore } = await import("../build/practice/store.js");
const writes = await import("../build/tools/practice/writes.js");
const contacts = await import("../build/tools/practice/contacts.js");
const details = await import("../build/tools/practice/client-details.js");

const HEADERS = ["Client No", "Matter No", "Client Name", "Contact Title", "Email", "Phone", "Date of Birth", "Trust Balance", "Opened"];
const ROWS = [
  ["C-1", "L101", "Ann Sample", null, "ann@example.com", "604-555-0101", "1970-01-01", 1500, { date: 43539 }],
  ["C-2", "L102", "Example Holdings Ltd. (Attn: Dee Example)", "Director", "office@example.org", null, null, null, null],
  ["C-3", null, "John and Jane Doe", null, null, "604-555-0103", "1971-02-02", null, null],
  [null, null, "Bo Tester", null, null, null, null, null, null],
  [null, "L999", "Nobody Known", null, null, null, null, null, null],
  ["C-6", "L106", "Cy Sample", null, "cy@example.net", null, null, null, null],
  ["C-1", "L101", "Ann Sample", null, "ann@example.com", null, null, null, null],
];
const MAPPING = {
  client_number: "Client No", matter_number: "Matter No", name: "Client Name", contact_person_title: "Contact Title",
  emails: ["Email"], phones: ["Phone"], opened: "Opened",
};

async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "client-details-db-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cloud = await startFakeCloud(t);
  const store = new PracticeStore({ ...process.env, ...cloud.env, COCLERK_DB_PATH: join(dir, `${randomUUID()}.db`), LOCALAPPDATA: dir });
  const matter = (client, name, num) => writes.upsert_client_matter(store, { client_num: client, name, matt_num: num, file_number: `F-${num}` });
  await matter("C-1", "Sample, Ann", "L101");
  await matter("C-2", "Example Holdings Ltd.", "L102");
  await matter("C-3", "Doe, John and Jane", "L103");
  await matter("C-3", "Doe, John and Jane", "L104");
  await matter("C-5", "Bo Tester", "L105");
  await matter("C-6", "Cy Sample", "L106");
  const ann = await contacts.upsert_contact(store, { entity: "person", name: "Ann Sample", emails: ["ann@example.com"] });
  const cy = await contacts.upsert_contact(store, { entity: "person", name: "Cy Sample", phones: ["250-555-0199"] });
  const path = join(dir, "Client Details 2026-11-29.xlsx");
  writeFileSync(path, xlsxBytes({ Clients: [HEADERS, ...ROWS] }));
  return { store, cloud, path, ann: ann.contact_id, cy: cy.contact_id };
}

const byName = (scan) => new Map(scan.groups.map((group) => [group.members[0].name, group]));

test("without a mapping the scan proposes one from the headers and names the columns left in the spreadsheet", async (t) => {
  const { store, path } = await setup(t);
  const before = store.rows("contact").length;
  const scan = await details.client_details_scan(store, { path });
  assert.equal(scan.stage, "mapping");
  assert.equal(scan.row_count, ROWS.length);
  assert.equal(scan.proposed_mapping.client_number, "Client No");
  assert.equal(scan.proposed_mapping.matter_number, "Matter No");
  assert.equal(scan.proposed_mapping.name, "Client Name");
  assert.deepEqual(scan.not_imported.map((entry) => entry.column), ["Date of Birth", "Trust Balance"]);
  assert.equal(store.rows("contact").length, before, "nothing written");
});

test("the dry run matches, splits, groups and flags, and writes nothing", async (t) => {
  const { store, cloud, path, ann, cy } = await setup(t);
  const sent = cloud.writes().length;
  const scan = await details.client_details_scan(store, { path, mapping: MAPPING });
  assert.equal(cloud.writes().length, sent, "a scan sends no write");
  assert.equal(scan.stage, "plan");
  assert.deepEqual(scan.counts, { new: 4, adds_details: 1, unchanged: 0, uncertain: 1, with_conflicts: 3, left_out: 1 });
  const groups = byName(scan);

  const annGroup = groups.get("Ann Sample");
  assert.deepEqual(annGroup.rows, [2, 8], "two rows naming one contact are one group");
  assert.equal(annGroup.status, "adds_details");
  assert.equal(annGroup.members[0].contact_id, ann);
  assert.match(annGroup.line, /phone 604-555-0101/);
  assert.match(annGroup.line, /L101 from 2019-03-15/);
  assert.match(annGroup.line, /billing name on file for client C-1 is "Sample, Ann"/);

  const org = groups.get("Example Holdings Ltd.");
  assert.deepEqual(org.members.map((m) => [m.kind, m.name, m.entity, m.match]),
    [["client", "Example Holdings Ltd.", "organization", "new"], ["contact_person", "Dee Example", "person", "new"]]);

  assert.match(groups.get("John Doe").line, /client on L103, L104/, "a client number names every matter of that client");
  assert.match(groups.get("Jane Doe").line, /client on L103, L104/);
  assert.match(groups.get("Bo Tester").line, /client on L105/, "no number: matched by the billing client's name");

  const cyGroup = groups.get("Cy Sample");
  assert.equal(cyGroup.status, "uncertain");
  assert.deepEqual(cyGroup.members[0].candidates.map((c) => c.id), [cy]);

  assert.deepEqual(scan.left_out, [{ row: 6, name: "Nobody Known", reason: "no matter numbered L999 is recorded" }]);
  const report = readFileSync(scan.report_path, "utf-8");
  assert.match(report, /Date of Birth: client identification detail/);
  assert.match(report, /Trust Balance: accounting figure/);
  assert.doesNotMatch(report, /1970-01-01|1971-02-02|1500/);
});

test("apply writes only the approved groups; an uncertain group needs its own answer; a repeat writes nothing twice", async (t) => {
  const { store, cloud, path, ann, cy } = await setup(t);
  const scan = await details.client_details_scan(store, { path, mapping: MAPPING });
  const groups = byName(scan);
  const plain = scan.groups.filter((group) => group.status !== "uncertain").map((group) => ({ group_id: group.group_id }));
  const cyId = groups.get("Cy Sample").group_id;

  await assert.rejects(details.client_details_apply(store, { plan_id: scan.plan_id, groups: [...plain, { group_id: cyId }] }),
    /needs the practitioner's answer first/);
  assert.equal(store.rows("contact").length, 2, "a refused call writes nothing");

  const applied = await details.client_details_apply(store, { plan_id: scan.plan_id, groups: plain });
  assert.equal(applied.written.length, 5);
  assert.deepEqual(applied.remaining, [cyId]);
  const all = store.rows("contact");
  assert.deepEqual(all.map((row) => row.name).sort(),
    ["Ann Sample", "Bo Tester", "Cy Sample", "Dee Example", "Example Holdings Ltd.", "Jane Doe", "John Doe"]);
  assert.deepEqual(all.find((row) => row.id === ann).phones, ["604-555-0101"], "details are added to the recorded contact");
  const john = all.find((row) => row.name === "John Doe");
  assert.match(john.note, /Client Details 2026-11-29\.xlsx/);
  const org = all.find((row) => row.name === "Example Holdings Ltd.");
  const dee = all.find((row) => row.name === "Dee Example");
  assert.deepEqual(store.rows("affiliation").map((row) => [row.person_id, row.organization_id, row.title]), [[dee.id, org.id, "Director"]]);
  const annRole = store.rows("matter_role").find((row) => row.contact_id === ann);
  assert.equal(annRole.from, "2019-03-15");
  assert.doesNotMatch(JSON.stringify([...store.items()]), /1970-01-01|1971-02-02/);
  assert.doesNotMatch(JSON.stringify(cloud.writes()), /Ann Sample|ann@example\.com|1970-01-01/);

  const settled = await details.client_details_apply(store, {
    plan_id: scan.plan_id, groups: [{ group_id: cyId, members: { m1: { action: "existing", contact_id: cy } } }],
  });
  assert.equal(settled.written.length, 1);
  assert.equal(settled.remaining_count, 0);
  assert.deepEqual(store.rows("contact").find((row) => row.id === cy).emails, ["cy@example.net"]);
  assert.deepEqual((await contacts.contact_checks(store, {})).matters_without_client, []);

  const count = store.rows("contact").length + store.rows("matter_role").length;
  const again = await details.client_details_apply(store, { plan_id: scan.plan_id, groups: plain });
  assert.equal(again.already_written.length, plain.length);
  const rescan = await details.client_details_scan(store, { path, mapping: MAPPING });
  assert.equal(rescan.counts.unchanged, 6, "a later run of the same export finds everything recorded");
  assert.equal(store.rows("contact").length + store.rows("matter_role").length, count);
});

test("a group Probanda's Cloud refuses is not saved and returns its question; the others still write", async (t) => {
  const { store, cloud, path } = await setup(t);
  const scan = await details.client_details_scan(store, { path, mapping: MAPPING });
  const bo = byName(scan).get("Bo Tester").group_id;
  cloud.refuse = (body) => (body.tool === "client_details_apply" && body.ops.length === 2 && body.ops[0].kind === "contact" && !refusedOnce++ ? "Is this the client?" : undefined);
  let refusedOnce = 0;
  const applied = await details.client_details_apply(store, { plan_id: scan.plan_id, groups: [{ group_id: bo }, { group_id: byName(scan).get("John Doe").group_id }] });
  assert.equal(applied.refused.length, 1);
  assert.equal(applied.refused[0].question, "Is this the client?");
  assert.equal(applied.written.length, 1);
  assert.equal(store.rows("contact").filter((row) => row.name === "Bo Tester").length, 0);
});
