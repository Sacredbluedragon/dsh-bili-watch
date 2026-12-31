import test from 'node:test'
import assert from 'node:assert/strict'
import * as p from '../../lib/params.mjs'
import { decodeToolArgs } from '../../lib/tool-args.mjs'
import { searchDays, resolveSearchDays } from '../../lib/list-input.mjs'
import { DEFAULT_SHEET_GRID } from '../../lib/sheet-plan.mjs'

test('flag data is the authority for common values; command defaults remain elsewhere', () => {
  assert.equal(p.FLAGS.days,searchDays)
  assert.equal(p.FLAGS.grid.def,DEFAULT_SHEET_GRID)
  assert.equal(resolveSearchDays('0'),0)
  assert.equal(p.flagValueError('days','0'),null)
  assert.match(p.flagValueError('days','0.5'),/整数/)
  assert.equal(p.flagValueError('step','0'),null)
  assert.equal(p.flagValueError('step','1.5'),null)
  assert.equal(p.FLAGS['asr-max'].unit,'ms')
  for (const input of ['','1s','NaN','Infinity','-1']) assert(p.flagValueError('step',input),input)
  for (const value of ['', 'pubdate','click']) assert.equal(p.orderError(value),null)
  assert(p.orderError('PUBDATE'))
  assert.equal(p.normalizeOrder('PUBDATE'),'')
  assert.equal(p.normalizeOrder('click'),'click')
  for (const input of ['', '0', 'false',' NO ','off']) assert.equal(p.boolValueOf(input),false)
  assert.equal(p.boolValueOf('yes'),true)
  for (const name of ['constructor','__proto__','toString','not-a-flag']) {
    assert.equal(p.flagKindOf(name),null)
    assert.equal(p.flagValueError(name,'a'),null)
    assert.deepEqual([...p.acceptedFlagsFor(name)],[])
    assert.deepEqual(p.unacceptedFlagNames(name,['fresh']),[])
  }
})

test('projection preserves explicit zero and omitted bool, path equals and leading double dash', () => {
  assert.deepEqual(p.cliOptionArgv('frames',[['step',0],['fresh',false],['ffmpeg','--test=1.exe'],['out','a=b']]),['--step','0','--ffmpeg=--test=1.exe','--out','a=b'])
  assert.deepEqual(p.cliOptionArgv('search',[['head',4],['full',true],['order',''],['days',0]]),['--order=','--days','0'])
  assert.equal(p.rawValue(['--out','first','--out=--a=b'],'out'),'--a=b')
  assert.equal(p.rawValue(['--step','--full'],'step'),undefined)
  assert.deepEqual(p.missingValueFlags(['--out=--a=b','--head','--full','--step']),['head','step'])
  assert.deepEqual(p.checkFlagValues(['--out=--a=b','--format=','--order=','--step','0']),[])
  assert(p.checkFlagValues(['--head','--full']).length>0)
  assert.equal(p.flagValueError('out',''),null)
  assert(p.flagValueError('ffmpeg',''))
  assert.equal(decodeToolArgs({command:'search',keyword:'k',days:0}).error,undefined)
  assert.match(decodeToolArgs({command:'search',keyword:'k',days:'0'}).error,/类型/)
  assert.match(decodeToolArgs({command:'search',keyword:'k',dryRun:true}).error,/不支持/)
  assert.match(decodeToolArgs({command:'clean'}).error,/不支持/)
  assert.deepEqual(p.unacceptedFlagNames('search',['head','fresh','head','random']),['fresh','head'])
  assert.deepEqual(p.unacceptedFlagNames('search',['head','fresh','head','random'],{entry:'tool'}),['fresh'])
})

test('safe refusals are not a blanket flag permission', () => {
  assert.match(p.unsupportedDryRun('future',['--dry-run=1'],{future:{accepts:[],deletes:true}}),/拒绝/)
  assert.equal(p.unsupportedDryRun('clean',['--dry-run']),null)
  assert.match(p.unsupportedKeepSource('clean',['--keep-source']),/拒绝/)
  assert.match(p.unsupportedPreviewReject('substrip',true),/拒绝/)
  assert.equal(p.unsupportedPreviewReject('substrip',false),null)
  for (const arg of ['--dry','--recy','--rec','--sm','--keep-s']) assert(p.nearFlagHit('clean',[arg]),arg)
  for (const arg of ['--proxy','--gpu','--pr','--p','--scope']) assert.equal(p.nearFlagHit('clean',[arg]),null,arg)
  assert.equal(p.nearFlagHit('search',['--dry']),null)
})

test('audit detects a consumer omission, extra dispatch parameter and stale historical case', () => {
  const facts={
    helpCmds:Object.keys(p.COMMANDS).filter(c=>!p.COMMANDS[c].meta),
    dispCmds:Object.keys(p.COMMANDS),
    consumed:[...p.KNOWN_FLAG_NAMES],
    dispatchParamsAny:[...new Set(Object.values(p.COMMANDS).flatMap(c=>c.accepts))],
    dispatchParams:Object.fromEntries(Object.entries(p.COMMANDS).map(([c,v])=>[c,[...v.accepts]])),
    stepAcceptedByNonUser:true,
  }
  assert.deepEqual(p.audit(facts),{cmds:[],flags:[],gaps:[],stale:[]})
  facts.dispatchParams.search=facts.dispatchParams.search.filter(k=>k!=='days')
  assert(p.audit(facts).cmds.some(s=>s.includes('search')&&s.includes('days')))
  facts.dispatchParams.search.push('verify')
  assert(p.audit(facts).cmds.some(s=>s.includes('search')&&s.includes('verify')))
  facts.consumed=facts.consumed.filter(k=>k!=='quiet')
  assert(p.audit(facts).flags.some(s=>s.includes('quiet')))
  facts.stepAcceptedByNonUser=false
  assert(p.audit(facts).stale.some(s=>s.includes('global-step-p-accepted-everywhere')))
})
