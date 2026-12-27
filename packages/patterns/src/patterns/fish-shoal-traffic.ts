import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fishSize', label: 'Fish Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'shoalTurns', label: 'Shoal Turns', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'police', label: 'Police', min: 0, max: 1, step: 0.05, defaultValue: 1 },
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

// ── Colours for many things ─────────

/** At least six clothes colours that differ from each other, whatever the palette holds */
function poolOf(look: Look): string[] {
  const levels = look.single ? [0.3, 0.52, 0.72, 0.4, 0.84, 0.62] : [0.5, 0.66, 0.4, 0.58, 0.74, 0.46];
  const count = Math.max(6, look.brights.length);
  return Array.from({ length: count }, (_, i) => toned(look, look.brights[i % look.brights.length], levels[(i + Math.floor(i / look.brights.length)) % levels.length]));
}

interface Scene {
  look: Look;
  pen: Pen;
  /** Half the picture, in units */
  halfX: number;
  halfY: number;
  pool: string[];
}
/** Puts the origin into the middle of the picture and scales it. The caller restores the context. */
function openScene(ctx: Ctx, options: PatternOptions, bg: string, fgColors: readonly string[], unit: number, rim: number): Scene {
  const look = lookOf(bg, fgColors);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { look, pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit, pool: poolOf(look) };
}
const single = (look: Look) => look.single;

// ── Fish that fill their lane. A lane is one unit high, a fish LONG units long. ─────────

const LONG = 2.35;
const SWELL = 0.62;
/** The fattest place, seen from the nose, as a share of the length */
const FAT = 0.38;
/**
 * Half the height of a lane. Two lanes that are shifted by half a fish add up to
 * one unit everywhere, so that the gap between all fish is the same.
 */
const reach = (s: number) => 0.5 * (1 + SWELL * Math.cos((s - FAT) * TAU));
const GAP = 0.048;

/** From the nose (0) to the tail (1), and across from -1 to 1, onto the bent lane */
type Lane = (s: number, t: number) => Dot;

/** The upper edge from the nose to the tip of the tail */
const RIM: readonly Dot[] = Array.from({ length: 23 }, (_, i): Dot => {
  const s = 0.012 + (i / 22) * 1.035;
  const nose = Math.min(1, Math.sqrt(Math.max(0, (s - 0.012) / 0.2)));
  return [s, Math.max(0, reach(s) - GAP) * Math.sin((nose * Math.PI) / 2)];
});

function trace(c: Ctx, lane: Lane) {
  for (const [s, t] of RIM) c.lineTo(...lane(s, -t));
  c.lineTo(...lane(0.955, 0));
  for (let i = RIM.length - 1; i > 0; i--) c.lineTo(...lane(RIM[i][0], RIM[i][1]));
  c.closePath();
}

