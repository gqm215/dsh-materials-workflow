/**
 * Storage-core id allocation / counter tests (spec §3.1, §4.3.1).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  allocateReqId,
  allocateRunId,
  assertValidReqId,
  findReqIdOccupancy,
  formatApprovalId,
  formatAutoReqId,
  formatGapId,
  formatTaskId,
  formatVerifyTaskId,
  fourHex,
  isReqIdTaken,
  isValidReqId,
  newToken,
  nextSequence,
  parseApprovalId,
  parseGapId,
  parseTaskId,
  parseVerifyTaskId,
  randomHex,
  randomUUID,
  reqIdOccupancyPaths,
  slugify,
} from '../../src/ids.js';
import { MaterialsError } from '../../src/errors.js';
import { makeTempDir } from './helpers/store-tmp.mjs';

const { join } = path;
const CLOCK = () => new Date('2026-12-30T01:41:02.000Z');

/** Build a random() sequence that yields the given 4-hex suffixes in order. */
function randomForSuffixes(suffixes) {
  const values = [];
  for (const suffix of suffixes) {
    for (const ch of suffix) values.push((parseInt(ch, 16) + 0.5) / 16);
  }
  let i = 0;
  return () => values[i++ % values.length];
}

test('TEST-STORE-05 自动 req-id 格式 <slug>-<YYYYMMDD>-<4 hex>，可注入 clock/random', () => {
  // 0.0625 * 16 = 1 => "1111"
  const id = formatAutoReqId({ slug: 'digest-card', clock: CLOCK, random: () => 0.0625 });
  assert.equal(id, 'digest-card-20261230-1111');
  assert.equal(isValidReqId(id), true);

  assert.equal(fourHex(() => 0.0625), '1111');
  assert.equal(fourHex(() => 0), '0000');
  assert.equal(fourHex(() => 0.999999), 'ffff');

  assert.equal(formatAutoReqId({ slug: 'Digest Card!', clock: CLOCK, random: () => 0.5 }), 'digest-card-20261230-8888');

  // long slug is truncated so total length <= 48
  const longId = formatAutoReqId({ slug: 'x'.repeat(80), clock: CLOCK, random: () => 0 });
  assert.equal(longId, `${'x'.repeat(34)}-20261230-0000`);
  assert.equal(longId.length, 48);
  assert.equal(isValidReqId(longId), true);

  // slug fallback and normalization
  assert.equal(slugify('General Refine'), 'general-refine');
  assert.equal(slugify('---'), 'run');
  assert.equal(slugify('中文名'), 'run');
  assert.equal(slugify('A__B  C'), 'a-b-c');
  assert.equal(slugify('x'.repeat(100)).length, 34);

  // invalid suffix / dayStamp rejected
  assert.throws(() => formatAutoReqId({ slug: 'a', clock: CLOCK, random: () => 0.5, suffix: 'zzzz' }), (e) => e.code === 'INVALID_ARGUMENT');
  assert.throws(() => formatAutoReqId({ slug: 'a', clock: CLOCK, random: () => 0.5, dayStamp: '2026-12-30' }), (e) => e.code === 'INVALID_ARGUMENT');
});

test('TEST-STORE-05 req-id/runId 规则校验：3..48 字符、小写字母数字连字符、显式非法抛 INVALID_ARGUMENT', () => {
  assert.equal(isValidReqId('abc'), true);
  assert.equal(isValidReqId('digest-card-20261230-a1b2'), true);
  assert.equal(isValidReqId('a'.repeat(48)), true);
  assert.equal(isValidReqId('a'.repeat(49)), false);
  assert.equal(isValidReqId('ab'), false);
  assert.equal(isValidReqId('-abc'), false);
  assert.equal(isValidReqId('Abc'), false);
  assert.equal(isValidReqId('abc_def'), false);
  assert.equal(isValidReqId('abc-'), true, 'pattern only requires start [a-z0-9]; trailing dash is allowed by regex');
  assert.equal(isValidReqId('abc def'), false);
  assert.equal(isValidReqId(''), false);
  assert.equal(isValidReqId(null), false);
  assert.equal(isValidReqId(123), false);

  assert.equal(assertValidReqId('abc'), 'abc');
  assert.throws(
    () => assertValidReqId('../evil'),
    (err) => err instanceof MaterialsError && err.code === 'INVALID_ARGUMENT' && err.details.reqId === '../evil',
  );
  assert.throws(() => assertValidReqId('ab'), (err) => err.code === 'INVALID_ARGUMENT');
});

