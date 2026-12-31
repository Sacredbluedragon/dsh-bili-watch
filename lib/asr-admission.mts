/** Admission for local speech transcription, not for subtitle/OCR quality.
 * The text cascade may reuse a verified legacy result without an engine.
 * Direct ASR has already checked readiness/cache when it reaches this gate. */
type Limits = { asrMaxSec: number; asrMemMB: number };
type Stage = { via: 'direct' } | { via: 'text'; fast: boolean; legacy: boolean; ready: boolean };
type Decision = 'probe-current' | 'run' | 'reuse' | 'fast' | 'unavailable' | 'duration' | 'memory' | 'unknown-duration';

export function asrAdmission(stage: Stage, duration: number | undefined, limits: Limits, freeMB: number): Decision {
  if (stage.via === 'text') {
    if (stage.fast) return 'fast';
    if (stage.legacy) return 'reuse';
    if (!stage.ready) return 'unavailable';
  }
  // NaN preserves the original ordered comparisons for an absent duration:
  // text falls through to OCR, whereas direct ASR historically admits it.
  const seconds = duration === undefined ? NaN : duration;
  if (seconds > limits.asrMaxSec) return 'duration';
  if (stage.via === 'text' && !(seconds <= limits.asrMaxSec)) return 'unknown-duration';
  if (seconds > 180 && freeMB < limits.asrMemMB) {
    return stage.via === 'text' ? 'probe-current' : 'memory';
  }
  return 'run';
}
