import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, hasWarmth, nearestHue, withoutColor, tossLayout, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fluffSize', label: 'Fluff Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'treasures', label: 'Treasures', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'seamLines', label: 'Seam Lines', min: 1, max: 4, step: 1, defaultValue: 2 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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

/** The first colour that is easy to tell from `base`, by hue or by brightness */
function distinct(base: string, candidates: readonly string[], far = 105): string {
  const [r, g, b] = hexToRgb(base);
  const distance = (color: string) => {
    const [r2, g2, b2] = hexToRgb(color);
    return Math.hypot(r - r2, g - g2, b - b2);
  };
  return candidates.find((color) => distance(color) >= far) ?? contrastingColor(base, candidates);
}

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

/** Corners of a star, or of a cog with a high `inner` */
const starDots = (x: number, y: number, r: number, inner = 0.45, points = 5, turn = -Math.PI / 2): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, turn + (i * Math.PI) / points, x, y));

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

/** Colours by hue and brightness. `plain` is the brightness that keeps things apart when the palette has hardly any hue. */
type Tone = (hue: number, level: number, plain?: number) => string;

function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

interface Stage extends Scene {
  look: Look;
  tone: Tone;
  unit: number;
}

/** Colours and an endless plane whose unit is `share` of the short side. The caller restores the context. */
function openStage(ctx: Ctx, options: PatternOptions, colors: { bg: string; fgColors: readonly string[] }, granularity: number, share: number, smallest: number, rim: number): Stage {
  const look = lookOf(colors.bg, colors.fgColors);
  const unit = unitOf(options, granularity, share, smallest);
  return { ...openScene(options, ctx, look, unit, rim), look, tone: toneOf(look), unit };
}

interface Pocket {
  tone: Tone;
  fluffs: readonly string[];
  gold: string;
  silver: string;
  red: string;
  card: string;
}

// ── Fluff, a radius of one ─────────

const LOOKS = ['cyclops', 'pair', 'three', 'sleep', 'teeth', 'moustache', 'glasses', 'shout', 'tongue', 'shy'] as const;
type LookKind = (typeof LOOKS)[number];

function eyeball(pen: Pen, x: number, y: number, r: number, gaze: number) {
  const { look } = pen;
  pen.ball(look.pale, x, y, r, r * 1.06, 0, 0.05);
  pen.disc(look.ink, ...polar(r * 0.36, gaze, x, y), r * 0.52);
  pen.disc(look.pale, ...polar(r * 0.36, gaze, x - r * 0.16, y - r * 0.18), r * 0.15);
}

