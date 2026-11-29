// Asks commons-find one question and prints its reply, the reply the plugin's
// search tool returns (the plan's phase 7). Run from Probanda's development
// machine. Only reads.
//
//   node find.mjs "<question>" [limit]
//
// The secret key comes from POOL_SECRET_KEY in the environment or Windows
// Credential Manager (saved once with cloud/save-pool-secret.ps1). This script
// prints no key.

import { requirePoolSecret } from "../../pool-secret.mjs";

const ENDPOINT = "https://nbzkuhgiqscjkypedqff.supabase.co/functions/v1/commons-find";
const key = await requirePoolSecret();
const [text, limit] = process.argv.slice(2);
if (!text) throw new Error('usage: node find.mjs "<question>" [limit]');

const res = await fetch(ENDPOINT, {
  method: "POST",
  headers: { apikey: key, "Content-Type": "application/json" },
  body: JSON.stringify(limit ? { text, limit: Number(limit) } : { text }),
});
console.log(`${res.status} ${JSON.stringify(JSON.parse(await res.text()), null, 1)}`);
