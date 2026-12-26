import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'podSize', label: 'Pod Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'peaCount', label: 'Pea Count', min: 3, max: 6, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'sleepers', label: 'Sleepers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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

/** Bold cloth inside a circle or outline that is already the path of a clip */
function draped(pen: Pen, trace: (ctx: Ctx) => void, base: string, kind: number, color: string, second: string, box: readonly [number, number, number, number], step: number, rim?: number) {
  pen.form(base, trace, rim);
  pen.clip(trace, () => ornament(pen, kind, color, second, box, step));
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

interface Den {
  look: Look;
  shell: string;
  inside: string;
  rim: string;
  peas: readonly string[];
  cloths: readonly string[];
  bean: string;
  red: string;
  gold: string;
  glow: string;
  wood: string;
  dark: string;
  leaf: string;
}

interface Sleeper {
  r: number;
  color: string;
  cloth: number;
  cap: number;
  design: number;
  asleep: boolean;
  /** Looks to the left or right */
  look2?: number;
  feel?: Feel;
  noBlanket?: boolean;
  noCap?: boolean;
  tip?: number;
}

function nightCap(pen: Pen, den: Den, color: string, tip: number, r: number) {
  const second = distinct(color, [den.look.pale, den.look.ink], 120);
  pen.at(0, 0, r, (p) => {
    const cone = (c: Ctx) => {
      c.moveTo(-0.78, -0.56);
      c.quadraticCurveTo(-0.5 * tip, -1.5, 0.5 * tip, -1.52);
      c.quadraticCurveTo(1.28 * tip, -1.4, 1.36 * tip, -0.86);
      c.quadraticCurveTo(1.0 * tip, -1.1, 0.78, -0.56);
      c.quadraticCurveTo(0, -0.86, -0.78, -0.56);
      c.closePath();
    };
    p.form(color, cone);
    p.clip(cone, () => {
      for (const x of [-0.5, 0.1, 0.7]) p.line(second, 0.17, [x, -1.8], [x * 0.7, -0.4]);
    });
    p.limb(second, [[-0.8, -0.54], [0, -0.82], [0.8, -0.54]], [0.13, 0.13, 0.13]);
    p.ball(second, 1.38 * tip, -0.8, 0.2);
  }, 0, false, pen.rim / r);
}

/** A pea around (0, 0) with its blanket pulled up */
function pea(pen: Pen, den: Den, { r, color, cloth, cap, design, asleep, look2 = 0, feel, noBlanket = false, noCap = false, tip = 1 }: Sleeper) {
  pen.ball(color, 0, 0, r);
  pen.at(0, -r * 0.1, r * 0.66, (f) => drawFace(f, color, feel ?? (asleep ? 'sleep' : 'open'), den.red, look2));
  if (!noCap) nightCap(pen, den, den.cloths[wrap(cap, den.cloths.length)], tip, r);
  if (noBlanket) return;
  const base = den.cloths[wrap(cloth, den.cloths.length)];
  const second = distinct(base, [den.look.pale, den.look.ink], 130);
  const w = r * 1.1;
  draped(pen, (c) => {
    c.moveTo(-w, r * 0.42);
    c.quadraticCurveTo(0, r * 0.24, w, r * 0.42);
    c.lineTo(w * 1.02, r * 2);
    c.lineTo(-w * 1.02, r * 2);
    c.closePath();
  }, base, design, second, den.cloths[wrap(cloth + 2, den.cloths.length)], [-w, r * 0.2, w, r * 2], Math.max(r * 0.42, 0.1));
  pen.limb(second, [[-w, r * 0.44], [0, r * 0.28], [w, r * 0.44]], [r * 0.13, r * 0.13, r * 0.13]);
  for (const s of [-1, 1]) pen.ball(color, s * r * 0.5, r * 0.36, r * 0.15);
}

const HALF = 1.16;
const sag = (x: number) => 0.2 * (1 - (x / HALF) ** 2);
const taper = (x: number) => Math.sqrt(Math.max(0, 1 - (x / HALF) ** 4));

const shellPart = (top: (x: number) => number, bottom: (x: number) => number) => (c: Ctx) => {
  const steps = 14;
  for (let i = 0; i <= steps; i++) {
    const x = mix(-HALF, HALF, i / steps);
    if (i) c.lineTo(x, top(x));
    else c.moveTo(x, top(x));
  }
  for (let i = steps; i >= 0; i--) {
    const x = mix(-HALF, HALF, i / steps);
    c.lineTo(x, bottom(x));
  }
  c.closePath();
};

const snore = (pen: Pen, color: string, x: number, y: number, s: number) => pen.line(color, s * 0.26, [x - s * 0.5, y - s * 0.5], [x + s * 0.5, y - s * 0.5], [x - s * 0.5, y + s * 0.5], [x + s * 0.5, y + s * 0.5]);

function ladybird(pen: Pen, den: Den) {
  const { red, dark, gold, glow, look } = den;
  pen.disc(glow, 0.36, -0.2, 0.25);
  for (const x of [-0.1, 0.02, 0.12]) pen.limb(dark, [[x, -0.08], [x + 0.02, 0.02]], [0.016, 0.014], 0);
  pen.ball(dark, 0.17, -0.17, 0.095);
  pen.form(red, (c) => {
    c.arc(0, -0.08, 0.19, Math.PI, TAU);
    c.closePath();
  });
  for (const [x, y] of [[-0.09, -0.14], [0.03, -0.2], [0.09, -0.12]]) pen.disc(dark, x, y, 0.032);
  pen.disc(look.pale, 0.2, -0.19, 0.028);
  pen.disc(look.pale, 0.13, -0.19, 0.024);
  pen.limb(dark, [[0.18, -0.12], [0.3, -0.16]], [0.018, 0.016], 0);
  pen.box(gold, 0.29, -0.25, 0.12, 0.14, 0.03);
  pen.arc(dark, 0.02, 0.35, -0.26, 0.05, Math.PI, TAU);
}

type Night = 'snore' | 'reader' | 'bean' | 'thief' | 'rounds' | 'torch' | 'faller';
const NIGHTS: readonly Night[] = ['snore', 'reader', 'bean', 'thief', 'rounds', 'torch', 'faller'];

function pod(pen: Pen, den: Den, night: Night, peas: number, sleepers: number, own: readonly number[]) {
  const { look, shell, inside, rim, cloths } = den;
  // The calyx and the tip
  pen.limb(rim, [[-HALF + 0.03, 0.02], [-HALF - 0.12, -0.08], [-HALF - 0.16, -0.22]], [0.06, 0.04, 0.03]);
  for (const a of [-0.6, 0.1, 0.8]) pen.limb(rim, [[-HALF + 0.02, 0.02], polar(0.2, a, -HALF + 0.02, 0.02)], [0.05, 0.02]);
  pen.limb(shell, [[HALF - 0.06, 0], [HALF + 0.12, -0.1]], [0.05, 0.012]);
  pen.form(inside, shellPart((x) => sag(x) - 0.4 * taper(x), (x) => sag(x) + 0.42 * taper(x)));
  const tilt = own[0] < 0.5 ? 1 : -1;
  // Beds by size
  const raw = Array.from({ length: peas }, (_, i) => 1 - (0.52 * i) / (peas - 1));
  const total = raw.reduce((a, b) => a + b, 0);
  const wide = 1.02;
  let x = -wide;
  const beds = raw.map((value, i) => {
    const r = Math.min((value / total) * wide, 0.335);
    x += (value / total) * wide;
    const at: Dot = [x * tilt, 0];
    x += (value / total) * wide;
    return { i, r, x: at[0] };
  });
  const cap0 = Math.floor(own[1] * 6);
  const plan = (i: number, r: number): Sleeper => ({
    r,
    color: den.peas[wrap(i + cap0, den.peas.length)],
    cloth: Math.floor(own[2] * 6) + i,
    cap: cap0 + i * 2 + 1,
    design: wrap(Math.floor(own[3] * 8) + i * 3, 8),
    asleep: own[5 + i] < sleepers,
    look2: own[5 + i] < 0.92 ? 0.4 : -0.4,
    tip: own[6 + i] < 0.5 ? 1 : -1,
  });
  const last = beds[beds.length - 1];
  // Nothing hangs out below the pod
  const room = shellPart((v) => sag(v) - 2, (v) => sag(v) + 0.44 * taper(v));
  const tuck = (i: number, r: number, px: number) => {
    const y = sag(px) - r * 0.42 - 0.03;
    const me = plan(i, r);
    if (night === 'bean' && i === 1) {
      pen.at(px, y - 0.02, r * 1.08, (p) => {
        p.blob(den.bean, [[-0.5, -1.05], [0.35, -1.12], [0.82, -0.6], [0.5, 0], [0.8, 0.7], [0.3, 1.3], [-0.6, 1.2], [-0.95, 0.2]]);
        p.at(-0.06, -0.42, 0.56, (f) => drawFace(f, den.bean, 'wink'));
      }, 0, false, pen.rim / r);
      const base = cloths[wrap(me.cloth, cloths.length)];
      draped(pen, (c) => c.rect(px - r * 1.05, y + r * 0.5, r * 2.1, r * 1.6), base, me.design, distinct(base, [look.pale, look.ink], 130), cloths[wrap(me.cloth + 2, cloths.length)], [px - r * 1.1, y + r * 0.4, px + r * 1.1, y + r * 2], r * 0.42);
      return;
    }
    if (night === 'thief') {
      if (i === last.i) {
        const heap = cloths[wrap(cap0, cloths.length)];
        pen.at(px, y - 0.12, 1, (p) => pea(p, den, { ...me, r: r * 1.05, noBlanket: true, feel: 'proud' }));
        for (const [k, w] of [1.9, 1.7, 1.5].entries()) {
          const cloth = k ? cloths[wrap(cap0 + k * 2, cloths.length)] : heap;
          draped(pen, (c) => c.roundRect(px - r * w, y - 0.02 + (2 - k) * 0.1, r * w * 2, 0.17, 0.08), cloth, wrap(me.design + k * 3, 8), distinct(cloth, [look.pale, look.ink], 130), cloths[wrap(cap0 + k + 3, cloths.length)], [px - r * w, y - 0.02 + (2 - k) * 0.1, px + r * w, y + 0.16 + (2 - k) * 0.1], 0.12);
        }
      } else {
        pen.at(px, y + 0.02, 1, (p) => pea(p, den, { ...me, noBlanket: true, feel: i % 2 ? 'puzzled' : 'cross', look2: tilt * 0.5 }));
        for (const s of [-1, 1]) pen.line(look.night ? look.pale : deep(look, den.shell, 0.5), 0.02, [px + s * r * 1.06, y - 0.06], [px + s * r * 1.14, y], [px + s * r * 1.06, y + 0.06]);
      }
      return;
    }
    if ((night === 'reader' || night === 'faller') && i === last.i) return;
    pen.at(px, y, 1, (p) => pea(p, den, night === 'snore' && i === 0 ? { ...me, asleep: true, feel: 'sleep' } : night === 'torch' && i === 1 ? { ...me, feel: 'laugh', noCap: true } : me));
    if (night === 'snore' && i === 0) {
      pen.ball(look.ink, px, y + r * 0.2, r * 0.17, r * 0.14, 0, 0);
      for (const [k, s] of [0.13, 0.18, 0.24].entries()) snore(pen, look.night ? look.pale : look.ink, px + tilt * (0.3 + k * 0.24), y - r * 1.2 - 0.02 - k * 0.09, s);
    }
    if (night === 'torch' && i === 1) {
      const book = cloths[wrap(me.cloth + 1, cloths.length)];
      pen.poly(den.glow, [[px, y + r * 0.7], [px - r * 1.2, y - r * 1.7], [px + r * 1.2, y - r * 1.7]], 0);
      pen.at(px, y, 1, (p) => pea(p, den, { ...me, feel: 'laugh', noCap: true }));
      pen.poly(book, [[px - r * 0.7, y + r * 0.5], [px, y + r * 0.66], [px + r * 0.7, y + r * 0.5], [px + r * 0.7, y + r * 1.2], [px, y + r * 1.34], [px - r * 0.7, y + r * 1.2]]);
      pen.line(look.pale, 0.03, [px, y + r * 0.7], [px, y + r * 1.3]);
    }
  };
  pen.clip(room, () => {
    for (const { i, r, x: px } of beds) tuck(i, r, px);
  });
  // The front half of the pod
  pen.form(shell, shellPart((v) => sag(v) + 0.15 * taper(v), (v) => sag(v) + 0.47 * taper(v)));
  const shine = light(look, shell, 0.3);
  pen.curve(shine, 0.035, Array.from({ length: 9 }, (_, i): Dot => {
    const v = mix(-0.86, 0.6, i / 8);
    return [v, sag(v) + 0.25 * taper(v)];
  }));
  for (const { x: px, r } of beds) pen.arc(deep(look, shell, 0.2), 0.026, px, sag(px) + 0.22, r * 0.7, 0.5, Math.PI - 0.5);

  if (night === 'reader') pen.at(last.x + tilt * 0.12, sag(last.x) - 0.26, 1, (p) => {
    const r = Math.max(last.r, 0.18);
    const me = { ...plan(last.i, r), noBlanket: true, feel: 'smile' as const, tip: tilt };
    pea(p, den, me);
    for (const s of [-1, 1]) p.limb(deep(look, me.color, 0.3), [[s * 0.07, r * 0.9], [s * 0.1, r + 0.14]], [0.026, 0.026], 0);
    const cover = cloths[wrap(me.cloth + 3, cloths.length)];
    p.poly(cover, [[-0.2, r * 0.36], [0, r * 0.5], [0.2, r * 0.36], [0.2, r * 0.36 + 0.2], [0, r * 0.5 + 0.2], [-0.2, r * 0.36 + 0.2]]);
    p.line(look.pale, 0.026, [0, r * 0.52], [0, r * 0.5 + 0.18]);
    for (const s of [-1, 1]) p.ball(me.color, s * 0.2, r * 0.36 + 0.11, 0.045);
  });
  if (night === 'faller') pen.at(last.x + tilt * 0.06, sag(last.x) + 0.42, 1, (p) => {
    const me = { ...plan(last.i, Math.max(last.r, 0.17)), noBlanket: true, feel: 'open' as const };
    pea(p, den, me);
    for (const s of [-1, 1]) {
      p.limb(deep(look, me.color, 0.3), [[s * me.r * 0.8, -0.04], [s * me.r * 1.2, -0.2], [s * me.r * 0.9, -0.34]], [0.03, 0.028, 0.026], 0);
      p.ball(me.color, s * me.r * 0.9, -0.34, 0.045);
    }
  });
  if (night === 'rounds') pen.at(tilt * -0.3, sag(-0.3) + 0.17, 0.95, (p) => ladybird(p, den), 0, tilt < 0);
}

const [WIDE, HIGH] = [2.5, 1.3];

// scheme-mode: semantic — pods and peas in steps of green, bed linen in the bright colours, lamps in gold
export const peaPodDormitory: PatternGenerator = {
  name: 'pea-pod-dormitory',
  displayName: 'Pea Pod Dormitory',
  description:
    'In the pea pods everybody has a bed by size, and the largest snores: one pea sits up to read, a bean has crept in, the smallest has the blankets of all, and a ladybird does the rounds with a lamp.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const podSize = getParam(options, paramDefs, 'podSize');
    const peaCount = Math.round(getParam(options, paramDefs, 'peaCount'));
    const sleepers = getParam(options, paramDefs, 'sleepers');
    const { pen, hx, hy, see, look, tone } = openStage(ctx, options, colors, getParam(options, paramDefs, 'granularity'), 0.25 * podSize, 60, 0.018);
    const { ink, pale, night } = look;
    const [slideX, slideY, order] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, NIGHTS.length);

    const green = tone(130, 0.5, 0.5);
    const fresh = tone(100, 0.66, 0.66);
    const den: Den = {
      look,
      shell: green,
      inside: night ? lerpColor(green, ink, 0.45) : lerpColor(green, pale, 0.62),
      rim: deep(look, green, 0.25),
      peas: [lerpColor(fresh, pale, 0.34), lerpColor(green, pale, 0.42), lerpColor(fresh, pale, 0.52)],
      cloths: [tone(4, 0.5, 0.42), tone(46, 0.76, 0.78), tone(208, 0.46, 0.38), tone(330, 0.62, 0.6), tone(22, 0.58, 0.56), tone(280, 0.48, 0.4)],
      bean: tone(12, 0.4, 0.32),
      red: tone(4, 0.5, 0.42),
      gold: tone(46, 0.8, 0.84),
      glow: night ? lerpColor(ink, tone(46, 0.8, 0.84), 0.62) : lerpColor(tone(46, 0.84, 0.86), pale, 0.4),
      wood: tone(26, 0.42, 0.36),
      dark: lerpColor(ink, pale, 0.08),
      leaf: night ? lerpColor(green, ink, 0.6) : lerpColor(green, pale, 0.34),
    };
    const ground = night ? lerpColor(ink, tone(210, 0.36, 0.36), 0.22) : lerpColor(tone(200, 0.86, 0.86), pale, 0.4);
    pen.flat(ground, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    const [offX, offY] = [(slideX - 0.5) * WIDE * 2, (slideY - 0.5) * HIGH];
    const rows = repeats(offY, HIGH, hy, HIGH);
    const columns = repeats(offX, WIDE, hx, WIDE * 0.7);
    // Leaves and curls between the pods
    for (const row of rows) for (const col of columns) {
      const [x, y] = [offX + (col + 0.5) * WIDE, offY + row * HIGH];
      const up = wrap(col, 2) ? 1 : -1;
      if (!see(x, y, 1)) continue;
      const own = rolls(place(row, col, 1), 3);
      const vein = night ? lerpColor(den.leaf, pale, 0.2) : lerpColor(den.leaf, pale, 0.45);
      for (const [turn, size] of [[-0.5, 0.62], [0.6, 0.5], [Math.PI + 0.3, 0.56], [Math.PI - 0.5, 0.5]]) pen.at(x, y + up * 0.38, size, (p) => {
        p.blob(den.leaf, [[0, 0], [0.4, -0.32], [0.9, -0.26], [1.24, 0], [0.9, 0.26], [0.4, 0.32]]);
        p.line(vein, 0.04, [0.1, 0], [1, 0]);
        for (const v of [0.4, 0.66]) p.line(vein, 0.03, [v + 0.16, -0.15], [v, 0], [v + 0.16, 0.15]);
      }, turn + (own[0] - 0.5) * 0.3);
      const curl = Array.from({ length: 16 }, (_, i): Dot => {
        const t = i / 15;
        return polar(0.24 * (1 - t * 0.85), t * 9 * (own[1] < 0.5 ? 1 : -1) - Math.PI / 2, x + (own[2] - 0.5) * 0.3, y - up * 0.5);
      });
      pen.curve(den.rim, 0.036, curl);
    }
    const start = Math.floor(order * 210);
    for (const row of rows) for (const col of columns) {
      const [x, y] = [offX + col * WIDE, offY + row * HIGH];
      if (!see(x, y, 1.6)) continue;
      const own = rolls(place(row, col), 13);
      const lean = (wrap(col, 2) ? 0.3 : -0.3) + (own[12] - 0.5) * 0.06;
      pen.at(x, y - 0.08, 1.02, (p) => pod(p, den, NIGHTS[dealt(deck, start + col + row * 3)], peaCount, sleepers, own), lean, false, 0.018);
    }
    ctx.restore();
  },
};