const FISH_DESIGNS = 12;
function fishDesign(pen: Pen, kind: number, lane: Lane, [a, b, c]: readonly [string, string, string]) {
  const strip = (color: string, from: number, to: number, bow = 0) => {
    const side = (s: number) => [-1, -0.5, 0, 0.5, 1].map((t): Dot => lane(s - bow * (1 - t * t), t));
    pen.facet(color, ...side(from), ...side(to).reverse());
  };
  const along = (color: string, t: number, wide: number, wave = 0) => {
    const line = (d: number) => Array.from({ length: 15 }, (_, i): Dot => lane(0.2 + (i / 14) * 0.7, t + d + Math.sin((i / 14) * TAU * 2.5) * wave));
    pen.facet(color, ...line(-wide / 2), ...line(wide / 2).reverse());
  };
  const spot = (color: string, s: number, t: number, r: number) => pen.disc(color, ...lane(s, t), r);
  switch (wrap(kind, FISH_DESIGNS)) {
    case 0:
      for (const s of [0.34, 0.52, 0.7]) strip(b, s, s + 0.09, 0.03);
      break;
    case 1:
      for (const t of [-0.5, -0.17, 0.17, 0.5]) along(b, t, 0.15);
      break;
    case 2:
      for (let i = 0; i < 7; i++) for (const t of [-0.54, -0.18, 0.18, 0.54]) spot(i % 2 ? b : c, 0.3 + i * 0.09, t + (i % 2 ? 0.18 : 0), 0.1);
      break;
    case 3:
      for (const s of [0.36, 0.5, 0.64, 0.78]) strip(s === 0.5 || s === 0.78 ? c : b, s, s + 0.07, 0.1);
      break;
    case 4:
      for (let i = 6; i >= 0; i--) for (const t of [-0.6, -0.3, 0, 0.3, 0.6]) {
        const [x, y] = [0.3 + i * 0.085, t + (i % 2 ? 0.15 : 0)];
        pen.ball(i % 3 === 1 ? b : i % 3 ? c : a, ...lane(x, y), 0.17, 0.17, 0, 0.02);
      }
      break;
    case 5:
      strip(b, 0.3, 0.56, 0.03);
      strip(c, 0.36, 0.5, 0.03);
      break;
    case 6:
      for (const t of [-0.45, -0.05, 0.35]) along(t === -0.05 ? c : b, t, 0.15, 0.09);
      break;
    case 7:
      for (let i = 0; i < 4; i++) {
        const s = 0.38 + i * 0.13;
        const r = 0.3 - i * 0.045;
        pen.facet(i % 2 ? c : b, lane(s - 0.065, 0), lane(s, -r), lane(s + 0.065, 0), lane(s, r));
      }
      break;
    case 8:
      for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) if ((i + j) % 2) pen.facet(b, lane(0.3 + i * 0.09, -0.75 + j * 0.25), lane(0.39 + i * 0.09, -0.75 + j * 0.25), lane(0.39 + i * 0.09, -0.5 + j * 0.25), lane(0.3 + i * 0.09, -0.5 + j * 0.25));
      break;
    case 9:
      for (const [r, tone] of [[0.42, b], [0.29, a], [0.17, c]] as const) spot(tone, 0.45, 0, r);
      spot(b, 0.7, 0, 0.13);
      break;
    case 10: {
      const edge = (t: number) => Array.from({ length: 9 }, (_, i): Dot => lane(0.02 + i * 0.13, t + (i % 2 ? 0.08 : -0.02)));
      pen.facet(b, ...edge(0.06), lane(1.08, 1), lane(0, 1));
      break;
    }
    default:
      for (let i = 0; i < 6; i++) for (const s of [-1, 1]) pen.facet(i % 2 ? c : b, lane(0.32 + i * 0.09, s * 0.72), lane(0.41 + i * 0.09, s * 0.72), lane(0.365 + i * 0.09, s * 0.1));
  }
}

type Temper = 'cross' | 'calm' | 'hoot' | 'bored';
function drawFish(pen: Pen, lane: Lane, kind: number, colors: readonly [string, string, string], temper: Temper) {
  const { look } = pen;
  const [a, , c] = colors;
  pen.form(a, (ctx) => trace(ctx, lane), 0.028);
  pen.clip((ctx) => trace(ctx, lane), () => {
    if (pen.pixel > 12) fishDesign(pen, kind, lane, colors);
    // Head and tail stay plain, so that a fish reads as one
    const arc = (s: number, bow: number) => Array.from({ length: 7 }, (_, i): Dot => lane(s - bow * (1 - ((i - 3) / 3) ** 2), (i - 3) / 3));
    const face = light(look, a, 0.16);
    pen.facet(face, lane(-0.03, -1), lane(-0.03, 1), ...arc(0.25, -0.05).reverse());
    pen.curve(deep(look, a, 0.55), 0.03, arc(0.25, -0.05));
    pen.facet(c, ...arc(0.875, 0.02), lane(1.1, 1), lane(1.1, -1));
    if (pen.pixel > 30) for (const t of [-0.16, -0.06, 0.06, 0.16]) pen.line(deep(look, c, 0.35), 0.022, lane(0.91, t * 0.8), lane(1.03, t * 1.7));
  });
  // A fin on the cheek
  const fin = distinct(a, [c, look.pale, look.ink], 60);
  pen.blob(fin, [lane(0.31, 0.12), lane(0.42, 0.06), lane(0.47, 0.24), lane(0.36, 0.3)], 0.02);
  const eye = lane(0.15, -0.14);
  const white = look.night && look.single ? look.pale : lerpColor(look.pale, look.ink, 0.02);
  pen.ball(white, ...eye, 0.125, 0.125, 0, 0.022);
  const [nx, ny] = lane(0.11, -0.12);
  pen.disc(look.ink, mix(eye[0], nx, 0.5), mix(eye[1], ny, 0.5), 0.066);
  const dark = distinct(a, [look.ink, look.pale], 90);
  if (temper === 'cross' || temper === 'hoot') pen.line(dark, 0.055, lane(0.2, -0.3), lane(0.105, -0.2));
  if (temper === 'bored') pen.form(light(look, a, 0.16), (ctx) => {
    ctx.arc(...eye, 0.13, Math.PI, TAU);
    ctx.closePath();
  }, 0.022);
  if (temper === 'hoot') pen.ball(deep(look, near(look, 0, 0.36), 0.3), ...lane(0.045, 0.06), 0.06, 0.075, 0, 0.02);
  else pen.curve(dark, 0.035, [lane(0.05, temper === 'calm' ? 0.08 : 0.13), lane(0.1, temper === 'calm' ? 0.16 : 0.1), lane(0.155, temper === 'calm' ? 0.12 : 0.17)]);
}

