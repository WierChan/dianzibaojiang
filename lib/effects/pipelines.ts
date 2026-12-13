import { gaussianBlur } from "./blur";
import { blueTint } from "./colors";
import { capCanvas } from "./core";
import { simulateCRT } from "./crt";
import { jpegRoundTrip } from "./jpeg";
import { stripColorProfile } from "./profile";
import { clamp, createRng, lerp, type RNG } from "./random";
import { capLongEdge, resizeTo } from "./resize";
import { crop, simulateScreenshot } from "./screenshot";
import { simulateScreenPhoto } from "./screenphoto";
import { unsharpMask } from "./sharpen";
import { addWatermark, type WatermarkPosition } from "./watermark";

/*
 * How this works
 * --------------
 * Internet patina is not a filter, it is a history: one picture passes
 * through dozens of phones and platforms, and each pass re-encodes it. So
 * every preset is a *repost chain*. The picture is first shrunk to the size
 * its platforms serve, then sent through N generations of our own JPEG codec
 * (lib/effects/jpeg.ts). Each generation:
 *
 *   • is encoded by the phone that reposts it and decoded by the phone that
 *     receives it. Some of those phones are pre-2016 Android, whose encoder
 *     truncated its colour conversion and whose decoder truncated its IDCT.
 *     That bias is the whole green-and-dark drift: it grows by itself with
 *     the number of old phones in the chain, and pure greys/whites resist it
 *     the way they do in real reposts. Nothing paints a green tint on top.
 *   • lands the 8×8 grid somewhere new (crops, screenshots) and uses a new
 *     quality. Re-saving at a fixed grid and quality stops changing after a
 *     handful of passes; this is what lets damage keep piling up.
 *   • may re-upload a little smaller, may get the uploader's watermark
 *     stamped on again (slightly off — 水印叠水印), and rarely gets a light
 *     sharpen from some app.
 *
 * Sources and measurements: docs/research.md.
 */

export type PresetId =
  | "classic"
  | "qq2008"
  | "tieba"
  | "wechat"
  | "screenshotception"
  | "screenphoto"
  | "survivor";

export interface PresetInfo {
  id: PresetId;
  name: string;
  description: string;
}

export const PRESETS: PresetInfo[] = [
  { id: "classic", name: "互联网经典", description: "泛用型流传:几十次转存,方块和振铃越叠越厚,偶尔经过老安卓机" },
  { id: "qq2008", name: "QQ 2008", description: "小图狠压缩、过度锐化、在 CRT 冷白屏上看" },
  { id: "tieba", name: "百度贴吧", description: "2016 年前的安卓机转存几十次:颜色截断误差越积越多,越传越绿、越传越暗" },
  { id: "wechat", name: "微信转发", description: "丢失色彩配置变灰、截图再发、反复转存" },
  { id: "screenshotception", name: "截图套截图", description: "被反复截图再发出去,状态栏残影、裁剪漂移、每次都重压" },
  { id: "screenphoto", name: "手机屏摄", description: "拿手机拍屏幕:透视、失焦、真摩尔纹、眩光、传感器噪点" },
  { id: "survivor", name: "互联网活化石", description: "十五年什么都经历过:变绿、截图、屏摄、丢配置,一次不落" },
];

export interface PipelineOptions {
  preset: PresetId;
  /** 0–100 */
  intensity: number;
  seed: string;
  /** "@username" watermark: stamped before aging, re-stamped along the way. */
  watermark?: string;
  /** Cap the working resolution (for fast previews). Omit for full-res. */
  maxDim?: number;
  /**
   * Keep the output at the size the repost chain ends at (default true).
   * When false the finished image is scaled back up to the original
   * dimensions — same damage, original pixel count.
   */
  resize?: boolean;
  onProgress?: (done: number, total: number, label: string) => void;
}

/**
 * Every render starts from the source capped to this long edge, whatever the
 * source size. The page previews at the same cap, so preview and download
 * feed the chain identical pixels and come out identical.
 */
const WORK_CAP = 1600;

/**
 * Long edge the repost chain runs at, [intensity 0, intensity 100]. Every
 * generation happens at this size, so its blocks survive to the output
 * instead of being averaged away by a final downscale. Must stay ≤ WORK_CAP.
 */
