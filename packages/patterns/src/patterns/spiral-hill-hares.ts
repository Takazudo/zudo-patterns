import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'spiralSize', label: 'Spiral Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'race', label: 'Race', min: 0.6, max: 1.6, step: 0.05, defaultValue: 1.1 },
  { type: 'slider', key: 'hares', label: 'Hares', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Motifs shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels, so they stay readable. The backing scale is taken out here, so the
 * oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  // At least seven tenths of the full size, so that the granularity still works on small pictures
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.7, smallest));
}

// ── Colours ─────────

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
  skins: string[];
  hairs: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  // Pastels and dark mixtures get a stronger end for outlines and faces
  if (contrastRatio(pale, ink) < 4.5) {
    if (lightness(bg) < contrastRatio(bg, '#ffffff')) pale = lerpColor(pale, '#ffffff', 0.55);
    else ink = lerpColor(ink, '#000000', 0.62);
  }
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37'] : tones([0.98, 0.72, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** The palette's colour closest to a hue, at a lightness from 0 to 100. It stays strong, where a mix with cream or black gets dull. */
function vivid(look: Look, hue: number, lightness: number, most = 55): string {
  if (look.single) return lerpColor(look.ink, look.pale, lightness / 100);
  const { h, s } = rgbToHsl(...hexToRgb(nearestHue(look.brights, hue)));
  return rgbToHex(...hslToRgb(h, Math.min(s, most), lightness));
}

/** The first colour that is easy to tell from `base`, by hue or by brightness */
function distinct(base: string, candidates: readonly string[], far = 105): string {
  const [r, g, b] = hexToRgb(base);
  const distance = (color: string) => {
    const [r2, g2, b2] = hexToRgb(color);
    return Math.hypot(r - r2, g - g2, b - b2);
  };
  return candidates.find((color) => distance(color) >= far) ?? contrastingColor(base, candidates);
}

// ── Drawing ─────────

