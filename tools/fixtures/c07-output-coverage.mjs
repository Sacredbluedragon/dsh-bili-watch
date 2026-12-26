// R5：输出规则组合的覆盖键现算器。唯一值域来源是 lib/output-contract.mjs 的 OUTPUT_RULES；
// 这里只负责把规则结构翻译成覆盖键，不保存任何命令/格式清单。
export function requiredCoverage(rules) {
  if (!rules || typeof rules !== 'object') throw new Error('requiredCoverage 需要 OUTPUT_RULES')
  const keys = []
  for (const [cmd, table] of Object.entries(rules)) {
    for (const [route, r] of Object.entries(table)) {
      if (r.success === null) { keys.push(`${cmd}/${route}/fixed/stdout`); continue }
      for (const f of r.success) keys.push(`${cmd}/${route}/${f}/stdout`)
      const kind = r.out?.kind
      if (kind === 'file-data' || kind === 'file-image') {
        for (const f of (r.out.pair ?? r.success)) keys.push(`${cmd}/${route}/${f}/file`)
      } else if (kind === 'dir') {
        for (const f of r.success) keys.push(`${cmd}/${route}/${f}/dir`)
      }
    }
  }
  return [...new Set(keys)]
}

export function coverageLabel(key) {
  const dim = key.split('/')[3]
  if (dim === 'file') return '合法 --out 写盘'
  if (dim === 'dir') return '成功目录产物写盘'
  return key.includes('/fixed/') ? '固定文本 stdout 渲染' : '成功 stdout 渲染'
}

export function missingDetail(key, coverage = []) {
  const label = coverageLabel(key)
  const recs = coverage.filter((c) => c.key === key)
  if (!recs.length) return `缺例 ${key}（${label}）`
  const r = recs[recs.length - 1]
  const lack = []
  if (!r.rcOk) lack.push('rc 非 0')
  if (!r.body) lack.push('正文断言不足或未过')
  if (!r.dest) lack.push('去向断言不足或未过')
  return `缺例 ${key}（有例但${lack.join('、') || '断言不足'}；${label}）`
}
