#!/usr/bin/env node
/**
 * Run `npm test` and write machine-readable test evidence for release-gate G2.
 *
 *   node scripts/harness-tests.mjs [--command "npm test"] [--out <file>] [--timeout-ms 900000]
 *
 * Output (default harness/results/v0.2.0/tests.json):
 *   {kind:'materials-workflow/test-evidence', command, exitCode, head, node, platform,
 *    generatedAt, totals:{tests,pass,fail,skipped,todo,durationMs}, failed:[...], skipped:[...],
 *    realToolSkipped:[...], tail:[...]}
 *
 * The evidence is a record of an actual run; it is never synthesized. `release-gate`
 * requires exitCode=0, fail=0 and (G6) zero skipped real-tool tests.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function gitHead() { try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch { return null; } }

export function parseTap(text) {
  const totals = { tests: null, pass: null, fail: null, skipped: null, todo: null, durationMs: null };
  const failed = [];
  const skipped = [];
  const lines = String(text ?? '').split(/\r?\n/);
  // Node's test runner prints TAP (`# tests N`, `not ok ...`) when piped but the
  // spec reporter (`ℹ tests N`, `✖ name (1.2ms)`, `﹣ name (0.1ms) # SKIP`) in
  // some environments / with `--test-reporter=spec`. Support both.
  for (const line of lines) {
    let m = line.match(/^(?:#\s*|ℹ\s*)tests\s+(\d+)/); if (m) totals.tests = Number(m[1]);
    m = line.match(/^(?:#\s*|ℹ\s*)pass\s+(\d+)/); if (m) totals.pass = Number(m[1]);
    m = line.match(/^(?:#\s*|ℹ\s*)fail\s+(\d+)/); if (m) totals.fail = Number(m[1]);
    m = line.match(/^(?:#\s*|ℹ\s*)skipped\s+(\d+)/); if (m) totals.skipped = Number(m[1]);
    m = line.match(/^(?:#\s*|ℹ\s*)cancelled\s+(\d+)/); if (m) totals.cancelled = Number(m[1]);
    m = line.match(/^(?:#\s*|ℹ\s*)todo\s+(\d+)/); if (m) totals.todo = Number(m[1]);
    m = line.match(/^(?:#\s*|ℹ\s*)duration_ms\s+([\d.]+)/); if (m) totals.durationMs = Number(m[1]);
    // TAP failures
    m = line.match(/^\s*not ok\s+\d+\s*-\s*(.+)$/);
    if (m) failed.push(m[1].trim());
    // TAP skips
    m = line.match(/^\s*ok\s+\d+\s*-\s*(.+?)\s*#\s*SKIP\b.*$/);
    if (m) skipped.push(m[1].trim());
    // spec reporter failed lines: "✖ name (12.3ms)" (skip the trailing "✖ failing tests:" summary)
    m = line.match(/^\s*✖\s+(.+?)\s+\(([\d.]+)\s*m?s\)\s*$/);
    if (m && !/^failing tests:?/.test(m[1])) failed.push(m[1].trim());
    // spec reporter skipped lines: "﹣ name (0.1ms) # SKIP ..." or "﹣ name (0.1ms)"
    m = line.match(/^\s*﹣\s+(.+?)\s+\(([\d.]+)\s*m?s\)\s*(?:#\s*SKIP.*)?$/);
    if (m) skipped.push(m[1].trim());
  }
  // De-duplicate names (spec reporter repeats failing tests in the summary).
  const uniq = (arr) => [...new Set(arr)];
  return { totals, failed: uniq(failed), skipped: uniq(skipped) };
}

export function main(argv = process.argv.slice(2)) {
  const get = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
  const command = get('--command') ?? 'npm test';
  const timeout = Number(get('--timeout-ms') ?? 900000);
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version ?? '0.2.0';
  const outFile = get('--out') ? path.resolve(get('--out')) : path.join(ROOT, 'harness', 'results', `v${version}`, 'tests.json');
  const startedAt = new Date().toISOString();
  const isWin = process.platform === 'win32';
  const res = spawnSync(command, { cwd: ROOT, shell: true, encoding: 'utf8', timeout, windowsHide: true, env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' } });
  const stdout = res.stdout ?? '';
  const stderr = res.stderr ?? '';
  const combined = `${stdout}\n${stderr}`;
  const parsed = parseTap(combined);
  const exitCode = typeof res.status === 'number' ? res.status : (res.error ? 1 : null);
  const realToolSkipped = parsed.skipped.filter((name) => /REAL_TOOLS|real.?tool|真实工具|真实中文|真实 LaTeX|真实 Office/i.test(name));
  const tail = combined.trimEnd().split(/\r?\n/).slice(-40);
  const doc = {
    schemaVersion: 1,
    kind: 'materials-workflow/test-evidence',
    version,
    generatedAt: new Date().toISOString(),
    startedAt,
    command,
    cwd: ROOT,
    head: gitHead(),
    node: process.version,
    platform: process.platform,
    exitCode,
    signal: res.signal ?? null,
    error: res.error ? String(res.error.message ?? res.error) : null,
    totals: parsed.totals,
    failed: parsed.failed,
    skipped: parsed.skipped,
    realToolSkipped,
    skippedCount: parsed.totals.skipped ?? parsed.skipped.length,
    tail,
  };
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  console.log(`tests: exit=${exitCode} tests=${doc.totals.tests} pass=${doc.totals.pass} fail=${doc.totals.fail} skipped=${doc.totals.skipped} realToolSkipped=${realToolSkipped.length}`);
  console.log(`wrote ${outFile}`);
  return exitCode === 0 && (doc.totals.fail ?? 0) === 0 ? 0 : 1;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try { process.exitCode = main(); } catch (err) { console.error(err?.stack ?? err); process.exitCode = 2; }
}
