// 宿主入口命令可见性：唯一的有序声明。
//   slash = /bili 斜杠命令白名单；tool = bili_watch 工具 command.enum。
//   只描述宿主向用户/模型公开的派发面；CLI 自己仍以 lib/params.mjs 的 COMMANDS 为全集，
//   CACHE_COMMANDS 由 tools/look.mjs 按缓存初始化职责维护，不并入这里。
//   help / doctor 是 CLI 专属，不在斜杠或工具入口列出；login / clean 只走斜杠；local 两边都可见。
export const HOST_COMMANDS = Object.freeze([
  Object.freeze({ name: 'search', slash: true, tool: true }),
  Object.freeze({ name: 'hot', slash: true, tool: true }),
  Object.freeze({ name: 'peek', slash: true, tool: true }),
  Object.freeze({ name: 'view', slash: true, tool: true }),
  Object.freeze({ name: 'sub', slash: true, tool: true }),
  Object.freeze({ name: 'comments', slash: true, tool: true }),
  Object.freeze({ name: 'danmaku', slash: true, tool: true }),
  Object.freeze({ name: 'asr', slash: true, tool: true }),
  Object.freeze({ name: 'frames', slash: true, tool: true }),
  Object.freeze({ name: 'sheet', slash: true, tool: true }),
  Object.freeze({ name: 'substrip', slash: true, tool: true }),
  Object.freeze({ name: 'ocr', slash: true, tool: true }),
  Object.freeze({ name: 'text', slash: true, tool: true }),
  Object.freeze({ name: 'login', slash: true, tool: false }),
  Object.freeze({ name: 'clean', slash: true, tool: false }),
  Object.freeze({ name: 'local', slash: true, tool: true }),
  Object.freeze({ name: 'help', slash: false, tool: false }),
  Object.freeze({ name: 'doctor', slash: false, tool: false }),
])

export const SLASH_COMMAND_NAMES = Object.freeze(
  HOST_COMMANDS.filter((c) => c.slash).map((c) => c.name),
)

export const TOOL_COMMAND_NAMES = Object.freeze(
  HOST_COMMANDS.filter((c) => c.tool).map((c) => c.name),
)
