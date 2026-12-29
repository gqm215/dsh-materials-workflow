# Render layer contract (PR-09 / spec §9.4–§9.7)

入口：`import { ... } from './src/render/index.js'`。仅 Node 内置模块。错误统一抛 `MaterialsError`（`src/errors.js`），`.code` 稳定；本层新增 code 见 `src/render/codes.js`
（`FINAL_MAP_INVALID`、`KEY_CLAIM_LOCATION_MISSING`、`CLEAN_VIOLATION`、`HTML_SINGLE_FILE_VIOLATION`、`RENDER_RECORD_INVALID`、`RENDER_SCAN_EMPTY`、`INVALID_MARKER` 等；
其余 `TEMPLATE_*`、`RENDER_UNSUPPORTED_CONTENT`、`RENDER_NOTES_MISSING`、`LATEX_COMPILE_FAILED`、`RENDER_ADAPTER_UNAVAILABLE`、`TOOLCHAIN_MISSING` 已在 appendix A）。

## 适配器（唯一枚举）

`builtin-md | builtin-html | latex-pdf | office-docx | office-pptx | office-pdf`

`resolveAdapter({format, workflow, workflowId, preset, pdfAdapter})`：
md→`builtin-md`；html→`builtin-html`；docx→`office-docx`；pptx→`office-pptx`；pdf→
`faithful-reconstruct`（`workflow.render.pdf==='latex'` 或 workflowId/preset.workflow 为 faithful-reconstruct）→`latex-pdf`，其余→`office-pdf`。

`expectedFinalMapWriter(adapter)`：`builtin-md/html` → `engine`；`latex-pdf/office-*` → `agent`。

## 模板（`template.js`）

- `snapshotTemplate({name, format, workspaceTemplatesDir?, bundleTemplatesDir?, snapshotDir, snapshotRelBase?})`
  → 解析 `workspace templates/<name>.<ext>` 优先，否则 bundle `templates/<name>.<ext>`；整份覆盖、不回退；
  校验变量白名单（`title content toc audience language presetTitle depth granularity date`）与 HTML 单文件/无脚本；
  写入 `.workflow/templates/<name>.<ext>`，返回 `{found, source:'workspace'|'bundle', sourcePathRel, snapshotRel, snapshotPath, sha256, content}`。
  md/html/tex 缺失 → `TEMPLATE_MISSING`；非法 → `TEMPLATE_INVALID`；docx/pptx 仅 workspace 可选（`{found:false, optional:true}`）。
- `loadTemplateFile` / `validateTemplate` / `validateTemplateVariables` / `validateTemplateName`。
- `replaceTemplateVariables(content, vars, {format,name})`：单趟字面替换；`content`/`toc` 原样插入且不再扫描；
  md 其余变量折叠换行；html 其余变量 `escapeHtml`；tex 原样返回（仅参考骨架，不替换、不强制占位）。
- `templateRecord(snapshot)` → render.json 的 `template:{name,path,sha256,source,sourcePath}`。
- 模板含 `[[mw:` → `TEMPLATE_INVALID`；含 `{% %}`/`<% %>` 逻辑语法 → `TEMPLATE_INVALID`。

## 内置渲染（`builtin.js` / `markdown.js` / `citation.js` / `html.js`）

- `renderMarkdownDocument({draft, template, templateName?, vars, citationPolicy, externalLinks, sources, extraReferences, title})`
  → `{content, body, sidecarText, claims:[{claimId, section, paragraphText}], citations, references, headings, toc, template, strippedMarkers, adapter:'builtin-md'}`。
- `renderHtmlDocument({...same})` → `{content(html), body(markdown), bodyHtml, sidecarText(visible text), headings, toc:{html,markdown}, claims, citations, ...}`；
  输出必须通过 `htmlSingleFileCheck`，否则 `HTML_SINGLE_FILE_VIOLATION`；`title` 等变量 HTML 转义。
