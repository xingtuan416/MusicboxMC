# AGENTS.md

## 项目概览

把 MIDI 文件转成 Minecraft 红石音乐 `.litematic` 投影的桌面应用与静态网页版。网页版通过 Vite 单独构建，共用桌面生成流程。Electron 45 + TypeScript 7.0（`strict`、`noUncheckedIndexedAccess`，ESLint 用并排安装的 TS 6 API），渲染层是**无打包器、无框架的 ES 模块**。包管理器 **npm**（以 `package-lock.json` 为准），Node **>= 26**。

数据流：`MIDI → SongModel → LayoutResult → RegionData[] → .litematic`。

## 常用命令

| 目的                                 | 命令                                                  |
| ------------------------------------ | ----------------------------------------------------- |
| 网页单文件构建                       | `npm run build:web`                                   |
| 网页断网验证（需 Edge 和 JDK）       | `npm run verify:web`                                  |
| 部署到配置好的官网（仅获授权时）     | `npm run deploy:web`                                  |
| 安装依赖                             | `npm ci`                                              |
| 下载/确认 Electron 运行时            | `npm run electron:install`                            |
| 构建（tsc + 拷贝渲染层/assets/图标） | `npm run build`                                       |
| 启动应用                             | `npm start`（内含 Electron 运行时检查与 build）       |
| 全量测试                             | `npm test`                                            |
| 单跑一个测试文件                     | `npx vitest run test/paddingBudget.test.ts`           |
| 单跑一个用例                         | `npx vitest run -t "reports a position relative"`     |
| 类型检查（含测试）                   | `npm run typecheck`                                   |
| lint                                 | `npm run lint` / `npm run lint:fix`                   |
| 格式化                               | `npm run format` / `npm run format:check`             |
| 在命令行查看 MIDI 信息               | `npm run cli -- --midi "song.mid"`                    |
| 校验资源包                           | `npm run resourcepack:check`                          |
| 独立 Java 校验 litematic 写入器      | `npm run verify:litematic`（需要 JDK）                |
| 从 CHANGELOG + 已知限制生成发布草稿  | `npm run release:notes`                               |
| IPC 端到端冒烟（需先 build）         | `npm run smoke -- "song.mid"`                         |
| 打包 Windows 安装版                  | `npm run dist`（产物在 `release/`）                   |
| 界面全流程验证（需先 build）         | `npm run verify:ui`（截图到 `out/ui-shots/`）         |
| 关于页真机验证                       | `npm run verify:about`                                |
| 外部代码审查                         | `ocr review --from <ref> --to <ref> --audience agent` |

CI 在 Node 26 上跑 `npm run check`、`build:web`、`verify:litematic` 与 `resourcepack:check`，另有一个 Windows job 跑 `check` + `dist:dir`（tag/手动触发时跑完整 `dist`）。`verify:ui`、`verify:about`、`smoke` 需要显示环境，只能本地跑。

代码审查用阿里 OpenCodeReview（`ocr`，全局安装；配置在 `~/.opencodereview/config.json`，不在仓库里）。按路径的审查规则在 `.opencodereview/rule.json`，新发现的"会静默出错"的不变量应加进去。委托模式 `ocr delegate preview|rule` 不需要 API key。

## 目录地图

