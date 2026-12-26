import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'trackSize', label: 'Track Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'clothDesigns', label: 'Cloth Designs', min: 2, max: 9, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'passengers', label: 'Passengers', min: 0.2, max: 1, step: 0.05, defaultValue: 1 },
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top';

function drawHat(pen: Pen, hat: Hat, color: string, front: boolean) {
  const { look } = pen;
  const dome = (low = -0.42, high = -1.5) => (c: Ctx) => {
    c.moveTo(-1.06, low);
    c.bezierCurveTo(-1.1, high, 1.08, high, 1.04, low - 0.06);
    c.quadraticCurveTo(0, low - 0.22, -1.06, low);
  };
  if (hat === 'cap') {
    pen.form(color, dome());
    pen.form(deep(look, color, 0.2), (c) => {
      if (front) {
        c.moveTo(-0.7, -0.56);
        c.quadraticCurveTo(0, -0.2, 0.7, -0.56);
        c.quadraticCurveTo(0, -0.82, -0.7, -0.56);
      } else {
        c.moveTo(0.3, -0.58);
        c.quadraticCurveTo(1.1, -0.72, 1.62, -0.36);
        c.quadraticCurveTo(1, -0.4, 0.3, -0.4);
      }
      c.closePath();
    });
  } else if (hat === 'bobble') {
    pen.form(color, dome(-0.4, -1.7));
    pen.limb(light(look, color, 0.4), [[-1.02, -0.46], [0, -0.62], [1, -0.5]], [0.17, 0.17, 0.17]);
    pen.ball(light(look, color, 0.5), 0, -1.5, 0.3);
  } else if (hat === 'straw') {
    pen.ball(color, 0, -0.55, 1.75, 0.36, front ? 0 : -0.06);
    pen.form(color, (c) => {
      c.moveTo(-0.86, -0.6);
      c.bezierCurveTo(-0.84, -1.6, 0.8, -1.6, 0.84, -0.64);
      c.quadraticCurveTo(0, -0.42, -0.86, -0.6);
    });
    pen.stroke(distinct(color, [near(look, 4, 0.42), look.ink, look.pale], 80), 0.16, (c) => {
      c.moveTo(-0.84, -0.72);
      c.quadraticCurveTo(0, -0.52, 0.82, -0.74);
    });
  } else if (hat === 'top') {
    pen.box(color, -0.72, -1.75, 1.44, 1.15, [0.12, 0.12, 0, 0]);
    pen.box(color, -1.3, -0.74, 2.6, 0.2, 0.1);
    pen.flat(distinct(color, [near(look, 4, 0.42), look.pale], 80), -0.7, -0.98, 1.4, 0.22);
  } else if (hat === 'baker') {
    for (const [x, y, r] of [[-0.62, -1.42, 0.52], [0.6, -1.42, 0.5], [0, -1.66, 0.6]]) pen.ball(color, x, y, r);
    pen.box(color, -0.82, -1.36, 1.64, 0.88, 0.1);
    pen.flat(color, -0.7, -1.5, 1.4, 0.4);
    for (const x of [-0.36, 0.02, 0.4]) pen.line(deep(look, color, 0.22), 0.05, [x, -1.24], [x + 0.02, -0.82]);
  } else if (hat === 'scarf' || hat === 'veil') {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.02 : 0.8, -0.36);
      c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
      c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
      c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
    });
    if (hat === 'scarf') pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
  } else if (hat === 'turban') {
    pen.blob(color, [[-1.12, -0.36], [-1.2, -1], [-0.5, -1.55], [0.4, -1.56], [1.12, -1.04], [1.06, -0.42], [0.1, -0.62]]);
    for (const k of [0, 1, 2]) pen.curve(deep(look, color, 0.35), 0.06, [[-1.05 + k * 0.26, -0.52 - k * 0.32], [-0.1 + k * 0.16, -0.74 - k * 0.3], [1 - k * 0.06, -0.66 - k * 0.3]]);
  } else if (hat === 'helmet') {
    pen.form(color, dome(-0.3, -1.62));
    pen.line(light(look, color, 0.5), 0.12, [-0.4, -1.1], [0.36, -1.12]);
  } else if (hat === 'band') pen.stroke(color, 0.24, (c) => {
    c.moveTo(-0.98, -0.36);
    c.quadraticCurveTo(0, -0.74, 0.94, -0.42);
  });
  else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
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

