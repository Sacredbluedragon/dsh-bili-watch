#!/usr/bin/env node
// C226：边界守卫 —— 四类禁词只允许出现在目标位置，新增散落调用一律 exit 1。
// 白名单与现状基线都写在本文件内的常量里，不从外部文件读（否则改白名单就能绕过）。
//   ALLOW_FILES = 1720 段给的目标位置（C227 搬家后的落点），按文件放行。
//   LEGACY      = 挂闸那一刻的现状命中，按「相对路径|规范行文本」放行；
//                 新增一行同禁词但文本不同 → 不命中 → 红。C227 搬家后这些行自然消失。
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const rootAt = args.indexOf('--root')
const ROOT = rootAt >= 0 ? resolve(args[rootAt + 1]) : resolve(dirname(fileURLToPath(import.meta.url)), '..')
const EMIT = args.includes('--emit-legacy')
// C240：运行期往 LEGACY 里 .add() 一条时，源码里的初始化值仍是空集，抠源码文本的
// 判据会全绿，而守卫 :66 用的是被污染的运行期 Set → 直接放行。只有让守卫自己
// 在扫描结束后 dump 最终集合，判据读那个，才看得到污染。
const DUMP = args.includes('--dump-legacy')

// C239：删掉 `fs.` 前缀。按守卫自己的口径现数，带前缀的字面量在扫描面里 0 行，
// 裸调用 166 行 / 10 文件 —— 旧禁词从立起来那天起一次都没守住过任何删除调用。
// 其余三类本来就是裸的，只有这一类不一致。
const FORBIDDEN = ['rmSync(', 'process.platform', 'spawn(', 'execFileSync(']
// 每个条目旁边的注释回答「为什么这个文件必须永久豁免」，不是复述文件名。
// 这份名单按 C265 与现抽的真实调用分布双向咬合：有调用却没登记 = 守卫误报；
// 登记了却没有调用 = 预先放行未来的散落调用，等于给绕过留位置。
const ALLOW_FILES = {
  'rmSync(': [
    'index.js',                  // 宿主插件的迁移与清理收尾，删的是本插件自己的旧目录和半截迁移产物
    'lib/cache-path.mjs',        // 缓存根初始化时清掉自己刚造的临时探测目录
    'lib/config.mjs',            // 配置写坏时把坏文件留档，只删本插件刚写的临时文件
    'lib/artifact-ledger.mts',   // 写入账本后只清本次临时件；此源及下行产物限已登记的这一行。
    'lib/artifact-ledger.mjs',   // 与上一行同一职责的生成物，禁止其它删除。
    'lib/source-cleanup.mjs',    // 通用 URL 下载产物「谁写谁删」，退出钩子收尾
    'tools/look.mjs',            // CLI 命令收尾删本次临时目录与下载产物
    'tools/verify.mjs',          // 判据文件：每条坑造临时树再清掉，大量调用都是清理自己刚造的临时路径，不是产品删除路径
  ],
  'process.platform': [
    'lib/platform.mjs',          // 平台真值唯一读取处，其余文件一律走它的封装，不许自己摸平台
  ],
  'spawn(': [
    'lib/exec.mjs',              // 子进程调用唯一封装处，统一处理 Windows 路径、超时与错误透传
  ],
  'execFileSync(': [
    'lib/exec.mjs',              // 同步执行唯一封装处，外面不许再起第二份
  ],
}
// 守卫自身含禁词字面量（就是下面 FORBIDDEN），扫自己会自指，跳过。
const SELF = 'scripts/check-boundaries.mjs'
const EXCLUDE_DIRS = ['node_modules', '_backup', '.git', 'coverage']
// 1505 段 §三 1：dist 只认根级。写成路径前缀后，发布面内的 lib/dist/ 会被扫到，
// 而根级 dist/ 仍排除；boundaryGhostScan 读 --dump-legacy 的 excludePaths，两边同源。
const EXCLUDE_PATHS = ['tools/fixtures', 'dist']
const EXTS = /\.(mjs|js|cjs|py|mts|ts)$/
const norm = (p) => p.split(sep).join('/')

