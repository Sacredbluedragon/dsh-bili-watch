// C549 假 B 站：同一个 BV 三个分 P（1/2/10），服务 view / nav / playurl 路由。
//   用于真 CLI 写 P2/P10 产物，验证撤回 -pN 名字认领后改由账本目录绑定支持清理。
import { parentPort } from 'node:worker_threads'
import { createServer } from 'node:http'

const BV = 'BVC54900001X'
const VIEW = {
  code: 0,
  data: {
    bvid: BV, aid: 1234567, title: 'C549 归属绑定夹具',
    owner: { name: 'fixture', mid: 1 }, stat: { view: 1, reply: 1 },
    // viewOf 按 pages.length 校验 p 是否越界，要写 P10 就得有 ≥10 个 page。
    pages: Array.from({ length: 10 }, (_, i) => ({ cid: 111111 + i * 1000, page: i + 1, duration: 8 })),
    duration: 80,
  },
}
const NAV = { code: 0, data: { isLogin: true, uname: 'fixture', mid: 1, level_info: { current_level: 6 }, wbi_img: { img_url: 'https://i0.hdslb.com/x.png', sub_url: 'https://i0.hdslb.com/y.png' } } }
const JSON_H = { 'content-type': 'application/json; charset=utf-8' }
let PORT = 0
const server = createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1')
  const raw = u.pathname.replace(/^\//, '')
  const slash = raw.indexOf('/')
  const host = slash < 0 ? raw : raw.slice(0, slash)
  const path = slash < 0 ? '/' : raw.slice(slash)
  const key = host + path
  const send = (obj) => {
    const body = JSON.stringify(obj)
    res.writeHead(200, { ...JSON_H, 'content-length': Buffer.byteLength(body) })
    res.end(body)
  }
  if (key === 'api.bilibili.com/x/web-interface/view') return send(VIEW)
  if (key === 'api.bilibili.com/x/web-interface/nav') return send(NAV)
  if (u.pathname === '/api.bilibili.com/x/player/wbi/v2') {
    // 字幕主通道：给一条按 cid 区分的字幕轨，供 text 命令真走字幕落 `<kind>-pN.txt`。
    return send({ code: 0, data: { subtitle: { subtitles: [{ lan: 'zh-CN', subtitle_url: `//api.bilibili.com/subtitle.json?cid=${u.searchParams.get('cid') || ''}` }] } } })
  }
  if (key === 'api.bilibili.com/subtitle.json') {
    const cid = u.searchParams.get('cid')
    const content = String(cid) === '112111' ? '第二分P字幕BBB' : String(cid) === '120111' ? '第十分P字幕JJJ' : '第一分P字幕AAA'
    return send({ body: [{ from: 0, to: 2, content }] })
  }
  if (key === 'api.bilibili.com/x/player/playurl') {
    return send({ code: 0, data: { durl: [{ url: `http://127.0.0.1:${PORT}/video.bin` }] } })
  }
  if (u.pathname === '/video.bin') {
    const buf = Buffer.alloc(2048, 7)
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': buf.length })
    return res.end(buf)
  }
  return send({ code: -404, message: 'no route ' + key })
})
server.listen(0, '127.0.0.1', () => {
  PORT = server.address().port
  parentPort.postMessage({ port: PORT, bv: BV })
})
