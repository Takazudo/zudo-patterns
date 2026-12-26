import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fruitSize', label: 'Fruit Size', min: 0.84, max: 1.08, step: 0.03, defaultValue: 1 },
  { type: 'slider', key: 'fruitKinds', label: 'Fruit Kinds', min: 3, max: 8, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'dwellers', label: 'Dwellers', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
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

// ── A cut fruit is about 1.9 across, its middle at (0, 0) ───────────────

const WIDE = 2.72;
const HIGH = 2.34;

interface House {
  p: Paints;
  /** Light flesh, and the tunnels in it */
  flesh: string;
  cave: string;
  glow: string;
  seed: string;
  /** Whether the k-th inhabitant is at home */
  home: (k: number) => boolean;
}

function face(pen: Pen, line: string, x: number, y: number, r: number, mood: 'smile' | 'sing' | 'sleep' = 'smile') {
  for (const s of [-1, 1]) {
    if (mood === 'sleep') pen.arc(line, r * 0.16, x + s * r * 0.42, y - r * 0.16, r * 0.2, 0.2, Math.PI - 0.2);
    else pen.disc(line, x + s * r * 0.4, y - r * 0.12, r * 0.14, r * 0.19);
  }
  if (mood === 'sing') pen.disc(line, x, y + r * 0.42, r * 0.2, r * 0.26);
  else pen.arc(line, r * 0.14, x, y + r * 0.16, r * 0.28, 0.3, Math.PI - 0.3);
}

/** Two short arms, the second one waves */
const wave = (pen: Pen, line: string, x: number, y: number, r: number) => {
  pen.line(line, r * 0.24, [x - r * 0.7, y + r * 0.5], [x - r * 1.35, y + r * 1.0]);
  pen.line(line, r * 0.24, [x + r * 0.7, y + r * 0.4], [x + r * 1.2, y + r * 0.1], [x + r * 1.36, y - r * 0.72]);
};

/** A worm along a path that ends at its head */
function worm(pen: Pen, { p }: House, color: string, path: readonly Dot[], r: number, hat: number, mood: 'smile' | 'sing' | 'sleep' = 'smile') {
  const { look, line, red, gold } = p;
  const [hx, hy] = path[path.length - 1];
  pen.limb(color, path, path.map((_, i) => r * mix(0.42, 0.8, i / (path.length - 1))));
  for (let i = 1; i < path.length - 1; i++) pen.arc(deep(look, color, 0.3), r * 0.14, ...path[i], r * 0.42, 0.4, 2.4);
  pen.ball(color, hx, hy, r);
  face(pen, line, hx, hy, r, mood);
  if (hat === 1) {
    pen.box(line, hx - r * 0.55, hy - r * 1.75, r * 1.1, r * 0.85, r * 0.1);
    pen.flat(red, hx - r * 0.55, hy - r * 1.18, r * 1.1, r * 0.24);
    pen.ball(line, hx, hy - r * 0.88, r * 0.95, r * 0.18);
  } else if (hat === 2) {
    pen.poly(gold, [[hx - r * 0.7, hy - r * 0.7], [hx - r * 0.76, hy - r * 1.5], [hx - r * 0.3, hy - r * 1.1], [hx, hy - r * 1.6], [hx + r * 0.3, hy - r * 1.1], [hx + r * 0.76, hy - r * 1.5], [hx + r * 0.7, hy - r * 0.7]]);
  } else if (hat === 3) for (const s of [-1, 1]) {
    pen.line(line, r * 0.16, [hx + s * r * 0.3, hy - r * 0.85], [hx + s * r * 0.5, hy - r * 1.5]);
    pen.ball(red, hx + s * r * 0.5, hy - r * 1.55, r * 0.24);
  }
}

function wasp(pen: Pen, { p }: House, x: number, y: number, r: number) {
  const { line, gold, blue, look } = p;
  for (const s of [-1, 1]) pen.ball(light(look, blue, 0.7), x + s * r * 1.15, y + r * 0.2, r * 0.75, r * 0.42, s * -0.6);
  pen.poly(line, [[x - r * 0.24, y + r * 2.1], [x + r * 0.24, y + r * 2.1], [x, y + r * 2.7]]);
  const body: Dot[] = [[x, y + r * 0.5], [x + r * 0.72, y + r * 1.2], [x + r * 0.42, y + r * 2.1], [x, y + r * 2.3], [x - r * 0.42, y + r * 2.1], [x - r * 0.72, y + r * 1.2]];
  pen.blob(gold, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    for (const k of [0.95, 1.5, 2.05]) pen.flat(line, x - r, y + r * k, r * 2, r * 0.27);
  });
  for (const s of [-1, 1]) pen.curve(line, r * 0.14, [[x + s * r * 0.3, y - r * 0.8], [x + s * r * 0.44, y - r * 1.4], [x + s * r * 0.8, y - r * 1.5]]);
  pen.ball(gold, x, y, r);
  face(pen, line, x, y, r);
  wave(pen, line, x, y + r * 0.5, r * 0.9);
}

