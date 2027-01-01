export const INSTRUMENT_KEYS = [
  'harp',
  'bass',
  'basedrum',
  'snare',
  'hat',
  'guitar',
  'flute',
  'bell',
  'chime',
  'xylophone',
  'iron_xylophone',
  'cow_bell',
  'didgeridoo',
  'bit',
  'banjo',
  'pling',
];

export const PIANO_KEYS = ['bass', 'guitar', 'harp', 'flute', 'bell'];

// Fetch only fixed app:// assets on desktop. A single-file web build supplies every byte inline.
async function readSample(decoder, payload, decode, bank, key) {
  if (payload[bank]) return decoder.decodeAudioData(decode(payload[bank][key]).buffer);
  const response = await fetch(`./audition-${bank}/${key}.mp3`);
  if (!response.ok) throw new Error(`Missing ${bank} sample: ${key}`);
  return decoder.decodeAudioData(await response.arrayBuffer());
}

// Share the first decode, then return the AudioBuffer synchronously for each note.
export function loadSamples(decoder, payload, decode) {
  function load(bank, keys) {
    const cache = new Map();
    function get(key) {
      if (cache.has(key)) return cache.get(key);
      if (!keys.includes(key)) return null;
      const pending = readSample(decoder, payload, decode, bank, key).then(
        (sample) => {
          cache.set(key, sample);
          return sample;
        },
        () => {
          cache.delete(key);
          return null;
        },
      );
      cache.set(key, pending);
      return pending;
    }
    keys.forEach(get);
    return { get, has: (key) => keys.includes(key) };
  }
  return { vanilla: load('vanilla', INSTRUMENT_KEYS), piano: load('piano', PIANO_KEYS) };
}
