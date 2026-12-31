// Explicit JSON list publication; fetch/selection, interpretation and schemas stay with their command.
import type {ListExportCommand} from './output-contract.mjs'
export type ListPublicationPorts={
 stdout:(text:string)=>void;error:(text:string)=>void
 publish:(target:string,body:string)=>void
 diagnose:(target:string,body:string)=>void
 written:(target:string)=>void
}
type Product={ok:true;source:ListExportCommand;count:number}
type Diagnostic={ok:false;source:'danmaku';count:number}
export function deliverListJson<T extends Product|Diagnostic>(out:string,payload:T,ports:ListPublicationPorts):0|1 {
 const body=JSON.stringify(payload,null,2)+'\n'
 if(!out){ports.stdout(body);return payload.ok?0:1}
 if(!payload.ok){
   // A refused fetch is not a successful empty export. Only a new diagnostic may be created.
   try{ports.diagnose(out,body)}
   catch(error){ports.error('✗ 失败诊断未写入，已保留原件：'+(error instanceof Error?error.message:String(error)));ports.stdout(body);return 1}
   ports.error('✗ 失败诊断已写入 '+out+'（非成功导出；本次未取得有效弹幕数据，请稍后重试或确认视频是否允许读取弹幕）')
   return 1
 }
 // A true publication failure propagates to the CLI failure envelope. No IPC before commit.
 ports.publish(out,body)
 ports.written(out)
 ports.error('✓ 已写入 '+out+'（'+payload.count+' 条）')
 return 0
}