function ant(pen: Pen, { p }: House, x: number, y: number, r: number, color: string, load = 0) {
  const { line, green, red } = p;
  for (const k of [-0.6, 0, 0.6]) for (const s of [-1, 1]) pen.line(line, r * 0.15, [x - r * 0.6 + k * r, y + r * 0.8], [x - r * 0.6 + k * r + s * r * 0.25, y + r * 1.5]);
  pen.ball(color, x - r * 1.5, y + r * 0.6, r * 0.8, r * 0.62);
  pen.ball(color, x - r * 0.6, y + r * 0.6, r * 0.5, r * 0.42);
  for (const s of [0, 1]) pen.line(line, r * 0.13, [x + r * (0.1 + s * 0.4), y - r * 0.7], [x + r * (0.2 + s * 0.8), y - r * 1.4]);
  pen.ball(color, x + r * 0.2, y, r * 0.86);
  face(pen, line, x + r * 0.26, y, r * 0.8);
  if (load) {
    pen.blob(load === 1 ? green : red, [[x - r * 1.9, y - r * 0.6], [x - r * 1.1, y - r * 1.3], [x - r * 0.2, y - r * 1.1], [x - r * 0.8, y - r * 0.4]]);
  }
}

function snail(pen: Pen, { p }: House, x: number, y: number, r: number, shell: string, body: string) {
  const { line } = p;
  pen.limb(body, [[x - r * 1.4, y + r], [x, y + r * 0.95], [x + r * 1.1, y + r * 0.8], [x + r * 1.3, y - r * 0.1]], [r * 0.12, r * 0.3, r * 0.36, r * 0.4]);
  for (const s of [-1, 1]) {
    pen.line(line, r * 0.13, [x + r * 1.3 + s * r * 0.2, y - r * 0.4], [x + r * 1.3 + s * r * 0.36, y - r * 1.0]);
    pen.ball(p.white, x + r * 1.3 + s * r * 0.36, y - r * 1.05, r * 0.2);
    pen.disc(line, x + r * 1.33 + s * r * 0.36, y - r * 1.05, r * 0.1);
  }
  pen.arc(line, r * 0.1, x + r * 1.36, y - r * 0.1, r * 0.2, 0.3, Math.PI - 0.3);
  pen.ball(shell, x - r * 0.2, y, r);
  pen.stroke(line, r * 0.16, (g) => {
    for (let i = 0; i < 26; i++) g.lineTo(...polar(r * 0.03 * i, i * 0.5, x - r * 0.2, y));
  });
}

function ladybird(pen: Pen, { p }: House, x: number, y: number, r: number) {
  const { line, red, white, look } = p;
  pen.ball(light(look, line, 0.55), x, y - r * 0.7, r * 0.66);
  face(pen, distinct(light(look, line, 0.55), [line, white], 60), x, y - r * 0.86, r * 0.6);
  pen.ball(red, x, y + r * 0.2, r, r * 0.86);
  pen.line(line, r * 0.12, [x, y - r * 0.6], [x, y + r]);
  for (const s of [-1, 1]) for (const k of [-0.1, 0.5]) pen.disc(line, x + s * r * 0.5, y + r * k, r * 0.18);
}

/** A seed with a face, the point is up */
function seedOf(pen: Pen, { p, seed }: House, x: number, y: number, r: number, turn: number, mood: 'smile' | 'sing' | 'sleep') {
  pen.at(x, y, r, (s) => {
    s.blob(seed, [[0, -1.5], [0.5, -0.7], [0.82, 0.2], [0.5, 0.9], [0, 1.05], [-0.5, 0.9], [-0.82, 0.2], [-0.5, -0.7]]);
    face(s, p.line, 0, 0.14, 0.76, mood);
  }, turn);
}

