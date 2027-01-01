import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { Midi } from '@tonejs/midi';
import type { CustomWire } from '../src/core/editor/customWire';
import { buildLitematic, type RegionData } from '../src/core/litematic/build';
import { parseMidi } from '../src/core/midi/parse';
import { prepareEditor } from '../src/main/editor';

/**
 * Check the writer against the independent Java reader.
 *
 * The Java source parses the format directly and is not shared with the TypeScript. If it
 * cannot read the file, or reports a different cell, the writer is wrong even when its own
 * tests pass. Run `npm run verify:litematic`; CI installs a JDK for this step.
 */

const region: RegionData = {
  position: { x: 0, y: 0, z: 0 },
  size: { x: 22, y: 1, z: 2 },
  blocks: [
    { x: 0, y: 0, z: 0, state: { name: 'minecraft:stone' } },
    { x: 1, y: 0, z: 0, state: { name: 'minecraft:note_block', properties: { note: '7' } } },
    { x: 0, y: 0, z: 1, state: { name: 'minecraft:repeater', properties: { delay: '3' } } },
    { x: 21, y: 0, z: 0, state: { name: 'minecraft:redstone_wire', properties: { power: '0' } } },
  ],
};

const twoStateRegion: RegionData = {
  position: { x: 0, y: 0, z: 4 },
  size: { x: 40, y: 1, z: 1 },
  blocks: [1, 32].map((x) => ({ x, y: 0, z: 0, state: { name: 'minecraft:stone' } })),
};

const writerExpected = [
  'Version=6',
  'MinecraftDataVersion=3700',
  'Metadata.RegionCount=2',
  'region=region_0 size=22x1x2 palette=5 bits=3 words=3 expectedWords=3',
  '  cell(0,0,0) index=0 paletteIndex=1 block=minecraft:stone',
  '  cell(1,0,0) index=1 paletteIndex=2 block=minecraft:note_block',
  '  cell(0,0,1) index=22 paletteIndex=3 block=minecraft:repeater',
  '  cell(21,0,0) index=21 paletteIndex=4 block=minecraft:redstone_wire',
  'region=region_1 size=40x1x1 palette=2 bits=2 words=2 expectedWords=2',
  '  cell(1,0,0) index=1 paletteIndex=1 block=minecraft:stone',
  '  cell(2,0,0) index=2 paletteIndex=0 block=minecraft:air',
  '  cell(32,0,0) index=32 paletteIndex=1 block=minecraft:stone',
];

function buildEditedBranchSchematic(): Uint8Array {
  const cells: CustomWire['cells'] = [
    { x: -1, z: 1, kind: 'wire' },
    { x: -1, z: 2, kind: 'wire' },
    { x: -1, z: 3, kind: 'wire' },
  ];
  for (let x = 0; x <= 11; x++) cells.push({ x, z: 3, kind: 'wire' });
  cells.push({ x: 12, z: 3, kind: 'repeater', facing: 'west', delay: 1 });
  for (let x = 13; x <= 16; x++) cells.push({ x, z: 3, kind: 'wire' });
  const branch: CustomWire = {
    id: 1,
    source: { x: -1, z: 0 },
    cells,
    lane: { line: 1, z: 3, startX: 17, baseDelayRt: 1, tailStrength: 12, name: '支线 1' },
  };
  const editor = prepareEditor(
    {
      score: [
        { uid: 0, line: 0, tick: 6, key: 'bell', n: 5 },
        { uid: 1, line: 1, tick: 2, key: 'harp', n: 13 },
      ],
      customWires: [branch],
    },
    'branch.mid',
    { autoWire: true, redstoneLayout: 'conveyor', annotateLanes: false },
  );
  return gzipSync(editor.encode([], undefined, [{ x: 12, y: 1, z: 3, delay: 3 }]));
}

function buildShortenedMidiSchematic(): Uint8Array {
  const midi = new Midi();
  midi.header.setTempo(120);
  const tr = midi.addTrack();
  tr.name = 'Lead';
  tr.addNote({ midi: 60, time: 0.0, duration: 0.1, velocity: 0.9 });
  tr.addNote({ midi: 64, time: 0.4, duration: 0.1, velocity: 0.9 });
  const song = parseMidi(midi.toArray());
  const editor = prepareEditor({ song }, 'ordinary.mid', {
    autoWire: true,
    redstoneLayout: 'conveyor',
    annotateLanes: false,
  });
  const rep = Object.values(editor.view.repeaters).find((r) => !r.protectedReason);
  if (!rep) throw new Error('Expected at least one editable repeater in ordinary MIDI fixture');
  return gzipSync(editor.encode([], undefined, [{ x: rep.x, y: rep.y, z: rep.z, delay: 1 }]));
}

interface JavaCase {
  name: string;
  bytes: Uint8Array;
  expected: string[];
}

const cases: JavaCase[] = [
  {
    name: 'writer-check.litematic',
    bytes: buildLitematic([region, twoStateRegion], {
      name: 'java-check',
      author: 'MusicboxMC',
      description: '',
      dataVersion: 3700,
      version: 6,
    }),
    expected: writerExpected,
  },
  {
    name: 'repeater-branch-d3.litematic',
    bytes: buildEditedBranchSchematic(),
    expected: [
      'Version=6',
      'MinecraftDataVersion=3700',
      'block=minecraft:note_block',
      'block=minecraft:repeater',
      'block=minecraft:redstone_wire',
    ],
  },
  {
    name: 'repeater-midi-short.litematic',
    bytes: buildShortenedMidiSchematic(),
    expected: [
      'Version=6',
      'MinecraftDataVersion=3700',
      'block=minecraft:note_block',
      'block=minecraft:repeater',
    ],
  },
];

const work = mkdtempSync(join(tmpdir(), 'musicboxmc-java-'));
const verifier = resolve('test/fixtures/VerifyLitematic.java');

try {
  let ok = true;
  for (const item of cases) {
    const file = join(work, item.name);
    writeFileSync(file, item.bytes);
    const run = spawnSync('java', [verifier, file], { encoding: 'utf8' });
    if (run.error) {
      console.error('Java is required for this check. Install a JDK and retry.');
      console.error(run.error.message);
      process.exitCode = 2;
      ok = false;
      break;
    }
    if (run.status !== 0) {
      console.error(`Java reader failed on ${item.name}:`);
      console.error(run.stdout);
      console.error(run.stderr);
      process.exitCode = 1;
      ok = false;
      break;
    }
    const missing = item.expected.filter((line) => !run.stdout.includes(line));
    if (missing.length > 0) {
      console.error(`Java read ${item.name} without the expected structure:`);
      for (const line of missing) console.error('missing: ' + line);
      console.error(run.stdout);
      process.exitCode = 1;
      ok = false;
      break;
    }
  }
  if (ok) {
    console.log(`Java reader accepted all ${cases.length} litematic checks.`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
