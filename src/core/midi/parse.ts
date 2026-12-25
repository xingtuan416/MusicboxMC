import { Header, Track } from '@tonejs/midi';
import { parseMidi as parseRawMidi, type MidiEvent } from 'midi-file';
import type { SongModel, TempoSegment, TrackModel } from './types';
import { decodeMidiText } from './textEncoding';
import { coreError } from '../errors';

const DEFAULT_BPM = 120;
const MIDI_HEADER = 0x4d546864; // MThd
const MIDI_TRACK = 0x4d54726b; // MTrk

interface PendingNote {
  track: Omit<TrackModel, 'index'>;
  tick: number;
  velocity: number;
  midi: number;
}

interface PendingNotes {
  notes: PendingNote[];
  head: number;
}

/** Pair each release with its attack, even if the channel changed program in between. */
function parseTrack(events: MidiEvent[], header: Header): Omit<TrackModel, 'index'>[] {
  const nameEvent = events.find((event) => event.type === 'trackName');
  const name = decodeMidiText(nameEvent?.text ?? '');
  const programs = new Map<number, number>();
  const groups = new Map<number, Omit<TrackModel, 'index'>>();
  const groupOrder = new Set<number>();
  const pending = new Map<number, PendingNotes>();
  let tick = 0;

  function trackFor(channel: number): Omit<TrackModel, 'index'> {
    const program = programs.get(channel);
    const key = channel * 129 + (program ?? 128);
    groupOrder.add(key);
    const found = groups.get(key);
    if (found) return found;

    const tone = new Track([], header);
    tone.channel = channel;
    tone.instrument.number = program ?? 0;
    const track = {
      name,
      channel,
      program,
      instrument: tone.instrument.name ?? (channel === 9 ? 'standard kit' : 'acoustic grand piano'),
      percussion: channel === 9,
      notes: [],
    };
    groups.set(key, track);
    return track;
  }

  function release(attack: PendingNote): void {
    const timeSec = header.ticksToSeconds(attack.tick);
    attack.track.notes.push({
      midi: attack.midi,
      timeSec,
      durationSec: header.ticksToSeconds(tick) - timeSec,
      velocity: attack.velocity,
      channel: attack.track.channel,
    });
  }

  for (const event of events) {
    tick += event.deltaTime;
    if (event.type === 'endOfTrack') break;
    if (!('channel' in event) || event.type === 'channelPrefix') continue;
    const channel = event.channel;
    if (event.type === 'programChange') {
      programs.set(channel, event.programNumber);
      groupOrder.add(channel * 129 + event.programNumber);
    }

    if (event.type === 'noteOff' || (event.type === 'noteOn' && event.velocity === 0)) {
      const key = channel * 128 + event.noteNumber;
      const queue = pending.get(key);
      const attack = queue?.notes[queue.head++];
      if (queue && queue.head === queue.notes.length) pending.delete(key);
      if (attack) release(attack);
    } else if (event.type === 'noteOn') {
      const key = channel * 128 + event.noteNumber;
      const queue = pending.get(key) ?? { notes: [], head: 0 };
      queue.notes.push({
        track: trackFor(channel),
        tick,
        velocity: event.velocity / 127,
        midi: event.noteNumber,
      });
      pending.set(key, queue);
    }
  }
  for (const queue of pending.values()) {
    for (let i = queue.head; i < queue.notes.length; i++) release(queue.notes[i]!);
  }
  return [...groupOrder].flatMap((key) => {
    const track = groups.get(key);
    return track ? [track] : [];
  });
}