const CHAIN_SIZE: Record<PresetId, readonly [number, number]> = {
  classic: [1600, 560],
  qq2008: [1024, 400],
  tieba: [1280, 640],
  wechat: [1280, 640],
  screenshotception: [1170, 540],
  screenphoto: [1280, 600],
  survivor: [1080, 420],
};

/** What actually happened to the image along the chain: counted, not estimated. */
export interface ChainCounts {
  /** Reposts: someone saved it and posted it again. */
  uploads: number;
  screenshots: number;
  /** Photographed off a screen with a phone. */
  screenPhotos: number;
  /** Every JPEG save it went through: one per upload, one per screen photo. */
  compressions: number;
}

export interface PipelineResult {
  canvas: HTMLCanvasElement;
  counts: ChainCounts;
}

interface Step {
  label: string;
  /** Marks the steps the age card counts. */
  kind?: "upload" | "screenshot" | "screenphoto";
  run: (c: HTMLCanvasElement) => Promise<HTMLCanvasElement> | HTMLCanvasElement;
}

const yieldToUI = () => new Promise<void>((r) => setTimeout(r, 0));

/** Pixel-unit scale so radii/shifts look the same at any working size. */
const sizeFactor = (long: number) => clamp(long / 1300, 0.35, 6);

export async function runPipeline(
  source: HTMLCanvasElement,
  opts: PipelineOptions,
): Promise<PipelineResult> {
  const base = opts.maxDim ? capCanvas(source, opts.maxDim) : source;
  // Size to restore when resize is off: the real source for downloads.
  const origLong = Math.max(base.width, base.height);
  let canvas = capCanvas(base, WORK_CAP);
  const t = clamp(opts.intensity / 100, 0, 1);
  const rng = createRng(`${opts.seed}::${opts.preset}`);
  const workLong = Math.max(canvas.width, canvas.height);
  const [hi, lo] = CHAIN_SIZE[opts.preset];
  const chainLong = Math.min(
    workLong,
    Math.round(lerp(hi, lo, t) * createRng(`${opts.seed}::cap`).range(0.88, 1)),
  );
  const watermark = opts.watermark?.trim() || undefined;

  const steps: Step[] = [];
  if (watermark) steps.push({ label: "盖水印", run: (c) => addWatermark(c, { text: watermark }) });
  steps.push({ label: "上传压缩尺寸", run: (c) => capLongEdge(c, chainLong, "medium") });
  steps.push(...BUILDERS[opts.preset]({ rng, t, long: chainLong, watermark }));
  if (opts.resize === false) {
    // Same damage, original pixel count: blow the finished image back up.
    steps.push({
      label: "还原尺寸",
      run: (c) => {
        const k = origLong / Math.max(c.width, c.height);
        return k > 1.001 ? resizeTo(c, c.width * k, c.height * k, "medium") : c;
      },
    });
  }

  for (let i = 0; i < steps.length; i++) {
    opts.onProgress?.(i, steps.length, steps[i].label);
    canvas = await steps[i].run(canvas);
    await yieldToUI();
  }
  opts.onProgress?.(steps.length, steps.length, "完成");
  return { canvas, counts: countSteps(steps) };
}

function countSteps(steps: Step[]): ChainCounts {
  const n = (kind: Step["kind"]) => steps.filter((s) => s.kind === kind).length;
  const uploads = n("upload");
  const screenPhotos = n("screenphoto");
  return { uploads, screenshots: n("screenshot"), screenPhotos, compressions: uploads + screenPhotos };
}

/* ------------------------------------------------------------ the chain */

interface BuildContext {
  rng: RNG;
  t: number;
  /** Long edge the chain runs at. */
  long: number;
  watermark?: string;
}

type Builder = (ctx: BuildContext) => Step[];

/** What kind of places a chain passes through. */
interface Platform {
  /** JPEG quality window [low, high] for an ordinary hop (libjpeg 1–100). */
  quality: readonly [number, number];
  /** Chance a hop goes through a terrible platform instead (quality 35–50). */
  awful: number;
  /** Chance a phone along the way is a pre-2016 Android (truncating codec). */
  oldAndroid: number;
  /** Chance a hop re-uploads smaller, and by how much. */
  shrink: number;
  shrinkBy: readonly [number, number];
  /** Chance the uploader's watermark gets stamped on again at a hop. */
  restamp: number;
  /** Chance an app lightly sharpens before saving (budgeted per chain). */
  sharpen: number;
  sharpenAmount: readonly [number, number];
}

