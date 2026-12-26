// Manual cache-root reporting only. No paths, file system, authority or process state.
/** Counts are nonnegative safe integers. null means unavailable, never a measured zero. */
export type Basis = 'ordinary_current' | 'panel_all_snapshot' | 'cli_all_fresh';
export type Notes = { locked: number; unreadable: number; changed: number; design: number; other: number };
export type Plan = { entries: number | null; files: number; bytes: number | null };
export type Capacity = { files: number; bytes: number };
export type Facts =
  | { basis: Basis; phase: 'preview'; plan: Plan; emptyShellNotes: number; notes: Notes }
  | { basis: Basis; phase: 'refused'; live: boolean; unreadable: boolean; renew: boolean }
  | { basis: Basis; phase: 'run'; executionPlan: Plan | null;
      actual: { files: number; bytes: number; entries: number | null; directFiles: number | null; recycledFiles: number | null };
      failedRecords: number; notes: Notes; emptyConfirmation: boolean;
      observedBvRemoved: number | null; observedBvKept: number; overflow: Capacity | null };
export type Phase = Facts['phase'];
type Outcome = 'preview' | 'refused' | 'mixed' | 'not_applied' | 'files_removed' | 'shells_removed' |
  'shells_kept' | 'confirmed_empty' | 'zero_files';
type Action = 'wait' | 'verify' | 'preview_again';
export type View = { outcome: Outcome; facts: Facts; actions: Action[] } | { outcome: 'unverified'; actions: ['verify'] };