// 这份快照摄于 2026-11-11，只准缩不准长；新增的散落调用一律修掉，不许加豁免。
// key 用「相对路径|规范行文本」，不含行号，行号漂移不失配；由 --emit-legacy 用同一套
// 扫描逻辑生成后固化在这里，运行期不读外部文件。C227-E 双向咬合：
//   LEGACY 集合 == 独立现抽的存量 key 集合，既满足「非空」，又防人往里塞新豁免。
// ALLOW_FILES 仍是第一层文件级放行（C265 双向咬合验它），两者语义不同不许合并。
const LEGACY_KEYS = [
  "tools/verify.mjs|//     ① openSync(f,'r+') 持有写句柄后 rmSync(f)                    → 未抛",
  "tools/verify.mjs|//     ② 文件 chmod 0o444 后 rmSync(f)                              → 未抛",
  "tools/verify.mjs|//     ③ 子目录里的文件持句柄，rmSync(sub,{recursive:true})          → 未抛",
  "tools/verify.mjs|for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }) } catch {} }",
  "tools/verify.mjs|for (const s of [a, b]) rmSync(s.root, { recursive: true, force: true })",
  "tools/verify.mjs|rmSync(bad, { force: true })",
  "tools/verify.mjs|rmSync(box, { recursive: true, force: true })",
  "tools/verify.mjs|rmSync(cache, { recursive: true, force: true })",
  "tools/verify.mjs|rmSync(d, { recursive: true, force: true })",
  "tools/verify.mjs|rmSync(deps, { recursive: true, force: true })",
  "tools/verify.mjs|rmSync(dir, { recursive: true, force: true })",
  "tools/verify.mjs|rmSync(dir2, { recursive: true, force: true })",
  "tools/verify.mjs|rmSync(dir3, { recursive: true, force: true })",
  "tools/verify.mjs|rmSync(emptyDir, { recursive: true, force: true })",
  "tools/verify.mjs|rmSync(f)",
  "tools/verify.mjs|rmSync(home, { recursive: true, force: true })",
  "tools/verify.mjs|rmSync(homeEmpty, { recursive: true, force: true })",
  "tools/verify.mjs|rmSync(p, { force: true })   // login --poll 成功后就是这么删的",
  "tools/verify.mjs|rmSync(part)",
  "tools/verify.mjs|rmSync(shared, { force: true })",
  "tools/verify.mjs|rmSync(t, { recursive: true, force: true })",
  "tools/verify.mjs|rmSync(t0, { recursive: true, force: true })",
  "tools/verify.mjs|rmSync(tmp, { recursive: true, force: true })",
  "tools/verify.mjs|rmSync(userDir, { recursive: true, force: true })",
  "tools/verify.mjs|rmSync(work, { recursive: true, force: true })",
  "tools/verify.mjs|try { rmSync(f, { force: true }) } catch (e) { realCode = e.code }",
  "tools/verify.mjs|try { rmSync(kindDir, { recursive: true, force: true }) } catch {}",
  "tools/verify.mjs|} finally { rmSync(bad.dir, { recursive: true, force: true }) }",
  "tools/verify.mjs|} finally { rmSync(box, { recursive: true, force: true }) }",
  "tools/verify.mjs|} finally { rmSync(dir, { recursive: true, force: true }) }",
  "tools/verify.mjs|} finally { rmSync(empty, { recursive: true, force: true }) }",
  "tools/verify.mjs|} finally { rmSync(ok.dir, { recursive: true, force: true }) }",
  "tools/verify.mjs|} finally { rmSync(p.dir, { recursive: true, force: true }) }",
  "tools/verify.mjs|} finally { rmSync(r1, { recursive: true, force: true }) }",
  "tools/verify.mjs|} finally { rmSync(r2, { recursive: true, force: true }) }",
  "tools/verify.mjs|} finally { rmSync(r3, { recursive: true, force: true }) }",
  "tools/verify.mjs|} finally { rmSync(shadow, { recursive: true, force: true }) }",
  "tools/verify.mjs|} finally { rmSync(t2, { recursive: true, force: true }) }",
  "tools/verify.mjs|} finally { rmSync(tmp, { recursive: true, force: true }) }",
  "tools/verify.mjs|} finally { rmSync(tmp2, { recursive: true, force: true }) }",
  "tools/verify.mjs|} finally { rmSync(tmpPath, { force: true }) }",
  "tools/verify.mjs|} finally { rmSync(dirA, { recursive: true, force: true }) }",
  "tools/verify.mjs|} finally { rmSync(dirB, { recursive: true, force: true }) }",
  "tools/verify.mjs|} finally { rmSync(base, { recursive: true, force: true }) }",
  "tools/verify.mjs|try { rmSync(dir, { recursive: true, force: true }) } catch {}"
]
// 已获准位置的现行调用清单，只供独立逐行对账，不参与正常扫描时的豁免判定。
// 安装器与模型卸载在同一处执行已确认的永久删除，并把底层错误交回调用方。
const REVIEWED_KEYS = [
  "tools/verify.mjs|must(look.includes('removeKey:()=>rmSync(LOGIN_KEY_FILE,{force:true})'), 'CLI removeKey 未接到真实 key 删除')"
]
// Reviewed nonlegacy locations: source business decisions remain inside their transaction/lock.
// Same text at a second unreviewed site is not permission. The counts include duplicated
// existing sites only (e.g. stage cleanup on the two frame paths). No file is newly allowlisted.
// Pure declarations retain raw scan accounting, but a declaration cannot authorize a call.
// Pair evidence is regenerated only after a clean strict TS build byte-compares the installed
// output. The guard checks both byte digests, missing members and every raw call independently.
const PRECISE = {
  "lib/recognition-execution.mts|try{child=io.spawn(bin,args,{...spawnOpts,stdio:['ignore','pipe','pipe']})}": 1,
  "lib/recognition-execution.mjs|child = io.spawn(bin, args, { ...spawnOpts, stdio: ['ignore', 'pipe', 'pipe'] });": 1,
  "lib/installer-transfer.mts|try{child=p.spawn(cmd,args,opts)}": 1,
  "lib/installer-transfer.mjs|child = p.spawn(cmd, args, opts);": 1,
  "lib/runs.mts|try { rmSync(bak, { force: true }) } catch {}": 1,
  "lib/runs.mjs|rmSync(bak, { force: true });": 1,
  "lib/recycle.mts|rmSync(path, { recursive, force: true })": 1,
  "lib/recycle.mts|rmSync(e.path)": 1,
  "lib/recycle.mjs|rmSync(path, { recursive, force: true });": 1,
  "lib/recycle.mjs|rmSync(e.path);": 1,
  "lib/bv-frames.mjs|rmSync(backup, { recursive: true, force: true });": 1,
  "lib/bv-frames.mjs|rmSync(join(dir, 'manifest.json'), { force: true });": 2,
  "lib/bv-frames.mjs|rmSync(join(dir, name), { force: true });": 1,
  "lib/bv-frames.mjs|rmSync(path, { force: true });": 1,
  "lib/bv-frames.mjs|rmSync(stage, { recursive: true, force: true });": 2,
  "lib/bv-frames.mts|for(const name of retire){changed.add(name);rmSync(join(dir,name),{force:true})}": 1,
  "lib/bv-frames.mts|if(st)rmSync(path,{force:true})": 1,
  "lib/bv-frames.mts|rmSync(join(dir,'manifest.json'),{force:true})": 1,
  "lib/bv-frames.mts|try{rmSync(join(dir,'manifest.json'),{force:true})}catch(err){failed.push('撤销不完整回执失败：'+messageOf(err))}": 1,
  "lib/bv-frames.mts|}finally{if(!keepBackup)rmSync(backup,{recursive:true,force:true})}": 1,
  "lib/bv-frames.mts|}finally{rmSync(stage,{recursive:true,force:true})}": 2,
  "lib/frame-ocr.mjs|rmSync(input, { recursive: true, force: true });": 1,
  "lib/frame-ocr.mts|finally{if(input!==dir)try{rmSync(input,{recursive:true,force:true})}catch{}}": 1,
  "lib/local-media.mjs|rmSync(wav, { force: true });": 2,
  "lib/local-media.mts|try { rmSync(wav, { force: true }) } catch {}": 2,
  "lib/nonbv-frames.mjs|rmSync(join(dir, name), { force: true });": 1,
  "lib/nonbv-frames.mjs|rmSync(manifestPath, { force: true });": 1,
  "lib/nonbv-frames.mjs|rmSync(tmp, { recursive: true, force: true });": 1,
  "lib/nonbv-frames.mts|for (const name of retired) rmSync(join(dir, name), { force: true })": 1,
  "lib/nonbv-frames.mts|rmSync(manifestPath, { force: true })": 1,
  "lib/nonbv-frames.mts|try { rmSync(tmp, { recursive: true, force: true }) } catch {}": 1,
  "lib/nonbv-speech.mjs|rmSync(cacheTxt, { force: true });": 1,
  "lib/nonbv-speech.mjs|rmSync(cacheTxtTmp, { force: true });": 1,
  "lib/nonbv-speech.mts|try { rmSync(cacheTxt, { force: true }) } catch {}": 1,
  "lib/nonbv-speech.mts|try { rmSync(cacheTxtTmp, { force: true }) } catch {}": 1,
  "scripts/release-log.mjs|child = spawn(cmd, args, {": 1,
  "scripts/release-log.mjs|if (process.platform === 'win32' && child.pid) {": 1,
  "tools/verify.mjs|}finally{rmSync(dir,{recursive:true,force:true})}": 1,
  "tools/verify.mjs|}finally{rmSync(work,{recursive:true,force:true})}": 1,
  "lib/exec.mts|return execFileSync(bin, args, opts)": 1,
  "lib/exec.mjs|return execFileSync(bin, args, opts);": 1,
  "lib/exec.mts|return spawn(cmd, args, opts)": 1,
  "lib/exec.mjs|return spawn(cmd, args, opts);": 1,
  "lib/platform.mts|return process.platform": 1,
  "lib/platform.mjs|return process.platform;": 1,
  "index.ts|rmSync(DEPS_LOCK_FILE, { force: true })": 2,
  "index.ts|rename:renameSync,remove:p=>rmSync(p,{recursive:true,force:true}),": 1,
  "index.ts|try { rmSync(outFile, { force: true }) } catch {}": 1,
  "index.js|rmSync(DEPS_LOCK_FILE, { force: true });": 2,
  "index.js|rename: renameSync, remove: p => rmSync(p, { recursive: true, force: true }),": 1,
  "index.js|rmSync(outFile, { force: true });": 1,
  "tools/look.mts|rmSync(tmp, { recursive: true, force: true })": 1,
  "tools/look.mts|try { rmSync(tmp, { recursive: true, force: true }) } catch {}": 1,
  "tools/look.mts|removeKey: () => rmSync(LOGIN_KEY_FILE, { force: true }),": 1,
  "tools/look.mjs|rmSync(tmp, { recursive: true, force: true });": 2,
  "tools/look.mjs|removeKey: () => rmSync(LOGIN_KEY_FILE, { force: true }),": 1,
  "lib/bv-substrip.mts|files.rmSync(tmp,{recursive:true,force:true})": 1,
  "lib/bv-substrip.mts|try{files.rmSync(tmp,{recursive:true,force:true})}catch{}": 1,
  "lib/bv-substrip.mjs|files.rmSync(tmp, { recursive: true, force: true });": 2,
  "lib/cache-path.mts|rmSync(probe, { force: true })": 1,
  "lib/cache-path.mts|if (mine) { try { rmSync(dst, { force: true }) } catch {} }  // 清掉半份，源一个字节不动": 1,
  "lib/cache-path.mts|rmSync(tmp, { force: true }) // 任何分支都不留 .tmp 残骸": 1,
  "lib/cache-path.mjs|rmSync(probe, { force: true });": 1,
  "lib/cache-path.mjs|rmSync(dst, { force: true });": 1,
  "lib/cache-path.mjs|rmSync(tmp, { force: true }); // 任何分支都不留 .tmp 残骸": 1,
  "lib/config.mts|try { rmSync(tmp, { force: true }) } catch {}": 1,
  "lib/config.mjs|rmSync(tmp, { force: true });": 1,
  "lib/artifact-ledger.mts|try { rmSync(tmp, { force: true }) } catch {}": 1,
  "lib/artifact-ledger.mjs|rmSync(tmp, { force: true });": 1,
  "lib/source-cleanup.mts|try { rmSync(dir, { recursive: true, force: true }) } catch {}": 1,
  "lib/source-cleanup.mjs|rmSync(dir, { recursive: true, force: true });": 1,
  "lib/host-run.mts|child=runtime.spawn(runtime.interpreter.path,[runtime.script,...args],{": 1,
  "lib/host-run.mjs|child = runtime.spawn(runtime.interpreter.path, [runtime.script, ...args], {": 1,
  "lib/installer-native.mts|const r=spawn(cmd,args,{": 1,
  "lib/installer-native.mjs|const r = spawn(cmd, args, {": 1,
  "scripts/fetch-deps.mts|const child=spawn(cmd,args,{windowsHide:true,env:opts.env||process.env,cwd:opts.cwd,stdio:['ignore','pipe','pipe']})": 1,
  "scripts/fetch-deps.mjs|const child = spawn(cmd, args, { windowsHide: true, env: opts.env || process.env, cwd: opts.cwd, stdio: ['ignore', 'pipe', 'pipe'] });": 1
}
// BV speech no longer removes an old partial transcript on retry; the old removal entries retired.
const DECLARATIONS = {
  "lib/recognition-execution.mts|type Ports={spawn(bin:string,args:string[],opts:SpawnOptions):Child;stderr(text:string):unknown;safeError(text:string):string}": 1,
  "lib/installer-transfer.mts|spawn(cmd:string,args:string[],opts:RunOptions):Child": 1,
  "lib/artifact-node.d.ts|export function rmSync(path:string, options?:{force?:boolean;recursive?:boolean}):void": 1,
  "lib/platform-node.d.ts|export function execFileSync(file:string,args:readonly string[],opts:ProductExecOptions):string|import('node:buffer').NodeBytes|null": 1,
  "lib/platform-node.d.ts|export function spawn(file:string,args:readonly string[],opts:ProductSpawnOptions):ProductChild": 1,
  "lib/host-run.mts|spawn(bin:string,argv:string[],opts:SpawnOptions):Child": 1,
  "scripts/fetch-deps.mts|getBuiltinModule(name:'node:child_process'):{spawn(cmd:string,args:string[],opts:{windowsHide:true;env:Env;cwd:string|undefined;stdio:['ignore','pipe','pipe']}):NativeChild}": 1
}
const PAIRS = {
  "installer-model-gpu": [
    "4efa07f1918d7c8bfdb844f1cb1aa27cf60b2d1a812c1f2382a83348d742ca0c",
    "de48db7d6d23e66fd4d8a91645d5bc923fdc04878d59d1c7c12ee0b73ddb42b7"
  ],
  "recognition-execution": [
    "5e5d43ea47996d637a54968caac4878f416994b4208c8d58fb5c7eed47e62296",
    "b8b00f6aa310a7c9e00a47af54d945e1f5333bad6f8dab0166ee9d9bde209a9e"
  ],
  "installer-transfer": [
    "65c28c79eff3c81c2f74d6340661e863b3dc185c5d13ba91fe25417c9982bb73",
    "2a6a2e8ab86ac1e046bf4e67440c0a0f9b6703c9aaa8c1345da5f27ac5445f01"
  ],
  "runs": [
    "4b6bcd3ba417205c2c39cc379494acb22bca0ea464881bfcf13c98bea7f97713",
    "77d6ac059f70ce3216a124886ac40ae67be40c8fe8589a59d263640983cb2989"
  ],
  "legacy-cache": [
    "c7a29a983924588353f007da4175588b73a7a23a013323a7e5e3fc0b31b71db9",
    "f0d14dcb5e80541ee8f60c0ae71d80cba4a8cb04e8d7154c32a6bedc5dbe536c"
  ],
  "recycle": [
    "6992a7641ddd19b2ac2e067a72990e61d912e87148a3eb3c15816f6f41c23b2d",
    "09872a73d481b846a01c8630034f25254da7f1b0509cdef5d508791eeddec06f"
  ],
  "artifact-ledger": [
    "7aa2a59a0bfb4201bc497fdc8e6b64adef8885bc0f57561d3232226c4783ebaf",
    "6144578607d895612efa0ae1a7dbf21cd1a012c935c49a01bb9edfbbcd4a973a"
  ],
  "bv-frames": [
    "47a9d440042443fffb5467c7287c3ed8412948e4a883a59c9d477745b6f55dc9",
    "b4912f8a00e25a7b409bd1f8202e05ade43f37c900fa069153a76d434dbe51c0"
  ],
  "frame-ocr": [
    "6e2194b9fc54ef62bdcbf506b578c83105643633bedf0285b55e236c2a9f4ace",
    "bff0630059f7f97b084cb3156721bc994c669b22ec9c0eed4584070baf6e21df"
  ],
  "local-media": [
    "d670e8b8274bc73c8f2f01885f776dadc89b80e0f10985630407240c7c41efca",
    "41780f42af819ce65bb1665e5faf3263c7b1191b30d34fe9c726cc5da60beed5"
  ],
  "nonbv-frames": [
    "dc11ed794c7f0fe4ce19178b1c234a8ec2cd32d33f87bef65cfc48f7c6deb3a6",
    "47da533118b32f7208c39947292c51ba77bd7b14d7719ddb889bddbadf9b0b68"
  ],
  "nonbv-speech": [
    "488b4696daa0a4df23f23dcb938047eb64f2a89080d6b398b646f4ccf61aeafc",
    "e409bea1004514dfc87020dbe97fe66d07af15072aa89298e2d5808e40739dbe"
  ],
  "bv-speech-execution": [
    "2f97e877ca75f76481114187f9ef19ec9bc263dcc37f8fc2d8a8a4ada09cb3be",
    "60a583ceb574ed4bf37efe80514c9c953f09de8baf18ba4ca9a5f87b49de83d1"
  ],
  "held-storage": [
    "5cf7f37edcb090ff1737926a6d5e70575c72c69002edbc3d3b71972d624797f1",
    "3267582ae8c98b340b184ff3f27c505b047db9494ba105dc188dbf16951e0236"
  ],
  "text-artifact": [
    "d6518a852cb4b90960736571289b8e9a320f22cc6b843ffa698c72ec3c83c869",
    "f65bd2190c65c8151e63ff93a020d7138c11da4c4ba9344b2b02c2472523bf83"
  ],
  "delete-targets": [
    "cfaded2b0b48d8d81e1f487fd578d1c443afed563c4aaa988d66485b96747a01",
    "a3fdefb4141177c5e4bcb61c995c44446b7becb9fbbdd531786b97e6bd0ba84e"
  ],
  "delete-protocol": [
    "af10db4bf5a9da635b8c7a7d113b45ac415422d1b28ad0c8f713be401d878301",
    "e8e090ba7bd28b38af3b2ad7c49feaa6861350c65dd3262b45028d999f5d7207"
  ],
  "save-frames": [
    "859d426ff2df33e9e3f57a058059e8af2812b00dfea40f91eacc11b99ed6f355",
    "8f7652ab0b512332a8c15497d11d23d9092c39dff2d8fb87974bc83f0437ffa7"
  ],
  "exec": [
    "892efb1c29a847037c2611d2d473597437a220379abeb89a819246024f73fbaf",
    "770b8316f1c6eac719d064367b5c5a3ea5ba446adb19af96e4af71ca1e5c0ad9"
  ],
  "platform": [
    "302708b77ab41eca66a1038a5e088c31de9e1aae7afc93e2f5815cbdd729d3f7",
    "4bdde8725b92187785f66edce8e68848798c2cb345b6fd6eed40fdf844aa37f9"
  ],
  "bv-substrip": [
    "8817d9d5fe8ecce648eeaf767492272187816f292021e429d606ee86c03c0f0b",
    "d8121776699e90301b0ce0a382bc8c592fc0822d6a80fefd2f23e4e3dfdd0094"
  ],
  "cache-path": [
    "01daf8956314af0162533dc1526eebcf1159abeeac56951bd6e248d1277bffd8",
    "8fc03516b811c8460033a5309759860b3fa86227ca4b86622d1ffc5603a76e26"
  ],
  "config": [
    "074ed0db064eba5de7b85ed209792684b9daadf1b1864b5f52152a7461fd61c8",
    "eed8c0a649f79c17ccd6b14cc7693243dfa42dc91a08dbf23f4eddb132f3bba3"
  ],
  "source-cleanup": [
    "f3147243434adc27261d4233f7a0f36595e87fa40a9260d399b4fb675339fd9f",
    "91c1c1fbdcdded489f6466112fccee72d75783cf3883f8f0639b23d3831943f3"
  ],
  "host-run": [
    "8593791b6d7a8ada74248252db56c2d17d541b1a45987055fc944627c7c1d5ee",
    "4523f0b2f88d3c8510285617516ce2f6eb402bbe5557f8a74c7b092c9cf4e168"
  ],
  "installer-native": [
    "190ca38f4c4f53a73bb7243e8728b42c82c8201534a6c46f0f32abf8e4fe59dc",
    "4d72746fb28daac5f95a0ec1baf0db7a472f85ae01abf7ee773f759f6b096789"
  ],
  "cli-io": [
    "3ee30d9a24981e34b1e5d77c73f4b355a3333f0f8a8a58c68e9250204767df3e",
    "10809e2658d7620829310a903707360eaa8161515647f626559a19d6d6364f11"
  ],
  "locks": [
    "e1df12b9e484a33f22f579d082a6afaafe007d871d014ab5797cf2e9e58c3949",
    "da058bee3c047bfe4a904baae04668c228b760f4654de6a51eaa13b643142ed5"
  ],
  "host-http": [
    "3798700ffb73423b85868aa892259b2f877520082cf8e3c2bc821a25f3599005",
    "f276ac530c24cbbea5839572c6ba8aabd0bd0480847adf7ada3fbb4a8415ff70"
  ],
  "host-panel-actions": [
    "da83a05301ce256ace0ac063f2ee76eed91a1c17ddf7743ae29ecab49ac97a08",
    "8fd66c1f06abc72d643fb902d83d4f2a17f16870244e16c39a3e5c31ad34448b"
  ]
}
// Separate unlink family: does not dilute the four original classes, their metrics, or LEGACY.
 // Existing locks, owned cache/partial files and fixture cleanup are confined to exact sites.
 // Speech only cleans attempt-scoped tmp/WAV; its interface is declaration-only. Held cleanup
 // uses the verified directory/owned inode, and text-artifact cleans its wx temporary inode.