/**
 * State shared by every hop of one chain: the running repost number (for the
 * progress text), whether the phone currently holding the picture is an old
 * Android (it encodes the next hop; the receiving phone decodes it and then
 * holds it), the sharpening budget (a real chain gets sharpened a couple of
 * times at most — compounding it every hop explodes into white speckle), and
 * the floor re-uploads may shrink to.
 */
interface Chain {
  n: number;
  holderOld: boolean;
  altSpot: WatermarkPosition;
  sharpLeft: number;
  minLong: number;
  watermark?: string;
}

function newChain(ctx: BuildContext, p: Platform, sharpenings: readonly [number, number]): Chain {
  return {
    n: 0,
    holderOld: ctx.rng.chance(p.oldAndroid),
    altSpot: ctx.rng.chance(0.7) ? "bottomCenter" : "lowerMiddle",
    sharpLeft: Math.round(lerp(sharpenings[0], sharpenings[1], ctx.t)),
    minLong: ctx.long * 0.85,
    watermark: ctx.watermark,
  };
}

/**
 * Re-stamps pile up mostly where the first one sits (bottom right). The rest
 * go to one other spot per chain — two piles at most, not a scatter.
 */
function stampSpot(rng: RNG, chain: Chain): WatermarkPosition {
  return rng.chance(0.8) ? "bottomRight" : chain.altSpot;
}

/** One repost: the holder saves and posts it, the next phone downloads it. */
function hop(rng: RNG, p: Platform, chain: Chain, label = `第 ${++chain.n} 次转存`): Step {
  // Roll everything up front so the step is a pure function of the seed.
  const quality = rng.chance(p.awful) ? rng.range(35, 50) : rng.range(p.quality[0], p.quality[1]);
  const encoderOld = chain.holderOld;
  const decoderOld = rng.chance(p.oldAndroid);
  chain.holderOld = decoderOld;
  let sharp = 0;
  if (chain.sharpLeft > 0 && rng.chance(p.sharpen)) {
    sharp = rng.range(p.sharpenAmount[0], p.sharpenAmount[1]);
    chain.sharpLeft--;
  }
  const scale = rng.chance(p.shrink) ? rng.range(p.shrinkBy[0], p.shrinkBy[1]) : 1;
  // Rolled whether or not there is a watermark, so typing one in doesn't
  // reshuffle the rest of the chain for the same seed.
  const restamp = rng.chance(p.restamp);
  const spot = stampSpot(rng, chain);
  const jx = rng.range(-1, 1);
  const jy = rng.range(-1, 1);
  const stamp = restamp && chain.watermark ? { text: chain.watermark, position: spot, jx, jy } : null;
  const offsetX = rng.int(0, 15);
  const offsetY = rng.int(0, 15);
  return {
    label,
    kind: "upload",
    run: (c) => {
      let x = c;
      const long = Math.max(x.width, x.height);
      if (scale < 0.999 && long * scale >= chain.minLong) {
        x = resizeTo(x, x.width * scale, x.height * scale, "medium");
      }
      if (stamp) {
        const k = Math.max(x.width, x.height) / 500;
        addWatermark(x, {
          text: stamp.text,
          position: stamp.position,
          dx: stamp.jx * 10 * k,
          dy: stamp.jy * 8 * k,
        });
      }
      if (sharp > 0) x = unsharpMask(x, sharp, 1);
      return jpegRoundTrip(x, {
        quality,
        offsetX,
        offsetY,
        encoder: encoderOld ? "android2015" : "libjpeg",
        decoder: decoderOld ? "android2015" : "libjpeg",
      });
    },
  };
}

/** `count` reposts through the same kind of platform. */
function hops(rng: RNG, p: Platform, count: number, chain: Chain): Step[] {
  return Array.from({ length: count }, () => hop(rng, p, chain));
}

