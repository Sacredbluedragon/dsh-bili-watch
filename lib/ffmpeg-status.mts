export const PROBE_STATUS = Object.freeze({
  OK: 'ok',
  MISSING: 'missing',
  NOT_EXECUTABLE: 'not_executable',
  NONZERO: 'nonzero',
  TIMEOUT: 'timeout',
  ERROR: 'error',
} as const)

export type ProbeStatus = typeof PROBE_STATUS[keyof typeof PROBE_STATUS]