const UNLINK_SITES = {
  "lib/delete-targets.mts|export interface FilePorts {lstat(p:string):Stat;unlink(p:string):void; safe(s:string):string;mask(p:string):string}": 1,
  "lib/delete-targets.mts|try{io.unlink(path)}catch(e){return loc(spot,'failed',io.safe(reason(e)))}": 1,
  "lib/delete-targets.mjs|io.unlink(path);": 1,
  "lib/artifact-node.d.ts|export function unlinkSync(path: string): void": 1,
  "lib/bv-speech-execution.mjs|unlinkSync(cacheTxtTmp);": 4,
  "lib/bv-speech-execution.mjs|unlinkSync(ownedTmp);": 1,
  "lib/bv-speech-execution.mjs|unlinkSync(ownedWav);": 1,
  "lib/bv-speech-execution.mts|if (ownedWav && existsSync(ownedWav)) unlinkSync(ownedWav)": 1,
  "lib/bv-speech-execution.mts|try { if (existsSync(cacheTxtTmp)) unlinkSync(cacheTxtTmp) } catch {}": 3,
  "lib/bv-speech-execution.mts|try { if (ownedTmp && existsSync(ownedTmp)) unlinkSync(ownedTmp) } catch {}": 1,
  "lib/bv-speech-execution.mts|writeFileSync(path:string,data:string,encoding:'utf8'|{encoding:'utf8';flag:'wx'}):void;attemptId():string;copyExclusive(from:string,to:string):void;unlinkSync(path:string):void;": 1,
  "lib/bv-speech-execution.mts|} catch { try { if (existsSync(cacheTxtTmp)) unlinkSync(cacheTxtTmp) } catch {} }": 1,
  "lib/held-storage.mjs|unlinkSync(file);": 1,
  "lib/held-storage.mjs|unlinkSync(tmp);": 1,
  "lib/held-storage.mts|for(const {file,identity} of owned)try{if(storage.ownedFile(file,identity))unlinkSync(file)}catch{}": 1,
  "lib/held-storage.mts|if(identity)try{if(ownedFile(tmp,identity))unlinkSync(tmp)}catch{}": 1,
  "lib/media.mts|try { unlinkSync(part) } catch {}": 1,
  "lib/media.mjs|unlinkSync(part);": 1,
  "lib/save-frames.mjs|unlinkSync(full);": 1,
  "lib/save-frames.mts|try { unlinkSync(full) } catch {}           // 只清本次创建的半成品，不动别人文件": 1,
  "lib/text-artifact.mjs|unlinkSync(tmp);": 1,
  "lib/text-artifact.mts|if(owned) try { if(sameFile(owned,lstatSync(tmp,{bigint:true}))) unlinkSync(tmp) }catch{}": 1,
  "tools/verify.mjs|try { unlinkSync(lock) } catch {} // 死锁（PID 死 或 mtime 旧）：删掉再抢一次": 1,
  "tools/verify.mjs|try { unlinkSync(p) } catch {}": 1,
  "tools/verify.mjs|unlinkSync(artifact)": 1,
  "tools/verify.mjs|unlinkSync(late)": 1,
  "tools/verify.mjs|unlinkSync(lock)": 1,
  "tools/verify.mjs|unlinkSync(logFile)": 2,
  "tools/verify.mjs|unlinkSync(slot.lock)": 1,
  "index.ts|import {closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeSync, writeFileSync} from 'node:fs'": 1,
  "index.ts|lstat:lstatSync, unlink:unlinkSync, safe:s=>sanitizeWhy(s,300), mask:s=>sanitizeDiagText(s),": 1,
  "index.js|import { closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeSync, writeFileSync } from 'node:fs';": 1,
  "index.js|lstat: lstatSync, unlink: unlinkSync, safe: s => sanitizeWhy(s, 300), mask: s => sanitizeDiagText(s),": 1,
  "lib/locks.mts|unlinkSync(f)": 2,
  "lib/locks.mjs|unlinkSync(f);": 2,
  "lib/cli-io.mts|if (tmp) { try { unlinkSync(tmp) } catch {} }": 1,
  "lib/cli-io.mjs|unlinkSync(tmp);": 1
}
const RELEASE_LOG_SHA256 = "4ce434e4202b14390e87b23ea89226d24904b4352d4471c697f6892fcb3249b7"
const LEGACY = EMIT ? new Set() : new Set(LEGACY_KEYS)

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name)
    const rel = norm(relative(ROOT, abs))
    if (EXCLUDE_DIRS.includes(name) || EXCLUDE_PATHS.some((p) => rel === p || rel.startsWith(p + '/'))) continue
    let st
    try { st = statSync(abs) } catch { continue }
    if (st.isDirectory()) walk(abs, out)
    else if (EXTS.test(name)) out.push({ abs, rel })
  }
  return out
}

