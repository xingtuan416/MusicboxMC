import type { TrackModel } from '../midi/types';
import type { NoteBlockInstrument } from './instruments';

/**
 * Mapping a MIDI track to one of the sixteen note-block instruments.
 *
 * Channel 9 uses the General MIDI 1 percussion note map and track-name fallback.
 * On other channels, detection uses the GM program, then the track name, then harp.
 */

/** Note-block approximations for General MIDI program numbers 0-127. */
export const GM_INSTRUMENTS: readonly NoteBlockInstrument[] = [
  // 0-7: pianos
  'harp',
  'harp',
  'harp',
  'harp',
  'pling',
  'pling',
  'harp',
  'pling',
  // 8-15: chromatic percussion
  'chime',
  'chime',
  'pling',
  'iron_xylophone',
  'xylophone',
  'xylophone',
  'bell',
  'banjo',
  // 16-23: organs
  'bit', // Drawbar Organ
  'bit', // Percussive Organ
  'bit',
  'bit', // Church Organ
  'bit', // Reed Organ
  'bit',
  'bit',
  'bit',
  // 24-31: guitars
  'guitar',
  'guitar',
  'guitar',
  'guitar', // Electric Guitar (clean)
  'guitar',
  'bit',
  'bit',
  'pling',
  // 32-39: basses
  'bass',
  'bass',
  'bass',
  'bass',
  'bass',
  'bass',
  'bass',
  'bass',
  // 40-47: strings
  'bit', // Violin
  'bit', // Viola
  'didgeridoo',
  'didgeridoo',
  'bit', // Tremolo Strings
  'guitar',
  'harp',
  'bass', // Timpani: keep the low register and MIDI pitch intervals.
  // 48-55: ensembles
  'bit', // String Ensemble 1
  'bit', // String Ensemble 2
  'bit', // Synth Strings 1
  'bit', // Synth Strings 2
  'bit', // Choir Aahs
  'bit', // Voice Oohs
  'bit', // Synth Voice
  'bit', // Orchestra Hit: retain pitch changes.
  // 56-63: brass
  'bit',
  'didgeridoo',
  'didgeridoo',
  'bit',
  'bit',
  'bit',
  'bit',
  'bit',
  // 64-71: reeds
  'bit',
  'bit',
  'bit',
  'bit',
  'bit',
  'bit',
  'didgeridoo',
  'bit',
  // 72-79: pipes
  'flute',
  'flute',
  'flute',
  'flute',
  'flute',
  'flute',
  'flute',
  'flute',
  // 80-87: synth leads
  'bit',
  'bit',
  'bit',
  'bit',
  'bit',
  'bit',
  'bit',
  'bit',
  // 88-95: synth pads
  'harp',
  'bit', // Pad 2 (warm)
  'bit', // Pad 3 (polysynth)
  'bit', // Pad 4 (choir)
  'bit', // Pad 5 (bowed)
  'chime',
  'chime',
  'chime',
  // 96-103: synth effects
  'pling',
  'chime',
  'chime',
  'chime',
  'pling',
  'bit',
  'pling',
  'pling',
  // 104-111: ethnic
  'banjo',
  'banjo',
  'banjo',
  'banjo',
  'pling',
  'didgeridoo',
  'bit', // Fiddle
  'bit',
  // 112-119: percussive
  'bell',
  'cow_bell',
  'xylophone',
  'hat',
  'basedrum',
  'bass', // Melodic Tom: retain pitch changes.
  'snare',
  'hat',
  // 120-127: sound effects
  'guitar',
  'flute',
  'harp',
  'flute',
  'bell',
  'didgeridoo',
  'snare',
  'basedrum',
];

export type DetectionSource = 'gm' | 'name' | 'drum' | 'fallback';

export interface TrackDetection {
  /** `drums` means the track is mixed percussion and is mapped note by note. */
  native: NoteBlockInstrument | 'drums';
  source: DetectionSource;
  program?: number;
}

/** The instrument a GM program maps to, or null when the number is not one. */
export function gmInstrument(program: number | undefined): NoteBlockInstrument | null {
  if (program === undefined || !Number.isInteger(program)) return null;
  return GM_INSTRUMENTS[program] ?? null;
}

interface NameAlias {
  alias: string;
  instrument: NoteBlockInstrument;
  pattern: RegExp | null;
}

const CJK = /[\u4e00-\u9fff]/;

