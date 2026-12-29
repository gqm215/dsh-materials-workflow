// TEST-NL-07: materialization & naming — auto reqId format/uniqueness,
// --set reqId specified/collision, requirements/<id>.json == snapshot, existing
// files never overwritten, request.json archives utterance/flags/evidence/answers,
// deterministic timestamps with a fixed clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

import {
  makeWs,
  cleanup,
  loadDefs,
  runCmd,
  runNl,
  parseCmd,
  writeCommandRequest,
  readJsonFile,
  fixedClock,
  hexRandom,
  FULL_CUSTOM,
  FIXED_ISO,
} from './nl-helpers.mjs';
import { assessIntake } from '../../src/requirement/intake.js';
import {
  materializeRequirement,
  materializeStartArtifacts,
  allocateStartReqId,
  buildCommandRequestRecord,
  commandFlagsForRequest,
  computeCommandRequestId,
  computeNlIdempotencyKey,
  canonicalJson,
  recordNlIdempotency,
  lookupNlIdempotency,
} from '../../src/requirement/materialize.js';
import { normalizeRequirement } from '../../src/schema/requirement.js';

let ws;
let defs;

test.before(async () => {
  ws = makeWs();
  defs = await loadDefs(ws);
});
test.after(() => cleanup(ws));

const sha = (t) => createHash('sha256').update(t, 'utf8').digest('hex');

test('TEST-NL-07: auto reqId format + deterministic materialization + snapshot byte-identical + replay', async () => {
  const input = {
    candidate: FULL_CUSTOM.candidate,
    provenance: FULL_CUSTOM.provenance,
    authority: { utterance: FULL_CUSTOM.utterance, answers: [], source: 'session-log' },
  };
  const r = await runNl(ws, defs, {
    ...input,
    ownerSessionId: 'ses_owner',
    clock: fixedClock,
    random: hexRandom('a1b2'),
  });
  assert.equal(r.status, 'started');
  assert.equal(r.proposedReqId, 'custom-template-20261230-a1b2');
  assert.equal(r.id, 'custom-template-20261230-a1b2');
  assert.match(r.idempotencyKey, /^[0-9a-f]{64}$/);
  assert.equal(r.keyHash, r.idempotencyKey);
  assert.match(r.candidateHash, /^[0-9a-f]{64}$/);

  const out = await materializeStartArtifacts({ workspace: ws, assessment: r, input, ownerSessionId: 'ses_owner', clock: fixedClock });
  const id = r.id;
  const reqFile = path.join(ws, 'requirements', `${id}.json`);
  const snapFile = path.join(ws, '_dsh', 'runs', id, '.workflow', 'requirement.json');
  const reqText = fs.readFileSync(reqFile, 'utf8');
  const snapText = fs.readFileSync(snapFile, 'utf8');
  assert.equal(reqText, snapText, 'requirements/<id>.json and run snapshot must be byte-identical');
  assert.equal(sha(reqText), out.sha256);
  assert.equal(out.bytes, Buffer.byteLength(reqText, 'utf8'));
  const req = JSON.parse(reqText);
  assert.equal(req.schemaVersion, 2);
  assert.equal(req.kind, 'materials-workflow/requirement');
  assert.equal(req.id, id);
  assert.equal(req.revision, 1);
  assert.equal(req.createdAt, FIXED_ISO);
  assert.equal(req.updatedAt, FIXED_ISO);
  assert.equal(req.mode, 'faithful');
  assert.equal(req.deliverable.format, 'md');
  assert.deepEqual(req.sources.dirs, ['sources']);
  assert.equal(req.deliverable.file, 'deliverable.md');
  assert.equal(req.provenance.mode.source, 'nl');
  assert.equal(req.provenance.mode.evidence.quote, '忠实理解');
  // re-validates strictly
  assert.doesNotThrow(() => normalizeRequirement(req));

  // start request archive: original utterance, candidate, provenance, answers, engine evidence
  const requestFile = path.join(ws, '_dsh', 'runs', id, '.workflow', 'request.json');
  const rec = readJsonFile(requestFile);
  assert.equal(rec.schemaVersion, 2);
  assert.equal(rec.kind, 'materials-workflow/start-request');
  assert.equal(rec.runId, id);
  assert.equal(rec.source, 'nl');
  assert.equal(rec.preset, 'custom-template');
  assert.equal(rec.workflow, 'general-refine');
  assert.equal(rec.authority.utterance, FULL_CUSTOM.utterance);
  assert.deepEqual(rec.candidate, FULL_CUSTOM.candidate);
  assert.deepEqual(rec.provenance, FULL_CUSTOM.provenance);
  assert.deepEqual(rec.answers, []);
  assert.equal(rec.fields.mode, 'faithful');
  assert.equal(rec.fieldSources.mode.source, 'nl');
  assert.equal(rec.idempotencyKey, r.idempotencyKey);
  assert.equal(rec.startedAt, FIXED_ISO);
  // idempotency index for pure NL
  const idemFile = path.join(ws, '_dsh', '.intake', 'idempotency', `${r.keyHash}.json`);
  const idem = readJsonFile(idemFile);
  assert.equal(idem.runId, id);
  assert.equal(idem.candidateHash, r.candidateHash);
  assert.equal(idem.key, r.idempotencyKey);

  // replay with the same owner + authoritative utterance + candidate → same run, no new run/requirement
  const r2 = await runNl(ws, defs, {
    ...input,
    ownerSessionId: 'ses_owner',
    clock: fixedClock,
    random: hexRandom('9999'),
  });
  assert.equal(r2.status, 'started');
  assert.equal(r2.replayed, true);
  assert.equal(r2.runId, id);
  assert.equal(r2.proposedReqId, id);
  assert.equal(r2.idempotencyKey, r.idempotencyKey);
  assert.equal(r2.candidateHash, r.candidateHash);
  assert.ok(r2.requirement);
  assert.equal(r2.requirement.id, id);
  assert.match(r2.requirementCard.markdown, /重放/);
  assert.equal(fs.readdirSync(path.join(ws, 'requirements')).length, 1, 'replay must not create a second requirement');
  assert.equal(fs.readdirSync(path.join(ws, '_dsh', 'runs')).length, 1, 'replay must not create a second run dir');
});

