#!/usr/bin/env node
/**
 * dsh-materials-workflow v0.2 -- TLA+ / TLC runner (release gate G3, docs/specs/v0.2.md section 7.6).
 *
 *   node scripts/formal.mjs [--only=id1,id2] [--help]
 *
 * What it does
 *   1. Locates Java >= 11: TLA_JAVA_HOME / java on PATH; otherwise falls back to WSL
 *      (default WSL distribution, or TLA_WSL_DISTRO; never a hard-coded distro name).
 *   2. Ensures the pinned tla2tools v1.8.0 jar is in the persistent cache
 *      (~/.cache/tla2tools/tla2tools-v1.8.0.jar; override TLA2TOOLS_JAR / TLA_CACHE_DIR).
 *      Downloads via formal/wsl-fetch-tla2tools.sh: GitHub v1.8.0 release direct link first,
 *      SHA-256 pinned mirror fallback; any SHA mismatch is fatal. The jar is never committed.
 *   3. Runs TLC for the 2 positive configs and 3 negative controls from formal/expectations.json:
 *        java -cp <jar> tlc2.TLC -workers 2 -noGenerateSpecTE -cleanup \
 *             -metadir <temp dir outside the repo> -config <cfg> <tla>
 *   4. Parses the TLC output (not just the exit code):
 *        positive must exit 0 and report "No error has been found";
 *        negative must exit non-zero AND name a violated invariant listed in expectations.json.
 *   5. Writes formal/out/<id>.log and formal/out/summary.json, prints a summary, and exits
 *      0 only when all positive controls pass and all negative controls fail as expected.
 *
 * summary.json schema (schemaVersion 1) -- consumed by scripts/release-gate:
 *   {
 *     schemaVersion: 1, ok: boolean, partial: boolean, generatedAt: ISO,
 *     counts: { positive, positivePassed, negative, negativeFailedAsExpected },
 *     tool: { tla2toolsVersion, jarSha256, jarSha256Expected, jarPath, tlcVersion,
 *             javaVersion, workers, execution: { mode, wslDistro, platform, node } },
 *     positive: [Result], negative: [Result]
 *   }
 *   Result = { id, kind, tla, cfg, bug?, tlaId?, expected, expectedInvariants?,
 *              status, exitCode, timedOut, statesGenerated, distinctStates,
 *              statesLeftOnQueue, depth, violatedInvariant, errorLine,
 *              durationMs, log }
 *   status: positive -> "passed" | "failed"
 *           negative -> "failed-as-expected" | "unexpected-pass" | "unexpected-failure"
 *   A release gate passes G3 iff ok === true && partial === false &&
 *   counts.positivePassed === 2 && counts.negativeFailedAsExpected === 3.
 *
 * Exit codes: 0 = all expected outcomes observed; 1 = at least one control did not behave
 * as expected; 2 = toolchain/setup failure (no usable java/WSL, jar fetch/verification failed).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const FORMAL = join(ROOT, 'formal');
const OUT = join(FORMAL, 'out');
const LOCK = JSON.parse(readFileSync(join(FORMAL, 'toolchain.lock.json'), 'utf8'));
const EXPECT = JSON.parse(readFileSync(join(FORMAL, 'expectations.json'), 'utf8'));
const PIN_SHA = LOCK.jar.sha256;
const MIRROR_URL = 'https://nightly.tlapl.us/dist/tla2tools.jar';
const IS_WIN = process.platform === 'win32';
const WORKERS = String(process.env.TLA_WORKERS || '2');
const TIMEOUT_MS = Number(process.env.TLA_TIMEOUT_MS || 300000);
const WSL_EXE = 'wsl.exe';

function log(msg) {
  console.log(`[formal] ${msg}`);
}
function tail(text, n) {
  const s = String(text || '').trim();
  return s.length <= n ? s : s.slice(s.length - n);
}
function shq(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}
function fileSha(p) {
  try {
    return createHash('sha256').update(readFileSync(p)).digest('hex');
  } catch {
    return null;
  }
}
function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    encoding: 'utf8',
    timeout: opts.timeout ?? 60000,
    maxBuffer: 128 * 1024 * 1024,
    cwd: opts.cwd,
    env: opts.env ?? process.env,
    windowsHide: true,
  });
  return {
    status: res.status,
    signal: res.signal,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    error: res.error,
  };
}

// ---------------------------------------------------------------------------
// WSL helpers
// ---------------------------------------------------------------------------

function listWslDistros() {
  if (!IS_WIN) return null;
  const res = run(WSL_EXE, ['-l', '-q'], { timeout: 30000 });
  if (res.error || res.status !== 0) return null;
  // wsl.exe -l -q emits UTF-16LE (embedded NULs).
  return String(res.stdout || '').replace(/\0/g, '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

let wslDistro = '';
let wslDistroArgs = [];
function setupWsl() {
  if (!IS_WIN) throw new Error('WSL fallback is only available on Windows');
  const distros = listWslDistros();
  if (!distros || distros.length === 0) {
    throw new Error('WSL is not available (wsl -l -q failed or lists no distributions)');
  }
  const wanted = String(process.env.TLA_WSL_DISTRO || '').trim();
  if (wanted) {
    if (!distros.includes(wanted)) {
      throw new Error(`TLA_WSL_DISTRO="${wanted}" is not installed; available: ${distros.join(', ')}`);
    }
    wslDistro = wanted;
    wslDistroArgs = ['-d', wanted];
  } else {
    wslDistro = '';
    wslDistroArgs = []; // default WSL distribution -- never hard-code a distro name
  }
  return distros;
}
function wsl(args, opts = {}) {
  return run(WSL_EXE, [...wslDistroArgs, '--', ...args], opts);
}
function toWslPath(p) {
  const r = wsl(['wslpath', '-a', p], { timeout: 15000 });
  const first = String(r.stdout || '').trim().split(/\r?\n/)[0];
  if (r.status === 0 && first) return first;
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(p);
  if (m) return `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, '/')}`;
  return p.replace(/\\/g, '/');
}
function parseJavaVersion(text) {
  const m = /version "([^"]+)"/.exec(text);
  if (!m) return null;
  const v = m[1];
  const parts = v.split(/[._+-]/).map((x) => parseInt(x, 10));
  const major = v.startsWith('1.') ? (parts[1] || 0) : (parts[0] || 0);
  const firstLine = String(text).split(/\r?\n/).find((l) => l.trim().length > 0) || '';
  return { version: v, major, firstLine: firstLine.trim() };
}
function probeLocalJava() {
  const candidates = [];
  if (process.env.TLA_JAVA_HOME) candidates.push(join(process.env.TLA_JAVA_HOME, 'bin', IS_WIN ? 'java.exe' : 'java'));
  candidates.push(IS_WIN ? 'java.exe' : 'java');
  for (const exe of candidates) {
    if (exe.includes('/') || exe.includes('\\') || exe.toLowerCase().endsWith('.exe')) {
      if ((exe.includes('/') || exe.includes('\\')) && !existsSync(exe)) continue;
    }
    const r = run(exe, ['-version'], { timeout: 20000 });
    const parsed = parseJavaVersion(`${r.stderr}\n${r.stdout}`);
    if (parsed) return { ...parsed, exe };
  }
  return null;
}
function probeWslJava() {
  const r = wsl(['bash', '-c', 'java -version'], { timeout: 30000 });
  if (r.error || r.status !== 0) return null;
  const parsed = parseJavaVersion(`${r.stderr}\n${r.stdout}`);
  return parsed;
}

// ---------------------------------------------------------------------------
// Jar fetch (persistent cache, pinned SHA-256)
// ---------------------------------------------------------------------------

function fetchJarWsl() {
  const envParts = [];
  const jarOverride = process.env.TLA2TOOLS_JAR;
  const cacheOverride = process.env.TLA_CACHE_DIR;
  if (jarOverride) envParts.push(`TLA2TOOLS_JAR=${shq(/^[A-Za-z]:[\\/]/.test(jarOverride) ? toWslPath(jarOverride) : jarOverride)}`);
  if (cacheOverride) envParts.push(`TLA_CACHE_DIR=${shq(/^[A-Za-z]:[\\/]/.test(cacheOverride) ? toWslPath(cacheOverride) : cacheOverride)}`);
  if (process.env.TLA2TOOLS_URL) envParts.push(`TLA2TOOLS_URL=${shq(process.env.TLA2TOOLS_URL)}`);
  if (process.env.TLA2TOOLS_MIRROR_URL) envParts.push(`TLA2TOOLS_MIRROR_URL=${shq(process.env.TLA2TOOLS_MIRROR_URL)}`);
  const script = `${envParts.join(' ')}${envParts.length ? ' ' : ''}bash ${shq(toWslPath(join(FORMAL, 'wsl-fetch-tla2tools.sh')))}`;
  log('ensuring pinned tla2tools jar (WSL persistent cache) ...');
  const r = wsl(['bash', '-c', script], { timeout: 30 * 60 * 1000 });
  const out = `${r.stdout || ''}\n${r.stderr || ''}`;
  const m = /JAR_OK (\S+)/.exec(out);
  if (r.status === 0 && m) return { jar: m[1], output: out };
  throw new Error(`WSL jar fetch/verify failed (exit ${r.status}):\n${tail(out, 2500)}`);
}
function fetchJarLocal() {
  const cacheDir = process.env.TLA_CACHE_DIR || join(os.homedir(), '.cache', 'tla2tools');
  const jar = process.env.TLA2TOOLS_JAR || join(cacheDir, LOCK.jar.cacheFile);
  if (fileSha(jar) === PIN_SHA) return { jar, output: 'cache hit' };
  mkdirSync(dirname(jar), { recursive: true });
  const part = `${jar}.part`;
  const urls = [process.env.TLA2TOOLS_URL || LOCK.jar.url];
  urls.push(process.env.TLA2TOOLS_MIRROR_URL || MIRROR_URL);
  for (const url of urls) {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      log(`downloading ${url} (attempt ${attempt}) ...`);
      const curl = IS_WIN ? 'curl.exe' : 'curl';
      const r = run(curl, ['-fL', '--retry', '2', '--retry-delay', '3', '--connect-timeout', '30', '--max-time', '900', '-C', '-', '-o', part, url], { timeout: 20 * 60 * 1000 });
      if (r.status === 0 && fileSha(part) === PIN_SHA) {
        rmSync(jar, { force: true });
        renameSync(part, jar);
        return { jar, output: `downloaded from ${url}` };
      }
      log(`download failed or SHA mismatch (exit ${r.status}); retrying`);
    }
  }
  throw new Error(`could not download a SHA-256-matching tla2tools jar to ${jar}`);
}

// ---------------------------------------------------------------------------
// TLC output parsing / evaluation
// ---------------------------------------------------------------------------

function parseTlc(out) {
  const noError = /No error has been found/.test(out);
  const viol = /Error: Invariant ([A-Za-z0-9_]+) is violated/.exec(out);
  const anyError = /^Error: (.+)$/m.exec(out);
  const parseError = /\*\*\*Parse Error\*\*\*/.test(out) || /Fatal errors while parsing/.test(out);
  const allStates = [...out.matchAll(/([\d,]+) states generated,\s*([\d,]+) distinct states found,\s*([\d,]+) states left on queue/g)];
  const states = allStates.length ? allStates[allStates.length - 1] : null;
  const depthM = /The depth of the complete state graph search is (\d+)/.exec(out);
  const ver = /TLC2 Version ([^\s]+) \(rev: ([^)]+)\)/.exec(out);
  return {
    noError,
    violatedInvariant: viol ? viol[1] : null,
    errorLine: anyError ? anyError[1].trim() : (parseError ? 'TLA+ parse error' : null),
    statesGenerated: states ? Number(states[1].replace(/,/g, '')) : null,
    distinctStates: states ? Number(states[2].replace(/,/g, '')) : null,
    statesLeftOnQueue: states ? Number(states[3].replace(/,/g, '')) : null,
    depth: depthM ? Number(depthM[1]) : null,
    tlcVersion: ver ? `${ver[1]} (rev ${ver[2]})` : null,
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('usage: node scripts/formal.mjs [--only=id1,id2]');
    console.log('  env: TLA_WSL_DISTRO, TLA_JAVA_HOME, TLA2TOOLS_JAR, TLA_CACHE_DIR, TLA2TOOLS_URL,');
    console.log('       TLA_WORKERS (default 2), TLA_TIMEOUT_MS (default 300000)');
    return 0;
  }
  const onlyArg = argv.find((a) => a.startsWith('--only='));
  const only = onlyArg ? onlyArg.slice('--only='.length).split(',').map((s) => s.trim()).filter(Boolean) : null;

  mkdirSync(OUT, { recursive: true });
  const summaryPath = join(OUT, 'summary.json');
  const generatedAt = new Date().toISOString();
  const selectedPositive = EXPECT.positive.filter((e) => !only || only.includes(e.id));
  const selectedNegative = EXPECT.negative.filter((e) => !only || only.includes(e.id));
  if (only && selectedPositive.length + selectedNegative.length === 0) {
    log(`--only did not match any control id; known ids: ${[...EXPECT.positive, ...EXPECT.negative].map((e) => e.id).join(', ')}`);
    return 2;
  }

  // ---- 1. choose execution mode ------------------------------------------------
  let mode = null;
  let localJava = null;
  let jar = null;
  let jarSha256 = null;
  let javaVersion = null;
  let formalWsl = null;
  let javaExe = null;
  let wslOnly = false;
  let fetchOutput = '';
  try {
    const forceWsl = process.env.TLA_FORCE_WSL === '1';
    localJava = forceWsl ? null : probeLocalJava();
    if (localJava && localJava.major >= 11) {
      mode = 'local';
      javaExe = localJava.exe;
      javaVersion = localJava.firstLine;
      log(`Java: ${localJava.version} (${localJava.exe}) -> local TLC`);
    } else {
      if (IS_WIN) {
        const distros = setupWsl();
        wslOnly = true;
        log(`Local Java is ${localJava ? localJava.version + ' (< 11)' : 'not found'}; using WSL default distribution${wslDistro ? ` (${wslDistro})` : ''} [${distros.join(', ')}]`);
        const wj = probeWslJava();
        if (!wj) throw new Error('No Java found in WSL (install OpenJDK 11+ or set TLA_WSL_DISTRO / TLA_JAVA_HOME)');
        if (wj.major < 11) throw new Error(`WSL Java is ${wj.version} (< 11); install OpenJDK 11+`);
        log(`WSL Java: ${wj.firstLine}`);
        javaVersion = wj.firstLine;
        formalWsl = toWslPath(FORMAL);
        mode = 'wsl';
      } else {
        throw new Error(`Java >= 11 is required (found: ${localJava ? localJava.version : 'none'}); set TLA_JAVA_HOME`);
      }
    }

    // ---- 2. fetch / verify pinned jar -------------------------------------------
    if (mode === 'wsl') {
      const f = fetchJarWsl();
      jar = f.jar;
      fetchOutput = f.output;
      const shaRes = wsl(['sha256sum', jar], { timeout: 30000 });
      const sm = /^([0-9a-f]{64})\s/.exec(String(shaRes.stdout || '').trim());
      jarSha256 = sm ? sm[1] : null;
    } else {
      const f = fetchJarLocal();
      jar = f.jar;
      fetchOutput = f.output;
      jarSha256 = fileSha(jar);
    }
    if (jarSha256 !== PIN_SHA) {
      throw new Error(`jar SHA-256 mismatch: got ${jarSha256}, expected ${PIN_SHA} (${jar})`);
    }
    log(`jar OK: ${jar} sha256=${jarSha256}`);

    // ---- 3. run TLC for each control --------------------------------------------
    const runOne = (entry, kind) => {
      const tla = join(FORMAL, entry.tla);
      const cfg = join(FORMAL, entry.cfg);
      const logPath = join(OUT, `${entry.id}.log`);
      const started = Date.now();
      let res = null;
      let meta = null;
      let timedOut = false;
      if (mode === 'wsl') {
        const mk = wsl(['bash', '-c', 'mkdir -p "$HOME/.cache/tla2tools/meta" && mktemp -d "$HOME/.cache/tla2tools/meta/run.XXXXXX"'], { timeout: 30000 });
        meta = String(mk.stdout || '').trim().split(/\r?\n/).pop();
        if (!meta || !meta.includes('/.cache/tla2tools/meta/')) {
          throw new Error(`could not create WSL metadir: ${tail(mk.stderr || mk.stdout, 500)}`);
        }
        // Embed shell-quoted paths directly (wsl.exe argument forwarding through
        // `bash -c script args...` is not reliable for positional parameters here).
        const script = `cd ${shq(formalWsl)} && exec java -cp ${shq(jar)} tlc2.TLC -workers ${shq(WORKERS)} -noGenerateSpecTE -cleanup -metadir ${shq(meta)} -config ${shq(toWslPath(cfg))} ${shq(toWslPath(tla))}`;
        res = wsl(['bash', '-c', script], { timeout: TIMEOUT_MS });
      } else {
        meta = mkdtempSync(join(os.tmpdir(), 'tlc-meta-'));
        res = run(javaExe, ['-cp', jar, 'tlc2.TLC', '-workers', WORKERS, '-noGenerateSpecTE', '-cleanup', '-metadir', meta, '-config', cfg, tla], { cwd: FORMAL, timeout: TIMEOUT_MS });
      }
      const durationMs = Date.now() - started;
      timedOut = Boolean(res && (res.signal || (res.error && res.error.code === 'ETIMEDOUT')));
      const output = `${res?.stdout || ''}${res?.stderr || ''}${timedOut ? `\n[formal] TIMEOUT after ${TIMEOUT_MS} ms; TLC killed\n` : ''}`;
      // Best-effort metadir cleanup (outside the repository).
      try {
        if (mode === 'wsl' && meta) wsl(['rm', '-rf', meta], { timeout: 30000 });
        else if (meta) rmSync(meta, { recursive: true, force: true });
      } catch { /* ignore cleanup failure */ }
      const parsed = parseTlc(output);
      const exitCode = res && typeof res.status === 'number' ? res.status : null;
      writeFileSync(
        logPath,
        [
          `# control: ${entry.id} (${kind})`,
          `# tla: ${entry.tla}`,
          `# cfg: ${entry.cfg}`,
          `# mode: ${mode}${mode === 'wsl' ? ` (WSL default${wslDistro ? `, distro ${wslDistro}` : ''})` : ''}`,
          `# command: java -cp <jar> tlc2.TLC -workers ${WORKERS} -noGenerateSpecTE -cleanup -metadir <temp> -config ${entry.cfg} ${entry.tla}`,
          `# jar sha256: ${jarSha256}`,
          `# exit code: ${exitCode}${timedOut ? ' (timed out)' : ''}`,
          `# duration ms: ${durationMs}`,
          '',
          output,
        ].join('\n'),
        'utf8',
      );

      let status;
      if (kind === 'positive') {
        status = (exitCode === 0 && parsed.noError && parsed.violatedInvariant === null && !timedOut) ? 'passed' : 'failed';
      } else {
        const expectedInvariants = entry.invariants || [];
        if (exitCode !== 0 && !timedOut && parsed.violatedInvariant && expectedInvariants.includes(parsed.violatedInvariant)) {
          status = 'failed-as-expected';
        } else if (exitCode === 0 && parsed.noError) {
          status = 'unexpected-pass'; // the injected bug was not caught
        } else {
          status = 'unexpected-failure'; // parse error, timeout, or a different invariant
        }
      }

      const result = {
        id: entry.id,
        kind,
        tla: entry.tla,
        cfg: entry.cfg,
        ...(kind === 'negative' ? { bug: entry.bug, tlaId: entry.tlaId } : {}),
        expected: kind === 'positive'
          ? { outcome: 'pass' }
          : { outcome: 'fail', tlaId: entry.tlaId, invariants: entry.invariants },
        ...(kind === 'negative' ? { expectedInvariants: entry.invariants } : {}),
        status,
        exitCode,
        timedOut,
        statesGenerated: parsed.statesGenerated,
        distinctStates: parsed.distinctStates,
        statesLeftOnQueue: parsed.statesLeftOnQueue,
        depth: parsed.depth,
        violatedInvariant: parsed.violatedInvariant,
        errorLine: parsed.errorLine,
        durationMs,
        log: relative(ROOT, logPath).replace(/\\/g, '/'),
      };
      const detail = [
        `exit ${exitCode}`,
        parsed.statesGenerated !== null ? `${parsed.statesGenerated} generated / ${parsed.distinctStates} distinct` : 'no state count',
        parsed.depth !== null ? `depth ${parsed.depth}` : null,
        parsed.violatedInvariant ? `violated ${parsed.violatedInvariant}` : (parsed.errorLine ? `error: ${parsed.errorLine}` : null),
        `${durationMs} ms`,
      ].filter(Boolean).join(', ');
      log(`${entry.id}: ${status} (${detail})`);
      return { result, tlcVersion: parsed.tlcVersion };
    };

    const positive = [];
    const negative = [];
    let tlcVersion = null;
    for (const entry of selectedPositive) {
      const { result, tlcVersion: v } = runOne(entry, 'positive');
      positive.push(result);
      if (!tlcVersion && v) tlcVersion = v;
    }
    for (const entry of selectedNegative) {
      const { result, tlcVersion: v } = runOne(entry, 'negative');
      negative.push(result);
      if (!tlcVersion && v) tlcVersion = v;
    }

    const positivePassed = positive.filter((r) => r.status === 'passed').length;
    const negativeFailedAsExpected = negative.filter((r) => r.status === 'failed-as-expected').length;
    const partial = Boolean(only);
    const ok = positivePassed === positive.length && negativeFailedAsExpected === negative.length;
    const summary = {
      schemaVersion: 1,
      generator: 'scripts/formal.mjs',
      generatedAt,
      ok,
      partial,
      counts: {
        positive: positive.length,
        positivePassed,
        negative: negative.length,
        negativeFailedAsExpected,
      },
      tool: {
        tla2toolsVersion: LOCK.version,
        jarSha256,
        jarSha256Expected: PIN_SHA,
        jarPath: jar,
        tlcVersion,
        javaVersion,
        workers: Number(WORKERS),
        execution: {
          mode,
          wslDistro: mode === 'wsl' ? (wslDistro || 'default') : null,
          platform: process.platform,
          node: process.version,
        },
        jarUrl: process.env.TLA2TOOLS_URL || LOCK.jar.url,
        mirrorUrl: process.env.TLA2TOOLS_MIRROR_URL || MIRROR_URL,
        fetchNote: fetchOutput.split(/\r?\n/).filter((l) => /JAR_|download|attempt|SHA|fallback/.test(l)).slice(-6).join(' | '),
      },
      positive,
      negative,
    };
    writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    log(`summary: ${relative(ROOT, summaryPath).replace(/\\/g, '/')}  ok=${ok}  positive ${positivePassed}/${positive.length} passed, negative ${negativeFailedAsExpected}/${negative.length} failed as expected`);
    if (!ok) {
      for (const r of [...positive, ...negative]) {
        if (r.status === 'failed' || r.status === 'unexpected-pass' || r.status === 'unexpected-failure') {
          log(`  FAIL ${r.id}: status=${r.status} exit=${r.exitCode} violated=${r.violatedInvariant} error=${r.errorLine || '-'} -> ${r.log}`);
        }
      }
    }
    return ok ? 0 : 1;
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    const summary = {
      schemaVersion: 1,
      generator: 'scripts/formal.mjs',
      generatedAt,
      ok: false,
      partial: Boolean(only),
      error: message,
      counts: { positive: 0, positivePassed: 0, negative: 0, negativeFailedAsExpected: 0 },
      tool: {
        tla2toolsVersion: LOCK.version,
        jarSha256,
        jarSha256Expected: PIN_SHA,
        jarPath: jar,
        javaVersion,
        workers: Number(WORKERS),
        execution: { mode, wslDistro: mode === 'wsl' ? (wslDistro || 'default') : null, platform: process.platform, node: process.version },
      },
      positive: [],
      negative: [],
    };
    try {
      writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    } catch { /* ignore */ }
    log(`ERROR: ${message}`);
    return 2;
  }
}

process.exitCode = main();
