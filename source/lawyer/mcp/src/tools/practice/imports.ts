// Practice documents (plan of 2026-11-29, /ingest's front door): which of the files in
// `<case data root>\_imports\`, or named by the caller, are practice files and which import
// loads each, and which were already loaded. A file is recognised by its column headers: the
// layout an import saved first (trust listing, invoice export, client details), then the shape
// of the headers. The record of loaded files is Probanda's own, kept in `_practice\imports\`.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, isAbsolute, join, relative } from "node:path";

import { configPath } from "../../config-path.js";
import { ValidationError } from "../../errors.js";
import { resolveCaseDataRoot } from "../../practice/matter-data-root.js";
import { readSheet } from "../../practice/spreadsheet.js";
import { heldBack, proposeMapping } from "./client-details.js";

export const IMPORT_KINDS = ["client_details", "trust_listing", "invoice_export", "phone_contacts"] as const;
type Kind = (typeof IMPORT_KINDS)[number] | "matter_document" | "unclear";

interface Loaded {
  sha256: string;
  file_name: string;
  kind: string;
  loaded_at: string;
}

const caseDataRoot = (env: NodeJS.ProcessEnv): string => env.COCLERK_CASE_DATA_ROOT || resolveCaseDataRoot(env);
const logPath = (env: NodeJS.ProcessEnv): string => join(caseDataRoot(env), "_practice", "imports", "loaded.json");

function readLog(env: NodeJS.ProcessEnv): Loaded[] {
  const path = logPath(env);
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf-8")) as { loaded?: Loaded[] };
    return Array.isArray(parsed.loaded) ? parsed.loaded : [];
  } catch {
    return [];
  }
}

function accounting(env: NodeJS.ProcessEnv): Record<string, unknown> {
  try {
    const parsed = JSON.parse(readFileSync(configPath(env), "utf-8")) as Record<string, unknown>;
    return parsed.accounting && typeof parsed.accounting === "object" ? (parsed.accounting as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const sha256 = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

/** Every column header a saved mapping names. */
function columnsOf(mapping: unknown): string[] {
  const out: string[] = [];
  const walk = (value: unknown) => {
    if (typeof value === "string") out.push(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") Object.values(value).forEach(walk);
  };
  const map = mapping && typeof mapping === "object" ? (mapping as Record<string, unknown>) : {};
  walk("column_map" in map ? map.column_map : Object.fromEntries(Object.entries(map).filter(([key]) => !["label", "csv_report_name", "date_format", "sign_convention", "quirks"].includes(key))));
  return out;
}

const OUTLOOK = /^(first name|last name|e-mail address|mobile phone|business phone|home phone|company|job title)$/i;

/** Which import loads a file with these headers, and why. */
export function classifyHeaders(headers: string[], saved: Record<string, unknown>): { kind: Kind; why: string } {
  const present = new Set(headers);
  const fits = (mapping: unknown) => {
    const columns = columnsOf(mapping);
    return columns.length > 0 && columns.every((column) => present.has(column));
  };
  if (fits(saved.csv_mapping)) return { kind: "trust_listing", why: "its columns are the saved trust listing layout" };
  if (fits(saved.invoice_mapping)) return { kind: "invoice_export", why: "its columns are the saved invoice export layout" };
  if (fits(saved.client_details_mapping)) return { kind: "client_details", why: "its columns are the saved client details layout" };
  const mapping = proposeMapping(headers);
  const numbered = Boolean(mapping.client_number || mapping.matter_number);
  const contact = Boolean(mapping.emails || mapping.phones || mapping.addresses);
  const named = Boolean(mapping.name || mapping.first_name || mapping.last_name);
  if (numbered && named && contact) return { kind: "client_details", why: "one row per client or matter, with client or matter numbers and contact columns" };
  if (!numbered && contact && (headers.filter((header) => OUTLOOK.test(header.trim())).length >= 2 || named)) {
    return { kind: "phone_contacts", why: "contact columns with no client or matter numbers" };
  }
  if (numbered && headers.some((header) => /trust|balance/i.test(header) && heldBack(header))) {
    return { kind: "unclear", why: "matter numbers with balances, but not in the saved trust listing or invoice layout" };
  }
  return { kind: "unclear", why: "its columns fit none of the practice imports" };
}

const TABULAR = new Set([".xlsx", ".csv"]);

export async function imports_scan(args: Record<string, unknown>, env: NodeJS.ProcessEnv): Promise<unknown> {
  const root = caseDataRoot(env);
  const folder = join(root, "_imports");
  let paths: string[];
  if (args.paths != null) {
    if (!Array.isArray(args.paths) || args.paths.some((path) => typeof path !== "string" || !isAbsolute(path))) {
      throw new ValidationError("paths must be a list of absolute file paths");
    }
    paths = args.paths as string[];
  } else {
    paths = existsSync(folder)
      ? readdirSync(folder, { withFileTypes: true })
        .filter((entry) => !entry.name.startsWith(".") && !entry.name.startsWith("~$"))
        // Follow a link (or, on Windows, a sync placeholder or other reparse point) to what it names:
        // only a folder is left out. A link whose target is gone is listed, as no file at this path.
        .filter((entry) => {
          if (entry.isFile()) return true;
          if (entry.isDirectory()) return false;
          try {
            return !statSync(join(folder, entry.name)).isDirectory();
          } catch {
            return true;
          }
        })
        .map((entry) => join(folder, entry.name))
      : [];
  }
  const loaded = readLog(env);
  const saved = accounting(env);
  const files = paths.map((path) => {
    const inImports = !relative(folder, path).startsWith("..") && !isAbsolute(relative(folder, path));
    const base = { path, file_name: basename(path), in_imports: inImports };
    if (!existsSync(path) || !statSync(path).isFile()) return { ...base, kind: "unclear", why: "no file at this path" };
    const hash = sha256(path);
    const done = loaded.filter((entry) => entry.sha256 === hash).at(-1) ?? null;
    if (!TABULAR.has(extname(path).toLowerCase())) {
      return { ...base, sha256: hash, loaded: done, kind: inImports ? "unclear" : "matter_document", why: inImports ? "not a spreadsheet or CSV" : "not a table" };
    }
    try {
      const sheet = readSheet(path);
      return { ...base, sha256: hash, loaded: done, headers: sheet.headers, row_count: sheet.rows.length, ...classifyHeaders(sheet.headers, saved) };
    } catch (err) {
      return { ...base, sha256: hash, loaded: done, kind: "unclear", why: `could not be read: ${(err as Error).message}` };
    }
  });
  return { imports_folder: folder, imports_folder_exists: existsSync(folder), files };
}

export async function imports_record(args: Record<string, unknown>, env: NodeJS.ProcessEnv): Promise<unknown> {
  if (typeof args.path !== "string" || !isAbsolute(args.path)) throw new ValidationError("imports_record requires the file's absolute path");
  if (!IMPORT_KINDS.includes(args.kind as (typeof IMPORT_KINDS)[number])) throw new ValidationError(`kind must be one of ${IMPORT_KINDS.join(", ")}`);
  if (!existsSync(args.path)) throw new ValidationError(`No file at ${args.path}`);
  const entry: Loaded = { sha256: sha256(args.path), file_name: basename(args.path), kind: String(args.kind), loaded_at: new Date().toISOString() };
  const log = readLog(env);
  log.push(entry);
  const path = logPath(env);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify({ loaded: log }, null, 2), "utf-8");
  return { recorded: entry };
}
