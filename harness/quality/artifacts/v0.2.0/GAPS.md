# G5 交付物生成记录与缺口（artifacts/v0.2.0/GAPS.md）

- generatedAt：2026-12-30T07:24:55.292Z
- commit：`c4f9b83b22f130b440896cebe52b359a4382a48c`
- 结果：10/10 通过
- 全量总耗时：117.3s

## 1. 通过用例

| caseId | runId | artifact | sha256 | proof-summary sha256 | 耗时 |
|---|---|---|---|---|---|
| q-01-digest-faithful-md | digest-card-20261230-92a8 | `harness/quality/artifacts/v0.2.0/q-01-digest-faithful-md/artifact.md` | `dcdda8ac54d603887057a8833f867163cd9be550923c2a6d31d5addcfc75291a` | `907f753ec10972e3d17a0cce4cf3eb7b5a871ce465da483e945ec912d7ab7b6b` | 10.8s |
| q-02-digest-synthesize-html | digest-card-20261230-1257 | `harness/quality/artifacts/v0.2.0/q-02-digest-synthesize-html/artifact.html` | `4fb7e354de7336a0a3ce09c942a02a190a725e485d13255c1a97f91a844c0e7e` | `7215b4ba400b8015c93f57f85d87357de9347110644585b774f7bdab589661cf` | 11.7s |
| q-03-research-synthesize-md | research-report-20261230-f5ec | `harness/quality/artifacts/v0.2.0/q-03-research-synthesize-md/artifact.md` | `9eec11d9f3ac5d6878842b18136c6538d55c2e1a4d3ac465d55cbc2cf1ff176a` | `ebf21d157ce69d3a3ce022afb98b4e1164deb520a55e2c90e15a29c0d31f24a6` | 12.1s |
| q-04-expand-brief-expand-md | expand-brief-20261230-27c8 | `harness/quality/artifacts/v0.2.0/q-04-expand-brief-expand-md/artifact.md` | `2fa297dc16109b420e61b299c9c4bd09e7bdb9e7b24f29ce16d9cc3a87c10446` | `07e84121898af12f7ceea6af86c553a83497f67a54945e8f6eb00b0a67a5c465` | 12.2s |
| q-05-custom-template-faithful-md | custom-template-20261230-4bbb | `harness/quality/artifacts/v0.2.0/q-05-custom-template-faithful-md/artifact.md` | `5bff5f41c292c4ec8e2a5f88f4335fa4d977428427f70026126195f1b0a451e3` | `fca0813bd6f83652ab366e2869e82218830b1f5e68dd7f56a47dabab6e6a53bc` | 13.2s |
| q-06-review-handbook-synthesize-md | review-handbook-20261230-c7d7 | `harness/quality/artifacts/v0.2.0/q-06-review-handbook-synthesize-md/artifact.md` | `773f708579456b8135570a6f9cd3dbe7e525746749d9693f12c88e1df5f7fc29` | `6fd2cc0c4f412af3ff734293077e1b289fd131a492725b31130c027fb12cecbe` | 10.9s |
| q-07-open-book-default-html | open-book-20261230-f463 | `harness/quality/artifacts/v0.2.0/q-07-open-book-default-html/artifact.html` | `6f5edefee4db2cc79075703886c4688802548582ddf60c957cb52d8931aa4dcd` | `3f348ebaa8b9ce741a009b9d0824d662e8bcd51c9e296a4631d4dec65a826314` | 11.0s |
| q-08-open-book-variant-html | open-book-20261230-0377 | `harness/quality/artifacts/v0.2.0/q-08-open-book-variant-html/artifact.html` | `711677a82bf6d3e68be65efe20c25d16b525bcc82f238e21083d94f95faf7c5c` | `836046fd32c9bc2476372e3188b1f1ca8af6891988d5f98edff68be3935ddfc3` | 10.9s |
| q-09-ppt2book-faithful-md | ppt2book-20261230-5f27 | `harness/quality/artifacts/v0.2.0/q-09-ppt2book-faithful-md/artifact.md` | `dab6dbe71b68329e8f1396057bfce463d59a3188c150f75ccd4a0fb8a2c6a81a` | `9ee5a29bdfcbe46f89d9775fe182826026e62d069f7330c47e4c3c592455f957` | 11.0s（修订重跑） |
| q-10-research-expand-md | research-report-20261230-d19e | `harness/quality/artifacts/v0.2.0/q-10-research-expand-md/artifact.md` | `629710afa9757e72738d3276df06e84891f8ff943520a5a701a2a45c49794e37` | `975e44c939c654a4dc2f4269ffe1683c63c820313a4e712498eb1cf91a05ce78` | 9.9s |

