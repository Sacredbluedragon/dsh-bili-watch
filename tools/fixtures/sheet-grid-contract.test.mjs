import assert from 'node:assert/strict'
import test from 'node:test'
import { FLAGS } from '../../lib/params.mjs'
import { sheetPlan, parseGrid, gridScaleOverflow } from '../../lib/sheet-plan.mjs'

test('declared default matches a plan with no explicit grid; empty is not omission in the plan API', () => {
  const [cols, rows] = FLAGS.grid.def.split('x').map(Number)
  const plan = sheetPlan({ dur: 90 })
  assert.deepEqual([plan.cols, plan.rows, plan.n], [cols, rows, cols * rows])
  assert.throws(() => sheetPlan({ grid: '' }), /格子格式/)
  assert.deepEqual(parseGrid(' 01X02 '), { cols: 1, rows: 2, n: 2 })
})

test('factor errors, unsafe products and bounded large plans remain three different cases', () => {
  for (const g of ['0x2', '1x2x3', '9007199254740992x1']) {
    assert.equal(parseGrid(g), null)
    assert.equal(gridScaleOverflow(g), false)
    assert.throws(() => sheetPlan({ grid: g }), /格子格式/)
  }
  const overflow = '9007199254740991x2'
  assert.equal(parseGrid(overflow), null)
  assert.ok(gridScaleOverflow(overflow))
  assert.throws(() => sheetPlan({ grid: overflow }), /网格规模过大/)
  const p = sheetPlan({ grid: '65x64', dur: 90 })
  assert.equal(p.n, 4160)
  assert.equal(p.times.length, 4096)
  assert.equal(p.truncated, true)
})
