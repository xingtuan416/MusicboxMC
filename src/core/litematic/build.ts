import { gzipSync, gunzipSync } from 'node:zlib';
import { longArrayLength, requiredBits, unpackLongArray } from './bitArray';
import { NbtCompound, TagType } from '../nbt/tag';
import { readNbt } from '../nbt/reader';
import type { BlockState } from '../palette/noteBlock';
import { coreError } from '../errors';
import {
  getInt,
  MAX_LITEMATIC_VOLUME,
  serializeLitematic,
  type RegionData,
  type LitematicMeta,
} from './serialize';

export {
  assertLitematicVolume,
  blockIndex,
  MC_1_20_4_DATA_VERSION,
  LITEMATIC_VERSION_1_20_4,
  type RegionData,
  type LitematicMeta,
} from './serialize';

export function buildLitematic(regions: RegionData[], meta: LitematicMeta): Buffer {
  return gzipSync(serializeLitematic(regions, meta));
}

// ---- Read-back verification ----

export interface ParsedRegion {
  name: string;
  position: { x: number; y: number; z: number };
  size: { x: number; y: number; z: number };
  palette: BlockState[];
  /** Unpacked palette indices, queryable via blockIndex with (x,y,z) */
  indices: Uint32Array;
  /** Raw region-local block entities, preserved for export roundtrip verification. */
  tileEntities: NbtCompound[];
}

export interface ParsedLitematic {
  version: number;
  dataVersion: number;
  metadata: { name: string; author: string; description: string; regionCount: number };
  regions: ParsedRegion[];
}

function getVec3(c: NbtCompound, key: string): { x: number; y: number; z: number } {
  const t = c.value.get(key);
  if (!t || t.type !== TagType.Compound) throw coreError('LITEMATIC_MISSING_COMPOUND', { key });
  return {
    x: getInt(t, 'x'),
    y: getInt(t, 'y'),
    z: getInt(t, 'z'),
  };
}

/** Decompress and parse a .litematic (in-house read-back for verification and simulation). */
export function parseLitematic(buf: Buffer): ParsedLitematic {
  const { tag } = readNbt(gunzipSync(buf, { maxOutputLength: 128 * 1024 * 1024 }));
  if (tag.type !== TagType.Compound) throw coreError('LITEMATIC_ROOT_NOT_COMPOUND');

  const version = getInt(tag, 'Version');
  const dataVersion = getInt(tag, 'MinecraftDataVersion');

  const metaTag = tag.value.get('Metadata');
  if (!metaTag || metaTag.type !== TagType.Compound) throw coreError('LITEMATIC_MISSING_METADATA');
  const text = (key: string): string => {
    const entry = metaTag.value.get(key);
    return entry?.type === TagType.String ? entry.value : '';
  };
  const metadata = {
    name: text('Name'),
    author: text('Author'),
    description: text('Description'),
    regionCount: getInt(metaTag, 'RegionCount'),
  };

  const regionsTag = tag.value.get('Regions');
  if (!regionsTag || regionsTag.type !== TagType.Compound) throw coreError('LITEMATIC_MISSING_REGIONS');

  const regions: ParsedRegion[] = [];
  let totalVolume = 0;
  for (const [name, regionTag] of regionsTag.value) {
    if (regionTag.type !== TagType.Compound) continue;
    const position = getVec3(regionTag, 'Position');
    const size = getVec3(regionTag, 'Size');
    const volume = Math.abs(size.x) * Math.abs(size.y) * Math.abs(size.z);
    totalVolume += volume;
    if (volume === 0 || !Number.isSafeInteger(totalVolume) || totalVolume > MAX_LITEMATIC_VOLUME) {
      throw coreError('LITEMATIC_VOLUME_LIMIT', { limit: MAX_LITEMATIC_VOLUME });
    }

    const paletteTag = regionTag.value.get('BlockStatePalette');
    if (!paletteTag || paletteTag.type !== TagType.List) throw coreError('LITEMATIC_MISSING_PALETTE');
    const palette: BlockState[] = paletteTag.value.map((entry) => {
      if (entry.type !== TagType.Compound) throw coreError('LITEMATIC_BAD_PALETTE_ENTRY');
      const nameTag = entry.value.get('Name');
      const propsTag = entry.value.get('Properties');
      const state: BlockState = { name: nameTag ? (nameTag as { value: string }).value : 'minecraft:air' };
      if (propsTag && propsTag.type === TagType.Compound) {
        const props: Record<string, string> = {};
        for (const [k, v] of propsTag.value) props[k] = (v as { value: string }).value;
        state.properties = props;
      }
      return state;
    });

    const statesTag = regionTag.value.get('BlockStates');
    if (!statesTag || statesTag.type !== TagType.LongArray) throw coreError('LITEMATIC_MISSING_BLOCK_STATES');

    const bits = requiredBits(palette.length);
    if (!Number.isSafeInteger(volume) || statesTag.value.length !== longArrayLength(volume, bits)) {
      throw coreError('LITEMATIC_BLOCK_STATE_LENGTH');
    }
    const indices = unpackLongArray(statesTag.value, volume, bits);
    const entitiesTag = regionTag.value.get('TileEntities');
    const tileEntities =
      entitiesTag?.type === TagType.List
        ? entitiesTag.value.filter((entry): entry is NbtCompound => entry.type === TagType.Compound)
        : [];
    regions.push({ name, position, size, palette, indices, tileEntities });
  }

  return { version, dataVersion, metadata, regions };
}
