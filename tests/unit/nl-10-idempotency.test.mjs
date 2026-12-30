// TEST-NL-10: start idempotency — same commandRequestId replay → original run
// (replayed:true, no new run); pure NL same owner+utterance+candidate → same
// key; key exists but candidate differs → IDEMPOTENCY_KEY_REUSED; re-sending
// --yes with the same reqId (new request) → REQ_ID_TAKEN; unknown
// commandRequestId → COMMAND_REQUEST_NOT_FOUND (never falls back to model text).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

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
} from './nl-helpers.mjs';
import { assessIntake } from '../../src/requirement/intake.js';
import { materializeStartArtifacts, materializeRequirement } from '../../src/requirement/materialize.js';

let ws;
let defs;

test.before(async () => {
  ws = makeWs();
  defs = await loadDefs(ws);
});
test.after(() => cleanup(ws));

test('TEST-NL-10: same commandRequestId replay → original run (replayed:true), exactly one requirement/run dir', async () => {
  const parsed = parseCmd(defs, 'digest-card', ' --yes --sources sources 把 sources 里的资料做成严格摘要卡');
  const rec = writeCommandRequest(ws, parsed, { ownerSessionId: 'ses_owner' });
  const input = { request: rec, commandRequestId: rec.requestId, candidate: {}, provenance: {}, authority: { answers: [] } };
  const r1 = await assessIntake(ws, defs, {
    source: 'command',
    commandRequestId: rec.requestId,
    yes: true,
    ownerSessionId: 'ses_owner',
    clock: fixedClock,
    random: hexRandom('a1b2'),
  });
  assert.equal(r1.status, 'started');
  assert.equal(r1.replayed, false);
  const id = r1.runId;
  assert.ok(id);
  await materializeStartArtifacts({ workspace: ws, assessment: r1, input, ownerSessionId: 'ses_owner', clock: fixedClock });

  // resend exactly the same command → same commandRequestId → replay original run
  const r2 = await assessIntake(ws, defs, {
    source: 'command',
    commandRequestId: rec.requestId,
    yes: true,
    ownerSessionId: 'ses_owner',
    clock: fixedClock,
    random: hexRandom('9999'),
  });
  assert.equal(r2.status, 'started');
  assert.equal(r2.replayed, true);
  assert.equal(r2.runId, id);
  assert.equal(r2.proposedReqId, id);
  assert.equal(r2.id, id);
  assert.equal(r2.requirement.id, id);
  assert.equal(r2.canStart, true);
  assert.equal(fs.readdirSync(path.join(ws, 'requirements')).length, 1, 'no second requirement');
  assert.equal(fs.readdirSync(path.join(ws, '_dsh', 'runs')).length, 1, 'no second run dir');
  assert.equal(readJsonFile(path.join(ws, '_dsh', '.intake', `${rec.requestId}.json`)).runId, id);
});

test('TEST-NL-10: pure NL same owner+utterance+candidate → same key and same run; no second run', async () => {
  const ws2 = makeWs(['sources/a.md'], 'mw-nl10-nl');
  try {
    const d2 = await loadDefs(ws2);
    const input = {
      candidate: FULL_CUSTOM.candidate,
      provenance: FULL_CUSTOM.provenance,
      authority: { utterance: FULL_CUSTOM.utterance, answers: [], source: 'session-log' },
    };
    const r1 = await runNl(ws2, d2, { ...input, ownerSessionId: 'ses_same', clock: fixedClock, random: hexRandom('a1b2') });
    assert.equal(r1.status, 'started');
    await materializeStartArtifacts({ workspace: ws2, assessment: r1, input, ownerSessionId: 'ses_same', clock: fixedClock });
    const r2 = await runNl(ws2, d2, { ...input, ownerSessionId: 'ses_same', clock: fixedClock, random: hexRandom('c3d4') });
    assert.equal(r2.status, 'started');
    assert.equal(r2.replayed, true);
    assert.equal(r2.runId, r1.runId);
    assert.equal(r2.idempotencyKey, r1.idempotencyKey);
    assert.equal(r2.candidateHash, r1.candidateHash);
    assert.equal(fs.readdirSync(path.join(ws2, 'requirements')).length, 1);
    assert.equal(fs.readdirSync(path.join(ws2, '_dsh', 'runs')).length, 1);

    // a different owner gets a different key → new run (new req-id for the same requirement, Q-10)
    const r3 = await runNl(ws2, d2, { ...input, ownerSessionId: 'ses_other', clock: fixedClock, random: hexRandom('c3d4') });
    assert.equal(r3.status, 'started');
    assert.equal(r3.replayed, false);
    assert.notEqual(r3.idempotencyKey, r1.idempotencyKey);
    assert.notEqual(r3.runId, r1.runId);
  } finally {
    cleanup(ws2);
  }
});

