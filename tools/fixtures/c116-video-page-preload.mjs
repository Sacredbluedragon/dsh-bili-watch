// C116: only the transport is synthetic; look.mjs parses the target, selects the page and reads its XML.
import { appendFileSync } from 'node:fs'
import net from 'node:net'
import http from 'node:http'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'

const bv = 'BV1Cid7Ab9Q2'
const aid = 708114
const cids = [81401, 81593, 81274]
const trace = process.env.BW_C116_REQUEST_LOG
if (!trace) throw new Error('C116 isolated request trace is required')
const record = (kind, id) => appendFileSync(trace, JSON.stringify({ kind, id }) + '\n')
const deny = (kind) => () => {
  record('blocked', kind)
  throw new Error('C116 unexpected network request')
}

net.Socket.prototype.connect = deny('socket')
http.request = http.get = https.request = https.get = deny('http')
syncBuiltinESMExports()

globalThis.fetch = async (input, init) => {
  const u = new URL(input?.url ?? input)
  const headers = new Headers(init?.headers ?? input?.headers)
  const cookie = headers.get('cookie')
  if (headers.has('authorization') ||
    (cookie && cookie !== 'buvid3=0123456789ABCDEF0123456789ABCDEFinfoc; LIVE_BUVID=AUTO2017312312312312; PVID=1')) {
    return deny('credentials')()
  }
  if (u.origin === 'https://api.bilibili.com' && u.pathname === '/x/web-interface/view' && u.searchParams.get('bvid') === bv) {
    record('view', bv)
    return Response.json({ code: 0, data: {
      aid, title: 'C116 independent three-page fixture', duration: 180, owner: { name: 'fixture' },
      pages: cids.map((cid, i) => ({ cid, duration: 40 + i * 20, part: 'Part ' + (i + 1) })),
    } })
  }
  if (u.origin === 'https://comment.bilibili.com' && /^\/[0-9]+\.xml$/.test(u.pathname)) {
    const cid = Number(u.pathname.slice(1, -4))
    record('dm', cid)
    // Return valid XML even for an unexpected CID so only checking rc/payload shape is not enough.
    return new Response('<i><d p="3,1,25,16777215">C116-CID-' + cid + '</d></i>')
  }
  if (u.origin === 'https://api.bilibili.com' && u.pathname === '/x/v2/reply/main') {
    record('reply', Number(u.searchParams.get('oid')))
    return Response.json({ code: 0, data: { replies: [1, 2, 3].map(i => ({
      rpid: i, member: { mid: i, uname: 'fixture-' + i }, content: { message: 'reply-' + i }, like: 0, rcount: 0,
    })), cursor: { is_end: true, all_count: 3 } } })
  }
  return deny('unexpected endpoint')()
}
