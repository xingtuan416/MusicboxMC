# Redstone model

How the generator turns note events into a redstone circuit, and which parts of
Minecraft's behaviour it deliberately does not model.

## Time

| unit            | value                                |
| --------------- | ------------------------------------ |
| 1 game tick     | 50 ms at 20 TPS                      |
| 1 redstone tick | 2 game ticks = 0.1 s                 |
| repeater delay  | 1–4 redstone ticks, set per repeater |

MIDI note times are converted to game ticks with `secondsToTick`, then rounded
onto the redstone-tick grid by `gameTickToRedstone`. **Both roundings contribute
error**, so a note can fire up to 1.5 game ticks (75 ms) from its nominal time
rather than one: the first rounding is ±½ tick and the second is ±1 tick, since a
redstone tick is two game ticks wide. It is also asymmetric — 1.026 s lands on
1.1 s, an error of +74 ms. The command playback backend rounds once and stays
within ±25 ms. The interface reports both bounds separately for that reason.

**The layout model assigns no extra game ticks to connected dust padding.**
This lets a track travel further in space while preserving its scheduled ticks.
Repeaters add their configured delay. Spatial alignment in `core/layout/track.ts`
uses this timing model.

## Signal strength

Dust starts at strength 15 and loses one per cell. Up to 15 consecutive dust
cells can therefore power the notes beside a conveyor. Ordinary lanes retain
their configured capacity of `2 * min(14, dMax) + 1` notes. Excess notes play
on an overflow lane at the same tick. In forced mode the compact limit remains
the smaller of this capacity and 27. A song exceeding the limit uses the staged bus.

## Topology

Groups of one to three notes use an inline note block. One repeater drives
that note directly and its immediate neighbours on either side sound with it.
For four or more notes, the configuration page offers two layouts. The lateral
layout fans dust out along Z into one repeater per note. All repeaters
use the same delay, so notes sound together in one X column. The dust branch and
the pad leading into it share their power budget.

The conveyor layout is the default. Here is a six-note conveyor chord viewed
from above, with the signal travelling east.

```
          N N N
input → R S S S → next repeater
          N N N
```

Each S is smooth stone with dust on top. The repeater powers the first stone.
The elevated dust powers each subsequent stone and the notes beside it, all on
the same game tick. For an odd chord the last stone has one note. The cell over
each note stays clear, and the block under it selects its instrument.

The next repeater can read the last stone. When alignment needs extra distance
before that repeater, extend the elevated run over additional stones. Its combined
length including the chord must fit within 15 cells. After a repeater renews the
signal, padding uses the ordinary ground-level dust budget again. Neighbouring
lanes borrow from ground-level dust. A borrowed lane must fit its timing and
alignment and use fewer placed blocks than its independent layout.

A wide chord exchanges lateral width for length along the direction of
playback. For example, at 20 TPS, twenty consecutive 24-note chords spaced
0.2 seconds apart occupy 260 blocks along X and only three across Z. The
configured standing row is one block from the outer note rows, while upcoming
chords can still move out of a player's three-dimensional hearing range.
The Z distance displayed by MusicboxMC describes the lateral component.

## Timing

For the shortest timing chain of a group arriving at redstone tick `rt`, with `prevRt` the previous group:

```
gap        = rt + base - prevRt
r          = min(4, gap)            last-stage repeater delay
rest       = gap - r                carried by repeaters ahead of the group
restCells  = ceil(rest / 4)
```

Fast passages can partition the same gap into shorter 1–4 tick waits. Their sum always includes the final driver and remains exactly `gap`. During rests, each dust slot follows the reference X at the midpoint of its wait, constrained by the remaining slots.

`base` is a song-wide lead-in of 0 or 1 redstone tick. A repeater cannot have
delay 0, so a group landing on redstone tick 0 cannot fire earlier than one
redstone tick in. That offset has to be identical on every track or the tracks
would drift apart relative to each other, so `layout()` computes it once for the
whole song and passes it down.

`TIMING_ADJUSTED` is reported when a note's actual firing tick differs from its
quantised tick by more than the grid rounding plus the lead-in.

