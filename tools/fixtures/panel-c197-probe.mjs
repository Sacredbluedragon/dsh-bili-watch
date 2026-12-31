// Exercise the shipped classic script through the same loader, settings slot and
// /status → edit → POST /config → reread flow as the panel. No product symbol lookup.
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import assert from 'node:assert/strict'
import { tuningDefaults, tuningRanges } from '../../lib/tuning.mjs'

const src = readFileSync(new URL('../../client.js', import.meta.url), 'utf8')
const defaults = tuningDefaults(), ranges = tuningRanges()
const bodyKeys = ['textLimit', 'toolTextCap', 'toolHead', 'textBrief']
// Only user-facing labels (and their units) identify controls. Distinct legal
// sentinels also catch swapped keys where shipping defaults happen to be equal.
const controls = {
  asrMaxSec: ['转写闸门', '分钟', 2400], maxFrames: ['抽帧张数上限', '张', 777],
  asrTimeoutSec: ['ASR 超时', '秒', 1111], ffmpegTimeoutSec: ['ffmpeg 超时', '秒', 461],
  cmdTimeoutSec: ['命令超时', '秒', 381], asrMemMB: ['转写内存门槛', 'MB', 2100],
  lockTtlMin: ['残留锁过期', '分钟', 67], unitLimit: ['单条内容上限', '字', 5501],
  textLimit: ['文本层默认字数', '字', 7012], toolTextCap: ['工具层总字数', '字', 7901],
  toolHead: ['工具层默认头部', '字', 1771], dmBucketSec: ['弹幕分桶宽度', '秒', 19],
  dmTop: ['弹幕热区条数', '桶', 8], downloadMaxMB: ['单文件下载上限', 'MB', 701],
  subRateMin10: ['字幕语速下限 ×10', '（20=2.0 字/秒）', 32],
  subRateMax10: ['字幕语速上限 ×10', '（85=8.5 字/秒）', 102],
  textBrief: ['超长文本摘要字数', '字', 1207],
}
const turn = () => new Promise(resolve => setImmediate(resolve))
const vals = Object.fromEntries(Object.entries(controls).map(([k, v]) => [k, v[2]]))
const flat = n => typeof n !== 'object' || n === null ? String(n ?? '') : n.children.map(flat).join('')
function descendants(n, pred) {
  if (!n || typeof n !== 'object') return []
  return [...(pred(n) ? [n] : []), ...n.children.flatMap(c => descendants(c, pred))]
}
function one(nodes, label) {
  assert.equal(nodes.length, 1, label + ': expected one visible control, got ' + nodes.length)
  return nodes[0]
}

