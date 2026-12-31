// C207: identify real runtime references using the pinned JS parser/binder, not indentation.
// No declarations from lib.dom, @types/node or a second module may leak into this bundle.
import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'
const require=createRequire(new URL('../panel/package.json',import.meta.url))
const ts=require('typescript')
if(ts.version!=='5.9.3') throw Error('expected pinned panel TS 5.9.3')
const SRC=readFileSync(new URL('../../client.js',import.meta.url),'utf8')
export const GLOBAL_ALLOW = Object.freeze([
  'Array',   // JS arrays: status lists and receipts
  'Boolean', // JS truth conversion
  'Date',    // timestamps
  'Map',     // selection state
  'Math',    // numeric display
  'Number',  // finite inputs
  'Set',     // unique choices
  'String',  // receipt formatting
])
const ALLOW = new Set(GLOBAL_ALLOW)
// Host-facing bootstrap and registered factory can use these runtime API names.
// Ordinary module helpers retain their narrower language-only boundary.
const HOST = new Set([
  'window', 'document',            // loader, effects, DOM
  'Error', 'JSON', 'Object',        // bootstrap errors, wire format, object records
  'navigator', 'console',          // clipboard availability and its diagnostics
  'MutationObserver','ResizeObserver','requestAnimationFrame', // layout observation and scheduling
  'parseFloat',                    // read numeric layout values
  'fetch', 'AbortController',      // HTTP and cancellation
  'setTimeout','clearTimeout','setInterval','clearInterval', // effect scheduling
])
const unique = a => [...new Set(a)].sort()
function bound(src) {
  const file='panel-scope-client.js'
  const opt={allowJs:true,checkJs:true,noLib:true,noResolve:true,types:[],target:ts.ScriptTarget.ESNext}
  const sf=ts.createSourceFile(file,src,opt.target,true,ts.ScriptKind.JS)
  const host={...ts.createCompilerHost(opt),getSourceFile:n=>n===file?sf:undefined,fileExists:n=>n===file,readFile:n=>n===file?src:undefined}
  const program=ts.createProgram([file],opt,host), checker=program.getTypeChecker()
  if(sf.parseDiagnostics.length) throw Error('panel syntax: '+ts.flattenDiagnosticMessageText(sf.parseDiagnostics[0].messageText,' '))
  let factory,block
  const walk=n=>{
    if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&n.expression.name.text==='load'){
      const obj=n.arguments[0]
      const prop=obj&&ts.isObjectLiteralExpression(obj)&&obj.properties.find(p=>p.name?.getText(sf)==='factory')
      if(prop && prop.initializer?.body && ts.isBlock(prop.initializer.body)) {
        if(factory) throw Error('ambiguous panel registration')
        factory=prop.initializer.body
        for(let a=n.parent;a;a=a.parent)if(ts.isBlock(a)||ts.isSourceFile(a)){block=a;break}
      }
    }
    ts.forEachChild(n,walk)
  }; walk(sf)
  if(!factory || !block) throw Error('missing module loader registration')
  return {sf,checker,block,factory}
}
function valueRef(n) {
  if(!ts.isIdentifier(n))return false
  const p=n.parent
  if(ts.isShorthandPropertyAssignment(p)&&p.name===n)return true
  if(ts.isPropertyAccessExpression(p)&&p.name===n || ts.isDeclarationName(n) || ts.isLabeledStatement(p) ||
    ts.isBreakOrContinueStatement(p)) return false
  return ts.isInExpressionContext(n)
}
export function analyze(src) {
  const {sf,checker,block,factory}=bound(src), funcs=block.statements.filter(ts.isFunctionDeclaration)
  const fnSet=new Set(funcs), rows=[]
  const row=(fn,n)=>({fn,line:sf.getLineAndCharacterOfPosition(n.getStart(sf)).line+1,start:n.getStart(sf),end:n.end,tokenCount:0,refs:[],bad:new Set()})
  const root=row('<bootstrap/factory>',sf); rows.push(root)
  function visit(n,r) {
    if(fnSet.has(n)){r=row(n.name?.text||'<anonymous>',n);rows.push(r)}
    if(valueRef(n)){
      const name=n.text
      const sym=checker.resolveName(name,n,ts.SymbolFlags.Value,false)
      // 'undefined'/NaN/Infinity/arguments are ECMAScript intrinsic bindings.
      if(!sym?.declarations?.length && !['undefined','NaN','Infinity'].includes(name) && !(name==='arguments' && sym)){
        r.refs.push({id:name,start:n.getStart(sf),end:n.end})
        if(!ALLOW.has(name) && !(r===root && HOST.has(name)))r.bad.add(name)
      }
    }
    for(const child of n.getChildren(sf)){ if(child.kind>=ts.SyntaxKind.FirstToken && child.kind<=ts.SyntaxKind.LastToken)r.tokenCount++;visit(child,r) }
  }
  visit(sf,root)
  for(const r of rows){r.freeRaw=unique(r.refs.map(x=>x.id));r.free=unique([...r.bad]);delete r.bad}
  return {valid:sf.parseDiagnostics.length===0,rows,topCount:funcs.length,topDeclCount:block.statements.filter(n=>ts.isFunctionDeclaration(n)||ts.isVariableStatement(n)||ts.isClassDeclaration(n)).length,
    parsedTokenTotal:rows.reduce((sum,r)=>sum+r.tokenCount,0),factory,funcs}
}
const real=analyze(SRC), picked=real.funcs.find(f=>f.body)
if(!picked) throw Error('no module helper')
const privateFn=real.factory.statements.filter(ts.isVariableStatement).flatMap(s=>[...s.declarationList.declarations])
  .find(d=>ts.isIdentifier(d.name)&&d.initializer&&ts.isArrowFunction(d.initializer))