/** Bold ornament over an area, for cloth, shells and tiles. Clip first. */
function ornament(pen: Pen, kind: number, color: string, second: string, [x0, y0, x1, y1]: readonly [number, number, number, number], step: number) {
  const gap = Math.max(step, 3.2 / pen.pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / gap), Math.ceil((y1 - y0) / gap)];
  const way = wrap(kind, 8);
  if (way === 0) for (let i = 0; i <= rows; i++) pen.flat(i % 4 === 2 ? second : color, x0, y0 + i * gap, x1 - x0, gap * 0.45);
  else if (way === 1) for (let i = 0; i <= cols; i++) pen.flat(i % 4 === 2 ? second : color, x0 + i * gap, y0, gap * 0.45, y1 - y0);
  else if (way === 3) for (let j = 0; j <= rows; j++) pen.stroke(j % 2 ? color : second, gap * 0.3, (c) => {
    for (let i = 0; i <= cols * 2; i++) c.lineTo(x0 + i * gap * 0.5, y0 + (j + (i % 2 ? 0 : 0.5)) * gap);
  });
  else for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
    const [x, y] = [x0 + (i + (j % 2 ? 0.5 : 0)) * gap, y0 + (j + 0.3) * gap];
    const tone = (i + j) % 3 ? color : second;
    if (way === 2) pen.disc(tone, x, y, gap * 0.27);
    else if (way === 4) { if ((i + j) % 2) pen.flat(color, x0 + i * gap, y0 + j * gap, gap, gap); }
    else if (way === 5) pen.facet(tone, [x, y - gap * 0.42], [x + gap * 0.32, y], [x, y + gap * 0.42], [x - gap * 0.32, y]);
    else if (way === 6) {
      for (let k = 0; k < 5; k++) pen.disc(color, ...polar(gap * 0.22, (k / 5) * TAU - 1.57, x, y), gap * 0.13);
      pen.disc(second, x, y, gap * 0.11);
    } else {
      pen.arc(color, gap * 0.13, x, y, gap * 0.42, 0, Math.PI);
      pen.arc(second, gap * 0.1, x, y, gap * 0.18, 0, Math.PI);
    }
  }
}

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

interface Box {
  look: Look;
  metal: string;
  dark: string;
  wood: string;
  gold: string;
  red: string;
  thread: string;
  lining: string;
  brights: readonly string[];
}

// ── Travellers. They stand on y = 0. ─────────

