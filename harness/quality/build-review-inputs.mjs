/**
 * Build the G5 review INPUTS (never scores):
 *   - harness/quality/judge-result.v0.2.0.skeleton.json  (judge template + artifact hashes, all scores null)
 *   - harness/quality/human-review-kit/                  (README + blank human review JSON + 3 sample copies)
 *
 * Reads only committed/indexed artifacts and templates. Writes NO score, NO
 * signature, NO timestamp and NO reviewer name. Never touches
 * harness/results/, judge scores or human scores.
 *
 * Usage: node harness/quality/build-review-inputs.mjs
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const CASES_FILE = path.join(HERE, 'cases.v1.json');
const INDEX_FILE = path.join(HERE, 'artifacts', 'v0.2.0', 'index.json');
const NEG_MANIFEST = path.join(HERE, 'neg', 'boilerplate', 'manifest.json');
const JUDGE_PROMPT = path.join(HERE, 'judge-prompt.v1.md');
const SKELETON = path.join(HERE, 'judge-result.v0.2.0.skeleton.json');
const KIT_DIR = path.join(HERE, 'human-review-kit');

export const HUMAN_SAMPLE_CASES = Object.freeze([
  'q-01-digest-faithful-md',
  'q-06-review-handbook-synthesize-md',
  'q-09-ppt2book-faithful-md',
]);

const DIMENSIONS = ['structure', 'completeness', 'accuracy', 'language', 'accessibility', 'clarity', 'lookup'];

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function nullScores() {
  return Object.fromEntries(DIMENSIONS.map((d) => [d, null]));
}

export async function buildReviewInputs({ root = ROOT, index = null, casesDoc = null, incompleteCases = [] } = {}) {
  const rootDir = path.resolve(root);
  const cases = casesDoc ?? JSON.parse(await readFile(path.join(rootDir, 'harness', 'quality', 'cases.v1.json'), 'utf8'));
  const idx = index ?? JSON.parse(await readFile(path.join(rootDir, 'harness', 'quality', 'artifacts', 'v0.2.0', 'index.json'), 'utf8'));
  const negManifest = JSON.parse(await readFile(path.join(rootDir, 'harness', 'quality', 'neg', 'boilerplate', 'manifest.json'), 'utf8'));
  const promptBytes = await readFile(path.join(rootDir, 'harness', 'quality', 'judge-prompt.v1.md'));
  const promptSha = sha256(promptBytes);
  const caseIds = cases.cases.map((c) => c.id);
  const missing = [...new Set([...incompleteCases, ...caseIds.filter((id) => !idx.cases?.[id])])];

  /* ------------------------- judge skeleton (no scores) ------------------- */
  const artifacts = {};
  const results = [];
  for (const c of cases.cases) {
    const art = idx.cases?.[c.id];
    if (art) {
      artifacts[c.id] = {
        artifactSha256: art.artifactSha256,
        proofSummarySha256: art.proofSummarySha256,
        path: `harness/quality/artifacts/v0.2.0/${c.id}/`,
      };
    } else {
      artifacts[c.id] = { artifactSha256: null, proofSummarySha256: null, path: `harness/quality/artifacts/v0.2.0/${c.id}/` };
    }
    results.push({
      caseId: c.id,
      scores: nullScores(),
      blockingFindings: [],
      evidence: {
        artifactSha256: art?.artifactSha256 ?? null,
        proofSummarySha256: art?.proofSummarySha256 ?? null,
      },
      notes: null,
    });
  }
  // Negative control: hashes from neg/boilerplate/manifest.json (artifactSha256
  // is the manifest value; proofSummarySha256 is the manifest's recorded value
  // — the repo has no standalone neg proof-summary file, noted below).
  const negArtSha = negManifest.artifactSha256 ?? null;
  const negProofSha = negManifest.proofSummarySha256 ?? null;
  artifacts['neg-boilerplate'] = {
    artifactSha256: negArtSha,
    proofSummarySha256: negProofSha,
    path: 'harness/quality/neg/boilerplate/',
  };

  const skeleton = {
    _note: 'REVIEW INPUT SKELETON — NOT A RESULT. artifacts 哈希已按 harness/quality/artifacts/v0.2.0/index.json 与 neg/boilerplate/manifest.json 预填（供评审绑定实际产物）；judge 元数据、results 的 7 维分数、negControls 分数全部为 null，必须由独立评审会话按 harness/quality/judge-prompt.v1.md 真实填写。禁止用脚本补分、手改交付物或伪造模型元数据。verify.mjs 会拒绝空分/模板。',
    _provenance: {
      generatedBy: 'harness/quality/build-review-inputs.mjs',
      casesId: cases.casesId ?? 'cases.v1',
      casesSha256: sha256(await readFile(path.join(rootDir, 'harness', 'quality', 'cases.v1.json'))),
      judgePrompt: 'harness/quality/judge-prompt.v1.md',
      judgePromptSha256: promptSha,
      artifactIndex: 'harness/quality/artifacts/v0.2.0/index.json',
      negManifest: 'harness/quality/neg/boilerplate/manifest.json',
      negProofSummaryNote: negProofSha
        ? 'neg/boilerplate/manifest.json 提供 artifactSha256 与 proofSummarySha256（manifest 记录值），但仓库中没有单独的 neg proof-summary 文件；此处按 manifest 值预填。'
        : 'manifest 未提供 proofSummarySha256；此处留 null，由评审判定负对照时说明。',
      incompleteCases: missing,
    },
    schemaVersion: 1,
    kind: 'materials-workflow/quality-judge-input',
    judge: {
      model: null,
      modelVersion: null,
      params: { temperature: 0, seed: 0 },
      promptId: 'judge-prompt.v1',
      promptSha256: null,
      independent: true,
      producer: false,
      sessionId: null,
      completedAt: null,
    },
    artifacts,
    results,
    negControls: {
      boilerplate: {
        caseId: 'neg-boilerplate',
        scores: nullScores(),
        blockingFindings: [],
        notes: null,
      },
    },
  };
  await writeFile(path.join(rootDir, 'harness', 'quality', 'judge-result.v0.2.0.skeleton.json'), JSON.stringify(skeleton, null, 2) + '\n', 'utf8');

  /* ------------------------------ human kit ------------------------------- */
  const kitDir = path.join(rootDir, 'harness', 'quality', 'human-review-kit');
  const samplesDir = path.join(kitDir, 'samples');
  await rm(samplesDir, { recursive: true, force: true });
  await mkdir(samplesDir, { recursive: true });

  const sampleEntries = [];
  for (const caseId of HUMAN_SAMPLE_CASES) {
    const c = cases.cases.find((x) => x.id === caseId);
    if (!c) throw new Error(`human sample case not in cases.v1: ${caseId}`);
    const art = idx.cases?.[caseId];
    const dir = path.join(samplesDir, caseId);
    await mkdir(dir, { recursive: true });
    if (art) {
      const ext = art.format ?? (c.expectedFormat === 'html' ? 'html' : 'md');
      const artifactAbs = path.join(rootDir, ...art.artifactPath.split('/'));
      const proofAbs = path.join(rootDir, ...art.proofSummaryPath.split('/'));
      const artifactBytes = await readFile(artifactAbs);
      const proofBytes = await readFile(proofAbs);
      await writeFile(path.join(dir, `artifact.${ext}`), artifactBytes);
      await writeFile(path.join(dir, 'proof-summary.md'), proofBytes);
      sampleEntries.push({ caseId: c.id, title: c.title, preset: c.preset, workflow: c.workflow, ext, artifactSha: sha256(artifactBytes), proofSha: sha256(proofBytes), artifactPath: art.artifactPath, proofSummaryPath: art.proofSummaryPath, available: true });
    } else {
      sampleEntries.push({ caseId: c.id, title: c.title, preset: c.preset, workflow: c.workflow, ext: c.expectedFormat, artifactSha: null, proofSha: null, artifactPath: null, proofSummaryPath: null, available: false });
    }
  }

  const blank = {
    _note: '人工盲评表（空白草稿，未评分、未签字、未填时间）。请由真人评审者填写：reviewers[].name / signedAt、samples[].scoredAt / scores / blockingFindings / notes、arbitration[]（若后续与模型分差 >1）、signoff（signedBy/signedAt/statement）。禁止脚本/模型代填分数、姓名、时间或签名。',
    schemaVersion: 1,
    kind: 'materials-workflow/quality-human-review',
    reviewers: [
      { id: 'rev-1', name: null, role: 'maintainer', signedAt: null },
    ],
    samples: sampleEntries.map((s) => ({
      caseId: s.caseId,
      reviewer: 'rev-1',
      blind: true,
      scoredAt: null,
      scores: nullScores(),
      blockingFindings: [],
      notes: null,
    })),
    arbitration: [],
    signoff: {
      signedBy: null,
      signedAt: null,
      statement: null,
    },
  };
  await writeFile(path.join(kitDir, 'human-review.v0.2.0.blank.json'), JSON.stringify(blank, null, 2) + '\n', 'utf8');

  const readme = renderKitReadme({ cases, sampleEntries, promptSha, missing });
  await writeFile(path.join(kitDir, 'README.md'), readme, 'utf8');

  return {
    skeletonPath: 'harness/quality/judge-result.v0.2.0.skeleton.json',
    kitDir: 'harness/quality/human-review-kit',
    readmePath: 'harness/quality/human-review-kit/README.md',
    blankPath: 'harness/quality/human-review-kit/human-review.v0.2.0.blank.json',
    samples: sampleEntries,
    missing,
  };
}