if(!privateFn)throw Error('no factory-local function binding for control')
const POISON_NAMES={dangling: '__c207Dangling',future:'__c207Future',destructure:'__c207Destructured',factoryRegular:privateFn.name.text}
function inject(helper,inside=''){
 const edits=[[picked.body.getStart()+1,helper],[real.factory.getStart()+1,inside]].sort((a,b)=>b[0]-a[0])
 return edits.reduce((s,[at,code])=>s.slice(0,at)+'\n'+code+'\n'+s.slice(at),SRC)
}
const poisons={},noFalsePositive={}
for(const [label,name] of Object.entries(POISON_NAMES)){
 const decl=label==='future'?'const '+name+'=1;':label==='destructure'?'const {'+name+'}={'+name+':1};':''
 const src=inject('void '+name+';',decl),got=analyze(src)
 const ids=unique(got.rows.filter(r=>r.fn===picked.name.text).flatMap(r=>r.free))
 poisons[label]={name,injected:src!==SRC,caught:ids.includes(name),ids}
}
for(const [label,src] of Object.entries({
 localDecl:inject('const {n:local}= {n:1};void local;'),
 arrowParam:inject('void ((p)=>p)(1);'),
 hostBinding:inject('', 'void window; void document;'),
 bundleBinding:inject('void '+picked.name.text+';'),
})){
 const ids=unique(analyze(src).rows.flatMap(r=>r.free)); noFalsePositive[label]={ok:!ids.length,ids}
}
console.log(JSON.stringify({realOk:!!real.factory && real.topCount>0,allBalanced:real.valid,realTopCount:real.topCount,topDeclCount:real.topDeclCount,
 parsedTokenTotal:real.parsedTokenTotal,perFunction:real.rows,freeRawUnion:unique(real.rows.flatMap(r=>r.freeRaw)),
 freeUnion:unique(real.rows.flatMap(r=>r.free)),realViolations:real.rows.filter(r=>r.free.length).map(r=>({fn:r.fn,line:r.line,ids:r.free})),
 globalAllow:GLOBAL_ALLOW,hostAllow:[...HOST],poisonNames:POISON_NAMES,poisons,noFalsePositive}))
