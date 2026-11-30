// Reports how src/time-review/chunks.ts would chunk one saved day, as counts and instants only,
// never a line's text (docs/Plans/2026-11-30_day-chunking-plan.md section 9). Run after a build, from
// source/lawyer/mcp, with the same environment the server runs in, so the store is found the way the
// server finds it:
//
//   node scripts/chunk-report.mjs <YYYY-MM-DD>
//   node scripts/chunk-report.mjs --help
//
// Exit code: 0 when the report's `pass` is true, 1 when it is false, 2 on a usage or read error.

const USAGE = "usage: node scripts/chunk-report.mjs <YYYY-MM-DD>   (prints one JSON object of counts; exit 0 when pass is true, 1 when not)";

const arg = process.argv[2];
if (arg === "--help" || arg === "-h") {
  console.log(USAGE);
  process.exit(0);
}
if (!arg || !/^\d{4}-\d{2}-\d{2}$/.test(arg) || process.argv.length > 3) {
  console.error(USAGE);
  process.exit(2);
}

const build = (path) => import(new URL(`../build/${path}`, import.meta.url).href);
const [{ chunkReport }, { NAMESPACE, readDayEvidence }, { readDayFromStore }, { READING_PREFIX }, { timePipelineList }] = await Promise.all([
  build("time-review/chunks.js"),
  build("time-review/records.js"),
  build("time-review/day-read.js"),
  build("time-review/page.js"),
  build("time-pipeline/backend.js"),
]);

try {
  const record = readDayEvidence(arg, {});
  if (record === null) {
    console.error(`chunk-report: no day_evidence is saved for ${arg}`);
    process.exit(2);
  }
  let legend = record.legend;
  if (!legend) {
    const read = readDayFromStore(arg, process.env);
    if (read.gate !== "passed") throw new Error(`the record has no legend and the day read for ${arg} did not pass its gate`);
    legend = read.legend;
  }
  const readings = new Set(timePipelineList(NAMESPACE, READING_PREFIX, process.env).items.map((item) => item.key.slice(READING_PREFIX.length)));
  const report = chunkReport(record, legend, readings);
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.pass ? 0 : 1);
} catch (error) {
  console.error(`chunk-report: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}