function renderKitReadme({ cases, sampleEntries, promptSha, missing }) {
  const byId = Object.fromEntries(cases.cases.map((c) => [c.id, c]));
  const L = [];
  L.push('# 人工盲评包（human-review-kit，v0.2.0 草稿）');
  L.push('');
  L.push('> **状态：空白草稿。未填写任何分数、姓名、时间或签名，不是评审结果。** 本包供真人评审者独立盲评抽样交付物；模型评审与人工盲评都必须真实发生，脚本不得生成、补全或伪造分数/签名。');
  L.push('');
  L.push('## 1. 抽样（3/10 = 30%，覆盖三类工作流）');
  L.push('');
  L.push('| 用例 | preset | workflow | 抽样理由 | 交付物全文（repo） | 证明摘要（repo） | kit 内副本 |');
  L.push('|---|---|---|---|---|---|---|');
  for (const s of sampleEntries) {
    const c = byId[s.caseId];
    const why = s.caseId === 'q-01-digest-faithful-md'
      ? 'general-refine 流程 + digest-card（严格摘要、references、md）'
      : s.caseId === 'q-06-review-handbook-synthesize-md'
        ? 'review-guide 流程 + review-handbook（复习手册、citationPolicy none、md）'
        : 'faithful-reconstruct 流程 + ppt2book（幻灯片→教材、图片归属、citationPolicy none、md）';
    const artRepo = s.available ? `\`${s.artifactPath}\`` : '（未生成）';
    const proofRepo = s.available ? `\`${s.proofSummaryPath}\`` : '（未生成）';
    L.push(`| \`${s.caseId}\` | ${c.preset} | ${c.workflow} | ${why} | ${artRepo} | ${proofRepo} | [\`samples/${s.caseId}/\`](samples/${s.caseId}/) |`);
  }
  L.push('');
  if (missing.length > 0) {
    L.push(`> ⚠ 当前缺失用例：${missing.map((m) => `\`${m}\``).join('、')}。缺失样本在 \`human-review.v0.2.0.blank.json\` 中仍然保留占位（scores 全 null），请先补齐真实产物再评审。`);
    L.push('');
  }
  L.push('每例的 kit 内副本：`samples/<caseId>/artifact.<md|html>`（与归档交付物同字节）与 `samples/<caseId>/proof-summary.md`（与归档证明摘要同字节，sha256 见 `harness/quality/artifacts/v0.2.0/index.json`）。');
  L.push('');
  L.push('## 2. 如何盲评（先盲评，后对分）');
  L.push('');
  L.push('1. **不要先看模型评审分。** 本包不含任何模型分、人工分或 \`harness/results/\` 结果；请独立打开上面的 artifact 全文与 proof-summary。');
  L.push('2. **对照用例定义**：`harness/quality/cases.v1.json` 中的 `params`、`expectedStructure`、`expectedFormat`、`rubric`（权重/阈值）与 `notes`。评的是**实际交付物 + 证明摘要**，不是作者自述，也不是参考文本。');
  L.push('3. **逐例逐维打分**：7 个维度各给 1–5 的整数（3 为及格线，≤2 即该用例不通过）。打分时先引用交付物中的具体位置/段落作为依据，再落到分数；把问题写入 `blockingFindings`（`severity`: `blocking|major|minor|note`，含 `description`、`resolved`；只有真正阻断交付才标 `blocking`）与 `notes`。');
  L.push('4. **记录时间**：填写 `samples[].scoredAt`（ISO-8601）与 `reviewers[0].signedAt`。**在打分完成前不要**与模型分比较。');
  L.push('5. **之后由维护者汇总**：再把模型评审分与人工分逐维比较；任一维 `|模型−人工| > 1` 必须写入 `arbitration[]`（`caseId`、`dimension|all`、`reason`、`resolvedBy`、`resolvedAt`、`resolution`）；模型-人工均分差 `> 0.5` 触发校准，不得直接过门。');
  L.push('6. **签署**：`signoff.signedBy / signedAt / statement` 必须由真人填写；签名/时间/姓名不得由模型、脚本或他人代填。');
  L.push('');
  L.push('盲评要点：proof-summary 中的审批与独立验证是 E2E test-double（见摘要第 12 节），其中 rubric 5/5 是验证占位值，**不是**本评测评分；请按 7 维 rubric 评价交付物本身，并留意证明摘要是否完整披露来源哈希、覆盖/缺口、未决冲突、验证结论与 acceptanceMet。');
  L.push('');
  L.push('## 3. 7 个维度、含义与评分锚点（引自 `harness/quality/judge-prompt.v1.md`）');
  L.push('');
  L.push('| 维度 | 含义（简） | 1 分 | 3 分 | 5 分 |');
  L.push('|---|---|---|---|---|');
  L.push('| structure 结构严整 | 章节顺序与层次符合预设/参数结构 | 结构混乱/缺章 | 基本完整，少量层级需调 | 完全符合结构与深度/细度声明 |');
  L.push('| completeness 体系完整 | 覆盖全部来源/验收标准/题型；缺口披露 | 严重缺失且未披露 | 大部分覆盖，少量缺口 | 全部覆盖，缺口披露并说明影响 |');
  L.push('| accuracy 内容准确全面 | 事实有来源依据、推断标注、外部补充带 URL+日期 | 多处错误/矛盾 | 少量不准确或推断未标注 | 准确可追溯，推断/示例如实标注 |');
  L.push('| language 语言规范严谨 | 术语统一、无病句 | 术语混乱/病句多 | 基本规范，个别不一致 | 术语统一、行文流畅 |');
  L.push('| accessibility 深入浅出 | 难度匹配 depth、概念有解释与例子 | 堆砌或过度简化 | 基本解释与例子 | 分层讲解、类比恰当 |');
  L.push('| clarity 条分缕析 | 论证分点、可跟随；能直接用于交付目标 | 跳跃堆砌难跟随 | 分点基本清晰 | 层次分明、好读好用 |');
  L.push('| lookup 可检索/可用 | 目录/速查/答题模板/自测等按预设用途可用（开卷资料权重最高） | 无法快速定位 | 基本可查 | 结构索引清晰、即查即用 |');
  L.push('');
  L.push(`提示词文件：\`harness/quality/judge-prompt.v1.md\`（sha256 = \`${promptSha}\`）。硬性规则（逐例 7 维整数、blocking 定义、负对照必须不通过、输出 JSON 等）以该文件为准。`);
  L.push('');
  L.push('## 4. 单例通过与加权规则（三例抽样）');
  L.push('');
  L.push('- 单例 pass：7 维全部 ≥3（任一维 ≤2 即失败）、`weightedAverage ≥ weightedThreshold`、未解决 `blocking` 发现 = 0。');
  L.push('- 引擎按用例 `rubric.weights` 重算加权：`weightedAverage = Σ(分×权重)/Σ权重`（人工评过的用例以人工分为有效分）。');
  L.push('- 阈值：digest-card / open-book 为 4.0；research-report / expand-brief / custom-template / review-handbook / ppt2book 为 3.8。');
  L.push('');
  L.push('| 用例 | 阈值 | structure | completeness | accuracy | language | accessibility | clarity | lookup |');
  L.push('|---|---|---|---|---|---|---|---|---|');
  for (const s of sampleEntries) {
    const r = byId[s.caseId].rubric;
    L.push(`| ${s.caseId} | ${r.weightedThreshold} | ${r.weights.structure} | ${r.weights.completeness} | ${r.weights.accuracy} | ${r.weights.language} | ${r.weights.accessibility} | ${r.weights.clarity} | ${r.weights.lookup} |`);
  }
  L.push('');
  L.push('整套 G5 门禁（供参考，不在本包填写）：`passRate ≥ 0.80`、`meanWeighted ≥ 3.8`、`humanPassRate ≥ 0.80`、`minObservedDimension ≥ 3`、`unresolvedBlocking = 0`、`humanSampleRate ≥ 0.30`、`humanSampleCount ≥ 3`、`modelHumanMeanAbsDiff ≤ 0.5`、`arbitrationRequired = 0`、`boilerplateControlFailed = true`。');
  L.push('');
  L.push('## 5. 填写说明（`human-review.v0.2.0.blank.json`）');
  L.push('');
  L.push('- `reviewers[0]`：把 `name` 填为真实姓名/维护者标识；`role` 为 `maintainer` 或 `independent-reviewer`；`signedAt` 填真实 ISO-8601 时间。');
  L.push('- `samples[]`（3 例，均已列出）：逐例填写 `scores` 的 7 个整数、`scoredAt`；需要时填 `blockingFindings` 与 `notes`；`blind` 必须保持 `true`，`reviewer` 与 `reviewers[]` 对应。');
  L.push('- `arbitration[]`：盲评与模型评审汇总后，若任一维分差 `> 1`，按模板写入 `{caseId, dimension|all, reason, resolvedBy, resolvedAt, resolution?}`；无分差则保持 `[]`。');
  L.push('- `signoff`：`signedBy`、`signedAt`、`statement` 由真人填写；**留空时不要提交/冻结**。');
  L.push('- 不要把分数写进本 README、不要把本 JSON 改名为结果文件；填写后的文件交给维护者，由 `node scripts/harness-quality.mjs run --judge <judge.json> --human <human.json> --out harness/results/v0.2.0/quality.json` 汇总（本生成步骤不写 `harness/results/`）。');
  L.push('');
  L.push('## 6. 签署说明（必须由真人完成）');
  L.push('');
  L.push('- 评审者必须确认：已独立盲评上述 3 例、未在打分前查看模型分、分数与 findings 真实。');
  L.push('- `reviewers[0].name`、`reviewers[0].signedAt`、`samples[].scoredAt`、`signoff.signedBy`、`signoff.signedAt`、`signoff.statement` 全部由真人本人填写；**本包不预填任何姓名、时间、分数或签名**。');
  L.push('- 如由独立评审者评审，请使用其本人身份填写；不得用 AI 代签或伪造签署时间。');
  L.push('');
  L.push('## 7. 文件清单');
  L.push('');
  L.push('- `README.md`（本文件）');
  L.push('- `human-review.v0.2.0.blank.json`（空白盲评表/抽样记录）');
  L.push('- `samples/<caseId>/artifact.<md|html>`（3 例交付物纯文本副本）');
  L.push('- `samples/<caseId>/proof-summary.md`（3 例证明摘要副本）');
  L.push('');
  L.push('相关输入：`harness/quality/judge-result.v0.2.0.skeleton.json`（模型评审输入骨架，所有分数 null）、`harness/quality/judge-prompt.v1.md`、`harness/quality/cases.v1.json`、`harness/quality/artifacts/v0.2.0/index.json`、`harness/quality/artifacts/v0.2.0/GAPS.md`。');
  L.push('');
  L.push('> 生成器：`harness/quality/build-review-inputs.mjs`（由 `generate-artifacts.mjs` 全量运行后调用）。本包是**草稿输入**；模型评审与人工盲评尚未发生。');
  L.push('');
  return L.join('\n');
}

async function main() {
  const res = await buildReviewInputs({ root: ROOT });
  console.log(`skeleton: ${res.skeletonPath}`);
  console.log(`kit: ${res.kitDir} (README, blank JSON, ${res.samples.filter((s) => s.available).length} sample copies)`);
  if (res.missing.length > 0) console.log(`WARNING missing artifacts for: ${res.missing.join(', ')}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(err?.stack ?? err); process.exitCode = 1; });
}

export { sha256 };
