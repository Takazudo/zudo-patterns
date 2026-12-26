import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bedRows', label: 'Rows of Beds', min: 2, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'plantSize', label: 'Plant Size', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'gardeners', label: 'Gardeners', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
];
const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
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
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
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

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette's colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

type Tone = (hue: number, level: number, plain?: number) => string;
/** Tints by hue and brightness. A palette with few hues takes `plain` as the brightness, so that parts still differ. */
function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

interface Garden {
  sky: string;
  soils: readonly string[];
  /** Edges in the light of the moon */
  shine: string;
  leaves: readonly string[];
  fur: string;
  black: string;
  coat: string;
  white: string;
  moon: string;
  gold: string;
  orange: string;
  red: string;
  wood: string;
  metal: string;
  cloths: readonly string[];
}

const WIDE = 2.16;
const STEP = 1.24;
const SKY = 1.5;

interface Look2 {
  hands: readonly [Dot, Dot];
  held?: (pen: Pen) => void;
  nod?: number;
  mood?: 'open' | 'shut' | 'side';
  hat?: 'none' | 'lamp' | 'straw' | 'cap';
  cloth: string;
  bend?: number;
}

/** A stout badger in dungarees, about 1.05 tall */
function badger(pen: Pen, garden: Garden, { hands, held, nod = 0, mood = 'open', hat = 'none', cloth, bend = 0 }: Look2) {
  const { fur, black, coat, white, gold, shine } = garden;
  const { look } = pen;
  for (const s of [-1, 1]) {
    pen.limb(cloth, [[s * 0.11, -0.2], [s * 0.13, -0.05]], [0.1, 0.085]);
    pen.ball(black, s * 0.15, -0.03, 0.11, 0.055);
  }
  const shoulder = (s: number): Dot => [s * 0.19 + bend * 0.5, -0.5];
  pen.limb(coat, [shoulder(-1), between(shoulder(-1), hands[0], 0.5).map((v, i) => v + (i ? 0.05 : -0.03)) as [number, number], hands[0]], [0.085, 0.075, 0.055]);
  pen.blob(coat, [[bend * 0.6, -0.66], [0.24 + bend * 0.5, -0.5], [0.29, -0.26], [0.2, -0.11], [-0.2, -0.11], [-0.29, -0.26], [-0.24 + bend * 0.5, -0.5]]);
  // Dungarees with a bib
  pen.blob(cloth, [[-0.27, -0.33], [-0.13 + bend * 0.3, -0.36], [-0.12 + bend * 0.4, -0.5], [0.12 + bend * 0.4, -0.5], [0.13 + bend * 0.3, -0.36], [0.27, -0.33], [0.2, -0.1], [-0.2, -0.1]]);
  for (const s of [-1, 1]) pen.disc(gold, s * 0.09 + bend * 0.4, -0.45, 0.024);
  pen.box(light(look, cloth, 0.2), -0.075 + bend * 0.2, -0.33, 0.15, 0.12, 0.03, 0.018);
  pen.at(bend * 1.1, -0.76, 0.27, (h) => {
    for (const s of [-1, 1]) {
      h.ball(black, s * 0.74, -0.66, 0.3);
      h.disc(fur, s * 0.76, -0.68, 0.15);
    }
    h.blob(fur, [[0, -0.96], [0.7, -0.72], [1, -0.08], [0.6, 0.5], [0.3, 0.92], [0, 1.02], [-0.3, 0.92], [-0.6, 0.5], [-1, -0.08], [-0.7, -0.72]]);
    // Two stripes from the ears down to the nose
    for (const s of [-1, 1]) h.blob(black, [[s * 0.4, -0.95], [s * 0.74, -0.76], [s * 0.76, -0.1], [s * 0.42, 0.42], [s * 0.18, 0.7], [s * 0.2, 0.2], [s * 0.26, -0.3]], 0);
    for (const s of [-1, 1]) {
      if (mood === 'shut') h.arc(white, 0.1, s * 0.46, -0.1, 0.16, 0.1, Math.PI - 0.1);
      else {
        h.disc(white, s * 0.43, -0.12, 0.14, 0.17);
        h.disc(black, s * 0.43 + (mood === 'side' ? 0.05 : -s * 0.03), -0.1, 0.075, 0.1);
      }
    }
    h.disc(black, 0, 0.62, 0.2, 0.15);
    h.curve(black, 0.07, [[-0.16, 0.82], [0, 0.89], [0.16, 0.82]]);
    if (hat === 'lamp') {
      h.stroke(garden.red, 0.2, (c) => {
        c.moveTo(-0.84, -0.5);
        c.quadraticCurveTo(0, -0.92, 0.84, -0.5);
      });
      h.ball(gold, 0, -0.78, 0.27);
      h.disc(white, 0, -0.78, 0.15);
    } else if (hat === 'straw') {
      h.blob(gold, [[-0.62, -0.7], [-0.5, -1.3], [0.5, -1.3], [0.62, -0.7]]);
      h.ball(gold, 0, -0.7, 1.3, 0.22);
      h.line(garden.red, 0.18, [-0.56, -0.92], [0.56, -0.92]);
    } else if (hat === 'cap') {
      h.blob(cloth, [[-0.8, -0.6], [-0.6, -1.12], [0, -1.26], [0.6, -1.12], [0.8, -0.6], [0, -0.74]]);
      h.blob(deep(look, cloth, 0.24), [[-0.5, -0.66], [0, -0.82], [0.9, -0.68], [1.16, -0.46], [0.4, -0.5]]);
    }
  }, nod + bend * 0.6);
  held?.(pen);
  pen.limb(coat, [shoulder(1), between(shoulder(1), hands[1], 0.5).map((v, i) => v + (i ? 0.05 : 0.03)) as [number, number], hands[1]], [0.085, 0.075, 0.055]);
  for (const hand of hands) pen.ball(black, hand[0], hand[1], 0.055);
  pen.arc(withAlpha(shine, 0.9), 0.022, 0, -0.33, 0.25, -0.5, 0.5);
}

