const original=globalThis.fetch
globalThis.fetch=(input,opts={})=>{
 const u=new URL(typeof input==='string'?input:input.url)
 if(!['api.bilibili.com','e-fixture.invalid'].includes(u.hostname))throw Error('denied external '+u.hostname)
 return original(process.env.E_LOOPBACK+u.pathname+u.search,{...opts,headers:{'x-fixture-case':process.env.E_CASE||'normal'}})
}
