import { assert, describe, test } from 'orca/testing'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { DEFAULT_BUNDLE } from '../src/panel/default-data'
import { LOCAL_LOADING_DESCRIPTION } from '../src/panel/local-usage'

const pluginRoot = fileURLToPath(new URL('../', import.meta.url))
const repoRoot = fileURLToPath(new URL('../../', import.meta.url))

async function loadTool(): Promise<any> {
  const url = new URL('../../tools/check-public-package.mjs', import.meta.url).href
  return import(url)
}

describe('release documentation and public package', () => {
  test('manifest, READMEs and public plugin files match the approved wording', async () => {
    const manifest = JSON.parse(
      readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8')
    ) as Record<string, any>
    const tool = await loadTool()
    assert.equal(
      manifest.description,
      "Shows daily token usage per model. Reads Claude Code, Codex and DeepSeek Harness records automatically; imports Gemini CLI, OpenCode (including OpenRouter models), Antigravity and Cursor usage from JSON. Runs with your user account's access; written to only read usage records. No network requests."
    )
    assert.equal(manifest.execution, 'trusted-worker')
    assert.equal(manifest.main, 'src/worker.ts')
    assert.deepEqual(manifest.capabilities, [{ kind: 'storage:own' }])
    assert.equal(manifest.engines.orca, '>=1.4.325')
    for (const key of ['commands', 'events', 'hooks', 'statusBarItems', 'mcpServers']) {
      assert.ok(!manifest.contributes[key], key)
    }

    const files = tool.collectPluginFiles(pluginRoot)
    assert.deepEqual(tool.checkPublicPackage(files), [])
    assert.equal(existsSync(`${pluginRoot}/node_modules`), false)

    const englishPhrases = [
      'What you are approving',
      'Orca does not sandbox it',
      'What it reads:',
      'What it does not read or keep:',
      'What it saves:',
      'Where:',
      'Network:',
      'Whose usage:',
      'Updates:',
      'Stop or delete:'
    ]
    for (const relative of ['README.md', '../README.md']) {
      const text = readFileSync(`${pluginRoot}/${relative}`, 'utf8')
      for (const phrase of englishPhrases) {
        assert.ok(text.includes(phrase), `${relative} missing ${phrase}`)
      }
    }
    const zh = readFileSync(`${repoRoot}/README.zh-CN.md`, 'utf8')
    for (const phrase of [
      '你批准的是什么',
      '读什么',
      '不读、不存什么',
      '存什么',
      '存在哪',
      '联网',
      '统计谁的用量',
      '更新',
      '停用和删除',
      '首次打开',
      '清除数据确认'
    ]) {
      assert.ok(zh.includes(phrase), `zh README missing ${phrase}`)
    }
    const pluginReadme = readFileSync(`${pluginRoot}/README.md`, 'utf8')
    assert.ok(pluginReadme.includes('First open:'))
    assert.ok(pluginReadme.includes('Clear data confirmation:'))

    const stale = [
      ['no', 'worker'].join(' '),
      ['no', 'log', 'scanning'].join(' '),
      ['sandboxed', 'ui'].join('-')
    ]
    for (const relative of ['README.md', 'README.zh-CN.md', 'orca-token-galaxy/README.md']) {
      const text = readFileSync(`${repoRoot}/${relative}`, 'utf8').toLowerCase()
      for (const phrase of stale) {
        assert.ok(!text.includes(phrase), `${relative} still contains ${phrase}`)
      }
    }
  })

  test('manifest description fits the marketplace limit', () => {
    const manifest = JSON.parse(
      readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8')
    ) as Record<string, any>
    assert.equal(typeof manifest.description, 'string')
    assert.ok(
      manifest.description.length <= 300,
      `manifest description is ${manifest.description.length} characters; the marketplace limit is 300`
    )
  })

  test('first-open text matches the panel and READMEs disclose calls and active hours', () => {
    const rootReadme = readFileSync(`${repoRoot}/README.md`, 'utf8')
    const pluginReadme = readFileSync(`${pluginRoot}/README.md`, 'utf8')
    const zh = readFileSync(`${repoRoot}/README.zh-CN.md`, 'utf8')
    assert.ok(rootReadme.includes(LOCAL_LOADING_DESCRIPTION))
    assert.ok(pluginReadme.includes(LOCAL_LOADING_DESCRIPTION))
    assert.ok(zh.includes(LOCAL_LOADING_DESCRIPTION))
    for (const text of [rootReadme, pluginReadme]) {
      assert.ok(text.includes('call counts'))
      assert.ok(text.includes('which hours of each day had activity'))
      assert.ok(!text.includes('keeps only'))
    }
    assert.ok(zh.includes('调用次数'))
    assert.ok(zh.includes('每天哪些小时有活动'))
    assert.ok(!zh.includes('只取出日期'))
  })

  test('DEFAULT_BUNDLE is exactly empty', () => {
    assert.equal(DEFAULT_BUNDLE.id, '')
    assert.deepEqual(DEFAULT_BUNDLE.files, [])
    assert.equal(DEFAULT_BUNDLE.insights, undefined)
    assert.deepEqual(Object.keys(DEFAULT_BUNDLE).sort(), ['files', 'id'])
  })

  test('release check fails on a non-empty DEFAULT_BUNDLE or a home-path file', async () => {
    const tool = await loadTool()
    const manifest = readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8')
    const valid: Record<string, string> = {
      'orca-plugin.json': manifest,
      'README.md': '# Token Galaxy\n',
      'src/panel/default-data.ts':
        "export const DEFAULT_BUNDLE: { id: string; files: string[]; insights?: string } = { id: '', files: [] }\n"
    }
    assert.deepEqual(tool.checkPublicPackage(valid), [])
    const homePath = ['', 'Users', 'someone', 'file.txt'].join('/')
    const withHome = {
      ...valid,
      'src/extra.ts': `export const path = '${homePath}'\n`
    }
    const homeErrors = tool.checkPublicPackage(withHome)
    assert.ok(homeErrors.some((item: string) => item.startsWith('home_path:')))
    const nonEmpty = {
      ...valid,
      'src/panel/default-data.ts':
        "export const DEFAULT_BUNDLE = { id: 'bundle', files: ['x'] }\n"
    }
    assert.ok(
      tool
        .checkPublicPackage(nonEmpty)
        .some((item: string) => item === 'default_bundle_not_empty')
    )
    const withNodeModules = {
      ...valid,
      'node_modules/pkg/index.js': 'module.exports = 1\n'
    }
    assert.ok(
      tool
        .checkPublicPackage(withNodeModules)
        .some((item: string) => item.startsWith('unexpected_file:'))
    )
  })
})
