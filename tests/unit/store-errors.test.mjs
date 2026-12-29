/**
 * Storage-core errors / time / constants tests.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APPENDIX_A_ERROR_CODES,
  ERROR_CODES,
  ERROR_MESSAGES,
  EXTRA_ERROR_CODES,
  MaterialsError,
  createError,
  directoryConflict,
  errorPayload,
  errorToToolResult,
  formatErrorText,
  idempotencyKeyReused,
  invalidArgument,
  invalidJson,
  invalidPath,
  isMaterialsError,
  journalCorrupt,
  journalExists,
  lockLost,
  lockTimeout,
  reqIdTaken,
  staleState,
  stageMismatch,
} from '../../src/errors.js';
import {
  fixedClock,
  isIsoUtc,
  nowIso,
  nowMs,
  parseIso,
  resolveDate,
  sleep,
  tickingClock,
  toIso,
  utcDayStamp,
} from '../../src/time.js';
import {
  BUILTIN_PRESET_IDS,
  BUILTIN_RUBRIC_IDS,
  BUILTIN_WORKFLOW_IDS,
  DEFAULT_BUDGET,
  DSH_BUILTIN_COMMANDS,
  LOCK_GRACE_MS,
  LOCK_GRACE_POLL_MS,
  LOCK_TIMEOUT_MS,
  REQ_ID_PATTERN,
  RESERVED_COMMANDS,
  RESERVED_COMMAND_NAMES,
  SCHEMA_VERSION,
} from '../../src/constants.js';

test('TEST-STORE-05 MaterialsError 载荷 {code,message,hint,details,retryable} 与中文默认消息', () => {
  const err = new MaterialsError('STALE_STATE', {
    details: { expectedRevision: 1, actualRevision: 2, currentStage: 'draft' },
  });
  assert.ok(err instanceof Error);
  assert.ok(isMaterialsError(err));
  assert.equal(err.name, 'MaterialsError');
  assert.equal(err.code, 'STALE_STATE');
  assert.match(err.message, /状态已变化/);
  assert.equal(err.retryable, true);
  assert.equal(typeof err.hint, 'string');
  assert.deepEqual(err.details, { expectedRevision: 1, actualRevision: 2, currentStage: 'draft' });
  assert.deepEqual(err.toJSON(), {
    code: 'STALE_STATE',
    message: err.message,
    retryable: true,
    hint: err.hint,
    details: err.details,
  });
  assert.deepEqual(errorPayload(err), err.toJSON());
  assert.equal(Object.prototype.toString.call(err.toJSON()), '[object Object]');

  // custom message via string arg and options arg; non-retryable override
  const custom = new MaterialsError('LOCK_LOST', '自定义消息', { hint: '自定义提示', retryable: true, details: { lockPath: 'x' } });
  assert.equal(custom.message, '自定义消息');
  assert.equal(custom.hint, '自定义提示');
  assert.equal(custom.retryable, true);
  assert.equal(custom.details.lockPath, 'x');
  const viaOpts = new MaterialsError('REQ_ID_TAKEN', { message: '占用', hint: '换一个', details: { reqId: 'x' } });
  assert.equal(viaOpts.message, '占用');

  // createError is the same constructor wrapper
  const made = createError('INVALID_ARGUMENT', 'bad', { details: { a: 1 } });
  assert.ok(made instanceof MaterialsError);
  assert.equal(made.code, 'INVALID_ARGUMENT');
  assert.equal(made.retryable, false);

  // unknown code still yields a usable Chinese-ish fallback message
  const unknown = new MaterialsError('TOTALLY_UNKNOWN_CODE');
  assert.match(unknown.message, /TOTALLY_UNKNOWN_CODE/);
  assert.equal(unknown.retryable, false);
});

test('TEST-STORE-05 retryable 口径：仅 STALE_STATE/ARTIFACT_CHANGED_DURING_SUBMIT/EXTERNAL_INPUT_CHANGED/LOCK_TIMEOUT', () => {
  const retryable = APPENDIX_A_ERROR_CODES.filter((code) => new MaterialsError(code).retryable);
  assert.deepEqual(retryable.sort(), [
    'ARTIFACT_CHANGED_DURING_SUBMIT',
    'EXTERNAL_INPUT_CHANGED',
    'LOCK_TIMEOUT',
    'STALE_STATE',
  ].sort());
  assert.equal(new MaterialsError('LOCK_LOST').retryable, false);
  assert.equal(new MaterialsError('REQ_ID_TAKEN').retryable, false);
  assert.equal(new MaterialsError('JOURNAL_CORRUPT').retryable, false);
});

test('TEST-STORE-05 错误码常量覆盖附录 A 全部错误码，并含存储层增补码；工厂产出正确 code/details/hint', () => {
  assert.equal(APPENDIX_A_ERROR_CODES.length > 90, true);
  assert.equal(new Set(APPENDIX_A_ERROR_CODES).size, APPENDIX_A_ERROR_CODES.length, 'no duplicate appendix codes');
  for (const code of APPENDIX_A_ERROR_CODES) {
    assert.equal(ERROR_CODES[code], code, `ERROR_CODES.${code}`);
    assert.equal(typeof ERROR_MESSAGES[code], 'string', `Chinese default message for ${code}`);
    assert.ok(ERROR_MESSAGES[code].length > 0);
  }
  for (const code of EXTRA_ERROR_CODES) {
    assert.equal(ERROR_CODES[code], code);
    assert.equal(typeof ERROR_MESSAGES[code], 'string');
  }
  assert.equal(ERROR_CODES.LOCK_TIMEOUT, 'LOCK_TIMEOUT');
  assert.equal(ERROR_CODES.STAGE_MISMATCH, 'STAGE_MISMATCH');
  assert.equal(ERROR_CODES.DIRECTORY_CONFLICT, 'DIRECTORY_CONFLICT');
  assert.equal(ERROR_CODES.JOURNAL_CORRUPT, 'JOURNAL_CORRUPT');
  for (const code of ['LOCK_TIMEOUT', 'LOCK_LOST', 'STALE_STATE', 'REQ_ID_TAKEN', 'IDEMPOTENCY_KEY_REUSED', 'RUN_UNREADABLE', 'DIRECTORY_CONFLICT']) {
    assert.ok(APPENDIX_A_ERROR_CODES.includes(code), `${code} in appendix A`);
  }

  const lt = lockTimeout({ lockPath: 'C:\\ws\\_dsh\\runs\\r\\.workflow\\lock', owner: { token: 't', pid: 123 }, hbAgeMs: 4321, waitedMs: 30000 });
  assert.equal(lt.code, 'LOCK_TIMEOUT');
  assert.equal(lt.retryable, true);
  assert.equal(lt.details.lockPath, 'C:\\ws\\_dsh\\runs\\r\\.workflow\\lock');
  assert.equal(lt.details.owner.token, 't');
  assert.equal(lt.details.hbAgeMs, 4321);
  assert.equal(lt.details.waitedMs, 30000);
  assert.match(lt.hint, /手工删除/);
  assert.match(lt.hint, /TTL/);
  assert.match(lt.message, /超时/);

  const ll = lockLost({ lockPath: 'L', expectedToken: 'a', actualOwner: null, reason: 'lock-missing' });
  assert.equal(ll.code, 'LOCK_LOST');
  assert.equal(ll.retryable, false);
  assert.equal(ll.details.reason, 'lock-missing');

  const stale = staleState({ expectedRevision: 3, actualRevision: 4, currentStage: 'draft', currentRevision: 4 });
  assert.equal(stale.code, 'STALE_STATE');
  assert.deepEqual(stale.details, { expectedRevision: 3, actualRevision: 4, currentStage: 'draft', currentRevision: 4 });
  assert.match(stale.hint, /materials_status/);

  const mismatch = stageMismatch({ expectedStage: 'draft', actualStage: 'render' });
  assert.equal(mismatch.code, 'STAGE_MISMATCH');

  const taken = reqIdTaken('demo-20261230-a1b2');
  assert.equal(taken.code, 'REQ_ID_TAKEN');
  assert.match(taken.hint, /materials_resume/);
  assert.equal(taken.details.reqId, 'demo-20261230-a1b2');

  const reused = idempotencyKeyReused('req-1', { kind: 'submit' });
  assert.equal(reused.code, 'IDEMPOTENCY_KEY_REUSED');
  assert.equal(reused.details.requestId, 'req-1');

  assert.equal(directoryConflict({ dirs: ['work', 'deliverables'] }).code, 'DIRECTORY_CONFLICT');
  assert.equal(invalidArgument('bad').code, 'INVALID_ARGUMENT');
  assert.equal(invalidPath('../x', '/base', 'traversal').code, 'INVALID_PATH');
  assert.equal(invalidJson('/x.json', new SyntaxError('x')).code, 'INVALID_JSON');
  assert.equal(journalCorrupt('/x.json', 'bad').code, 'JOURNAL_CORRUPT');
  assert.equal(journalExists('/x.json').code, 'JOURNAL_EXISTS');
  assert.equal(journalExists('/x.json').details.path, '/x.json');
});

test('TEST-STORE-05 工具结果格式 {ok:false, code, message, hint, text} 与文本格式', () => {
  const tool = errorToToolResult(staleState({ expectedRevision: 1, actualRevision: 2 }));
  assert.equal(tool.ok, false);
  assert.equal(tool.code, 'STALE_STATE');
  assert.equal(typeof tool.message, 'string');
  assert.equal(typeof tool.hint, 'string');
  assert.match(tool.text, /^\[STALE_STATE\] /);
  assert.match(tool.text, /重新调用 materials_status/);
  assert.equal(formatErrorText(staleState()), tool.text);

  const plain = errorToToolResult(new Error('boom'));
  assert.equal(plain.ok, false);
  assert.equal(plain.code, 'INVALID_ARGUMENT');
  assert.equal(plain.message, 'boom');
  assert.equal(plain.hint, undefined);
  assert.equal(isMaterialsError(new Error('x')), false);
});

test('TEST-STORE-05 time：UTC ISO-8601 时间戳、YYYYMMDD、可注入时钟', async () => {
  const iso = '2026-12-30T01:41:02.123Z';
  const clock = fixedClock(iso);
  assert.equal(nowIso(clock), iso);
  assert.equal(nowMs(clock), Date.parse(iso));
  assert.equal(utcDayStamp(clock), '20261230');
  assert.equal(isIsoUtc(iso), true);
  assert.equal(isIsoUtc('2026-12-30T01:41:02Z'), false, 'must include milliseconds');
  assert.equal(isIsoUtc('2026-12-30T09:41:02.123+08:00'), false, 'must be UTC Z');
  assert.equal(isIsoUtc('not-a-date'), false);
  assert.equal(isIsoUtc(undefined), false);
  assert.equal(parseIso(iso), Date.parse(iso));
  assert.equal(Number.isNaN(parseIso('nope')), true);
  assert.equal(toIso(Date.parse(iso)), iso);
  assert.equal(toIso(new Date(iso)), iso);
  assert.throws(() => toIso('nope'), TypeError);

  // resolveDate accepts Date, epoch ms, ISO string and functions
  assert.equal(resolveDate(iso).toISOString(), iso);
  assert.equal(resolveDate(Date.parse(iso)).toISOString(), iso);
  assert.equal(resolveDate(() => iso).toISOString(), iso);
  assert.throws(() => resolveDate(() => 'garbage'), TypeError);

  // fixedClock stays fixed; tickingClock advances stepMs per call.
  assert.equal(nowIso(clock), iso);
  const tick = tickingClock('2026-12-30T00:00:00.000Z', 1000);
  assert.equal(nowIso(tick), '2026-12-30T00:00:00.000Z');
  assert.equal(nowIso(tick), '2026-12-30T00:00:01.000Z');
  assert.equal(nowIso(tick), '2026-12-30T00:00:02.000Z');

  // sleep resolves and honours ~ms
  const started = Date.now();
  await sleep(15);
  assert.ok(Date.now() - started >= 10);
  await sleep(0);
});

test('TEST-STORE-05 constants：保留命令名、内置 id、预算与锁默认值', () => {
  assert.equal(SCHEMA_VERSION, 2);
  assert.equal(REQ_ID_PATTERN.source, '^[a-z0-9][a-z0-9-]{2,47}$');
  assert.equal(Object.isFrozen(RESERVED_COMMANDS), true);
  for (const name of ['materials', 'general-refine', 'digest-card', 'research-report', 'expand-brief', 'faithful-reconstruct', 'ppt2book', 'review-guide', 'review-handbook', 'open-book']) {
    assert.ok(RESERVED_COMMANDS.includes(name), `reserved command ${name}`);
    assert.ok(RESERVED_COMMAND_NAMES.includes(name));
  }
  for (const name of ['goal', 'compact', 'feedback', 'plan', 'timeline', 'loop', 'help', 'clear', 'resume', 'new', 'model']) {
    assert.ok(DSH_BUILTIN_COMMANDS.includes(name));
    assert.ok(RESERVED_COMMAND_NAMES.includes(name));
  }
  assert.deepEqual(BUILTIN_WORKFLOW_IDS, ['general-refine', 'faithful-reconstruct', 'review-guide']);
  assert.deepEqual(BUILTIN_PRESET_IDS, ['digest-card', 'research-report', 'expand-brief', 'custom-template', 'ppt2book', 'review-handbook', 'open-book']);
  assert.deepEqual(BUILTIN_RUBRIC_IDS, [
    'base-v1',
    'rubric-standard-v1',
    'rubric-digest-v1',
    'rubric-research-v1',
    'rubric-expand-v1',
    'rubric-textbook-v1',
    'rubric-review-v1',
    'rubric-openbook-v1',
  ]);
  assert.deepEqual(DEFAULT_BUDGET, { maxWallMs: 7_200_000, maxSubagents: 6, longRunning: false });
  assert.equal(LOCK_TIMEOUT_MS, 30_000);
  assert.equal(LOCK_GRACE_MS, 2000);
  assert.equal(LOCK_GRACE_POLL_MS, 50);
});
