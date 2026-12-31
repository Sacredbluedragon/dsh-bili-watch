import { FLAGS, COMMANDS, type FlagName, type CommandName, type SearchOrder, type AuditFacts, normalizeOrder, acceptedFlagsFor, cliOptionArgv, audit } from '../../lib/params.mjs'
const f:FlagName='asr-max'
const c:CommandName='frames'
const o:SearchOrder=normalizeOrder('click')
const allowed:Set<FlagName>=acceptedFlagsFor(c,{entry:'tool'})
cliOptionArgv(c,[[f,1],['step',0]])
// @ts-expect-error a typo cannot be registered as a known flag
const typo:FlagName='stpe'
// @ts-expect-error invalid declared order
const order:SearchOrder='random'
// @ts-expect-error immutable typed enum values
FLAGS.order.values.push('foo')
// @ts-expect-error declared accept list only permits actual flags
COMMANDS.search.accepts.push('typo')
// @ts-expect-error entry spelling is checked
acceptedFlagsFor(c,{entry:'chat'})
// @ts-expect-error tuple shape of projection input is checked
cliOptionArgv(c,[['step']])
// @ts-expect-error facts must include real dispatch parameters
const facts:AuditFacts={helpCmds:[],dispCmds:[],consumed:[],dispatchParamsAny:[],stepAcceptedByNonUser:false}
void [allowed,o,typo,order,facts,audit]
