// The client details import (plan of 2026-11-29): reads a client details export (.xlsx or
// CSV) into the firm-wide contacts (ADR 0009), as contacts, affiliations and client roles.
//
//   client_details_scan without `mapping`: the sheet's headers and a proposed mapping, which the
//     practitioner confirms once. Writes nothing.
//   client_details_scan with `mapping`: matches each row to its matters (client or matter number
//     first, the name only when both are missing), splits joint clients and bracketed contact
//     people, groups rows that name the same contact, matches each group against the recorded
//     contacts, and saves a plan and its dry-run report. Writes nothing to practice data.
//   client_details_apply: writes exactly the groups the practitioner approved, one write per
//     group, each checked by Probanda's Cloud. A refused group is left unwritten with its question.
//
// Identification details (birth date, ID, occupation, source of funds) and accounting figures
// (trust balances, amounts owing, rates) are never read into a field or a note: no mapping field
// can hold them, and the report names those columns as left in the spreadsheet.

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { defaultStateDir } from "../../../../../mcp-shared/dpapi-store.js";
import { emailKey, matchKeys, matchReasons, normalizeName, phoneDigits } from "../../contact-match.js";
import { DataServerError, ValidationError } from "../../errors.js";
import { today } from "../../knowledge/common.js";
import { rowsOf, type Row } from "../../practice/items.js";
import type { OpSpec } from "../../practice/ops.js";
import { readSheet, type SheetRow } from "../../practice/spreadsheet.js";
import type { PracticeStore } from "../../practice/store.js";
import { contactOp } from "./contacts.js";
import { newId, normalizeMattNum } from "./shared.js";

type Args = Record<string, unknown>;

// ---- the mapping ----

const SINGLE_FIELDS = [
  "client_number", "matter_number", "name", "first_name", "last_name", "entity",
  "contact_person", "contact_person_title", "opened",
] as const;
const LIST_FIELDS = ["other_names", "emails", "phones"] as const;
const ADDRESS_PARTS = ["street", "city", "region", "postal_code", "country"] as const;

export interface AddressColumns {
  label?: string;
  street?: string;
  city?: string;
  region?: string;
  postal_code?: string;
  country?: string;
}

export interface Mapping {
  client_number?: string;
  matter_number?: string;
  name?: string;
  first_name?: string;
  last_name?: string;
  entity?: string;
  contact_person?: string;
  contact_person_title?: string;
  opened?: string;
  other_names?: string[];
  emails?: string[];
  phones?: string[];
  addresses?: AddressColumns[];
}

const IDENTIFICATION = /birth|\bdob\b|passport|driver|licen[cs]e|\bsin\b|social insurance|occupation|employer|employment|source of (funds|wealth)|identification|\bid (type|no|number|verified|checked)\b|verif/i;
const ACCOUNTING = /trust|balance|owing|outstanding|retainer|hourly|\brates?\b|unbilled|\bwip\b|\bfees?\b|billed|receivable/i;

/** Why a column is never imported, or null for a column that may be mapped. */
export function heldBack(header: string): string | null {
  if (IDENTIFICATION.test(header)) return "client identification detail: not stored anywhere, left in the spreadsheet";
  if (ACCOUNTING.test(header)) return "accounting figure: not imported from this file, left in the spreadsheet";
  return null;
}

