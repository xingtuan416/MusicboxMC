import { createHash } from 'node:crypto';
import { mkdir, open, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { NoteBlockInstrument } from '../core/palette/instruments';

// Java 1.20.4 sound events resolved through its sounds.json and version 12 asset index.
const SAMPLE: Record<NoteBlockInstrument, readonly [hash: string, size: number]> = {
  banjo: ['3429a726bdda71c20b84d20fc35693a5eb04f096', 13285],
  basedrum: ['1afefaa39a53606d2737bab9cb3409350cb2dc9f', 3850],
  bass: ['037b9fb7f74381f354739d015193dc4a6897f620', 5574],
  bell: ['dffb5d6066ba89a4d3a609eb0c607606d4a524e2', 5907],
  bit: ['030a7bf5b32c5b3f821adb35b7601705a45d8420', 12618],
  chime: ['562f63e81572019a66cf795cea914ed6910edb53', 11139],
  cow_bell: ['a69ab2376207659ed24a427d15997bb7fbcd5286', 8428],
  didgeridoo: ['316d979f27d24b28a43ed4d7cfaf1e8c1f899f7b', 12012],
  flute: ['a7f05f19c3e553c61deb61e5e8123a82cdbec758', 8137],
  guitar: ['3ea516355b5ec2bef08d9e6aa3ebc6626acb583b', 7989],
  harp: ['6b6bae253b1032ce3f3b4fb5816a9a819cac7b59', 7533],
  hat: ['fd2b6f745b05a2cf44a4e010f72631de2e5099f6', 3880],
  iron_xylophone: ['10d20bc6c141437a898f73ec631e26efaf36f0b8', 9559],
  pling: ['20d06589bd5ab81a73989bdac8ca59ecd4d66932', 6274],
  snare: ['6967f0af60f480e81d32f1f8e5f88ccafec3a40c', 3969],
  xylophone: ['b7cf6b6ff19146fae41a39025ab709ea90bcc439', 4689],
};

export type AuditionSamples = Partial<Record<NoteBlockInstrument, Uint8Array>>;

const pending = new Map<NoteBlockInstrument, Promise<Uint8Array | undefined>>();

async function readSample(path: string, size: number): Promise<Buffer | undefined> {
  try {
    await using file = await open(path, 'r');
    const stat = await file.stat();
    if (!stat.isFile() || stat.size !== size) return undefined;
    const bytes = Buffer.alloc(size);
    const { bytesRead } = await file.read(bytes, 0, size, 0);
    return bytesRead === size ? bytes : undefined;
  } catch {
    return undefined;
  }
}

function matches(bytes: Uint8Array | undefined, hash: string, size: number): bytes is Uint8Array {
  return bytes?.length === size && createHash('sha1').update(bytes).digest('hex') === hash;
}

async function loadSample(
  instrument: NoteBlockInstrument,
  assets: string,
  cache: string,
  alternate: string | undefined,
  online: boolean,
) {
  const [hash, size] = SAMPLE[instrument];
  const assetPath = `${hash.slice(0, 2)}/${hash}`;
  const paths = [join(assets, 'objects', assetPath), join(cache, hash)];
  if (alternate) paths.push(join(alternate, 'objects', assetPath));
  for (const path of paths) {
    const bytes = await readSample(path, size);
    if (matches(bytes, hash, size)) return Uint8Array.from(bytes);
  }

  if (!online) return undefined;
  try {
    const response = await fetch(`https://resources.download.minecraft.net/${assetPath}`, {
      signal: AbortSignal.timeout(3500),
      redirect: 'error',
    });
    if (!response.ok) return undefined;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!matches(bytes, hash, size)) return undefined;
    try {
      await mkdir(cache, { recursive: true });
      await writeFile(join(cache, hash), bytes);
    } catch {
      // An unavailable cache must not prevent playback.
    }
    return bytes;
  } catch {
    return undefined;
  }
}

/** Read only the fixed note-block assets and return validated bytes to the sandboxed player. */
export async function getAuditionSamples(
  request: unknown,
  assets: string,
  cache: string,
  alternate?: string,
  online = false,
): Promise<AuditionSamples> {
  if (!Array.isArray(request) || request.length > Object.keys(SAMPLE).length) return {};
  const requested = new Set(
    request.filter((id): id is NoteBlockInstrument => typeof id === 'string' && Object.hasOwn(SAMPLE, id)),
  );
  const samples: AuditionSamples = {};
  await Promise.all(
    [...requested].map(async (instrument) => {
      let sample = pending.get(instrument);
      if (!sample) {
        sample = loadSample(instrument, assets, cache, alternate, online);
        pending.set(instrument, sample);
      }
      const bytes = await sample;
      if (bytes) samples[instrument] = bytes;
      else pending.delete(instrument);
    }),
  );
  return samples;
}
