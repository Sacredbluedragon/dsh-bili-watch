import {type TuningValues, normalizeTuning,tuneOne,evalTuning,lockTtlMsOf,validateTuningPatch,TUNING_DEFS} from '../../lib/tuning.mjs'
const n:number=tuneOne('asrMaxSec','600')
const e:'auto'|'cpu'=tuneOne('asrDevice','CPU')
const values:TuningValues=normalizeTuning({asrDevice:'cpu'})
const result=evalTuning('asrDevice','CPU')
if(result.ok){const value:'auto'|'cpu'=result.val;void value}
const patch=validateTuningPatch({asrMemMB:'900'}).patch
if(patch.asrMemMB!=null){const mem:number=patch.asrMemMB;void mem}
// @ts-expect-error nonexistent key
tuneOne('asrMaxSeconds',4)
// @ts-expect-error enum must not flow into numeric consumer
const num:number=values.asrDevice
// @ts-expect-error number must not flow into enum consumer
values.asrDevice=600
// @ts-expect-error unknown enum option
values.asrDevice='cuda'
// @ts-expect-error TTL requires both named numeric fields
lockTtlMsOf({lockTtlMin:30})
// @ts-expect-error TTL rejects enum in numeric field
lockTtlMsOf({lockTtlMin:e,asrTimeoutSec:n})
// @ts-expect-error schema defaults cannot be assigned in application code
TUNING_DEFS.asrMaxSec.def=1800
void [num,values,patch,n,e]