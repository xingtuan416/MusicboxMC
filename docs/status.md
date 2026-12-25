# 项目状态

更新于 2026-12-26。

## 一句话

`0.5.0` 已发布并同步至线上官网（[xingtuan.dpdns.org/app/](https://xingtuan.dpdns.org/app/)），提供自动接线、主线同步推进、导出前试听、±48 半音整曲移调、内置样曲与离线单页网页版。长曲区块加载仍需实机复验。

## 位置

| 项目       | 当前值                                                                                                                                             |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 公布版本   | [v0.5.0](https://github.com/xingtuan416/MusicboxMC/releases/tag/v0.5.0)，标签指向 `662033c`，附 Windows x64 安装版、便携版、离线网页版和钢琴资源包 |
| 线上官网   | [xingtuan.dpdns.org/app/](https://xingtuan.dpdns.org/app/) 已同步 `0.5.0`（源站 SHA-256 `dff9f202...`，704,634 字节）                              |
| 开发分支   | 本地与 GitHub 默认分支均为 `main`                                                                                                                  |
| 本地工作区 | 干净，全部 `0.5.0` 代码与文档已纳入版本控制                                                                                                        |
| 保留引用   | 备份分支 `backup/before-ui-integration` 与标签 `backup-before-ui-integration` 均指向 `89b5575`，同时保留发布标签 `v0.1.0`                          |

## 质量闸门

| 检查                                                   | 最近一次实测                                                                                                                                                                                                            |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm test`                                             | 2026-12-26，64 个文件、531 个用例通过。                                                                                                                                                                                 |
| `npm run lint`                                         | 2026-12-26，ESLint 通过。                                                                                                                                                                                               |
| `npm run typecheck`                                    | 2026-12-26，源码与测试通过。                                                                                                                                                                                            |
| `npm run build`                                        | 2026-12-26，Windows 编译和资源复制通过。                                                                                                                                                                                |
| `npm run format:check`                                 | 2026-12-26，Prettier 通过。                                                                                                                                                                                             |
| `npm run smoke -- test/fixtures/happy-birthday-16.mid` | 2026-12-26，28 项通过，覆盖真实 Electron、采样解码、IPC 检查、自动接线导出（5,541 块）与样曲快速检查。                                                                                                                  |
| `npm run verify:ui`                                    | 2026-12-26，全流程通过，覆盖自动接线完成页提示、手动移调、试听与导出，无控制台报错、无溢出。                                                                                                                            |
| `npm run verify:litematic`                             | 2026-12-26，Java 校验器通过。                                                                                                                                                                                           |
| `npm run resourcepack:check`                           | 2026-12-26，包格式 22，五个音符盒声音映射通过。                                                                                                                                                                         |
| `npm run verify:about`                                 | 2026-12-26，真实 Electron 图标（1063×1063）、版本 `0.5.0`、作者和 GPL-3.0-only 许可证通过。                                                                                                                             |
| Windows 成品                                           | 2026-12-26，`npm run dist -- --config.directories.output=out/publish-v0.5.0` 通过；成品 EXE 与原版 Electron SHA-256 一致（`7ae7a765...`），默认沙箱通过 29 项 `npm run smoke`（`0.5.0`，16 轨 / 346 音，5,541 块）。    |
| `npm run verify:web`                                   | 2026-12-26，本地 Edge 离线开关、恢复推荐、手机宽度、红石与命令文件 Java 校验通过（`out/web/index.html` 704,634 字节）。                                                                                                 |
| `npm run deploy:web`                                   | 2026-12-26，已同步至 `https://xingtuan.dpdns.org/app/`，旧页备份为 `/var/backups/musicboxmc-web/app-20261225T171200Z-RSkdfv`，源站 SHA-256 `dff9f202...` 校验通过，公网返回 HTTP 200 且正文一致（仅边缘附加统计脚本）。 |
| CI                                                     | 发布提交 `662033c` 的 [main](https://github.com/xingtuan416/MusicboxMC/actions/runs/51817872375) 与 [v0.5.0](https://github.com/xingtuan416/MusicboxMC/actions/runs/51817885700) 均通过。                               |

## 已完成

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

## 待用户决定

1. **公开演示和国内镜像。** 倾向使用本地《红石序曲》录制并复现，Windows 整包选可免登录下载的镜像。
2. **场地验收基线。** 倾向先选一块已有存档中的实际场地，记录可用尺寸，比较直线布局和第一种占地方案。
3. **《花之舞》公开分发。** 倾向先核对乐谱来源、授权与视频版本，目前只在本地交付。