/** Someone screenshots it on a phone, shares the screenshot, crops sloppily. */
function screenshotRound(
  { rng, t, long }: BuildContext,
  p: Platform,
  chain: Chain,
  label = "被截图",
): Step[] {
  const screenWidth = rng.pick([640, 750, 828, 1080, 1170]);
  const dark = rng.chance(0.6);
  const jitter = () => rng.int(0, Math.round(1 + 4 * t));
  const sliver = rng.chance(0.3 * t) ? rng.int(1, 3) : 0;
  const extra = rng.int(0, 3);
  const edges = [jitter(), jitter(), jitter()] as const;
  let barH = 0;
  return [
    {
      label,
      kind: "screenshot",
      run: (c) => {
        const res = simulateScreenshot(c, { screenWidth, dark, rng });
        barH = res.barHeight;
        return res.canvas;
      },
    },
    hop(rng, p, chain, "截图发出去"),
    {
      label: "手抖裁剪",
      // Occasionally under-crops the bar, leaving the telltale 1–2px sliver.
      run: (c) => crop(c, edges[0], Math.max(0, barH - sliver + extra), edges[1], edges[2]),
    },
    // The screenshot blew it up to screen width; the next platform shrinks it.
    { label: "平台再压尺寸", run: (c) => capLongEdge(c, long, "medium") },
  ];
}

const stripProfile = (amount = 1): Step => ({
  label: "丢失色彩配置",
  run: (c) => stripColorProfile(c, amount),
});

/* --------------------------------------------------------------- presets */

const classic: Builder = (ctx) => {
  const { rng, t } = ctx;
  const web: Platform = {
    quality: [lerp(85, 55, t), lerp(92, 82, t)],
    awful: 0.15 * t,
    oldAndroid: 0.35,
    shrink: 0.2,
    shrinkBy: [0.88, 0.97],
    restamp: 0.15,
    sharpen: 0.15,
    sharpenAmount: [0.15, 0.35],
  };
  const chain = newChain(ctx, web, [0, 2]);
  const n = Math.round(lerp(2, 36, t));
  const steps = hops(rng, web, n, chain);
  if (t > 0.25 && rng.chance(0.6)) {
    steps.splice(Math.floor(n / 2), 0, ...screenshotRound(ctx, web, chain));
  }
  if (rng.chance(0.5)) steps.splice(1, 0, stripProfile());
  return steps;
};

const tieba: Builder = (ctx) => {
  const { rng, t } = ctx;
  const forum: Platform = {
    quality: [lerp(85, 55, t), lerp(92, 82, t)],
    awful: 0.1 * t,
    oldAndroid: lerp(0.5, 0.75, t),
    shrink: 0.25,
    shrinkBy: [0.88, 0.97],
    restamp: 0.25,
    sharpen: 0.1,
    sharpenAmount: [0.15, 0.3],
  };
  return hops(rng, forum, Math.round(lerp(3, 45, t)), newChain(ctx, forum, [0, 1]));
};

const qq2008: Builder = (ctx) => {
  const { rng, t, long } = ctx;
  const s = sizeFactor(long);
  // A PC-era chain: no Android yet, just small pictures and low qualities.
  const qq: Platform = {
    quality: [lerp(70, 38, t), lerp(85, 68, t)],
    awful: 0.15 * t,
    oldAndroid: 0,
    shrink: 0.2,
    shrinkBy: [0.85, 0.97],
    restamp: 0.1,
    sharpen: 0.4,
    sharpenAmount: [0.3, 0.55],
  };
  const chain = newChain(ctx, qq, [1, 3]);
  return [
    ...hops(rng, qq, Math.round(lerp(2, 24, t)), chain),
    // Seen on a CRT at the era's common 9300K white point: cold blue whites.
    { label: "CRT 冷白", run: (c) => blueTint(c, lerp(0.15, 0.7, t)) },
    {
      label: "CRT 显示器",
      run: (c) =>
        simulateCRT(c, {
          softness: lerp(0.1, 0.6, t) * s,
          scanlineAlpha: lerp(0.01, 0.06, t),
          scanlinePitch: Math.max(2, Math.round(3 * s)),
          bloom: lerp(0.08, 0.35, t),
        }),
    },
    hop(rng, qq, chain, "存下来再发一次"),
  ];
};

const wechat: Builder = (ctx) => {
  const { rng, t } = ctx;
  const chat: Platform = {
    quality: [lerp(88, 55, t), lerp(92, 78, t)],
    awful: 0.1 * t,
    oldAndroid: 0.1,
    shrink: 0.1,
    shrinkBy: [0.88, 0.97],
    restamp: 0,
    sharpen: 0.05,
    sharpenAmount: [0.15, 0.3],
  };
  const chain = newChain(ctx, chat, [0, 1]);
  const steps: Step[] = [stripProfile(lerp(0.4, 1, t))];
  const n = Math.round(lerp(1, 30, t));
  const shots = t > 0.05 ? Math.round(lerp(0, 5, t) * rng.range(0.7, 1.2)) : 0;
  const between = Math.max(1, Math.floor(n / (shots + 1)));
  for (let r = 0; r <= shots; r++) {
    steps.push(...hops(rng, chat, r === shots ? Math.max(0, n - chain.n) : between, chain));
    if (r < shots) steps.push(...screenshotRound(ctx, chat, chain));
  }
  return steps;
};

