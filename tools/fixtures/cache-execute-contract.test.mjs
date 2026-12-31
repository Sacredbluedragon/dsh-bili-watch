import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {removeOwned, removeAllOwned, cachePreview, withBvFrameLocks} from '../../lib/cache-own.mjs';
import {makeLocks} from '../../lib/locks.mjs';
const base = process.env.G_TRIAL;
const shared = process.env.G_SHARED;
const name='bili_watch_71675f71';
const manifest=JSON.parse(fs.readFileSync(path.join(shared,'manifest.json'),'utf8'));
const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const init=(tag)=> {
 const root=path.join(base,tag,name);
 assert(!fs.existsSync(root));
 fs.mkdirSync(root,{recursive:true});
 for(const r of manifest) {
  const src=path.join(shared,name,r.path), dest=path.join(root,r.path);
  assert.equal(hash(src),r.sha256);
  fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(src,dest);
 }
 fs.mkdirSync(path.join(root,'BV1ccccccccc'));
 return root;
};
const p=(root,rel)=>path.join(root,rel);
const check=(root,rels)=>{for(const rel of rels)assert(fs.existsSync(p(root,rel)),rel)};
const restore=(root)=>{for(const r of manifest){const dest=p(root,r.path);if(!fs.existsSync(dest)){fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(p(shared,name+'/'+r.path),dest)} assert.equal(hash(dest),r.sha256)}};
const out={};
{
 const r=init('ordinary');
 const dry=removeOwned(r,{dryRun:true});
 assert.equal(dry.files,3); assert.equal(dry.bytes,72); assert(dry.plan.some(x=>x.name==='BV1aaaaaaaaa'));
 const real=removeOwned(r);assert.equal(real.files,3);assert.equal(real.bytes,72);
 assert(!fs.existsSync(p(r,'login-qr.png')));assert(!fs.existsSync(p(r,'BV1aaaaaaaaa/text.txt')));
 check(r,['BV1bbbbbbbbb/notes.txt','BV1bbbbbbbbb/text.txt','notes.txt','_logs/a.log','.bili-watch-root']);
 restore(r);out.ordinary={dry,real,restored:9};
}
{
 const r=init('confirmed');
 const a=cachePreview(r), b=cachePreview(r);
 fs.writeFileSync(p(r,'BV1aaaaaaaaa/text.txt'),'HELLO');
 fs.writeFileSync(p(r,'new.txt'),'new');
 const real=removeAllOwned(r,{tokens:a.tokens,includeUnknown:false});
 check(r,['BV1aaaaaaaaa/text.txt','new.txt','_logs/a.log','.bili-watch-root']);
 assert.equal(fs.readFileSync(p(r,'BV1aaaaaaaaa/text.txt'),'utf8'),'HELLO');
 assert(real.skipped.some(x=>x.kind==='changed'&&x.name==='BV1aaaaaaaaa'));
 const other=removeAllOwned(r,{tokens:b.tokens,includeUnknown:false});
 assert.equal(other.removedFiles,0);
 fs.writeFileSync(p(r,'BV1aaaaaaaaa/text.txt'),'hello');
 restore(r);out.confirmed={a:{bytes:a.bytes,files:a.files},real,other,restored:9};
}
{
 const r=init('failure');
 const receipt=removeOwned(r,{mode:'recycle',probe:{capacityMB:()=>100,binCount:()=>({ok:true,size:0}),recycle:()=>({ok:false,why:'G-injected-storage-refusal'})}});
 assert.equal(receipt.files,0);assert.equal(receipt.failed.length,3);
 for(const row of manifest)assert.equal(hash(p(r,row.path)),row.sha256);
 const retry=removeOwned(r);assert.equal(retry.files,3);restore(r);
 out.failure={receipt,retry,restored:9};
}
{
 const r=init('lock'); const dir=p(r,'BV1aaaaaaaaa/frames/p1/5s');fs.mkdirSync(dir,{recursive:true});
 const locks=makeLocks({ttlMs:60000}); const lock=locks.tryLockSync(dir,'.lock',{existingDir:true,processLifetime:true});assert(lock);
 let called=false;
 const held=withBvFrameLocks(r,p(r,'BV1aaaaaaaaa'),'BV1aaaaaaaaa',60000,()=>{called=true},{wholeVideo:true});
 assert.equal(called,false); assert.equal(held.kind,'locked');locks.unlock(lock);
 const free=withBvFrameLocks(r,p(r,'BV1aaaaaaaaa'),'BV1aaaaaaaaa',60000,()=>{called=true},{wholeVideo:true});
 assert.equal(called,true);assert.equal(free,undefined);out.lock={held,free:'callback ran'};
}
console.log(JSON.stringify(out,null,2))