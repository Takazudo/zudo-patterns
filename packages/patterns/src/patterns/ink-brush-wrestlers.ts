import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'wrestlerSize', label: 'Wrestler Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'strokeWidth', label: 'Stroke Width', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'poses', label: 'Poses', min: 0, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── The brush ─────────

const WIDE = 3.25;
const HIGH = 2.3;

/** Always the same hairs, as it is always the same brush */
const HAIRS = Array.from({ length: 23 }, (_, i) => Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1);

interface Desk {
  look: Look;
  paper: string;
  inks: readonly [string, string, string];
  red: string;
  /** Width of all strokes */
  wide: number;
}

/** One stroke: wet at the start, dry hairs at the end */
function brush(pen: Pen, desk: Desk, color: string, points: readonly Dot[], half: number, dry = 0.3, shift = 0) {
  const { ctx, pixel } = pen;
  const w = half * desk.wide;
  const spots = sampleLimb(points, [0], pixel > 60 ? 9 : 5);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  const at = (t: number, across: number): Dot => {
    const place = Math.min(last, t * last);
    const i = Math.min(last - 1, Math.floor(place));
    const f = place - i;
    const [x, y] = [mix(spots[i][0], spots[i + 1][0], f), mix(spots[i][1], spots[i + 1][1], f)];
    return [x + Math.sin(heading[i]) * across, y - Math.cos(heading[i]) * across];
  };
  const wet = 1 - dry;
  const steps = Math.max(4, Math.round(last * wet));
  const side = (s: number) => Array.from({ length: steps + 1 }, (_, i) => {
    const t = (i / steps) * wet;
    return at(t, s * w * (0.8 + 0.2 * Math.min(1, t * 7) + (HAIRS[(i + shift + (s > 0 ? 7 : 0)) % 23] - 0.5) * 0.07));
  });
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const p of side(1)) ctx.lineTo(...p);
  for (const p of side(-1).reverse()) ctx.lineTo(...p);
  ctx.closePath();
  ctx.fill();
  // The round start of the brush
  pen.disc(color, ...at(0.012, 0), w * 0.86);
  const hairs = Math.max(4, Math.min(13, Math.round((w * pixel) / 1.6)));
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineWidth = ((w * 2) / hairs) * 0.86;
  ctx.beginPath();
  for (let k = 0; k < hairs; k++) {
    const across = ((k + 0.5) / hairs - 0.5) * 2 * w * 0.96;
    const until = wet + dry * (0.35 + HAIRS[(k * 5 + shift) % 23] * 0.72);
    ctx.moveTo(...at(wet - 0.04, across));
    for (let i = 1; i <= 5; i++) ctx.lineTo(...at(Math.min(1, mix(wet, until, i / 5)), across * (1 + i * 0.012)));
  }
  ctx.stroke();
  // Where the hairs have parted, the paper shows
  if (w * pixel < 4) return;
  ctx.strokeStyle = desk.paper;
  ctx.lineWidth = Math.max(0.012, 0.7 / pixel);
  ctx.beginPath();
  for (let k = 0; k < 5; k++) {
    const across = (HAIRS[(k * 3 + shift) % 23] - 0.5) * 1.7 * w;
    const from = wet * (0.42 + HAIRS[(k * 7 + shift) % 23] * 0.4);
    for (let i = 0; i <= 5; i++) {
      const p = at(Math.min(1, mix(from, wet + dry * 0.5, i / 5)), across);
      if (i) ctx.lineTo(...p);
      else ctx.moveTo(...p);
    }
  }
  ctx.stroke();
}
const splash = (pen: Pen, color: string, x: number, y: number, size: number, turn: number) => {
  pen.disc(color, x, y, 0.05 * size);
  for (let k = 0; k < 5; k++) pen.disc(color, ...polar((0.1 + HAIRS[k + 3] * 0.14) * size, turn + k * 1.3, x, y), (0.014 + HAIRS[k + 9] * 0.02) * size);
};