const screenshotception: Builder = (ctx) => {
  const { rng, t } = ctx;
  const phone: Platform = {
    quality: [lerp(85, 62, t), lerp(92, 82, t)],
    awful: 0.05 * t,
    oldAndroid: 0.15,
    shrink: 0.05,
    shrinkBy: [0.9, 0.98],
    restamp: 0.1,
    sharpen: 0.05,
    sharpenAmount: [0.15, 0.3],
  };
  const chain = newChain(ctx, phone, [0, 1]);
  const rounds = clamp(1 + Math.round(t * 9 + rng.range(0, 1.5)), 1, 11);
  const steps: Step[] = [];
  for (let r = 0; r < rounds; r++) {
    steps.push(...screenshotRound(ctx, phone, chain, `第 ${r + 1} 次截图`));
    if (rng.chance(0.5)) steps.push(hop(rng, phone, chain, "又被转存一次"));
  }
  return steps;
};

const screenphoto: Builder = (ctx) => {
  const { rng, t, long } = ctx;
  const s = sizeFactor(long);
  const web: Platform = {
    quality: [lerp(88, 68, t), lerp(94, 85, t)],
    awful: 0,
    oldAndroid: 0.15,
    shrink: 0.05,
    shrinkBy: [0.9, 0.98],
    restamp: 0.1,
    sharpen: 0.05,
    sharpenAmount: [0.15, 0.3],
  };
  const chain = newChain(ctx, web, [0, 1]);
  return [
    // Already a little worn before someone pointed a phone at it.
    ...hops(rng, web, Math.round(lerp(1, 8, t)), chain),
    { label: "手机拍屏", kind: "screenphoto", run: (c) => simulateScreenPhoto(c, { rng, t, s }) },
    { label: "平台再压尺寸", run: (c) => capLongEdge(c, long, "medium") },
    ...hops(rng, web, Math.round(lerp(1, 10, t)), chain),
  ];
};

const survivor: Builder = (ctx) => {
  const { rng, t, long } = ctx;
  const s = sizeFactor(long);
  const old: Platform = {
    quality: [lerp(80, 50, t), lerp(90, 80, t)],
    awful: 0.15 * t,
    oldAndroid: lerp(0.4, 0.7, t),
    shrink: 0.2,
    shrinkBy: [0.88, 0.97],
    restamp: 0.3,
    sharpen: 0.1,
    sharpenAmount: [0.15, 0.35],
  };
  const chat: Platform = { ...old, oldAndroid: 0.15, quality: [lerp(85, 65, t), lerp(90, 82, t)] };
  const chain = newChain(ctx, old, [0, 2]);
  const steps: Step[] = [...hops(rng, old, Math.round(lerp(3, 25, t)), chain)];
  if (rng.chance(0.7)) steps.push(stripProfile());
  const shots = Math.round(lerp(0, 4, t));
  for (let r = 0; r < shots; r++) {
    steps.push(...screenshotRound(ctx, chat, chain, `第 ${r + 1} 次截图`));
    steps.push(...hops(rng, old, Math.round(lerp(1, 6, t)), chain));
  }
  if (t > 0.35 && rng.chance(0.5)) {
    steps.push(
      { label: "被拍了屏", kind: "screenphoto", run: (c) => simulateScreenPhoto(c, { rng, t: t * 0.45, s }) },
      { label: "平台再压尺寸", run: (c) => capLongEdge(c, long, "medium") },
    );
  }
  steps.push(...hops(rng, old, Math.round(lerp(2, 15, t)), chain));
  if (rng.chance(0.4)) steps.push({ label: "轻微模糊", run: (c) => gaussianBlur(c, 0.4 * s) });
  return steps;
};

const BUILDERS: Record<PresetId, Builder> = {
  classic,
  qq2008,
  tieba,
  wechat,
  screenshotception,
  screenphoto,
  survivor,
};
