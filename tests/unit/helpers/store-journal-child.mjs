/**
 * Test helper: run a commit (or begin a journal) in a child process so that
 * MATERIALS_TEST_FAULT crash injection can kill it at a protocol point.
 *
 * Usage: node store-journal-child.mjs <runDir> <mode> [extra]
 *   mode=commit         : read state, commit revision+1 with evidence + idempotency hooks
 *   mode=begin-journal  : beginJournal(runDir, JSON.parse(readFile(extra)))
 * Prints `RESULT <json>` on normal completion; fault points exit 137 with no output.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  beginJournal,
  commit,
  readState,
} from '../../../src/journal.js';
import { writeJsonAtomic } from '../../../src/fsx.js';

const [runDir, mode, extra] = process.argv.slice(2);
const metaDir = path.join(runDir, '.workflow');
const evidenceFile = path.join(metaDir, 'evidence.json');
const idemFile = path.join(metaDir, 'idem.json');

async function makeEvidence(newState) {
  await writeJsonAtomic(evidenceFile, {
    generatedFromRevision: newState.revision,
    runId: newState.runId ?? null,
  });
}

try {
  if (mode === 'commit') {
    const state = await readState(runDir);
    if (!state) throw new Error('missing state');
    const newState = {
      ...state,
      revision: state.revision + 1,
      updatedAt: '2026-12-30T02:00:00.000Z',
      payload: (state.payload ?? 0) + 1,
    };
    const events = [{ type: 'stage/completed', stageId: 'draft', revision: newState.revision }];
    const res = await commit(runDir, {
      newState,
      kind: 'stage',
      events,
      ...(extra ? { txId: extra } : {}),
      rebuildEvidence: makeEvidence,
      idempotency: { requestId: 'req-child' },
      upsertIdempotency: async (st, journal) => {
        await writeJsonAtomic(idemFile, {
          revision: st.revision,
          txId: journal.txId,
          requestId: journal.idempotency?.requestId ?? null,
        });
      },
    });
    process.stdout.write(`RESULT ${JSON.stringify({ ok: true, txId: res.txId, revision: res.state.revision })}\n`);
  } else if (mode === 'begin-journal') {
    const journal = JSON.parse(await readFile(extra, 'utf8'));
    const written = await beginJournal(runDir, journal);
    process.stdout.write(`RESULT ${JSON.stringify({ ok: true, txId: written.txId })}\n`);
  } else {
    throw new Error(`unknown mode: ${mode}`);
  }
} catch (err) {
  process.stdout.write(
    `RESULT ${JSON.stringify({ ok: false, code: err.code ?? null, message: err.message ?? String(err), details: err.details ?? null })}\n`,
  );
  process.exitCode = 1;
}