function cabbage(pen: Pen, garden: Garden, green: string) {
  const { look } = pen;
  for (const [x, y, turn] of [[-0.24, -0.16, -0.9], [0.24, -0.16, 0.9], [-0.14, -0.3, -0.4], [0.14, -0.3, 0.4]]) pen.ball(deep(look, green, 0.2), x, y, 0.17, 0.24, turn);
  pen.ball(green, 0, -0.22, 0.25, 0.24);
  pen.curve(garden.shine, 0.022, [[-0.02, -0.02], [-0.02, -0.2], [0.02, -0.44]]);
  for (const s of [-1, 1]) for (const y of [-0.12, -0.24]) pen.curve(garden.shine, 0.018, [[0, y], [s * 0.1, y - 0.06], [s * 0.17, y - 0.14]]);
}

function pumpkin(pen: Pen, garden: Garden, x: number, y: number, r: number) {
  const { orange, leaves, shine } = garden;
  pen.limb(leaves[0], [[x, y - r * 1.5], [x + r * 0.12, y - r * 1.95]], [r * 0.13, r * 0.1]);
  for (const dx of [-0.62, 0.62, -0.3, 0.3, 0]) pen.ball(Math.abs(dx) > 0.5 ? deep(pen.look, orange, 0.16) : orange, x + dx * r, y - r * 0.8, r * 0.5, r * 0.8);
  pen.arc(shine, 0.024, x - r * 0.1, y - r * 0.8, r * 0.62, Math.PI * 1.08, Math.PI * 1.42);
}

