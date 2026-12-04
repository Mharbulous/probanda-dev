// Files one practice document into `<case data root>\_imports\` (the convention of
// practice-data's configuration.md, "The case data root's own folders"): a client details
// export, a trust listing, an invoice export or a contact list the practitioner handed
// Probanda to load into practice data. Called by /ingest only on the practitioner's yes to the
// file and this destination. The folder is created when missing, and only it. Never
// overwrites, even under a race: the destination is claimed by an exclusive create before the
// rename replaces that placeholder. Every refusal is thrown before the first filesystem change.

import { closeSync, lstatSync, mkdirSync, openSync, realpathSync, renameSync, statSync, unlinkSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

import { DataServerError } from "../errors.js";
import { bareNameProblem } from "../housekeeping/proposal.js";
import { resolveCaseDataRoot } from "../practice/matter-data-root.js";

export const IMPORTS_FOLDER = "_imports";

export interface MoveToImportsResult {
  moved_from: string;
  moved_to: string;
  created_folder: boolean;
}

const PROTECTED_SEGMENT = /^(privileged|disclosed|trash)$/i;

// A practice export the practitioner left directly in `_practice` (not in a subfolder) may be
// filed into `_imports`. An allowlist of the export kinds, never a denylist of Probanda's own
// names: Probanda writes no such file at the top of `_practice`, so a renamed database or a
// future Probanda file there stays protected.
const PRACTICE_FOLDER = "_practice";
const STRAY_EXPORT = /\.(xlsx|xls|csv|vcf)$/i;

export function fileOpsMoveToImports(source: string, fileName: string | undefined, env: NodeJS.ProcessEnv = process.env): MoveToImportsResult {
  if (typeof source !== "string" || !isAbsolute(source)) throw new DataServerError(`source must be an absolute host path: ${source}`, "invalid_path");
  let root: string;
  try {
    root = realpathSync.native(env.COCLERK_CASE_DATA_ROOT || resolveCaseDataRoot(env));
  } catch (err) {
    throw new DataServerError(`the case data root could not be found: ${(err as Error).message}`, "no_case_data_root");
  }
  let src: string;
  try {
    src = join(realpathSync.native(dirname(source)), basename(source));
    if (!lstatSync(src).isFile()) throw new DataServerError(`source is not a file: ${source}`, "not_a_file");
  } catch (err) {
    if (err instanceof DataServerError) throw err;
    throw new DataServerError(`source does not exist: ${source}`, "not_found");
  }
  const segments = src.split(/[\\/]+/);
  if (segments.some((segment) => PROTECTED_SEGMENT.test(segment)) || /^probanda\.json$/i.test(basename(src))) {
    throw new DataServerError(`source is protected (TRASH, a privileged or disclosed tree, or the matter pointer): ${src}`, "protected");
  }
  const inRoot = relative(root, src);
  const underRoot = !inRoot.startsWith("..") && !isAbsolute(inRoot);
  if (!underRoot && segments.some((segment) => segment.toLowerCase() === "0. case data")) {
    throw new DataServerError(`source is in a matter's case data folder: ${src}`, "protected");
  }
  if (underRoot) {
    const parts = inRoot.split(sep);
    const first = parts[0].toLowerCase();
    if (first === IMPORTS_FOLDER) throw new DataServerError(`source is already in ${IMPORTS_FOLDER}: ${src}`, "invalid_argument");
    const strayExport = first === PRACTICE_FOLDER && parts.length === 2 && STRAY_EXPORT.test(parts[1]);
    if (first !== "" && first.startsWith("_") && !strayExport) throw new DataServerError(`source is in one of Probanda's own folders: ${src}`, "protected");
  }

  const name = fileName ?? basename(src);
  if (typeof name !== "string" || name !== basename(name) || /[\\/]/.test(name)) {
    throw new DataServerError(`file_name must be a bare file name: ${name}`, "invalid_filename");
  }
  const problem = bareNameProblem(name);
  if (problem) throw new DataServerError(`file name ${JSON.stringify(name)} ${problem}`, "invalid_filename");

  const folder = join(root, IMPORTS_FOLDER);
  const dest = join(folder, name);
  const exists = (path: string) => {
    try {
      lstatSync(path);
      return true;
    } catch {
      return false;
    }
  };
  const createFolder = !exists(folder);
  if (!createFolder && !statSync(folder).isDirectory()) throw new DataServerError(`${folder} is not a folder`, "invalid_argument");
  if (exists(dest)) throw new DataServerError(`destination already exists; nothing is overwritten: ${dest}`, "dest_exists");
  if (statSync(src).dev !== statSync(createFolder ? root : folder).dev) {
    throw new DataServerError(`cannot move across devices; nothing was moved: ${src} -> ${dest}`, "cross_device");
  }

  if (createFolder) mkdirSync(folder);
  try {
    closeSync(openSync(dest, "wx"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new DataServerError(`destination already exists; nothing is overwritten: ${dest}`, "dest_exists");
    throw err;
  }
  try {
    renameSync(src, dest);
  } catch (err) {
    try {
      unlinkSync(dest);
    } catch (cleanup) {
      throw new DataServerError(
        `the move failed (${(err as Error).message}) and its empty placeholder could not be removed (${(cleanup as Error).message}): ${dest}`,
        "placeholder_left"
      );
    }
    if ((err as NodeJS.ErrnoException).code === "EXDEV") throw new DataServerError(`cannot move across devices; nothing was moved: ${src} -> ${dest}`, "cross_device");
    throw err;
  }
  return { moved_from: src, moved_to: realpathSync.native(dest), created_folder: createFolder };
}
