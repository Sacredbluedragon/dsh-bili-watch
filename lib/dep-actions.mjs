/// <reference path="./platform-node.d.ts" />
// Public compatibility + credential observation I/O. Delete decisions and batch operations live in strict TS.
import { existsSync } from 'node:fs';
import { readCred } from './cred.mjs';
import { credentialSpots } from './delete-targets.mjs';
export { DOWNLOADABLE_IDS, downloadGate } from './download-action.mjs';
export { DELETABLE_IDS, isCredentialConfirmed, normalizeDeleteTargets, deleteGate, makeDeleteResult, summarizeDeleteResults } from './delete-protocol.mjs';
export function credentialResidue(paths) {
    const locations = credentialSpots(paths).map(({ id, label, path }) => {
        if (!existsSync(path))
            return { id, label, path, exists: false, state: 'missing' };
        const r = readCred(path);
        return { id, label, path, exists: r.ok || r.why !== 'enoent', state: r.ok ? 'ok' : r.why === 'enoent' ? 'missing' : r.why };
    });
    return { present: locations.some(l => l.exists), locations };
}
