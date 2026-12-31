import { test } from 'node:test'
import assert from 'node:assert/strict'
import { search, searchText, fmtSearchDuration } from '../../lib/search.mjs'
const now = 1766923200
const row = (bvid, pubdate, play, extra = {}) => ({ bvid, pubdate, play, ...extra })
const a = row('A', now-1, 4)
const b = row('B', now-86400, 20, {title:'<em>edge</em>',duration:'12:4'})
const c = row('C', now-2, 12)
const pages = [
  [a, row('old',now-86401,900), row('future',now+1,800), row('missing',undefined,700), {}],
  [b, row('A',now-1,100), c],
  [],
]
const q = {keyword:'城市 夜间 摄影', limit:2, order:'pubdate', days:1}
function fixture(replies, keys = {imgKey:'i',subKey:'s'}) {
  const calls = []
  return { calls, source: {
    keys: async () => keys,
    fetchPage: async (p) => { calls.push(p); return replies[calls.length-1] },
    nowSeconds: () => now,
  }}
}
const ok = result => ({code:0,data:{result}})
test('recent requests three bounded pages, dates inclusive, first valid ID, date rank, limit', async () => {
  const f = fixture(pages.map(ok))
  const result = await search(q, f.source)
  assert.equal(result.kind,'results');assert.deepEqual(result.items,[a,c]);assert.equal(result.matched,3)
  assert.deepEqual(f.calls, [1,2,3].map(page=>({search_type:'video',keyword:q.keyword,page_size:'20',order:'pubdate',page:String(page)})))
  const text = searchText(result)
  assert.equal(text.exitCode,0);assert.deepEqual(text.stderr,[])
  assert.match(text.stdout[0], /2 条（已筛近 1 天），共 3 条命中/)
  assert.match(text.stdout[1], /A  4播放/)
  assert.match(text.stdout[3], /C  12播放/)
})
test('ordinary single page, explicit dates differ from click and omitted order; duplicate remains', async () => {
  for (const order of ['', 'click','pubdate']) {
    const f = fixture([ok([a,b,a])])
    const r = await search({...q, days:0, order, limit:25},f.source)
    assert.equal(r.kind,'results');assert.deepEqual(r.items,order==='pubdate'?[a,a,b]:[b,a,a])
    assert.deepEqual(f.calls,[{search_type:'video',keyword:q.keyword,page_size:'20',...(order?{order}:{}),page:'1'}])
  }
})
test('empty and failures never become partial success', async () => {
  let f = fixture([ok([]),ok([a])])
  assert.match(searchText(await search(q,f.source)).stdout[0], /没有结果$/);assert.equal(f.calls.length,1)
  f = fixture([ok([a]),{code:-352,message:'blocked'},ok([b])])
  const r = await search(q,f.source);assert.equal(r.kind,'page-failed');assert.equal(r.page,2)
  assert.equal(f.calls.length,2);assert.deepEqual(searchText(r).stdout,[]);assert.equal(searchText(r).exitCode,1)
  f = fixture([], {imgKey:'',subKey:'',err:'nav'})
  assert.equal(searchText(await search(q,f.source)).exitCode,1);assert.equal(f.calls.length,0)
})
test('duration and malformed fields retain old visible conventions', async () => {
  const f=fixture([ok([{bvid:'A'},{bvid:'B',duration:'1:99',play:12345}])])
  const r=await search({...q,days:0,order:''},f.source)
  assert.match(searchText(r).stdout[1], /B  1.2万播放  1:99  \?/)
  assert.match(searchText(r).stdout[3], /A  0播放  \?  \?/)
  assert.equal(fmtSearchDuration('0:59'),'0分59秒')
  assert.equal(fmtSearchDuration('12:34:56'),'12:34:56')
})
test('malformed ordinary row and null envelope remain failures, display errors in dates do not hide adjacent rows', async () => {
  let f=fixture([ok([null])])
  await assert.rejects(search({...q,days:0},f.source),/reading 'bvid'/)
  f=fixture([null])
  await assert.rejects(search(q,f.source),/reading 'code'/)
  for(const order of ['', 'click']){
    const rows=[row('a','bad',30),row('v',1700000000,25),row('missing',null,25),row('huge',Number.MAX_SAFE_INTEGER,25),row('v',1700000000,25)]
    const saved=JSON.stringify(rows), f=fixture([ok(rows)])
    const outcome=await search({...q,days:0,limit:10,order},f.source), t=searchText(outcome)
    assert.deepEqual(outcome.items,rows);assert.equal(JSON.stringify(outcome.items),saved);assert.equal(t.exitCode,0)
    assert.deepEqual(t.stdout.filter((_,i)=>[1,3,5,7,9].includes(i)).map(x=>x.trim().split(/ +/).at(-1)),['?','2023-11-14','?','?','2023-11-14'])
  }
})
test('explicit date is stable at ties before limit, first eligible duplicate wins', async () => {
  const x=row('x',now,1), y=row('y',now,90), edge=row('edge',now-86400,9000);
  const list=[[edge,row('y','no',12000),x],[y,row('x',now,5000)],[]];
  for (const [order,expected] of [['pubdate',[x,y]],['click',[edge,y]],['',[edge,y]]]) {
    const r=await search({...q,order},fixture(list.map(ok)).source);assert.deepEqual(r.items,expected);
  }
})
test('ordinary date: invalid entries are retained in input order, render ?, duplicates stay', async () => {
  const list=[row('bad','not-a-date',888), b, a, row('huge',Number.MAX_SAFE_INTEGER,777),a,row('object',{},999),row('missing',null,4)];
  const r=await search({...q,days:0,limit:10},fixture([ok(list)]).source);
  assert.deepEqual(r.items,[a,a,b,list[0],list[3],list[5],list[6]]);
  const text=searchText(r); assert.equal(text.exitCode,0);
  assert.match(text.stdout[5], /B  20播放  12分04秒  .*  edge$/);
  for(const i of [7,9,11,13]) assert.match(text.stdout[i],/播放  \?  \?  $/);
})

test('present empty is not missing result; incomplete second page never publishes earlier hits',async()=>{
 const good=await search(q,fixture([ok([])]).source);assert.equal(searchText(good).exitCode,0)
 for(const data of [{},null,{result:null}]){
  const r=await search(q,fixture([ok([a]),{code:0,data}]).source),t=searchText(r)
  assert.equal(t.exitCode,1);assert.deepEqual(t.stdout,[]);assert.match(t.stderr.join(' '),/第2页.*不完整/)
 }
})
