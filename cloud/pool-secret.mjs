// Shared maintainer secret source for scripts under cloud/.
//
// Reads POOL_SECRET_KEY from the environment first, then from the maintainer-only
// Windows Credential Manager entry Probanda/pool-secret-key (kept separate from
// the plugin's own Probanda/cloud-key entry). Never prints the secret.
//
// One-time save (run by the maintainer in their own terminal):
//   powershell -ExecutionPolicy Bypass -File cloud/save-pool-secret.ps1

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { readCredential, writeCredential } from "../source/mcp-shared/credential-manager.js";

export const POOL_SECRET_TARGET = "Probanda/pool-secret-key";
export const SAVE_COMMAND = "powershell -ExecutionPolicy Bypass -File cloud/save-pool-secret.ps1";
export const MISSING_SECRET_MESSAGE =
  `set POOL_SECRET_KEY first (or save it once in your own terminal with: ${SAVE_COMMAND})`;

const defaultPoolSecretStore = {
  read: () => (process.platform === "win32" ? readCredential(POOL_SECRET_TARGET) : Promise.resolve(null)),
  write: (secret) => writeCredential(POOL_SECRET_TARGET, secret),
};

/** Returns the maintainer project secret from env or Credential Manager, or null when absent. */
export async function loadPoolSecret(env = process.env, store = defaultPoolSecretStore) {
  const fromEnv = typeof env.POOL_SECRET_KEY === "string" ? env.POOL_SECRET_KEY.trim() : "";
  if (fromEnv) return fromEnv;
  const stored = await store.read();
  return typeof stored === "string" && stored.trim() ? stored.trim() : null;
}

/** Returns the maintainer project secret, or throws the standard missing-secret error. */
export async function requirePoolSecret(env = process.env, store = defaultPoolSecretStore) {
  const key = await loadPoolSecret(env, store);
  if (!key) throw new Error(MISSING_SECRET_MESSAGE);
  return key;
}

/** Validates and saves the maintainer project secret without printing it. */
export async function savePoolSecret(secret, store = defaultPoolSecretStore) {
  const trimmed = typeof secret === "string" ? secret.trim() : "";
  if (!trimmed) {
    throw new Error("POOL_SECRET_KEY cannot be empty; existing entry (if any) was not changed");
  }
  if (trimmed.startsWith("sb_publishable_")) {
    throw new Error("that is the publishable key; paste the Supabase project secret key instead");
  }
  await store.write(trimmed);
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const [flag, ...rest] = process.argv.slice(2);
  if (flag !== "--write-stdin" || rest.length) {
    console.error("usage: node cloud/pool-secret.mjs --write-stdin");
    process.exit(1);
  }
  await savePoolSecret(await readStdin());
  console.log(`Saved POOL_SECRET_KEY to Windows Credential Manager (${POOL_SECRET_TARGET}).`);
}
