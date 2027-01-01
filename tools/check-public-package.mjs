#!/usr/bin/env node
/**
 * Public package check for Token Galaxy.
 *
 * Copies are expected to follow PUBLIC_ALLOWLIST (no node_modules, reports,
 * evidence or local files). Scans text for home paths, emails, UUID literals
 * outside synthetic tests/fixtures, private-key shapes and stale "no worker"
 * wording, and requires DEFAULT_BUNDLE to be exactly empty.
 */

import { readdirSync, readFileSync, lstatSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PUBLIC_ALLOWLIST_PATTERNS = [
  /^orca-plugin\.json$/,
  /^README\.md$/,
  /^tsconfig\.json$/,
  /^\.gitattributes$/,
  /^\.gitignore$/,
  /^images\/[^/]+\.(?:png|jpe?g|webp)$/,
  /^src\/(?:.+\/)*[^/]+\.(?:ts|css|html)$/,
  /^fixtures\/[^/]+\.json$/,
  /^tests\/(?:.+\/)*[^/]+\.(?:ts|html)$/
]

export const STALE_PHRASES = ['no worker', 'no log scanning', 'sandboxed-ui']

export const PLUGIN_DESCRIPTION =
  "Shows daily token usage per model across your AI coding tools. Reads Claude Code, Codex and DeepSeek Harness records automatically. Gemini CLI, OpenCode (including models used through OpenRouter), Antigravity and Cursor usage can be added by importing JSON files made with the scripts in the GitHub repository. Runs a background program with your user account's access; it is written to only read usage records and makes no network requests."

const FORBIDDEN_PATTERNS = [
  ['home_path', /\/Users\/[A-Za-z0-9._-]+\//],
  ['home_path', /\/home\/[A-Za-z0-9._-]+\//],
  ['home_path', /[A-Za-z]:\\Users\\/],
  ['email', /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
  ['private_key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['secret_shape', /(?:sk-|ghp_|AKIA)[A-Za-z0-9_-]{16,}/]
]

const UUID_LITERAL =
  /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/

export function isAllowedPublicPath(relativePath) {
  return PUBLIC_ALLOWLIST_PATTERNS.some((pattern) => pattern.test(relativePath))
}

export function isEmptyDefaultBundleSource(source) {
  return /export\s+const\s+DEFAULT_BUNDLE\s*(?::[^=]+)?=\s*\{\s*id:\s*''\s*,\s*files:\s*\[\s*\]\s*\}/.test(
    source
  )
}

export function checkPublicPackage(files) {
  const errors = []
  for (const [relativePath, content] of Object.entries(files)) {
    if (!isAllowedPublicPath(relativePath)) {
      errors.push(`unexpected_file:${relativePath}`)
    }
    if (typeof content !== 'string') {
      errors.push(`not_text:${relativePath}`)
      continue
    }
    const lower = content.toLowerCase()
    for (const phrase of STALE_PHRASES) {
      if (lower.includes(phrase)) errors.push(`stale_phrase:${relativePath}:${phrase}`)
    }
    for (const [name, pattern] of FORBIDDEN_PATTERNS) {
      if (pattern.test(content)) errors.push(`${name}:${relativePath}`)
    }
    if (
      !relativePath.startsWith('tests/') &&
      !relativePath.startsWith('fixtures/') &&
      UUID_LITERAL.test(content)
    ) {
      errors.push(`uuid_literal:${relativePath}`)
    }
  }
  const defaultBundle = files['src/panel/default-data.ts']
  if (typeof defaultBundle !== 'string') {
    errors.push('missing_default_bundle')
  } else if (!isEmptyDefaultBundleSource(defaultBundle)) {
    errors.push('default_bundle_not_empty')
  }
  const manifestText = files['orca-plugin.json']
  if (typeof manifestText !== 'string') {
    errors.push('missing_manifest')
  } else {
    try {
      const manifest = JSON.parse(manifestText)
      if (manifest.description !== PLUGIN_DESCRIPTION) {
        errors.push('manifest_description_mismatch')
      }
      if (manifest.execution !== 'trusted-worker') errors.push('manifest_execution')
      if (manifest.main !== 'src/worker.ts') errors.push('manifest_main')
      const capabilities = Array.isArray(manifest.capabilities)
        ? manifest.capabilities.map((item) => item && item.kind)
        : []
      if (capabilities.length !== 1 || capabilities[0] !== 'storage:own') {
        errors.push('manifest_capabilities')
      }
      const contributes = manifest.contributes ?? {}
      for (const key of ['commands', 'events', 'hooks', 'statusBarItems', 'mcpServers']) {
        if (contributes[key] && contributes[key].length > 0) {
          errors.push(`manifest_contribution:${key}`)
        }
      }
    } catch {
      errors.push('manifest_invalid_json')
    }
  }
  return errors
}

export function collectPluginFiles(pluginDir) {
  const files = {}
  const walk = (directory, prefix) => {
    for (const name of readdirSync(directory).sort()) {
      if (name === '.orca' || name === 'node_modules' || name === '.DS_Store') continue
      const full = join(directory, name)
      const rel = prefix === '' ? name : `${prefix}/${name}`
      const stat = lstatSync(full)
      if (stat.isDirectory()) {
        walk(full, rel)
      } else if (stat.isFile()) {
        files[rel] = readFileSync(full, 'utf8')
      }
    }
  }
  walk(pluginDir, '')
  return files
}

function main() {
  const args = process.argv.slice(2)
  let pluginDir = join(fileURLToPath(new URL('..', import.meta.url)), 'orca-token-galaxy')
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--plugin-dir' && args[index + 1]) {
      pluginDir = args[index + 1]
      index += 1
    }
  }
  const files = collectPluginFiles(pluginDir)
  const errors = checkPublicPackage(files)
  console.log(JSON.stringify({ ok: errors.length === 0, fileCount: Object.keys(files).length, errors }, null, 2))
  if (errors.length > 0) process.exit(1)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
}