function fluffFace(pen: Pen, base: string, kind: LookKind, gaze: number, pocket: Pocket) {
  const { look } = pen;
  const dark = distinct(base, [look.ink, look.pale], 100);
  const smile = (y: number, r = 0.22) => pen.arc(dark, 0.085, 0, y, r, 0.2 * Math.PI, 0.8 * Math.PI);
  if (kind === 'cyclops') {
    eyeball(pen, 0, -0.14, 0.34, gaze);
    smile(0.2);
  } else if (kind === 'three') {
    for (const [x, y] of [[-0.42, -0.02], [0, -0.26], [0.42, -0.02]]) eyeball(pen, x, y, 0.2, gaze);
    pen.disc(dark, 0, 0.32, 0.1, 0.12);
  } else if (kind === 'sleep') {
    for (const s of [-1, 1]) pen.arc(dark, 0.09, s * 0.32, -0.12, 0.17, 0.1, Math.PI - 0.1);
    pen.disc(dark, 0.04, 0.28, 0.09, 0.1);
  } else if (kind === 'teeth') {
    for (const s of [-1, 1]) eyeball(pen, s * 0.27, -0.2, 0.22, gaze);
    pen.box(look.pale, -0.36, 0.14, 0.72, 0.26, 0.1, 0.06);
    for (const x of [-0.12, 0.12]) pen.line(look.ink, 0.045, [x, 0.15], [x, 0.39]);
  } else if (kind === 'moustache') {
    for (const s of [-1, 1]) {
      pen.disc(dark, s * 0.26, -0.18, 0.09, 0.12);
      pen.limb(distinct(base, [deep(look, base, 0.65), look.pale], 80), [[0, 0.12], [s * 0.26, 0.16], [s * 0.56, -0.02]], [0.09, 0.12, 0.03], 0);
    }
    pen.ball(light(look, base, 0.4), 0, 0.04, 0.12, 0.1, 0, 0.04);
  } else if (kind === 'glasses') {
    for (const s of [-1, 1]) {
      pen.ball(light(look, base, 0.35), s * 0.31, -0.1, 0.27, 0.27, 0, 0.01);
      pen.disc(distinct(light(look, base, 0.35), [look.ink, look.pale], 90), s * 0.31 + Math.cos(gaze) * 0.08, -0.08, 0.09, 0.12);
      pen.arc(pocket.red, 0.09, s * 0.31, -0.1, 0.27, 0, TAU);
    }
    smile(0.22, 0.18);
  } else if (kind === 'shout') {
    for (const s of [-1, 1]) pen.arc(dark, 0.09, s * 0.32, -0.12, 0.15, Math.PI + 0.1, TAU - 0.1);
    pen.disc(dark, 0, 0.26, 0.24, 0.28);
    pen.disc(pocket.red, 0, 0.4, 0.15, 0.11);
  } else if (kind === 'tongue') {
    for (const s of [-1, 1]) eyeball(pen, s * 0.3, -0.16, s > 0 ? 0.26 : 0.18, gaze);
    pen.box(pocket.red, 0.02, 0.26, 0.2, 0.26, [0, 0, 0.1, 0.1], 0.04);
    smile(0.08, 0.27);
  } else if (kind === 'shy') {
    for (const s of [-1, 1]) {
      pen.disc(dark, s * 0.2, 0.02, 0.08, 0.1);
      pen.disc(lerpColor(base, pocket.red, 0.55), s * 0.45, 0.2, 0.15, 0.1);
    }
    pen.arc(dark, 0.075, 0, 0.18, 0.09, 0.2, Math.PI - 0.2);
  } else {
    for (const s of [-1, 1]) eyeball(pen, s * 0.28, -0.12, 0.23, gaze);
    smile(0.14, 0.24);
  }
}

/** A ball of lint: short thick tufts round the edge and on the back, never hair */
function drawFluff(pen: Pen, base: string, kind: LookKind, roll: readonly number[], pocket: Pocket, hat = -1) {
  const { look } = pen;
  const count = pen.pixel < 26 ? 11 : 17;
  const tuft = (r: number, long: number, wide: number, n: number, color: string, shift: number, lean: number) => pen.stroke(color, wide, (c) => {
    for (let i = 0; i < n; i++) {
      const a = ((i + shift) / n) * TAU;
      c.moveTo(...polar(r, a));
      c.lineTo(...polar(r + long * (0.8 + 0.4 * wrap(i * 0.37 + shift, 1)), a + lean));
    }
  });
  const lean = roll[0] < 0.5 ? 0.22 : -0.22;
  const edge = deep(look, base, 0.62);
  tuft(0.8, 0.22, 0.27, count, edge, roll[1], lean);
  tuft(0.8, 0.21, 0.19, count, base, roll[1], lean);
  pen.disc(base, 0, 0, 0.88);
  if (pen.pixel > 18) {
    tuft(0.62, 0.15, 0.09, count - 4, light(look, base, 0.34), roll[2], lean);
    for (const [x, y, a] of [[-0.3, 0.62, 0.4], [0.34, 0.6, -0.3], [0.02, -0.66, 0.2]]) pen.line(deep(look, base, 0.22), 0.09, [x - 0.08, y], [x + 0.08, y + a * 0.16]);
  }
  fluffFace(pen, base, kind, roll[3] * TAU, pocket);
  if (hat === 0) {
    pen.poly(pocket.silver, [[-0.32, -0.76], [-0.24, -1.28], [0.24, -1.28], [0.32, -0.76]], 0.05);
    for (const [x, y] of [[-0.12, -1.12], [0.1, -1.12], [-0.02, -0.96], [-0.18, -0.88], [0.16, -0.88]]) pen.disc(deep(look, pocket.silver, 0.45), x, y, 0.045);
  } else if (hat === 1) {
    for (const s of [-1, 1]) pen.poly(pocket.red, [[0, -0.88], [s * 0.38, -1.12], [s * 0.38, -0.7]], 0.05);
    pen.ball(pocket.red, 0, -0.9, 0.1, 0.1, 0, 0.05);
  } else if (hat === 2) pen.poly(pocket.gold, starDots(0.1, -0.98, 0.3), 0.05);
}

