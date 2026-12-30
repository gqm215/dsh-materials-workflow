// TEST-CMD-07: invalid / incomplete starts are rejected — command path → error,
// NL path → needs_input; no run / requirements / deliverables are created.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { makeWs, cleanup, loadDefs, runCmd, runNl, pendingFor, pendingFieldSet, FULL_CUSTOM } from './nl-helpers.mjs';

let wsMissing;
let defsMissing;
let wsOk;
let defsOk;

test.before(async () => {
  wsMissing = makeWs([], 'mw-cmd07-missing');
  defsMissing = await loadDefs(wsMissing);
  wsOk = makeWs();
  defsOk = await loadDefs(wsOk);
});
test.after(() => {
  cleanup(wsMissing);
  cleanup(wsOk);
});

function assertNoWorkspaceWrites(ws) {
  assert.equal(fs.existsSync(path.join(ws, 'requirements')), false, 'requirements/ must not be created');
  assert.equal(fs.existsSync(path.join(ws, 'deliverables')), false, 'deliverables/ must not be created');
  assert.equal(fs.existsSync(path.join(ws, 'evidence')), false, 'evidence/ must not be created');
  assert.equal(fs.existsSync(path.join(ws, '_dsh', 'runs')), false, '_dsh/runs must not be created');
}

test('TEST-CMD-07: command path — missing source dir is an error, no run', async () => {
  const res = await runCmd(wsMissing, defsMissing, {
    command: 'general-refine',
    rawInput: ' --yes --mode faithful --ops understand,organize,digest --format md --structure 要点一 --accept 覆盖要点',
  });
  assert.equal(res.status, 'error');
  assert.equal(res.canStart, false);
  assert.equal(res.requirement, null);
  assert.equal(res.error.code, 'INVALID_FLAG_VALUE');
  assert.equal(pendingFor(res, 'sources.dirs').reason, 'invalid-value');
  assert.equal(pendingFor(res, 'sources.dirs').details, undefined);
  assert.match(pendingFor(res, 'sources.dirs').question, /来源目录/);
  assert.ok(res.error.details.invalid.includes('sources.dirs'));
  assertNoWorkspaceWrites(wsMissing);
});

test('TEST-CMD-07: command path — missing critical fields (pure flags) are errors, no run', async () => {
  const res = await runCmd(wsMissing, defsMissing, {
    command: 'general-refine',
    rawInput: ' --yes --format md --sources nosuchdir',
  });
  assert.equal(res.status, 'error');
  assert.equal(res.requirement, null);
  assert.equal(res.error.code, 'INVALID_FLAG_VALUE');
  const fields = pendingFieldSet(res);
  for (const f of ['mode', 'operations', 'deliverable.structure', 'acceptance', 'sources.dirs']) {
    assert.ok(fields.has(f), `missing pending for ${f}`);
  }
  assert.equal(pendingFor(res, 'mode').reason, 'missing');
  assert.ok(Array.isArray(pendingFor(res, 'mode').options));
  assert.equal(res.error.details.missing.includes('mode'), true);
  assert.equal(res.canStart, false);
  assertNoWorkspaceWrites(wsMissing);

  // unknown enum in flags is rejected at parse time (no run either)
  await assert.rejects(
    () => runCmd(wsOk, defsOk, { command: 'digest-card', rawInput: ' --yes --mode loose --sources sources' }),
    (e) => e.code === 'INVALID_FLAG_VALUE',
  );
  assertNoWorkspaceWrites(wsOk);
});

test('TEST-CMD-07: NL path — missing source dir / unknown enum / illegal ops → needs_input, no run', async () => {
  // 1) sources directory absent → invalid-value pending, needs_input
  const r1 = await runNl(wsMissing, defsMissing, {
    utterance: FULL_CUSTOM.utterance,
    candidate: FULL_CUSTOM.candidate,
    provenance: FULL_CUSTOM.provenance,
  });
  assert.equal(r1.status, 'needs_input');
  assert.equal(r1.canStart, false);
  assert.equal(r1.requirement, null);
  assert.equal(pendingFor(r1, 'sources.dirs').reason, 'invalid-value');
  assert.equal(r1.error, undefined);
  assertNoWorkspaceWrites(wsMissing);

  // 2) unknown mode enum in candidate → unknown-enum pending
  const r2 = await runNl(wsOk, defsOk, {
    utterance: '用 digest-card 把 sources 里的资料做成成品',
    candidate: { preset: 'digest-card', mode: 'loose' },
    provenance: { mode: { source: 'nl', evidence: { quote: '成品' } } },
  });
  assert.equal(r2.status, 'needs_input');
  assert.equal(pendingFor(r2, 'mode').reason, 'unknown-enum');
  assert.ok(pendingFor(r2, 'mode').options.includes('faithful'));
  assert.equal(r2.fields.mode, undefined);
  assertNoWorkspaceWrites(wsOk);

  // 3) faithful + expand operator → invalid combination pending
  const A3 = '用 custom-template 把 sources 里的资料忠实理解并拓展成 md。';
  const r3 = await runNl(wsOk, defsOk, {
    utterance: A3,
    candidate: {
      preset: 'custom-template',
      mode: 'faithful',
      operations: ['understand', 'expand'],
      format: 'md',
      structure: ['第一部分'],
      acceptance: ['覆盖核心结论'],
    },
    provenance: {
      mode: { source: 'nl', evidence: { quote: '忠实' } },
      operations: { source: 'nl', evidence: { quote: '理解并拓展' } },
      format: { source: 'nl', evidence: { quote: 'md' } },
    },
  });
  assert.equal(r3.status, 'needs_input');
  assert.equal(pendingFor(r3, 'operations').reason, 'invalid-value');
  assert.equal(r3.fields.operations, undefined);
  assertNoWorkspaceWrites(wsOk);
});