// ── Wrestlers. The belly is one stroke. ─────────

type Beast = 'man' | 'bear' | 'rabbit' | 'cat' | 'pig' | 'dog';

type Face = 'grim' | 'shut' | 'laugh' | 'wide' | 'puff';

interface Fighter {
  belly: Dot;
  /** Half the belly */
  size?: number;
  head: Dot;
  /** Looks to the right (1) or to the left */
  way: 1 | -1;
  tilt?: number;
  arms: readonly (readonly Dot[])[];
  legs: readonly (readonly Dot[])[];
  face: Face;
  /** Where the belly stroke starts */
  from?: number;
  /** Turn of the belt */
  belt?: number;
  /** Not finished yet */
  only?: 'belly';
}

function head(pen: Pen, desk: Desk, color: string, kind: Beast, way: number, tilt: number, mood: Face) {
  const { paper, red } = desk;
  const r = 0.27;
  const dark = kind === 'bear';
  const line = dark ? paper : desk.inks[0];
  // Ears are single dabs
  if (kind === 'bear') for (const s of [-1, 1]) pen.disc(color, s * 0.2, -0.22, 0.09);
  if (kind === 'rabbit') for (const s of [-1, 1]) brush(pen, desk, color, [[s * 0.1, -0.2], [s * 0.13, -0.42], [s * 0.2 - way * 0.08, -0.6]], 0.062, 0.2, 3);
  if (kind === 'cat') for (const s of [-1, 1]) pen.facet(color, [s * 0.05, -0.22], [s * 0.22, -0.42], [s * 0.27, -0.12]);
  if (kind === 'pig') for (const s of [-1, 1]) pen.facet(color, [s * 0.06, -0.22], [s * 0.3, -0.34], [s * 0.25, -0.12]);
  if (kind === 'dog') for (const s of [-1, 1]) brush(pen, desk, color, [[s * 0.18, -0.2], [s * 0.32, -0.1], [s * 0.31, 0.08]], 0.066, 0.2, 5);
  pen.disc(dark ? color : paper, 0, 0, r, r * 0.96);
  if (!dark) brush(pen, desk, color, Array.from({ length: 8 }, (_, i) => polar(r * 0.96, tilt + 2.4 + i * 0.86)), 0.036, 0.16, 1);
  if (kind === 'man') {
    // Hair in one dab, and the knot
    pen.blob(color, [[-0.27, -0.06], [-0.22, -0.24], [0, -0.32], [0.22, -0.24], [0.27, -0.06], [0.12, -0.17], [-0.12, -0.17]], 0);
    brush(pen, desk, color, [[-way * 0.04, -0.3], [-way * 0.02, -0.4], [way * 0.12, -0.38]], 0.05, 0.25, 2);
  }
  const dx = way * 0.075;
  for (const s of [-1, 1]) {
    const x = dx + s * 0.09;
    if (mood === 'shut' || mood === 'laugh') pen.arc(line, 0.03, x, 0.005, 0.038, Math.PI + 0.1, TAU - 0.1);
    else pen.disc(line, x, -0.005, mood === 'wide' ? 0.036 : 0.026, mood === 'wide' ? 0.046 : 0.032);
    if (mood === 'grim') pen.line(line, 0.03, [x + s * 0.055, -0.1], [x - s * 0.03, -0.06]);
    pen.disc(withAlpha(red, 0.5), dx + s * 0.16, 0.085, mood === 'puff' ? 0.055 : 0.038, mood === 'puff' ? 0.05 : 0.028);
  }
  if (kind === 'pig') {
    pen.ball(paper, dx * 1.5, 0.07, 0.07, 0.05, 0, 0.02);
    for (const s of [-1, 1]) pen.disc(line, dx * 1.5 + s * 0.024, 0.07, 0.011, 0.018);
  } else if (kind !== 'man') pen.disc(line, dx * 1.4, 0.06, 0.03, 0.022);
  const my = 0.12;
  if (mood === 'laugh' || mood === 'wide') pen.disc(line, dx * 1.3, my + 0.03, mood === 'laugh' ? 0.06 : 0.034, 0.042);
  else if (mood === 'puff') pen.line(line, 0.026, [dx * 1.3 - 0.03, my + 0.02], [dx * 1.3 + 0.03, my + 0.02]);
  else if (mood === 'grim') pen.arc(line, 0.026, dx * 1.3, my + 0.06, 0.05, Math.PI + 0.3, TAU - 0.3);
  else pen.arc(line, 0.026, dx * 1.3, my - 0.02, 0.05, 0.3, Math.PI - 0.3);
}

