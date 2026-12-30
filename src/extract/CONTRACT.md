# Extraction layer contract (PR-08 / spec §9.1–§9.3)

入口：`import { ... } from './src/extract/index.js'`。仅使用 Node 内置模块；`zlib` 只用于 OOXML zip inflate。

## 分工

| 来源 kind | 提取者 | 入口 | 锚点 |
|---|---|---|---|
| `md` / `txt` | 引擎内置 `builtin-text` | `extractText` / `extractToRun` | `L<start>-L<end>`（1-based 闭区间） |
| `docx` | 引擎内置 `builtin-docx` | `extractDocx` / `extractToRun` | `para.<n>`、`tbl.<n>`、`img.<n>` |
| `pptx` | 引擎内置 `builtin-pptx` | `extractPptx` / `extractToRun` | `slide.<n>`、`slide.<n>.notes`、`slide.<n>.tbl.<k>`、`slide.<n>.img.<k>` |
| `pdf` | agent 技能（`pdf` 等），结果为 `skill:pdf` / `skill:ocr` / `model-converted` | agent 写文件 → `registerSkillExtraction` | `p.<n>` |
| `html` | agent 技能（`defuddle`/`markitdown` 等），`skill:html` / `model-converted` | 同上 | `block.<n>` |
| `image`（OCR） | agent 技能 / `tesseract`，`skill:ocr` / `skill:image` / `model-converted` | 同上 | `img.<n>` 或 `p.<n>` |
| `unsupported`（xlsx/csv/音视频/旧 `.ppt`/`.doc`…） | 允许模型转换后登记，`extractor:'model-converted'` + `convertedFrom` | 同上 | 任意受支持锚点语法 |

内置提取只产出 `ok | partial | failed`；`low_quality | doubtful` 由技能/人工/启发式在 meta 中声明。

## 内置提取（`extractToRun({runDir, source, bytes, extractedAt, now, limits})`）

写 `extraction/<S>/meta.json`、`blocks.jsonl`、`normalized.md`（可选，失败为 null）、
`slides.jsonl`（仅 pptx）、`images/<sha8>.<ext>`，并 upsert 引擎索引 `extraction/index.jsonl`
（`registeredBy:'engine'`）。相同 bytes + 相同 `extractedAt` 得到字节相同结果。

安全与失败语义：

- md/txt：严格 UTF-8（去 BOM、CRLF→LF，不猜编码）；非法 → `failed INVALID_UTF8`；空/纯空白 → `failed EMPTY_SOURCE`。
- docx/pptx：OLE 容器（加密 OOXML）/ZIP 加密标志 → `failed ENCRYPTED`；损坏/缺 `word/document.xml`/缺 `ppt/presentation.xml` → `failed CORRUPT_ARCHIVE`；zip bomb/超限 → `failed ZIP_BOMB` / `failed TOO_LARGE`（docx 默认 200MB；pptx 另有 ≤1000 页、≤5000 形状，`limits` 可注入）。
- XML 解析器拒绝 `<!DOCTYPE`/`<!ENTITY`（不处理 DTD/外部实体，不读文件）：docx 主文档 → `partial UNSUPPORTED_DTD`；pptx → `partial UNSUPPORTED_DTD`（该页跳过，其余页继续）。
- 不支持构造（chart、SmartArt/dgm、OLE、altChunk、外部图片关系等）→ `partial` + `issues[{code:'UNSUPPORTED_CONSTRUCT'|'MISSING_REL'|'MISSING_MEDIA'|'MISSING_PART', anchor, detail}]`，页面文本仍提取。
- docx：`w:del`/`moveFrom` 不导出；`w:ins`/`moveTo` 导出；`w:instrText` 跳过、域结果 `w:t` 保留；`vbaProject.bin` 等宏从不读取/执行；页眉/页脚/脚注/尾注/批注文本追加为 `para.<n>`（`attrs.part`），供 clean 扫描；`w:txbxContent` 尽力提取；页眉等部件 DOCTYPE 只拒绝该部件。
- pptx：顺序由 `presentation.xml` 的 `sldIdLst` + rels 决定；隐藏页仍提取并在块上记 `attrs.hidden:true`；标题占位符 → `heading`（level 1），其余文本形状按 spTree 顺序合并为一个 `text` 块；图片按出现顺序 `img.<k>`（`image:{path,sha256,width,height,bbox}`，bbox 为 EMU）；相同字节媒体按 sha 去重到同一个 `images/<sha8>.<ext>`；备注 `slide.<n>.notes`；`slides.jsonl` 每页 `{slideNo,title,anchors,notesAnchor,imageAnchors,tableAnchors}`。

返回对象（内存）：`{sourceId, extractor, tool:{name,version}, kind, status, issues, blocks, normalized, slides, images:[{path(运行内相对路径 extraction/<S>/images/...), sha256, bytes, ext, anchor, data}], stats, extractedAt}`。