/** A button with a face; its holes are the eyes */
function button(pen: Pen, { look }: Box, x: number, y: number, r: number, color: string, feel: Feel, hat: Hat = 'none', hatColor = color) {
  pen.at(x, y - r, r, (p) => {
    p.ball(color, 0, 0, 1);
    p.arc(light(look, color, 0.4), 0.1, 0, 0, 0.8, 0, TAU);
    p.at(0, 0.04, 0.72, (q) => drawFace(q, color, feel));
    if (hat !== 'none') p.at(0, -0.12, 0.86, (q) => drawHat(q, hat, hatColor, true));
  }, 0, false, 0.11);
}
/** A reel of thread, upright, about 1.6 of its radius high */
function reel(pen: Pen, box: Box, x: number, y: number, r: number, color: string, feel?: Feel) {
  pen.at(x, y, r, (p) => {
    p.box(color, -0.72, -1.76, 1.44, 1.5, 0.12);
    if (p.pixel > 16) for (let i = 0; i < 5; i++) p.line(deep(p.look, color, 0.25), 0.05, [-0.7, -1.5 + i * 0.28], [0.7, -1.56 + i * 0.28]);
    for (const s of [0, 1]) p.box(box.wood, -0.95, s ? -0.3 : -2.02, 1.9, 0.3, 0.1);
    if (feel) {
      p.disc(light(p.look, color, 0.3), 0, -1.02, 0.62, 0.52);
      p.at(0, -1.02, 0.58, (q) => drawFace(q, light(p.look, color, 0.3), feel));
    }
  }, 0, false, 0.1);
}
function thimble(pen: Pen, box: Box, x: number, y: number, r: number, feel: Feel) {
  pen.at(x, y, r, (p) => {
    p.form(box.metal, (c) => {
      c.moveTo(-0.85, 0);
      c.lineTo(-0.62, -1.4);
      c.quadraticCurveTo(0, -2.1, 0.62, -1.4);
      c.lineTo(0.85, 0);
      c.closePath();
    });
    for (const [a, b] of [[-0.3, -1.5], [0, -1.64], [0.3, -1.5], [-0.14, -1.32], [0.16, -1.32]]) p.disc(deep(p.look, box.metal, 0.4), a, b, 0.07);
    p.box(box.gold, -0.92, -0.24, 1.84, 0.24, 0.1);
    p.at(0, -0.76, 0.54, (q) => drawFace(q, box.metal, feel));
  }, 0, false, 0.1);
}
function traveller(pen: Pen, box: Box, k: number, x: number, y: number, r: number) {
  const color = box.brights[wrap(k, box.brights.length)];
  const feel = (['smile', 'laugh', 'open', 'shut', 'puzzled', 'proud', 'sleep'] as const)[wrap(k * 3, 7)];
  const what = wrap(k, 5);
  if (what === 1) reel(pen, box, x, y, r * 0.86, color, feel);
  else if (what === 3) thimble(pen, box, x, y, r * 0.9, feel);
  else button(pen, box, x, y, r, color, feel, (['cap', 'none', 'straw', 'bow', 'top'] as const)[wrap(k * 2, 5)], box.brights[wrap(k + 2, box.brights.length)]);
}
function pin(pen: Pen, box: Box, x: number, high: number, color: string, r = 0.09) {
  pen.line(deep(pen.look, box.metal, 0.6), 0.05, [x, 0.04], [x, -high]);
  pen.line(box.metal, 0.026, [x, 0.04], [x, -high]);
  pen.ball(color, x, -high, r);
  pen.disc(light(pen.look, color, 0.6), x - r * 0.3, -high - r * 0.3, r * 0.26);
}

// ── Rolling stock, on a track at y = 0, to the right ─────────

