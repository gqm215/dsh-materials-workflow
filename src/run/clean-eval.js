/**
 * Strong clean-deliverable evaluation shared by gates, final-approval
 * freshness, publish precheck, cards and evidence (BL-4/BL-9).
 *
 * Delegates to the committed validators in src/render/clean.js and
 * src/render/html.js (real docx/pptx XML extraction, HTML raw-resource scan),
 * and additionally scans the sidecar text of md/docx/pptx candidates so a clean
 * sidecar cannot mask internal markers in the candidate (and vice versa).
 * Never reports "up-to-date clean" from historical state: it always scans the
 * current candidate bytes + sidecar on disk.
 */

import path from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { hashFile, readJsonIfExists } from '../fsx.js';
import { cleanArtifact, validateCitationPolicy } from '../render/clean.js';
import { htmlSingleFileCheck } from '../render/html.js';
import { parseManifest } from './sources.js';
import { hashCanonical } from './util.js';
import { effectiveAdapter, adapterWriter } from '../gates/builtin/adapter.js';

async function readTextOrNull(file) {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return null;
  }
}

async function shaOrNull(file) {
  try {
    return await hashFile(file);
  } catch {
    return null;
  }
}

export function candidateRelFor(requirement) {
  return `50_final/candidate/${requirement.deliverable.file}`;
}

/** Resolve the draft artifact path from the workflow's stage artifacts (faithful uses 30_draft/textbook.md). */
export function resolveDraftRel({ workflow = null, stageDef = null, requirement = null } = {}) {
  if (stageDef && Array.isArray(stageDef.artifacts)) {
    const a = stageDef.artifacts.find((p) => typeof p === 'string' && /^30_draft\/[^/]+\.md$/.test(p));
    if (a) return a;
  }
  const stages = workflow?.stages ?? [];
  const renderIdx = stages.findIndex((s) => s.kind === 'render');
  for (let i = 0; i < (renderIdx === -1 ? stages.length : renderIdx); i += 1) {
    const s = stages[i];
    if (s.kind !== 'work') continue;
    const a = (s.artifacts ?? []).find((p) => typeof p === 'string' && /^30_draft\/[^/]+\.md$/.test(p));
    if (a) return a;
  }
  return '30_draft/draft.md';
}

/** Collect .tex sources under 50_final/build (faithful latex-pdf) for extra clean scanning. */
export async function collectTexSources(runDir) {
  const dir = path.join(path.resolve(runDir), '50_final', 'build');
  const out = [];
  try {
    const { readdir } = await import('node:fs/promises');
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith('.tex')) {
        // `template.tex` is the engine-copied reference skeleton from the
        // startup template snapshot; its comments may document syntax such as
        // `[[mw:...]]` and must not be treated as candidate content. Only the
        // agent's textbook.tex (and any other agent .tex) is scanned.
        if (entry.name === 'template.tex') continue;
        // eslint-disable-next-line no-await-in-loop
        const text = await readTextOrNull(path.join(dir, entry.name));
        if (text !== null) out.push({ name: entry.name, text });
      }
    }
  } catch {
    /* no build dir */
  }
  return out;
}

/**
 * Scan the CURRENT candidate bytes + sidecar for the requirement's clean
 * policy. Returns `{ok, failures, hits, scope, candidateSha256, sidecarSha256,
 * cleanDigest, adapter, policy, externalLinks, citations, html}`.
 */
