// Reads the first table of a spreadsheet the practitioner exported: an .xlsx workbook read
// directly (one sheet, by name or the first), or a CSV file. Every cell comes back as text,
// and a cell an .xlsx date format shows as a date comes back as its ISO date. Nothing is
// written, and no column is interpreted here: the caller maps headers to fields.

import { readFileSync } from "node:fs";
import { extname } from "node:path";

import { ValidationError } from "../errors.js";
import { zipEntry } from "../files/extract/docx.js";
import { decodeCsv } from "../contacts/import-csv.js";

export interface SheetRow {
  /** The row number the spreadsheet shows. */
  row: number;
  cells: string[];
}

export interface Sheet {
  /** Every sheet of a workbook, in order; a CSV file is one sheet named after nothing. */
  sheets: string[];
  sheet: string | null;
  headers: string[];
  rows: SheetRow[];
}

// An element name with any namespace prefix: some exporters write every element as `x:row`, `x:c`
// and so on, with the SpreadsheetML namespace bound to that prefix instead of the default.
const P = "(?:[\\w.-]+:)?";

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function unescapeXml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, entity: string) => {
    if (entity[0] !== "#") return ENTITIES[entity.toLowerCase()];
    const code = entity[1] === "x" || entity[1] === "X" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
    return String.fromCodePoint(code);
  });
}

/** The text of every <t> in a fragment, joined: a rich-text string is several runs. Phonetic runs (<rPh>) are left out. */
function textOf(fragment: string): string {
  const plain = fragment.replace(new RegExp(`<${P}rPh\\b[\\s\\S]*?<\\/${P}rPh>`, "g"), "");
  return [...plain.matchAll(new RegExp(`<${P}t\\b[^>]*>([\\s\\S]*?)<\\/${P}t>|<${P}t\\b[^>]*\\/>`, "g"))].map((match) => unescapeXml(match[1] ?? "")).join("");
}

function attribute(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return match ? unescapeXml(match[1]) : undefined;
}

/** A sheet element's relationship id: its `id` attribute in the relationships namespace, under whatever prefix the file binds. */
function relationshipId(tag: string): string | undefined {
  const match = /\s[\w.-]+:id="([^"]*)"/.exec(tag);
  return match ? unescapeXml(match[1]) : undefined;
}

function tryEntry(zip: Buffer, name: string): string | null {
  try {
    return zipEntry(zip, name).toString("utf-8").replace(/^\uFEFF/, "");
  } catch {
    return null;
  }
}

// Built-in number formats that show a date (ECMA-376 18.8.30).
const DATE_FORMAT_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