function compileAliasPattern(alias: string): RegExp | null {
  if (CJK.test(alias)) return null;
  const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}[0-9]*([^a-z0-9]|$)`, 'i');
}

/**
 * Track-name aliases, most specific first.
 *
 * Longest-first is what keeps "Bass Drum" from becoming Bass and "Iron Xylophone"
 * from becoming Xylophone. English aliases match on word boundaries so "Contrabass"
 * does not hit "bass"; Chinese aliases match as substrings.
 */
const NAME_ALIASES: readonly NameAlias[] = (
  [
    ['bass drum', 'basedrum'],
    ['bass guitar', 'bass'],
    ['iron xylophone', 'iron_xylophone'],
    ['cow bell', 'cow_bell'],
    ['cowbell', 'cow_bell'],
    ['tubular bells', 'bell'],
    ['electric piano', 'pling'],
    ['reverse cymbal', 'hat'],
    ['steel drums', 'xylophone'],
    ['synth bass', 'bass'],
    ['synth drum', 'snare'],
    ['hi-hat', 'hat'],
    ['glockenspiel', 'chime'],
    ['harpsichord', 'harp'],
    ['vibraphone', 'iron_xylophone'],
    ['music box', 'pling'],
    ['bag pipe', 'didgeridoo'],
    ['bagpipe', 'didgeridoo'],
    ['contrabass', 'didgeridoo'],
    ['woodblock', 'hat'],
    ['e.piano', 'pling'],
    ['e. piano', 'pling'],
    ['basedrum', 'basedrum'],
    ['bassdrum', 'basedrum'],
    ['marimba', 'xylophone'],
    ['piccolo', 'flute'],
    ['recorder', 'flute'],
    ['harmonica', 'bit'],
    ['accordion', 'bit'],
    ['clarinet', 'bit'],
    ['saxophone', 'bit'],
    ['sax', 'bit'],
    ['oboe', 'bit'],
    ['english horn', 'bit'],
    ['trumpet', 'bit'],
    ['trombone', 'didgeridoo'],
    ['timpani', 'bass'],
    ['taiko', 'basedrum'],
    ['applause', 'snare'],
    ['gunshot', 'basedrum'],
    ['celesta', 'chime'],
    ['clavinet', 'pling'],
    ['dulcimer', 'banjo'],
    ['sitar', 'banjo'],
    ['shamisen', 'banjo'],
    ['koto', 'banjo'],
    ['fiddle', 'bit'],
    ['violin', 'bit'],
    ['viola', 'bit'],
    ['cello', 'didgeridoo'],
    ['tuba', 'didgeridoo'],
    ['bassoon', 'didgeridoo'],
    ['organ', 'bit'],
    ['choir', 'bit'],
    ['strings', 'bit'],
    ['pizzicato strings', 'guitar'],
    ['piano', 'harp'],
    ['bells', 'bell'],
    ['bell', 'bell'],
    ['chime', 'chime'],
    ['xylophone', 'xylophone'],
    ['flute', 'flute'],
    ['guitar', 'guitar'],
    ['banjo', 'banjo'],
    ['didgeridoo', 'didgeridoo'],
    ['pling', 'pling'],
    ['click', 'hat'],
    ['hihat', 'hat'],
    ['snare', 'snare'],
    ['kick', 'basedrum'],
    ['bass', 'bass'],
    ['harp', 'harp'],
    ['bit', 'bit'],
    ['square', 'bit'],
    ['synth', 'bit'],
    ['hat', 'hat'],
    // Chinese aliases; longest first is handled by the same sort.
    ['低音提琴', 'didgeridoo'],
    ['大提琴', 'didgeridoo'],
    ['小提琴', 'bit'],
    ['中提琴', 'bit'],
    ['弦乐', 'bit'],
    ['管风琴', 'bit'],
    ['萨克斯', 'bit'],
    ['双簧管', 'bit'],
    ['单簧管', 'bit'],
    ['巴松', 'didgeridoo'],
    ['定音鼓', 'bass'],
    ['迪吉里杜管', 'didgeridoo'],
    ['铁木琴', 'iron_xylophone'],
    ['颤音琴', 'iron_xylophone'],
    ['电钢琴', 'pling'],
    ['马林巴', 'xylophone'],
    ['西塔琴', 'banjo'],
    ['三味线', 'banjo'],
    ['钟琴', 'chime'],
    ['牛铃', 'cow_bell'],
    ['踩镲', 'hat'],
    ['军鼓', 'snare'],
    ['小鼓', 'snare'],
    ['底鼓', 'basedrum'],
    ['低音鼓', 'basedrum'],
    ['铃鼓', 'hat'],
    ['大鼓', 'basedrum'],
    ['贝斯', 'bass'],
    ['低音', 'bass'],
    ['长笛', 'flute'],
    ['短笛', 'flute'],
    ['竖笛', 'flute'],
    ['吉他', 'guitar'],
    ['班卓', 'banjo'],
    ['钢琴', 'harp'],
    ['竖琴', 'harp'],
    ['方波', 'bit'],
    ['合成', 'bit'],
    ['比特', 'bit'],
    ['木琴', 'xylophone'],
    ['铃', 'bell'],
    ['钟', 'bell'],
    ['镲', 'hat'],
    ['筝', 'banjo'],
  ] as Array<[string, NoteBlockInstrument]>
)
  .map(([alias, instrument]) => ({ alias, instrument, pattern: compileAliasPattern(alias) }))
  .sort((a, b) => b.alias.length - a.alias.length);

/** Instrument named by a track title, or null when the title says nothing usable. */
export function instrumentFromName(name: string): NoteBlockInstrument | null {
  if (!name) return null;
  const normalized = name.replace(/_/g, ' ').replace(/\s+/g, ' ');
  for (const { alias, instrument, pattern } of NAME_ALIASES) {
    if (pattern ? pattern.test(normalized) : normalized.includes(alias)) return instrument;
  }
  return null;
}

/**
 * General MIDI 1 percussion keys (35-81) grouped into available note-block sounds.
 * Keys select a timbre. They do not encode pitches relative to the note-block anchor.
 */
const DRUM_NOTES: Readonly<Partial<Record<number, NoteBlockInstrument>>> = {
  35: 'basedrum', // Acoustic Bass Drum
  36: 'basedrum', // Bass Drum 1
  37: 'snare', // Side Stick
  38: 'snare', // Acoustic Snare
  39: 'snare', // Hand Clap
  40: 'snare', // Electric Snare
  41: 'basedrum', // Low Floor Tom
  42: 'hat', // Closed Hi-Hat
  43: 'basedrum', // High Floor Tom
  44: 'hat', // Pedal Hi-Hat
  45: 'basedrum', // Low Tom
  46: 'hat', // Open Hi-Hat
  47: 'basedrum', // Low-Mid Tom
  48: 'basedrum', // Hi-Mid Tom
  49: 'hat', // Crash Cymbal 1
  50: 'basedrum', // High Tom
  51: 'hat', // Ride Cymbal 1
  52: 'hat', // Chinese Cymbal
  53: 'cow_bell', // Ride Bell
  54: 'hat', // Tambourine
  55: 'hat', // Splash Cymbal
  56: 'cow_bell', // Cowbell
  57: 'hat', // Crash Cymbal 2
  58: 'hat', // Vibraslap
  59: 'hat', // Ride Cymbal 2
  60: 'snare', // Hi Bongo
  61: 'basedrum', // Low Bongo
  62: 'snare', // Mute Hi Conga
  63: 'snare', // Open Hi Conga
  64: 'basedrum', // Low Conga
  65: 'snare', // High Timbale
  66: 'basedrum', // Low Timbale
  67: 'cow_bell', // High Agogo
  68: 'cow_bell', // Low Agogo
  69: 'hat', // Cabasa
  70: 'hat', // Maracas
  71: 'pling', // Short Whistle
  72: 'pling', // Long Whistle
  73: 'hat', // Short Guiro
  74: 'hat', // Long Guiro
  75: 'hat', // Claves
  76: 'hat', // Hi Wood Block
  77: 'hat', // Low Wood Block
  78: 'snare', // Mute Cuica
  79: 'snare', // Open Cuica
  80: 'chime', // Mute Triangle
  81: 'chime', // Open Triangle
};

/** The drum for a channel-9 note, with the track title as the last resort. */
export function drumInstrument(note: number, trackName = ''): NoteBlockInstrument | null {
  return DRUM_NOTES[note] ?? instrumentFromName(trackName);
}

/** Which instrument a track should natively play. */
export function detectTrack(track: TrackModel): TrackDetection {
  if (track.channel === 9) {
    return { native: 'drums', source: 'drum' };
  }
  const byProgram = gmInstrument(track.program);
  if (byProgram) {
    return { native: byProgram, source: 'gm', program: track.program };
  }
  const byName = instrumentFromName(track.name);
  if (byName) return { native: byName, source: 'name' };
  return { native: 'harp', source: 'fallback' };
}
