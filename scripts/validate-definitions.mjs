#!/usr/bin/env node
/**
 * Validate built-in + optional workspace/user workflow definitions.
 *
 * Usage: node scripts/validate-definitions.mjs [--workspace <dir>] [--allow-missing-templates]
 * Exit code 0 only when no error diagnostics exist and every referenced template exists.
 */
import path from 'node:path'
import process from 'node:process'
import { loadDefinitions } from '../src/definitions/registry.js'

const args = process.argv.slice(2)
const workspaceIndex = args.indexOf('--workspace')
const workspace = workspaceIndex >= 0 && args[workspaceIndex + 1]
  ? path.resolve(args[workspaceIndex + 1])
  : process.cwd()
const requireTemplates = !args.includes('--allow-missing-templates')

const defs = await loadDefinitions(workspace, { requireTemplates })
const errors = defs.diagnostics.filter(d => d.level === 'error')
const warnings = defs.diagnostics.filter(d => d.level !== 'error')

console.log(`workspace: ${workspace}`)
console.log(`definitions: workflows=${Object.keys(defs.workflows).length} presets=${Object.keys(defs.presets).length} rubrics=${Object.keys(defs.rubrics).length} commands=${Object.keys(defs.commands).length}`)
console.log(`templates: present=${defs.templates.present.length} missing=${defs.templates.missing.length}`)

if (warnings.length > 0) {
  console.log(`warnings (${warnings.length}):`)
  for (const warning of warnings.slice(0, 30)) console.log(`  [${warning.level}] ${warning.code || ''} ${warning.file || ''} ${warning.path || ''} ${warning.message || ''}`.trim())
  if (warnings.length > 30) console.log(`  … ${warnings.length - 30} more`)
}

if (errors.length > 0) {
  console.error(`errors (${errors.length}):`)
  for (const error of errors) console.error(`  [${error.code || 'error'}] ${error.file || ''} ${error.path || ''} ${error.message || ''}`.trim())
}

if (!defs.ok || errors.length > 0 || (requireTemplates && defs.templates.missing.length > 0)) {
  console.error('DEFINITIONS INVALID')
  process.exit(1)
}

console.log('DEFINITIONS OK')