function engine(pen: Pen, box: Box, driver: number, full: boolean) {
  const { look } = pen;
  const { metal } = box;
  // The puller is the chimney, cotton wool the smoke
  for (const [x, y, r] of [[-0.3, -0.98, 0.1], [-0.48, -1.1, 0.13], [-0.7, -1.16, 0.15]]) pen.ball(look.pale, x, y, r);
  pen.form(metal, (c) => {
    c.roundRect(-0.27, -0.86, 0.2, 0.56, 0.08);
    c.roundRect(-0.22, -0.78, 0.1, 0.16, 0.05);
  });
  if (full) button(pen, box, 0.16, -0.24, 0.24, box.brights[wrap(driver, box.brights.length)], 'proud', 'cap', box.red);
  // Seen from above, with two mouths for the two rows of teeth
  const body: Dot[] = [[-0.62, 0], [-0.54, -0.2], [-0.12, -0.27], [0.36, -0.42], [0.62, -0.34], [0.62, -0.12], [0.44, 0], [0.62, 0.12], [0.62, 0.34], [0.36, 0.42], [-0.12, 0.27], [-0.54, 0.2]];
  pen.blob(metal, body);
  pen.clip((c) => traceSmooth(c, body), () => pen.curve(deep(look, metal, 0.26), 0.12, [[-0.6, 0.2], [-0.1, 0.26], [0.36, 0.41], [0.66, 0.36]]));
  pen.curve(light(look, metal, 0.7), 0.045, [[-0.44, -0.13], [-0.1, -0.19], [0.36, -0.33]]);
  // The puller lies on its back
  pen.form(box.gold, (c) => {
    c.roundRect(-0.5, -0.1, 0.62, 0.2, 0.09);
    c.roundRect(-0.42, -0.045, 0.3, 0.09, 0.045);
  });
  pen.flat(deep(look, metal, 0.3), -0.42, -0.045, 0.3, 0.09, 0.045);
  pen.box(metal, 0.04, -0.13, 0.12, 0.26, 0.05);
}
function wagon(pen: Pen, box: Box, kind: number, color: string, rider: number, full: boolean) {
  const { look } = pen;
  pen.line(box.dark, 0.05, [0.4, -0.06], [0.66, -0.06]);
  const riders = (y: number) => {
    if (full) for (const [i, x] of [-0.2, 0.2].entries()) traveller(pen, box, rider + i * 2, x, y, 0.21);
  };
  if (kind === 0) {
    // A reel on its side
    riders(-0.4);
    pen.box(color, -0.32, -0.46, 0.64, 0.42, 0.06);
    for (let i = 0; i < 5; i++) pen.line(deep(look, color, 0.3), 0.02, [-0.24 + i * 0.12, -0.44], [-0.2 + i * 0.12, -0.07]);
    for (const s of [-1, 1]) pen.box(box.wood, s * 0.36 - 0.05, -0.53, 0.1, 0.55, 0.03);
  } else if (kind === 1) {
    // Half a pin cushion
    riders(-0.34);
    pen.form(color, (c) => {
      c.moveTo(-0.42, -0.42);
      c.bezierCurveTo(-0.44, 0.06, 0.44, 0.06, 0.42, -0.42);
      c.closePath();
    });
    for (const x of [-0.2, 0, 0.2]) pen.line(light(look, color, 0.5), 0.026, [x * 1.4, -0.4], [x * 0.7, -0.05]);
  } else {
    // A matchbox
    riders(-0.36);
    pen.box(color, -0.42, -0.42, 0.84, 0.38, 0.03);
    pen.flat(look.pale, -0.34, -0.35, 0.68, 0.23, 0.02);
    pen.poly(box.red, starDots(0, -0.23, 0.11), 0.012);
  }
  for (const x of [-0.24, 0.24]) {
    pen.ball(box.dark, x, 0.03, 0.12);
    pen.disc(box.gold, x, 0.03, 0.05);
  }
}

// ── Beside the line, on y = 0 ─────────

