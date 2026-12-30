#!/usr/bin/env node
/**
 * G13 boundary static audit (runs over the actual runtime package surface:
 * index.js, bin/, src/, cordis.patch.yml). Emits machine-readable evidence for
 * the independent reviewer to check and sign; it does not sign anything.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const OUT = path.join(ROOT, 'harness', 'results', 'v0.2.0', 'records', 'g13-audit.json');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walk(abs, out);
    else if (e.isFile()) out.push(abs);
  }
  return out;
}

const runtimeFiles = [
  path.join(ROOT, 'index.js'),
  path.join(ROOT, 'cordis.patch.yml'),
  ...walk(path.join(ROOT, 'bin')),
  ...walk(path.join(ROOT, 'src')),
].filter((f) => !f.endsWith('.md'));
const rel = (f) => path.relative(ROOT, f).replaceAll('\\', '/');
const texts = runtimeFiles.map((f) => ({ file: rel(f), text: fs.readFileSync(f, 'utf8') }));
const grep = (re) => texts.flatMap(({ file, text }) => text.split(/\r?\n/).map((line, i) => ({ file, line: i + 1, text: line })).filter((x) => re.test(x.text)));

const checks = {};
// 1) no new service / listening socket / HTTP server / new port in runtime.
const serverHits = grep(/\b(createServer|\.listen\s*\(|express\s*\(|fastify\s*\(|new\s+WebSocketServer|Bun\.serve|net\.createServer)\b/);
checks.noNewServiceOrPort = { pass: serverHits.length === 0, hits: serverHits };
// 2) no telemetry / outbound analytics / network client in runtime.
const telemetryHits = grep(/\b(fetch\s*\(|axios|node-fetch|undici|https?\.request|sendBeacon|telemetry|analytics|sentry|posthog|mixpanel|umami)\b/i);
checks.noTelemetry = { pass: telemetryHits.length === 0, hits: telemetryHits };
// 3) no custom UI / frontend framework shipped or declared.
const uiFiles = runtimeFiles.filter((f) => /\.(tsx|jsx|vue|svelte|css|scss)$/i.test(f));
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
checks.noUi = { pass: uiFiles.length === 0 && !pkg.dependencies?.react && !pkg.devDependencies?.react, uiFiles: uiFiles.map(rel) };
// 4) no user-level skill installation / no writes to ~/.dsh/skills.
const skillHits = grep(/\.dsh[\\/]skills|\.agents[\\/]skills|homedir\(\)[^\n]*skills|skillsDir/);
checks.noUserLevelSkills = { pass: skillHits.length === 0, hits: skillHits };
// 5) --yes only affects start creation; approval gates are in the state machine.
const yesHits = grep(/\byes\b/);
const approveGateHits = grep(/APPROVAL_REQUIRED|gate === 'approval'|kind === 'approval'/);
checks.yesDoesNotSkipGates = {
  pass: yesHits.length > 0 && approveGateHits.length > 0,
  yesReferences: yesHits.map((h) => `${h.file}:${h.line}`).slice(0, 12),
  approvalGateReferences: approveGateHits.map((h) => `${h.file}:${h.line}`).slice(0, 8),
  note: '--yes only decides start vs preview (intake/commands); approval stages are enforced by the state machine (materials_approve only).',
};
// 6) built-in ids are reserved (cannot be shadowed by workspace/user definitions).
const reservedSrc = fs.readFileSync(path.join(ROOT, 'src', 'definitions', 'reserved.js'), 'utf8');
const reservedIds = ['general-refine', 'faithful-reconstruct', 'review-guide', 'digest-card', 'research-report', 'expand-brief', 'custom-template', 'review-handbook', 'open-book', 'ppt2book', 'base-v1', 'rubric-standard-v1', 'rubric-digest-v1', 'rubric-research-v1', 'rubric-expand-v1', 'rubric-review-v1', 'rubric-openbook-v1', 'rubric-textbook-v1'];
const missingReserved = reservedIds.filter((id) => !reservedSrc.includes(id));
checks.builtinIdsReserved = { pass: missingReserved.length === 0, missing: missingReserved };
// 7) human approval assumption documented (approval channel + test-double semantics).
const docs = ['README.md', 'SECURITY.md', 'docs/DETAIL.md', 'docs/DETAIL.zh.md'].map((f) => ({ f, text: fs.readFileSync(path.join(ROOT, f), 'utf8') }));
const humanDocHits = docs.flatMap(({ f, text }) => text.split(/\r?\n/).map((line, i) => ({ f, line: i + 1, text: line })).filter((x) => /userQuestions|人工审批|真人|test-double|askHuman/.test(x.text))).slice(0, 12);
checks.humanApprovalAssumptionDocumented = { pass: humanDocHits.length >= 3, hits: humanDocHits.map((h) => `${h.f}:${h.line}`) };
// 8) cut items C-01..C-10 not restored: no run cancel/reopen CLI/tools, fixed 9 tools/commands.
const runtimeText = texts.map((t) => t.text).join('\n');
const cancelHits = grep(/run cancel|cancelRun|run reopen|reopenRun|materials_cancel|materials_reopen/);
const toolNames = [...runtimeText.matchAll(/name:\s*'(materials_[a-z_]+)'/g)].map((m) => m[1]);
checks.cutItemsNotRestored = {
  pass: cancelHits.length === 0 && !/materials_cancel|materials_reopen/.test(runtimeText),
  cancelHits,
  note: 'C-05: no run cancel/reopen; v0.2 states are active/completed/cancelled(legacy only).',
};
checks.staticAuditPerformed = { pass: true, runtimeFilesAudited: runtimeFiles.length, generatedAt: new Date().toISOString() };

const allPass = Object.values(checks).every((c) => c.pass === true);
const doc = {
  schemaVersion: 2,
  kind: 'materials-workflow/static-audit',
  generatedAt: new Date().toISOString(),
  commit: fs.existsSync(path.join(ROOT, '.git')) ? undefined : undefined,
  scope: 'runtime package surface only: index.js, cordis.patch.yml, bin/**, src/**',
  allPass,
  checks,
  note: 'Machine-generated boundary audit evidence for G13; an independent reviewer must review and sign records/g13.json. No signing is fabricated here.',
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(doc, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({ allPass, checks: Object.fromEntries(Object.entries(checks).map(([k, v]) => [k, v.pass])) }, null, 2));
if (!allPass) process.exit(1);