async function openPanel(meta, current = {}, limits = ranges) {
  const writes = [], requests = [], unexpected = [], effects = [], slots = {}, states = new Map()
  let mod, hooks = [], i = 0
  const value = f => typeof f === 'function' ? f() : f
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }),
    useState(v) {
      const a = hooks, k = i++
      if (!(k in a)) a[k] = value(v)
      return [a[k], f => { a[k] = typeof f === 'function' ? f(a[k]) : f }]
    },
    useRef(v) { return this.useState(() => ({ current: v }))[0] },
    useMemo(f) { return this.useState(f)[0] },
    useCallback(f) { return this.useState(() => f)[0] },
    useEffect(f) { const k = i++; if (!(k in hooks)) { hooks[k] = true; effects.push(f) } },
  }
  const api = async (url, init = {}) => {
    requests.push(url)
    let data = {}
    if (url === '/api/bili-watch/status') data = {
      deps: [], cache: {}, ui: {showInSettings: true}, tuning: {...current},
      ...(meta === undefined ? {} : {tuningDefaults: meta}), tuningRanges: limits,
    }
    else if (url === '/api/bili-watch/config' && init.method === 'POST') {
      const patch = JSON.parse(init.body); writes.push(patch)
      for (const [k,v] of Object.entries(patch)) { if (v === null) delete current[k]; else current[k] = v }
    } else if (!url.startsWith('/api/bili-watch/cache/preview')) unexpected.push(url)
    return { ok: true, text: async () => JSON.stringify({ok:true, data}) }
  }
  const window = { __ModuleLoader__: { load: m => {mod=m} }, location: {href:'http://localhost/', origin:'http://localhost'} }
  runInNewContext(src, {window, document:{querySelector:()=>null,createElement:()=>({setAttribute(){}}),head:{appendChild(){}}},
    fetch:api, AbortController, setTimeout, clearTimeout, setInterval:()=>1, clearInterval(){}}, {filename:'client.js'})
  mod.factory(id=>{assert.equal(id,'react');return React}).apply({
    get:()=>({inject:(_,fn)=>fn(),register:({name},f)=>{slots[name]=f;return ()=>{}}}),
    effect:fn=>fn(),
  })
  await turn()
  const panel = slots['settings.section']; assert.equal(typeof panel,'function','settings panel did not register')
  function expand(n, path) {
    if (n == null || typeof n === 'boolean') return ''
    if (typeof n !== 'object') return n
    const p = n.props
    if (p.hidden || String(p['aria-hidden']) === 'true' || p.style?.display === 'none' ||
        p.style?.visibility === 'hidden' || ['template','style','script'].includes(n.type)) return ''
    if (typeof n.type === 'function') {
      if (!states.has(path)) states.set(path, [])
      hooks=states.get(path); i=0
      return expand(n.type({...p,children:n.children}),path+'/component')
    }
    return {...n,children:n.children.map((c,k)=>expand(c,path+'/'+k))}
  }
  const render = () => expand(React.createElement(panel,{}),'settings')
  const button = (n,name) => one(descendants(n,c=>c.type==='button' && flat(c)===name),name)
  render(); for (const effect of effects.splice(0)) effect()
  await turn()
  const open = one(descendants(render(),n=>n.type==='button' && flat(n).includes('高级设置')),'高级设置')
  open.props.onClick()
  function row(key) {
    const name=controls[key][0], r=one(descendants(render(),n=>'data-bl-row' in n.props &&
      n.children.some(c=>c?.props && 'data-bl-name' in c.props && flat(c)===name)),name)
    return {node:r,input:one(descendants(r,n=>n.type==='input'),name),note:flat(one(descendants(r,n=>'data-bl-note' in n.props),name))}
  }
  async function press(key,name) {
    const b=button(row(key).node,name);assert(!b.props.disabled,name+' disabled')
    await b.props.onClick();await turn()
  }
  assert.deepEqual(unexpected,[])
  return {row,press,writes,requests,render,unexpected}
}

