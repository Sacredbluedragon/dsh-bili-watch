import { resolve } from 'node:path';
import { validHeldPacket, HELD_EXIT } from './held-text.mjs';
import { explicitLocalExport, explicitListExport, explicitBVTextExport, isBVTextExportCommand } from './written-path.mjs';
export function invocationFacts(args, interpreter) {
    const bvTextReceipt = explicitBVTextExport(args, resolve);
    const localExport = args[0] === 'local' ? explicitLocalExport(args, resolve) : null;
    const exportReceipt = explicitListExport(args);
    const written = localExport ?? exportReceipt ?? bvTextReceipt;
    let unit, verifiedFrame, held = null, heldInvalid = false, done = false;
    return {
        receive(value) {
            if (done || !value || typeof value !== 'object')
                return;
            const message = value;
            if (Object.hasOwn(message || {}, 'biliWatchHeldV1')) {
                const packet = message.biliWatchHeldV1;
                if (held || !validHeldPacket(packet))
                    heldInvalid = true;
                else
                    held = packet;
            }
            written?.receive(message);
            if (typeof message?.biliWatchUnit === 'string')
                unit = message.biliWatchUnit;
            if (args[0] === 'text' && typeof message?.biliWatchReadFrame === 'string')
                verifiedFrame = message.biliWatchReadFrame;
        },
        stop(code, why, out, requested) {
            const ack = written?.confirmed() ? '此前已收到匹配的写入回执，但整项操作未确认成功。' : '';
            const action = requested ? '已发出终止请求' : '进程树终止请求失败';
            return { code, out, err: why + '。' + action + '，尚未确认进程树退出。' + ack + '输出可能继续变化；请先核对进程及目标文件，再决定是否重试。' };
        },
        finish(res) {
            if (done)
                return null;
            done = true;
            // issue #12（2026-11-05）：Electron 宿主里 interpreter.path 是 DSH Desktop.exe，
            //   子进程抢单例锁后退出码 0、stdout/stderr 全空、脚本一行没执行。不在这里判失败，
            //   runs.jsonl 就会记成 ok:true —— view/search 静默返回空还被当成成功（数据静默丢失）。
            //   只判 stdout 会误伤 --out：那条路径 stdout 本来就空，stderr 有「✓ 已写入 <path>」，
            //   所以要求 stdout 与 stderr 同时为空；且只在 code === 0 时收紧（信号杀死的 code 是 null，
            //   必须保持原样交给 logRun，别把失败形状改掉）。
            // Exit status is private to this hosted entry, independent of any untrusted stdout.
            const expectsHeld = res.code === HELD_EXIT;
            if (expectsHeld || held || heldInvalid) {
                if (expectsHeld && held && !heldInvalid)
                    res = { ...res, code: 0 };
                else if (expectsHeld || res.code === 0)
                    res = { ...res, code: -6, out: '', err: '本次完整表示传递不完整；不能确认可续读。' };
            }
            // A private HELD_EXIT is success only after the unique valid held packet
            // has been checked. The explicit receipt shares that validated completion,
            // never an arbitrary raw exit42 or success prose.
            const exportPath = written?.finish(res.code) ?? null;
            // A trusted empty read and a held body are mutually exclusive. Do not infer
            // a terminal receipt from prose or the existence of a previous target.
            const emptySubtitle = !held && !expectsHeld && args[0] === 'sub' && bvTextReceipt?.emptyConfirmed(res.code) === true;
            let final = res;
            const bvTextExport = isBVTextExportCommand(args[0]) && (args[0] !== 'text' || !unit || /^BV[0-9A-Za-z]{10}$/i.test(unit));
            if (res.code === 0 && (exportReceipt?.target || (bvTextExport && bvTextReceipt?.target) || (localExport && (res.err || res.out))) && !exportPath && !emptySubtitle) {
                // 不转发疑似成功的人读诊断；保留原有警告。-5 是宿主结果，不是 CLI 退出码。
                const warnings = String(res.err || '').split(/\r?\n/).filter(line => line.includes('⚠'));
                final = { ...res, code: -5, err: ['子进程已退出（0），但没有一致的导出回执；无法确认本次写入。', ...warnings].join('\n') };
            }
            else if (res.code === 0 && !String(res.out || '').trim() && !String(res.err || '').trim() && !exportPath) {
                final = {
                    ...res,
                    code: -4,
                    // 三个字段与 download.log 的「进程已拉起」行同口径：只带 shell= 时用户反推不了
                    // 宿主形态，会误以为是脚本坏了。这里点明进程确实拉起过、只是没执行脚本。
                    err: `进程已拉起，但子进程没有执行脚本（解释器不对？）` +
                        `shell=${interpreter.path} electron=${interpreter.electron} runAsNode=${true}` +
                        `；详见 deps\\download.out.log`,
                };
            }
            if (final.code === 0 && heldInvalid)
                final = { ...final, code: -6, out: '', err: '本次完整表示不一致；不能确认可续读。' };
            return { ...final, unit, verifiedFrame, held: final.code === 0 ? held : null, listExport: !!exportReceipt, bvTextExport, exportPath, ...(emptySubtitle && final.code === 0 ? { emptySubtitle: true } : {}) };
        }
    };
}
