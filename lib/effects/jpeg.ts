/**
 * A from-scratch baseline JPEG round-trip (encode → decode) in plain JS.
 *
 * Why not just canvas.toBlob("image/jpeg")? Because the interesting part of
 * internet patina lives in the details the browser hides from us:
 *
 *   • where the codec truncates instead of rounding. Until April 2016
 *     Android's Skia encoder did its own 8-bit fixed-point RGB→YCbCr with a
 *     bare `>> 8` (google/skia c7d01d3 removed it), and Android ≤ 6 decoded
 *     with libjpeg's fast IDCT, whose final descale is also a bare shift.
 *     Each knocks Y, Cb and Cr down ~0.5 per generation; Cb↓ + Cr↓ means R
 *     and B fall while G holds — green — and Y↓ darkens. That is the
 *     "越传越绿越暗" drift. Browsers round correctly, so their own encoder can
 *     never reproduce it.
 *   • the 8×8 grid phase — re-saves after a crop/screenshot land blocking on
 *     different pixels, so artifacts stack instead of converging.
 *   • chroma subsampling and how it is upsampled back (smooth "fancy"
 *     triangle filter vs. blocky nearest-neighbour in cheap decoders).
 *   • quality → quantisation tables, using libjpeg's exact scaling formula.
 *
 * Doing it ourselves also makes the output bit-identical across browsers
 * (Chrome, Safari and Firefox each ship different JPEG encoders), so a seed
 * really reproduces the same picture everywhere.
 */

import { ctx2d } from "./core";

// ITU-T T.81 Annex K example tables, raster order (what libjpeg scales).
// prettier-ignore
const STD_LUMA = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55,
  14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92,
  49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];
// prettier-ignore
const STD_CHROMA = [
  17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99,
  24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
];

/** libjpeg's jpeg_quality_scaling + jpeg_add_quant_table (force_baseline). */
export function quantTable(std: readonly number[], quality: number): Float64Array {
  const q = Math.min(100, Math.max(1, Math.round(quality)));
  const scale = q < 50 ? Math.floor(5000 / q) : 200 - q * 2;
  const t = new Float64Array(64);
  for (let i = 0; i < 64; i++) {
    t[i] = Math.min(255, Math.max(1, Math.floor((std[i] * scale + 50) / 100)));
  }
  return t;
}

// Orthonormal 8-point DCT-II basis; JPEG's 2-D FDCT is exactly this, separable.
const COS = new Float64Array(64);
for (let u = 0; u < 8; u++) {
  const a = u === 0 ? Math.SQRT1_2 / 2 : 0.5;
  for (let x = 0; x < 8; x++) COS[u * 8 + x] = a * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
}

const blk = new Float64Array(64);
const tmp = new Float64Array(64);

/**
 * Encode+decode one plane in place: level shift, FDCT, quantise (round to
 * nearest, as libjpeg does), dequantise, IDCT, clamp. w/h must be multiples
 * of 8. `truncIdct` floors the IDCT output instead of rounding it — libjpeg's
 * jidctfst.c without USE_ACCURATE_ROUNDING, i.e. old Android's default.
 */
function codePlane(p: Float32Array, w: number, h: number, Q: Float64Array, truncIdct: boolean): void {
  const half = truncIdct ? 128 : 128.5;
  for (let by = 0; by < h; by += 8) {
    for (let bx = 0; bx < w; bx += 8) {
      for (let y = 0; y < 8; y++) {
        const row = (by + y) * w + bx;
        for (let x = 0; x < 8; x++) blk[y * 8 + x] = p[row + x] - 128;
      }
      // FDCT: columns then rows.
      for (let u = 0; u < 8; u++) {
        for (let x = 0; x < 8; x++) {
          let s = 0;
          for (let y = 0; y < 8; y++) s += COS[u * 8 + y] * blk[y * 8 + x];
          tmp[u * 8 + x] = s;
        }
      }
      for (let u = 0; u < 8; u++) {
        for (let v = 0; v < 8; v++) {
          let s = 0;
          for (let x = 0; x < 8; x++) s += COS[v * 8 + x] * tmp[u * 8 + x];
          const q = Q[u * 8 + v];
          blk[u * 8 + v] = Math.round(s / q) * q;
        }
      }
      // IDCT: rows then columns.
      for (let u = 0; u < 8; u++) {
        for (let x = 0; x < 8; x++) {
          let s = 0;
          for (let v = 0; v < 8; v++) s += COS[v * 8 + x] * blk[u * 8 + v];
          tmp[u * 8 + x] = s;
        }
      }
      for (let y = 0; y < 8; y++) {
        const row = (by + y) * w + bx;
        for (let x = 0; x < 8; x++) {
          let s = 0;
          for (let u = 0; u < 8; u++) s += COS[u * 8 + y] * tmp[u * 8 + x];
          const v = Math.floor(s + half);
          p[row + x] = v < 0 ? 0 : v > 255 ? 255 : v;
        }
      }
    }
  }
}

