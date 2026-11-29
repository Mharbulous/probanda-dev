// Ingest-run markers (#327): an ingest run's lease and journal stay on the computer that began it
// (ingest-run.ts), so the other computer cannot see the run. Each run therefore also leaves one small
// marker in the matter's synced case data folder, `Ingest runs\<run folder>.json`, naming the
// computer, its current run id and when it began. Only the computer that began a run writes or removes
// its marker, so the two computers never write one file. The other computer only reads them, to say
// where an unfinished ingest is: "started on <computer>. Finish it there, or start again here."
//
// Every call here is best effort and never throws: a marker that cannot be written or read costs
// only that sentence, never the ingest. No marker is written on a computer with no device identity
// (device-identity.ts), and a marker older than the run folders' own 30 days is ignored.
//
// Commandment 3: the computer name goes only into the matter's own synced folder, which stays on the
// practitioner's computers.

import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { deviceIdentity } from "../device-identity.js";
import { caseDataFolder } from "./locate.js";

export interface IngestMarker {
  /** The run's folder name on the computer that began it: the run id it began with. */
  run: string;
  /** The run's current run id, which a resume replaces. */
  run_id: string;
  device_id: string;
  device_name: string;
  started: string;
}

const FOLDER = "Ingest runs";
/** The run folders' own keep window (ingest-run.ts KEEP_MS): an older marker is a crashed run's leftover. */
const KEEP_MS = 30 * 24 * 60 * 60_000;
const RUN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function markerDir(matterRoot: string, env: NodeJS.ProcessEnv): string | null {
  try {
    return join(caseDataFolder(matterRoot, env), FOLDER);
  } catch {
    return null;
  }
}

function parse(text: string): IngestMarker | null {
  try {
    const m = JSON.parse(text) as Partial<IngestMarker>;
    const fields = [m.run, m.run_id, m.device_id, m.device_name, m.started];
    if (!fields.every((f) => typeof f === "string" && f !== "") || !RUN.test(m.run as string)) return null;
    if (!(Date.now() - Date.parse(m.started as string) < KEEP_MS)) return null;
    return m as IngestMarker;
  } catch {
    return null;
  }
}

/** Every readable marker of the matter that is not past the keep window. */
export function readMarkers(matterRoot: string, env: NodeJS.ProcessEnv = process.env): IngestMarker[] {
  const dir = markerDir(matterRoot, env);
  if (dir === null) return [];
  try {
    return readdirSync(dir)
      .filter((name) => RUN.test(name.replace(/\.json$/, "")) && name.endsWith(".json"))
      .flatMap((name) => {
        try {
          const m = parse(readFileSync(join(dir, name), "utf-8"));
          return m !== null && `${m.run}.json` === name ? [m] : [];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}

/** The markers another computer left: those whose device id is not this computer's. With no identity
 *  here, every marker is another computer's. */
export function markersElsewhere(matterRoot: string, env: NodeJS.ProcessEnv = process.env): IngestMarker[] {
  const own = deviceIdentity(env).device_id;
  return readMarkers(matterRoot, env).filter((m) => m.device_id !== own);
}

/** Writes or rewrites the marker of run folder `run`, whole: a temp file in the same folder, then a
 *  rename over the marker. Nothing is written on a computer with no device identity. */
export function writeMarker(matterRoot: string, run: string, runId: string, started: string, env: NodeJS.ProcessEnv = process.env): void {
  if (!RUN.test(run)) return;
  const { device_id, device_name } = deviceIdentity(env);
  if (device_id === null || device_name === null) return;
  const dir = markerDir(matterRoot, env);
  if (dir === null) return;
  try {
    mkdirSync(dir, { recursive: true });
    const target = join(dir, `${run}.json`);
    const temp = `${target}.${process.pid}.tmp`;
    const marker: IngestMarker = { run, run_id: runId, device_id, device_name, started };
    writeFileSync(temp, JSON.stringify(marker), "utf-8");
    renameSync(temp, target);
  } catch {
    // Best effort: the other computer is told less, and the ingest goes on.
  }
}

/** Removes this computer's markers among `runs` (run folder names): one per run that ended, or whose
 *  folder is gone. A marker another computer wrote is never removed here. */
export function dropMarkers(matterRoot: string, runs: string[], env: NodeJS.ProcessEnv = process.env): void {
  const own = deviceIdentity(env).device_id;
  if (own === null || runs.length === 0) return;
  const dir = markerDir(matterRoot, env);
  if (dir === null) return;
  const wanted = new Set(runs.filter((run) => RUN.test(run)));
  for (const m of readMarkers(matterRoot, env)) {
    if (m.device_id !== own || !wanted.has(m.run)) continue;
    try {
      unlinkSync(join(dir, `${m.run}.json`));
    } catch {
      // Left: the keep window retires it.
    }
  }
}

/** This computer's markers whose run folder is not among `liveRuns`: a run that ended or was swept
 *  without removing its marker. */
export function ownStaleMarkers(matterRoot: string, liveRuns: Set<string>, env: NodeJS.ProcessEnv = process.env): string[] {
  const own = deviceIdentity(env).device_id;
  if (own === null) return [];
  return readMarkers(matterRoot, env).filter((m) => m.device_id === own && !liveRuns.has(m.run)).map((m) => m.run);
}

/** The sentence for an unfinished ingest another computer began. */
export function startedElsewhere(m: IngestMarker): string {
  return `An ingest of this matter was started on ${m.device_name} at ${m.started.slice(0, 16).replace("T", " ")} UTC and has not finished. Finish it on ${m.device_name}, or the documents it read will be read again here.`;
}