// ── Things from the pocket, a radius of about one ─────────

function drawCoin(pen: Pen, metal: string, what: number) {
  const { look } = pen;
  pen.ball(metal, 0, 0, 1);
  pen.arc(deep(look, metal, 0.35), 0.05, 0, 0, 0.84, 0, TAU);
  for (let i = 0; i < 28; i++) pen.disc(deep(look, metal, 0.35), ...polar(0.92, (i / 28) * TAU), 0.024);
  const relief = deep(look, metal, 0.24);
  if (what === 0) {
    pen.blob(relief, [[-0.5, 0.3], [-0.3, -0.16], [0.1, -0.3], [0.52, -0.1], [0.5, 0.2], [0.1, 0.34]], 0);
    pen.facet(relief, [-0.44, 0.1], [-0.84, -0.2], [-0.76, 0.44]);
    pen.disc(metal, 0.28, -0.04, 0.06);
  } else {
    pen.poly(relief, starDots(0, 0, 0.6, 0.62, 8), 0);
    pen.disc(metal, 0, 0, 0.24);
  }
  pen.arc(light(look, metal, 0.6), 0.07, 0, 0, 0.73, Math.PI * 1.06, Math.PI * 1.4);
}

function drawButton(pen: Pen, color: string, pocket: Pocket) {
  const { look } = pen;
  pen.ball(color, 0, 0, 1);
  pen.arc(light(look, color, 0.4), 0.09, 0, 0, 0.8, 0, TAU);
  pen.disc(deep(look, color, 0.12), 0, 0, 0.68);
  // Holes for eyes, thread for the rest
  const dark = distinct(color, [look.ink, look.pale], 100);
  for (const s of [-1, 1]) {
    pen.disc(dark, s * 0.25, -0.16, 0.12, 0.14);
    pen.disc(distinct(dark, [look.pale, look.ink], 90), s * 0.25 - 0.03, -0.2, 0.04);
  }
  pen.arc(dark, 0.07, 0, 0.08, 0.26, 0.2 * Math.PI, 0.8 * Math.PI);
  // The top hat and the chain of office
  pen.box(look.ink, -0.72, -1.02, 1.44, 0.16, 0.08);
  pen.box(look.ink, -0.44, -1.72, 0.88, 0.74, [0.08, 0.08, 0, 0]);
  pen.flat(pocket.red, -0.43, -1.16, 0.86, 0.15);
  for (let i = 0; i <= 8; i++) pen.ball(pocket.gold, ...polar(0.92, Math.PI * (0.14 + i * 0.09)), 0.1, 0.1, 0, 0.03);
  pen.poly(pocket.gold, starDots(0, 1.12, 0.3), 0.04);
}

function drawSweet(pen: Pen, color: string, second: string) {
  for (const s of [-1, 1]) {
    pen.poly(color, [[s * 0.62, 0], [s * 1.32, -0.5], [s * 1.18, -0.12], [s * 1.36, 0.08], [s * 1.18, 0.22], [s * 1.28, 0.54]]);
    pen.line(second, 0.06, [s * 0.76, 0], [s * 1.16, -0.24]);
  }
  const ball = (c: Ctx) => c.ellipse(0, 0, 0.74, 0.66, 0, 0, TAU);
  pen.form(color, ball);
  pen.clip(ball, () => {
    for (let i = -3; i < 4; i++) pen.limb(second, [[i * 0.42 - 0.3, -0.8], [i * 0.42, 0], [i * 0.42 - 0.3, 0.8]], [0.09, 0.09, 0.09], 0);
  });
}

