import { listedJpgs } from './frame-members.mjs'

/** One request's effective grid. Local overview and an unknown BV duration intentionally differ. */
export type SamplingSource = 'generic' | 'bv' | 'local'
export function autoStep(dur: number): number {
  return dur > 900 ? 20 : dur > 300 ? 10 : dur > 120 ? 5 : 2
}
export function resolveStep(step: number | string | null | undefined, duration: number | null | undefined,
                            source: SamplingSource = 'generic'): number {
  const dur = duration ?? 0
  const provided = Number(step)
  const interval = provided > 0 ? provided : source === 'local'
    ? (dur > 0 ? Math.max(2, Math.round(dur / 20)) : 5) : autoStep(dur)
  return source === 'bv' && !(dur > 0) ? Math.max(10, interval) : interval
}

type Batch = { step?: unknown; scene?: unknown; times?: unknown; frames?: number; files?: unknown }
/** Match the request and prove that the frame reader will not drop an apparent point hit.
 * Complete disk membership is checked separately by framesBatchComplete. For legacy
 * count-only batches, canonical names on disk (not parseable aliases) are the evidence. */
export function sameSampling(m: Batch, step: number, scene: boolean, points: readonly number[] | null,
                             names: readonly string[] | null, disk: readonly string[]): boolean {
  if (m.step !== step || m.scene !== scene) return false
  if (!points) return m.times == null
  const times = m.times
  if (!Array.isArray(times) || times.length !== points.length || !points.every((t, i) => t === times[i])) return false
  if (!names) return true // historical pure-check API; production supplies the producer's canonical list
  const wanted = new Set(names)
  const listed = listedJpgs(m)
  if (listed.length) return new Set(listed).size === listed.length && listed.every(f => wanted.has(f))
  const present = new Set(disk)
  return names.reduce((n, f) => n + Number(present.has(f)), 0) === m.frames
}

type Segment = { point: number } | { start: number; end: number }
function segment(s: string): Segment {
  const clock = (m: string, sec: string) => Number(m) * 60 + Number(sec)
  let m = /^(\d+):(\d+(?:\.\d+)?)-(\d+):(\d+(?:\.\d+)?)$/.exec(s)
  if (m) return {start:clock(m[1]!,m[2]!),end:clock(m[3]!,m[4]!)}
  m = /^(\d+)-(\d+)$/.exec(s)
  if (m) return {start:Number(m[1]),end:Number(m[2])}
  m = /^(\d+):(\d+(?:\.\d+)?)$/.exec(s)
  if (m) return {point:clock(m[1]!,m[2]!)}
  if (/^\d+(?:\.\d+)?$/.test(s)) return {point:Number(s)}
  throw new Error(`--at 时间格式错：${s}（支持 750 / 12:30 / 12:30-13:10）`)
}

// Skip only a run of *identical rounded seconds*. Inside a binary exponent
// band all doubles are integer multiples of one quantum. Adding step therefore
// advances by a fixed integer number of quanta, except an exact half-quantum
// tie: the first addition may realign to even. Verify two equal advances.
// Never jump across the next band, rounding boundary, or inclusive loop end.
function denseSuccessor(t:number, step:number, next:number, stop:number):number {
  if (!(t > 0) || next >= stop) return next
  const stride = next - t
  if (next + step - next !== stride) return next
  // log2 may round up immediately below an exact power of two.
  const power = 2 ** Math.floor(Math.log2(t))
  const bandEnd = t < power ? power : power * 2
  const fence = Math.min(bandEnd, Math.round(t) + 0.5, stop)
  // Product and sum are exact on this band's integer-quantum grid. Bound
  // n below 2^53; leave the last increment to normal IEEE addition.
  const n = Math.min(2 ** 48, Math.floor((fence - t) / stride) - 1)
  if (n < 2) return next
  const jump = t + n * stride
  return jump < fence && jump > next ? jump : next
}

type PointPlan = { kind: 'ready'; seconds: number[]; warning: string | null }
               | { kind: 'deferred'; reason: string }
// For offline previews only, a finite work budget avoids expanding an arbitrary
// request. Reaching it is neither a media failure nor a new execution limit.
function requestPlan(expr:string, dur:number|null, step:number, budget:number, preview:boolean):PointPlan {
  const duration = Number(dur)
  const known = Number.isFinite(duration) && duration > 0
  const values = new Set<number>()
  let outside = false, iterations = 0, deferred = ''
  const add = (s:number) => {
    const t = Math.round(s)
    if (!Number.isFinite(t)) throw new Error('--at 时间值过大')
    if (known && t >= duration) outside = true
    else values.add(t)
  }
  for (const item of expr.split(',')) {
    const s = item.trim()
    if (!s) continue
    const part = segment(s)
    if ('point' in part) {
      if (++iterations > budget) deferred ||= '范围过密或过长，预演未展开'
      if (!deferred) add(part.point)
      continue
    }
    if (part.start > part.end) throw new Error(`--at 区间起点大于终点：${s}`)
    if (!known) {
      if (!preview) throw new Error('--at 无法确认当前分 P 时长，请改用单个时间点')
      deferred ||= '时长未知，给 --dur 秒数可展开区间'
      continue
    }
    if (part.end >= duration) outside = true
    // A known tail cannot become valid as this ascending range advances. Only preview
    // skips its expansion; other segments still validate and may contribute points.
    if (preview && Number.isFinite(part.start) && Math.round(part.start) >= duration) {
      outside = true
      continue
    }
    if (deferred) continue
    const stepSec = step > 0 ? step : 5
    const last = Math.min(part.end,duration)
    const stop = last + 0.001
    for (let t = part.start; t <= stop;) {
      if (++iterations > budget) { deferred = '范围过密或过长，预演未展开'; break }
      add(t)
      const next = t + stepSec
      if (next === t) throw new Error('--at 区间或步长超出可表示的精度')
      // Offline preview counts legacy ticks against its explicit work budget.
      t = !preview && stepSec < 1 / 32 ? denseSuccessor(t,stepSec,next,stop) : next
    }
  }
  if (deferred) return {kind:'deferred',reason:deferred}
  const why = `--at 超出当前分 P 的可抽帧范围（时长 ${duration} 秒）`
  if (!values.size) throw new Error(outside ? `${why}，请指定早于片尾的时刻` : '--at 请指定时间点或区间')
  return {kind:'ready', seconds:[...values].sort((a,b)=>a-b), warning: outside ? `${why}，仅抽取范围内的时刻` : null}
}

export function parseAtTimes(expr:string, dur:number|null, step:number, warn?:(s:string)=>void):number[]|null {
  if (!expr) return null
  const p = requestPlan(String(expr),dur,Number(step),Infinity,false)
  if (p.kind !== 'ready') throw new Error(p.reason)
  if (p.warning) warn?.(p.warning)
  return p.seconds
}

export function previewAtTimes(expr:string,dur:number|null,step:number,budget:number):PointPlan {
  return requestPlan(expr,dur,step,budget,true)
}
