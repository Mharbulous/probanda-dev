// Where timecamping.db, the day-evidence store, lives. Kept apart from timecamping/backend.ts so
// billing's `timekeeping` server can find the file for its one read-only day read
// (time-review/day-read.ts) without bundling the store's write paths.
import { join } from "node:path";

import { resolveCaseDataRoot } from "./practice/matter-data-root.js";

// COCLERK_TIMECAMPING_DB_PATH is a full-path test override, mirroring
// COCLERK_TIME_PIPELINE_DB_PATH; otherwise the file sits alongside
// practice.db and time_pipeline.db under the same case_data_root\_practice\
// folder -- single, fixed, per-practitioner, not per-matter.
export function resolveTimecampingDbPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.COCLERK_TIMECAMPING_DB_PATH) return env.COCLERK_TIMECAMPING_DB_PATH;
  const root = resolveCaseDataRoot(env);
  return join(root, "_practice", env.COCLERK_TIMECAMPING_DB_NAME || "timecamping.db");
}