const PLANTS = 7;
/** Rooted at (0, 0) */
function plant(pen: Pen, garden: Garden, what: number, own: readonly number[]) {
  const { leaves, shine, wood, red, gold, orange } = garden;
  const { look } = pen;
  const green = pick(leaves, own[0]);
  const leaf = (x: number, y: number, long: number, wide: number, turn: number, color: string) => pen.at(x, y, 1, (p) => {
    p.blob(color, [[0, 0], [wide, -long * 0.45], [0, -long], [-wide, -long * 0.45]]);
    p.line(shine, 0.02, [0, -long * 0.1], [0, -long * 0.8]);
  }, turn);
  if (what === 0) cabbage(pen, garden, green);
  else if (what === 1) {
    for (const s of [-1, 1]) leaf(s * 0.18, -0.02, 0.36, 0.13, s * 1.1, green);
    pumpkin(pen, garden, 0, 0.02, 0.3);
  } else if (what === 2) {
    // Beans on poles
    for (const [a, b] of [[-0.3, 0.08], [0.3, -0.08], [0, 0]]) pen.line(wood, 0.04, [a, 0.02], [b, -1.06]);
    pen.curve(green, 0.035, [[-0.26, -0.04], [0.2, -0.26], [-0.18, -0.48], [0.13, -0.7], [-0.08, -0.9], [0.06, -1.02]]);
    for (const [x, y, s] of [[-0.24, -0.2, -1], [0.26, -0.3, 1], [-0.2, -0.54, -1], [0.18, -0.66, 1], [-0.1, -0.88, -1]]) {
      pen.at(x, y, 1, (p) => p.poly(green, [[0, 0.1], [-0.13, 0], [-0.06, -0.12], [0, -0.07], [0.06, -0.12], [0.13, 0]]), s * 0.3);
      pen.limb(light(look, green, 0.3), [[x - s * 0.13, y + 0.04], [x - s * 0.11, y + 0.24]], [0.03, 0.022], 0.012);
    }
  } else if (what === 3) {
    // Chard with red ribs
    for (const [turn, long] of [[-0.8, 0.44], [0.8, 0.44], [-0.4, 0.56], [0.4, 0.56], [0, 0.62]]) pen.at(0, 0, 1, (p) => {
      p.blob(green, [[0, -0.06], [0.14, -long * 0.55], [0.09, -long * 0.92], [0, -long], [-0.09, -long * 0.92], [-0.14, -long * 0.55]]);
      p.line(red, 0.034, [0, -0.08], [0, -long * 0.8]);
    }, turn);
  } else if (what === 4) {
    // Carrots that look out
    for (const x of [-0.2, 0.18]) {
      for (const turn of [-0.45, 0, 0.45]) leaf(x, -0.12, 0.4, 0.06, turn, green);
      pen.blob(orange, [[x - 0.1, 0.06], [x - 0.11, -0.1], [x, -0.17], [x + 0.11, -0.1], [x + 0.1, 0.06]]);
      for (const s of [-1, 1]) pen.disc(garden.black, x + s * 0.04, -0.06, 0.016);
    }
  } else if (what === 5) {
    // A sunflower asleep
    pen.curve(green, 0.05, [[0, 0.02], [-0.04, -0.46], [0.02, -0.84], [0.14, -0.88]]);
    leaf(-0.03, -0.28, 0.32, 0.11, -1.1, green);
    leaf(-0.02, -0.4, 0.32, 0.11, 1.1, green);
    pen.at(0.16, -0.76, 0.27, (p) => {
      for (let i = 0; i < 12; i++) p.at(0, 0, 1, (q) => q.blob(gold, [[0.5, -0.2], [1.06, 0], [0.5, 0.2]], 0.05), (i / 12) * TAU);
      p.ball(wood, 0, 0, 0.62, 0.62, 0, 0.06);
      for (const s of [-1, 1]) p.arc(garden.black, 0.09, s * 0.24, -0.06, 0.14, 0.1, Math.PI - 0.1);
      p.arc(garden.black, 0.08, 0, 0.18, 0.14, 0.4, Math.PI - 0.4);
    }, 0.35);
  } else {
    for (const [x, long] of [[-0.24, 0.44], [0, 0.54], [0.24, 0.44]]) {
      // Leeks
      for (const turn of [-0.6, 0.6, -0.2, 0.25]) leaf(x, -0.18, long * 0.8, 0.055, turn, green);
      pen.box(light(look, garden.white, 0), x - 0.05, -0.24, 0.1, 0.27, 0.03);
    }
  }
}

function lantern(pen: Pen, garden: Garden, x: number, y: number) {
  const { gold, black, white } = garden;
  pen.disc(withAlpha(gold, 0.16), x, y + 0.14, 0.5);
  pen.disc(withAlpha(gold, 0.2), x, y + 0.14, 0.32);
  pen.arc(black, 0.026, x, y + 0.02, 0.06, Math.PI, TAU);
  pen.box(gold, x - 0.08, y + 0.04, 0.16, 0.2, 0.02);
  pen.disc(white, x, y + 0.15, 0.04, 0.06);
  for (const dy of [0.02, 0.23]) pen.box(black, x - 0.1, y + dy, 0.2, 0.045, 0.01, 0);
}

