import { BASE_TPS } from './tick';

export interface SpeedRow {
  /** Multiplier, 1.0 is the original speed */
  factor: number;
  /** The corresponding /tick rate value */
  tickRate: number;
  /** Actual playback duration (seconds) */
  durationSec: number;
}

/**
 * Speed conversion table: `/tick rate` raises the game tick rate to baseTps × factor,
 * so the actual duration = track duration / factor.
 */
export function speedTable(durationSec: number, presets: number[], baseTps: number = BASE_TPS): SpeedRow[] {
  if (!Number.isFinite(baseTps) || baseTps <= 0 || !Number.isFinite(durationSec) || durationSec < 0)
    return [];
  return presets
    .map((factor) => {
      const tickRate = baseTps * factor;
      return {
        factor,
        tickRate,
        durationSec: durationSec * (baseTps / tickRate),
      };
    })
    .filter(({ factor, tickRate }) => factor > 0 && tickRate >= 1 && tickRate <= 10_000);
}

/** Format as mm:ss.s */
export function formatDuration(seconds: number): string {
  const tenths = Math.round(Math.abs(seconds) * 10);
  const negative = seconds < 0 && tenths > 0;
  const m = Math.floor(tenths / 600);
  const s = (tenths % 600) / 10;
  return `${negative ? '-' : ''}${m}:${s.toFixed(1).padStart(4, '0')}`;
}
