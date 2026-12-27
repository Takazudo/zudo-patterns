import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bodySize', label: 'Body Size', min: 0.84, max: 1.1, step: 0.02, defaultValue: 1 },
  { type: 'slider', key: 'armTurns', label: 'Arm Turns', min: 0.6, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'members', label: 'Members', min: 0.75, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** The whole numbers from the first to the last place of a row that can show */
function span(from: number, to: number, step: number, shift: number, margin = 1): number[] {
  const first = Math.floor((from - shift) / step) - margin;
  const last = Math.ceil((to - shift) / step) + margin;
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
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

/** Colours from the palette with an even strength for large areas; at least four */
function dyes(look: Look, level = look.night ? 0.54 : 0.48): string[] {
  if (look.single) return [0.36, 0.62, 0.48, 0.76].map((by) => lerpColor(look.ink, look.pale, by));
  const list = [...new Set(look.brights)].map((color) => toned(look, color, level));
  while (list.length < 4) list.push(lerpColor(list[list.length - 1], list.length % 2 ? look.pale : look.ink, 0.32));
  return list;
}

/** The colours of `list` from a place on, clear of what lies behind first */
function turned(list: readonly string[], from: number): string[] {
  const start = wrap(Math.floor(from), list.length);
  return [...list.slice(start), ...list.slice(0, start)];
}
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

// ── The scene ─────────

/** The endless plane with the colours that most things on it need */
interface Kit extends Scene {
  look: Look;
  tone: Tone;
  cloths: readonly string[];
  white: string;
  line: string;
  gold: string;
  red: string;
  blue: string;
  green: string;
  wood: string;
  pink: string;
}

/** Puts the origin in the middle and makes one unit `share` of the short side. The caller restores the context. */
function openKit(ctx: Ctx, options: PatternOptions, granularity: number, share: number, smallest: number, rim: number): Kit {
  const { bg, fgColors } = setupPatternRender(ctx, options);
  const look = lookOf(bg, fgColors);
  const { ink, pale, single, night } = look;
  const tone = toneOf(look);
  return {
    ...openScene(options, ctx, look, unitOf(options, granularity, share, smallest), rim),
    look,
    tone,
    cloths: dyes(look, night ? 0.56 : 0.5),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    line: lerpColor(ink, near(look, 20, 0.2), 0.2),
    gold: tone(44, 0.74, 0.8),
    red: tone(4, 0.5, 0.4),
    blue: tone(212, 0.44, 0.34),
    green: tone(150, 0.44, 0.5),
    wood: tone(26, 0.44, 0.44),
    pink: tone(350, 0.7, 0.72),
  };
}

interface Skin {
  base: string;
  mark: string;
  design: number;
}

// ── Arms ─────────

/** An arm with suckers along one side */
function arm(pen: Pen, { base, mark }: Skin, points: readonly Dot[], widths: readonly number[], side: number) {
  pen.limb(base, points, widths);
  if (pen.pixel < 14) return;
  const spine = sampleLimb(points, widths, 5);
  for (let i = 2; i < spine.length - 1; i += 2) {
    const [x, y, w] = spine[i];
    const [px, py] = spine[i - 1];
    const a = Math.atan2(y - py, x - px) + (side * Math.PI) / 2;
    if (w > 0.06) pen.disc(mark, ...polar(w * 0.42, a, x, y), w * 0.36);
  }
}

/** Two arms meet between `from` and `to` and wind about each other. At every other crossing the first one is on top. */
function handshake(pen: Pen, from: Dot, to: Dot, one: Skin, two: Skin, turns: number, sag: number) {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const long = Math.hypot(dx, dy);
  const [nx, ny] = [-dy / long, dx / long];
  const twists = Math.max(2, Math.round(3 * turns));
  const [start, end] = [0.27, 0.73];
  const path = (sign: number) => {
    const points: Dot[] = [];
    const widths: number[] = [];
    const count = 9 + twists * 3;
    for (let i = 0; i <= count; i++) {
      const t = (i / count) * 0.8;
      const s = sign > 0 ? t : 1 - t;
      const inside = Math.min(1, Math.max(0, (s - start) / (end - start)));
      const wave = Math.sin(inside * twists * Math.PI) * 0.2 * sign;
      const bow = Math.sin(s * Math.PI) * sag;
      points.push([from[0] + dx * s + nx * wave, from[1] + dy * s + ny * wave + bow]);
      widths.push(mix(0.17, 0.075, t / 0.8));
    }
    return [points, widths] as const;
  };
  const [pa, wa] = path(1);
  const [pb, wb] = path(-1);
  arm(pen, one, pa, wa, 1);
  arm(pen, two, pb, wb, 1);
  // The crossings where the first arm lies on top again
  for (let k = 1; k < twists; k += 2) {
    const s = start + ((end - start) * k) / twists;
    const [x, y] = [from[0] + dx * s, from[1] + dy * s + Math.sin(s * Math.PI) * sag];
    pen.clip((c) => c.arc(x, y, Math.min(0.24, ((end - start) * long) / twists / 2), 0, TAU), () => arm(pen, one, pa, wa, 1));
  }
}

// ── The members. The arms begin at about (0, 0.25), the point of the hat is at (0, -1.5). ─────────

function squid(pen: Pen, kit: Kit, skin: Skin, feel: Feel, extra: number) {
  const { look, white, line, gold, red } = kit;
  const { base, mark, design } = skin;
  const fins: readonly Dot[] = [[0, -1.5], [0.66, -1.06], [0.4, -0.84], [-0.4, -0.84], [-0.66, -1.06]];
  pen.poly(deep(look, base, 0.18), fins);
  const cloak: readonly Dot[] = [[0, -1.56], [0.26, -1.2], [0.46, -0.72], [0.5, -0.2], [0.42, 0.18], [-0.42, 0.18], [-0.5, -0.2], [-0.46, -0.72], [-0.26, -1.2]];
  const hat = (c: Ctx) => traceSmooth(c, cloak);
  pen.form(base, hat);
  pen.clip(hat, () => {
    if (design === 0) for (const y of [-1.24, -0.98, -0.72]) pen.flat(mark, -0.7, y, 1.4, 0.12);
    else if (design === 1) for (const [x, y] of [[0, -1.24], [-0.2, -0.98], [0.2, -0.98], [0, -0.74], [-0.38, -0.7], [0.38, -0.7]]) pen.disc(mark, x, y, 0.09);
    else if (design === 2) for (const y of [-1.3, -1.02, -0.74]) pen.line(mark, 0.1, [-0.6, y + 0.24], [-0.3, y], [0, y + 0.24], [0.3, y], [0.6, y + 0.24]);
    else if (design === 3) for (const x of [-0.3, 0, 0.3]) pen.line(mark, 0.11, [x * 0.2, -1.6], [x, -0.64]);
    else if (design === 4) for (const [x, y] of [[0, -1.16], [-0.22, -0.82], [0.22, -0.82]]) pen.poly(mark, Array.from({ length: 10 }, (_, k): Dot => polar(k % 2 ? 0.07 : 0.16, (k / 10) * TAU - Math.PI / 2, x, y)), 0);
    else if (design === 5) pen.flat(mark, -0.7, -1.7, 1.4, 0.86);
    else if (design === 6) for (const [x, y] of [[0, -1.22], [-0.2, -0.94], [0.2, -0.94], [0, -0.68], [-0.4, -0.66], [0.4, -0.66]]) pen.facet(mark, [x, y - 0.13], [x + 0.11, y], [x, y + 0.13], [x - 0.11, y]);
    else for (let k = 0; k < 4; k++) pen.arc(mark, 0.08, 0, -0.5, 0.36 + k * 0.24, Math.PI, TAU);
  });
  // Large eyes
  for (const s of [-1, 1]) {
    pen.ball(white, s * 0.23, -0.3, 0.21, 0.23);
    if (feel === 'laugh') pen.arc(line, 0.065, s * 0.23, -0.26, 0.1, Math.PI, TAU);
    else {
      pen.disc(line, s * 0.21, -0.28, 0.115, 0.14);
      pen.disc(white, s * 0.21 + 0.04, -0.33, 0.045);
    }
    pen.disc(withAlpha(red, 0.55), s * 0.36, -0.04, 0.08, 0.05);
  }
  const dark = contrastingColor(base, [look.ink, look.pale]);
  if (feel === 'open') pen.disc(dark, 0, 0.02, 0.06, 0.07);
  else pen.arc(dark, 0.05, 0, -0.06, 0.1, 0.2, Math.PI - 0.2);
  // The badge of the club, a tie or a glass in one eye
  if (extra === 0) {
    for (const s of [-1, 1]) pen.poly(red, [[0, 0.22], [s * 0.24, 0.09], [s * 0.24, 0.35]], 0.035);
    pen.ball(red, 0, 0.22, 0.065);
  } else if (extra === 1) {
    pen.arc(gold, 0.05, 0.23, -0.3, 0.24, 0, TAU);
    pen.curve(gold, 0.035, [[0.44, -0.2], [0.52, 0.02], [0.42, 0.18]]);
  } else if (extra === 2) {
    pen.box(line, -0.24, -1.84, 0.48, 0.4, 0.03, 0.04);
    pen.limb(line, [[-0.38, -1.42], [0.38, -1.42]], [0.055, 0.055]);
    pen.flat(red, -0.22, -1.56, 0.44, 0.1);
  } else if (extra === 3) pen.poly(gold, Array.from({ length: 10 }, (_, k): Dot => polar(k % 2 ? 0.075 : 0.17, (k / 10) * TAU - Math.PI / 2, -0.34, 0.12)), 0.03);
}

function crab(pen: Pen, kit: Kit, shell: string) {
  const { look, white, line } = kit;
  for (const s of [-1, 1]) for (const k of [0, 1, 2]) pen.limb(deep(look, shell, 0.2), [[s * 0.4, -0.1 + k * 0.07], [s * (0.78 - k * 0.08), 0.06 + k * 0.12], [s * (0.72 - k * 0.12), 0.34 + k * 0.08]], [0.075, 0.06, 0.03]);
  for (const s of [-1, 1]) pen.line(shell, 0.1, [s * 0.2, -0.4], [s * 0.22, -0.72]);
  pen.blob(shell, [[-0.6, -0.26], [-0.34, -0.54], [0.34, -0.54], [0.6, -0.26], [0.4, 0.16], [-0.4, 0.16]]);
  for (const [x, y] of [[-0.3, 0.02], [0, 0.08], [0.3, 0.02]]) pen.disc(light(look, shell, 0.35), x, y, 0.06);
  for (const s of [-1, 1]) {
    pen.ball(white, s * 0.22, -0.78, 0.17, 0.18);
    pen.disc(line, s * 0.2, -0.76, 0.09, 0.11);
  }
  pen.arc(contrastingColor(shell, [look.ink, look.pale]), 0.055, 0, -0.24, 0.16, 0.2, Math.PI - 0.2);
}

function claw(pen: Pen, shell: string, at: Dot, turn: number) {
  pen.at(at[0], at[1], 1, (p) => {
    p.blob(shell, [[-0.12, 0.1], [-0.28, -0.12], [-0.2, -0.4], [-0.02, -0.16]]);
    p.blob(shell, [[0.12, 0.1], [0.28, -0.12], [0.18, -0.36], [0.0, -0.12]]);
    p.ball(shell, 0, 0.06, 0.17, 0.14);
  }, turn);
}

const [WIDE, HIGH] = [3.5, 2.9];

// scheme-mode: semantic — bg darkens to the club room under water, foregrounds are the skins
export const tentacleHandshakeClub: PatternGenerator = {
  name: 'tentacle-handshake-club',
  displayName: 'Tentacle Handshake Club',
  description:
    'In the club of the squids everybody is greeted properly, arm by arm, and that takes the whole evening. One has shaken his own hand, a crab has only two to give, and a newcomer was knotted in by accident and elected.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const kit = openKit(ctx, options, getParam(options, paramDefs, 'granularity'), 0.128, 29, 0.048);
    const bodySize = getParam(options, paramDefs, 'bodySize');
    const armTurns = getParam(options, paramDefs, 'armTurns');
    const members = getParam(options, paramDefs, 'members');
    const { pen, hx, hy, see, look, tone, cloths, white, line, gold, red } = kit;
    const { night, bg, pale, ink, brights } = look;
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, 8);

    const sea = night ? lerpColor(bg, tone(200, 0.3, 0.3), 0.3) : lerpColor(ink, tone(205, 0.4, 0.4), 0.42);
    const calm = lerpColor(sea, pale, 0.07);
    const skins = [...cloths, gold, tone(18, 0.66, 0.66), tone(330, 0.72, 0.72), light(look, tone(170, 0.6, 0.6), 0.3)].map((color) => distinct(sea, [toned(look, color, Math.max(0.5, lightness(color) / 21)), pale], 90));
    const skinOf = (n: number): Skin => {
      const base = skins[wrap(n * 3, skins.length)];
      return { base, mark: distinct(base, [...turned([white, gold, ...brights], n), pale, ink], 80), design: dealt(deck, n) };
    };
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    pen.flat(sea, -hx, -hy, hx * 2, hy * 2);
    const rows = span(-hy, hy, HIGH, offY, 1);
    const shiftOf = (j: number) => offX + wrap(j, 2) * WIDE * 0.5;
    const serial = (i: number, j: number) => i * 2 + j * 5 + Math.floor(first * 60);
    // Large calm rounds behind each member
    for (const j of rows) for (const i of span(-hx, hx, WIDE, shiftOf(j), 1)) {
      const [x, y] = [shiftOf(j) + i * WIDE, offY + j * HIGH];
      if (see(x, y, 2)) pen.disc(calm, x, y - 0.55, 1.5);
    }
    // The gaps: lamps, drinks and bubbles
    for (const j of rows) for (const i of span(-hx, hx, WIDE, shiftOf(j), 1)) {
      const [x, y] = [shiftOf(j) + (i + 0.5) * WIDE, offY + j * HIGH - 0.78];
      if (!see(x, y, 1)) continue;
      const own = rolls(place(i, j, 7), 3);
      if (wrap(i + j, 2)) {
        // A lamp of the sea
        pen.line(line, 0.06, [x, y - 0.62], [x, y - 0.3]);
        pen.disc(withAlpha(gold, 0.16), x, y + 0.02, 0.62);
        pen.poly(distinct(sea, [cloths[Math.floor(own[0] * cloths.length)], pale], 80), [[x - 0.14, y - 0.32], [x + 0.14, y - 0.32], [x + 0.36, y], [x - 0.36, y]]);
        pen.form(lerpColor(gold, white, 0.4), (c) => {
          c.arc(x, y, 0.17, 0, Math.PI);
          c.closePath();
        });
      } else pen.at(x, y, 1, (p) => {
        p.poly(lerpColor(sea, pale, 0.5), [[-0.32, -0.34], [0.32, -0.34], [0, 0.06]]);
        p.facet(distinct(sea, [red, gold, pale], 80), [-0.22, -0.22], [0.22, -0.22], [0, 0.04]);
        p.line(pale, 0.06, [0, 0.06], [0, 0.36]);
        p.limb(pale, [[-0.16, 0.38], [0.16, 0.38]], [0.045, 0.045], 0);
        p.ball(gold, 0.2, -0.38, 0.11);
      });
      for (const [dx, dy, r] of [[-0.6, -0.36, 0.09], [0.6, 0.2, 0.07], [0.52, -0.52, 0.05]]) pen.arc(lerpColor(sea, pale, 0.4), 0.04, x + dx, y + dy, r, 0, TAU);
    }
    interface Member { x: number; y: number; kind: 'squid' | 'crab' | 'none'; skin: Skin; own: number[]; n: number }
    const memberOf = (i: number, j: number): Member => {
      const own = rolls(place(i, j), 6);
      const n = serial(i, j);
      return { x: shiftOf(j) + i * WIDE, y: offY + j * HIGH, kind: own[0] > members ? 'none' : wrap(n, 9) === 4 ? 'crab' : 'squid', skin: skinOf(n), own, n };
    };
    const shell = distinct(sea, [red, gold, pale], 80);
    const crabSkin: Skin = { base: shell, mark: light(look, shell, 0.4), design: 0 };
    const join = (a: Member, b: Member, da: Dot, db: Dot, sag: number, key: number) => {
      const [from, to]: [Dot, Dot] = [[a.x + da[0] * bodySize, a.y + da[1] * bodySize], [b.x + db[0] * bodySize, b.y + db[1] * bodySize]];
      const [mx, my] = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2 + sag];
      if (!see(mx, my, 1.8)) return;
      if (a.kind === 'none' && b.kind === 'none') return;
      if (a.kind !== 'none' && b.kind !== 'none') {
        handshake(pen, from, to, a.kind === 'crab' ? crabSkin : a.skin, b.kind === 'crab' ? crabSkin : b.skin, armTurns, sag);
        if (key % 11 === 3) {
          // Knotted in by accident, and elected
          pen.at(mx, my, 1, (p) => {
            const fish = distinct(sea, [gold, red, pale], 80);
            p.poly(fish, [[-0.34, 0.02], [-0.66, -0.24], [-0.6, 0.02], [-0.66, 0.28]]);
            p.ball(fish, 0.04, 0, 0.46, 0.31);
            p.ball(white, 0.24, -0.1, 0.11);
            p.disc(line, 0.25, -0.09, 0.06);
            p.disc(line, 0.42, 0.08, 0.05);
            for (const x of [-0.2, 0]) p.limb((x ? a : b).skin.base, [[x - 0.03, -0.34], [x + 0.03, 0.34]], [0.075, 0.075]);
            p.ball(red, 0.22, 0.2, 0.13);
            p.ball(white, 0.22, 0.2, 0.06, undefined, 0, 0);
            for (const s of [-1, 1]) p.poly(red, [[0.22 + s * 0.02, 0.3], [0.22 + s * 0.15, 0.52], [0.22 + s * 0.02, 0.48]], 0.025);
          });
        }
        return;
      }
      // Nobody is there: a polite wave
      const [m, start, way] = a.kind !== 'none' ? [a, from, 1] : [b, to, -1];
      const [ux, uy] = [(to[0] - from[0]) * way, (to[1] - from[1]) * way];
      arm(pen, m.kind === 'crab' ? crabSkin : m.skin, [start, [start[0] + ux * 0.2, start[1] + uy * 0.2 + 0.1], [start[0] + ux * 0.36, start[1] + uy * 0.3 - 0.1], [start[0] + ux * 0.34, start[1] + uy * 0.3 - 0.42], [start[0] + ux * 0.24, start[1] + uy * 0.3 - 0.4]], [0.17, 0.15, 0.12, 0.09, 0.06], way);
    };
    for (const j of rows) {
      const cols = span(-hx, hx, WIDE, shiftOf(j), 2);
      const list = cols.map((i) => memberOf(i, j));
      const odd = wrap(j, 2);
      // Arms down to the next row, then along the row, then the bodies over all of them
      for (const [c, m] of list.entries()) {
        const i = cols[c];
        const key = Math.abs(m.n * 7 + j);
        join(m, memberOf(i + odd - 1, j + 1), [-0.22, 0.2], [-0.02 + 0.42, -0.02], 0, key + 1);
        join(m, memberOf(i + odd, j + 1), [0.22, 0.2], [0.02 - 0.42, -0.02], 0, key + 2);
      }
      for (let c = 0; c + 1 < list.length; c++) join(list[c], list[c + 1], [0.36, 0.1], [-0.36, 0.1], 0.18, Math.abs(list[c].n * 5));
      for (const m of list) {
        if (!see(m.x, m.y - 0.6, 1.6)) continue;
        if (m.kind === 'none') {
          // Somebody is late: a table with two drinks waits
          pen.at(m.x, m.y, 1, (p) => {
            const top = lerpColor(sea, pale, 0.42);
            p.limb(top, [[0, 0.02], [0, 0.66]], [0.09, 0.09]);
            p.ball(top, 0, 0.7, 0.42, 0.11);
            p.ball(lerpColor(sea, pale, 0.62), 0, -0.04, 0.86, 0.2);
            for (const s of [-0.36, 0.36]) {
              p.poly(distinct(sea, [s < 0 ? gold : red, pale], 60), [[s - 0.16, -0.62], [s + 0.16, -0.62], [s + 0.11, -0.1], [s - 0.11, -0.1]]);
              p.line(pale, 0.05, [s + 0.02, -0.5], [s + 0.18, -0.92]);
            }
          });
          continue;
        }
        pen.at(m.x, m.y, bodySize, (p) => {
          if (m.kind === 'crab') {
            crab(p, kit, shell);
            claw(p, shell, [-0.74, -0.42], -0.5);
            claw(p, shell, [0.74, -0.42], 0.5);
            return;
          }
          const alone = wrap(m.n, 7) === 2;
          squid(p, kit, m.skin, alone ? 'open' : (['smile', 'laugh', 'smile', 'open'] as const)[Math.floor(m.own[1] * 4)], Math.floor(m.own[2] * 5));
          if (alone) {
            // Has met himself, and is pleased
            arm(p, m.skin, [[-0.3, 0.16], [-0.72, 0.34], [-0.4, 0.62], [0.02, 0.5], [0.22, 0.6]], [0.13, 0.12, 0.11, 0.1, 0.06], 1);
            arm(p, m.skin, [[0.3, 0.16], [0.72, 0.34], [0.4, 0.64], [-0.04, 0.62], [-0.2, 0.46]], [0.13, 0.12, 0.11, 0.1, 0.06], -1);
          }
        });
      }
    }
    ctx.restore();
  },
};
