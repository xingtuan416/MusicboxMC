# 多乐器支持

> 设计记录保留在此，便于查锚点、映射和实现规则。
> 最后更新于 2027-01-01

## 1. 背景

### 1.1 多乐器支持前的钢琴映射

最初的生成器按音高把每个音分给 A–E 五个槽。这个映射仍用于扩展音域中的钢琴轨，也用于省略 `assignments` 的底层调用。

| 槽  | 底块     | 音色   | 锚点           |
| --- | -------- | ------ | -------------- |
| A   | 橡木木板 | bass   | F#1（MIDI 30） |
| B   | 白色羊毛 | guitar | F#2（MIDI 42） |
| C   | 泥土     | harp   | F#3（MIDI 54） |
| D   | 黏土     | flute  | F#4（MIDI 66） |
| E   | 金块     | bell   | F#5（MIDI 78） |

这套设计是为**纯钢琴曲**服务的：一架钢琴的音域超过两个八度，所以用五个槽拼出 F#1–F#7，再靠配套资源包把这五段统一成钢琴采样。

当前多乐器流程由每条轨的 `assignments` 驱动，具体模式见第 2 节。

### 1.2 一个容易混淆的事实：Minecraft 没有钢琴音色

原版**没有**叫「钢琴」的音符盒乐器。泥土（以及大多数非乐器方块）下面的音符盒发的是 **harp（竖琴）** 采样；它和钢琴最接近，教程和社区普遍把它当钢琴用，很多教程干脆把两者混着说。本项目的「钢琴音色」一直指的是「harp 采样 + 配套资源包对这五个槽的钢琴替换」，不是原版存在钢琴。

这条要写进文档和代码注释，避免以后再把 harp 写成 piano。

### 1.3 目标

- 让每条 MIDI 轨按它真正的乐器发声，覆盖 16 种经典音符盒乐器（13 种旋律映射和 3 种鼓映射）。
- 保留现有的「扩展竖琴音域」能力，纯钢琴文件的行为不变。
- Studio 的「乐器方案」默认选择「原版乐器」。可手动改为「扩展钢琴音域」，或选「智能推荐」让程序在两种映射中选择。初值见 `src/renderer/studio/settings.js`，自动选择入口见 `web/worker.ts`。
- 红石后端和命令方块后端都支持。
- 提供可回归的 16 轨测试夹具。

### 1.4 非目标

- 不做 1.21.2+ 的 4 种铜制 trumpet（trumpet / exposed / weathered / oxidized）。项目 litematic 数据版本是 1.20.4，加它们会牺牲 1.17.1–1.20 的兼容性。
- 不做 mob head 乐器、不做自定义音色包。
- 不改电路拓扑、时序、对齐算法。
- 不在这一轮做「每条轨手动改乐器」的 UI；先做自动识别 + 只读展示（评审点 7）。

## 2. 两种模式

### 2.1 原版乐器

每条轨按识别出的乐器发声，各用各的底块，各限定在自己的两个八度内。钢琴轨就是 harp，F#3–F#5。

### 2.2 扩展钢琴音域

- **钢琴 / 未识别轨**：沿用现在的五槽扩展，按音高分到 A–E，覆盖 F#1–F#7。
- **其余 11 种乐器**（chime、xylophone、iron_xylophone、cow_bell、didgeridoo、bit、banjo、pling、basedrum、snare、hat）：保持原版音色，正常播放。
- **原生落在被占用的 5 种乐器上的轨道**（bass、guitar、flute、bell）：不强行改回钢琴，而是换成音色/音域最接近的**空闲**乐器，见 3.3。这是你补充的「找相近音色来替，比用竖琴替换好听」。
- **原生 harp**：它就是钢琴音色本身，直接走五槽扩展。

### 2.3 模式对照