| 路径               | 说明                                                                                                                                                                                                                                                        |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `web/`             | `worker.ts`（生成与编辑 Worker）与 `signal.ts`（红石模拟 Worker）。`scripts/build-web.mjs` 打包，`scripts/verify-web.cjs` 验证，`scripts/deploy-web.mjs` 发布。生成物 `out/web/index.html`、`out/MusicboxMC-web-source.tar.gz` 与 `out/web-check/` 不提交。 |
| `src/core/`        | 纯逻辑，不依赖 Electron：`midi` `layout` `palette` `litematic` `nbt` `tempo` `command` `editor` `sim`                                                                                                                                                       |
| `src/main/`        | 主进程：`service`（桌面 API）、`pipeline` 和 `summary`（双端共享）、`editor`（编辑索引）、`generate`、`analyze`、`messages`（错误码→中文）、`index`（窗口与 IPC）                                                                                           |
| `src/preload/`     | `contextBridge`，渲染层唯一入口                                                                                                                                                                                                                             |
| `src/renderer/`    | 双端共用 Studio 界面：`app.js`、`index.html`、`styles.css`、`devmode.js`、`instruments.js`、`pitch.js`、`warningText.js` 与 `studio/*.js`（画布、试听、混音、检查、铅笔、红石线、工程与纯逻辑辅助模块）                                                     |
| `assets/`          | 应用图标 `icon.png`、钢琴资源包及 `audition/` 试听采样                                                                                                                                                                                                      |
| `scripts/`         | `copy-assets.mjs`、`cli.ts`、`check-piano-pack.mjs`、`smoke-ipc.cjs`、`verify-ui.cjs`、`verify-about.cjs`、`verify-litematic-java.ts`、`serve-renderer.cjs`                                                                                                 |
| `test/`            | vitest；`fixtures/` 有 `.mid`、`.litematic` 与 Java 校验器                                                                                                                                                                                                  |
| `docs/`            | `README.md` 是索引，`product-goals.md` 是产品与推广目标，`status.md` 是当前状态，`known-issues.md` 是现行问题和限制。`logic-guide.md` 说明功能逻辑，`constants.md` 汇总常量。另含架构、红石模型、多乐器、litematic 格式、命令播放、英文入口与发布日志。     |
| `.github/`         | GitHub 工作流、模板、贡献指南、行为准则和安全策略                                                                                                                                                                                                           |
| `.opencodereview/` | 按路径的代码审查规则（`ocr review` 使用）                                                                                                                                                                                                                   |
| `dist/` `release/` | **生成物，勿手改**                                                                                                                                                                                                                                          |
| `out/`             | 本地工作目录，已 gitignore，**勿提交**                                                                                                                                                                                                                      |

## 代码约定

配置为准，不要凭习惯：

- Prettier：`printWidth 110`、单引号、分号、尾逗号、LF。
- ESLint：`eqeqeq: smart`、`prefer-const`、`no-fallthrough`；未使用变量报错（`_` 开头豁免）；全角空格在字符串与模板里允许。
- TS：`strict`、`noUncheckedIndexedAccess`、`noUnusedLocals`、`noUnusedParameters`、`noImplicitReturns`。
- TypeScript 7 的 `tsc` 在 `typescript7` 别名中；`typescript` 别名是 `@typescript/typescript6`，只供 `typescript-eslint` 使用。构建与 typecheck 必须走 `node node_modules/typescript7/bin/tsc`，不要直接依赖 `npx tsc`。
- EditorConfig：2 空格、LF、文件末尾换行。
- **代码注释写英文；界面文案写中文**（配置里没有这条，但全仓库一致；唯一例外是 `textEncoding.ts` 里的乱码示例数据）。

## 测试要求

- 测试只放 `test/**/*.test.ts`；`vitest.config.mts` 已排除 `dist`、`release`、`out`。
- 夹具放 `test/fixtures/`，**必须入库**。`*.mid`、`*.litematic` 在 `.gitignore` 里被忽略，靠 `!test/fixtures/*.mid`、`!test/fixtures/*.litematic` 例外放行；新增夹具要同时确认例外覆盖。
- 内置样曲 `test/fixtures/redstone-overture.mid`（3 条音轨、95 音）须入库。网页构建内嵌样曲，桌面开发构建拷入 assets，Windows 打包使用 `extraResources` 以保留真实稳定的文件修订信息。
- 多乐器回归夹具是 `test/fixtures/happy-birthday-16.mid`：覆盖全部 16 种经典音符盒乐器，包括通道 9 上的 Cow Bell。`test/multiInstrument.test.ts` 依赖它，删掉会让测试少一大块。
- 修 bug 必须附一条**修复前会失败**的测试。
- 格式类断言不能只靠自己读写往返：`test/fixtures/VerifyLitematic.java` 是按规范独立实现的校验器，`litematic` 的结构与位打包以它的输出为准。

## 与用户协作

