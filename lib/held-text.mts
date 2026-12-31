/// <reference path="./text-delivery-node.d.ts" />
// A receipt verifies equality, not origin authenticity or permanent retention.
import { createHash } from 'node:crypto'
import process from 'node:process'
import { heldPresentation, HELD_DIAGNOSTICS_SUFFIX } from './host-budget.mjs'
import { isBvTextKey } from './grapheme-prefix.mjs'
export type HeldIdentity = {source:'subtitle'|'asr'|'ocr'|'generic-asr';bv:string;part:number;form:'sub-wrapped'|'text-wrapped'|'asr-wrapped'|'ocr-wrapped'|'ocr-frames-wrapped'}
export type HeldEnvelope=HeldIdentity&{body:string}
export type HeldPacket=HeldEnvelope&{id:string}
const header=(p:HeldIdentity)=>['R1',p.source,p.bv,p.part,p.form].join(':')
// Private child exit status: successful long body requires the IPC packet too.
export const HELD_EXIT = 42
export const HELD_NAME = /^(?:subtitle|asr|ocr|generic-asr)\.(?:BV[A-Za-z0-9]{10}|gen-[0-9a-f]{10}|local-[0-9a-f]+)\.p[1-9]\d*\.(?:sub|text|asr|ocr|ocr-frames)-wrapped\.[a-z0-9]{6,}\.tool\.txt$/
export const isHeldArtifactName = (name:unknown):boolean => typeof name==='string' && (HELD_NAME.test(name) || (name.endsWith(HELD_DIAGNOSTICS_SUFFIX) && HELD_NAME.test(name.slice(0,-HELD_DIAGNOSTICS_SUFFIX.length))))
export const heldTextId=(p:HeldIdentity,body:string)=>createHash('sha256').update(header(p)+'\n').update(body,'utf8').digest('hex')
function record(p:unknown):p is Record<string,unknown>{return !!p&&typeof p==='object'}
export function heldEnvelope(p:unknown):p is HeldEnvelope {
  return record(p) && typeof p.source==='string' && ['subtitle','asr','ocr','generic-asr'].includes(p.source)
    && typeof p.bv==='string' && /^(?:BV[0-9A-Za-z]{10}|gen-[0-9a-f]{10}|local-[0-9a-f]+)$/.test(p.bv)
    && typeof p.part==='number' && Number.isSafeInteger(p.part) && p.part>0 && typeof p.form==='string' && /^(?:sub|text|asr|ocr|ocr-frames)-wrapped$/.test(p.form)
    && typeof p.body==='string' && p.body.startsWith('[source: ') && p.body.endsWith('\n```\n')
}
export function validHeldPacket(p:unknown):p is HeldPacket {
  return record(p) && typeof p.id==='string' && heldEnvelope(p) && 'id' in p && heldTextId(p,p.body)===p.id
}
export function sendHeldText(p:HeldEnvelope):boolean {
  if (!process.connected || typeof process.send!=='function' || !heldEnvelope(p)) return false
  try {
    process.send({biliWatchHeldV1:{...p,id:heldTextId(p,p.body)}},e=>{
      if(e){process.stderr.write('本次完整表示传递失败，无法续读。\n');process.exitCode=1}
    })
    if (!process.exitCode) process.exitCode=HELD_EXIT
    return true
  } catch {return false}
}
export function presentHeld(p:HeldPacket,file:string,notices:readonly string[],cap:number,head:number) {
  return heldPresentation(header(p)+':'+p.id,file,p.body,notices,cap,head,isBvTextKey(p.bv))
}