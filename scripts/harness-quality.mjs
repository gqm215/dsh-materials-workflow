#!/usr/bin/env node
/**
 * CLI wrapper for the quality rubric harness (spec §10.4).
 *
 *   node scripts/harness-quality.mjs verify --result harness/results/v0.2.0/quality.json
 *   node scripts/harness-quality.mjs run --judge <judge.json> --human <human.json> [--out <file>]
 *   node scripts/harness-quality.mjs freeze --result <file> [--out <baseline>] [--force]
 *
 * `verify` is the deterministic check used by release-gate G5; `run` assembles
 * a result from REAL judge + human inputs (never invents scores); `freeze`
 * writes harness/baselines/quality.v0.2.0.json only for a verified passing
 * result with a human sign-off. Templates in harness/quality/templates/ are
 * not results and are rejected by `verify`.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main as verifyMain } from '../harness/quality/verify.mjs';
import { main as runMain } from '../harness/quality/run.mjs';
import { freezeQualityBaseline } from './harness-freeze.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const cmd = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'verify';
const rest = cmd === argv[0] ? argv.slice(1) : argv;
const get = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : null; };

try {
  if (cmd === 'verify') {
    process.exitCode = verifyMain(rest, { root: ROOT });
  } else if (cmd === 'run') {
    process.exitCode = runMain(rest, { root: ROOT });
  } else if (cmd === 'freeze') {
    const r = freezeQualityBaseline({
      root: ROOT,
      resultPath: get('--result') ? path.resolve(get('--result')) : undefined,
      outPath: get('--out') ? path.resolve(get('--out')) : undefined,
      force: rest.includes('--force'),
    });
    console.log(r.message);
    process.exitCode = r.ok ? 0 : 1;
  } else {
    console.error(`unknown command: ${cmd} (use verify|run|freeze)`);
    process.exitCode = 2;
  }
} catch (err) {
  console.error(err?.stack ?? err);
  process.exitCode = 2;
}
