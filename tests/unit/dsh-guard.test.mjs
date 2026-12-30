// DSH adapter: global synchronous write guard (spec §2.6, B-06).
// Best-effort only — shell tools are NOT covered (asserted here). Covers
// write/edit/apply_patch/str_replace_editor, run-owned paths, stage/adapter
// candidate/render.json rules, frozen active sources, Windows normalization
// and non-interference with unrelated workspaces.
// TEST-DSH-GUARD-01…10
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { apply } from '../../index.js';
import {
  parsePatchTargets,
  extractWriteTargets,
  evaluateGuard,
  createGuard,
  getGuardDiagnostics,
  clearGuardDiagnostics,
} from '../../src/dsh/guard.js';
import { makeWorkspace, cleanup, makeToolEnv, writeWorkspacePreset, GENERAL_REFINE_YES, listIntake } from './dsh-helpers.mjs';

function writeRunFixture(ws, opts = {}) {
  const id = opts.id ?? 'run-1';
  const format = opts.format ?? 'docx';
  const adapterKind = opts.adapterKind ?? (format === 'pdf' && opts.latex ? 'latex' : 'office');
  const work = opts.work ?? '_dsh';
  const runDir = path.join(ws, work, 'runs', id);
  fs.mkdirSync(path.join(runDir, '.workflow'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'sources'), { recursive: true });
  if (!fs.existsSync(path.join(ws, 'sources', 'a.md'))) fs.writeFileSync(path.join(ws, 'sources', 'a.md'), '# 来源\n\n内容。\n');
  const stageKind = opts.stageKind ?? 'render';
  const state = {
    runId: id,
    status: opts.status ?? 'active',
    currentStageIndex: 1,
    stages: [
      { id: 'intake', kind: 'builtin-intake' },
      { id: 'render', kind: stageKind },
    ],
    ownerSessionId: opts.ownerSessionId ?? 'ses_owner',
  };
  const requirement = {
    id,
    deliverable: { format, file: `deliverable.${format}` },
    sources: { dirs: opts.sources ?? ['sources'] },
    directories: {
      work,
      deliverables: opts.deliverablesDir ?? 'deliverables/<req-id>',
      evidence: opts.evidenceDir ?? 'evidence/<req-id>',
    },
  };
  const workflow = {
    render: {
      adapters: {
        md: 'builtin',
        html: 'builtin',
        docx: 'office',
        pptx: 'office',
        pdf: adapterKind,
      },
    },
  };
  fs.writeFileSync(path.join(runDir, '.workflow', 'state.json'), JSON.stringify(state, null, 2));
  fs.writeFileSync(path.join(runDir, '.workflow', 'requirement.json'), JSON.stringify(requirement, null, 2));
  fs.writeFileSync(path.join(runDir, '.workflow', 'definition.json'), JSON.stringify(workflow, null, 2));
  return { runDir, runId: id, runRel: `${work}/runs/${id}/` };
}

function decide(ws, tool, args, opts = {}) {
  return evaluateGuard({ workspace: ws, tool, args, ...opts });
}

function targetArgs(tool, target) {
  if (tool === 'write' || tool === 'edit') return { file_path: target };
  if (tool === 'str_replace_editor') return { command: 'insert', path: target, new_str: 'x', insert_line: 1 };
  if (tool === 'apply_patch') return { input: `*** Begin Patch\n*** Update File: ${target}\n@@\n-a\n+b\n*** End Patch` };
  return {};
}

