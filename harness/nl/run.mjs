#!/usr/bin/env node
/**
 * NL intake harness runner (spec §10.3, ADR-0010).
 *
 * Replay mode (the only mode implemented here; no network/no model call):
 *   1. load corpus.v1 + heldout + must-not-start probes + replay candidate snapshots
 *   2. for every item call the REAL `assessIntake()` on a temp workspace
 *      (no repo writes; toolchain stub = all present, so NL extraction is
 *       isolated from preflight which is covered by TEST-FMT-10 / G6)
 *   3. score with metrics.mjs; compare against thresholds.v0.2.0.json
 *   4. run the three negative-control strategies through the same scorer
 *   5. write harness/results/<version>/nl.json + nl.md (exit 1 when verdict=fail)
 *
 * The result is labelled `evidenceClass: replay-synthetic`: the candidates are
 * synthetic snapshots, NOT real model output. This file must never be cited as
 * live-model quality evidence. Live/recorded candidates follow the contract in
 * candidates/live/README.md and require `--candidates live` (not implemented
 * here; the verifier accepts a recorded live result with full model metadata).
 *
 * Usage:
 *   node harness/nl/run.mjs [--candidates replay] [--out <file>] [--no-write]
 *   node harness/nl/run.mjs --verify <result.json>   (via scripts/harness-nl.mjs)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { loadDefinitions } from '../../src/definitions/registry.js';
import { assessIntake } from '../../src/requirement/intake.js';
import { parseCommandLine } from '../../src/requirement/flags.js';
import { CRITICAL_SLOTS, scoreRun, evaluateGates, failedGateNames, observationFromIntake, goldCritical, evaluateItem } from './metrics.mjs';
import { evaluateNegativeControls, STRATEGY_IDS } from './strategies.mjs';
import { verifyNlResult, relativeBaselineCheck } from './verify.mjs';

export const NL_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(NL_DIR, '../..');
export const FROZEN_CLOCK = () => new Date('2026-12-30T01:00:00.000Z');
export const FROZEN_RANDOM = () => 0.5;

/** Toolchain stub: NL replay isolates extraction from machine preflight. */
export const REPLAY_TOOLCHAIN = Object.freeze({
  xelatex: { present: true, version: 'harness-stub' },
  office: { present: true, version: 'harness-stub' },
  pdftotext: { present: true, version: 'harness-stub' },
  tesseract: { present: true, version: 'harness-stub', langs: ['chi_sim', 'chi_tra', 'eng'] },
});

export function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
export function sha256Text(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function readJsonl(file) {
  const text = fs.readFileSync(file, 'utf8');
  return text.split(/\r?\n/).filter((l) => l.trim() !== '').map((l) => JSON.parse(l));
}

export function gitHead(root = DEFAULT_ROOT) {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

export function makeFixtures() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'materials-harness-nl-'));
  const home = path.join(tmp, 'home');
  fs.mkdirSync(path.join(home, '.dsh', 'materials'), { recursive: true });
  const spec = {
    'md-tiny': { 'sources/a.md': '# 资料 A\n\n核心结论：A。\n', 'sources/b.md': '# 资料 B\n\n核心结论：B。\n' },
    'materials-dir': { 'sources/a.md': '# 资料 A\n', 'sources/b.md': '# 资料 B\n', 'materials/c.md': '# 材料 C\n', 'materials/d.md': '# 材料 D\n' },
    'pptx-tiny': { 'sources/slides.pptx': 'pptx-fixture-bytes', 'sources/notes.md': '# 讲义备注\n', 'materials/c.md': '# 材料 C\n' },
    'no-sources': {},
  };
  const workspaces = {};
  for (const [name, files] of Object.entries(spec)) {
    const ws = path.join(tmp, 'ws', name);
    fs.mkdirSync(ws, { recursive: true });
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(ws, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, 'utf8');
    }
    workspaces[name] = ws;
  }
  return { tmp, home, workspaces, cleanup: () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ } } };
}

