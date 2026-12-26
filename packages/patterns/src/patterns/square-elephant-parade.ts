import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'squareSize', label: 'Square Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'trunkTurns', label: 'Trunk Turns', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'riders', label: 'Riders', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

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
  limb(color: string | CanvasGradient, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string | CanvasGradient, more: number) => {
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
    if (rim > 0) paint(typeof color === 'string' ? deep(look, color, 0.72) : look.ink, Math.max(rim, 1.2 / pixel) / 2);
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

// ── People, one unit tall, standing on y = 0 ─────────

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top';

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  hat: Hat;
  hatColor: string;
  /** 0 short, 1 long, 2 bun, 3 pony tail, 4 curls, 5 plaits, 6 bald with a beard, 7 bob */
  style: number;
  /** 0 plain, 1 stripes, 2 dots, 3 a band, 4 diamonds */
  cloth: number;
  /** A robe is a skirt down to the ankles */
  legs: 'trousers' | 'shorts' | 'skirt' | 'robe' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
  /** An animal in clothes */
  beast?: Coat;
}

/** Clothes for one person. They stand out from the skin and from what lies behind. */
function wearOf(look: Look, rand: Rand, behind: string, colors: readonly string[] = look.brights): Wear {
  const { ink, pale } = look;
  const own = rolls(rand, 13);
  const skin = pick(look.skins, own[0]);
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = [...colors.slice(Math.floor(own[1] * colors.length)), ...colors, pale, ink].filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const top = distinct(skin, [...pool, pale, ink], 85);
  const low = distinct(top, [...pool.slice(Math.floor(own[2] * 3)), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pale, ink], 85);
  const hair = distinct(skin, [own[3] < 0.12 ? lerpColor(ink, pale, 0.72) : pick(look.hairs, own[4]), ...look.hairs, ink], 60);
  return {
    skin,
    hair,
    top,
    low,
    trim: distinct(top, [pick(colors, own[5]), pale, ink], 85),
    shoe: distinct(behind, [distinct(low, [ink, pick(colors, own[6]), pale], 60), ink, pale], 60),
    hat: 'none',
    hatColor: distinct(hair, [pick(colors, own[7]), ...colors, pale], 85),
    style: Math.floor(own[8] * 8),
    cloth: Math.floor(own[9] * 5),
    legs: own[10] < 0.3 ? 'skirt' : own[10] < 0.5 ? 'shorts' : 'trousers',
    sleeve: own[11] < 0.4 ? 0.45 : 0.95,
    build: 0.9 + own[12] ** 2 * 0.42,
    child: false,
  };
}

// ── Animals ─────────

type Species = 'bear' | 'fox' | 'cat' | 'rabbit' | 'mouse' | 'pig' | 'lion' | 'goat' | 'sheep' | 'cow' | 'dog' | 'monkey' | 'elephant' | 'frog' | 'badger' | 'penguin' | 'owl' | 'duck' | 'croc' | 'camel' | 'horse' | 'hen' | 'mongoose' | 'mole' | 'beaver' | 'walrus';

interface Coat {
  species: Species;
  base: string;
  /** Muzzle and belly */
  soft: string;
  /** Mane, horns, stripes */
  mark: string;
  /** Beak, nose, inside of the ears */
  pink: string;
}

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}/** How bright a colour is between ink (0) and pale (1) */

// ── Elephants of squares. One unit is one square, they stand on y = 0 and look to the right. ─────────

interface Pair {
  hide: string;
  ear: string;
  cloth: string;
  mark: string;
  gold: string;
}

/** A pipe with right angles only */
function pipe(pen: Pen, color: string, points: readonly Dot[], w: number) {
  const a = w / 2;
  pen.ctx.fillStyle = color;
  pen.ctx.beginPath();
  for (let i = 1; i < points.length; i++) {
    const [[x0, y0], [x1, y1]] = [points[i - 1], points[i]];
    pen.ctx.rect(Math.min(x0, x1) - a, Math.min(y0, y1) - a, Math.abs(x1 - x0) + w, Math.abs(y1 - y0) + w);
  }
  pen.ctx.fill();
}