## 技能/转换提取契约

agent 只写：`extraction/<S>/meta.json`、`blocks.jsonl`（failed 状态可省略/为空）、可选 `normalized.md`、`slides.jsonl`、`images/**`。
`extract` 阶段提交时由引擎调用：

```js
const res = await registerSkillExtraction({ runDir, source: { sourceId:'S002', path, sha256, bytes, kind }, now });
// res = { ok, row?, failures:[{code:'EXTRACTION_INCOMPLETE', detail}] }
```

校验并在 `ok` 时 upsert 索引（`registeredBy:'stage:extract'`）：

- `meta.json`：`{schemaVersion:2, kind:'materials-workflow/extraction-meta', sourceId, extractor, tool:{name,version?,command?}, status, issues:[{code,detail?,anchor?}], stats:{blocks,images,...}, extractedAt, convertedFrom?:{source,tool,command?}}`。
  - `extractor`：skill 来源 ∈ `skill:pdf|skill:html|skill:ocr|skill:image|model-converted`（不得声明 `builtin-*`）；内置来源必须匹配 `builtin-text|builtin-docx|builtin-pptx`；`unsupported` 仅 `model-converted` 且必须有 `convertedFrom`。
  - `status` ∈ `ok|partial|low_quality|doubtful|failed`；任何非 `ok` 状态必须有 `issues`；`failed` 可无 blocks，其余至少 1 个合法块；`stats.blocks` 与实际一致。
- `blocks.jsonl`：每行 `{anchor, kind, text, level?, page?, slide?, image?:{path,sha256,...}, attrs?}`；锚点语法必须匹配来源 kind；`image` 块引用的图片必须存在于 `images/` 且 sha 一致；`image.path` 可为 `images/x.png` 或 `extraction/<S>/images/x.png`。
- `images/` 实际文件全部入索引 `images:[{path, sha256, bytes, anchor?}]`；`anchor` 取引用它的 image 块。
- 索引行含 `metaSha256`、`blocks:{path,sha256,count,anchors:{kinds}}`、`normalized:{path,sha256}|null`、`slidesSha256?`、`images`、`convertedFrom?`，原始 source `sha256`/`bytes` 保留。

## 校验/闸门辅助

- `verifyExtractionIndexRow({runDir, row})` / `verifyExtractionIntegrity({runDir, indexRows?})` → `extraction-integrity`：重算 meta/blocks/normalized/slides/images 哈希与 count/anchors；0 行/0 文件/缺失/篡改均失败；`ok:true, scope:{files, mismatched}, mismatches, failures`。
- `checkExtractionComplete({runDir, manifest?, indexRows?, units?, gaps?})` → `extraction-complete`：每个 manifest 来源必须登记且 sha256 一致；内置来源必须由对应 `builtin-*` 提取；技能来源重新校验 meta/blocks 且与索引一致；`failed/low_quality/doubtful` 在提供 `units`/`gaps` 时必须有 `failed/uncertain` 单元与关联 gap（`.sourceId`/`.source` 或 `.unitId` 关联）；返回 `{ok, scope:{sources,ok,partial,lowQuality,doubtful,failed,missing}, failures}`。
- 工具函数：`detectFormat/detectFile`、`isValidAnchor(kind, anchor)`、`assertAnchor`、`normalizeQuote`、`quoteMatches`、`validateBlocks`、`validateExtractionMeta`、`anchorsOfBlocks`、`anchorKindsSummary`、`readExtractionIndex`、`upsertExtractionIndex`、`writeExtractionArtifacts`、`buildBuiltinIndexRow`、`buildSkillExtractionRow`。
- 错误码：提取问题 code 见上（`EMPTY_SOURCE/INVALID_UTF8/ENCRYPTED/CORRUPT_ARCHIVE/UNSUPPORTED_DTD/UNSUPPORTED_CONSTRUCT/MISSING_REL/MISSING_MEDIA/MISSING_PART/ZIP_BOMB/TOO_LARGE/UNSUPPORTED_CONSTRUCT`）；契约失败 code 为 `EXTRACTION_INCOMPLETE`。这些 code 不在 `src/errors.js` 的 appendix A 中（属于 issue 数据，不是抛出的 MaterialsError）。

## 已知边界

- PDF/HTML/OCR/图片不做内置解析（无第三方依赖）；由技能/工具提取并走上面的契约。
- `.ppt`/`.doc` 旧格式/`.xlsx` 等为 `unsupported`（启动不阻断，来源成为待处理单元；未转换 → 缺口）。
- DOCX 图表/SmartArt/OLE 只标记 `partial + UNSUPPORTED_CONSTRUCT`，不提取其内部文本；域代码仅取结果文本；文本框尽力提取。
- PPTX 图表/SmartArt/OLE 仅标记 `partial`；分组形状递归按 spTree 顺序处理；`a:br` 换行、`a:fld` 结果文本。
