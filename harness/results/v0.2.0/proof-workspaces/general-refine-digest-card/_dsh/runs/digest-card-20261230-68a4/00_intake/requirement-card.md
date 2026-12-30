## 需求单

| 字段 | 值 | 来源 |
|---|---|---|
| 运行 | digest-card-20261230-68a4 | — |
| 标题 | 信息熵复习摘要卡（G8 证明样例） | — |
| 流程 / 预设 | general-refine / digest-card | — |
| mode | faithful | — |
| operations | understand, organize, induce, digest | — |
| 来源目录 | sources | — |
| 交付物格式 / 文件 | md / deliverable.md | — |
| 结构 | 核心结论；关键要点；依据与来源；适用边界与待确认 | — |
| 字符/字节下限 | 600 去空白字符 / 512 字节 | — |
| 引用策略 | references | — |
| 验收标准 | A1: 核心结论精炼且每条有来源依据，不新增源外事实；A2: 关键要点覆盖全部验收标准与核心概念；A3: 依据与来源可追溯，引用编号与参考文献一致；A4: 适用边界、待确认事项与来源缺口已明确披露 | — |
| 受众 / 语言 | （通用读者） / zh-CN | — |
| depth / granularity | overview / brief | — |
| 工作目录 | _dsh | — |
| 交付目录 | deliverables/digest-card-20261230-68a4 | — |
| 证明目录 | evidence/digest-card-20261230-68a4 | — |
| 预算 | maxWallMs=7200000; maxSubagents=6; longRunning=false | — |

### 字段来源

- `title`：信息熵复习摘要卡（G8 证明样例）（显式 flag：start input）
- `mode`：faithful（预设：digest-card）
- `operations`：understand；organize；induce；digest（预设：digest-card）
- `deliverable.format`：（预设：digest-card.defaults）
- `deliverable.file`：（预设：digest-card.defaults）
- `deliverable.structure`：（预设：digest-card.defaults）
- `deliverable.structureSource`：（预设：digest-card.defaults）
- `deliverable.minChars`：（预设：digest-card.defaults）
- `deliverable.minBytes`：（预设：digest-card.defaults）
- `deliverable.citationPolicy`：（预设：digest-card.defaults）
- `sources.dirs`：（显式 flag：start input）
- `acceptance`：A1: 核心结论精炼且每条有来源依据，不新增源外事实；A2: 关键要点覆盖全部验收标准与核心概念；A3: 依据与来源可追溯，引用编号与参考文献一致；A4: 适用边界、待确认事项与来源缺口已明确披露（预设：digest-card.defaults）
- `audience`：（空）（预设：digest-card.defaults）
- `language`：zh-CN（预设：digest-card.defaults）
- `depth`：overview（预设：digest-card.defaults）
- `granularity`：brief（预设：digest-card.defaults）
- `directories.work`：（默认：engine default）
- `directories.deliverables`：（默认：engine default）
- `directories.evidence`：（默认：engine default）
- `budget`：{"maxWallMs":7200000,"maxSubagents":6,"longRunning":false}（预设：general-refine.budget）
- `rules`：{"forbiddenPatterns":["claims.jsonl","materials_start","materials_submit","materials_approve","materials_status","materials_revise","materials_resume","materials_task","materials_ledger","materials_verify","【提取失败】","【质量不足】","【提取存疑】","【单源】","【未核实】"],"internalMarkerPatterns":["[[mw:"]}（默认：engine default）
- `template.name`：（预设：digest-card.template）
- `authority`：{"order":"manifest","rule":"earlier-wins"}（预设：general-refine）

### 关键假设

- H1: 来源按 sources.dirs 列出的目录读取；运行开始后来源清单冻结。
- H2: 关键字段来自调用方/预设；非关键字段由预设或引擎默认填充。

### 验收标准

- A1: 核心结论精炼且每条有来源依据，不新增源外事实（verify=deliverable）
- A2: 关键要点覆盖全部验收标准与核心概念（verify=deliverable）
- A3: 依据与来源可追溯，引用编号与参考文献一致（verify=deliverable）
- A4: 适用边界、待确认事项与来源缺口已明确披露（verify=deliverable）

### 来源清单

- sources



---

## 确认卡：需求确认门（stage=confirm-requirement，gate=requirement）

- runId：digest-card-20261230-68a4
- revision（提问时）：1
- 审批记录：APR-0001
- subjectHash：`e2c4a8af844fd49dec6cdf6d3ea06ec9a55f63925d74efcc12ebd4c745e2233a`
- subjects：`{"requirement":"3ca3afec4e82384005cf8da4133a18e995bfaae6a3bd487a113f6d3ab0deca36"}`
- 展示时间：2026-12-30T03:35:29.181Z

## 需求单