const HALTS: readonly ((pen: Pen, box: Box, k: number, full: boolean) => void)[] = [
  // A station from three bobbins
  (pen, box, k, full) => {
    pen.box(box.wood, -0.86, -0.12, 1.72, 0.14, 0.04);
    for (const s of [-1, 1]) reel(pen, box, s * 0.6, -0.12, 0.3, box.brights[wrap(k + s + 1, box.brights.length)]);
    pen.poly(box.red, [[-0.98, -0.72], [0, -1.16], [0.98, -0.72]]);
    pen.ball(pen.look.pale, 0, -0.88, 0.13);
    pen.line(pen.look.ink, 0.026, [0, -0.96], [0, -0.88], [0.06, -0.86]);
    if (full) {
      button(pen, box, -0.12, -0.12, 0.22, box.brights[wrap(k + 3, box.brights.length)], 'sleep', 'top', pen.look.ink);
      pen.box(box.gold, 0.16, -0.3, 0.2, 0.17, 0.03);
      pen.arc(box.dark, 0.026, 0.26, -0.3, 0.05, Math.PI, TAU);
    }
  },
  // The needle bridge is out again
  (pen, box, k, full) => {
    for (const s of [-1, 1]) reel(pen, box, s * 0.62, 0.02, 0.25, box.brights[wrap(k + (s > 0 ? 1 : 4), box.brights.length)]);
    for (const [turn, x] of [[-0.62, -0.62], [-2.52, 0.62]] as const) pen.at(x, -0.48, 1, (p) => {
      p.limb(box.metal, [[-0.1, 0], [0.5, 0], [0.96, 0]], [0.055, 0.04, 0.008]);
      p.limb(box.dark, [[-0.02, 0], [0.12, 0]], [0.016, 0.016], 0);
    }, turn);
    pen.curve(box.red, 0.045, [[-0.62, -0.5], [-0.3, -0.24], [0, -0.32], [0.3, -0.24], [0.62, -0.5]]);
    if (full) {
      button(pen, box, -0.12, 0.02, 0.17, box.brights[wrap(k + 2, box.brights.length)], 'puzzled', 'helmet', box.gold);
      pen.line(box.wood, 0.034, [0.2, 0], [0.2, -0.28]);
      pen.poly(box.gold, [[0.2, -0.54], [0.36, -0.38], [0.2, -0.22], [0.04, -0.38]]);
      pen.line(box.dark, 0.04, [0.2, -0.45], [0.2, -0.38]);
    }
  },
  // Pins for signals, and somebody who believes in them
  (pen, box, k, full) => {
    pin(pen, box, -0.5, 0.96, box.red, 0.13);
    pin(pen, box, -0.18, 0.7, box.gold, 0.11);
    pin(pen, box, 0.6, 0.84, box.brights[wrap(k, box.brights.length)], 0.12);
    if (full) {
      thimble(pen, box, 0.22, 0.02, 0.27, 'cross');
      pen.limb(box.metal, [[0.4, -0.24], [0.56, -0.42]], [0.03, 0.026]);
      pen.line(box.wood, 0.026, [0.54, -0.34], [0.62, -0.62]);
      pen.poly(box.red, [[0.62, -0.62], [0.9, -0.54], [0.66, -0.4]]);
    }
  },
  // Two lines have got caught in the lining
  (pen, box, k, full) => {
    const bunch: Dot[] = [[-0.66, 0.1], [-0.56, -0.3], [-0.26, -0.24], [-0.1, -0.5], [0.16, -0.26], [0.46, -0.4], [0.62, 0.06], [0.4, 0.3], [0, 0.2], [-0.36, 0.34]];
    pen.blob(box.lining, bunch);
    for (const [a, b] of [[[-0.4, -0.2], [-0.1, 0.08]], [[-0.06, -0.36], [0.02, 0.04]], [[0.36, -0.28], [0.1, 0.1]], [[-0.3, 0.22], [-0.06, 0.1]]] as [Dot, Dot][]) pen.line(deep(pen.look, box.lining, 0.4), 0.036, a, b);
    if (full) {
      button(pen, box, -0.84, 0.04, 0.2, box.brights[wrap(k, box.brights.length)], 'cross', 'helmet', box.gold);
      pen.limb(box.brights[wrap(k, box.brights.length)], [[-0.66, -0.12], [-0.46, -0.16]], [0.034, 0.03]);
      reel(pen, box, 0.88, 0.06, 0.22, box.brights[wrap(k + 2, box.brights.length)], 'open');
      pen.limb(box.wood, [[0.7, -0.14], [0.5, -0.2]], [0.034, 0.03]);
    }
  },
];