export function insist(condition: unknown): asserts condition {
  if (!condition) throw Error('invalid cleanup facts');
}
export function record(x: unknown): Record<string, unknown> {
  insist(x !== null && typeof x === 'object' && !Array.isArray(x));
  return x as Record<string, unknown>;
}
export function count(x: unknown): number {
  insist(typeof x === 'number' && Number.isSafeInteger(x) && x >= 0);
  return x;
}
export function unknown(): View { return { outcome: 'unverified', actions: ['verify'] }; }
const metric = (x: unknown) => x === null ? null : count(x);
function flag(x: unknown): boolean { insist(typeof x === 'boolean'); return x; }
function exact(r: Record<string, unknown>, keys: string) {
  const expected = keys.split(' ');
  insist(Object.keys(r).length === expected.length && expected.every(k => Object.hasOwn(r, k)));
}
function totals(x: Record<string, unknown>) {
  const files = count(x.files), bytes = count(x.bytes);
  insist(files !== 0 || bytes === 0);
  return { files, bytes };
}
function plan(x: unknown): Plan {
  const a = record(x);
  exact(a, 'entries files bytes');
  const entries = metric(a.entries), files = count(a.files), bytes = metric(a.bytes);
  insist(entries !== 0 || files === 0);
  insist(files !== 0 || bytes === null || bytes === 0);
  return { entries, files, bytes };
}
function notes(x: unknown): Notes {
  const a = record(x);
  exact(a, 'locked unreadable changed design other');
  return { locked: count(a.locked), unreadable: count(a.unreadable), changed: count(a.changed),
    design: count(a.design), other: count(a.other) };
}
// Only this reader owns invariants shared by raw adapters and serialized candidates.
function readFacts(input: unknown): Facts {
  const a = record(input), basis = a.basis, phase = a.phase;
  insist(basis === 'ordinary_current' || basis === 'panel_all_snapshot' || basis === 'cli_all_fresh');
  if (phase === 'refused') {
    exact(a, 'basis phase live unreadable renew');
    const live = flag(a.live), unreadable = flag(a.unreadable), renew = flag(a.renew);
    insist(live || unreadable || renew);
    insist(!renew || (basis !== 'ordinary_current' && !live && !unreadable));
    return { basis, phase, live, unreadable, renew };
  }
  if (phase === 'preview') {
    exact(a, 'basis phase plan emptyShellNotes notes');
    return { basis, phase, plan: plan(a.plan), emptyShellNotes: count(a.emptyShellNotes), notes: notes(a.notes) };
  }
  insist(phase === 'run');
  exact(a, 'basis phase executionPlan actual failedRecords notes emptyConfirmation observedBvRemoved observedBvKept overflow');
  const x = record(a.actual);
  exact(x, 'files bytes entries directFiles recycledFiles');
  const actual = { ...totals(x), entries: metric(x.entries), directFiles: metric(x.directFiles), recycledFiles: metric(x.recycledFiles) };
  const { files, entries, directFiles, recycledFiles } = actual;
  insist(entries === null || (entries <= files && (entries !== 0 || files === 0)));
  const dispositions = (directFiles ?? 0) + (recycledFiles ?? 0);
  insist(dispositions <= files);
  if (directFiles !== null && recycledFiles !== null) insist(dispositions === files);

  const executionPlan = a.executionPlan === null ? null : plan(a.executionPlan);
  const failedRecords = count(a.failedRecords), emptyConfirmation = flag(a.emptyConfirmation);
  const observedBvRemoved = metric(a.observedBvRemoved), observedBvKept = count(a.observedBvKept);
  let overflow: Capacity | null = null;
  if (a.overflow !== null) {
    const o = record(a.overflow);
    exact(o, 'files bytes');
    overflow = totals(o);
  }
  const n = notes(a.notes);
  insist(basis === 'ordinary_current' ? executionPlan === null : !observedBvRemoved);
  if (emptyConfirmation) {
    // Empty token filter precedes the loop; changed/design can precede or accompany it.
    insist(basis === 'panel_all_snapshot' && !files && !failedRecords && !overflow?.files);
    insist(!executionPlan?.files && !executionPlan?.entries);
    insist(!observedBvKept && !n.locked && !n.unreadable);
  }
  return { basis, phase, executionPlan, actual, failedRecords, notes: n, emptyConfirmation, observedBvRemoved, observedBvKept, overflow };
}
function classify(f: Facts): View {
  const actions = new Set<Action>();
  if (f.phase === 'refused') {
    if (f.live) actions.add('wait');
    if (f.unreadable) actions.add('verify');
    if (f.renew) actions.add('preview_again');
    return { facts: f, outcome: 'refused', actions: [...actions] };
  }
  const n = f.notes;
  if (n.locked) actions.add('wait');
  if (n.changed || n.locked || n.unreadable) actions.add(f.basis === 'panel_all_snapshot' ? 'preview_again' : 'verify');
  if (n.other) actions.add('verify');
  if (f.phase === 'preview') return { facts: f, outcome: 'preview', actions: [...actions] };
  if (f.failedRecords || f.overflow?.files) actions.add('verify');
  let outcome: Outcome;
  if (actions.size) outcome = f.actual.files || f.observedBvRemoved ? 'mixed' : 'not_applied';
  else if (f.actual.files) outcome = 'files_removed';
  else if (f.observedBvRemoved) outcome = 'shells_removed';
  else if (f.observedBvKept) outcome = 'shells_kept';
  else if (f.emptyConfirmation && !n.design) outcome = 'confirmed_empty';
  else outcome = 'zero_files';
  return { facts: f, outcome, actions: [...actions] };
}
export function project(f: Facts): View {
  try { return classify(readFacts(f)); } catch { return unknown(); }
}