- **MUST** 界面改动先交给用户测试再提交。自动化验证通过不等于手感对：本仓库的画布拖动曾两次"测试全绿但用户觉得不跟手"。提交前把改动留在工作区，说明改了哪几个文件、该怎么试。
- **MUST** 遇到自己无法理解、或试过仍解决不了的问题，向用户问明白再动手，并给出具体选项。猜错方向的成本高于问一句。
- **可以**在搜索不到资料、下载不通、需要账号或密钥时直接请用户帮忙，不要反复重试或绕路。
- **MUST** 定期把项目状态写进 `docs/status.md`（格式见下节），一次实质进展就更新一次。

### 状态文档写法

`docs/status.md` 固定六节，按此顺序，只写当前事实，不写过程叙事：

1. **一句话** —— 版本 + 正在做什么。
2. **位置** —— 版本号、分支、最新 Release、不要删的备份分支/标签。
3. **质量闸门** —— 表格：测试数、lint、typecheck、build、smoke、verify:ui、CI 状态，各写最近一次实测结果。
4. **已完成** —— 只留结论，按时间倒序，不写"我试了 A 又试了 B"。
5. **已知问题** —— 诚实清单，编号；每条写清现象与可能的修法。
6. **待用户决定** —— 编号，每条附上倾向的默认答案。

每条都要能被下一个人验证：写命令、写数字，不写"应该没问题"。

## 提交与 PR

- 分支 `main`；提交前缀用 `feat:` / `fix:` / `chore:` / `docs:` / `test:`。
- 一次提交一件事，信息写**为什么**，不写"改了哪些文件"。
- 不提交 `out/`、`dist/`、`release/`、任何 `.litematic` 产物。

## 硬性规则

