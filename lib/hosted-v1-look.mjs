/// <reference path="../tools/fixtures/hosted-v1-query.d.ts" />
// Private host-only program. ESM checks this named export before executing any CLI code:
// a mixed installation with an older CLI therefore fails before doing the requested work.
export { hostedLookV1 } from '../tools/look.mjs?hosted-v1';