function snail(pen: Pen, garden: Garden, shell: string) {
  const { white, black } = garden;
  pen.limb(white, [[-0.22, -0.03], [0.1, -0.04], [0.2, -0.17]], [0.02, 0.045, 0.05]);
  for (const dx of [0, 0.06]) pen.line(white, 0.02, [0.19 + dx * 0.6, -0.2], [0.18 + dx * 1.6, -0.3]);
  pen.disc(black, 0.22, -0.18, 0.016);
  pen.ball(shell, -0.04, -0.17, 0.135);
  pen.stroke(garden.black, 0.022, (c) => {
    for (let i = 0; i <= 16; i++) c.lineTo(...polar(0.01 + i * 0.0056, i * 0.6, -0.04, -0.17));
  });
}

function moth(pen: Pen, garden: Garden, color: string) {
  for (const s of [-1, 1]) {
    pen.blob(color, [[0, -0.02], [s * 0.1, -0.16], [s * 0.24, -0.12], [s * 0.16, 0.02]]);
    pen.blob(light(pen.look, color, 0.3), [[0, 0], [s * 0.14, 0.02], [s * 0.12, 0.13], [s * 0.03, 0.08]]);
    pen.disc(garden.black, s * 0.14, -0.08, 0.026);
    pen.line(garden.white, 0.016, [0, -0.08], [s * 0.07, -0.18]);
  }
  pen.limb(garden.white, [[0, -0.07], [0, 0.09]], [0.035, 0.022], 0.012);
}

const SIGHTS = ['tuck', 'gnome', 'lamp', 'rabbit', 'barrow', 'dig', 'measure', 'snail', 'carrot', 'rest'] as const;