const unlinkSeen = new Map(), unlinkErrors = []
const hits = []
for (const f of walk(ROOT)) {
  if (f.rel === SELF) continue
  const lines = readFileSync(f.abs, 'utf8').split(/\r?\n/)
  lines.forEach((line, i) => {
    // Count operations, not just lines. A declaration never authorizes a call beside it.
    // On the host, an unlinkSync reference is itself a capability (whether invoked,
    // exported or passed); all existing direct call sites elsewhere retain their exact budget.
    // Count member access, not just calls, so passing or aliasing the new port also trips the guard.
    const nativeUnlink = ['index.ts','index.js'].includes(f.rel) ? /\bunlinkSync\b/g : /\bunlinkSync\s*\(/g
    const portUnlink = /(?:\??\.\s*unlink\b|\[\s*['"]unlink['"]\s*\])/g
    const portDeclaration = f.rel === 'lib/delete-targets.mts' ? [...line.matchAll(/\bunlink\s*\([^)]*\)\s*:\s*void\b/g)].length : 0
    const unlinkCount = [...line.matchAll(nativeUnlink)].length + [...line.matchAll(portUnlink)].length + portDeclaration
    if (unlinkCount) {
      const k = f.rel+'|'+line.trim(), seen = (unlinkSeen.get(k) || 0)+unlinkCount
      unlinkSeen.set(k, seen)
      if (seen > (UNLINK_SITES[k] || 0)) unlinkErrors.push(f.rel+':'+(i+1)+': unreviewed unlink operation or declaration')
    }
    for (const token of FORBIDDEN) {
      if (!line.includes(token)) continue
      hits.push({ rel: f.rel, line: i + 1, text: line.trim(), token, key: `${f.rel}|${line.trim()}` })
    }
  })
}

if (EMIT) {
  console.log(JSON.stringify([...new Set(hits.map((h) => h.key))].sort(), null, 2))
  process.exit(0)
}

// 1505B §三 ⑧：两套计数分别与各自口径对账。产品面的非白名单命中必须是 0；
// 判据面的命中允许存在，但必须逐条进 LEGACY 且总数咬死。
const isJudge = (h) => h.rel.startsWith('tools/verify')
const face = {
  productHits: hits.filter((h) => !isJudge(h)).length,
  judgeHits: hits.filter(isJudge).length,
}
// In addition to legacy policy, reviewed sites are limited by exact normalized text and
// occurrence count; drift in a paired module invalidates the same-source proof even if no
// forbidden text changed. Minimal synthetic probe trees omit unrelated pairs by design.
const budget = new Map(Object.entries({...PRECISE, ...DECLARATIONS}))
const seen = new Map()
const badNow = hits.filter(h => {
  if (budget.has(h.key)) {
    const n = (seen.get(h.key) || 0) + 1
    seen.set(h.key, n)
    return n > budget.get(h.key)
  }
  if (!isJudge(h)) return !LEGACY.has(h.key)
  return !ALLOW_FILES[h.token].includes(h.rel) && !LEGACY.has(h.key)
})
const files = new Set(walk(ROOT).map(f => f.rel))
const digest = rel => createHash('sha256').update(readFileSync(join(ROOT, rel))).digest('hex')
const fullTree = files.has('tools/look.mjs') && files.has('tools/verify.mjs')
const pairErrors = []
for (const [base, hashes] of Object.entries(PAIRS)) {
  const members = [`lib/${base}.mts`, `lib/${base}.mjs`]
  if (!fullTree && !members.some(f => files.has(f))) continue
  for (const [i, rel] of members.entries()) {
    if (!files.has(rel)) pairErrors.push(`${rel}: missing generated pair member`)
    else if (digest(rel) !== hashes[i]) pairErrors.push(`${rel}: source/generated proof drift`)
  }
}
if (files.has('scripts/release-log.mjs') && digest('scripts/release-log.mjs') !== RELEASE_LOG_SHA256)
  pairErrors.push('scripts/release-log.mjs: reviewed script context drift')
// Scope the host proof to the actual capability/dispatch wiring and the real HTTP
// confirmation gate, not the whole index.js (other host responsibilities can evolve).
// Exact pair hashes above independently cover the two path sources, path classification,
// unlink and readback, confirmation, lock and target dispatch in strict source AND emitted JS.
if (fullTree) {
 const hostProofs = {
  "index.ts": {
    "sha": "5506b667ca289ab57ec651e11ce6fc52c7c8f04f31b36c03f9fef986f1204ab9",
    "refs": {
      "const deleteResidueOf:PanelPorts['deleteResidueOf'] = (row, {credRes}) => deleteResidue(deleteIO, row, credRes)": 1,
      "const deleteIO:Parameters<typeof performDelete>[0] = {": 1,
      "const deleteBatchIO:Parameters<typeof requestDelete>[1] = {": 1,
      "perform:id=>performDelete(deleteIO,id), invalidate:invalidateDepsProbeCaches, safe:deleteIO.safe,": 2,
      "delete:body=>requestDelete(body,deleteBatchIO),loginQr,loginCheck:loginCheckOnce,loginPoll:loginPollOnce,": 1
    }
  },
  "index.js": {
    "sha": "5c2f9d64ea0de6ef8da59f654ee2cbbda6867efe1fb637f9921411f47d41e314",
    "refs": {
      "const deleteResidueOf = (row, { credRes }) => deleteResidue(deleteIO, row, credRes);": 1,
      "const deleteIO = {": 1,
      "const deleteBatchIO = {": 1,
      "perform: id => performDelete(deleteIO, id), invalidate: invalidateDepsProbeCaches, safe: deleteIO.safe,": 2,
      "delete: body => requestDelete(body, deleteBatchIO), loginQr, loginCheck: loginCheckOnce, loginPoll: loginPollOnce,": 1
    }
  }
}
 for (const [rel, proof] of Object.entries(hostProofs)) {
  if (!files.has(rel) || digest(rel)!==proof.sha) unlinkErrors.push(rel+': managed unlink capability/path/batch wiring drift')
  const seen = new Map()
  for (const line of readFileSync(join(ROOT,rel),'utf8').split(/\r?\n/)) {
   const n=[...line.matchAll(/\b(?:deleteIO|deleteBatchIO)\b/g)].length
   if(!n) continue
   const k=line.trim();seen.set(k,(seen.get(k)||0)+n)
   if(seen.get(k)>(proof.refs[k]||0)) unlinkErrors.push(rel+': unexpected delete capability consumer: '+k)
  }
  for(const [k,n] of Object.entries(proof.refs)) if(seen.get(k)!==n) unlinkErrors.push(rel+': managed delete consumer count drift: '+k)
 }
}

const preciseErrors = []
if (fullTree) for (const [key,count] of Object.entries(UNLINK_SITES)) {
  if ((unlinkSeen.get(key)||0)!==count) unlinkErrors.push(key+': unlink site count drift')
}
if (fullTree) for (const [key, count] of budget) {
  if ((seen.get(key) || 0) !== count) preciseErrors.push(`${key}: reviewed count ${seen.get(key) || 0} != ${count}`)
}
face.productBad = badNow.filter((h) => !isJudge(h)).length
face.judgeBad = badNow.filter(isJudge).length

// C240：把**运行期最终集合**原样交出去，判据只读这个，不再去源码里抠初始化表达式。
// 顺带带出另两个常量，让判据的形状前提也能核（读不到东西时不许把「空」当通过）。
if (DUMP) {
  // C317：把扫面口径与命中总数一并自报，判据拿守卫自己的真值做独立现抽，
  // 不许另抄一份 EXCLUDE/EXTS 常量（抄的那份会随守卫改动悄悄脱节）。
  console.log(JSON.stringify({
    legacy: [...LEGACY], reviewed: [...REVIEWED_KEYS, ...Object.keys(PRECISE), ...Object.keys(DECLARATIONS)], precise: PRECISE, declarations: DECLARATIONS, pairErrors, preciseErrors, unlinkErrors, forbidden: FORBIDDEN, allowFiles: ALLOW_FILES,
    excludeDirs: EXCLUDE_DIRS, excludePaths: EXCLUDE_PATHS, exts: EXTS.source,
    self: SELF, hits: hits.length,
    productHits: face.productHits, judgeHits: face.judgeHits,
    productBad: face.productBad, judgeBad: face.judgeBad,
  }))
  process.exit(0)
}

const bad = badNow
if (bad.length || pairErrors.length || preciseErrors.length || unlinkErrors.length) {
  console.error(`边界守卫：${bad.length} 处禁词出现在白名单之外（共扫 ${hits.length} 处命中）`)
  for (const h of bad) console.error(`  ${h.rel}:${h.line}  [${h.token}]  ${h.text.slice(0, 160)}`)
  for (const error of [...pairErrors, ...preciseErrors, ...unlinkErrors]) console.error(`  ${error}`)
  process.exit(1)
}
console.log(`边界守卫：通过（扫 ${hits.length} 处禁词命中，全部在原白名单、历史基线或精确登记内；产品面 ${face.productHits} 处 / 判据面 ${face.judgeHits} 处）`)