test('TEST-DSH-GUARD-01: extractWriteTargets — write/edit/apply_patch/str_replace_editor only; view/read/shell are not write targets', () => {
  assert.deepEqual(extractWriteTargets('write', { file_path: 'a.txt' }), [{ path: 'a.txt', kind: 'write' }]);
  assert.deepEqual(extractWriteTargets('edit', { filePath: 'b.txt' }), [{ path: 'b.txt', kind: 'edit' }]);
  assert.deepEqual(extractWriteTargets('write', { path: 'c.txt' }), [{ path: 'c.txt', kind: 'write' }]);
  assert.deepEqual(extractWriteTargets('str_replace_editor', { command: 'view', path: 'a.txt' }), []);
  assert.equal(extractWriteTargets('str_replace_editor', { command: 'create', path: 'a.txt' })[0].path, 'a.txt');
  assert.equal(extractWriteTargets('str_replace_editor', { command: 'str_replace', path: 'a.txt' })[0].path, 'a.txt');
  assert.equal(extractWriteTargets('str_replace_editor', { command: 'insert', path: 'a.txt' })[0].path, 'a.txt');
  assert.deepEqual(extractWriteTargets('pwsh', { command: 'rm -rf x' }), []);
  assert.deepEqual(extractWriteTargets('bash', { command: 'rm x' }), []);
  assert.deepEqual(extractWriteTargets('read', { file_path: 'a.txt' }), []);
  assert.deepEqual(extractWriteTargets('apply_patch', { input: 42 }), []);
  assert.deepEqual(extractWriteTargets('write', null), []);
  // apply_patch: Add/Update/Delete/Move; heredoc; spaced context line is not a header.
  const patch = [
    '*** Begin Patch',
    '*** Update File: 30_draft/draft.md',
    '*** Move to: 30_draft/moved.md',
    '@@',
    ' *** Add File: context-not-a-header.txt',
    '+added',
    '*** Add File: new.txt',
    '+hi',
    '*** Delete File: old.txt',
    '*** End Patch',
  ].join('\n');
  assert.deepEqual(parsePatchTargets(patch), ['30_draft/draft.md', '30_draft/moved.md', 'new.txt', 'old.txt']);
  const heredoc = '<<EOF\n*** Begin Patch\n*** Add File: h.txt\n+x\n*** End Patch\nEOF';
  assert.deepEqual(parsePatchTargets(heredoc), ['h.txt']);
  const addContent = '*** Begin Patch\n*** Add File: a.txt\n+*** Add File: fake.txt\n+text\n*** End Patch';
  assert.deepEqual(parsePatchTargets(addContent), ['a.txt']);
});

test('TEST-DSH-GUARD-02: run-owned paths are denied at every stage; ordinary producer paths are allowed; evidence/requirements/deliverables are always denied', async () => {
  const ws = makeWorkspace('mw-guard-02-');
  try {
    // Real started run (confirm-requirement stage) + a run fixture for render-only checks.
    const env = makeToolEnv({ workspace: ws });
    apply(env.ctx);
    const { handleSlashCommand } = await import('../../src/dsh/commands.js');
    await handleSlashCommand(env.ctx, { agent: env.agent, rawInput: GENERAL_REFINE_YES, commandId: 'c1', attachments: [], signal: env.exec.signal }, { command: 'general-refine' });
    const requestId = listIntake(ws)[0].replace(/\.json$/, '');
    const started = await env.tools.materials_start.execute({ commandRequestId: requestId }, env.exec);
    assert.equal(started.ok, true, started.text);
    const runId = started.runId;
    const r = (p) => `_dsh/runs/${runId}/${p}`;

    const denied = [
      r('.workflow/state.json'), r('.workflow/definition.json'), r('00_intake/manifest.jsonl'), r('00_intake/requirement-card.md'),
      r('units/units.jsonl'), r('board/board.json'), r('ledger/coverage.json'), r('ledger/gaps.json'), r('ledger/authority.json'),
      r('extraction/index.jsonl'), r('40_verify/report.json'), r('40_verify/verifications/VT-001.json'),
      r('50_final/render.json'), r('50_final/deliverable.txt'), r('50_final/traceability.json'), r('50_final/candidate/deliverable.md'),
      r('50_final/final-map.json'), r('50_final/render-notes.json'),
      'sources/a.md', 'sources/new.md',
      'requirements/x.json', 'evidence/x/report.md', 'deliverables/x/deliverable.md',
      '_dsh/.intake/x.json', '_dsh/.start.lock/owner.json', '_dsh/.migrate.lock/owner.json',
    ];
    for (const target of denied) {
      const d = decide(ws, 'write', { file_path: target });
      assert.equal(d.deny, true, `expected DENY: ${target}`);
      assert.equal(typeof d.reason, 'string');
    }
    const allowed = [
      r('10_brief/brief.md'), r('15_outline/outline.json'), r('20_corpus/claims.jsonl'), r('25_plan/plan.md'), r('30_draft/draft.md'),
      r('30_draft/chapters/01.md'), r('extraction/S001/blocks.jsonl'), r('extraction/S001/meta.json'), r('logs/agent.log'),
      '.dsh/materials/presets/my-preset.yaml', 'test/fixture.md', 'templates/custom.md', 'notes.md',
    ];
    for (const target of allowed) {
      const d = decide(ws, 'write', { file_path: target });
      assert.equal(d.deny, false, `expected ALLOW: ${target} (${d.rule}: ${d.reason})`);
    }
  } finally {
    cleanup(ws);
  }
});