test('TEST-NL-07: explicit --set reqId (provenance flag, no auto suffix) and collision → REQ_ID_TAKEN', async () => {
  const ws2 = makeWs(['sources/a.md', 'slides/a.pptx'], 'mw-nl07-explicit');
  try {
    const d2 = await loadDefs(ws2);
    const r = await runCmd(ws2, d2, {
      command: 'ppt2book',
      rawInput: ' --yes --sources slides --set reqId=my-ppt-001',
    });
    assert.equal(r.status, 'started');
    assert.equal(r.id, 'my-ppt-001');
    assert.equal(r.runId, 'my-ppt-001');
    assert.deepEqual(r.provenance.id, { source: 'flag', detail: '--set reqId' });

    await materializeRequirement({ workspace: ws2, requirement: r.requirement, clock: fixedClock });
    assert.equal(fs.existsSync(path.join(ws2, 'requirements', 'my-ppt-001.json')), true);
    assert.equal(fs.existsSync(path.join(ws2, '_dsh', 'runs', 'my-ppt-001', '.workflow', 'requirement.json')), true);

    // a new command (different flags → different request intent) with the same explicit reqId collides
    const collided = await runCmd(ws2, d2, {
      command: 'ppt2book',
      rawInput: ' --yes --sources sources --set reqId=my-ppt-001',
    });
    assert.equal(collided.status, 'error');
    assert.equal(collided.error.code, 'REQ_ID_TAKEN');
    assert.equal(collided.canStart, false);
    assert.equal(collided.requirement, null);
    assert.equal(collided.proposedReqId, undefined);
    assert.equal(fs.readdirSync(path.join(ws2, 'requirements')).length, 1);
  } finally {
    cleanup(ws2);
  }
});

