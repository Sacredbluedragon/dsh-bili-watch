# 从源码重建插件的 TypeScript 模块

插件在 Node.js >=22 下运行原生 ESM。安装插件不需要 TypeScript，不会运行编译器；正式包里的 `lib/manual-root.mjs`、`lib/list-input.mjs` 是已生成的运行文件，旁边的 `.mts` 是手写源码。不要手改生成物。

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

只有第二条可写回差异；编译失败不会覆盖现有产物。检查源码和生成物的差异后一起交付。涉及 TS 源码、生成物、编译工具、契约的提交，以及产生候选包前，在开发仓先跑 `verify:ts`，再用 `node tools/verify.mjs --only =编号` 跑受影响的产品判据。CI 可用上面两条安装与验证命令；现有主闸、发版脚本与普通安装不会替你编译或检查生成物。

增加同类模块：在 `lib/` 新建手写的 `.mts`，在本目录 `tsconfig.json` 的 `files` 增加它（目前支持平铺的字母数字、下划线或连字符文件名）；运行 `build:ts` 得到同名 `.mjs`。产品从 `.mjs` 导入；为新行为写契约，并把新契约文件追加到本目录 `package.json` 的 `verify:ts` 测试参数。最后执行验证，再核对演练包。只添加模块时无需改构建脚本、锁文件或根清单。
