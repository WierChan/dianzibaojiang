import { gaussianBlur } from "./blur";
import { ctx2d } from "./core";

/**
 * Unsharp mask: src + amount·(src − blur(src, radius)). This is what phone
 * galleries and upload pipelines actually run. Unlike the 3×3 laplacian above
 * its gain at the finest detail stays near 1+amount, so applying it a few
 * times along a repost chain builds halos without exploding into noise.
 */
export function unsharpMask(
  canvas: HTMLCanvasElement,
  amount: number,
  radius = 1,
): HTMLCanvasElement {
  if (amount <= 0.02) return canvas;
  const { width: w, height: h } = canvas;
  const blurred = gaussianBlur(canvas, radius);
  const ctx = ctx2d(canvas, true);
  const img = ctx.getImageData(0, 0, w, h);
  const s = img.data;
  const b = ctx2d(blurred, true).getImageData(0, 0, w, h).data;
  for (let i = 0; i < s.length; i += 4) {
    s[i] = s[i] + amount * (s[i] - b[i]);
    s[i + 1] = s[i + 1] + amount * (s[i + 1] - b[i + 1]);
    s[i + 2] = s[i + 2] + amount * (s[i + 2] - b[i + 2]);
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}