const visible = (k,n) => k==='asrMaxSec' ? String(Math.round(n/60)) : String(n)
async function dynamic() {
  const obs={}
  for (const [mode,meta] of [['current',defaults],['changed',{...defaults,...vals}],['absent',undefined],['partial',{maxFrames:777}],['null',null]]) {
    const limits = mode==='changed' ? {} : ranges
    const settings = {}
    const host=await openPanel(meta,settings,limits)
    const seen={}
    for (const [key,[label,unit]] of Object.entries(controls)) {
      const advanced=!['asrMaxSec','maxFrames'].includes(key)
      const unknown=advanced && meta?.[key]==null
      const {input,note}=host.row(key), v=unknown?'':visible(key,meta?.[key] ?? defaults[key]), wanted=unknown?'未提供':v+' '+unit
      if (advanced && mode==='changed' && key==='textBrief'){
        assert(note.includes(String(meta.textLimit)+' 字') && !note.includes('默认 '+defaults.textLimit+' 字'), '关联项仍用旧默认')
      }
      if(unknown){
        const pre=host.writes.length
        host.row(key).input.props.onChange({target:{value:String(vals[key])}})
        await host.press(key,'保存')
        assert.deepEqual(host.writes.slice(pre),[{[key]:vals[key]}]);assert.equal(host.row(key).input.props.value,String(vals[key]))
        const reopened=await openPanel(meta,settings,limits)
        assert.equal(reopened.row(key).input.props.value,String(vals[key]));assert(reopened.row(key).note.startsWith('默认 未提供，'))
        const begin=reopened.requests.length;await reopened.press(key,'恢复默认')
        assert.deepEqual(reopened.writes,[{[key]:null}]);assert.deepEqual(reopened.requests.slice(begin),['/api/bili-watch/config','/api/bili-watch/status'])
        assert.equal(reopened.row(key).input.props.value,'');assert(flat(reopened.render()).includes('已请求恢复默认，服务端未提供出厂值'))
        assert.equal((await openPanel(meta,settings,limits)).row(key).input.props.value,'')
      }
      assert(note.startsWith('默认 '+wanted+'，'),mode+' '+key+' 默认标签: '+note)
      assert.equal(input.props.value,v,mode+' '+key+' 输入')
      if (mode==='changed') {
        if (!['asrMaxSec','maxFrames'].includes(key))
          assert(note.startsWith('默认 '+wanted+'，范围 未提供。'),key+' 缺范围回退')
        // Drive both buttons. The old fixed current value is different from the
        // injected default, so an ignored restore cannot pass on the next read.
        host.row(key).input.props.onChange({target:{value:visible(key,defaults[key])}})
        const before=host.writes.length
        const beforeSave=host.requests.length
        await host.press(key,'保存')
        assert.deepEqual(host.writes.slice(before),[{[key]:defaults[key]}],key+' 保存请求')
        const afterSave=host.requests.slice(beforeSave)
        const configAt=afterSave.indexOf('/api/bili-watch/config')
        assert(configAt>=0 && afterSave.slice(configAt+1).includes('/api/bili-watch/status'),key+' 保存后必须回读 status')
        // A successful write is not enough: assert the fetched saved value is
        // what the user sees, instead of a default silently winning over it.
        const saved=visible(key,defaults[key])
        assert.equal(host.row(key).input.props.value,saved,key+' 保存后重读')
        const reopened=await openPanel(meta,settings,limits)
        assert.equal(reopened.row(key).input.props.value,saved,key+' 重开后偏好优先')
        assert(reopened.row(key).note.startsWith('默认 '+wanted+'，'),key+' 重开后默认标签独立于偏好')
        assert.deepEqual(reopened.writes,[],key+' 重开不能写配置')
        assert.deepEqual(reopened.unexpected,[])
        const beforeRestore=host.requests.length
        await host.press(key,'恢复默认')
        const afterRestore=host.requests.slice(beforeRestore)
        const restoreAt=afterRestore.indexOf('/api/bili-watch/config')
        assert(restoreAt>=0 && afterRestore.slice(restoreAt+1).includes('/api/bili-watch/status'),key+' 恢复后必须回读 status')
        assert.deepEqual(host.writes.slice(before+1),[{[key]:null}],key+' 恢复请求')
        assert.equal(host.row(key).input.props.value,v,key+' 恢复后重读')
        const afterReopen=await openPanel(meta,settings,limits)
        assert.equal(afterReopen.row(key).input.props.value,v,key+' 恢复后重开')
        assert.deepEqual(afterReopen.writes,[])
        assert.deepEqual(afterReopen.unexpected,[])
        assert(flat(host.render()).includes(label+'已恢复默认（'+wanted+'）。'),key+' 恢复反馈')
      }
      seen[key]=wanted
    }
    obs[mode]=seen;assert.deepEqual(host.unexpected,[])
  }
  // Initial loaded settings may already have non-default overrides from a
  // previous session. Test all rows at once against distinct declared defaults.
  const configured=await openPanel(defaults,{...vals})
  for (const key of Object.keys(controls)) {
    assert.equal(configured.row(key).input.props.value,visible(key,vals[key]),key+' 已有偏好优先')
    assert(configured.row(key).note.startsWith('默认 '+visible(key,defaults[key])+' '+controls[key][1]+'，'),
      key+' 已有偏好不改变默认标签')
  }
  assert.deepEqual(configured.writes,[])
  // Numeric zero is valid metadata for a backend declaring a zero-inclusive
  // range. Current shipping tuning ranges do not authorize saving zero.
  const z=await openPanel({...defaults,toolHead:0},{},{...ranges,toolHead:[0,5000]})
  assert(z.row('toolHead').note.startsWith('默认 0 字，范围 0–5000 字。'))
  assert.equal(z.row('toolHead').input.props.value,'0')
  const currentZero=await openPanel(defaults,{toolHead:0},{...ranges,toolHead:[0,5000]})
  assert.equal(currentZero.row('toolHead').input.props.value,'0','已有零偏好优先')
  assert(currentZero.row('toolHead').note.startsWith('默认 '+defaults.toolHead+' 字，'),'零偏好不改变默认')
  return {...obs,zero:'0 字',savedRereadAndReopen:Object.keys(controls).length}
}
async function body() {
  // Bind the four original three-way checks to actual backend defaults/ranges, without preferences.
  const host=await openPanel(defaults)
  return Object.fromEntries(bodyKeys.map(k=>{const {input,note}=host.row(k);return [k,{input:input.props.value,note}]}))
}
const mode=process.env.BW_PANEL_TUNING_CASE
if (mode==='body') console.log(JSON.stringify(await body()))
else console.log(JSON.stringify(await dynamic()))