- 草稿标记：`[[mw:src/S### #anchor]]` → references: `[n]`（按首次出现编号，相同 source+anchor 复用 n）+ `## 参考文献`；
  none: 删除并清理空白/孤立标点（不改写句子）。`[[mw:claim/C###]]` 始终删除，所在段落去标记后的归一化文本与 section 记入 `claims`。
  `[n]` 引用编号与 `final-map.citations` 一一对应；已存在的 `## 参考文献` 节合并：完全重复条目丢弃，其他条目保留并重编号为 `extra:true` 映射；`extraReferences`（`{url,accessedAt,title?}`）追加为 `source:'external'` 映射（仅列于参考文献，可不出现正文 `[n]`）。
  非法/未知 `[[mw:…]]` → `INVALID_MARKER`。
- Markdown 子集：ATX 标题、段落、无序/有序列表、管道表、围栏代码、引用块、分隔线、行内粗体/斜体/代码/链接。
  **不支持**原始 HTML、图片语法、`$$`/`\[` 数学块 → `RENDER_UNSUPPORTED_CONTENT`（`details:{line,construct,snippet}`）；行内代码与围栏内文本豁免。
- TOC：md 列表 / html `<ul class="toc">`（h1–h3，排除 `参考文献/参考来源` 标题）；html 标题 `id="sec-<n>"`。
- `htmlVisibleText(html)`：去 script/style/注释，块级边界→空行，`<title>` 前置；html 侧车即此文本。
- `scanHtmlSelfContained(html)` / `htmlSingleFileCheck(html)`：`<script>`（内联/src）、`on*=`、`javascript:`、`<iframe>/<object>/<embed>/<video>/<audio>/<source>/<form>/<base>/<link>`、`<meta http-equiv=refresh>`、外部/相对 `<img src>`、`srcset`、`srcdoc`、`@import`、非 data CSS `url()`、外部 `<a href>`（允许并记入 `scope.externalLinks`）；data URI 图片与内联 `<style>` 允许。

## final-map（`final-map.js`）

schema（B-05 / §9.7.2，`kind:'materials-workflow/final-map'`）：
`{schemaVersion:2, runId, writer:'engine'|'agent', adapter, candidate:{file,sha256}, claims:[{claimId,section,location:{kind,section,paragraphIndex?,paragraphSha256?,excerpt}}], acceptance:[{id,section,location:{kind,excerpt}}], citations:[...]}`。

- `buildMapForRender({render, runId, candidateFile, traceability, acceptanceExcerpts?})`：仅 builtin-md/html；engine 写；
  从已渲染候选/侧车定位 claim 段落（html 用可见文本），`excerpt` 为候选段落归一化后前 120 字符，`paragraphSha256` 为整段归一化哈希；段落 <16 字符或无法定位 → 抛 `KEY_CLAIM_LOCATION_MISSING`；`acceptance` 由最终追踪矩阵 A# 生成（excerpt 取 `acceptanceExcerpts` / `row.final.excerpt` / 章节后一段）。
- `buildEngineFinalMap({...})`：底层构建器（可由运行时直接调用）。
- `validateFinalMap({finalMap, adapter, candidate, sidecarText, keyClaims?, acceptanceIds?, traceability?, claims?, expectedWriter?, citationPolicy, headings?, runId?})`
  → `{ok, scope:{adapter,writer,claims,keyClaims,acceptance,citations}, failures:[{code,detail}]}`。
  - writer 必须为 engine（builtin）或 agent（latex/office）；`candidate.file/sha256` 与实际一致；`runId` 一致。
  - 关键结论（`keyClaims` 或由 `claims.key:true` ∪ acceptance 行 `evidence[type=claim]` 推导）恰一条；claims 重复/缺失/多余都失败；`excerpt` 归一化长度 ≥16（`MIN_CLAIM_EXCERPT_CHARS`）且为侧车归一化文本子串；`section` 非空且存在（侧车 Markdown 标题 ∪ `headings` ∪ 追踪 `final.location`）；`section` 与追踪 `final.location` 一致（A# 行 / 引用该 claim 的行）。
  - `acceptance` 覆盖全部 A#（`acceptanceIds` 或追踪推导），`excerpt` 非空且在侧车中；`section` 存在且与追踪一致。
  - `citations` 与策略一致：none 时必须空；references 时每个正文 `[n]` 有映射、每个非 extra/external 映射在正文出现、参考文献条目 [n] 与映射一一对应、external 映射有 `https?://` URL 与 `accessedAt` 且条目含 URL 与日期。