| 字段 | 值 | 来源 |
|---|---|---|
| 运行 | digest-card-20261230-68a4 | — |
| 标题 | 信息熵复习摘要卡（G8 证明样例） | — |
| 流程 / 预设 | general-refine / digest-card | — |
| mode | faithful | — |
| operations | understand, organize, induce, digest | — |
| 来源目录 | sources | — |
| 交付物格式 / 文件 | md / deliverable.md | — |
| 结构 | 核心结论；关键要点；依据与来源；适用边界与待确认 | — |
| 字符/字节下限 | 600 去空白字符 / 512 字节 | — |
| 引用策略 | references | — |
| 验收标准 | A1: 核心结论精炼且每条有来源依据，不新增源外事实；A2: 关键要点覆盖全部验收标准与核心概念；A3: 依据与来源可追溯，引用编号与参考文献一致；A4: 适用边界、待确认事项与来源缺口已明确披露 | — |
| 受众 / 语言 | （通用读者） / zh-CN | — |
| depth / granularity | overview / brief | — |
| 工作目录 | _dsh | — |
| 交付目录 | deliverables/digest-card-20261230-68a4 | — |
| 证明目录 | evidence/digest-card-20261230-68a4 | — |
| 预算 | maxWallMs=7200000; maxSubagents=6; longRunning=false | — |

### 字段来源

- `title`：信息熵复习摘要卡（G8 证明样例）（显式 flag：start input）
- `mode`：faithful（预设：digest-card）
- `operations`：understand；organize；induce；digest（预设：digest-card）
- `deliverable.format`：（预设：digest-card.defaults）
- `deliverable.file`：（预设：digest-card.defaults）
- `deliverable.structure`：（预设：digest-card.defaults）
- `deliverable.structureSource`：（预设：digest-card.defaults）
- `deliverable.minChars`：（预设：digest-card.defaults）
- `deliverable.minBytes`：（预设：digest-card.defaults）
- `deliverable.citationPolicy`：（预设：digest-card.defaults）
- `sources.dirs`：（显式 flag：start input）
- `acceptance`：A1: 核心结论精炼且每条有来源依据，不新增源外事实；A2: 关键要点覆盖全部验收标准与核心概念；A3: 依据与来源可追溯，引用编号与参考文献一致；A4: 适用边界、待确认事项与来源缺口已明确披露（预设：digest-card.defaults）
- `audience`：（空）（预设：digest-card.defaults）
- `language`：zh-CN（预设：digest-card.defaults）
- `depth`：overview（预设：digest-card.defaults）
- `granularity`：brief（预设：digest-card.defaults）
- `directories.work`：（默认：engine default）
- `directories.deliverables`：（默认：engine default）
- `directories.evidence`：（默认：engine default）
- `budget`：{"maxWallMs":7200000,"maxSubagents":6,"longRunning":false}（预设：general-refine.budget）
- `rules`：{"forbiddenPatterns":["claims.jsonl","materials_start","materials_submit","materials_approve","materials_status","materials_revise","materials_resume","materials_task","materials_ledger","materials_verify","【提取失败】","【质量不足】","【提取存疑】","【单源】","【未核实】"],"internalMarkerPatterns":["[[mw:"]}（默认：engine default）
- `template.name`：（预设：digest-card.template）
- `authority`：{"order":"manifest","rule":"earlier-wins"}（预设：general-refine）

### 关键假设

- H1: 来源按 sources.dirs 列出的目录读取；运行开始后来源清单冻结。
- H2: 关键字段来自调用方/预设；非关键字段由预设或引擎默认填充。

### 验收标准

- A1: 核心结论精炼且每条有来源依据，不新增源外事实（verify=deliverable）
- A2: 关键要点覆盖全部验收标准与核心概念（verify=deliverable）
- A3: 依据与来源可追溯，引用编号与参考文献一致（verify=deliverable）
- A4: 适用边界、待确认事项与来源缺口已明确披露（verify=deliverable）

### 来源清单

- sources


### 预检与告警

- 告警：{"code":"OCR_LANG_MISSING","tool":"tesseract","blocking":false,"missingLangs":["chi_sim"],"requiredLangs":["chi_sim","eng"],"detail":"tesseract 缺少语言包：chi_sim（需求语言 zh-CN 需要 chi_sim+eng）；OCR 来源将在 extract 标 failed/uncertain + major 缺口，安装语言包后可重提"}
- 来源清单：启动时已冻结（00_intake/manifest.jsonl）；来源变更需新运行。



---

## 确认卡：计划确认门（stage=confirm-plan，gate=plan）

- runId：digest-card-20261230-68a4
- revision（提问时）：5
- 审批记录：APR-0002
- subjectHash：`851d722a3f5fcbd90275399741488d6bf285217f0ab8e514dd69c571b3502415`
- subjects：`{"plan":"e127ddeafa3fa6e9f44553b7f07717a102eebc3f84b1b694a8e59f20121732b1","boardScopeHash":"0361266910cfb01e6b6e8550a5bdce7476f52ee7da55193c5e90e3f3bbe3bdf3","boardTaskCount":1,"gapStrategyHash":"66b2b94f26e7eac444d1a0e35a65d4d6a46d6a7fe6db694cc3d9609808da8373","budgetHash":"5b36fd8b5e2289453859ebefabfb5626bac84b5ff4e2117f79e1f5c8927d864e","verificationPlanHash":"668e58c68e6599b4efa364abaca17a15405248b4078ced8db31a1c59123f7d64"}`
- 展示时间：2026-12-30T03:35:31.139Z

