import { assert, describe, test } from 'orca/testing'
import { parseStandalonePayload } from '../src/standalone/payload'

const TZ = 'Asia/Singapore'

describe('standalone payload', () => {
  test('keeps model names with HTML/script text as plain strings', () => {
    const evil = '</script><img src=x onerror=alert(1)>&'
    const text = JSON.stringify({
      dataset: {
        formatVersion: 1,
        sources: [
          {
            sourceId: 'src_1',
            agent: 'deepseek',
            timezone: TZ,
            coverage: { from: '2026-04-05', to: '2026-04-05' },
            rows: [{ date: '2026-04-05', model: evil, totalTokens: 42 }]
          }
        ]
      },
      insights: { spend: [{ month: '2026-04', usd: 1.5, tokens: 42 }] }
    })
    const parsed = parseStandalonePayload(text)
    assert.equal(parsed.dataset.sources.length, 1)
    assert.equal(parsed.dataset.sources[0].rows[0].model, evil)
    assert.equal(parsed.dataset.sources[0].rows[0].totalTokens, 42)
    assert.equal(parsed.insights, JSON.stringify({ spend: [{ month: '2026-04', usd: 1.5, tokens: 42 }] }))
  })

  test('malformed or invalid embedded data falls back to an empty dataset', () => {
    assert.equal(parseStandalonePayload('not json').dataset.sources.length, 0)
    assert.equal(
      parseStandalonePayload(
        JSON.stringify({
          dataset: {
            formatVersion: 1,
            sources: [
              {
                sourceId: 'src_1',
                agent: 'codex',
                timezone: TZ,
                coverage: { from: '2026-04-05', to: '2026-04-05' },
                rows: [{ date: '2026-02-30', model: 'gpt', totalTokens: 1 }]
              }
            ]
          }
        })
      ).dataset.sources.length,
      0
    )
  })

  test('accepts valid sources and omits null insights', () => {
    const parsed = parseStandalonePayload(
      JSON.stringify({
        dataset: {
          formatVersion: 1,
          sources: [
            {
              agent: 'claude-code',
              timezone: TZ,
              coverage: { from: '2026-04-05', to: '2026-04-06' },
              rows: [
                { date: '2026-04-05', model: 'claude-sonnet-4-6', totalTokens: 100 },
                { date: '2026-04-06', model: 'claude-opus-4-7', totalTokens: 200 }
              ]
            }
          ]
        }
      })
    )
    assert.equal(parsed.dataset.sources[0].rows.length, 2)
    assert.equal(parsed.dataset.sources[0].sourceId, 'standalone-0')
    assert.equal(parsed.insights, null)
  })
})
