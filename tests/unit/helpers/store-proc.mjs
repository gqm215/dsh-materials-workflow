/**
 * Child-process helper for storage-core multi-process tests.
 */
import { spawn } from 'node:child_process';

/**
 * Spawn `node <script> ...args` with piped stdio. Returns a small handle:
 *   {child, done, stdout(), stderr()}
 * `done` resolves `{code, signal, stdout, stderr}` when the child closes.
 * The caller must kill/wait the child before the test ends.
 */
export function spawnNode(script, args = [], { env = {}, cwd = process.cwd() } = {}) {
  const child = spawn(process.execPath, [script, ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let out = '';
  let err = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    out += chunk;
  });
  child.stderr.on('data', (chunk) => {
    err += chunk;
  });
  const done = new Promise((resolve) => {
    child.on('close', (code, signal) => resolve({ code, signal, stdout: out, stderr: err }));
    child.on('error', (error) => resolve({ code: -1, signal: null, stdout: out, stderr: `${err}${String(error)}` }));
  });
  return {
    child,
    done,
    stdout: () => out,
    stderr: () => err,
  };
}

/**
 * Wait until a line matching `pattern` appears in the child's stdout.
 * Returns the match; throws with captured output on timeout/exit.
 */
export async function waitForLine(proc, pattern, { timeoutMs = 8000, label = String(pattern) } = {}) {
  const start = Date.now();
  for (;;) {
    const match = pattern.exec(proc.stdout());
    if (match) return match;
    if (Date.now() - start > timeoutMs) {
      throw new Error(
        `timed out waiting for ${label}; stdout=${JSON.stringify(proc.stdout())} stderr=${JSON.stringify(proc.stderr())}`,
      );
    }
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Parse the last `RESULT <json>` line printed by a child helper. */
export function parseResult(stdout) {
  const lines = stdout.split(/\r?\n/).filter((line) => line.startsWith('RESULT '));
  if (lines.length === 0) throw new Error(`no RESULT line in child output: ${JSON.stringify(stdout)}`);
  return JSON.parse(lines[lines.length - 1].slice('RESULT '.length));
}

/** Send a command line to a child's stdin. */
export async function sendLine(child, line) {
  child.stdin.write(`${line}\n`);
}

/** Kill a child and wait for it to exit (best-effort; never throws). */
export async function killChild(proc) {
  if (!proc || !proc.child) return;
  if (proc.child.exitCode === null && proc.child.signalCode === null) {
    try {
      proc.child.kill();
    } catch {
      /* already gone */
    }
  }
  await Promise.race([proc.done, new Promise((resolve) => setTimeout(resolve, 3000))]);
}
