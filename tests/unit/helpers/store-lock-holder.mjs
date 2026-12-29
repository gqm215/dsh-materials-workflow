/**
 * Test helper: hold a lock until told to release, heartbeat, or killed.
 *
 * Usage: node store-lock-holder.mjs <lockDir> [purpose] [heartbeatIntervalMs]
 * stdout: `ACQUIRED <token> <pid>`; then accepts stdin commands:
 *   release | heartbeat | inspect | exit
 */
import readline from 'node:readline';
import { acquireLock, releaseLock, heartbeat } from '../../../src/lock.js';

const lockDir = process.argv[2];
const purpose = process.argv[3] ?? 'holder';
const heartbeatIntervalMs = Number(process.argv[4] ?? '0');

let lease;
try {
  lease = await acquireLock(lockDir, {
    timeoutMs: 8000,
    graceMs: 100,
    purpose,
    heartbeatIntervalMs,
  });
} catch (err) {
  process.stdout.write(`ACQUIRE_ERROR ${err.code ?? 'UNKNOWN'} ${err.message ?? ''}\n`);
  process.exit(1);
}

process.stdout.write(`ACQUIRED ${lease.token} ${lease.pid}\n`);

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const cmd = line.trim();
  void (async () => {
    if (cmd === 'release') {
      try {
        const res = await releaseLock(lease);
        process.stdout.write(`RELEASED ${res.released}\n`);
      } catch (err) {
        process.stdout.write(`RELEASE_ERROR ${err.code ?? 'UNKNOWN'}\n`);
      }
    } else if (cmd === 'heartbeat') {
      try {
        const res = await heartbeat(lease);
        process.stdout.write(`HEARTBEAT ${res.at}\n`);
      } catch (err) {
        process.stdout.write(`HEARTBEAT_ERROR ${err.code ?? 'UNKNOWN'}\n`);
      }
    } else if (cmd === 'inspect') {
      const info = await lease.inspect();
      process.stdout.write(`INSPECT ${JSON.stringify(info)}\n`);
    } else if (cmd === 'exit') {
      process.exit(0);
    }
  })();
});

// Stay alive until killed or told to exit (even if stdin closes).
setInterval(() => {}, 1 << 30);
