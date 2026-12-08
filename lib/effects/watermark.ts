import { ctx2d } from "./core";

export type WatermarkPosition = "bottomRight" | "bottomCenter" | "lowerMiddle";

export interface WatermarkOptions {
  text: string;
  /** Font size as a fraction of min(w, h). */
  scale?: number;
  shadowAlpha?: number;
  /** Where it goes — the three spots magiconch rolls between. */
  position?: WatermarkPosition;
  /** Nudge in px, so a re-stamp lands near but not on the last one. */
  dx?: number;
  dy?: number;
}

/**
 * The magiconch-style "@username" watermark: bold white text with a soft dark
 * shadow. Stamped BEFORE aging so it picks up patina itself — and re-stamped
 * a few times along a repost chain, slightly off each time, which is where
 * the ghosted 水印叠水印 pile-up comes from (magiconch re-stamps every round).
 */
export function addWatermark(canvas: HTMLCanvasElement, opts: WatermarkOptions): HTMLCanvasElement {
  const text = opts.text.trim();
  if (!text) return canvas;
  const { scale = 0.042, shadowAlpha = 0.55, position = "bottomRight", dx = 0, dy = 0 } = opts;
  const { width: w, height: h } = canvas;
  const size = Math.max(12, Math.round(Math.min(w, h) * scale));
  const pad = Math.round(size * 0.7);
  const ctx = ctx2d(canvas);
  ctx.save();
  ctx.font = `bold ${size}px "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif`;
  ctx.textAlign = position === "bottomRight" ? "right" : "center";
  ctx.textBaseline = "alphabetic";
  ctx.shadowColor = `rgba(0,0,0,${shadowAlpha})`;
  ctx.shadowBlur = size * 0.18;
  ctx.shadowOffsetX = size * 0.06;
  ctx.shadowOffsetY = size * 0.06;
  ctx.fillStyle = "rgba(255,255,255,0.92)";
  const x = (position === "bottomRight" ? w - pad : w / 2) + dx;
  const baseY = (position === "lowerMiddle" ? h * 0.72 : h - pad) + dy;
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    ctx.fillText(line, x, baseY - (lines.length - 1 - i) * size * 1.25);
  });
  ctx.restore();
  return canvas;
}
