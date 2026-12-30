/**
 * Child process for the G8 proof sample: performs the FINAL human-gate approval
 * on a real published E2E run with a crash injected at `after-publish-rename`.
 *
 * The approval answer intentionally has NO `.via:'userQuestions'` marker: this
 * harness process is a test double, not a human. The run must therefore record
 * `humanApproval:'none'` while still rolling forward to a completed publish.
 *
 * usage: node approve-child.mjs <workspace> <runId> <expectedRevision>
 * env: MATERIALS_TEST_FAULT=after-publish-rename (injected by the collector)
 */
import { approveStage } from '../../src/api.js';
import { OWNER } from '../../tests/e2e/helpers.mjs';

const [ws, runId, rev] = process.argv.slice(2);
const askHuman = async () => ({ decision: 'approve', optionId: 'approve', rawAnswer: '批准并继续', note: 'harness proof crash test-double' });

async function main() {
  const res = await approveStage(
    ws,
    { run: runId, stage: 'approval', expectedRevision: Number(rev) },
    askHuman,
    { sessionId: OWNER, agentKind: 'main', source: 'tool' },
    {},
  );
  process.stdout.write(`CHILD_OK approve final ok=${res.ok} revision=${res.revision}\n`);
}

main().then(() => process.exit(0)).catch((err) => {
  process.stderr.write(`CHILD_ERROR ${err?.code ?? 'ERR'} ${err?.message ?? String(err)}\n`);
  process.exit(2);
});
