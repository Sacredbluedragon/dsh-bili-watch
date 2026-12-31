// 0.4.9 C223：ASR 转写覆盖不足时给模型的一句解释。
// rate < 2 字/秒多半是背景音乐 / 纯画面，转写出来的字只是把杂音听成字；
// 原来这里只打一条不带 ⚠ 的「质量低」，工具层 filter(⚠) 会把它丢掉，
// 模型只看到后面 OCR / 兜底那一步的输出，于是把「不知道」当成「视频没内容」。
const MIN_COVERAGE = 2

function speechRate(chars: number | null | undefined, dur: number | null | undefined): number | null {
  if (typeof chars !== 'number' || !Number.isFinite(chars) || chars < 0 ||
      typeof dur !== 'number' || !Number.isFinite(dur) || dur <= 0) return null
  return chars / dur
}

export function hasSufficientSpeechCoverage(chars: number | null | undefined, dur: number | null | undefined): boolean {
  const rate = speechRate(chars, dur)
  return rate !== null && rate >= MIN_COVERAGE
}

export function asrCoverageNotice(chars: number | null | undefined, dur: number | null | undefined): string {
  const rate = speechRate(chars, dur)
  if (rate === null || !(rate < MIN_COVERAGE)) return ''
  return `⚠ 转写覆盖不足：${chars} 字 / ${dur} 秒 = ${rate.toFixed(1)} 字/秒（阈值 ${MIN_COVERAGE}），多半是背景音乐或纯画面，改用画面分析`
}
