import type { ChainCounts, PresetId } from "./effects/pipelines";
import { clamp, type RNG } from "./effects/random";

/**
 * The age card. The counts are what the repost chain really did to the
 * image (see runPipeline); only the years are an estimate, since nothing in
 * the chain has a clock.
 */
export interface AgeStats extends ChainCounts {
  years: number;
}

const YEARS: Record<PresetId, number> = {
  classic: 8,
  qq2008: 16,
  tieba: 13,
  wechat: 9,
  screenshotception: 7,
  screenphoto: 10,
  survivor: 17,
};

export function estimateYears(preset: PresetId, intensity: number, rng: RNG): number {
  const t = clamp(intensity / 100, 0, 1);
  const k = 0.08 + 0.95 * t;
  return Math.max(0.1, Math.round(YEARS[preset] * k * rng.range(0.85, 1.18) * 10) / 10);
}