test('TEST-DSH-GUARD-03: apply_patch bypass is blocked — Add/Update/Delete/Move targets are all checked; heredoc wrapper too', async () => {
  const ws = makeWorkspace('mw-guard-03-');
  try {
    const { runId } = writeRunFixture(ws, { format: 'docx' });
    const rel = `_dsh/runs/${runId}/`;
    const patch = (...lines) => ({ input: ['*** Begin Patch', ...lines, '*** End Patch'].join('\n') });

    // (a) Update a protected engine file (v0.1 guard missed apply_patch entirely).
    let d = decide(ws, 'apply_patch', patch(`*** Update File: ${rel}.workflow/state.json`, '@@', '-a', '+b'));
    assert.equal(d.deny, true);
    assert.equal(d.rule, 'run-workflow');
    // (b) Add a file under 00_intake.
    d = decide(ws, 'apply_patch', patch(`*** Add File: ${rel}00_intake/manifest.jsonl`, '+forged'));
    assert.equal(d.deny, true);
    // (c) Delete a frozen source while the run is active.
    d = decide(ws, 'apply_patch', patch('*** Delete File: sources/a.md'));
    assert.equal(d.deny, true);
    assert.equal(d.rule, 'sources-frozen');
    // (d) Move a draft into a protected 50_final path (office adapter: only the exact candidate/render-notes/final-map are allowed).
    d = decide(ws, 'apply_patch', patch(`*** Update File: ${rel}30_draft/draft.md`, `*** Move to: ${rel}50_final/build/textbook.tex`, '@@', '-a', '+b'));
    assert.equal(d.deny, true);
    // ... while moving it to the one exact office candidate file is allowed.
    d = decide(ws, 'apply_patch', patch(`*** Update File: ${rel}30_draft/draft.md`, `*** Move to: ${rel}50_final/candidate/deliverable.docx`, '@@', '-a', '+b'));
    assert.equal(d.deny, false, `${d.rule}: ${d.reason}`);
    // (e) Move from a protected file is blocked by the source path too.
    d = decide(ws, 'apply_patch', patch(`*** Update File: ${rel}ledger/coverage.json`, '*** Move to: 30_draft/x.json', '@@', '-a', '+b'));
    assert.equal(d.deny, true);
    // (f) Move to a forbidden evidence path.
    d = decide(ws, 'apply_patch', patch(`*** Update File: ${rel}30_draft/draft.md`, '*** Move to: evidence/run-1/report.md', '@@', '-a', '+b'));
    assert.equal(d.deny, true);
    // (g) Pure draft change is allowed.
    d = decide(ws, 'apply_patch', patch(`*** Update File: ${rel}30_draft/draft.md`, '@@', '-a', '+b', `*** Add File: ${rel}30_draft/extra.md`, '+x'));
    assert.equal(d.deny, false, `${d.rule}: ${d.reason}`);
    // (h) Heredoc-wrapped patch targeting .workflow is blocked.
    const heredoc = `<<EOF\n*** Begin Patch\n*** Add File: ${rel}.workflow/hack.json\n+{}\n*** End Patch\nEOF`;
    d = decide(ws, 'apply_patch', { input: heredoc });
    assert.equal(d.deny, true);
  } finally {
    cleanup(ws);
  }
});