/** One badger at work, around (0, 0) */
function work(pen: Pen, garden: Garden, what: (typeof SIGHTS)[number], cloth: string, other: string, plantSize: number) {
  const { gold, wood, metal, orange, white, black, red, leaves, soils, moon } = garden;
  const { look } = pen;
  const spade = (x: number, y0: number, y1: number, turn = 0) => pen.at(x, y1, 1, (p) => {
    p.line(wood, 0.05, [0, y0 - y1], [0, -0.16]);
    p.line(wood, 0.05, [-0.07, y0 - y1], [0.07, y0 - y1]);
    p.blob(metal, [[-0.11, -0.2], [0.11, -0.2], [0.1, 0], [0, 0.09], [-0.1, 0]]);
  }, turn);
  if (what === 'tuck') {
    // The cabbage is put to bed
    pen.box(wood, 0.06, -0.52, 0.09, 0.54, 0.03);
    pen.box(wood, 0.84, -0.34, 0.09, 0.36, 0.03);
    pen.box(white, 0.12, -0.24, 0.74, 0.14, 0.05);
    pen.ball(white, 0.27, -0.33, 0.17, 0.1, -0.2);
    pen.at(0.34, -0.23, 0.62 * mix(1, plantSize, 0.5), (p) => {
      cabbage(p, garden, leaves[1]);
      for (const s of [-1, 1]) p.arc(black, 0.036, s * 0.1, -0.26, 0.055, 0.1, Math.PI - 0.1);
      p.arc(black, 0.03, 0, -0.16, 0.05, 0.3, Math.PI - 0.3);
    }, -0.3);
    pen.blob(other, [[0.42, -0.32], [0.68, -0.37], [0.92, -0.26], [0.93, -0.02], [0.42, -0.02], [0.38, -0.16]]);
    for (const [x, y] of [[0.52, -0.2], [0.7, -0.26], [0.66, -0.1], [0.84, -0.16]]) pen.disc(moon, x, y, 0.03);
    pen.at(-0.26, 0, 1, (p) => badger(p, garden, { cloth, hands: [[-0.36, -0.4], [0.5, -0.36]], mood: 'shut', bend: 0.09, hat: 'cap' }));
    lantern(pen, garden, -0.64, -0.42);
  } else if (what === 'gnome') {
    // The gnome gets water too, and grows no more
    pen.at(0.74, 0, 1, (p) => {
      p.blob(other, [[-0.17, 0], [-0.17, -0.24], [0, -0.34], [0.17, -0.24], [0.17, 0]]);
      p.ball(light(look, red, 0.6), 0, -0.36, 0.13);
      p.blob(white, [[-0.13, -0.36], [0.13, -0.36], [0.1, -0.18], [0, -0.08], [-0.1, -0.18]]);
      p.ball(light(look, red, 0.4), 0, -0.36, 0.045);
      p.poly(red, [[-0.17, -0.42], [0.17, -0.42], [0.03, -0.82]]);
      for (const s of [-1, 1]) p.arc(black, 0.022, s * 0.065, -0.4, 0.028, Math.PI, TAU);
      p.ball(black, -0.09, 0, 0.09, 0.05);
      p.ball(black, 0.09, 0, 0.09, 0.05);
    });
    for (const [x, y] of [[0.62, -0.72], [0.68, -0.86], [0.76, -0.92], [0.84, -0.8], [0.88, -0.66]]) pen.limb(light(look, metal, 0.5), [[x, y], [x, y + 0.08]], [0.012, 0.026], 0);
    badger(pen, garden, { cloth, hands: [[-0.34, -0.36], [0.4, -0.72]], mood: 'side', nod: 0.06, hat: 'straw', held: (p) => p.at(0.48, -0.78, 1, (q) => {
      q.box(metal, -0.24, -0.1, 0.26, 0.24, 0.03);
      q.limb(metal, [[0, 0.04], [0.16, -0.06]], [0.03, 0.03]);
      q.limb(metal, [[0.16, -0.12], [0.18, 0]], [0.03, 0.03]);
      q.arc(metal, 0.035, -0.12, -0.1, 0.09, Math.PI, TAU);
    }, 0.3) });
  } else if (what === 'lamp') {
    // A light on the hat, and a spade
    pen.poly(withAlpha(gold, 0.18), [[-0.02, -0.98], [1.1, -0.5], [1.1, 0.02], [0.34, 0.02]], 0);
    pen.at(-0.12, 0, 1, (p) => badger(p, garden, { cloth, hands: [[-0.33, -0.3], [0.38, -0.5]], hat: 'lamp', mood: 'side', nod: 0.08, held: () => spade(0.27, -0.82, -0.04) }));
    pen.at(0.76, -0.02, 1, (p) => snail(p, garden, other), 0, true);
  } else if (what === 'rabbit') {
    // It has applied, and the carrot behind its back is the reason
    pen.at(0.56, 0, 1, (p) => {
      p.limb(orange, [[0.18, -0.38], [0.42, -0.22]], [0.07, 0.03]);
      for (const dy of [-0.08, 0, 0.08]) p.line(leaves[1], 0.03, [0.17, -0.4], [0.06 + Math.abs(dy) * 0.4, -0.56 + dy]);
      const grey = lerpColor(white, soils[2], 0.26);
      for (const s of [-1, 1]) p.ball(grey, s * 0.09, -0.02, 0.1, 0.05);
      p.blob(grey, [[0, -0.46], [0.16, -0.34], [0.18, -0.1], [0, 0], [-0.18, -0.1], [-0.16, -0.34]]);
      p.disc(white, -0.03, -0.16, 0.09, 0.12);
      p.limb(grey, [[0.12, -0.36], [0.22, -0.32]], [0.05, 0.045]);
      p.box(moon, -0.27, -0.42, 0.16, 0.2, 0.01);
      for (const y of [-0.37, -0.32, -0.27]) p.line(soils[1], 0.018, [-0.24, y], [-0.15, y]);
      p.at(-0.02, -0.56, 0.17, (h) => {
        for (const s of [-1, 1]) h.at(s * 0.36, -0.6, 1, (q) => {
          q.blob(grey, [[-0.24, 0.2], [-0.3, -0.7], [0, -1.4], [0.3, -0.7], [0.24, 0.2]]);
          q.disc(light(look, red, 0.4), 0, -0.6, 0.1, 0.5);
        }, s * 0.3);
        h.ball(grey, 0, 0, 0.96);
        for (const s of [-1, 1]) {
          h.disc(black, s * 0.4 - 0.12, -0.14, 0.13, 0.19);
          h.line(black, 0.08, [s * 0.24 - 0.1, -0.5], [s * 0.56 - 0.1, -0.38]);
        }
        h.disc(red, -0.08, 0.18, 0.13, 0.1);
        h.arc(black, 0.09, -0.08, 0.62, 0.2, Math.PI + 0.3, TAU - 0.3);
      });
    });
    pen.at(-0.16, 0, 1, (p) => badger(p, garden, { cloth, hands: [[-0.2, -0.34], [0.36, -0.62]], mood: 'shut', nod: -0.12, hat: 'cap' }));
  } else if (what === 'barrow') {
    for (const [x, r] of [[0.42, 0.19], [0.74, 0.21], [0.6, 0.17]] as const) pumpkin(pen, garden, x, x === 0.6 ? -0.58 : -0.36, r * mix(1, plantSize, 0.6));
    pen.poly(other, [[0.2, -0.44], [1.0, -0.44], [0.84, -0.14], [0.36, -0.14]]);
    pen.line(wood, 0.05, [0.1, -0.42], [0.44, -0.24]);
    pen.line(wood, 0.05, [0.36, -0.14], [0.34, 0.02]);
    pen.ball(black, 0.84, -0.09, 0.12);
    pen.disc(metal, 0.84, -0.09, 0.05);
    pen.at(-0.24, 0, 1, (p) => badger(p, garden, { cloth, hands: [[0.18, -0.36], [0.36, -0.42]], bend: 0.06, mood: 'open', hat: 'straw' }));
  } else if (what === 'dig') {
    pen.blob(soils[0], [[0.26, 0.04], [0.42, -0.14], [0.6, -0.22], [0.8, -0.12], [0.94, 0.04]]);
    for (const [x, y, r] of [[0.6, -0.5, 0.05], [0.74, -0.66, 0.04], [0.5, -0.7, 0.035], [0.84, -0.46, 0.035]]) pen.ball(soils[0], x, y, r);
    pen.at(-0.1, 0, 1, (p) => badger(p, garden, { cloth, hands: [[0.12, -0.34], [0.32, -0.5]], bend: 0.08, hat: 'none', held: () => spade(0.62, -0.72, -0.12, -0.75) }));
    // A worm asks for silence
    pen.limb(light(look, red, 0.45), [[0.72, -0.08], [0.72, -0.24], [0.78, -0.34]], [0.04, 0.04, 0.045]);
    pen.disc(black, 0.8, -0.35, 0.014);
  } else if (what === 'measure') {
    pumpkin(pen, garden, 0.56, 0.02, 0.44 * mix(1, plantSize, 0.6));
    pen.curve(gold, 0.055, [[0.12, -0.44], [0.34, -0.3], [0.62, -0.26], [0.94, -0.36]]);
    pen.at(-0.22, 0, 1, (p) => badger(p, garden, { cloth, hands: [[-0.33, -0.32], [0.36, -0.46]], mood: 'side', nod: 0.08, hat: 'cap' }));
    pen.line(wood, 0.035, [-0.6, -0.42], [-0.5, -0.26]);
  } else if (what === 'snail') {
    // A visit in the small hours
    pen.blob(leaves[1], [[0.24, -0.02], [0.4, -0.2], [0.74, -0.22], [1.0, -0.08], [0.7, 0.03]]);
    pen.at(0.68, -0.16, 1.15, (p) => snail(p, garden, other), 0, true);
    badger(pen, garden, { cloth, hands: [[-0.36, -0.56], [0.36, -0.3]], bend: 0.05, mood: 'open' });
    lantern(pen, garden, -0.38, -0.56);
  } else if (what === 'carrot') {
    // Home with the biggest one
    badger(pen, garden, { cloth, hands: [[-0.34, -1.06], [0.34, -1.08]], mood: 'shut', hat: 'none' });
    pen.at(0, -1.22, mix(1, plantSize, 0.4), (p) => {
      for (const dy of [-0.13, 0, 0.13]) p.limb(leaves[1], [[-0.5, 0], [-0.68, dy], [-0.88, dy * 1.7]], [0.03, 0.055, 0.02]);
      p.blob(orange, [[-0.56, -0.1], [-0.4, -0.16], [0.3, -0.07], [0.74, 0.02], [0.3, 0.09], [-0.4, 0.15], [-0.56, 0.1]]);
      for (const [x, s] of [[-0.36, 1], [-0.1, -1], [0.16, 1]]) p.line(deep(look, orange, 0.3), 0.025, [x, s * 0.13], [x, s * 0.03]);
    }, 0.05);
  } else {
    // Asleep on the rake
    pen.line(wood, 0.05, [0.3, -0.86], [0.36, 0]);
    pen.line(metal, 0.05, [0.18, -0.01], [0.56, -0.03]);
    for (const x of [0.2, 0.32, 0.44, 0.54]) pen.line(metal, 0.034, [x, -0.02], [x, 0.07]);
    badger(pen, garden, { cloth, hands: [[-0.34, -0.3], [0.3, -0.66]], bend: 0.05, mood: 'shut', nod: 0.24, hat: 'straw' });
    pen.at(0.64, 0, 1, (p) => {
      p.poly(red, [[-0.15, -0.3], [0.15, -0.3], [0.11, 0.02], [-0.11, 0.02]]);
      for (const turn of [-0.6, 0, 0.6]) p.at(0, -0.3, 1, (q) => q.blob(leaves[1], [[0, 0], [0.08, -0.14], [0, -0.32], [-0.08, -0.14]]), turn);
    });
  }
}

