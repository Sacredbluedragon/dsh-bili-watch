# 从源码重建插件的 TypeScript 模块

插件在 Node.js >=22 下运行原生 ESM。安装插件不需要 TypeScript，不会运行编译器；正式包里的 `lib/manual-root.mjs`、`lib/list-input.mjs` 等是已生成的运行文件（完整名单见 tsconfig.json），旁边的 `.mts` 或 `.ts` 是手写源码。不要手改生成物。

在**开发仓根目录**运行，使用随 Node 提供的 npm：

```sh
npm ci --prefix tools/fixtures --include=dev --ignore-scripts
npm --prefix tools/fixtures run verify:ts
```

第一条只安装锁文件指定的开发工具（TypeScript 5.9.3，公开 npm 源和完整性摘要见同目录的 `package-lock.json`），不经过根包的安装流程。换环境或锁文件变更时重新执行。之后可断网校验，既不要求系统安装 tsc，也不下载或修补缺失产物。第二条先严格编译到系统临时目录，逐字节比较所有已登记模块，匹配后才跑结果契约。有类型错误、缺件或不一致均返回非零。

只检查、显式生成、复验分别为：

```sh
npm --prefix tools/fixtures run check:ts
npm --prefix tools/fixtures run build:ts
npm --prefix tools/fixtures run verify:ts
```

只有第二条可写回差异；编译失败不会覆盖现有产物；完整输出先在独占暂存目录中校验，随后逐文件替换开发树，替换故障回滚已替换文件；不把这一步当作正在运行的安装目录的事务式升级。检查源码和生成物的差异后一起交付。涉及 TS 源码、生成物、编译工具、契约的提交，以及产生候选包前，在开发仓先跑 `verify:ts`，再用 `node tools/verify.mjs --only =编号` 跑受影响的产品判据。CI 可用上面两条安装与验证命令；现有主闸、发版脚本与普通安装不会替你编译或检查生成物。

增加同类模块：在 `lib/`、`tools/` 或 `scripts/` 新建平铺的 `.mts`（字母数字、下划线、连字符），或将根入口 `index.js`、`auto-trigger.js` 的实现放到同基名 `.ts`。在本目录 `tsconfig.json` 的 `files` 显式登记，根路径以仓根为准（如 `../../tools/look.mts`）。同位置生成 `.mjs` 或 `.js`，保持旧运行路径、ESM 导入、bin 和 exports；不依赖运行时 TS。根 package.json 的 type=module 保持。未登记的额外产品源码、缺少登记源或不符合登记的输出会报错。检查命令只比较，不修补。带 shebang 的新生成件保留首行及可执行模式（既有输出保留其模式）；面板仍用原独立锁定工具链。为新行为写契约，追加原 verify:ts 测试参数。引入包内新路径时，按实际包成员调整 files 与路径登记；不执行正式发布。