const squash = (header: string): string => header.toLowerCase().replace(/[^a-z0-9#]+/g, " ").trim();

/** The mapping the headers suggest. Every proposal is for the practitioner to confirm or correct. */
export function proposeMapping(headers: string[]): Mapping {
  const mapping: Mapping = {};
  const free = headers.filter((header) => header && heldBack(header) === null);
  const take = (test: RegExp, except?: RegExp): string | undefined => {
    const found = free.find((header) => test.test(squash(header)) && !(except && except.test(squash(header))));
    if (found) free.splice(free.indexOf(found), 1);
    return found;
  };
  const all = (test: RegExp, except?: RegExp): string[] => {
    const found = free.filter((header) => test.test(squash(header)) && !(except && except.test(squash(header))));
    for (const header of found) free.splice(free.indexOf(header), 1);
    return found;
  };
  mapping.client_number = take(/^(client|cli|account)( (no|num|number|#|id|code))$|^client#$/);
  mapping.matter_number = take(/^(matter|file)( (no|num|number|#|id|code|ref|reference))?$/);
  mapping.first_name = take(/^(client )?(first name|given names?|first)$/);
  mapping.last_name = take(/^(client )?(last name|surname|family name|last)$/);
  mapping.name = take(/^(client( full)?|full|display|account|billing)? ?name$|^client$/);
  mapping.entity = take(/^(entity|entity type|client type|type of client|party type|individual or company)$/);
  mapping.other_names = all(/\baka\b|also known|other names?|alias|formerly|\bnee\b/);
  mapping.emails = all(/e ?mail/);
  mapping.phones = all(/phone|\btel\b|telephone|mobile|\bcell\b|\bfax\b/);
  mapping.contact_person = take(/^(contact( person| name)?|attention|attn|representative|primary contact)$/);
  mapping.contact_person_title = take(/^(contact )?(title|position|role)$/);
  mapping.opened = take(/^(date )?opened( date| on)?$|^open(ed)? date$|^(matter|file) open(ed)?( date)?$/);
  const street = take(/^((mailing|street|home|business|billing) )?address( line)?( 1)?$|^street$/, /e ?mail/);
  const city = take(/^city$|^town$|^municipality$/);
  const region = take(/^(province|prov|state|region|province state)$/);
  const postal = take(/^(postal( code)?|zip( code)?|post code|postcode)$/);
  const country = take(/^country$/);
  if (street || city || region || postal) {
    mapping.addresses = [Object.fromEntries(Object.entries({ street, city, region, postal_code: postal, country }).filter(([, v]) => v)) as AddressColumns];
  }
  for (const key of Object.keys(mapping) as (keyof Mapping)[]) {
    const value = mapping[key];
    if (value === undefined || (Array.isArray(value) && value.length === 0)) delete mapping[key];
  }
  return mapping;
}

/** The mapping as given, checked against the sheet's headers. */
export function checkMapping(raw: unknown, headers: string[]): Mapping {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new ValidationError("mapping must be an object of field to column header");
  const given = raw as Record<string, unknown>;
  const known = new Set<string>([...SINGLE_FIELDS, ...LIST_FIELDS, "addresses"]);
  const unknown = Object.keys(given).filter((key) => !known.has(key));
  if (unknown.length) throw new ValidationError(`mapping has no field ${unknown.join(", ")}. Fields: ${[...known].join(", ")}`);
  const present = new Set(headers);
  const column = (value: unknown, label: string): string => {
    if (typeof value !== "string" || !present.has(value)) throw new ValidationError(`mapping.${label} names no column of this sheet: ${JSON.stringify(value)}`);
    if (heldBack(value) && !/number|matter_number|client_number/.test(label)) {
      throw new ValidationError(`mapping.${label} names "${value}", which is not imported (${heldBack(value)}). Nothing was read.`);
    }
    return value;
  };
  const mapping: Mapping = {};
  for (const field of SINGLE_FIELDS) if (given[field] != null) mapping[field] = column(given[field], field);
  for (const field of LIST_FIELDS) {
    if (given[field] == null) continue;
    if (!Array.isArray(given[field])) throw new ValidationError(`mapping.${field} must be a list of column headers`);
    mapping[field] = (given[field] as unknown[]).map((value, index) => column(value, `${field}[${index}]`));
  }
  if (given.addresses != null) {
    if (!Array.isArray(given.addresses)) throw new ValidationError("mapping.addresses must be a list of {label, street, city, region, postal_code, country}");
    mapping.addresses = (given.addresses as unknown[]).map((entry, index) => {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) throw new ValidationError(`mapping.addresses[${index}] must be an object`);
      const parts = entry as Record<string, unknown>;
      const out: AddressColumns = {};
      if (parts.label != null) out.label = String(parts.label);
      for (const part of ADDRESS_PARTS) if (parts[part] != null) out[part] = column(parts[part], `addresses[${index}].${part}`);
      return out;
    });
  }
  if (!mapping.name && !mapping.first_name && !mapping.last_name) throw new ValidationError("mapping needs the client's name: name, or first_name and last_name");
  return mapping;
}

// ---- reading rows into parties ----

type Entity = "person" | "organization";

interface Party {
  name: string;
  entity: Entity;
  other_names: string[];
  note?: string;
  doubts: string[];
}

interface RowRead {
  row: number;
  raw_name: string;
  parties: Party[];
  contact_people: Array<{ name: string; title?: string }>;
  emails: string[];
  phones: string[];
  addresses: Array<Record<string, string>>;
  opened: string | null;
  client_number: string;
  matter_number: string;
}

const ORGANIZATION = /\b(ltd|limited|inc|incorporated|corp|corporation|llp|lp|llc|co|company|society|association|partnership|holdings|enterprises|group|ventures|bank|credit union|foundation|properties|industries|services|consulting|solutions|international|strata|cooperative|co-op)\b\.?/i;
const ESTATE = /\bestate\b|\bexecut(or|rix)\b|\badministrat(or|rix)\b|\btrustee\b/i;
const ATTENTION = /^(attn:?|attention:?|c\/o|care of|contact:?)\s*/i;
const ALSO = /^(aka|a\.k\.a\.|also known as|formerly|nee|née)\s+/i;

function entityFrom(cell: string): Entity | null {
  if (/indiv|person|natural|human/i.test(cell)) return "person";
  if (/corp|compan|organi[sz]|society|partner|business|ltd|inc|firm|government|body|estate|trust/i.test(cell)) return "organization";
  return null;
}

const splitList = (value: string): string[] => value.split(/[;\n]|,(?=\s*\S+@)|\s+\/\s+/).map((part) => part.trim()).filter(Boolean);

/** Splits "John and Jane Smith", "Smith, John & Jane" or "John Smith; Jane Doe" into one name each. */
export function splitJoint(raw: string): string[] {
  const text = raw.trim();
  const comma = /^([^,&]+),\s*([^,]+)$/.exec(text);
  if (comma && /\s(and|&)\s/i.test(comma[2])) {
    return comma[2].split(/\s+(?:and|&)\s+/i).map((first) => `${first.trim()} ${comma[1].trim()}`);
  }
  const parts = text.split(/\s+(?:and|&)\s+|\s*;\s*|\s+\/\s+/i).map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2) return [text];
  const last = parts[parts.length - 1].split(/\s+/);
  const surname = last.length >= 2 ? last[last.length - 1] : "";
  return parts.map((part) => (part.split(/\s+/).length === 1 && surname ? `${part} ${surname}` : part));
}

/** The parties a row's name stands for, and any contact person named in brackets. */
export function readName(raw: string, entityCell: string, personColumns: boolean): { parties: Party[]; contact_people: string[] } {
  const declared = entityFrom(entityCell);
  let name = raw.trim().replace(/\s+/g, " ");
  const bracket = /^(.*?)\s*[([]([^)\]]+)[)\]]\s*$/.exec(name);
  let inner = "";
  if (bracket && bracket[1]) {
    name = bracket[1].trim();
    inner = bracket[2].trim();
  }
  const otherNames: string[] = [];
  const contactPeople: string[] = [];
  const doubts: string[] = [];
  if (inner && ALSO.test(inner)) otherNames.push(inner.replace(ALSO, "").trim());

  if (ESTATE.test(name) || (inner && ESTATE.test(inner))) {
    // An estate: the executor is the contact (the practitioner's call, made at approval).
    const deceased = /estate of\s+(?:the\s+late\s+)?(.+)$/i.exec(name)?.[1]?.trim() ?? name;
    const executor = inner && !ALSO.test(inner) ? inner.replace(ATTENTION, "").replace(/,?\s*(executor|executrix|administrator|administratrix|trustee)\s*$/i, "").trim() : "";
    return {
      parties: [{
        name: executor || name, entity: "person", other_names: [],
        note: `Executor of the estate of ${deceased}`,
        doubts: [executor ? "an estate: the executor is proposed as the client" : "an estate with no executor named: give the executor's name or leave it out"],
      }],
      contact_people: [],
    };
  }

  const organization = declared === "organization" || (declared === null && ORGANIZATION.test(name));
  if (inner && !otherNames.length) {
    if (organization) contactPeople.push(inner.replace(ATTENTION, "").trim());
    else doubts.push(`a bracketed name, "${inner}", that may be another name or a contact person`);
  }
  if (organization) return { parties: [{ name, entity: "organization", other_names: otherNames, doubts }], contact_people: contactPeople };

  const names = splitJoint(name);
  return {
    parties: names.map((single) => {
      const own = [...doubts];
      if (declared === null && !personColumns && single.split(" ").length < 2) own.push("person or organization is not clear");
      return { name: single, entity: "person" as Entity, other_names: names.length === 1 ? otherNames : [], doubts: own };
    }),
    contact_people: contactPeople,
  };
}

function readRow(entry: SheetRow, headers: string[], mapping: Mapping): RowRead | { row: number; reason: string } {
  const at = new Map(headers.map((header, index) => [header, index]));
  const cell = (header: string | undefined): string => (header === undefined ? "" : (entry.cells[at.get(header) ?? -1] ?? "").trim());
  const person = [cell(mapping.first_name), cell(mapping.last_name)].filter(Boolean).join(" ");
  const rawName = cell(mapping.name) || person;
  if (!rawName) return { row: entry.row, reason: "no client name" };
  const { parties, contact_people } = readName(rawName, cell(mapping.entity), Boolean(person) && !cell(mapping.name));
  for (const party of parties) {
    for (const column of mapping.other_names ?? []) party.other_names.push(...splitList(cell(column)));
    party.other_names = [...new Set(party.other_names.filter((other) => normalizeName(other) !== normalizeName(party.name)))];
  }
  const contactColumn = cell(mapping.contact_person);
  const people = [...contact_people, ...(contactColumn && normalizeName(contactColumn) !== normalizeName(rawName) ? [contactColumn] : [])];
  const title = cell(mapping.contact_person_title) || undefined;
  const opened = cell(mapping.opened);
  return {
    row: entry.row,
    raw_name: rawName,
    parties,
    contact_people: [...new Set(people)].map((name) => ({ name, ...(title ? { title } : {}) })),
    emails: (mapping.emails ?? []).flatMap((column) => splitList(cell(column))).filter((value) => value.includes("@")),
    phones: (mapping.phones ?? []).flatMap((column) => splitList(cell(column))).filter((value) => phoneDigits(value).length >= 7),
    addresses: (mapping.addresses ?? []).map((columns) => {
      const address: Record<string, string> = {};
      if (columns.label) address.label = columns.label;
      for (const part of ADDRESS_PARTS) if (columns[part] && cell(columns[part])) address[part === "postal_code" ? "postalCode" : part] = cell(columns[part]);
      return address;
    }).filter((address) => Object.keys(address).some((key) => key !== "label")),
    opened: /^\d{4}-\d{2}-\d{2}$/.test(opened) ? opened : null,
    client_number: cell(mapping.client_number),
    matter_number: cell(mapping.matter_number),
  };
}

// ---- matching rows to matters ----

interface MatterHit {
  matter_id: string;
  matt_num: string | null;
}

function matchMatters(row: RowRead, matters: Row[], clients: Row[]): { hits: MatterHit[]; conflicts: string[] } | { reason: string } {
  const hit = (matter: Row): MatterHit => ({ matter_id: String(matter.id), matt_num: (matter.matt_num as string) ?? null });
  const clientOf = (matter: Row) => clients.find((client) => client.id === matter.client_id);
  const billingConflict = (client: Row | undefined): string[] => {
    if (!client?.name) return [];
    const names = [row.raw_name, ...row.parties.map((party) => party.name)].map(normalizeName);
    return names.includes(normalizeName(client.name)) ? [] :
      [`the billing name on file for client ${client.client_num ?? ""} is "${client.name}"; the billing record is left as it is`];
  };
  if (row.matter_number) {
    const wanted = normalizeMattNum(row.matter_number).toLowerCase();
    const found = matters.filter((matter) =>
      String(matter.matt_num ?? "").toLowerCase() === wanted || String(matter.file_number ?? "").toLowerCase() === row.matter_number.toLowerCase());
    if (found.length === 0) return { reason: `no matter numbered ${row.matter_number} is recorded` };
    if (found.length > 1) return { reason: `more than one matter is numbered ${row.matter_number}` };
    const client = clientOf(found[0]);
    if (row.client_number && client && String(client.client_num ?? "") !== row.client_number) {
      return { reason: `client number ${row.client_number} is not the client number recorded for matter ${row.matter_number} (${client.client_num})` };
    }
    return { hits: [hit(found[0])], conflicts: billingConflict(client) };
  }
  if (row.client_number) {
    const client = clients.filter((entry) => String(entry.client_num ?? "") === row.client_number);
    if (client.length === 0) return { reason: `no client numbered ${row.client_number} is recorded` };
    if (client.length > 1) return { reason: `more than one client is numbered ${row.client_number}` };
    const own = matters.filter((matter) => matter.client_id === client[0].id);
    if (own.length === 0) return { reason: `client ${row.client_number} has no matter recorded` };
    return { hits: own.map(hit), conflicts: billingConflict(client[0]) };
  }
  // No number: the name only, and only an exact match of one billing client.
  const names = new Set([row.raw_name, ...row.parties.map((party) => party.name)].map(normalizeName));
  const byName = clients.filter((client) => names.has(normalizeName(client.name)));
  if (byName.length === 0) return { reason: "no client or matter number, and the name matches no recorded client" };
  if (byName.length > 1) return { reason: "no client or matter number, and the name matches more than one recorded client" };
  const own = matters.filter((matter) => matter.client_id === byName[0].id);
  if (own.length === 0) return { reason: "no client or matter number, and the client it names has no matter recorded" };
  return { hits: own.map(hit), conflicts: [] };
}

// ---- the plan ----

interface Candidate {
  id: string;
  name: string;
  reasons: string[];
}

export interface Member {
  member_id: string;
  kind: "client" | "contact_person";
  name: string;
  entity: Entity;
  other_names: string[];
  emails: string[];
  phones: string[];
  addresses: Array<Record<string, string>>;
  note?: string;
  title?: string;
  /** new: no recorded contact; existing: contact_id is the same contact; uncertain: needs the practitioner's answer. */
  match: "new" | "existing" | "uncertain";
  contact_id?: string;
  candidates: Candidate[];
  doubts: string[];
  /** For an existing contact: what this import would add to it. */
  adds: string[];
}

export interface PlanRole {
  matter_id: string;
  matt_num: string | null;
  from: string | null;
  /** True when the contact already holds the client role on this matter. */
  held: boolean;
}

export interface Group {
  group_id: string;
  rows: number[];
  status: "new" | "adds_details" | "unchanged" | "uncertain";
  members: Member[];
  roles: PlanRole[];
  conflicts: string[];
  state?: "done" | "refused" | "left_out";
  question?: string;
  written?: string[];
}

export interface ClientDetailsPlan {
  kind: "client_details";
  plan_id: string;
  created_at: string;
  source: { file_name: string; sheet: string | null; sha256: string };
  note: string;
  groups: Group[];
  left_out: Array<{ row: number; name: string; reason: string }>;
  not_imported: Array<{ column: string; reason: string }>;
  unmapped: string[];
}

const plansDir = (env: NodeJS.ProcessEnv): string => {
  const dir = join(defaultStateDir(env, "practice-imports"), "plans");
  mkdirSync(dir, { recursive: true });
  return dir;
};
const planPath = (env: NodeJS.ProcessEnv, id: string) => join(plansDir(env), `${id}.json`);
const PLAN_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function savePlan(env: NodeJS.ProcessEnv, plan: ClientDetailsPlan): void {
  writeFileSync(planPath(env, plan.plan_id), JSON.stringify(plan, null, 2), "utf-8");
}

function loadPlan(env: NodeJS.ProcessEnv, id: unknown): ClientDetailsPlan {
  if (typeof id !== "string" || !/^[0-9a-f]{16}$/.test(id)) throw new ValidationError("plan_id must be the id a scan returned");
  const path = planPath(env, id);
  if (!existsSync(path)) throw new DataServerError(`No plan ${id} on this computer. Scan again.`, "plan_missing");
  const plan = JSON.parse(readFileSync(path, "utf-8")) as ClientDetailsPlan;
  if (plan.kind !== "client_details") throw new ValidationError(`Plan ${id} is not a client details plan.`);
  return plan;
}

const list = <T>(values: Iterable<T>): T[] => [...values];
const listOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []);
const addressKey = (address: Record<string, unknown>) =>
  [address.street, address.postalCode ?? address.postal_code].map((part) => String(part ?? "").toLowerCase().replace(/\s+/g, " ").trim()).join("|");

/** What `member` would add to the recorded `contact`. */
function additions(member: Member, contact: Row): { emails: string[]; phones: string[]; addresses: Array<Record<string, string>>; other_names: string[] } {
  const emails = new Set(listOf(contact.emails).map(emailKey));
  const phones = new Set(listOf(contact.phones).map(phoneDigits));
  const addresses = new Set((Array.isArray(contact.addresses) ? contact.addresses : []).map((entry) => addressKey(entry as Record<string, unknown>)));
  const names = new Set([contact.name, ...listOf(contact.other_names)].map(normalizeName));
  return {
    emails: member.emails.filter((value) => !emails.has(emailKey(value))),
    phones: member.phones.filter((value) => !phones.has(phoneDigits(value))),
    addresses: member.addresses.filter((value) => !addresses.has(addressKey(value))),
    other_names: [member.name, ...member.other_names].filter((value) => !names.has(normalizeName(value))),
  };
}

function describeAdds(adds: ReturnType<typeof additions>): string[] {
  return [
    ...adds.emails.map((value) => `email ${value}`),
    ...adds.phones.map((value) => `phone ${value}`),
    ...adds.addresses.map((value) => `address ${[value.street, value.city, value.postalCode].filter(Boolean).join(", ")}`),
    ...adds.other_names.map((value) => `other name ${value}`),
  ];
}

const keysOfRow = (contact: Row) => matchKeys({
  names: [contact.name, ...listOf(contact.other_names)],
  emails: listOf(contact.emails),
  phones: listOf(contact.phones),
  postals: (Array.isArray(contact.addresses) ? contact.addresses : []).map((entry) => String((entry as Record<string, unknown>).postalCode ?? "")),
});
const keysOfMember = (member: Member) => matchKeys({
  names: [member.name, ...member.other_names],
  emails: member.emails,
  phones: member.phones,
  postals: member.addresses.map((address) => address.postalCode ?? ""),
});

/** Matches one member against the recorded contacts, by the rules the address-book import uses. */
function matchMember(member: Member, contacts: Row[]): void {
  const mine = keysOfMember(member);
  const shares = (a: Set<string>, b: Set<string>) => [...a].some((value) => b.has(value));
  const keyed = contacts.map((contact) => ({ contact, keys: keysOfRow(contact) }));
  const candidate = (entry: { contact: Row; keys: ReturnType<typeof matchKeys> }): Candidate =>
    ({ id: String(entry.contact.id), name: String(entry.contact.name ?? ""), reasons: matchReasons(mine, entry.keys) });
  const sameName = keyed.filter((entry) => entry.contact.entity === member.entity && shares(entry.keys.names, mine.names));
  const same = sameName.filter((entry) => matchReasons(mine, entry.keys).length > 1 ||
    describeAdds(additions(member, entry.contact)).filter((add) => !add.startsWith("other name")).length === 0);
  if (same.length === 1) {
    member.match = "existing";
    member.contact_id = String(same[0].contact.id);
    member.adds = describeAdds(additions(member, same[0].contact));
    return;
  }
  member.match = "uncertain";
  if (same.length > 1) {
    member.candidates = same.map(candidate);
    member.doubts.push("more than one recorded contact matches");
    return;
  }
  if (sameName.length) {
    member.candidates = sameName.map(candidate);
    member.doubts.push("a recorded contact has the same name but shares no other detail");
    return;
  }
  const byEmail = keyed.filter((entry) => shares(entry.keys.emails, mine.emails));
  const byPhone = member.entity === "organization" ? [] : keyed.filter((entry) => entry.contact.entity === "person" &&
    [...mine.phones].some((phone) => entry.keys.phones.has(phone) && keyed.filter((other) => other.keys.phones.has(phone)).length === 1));
  if (byEmail.length) {
    member.candidates = byEmail.map(candidate);
    member.doubts.push("shares an email with a recorded contact of another name");
  } else if (byPhone.length) {
    member.candidates = byPhone.map(candidate);
    member.doubts.push("shares a phone with a recorded contact of another name");
  } else {
    member.match = member.doubts.length ? "uncertain" : "new";
  }
}

const union = <T>(values: T[], key: (value: T) => string): T[] => {
  const seen = new Map<string, T>();
  for (const value of values) if (key(value) && !seen.has(key(value))) seen.set(key(value), value);
  return [...seen.values()];
};

export function buildPlan(store: PracticeStore, path: string, sheetName: string | undefined, rawMapping: unknown): ClientDetailsPlan {
  const sheet = readSheet(path, sheetName);
  const mapping = checkMapping(rawMapping, sheet.headers);
  const items = store.items();
  const matters = rowsOf(items, "matter");
  const clients = rowsOf(items, "client");
  const contacts = rowsOf(items, "contact");
  const roles = rowsOf(items, "matter_role");
  const now = today();
  const fileName = basename(path);
  const note = `From the client details export ${fileName}${sheet.sheet ? `, sheet ${sheet.sheet}` : ""}, read ${now}`;

  const left_out: ClientDetailsPlan["left_out"] = [];
  // One draft group per client party, keyed by entity and name; contact people ride with their organization.
  const drafts = new Map<string, { rows: Set<number>; client: Member; people: Map<string, Member>; roles: Map<string, PlanRole>; conflicts: Set<string>; sourceRows: Set<number> }>();
  for (const entry of sheet.rows) {
    const read = readRow(entry, sheet.headers, mapping);
    if ("reason" in read) {
      left_out.push({ row: read.row, name: "", reason: read.reason });
      continue;
    }
    const matched = matchMatters(read, matters, clients);
    if ("reason" in matched) {
      left_out.push({ row: read.row, name: read.raw_name, reason: matched.reason });
      continue;
    }
    for (const party of read.parties) {
      const key = `${party.entity}:${normalizeName(party.name)}`;
      let draft = drafts.get(key);
      if (!draft) {
        draft = {
          rows: new Set(), people: new Map(), roles: new Map(), conflicts: new Set(), sourceRows: new Set(),
          client: {
            member_id: "m1", kind: "client", name: party.name, entity: party.entity, other_names: [], emails: [], phones: [],
            addresses: [], ...(party.note ? { note: party.note } : {}), match: "new", candidates: [], doubts: [], adds: [],
          },
        };
        drafts.set(key, draft);
      }
      draft.rows.add(read.row);
      const client = draft.client;
      client.other_names = union([...client.other_names, ...party.other_names], normalizeName);
      client.emails = union([...client.emails, ...read.emails], emailKey);
      client.phones = union([...client.phones, ...read.phones], phoneDigits);
      client.addresses = union([...client.addresses, ...read.addresses], addressKey);
      client.doubts = union([...client.doubts, ...party.doubts], (value) => value);
      for (const conflict of matched.conflicts) draft.conflicts.add(conflict);
      if (read.parties.length > 1) draft.sourceRows.add(read.row);
      for (const hit of matched.hits) {
        const existing = draft.roles.get(hit.matter_id);
        if (!existing) draft.roles.set(hit.matter_id, { ...hit, from: read.opened, held: false });
        else if (existing.from !== read.opened && read.opened) {
          draft.conflicts.add(`matter ${hit.matt_num ?? ""} has two opening dates in the sheet; ${existing.from ?? "none"} is kept`);
        }
      }
      if (party.entity === "organization") {
        for (const person of read.contact_people) {
          const personKey = normalizeName(person.name);
          if (!draft.people.has(personKey)) {
            draft.people.set(personKey, {
              member_id: `m${draft.people.size + 2}`, kind: "contact_person", name: person.name, entity: "person", other_names: [],
              emails: [], phones: [], addresses: [], ...(person.title ? { title: person.title } : {}),
              match: "new", candidates: [], doubts: [], adds: [],
            });
          }
        }
      }
    }
  }

  const groups: Group[] = [];
  for (const draft of drafts.values()) {
    const members = [draft.client, ...draft.people.values()];
    for (const member of members) matchMember(member, contacts);
    const groupRoles = [...draft.roles.values()].map((role) => ({
      ...role,
      held: draft.client.contact_id !== undefined && roles.some((existing) => existing.matter_id === role.matter_id &&
        existing.contact_id === draft.client.contact_id && existing.role === "client" && (!existing.to || String(existing.to) > now)),
    }));
    const status: Group["status"] = members.some((member) => member.match === "uncertain") ? "uncertain" :
      members.some((member) => member.match === "new") ? "new" :
      members.some((member) => member.adds.length) || groupRoles.some((role) => !role.held) ? "adds_details" : "unchanged";
    groups.push({
      group_id: `g${groups.length + 1}`, rows: list(draft.rows).sort((a, b) => a - b), status, members,
      roles: groupRoles, conflicts: list(draft.conflicts),
    });
  }

  // Two groups of different names that share an email or phone, from different rows, may be one contact.
  for (const group of groups) {
    const keys = keysOfMember(group.members[0]);
    for (const other of groups) {
      if (other === group) continue;
      const otherKeys = keysOfMember(other.members[0]);
      const sameRow = group.rows.some((row) => other.rows.includes(row));
      const shared = [...keys.emails].some((value) => otherKeys.emails.has(value)) || [...keys.phones].some((value) => otherKeys.phones.has(value));
      if (shared && !sameRow) {
        group.members[0].doubts.push(`shares an email or phone with ${other.members[0].name} (rows ${other.rows.join(", ")}) in this file`);
        group.members[0].match = "uncertain";
        group.status = "uncertain";
      }
    }
  }

  const mapped = new Set<string>([
    ...SINGLE_FIELDS.map((field) => mapping[field]).filter((value): value is string => Boolean(value)),
    ...LIST_FIELDS.flatMap((field) => mapping[field] ?? []),
    ...(mapping.addresses ?? []).flatMap((columns) => ADDRESS_PARTS.map((part) => columns[part]).filter((value): value is string => Boolean(value))),
  ]);
  const not_imported = sheet.headers.filter((header) => header && !mapped.has(header) && heldBack(header))
    .map((column) => ({ column, reason: heldBack(column) as string }));
  const unmapped = sheet.headers.filter((header) => header && !mapped.has(header) && !heldBack(header));

  return {
    kind: "client_details",
    plan_id: randomBytes(8).toString("hex"),
    created_at: new Date().toISOString(),
    source: { file_name: fileName, sheet: sheet.sheet, sha256: createHash("sha256").update(readFileSync(path)).digest("hex") },
    note,
    groups,
    left_out,
    not_imported,
    unmapped,
  };
}


// ---- the dry-run report ----

function memberLine(member: Member): string {
  const what = member.match === "new" ? "new contact" :
    member.match === "existing" ? (member.adds.length ? `adds to a recorded contact: ${member.adds.join(", ")}` : "already recorded") :
    `needs your decision: ${member.doubts.join("; ")}${member.candidates.length ? ` (recorded: ${member.candidates.map((entry) => `${entry.name}, ${entry.reasons.join(" and ")}`).join("; ")})` : ""}`;
  const doubts = member.match !== "uncertain" && member.doubts.length ? ` [${member.doubts.join("; ")}]` : "";
  const note = member.note ? ` [${member.note}]` : "";
  return `${member.name} (${member.entity}${member.title ? `, ${member.title}` : ""}) - ${what}${note}${doubts}`;
}

export function groupLine(group: Group): string {
  const [client, ...people] = group.members;
  const roles = group.roles.map((role) => `${role.matt_num ?? role.matter_id}${role.held ? " (already recorded)" : ""}${role.from ? ` from ${role.from}` : ""}`);
  const parts = [
    `${group.group_id}, row${group.rows.length > 1 ? "s" : ""} ${group.rows.join(", ")}: ${memberLine(client)}`,
    `client on ${roles.join(", ") || "no matter"}`,
    ...people.map((person) => `contact person ${memberLine(person)}`),
    ...group.conflicts.map((conflict) => `left as it is: ${conflict}`),
  ];
  return parts.join("; ");
}

function writeReport(env: NodeJS.ProcessEnv, plan: ClientDetailsPlan): string {
  const path = join(plansDir(env), `${plan.plan_id}-report.txt`);
  const order: Group["status"][] = ["uncertain", "new", "adds_details", "unchanged"];
  const heading: Record<Group["status"], string> = {
    uncertain: "Needs your decision, one at a time", new: "New contacts", adds_details: "Adds details to recorded contacts", unchanged: "Already recorded, nothing to add",
  };
  const lines = [`Client details import: ${plan.source.file_name}${plan.source.sheet ? `, sheet ${plan.source.sheet}` : ""}`, "Nothing has been written.", ""];
  for (const status of order) {
    const groups = plan.groups.filter((group) => group.status === status);
    if (!groups.length) continue;
    lines.push(`${heading[status]} (${groups.length})`, ...groups.map(groupLine), "");
  }
  if (plan.left_out.length) lines.push(`Rows left out (${plan.left_out.length})`, ...plan.left_out.map((entry) => `row ${entry.row}: ${entry.name || "(no name)"} - ${entry.reason}`), "");
  if (plan.not_imported.length) lines.push("Columns left in the spreadsheet", ...plan.not_imported.map((entry) => `${entry.column}: ${entry.reason}`), "");
  if (plan.unmapped.length) lines.push("Columns not read (not in the confirmed mapping)", ...plan.unmapped, "");
  writeFileSync(path, lines.join("\r\n"), "utf-8");
  return path;
}

const SHOWN = 20;

function summary(group: Group): Record<string, unknown> {
  return {
    group_id: group.group_id,
    rows: group.rows,
    status: group.status,
    line: groupLine(group),
    members: group.members.map((member) => ({
      member_id: member.member_id, kind: member.kind, name: member.name, entity: member.entity, match: member.match,
      ...(member.contact_id ? { contact_id: member.contact_id } : {}),
      ...(member.candidates.length ? { candidates: member.candidates } : {}),
      ...(member.doubts.length ? { doubts: member.doubts } : {}),
    })),
  };
}

// ---- the tools ----

export async function client_details_scan(store: PracticeStore, args: Args): Promise<unknown> {
  if (typeof args.path !== "string" || !args.path) throw new ValidationError("client_details_scan requires path");
  const sheetName = typeof args.sheet === "string" && args.sheet ? args.sheet : undefined;
  if (args.mapping == null) {
    const sheet = readSheet(args.path, sheetName);
    if (!sheet.headers.length) throw new ValidationError("This sheet has no header row.");
    return {
      stage: "mapping",
      file_name: basename(args.path),
      sheets: sheet.sheets,
      sheet: sheet.sheet,
      headers: sheet.headers,
      row_count: sheet.rows.length,
      proposed_mapping: proposeMapping(sheet.headers),
      not_imported: sheet.headers.filter((header) => heldBack(header)).map((column) => ({ column, reason: heldBack(column) })),
    };
  }
  const plan = buildPlan(store, args.path, sheetName, args.mapping);
  savePlan(store.env, plan);
  const reportPath = writeReport(store.env, plan);
  const count = (status: Group["status"]) => plan.groups.filter((group) => group.status === status).length;
  const uncertain = plan.groups.filter((group) => group.status === "uncertain");
  const conflicts = plan.groups.filter((group) => group.conflicts.length);
  return {
    stage: "plan",
    plan_id: plan.plan_id,
    rows: plan.groups.reduce((sum, group) => sum + group.rows.length, 0) + plan.left_out.length,
    counts: {
      new: count("new"), adds_details: count("adds_details"), unchanged: count("unchanged"), uncertain: uncertain.length,
      with_conflicts: conflicts.length, left_out: plan.left_out.length,
    },
    groups: plan.groups.slice(0, SHOWN).map(summary),
    group_count: plan.groups.length,
    uncertain: uncertain.slice(0, SHOWN).map(summary),
    left_out: plan.left_out.slice(0, SHOWN),
    not_imported: plan.not_imported,
    unmapped: plan.unmapped,
    report_path: reportPath,
  };
}

interface MemberDecision {
  action?: "new" | "existing" | "leave_out";
  contact_id?: string;
  entity?: Entity;
  name?: string;
}

interface GroupApproval {
  group_id: string;
  members?: Record<string, MemberDecision>;
  representative?: boolean;
}

function readApprovals(raw: unknown, plan: ClientDetailsPlan): Array<{ group: Group; approval: GroupApproval }> {
  if (!Array.isArray(raw) || raw.length === 0) throw new ValidationError("groups must list each approved group as {group_id, members?, representative?}");
  return raw.map((entry, index) => {
    if (entry === null || typeof entry !== "object" || typeof (entry as GroupApproval).group_id !== "string") {
      throw new ValidationError(`groups[${index}] must be {group_id, members?, representative?}`);
    }
    const approval = entry as GroupApproval;
    const group = plan.groups.find((candidate) => candidate.group_id === approval.group_id);
    if (!group) throw new ValidationError(`Plan ${plan.plan_id} has no group ${approval.group_id}`);
    for (const [memberId, decision] of Object.entries(approval.members ?? {})) {
      const member = group.members.find((candidate) => candidate.member_id === memberId);
      if (!member) throw new ValidationError(`Group ${group.group_id} has no member ${memberId}`);
      if (decision.action && !["new", "existing", "leave_out"].includes(decision.action)) {
        throw new ValidationError(`${group.group_id}.${memberId}.action must be new, existing or leave_out`);
      }
      if (decision.action === "existing" && !decision.contact_id && !member.contact_id) {
        throw new ValidationError(`${group.group_id}.${memberId}: existing needs the contact_id of the recorded contact`);
      }
      if (decision.entity && decision.entity !== "person" && decision.entity !== "organization") {
        throw new ValidationError(`${group.group_id}.${memberId}.entity must be person or organization`);
      }
    }
    // No uncertain member is written on a group-wide yes: each needs its own answer.
    for (const member of group.members) {
      if (member.match === "uncertain" && !approval.members?.[member.member_id]?.action) {
        throw new ValidationError(
          `${group.group_id} (${member.name}) needs the practitioner's answer first: pass members.${member.member_id}.action (new, existing with contact_id, or leave_out). Nothing was written.`
        );
      }
    }
    return { group, approval };
  });
}

/** The ops of one approved group, or null when the client is left out. */
function groupOps(store: PracticeStore, plan: ClientDetailsPlan, group: Group, approval: GroupApproval): { ops: OpSpec[]; ids: string[] } | null {
  const items = store.items();
  const contacts = rowsOf(items, "contact");
  const roles = rowsOf(items, "matter_role");
  const now = today();
  const ops: OpSpec[] = [];
  const target = new Map<string, string>();
  for (const member of group.members) {
    const decision = approval.members?.[member.member_id] ?? {};
    const action = decision.action ?? (member.match === "existing" ? "existing" : "new");
    if (action === "leave_out") {
      if (member.kind === "client") return null;
      continue;
    }
    if (action === "existing") {
      const id = decision.contact_id ?? (member.contact_id as string);
      const contact = contacts.find((row) => row.id === id);
      if (!contact) throw new DataServerError(`${group.group_id}: the recorded contact ${id} is no longer in practice data. Scan again.`, "plan_stale");
      const adds = additions(member, contact);
      const otherNames = adds.other_names.filter((value) => normalizeName(value) !== normalizeName(contact.name));
      if (adds.emails.length || adds.phones.length || adds.addresses.length || otherNames.length) {
        ops.push(contactOp({
          emails: [...listOf(contact.emails), ...adds.emails],
          phones: [...listOf(contact.phones), ...adds.phones],
          addresses: [...(Array.isArray(contact.addresses) ? contact.addresses : []), ...adds.addresses],
          other_names: [...listOf(contact.other_names), ...otherNames],
        }, id, false, `${group.group_id}.${member.member_id}`));
      }
      target.set(member.member_id, id);
      continue;
    }
    const name = decision.name ?? member.name;
    const entity = decision.entity ?? member.entity;
    const note = [member.note, plan.note].filter(Boolean).join(". ");
    // A run that stopped after this write landed: the contact it created is reused.
    const earlier = contacts.find((row) => row.entity === entity && row.name === name && row.note === note);
    if (earlier) {
      target.set(member.member_id, String(earlier.id));
      continue;
    }
    const id = newId();
    ops.push(contactOp({
      entity, name, emails: member.emails, phones: member.phones, addresses: member.addresses,
      other_names: member.other_names, note,
    }, id, true, `${group.group_id}.${member.member_id}`));
    target.set(member.member_id, id);
  }
  const clientId = target.get("m1") as string;
  const holds = (contactId: string, matterId: string, role: string) => roles.some((existing) =>
    existing.matter_id === matterId && existing.contact_id === contactId && existing.role === role && (!existing.to || String(existing.to) > now));
  for (const role of group.roles) {
    if (holds(clientId, role.matter_id, "client")) continue;
    ops.push({
      op: "upsert", id: newId(), kind: "matter_role",
      tags: { role: "client" },
      links: { matter: role.matter_id, contact: clientId },
      data: { from: role.from ?? undefined, case_proceeding_id: null, note: `client details export ${plan.source.file_name}` },
    });
  }
  for (const member of group.members.slice(1)) {
    const personId = target.get(member.member_id);
    if (!personId) continue;
    if (approval.representative) {
      for (const role of group.roles) {
        if (holds(personId, role.matter_id, "client_representative")) continue;
        ops.push({
          op: "upsert", id: newId(), kind: "matter_role",
          tags: { role: "client_representative" },
          links: { matter: role.matter_id, contact: personId },
          data: { case_proceeding_id: null, note: `contact person for the client, client details export ${plan.source.file_name}` },
        });
      }
    } else {
      const tied = rowsOf(items, "affiliation").some((row) => row.person_id === personId && row.organization_id === clientId && !row.to);
      if (!tied) {
        ops.push({
          op: "upsert", id: newId(), kind: "affiliation",
          links: { person: personId, organization: clientId },
          data: { from: null, title: member.title },
        });
      }
    }
  }
  return { ops, ids: [...new Set(target.values())] };
}

export async function client_details_apply(store: PracticeStore, args: Args): Promise<unknown> {
  const plan = loadPlan(store.env, args.plan_id);
  if (Date.now() - Date.parse(plan.created_at) > PLAN_MAX_AGE_MS) throw new DataServerError(`Plan ${plan.plan_id} is more than a week old. Scan again.`, "plan_stale");
  const approved = readApprovals(args.groups, plan);
  const written: Array<{ group_id: string; name: string; contact_ids: string[]; ops: number }> = [];
  const refused: Array<{ group_id: string; name: string; question: string }> = [];
  const already: string[] = [];
  const leftOut: string[] = [];
  for (const { group, approval } of approved) {
    if (group.state === "done" || group.state === "left_out") {
      already.push(group.group_id);
      continue;
    }
    const built = groupOps(store, plan, group, approval);
    if (built === null) {
      group.state = "left_out";
      leftOut.push(group.group_id);
      savePlan(store.env, plan);
      continue;
    }
    try {
      if (built.ops.length) await store.write("client_details_apply", {}, built.ops);
      group.state = "done";
      group.written = built.ids;
      delete group.question;
      written.push({ group_id: group.group_id, name: group.members[0].name, contact_ids: built.ids, ops: built.ops.length });
    } catch (err) {
      if (!(err instanceof DataServerError && err.code === "refused")) {
        savePlan(store.env, plan);
        throw err;
      }
      group.state = "refused";
      group.question = err.message;
      refused.push({ group_id: group.group_id, name: group.members[0].name, question: err.message });
    }
    savePlan(store.env, plan);
  }
  const open = plan.groups.filter((group) => group.state !== "done" && group.state !== "left_out");
  return {
    written,
    refused,
    already_written: already,
    left_out: leftOut,
    remaining: open.map((group) => group.group_id).slice(0, SHOWN),
    remaining_count: open.length,
  };
}