test('TEST-STORE-05 自动分配合并碰撞重试：最多 16 次；耗尽报 REQ_ID_TAKEN（不自动加后缀）', async () => {
  const seen = [];
  const taken = new Set(['digest-card-20261230-1111', 'digest-card-20261230-2222']);
  const random = randomForSuffixes(['1111', '2222', '3333', '4444']);
  const id = await allocateReqId({
    slug: 'digest-card',
    clock: CLOCK,
    random,
    isTaken: async (candidate) => {
      seen.push(candidate);
      return taken.has(candidate);
    },
  });
  assert.equal(id, 'digest-card-20261230-3333');
  assert.deepEqual(seen, ['digest-card-20261230-1111', 'digest-card-20261230-2222', 'digest-card-20261230-3333']);
  assert.equal(allocateRunId, allocateReqId);

  // Always taken => exactly 16 attempts then REQ_ID_TAKEN.
  let attempts = 0;
  await assert.rejects(
    () =>
      allocateReqId({
        slug: 'demo',
        clock: CLOCK,
        random: () => 0.5,
        isTaken: async () => {
          attempts += 1;
          return true;
        },
      }),
    (err) => {
      assert.ok(err instanceof MaterialsError);
      assert.equal(err.code, 'REQ_ID_TAKEN');
      assert.equal(err.retryable, false);
      assert.equal(err.details.attempts, 16);
      assert.equal(err.details.slug, 'demo');
      assert.match(err.hint, /reqId/);
      return true;
    },
  );
  assert.equal(attempts, 16);

  // Explicit maxAttempts is honoured, but never exceeds the spec's 16.
  let small = 0;
  await assert.rejects(
    () =>
      allocateReqId({
        slug: 'demo',
        clock: CLOCK,
        random: () => 0.5,
        maxAttempts: 3,
        isTaken: async () => {
          small += 1;
          return true;
        },
      }),
    (err) => err.code === 'REQ_ID_TAKEN' && err.details.attempts === 3,
  );
  assert.equal(small, 3);

  let capped = 0;
  await assert.rejects(
    () =>
      allocateReqId({
        slug: 'demo',
        clock: CLOCK,
        random: () => 0.5,
        maxAttempts: 99,
        isTaken: async () => {
          capped += 1;
          return true;
        },
      }),
    (err) => err.code === 'REQ_ID_TAKEN' && err.details.attempts === 16,
  );
  assert.equal(capped, 16);

  // Sync isTaken works too; first candidate free => no retry.
  let syncCalls = 0;
  const first = await allocateReqId({
    slug: 'review-guide',
    clock: CLOCK,
    random: () => 0.0625,
    isTaken: () => {
      syncCalls += 1;
      return false;
    },
  });
  assert.equal(first, 'review-guide-20261230-1111');
  assert.equal(syncCalls, 1);
});

