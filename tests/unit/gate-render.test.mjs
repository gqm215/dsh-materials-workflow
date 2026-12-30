// Render/final-map/verification gate negatives (spec §6.4.1, §9.7.2, §6.7.3):
// final-map-valid, key-claim-locations, render-record-valid, clean-deliverable,
// citation-policy, traceability-final, verification-complete.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { evaluateChecks } from '../../src/gates/evaluate.js';
import {
  makeWorkspace,
  cleanupWorkspace,
  driveToFinalApproval,
  readJson,
  fixedClock,
  fakePreset,
  EXCERPT,
  CANDIDATE_TEXT,
} from './helpers/runtime-fixtures.mjs';

const clock = fixedClock;
const runDirOf = (ws, runId) => path.join(ws, '_dsh', 'runs', runId);

async function renderEnv(ws, runId) {
  const runDir = runDirOf(ws, runId);
  const state = await readJson(path.join(runDir, '.workflow', 'state.json'));
  const requirement = await readJson(path.join(runDir, '.workflow', 'requirement.json'));
  const workflow = await readJson(path.join(runDir, '.workflow', 'definition.json'));
  return { runDir, state, requirement, workflow };
}

async function evaluateStage(env, { ws, kind, requirement = null, state = null }) {
  const stageDef = env.workflow.stages.find((s) => s.kind === kind);
  const stage = (state ?? env.state).stages.find((s) => s.kind === kind) ?? { id: stageDef.id, kind };
  return evaluateChecks({
    workspace: ws,
    runDir: env.runDir,
    state: state ?? env.state,
    stage,
    stageDef,
    requirement: requirement ?? env.requirement,
    workflow: env.workflow,
    preset: fakePreset(),
    clock,
  });
}

const byType = (res, type) => res.results.find((r) => r.type === type);
const codes = (check) => (check?.failures ?? []).map((f) => f.code);

async function rewriteJson(file, mutate) {
  const doc = await readJson(file);
  mutate(doc);
  await writeFile(file, JSON.stringify(doc, null, 2) + '\n', 'utf8');
}