test('TEST-DSH-GUARD-04: str_replace_editor — view is read-only; create/str_replace/insert are guarded by path', async () => {
  const ws = makeWorkspace('mw-guard-04-');
  try {
    const { runId } = writeRunFixture(ws, { format: 'docx' });
    const rel = `_dsh/runs/${runId}/`;
    const stateAbs = path.join(ws, rel, '.workflow', 'state.json');
    for (const command of ['view']) {
      const d = decide(ws, 'str_replace_editor', { command, path: stateAbs });
      assert.equal(d.deny, false, 'view is read-only');
    }
    for (const command of ['create', 'str_replace', 'insert']) {
      let d = decide(ws, 'str_replace_editor', { command, path: stateAbs, old_str: 'a', new_str: 'b' });
      assert.equal(d.deny, true, `${command} on .workflow must be denied`);
      d = decide(ws, 'str_replace_editor', { command, path: path.join(ws, rel, '50_final', 'render.json') });
      assert.equal(d.deny, true, `${command} on render.json must be denied`);
      d = decide(ws, 'str_replace_editor', { command, path: path.join(ws, rel, '30_draft', 'draft.md'), old_str: 'a', new_str: 'b' });
      assert.equal(d.deny, false, `${command} on draft must be allowed`);
    }
    // Relative path variant on an always-engine file.
    const d = decide(ws, 'str_replace_editor', { command: 'str_replace', path: `${rel}50_final/render.json` });
    assert.equal(d.deny, true, 'render.json is always engine-owned');
  } finally {
    cleanup(ws);
  }
});

test('TEST-DSH-GUARD-05: render-stage allowances by adapter — office candidate/render-notes/final-map; latex build/final-map/notes; md/html nothing; render.json always denied', () => {
  const ws = makeWorkspace('mw-guard-05-');
  try {
    // office-docx
    const office = writeRunFixture(ws, { id: 'office-docx', format: 'docx', stageKind: 'render' });
    const o = (p) => `_dsh/runs/office-docx/${p}`;
    for (const p of ['50_final/candidate/deliverable.docx', '50_final/render-notes.json', '50_final/final-map.json']) {
      assert.equal(decide(ws, 'write', { file_path: o(p) }).deny, false, `office-docx allow ${p}`);
    }
    for (const p of ['50_final/render.json', '50_final/deliverable.txt', '50_final/traceability.json', '50_final/candidate/other.docx', '50_final/candidate/deliverable.docx.bak', '50_final/candidate/nested/deliverable.docx', '50_final/build/textbook.tex', '50_final/unknown.json']) {
      assert.equal(decide(ws, 'write', { file_path: o(p) }).deny, true, `office-docx deny ${p}`);
    }
    // office-pptx and office-pdf behave like office (pdf here is office because latex:false)
    writeRunFixture(ws, { id: 'office-pptx', format: 'pptx' });
    assert.equal(decide(ws, 'write', { file_path: '_dsh/runs/office-pptx/50_final/candidate/deliverable.pptx' }).deny, false);
    assert.equal(decide(ws, 'write', { file_path: '_dsh/runs/office-pptx/50_final/candidate/deliverable.docx' }).deny, true);
    writeRunFixture(ws, { id: 'office-pdf', format: 'pdf' });
    assert.equal(decide(ws, 'write', { file_path: '_dsh/runs/office-pdf/50_final/candidate/deliverable.pdf' }).deny, false);
    assert.equal(decide(ws, 'write', { file_path: '_dsh/runs/office-pdf/50_final/build/x.tex' }).deny, true);

    // latex-pdf
    writeRunFixture(ws, { id: 'latex-pdf', format: 'pdf', latex: true });
    const l = (p) => `_dsh/runs/latex-pdf/${p}`;
    for (const p of ['50_final/build/textbook.tex', '50_final/build/assets/img.png', '50_final/final-map.json', '50_final/render-notes.json', '30_draft/draft.md']) {
      assert.equal(decide(ws, 'write', { file_path: l(p) }).deny, false, `latex allow ${p}`);
    }
    for (const p of ['50_final/candidate/deliverable.pdf', '50_final/render.json', '50_final/deliverable.txt', '50_final/traceability.json', '50_final/build', '50_final/other.txt']) {
      assert.equal(decide(ws, 'write', { file_path: l(p) }).deny, true, `latex deny ${p}`);
    }

    // builtin md / html: every 50_final file is engine-owned
    writeRunFixture(ws, { id: 'builtin-md', format: 'md' });
    for (const p of ['50_final/candidate/deliverable.md', '50_final/final-map.json', '50_final/render-notes.json', '50_final/render.json', '50_final/deliverable.txt', '50_final/traceability.json']) {
      assert.equal(decide(ws, 'write', { file_path: `_dsh/runs/builtin-md/${p}` }).deny, true, `builtin-md deny ${p}`);
    }
    writeRunFixture(ws, { id: 'builtin-html', format: 'html' });
    for (const p of ['50_final/candidate/deliverable.html', '50_final/final-map.json', '50_final/render-notes.json']) {
      assert.equal(decide(ws, 'write', { file_path: `_dsh/runs/builtin-html/${p}` }).deny, true, `builtin-html deny ${p}`);
    }
    assert.equal(decide(ws, 'write', { file_path: '_dsh/runs/builtin-md/30_draft/draft.md' }).deny, false);
    // render.json is denied for every adapter and every stage.
    assert.equal(decide(ws, 'write', { file_path: o('50_final/render.json') }).deny, true);
    assert.equal(decide(ws, 'write', { file_path: l('50_final/render.json') }).deny, true);
    void office;
  } finally {
    cleanup(ws);
  }
});

