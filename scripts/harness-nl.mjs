#!/usr/bin/env node
/**
 * CLI wrapper for the NL harness.
 *
 *   node scripts/harness-nl.mjs [run] [--candidates replay] [--out <file>] [--no-write]
 *   node scripts/harness-nl.mjs generate [--check]
 *   node scripts/harness-nl.mjs verify [--result <file>] [--no-rerun]
 *   node scripts/harness-nl.mjs freeze [--result <file>] [--out <file>] [--force]
 *
 * `run` is the deterministic replay evaluation (REPLAY/SYNTHETIC evidence).
 * `generate` regenerates corpus/held-out/candidates from the seed blueprint.
 * `verify` validates a stored result against current corpus/prompt/thresholds
 * hashes + frozen baseline, and (unless --no-rerun) re-runs replay to detect
 * stale results.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runNlReplay, main as runMain, DEFAULT_ROOT } from '../harness/nl/run.mjs';
import { generate } from '../harness/nl/seed.mjs';
import { verifyNlResult, verifyNlFile, computeCurrentNlIntegrity } from '../harness/nl/verify.mjs';
import { freezeNlBaseline } from './harness-freeze.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const cmd = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'run';
const rest = cmd === 'run' && argv[0] && !argv[0].startsWith('--') ? argv.slice(1) : argv;

async function verifyCmd() {
  const get = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : null; };
  const resultPath = get('--result') ? path.resolve(get('--result')) : path.join(ROOT, 'harness', 'results', 'v0.2.0', 'nl.json');
  if (!fs.existsSync(resultPath)) { console.error(`result not found: ${resultPath}`); return 2; }
  const { result, thresholds, baseline, currentIntegrity } = verifyNlFile({ root: ROOT, resultPath });
  let fresh = null;
  if (result.mode === 'replay' && !rest.includes('--no-rerun')) {
    const replay = await runNlReplay({ root: ROOT });
    fresh = { metrics: replay.result.metrics, counts: replay.result.counts, verdict: replay.result.verdict, negativeControls: replay.result.negativeControls };
  }
  const v = verifyNlResult(result, { thresholds, baseline, currentIntegrity, fresh });
  console.log(`NL verify: ${v.ok ? 'OK' : 'FAIL'} (verdict=${result.verdict}, evidenceClass=${result.evidenceClass ?? 'n/a'})`);
  for (const g of v.computed.gates) console.log(`  gate ${g.pass ? 'PASS' : 'FAIL'} ${g.metric}: observed=${g.observed} ${g.op} ${g.threshold}`);
  if (v.failures.length) { console.error(`failures (${v.failures.length}):`); for (const f of v.failures) console.error(`  - ${f}`); return 1; }
  console.log('all checks passed');
  return 0;
}

async function freezeCmd() {
  const get = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : null; };
  const resultPath = get('--result') ? path.resolve(get('--result')) : path.join(ROOT, 'harness', 'results', 'v0.2.0', 'nl.json');
  const outPath = get('--out') ? path.resolve(get('--out')) : null;
  const res = await freezeNlBaseline({ root: ROOT, resultPath, outPath, force: rest.includes('--force') });
  console.log(res.message);
  return res.ok ? 0 : 1;
}

try {
  if (cmd === 'generate') {
    const r = await generate({ check: rest.includes('--check') });
    process.exitCode = r.ok ? 0 : 1;
  } else if (cmd === 'verify') {
    process.exitCode = await verifyCmd();
  } else if (cmd === 'freeze') {
    process.exitCode = await freezeCmd();
  } else if (cmd === 'run') {
    process.exitCode = await runMain(rest, { root: ROOT });
  } else {
    console.error(`unknown command: ${cmd} (use run|generate|verify|freeze)`);
    process.exitCode = 2;
  }
} catch (err) {
  console.error(err?.stack ?? err);
  process.exitCode = 2;
}
void DEFAULT_ROOT; void computeCurrentNlIntegrity;