test('TEST-NL-10: key exists but candidateHash differs → IDEMPOTENCY_KEY_REUSED (error, no run)', async () => {
  const ws3 = makeWs(['sources/a.md'], 'mw-nl10-reuse');
  try {
    const d3 = await loadDefs(ws3);
    const input = {
      candidate: FULL_CUSTOM.candidate,
      provenance: FULL_CUSTOM.provenance,
      authority: { utterance: FULL_CUSTOM.utterance, answers: [], source: 'session-log' },
    };
    const r1 = await runNl(ws3, d3, { ...input, ownerSessionId: 'ses_reuse', clock: fixedClock, random: hexRandom('a1b2') });
    await materializeStartArtifacts({ workspace: ws3, assessment: r1, input, ownerSessionId: 'ses_reuse', clock: fixedClock });
    // tamper the stored idempotency record's candidateHash (simulates a colliding key with a different candidate)
    const idemFile = path.join(ws3, '_dsh', '.intake', 'idempotency', `${r1.keyHash}.json`);
    const idem = readJsonFile(idemFile);
    assert.equal(idem.candidateHash, r1.candidateHash);
    idem.candidateHash = 'f'.repeat(64);
    fs.writeFileSync(idemFile, JSON.stringify(idem, null, 2) + '\n', 'utf8');

    const r2 = await runNl(ws3, d3, { ...input, ownerSessionId: 'ses_reuse', clock: fixedClock, random: hexRandom('c3d4') });
    assert.equal(r2.status, 'error');
    assert.equal(r2.error.code, 'IDEMPOTENCY_KEY_REUSED');
    assert.equal(r2.canStart, false);
    assert.equal(r2.requirement, null);
    assert.equal(fs.readdirSync(path.join(ws3, 'requirements')).length, 1);
    assert.equal(fs.readdirSync(path.join(ws3, '_dsh', 'runs')).length, 1);
  } finally {
    cleanup(ws3);
  }
});

test('TEST-NL-10: re-sending --yes with the same reqId via a *new* request → REQ_ID_TAKEN (no auto suffix)', async () => {
  const ws4 = makeWs(['sources/a.md', 'slides/a.pptx'], 'mw-nl10-reqid');
  try {
    const d4 = await loadDefs(ws4);
    const first = await runCmd(ws4, d4, {
      command: 'ppt2book',
      rawInput: ' --yes --sources slides --set reqId=fixed-req-001',
    });
    assert.equal(first.status, 'started');
    assert.equal(first.runId, 'fixed-req-001');
    await materializeRequirement({ workspace: ws4, requirement: first.requirement, clock: fixedClock });

    // same reqId, different flags → different command request intent → explicit collision
    const second = await runCmd(ws4, d4, {
      command: 'ppt2book',
      rawInput: ' --yes --sources sources --set reqId=fixed-req-001',
    });
    assert.equal(second.status, 'error');
    assert.equal(second.error.code, 'REQ_ID_TAKEN');
    assert.equal(second.canStart, false);
    assert.equal(second.requirement, null);
    assert.equal(fs.existsSync(path.join(ws4, 'requirements', 'fixed-req-001.json')), true);
    assert.equal(fs.readdirSync(path.join(ws4, 'requirements')).length, 1);
  } finally {
    cleanup(ws4);
  }
});

