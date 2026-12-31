/** Pure QR protocol: upstream confirmation is not proof of local persistence. */
type Fields = Record<string, unknown>
const field = (v: unknown, key: string): unknown =>
  v !== null && typeof v === 'object' ? (v as Fields)[key] : undefined

export function parseQrChallenge(body: unknown): {url: string; key: string} | null {
  const data = field(body, 'data'), url = field(data, 'url'), key = field(data, 'qrcode_key')
  return typeof url === 'string' && url !== '' && typeof key === 'string' && key !== '' ? {url, key} : null
}

export type QrPollState = 'confirmed' | 'waiting' | 'scanned' | 'expired' | 'unknown'
export function classifyQrPoll(body: unknown): QrPollState {
  // Accept the historical waiting/scanned/expired numeric-string map keys;
  // confirmation has always required numeric zero.
  switch (field(field(body, 'data'), 'code')) {
    case 0: return 'confirmed'
    case 86101: case '86101': return 'waiting'
    case 86090: case '86090': return 'scanned'
    case 86038: case '86038': return 'expired'
    default: return 'unknown'
  }
}

export type PollStep =
  | {act:'ok';state:'ok';why:''}
  | {act:'stop';state:'expired'|'error';why:string}
  | {act:'retry';state:'unknown';why:string}
  | {act:'wait';state:'waiting'|'scanned';why:''}
const whyOf = (j: unknown, fallback: string): string => {
  const why = field(j, 'why')
  return typeof why === 'string' && why ? why : fallback
}
const succeeds = (j:unknown):boolean => {
  const ok = field(j, 'ok')
  // Compatibility for the historical state-only reader. Explicit
  // negative/invalid ok never means a successful local write.
  return ok === undefined || ok === true
}
export function pollStep(j: unknown): PollStep {
  const state = field(j, 'state')
  if (state === 'ok' && succeeds(j)) return {act:'ok',state,why:''}
  if (state === 'expired' || state === 'error') return {act:'stop',state,why:whyOf(j,'')}
  if (state === 'waiting' || state === 'scanned') return {act:'wait',state,why:''}
  return {act:'retry',state:'unknown',why:whyOf(j,'后端没有返回状态')}
}
export function checkStep(j: unknown): {state:'ok'|'expired'|'unknown';why:string} {
  const state = field(j,'state')
  if (state === 'ok' && succeeds(j)) return {state,why:whyOf(j,'凭证有效')}
  if (state === 'expired') return {state,why:whyOf(j,'凭证已失效')}
  return {state:'unknown',why:whyOf(j,'暂时无法确认：未取得预期的接口数据')}
}
