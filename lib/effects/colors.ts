import { ctx2d } from "./core";
import { clamp } from "./random";

function buildLUT(offset: number, gain = 1): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) lut[v] = clamp((v - 128) * gain + 128 + offset, 0, 255);
  return lut;
}

function applyLUTs(
  canvas: HTMLCanvasElement,
  lr: Uint8ClampedArray,
  lg: Uint8ClampedArray,
  lb: Uint8ClampedArray,
): HTMLCanvasElement {
  const ctx = ctx2d(canvas, true);
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = lr[d[i]];
    d[i + 1] = lg[d[i + 1]];
    d[i + 2] = lb[d[i + 2]];
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** The unmistakable cold blue cast of 2008-era chat clients. strength 0..1. */
export function blueTint(canvas: HTMLCanvasElement, strength: number): HTMLCanvasElement {
  if (strength <= 0.01) return canvas;
  return applyLUTs(
    canvas,
    buildLUT(-10 * strength, 1 - 0.03 * strength),
    buildLUT(2 * strength),
    buildLUT(14 * strength, 1 + 0.02 * strength),
  );
}