1. **MUST** 用 `src/core/nbt/modifiedUtf8.ts` 处理所有 NBT 字符串。Java 用 Modified UTF-8 读字符串，U+0000 写成 `C0 80`，补充平面字符按两个 UTF-16 代理单元各写三字节。常用汉字通常无法区分这两种编码，格式测试要与 Java 的 `writeUTF` 对照。
2. **NEVER** 给轨道对齐的补齐段加中继器。布局时序把直连红石粉补齐计为零额外游戏刻。插入中继器会改变预定触发刻，导致多轨静默错位。
3. **CRITICAL** `app://` 处理器只接受解析后位于构建产物 `dist/src/renderer/` 下的路径。渲染页面通过此协议使用的资源必须由 `scripts/copy-assets.mjs` 拷入该目录。
4. **NEVER** 把 URL 交给 `shell.openPath`。本地路径用 `shell.openPath`，外部链接用 `shell.openExternal`。
5. **MUST** 高频事件累积视口变更，用 `requestAnimationFrame` 合并每帧的预览重绘。逐事件调用 `renderPreview` 会拖慢长曲子的交互。
6. **MUST** 走多乐器路径时把 `assignments` 传给 `layout()` / `buildCommandPlayback()`。省略分配会静默回退到按音高选槽的五槽钢琴映射。**通道 9（零基）**按 GM 1 鼓音符表逐音映射，35–81 必须全部有对应音色，表外才查轨名。其他通道按 **GM 音色 → 轨道名 → 竖琴** 识别，必须保留 `TrackModel.program`。锚点、底块和替代表见 `docs/multi-instrument.md`。
7. **MUST** 普通轨道与强制合并紧凑路径共用所选和弦拓扑。≤3 音用一个中继器驱动内联音符盒及相邻音符盒。≥4 音可选横向分支，在同一 X 列同步触发，或石顶铺粉，每格两侧各放一个音符盒。音符盒上方须留空。横向分支与前一段补齐共用传输预算，石顶粉与后续首段补齐共用 15 格预算。跨轨对齐锚定和弦首音 X，并计入上一组的实际长度。普通轨道超过 `2×dMax+1`（默认 29 音）拆轨；强制合并超过 `min(2×dMax+1, 27)` 时全曲使用 staged 两行总线。
8. **MUST** 共享 X 参考线从每条轨**实际补齐后的位置**递推，不能只看各轨独立的自然 X。历史补齐会改变后续每组的起点；丢掉它会让曾经补齐的轨超前于参考线且不产生 `SPATIAL_DRIFT`，长多轨音乐的同时音符会重新拉开。
9. **MUST** 区分文件里没有 `programChange` 与显式 GM 0。`@tonejs/midi` 的乐器对象对两者都可返回 0。本项目从原始事件保留各逻辑轨的 GM 音色号，未声明时留为 `undefined`，使轨名兜底可达。
10. **MUST** X 参考线只采样映射后会摆放的音符，并按真实和弦容量分列。借道候选和布线必须同时使用真实取电位置与相同的引线格计算。
11. **MUST** MIDI 音符在原始轨内按通道和音高配对，再按按下时的 GM program 归组。松开前换音色的音符仍属于按下时的组，同一源轨的每个逻辑轨都继承轨名。
12. **MUST** 内置资源包只替换 `bass/guitar/harp/flute/bell` 五个声音事件。红石与命令的资源包提示按实际保留的钢琴外侧槽计算，修改或发布资源包前用 `npm run resourcepack:check` 校验。
13. **MUST** 选轨、推荐、检查和导出使用导入时的同一 MIDI 版本。文件修订标识使用设备、inode、大小和纳秒级修改/状态时间。检测到变化时提示重新导入，避免把旧的音轨下标套到新文件。
14. **MUST** 每次独立生成的命令播放器分配自己的计分板和 storage 标识。停止时只清理自身的时钟和待播帧，禁止输出会影响其它播放器的 `stopsound @a`。
15. **MUST** 投影覆盖确认由原生「另存为」处理。只写对话框确认的完整路径。目标在写入前发生变化时，要求重新选择。
16. **MUST** Windows 打包保留原始 Electron EXE。Electron 45.3.2 / electron-builder 26.18.0 在 Windows 11 26300 上复现了重写 EXE 资源后沙箱渲染进程退出。保留 `signAndEditExecutable: false` 和 `disableAsarIntegrity: true` 的打包配置及渲染沙箱。发布前可用 `$env:MUSICBOXMC_SMOKE_EXE = 'release/win-unpacked/MusicboxMC.exe'; npm run smoke` 从成品复验。
17. **MUST** 命令播放对所有映射音符使用 Java 1.20.4 的音符盒倍率 `2 ** ((note - 12) / 12)`。本项目将 `basedrum/snare/hat` 写为 `note=0`，相应的命令倍率必须是 `0.5`。
18. **MUST** 多轨取电完成后按完整布局重算红石粉方向。同一宿主的所有取电点都必须保留连接。只从电路层的红石粉取电；落点与后续首段补齐共用传输预算，横向分支无续电中继器时还需计算第一组的分支深度。石顶粉与任何相邻低一层的红石粉之间须留出绝缘距离或用实体方块阻断台阶连线。包含补齐和走廊的借电轨道必须比独立布线方块少。导出回归要分别激活独立入口，只有其本轨和取电支路应触发。
19. **MUST** 红石与命令方块共用已整曲移调的旋律音高，在乐器自动八度适配前应用一次半音偏移。通道 9 保留原 MIDI 键号。配置页的超音域数量按已选音轨及乐器模式汇总，统计自动八度适配后仍需处理的音符，并与导出一致。
20. **MUST** 试听复用实际生成结果。红石逐音使用已摆放的音高、音色和同一和弦的触发刻，命令方块复用编译后的音高与播放刻。更改配置或离开检查页应停止旧试听。双端试听只使用 `assets/audition/` 下固定的 16 个原版与 5 个钢琴 MP3，构建时校验大小和哈希。更换钢琴资源包的音频时同步更新试听 MP3。

21. **MUST** 网页和桌面共用 `prepareSong` 和 `serializeLitematic`，只在文件读写和 gzip 层分开。网页的选曲、选轨或选项变化时终止旧任务、停止试听、撤销旧下载地址，忽略旧任务回复。手动乐器方案在自动合并时必须保留。
22. **MUST** 网页构建只内嵌列明的样曲、试听采样、资源包和浏览器构建源码，不得打包个人 MIDI、部署配置或整个工作目录。网页禁止上传用户乐谱。