function fighter(pen: Pen, desk: Desk, color: string, kind: Beast, it: Fighter) {
  const { belly: [x, y], size = 0.5, from = 2.2, belt = 0, way, tilt = 0 } = it;
  const { paper } = desk;
  if (it.only !== 'belly') {
    brush(pen, desk, color, it.arms[0], 0.08, 0.16, 4);
    it.legs.forEach((leg, i) => {
      brush(pen, desk, color, leg, 0.115, 0.14, i * 5);
      const [fx, fy] = leg[leg.length - 1];
      pen.disc(color, fx + way * 0.05, fy, 0.12 * Math.sqrt(desk.wide), 0.06);
    });
  }
  pen.disc(paper, x, y, size * 0.98, size * 0.94);
  // All around in one breath
  brush(pen, desk, color, Array.from({ length: 11 }, (_, i) => polar(size * (0.9 - i * 0.006), from + i * 0.605, x, y)), 0.125, 0.3, 8);
  if (it.only === 'belly') return;
  pen.disc(color, x + way * size * 0.3, y + size * 0.12, 0.024);
  // The belt is the only colour
  pen.at(x, y, 1, (p) => {
    brush(p, desk, desk.red, [[-size * 0.96, size * 0.34], [-size * 0.4, size * 0.56], [size * 0.3, size * 0.56], [size * 0.94, size * 0.3]], 0.085, 0.12, 6);
    brush(p, desk, desk.red, [[way * size * 0.2, size * 0.6], [way * size * 0.26, size * 0.96]], 0.06, 0.4, 2);
  }, belt);
  pen.at(...it.head, 1, (p) => head(p, desk, color, kind, way, tilt, it.face), tilt);
  brush(pen, desk, color, it.arms[1], 0.085, 0.14, 9);
  const hand = it.arms[1][it.arms[1].length - 1];
  pen.disc(color, ...hand, 0.09 * Math.sqrt(desk.wide));
}
const flipped = (it: Fighter, change: Partial<Fighter> = {}): Fighter => {
  const back = (list: readonly (readonly Dot[])[]) => list.map((line) => line.map(([x, y]): Dot => [-x, y]));
  return { ...it, belly: [-it.belly[0], it.belly[1]], head: [-it.head[0], it.head[1]], way: it.way > 0 ? -1 : 1, tilt: -(it.tilt ?? 0), belt: -(it.belt ?? 0), arms: back(it.arms), legs: back(it.legs), from: Math.PI - (it.from ?? 2.2), ...change };
};