- `assertFinalMapValid(args)`：失败抛首个 failure code（`FINAL_MAP_INVALID` / `KEY_CLAIM_LOCATION_MISSING`）。
- `deriveKeyClaims({claims, traceability})` / `deriveAcceptanceIds(traceability)` 供引擎复用。

## clean（`clean.js`）

- `scanClean({text, raw?, scanned, policy, externalLinks, manifest?, finalMap?, sidecarSource?, artifactSha256?})`
  → `{ok, hits:[{rule,where,sample}], failures, scope:{scanned,chars,sidecarSource,artifactSha256?,rules,hits,policy,externalLinks,citations,references,dangling}}`；
  空文本 → `CLEAN_SCAN_EMPTY`（不空泛通过）。
- 禁止语法（§9.7.3）：`INTERNAL_MARKER`（`[[mw:…]]`）、`LEGACY_ANCHOR`（`[S### · …]`）、`CLAIMS_FILE`、`MATERIALS_TOOL`（`materials_*`/`material_*`）、`STATUS_BRACKET`、`STATUS_PAREN`、`STATUS_FIELD`、`LABEL_TAG`、`CLAIM_ID`、`CHECK_TAG`、`SOURCE_ANCHOR`（`[S###]`）、`SOURCE_ANCHOR_BARE`（裸 `S###`）。
  普通词（失败/存疑/单源/示例/原文事实/模型推断/提取失败…）不在语法形式内不命中。
- none：`CITATION_INLINE`（`[n]`，有序列表 `1.` 不算）、`REFERENCES_HEADING`（`## 参考文献/参考来源` 或纯文本行）、`SOURCE_FILENAME_LIST`（manifest basename 仅在引用上下文：refs 节 / `来源:` 等行 / `[n]` 行 / 同行 ≥2 个）；`externalLinks:'forbid'` 时正文 `EXTERNAL_URL`；`allow` 时普通 URL 放行，但仍禁 `[n]`/参考文献节/来源锚点。
- references：`CITATION_UNMAPPED`、`CITATION_UNUSED`（extra/external 列表项豁免）、`REFERENCE_MISSING/EXTRA/DUPLICATE/COUNT_MISMATCH`、`EXTERNAL_REF_URL_MISSING`、`EXTERNAL_ACCESSED_AT_MISSING`；`forbid` 时正文 URL `EXTERNAL_URL`（参考文献条目中的 external URL 仅在映射带 accessedAt 时允许）；`[S###]`/旧锚点始终禁止。
- `cleanArtifact({format, artifact?, text?, sidecarText?, texSource?, policy, externalLinks, manifest?, finalMap?, sidecarSource?, artifactSha256?})`：
  md=候选文本；html=可见文本 + 原始 HTML（属性/注释/`<a href>`）；docx/pptx=内置解包提取（含表格/页眉页脚/脚注/批注/备注；无法解包或空文本 → `CLEAN_SCAN_EMPTY`）；pdf=侧车 +（可选的）.tex 双扫（tex 注释无豁免）；tex=源本身。
- `validateCitationPolicy({policy, sidecarText, finalMap, manifest?, externalLinks?})` → `{ok, scope:{policy,citations,references,dangling}, hits, failures}`（仅引用结构规则）。
- `scanDocxCandidate` / `scanPptxCandidate` / `scanHtmlArtifact` / `scanMdArtifact` / `scanTexCandidate` 便捷包装。
- 说明：`html-single-file` 是独立检查（`htmlSingleFileCheck`），`clean-deliverable` 的 html 扫描聚焦可见文本+资源中的禁项/URL。

## 侧车 / render-notes / render.json（`record.js`、`office.js`、`latex.js`）