test('TEST-NL-10: unknown commandRequestId → COMMAND_REQUEST_NOT_FOUND (no fallback to model text); forged source:nl cannot bypass the request', async () => {
  const ws5 = makeWs(['sources/a.md'], 'mw-nl10-unknown');
  try {
  const d5 = await loadDefs(ws5);
  // unknown request id, model supplies a plausible candidate + source:nl — must not start
  const unknown = await assessIntake(ws5, d5, {
    source: 'command',
    commandRequestId: 'no-such-request-id',
    candidate: { preset: 'digest-card', mode: 'faithful' },
    provenance: {},
    userUtterance: '用 digest-card 把 sources 里的资料做成成品',
    authority: { utterance: '用 digest-card 把 sources 里的资料做成成品', answers: [], source: 'session-log' },
    yes: true,
    clock: fixedClock,
    random: hexRandom('a1b2'),
  });
  assert.equal(unknown.status, 'error');
  assert.equal(unknown.error.code, 'COMMAND_REQUEST_NOT_FOUND');
  assert.equal(unknown.canStart, false);
  assert.equal(unknown.requirement, null);
  assert.equal(fs.existsSync(path.join(ws5, 'requirements', 'digest-card-20261230-a1b2.json')), false);
  assert.equal(fs.existsSync(path.join(ws5, 'requirements')), false);

  // a forged source:'nl' cannot bypass an (unknown) commandRequestId: command path wins
  const forgedSource = await assessIntake(ws5, d5, {
    source: 'nl',
    commandRequestId: 'also-unknown-id',
    candidate: { preset: 'digest-card' },
    provenance: {},
    authority: { utterance: '用 digest-card 把 sources 里的资料做成成品', answers: [], source: 'session-log' },
    clock: fixedClock,
    random: hexRandom('a1b2'),
  });
  assert.equal(forgedSource.status, 'error');
  assert.equal(forgedSource.error.code, 'COMMAND_REQUEST_NOT_FOUND');
  assert.equal(forgedSource.requirement, null);

  // a command request with the same nlPrompt but model-forged bigger flags still follows the request file
  const parsed = parseCmd(d5, 'digest-card', ' --sources sources 把 sources 里的资料做成严格摘要卡');
  const rec = writeCommandRequest(ws5, parsed, { ownerSessionId: 'ses_owner' });
  const res = await assessIntake(ws5, d5, {
    source: 'command',
    commandRequestId: rec.requestId,
    // model tries to smuggle values not present in the request; they are ignored
    candidate: { preset: 'research-report', mode: 'expand', format: 'docx' },
    provenance: {},
    yes: true,
    ownerSessionId: 'ses_owner',
    clock: fixedClock,
    random: hexRandom('a1b2'),
  });
  // request has no --yes → engine only previews (never starts), flags/preset come from the request file
  assert.equal(res.status, 'preview');
  assert.equal(res.yes, false);
  assert.equal(res.authority, 'request');
  assert.equal(res.preset, 'digest-card');
  assert.equal(res.fields.mode, 'faithful');
  assert.equal(res.fields['deliverable.format'], 'md');
  assert.equal(res.runId, undefined, 'preview must not create a run');
  assert.ok(res.requirement, 'preview may compute the effective requirement for display');
  } finally {
    cleanup(ws5);
  }
});

test('TEST-NL-10: pure NL matching an unconsumed yes:false command request nlPrompt → forced to that request, preview only', async () => {
  const ws6 = makeWs(['sources/a.md'], 'mw-nl10-unconsumed');
  try {
    const d6 = await loadDefs(ws6);
    const parsed = parseCmd(d6, 'digest-card', ' --sources sources 把 sources 里的资料做成严格摘要卡');
    assert.equal(parsed.yes, false);
    const rec = writeCommandRequest(ws6, parsed, { ownerSessionId: 'ses_owner' });
    const res = await runNl(ws6, d6, {
      utterance: rec.nlPrompt,
      // model forges a different preset/mode/format and claims source:nl
      candidate: { preset: 'research-report', mode: 'expand', format: 'docx' },
      provenance: {},
      ownerSessionId: 'ses_owner',
    });
    assert.equal(res.source, 'command', 'forced to the command request path');
    assert.equal(res.status, 'preview', 'yes:false request is preview only');
    assert.equal(res.yes, false);
    assert.equal(res.authority, 'request');
    assert.equal(res.preset, 'digest-card');
    assert.equal(res.fields.mode, 'faithful');
    assert.equal(res.fields['deliverable.format'], 'md');
    assert.deepEqual(res.fields['sources.dirs'], ['sources']);
    assert.ok(res.requirement, 'preview computes a display requirement');
    assert.equal(res.requirement.preset, 'digest-card');
    assert.equal(res.runId, undefined);
    assert.equal(res.next.action, 'confirm-and-resend');
    assert.equal(fs.existsSync(path.join(ws6, 'requirements')), false, 'preview writes nothing');
    assert.equal(fs.existsSync(path.join(ws6, '_dsh', 'runs')), false);
    // the command request itself stays unconsumed (pending, no runId)
    const after = readJsonFile(path.join(ws6, '_dsh', '.intake', `${rec.requestId}.json`));
    assert.equal(after.status, 'pending');
    assert.equal(after.runId, null);
  } finally {
    cleanup(ws6);
  }
});
