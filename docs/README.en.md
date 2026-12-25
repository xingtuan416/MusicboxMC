# MusicboxMC

<p align="center">
  <img src="../assets/icon.png" alt="MusicboxMC" width="120" height="120" />
</p>

<p align="center">
  <strong>Turn a MIDI file into a Minecraft redstone music schematic.</strong><br />
  Import a song, press generate, paste a <code>.litematic</code>, and listen.
</p>

<p align="center">
  <a href="../README.md">简体中文</a>　·　<strong>English</strong>
</p>

<p align="center">
  <a href="https://github.com/xingtuan416/MusicboxMC/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/xingtuan416/MusicboxMC?color=2ea44f"></a>
  <a href="https://github.com/xingtuan416/MusicboxMC/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/xingtuan416/MusicboxMC/actions/workflows/ci.yml/badge.svg"></a>
  <a href="../LICENSE"><img alt="License: GPL-3.0-only" src="https://img.shields.io/badge/license-GPL--3.0--only-blue"></a>
</p>

<p align="center">
  <a href="https://xingtuan.dpdns.org/app/"><strong>Try the web app</strong></a> · <a href="https://xingtuan.dpdns.org/">xingtuan.dpdns.org</a> (Chinese)
</p>

![The MusicboxMC interface](images/interface.png)

MusicboxMC reads a MIDI file, compiles it into a redstone circuit, and writes that
circuit as a Litematica `.litematic` schematic. With automatic wiring (enabled by default), paste the structure and press the stone
button on the gold block. With manual wiring, power all independent inputs on the same game tick.

The hard part is not placing note blocks, it is timing. The generator quantises
every note onto the redstone tick grid, works out the repeater delays that carry
the gap between groups, and pads tracks with redstone dust — which adds no delay —
so that independent tracks stay aligned instead of drifting apart over the length
of a song.

## Try it online

