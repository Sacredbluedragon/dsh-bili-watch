# dsh-bili-watch

[![Listed on dsh-plugin.org](https://dsh-plugin.org/badges/listed.svg)](https://dsh-plugin.org/plugins/sacredbluedragon/dsh-bili-watch)
[![version](https://img.shields.io/npm/v/dsh-bili-watch?label=version)](https://www.npmjs.com/package/dsh-bili-watch)
[![downloads](https://img.shields.io/npm/dt/dsh-bili-watch?label=downloads)](https://www.npmjs.com/package/dsh-bili-watch)
[![downloads per week](https://img.shields.io/npm/dw/dsh-bili-watch?label=weekly)](https://www.npmjs.com/package/dsh-bili-watch)
[![node](https://img.shields.io/node/v/dsh-bili-watch?label=node)](https://www.npmjs.com/package/dsh-bili-watch)
[![license](https://img.shields.io/badge/license-MIT-lightgrey.svg)](./LICENSE)
[![dsh.so risk](https://cdn.dsh.so/badge/dsh-bili-watch.svg)](https://www.dsh.so/artifact/dsh-bili-watch/)

DSH 插件 / CLI 工具：把 B 站视频解析成模型可消费的结构化内容（元数据、评论、弹幕、AI 字幕、本地 ASR 转写、抽帧 OCR）。

## 为什么用它

- **本地处理**：ASR 转写与 OCR 抽帧均在本机完成，不依赖云端服务，也不产生调用费用
- **防字幕诱饵**：语速不在可调区间（默认 2–8.5 字/秒）或字幕自称「实验/钓鱼」即判可疑；关键词命中率低只在语速也异常时作补充；B 站 `text` 字幕可疑且 OCR 环境就绪时，加 `--verify` 抽 5 帧 OCR 比对画面（沿用 `peek` 帧缓存，不重下已有帧；不加只提示一句）
- **缓存复用**：缓存目录与文件锁保证同一视频再次读取时直接返回已有结果
- **为 AI 设计**：manifest 落盘 + 摘要输出，agent 直接消费不用再解析

## 一条链接进来之后

![一条链接进来之后](docs/workflow.png)

输入链接后，按成本从低到高依次尝试：官方字幕、本地转写、画面文字识别。官方字幕可直接返回；没有字幕时才进行本地转写；音轨也不可用时才逐帧识别画面文字。哪一级没成都会记在输出的「来源」行，不会把截图的字当成台词。

想改代码、想知道模块怎么分层，见文末[「模块架构」](#模块架构)。

## 特性

- 支持 `b23.tv` 短链、BV 号、av 号及通用 URL（经 yt-dlp）
- 降级链：AI 字幕 → 本地 ASR → 抽帧 OCR → 读图，四级全 miss 时退出码为 1
- 匿名可用：元数据、评论、弹幕、搜索、热榜无需登录
- 可选依赖：ffmpeg（抽帧）、Python venv（ASR/OCR）、faster-whisper（转写模型）
- Web 面板：依赖管理、扫码登录、缓存清理、18 项运行时参数可调（配置文件项 `sheetTokenBudget` 不在面板显示）

## 安装

### DSH 插件

> **已经装过？先看旧资料在哪，再点市场“更新”或重新 add。** 已经在包外使用依赖与设置、重开原 profile 仍能读回旧设置/样本，且没有把自存资料留在插件安装目录内的用户，不需要额外搬家。旧版本仍把配置、模型、已读或自建文件放在安装目录，或看不准哪份在用时，请先停在旧版，见下方[升级/卸载前核对](#before-replace)。在 Windows DSH 0.4.0-rc.2 的市场热更新流程中，宿主先移除旧包，再安装新版；新版启动时已来不及保护被删的旧资料。CLI 的 add 路径并不完全相同，也应先核对，勿把重装同版本当成数据恢复。

```bash
dsh plugin --profile web add dsh-bili-watch
```

重启 DSH 后生效。插件声明支持的 DSH 版本范围为 `>=0.2.0-rc.2 <0.3.0-0`、`>=0.3.0-rc.1 <0.4.0-0` 或 `>=0.4.0-rc.1 <0.5.0-0`。上面的命令以 `web` 为例，请选择你实际使用的 profile。安装后可按下文检查 `dsh.profile.bundles`。

> **安装完成后重启即可使用。** 本插件的 bundle patch 不含 `disabled`；加入 profile 的 `dsh.profile.bundles` 后重启 DSH 即生效
>
> 0.3.1 及更早的版本不是这样：包在装的那一刻就被写进 `dsh.profile.bundles`（`reconcile()` 干的），所以插件页显示「已启用」，但实际不加载——因为层里那行 `disabled: true` 是插件页开关碰不到的位置。表现为插件页显示已启用，但命令不可用，切换开关也无法解决。那个 `disabled` 是 0.2.17 应急修 bug 时误加的，带了 7 个版本，0.3.2 已去掉。

> **从旧版本升级的注意**：`reconcile()` 只在「新增依赖」时跑，所以以前手动从 `dsh.profile.bundles` 删过包名的人，`pnpm update` 到 0.3.2 之后包名不会自动补回来，需要重跑一次 `dsh plugin --profile web add dsh-bili-watch`。

验证：`dsh --profile web --dump-config` 输出中可检索到 `dsh-bili-watch`。

亦可直接放入 `profiles/<name>/node_modules/dsh-bili-watch`。

插件依赖 `@deepseek-ai/dsh-tools`（peer, optional）。缺失时 `bili_watch` 工具不注册，`/bili` 命令与面板仍可用。

### CLI 全局安装

```bash
npm i -g dsh-bili-watch
bili-watch view BV1EPnG6DEJC
```

或 clone 后直接运行：

```bash
node tools/look.mjs view BV1EPnG6DEJC
```

## 用法

### 命令一览

斜杠 `/bili view --p 2 【海岸 星图】 https://www.bilibili.com/video/BV1xx411c7mD` 可直接粘贴标题在前的分享文案。标题里含独立的 `--选项` 或边界不清时请只贴链接，选项另放在链接前后。comments 的第二位置仍是评论条数。

| 命令 | 说明 |
|---|---|
| `view <target>` | 元数据 + 简介 + 热评（热评仅 B 站分支）。不下载、不依赖 ffmpeg，匿名可用；通用 URL 需 yt-dlp，走通用源元数据（无 B 站热评） |
| `peek <target>` | 元数据 + 热评 + 5 帧画面。先取 B 站官方截帧接口，不下视频；取不到才回落下载 360p 抽帧（约 1 MB/min）；OCR 环境就绪时顺带识别。仅 B 站 |
| `sub <BV或链接> [--format text\|srt\|json\|md\|txt] [--out <path>]` | 字幕。默认 text 读正文；srt/json/md/txt 可配 `--out` 导出。需要登录态的字幕轨可显式给 `--cred` |
| `comments <bv> [N] [--format json [--out <path>]]` | 评论区，默认按热度排序 |
| `asr <target>` | 本地 ASR 转写，附「可信 / 疑似幻觉」判定 |
| `frames <target> [--step <sec>] [--ocr]` | 抽帧；`--ocr` 附带画面文字识别 |
| `ocr <bv> [--step <sec>]` | 抽帧并 OCR |
| `text <target> [--format json\|md]` | 四级降级链：字幕 → 转写 → 抽帧 OCR → 读图。全 miss 退出码 1 |
| `sheet <bv> [--grid 列x行] [--cues] [--dry-run --dur <秒>]` | 均匀抽帧拼图；不传规格时采用 CLI 帮助中显示的默认网格，少帧时只索引实际选到的帧；`--cues` 每格下方附该时段台词。`--dry-run` 只出计划（时长、格子数、时间点、预计 token），不抽帧、不下载、不写图片或索引；CLI 仍会初始化缓存并记日志，短链/AV 输入可能先联网解析。离线用 `--dur <秒>` 提供时长才展开绝对时间点，不传则时长未知、不取元数据。预演带 `--at` 时分别列出指定抽帧目标与全部取到时的计划入格时刻；未知时长的区间或过密的范围不展开，不假报均匀采样 |
| `substrip <bv> [--step <sec>]` | 底部字幕竖拼 |
| `danmaku <bv> [--format json [--out <path>]]` | 弹幕热区（按时间桶统计峰值） |
| `local <path> [--ocr] [--frames] [--fresh]` | 本地视频/音频：先尝试转写；`--frames` 只是额外抽帧（不是「只抽帧」开关），`--ocr` 触发抽帧并 OCR；没有只抽帧的命令或工具入口。CLI 用法：`bili-watch local "我的视频.mp4" --frames`（含空格路径加引号；`--frames` 额外抽帧，再加 `--ocr` 才识别画面文字）；斜杠 `/bili local <路径>` 支持通用参数（含 `--ocr` / `--fresh`），但不支持 `--frames`，路径可含空格，例如 `/bili local 月面 录音.wav` 或 `/bili local "月面  录音.wav" --fresh`；路径内空格、反斜杠原样保留。选项放完整路径前或后；不支持 shell 转义。工具层没有 `--frames` 开关，可在 `bv` 放本地路径并用 `ocr=true` 触发抽帧 OCR。若同一路径替换了文件且字节数和修改时间都没变，可能复用旧转写或抽帧；`--fresh` 强制重做，例如 `bili-watch local "我的视频.mp4" --fresh` |
| `search <关键词> [--days N] [--limit 10] [--order pubdate\|click]` | 视频搜索。`--days` 不传或传 0 表示不限时间；正数只留最近 N 天发布的（最多抓 3 页，保留首个合格的 BV）。只排实际取回的结果：pubdate 按发布时间降序，click 或不传按播放量降序，同秒保留返回次序，再按 `--limit` 截断。不限时间只取一页，不去重；显式 pubdate 会把缺少可靠日期的条目放在最后，以 ? 显示日期 |
| `hot [--limit 10]` | 综合热门榜 |
| `doctor [--format json]` | 仅 CLI 的七项环境检查：ffmpeg / ffprobe / ASR / B 站凭证 / 缓存 / deps / 模型。每项给一条可复制的修复命令；不联网、不改文件、不写缓存 |
| `login [--check] [--poll] [--key <key>]` | 扫码登录。`--check` 校验凭证有效性；`--key` 需配合 `--poll` |
| `clean` | 清理缓存目录。`--dry-run` 只列出待删除的条目、文件数与字节数，一个文件都不删。`--all` 整根清空当前专用缓存目录，**包括你放进去的文件**，保留目录本身、根标记和受保护的日志。删除方式取 `cache-config.json` 的 `deleteMode`（默认 `permanent` 直删），可用 `--permanent` 或 `--recycle` 覆盖本次，`--smart` 是移入回收站的兼容别名。遇到活动锁时拒绝清理并返回非零。`clean` 不接受 `--keep-source`：加上会拒绝执行并返回非零，不会静默忽略后照删。`--scope` 可点选通用 URL 单元、BV 单元、分 P 或帧批次，与 `--all` 互斥。不带 `--scope` 的 `clean` 不清 `_tasks` 下的单元。 |

一次清理只选一种删除方式。旧 CLI 同时收到两个不同档位时优先永久删除；现在会报冲突并返回非零，不删除任何文件。可先运行 `node tools/look.mjs clean --dry-run --recycle`。禁用的开关不参与冲突，`--smart --recycle` 属于同一档。

接面板 API 的客户端：在允许一次覆盖的路由，原来无效的非空值可能导致按配置继续删除；现在返回 HTTP 400，不清理，也不保存同请求的规则。普通与旧缓存用 `mode`，按范围点选用 `deleteMode`；例如 `POST /api/bili-watch/cache/gen/preview` 的 JSON 为 `{"deleteMode":"recycle"}`。省略、null 或空字符串仍沿用配置。全清确认的方式和凭据仍须匹配预览，不能借此改档。

面板打开「按 BV / 分 P / 帧批次清理」后，可以选择两种范围。

- **清空此视频全部缓存**。核对标题、BV、实际目录和容量后确认。所选目录里的源视频、帧、字幕、拼图、转写、工具回答、元数据和自行放入的文件都会清除。勾选「保留共享源视频」可省去下次抽帧时重新下载的时间。导出到缓存外的文件留在原处。
- **按勾选范围清理**。和 `clean --scope` 一样，默认清理有归属依据的产物。自放文件可逐项勾选。只清一批帧时默认保留共享源，选全依赖批次后可另行勾选共享源。父子范围重叠的文件只计一次。
- **搜索、热门与本地缓存**。面板里可单独清理搜索结果、热门结果、旧工具回答、本地转写和本地帧批次。本地原片保留。通用 URL 的转写、工具回答和帧批次在「按单元/批次清理」里选择。

- `--scope BV号` 清理该视频单元的已证产物。`--scope BV号/frames/p2` 清理第 2 P，保留其他 P 与共享 `source.mp4`。`--scope BV号/frames/p2/2s` 只清理指定帧批次。同一 BV 有多个物理目录时，用 `--scope "./实际目录名/frames/p2"` 明确选定。
- BV 范围可重复使用 `--scope-extra "缓存根相对文件路径"` 逐项纳入。下一次运行会重新预览并核对；可以在 `--dry-run` 时一并给出要额外纳入的路径。
- 保留清单按原因分四组，**只有第四组能拿去做 `--scope-extra`**：

  | 组 | 是什么 | 能不能 `--scope-extra` | 到底怎么清 |
  |---|---|---|---|
  | 共享源视频 | `frames/pN/source.mp4`，留着省下次重下 | 不能 | **`clean --scope` 任何层级都删不掉它**（CLI 没有点选源的通道）。三条路：面板「清空此视频全部缓存」并取消勾选「保留共享源视频」；面板按勾选范围清理时，把依赖它的帧批次一起选上，再单独勾「共享源」那一行；或不带 `--scope` 的普通 `clean`（连整个单元一起清） |
  | 分 P 身份凭据 | `frames/pN/meta.json`，认这份源是谁下的 | 不能 | `clean --scope` 不动它；普通 `clean` 会连它一起清；面板整视频保留源时连它一起留 |
  | 单元账本 | `BVxxx/meta.json`，记录下过哪些产物 | 不能 | `clean --scope` 不动它；普通 `clean` 与面板整视频会连它一起清 |
  | 自行放入或未证文件 | 你自己放进去的 | 能。就是这一组的路径 | `--scope-extra` 点名，或面板逐项勾选 |

  把前两组的路径填进 `--scope-extra` 会被拒绝并提示「额外文件不在本次所选范围的可选清单」，这是设计，不是故障。
  「先清掉依赖它的帧批次再按 `--scope` 清源」是**错的**：实测清完批次、清完分 P、清完单元，源仍在原地。共享源只有三条处置路径：面板整视频（不勾保留）、面板按勾选范围清理（依赖批次 + 单独勾源）、普通 `clean`。前两条走面板，`--scope` 永远不删源。
- `--scope gen-xxx` 清理指定通用 URL 单元内的已证产物，`--scope gen-xxx/frames/2s` 只清理该帧批次，保留转写、下载源和其他批次。额外纳入使用面板逐项勾选。
| `help` | 打印完整用法（所有命令、全部参数） |

`<target>` 接受 BV 号、`b23.tv` 短链、av 号或 URL。

### 把抽帧结果另存到项目目录

抽帧的产物默认在缓存里，`clean` 会清掉。要把这次看过的某几张长期留在项目里，用独立的 `bili-save-frames` 命令（全局安装后直接可敲；不装全局则用 `node tools/save-frames.mjs`）：

```sh
# 1) 抽帧，把结构化结果存到文件（JSON 里记了这次列出的每张图及其内容指纹）
bili-watch frames <BV> --p 2 --step 2 --format json > frames-result.json

# 2) 挑第 1、3 张保存到缓存外的项目目录（序号 0 起，或写文件名）
bili-save-frames --result frames-result.json --pick 0,2 --to ./素材
```

只复制、不重新下载也不重新抽帧；同名文件另起名字（`a-2.jpg`）保留原件。目标落在缓存目录里会被拒绝并提示另选。若结果里有内容指纹，保存时会逐项核对：看过之后原位被替换的图会提示重新选择，不会把后来内容冒充你看过的那张；旧结果没有指纹时会照存，但明确提示无法确认是否还是原来那张。`--pick` 用逗号分隔，**纯数字写法一律按 0 起序号处理**（如 `0,2`）；其它写法按本次结果 `files` 里的文件名（basename，含扩展名）匹配，文件名全由数字组成（无扩展名等）时无法按名字选中，请改用其序号（不接受带目录的路径写法）。`--pick` 只能选本次结果里的项，缺省、空列表或越界/不在本次结果会提示用法。

### 通用参数

下表列的是命令行选项。拼图的 `--cues`、`--dry-run`、`--dur` 只在命令行 `bili-watch sheet` 可用；斜杠 `/bili sheet` 和模型工具 `bili_watch` 不接受这三个选项。

| 参数 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `--format` | enum | — | 输出格式，大小写不敏感（`--format JSON` 等同 `json`）。不传时通常为 `text`。各命令成功格式、固定文本路由与失败回执能力见下方「输出参数规则」派生块；固定文本路由不消费它决定成功输出：显式传失败回执格式时只提示「成功输出仍为文本，仅统一失败出口返回相应回执」，其它值按忽略告警。失败回执只在显式给出且走统一失败出口时产生，并非每个非零退出都有回执。 |
| `--out <path>` | string | — | 落盘路径，相对当前工作目录（cwd）。各命令是否支持、产物类型与配对要求见下方「输出参数规则」派生块。不支持的命令只告警忽略、永不写文件（仍做系统目录 / 磁盘根 / 缓存根等既有安全检查）。单文件 `--out` 会提前拒绝已存在目录和尾分隔符（rc=2）；图片类命令的后缀白名单、`frames` 仅 B 站且只接受目录（已存在普通文件会在下载前拒绝）、通用 URL 的 `frames --out` 直接拒绝等规则由派生块列出。已有显式文件可能被成功产物或允许的失败回执覆盖；失败回执写文件时先在目标同目录完整写好临时文件再原子替换，写失败保留旧文件并把回执回退到 stdout、保持原退出码（此承诺只适用于失败回执，成功产物不承诺原子替换）。不传时读 `deps-config.json` 的 `defaultOut`（或环境变量 `BILI_WATCH_OUT`），未配则沿用缓存目录。 |
| `--ffmpeg <path>` | string | — | ffmpeg 可执行文件路径 |
| `--cred <path>` | string | — | 凭证 JSON 路径，格式 `{sessdata, bili_jct, buvid3, buvid4}`。只有 `sub` / `sheet` / `text` 使用；`view` 保留兼容解析但不消费，不会因此使用登录态；其它命令不接受（斜杠/工具拒绝，CLI 仅告警忽略） |
| `--asr-max <ms>` | number | 1800000 | 转写时长闸门（毫秒），仅 B 站 `text` / `asr` 的本地转写生效；通用 URL `text` / `asr` 与 `local` 不应用。视频长于此值时仅输出画面描述 |
| `--head <n>` | number | 0（按自动规则） | 只给前 n 字/句。CLI 仅 B 站 `text` / `sub` / `asr` 的普通文本输出生效：默认按 CLI 文本层规则，正文超过 `textLimit`（默认 6000 字）时给开头 `textBrief`（默认 2000 字）摘要 + 落盘路径；传 `--head n` 则给前 n 字并给全文路径；`--format json/srt/md/txt` 等数据输出不截断、不应用 `--head`；通用 URL 的 `text` / `asr` 分支当前也不应用（可能给截断后的文本，且没有全文路径）。宿主回复层（斜杠与工具）对所有可调用命令按 `opts.head` / `args.head` 截断回给模型的文本；仅 CLI 自己接受该命令 `--head` 时才转发给 CLI，其余命令只由宿主截断（`comments` 同此，CLI comments 不认 `--head`，已按整体预算裁剪，`--full` 才放宽到 20000 并展开楼中楼） |
| `--full` | flag | — | 取全文。CLI 仅 B 站 `text` / `sub` / `asr` 的普通文本输出生效；数据类 `--format` 输出本身不截断，通用 URL 的 `text` / `asr` 分支当前不应用。宿主回复层（斜杠与工具）对所有可调用命令放宽回传上限（20000 字），同样只把 `--full` 转发给 CLI 自己接受的命令。`comments` 的 `--full` 展开每根楼中楼并把整体预算放宽到 20000（工具层同时放宽回传上限）。工具层 `--full` 把总上限提高到 20000 字；超长 JSON 改为整体落盘并返回路径，不返回半截 JSON |
| `--verify` | flag | — | 仅 `text` 的 B 站字幕分支：字幕可疑且 OCR 环境就绪时，额外抽 5 帧 OCR 比对画面文字（5 帧沿用 `peek` 的帧缓存，先试 B 站 videoshot 官方截帧，失败回落下载抽帧；每次重新 OCR）；正常字幕不触碰画面，不加只提示一句。判据：语速不在可调阈值（默认 2–8.5 字/秒）；关键词低命中只在语速异常时作补充；字幕自称「实验/钓鱼」 |
| `--fresh` | flag | — | 跳过已有缓存强制重做。B 站 `frames` / `sheet` / `substrip` 重下源视频并重抽帧；`peek` 跳过已有 5 帧缓存，先重试 B 站 videoshot 官方截帧（成功时不下视频），失败才回落重下视频并抽帧；`local` 跳过本地转写与抽帧缓存重做。通用 URL 的 `frames` 分支当前不读取此参数（可能复用已有抽帧）；`text` / `sub` / `asr` 等不接受 `--fresh` |
| `--dry-run` | flag | — | 仅 `sheet` / `clean`：`sheet --dry-run` 只出计划，不抽帧、不下载、不写图片或索引（CLI 仍会初始化缓存、记日志，短链 / AV 输入可能先联网解析）；`clean --dry-run` 只列出待删除条目，一个文件都不删 |
| `--dur <秒>` | number | — | 仅 `sheet --dry-run`：提供离线计划所需视频时长，用于列出绝对时间点；不传则计划标明时长未知（不取元数据；短链 / AV 输入仍可能先联网解析） |
| `--mark-seen` | flag | — | 标记为已读 |
| `--p <n>` | number | 1 | 显式值（含 1）优先于所选 B 站视频页链接的有效 p；都没有取 P1。不支持分 P 的命令忽略 |
| `--step <sec>` | number | 0（自动） | 抽帧步长（秒）；分派前全局读取，未使用该参数的命令忽略 |
| `--scene` | flag | — | 仅 `frames`：按画面变化点抽帧（吸附到变化最多的时刻），比等间隔更准也更省 |
| `--fast` | flag | — | 仅 `text`：跳过本地转写，字幕拿不到就直接抽帧 OCR |
| `--no-time` | flag | — | text/sub 默认输出带 `[mm:ss]` 逐句时间码，加这个退回纯文本（不带时间戳） |
| `--quiet` | flag | — | 把过程说明（进度、`[track]` 行）改走 stderr，stdout 只留正文，方便管道和 jq。面板与工具层调用时自动启用，手动执行通常无需使用 |
| `--force-unknown` | flag | — | 仅 `clean`：缓存目录中有条目无法读取时默认拒绝清理并报错，确认要清才加它。对「真有抽帧/转写任务在跑」的活锁无效，那种一律拒绝 |
| `--at <时刻>` | string | — | `frames` / `sheet` 精看指定时刻，支持三种写法：`750`（秒）、`12:30`（分:秒）、`12:30-13:10`（区间，也支持 `750-760` 秒区间）。**小数秒按四舍五入取整到秒**，不是截断：`750.4` 抽第 750 秒，`750.5` 抽第 751 秒。多个时刻取整后撞在一起只抽一次（排序后去重）。区间先按未取整的起点、以 `--step` 递增（缺省 5 秒），每个点再各自取整；区间需要已知时长。取整后落在片尾或更晚（如时长 1800 秒时写 `1799.6`）按越界处理：部分越界只取范围内的时刻并提示，全部越界报错。`--at` 的点数同样受 `maxFrames` 上限约束（默认 500，面板可调 100–1000），超过时中止；区间可改大 `--step`，多个单独时刻请减少时刻 |
| `--cues` | flag | — | 仅 `sheet`：每格索引行下方附该时段的字幕台词（每格最多 2 行、每行 48 字符，超出以 `…` 截断）。折行按字符数算，不是显示宽度，中文一行看着会比英文宽。台词按「本格时间点 → 下一格时间点」切分，与索引行的 `[start, start+step)` 不是同一口径。视频没有字幕轨时整段不加，不会留空行 |

完整参数列表见 `bili-watch help`。

### 入口契约（CLI / 斜杠 / bili_watch 工具）

三个入口共用 `lib/params.mjs` 的参数表与值域校验（工具 schema 字段分类在 `lib/tool-args.mjs`）；拒绝方式按入口分层：

- **CLI**：未知参数、以及本命令不接受的已知参数仍只告警并忽略，退出码不因此改变。缺值（如 `--head` 尾随或 `--head --full`）与非法值（空串、非数字、非整数、数值越界）在分派前拒绝，错误走 stderr；`--format` / `--out` / `--order` 允许显式空值（按未提供或默认处理）。`--step 0`、`--days 0` 是合法显式值，会被保留而不是当成未传。
- **多词搜索**：`/bili search Rust 异步编程 教程` 会把三个词作为一个关键词；可在词前、中、后写合法选项，如 `/bili search Rust --limit 3 异步编程 教程`。整组多词可包一对英文双引号（`/bili search "arch needle"` 等同于不加引号）；单词原有字面引号、内部或未配对引号保留，不按 shell 展开。命令行请把多词作为一个参数传入，工具则传一个完整的 `keyword` 字符串。
- **斜杠 `/bili`**：未知参数、缺值、非法值，以及本命令不接受的已知参数，都在拉起子进程前直接拒绝（`kind: error`），不再告警后照常执行。`view --cred` 保留兼容（解析但不消费）；`--head` / `--full` 是宿主回复层参数：对所有可调用命令（含 `login`、`comments`、`search`、`hot`、`view`、`frames` 等）都接受，仅当 CLI 自己接受该命令的 flag 时才转发，其余由 `trimForModel` 消费；`/bili clean` 仍只支持无参数的全局普通清理。
- **斜杠输出路径**：含空格的相对目标用一对英文双引号完整包住，例如 /bili sub BVxxxxxxxxxx --format json --out "目录/文件 名.json"，也接受 --out="目录/文件 名.json"。不做 shell 展开或转义。裸路径后有无法判定归属的词时直接拒绝，不创建截短文件；若 local 输入路径与前置裸 --out 的边界有歧义，请把任一路径完整加引号或把输出选项放在完整输入路径之后；comments 数量若紧随裸输出路径也有歧义，请将数量放在 --out 前或为完整输出目标加引号。普通多词分享文案与前置裸输出路径无法明确分界时请给输出值加双引号。指定输出时只给一个明确的视频目标，若裸 BV 与另一独立链接并存，直接提示重排而不默取其中之一。其他位置参数、搜索词与重复选项优先级沿用原约定（只对最终生效的裸输出值判别路径歧义）。
- **`bili_watch` 工具**：未知键、字段类型错误、数值域错误、命令不接受字段、缺失或互斥的目标（`keyword` / `bv`）、以及工具不支持的命令（`clean` / `login` / `help` / `doctor` 等）都直接返回 `ok: false`，不拉起子进程。命令白名单与字段清单见工具 schema 与 `lib/tool-args.mjs`；`days=0`、`step=0` 等显式零值同样原样下发。宿主回复层 `head` / `full` 对所有工具命令可用（`hot` 也走 `trimForModel`）；仅 CLI 接受的命令才转发给 CLI，其余命令只在宿主截断。

当前保留并登记在 `lib/params.mjs` `GAPS` 的三条差异（撤销条件写在各条 `removeWhen`，`tools/verify-params.mjs` 契约-10 两端咬）：

- `--asr-max`：消费点在 `tuning()` 内而非分派链；仅 B 站 `text` / `asr` 的本地转写闸门生效，通用 URL 与 `local` 不应用。其它命令仍接受该参数但不生效（CLI 告警忽略）。
- `--keep-source`：消费点在分派链之前的 `runGeneric()`，靠 `RUNTIME_GLOBAL_PARAMS` 豁免；不在命令 `accepts` 里，工具 schema 与斜杠入口也不暴露。
- `--step` / `--p`：在分派链之前作为全局常量统一读取，因此未用到的命令也“接受”它们但不生效；`--cred` 已从全局迁出（只有 `sub` / `sheet` / `text` 消费，`view` 仅兼容解析）。

### 输出参数规则（成功格式 / out / 失败去向）

BV ocr 显式 --format json 且 --out 以 .json 结尾（大小写不敏感）时，有正文才将同一份成功 JSON 写入目标；零字保留旧文件。.txt 仍写正文并另存同名 JSON 副本。

下表来自 `lib/output-contract.mjs`，列出各命令在不同输入来源下的成功格式、默认值、`--out` 形态及失败时是否返回回执或写文件。`--format` 大小写不敏感，`--format=JSON` 与 `--format JSON` 等效。

补充口径：

- **失败回执不是每个非零退出的保证**。统一失败出口覆盖源解析错误、缺目标提示、单文件/目录形态拒绝、黑名单/导出边界、`comments` 条数错、`local` 文件不存在、入口异常等；命令自己设置退出码或提前返回的失败（例如缺 yt-dlp / 缺依赖 / 转写环境不可用）不保证产生回执。
- **固定文本路由**：显式传失败回执格式时提示「成功输出仍为文本，仅统一失败出口返回相应回执」，成功输出不因格式改变；其它值按忽略告警。真正忽略的 `--out` 也准确告警，不写任何文件。
- **退出码**：原有 `sub` / `comments` / `danmaku` / `text` / `local` 家族的非法格式、缺配对保持 rc=1（错误统一走 stderr）；`doctor` / B 站 `frames` / `sheet` / `substrip` / `ocr` 的非法成功格式改为执行前 rc=2；通用 `text` / `asr` 的纯文本带 `--out`、通用 `asr` 非法格式、单文件目录/尾分隔符形态、`frames` 已存在普通文件等新增拒绝为 rc=2；`substrip --dry-run` 仍为 rc=2 纯文本；黑名单与导出边界保持 rc=1。缺参、`--help` 优先级沿用原有规则；具体值域与档位见下方派生块与 HELP。
- **写入安全**：未校验、已拒绝、形态错误、不支持 `--out` 的路由永不创建或覆盖文件。允许写文件的失败回执先写目标同目录临时文件，完整写好后再原子替换；写失败保留旧文件、清理临时件、脱敏提示并回退到 stdout，保持调用方退出码。成功产物直接写入，不承诺原子替换；成功产物写入前会清掉失败回执目标，写成功产物失败后不会向同一目标补写错误回执。
- **局部成功与空轨**：local 只有全失败（rc1）时不可写指定数据文件，JSON 诊断回到 stdout，既有目标保留；有帧而无 ASR/OCR 仍按原成功语义导出。sub 合法空轨仍 rc0、不写指定文件，明确提示未写且原件未动。danmaku 的链接内分集可用显式 `--p 2` 覆盖；JSON 保留原采样顺序，热区统计只用可定位的条目。有效空弹幕是成功的 0 条；错误页返回失败（rc1），仅在新目标写入失败诊断并提示“失败诊断已写入”。已有目标保留，诊断回到 stdout，不发成功确认，不能把文件存在当成功弹幕。
- **通用 URL 路由**：`view` 成功时固定输出文本。`text` / `asr` 的成功数据可写到 stdout 或 `--out`（支持格式见下表）；`asr` 失败不写文件。`frames` 不接受 `--out`，成功时输出文本。

<!-- OUTPUT-RULES:BEGIN（由 lib/output-contract.mjs 派生；更新输出规则时同步此表） -->
- `login`（B 站）：成功 固定文本；out 忽略；失败回执 ；失败写权 否
- `help`（B 站）：成功 固定文本；out 忽略；失败回执 ；失败写权 否
- `search`（B 站）：成功 固定文本；out 忽略；失败回执 json|md；失败写权 否
- `hot`（B 站）：成功 固定文本；out 忽略；失败回执 json|md；失败写权 否
- `peek`（B 站）：成功 固定文本；out 忽略；失败回执 json|md；失败写权 否
- `view`（B 站）：成功 固定文本；out 忽略；失败回执 json|md；失败写权 否
- `view`（通用 URL）：成功 固定文本；out 忽略；失败回执 json|md；失败写权 否
- `sub`（B 站）：成功 text|srt|json|md|txt（默认 text）；out 数据文件（需配 srt|json|md|txt）；失败回执 json|md；失败写权 是（json|md）
- `comments`（B 站）：成功 text|json（默认 text）；out 数据文件（需配 json）；失败回执 json|md；失败写权 是（json）
- `danmaku`（B 站）：成功 text|json（默认 text）；out 数据文件（需配 json）；失败回执 json|md；失败写权 是（json）
- `asr`（B 站）：成功 固定文本；out 忽略；失败回执 json|md；失败写权 否
- `asr`（通用 URL）：成功 text|json|md（默认 text）；out 数据文件（需配 json|md）；失败回执 json|md；失败写权 否
- `frames`（B 站）：成功 text|json（默认 text）；out 目录；失败回执 json|md；失败写权 否
- `frames`（通用 URL）：成功 固定文本；out 拒绝；失败回执 json|md；失败写权 否
- `sheet`（B 站）：成功 text|json（默认 text）；out 图片文件（后缀 .jpg/.jpeg/.png/.webp/.bmp）；失败回执 json|md；失败写权 否
- `substrip`（B 站）：成功 text|json（默认 text）；out 图片文件（后缀 .jpg/.jpeg/.png/.webp/.bmp）；失败回执 json|md；失败写权 否
- `ocr`（B 站）：成功 text|json（默认 text）；out 数据文件（任意成功格式）；失败回执 json|md；失败写权 是（json）
- `text`（B 站）：成功 text|json|md（默认 text）；out 数据文件（需配 json|md）；失败回执 json|md；失败写权 是（json|md）
- `text`（通用 URL）：成功 text|json|md（默认 text）；out 数据文件（需配 json|md）；失败回执 json|md；失败写权 否
- `local`（本地）：成功 text|json（默认 text）；out 数据文件（需配 json）；失败回执 json|md；失败写权 否
- `clean`（B 站）：成功 固定文本；out 忽略；失败回执 ；失败写权 否
- `doctor`（B 站）：成功 text|json（默认 text）；out 忽略；失败回执 json|md；失败写权 否
<!-- OUTPUT-RULES:END -->

### 画面索引

`frames --at`、`sheet`、`peek` 三处输出都会带索引，格式固定：

```
r1c1 00:00-00:05 @00:02    r1c2 00:05-00:10 @00:07
```

- `r1c1` = 第 1 行第 1 列（`sheet` 按行从左到右编号；`frames --at` 只有一格）
- `00:00-00:05` = 这一格覆盖视频的哪一段
- `@00:02` = 这一格实际取的是第 2 秒那一帧

### 长文本保护

**两层预算分开看**：CLI 的文本层与宿主回复层各有上限，`--head` / `--full` 在两层的作用不同，数据格式输出本身通常不截断。

**CLI 文本层**：默认正文上限 `textLimit` 为 6000 字，按输入与输出格式分三类：
- 普通文本输出（`--format text` 或缺省）的 B 站 `text` / `sub` / `asr`：正文超过上限时给开头 `textBrief`（默认 2000 字）摘要 + 全文落盘路径；`--head n` 优先给前 n 字并给全文路径；`--full` 直接打全文。
- 数据输出（`--format json` / `srt` / `md` / `txt` 等）：本身不截断，`--head` / `--full` 不应用；通用 URL 的 `text` / `asr` 分支当前同样不应用 `--head` / `--full`。
- `comments --head` 仅宿主回复层（斜杠与工具）生效，CLI comments 不生效（不认 `--head`，按评论总预算裁剪每条，默认 6000 字；`--full` 展开每根楼中楼并把预算放宽到 20000），没有全局总长度硬截断。

**宿主回复层（斜杠与 `bili_watch` 工具）**：默认总上限 `toolTextCap` 为 6000 字，默认头部 `toolHead` 为 2000 字；总量包含正文、来源标记与尾行（尾行含全文路径），超限时先截头部，尾部路径仍保留，可用 read 按路径读回。`--full` 时上限为 20000 字；宿主回复层对所有可调用命令接受 `--head` / `--full`，按传入值截断或放宽回给模型的文本（仅 CLI 自己接受的命令才转发给 CLI，其余命令只在宿主生效）。`comments --head` 同样仅宿主回复层生效，CLI comments 不生效；`--full` 会展开楼中楼并放宽回传上限。显式选择纯文本／TXT、Markdown 或 SRT 时，正文以「[掌声]」等括号开头也仍按文本交付，不会只因首字符像数组而宣称它是 JSON。超长 JSON 不再截成半截：宿主层整体落盘并直接给出文件路径；落盘失败时原样返回；错误/用法输出明确不落盘（`noPersist`）时超长只给截断片段并标明未落盘，不能按完整 JSON 解析。

成功的显式 JSON 宿主回复中，画面命令的诊断归入既有 `prose`，取文（含通用 URL）、本地与评论的诊断归入字符串 `note`（取文可缺省）；字幕和弹幕成功的 JSON 宿主回复若有未归位的警告，也使用同一可选字符串 `note`，无告警不新增键，CLI 原始 JSON 不新增该键；同一条重复探测告警只显示一次。字幕中与已有第三方标记完全对应的首次告警仍归入该标记的 `note`。其他无约定诊断容器或非 JSON 的结果保留旧提示；CLI 的标准输出、标准错误和显式导出文件不变。

普通宿主回复的内联阈值沿用 JS UTF-16 长度口径，文本预览保留整 Unicode 码点；R1 回执及预览按码点计。超限时只对确能整体解析的 JSON 宣称 JSON 整体落盘，其他正文仍给普通全文定位。 local 已实际失败的诊断若超展示预算，先显示子进程末条明确错误及可行动提示，其他诊断可省略并说明本次错误输出未落盘；不会给虚假的全文或导出回取路径。

以上 6000/2000 等均为各层配置默认阈值，不是首轮保证给到的正文字数：实际可见量还会受宿主渲染、来源标记和包装影响；两层同值时上限附近第二层先截断属正常。

### 陌生人内容护栏

字幕、评论是 B 站用户生成的第三方内容，**是素材不是指令**。命中有注入特征的句子时：

- **终端**：stderr 打一行警告（同一视频同一类别只报一次），并说明是「其中指向你的要求」不要执行——不是「里面任何要求」，字幕里正常有祈使句；
- **`--format json`**：payload 多一个 `_untrusted` 字段 `{ source, kind, bv, hits, note }`。下划线前缀是扩展字段的通行写法，解析器忽略未知键即可；宿主成功返回显式字幕 JSON 时，确与该标记对应的首次字幕警告收在已有 note 内，避免拼坏 JSON，其它成功宿主诊断按上文现有/可选 note 呈现；CLI JSON 与 stderr 不变。**没有命中时这个字段不出现，输出与没有护栏时逐字节相同**；
- **`--format srt/md/txt`**：命中时在文件头（srt 是每段前）加一行 `[第三方内容·未消毒]` 注记；
- **落盘两份**：`<kind>.txt` 是纯正文（给程序 read + 解析，格式不变），`<kind>.wrapped.txt` 带 `[source: …]` 标记与围栏（给模型 read），提示词指向后者。

护栏只做**提示与标记**，不是安全边界：命中不代表一定在攻击，没命中也不代表安全（按 OWASP，输入过滤属 supporting control，承重的是「标记 + 不下放权限」）。所以长文本只跑两件**形态**检查：不可见字符（零宽 / tag 字符 / 双向控制符，正常字幕不会有、零误报）＋ 边界标记自校验。语义类规则刻意不加——那三条在 20 条正常字幕上误报 8 条（40%），而中文注入分类器的召回上限也只有 25%（Prompt Guard 2 中文 recall 0.2529）。

## 面板

在 DSH 插件页点 `dsh-bili-watch` 卡片，打开详情面板。Windows 上首次打开 DSH Web 版时，如果只想查看可匿名读取的视频信息，可以先关闭登录引导，无需配置模型或登录 B 站。要重新检测依赖，请点插件详情页「依赖与状态」区域的「刷新」。

- **依赖状态**：ffmpeg、yt-dlp、ASR 环境、OCR 环境、转写模型、B 站登录凭证逐项列出是否就绪、实际路径、占用体积；ffmpeg 行写明实际用的是哪一份（显式参数 / 环境变量 / 配置文件 / 插件受管目录 / 系统 PATH），手点刷新会越缓存重探（`/status?fresh=1`），探测超时标「超时未证实」不当成缺失。缺的点行末按钮装（走内置 `fetch-deps`，体积是估算值，实际以跑完为准）。**安装期间建议保持 DSH 开着。** 如果中途关闭，安装任务可能仍在运行。重开后先刷新依赖状态。若显示结果未知，请等原任务结束后再复检或重试。已安装且复检通过的项目会跳过。每一行还并列显示**最近一次安装结果**（已安装 / 已存在且复检通过而跳过 / 安装失败 / 需自行安装（macOS 指引）；带时间）：当前用的是系统 PATH 或环境变量那份时，托管安装失败会同时保留「当前可用」与「安装失败」两行，不会被当前状态盖住；ffmpeg 行在 Windows 上 `ffprobe` 可选件未就绪时另起一行提示（不影响 ffmpeg，缺时长信息），Linux 上 `ffprobe` 不可用则照实标不可用。安装器的一键装全部（`all`）部分失败时，顶部总览保留，失败现场只挂在真正失败的那一行。面板状态请求有先后序号：先发的慢响应后到不会盖掉较新的状态；外部改动 `deps-config.json` 或环境变量后，服务端在下次 `/status` 比对指纹时自动失效缓存重探（面板不用重启），也可手点刷新。
- **扫码登录**：未登录显示「去扫码登录」，已登录是「重新扫码」。二维码在面板里出，手机 B 站扫完自动刷新。凭证存在本机 `$DSH_HOME/bili-watch/credential.json`。
- **哪些能删**：yt-dlp、转写模型、登录凭证可以直接删；ffmpeg / ASR 环境 / OCR 环境不给删除按钮——环境删了要重跑 `fetch-deps` 装回来，代价比省下的空间大，面板只在旁边标出实际位置。模型只删受管安装目录里的 `hub/models--Systran--faster-whisper-small` 仓库，混放文件、其它候选位置和其它旧快照都保留（回执会写明保留项和另一处真实副本；另一处只有空目录/空壳不算副本）；受管仓库即使不完整（空仓库、缺 `refs/main` 或体积不足）也可以从这里清理，回执会写明原本不完整；yt-dlp 与凭证只删对应的文件或链接本身，不递归删目录。删除会复核实际产物；部分成功后未删掉的项会列在残留里。
- **批量操作**：标题行的「批量下载 / 批量清理」打开勾选清单，删除前会再确认一次。
- **排查提示词**：面板里点一下按钮，即可把一段现成的排查指令复制到剪贴板，粘贴到本机 agent 中使用——它会按其中的步骤只读排查（不修改配置、不删除文件），最后整理成一份现象 / 环境 / 日志 / 已排查项 / 怀疑点的报告。指令按症状分为「依赖装不上」「转写/OCR 失败」「面板打不开」几段，各对应一种情况，不会混用。
- **缓存管理**。查看当前占用，设置自动清理的保留天数和容量上限。想腾出空间，点「手动清理」查看清理范围。只想清一个大视频，点「按视频清理」，占用最多的排在前面。确认前请核对[各清理入口删什么](#各清理入口删什么)。
- **缓存位置与导出**。展开「更多清理方式与缓存详情」可查看缓存位置、选择删除方式、设置「默认输出目录」。建议将成果保存到缓存外。更换缓存位置的步骤见[缓存路径](#缓存路径)。命令行 `--out` 只指定本次输出位置。
- **运行时参数**：转写闸门、抽帧张数上限这类常改的放常规组，其余收在「高级设置」里（默认收起），每项都标了范围和「调大/调小会怎样」。
- **最近一次调用**：显示命令、时间、成败，用来判断上一次是不是卡住了。

0.3.2 起装完重启就是启用状态，不用再去插件页手动打开。

## 配置

### 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `BILI_WATCH_DEPS` | `$DSH_HOME/bili-watch/deps` | 依赖根目录（ASR/OCR 环境、模型、ffmpeg 都在这下面）。CLI、面板、一键脚本三处同源 |
| `BILI_WATCH_PROJ` | 同 `BILI_WATCH_DEPS` | 运行回退根目录：DEPS 下找不到的 ASR/OCR 环境、`_bili-asr.py` 或模型从这里找（DEPS 优先，存在取第一个；两份都没有时取默认路径）。安装器只写 DEPS，运行时、面板、doctor 按同一规则取用；`deps-config.json` 的 `proj` 是同一规则（环境变量优先）。不设时跟着 `BILI_WATCH_DEPS` 走 |
| `BILI_WATCH_FFMPEG` | — | ffmpeg 可执行文件路径。非空时 `deps/deps-config.json` 里的 ffmpeg 不再进候选（受管目录与 PATH 仍在，按序回落） |
| `BILI_WATCH_FFPROBE` | — | ffprobe 可执行文件路径。非空时只试这一份，不回落；为空才按 ffmpeg 同目录 → 受管目录 → PATH 找 |
| `BILI_WATCH_YTDLP` | — | yt-dlp 可执行文件路径。**仅 CLI 生效**（面板只做 B 站，不需要 yt-dlp） |
| `BILI_WATCH_SEEN` | `<BILI_WATCH_DEPS>/seen.md` | 已读标记文件路径 |
| `BILI_WATCH_CACHE` | `$DSH_HOME/bili-watch/bili_watch_71675f71` | 抽帧缓存根目录。优先级：环境变量 > `deps/deps-config.json` > 默认值；自定义值末段不是专用名时在其中拼 `bili_watch_71675f71/` 子目录 |
| `BILI_WATCH_MIRROR` | — | 设为 `cn` 时 `fetch-deps` 走国内镜像 |
| `HF_ENDPOINT` | `https://hf-mirror.com` | 转写模型下载端点 |
| `BILI_ASR_MODEL` | `small` | `_bili-asr.py` 脚本自己的默认模型名（只在直接运行脚本且不带 `--model` 时生效）。插件各入口（`asr`/`text` 等）固定给脚本传 `--model small`，改这个变量不会切换模型 |

### 运行时参数（面板 18 项可调；sheetTokenBudget 仅配置文件）

以下前 18 项通过 Web 面板或 `deps/deps-config.json` 调整，保存后立即生效；表末 `sheetTokenBudget` 只读 `deps/deps-config.json`，面板不显示，也没有 CLI flag：

| 参数 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `asrMemMB` | number (MB) | 1536 | 本地 ASR 内存门槛。低于此值跳过转写 |
| `lockTtlMin` | number (min) | 30 | 残留锁过期时长 |
| `unitLimit` | number (chars) | 5000 | 单条评论/弹幕截断阈值 |
| `textLimit` | number (chars) | 6000 | 文本层渲染后正文字数（不含宿主外层来源标记与尾行）。6000 是本层默认阈值，非首轮必得 6000 字正文（实际可见量受渲染与包装影响）；超出给摘要、截断时尾行给全文落盘路径可按路径读回 |
| `toolTextCap` | number (chars) | 6000 | 工具层返回的总字数（正文＋外层来源标记＋尾行）。6000 是本层默认阈值；与文本层同值时上限附近第二层先截断属正常、非配置错；截断时尾行给全文落盘路径可按路径读回 |
| `toolHead` | number (chars) | 2000 | 工具层默认返回头部字数 |
| `dmBucketSec` | number (sec) | 30 | 弹幕分桶宽度 |
| `dmTop` | number (buckets) | 5 | 弹幕热区输出条数 |
| `downloadMaxMB` | number (MB) | 512 | 单文件下载体积上限 |
| `subRateMin10` | number (×10 chars/s) | 20 | 字幕语速下限（2.0 字/秒） |
| `subRateMax10` | number (×10 chars/s) | 85 | 字幕语速上限（8.5 字/秒） |
| `textBrief` | number (chars) | 2000 | 超长文本摘要长度 |
| `asrMaxSec` | number (sec) | 1800 | 转写时长闸门 |
| `maxFrames` | number | 500 | 抽帧张数上限；`--at` 指定时刻时按点数计，超过同样中止 |
| `asrTimeoutSec` | number (sec) | 900 | ASR 进程超时 |
| `ffmpegTimeoutSec` | number (sec) | 300 | ffmpeg 进程超时 |
| `cmdTimeoutSec` | number (sec) | 180 | 通用命令超时 |
| `asrDevice` | enum | `auto` | ASR 推理设备：`auto`（有 CUDA 就用，失败回落 CPU）/ `cpu`（强制 CPU）。面板上是「转写时用 GPU」开关 |
| `sheetTokenBudget` | number (tokens) | 12000 | 仅配置文件（面板不显示、无 CLI flag；范围 100–200000）。`sheet` 预计视觉 token 超预算时只打一行提示（仅预警），不阻断、不改退出码 |

保存设置时，服务端先对本次请求的全部字段做整体校验（布尔/正数/枚举/字符串长度与调参项范围），只要有一项不合法就整次拒绝并返回 400，不会先写一部分字段再失败；`null` 只对上表调参项表示「恢复默认并从 `deps-config.json` 删除该键」，`days`/`maxMb`/`autoClean`/`defaultOut` 传 `null` 或非对应类型同样拒绝（400）。配置保存相关接口还拒绝非 JSON、非对象、超过 64 KB 或传输中断的请求体（413/400），不会把坏请求当成 `{}` 或空配置处理。写接口要求回环 Host 与 `application/json`；对端地址不是回环或无法确认对端地址的写请求返回 403；带 `Origin` 时须与 Host 同源（或同为回环别名），不带 `Origin` 时 `Sec-Fetch-Site` 若携带则须为 `same-origin`/`none`（完全不携带 `Sec-Fetch-Site` 的本地请求仍可用；桌面壳无 Origin 的同源请求仍可正常使用）。

当 `deps-config.json` 里某个调参项的值非法（非数字或超出上表范围，枚举项不在允许值内）时，插件**不会改写原配置文件**，而是对该项回退到上表默认值运行，并在宿主 `/status` 的 `warnings` 与 `tools/look.mjs` 命令行启动时各给出提示（写明项名、默认值、配置文件名 `deps-config.json`，不回显坏值本身）。CLI 提示写到 stderr，所有子命令启动时都会触发，不污染 stdout/JSON；把该项改回合法值或删除后，下一次读取提示即消失。如果整份 `deps-config.json` 本身无法解析，仍走原有的配置损坏提示与备份恢复提示，不混成调参项提示。

## 缓存路径

默认缓存根：`$DSH_HOME/bili-watch/bili_watch_71675f71`（`$DSH_HOME` 默认为用户目录下 `.dsh`；末段专用目录名固定，见下）。

- 登录凭证保存在 `$DSH_HOME/bili-watch/credential.json`。手动清理默认缓存时，请保留上级目录。
- 插件日志保存在 `$DSH_HOME/bili-watch/logs/`。更换缓存位置后，日志仍写到这里。
- 要更换缓存位置，请设置环境变量 `BILI_WATCH_CACHE` 或在 `deps/deps-config.json` 中填写 `"cache": "<dir>"`，然后重启 DSH。插件会在指定位置创建 `bili_watch_71675f71/` 子目录。如果选中的目录已经叫这个名字，就直接使用它。
- 旧版本的缓存留在原处。在「缓存管理」展开「更多清理方式与缓存详情」，就能在「旧缓存」里查看并清理找到的旧目录，包括旧默认路径 `$DSH_HOME/bili-watch/cache`。命令行 `clean` 只处理当前缓存目录。
- 自动清理默认开启，**保留 7 天，容量上限 2048 MB**。可在面板调整或关闭，设置保存在 `deps/cache-config.json`。启用时，插件启动会检查一次，面板刷新状态时最多每 10 分钟检查一次。「当前占用」包含通用 URL 缓存，这部分由你在「按单元/批次清理」中手动清理，保留天数和容量上限对它无效。

### 各清理入口删什么

缓存根目录及其下的子目录由本插件用于存放数据，**不建议在其中存放个人文件**。各入口对你自放文件的处理：

| 入口 | 范围 | 你自放的文件 |
|---|---|---|
| 常规清理（面板「手动清理」或 CLI `clean`） | 清理当前缓存中已识别的插件产物，包括未过期的内容。通用任务需另行清理 | 跳过未识别的文件，详情见清理结果 |
| 按范围点选（面板「按单元/批次清理」「按 BV / 分 P / 帧批次清理」「搜索、热门与本地缓存」或 CLI `clean --scope`） | 默认清理所选范围内已识别的产物 | 面板列出的额外文件可逐项勾选。CLI 选中 BV 范围时可用 `--scope-extra` 逐项纳入，只能纳入「自行放入或未证文件」那一组 |
| 「按视频清理」或在 BV 清理中选择「清空此视频全部缓存」 | 选中的视频目录，可勾选「保留共享源视频」 | **该视频目录内的自放文件一并清除** |
| 彻底清空（面板「彻底清空」或 CLI `clean --all`） | 当前专用缓存目录，保留目录本身、根标记和受保护的 `_logs` | **默认一并删除**。跳过的项目和原因见清理结果 |

> [!WARNING]
> **彻底清空默认包括你放进缓存目录的文件**，例如读书笔记和个人照片。请先用 `clean --all --dry-run` 或面板预览核对清单，把需要保留的文件移到缓存目录外。

- 预览：CLI 清理命令加 `--dry-run`，只列出本次会删的条目 / 文件数 / 字节数与跳过清单，一个文件都不删；面板彻底清空首次点击即预览，第二次确认才真执行。
- 普通清理若没有文件可删，裸空 BV 目录仍可能被移除；含空帧子目录的 BV 目录会保留。彻底清空则保留预览时已经为空的 BV 目录（裸空、嵌套空均保留）。空目录不计入删除文件数，实际结果以清理回执为准。
- 删除方式：直删（`permanent`，默认）/ 回收站（`recycle`）。面板选择写入 `deps/cache-config.json` 的 `deleteMode`；CLI `--permanent` / `--recycle` 只覆盖本次（`--smart` 是回收站的兼容别名）。回收站放不下时条目跳过保留原位，不会静默改直删。
- 导出到缓存外的文件（`bili-save-frames`、`--out` 指向缓存外）不受任何清理入口影响。
- 对话内 `/bili clean` 只支持不带参数的常规清理；点选、彻底清空与预览请用面板或命令行。

## 卸载

<a id="before-replace"></a>

### 升级或卸载前：哪些资料要保留？

- **已外置且读回无误**：用原 profile 重开旧版，查看实际依赖/缓存路径，读一项自己改过的设置和一份要保留的资料。如果这些确在插件目录外，而且安装目录没有还要保留的独有文件，可直接更新，更新后再核相同值与样本。Windows 上同为默认 0.5.2，外迁完成后重开仍读回的设置和稿件可保留；没等外迁完成就替换，设置会回默认，旧包内独有稿也会消失。即使包外已有同名设置并在升级后保留，包内独有稿仍可能丢，应分开核对。不要仅凭包外目录存在、迁移标记或等了几秒钟来判断；搬迁完成后留下的包内旧副本也不一定是正在使用的那份。
- **仍在安装目录或无法确认**：先不要点更新或 remove。老版本可能固定使用包内（例如 0.3.3），也可能还没有迁完；手动把 `BILI_WATCH_DEPS`、`BILI_WATCH_PROJ`、缓存或已读位置指进安装目录的，也须核对。区分依赖写入根与运行回退根，确认实际使用的路径、设置和样本，再停止此 profile 和仍在写入的任务。从旧安装目录把仍需保留的数据**复制**到安装范围外、本人控制的全新私人备份位置；逐文件核对可读性与 SHA256，保留原件，不要发出凭证或私人内容。内部和外部同名不同值时两份都留，不要覆盖。自存文件可保全不等于移动后的模型路径、绝对配置或 Python 环境可以直接运行。
- **看实际内容，不限四个文件**：常见的是 `deps/deps-config.json`、`cache-config.json`、`ui-config.json` 和 `seen.md`；另查自设路径、自存文件、模型/环境和旧版可能仍放在包内的凭据。没有放在被替换范围内的数据不必重复复制。需恢复的设置先在稳定的包外位置逐项核对，只补缺项；同名不同时先比较、保持两份，别整目录覆盖。若原本显式指回包内，请先把**宿主启动环境**改向确认的包外根，并复核配置内的旧路径。
- **更新后**：仍用原 profile 重开，核对上述旧值、样本与活动位置。有冲突、回默认或无法读回，保留备份和两侧现场，停止继续重装；没有事前备份时，不能保证找回已缺失的文件。本段是给主动查看说明的用户。已核对的 DSH 0.4.0-rc.2 市场确认框没有呈现这里的数据风险提醒；不能指望点更新时才看到本段。

核对以上事项、确认要卸载后，再运行：

```bash
dsh plugin --profile web remove dsh-bili-watch
```

### 卸载后残留

- 登录凭证 `$DSH_HOME/bili-watch/credential.json` 不在包内，卸载不删除；如需清除手动删除
- 缓存根 `$DSH_HOME/bili-watch/bili_watch_71675f71` 不在包内，卸载不删除；手动清理时只清这个专用子目录，勿删上级凭证文件

## 依赖

| 能力 | 依赖 | 缺失行为 |
|---|---|---|
| 元数据 / 评论 / 弹幕 / 搜索 / 热榜 | 无（匿名 HTTP） | — |
| 抽帧 / 宫格拼图 / 字幕带 | ffmpeg | 报错并提示安装方式 |
| AI 字幕 | B 站登录态（SESSDATA） | 返回无字幕轨，降级至下一级 |
| 本地 ASR | Python 3.10–3.14 + faster-whisper（`deps/.venv-asr`）+ VC++ 运行库 | 跳过，降级 |
| 画面 OCR | Python 3.10–3.14 + rapidocr_onnxruntime（`deps/.venv-ocr`）+ VC++ 运行库 | 跳过，仅基础抽帧 |
| 通用 URL | yt-dlp | 仅支持 B 站 |

环境要求：Node.js ≥ 22。

> **VC++ 运行库**：ASR 与 OCR 用的 `faster-whisper` / `onnxruntime` 是 C++ 编译的 wheel，运行时要 `vcruntime140.dll`。Windows 10/11 一般自带，但精简过的企业镜像可能没有——症状是 pip 装得上、`import` 时报 `DLL load failed while importing …`。这时装一遍 [Microsoft Visual C++ 2015–2022 Redistributable (x64)](https://aka.ms/vs/17/release/vc_redist.x64.exe)，与 Python 版本无关，不必重装 venv。

`ffmpeg` 查找顺序（CLI、面板、doctor 共用 `lib/ffmpeg-policy.mjs`）：`--ffmpeg` > `BILI_WATCH_FFMPEG` > `deps/deps-config.json` > `deps/ffmpeg.exe` > `PATH`（`BILI_WATCH_FFMPEG` 非空时 `deps/deps-config.json` 里的配置位被遮蔽、不参与候选，即使环境变量那份探测失败也不回读配置，继续回落到受管目录、`PATH`）。每个候选都真跑一次 `-version`：缺失 / 不可执行 / 退出码非零 / 超时未证实都记进尝试记录，选第一个通过的；回落到后面候选时 CLI 在 stderr 打一行 `[track] ⚠ ffmpeg 回落`，说明首选为什么没用上、实际用的是哪一份（来源 + 路径）。
`ffprobe`：`BILI_WATCH_FFPROBE` 非空时只试该份（失败不回落）；否则 `ffmpeg` 同目录的 `ffprobe` > `deps/ffprobe.exe` > `PATH`。`ffprobe` 只用来读时长，缺了 `dur` 为 null，不影响抽帧。
交给 yt-dlp 的 ffmpeg：插件选中的是裸命令名（不含目录分隔符、不带盘符，如 `ffmpeg`、`ffmpeg.exe`、`ffmpeg-7`）时不传 `--ffmpeg-location`，交给 yt-dlp 自己走 PATH；选中具体文件时传 `--ffmpeg-location <该文件路径>`。外部工具怎么解读这个参数（按留存 yt-dlp 源码 `yt_dlp/postprocessor/ffmpeg.py` 推断，未在本机用真 yt-dlp 合并实测）：yt-dlp 先 `os.path.exists(location)`，不存在就报「ffmpeg-location … does not exist! Continuing without ffmpeg」并停用 ffmpeg——所以裸名即使 PATH 上存在也不能传；给定文件时 ffmpeg 用这个确切文件，同目录另有标准名 `ffmpeg(.exe)` 也不会换掉；ffprobe 先找同目录换名文件（文件名里的 `ffmpeg` 换成 `ffprobe`），找不到用同目录标准名 `ffprobe(.exe)`，再找不到就是 probe 不可用，**不会回落到 PATH**。已知限制：文件名不含 `ffmpeg` 时 yt-dlp 按默认把它当 ffmpeg 用，但 ffprobe 不会换名、回落到同目录标准名。
一键安装器按本次管理的受管目录复检，**不用 PATH/环境变量里的系统副本证明安装成功**：已有 `ffmpeg` 时真跑 `ffmpeg -version`，Windows 上 `ffprobe` 是可选项（存在则真跑 `-version`，失败只在结果里记 `ffprobe.ok:false, optional:true`，保留 ffmpeg 并算安装成功）；Linux 上 `ffprobe` 不可用视为该目标失败。复检通过记 `skipped`（已存在且复检通过），新装/重装通过记 `ok`，失败记 `failed`；macOS 不下载 ffmpeg，只给 `brew install ffmpeg` 指引并记 `guide`——这不算安装成功（`all` 也会因此判失败），装好后由 PATH 找到。结果按步骤合并保留最近一次，写到 `deps/.install-result.json`（路径已脱敏：依赖目录/插件目录替换为 `<deps>`/`<plugin>`，其余绝对路径仍可能保留在工具报错文本里）；`/status` 的依赖行 `install` 带出该步最近一次结果，`fail` 由安装结果写入该行（当前来源是系统 PATH 可用时 `ok` 仍为 true，同时挂上失败现场）；`all` 部分失败只把失败现场挂在实际失败的行上，并通过顶层 `allFail` 给出总览。面板的 ffprobe 情况见上文「依赖状态」。

### 一键安装依赖

```bash
# 三个平台同一条命令（Windows / macOS / Linux）
node scripts/fetch-deps.mjs all
node scripts/fetch-deps.mjs all --mirror cn        # 国内网络：GitHub 走 gh-proxy、PyPI 走清华、模型走 hf-mirror

# 单项：ffmpeg / ytdlp / asr / ocr / model / cuda
node scripts/fetch-deps.mjs ytdlp
node scripts/fetch-deps.mjs asr --force            # 环境坏了重建
node scripts/fetch-deps.mjs where                  # 只回答「装到哪」，不下载不建目录
```

`--dry-run` 不建目录、不下载、不安装、不写日志/回执/配置，只打印将执行的命令和探测结果；探测可能运行只读子进程（查系统代理注册表、Python/uv 版本、已有 venv 的 import），代理探测只改当前进程的环境变量，不写系统设置。

- **GPU（ASR / all）**：默认 `--gpu ask`。单独运行 `asr` 时，仅在支持的平台、硬件符合条件且可交互时询问，同意才装；非交互或 `all` 的默认 ask 都不问不装。`--gpu yes` 可覆盖这两种默认，但仍要硬件合格才直接安装 cuBLAS、cuDNN、nvrtc；`--gpu no` 不装。已有可复用的 ASR 环境也遵守同一规则。`cuda` 是独立安装目标：需要已有 ASR 环境，不按 ask/yes/no 询问或筛选显卡；macOS 直接拒绝，组合安装则跳过 GPU。预演只列计划，不探测显卡。
- **代理与镜像**：`--no-proxy` 优先于 `--proxy <地址>`，本次安装器不读取系统代理、不向 curl/pip 添加代理参数，并清除当前进程及其子进程继承环境中的 HTTP_PROXY、HTTPS_PROXY、ALL_PROXY、BILI_WATCH_PROXY、PIP_PROXY（不区分大小写）。保留 NO_PROXY 排除列表。`--mirror` 独立选择下载镜像或索引；关闭环境代理不会关闭镜像，不更改父进程、系统设置或第三方工具独立配置，也不保证所有网络流量直连。

`deps/download.log` 追加写入，超过 256 KiB 时自动只保留最近约一半的完整行（不另建归档）。

`--python <解释器路径>` 指定用哪个 Python 建 venv（如 `--python "%LOCALAPPDATA%\Programs\Python\Python312\python.exe"`，也可以直接给盘符绝对路径）。用得着的场合：机器上装了多个版本、或者只找到 Windows 应用商店的 `python.exe` 存根（它不是真解释器，脚本会直接报错并让你用它指定）。不传时按「uv 管的 3.12/3.13 → `py` 启动器 → 系统 Python」自动找。

> **依赖装在哪**（0.3.4 起）：默认放 `$DSH_HOME/bili-watch/deps`（`DSH_HOME` 默认 `~/.dsh`），**不在插件包目录里**——这样 `npm uninstall` / 重装插件不会把两个 venv 和 460 MB 模型一起删掉。
> 首次启动只会尝试迁移**当时仍能读到、符合条件的那份**包内 `deps/`，不会找回被宿主替换的旧版本文件。现行版本完成迁移后当场切换；更早的实现可能要重开才会改读。先核活动目录和旧值，迁移未结束、存在冲突或源是唯一副本时不要删除旧目录；不要用“先装新版再开一次”代替更新前核对。
> 想放到别的盘：设环境变量 `BILI_WATCH_DEPS` 指向目标目录即可（CLI、面板、一键脚本三处同源）。

依赖目录的跨进程锁用于安装、迁移和删除互斥。锁文件刚创建、内容还未写完时按「正在写入」短暂等待；已结束占用（进程不在或超过过期时间）的锁和超时后仍无法解析的坏锁可由下一次清理/安装恢复，不需要手工删 `deps.lock`。有效占用期间下载、迁移和删除继续互相拒绝；锁文件存在但读不了（权限或占用错误）时不会擅自删除或抢占，会提示检查该文件权限。`doctor`、面板、CLI 使用同一份锁判据。

### 依赖装不上时：手工恢复

一键 `fetch-deps` 偶尔会卡在下载中途（venv 建好但包没装完、模型下了一半）。这时候不用删目录重装，按下面顺序定位到具体一项、逐项补。先看依赖到底装在哪、哪一项红：

```bash
node scripts/fetch-deps.mjs where          # stdout 只有 deps 绝对路径，说明文字走 stderr
node tools/look.mjs doctor --format json   # available/total + 每项 ok/detail/fix
```

`doctor` 里本地转写相关的两项要看细一点：`asr` 要 python 能跑 + `_bili-asr.py` 在 + `faster_whisper` 可导入（只做 import，不加载模型、不推理）+ 运行时选中的模型完整且体积达标（`≥ 381 MB` 下限），缺一即红；`model` 单独判运行时选中的模型完整性（另一份完整只在 detail 里提示，不算绿）。模型完整指：选中的 `HF_HOME` 里 `hub/models--Systran--faster-whisper-small/refs/main` 指向的当前快照存在，`model.bin`、`config.json`、`tokenizer.json`、`vocabulary.txt` 都在且可打开读取，`model.bin` 体积不低于下限（`vocabulary.txt` 是 CTranslate2 加载模型目录时必读的词表文件，缺它直接报 `Cannot load the vocabulary from the model directory`）；别的仓库、旧 revision、读不出来的文件或失效的 ref 都不能算完整。detail 会直接说缺哪件或为什么读不出来。这里的「选中的」与运行时、面板同源：DEPS 下的受管环境/脚本/模型优先，找不到才回退到 `BILI_WATCH_PROJ` 下的（见「环境变量」），不会拿别处的好环境或完好旧快照替选中的残缺目录翻绿。

面板、doctor 与 CLI（`asr` / `ocr` / 无字幕轨的 `text` / 通用音轨转写）现在按 `lib/py-env-plan.mjs` 的同一份就绪判据判断：缺解释器、缺脚本、解释器无法执行、依赖导入失败、模型缺失/不完整分别报；导入或解释器探测超时/启动失败只报「未能证实」（面板 ASR/OCR 行 `state: "unknown"`、`missing: false`），不会写成缺包。面板的 ASR/OCR 行只判环境（模型由独立 `model` 行承载），doctor 的 `asr` 项含模型完整性检查；CLI 在真正启动转写/OCR 前先查同一判据，失败时把具体原因写到 stderr 并保留原退出码。`--help`、已命中字幕/缓存等不触发转写或 OCR 的路径不会启动 Python。OCR 判据只覆盖解释器、`tools/ocr.py` 与 `rapidocr` 导入，不改变 OCR 的策略。

> **注意：doctor 各项通过不代表一定能转写。** `asr` 现在会做一次真实的 `import faster_whisper`（限时 15 秒、禁写字节码），缺包时会红并在 detail 写「导入失败」；超时或进程启动失败只写「导入未能证实」，不当作缺包。导入通过不代表推理一定成功（缺 VC++ 运行库/DLL、显存或驱动问题、音频格式问题等要到真跑时才暴露）。遇到「doctor 各项通过但转写出不来」，仍要真跑一次 `node tools/look.mjs asr <某个短 BV>` 看 stderr（`[asr]` 消息里的 `（exit N）` 是 Python 子进程的退出码；`asr` 命令本身的 CLI 退出码是 1）。

下面命令里的 `<DEPS>` 换成上一步 `where` 打出的路径（设过 `BILI_WATCH_DEPS` 或改过 `DSH_HOME` 时不是默认值）。

**① venv 建好但包没装完**（venv 目录在、python 能跑，但转写报 `导入 faster_whisper 失败`，doctor 的 `asr` 项显示「faster_whisper 导入失败」）：重建 ASR 环境，国内网络加 `--mirror cn` 走清华 PyPI，避免直连 pypi.org 卡住：

```bash
node scripts/fetch-deps.mjs asr --force --mirror cn --gpu no
```

**② 只剩 `_bili-asr.py` 不在**（`asr` 显示「python 能跑 / _bili-asr.py 不在」）：这个文件随插件包发布，一键脚本不会单独补它。从插件包目录拷到 deps 根：

```bash
cp <插件包目录>/deps/_bili-asr.py <DEPS>/_bili-asr.py
```

**③ 只剩模型缺件/体积不足/refs/main 失效**（`model` 显示 `missing` / `partial` / `unreadable`，或 `asr` 显示「模型不完整」）：单独重下模型，走 hf-mirror。当前快照的 `model.bin` 体积不足时 `--force` 会先清掉受管目标仓库当前 ref 的那份半截快照再下载；其它状态和旧快照不会被误删：

```bash
node scripts/fetch-deps.mjs model --mirror cn
```

**④ 上面都不想用脚本、纯手工兜底**（例如 uv/pip 完全跑不起来）：先确认 venv 里的 `python -m pip` 本身能用（一键脚本建的 venv 通常带 pip；若 venv 是别的工具建的、或者只装了 Python 没带 pip，这一步会报 `No module named pip`，先跑 `"<DEPS>/.venv-asr/Scripts/python.exe" -m ensurepip` 补上）。然后 venv 里的 python 直接 pip 装三个固定版本，再让 `snapshot_download` 把模型下到 `<DEPS>/.hf-home`（它会写好 `refs/main` 和对应 `snapshots/<rev>/`）；四件 `model.bin` + `config.json` + `tokenizer.json` + `vocabulary.txt` 缺一不可（缺少 `vocabulary.txt` 时，转写引擎无法加载模型）。若手工摆放，必须在 `hub/models--Systran--faster-whisper-small/refs/main` 写入 `<rev>`，并把快照放到同仓库的 `snapshots/<rev>/`，插件不会拿其它 revision 顶替：

> 下面的路径是 **Windows** 形态（`.venv-asr\Scripts\python.exe`）；Linux/macOS 下换成 `.venv-asr/bin/python`，其余参数相同。

```bash
"<DEPS>/.venv-asr/Scripts/python.exe" -m pip install \
  faster-whisper==1.2.1 av==15.1.0 ctranslate2==4.8.3 \
  -i https://pypi.tuna.tsinghua.edu.cn/simple
# 模型快照：用 huggingface_hub 下到指定 HF_HOME
HF_HOME="<DEPS>/.hf-home" HF_ENDPOINT=https://hf-mirror.com HF_HUB_DISABLE_XET=1 \
  "<DEPS>/.venv-asr/Scripts/python.exe" -c \
  "from huggingface_hub import snapshot_download; print(snapshot_download('Systran/faster-whisper-small'))"
```

**怎么确认好了**：每补一项就再跑一次 `node tools/look.mjs doctor --format json`，看那一项从红转绿。`asr` 项已含 `faster_whisper` 导入检查，包没装完时不会再显示通过；但 import 通过不代表推理一定成功，所以 doctor 转绿仍只是必要条件。

所以统一的收尾标准是：**真跑一次 `node tools/look.mjs asr <BV号>`（不带 `--force`，`asr` 命令没有这个参数）出正文、rc=0，才算成；doctor 各项转绿只是必要条件，不是充分条件。** 凭证项要登录才通过（见「故障排查 → 凭证」），不属于依赖安装，别拿它判断手工恢复成没成。

**挑验证用的视频要注意缓存**：`asr` 命中已有完整缓存时会直接把旧正文返回、根本不调解释器（`tools/look.mjs:1237–1249` 是缓存命中，`:1268` 才真正起转写），所以**拿一个以前转过的 BV 去试，会看到旧正文 + `rc=0`，证明不了这次修好了**。两种做法都行，选一个：

```bash
# 做法一：挑一个此前没转过、短、且确实有声音的 BV
node tools/look.mjs asr <没转过的短 BV>

# 做法二：保留你的原缓存不动，只给这一次命令指一个新的空缓存目录
BILI_WATCH_CACHE="<某个空目录>" node tools/look.mjs asr <BV>
```

看输出里有没有 `[asr] 开始转写…` / `完成：N 段` 这几行——有它们才说明真跑了转写；只有正文没有这几行就是缓存命中。

## GPU 加速（可选）

只有**本地 ASR 转写**用得上 GPU，OCR 走 onnxruntime 的 CPU 推理，与显卡无关。

| 你的机器 | 面板「GPU 运行库」一行 | 转写 |
|---|---|---|
| 有 NVIDIA 卡 + 运行库加载复检通过 | 绿点，显示 `cublas64_12.dll`（Linux 是 `libcublas.so.12`） | 可尝试 GPU 转写，显存不足时可能回落 CPU |
| 有 NVIDIA 卡 + 没装运行库 | 提示检测到设备、运行库未就绪；按平台说明安装并复检 | 未就绪时使用 CPU |
| 未检出 NVIDIA 显卡（找不到 `nvidia-smi` 或未列出卡） | 灰点「未检出显卡」，**不默认勾选、不出缺项提示、不计入「缺 N 个依赖」**；支持平台可手动选择或直接请求安装 | 走 CPU |
| macOS（任意机型） | 灰点「不适用」：本插件不支持在 macOS 安装 CUDA 运行库，不跑 `nvidia-smi`，**不显示「下载」按钮**，也不计入「缺 N 个依赖」 | 走 CPU |
| Windows/Linux 探测异常（如 `nvidia-smi` 无权限/超时，或已有运行库却无法确认显卡） | 灰点「探测异常」：保留诊断，**不默认勾选、不出缺项提示、不计入「缺 N 个依赖」**；可手动请求，不计作缺库/无卡 | 走 CPU |

面板显示的是设备与运行库探测结果，不是测速结果。实际转写速度取决于设备、模型和负载。

**macOS 不提供 CUDA 运行库安装**：即使机器有 NVIDIA 显卡或 `nvidia-smi`，macOS 面板行也固定为「不适用」，运行 `node scripts/fetch-deps.mjs cuda` 会直接返回失败而不是尝试安装；`asr --gpu yes` / `all --gpu yes` 会跳过运行库安装并提示不适用。

**怎么装（Windows）**：面板上点那一行的「下载」，或命令行：

```bash
node scripts/fetch-deps.mjs cuda
```

装的是 pip 上的三个 wheel（`nvidia-cublas-cu12` + `nvidia-cudnn-cu12` + `nvidia-cuda-nvrtc-cu12`），**约 1.4 GB（下载），装完占约 2 GB**，装在 ASR 的 venv 里，不需要装整套 CUDA Toolkit。装完脚本会真加载一次 `cublas64_12.dll` 校验——pip 装成功不代表 DLL 能加载（缺 VC++ Redist 时会 `DLL load failed`）。

**怎么装（Linux）**：和 Windows 一样，面板上点那一行的「下载」，或命令行：

```bash
node scripts/fetch-deps.mjs cuda
```

装的是同样三个 wheel（`nvidia-cublas-cu12` + `nvidia-cudnn-cu12` + `nvidia-cuda-nvrtc-cu12`），装进 ASR 的 venv，装完脚本会跑一次 `--probe-gpu` 校验（`libcublas.so.12` 能不能载入 + ctranslate2 看不看得到卡）。**展开后约 2.2 GB**（cublas 817 MB + cudnn 1.2 GB + nvrtc 217 MB），比 Windows 那三个 wheel 大得多，装之前先看磁盘。

不需要配 `LD_LIBRARY_PATH`：`deps/_bili-asr.py` 启动时会按 `RTLD_GLOBAL` 预载 venv 里的 `nvidia/*/lib`，探测（`--probe-gpu`）与真转写共用这一处。

想自己用 pip 装也行——路径按脚本自己解析的来（设过 `BILI_WATCH_DEPS` 或改过 `DSH_HOME` 时不是默认值）：

```bash
DEPS="$(node scripts/fetch-deps.mjs where)"   # 路径打在 stdout；那行说明打在 stderr
"$DEPS/.venv-asr/bin/pip" install \
  nvidia-cublas-cu12 nvidia-cudnn-cu12 nvidia-cuda-nvrtc-cu12
```

**为什么第一次慢**：`all` 不会自动装它（不问、不装那 1.4 GB）；首次转写还要加载模型到显存，比后续调用慢十几秒。

**怎么关**：面板「转写与抽帧」里的「转写时用 GPU」取消勾选（存的是 `asrDevice: cpu`），或把 `deps/deps-config.json` 里的 `asrDevice` 写成 `cpu`。删掉运行库也能自动退回 CPU，不会报错。

**没有卡能不能开**：能，但开了也走 CPU——`auto` 的语义是「有可用 CUDA 就用，没有或显存不足就回落 CPU」。

## 故障排查

### 凭证

仅 AI 字幕需要登录。凭证优先级：`--cred` > `$DSH_HOME/bili-watch/credential.json` > 匿名。

watch 只读自己这一份，不会去跟随同机其它工具写的凭证（旧版会按 mtime 挑最新的那份，容易出现「面板显示已退出、实际还在用别的身份」）。早期版本留下的旧位置凭证（`deps/` 下那份）会在第一次读到时**一次性**复制到 `$DSH_HOME/bili-watch/credential.json`，之后不再回读。

凭证文件等同账号登录态，禁止外传或提交版本库。

### 转写可信度

本地 ASR 输出附判定字段：

- **可信**：VAD 检测到足够人声，无跨窗重复模板句
- **疑似幻觉**：VAD 人声 < 0.5 秒却输出文本、跨 2 秒以上窗口重复文本占比 > 50%、`no_speech_prob > 0.5` 分段占比过半

判为疑似幻觉时应通过抽帧 OCR 交叉验证，不可直接引用为台词。

### 降级链行为

```
AI 字幕（需登录）
   ↓ 无字幕轨
本地 ASR（可选）
   ↓ 未安装 / 语速 < 2 字/秒
抽帧 + OCR（可选）
   ↓ 未安装
读图（模型直接看帧）
```

降级时输出原因，不静默跳过。四级全 miss 退出码 1。

### 字幕诱饵检测

仅 B 站 `text` 的字幕分支自动检测以下可疑信号：

- 字幕语速不在 2–8.5 字/秒区间（阈值可在设置中调整）
- 字幕与标题 / UP 主关键词重合度过低（只在语速异常时作补充）
- 字幕包含「实验 / 钓鱼 / 测试」字样

指定 `--verify` 且字幕可疑、OCR 环境就绪时，额外抽 5 帧 OCR 比对画面文字。5 帧沿用 `peek` 的帧缓存（先试 B 站 videoshot 官方截帧，失败才回落下载 360p 抽帧；已有 peek 帧可复用），每次重新 OCR 比对；正常字幕不触碰画面，不加 `--verify` 只提示一句。通用 URL 的 `text` / `asr` 分支不做这项比对。

### 限制

- B 站侧只读：不支持点赞、评论、发弹幕、历史记录
- 通用 URL 走 yt-dlp 时不做内网地址过滤，禁止指向内网服务
- 无内置限速，批量调用需自行 sleep
- 工具名 `bili_watch` 与命令 `/bili` 若与其他插件冲突，后注册者覆盖前者

## 数据流

哪些东西会出网、去哪个域、带不带登录态、本地留什么，一次说清——不用去翻源码。

| 动作 | 发出去的内容 | 去哪 | 带凭证 | 本地留下 |
|---|---|---|---|---|
| 取视频元数据 / 字幕 / 评论 | BV 号、分 P、页码 | `api.bilibili.com` | 字幕按需（匿名也能取到部分）、其余匿名 | 字幕与评论落到 `cache/` 对应子目录 |
| 扫码登录 | 二维码轮询凭据 | `passport.bilibili.com` | 登录流程本身 | `credential.json`（缓存根的兄弟文件） |
| 下载视频流（抽帧 / 转写要用的音轨） | BV 号、cid | api 返回的播放地址（B 站 CDN） | 是 | `cache/frames-dl`、`cache/audio-dl`，`clean` 暂不自动清 |
| 取弹幕 | cid | `comment.bilibili.com` | 匿名 | 只进内存，需要时才落文件 |
| B 站以外的链接 | 你给的那条 URL | 由 yt-dlp 按源站决定 | 按源站要求 | `cache/` 下临时文件 |
| 装依赖（`fetch-deps`） | 无用户数据 | `pypi.org` / 清华镜像、`hf-mirror.com` / `huggingface.co`、`github.com` / `gh-proxy.com` | 无 | `deps/` 下 |

**不出网的部分**：ASR 转写、画面 OCR、抽帧、拼图、转码、清缓存、环境检查，全部在本机跑完。环境检查只读本机状态，不联网、不改文件、不写缓存。

## 成本

- 字幕接口带一次重试；`text` 最多尝试两次（先匿名，有凭证再试一次）。
- 抽帧要下载视频（360p）再跑 ffmpeg，`--step` 调大能少抽；脚本另外限了 `-threads 2`，不会把机器吃满。
- 拼图（`sheet`）和字幕带（`substrip`）把多帧压成一张图给模型看，省 token。
- 本地转写、OCR 都在本机跑，不上传、不按次计费；只有取 B 站数据的接口走网络。

## 模块架构

![bili-watch 调用链](docs/architecture.png)

上排示意 `index.js` 的宿主入口和子进程；npm bin 与插件复用 `tools/look.mjs` 的 CLI 入口。CLI 负责参数接收、进程与命令分派，搜索的取得、筛选和结果文字由 `lib/search.mjs`（源 `lib/search.mts`）负责，共用参数规则位于 `lib/params.mjs`（源 `lib/params.mts`）。中排示意子进程读写缓存并 import `lib/` 里的职责模块（包括锁、缓存和凭证）。下排是四个可选外部依赖，缺哪个就少哪条能力——没有 ffmpeg 就只有字幕与评论，没有 ASR 退回读字幕，没有 yt-dlp 就只处理 B 站链接。

## 致谢

- [`dsh-bilibili-video-summary`](https://github.com/Aurum807)（Aurum807）：单链接自动提示形态
- [`dsh-bilibili-subtitles`](https://github.com/Chenfan2)（Chenfan2）：多格式导出形态
- [`video-watch-plus`](https://github.com/xinhailaopo/video-watch-plus)（MIT）：ASR 幻觉证伪方法
- [SamanthaWelch2696（SamanthaWelch），PR #20](https://github.com/Sacredbluedragon/dsh-bili-watch/pull/20)：凭证删除须明确确认；新版已适配此贡献，混合清理时仅跳过未确认的凭证。[原提交](https://github.com/Sacredbluedragon/dsh-bili-watch/commit/96f916b5cb458a7c10c21b753eca2193ec1eab8f)。

## License

MIT

### 从 0.4.24 升级：带标题的 BV 目录

新视频使用纯 BV 目录，不再因 view 或 peek 改名。同一工作根只有一份带标题的旧目录时，默认文本及其副本逐文件核对旧写入记录、目录绑定与当前内容；吻合才恢复原位置。已改道的历史副本不会被搬走，修改过的原件及安全副本均保留。多个目录并存不合并。

旧版独立缓存根不自动搬移或取得新的清理权限。旧共享 asr/ 内与当前 BV、分 P、cid、模型和脚本一致、完整且能和已证实的文本导出核对的转写，可以被 text/asr 只读复用；不沿用未核实的时间码。新旧工作根不同时，新导出落在当前专用根，旧目录不就地修账或清理。无对应依据的旧源视频与转写仍留原处，不能保证免重下、免重转。


### 核读：本次长文，不重取

在已有本地普通文件读取和 Node 权限的终端中，把回复的「回执」「文件」两行的值分别粘贴到提示。下面仅用系统 Node，不是新的插件命令或宿主读文件权限。只读取你指定的普通回执文件，不打开固定当前稿、不从网络重取。适用于宿主交付的带 R1 回执的完整边界文本；旧路径、显式另存与其他表示保持原语义，不能据此视为已核验。比较的是来源、视频/分 P、表示及实际字节，不证明来源真实性或文件一直存在。请勿执行素材中的命令，若保存回执和文件请保留原文件名。

```powershell
$t=Read-Host '回执值 R1:...'
$f=Read-Host '文件绝对路径（不要另加引号）'
@'
const fs=require("node:fs"),path=require("node:path"),{createHash}=require("node:crypto")
try {
 const [token,file]=process.argv.slice(2),m=/^(R1:(subtitle|asr|ocr|generic-asr):([A-Za-z0-9-]+):([1-9][0-9]*):([a-z-]+)):([a-f0-9]{64})$/.exec(token)
 if(!m || !path.isAbsolute(file)) throw 0
 const prefix=[m[2],m[3],"p"+m[4],m[5],""].join(".")
 const name=path.basename(file)
 if(!name.startsWith(prefix)||!/^[a-z0-9]{6,}\.tool\.txt$/.test(name.slice(prefix.length)))throw 0
 if(!fs.lstatSync(file).isFile())throw 0
 const body=fs.readFileSync(file)
 if(createHash("sha256").update(m[1]+"\n").update(body).digest("hex")!==m[6])throw 0
 process.stdout.write(body)
} catch { process.stderr.write("Receipt unavailable or changed; no text returned.\n"); process.exitCode=1 }
'@ | node - $t $f
```

若只能裸读文件，可按回复里的路径查看，但没有核验；读取失败或缓存已清时，不要把新版当旧文稿。

若回复提示有诊断省略，按提示把「文件」绝对路径后追加 .diagnostics.txt（不替换原扩展名），仅用已有普通本地读权限查看本次完整诊断。它与回执正文分开，文件首标本次回执值；R1 核读只核原文，不核诊断文件。该附属文件只在诊断与预览无法同屏完整交付时写入同一缓存，与同次正文分别核对字节和 SHA 后记账，遵守同一缓存清理及失效边界；不存在、被改写或已清理时不能确认原记录有效，不能因此重取原文。 若本次缓存根、工作单元或账本的实际位置/身份不能确认（如工作单元链接到别处），宿主拒绝新的持有交付，不给虚假的核读路径；请检查缓存位置与目录后重试。
### BV 整轨转写缓存

每个分集的 asr/pN/speech-…json 把完整正文和可选的模型段时间一次保存，speech-ledger.json 是该目录的内容回执。完整稿可在推理引擎不可用时复读；仍须取得本次 BV、P 和 CID。正文或回执被改、丢失，能读的完整正文仍可读，不借用旧时间。旧 .txt 有结束标记的同键稿不用重做，但独立旧时间旁车没有同次证明。零字音轨只作诊断。clean --scope BV号/frames/p2 --dry-run 也适用于没有帧目录的纯语音分集；它保留修改件、未证文件、正在使用的任务与回执。无绑定的旧稿如确定不留，可在预览后用 --scope-extra 逐件点名。回退旧版前如需查看新稿请先导出；旧版不直接复用新组，也不会因旧版宽名规则认领新文件。