/** Bold squares inside a square blanket with its corner at (x, y) */
function blanket(pen: Pen, { cloth, mark, gold }: Pair, x: number, y: number, s: number, design: number) {
  pen.flat(cloth, x, y, s, s);
  const at = (color: string, u: number, v: number, w: number, h = w) => pen.flat(color, x + u * s, y + v * s, w * s, h * s);
  if (design === 0) {
    at(mark, 0.17, 0.17, 0.66);
    at(cloth, 0.33, 0.33, 0.34);
  } else if (design === 1) for (let i = 0; i < 8; i++) at(mark, (i % 2 ? 0.25 : 0) + (i % 4 > 1 ? 0.5 : 0), Math.floor(i / 4) * 0.5 + (i % 2 ? 0.25 : 0), 0.25);
  else if (design === 2) {
    at(mark, 0, 0, 0.5);
    at(mark, 0.5, 0.5, 0.5);
    at(gold, 0.16, 0.66, 0.18);
    at(gold, 0.66, 0.16, 0.18);
  } else if (design === 3) for (const [u, v] of [[0.12, 0.12], [0.56, 0.12], [0.12, 0.56], [0.56, 0.56]]) {
    at(mark, u, v, 0.32);
    at(cloth, u + 0.1, v + 0.1, 0.12);
  } else if (design === 4) for (const u of [0, 0.4, 0.8]) at(mark, u, 0, 0.2, 1);
  else if (design === 5) {
    pen.facet(mark, [x + s / 2, y + s * 0.08], [x + s * 0.92, y + s / 2], [x + s / 2, y + s * 0.92], [x + s * 0.08, y + s / 2]);
    at(gold, 0.39, 0.39, 0.22);
  } else if (design === 6) pen.facet(mark, ...([[0, 1], [0, 0.75], [0.25, 0.75], [0.25, 0.5], [0.5, 0.5], [0.5, 0.25], [0.75, 0.25], [0.75, 0], [1, 0], [1, 1]] as const).map(([u, v]): Dot => [x + u * s, y + v * s]));
  else {
    at(mark, 0.1, 0.1, 0.8);
    at(gold, 0.25, 0.25, 0.5);
    at(cloth, 0.4, 0.4, 0.2);
  }
  at(gold, 0, 0.94, 1, 0.1);
}

type Trunk = 'down' | 'up' | 'hook' | 'three' | 'hold';

/** Right turns, given as a line from the forehead */
const TRUNKS: Record<Trunk, readonly Dot[]> = {
  down: [[1.98, -1.86], [2.56, -1.86], [2.56, -0.24], [2.92, -0.24]],
  up: [[1.98, -1.86], [2.62, -1.86], [2.62, -3.0], [2.98, -3.0]],
  // Goes round the tail of the one in front
  hook: [[1.98, -1.86], [2.56, -1.86], [2.56, -1.0], [3.24, -1.0], [3.24, -1.32]],
  three: [[1.98, -1.86], [2.5, -1.86], [2.5, -0.62], [3.16, -0.62], [3.16, -1.74], [2.9, -1.74]],
  hold: [[1.98, -1.86], [2.62, -1.86], [2.62, -2.5]],
};

function elephant(pen: Pen, pair: Pair, trunk: Trunk, design: number, eye: 'dot' | 'shut' | 'back' | 'up', step: number) {
  const { look } = pen;
  const { hide, ear } = pair;
  const far = deep(look, hide, 0.24);
  // Far legs, tail
  pen.flat(far, -1.12 + step, -0.9, 0.46, 0.9);
  pen.flat(far, 0.66 - step, -0.9, 0.46, 0.9);
  pipe(pen, far, [[-1.44, -2.0], [-1.72, -2.0], [-1.72, -1.24]], 0.12);
  pen.flat(pair.cloth, -1.84, -1.32, 0.24, 0.24);
  // Body, near legs with toes
  pen.flat(hide, -1.5, -2.2, 2.7, 1.5);
  for (const x of [-1.5, 0.66 - 0.44]) {
    pen.flat(hide, x, -0.9, 0.54, 0.9);
    for (const k of [0, 1, 2]) pen.flat(light(look, hide, 0.62), x + 0.05 + k * 0.17, -0.12, 0.12, 0.12);
  }
  blanket(pen, pair, -1.02, -2.2, 1.14, design);
  // Trunk, head, tusk, ear
  pipe(pen, hide, TRUNKS[trunk], 0.36);
  const [ex, ey] = TRUNKS[trunk][TRUNKS[trunk].length - 1];
  pen.flat(far, ex - 0.18, ey - 0.18, 0.36, 0.1);
  pen.flat(hide, 0.74, -2.72, 1.42, 1.42);
  pen.flat(look.pale, 2.0, -1.5, 0.42, 0.14);
  pen.flat(ear, 0.56, -2.56, 0.86, 1.06);
  pen.flat(lerpColor(ear, hide, 0.45), 0.72, -2.4, 0.54, 0.74);
  // One square for an eye
  const lid = distinct(hide, [look.ink, look.pale], 95);
  if (eye === 'shut') pen.flat(lid, 1.62, -2.18, 0.26, 0.07);
  else {
    pen.flat(distinct(lid, [look.pale, look.ink], 95), 1.6, -2.34, 0.3, 0.3);
    pen.flat(lid, eye === 'back' ? 1.6 : 1.74, eye === 'up' ? -2.34 : -2.22, 0.16, 0.18);
  }
}