function drawKey(pen: Pen, metal: string) {
  const { look } = pen;
  const under = deep(look, metal, 0.72);
  const shape = (color: string, more: number) => {
    pen.stroke(color, 0.24 + more, (c) => {
      for (const [x, y] of [[-0.86, -0.3], [-0.86, 0.3], [-1.3, 0]]) {
        c.moveTo(x + 0.28, y);
        c.arc(x, y, 0.28, 0, TAU);
      }
    });
    pen.stroke(color, 0.24 + more, (c) => {
      c.moveTo(-0.4, 0);
      c.lineTo(1.32, 0);
      c.moveTo(0.82, 0.02);
      c.lineTo(0.82, 0.44);
      c.moveTo(1.18, 0.02);
      c.lineTo(1.18, 0.36);
    });
  };
  shape(under, 0.07);
  shape(metal, 0);
  pen.line(light(look, metal, 0.6), 0.06, [-0.2, -0.05], [1.2, -0.05]);
}

function drawTicket(pen: Pen, card: string, print: string) {
  pen.form(card, (c) => {
    c.moveTo(-1.2, -0.6);
    c.lineTo(1.2, -0.6);
    c.lineTo(1.2, -0.18);
    c.arc(1.2, 0, 0.18, -Math.PI / 2, Math.PI / 2, true);
    c.lineTo(1.2, 0.6);
    c.lineTo(-1.2, 0.6);
    c.lineTo(-1.2, 0.18);
    c.arc(-1.2, 0, 0.18, Math.PI / 2, -Math.PI / 2, true);
    c.closePath();
  });
  pen.stroke(print, 0.05, (c) => c.rect(-0.9, -0.42, 1.8, 0.84));
  // The picture on it: a small boat
  pen.facet(print, [-0.62, 0.08], [0.1, 0.08], [-0.06, 0.28], [-0.46, 0.28]);
  pen.facet(print, [-0.26, -0.32], [-0.26, 0.02], [0.08, 0.02]);
  for (const y of [-0.2, 0, 0.2]) pen.line(print, 0.07, [0.36, y], [0.7, y]);
}

function drawMarble(pen: Pen, color: string, second: string, third: string) {
  const { look } = pen;
  const ball = (c: Ctx) => c.arc(0, 0, 0.86, 0, TAU);
  pen.form(color, ball);
  pen.clip(ball, () => {
    pen.limb(second, [[-1, 0.4], [-0.2, -0.24], [0.3, 0.3], [1, -0.4]], [0.1, 0.26, 0.24, 0.08], 0);
    pen.limb(third, [[-1, 0.62], [-0.16, 0.08], [0.32, 0.6], [1, -0.02]], [0.05, 0.12, 0.12, 0.05], 0);
  });
  pen.disc(look.pale, -0.34, -0.42, 0.2, 0.12, -0.7);
}