- 侧车：`sidecarFromMarkdown`（candidate 文本）、`sidecarFromHtml`（可见文本）、`sidecarFromOfficeCandidate({format,bytes})`（内置解包提取文本，失败抛 `RENDER_SCAN_EMPTY`）、`sidecarFromTexSource`（`tex-source`）、`sidecarFromPdfText`（`pdf-text`）、`sidecarFromSkillPdf`（`skill-pdf`）、`choosePdfSidecar({pdfAdapter,pdftotextText,texSource,skillPdfText})`（优先级 pdftotext > office skill-pdf / latex tex-source）。
- `validateRenderNotes(notes, {adapter, format?, runDir?, checkFiles?, templateSnapshotSha256?})`：schemaVersion 2 / kind / adapter 匹配 / tool `{name, command(非空 string|argv), exitCode===0}` / `templateUsed`、`buildLog` 哈希校验；缺失 → `RENDER_NOTES_MISSING`，非法 → `RENDER_RECORD_INVALID`。`latex-pdf` 可选 notes 允许 adapter `latex-pdf`。
- `buildRenderRecord({runId?, adapter, draftSha256, template, candidate:{file,bytes,sha256}, sidecar:{sha256|text,source}, finalMap:{sha256,writer?}, tool, buildLog?, notes?, startedAt, finishedAt})`
  → `kind:'materials-workflow/render-record'`；`candidate.path='50_final/candidate/<file>'`、`sidecar.path='50_final/deliverable.txt'`、`finalMap.path='50_final/final-map.json'`。
- `validateRenderRecord(record, {format?, adapter?, workflow?, workflowId?, pdfAdapter?, expected})`：纯校验；`expected` 含 `{runId?, draftSha256, templateSha256?, candidate:{file,sha256,bytes}, sidecar:{sha256}, finalMap:{sha256,writer?}, buildLogSha256?, notesSha256?}`；
  校验 adapter/format/faithful-pdf→latex、candidate 单文件路径与哈希、sidecar source 合法集、finalMap writer（builtin→engine，其余→agent）、tool.command/exitCode（office/latex 必须 exitCode 0）、template/buildLog/notes 哈希；office 缺 notes → `RENDER_NOTES_MISSING`。
- `validateRenderRecordFiles({runDir, record, format?, adapter?, workflow?, workflowId?, pdfAdapter?, draftSha256?, templateSnapshotSha256?})`：重算磁盘上 draft/candidate/sidecar/final-map/template/buildLog/notes 实际哈希后调用纯校验（Phase A 帮手）。
- `validateAgentRenderArtifacts({adapter, runDir, deliverableFile})` / `validateOfficeArtifacts({runDir, format, deliverableFile, ...})`：读取候选（存在/非空/sha/bytes）、render-notes（office 必需）、final-map（必需，可解析）。
- LaTeX：`buildLatexArgv()` = `['-interaction=nonstopmode','-halt-on-error','-output-directory','50_final/build','50_final/build/textbook.tex']`；`compileLatex({runDir,cwd?,command?,texFile?,outputDirectory?,passes=2,timeoutMs=300000,sourceDateEpoch,env?,spawnImpl?,now?})`
  → 不抛编译失败，返回 `{ok, adapter:'latex-pdf', argv, passes:[{exitCode,timedOut,stdout,stderr}], exitCode, logTail(40 行), buildLog:{path,sha256}, pdfRel, startedAt, finishedAt}` 或 `{ok:false, code:'LATEX_COMPILE_FAILED', reason:'NONZERO_EXIT'|'TIMEOUT'|'SPAWN_FAILED'|'PDF_NOT_PRODUCED'}`；`passes` 顺序执行、失败即停；退出码 0 但无 PDF 仍失败；`SOURCE_DATE_EPOCH` 来自 `sourceDateEpoch(requirement.createdAt)`。`assertLatexCompiled(result)` 抛 `LATEX_COMPILE_FAILED`（hint 含日志尾）；`validateLatexResult({result,pdfBytes})`；`prepareLatexBuild({runDir, template, images})` 复制模板到 `50_final/build/template.tex` 与资产到 `50_final/build/assets/` 并校验图片 sha。
- `texSourceToText(tex)`：确定性 `.tex`→可见文本侧车（去注释/导言区/控制词，保留花括号内容；`\\`→换行）。

## 工具链预检（`toolchain.js`）

