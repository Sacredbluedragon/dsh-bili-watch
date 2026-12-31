// BV transcription effects and lifecycle. The CLI owns dependency discovery, transport,
 // presentation and IPC; this module owns decisions and the per-part execution sequence.
import {completeBody,cachedSpeech,readSpeechFile,prepareSpeechDir,bindSpeechFile,publishableSpeech,type Speech} from './bv-asr.mjs'
import {messageOf,type WorkerResult,type Lock,type Runtime} from './nonbv-types.mjs'
import {interpretSpeech,makeAsrInvocation} from './recognition-execution.mjs'
type View={p:number;cid:number|string|undefined;dur:number}
type Gate={ok:true}|{ok:false;why:string}
type Audio={bandwidth?:number;baseUrl?:string;base_url?:string}
type Playurl={code?:number;message?:string;data?:{dash?:{audio?:Audio[]}}}

type SpeechOptions={model?:string;timeoutMs?:number;p?:number;ffmpeg?:string;selectedView?:View|null;cacheOnly?:boolean;active?:(()=>void)|null;direct?:boolean}
type ProcessOptions={timeoutMs?:number;label?:string;windowsHide?:boolean;maxBuffer?:number;encoding?:string;stdio?:string[];env?:Record<string,string|undefined>}
export type BvSpeechRuntime=Pick<Runtime,'tuning'|'findFfmpeg'|'asrNotReadyWhy'|'asrScriptTag'|'tryLock'|'unlock'|'verifyAsr'|'asrFailWhy'|'error'> & {
  asrReady():boolean; viewOf(bv:string,page:number):Promise<View>;canRunAsr(dur:number):Gate;
  jget(url:string):Promise<Playurl|null>;asrUnitDir(root:string,bv:string):string;cacheDir():string;join(...path:string[]):string;
  existsSync(path:string):boolean;mkdirSync(path:string,options:{recursive:true}):void;
  heartbeat(lock:Lock,options:{onLost:(e:{why:string})=>void}):{stop():void};
  readFileSync(path:string,encoding:'utf8'):string;
  writeFileSync(path:string,data:string,encoding:'utf8'|{encoding:'utf8';flag:'wx'}):void;attemptId():string;copyExclusive(from:string,to:string):void;unlinkSync(path:string):void;
  runVisible(bin:string,args:string[],opts:ProcessOptions):Promise<WorkerResult>;
  ffExec(bin:string|null,args:string[],opts:{timeout:number;stdio:string[];encoding:string}):unknown;
  ASR_END:string;ASR_PY:string;ASR_SCRIPT:string;HF_HOME_DIR:string;FFMPEG_HINT:string;UA:string;REF:string;
  process:{pid:number;connected?:boolean;env:Record<string,string|undefined>}
}
export async function executeBvSpeech(rt: BvSpeechRuntime, bv: string, { model = 'small', timeoutMs = rt.tuning().asrTimeoutSec * 1000, p: page = 1, ffmpeg = '', selectedView = null, cacheOnly = false, active = null, direct = false }: SpeechOptions = {}): Promise<Speech> {
  const {asrReady,asrNotReadyWhy,viewOf,canRunAsr,jget,findFfmpeg,asrUnitDir,cacheDir,join,asrScriptTag,existsSync,mkdirSync,tryLock,heartbeat,readFileSync,runVisible,ffExec,tuning,writeFileSync,unlinkSync,unlock,verifyAsr,asrFailWhy,ASR_END,ASR_PY,ASR_SCRIPT,HF_HOME_DIR,FFMPEG_HINT,UA,REF,process}=rt
  // Only automatic text supplies an activity guard; explicit ASR keeps its existing contract.
  active?.()
  // B40：不再依赖调用方自觉——本函数内部先预查 ASR 环境，缺失就返回结构化错误（不抛异常）
  if (!cacheOnly && !asrReady()) return { ok: false, why: asrNotReadyWhy() }
  // Source identity and permitted work are independent: a selected view is not a cache-only request.
  const currentOnly = cacheOnly
  if (currentOnly && !selectedView) return { ok: false, why: '只核实现有缓存时缺少已选分集，不能重选其他内容' }
  const v = selectedView ?? await viewOf(bv, page)
  if (!v.cid) return { ok: false, why: '没有 cid' }
  let url = "", bin: string | null = null
  // Explicit ASR has already attempted its verified-cache path. A refused
  // new run must not even acquire media, create its directory or retire a
  // partial file. Automatic text retains its existing cascade.
  if (direct && !currentOnly) {
    const gate = canRunAsr(v.dur)
    if (!gate.ok) return { ok: false, why: gate.why }
  }
  if (!currentOnly) {
    const p = await jget(
      `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(bv)}&cid=${v.cid}&fnval=16&qn=64&fnver=0&fourk=0`,
    )
    active?.()
    if (p?.code !== 0) return { ok: false, why: `playurl code=${p?.code} ${p?.message ?? ''}` }
    const list = p?.data?.dash?.audio ?? []
    if (!list.length) return { ok: false, why: '没有 DASH 音轨（纯音乐/无声视频）' }
    const a = list.slice().sort((x, y) => (y.bandwidth ?? 0) - (x.bandwidth ?? 0))[0]!
    url = a.baseUrl ?? a.base_url ?? ""
    if (!url) return { ok: false, why: '音轨没有直链' }
    bin = findFfmpeg(ffmpeg)
    if (!bin) return { ok: false, why: '找不到 ffmpeg：' + FFMPEG_HINT }
  }

  // 1712 批次B：B站音轨转写进 <BV单元>/asr（新建纯 BV、已有 BV_标题 原地复用），
  //   不再写根下共享 asr/；根目录存量 asr/ 留原位、新入口不回读它。
  const dir = asrUnitDir(cacheDir(), bv)
  const cacheTxt = join(dir, `${bv}-p${v.p}-${v.cid}-${model}-${asrScriptTag()}.txt`)
  const leaf = 'speech-' + bv + '-p' + v.p + '-' + v.cid + '-' + model + '-' + asrScriptTag()
  const partDir = join(dir,'p' + v.p), group = join(partDir,leaf + '.json')
  // 键缺席可提前返回；是否命中仍由分集锁内同一套完整性检查决定。
  if (currentOnly && (!/^\d+$/.test(String(v.cid)) || !/^[a-f\d]{8}$/.test(asrScriptTag()) || (!existsSync(cacheTxt) && !existsSync(group)))) return { ok: false, why: '当前内存预算只允许复用，没有核实到本分集完整的转写缓存' }
  // The budget may have changed while resolving the media URL.
  if (direct && !currentOnly) {
    const gate = canRunAsr(v.dur)
    if (!gate.ok) return { ok: false, why: gate.why }
  }
  if (!currentOnly) mkdirSync(dir, { recursive: true })
  // T35-E/B：同一 BV 同一 P 的转写互斥——两个进程同时转写会互踩 wav 与缓存，拿不到锁就明确报「正在处理」
  const lock = await tryLock(dir, `.${bv}-p${v.p}.lock`)
  if (!lock) return { ok: false, why: `另一个进程正在转写 ${bv} P${v.p}（锁被占用），稍后再试` }
  // 转写结果缓存：同一个 BV 同一 P 同一模型跑过就直接复用，重复看视频不用再等
  // 缓存带结束标记（ASR_END）：Ctrl-C / 超时留下的半截 txt 不带标记，命中时校验，不命中就重转（T33-P0）
  // B12：缓存名带 cid——同一 BV 同一 P 可能换源（同一 cid 才是同一份音轨），不带 cid 会把旧源的转写当新源用
  // ADD-4：末尾带 _bili-asr.py 的内容指纹——脚本变了，旧缓存自动失效（重转一次），不会把老结果当新脚本的产出
  let ownedTmp: string | null = null
  let ownedWav: string | null = null
  const hdr = `User-Agent: ${UA}\r\nReferer: ${REF}\r\n`
  // X-14 第一步（2026-11-01）：续期。持锁这一段比一次转写长——中间还有「下载 DASH 音轨 +
  //   ffmpeg 转 wav」，时长随视频大小涨，而 lockTtlMsOf 只把 +120 秒留给它。面板把「锁过期」
  //   锁被判过期时可能有另一进程进入。每次执行使用独占暂存路径，不共享旧的固定 .tmp。
  //   丢锁不许静默：置 lost，收尾时把本次结果作废（继续当成功返回，等于把污染结果交出去）。
  let lost: string | null = null
  const hb = heartbeat(lock, { onLost: (e) => { lost = e.why } })
  try {
    active?.() // An acquired lock must still be released if the host cancelled while acquiring it.
    // 缓存命中检查必须在 try 内：return 时 finally 的 unlock 才能执行，否则锁泄漏（同一 BV 永远报「正在处理」）
    if (existsSync(group)) {
      const saved=readSpeechFile(group,ASR_END)
      if(saved)return saved
    } else if (existsSync(cacheTxt)) {
      // Old bodies remain valuable. No evidence binds an old sidecar's times to this run.
      const clean=completeBody(readFileSync(cacheTxt,'utf8'),ASR_END)
      if(clean!==null)return cachedSpeech(clean,undefined)
    }
    // E7-01 Gate：放在缓存命中之后是刻意的——转过的直接给结果，不该因为此刻内存紧就拒绝；
    //   放在抽音轨之前，才不会白下一个音轨再报错。
    if (currentOnly) return { ok: false, why: '当前内存预算只允许复用，没有核实到本分集完整的转写缓存' }
    const gate = canRunAsr(v.dur)
    if (!gate.ok) return { ok: false, why: gate.why }
    active?.()
    // A completed orphan from another run is not evidence for this worker.
    // Reserve a new file exclusively, after admission and only for real work.
    // Never read, replace or delete the historical fixed .tmp. PID reuse is
    // insufficient identity for either audio or text; the nonce scopes both.
    const nonce = rt.attemptId()
    const cacheTxtTmp = cacheTxt + '.' + nonce + '.tmp'
    writeFileSync(cacheTxtTmp, '', {encoding:'utf8',flag:'wx'})
    ownedTmp = cacheTxtTmp
    const wav = join(dir, `${bv}-p${v.p}-${process.pid}-${nonce}.wav`)
    if (existsSync(wav)) throw new Error('本次音轨暂存路径已存在，未执行')
    ownedWav = wav
    const audioArgs = ['-hide_banner', '-loglevel', 'error', '-y', '-threads', '2', '-headers', hdr, '-i', url, '-vn', '-ac', '1', '-ar', '16000', wav]
    const audioTimeout = tuning().cmdTimeoutSec * 1000
    active?.()
    if (lost) return { ok: false, why: '转写期间锁已被别的进程抢走，本次未执行' }
    // The new publication has its own name. Never retire or replace a user's partial old file.
    if (active && typeof process.connected === 'boolean') {
      // Hosted automatic text must be able to receive IPC cancellation while decoding.
      // Same decoder, argv and budget; keep explicit ASR and unhosted CLI on their old path.
      const decoded = await runVisible(bin!, audioArgs, { timeoutMs: audioTimeout, label: '取音轨', windowsHide: true })
      active()
      if (decoded.error || decoded.status !== 0) {
        const tail = String(decoded.stderr || '').split('\n').map(x => x.trim()).filter(Boolean).slice(-3).join(' / ')
        throw new Error('ffmpeg 失败：' + (tail || String((decoded.error ? messageOf(decoded.error) : undefined) || '退出码 ' + decoded.status)).slice(0, 300))
      }
    } else {
      ffExec(bin, audioArgs, { timeout: audioTimeout, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' })
    }
    active?.()
    if (!existsSync(wav)) return { ok: false, why: '取音轨失败：ffmpeg 没产出 wav' }
    // 缓存命中时无需启动模型。只在真正准备转写时提示下载。
    if (model === 'small' && !existsSync(join(HF_HOME_DIR, 'hub', 'models--Systran--faster-whisper-small'))) {
      rt.error('[track] 首次转写需下载 faster-whisper-small（约 460 MB），预计需要数分钟')
    }
    // spawnSync 而不是 execFileSync：ASR 脚本把诊断全打在 stderr，-o 模式 stdout 恒空；
    // 零字（退出码 0）时必须把 stderr 带回来才能说清「为什么零字」。
    // 0.4.15 件3 改走 runVisible（内部仍异步流读、把 stderr 全攒进返回的 r.stderr 并透传）：
    //   上面两条依旧成立——零字时 r.stderr 一字不少；同时事件循环不再被堵，诊断能实时看见。
    // 先写 .tmp 再原子改名成正式缓存：转写过程中被打断不会留下「看起来像完整的半截缓存」
    const invocation = makeAsrInvocation({
      script:ASR_SCRIPT, wav, outPath:cacheTxtTmp, model, device:tuning().asrDevice,
      timeoutMs, label:'转写', hfHome:HF_HOME_DIR, parentEnv:process.env,
    })
    const r2 = await runVisible(ASR_PY, invocation.args, invocation.options)
    // An observed cancellation must discard late worker output before promoting cache or keeping zero.wav.
    active?.()
    // runVisible 超时/ENOENT 不抛异常，返回 { error, status: null }（与 spawnSync 同形状），必须显式判
    // N-03：原来 throw r2.error 会把「spawnSync <python 绝对路径> ETIMEDOUT」原样
    //   抖给用户；这里统一走 asrFailWhy，退出码翻人话、空 stderr 给出归因。
    if (r2.error || r2.status !== 0) {
      try { if (existsSync(cacheTxtTmp)) unlinkSync(cacheTxtTmp) } catch {}
      return { ok: false, why: asrFailWhy(r2, timeoutMs) }
    }
    if (lost) {
      // 锁在跑到一半没了（被抢 / 被清 / 写不进去）：这份 text 可能已经和别人的写入交错过，
      // 不能当成功结果交出去，更不能留在缓存里（下一轮会被当成命中）。
      try { if (existsSync(cacheTxtTmp)) unlinkSync(cacheTxtTmp) } catch {}
      return { ok: false, why: `转写期间锁已被别的进程抢走（${lost}），本次结果可能已损坏，已作废` }
    }
    let cacheSaved = false
    const {text,verify,cues,structured}=interpretSpeech(r2,()=>existsSync(cacheTxtTmp)?readFileSync(cacheTxtTmp,'utf8'):null,ASR_END,verifyAsr)
    if (structured && publishableSpeech(text, verify)) {
      try {
        prepareSpeechDir(partDir)
        writeFileSync(cacheTxtTmp,JSON.stringify({key:leaf+'.json',body:text+'\n'+ASR_END+'\n',...(cues?{cues}:{})}), 'utf8')
        rt.copyExclusive(cacheTxtTmp,group)
        cacheSaved=bindSpeechFile(group)
      } catch { try { if (existsSync(cacheTxtTmp)) unlinkSync(cacheTxtTmp) } catch {} }
    }
    if (!text) {
      // 零字时别销毁现场：音频改名留着，诊断行整段留住（2026-10-26 T39）
      let kept = '', already = false
      try {
        // One diagnostic per transcript identity. Never replace a prior file (even from another producer).
        prepareSpeechDir(partDir)
        const dest = join(partDir,leaf + '.zero.wav')
        if (existsSync(dest)) already = true
        else if (existsSync(wav)) { rt.copyExclusive(wav, dest); kept = dest; bindSpeechFile(dest) }
      } catch {}
      try { if (existsSync(cacheTxtTmp)) unlinkSync(cacheTxtTmp) } catch {}
      const diag = String(r2.stderr || '').split(String.fromCharCode(10)).filter((l) => /vad|speech|chars|语种/i.test(l)).join(' | ').slice(0, 400)
      return { ok: false, why: `转写零字${kept ? `（音频已留在 ${kept}）` : already ? '（同键诊断位置已有文件，本次音频未另存）' : '（本次诊断音频未保存）'}${diag ? '；诊断：' + diag : ''}` }
    }
    // An immediate transcript is not a durable cache receipt or an explicit export receipt.
    if (!cacheSaved && !verify?.suspect) rt.error('⚠ 本次转写正文可读，但没有保存可复用的转写缓存。')
    return { ok: true, text, chars: text.length, verify, cacheState: cacheSaved ? 'saved' : 'not-saved', ...(cues ? {cues} : {}) }
  } catch (e) {
    return { ok: false, why: `转写失败：${messageOf(e, true).slice(-200)}` }
  } finally {
    try {
      if (ownedWav && existsSync(ownedWav)) unlinkSync(ownedWav)
    } catch {}
    try { if (ownedTmp && existsSync(ownedTmp)) unlinkSync(ownedTmp) } catch {}
    // 先停表再放锁：顺序反过来的话，stop 之前那一次刷写可能把「别人的锁」改成我们的 at
    hb.stop()
    unlock(lock)
  }
}
