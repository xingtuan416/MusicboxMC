# 项目状态

更新于 2027-01-01。

## 一句话

`0.5.2` 正在进行发布验证，范围包括 Windows 安装版、便携版和离线网页版。

## 位置

- **分支**　`main` 基于 `9b9707d`。`package.json` 和锁文件已升至 `0.5.2`，变更见[更新日志](CHANGELOG.md)。
- **最新发布**　[v0.5.1](https://github.com/xingtuan416/MusicboxMC/releases/tag/v0.5.1) 指向 `bd075cb`，含 Windows x64 安装版、便携版、离线网页版、钢琴资源包和校验清单。2027-01-01 查询 [在线版](https://xingtuan.dpdns.org/app/) 返回 HTTP 200，页面内嵌版本为 `0.5.1`。
- **上次部署**　2026-12-27 源站文件 1,118,957 字节，SHA-256 为 `59e0f41612744afef5707f2050f3142c9d1d71e1e56aa4bab376e9bf5f5f8a2e`。部署前备份在 `/var/backups/musicboxmc-web/app-20261227T075815Z-wfVZxb`。回退方法见[网页版说明](web.md#官网发布与回退)。
- **保留引用**　备份分支 `backup/before-ui-integration` 和标签 `backup-before-ui-integration` 均指向 `89b5575`，同时保留 `v0.1.0` 和后续发布标签。

## 质量闸门

本地结果来自 2027-01-01 的 Windows 工作区，使用 Node.js 26.13.1、npm 11.20.0、Electron 45.3.2、JDK 21 和 Edge。`npm run check` 包含下表前五项。

| 检查                         | 最近一次实测                                                                                                                                 |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run format:check`       | Prettier 通过。                                                                                                                              |
| `npm run lint`               | ESLint 通过，无警告。                                                                                                                        |
| `npm run typecheck`          | 源码和测试通过。                                                                                                                             |
| `npm test`                   | 78 个文件、658 条用例全部通过。单跑 `npx vitest run test/repeaterEdit.test.ts` 也通过 4 条。                                                 |
| `npm run build`              | 桌面开发构建通过，`dist/` 共 211 个文件。                                                                                                    |
| `npm run smoke`              | 开发版 Electron 通过，覆盖文件修订、另存为、工程保存、窗口关闭和采样解码。                                                                   |
| `npm run verify:about`       | 版本、许可证、64 × 64 图标和快捷键面板通过，作者显示为 `xingtuan416`。                                                                       |
| `npm run verify:ui`          | Studio 操作、桌面与窄屏布局、旋转和控件点击通过，生成 17 张截图。                                                                            |
| `npm run verify:litematic`   | Java 独立读取 3 份投影通过，含两组中继器改档样例。                                                                                           |
| `npm run resourcepack:check` | 包格式 22、5 个声音映射通过。                                                                                                                |
| `npm run verify:web`         | 包含 `npm run build:web`，单页 1,619,736 字节。断网启动、21 个采样解码、16 种乐器试音、触控、工程重开、投影下载与 Java 读取通过。            |
| 发布附件                     | `gh release view v0.5.1 --json assets` 的 5 项大小和 SHA-256 均与本机一致。                                                                  |
| Windows 成品                 | 旧目录版于 2026-12-29 通过成品冒烟。之后的编辑器修改仅验证开发版，当前没有新版安装包或便携包。                                               |
| GitHub CI                    | 2026-12-27 [`9b9707d`](https://github.com/xingtuan416/MusicboxMC/actions/runs/52078610451) 的 Linux 通过，Windows 中继器测试失败，打包跳过。 |

[发布提交 `bd075cb` 的 CI](https://github.com/xingtuan416/MusicboxMC/actions/runs/52077857168) 通过。未提交改动仅在本机验证。

本机发布文件在 `out/publish-v0.5.1/`，钢琴资源包在 `assets/`。用 PowerShell 的 `Get-FileHash -Algorithm SHA256` 可逐项对照发布附件和 `SHA256SUMS.txt`。

## 已完成

- **2027-01-01，0.5.2 发布验证。** `npm run check`、独立 Java 读取、资源包校验和离线网页检查均通过。网页源码包的 134 个文件均在提交清单中，含 21 个试听采样和 1 份内置样曲。
- **2027-01-01，文档与本地文件。** 中英文使用指南和截图已同步到共用编辑器，发布内容与[未发布变更](CHANGELOG.md#unreleased)分开记录。`dist/`、`release/` 和 `out/` 合计由 12,939 个文件减至 10,986 个，净减少 4.29 GiB。重复解压副本、旧目录版和测试缓存移至 Windows 回收站。旧状态文档、日志、截图和历史候选包归入本机 `out/archive/2027-01-01/`。
- **2026-12-30，布线和编辑。** 快速切换布局只应用最终选择。中继器改档后按受控音符迁移时序，支线粘贴扣除各入口启动延迟，撤销、重开和导出回读保持一致。详见 `test/studioIntegrity.test.ts`、`test/thirdRoundFixes.test.ts` 和 `test/fourthRoundFixes.test.ts`。
- **2026-12-30，试听和检查。** 试听按当前工程或待应用配置的 TPS 换算，首段采样就绪后开始播放。导出等待本轮信号模拟，检查区分空线和未触发音符。桌面和网页共用 16 个原版与 5 个钢琴 MP3，构建校验采样与运行文件清单。
- **2026-12-29，工程和输入。** 未保存提醒覆盖网页刷新与桌面关闭。原 MIDI 变化后可保存工程，正式导出需重新导入。修改作者和试听偏好保留手工编辑。自绘线支持按取电关系预告并删除关联支线。见 `test/firstBatchFixes.test.ts` 和 `scripts/smoke-ipc.cjs`。
- **2026-12-27，发布和实验。** `0.5.1` 已提供双端电路编辑、空白创作和 `.musicbox` 互通。折返布局仅有本地原型，数据与验证脚本在 `out/bench-20261227/fold/`。同谱对照、试拍素材和评论调研保留在本机 `out/`。

## 已知问题

1. 远端 Windows 在 `test/repeaterEdit.test.ts` 期望「自动接线同步区」时读到「已撤销」。本地未复现。后续可检查重开工程后是否等到了新工程的模拟结果，以及右键提示更新的时机。
2. 多条音轨共用一条主线时，单轨试听无法拆分手工编辑，界面标为「原轨试听」。混音、单轨和选段预排约 1 秒，切换钢琴试听后可停止并重新播放，立即听新音色。
3. 超过 1,800 音且无自绘线时，悬停只预览附近布线，落笔后整曲重排。含自绘线时使用全曲预览。长曲拖动、触控板和手机操作仍需用户试用。未保存提醒无法恢复意外退出前的草稿，请定期保存工程。
4. 正式布局沿直线展开。需在 Minecraft Java 版实测长曲跟听、区块加载和音色差异，安卓真机、Safari 和国内镜像也待验证。基岩版尚无输出。详见[已知问题](known-issues.md)。
5. Studio 与旧桌面 IPC 仍有两条生成路径。`scripts/smoke-ipc.cjs` 和 `test/songTasks.test.ts` 仍使用旧路径，整合前需保留文件读写与取消任务的回归覆盖。

## 待用户决定

1. **演示与镜像。** 建议用《红石序曲》录制游戏原声，Windows 镜像优先选支持整包免登录下载和校验的服务。
2. **场地验收。** 建议固定一个实际存档和可用尺寸，比较直线与折返布局的占地、供电和跟听效果。
3. **《花之舞》分发。** 建议继续仅在本地使用，核实乐谱来源、授权和视频版本后再决定是否公开。