test('TEST-DSH-GUARD-06: outside the render stage 50_final/** is denied; a completed run unfreezes sources but keeps engine files protected', () => {
  const ws = makeWorkspace('mw-guard-06-');
  try {
    writeRunFixture(ws, { id: 'work-stage', format: 'docx', stageKind: 'work' });
    assert.equal(decide(ws, 'write', { file_path: '_dsh/runs/work-stage/50_final/candidate/deliverable.docx' }).deny, true);
    assert.equal(decide(ws, 'write', { file_path: '_dsh/runs/work-stage/50_final/final-map.json' }).deny, true);
    assert.equal(decide(ws, 'write', { file_path: '_dsh/runs/work-stage/50_final/render-notes.json' }).deny, true);
    assert.equal(decide(ws, 'write', { file_path: '_dsh/runs/work-stage/30_draft/draft.md' }).deny, false);

    writeRunFixture(ws, { id: 'done-run', format: 'md', status: 'completed' });
    assert.equal(decide(ws, 'write', { file_path: '_dsh/runs/done-run/50_final/candidate/deliverable.md' }).deny, true, 'completed is not render');
    assert.equal(decide(ws, 'write', { file_path: '_dsh/runs/done-run/.workflow/state.json' }).deny, true);
    assert.equal(decide(ws, 'write', { file_path: 'requirements/x.json' }).deny, true, 'materials footprint keeps requirements protected');
  } finally {
    cleanup(ws);
  }
  // A completed run alone in a workspace no longer freezes its sources.
  {
    const ws2 = makeWorkspace('mw-guard-06b-');
    try {
      writeRunFixture(ws2, { id: 'done-run', format: 'md', status: 'completed' });
      assert.equal(decide(ws2, 'write', { file_path: 'sources/a.md' }).deny, false, 'sources unfreeze after the run is no longer active');
      assert.equal(decide(ws2, 'write', { file_path: 'sources/new.md' }).deny, false);
    } finally {
      cleanup(ws2);
    }
  }
});

