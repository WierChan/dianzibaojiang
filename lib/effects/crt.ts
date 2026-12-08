import { gaussianBlur } from "./blur";
import { cloneCanvas, createCanvas, ctx2d } from "./core";

export interface CRTOptions {
  /** Blur radius in px for phosphor softness. */
  softness?: number;
  /** 0..1 opacity of horizontal scanlines. */
  scanlineAlpha?: number;
  /** Scanline pitch in px. */
  scanlinePitch?: number;
  /** 0..1 strength of highlight bloom. */
  bloom?: number;
}

/** Old CRT monitor: soft phosphor glow, faint scanlines, blooming highlights. */
export function simulateCRT(canvas: HTMLCanvasElement, opts: CRTOptions): HTMLCanvasElement {
  const { softness = 0, scanlineAlpha = 0, scanlinePitch = 3, bloom = 0 } = opts;
  let out = canvas;
  if (softness > 0.05) out = gaussianBlur(out, softness);
  const ctx = ctx2d(out);
  if (bloom > 0.01) {
    const glow = gaussianBlur(cloneCanvas(out), Math.max(2, Math.min(out.width, out.height) * 0.006));
    ctx.save();
    ctx.globalAlpha = bloom * 0.5;
    ctx.globalCompositeOperation = "lighter";
    ctx.drawImage(glow, 0, 0);
    ctx.restore();
  }
  if (scanlineAlpha > 0.005) {
    const pitch = Math.max(2, Math.round(scanlinePitch));
    const tile = createCanvas(1, pitch);
    const tctx = ctx2d(tile);
    tctx.fillStyle = `rgba(0,0,0,${scanlineAlpha})`;
    tctx.fillRect(0, pitch - 1, 1, 1);
    const pattern = ctx.createPattern(tile, "repeat");
    if (pattern) {
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, out.width, out.height);
    }
  }
  return out;
}