const PUSH: Fighter = {
  belly: [-0.52, -0.62], head: [-0.36, -1.24], way: 1, tilt: 0.16, face: 'grim', belt: -0.06,
  arms: [[[-0.5, -1.0], [-0.1, -1.16], [0.3, -1.08]], [[-0.6, -0.92], [-0.14, -0.94], [0.3, -0.82]]], legs: [[[-0.72, -0.36], [-0.98, -0.2], [-1.1, -0.03]], [[-0.44, -0.3], [-0.3, -0.18], [-0.36, -0.03]]],
};
const LEAN: Fighter = { ...PUSH, belly: [-0.5, -0.6], head: [-0.2, -1.2], tilt: 0.3, face: 'shut', arms: [[[-0.4, -0.96], [0.0, -1.02], [0.44, -0.82]], [[-0.62, -0.88], [-0.2, -0.76], [0.2, -0.66]]] };
const START: Fighter = {
  belly: [-0.76, -0.56], head: [-0.42, -1.04], way: 1, tilt: 0.22, face: 'grim',
  arms: [[[-0.6, -0.86], [-0.3, -0.5], [-0.24, -0.06]], [[-0.84, -0.8], [-0.5, -0.46], [-0.46, -0.05]]], legs: [[[-0.98, -0.36], [-1.24, -0.32], [-1.2, -0.03]], [[-0.78, -0.26], [-0.94, -0.2], [-0.84, -0.03]]],
};
const BUMP: Fighter = {
  belly: [-0.53, -0.86], head: [-0.72, -1.46], way: 1, tilt: -0.2, face: 'wide',
  arms: [[[-0.4, -1.22], [-0.2, -1.46], [-0.24, -1.7]], [[-0.86, -1.12], [-1.12, -1.2], [-1.24, -1.44]]], legs: [[[-0.72, -0.5], [-0.98, -0.36], [-1.14, -0.44]], [[-0.44, -0.44], [-0.56, -0.24], [-0.76, -0.16]]],
};