function validatedMidiChunks(buffer: Uint8Array): Uint8Array {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  if (view.byteLength < 4) throw coreError('MIDI_TRUNCATED');
  if (view.getUint32(0) !== MIDI_HEADER) throw new Error("Bad MIDI file. Expected 'MThd'");
  if (view.byteLength < 8) throw coreError('MIDI_TRUNCATED');
  const headerEnd = 8 + view.getUint32(4);
  if (headerEnd < 14 || headerEnd > view.byteLength) throw coreError('MIDI_TRUNCATED');

  const numTracks = view.getUint16(10);
  const chunks = [buffer.subarray(0, headerEnd)];
  let skippedChunk = false;
  let offset = headerEnd;
  while (chunks.length - 1 < numTracks) {
    if (offset + 8 > view.byteLength) throw coreError('MIDI_TRUNCATED');
    const end = offset + 8 + view.getUint32(offset + 4);
    if (end > view.byteLength) throw coreError('MIDI_TRUNCATED');
    if (view.getUint32(offset) === MIDI_TRACK) chunks.push(buffer.subarray(offset, end));
    else skippedChunk = true;
    offset = end;
  }
  // midi-file expects consecutive tracks. Copy only when it would encounter an unknown chunk.
  if (!skippedChunk) return buffer.subarray(0, offset);
  const contiguous = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let cursor = 0;
  for (const chunk of chunks) {
    contiguous.set(chunk, cursor);
    cursor += chunk.length;
  }
  return contiguous;
}

/** Parse MIDI binary into a normalized SongModel. */
export function parseMidi(buffer: Buffer | Uint8Array): SongModel {
  const raw = parseRawMidi(validatedMidiChunks(buffer));
  if (raw.header.format !== 0 && raw.header.format !== 1) {
    throw coreError('MIDI_UNSUPPORTED_FORMAT', { format: raw.header.format });
  }
  const ppq = raw.header.ticksPerBeat;
  if (ppq === undefined || !Number.isSafeInteger(ppq) || ppq <= 0) {
    throw coreError('MIDI_UNSUPPORTED_TIMEBASE');
  }
  // Tone's Header needs absolute event times. Use it for tempo and time signatures
  // without sending the note stream through Tone's program-based track splitter.
  for (const [index, track] of raw.tracks.entries()) {
    let tick = 0;
    for (const event of track) {
      tick += event.deltaTime;
      if (
        (event.type === 'noteOn' || event.type === 'noteOff') &&
        (!Number.isInteger(event.noteNumber) ||
          event.noteNumber < 0 ||
          event.noteNumber > 127 ||
          !Number.isInteger(event.velocity) ||
          event.velocity < 0 ||
          event.velocity > 127)
      )
        throw coreError('MIDI_TRUNCATED');
      if (
        event.type === 'programChange' &&
        (!Number.isInteger(event.programNumber) || event.programNumber < 0 || event.programNumber > 127)
      ) {
        throw coreError('MIDI_TRUNCATED');
      }
      if (
        !Number.isSafeInteger(tick) ||
        event.deltaTime < 0 ||
        (event.type === 'setTempo' && !(event.microsecondsPerBeat > 0))
      ) {
        throw coreError('MIDI_INVALID_TIMING', { track: index });
      }
      Object.assign(event, { absoluteTime: tick });
    }
  }
  const header = new Header({ ...raw, tracks: raw.tracks.length > 0 ? raw.tracks : [[]] });
  const effectiveTempos = new Map(header.tempos.map((tempo) => [tempo.ticks, tempo]));
  header.tempos = [...effectiveTempos.values()];
  if (!effectiveTempos.has(0)) {
    header.tempos.push({ ticks: 0, bpm: DEFAULT_BPM });
  }
  header.update();
  const tempos: TempoSegment[] = header.tempos.map((tempo) => ({
    ticks: tempo.ticks,
    timeSec: tempo.time ?? 0,
    bpm: tempo.bpm,
  }));
  const ts = header.timeSignatures[0];
  const timeSignature: [number, number] | null = ts ? [ts.timeSignature[0]!, ts.timeSignature[1]!] : null;

  const logical = raw.tracks.flatMap((track) => parseTrack(track, header));
  let durationSec = 0;
  const tracks: TrackModel[] = logical.map((track, index) => {
    track.notes.sort((a, b) => a.timeSec - b.timeSec || a.midi - b.midi);
    for (const note of track.notes) {
      if (
        !Number.isFinite(note.timeSec) ||
        !Number.isFinite(note.durationSec) ||
        note.timeSec < 0 ||
        note.durationSec < 0
      ) {
        throw coreError('MIDI_INVALID_TIMING', { track: index });
      }
      durationSec = Math.max(durationSec, note.timeSec + note.durationSec);
    }
    return { ...track, index };
  });

  return {
    name: decodeMidiText(header.name),
    ppq,
    durationSec,
    baseBpm: tempos[0]!.bpm,
    tempos,
    timeSignature,
    tracks,
  };
}
