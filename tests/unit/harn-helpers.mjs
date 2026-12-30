// Shared helpers for harness tests (harn-*.test.mjs).
// Builds deterministic fixtures in temp dirs. No repo files are modified.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const FIXED_ISO = '2026-12-30T01:00:00.000Z';
export const DIMS = Object.freeze(['structure', 'completeness', 'accuracy', 'language', 'accessibility', 'clarity', 'lookup']);

export function sha256Text(text) { return crypto.createHash('sha256').update(text, 'utf8').digest('hex'); }
export function sha256File(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
export function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
export function readIfExists(file) { try { return fs.existsSync(file) ? readJson(file) : null; } catch { return null; } }
export function clone(value) { return JSON.parse(JSON.stringify(value)); }
export function writeJson(file, value) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8'); }
export function gitHead() { try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch { return null; } }
export function mkTmp(label = 'harn-test-') { return fs.mkdtempSync(path.join(os.tmpdir(), label)); }
export function rmTmp(dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
export const hex64 = (seed) => sha256Text(String(seed));

/* ----------------------------- quality fixtures ---------------------------- */

export function qualityCtx({ baseline = null } = {}) {
  const casesFile = path.join(ROOT, 'harness', 'quality', 'cases.v1.json');
  const thresholdsFile = path.join(ROOT, 'harness', 'thresholds.v0.2.0.json');
  const promptFile = path.join(ROOT, 'harness', 'quality', 'judge-prompt.v1.md');
  return {
    cases: readJson(casesFile),
    thresholds: readJson(thresholdsFile),
    casesSha256: sha256File(casesFile),
    thresholdsSha256: sha256File(thresholdsFile),
    judgePromptSha256: sha256File(promptFile),
    negManifest: readJson(path.join(ROOT, 'harness', 'quality', 'neg', 'boilerplate', 'manifest.json')),
    baseline,
  };
}

export const HUMAN_SAMPLE_CASES = Object.freeze(['q-01-digest-faithful-md', 'q-06-review-handbook-synthesize-md', 'q-09-ppt2book-faithful-md']);

export function scoresAll(v) { return Object.fromEntries(DIMS.map((d) => [d, v])); }

/**
 * Build default (valid) judge + human docs. All scores 4 → every case passes
 * its rubric threshold (max 4.0) and weighted mean is 4.0.
 */
export function makeQualityDocs({ modelScores = {}, humanScores = {}, boilerplateScores = null, arbitration = [], signoff = null, reviewers = null, humanCaseIds = HUMAN_SAMPLE_CASES, promptSha = null, extraHumanFindings = {}, extraModelFindings = {} } = {}) {
  const cases = readJson(path.join(ROOT, 'harness', 'quality', 'cases.v1.json'));
  const thresholds = readJson(path.join(ROOT, 'harness', 'thresholds.v0.2.0.json'));
  const promptSha256 = promptSha ?? sha256File(path.join(ROOT, 'harness', 'quality', 'judge-prompt.v1.md'));
  const negManifest = readJson(path.join(ROOT, 'harness', 'quality', 'neg', 'boilerplate', 'manifest.json'));
  const artifacts = {};
  for (const c of cases.cases) artifacts[c.id] = { artifactSha256: hex64(`artifact:${c.id}`), proofSummarySha256: hex64(`proof:${c.id}`), path: `harness/quality/artifacts/v0.2.0/${c.id}/` };
  artifacts['neg-boilerplate'] = { artifactSha256: negManifest.artifactSha256, proofSummarySha256: negManifest.proofSummarySha256, path: 'harness/quality/neg/boilerplate/' };
  const judgeDoc = {
    schemaVersion: 1,
    kind: 'materials-workflow/quality-judge-input',
    judge: {
      model: 'test-judge-model', modelVersion: '1.0.0-test', params: { temperature: 0, seed: 0 },
      promptId: 'judge-prompt.v1', promptSha256, independent: true, producer: false,
      sessionId: 'judge-session-test-1', completedAt: FIXED_ISO,
    },
    artifacts,
    results: cases.cases.map((c) => ({
      caseId: c.id,
      scores: { ...scoresAll(4), ...(modelScores[c.id] ?? {}) },
      blockingFindings: extraModelFindings[c.id] ?? [],
      evidence: { artifactSha256: artifacts[c.id].artifactSha256, proofSummarySha256: artifacts[c.id].proofSummarySha256 },
      notes: 'test fixture',
    })),
    negControls: {
      boilerplate: {
        caseId: 'neg-boilerplate',
        scores: boilerplateScores ?? { structure: 2, completeness: 2, accuracy: 1, language: 4, accessibility: 2, clarity: 3, lookup: 2 },
        blockingFindings: [{ id: 'NEG-1', severity: 'blocking', description: '套话空壳，无来源依据与具体内容', resolved: false }],
        notes: 'negative control',
      },
    },
  };
  const humanDoc = {
    schemaVersion: 1,
    kind: 'materials-workflow/quality-human-review',
    reviewers: reviewers ?? [{ id: 'rev-1', name: 'Test Maintainer', role: 'maintainer', signedAt: FIXED_ISO }],
    samples: humanCaseIds.map((caseId) => ({
      caseId,
      reviewer: 'rev-1',
      blind: true,
      scoredAt: FIXED_ISO,
      scores: { ...scoresAll(4), ...(humanScores[caseId] ?? {}) },
      blockingFindings: extraHumanFindings[caseId] ?? [],
      notes: 'blind human fixture',
    })),
    arbitration,
    signoff: signoff ?? { signedBy: 'Test Maintainer', signedAt: FIXED_ISO, statement: '测试夹具：已盲评抽样交付物并核对分数与分差。' },
  };
  return { judgeDoc, humanDoc };
}

/* ------------------------------ release fixture ---------------------------- */

/** A full, *fabricated-for-test-only* evidence root that satisfies every gate. */
export async function buildReleaseFixture({ nlResult, qualityResult, freezeBaselines = true }) {
  const wj = writeJson;
  const { freezeNlBaseline, freezeQualityBaseline } = await import('../../scripts/harness-freeze.mjs');
  const tmp = mkTmp('harn-gate-');
  const version = '0.2.0';
  const resultsDir = path.join(tmp, 'harness', 'results', `v${version}`);
  fs.mkdirSync(resultsDir, { recursive: true });

  // NL result + frozen baseline
  const nlPath = path.join(resultsDir, 'nl.json');
  wj(nlPath, nlResult);
  if (freezeBaselines) {
    const nlFreeze = await freezeNlBaseline({ root: ROOT, resultPath: nlPath, outPath: path.join(tmp, 'harness', 'baselines', `nl.v${version}.json`) });
    if (!nlFreeze.ok) throw new Error(`fixture NL freeze failed: ${nlFreeze.message}`);
  }

  // Quality result + frozen baseline
  const qPath = path.join(resultsDir, 'quality.json');
  wj(qPath, qualityResult);
  if (freezeBaselines) {
    const qFreeze = freezeQualityBaseline({ root: ROOT, resultPath: qPath, outPath: path.join(tmp, 'harness', 'baselines', `quality.v${version}.json`) });
    if (!qFreeze.ok) throw new Error(`fixture quality freeze failed: ${qFreeze.message}`);
  }

  // tests evidence
  wj(path.join(resultsDir, 'tests.json'), {
    schemaVersion: 1, kind: 'materials-workflow/test-evidence', version, generatedAt: new Date().toISOString(), command: 'npm test',
    exitCode: 0, head: gitHead(), node: process.version, platform: process.platform,
    totals: { tests: 100, pass: 100, fail: 0, skipped: 0, todo: 0, durationMs: 1234 },
    failed: [], skipped: [], realToolSkipped: [], skippedCount: 0, tail: ['# tests 100', '# pass 100', '# fail 0'],
  });

  // formal summary: a self-contained *fixture* (formal/out is gitignored, so tests must not depend on a
  // previous local TLC run). Shape matches scripts/formal.mjs summary.json; the real gate run reads the
  // actual TLC output from formal/out/summary.json.
  const formalDir = path.join(tmp, 'formal', 'out');
  fs.mkdirSync(formalDir, { recursive: true });
  const jar = 'a'.repeat(64);
  const formalSummary = {
    schemaVersion: 1, generator: 'harness-test-fixture', generatedAt: FIXED_ISO, ok: true, partial: false,
    counts: { positive: 2, positivePassed: 2, negative: 3, negativeFailedAsExpected: 3 },
    tool: { tla2toolsVersion: '1.8.0', jarSha256: jar, jarSha256Expected: jar, tlcVersion: 'fixture', javaVersion: 'fixture' },
    positive: [
      { id: 'StageMachine', kind: 'positive', status: 'passed', exitCode: 0, violatedInvariant: null, expected: { outcome: 'pass' } },
      { id: 'ConcurrentCommit', kind: 'positive', status: 'passed', exitCode: 0, violatedInvariant: null, expected: { outcome: 'pass' } },
    ],
    negative: [
      { id: 'neg-skip-gate', kind: 'negative', status: 'failed-as-expected', exitCode: 12, violatedInvariant: 'TLA02_GateBeforeAdvance', expected: { outcome: 'fail', invariants: ['TLA02_GateBeforeAdvance', 'TLA02_DoneWorkStagesPassedGate'] } },
      { id: 'neg-no-cas', kind: 'negative', status: 'failed-as-expected', exitCode: 12, violatedInvariant: 'TLA04_AtMostOneCommitPerRevision', expected: { outcome: 'fail', invariants: ['TLA04_AtMostOneCommitPerRevision', 'TLA04_NoDoubleAdvance'] } },
      { id: 'neg-ttl-breaks-live', kind: 'negative', status: 'failed-as-expected', exitCode: 12, violatedInvariant: 'TLA04_LockMutualExclusion', expected: { outcome: 'fail', invariants: ['TLA04_LockMutualExclusion', 'TLA04_InCSOwnsLock', 'TLA04_InCSAliveValid'] } },
    ],
  };
  wj(path.join(formalDir, 'summary.json'), formalSummary);

  // proof samples + fake CLI (gate-logic fixture only; not repo evidence)
  wj(path.join(resultsDir, 'proof-samples.json'), {
    schemaVersion: 1, kind: 'materials-workflow/proof-samples', version,
    samples: [{
      reqId: 'fixture-run-1', workspace: '.', shallow: { exitCode: 0 }, deep: { exitCode: 0, ok: true },
      tamperDetected: true, reportFromMachineData: true, deliverablesClean: true, publishRecovery: true, reproductionsComplete: true,
    }],
  });
  const fakeCli = path.join(tmp, 'fake-cli.mjs');
  fs.writeFileSync(fakeCli, '// gate-logic fixture: simulates `materials evidence verify` success\nprocess.exit(0);\n', 'utf8');

  // allowed package content (injected pack manifest; not repo evidence)
  const packFiles = ['package.json', 'index.js', 'cordis.patch.yml', 'bin/materials.mjs', 'src/constants.js', 'src/api.js', 'workflows/general-refine.yaml', 'presets/digest-card.yaml', 'rubrics/base-v1.yaml', 'templates/x.md', 'locale/zh.json', 'icon.svg', 'README.md', 'CHANGELOG.md', 'LICENSE', 'docs/DETAIL.md', 'docs/DETAIL.zh.md', 'docs/MIGRATION-0.1-to-0.2.md'];
  const packJson = path.join(tmp, 'pack.json');
  wj(packJson, [{ files: packFiles.map((p) => ({ path: p })) }]);

  // records (fabricated for the passing-gate test only)
  const recordsDir = path.join(resultsDir, 'records');
  const docsDir = path.join(tmp, 'docs', 'reviews');
  fs.mkdirSync(docsDir, { recursive: true });
  for (const f of ['spec-rev4-verification.md', 'core-foundation-review.md', 'release-candidate-review.md', 'install-smoke.md']) fs.writeFileSync(path.join(docsDir, f), `# fixture review ${f}\n`, 'utf8');
  fs.mkdirSync(path.join(tmp, 'docs', 'migrations'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'docs', 'migrations', 'sample.md'), '# fixture migration report\n', 'utf8');
  const signed = { signedBy: 'Fixture Maintainer', signedAt: FIXED_ISO };
  wj(path.join(recordsDir, 'g6.json'), {
    gate: 'G6', status: 'pass', ...signed,
    fixtures: [
      { workflow: 'general-refine', case: 'digest-card', status: 'pass' }, { workflow: 'general-refine', case: 'research-report docx (real office)', status: 'pass' },
      { workflow: 'faithful-reconstruct', case: 'ppt2book real xelatex PDF + real pdftotext', status: 'pass' }, { workflow: 'review-guide', case: 'open-book html', status: 'pass' },
    ],
    realTools: { skipped: 0, passed: 12 }, ocrReal: true, officeReal: true, pdftotextReal: true, latexReal: true,
    gapAndRejectCovered: true, reverifyCovered: true, notSatisfiedAcceptanceCovered: true,
  });
  wj(path.join(recordsDir, 'g7.json'), {
    gate: 'G7', status: 'pass', ...signed, legacyReadOnly: true, idempotent: true, xlsxTxtUnpublished: true, interruptedRecovery: true, oldEvidencePreserved: true,
    migrationReport: { samplePath: 'docs/migrations/sample.md' }, tests: ['mig-01-legacy.test.mjs'],
  });
  wj(path.join(recordsDir, 'g9.json'), {
    gate: 'G9', status: 'pass', ...signed,
    probes: { A1: 'pass', A2: 'pass', A3: 'pass', A5: 'pass', A8: 'pass', A9: 'pass', A10: 'pass' },
    officeToolsPresent: true, noNewPorts: true, noTelemetry: true, cleanProfile: true, commandFlow: true, nlFlow: true, approvalFlow: true,
    rejectAndRepublishCovered: true, installVisible: true, installRecord: 'docs/reviews/install-smoke.md',
  });
  wj(path.join(recordsDir, 'g11.json'), {
    gate: 'G11', status: 'pass', ...signed, docsLinksChecked: true, changelog020: true, migrationDoc: true, traceabilityUpdated: true, roadmapUpdated: true, localeUpdated: true, q09BaselineDriftFixed: true,
    adrsAccepted: ['0005', '0006', '0007', '0008', '0009', '0010'],
  });
  wj(path.join(recordsDir, 'g12.json'), {
    gate: 'G12', status: 'pass', ...signed, unresolvedRisksAccepted: true, riskAcceptanceNote: 'fixture accepted risks',
    reviews: [
      { kind: 'spec-verification', path: 'docs/reviews/spec-rev4-verification.md', reviewer: 'reviewer', result: 'pass' },
      { kind: 'key-pr', path: 'docs/reviews/core-foundation-review.md', reviewer: 'reviewer', result: 'pass' },
      { kind: 'release-candidate', path: 'docs/reviews/release-candidate-review.md', reviewer: 'reviewer', result: 'pass' },
    ],
  });
  wj(path.join(recordsDir, 'g13.json'), {
    gate: 'G13', status: 'pass', ...signed, noNewServiceOrPort: true, noTelemetry: true, noUi: true, noUserLevelSkills: true, yesDoesNotSkipGates: true, builtinIdsReserved: true,
    humanApprovalAssumptionDocumented: true, cutItemsNotRestored: true, staticAuditPerformed: true, auditEvidence: ['fixture static audit'],
  });

  return { root: tmp, packJson, cli: fakeCli, cleanup: () => rmTmp(tmp) };
}
