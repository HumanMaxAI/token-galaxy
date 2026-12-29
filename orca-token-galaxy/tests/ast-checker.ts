/**
 * AST-only static check for the trusted-worker source graph.
 *
 * Uses the TypeScript parser (the same system compiler as `tsc -p .`), never
 * plain text search, and rejects every bypass listed in the documented worker rules.
 */

import { createRequire } from 'node:module'
import { existsSync, realpathSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'

const ALLOWED_MODULES: Record<string, readonly string[]> = {
  'node:fs': ['constants'],
  'node:fs/promises': ['open', 'opendir', 'readdir', 'lstat', 'realpath'],
  'node:path': ['join', 'relative', 'isAbsolute', 'dirname', 'resolve', 'basename', 'normalize'],
  'node:os': ['homedir', 'tmpdir'],
  'node:zlib': ['createZstdDecompress', 'constants'],
  'node:string_decoder': ['StringDecoder']
}

const TYPE_ONLY_EXTERNAL = new Set(['orca', 'orca/worker'])

const FORBIDDEN_IDENTIFIERS = new Set([
  'require',
  'createRequire',
  'eval',
  'Function',
  'Reflect',
  'Proxy',
  'WebAssembly',
  'fetch',
  'WebSocket',
  'EventSource',
  'console',
  '__dirname',
  '__filename',
  'global',
  'globalThis',
  'window',
  'self'
])

const FORBIDDEN_PROPERTY_NAMES = new Set([
  'constructor',
  '__proto__',
  'prototype',
  'binding',
  'dlopen',
  'report',
  'getBuiltinModule',
  'mainModule',
  'moduleLoadList'
])

const FORBIDDEN_MEMBER_NAMES_ON_PROCESS = new Set([
  'platform',
  'getuid'
])

let cachedTypeScript: any = null

export function loadTypeScript(): any {
  if (cachedTypeScript) return cachedTypeScript
  const require = createRequire(import.meta.url)
  const candidates: string[] = []
  try {
    candidates.push(require.resolve('typescript'))
  } catch {
    // Try global installations below.
  }
  const pathSeparator = process.platform === 'win32' ? ';' : ':'
  for (const directory of (process.env.PATH ?? '').split(pathSeparator)) {
    if (!directory) continue
    const tscPath = join(directory, 'tsc')
    if (!existsSync(tscPath)) continue
    try {
      const real = realpathSync(tscPath)
      candidates.push(dirname(dirname(real)))
    } catch {
      // Ignore a broken PATH entry.
    }
  }
  candidates.push(
    '/opt/homebrew/lib/node_modules/typescript',
    '/usr/local/lib/node_modules/typescript',
    '/usr/lib/node_modules/typescript'
  )
  for (const candidate of candidates) {
    try {
      const loaded = require(candidate)
      if (loaded && typeof loaded.createSourceFile === 'function') {
        cachedTypeScript = loaded
        return loaded
      }
    } catch {
      // Try the next candidate.
    }
  }
  throw new Error('typescript_not_found')
}

function normalizeKey(input: string): string {
  return normalize(input).replace(/^\.\//, '')
}

function resolveRelative(
  fromFile: string,
  specifier: string,
  files: Map<string, string>
): string | null {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) return null
  const base = normalizeKey(join(dirname(fromFile), specifier))
  const candidates = [base, `${base}.ts`, `${base}.mts`, `${base}/index.ts`]
  for (const candidate of candidates) {
    const key = normalizeKey(candidate)
    if (files.has(key)) return key
  }
  return null
}

export function checkWorkerAst(
  inputSources: Record<string, string>,
  entry = 'src/worker.ts'
): string[] {
  const ts = loadTypeScript()
  const violations: string[] = []
  const files = new Map<string, string>()
  for (const [key, value] of Object.entries(inputSources)) {
    files.set(normalizeKey(key), value)
  }
  const normalizedEntry = normalizeKey(entry)
  if (!files.has(normalizedEntry)) {
    return [`${normalizedEntry}: missing_entry`]
  }
  const initial: string[] = []
  for (const key of files.keys()) {
    if (key === normalizedEntry || (key.startsWith('src/worker/') && key.endsWith('.ts') && !key.endsWith('.d.ts'))) {
      initial.push(key)
    }
  }
  const parsed = new Map<string, any>()
  const parse = (key: string): any => {
    const existing = parsed.get(key)
    if (existing) return existing
    const source = files.get(key)
    if (source === undefined) return null
    const sf = ts.createSourceFile(key, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    parsed.set(key, sf)
    return sf
  }

  // Resolve the reachable relative-import closure (including all worker files).
  const scanned = new Set<string>([normalizedEntry])
  for (const key of initial) scanned.add(key)
  const queue = [...scanned]
  while (queue.length > 0) {
    const key = queue.shift() as string
    const sf = parse(key)
    if (!sf) continue
    const visitImports = (node: any): void => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const spec = node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
          ? node.moduleSpecifier.text
          : null
        if (spec && (spec.startsWith('./') || spec.startsWith('../'))) {
          const resolved = resolveRelative(key, spec, files)
          if (!resolved) {
            violations.push(`${key}: unresolved_import:${spec}`)
          } else if (!scanned.has(resolved)) {
            scanned.add(resolved)
            queue.push(resolved)
          }
        }
      }
      ts.forEachChild(node, visitImports)
    }
    visitImports(sf)
  }

  const topLevelConsts = new Map<string, Set<string>>()
  for (const key of scanned) {
    const sf = parse(key)
    const names = new Set<string>()
    for (const statement of sf.statements) {
      if (ts.isVariableStatement(statement)) {
        const declarations = statement.declarationList.declarations
        for (const declaration of declarations) {
          if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text)
        }
      }
    }
    topLevelConsts.set(key, names)
  }

  const openBindings = new Map<string, string>()
  let openCallCount = 0

  const allowedNamed = (moduleName: string): readonly string[] =>
    Object.hasOwn(ALLOWED_MODULES, moduleName) ? ALLOWED_MODULES[moduleName] : []

  const validateImport = (key: string, node: any): void => {
    if (ts.isImportEqualsDeclaration(node)) {
      violations.push(`${key}: import_equals`)
      return
    }
    if (!ts.isImportDeclaration(node)) return
    const spec = node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
      ? node.moduleSpecifier.text
      : ''
    const clause = node.importClause
    const typeOnly = Boolean(clause && clause.isTypeOnly)
    if (spec.startsWith('./') || spec.startsWith('../')) return
    if (typeOnly) {
      if (!TYPE_ONLY_EXTERNAL.has(spec) && !Object.hasOwn(ALLOWED_MODULES, spec)) {
        violations.push(`${key}: type_only_import:${spec}`)
      }
      return
    }
    if (!Object.hasOwn(ALLOWED_MODULES, spec)) {
      violations.push(`${key}: module_not_allowed:${spec}`)
      return
    }
    if (!clause || clause.name || !clause.namedBindings) {
      violations.push(`${key}: import_form:${spec}`)
      return
    }
    if (ts.isNamespaceImport(clause.namedBindings)) {
      violations.push(`${key}: namespace_import:${spec}`)
      return
    }
    if (!ts.isNamedImports(clause.namedBindings)) {
      violations.push(`${key}: import_form:${spec}`)
      return
    }
    const allowed = allowedNamed(spec)
    for (const element of clause.namedBindings.elements) {
      if (element.isTypeOnly) continue
      const imported = element.propertyName ? element.propertyName.text : element.name.text
      if (!allowed.includes(imported)) {
        violations.push(`${key}: named_import_not_allowed:${spec}:${imported}`)
        continue
      }
      if (imported === 'open') {
        openBindings.set(key, element.name.text)
      }
    }
  }

  const validateExport = (key: string, node: any): void => {
    if (!ts.isExportDeclaration(node)) return
    if (!node.moduleSpecifier) return
    const spec = ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : ''
    if (spec.startsWith('./') || spec.startsWith('../')) return
    if (!Object.hasOwn(ALLOWED_MODULES, spec)) {
      violations.push(`${key}: reexport_module_not_allowed:${spec}`)
      return
    }
    const allowed = allowedNamed(spec)
    if (!node.exportClause) {
      violations.push(`${key}: reexport_star:${spec}`)
      return
    }
    if (ts.isNamespaceExport(node.exportClause)) {
      violations.push(`${key}: reexport_namespace:${spec}`)
      return
    }
    if (!ts.isNamedExports(node.exportClause)) return
    for (const element of node.exportClause.elements) {
      const name = element.propertyName ? element.propertyName.text : element.name.text
      if (!allowed.includes(name)) {
        violations.push(`${key}: reexport_not_allowed:${spec}:${name}`)
      }
    }
  }

  for (const key of scanned) {
    const sf = parse(key)
    const consts = topLevelConsts.get(key) ?? new Set<string>()
    const filename = key
    const visit = (node: any, ancestors: any[]): void => {
      if (ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node)) {
        validateImport(filename, node)
      }
      if (ts.isExportDeclaration(node)) {
        validateExport(filename, node)
      }
      if (ts.isMetaProperty(node)) {
        violations.push(`${filename}: meta_property`)
      }
      if (ts.isPropertyAccessExpression(node)) {
        const property = node.name && node.name.text
        if (FORBIDDEN_PROPERTY_NAMES.has(property)) {
          violations.push(`${filename}: forbidden_property:${property}`)
        }
      }
      if (ts.isElementAccessExpression(node)) {
        const expression = node.expression
        if (ts.isIdentifier(expression)) {
          if (
            expression.text === 'process' ||
            expression.text === 'globalThis' ||
            expression.text === 'global' ||
            expression.text === 'window' ||
            expression.text === 'self'
          ) {
            violations.push(`${filename}: computed_access:${expression.text}`)
          }
        }
        if (ts.isStringLiteral(node.argumentExpression)) {
          if (FORBIDDEN_PROPERTY_NAMES.has(node.argumentExpression.text)) {
            violations.push(`${filename}: forbidden_property:${node.argumentExpression.text}`)
          }
        }
      }
      if (ts.isIdentifier(node)) {
        const name = node.text
        if (FORBIDDEN_IDENTIFIERS.has(name)) {
          violations.push(`${filename}: forbidden_identifier:${name}`)
        }
        if (name === 'process') {
          const parent = ancestors[ancestors.length - 1]
          const isPropertyExpression =
            parent &&
            ts.isPropertyAccessExpression(parent) &&
            parent.expression === node
          if (!isPropertyExpression) {
            violations.push(`${filename}: process_escape`)
          } else {
            const property = parent.name && parent.name.text
            if (!FORBIDDEN_MEMBER_NAMES_ON_PROCESS.has(property)) {
              violations.push(`${filename}: process_property:${property}`)
            }
          }
        }
        const localOpen = openBindings.get(filename)
        if (localOpen && name === localOpen) {
          const parent = ancestors[ancestors.length - 1]
          if (
            parent &&
            (ts.isCallExpression(parent) && parent.expression === node)
          ) {
            openCallCount += 1
            let enclosingFunction: any = null
            for (let index = ancestors.length - 1; index >= 0; index--) {
              const candidate = ancestors[index]
              if (ts.isFunctionDeclaration(candidate)) {
                enclosingFunction = candidate
                break
              }
              if (ts.isArrowFunction(candidate) || ts.isFunctionExpression(candidate)) {
                enclosingFunction = candidate
                break
              }
            }
            const nameOk =
              enclosingFunction &&
              enclosingFunction.name &&
              enclosingFunction.name.text === 'openReadOnlyFile'
            if (!nameOk) {
              violations.push(`${filename}: open_outside_wrapper`)
            }
            if (parent.arguments.length !== 2) {
              violations.push(`${filename}: open_arguments`)
            } else {
              const flags = parent.arguments[1]
              const flagsOk =
                ts.isIdentifier(flags) && consts.has(flags.text)
              if (!flagsOk) {
                violations.push(`${filename}: open_flags_not_const`)
              }
            }
          } else if (
            !(
              ancestors[ancestors.length - 1] &&
              ts.isImportSpecifier(ancestors[ancestors.length - 1])
            )
          ) {
            violations.push(`${filename}: open_escaped`)
          }
        }
      }
      if (ts.isCallExpression(node)) {
        if (node.expression && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          violations.push(`${filename}: dynamic_import`)
        }
        if (ts.isIdentifier(node.expression)) {
          const name = node.expression.text
          if (name === 'require' || name === 'eval' || name === 'Function') {
            violations.push(`${filename}: forbidden_call:${name}`)
          }
        }
        if (ts.isPropertyAccessExpression(node.expression)) {
          const property = node.expression.name && node.expression.name.text
          const inner = node.expression.expression
          if (
            property === 'call' &&
            inner &&
            ts.isPropertyAccessExpression(inner) &&
            inner.name &&
            inner.name.text === 'host'
          ) {
            violations.push(`${filename}: host_call`)
          }
        }
      }
      if (ts.isNewExpression(node)) {
        if (ts.isIdentifier(node.expression)) {
          const name = node.expression.text
          if (name === 'Function' || name === 'Proxy' || name === 'WebAssembly') {
            violations.push(`${filename}: forbidden_constructor:${name}`)
          }
        }
      }
      ts.forEachChild(node, (child: any) => visit(child, [...ancestors, node]))
    }
    visit(sf, [])
  }

  if (openCallCount > 1) {
    violations.push(`worker: multiple_open_calls:${openCallCount}`)
  }
  return violations
}