[Open MusicboxMC in your browser](https://xingtuan.dpdns.org/app/). Play the built-in 95-note example or choose a MIDI file. Select tracks and download the resulting schematic. Processing runs locally. Automatic wiring and synchronized track pacing are enabled by default. A phone can create the file. Playback requires Minecraft Java Edition and Litematica. Bedrock output is unavailable. [Sample MIDI](../test/fixtures/redstone-overture.mid) · [Web instructions in Chinese](web.md)

Windows v0.5.0 includes a demo, transposition, pre-export audition, automatic wiring and synchronized track pacing. Use the stone button on the gold block to start playback. Keep the playing area loaded.

## Download

Windows x64. Grab either file from the
[latest release](https://github.com/xingtuan416/MusicboxMC/releases/latest).

| File                                     | What it is                                                                      |
| ---------------------------------------- | ------------------------------------------------------------------------------- |
| `MusicboxMC-Setup-<version>-win-x64.exe` | Installer. Choose a directory, get Start menu and desktop shortcuts.            |
| `MusicboxMC-<version>-win-x64.zip`       | Unzip and run `MusicboxMC.exe`. Preferences use the system user data directory. |

`<version>` is the latest release; the exact filenames are on the Releases page.

Output is Litematica **litematic v6** (`MinecraftDataVersion` 3700, for 1.20.4).
Whether it loads depends on the Litematica build supporting v6 reads and upgrading the
older data version through DataFixer. It has been checked in game with the matching
Litematica builds for Minecraft Java **1.17.1 – 26.3**. **1.16.5 and below will not
work.** You also need the
[Litematica](https://masa.dy.fi/mcmods/client_mods/?mod=litematica) mod to paste
what it generates.

> **The interface is currently in Chinese.** Other locales are not implemented yet.
> The schematic it generates is language-independent.

## Quick start

1. **Import.** Open the app and pick a `.mid` or `.midi` file. It shows the tempo,
   time signature, track list and note count straight away.
2. **Adjust.** Most songs need nothing changed. The settings that matter are `dMax`
   — how wide one chord column may be — and what to do with notes outside the
   covered range.
3. **Check, then generate.** Open **Check results** to preview the wiring and review warnings.
   The X and Z rulers use schematic coordinates. Drag or hold Shift while scrolling to pan,
   and use the zoom slider to adjust cell size. When you click **Generate** without a selected
   location, the system Save As dialog asks where to write the file.

   ![The redstone wiring view](images/preview.png)

4. **Paste.** Put the `.litematic` in `.minecraft/schematics/`, load it with
   Litematica in game and follow the start instructions on the result screen. Toggle automatic wiring under Redstone Layout when you need manual inputs. For command playback, enable command blocks and press Start / Restart.
   If you changed the base TPS, run the `/tick rate` command shown on the result screen to keep the original tempo.

If anything needs attention afterwards, the **check results** step lists it. Every
warning that has a location carries a **locate in the wiring view** button: one click
opens the wiring view centred on that cell, with the cell ringed — no hunting for it
by hand.

## What it does

**Automatic wiring and synchronized pacing.** Both the web app and desktop app enable automatic wiring by default, feeding all independent redstone lines from one stone button on a gold block with matched repeater delays. Disable it to keep separate manual inputs. Long rest segments pace their dust along the shared progress of active tracks without changing musical timing.

**Two redstone layouts.** Select the lateral layout or the default
smooth-stone conveyor in the configuration step. The lateral layout fits dense
chords into a shorter run along X and uses more space across the tracks. The
conveyor shares one timing repeater among all notes in a chord, trading that
width for a longer run along X.

**Tracks that stay together.** A sparse track and a dense one consume different
numbers of cells per beat. Left alone they drift hundreds of cells apart and the
song stops sounding like one performance. Every track follows a shared time-to-X
reference line, padded forward with dust, which never changes when a note fires.

**Merging, if you want it.** Tracks that share an instrument can be merged onto one
line. There is also a stricter mode that builds **one** connected spine for the whole
song (different instruments can share that line), audits the block graph it actually
produced — reachability, exact trigger ticks, repeater locking, support blocks — and
refuses to write a file when the result would not work.

## Two playback backends

The default backend builds a redstone circuit of note blocks. It is what the
screenshots show, and it is what you want if you are building in a world.

There is also an opt-in **command block playback** backend. It places no note
blocks, dust or repeaters at all: every note becomes a `playsound` command, run for
each player at their own position and quantised to game ticks. That removes the two
things a circuit cannot escape — you must be near it to hear it, and its polyphony
is capped by signal strength — at the cost of needing command blocks and loading the
server.

It is worth knowing that the obvious implementation does not scale. One command
block per note turns a 46,000-note song into 46,308 blocks and a 348 KB schematic,
and the chain then walks all of it every tick. This implementation stores the
schedule as a small table and replays it through a bounded number of reused
commands, which keeps the same song at 798 blocks, 764 chain steps and **27.9 KB**.

Requirements and limitations are in
[docs/command-playback.md](command-playback.md); read it before planning
anything long.

## Instruments, range, and what the resource pack is for

A note block spans two octaves. MusicboxMC supports **16 classic note-block
instruments**, with 13 melodic mappings starting at their respective F# anchors
and three drum mappings at note 0. The full table, GM map and detection rules are in
[the multi-instrument design](multi-instrument.md).

**Minecraft has no piano instrument.** Dirt and most other blocks play the **harp**
sample, which is the closest thing and is what tutorials usually call piano. This
project's "piano" is the harp sample plus the companion pack's five-slot replacement.

The interface has two modes:

- **Extended harp range** (default): piano and unidentified tracks use bass, guitar,
  harp, flute and bell to reach **F#1–F#7**; other instruments stay native; tracks
  natively using one of those five are replaced with the closest free timbre
  (bass→didgeridoo, guitar→banjo, flute→bit, bell→chime).
- **Native instruments**: every track follows its MIDI instrument across its own two
  octaves; a piano track uses harp, **F#3–F#5**.

The percussion channel maps all 47 GM 1 drum keys by note number and uses the track
name for keys outside that range. Other channels use GM program → track name → harp. The track step displays
the result for each track.

A companion resource pack replaces the five extended-mode sound events with piano
samples, so the whole range sounds like a single piano. **It is optional**, and the
schematic is identical either way. **It is not recommended in native mode**, where it
would also replace native bass, guitar, flute and bell.

The pack **ships inside the application**. A _Save (about 50 KB)_ button sits on the
export step. The result screen also has a _Get resource pack_ button and prompts you when the song uses an outer piano slot. Put the file in
`.minecraft/resourcepacks/` and enable it in game. It is also on the
[release page](https://github.com/xingtuan416/MusicboxMC/releases/latest/download/MusicboxMC-piano-pack-1.20.4.zip)
for direct download. The `v0.4.5` release asset still uses the old sound mapping.

`npm run resourcepack:check` validates the bundled pack. Append `-- <pack.zip>` to check a specific file for Minecraft 1.20.4 metadata and the five expected sound mappings.

## How this compares to Note Block Studio

MusicboxMC arranges a MIDI file into a synchronized redstone circuit and exports it as `.litematic`. Note Block Studio is an editor for composing and adjusting note block music, with direct exports for data packs and structures. [OpenNBS features](https://noteblock.studio/features) · [OpenNBS release notes](https://github.com/OpenNBS/NoteBlockStudio/releases)

## Building from source

Node.js 26 or newer.

```bash
git clone https://github.com/xingtuan416/MusicboxMC.git
cd MusicboxMC
npm ci
npm test
npm start          # compiles with tsc, then launches Electron
```

Packaging a Windows build needs Windows:

```bash
npm run dist       # NSIS installer plus a portable zip, into release/
npm run dist:dir   # unpacked directory only, much faster for testing
```

`npm run check` runs formatting checks, lint, type checking, tests and the desktop build. CI also builds the web app and verifies Java compatibility, the resource pack and Windows packaging. Build the standalone page with `npm run build:web` and open `out/web/index.html`. Run `npm run verify:web` with Edge and a JDK for offline browser checks.

The engine under `src/core/` is pure logic with no Electron or DOM dependency, so it
runs and is tested in plain Node. That is where the layout, timing, NBT and litematic
code lives, and the part worth reading if you want to change how a circuit is built.

## Documentation

- [Documentation index](README.md) — every design document in one place
- [Architecture](architecture.md) — layering, data flow, where to change what
- [The redstone model](redstone-model.md) — topology, timing, alignment, and
  what is deliberately not simulated
- [Command playback](command-playback.md) — the schedule, the chain, the
  budgets, and the in-game requirements
- [Litematic format](litematic-format.md) — bit packing, index order, region
  rules
- [Contributing](../.github/CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [Security](../.github/SECURITY.md)

## License

[GNU General Public License v3.0](../LICENSE).
