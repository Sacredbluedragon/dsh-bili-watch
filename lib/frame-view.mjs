// Same ordinal rule in the offline plan and in the projection of actual members.
export function sheetIndices(length, limit) {
    if (!Number.isSafeInteger(limit) || limit <= 0)
        return [];
    const count = Math.min(limit, length);
    return Array.from({ length: count }, (_, i) => Math.round(i * (length - 1) / Math.max(1, count - 1)));
}
/** files is the exact ordered receipt shared by OCR and save. Select only the requested
 * slots; sec is the sampling target / fps output grid, not the decoded input frame PTS. */
export function frameView(reader, manifest, disk) {
    const files = reader.read(manifest, disk);
    const step = typeof manifest.step === 'number' && Number.isFinite(manifest.step) && manifest.step > 0
        ? manifest.step : null;
    function second(file) {
        if (reader.parseSec)
            return reader.parseSec(file);
        // Scene names are ordinals, not a clock. Older scene batches record no actual times.
        if (manifest.scene || step === null || !reader.seqOf)
            return null;
        const n = reader.seqOf(file);
        const sec = n !== null && Number.isSafeInteger(n) && n > 0 ? (n - 1) * step : NaN;
        return Number.isFinite(sec) ? sec : null;
    }
    function pick(limit = files.length) {
        return sheetIndices(files.length, limit).map((source, i) => {
            const file = files[source];
            return { cell: i + 1, file, sec: second(file) };
        });
    }
    return { files, pick };
}
/** Print one step; subtitles run up to the next selected sample, not the next source frame. */
export function slotRange(start, next, step, duration) {
    const span = Number.isFinite(step) && step > 0 ? step : 0;
    return { displayEnd: start + span,
        cueEnd: next !== null && next > start ? next : duration > start ? duration : start + (span || 5) };
}