| 识别结果               | 原版乐器模式   | 扩展竖琴音域模式   |
| ---------------------- | -------------- | ------------------ |
| harp / 未识别          | harp           | 五槽钢琴扩展       |
| bass                   | bass           | didgeridoo（替代） |
| guitar                 | guitar         | banjo（替代）      |
| flute                  | flute          | bit（替代）        |
| bell                   | bell           | chime（替代）      |
| chime                  | chime          | chime              |
| xylophone              | xylophone      | xylophone          |
| iron_xylophone         | iron_xylophone | iron_xylophone     |
| cow_bell               | cow_bell       | cow_bell           |
| didgeridoo             | didgeridoo     | didgeridoo         |
| bit                    | bit            | bit                |
| banjo                  | banjo          | banjo              |
| pling                  | pling          | pling              |
| basedrum / snare / hat | 原样           | 原样               |

### 2.4 资源包

配套资源包仍然保留，只服务于「扩展竖琴音域」的五槽。它替换的是 bass / guitar / harp / flute / bell 五个 sound event，所以：

- 扩展模式：装包后五槽听起来像同一架钢琴，推荐安装。
- 原版模式：**不建议装**。装了以后，原生的 bass / guitar / flute / bell 也会被替换成钢琴，反而不是原版音色。界面要在原版模式下提示这一点，并且只在扩展模式导出后弹「保存资源包」的提示。

## 3. 乐器数据

### 3.1 16 种乐器