// ── Those who do not swim in line. About two units wide, around the origin. ─────────

function glove(pen: Pen, x: number, y: number, turn: number, pointing: boolean) {
  const { look } = pen;
  pen.at(x, y, 1, (p) => {
    p.box(look.pale, -0.08, -0.1, 0.14, 0.2, 0.04, 0.024);
    if (pointing) {
      p.limb(look.pale, [[0.12, -0.03], [0.4, -0.05]], [0.06, 0.05], 0.024);
      p.ball(look.pale, 0.14, 0.02, 0.13, 0.12, 0, 0.024);
      p.limb(look.pale, [[0.12, -0.06], [0.18, -0.2]], [0.045, 0.04], 0.024);
    } else {
      for (const k of [-0.13, -0.045, 0.045, 0.13]) p.limb(look.pale, [[0.12, k * 0.8], [0.34 - Math.abs(k) * 0.4, k * 1.6]], [0.045, 0.04], 0.024);
      p.ball(look.pale, 0.12, 0, 0.11, 0.13, 0, 0.024);
    }
  }, turn);
}

function octopus(pen: Pen, skin: string, hat: string, water: string) {
  const { look } = pen;
  // The island he stands on
  pen.ball(water, 0, 0.1, 1.32, 1.22);
  for (let i = 0; i < 16; i++) pen.stroke(i % 2 ? look.pale : near(look, 48, 0.7), 0.09, (c) => c.ellipse(0, 0.1, 1.2, 1.1, 0, (i * TAU) / 16, ((i + 0.9) * TAU) / 16));
  const dark = distinct(skin, [look.ink, look.pale], 90);
  for (let i = 0; i < 8; i++) {
    const turn = (i / 7) * Math.PI * 1.36 - Math.PI * 0.18;
    const [cx, cy] = [Math.cos(turn), Math.sin(turn)];
    const bend = (i % 2 ? 1 : -1) * 0.16;
    const end: Dot = [cx * 1.24, 0.12 + cy * 1.06];
    pen.limb(skin, [[cx * 0.2, 0.2 + cy * 0.14], [cx * 0.66 - cy * bend, 0.16 + cy * 0.6 + cx * bend], end], [0.19, 0.14, 0.085]);
    for (const t of [0.45, 0.65, 0.82]) pen.disc(light(look, skin, 0.4), cx * 1.24 * t - cy * bend * 0.8, 0.14 + cy * 1.06 * t + cx * bend * 0.8, 0.038);
    glove(pen, end[0], end[1], turn, i !== 0 && i !== 7);
  }
  pen.blob(skin, [[0, -0.96], [0.42, -0.8], [0.5, -0.36], [0.36, 0.1], [0.3, 0.36], [-0.3, 0.36], [-0.36, 0.1], [-0.5, -0.36], [-0.42, -0.8]]);
  for (const s of [-1, 1]) {
    pen.ball(look.pale, s * 0.19, -0.3, 0.145, 0.165);
    pen.disc(look.ink, s * 0.19 + 0.03, -0.27, 0.07, 0.085);
    pen.line(dark, 0.06, [s * 0.32, -0.55], [s * 0.1, -0.48]);
  }
  // Whistle
  pen.box(near(look, 48, 0.74), -0.04, -0.02, 0.26, 0.12, 0.04, 0.022);
  pen.ball(near(look, 48, 0.74), 0.2, 0.07, 0.09, 0.09, 0, 0.022);
  // A white cap with a shell on it
  pen.blob(look.pale, [[-0.5, -0.72], [-0.44, -1.02], [0, -1.12], [0.44, -1.02], [0.5, -0.72]]);
  pen.box(hat, -0.46, -0.8, 0.92, 0.15, 0.06);
  pen.blob(near(look, 48, 0.74), [[0, -1.02], [0.1, -0.92], [0.05, -0.82], [-0.05, -0.82], [-0.1, -0.92]], 0.02);
}

