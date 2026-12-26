// C07 规则漂移实验：仅在子进程内给 comments 的成功格式与 out.pair 追加 csv，
// 验证每个面向用户的出口都从 OUTPUT_RULES 派生，而不是手写第二份值域。
// 本文件只做维护性实验，不改变正常规则（不新增 CSV 功能）。
import * as oc from '../../lib/output-contract.mjs'

if (process.env.C07_DRIFT === '1') {
  const c = oc.OUTPUT_RULES.comments.bilibili
  if (!c.success.includes('csv')) c.success.push('csv')
  if (!c.out.pair.includes('csv')) c.out.pair.push('csv')
}

const p = oc.evaluateOutputPlan({ cmd: 'comments', argv: ['--format', 'text', '--out', 'x'] })
const pNoFormat = oc.evaluateOutputPlan({ cmd: 'comments', argv: ['--out', 'x'] })
const out = {
  mutated: process.env.C07_DRIFT === '1',
  usageSuffix: oc.usageSuffix('comments'),
  pairError: p.errors[0]?.message || '',
  pairErrorNoFormat: pNoFormat.errors[0]?.message || '',
  helpOutSection: oc.helpOutSection(),
  helpFormatSection: oc.helpFormatSection(),
  slashOutputHint: oc.slashOutputHint(),
  toolFormatDescription: oc.toolFormatDescription('comments'),
  toolOutDescription: oc.toolOutDescription('comments'),
  describeCommand: JSON.stringify(oc.describeCommand('comments')),
}
process.stdout.write(JSON.stringify(out, null, 2))
