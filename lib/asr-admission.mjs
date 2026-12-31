export function asrAdmission(stage, duration, limits, freeMB) {
    if (stage.via === 'text') {
        if (stage.fast)
            return 'fast';
        if (stage.legacy)
            return 'reuse';
        if (!stage.ready)
            return 'unavailable';
    }
    // NaN preserves the original ordered comparisons for an absent duration:
    // text falls through to OCR, whereas direct ASR historically admits it.
    const seconds = duration === undefined ? NaN : duration;
    if (seconds > limits.asrMaxSec)
        return 'duration';
    if (stage.via === 'text' && !(seconds <= limits.asrMaxSec))
        return 'unknown-duration';
    if (seconds > 180 && freeMB < limits.asrMemMB) {
        return stage.via === 'text' ? 'probe-current' : 'memory';
    }
    return 'run';
}