function windowAt(pen: Pen, { p, glow }: House, x: number, y: number, w: number, curtain: string) {
  pen.box(p.wood, x - w * 0.62, y - w * 0.72, w * 1.24, w * 1.44, w * 0.1);
  pen.flat(glow, x - w * 0.48, y - w * 0.58, w * 0.96, w * 1.16);
  for (const s of [-1, 1]) pen.facet(curtain, [x + s * w * 0.48, y - w * 0.58], [x + s * w * 0.06, y - w * 0.58], [x + s * w * 0.48, y + w * 0.3]);
  pen.box(p.wood, x - w * 0.74, y + w * 0.62, w * 1.48, w * 0.2, w * 0.05);
}

function door(pen: Pen, { p }: House, x: number, y: number, w: number, color: string) {
  pen.form(color, (c) => {
    c.moveTo(x - w * 0.5, y);
    c.lineTo(x - w * 0.5, y - w * 0.9);
    c.arc(x, y - w * 0.9, w * 0.5, Math.PI, 0);
    c.lineTo(x + w * 0.5, y);
    c.closePath();
  });
  pen.disc(p.gold, x + w * 0.24, y - w * 0.62, w * 0.09);
  pen.line(deep(p.look, color, 0.4), w * 0.07, [x - w * 0.14, y - w * 0.1], [x - w * 0.14, y - w * 1.2]);
}

const ladder = (pen: Pen, color: string, [x0, y0]: Dot, [x1, y1]: Dot, w: number) => {
  const steps = Math.max(2, Math.round(Math.hypot(x1 - x0, y1 - y0) / (w * 0.8)));
  for (const s of [-0.5, 0.5]) pen.line(color, w * 0.18, [x0 + s * w, y0], [x1 + s * w, y1]);
  for (let i = 0; i <= steps; i++) pen.line(color, w * 0.14, [mix(x0, x1, i / steps) - w / 2, mix(y0, y1, i / steps)], [mix(x0, x1, i / steps) + w / 2, mix(y0, y1, i / steps)]);
};

const lamp = (pen: Pen, { p }: House, x: number, y: number, r: number) => {
  pen.line(p.line, r * 0.16, [x, y - r * 2], [x, y]);
  pen.disc(withAlpha(p.gold, 0.35), x, y + r * 0.5, r * 1.7);
  pen.poly(p.red, [[x - r * 0.36, y - r * 0.6], [x + r * 0.36, y - r * 0.6], [x + r, y + r * 0.3], [x - r, y + r * 0.3]]);
  pen.disc(p.gold, x, y + r * 0.45, r * 0.34);
};

const scaled = (points: readonly Dot[], k: number, y = 0): Dot[] => points.map(([a, b]) => [a * k, b * k + y]);

function leafAndStalk(pen: Pen, p: Paints, y: number, lean = 0.1) {
  pen.limb(p.wood, [[0, y + 0.12], [lean * 0.4, y - 0.1], [lean, y - 0.24]], [0.035, 0.04, 0.055]);
  pen.blob(p.green, [[lean * 0.5, y - 0.06], [0.24, y - 0.28], [0.5, y - 0.24], [0.34, y - 0.04]]);
  pen.line(deep(p.look, p.green, 0.4), 0.018, [lean * 0.5 + 0.06, y - 0.08], [0.42, y - 0.21]);
}

