import { appendFileSync, readFileSync } from 'node:fs'

const loopback = `http://127.0.0.1:${process.env.BW_MOCK_PORT}`
const localFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input?.url ?? input)
  if (url.origin !== loopback) throw new Error(`夹具阻止外部请求：${url.hostname}`)
  if (url.pathname === '/media/fixture.mp4') {
    appendFileSync(process.env.BW_TEXT_MEDIA_LOG, 'media\n')
    const file = process.env.BW_TEXT_MEDIA
    if (!file) return new Response('fixture media unavailable', { status: 503 })
    return new Response(readFileSync(file), { headers: { 'content-type': 'video/mp4' } })
  }
  const response = await localFetch(input, { ...init, redirect: 'error' })
  if (url.pathname === '/api.bilibili.com/x/web-interface/view') {
    const view = await response.json()
    view.data.pages.push({ cid: 790, page: 2, duration: 6 })
    return Response.json(view)
  }
  return response
}

// 先装回环白名单，再复用项目的 B 站域名改写。
await import('./bili-mock-preload.mjs')
