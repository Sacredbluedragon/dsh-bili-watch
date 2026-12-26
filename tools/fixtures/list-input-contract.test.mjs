import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveListLimit, listLimitUsage, toolLimitDescription } from '../../lib/list-input.mjs'
import { FLAGS, flagValueError } from '../../lib/params.mjs'

test('limit has one shared domain, but resolves omission per command only after admission', () => {
  assert.equal(Object.hasOwn(FLAGS.limit, 'def'), false)
  assert.ok(flagValueError('limit', '0'))
  for (const command of ['search', 'hot']) {
    const omitted = resolveListLimit(command, undefined)
    assert.ok(Number.isInteger(omitted) && omitted >= 1)
    assert.equal(resolveListLimit(command, '3'), 3)
    assert.equal(resolveListLimit(command, '25'), 25) // page size is not the business limit
    assert.equal(listLimitUsage(command), `[--limit ${omitted}]`)
    assert.ok(toolLimitDescription().includes(`${command} 默认 ${omitted}`))
  }
})
