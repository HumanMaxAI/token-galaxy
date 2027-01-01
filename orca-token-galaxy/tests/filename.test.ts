import { assert, describe, test } from 'orca/testing'
import {
  exportFilename,
  galaxyExportFilename,
  insightsExportFilename,
  localDateStamp
} from '../src/export/filename'

const SINGAPORE = 'Asia/Singapore'
const UTC = 'UTC'

describe('export file names', () => {
  test('use the local calendar date of the fixed clock, not UTC', () => {
    const instant = new Date('2027-01-01T16:30:00Z')
    assert.equal(localDateStamp(instant, SINGAPORE), '2027-01-02')
    assert.equal(localDateStamp(instant, UTC), '2027-01-01')
  })

  test('Galaxy names include grouping and Wide/Square shape', () => {
    const instant = new Date('2027-01-01T16:30:00Z')
    assert.equal(
      galaxyExportFilename('wide', 'model', instant, SINGAPORE),
      'token-galaxy-by-model-2027-01-02.png'
    )
    assert.equal(
      galaxyExportFilename('wide', 'agent', instant, SINGAPORE),
      'token-galaxy-by-tool-2027-01-02.png'
    )
    assert.equal(
      galaxyExportFilename('square', 'model', instant, SINGAPORE),
      'token-galaxy-by-model-square-2027-01-02.png'
    )
    assert.equal(
      galaxyExportFilename('square', 'agent', instant, SINGAPORE),
      'token-galaxy-by-tool-square-2027-01-02.png'
    )
  })

  test('Insights names use the same local date without view details', () => {
    const instant = new Date('2027-01-01T16:30:00Z')
    assert.equal(
      insightsExportFilename(instant, SINGAPORE),
      'token-insights-2027-01-02.png'
    )
    assert.equal(insightsExportFilename(instant, UTC), 'token-insights-2027-01-01.png')
  })

  test('the date comes from save time and changes after local midnight', () => {
    const beforeMidnight = new Date('2027-01-01T15:59:00Z')
    const afterMidnight = new Date('2027-01-01T16:01:00Z')
    assert.equal(
      exportFilename('galaxy', 'wide', 'model', beforeMidnight, SINGAPORE),
      'token-galaxy-by-model-2027-01-01.png'
    )
    assert.equal(
      exportFilename('galaxy', 'wide', 'model', afterMidnight, SINGAPORE),
      'token-galaxy-by-model-2027-01-02.png'
    )
    assert.equal(
      exportFilename('insights', 'wide', 'model', beforeMidnight, SINGAPORE),
      'token-insights-2027-01-01.png'
    )
    assert.equal(
      exportFilename('insights', 'wide', 'model', afterMidnight, SINGAPORE),
      'token-insights-2027-01-02.png'
    )
  })

  test('the same day and view always produce the same name without a counter', () => {
    const morning = new Date('2027-01-02T01:00:00Z')
    const evening = new Date('2027-01-02T15:00:00Z')
    const first = exportFilename('galaxy', 'square', 'agent', morning, SINGAPORE)
    const second = exportFilename('galaxy', 'square', 'agent', evening, SINGAPORE)
    assert.equal(first, 'token-galaxy-by-tool-square-2027-01-02.png')
    assert.equal(second, first)
    assert.ok(!first.includes('(1)'))
  })
})