test('render gate baseline: render-record-valid / final-map-valid / key-claim-locations / clean / citation-policy / traceability-final all pass on the fixture', async () => {
  const ws = await makeWorkspace('mw-render-ok-');
  try {
    const { runId } = await driveToFinalApproval(ws);
    const env = await renderEnv(ws, runId);
    const res = await evaluateStage(env, { ws, kind: 'render' });
    assert.equal(res.ok, true, JSON.stringify(res.failedChecks.map((c) => ({ type: c.type, failures: codes(c) }))));
    assert.deepEqual(res.results.map((r) => r.type), ['manifest-integrity', 'required-artifacts', 'render-record-valid', 'final-map-valid', 'key-claim-locations', 'clean-deliverable', 'citation-policy', 'traceability-final']);
    const map = byType(res, 'final-map-valid');
    assert.equal(map.ok, true);
    assert.equal(map.scope.keyClaims, 1);
    assert.equal(map.scope.acceptance, 1);
    const kc = byType(res, 'key-claim-locations');
    assert.equal(kc.ok, true);
    assert.deepEqual(kc.scope, { examined: 1, keyClaims: 1, mapped: 1, missing: 0, file: '50_final/final-map.json' });
    const clean = byType(res, 'clean-deliverable');
    assert.equal(clean.ok, true);
    assert.equal(clean.scope.policy, 'references');
    assert.ok(clean.scope.examined > 0);
    const trace = byType(res, 'traceability-final');
    assert.equal(trace.ok, true);
    assert.equal(trace.scope.met, 2);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('final-map-valid / key-claim-locations: missing key claim, short or non-substring excerpt, wrong writer, section/traceability mismatch, candidate hash mismatch all fail', async () => {
  const ws = await makeWorkspace('mw-render-map-');
  try {
    const { runId } = await driveToFinalApproval(ws);
    const env = await renderEnv(ws, runId);
    const mapFile = path.join(env.runDir, '50_final', 'final-map.json');
    const sidecarFile = path.join(env.runDir, '50_final', 'deliverable.txt');
    const candidateFile = path.join(env.runDir, '50_final', 'candidate', 'deliverable.md');
    const traceFile = path.join(env.runDir, '50_final', 'traceability.json');
    const mapOriginal = await readFile(mapFile, 'utf8');
    const sidecarOriginal = await readFile(sidecarFile, 'utf8');
    const candidateOriginal = await readFile(candidateFile, 'utf8');
    const traceOriginal = await readFile(traceFile, 'utf8');

    // (a) missing key claim entry => KEY_CLAIM_LOCATION_MISSING in both final-map-valid and key-claim-locations
    await rewriteJson(mapFile, (m) => { m.claims = []; });
    let res = await evaluateStage(env, { ws, kind: 'render' });
    let fm = byType(res, 'final-map-valid');
    let kc = byType(res, 'key-claim-locations');
    assert.equal(fm.ok, false);
    assert.ok(codes(fm).includes('KEY_CLAIM_LOCATION_MISSING'));
    assert.equal(kc.ok, false);
    assert.ok(codes(kc).includes('KEY_CLAIM_LOCATION_MISSING'));
    assert.equal(kc.scope.missing, 1);
    assert.ok(kc.scope.mapped === 0);
    await writeFile(mapFile, mapOriginal, 'utf8');

    // (b) excerpt too short (<16 normalized chars). The canonical final-map
    // schema carries excerpts in `location.excerpt` (validated by the delegate).
    await rewriteJson(mapFile, (m) => { m.claims[0].location.excerpt = '太短了'; m.acceptance[0].location.excerpt = '太短了'; });
    res = await evaluateStage(env, { ws, kind: 'render' });
    fm = byType(res, 'final-map-valid');
    kc = byType(res, 'key-claim-locations');
    assert.equal(fm.ok, false);
    assert.ok(fm.failures.some((f) => f.code === 'KEY_CLAIM_LOCATION_MISSING' && /excerpt 归一化后仅/.test(f.message)), JSON.stringify(fm.failures));
    assert.equal(kc.ok, false);
    assert.ok(codes(kc).includes('KEY_CLAIM_LOCATION_MISSING'));
    await writeFile(mapFile, mapOriginal, 'utf8');

    // (c) excerpt not present in sidecar
    await rewriteJson(mapFile, (m) => { m.claims[0].location.excerpt = '这是一段在候选侧车中根本不存在的内容文本'; });
    res = await evaluateStage(env, { ws, kind: 'render' });
    fm = byType(res, 'final-map-valid');
    kc = byType(res, 'key-claim-locations');
    assert.equal(fm.ok, false);
    assert.ok(fm.failures.some((f) => /excerpt 在候选侧车中无法定位/.test(f.message)), JSON.stringify(fm.failures));
    assert.equal(kc.ok, false);
    await writeFile(mapFile, mapOriginal, 'utf8');

    // (d) wrong writer for md/html (must be engine, not agent)
    await rewriteJson(mapFile, (m) => { m.writer = 'agent'; });
    res = await evaluateStage(env, { ws, kind: 'render' });
    fm = byType(res, 'final-map-valid');
    assert.equal(fm.ok, false);
    assert.ok(fm.failures.some((f) => f.code === 'FINAL_MAP_INVALID' && /writer 必须为 engine/.test(f.message)), JSON.stringify(fm.failures));
    await writeFile(mapFile, mapOriginal, 'utf8');

    // (e) section not a visible heading / traceability final.location mismatch
    await rewriteJson(mapFile, (m) => { m.claims[0].section = '## 根本不存在的章节'; m.claims[0].location.section = '## 根本不存在的章节'; });
    res = await evaluateStage(env, { ws, kind: 'render' });
    fm = byType(res, 'final-map-valid');
    kc = byType(res, 'key-claim-locations');
    assert.equal(fm.ok, false);
    assert.ok(fm.failures.some((f) => f.code === 'KEY_CLAIM_LOCATION_MISSING' && /不是侧车\/最终追踪中存在的标题/.test(f.message)), JSON.stringify(fm.failures));
    assert.equal(kc.ok, false);
    await writeFile(mapFile, mapOriginal, 'utf8');
    // traceability final.location differs from final-map acceptance section (both locatable)
    await rewriteJson(traceFile, (t) => { t.rows.find((r) => r.id === 'A1').final.location = '## 附录'; });
    await writeFile(sidecarFile, `${sidecarOriginal}\n## 附录\n\n补充说明。\n`, 'utf8');
    res = await evaluateStage(env, { ws, kind: 'render' });
    fm = byType(res, 'final-map-valid');
    const trace = byType(res, 'traceability-final');
    assert.equal(trace.ok, true, 'traceability-final accepts the new location (it is a real heading)');
    assert.equal(fm.ok, false);
    assert.ok(fm.failures.some((f) => f.code === 'FINAL_MAP_INVALID' && /acceptance A1 的 section「## 结论」与最终追踪矩阵 final\.location 不一致/.test(f.message)), JSON.stringify(fm.failures));
    await writeFile(traceFile, traceOriginal, 'utf8');
    await writeFile(sidecarFile, sidecarOriginal, 'utf8');

    // (f) candidate hash mismatch (candidate modified after map/render were produced)
    await writeFile(candidateFile, `${candidateOriginal}\n被追加的字节。\n`, 'utf8');
    res = await evaluateStage(env, { ws, kind: 'render' });
    fm = byType(res, 'final-map-valid');
    const rr = byType(res, 'render-record-valid');
    assert.equal(fm.ok, false);
    assert.ok(fm.failures.some((f) => f.code === 'FINAL_MAP_INVALID' && /candidate\.sha256 与实际候选哈希不一致/.test(f.message)), JSON.stringify(fm.failures));
    assert.equal(rr.ok, false);
    assert.ok(rr.failures.some((f) => /candidate\.sha256 与候选实际哈希不符/.test(f.message)));
    await writeFile(candidateFile, candidateOriginal, 'utf8');
    // baseline restored
    res = await evaluateStage(env, { ws, kind: 'render' });
    assert.equal(res.ok, true, JSON.stringify(res.failedChecks.map((c) => ({ type: c.type, failures: codes(c) }))));
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('render-record-valid: missing render.json / wrong final-map writer / template hash mismatch / stale draft hash fail; clean-deliverable and citation-policy catch internal markers, claims.jsonl and citationPolicy=none violations', async () => {
  const ws = await makeWorkspace('mw-render-clean-');
  try {
    const { runId } = await driveToFinalApproval(ws);
    const env = await renderEnv(ws, runId);
    const runDir = env.runDir;
    const renderFile = path.join(runDir, '50_final', 'render.json');
    const sidecarFile = path.join(runDir, '50_final', 'deliverable.txt');
    const candidateFile = path.join(runDir, '50_final', 'candidate', 'deliverable.md');
    const renderOriginal = await readFile(renderFile, 'utf8');
    const sidecarOriginal = await readFile(sidecarFile, 'utf8');
    const candidateOriginal = await readFile(candidateFile, 'utf8');

    // wrong finalMap.writer in render record
    await rewriteJson(renderFile, (r) => { r.finalMap.writer = 'agent'; });
    let res = await evaluateStage(env, { ws, kind: 'render' });
    let rr = byType(res, 'render-record-valid');
    assert.equal(rr.ok, false);
    assert.ok(rr.failures.some((f) => /finalMap\.writer 应为 engine/.test(f.message)), JSON.stringify(rr.failures));
    await writeFile(renderFile, renderOriginal, 'utf8');
    // template hash mismatch vs startup snapshot
    await rewriteJson(renderFile, (r) => { r.template.sha256 = '0'.repeat(64); });
    res = await evaluateStage(env, { ws, kind: 'render' });
    rr = byType(res, 'render-record-valid');
    assert.equal(rr.ok, false);
    assert.ok(rr.failures.some((f) => /template\.sha256 与启动模板快照不一致/.test(f.message)));
    await writeFile(renderFile, renderOriginal, 'utf8');
    // stale draft hash
    await rewriteJson(renderFile, (r) => { r.source.draftSha256 = '1'.repeat(64); });
    res = await evaluateStage(env, { ws, kind: 'render' });
    rr = byType(res, 'render-record-valid');
    assert.equal(rr.ok, false);
    assert.ok(rr.failures.some((f) => /source\.draftSha256 与 30_draft\/draft\.md 哈希不符/.test(f.message)));
    await writeFile(renderFile, renderOriginal, 'utf8');
    // missing render.json
    const { rm } = await import('node:fs/promises');
    await rm(renderFile);
    res = await evaluateStage(env, { ws, kind: 'render' });
    rr = byType(res, 'render-record-valid');
    assert.equal(rr.ok, false);
    assert.ok(codes(rr).includes('RENDER_RECORD_INVALID'));
    await writeFile(renderFile, renderOriginal, 'utf8');

    // internal marker leaked into the rendered candidate/sidecar => clean fails
    const marked = `${sidecarOriginal}\n残留内部标记 [[mw:claim/C001]] 与 claims.jsonl 字样。\n`;
    await writeFile(sidecarFile, marked, 'utf8');
    await writeFile(candidateFile, marked, 'utf8');
    res = await evaluateStage(env, { ws, kind: 'render' });
    let clean = byType(res, 'clean-deliverable');
    assert.equal(clean.ok, false);
    assert.ok(clean.failures.some((f) => f.code === 'CLEAN_VIOLATION' && f.rule === 'INTERNAL_MARKER'), JSON.stringify(clean.failures));
    assert.ok(clean.failures.some((f) => f.code === 'CLEAN_VIOLATION' && f.rule === 'CLAIMS_FILE'), JSON.stringify(clean.failures));
    const hitRules = clean.scope.hits.map((h) => h.rule);
    assert.ok(hitRules.includes('INTERNAL_MARKER'), JSON.stringify(hitRules));
    assert.ok(hitRules.includes('CLAIMS_FILE'), JSON.stringify(hitRules));
    // strong validator scans BOTH candidate and sidecar (neither can mask the other)
    assert.ok(clean.scope.hits.some((h) => String(h.where ?? '').startsWith('sidecar:')), JSON.stringify(clean.scope.hits));
    // clean evidence is truncated/hashed safely; scope remains structured
    assert.ok(clean.scope.examined > 0);
    await writeFile(sidecarFile, sidecarOriginal, 'utf8');
    await writeFile(candidateFile, candidateOriginal, 'utf8');
    res = await evaluateStage(env, { ws, kind: 'render' });
    assert.equal(byType(res, 'clean-deliverable').ok, true);

    // citationPolicy none: any [n] / reference section in the final text is a violation
    const noneReq = structuredClone(env.requirement);
    noneReq.deliverable.citationPolicy = 'none';
    await writeFile(sidecarFile, `${sidecarOriginal}\n结论见文献 [1]。\n`, 'utf8');
    res = await evaluateStage(env, { ws, kind: 'render', requirement: noneReq });
    let cp = byType(res, 'citation-policy');
    clean = byType(res, 'clean-deliverable');
    assert.equal(cp.ok, false);
    assert.ok(cp.failures.some((f) => f.code === 'CLEAN_VIOLATION' && f.rule === 'CITATION_INLINE'), JSON.stringify(cp.failures));
    assert.equal(clean.ok, false);
    assert.ok(clean.scope.hits.some((h) => h.rule === 'CITATION_INLINE'), JSON.stringify(clean.scope.hits));
    const fm = byType(res, 'final-map-valid');
    assert.equal(fm.ok, false, 'citationPolicy=none with [n] in text and empty map citations fails final-map-valid');
    // references policy: [n] without a final-map mapping is dangling
    await writeFile(sidecarFile, `${sidecarOriginal}\n结论见文献 [1]。\n`, 'utf8');
    res = await evaluateStage(env, { ws, kind: 'render' });
    cp = byType(res, 'citation-policy');
    assert.equal(cp.ok, false);
    assert.ok(cp.failures.some((f) => f.code === 'CLEAN_VIOLATION' && f.rule === 'CITATION_UNMAPPED'), JSON.stringify(cp.failures));
    await writeFile(sidecarFile, sidecarOriginal, 'utf8');
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('verification-complete: open major finding, revise verdict, uncovered key claim, vacuous scope and stale subject all fail; clean report passes', async () => {
  const ws = await makeWorkspace('mw-verify-gate-');
  try {
    const { runId } = await driveToFinalApproval(ws);
    const env = await renderEnv(ws, runId);
    const reportFile = path.join(env.runDir, '40_verify', 'verifications', 'VT-001.json');
    const candidateFile = path.join(env.runDir, '50_final', 'candidate', 'deliverable.md');
    const reportOriginal = await readFile(reportFile, 'utf8');
    const candidateOriginal = await readFile(candidateFile, 'utf8');
    const base = await evaluateStage(env, { ws, kind: 'verify' });
    let vc = byType(base, 'verification-complete');
    assert.equal(base.ok, true, JSON.stringify(base.failedChecks.map((c) => ({ type: c.type, failures: codes(c) }))));
    assert.equal(vc.ok, true);
    assert.equal(vc.scope.tasks, 1);
    assert.equal(vc.scope.done, 1);
    assert.equal(vc.scope.blocking, 0);
    assert.equal(vc.scope.major, 0);
    assert.deepEqual(vc.scope.domainsCovered, ['citations']);
    assert.equal(vc.scope.keyClaims, 1);
    assert.equal(vc.scope.keyClaimsConfirmed, 1);

    // (a) open major finding while verdict=pass
    await rewriteJson(reportFile, (r) => { r.findings = [{ id: 'F1', severity: 'major', domain: 'citations', where: 'C001', issue: '引用与来源不一致', status: 'open' }]; });
    let res = await evaluateStage(env, { ws, kind: 'verify' });
    vc = byType(res, 'verification-complete');
    assert.equal(vc.ok, false);
    assert.ok(codes(vc).includes('VERIFY_FINDING_REQUIRED'), JSON.stringify(codes(vc)));
    assert.ok(codes(vc).includes('VERIFY_OPEN_FINDING'));
    assert.equal(vc.scope.major, 1);
    await writeFile(reportFile, reportOriginal, 'utf8');

    // (b) verdict=revise
    await rewriteJson(reportFile, (r) => { r.verdict = 'revise'; });
    res = await evaluateStage(env, { ws, kind: 'verify' });
    vc = byType(res, 'verification-complete');
    assert.equal(vc.ok, false);
    assert.ok(codes(vc).includes('VERIFY_VERDICT_FAILED'));
    await writeFile(reportFile, reportOriginal, 'utf8');

    // (c) key claim uncovered (no verdict entry)
    await rewriteJson(reportFile, (r) => { r.keyClaims = []; });
    res = await evaluateStage(env, { ws, kind: 'verify' });
    vc = byType(res, 'verification-complete');
    assert.equal(vc.ok, false);
    assert.ok(codes(vc).includes('VERIFY_KEY_CLAIM_UNCOVERED'), JSON.stringify(codes(vc)));
    await writeFile(reportFile, reportOriginal, 'utf8');

    // (d) vacuous scope: checked counters 0 => VACUOUS_VERIFICATION; no scope => fail
    await rewriteJson(reportFile, (r) => { r.scope.checked = { citations: 0, rubric: 0 }; });
    res = await evaluateStage(env, { ws, kind: 'verify' });
    vc = byType(res, 'verification-complete');
    assert.equal(vc.ok, false);
    assert.ok(codes(vc).includes('VACUOUS_VERIFICATION'), JSON.stringify(codes(vc)));
    await rewriteJson(reportFile, (r) => { delete r.scope; });
    res = await evaluateStage(env, { ws, kind: 'verify' });
    vc = byType(res, 'verification-complete');
    assert.equal(vc.ok, false);
    assert.ok(codes(vc).includes('VACUOUS_VERIFICATION'));
    await writeFile(reportFile, reportOriginal, 'utf8');

    // (e) stale subject: candidate changed after verification => VERIFY_SUBJECT_STALE
    await writeFile(candidateFile, `${candidateOriginal}\n验证后被改动的候选字节。\n`, 'utf8');
    res = await evaluateStage(env, { ws, kind: 'verify' });
    vc = byType(res, 'verification-complete');
    assert.equal(vc.ok, false);
    assert.ok(codes(vc).includes('VERIFY_SUBJECT_STALE'), JSON.stringify(codes(vc)));
    assert.deepEqual(vc.scope.staleTaskIds, ['VT-001']);
    await writeFile(candidateFile, candidateOriginal, 'utf8');
    // restored baseline passes again
    res = await evaluateStage(env, { ws, kind: 'verify' });
    assert.equal(byType(res, 'verification-complete').ok, true);
  } finally {
    await cleanupWorkspace(ws);
  }
});