test('TEST-NL-07: existing requirement files are never overwritten', async () => {
  const ws3 = makeWs();
  try {
    const d3 = await loadDefs(ws3);
    const r = await runNl(ws3, d3, {
      utterance: FULL_CUSTOM.utterance,
      candidate: FULL_CUSTOM.candidate,
      provenance: FULL_CUSTOM.provenance,
      ownerSessionId: 'ses_owner',
      clock: fixedClock,
      random: hexRandom('a1b2'),
    });
    assert.equal(r.status, 'started');
    const dir = path.join(ws3, 'requirements');
    fs.mkdirSync(dir, { recursive: true });
    const marker = '{"marker":true,"id":"custom-template-20261230-a1b2"}\n';
    fs.writeFileSync(path.join(dir, `${r.id}.json`), marker, 'utf8');
    await assert.rejects(
      () => materializeStartArtifacts({ workspace: ws3, assessment: r, input: {}, ownerSessionId: 'ses_owner', clock: fixedClock }),
      (e) => e.code === 'REQ_ID_TAKEN',
    );
    assert.equal(fs.readFileSync(path.join(dir, `${r.id}.json`), 'utf8'), marker, 'existing requirement must stay untouched');
    assert.equal(fs.existsSync(path.join(ws3, '_dsh', 'runs', r.id)), false, 'no snapshot/run created when the requirement exists');

    // explicit reqId colliding with an existing requirements/ file → REQ_ID_TAKEN before any allocation
    const explicit = await runNl(ws3, d3, {
      utterance: '用 digest-card 把 sources 里的资料做成成品',
      candidate: { preset: 'digest-card' },
      provenance: {},
      reqId: 'custom-template-20261230-a1b2',
      ownerSessionId: 'ses_explicit',
    });
    assert.equal(explicit.status, 'error');
    assert.equal(explicit.error.code, 'REQ_ID_TAKEN');
  } finally {
    cleanup(ws3);
  }
});

test('TEST-NL-07: automatic reqId allocation retries on collision (≤16) and always matches the spec format', async () => {
  const ws4 = makeWs();
  try {
    fs.mkdirSync(path.join(ws4, 'requirements'), { recursive: true });
    fs.writeFileSync(path.join(ws4, 'requirements', 'custom-template-20261230-a1b2.json'), '{"taken":true}\n', 'utf8');
    const res = await allocateStartReqId({
      workspace: ws4,
      presetId: 'custom-template',
      clock: fixedClock,
      random: hexRandom('a1b2c3d4'),
    });
    assert.equal(res.explicit, false);
    assert.equal(res.reqId, 'custom-template-20261230-c3d4');
    assert.match(res.reqId, /^[a-z0-9][a-z0-9-]{2,47}$/);
    await assert.rejects(
      () => allocateStartReqId({ workspace: ws4, presetId: 'custom-template', explicitId: 'custom-template-20261230-a1b2' }),
      (e) => e.code === 'REQ_ID_TAKEN',
    );
  } finally {
    cleanup(ws4);
  }
});

