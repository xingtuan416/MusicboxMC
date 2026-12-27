# 项目状态

更新于 2026-12-27。

## 一句话

`0.5.1` 已提交、发布并部署，桌面安装版、便携版和离线网页版可用。

## 位置

| 项目       | 当前值                                                                                                                                                                                                                                       |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 公布版本   | [v0.5.1](https://github.com/xingtuan416/MusicboxMC/releases/tag/v0.5.1)，标签指向 `bd075cb`，附 Windows x64 安装版、便携版、离线网页版、校验和与钢琴资源包                                                                                   |
| 线上官网   | [xingtuan.dpdns.org/app/](https://xingtuan.dpdns.org/app/) 已同步 `0.5.1`（文件 SHA-256 `59e0f41612744afef5707f2050f3142c9d1d71e1e56aa4bab376e9bf5f5f8a2e`，1,118,957 字节；备份 `/var/backups/musicboxmc-web/app-20261227T075815Z-wfVZxb`） |
| 开发分支   | 本地与 GitHub 默认分支均为 `main`                                                                                                                                                                                                            |
| 本地工作区 | 提交 `bd075cb`，与 `origin/main` 同步                                                                                                                                                                                                        |
| 保留引用   | 备份分支 `backup/before-ui-integration` 与标签 `backup-before-ui-integration` 均指向 `89b5575`，同时保留发布标签 `v0.1.0`                                                                                                                    |

## 质量闸门

| 检查                                                                                                                       | 最近一次实测                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `npm test`                                                                                                                 | 2026-12-27，75 个测试文件、608 条测试全部通过，覆盖拖动、档位、画线、保存重开与应用设置保护。                   |
| `npm run lint`                                                                                                             | 2026-12-27，全仓通过，0 errors、0 warnings。                                                                    |
| `npm run typecheck`                                                                                                        | 2026-12-27，源码和测试通过。                                                                                    |
| `npm run build`                                                                                                            | 2026-12-27，0.5.1 Electron 45.3.2 Windows 构建通过。                                                            |
| `npm run format:check`                                                                                                     | 2026-12-27，全仓 Prettier 检查通过。                                                                            |
| `MUSICBOXMC_SMOKE_EXE=out/publish-v0.5.1/win-unpacked/MusicboxMC.exe npm run smoke -- test/fixtures/happy-birthday-16.mid` | 2026-12-27，0.5.1 打包 EXE 与默认沙箱通过，16 音轨导入、IPC、样曲快速导出及 Java 校验通过。                     |
| `npm run verify:ui`                                                                                                        | 2026-12-26，全流程通过，覆盖自动接线完成页提示、手动移调、试听与导出，无控制台报错、无溢出。                    |
| `npm run verify:litematic`                                                                                                 | 2026-12-26，Java 校验器通过。                                                                                   |
| `npm run resourcepack:check`                                                                                               | 2026-12-26，包格式 22，五个音符盒声音映射通过。                                                                 |
| `npm run verify:about`                                                                                                     | 2026-12-27，真实 Electron 图标、版本、作者、许可证及弹窗关闭布局通过。                                          |
| Windows 成品                                                                                                               | 0.5.1 安装版、便携版、离线网页版和 SHA256SUMS 已上传至 GitHub Release。打包 EXE 与 Electron 原版 SHA-256 一致。 |
| `npm run build:web`                                                                                                        | 2026-12-27，0.5.1 单页网页构建通过，1,118,957 字节。                                                            |
| `npm run verify:web`                                                                                                       | 2026-12-27，离线 Edge 样曲、MIDI 和资源包下载、Java 投影校验、空白 1 档、工程重开及 390px 验证通过。            |
| `npm run deploy:web`                                                                                                       | 2026-12-27，完整 `verify:web` 通过后已部署。源站 SHA-256 `59e0f416...`，公网 HTTPS 返回 HTTP 200。              |
| CI                                                                                                                         | 发布提交 `bd075cb` 的主分支 CI 已通过。                                                                         |

## 已完成

- **鼠标与橡皮擦（2026-12-27，未发布）**。选择工具下单击试听、双击调音、右键打开菜单、拖动空白框选，空格拖动或中键平移。E 可连续擦除，拖动中 Esc 取消，松手只重排一次，Ctrl+Z 撤销整笔。运行 `npx vitest run test/eraser.test.ts test/dialogs.test.ts` 覆盖 7 项用例。Electron 和 Edge 各导出擦除前、擦除后、撤销后 3 份投影，独立 Java 读取的音符盒数为 3、1、3，等待档位合计均为 8，擦除前和撤销后的方块与属性一致，双端同阶段结果一致。

- **布局重排保留音符和手工改动（2026-12-27，未发布）**。切换轨道布线方案时，使用未叠加中继器延迟的基准音符重排并单独传递中继器修改。修复设置改动标记误报及重排后的 `.musicbox` 序列化时序。`npx vitest run test/repeaterEdit.test.ts test/applyMixGuard.test.ts` 8 项通过。

- **选区右键编辑（2026-12-27，未发布）**。按 M 框选，右键选中音符或空隙打开选区面板，可试听、换乐器、整体移调、统一 0–24 档、还原、复制或删除。× 和 Esc 保留选区。两端用空白乐谱框选 3 音中的 2 音，验证连续移调、撤销重做、删除及恢复。安装 Edge 或 Playwright Chromium 后运行 `npx vitest run test/dialogs.test.ts`，覆盖 95 音全选与切回单音面板。

- **弹窗关闭**。设置、音轨与乐器、生成设置、导出检查和试音共用 38 × 38 的关闭按钮。仅内容区滚动，展开详情和忘记保存位置不会移动关闭按钮。桌面弹窗打开时停用标题栏拖动，关闭后恢复。运行 `npm run verify:about` 和 `npx vitest run test/dialogs.test.ts` 复验。

- **工程互通与长曲编辑（2026-12-27，未发布）**。两端可保存并重开 `.musicbox` 工程，含原始 MIDI（若有）、设置、乐器和编辑后的音符，不保存撤销历史。跨端复测空白、1 音、95 音及 94 音工程。桌面版最近一次《花之舞》和 Rush E 的红石模拟分别核对 3,692 和 46,291 个音符的位置与触发刻。Rush E 打开 1,223 ms，删两音重排 1,084 ms，紧接着撤销 53 ms。运行 `npm run build` 和 `npm run build:web` 均通过，离线网页 `out/web/index.html` 为 1,118,953 字节。

- **共用编辑器（2026-12-27，工作区）**。桌面版和离线网页从同一 `src/renderer/` 构建。空白创作、铅笔拆档预览、框选、移调、换乐器、移动、剪切、粘贴、重复、删除、撤销和重做已接入。两端分别导出的 5 音测试投影均由 `VerifyLitematic.java` 读出 5 个音符盒和 4 个黏土底座。`npx vitest run test/editor.test.ts test/editCommands.test.ts test/studioFiles.test.ts` 覆盖 25 项断言用例。

- **乐谱编辑与电路校验（2026-12-27）**。`npx vitest run test/editor.test.ts` 通过 14 个用例，覆盖插入拆档、和弦溢出拆轨、初始延迟、音符身份与批量改音。支持从空白乐谱开始的本地原型为 `out/MusicboxMC-Pencil.html`。

- **本地编辑器原型（2026-12-26）**。在本机运行 `node out/block-lab/edit/focus.cjs`，从 `out/MusicboxMC-Edit.html` 生成独立的 `out/MusicboxMC-Focus.html`。跟随播放时固定播放头，左右编辑区等高。原型和验证脚本仅保存在本机，未接入正式版。用 `node out/block-lab/edit/focus-track.cjs "曲目.mid"` 验证跟随播放及电路触发，《花之舞》3,692 音、《Rush E》46,291 音均匹配。
- **线上官网同步 0.5.0（2026-12-26）**。运行 `npm run deploy:web` 将含自动接线与主线同步推进的 `0.5.0` 单页（704,634 字节）部署至 [xingtuan.dpdns.org/app/](https://xingtuan.dpdns.org/app/)。旧页备份至 `/var/backups/musicboxmc-web/app-20261225T171200Z-RSkdfv`，源站 SHA-256 `dff9f2021b044c5bf51da90544a820780e260da67c734679c87289a6092790e1` 逐字节一致，公网返回 HTTP 200，正文仅边缘服务追加 Cloudflare 统计脚本。
- **0.5.0 发布（2026-12-26）**。发布提交 `662033c`，标签 `v0.5.0`。Windows x64 安装版 124,973,911 字节、便携版 156,957,340 字节、离线网页版 438,612 字节、钢琴资源包 51,491 字节。GitHub 四份附件的 SHA-256 与本地清单 `out/publish-v0.5.0/manifest.json` 逐项一致。[下载与校验值](https://github.com/xingtuan416/MusicboxMC/releases/tag/v0.5.0)

- **同步推进（2026-12-26）**。本机 `node out/front.cjs "examples/Rush E.mid"` 按红石刻统计仍在推进的主线 line 中已到达的最远 X（不含高架粉及跨行走廊），最大差距 1968 → 29 格，95 分位 15 格。35 条播放线、22 个独立入口、按钮延迟 10 游戏刻。新版 394116 方块。未验证真实区块卸载。
- `npm run check`、`npm run build:web` 通过。运行本机 `node out/aligned-test.cjs`、`node out/aligned-summary.cjs`，下载目录 12 个 MIDI 自动两遍、手动一遍均匹配，24 份导出通过 Java 校验。回归见 `test/signalFront.test.ts`。

- **下载目录自动接线回归（2026-12-25）**。本机 `node out/download-test.cjs` 和 `node out/download-summary.cjs` 覆盖 12 个 MIDI（7 种 SHA-256）。桌面生成核心导出的 24 份投影均通过 VerifyLitematic.java。全区块模拟自动两遍、手动一遍，逐音比对通过。明细在本机 `out/download-wiring/测试结果.csv`。

- **Windows 桌面验证（2026-12-25）**。本地运行 `node out/win-verify.cjs` 从 Electron 界面导出两首曲子的开关共四份投影，再运行 `node out/win-sim.cjs` 读回模拟。自动各两遍、手动各一遍均逐音匹配，2 路在第 0/20 游戏刻通断，30 路在第 10/30 游戏刻通断。脚本与结果仅在本机 out 目录，未进游戏。

- **自动接线（2026-12-24，本地）**。网页「生成设置」和桌面「红石布局」默认启用，支持手动关闭。用 `examples` 里的两首曲子比对网页下载和桌面生成结果，选项一致时区域和方块一致。Java 读回开、关各两份投影。全区块加载模拟，按钮信号维持 20 游戏刻，自动模式各播放两遍。《花之舞》2 路同刻启动，额外 0 刻，每遍 3,692 音。《Rush E》30 路同刻启动，额外 10 游戏刻，每遍 46,291 音。逐音核对触发刻、音色、音高通过。手动模式保留原入口与时序。回归见 `test/startWiring.test.ts` 和 `test/litematicElectrical.test.ts`。

- **交付核对（2026-12-19）**。`npm run check` 全部通过。下载网页内的源码包，用本地依赖重新构建，与公网 HTML 逐字节一致。360 px 视口下取消和声，95 音变为 35 音，旧播放停止。双后端无横向溢出。三页团队报告、单页离线包和《花之舞》本地体验包分别位于 `out/output/pdf/`、`out/MusicboxMC-web.zip` 和 `out/Flower-Dance-Java.zip`。
- **网页发布（2026-12-19）**。[官网](https://xingtuan.dpdns.org/)有两个在线入口，`/app/` 返回 HTTP 200，公网下载与本地构建 SHA-256 一致。`npm run deploy:web` 负责测试、备份、更新和源站校验。[运维说明](web.md) · [评估与推广](optimization-report.md)。
- **长曲验证（2026-12-19）**。网页版导出《花之舞》单主线横向分支，2,978 × 2 × 9 格，19,736 块。Java 读取通过，单入口仿真逐音匹配 3,692 音，末音第 4,860 游戏刻。网页默认设置完成《Rush E》46,291 音导出准备，30 个入口。
- **网页与桌面样曲（2026-12-19）**。网页离线导入、选轨、试听、切换布局、导出通过，Java 独立校验两种后端。桌面版开发环境的 28 项冒烟通过。

- **选轨与检查（2026-12-19，本地）**。保留显式 GM 0，隐藏文件未声明的钢琴名。红石与命令导出按实际移调和跳过数汇总超域音符。强制合并全曲改用两行总线时可定位首个超限和弦。`npx vitest run test/transpose.test.ts test/forcedMerge.test.ts test/warningText.test.ts test/litematicElectrical.test.ts test/warningCoverage.test.ts` 共 55 项通过。
- **检查页试听（2026-12-19，本地）**。红石和命令方块使用实际映射和触发时序，支持暂停、跳播、钢琴采样和返回移调。真实 Electron 已解码 Java 1.20.4 的 16 种采样，并验证播放进度和切页停止。
- **官网体验包（2026-12-19，本地）**。《红石序曲》含 95 音、两份单入口投影、MIDI 和资源包。回读两份投影后分别模拟点火，均在 230 刻内触发全部 95 音。屏蔽 GitHub API 后，桌面与 390 px 视口均能从本地官网直接下载体验包。源站使用 SSH agent 直连，返回 HTTP 200。
- **单轨折返（2026-12-19，本地原型）**。《Merry Christmas Mr. Lawrence》去掉注释牌后的石顶铺粉从 `2,536 × 3 × 3` 格折成 `1,364 × 3 × 8` 格，方块数 `9,085 → 9,097`。回读两份投影进行红石仿真，2,419 个音的触发刻、音色与音高一致。原型及生成脚本位于 `out/`。
- **产品与推广目标（2026-12-08）**。列出占地、听感、实机成品展示、公开样例和对外定位五项问题，每项都有验收条件。 [目标文档](product-goals.md)
- **手动移调（2026-12-19，本地）**。支持 ±48 半音、9 个快捷档和最少超域建议。红石与命令方块均已校验。《Merry Christmas Mr. Lawrence》开启扩展音域后升 1 个半音，超域音符从 12 个减至 1 个。回归入口为 `npx vitest run test/transpose.test.ts`。
- **红石布局（2026-12-07，已发布）**。横向分支和石顶铺粉均可选，检查页与导出使用同一选项。跨轨取电通过 `npx vitest run test/litematicElectrical.test.ts test/laneRide.test.ts` 验证。

## 已知问题

1. 正式红石布局仍按直线展开。单轨折返原型已通过全区块加载仿真，实机跟听和多轨折返待验证。
2. 检查页试听已可播放。录音对照、跟听距离与区块加载仍需在 Minecraft 实机验证。
3. 《红石序曲》的有声实录待录制，网页样例已上线，安卓真机导入和下载待验证。国内镜像的单文件限制与无登录下载待验证。
4. 基岩版暂不支持。先验证短曲在 Windows 和安卓上的导入、接线与节拍。其它限制见[已知问题](known-issues.md)。
5. 新版编辑器的 `verify:ui`、`verify:web` 及 `smoke` 部分定位器仍对应旧界面，上表 12 月 26 日的结果仅适用于旧版。迁移后需同步验证脚本并重跑。超过 1,800 音时悬停只预览附近布线，落笔后整曲重排。关闭前需手动保存工程。

## 待用户决定

1. **公开演示和国内镜像。** 倾向使用本地《红石序曲》录制并复现，Windows 整包选可免登录下载的镜像。
2. **场地验收基线。** 倾向先选一块已有存档中的实际场地，记录可用尺寸，比较直线布局和第一种占地方案。
3. **《花之舞》公开分发。** 倾向先核对乐谱来源、授权与视频版本，目前只在本地交付。
