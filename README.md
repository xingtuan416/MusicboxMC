# MusicboxMC

<p align="center">
  <img src="assets/icon.png" alt="MusicboxMC" width="120" height="120" />
</p>

<p align="center">
  <strong>把 MIDI 做成 Minecraft 里用音符盒演奏的红石音乐机。</strong><br />
  导入乐曲 → 点击生成 → 粘贴 <code>.litematic</code> → 接通红石，开始演奏。
</p>

<p align="center">
  <strong>简体中文</strong>　·　<a href="docs/README.en.md">English</a>
</p>

<p align="center">
  <a href="https://github.com/xingtuan416/MusicboxMC/releases/latest"><img alt="最新发布" src="https://img.shields.io/github/v/release/xingtuan416/MusicboxMC?color=2ea44f"></a>
  <a href="https://github.com/xingtuan416/MusicboxMC/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/xingtuan416/MusicboxMC/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="许可证：GPL-3.0-only" src="https://img.shields.io/badge/license-GPL--3.0--only-blue"></a>
</p>

<p align="center">
  <a href="https://xingtuan.dpdns.org/app/"><strong>在线制作 · 试听样曲</strong></a>　·　<a href="https://github.com/xingtuan416/MusicboxMC/releases/latest">下载 Windows 版</a>　·　<a href="https://xingtuan.dpdns.org/">xingtuan.dpdns.org</a>
</p>

