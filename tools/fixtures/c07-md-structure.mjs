// C07 通用 asr 的 MD 结构校验：拒绝「只含正文的纯文本」蒙混过关。
// 与 tools/look.mjs 的 emitTextMd 无 cues 分支对应：标题行 + 空行 + 元信息行 + 空行 + 正文。
export function transcriptMdProblems(text, { title, body, source = 'asr' }) {
  const problems = []
  const s = String(text ?? '')
  const lines = s.replace(/\r\n/g, '\n').split('\n')
  if (lines[0] !== `# ${title}`) problems.push(`首行应为 "# ${title}"`)
  if (lines[1] !== '') problems.push('标题后应有空行')
  const meta = lines[2] || ''
  if (!meta.startsWith('UP：')) problems.push('元信息行应以 "UP：" 开头')
  if (!meta.includes(' · ')) problems.push('元信息行应以 " · " 分隔字段')
  if (!/时长：(\d+m\d{2}s|\d+s)/.test(meta)) problems.push('元信息行缺 "时长："（如 5s / 1m05s）')
  if (!meta.includes(`来源：${source}`)) problems.push(`元信息行缺 "来源：${source}"`)
  if (!meta.includes('时间轴：估算（不是官方字幕）')) problems.push('元信息行缺估算时间轴标记')
  if (lines[3] !== '') problems.push('元信息行后应有空行')
  const tail = lines.slice(4).join('\n').trimEnd()
  if (tail !== String(body)) problems.push('空行后正文应为纯正文（不得缺标题/元信息或夹带其它行）')
  return problems
}