test('TEST-DSH-GUARD-07: Windows normalization — backslashes, drive-relative paths, case-insensitive segments; path traversal resolves before matching', { skip: process.platform !== 'win32' }, () => {
  const ws = makeWorkspace('mw-guard-07-');
  try {
    writeRunFixture(ws, { id: 'run-win', format: 'docx' });
    const relWin = '_dsh\\runs\\run-win\\';
    assert.equal(decide(ws, 'write', { file_path: `${relWin}.WORKFLOW\\State.JSON` }).deny, true);
    assert.equal(decide(ws, 'write', { file_path: `${relWin}00_INTAKE\\MANIFEST.JSONL` }).deny, true);
    assert.equal(decide(ws, 'write', { file_path: `${relWin}50_FINAL\\RENDER.JSON` }).deny, true);
    assert.equal(decide(ws, 'write', { file_path: 'SOURCES\\A.MD' }).deny, true, 'sources dir compare is case-insensitive on win32');
    assert.equal(decide(ws, 'write', { file_path: 'Requirements\\x.json' }).deny, true);
    // path traversal resolves to the protected file
    assert.equal(decide(ws, 'write', { file_path: '_dsh/runs/run-win/30_draft/../.workflow/state.json' }).deny, true);
    assert.equal(decide(ws, 'write', { file_path: '30_draft/../sources/a.md' }).deny, true);
    // absolute path (backslash) to protected file
    const abs = path.join(ws, '_dsh', 'runs', 'run-win', '.workflow', 'state.json');
    assert.equal(decide(ws, 'write', { file_path: abs }).deny, true);
    assert.equal(decide(ws, 'write', { file_path: abs.replaceAll('\\', '/').toUpperCase() }).deny, true, 'drive-letter case-insensitive');
    // ordinary draft with backslashes allowed
    assert.equal(decide(ws, 'write', { file_path: '_dsh\\runs\\run-win\\30_draft\\draft.md' }).deny, false);
    // apply_patch Windows paths
    const patch = `*** Begin Patch\n*** Update File: ${relWin}.workflow\\journal.json\n@@\n-a\n+b\n*** End Patch`;
    assert.equal(decide(ws, 'apply_patch', { input: patch }).deny, true);
  } finally {
    cleanup(ws);
  }
});

test('TEST-DSH-GUARD-08: custom work/deliverables/evidence directories are recognized; runs under a top-level custom work dir are detected', () => {
  const ws = makeWorkspace('mw-guard-08-');
  try {
    writeRunFixture(ws, {
      id: 'custom-run', format: 'docx', work: 'work',
      deliverablesDir: 'out/deliv', evidenceDir: 'out/ev', sources: ['slides'],
    });
    const denied = [
      'out/deliv/final.docx', 'out/ev/report.md',
      'work/runs/custom-run/.workflow/state.json', 'work/runs/custom-run/00_intake/manifest.jsonl',
      'work/runs/custom-run/50_final/render.json', 'work/runs/custom-run/50_final/candidate/other.docx',
      'slides/a.pptx',
      'requirements/x.json', 'deliverables/x/y.md', 'evidence/x/report.md',
    ];
    for (const target of denied) {
      assert.equal(decide(ws, 'write', { file_path: target }).deny, true, `expected DENY ${target}`);
    }
    for (const target of [
      'work/runs/custom-run/30_draft/draft.md',
      'work/runs/custom-run/50_final/candidate/deliverable.docx',
      'work/runs/custom-run/50_final/render-notes.json',
      '.dsh/materials/x.yaml', 'notes.md',
    ]) {
      assert.equal(decide(ws, 'write', { file_path: target }).deny, false, `expected ALLOW ${target}`);
    }
  } finally {
    cleanup(ws);
  }
});