test('TEST-STORE-05 四位置占用检查：_dsh/runs/<id>、requirements/<id>.json、deliverables/<id>、evidence/<id>', async (t) => {
  const workspace = await makeTempDir(t);
  const reqId = 'demo-20261230-a1b2';

  const paths = reqIdOccupancyPaths(reqId, { workspace });
  assert.deepEqual(paths, {
    runDir: join(workspace, '_dsh', 'runs', reqId),
    requirementFile: join(workspace, 'requirements', `${reqId}.json`),
    deliverableDir: join(workspace, 'deliverables', reqId),
    evidenceDir: join(workspace, 'evidence', reqId),
  });
  assert.throws(() => reqIdOccupancyPaths('bad id!', { workspace }), (err) => err.code === 'INVALID_ARGUMENT');

  const fresh = await findReqIdOccupancy(reqId, { workspace });
  assert.deepEqual(fresh, { taken: false, existing: [], paths });
  assert.equal(await isReqIdTaken(reqId, { workspace }), false);

  // Custom expanded directories (work/deliverables/evidence overrides).
  const custom = reqIdOccupancyPaths(reqId, {
    workspace,
    workDir: 'work',
    deliverablesDir: 'out/demo-20261230-a1b2',
    evidenceDir: 'proof/demo-20261230-a1b2',
  });
  assert.equal(custom.runDir, join(workspace, 'work', 'runs', reqId));
  assert.equal(custom.deliverableDir, join(workspace, 'out', reqId));
  assert.equal(custom.evidenceDir, join(workspace, 'proof', reqId));

  // Each of the four places independently counts as occupied.
  const variants = [
    ['runDir', 'dir', async () => mkdir(join(workspace, '_dsh', 'runs', reqId), { recursive: true })],
    ['requirementFile', 'file', async () => {
      await mkdir(join(workspace, 'requirements'), { recursive: true });
      await writeFile(join(workspace, 'requirements', `${reqId}.json`), '{}');
    }],
    ['deliverableDir', 'dir', async () => mkdir(join(workspace, 'deliverables', reqId), { recursive: true })],
    ['evidenceDir', 'dir', async () => mkdir(join(workspace, 'evidence', reqId), { recursive: true })],
  ];
  for (const [key, , create] of variants) {
    // eslint-disable-next-line no-await-in-loop
    await create();
    // eslint-disable-next-line no-await-in-loop
    const found = await findReqIdOccupancy(reqId, { workspace });
    assert.equal(found.taken, true, `${key} must count as occupied`);
    assert.ok(found.existing.some((entry) => entry.key === key), `existing includes ${key}`);
    // eslint-disable-next-line no-await-in-loop
    assert.equal(await isReqIdTaken(reqId, { workspace }), true);
  }

  // Auto allocation skips an occupied candidate (four-place check via isTaken).
  const occupiedId = 'demo-20261230-a1b2';
  await mkdir(join(workspace, 'deliverables', occupiedId), { recursive: true });
  const allocated = await allocateReqId({
    slug: 'demo',
    clock: CLOCK,
    random: randomForSuffixes(['a1b2', 'ffff', 'eeee']),
    isTaken: async (candidate) => (await findReqIdOccupancy(candidate, { workspace })).taken,
  });
  assert.equal(allocated, 'demo-20261230-ffff');

  // Injected exists() is honoured (deterministic).
  const injected = await findReqIdOccupancy(reqId, {
    workspace,
    exists: async (target) => target.endsWith(`${reqId}.json`),
  });
  assert.equal(injected.taken, true);
  assert.deepEqual(injected.existing.map((e) => e.key), ['requirementFile']);

  // Non-ENOENT access errors are not treated as vacancy.
  await assert.rejects(
    () => findReqIdOccupancy(reqId, { workspace, exists: async () => { const e = new Error('denied'); e.code = 'EACCES'; throw e; } }),
    (err) => err.code === 'EACCES',
  );
});

test('TEST-STORE-05 顺序 id：T-0001/VT-001/APR-0001/G-0001 起递增、解析与 nextSequence', () => {
  assert.equal(formatTaskId(1), 'T-0001');
  assert.equal(formatTaskId(42), 'T-0042');
  assert.equal(formatTaskId(10000), 'T-10000');
  assert.equal(formatVerifyTaskId(1), 'VT-001');
  assert.equal(formatVerifyTaskId(12), 'VT-012');
  assert.equal(formatApprovalId(1), 'APR-0001');
  assert.equal(formatApprovalId(7), 'APR-0007');
  assert.equal(formatGapId(1), 'G-0001');
  assert.equal(formatGapId(23), 'G-0023');

  assert.equal(parseTaskId('T-0001'), 1);
  assert.equal(parseTaskId('T-10000'), 10000);
  assert.equal(parseTaskId('T-1'), null);
  assert.equal(parseTaskId('VT-001'), null);
  assert.equal(parseVerifyTaskId('VT-001'), 1);
  assert.equal(parseVerifyTaskId('VT-1'), null);
  assert.equal(parseApprovalId('APR-0001'), 1);
  assert.equal(parseGapId('G-0001'), 1);
  assert.equal(parseTaskId(null), null);

  assert.equal(nextSequence(['T-0001', 'T-0003', 'T-0002'], parseTaskId), 4);
  assert.equal(nextSequence([], parseTaskId), 1);
  assert.equal(nextSequence(['VT-001', 'VT-007'], parseVerifyTaskId), 8);

  assert.throws(() => formatTaskId(0), (err) => err.code === 'INVALID_ARGUMENT');
  assert.throws(() => formatTaskId(1.5), (err) => err.code === 'INVALID_ARGUMENT');
  assert.throws(() => formatVerifyTaskId(-1), (err) => err.code === 'INVALID_ARGUMENT');
  assert.throws(() => formatApprovalId('1'), (err) => err.code === 'INVALID_ARGUMENT');
});

test('TEST-STORE-05 token/randomUUID 为 UUID v4；randomHex 长度正确', () => {
  const token = newToken();
  assert.match(token, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(newToken(), newToken());
  assert.notEqual(randomUUID(), randomUUID());
  assert.match(randomUUID(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.match(randomHex(), /^[0-9a-f]{12}$/);
  assert.match(randomHex(6), /^[0-9a-f]{12}$/);
  assert.match(randomHex(16), /^[0-9a-f]{32}$/);
});
