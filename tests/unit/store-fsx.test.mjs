/**
 * Storage-core filesystem tests (PR-01): safeResolve, hashing, atomic write,
 * JSON/JSONL, Windows rename retry, fsyncDir, temp cleanup, fault injection.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import {
  appendJsonl,
  cleanupTempFiles,
  faultMatches,
  fsyncDir,
  hashBytes,
  hashFile,
  hashJson,
  hashText,
  isPathInside,
  isWindowsRetryableError,
  jsonText,
  listFiles,
  listTempFiles,
  parseJsonlTolerantText,
  pathExists,
  readJson,
  readJsonIfExists,
  readJsonl,
  readJsonlTolerant,
  removeDir,
  removeFile,
  renameWithRetry,
  safeResolve,
  toPosix,
  tryReadJson,
  writeFileAtomic,
  writeJsonAtomic,
} from '../../src/fsx.js';
import { MaterialsError } from '../../src/errors.js';
import { HELPERS_DIR, makeTempDir } from './helpers/store-tmp.mjs';
import { killChild, spawnNode } from './helpers/store-proc.mjs';

const { join } = path;

/* -------------------------------------------------------------------------- */
/* safeResolve / path normalization                                           */
/* -------------------------------------------------------------------------- */

test('TEST-STORE-05 safeResolve 接受工作区内相对路径并归一化 Windows 分隔符', async (t) => {
  const base = await makeTempDir(t);
  assert.equal(safeResolve(base, 'a/b.txt'), join(base, 'a', 'b.txt'));
  assert.equal(safeResolve(base, 'a\\b.txt'), join(base, 'a', 'b.txt'));
  assert.equal(safeResolve(base, '00_intake\\manifest.jsonl'), join(base, '00_intake', 'manifest.jsonl'));
  assert.equal(safeResolve(base, 'a/b/c/d.md'), join(base, 'a', 'b', 'c', 'd.md'));
  // dotfiles / non-ASCII names are ordinary single segments
  assert.equal(safeResolve(base, '.workflow/state.json'), join(base, '.workflow', 'state.json'));
  assert.equal(safeResolve(base, '30_draft/章节 一.md'), join(base, '30_draft', '章节 一.md'));
});

test('TEST-STORE-05 safeResolve 拒绝绝对路径/盘符/UNC/遍历/空段/点段/越界（INVALID_PATH）', async (t) => {
  const base = await makeTempDir(t);
  const cases = [
    ['/etc/passwd', 'absolute'],
    ['\\windows\\system32\\x', 'absolute'],
    ['C:\\Windows\\x', 'drive'],
    ['C:/Windows/x', 'drive'],
    ['C:relative', 'drive'],
    ['\\\\server\\share\\x', 'unc'],
    ['//server/share/x', 'unc'],
    ['\\\\?\\C:\\x', 'unc'],
    ['../escape', 'traversal'],
    ['a/../../escape', 'traversal'],
    ['a\\..\\..\\escape', 'traversal'],
    ['a/./b', 'dot-segment'],
    ['a//b', 'empty-segment'],
    ['a/b/', 'empty-segment'],
    ['', 'empty'],
    ['a\0b', 'nul'],
  ];
  for (const [rel, reason] of cases) {
    assert.throws(
      () => safeResolve(base, rel),
      (err) => {
        assert.ok(err instanceof MaterialsError, `expected MaterialsError for ${JSON.stringify(rel)}`);
        assert.equal(err.code, 'INVALID_PATH');
        assert.equal(err.details.reason, reason, `reason for ${JSON.stringify(rel)}`);
        assert.equal(err.details.rel, String(rel));
        assert.equal(err.retryable, false);
        return true;
      },
      `expected rejection for ${JSON.stringify(rel)}`,
    );
  }
  // non-string rel and empty base
  assert.throws(() => safeResolve(base, undefined), (err) => err.code === 'INVALID_PATH' && err.details.reason === 'type');
  assert.throws(() => safeResolve(base, 42), (err) => err.code === 'INVALID_PATH');
  assert.throws(() => safeResolve('', 'a'), (err) => err.code === 'INVALID_ARGUMENT');
});