interface Hold {
  pair: readonly Fighter[];
  after?: (pen: Pen, desk: Desk) => void;
}
const marks = (pen: Pen, color: string, x: number, y: number, r: number, from: number, to: number, count: number) => {
  for (let i = 0; i < count; i++) {
    const a = mix(from, to, i / (count - 1));
    pen.line(color, 0.05, polar(r, a, x, y), polar(r + 0.16, a, x, y));
  }
};
const HOLDS: readonly Hold[] = [
  { pair: [PUSH, flipped(PUSH, { face: 'puff' })] },
  { // Up with him
    pair: [
      { belly: [0.12, -1.42], size: 0.42, head: [0.74, -1.56], way: 1, tilt: 0.3, face: 'wide', belt: 1.4, arms: [[[0.36, -1.62], [0.62, -1.9], [0.84, -1.94]], [[0.42, -1.3], [0.72, -1.2], [0.96, -1.28]]], legs: [[[-0.2, -1.5], [-0.5, -1.62], [-0.78, -1.56]], [[-0.2, -1.32], [-0.52, -1.3], [-0.74, -1.18]]] },
      { belly: [0, -0.52], size: 0.46, head: [0, -0.92], way: 1, face: 'puff', arms: [[[-0.32, -0.76], [-0.56, -1.0], [-0.3, -1.3]], [[0.32, -0.76], [0.6, -0.98], [0.44, -1.26]]], legs: [[[-0.26, -0.28], [-0.46, -0.18], [-0.44, -0.03]], [[0.26, -0.28], [0.44, -0.18], [0.4, -0.03]]] },
    ],
  },
  { // Has the leg and does not know what now
    pair: [
      { belly: [0.62, -0.78], head: [0.78, -1.4], way: -1, tilt: 0.14, face: 'wide', arms: [[[0.4, -1.1], [0.2, -1.36], [0.3, -1.6]], [[0.96, -1.06], [1.26, -1.2], [1.36, -1.44]]], legs: [[[0.72, -0.44], [0.8, -0.24], [0.76, -0.03]], [[0.34, -0.52], [0.0, -0.44], [-0.26, -0.56]]] },
      { belly: [-0.76, -0.52], size: 0.46, head: [-0.42, -0.94], way: 1, tilt: 0.3, face: 'laugh', arms: [[[-0.5, -0.76], [-0.24, -0.62], [-0.08, -0.4]], [[-0.7, -0.64], [-0.4, -0.42], [-0.14, -0.62]]], legs: [[[-0.98, -0.32], [-1.22, -0.2], [-1.26, -0.03]], [[-0.7, -0.26], [-0.6, -0.14], [-0.66, -0.03]]] },
    ],
  },
  { pair: [BUMP, flipped(BUMP)], after: (pen, desk) => { marks(pen, desk.red, 0, -0.86, 0.6, -1.95, -1.2, 4); marks(pen, desk.red, 0, -0.86, 0.6, 1.2, 1.95, 4); } },
  { pair: [START, flipped(START)] },
  { // Fell asleep in the middle of it
    pair: [LEAN, flipped(LEAN, { face: 'shut' })],
    after: (pen, desk) => { for (const [x, y, r] of [[0.06, -1.62, 0.05], [0.18, -1.78, 0.08], [0.36, -1.94, 0.11]]) pen.arc(desk.inks[1], 0.034, x, y, r, 0, 5.4); },
  },
  { // Over the back
    pair: [
      { belly: [0.42, -1.1], size: 0.44, head: [0.78, -0.62], way: 1, tilt: 2.5, face: 'wide', belt: 2.5, arms: [[[0.5, -0.8], [0.5, -0.5], [0.4, -0.3]], [[0.78, -0.96], [1.08, -0.72], [1.1, -0.44]]], legs: [[[0.2, -1.36], [0.08, -1.62], [0.24, -1.84]], [[0.42, -1.42], [0.52, -1.66], [0.74, -1.78]]] },
      { belly: [-0.42, -0.6], head: [-0.06, -1.02], way: 1, tilt: 0.42, face: 'grim', arms: [[[-0.2, -0.86], [0.08, -0.7], [0.36, -0.76]], [[-0.44, -0.94], [-0.1, -1.36], [0.26, -1.3]]], legs: [[[-0.68, -0.36], [-0.9, -0.2], [-0.94, -0.03]], [[-0.3, -0.28], [-0.14, -0.18], [-0.14, -0.03]]] },
    ],
  },
  { // By the belt, and away
    pair: [
      { belly: [0.62, -0.66], size: 0.46, head: [0.98, -1.2], way: 1, tilt: 0.24, face: 'wide', arms: [[[0.84, -0.94], [1.14, -0.96], [1.34, -1.1]], [[0.6, -0.92], [0.94, -0.72], [1.24, -0.7]]], legs: [[[0.42, -0.4], [0.18, -0.26], [0.0, -0.32]], [[0.78, -0.36], [1.0, -0.2], [1.06, -0.03]]] },
      { belly: [-0.8, -0.56], size: 0.46, head: [-0.88, -1.16], way: 1, tilt: -0.16, face: 'grim', arms: [[[-0.56, -0.84], [-0.24, -0.72], [0.12, -0.52]], [[-0.9, -0.82], [-0.4, -0.66], [0.1, -0.44]]], legs: [[[-1.0, -0.32], [-1.04, -0.16], [-0.88, -0.03]], [[-0.62, -0.28], [-0.42, -0.18], [-0.3, -0.04]]] },
    ],
    after: (pen, desk) => brush(pen, desk, desk.red, [[0.08, -0.48], [0.24, -0.5], [0.4, -0.46]], 0.07, 0.1),
  },
  { // This is not in the rules
    pair: [
      { belly: [0.4, -0.46], head: [1.0, -0.38], way: -1, tilt: 1.2, face: 'laugh', belt: 1.3, arms: [[[0.72, -0.66], [0.96, -0.86], [1.16, -0.84]], [[0.7, -0.4], [0.76, -0.12], [1.0, -0.06]]], legs: [[[0.08, -0.62], [-0.16, -0.9], [-0.1, -1.16]], [[0.02, -0.34], [-0.28, -0.42], [-0.42, -0.64]]] },
      { belly: [-0.94, -0.5], size: 0.43, head: [-0.76, -1.04], way: 1, tilt: 0.14, face: 'laugh', arms: [[[-0.7, -0.74], [-0.5, -0.8], [-0.28, -0.74]], [[-0.8, -0.66], [-0.5, -0.5], [-0.2, -0.6]]], legs: [[[-1.1, -0.28], [-1.22, -0.14], [-1.12, -0.03]], [[-0.78, -0.24], [-0.7, -0.12], [-0.6, -0.03]]] },
    ],
    after: (pen, desk) => { brush(pen, desk, desk.inks[1], [[-0.24, -0.72], [-0.12, -0.84], [-0.02, -1.02]], 0.05, 0.7); marks(pen, desk.inks[1], -0.08, -1.2, 0.16, -2.6, -0.6, 4); },
  },
  { // The brush has not decided who will win
    pair: [PUSH, flipped(PUSH, { only: 'belly' })],
    after: (pen, desk) => {
      const { look } = desk;
      pen.at(0.92, -0.98, 1, (p) => {
        p.limb(look.single ? desk.inks[2] : near(look, 34, 0.68), [[0.0, -0.3], [0.02, -1.05]], [0.075, 0.05], 0.034);
        p.box(desk.red, -0.085, -0.38, 0.17, 0.12, 0.03, 0.03);
        p.form(desk.inks[0], (c) => {
          c.moveTo(-0.1, -0.27);
          c.bezierCurveTo(-0.2, -0.04, -0.08, 0.1, -0.02, 0.26);
          c.bezierCurveTo(0.06, 0.1, 0.2, -0.04, 0.1, -0.27);
        }, 0);
        for (const s of [-1, 1]) p.disc(desk.paper, s * 0.045, -0.12, 0.026, 0.034);
        p.arc(desk.paper, 0.022, 0, -0.06, 0.036, 0.3, Math.PI - 0.3);
      }, 0.5);
    },
  },
];

