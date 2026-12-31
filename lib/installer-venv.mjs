/** Managed Python venv lifecycle. A venv is built at its final path (Windows
 * launchers embed paths); a previous environment is moved only to hold its bytes
 * during the transaction and is never run from the temporary name. */
import { pythonExecutable, ASR_VENV_NAME, OCR_VENV_NAME } from './py-env-plan.mjs';
const PYPI = 'https://pypi.org/simple';
const PREFIX_CHECK = 'import os,sys;assert sys.prefix!=sys.base_prefix and os.path.samefile(sys.prefix,sys.argv[1]) and (3,10)<=sys.version_info[:2]<=(3,14)';
const detail = (e) => e instanceof Error ? e.message : String(e);
export function createVenvInstaller(t, p) {
    const managed = [p.join(t.deps, ASR_VENV_NAME), p.join(t.deps, OCR_VENV_NAME)];
    const exe = (venv) => pythonExecutable(venv, { win: t.win });
    const guard = (path) => { if (p.kind(path) === 'other')
        throw new Error(`受管 venv 路径不是普通目录，拒绝覆盖：${path}`); };
    const assertVenv = (venv) => { if (!managed.includes(venv))
        throw new Error('只能安装 DEPS 内的受管 ASR/OCR 环境'); guard(venv); };
    const runPy = (py, args) => p.run(py, ['-I', '-B', '-X', 'utf8', ...args], { timeout: 30000 });
    function probeResult(label, r) {
        if (r.code === 0)
            return true;
        const tail = (r.err || r.out || '（无输出）').split(/\r?\n/).filter(Boolean).slice(-8).map(s => p.clean(s).slice(0, 500)).join('\n');
        p.print(`    ! ${label}（rc=${r.code}）：${tail}`);
        p.log(`${label}（rc=${r.code}）：${tail}`);
        return false;
    }
    const running = (venv) => p.kind(p.dirname(exe(venv))) === 'directory' && p.exists(exe(venv)) && probeResult('受管解释器路径/版本复检失败', runPy(exe(venv), ['-c', PREFIX_CHECK, venv]));
    const working = (venv, probe, ready) => ready() && running(venv) && probeResult('受管环境导入复检失败', runPy(exe(venv), ['-c', probe]));
    const hasPip = (py) => runPy(py, ['-m', 'pip', '--version']).code === 0;
    const journal = (venv) => `${venv}.installing`;
    const marker = (dir) => p.join(dir, 'transaction.json');
    const backup = (dir) => p.join(dir, 'previous');
    const expected = (venv) => JSON.stringify({ schema: 1, target: venv });
    function checkJournal(venv) {
        const dir = journal(venv);
        guard(dir);
        if (p.kind(dir) === 'missing')
            return false;
        if (!p.exists(marker(dir)) || p.read(marker(dir)) !== expected(venv))
            throw new Error(`恢复目录归属不明，请检查：${dir}`);
        guard(backup(dir));
        return true;
    }
    function removeDir(dir) { guard(dir); if (p.kind(dir) === 'directory')
        p.remove(dir, true); }
    function retireJournal(venv) {
        const src = journal(venv), retired = `${src}.retired-${p.unique()}`;
        if (p.kind(retired) !== 'missing')
            throw new Error(`临时恢复目录冲突：${retired}`);
        p.rename(src, retired); // commit point; never promote a venv built elsewhere
        try {
            removeDir(retired);
        }
        catch (e) {
            p.print(`    ! 安装事务已结束，旧件留在 ${retired}（${detail(e)}）`);
        }
    }
    function restoreInterrupted(venv) {
        if (!checkJournal(venv))
            return;
        const old = backup(journal(venv));
        if (p.kind(old) === 'directory') {
            removeDir(venv);
            p.rename(old, venv); // old launchers are useful only at original path
            p.log(`恢复上一次安装的原环境：${venv}`);
        }
        // If no previous was ever moved, do not destroy what's at the target.
        // The next fresh probe decides whether a new transaction is needed.
        retireJournal(venv);
    }
    // Discard only a candidate created by the current locked transaction. Never
    // sweep filename patterns or follow a top-level junction into another env.
    function clearCandidate(venv) { assertVenv(venv); removeDir(venv); }
    async function bootstrapPip(py) {
        if (hasPip(py))
            return true;
        if (p.run(py, ['-I', '-B', '-m', 'ensurepip', '--upgrade']).code === 0 && hasPip(py))
            return true;
        const gp = p.join(t.deps, `.get-pip-${p.unique()}.py`);
        try {
            await p.download('https://bootstrap.pypa.io/get-pip.py', gp, 'get-pip.py');
            const r = await p.runLogged(py, ['-I', '-B', gp], { timeout: 0 });
            if (r.code !== 0) {
                p.error(`✗ get-pip.py 执行失败：${p.clean(r.err || r.out || r.outLog || String(r.code))}`);
                return false;
            }
            return hasPip(py);
        }
        catch (e) {
            p.error(`✗ 取不到 get-pip.py 或 pip 引导失败：${p.clean(detail(e))}`);
            p.error('  手工装好后重跑本脚本：');
            p.error('    Debian/Ubuntu: sudo apt install python3-pip python3-venv');
            p.error('    Fedora/RHEL:   sudo dnf install python3-pip');
            p.error('    macOS:         brew install python');
            p.error('  公司网络/代理下：先设 HTTPS_PROXY=http://host:port 再重跑');
            return false;
        }
        finally {
            try {
                if (p.exists(gp))
                    p.remove(gp, false);
            }
            catch (e) {
                p.print(`    ! 引导文件清理失败：${gp}（${detail(e)}）`);
            }
        }
    }
    async function installAtIndex(py, args, uv, index) {
        if (uv) {
            p.log(`uv pip install ${args.slice(1).join(' ')}（--python ${py}）`);
            return p.runLogged(uv, ['pip', 'install', '--python', py, ...args.slice(1), '--index-url', index], { timeout: 0 });
        }
        p.log(`pip install ${args.join(' ')}（${py}）`);
        return p.runLogged(py, ['-I', '-B', '-m', 'pip', ...args, ...(t.proxy ? ['--proxy', t.proxy] : []), '-i', index], { timeout: 0 });
    }
    async function withMirrorFallback(py, args, uv) {
        const first = await installAtIndex(py, args, uv, t.index);
        if (first.code === 0 || t.index === PYPI)
            return first;
        p.print(`    ! 镜像装不上（${t.index}），改走官方 PyPI 重试`);
        p.log(`${uv ? 'uv pip' : 'pip'} 镜像失败（${t.index}），改走官方 PyPI`);
        return installAtIndex(py, args, uv, PYPI);
    }
    async function pipInstall(py, args) {
        const venv = managed.find(v => exe(v) === py);
        if (!venv)
            throw new Error('只能向 DEPS 内的受管解释器安装包');
        assertVenv(venv);
        if (t.dry)
            throw new Error('dry-run 不执行 pip 安装');
        if (args[0] !== 'install')
            throw new Error('仅支持 pip install');
        if (!running(venv))
            throw new Error(`受管 Python 无法启动或不属于目标环境：${py}`);
        // An explicit Python remains authoritative when an installation is requested.
        if (t.explicitPython)
            p.plan();
        if (hasPip(py))
            return withMirrorFallback(py, args, '');
        const uv = t.explicitPython ? '' : p.uvPath();
        if (uv) {
            const r = await withMirrorFallback(py, args, uv);
            if (r.code === 0)
                return r;
            p.print('    ! uv pip 安装失败，尝试在同一受管解释器内引导 pip');
            if (!(await bootstrapPip(py)))
                return r;
            return withMirrorFallback(py, args, '');
        }
        if (!(await bootstrapPip(py)))
            return { code: -1, out: '', err: '受管解释器没有 pip 且引导失败' };
        return withMirrorFallback(py, args, '');
    }
    async function newVenv(venv, plan) {
        const py = exe(venv);
        assertVenv(venv);
        if (p.kind(venv) !== 'missing')
            throw new Error(`目标未腾空：${venv}`);
        if (plan.mode === 'uv') {
            const chosen = plan.exe || plan.version;
            p.print(`    建 venv：uv venv --python ${chosen} "${venv}"`);
            const r = await p.runLogged(plan.uv, ['venv', '--python', chosen, venv], { timeout: 0 });
            if (r.code === 0 && running(venv))
                return py;
            p.print(`    ! uv 建 venv 失败（退出码 ${r.code} 或解释器复检失败），回退系统 Python`);
            p.log('uv venv 失败，回退系统 Python');
            clearCandidate(venv);
        }
        const sys = plan.mode === 'python' ? plan.exe : p.systemPython();
        p.print(`    建 venv："${sys}" -m venv "${venv}"`);
        p.log(`python -m venv ${venv}（${sys}）`);
        let r = await p.runLogged(sys, ['-m', 'venv', venv], { timeout: 0 });
        if (r.code === 0 && running(venv) && hasPip(py))
            return py;
        clearCandidate(venv);
        p.print('    python -m venv 未通过复检，改用 --without-pip + get-pip 引导');
        r = await p.runLogged(sys, ['-m', 'venv', '--without-pip', venv], { timeout: 0 });
        if (r.code !== 0 || !running(venv))
            throw new Error('连 --without-pip 也建不起来。先装 venv 支持：Debian/Ubuntu: sudo apt install python3-venv');
        if (!(await bootstrapPip(py)))
            throw new Error('环境建好了但装不上 pip（排查后重跑本脚本即可重试）');
        return py;
    }
    async function ensureVenv(venv, mod, pkgs, opts = {}) {
        assertVenv(venv);
        const py = exe(venv), leaf = p.basename(venv), probe = opts.probeCode || `import ${mod}`, ready = opts.ready || (() => true);
        const recovering = checkJournal(venv);
        if (recovering && !t.dry)
            restoreInterrupted(venv);
        if (!recovering || !t.dry) {
            if (!t.force && working(venv, probe, ready)) {
                p.skip(venv);
                return { status: 'skipped', note: opts.skipNote || `${leaf} 已存在且 import ${mod} 通过` };
            }
        }
        p.step(`${leaf}：venv + ${pkgs.join(' ')}`);
        if (t.dry) {
            if (recovering)
                p.print('    [dry-run] 有未结束的安装事务，将先恢复原路径再复检');
            if (p.kind(venv) === 'directory')
                p.print(`    [dry-run] ${t.force ? '强制重装' : `${opts.unusableLabel || mod} 不可用`}；将保留旧件并在原路径重建`);
            const plan = p.plan();
            p.print(`    [dry-run] Python：${plan.desc}`);
            if (plan.mode === 'uv') {
                p.print(`    [dry-run] "${plan.uv}" venv --python ${plan.exe ? `"${plan.exe}"` : plan.version} "${venv}"`);
                p.print(`    [dry-run] "${plan.uv}" pip install --python "${py}" ${pkgs.join(' ')} --index-url ${t.index}（失败回退同一环境的 pip）`);
            }
            else {
                p.print(`    [dry-run] "${plan.exe}" -m venv "${venv}"`);
                p.print(`    [dry-run] "${py}" -m pip install ${pkgs.join(' ')} -i ${t.index}`);
            }
            return { status: 'ok', note: 'dry-run：未执行安装复检' };
        }
        const plan = p.plan(), dir = journal(venv);
        p.mkdir(dir); // exclusive: txn must not overwrite an unknown directory
        p.writeExclusive(marker(dir), expected(venv));
        let oldMoved = false, candidateStarted = false;
        try {
            if (p.kind(venv) === 'directory') {
                p.rename(venv, backup(dir));
                oldMoved = true;
            }
            candidateStarted = true;
            const real = await newVenv(venv, plan);
            const r = await pipInstall(real, ['install', ...pkgs]);
            if (r.code !== 0) {
                const tail = (r.err || r.out || r.outLog || '（无 pip 输出）').split(/\r?\n/).filter(Boolean).slice(-12).join('\n');
                p.error(`✗ pip install 失败（rc=${r.code}）：${p.clean(tail)}`);
                throw new Error(`安装 ${pkgs.join(' ')} 失败（rc=${r.code}，pip 输出见上）`);
            }
            if (!working(venv, probe, ready)) {
                p.error(`✗ ${pkgs.join(' ')} 装完了但 import ${mod} 仍然失败或配套文件缺失（pip 返回 0 不算装成）`);
                p.error(`    排查：确认 Python 版本满足包的 requires-python，并检查上面的导入/解释器错误及配套文件；失败候选不会作为可用环境交付。`);
                throw new Error(`${mod} 装了但 import 或配套文件复检失败（pip 返回 0 不算装成）`);
            }
            retireJournal(venv);
            p.print(`    ✓ ${real}`);
            return { status: 'ok', note: '已安装并通过 import 复检' };
        }
        catch (e) {
            try {
                if (candidateStarted)
                    clearCandidate(venv);
                if (oldMoved)
                    p.rename(backup(dir), venv);
                retireJournal(venv);
                if (oldMoved)
                    p.print(`    已恢复原 venv：${venv}`);
            }
            catch (restore) {
                throw new Error(`${detail(e)}；恢复失败，保留事务目录 ${dir}（${detail(restore)}）`);
            }
            throw e;
        }
    }
    return { pipInstall, ensureVenv };
}