/** A mouse of three squares, or a bird of two */
function smallGuest(pen: Pen, look: Look, color: string, gold: string, what: 'mouse' | 'bird') {
  const dark = distinct(color, [look.ink, look.pale], 95);
  if (what === 'bird') {
    pen.flat(gold, -0.06, -0.12, 0.05, 0.12);
    pen.flat(gold, 0.1, -0.12, 0.05, 0.12);
    pen.flat(color, -0.2, -0.46, 0.46, 0.34);
    pen.flat(color, 0.08, -0.7, 0.3, 0.3);
    pen.flat(deep(look, color, 0.25), -0.34, -0.42, 0.34, 0.16);
    pen.flat(gold, 0.38, -0.6, 0.16, 0.1);
    pen.flat(dark, 0.22, -0.62, 0.07, 0.07);
  } else {
    pipe(pen, deep(look, color, 0.2), [[-0.24, -0.06], [-0.5, -0.06], [-0.5, -0.3]], 0.05);
    pen.flat(color, -0.26, -0.36, 0.42, 0.36);
    pen.flat(color, 0.08, -0.52, 0.34, 0.34);
    pen.flat(deep(look, color, 0.22), 0.02, -0.68, 0.18, 0.18);
    pen.flat(dark, 0.26, -0.42, 0.07, 0.07);
    pen.flat(gold, 0.42, -0.32, 0.08, 0.08);
  }
}

/** People are oblongs, only their heads have round thoughts */
function rider(pen: Pen, look: Look, wear: Wear, how: 'sit' | 'wave' | 'stand', flag: string) {
  const { skin, hair, top, low, trim } = wear;
  const face = distinct(skin, [look.ink, look.pale], 55);
  if (how === 'stand') {
    pen.flat(low, -0.2, -0.56, 0.17, 0.56);
    pen.flat(low, 0.05, -0.56, 0.17, 0.56);
  } else {
    pen.flat(low, -0.16, -0.18, 0.5, 0.18);
    pen.flat(low, 0.2, -0.18, 0.16, 0.46);
  }
  const y = how === 'stand' ? -0.5 : -0.12;
  pen.flat(top, -0.24, y - 0.6, 0.5, 0.6);
  pen.flat(trim, -0.24, y - 0.34, 0.5, 0.12);
  if (how === 'wave') {
    pipe(pen, top, [[0.2, y - 0.5], [0.44, y - 0.5], [0.44, y - 0.86]], 0.13);
    pen.flat(skin, 0.37, y - 1.06, 0.15, 0.16);
    pen.flat(deep(look, trim, 0.3), 0.42, y - 1.7, 0.05, 0.8);
    pen.flat(flag, 0.47, y - 1.7, 0.42, 0.32);
    pen.flat(distinct(flag, [look.pale, look.ink], 95), 0.6, y - 1.6, 0.12, 0.12);
  } else {
    pipe(pen, top, [[0.1, y - 0.48], [0.1, y - 0.22], [0.36, y - 0.22]], 0.13);
    pen.flat(skin, 0.38, y - 0.3, 0.14, 0.15);
  }
  pen.flat(skin, -0.2, y - 1.02, 0.44, 0.44);
  pen.flat(hair, -0.24, y - 1.12, 0.52, 0.18);
  pen.flat(hair, -0.24, y - 1.1, 0.14, 0.4);
  for (const x of [0.02, 0.15]) pen.flat(face, x, y - 0.86, 0.055, 0.08);
  pen.flat(face, 0.04, y - 0.7, 0.15, 0.04);
}