23. **MUST** 自动接线只连接独立主线，避开取电行放主干中继器，支路补偿后各入口同刻通断。额外延迟计入试听、实际触发刻和总时长。启动区（-3）、注释区（-2）和电路区域不得重叠。关闭自动接线应保留原入口与时序。

24. **MUST** 休止段可把既有等待拆成 1–4 档，计入末级后总和严格等于组间隔。补齐仍仅用粉。用 `test/signalFront.test.ts` 检查音符之间的主线推进和满强度长段。

25. **NEVER** 在界面中写过细的功能/实现描述，也不要为常规识别用贴图增加「更换材质」入口或来源说明。操作提示保持简洁短句，内置贴图与默认能力无需写任何额外说明。
    - 错误：`按住空格拖动画布 · 点按空格播放/暂停 · 点击顶部坐标尺跳进度` → 正确：`拖动平移　滚轮缩放　点击方块编辑`
    - 错误：`已内置 23 种真实原版方块材质（来自 1.21.8.jar）` → 正确：不写任何东西

26. **MUST** 每次任务完成后，用通俗易懂的中文逐条汇报所有实际改动，说明改了什么、大致如何实现以及对用户和现有功能的影响。未经用户明确要求的额外改动、隐式行为、替代或降级方案也必须如实说明；未完成、未验证或存在限制的事项必须明确列出。**NEVER** 省略、隐瞒实际行为，或仅以测试通过、功能完成等笼统结论代替具体汇报。

27. **MUST** 中继器改档可改变播放顺序。保留生成任务返回的方块索引和原谱音符编号，撤销命中缓存时禁止按新顺序重编号。结构撤销与重做应保留当前作者、试听开关和自动跟随选择。导出回归需比较实际方块属性、音色与底座。

28. **MUST** 自绘线的取电关系覆盖自动延伸的电路层红石粉。删除时沿实际取电关系递归统计依赖线与音符。需做信号模拟的电路，快速页、编辑器和检查弹窗都要等本次模拟完成才允许导出，异常须提示。

29. **MUST** 试听、时间轴和编辑位置按当前工程的基准 TPS 换算。混音和单轨试听按正在预览的配置换算。红石一档固定为 2 游戏刻，石质按钮保持 20 游戏刻。回归见 `test/studioIntegrity.test.ts`。

30. **MUST** 改档后切换布线按受控音符编号重新定位中继器，逐音核对扣除公共启动延迟后的实际触发刻。新布局无法保留单独档位时可将改档效果计入谱面，撤销需恢复旧档位。自绘线粘贴按实际发声时刻保留间隔，分别扣除各目标线当前的启动延迟。保存重开和投影回读见 `test/studioIntegrity.test.ts`。

## 常见故障

| 现象                                                     | 原因与处理                                                                                                       |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `require('electron')` 返回一个字符串，`app` 是 undefined | 环境里有 `ELECTRON_RUN_AS_NODE=1`，跑 Electron 前删掉它                                                          |
| `npm run smoke` 报找不到 `dist/src/main/index.js`        | 先 `npm run build`                                                                                               |
| 精确文本替换突然匹配不到                                 | 刚跑过 `npm run format`，Prettier 重排了；重新读文件再改                                                         |
| 全新 clone 上测试数量比本地少                            | 某个夹具被 gitignore 了，检查 `!test/fixtures/...` 例外                                                          |
| 界面某个按钮点了没反应，控制台无报错                     | 驱动它的 `state` 字段可能只在已删除的模块里赋值；检查赋值点是否可达                                              |
| 界面检查脚本报 404 `/icon.png`                           | 图标只在构建产物里，脚本服务的是源码目录；用构建后的目录回退                                                     |
| 多乐器文件所有轨都像竖琴                                 | 调用没传 `assignments`，或 `TrackModel.program` 丢了；检查 `generate()` 的 assignments 与 `parseMidi` 的 program |

## 维护说明

以下情况必须回来改这个文件：新增或重命名 `package.json` 脚本；CI 步骤变化；发现新的"静默出错"不变量；新增需要代理知道的夹具或生成物目录。
