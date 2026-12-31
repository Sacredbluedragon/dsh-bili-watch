/** Recognition dependency installation. The managed Python target comes from
 * the shared path plan; the venv installer owns package transaction/probes.
 * ASR GPU policy runs only once the ASR environment and script are available. */
import { ASR_IMPORT_CODE, OCR_IMPORT_CODE, pyEnvPlan } from './py-env-plan.mjs'
import type { createVenvInstaller } from './installer-venv.mjs'
type Plan=ReturnType<typeof pyEnvPlan>
type Status='skipped'|'ok'
type Finished={status:Status;note:string;probe?:{ok:boolean|null;rc?:number;note?:string}}
type Ports={
  plan():Plan
  exists(path:string):boolean
  scriptReady(path:string):boolean
  join(...parts:string[]):string
  dirname(path:string):string
  mkdir(path:string):void
  copy(src:string,dst:string):void
  print(line:string):void
  ensureVenv:ReturnType<typeof createVenvInstaller>['ensureVenv']
  applyAsrGpu(py:string,status:Status):Promise<Finished>
}
export function createRecognitionInstaller(t:{root:string;dry:boolean},p:Ports){
  async function ensureAsr():Promise<Finished>{
    const {asrVenv,asrPython,asrScript}=p.plan().install
    let copied=false
    if(!p.scriptReady(asrScript)){
      const src=p.join(t.root,'deps','_bili-asr.py')
      if(t.dry){
        p.print(`    [dry-run] 会从插件 deps/_bili-asr.py 复制到 ${asrScript}`)
      }else{
        // Do not overwrite a non-file or an empty artifact with unknown ownership.
        if(p.exists(asrScript))throw new Error(`ASR 脚本不是有效的普通文件：${asrScript}（请检查后重试）`)
        if(!p.scriptReady(src))throw new Error(`缺少 ${asrScript}，且插件包内没有可复制的 deps/_bili-asr.py`)
        p.mkdir(p.dirname(asrScript));p.copy(src,asrScript);copied=true
        p.print(`    ✓ _bili-asr.py -> ${asrScript}`)
      }
    }
    const vr=await p.ensureVenv(asrVenv,'faster_whisper',['faster-whisper==1.2.1','av==15.1.0','ctranslate2==4.8.3'],{
      probeCode:ASR_IMPORT_CODE,
      ready:()=>p.scriptReady(asrScript),
      skipNote:'ASR 环境（含脚本）已存在且 import faster_whisper 通过',
      unusableLabel:'faster_whisper 或 _bili-asr.py',
    })
    if(!t.dry&&!p.scriptReady(asrScript))throw new Error(`ASR 脚本缺失或不可用：${asrScript}（安装后复检失败）`)
    return p.applyAsrGpu(asrPython,vr.status==='skipped'&&!copied?'skipped':'ok')
  }
  async function ensureOcr():Promise<Finished>{
    const plan=p.plan(),script=plan.ocr.script.selected
    if(!t.dry&&!p.scriptReady(script))throw new Error(`OCR 脚本缺失或不可用：${script}（插件安装不完整，请重新安装插件）`)
    const vr=await p.ensureVenv(plan.install.ocrVenv,'rapidocr_onnxruntime',['rapidocr-onnxruntime==1.2.3'],{
      probeCode:OCR_IMPORT_CODE,
      ready:()=>p.scriptReady(script),
      skipNote:'OCR 环境已存在且 import 通过',
      unusableLabel:'OCR 导入',
    })
    if(!t.dry&&!p.scriptReady(script))throw new Error(`OCR 脚本缺失或不可用：${script}（安装后复检失败）`)
    return {status:vr.status==='skipped'?'skipped':'ok',note:t.dry?'dry-run：未执行安装复检':'OCR 环境已复检通过'}
  }
  return {ensureAsr,ensureOcr}
}
