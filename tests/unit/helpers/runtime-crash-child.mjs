/**
 * Subprocess entry for crash-injection tests (§4.4.4). The parent sets
 * NODE_ENV=test + MATERIALS_TEST_FAULT=<point[:target]>; the process exits 137
 * at the injected point.
 *
 * usage: node runtime-crash-child.mjs <op> <workspace> [arg]
 *   op=start        arg = path to JSON start input
 *   op=approve-final arg = runId (env: EXPECTED_REVISION, REQUEST_ID?, SESSION_ID?)
 *   op=submit       arg = runId (env: STAGE, EXPECTED_REVISION, SUMMARY, REQUEST_ID?)
 */
import { readFile } from 'node:fs/promises';
import { startRun, approveStage, submitStage } from '../../../src/api.js';

const [op, ws, arg] = process.argv.slice(2);
const owner = process.env.SESSION_ID || 'ses-owner-0001';

async function main() {
  if (op === 'start') {
    const input = JSON.parse(await readFile(arg, 'utf8'));
    const res = await startRun(ws, input, { sessionId: owner, agentKind: 'main', source: 'command' }, {});
    process.stdout.write(`CHILD_OK start ${res.runId} replayed=${res.replayed ?? false}\n`);
    return;
  }
  if (op === 'approve-final') {
    const runId = arg;
    // The host marks its channel implementation with `.via`; only an explicit
    // `via:'userQuestions'` counts as human approval (NB-R8/BL-5).
    const askHuman = async () => ({ decision: 'approve', optionId: 'approve', rawAnswer: '批准并继续', note: 'ok' });
    askHuman.via = 'userQuestions';
    const res = await approveStage(
      ws,
      {
        run: runId,
        stage: 'approval',
        expectedRevision: Number(process.env.EXPECTED_REVISION),
        ...(process.env.REQUEST_ID ? { requestId: process.env.REQUEST_ID } : {}),
      },
      askHuman,
      { sessionId: owner, agentKind: 'main', source: 'tool' },
      {},
    );
    process.stdout.write(`CHILD_OK approve-final ok=${res.ok} revision=${res.revision} code=${res.code ?? ''}\n`);
    return;
  }
  if (op === 'submit') {
    const runId = arg;
    const res = await submitStage(
      ws,
      {
        run: runId,
        stage: process.env.STAGE,
        expectedRevision: Number(process.env.EXPECTED_REVISION),
        summary: process.env.SUMMARY || 'crash-test submit',
        ...(process.env.REQUEST_ID ? { requestId: process.env.REQUEST_ID } : {}),
      },
      { sessionId: owner, agentKind: 'main', source: 'tool' },
      {},
    );
    process.stdout.write(`CHILD_OK submit ok=${res.ok} revision=${res.revision} code=${res.code ?? ''}\n`);
    return;
  }
  throw new Error(`unknown op ${op}`);
}

main().then(() => process.exit(0)).catch((err) => {
  process.stderr.write(`CHILD_ERROR ${err?.code ?? 'ERR'} ${err?.message ?? String(err)}\n`);
  process.exit(2);
});