数据来源：[Minecraft Wiki: Note Block](https://minecraft.wiki/w/Note_Block)。锚点是 `note=0` 时对应的 MIDI 音高。

| 乐器           | 底块             | 音域    | 锚点 | MIDI 旋律映射 |
| -------------- | ---------------- | ------- | ---- | ------------- |
| harp           | 泥土（多数方块） | F#3–F#5 | 54   | 是            |
| bass           | 木头             | F#1–F#3 | 30   | 是            |
| didgeridoo     | 南瓜             | F#1–F#3 | 30   | 是            |
| guitar         | 羊毛             | F#2–F#4 | 42   | 是            |
| flute          | 黏土             | F#4–F#6 | 66   | 是            |
| cow_bell       | 灵魂沙           | F#4–F#6 | 66   | 是            |
| bell           | 金块             | F#5–F#7 | 78   | 是            |
| chime          | 浮冰             | F#5–F#7 | 78   | 是            |
| xylophone      | 骨块             | F#5–F#7 | 78   | 是            |
| iron_xylophone | 铁块             | F#3–F#5 | 54   | 是            |
| bit            | 绿宝石块         | F#3–F#5 | 54   | 是            |
| banjo          | 干草块           | F#3–F#5 | 54   | 是            |
| pling          | 萤石             | F#3–F#5 | 54   | 是            |
| basedrum       | 石头             | 无      | —    | 否            |
| snare          | 沙子             | 无      | —    | 否            |
| hat            | 玻璃             | 无      | —    | 否            |

### 3.2 鼓的映射音高

Java 1.20.4 对 basedrum、snare、hat 同样按音符盒的 `note` 值调音。`NoteBlock.triggerEvent` 使用 `2 ** ((note - 12) / 12)`，这三种声音在 `NoteBlockInstrument` 中属于可调音的 `BASE_BLOCK` 类型。[Mojang 1.20.4 版本清单与官方映射](https://piston-meta.mojang.com/v1/packages/4d0b218aac37f052c75d0a5edac9ae9d09674a5d/1.20.4.json)

本项目把这三种鼓统一映射到 `note=0`。命令后端对应使用 `pitch=0.5`，与红石音符盒的采样倍率一致。

### 3.3 扩展模式的替代表

| 原生乐器 | 扩展模式替代 | 理由                                                                     |
| -------- | ------------ | ------------------------------------------------------------------------ |
| bass     | didgeridoo   | 同为 F#1–F#3 的低音；didgeridoo 是空闲乐器                               |
| guitar   | banjo        | 同为拨弦；banjo 是空闲乐器                                               |
| flute    | bit          | bit 是单簧管/合成音色，最接近管乐；cow_bell 音域相同但音色是钟，列为备选 |
| bell     | chime        | 同为钟琴类，音域完全相同                                                 |
| harp     | 不替代       | harp 就是钢琴扩展本身                                                    |

替代只发生在「扩展竖琴音域」模式；原版模式全部用原生乐器。

## 4. 乐器识别

### 4.1 优先级

先识别 GM 打击乐通道（零基 9，通常显示为第 10 通道），其余通道使用旋律 GM 音色表。

1. **通道 9（打击乐）**
   - 按第 4.2 节逐音映射全部 47 个 GM 1 鼓键。
   - 超出 35–81 的音符改用轨道名识别。仍无法匹配的音符会丢弃，并汇总成一条警告。
2. **非通道 9**
   - GM 音色号查 4.4 的表；查到就用。
   - 查不到（音色号缺失或不在表里）→ 查轨道名。
   - 都不行 → harp。

`parseMidi` 读取原始 MTrk 事件，先按通道和音高配对按下与松开，再按通道和按下时的 program 归组。每个逻辑轨继承源轨名。Format 0 的单条 MTrk 因此也能形成多个 `TrackModel`。

### 4.2 通道 9 的标准鼓键

GM 1 用 MIDI 键号选择打击乐音色。MusicboxMC 用下表的音符盒声音近似，同组音符使用同一个音色。牛铃 56 直接映射，混在任意鼓轨里都能保留。各组统一写 `note=0`。[MIDI 协会的鼓键映射说明](https://midi.org/midi-ci-profile-for-default-drum-note-map) · [Yamaha 标准鼓组键号表](https://download.yamaha.com/files/tcm%3A39-318145)

| 音符盒   | MIDI 键号                                            | 常见声音                     |
| -------- | ---------------------------------------------------- | ---------------------------- |
| basedrum | 35、36、41、43、45、47、48、50、61、64、66           | 底鼓、通通鼓、低音手鼓       |
| snare    | 37–40、60、62、63、65、78、79                        | 边击、军鼓、拍手、高音手鼓   |
| hat      | 42、44、46、49、51、52、54、55、57–59、69、70、73–77 | 踩镲、吊镲、沙锤、刮瓜、木块 |
| cow_bell | 53、56、67、68                                       | 镲铃、牛铃、阿哥哥铃         |
| pling    | 71、72                                               | 哨音                         |
| chime    | 80、81                                               | 三角铁                       |

### 4.3 轨道名别名（按最长匹配优先）

匹配时先查最具体的词，避免「Bass Drum」被当成「Bass」、「Iron Xylophone」被当成「Xylophone」、「Cow Bell」被当成「Bell」。英文按词边界匹配，避免「Contrabass」误中「bass」；中文按子串匹配。

| 乐器           | 英文别名                                                                                             | 中文别名                                                               |
| -------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| basedrum       | bass drum, basedrum, bassdrum, kick                                                                  | 底鼓, 大鼓                                                             |
| snare          | snare                                                                                                | 军鼓, 小鼓                                                             |
| hat            | hi-hat, hihat, click, hat                                                                            | 踩镲, 镲                                                               |
| iron_xylophone | iron xylophone, vibraphone                                                                           | 铁木琴, 颤音琴                                                         |
| cow_bell       | cow bell, cowbell                                                                                    | 牛铃                                                                   |
| xylophone      | xylophone, marimba                                                                                   | 木琴, 马林巴                                                           |
| chime          | chime, glockenspiel                                                                                  | 钟琴                                                                   |
| bell           | bell, tubular bells, bells                                                                           | 铃, 钟                                                                 |
| flute          | flute, piccolo, recorder                                                                             | 长笛, 短笛, 竖笛                                                       |
| guitar         | guitar                                                                                               | 吉他                                                                   |
| banjo          | banjo, sitar, shamisen, koto                                                                         | 班卓, 西塔琴, 三味线, 筝                                               |
| didgeridoo     | didgeridoo                                                                                           | 迪吉里杜管                                                             |
| bit            | bit, square, synth, violin, viola, fiddle, organ, choir, strings, sax, saxophone, oboe, english horn | 比特, 方波, 合成, 小提琴, 中提琴, 弦乐, 管风琴, 萨克斯, 双簧管, 单簧管 |
| pling          | pling, electric piano, e.piano, e. piano                                                             | 电钢琴                                                                 |
| bass           | bass, timpani                                                                                        | 贝斯, 低音, 定音鼓                                                     |
| harp           | harp, piano, harpsichord                                                                             | 竖琴, 钢琴                                                             |

完整别名表以 `src/core/palette/instrumentMap.ts` 为准；这里只列常用项。

### 4.4 GM 128 音色映射表

GM 程序号采用零基编号。映射优先保留音高与大致音区，音色由可用的音符盒采样近似。定音鼓和旋律通鼓在旋律通道使用低音映射，保留输入的音程。

| #   | GM 音色                 | 音符盒乐器     |
| --- | ----------------------- | -------------- |
| 0   | Acoustic Grand Piano    | harp           |
| 1   | Bright Acoustic Piano   | harp           |
| 2   | Electric Grand Piano    | harp           |
| 3   | Honky-tonk Piano        | harp           |
| 4   | Electric Piano 1        | pling          |
| 5   | Electric Piano 2        | pling          |
| 6   | Harpsichord             | harp           |
| 7   | Clavinet                | pling          |
| 8   | Celesta                 | chime          |
| 9   | Glockenspiel            | chime          |
| 10  | Music Box               | pling          |
| 11  | Vibraphone              | iron_xylophone |
| 12  | Marimba                 | xylophone      |
| 13  | Xylophone               | xylophone      |
| 14  | Tubular Bells           | bell           |
| 15  | Dulcimer                | banjo          |
| 16  | Drawbar Organ           | bit            |
| 17  | Percussive Organ        | bit            |
| 18  | Rock Organ              | bit            |
| 19  | Church Organ            | bit            |
| 20  | Reed Organ              | bit            |
| 21  | Accordion               | bit            |
| 22  | Harmonica               | bit            |
| 23  | Tango Accordion         | bit            |
| 24  | Acoustic Guitar (nylon) | guitar         |
| 25  | Acoustic Guitar (steel) | guitar         |
| 26  | Electric Guitar (jazz)  | guitar         |
| 27  | Electric Guitar (clean) | guitar         |
| 28  | Electric Guitar (muted) | guitar         |
| 29  | Overdriven Guitar       | bit            |
| 30  | Distortion Guitar       | bit            |
| 31  | Guitar Harmonics        | pling          |
| 32  | Acoustic Bass           | bass           |
| 33  | Electric Bass (finger)  | bass           |
| 34  | Electric Bass (pick)    | bass           |
| 35  | Fretless Bass           | bass           |
| 36  | Slap Bass 1             | bass           |
| 37  | Slap Bass 2             | bass           |
| 38  | Synth Bass 1            | bass           |
| 39  | Synth Bass 2            | bass           |
| 40  | Violin                  | bit            |
| 41  | Viola                   | bit            |
| 42  | Cello                   | didgeridoo     |
| 43  | Contrabass              | didgeridoo     |
| 44  | Tremolo Strings         | bit            |
| 45  | Pizzicato Strings       | guitar         |
| 46  | Orchestral Harp         | harp           |
| 47  | Timpani                 | bass           |
| 48  | String Ensemble 1       | bit            |
| 49  | String Ensemble 2       | bit            |
| 50  | SynthStrings 1          | bit            |
| 51  | SynthStrings 2          | bit            |
| 52  | Choir Aahs              | bit            |
| 53  | Voice Oohs              | bit            |
| 54  | Synth Voice             | bit            |
| 55  | Orchestra Hit           | bit            |
| 56  | Trumpet                 | bit            |
| 57  | Trombone                | didgeridoo     |
| 58  | Tuba                    | didgeridoo     |
| 59  | Muted Trumpet           | bit            |
| 60  | French Horn             | bit            |
| 61  | Brass Section           | bit            |
| 62  | SynthBrass 1            | bit            |
| 63  | SynthBrass 2            | bit            |
| 64  | Soprano Sax             | bit            |
| 65  | Alto Sax                | bit            |
| 66  | Tenor Sax               | bit            |
| 67  | Baritone Sax            | bit            |
| 68  | Oboe                    | bit            |
| 69  | English Horn            | bit            |
| 70  | Bassoon                 | didgeridoo     |
| 71  | Clarinet                | bit            |
| 72  | Piccolo                 | flute          |
| 73  | Flute                   | flute          |
| 74  | Recorder                | flute          |
| 75  | Pan Flute               | flute          |
| 76  | Blown Bottle            | flute          |
| 77  | Shakuhachi              | flute          |
| 78  | Whistle                 | flute          |
| 79  | Ocarina                 | flute          |
| 80  | Lead 1 (square)         | bit            |
| 81  | Lead 2 (sawtooth)       | bit            |
| 82  | Lead 3 (calliope)       | bit            |
| 83  | Lead 4 (chiff)          | bit            |
| 84  | Lead 5 (charang)        | bit            |
| 85  | Lead 6 (voice)          | bit            |
| 86  | Lead 7 (fifths)         | bit            |
| 87  | Lead 8 (bass + lead)    | bit            |
| 88  | Pad 1 (new age)         | harp           |
| 89  | Pad 2 (warm)            | bit            |
| 90  | Pad 3 (polysynth)       | bit            |
| 91  | Pad 4 (choir)           | bit            |
| 92  | Pad 5 (bowed)           | bit            |
| 93  | Pad 6 (metallic)        | chime          |
| 94  | Pad 7 (halo)            | chime          |
| 95  | Pad 8 (sweep)           | chime          |
| 96  | FX 1 (rain)             | pling          |
| 97  | FX 2 (soundtrack)       | chime          |
| 98  | FX 3 (crystal)          | chime          |
| 99  | FX 4 (atmosphere)       | chime          |
| 100 | FX 5 (brightness)       | pling          |
| 101 | FX 6 (goblins)          | bit            |
| 102 | FX 7 (echoes)           | pling          |
| 103 | FX 8 (sci-fi)           | pling          |
| 104 | Sitar                   | banjo          |
| 105 | Banjo                   | banjo          |
| 106 | Shamisen                | banjo          |
| 107 | Koto                    | banjo          |
| 108 | Kalimba                 | pling          |
| 109 | Bag Pipe                | didgeridoo     |
| 110 | Fiddle                  | bit            |
| 111 | Shanai                  | bit            |
| 112 | Tinkle Bell             | bell           |
| 113 | Agogo                   | cow_bell       |
| 114 | Steel Drums             | xylophone      |
| 115 | Woodblock               | hat            |
| 116 | Taiko Drum              | basedrum       |
| 117 | Melodic Tom             | bass           |
| 118 | Synth Drum              | snare          |
| 119 | Reverse Cymbal          | hat            |
| 120 | Guitar Fret Noise       | guitar         |
| 121 | Breath Noise            | flute          |
| 122 | Seashore                | harp           |
| 123 | Bird Tweet              | flute          |
| 124 | Telephone Ring          | bell           |
| 125 | Helicopter              | didgeridoo     |
| 126 | Applause                | snare          |
| 127 | Gunshot                 | basedrum       |

运行时使用 `src/core/palette/instrumentMap.ts` 的映射。扩展模式如需避开资源包占用的音色，再按第 3.3 节替换。

## 5. 音高映射

### 5.1 公式

对有音高的乐器，锚点为 `A`：

```
note = midi + 12 * transpose + 12 * k - A
```

`k` 是整轨八度偏移，同一轨统一。`note` 必须落在 0–24。

### 5.2 整轨八度选择

1. 先按 5.1 试 `k = -2..2`。
2. 选「超界音符最少」的 `k`；并列时选 `|k|` 最小的。
3. 如果存在让整轨都落在 0–24 的 `k`，就用它。
4. 如果整轨跨度超过 24 个半音，没有任何 `k` 能全放下：选超界最少的，剩下的音按现有 `outOfRange` 策略逐个兜底。

这对应你选的「整轨先选一个八度偏移，个别音再兜底」。它优先保持旋律轮廓，代价是个别轨整体升降八度。

### 5.3 个别音兜底

- `warn` / `octave`：把该音移回音域（最近的整八度），`warn` 逐条报告，`octave` 只累计到 `rangeShift`。
- `clamp`：拉到 0 或 24。
- `drop`：不放置，报告。

### 5.4 本文件的逐轨结果

| 轨  | 原生乐器       | 原版模式 `k` | 原版模式实际音高        | 扩展模式乐器   | 扩展模式 `k` |
| --- | -------------- | ------------ | ----------------------- | -------------- | ------------ |
| 0   | harp           | 0            | 60–74                   | 钢琴五槽       | —            |
| 1   | flute          | +1           | 72–86                   | bit            | 0（60–74）   |
| 2   | chime          | +2           | 88–96                   | chime          | +2           |
| 3   | bit            | 0            | 72–77                   | bit            | 0            |
| 4   | pling          | −1           | 60–72                   | pling          | −1           |
| 5   | xylophone      | +1           | 84–96                   | xylophone      | +1           |
| 6   | iron_xylophone | 0            | 53 单音 +12，其余 54–72 | iron_xylophone | 同左         |
| 7   | bell           | +2           | 84–91                   | chime          | +2           |
| 8   | guitar         | −1           | 43–60                   | banjo          | 0（55–72）   |
| 9   | banjo          | 0            | 64–78，79 单音 −12      | banjo          | 同左         |
| 10  | bass           | −1           | 36–50                   | didgeridoo     | −1           |
| 11  | didgeridoo     | 0            | 36–43                   | didgeridoo     | 0            |
| 12  | basedrum       | —            | 固定                    | basedrum       | —            |
| 13  | snare          | —            | 固定                    | snare          | —            |
| 14  | hat            | —            | 固定                    | hat            | —            |
| 15  | cow_bell       | +1           | 68（G#4）               | cow_bell       | +1           |

这张表也说明为什么需要「整轨偏移」：guitar 和 bass 在原版模式下会整体降八度；如果你更希望保留多数音、只折叠少数超界音，这条规则需要改（评审点 3）。

### 5.5 打击乐

鼓通道跳过 5.2 的八度选择。映射音写 `note=0`，命令后端换算为 `pitch=0.5`。被丢弃的鼓音符按轨汇总成一条警告。

## 6. 两端实现与回归

- `src/core/midi/parse.ts` 先在原始音轨中按通道和键号配对，按按下时的 GM 音色归组。未声明时保留 `undefined`，显式 GM 0 仍显示钢琴。
- `src/main/pipeline.ts` 在自动八度适配前给旋律应用一次整曲半音偏移，保留通道 9 的键号。`assignTracks` 的结果交给红石布局和命令后端。网页允许手动选乐器并继续智能合并。
- 超域总数等于自动八度适配后仍需处理、最终被调整或跳过的音符数。试听使用投影实际的触发刻与音高。命令倍率为 `2 ** ((note - 12) / 12)`，三个固定打击乐器的 `note=0` 对应 0.5。
- `test/fixtures/happy-birthday-16.mid` 包含 16 种经典乐器、346 个音符，含鼓通道的 Cow Bell。运行 `npx vitest run test/multiInstrument.test.ts test/transpose.test.ts test/webGeneration.test.ts` 复测。用 `npm run resourcepack:check` 核对钢琴资源包的五个声音事件。

[网页版操作说明](web.md) · [命令播放](command-playback.md) · [当前限制](known-issues.md)
