// C548 假 B 站：同一个 BV 两个分 P，只服务 ocr 链路需要的 view / nav / playurl 路由。
import { parentPort } from 'node:worker_threads'
import { createServer } from 'node:http'

const BV = 'BVC54800001X'
const VIEW = {
  code: 0,
  data: {
    bvid: BV, aid: 1234567, title: 'C548 OCR 双分P夹具',
    owner: { name: 'fixture', mid: 1 }, stat: { view: 1, reply: 1 },
    pages: [{ cid: 111111, page: 1, duration: 8 }, { cid: 222222, page: 2, duration: 8 }],
    duration: 16,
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
  // playurl：给个能下载的直链（downloadTo 在本夹具里被 exec-hook 拦掉，不会真请求；这里兜底）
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