function drawFruit(pen: Pen, h: House, kind: number) {
  const { p, flesh, cave, glow, home } = h;
  const { look, line, white, red, blue, green, gold, pink, wood } = p;
  const pale = light(look, green, 0.65);
  if (kind === 0) {
    // The apple: stairs for the worm and a choir in the core
    const skin: Dot[] = [[0, -0.72], [0.36, -0.9], [0.8, -0.66], [0.96, -0.1], [0.72, 0.6], [0.32, 0.92], [0, 0.82], [-0.32, 0.92], [-0.72, 0.6], [-0.96, -0.1], [-0.8, -0.66], [-0.36, -0.9]];
    leafAndStalk(pen, p, -0.72);
    pen.blob(red, skin);
    pen.blob(flesh, scaled(skin, 0.89), 0);
    pen.blob(lerpColor(flesh, gold, 0.4), [[0, -0.52], [0.34, -0.36], [0.42, 0.06], [0.2, 0.46], [0, 0.56], [-0.2, 0.46], [-0.42, 0.06], [-0.34, -0.36]], 0.02);
    pen.curve(cave, 0.3, [[0.78, -0.42], [0.6, -0.26], [0.62, 0.06], [0.42, 0.42], [0.1, 0.68]]);
    for (let i = 0; i < 7; i++) {
      const t = i / 6;
      pen.box(wood, mix(0.6, 0.18, t) - 0.11, mix(-0.12, 0.62, t), 0.24, 0.06, 0.01);
    }
    if (home(0)) worm(pen, h, green, [[0.4, 0.42], [0.56, 0.16], [0.58, -0.1], [0.7, -0.36]], 0.14, 1);
    for (const [k, x, y, a] of [[1, -0.16, -0.2, 0.3], [2, 0.14, -0.2, -0.3], [3, -0.2, 0.16, 0.2], [1, 0.12, 0.17, -0.2]] as const) seedOf(pen, h, x, y, 0.135, a, home(k) ? 'sing' : 'sleep');
    windowAt(pen, h, -0.6, -0.1, 0.24, blue);
    if (home(2)) ladybird(pen, h, -0.6, -0.04, 0.085);
    door(pen, h, -0.42, 0.62, 0.2, blue);
  } else if (kind === 1) {
    // The pear: the wasp has a flat with a view
    const skin: Dot[] = [[0, -0.98], [0.26, -0.88], [0.38, -0.5], [0.72, -0.04], [0.84, 0.42], [0.54, 0.86], [0, 0.94], [-0.54, 0.86], [-0.84, 0.42], [-0.72, -0.04], [-0.38, -0.5], [-0.26, -0.88]];
    leafAndStalk(pen, p, -0.96, 0.06);
    pen.blob(green, skin);
    pen.blob(lerpColor(flesh, green, 0.14), scaled(skin, 0.89), 0);
    pen.blob(cave, [[-0.66, 0.3], [-0.5, 0.02], [0.5, 0.02], [0.66, 0.3], [0.5, 0.66], [-0.5, 0.66]], 0.02);
    pen.flat(glow, -0.42, 0.08, 0.84, 0.44);
    pen.box(wood, -0.58, 0.5, 1.16, 0.07, 0.01);
    lamp(pen, h, 0, 0.18, 0.09);
    pen.box(red, -0.46, 0.34, 0.3, 0.17, 0.04);
    if (home(3)) face(pen, line, -0.31, 0.41, 0.08, 'sleep');
    pen.box(wood, 0.24, 0.36, 0.22, 0.04, 0.01);
    pen.line(wood, 0.035, [0.35, 0.38], [0.35, 0.5]);
    pen.ball(white, 0.35, 0.32, 0.05, 0.04);
    windowAt(pen, h, 0, -0.42, 0.34, red);
    if (home(0)) wasp(pen, h, 0, -0.46, 0.115);
    for (const s of [-1, 1]) seedOf(pen, h, s * 0.2, 0.75, 0.085, s * 0.5, home(1) ? 'smile' : 'sleep');
    ladder(pen, wood, [0.44, 0.04], [0.26, -0.3], 0.12);
    if (home(2)) ant(pen, h, -0.4, -0.12, 0.08, red);
  } else if (kind === 2) {
    // The orange: eight rooms, all with the same view
    pen.ball(p.gold, 0, 0, 0.94);
    pen.disc(flesh, 0, 0, 0.85);
    const pulp = lerpColor(gold, red, 0.42);
    for (let i = 0; i < 8; i++) pen.at(0, 0, 1, (s) => {
      s.poly(pulp, [[0.1, -0.02], [0.24, -0.13], [0.72, -0.27], [0.79, -0.12], [0.8, 0.12], [0.72, 0.27], [0.24, 0.13]]);
      s.line(light(look, pulp, 0.35), 0.03, [0.3, -0.06], [0.44, -0.1]);
      s.line(light(look, pulp, 0.35), 0.03, [0.62, 0.15], [0.72, 0.12]);
    }, i * 0.7854 + 0.3927);
    for (let i = 0; i < 8; i++) {
      const [x, y] = polar(0.53, i * 0.7854 + 0.3927);
      if (i % 2) {
        door(pen, h, x, y + 0.14, 0.18, i === 3 ? green : blue);
      } else {
        pen.disc(cave, x, y, 0.18);
        pen.disc(glow, x, y, 0.145);
        if (!home(i / 2)) continue;
        if (i === 0) worm(pen, h, pink, [[x - 0.06, y + 0.16], [x, y - 0.02]], 0.1, 2);
        else if (i === 2) ladybird(pen, h, x, y + 0.04, 0.095);
        else if (i === 4) ant(pen, h, x + 0.03, y - 0.02, 0.075, red);
        else worm(pen, h, green, [[x + 0.08, y + 0.16], [x, y - 0.02]], 0.1, 3, 'sing');
      }
    }
    pen.ball(flesh, 0, 0, 0.1);
  } else if (kind === 3) {
    // The melon: all seeds are at the beach
    pen.ball(green, 0, 0, 0.98);
    for (let i = 0; i < 16; i++) pen.disc(deep(look, green, 0.4), ...polar(0.91, i * 0.3927), 0.035, 0.075, i * 0.3927 + 1.57);
    pen.disc(pale, 0, 0, 0.87);
    pen.disc(red, 0, 0, 0.78);
    pen.form(light(look, red, 0.24), (c) => {
      c.arc(0, 0, 0.78, 0.35, Math.PI - 0.35);
      c.quadraticCurveTo(-0.36, 0.14, 0, 0.28);
      c.quadraticCurveTo(0.36, 0.4, 0.733, 0.267);
    }, 0);
    for (let i = 0; i < 9; i++) {
      const [x, y] = polar(i % 2 ? 0.6 : 0.42, i * 0.698 + 0.5);
      if (y < 0.2) seedOf(pen, h, x, y, 0.085, i * 0.698 + 2.07, home(i % 4) ? (i % 3 ? 'smile' : 'sleep') : 'sleep');
    }
    // A parasol, a towel, a swimmer
    pen.line(wood, 0.035, [-0.18, 0.62], [-0.06, 0.08]);
    pen.form(gold, (c) => {
      c.arc(-0.05, 0.12, 0.27, Math.PI * 1.07, Math.PI * 2.07);
      c.closePath();
    });
    pen.facet(white, [-0.14, 0.08], [-0.05, -0.14], [0.04, 0.12]);
    pen.poly(blue, [[0.06, 0.5], [0.5, 0.46], [0.46, 0.6], [0.02, 0.64]]);
    if (home(0)) worm(pen, h, green, [[0.08, 0.55], [0.22, 0.5], [0.4, 0.46]], 0.1, 0, 'sleep');
    if (home(1)) snail(pen, h, -0.44, 0.44, 0.1, gold, flesh);
  } else if (kind === 4) {
    // The avocado: the stone is a ballroom door
    const skin: Dot[] = [[0, -0.98], [0.34, -0.84], [0.5, -0.4], [0.74, 0.1], [0.74, 0.56], [0.42, 0.9], [0, 0.98], [-0.42, 0.9], [-0.74, 0.56], [-0.74, 0.1], [-0.5, -0.4], [-0.34, -0.84]];
    pen.blob(deep(look, green, 0.5), skin);
    pen.blob(light(look, green, 0.2), scaled(skin, 0.91), 0);
    pen.blob(lerpColor(flesh, gold, 0.22), scaled(skin, 0.78, 0.01), 0);
    pen.ball(wood, 0, 0.34, 0.4);
    pen.disc(light(look, wood, 0.25), -0.14, 0.18, 0.12, 0.08, -0.6);
    door(pen, h, 0, 0.6, 0.3, red);
    windowAt(pen, h, 0, -0.44, 0.24, green);
    if (home(0)) ant(pen, h, 0, -0.42, 0.08, gold);
    ladder(pen, wood, [-0.34, 0.12], [-0.22, -0.26], 0.13);
    if (home(1)) worm(pen, h, pink, [[0.46, 0.5], [0.52, 0.28], [0.42, 0.08]], 0.12, 1);
    if (home(2)) ladybird(pen, h, -0.24, -0.14, 0.09);
    if (home(3)) snail(pen, h, 0, 0.76, 0.075, blue, flesh);
  } else if (kind === 5) {
    // The kiwi: the seeds are in the front row
    pen.ball(wood, 0, 0, 0.92);
    pen.disc(light(look, green, 0.18), 0, 0, 0.85);
    for (let i = 0; i < 18; i++) pen.facet(light(look, green, 0.45), polar(0.26, i * 0.349 - 0.05), polar(0.8, i * 0.349), polar(0.26, i * 0.349 + 0.05));
    pen.ball(flesh, 0, 0, 0.34, 0.31);
    for (let i = 0; i < 10; i++) seedOf(pen, h, ...polar(0.5, i * 0.628), 0.088, i * 0.628 + 1.571 + Math.PI, home(i % 4) ? (i % 2 ? 'sing' : 'smile') : 'sleep');
    // Whoever sings stands in the middle
    pen.box(wood, -0.2, 0.14, 0.4, 0.07, 0.02);
    if (home(0)) {
      worm(pen, h, red, [[-0.04, 0.14], [0.03, 0.04], [0, -0.08]], 0.12, 1, 'sing');
      wave(pen, line, 0, -0.04, 0.12);
    }
  } else if (kind === 6) {
    // The peach: a cave with a garden
    const skin: Dot[] = [[0, -0.76], [0.44, -0.86], [0.88, -0.4], [0.9, 0.2], [0.52, 0.76], [0, 0.96], [-0.52, 0.76], [-0.9, 0.2], [-0.88, -0.4], [-0.44, -0.86]];
    leafAndStalk(pen, p, -0.74, -0.06);
    pen.blob(lerpColor(pink, red, 0.35), skin);
    pen.blob(lerpColor(flesh, gold, 0.55), scaled(skin, 0.89), 0);
    pen.blob(lerpColor(red, gold, 0.3), [[0, -0.52], [0.34, -0.3], [0.42, 0.1], [0.22, 0.46], [0, 0.58], [-0.22, 0.46], [-0.42, 0.1], [-0.34, -0.3]], 0);
    pen.blob(cave, [[0, -0.42], [0.26, -0.24], [0.33, 0.1], [0.24, 0.36], [-0.24, 0.36], [-0.33, 0.1], [-0.26, -0.24]]);
    pen.disc(glow, 0, 0.08, 0.24, 0.26);
    lamp(pen, h, 0, -0.14, 0.08);
    pen.box(wood, -0.27, 0.28, 0.54, 0.07, 0.01);
    if (home(0)) snail(pen, h, -0.04, 0.18, 0.105, blue, flesh);
    windowAt(pen, h, 0.6, -0.12, 0.22, green);
    windowAt(pen, h, -0.6, -0.12, 0.22, green);
    if (home(1)) worm(pen, h, green, [[0.6, 0.02], [0.6, -0.1]], 0.09, 0);
    if (home(2)) worm(pen, h, gold, [[-0.6, 0.02], [-0.6, -0.1]], 0.09, 2, 'sing');
    for (const [x, y] of [[-0.44, 0.52], [-0.24, 0.68], [0.26, 0.68], [0.46, 0.52]]) {
      pen.line(green, 0.03, [x, y + 0.09], [x, y - 0.03]);
      for (let i = 0; i < 5; i++) pen.disc(red, ...polar(0.05, i * 1.257, x, y - 0.05), 0.036);
      pen.disc(white, x, y - 0.05, 0.028);
    }
  } else {
    // The pepper has the largest rooms and no furniture yet
    const skin: Dot[] = [[0, -0.66], [0.3, -0.84], [0.72, -0.72], [0.9, -0.2], [0.76, 0.5], [0.44, 0.9], [0.14, 0.76], [0, 0.86], [-0.14, 0.76], [-0.44, 0.9], [-0.76, 0.5], [-0.9, -0.2], [-0.72, -0.72], [-0.3, -0.84]];
    pen.blob(gold, skin);
    pen.limb(green, [[0, -0.64], [0.02, -0.84], [0.14, -0.98]], [0.1, 0.06, 0.08]);
    for (const s of [-1, 1]) pen.blob(cave, [[s * 0.1, -0.5], [s * 0.4, -0.66], [s * 0.7, -0.46], [s * 0.76, 0], [s * 0.58, 0.5], [s * 0.36, 0.7], [s * 0.1, 0.5]], 0);
    for (const s of [-1, 1]) pen.blob(glow, [[s * 0.14, -0.42], [s * 0.4, -0.56], [s * 0.62, -0.4], [s * 0.66, 0], [s * 0.5, 0.44], [s * 0.34, 0.58], [s * 0.14, 0.42]], 0);
    pen.blob(lerpColor(flesh, green, 0.4), [[0, -0.6], [0.13, -0.5], [0.09, -0.2], [0.12, 0.3], [0, 0.62], [-0.12, 0.3], [-0.09, -0.2], [-0.13, -0.5]]);
    for (const [k, x, y] of [[1, -0.02, -0.4], [2, 0.03, -0.14], [3, -0.03, 0.12], [1, 0.01, 0.37]] as const) seedOf(pen, h, x, y, 0.08, x * 6, home(k) ? 'smile' : 'sleep');
    ladder(pen, wood, [-0.38, 0.54], [-0.36, -0.14], 0.16);
    pen.box(wood, -0.64, -0.14, 0.5, 0.06, 0.01);
    if (home(0)) worm(pen, h, green, [[-0.3, -0.16], [-0.42, -0.2], [-0.46, -0.32]], 0.105, 3);
    pen.box(wood, 0.12, 0.1, 0.53, 0.06, 0.01);
    if (home(1)) wasp(pen, h, 0.42, -0.26, 0.1);
    if (home(2)) ant(pen, h, 0.4, 0.32, 0.075, red, 1);
  }
}