// scheme-mode: semantic — a dark or a pale lining from the ground, every foreground colour as lint
export const pocketFluffCreatures: PatternGenerator = {
  name: 'pocket-fluff-creatures',
  displayName: 'Pocket Fluff Creatures',
  description:
    'At the bottom of the trouser pocket lives a whole society: the fluff holds a meeting on a coin, a lost button with a top hat is the mayor, a sweet has been stuck there since winter, and everybody admires the key.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const fluffSize = getParam(options, paramDefs, 'fluffSize');
    const treasures = getParam(options, paramDefs, 'treasures');
    const seamLines = getParam(options, paramDefs, 'seamLines');
    const { pen, hx, hy, look, tone, unit } = openStage(ctx, options, colors, getParam(options, paramDefs, 'granularity'), 0.15 * fluffSize, 24, 0.05);
    const { ink, pale, night } = look;
    const [slideX, slideY, turn, order, sway] = rolls(forkRand(rand), 5);
    const thingDeck = deckOf(rand, 7);
    const layoutRand = forkRand(rand);

    const pocket: Pocket = {
      tone,
      fluffs: [tone(210, 0.52, 0.5), tone(6, 0.56, 0.66), tone(46, 0.8, 0.86), tone(150, 0.54, 0.4), tone(300, 0.56, 0.58), tone(22, 0.7, 0.76), lerpColor(ink, pale, 0.66), tone(345, 0.78, 0.92), tone(180, 0.72, 0.7), lerpColor(pale, tone(46, 0.85, 0.9), 0.3)],
      gold: tone(45, 0.76, 0.82),
      silver: lerpColor(pale, tone(210, 0.6, 0.6), 0.34),
      red: tone(4, 0.5, 0.3),
      card: lerpColor(pale, tone(40, 0.8, 0.86), 0.35),
    };
    const lining = night ? lerpColor(ink, tone(220, 0.36, 0.3), 0.5) : lerpColor(tone(214, 0.26, 0.22), ink, 0.14);
    const twill = lerpColor(lining, pale, 0.09);
    pen.flat(lining, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    pen.stroke(twill, 0.1, (c) => {
      for (const k of repeats(0, 0.34, hx + hy, 0.4)) {
        c.moveTo(k * 0.34 - hy, hy);
        c.lineTo(k * 0.34 + hy, -hy);
      }
    });

    // Seams of the pocket: two rows of thick stitches on a folded band
    const spacing = [9, 5.4, 3.9, 3.1][seamLines - 1] ?? 5.4;
    const tilt = (turn - 0.5) * 0.7;
    const seamY = (k: number, x: number) => (k + slideY - 0.5) * spacing + x * tilt + Math.sin(x * 0.42 + sway * TAU + k * 1.3) * 0.62;
    const band = 0.3;
    const seams = repeats((slideY - 0.5) * spacing, spacing, hy + hx * Math.abs(tilt) + 1);
    const fold = lerpColor(lining, pale, 0.2);
    const thread = distinct(fold, [tone(24, 0.74, 0.9), pale], 90);
    for (const k of seams) {
      const line = Array.from({ length: Math.ceil(hx / 0.6) * 2 + 5 }, (_, i): Dot => {
        const x = -hx - 1 + i * 0.6;
        return [x, seamY(k, x)];
      });
      pen.curve(deep(look, lining, 0.6), band * 2 + 0.12, line);
      pen.curve(fold, band * 2, line);
      pen.curve(lerpColor(lining, ink, 0.4), 0.05, line);
      for (const s of [-1, 1]) for (const j of repeats(slideX, 0.36, hx, 0.4)) {
        const x = slideX + j * 0.36;
        pen.line(thread, 0.085, [x, seamY(k, x) + s * 0.21], [x + 0.17, seamY(k, x + 0.17) + s * 0.21]);
      }
    }

    const items = tossLayout(layoutRand, {
      width,
      height,
      granularity: Math.min(width, height) / unit,
      gap: -0.05,
      tiers: [{ radius: 1.26, jitter: 0.06, fill: 0.62 }, { radius: 0.74, jitter: 0.16 }, { radius: 0.46, jitter: 0.18 }, { radius: 0.25, jitter: 0.2 }],
      accept: (px, py, pr) => {
        const [x, y, r] = [(px - width / 2) / unit, (py - height / 2) / unit, pr / unit];
        return seams.every((k) => Math.abs(y - seamY(k, x)) > r * 0.72 + band);
      },
    });
    const shade = withAlpha(ink, 0.32);
    const color = (roll: number, step = 0) => pocket.fluffs[wrap(Math.floor(roll * 10) + step, 10)];
    const start = Math.floor(order * 7);
    for (const item of [...items].sort((a, b) => a.y - b.y)) {
      const own = rolls(item.rand, 12);
      const [x, y, r] = [(item.x - width / 2) / unit, (item.y - height / 2) / unit, item.r / unit];
      const fluff = (p: Pen, at: Dot, size: number, k: number, hat = -1) => p.at(...at, size, (q) => drawFluff(q, color(own[4], k * 3), LOOKS[wrap(Math.floor(own[5] * 10) + k * 3, 10)], [own[wrap(k, 4)], own[wrap(k + 1, 4)], own[wrap(k + 2, 4)], own[wrap(k + 3, 4) + 6]], pocket, hat), 0, false, 0.05);
      const lean = (own[6] - 0.5) * 0.5;
      if (item.tier === 0) {
        const what = own[7] < treasures ? dealt(thingDeck, start + Math.floor(x / 2.6) + Math.floor(y / 2.6) * 3) : 7;
        if (what !== 2 && what !== 3 && what !== 4) pen.disc(shade, x + 0.07, y + 0.2, r, r * 0.96);
        pen.at(x, y, r, (p) => {
          if (what === 0) {
            // The meeting
            p.at(0, 0.12, 0.98, (q) => drawCoin(q, pocket.gold, own[8] < 0.5 ? 0 : 1), lean);
            for (const [k, at] of ([[-0.62, -0.42], [0.1, -0.72], [0.7, -0.3], [-0.42, 0.42], [0.5, 0.46]] as Dot[]).entries()) fluff(p, at, 0.33, k, k === 1 ? 2 : -1);
          } else if (what === 1) p.at(0, 0.16, 0.84, (q) => drawButton(q, tone(210, 0.44, 0.44), pocket), lean * 0.4);
          else if (what === 2) {
            p.at(0, 0, 0.8, (q) => drawSweet(q, pocket.red, pale), lean);
            for (const [k, at] of ([[-0.66, 0.5], [0.42, 0.62], [0.5, -0.56]] as Dot[]).entries()) fluff(p, at, k ? 0.27 : 0.34, k + 1);
          } else if (what === 3) {
            p.at(0.06, -0.1, 0.72, (q) => drawKey(q, pocket.silver), -0.62);
            for (const [k, at] of ([[-0.66, -0.46], [0.12, 0.66], [0.74, 0.34]] as Dot[]).entries()) fluff(p, at, 0.33, k + 2, k === 0 ? 1 : -1);
          } else if (what === 4) {
            p.at(0, 0.02, 0.84, (q) => drawTicket(q, pocket.card, pocket.red), lean);
            fluff(p, [-0.1, -0.68], 0.34, 1);
            fluff(p, [0.72, 0.62], 0.28, 2);
          } else if (what === 5) {
            p.at(0, 0.1, 0.98, (q) => drawMarble(q, tone(190, 0.68, 0.66), tone(4, 0.56, 0.36), pocket.gold));
            fluff(p, [0.08, -0.82], 0.3, 3, 0);
          } else if (what === 6) p.at(0, 0.16, 0.84, (q) => drawButton(q, tone(4, 0.52, 0.72), pocket), lean * 0.4);
          else drawFluff(p, color(own[4]), LOOKS[Math.floor(own[5] * 10)], own, pocket, Math.floor(own[8] * 3));
        });
      } else if (item.tier < 3) {
        if (item.tier === 1) pen.disc(shade, x + 0.05, y + 0.1, r * 1.02, r);
        pen.at(x, y, r * 1.06, (p) => drawFluff(p, color(own[4]), LOOKS[Math.floor(own[5] * 10)], own, pocket, own[8] < 0.24 ? Math.floor(own[9] * 3) : -1), lean, false, 0.05);
      } else if (unit > 34 || own[9] < 0.6) pen.at(x, y, r, (p) => {
        if (own[8] < 0.6) {
          const c = color(own[4]);
          p.stroke(c, 0.36, (q) => {
            for (let i = 0; i < 4; i++) {
              q.moveTo(...polar(0.72, (i * TAU) / 8 + own[0]));
              q.lineTo(...polar(0.72, (i * TAU) / 8 + own[0] + Math.PI));
            }
          });
        } else {
          p.ball(pocket.card, 0, 0, 0.7, 0.6, 0, 0.12);
          p.disc(deep(look, pocket.card, 0.3), 0.1, 0.1, 0.16);
        }
      }, lean);
    }
    ctx.restore();
  },
};
