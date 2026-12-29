# 人工/审查记录（G6/G7/G9/G11/G12/G13）

`scripts/release-gate.mjs` 对**无法自动完成**的门禁读取本目录的签署记录。**缺失 → `pending`（退出非零）**；存在但字段不满足/自相矛盾 → `fail`。脚本不会生成、补全或伪造这些记录；请真实执行后由负责人/审查员填写并签署（`signedBy` + `signedAt` + `gate` + `status:"pass"`）。

模板键（完整校验逻辑见 `scripts/release-gate.mjs` 中对应 `recordGate` 调用）：

- `g6.json`：三流程真实 E2E。`fixtures[]`（每项 `{workflow, case, status:'pass'}`，覆盖 `general-refine`、`faithful-reconstruct`、`review-guide`，≥4 项）、`realTools:{passed>0, skipped:0}`、`ocrReal:true`、`officeReal:true`、`pdftotextReal:true`、`latexReal:true`、`gapAndRejectCovered:true`、`reverifyCovered:true`、`notSatisfiedAcceptanceCovered:true`；且 `tests.json.realToolSkipped` 必须为空。
- `g7.json`：迁移。`legacyReadOnly`、`idempotent`、`xlsxTxtUnpublished`、`interruptedRecovery`、`oldEvidencePreserved` 均 true；`migrationReport.samplePath` 指向存在的样例（相对仓库根或证据根）；`tests[]` 列 `mig-*` 证据。
- `g9.json`：安装冒烟。`probes` 含 `A1,A2,A3,A5,A8,A9,A10`；`A3==='pass'`（modelSelection:false 统一主模型探针）；`A9==='pass'`（Office 工具面 present）；`A8==='pass'` 或 `'not-available-accepted-in-writing'`（后者需 `a8AcceptanceRecord` 指向存在的书面记录）；`officeToolsPresent/noNewPorts/noTelemetry/cleanProfile/commandFlow/nlFlow/approvalFlow/rejectAndRepublishCovered/installVisible` 均 true；`installRecord` 指向存在的安装/会话记录。
- `g11.json`：文档/治理。`docsLinksChecked/changelog020/migrationDoc/traceabilityUpdated/roadmapUpdated/localeUpdated/q09BaselineDriftFixed` 均 true；`adrsAccepted` 含 `0005…0010` 且已由 lead 接受。
- `g12.json`：独立审查。`reviews[]` 含 `kind` = `spec-verification`、`key-pr`、`release-candidate` 各一（`path` 存在的审查文件、`reviewer`、`result` ∈ `pass|conditional|accepted`）；`unresolvedRisksAccepted:true` + `riskAcceptanceNote`。
- `g13.json`：边界静态审计。`noNewServiceOrPort/noTelemetry/noUi/noUserLevelSkills/yesDoesNotSkipGates/builtinIdsReserved/humanApprovalAssumptionDocumented/cutItemsNotRestored/staticAuditPerformed` 均 true；`auditEvidence[]` 非空。

参考样例（**仅结构示意；不得直接作为真实记录**）：

```json
{
  "gate": "G6",
  "status": "pass",
  "signedBy": "<负责人/审查员>",
  "signedAt": "2026-12-30T00:00:00.000Z",
  "fixtures": [
    { "workflow": "general-refine", "case": "digest-card etc", "status": "pass" },
    { "workflow": "faithful-reconstruct", "case": "ppt2book real xelatex PDF + pdftotext", "status": "pass" },
    { "workflow": "review-guide", "case": "open-book default html", "status": "pass" }
  ],
  "realTools": { "passed": 1, "skipped": 0 },
  "ocrReal": true, "officeReal": true, "pdftotextReal": true, "latexReal": true
}
```

全部记录齐备后，`node scripts/release-gate.mjs` 仍需 G5 质量结果/基线、G8 证明样例与 G10 打包白名单通过才会整体 `pass`。