/** Round signs for the ends of the lines: pictures only */
function drawSign(pen: Pen, h: House, kind: number, rim: string) {
  const { p } = h;
  const { white, line, red, blue, green, gold, wood, look } = p;
  pen.ball(rim, 0, 0, 1);
  pen.ball(white, 0, 0, 0.82);
  const way = wrap(kind, 8);
  if (way === 0) {
    pen.poly(wood, [[-0.52, 0.46], [-0.52, 0.2], [-0.24, 0.2], [-0.24, -0.04], [0.04, -0.04], [0.04, -0.28], [0.52, -0.28], [0.52, 0.46]]);
  } else if (way === 1) {
    pen.line(line, 0.13, [0.18, 0.3], [0.18, -0.52], [0.46, -0.3]);
    pen.ball(line, -0.02, 0.34, 0.24, 0.18);
  } else if (way === 2) {
    pen.box(red, -0.54, -0.04, 1.08, 0.34, 0.08);
    pen.ball(light(look, blue, 0.7), -0.32, -0.1, 0.22, 0.14);
    for (const x of [-0.48, 0.48]) pen.line(wood, 0.12, [x, -0.36], [x, 0.46]);
  } else if (way === 3) {
    pen.poly(red, [[-0.62, -0.04], [0, -0.58], [0.62, -0.04]]);
    pen.box(gold, -0.42, -0.04, 0.84, 0.5, 0.02);
    pen.box(blue, -0.13, 0.12, 0.26, 0.34, 0.02);
  } else if (way === 4) {
    pen.blob(blue, [[-0.4, -0.24], [0.28, -0.24], [0.22, 0.26], [-0.06, 0.4], [-0.34, 0.26]]);
    pen.arc(blue, 0.1, 0.32, 0.02, 0.16, -1.4, 1.5);
    for (const x of [-0.2, 0.06]) pen.curve(line, 0.06, [[x, -0.34], [x + 0.08, -0.44], [x, -0.54], [x + 0.08, -0.64]]);
  } else if (way === 5) {
    pen.arc(gold, 0.14, -0.3, 0, 0.21, 0, TAU);
    pen.line(gold, 0.14, [-0.08, 0], [0.54, 0], [0.54, 0.22]);
    pen.line(gold, 0.12, [0.3, 0], [0.3, 0.2]);
  } else if (way === 6) ladder(pen, wood, [-0.14, 0.52], [0.14, -0.52], 0.44);
  else {
    pen.line(green, 0.1, [0, 0.52], [0, 0]);
    for (let i = 0; i < 6; i++) pen.disc(red, ...polar(0.24, i * 1.047, 0, -0.16), 0.17);
    pen.disc(gold, 0, -0.16, 0.15);
    pen.disc(green, 0.18, 0.28, 0.17, 0.08, -0.5);
  }
}

