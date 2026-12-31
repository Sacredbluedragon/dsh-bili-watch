// Developer-only: compile in a private, fresh stage; compare by default, never install on demand.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const sourcePattern = /^(?:(?:index|auto-trigger)\.ts|(?:lib|tools|scripts)\/[\w-]+\.mts)$/
const norm = rel => rel.split(path.sep).join('/')
const outOf = source => source.replace(/\.mts$/, '.mjs').replace(/\.ts$/, '.js')
function regular(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (stat && !stat.isFile()) throw Error('not a regular file: '+norm(path.relative(root,file)))
  return stat
}
function emittedFiles(dir) {
  const collect = (where) => fs.readdirSync(where,{withFileTypes:true}).flatMap(entry => {
    const abs = path.join(where, entry.name)
    if (entry.isDirectory()) return collect(abs)
    if (!entry.isFile()) throw Error('nonregular compiler output: '+abs)
    return [norm(path.relative(dir,abs))]
  })
  return collect(dir).sort()
}
function registered(config) {
  const files = readJson(config).files
  if (!Array.isArray(files) || !files.length) throw Error('no source registration')
  const sources = new Map()
  for (const entry of files) {
    if (typeof entry !== 'string' || !entry.startsWith('../../')) throw Error('invalid registered source: '+entry)
    const relative = entry.slice(6)
    if (!sourcePattern.test(relative) || relative.endsWith('.d.mts')) throw Error('invalid registered source: '+entry)
    const source = path.join(root, relative)
    if (!regular(source)) throw Error('missing source: '+relative)
    if (sources.has(relative.toLowerCase())) throw Error('duplicate source: '+relative)
    sources.set(relative.toLowerCase(),relative)
  }
  // Also reject an unregistered product source even when nobody currently imports it.
  for (const dir of ['', 'lib', 'tools', 'scripts']) {
    for (const entry of fs.readdirSync(path.join(root,dir),{withFileTypes:true})) {
      const relative = dir ? dir+'/'+entry.name : entry.name
      if (sourcePattern.test(relative) && !relative.endsWith('.d.mts') && !sources.has(relative.toLowerCase()))
        throw Error('unregistered product source: '+relative)
    }
  }
  return [...sources.values()].map(outOf).sort()
}
function run() {
  const args = process.argv.slice(2)
  if (args.length > 1 || (args.length && args[0] !== '--write')) {
    throw Error('usage: node tools/fixtures/manual-root-build.mjs [--write]')
  }
  const write = args[0] === '--write'
  const version = readJson(path.join(here,'package.json')).devDependencies.typescript
  const ts = path.join(here,'node_modules','typescript')
  if (!fs.existsSync(path.join(ts,'package.json')) || readJson(path.join(ts,'package.json')).version !== version) {
    throw Error('TypeScript '+version+' required: npm ci --prefix tools/fixtures --include=dev --ignore-scripts')
  }
  const config = path.join(here,'tsconfig.json')
  const outputs = registered(config)
  const tmpBase = fs.realpathSync(os.tmpdir())
  const tmp = fs.mkdtempSync(path.join(tmpBase,'dsh-ts-build-'))
  try {
    const stage = path.join(tmp,'emit')
    const build = spawnSync(process.execPath,[path.join(ts,'bin','tsc'),'-p',config,'--outDir',stage],
      {cwd:here,stdio:'inherit'})
    if (build.error) throw build.error
    if (build.status !== 0) throw Error('TypeScript compilation failed ('+(build.status ?? build.signal)+')')
    const emitted = emittedFiles(stage)
    if (JSON.stringify(outputs)!==JSON.stringify(emitted))
      throw Error('unexpected compiler output; missing: '+outputs.filter(x=>!emitted.includes(x)).join(', ')+
        '; unregistered: '+emitted.filter(x=>!outputs.includes(x)).join(', '))
    const changed = []
    for (const name of outputs) {
      const dest = path.join(root,name)
      const parent = fs.realpathSync(path.dirname(dest))
      const rel = path.relative(fs.realpathSync(root),parent)
      if (rel.startsWith('..') || path.isAbsolute(rel)) throw Error('outside product root: '+name)
      const stat = regular(dest)
      const bytes = fs.readFileSync(path.join(stage,name))
      const before = stat ? fs.readFileSync(dest) : null
      if (!before || !before.equals(bytes)) changed.push({name,dest,bytes,before,mode:stat?.mode & 0o777})
    }
    if (changed.length && !write)
      throw Error(changed.map(x=>(x.before?'stale':'missing')+' '+x.name).join(', ')+
        '; rebuild with npm --prefix tools/fixtures run build:ts')

    // Type checking, exact emission and comparison above finish before any product write.
    // Adjacent temp files keep replacement on the same filesystem; if a replacement
    // fails, restore already replaced files. This is a developer tree, not a live installer.
    const pending = [], done = [], owned = new Set(), preserve = new Set()
    try {
      changed.forEach((x,i)=>{
        const sibling = (suffix) => x.dest+'.dsh-ts-'+path.basename(tmp)+'-'+i+'.'+suffix+'.tmp'
        const next = sibling('next'), prior = sibling('prior')
        const mode = x.before ? x.mode : (x.bytes.subarray(0,2).toString()==='#!' ? 0o755 : 0o644)
        const p = {...x,next,prior}; pending.push(p)
        fs.writeFileSync(next,x.bytes,{flag:'wx',mode}); owned.add(next); fs.chmodSync(next,mode)
        if(x.before) {fs.writeFileSync(prior,x.before,{flag:'wx',mode:x.mode}); owned.add(prior); fs.chmodSync(prior,x.mode)}
      })
      for (const p of pending) {
        const current = regular(p.dest)
        if (p.before ? !current || !fs.readFileSync(p.dest).equals(p.before) : current)
          throw Error('output changed during build: '+p.name)
      }
      for(const p of pending) {
        fs.renameSync(p.next,p.dest); done.push(p)
      }
    } catch(err) {
      const failures=[]
      for(const p of done.reverse()) try {
        if(p.before) fs.renameSync(p.prior,p.dest)
        else fs.unlinkSync(p.dest)
      } catch(e) { preserve.add(p.prior); failures.push(p.name+': '+e.message+'; recover from '+p.prior) }
      if(failures.length) throw Error(err.message+'; rollback incomplete: '+failures.join('; '))
      throw err
    } finally {
      for(const p of pending) {
        if(owned.has(p.next) && fs.existsSync(p.next)) fs.unlinkSync(p.next)
        // Preserve a previous image if rollback itself could not restore it.
        if(owned.has(p.prior) && fs.existsSync(p.prior) && !preserve.has(p.prior)) fs.unlinkSync(p.prior)
      }
    }
    console.log('TypeScript '+version+': '+outputs.length+' generated module(s) match; '+changed.length+' written')
  } finally {
    fs.rmSync(tmp,{recursive:true,force:true})
  }
}
try {run()} catch(err) {console.error(err.message);process.exitCode=1}
