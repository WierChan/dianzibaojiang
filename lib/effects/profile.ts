import { ctx2d } from "./core";

/**
 * Colour-profile loss — the real reason reposts look washed out.
 *
 * Phones shoot in Display P3. When an upload pipeline strips the ICC profile
 * (common for years on chat apps and forums), the P3 pixel numbers get read
 * as if they were sRGB. P3 numbers for a given colour are *less* saturated
 * than the sRGB numbers for that same colour, so everything goes duller —
 * reds and greens most. We reproduce it exactly: take the sRGB colour,
 * re-express it as P3 numbers, then show those numbers as sRGB.
 *
 * `amount` 0..1 blends toward the stripped result (1 = the real thing).
 */

// Linear sRGB → linear Display P3 (both D65).
const M = [
  0.822462, 0.177538, 0.0,
  0.033194, 0.966806, 0.0,
  0.017083, 0.072397, 0.91052,
];

const toLinear = new Float64Array(256);
for (let v = 0; v < 256; v++) {
  const c = v / 255;
  toLinear[v] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

const ENC_STEPS = 4096;
const toEncoded = new Float64Array(ENC_STEPS + 1);
for (let k = 0; k <= ENC_STEPS; k++) {
  const l = k / ENC_STEPS;
  toEncoded[k] = 255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * Math.pow(l, 1 / 2.4) - 0.055);
}
const encode = (l: number): number =>
  toEncoded[Math.round((l < 0 ? 0 : l > 1 ? 1 : l) * ENC_STEPS)];

export function stripColorProfile(canvas: HTMLCanvasElement, amount = 1): HTMLCanvasElement {
  if (amount <= 0.01) return canvas;
  const ctx = ctx2d(canvas, true);
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  const a = Math.min(1, amount);
  for (let i = 0; i < d.length; i += 4) {
    const r = toLinear[d[i]];
    const g = toLinear[d[i + 1]];
    const b = toLinear[d[i + 2]];
    const pr = encode(M[0] * r + M[1] * g + M[2] * b);
    const pg = encode(M[3] * r + M[4] * g + M[5] * b);
    const pb = encode(M[6] * r + M[7] * g + M[8] * b);
    d[i] += (pr - d[i]) * a;
    d[i + 1] += (pg - d[i + 1]) * a;
    d[i + 2] += (pb - d[i + 2]) * a;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}