export interface JpegOptions {
  /** libjpeg quality, 1–100. */
  quality: number;
  /** Chroma subsampling. Default 4:2:0 — what nearly every platform uses. */
  subsampling?: "444" | "420";
  /**
   * Grid phase in px (0–15). A re-save after a crop/screenshot never lines up
   * with the previous 8×8 (16×16 MCU) grid, so blocking compounds.
   */
  offsetX?: number;
  offsetY?: number;
  /**
   * Who encodes. "libjpeg" = correctly rounded floating conversion (every
   * modern encoder, browsers included). "android2015" = Skia's pre-2016
   * 8-bit fixed-point conversion with truncating shifts — the green bug.
   */
  encoder?: "libjpeg" | "android2015";
  /**
   * Who decodes. "libjpeg" = accurate IDCT + smooth "fancy" chroma
   * upsampling. "android2015" = fast IDCT that truncates, and chroma copied
   * 2×2 (blocky colour) as old Skia did with visual optimisations off.
   */
  decoder?: "libjpeg" | "android2015";
}

/** Round-trip a canvas through one JPEG generation. Returns the same canvas. */
export function jpegRoundTrip(canvas: HTMLCanvasElement, opts: JpegOptions): HTMLCanvasElement {
  const { width: w, height: h } = canvas;
  const ctx = ctx2d(canvas, true);
  const img = ctx.getImageData(0, 0, w, h);
  jpegRoundTripData(img.data, w, h, opts);
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** Same as jpegRoundTrip, on raw RGBA bytes (alpha ignored). */
export function jpegRoundTripData(
  d: Uint8ClampedArray,
  w: number,
  h: number,
  {
    quality,
    subsampling = "420",
    offsetX = 0,
    offsetY = 0,
    encoder = "libjpeg",
    decoder = "libjpeg",
  }: JpegOptions,
): void {
  const sub = subsampling === "420";
  const legacyEnc = encoder === "android2015";
  const legacyDec = decoder === "android2015";
  const mcu = sub ? 16 : 8;
  const ox = ((Math.round(offsetX) % mcu) + mcu) % mcu;
  const oy = ((Math.round(offsetY) % mcu) + mcu) % mcu;
  const PW = Math.ceil((w + ox) / mcu) * mcu;
  const PH = Math.ceil((h + oy) / mcu) * mcu;
  const n = PW * PH;

  // 1. RGB → YCbCr (JFIF full range) on a padded, grid-shifted canvas.
  //    Padding replicates edges, as encoders do for partial MCUs.
  const Y = new Float32Array(n);
  const Cb = new Float32Array(n);
  const Cr = new Float32Array(n);
  for (let py = 0; py < PH; py++) {
    const sy = Math.min(h - 1, Math.max(0, py - oy));
    for (let px = 0; px < PW; px++) {
      const sx = Math.min(w - 1, Math.max(0, px - ox));
      const i = (sy * w + sx) * 4;
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      const p = py * PW + px;
      if (legacyEnc) {
        // Verbatim from Skia before c7d01d3 ("8bit - fast, slightly less
        // precise"). `>>` floors, negatives included. Coefficients sum to
        // 256 / 0 / 0, so pure greys are exact; colours lose ~0.5 per channel.
        Y[p] = (77 * r + 150 * g + 29 * b) >> 8;
        Cb[p] = ((-43 * r - 85 * g + 128 * b) >> 8) + 128;
        Cr[p] = ((128 * r - 107 * g - 21 * b) >> 8) + 128;
      } else {
        Y[p] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
        const cb = Math.round(-0.168736 * r - 0.331264 * g + 0.5 * b + 128);
        const cr = Math.round(0.5 * r - 0.418688 * g - 0.081312 * b + 128);
        Cb[p] = cb < 0 ? 0 : cb > 255 ? 255 : cb;
        Cr[p] = cr < 0 ? 0 : cr > 255 ? 255 : cr;
      }
    }
  }

  // 2. Chroma subsampling (2×2 box, libjpeg h2v2_downsample's alternating bias).
  let CW = PW;
  let CH = PH;
  let cb: Float32Array = Cb;
  let cr: Float32Array = Cr;
  if (sub) {
    CW = PW / 2;
    CH = PH / 2;
    cb = new Float32Array(CW * CH);
    cr = new Float32Array(CW * CH);
    for (let y = 0; y < CH; y++) {
      for (let x = 0; x < CW; x++) {
        const a = 2 * y * PW + 2 * x;
        const bias = x & 1 ? 2 : 1;
        cb[y * CW + x] = (Cb[a] + Cb[a + 1] + Cb[a + PW] + Cb[a + PW + 1] + bias) >> 2;
        cr[y * CW + x] = (Cr[a] + Cr[a + 1] + Cr[a + PW] + Cr[a + PW + 1] + bias) >> 2;
      }
    }
  }

  // 3. DCT → quantise → dequantise → IDCT, per plane.
  codePlane(Y, PW, PH, quantTable(STD_LUMA, quality), legacyDec);
  const QC = quantTable(STD_CHROMA, quality);
  codePlane(cb, CW, CH, QC, legacyDec);
  codePlane(cr, CW, CH, QC, legacyDec);

  // 4. Chroma upsampling back to full resolution.
  let ub: Float32Array = cb;
  let ur: Float32Array = cr;
  if (sub) {
    ub = upsample2x(cb, CW, CH, !legacyDec);
    ur = upsample2x(cr, CW, CH, !legacyDec);
  }

  // 5. YCbCr → RGB (libjpeg's jdcolor.c rounds, old Android included),
  //    written back into the un-padded frame.
  for (let y = 0; y < h; y++) {
    const prow = (y + oy) * PW + ox;
    for (let x = 0; x < w; x++) {
      const p = prow + x;
      const yy = Y[p];
      const u = ub[p] - 128;
      const v = ur[p] - 128;
      const i = (y * w + x) * 4;
      d[i] = Math.round(yy + 1.402 * v);
      d[i + 1] = Math.round(yy - 0.344136 * u - 0.714136 * v);
      d[i + 2] = Math.round(yy + 1.772 * u);
    }
  }
}

/** 2× upsample in both axes: libjpeg-style triangle ("fancy") or 2×2 copy. */
function upsample2x(src: Float32Array, cw: number, ch: number, fancy: boolean): Float32Array {
  const W = cw * 2;
  const H = ch * 2;
  const out = new Float32Array(W * H);
  if (!fancy) {
    for (let y = 0; y < H; y++) {
      const srow = (y >> 1) * cw;
      for (let x = 0; x < W; x++) out[y * W + x] = src[srow + (x >> 1)];
    }
    return out;
  }
  // Each output sample = ¾ nearest + ¼ next-nearest, separably (h2v2_fancy).
  for (let y = 0; y < H; y++) {
    const cy = y >> 1;
    const ny = Math.min(ch - 1, Math.max(0, y & 1 ? cy + 1 : cy - 1));
    const r0 = cy * cw;
    const r1 = ny * cw;
    for (let x = 0; x < W; x++) {
      const cx = x >> 1;
      const nx = Math.min(cw - 1, Math.max(0, x & 1 ? cx + 1 : cx - 1));
      const v =
        (9 * src[r0 + cx] + 3 * src[r0 + nx] + 3 * src[r1 + cx] + src[r1 + nx]) / 16;
      out[y * W + x] = Math.round(v);
    }
  }
  return out;
}
