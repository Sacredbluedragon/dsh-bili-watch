import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveListLimit, listLimitUsage, toolLimitDescription, resolveSearchDays, toolSearchDaysParameter, searchDaysHelp, searchDaysReadme } from '../../lib/list-input.mjs'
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

test('search-day admission, SDK projection and post-admission resolution', () => {
  assert.equal(resolveSearchDays(undefined), FLAGS.days.def)
  assert.ok(searchDaysHelp().includes('传 0 不限时间'))
  assert.ok(searchDaysReadme().includes('传 0 表示不限时间'))
  for (const text of [searchDaysHelp(), toolSearchDaysParameter().description]) assert.match(text,/只排实际取回的结果：pubdate 按发布时间降序，click 或不传按播放量降序/)
  if (FLAGS.days.def === 0) {
    assert.equal(searchDaysHelp().split('；')[0], '不传或传 0 不限时间')
    assert.equal(searchDaysReadme(), '不传或传 0 表示不限时间')
  } else {
    for (const doc of [searchDaysHelp(), searchDaysReadme(), toolSearchDaysParameter().description]) {
      assert.ok(doc.includes('近 ' + FLAGS.days.def + ' 天'))
    }
  }
  assert.equal(resolveSearchDays('0'), 0)
  assert.equal(resolveSearchDays('2'), 2)
  assert.ok(flagValueError('days', '-1'))
  assert.ok(flagValueError('days', ''))
  assert.equal(flagValueError('days', '0'), null)
  const half = flagValueError('days', '0.5') === null
  assert.equal(toolSearchDaysParameter().type, half ? 'number' : 'integer')
  if (half) assert.equal(resolveSearchDays('0.5'), 0.5)
})