type Row = Record<string, unknown>;
function list(x: unknown): unknown[] { insist(Array.isArray(x)); return x; }
function rows(x: unknown) { return list(x).map(record); }
function strings(x: unknown) {
  const a = list(x);
  insist(a.every(v => typeof v === 'string'));
  return a.length;
}
const optional = (x: unknown) => x == null ? null : count(x);
function agree(a: number | null, b: number | null) {
  if (a !== null && b !== null) insist(a === b);
  return a ?? b;
}
function absent(a: Row, keys: string) {
  for (const key of keys.split(' ')) insist(!(key in a));
}
function checkFlag(x: unknown, expected: boolean) {
  if (x !== undefined) insist(x === expected);
}
const diskShell = (r: Row) => r.kind === 'empty' && r.scope !== 'confirmation';
function groups(x: unknown) {
  const notes: Notes = { locked: 0, unreadable: 0, changed: 0, design: 0, other: 0 };
  let shells = 0, confirmation = false, capacityNotes = 0;
  for (const r of rows(x)) {
    switch (r.kind) {
      case 'empty':
        if (diskShell(r)) shells++;
        else { insist(!confirmation); confirmation = true; }
        break;
      case 'overflow': capacityNotes++; break; // records, not a count of blocked files
      case 'locked': case 'unreadable': case 'changed': case 'design': notes[r.kind]++; break;
      default: notes.other++; break;
    }
  }
  return { notes, shells, confirmation, capacityNotes };
}
function capacity(x: unknown, markers: number): Capacity | null {
  if (x === undefined) { insist(!markers); return null; }
  const r = record(x), files = count(r.count), bytes = count(r.bytes);
  insist(files > 0 || (!markers && !bytes));
  return { files, bytes };
}
function livePlan(x: unknown, files: unknown): Plan {
  const items = rows(x);
  let total = 0, bytes = 0;
  for (const item of items) {
    const f = count(item.files), b = count(item.bytes);
    insist(f !== 0 || b === 0);
    total = count(total + f);
    bytes = count(bytes + b);
  }
  insist(total === count(files));
  return { files: total, bytes, entries: items.length };
}
function shellsRemoved(x: unknown) {
  if (x === undefined) return null;
  const r = rows(x);
  insist(r.every(diskShell));
  return r.length;
}
const sources = {
  'ordinary-dry': ['ordinary_current', 'preview'], 'ordinary-run': ['ordinary_current', 'run'],
  'cli-all-dry': ['cli_all_fresh', 'preview'], 'cli-all-run': ['cli_all_fresh', 'run'],
  'panel-preview': ['panel_all_snapshot', 'preview'], 'panel-all-run': ['panel_all_snapshot', 'run']
} as const;
type Source = keyof typeof sources;
function preview(basis: Basis, a: Row): Facts {
  absent(a, 'receipt clearState changedCount needRepreview rootView removed skippedOverflow locked unknown');
  if (basis !== 'panel_all_snapshot') absent(a, 'needConfirm');
  const g = groups(a.skipped);
  insist(!g.confirmation && !g.capacityNotes);
  for (const k of ['direct', 'recycled', 'emptyRemoved', 'failed']) {
    if (a[k] !== undefined) insist(list(a[k]).length === 0);
  }
  for (const k of ['removedFiles', 'removedItems', 'directFiles', 'recycledFiles']) {
    if (a[k] !== undefined) insist(count(a[k]) === 0);
  }
  const cap = capacity(a.overflow, 0);
  insist(!cap?.files);
  let p: Plan;
  if (basis === 'panel_all_snapshot') {
    absent(a, 'dryRun plan plannedFiles');
    p = { entries: count(a.count), files: count(a.files), bytes: count(a.bytes) };
    // breakdown exists on full previews, but its occupied set and tokens are NOT the plan.
    if (a.breakdown !== undefined) {
      const r = record(record(a.breakdown).removable);
      insist(r.count === p.entries && r.files === p.files && r.bytes === p.bytes);
    }
  } else {
    insist(a.dryRun === true && list(a.failed).length === 0);
    p = livePlan(a.plan, a.files);
    insist(p.bytes === a.bytes);
    if (basis === 'cli_all_fresh') {
      if (a.plannedFiles !== undefined) insist(a.plannedFiles === p.files);
      if (a.items !== undefined) insist(a.items === p.entries);
    }
  }
  return { basis, phase: 'preview', plan: p, emptyShellNotes: g.shells, notes: g.notes };
}
function execution(basis: Basis, a: Row): Facts {
  insist(a.dryRun === false);
  absent(a, 'receipt clearState changedCount needRepreview needConfirm rootView');
  const all = basis !== 'ordinary_current';
  const g = groups(a.skipped);
  const p = all ? livePlan(a.plan, a.plannedFiles) : null;
  if (p) insist(p.files === a.files);
  else {
    absent(a, 'plannedFiles removedFiles');
    insist(list(a.plan).length === 0);
  }
  const files = count(all ? a.removedFiles : a.files);
  if (all && a.items !== undefined) insist(files === a.items);
  const overflow = capacity(a.overflow, g.capacityNotes);
  insist(overflow !== null);
  return { basis, phase: 'run', executionPlan: all && a.removedItems === undefined && !files && rows(a.failed).length ? null : p,
    actual: { files, bytes: count(a.bytes), entries: optional(a.removedItems),
      directFiles: strings(a.direct), recycledFiles: strings(a.recycled) },
    failedRecords: rows(a.failed).length, emptyConfirmation: g.confirmation, notes: g.notes,
    observedBvRemoved: shellsRemoved(a.emptyRemoved), observedBvKept: g.shells, overflow };
}
export function fromExecutor(source: Source, input: unknown): View {
  try {
    insist(Object.hasOwn(sources, source));
    const a = record(input);
    absent(a, 'refused enumerateError');
    const [basis, phase] = sources[source];
    return project(phase === 'preview' ? preview(basis, a) : execution(basis, a));
  } catch { return unknown(); }
}
export function fromGate(basis: Basis, flags: { live: boolean; unreadable: boolean; renew: boolean }): View {
  return project({ ...flags, basis, phase: 'refused' });
}