## 2. 未通过 / 被阻塞用例

无。10 个固定用例均真实跑通 start → 需求确认 → extract → corpus → plan+WBS → 计划门 → draft → render（engine Phase 0）→ 独立 verify → final approve → publish → evidence verify，并已归档。

## 3. 生成器用法

```powershell
cd D:\AI_Lab\dsh\plugins\dsh-materials-workflow
node harness/quality/generate-artifacts.mjs                          # 全量 10 例，重建 index/GAPS/评审输入
node harness/quality/generate-artifacts.mjs --cases q-01-digest-faithful-md
node harness/quality/generate-artifacts.mjs --finalize                # 只重建 index 与评审输入（保留既有 GAPS.md）
node harness/quality/build-review-inputs.mjs                          # 只重建 judge 骨架 + 人工盲评包
```

生成器只写 `harness/quality/artifacts/`（以及最终索引/盲评包草稿）与操作系统临时 workspace；不修改 `src/`、`workflows/`、`presets/`、`tests/`、`docs/`，不写 `harness/results/`、judge 分数或 human 分数。

## 4. 如实披露与实现说明（非阻塞）

- **审批**：所有确认门使用现有 E2E 的 test-double（`approveAnswer`，`actor.via=test-double`），证据记录 `humanApproval=none`；不是真人签字。
- **独立验证**：VT 由非 owner 的 E2E verifier/reviewer 会话认领并提交固定 pass 报告（`runIndependentVerification`，model-attested）；rubric 5/5 为 E2E 占位值，**不是** G5 的模型/人工评分。G5 评分留待独立评审与盲评。
- **expand 外部补充**：引擎 Phase 0 当前不从 requirement 读取 `extraReferences`，故生成器把外部补充来源登记在 claims（`label=外部补充`，`sources=[{url, accessedAt, title}]`），并在 draft 的 `## 参考文献` 写入 `[n] 标题（URL，访问日期：YYYY-MM-DD）` 手动条目；Phase 0 保留并重编号这些条目，`final-map.citations` 以 `extra:true`（title=整条文本）映射，而非 `external:true`。URL/accessedAt 真实，正文不出现 URL（externalLinks=forbid），通过 `[n]` 指向文末。若未来 Phase 0 传递 `extraReferences`，可切换为 external 映射。
- **q-09 教材**：按 --format md 走引擎内置 Markdown 退路（G6 覆盖真实 LaTeX/Office）；真实 `.pptx` 由 `buildPptx` 生成，3 张幻灯片 ↔ 3 章、3 张原图经 image-map 原样放置并归档到 `assets/`（sha256 与 original 一致）。**md 渲染器不支持图片语法/原始 HTML，故 deliverable.md 不内嵌位图，仅以文字说明图片归属；A3 的 met 指放置台账/原图哈希校验通过，不是视觉内嵌**（proof-summary 第 12 节已如实披露；首轮模型评审据此将 q-09 判为 blocking，已修订并请独立评审复核）。
- **HTML + references 的排版限制**：q-02 使用 `references` 引用策略并由引擎 `builtin-html` 渲染；引擎把文末参考文献条目输出在同一个 `<p>` 内（条目之间为换行符，浏览器会折叠为空格）。引用编号与条目内容完整、clean/final-map 校验通过，但视觉上不如逐行列表清晰；这是当前 `builtin-html` 的渲染行为，不是手写候选问题，如需逐行排版应由生产代码修复（本任务不改 src）。
- **q-07/q-08 开卷**：q-07 七章 + 四题型（choice/fill/judge/short-answer）；q-08 四章 + 仅 choice/judge，源材料中 fill/short-answer 的 question 单元以 `excluded/out-of-scope`（authority=rule）记录，不纳入成稿。
- **q-04/q-10 外部补充**：每条外部补充标注「外部补充」并带真实 URL 与 accessedAt=2026-12-30；未将外部资料伪装为来源事实。
- **来源夹具**：`sources-md-tiny`、`sources-research`、`sources-expand`、`sources-review`、`sources-openbook` 是在临时 workspace 构造的中文合成素材（每例 5–8 段真实主题内容），`sources-pptx` 为真实 pptx；不写入仓库 fixtures 目录。
- **结构校验**：归档前由生成器断言 `expectedFormat` 与 `expectedStructure` 的每个标题都出现在最终交付物中（md 按 Markdown 标题、html 按 h1–h6 提取），缺一即失败并写入本文件；10 例均通过。