/** Adds a smooth line through the points, closed or open. */
function traceSmooth(ctx: Ctx, points: readonly Dot[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** Points along a smooth line, with a width at each of them. */
function sampleLimb(points: readonly Dot[], widths: readonly number[], steps: number): [number, number, number][] {
  const at = <T,>(list: readonly T[], i: number) => list[Math.max(0, Math.min(list.length - 1, i))];
  const result: [number, number, number][] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [at(points, i - 1), at(points, i), at(points, i + 1), at(points, i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      result.push([spline(0), spline(1), mix(at(widths, i), at(widths, i + 1), t)]);
    }
  }
  const last = points.length - 1;
  result.push([points[last][0], points[last][1], at(widths, last)]);
  return result;
}

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.03,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string | CanvasGradient, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string, more: number) => {
      ctx.fillStyle = fill;
      ctx.beginPath();
      spots.forEach(([x, y, w], i) => ctx.lineTo(x + Math.sin(heading[i]) * (w + more), y - Math.cos(heading[i]) * (w + more)));
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1 + more, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * (w + more), y + Math.cos(heading[i]) * (w + more));
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0 + more, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
      ctx.fill();
    };
    if (rim > 0) paint(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    paint(color, 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: (ctx: Ctx) => void) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  /** Ornament inside an outline */
  clip(trace: (ctx: Ctx) => void, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

// ── People, one unit tall, standing on y = 0 ─────────

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top' | 'beret' | 'crown' | 'bath' | 'sailor';

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  hat: Hat;
  hatColor: string;
  /** 0 short, 1 long, 2 bun, 3 pony tail, 4 curls, 5 plaits, 6 bald with a beard, 7 bob */
  style: number;
  /** 0 plain, 1 stripes, 2 dots, 3 a band, 4 diamonds */
  cloth: number;
  legs: 'trousers' | 'shorts' | 'skirt' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
  /** Rims of glasses */
  specs?: string;
  /** Ornament on the body, for example of a knitted jumper: `at` gives a place along the back (0 to 1) and across it */
  weave?: (pen: Pen, at: (along: number, across: number) => Dot) => void;
  /** Soft slippers with a ball of this colour */
  pom?: string;
}

/** Clothes for one person. They stand out from the skin and from what lies behind. */
function wearOf(look: Look, rand: Rand, behind: string, colors: readonly string[] = look.brights): Wear {
  const { ink, pale } = look;
  const own = rolls(rand, 13);
  const skin = pick(look.skins, own[0]);
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = [...colors.slice(Math.floor(own[1] * colors.length)), ...colors, pale, ink].filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const top = distinct(skin, [...pool, pale, ink], 85);
  const low = distinct(top, [...pool.slice(Math.floor(own[2] * 3)), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pale, ink], 85);
  const hair = distinct(skin, [own[3] < 0.12 ? lerpColor(ink, pale, 0.72) : pick(look.hairs, own[4]), ...look.hairs, ink], 60);
  return {
    skin,
    hair,
    top,
    low,
    trim: distinct(top, [pick(colors, own[5]), pale, ink], 85),
    shoe: distinct(behind, [distinct(low, [ink, pick(colors, own[6]), pale], 60), ink, pale], 60),
    hat: 'none',
    hatColor: distinct(hair, [pick(colors, own[7]), ...colors, pale], 85),
    style: Math.floor(own[8] * 8),
    cloth: Math.floor(own[9] * 5),
    legs: own[10] < 0.3 ? 'skirt' : own[10] < 0.5 ? 'shorts' : 'trousers',
    sleeve: own[11] < 0.4 ? 0.45 : 0.95,
    build: 0.9 + own[12] ** 2 * 0.42,
    child: false,
  };
}

// ── The colours of the scene ─────────

interface Kit {
  look: Look;
  /** Strong colours for cloth and paint */
  colors: readonly string[];
  /** The palette's colour closest to a hue, from dark (0) to light (100) */
  tint: (hue: number, lightness: number, most?: number) => string;
  /** Outlines, eyes */
  line: string;
  red: string;
  gold: string;
  green: string;
  brown: string;
  blue: string;
  coal: string;
}

function kitOf(look: Look): Kit {
  const tint = (hue: number, lightness: number, most?: number) => vivid(look, hue, lightness, most);
  return {
    look,
    colors: look.brights,
    tint,
    line: deep(look, look.ink, 0),
    red: tint(6, 48, 62),
    gold: tint(44, 62, 68),
    green: tint(135, 36, 42),
    brown: tint(26, 36, 40),
    blue: tint(212, 42, 48),
    coal: lerpColor(look.ink, look.pale, 0.14),
  };
}

/** One of the colours, whatever the number */
const colorAt = ({ colors }: Kit, i: number) => colors[wrap(i, colors.length)];

/** A pen at the middle of the picture, and half of the picture's size in its units. The caller restores the context. */
function stageOf(ctx: Ctx, { width, height }: PatternOptions, look: Look, unit: number, rim = 0.026) {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── The stage ─────────

interface Stage extends Kit {
  pen: Pen;
  /** Half of the picture's size in drawing units */
  halfX: number;
  halfY: number;
  /** One of the strong colours, turned by the seed */
  at: (i: number) => string;
  /** A colour that stands out from another one */
  on: (behind: string, i?: number) => string;
  /** The clothes of the person with this number */
  wearAt: (n: number, behind?: string) => Wear;
  /** The random numbers of a place */
  own: (count: number, ...place: number[]) => number[];
}

/** Draws three numbers from `rand`. The caller restores the context. */
function stageFor(ctx: Ctx, options: PatternOptions, colors: { bg: string; fgColors: readonly string[] }, unit: number, rim: number): Stage {
  const look = lookOf(colors.bg, colors.fgColors);
  const kit = kitOf(look);
  const [turn] = rolls(forkRand(options.rand), 1);
  const placeAt = forkPlaces(options.rand);
  const wearAt = forkPlaces(options.rand);
  const first = Math.floor(turn * 30);
  return {
    ...kit,
    ...stageOf(ctx, options, look, unit, rim),
    at: (i) => colorAt(kit, i + first),
    on: (behind, i = 0) => distinct(behind, [colorAt(kit, i + first + 1), look.pale, kit.gold, kit.coal], 120),
    wearAt: (n, behind = look.bg) => wearOf(look, wearAt(n, 3), behind, kit.colors),
    own: (count, ...place) => rolls(placeAt(...place), count),
  };
}

/** The whole numbers whose places, `step` apart from `from`, can show between -half and half */
function placesIn(half: number, from: number, step: number, margin: number): number[] {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
}

// ── Hares, about one unit long, running to the right with the feet near y = 0 ─────────

interface Fur {
  fur: string;
  mark: string;
  /** 0 a spiral on the haunch, 1 dots, 2 stripes, 3 a dark back, 4 rings, 5 zigzags */
  kind: number;
}

const HAUNCH: Dot = [-0.27, -0.42];

function coat(pen: Pen, { fur, mark, kind }: Fur, body: readonly Dot[]) {
  if (kind === 0) {
    pen.stroke(mark, 0.036, (c) => {
      for (let i = 0; i <= 22; i++) c.lineTo(...polar(0.015 + i * 0.0062, i * 0.55, ...HAUNCH));
    });
    pen.curve(mark, 0.03, [[-0.1, -0.44], [0.06, -0.5], [0.22, -0.48]]);
    return;
  }
  pen.clip((c) => traceSmooth(c, body), () => {
    if (kind === 1) for (let i = 0; i < 12; i++) pen.disc(mark, -0.42 + (i % 6) * 0.14 + (i > 5 ? 0.07 : 0), i > 5 ? -0.36 : -0.5, 0.032);
    if (kind === 2) for (let i = 0; i < 8; i++) pen.line(mark, 0.04, [-0.44 + i * 0.11, -0.66], [-0.4 + i * 0.11, -0.2]);
    if (kind === 3) pen.curve(mark, 0.13, [[-0.48, -0.5], [-0.24, -0.62], [0.1, -0.6], [0.4, -0.66]]);
    if (kind === 4) for (const x of [-0.27, 0.08]) for (const r of [0.05, 0.12]) pen.arc(mark, 0.032, x, -0.43, r, 0, TAU);
    if (kind === 5) pen.line(mark, 0.04, ...Array.from({ length: 11 }, (_, i): Dot => [-0.46 + i * 0.09, i % 2 ? -0.38 : -0.5]));
  });
  pen.arc(deep(pen.look, fur, 0.3), 0.026, HAUNCH[0] + 0.02, -0.4, 0.15, -1.2, 1.1);
}

function hareHead(pen: Pen, { fur, mark }: Fur, x: number, y: number, back: number, old = false) {
  const { look } = pen;
  for (const [dx, far] of [[0.03, true], [-0.03, false]] as const) {
    pen.limb(far ? deep(look, fur, 0.22) : fur, [[x + dx, y - 0.06], [x + dx - 0.12 * back, y - 0.26], [x + dx - 0.3 * back, y - 0.42]], [0.035, 0.062, 0.014]);
    if (!far) pen.limb(mark, [[x + dx - 0.07 * back, y - 0.18], [x + dx - 0.22 * back, y - 0.35]], [0.022, 0.012], 0);
  }
  pen.blob(fur, [[x - 0.12, y + 0.02], [x - 0.07, y - 0.11], [x + 0.07, y - 0.1], [x + 0.2, y + 0.0], [x + 0.19, y + 0.07], [x + 0.04, y + 0.1]]);
  pen.disc(distinct(fur, [look.ink, look.pale], 70), x + 0.05, y - 0.02, 0.026);
  pen.disc(look.ink, x + 0.2, y + 0.015, 0.02);
  if (old) {
    pen.arc(look.ink, 0.02, x + 0.05, y - 0.02, 0.055, 0, TAU);
    for (const s of [0, 1]) pen.line(look.pale, 0.018, [x + 0.17, y + 0.05], [x + 0.3, y + 0.03 + s * 0.06]);
  }
}

/** `stride` 0 is stretched in the air, 1 has all feet together */
function leap(pen: Pen, fur: Fur, stride: number, old = false) {
  const { look } = pen;
  const dark = deep(look, fur.fur, 0.24);
  const legs: readonly (readonly [Dot[], Dot[]])[] = stride === 0
    ? [[[[-0.28, -0.34], [-0.52, -0.3], [-0.84, -0.12]], [[0.24, -0.38], [0.5, -0.3], [0.8, -0.2]]], [[[-0.3, -0.34], [-0.5, -0.16], [-0.8, -0.0]], [[0.22, -0.36], [0.46, -0.18], [0.74, -0.04]]]]
    : [[[[-0.26, -0.34], [-0.02, -0.24], [0.14, -0.04]], [[0.24, -0.38], [0.14, -0.2], [-0.12, -0.06]]], [[[-0.28, -0.34], [-0.1, -0.16], [0.1, 0.02]], [[0.24, -0.36], [0.24, -0.16], [0.02, 0.0]]]];
  for (const [k, [hind, front]] of legs.entries()) if (!k) {
    pen.limb(dark, hind, [0.11, 0.05, 0.034]);
    pen.limb(dark, front, [0.07, 0.036, 0.028]);
  }
  pen.disc(look.pale, -0.5, -0.48, 0.07);
  const body: Dot[] = [[-0.47, -0.42], [-0.32, -0.61], [0.02, stride ? -0.6 : -0.52], [0.3, -0.58], [0.38, -0.4], [0.14, -0.31], [-0.14, -0.28], [-0.36, -0.26]];
  pen.limb(fur.fur, legs[1][0], [0.14, 0.055, 0.036]);
  pen.blob(fur.fur, body);
  pen.ball(fur.fur, -0.29, -0.39, 0.13, 0.13, 0, 0);
  coat(pen, fur, body);
  pen.limb(fur.fur, legs[1][1], [0.08, 0.038, 0.03]);
  pen.limb(fur.fur, [[0.26, -0.48], [0.44, -0.62]], [0.11, 0.085]);
  hareHead(pen, fur, 0.5, -0.67, 1, old);
}

/** It stands on its hind legs and boxes */
function boxer(pen: Pen, fur: Fur, low: boolean) {
  pen.limb(deep(pen.look, fur.fur, 0.24), [[-0.06, -0.24], [0.08, -0.12], [-0.02, -0.02], [0.14, 0]], [0.09, 0.05, 0.036, 0.03]);
  pen.disc(pen.look.pale, -0.2, -0.24, 0.07);
  const body: Dot[] = [[-0.19, -0.2], [-0.16, -0.46], [-0.02, -0.74], [0.12, -0.7], [0.13, -0.42], [0.08, -0.14]];
  pen.blob(fur.fur, body);
  pen.clip((c) => traceSmooth(c, body), () => { for (const y of [-0.24, -0.4, -0.56]) pen.line(fur.mark, 0.035, [-0.2, y], [0.0, y + 0.03]); });
  pen.limb(fur.fur, [[-0.08, -0.22], [0.02, -0.08], [-0.1, -0.02], [0.08, 0.01]], [0.11, 0.055, 0.04, 0.032]);
  for (const s of [0, 1]) pen.limb(fur.fur, [[0.05, -0.62], [0.2, (low ? -0.5 : -0.62) - s * 0.08], [0.36, (low ? -0.6 : -0.78) - s * 0.13]], [0.05, 0.034, 0.036]);
  hareHead(pen, fur, 0.08, -0.84, 0.75);
}

// ── Hills ─────────

const thistle = (pen: Pen, stage: Stage, x: number, y: number, size: number) => pen.at(x, y, size, (p) => {
  p.limb(stage.green, [[0, 0], [0.04, -0.4], [0, -0.7]], [0.035, 0.03, 0.025]);
  for (const [side, up] of [[-1, 0.14], [1, 0.28], [-1, 0.42]]) p.poly(stage.green, [[0.02, -up], [side * 0.16, -up - 0.16], [side * 0.14, -up - 0.06], [side * 0.28, -up - 0.08], [side * 0.12, -up + 0.04]]);
  p.ball(stage.green, 0, -0.76, 0.12, 0.13);
  p.poly(stage.tint(318, 50), [[-0.1, -0.84], [-0.18, -1.08], [-0.07, -0.98], [0, -1.14], [0.07, -0.98], [0.18, -1.08], [0.1, -0.84]]);
});

function stone(pen: Pen, stage: Stage, x: number, y: number, size: number) {
  const color = lerpColor(stage.look.ink, stage.look.pale, 0.56);
  pen.blob(color, [[x - 0.5 * size, y], [x - 0.44 * size, y - 0.44 * size], [x - 0.08 * size, y - 0.66 * size], [x + 0.36 * size, y - 0.5 * size], [x + 0.5 * size, y], [x, y + 0.06 * size]]);
  pen.curve(light(stage.look, color, 0.45), 0.05 * size, [[x - 0.32 * size, y - 0.34 * size], [x - 0.06 * size, y - 0.52 * size], [x + 0.2 * size, y - 0.44 * size]]);
}

// scheme-mode: semantic — turf from bg and green tones, chalk from the palest colour, foregrounds for hares and the sun
export const spiralHillHares: PatternGenerator = {
  name: 'spiral-hill-hares',
  displayName: 'Spiral Hill Hares',
  description:
    'The hares have ploughed the hills into spirals, and now they run them: in the middle is a stone that nobody can lift, two hares box on the way, one runs inward and meets all who run outward, and an old one knows a short cut.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const spiralSize = getParam(options, paramDefs, 'spiralSize');
    const race = getParam(options, paramDefs, 'race');
    const hares = getParam(options, paramDefs, 'hares');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.15, 27) * spiralSize;
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const stage = stageFor(ctx, options, colors, unit, 0.026);
    const { pen, halfX, halfY, look, tint, own: rollAt } = stage;
    const { ink, pale, single, night } = look;

    const R = 2.16;
    const PLACE = R * 2;
    const ROW = 3.7;
    const [offX, offY] = [(slideX - 0.5) * PLACE, (slideY - 0.5) * ROW];
    const base = pick([128, 110, 142], hue);
    const turfs = [0, 1, 2].map((k) => (single ? lerpColor(ink, pale, 0.26 + k * 0.1) : tint(base + k * 9, (night ? 27 : 38) + k * 6, 42)));
    const chalk = single ? lerpColor(ink, pale, 0.93) : lerpColor(pale, tint(52, 86, 40), 0.3);
    const furs = [[24, 44, 48], [34, 62, 52], [14, 34, 40], [220, 50, 12], [30, 84, 24], [350, 52, 40]].map(([h, l, most], k) => {
      const fur = distinct(chalk, [single ? lerpColor(ink, pale, 0.1 + (k % 3) * 0.24) : tint(h, l, most), ink], k === 4 ? 0 : 55);
      return { fur, mark: distinct(fur, [stage.at(k), pale, ink], 95) };
    });
    pen.flat(lerpColor(turfs[0], ink, 0.35), -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const hillAt = (i: number, row: number) => {
      const [x, y] = [offX + wrap(row, 2) * R + i * PLACE, offY + row * ROW];
      const arms = wrap(i + row * 2 + Math.floor(first * 3), 3) === 1 ? 3 : 2;
      // All hills of a row turn the same way, so that their roads run on into each other
      const way = wrap(row, 2) ? 1 : -1;
      const turns = arms === 3 ? 0.86 : 1.22;
      return {
        x, y, arms, way, turns,
        turf: turfs[wrap(i + row, 3)],
        /** Where the plough has been: t = 0 on the edge of the hill, 1 at the stone */
        spot: (arm: number, t: number, off = 0): Dot => polar(mix(R - 0.02, 0.62, t ** 0.9) + off, (arm / arms) * TAU + way * t * turns * TAU, x, y),
      };
    };
    // Plants and stones stand in the gaps between the hills
    const gaps = (row: number) => {
      for (const i of placesIn(halfX, offX + wrap(row, 2) * R + R, PLACE, 1)) {
        const own = rollAt(6, i, row, 7);
        const [gx, gy] = [offX + wrap(row, 2) * R + R + i * PLACE, offY + row * ROW + 1.5];
        if (own[0] < 0.4) stone(pen, stage, gx + 0.1, gy + 0.2, 0.62 + own[1] * 0.2);
        for (const [k, dx] of [-0.36, 0.0, 0.4].entries()) if (own[2 + k] < 0.7) thistle(pen, stage, gx + dx, gy + 0.24 + (k % 2) * 0.12, 0.62 + own[5] * 0.16 + (k % 2) * 0.16);
      }
    };
    const rowList = placesIn(halfY, offY, ROW, R + 1.2);
    const suns: Dot[] = [];
    for (const row of rowList) {
      const y = offY + row * ROW;
      const shift = offX + wrap(row, 2) * R;
      // The sun comes up where two hills meet
      for (const i of placesIn(halfX, shift + R, PLACE, 1.6)) {
        if (wrap(i + row * 2, 4) !== 0) continue;
        const [sx, sy] = [shift + R + i * PLACE, y - 1.72];
        suns.push([sx, sy]);
        for (let k = 0; k < 16; k++) pen.poly(stage.gold, [polar(1.02, k * 0.3927 - 0.1, sx, sy), polar(1.36, k * 0.3927, sx, sy), polar(1.02, k * 0.3927 + 0.1, sx, sy)]);
        pen.disc(stage.gold, sx, sy, 0.94);
        pen.arc(stage.red, 0.09, sx, sy, 0.72, 0, TAU);
        for (const s of [-1, 1]) pen.arc(ink, 0.055, sx + s * 0.27, sy - 0.2, 0.12, Math.PI + 0.2, TAU - 0.2);
        pen.arc(ink, 0.055, sx, sy - 0.06, 0.24, 0.4, Math.PI - 0.4);
      }
      const columns = placesIn(halfX, shift, PLACE, R + 1);
      for (const i of columns) {
        const { x, turf } = hillAt(i, row);
        pen.disc(lerpColor(turf, ink, 0.12), x, y, R);
        pen.ball(turf, x, y, R * 0.95, R * 0.95, 0, 0);
      }
      for (const i of columns) {
        const { x, turf, arms, way, turns, spot } = hillAt(i, row);
        const width = arms === 3 ? 0.19 : 0.2;
        for (let a = 0; a < arms; a++) {
          const points = Array.from({ length: 30 }, (_, k) => spot(a, k / 29));
          pen.limb(chalk, points, points.map((_, k) => width * (k > 26 ? 1 - (k - 26) * 0.1 : 1)));
          for (const s of [-1, 1]) pen.curve(lerpColor(chalk, turf, 0.42), 0.03, Array.from({ length: 24 }, (_, k) => spot(a, 0.03 + k * 0.04, s * 0.085)));
        }
        if (arms === 3) {
          // The three roads meet on a ring that goes to the next hills
          pen.stroke(lerpColor(ink, turf, 0.3), 0.34, (c) => c.arc(x, y, R - 0.17, 0, TAU));
          pen.stroke(chalk, 0.29, (c) => c.arc(x, y, R - 0.17, 0, TAU));
        }
        // Tufts on the turf between the roads
        for (let k = 0; k < 16; k++) {
          const t = 0.08 + (k % 8) * 0.105;
          const [gx, gy] = polar(mix(R - 0.02, 0.62, t ** 0.9), ((Math.floor(k / 8) + 0.5) / arms) * TAU + way * t * turns * TAU, x, y);
          for (const dx of [-0.06, 0, 0.06]) pen.line(lerpColor(turf, night ? pale : ink, 0.32), 0.026, [gx, gy + 0.05], [gx + dx, gy - 0.08]);
        }
        // Nobody can lift the stone
        pen.disc(lerpColor(turf, ink, 0.12), x, y, 0.6);
      }
      gaps(row);
    }
    // The runners come last. Nobody runs where another hill or the sun hides the road.
    const taken: [number, number, number][] = [];
    for (const row of rowList) for (const i of placesIn(halfX, offX + wrap(row, 2) * R, PLACE, R + 1)) taken.push([offX + wrap(row, 2) * R + i * PLACE, offY + row * ROW, 0.42]);
    const free = (x: number, y: number, row: number, size: number) => {
      const below = placesIn(halfX, offX + wrap(row + 1, 2) * R, PLACE, R * 2 + 1).some((i) => Math.hypot(offX + wrap(row + 1, 2) * R + i * PLACE - x, offY + (row + 1) * ROW - y) < R + 0.1);
      if (below || suns.some(([sx, sy]) => Math.hypot(sx - x, sy - y) < 1.5) || taken.some(([tx, ty, tr]) => Math.hypot(tx - x, ty - y) < tr + size)) return false;
      taken.push([x, y, size]);
      return true;
    };
    for (const row of rowList) {
      const y = offY + row * ROW;
      for (const i of placesIn(halfX, offX + wrap(row, 2) * R, PLACE, R + 1)) {
        const own = rollAt(20, i, row);
        const n = i * 3 + row * 5;
        const { x, turf, arms, way, spot } = hillAt(i, row);
        const fur = (k: number): Fur => ({ ...furs[wrap(k, furs.length)], kind: wrap(k * 5 + n, 6) });
        const centre = wrap(n, 3);
        if (centre === 0) {
          stone(pen, stage, x + 0.14, y + 0.34, 0.86);
          pen.at(x - 0.4, y + 0.38, 0.92, (p) => boxer(p, fur(n + 1), true), 0.1);
        } else if (centre === 1) {
          pen.at(x, y + 0.42, 0.78, (p) => leap(p, fur(n + 2), 1));
          stone(pen, stage, x, y - 0.0, 0.94);
          for (const s of [-1, 1]) pen.line(stage.red, 0.04, [x + s * 0.5, y - 0.4], [x + s * 0.62, y - 0.54]);
        } else {
          stone(pen, stage, x, y + 0.4, 1.06);
          pen.stroke(stage.red, 0.045, (c) => { for (let k = 0; k <= 26; k++) c.lineTo(...polar(0.012 + k * 0.0075, k * 0.5, x, y + 0.12)); });
        }

        /** Stands on the road, always with the head up as far as it goes */
        const run = (arm: number, t: number, inward: boolean, size: number, draw: (p: Pen) => void) => {
          const [here, next] = [spot(arm, t), spot(arm, t + (inward ? 0.02 : -0.02))];
          const turn = Math.atan2(next[1] - here[1], next[0] - here[0]);
          const left = Math.cos(turn) < 0;
          const lift = 0.13;
          const [ux, uy] = left ? [Math.sin(turn), -Math.cos(turn)] : [-Math.sin(turn), Math.cos(turn)];
          pen.at(here[0] + (left ? -ux : ux) * lift, here[1] + (left ? -uy : uy) * lift, size, draw, left ? turn + Math.PI : turn, left);
        };
        if (wrap(n, 4) === 1 && own[19] < hares && free(x + Math.cos(-Math.PI / 2 + way * 0.5) * 1.1, y - 1.05, row, 0.46)) {
          // The old one goes straight across
          const angle = -Math.PI / 2 + way * 0.5;
          for (let k = 0; k < 7; k++) pen.disc(stage.red, ...polar(R - 0.1 - k * 0.2, angle, x, y), 0.045);
          pen.at(x + Math.cos(angle) * 1.1, y - 0.72, 0.8, (p) => {
            leap(p, { fur: distinct(chalk, [lerpColor(ink, pale, 0.5), ink], 55), mark: pale, kind: 3 }, 1, true);
            p.limb(stage.brown, [[0.36, -0.36], [0.42, 0.04]], [0.026, 0.026]);
          }, 0, way > 0);
        }
        const slots = arms === 3 ? [0.16, 0.6] : [0.12, 0.38, 0.68];
        for (let a = 0; a < arms; a++) for (const [k, t] of slots.entries()) {
          const id = a * slots.length + k;
          if (own[id] > hares) continue;
          const inward = a === 0;
          const size = (k === slots.length - 1 ? 0.74 : 0.9) * (0.94 + own[id + 7] * 0.12);
          if (a === 1 && k === 1 && arms === 2 && wrap(n, 2) === 0) {
            // Two box and hold up the others
            const [bx, by] = spot(a, t);
            if (!free(bx, by, row, 0.5)) continue;
            pen.at(bx - 0.36, by + 0.2, 0.9, (p) => boxer(p, fur(n + id), false));
            pen.at(bx + 0.36, by + 0.2, 0.9, (p) => boxer(p, fur(n + id + 2), true), 0, true);
            for (const s of [-1, 0, 1]) pen.line(stage.gold, 0.04, [bx + s * 0.09, by - 0.72], [bx + s * 0.18, by - 0.9]);
            continue;
          }
          const when = t + (own[id + 13] - 0.5) * 0.05;
          if (!free(...spot(a, when), row, 0.46)) continue;
          run(a, when, inward, size * Math.min(1.12, 0.62 + race * 0.35), (p) => {
            // Faster hares leave more dust
            const dust = Math.round(race * 2.4);
            for (let j = 0; j < 4; j++) if (j < dust) p.ball(lerpColor(chalk, turf, 0.28), -0.86 - j * 0.15, -0.04 - (j % 2) * 0.1, 0.1 - j * 0.017);
            leap(p, fur(n + id * 5 + a), race > 0.75 && wrap(id + n, 3) !== 1 ? 0 : 1);
          });
        }
      }
    }
    ctx.restore();
  },
};