test('TEST-STORE-05 Windows 大小写不敏感包含判断；同前缀兄弟目录不算越界', async (t) => {
  const base = await makeTempDir(t);
  // Pure platform-specific checks (work on any host).
  assert.equal(isPathInside('C:\\Work\\WS', 'c:\\work\\ws\\a\\b.txt', { platform: 'win32' }), true);
  assert.equal(isPathInside('C:\\Work\\WS', 'C:\\Work\\WS2\\a.txt', { platform: 'win32' }), false);
  assert.equal(isPathInside('C:\\Work\\WS', 'C:\\Work\\WS', { platform: 'win32' }), false);
  assert.equal(isPathInside('C:\\Work\\WS', 'D:\\Work\\WS\\a', { platform: 'win32' }), false);
  assert.equal(isPathInside('/work/ws', '/work/ws/a/b.txt', { platform: 'posix' }), true);
  assert.equal(isPathInside('/work/ws', '/work/ws2/a.txt', { platform: 'posix' }), false);

  // Real host: an uppercase base still accepts a resolved child inside it.
  if (process.platform === 'win32') {
    const upper = base.toUpperCase();
    const resolved = safeResolve(upper, 'a/b.txt');
    assert.equal(isPathInside(base, resolved), true);
    assert.equal(toPosix(resolved).toLowerCase().startsWith(`${toPosix(base).toLowerCase()}/`), true);
    assert.equal(isPathInside(base, safeResolve(base, 'x')), true);
    assert.equal(isPathInside(base, join(path.dirname(base), 'sibling.txt')), false);
  } else {
    assert.equal(isPathInside(base, safeResolve(base, 'x')), true);
    assert.equal(isPathInside(base, join(path.dirname(base), 'sibling.txt')), false);
  }
});

test('TEST-STORE-05 toPosix 归一化分隔符', () => {
  assert.equal(toPosix('a\\b\\c.txt'), 'a/b/c.txt');
  assert.equal(toPosix('C:\\ws\\runs\\x'), 'C:/ws/runs/x');
  assert.equal(toPosix('already/posix'), 'already/posix');
});

/* -------------------------------------------------------------------------- */
/* listFiles                                                                  */
/* -------------------------------------------------------------------------- */

test('TEST-STORE-05 listFiles 返回排序后的 POSIX 相对路径、不跟随符号链接', async (t) => {
  const dir = await makeTempDir(t);
  await mkdir(join(dir, 'a', 'nested'), { recursive: true });
  await writeFile(join(dir, 'b.txt'), 'b');
  await writeFile(join(dir, 'a', 'z.md'), 'z');
  await writeFile(join(dir, 'a', 'b.md'), 'b');
  await writeFile(join(dir, 'a', 'nested', 'c.bin'), 'c');
  await writeFile(join(dir, '.hidden'), 'h');

  let symlinkCreated = false;
  try {
    await symlink(join(dir, 'b.txt'), join(dir, 'link.txt'));
    symlinkCreated = true;
  } catch {
    // Windows without developer mode may forbid symlink creation.
  }

  const files = await listFiles(dir);
  assert.deepEqual(files, ['.hidden', 'a/b.md', 'a/nested/c.bin', 'a/z.md', 'b.txt']);
  assert.equal(files.some((f) => f.includes('link.txt')), false, 'symlinks are never listed/followed');

  assert.deepEqual(await listFiles(dir, { recursive: false }), ['.hidden', 'b.txt']);
  assert.deepEqual(await listFiles(dir, { includeDirs: true, recursive: false }), ['a', '.hidden', 'b.txt'].sort());
  assert.deepEqual(await listFiles(dir, { filter: (rel) => rel.endsWith('.md') }), ['a/b.md', 'a/z.md']);
  const abs = await listFiles(dir, { absolute: true, filter: (rel) => rel === 'b.txt' });
  assert.deepEqual(abs, [join(dir, 'b.txt')]);

  assert.deepEqual(await listFiles(join(dir, 'missing'), { allowMissing: true }), []);
  await assert.rejects(() => listFiles(join(dir, 'missing')), (err) => err.code === 'ENOENT');
  if (!symlinkCreated) t.diagnostic('symlink creation not permitted on this host; symlink skip assertion still holds');
});

/* -------------------------------------------------------------------------- */
/* Hashing                                                                    */
/* -------------------------------------------------------------------------- */