/** What grows on the cloth */
function growth(pen: Pen, box: Box, kind: number, color: string, k: number) {
  if (kind === 0) {
    // A button tree
    pen.limb(box.wood, [[0, 0.02], [0, -0.42]], [0.05, 0.036]);
    pen.ball(color, 0, -0.54, 0.25);
    pen.arc(light(pen.look, color, 0.4), 0.03, 0, -0.54, 0.19, 0, TAU);
    for (const [x, y] of [[-0.06, -0.6], [0.06, -0.6], [-0.06, -0.48], [0.06, -0.48]]) pen.disc(deep(pen.look, color, 0.6), x, y, 0.028);
  } else if (kind === 1) {
    // A pin cushion for a hill
    pen.form(color, (c) => {
      c.moveTo(-0.44, 0.02);
      c.bezierCurveTo(-0.5, -0.5, 0.5, -0.5, 0.44, 0.02);
      c.closePath();
    });
    for (const x of [-0.2, 0, 0.2]) pen.curve(deep(pen.look, color, 0.3), 0.024, [[x * 1.5, 0], [x * 1.4, -0.2], [0, -0.36]]);
    for (const [i, x] of [-0.22, 0.04, 0.26].entries()) pen.at(x, -0.3, 0.7, (p) => pin(p, box, 0, 0.3 - Math.abs(i - 1) * 0.06, box.brights[wrap(k + i, box.brights.length)]), (i - 1) * 0.36);
  } else for (const x of [-0.24, 0.02, 0.26]) {
    // Tufts of thread
    for (const s of [-1, 0, 1]) pen.line(color, 0.05, [x, 0], [x + s * 0.07, -0.17 + Math.abs(s) * 0.04]);
  }
}

const BAND = 1.14;
const LINE = 7.4;
const TOOTH = 0.13;