/** For each cell style index, whether its number format shows a date. */
function dateStyles(stylesXml: string | null): boolean[] {
  if (!stylesXml) return [];
  const custom = new Map<number, boolean>();
  for (const match of stylesXml.matchAll(new RegExp(`<${P}numFmt\\b[^>]*>`, "g"))) {
    const id = Number(attribute(match[0], "numFmtId"));
    // A date code has a day, month or year letter outside quotes and brackets.
    const code = (attribute(match[0], "formatCode") ?? "").replace(/"[^"]*"|\[[^\]]*\]|\\./g, "");
    custom.set(id, /[dmy]/i.test(code) && !/^[#0.,%\s]*$/.test(code));
  }
  const xfs = new RegExp(`<${P}cellXfs\\b[^>]*>([\\s\\S]*?)<\\/${P}cellXfs>`).exec(stylesXml)?.[1] ?? "";
  return [...xfs.matchAll(new RegExp(`<${P}xf\\b[^>]*>`, "g"))].map((match) => {
    const id = Number(attribute(match[0], "numFmtId") ?? 0);
    return custom.get(id) ?? DATE_FORMAT_IDS.has(id);
  });
}

/** An Excel serial day (1900 date system) as an ISO date. */
function serialDate(value: number): string {
  const ms = Math.round((value - 25569) * 86400 * 1000);
  return new Date(ms).toISOString().slice(0, 10);
}

function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/i.exec(ref)?.[0].toUpperCase() ?? "";
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

function readXlsx(bytes: Buffer, wanted: string | undefined): { sheets: string[]; sheet: string; table: SheetRow[] } {
  const workbook = tryEntry(bytes, "xl/workbook.xml");
  if (!workbook) throw new ValidationError("This file is not an Excel workbook (.xlsx) that can be read.");
  const rels = tryEntry(bytes, "xl/_rels/workbook.xml.rels") ?? "";
  const targets = new Map([...rels.matchAll(new RegExp(`<${P}Relationship\\b[^>]*>`, "g"))].map((match) => [attribute(match[0], "Id"), attribute(match[0], "Target")]));
  const sheets = [...workbook.matchAll(new RegExp(`<${P}sheet\\b[^>]*>`, "g"))].map((match) => ({
    name: attribute(match[0], "name") ?? "",
    target: targets.get(relationshipId(match[0])) ?? "",
  }));
  if (sheets.length === 0) throw new ValidationError("This workbook has no sheet.");
  const chosen = wanted === undefined ? sheets[0] : sheets.find((entry) => entry.name === wanted);
  if (!chosen) throw new ValidationError(`This workbook has no sheet named "${wanted}". Its sheets: ${sheets.map((entry) => entry.name).join(", ")}.`);
  const path = chosen.target.startsWith("/") ? chosen.target.slice(1) : `xl/${chosen.target.replace(/^\.\//, "")}`;
  const sheetXml = tryEntry(bytes, path);
  if (sheetXml === null) throw new ValidationError(`The sheet "${chosen.name}" could not be read from this workbook.`);

  const sharedXml = tryEntry(bytes, "xl/sharedStrings.xml") ?? "";
  const shared = [...sharedXml.matchAll(new RegExp(`<${P}si\\b[^>]*>([\\s\\S]*?)<\\/${P}si>|<${P}si\\b[^>]*\\/>`, "g"))].map((match) => textOf(match[1] ?? ""));
  const dates = dateStyles(tryEntry(bytes, "xl/styles.xml"));

  const table: SheetRow[] = [];
  for (const rowMatch of sheetXml.matchAll(new RegExp(`<${P}row\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/${P}row>)`, "g"))) {
    const rowNumber = Number(attribute(`<row${rowMatch[1]}>`, "r") ?? table.length + 1);
    const cells: string[] = [];
    let next = 0;
    for (const cellMatch of (rowMatch[2] ?? "").matchAll(new RegExp(`<${P}c\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/${P}c>)`, "g"))) {
      const tag = `<c${cellMatch[1]}>`;
      const ref = attribute(tag, "r");
      const index = ref ? columnIndex(ref) : next;
      next = index + 1;
      const body = cellMatch[2] ?? "";
      const type = attribute(tag, "t");
      const raw = new RegExp(`<${P}v\\b[^>]*>([\\s\\S]*?)<\\/${P}v>`).exec(body)?.[1];
      let value = "";
      if (type === "s") value = shared[Number(raw)] ?? "";
      else if (type === "inlineStr") value = textOf(new RegExp(`<${P}is\\b[^>]*>([\\s\\S]*?)<\\/${P}is>`).exec(body)?.[1] ?? "");
      else if (type === "b") value = raw === "1" ? "TRUE" : raw === undefined ? "" : "FALSE";
      else if (raw !== undefined) {
        value = unescapeXml(raw);
        const style = Number(attribute(tag, "s") ?? 0);
        if ((type === undefined || type === "n") && dates[style] && /^-?\d+(\.\d+)?$/.test(value)) value = serialDate(Number(value));
      }
      cells[index] = value;
    }
    for (let i = 0; i < cells.length; i++) cells[i] ??= "";
    table.push({ row: rowNumber, cells });
  }
  return { sheets: sheets.map((entry) => entry.name), sheet: chosen.name, table };
}

/** CSV rows, each numbered by the line it starts on. Quoted cells may hold commas, line breaks and doubled quotes. */
function readCsv(bytes: Buffer): SheetRow[] {
  const text = decodeCsv(bytes);
  const table: SheetRow[] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let line = 1;
  let start = 1;
  const end = () => {
    row.push(cell);
    table.push({ row: start, cells: row });
    row = [];
    cell = "";
    start = line;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') cell += text[++i];
      else if (ch === '"') quoted = false;
      else {
        if (ch === "\n" || (ch === "\r" && text[i + 1] !== "\n")) line++;
        cell += ch;
      }
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      line++;
      end();
    } else cell += ch;
  }
  if (cell !== "" || row.length) end();
  return table;
}

/**
 * The file's first non-blank row as headers and every later non-blank row. `.xlsx` and
 * `.csv` are read; any other file is refused naming what can be read.
 */
export function readSheet(path: string, sheetName?: string): Sheet {
  const extension = extname(path).toLowerCase();
  if (extension !== ".xlsx" && extension !== ".csv") {
    throw new ValidationError(
      extension === ".xls"
        ? "This is an older Excel file (.xls), which cannot be read here. Save it as an Excel workbook (.xlsx) or as CSV, and give that file."
        : "Only an Excel workbook (.xlsx) or a CSV file can be read here."
    );
  }
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch {
    throw new ValidationError(`Could not read a file at ${path}`);
  }
  const read = extension === ".xlsx" ? readXlsx(bytes, sheetName) : { sheets: [], sheet: null, table: readCsv(bytes) };
  const rows = read.table.filter((entry) => entry.cells.some((value) => value.trim() !== ""));
  const [header, ...body] = rows;
  return {
    sheets: read.sheets,
    sheet: read.sheet,
    headers: (header?.cells ?? []).map((value) => value.trim()),
    rows: body,
  };
}