test('TEST-NL-07: command path — request file archives nlPrompt/flags, request.json mirrors evidence, replay returns original run', async () => {
  const ws5 = makeWs();
  try {
    const d5 = await loadDefs(ws5);
    const parsed = parseCmd(d5, 'digest-card', ' --yes --sources sources 把 sources 里的资料做成严格摘要卡');
    assert.equal(parsed.yes, true);
    const rec = writeCommandRequest(ws5, parsed, { ownerSessionId: 'ses_owner' });
    assert.equal(rec.nlPrompt, '把 sources 里的资料做成严格摘要卡');
    const r = await assessIntake(ws5, d5, {
      source: 'command',
      commandRequestId: rec.requestId,
      yes: true,
      ownerSessionId: 'ses_owner',
      clock: fixedClock,
      random: hexRandom('a1b2'),
    });
    assert.equal(r.status, 'started');
    assert.equal(r.authority, 'request');
    assert.equal(r.commandRequestId, rec.requestId);
    assert.equal(r.idempotencyKey, rec.requestId);
    assert.equal(r.preset, 'digest-card');
    assert.equal(r.id, 'digest-card-20261230-a1b2');

    const out = await materializeStartArtifacts({
      workspace: ws5,
      assessment: r,
      input: {
        candidate: {},
        provenance: {},
        authority: { answers: [] },
        request: rec,
        commandRequestId: rec.requestId,
      },
      ownerSessionId: 'ses_owner',
      clock: fixedClock,
    });
    const reqFile = out.commandRequestFile;
    assert.ok(reqFile && fs.existsSync(reqFile));
    const updated = readJsonFile(reqFile);
    assert.equal(updated.status, 'started');
    assert.equal(updated.runId, r.id);
    assert.equal(updated.startedAt, FIXED_ISO);
    assert.equal(updated.nlPrompt, rec.nlPrompt);
    assert.equal(updated.requestId, rec.requestId);
    assert.equal(updated.flags.yes, true);
    assert.deepEqual(updated.flags.sources, ['sources']);

    const requestJson = readJsonFile(path.join(ws5, '_dsh', 'runs', r.id, '.workflow', 'request.json'));
    assert.equal(requestJson.commandRequestId, rec.requestId);
    assert.equal(requestJson.commandRequest.requestId, rec.requestId);
    assert.equal(requestJson.authority.utterance, rec.nlPrompt);
    assert.equal(requestJson.source, 'command');
    assert.equal(requestJson.fields.mode, 'faithful');
    assert.equal(requestJson.yes, true);

    // resend the same command → same requestId → replay the original run (no second run)
    const r2 = await assessIntake(ws5, d5, {
      source: 'command',
      commandRequestId: rec.requestId,
      yes: true,
      ownerSessionId: 'ses_owner',
      clock: fixedClock,
      random: hexRandom('9999'),
    });
    assert.equal(r2.status, 'started');
    assert.equal(r2.replayed, true);
    assert.equal(r2.runId, r.id);
    assert.equal(r2.commandRequestId, rec.requestId);
    assert.equal(r2.requirement.id, r.id);
    assert.equal(fs.readdirSync(path.join(ws5, 'requirements')).length, 1);
    assert.equal(fs.readdirSync(path.join(ws5, '_dsh', 'runs')).length, 1);
  } finally {
    cleanup(ws5);
  }
});

test('TEST-NL-07: requestId = sha256(owner|command|canonical(flags)|nlPrompt) first 32 hex; stable and sensitive to inputs', () => {
  const owner = 'ses_owner';
  const parsed = parseCmd(defs, 'digest-card', ' --sources sources 把 sources 里的资料做成严格摘要卡');
  const flags = commandFlagsForRequest(parsed);
  const expected = sha(`${owner}|${parsed.command}|${canonicalJson(flags)}|${parsed.nl ?? ''}`).slice(0, 32);
  const rec = buildCommandRequestRecord(parsed, { ownerSessionId: owner, commandId: 'cmd-1', workspace: ws, clock: fixedClock });
  assert.equal(rec.requestId, expected);
  assert.equal(rec.idempotencyKey, expected);
  assert.equal(rec.commandRequestId, expected);
  assert.equal(rec.kind, 'materials-workflow/command-request');
  assert.equal(rec.schemaVersion, 2);
  assert.equal(rec.command, 'digest-card');
  assert.equal(rec.preset, 'digest-card');
  assert.equal(rec.workflow, 'general-refine');
  assert.equal(rec.commandId, 'cmd-1');
  assert.equal(rec.nlPrompt, parsed.nl);
  assert.equal(rec.nlOffset, parsed.nlOffset);
  assert.equal(rec.status, 'pending');
  assert.equal(rec.runId, null);
  assert.deepEqual(rec.flags, flags);
  assert.equal(rec.receivedAt, FIXED_ISO);

  // stable for the same invocation
  const recAgain = buildCommandRequestRecord(parsed, { ownerSessionId: owner, commandId: 'cmd-2', workspace: ws, clock: fixedClock });
  assert.equal(recAgain.requestId, rec.requestId, 'commandId is audit-only, not part of the key');
  // different owner
  assert.notEqual(buildCommandRequestRecord(parsed, { ownerSessionId: 'ses_other', clock: fixedClock }).requestId, rec.requestId);
  // different flags (--yes, --format)
  const withYes = parseCmd(defs, 'digest-card', ' --yes --sources sources 把 sources 里的资料做成严格摘要卡');
  assert.notEqual(buildCommandRequestRecord(withYes, { ownerSessionId: owner, clock: fixedClock }).requestId, rec.requestId);
  const withFormat = parseCmd(defs, 'digest-card', ' --sources sources --format md 把 sources 里的资料做成严格摘要卡');
  assert.notEqual(buildCommandRequestRecord(withFormat, { ownerSessionId: owner, clock: fixedClock }).requestId, rec.requestId);
  // different nlPrompt
  const otherNl = parseCmd(defs, 'digest-card', ' --sources sources 换一段话');
  assert.notEqual(buildCommandRequestRecord(otherNl, { ownerSessionId: owner, clock: fixedClock }).requestId, rec.requestId);
  // explicit override (--request-id for tests/ops)
  assert.equal(buildCommandRequestRecord(parsed, { ownerSessionId: owner, requestId: 'fixed-request-001', clock: fixedClock }).requestId, 'fixed-request-001');
  assert.equal(computeCommandRequestId({ ownerSessionId: owner, command: parsed.command, flags, nlPrompt: parsed.nl }), expected);
});