/** Where a line starts in each fruit: on the right and on the left */
const POINTS: readonly (readonly [Dot, Dot])[] = [
  [[0.76, -0.24], [-0.66, 0.04]], [[0.2, -0.4], [-0.5, 0.42]], [[0.6, 0.22], [-0.58, 0.22]], [[0.46, 0.42], [-0.5, 0.36]],
  [[0.5, 0.06], [-0.3, -0.06]], [[0.5, -0.14], [-0.5, 0.16]], [[0.66, -0.1], [-0.66, -0.02]], [[0.5, -0.2], [-0.5, -0.26]],
];

// scheme-mode: semantic — bg is the paper of the science board, foregrounds for skins, homes and signs
export const appleCoreDwellers: PatternGenerator = {
  name: 'apple-core-dwellers',
  displayName: 'Apple Core Dwellers',
  description:
    'The apple has been cut open for science, and it was inhabited: the worm shows his stairs, the seeds are a choir, a wasp has a flat with a view, and the label lines point at neighbours who wave.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fruitSize = getParam(options, paramDefs, 'fruitSize');
    const fruitKinds = Math.round(getParam(options, paramDefs, 'fruitKinds'));
    const dwellers = getParam(options, paramDefs, 'dwellers');

    const look = lookOf(bg, fgColors);
    const p = paintsOf(look);
    const { white, line, gold, red, wood, pool } = p;
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.248, 76);
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const fruits = deckOf(rand, 8);
    const signs = deckOf(rand, 8);
    const placeAt = forkPlaces(rand);
    const paper = night ? lerpColor(bg, pale, 0.05) : lerpColor(bg, single ? pale : light(look, gold, 0.8), 0.45);
    const { pen, hx, hy } = openScene(options, ctx, look, unit, 0.02);
    pen.flat(paper, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH * 0.5];
    const grid = lerpColor(paper, night ? pale : ink, 0.09);
    for (const i of repeats(offX, 0.34, hx)) pen.line(grid, i % 4 ? 0.012 : 0.026, [offX + i * 0.34, -hy - 0.1], [offX + i * 0.34, hy + 0.1]);
    for (const i of repeats(offY, 0.34, hy)) pen.line(grid, i % 4 ? 0.012 : 0.026, [-hx - 0.1, offY + i * 0.34], [hx + 0.1, offY + i * 0.34]);
    const flesh = lerpColor(white, gold, 0.18);
    const house = (home: House['home']): House => ({ p, flesh, cave: deep(look, wood, 0.35), glow: light(look, gold, 0.45), seed: distinct(flesh, [light(look, gold, 0.1), light(look, wood, 0.3)], 45), home });
    const mark = distinct(paper, [line, white], 90);

    for (const row of repeats(offY, HIGH, hy, HIGH * 0.8)) {
      const y = offY + row * HIGH;
      const shift = offX + wrap(row, 2) * WIDE * 0.5;
      const cols = repeats(shift, WIDE, hx, WIDE);
      const kindOf = (col: number) => dealt(fruits, wrap(col + row * 3 + Math.floor(first * 8), fruitKinds));
      for (const col of cols) {
        const own = rolls(placeAt(row, col), 6);
        const h = house((k) => own[wrap(k, 4)] <= dwellers);

        pen.at(shift + col * WIDE, y, fruitSize, (f) => drawFruit(f, h, kindOf(col)), (own[4] - 0.5) * 0.1);
      }
      for (const col of cols) {
        const x = shift + col * WIDE;
        const gap = x + WIDE * 0.5;
        const h = house(() => true);
        const [mine] = POINTS[kindOf(col)];
        const [, other] = POINTS[kindOf(col + 1)];
        const n = col * 2 + row * 3;
        for (const [i, from, to] of [[0, [x + mine[0] * fruitSize, y + mine[1] * fruitSize], [gap, y - 0.4]], [1, [x + WIDE + other[0] * fruitSize, y + other[1] * fruitSize], [gap, y + 0.36]]] as const) {
          const bend: Dot = [mix(from[0], to[0], 0.62), to[1]];
          pen.line(paper, 0.075, from, bend, to);
          pen.line(mark, 0.034, from, bend, to);
          pen.disc(paper, ...from, 0.055);
          pen.disc(mark, ...from, 0.04);
          pen.at(...to, 0.31, (s) => drawSign(s, h, dealt(signs, n + i), distinct(paper, [pool[wrap(n + i, pool.length)], red, line], 60)));
        }
        // An ant on its way to the neighbours
        const own = rolls(placeAt(row, col, 1), 3);
        if (own[0] <= dwellers) pen.at(gap + (own[1] - 0.5) * 0.3, y + 0.92, 1, (a) => {
          a.ctx.save();
          a.ctx.setLineDash([0.04, 0.05]);
          a.line(mark, 0.018, [-0.7, 0.16], [-0.3, 0.16]);
          a.ctx.restore();
          if (own[2] < 0.6) ant(a, h, 0, 0, 0.1, distinct(paper, [red, wood], 60), 1 + wrap(n, 2));
          else snail(a, h, 0, 0, 0.13, distinct(paper, [p.blue, red], 60), flesh);
        });
      }
    }
    ctx.restore();
  },
};
