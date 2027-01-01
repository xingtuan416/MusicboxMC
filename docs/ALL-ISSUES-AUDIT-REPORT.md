# MusicboxMC 全量体验与代码审查报告（v0.5.1 / 2026-12-28）

> **审查范围**：面向 C 端普通玩家的全链路体验（新手入门、电路编辑器实操、游戏内实装与听感、跨端与移动端、无头 Edge 桌面 1366×768 与手机 390×844 实机截图验看）以及全仓代码实现审查（构建打包、资源与依赖、主进程 IPC、文件读写与校验、核心布局与模拟引擎、音频与 MIDI 解析、前端 Studio 状态与渲染、命令方块与 Litematic 序列化）。
>
> **状态说明**：本报告同时记录了 `v0.5.1`（提交 `bd075cb`）与 2026-12-28 当前工作区未提交音频改动（`assets/note-blocks/`、`samples.js`、`stb-vorbis`、`out/web/index.html` 1.44 MB）的实测事实，涉及工作区差异处均已标注。
>
> **音频更新（2026-12-28）**　下文涉及 Ogg 试听、`stb-vorbis` 和网页大小的工作区数据保留审查时的快照。后续本地版已改用 [21 个内置 MP3](../assets/audition/)，移除额外解码器和游戏目录读取逻辑。游戏用钢琴资源包仍为 Ogg。

---

## 核心结论速览

1. **C 端最大的问题**：软件内试听体验与真实《我的世界》游戏实装播放存在严重断层。普通 2–4 分钟歌曲导出后，玩家在真实存档中同时面临**纯直线超长占地放不下、信号变速跟不上、区块卸载直接断歌、三维听距静音、仅支持 Java `.litematic` 且缺失 Litematica 关键粘贴步骤，以及软件理想试听与游戏实听差距过大**三层叠加障碍。
2. **数据与编辑最致命的风险**：关闭桌面窗口或刷新网页无任何未保存提醒；「音轨与设置」修改任意一项（含作者名和仅影响试听的开关）即不可逆清空全部手工编辑与撤销栈；内存已有完整 MIDI 快照，却反复查盘并在原 MIDI 变动时连保存 `.musicbox` 工程也一起锁死；自绘红石线没有删除入口且重开工程后永久固定在绝对坐标。
3. **移动端现状**：`verify-web.cjs` 仅在末尾缩屏查无横向溢出，未执行任何触控交互。390×844 实机测试表明手机端电路编辑器缺失双指捏合缩放、缺失长按右键替代、画布仅剩 295px 高、底部面板无法收起、「调整音符盒」按钮掉出首屏、25 个琴键挤在 257px 宽内，实质不可用。
4. **打包、架构与计算浪费**：
   - Windows 成品 `app.asar` 载荷（6.01 MB）中 **84.4%（5.07 MB）是无用文件**（2.72 MB 幽灵 Rollup 二进制 + 2.09 MB 两份 1063×1063 图标 + 332 KB 已废弃旧前端 + 开发脚本）。
   - 网页单文件 `out/web/index.html`（HEAD 1.12 MB，当前工作区 1.44 MB）把含 239 KB `package-lock.json` 和全部音频的源码压缩包 Base64（623 KB，占 43.3%）塞进 HTML，钢琴音频重复塞 3 遍、原版音频重复塞 2 遍，且首屏同步全量解码。
   - 桌面前端已改走浏览器 Web Worker，主进程完整维护的 `SongTasks`、`worker_threads` 与 9 个 IPC 通道在界面中调用数为 0。
   - 编辑、预览、混音、打开工程、智能选路与命令方块存在大量多倍全量重算（2–10 遍完整布线）、千万级无效循环与千万级临时对象/BigInt 分配。

---

## 目录

