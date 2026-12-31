import { readCred, adoptLegacyCred } from './cred.mjs';
export function createCliCredentialAccess(paths, output) {
    function loadCred(path) {
        if (!path)
            return null;
        const r = readCred(path);
        if (r.ok)
            return r.value;
        if (r.why === 'incomplete') {
            output.error(`⚠ 凭证文件缺少 ${r.missing.join('/')}：${path}（继续用匿名）`);
            return null;
        }
        output.error(`⚠ 读凭证失败（${path}）：${r.message ?? r.why}（继续用匿名）`);
        return null;
    }
    /** 显式 --cred 优先；其次插件自己那份凭证；都没有就匿名。 */
    function credFor(explicit) {
        if (explicit)
            return loadCred(explicit);
        // 2026-10-30 B 方案：只认 $DSH_HOME/bili-watch/credential.json，与 index.js resolveCredPath() 同一套。
        //   以前这里有一层「跟随同机另一个 B 站工具写的凭证」的 mtime 仲裁（外加一个单向复制），
        //   整套拿掉：那个目录只在特定机器上存在，用户侧是死分支，
        //   却把本机概念写进了公开源码。E6-01 当初判的「两处有意不同」也随之整段消失。
        // 2026-10-31：迁移判据搬进 lib/cred.mjs，这里只按结果说话，四种情形一一对应：
        const a = adoptLegacyCred({ shared: paths.shared, legacy: paths.legacy });
        // 降级提示的判据是「这次用的不是新位置那份凭证」（a.cred 非空），不是某一个分支（P0-1，2026-11-01）。
        //   提示绑在 a.moved 上时漏掉了同样会退回旧凭证的第二条路：新位置写不了（$DSH_HOME
        //   指向只读盘、或 $DSH_HOME/bili-watch 被同名文件占住）时 adoptLegacyCred 返回
        //   problem:'write-failed' + 旧那份 cred，原来的 `if (a.cred) return a.cred` 一句话都没有——
        //   用户以为自己用的是刚在本插件里扫的凭证，实际用的是发布包 deps/credential.json 里别人的。
        //   两条路各说一句：搬成了说「已复制」，没搬成要说「没搬成 / 为什么 / 这次仍在用旧那份」。
        //   都只写 stderr（不污染 stdout 的机器可读格式），且只在真的降级时写一次——新位置可写时一个字都不打。
        if (a.cred) {
            if (a.moved) {
                // E7-03（2026-10-30）：这条迁移原来是静默的，于是出现两种误判——
                //   ① 用户换了 DSH_HOME（换机 / 换盘 / 隔离测试）后仍能登录，以为是新位置的凭证；
                //   ② 做「隔离环境」验证的人（包括对着这份代码做审查的）以为 DSH_HOME 空就等于未登录，
                //      实际上读到的是包内 deps/credential.json 里那份真凭证，测出来的全部是真实身份。
                output.stderr(`[cred] 没有新位置的凭证，改从旧位置 ${paths.legacy} 读，已复制到 ${paths.shared}\n`);
            }
            else {
                // write-failed：凭证本身是好的，照旧能用，只是这次没搬成。原来这一支静默，是 P0-1 的现场。
                output.stderr(`[cred] 新位置 ${paths.shared} 写不了（${a.message ?? a.problem ?? 'write-failed'}），这次仍用旧位置 ${paths.legacy} 这份，没有复制过去\n`);
            }
            return a.cred;
        }
        if (a.problem === 'incomplete') {
            output.error(`⚠ 凭证文件缺少 ${a.missing.join('/')}：${a.path}（继续用匿名）`);
            return null;
        }
        if (a.problem === 'bad-json' || a.problem === 'unreadable') {
            output.error(`⚠ 读凭证失败（${a.path}）：${a.message ?? a.problem}（继续用匿名）`);
            return null;
        }
        // shared 已存在 → 照旧读它（内容残缺时由 loadCred 打印告警）；两份都没有 → 匿名，且不打印
        //   （原来就是静默的：没登录不是错误，login 命令会告诉用户该扫码）。
        return a.sharedExists ? loadCred(paths.shared) : null;
    }
    return credFor;
}