- `preflightToolchain({format, workflow?, workflowId?, preset?, presetId?, language='zh-CN', office?, probes?, now?, spawnImpl?, env?})`
  → `{checkedAt, env:{platform,node,dshVersion?}, tools:{xelatex:{found,version,path,ctex,xecjk,smoke,requiredFor,blocking}, tesseract:{found,version,langs,requiredLangs,missingLangs,blocking:false}, pdftotext:{found,version}, office:{status,detail,requiredFor}}, blockers, warnings, ok, requirements:{adapter,format,xelatex,office,fallbackFormats}}`。
  - 阻断：`latex-pdf` 且 `xelatex` 缺失/缺 ctex/缺 xeCJK/中文冒烟未 pass → `TOOLCHAIN_MISSING`（tool=xelatex，hint 含 `--format md`）；office 格式（docx/pptx/office-pdf）且 `office!=='present'`（absent 或 unverified）→ `TOOLCHAIN_MISSING`（tool=office，hint 含可用 `--format md|html`）。
  - 警告（不阻断）：`OCR_LANG_MISSING` / `OCR_TOOLCHAIN_MISSING`、`PDFTOTEXT_MISSING`。`zh-CN`→`chi_sim+eng`；`zh-TW`→`chi_tra`；`en`→`eng`。
  - `probes.xelatex/tesseract/pdftotext/office` 可注入函数（收到 `{runSmoke}`/`{language,requiredLangs}`/`{format,needsOffice}`）或对象；真实探测：`xelatex --version`、`kpsewhich ctex.sty xeCJK.sty`、临时目录 `ctexart` 中文冒烟、`tesseract --version/--list-langs`、`pdftotext -v`；`office` 默认 `unverified`（Host A9 注入或 `MATERIALS_OFFICE_STATUS=present|absent|unverified`）。
- `assertPreflight(preflight)` / `requireToolchain(args)`：有 blocker 抛 `TOOLCHAIN_MISSING`（details.blockers）。
- `capabilityMatrix({format, workflow?, workflowId?, preset?, presetId?})` → `{adapter, format, requires:{xelatex,office}, fallbackFormats, blockingTools}`。
- 真实探测测试：`MATERIALS_REAL_TOOLS=1 node --test tests/unit/fmt-05-toolchain.test.mjs`（默认 skip，不算通过；发布证据要求未跳过）。

## 与规格的已知偏差 / 未实现点

1. Clean 的 `MATERIALS_TOOL` 规则：§9.7.3 写作 `material[s_](?:start|…)`，该正则匹配不到实际工具名 `materials_start`；实现为 `materials?_(?:start|…)`（同时覆盖 `material_*` 与 `materials_*`）。
2. §3.7.2 旧文仍提 final-map 的 `markers`/`strippedMarkers` 字段；按 B-05 后的 §9.7.2「唯一确定协议」实现为 `claims/acceptance/citations/candidate`（无 `markers` 字段）。
3. 已存在参考文献节中无法映射的自定义条目在合并时保留并编号为 `extra:true` 的 citations 映射（不计"未在正文引用"），以保证条目数==映射数且不丢内容。
4. `office-*` 无模板时 render.json 的 `template` 允许为 `null`；`latex-pdf`/builtin 必须为对象。`render-record-valid` 的"模板哈希==启动快照"在 `template` 非空时校验。
5. 测试范围：TEST-FMT-05 的图片策略闸门（`image-placement`/`image-map` 重绘对照）与 TEST-CLEAN-04 的 publish/cleanup 最终目录检查属 gates/runtime/evidence 模块，不在本层；本层覆盖图片提取（sha/bbox/去重）与 clean/final-map 纯模块部分。真实 xelatex E2E 仅通过 `MATERIALS_REAL_TOOLS=1` 预检冒烟与人工实测记录；`compileLatex` 单测用注入 fake spawn，未在单元测试中真实调用 xelatex（实测记录见任务回报）。
6. 未实现 LaTeX 模板自动变量替换（规格：tex 为参考骨架，不强制占位）；未调用 Office（契约校验 + 内置解包侧车/clean 由本层提供，Office 工具调用属 agent/DSH 集成）。
7. `render.json`/`render-notes` 写入文件、模板 start-time 快照复制与 `state.hashes.templatesSnapshot`、guard 拒绝 agent 写 render.json 等编排步骤由 runtime/integration 调用本层函数完成（本层只提供契约构建/校验/snapshot 落盘函数）。