// scheme-mode: semantic — cloth in tints of all foreground colours, metal and pale thread for the lines
export const zipAndThreadRailway: PatternGenerator = {
  name: 'zip-and-thread-railway',
  displayName: 'Zip and Thread Railway',
  description:
    'The zip is the railway and its slider is the engine: a button waits at the bobbin station, the needle bridge is out again, pins work as signals, and two lines have got caught in the lining.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const trackSize = getParam(options, paramDefs, 'trackSize');
    const clothDesigns = getParam(options, paramDefs, 'clothDesigns');
    const passengers = getParam(options, paramDefs, 'passengers');
    const { pen, hx, hy, see, look, tone } = openStage(ctx, options, colors, getParam(options, paramDefs, 'granularity'), 0.175 * trackSize, 32, 0.022);
    const { ink, pale, night } = look;
    const [slideX, slideY, order, wave, bend] = rolls(forkRand(rand), 5);
    const place = forkPlaces(rand);
    const patchAt = forkPlaces(rand);
    const haltDeck = deckOf(rand, HALTS.length);
    const clothDeck = deckOf(rand, 9);

    const box: Box = {
      look,
      metal: lerpColor(pale, tone(214, 0.6, 0.5), 0.36),
      dark: lerpColor(ink, pale, 0.12),
      wood: tone(30, 0.6, 0.56),
      gold: tone(46, 0.78, 0.86),
      red: tone(6, 0.5, 0.3),
      thread: lerpColor(pale, tone(46, 0.86, 0.9), 0.3),
      lining: tone(345, 0.7, 0.76),
      brights: [tone(6, 0.55, 0.44), tone(46, 0.8, 0.86), tone(200, 0.55, 0.34), tone(300, 0.5, 0.6), tone(150, 0.52, 0.3), tone(24, 0.68, 0.74), tone(345, 0.74, 0.9)],
    };
    const hues = [150, 44, 205, 20, 300, 345, 95];
    const cloths = hues.map((hue, i) => (night ? lerpColor(ink, tone(hue, 0.5, 0.3 + (i % 3) * 0.12), 0.62) : lerpColor(tone(hue, 0.76, 0.6 + (i % 3) * 0.12), pale, 0.32)));

    const amp = 0.2 + 0.16 * bend;
    const offY = (slideY - 0.5) * BAND * 2;
    const offX = (slideX - 0.5) * LINE;
    const line = (k: number, x: number) => offY + k * BAND + Math.sin(x * 0.62 + wave * TAU + k * 0.55) * amp + Math.sin(x * 0.27 + k * 0.4) * amp * 0.8;
    const slope = (k: number, x: number) => Math.atan((line(k, x + 0.05) - line(k, x - 0.05)) / 0.1);
    const run = (k: number, from: number, to: number, shift = 0): Dot[] => {
      const steps = Math.max(2, Math.ceil((to - from) / 0.24));
      return Array.from({ length: steps + 1 }, (_, i) => {
        const x = mix(from, to, i / steps);
        return [x, line(k, x) + shift];
      });
    };
    const start = Math.floor(order * 72);
    const rows = repeats(offY, BAND, hy, BAND + 1.3);

    // ── Cloth ─────────
    const wide = 2.1;
    for (const row of rows) for (const col of repeats(offX, wide, hx, wide + 1)) {
      const own = rolls(patchAt(row, col), 8);
      const next = rolls(patchAt(row, col + 1), 8);
      const lean = (roll: number) => (roll - 0.5) * 0.9;
      const [x0, x1] = [offX + col * wide + lean(own[0]), offX + (col + 1) * wide + lean(next[0])];
      const mid = (x0 + x1) / 2;
      if (!see(mid, line(row, mid) + BAND / 2, 1.9)) continue;
      const [b0, b1] = [x0 + lean(own[1]) * 0.8, x1 + lean(next[1]) * 0.8];
      const tint = wrap(start + col * 2 + row * 3, hues.length);
      const base = cloths[tint];
      const mark = night ? lerpColor(base, tone(hues[tint], 0.72, 0.7), 0.42) : lerpColor(base, tone(hues[tint], 0.5, 0.34), 0.42);
      const edge = [...run(row, x0, x1), ...run(row + 1, b0, b1).reverse()];
      const outline = (c: Ctx) => {
        for (const point of edge) c.lineTo(...point);
        c.closePath();
      };
      pen.form(base, outline, 0);
      pen.clip(outline, () => {
        const kind = dealt(clothDeck.filter((k) => k < clothDesigns), start + col + row * 2);
        pen.at(mid, line(row, mid) + BAND / 2, 1, (p) => {
          const span2 = [-1.75, -1.3, 1.75, 1.3] as const;
          if (kind === 8) {
            // Tartan
            for (const s of [0, 1]) for (let i = -4; i < 5; i++) {
              const at = i * 0.42;
              if (s) p.flat(withAlpha(mark, 0.6), at, -1.6, 0.16, 3.2);
              else p.flat(withAlpha(mark, 0.6), -1.8, at, 3.6, 0.16);
              if (s) p.flat(light(look, base, 0.5), at + 0.24, -1.6, 0.03, 3.2);
              else p.flat(light(look, base, 0.5), -1.8, at + 0.24, 3.6, 0.03);
            }
          } else ornament(p, kind, mark, lerpColor(mark, base, 0.45), span2, 0.26);
        }, (own[2] - 0.5) * 0.7);
      });
      // Cross stitches hold the patches together
      const seam = distinct(base, [box.thread, ink], 60);
      for (let i = 0; i < 6; i++) {
        const t = (i + 0.5) / 6;
        const [x, y] = [mix(x0, b0, t), mix(line(row, x0), line(row + 1, b0), t)];
        for (const s of [-1, 1]) pen.line(seam, 0.03, [x - 0.06, y - s * 0.05], [x + 0.06, y + s * 0.05]);
      }
      // Trees and hills stand on the lower edge of the patch
      const x = mix(b0, b1, 0.3 + own[3] * 0.4);
      const y = line(row + 1, x);
      if (own[4] < 0.85 && wrap(row, 2) === 0) pen.at(x, y - 0.1, 0.9, (p) => growth(p, box, Math.floor(own[5] * 3), distinct(base, [box.brights[Math.floor(own[6] * 7)], ...box.brights], 70), Math.floor(own[7] * 7)));
    }

    // ── Lines: a zip and a thread road in turns ─────────
    for (const row of rows) {
      const [from, to] = [-hx - 0.4, hx + 0.4];
      if (wrap(row, 2) !== 0) {
        const road = run(row, from, to);
        pen.curve(deep(look, box.thread, 0.6), 0.2, road);
        pen.curve(box.thread, 0.15, road);
        pen.stroke(deep(look, box.thread, 0.3), 0.026, (c) => {
          for (const i of repeats(offX, 0.17, hx, 0.3)) {
            const x = offX + i * 0.17;
            c.moveTo(x - 0.05, line(row, x) - 0.06);
            c.lineTo(x + 0.05, line(row, x) + 0.06);
          }
        });
        for (const i of repeats(offX, 3.4, hx, 1)) {
          const own = rolls(place(row, i, 1), 4);
          const x = offX + (i + own[0] * 0.6) * 3.4;
          if (own[1] < passengers) pen.at(x, line(row, x) - 0.05, 1, (p) => traveller(p, box, Math.floor(own[2] * 35), 0, 0, 0.22), slope(row, x) + (own[3] - 0.5) * 0.3);
        }
        continue;
      }
      const shift = offX + wrap(row / 2, 2) * LINE * 0.5 + (wrap(row, 3) - 1) * 0.5;
      const trains = repeats(shift, LINE, hx, LINE);
      // Ahead of the engine the zip is still open
      const gap = (x: number) => {
        const t = (x - shift - 0.3) / 1.7;
        const u = t - Math.floor(t / (LINE / 1.7)) * (LINE / 1.7);
        return u < 1 ? Math.sin(u * Math.PI) ** 0.8 * 0.17 : 0;
      };
      for (const col of trains) {
        const x0 = shift + col * LINE + 0.3;
        const spots = Array.from({ length: 13 }, (_, i) => x0 + (i / 12) * 1.7);
        pen.form(box.lining, (c) => {
          for (const x of spots) c.lineTo(x, line(row, x) - gap(x) - 0.03);
          for (const x of [...spots].reverse()) c.lineTo(x, line(row, x) + gap(x) + 0.03);
          c.closePath();
        }, 0);
        for (const x of spots.slice(2, -2)) pen.disc(light(look, box.lining, 0.5), x, line(row, x), 0.025);
      }
      const tape = box.brights[wrap(start + row, 7)];
      const cut = run(row, from, to).map(([x]) => x);
      for (const s of [-1, 1]) {
        const edge = cut.map((x): Dot => [x, line(row, x) + s * (gap(x) + 0.13)]);
        pen.curve(deep(look, tape, 0.6), 0.25, edge);
        pen.curve(deep(look, tape, 0.12), 0.21, edge);
      }
      const teeth = (color: string, more: number) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        for (const i of repeats(offX, TOOTH / 2, hx, 0.3)) {
          const x = offX + (i * TOOTH) / 2;
          const s = wrap(i, 2) ? 1 : -1;
          const y = line(row, x) + s * (gap(x) + 0.028);
          ctx.rect(x - 0.034 - more, y - 0.062 - more, 0.068 + more * 2, 0.124 + more * 2);
        }
        ctx.fill();
      };
      teeth(box.dark, 0.016);
      teeth(box.metal, 0);

      for (const col of trains) {
        const own = rolls(place(row, col), 12);
        const x = shift + col * LINE;
        const halt = x + 3.12;
        if (see(halt, line(row, halt) - 0.5, 1.3)) {
          const which = dealt(haltDeck, start + col + row * 2);
          pen.at(halt, line(row, halt) - (which === 3 ? 0 : 0.17), 1, (p) => HALTS[which](p, box, Math.floor(own[0] * 7), own[1] < passengers), slope(row, halt) * 0.8);
        }
        if (!see(x - 0.8, line(row, x) - 0.3, 2.2)) continue;
        for (const k of [2, 1, 0]) {
          const at = x - 0.92 - k * 0.92;
          pen.at(at, line(row, at) - 0.03, 1, (p) => wagon(p, box, wrap(Math.floor(own[2] * 3) + k, 3), box.brights[wrap(Math.floor(own[3] * 7) + k * 2, 7)], Math.floor(own[4 + k] * 35), own[7 + k] < passengers), slope(row, at));
        }
        pen.at(x, line(row, x), 1, (p) => engine(p, box, Math.floor(own[10] * 7), own[11] < passengers + 0.1), slope(row, x));
      }
    }
    ctx.restore();
  },
};
