import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'swirlTurns', label: 'Swirl Turns', min: 0.2, max: 0.6, step: 0.02, defaultValue: 0.46 },
  { type: 'slider', key: 'piecesSize', label: 'Pieces Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'travellers', label: 'Travellers', min: 0.6, max: 1, step: 0.05, defaultValue: 1 },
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

/** A heart about its middle, one unit to each side */
const heart = (x: number, y: number, r: number) => (c: Ctx) => {
  c.moveTo(x, y + r * 0.9);
  c.bezierCurveTo(x - r * 1.5, y - r * 0.1, x - r * 0.8, y - r * 1.1, x, y - r * 0.4);
  c.bezierCurveTo(x + r * 0.8, y - r * 1.1, x + r * 1.5, y - r * 0.1, x, y + r * 0.9);
};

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

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

/** Colours by hue and brightness. `plain` is the brightness that keeps things apart when the palette has hardly any hue. */
type Tone = (hue: number, level: number, plain?: number) => string;

function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

type Feel = 'smile' | 'laugh' | 'shut' | 'sleep' | 'open' | 'proud' | 'cross' | 'puzzled' | 'shy' | 'wink';

/** Eyes and a mouth on any thing, about one unit to each side */
function drawFace(pen: Pen, base: string, feel: Feel, blush?: string, look2 = 0) {
  const { look } = pen;
  const dark = distinct(base, [look.ink, look.pale], 100);
  const dx = look2 * 0.18;
  for (const s of [-1, 1]) {
    const x = s * 0.42 + dx;
    if (blush) pen.disc(lerpColor(blush, base, 0.35), s * 0.72 + dx, 0.2, 0.19, 0.13);
    if (feel === 'shut' || feel === 'laugh' || feel === 'proud' || (feel === 'wink' && s > 0)) pen.arc(dark, 0.12, x, 0.04, 0.17, Math.PI + 0.15, TAU - 0.15);
    else if (feel === 'sleep') pen.arc(dark, 0.12, x, -0.12, 0.17, 0.15, Math.PI - 0.15);
    else {
      pen.disc(dark, x, -0.06, 0.13, feel === 'open' || feel === 'puzzled' ? 0.19 : 0.16);
      pen.disc(distinct(dark, [look.pale, look.ink], 90), x - 0.04, -0.12, 0.045);
    }
    if (feel === 'cross') pen.line(dark, 0.1, [x - s * 0.17, -0.27], [x + s * 0.17, -0.4]);
    if (feel === 'puzzled') pen.line(dark, 0.09, [x - 0.16, -0.38 - (s > 0 ? 0.12 : 0)], [x + 0.16, -0.38 - (s > 0 ? 0.16 : 0)]);
  }
  if (feel === 'laugh' || feel === 'open') pen.form(dark, (c) => {
    if (feel === 'open') c.ellipse(dx, 0.4, 0.13, 0.17, 0, 0, TAU);
    else {
      c.moveTo(dx - 0.3, 0.26);
      c.quadraticCurveTo(dx, 0.34, dx + 0.3, 0.26);
      c.bezierCurveTo(dx + 0.26, 0.72, dx - 0.26, 0.72, dx - 0.3, 0.26);
    }
  }, 0);
  else if (feel === 'cross') pen.arc(dark, 0.1, dx, 0.58, 0.2, Math.PI * 1.2, Math.PI * 1.8);
  else if (feel === 'puzzled') pen.curve(dark, 0.1, [[dx - 0.2, 0.4], [dx - 0.05, 0.34], [dx + 0.08, 0.42], [dx + 0.22, 0.36]]);
  else if (feel === 'sleep' || feel === 'shy') pen.arc(dark, 0.1, dx, 0.28, 0.1, 0.2, Math.PI - 0.2);
  else pen.arc(dark, 0.1, dx, 0.16, 0.26, 0.25 * Math.PI, 0.75 * Math.PI);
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

interface Larder {
  look: Look;
  carrot: string;
  leaf: string;
  bean: string;
  dough: string;
  noodle: string;
  pea: string;
  mushroom: string;
  onion: string;
  prawn: string;
  tomato: string;
  potato: string;
  foam: string;
  oil: string;
  steel: string;
  wood: string;
  blue: string;
}

function supple(pen: Pen, color: string, points: readonly Dot[], widths: readonly number[]) {
  const line = sampleLimb(points, widths, 6);
  pen.limb(color, line.map(([x, y]): Dot => [x, y]), line.map(([, , w]) => w));
}

/** Thin arms and legs in a deeper tone of the piece itself */
const stick = (pen: Pen, color: string, ...points: Dot[]) => pen.limb(deep(pen.look, color, 0.36), points, points.map(() => 0.026), 0);

function carrot(pen: Pen, larder: Larder, feel: Feel) {
  const { carrot: base, leaf } = larder;
  for (const [x, y] of [[-0.13, -0.88], [0.02, -0.98], [0.16, -0.86]]) pen.limb(leaf, [[0, -0.52], [x * 0.7, (y - 0.52) / 2], [x, y]], [0.035, 0.07, 0.035]);
  pen.blob(base, [[-0.24, -0.46], [0, -0.56], [0.24, -0.46], [0.2, -0.12], [0.06, 0.32], [0, 0.4], [-0.06, 0.32], [-0.2, -0.12]]);
  for (const [x, y, w] of [[-0.12, 0.02, 0.09], [0.1, 0.12, -0.08], [-0.17, -0.42, 0.07]]) pen.line(deep(pen.look, base, 0.3), 0.022, [x, y], [x + w, y + 0.01]);
  pen.at(0, -0.24, 0.2, (f) => drawFace(f, base, feel, larder.tomato));
}
function dumpling(pen: Pen, larder: Larder, feel: Feel) {
  const { dough } = larder;
  pen.blob(dough, [[-0.4, 0.12], [-0.36, -0.14], [-0.16, -0.32], [0.16, -0.32], [0.36, -0.14], [0.4, 0.12], [0.2, 0.24], [-0.2, 0.24]]);
  pen.limb(dough, [[-0.3, -0.2], [-0.14, -0.36], [0, -0.4], [0.14, -0.36], [0.3, -0.2]], [0.04, 0.07, 0.075, 0.07, 0.04]);
  for (const x of [-0.18, -0.09, 0, 0.09, 0.18]) pen.line(deep(pen.look, dough, 0.34), 0.02, [x, -0.4 + Math.abs(x) * 0.3], [x * 0.9, -0.28]);
  pen.at(0, -0.02, 0.22, (f) => drawFace(f, dough, feel, larder.tomato));
}

/** Everything in the pot, about 1.1 wide and 0.9 high around (0, 0), swimming to the right */
const TRAVELLERS: readonly ((pen: Pen, larder: Larder, own: readonly number[]) => void)[] = [
  // The carrots go round as a family
  (pen, larder) => {
    for (const [x, y, s, feel] of [[0.36, 0.02, 0.86, 'proud'], [-0.02, 0.06, 0.74, 'smile'], [-0.34, 0.14, 0.5, 'laugh'], [-0.58, 0.18, 0.38, 'open']] as const) pen.at(x, y, s, (p) => {
      stick(p, larder.carrot, [0.18, -0.14], [0.4, -0.06]);
      stick(p, larder.carrot, [-0.18, -0.14], [-0.4, -0.02]);
      carrot(p, larder, feel);
    }, 0, false, 0.024);
  },
  // A bean surfs
  (pen, larder) => {
    const { bean, leaf, foam } = larder;
    pen.blob(foam, [[-0.62, 0.34], [-0.42, 0.06], [-0.1, 0.16], [0.24, 0.24], [0.6, 0.2], [0.5, 0.38], [0, 0.44]]);
    pen.limb(leaf, [[-0.5, 0.06], [0, 0.17], [0.56, 0.02]], [0.03, 0.085, 0.02]);
    pen.line(deep(pen.look, leaf, 0.3), 0.02, [-0.4, 0.09], [0, 0.17], [0.44, 0.07]);
    for (const x of [-0.12, 0.14]) stick(pen, bean, [x * 0.7, -0.08], [x * 1.3, 0.02], [x * 1.4, 0.12]);
    stick(pen, bean, [-0.16, -0.26], [-0.42, -0.4]);
    stick(pen, bean, [0.16, -0.26], [0.42, -0.24]);
    pen.blob(bean, [[-0.14, -0.6], [0.1, -0.62], [0.22, -0.42], [0.14, -0.26], [0.2, -0.08], [0.04, 0.02], [-0.16, -0.06], [-0.22, -0.32]]);
    pen.at(0.02, -0.42, 0.18, (f) => drawFace(f, bean, 'laugh'));
  },
  // Two dumplings meet every ninth round
  (pen, larder) => {
    const { tomato, dough } = larder;
    stick(pen, dough, [-0.1, 0.06], [0, 0], [0.1, 0.06]);
    pen.at(-0.36, 0.08, 0.86, (p) => dumpling(p, larder, 'laugh'), 0.12, false, 0.024);
    pen.at(0.38, 0.08, 0.86, (p) => dumpling(p, larder, 'shy'), -0.12, false, 0.024);
    pen.form(tomato, heart(0, -0.38, 0.15));
  },
  // A noodle on its way
  (pen, larder) => {
    const { noodle } = larder;
    supple(pen, noodle, [[-0.7, 0.16], [-0.5, -0.06], [-0.3, 0.14], [-0.1, 0.24], [0.02, 0], [0.14, -0.24], [0.4, -0.22], [0.5, -0.12]], [0.05, 0.07, 0.075, 0.08, 0.085, 0.1, 0.17, 0.17]);
    pen.at(0.42, -0.18, 0.17, (f) => drawFace(f, noodle, 'smile', larder.tomato, 0.3));
    for (const [x, y] of [[-0.42, 0.02], [-0.18, 0.2], [0.06, -0.06]]) pen.line(deep(pen.look, noodle, 0.24), 0.02, [x - 0.03, y - 0.04], [x + 0.03, y + 0.04]);
  },
  // The peas have a boat
  (pen, larder, own) => {
    const { pea, leaf, wood } = larder;
    pen.limb(wood, [[-0.26, -0.24], [-0.44, 0.36]], [0.02, 0.02]);
    pen.ball(wood, -0.46, 0.4, 0.05, 0.09, 0.3);
    for (const [i, x] of [-0.32, -0.02, 0.28].entries()) {
      const y = -0.13 - (i === 1 ? 0.05 : 0);
      pen.ball(pea, x, y, 0.17);
      pen.at(x + 0.02, y - 0.02, 0.13, (f) => drawFace(f, pea, pick(['open', 'laugh', 'smile', 'wink'] as const, own[2 + i])));
    }
    pen.blob(leaf, [[-0.7, -0.16], [-0.4, 0.0], [0, 0.05], [0.4, 0.0], [0.74, -0.2], [0.5, 0.2], [0, 0.3], [-0.46, 0.2]]);
    pen.line(light(pen.look, leaf, 0.35), 0.026, [-0.4, 0.12], [0, 0.18], [0.42, 0.1]);
    pen.limb(leaf, [[0.7, -0.18], [0.78, -0.32]], [0.03, 0.02]);
  },
  // The cook's spoon is the weather
  (pen, larder) => {
    const { mushroom, blue, dough, tomato } = larder;
    pen.limb(dough, [[0, 0.34], [0, -0.14]], [0.15, 0.12]);
    pen.at(0, 0.14, 0.16, (f) => drawFace(f, dough, 'puzzled', tomato));
    stick(pen, dough, [0.12, 0.2], [0.34, 0.02]);
    stick(pen, dough, [-0.12, 0.2], [-0.32, 0.3]);
    pen.form(mushroom, (c) => {
      c.moveTo(-0.46, -0.06);
      c.bezierCurveTo(-0.5, -0.66, 0.5, -0.66, 0.46, -0.06);
      c.quadraticCurveTo(0, 0.06, -0.46, -0.06);
    });
    for (const [x, y, r] of [[-0.22, -0.24, 0.07], [0.06, -0.36, 0.08], [0.27, -0.18, 0.06]]) pen.disc(pen.look.pale, x, y, r, r * 0.8);
    for (const [x, y] of [[-0.5, -0.5], [-0.2, -0.66], [0.2, -0.68], [0.52, -0.5]]) pen.blob(blue, [[x, y - 0.1], [x + 0.05, y + 0.01], [x, y + 0.06], [x - 0.05, y + 0.01]], 0.014);
  },
  // Potato in an onion ring
  (pen, larder) => {
    const { potato, onion, tomato } = larder;
    pen.ball(onion, 0, 0.12, 0.56, 0.25);
    pen.ball(deep(pen.look, onion, 0.4), 0, 0.08, 0.38, 0.13);
    pen.clip((c) => {
      c.rect(-0.6, -0.8, 1.2, 0.88);
      c.ellipse(0, 0.08, 0.38, 0.13, 0, 0, TAU);
    }, () => pen.blob(potato, [[-0.26, 0.26], [-0.29, -0.16], [-0.14, -0.5], [0.14, -0.5], [0.29, -0.18], [0.26, 0.26]]));
    for (const [x, y] of [[-0.16, -0.1], [0.17, -0.38], [0.18, -0.06]]) pen.disc(deep(pen.look, potato, 0.24), x, y, 0.025);
    pen.at(0, -0.26, 0.2, (f) => drawFace(f, potato, 'shut', tomato));
    pen.stroke(pen.look.pale, 0.026, (c) => c.ellipse(0, 0.11, 0.48, 0.19, 0, 0.2, Math.PI - 0.2));
    stick(pen, potato, [-0.24, -0.1], [-0.42, -0.08], [-0.46, 0.06]);
    stick(pen, potato, [0.24, -0.1], [0.46, -0.26], [0.42, -0.42]);
  },
  // The prawn floats on its back and reads the bubbles
  (pen, larder) => {
    const { prawn } = larder;
    supple(pen, prawn, [[0.42, -0.26], [0.26, 0.04], [-0.06, 0.18], [-0.38, 0.04], [-0.44, -0.24]], [0.22, 0.2, 0.17, 0.13, 0.07]);
    for (const [x, y, a] of [[0.17, 0.09, 0.9], [-0.06, 0.18, 0], [-0.27, 0.12, -0.7]]) pen.line(pen.look.pale, 0.034, [x - Math.sin(a) * 0.13, y - Math.cos(a) * 0.13], [x + Math.sin(a) * 0.13, y + Math.cos(a) * 0.13]);
    pen.poly(prawn, [[-0.44, -0.2], [-0.62, -0.44], [-0.42, -0.4], [-0.3, -0.5]]);
    for (const s of [0, 1]) pen.curve(deep(pen.look, prawn, 0.3), 0.022, [[0.5, -0.4], [0.62 + s * 0.06, -0.56], [0.54 + s * 0.16, -0.68 + s * 0.12]]);
    pen.at(0.42, -0.26, 0.19, (f) => drawFace(f, prawn, 'proud', undefined, 0.2));
    stick(pen, prawn, [0.14, 0], [0.04, -0.14], [0.12, -0.22]);
  },
  // Tomato with a snorkel
  (pen, larder) => {
    const { tomato, leaf, blue, foam } = larder;
    pen.limb(blue, [[0.4, 0.02], [0.44, -0.3], [0.42, -0.62]], [0.045, 0.04, 0.04]);
    pen.ball(tomato, 0, -0.04, 0.4, 0.37);
    pen.poly(leaf, starDots(0, -0.38, 0.22, 0.4, 5, -Math.PI / 2).map(([x, y]): Dot => [x, -0.38 + (y + 0.38) * 0.45]));
    pen.box(blue, -0.2, -0.24, 0.5, 0.24, 0.1);
    pen.box(foam, -0.15, -0.2, 0.4, 0.16, 0.07);
    for (const x of [-0.04, 0.14]) pen.disc(distinct(foam, [pen.look.ink, pen.look.pale], 120), x, -0.12, 0.036, 0.05);
    pen.arc(distinct(tomato, [pen.look.ink, pen.look.pale], 90), 0.034, 0.04, 0.06, 0.09, 0.2, Math.PI - 0.2);
    stick(pen, tomato, [-0.36, 0.06], [-0.56, 0.18]);
  },
  // A star of parsley, dancing
  (pen, larder) => {
    const { leaf } = larder;
    pen.limb(leaf, [[0, 0.42], [0.02, 0.1], [0, -0.1]], [0.035, 0.04, 0.05]);
    for (const [x, y, r] of [[-0.3, -0.08, 0.17], [0.32, -0.12, 0.17], [-0.2, -0.36, 0.17], [0.22, -0.38, 0.17], [0, -0.5, 0.16]]) {
      pen.limb(leaf, [[0, -0.02], [x, y]], [0.03, 0.03]);
      pen.blob(leaf, starDots(x, y, r, 0.72, 5, x * 3));
    }
    pen.ball(leaf, 0, -0.2, 0.2);
    pen.at(0, -0.2, 0.17, (f) => drawFace(f, leaf, 'laugh'));
    stick(pen, leaf, [0, 0.34], [-0.16, 0.46]);
    stick(pen, leaf, [0, 0.34], [0.18, 0.44]);
  },
  // A peppercorn under sail on a bay leaf
  (pen, larder) => {
    const { leaf, wood, tomato, blue } = larder;
    const corn = deep(pen.look, wood, 0.36);
    pen.limb(wood, [[0.02, 0.1], [0.02, -0.66]], [0.02, 0.016]);
    pen.poly(blue, [[0.06, -0.62], [0.44, -0.1], [0.06, -0.06]]);
    pen.poly(tomato, [[-0.02, -0.54], [-0.02, -0.1], [-0.24, -0.1]]);
    pen.ball(corn, -0.34, -0.02, 0.14);
    pen.at(-0.33, -0.03, 0.11, (f) => drawFace(f, corn, 'shut'));
    pen.blob(leaf, [[-0.68, 0.02], [-0.3, 0.08], [0.2, 0.08], [0.72, -0.02], [0.36, 0.24], [-0.2, 0.28]]);
    pen.line(light(pen.look, leaf, 0.35), 0.024, [-0.46, 0.1], [0, 0.17], [0.5, 0.1]);
  },
  // Slice of courgette as a lilo, with a garlic clove on it
  (pen, larder) => {
    const { dough, leaf, pea, onion } = larder;
    pen.ball(leaf, 0, 0.12, 0.58, 0.26);
    pen.disc(light(pen.look, pea, 0.5), 0, 0.1, 0.49, 0.2);
    for (const a of [0.3, 1.2, 2, 2.9]) pen.disc(pea, ...polar(1, a, 0, 0).map((v, i) => (i ? 0.1 + v * 0.13 : v * 0.34)) as [number, number], 0.03);
    const clove = light(pen.look, dough, 0.4);
    pen.blob(clove, [[-0.3, 0.08], [-0.3, -0.18], [-0.08, -0.38], [0.02, -0.6], [0.1, -0.38], [0.28, -0.18], [0.28, 0.06], [0, 0.14]]);
    for (const s of [-1, 1]) pen.curve(onion, 0.022, [[s * 0.04, -0.4], [s * 0.19, -0.16], [s * 0.17, 0.06]]);
    pen.at(0, -0.12, 0.18, (f) => drawFace(f, clove, 'sleep', larder.tomato));
  },
];

const [ACROSS, DOWN, REACH] = [4.1, 3.5, 1.9];

// scheme-mode: semantic — broth in warm bands of the palette, vegetables in their own colours, foam and oil pale
export const soupPotCurrents: PatternGenerator = {
  name: 'soup-pot-currents',
  displayName: 'Soup Pot Currents',
  description:
    'The soup turns slowly and everything travels: the carrots go round as a family, a bean surfs, two dumplings meet every ninth round, and the spoon of the cook is the weather.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const swirlTurns = getParam(options, paramDefs, 'swirlTurns');
    const piecesSize = getParam(options, paramDefs, 'piecesSize');
    const travellers = getParam(options, paramDefs, 'travellers');
    const { pen, hx, hy, see, look, tone } = openStage(ctx, options, colors, getParam(options, paramDefs, 'granularity'), 0.215, 46, 0.018);
    const { ink, pale, night } = look;
    const [slideX, slideY, order, sway, first] = rolls(forkRand(rand), 5);
    const place = forkPlaces(rand);
    const drops = forkPlaces(rand);
    const deck = deckOf(rand, TRAVELLERS.length);

    const larder: Larder = {
      look,
      carrot: tone(8, 0.57, 0.5),
      leaf: tone(140, 0.44, 0.44),
      bean: tone(350, 0.38, 0.3),
      dough: lerpColor(pale, tone(44, 0.86, 0.9), 0.3),
      noodle: tone(48, 0.84, 0.86),
      pea: tone(120, 0.62, 0.62),
      mushroom: tone(4, 0.44, 0.34),
      onion: tone(310, 0.56, 0.5),
      prawn: tone(8, 0.66, 0.64),
      tomato: tone(4, 0.48, 0.38),
      potato: tone(36, 0.66, 0.68),
      foam: night ? lerpColor(pale, ink, 0.12) : pale,
      oil: tone(46, 0.82, 0.86),
      steel: lerpColor(pale, tone(212, 0.6, 0.56), 0.4),
      wood: tone(26, 0.4, 0.36),
      blue: tone(204, 0.48, 0.42),
    };
    const warm: readonly Dot[] = [[40, 0.8], [18, 0.66], [48, 0.88], [6, 0.58], [32, 0.74], [48, 0.92]];
    const broth = warm.map(([hue, level], i) => {
      const base = tone(hue, night ? level * 0.62 : level, night ? 0.2 + i * 0.06 : level);
      return night ? lerpColor(ink, base, [0.34, 0.5, 0.22, 0.58, 0.42, 0.16][i]) : lerpColor(base, pale, [0.3, 0.26, 0.5, 0.34, 0.2, 0.72][i]);
    });

    const [offX, offY] = [(slideX - 0.5) * ACROSS, (slideY - 0.5) * DOWN];
    const eyeOf = (x: number, y: number) => {
      const row = Math.round((y - offY) / DOWN);
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      const col = Math.round((x - shift) / ACROSS);
      return { row, col, x: shift + col * ACROSS, y: offY + row * DOWN };
    };
    // A twist that dies away at the rim keeps every band whole: no band can cut another
    const stir = (x: number, y: number, way: number): Dot => {
      let [px, py] = [x, y];
      for (const dy of [-0.5, 0.5]) for (const dx of [-0.5, 0.5]) {
        const eye = eyeOf(x + dx * 1.6, y + dy * 1.6);
        const r = Math.hypot(x - eye.x, y - eye.y);
        if (r >= REACH) continue;
        const fade = (1 - (r / REACH) ** 2) ** 2;
        const turn = way * (wrap(eye.row + 1, 2) ? 1 : -1) * swirlTurns * TAU * fade;
        px = eye.x + (x - eye.x) * Math.cos(turn) - (y - eye.y) * Math.sin(turn);
        py = eye.y + (x - eye.x) * Math.sin(turn) + (y - eye.y) * Math.cos(turn);
        return [px, py];
      }
      return [px, py];
    };
    const wave = (x: number) => 0.2 * Math.sin(x * 0.9 + sway * TAU);
    const flow = (u: number, v: number): Dot => stir(u, v + wave(u), 1);
    const source = (x: number, y: number): Dot => {
      const [u, w] = stir(x, y, -1);
      return [u, w - wave(u)];
    };

    const band = 0.52;
    const edge = (k: number) => {
      const v = offY + k * band + (wrap(k, 2) ? 0.1 : 0);
      const points: Dot[] = [];
      const from = Math.floor((-hx - REACH * 2) / 0.045);
      for (let i = from; i * 0.045 < hx + REACH * 2; i++) points.push(flow(i * 0.045, v));
      return points;
    };
    pen.flat(broth[0], -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    const bands = repeats(offY, band, hy, REACH * 2 + 0.4);
    let above = edge(bands[0]);
    for (const k of bands) {
      const below = edge(k + 1);
      const color = broth[wrap(k + Math.floor(first * 6), 6)];
      const top = above;
      const trace = (c: Ctx) => {
        top.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
        for (let i = below.length - 1; i >= 0; i--) c.lineTo(...below[i]);
        c.closePath();
      };
      pen.form(color, trace, 0.012, color);
      // One long clear line along every other band
      if (wrap(k, 2)) pen.stroke(night ? lerpColor(color, pale, 0.24) : lerpColor(color, pale, 0.6), 0.035, (c) => below.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))));
      above = below;
    }

    // Fat round eyes of oil
    const gold = night ? lerpColor(larder.oil, ink, 0.3) : lerpColor(larder.oil, pale, 0.2);
    for (const row of repeats(offY, 0.56, hy)) for (const col of repeats(offX, 0.62, hx)) {
      const [a, b, c, d] = rolls(drops(row, col), 4);
      const r = 0.05 + c * c * 0.17;
      if (d < 0.3) continue;
      const [x, y] = [offX + (col + (a - 0.5) * 0.8) * 0.62, offY + (row + (b - 0.5) * 0.8) * 0.56];
      pen.ball(gold, x, y, r, r * 0.92, 0, 0.012);
      pen.arc(pale, 0.02, x, y, r * 0.62, 3.3, 4.6);
    }

    // The ladle stands in every second swirl
    const ladles: { x: number; y: number; lean: number }[] = [];
    for (const row of repeats(offY, DOWN, hy, DOWN)) {
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      for (const col of repeats(shift, ACROSS, hx, ACROSS)) if (wrap(col + row, 2)) ladles.push({ x: shift + col * ACROSS, y: offY + row * DOWN, lean: wrap(row, 2) ? 0.5 : -0.42 });
    }
    const near2 = (x: number, y: number) =>
      ladles.some((ladle) => {
        const [dx, dy] = [Math.sin(ladle.lean), -Math.cos(ladle.lean)];
        const along = Math.min(1.9, Math.max(0, (x - ladle.x) * dx + (y - ladle.y) * dy));
        return Math.hypot(x - ladle.x - dx * along, y - ladle.y - dy * along) < (along < 0.4 ? 0.95 : 0.6);
      });
    const [stepX, stepY] = [1.36, 1.02];
    for (const row of repeats(offY, stepY, hy)) {
      const shift = offX + wrap(row, 2) * stepX * 0.5;
      for (const col of repeats(shift, stepX, hx)) {
        const own = rolls(place(row, col), 8);
        const [x, y] = [shift + (col + (own[0] - 0.5) * 0.16) * stepX, offY + (row + (own[1] - 0.5) * 0.16) * stepY];
        if (own[7] > travellers || !see(x, y, 0.9) || near2(x, y)) continue;
        // Which way the current runs here
        const [u, v] = source(x, y);
        const [ax, ay] = flow(u - 0.05, v);
        const [bx, by] = flow(u + 0.05, v);
        const back = bx < ax;
        const slope = Math.atan2(back ? ay - by : by - ay, Math.abs(bx - ax));
        const which = dealt(deck, Math.floor(order * 120) + col + row * 5);
        pen.at(x, y, 0.92 * piecesSize, (p) => TRAVELLERS[which](p, larder, own), Math.max(-0.6, Math.min(0.6, slope * 0.62)), back, 0.022);
      }
    }
    for (const { x, y, lean } of ladles) pen.at(x, y, 1, (p) => {
      const { steel, wood, dough } = larder;
      for (const r of [0.7, 0.88]) p.stroke(larder.foam, 0.035, (c) => c.ellipse(0, 0.06, r, r * 0.62, 0, 0.3, Math.PI - 0.5));
      p.limb(steel, [[0.16, -0.1], [0.12, -0.7], [0.1, -1.2]], [0.06, 0.05, 0.05]);
      p.limb(wood, [[0.1, -1.16], [0.1, -1.9]], [0.075, 0.09]);
      p.disc(pale, 0.1, -1.82, 0.03);
      p.form(steel, (c) => {
        c.moveTo(-0.54, -0.08);
        c.bezierCurveTo(-0.5, 0.52, 0.5, 0.52, 0.54, -0.08);
        c.closePath();
      });
      p.ball(steel, 0, -0.08, 0.55, 0.2);
      p.ball(larder.oil, 0, -0.06, 0.44, 0.13, 0, 0.014);
      // Somebody has a bath in it
      p.clip((c) => c.rect(-0.5, -0.8, 1, 0.76), () => p.at(-0.1, -0.12, 0.6, (q) => dumpling(q, larder, 'shut'), 0, false, 0.028));
      p.limb(light(look, steel, 0.6), [[-0.38, 0.12], [-0.26, 0.26]], [0.02, 0.02], 0);
      p.disc(dough, 0.24, -0.07, 0.05, 0.025);
    }, lean, false, 0.02);
    ctx.restore();
  },
};