function crab(pen: Pen, shell: string, water: string) {
  const { look } = pen;
  pen.ball(water, 0, 0.1, 1.12, 0.84);
  pen.stroke(near(look, 48, 0.7), 0.07, (c) => c.ellipse(0, 0.1, 1.03, 0.75, 0, 0, TAU));
  // A light on a stick in one claw
  pen.line(look.ink, 0.1, [0.68, 0.5], [0.68, -0.4]);
  pen.box(lerpColor(look.ink, look.pale, 0.14), 0.48, -1.22, 0.4, 0.96, 0.1);
  for (const [i, hue] of [2, 48, 130].entries()) pen.disc(look.single ? lerpColor(look.ink, look.pale, [0.95, 0.35, 0.35][i]) : i === 0 ? near(look, hue, 0.58) : lerpColor(near(look, hue, 0.5), look.ink, 0.45), 0.68, -1.05 + i * 0.3, 0.115);
  for (const s of [-1, 1]) {
    for (const k of [0, 1, 2]) pen.limb(deep(look, shell, 0.15), [[s * 0.36, 0.2 + k * 0.05], [s * (0.64 - k * 0.08), 0.24 + k * 0.12], [s * (0.72 - k * 0.12), 0.48 + k * 0.1]], [0.07, 0.055, 0.03]);
    pen.limb(shell, [[s * 0.4, 0.04], [s * 0.66, -0.02], s < 0 ? [-0.72, -0.5] : [0.66, 0.06]], [0.09, 0.09, 0.08]);
    pen.limb(shell, [[s * 0.15, -0.14], [s * 0.17, -0.44]], [0.05, 0.045]);
    pen.ball(look.pale, s * 0.18, -0.52, 0.13);
    pen.disc(look.ink, s * 0.18 - 0.03, -0.5, 0.065);
  }
  pen.blob(shell, [[0, -0.26], [0.46, -0.12], [0.58, 0.16], [0.34, 0.42], [-0.34, 0.42], [-0.58, 0.16], [-0.46, -0.12]]);
  for (const [x, y] of [[-0.3, 0], [0.3, 0.02], [0, -0.1]]) pen.disc(light(look, shell, 0.35), x, y, 0.055);
  pen.curve(look.ink, 0.045, [[-0.2, 0.2], [0, 0.14], [0.2, 0.2]]);
  glove(pen, -0.72, -0.6, -Math.PI / 2, false);
  glove(pen, 0.66, 0.1, 0.1, false);
}

function flounder(pen: Pen, skin: string, spots: string, water: string) {
  const { look } = pen;
  // Seen from above, with both eyes on one side, and a clamp on the fin
  const body: Dot[] = [[-1.05, 0], [-0.7, -0.44], [0, -0.68], [0.62, -0.42], [0.95, -0.12], [0.95, 0.12], [0.62, 0.42], [0, 0.68], [-0.7, 0.44]];
  const wide = body.map(([x, y]): Dot => [x * 1.1, y * 1.24]);
  pen.blob(water, wide.map(([x, y]): Dot => [x * 1.1, y * 1.12]));
  pen.blob(deep(look, skin, 0.22), wide);
  for (let i = 0; i < 22; i++) {
    const [x, y] = polar(1, (i / 22) * TAU);
    if (Math.abs(x) < 0.9) pen.line(deep(look, skin, 0.5), 0.022, [x * 0.86, y * 0.62], [x * 0.95, y * 0.78]);
  }
  pen.poly(deep(look, skin, 0.1), [[0.86, -0.1], [1.42, -0.42], [1.34, 0], [1.42, 0.42], [0.86, 0.1]]);
  pen.blob(skin, body);
  for (const [x, y, r] of [[-0.2, -0.32, 0.12], [0.2, 0.06, 0.15], [-0.1, 0.36, 0.1], [0.54, -0.2, 0.09], [0.24, -0.4, 0.08], [0.5, 0.24, 0.1]]) {
    pen.disc(spots, x, y, r);
    pen.disc(skin, x, y, r * 0.45);
  }
  for (const y of [-0.17, 0.15]) {
    pen.ball(look.pale, -0.64, y, 0.16);
    pen.form(light(look, skin, 0.15), (c) => {
      c.arc(-0.64, y, 0.165, Math.PI * 1.1, Math.PI * 1.9);
      c.closePath();
    }, 0.022);
    pen.disc(look.ink, -0.66, y + 0.06, 0.06);
  }
  pen.curve(look.ink, 0.045, [[-0.98, 0.1], [-0.88, 0.02], [-0.98, -0.08]]);
  // The clamp
  const yellow = near(look, 48, 0.72);
  pen.arc(look.ink, 0.27, 0.42, 0.66, 0.24, -0.4, Math.PI * 1.1);
  pen.arc(yellow, 0.2, 0.42, 0.66, 0.24, -0.4, Math.PI * 1.1);
  pen.ball(yellow, 0.42, 0.56, 0.19);
  pen.box(look.ink, 0.35, 0.52, 0.14, 0.08, 0.02, 0);
}