test('TEST-NL-07: pure-NL idempotency key — deterministic; same key + different candidateHash → IDEMPOTENCY_KEY_REUSED', async () => {
  const base = {
    ownerSessionId: 'ses_a',
    authoritativeUtterance: '用 digest-card 把 sources 里的资料做成成品',
    candidate: { preset: 'digest-card' },
    answers: [],
    answersAuthority: [],
    preset: 'digest-card',
    workflow: 'general-refine',
  };
  const k1 = computeNlIdempotencyKey(base);
  const k2 = computeNlIdempotencyKey({ ...base });
  assert.deepEqual(k1, k2);
  assert.match(k1.key, /^[0-9a-f]{64}$/);
  assert.equal(k1.candidateHash, k2.candidateHash);
  assert.notEqual(computeNlIdempotencyKey({ ...base, ownerSessionId: 'ses_b' }).key, k1.key);
  assert.notEqual(computeNlIdempotencyKey({ ...base, authoritativeUtterance: '别的话' }).key, k1.key);
  assert.notEqual(computeNlIdempotencyKey({ ...base, candidate: { preset: 'ppt2book' } }).key, k1.key);
  assert.notEqual(computeNlIdempotencyKey({ ...base, candidate: { preset: 'ppt2book' } }).candidateHash, k1.candidateHash);
  assert.notEqual(computeNlIdempotencyKey({ ...base, preset: 'ppt2book' }).key, k1.key);
  // model-declared userUtterance is not an input; adding it changes nothing
  const withModelClaim = computeNlIdempotencyKey({ ...base, userUtterance: '模型伪造' });
  assert.deepEqual(withModelClaim, k1);

  const ws6 = makeWs();
  try {
    const kh = 'a'.repeat(64);
    const ch = 'b'.repeat(64);
    const rec = await recordNlIdempotency({ workspace: ws6, key: k1.key, keyHash: kh, candidateHash: ch, runId: 'run-abc-01', clock: fixedClock });
    assert.equal(rec.replayed, false);
    assert.equal(fs.existsSync(rec.file), true);
    const found = await lookupNlIdempotency({ workspace: ws6, keyHash: kh, candidateHash: ch });
    assert.equal(found.found, true);
    assert.equal(found.replayed, true);
    assert.equal(found.runId, 'run-abc-01');
    await assert.rejects(
      () => lookupNlIdempotency({ workspace: ws6, keyHash: kh, candidateHash: 'c'.repeat(64) }),
      (e) => e.code === 'IDEMPOTENCY_KEY_REUSED',
    );
    await assert.rejects(
      () => recordNlIdempotency({ workspace: ws6, key: k1.key, keyHash: kh, candidateHash: 'c'.repeat(64), runId: 'run-abc-02', clock: fixedClock }),
      (e) => e.code === 'IDEMPOTENCY_KEY_REUSED',
    );
    const missing = await lookupNlIdempotency({ workspace: ws6, keyHash: 'd'.repeat(64), candidateHash: ch });
    assert.equal(missing.found, false);
  } finally {
    cleanup(ws6);
  }
});