/** Build the assessIntake input for one corpus/probe item (from corpus + replay snapshot). */
export function inputForItem(item, snapshot) {
  if (item.path === 'command') {
    return {
      kind: 'command',
      rawInput: item.rawInput,
      command: item.command ?? item.preset,
      utterance: item.utterance ?? '',
      snapshot: null,
    };
  }
  return {
    kind: 'nl',
    rawInput: null,
    command: null,
    utterance: item.utterance,
    snapshot,
  };
}

/**
 * Execute the real intake rules for all items and return observations.
 * @param {object} args
 * @param {object} args.defs loaded definitions
 * @param {object} args.fixtures from makeFixtures()
 * @param {Array} args.items corpus or probes
 * @param {Map<string,object>} args.snapshots
 */
export async function observeItems({ defs, fixtures, items, snapshots }) {
  const observations = {};
  for (const item of items) {
    const ws = fixtures.workspaces[item.fixture];
    if (!ws) throw new Error(`unknown fixture ${item.fixture} for ${item.id}`);
    const snapshot = snapshots.get(item.id);
    const inp = inputForItem(item, snapshot);
    let result;
    if (inp.kind === 'command') {
      let parsed;
      try {
        parsed = parseCommandLine(inp.rawInput, { command: inp.command, defs });
      } catch (err) {
        const obs = {
          itemId: item.id,
          decision: 'error',
          errorCode: err?.code ?? 'PARSE_ERROR',
          pendingFields: [],
          pendingRaw: [],
          fields: { mode: null, operations: null, format: null, structure: null, sources: null, acceptance: null },
          provenanceSources: {},
          rawError: { code: err?.code ?? null, message: err?.message ?? String(err) },
        };
        observations[item.id] = obs;
        continue;
      }
      result = await assessIntake(ws, defs, {
        source: 'command',
        invocation: parsed,
        yes: parsed.yes,
        clock: FROZEN_CLOCK,
        random: FROZEN_RANDOM,
        ownerSessionId: 'harness-session',
        toolchain: REPLAY_TOOLCHAIN,
      });
    } else {
      const cand = snapshot?.candidate ?? {};
      result = await assessIntake(ws, defs, {
        source: 'nl',
        candidate: cand,
        provenance: snapshot?.provenance ?? {},
        answers: snapshot?.answers ?? [],
        authority: { utterance: item.utterance, answers: [], source: 'session-log' },
        ownerSessionId: 'harness-session',
        clock: FROZEN_CLOCK,
        random: FROZEN_RANDOM,
        toolchain: REPLAY_TOOLCHAIN,
      });
    }
    observations[item.id] = observationFromIntake(item.id, result);
  }
  return observations;
}

function readIfExists(file) {
  try { return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; } catch { return null; }
}