function sardine(pen: Pen, silver: string, back: string, water: string) {
  const { look } = pen;
  const path: Dot[] = [[-1.5, 0.52], [-0.9, -0.12], [0, -0.4], [0.9, -0.14], [1.24, 0.12]];
  const shape = (grow: number) => [0.03, 0.13, 0.22, 0.19, 0.06].map((w) => w + grow);
  pen.limb(water, path, shape(0.12), 0);
  pen.poly(back, [[-1.42, 0.46], [-1.92, 0.5], [-1.72, 0.72], [-1.6, 1.0]]);
  pen.limb(silver, path, shape(0));
  pen.limb(back, path.map(([x, y]): Dot => [x + 0.02, y - 0.09]), [0.01, 0.05, 0.1, 0.08, 0.02], 0);
  for (const [x, y] of [[-0.8, -0.1], [-0.5, -0.22], [-0.2, -0.29], [0.1, -0.3], [0.4, -0.24]]) pen.disc(look.ink, x, y, 0.035);
  pen.ball(look.pale, 0.9, -0.1, 0.1, 0.1, 0, 0.022);
  pen.disc(look.ink, 0.94, -0.09, 0.05);
  pen.curve(look.ink, 0.035, [[1.2, 0.13], [1.06, 0.12], [0.96, 0.04]]);
  // In a hurry
  for (const [x, y, d] of [[-1.1, -0.5, 0.5], [-0.6, -0.74, 0.55], [-1.5, -0.1, 0.36]]) pen.line(look.pale, 0.055, [x, y], [x + d, y - d * 0.42]);
}