打开[网页版](https://xingtuan.dpdns.org/app/)就能试听《红石序曲》，也可以导入自己的 MIDI。选好音轨，下载投影。乐谱只在本机处理。手机浏览器可以制作文件，播放需要 **Minecraft Java 版和 Litematica**，暂不支持基岩版。

[网页使用、接线与部署](docs/web.md) · [样曲 MIDI](test/fixtures/redstone-overture.mid) · [当前状态](docs/status.md)

![MusicboxMC 界面](docs/images/interface.png)

MusicboxMC 读取 MIDI 文件，编译成红石电路，再写成 Litematica 的 `.litematic`
投影。粘贴到世界里，在起点接上红石信号，乐曲就会演奏。

生成器把音符对齐到红石刻网格，用中继器安排间隔，用红石粉补齐各轨位置。直连红石粉在布局模型中不增加延迟。

## 下载

Windows x64。两个文件任选其一，均来自
[最新发布](https://github.com/xingtuan416/MusicboxMC/releases/latest)。

| 文件                                     | 说明                                                                        |
| ---------------------------------------- | --------------------------------------------------------------------------- |
| `MusicboxMC-Setup-<version>-win-x64.exe` | 安装包。可选安装目录，创建开始菜单与桌面快捷方式。                          |
| `MusicboxMC-<version>-win-x64.zip`       | 便携版。解压后直接运行 `MusicboxMC.exe`，偏好设置仍保存在系统用户数据目录。 |

`<version>` 是最新发布版本；实际文件名以 Releases 页面为准。

生成的是 Litematica **litematic v6**（`MinecraftDataVersion` 3700，对应 1.20.4）。
能否加载取决于所用 Litematica 是否支持读取 v6，并由 DataFixer 升级旧数据版本；
已在 Minecraft Java **1.17.1 – 26.3** 的对应 Litematica 组合中实机验证。
**1.16.5 及以下不可用。** 需要
[Litematica](https://masa.dy.fi/mcmods/client_mods/?mod=litematica) 模组来粘贴生成的投影。

## 快速上手

**网页**　点击[在线制作](https://xingtuan.dpdns.org/app/) → 播放 → 下载投影。查看结果区的相对坐标，粘贴出真实方块后启动。带「自动接线」的构建默认生成一个按钮，在金块上按一下即可。关闭后按各入口坐标手动接线。

**Windows v0.5.0**　可以导入自己的 MIDI，也可以用内置样曲直接检查与试听。支持旋律移调，鼓组音高保持不变。

1. **导入。** 打开程序，选择 `.mid` / `.midi` 文件。曲名、BPM、拍号、音轨与音符数会立即显示。
2. **调整。** 配置页可选乐器模式、红石布局，并设定同时发声的容量和音域处理方式。
3. **检查，再生成。** 直接打开**检查结果**页查看告警和红石布线。预览中的 X、Z 与投影坐标一致。
   拖动或按住 Shift 滚轮可以平移，也可以调整缩放。点击 **生成投影** 时，若尚未选择保存位置，
   程序会打开系统「另存为」窗口，确认后写入文件。

   ![红石布线](docs/images/preview.png)

4. **放置并播放。** 把 `.litematic` 放进 `.minecraft/schematics/`，在游戏里按 `M` 打开 Litematica 加载并放置。
   手动接线时，按完成页坐标给所有独立供电点同刻送电。命令方块模式在开启命令方块的世界中按 Start / Restart。
   若更改了基准 TPS，执行完成页显示的 `/tick rate` 命令以原速播放。

生成之后如果有什么需要留意的，**检查结果**页会逐条列出。每条能定位的警告都带一个
**在红石布线里定位**按钮，点一下就会跳到红石布线里对应的那一格并把它圈出来，不用自己去找。

## 核心特性

**自动接线与同步推进。** 网页「生成设置」和桌面「红石布局」均默认开启自动接线。多轨共用一个石质按钮，启动线路对齐各路延迟，无需强制合并。完成页显示按钮坐标，关闭后保留各入口坐标。长休止段的布线跟随各轨道的共同进度。启动和播放时请保持相关区块加载。命令方块沿用原有的启动方式。

**红石布局可选。** 配置页可以选择「横向分支」或「石顶铺粉」（默认）。
横向分支把和弦放在同一列，适合沿线跟听密集曲段。石顶铺粉让大和弦共用一个末级中继器，
轨道更窄，连续大和弦会沿播放方向拉长。两种布局都保留各音符盒的乐器底块与触发时间。

**多轨始终对齐。** 稀疏轨和密集轨每拍占用的格数不同，放任不管会在长曲中拉开几百格，
听起来就不再像同一次演奏。所有音轨都跟随一条共享的"曲中时刻 → X"参考线，用红石线
向前补齐，而补齐不改变任何音的触发时刻。

**可选并轨。** 相同乐器的音轨可以合并到一条主线。还有一个更严格的强制模式：全曲
所有音轨合成**一条**连通主线（不同乐器可以混在同一条线上），并在写文件前遍历
**实际方块连接**做校验——信号可达性、音符触发时刻、中继器锁定、支撑方块——结果
不成立就直接拒绝生成。

## 两种播放后端

默认后端生成音符盒红石电路，就是上面截图里的东西，也是你在世界里搭建时想要的。

此外有一个可选**命令方块播放**后端。它完全不放置音符盒、红石线或中继器：每个音符
变成一条 `playsound` 命令，在所有在线玩家的当前位置发声，按游戏刻量化。这解决了
电路绕不开的两件事——必须靠近才能听到，以及复音数受信号强度限制——代价是需要命令
方块，并且会给服务器带来负载。

值得一提的是，最直白的实现根本不可扩展：一个音符一个命令方块，会让一首 46291 音的
曲子变成 46308 个方块、348 KB 投影，而且命令链每个游戏刻都要把这些全部走一遍。本实现
把时刻表存成一张小表，再用**数量有界的复用命令**回放，同一首曲子只有 798 个方块、
链长 764、**27.9 KB**。

使用条件与已知限制见 [docs/command-playback.md](docs/command-playback.md)，长曲目请先读它。

## 乐器、音域，以及资源包是干什么的

单个音符盒只有两个八度。本项目支持 **16 种经典音符盒乐器**，其中 13 种用于旋律映射，另有底鼓、军鼓和踩镲，
每种从自己的 F# 锚点起算、覆盖两个八度；完整表见
[多乐器设计](docs/multi-instrument.md)。

**Minecraft 没有钢琴音色。** 泥土等大多数方块下面是 **harp（竖琴）** 采样，它最接近钢琴，
教程里常被当作钢琴；本项目的「钢琴音色」指的是 harp 采样加上配套资源包的五段替换。

界面有两种模式：

- **扩展竖琴音域（默认）**：钢琴/未识别轨用 bass、guitar、harp、flute、bell 五个槽拼出
  **F#1–F#7**；其它乐器保持原版；原生落在被占用的五种上的轨，换成相近的空闲音色
  （bass→didgeridoo、guitar→banjo、flute→bit、bell→chime）。
- **原版乐器**：每条轨跟随 MIDI 乐器，各两个八度；钢琴轨用 harp，**F#3–F#5**。

鼓通道逐音映射 GM 1 的 47 个标准鼓键，表外音符用轨道名兜底。其他通道按 GM 音色 → 轨道名 → 竖琴识别。选轨页会显示每条轨的识别结果。

配套资源包把扩展模式五个槽的声音事件替换成钢琴采样，让整个音域听起来像同一架钢琴。
**它是可选的**，装与不装生成的投影相同；**原版乐器模式不建议安装**，否则原生
bass/guitar/flute/bell 也会被换成钢琴。

资源包**已内置在应用里**。导出位置这一步有「保存（约 50 KB）」按钮。
完成页可点「获取资源包」。当成品使用扩展钢琴的外侧音色槽时，也会提示保存。把它放进 `.minecraft/resourcepacks/` 并在游戏里启用即可。
想直接下载的话，
[Release 页面](https://github.com/xingtuan416/MusicboxMC/releases/latest/download/MusicboxMC-piano-pack-1.20.4.zip)
也有。`v0.4.5` 的发行附件仍含旧版音色映射。

`npm run resourcepack:check` 校验内置包。加 `-- <pack.zip>` 可校验指定文件，要求 1.20.4 的资源包格式与五个音色映射同时匹配。

## 与 Note Block Studio 的区别

MusicboxMC 从现成的 MIDI 自动生成多轨对齐的红石电路，直接导出 `.litematic`。Note Block Studio 面向音符盒编曲，有逐音编辑和项目管理，也支持直接导出数据包和结构。 [OpenNBS 功能](https://noteblock.studio/features) · [OpenNBS 发布说明](https://github.com/OpenNBS/NoteBlockStudio/releases)

## 从源码构建

需要 Node.js 26 或更高版本。

```bash
git clone https://github.com/xingtuan416/MusicboxMC.git
cd MusicboxMC
npm ci
npm test
npm run build:web  # 单文件网页版，打开 out/web/index.html
npm start          # 先用 tsc 编译，然后启动 Electron
```

打包 Windows 产物需要 Windows 环境：

```bash
npm run dist       # NSIS 安装包 + 便携 zip，输出到 release/
npm run dist:dir   # 只出免安装目录，用于快速验证
```

`npm run check` 覆盖格式、lint、类型、测试与桌面构建。CI 还运行网页构建、Java 投影校验、钢琴资源包校验和 Windows 打包。网页另用 `npm run verify:web` 验证，需 Edge 与 JDK。

`src/core/` 下是纯逻辑引擎，不依赖 Electron 也不依赖 DOM，因此可以直接在 Node 里运行
和测试。布局、时序、NBT 与 litematic 代码都在那里，想改电路生成方式的话从这里读起。

## 文档

- [文档索引](docs/README.md) —— 全部设计文档的入口
- [体验评估、评论需求和推广计划](docs/optimization-report.md) · [网页版](docs/web.md)
- [产品与推广目标](docs/product-goals.md) · [当前项目状态](docs/status.md)
- [架构](docs/architecture.md) —— 分层、数据流、该改哪里
- [红石模型](docs/redstone-model.md) —— 拓扑、时序、对齐，以及**故意不做**的仿真
- [命令方块播放](docs/command-playback.md) —— 时刻表、命令链、预算与游戏内要求
- [Litematic 格式](docs/litematic-format.md) —— 位打包、索引顺序、区域规则
- [贡献指南](.github/CONTRIBUTING.md) · [更新日志](docs/CHANGELOG.md) · [安全策略](.github/SECURITY.md)

## 许可证

[GNU General Public License v3.0](LICENSE)。
