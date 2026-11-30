/**
 * The command-line verifier (verify_practice_record.mjs), for an auditor or a pipeline:
 *
 *     node verify_practice_record.mjs journeyman-practice-record.json
 *
 * Exit status: 0 the record verifies, 1 it does not, 2 the file could not be read. Built by
 * scripts/build_verifier.mjs into one file that needs only Node 20 or later (WebCrypto Ed25519) and nothing
 * installed.
 */
import { readFile } from "node:fs/promises";
import { checkPracticeRecord } from "./checkRecord";

async function main(argv: string[]): Promise<number> {
  const path = argv[0];
  if (!path || argv.length > 1) {
    console.error("usage: node verify_practice_record.mjs <practice-record.json>");
    return 2;
  }
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (e) {
    console.error(`could not read ${path}: ${String(e)}`);
    return 2;
  }
  const check = await checkPracticeRecord(text);
  console.log(check.verdict);
  for (const d of check.details) console.log(`  - ${d}`);
  if (check.limits.length) {
    console.log("What this check does not establish:");
    for (const d of check.limits) console.log(`  - ${d}`);
  }
  return check.valid ? 0 : 1;
}

process.exitCode = await main(process.argv.slice(2));
