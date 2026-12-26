import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boxSize', label: 'Box Size', min: 0.85, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lampColours', label: 'Lamp Colours', min: 2, max: 6, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'dancers', label: 'Dancers', min: 0.45, max: 1, step: 0.05, defaultValue: 1 },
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

// ── The plane ─────────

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

/** The bend of an arm or a leg that points out and down */
function bent(from: Dot, to: Dot, upper: number, lower: number, side: number, way?: number): Dot {
  if (way) return elbow(from, to, upper, lower, way);
  const [a, b] = [elbow(from, to, upper, lower, 1), elbow(from, to, upper, lower, -1)];
  return a[0] * side + a[1] * 0.8 > b[0] * side + b[1] * 0.8 ? a : b;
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

/** The things that most scenes need, in colours of the palette that differ from each other */
interface Paints {
  look: Look;
  white: string;
  line: string;
  red: string;
  blue: string;
  green: string;
  gold: string;
  pink: string;
  wood: string;
  /** Strong colours in turn, at least five */
  pool: readonly string[];
}

function paintsOf(look: Look): Paints {
  const { ink, pale, single, brights } = look;
  const flat = fewHues(look);
  const at = (hue: number, level: number, alone: number) => (single ? lerpColor(ink, pale, alone) : near(look, hue, flat ? alone : level));
  const pool = Array.from({ length: Math.max(6, brights.length) }, (_, i) => toned(look, brights[i % brights.length], [0.5, 0.68, 0.36, 0.6, 0.78, 0.44][i % 6]));
  return {
    look,
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    line: lerpColor(ink, single ? ink : near(look, 230, 0.2), 0.25),
    red: at(4, 0.44, 0.4),
    blue: at(215, 0.4, 0.3),
    green: at(140, 0.46, 0.52),
    gold: at(44, 0.7, 0.74),
    pink: at(350, 0.72, 0.82),
    wood: at(28, 0.42, 0.46),
    pool,
  };
}

/** Twelve bold ornaments for a disc with a radius of one. The ground is already there; clip first. */
function roundel(pen: Pen, kind: number, a: string, b: string, c: string) {
  const wedge = (from: number, to: number, r = 1.1): Dot[] => [[0, 0], polar(r, from), polar(r * 1.05, (from + to) / 2), polar(r, to)];
  const ring = (count: number, draw: (i: number, angle: number) => void) => {
    for (let i = 0; i < count; i++) draw(i, (i / count) * TAU - Math.PI / 2);
  };
  const way = wrap(kind, 12);
  if (way === 0) {
    pen.facet(a, ...starDots(0, 0, 0.94, 0.5, 8));
    pen.disc(b, 0, 0, 0.36);
    pen.disc(c, 0, 0, 0.16);
  } else if (way === 1) for (const [r, tone] of [[0.82, a], [0.6, c], [0.4, b], [0.18, c]] as const) pen.disc(tone, 0, 0, r);
  else if (way === 2) {
    ring(10, (i, angle) => i % 2 && pen.facet(a, ...wedge(angle, angle + TAU / 10)));
    pen.disc(b, 0, 0, 0.34);
  } else if (way === 3) {
    ring(7, (_, angle) => pen.disc(a, ...polar(0.52, angle), 0.38, 0.2, angle));
    pen.disc(b, 0, 0, 0.24);
  } else if (way === 4) for (let j = -2; j < 2; j++) for (let i = -2; i < 2; i++) pen.flat((i + j) % 2 ? a : c, i * 0.5, j * 0.5, 0.5, 0.5);
  else if (way === 5) {
    pen.facet(a, ...starDots(0, 0, 0.96, 0.76, 14));
    pen.facet(c, ...starDots(0, 0, 0.66, 0.7, 14));
    pen.disc(b, 0, 0, 0.32);
  } else if (way === 6) pen.stroke(a, 0.2, (g) => {
    for (let i = 0; i <= 60; i++) g.lineTo(...polar(0.05 + i * 0.0145, i * 0.27));
  });
  else if (way === 7) {
    for (let i = -2; i <= 2; i++) pen.facet(i % 2 ? b : a, [i * 0.42, -0.62 + Math.abs(i) * 0.1], [i * 0.42 + 0.21, 0], [i * 0.42, 0.62 - Math.abs(i) * 0.1], [i * 0.42 - 0.21, 0]);
  } else if (way === 8) {
    ring(8, (i, angle) => pen.disc(i % 2 ? a : b, ...polar(0.62, angle), 0.19));
    pen.disc(a, 0, 0, 0.27);
  } else if (way === 9) for (let i = -3; i < 4; i++) pen.line(i % 2 ? b : a, 0.17, ...Array.from({ length: 9 }, (_, k): Dot => [-1.2 + k * 0.3, i * 0.32 + (k % 2) * 0.2 - 0.1]));
  else if (way === 10) {
    ring(12, (i, angle) => pen.facet(i % 2 ? a : b, polar(0.46, angle - 0.2), polar(0.94, angle), polar(0.46, angle + 0.2)));
    pen.disc(a, 0, 0, 0.36);
    pen.disc(c, 0, 0, 0.2);
  } else {
    ring(9, (_, angle) => pen.arc(a, 0.13, ...polar(0.66, angle), 0.23, angle - 1.57, angle + 1.57));
    ring(5, (_, angle) => pen.disc(b, ...polar(0.24, angle), 0.15));
  }
}

// ── A jukebox is 1.5 wide and 2.1 tall, WIDE to the next, floor at y = 0 ─

const WIDE = 3.7;
const HIGH = 2.86;

interface Night {
  p: Paints;
  dark: string;
  lamps: readonly string[];
  chrome: string;
}

const arch = (half: number, foot: number, top: number) => (c: Ctx) => {
  c.moveTo(-half, foot);
  c.lineTo(-half, top + half);
  c.arc(0, top + half, half, Math.PI, 0);
  c.lineTo(half, foot);
  c.closePath();
};

function note(pen: Pen, color: string, two: boolean) {
  if (two) {
    for (const x of [-0.3, 0.34]) {
      pen.line(color, 0.13, [x + 0.17, 0.3], [x + 0.17, -0.5]);
      pen.ball(color, x, 0.34, 0.23, 0.18);
    }
    pen.poly(color, [[-0.19, -0.62], [0.57, -0.62], [0.57, -0.36], [-0.19, -0.36]]);
  } else {
    pen.line(color, 0.14, [0.2, 0.34], [0.2, -0.6]);
    pen.ball(color, -0.02, 0.38, 0.27, 0.2);
    pen.blob(color, [[0.15, -0.64], [0.48, -0.4], [0.5, -0.06], [0.38, -0.26], [0.16, -0.34]]);
  }
}

function record(pen: Pen, { p, dark }: Night, color: string, kind: number) {
  const { look, white } = p;
  const vinyl = distinct(dark, [lerpColor(look.ink, look.pale, 0.14), lerpColor(look.ink, look.pale, 0.34)], 22);
  pen.ball(vinyl, 0, 0, 1);
  for (const r of [0.86, 0.72, 0.58]) pen.arc(lerpColor(vinyl, look.pale, 0.3), 0.035, 0, 0, r, 0, TAU);
  for (const a of [0.5, Math.PI + 0.5]) pen.facet(withAlpha(white, 0.2), polar(0.42, a), polar(0.95, a - 0.16), polar(0.95, a + 0.16));
  pen.disc(color, 0, 0, 0.42);
  pen.clip((c) => c.arc(0, 0, 0.42, 0, TAU), () => pen.at(0, 0, 0.42, (l) => roundel(l, kind, white, deep(look, color, 0.4), white)));
  pen.disc(dark, 0, 0, 0.06);
}

function drawBox(pen: Pen, night: Night, n: number) {
  const { p, lamps, chrome, dark } = night;
  const { look, white, line, red, gold, wood } = p;
  const lamp = (k: number) => lamps[wrap(n + k, lamps.length)];
  // Feet and body
  for (const s of [-1, 1]) pen.box(chrome, s * 0.62 - 0.14, -0.12, 0.28, 0.13, 0.03);
  pen.form(distinct(dark, [wood, light(look, wood, 0.3)], 50), arch(0.86, -0.08, -2.16));
  // The bands of light, one in the other
  [lamp(0), lamp(1), lamp(2)].forEach((color, k) => {
    pen.form(color, arch(0.76 - k * 0.12, -0.14, -2.06 + k * 0.12));
    pen.stroke(light(look, color, 0.6), 0.024, arch(0.725 - k * 0.12, -0.14, -2.025 + k * 0.12));
  });
  // Bubbles go up in the outer tube
  for (const s of [-1, 1]) for (let i = 0; i < 9; i++) pen.disc(light(look, lamp(0), 0.75), s * (0.69 + (i % 2) * 0.03), -0.26 - i * 0.135 - (s > 0 ? 0.06 : 0), 0.024 + (i % 3) * 0.008);
  pen.form(chrome, arch(0.42, -0.14, -1.72));
  // The window with the records
  pen.form(lerpColor(dark, lamp(1), 0.3), arch(0.36, -1.02, -1.66));
  pen.clip(arch(0.36, -1.02, -1.66), () => {
    pen.disc(withAlpha(gold, 0.5), 0, -1.2, 0.34);
    pen.at(0, -1.2, 0.3, (r) => record(r, night, lamp(3), n + 2));
    pen.line(chrome, 0.045, [0.34, -1.58], [0.24, -1.36], [0.1, -1.28]);
  });
  // Buttons, the red one is the best
  pen.box(line, -0.38, -0.98, 0.76, 0.22, 0.03);
  for (let i = 0; i < 6; i++) pen.disc(i % 2 ? white : lamp(i), -0.31 + i * 0.075, -0.87 + (i % 2) * 0.05 - 0.02, 0.026);
  pen.ball(red, 0.25, -0.87, 0.085);
  pen.disc(light(look, red, 0.6), 0.225, -0.9, 0.025);
  // Grille
  pen.box(lamp(2), -0.36, -0.7, 0.72, 0.5, 0.06);
  for (let i = 0; i < 5; i++) pen.arc(chrome, 0.05, 0, -0.14, 0.12 + i * 0.13, Math.PI * 1.12, Math.PI * 1.88);
  pen.box(chrome, -0.44, -0.26, 0.88, 0.12, 0.03);
  pen.poly(gold, starDots(0, -2.12, 0.2, 0.5, 5));
}

interface Moth {
  fur: string;
  wing: string;
  second: string;
  spot: string;
  design: number;
}
interface MothPose {
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Wings: 1 is wide open, 0 hangs down */
  open: number;
  mood: Mood;
  lean?: number;
  turn?: number;
}

/** A moth from the front, about one unit tall, feet near y = 0 */
function drawMoth(pen: Pen, p: Paints, { fur, wing, second, spot, design }: Moth, { hands, feet, open, mood, lean = 0, turn = 0 }: MothPose) {
  const { look, red } = p;
  const eye = distinct(fur, [look.ink, look.pale], 90);
  for (const s of [-1, 1]) {
    pen.at(s * 0.06, -0.42, 1, (w) => {
      // The lower wing, then the upper one with its design
      const low: Dot[] = [[0, 0], [0.3, 0.02], [0.42, 0.2], [0.3, 0.4], [0.1, 0.32]];
      w.blob(second, low);
      w.disc(wing, 0.27, 0.2, 0.075);
      const top: Dot[] = [[0, -0.06], [0.22, -0.34], [0.54, -0.44], [0.62, -0.28], [0.48, 0.02], [0.2, 0.12]];
      w.blob(wing, top);
      if (w.pixel < 24) return;
      w.clip((c) => traceSmooth(c, top), () => {
        const way = wrap(design, 6);
        if (way === 0) for (let i = 0; i < 4; i++) w.arc(second, 0.05, 0, 0, 0.18 + i * 0.13, -1.6, 0.6);
        else if (way === 1) for (const [x, y] of [[0.2, -0.08], [0.36, -0.22], [0.5, -0.06], [0.52, -0.34], [0.28, -0.36], [0.34, 0.03]]) w.disc(second, x, y, 0.048);
        else if (way === 2) for (let i = 0; i < 3; i++) w.line(second, 0.055, ...Array.from({ length: 9 }, (_, k): Dot => [0.06 + k * 0.08, -0.36 + i * 0.16 + (k % 2) * 0.07]));
        else if (way === 3) for (let i = 0; i < 5; i++) w.facet(second, [0, 0], polar(0.8, -1.3 + i * 0.36), polar(0.8, -1.12 + i * 0.36));
        else if (way === 4) {
          w.line(second, 0.09, [0.62, -0.5], [0.52, -0.1], [0.3, 0.16]);
          w.disc(second, 0.18, -0.08, 0.06);
        } else for (let i = 0; i < 6; i++) for (let j = 0; j < 5; j++) (i + j) % 2 && w.flat(second, i * 0.11, -0.46 + j * 0.12, 0.11, 0.12);
        w.disc(spot, 0.38, -0.2, 0.1);
        w.disc(distinct(spot, [look.ink, look.pale], 80), 0.38, -0.2, 0.045);
      });
    }, (1 - open) * 1.1 * s, s < 0);
  }
  const limb = distinct(fur, [deep(look, fur, 0.35)], 0);
  for (const i of [0, 1]) {
    const s = i ? 1 : -1;
    const hip: Dot = [s * 0.06, -0.24];
    pen.limb(limb, [hip, bent(hip, feet[i], 0.13, 0.13, s), feet[i]], [0.034, 0.03, 0.028]);
    pen.ball(red, feet[i][0] + s * 0.02, feet[i][1] - 0.02, 0.06, 0.036);
  }
  const body: Dot[] = [[0, -0.56], [0.12, -0.46], [0.14, -0.3], [0.08, -0.16], [0, -0.12], [-0.08, -0.16], [-0.14, -0.3], [-0.12, -0.46]];
  pen.blob(fur, body);
  for (const y of [-0.32, -0.23]) pen.line(limb, 0.026, [-0.1, y], [0.1, y]);
  // A collar of fur
  pen.poly(light(look, fur, 0.5), Array.from({ length: 18 }, (_, i): Dot => [Math.cos(i * 0.349) * (i % 2 ? 0.13 : 0.18), -0.49 + Math.sin(i * 0.349) * (i % 2 ? 0.07 : 0.1)]));
  pen.at(lean * 0.12, -0.66, 0.17, (h) => {
    for (const s of [-1, 1]) {
      h.curve(eye === look.ink ? deep(look, fur, 0.6) : look.pale, 0.12, [[s * 0.3, -0.7], [s * 0.5, -1.4], [s * 1.0, -1.8]]);
      for (let i = 0; i < 4; i++) h.line(deep(look, fur, 0.45), 0.1, [s * (0.42 + i * 0.16), -1.12 - i * 0.2], [s * (0.72 + i * 0.16), -1.0 - i * 0.2]);
    }
    h.ball(fur, 0, 0, 1.02, 0.94);
    const dx = turn * 0.25;
    for (const s of [-1, 1]) {
      if (mood === 'laugh' || mood === 'shut') h.arc(eye, 0.14, dx + s * 0.4, 0, 0.2, Math.PI + 0.1, TAU - 0.1);
      else if (mood === 'sleep') h.arc(eye, 0.13, dx + s * 0.4, -0.12, 0.2, 0.1, Math.PI - 0.1);
      else {
        h.disc(eye, dx + s * 0.4, -0.06, 0.17, 0.22);
        h.disc(distinct(eye, [look.pale, look.ink], 90), dx + s * 0.4 - 0.05, -0.14, 0.06);
      }
      h.disc(withAlpha(red, 0.35), dx + s * 0.64, 0.3, 0.17, 0.11);
    }
    if (mood === 'open') h.disc(eye, dx, 0.42, 0.15, 0.2);
    else if (mood === 'puff') h.line(eye, 0.12, [dx - 0.18, 0.42], [dx + 0.18, 0.42]);
    else h.arc(eye, 0.12, dx, 0.24, 0.24, 0.3, Math.PI - 0.3);
  }, lean);
  for (const i of [0, 1]) {
    const s = i ? 1 : -1;
    const root: Dot = [s * 0.11, -0.43];
    pen.limb(limb, [root, bent(root, hands[i], 0.15, 0.15, s), hands[i]], [0.032, 0.028, 0.028]);
    pen.ball(limb, ...hands[i], 0.036);
  }
}

const STEPS: readonly MothPose[] = [
  { hands: [[-0.34, -0.3], [0.24, -0.86]], feet: [[-0.12, 0], [0.2, -0.06]], open: 1, mood: 'laugh', lean: 0.16 },
  { hands: [[-0.28, -0.84], [0.28, -0.84]], feet: [[-0.18, -0.03], [0.14, 0]], open: 0.9, mood: 'open', lean: -0.1 },
  { hands: [[-0.36, -0.5], [0.36, -0.36]], feet: [[-0.24, -0.1], [0.06, 0]], open: 1.08, mood: 'laugh', lean: -0.2 },
  { hands: [[-0.2, -0.26], [0.2, -0.26]], feet: [[-0.14, 0], [0.14, 0]], open: 0.78, mood: 'shut', lean: 0.12 },
  { hands: [[-0.36, -0.7], [0.34, -0.24]], feet: [[-0.04, 0], [0.26, -0.12]], open: 1, mood: 'smile', lean: 0.18 },
];

// scheme-mode: semantic — bg tints the dark of the hall, foregrounds for lamps and wings
export const jukeboxMothDisco: PatternGenerator = {
  name: 'jukebox-moth-disco',
  displayName: 'Jukebox Moth Disco',
  description:
    'The jukebox glows all night and the moths know every song: two fight over the red button, one dances on the needle, a cricket has paid with a button, and the slow song puts half the floor to sleep.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boxSize = getParam(options, paramDefs, 'boxSize');
    const lampColours = Math.round(getParam(options, paramDefs, 'lampColours'));
    const dancers = getParam(options, paramDefs, 'dancers');

    const look = lookOf(bg, fgColors);
    const p = paintsOf(look);
    const { white, line, gold, red, blue, green, pink, wood } = p;
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.212, 62);
    const [slideX, slideY, first, tint, firstLamp] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const dark = single ? lerpColor(bg, ink, night ? 0.2 : 0.86) : lerpColor(lerpColor(bg, ink, night ? 0.1 : 0.94), near(look, tint < 0.5 ? 280 : 230, 0.12), 0.5);
    const { pen, hx, hy } = openScene(options, ctx, look, unit, 0.02);
    pen.flat(dark, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * 0.9 + 0.7];
    const bright = [near(look, 350, 0.62), gold, near(look, 190, 0.62), near(look, 25, 0.6), near(look, 130, 0.62), near(look, 290, 0.6)].map((color, i) => distinct(dark, [single ? lerpColor(ink, pale, [0.9, 0.5, 0.72, 0.38, 0.8, 0.6][i]) : color, light(look, color, 0.4)], 60));
    const start = Math.floor(firstLamp * 6);
    const lamps = Array.from({ length: lampColours }, (_, i) => bright[wrap(start + i, 6)]);
    const hall: Night = { p, dark, lamps, chrome: distinct(dark, [lerpColor(white, ink, 0.16), pale], 60) };

    for (const row of repeats(offY, HIGH, hy, HIGH)) {
      const y = offY + row * HIGH;
      const shift = offX + wrap(row, 2) * WIDE * 0.5;
      const cols = repeats(shift, WIDE, hx, WIDE);
      // Light as three flat rings behind every box
      for (const col of cols) {
        const lamp = lamps[wrap(col + row * 2, lamps.length)];
        const cx = shift + col * WIDE;
        pen.clip((c) => c.rect(-hx - 0.1, y - HIGH + 0.4, hx * 2 + 0.2, HIGH), () => {
          for (const r of [1.75, 1.36, 1.06]) pen.disc(lerpColor(dark, lamp, r > 1.7 ? 0.12 : r > 1.3 ? 0.22 : 0.34), cx, y - 1.12, r);
        });
      }
      // Mirror balls over the dance floor
      for (const col of cols) {
        const x = shift + (col + 0.5) * WIDE;
        const lamp = lamps[wrap(col + row, lamps.length)];
        const top = y - HIGH + 0.4;
        pen.line(hall.chrome, 0.03, [x, top], [x, top + 0.3]);
        pen.ball(hall.chrome, x, top + 0.54, 0.27);
        pen.clip((c) => c.arc(x, top + 0.54, 0.26, 0, TAU), () => {
          for (let j = -3; j < 3; j++) for (let i = -3; i < 3; i++) (i + j) % 2 && pen.flat((i * 5 + j * 3) % 4 ? lerpColor(hall.chrome, ink, 0.35) : lamp, x + i * 0.09, top + 0.54 + j * 0.09, 0.09, 0.09);
        });
        for (let i = 0; i < 6; i++) {
          const a = 0.3 + i * 0.51;
          pen.facet(withAlpha(lamps[wrap(i + col, lamps.length)], 0.17), polar(0.3, a, x, top + 0.54), polar(1.7, a - 0.07, x, top + 0.54), polar(1.7, a + 0.07, x, top + 0.54));
        }
      }
      // The floor glows in squares
      const tile = WIDE / 10;
      pen.flat(lerpColor(dark, pale, 0.16), -hx - 0.1, y - 0.06, hx * 2 + 0.2, 0.46);
      for (const i of repeats(shift, tile, hx)) for (const k of [0, 1]) {
        const lamp = lamps[wrap(i + k * 2 + row, lamps.length)];
        if (wrap(i + k, 2)) pen.flat(lerpColor(dark, lamp, 0.62), shift + i * tile + 0.02, y - 0.04 + k * 0.21, tile - 0.04, 0.19);
      }

      const late: (() => void)[] = [];
      for (const col of cols) {
        const x = shift + col * WIDE;
        const n = col + row * 3 + Math.floor(first * 6);
        const own = rolls(placeAt(row, col), 14);
        pen.disc(withAlpha(ink, 0.4), x, y + 0.02, 0.95, 0.07);
        pen.at(x, y, boxSize, (b) => drawBox(b, hall, n));
        const mothOf = (k: number): Moth => {
          const wing = distinct(dark, [bright[wrap(n + k * 2, 6)], white], 60);
          return {
            fur: [light(look, wood, 0.55), light(look, gold, 0.6), lerpColor(white, ink, 0.2), light(look, pink, 0.5)][wrap(n + k, 4)],
            wing, second: distinct(wing, [[red, blue, line, white][wrap(k + n, 4)], line, white], 75), spot: distinct(wing, [white, line], 60), design: n + k,
          };
        };
        const moth = (k: number, mx: number, my: number, pose: MothPose, size = 0.92, side = 1, slope = 0) => {
          late.push(() => {
            pen.at(x + mx, y + my, size, (m) => drawMoth(m, p, mothOf(k), pose), slope, side < 0);
          });
        };
        const joins = (k: number) => own[k] <= dancers;
        const story = wrap(n, 3);
        // Both want the red button
        const by = -0.87 * boxSize;
        if (story !== 1) {
          moth(0, 0.25 * boxSize + 0.52, by + 0.4, { hands: [[-0.46, -0.48], [0.24, -0.7]], feet: [[-0.1, -0.02], [0.16, -0.08]], open: 1, mood: 'puff', turn: -0.8 }, 0.8, 1, 0.08);
          moth(1, 0.25 * boxSize - 0.56, by + 0.4, { hands: [[-0.24, -0.72], [0.46, -0.48]], feet: [[-0.16, -0.08], [0.1, -0.02]], open: 1, mood: 'open', turn: 0.8 }, 0.8, 1, -0.08);
        } else {
          // The cricket pays with a button from a coat
          late.push(() => pen.at(x - 0.98, y + 0.14, 1.05, (c) => {
            const skin = distinct(dark, [light(look, green, 0.3), pale], 60);
            for (const s of [-1, 1]) c.limb(skin, [[s * 0.06, -0.26], [s * 0.26, -0.42], [s * 0.17, 0]], [0.05, 0.034, 0.03]);
            c.blob(skin, [[0, -0.66], [0.12, -0.5], [0.11, -0.24], [0, -0.16], [-0.11, -0.24], [-0.12, -0.5]]);
            c.poly(red, [[-0.1, -0.54], [0, -0.48], [0.1, -0.54], [0.1, -0.42], [0, -0.48], [-0.1, -0.42]]);
            for (const s of [-1, 1]) c.curve(skin, 0.022, [[s * 0.06, -0.86], [s * 0.14, -1.06], [s * 0.36, -1.12]]);
            c.ball(skin, 0.02, -0.74, 0.17, 0.15);
            for (const s of [-1, 1]) c.disc(line, 0.05 + s * 0.07, -0.76, 0.026, 0.034);
            c.arc(line, 0.02, 0.05, -0.72, 0.05, 0.3, Math.PI - 0.3);
            c.box(line, -0.13, -1.05, 0.28, 0.2, 0.02);
            c.box(line, -0.2, -0.88, 0.42, 0.05, 0.02);
            c.limb(skin, [[0.08, -0.46], [0.24, -0.38], [0.4, -0.56]], [0.034, 0.03, 0.028]);
            c.limb(skin, [[-0.08, -0.46], [-0.2, -0.36], [-0.14, -0.26]], [0.034, 0.03, 0.028]);
            c.ball(gold, 0.46, -0.66, 0.14);
            c.arc(deep(look, gold, 0.4), 0.02, 0.46, -0.66, 0.1, 0, TAU);
            for (const s of [-1, 1]) for (const t of [-1, 1]) c.disc(line, 0.46 + s * 0.035, -0.66 + t * 0.035, 0.018);
          }));
        }
        // The one on the needle: a large record between two boxes
        const mid = WIDE * 0.5;
        if (story === 0) {
          late.push(() => {
            pen.at(x + mid, y - 0.42, 1, (r) => {
              r.ctx.save();
              r.ctx.scale(1, 0.42);
              r.at(0, 0.2, 0.86, (d) => record(d, hall, lamps[wrap(n + 1, lamps.length)], n));
              r.ctx.restore();
              r.box(distinct(dark, [wood, pale], 50), -0.98, 0.32, 1.96, 0.24, 0.05);
              r.ball(hall.chrome, 0.84, -0.18, 0.12);
              r.limb(hall.chrome, [[0.84, -0.2], [0.5, -0.34], [-0.02, -0.12]], [0.05, 0.045, 0.045]);
              r.box(red, -0.14, -0.15, 0.2, 0.13, 0.03);
            });
          });
          if (joins(4)) moth(4, mid + 0.02, -0.66, STEPS[wrap(n, 2) ? 0 : 4], 0.96);
        } else if (story === 1) {
          // The slow song
          for (const k of [0, 1, 2]) if (joins(4 + k) || k === 1) moth(4 + k, mid - 0.68 + k * 0.68, 0.06 + (k % 2) * 0.16, { hands: [[-0.1, -0.24], [0.1, -0.24]], feet: [[-0.2, 0], [0.2, 0]], open: 0.3, mood: 'sleep', lean: k === 1 ? 0.3 : k ? -0.42 : 0.42 }, 0.86);
        } else {
          for (const k of [0, 1]) if (joins(4 + k)) moth(4 + k, mid - 0.5 + k * 1.02, 0.12 + (k % 2) * 0.1, STEPS[wrap(n + k * 2, 5)], 0.9, own[7 + k] < 0.5 ? -1 : 1);
        }
        // In the air
        if (joins(8)) moth(7, mid - 0.86, -1.22 - own[9] * 0.2, STEPS[wrap(n + 1, 5)], 0.74, 1, -0.2);
        if (joins(10)) moth(8, mid + 0.86, -1.3 - own[11] * 0.2, STEPS[wrap(n + 3, 5)], 0.74, -1, 0.2);
        for (const [k, dx, dy] of [[0, mid - 0.3, -1.12], [1, mid + 0.34, -1.4], [2, 0, -2.42]] as const) late.push(() => pen.at(x + dx, y + dy, 0.2, (m) => note(m, lamps[wrap(n + k, lamps.length)], k % 2 > 0), (own[12] - 0.5) * 0.6));
      }
      for (const draw of late) draw();
    }
    ctx.restore();
  },
};
