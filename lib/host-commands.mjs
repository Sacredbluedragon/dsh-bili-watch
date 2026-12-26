// 宿主入口命令可见性：唯一的有序声明。
//   slash = /bili 斜杠命令白名单；tool = bili_watch 工具 command.enum。
//   只描述宿主向用户/模型公开的派发面；CLI 自己仍以 lib/params.mjs 的 COMMANDS 为全集，
//   CACHE_COMMANDS 由 tools/look.mjs 按缓存初始化职责维护，不并入这里。
//   help / doctor 是 CLI 专属，不在斜杠或工具入口列出；login / clean 只走斜杠；local 两边都可见。
export const HOST_COMMANDS = Object.freeze([
  Object.freeze({ name: 'search', target: 'keyword', slash: true, tool: true }),
  Object.freeze({ name: 'hot', target: 'none', slash: true, tool: true }),
  Object.freeze({ name: 'peek', target: 'source', slash: true, tool: true }),
  Object.freeze({ name: 'view', target: 'source', slash: true, tool: true }),
  Object.freeze({ name: 'sub', target: 'source', slash: true, tool: true }),
  Object.freeze({ name: 'comments', target: 'source-and-count', slash: true, tool: true }),
  Object.freeze({ name: 'danmaku', target: 'source', slash: true, tool: true }),
  Object.freeze({ name: 'asr', target: 'source', slash: true, tool: true }),
  Object.freeze({ name: 'frames', target: 'source', slash: true, tool: true }),
  Object.freeze({ name: 'sheet', target: 'source', slash: true, tool: true }),
  Object.freeze({ name: 'substrip', target: 'source', slash: true, tool: true }),
  Object.freeze({ name: 'ocr', target: 'source', slash: true, tool: true }),
  Object.freeze({ name: 'text', target: 'source', slash: true, tool: true }),
  Object.freeze({ name: 'login', target: 'none', slash: true, tool: false }),
  Object.freeze({ name: 'clean', target: 'none', slash: true, tool: false }),
  Object.freeze({ name: 'local', target: 'path', slash: true, tool: true }),
  Object.freeze({ name: 'help', slash: false, tool: false }),
  Object.freeze({ name: 'doctor', slash: false, tool: false }),
])

export const SLASH_COMMAND_NAMES = Object.freeze(
  HOST_COMMANDS.filter((c) => c.slash).map((c) => c.name),
)

export const TOOL_COMMAND_NAMES = Object.freeze(
  HOST_COMMANDS.filter((c) => c.tool).map((c) => c.name),
)

// 只决定斜杠如何组织位置参数；不决定选项权限，也不做 CLI 的来源识别。
export const slashTargetOf = name => HOST_COMMANDS.find(c => c.name === name && c.slash)?.target
