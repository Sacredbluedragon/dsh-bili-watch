// E04-02（2026-11-30 二次返修）：分 P 产物后缀的单一来源。
//   printText（默认落点）与 cmdOcr（默认输出目录 textOutPath 的 filename）都调它，
//   避免两处各写一份 -pN 规则、改一处漏一处。
//   不带 p / p=1 返回空串——单 P 产物路径逐字节等于改动前，这是回归红线。
export function partSuffix(part: number | undefined) {
  return Number.isInteger(part) && typeof part === 'number' && part > 1 ? `-p${part}` : ''
}
