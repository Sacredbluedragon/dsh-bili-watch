import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,lstatSync,rmSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import * as facts from '../../lib/cache-facts.mjs';
import * as legacy from '../../lib/cache-own.mjs';
const hash = buf => createHash('sha256').update(buf).digest('hex');
function isolated(t) {
 const root=mkdtempSync(join(tmpdir(),'bili-facts-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 return root;
}
function put(root,name,data){const full=join(root,name);mkdirSync(dirname(full),{recursive:true});writeFileSync(full,data);return full}
function marked(root){put(root,'.bili-watch-root','{"version":1,"createdAt":"2026-01-01T00:00:00.000Z"}');return root}
function snapshot(root){const rows=[];function walk(dir){for(const e of readdirSync(dir,{withFileTypes:true})){const p=join(dir,e.name);rows.push([p,lstatSync(p).size,e.isDirectory()?null:hash(readFileSync(p))]);if(e.isDirectory())walk(p)}}walk(root);return rows.sort((a,b)=>a[0].localeCompare(b[0]))}
test('dedicated space preview differs from ordinary ownership and preserves exact read-only members',t=>{
 const root=marked(join(isolated(t),'bili_watch_71675f71'));
 const a='BV1aaaaaaaaa',b='BV1bbbbbbbbb',c='BV1ccccccccc';
 const meta='{"ledgerVersion":2,"files":[{"name":"text.txt"}]}';
 put(root,a+'/meta.json',meta);put(root,a+'/text.txt','abc');
 put(root,b+'/meta.json',meta);put(root,b+'/notes.txt','hand edited');
 put(root,'login-qr.png','qr');put(root,'notes.txt','unknown');put(root,'_logs/log','log');
 mkdirSync(join(root,c));
 const before=snapshot(root);
 const ownBytes=Buffer.byteLength(meta)+3+2;
 const allBytes=2*Buffer.byteLength(meta)+3+11+2+7;
 const prev=facts.cachePreview(root);
 assert.equal(prev.files,6);assert.equal(prev.bytes,allBytes);assert.equal(prev.breakdown.occupied.bytes,allBytes);
 assert.equal(prev.breakdown.unrecognized.bytes,0);
 assert.deepEqual(facts.dirStat(root,{includeLogs:true}),{files:7,bytes:allBytes+3});
 assert.equal(legacy.removeOwned(root,{dryRun:true}).bytes,ownBytes);
 assert.equal(legacy.removeAllOwned(root,{dryRun:true}).bytes,allBytes);
 assert.equal(facts.isOwnedEntry(root,join(root,a)),true);
 assert.equal(facts.isOwnedEntry(root,join(root,b)),false);
 assert.deepEqual(snapshot(root),before);
});
test('legacy root preserves mixed BV, foreign opt-in distinguishes loose files, and empty shell is not reclaimable',t=>{
 const root=marked(join(isolated(t),'old-layout'));
 put(root,'BV1aaaaaaaaa/meta.json','{}');put(root,'BV1aaaaaaaaa/text.txt','abc');
 put(root,'BV1bbbbbbbbb/meta.json','{}');put(root,'BV1bbbbbbbbb/notes.txt','user');
 put(root,'notes.txt','loose');mkdirSync(join(root,'BV1ccccccccc'));
 const preview=facts.cachePreview(root);
 assert.equal(preview.files,2);assert.equal(preview.bytes,5);
 assert.deepEqual(preview.unknownFiles.map(e=>e.name),['notes.txt']);
 assert.equal(facts.cachePreview(root,{includeUnknown:true}).bytes,10);
 assert.equal(preview.skipped.some(x=>x.name==='BV1ccccccccc'&&x.kind==='empty'),true);
 assert.equal(preview.skipped.some(x=>x.name==='BV1bbbbbbbbb'),true);
});
test('shared source old sibling and bound version lead to four states; edit vetoes fallback',t=>{
 const root=marked(join(isolated(t),'legacy'));
 const pn=join(root,'BV1aaaaaaaaa','frames','p1');
 const source=put(pn,'source.mp4','SOURCE');
 assert.equal(facts.sourceProvenState(pn),'unproven');
 put(pn,'5s/BV1aaaaaaaaa-01.jpg','frame1');
 put(pn,'10s/BV1aaaaaaaaa-02.jpg','frame2');
 assert.equal(facts.sourceProvenState(pn),'legacy');
 const deps=facts.probeSharedSourceDependencies(pn);
 assert.deepEqual(deps.batches.map(b=>b.name).sort(),['10s','5s']);
 assert.equal(facts.sharedSourceProtected(pn,deps).why,'still-has-batch-files');
 assert.equal(facts.sharedSourceProtected(pn,deps).bytes,6);
 put(pn,'meta.json',JSON.stringify({ledgerVersion:2,writes:{[resolve(source)]:{bytes:6,sha256:hash(Buffer.from('SOURCE'))}}}));
 assert.equal(facts.sourceProvenState(pn),'proven');
 put(pn,'source.mp4','CHANGED');
 assert.equal(facts.sourceProvenState(pn),'mismatch');
 assert.equal(facts.provableNamesIn(pn).has('source.mp4'),false);
 assert.equal(facts.sharedSourceDeletionDecision([{name:'5s',cause:'ok'},{name:'10s',cause:'locked'}]).canDelete,false);
});
test('content-based preview token sees same-size edit; wrong marker cannot produce delete plan',t=>{
 const root=marked(join(isolated(t),'bili_watch_71675f71'));
 put(root,'note.txt','abcd');const first=facts.cachePreview(root);
 put(root,'note.txt','efgh');const second=facts.cachePreview(root);
 assert.notDeepEqual(first.tokens,second.tokens);
 assert.equal(first.bytes,second.bytes);
 put(root,'.bili-watch-root','{}');assert.equal(facts.cachePreview(root).count,0);
});