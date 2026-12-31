// Historical .json sidecar shape; no inferred timing.
import { writeTextArtifact } from './text-artifact.mjs';
export function textJsonPath(txtPath) {
    const p = String(txtPath);
    if (!p.endsWith('.txt'))
        throw new Error('结构化副本只跟 .txt 同名：' + p);
    return p.slice(0, -4) + '.json';
}
export function textJsonPayload({ bv, kind, text, cues = null }) {
    const body = String(text ?? '');
    return { video: bv, source: kind, timeline: null, text: body, chars: body.length, ...(Array.isArray(cues) && cues.length ? { cues } : {}) };
}
export function writeTextJson(txtPath, payload, finalPath) {
    const p = finalPath || textJsonPath(txtPath);
    return writeTextArtifact({ target: p, body: JSON.stringify(payload, null, 2) + '\n', defaultDerived: false }).path;
}
export const textJsonLine = (p) => '结构化: ' + p;
