// A minimal synthetic .xlsx workbook: shared strings, an inline string, a number, and a date
// cell styled with built-in format 14. Every value is made up.

import { zipBytes } from "./synthetic-docs.mjs";

const escape = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const column = (index) => {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
};

/**
 * `sheets` maps a sheet name to its rows; each cell is a string (shared string), a number,
 * `{date: serial}` (a date cell), `{inline: text}` or null (no cell).
 */
export function xlsxBytes(sheets) {
  const shared = [];
  const index = (text) => (shared.includes(text) ? shared.indexOf(text) : shared.push(text) - 1);
  const names = Object.keys(sheets);
  const files = {};
  names.forEach((name, sheetIndex) => {
    const rows = sheets[name].map((cells, rowIndex) => {
      const r = rowIndex + 1;
      const body = cells.map((cell, c) => {
        const ref = `${column(c)}${r}`;
        if (cell === null || cell === undefined) return "";
        if (typeof cell === "number") return `<c r="${ref}"><v>${cell}</v></c>`;
        if (typeof cell === "object" && "date" in cell) return `<c r="${ref}" s="1"><v>${cell.date}</v></c>`;
        if (typeof cell === "object" && "inline" in cell) return `<c r="${ref}" t="inlineStr"><is><t>${escape(cell.inline)}</t></is></c>`;
        return `<c r="${ref}" t="s"><v>${index(cell)}</v></c>`;
      }).join("");
      return `<row r="${r}">${body}</row>`;
    }).join("");
    files[`xl/worksheets/sheet${sheetIndex + 1}.xml`] =
      `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`;
  });
  files["xl/workbook.xml"] =
    `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` +
    names.map((name, i) => `<sheet name="${escape(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("") + `</sheets></workbook>`;
  files["xl/_rels/workbook.xml.rels"] =
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("") +
    `</Relationships>`;
  files["xl/styles.xml"] =
    `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>`;
  files["xl/sharedStrings.xml"] =
    `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    shared.map((text) => `<si><t xml:space="preserve">${escape(text)}</t></si>`).join("") + `</sst>`;
  return zipBytes(files);
}
