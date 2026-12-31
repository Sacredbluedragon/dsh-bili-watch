// Compatibility entry for existing direct consumers; one process-wide state remains in lib.
import { checkOutDir } from '../lib/export-boundary.mjs';
export { checkOutDir };
export { DIAG, TRACK_BUF, argv, cmd, pos, opt, optFromArgv, flag, flagFromArgv, positional, say, warn, track, recordDiag, emitFailureJson, setQuiet, isQuiet } from '../lib/cli-io.mjs';