- [一、C 端最大的问题：导出到真实《我的世界》播放的衔接全面受阻](#一c-端最大的问题导出到真实我的世界播放的衔接全面受阻)
- [二、新手入门全流程与文案认知问题](#二新手入门全流程与文案认知问题)
- [三、电路编辑器实操、创作体验与数据安全问题](#三电路编辑器实操创作体验与数据安全问题)
- [四、移动端与触控端实测问题](#四移动端与触控端实测问题)
- [五、无头浏览器实机截图验看清单（桌面 1366×768 & 手机 390×844）](#五无头浏览器实机截图验看清单桌面-1366768--手机-390844)
- [六、打包体积、资源重复、僵尸架构与文件校验反模式](#六打包体积资源重复僵尸架构与文件校验反模式)
- [七、音频、采样、MIDI 解析与乐器映射反模式](#七音频采样midi-解析与乐器映射反模式)
- [八、核心管线、红石布局、模拟器、命令方块与 Litematic 底层反模式](#八核心管线红石布局模拟器命令方块与-litematic-底层反模式)
- [九、前端 Studio 状态管理、Worker 通信、画布渲染与 CSS/DOM 反模式](#九前端-studio-状态管理worker-通信画布渲染与-cssdom-反模式)
- [十、按收益排序的修复与清理路线图](#十按收益排序的修复与清理路线图)

---

## 一、C 端最大的问题：导出到真实《我的世界》播放的衔接全面受阻

### 1.1 纯直线 `+X` 展开撞上真实游戏物理极限（放不下、跟不上、会断歌、听不全）

- **纯直线无限延伸，正式版无折返、无叠层、无跟听载具**
  - 代码位置：[src/core/layout/track.ts](../src/core/layout/track.ts)（L253、L339–370）、[src/core/layout/forced.ts](../src/core/layout/forced.ts)（L181–300）、[src/core/layout/model.ts](../src/core/layout/model.ts)（L106–143）、[docs/status.md](status.md)（L90）。
  - 实测体量（[docs/optimization-report.md](optimization-report.md) L50–58）：
    - 《花之舞》（3,692 音，末音 4,860 刻 = 243 秒）：默认 `2,513 × 3 × 10` 格（**157 个区块长**），单入口横向分支 `2,978 × 2 × 9` 格（**186 个区块长**）。
    - 《Rush E》（46,291 音）：默认 `5,005 × 3 × 136` 格（**313 个区块长 × 8.5 个区块宽**，381,575 方块）。
  - Litematica 无法向未加载区块直接粘贴；要贴出 157–313 个区块长的结构，玩家必须先清理数百区块地形（或高空粘贴，但会触发下方沙子掉落缺陷），再边飞边贴。

- **红石前沿推进速度在 2.5 格/秒至 130+ 格/秒间剧烈跳变，玩家根本追不上**
  - 告示牌（[src/core/layout/annotation.ts](../src/core/layout/annotation.ts) L153–156 写 `'沿主线走', '向东收听'`）与引导文案（[src/renderer/studio/help.js](../src/renderer/studio/help.js) L18 写“跟着亮起的红石走”）均假定玩家步行跟随，全项目不生成矿车轨道、冰道或玩家同步装置。
  - 真实物理速度对比（基于 [src/core/layout/model.ts](../src/core/layout/model.ts) L26、L29、L68、L90、L127–169）：
    - Minecraft 玩家速度：走路 **4.32 格/秒**、疾跑 **5.61 格/秒**、矿车上限 **8.0 格/秒**、创造平飞 **10.89 格/秒**、创造疾跑飞 **21.78 格/秒**。
    - 本引擎前沿速度：4 档中继器休止段 `1 格 / 0.4s` = **2.5 格/秒**；密集单音 `2 格 / 0.1s` = **20 格/秒**；石顶铺粉 24 音大和弦（占 `1 + ceil(24/2) = 13` 格）按 0.2s 间隔连发即 **65 格/秒**、按 0.1s 间隔可达 **130 格/秒**；补齐红石粉（`WIRE_STRENGTH = 15`）耗时 **0 游戏刻**，瞬间前移 15 格。
    - 仅按全曲平均速度算，《花之舞》单入口版为 **12.26 格/秒**（超过走路、疾跑、矿车和创造平飞），《Rush E》约 **33 格/秒**（超过创造疾跑飞）。

- **区块卸载直接导致哑火或各轨永久错拍**
  - 原版默认模拟距离（`simulation-distance`）为 8–12 区块（半径 128–192 格；大量多人服/Realms 为 6–10 区块 = 96–160 格）。
  - [src/core/sim/redstone.ts](../src/core/sim/redstone.ts)（L281–285、L314–319）与 [docs/redstone-model.md](redstone-model.md)（L213）证实：信号触及未加载区块边界后中继器冻结、红石粉停传。乐段冲刺 65–130 格/秒时玩家稍慢数秒信号即冻死；玩家飞太快时，受 `SPATIAL_DRIFT`（[src/core/layout/track.ts](../src/core/layout/track.ts) L322–331）影响落在身后的轨道卸载后重加载即彻底错拍。

- **听距判定只算 1D Z 轴偏移，忽略 3D 球面 48 格截断与线性音量衰减**
  - 代码位置：[src/core/layout/hearing.ts](../src/core/layout/hearing.ts)（L24–44）仅算 `Math.abs(placement.pos.z - playerZ)`，[src/main/smartSelection.ts](../src/main/smartSelection.ts)（L7）拿该一维值与 `SMART_RADIUS.audible = 48` 对比。
  - 后果：Java 版音符盒实际可听半径为 3D 欧氏距离 48 格（`volume = 3.0F → 16 × 3 = 48`）且随距离线性衰减。宽 136 格（半径约 68 格）的曲目两侧最外 20 格轨道从第一拍就被游戏静音；即便 `Δz = 40` 格“合格”，留给 X 轴的可听距离仅剩 $\sqrt{48^2 - 40^2} = 26.5$ 格，叠加 `ALIGN_TOLERANCE_CELLS = 12`（[model.ts](../src/core/layout/model.ts) L60）、石顶铺粉和弦长度（最长 15 格）与跟听误差，大批音符被削弱或听不见。同时 [smartSelection.ts](../src/main/smartSelection.ts)（L57–61）对纯竖琴/单乐器曲不尝试 `same`/`force` 合并，触发 `SMART_HEARING_UNREACHED`（[pipeline.ts](../src/main/pipeline.ts) L788–794、L843–851）仍照常放行。

- **悬空粘贴红石投影时，军鼓底座沙子坠落导致全曲军鼓静默变竖琴**
  - 代码位置：[src/core/palette/instruments.ts](../src/core/palette/instruments.ts)（L75，`snare` 底座为 `minecraft:sand`）、[src/core/layout/track.ts](../src/core/layout/track.ts)（L238–246）、[src/core/layout/forced.ts](../src/core/layout/forced.ts)（L192–194）、[src/core/layout/index.ts](../src/core/layout/index.ts)（L48，`floorY = 0`）。
  - `floorY - 1` 无托底支撑方块；玩家为避免推平上百区块地形选择高空粘贴时，所有沙子立即受重力掉落，音符盒下方变成空气，所有军鼓在下一次更新后退化为竖琴。

### 1.2 单一平台导出生态 + 进游戏粘贴指引严重断层

- **仅输出 Java 1.20.4 `.litematic`，挡住基岩版、无 Mod 原版与服务器主流工作流**
  - 代码位置：[src/core/litematic/serialize.ts](../src/core/litematic/serialize.ts)（L28–29，`MC_1_20_4_DATA_VERSION = 3700`、`LITEMATIC_VERSION_1_20_4 = 6`）、[src/main/outputPaths.ts](../src/main/outputPaths.ts)（L86–90）、[src/main/studioFiles.ts](../src/main/studioFiles.ts)（L27–29）、[src/renderer/studio/files.js](../src/renderer/studio/files.js)（L132–135）。
  - 全仓无 `.mcstructure`（基岩版）、无 `.schem`（WorldEdit/FAWE 多人服主流格式）、无 `.nbt`（原版结构方块）、无 `.mcfunction`/数据包（命令方块后端原本最适合直接导出无需模组、不占空间、不依赖区块加载、不怕旋转的原版数据包）。
  - **首屏隐藏了平台提示**：唯一标明 `Minecraft Java 版 · .litematic` 的 `<footer>`（[src/renderer/index.html](../src/renderer/index.html) L648）在快速模式首屏被 [src/renderer/styles.css](../src/renderer/styles.css)（L42–46，`body.quick footer { display: none !important; }`）隐藏，不兼容平台的玩家选曲、调轨、导出完才发现玩不了。

- **旧版新手引导在重构时丢失，Litematica 最难的粘贴与启动步骤被一笔带过**
  - 核查 [scripts/build-web.mjs](../scripts/build-web.mjs)（L13、L60–76）与 [scripts/copy-assets.mjs](../scripts/copy-assets.mjs)（L102–104）：桌面版和网页版现已共用 `src/renderer/`，而旧版 `web/index.html`、`web/app.js`、`src/renderer/resourcepack.js` 中曾写过的关键引导（不装资源包的听感后果、放入 `resourcepacks`、切回原版须关闭资源包、`/tick rate` 指令、暂不支持基岩版、按钮相对坐标、命令方块 `Start / Restart`）在迁移后丢失。
  - 现行导出完成弹窗 `#steps`（[src/renderer/index.html](../src/renderer/index.html) L835–853）与 [src/renderer/studio/help.js](../src/renderer/studio/help.js)（L5–21）缺失以下关键信息：
    1. 未说明 Litematica 依赖 Fabric/NeoForge + MaLiLib，未教如何通过 PCL2/HMCL 或游戏内快速定位/新建 `schematics` 文件夹。
    2. 创造模式粘贴只写“或在有权限的创造世界里粘贴”，漏掉了新手最常卡死的三步：**手持木棍 → 切换工具模式到「在世界中粘贴原理图」→ 打开 `M+C` 热键设置给默认未绑定的 `executeOperation` 绑定按键并触发**。
    3. 未标明金块启动按钮的相对坐标/位于哪一端，未提醒音符盒上方必须留空气（贴进草丛/树冠直接静音）。
    4. 修改 `baseTps`（非 20）后忘记提醒执行 `/tick rate <tps>`。
    5. 命令方块模式不提供可一键复制的 `/gamerule maxCommandChainLength ...` 指令，也漏写了按哪块按钮（`Start / Restart`）启动。
    6. 扩展钢琴提示 `#stepPack`（[index.html](../src/renderer/index.html) L853）只是一行纯文本，现场没有下载/保存资源包按钮，也没说明放进 `resourcepacks`。

### 1.3 软件理想试听与游戏实听严重割裂，音乐保真度多环节折损

- **试听环境与真实游戏差异大**
  - **HEAD 版本**：网页版完全走 [synthesis.js（0.5.1）](https://github.com/xingtuan416/MusicboxMC/blob/bd075cb/src/renderer/studio/synthesis.js) 3–5 次正弦谐波 + 白噪声近似合成；内嵌钢琴采样是 Ogg Vorbis，iOS/macOS Safari `decodeAudioData` 静默失败；桌面版仅自动扫 `%APPDATA%\.minecraft\assets` 和 `C:\minecraft\.minecraft\assets`（[src/main/index.ts](../src/main/index.ts) L206–217），覆不到国内常见启动器独立目录且无手选目录入口；在线下载直连 `resources.download.minecraft.net` 仅 3.5 秒超时且 `redirect: 'error'`（[auditionSamples.ts（0.5.1）](https://github.com/xingtuan416/MusicboxMC/blob/bd075cb/src/main/auditionSamples.ts) L56–68），国内无代理极易回退合成音。
  - **双端均缺失物理仿真**：试听将全部音符置于距离 0 处等音量播放，无 48 格距离衰减、无 OpenAL 声道上限、统一经过 `DynamicsCompressorNode` 压缩防爆音；软件里是母带压缩后的零距离混音，进游戏后面临距离衰减、声道抢占与区块卸载。

- **10Hz 红石双重舍入导致 ±75 ms 节拍抖动**
  - [src/core/tempo/tick.ts](../src/core/tempo/tick.ts)（L12–28，`MAX_LAYOUT_ERROR_MS = MS_PER_TICK * 1.5 = 75ms`）与 [src/core/layout/model.ts](../src/core/layout/model.ts)（L48–50）：MIDI 时间先四舍五入到 20Hz 游戏刻（±25ms），再四舍五入到 10Hz 红石刻（±50ms），误差可叠加至 ±75ms。120–180 BPM 的十六分音符（83–125ms）与三连音（111–167ms）落进同一红石刻后会被 [src/core/layout/groups.ts](../src/core/layout/groups.ts)（L201–212）压成同时发声的和弦。

- **无力度、无延音，且主旋律居中位易被高力度鼓轨抢走**
  - [src/core/midi/parse.ts](../src/core/midi/parse.ts)（L53–59）解析了 `velocity` 与 `durationSec`，但 [src/core/layout/index.ts](../src/core/layout/index.ts)（L524–533）与 [src/core/command/schedule.ts](../src/core/command/schedule.ts)（L185–190）全部丢弃，红石音符盒与命令方块（[commands.ts](../src/core/command/commands.ts) L55 音量写死 `1`）全按固定音量发声。
  - 唯一突出主旋律的机制是把主轨排在 `z = 0`。但 [src/core/arrangement/prominence.ts](../src/core/arrangement/prominence.ts)（L24、L87、L99–107）排序只看 `meanVelocity`（平局看 `noteCount`）且不排除通道 9 打击乐，导致 110–127 力度的鼓轨或重低音和弦占据中心位，把主旋律挤到外侧变小声（甚至 1 个力度 127 的鼓点轨比 5000 音平均力度 95 的主旋律更靠前，且因 [laneSharing.ts](../src/core/arrangement/laneSharing.ts) L96 豁免 `leadIndex` 而禁止稀疏合并）。

- **47 种 GM 音色堆进 `bit` 方波 + 扩展模式音色替换 + 超域八度折返 + 通道 9 鼓组全锁 `note = 0`**
  - [src/core/palette/instrumentMap.ts](../src/core/palette/instrumentMap.ts)（L11–140）：128 种 GM 音色中有约 47 种（弦乐、合唱、管乐、萨克斯、管风琴、失真吉他、合成主音/Pad）全部映射为尖锐的 `bit`（绿宝石 8-bit 方波）。
  - [src/core/palette/assignment.ts](../src/core/palette/assignment.ts)（L36–41）：扩展钢琴模式下，原生 `flute` 被硬换成 `bit`、`guitar` 变 `banjo`、`bass` 变 `didgeridoo`、`bell` 变 `chime`。
  - [src/core/palette/instrumentPitch.ts](../src/core/palette/instrumentPitch.ts)（L43–76、L116–123）：单乐器仅 24 半音，剩余超界音默认强行折叠 12 半音，高潮上行旋律会突然下坠一个八度。
  - [src/core/palette/instrumentPitch.ts](../src/core/palette/instrumentPitch.ts)（L99、L104–106、L137–150）与 [src/core/command/schedule.ts](../src/core/command/schedule.ts)（L74–78）：通道 9 的全部 47 种打击乐（含牛铃、哨音、三角铁和高/中/低通鼓）全写死 `note = 0`（对应命令 `pitch = 0.5`），在 Java 1.20.4 中以 **0.5 倍速低一个完整八度**播放（原速为 `note = 12`），踩镲、军鼓发闷，通鼓过门全变成同一低音。与试听板 [src/renderer/studio/pads.js](../src/renderer/studio/pads.js)（L15、L38，默认 `padPitch = 12` 即 1.0×）及画布显示（[ui.js](../src/renderer/studio/ui.js) L58–62 全部标成 `F♯3`）也自相矛盾。

- **钢琴资源包锁定 `pack_format: 22` 且缺少副作用警示**
  - `assets/musicboxmc-piano-pack-1.20.4.zip` 内 `pack.mcmeta` 为 `"pack_format": 22, "supported_formats": [5, 22]`（[scripts/check-piano-pack.mjs](../scripts/check-piano-pack.mjs) L121 锁死格式 22），不含 1.21.2+ 铜制小号乐器（[docs/known-issues.md](known-issues.md) L33）。1.20.5–1.21.x 主流玩家放入资源包界面直接吃红色不兼容警告。
  - 全界面从未向新手说明：不装资源包在扩展模式下会让钢琴曲跨八度突变成贝斯/吉他/长笛/铃铛；装上资源包会覆盖原版 5 种声音事件，再放普通多乐器曲必须手动关闭。

- **生存建造材料昂贵 + 硬上限无内置分曲导出**
  - 扩展模式与 47 种 `bit` 音色大量消耗金块、绿宝石块、铁块、蓝冰、荧石（[instruments.ts](../src/core/palette/instruments.ts) L57–146）。
  - 强制合并模式中，全曲只要有 1 个和弦超过 `compactLimit = min(2*dMax+1, 27)`（默认 27 音），[forced.ts](../src/core/layout/forced.ts)（L114–131）就把整首曲子数千个单音组全部降级为双行分段总线，宽度与体积成倍增长，超过 `mainRun > 13` 直接拒生；普通长曲触及 `MAX_LAYOUT_BLOCKS = 1_000_000`（[model.ts](../src/core/layout/model.ts) L45）或 `MAX_LITEMATIC_VOLUME = 8_000_000`（[serialize.ts](../src/core/litematic/serialize.ts) L32）时只报错让玩家自行分段（[messages.ts](../src/main/messages.ts) L66、L84），软件无内置切段导出能力。

---

## 二、新手入门全流程与文案认知问题

### 2.1 四重音频概念错位与「智能推荐」逻辑 Bug

- **「智能推荐」试听音色错位**：[src/renderer/studio/mixer.js](../src/renderer/studio/mixer.js)（L252、L362–365）写死 `studio.draft.sample = (el.value === 'extended')`。当用户选 `智能推荐` (`auto`) 且后台实际启用了扩展钢琴（[pipeline.ts](../src/main/pipeline.ts) L957–961，`d.pack === true`）时，`sample` 仍为 `false`，弹窗试听直接播放五乐器分裂声。
- 反之，用户在默认 `原版乐器` 下勾选顶部 `[ ] 钢琴采样`（[index.html](../src/renderer/index.html) L699–701），[audio.js](../src/renderer/studio/audio.js)（L55）会把所有 `harp/bass/bell/flute/guitar` 轨全部播成钢琴声，误导用户以为导出即是钢琴。
- 卡片上的 `需资源包`（[index.html](../src/renderer/index.html) L214）是不可点击的 `<span>`，设置页仅写“可选，仅用于扩展钢琴音域”。

### 2.2 默认模式下点「整体移调 `±12`」看似失灵

- [src/renderer/index.html](../src/renderer/index.html)（L681–690）提供 `-12 / -1 / +1 / +12 半音` 按钮，无任何 `?` 说明。
- [src/main/pipeline.ts](../src/main/pipeline.ts)（L940–949）先移调再调 [src/core/palette/instrumentPitch.ts](../src/core/palette/instrumentPitch.ts)（L44–76）的 `chooseOctaveOffset` 为固定乐器自动选整八度偏移。在默认 `原版乐器` 模式下点击 `+12` 或 `-12`，自动八度适配会立刻反向抵消这 12 个半音，超域音符数与试听音高纹丝不动（仅轨道小字 `+1 八度` 变 `+2 八度`，[mixer.js](../src/renderer/studio/mixer.js) L206–210），用户易误判按钮坏了。

### 2.3 首屏与命令方块模式缺失音量/静音/倍速/循环，进编辑器后 `?` 与 `♫ 试音` 消失

- `#mute`、`#volume`、`#speed`、`#loop` 全部在 `<main> -> .transport` 中（[index.html](../src/renderer/index.html) L432–444），而 `body.quick` 将整个 `<main>` 设为 `display: none !important`（[styles.css](../src/renderer/styles.css) L42–46）。
- 切换到命令方块后端后，[files.js](../src/renderer/studio/files.js)（L41）隐藏「查看和编辑电路」、[circuit.js](../src/renderer/studio/circuit.js)（L187）强制退回快速模式，用户彻底无处调音量；`♫ 试音` 与 `#mixer` 单轨试听也无音量滑块。
- 进入电路编辑器后，[styles.css](../src/renderer/styles.css)（L1856、L1871）隐藏了顶栏的 `#trySounds` 和 `#helpToggle`，无法在画布内直接回看“在游戏里播放”说明。

### 2.4 导出检查页引导跳错标签页 + 重复告警

- 当超域音符被跳过（`dropped > 0`）时，[src/renderer/studio/review.js](../src/renderer/studio/review.js)（L199–203）明文提示 `在「生成设置」里把超出音域改为「按八度移回」`。但用户点击紧邻的「调整设置」按钮时，[review.js](../src/renderer/studio/review.js)（L218）执行 `openMix(studio.model.outside > 0 ? false : true)`，因 `outside > 0` 反而打开了 **`音轨与乐器` Tab**。
- [review.js](../src/renderer/studio/review.js)（L185–194）把 `OUT_OF_RANGE` 收进「查看技术细节」，却漏收同源的 `INSTRUMENT_RANGE_OVERFLOW`，导致弹窗同时显示白话提醒与重复黄框。

### 2.5 高频功能藏在二级页，低频或破坏性工程开关摆在一级位置

- **高频藏深**：一键 `生成预设`（原版多乐器 / 智能推荐 / 钢琴演奏 / 紧凑布局 / 分轨展示，[index.html](../src/renderer/index.html) L714–724）藏在 `#mixer` 的第二个标签页 `#prefPane`。
- **低频前置**：`基准 TPS`（[index.html](../src/renderer/index.html) L805）、`投影作者`（L809）、`自动接线`（L746，关闭后还会直接关闭信号模拟，[signals.js](../src/renderer/studio/signals.js) L35）摆在一级区域；编辑器右侧栏将 `布线方式（石顶铺粉/横向分支）` 设成常驻一级区块（L529–535），极易误点触发整曲重排。

### 2.6 术语泄漏、过时建议、前后叫法矛盾与三概念混淆

- **工程术语直接暴露**：界面充斥 `石顶铺粉`、`横向分支`（仓库里的 `layout-images/{conveyor,lateral}.png` 未接入界面）、`稀疏轨道共享线路`、`稀疏轨阈值`、`允许借道取电`、`最大分支距离`（`dMax` 提示 [mixer.js](../src/renderer/studio/mixer.js) L333 只提横向分支，默认却是石顶铺粉）、`命令链预算`（[index.html](../src/renderer/index.html) L768–791）。
- **警告与报错工程化且含过时指引**：[src/renderer/warningText.js](../src/renderer/warningText.js) 直接输出 `量化音群`、`红石刻`/`游戏刻`混用、`超过 Z 向阈值 48 格`、`几何安全的布局`、`GM 1 鼓音表（35–81）`、`方块实体 NBT`、`maxCommandChainLength`；L68 仍写过时指引 `需要别的音色时，把轨道名改成乐器名即可`（实际可在界面下拉框直接改）。[src/renderer/studio/repeaters.js](../src/renderer/studio/repeaters.js)（L19–26）与 [src/main/messages.ts](../src/main/messages.ts)（L28–100）直接透出 `借道取电桥接中继器`、`SMPTE / PPQ`、`Modified UTF-8`、`BlockStatePalette`。
- **同概念前后叫法打架**：UI 叫 `全曲一条主线` vs 警告/报错叫 `强制合并`；UI 叫 `扩展钢琴音域` vs 警告叫 `扩展竖琴音域`；UI 叫 `按八度移回 / 取最近音高` vs 警告叫 `提示并八度移调 / 改用最近可用音`。
- **桌面与网页文案未分端 + 文件名不统一**：[mixer.js](../src/renderer/studio/mixer.js)（L329）在桌面版也写“仅影响网页试听音色”；[index.html](../src/renderer/index.html)（L836–838）在桌面版也写“把下载的 .litematic 放进”；资源包文件名混用 `musicboxmc-piano-pack-1.20.4.zip`（L92–93）与 `MusicboxMC-piano.zip`（L892–893、L911–912）。
- **「乐谱 / 工程 / 投影」三套未解释概念并列首屏**：[index.html](../src/renderer/index.html)（L171–177、L224–233）同时出现「选择乐谱」「打开工程 / 保存工程」「导出投影」，无说明区分 `.musicbox` 与 `.litematic`，新手易把 `.musicbox` 放进游戏 `schematics`。
- **非 MP3 误选防呆覆盖窄 + 弹窗期拖放被静默吞掉**：[index.html](../src/renderer/index.html)（L55）与 [files.js](../src/renderer/studio/files.js)（L49–58）只给 `.mp3` 弹出带搜谱指引的友好提示，`.flac/.wav/.m4a/.ogg/.ncm/.nbs/.litematic` 只给生硬提示（且漏提 `.musicbox`）；混音器弹窗打开时拖放文件被 `if (mixer.open) return;` 直接忽略。

---

## 三、电路编辑器实操、创作体验与数据安全问题

### 3.1 数据安全三重缺陷（零关闭拦截 + 改任意设置清空编辑 + 原 MIDI 变动锁死保存）

1. **关闭窗口 / 刷新页面零未保存拦截**：[documents.js](../src/renderer/studio/documents.js)（L26–37）实现了 `unsaved()`，但仅在打开新文件（[files.js](../src/renderer/studio/files.js) L57）和新建空白谱（[sketch.js](../src/renderer/studio/sketch.js) L61）调用。全仓无 `beforeunload` 监听；桌面关闭按钮（[shell.js](../src/renderer/studio/shell.js) L88 → [index.ts](../src/main/index.ts) L520–531）直接 `win.close()`，`BrowserWindow` 未监听 `close`；无自动保存草稿；桌面每次 `Ctrl+S` 都弹“另存为”而非原地保存（[index.ts](../src/main/index.ts) L244–268）；主进程异常（[fatal.ts](../src/main/fatal.ts) L9–22）直接弹英文堆栈并 `app.exit(1)`。
2. **「音轨与设置」点「应用」不可逆清空全部手工编辑与撤销栈**：[mixer.js](../src/renderer/studio/mixer.js)（L415–434）与 [circuit.js](../src/renderer/studio/circuit.js)（L34–42）直接用原始 MIDI 重算结果覆盖 `studio.model` 并清空 `edit`、`repeaterEdits`、`customWires` 和 `past/future` 历史栈——哪怕用户只改了「投影作者名」、开了注释牌或勾了「钢琴采样」。确认框还混用了阻塞线程的原生 `window.confirm`（[mixer.js](../src/renderer/studio/mixer.js) L424）。
3. **原 MIDI 磁盘校验锁死内存中已完成的编辑**：导入时 [platform.js](../src/renderer/studio/platform.js)（L31–33）已将全部 MIDI 字节读入内存，但 `verifySource()`（L38–46）与 [sourceRevision.ts](../src/main/sourceRevision.ts)（L10）在继续编辑（[history.js](../src/renderer/studio/history.js) L158）、导出（[studioFiles.ts](../src/main/studioFiles.ts) L39）乃至**保存 `.musicbox` 工程**（[documents.js](../src/renderer/studio/documents.js) L46）时仍校验磁盘原文件（桌面查 `dev:ino:size:mtimeNs:ctimeNs`，网页戳 `original.slice(0, 1)`）。编辑途中原 `.mid` 若被移动、删除或被网盘改元数据，所有编辑成果被彻底锁死在进程里无法保存或导出，报错还残留旧版向导文案“请返回导入页重新导入”。

### 3.2 自绘红石线与中继器存在“只进不出 / 卡死 / 切布线报错 / 静默回弹”

- **自绘红石线（`W`）完全无法删除**：全仓只有 `wireAdd`（[wire.js](../src/renderer/studio/wire.js) L140–145、[history.js](../src/renderer/studio/history.js) L26–29），橡皮擦和 `Delete` 只删 `note_block`，属性面板无删除按钮。保存重开 `.musicbox` 清空撤销栈后，自绘线永久固定在绝对世界坐标 `(x, z)`（[customWire.ts](../src/core/editor/customWire.ts) L23–37、L304–340），后续音轨和弦拓宽撞上它即报错拒绝所有编辑。
- **未接电源的死线无拦截**：[wirePlan.js](../src/renderer/studio/wirePlan.js)（L450–457）与 [wire.js](../src/renderer/studio/wire.js)（L272）允许在空地提交 `powered: false` 的死线，既放不了音符又删不掉。
- **改过中继器后切换布线方式直接失败**：侧栏切换「石顶铺粉 ↔ 横向分支」时，[history.js](../src/renderer/studio/history.js)（L168–191）把旧布线 `(x, y, z)` 坐标送给新布线的 `validateRepeaterEdits`（[repeaters.ts](../src/core/editor/repeaters.ts) L199–201），因坐标偏移抛出“未找到对应的中继器”。
- **再编辑时自绘线上的中继器静默回弹为 1 档**：结构重排（[history.js](../src/renderer/studio/history.js) L169）传 `repeaters: undefined`，自绘线上已改档的中继器（`customWires[].cells[].delay` 仍写死 `1`，[wirePlan.js](../src/renderer/studio/wirePlan.js) L426）静默回弹为 1 档，从该线分叉拉新线时 `baseDelayRt` 与实际脱节触发模拟异常。

### 3.3 空白创作与常规编辑心智断层及功能缺失

- **空白乐谱锁死全部歌曲级设置，且无 BPM/小节/拍子概念**：[styles.css](../src/renderer/styles.css)（L2691–2693）隐藏 `body.sketch #mixTop`，[mixer.js](../src/renderer/studio/mixer.js)（L44）直接 `if (studio.sketch) return;`；[sketch.js](../src/renderer/studio/sketch.js)（L23）硬编码 `baseBpm: 120`，无法修改速度、作者或采样。标尺只标方块坐标 `X`（[viewport.js](../src/renderer/studio/viewport.js) L158–174），时间线只标纯秒数（[timeline.js](../src/renderer/studio/timeline.js) L167–172），无小节线和节拍吸附。
- **铅笔（`B`）无法预选音高与乐器，每放一音强弹浮窗且间隔步长反直觉**：[pencil.js](../src/renderer/studio/pencil.js)（L158–167）永远复制邻近音符（空轨默认竖琴 C4）；每次落笔整曲重排并强弹调音浮窗（[history.js](../src/renderer/studio/history.js) L292）；续写算法（[pencil.js](../src/renderer/studio/pencil.js) L146–149）每右移 1 格跳 **0.4 秒（8 游戏刻）**，难以点出 0.3s/0.6s 等节奏；且无「新增主线/音轨」按钮。
- **编辑器内完全缺失音轨静音（Mute）与独奏（Solo）**：[playback.js](../src/renderer/studio/playback.js)（L107–115）固定播放全部音符；混音器里的单轨试听在空白谱禁用，在 MIDI 模式则从原始未编辑 MIDI 重算，听不到画布改动。
- **空白谱仅画自绘线后点「← 返回」掉进无入口死胡同**：[playerView.js](../src/renderer/studio/playerView.js)（L146–150）见 `studio.events.length === 0` 即切回 `body.empty` 首页，隐藏了包含「查看和编辑电路」的 `#paper`，无法再回画布。

### 3.4 编辑交互、快捷键与长曲操控的具体缺陷

1. **选择工具无法直接拖动未选中音符，右键在 5 种目标间割裂**：[drag.js](../src/renderer/studio/drag.js)（L14–39）仅允许拖动已选中音符，直接拖未选中音符无任何响应（连选中都不执行）；右键在空地、多选空地、单音符盒（直接弹浮窗，与 [inspect.js](../src/renderer/studio/inspect.js) L249 文案“右键打开菜单”矛盾）、中继器（`scale >= 14` 无确认直接改档、`scale < 14` 多选弹批量框）之间行为完全不统一（[input.js](../src/renderer/studio/input.js) L64–78、L121–125）。
2. **空格键发黏、吞键与焦点失灵**：[input.js](../src/renderer/studio/input.js)（L322–395）在 `keydown` 立即切平移高亮、推迟到 `keyup` 才 `toggle()` 播放，按下 ≥ `330ms` 静默吞掉暂停；焦点留在 `#balloon` 内按空格完全无效。
3. **触控板横滑变成疯狂放大**：[viewport.js](../src/renderer/studio/viewport.js)（L413–417）`canvas.onwheel` 不判 `deltaY === 0` 且不看幅度，触控板双指横向滑动或 Shift+滚轮发出 `deltaY === 0` 时命中 `e.deltaY > 0 ? 0.82 : 1.22`，每次事件放大 1.22 倍。
4. **缺少左侧轨名、整轨选择与拖拽边缘自动滚屏**：左侧 Z 轴只标数字（[viewport.js](../src/renderer/studio/viewport.js) L155–184）；「按主线定位」一点即跳走列表且跳过无音符自绘轨（[inspect.js](../src/renderer/studio/inspect.js) L76–95）；框选（[selection.js](../src/renderer/studio/selection.js) L270–272）、拖动、拉线、橡皮擦均无边缘自动滚屏，缩小到 `scale < 10` 又禁用铅笔和拖拽预览（[pencil.js](../src/renderer/studio/pencil.js) L126、[viewport.js](../src/renderer/studio/viewport.js) L129）。
5. **复制粘贴（`Ctrl+C/V`）不能跨轨、自绘线粘贴偏移、即刻粘贴必报错**：[selection.js](../src/renderer/studio/selection.js)（L19–33）未传 `lineMap` 永远贴回原轨；未减 `laneDelayOf(lane)` 导致贴进自绘轨时间整体偏移；单击选中时 [inspect.js](../src/renderer/studio/inspect.js)（L107）自动把播放头 `seek` 到该音时刻，紧接着复制粘贴触发 `delta === 0` 报错（[edits.js](../src/renderer/studio/edits.js) L65）。
6. **播放头隐形热区劫持框选 + 多轨跟随与时间线偏差**：[timeline.js](../src/renderer/studio/timeline.js)（L104–126、L204–213）播放头左右 ±14px（触屏 ±21px）全高热区在捕获阶段抢占拖拽；[follow.js](../src/renderer/studio/follow.js)（L6–24）只取各轨中位数 X 并丢弃回退点；底部时间线最多 12 行取模叠加，无当前视口区间指示框（[timeline.js](../src/renderer/studio/timeline.js) L176–184）。
7. **长曲微调每改一音都从 0 刻重算全曲红石模拟 + 超 1,800 音降级存在假冲突 Bug**：每次改音符或改 1 档中继器都调用 `beginSim()` 从 `tick = 0` 重跑全曲模拟并阻塞高进度播放（[circuit.js](../src/renderer/studio/circuit.js) L164、[repeaters.js](../src/renderer/studio/repeaters.js) L146、[playback.js](../src/renderer/studio/playback.js) L46–54）；[preview.js](../src/renderer/studio/preview.js)（L9）只要存在 1 条自绘线就禁用 1,800 音局部降级；[drag.js](../src/renderer/studio/drag.js)（L166–188、L310–343）超 1,800 音时将 `score` 切成局部片段却仍把全曲绝对坐标的 `customWires` 传给 Worker，撞出假冲突后 `commitNoteDrag` 直接拒绝放下音符。
8. **快捷键与操作提示可发现性低**：快捷键表藏在右上角齿轮折叠区（[index.html](../src/renderer/index.html) L120–123），且 [shell.js](../src/renderer/studio/shell.js)（L128–145）漏写 `Ctrl+S` 和 `1–4`；底栏与侧栏均未说明选中后拖动、`Alt` 拖复制、`Shift` 锁轴、`Ctrl+D` 重复及右键中继器直接切档。

---

## 四、移动端与触控端实测问题

- **触控核心手势全面缺失**
  - **无双指捏合缩放**：[styles.css](../src/renderer/styles.css)（L2356）对 `#grid` 设 `touch-action: none`；缩放只绑 `canvas.onwheel`（[viewport.js](../src/renderer/studio/viewport.js) L413–416）；[input.js](../src/renderer/studio/input.js)（L119）显式丢弃第二根手指；默认工具拖空白是框选而非平移，缩放只能点被压成 27–30px 的顶部按钮（[styles.css](../src/renderer/styles.css) L2750、L2799）。
  - **右键能力全失且无长按替代**：画布菜单、选区浮层、中继器快切档全部绑定 `e.button === 2`（[input.js](../src/renderer/studio/input.js) L71–86、L133、L322），同时 `oncontextmenu` 被 `preventDefault()` 屏蔽（L334），无长按逻辑。
  - **双击调音失灵 + 窄屏隐藏改名入口**：[input.js](../src/renderer/studio/input.js)（L110、L128）靠 `e.detail === 2` 弹调音框，但 `pointerdown` 调用 `preventDefault()` 叠加 `touch-action: none` 使移动端通常不合成双击；390px 下画布高度最低 255px 触发 `inspect.js:344` `micro` 模式隐藏琴键（[styles.css](../src/renderer/styles.css) L1049、L2476）；`<=700px` 隐藏 `#title`（[styles.css](../src/renderer/styles.css) L2505–2508），封死了点击 `#title` 重命名空白乐谱的唯一入口（[sketch.js](../src/renderer/studio/sketch.js) L116）。
  - **铅笔盲点直接落笔**：[pencil.js](../src/renderer/studio/pencil.js)（L260–292）靠无按键 `pointermove` 悬停预览，触屏无 hover，一按即盲目提交重排；冲突提示仍写“按住 Alt 插入 0.1 秒”（L149）。
- **iOS/Safari 与国内内置浏览器下载与音频隐患**
  - 异步 Worker 回调完成后创建未挂载 `<a>` 执行 `a.click()`（[platform.js](../src/renderer/studio/platform.js) L145–156），已脱离同步用户点击手势，极易被 iOS Safari、微信/QQ 内置浏览器静默拦截；随后弹出“投影已生成”弹窗（[files.js](../src/renderer/studio/files.js) L146）内无“手动重新下载”链接。
  - 缺少旧版 `web/app.js:271` 的 `CompressionStream` 前置检测，老旧浏览器用户编辑完点导出才报错（[web/worker.ts](../web/worker.ts) L90）。
- **自动化验证存在盲区**：[scripts/verify-web.cjs](../scripts/verify-web.cjs)（L52–99）所有交互均在 `1366×900` 鼠标环境下执行，仅在第 97–99 行缩到 `390×844` 断言 `scrollWidth <= innerWidth` 并截图，从未在触控模式下点过一次按钮或画布。

---

## 五、无头浏览器实机截图验看清单（桌面 1366×768 & 手机 390×844）

使用本机 Playwright + Edge 对 `out/web/index.html` 完整走查并肉眼检视 30+ 张截图。全程 **0 条 `pageerror`、0 条 `console.error`、无横向溢出**，但肉眼直接检出以下体验缺陷：

| 视口与场景                       | 肉眼实测现象                                                                                                                                                                                                                   | 对 C 端用户的影响                                                |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| 桌面 1366×768 · 空白乐谱铅笔 `B` | 放下第 1 个音后画布视野向下剧烈跳动约 125px（`Z=0` 掉到画布底部附近），同时 289×277px 调音浮窗自动弹出遮住大片上方网格；首音点在较右侧时静默在前头塞进 4 个中继器（`续写 1.3 秒 · 4+4+1+4 档`）                                | 连续点写旋律或往上加和弦频繁被浮窗挡住和误触，打断感极强         |
| 桌面 1366×768 · 红石线工具 `W`   | 无起笔点高亮引导；悬停音符盒仍显示无关的 `双击调音` 提示；从末尾音符盒起笔报红 `该位置已有方块，不可重复占位`，按提示贴近金块拖出新主线又报红 `紧邻已有电路会串电`                                                             | 新手所有直觉手势全部报红失败，空白区误画出的死线又找不到擦除方式 |
| 手机 390×844 · 电路编辑器首屏    | 顶栏 56px + 两行工具栏 134px + 不可收起的 373px 底部概览面板（`#panelToggle` 隐藏），整页拉长至 1009px，电路画布仅剩 295px（约 35% 屏高）；顶栏歌名消失、「2 项提醒」退化成无数字叹号、工具栏文字标签与「定位按钮/全图」消失   | 画布极局促，工具栏全剩陌生图标                                   |
| 手机 390×844 · 点选与调音浮窗    | 单击音符盒后「复制 / 删除 / 调整音符盒」全部掉在 844px 首屏外；长按无反应；底栏“双击调音”提示被藏；点「调整音符盒」滚掉顶栏且浮窗盖住音符盒，25 个琴键挤在 257px 宽内（白键约 18px、黑键约 12px），丢失「游戏内调音 N 次」提示 | 手机端找不到编辑入口，好不容易打开键盘也窄到无法准确点击         |
| 手机 390×844 · 编辑器时间线      | 最右端总时长 `00:12` 被硬裁切成 `00`；右上角仍写 `拖动播放头定位 · 空格暂停`                                                                                                                                                   | 文字裁切显粗糙，触屏设备出现“空格暂停”显未适配                   |
| 手机 390×844 · 生成设置弹窗      | 底部 `基准 TPS` 标签和 `20` 输入框被吸底栏拦腰截断，无滚动渐隐提示，下方「投影作者」「恢复默认设置」完全藏住                                                                                                                   | 第一眼像布局溢出坏掉，易漏掉底部恢复默认按钮                     |
| 桌面 1366×768 · 提醒计数与弹窗   | 顶栏写 `2 项提醒`，弹窗首屏仅见 1 块橙条（`6 个音超出音域`），展开「查看技术细节」却是 3 组共 10 项（6+3+1）；查看提醒时右下角主按钮仍是黑色「导出投影」                                                                       | 数字口径不透明，且查看提醒易误触导出                             |
| 桌面 1366×768 · 右侧面板         | 常规笔记本 768px 屏高下，概览态底部「按主线定位 / 1 条主线」、点击态「垂直结构 Y1 音符盒」、右键态底部「操作提示」均被截半且无滚动暗示                                                                                         | 核对音符盒底座时第一眼看不到完整结构                             |
| 桌面 & 手机 · 应用设置弹窗       | 网页端「试听音色」只剩灰色静态字「离线合成音色」，无按钮也无说明；展开快捷键向下滚后分组标题滑出视野                                                                                                                           | 像按钮未加载出来的残缺控件                                       |
| 桌面 1366×768 · 首页与帮助       | 载入样曲后文档高 789px 多出 21px 无意义滚距；菜单项写 `什么是 MIDI?`（半角），点开标题却是 `哪里能找到 MIDI 乐谱?`（半角，与首页全角 `去哪找？` 混用），未解释为何不能传 MP3                                                   | 首页多出细小滚动条；新手查“什么是 MIDI”得不到概念解释            |

---

## 六、打包体积、资源重复、僵尸架构与文件校验反模式

### 6.1 网页单文件 `out/web/index.html`（1.44 MB）重复打包 2–3 遍音频与 623 KB 源码包

- **位置**：[scripts/build-web.mjs](../scripts/build-web.mjs)（L15–76）、[scripts/build-workers.mjs](../scripts/build-workers.mjs)（L12–13）、[src/renderer/studio/platform.js](../src/renderer/studio/platform.js)（L10–15）、[src/renderer/studio/shell.js](../src/renderer/studio/shell.js)（L194–199）、[src/renderer/studio/samples.js](../src/renderer/studio/samples.js)（L22–62）。
- **实测字节构成（当前工作区 `out/web/index.html` = 1,438,307 B；HEAD 为 1,118,957 B）**：
  - HTML 壳 39,979 B + `<style>` 49,639 B + 主 `<script>` 190,788 B + `<script id="studio-data">` **1,157,901 B（占 80.5%）**。
  - `studio-data` 明细：`data.source` **622,908 B**（占整页 43.3%，含 **238,682 B `package-lock.json`** 与全部音频）、`data.worker` 207,176 B、`data.vanilla` 166,671 B（工作区新增 16 个原版 `.ogg`）、`data.piano` 72,722 B、`data.pack` 68,656 B、`data.signal` 11,336 B、`data.notices` 7,024 B、`data.demo` 1,300 B。
- **反常实现**：
  1. **同一批音频打包 2–3 遍**：51.5 KB 钢琴包出现 3 份（`pack` 68.7 KB + 拆包 `piano` 72.7 KB + 塞进 `source` 约 68 KB ≈ **209 KB**）；124.8 KB 原版音频出现 2 份（`vanilla` 166.7 KB + `source` 约 150 KB ≈ **317 KB**）。
  2. **首屏同步逐字节解码 623 KB 源码包**：[shell.js](../src/renderer/studio/shell.js)（L194–199）在页面启动即通过逐字节 JS 回调 `Uint8Array.from(atob(s), c => c.charCodeAt(0))` 解码源码包、样曲与许可并建永不释放的 Blob URL，只为提前给藏在“设置→关于”的下载链接赋 `href`。
  3. **纯文本 JS/TXT 做 Base64**：`worker`、`signal`、`notices` 本为纯文本，转 Base64 徒增 **56,386 B（+33%）**。
  4. **工作区新加的 `stb-vorbis`（81,110 B）被静态编入主包**：[build-workers.mjs](../scripts/build-workers.mjs)（L12–13）设了 `codeSplitting: false` + `iife`，使 [samples.js](../src/renderer/studio/samples.js)（L27）的动态 `await import('@modplayjs/stb-vorbis')` 失效，原生支持 OGG 的浏览器也强制下载 81 KB；该包还错放在 `devDependencies`（[package.json](../package.json) L57），桌面无打包 ESM 下裸模块名无法解析。
  5. **工作区同步维护了 2 个已废弃死文件并破坏校验**：当前工作区音频重构同时修改了无人加载的 `src/renderer/audition.js` 和 `web/app.js`；新增 `assets/note-blocks/` 未拷入 `dist/src/assets/`，已导致 [scripts/fresh-dist.cjs](../scripts/fresh-dist.cjs)（L43）报错。

### 6.2 Windows 成品 `app.asar` 里 84.4%（5.07 MB / 6.01 MB）全是无用文件

- **位置**：[package.json](../package.json)（L48–54、L82–87）、[tsconfig.json](../tsconfig.json)（L21）、[scripts/copy-assets.mjs](../scripts/copy-assets.mjs)（L43–56、L80–91）。
- **实测 `release/win-unpacked/resources/app.asar`（总载荷 6,009,493 B）**：
  1. **#1 最大文件 — 2,721,792 B `rollup.win32-x64-msvc.node`（占 45.3%）**：`optionalDependencies` 残留 5 个 `@rollup/rollup-*` 历史遗留项（Vite 8 已换 Rolldown，全仓无任何包依赖 rollup），被 `electron-builder` 原样打进 `app.asar.unpacked`。
  2. **#2/#3 最大文件 — 两份 1063×1063 原尺寸图标（2 × 1,044,123 B = 2,088,246 B，占 34.7%）**：分别放进 `dist/src/assets/icon.png` 和 `dist/src/renderer/icon.png`，后者仅用于标题栏 18px 图标。
  3. **332,421 B 废弃前端文件 + 开发脚本打包进成品**：`cpSync('src/renderer', 'dist/src/renderer')` 将 9 个死文件（319,124 B：`layout-images/{lateral,conveyor}.png` 262 KB、旧 `preview.js` 30.1 KB、`previewGeometry.js` 8.4 KB、`audition.js` 6.8 KB、`resourcepack.js` 5.8 KB、`blocks.js` 3.2 KB、`state.js` 2.5 KB、`dom.js` 0.2 KB）与 3 个仅打包进 Worker 的文件（13.3 KB）全塞进桌面包；`dist/scripts/{cli,verify-litematic-java}.js` 也在 `app.asar` 内；桌面钢琴音频在 `assets/*.zip`（51.5 KB）和 `audition-piano/*.ogg`（54.5 KB）也重复存了两份。
  4. **分发与运行门槛**：仅支持 Windows x64、仅挂 GitHub Releases、无自动更新；124.97 MB 安装包 / 156.96 MB 便携版保留未签名且与原版 `electron.exe` SHA-256 一致的 EXE（`signAndEditExecutable: false`），必触发 SmartScreen 拦截且任务管理器显示 Electron。

### 6.3 双套架构脱节：主进程 9 个 IPC 与整套 Worker 线程沦为死代码

- **位置**：[src/main/index.ts](../src/main/index.ts)（L127–134、L212–386、L511–565）、[src/preload/index.ts](../src/preload/index.ts)（L103–132）、[src/main/songTasks.ts](../src/main/songTasks.ts)、[src/main/songWorker.ts](../src/main/songWorker.ts)、[src/main/analyze.ts](../src/main/analyze.ts)、[src/main/generate.ts](../src/main/generate.ts)、[src/main/service.ts](../src/main/service.ts)、[src/main/preferences.ts](../src/main/preferences.ts)、[src/renderer/devmode.js](../src/renderer/devmode.js)。
- **事实**：
  - 桌面渲染层 [platform.js](../src/renderer/studio/platform.js)（L12、L86–127）已完全改跑浏览器 Web Worker `./generator.js` 与 `CompressionStream`，主进程 [preload/index.ts](../src/preload/index.ts) 暴露的 25 个方法中 **9 个调用数为 0**（`chooseMidi`、`demoMidi`、`analyze`、`generate`、`cancelGeneration`、`onGenerationProgress`、`plan`、`measure`、`pathForFile`）。
  - 桌面端绕过主进程 Worker 后，顺带丢失了 `songTasks.ts:47` 的 **60 秒超时保护**和**阶段进度回传**；编辑器内 `#cancelBuild` 被隐藏在 `#simple` 中（[index.html](../src/renderer/index.html) L196、[styles.css](../src/renderer/styles.css) L49），打开大曲既无进度又无法取消。
  - [scripts/smoke-ipc.cjs](../scripts/smoke-ipc.cjs)（L95–265）约 170 行核心断言测的是这条界面从不走的死链路；[scripts/verify-ui.cjs](../scripts/verify-ui.cjs)（75.9 KB）的 78 个 `#id` 定位器有 74 个已不存在。
  - [platform.js](../src/renderer/studio/platform.js)（L3–4）无条件用 `devmode.js:59` `wrapApi` 包装所有桌面 IPC，每次调用都跑 `JSON.stringify` + `JSON.parse` 记日志，但新界面从未调 `initDevMode()`、无 `#devDock`、日志无人可见；`onLog`（`app:log`）只在 `uncaughtException` 后紧接 `app.exit(1)` 发送，同样无人可见；`shell:open` 维护的本地 `.litematic` 白名单零调用；`preferences.ts` 的 `packPromptMuted` 无任何界面读写；双端均无“最近文件”列表与音量/默认布局持久化（`recent.js` 仅是 60 秒撤销缓存）。

### 6.4 写盘套娃、部署必挂脚本与文档漂移

- **过度封装且标准矛盾的写盘**：[src/main/outputPaths.ts](../src/main/outputPaths.ts)（L45–155）写 155 行实现 `grants` 令牌 Map + 双重 `lstatSync` + `fsyncSync` + `linkSync` 硬链接（不支持硬链接时整文件写第二遍）。[src/main/index.ts](../src/main/index.ts)（L263–264）保存 `.musicbox` 时当行 `grantOutput` 下一微秒 `resolveOutput` 删掉，临时文件硬写死 `.litematic.tmp`，报错还提示“请选择有效的投影文件名”；隔壁 20 行的资源包保存和报告保存却直接一行 `copyFileSync`/`writeFileSync`；`studio:project` 限 80 MB 而 `studio:save` 无大小上限；`dialog:choose-output`（L388–401）写入前就持久化 `lastOutputDir` 且不验 `.litematic` 后缀。
- **下次网页部署必然报错**：[scripts/deploy-web.mjs](../scripts/deploy-web.mjs)（L17）检查远端旧页写死 `grep -Fq "MusicboxMC 网页版"`，该文案只存在于废弃的 `web/index.html`，当前页标题为 `<title>MusicboxMC</title>`。
- **构建与文案细节断链**：[index.html](../src/renderer/index.html)（L14）保留未用的 `<!-- WEB_HEADERS -->`，[build-web.mjs](../scripts/build-web.mjs)（L62）却用正则替换 `<link rel="icon">` 插入 CSP；[platform.js](../src/renderer/studio/platform.js)（L14、L24）的兜底 URL `./piano.zip` 与 `./redstone-overture.mid` 在 `dist/src/renderer/` 不存在；`copy-assets.mjs:100` 和 `build-web.mjs:12` 重复执行 `buildWorkers()`；[docs/web.md](web.md)（L7、L18、L20、L30）仍描述已废弃的旧网页版（预载样曲、5 MiB 限制、60 秒超时、页底源码链接）。

---

## 七、音频、采样、MIDI 解析与乐器映射反模式

### 7.1 三份复制粘贴的残缺 `setInterval` 播放器 + 新采样加载的 4 个硬伤

- **位置**：[src/renderer/studio/playback.js](../src/renderer/studio/playback.js)（L29–135）、[src/renderer/studio/selection.js](../src/renderer/studio/selection.js)（L353–391）、[src/renderer/studio/mixer.js](../src/renderer/studio/mixer.js)（L27、L289–310）、[src/renderer/studio/audio.js](../src/renderer/studio/audio.js)（L18–45）、[src/renderer/studio/samples.js](../src/renderer/studio/samples.js)（L57–61）。
- **现状**：
  1. 已死的 `src/renderer/audition.js` 原本实现了 `tps` 计算、同刻同音合并 + `Math.sqrt(count)` 控音量、暂停 `.stop()` 与 `onended` 断开、`visibilitychange` 后台暂停、等待 `ctx.resume()`。新 Studio 复制粘贴的 3 份 `setInterval(30)` 播放器把这 5 项全扔掉了：标签页切后台后 `setInterval` 节流至 ≥1000ms，主播放每秒静默丢 ~820ms 音符，选区与混音器在切回前台时把积压 1 秒多的音符一次全部炸出；暂停只断父节点，`BufferSource` 继续在音频线程空跑；不等待 `ctx.resume()` 就直接算零点起播。
  2. **当前工作区新采样代码仍有 4 处缺陷**：
     - [audio.js](../src/renderer/studio/audio.js)（L45）页面一打开不管播不播就新建 `new OfflineAudioContext(1, 1, 48000)` 抢先盲解 21 个 `.ogg`，在 44.1 kHz 设备播放时被迫二次重采样。
     - [samples.js](../src/renderer/studio/samples.js)（L58–60）把 `.catch(() => null)` 的 `Promise` 永久存入 Map：播 4.6 万音走 4.6 万次 `await` 微任务，且单次失败后整个会话永久静音不重试（连钢琴采样失败都不回退原版），播放期间反复弹 `toast`。
     - [audio.js](../src/renderer/studio/audio.js)（L21）在 `await` 之前锁定时间戳 `at`，若解码等待或期间已暂停，`at` 已过期或暂停后仍发声。
     - [audio.js](../src/renderer/studio/audio.js)（L26–33）每播一个音都新建一个只设常量 `0.26`/`0.68` 的 `GainNode` 且从不 `disconnect`（同刻 20 音建 40 节点、增益线性叠到 13.6×），明明总线上挂 2 个复用节点即可。
  3. **48 处硬编码 TPS = 20**：前端全部播放/时间线/检查/拖动/中继器模块（`circuit.js`、`playback.js`、`selection.js`、`mixer.js`、`follow.js`、`timeline.js`、`inspect.js`、`signals.js`、`repeaters.js`、`history.js`、`edits.js`、`files.js`、`playerView.js`、`dragPlan.js`、`preview.js`）以及后端 `editor.ts`（L375、L392、L491）、`score.ts`（L55、L76）全部硬写 `20`，UI 改 `baseTps = 40` 后试听和时长直接变 0.5× 慢放。

### 7.2 生产依赖双装 `@tonejs/midi` + `midi-file` & 真实世界 MIDI 兼容盲区

- **位置**：[package.json](../package.json)（L45–46）、[src/core/midi/parse.ts](../src/core/midi/parse.ts)（L1–186）、[src/core/midi/textEncoding.ts](../src/core/midi/textEncoding.ts)（L38–90）。
- **现状**：
  - 已经用 `midi-file` 完整解析了 MIDI，仍保留 128 KB 的 `@tonejs/midi`（加 `array-flatten`）仅为了：对每条逻辑轨实例化 `new Track([], header)` 读一下界面完全不用的 `tone.instrument.name` 后扔掉（L41–48）；以及先第 1 遍扫全曲强挂 `absoluteTime` → `new Header` 第 2 遍扫全曲并调 2 次 `update()` 算 15 行 `ticksToSeconds` → `parseTrack` 第 3 遍扫事件时丢开 `absoluteTime` 重算 `deltaTime`；每次 `release()` 还做 2 次二分查找。此外预扫描与 `Header` 不在 `endOfTrack` 停而 `parseTrack` 会停、`Header` 与 `parseTrack` 取 `trackName` 方向相反。
  - **真实 MIDI 兼容缺口**：[textEncoding.ts](../src/core/midi/textEncoding.ts)（L38–90）仅支持 UTF-8 与 GBK，动漫/东方/Vocaloid 常见的 Shift-JIS 与繁体 Big5 轨名乱码；[parse.ts](../src/core/midi/parse.ts)（L60–87）静默忽略弯音（`pitchBend`）、延音踏板（CC64）和轨道音量（CC7=0 的静音轨仍 100% 音量铺出）；拒绝 RIFF 封装的 `.rmi`/`.mid`，头部 `numTracks` 大于实际块数直接抛 `MIDI_TRUNCATED`；[web/worker.ts](../web/worker.ts)（L127–143）未把 `tempoSegments` 传给界面，变速曲只显示首段 `baseBpm`。

### 7.3 音高四次来回转换、白算死指标、重复表与过度抽象

- **音高 4 次无效往返**：`note (0..24)` → [schedule.ts](../src/core/command/schedule.ts)（L71–76）`2^((n-12)/12).toFixed(8)` 字符串 → [pipeline.ts](../src/main/pipeline.ts)（L289）`Number()` 浮点 → [editor.ts](../src/main/editor.ts)（L506）`Math.round(12 + 12 * Math.log2(p))` 求对数还原整数 → [audio.js](../src/renderer/studio/audio.js)（L20）再 `2^((n-12)/12)` 算浮点；红石试听 [pipeline.ts](../src/main/pipeline.ts)（L342）也先调命令格式化字符串再 `Number()` 解回去。
- **6 个死指标**：[prominence.ts](../src/core/arrangement/prominence.ts)（L42–107）算出的 `activeSeconds`、`maxVelocity`、`polyphonicOnsetRatio`、`melodicScore`、`activityScore`、`prominenceScore` 全应用零读取；`LeadBasis = 'velocity'` 是单取值联合类型却层层透传。
- **智能模式看移调前音域**：[pipeline.ts](../src/main/pipeline.ts)（L934、L960、L990）的 `smartModeFor` 传的是移调前的 `base.tracks`，手动移调进原版音域仍被误判为超域并强推扩展模式。
- **4 份重复乐器表 + 6 处同一应用内中文名打架**：[instruments.ts](../src/core/palette/instruments.ts)、[pitchMap.ts](../src/core/palette/pitchMap.ts)、[src/renderer/instruments.js](../src/renderer/instruments.js)、[src/renderer/studio/palette.js](../src/renderer/studio/palette.js) 各自维护一套表，导致弹窗与画布中文名不一致：`snare`（军鼓 vs 小军鼓）、`chime`（钟琴 vs 风铃）、`bit`（比特 vs 方波）、`banjo`（班卓 vs 班卓琴）、`pling`（电钢琴 vs 电子琴），同一 `palette.js` 内相隔 28 行还把 `oak_planks` 同时叫作“橡木木板”和“橡木板”。[assignment.ts](../src/core/palette/assignment.ts)（L31–41）`SUBSTITUTIONS` 少写 `harp` 靠 [instrumentPitch.ts](../src/core/palette/instrumentPitch.ts)（L136）内联打补丁。
- **多处空架子与重复编译**：
  - [blockTable.ts](../src/core/palette/blockTable.ts)（103 行）+ [options.ts](../src/main/options.ts)（L148–195）全无 UI/CLI 入口、`floor` 槽零查询、`track.ts:249` 返回未覆盖的 `n.block`；
  - [pitchMap.ts](../src/core/palette/pitchMap.ts)（L83–92）的 `PIANO_REGIONS`/`regionsFor` 生产零调用；
  - [instrumentMap.ts](../src/core/palette/instrumentMap.ts)（L317–323、L391）不预编译 78 个正则，500 个表外鼓音符重复编译 39,000 次 `RegExp`；
  - [laneSharing.ts](../src/core/arrangement/laneSharing.ts)（L57、L158）`minCollectorNotes` 写死 50 不随用户阈值联动，稀疏判断按映射丢弃前原音符数计算；
  - [speed.ts](../src/core/tempo/speed.ts)（L24）用 `durationSec * (baseTps / (baseTps * factor))` 绕回 `durationSec / factor` 且 `speedTable` UI 零读取；[summary.ts](../src/main/summary.ts)（L69–70）对常量先除 20 再乘回且误差字段 UI 零读取；[tick.ts](../src/core/tempo/tick.ts)（L31）`tickToSeconds` 全仓零调用。

---

## 八、核心管线、红石布局、模拟器、命令方块与 Litematic 底层反模式

### 8.1 智能选路与借道：为了比一个整数宽度，把整首歌几十万方块生成 5–10 遍

- **位置**：[src/main/pipeline.ts](../src/main/pipeline.ts)（L710–890、L967–1010、L1295）、[src/core/layout/index.ts](../src/core/layout/index.ts)（L448–475、L518–561、L857）、[src/core/layout/track.ts](../src/core/layout/track.ts)（L249–253、L413、L444–460）、[src/core/layout/hearing.ts](../src/core/layout/hearing.ts)（L24–43）。
- **现状**：
  - `planLayout()` 依次完整跑 `off` → `share` → `same` → `same+fold` → `force` 最多 **5 遍全量 `layout()`**，前 4 遍只读一个 `hearingRadius` 整数就把整套电路丢弃。
  - `buildLane()` 开借道后建完借道轨，为了验证比独立轨方块少，再把独立轨从头完整 `buildTrack()` 一遍，靠它触发 `LAYOUT_BLOCK_LIMIT` 异常 `catch` 返回借道版（拿 `try/catch` 当 `if`）；每条轨尾部跑完 `applyWireConnections`（`track.ts:413`），`layout()` 末尾（`index.ts:857`）又把全曲拼一起重跑一遍全图 `applyWireConnections`。总体达 **8–10 倍方块物化量**。
  - 同一份 `SongModel` 在一次 `prepareSong` 里反复调用 `detectTrack`、`assignTracks`（已是 `native` 仍调两遍）、`chooseOctaveOffset`、`secondsToTick` 共 3–4 遍。
  - [pipeline.ts](../src/main/pipeline.ts)（L287）命令模式漏传 `editable`（`boundsOnly = true`），导致白白构建 [preview.ts](../src/main/preview.ts)（L74–103）的稀疏大整数键字典对象图层再扔掉；[smartSelection.ts](../src/main/smartSelection.ts)（L148）`canMerge` 零调用；`measureSong`（`pipeline.ts:1295`）只测尺寸却建完全部告示牌 NBT 树再扔掉。

### 8.2 布局、切片、自绘合并与红石模拟器里的低效热点

- **`hearing.ts` 重复遍历求最值**：[hearing.ts](../src/core/layout/hearing.ts)（L24–43）先遍历几十万方块算出 `minZ`/`maxZ`，下一行又从头遍历几十万方块求 $\max|z - \text{playerZ}|$。
- **`chooseRide` 拒绝 `break` 空转四千万次**：[layout/index.ts](../src/core/layout/index.ts)（L518–561）对严格单调递增的 `host.line` 写 `continue` 不写 `break`，30 轨 2 万格长曲在 5 轮布局里空转 4,000 万+ 次。
- **`forcedValidation` 残缺 BFS 塞进热路径**：[forced.ts](../src/core/layout/forced.ts)（L331）与 [forcedValidation.ts](../src/core/layout/forcedValidation.ts)（L1–169）每次试探强制合并都拼几十万次坐标字符串建 5 个 Map/Set 跑一套不查空气/真支撑/二次上升沿的残缺 BFS，与已有完整 `RedstoneSim` 维护两套规则。
- **`sliceRegions` $O(N^2)$ 去重与碎片化**：[regions.ts](../src/core/layout/regions.ts)（L62–193）用线性 `groups.includes(whole)` 去重；要求相邻行 `[x0, x1]` 严格相等才合并，1 格包围盒重叠就取消整条轨 `keepWhole`，把几万格轨道撕碎成上百个极小 Region。
- **多项高复杂度局部循环与冗余**：
  - [editor.ts](../src/main/editor.ts)（L547）与 [customWire.ts](../src/core/editor/customWire.ts)（L223–530）合并自绘线时，把刚切好的 `RegionData[]` 全拆回 `BlockPlacement[]`、拼字符串反推启动电路、重跑全图 `applyWireConnections`、再重切 `sliceRegions`、调复制粘贴的 `regionsFromSlices`；`customWire.ts:310-316` 已有 `ownXZ` Set 却写 $O(L^2)$ 双重循环（最高 840 万次迭代）查自身串电。
  - [editor.ts](../src/main/editor.ts)（L231–244）对最高 100 万方块逐块 `JSON.stringify(b.state.properties)`；L452–466 写了两遍相同的 `input.score.filter`；L184/264 与 [repeaters.ts](../src/core/editor/repeaters.ts)（L210）连续两遍调 `validateRepeaterEdits`；`repeaters.ts:86-94` 已有全图索引 `rawProps` 却对走廊每行重复扫描整条轨道方块。
  - [track.ts](../src/core/layout/track.ts)（L249–253）每格重复调 `opts.resolve({ slot: 'wireSupport' })`；L444–460 `distributePad` 用 `while (left > 0)` 一格一格轮询 +1。
  - [annotation.ts](../src/core/layout/annotation.ts)（L138–140）算无用的 `playerX` 均值，且 `TRACK_SPLIT` 拆出的副轨被错误标成多个“主音轨”木牌；[startWiring.ts](../src/core/layout/startWiring.ts)（L86–119）对 `longest = 1..4` 多占一整列补偿中继器，且浅拷贝 `heads` 未将西向连线写回原轨道首格。
- **`RedstoneSim` 下降沿 15 轮假振荡与海量无用对象**：[src/core/sim/redstone.ts](../src/core/sim/redstone.ts)（L130–547）与 [src/core/editor/signal.ts](../src/core/editor/signal.ts)（L24–52）：
  - `refreshWire`（L508–521）下降沿不先清零再 15→1 传播，互相取 `max(wire.power - 1)` 跑 15 轮松弛并对每个中间假值（13、11、9…）触发 `onPower` 回调；零变化时仍检查 42 个邻居（L525–545）。
  - `drain()` 每取一元素建迭代器；`offsetByName`/`directionBetween` 线性扫 6 元素并 `new {x,y,z}`；`evaluate` 与 `checkNote` 重复 `parseKey`；几十万纯装饰地板全塞进 `sim.set()` 且即使 `isChunkLoaded === null` 仍拼字符串塞入 `byChunk` Map；`signal.ts:41` 逐刻空转而非跳至下一事件刻。

### 8.3 命令方块播放器：97% 全零矩阵 + 每刻全链空跑 + 3,663 格空壳 + 旋转破坏建筑

- **位置**：[src/core/command/schedule.ts](../src/core/command/schedule.ts)（L106–248）、[src/core/command/commands.ts](../src/core/command/commands.ts)（L22–108）、[src/core/command/player.ts](../src/core/command/player.ts)（L54–186）、[src/core/command/index.ts](../src/core/command/index.ts)（L36–146）。
- **具体缺陷**：
  1. **97%+ 全零稠密矩阵**（`schedule.ts:241`）：150 种音色音高 × 3,000 帧写出 45 万个整数，其中约 44 万个是 `0`，生成近 1 MB SNBT。
  2. **每刻（20Hz）无条件全链空跑**（`player.ts:111-128`）：所有链式块均 `conditional: false`，休止刻仍全链跑完几百上千命令（Rush E 798 块 ≈ 1.4 万命令/秒），发声刻把 147 个 `0` 槽也逐一 `data get` 进记分板。
  3. **`frames[0]` 头部删数组 $O(F^2)$**（`commands.ts:60`）：Java `ListTag` 每次删索引 0 整体左移数千帧（反序存储删 `frames[-1]` 即 $O(1)$）。
  4. **全服跨维度 `@a` 满音量外放 + 同刻重复音不去重 + 无暂停循环**：`commands.ts:54-55` 写死 `as @a` 让下界/末地玩家也被强迫听歌；同刻相同 `(sound, pitch)` 叠加轰炸 OpenAL 247 声道上限并爆音；`Stop` 直接清空帧列（`commands.ts:102-108`），无法暂停/续播/循环；同一投影贴多份共用计分板和 storage 互相打架。
  5. **硬编码 3,663 格空气空壳 + 相对坐标旋转破坏建筑**：`player.ts:185-186` 写死 `33 × 3 × 37 = 3,663` 格包围盒，10 个命令方块的小曲也贴出 97% 空气大框清空周边建筑；`setblock ~dx ~dy ~dz`（`player.ts:138-141`）靠硬编码魔法下标 `[2]`/`[1]` 回填，旋转或镜像粘贴后不仅不响，还会在错误坐标写入红石块或空气破坏建筑；且 `schedule.ts:106-184` 与 `layout/` 复制粘贴了两份音域映射/警告逻辑。

### 8.4 Litematic / NBT 底层千万级 `BigInt` 分配与全空气重扫

- **位置**：[src/core/litematic/bitArray.ts](../src/core/litematic/bitArray.ts)（L18–55）、[src/core/litematic/serialize.ts](../src/core/litematic/serialize.ts)（L91、L108–110）、[src/core/nbt/writer.ts](../src/core/nbt/writer.ts)（L11、L116–127）、[src/core/nbt/modifiedUtf8.ts](../src/core/nbt/modifiedUtf8.ts)（L42）。
- **现状**：`packLongArray` 对最高 800 万格每格分配 5–9 个 `BigInt`（总计 **4,000–7,000 万次堆分配**），`bitLength` 手写 `while` 除 2 代替 `32 - Math.clz32(n)`；`serialize.ts` 写入百万方块时逐块 `Object.keys().sort().map().join()`，写完后再把 800 万格（95%+ 空气）重扫一遍只为数非空方块；`NbtWriter` 初始仅 1 KB 写 8 MB 翻倍拷贝 13 次且写数组逐元素调 `ensure()`；`modifiedUtf8Bytes` 恒按 `3 * length` 预分配大底层缓冲区。

---

## 九、前端 Studio 状态管理、Worker 通信、画布渲染与 CSS/DOM 反模式

### 9.1 Worker 一次性工厂、预览后杀掉重算、TypedArray 拆成百万对象与工程双重编译

- **一次性 Worker + 预览后扔结果重算**：[platform.js](../src/renderer/studio/platform.js)（L85–128）与 [signals.js](../src/renderer/studio/signals.js)（L43、L91）每次生成或模拟都新建并算完即杀 Worker。铅笔（[pencil.js](../src/renderer/studio/pencil.js) L195、L229）与拖动（[drag.js](../src/renderer/studio/drag.js) L277、L338）刚在 `penWorker` 算完完整 `prepareEditor`，落笔/松手时立刻 `terminate()` 杀掉扔结果，随后 [history.js](../src/renderer/studio/history.js)（L103）新建 Worker 把完全一样的计算再跑一遍。
- **混音器改作者/勾试听/单轨试听全搭 3D 电路**：[mixer.js](../src/renderer/studio/mixer.js)（L13、L214–256、L283–324）把 `author` 和 `sample` 绑在 `oninput` 上，每敲 1 字母重起 Worker 重排全曲；点 ▶ 单轨试听新建 Worker 生成整条轨 3D 红石电路与区域并传回 `cells`，播完音符即扔掉整套电路。
- **打开 `.musicbox` 双重全量编译 + Base64 内存峰值**：[documents.js](../src/renderer/studio/documents.js)（L47–61、L101–175）保存时把 `File` 读成 `ArrayBuffer` 再包回 `new Blob` 再 `FileReader.readAsDataURL` 转最高 67 MB Base64 塞进 JSON（峰值吃 250+ MB 内存）；重开先拿正则扫数千万字符（[projectFile.js](../src/renderer/studio/projectFile.js) L201），先完整编译原始 MIDI 的 3D 电路再整份扔掉，再按 `score` 编第二遍（只改中继器时故意第一次不传 `repeaters` 编一遍再传 `repeaters` 编第二遍）；且 L109–115 强制断言历史工程所有音符触发刻逐刻严格相等，未来布局微调即导致老工程拒绝打开。
- **`Int32Array` 立刻炸成百万对象 + 非转移拷贝 + 9 万逗号字符串**：Worker 转回 7.2 MB 扁平 `Int32Array`，主线程 [circuit.js](../src/renderer/studio/circuit.js)（L69–83）、[preview.js](../src/renderer/studio/preview.js)（L83–96）、[drag.js](../src/renderer/studio/drag.js)（L206–222）立刻拆回几十万个 JS 对象与字符串键 Map；[wire.js](../src/renderer/studio/wire.js)（L60）切红石线工具又重扫 45 万 `cells` 做图搜索；[signals.js](../src/renderer/studio/signals.js)（L75–98）把 7.2 MB `cells` 非 Transferable 拷贝进新 Worker，回来拼 9.2 万个逗号字符串核对触发点；导出（[files.js](../src/renderer/studio/files.js) L128）改 0 或 1 音也传全曲最多 10 万音元组。

### 9.2 贴图与画布热路径浪费

- **贴图逻辑错误**：[textures.js](../src/renderer/studio/textures.js)（L33）噪点种子写 `type.charCodeAt(0)` 只取首字母，`stone`/`smooth_stone`/`sand`/`soul_sand` 共用同一种子 115 产生相同图案；[blocks.js](../src/renderer/studio/blocks.js)（L15、L34）每帧查 4 个已删除的贴图键（`repeater_on`/`repeater`/`redstone_torch`/`redstone_torch_off`）；[palette.js](../src/renderer/studio/palette.js)（L73）启动同步把 19 张 16×16 Canvas 转 PNG Data URL。
- **丢弃瓦片缓存后的每帧高开销**：
  - [blocks.js](../src/renderer/studio/blocks.js)（L71–196）每格每帧多重 `save/restore`、新建闭包和 `rotMap`、16 次 `fillRect`；[ui.js](../src/renderer/studio/ui.js)（L64）`pitchName(n)` 每调用一次都 `'C C♯ ...'.split(' ')` 新建 12 元数组。
  - [viewport.js](../src/renderer/studio/viewport.js)（L48、L139–143、L172–179）先 `clearRect` 再不透明 `fillRect` 全覆盖；全景缩小时每帧扫 22 万+ 列；坐标尺步长 1 空转数万次且循环内每次二分查 `headX()`。
  - [input.js](../src/renderer/studio/input.js)（L249–292）`pointermove` 不判 `hover` 变化，每移 1 像素整画布全量重绘；[viewport.js](../src/renderer/studio/viewport.js)（L40）/[inspect.js](../src/renderer/studio/inspect.js)（L327）/[preview.js](../src/renderer/studio/preview.js)（L280）/[drag.js](../src/renderer/studio/drag.js)（L514）/[wire.js](../src/renderer/studio/wire.js)（L277）在 rAF 内改 DOM 后立刻读 `offsetWidth` 触发帧帧强制同步重排。
  - [timeline.js](../src/renderer/studio/timeline.js)（L186）最多 10 万次 `fillRect` 且硬写 `w * 2` 无视 DPR；[selection.js](../src/renderer/studio/selection.js)（L176–188）全选 Rush E 在 268×67px 缩略图上跑 46,291 次 `fillRect`；[playerView.js](../src/renderer/studio/playerView.js)（L98）每 30ms 重算静态 `Math.max(...map)`。

### 9.3 状态管理、算法、事件与 DOM/CSS 坏味道

- **102 字段上帝对象 + 5 工具布尔值**：[session.js](../src/renderer/studio/session.js)（L2–105）将工具拆为 `hand`/`eraser`/`marquee`/`pen`/`wire` 5 个布尔值，靠 6 个模块互相清零和 `setMarquee(false)` 隐藏副作用维持互斥。
- **无上限撤销栈 + 双 Worker 内存翻倍 + 字符串比对脏状态**：[history.js](../src/renderer/studio/history.js)（L49–52）只要改过 1 个中继器，此后每次编辑克隆全曲音符永久塞进无上限 `studio.past`；[recent.js](../src/renderer/studio/recent.js)（L1–44）额外常驻第二个 Worker 与整套电路快照使内存翻倍；[documents.js](../src/renderer/studio/documents.js)（L12–35）`unsaved()` 每次将 `cfg`、`repeaterList`、`customWires` 全量 `JSON.stringify` 比对。
- **DOM 重建与 CSS 考古地层**：[styles.css](../src/renderer/styles.css)（3,040 行）含 14 个零散宽度断点、3 遍 `#grid.panning`、`.work` 先写完整 flex 后被 `display: contents` 作废、`#pulseInfo` 先写悬浮气泡后全归零、`@media (max-width: 700px)` 拆 4 处互盖；[index.html](../src/renderer/index.html)（934 行）含 324 个全局 ID、重复 SVG，且 `#pitch` 写在侧边栏启动时被 [ui.js](../src/renderer/studio/ui.js)（L130）瞬移进 `#balloon`；`circuit.js:94`/`selection.js:98`/`inspect.js:140` 每次切选或按 `±1` 半音都销毁重建静态下拉框或 25 个琴键 DOM。
- **明显算法/事件缺陷**：
  - [dragPlan.js](../src/renderer/studio/dragPlan.js)（L81–104）先 $O(N)$ 线性扫有序 `groups`，下一行对同一数组做二分查找，每次移动还重扫整条主线检查点；
  - [wirePlan.js](../src/renderer/studio/wirePlan.js)（L304–312、L364–418）拖线每走 1 格做 $O(N^2)$ 自身串电双重循环（已有 `seen`）加 $O(N^2)$ `recomputeFrom`；
  - [pencil.js](../src/renderer/studio/pencil.js)（L249–285）与 [timeline.js](../src/renderer/studio/timeline.js)（L206–256）隐式依赖 `app.js` 注册顺序在 capture 阶段抢事件；
  - [review.js](../src/renderer/studio/review.js)（L141）靠 `setTimeout(..., 60)` 赌 `rAF(home())` 时序；[review.js](../src/renderer/studio/review.js)（L42）直接将含异常文本的 `summary` 未转义拼进 `innerHTML`；
  - [input.js](../src/renderer/studio/input.js)（L289）硬编码 `studio.W - 260` 导致窄窗口 tooltip 负坐标越界；[viewport.js](../src/renderer/studio/viewport.js)（L427–432）同时绑 `window.resize` 和 `ResizeObserver` 重复重绘；播放时 30ms 定时器与 60fps rAF 双轨驱动重绘。

---

## 十、按收益排序的修复与清理路线图

### P0 · 立刻止血（小改动、高收益、消除丢稿与体积浪费）

1. **堵住丢稿与锁死 Bug**：补齐 `beforeunload` 与 Electron `win.on('close')` 未保存拦截；移除内存快照后的 `StudioFiles`/`sourceRevision` 重复查盘与 `original.slice(0, 1)`，同时取消 975 B 样曲 `extraResources` 绕路；将 `author`/`sample` 移出混音器全曲重算且禁止它们清空手工编辑；给自绘红石线补上删除命令。
2. **修复即刻可见的功能 Bug**：修 `智能推荐` 启用扩展钢琴时 `sample` 仍为 `false`；全端统一读取 `baseTps` 替代 48 处写死的 `20`；修 `review.js:218` 跳错 Tab；修 `onwheel` 忽略 `deltaY === 0` 导致触控板横滑误放大；修 `deploy-web.mjs:17` 远端页面检查与 `fresh-dist.cjs:43` 资产清单；给军鼓底座沙子补下方支撑块；升级钢琴资源包 `supported_formats` 覆盖 1.21.x。
3. **立刻瘦身 5+ MB**：删除 `package.json` 幽灵 `@rollup/rollup-*`（-2.72 MB）；压缩应用图标并消除双份拷贝（-2.05 MB）；删除 12 个已废弃前端文件与 `web/{index.html,app.js,style.css}`、打包排除 `dist/scripts/`；从 `out/web/index.html` 拆出 623 KB 源码包与重复内嵌音频（2–3 遍变 1 遍）、纯文本 Worker 免 Base64、将 `stb-vorbis` 改为仅 Safari/不支持 OGG 时按需加载。

### P1 · 打通 C 端核心体验（放得下、贴得出、听得真）

1. **接入已验证的同步折返布局**，解决中长曲 2,500–5,000 格直线放不下、跟不上与区块卸载断歌问题；补全三维球面 48 格听距判定。
2. **拓宽导出生态并补齐进游戏向导**：命令方块后端新增原版数据包（`.zip` / `.mcfunction`）导出，并修复命令链 97% 零矩阵、无条件空跑、`frames[0]` $O(F^2)$、`@a` 跨维度外放、3,663 格空气壳和旋转破坏问题；首屏恢复 Java 版 / Litematica 平台标识，导出完成页补全 Litematica 木棍粘贴模式 + `executeOperation` 绑键图文说明、金块坐标、`/tick rate` 与现场资源包下载按钮。
3. **统一音频与音色体验**：合并 3 套 `setInterval` 播放器（恢复 `tps`、同刻合并、`.stop()`、`visibilitychange` 暂停），改按需真实 `AudioContext` 解码与 2 个复用 `GainNode`；修正通道 9 鼓组 `note = 0`（恢复原速与鼓组区分）、修正 `prominence.ts` 防止鼓轨抢占 `z = 0`、统一 1 份乐器定义表消除中文译名冲突。
4. **明确移动端产品边界**：补齐双指缩放、长按菜单、可折叠底部面板并修正 390px 裁切与“空格暂停”文案，或者在手机窄屏默认收敛为「选曲 + 试听 + 调轨 + 导出」轻量流程，不强行开放桌面网格编辑器。

### P2 · 结构瘦身与长曲编辑性能

1. 移除 `@tonejs/midi`（仅保留 `midi-file` + 15 行 `ticksToSeconds`）与主进程 9 个无人调用的废弃 IPC / `SongTasks` / `devmode` 空转包装，合并写盘流程并同步更新 `smoke-ipc.cjs`、`verify-ui.cjs` 与 `docs/web.md`。
2. 改为常驻单生成 Worker + 单模拟 Worker（预览直接复用不杀不重算、打开 `.musicbox` 单步编译、删 `recent.js` 备用 Worker），移除 `planLayout` 5–10 遍全量物化、`hearing.ts` 二次遍历、`chooseRide` 空转、`RedstoneSim` 15 轮下降沿假振荡与 `bitArray.ts` 千万次 `BigInt` 分配。
3. 恢复画布静态瓦片缓存、修复 `textures.js` 种子与 `pitchName` 每帧拆串、合并 5 个工具布尔值为单枚举、清理 `styles.css` 历史覆盖层，并为空白创作补齐 BPM/小节网格、音轨静音/独奏与可预选音高/乐器的铅笔模式。