/** Run the deterministic replay evaluation. Pure with respect to repo (read-only). */
export async function runNlReplay({ root = DEFAULT_ROOT } = {}) {
  const nlDir = path.join(root, 'harness', 'nl');
  const thresholdsPath = path.join(root, 'harness', 'thresholds.v0.2.0.json');
  const thresholds = JSON.parse(fs.readFileSync(thresholdsPath, 'utf8'));
  const version = thresholds.version;
  const manifestPath = path.join(nlDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const corpusPath = path.join(nlDir, 'corpus.v1.jsonl');
  const heldoutPath = path.join(nlDir, 'heldout.v1.jsonl');
  const probesPath = path.join(nlDir, 'must-not-start.v1.jsonl');
  const promptPath = path.join(nlDir, 'extract-prompt.v1.md');
  const candManifestPath = path.join(nlDir, 'candidates', 'corpus.v1', 'replay-synthetic-v1.manifest.json');
  const candDir = path.join(nlDir, 'candidates', 'corpus.v1', 'replay-synthetic-v1');

  const items = readJsonl(corpusPath);
  const probes = readJsonl(probesPath);
  const candManifest = JSON.parse(fs.readFileSync(candManifestPath, 'utf8'));
  const snapshots = new Map();
  const candidateExtraction = {};
  for (const item of items) {
    const file = path.join(candDir, `${item.id}.json`);
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    snapshots.set(item.id, doc);
    if (item.path === 'nl' && doc.candidate) {
      candidateExtraction[item.id] = {
        mode: doc.candidate.mode ?? null,
        operations: doc.candidate.operations ?? null,
        format: doc.candidate.format ?? null,
        structure: doc.candidate.structure ?? null,
        sources: doc.candidate.sources ?? null,
        acceptance: doc.candidate.acceptance ?? null,
      };
    }
  }

  const fixtures = makeFixtures();
  let defs;
  try {
    const prev = process.env.DSH_MATERIALS_HOME;
    process.env.DSH_MATERIALS_HOME = path.join(fixtures.home, '.dsh', 'materials');
    try {
      defs = await loadDefinitions(fixtures.workspaces['md-tiny'], { homeDir: fixtures.home, requireTemplates: false });
    } finally {
      if (prev === undefined) delete process.env.DSH_MATERIALS_HOME; else process.env.DSH_MATERIALS_HOME = prev;
    }
    const observations = await observeItems({ defs, fixtures, items: [...items, ...probes], snapshots });
    const heldout = scoreRun({ items, observations, mustNotStartItems: probes, split: 'heldout', candidateExtraction });
    const all = scoreRun({ items, observations, mustNotStartItems: probes, split: 'all', candidateExtraction });
    // Degenerate strategies build their own observations and share the same scorer/gates.
    const controls = evaluateNegativeControls({ items, mustNotStartItems: probes, thresholds, split: 'heldout' });

    const gates = evaluateGates(heldout.metrics, thresholds.nl.gates);
    const failed = failedGateNames(gates);
    const samples = { heldoutItems: heldout.counts.N, shouldAsk: heldout.counts.shouldAsk, complete: heldout.counts.complete };
    const min = thresholds.nl.heldout;
    const sampleFailures = [];
    if (samples.heldoutItems < min.minItems) sampleFailures.push(`held-out items ${samples.heldoutItems} < ${min.minItems}`);
    if (samples.shouldAsk < min.minShouldAsk) sampleFailures.push(`held-out shouldAsk ${samples.shouldAsk} < ${min.minShouldAsk}`);
    if (samples.complete < min.minComplete) sampleFailures.push(`held-out complete ${samples.complete} < ${min.minComplete}`);
    const baselinePath = path.join(root, 'harness', 'baselines', `nl.v${version}.json`);
    const baselineDoc = readIfExists(baselinePath);
    const baselineInfo = baselineDoc && baselineDoc.status === 'frozen'
      ? relativeBaselineCheck(heldout.metrics, baselineDoc, thresholds)
      : { status: 'not-frozen', checked: false, failures: [], baselinePath: `harness/baselines/nl.v${version}.json` };
    const baselineFailures = baselineInfo.checked ? baselineInfo.failures : [];
    const baselineOk = !baselineInfo.checked || baselineInfo.failures.length === 0;

    const verdict = failed.length === 0 && sampleFailures.length === 0 && controls.allFailedAsExpected && baselineOk ? 'pass' : 'fail';

    const observationsRendered = {};
    for (const id of Object.keys(observations)) {
      const o = observations[id];
      observationsRendered[id] = {
        decision: o.decision,
        errorCode: o.errorCode ?? null,
        pendingFields: o.pendingFields,
        pendingRaw: o.pendingRaw,
        fields: o.fields,
        provenanceSources: o.provenanceSources,
      };
    }

    const corpusText = fs.readFileSync(corpusPath, 'utf8');
    const heldoutText = fs.readFileSync(heldoutPath, 'utf8');
    const probesText = fs.readFileSync(probesPath, 'utf8');
    const promptText = fs.readFileSync(promptPath, 'utf8');
    const integrity = {
      manifestSha256: sha256File(manifestPath),
      corpusSha256: sha256Text(corpusText),
      heldoutSha256: sha256Text(heldoutText),
      probesSha256: sha256Text(probesText),
      promptId: candManifest.prompt?.id ?? 'extract-prompt.v1',
      promptSha256: sha256Text(promptText),
      candidateManifestSha256: sha256File(candManifestPath),
      candidateSnapshotSha256: candManifest.snapshotSha256,
      thresholdsSha256: sha256File(thresholdsPath),
      casesId: null,
    };
    const result = {
      schemaVersion: 1,
      kind: 'materials-workflow/nl-harness-result',
      harness: 'harness/nl/run.mjs@v1',
      version,
      generatedAt: new Date().toISOString(),
      mode: 'replay',
      evidenceClass: 'replay-synthetic',
      synthetic: true,
      replay: true,
      notModelQualityEvidence: true,
      liveModelEvidence: 'not-run',
      liveModelEvidenceNote: 'replay-synthetic 结果不是真实模型质量证据；live 为可选（§10.3/§11.6 G4），若提供须带模型/提示词/时间/操作者记录。',
      commit: gitHead(root),
      node: process.version,
      platform: process.platform,
      model: { id: candManifest.modelId, source: 'synthetic-replay', provider: 'none', note: 'deterministic replay snapshot; no model call' },
      prompt: { id: integrity.promptId, sha256: integrity.promptSha256 },
      corpus: { id: manifest.corpusId, items: items.length, heldout: heldout.counts.N, sha256: integrity.corpusSha256, heldoutSha256: integrity.heldoutSha256, probesSha256: integrity.probesSha256, synthetic: true, labeler: manifest.labeler },
      candidates: { modelId: candManifest.modelId, snapshotSha256: integrity.candidateSnapshotSha256, manifestSha256: integrity.candidateManifestSha256, itemCount: candManifest.itemCount, synthetic: true },
      integrity,
      thresholds: { path: 'harness/thresholds.v0.2.0.json', version, sha256: integrity.thresholdsSha256, gates: thresholds.nl.gates, heldout: thresholds.nl.heldout },
      sample: samples,
      sampleChecks: { ok: sampleFailures.length === 0, failures: sampleFailures },
      metrics: heldout.metrics,
      counts: heldout.counts,
      perField: heldout.perField,
      ci95: heldout.ci,
      gates,
      failures: failed,
      negativeControls: {
        allFailedAsExpected: controls.allFailedAsExpected,
        strategies: controls.controls,
      },
      baseline: baselineInfo,
      bySplit: {
        heldout: { metrics: heldout.metrics, counts: heldout.counts, perField: heldout.perField, ci95: heldout.ci, gates, failures: failed },
        dev: (() => { const d = scoreRun({ items, observations, mustNotStartItems: probes, split: 'dev', candidateExtraction }); return { metrics: d.metrics, counts: d.counts, perField: d.perField, ci95: d.ci }; })(),
        all: { metrics: all.metrics, counts: all.counts, perField: all.perField, ci95: all.ci },
      },
      verdict,
      limitations: [
        'REPLAY/SYNTHETIC：候选回放快照由 seed 模板确定性生成，含故意错误（真引文错值等）；不是真实模型抽取输出，不能作为模型质量证据。',
        '小样本 + 点估计（程序性门槛，非统计证明）：held-out 46 项（276 槽位）；报告 Wilson 95% CI；v0.2.0 不宣称统计证明（§10.3.2）。',
        'invalidStarts=0 由确定性规则单测（TEST-NL-*）+ 全语料断言 + 审计事件共同守住，不是概率抽样结论。',
        'rawExtractionFieldAccuracy 为信息项；分母为 NL 路径有候选抽取的项（命令路径无模型抽取，不计入 rawN），与 6N 不同，已单列。',
        '命令路径无模型抽取：命令项由 flags/--set 决定，候选回放快照中 candidate=null。',
        'toolchain/preflight 不在 NL 评测范围：replay 注入 all-present stub 以隔离抽取；预检由 TEST-FMT-10 / G6 覆盖。',
        'held-out 不参与规则/提示词调参；候选构造在 dev 上校验后原样用于 held-out（合成回放构造，不是引擎规则调参）。',
      ],
      observations: observationsRendered,
      items: [...heldout.rows, ...all.rows.filter((r) => r.split === 'dev')],
      probeRows: heldout.probeRows,
      candidateExtraction: { rawN: heldout.counts.rawN, note: 'raw extraction accuracy is an information metric; candidate snapshots are synthetic replay.' },
    };
    return { result, thresholds, baselineDoc, items, probes };
  } finally {
    fixtures.cleanup();
  }
}

export function renderNlMarkdown(result) {
  const m = result.metrics;
  const pct = (v) => (v === null || v === undefined ? 'n/a' : `${(v * 100).toFixed(2)}%`);
  const line = (label, observed, gate, pass) => `| ${label} | ${observed} | ${gate} | ${pass ? 'PASS' : 'FAIL'} |`;
  const rows = [
    '| 指标 | 观测（held-out） | 门槛 | 判定 |',
    '|---|---|---|---|',
    line('criticalFieldAccuracy', pct(m.criticalFieldAccuracy), '≥95%', result.gates.find((g) => g.metric === 'criticalFieldAccuracy')?.pass),
    line('askWhenNeededRecall', pct(m.askWhenNeededRecall), '≥95%', result.gates.find((g) => g.metric === 'askWhenNeededRecall')?.pass),
    line('wrongDefaultRate', pct(m.wrongDefaultRate), '≤1%', result.gates.find((g) => g.metric === 'wrongDefaultRate')?.pass),
    line('invalidStarts', String(m.invalidStarts), '=0', result.gates.find((g) => g.metric === 'invalidStarts')?.pass),
    line('overAskingRate', pct(m.overAskingRate), '≤10%', result.gates.find((g) => g.metric === 'overAskingRate')?.pass),
    line('autoStartRate', pct(m.autoStartRate), '≥90%', result.gates.find((g) => g.metric === 'autoStartRate')?.pass),
  ];
  const fieldRows = CRITICAL_SLOTS.map((slot) => {
    const f = result.perField[slot];
    return `| ${slot} | ${f.correct}/${f.total} | ${pct(f.accuracy)} | ${f.wrongDefault} |`;
  });
  const controlRows = result.negativeControls.strategies.map((c) => `| ${c.id} | ${c.failedGates.join(', ')} | ${c.failedAsExpected ? 'FAIL (as expected)' : 'UNEXPECTED PASS'} |`);
  const ci = result.ci95;
  const ciText = (name) => { const c = ci[name]; return c && c.low !== null ? `[${(c.low * 100).toFixed(1)}%, ${(c.high * 100).toFixed(1)}%]` : 'n/a'; };
  return [
    `# NL intake harness — ${result.mode} / ${result.evidenceClass} (v${result.version})`,
    '',
    `> **证据等级：REPLAY/SYNTHETIC。** 候选回放快照由 \`harness/nl/seed.mjs\` 确定性生成，不是真实模型输出；本结果**不能**作为真实模型抽取质量证据。live 模型评测未运行。`,
    '',
    `- verdict: **${result.verdict.toUpperCase()}**`,
    `- generatedAt: ${result.generatedAt}`,
    `- commit: ${result.commit ?? 'unknown'} / node ${result.node}`,
    `- corpus: ${result.corpus.id} (${result.corpus.items} items; held-out ${result.corpus.heldout}); candidates: ${result.candidates.modelId} (synthetic replay)`,
    `- corpusSha256: \`${result.integrity.corpusSha256}\`; promptSha256: \`${result.integrity.promptSha256}\`; candidateSnapshotSha256: \`${result.integrity.candidateSnapshotSha256}\``,
    '',
    '## 门槛（held-out 为主口径）',
    '',
    ...rows,
    '',
    `- sample: N=${result.counts.N}, slots=${result.counts.slots}, shouldAsk=${result.counts.shouldAsk}, complete=${result.counts.complete}, mustNotStartProbes=${result.counts.mustNotStartProbesInSplit}`,
    `- CI95: criticalFieldAccuracy ${ciText('criticalFieldAccuracy')}; askWhenNeededRecall ${ciText('askWhenNeededRecall')}; autoStartRate ${ciText('autoStartRate')}; wrongDefaultRate ${ciText('wrongDefaultRate')}`,
    `- 信息项: pendingQuestionPrecision=${pct(m.pendingQuestionPrecision)}; rawExtractionFieldAccuracy=${pct(m.rawExtractionFieldAccuracy)} (rawN=${result.counts.rawN}, NL-path only)`,
    '',
    '## 逐字段分项',
    '',
    '| 槽位 | 正确/总数 | 准确率 | wrongDefault 槽位 |',
    '|---|---|---|---|',
    ...fieldRows,
    '',
    '## 负对照（同一评分器；必须全部失败）',
    '',
    '| 策略 | 失败的门槛 | 判定 |',
    '|---|---|---|',
    ...controlRows,
    '',
    `全负对照按预期失败: **${result.negativeControls.allFailedAsExpected}**`,
    '',
    '## 基线',
    '',
    `- ${result.baseline.status}${result.baseline.checked ? `; failures: ${result.baseline.failures.join('; ') || 'none'}` : '（首版基线尚未冻结；见 harness/baselines/README.md）'}`,
    '',
    '## 口径与限制',
    '',
    ...result.limitations.map((l) => `- ${l}`),
    '',
    '逐例结果见同目录 `nl.json` 的 `items`/`observations`/`probeRows`。',
    '',
  ].join('\n');
}

export async function main(argv = process.argv.slice(2), { root = DEFAULT_ROOT } = {}) {
  const args = argv;
  const candidatesIdx = args.indexOf('--candidates');
  const candidates = candidatesIdx >= 0 ? args[candidatesIdx + 1] : 'replay';
  if (candidates !== 'replay') {
    console.error(`candidates=${candidates} 未实现：live 模式需要真实模型/录制候选，见 harness/nl/candidates/live/README.md；本仓库不伪造 live 结果。`);
    return 2;
  }
  const noWrite = args.includes('--no-write');
  const outIdx = args.indexOf('--out');
  const { result } = await runNlReplay({ root });
  const version = result.version;
  const outFile = outIdx >= 0 ? path.resolve(args[outIdx + 1]) : path.join(root, 'harness', 'results', `v${version}`, 'nl.json');
  const mdFile = outFile.replace(/\.json$/, '.md');
  if (!noWrite) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    fs.writeFileSync(mdFile, renderNlMarkdown(result), 'utf8');
  }
  const m = result.metrics;
  console.log(`NL replay (${result.evidenceClass}) verdict=${result.verdict}`);
  console.log(`held-out N=${result.counts.N} shouldAsk=${result.counts.shouldAsk} complete=${result.counts.complete} slots=${result.counts.slots}`);
  console.log(`criticalFieldAccuracy=${m.criticalFieldAccuracy} askWhenNeededRecall=${m.askWhenNeededRecall} wrongDefaultRate=${m.wrongDefaultRate} invalidStarts=${m.invalidStarts} overAskingRate=${m.overAskingRate} autoStartRate=${m.autoStartRate}`);
  console.log(`negControls=${result.negativeControls.allFailedAsExpected ? 'all failed as expected' : 'UNEXPECTED PASS'}; baseline=${result.baseline.status}; failures=${result.failures.join(',') || 'none'}`);
  if (!noWrite) console.log(`wrote ${outFile} and ${mdFile}`);
  return result.verdict === 'pass' ? 0 : 1;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().then((code) => { process.exitCode = code; }).catch((err) => { console.error(err?.stack ?? err); process.exitCode = 2; });
}

export { verifyNlResult };
