// 配合 c07-output-drift-probe.mjs：在真实入口加载前给 comments 的 success / out.pair 追加 csv。
// 只用于子进程维护性实验，不写入正常规则（不新增 CSV 功能）。
import { OUTPUT_RULES } from '../../lib/output-contract.mjs'
const c = OUTPUT_RULES.comments.bilibili
if (!c.success.includes('csv')) c.success.push('csv')
if (!c.out.pair.includes('csv')) c.out.pair.push('csv')
