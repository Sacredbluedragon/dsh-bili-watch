// Node ESM query is an intentional identity boundary; NodeNext does not resolve query URLs.
// Only this path suffix is admitted. The name and type depend on the actual look.mts
// implementation; never substitute a guessed result type or drop the static re-export.
declare module '*tools/look.mjs?hosted-v1' {
  export const hostedLookV1: typeof import('../../tools/look.mjs').hostedLookV1;
}