test('TEST-STORE-05 hashText/hashFile/hashBytes/hashJson 与 SHA-256 标准向量一致', async (t) => {
  const dir = await makeTempDir(t);
  const abc = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  assert.equal(hashText('abc'), abc);
  assert.equal(hashText(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(hashBytes(Buffer.from('abc', 'utf8')), abc);
  assert.equal(hashBytes('abc'), abc);
  const file = join(dir, 'abc.bin');
  await writeFile(file, 'abc');
  assert.equal(await hashFile(file), abc);
  const big = join(dir, 'big.bin');
  await writeFile(big, '中文内容-'.repeat(5000));
  assert.equal(await hashFile(big), hashText('中文内容-'.repeat(5000)));
  assert.equal(hashJson({ a: 1 }), hashText('{\n  "a": 1\n}\n'));
  assert.equal(hashJson({ a: 1 }), hashText(jsonText({ a: 1 })));
  await assert.rejects(() => hashFile(join(dir, 'missing.bin')), (err) => err.code === 'ENOENT');
});

/* -------------------------------------------------------------------------- */
/* JSON / JSONL                                                               */
/* -------------------------------------------------------------------------- */

test('TEST-STORE-05 readJson/writeJsonAtomic 规范格式（2 空格 + 换行）与错误不吞', async (t) => {
  const dir = await makeTempDir(t);
  const file = join(dir, 'nested', 'data.json');
  const value = { schemaVersion: 2, list: [1, '二', null], nested: { ok: true } };
  await writeJsonAtomic(file, value);
  const text = await readFile(file, 'utf8');
  assert.equal(text, `${JSON.stringify(value, null, 2)}\n`);
  assert.deepEqual(await readJson(file), value);
  assert.deepEqual(await readJsonIfExists(file), value);

  assert.equal(await readJsonIfExists(join(dir, 'missing.json')), null);
  await assert.rejects(() => readJson(join(dir, 'missing.json')), (err) => err.code === 'ENOENT');
  await assert.rejects(() => readJson(join(dir, 'missing.json'), { allowMissing: false }), (err) => err.code === 'ENOENT');

  const bad = join(dir, 'bad.json');
  await writeFile(bad, '{"broken":');
  await assert.rejects(
    () => readJson(bad),
    (err) => {
      assert.ok(err instanceof MaterialsError);
      assert.equal(err.code, 'INVALID_JSON');
      assert.equal(err.details.path, bad);
      assert.equal(typeof err.details.reason, 'string');
      assert.ok(err.cause instanceof Error);
      return true;
    },
  );
  assert.equal(await readJsonIfExists(bad).catch((e) => e.code), 'INVALID_JSON');

  // tolerant read for diagnostics never throws
  const badRead = await tryReadJson(bad);
  assert.equal(badRead.ok, false);
  assert.equal(badRead.missing, false);
  assert.ok(badRead.error instanceof Error);
  assert.equal(badRead.value, undefined);
  const missingRead = await tryReadJson(join(dir, 'nope.json'));
  assert.equal(missingRead.ok, false);
  assert.equal(missingRead.missing, true);
  const okRead = await tryReadJson(file);
  assert.equal(okRead.ok, true);
  assert.deepEqual(okRead.value, value);
  const rejected = await tryReadJson(file, { validate: (v) => v.schemaVersion === 99 });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.missing, false);

  // a directory read error propagates rather than being swallowed as "missing"
  await mkdir(join(dir, 'adir'), { recursive: true });
  await assert.rejects(() => readJson(join(dir, 'adir')), (err) => err.code !== 'INVALID_JSON');
});

test('TEST-STORE-05 appendJsonl/readJsonl 多行追加、空行跳过、坏行报 INVALID_JSON 带行号', async (t) => {
  const dir = await makeTempDir(t);
  const file = join(dir, 'events.jsonl');
  assert.deepEqual(await readJsonl(file), []);
  await assert.rejects(() => readJsonl(file, { allowMissing: false }), (err) => err.code === 'ENOENT');

  await appendJsonl(file, [{ a: 1 }, { a: 2 }]);
  await appendJsonl(file, { a: 3 });
  assert.equal(await readFile(file, 'utf8'), '{"a":1}\n{"a":2}\n{"a":3}\n');
  assert.deepEqual(await readJsonl(file), [{ a: 1 }, { a: 2 }, { a: 3 }]);

  await writeFile(file, '{"a":1}\n\n   \n{"a":2}\n');
  assert.deepEqual(await readJsonl(file), [{ a: 1 }, { a: 2 }]);

  await writeFile(file, '{"a":1}\nnot-json\n{"a":3}\n');
  await assert.rejects(
    () => readJsonl(file),
    (err) => err.code === 'INVALID_JSON' && err.details.line === 2 && err.details.path === file,
  );

  await assert.rejects(() => appendJsonl(join(dir, 'x.jsonl'), [undefined]), (err) => err.code === 'INVALID_ARGUMENT');
  const emptyResult = await appendJsonl(join(dir, 'empty.jsonl'), []);
  assert.equal(emptyResult.appended, 0);
  assert.equal(await pathExists(join(dir, 'empty.jsonl')), false);
  // fsync append path
  await appendJsonl(join(dir, 'fsync.jsonl'), [{ b: 1 }], { fsync: true });
  assert.deepEqual(await readJsonl(join(dir, 'fsync.jsonl')), [{ b: 1 }]);
});

/* -------------------------------------------------------------------------- */
/* Atomic writes                                                              */
/* -------------------------------------------------------------------------- */

test('TEST-STORE-05 writeFileAtomic 覆盖写、无 tmp 残留、并发写者最终为完整值', async (t) => {
  const dir = await makeTempDir(t);
  const file = join(dir, 'deep', 'target.txt');
  await writeFileAtomic(file, 'first');
  assert.equal(await readFile(file, 'utf8'), 'first');
  await writeFileAtomic(file, 'second');
  assert.equal(await readFile(file, 'utf8'), 'second');
  await writeFileAtomic(file, Buffer.from([0x00, 0x01, 0x02]));
  assert.deepEqual(await readFile(file), Buffer.from([0x00, 0x01, 0x02]));
  assert.deepEqual(await listTempFiles(join(dir, 'deep')), []);

  // 8 concurrent writers, large distinct payloads: final file must be exactly
  // one complete payload (never mixed/partial), and no tmp files survive.
  const target = join(dir, 'concurrent.txt');
  const values = Array.from({ length: 8 }, (_, i) => `writer-${i}-` + String.fromCharCode(97 + i).repeat(40_000));
  await Promise.all(values.map((value) => writeFileAtomic(target, value)));
  const final = await readFile(target, 'utf8');
  assert.ok(values.includes(final), 'final content must equal one complete writer payload');
  assert.deepEqual(await listTempFiles(dir), []);

  // invalid arguments are rejected
  await assert.rejects(() => writeFileAtomic('', 'x'), (err) => err.code === 'INVALID_ARGUMENT');
  await assert.rejects(() => writeFileAtomic(join(dir, 'x'), { not: 'bytes' }), (err) => err.code === 'INVALID_ARGUMENT');
});

test('TEST-STORE-05 原子写失败清理：rename 始终失败时保留旧值、删除 tmp、不吞错误', async (t) => {
  const dir = await makeTempDir(t);
  const target = join(dir, 'state.json');
  await writeFileAtomic(target, 'old-value');

  const delays = [];
  let calls = 0;
  const failingRename = async () => {
    calls += 1;
    const err = new Error('simulated EPERM');
    err.code = 'EPERM';
    throw err;
  };
  await assert.rejects(
    () =>
      writeFileAtomic(target, 'new-value', {
        fsync: false,
        platform: 'win32',
        renameImpl: failingRename,
        sleepImpl: async (ms) => {
          delays.push(ms);
        },
      }),
    (err) => err.code === 'EPERM',
  );
  assert.equal(calls, 6, 'attempts 0..5 => 6 total tries');
  assert.deepEqual(delays, [20, 40, 60, 80, 100]);
  assert.equal(await readFile(target, 'utf8'), 'old-value', 'old target must survive a failed write');
  assert.deepEqual(await listTempFiles(dir), [], 'tmp must be cleaned up on failure');

  // The error is not swallowed even on non-Windows-like platforms.
  await assert.rejects(
    () => writeFileAtomic(target, 'new-value', { fsync: false, renameImpl: failingRename, platform: 'linux' }),
    (err) => err.code === 'EPERM',
  );
  assert.equal(await readFile(target, 'utf8'), 'old-value');
  assert.deepEqual(await listTempFiles(dir), []);
});

test('TEST-STORE-05 Windows rename 重试：EPERM/EACCES/EBUSY 有界退避 20*(attempt+1)，成功后继续', async (t) => {
  assert.equal(isWindowsRetryableError({ code: 'EPERM' }), true);
  assert.equal(isWindowsRetryableError({ code: 'EACCES' }), true);
  assert.equal(isWindowsRetryableError({ code: 'EBUSY' }), true);
  assert.equal(isWindowsRetryableError({ code: 'ENOENT' }), false);
  assert.equal(isWindowsRetryableError(null), false);

  // Fails twice (EPERM, EBUSY), succeeds on 3rd attempt.
  const delays = [];
  const codes = ['EPERM', 'EBUSY', 'OK'];
  let calls = 0;
  const res = await renameWithRetry('from', 'to', {
    platform: 'win32',
    rename: async () => {
      const code = codes[calls];
      calls += 1;
      if (code !== 'OK') {
        const err = new Error(`simulated ${code}`);
        err.code = code;
        throw err;
      }
    },
    sleep: async (ms) => {
      delays.push(ms);
    },
  });
  assert.equal(calls, 3);
  assert.deepEqual(delays, [20, 40]);
  assert.deepEqual(res, { attempts: 3, delaysMs: [] });

  // Non-Windows: no retry for EPERM.
  let linuxCalls = 0;
  await assert.rejects(
    () =>
      renameWithRetry('from', 'to', {
        platform: 'linux',
        rename: async () => {
          linuxCalls += 1;
          const err = new Error('eperm');
          err.code = 'EPERM';
          throw err;
        },
        sleep: async () => {
          throw new Error('should not sleep on non-Windows');
        },
      }),
    (err) => err.code === 'EPERM',
  );
  assert.equal(linuxCalls, 1);

  // Non-retryable error on Windows throws immediately.
  let enoentCalls = 0;
  await assert.rejects(
    () =>
      renameWithRetry('from', 'to', {
        platform: 'win32',
        rename: async () => {
          enoentCalls += 1;
          const err = new Error('missing');
          err.code = 'ENOENT';
          throw err;
        },
        sleep: async () => {
          throw new Error('should not sleep for non-retryable error');
        },
      }),
    (err) => err.code === 'ENOENT',
  );
  assert.equal(enoentCalls, 1);

  // Transient EACCES then success through writeFileAtomic itself.
  const dir = await makeTempDir(t);
  const target = join(dir, 'retry.txt');
  let atomicCalls = 0;
  const sleepCalls = [];
  const result = await writeFileAtomic(target, 'eventually-written', {
    fsync: false,
    platform: 'win32',
    sleepImpl: async (ms) => {
      sleepCalls.push(ms);
    },
    renameImpl: async (from, to) => {
      atomicCalls += 1;
      if (atomicCalls <= 2) {
        const err = new Error('simulated EACCES');
        err.code = 'EACCES';
        throw err;
      }
      const { rename } = await import('node:fs/promises');
      await rename(from, to);
    },
  });
  assert.equal(result.file, target);
  assert.equal(atomicCalls, 3);
  assert.deepEqual(sleepCalls, [20, 40]);
  assert.equal(await readFile(target, 'utf8'), 'eventually-written');
  assert.deepEqual(await listTempFiles(dir), []);
});

test('TEST-STORE-05 fsyncDir：POSIX 调用 sync，Windows 跳过；仅忽略 EINVAL/EPERM 等良性错误', async () => {
  const win = await fsyncDir('/whatever', { platform: 'win32' });
  assert.deepEqual(win, { supported: false, skipped: true });

  const events = [];
  const ok = await fsyncDir('/fake', {
    platform: 'posix',
    openImpl: async () => ({
      sync: async () => {
        events.push('sync');
      },
      close: async () => {
        events.push('close');
      },
    }),
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(events, ['sync', 'close']);

  for (const code of ['EINVAL', 'EPERM', 'ENOTSUP', 'EISDIR', 'EBADF', 'EACCES']) {
    const ignored = await fsyncDir('/fake', {
      platform: 'posix',
      openImpl: async () => ({
        sync: async () => {
          const err = new Error(`simulated ${code}`);
          err.code = code;
          throw err;
        },
        close: async () => {},
      }),
    });
    assert.equal(ignored.ok, false, `code ${code} should be ignored`);
    assert.equal(ignored.ignored, code);
  }
  await assert.rejects(
    () =>
      fsyncDir('/fake', {
        platform: 'posix',
        openImpl: async () => ({
          sync: async () => {
            const err = new Error('simulated EIO');
            err.code = 'EIO';
            throw err;
          },
          close: async () => {},
        }),
      }),
    (err) => err.code === 'EIO',
  );
});

/* -------------------------------------------------------------------------- */
/* Temp-file cleanup                                                          */
/* -------------------------------------------------------------------------- */

test('TEST-STORE-05/06 临时文件清理只删除 writeFileAtomic 临时文件，不触碰已提交文件', async (t) => {
  const dir = await makeTempDir(t);
  await writeFile(join(dir, 'state.json'), '{}');
  await writeFile(join(dir, '.state.json.1234.abcdefabcdef.tmp'), 'leftover-1');
  await writeFile(join(dir, '.journal.json.99.0123456789ab.tmp'), 'leftover-2');
  await writeFile(join(dir, 'other.tmp'), 'not-ours');
  await mkdir(join(dir, '.dir.1.abcdefabcdef.tmp'));

  assert.deepEqual(await listTempFiles(dir), ['.journal.json.99.0123456789ab.tmp', '.state.json.1234.abcdefabcdef.tmp'].sort());
  const removed = await cleanupTempFiles(dir);
  assert.deepEqual(removed.sort(), ['.journal.json.99.0123456789ab.tmp', '.state.json.1234.abcdefabcdef.tmp'].sort());
  assert.deepEqual(await listTempFiles(dir), []);
  assert.equal(await readFile(join(dir, 'state.json'), 'utf8'), '{}');
  assert.equal(await readFile(join(dir, 'other.tmp'), 'utf8'), 'not-ours');
  assert.deepEqual(await listTempFiles(join(dir, 'missing')), []);
  assert.deepEqual(await cleanupTempFiles(join(dir, 'missing')), []);

  // removeFile / removeDir / pathExists helpers
  await removeFile(join(dir, 'other.tmp'));
  assert.equal(await pathExists(join(dir, 'other.tmp')), false);
  await removeFile(join(dir, 'other.tmp')); // idempotent
  await removeDir(join(dir, '.dir.1.abcdefabcdef.tmp'));
  assert.equal(await pathExists(join(dir, '.dir.1.abcdefabcdef.tmp')), false);
});

/* -------------------------------------------------------------------------- */
/* Fault injection                                                            */
/* -------------------------------------------------------------------------- */

test('TEST-STORE-05 fault 注入仅在 NODE_ENV=test 且 MATERIALS_TEST_FAULT 匹配时生效（before-rename 子进程崩溃）', async (t) => {
  const dir = await makeTempDir(t);
  const target = join(dir, 'payload.txt');
  const childScript = join(HELPERS_DIR, 'store-write-child.mjs');

  // Matching fault + test env => process exits 137 after tmp write, before rename.
  const crashed = spawnNode(childScript, [target, 'hello'], {
    env: { NODE_ENV: 'test', MATERIALS_TEST_FAULT: 'before-rename:payload.txt' },
  });
  const crashResult = await crashed.done;
  assert.equal(crashResult.code, 137, `stderr=${crashResult.stderr}`);
  assert.equal(await pathExists(target), false, 'target must not become visible');
  const leftovers = await listTempFiles(dir);
  assert.equal(leftovers.length, 1, 'tmp file remains after crash');
  assert.match(leftovers[0], /^\.payload\.txt\.\d+\.[0-9a-f]{12}\.tmp$/);
  assert.deepEqual(await cleanupTempFiles(dir), leftovers);
  assert.deepEqual(await listTempFiles(dir), []);

  // Same env vars but NODE_ENV=production => fault is a no-op.
  const prod = spawnNode(childScript, [target, 'hello'], {
    env: { NODE_ENV: 'production', MATERIALS_TEST_FAULT: 'before-rename:payload.txt' },
  });
  const prodResult = await prod.done;
  assert.equal(prodResult.code, 0, `stderr=${prodResult.stderr}`);
  assert.equal(await readFile(target, 'utf8'), 'hello');
  assert.deepEqual(await listTempFiles(dir), []);

  // Point-name mismatch (target is a different file) does not fire.
  const other = join(dir, 'other.txt');
  const mismatch = spawnNode(childScript, [other, 'x'], {
    env: { NODE_ENV: 'test', MATERIALS_TEST_FAULT: 'before-rename:payload.txt' },
  });
  const mismatchResult = await mismatch.done;
  assert.equal(mismatchResult.code, 0, `stderr=${mismatchResult.stderr}`);
  assert.equal(await readFile(other, 'utf8'), 'x');

  // Unmatched point name does not fire.
  const notPoint = spawnNode(childScript, [join(dir, 'p.txt'), 'x'], {
    env: { NODE_ENV: 'test', MATERIALS_TEST_FAULT: 'after-state-write' },
  });
  const notPointResult = await notPoint.done;
  assert.equal(notPointResult.code, 0, `stderr=${notPointResult.stderr}`);
});

/* -------------------------------------------------------------------------- */
/* Tolerant JSONL tail parsing (BL-3)                                         */
/* -------------------------------------------------------------------------- */

test('TEST-STORE-06 parseJsonlTolerantText/readJsonlTolerant：仅容忍尾部无换行或最后一行损坏；中间行 fail-closed', async (t) => {
  // clean file: no tail
  assert.deepEqual(parseJsonlTolerantText('{"a":1}\n{"b":2}\n'), {
    events: [{ a: 1 }, { b: 2 }],
    validText: '{"a":1}\n{"b":2}\n',
    tailText: '',
    tailReason: null,
    tailBytes: 0,
  });
  assert.deepEqual(parseJsonlTolerantText(''), { events: [], validText: '', tailText: '', tailReason: null, tailBytes: 0 });
  assert.deepEqual(parseJsonlTolerantText('\n\n'), {
    events: [],
    validText: '\n\n',
    tailText: '',
    tailReason: null,
    tailBytes: 0,
  });
  // blank lines between events are skipped (same as readJsonl)
  assert.deepEqual(parseJsonlTolerantText('{"a":1}\n\n{"b":2}\n').events, [{ a: 1 }, { b: 2 }]);

  // (1) unterminated final fragment (crash mid-append): last complete line kept; fragment is the tail.
  const half = parseJsonlTolerantText('{"a":1}\n{"b":2}\n{"c":');
  assert.deepEqual(half.events, [{ a: 1 }, { b: 2 }]);
  assert.equal(half.validText, '{"a":1}\n{"b":2}\n');
  assert.equal(half.tailText, '{"c":');
  assert.equal(half.tailReason, 'unterminated-tail');
  assert.equal(half.tailBytes, 5);

  // a VALID JSON fragment without a trailing newline is still an incomplete tail
  const noNewline = parseJsonlTolerantText('{"a":1}\n{"b":2}');
  assert.deepEqual(noNewline.events, [{ a: 1 }]);
  assert.equal(noNewline.validText, '{"a":1}\n');
  assert.equal(noNewline.tailText, '{"b":2}');
  assert.equal(noNewline.tailReason, 'unterminated-tail');

  // (2) corrupt FINAL line (file ends with newline): tail includes the bad line + newline, valid prefix kept.
  const badLast = parseJsonlTolerantText('{"a":1}\nnot-json\n');
  assert.deepEqual(badLast.events, [{ a: 1 }]);
  assert.equal(badLast.validText, '{"a":1}\n');
  assert.equal(badLast.tailText, 'not-json\n');
  assert.equal(badLast.tailReason, 'corrupt-last-line');
  // only line is corrupt => empty valid prefix, whole line is the tail
  const onlyBad = parseJsonlTolerantText('garbage\n');
  assert.deepEqual(onlyBad.events, []);
  assert.equal(onlyBad.validText, '');
  assert.equal(onlyBad.tailText, 'garbage\n');
  assert.equal(onlyBad.tailReason, 'corrupt-last-line');
  // trailing blank lines after the corrupt last non-empty line belong to the tail
  const trailingBlanks = parseJsonlTolerantText('{"a":1}\nbad\n\n');
  assert.deepEqual(trailingBlanks.events, [{ a: 1 }]);
  assert.equal(trailingBlanks.validText, '{"a":1}\n');
  assert.equal(trailingBlanks.tailText, 'bad\n\n');
  assert.equal(trailingBlanks.tailReason, 'corrupt-last-line');
  // CRLF complete lines are parsed like readJsonl
  assert.deepEqual(parseJsonlTolerantText('{"a":1}\r\n{"b":2}\r\n').events, [{ a: 1 }, { b: 2 }]);

  // (3) MIDDLE corruption: fail-closed with INVALID_JSON and the physical line number.
  const badMiddle = '{"a":1}\nnot-json\n{"c":3}\n';
  assert.throws(
    () => parseJsonlTolerantText(badMiddle, 'x.jsonl'),
    (err) => err.code === 'INVALID_JSON' && err.details.path === 'x.jsonl' && err.details.line === 2 && err.details.reason === 'corrupt-middle-line',
  );
  // corrupt before an unterminated tail is not the last line => fail-closed
  assert.throws(
    () => parseJsonlTolerantText('bad\n{"half'),
    (err) => err.code === 'INVALID_JSON' && err.details.line === 1 && err.details.reason === 'corrupt-middle-line',
  );
  // two corrupt trailing lines: only the last one could be tolerated; the earlier one is middle => fail-closed
  assert.throws(
    () => parseJsonlTolerantText('{"a":1}\nbad1\nbad2\n'),
    (err) => err.code === 'INVALID_JSON' && err.details.line === 2 && err.details.reason === 'corrupt-middle-line',
  );

  // readJsonlTolerant: missing => empty result (no throw); middle corruption fails closed; file untouched.
  const dir = await makeTempDir(t);
  const missing = await readJsonlTolerant(join(dir, 'missing.jsonl'));
  assert.deepEqual(missing, { events: [], validText: '', tailText: '', tailReason: null, tailBytes: 0, exists: false });
  const file = join(dir, 'events.jsonl');
  await writeFile(file, '{"a":1}\n{"half');
  const tolerant = await readJsonlTolerant(file);
  assert.equal(tolerant.exists, true);
  assert.deepEqual(tolerant.events, [{ a: 1 }]);
  assert.equal(tolerant.tailText, '{"half');
  assert.equal(await readFile(file, 'utf8'), '{"a":1}\n{"half', 'tolerant read never modifies the file');
  await writeFile(file, badMiddle);
  await assert.rejects(() => readJsonlTolerant(file), (err) => err.code === 'INVALID_JSON' && err.details.line === 2);
  assert.equal(await readFile(file, 'utf8'), badMiddle);
  // strict readJsonl is unchanged (still rejects any bad line, including a tail)
  await assert.rejects(() => readJsonl(file), (err) => err.code === 'INVALID_JSON' && err.details.line === 2);
});

test('TEST-STORE-05 faultMatches 仅测试模式匹配 point/target（不退出进程）', () => {
  const env = { NODE_ENV: 'test', MATERIALS_TEST_FAULT: 'after-events-partial, before-rename:state.json' };
  assert.equal(faultMatches('after-events-partial', { env }), true);
  assert.equal(faultMatches('after-events-partial', { target: 'tx-1', env }), true, 'target-less item matches any target');
  assert.equal(faultMatches('before-rename', { target: 'state.json', env }), true);
  assert.equal(faultMatches('before-rename', { target: 'journal.json', env }), false);
  assert.equal(faultMatches('after-state-write', { env }), false);
  assert.equal(faultMatches('after-events-partial', { env: { NODE_ENV: 'production', MATERIALS_TEST_FAULT: 'after-events-partial' } }), false);
  assert.equal(faultMatches('after-events-partial', { env: { NODE_ENV: 'test' } }), false);
  assert.equal(faultMatches('anything', { env: { NODE_ENV: 'test', MATERIALS_TEST_FAULT: '*' } }), false);
  assert.equal(faultMatches('after-events-partial', { target: 'tx-9', env: { NODE_ENV: 'test', MATERIALS_TEST_FAULT: '*' } }), false);
});

// keep killChild imported for parity with sibling suites (no child left behind here)
void killChild;
