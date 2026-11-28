// This computer's identity (#321): a random `device_id` and an editable `device_name` (the
// computer's name when first stamped), kept as top-level keys of the device probanda.json
// (config-path.ts). The server stamps both; the model never types either. Decision 1 of
// docs/Plans/2026-11-11_bill-multi-device.md.
//
// Stamping happens only into a settings file that already exists and holds a JSON object. A
// missing file is how config_status recognises a new device (/probanda-setup), so this never
// creates one: it returns nulls instead. An existing value is never replaced, so a device_name the
// practitioner edited by hand stays. The write goes to every configWritePaths target by temp file
// and rename, as config_set_root's does, keeping every other key.
//
// Commandment 3: the computer name stays on this machine and in the synced folders. Nothing here
// sends it anywhere, and the suggestion facts keep stripping it (suggestions/environment.ts).

import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";

import { configPath, configWritePaths } from "./config-path.js";

export interface DeviceIdentity {
  device_id: string | null;
  device_name: string | null;
}

const NONE: DeviceIdentity = { device_id: null, device_name: null };

function filled(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** Adds device_id and device_name to an object read from probanda.json when either is missing.
 * Returns true when it changed the object. */
export function stampDevice(config: Record<string, unknown>): boolean {
  let changed = false;
  if (!filled(config.device_id)) {
    config.device_id = randomBytes(16).toString("hex");
    changed = true;
  }
  if (!filled(config.device_name)) {
    config.device_name = hostname() || "this computer";
    changed = true;
  }
  return changed;
}

/** Writes the whole settings object to every configWritePaths target, each by temp file and rename,
 * so a reader never sees half a file. Returns the targets, the first being the one a result reports.
 * The only writer of probanda.json here and in config_set_root. */
export function writeConfigFile(env: NodeJS.ProcessEnv, config: Record<string, unknown>): string[] {
  const written = configWritePaths(env);
  for (const target of written) {
    mkdirSync(dirname(target), { recursive: true });
    const temp = `${target}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(config, null, 2) + "\n", "utf-8");
    renameSync(temp, target);
  }
  return written;
}

/** This computer's device_id and device_name, stamped into the existing settings file on first use.
 * Never throws: a missing, unreadable or non-object settings file, or a failed write, gives nulls. */
export function deviceIdentity(env: NodeJS.ProcessEnv = process.env): DeviceIdentity {
  let config: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(readFileSync(configPath(env), "utf-8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return NONE;
    config = parsed as Record<string, unknown>;
  } catch {
    return NONE;
  }
  if (stampDevice(config)) {
    try {
      writeConfigFile(env, config);
    } catch {
      return NONE;
    }
  }
  return { device_id: config.device_id as string, device_name: config.device_name as string };
}
