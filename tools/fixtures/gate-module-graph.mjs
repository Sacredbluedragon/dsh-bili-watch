// C343：主闸的模块依赖与发布范围。只读源码，不执行被扫描的脚本。
import { posix } from 'node:path'

const scope = (s) => /^(?:tools|scripts)\/[\w./-]+\.mjs$/.test(s)
const fixtureName = (s) => /^[\w-][\w.-]*\.mjs$/.test(s)
const norm = (s) => posix.normalize(s.replace(/\\/g, '/'))
const regexWords = new Set('return throw case yield await typeof void delete new in of instanceof else do'.split(' '))
const embeddedRefs = () => /['"`]((?:tools|scripts)\/[\w./-]+\.mjs)['"`]/g

// 实际源码上的轻量词法：区分正则、除法、注释及引号；模板的插值递归进入代码。
// 另外保留排除区间供第二扫法使用，第二扫法会独立检查长文本段里的显式路径。
export function gateSourceLiterals(s) {
  const literals = []
  const excluded = []
  let i = 0
  const skipComment = (block) => {
    const start = i
    const end = block ? s.indexOf('*/', i + 2) : s.indexOf('\n', i + 2)
    i = end < 0 ? s.length : end + (block ? 2 : 0)
    excluded.push([start, i])
  }
  const regexEnd = (start) => {
    let inClass = false
    for (let j = start + 1; j < s.length; j++) {
      const c = s[j]
      if (c === '\n' || c === '\r') return 0
      if (c === '\\') { j++; continue }
      if (c === '[') inClass = true
      else if (c === ']') inClass = false
      else if (c === '/' && !inClass) {
        j++
        while (/[a-z]/i.test(s[j] || '')) j++
        return j
      }
    }
    return 0
  }
  const push = (start, end, kind) => literals.push({ text: s.slice(start, end), start, kind })
  const template = () => {
    let start = i
    while (i < s.length) {
      if (s[i] === '\\') { i += 2; continue }
      if (s[i] === '`') { push(start, i, 'template'); i++; return }
      if (s[i] === '$' && s[i + 1] === '{') {
        push(start, i, 'template')
        i += 2
        code(true)
        start = i
        continue
      }
      i++
    }
    push(start, i, 'template')
  }
  const code = (inExpr) => {
    let depth = 0
    let allowRegex = true
    while (i < s.length) {
      const c = s[i], n = s[i + 1]
      if (/\s/.test(c)) { i++; continue }
      if ((i === 0 && c === '#' && n === '!') || (c === '/' && n === '/')) { skipComment(false); continue }
      if (c === '/' && n === '*') { skipComment(true); continue }
      if (c === '/' && allowRegex) {
        const end = regexEnd(i)
        if (end) { excluded.push([i, end]); i = end; allowRegex = false; continue }
      }
      if (c === "'" || c === '"') {
        i++
        const start = i
        while (i < s.length && s[i] !== c) {
          i += s[i] === '\\' ? 2 : 1
        }
        push(start, i, 'quote')
        i++
        allowRegex = false
        continue
      }
      if (c === '`') { i++; template(); allowRegex = false; continue }
      if (/[A-Za-z_$]/.test(c)) {
        const start = i++
        while (/[\w$]/.test(s[i] || '')) i++
        allowRegex = regexWords.has(s.slice(start, i)) && s[start - 1] !== '.'
        continue
      }
      if (/[0-9]/.test(c)) {
        i++
        while (/[\w.]/.test(s[i] || '')) i++
        allowRegex = false
        continue
      }
      if ((c === '+' || c === '-') && n === c) { i += 2; continue }
      if (c === '{') depth++
      else if (c === '}') {
        if (inExpr && depth === 0) { i++; return }
        depth--
      }
      allowRegex = !')]}'.includes(c)
      i++
    }
  }
  code(false)
  return { literals, excluded }
}

export function gateModuleGraph({ read, isFile, covered, entry = 'tools/verify.mjs' }) {
  const graph = new Set()
  const absent = new Set()
  const missed = new Set()
  const pending = [entry]
  let literalCount = 0
  while (pending.length) {
    const rel = pending.pop()
    if (graph.has(rel)) continue
    if (!isFile(rel)) { absent.add(rel); continue }
    graph.add(rel)
    const source = read(rel)
    const parent = posix.dirname(rel)
    const { literals, excluded } = gateSourceLiterals(source)
    literalCount += literals.length
    const direct = new Set()
    const note = (p, required = false) => {
      p = norm(p)
      if (!scope(p)) return
      if (isFile(p)) { direct.add(p); pending.push(p) }
      else if (required) absent.add(p)
    }
    for (const lit of literals) {
      const t = lit.text
      const before = source.slice(Math.max(0, lit.start - 80), lit.start - 1)
      // 只对无歧义的 import/read/夹具调用报告磁盘缺件。其他字符串可能是合成
      // 沙箱的文件名；若仓库确有该文件，仍按现行规则纳入发布清单差集。
      if (scope(t)) note(t, /(?:\bread|\bimport|\brunFixture)\s*\(\s*$/.test(before))
      else if (/^\.{1,2}\/[\w./-]+\.mjs$/.test(t)) {
        const isImport = /(?:\bfrom|\bimport)\s*$|\bimport\s*\(\s*$/.test(before)
        note(posix.join(parent, t), isImport)
      } else if (fixtureName(t)) {
        const isFixture = /\b(?:runFixture|bProbe)\s*\(\s*$/.test(before)
        note('tools/fixtures/' + t, isFixture)
        note(posix.join(parent, t))
      }
      if (lit.kind === 'template' || t.length > 50) {
        for (const m of t.matchAll(embeddedRefs())) note(m[1])
      }
    }
    // 独立裸字面量扫描，而非重用 literals；只排除词法已确认是注释或
    // 正则的区间，遇解析漏吞的长串仍会独立发现。
    let span = 0
    for (const m of source.matchAll(embeddedRefs())) {
      while (span < excluded.length && excluded[span][1] <= m.index) span++
      if (span < excluded.length && excluded[span][0] <= m.index) continue
      const p = norm(m[1])
      if (scope(p) && isFile(p) && !direct.has(p)) missed.add(p)
    }
  }
  const sorted = (a) => [...a].sort()
  return {
    graph: sorted(graph), literalCount, absent: sorted(absent), missed: sorted(missed),
    missing: sorted([...graph].filter((p) => !covered.has(p))),
  }
}

// 用同一解析器核：正则中的引号不吞随后长模板/插值，真实间接依赖发布时不可漏，
// 注释中的假引用即使磁盘上同名文件存在也不能进入图。
export function gateGraphControls() {
  const entry = 'tools/verify.mjs'
  const nest = 'tools/fixtures/nest.mjs'
  const child = 'tools/fixtures/child.mjs'
  const quoted = 'tools/generated.mjs'
  const comment = 'scripts/comment-only.mjs'
  const regex = 'scripts/regex-only.mjs'
  const escaped = regex.replace('/', '\\/')
  const src = [
    'const re = /[\'"`]/g',
    'const ghost = /"' + escaped + '"/',
    'const embedded = `' + '多'.repeat(300) + " read('" + quoted + "') ${runFixture('nest.mjs')}`",
    '// read("' + comment + '")',
    '/* read("' + comment + '") */',
  ].join('\n')
  const files = new Map([
    [entry, src], [nest, "import './child.mjs'"], [child, ''],
    [quoted, ''], [comment, ''], [regex, ''],
  ])
  const run = (covered) => gateModuleGraph({ read: (p) => files.get(p), isFile: (p) => files.has(p), covered })
  const covered = new Set([entry, nest, child, quoted])
  const normal = run(covered)
  const noRelease = run(new Set([entry, nest, quoted]))
  files.delete(child)
  const noDisk = run(covered)
  return {
    parsed: normal.graph,
    clean: normal.graph.length === 4 && normal.graph.includes(quoted) && normal.graph.includes(child)
      && !normal.graph.includes(comment) && !normal.graph.includes(regex)
      && !normal.absent.length && !normal.missing.length && !normal.missed.length,
    missingRelease: noRelease.missing.length === 1 && noRelease.missing[0] === child,
    missingDisk: noDisk.absent.length === 1 && noDisk.absent[0] === child,
  }
}
