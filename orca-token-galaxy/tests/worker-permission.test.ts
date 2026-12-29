import { assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as workerMain from '../src/worker'
import { createUsageBackend } from '../src/worker/worker-core'
import { fsActivity, resetFsActivity } from '../src/worker/fs-access'
import {
  MemoryStorage,
  claudeAssistant,
  jsonLines,
  makeTempDir,
  removeDir,
  snapshotTree,
  writeTextFile
} from './helpers'

describe('activate and HOME injection', () => {
  test('activate only registers the handler and makes zero filesystem calls', async () => {
    resetFsActivity()
    const host = mockHost()
    const worker = await mountWorker(workerMain, { host })
    assert.equal(fsActivity().calls, 0)
    assert.equal(fsActivity().opens, 0)
    assert.equal(host.calls.length, 0)
    await worker.deactivate()
  })

  test('internal backend refuses a missing home instead of falling back to real HOME', () => {
    let threw = false
    try {
      createUsageBackend(new MemoryStorage(), { home: '' })
    } catch {
      threw = true
    }
    assert.equal(threw, true)
  })
})

function testDir(pluginRoot: string, prefix: string): string {
  mkdirSync(join(pluginRoot, '.orca'), { recursive: true })
  return mkdtempSync(join(pluginRoot, '.orca', prefix))
}

function runPermission(
  pluginRoot: string,
  home: string,
  script: string,
  argv: string[]
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(
    process.execPath,
    [
      '--permission',
      `--allow-fs-read=${pluginRoot}`,
      `--allow-fs-read=${home}`,
      script,
      ...argv
    ],
    { encoding: 'utf8' }
  )
  return {
    status: result.status,
    stdout: String(result.stdout ?? ''),
    stderr: String(result.stderr ?? '')
  }
}

describe('runtime permission model', () => {
  test('real worker code runs while writes, spawn and TCP are denied and HOME stays unchanged', () => {
    const pluginRoot = fileURLToPath(new URL('../', import.meta.url))
    const work = testDir(pluginRoot, 'perm-')
    try {
      writeTextFile(
        work,
        'tsconfig.json',
        JSON.stringify({
          extends: '../../tsconfig.json',
          compilerOptions: {
            module: 'commonjs',
            moduleResolution: 'node',
            noEmit: false,
            outDir: './build',
            rootDir: '../..'
          },
          include: [
            '../../src/worker.ts',
            '../../src/worker/*.ts',
            '../../src/data/auto-usage.ts'
          ]
        })
      )
      writeTextFile(work, 'package.json', JSON.stringify({ type: 'commonjs' }))
      const compiled = spawnSync('tsc', ['-p', join(work, 'tsconfig.json')], {
        encoding: 'utf8'
      })
      assert.equal(compiled.status, 0, String(compiled.stderr ?? ''))

      const home = join(work, 'home')
      writeTextFile(
        home,
        '.claude/projects/proj/11111111-1111-1111-1111-111111111111.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'perm-1',
            timestamp: '2026-12-29T01:00:00Z',
            input: 100,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0
          })
        ])
      )
      const before = snapshotTree(home)
      const realHome = homedir()
      const harness = [
        "const path = require('node:path')",
        'const home = process.argv[2]',
        'const realHome = process.argv[3]',
        'if (!process.permission || process.permission.has("fs.read", realHome)) {',
        '  console.log(JSON.stringify({ error: "real_home_allowed" }))',
        '  process.exit(2)',
        '}',
        'const workerModule = require("./build/src/worker.js")',
        'const { createUsageBackend } = require("./build/src/worker/worker-core.js")',
        'const data = new Map()',
        'const storage = {',
        '  get: async (key) => data.has(key) ? JSON.parse(JSON.stringify(data.get(key))) : null,',
        '  set: async (key, value) => { data.set(key, JSON.parse(JSON.stringify(value))) },',
        '  delete: async (key) => { data.delete(key) },',
        '  keys: async () => [...data.keys()]',
        '};',
        ';(async () => {',
        '  const backend = createUsageBackend(storage, {',
        '    home,',
        '    timezone: () => "Asia/Singapore",',
        '    uid: BigInt(process.getuid()),',
        '    platform: process.platform,',
        '    now: () => Date.parse("2026-12-29T12:00:00Z")',
        '  })',
        '  const result = await backend.handleRefresh({}, null)',
        '  const registered = []',
        '  const fakeOrca = {',
        '    panels: { handle: (name) => { registered.push(name); return { dispose() {} } } },',
        '    storage: { get: async () => null, set: async () => {}, delete: async () => {}, keys: async () => [] },',
        '    grantedCapabilities: ["storage:own"],',
        '    log: () => {},',
        '    host: { call: async () => { throw new Error("should not be called") } }',
        '  };',
        '  workerModule.default(fakeOrca)',
        '  console.log(JSON.stringify({',
        '    status: result.status,',
        '    filesRead: result.counts.filesRead,',
        '    registered,',
        '    realHomeAllowed: process.permission.has("fs.read", realHome)',
        '  }));',
        '})().catch(() => { console.log(JSON.stringify({ error: "internal" })); process.exit(3) });'
      ].join('\n')
      writeTextFile(work, 'run.cjs', harness)
      const normal = runPermission(pluginRoot, home, join(work, 'run.cjs'), [home, realHome])
      assert.equal(normal.status, 0, normal.stderr)
      const normalJson = JSON.parse(normal.stdout.trim()) as {
        status: string
        filesRead: number
        registered: string[]
        realHomeAllowed: boolean
      }
      assert.equal(normalJson.status, 'ok')
      assert.equal(normalJson.filesRead, 1)
      assert.deepEqual(normalJson.registered, ['usage.refresh', 'usage.clear'])
      assert.equal(normalJson.realHomeAllowed, false)
      assert.deepEqual(snapshotTree(home), before)

      const writeScript = [
        "const fs = require('node:fs')",
        "try { fs.writeFileSync(process.argv[2], 'x'); console.log(JSON.stringify({ code: 'ALLOWED' })) }",
        "catch (error) { console.log(JSON.stringify({ code: error.code || error.name })) }"
      ].join('\n')
      writeTextFile(work, 'write.cjs', writeScript)
      const writeResult = runPermission(pluginRoot, home, join(work, 'write.cjs'), [
        join(home, 'written.txt')
      ])
      assert.match(writeResult.stdout, /ERR_ACCESS_DENIED/)
      assert.deepEqual(snapshotTree(home), before)

      const spawnScript = [
        "const cp = require('node:child_process')",
        "try { cp.execFileSync('/usr/bin/true'); console.log(JSON.stringify({ code: 'ALLOWED' })) }",
        "catch (error) { console.log(JSON.stringify({ code: error.code || error.name })) }"
      ].join('\n')
      writeTextFile(work, 'spawn.cjs', spawnScript)
      const spawnResult = runPermission(pluginRoot, home, join(work, 'spawn.cjs'), [])
      assert.match(spawnResult.stdout, /ERR_ACCESS_DENIED/)

      const netScript = [
        "const net = require('node:net')",
        'let done = false',
        'const finish = (code) => { if (done) return; done = true; console.log(JSON.stringify({ code })); process.exit(0) }',
        'try {',
        "  const socket = net.connect(9, '127.0.0.1')",
        "  socket.on('error', (error) => finish(error.code || error.name))",
        "  socket.on('connect', () => finish('ALLOWED'))",
        '} catch (error) { finish(error.code || error.name) }',
        'setTimeout(() => finish("TIMEOUT"), 1500)'
      ].join('\n')
      writeTextFile(work, 'net.cjs', netScript)
      const netResult = runPermission(pluginRoot, home, join(work, 'net.cjs'), [])
      assert.match(netResult.stdout, /ERR_ACCESS_DENIED/)
    } finally {
      removeDir(work)
    }
  })
})