export async function evaluateClean({ runDir, requirement, workflow = null, preset = null }) {
  const dir = path.resolve(runDir);
  const format = requirement.deliverable.format;
  const adapter = effectiveAdapter({ requirement, workflow });
  const policy = requirement.deliverable.citationPolicy ?? 'references';
  const externalLinks = preset?.externalLinks ?? workflow?.externalLinks ?? 'forbid';
  const candRel = candidateRelFor(requirement);
  const candAbs = path.join(dir, ...candRel.split('/'));
  const sidecarAbs = path.join(dir, '50_final', 'deliverable.txt');
  const finalMap = await readJsonIfExists(path.join(dir, '50_final', 'final-map.json')).catch(() => null);
  const manifestText = (await readTextOrNull(path.join(dir, '00_intake', 'manifest.jsonl'))) ?? '';
  let manifest = [];
  try {
    manifest = parseManifest(manifestText);
  } catch {
    manifest = [];
  }
  const sidecarText = (await readTextOrNull(sidecarAbs)) ?? '';
  const candidateSha256 = await shaOrNull(candAbs);
  const sidecarSha256 = await shaOrNull(sidecarAbs);
  const failures = [];
  const hits = [];
  let primary = null;
  let scope = {};
  let html = null;

  if (!candidateSha256) {
    failures.push({ code: 'CLEAN_SCAN_EMPTY', rule: 'CLEAN_SCAN_EMPTY', detail: `候选不存在：${candRel}` });
  } else {
    let artifact;
    if (format === 'md' || format === 'html') artifact = await readTextOrNull(candAbs);
    else artifact = await readFile(candAbs);
    let texSource;
    if (adapter === 'latex-pdf') {
      const tex = await collectTexSources(dir);
      texSource = tex.map((t) => t.text).join('\n');
    }
    try {
      primary = cleanArtifact({
        format,
        artifact,
        text: typeof artifact === 'string' ? artifact : undefined,
        sidecarText: format === 'pdf' ? sidecarText : undefined,
        texSource,
        policy,
        externalLinks,
        manifest,
        finalMap,
        sidecarSource: adapter === 'latex-pdf' ? 'tex-source' : (sidecarText ? 'candidate-text' : 'candidate'),
        artifactSha256: candidateSha256,
      });
    } catch (err) {
      failures.push({ code: 'CLEAN_SCAN_ERROR', rule: 'CLEAN_SCAN_ERROR', detail: `clean 扫描异常：${err?.message ?? String(err)}` });
    }
    if (primary) {
      scope = { ...primary.scope };
      hits.push(...(primary.hits ?? []));
      for (const f of primary.failures ?? []) failures.push({ code: f.code ?? 'CLEAN_VIOLATION', rule: f.rule ?? null, where: f.where ?? null, sample: f.sample ?? null, detail: f.detail ?? f.code ?? 'clean failure' });
    }
    // md/html/docx/pptx: also scan the sidecar so candidate and sidecar cannot mask each other.
    if (['md', 'html', 'docx', 'pptx'].includes(format) && sidecarText.trim() !== '') {
      let side = null;
      try {
        side = cleanArtifact({ format: 'md', artifact: sidecarText, policy, externalLinks, manifest, finalMap, sidecarSource: 'candidate-text' });
      } catch (err) {
        failures.push({ code: 'CLEAN_SCAN_ERROR', rule: 'CLEAN_SCAN_ERROR', detail: `侧车 clean 扫描异常：${err?.message ?? String(err)}` });
      }
      if (side) {
        for (const h of side.hits ?? []) hits.push({ ...h, where: `sidecar:${h.where ?? ''}` });
        for (const f of side.failures ?? []) failures.push({ ...f, code: f.code ?? 'CLEAN_VIOLATION', where: `sidecar:${f.where ?? ''}`, detail: `侧车：${f.detail ?? f.code ?? 'clean failure'}` });
      }
    }
  }
  if (format === 'html' && candidateSha256) {
    const raw = await readTextOrNull(candAbs);
    if (raw !== null) {
      html = htmlSingleFileCheck(raw);
      for (const f of html.failures ?? []) failures.push({ code: f.code ?? 'HTML_SINGLE_FILE_VIOLATION', rule: f.rule ?? null, detail: f.detail ?? 'html-single-file violation' });
    }
  }
  // Citation policy over the sidecar + final map (references/none), independent of candidate scan.
  let citation = null;
  if (sidecarText.trim() !== '') {
    citation = validateCitationPolicy({ policy, sidecarText, finalMap, manifest, externalLinks });
    for (const f of citation.failures ?? []) {
      if (!failures.some((x) => x.code === (f.code ?? 'CLEAN_VIOLATION') && x.detail === f.detail)) failures.push({ ...f, code: f.code ?? 'CLEAN_VIOLATION', rule: f.rule ?? null });
    }
  }
  const ok = failures.length === 0 && Boolean(candidateSha256) && hits.length === 0;
  const cleanDigest = hashCanonical({
    ok,
    candidateSha256: candidateSha256 ?? null,
    sidecarSha256: sidecarSha256 ?? null,
    policy,
    externalLinks,
    hits: hits.map((h) => h.rule ?? h.ruleId ?? 'hit').sort(),
  });
  return {
    ok,
    failures,
    hits,
    scope: {
      scanned: scope.scanned ?? format,
      chars: scope.chars ?? 0,
      hits,
      policy,
      externalLinks,
      adapter,
      candidateSha256,
      sidecarSha256,
      cleanDigest,
      citations: citation?.scope?.citations ?? scope.citations ?? 0,
      references: citation?.scope?.references ?? scope.references ?? 0,
      dangling: citation?.scope?.dangling ?? scope.dangling ?? 0,
      html: html ? { externalRefs: html.scope.externalRefs, scripts: html.scope.scripts, images: html.scope.images, externalLinks: html.scope.externalLinks } : null,
    },
    candidateSha256,
    sidecarSha256,
    cleanDigest,
    adapter,
    policy,
    externalLinks,
    citation,
    html,
  };
}

export { cleanArtifact, validateCitationPolicy, htmlSingleFileCheck, adapterWriter };
