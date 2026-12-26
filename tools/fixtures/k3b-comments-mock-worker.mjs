// K3 B 评论空态夹具的本地接口替身（worker 线程，避开主线程 spawnSync 阻塞）。
// 域名由 tools/fixtures/bili-mock-preload.mjs 拼进路径第一段；不联网、不碰真实缓存。
import { parentPort, workerData } from 'node:worker_threads'
import { createServer } from 'node:http'

const scenario = workerData.scenario
const hasTotal = scenario === 'emptyButTotal' ? 3 : (scenario.startsWith('top') ? 1 : 0)
const VIEW = {
  code: 0,
  data: {
    aid: 999, bvid: 'BV1mock00001', title: 'K3B 评论夹具',
    desc: '', owner: { name: '夹具UP', mid: 456 },
    stat: { view: 1, reply: hasTotal }, pages: [{ cid: 789, page: 1, duration: 60 }], duration: 60,
  },
}
const top = {
  rpid: 101, ctime: 1700000000, like: 1, state: 0, rcount: scenario === 'topNoSubs' ? 1 : (scenario === 'topWithSubs' ? 1 : 0),
  member: { uname: 'U1', mid: 1 },
  content: { message: '顶层有楼中楼但本次为空' },
}
const sub = {
  rpid: 201, ctime: 1700000000, like: 0, state: 0, rcount: 0,
  member: { uname: 'U2', mid: 2 },
  content: { message: '子回复一条' },
}
const page = (replies, allCount) => ({ code: 0, data: { replies, cursor: { next: 0, is_end: true, all_count: allCount } } })

const server = createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1')
  const seg = u.pathname.replace(/^\//, '')
  const slash = seg.indexOf('/')
  const host = slash < 0 ? seg : seg.slice(0, slash)
  const path = slash < 0 ? '/' : seg.slice(slash)
  const key = `${host}${path}`
  const send = (obj, status = 200) => {
    const body = JSON.stringify(obj)
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) })
    res.end(body)
  }
  if (key === 'api.bilibili.com/x/web-interface/view') return send(VIEW)
  if (key === 'api.bilibili.com/x/v2/reply/main') {
    if (scenario === 'fail') return send({ code: -1, message: 'mock reply failure' })
    if (scenario === 'empty0') return send(page([], 0))
    if (scenario === 'emptyButTotal') return send(page([], 3))
    if (scenario === 'topNoSubs' || scenario === 'topWithSubs') return send(page([top], 1))
  }
  if (key === 'api.bilibili.com/x/v2/reply/reply') {
    if (scenario === 'topWithSubs') return send({ code: 0, data: { replies: [sub], page: { count: 1 } } })
    return send({ code: 0, data: { replies: [], page: { count: 0 } } })
  }
  return send({ code: -404, message: `K3B mock 没有这条路由：${key}` }, 404)
})

server.listen(0, '127.0.0.1', () => {
  parentPort.postMessage({ port: server.address().port })
})
