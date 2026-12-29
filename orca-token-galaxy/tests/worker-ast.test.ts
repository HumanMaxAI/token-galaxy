import { assert, describe, test } from 'orca/testing'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { checkWorkerAst } from './ast-checker'

function realSources(): Record<string, string> {
  const sources: Record<string, string> = {}
  sources['src/worker.ts'] = readFileSync(
    new URL('../src/worker.ts', import.meta.url),
    'utf8'
  )
  sources['src/data/auto-usage.ts'] = readFileSync(
    new URL('../src/data/auto-usage.ts', import.meta.url),
    'utf8'
  )
  const workerDir = fileURLToPath(new URL('../src/worker/', import.meta.url))
  for (const name of readdirSync(workerDir).sort()) {
    if (!name.endsWith('.ts') || name.endsWith('.d.ts')) continue
    sources[`src/worker/${name}`] = readFileSync(
      new URL(`../src/worker/${name}`, import.meta.url),
      'utf8'
    )
  }
  return sources
}

function withEvilFile(code: string): Record<string, string> {
  const sources = realSources()
  sources['src/worker/evil.ts'] = code
  return sources
}

describe('static AST check', () => {
  test('the real worker source graph passes with one wrapped open call', () => {
    const sources = realSources()
    const violations = checkWorkerAst(sources)
    assert.deepEqual(violations, [])
    assert.ok(sources['src/worker.ts'].includes('activateWithOptions'))
    assert.ok(sources['src/worker/fs-access.ts'].includes('openReadOnlyFile'))
  })

  test('all documented bypasses fail the AST check', () => {
    const bypasses: Array<[string, string]> = [
      ['getBuiltinModule', "const x = process.getBuiltinModule('child_process')"],
      ['concat property', "const x = globalThis['fe' + 'tch']; x('http://127.0.0.1')"],
      ['Reflect.get', "const x = Reflect.get(globalThis, 'fetch'); x('http://127.0.0.1')"],
      ['constructor chain', "const x = (function () {}).constructor.constructor('return process')()"],
      ['process.binding', "const x = process.binding('fs')"],
      ['process.dlopen', "const x = process.dlopen({ exports: {} } as any, 'x')"],
      ['process.report', 'const x = process.report.getReport()'],
      ['computed process', "const x = process['getBuiltinModule']('node:fs')"],
      ['require', "const x = require('node:fs')"],
      ['eval', "const x = eval('1')"],
      ['new Function', "const x = new Function('return 1')"],
      ['dynamic import', "const x = await import('./other')"],
      ['createRequire', "import { createRequire } from 'node:module'"],
      ['default import', "import fs from 'node:fs/promises'"],
      ['readFile import', "import { readFile } from 'node:fs/promises'"],
      ['readFileSync import', "import { readFileSync } from 'node:fs'"],
      ['namespace import', "import * as z from 'node:zlib'"],
      ['reexport star', "export * from 'node:child_process'"],
      ['reexport named child', "export { spawnSync } from 'node:child_process'"],
      ['reexport named fs', "export { readFileSync } from 'node:fs'"],
      ['worker_threads', "import { Worker } from 'node:worker_threads'"],
      ['WebSocket', "const w = new WebSocket('ws://127.0.0.1')"],
      ['EventSource', "const e = new EventSource('http://127.0.0.1')"],
      ['fetch', "const r = await fetch('http://127.0.0.1')"],
      ['console', "console.log('x')"],
      ['process.env', 'const x = process.env.HOME'],
      ['globalThis.process', 'const x = globalThis.process'],
      ['computed cast globalThis', "const x = (globalThis as any)['process']"],
      ['orca.host.call', "orca.host.call('notifications.show', {})"],
      ['import.meta', 'const x = import.meta.url'],
      ['open outside wrapper', "import { open } from 'node:fs/promises'; export async function bad(p: string) { return open(p, 0) }"],
      ['two open wrappers', "import { open } from 'node:fs/promises'; const A = 0; export async function openReadOnlyFile(p: string) { return open(p, A) }"]
    ]
    for (const [name, code] of bypasses) {
      const violations = checkWorkerAst(withEvilFile(code))
      assert.ok(violations.length > 0, `${name} was not rejected`)
    }
  })

  test('open flags must be a top-level const and the wrapper must be named', () => {
    const base = "import { open } from 'node:fs/promises'\n"
    const dynamicFlags = `${base}export async function openReadOnlyFile(p: string, flags: number) { return open(p, flags) }\n`
    const dynamicViolations = checkWorkerAst({ 'src/worker.ts': dynamicFlags })
    assert.ok(dynamicViolations.some((item) => item.includes('open_flags_not_const')))

    const wrongFunction = `${base}const FLAGS = 0\nexport async function other(p: string) { return open(p, FLAGS) }\n`
    const wrongFunctionViolations = checkWorkerAst({ 'src/worker.ts': wrongFunction })
    assert.ok(wrongFunctionViolations.some((item) => item.includes('open_outside_wrapper')))

    const good = `${base}const FLAGS = 0\nexport async function openReadOnlyFile(p: string) { return open(p, FLAGS) }\n`
    assert.deepEqual(checkWorkerAst({ 'src/worker.ts': good }), [])
  })

  test('an unreferenced file in the worker directory is still checked', () => {
    const violations = checkWorkerAst(withEvilFile("export const x = process.getBuiltinModule('vm')"))
    assert.ok(violations.length > 0)
  })
})
