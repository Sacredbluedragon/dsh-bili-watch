import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveCommentCount } from '../../lib/list-input.mjs'
import { topComments, REPLY_LIMITS } from '../../lib/bili-api.mjs'

// 固定当前公开值作外部观察，不用生产常量计算期望。
test('comments 顶层条数：沿用 Number 整数语法，遗漏和明确无效分开', () => {
  for (const [raw, value] of [[undefined, 10], ['', 10], ['3', 3], ['3.0', 3], ['2e2', 200], ['1', 1]]) {
    assert.deepEqual(resolveCommentCount(raw), { ok: true, value })
  }
  for (const raw of ['0', '201', '1.5', 'wat', ' ']) {
    assert.deepEqual(resolveCommentCount(raw), { ok: false, why: `✗ comments 条数需为 1–200 的整数，收到「${raw}」` })
  }
})
test('抓取助手原有宽容回退不等于 CLI 接受零；内部省略取 10、请求分片仍由抓取层决定', async () => {
  const urls = []
  const reply = n => ({ rpid: n, content: { message: '匿名-' + n } })
  const get = async url => {
    const u = new URL(url)
    assert.equal(u.origin + u.pathname, 'https://api.bilibili.com/x/v2/reply/main')
    assert.equal(u.searchParams.get('oid'), '999')
    urls.push(u)
    return { code: 0, data: { cursor: { is_end: true, all_count: 12 }, replies: Array.from({ length: 12 }, (_, i) => reply(i + 1)) } }
  }
  for (const want of [undefined, 0, 'bad']) {
    const got = await topComments({ get, clip: s => s }, 999, want)
    assert.deepEqual(got.list.map(x => x.rpid), [1,2,3,4,5,6,7,8,9,10])
    assert.equal(got.shown, 10)
  }
  assert.equal(REPLY_LIMITS.maxTop, 200)
  assert.deepEqual(urls.map(u => u.searchParams.get('ps')), ['20','20','20'])
})
