# Architecture

MusicboxMC turns a MIDI file into a Minecraft `.litematic` schematic that plays
redstone music. This document describes how the code is organised and where to
make a change.

## Layering

```
src/
├── core/         pure logic, no Electron and no DOM
│   ├── midi/         MIDI bytes  -> SongModel
│   ├── tempo/        seconds <-> game ticks, speed conversion table
│   ├── palette/      MIDI track -> instrument, pitch -> note value, block choices
│   ├── layout/       SongModel   -> redstone circuit (placements)
│   ├── command/      SongModel   -> command-block player (alternative backend)
│   ├── nbt/          NBT tag model, big-endian reader/writer
│   └── litematic/    placements  -> .litematic bytes (region packing, gzip)
├── main/         Electron main process: file dialogs, IPC handlers, orchestration
├── preload/      contextBridge surface exposed to the renderer
└── renderer/     the GUI: plain DOM + Canvas, no framework
```

The desktop renderer is plain ES modules with no build step: `app.js` is the entry point
and imports the rest. Electron serves it over a custom `app://` scheme rather than
`file://`, because Chromium refuses to load module scripts from a `file://` page —
the origin is opaque. Registering the scheme as standard and secure fixes that, and
keeps the renderer off the file system besides.

Dependency direction is strictly one way: `core` knows nothing about `main`,
`preload` or `renderer`. That is what makes the whole engine testable in plain
Node — see the suite under `test/`, which imports `src/core/**` directly and
never boots Electron.

## Data flow

```
file.mid
  │  core/midi/parse.ts
  ▼
SongModel                       { tracks: TrackModel[], tempos, ppq, ... }
  │
  ├─ core/layout/index.ts  ──►  LayoutResult  { tracks: TrackSkeleton[], size, min, warnings }
  │     │  core/layout/track.ts       one track: main line, chord branches, taps, rest pacing
  │     │  core/layout/forced.ts      one spine for the whole song (opt-in)
  │     └─ core/layout/startWiring.ts single stone-button start distribution (default on)
  │
  └─ core/command/index.ts  ──►  CommandPlaybackResult { region, info, warnings }
        (independent backend; does not go through layout/)

LayoutResult
  │  core/layout/regions.ts   per-track regions, split into bands when a taller
  │                            track's box would swallow another track's blocks
  ▼
RegionData[]                    { position, size, blocks[], tileEntities[] }
  │  core/litematic/serialize.ts  palette, bit packing, NBT tree
  ▼
.litematic (gzip)
```

`src/main/service.ts` exposes the desktop API. `analyze.ts` reads the file and calls the shared metadata code in `summary.ts`. `generate.ts` handles Node file I/O, measurement, recommendation and compression. The desktop worker can reuse a checked layout when the file revision and options match. A native save dialog authorizes the exact destination.

Both frontends call `prepareSong` in `src/main/pipeline.ts`. It returns diagnostics, audition events and a deferred encoder producing raw NBT bytes. `src/core/litematic/serialize.ts` shares the palette, indexing, bit packing and Modified UTF-8 writer. Node uses zlib. The web worker uses CompressionStream.

`web/app.js` controls the standalone browser UI. `web/worker.ts` receives one File and one option snapshot per calculation. Changing either terminates the old worker, stops playback and revokes the download URL. The worker returns a compressed Blob and lightweight summaries. Vite bundles the two browser entry points into `out/web/index.html` with local samples and notices. See [web deployment](web.md).

## Module responsibilities

| module           | responsible for                                                             | not responsible for            |
| ---------------- | --------------------------------------------------------------------------- | ------------------------------ |
| `core/midi`      | decoding the MIDI container, normalising notes to seconds                   | quantisation, pitch mapping    |
| `core/tempo`     | the game-tick grid and the speed table                                      | reading tempo events from MIDI |
| `core/palette`   | which instrument a track becomes, and which note/base block a pitch becomes | where that block goes          |
| `core/layout`    | circuit topology, timing, spatial alignment, warnings                       | NBT or file formats            |
| `core/command`   | the command-block player, its schedule and its geometry                     | redstone topology              |
| `core/nbt`       | the tag model and binary encoding                                           | what the tags mean             |
| `core/litematic` | region packing, bit arrays, the `.litematic` schema                         | circuit design                 |
| `main`           | desktop dialogs, IPC, file access and shared generation planning            | DOM interaction                |
| `web`            | local file selection, worker lifecycle, audition and browser downloads      | remote file processing         |
| `renderer`       | presentation and parameter collection                                       | any generation logic           |

## Where to change what

- **Note block pitch mapping or base blocks** → `core/palette/instruments.ts`
  (the sixteen anchors), `core/palette/instrumentMap.ts` (GM / drum / name
  detection), `core/palette/instrumentPitch.ts` (octave fit and per-note mapping),
  `core/palette/pitchMap.ts` (the five-slot piano palette) and
  `core/palette/blockTable.ts` (material overrides). The rules are in
  [multi-instrument.md](multi-instrument.md).
- **Circuit topology or timing** → `core/layout/track.ts`. The file starts with a
  description of the topology and the time model; read that first.
- **Track Z spacing** → `core/layout/index.ts`: each lane reserves only its own chord
  rows plus one empty row, so two one-row tracks sit two cells apart rather than the
  old song-wide maximum apart.
- **The opt-in single-spine layout** → `core/layout/forced.ts`, plus
  `core/layout/forcedValidation.ts`, which audits the produced block graph and
  refuses to export when it is unsafe.
- **Automatic start wiring** → `core/layout/startWiring.ts`, which joins independent
  redstone lines to one stone button with matched delays and writes its own region
  (`trackIndex = -3`).
- **Command-block playback** → `core/command/` (`index.ts` orchestrates; `schedule.ts`,
  `commands.ts` and `player.ts` hold the table, the command text and the layout).
- **The `.litematic` binary format** → `core/litematic/`.
- **Anything the user sees** → `src/renderer/`.

## Design rules the code follows

1. **The generator writes block states, never world state.** A schematic is
   pasted unpowered; redstone dust is written with `power=0` and left for the
   game to propagate. Writing `power=15` would paste a pre-lit circuit.
2. **Timing is expressed in redstone ticks, not in cells.** Redstone dust adds no
   delay in this model; only repeaters do. Padding a line with dust therefore
   never changes when a note fires — see [redstone-model.md](redstone-model.md).
3. **Everything the generator emits comes from a constructor.** Block states are
   built by `core/palette/noteBlock.ts` and joined to positions by
   `core/layout/placement.ts`, so blockstate semantics have one definition.
4. **Unsafe output is refused, not warned about.** The forced layout throws before
   writing a file when its geometry cannot be built safely.
5. **Warnings are declared, emitted and translated in three places** — the union
   in `core/layout/types.ts`, the emission sites, and `WARN_TEXT` in the
   renderer. `test/warningCoverage.test.ts` fails if they drift apart.
6. **The core reports codes, not sentences.** A failure throws a `CoreError`
   (`core/errors.ts`) carrying a stable code and the values behind it;
   `main/messages.ts` owns the wording, and its exhaustive `Record` type means a
   new code without text will not compile. The engine has no opinion about what
   language the user reads.

## Related documents

- [redstone-model.md](redstone-model.md) — the circuit and its timing model
- [command-playback.md](command-playback.md) — the command-block backend
- [litematic-format.md](litematic-format.md) — the output file format
