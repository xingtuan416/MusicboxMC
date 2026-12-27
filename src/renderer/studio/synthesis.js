// Reference pitch, decay and harmonic weights for an offline approximation of each vanilla sound.
const VOICES = {
  harp: [66, 0.27, [1, 0.42, 0.22, 0.11]],
  bass: [42, 0.32, [1, 0.38, 0.13]],
  guitar: [54, 0.25, [1, 0.7, 0.24, 0.18, 0.08]],
  flute: [78, 0.23, [1, 0.08, 0.19]],
  bell: [90, 0.4, [1, 0.18, 0.43]],
  chime: [90, 0.32, [1, 0.41, 0.09, 0.22]],
  xylophone: [90, 0.11, [1, 0.03, 0.23]],
  iron_xylophone: [66, 0.19, [1, 0.15, 0.25]],
  cow_bell: [78, 0.13, [0.7, 1, 0.04, 0.17]],
  didgeridoo: [42, 0.22, [1, 0.62, 0.37, 0.23, 0.14]],
  bit: [66, 0.18, [1, 0, 0.33, 0, 0.21]],
  banjo: [66, 0.18, [1, 0.7, 0.49, 0.34, 0.27]],
  pling: [66, 0.34, [1, 0.55, 0.27, 0.18]],
};

export function makeApproximation(context, instrument) {
  const pitched = VOICES[instrument];
  const decay = pitched?.[1] ?? (instrument === 'hat' ? 0.045 : 0.13);
  const sampleRate = context.sampleRate;
  const frameCount = Math.ceil(decay * 4.6 * sampleRate);
  const buffer = context.createBuffer(1, frameCount, sampleRate);
  const samples = buffer.getChannelData(0);
  let seed = 71;
  let lastNoise = 0;
  for (let frame = 0; frame < frameCount; frame++) {
    const sec = frame / sampleRate;
    let value;
    if (pitched) {
      const [midi, , weights] = pitched;
      const phase = 2 * Math.PI * 440 * 2 ** ((midi - 69) / 12) * sec;
      value = weights.reduce(
        (sum, gain, harmonic) =>
          sum + gain * Math.sin(phase * (harmonic + 1)) * Math.exp((-harmonic * sec) / decay),
        0,
      );
    } else if (instrument === 'basedrum') {
      value = Math.sin(2 * Math.PI * (105 * sec + 12 * (1 - Math.exp(-sec * 24))));
    } else {
      seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
      const noise = seed / 2147483648;
      value = instrument === 'hat' ? (noise - lastNoise) * 0.7 : noise * 0.8 + 0.18 * Math.sin(880 * sec);
      lastNoise = noise;
    }
    const attack = Math.min(1, sec * 500);
    samples[frame] = 0.48 * value * attack * Math.exp(-sec / decay);
  }
  return buffer;
}