test('TEST-DSH-GUARD-09: createGuard is global/synchronous, ignores non-write tools and missing workspaces, records diagnostics, never throws, and does NOT guard shell tools', async () => {
  clearGuardDiagnostics();
  const ws = makeWorkspace('mw-guard-09-');
  try {
    writeRunFixture(ws, { id: 'run-g', format: 'docx' });
    const env = makeToolEnv({ workspace: ws });
    apply(env.ctx);
    const guard = env.getGuard();
    assert.equal(typeof guard, 'function');
    // shell / read / unrelated tools pass through untouched (shell is NOT protected).
    for (const name of ['pwsh', 'bash', 'terminal_write', 'run_code', 'mcp__anything', 'read', 'grep', 'glob', 'materials_submit', 'ask_user_question', 'write_other']) {
      assert.equal(guard({ name, arguments: { file_path: '_dsh/runs/run-g/.workflow/state.json', command: 'echo x' }, agent: env.agent }), undefined, `${name} must not be blocked`);
    }
    // write/edit/apply_patch/str_replace_editor to protected paths are denied with a reason.
    const targets = [
      { name: 'write', arguments: { file_path: '_dsh/runs/run-g/.workflow/state.json' } },
      { name: 'edit', arguments: { file_path: '_dsh/runs/run-g/00_intake/manifest.jsonl' } },
      { name: 'apply_patch', arguments: { input: '*** Begin Patch\n*** Add File: requirements/x.json\n+{}\n*** End Patch' } },
      { name: 'str_replace_editor', arguments: { command: 'create', path: path.join(ws, '_dsh', 'runs', 'run-g', '50_final', 'render.json') } },
    ];
    for (const call of targets) {
      const denial = guard({ ...call, agent: env.agent });
      assert.ok(denial && typeof denial.reason === 'string', `${call.name} must be denied`);
      assert.match(denial.reason, /materials-workflow 守卫拒绝/);
      assert.match(denial.reason, /best-effort/);
    }
    assert.ok(getGuardDiagnostics().length >= 4);
    // ordinary writes pass.
    assert.equal(guard({ name: 'write', arguments: { file_path: '_dsh/runs/run-g/30_draft/draft.md' }, agent: env.agent }), undefined);
    assert.equal(guard({ name: 'apply_patch', arguments: { input: '*** Begin Patch\n*** Update File: _dsh/runs/run-g/30_draft/draft.md\n@@\n-a\n+b\n*** End Patch' }, agent: env.agent }), undefined);
    // missing agent / unreadable exec: pass through (don't break unrelated calls).
    assert.equal(guard({ name: 'write', arguments: { file_path: '_dsh/runs/run-g/.workflow/state.json' } }), undefined);
    assert.equal(guard({ name: 'write', arguments: null, agent: env.agent }), undefined);
    assert.equal(guard(null), undefined);
    // a guard against a throwing getter never throws.
    const badCtx = { get() { throw new Error('boom'); } };
    const badGuard = createGuard(badCtx);
    assert.equal(badGuard({ name: 'write', arguments: { file_path: 'x' }, agent: env.agent }), undefined);
  } finally {
    cleanup(ws);
  }
});

test('TEST-DSH-GUARD-10: other workspaces ordinary writes are unaffected; within the calling workspace, requirements/evidence/deliverables are always denied even before any run exists', () => {
  const ws = makeWorkspace('mw-guard-10-');
  try {
    // No _dsh, no runs, no .dsh/materials — a plain workspace.
    fs.mkdirSync(path.join(ws, 'deliverables'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    // Ordinary paths are allowed.
    for (const target of ['notes.md', 'src/app.js', 'sources/a.md', 'sources/extra.md', 'test/case.md', '.dsh/materials/presets/custom.yaml']) {
      assert.equal(decide(ws, 'write', { file_path: target }).deny, false, `ordinary write should be allowed: ${target}`);
    }
    // Engine-owned top-level dirs are ALWAYS denied, even without a materials footprint.
    for (const target of ['deliverables/report.md', 'requirements/product.md', 'evidence/log.md']) {
      assert.equal(decide(ws, 'write', { file_path: target }).deny, true, `always-denied engine dir: ${target}`);
    }
    // .workflow is always engine-owned wherever it appears.
    assert.equal(decide(ws, 'write', { file_path: 'src/.workflow/x.json' }).deny, true);
    assert.equal(decide(ws, 'write', { file_path: 'notes/../.workflow/state.json' }).deny, true);
    // Adding a materials footprint does not change ordinary paths.
    writeWorkspacePreset(ws, { id: 'my-preset', command: 'myflow' });
    assert.equal(decide(ws, 'write', { file_path: 'deliverables/report.md' }).deny, true);
    assert.equal(decide(ws, 'write', { file_path: 'src/app.js' }).deny, false, 'other normal paths remain writable');
    // Writes to a different workspace (absolute path outside this workspace) are not blocked by this guard.
    const other = makeWorkspace('mw-guard-other-');
    try {
      writeRunFixture(other, { id: 'other-run', format: 'docx' });
      assert.equal(decide(ws, 'write', { file_path: path.join(other, '_dsh', 'runs', 'other-run', '.workflow', 'state.json') }).deny, false, 'guard only classifies the calling agent workspace');
      assert.equal(decide(ws, 'write', { file_path: path.join(other, 'sources', 'a.md') }).deny, false);
      assert.equal(decide(ws, 'write', { file_path: path.join(other, 'notes.md') }).deny, false);
    } finally {
      cleanup(other);
    }
  } finally {
    cleanup(ws);
  }
});
