// All subprocesses and network access are replaced; file and IPC behavior is real.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),{EventEmitter}=require('node:events'),{PassThrough}=require('node:stream')
const e=process.env
const log=x=>fs.appendFileSync(e.ALPHA_WIRE,JSON.stringify(x)+'\n')
const fail=(why)=>Object.assign(new Error(why),{stderr:why,status:1,code:'SYNTHETIC'})
const blocked=(bin,args)=>{log({kind:'blocked',bin:String(bin),args});throw fail('unapproved external call')}
const read=p=>fs.readFileSync(p,'utf8')
const media=p=>read(p).split(':')[0]
const token=url=>url.endsWith('/beta')?'B':'A'
const modelFds=new Set()
const open=fs.openSync,stat=fs.fstatSync,close=fs.closeSync
fs.openSync=function(p,...rest){const fd=open.call(this,p,...rest);if(String(p)===e.ALPHA_MODEL)modelFds.add(fd);return fd}
fs.fstatSync=function(fd,...rest){const st=stat.call(this,fd,...rest);if(modelFds.has(fd))st.size=400000000;return st}
fs.closeSync=function(fd,...rest){modelFds.delete(fd);return close.call(this,fd,...rest)}
cp.execFileSync=(bin,args,opts)=>{
  const b=path.basename(String(bin)).toLowerCase(),cmd=args[0]
  if(b.includes('yt-dlp')){
    if(e.ALPHA_YT==='missing'){log({kind:'yt-missing',args});throw fail('missing yt-dlp')}
    if(cmd==='--version'){log({kind:'yt-version',args});return 'synthetic version'}
    if(args.includes('-J')){
      const url=args.at(-1),t=token(url)
      log({kind:'meta',args})
      if(e.ALPHA_META==='bad')return '{bad'
      if(e.ALPHA_META==='net')throw fail('Could not resolve host')
      return JSON.stringify({title:'Title '+t, duration:t==='A'?3:4,uploader:'UP '+t,description:'desc '+t,view_count:61,like_count:5,upload_date:'20261229'})
    }
    const tpl=args[args.indexOf('-o')+1],dir=path.dirname(tpl),kind=tpl.includes('audio.')?'audio':'video',url=args.at(-1)
    const locked=fs.existsSync(path.join(dir,'.source-download.lock'))
    log({kind:'download',args,dir,locked,media:token(url)})
    if(e.ALPHA_DOWNLOAD==='empty')return ''
    if(e.ALPHA_DOWNLOAD==='fail'){fs.writeFileSync(path.join(dir,'audio.part'),'partial');throw fail('Connection timed out')}
    fs.copyFileSync(token(url)==='A'?e.ALPHA_MEDIA_A:e.ALPHA_MEDIA_B,tpl.replace('%(ext)s',kind==='audio'?'wav':'mp4'))
    return ''
  }
  if(b.includes('ffprobe')){
    if(e.ALPHA_FF==='missing')throw fail('ffprobe missing')
    log({kind:'probe',args});if(e.ALPHA_PROBE==='bad')throw fail('probe fail')
    return media(args.at(-1))==='A'?'3':'4'
  }
  if(b.includes('ffmpeg')){
    if(e.ALPHA_FF==='missing')throw fail('ffmpeg missing')
    if(args.includes('-version'))return 'ffmpeg fake'
    const input=args[args.indexOf('-i')+1],target=args.at(-1),t=media(input)
    const kind=target.endsWith('.wav')?'wav':'frames';log({kind,args,media:t})
    if(e.ALPHA_FF==='fail')throw fail('decode failed')
    if(kind==='wav')fs.writeFileSync(target,t+':wave')
    else for(let i=1;i<=2;i++)fs.writeFileSync(target.replace('%02d',String(i).padStart(2,'0')),t+':'+(t==='A'?['red','blue']:['yellow','green'])[i-1])
    return ''
  }
  if(b.includes('python')){
    log({kind:'pyprobe',args})
    if(args.join(' ').includes('faster_whisper')&&e.ALPHA_ASR==='missing')throw fail('ASR import failed')
    if(args.join(' ').includes('rapidocr')&&e.ALPHA_OCR==='missing')throw fail('OCR import failed')
    return ''
  }
  return blocked(bin,args)
}
cp.spawn=(bin,args)=>{
  const b=path.basename(String(bin)).toLowerCase();if(!b.includes('python'))return blocked(bin,args)
  const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>{}
  setImmediate(()=>{
    let status=0
    try{
      if(args[0].endsWith('_bili-asr.py')){
        const t=media(args[1]);log({kind:'asr',args,media:t})
        if(e.ALPHA_ASR==='fail'){status=5;child.stderr.write('synthetic ASR failure')}
        else if(e.ALPHA_ASR==='zero')child.stdout.write(JSON.stringify({text:''})+'\n')
        else child.stdout.write(JSON.stringify({text:'口播'+t,segments:[],vad:{ok:false}})+'\n')
      }else if(args[0].endsWith('ocr.py')){
        const dir=args[1],names=JSON.parse(read(path.join(dir,'ocr-order.json'))),values=names.map(n=>read(path.join(dir,n)))
        log({kind:'ocr',args,values})
        const body=values.join('\n')
        child.stdout.write(body)
        child.stderr.write('[ocr] summary chars='+values.join('').length+' loadFail=0 empty=0 total='+values.length+'\n')
      }else{status=127;log({kind:'blocked',bin,args})}
    }catch(err){status=5;child.stderr.write(String(err))}
    child.stdout.end();child.stderr.end();child.emit('close',status,null)
  })
  return child
}
cp.exec=cp.execSync=cp.spawnSync=(bin,args)=>blocked(bin,args)
for(const [mod,method] of [['node:http','request'],['node:http','get'],['node:https','request'],['node:https','get'],['node:net','connect'],['node:net','createConnection']])require(mod)[method]=()=>blocked(mod+'.'+method,[])
globalThis.fetch=()=>blocked('fetch',[])
require('node:module').syncBuiltinESMExports()