/** Sits on its pad and judges */
function judge(pen: Pen, desk: Desk) {
  const [ink, grey] = desk.inks;
  for (const s of [-1, 1]) brush(pen, desk, ink, [[s * 0.1, -0.2], [s * 0.34, -0.3], [s * 0.26, -0.03]], 0.06, 0.16, s + 4);
  brush(pen, desk, grey, [[0, -0.5], [-0.02, -0.26], [0, -0.06]], 0.2, 0.1, 3);
  for (const s of [-1, 1]) pen.disc(ink, s * 0.13, -0.66, 0.09);
  pen.disc(ink, 0, -0.55, 0.24, 0.16);
  for (const s of [-1, 1]) {
    pen.disc(desk.paper, s * 0.13, -0.67, 0.052);
    pen.disc(ink, s * 0.13, -0.66, 0.026);
  }
  pen.arc(desk.paper, 0.028, 0, -0.62, 0.13, 0.4, Math.PI - 0.4);
  brush(pen, desk, ink, [[0.12, -0.36], [0.34, -0.42], [0.42, -0.6]], 0.045, 0.1, 2);
  pen.line(ink, 0.04, [0.42, -0.52], [0.44, -0.76]);
  pen.blob(desk.red, [[0.44, -0.72], [0.28, -0.88], [0.34, -1.04], [0.46, -0.98], [0.58, -1.04], [0.62, -0.88]], 0);
  pen.disc(desk.paper, 0.45, -0.9, 0.045);
}

/** Signs that no one can read, not even the painter */
function seal(pen: Pen, desk: Desk, kind: number) {
  pen.flat(desk.red, -0.17, -0.2, 0.34, 0.4, 0.05);
  const mark = (...points: Dot[]) => pen.line(desk.paper, 0.036, ...points);
  if (kind === 0) {
    pen.arc(desk.paper, 0.036, 0, -0.05, 0.075, 0, TAU);
    mark([-0.1, 0.1], [0.1, 0.1]);
  } else if (kind === 1) {
    mark([-0.1, -0.11], [0, 0.0], [0.1, -0.11]);
    mark([-0.1, 0.02], [0, 0.13], [0.1, 0.02]);
  } else if (kind === 2) {
    for (const y of [-0.11, 0, 0.11]) pen.disc(desk.paper, y * 0.6, y, 0.034);
  } else {
    mark([-0.09, 0.11], [-0.09, -0.11], [0.09, -0.11], [0.09, 0.05], [0, 0.05]);
  }
}

