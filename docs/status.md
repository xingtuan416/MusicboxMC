# 项目状态

更新于 2027-01-01。

## 一句话

`0.5.2` 已发布，Windows 安装版、便携版、离线网页版和官网版本一致，下一步是安卓真机和游戏内跟听验证。

## 位置

- **分支**　`main`。`package.json`、锁文件和关于页版本均为 `0.5.2`。变更见[更新日志](CHANGELOG.md)。
- **最新发布**　[v0.5.2](https://github.com/xingtuan416/MusicboxMC/releases/tag/v0.5.2) 指向 [`7f15eaf`](https://github.com/xingtuan416/MusicboxMC/commit/7f15eaf9964cb82ac198996a81d82a582345d8b2)，含 Windows x64 安装版、便携版、离线网页版、钢琴资源包和校验清单。
- **官网**　2027-01-01 [在线版](https://xingtuan.dpdns.org/app/) 返回 HTTP 200，页面版本为 `0.5.2`。源站 HTML 共 1,619,736 字节，SHA-256 为 `a1fbc92e5470ee69cd3fe6ad8e0471f34b2c1dae548ece6868fba604db9a6174`，与离线 ZIP 内的 `index.html` 一致。
- **回退**　`0.5.1` 已备份至 `/var/backups/musicboxmc-web/app-20270101T051711Z-AZQW6a`。备份 SHA-256 为 `59e0f41612744afef5707f2050f3142c9d1d71e1e56aa4bab376e9bf5f5f8a2e`，与替换前一致。见[回退方法](web.md#官网发布与回退)。
- **保留引用**　备份分支 `backup/before-ui-integration` 和标签 `backup-before-ui-integration` 均指向 `89b5575`，同时保留 `v0.1.0` 和后续发布标签。

## 质量闸门

本地结果来自 2027-01-01 的 Windows 工作区，使用 Node.js 26.13.1、npm 11.20.0、Electron 45.3.2、JDK 21 和 Edge。`npm run check` 包含下表前五项。

| 检查                         | 最近一次实测                                                                                                                                                                                                               |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run format:check`       | Prettier 通过。                                                                                                                                                                                                            |
| `npm run lint`               | ESLint 通过，无警告。                                                                                                                                                                                                      |
| `npm run typecheck`          | 源码和测试通过。                                                                                                                                                                                                           |
| `npm test`                   | 78 个文件、658 条用例全部通过。单跑 `npx vitest run test/repeaterEdit.test.ts` 也通过 4 条。                                                                                                                               |
| `npm run build`              | 桌面开发构建通过，`dist/` 共 211 个文件。                                                                                                                                                                                  |
| `npm run smoke`              | `MUSICBOXMC_SMOKE_EXE` 指向 `release/win-unpacked/MusicboxMC.exe`，默认沙箱验证 16 轨、346 音、工程保存和窗口关闭通过。                                                                                                    |
| `npm run verify:about`       | 版本、许可证、64 × 64 图标和快捷键面板通过，作者显示为 `xingtuan416`。                                                                                                                                                     |
| `npm run verify:ui`          | Studio 操作、桌面与窄屏布局、旋转和控件点击通过，生成 17 张截图。                                                                                                                                                          |
| `npm run verify:litematic`   | Java 独立读取 3 份投影通过，含两组中继器改档样例。                                                                                                                                                                         |
| `npm run resourcepack:check` | 包格式 22、5 个声音映射通过。                                                                                                                                                                                              |
| `npm run verify:web`         | 包含 `npm run build:web`，单页 1,619,736 字节。断网启动、21 个采样解码、16 种乐器试音、触控、工程重开、投影下载与 Java 读取通过。                                                                                          |
| `npm run deploy:web`         | 备份及源站校验通过。公网 HTTP 200，除 Cloudflare 统计脚本外与源站一致。                                                                                                                                                    |
| 官网样曲                     | Edge 通过本机代理载入 `0.5.2` 后断网，21 个采样解码、样曲下载和投影 Java 回读通过。                                                                                                                                        |
| 发布附件                     | `gh release view v0.5.2 --json assets` 的 5 项大小和 SHA-256 均与本机一致。                                                                                                                                                |
| `npm run dist`               | 安装版 122,243,534 字节，便携版 153,996,300 字节。ZIP 内 76 个文件与实测目录版一致。安装包未签名，未执行安装。                                                                                                             |
| GitHub CI                    | [发布提交的主分支检查](https://github.com/xingtuan416/MusicboxMC/actions/runs/53093165796)通过，含 Linux 与 Windows。[标签构建](https://github.com/xingtuan416/MusicboxMC/actions/runs/53093260750)另有 Windows 打包任务。 |

本机附件和发布说明位于 `out/publish-v0.5.2/`。用 PowerShell 的 `Get-FileHash -Algorithm SHA256` 可逐项对照 [SHA256SUMS.txt](https://github.com/xingtuan416/MusicboxMC/releases/download/v0.5.2/SHA256SUMS.txt)。

## 已完成

- **2027-01-01，0.5.2 发布。** GitHub Release 和官网已同步。网页源码包的 134 个文件均在发布提交中，含 21 个试听采样和 1 份内置样曲。
- **2027-01-01，文档与本地文件。** 中英文使用指南和截图已同步到共用编辑器。发布打包前，`dist/`、`release/` 和 `out/` 净减少 1,953 个文件，约 4.29 GiB。旧状态文档、日志、截图和历史候选包归入本机 `out/archive/2027-01-01/`。
- **2026-12-30，布线和编辑。** 快速切换布局只应用最终选择。中继器改档后按受控音符迁移时序，支线粘贴扣除各入口启动延迟，撤销、重开和导出回读保持一致。详见 `test/studioIntegrity.test.ts`、`test/thirdRoundFixes.test.ts` 和 `test/fourthRoundFixes.test.ts`。
- **2026-12-30，试听和检查。** 试听按当前工程或待应用配置的 TPS 换算，首段采样就绪后开始播放。导出等待本轮信号模拟，检查区分空线和未触发音符。桌面和网页共用 16 个原版与 5 个钢琴 MP3，构建校验采样与运行文件清单。
- **2026-12-29，工程和输入。** 未保存提醒覆盖网页刷新与桌面关闭。原 MIDI 变化后可保存工程，正式导出需重新导入。修改作者和试听偏好保留手工编辑。自绘线支持按取电关系预告并删除关联支线。见 `test/firstBatchFixes.test.ts` 和 `scripts/smoke-ipc.cjs`。
- **2026-12-27，发布和实验。** `0.5.1` 已提供双端电路编辑、空白创作和 `.musicbox` 互通。折返布局仅有本地原型，数据与验证脚本在 `out/bench-20261227/fold/`。同谱对照、试拍素材和评论调研保留在本机 `out/`。

## 已知问题

1. [旧提交的 Windows 检查](https://github.com/xingtuan416/MusicboxMC/actions/runs/52078610451)曾在 `test/repeaterEdit.test.ts` 期望「自动接线同步区」时读到「已撤销」。`0.5.2` 本机与主分支检查都通过。若再次出现，先核对重开工程后的模拟完成状态与右键提示更新时机。
2. 多条音轨共用一条主线时，单轨试听无法拆分手工编辑，界面标为「原轨试听」。混音、单轨和选段预排约 1 秒，切换钢琴试听后可停止并重新播放，立即听新音色。
3. 超过 1,800 音且无自绘线时，悬停只预览附近布线，落笔后整曲重排。含自绘线时使用全曲预览。长曲拖动、触控板和手机操作仍需用户试用。未保存提醒无法恢复意外退出前的草稿，请定期保存工程。
4. 正式布局沿直线展开。需在 Minecraft Java 版实测长曲跟听、区块加载和音色差异，安卓真机、Safari 和国内镜像也待验证。基岩版尚无输出。详见[已知问题](known-issues.md)。
5. Studio 与旧桌面 IPC 仍有两条生成路径。`scripts/smoke-ipc.cjs` 和 `test/songTasks.test.ts` 仍使用旧路径，整合前需保留文件读写与取消任务的回归覆盖。
6. 本机 Edge 自动化直连官网时超时，使用系统代理可完成导出，另一次连接中断。两次公网 HTTP 检查均返回 200。若用户也遇到加载问题，请在其他网络复查网站访问，并可临时使用[离线网页版](https://github.com/xingtuan416/MusicboxMC/releases/download/v0.5.2/MusicboxMC-0.5.2-web.zip)。

## 待用户决定

1. **演示与镜像。** 建议用《红石序曲》录制游戏原声，Windows 镜像优先选支持整包免登录下载和校验的服务。
2. **场地验收。** 建议固定一个实际存档和可用尺寸，比较直线与折返布局的占地、供电和跟听效果。
3. **《花之舞》分发。** 建议继续仅在本地使用，核实乐谱来源、授权和视频版本后再决定是否公开。