/** The only round thing in the parade */
function roundBalloon(pen: Pen, look: Look, color: string, x: number, y: number, from: Dot) {
  pen.line(distinct(look.bg, [look.ink, look.pale]), 0.05, from, [x, from[1]], [x, y + 0.7]);
  pen.disc(color, x, y, 0.72);
  pen.facet(color, [x - 0.12, y + 0.84], [x + 0.12, y + 0.84], [x, y + 0.66]);
  pen.disc(light(look, color, 0.6), x - 0.26, y - 0.28, 0.14, 0.2, 0.6);
}

// scheme-mode: semantic — bg stays the ground, foregrounds come in pairs for hides and cloths
export const squareElephantParade: PatternGenerator = {
  name: 'square-elephant-parade',
  displayName: 'Square Elephant Parade',
  description:
    'The elephants have been built from squares and are very exact: one has a round balloon and everybody stares, a trunk makes three right angles to be correct, and the smallest is a single square with a tail.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const squareSize = getParam(options, paramDefs, 'squareSize');
    const trunkTurns = getParam(options, paramDefs, 'trunkTurns');
    const riders = getParam(options, paramDefs, 'riders');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.0685, 14) * squareSize;
    const [slideX, slideY, firstPair, firstScene] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0);

    const ground = single ? bg : night ? bg : lerpColor(bg, near(look, 45, 0.86), 0.25);
    const floor = single ? lerpColor(ground, look.brights[0], 0.2) : lerpColor(ground, night ? near(look, 220, 0.4) : near(look, 40, 0.72), night ? 0.36 : 0.42);
    const by = (level: number) => toned(look, look.brights[0], level);
    const grey = lerpColor(ink, pale, 0.5);
    const hides = single
      ? [by(0.42), by(0.7), by(0.26), by(0.56)]
      : [near(look, 215, 0.42), near(look, 5, 0.54), near(look, 160, 0.44), lerpColor(grey, near(look, 215, 0.5), 0.3), near(look, 45, 0.74), near(look, 310, 0.44), near(look, 18, 0.7), lerpColor(ink, pale, 0.24)];
    const paints = single ? [by(0.88), by(0.34), by(0.62)] : [near(look, 45, 0.78), near(look, 5, 0.52), near(look, 215, 0.38), near(look, 160, 0.44), pale, near(look, 310, 0.46), near(look, 18, 0.7)];
    const gold = single ? by(0.8) : near(look, 45, 0.76);
    const pairOf = (k: number, behind: string): Pair => {
      const at = wrap(k, hides.length);
      const hide = distinct(behind, [hides[at], light(look, hides[at], 0.3), deep(look, hides[at], 0.3)], 60);
      const cloth = distinct(hide, [paints[wrap(k * 3 + 1, paints.length)], ...paints, pale, ink], 120);
      return {
        hide,
        ear: distinct(hide, [paints[wrap(k * 3 + 4, paints.length)], light(look, hide, 0.4)], 90),
        cloth,
        mark: distinct(cloth, [hide, paints[wrap(k + 2, paints.length)], pale, ink], 120),
        gold: distinct(cloth, [gold, pale, ink], 80),
      };
    };

    const [wide, high] = [5.6, 5.1];
    const [offX, offY] = [(slideX - 0.5) * wide, (slideY - 0.5) * high + 1.6];
    pen.flat(ground, -halfX, -halfY, halfX * 2, halfY * 2);
    const [r0, r1] = [Math.floor((-halfY - offY - 0.8) / high), Math.ceil((halfY - offY + 4) / high)];
    for (let row = r0; row <= r1; row++) {
      const base = offY + row * high;
      if (base + 0.7 < -halfY || base - 4.8 > halfY) continue;
      const shift = offX + wrap(row, 2) * wide * 0.5;
      const [c0, c1] = span(halfX, shift, wide);
      // The road is tiled, very exact as well
      pen.flat(floor, -halfX, base - 0.02, halfX * 2, 0.62);
      const slab = lerpColor(floor, night ? pale : ink, 0.13);
      for (let col = c0; col <= c1; col++) for (let i = 0; i < 6; i++) pen.flat(slab, shift + col * wide + i * (wide / 6), base + (i % 2 ? 0.29 : -0.02), wide / 12, 0.31);
      for (let col = c0; col <= c1; col++) {
        const x = shift + col * wide;
        if (x < -halfX - 4 || x > halfX + 4) continue;
        const own = rolls(cellAt(col, row), 9);
        const serial = col + row * 3 + Math.floor(firstScene * 60);
        const k = col + row * 3 + Math.floor(firstPair * 40);
        const pair = pairOf(k, ground);
        const kind = wrap(serial, 6);
        const people = wearOf(look, wearAt(col, row), ground, paints);
        const wear = { ...people, top: distinct(people.skin, [people.top, pale, ink], 90) };
        const tall = 1 + (own[0] - 0.5) * 0.08;
        const step = wrap(serial, 2) ? 0.16 : -0.08;
        const flag = paints[wrap(k + 3, paints.length)];
        pen.at(x, base, tall, (p) => {
          if (kind === 3) {
            // A mother, and the smallest: one square with a tail
            elephant(p, pair, own[1] < trunkTurns ? 'up' : 'down', wrap(serial, 8), 'dot', step);
          } else if (kind === 1) {
            elephant(p, pair, 'hold', wrap(serial * 3, 8), 'up', step);
            roundBalloon(p, look, distinct(ground, [paints[wrap(k + 1, paints.length)], ...paints], 100), 2.62, -3.72, [2.62, -2.6]);
          } else {
            // Its neighbours cannot look away from the balloon
            const stare = kind === 0 ? 'up' : kind === 2 ? 'back' : own[2] < 0.25 ? 'shut' : 'dot';
            const turns: Trunk = own[1] < trunkTurns ? (['hook', 'hook', 'up', 'three', 'hook', 'three'] as const)[kind] : 'down';
            elephant(p, pair, turns, wrap(serial * 3, 8), stare, step);
          }
          if (own[3] < riders && kind !== 1) p.at(-0.5, -2.2, 0.98, (r) => rider(r, look, wear, own[4] < 0.55 ? 'wave' : 'sit', distinct(ground, [flag, ...paints], 80)));
          else if (kind === 1 && own[3] < riders) p.at(-0.3, -2.2, 0.98, (r) => rider(r, look, wear, 'sit', flag));
          else if (own[5] < 0.6) p.at(-0.2, -2.2, 1.1, (r) => smallGuest(r, look, distinct(ground, [paints[wrap(k + 5, paints.length)], ...paints], 90), gold, 'bird'));
        });
        // Between two elephants
        const gap = x + 2.62;
        const other = pairOf(k + 4, ground);
        if (kind === 3) pen.at(gap + 0.02, base, 1, (p) => {
          p.flat(other.hide, -0.36, -0.72, 0.72, 0.72);
          pipe(p, other.hide, [[-0.3, -0.5], [-0.58, -0.5], [-0.58, -0.2]], 0.09);
          p.flat(distinct(other.hide, [ink, pale], 95), 0.12, -0.5, 0.11, 0.11);
        });
        else if (own[6] < 0.5 && kind !== 5) pen.at(gap - 0.5, base, 1, (p) => smallGuest(p, look, distinct(ground, [paints[wrap(k + 2, paints.length)], ...paints], 90), gold, own[7] < 0.5 ? 'mouse' : 'bird'));
        // Exact clouds
        if (own[8] < 0.7 && kind !== 1 && kind !== 0) {
          const cloud = lerpColor(ground, night ? pale : single ? look.brights[0] : near(look, 215, 0.7), night ? 0.16 : 0.2);
          pen.flat(cloud, gap - 0.5, base - 3.8, 1.5, 0.36);
          pen.flat(cloud, gap - 0.14, base - 4.15, 0.72, 0.36);
        }
      }
    }
    ctx.restore();
  },
};