## Automatic start wiring

By default (`autoWire = true`), `core/layout/startWiring.ts` connects all independent redstone mainlines to a single stone button mounted on a gold block, skipping lines that already borrow power through lane riding. A single independent input is powered directly through the gold block; multi-input layouts branch outward from the middle Z row, placing trunk repeaters away from tap rows, compensating each branch delay so every mainline receives rising and falling edges on the same game tick, and renewing each output with a 1-tick repeater.

The start distribution occupies its own region (`trackIndex = -3`), kept disjoint from lane signs (`trackIndex = -2`) and circuit tracks. Any added startup delay is applied to actual trigger ticks, total duration and pre-export audition while preserving song-relative warning coordinates. Disabling automatic wiring preserves the original per-line inputs and timing.

## Spatial alignment

Independent tracks would naturally drift apart in X over a long song: a dense
track consumes more cells per beat than a sparse one, so by the end of the piece
they are hundreds of cells apart and no longer sound like one performance.

`layout()` avoids this by building a shared **time → X reference line**: the
upper envelope of every track's reachable X at each redstone tick. The plan advances
from each track's actual padded position, so earlier dust is not lost when that track
later becomes the naturally leading track. Because the line is an upper envelope, a
track only ever has to _pad forward_ with dust — never compress, never re-time, never
cross-connect.

- At ticks where two or more independent tracks land a note, the tolerance is 0:
  their first notes share X when the padding budget permits.
- Elsewhere the tolerance is `ALIGN_TOLERANCE_CELLS` (12 cells), so a track is
  only padded when it has fallen meaningfully behind.
- Full-strength runs allow 15 dust cells including the preceding conveyor or lead. Pickup and lateral endpoint slots keep the conservative 13-cell cap and their shared budget.
- If the deficit cannot be closed, the residual is reported as `SPATIAL_DRIFT`.
  The timing is never changed to make the geometry work.

**Z spacing follows each track, not the song.** A lane reserves its own chord rows
plus exactly one empty row before the next lane. The previous version used the widest
chord in the whole song for every gap, so two one-row tracks could still sit six or
more cells apart; the next track then fell outside the 48-block hearing radius. The
only exception is an explicit `trackPitch`, which acts as a minimum centre distance
and is still widened when a chord needs the room.

## Pitch, and the note-block palette

One note block covers two octaves: its `note` property runs 0 to 24, **one semitone
per value**, above the F# its base block sounds at.

Minecraft has **no piano instrument**. Dirt, and most other non-instrument blocks,
plays the **harp** sample: it is the closest thing to a piano and is what tutorials
usually call "piano". The companion resource pack is what replaces five sound events
with piano samples; the vanilla game has no piano.

The project maps thirteen of the sixteen classic note-block instruments to MIDI
pitch ranges and three to drum sounds at note 0.

| Instrument                           | Base block                       | Range   |
| ------------------------------------ | -------------------------------- | ------- |
| harp                                 | dirt                             | F#3–F#5 |
| bass / didgeridoo                    | wood / pumpkin                   | F#1–F#3 |
| guitar                               | wool                             | F#2–F#4 |
| flute / cow bell                     | clay / soul sand                 | F#4–F#6 |
| bell / chime / xylophone             | gold / packed ice / bone block   | F#5–F#7 |
| iron xylophone / bit / banjo / pling | iron / emerald / hay / glowstone | F#3–F#5 |
| basedrum / snare / hat               | stone / sand / glass             | note 0  |

The full table, the GM map and the detection rules are in
[multi-instrument.md](multi-instrument.md).

The editor defaults to native instruments. The automatic setting chooses between two mappings.

- **Native instruments** use the detected instrument for each track. Each melodic instrument spans two octaves.
- **Extended piano range** uses five slots for piano and unidentified tracks to reach F#1–F#7. The other occupied instruments receive substitutes (bass→didgeridoo, guitar→banjo, flute→bit, bell→chime).

The five-slot piano extension:

| Slot | Base block | Instrument | Starts at     |
| ---- | ---------- | ---------- | ------------- |
| A    | oak planks | bass       | F#1 (MIDI 30) |
| B    | white wool | guitar     | F#2 (MIDI 42) |
| C    | dirt       | harp       | F#3 (MIDI 54) |
| D    | clay       | flute      | F#4 (MIDI 66) |
| E    | gold block | bell       | F#5 (MIDI 78) |

The slots overlap, so most pitches are reachable from two of them. `mapPitch` picks
the one whose note value is closest to 12, because 12 is the pitch each sample was
recorded at and every step away from it is a pitch shift. On a tie the higher slot
wins, so a boundary connects upward and a scale does not hop between instruments
mid-run.

**All five are vanilla instruments.** A generated schematic plays correctly with no
resource pack at all; the five octave bands simply sound different from one another.
The companion resource pack replaces those five sound events with piano samples so
the whole span sounds like one piano. It changes no block and no timing. In native
mode the same pack would also replace the native bass, guitar, flute and bell, so it
is not recommended there.

Pitches outside a track's instrument go through the out-of-range policy — `warn`,
`octave`, `clamp` or `drop` — and are reported as `OUT_OF_RANGE`. Before that, the
whole track is moved by one octave when that lets it fit, so a melody keeps its
contour (`INSTRUMENT_OCTAVE_SHIFT`). Both modes report dropped notes. MusicboxMC
writes basedrum, snare and hat at `note=0`. In Java 1.20.4 that note plays at half the
sound event's base pitch, the same multiplier the command export uses.

## The redstone simulator

`src/core/sim/redstone.ts` executes a layout block by block. It is a port of the
vanilla sources for the three blocks a layout is made of - redstone wire,
repeaters and note blocks (`BlockRedstoneWire`, `BlockRedstoneDiode`, `BlockNote`
of the 1.12.2 MCP tree, the only decompiled sources available on this machine). It
exists because everything above is arithmetic: until the circuit is actually
ticked, no test can tell whether the model of the game is right.

What it reproduces:

- dust conducts in the same tick and loses one power level per block (15 to 1)
- a repeater reads only from the side it faces, takes `delay × 2` game ticks, and
  outputs 15; its side input powers nothing, so a T junction cannot be used to turn
- a conductor (note block, solid block) passes strong power only from the block
  feeding it, and does not chain through a second conductor
- a note block fires once per rising edge of `isBlockPowered`, never twice
- an unloaded chunk stops propagation: dust does not conduct across the border, and
  a repeater that falls due there re-schedules instead of firing

`test/redstoneSim.test.ts` pins those primitives and then runs the generator's own
output: with every chunk loaded, all 346 note blocks of
`test/fixtures/happy-birthday-16.mid` fire at the tick the layout planned, and the
simultaneous-tick chords stay simultaneous. `test/laneRide.test.ts` repeats the
check for a layout whose lanes borrow power from their neighbour, because that is
the one part of the wiring the arithmetic never described.

## What this model does not cover

- Minecraft's block-update order **between** independent networks: the simulator
  walks each network to a fixed point, which is deterministic; the game interleaves
  them, and a group whose wiring touches its neighbour's is still the layout's job
  to avoid
- chunk loading **over time**: the simulator accepts an "is this chunk loaded"
  predicate, but does not model the order in which a player loads chunks
- server performance and `maxCommandChainLength`
- version drift: the ported sources are 1.12.2 (see `REL-06`), the export targets
  1.20.4

`test/layout.acceptance.test.ts` checks note conservation, region separation, file validity and relative timing. Scored fixtures also exercise the block simulator.

The desktop and web editors run the same simulator in `web/signal.ts` for redstone circuits with a start button and notes. `src/renderer/studio/signals.js` compares the trigger tick and position of each hit against the score and can reuse a verified timeline. Export waits for the current check to finish and reports failures or differences for review. Manual inputs, circuits without notes and command playback skip the button simulation.

Forced layouts have an additional check. `src/core/layout/forcedValidation.ts` walks the block graph to verify reachability, trigger ticks, repeater locking and support blocks. It rejects unsafe geometry before export.

## See also

- [architecture.md](architecture.md) — where this code lives
- [command-playback.md](command-playback.md) — the backend that skips redstone
