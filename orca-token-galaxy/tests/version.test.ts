import { assert, describe, test } from 'orca/testing'
import { readFileSync } from 'node:fs'
import { PRODUCT_SUBTITLE, PRODUCT_TITLE, PRODUCT_VERSION } from '../src/brand'

function readText(relative: string): string {
  return readFileSync(new URL(relative, import.meta.url), 'utf8')
}

describe('product version', () => {
  test('is defined once in brand.ts and matches the manifest, pyproject and package', () => {
    assert.equal(PRODUCT_TITLE, 'Token Galaxy')
    assert.equal(PRODUCT_SUBTITLE, 'My State of AI')
    assert.ok(!PRODUCT_SUBTITLE.endsWith('.'))
    const manifest = JSON.parse(readText('../orca-plugin.json')) as { version: string }
    assert.equal(manifest.version, PRODUCT_VERSION)
    assert.match(
      readText('../../pyproject.toml'),
      new RegExp(`^version = "${PRODUCT_VERSION}"$`, 'm')
    )
    assert.match(
      readText('../../token_galaxy/__init__.py'),
      new RegExp(`^__version__ = "${PRODUCT_VERSION}"$`, 'm')
    )
  })
})
