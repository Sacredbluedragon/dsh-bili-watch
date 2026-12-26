// C07 通用成功夹具的进程级接缝：只替换 lib/exec.mjs 里 yt-dlp 的子进程调用，
// 真实 CLI 入口、参数解析、分派、下载后处理与输出渲染全部走生产实现。
// 用法：node --import <本文件 file URL> tools/look.mjs ...
import { register } from 'node:module'

register('./c07-exec-loader.mjs', import.meta.url)