// scheme-mode: semantic — a night garden in the dark blues and greens of the palette, edges in its palest
export const badgerMoonlightGardeners: PatternGenerator = {
  name: 'badger-moonlight-gardeners',
  displayName: 'Badger Moonlight Gardeners',
  description:
    'At night the badgers do the garden, and people praise the soil: a cabbage is tucked in, one waters the gnome, a lamp is worn on the head, a pumpkin is measured, and a rabbit has applied and was refused, with a carrot behind its back.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bedRows = Math.round(getParam(options, paramDefs, 'bedRows'));
    const plantSize = getParam(options, paramDefs, 'plantSize');
    const gardeners = getParam(options, paramDefs, 'gardeners');
    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const tone = toneOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.186, 46);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, SIGHTS.length);
    const plantDeck = deckOf(rand, PLANTS);

    const night = [214, 190, 232][Math.floor(hue * 3)];
    const dark = (h: number, level: number) => lerpColor(tone(h, level, level * 0.9), ink, 0.1);
    const sky = dark(night, 0.24);
    const garden: Garden = {
      sky,
      soils: [dark(28, 0.17), dark(170, 0.2), dark(150, 0.27), dark(190, 0.33)],
      shine: lerpColor(pale, tone(170, 0.8, 0.9), 0.4),
      leaves: [tone(135, 0.44, 0.44), tone(150, 0.56, 0.58), tone(128, 0.64, 0.7), tone(175, 0.46, 0.5)],
      fur: lerpColor(pale, ink, 0.05),
      black: toned(look, ink, 0.03),
      coat: lerpColor(ink, pale, 0.52),
      white: pale,
      moon: lerpColor(tone(48, 0.92, 0.96), pale, 0.3),
      gold: tone(45, 0.78, 0.84),
      orange: lerpColor(tone(4, 0.6, 0.6), tone(45, 0.74, 0.7), 0.5),
      red: tone(4, 0.5, 0.44),
      wood: tone(30, 0.56, 0.6),
      metal: tone(205, 0.72, 0.74),
      cloths: [tone(4, 0.48, 0.3), tone(214, 0.46, 0.4), tone(44, 0.66, 0.7), tone(285, 0.46, 0.34), tone(335, 0.6, 0.6)],
    };
    const { soils, shine, moon, cloths } = garden;
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, options.width, options.height);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.026);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * 3];
    const start = Math.floor(first * 90);
    const tall = SKY + bedRows * STEP;

    for (const strip of repeats(offY, tall, hy, tall)) {
      const top = offY + strip * tall;
      if (top > hy + 1.8 || top + tall < -hy - 1) continue;
      // The sky, in steps that grow light around the moon
      pen.flat(sky, -hx - 1, top - 0.1, hx * 2 + 2, SKY + 1);
      const between2 = 5.6;
      const slide = offX + wrap(strip, 2) * between2 * 0.5 + (slideY - 0.5) * 3;
      for (const col of repeats(slide, between2, hx, 2.4)) {
        const [x, y] = [slide + col * between2, top + 1.0];
        for (const [r, a] of [[1.6, 0.08], [1.26, 0.1], [0.98, 0.14]]) pen.disc(withAlpha(moon, a), x, y, r);
        pen.ball(moon, x, y, 0.74);
        for (const [dx, dy, r] of [[-0.3, -0.24, 0.14], [0.28, -0.36, 0.09], [0.34, 0.14, 0.15], [-0.42, 0.2, 0.08]]) pen.disc(deep(look, moon, 0.1), x + dx, y + dy, r);
        for (const s of [-1, 1]) pen.arc(garden.black, 0.036, x + s * 0.17, y - 0.04, 0.075, 0.1, Math.PI - 0.1);
        pen.arc(garden.black, 0.036, x, y + 0.12, 0.11, 0.3, Math.PI - 0.3);
      }
      for (const col of repeats(offX, 0.8, hx, 1)) {
        const own = rolls(place(strip, col, 1), 5);
        const [x, y] = [offX + (col + own[0] * 0.8) * 0.8, top + 0.42 + own[1] * 0.8];
        const near2 = slide + Math.round((x - slide) / between2) * between2;
        if (Math.hypot(x - near2, y - top - 1) < 1.05) continue;
        if (own[2] < 0.2) pen.at(x, y, 1.2, (p) => moth(p, garden, cloths[Math.floor(own[3] * 5)]), own[4] - 0.5);
        else pen.form(shine, (c) => {
          const r = 0.03 + own[3] * 0.05;
          for (let i = 0; i < 8; i++) c.lineTo(...polar(i % 2 ? r * 0.4 : r, (i / 8) * TAU, x, y));
        }, 0);
      }
      // Mist closes the garden above, and below it this night begins
      for (const [y, r, by] of [[-0.14, 0.44, 0.7], [0.02, 0.36, 0.5]]) pen.form(lerpColor(shine, sky, by), (c) => {
        for (const i of repeats(offX, 0.62, hx, 1)) {
          const x = offX + (i + y) * 0.62;
          c.moveTo(x + r, top + y);
          c.ellipse(x, top + y, r * 1.2, r * (0.72 + 0.28 * Math.sin(i * 2.4)), 0, 0, TAU);
        }
      }, 0);
      for (let k = 0; k < bedRows; k++) {
        const row = strip * bedRows + k;
        const base = top + SKY + 0.3 + k * STEP;
        const crest = (x: number) => base + Math.sin((x - offX) * 0.62 + row * 2.1) * 0.13;
        if (base - 1.7 > hy || base + 1.7 < -hy) continue;
        const soil = soils[1 + wrap(k, 3)];
        const line = (c: Ctx, down: number, from = 0) => {
          for (const i of repeats(offX, 0.24, hx, 0.5)) c.lineTo(offX + i * 0.24, crest(offX + i * 0.24) + down + from);
        };
        pen.form(soil, (c) => {
          line(c, 0);
          c.lineTo(hx + 1, base + STEP + 0.6);
          c.lineTo(-hx - 1, base + STEP + 0.6);
          c.closePath();
        }, 0);
        for (const [down, wide] of [[0.2, 0.05], [0.42, 0.06], [0.68, 0.07], [0.96, 0.08]]) pen.stroke(deep(look, soil, 0.34), wide, (c) => line(c, down));
        pen.stroke(shine, 0.045, (c) => line(c, 0));
        const shift = offX + wrap(row, 2) * WIDE * 0.5;
        const cols = repeats(shift, WIDE, hx, WIDE);
        // Seedlings in the furrow
        for (const i of repeats(offX, 0.36, hx, 0.4)) {
          const x = offX + i * 0.36 + 0.1;
          const y = crest(x) + 0.2;
          for (const s of [-1, 1]) pen.blob(garden.leaves[wrap(row, 4)], [[x, y], [x + s * 0.05, y - 0.1], [x + s * 0.13, y - 0.1], [x + s * 0.08, y - 0.02]], 0);
        }
        for (const col of cols) {
          const own = rolls(place(row, col, 2), 8);
          const x = shift + col * WIDE;
          const n = col * 3 + row * 7 + start;
          const side = x + WIDE * 0.56;
          if (see(side, base - 0.4, 1.4)) pen.at(side, crest(side) + 0.03, plantSize, (p) => plant(p, garden, dealt(plantDeck, n + row), own));
          if (!see(x, base - 0.5, 1.8)) continue;
          pen.at(x - 0.12, crest(x) + 0.02, 1, (p) => {
            if (own[4] < gardeners) work(p, garden, SIGHTS[dealt(deck, n)], cloths[wrap(n, 5)], cloths[wrap(n + 2 + Math.floor(own[5] * 2), 5)], plantSize);
            else for (const [dx, i] of [[-0.3, 1], [0.44, 2]]) p.at(dx, 0, plantSize, (q) => plant(q, garden, dealt(plantDeck, n + row + i), own.slice(i)));
          }, 0);
        }
      }
    }
    ctx.restore();
  },
};
