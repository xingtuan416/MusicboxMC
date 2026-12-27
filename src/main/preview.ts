import type { sliceRegions } from '../core/layout/regions';
import type { RegionData } from '../core/litematic/build';
import type { PreviewData } from './types';

/**
 * The top-down preview the renderer draws.
 *
 * Each X/Z cell has separate base, wire and note layers. This also represents
 * dust on the raised stone spine beside the notes.
 */

const EMPTY_LAYER: Readonly<Record<number, string>> = Object.freeze({});

export const EMPTY_PREVIEW: PreviewData = {
  size: { x: 0, y: 0, z: 0 },
  origin: { x: 0, z: 0 },
  wireCells: EMPTY_LAYER,
  repeaterDelays: EMPTY_LAYER,
  repeaterFacings: EMPTY_LAYER,
  noteCells: EMPTY_LAYER,
  baseCells: EMPTY_LAYER,
  blocks: [],
};

export function toRegionData(slices: ReturnType<typeof sliceRegions>): RegionData[] {
  return slices.map((s) => ({
    position: s.position,
    size: s.size,
    blocks: s.blocks.map((b) => ({
      x: b.pos.x,
      y: b.pos.y,
      z: b.pos.z,
      state: { name: b.block, properties: b.props ?? {} },
    })),
    // The lane signs are the only block entities in a redstone export; dropping them
    // here writes blank signs to the schematic.
    ...(s.tileEntities ? { tileEntities: s.tileEntities } : {}),
  }));
}

/** The preview layers by block type: wire / note blocks / floor. */
export function buildPreview(
  slices: ReturnType<typeof sliceRegions>,
  topDown = false,
  boundsOnly = false,
): PreviewData {
  if (slices.length === 0) return EMPTY_PREVIEW;

  let minX = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const s of slices) {
    minX = Math.min(minX, s.position.x);
    minZ = Math.min(minZ, s.position.z);
    maxX = Math.max(maxX, s.position.x + s.size.x);
    maxZ = Math.max(maxZ, s.position.z + s.size.z);
    minY = Math.min(minY, s.position.y);
    maxY = Math.max(maxY, s.position.y + s.size.y);
  }
  const width = maxX - minX;
  const depth = maxZ - minZ;

  // The editor indexes the full circuit in its own coordinate system.
  // Do not create another set of sparse layer maps just to obtain its bounds.
  if (boundsOnly)
    return { ...EMPTY_PREVIEW, size: { x: width, y: maxY - minY, z: depth }, origin: { x: minX, z: minZ } };

  // Store only occupied grid cells. Keys are row-major: z * width + x.
  const wireCells: Record<number, string> = {};
  const repeaterDelays: Record<number, string> = {};
  const repeaterFacings: Record<number, string> = {};
  const noteCells: Record<number, string> = {};
  const baseCells: Record<number, string> = {};
  const baseHeights: Record<number, number> = {};

  for (const s of slices) {
    for (const b of s.blocks) {
      const gx = s.position.x + b.pos.x - minX;
      const gz = s.position.z + b.pos.z - minZ;
      if (b.pos.x < 0 || b.pos.x >= s.size.x || b.pos.z < 0 || b.pos.z >= s.size.z) continue;
      const idx = gz * width + gx;
      const layer =
        b.block === 'minecraft:redstone_wire' || b.block === 'minecraft:repeater'
          ? wireCells
          : b.block === 'minecraft:note_block'
            ? noteCells
            : baseCells;
      // The start region stacks its gold button mount on a stone foundation.
      if (layer === baseCells && (topDown || s.trackIndex === -3)) {
        const y = s.position.y + b.pos.y;
        if (y >= (baseHeights[idx] ?? -Infinity)) {
          layer[idx] = b.block;
          baseHeights[idx] = y;
        }
      } else if (layer[idx] === undefined) layer[idx] = b.block;
      if (layer === wireCells && b.block === 'minecraft:repeater') {
        repeaterDelays[idx] = b.props?.delay ?? '';
        repeaterFacings[idx] = b.props?.facing ?? 'west';
      }
    }
  }

  const blocks = new Set<string>();
  for (const layer of [wireCells, noteCells, baseCells]) {
    for (const cell of Object.values(layer)) blocks.add(cell);
  }
  return {
    size: { x: width, y: maxY - minY, z: depth },
    origin: { x: minX, z: minZ },
    wireCells,
    repeaterDelays,
    repeaterFacings,
    noteCells,
    baseCells,
    blocks: [...blocks].sort(),
  };
}