// scheme-mode: semantic — bg tints the dark water between the fish, foregrounds for the fish
export const fishShoalTraffic: PatternGenerator = {
  name: 'fish-shoal-traffic',
  displayName: 'Fish Shoal Traffic',
  description:
    'The shoal is so thick that it needs traffic police: a flounder is parked across two places, a sardine jumps the queue, an octopus shows eight directions at once, and everybody hoots in bubbles.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const turns = getParam(options, paramDefs, 'shoalTurns');
    const police = getParam(options, paramDefs, 'police');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.135, 26) * getParam(options, paramDefs, 'fishSize');
    const [slideX, slideY, first, bendA, bendB, dyeing] = rolls(forkRand(rand), 6);
    const fishAt = forkPlaces(rand);
    const blockAt = forkPlaces(rand);
    const { look, pen, halfX, halfY, pool } = openScene(ctx, options, bg, fgColors, unit, 0.03);
    const { ink, pale, single, night } = look;

    const water = single ? lerpColor(ink, pale, night ? 0.03 : 0.1) : lerpColor(near(look, 215, 0.14), ink, 0.45);
    pen.flat(water, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    // Every lane has the same bends, so the gaps stay even
    const bend = (x: number) => turns * (0.95 * Math.sin(x * 0.52 + bendA * TAU) + 0.42 * Math.sin(x * 1.07 + bendB * TAU));
    const paints = [...pool, pale, ...(single ? [] : [near(look, 48, 0.74), light(look, pool[0], 0.45)])];

    const cell = { rows: 5, cols: LONG * 2.6 };
    const lanes = Math.ceil(halfY + 1.6);
    const offY = slideY - 0.5;
    const offX = slideX * LONG;
    const hoots: Dot[] = [];
    for (let row = -lanes; row <= lanes; row++) {
      const y0 = row + offY;
      const back = wrap(row, 2) === 1;
      const start = offX + (back ? 0.26 * LONG : 0);
      for (let k = Math.floor((-halfX - start) / LONG) - 1; k * LONG + start < halfX; k++) {
        const x0 = k * LONG + start;
        const middle = y0 + bend(x0 + LONG / 2);
        if (middle < -halfY - 1.5 || middle > halfY + 1.5) continue;
        const own = fishAt(row, k);
        const [a, b, c] = rolls(own, 3);
        const lane: Lane = (s, t) => {
          const x = back ? x0 + (1 - s) * LONG : x0 + s * LONG;
          return [x, y0 + t + bend(x)];
        };
        const n = k * 3 + row * 5 + Math.floor(dyeing * 40) + (a < 0.3 ? 1 : 0);
        const base = paints[wrap(n, paints.length)];
        const second = distinct(base, [paints[wrap(n + 2, paints.length)], paints[wrap(n + 4, paints.length)], pale, ink], 100);
        const third = distinct(second, [paints[wrap(n + 5, paints.length)], paints[wrap(n + 1, paints.length)], pale, ink], 90);
        const temper: Temper = c < 0.22 ? 'hoot' : c < 0.55 ? 'cross' : c < 0.78 ? 'calm' : 'bored';
        drawFish(pen, lane, k * 5 + row * 7 + Math.floor(first * 12) + (b < 0.4 ? 1 : 0), [base, second, third], temper);
        if (temper === 'hoot') hoots.push(lane(0.0, -0.1));
      }
    }
    for (const [x, y] of hoots) for (const [dx, dy, r] of [[0, -0.16, 0.1], [0.12, -0.42, 0.14], [-0.08, -0.72, 0.19]]) {
      pen.ball(single ? pale : lerpColor(pale, near(look, 200, 0.8), 0.22), x + dx, y + dy, r, r, 0, 0.028);
      pen.arc(look.ink, 0.025, x + dx, y + dy, r * 0.6, Math.PI * 1.1, Math.PI * 1.5);
    }

    // Officers and offenders, one for each part of the sea
    const rows = Math.ceil(halfY / cell.rows) + 1;
    for (let j = -rows; j <= rows; j++) {
      const shift = (slideX - 0.5) * cell.cols + wrap(j, 2) * cell.cols * 0.5;
      const cols = Math.ceil(halfX / cell.cols) + 1;
      for (let i = -cols; i <= cols; i++) {
        const own = blockAt(j, i);
        const [a, b, c, d] = rolls(own, 4);
        const kind = wrap(i + j * 2 + Math.floor(first * 4), 4);
        const x = i * cell.cols + shift + (a - 0.5) * 1.6;
        const y = Math.round((j * cell.rows + slideY * 3 + (b - 0.5) * 1.4)) + 0.5 + offY + bend(x);
        if (Math.abs(x) > halfX + 2 || Math.abs(y) > halfY + 1.8) continue;
        const bright = pool[Math.floor(d * pool.length)];
        if (kind === 0 && c < police) pen.at(x, y, 1.12, (p) => octopus(p, single ? lerpColor(ink, pale, 0.6) : near(look, 8, 0.56), single ? lerpColor(ink, pale, 0.3) : near(look, 225, 0.36), water), (a - 0.5) * 0.3);
        if (kind === 2 && c < police) pen.at(x, y, 1.1, (p) => crab(p, single ? lerpColor(ink, pale, 0.55) : near(look, 12, 0.5), water), 0, b < 0.5);
        if (kind === 1) pen.at(x, y, 1.08, (p) => flounder(p, single ? lerpColor(ink, pale, 0.72) : near(look, 36, 0.62), single ? lerpColor(ink, pale, 0.4) : near(look, 24, 0.4), water), 1.15 + (a - 0.5) * 0.4, b < 0.5);
        if (kind === 3) pen.at(x, y, 1.15, (p) => sardine(p, single ? lerpColor(ink, pale, 0.9) : lerpColor(pale, near(look, 210, 0.7), 0.3), distinct(pale, [bright, ink], 90), water), 0, b < 0.5);
      }
    }
    ctx.restore();
  },
};
