import test from 'node:test';import assert from 'node:assert/strict';
import {TUNING_DEFS,TUNING_KEYS,normalizeTuning,tuneOne,evalTuning,tuningDefaults,tuningRanges,validateTuningPatch,tuningFallbackProblems,lockTtlMsOf} from '../../lib/tuning.mjs';
test('tuning contract: table complete, valid defaults and exact keys',()=>{
 assert.equal(TUNING_KEYS.length,19);assert.deepEqual(Object.keys(tuningDefaults()),TUNING_KEYS);
 assert.deepEqual(normalizeTuning({}),tuningDefaults());
 for(const k of TUNING_KEYS){const d=TUNING_DEFS[k];assert.equal(tuneOne(k,undefined),d.def);assert.deepEqual(evalTuning(k,d.def),{ok:true,val:d.def});
 if(d.kind==='enum'){assert(d.values.length);assert.equal(new Set(d.values).size,d.values.length);assert(d.values.includes(d.def));assert.deepEqual(tuningRanges()[k],d.values);}
 else{assert([d.min,d.max,d.def].every(Number.isInteger));assert(d.min<=d.def&&d.def<=d.max);assert.deepEqual(tuningRanges()[k],[d.min,d.max]);}}
});
test('per-key external input, compatibility normalization and diagnostics',()=>{
 for(const k of TUNING_KEYS){const d=TUNING_DEFS[k];assert.deepEqual(validateTuningPatch({[k]:null}).patch,{[k]:null});assert.deepEqual(tuningFallbackProblems({[k]:null}),[]);
 if(d.kind==='enum'){for(const v of d.values)assert.equal(tuneOne(k,' '+v.toUpperCase()+' '),v);assert.equal(evalTuning(k,'unlisted').ok,false);}
 else{for(const v of [d.min,d.max]){assert.equal(tuneOne(k,String(v)),v);assert.equal(tuneOne(k,[v]),v);}assert.equal(tuneOne(k,d.min+.7),d.min);for(const v of [d.min-1,d.max+.1,0,'','not-a-number',Infinity])assert.equal(evalTuning(k,v).ok,false);}
 const bad=tuningFallbackProblems({[k]:'SECRET_FIXTURE'});assert.equal(bad.length,1);assert.equal(bad[0].def,d.def);assert(!JSON.stringify(bad).includes('SECRET_FIXTURE'));}
 assert.deepEqual(validateTuningPatch({toolHead:'not number',asrDevice:' CPU ',unknown:'keep'}),{ok:false,bad:['toolHead 需要 200–5000 的数字（收到非合法数值）'],patch:{asrDevice:'cpu'}});
 assert.deepEqual(validateTuningPatch([]),{ok:true,bad:[],patch:{}});
 assert.equal(lockTtlMsOf({lockTtlMin:30,asrTimeoutSec:900}),1800000);assert.equal(lockTtlMsOf({lockTtlMin:5,asrTimeoutSec:3600}),3720000);
});
test('contract anchors and independent tunings',()=>{
 assert.equal(tuningDefaults().asrMaxSec,1800);assert.deepEqual(tuningRanges().sheetTokenBudget,[100,200000]);assert.equal(tuningDefaults().sheetTokenBudget,12000);
 assert.equal(tuningDefaults().asrDevice,'auto');assert.equal(tuneOne('asrDevice','cuda'),'auto');
 const a=normalizeTuning({toolHead:1000}),b=normalizeTuning({toolHead:2000});a.toolHead=900;assert.equal(b.toolHead,2000);assert.equal(tuningDefaults().toolHead,2000);
});
test('table owns every accepted name; failed JSON conversion is a field error',()=>{
 const unconvertible=JSON.parse('{"toString":null}');
 for(const key of [...Object.getOwnPropertyNames(Object.prototype),'absent']){
   assert.deepEqual(evalTuning(key,unconvertible),{ok:false,kind:'unknown',why:'未定义的调参项'});
 }
 for(const raw of [unconvertible,[unconvertible]]){
   assert.deepEqual(evalTuning('maxFrames',raw),{ok:false,kind:'non-numeric',why:'需要 100–1000 的数字'});
   assert.deepEqual(evalTuning('asrDevice',raw),{ok:false,kind:'enum',why:'只能是 auto / cpu'});
   const cfg={maxFrames:raw,asrDevice:raw,dmTop:'7.9'};
   assert.deepEqual(validateTuningPatch(cfg),{ok:false,bad:['maxFrames 需要 100–1000 的数字（收到非合法数值）','asrDevice 的值无效，只能是 auto / cpu'],patch:{dmTop:7}});
   assert.equal(normalizeTuning(cfg).dmTop,7);
   assert.equal(tuneOne('maxFrames',raw),500);assert.equal(tuneOne('asrDevice',raw),'auto');
   assert.deepEqual(tuningFallbackProblems(cfg).map(x=>[x.key,x.kind,x.def]),[['maxFrames','non-numeric',500],['asrDevice','enum','auto']]);
 }
 assert.equal(tuneOne('asrDevice',[' CPU ']),'cpu');
 assert.deepEqual(validateTuningPatch(JSON.parse('{"constructor":1,"__proto__":2}')),{ok:true,bad:[],patch:{}});
});