### 执行计划（WBS）

- scopeHash：`0361266910cfb01e6b6e8550a5bdce7476f52ee7da55193c5e90e3f3bbe3bdf3`
- 任务数：1（producer=1）
- T-0001 [write/producer] 撰写正文草稿 — stage=draft，blockedBy=[]，covers=—

### 验证方案

- 验证任务：2 个；criticalDomains=claims, coverage, traceability, citations, clean-deliverable, source-integrity；rubric=rubric-standard-v1
  - critical-audit：关键结论与来源一致性审计（role=verifier，covers=claims, coverage, traceability, citations, clean-deliverable, source-integrity）
  - rubric-review：成稿质量 rubric 评审（role=reviewer，covers=rubric）

### 预算与缺口策略

- 预算：maxWallMs=7200000，maxSubagents=6，longRunning=false
- 缺口策略：{"allowGaps":true,"allowUnmetAcceptance":false,"acceptKinds":[],"exclusionReasons":["duplicate","out-of-scope","obsolete","unreadable","user-excluded","unit-vanished"],"imageMode":"original"}
- 当前缺口：open=0，accepted=0，resolved=0
- 计划确认后 WBS 结构不得再变更（范围变化走 materials_revise → 重确认）。



---

## 确认卡：最终确认门（stage=approval，gate=final）

- runId：digest-card-20261230-68a4
- revision（提问时）：9
- 审批记录：APR-0003
- subjectHash：`f8c8b30fb2131ebd53255c720ed1386fe71d2d580b8db7ab25410b45ce50b73f`
- subjects：`{"candidateSha256":"94f76601934050c11e2fb203862cda5b63d4c1b439e857bfc13f9e87c4c752c2","deliverableFile":"deliverable.md","sidecarSha256":"94f76601934050c11e2fb203862cda5b63d4c1b439e857bfc13f9e87c4c752c2","traceabilityFinalSha256":"3bd7c7a0156df3fe1419af344cbd20c1cc185645efdb8996d037991e21780819","finalMapSha256":"513c4cf8b297ac9ad7a0ead58f1faa491263f002ebffcd99e88d0421d0b83eb6","verificationReportSha256":"6f9f36efeb3eba04be613251ee5337d904ec61c5391d6285d699ebebee2581ce","gapsDigest":"45c912b737c86ec63bc8ebb6d44b40aec67d8157afeb699728be675996fe636a","cleanDigest":"f2cece551207f9d83aacc2907cd32b9d7a617d949a85eb42af612fbbd19e19f0","cleanOk":true,"vtDigest":"4a42723d6f26b70727dfcb4553807772a10f7fca1f1d05a24b6359c5b573a2f3","vtCount":2}`
- 展示时间：2026-12-30T03:35:37.269Z

### 渲染后候选（批准对象）

- 候选路径：50_final/candidate/deliverable.md（在 run 目录内，尚未发布到 deliverables/）
- candidateSha256：`94f76601934050c11e2fb203862cda5b63d4c1b439e857bfc13f9e87c4c752c2`
- 侧车：50_final/deliverable.txt，去空白字符数约 825
- render.json：adapter=builtin-md，tool=builtin-md，最终产物候选 sha256=94f76601934050c11e2fb203862cda5b63d4c1b439e857bfc13f9e87c4c752c2
- final-map：writer=engine，claims=4，acceptance=4

### 验收与追踪

- A1（acceptance）：met，最终位置=## 核心结论
- A2（acceptance）：met，最终位置=## 关键要点
- A3（acceptance）：met，最终位置=## 依据与来源
- A4（acceptance）：met，最终位置=## 适用边界与待确认
- S1（structure）：met，最终位置=## 核心结论
- S2（structure）：met，最终位置=## 关键要点
- S3（structure）：met，最终位置=## 依据与来源
- S4（structure）：met，最终位置=## 适用边界与待确认
- 未达成验收：0 项；部分达成：0 项；未达成/部分达成不计为通过。

### 缺口与独立验证

- 缺口：open=0，accepted=0，resolved=0
- 验证聚合：VT done=2/2；open blocking/major=0；rubric=weightedAverage=5
  - VT-001：status=done，verdict=pass，covers=claims, coverage, traceability, citations, clean-deliverable, source-integrity
  - VT-002：status=done，verdict=pass，covers=rubric
- clean 检查（当前候选字节实时复扫）：通过（hits=0，scanned=md，candidateSha256=`94f76601934050c11e2fb203862cda5b63d4c1b439e857bfc13f9e87c4c752c2`，cleanDigest=`f2cece551207f9d83aacc2907cd32b9d7a617d949a85eb42af612fbbd19e19f0`）
- 批准含义：humanApproval 将记为 approved；批准对象是候选字节及其绑定的侧车/追踪/映射/验证报告/缺口摘要（见 subjects）；发布失败会保留批准并在修复后用 submit(publish) 重试。

