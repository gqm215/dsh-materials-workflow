/**
 * Render-adapter derivation shared by clean-eval and gates (kept dependency-free
 * so src/run/clean-eval.js can import it without cycle).
 */

/** format + workflow/preset → adapter enum (§9.4.1). */
export function effectiveAdapter({ requirement, workflow = null, preset = null } = {}) {
  const fmt = requirement?.deliverable?.format;
  if (fmt === 'md') return 'builtin-md';
  if (fmt === 'html') return 'builtin-html';
  if (fmt === 'docx') return 'office-docx';
  if (fmt === 'pptx') return 'office-pptx';
  if (fmt === 'pdf') {
    const force = workflow?.render?.pdf ?? preset?.render?.pdf ?? null;
    if (force === 'latex' || force === 'office') return force === 'latex' ? 'latex-pdf' : 'office-pdf';
    if (workflow?.id === 'faithful-reconstruct' || preset?.id === 'ppt2book') return 'latex-pdf';
    // faithful-reconstruct's preset is ppt2book (pdf → latex); other pdf presets default office.
    return 'office-pdf';
  }
  return 'builtin-md';
}

export function adapterWriter(adapter) {
  return ['builtin-md', 'builtin-html'].includes(adapter) ? 'engine' : 'agent';
}