// scheme-mode: semantic — ink tones on light paper, one red accent
export const inkBrushWrestlers: PatternGenerator = {
  name: 'ink-brush-wrestlers',
  displayName: 'Ink Brush Wrestlers',
  description:
    'Painted in one breath and already fighting. Every belly is a single stroke with a dry end, one has a drip and claims that it is sweat, two fell asleep in the hold, a frog judges, and the brush has not yet decided who will win.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const wrestlerSize = getParam(options, paramDefs, 'wrestlerSize');
    const strokeWidth = getParam(options, paramDefs, 'strokeWidth');
    const poses = getParam(options, paramDefs, 'poses');
    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.158, 27) * wrestlerSize;
    const [slideX, slideY, order] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, HOLDS.length);

    const few = fewHues(look);
    const paper = lerpColor(pale, few ? pale : near(look, 42, 0.88), 0.2);
    const black = toned(look, ink, 0.03);
    const desk: Desk = {
      look, paper, inks: [black, lerpColor(black, paper, 0.4), lerpColor(black, paper, 0.62)], wide: strokeWidth,
      red: few ? toned(look, look.brights[0], look.single ? 0.42 : 0.46) : near(look, 6, 0.48),
    };
    const kinds: readonly Beast[] = ['man', 'bear', 'man', 'rabbit', 'cat', 'pig', 'man', 'dog'];

    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, options.width, options.height);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.03);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * 0.9 + 0.75];
    const start = Math.floor(order * 40);
    for (const row of repeats(offY, HIGH, hy, HIGH * 1.2)) for (const col of repeats(offX, WIDE, hx, WIDE * 1.2)) {
      const [x, y] = [offX + (col + wrap(row, 2) / 2) * WIDE, offY + row * HIGH];
      const own = rolls(place(row, col), 14);
      if (see(x, y - 0.8, 1.75)) {
        const hold = HOLDS[own[0] * 0.98 < poses ? dealt(deck, col + row * 3 + start) : own[0] < 0.5 ? 0 : 4];
        const first = Math.floor(own[1] * kinds.length);
        const mirror = own[2] < 0.5;
        pen.at(x, y, 1, (p) => {
          // A pale wash as the ground
          brush(p, desk, lerpColor(paper, desk.inks[1], 0.3), [[-1.4, 0.06], [-0.5, 0.0], [0.4, 0.08], [1.45, 0.02]], 0.13, 0.35, 5);
          hold.pair.forEach((it, i) => fighter(p, desk, desk.inks[i === (own[3] < 0.5 ? 0 : 1) ? 0 : own[4] < 0.6 ? 1 : 0], kinds[(first + i * (1 + Math.floor(own[5] * 6))) % kinds.length], it));
          hold.after?.(p, desk);
          if (own[6] < 0.35 && hold.pair.length > 1) {
            // A drip. Sweat, he says
            const [bx, by] = hold.pair[1].belly;
            for (const [dx, long] of [[0.4, 0.3], [0.49, 0.5]]) {
              p.line(desk.inks[0], 0.034, [bx + dx, by + 0.1], [bx + dx, by + 0.1 + long * 0.6]);
              p.disc(desk.inks[0], bx + dx, by + 0.12 + long * 0.6, 0.032, 0.046);
            }
          }
        }, 0, mirror);
      }
      if (see(x + WIDE / 2, y - 0.4, 0.9)) pen.at(x + WIDE / 2, y - 0.02 - own[7] * 0.1, 1, (p) => {
        if (own[8] < 0.45) judge(p, desk);
        else if (own[8] < 0.75) seal(p, desk, Math.floor(own[9] * 4));
        else splash(p, desk.inks[Math.floor(own[9] * 2)], 0, -0.2, 1.6, own[10] * 6);
      });
      if (own[11] < 0.6) splash(pen, own[12] < 0.2 ? desk.red : desk.inks[1], x + (own[13] - 0.5) * 2.4, y - 1.96 + own[12] * 0.1, 1.1, own[10] * 6);
    }
    ctx.restore();
  },
};