// The wire contains only anonymous measurements. The classic-script panel receives a
// ready-to-display heading alongside it; raw names, why and dispositions remain in the old receipt.
type Wire = {protocol: 'dsh.manual-root-cleanup.facts'; version: 1; facts: Facts | null};
type Summary = {manualRoot: Wire; manualRootSummary: string};
const gateBasis = (all: boolean, cli = false): Basis => !all ? 'ordinary_current' : cli ? 'cli_all_fresh' : 'panel_all_snapshot';
function summary(v: View): Summary {
  const f = 'facts' in v ? v.facts : null;
  const manualRoot: Wire = {protocol:'dsh.manual-root-cleanup.facts',version:1,facts:f};
  let text: string;
  if (!f) text = '清理统计无法核实，请检查逐项记录';
  else if (f.phase === 'refused') text = '本次未执行清理';
  else if (f.phase === 'preview') text = `本次将删除 ${f.plan.entries ?? '未知'} 项 / ${f.plan.files} 个文件 / ${f.plan.bytes ?? '未知'} 字节`;
  else if (f.actual.files) text = `已清理 ${f.actual.files} 个文件 / ${f.actual.bytes} B`+
    (f.actual.entries === null ? '' : `（涉及 ${f.actual.entries} 个条目）`);
  else if (v.outcome === 'confirmed_empty') text = '没有可清理的条目';
  else if (v.outcome === 'shells_kept' && !f.notes.design) text = '没有可清理的条目（仅剩空目录，已保留）';
  else text = '没有删除任何文件';
  if (v.outcome==='mixed') text+='；部分完成';
  return {manualRoot,manualRootSummary:text};
}
export function manualGate(all: boolean, live: boolean, unreadable: boolean, renew: boolean, cli = false) {
  const v=project({basis:gateBasis(all,cli),phase:'refused',live,unreadable,renew});
  const s=summary(v);
  const hints={wait:'请等任务结束',verify:'请核实后重试',preview_again:'请重新预览'} as const;
  return {...s,manualRootSummary:[s.manualRootSummary,...v.actions.map(a=>hints[a])].join('；')};
}
export function manualPreview(raw: Record<string,unknown>, all: boolean, panel=false) {
  if (raw.refused || raw.enumerateError || (Array.isArray(raw.failed) && raw.failed.length)) {
    const unreadable=!!raw.enumerateError || (Array.isArray(raw.failed) && !!raw.failed.length);
    return manualGate(all,false,unreadable,!unreadable,!panel);
  }
  const s=summary(fromExecutor(panel?'panel-preview':all?'cli-all-dry':'ordinary-dry',raw));
  const f=s.manualRoot.facts;
  const note=f?.phase==='preview' && !f.plan.entries && !f.plan.files &&
    (f.emptyShellNotes || Object.values(f.notes).some(Boolean)) ?
    !Object.values(f.notes).some(Boolean) ? '没有可清理的文件（空目录处理见上）' : '没有可清理的文件（未清理内容及原因见上）' : '';
  return {...s, note};
}
// User-visible hints and compatibility bits come from this ONE interpretation, never from why strings.
export function manualExecution(raw: Record<string,unknown>, all: boolean, panel: boolean) {
  const refused=all && typeof raw.refused==='string' && raw.refused.length>0;
  const v=refused ? fromGate(gateBasis(all,!panel),{live:false,unreadable:false,renew:true}) :
    fromExecutor(all?(panel?'panel-all-run':'cli-all-run'):'ordinary-run',raw);
  const s=summary(v), f=s.manualRoot.facts;
  const run=f?.phase==='run'?f:null;
  const changedCount=run?.notes.changed??0, locked=!!run?.notes.locked, unreadable=!!run?.notes.unreadable;
  const failed=run?.failedRecords, overflow=run?.overflow?.files;
  const clearState=panel && all && run ?
    changedCount ? (run.actual.files ? 'partial-stale':'all-stale') :
    (run.emptyConfirmation || run.observedBvKept) && !run.actual.files ? 'empty':'ok' : 'ok';
  const needRepreview=!!(refused || locked || unreadable || clearState==='partial-stale' || clearState==='all-stale');
  const reasons:string[]=[];
  if (refused) reasons.push(String(raw.refused));
  if (!f) reasons.push('清理统计无法核实，请检查逐项记录');
  if (clearState==='all-stale') reasons.push(`0 个已清理；${changedCount} 个在你确认之后新增或内容变了，已保留，请重新预览确认后再清理`);
  if (failed) reasons.push(`部分失败：${failed} 项`);
  if (overflow) reasons.push(`回收站空间不足跳过 ${overflow} 项`);
  if (locked) reasons.push(all?'有 gen 帧批次正在被占用，已保留相应条目，请等任务结束后重新预览':'有视频帧批次或共享源正在使用，已保留相关视频，请等任务结束后再清理');
  if (unreadable) reasons.push(all?'有 gen 帧批次无法核实，已保留相应条目，请重新预览':'有视频帧批次或共享源无法核对，已保留相关视频，请重试');
  // A late lock is partial. A new item on a nonempty snapshot is NOT an all-request refusal.
  // CLI has historically had a narrower exit contract (not the opposite of HTTP ok).
  const cliFailed=!!failed || (!all && (locked || unreadable));
  let note='';
  if (run && !run.actual.files && !all && (run.notes.design || run.notes.other || run.notes.changed ||
      run.notes.locked || run.notes.unreadable || run.observedBvKept || run.observedBvRemoved || overflow)) {
    const onlyShells=!Object.values(run.notes).some(Boolean) && !overflow;
    note=onlyShells ? run.observedBvRemoved && !run.observedBvKept ? '没有可清理的文件（空目录已移除）':
      '没有可清理的文件（仅剩空目录，已保留）' : '没有可清理的文件（未清理内容及原因见上）';
  }
  const actions: readonly Action[] = v.actions;
  const advice = actions.includes('wait') ? '请等任务结束后再试' :
    actions.includes('preview_again') ? '请重新预览' : actions.includes('verify') ? '请核实逐项记录后重试' : '';
  return {...s, manualRootSummary:[s.manualRootSummary,advice].filter(Boolean).join('；'),
    clearState,needRepreview,changedCount,locked,unreadable,cliFailed,note,
    why: reasons.length ? reasons.join('；'):undefined,partial:reasons.length>0};
}

