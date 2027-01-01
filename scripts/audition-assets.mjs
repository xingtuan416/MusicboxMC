import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { inspectPack, readZipEntries } from './check-piano-pack.mjs';

// Mono MP3s, converted once from the verified Java 1.20.4 and piano pack samples.
const index = {
  vanilla: {
    banjo: [8448, 'd327b4a50b9f41d22e4f62334cc439d43d0622e2'],
    basedrum: [2924, 'b515ba5d851d8d1e79757ddfca37e17f9a28558c'],
    bass: [8358, '48e394a8fe5adc43187389e3d1c5d23c1332934d'],
    bell: [8064, '5851d071d024e657e9a47800d8203a7d1a220b44'],
    bit: [6912, 'b7dcf1fd6af4094fb6e6a132f1589dc956ce1ddc'],
    chime: [18432, '37ddec1de9632054cf7f720fb123f48c926ddf1c'],
    cow_bell: [3840, '3c053a24365cb1b4c3c04aeec14e4bd381466e7d'],
    didgeridoo: [7680, 'bed279ab32dacf0b99d5cb9ccf90577f075273cf'],
    flute: [10752, '12293ffa33c5cd6f9d9483d3c2420f882f718e49'],
    guitar: [9984, '028a64dc5fb8624975df3420b60d6ce758a2e0cb'],
    harp: [9984, 'c21ee60859660e063669713273b1b4194594a83f'],
    hat: [2088, '7ba397a28564c3f50df213d2a64f906f2e7e8d11'],
    iron_xylophone: [10368, 'a81c2f90a6097912a28f63db3cf338e7793a78b1'],
    pling: [11283, 'b935626603067d465d2f23f3ca4c6bcbc7a3cd48'],
    snare: [2088, 'ad9d35d73cf836e30fddbe89d31d12e771add1c8'],
    xylophone: [3072, '568bd715d3e70d610fa3a88ebaaac54ed8591cd3'],
  },
  piano: {
    bass: [37632, 'ad3308ba5325b5347c62cb7a7c4965424957bebe'],
    bell: [3456, '8417134d3422156f13f78b4b1258013a3be564c0'],
    flute: [5376, 'a16d20b8e4891112f76d953cb48a0648cdd8a13e'],
    guitar: [19200, '9d18e8493911a76a8d553951a2a1066121cb7ad9'],
    harp: [10368, '60be06abca1440cb32c51b8e4de04c758d4297d0'],
  },
};

export const pianoPackPath = 'assets/musicboxmc-piano-pack-1.20.4.zip';

export function readAuditionAssets() {
  const pack = readFileSync(new URL('../' + pianoPackPath, import.meta.url));
  if (!inspectPack(readZipEntries(pack)).complete) throw new Error('Invalid bundled piano pack');
  const files = [];
  function readBank(bank) {
    const samples = {};
    for (const [key, [size, hash]] of Object.entries(index[bank])) {
      const file = `assets/audition/${bank}/${key}.mp3`;
      const bytes = readFileSync(new URL('../' + file, import.meta.url));
      if (bytes.length !== size || createHash('sha1').update(bytes).digest('hex') !== hash) {
        throw new Error('Invalid audition sample: ' + file);
      }
      samples[key] = bytes;
      files.push(file);
    }
    return samples;
  }
  return { pack, vanilla: readBank('vanilla'), piano: readBank('piano'), files };
}
