import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'riggingSize', label: 'Rigging Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ropes', label: 'Ropes', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'crew', label: 'Crew', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;

type Ctx = CanvasRenderingContext2D;

type Dot = readonly [number, number];

type Paint = string | CanvasGradient;

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** The item at any place of an endless row, also before its start */
const ring = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

const clamp = (value: number, from = 0, to = 1) => Math.max(from, Math.min(to, value));

const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];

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
    skins: warm ? ['#f2c6a4', '#8f5c40', '#d9a07a', '#6f4532', '#c98c61', '#f0b994', '#a86f4c'] : tones([0.98, 0.7, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#a85f30', '#d9a24e', '#26211f'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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

/** Ink or paper, whichever shows on a colour */
const inkOn = (look: Look, color: string) => distinct(color, [look.ink, look.pale], 95);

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
    readonly rim = 0.012,
  ) {}
  /** The same drawing plane moved, turned and scaled. Small things get a slightly thinner rim. */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim / size ** 0.75) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim * 2, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.74) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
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
    if (rim > 0) paint(deep(look, color, 0.74), Math.max(rim, 0.6 / pixel));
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

// ── People, one unit tall, feet at y = 0 ─────────

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'chef' | 'sailor' | 'turban' | 'beret' | 'topper' | 'brim' | 'party';

type Mood = 'smile' | 'open' | 'closed' | 'sour' | 'laugh' | 'calm' | 'blow';

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  hat: Hat;
  cap: string;
  /** Hair: 0 short, 1 bun, 2 long, 3 tails, 4 curls, 5 bob, 6 bald with a fringe of hair, 7 side parting */
  style: number;
  /** 0 none, 1 moustache, 2 full */
  beard: number;
  cut: 'trousers' | 'shorts' | 'skirt' | 'dress' | 'coat';
  /** Length of the sleeves, from 0 to 1 */
  sleeve: number;
  /** 0 plain, 1 stripes, 2 dots, 3 waistcoat, 4 one broad stripe, 5 checks, 6 leaves */
  cloth: number;
  /** Width of the body, 1 is slim */
  wide: number;
  child: boolean;
  specs: boolean;
}

/** Clothes that stand out from the skin and from what lies behind */
function wearOf(look: Look, rand: Rand, behind: string, change: Partial<Wear> = {}, colors: readonly string[] = look.brights): Wear {
  const own = rolls(rand, 18);
  const { pale, ink } = look;
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = [...colors, pale].filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const skin = pick(look.skins, own[0]);
  const top = change.top ?? distinct(skin, [pick(pool, own[1]), pick(pool, own[2]), ...pool, pale, ink], 92);
  const low = distinct(top, [pick(pool, own[3]), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pick(pool, own[4]), pale, ink], 85);
  const cut = pick(['trousers', 'trousers', 'skirt', 'dress', 'coat', 'shorts'] as const, own[8]);
  const child = change.child ?? own[11] < 0.22;
  const old = own[13] < 0.16;
  const hair = distinct(skin, [old ? lerpColor(ink, pale, 0.74) : pick(look.hairs, own[5]), ...look.hairs, ink], 55);
  return {
    skin,
    hair,
    top,
    low,
    trim: distinct(top, [pick(pool, own[6]), pale, ink], 85),
    shoe: distinct(low, [clear(ink) ? ink : pale, pick(pool, own[7]), pale], 60),
    hat: 'none',
    cap: distinct(hair, [pick(colors, own[17]), ...colors, pale], 80),
    style: Math.floor(own[9] * 8),
    beard: (cut === 'trousers' || cut === 'shorts') && !child && own[12] < 0.45 ? 1 + Math.floor((own[12] / 0.45) * 2) : 0,
    cut,
    sleeve: own[16] < 0.4 ? 0.42 : 1,
    cloth: Math.floor(own[10] * 7),
    wide: 0.95 + own[14] ** 1.6 * 0.5,
    child,
    specs: own[15] < 0.15,
    ...change,
  };
}

interface Pose {
  hip: Dot;
  neck: Dot;
  /** The hand on the left (or behind), then the one on the right (or in front) */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** -1 looks left, 0 at us, 1 right */
  face: number;
  /** Seen from behind */
  back?: boolean;
  nod?: number;
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  /** Stretched toes */
  point?: boolean;
}

const STAND: Pose = { hip: [0, -0.47], neck: [0, -0.79], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.06, 0], [0.06, 0]], face: 0, arms: [1, -1], legs: [0, 0] };

const posed = (change: Partial<Pose>, base: Pose = STAND): Pose => ({ ...base, ...change });

interface Extras {
  mood?: Mood;
  /** Drawn on the head (radius one), on the chest, behind the back, or in the hands; the pen stands at that place */
  hat?: (pen: Pen) => void;
  torso?: (pen: Pen) => void;
  behind?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  /** Between the body and the arm in front */
  lap?: (pen: Pen) => void;
}

function drawHat(pen: Pen, hat: Hat, color: string, face: number, back: boolean) {
  const { look } = pen;
  const s = back ? 0 : face * 0.3;
  const dome = (low = -0.36, high = -1.55) => (c: Ctx) => {
    c.moveTo(-1.06, low);
    c.bezierCurveTo(-1.12, high, 1.12, high, 1.06, low);
    c.quadraticCurveTo(0, low - 0.2, -1.06, low);
    c.closePath();
  };
  const band = distinct(color, [near(look, 4, 0.42), look.ink, look.pale], 80);
  if (hat === 'cap') {
    pen.form(color, dome());
    if (!back) pen.form(deep(look, color, 0.24), (c) => {
      c.moveTo(-0.74 + face * 0.5, -0.5);
      c.quadraticCurveTo(face * 1.3, -0.12, 0.74 + face * 0.5, -0.5);
      c.quadraticCurveTo(face * 0.8, -0.74, -0.74 + face * 0.5, -0.5);
    });
    pen.ball(deep(look, color, 0.24), 0, -1.25, 0.11, 0.08, 0, 0);
  } else if (hat === 'bobble') {
    pen.form(color, dome(-0.36, -1.8));
    pen.clip(dome(-0.36, -1.8), () => pen.curve(light(look, color, 0.5), 0.2, [[-1.1, -0.86], [0, -1.02], [1.1, -0.86]]));
    pen.limb(light(look, color, 0.4), [[-1.04, -0.42], [0, -0.58], [1.04, -0.42]], [0.17, 0.17, 0.17]);
    pen.ball(light(look, color, 0.5), 0, -1.55, 0.32);
  } else if (hat === 'straw' || hat === 'brim') {
    const flat = hat === 'straw' ? 1.7 : 1.4;
    pen.ball(color, 0, -0.52, flat, 0.34);
    const crown = (c: Ctx) => {
      c.moveTo(-0.84, -0.56);
      c.bezierCurveTo(-0.84, hat === 'straw' ? -1.6 : -1.9, 0.84, hat === 'straw' ? -1.6 : -1.9, 0.84, -0.56);
      c.quadraticCurveTo(0, -0.38, -0.84, -0.56);
      c.closePath();
    };
    pen.form(color, crown);
    pen.clip(crown, () => pen.curve(band, 0.24, [[-0.9, -0.72], [0, -0.54], [0.9, -0.72]]));
  } else if (hat === 'topper') {
    pen.ball(color, 0, -0.6, 1.36, 0.28);
    pen.form(color, (c) => {
      c.moveTo(-0.78, -0.62);
      c.lineTo(-0.86, -1.95);
      c.quadraticCurveTo(0, -2.12, 0.86, -1.95);
      c.lineTo(0.78, -0.62);
      c.quadraticCurveTo(0, -0.42, -0.78, -0.62);
      c.closePath();
    });
    pen.curve(band, 0.2, [[-0.72, -0.78], [0, -0.6], [0.72, -0.78]]);
  } else if (hat === 'chef') {
    for (const [x, y, r] of [[-0.62, -1.42, 0.5], [0.62, -1.42, 0.5], [0, -1.66, 0.6]]) pen.ball(color, x, y, r);
    pen.box(color, -0.8, -1.36, 1.6, 0.9, 0.1);
    pen.flat(color, -0.7, -1.5, 1.4, 0.4);
    for (const x of [-0.36, 0.02, 0.4]) pen.line(deep(look, color, 0.22), 0.05, [x, -1.2], [x, -0.72]);
  } else if (hat === 'sailor') {
    pen.blob(color, [[-0.94, -0.72], [-1.24, -1.1], [-0.6, -1.42], [0.6, -1.42], [1.24, -1.1], [0.94, -0.72]]);
    pen.limb(band, [[-0.98, -0.46], [0, -0.62], [0.98, -0.46]], [0.15, 0.15, 0.15]);
    pen.ball(near(look, 4, 0.42), 0, -1.42, 0.18);
  } else if (hat === 'beret') {
    pen.blob(color, [[-1.0, -0.5], [-1.3 + s, -0.96], [-0.3, -1.42], [0.9 + s, -1.24], [1.3 + s, -0.76], [1.0, -0.5], [0, -0.66]]);
    pen.line(deep(look, color, 0.4), 0.12, [0, -1.4], [0.06, -1.6]);
  } else if (hat === 'turban') {
    pen.blob(color, [[-1.1, -0.34], [-1.2, -1], [-0.5, -1.55], [0.5, -1.55], [1.2, -1], [1.1, -0.34], [0, -0.6]]);
    for (const k of [0, 1, 2]) pen.curve(deep(look, color, 0.35), 0.06, [[-1.05 + k * 0.2, -0.5 - k * 0.32], [k * 0.14, -0.72 - k * 0.3], [1 - k * 0.08, -0.62 - k * 0.3]]);
  } else if (hat === 'scarf') {
    if (back) pen.poly(color, [[-1.06, -0.4], [-0.6, -1.2], [0.6, -1.2], [1.06, -0.4], [0, 0.7]]);
    else {
      pen.form(color, (c) => {
        c.moveTo(-1.04, 0.1);
        c.bezierCurveTo(-1.3, -1.5, 1.3, -1.5, 1.04, 0.1);
        c.quadraticCurveTo(0.7, -0.62 , s, -0.66);
        c.quadraticCurveTo(-0.7, -0.62, -1.04, 0.1);
        c.closePath();
      });
      if (pen.pixel > 12) for (const x of [-0.6, 0, 0.6]) pen.disc(band, x, -0.92 + Math.abs(x) * 0.2, 0.09);
    }
  } else if (hat === 'band') pen.curve(color, 0.24, [[-0.96, -0.32], [s * 0.5, -0.58], [0.96, -0.32]]);
  else if (hat === 'party') {
    const cone: readonly Dot[] = [[-0.56, -0.74], [0.1, -2.1], [0.62, -0.72]];
    pen.poly(color, cone);
    pen.clip((c) => cone.forEach((dot) => c.lineTo(...dot)), () => {
      for (const y of [-0.92, -1.36, -1.8]) pen.line(band, 0.14, [-0.8, y + 0.16], [0.8, y - 0.16]);
    });
    pen.ball(light(look, color, 0.6), 0.1, -2.12, 0.2);
  }
}

/** A head of radius one. `face` turns it from -1 to 1. */
function drawHead(pen: Pen, wear: Pick<Wear, 'skin' | 'hair' | 'style' | 'beard' | 'specs' | 'hat' | 'cap'>, face: number, back = false, mood: Mood = 'smile', more?: (pen: Pen) => void) {
  const { look } = pen;
  const { skin, hair, beard, specs, hat, cap } = wear;
  const covered = hat === 'chef' || hat === 'turban' || hat === 'scarf';
  const style = covered && (wear.style === 1 || wear.style === 4) ? 0 : wear.style;
  const way = face < 0 ? -1 : 1;
  const sheen = light(look, hair, 0.22);
  if (style === 1) pen.ball(hair, -face * 0.5, -1.16, 0.46, 0.42);
  if (style === 3) for (const side of face ? [-way] : [-1, 1]) {
    pen.blob(hair, [[side * 0.8, -0.35], [side * 1.5, -0.45], [side * 1.72, 0.3], [side * 1.42, 0.95], [side * 1.05, 0.3]]);
    pen.ball(look.pale, side * 0.98, -0.16, 0.16, 0.2, 0, 0.05);
  }
  if (!back) {
    if (style === 2) pen.blob(hair, [[0, -1.1], [1.06, -0.6], [1.18, 0.5], [1.06, 1.36], [0, 1.2], [-1.06, 1.36], [-1.18, 0.5], [-1.06, -0.6]]);
    if (style === 5) pen.blob(hair, [[0, -1.1], [1.06, -0.6], [1.22, 0.2], [1.02, 0.72], [-1.02, 0.72], [-1.22, 0.2], [-1.06, -0.6]]);
    if (style === 4) for (let i = 0; i < 11; i++) pen.ball(hair, Math.cos(i * 0.4 + 2.72) * 0.94, -0.16 + Math.sin(i * 0.4 + 2.72) * 0.94, 0.38, 0.38, 0, pen.rim * 0.8);
  }
  for (const side of [-1, 1]) if (!face || side !== way) pen.ball(skin, side * 0.96 - face * 0.16, 0.1, 0.17, 0.22);
  pen.blob(skin, [[0, -1], [0.78, -0.68], [0.96, 0.06], [0.68, 0.74], [0, 1.02], [-0.68, 0.74], [-0.96, 0.06], [-0.78, -0.68]]);
  if (back) {
    const drop = style === 2 ? 1.36 : style === 5 ? 0.8 : style === 6 ? 0.5 : 0.62;
    if (style === 4) for (const [x, y, r] of [[-0.6, -0.6, 0.5], [0, -0.82, 0.52], [0.6, -0.6, 0.5], [-0.84, 0, 0.42], [0.84, 0, 0.42], [-0.5, 0.42, 0.44], [0.5, 0.42, 0.44], [0, 0.1, 0.7]]) pen.ball(hair, x, y, r, r, 0, pen.rim * 0.8);
    else pen.blob(hair, [[0, -1.12], [0.86, -0.74], [1.05, 0], [0.9, drop * 0.8], [0, drop], [-0.9, drop * 0.8], [-1.05, 0], [-0.86, -0.74]]);
    if (style !== 4) for (const x of [-0.45, 0, 0.45]) pen.curve(sheen, 0.06, [[x * 0.5, -0.8], [x * 1.3, -0.1], [x * 1.2, drop * 0.72]]);
    drawHat(pen, hat, cap, face, true);
    more?.(pen);
    return;
  }
  const s = face * 0.3;
  if (style === 6) for (const side of [-1, 1]) pen.blob(hair, [[side * 0.86, -0.4], [side * 1.12, 0], [side * 1.0, 0.36], [side * 0.8, 0.1]]);
  else pen.form(hair, (c) => {
    c.moveTo(-1.02, 0.08);
    c.bezierCurveTo(-1.2, -1.38, 1.2, -1.38, 1.02, 0.08);
    if (style === 7) {
      c.quadraticCurveTo(0.94, -0.36, 0.72, -0.44);
      c.quadraticCurveTo(0, -0.34, -0.4 + s, -0.74);
      c.quadraticCurveTo(-0.86, -0.4, -1.02, 0.08);
    } else {
      c.quadraticCurveTo(0.9, -0.36, 0.42 + s, -0.5);
      c.quadraticCurveTo(-0.5 + s, -0.56, -0.8 + s * 0.6, -0.24);
      c.quadraticCurveTo(-0.94, -0.12, -1.02, 0.08);
    }
  });
  const line = distinct(skin, [look.ink, look.pale], 55);
  const blush = lerpColor(skin, look.single ? look.ink : near(look, 6, 0.5), 0.24);
  const [a, b] = [s - 0.35 * (1 + (face > 0 ? 0 : -Math.abs(face) * 0.3)), s + 0.35 * (1 + (face < 0 ? 0 : -Math.abs(face) * 0.3))];
  const eyeY = 0.02;
  // Coloured frames with tinted glass
  const frame = distinct(skin, [near(look, 8, 0.36), near(look, 215, 0.3), line], 80);
  for (const x of [a, b]) {
    pen.disc(blush, x + (x < s ? -0.2 : 0.2) * (1 - Math.abs(face) * 0.5), 0.36, mood === 'blow' ? 0.24 : 0.17, mood === 'blow' ? 0.2 : 0.12);
    if (mood === 'closed' || mood === 'laugh' || mood === 'blow') pen.arc(line, 0.09, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.14, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
    else pen.disc(line, x, eyeY, 0.1, 0.13);
    if (specs) pen.form(withAlpha(near(look, 200, 0.55), 0.4), (c) => c.ellipse(x, eyeY + 0.02, 0.27, 0.25, 0, 0, TAU), 0.05, frame);
  }
  if (specs) pen.line(frame, 0.09, [a + 0.24, eyeY], [b - 0.24, eyeY]);
  pen.disc(lerpColor(skin, look.ink, 0.2), s * 1.35, 0.22, 0.1, 0.075);
  const y = beard ? 0.7 : 0.56;
  if (beard === 2) {
    pen.blob(hair, [[-0.96, 0.16], [-0.66, 0.5], [s, 0.36], [0.66, 0.5], [0.96, 0.16], [0.84, 0.94], [s, 1.4], [-0.84, 0.94]]);
    pen.disc(skin, s, 0.68, 0.3, 0.17);
  }
  if (beard === 1) for (const side of [-1, 1]) pen.limb(hair, [[s + side * 0.05, 0.4], [s + side * 0.34, 0.46], [s + side * 0.6, 0.26]], [0.12, 0.12, 0.04], 0.025);
  if (mood === 'open' || mood === 'blow') pen.disc(line, s, y + 0.02, mood === 'blow' ? 0.09 : 0.15, mood === 'blow' ? 0.09 : 0.17);
  else if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(s - 0.3, y - 0.1);
    c.quadraticCurveTo(s, y - 0.02, s + 0.3, y - 0.1);
    c.quadraticCurveTo(s, y + 0.44, s - 0.3, y - 0.1);
  }, 0);
  else if (mood === 'sour') pen.arc(line, 0.09, s, y + 0.2, 0.22, 1.2 * Math.PI, 1.8 * Math.PI);
  else if (mood === 'calm') pen.line(line, 0.09, [s - 0.16, y], [s + 0.16, y]);
  else pen.arc(line, 0.09, s, y - 0.2, 0.26, 0.16 * Math.PI, 0.84 * Math.PI);
  drawHat(pen, hat, cap, face, false);
  more?.(pen);
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look } = pen;
  const { skin, top, low, trim, shoe, cut, cloth, wide, child, sleeve } = wear;
  const { hip, neck, hands, feet, face, back = false, nod = 0, arms = [1, -1], legs = [-1, -1], point = false } = pose;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  /** A place on the torso: along the spine from neck (0) to hip (1), and across it */
  const on = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across * wide, neck[1] + uy * along - (ux / spine) * across * wide];
  const slim = 1 - Math.abs(face) * 0.3;
  const lean = Math.atan2(-ux, uy);
  const bare = cut !== 'trousers' && cut !== 'coat';
  const thick = 0.75 + wide * 0.25;
  const leg = (i: 0 | 1) => {
    const start = on(1, (i ? 1 : -1) * 0.036);
    const foot: Dot = [feet[i][0], feet[i][1] - 0.035];
    const knee = legs[i] ? elbow(start, foot, 0.225, 0.225, legs[i]) : between(start, foot, 0.5);
    pen.limb(bare ? skin : low, [start, knee, foot], (bare ? [0.04, 0.034, 0.025] : [0.054, 0.046, 0.036]).map((w) => w * thick));
    if (cut === 'shorts') pen.limb(low, [start, between(start, knee, 0.8)], [0.056 * thick, 0.056 * thick]);
    const [x, y] = foot;
    if (point) {
      const [dx, dy] = [foot[0] - knee[0], foot[1] - knee[1]];
      const far = Math.hypot(dx, dy) || 1;
      pen.limb(shoe, [foot, [x + (dx / far) * 0.08, y + (dy / far) * 0.08]], [0.032, 0.016]);
    } else if (Math.abs(face) < 0.3) pen.ball(shoe, x + (i ? 0.012 : -0.012), y + 0.014, 0.048, 0.03);
    else pen.form(shoe, (c) => {
      const w = face < 0 ? -1 : 1;
      c.moveTo(x - w * 0.042, y - 0.01);
      c.lineTo(x + w * 0.02, y - 0.014);
      c.quadraticCurveTo(x + w * 0.095, y, x + w * 0.09, y + 0.035);
      c.lineTo(x - w * 0.042, y + 0.035);
      c.closePath();
    });
  };
  const arm = (i: 0 | 1) => {
    const start = on(0.14, (i ? 1 : -1) * 0.076 * slim);
    const joint = elbow(start, hands[i], 0.16, 0.16, arms[i]);
    const reach = Math.min(1, 0.318 / Math.max(0.01, Math.hypot(hands[i][0] - start[0], hands[i][1] - start[1])));
    const hand = between(start, hands[i], reach);
    const tone = face && i === (face > 0 ? 0 : 1) ? deep(look, top, 0.16) : top;
    if (sleeve < 0.9) pen.limb(skin, [start, joint, hand], [0.034 * thick, 0.029 * thick, 0.023]);
    if (sleeve > 0.6) pen.limb(tone, [start, joint, between(joint, hand, 0.74)], [0.042 * thick, 0.035 * thick, 0.031]);
    else if (sleeve > 0) pen.limb(tone, [start, between(start, joint, sleeve * 1.7)], [0.043 * thick, 0.041 * thick]);
    pen.ball(skin, hand[0], hand[1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hand[0], hand[1], 1, held);
  };
  const [rear, front] = (face < 0 ? [1, 0] : [0, 1]) as [0 | 1, 0 | 1];
  if (extra.behind) pen.at(neck[0], neck[1], 1, extra.behind, lean);
  if (back) {
    arm(0);
    arm(1);
  } else if (face) arm(rear);
  leg(rear);
  leg(front);
  const [w0, w1] = [0.078 * slim, 0.072 * slim];
  const hem = cut === 'dress' ? 0.3 : cut === 'coat' ? 0.24 : cut === 'skirt' ? 0.22 : 0;
  const flare = cut === 'coat' ? 0.105 : 0.16;
  const sway = (feet[0][0] + feet[1][0]) / 2 - hip[0];
  // A skirt ends above the knees of somebody who sits
  const drop = Math.min(hem, Math.max(0.09, (Math.max(feet[0][1], feet[1][1]) - hip[1]) * 0.62));
  const wave = clamp(sway * 0.6, -0.2, 0.2);
  const skirt = (c: Ctx, from: number) => {
    const y = hip[1] + drop;
    c.moveTo(...on(from, -w1 * 0.95));
    c.quadraticCurveTo(hip[0] - 0.085 * wide, hip[1] + 0.02, hip[0] - flare * wide + wave, y);
    c.quadraticCurveTo(hip[0] + wave, y + 0.04, hip[0] + flare * wide + wave, y);
    c.quadraticCurveTo(hip[0] + 0.085 * wide, hip[1] + 0.02, ...on(from, w1 * 0.95));
    c.closePath();
  };
  const trunk = (c: Ctx) => {
    c.moveTo(...on(0.06, -w0));
    c.quadraticCurveTo(...on(-0.02, -w0 * 0.9), ...on(-0.03, -0.026));
    c.lineTo(...on(-0.03, 0.026));
    c.quadraticCurveTo(...on(-0.02, w0 * 0.9), ...on(0.06, w0));
    if (hem && cut !== 'skirt') {
      const [y, mid] = [hip[1] + drop, hip[0] + wave];
      c.quadraticCurveTo(...on(0.5, w0 * 1.02), ...on(0.74, w1 * 0.94));
      c.quadraticCurveTo(hip[0] + 0.088 * wide, hip[1] + 0.03, mid + flare * wide, y);
      c.quadraticCurveTo(mid, y + 0.04, mid - flare * wide, y);
      c.quadraticCurveTo(hip[0] - 0.088 * wide, hip[1] + 0.03, ...on(0.74, -w1 * 0.94));
    } else {
      c.quadraticCurveTo(...on(0.5, w0 * 1.08), ...on(1.04, w1 * 1.04));
      c.quadraticCurveTo(...on(1.1, 0), ...on(1.04, -w1 * 1.04));
    }
    c.quadraticCurveTo(...on(0.5, -w0 * 1.06), ...on(0.06, -w0));
    c.closePath();
  };
  pen.form(top, trunk);
  if (pen.pixel > 45) pen.clip(trunk, () => {
    if (cloth === 1) for (const t of [0.2, 0.44, 0.68, 0.92, 1.16, 1.4, 1.64]) pen.line(trim, 0.026, on(t, -0.2), on(t, 0.2));
    if (cloth === 2) for (let i = 0; i < 40; i++) pen.disc(trim, ...on(0.12 + Math.floor(i / 5) * 0.21, ((i % 5) - 2) * 0.055 + (Math.floor(i / 5) % 2) * 0.026), 0.012);
    if (cloth === 3 && !back) pen.facet(trim, on(0, -0.045 + face * 0.02), on(0, 0.045 + face * 0.02), on(0.6, face * 0.03));
    if (cloth === 4) pen.facet(trim, on(0.32, -0.2), on(0.32, 0.2), on(0.56, 0.2), on(0.56, -0.2));
    if (cloth === 5) {
      for (const t of [0.14, 0.44, 0.74, 1.04, 1.34, 1.64]) pen.line(withAlpha(trim, 0.75), 0.03, on(t, -0.2), on(t, 0.2));
      for (const a of [-0.09, -0.03, 0.03, 0.09]) pen.line(withAlpha(trim, 0.75), 0.022, on(-0.1, a), on(2, a * 1.3));
    }
    if (cloth === 6) for (let i = 0; i < 24; i++) pen.disc(trim, ...on(0.1 + Math.floor(i / 4) * 0.26, ((i % 4) - 1.5) * 0.06 + (Math.floor(i / 4) % 2) * 0.03), 0.021, 0.009, i % 2 ? 0.7 : -0.7);
  });
  if (cut === 'skirt') pen.form(low, (c) => skirt(c, 0.78));
  if (cut === 'dress') pen.clip(trunk, () => pen.curve(trim, 0.024, [[hip[0] - flare * wide * 1.1 + wave, hip[1] + drop - 0.035], [hip[0] + wave, hip[1] + drop - 0.012], [hip[0] + flare * wide * 1.1 + wave, hip[1] + drop - 0.035]]));
  if (cut === 'coat') pen.line(trim, 0.024, on(0.86, -w1), on(0.86, w1));
  if ((cut === 'trousers' || cut === 'shorts') && top !== low) pen.clip(trunk, () => pen.facet(low, on(0.88, -0.2), on(0.88, 0.2), on(1.3, 0.2), on(1.3, -0.2)));
  if (extra.torso) pen.at(neck[0], neck[1], 1, extra.torso, lean);
  extra.lap?.(pen);
  pen.limb(skin, [on(0.04, 0), [neck[0] + Math.sin(lean) * 0.03, neck[1] - 0.04]], [0.028, 0.027], 0);
  const size = child ? 0.128 : 0.1;
  const tilt = lean * 0.6 + nod;
  pen.at(neck[0] + Math.sin(tilt) * size * 1.15 + face * 0.014, neck[1] + 0.012 - Math.cos(tilt) * size * 1.15, size, (head) => drawHead(head, wear, face, back, extra.mood ?? 'smile', extra.hat), tilt);
  if (!back) {
    if (!face) arm(0);
    arm(face ? front : 1);
  }
}

/** About one unit long, feet at y = 0, turned to the right */
function drawCat(pen: Pen, fur: string, dark: string, pose: 'sit' | 'sleep' | 'walk') {
  const { look } = pen;
  const head = (x: number, y: number, shut = false) => pen.at(x, y, 0.24, (h) => {
    h.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
    h.ball(fur, 0, 0, 1.02, 0.86);
    h.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
    if (shut) for (const side of [-1, 1]) h.arc(dark, 0.12, side * 0.42, -0.08, 0.2, 0.2, Math.PI - 0.2);
    else for (const side of [-1, 1]) h.disc(dark, side * 0.42, -0.02, 0.13, 0.2);
    h.facet(near(look, 350, 0.6), [-0.13, 0.22], [0.13, 0.22], [0, 0.38]);
    if (h.pixel > 16) for (const side of [-1, 1]) for (const dy of [0.22, 0.42]) h.line(dark, 0.05, [side * 0.55, dy], [side * 1.25, dy + (dy - 0.32) * 0.8]);
  });
  if (pose === 'sleep') {
    pen.ball(fur, 0, -0.24, 0.52, 0.25);
    for (const x of [-0.14, 0.04, 0.22]) pen.curve(dark, 0.04, [[x, -0.47 + Math.abs(x) * 0.05], [x + 0.05, -0.38], [x + 0.03, -0.3]]);
    pen.limb(fur, [[-0.42, -0.14], [-0.4, -0.03], [0.05, -0.02], [0.26, -0.05]], [0.06, 0.07, 0.065, 0.05]);
    head(0.4, -0.24, true);
  } else if (pose === 'sit') {
    pen.limb(fur, [[-0.24, -0.08], [-0.5, -0.06], [-0.56, -0.3], [-0.46, -0.42]], [0.06, 0.06, 0.055, 0.04]);
    pen.form(fur, (c) => {
      c.moveTo(-0.3, 0);
      c.bezierCurveTo(-0.46, -0.4, -0.12, -0.5, -0.04, -0.78);
      c.lineTo(0.22, -0.78);
      c.quadraticCurveTo(0.3, -0.4, 0.26, 0);
      c.closePath();
    });
    pen.line(dark, 0.02, [0.12, 0], [0.12, -0.26]);
    head(0.1, -0.88);
  } else {
    pen.limb(fur, [[-0.4, -0.42], [-0.62, -0.56], [-0.6, -0.86], [-0.48, -0.94]], [0.05, 0.05, 0.05, 0.035]);
    for (const [x, to] of [[-0.3, -0.38], [0.22, 0.32]]) pen.limb(deep(look, fur, 0.2), [[x, -0.34], [to, 0]], [0.07, 0.05]);
    pen.blob(fur, [[-0.42, -0.5], [0, -0.52], [0.36, -0.56], [0.36, -0.3], [0, -0.24], [-0.4, -0.26]]);
    for (const [x, to] of [[-0.28, -0.2], [0.26, 0.18]]) pen.limb(fur, [[x, -0.34], [to, 0]], [0.075, 0.05]);
    for (const x of [-0.2, -0.02, 0.16]) pen.line(dark, 0.04, [x, -0.52], [x + 0.02, -0.4]);
    head(0.46, -0.68);
  }
}

/** One unit long, feet at y = 0, turned to the right */
function drawBird(pen: Pen, body: string, wing: string, beak: string, sings = false) {
  const line = inkOn(pen.look, body);
  for (const x of [-0.04, 0.08]) pen.line(beak, 0.04, [x, -0.2], [x, 0]);
  pen.poly(wing, [[-0.3, -0.42], [-0.66, -0.4], [-0.62, -0.26], [-0.26, -0.28]]);
  pen.blob(body, [[-0.36, -0.36], [-0.1, -0.56], [0.12, -0.82], [0.36, -0.78], [0.4, -0.54], [0.24, -0.24], [-0.06, -0.14], [-0.3, -0.22]]);
  pen.blob(wing, [[-0.34, -0.38], [-0.08, -0.5], [0.08, -0.38], [-0.04, -0.24], [-0.32, -0.26]]);
  if (sings) {
    pen.poly(beak, [[0.38, -0.72], [0.62, -0.84], [0.42, -0.62]]);
    pen.poly(beak, [[0.38, -0.62], [0.58, -0.54], [0.36, -0.54]]);
  } else pen.poly(beak, [[0.38, -0.72], [0.6, -0.62], [0.36, -0.56]]);
  pen.disc(line, 0.25, -0.67, 0.035, 0.042);
}

const starPath = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) c.lineTo(...polar(i % 2 ? r * inner : r, turn + (i * Math.PI) / points, x, y));
  c.closePath();
};

/** A drawn note of music */
function note(pen: Pen, color: string, x: number, y: number, size: number, pair = false, turn = 0.1) {
  pen.at(x, y, size, (p) => {
    const heads = pair ? [-0.35, 0.35] : [0];
    for (const hx of heads) {
      p.disc(color, hx, 0, 0.24, 0.17, -0.4);
      p.line(color, 0.08, [hx + 0.2, -0.04], [hx + 0.2, -0.95]);
    }
    if (pair) p.facet(color, [-0.19, -1], [0.59, -1], [0.59, -0.74], [-0.19, -0.74]);
    else p.curve(color, 0.12, [[0.2, -0.93], [0.36, -0.66], [0.56, -0.56], [0.5, -0.3]]);
  }, turn);
}

// ── Ropes and knots. A sailor is one unit tall. ─────────

interface Paints {
  look: Look;
  colors: string[];
  rope: string;
  wood: string;
  canvas: string;
  sea: string;
}

/** A laid rope: a cord with slanted strands */
function rope(pen: Pen, color: string, width: number, points: readonly Dot[]) {
  pen.curve(deep(pen.look, color, 0.74), width + pen.rim * 2, points);
  pen.curve(color, width, points);
  if (width * pen.pixel < 4) return;
  const spots = sampleLimb(points, [width], 10);
  const strand = deep(pen.look, color, 0.36);
  let due = 0;
  for (let i = 1; i < spots.length; i++) {
    const [[x0, y0], [x1, y1]] = [spots[i - 1], spots[i]];
    const far = Math.hypot(x1 - x0, y1 - y0);
    if (far < 1e-6) continue;
    const [ux, uy] = [(x1 - x0) / far, (y1 - y0) / far];
    for (; due < far; due += width * 1.15) {
      const [x, y] = [x0 + ux * due, y0 + uy * due];
      const [a, b] = [width * 0.34, width * 0.4];
      pen.line(strand, width * 0.16, [x - ux * a + uy * b, y - uy * a - ux * b], [x + ux * a - uy * b, y + uy * a + ux * b]);
    }
    due -= far;
  }
}

/** Two bights through each other, with their ends left and right */
function reefKnot(pen: Pen, a: string, b: string, x: number, y: number, size: number, turn = 0, open = 0) {
  pen.at(x, y, size, (p) => {
    const w = 0.2;
    const left: Dot[] = [[-1.5, -0.22], [-0.7, -0.26], [0.1, -0.42], [0.56 - open, 0], [0.1, 0.42], [-0.7, 0.26], [-1.5, 0.22]];
    const right: Dot[] = left.map(([px, py]): Dot => [-px, py]);
    rope(p, a, w, left);
    rope(p, b, w, right);
    // The first rope comes up again on one side of each crossing
    p.clip((c) => c.rect(-0.42, -0.62, 0.5, 0.62), () => rope(p, a, w, left));
    p.clip((c) => c.rect(0.08, 0, 0.6, 0.6), () => rope(p, a, w, left));
    p.clip((c) => c.rect(0.24, -0.22, 0.5, 0.44), () => rope(p, a, w, left));
  }, turn);
}

/** Turns of rope around a crossing of two spars, first one way, then the other */
function lashing(pen: Pen, color: string, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    for (const k of [-0.24, 0, 0.24]) rope(p, color, 0.17, [[-0.62 + k, 0.62 + k], [0.62 + k, -0.62 + k]]);
    for (const k of [-0.24, 0, 0.24]) rope(p, color, 0.17, [[-0.62 + k, -0.62 - k], [0.62 + k, 0.62 - k]]);
    p.clip((c) => c.rect(-0.18, -0.5, 0.36, 0.36), () => rope(p, color, 0.17, [[-0.62, 0.62], [0.62, -0.62]]));
  });
}

/** A round turn with two ends, where a rope is made fast */
function hitch(pen: Pen, color: string, x: number, y: number, size: number, turn = 0) {
  pen.at(x, y, size, (p) => {
    rope(p, color, 0.24, [[0.1, 0.3], [0.2, 0.9], [0.05, 1.25]]);
    rope(p, color, 0.24, [[-0.2, 0.3], [-0.34, 0.75], [-0.56, 1]]);
    for (const k of [-0.24, 0.02, 0.28]) rope(p, color, 0.24, [[-0.5, k + 0.08], [0, k + 0.14], [0.5, k - 0.06]]);
    rope(p, color, 0.24, [[-0.4, 0.42], [0.36, -0.3]]);
  }, turn);
}

// ── Sails ─────────

const HALF = 1.72;
const FALL = 2.02;
const sailPath = (c: Ctx) => {
  c.moveTo(-HALF + 0.12, 0.05);
  c.lineTo(HALF - 0.12, 0.05);
  c.bezierCurveTo(HALF - 0.22, 0.7, HALF + 0.02, 1.4, HALF + 0.1, FALL + 0.1);
  c.bezierCurveTo(HALF * 0.45, FALL - 0.4, -HALF * 0.45, FALL - 0.4, -HALF - 0.1, FALL + 0.1);
  c.bezierCurveTo(-HALF - 0.02, 1.4, -HALF + 0.22, 0.7, -HALF + 0.12, 0.05);
  c.closePath();
};
/** Seven designs: the pen's unit is a sailor, the middle of the cloth lies at (0, 0.95) */
const SAILS: readonly ((pen: Pen, a: string, b: string, cloth: string) => void)[] = [
  (p, a, b, cloth) => { // the sun, with broad stripes
    for (let i = -5; i < 6; i += 2) p.facet(a, [i * 0.4 - 0.2, 0], [i * 0.4 + 0.2, 0], [i * 0.42 + 0.21, 2.4], [i * 0.42 - 0.21, 2.4]);
    p.disc(cloth, 0, 0.92, 0.74);
    p.form(b, (c) => starPath(c, 0, 0.92, 0.66, 14, 0.68), 0);
    p.disc(cloth, 0, 0.92, 0.37);
    p.disc(b, 0, 0.92, 0.3);
    for (const s of [-1, 1]) p.disc(cloth, s * 0.1, 0.86, 0.035, 0.045);
    p.arc(cloth, 0.035, 0, 0.94, 0.12, 0.3, Math.PI - 0.3);
  },
  (p, a, b, cloth) => { // a whale on waves
    p.facet(a, [-2, 1.24], [2, 1.24], [2, 2.6], [-2, 2.6]);
    for (const y of [1.24, 1.56, 1.88]) p.curve(y === 1.24 ? a : cloth, 0.09, Array.from({ length: 21 }, (_, i): Dot => [-2 + i * 0.2, y + (i % 2 ? 0.07 : -0.07)]));
    p.blob(b, [[-0.86, 0.84], [-0.62, 0.42], [0.02, 0.36], [0.5, 0.72], [0.84, 0.62], [0.78, 1.0], [0.26, 1.22], [-0.56, 1.2]], 0);
    p.poly(b, [[0.68, 0.76], [0.6, 0.3], [0.86, 0.48], [1.1, 0.28], [1.0, 0.72]], 0);
    p.disc(cloth, -0.54, 0.76, 0.05, 0.06);
    p.arc(cloth, 0.035, -0.62, 0.86, 0.2, 0.2, 1.5);
    for (const s of [-1, 1]) p.curve(b, 0.06, [[-0.34, 0.34], [-0.34 + s * 0.05, 0.18], [-0.34 + s * 0.24, 0.17]]);
  },
  (p, a, b, cloth) => { // scales
    for (let j = 6; j >= 0; j--) for (let i = -5; i < 6; i++) {
      const [x, y] = [(i + (j % 2) * 0.5) * 0.46, 0.12 + j * 0.31];
      p.disc(cloth, x, y, 0.25, 0.3);
      p.disc([a, b, a][(i + j + 12) % 3], x, y - 0.02, 0.2, 0.25);
      p.disc(cloth, x, y - 0.06, 0.08, 0.1);
    }
  },
  (p, a, b, cloth) => { // the full moon sleeps on clouds
    p.facet(a, [-2, 0], [2, 0], [2, 2.6], [-2, 2.6]);
    for (const [x, y, r] of [[1.02, 0.42, 0.17], [-1.1, 0.5, 0.2], [1.24, 0.98, 0.13], [-0.86, 1.06, 0.12]]) p.form(cloth, (c) => starPath(c, x, y, r, 8, 0.4), 0);
    p.disc(b, 0, 0.84, 0.68);
    p.disc(cloth, 0, 0.84, 0.6);
    for (const s of [-1, 1]) {
      p.arc(b, 0.05, s * 0.22, 0.74, 0.1, 0.2, Math.PI - 0.2);
      p.disc(a, s * 0.34, 0.94, 0.08);
    }
    p.arc(b, 0.05, 0, 0.92, 0.16, 0.4, Math.PI - 0.4);
    for (const [x, y, r] of [[-1.5, 1.56, 0.34], [-1.0, 1.44, 0.3], [-0.46, 1.5, 0.28], [0.1, 1.46, 0.3], [0.66, 1.5, 0.28], [1.2, 1.42, 0.32], [1.7, 1.56, 0.3]]) p.disc(b, x, y, r);
    p.facet(b, [-2, 1.56], [2, 1.56], [2, 2.6], [-2, 2.6]);
  },
  (p, a, b, cloth) => { // chequers with a large anchor
    for (let j = 0; j < 7; j++) for (let i = -5; i < 5; i++) if ((i + j) % 2 === 0) p.flat(a, i * 0.4, j * 0.36, 0.4, 0.36);
    p.disc(cloth, 0, 0.94, 0.76);
    p.arc(b, 0.09, 0, 0.42, 0.11, 0, TAU);
    p.line(b, 0.11, [0, 0.54], [0, 1.44]);
    p.line(b, 0.1, [-0.24, 0.68], [0.24, 0.68]);
    p.arc(b, 0.11, 0, 0.98, 0.46, 0.25, Math.PI - 0.25);
    for (const s of [-1, 1]) p.facet(b, [s * 0.6, 0.98], [s * 0.34, 1.08], [s * 0.52, 1.24]);
  },
  (p, a, b, cloth) => { // one great flower
    for (const [x, y, r, color] of [[0, 0.9, 0.86, a], [-1.42, 0.3, 0.44, b], [1.42, 0.3, 0.44, b], [-1.4, 1.7, 0.42, b], [1.4, 1.7, 0.42, b]] as const) {
      for (let i = 0; i < 8; i++) p.disc(color, ...polar(r * 0.62, (i / 8) * TAU, x, y), r * 0.36, r * 0.21, (i / 8) * TAU);
      p.disc(cloth, x, y, r * 0.26);
      p.disc(color === a ? b : a, x, y, r * 0.18);
    }
  },
  (p, a, b, cloth) => { // slanting bands with a fish
    for (let i = -5; i < 6; i++) p.facet(i % 2 ? a : b, [i * 0.52 - 0.18, 0], [i * 0.52 + 0.16, 0], [i * 0.52 + 1.16, 2.5], [i * 0.52 + 0.82, 2.5]);
    p.disc(cloth, 0, 0.92, 0.86, 0.62);
    p.blob(a, [[-0.62, 0.92], [-0.2, 0.58], [0.3, 0.72], [0.44, 0.92], [0.3, 1.12], [-0.2, 1.26]], 0);
    p.facet(a, [0.36, 0.92], [0.74, 0.62], [0.74, 1.22]);
    for (const x of [-0.12, 0.08, 0.26]) p.arc(cloth, 0.05, x - 0.2, 0.92, 0.22, -0.9, 0.9);
    p.disc(cloth, -0.4, 0.84, 0.05);
  },
];

function drawSail(pen: Pen, { look, canvas, rope: line }: Paints, design: number, a: string, b: string) {
  pen.form(canvas, sailPath);
  pen.clip(sailPath, () => {
    ring(SAILS, design)(pen, a, b, canvas);
    // The belly of the cloth: seams, a shaded side and reef points
    for (const x of [-1.05, -0.35, 0.35, 1.05]) pen.curve(withAlpha(look.ink, 0.2), 0.018, [[x * 0.96, 0], [x * 1.0, 1], [x * 1.08, 2.2]]);
    pen.form(withAlpha(look.ink, 0.15), (c) => {
      c.moveTo(HALF, 0);
      c.bezierCurveTo(HALF - 0.6, 0.6, HALF - 0.4, 1.4, HALF - 0.3, 2.4);
      c.lineTo(HALF + 0.4, 2.4);
      c.lineTo(HALF + 0.4, 0);
      c.closePath();
    }, 0);
    pen.form(withAlpha(look.pale, 0.2), (c) => c.ellipse(-0.95, 0.9, 0.26, 0.9, 0.12, 0, TAU), 0);
    pen.flat(withAlpha(look.ink, 0.16), -2, 0, 4, 0.13);
  });
  for (let i = -4; i < 5; i++) {
    const x = i * 0.37;
    pen.line(deep(look, line, 0.6), 0.075, [x, -0.07], [x, 0.13]);
    pen.line(line, 0.045, [x, -0.07], [x, 0.13]);
  }
}

// ── Life in the rigging ─────────

interface Spot {
  pen: Pen;
  paints: Paints;
  colors: string[];
  serial: number;
  /** Some of the crew stays away when it is small. Give everybody a number. */
  here: (k: number) => boolean;
  wear: (k: number, change?: Partial<Wear>) => Wear;
  person: (k: number, x: number, y: number, pose: Pose, extra?: Extras, change?: Partial<Wear>, turn?: number, size?: number) => void;
}
const SIT = posed({ hip: [0, -0.05], neck: [0, -0.37], feet: [[-0.08, 0.36], [0.08, 0.36]], hands: [[-0.14, -0.14], [0.14, -0.14]], legs: [1, -1] });
/** In the net, seen from behind */
const CLIMB = [
  posed({ back: true, hands: [[-0.2, -1.12], [0.16, -0.92]], feet: [[-0.12, 0], [0.12, -0.2]], legs: [1, -1], arms: [-1, 1] }),
  posed({ back: true, hands: [[-0.16, -0.9], [0.2, -1.12]], feet: [[-0.12, -0.2], [0.12, 0]], legs: [1, -1], arms: [-1, 1] }),
  posed({ hip: [0.02, -0.46], neck: [0.08, -0.78], hands: [[-0.14, -0.96], [0.34, -0.62]], feet: [[-0.1, 0], [0.12, -0.06]], face: 0.4, legs: [1, -1], arms: [-1, 1] }),
];
const gullUp = (pen: Pen, look: Look, x: number, y: number, size: number, turn: number) => pen.at(x, y, size, (p) => {
  const wing = lerpColor(look.pale, look.ink, 0.22);
  for (const s of [-1, 1]) {
    p.blob(look.pale, [[s * 0.06, -0.1], [s * 0.5, -0.24], [s * 1.0, 0.1], [s * 0.5, 0.04], [s * 0.06, 0.14]]);
    p.facet(wing, [s * 0.74, -0.08], [s * 1.0, 0.1], [s * 0.7, 0.06]);
  }
  p.blob(look.pale, [[0, -0.42], [0.11, -0.16], [0.09, 0.2], [0, 0.42], [-0.09, 0.2], [-0.11, -0.16]]);
  p.facet(near(look, 40, 0.6), [-0.045, -0.4], [0.045, -0.4], [0, -0.56]);
}, turn);
const bucket = (color: string, water: string) => (p: Pen) => {
  p.arc(p.look.ink, 0.014, 0, 0.12, 0.1, Math.PI, TAU);
  p.poly(color, [[-0.11, 0.1], [0.11, 0.1], [0.085, 0.31], [-0.085, 0.31]]);
  p.ball(water, 0, 0.1, 0.11, 0.032);
};
/** The whole breadth of a rolled sail on its yard */
function rolledSail({ pen, paints, colors, serial }: Spot, loose: boolean) {
  const { look, canvas, rope: line } = paints;
  const stripe = ring(colors, serial);
  const roll: Dot[] = Array.from({ length: 13 }, (_, i): Dot => [-1.5 + i * 0.25, 0.08 + (i % 2 ? 0.02 : -0.02)]);
  if (loose) {
    const flap: readonly Dot[] = [[0.72, 0.02], [1.56, 0], [1.66, 0.5], [1.5, 1.02], [1.22, 0.78], [0.98, 0.86], [0.86, 0.42]];
    pen.blob(canvas, flap);
    pen.clip((c) => traceSmooth(c, flap), () => {
      for (let i = 0; i < 4; i++) pen.line(stripe, 0.1, [0.5, 0.2 + i * 0.27], [1.8, 0.1 + i * 0.27]);
    });
  }
  pen.limb(canvas, roll, roll.map((_, i) => 0.12 + (i % 2 ? 0.035 : 0)));
  pen.curve(stripe, 0.05, roll.map(([x, y]): Dot => [x, y + 0.03]));
  pen.curve(deep(look, canvas, 0.25), 0.02, roll.map(([x, y], i): Dot => [x, y - 0.05 + (i % 3) * 0.01]));
  for (let i = -3; i < (loose ? 2 : 4); i++) if (i) {
    const x = i * 0.44;
    rope(pen, line, 0.05, [[x - 0.03, -0.07], [x, 0.08], [x + 0.03, 0.24]]);
    for (const s of [-1, 1]) pen.curve(line, 0.03, [[x, 0.2], [x + s * 0.1, 0.28], [x + s * 0.06, 0.36]]);
  }
}

/** What happens on a yard with a full sail; y = 0 is the top of the yard */
const ABOVE: readonly ((spot: Spot) => void)[] = [
  ({ pen, paints: { look }, person, here }) => { // a letter home, and a gull that waits for it
    const paper = lerpColor(look.pale, '#ffffff', 0.4);
    person(0, -0.86, -0.02, posed({ hands: [[-0.13, -0.16], [0.13, -0.2]], face: 0.2, nod: 0.12 }, SIT), {
      mood: 'calm',
      lap: (p) => p.at(-0.02, 0.2, 1, (q) => {
        q.poly(paper, [[-0.17, -0.02], [0.13, -0.06], [0.17, 0.14], [-0.13, 0.18]]);
        for (const y of [0.02, 0.06, 0.1]) q.curve(look.ink, 0.01, Array.from({ length: 6 }, (_, i): Dot => [-0.11 + i * 0.04, y + (i % 2 ? 0.008 : -0.008)]));
      }),
      held: [null, (p) => p.poly(look.pale, [[-0.01, 0.03], [0.03, -0.12], [0.13, -0.22], [0.09, -0.06], [0.02, 0.03]])],
    });
    pen.at(-0.24, -0.05, 0.42, (p) => {
      drawBird(p, look.pale, lerpColor(look.pale, look.ink, 0.3), near(look, 40, 0.6));
      p.box(near(look, 6, 0.5), 0.52, -0.7, 0.34, 0.22, 0.02);
      p.line(look.pale, 0.03, [0.54, -0.68], [0.69, -0.58], [0.84, -0.68]);
    });
    if (here(1)) person(1, 0.96, -0.02, posed({ hands: [[-0.06, -0.24], [0.22, -0.3]], face: -0.4 }, SIT), { mood: 'smile', held: [null, (p) => {
      p.ball(near(look, 30, 0.5), 0.02, -0.03, 0.06, 0.05);
      p.disc(look.pale, 0.05, -0.05, 0.025);
    }] });
  },
  ({ pen, paints: { look }, colors, person, here }) => { // over the yard on tiptoe, the cat goes first
    person(0, -0.5, -0.02, posed({ hip: [0, -0.46], hands: [[-0.36, -0.7], [0.36, -0.72]], feet: [[-0.13, 0], [0.13, 0]], face: 0.6, arms: [1, -1], legs: [-1, -1] }), { mood: 'open' });
    pen.at(0.36, -0.04, 0.42, (p) => drawCat(p, lerpColor(look.ink, look.pale, 0.62), look.ink, 'walk'));
    if (here(1)) person(1, 1.15, -0.02, posed({ hands: [[-0.1, -0.2], [0.1, -0.44]], face: -0.3 }, SIT), { mood: 'laugh', held: [null, (p) => p.limb(ring(colors, 3), [[-0.03, 0.02], [0.02, -0.03]], [0.03, 0.04])] });
  },
  ({ pen, paints: { look }, colors, person, here, serial }) => { // music and a hornpipe
    person(0, -0.95, -0.02, posed({ hands: [[-0.2, -0.24], [0.2, -0.24]], face: 0.2 }, SIT), {
      mood: 'open',
      lap: (p) => p.at(0, 0.14, 1, (q) => {
        const color = ring(colors, serial + 2);
        for (let i = 0; i < 6; i++) q.box(i % 2 ? look.pale : color, -0.12 + i * 0.04, -0.085, 0.04, 0.17, 0.01, 0.006);
        for (const s of [-1, 1]) q.box(deep(look, color, 0.4), s * 0.16 - 0.04, -0.1, 0.08, 0.2, 0.02);
      }),
    });
    person(1, 0.3, -0.02, posed({ hands: [[-0.1, -0.62], [0.12, -0.62]], feet: [[-0.05, 0], [0.24, -0.2]], face: 0.4, arms: [1, -1], legs: [-1, -1], hip: [0, -0.46] }), { mood: 'laugh' });
    if (here(2)) person(2, 0.98, -0.02, posed({ hands: [[0.02, -0.92], [0.24, -0.86]], face: -0.4, feet: [[-0.1, 0], [0.1, 0]] }), { mood: 'laugh' });
    const color = distinct(look.pale, [ring(colors, serial + 1), look.ink], 80);
    note(pen, color, -0.5, -0.66, 0.2, true);
    note(pen, color, -1.28, -0.7, 0.18);
  },
  ({ pen, paints: { look, rope: line }, person, here }) => { // somebody reads with the head down
    person(0, -0.7, 0.56, posed({ hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -1.02], [0.14, -1.02]], feet: [[-0.09, -0.18], [0.09, -0.18]], arms: [1, -1], legs: [0, 0] }), {
      mood: 'calm',
      hat: (h) => h.at(0, -1.0, 1, (q) => {
        q.poly(near(look, 6, 0.42), [[-0.9, -0.44], [0, -0.3], [0.9, -0.44], [0.9, 0.26], [0, 0.42], [-0.9, 0.26]]);
        q.line(look.pale, 0.08, [0, -0.3], [0, 0.42]);
      }),
    }, { hat: 'none' }, Math.PI);
    rope(pen, line, 0.05, [[-1.0, 0.02], [-0.7, -0.06], [-0.4, 0.02]]);
    if (here(1)) person(1, 0.5, -0.02, posed({ hands: [[-0.04, -0.68], [0.3, -0.64]], face: 0.7, feet: [[-0.1, 0], [0.1, 0]] }), { mood: 'open', held: [null, (p) => {
      p.limb(near(look, 42, 0.6), [[-0.22, 0.01], [0.02, -0.04]], [0.028, 0.034]);
      p.limb(near(look, 30, 0.4), [[0.02, -0.04], [0.2, -0.08]], [0.042, 0.048]);
    }] });
    if (here(2)) person(2, 1.24, -0.02, posed({ hands: [[-0.22, -0.3], [0.16, -0.1]], face: -0.5 }, SIT), { mood: 'smile' });
  },
];

/** What happens on the cloth of a full sail */
const CLOTH: readonly ((spot: Spot) => void)[] = [
  (spot) => { // a painter in a seat on two ropes
    const { pen, paints: { look, rope: line, wood }, colors, serial, person } = spot;
    const color = ring(colors, serial + 3);
    for (const s of [-1, 1]) rope(pen, line, 0.045, [[1.02 + s * 0.05, 0.02], [1.02 + s * 0.26, 1.2]]);
    pen.box(wood, 0.72, 1.2, 0.6, 0.06, 0.02);
    pen.curve(color, 0.14, [[0.12, 0.74], [0.34, 0.62], [0.52, 0.76]]);
    person(5, 1.02, 1.2, posed({ hands: [[-0.42, -0.4], [0.22, -0.1]], face: -0.6 }, SIT), {
      mood: 'calm',
      held: [(p) => {
        p.line(wood, 0.03, [0.05, 0.04], [-0.07, -0.05]);
        p.box(color, -0.14, -0.12, 0.09, 0.09, 0.02);
      }, bucket(lerpColor(look.ink, look.pale, 0.7), color)],
    });
  },
  (spot) => { // a patch goes on with a needle as long as an arm
    const { pen, paints: { look, rope: line }, colors, serial, person } = spot;
    const patch = ring(colors, serial + 4);
    pen.poly(patch, [[-1.28, 0.62], [-0.78, 0.54], [-0.72, 1.02], [-1.2, 1.1]]);
    for (let i = 0; i < 4; i++) {
      pen.line(look.ink, 0.024, [-1.24 + i * 0.14, 0.56 - i * 0.02], [-1.22 + i * 0.14, 0.68 - i * 0.02]);
      pen.line(look.ink, 0.024, [-0.82, 0.62 + i * 0.12], [-0.7, 0.61 + i * 0.12]);
    }
    rope(pen, line, 0.045, [[-0.3, 0.02], [-0.32, 0.8], [-0.34, 1.7]]);
    person(5, -0.38, 1.66, posed({ hip: [0.02, -0.46], neck: [0, -0.78], hands: [[-0.36, -0.82], [0.04, -1.1]], feet: [[-0.03, -0.03], [0.08, -0.03]], face: -0.6, arms: [1, 1], legs: [1, -1] }), { mood: 'calm', held: [(p) => {
      p.line(look.ink, 0.034, [0.1, 0.06], [-0.24, -0.1]);
      p.line(lerpColor(look.ink, look.pale, 0.8), 0.018, [0.1, 0.06], [-0.24, -0.1]);
      p.curve(patch, 0.016, [[0.1, 0.06], [0.2, 0.2], [0.02, 0.26], [0.14, 0.4]]);
    }, null] });
  },
  (spot) => { // on a long rope through the air
    const { pen, paints: { rope: line }, person } = spot;
    rope(pen, line, 0.05, [[0.1, 0.02], [0.52, 0.8], [0.98, 1.62]]);
    hitch(pen, line, 0.98, 1.62, 0.13, -0.5);
    person(5, 0.9, 1.72, posed({ hip: [0, -0.48], neck: [-0.03, -0.8], hands: [[-0.2, -1.0], [-0.08, -0.78]], feet: [[0.06, -0.02], [0.14, -0.08]], face: -0.6, arms: [1, 1], legs: [-1, -1] }), { mood: 'laugh' }, {}, -0.42);
  },
  (spot) => { // a hammock under the yard
    const { pen, paints: { rope: line, look }, colors, serial, person } = spot;
    for (const s of [-1, 1]) for (const k of [0, 1]) rope(pen, line, 0.034, [[s * 0.9 - 0.2, 0.02], [s * (0.72 - k * 0.12) - 0.2, 0.72 + k * 0.06]]);
    const cloth = ring(colors, serial + 1);
    const hammock: readonly Dot[] = [[-0.98, 0.7], [-0.6, 1.02], [-0.2, 1.12], [0.2, 1.02], [0.58, 0.7], [0.4, 1.12], [-0.2, 1.42], [-0.8, 1.12]];
    person(5, 0.42, 1.06, posed({ hip: [0, -0.47], neck: [0, -0.8], hands: [[-0.1, -0.5], [0.14, -0.44]], feet: [[-0.06, 0], [0.06, 0]] }), { mood: 'closed' }, {}, -Math.PI / 2 + 0.16);
    pen.blob(cloth, hammock);
    pen.clip((c) => traceSmooth(c, hammock), () => {
      for (let i = -3; i < 5; i++) pen.line(light(look, cloth, 0.55), 0.06, [i * 0.22 - 0.2, 0.6], [i * 0.24 - 0.2, 1.5]);
    });
  },
];

const garment = (pen: Pen, look: Look, color: string, kind: number, x: number, y: number) => pen.at(x, y, 1, (p) => {
  const mark = light(look, color, 0.6);
  if (kind === 0) {
    const shirt: readonly Dot[] = [[-0.14, 0], [0.14, 0], [0.27, 0.13], [0.2, 0.2], [0.13, 0.15], [0.14, 0.38], [-0.14, 0.38], [-0.13, 0.15], [-0.2, 0.2], [-0.27, 0.13]];
    p.poly(color, shirt);
    p.clip((c) => shirt.forEach((dot) => c.lineTo(...dot)), () => {
      for (let i = 0; i < 5; i++) p.line(mark, 0.03, [-0.3, 0.05 + i * 0.08], [0.3, 0.05 + i * 0.08]);
    });
  } else if (kind === 1) {
    p.poly(color, [[-0.13, 0], [0.13, 0], [0.17, 0.44], [0.04, 0.44], [0, 0.16], [-0.04, 0.44], [-0.17, 0.44]]);
    p.line(mark, 0.03, [-0.12, 0.04], [0.12, 0.04]);
  } else {
    p.limb(color, [[0, 0.04], [0, 0.22], [0.12, 0.3]], [0.055, 0.052, 0.045]);
    p.line(mark, 0.03, [-0.05, 0.06], [0.05, 0.06]);
    p.line(mark, 0.03, [-0.05, 0.13], [0.05, 0.13]);
  }
  p.box(look.pale, -0.02, -0.05, 0.035, 0.09, 0.01, 0.006);
}, (kind - 1) * 0.06);

/** What happens around a net. Its top is the crossing of mast and yard at (0, 0), its foot is as broad as the next yard. */
const NETS: readonly ((spot: Spot) => void)[] = [
  (spot) => { // two tie the sail, a parrot opens the next knot
    const { pen, paints: { look, rope: line }, colors, serial, person, here } = spot;
    const lean = (side: number) => posed({ hip: [0, -0.42], neck: [side * 0.03, -0.72], hands: [[-0.15, -0.3], [0.13, -0.3]], face: side * 0.3, nod: 0.12, arms: [1, -1] });
    person(0, -0.98, 0.42, lean(1), { mood: 'smile' });
    if (here(1)) person(1, -0.36, 0.42, lean(-1), { mood: 'calm' });
    rolledSail(spot, true);
    pen.at(0.76, -0.04, 0.46, (p) => {
      const [body, wing] = [near(look, 4, 0.5), near(look, 150, 0.45)];
      p.limb(near(look, 215, 0.45), [[-0.3, -0.24], [-0.72, 0.16]], [0.09, 0.03]);
      drawBird(p, body, wing, near(look, 45, 0.72));
      p.disc(look.pale, 0.25, -0.67, 0.08, 0.09);
      p.disc(look.ink, 0.26, -0.67, 0.036, 0.045);
    });
    rope(pen, line, 0.045, [[1.02, -0.32], [1.16, -0.16], [1.06, 0.02], [1.2, 0.16], [1.34, 0.06]]);
    person(2, 0.34, 2.24, CLIMB[0], { mood: 'smile' });
    if (here(3)) person(3, -0.5, 2.62, CLIMB[2], { mood: 'open', held: [null, bucket(ring(colors, serial), near(look, 200, 0.5))] });
  },
  (spot) => { // washing day
    const { pen, paints: { look, rope: line }, colors, serial, person, here } = spot;
    rope(pen, line, 0.04, [[-1.62, 0.02], [-1.1, 0.42], [-0.3, 0.5]]);
    rope(pen, line, 0.04, [[1.62, 0.02], [1.1, 0.42], [0.3, 0.5]]);
    for (const [i, [x, y]] of [[-1.36, 0.24], [-0.94, 0.47], [0.76, 0.51], [1.12, 0.42], [1.42, 0.2]].entries()) garment(pen, look, ring(colors, serial + i), [0, 1, 2, 0, 1][i], x, y);
    rolledSail(spot, false);
    person(0, -0.86, -0.04, posed({ hands: [[-0.2, -0.1], [0.14, -0.2]], face: -0.4 }, SIT), { mood: 'smile', held: [(p) => garment(p, look, ring(colors, serial + 5), 2, 0, 0.03), null] });
    if (here(1)) person(1, 0.78, -0.06, posed({ hands: [[-0.16, -0.72], [0.18, -0.62]], face: 0.3, feet: [[-0.1, 0], [0.1, 0]] }), { mood: 'blow', behind: (p) => p.poly(ring(colors, serial + 1), [[-0.16, 0.0], [0.16, 0.0], [0.24, 0.42], [-0.24, 0.42]]) }, { hat: 'scarf' });
    // The first time up here: arms and legs around the mast, and a rope to be sure
    person(2, 0.05, 1.98, posed({ hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.66], [0.12, -0.58]], feet: [[-0.1, -0.12], [0.12, -0.08]], arms: [1, -1], legs: [1, -1] }), { mood: 'open', lap: (p) => {
      for (const y of [0.1, 0.17, 0.24]) rope(p, line, 0.04, [[-0.13, y], [0, y + 0.03], [0.13, y]]);
    } }, { child: true, hat: 'bobble', style: 0, beard: 0, cut: 'trousers' });
    if (here(3)) person(3, -0.62, 2.56, CLIMB[1]);
  },
  (spot) => { // a monkey has the lookout
    const { pen, paints: { look, rope: line, wood }, colors, serial, person, here } = spot;
    rolledSail(spot, false);
    if (here(0)) person(0, -1.1, -0.02, posed({ hands: [[-0.14, -0.16], [0.24, -0.5]], face: 0.5 }, SIT), { mood: 'laugh', held: [null, (p) => {
      p.limb(near(look, 50, 0.72), [[-0.04, 0.05], [0.02, 0], [0.04, -0.08]], [0.02, 0.03, 0.016]);
    }] });
    if (here(1)) person(1, 1.0, -0.02, posed({ hands: [[-0.16, -0.7], [0.3, -0.76]], face: -0.4, feet: [[-0.1, 0], [0.1, 0]] }), { mood: 'open' });
    const fur = lerpColor(near(look, 28, 0.36), look.ink, 0.2);
    const face = look.single ? look.pale : lerpColor(near(look, 28, 0.6), look.pale, 0.5);
    pen.at(0, -0.5, 1, (p) => {
      p.limb(fur, [[-0.12, 0.1], [-0.42, 0], [-0.56, -0.28], [-0.4, -0.38], [-0.36, -0.24]], [0.03, 0.03, 0.03, 0.026, 0.02]);
      p.blob(fur, [[-0.17, 0.2], [-0.15, -0.14], [0.15, -0.14], [0.17, 0.2]]);
      for (const s of [-1, 1]) p.ball(fur, s * 0.19, -0.27, 0.07);
      p.ball(fur, 0, -0.28, 0.18, 0.17);
      p.form(face, (c) => {
        for (const [x, y, r] of [[-0.06, -0.31, 0.085], [0.06, -0.31, 0.085], [0, -0.22, 0.11]]) {
          c.moveTo(x + r, y);
          c.arc(x, y, r, 0, TAU);
        }
      }, 0);
      p.disc(look.ink, -0.06, -0.3, 0.022, 0.028);
      p.arc(look.ink, 0.016, 0, -0.24, 0.06, 0.4, 2.7);
      p.limb(near(look, 44, 0.6), [[0.06, -0.3], [0.24, -0.34]], [0.035, 0.04]);
      p.limb(near(look, 4, 0.44), [[0.24, -0.34], [0.46, -0.39]], [0.05, 0.058]);
      p.limb(fur, [[0.13, -0.02], [0.3, -0.1], [0.27, -0.28]], [0.045, 0.036, 0.034]);
      p.limb(fur, [[-0.13, -0.02], [-0.26, 0.04], [-0.24, 0.16]], [0.045, 0.036, 0.034]);
      p.at(0, -0.4, 0.16, (h) => drawHat(h, 'sailor', look.pale, 0, false));
    });
    // The barrel
    const barrel: readonly Dot[] = [[-0.36, -0.36], [0.36, -0.36], [0.42, -0.1], [0.34, 0.16], [-0.34, 0.16], [-0.42, -0.1]];
    pen.poly(wood, barrel);
    pen.clip((c) => barrel.forEach((dot) => c.lineTo(...dot)), () => {
      for (const x of [-0.24, -0.08, 0.08, 0.24]) pen.line(deep(look, wood, 0.4), 0.016, [x, -0.4], [x * 1.04, 0.2]);
      for (const y of [-0.28, 0.06]) pen.line(ring(colors, serial), 0.07, [-0.5, y], [0.5, y]);
    });
    rope(pen, line, 0.05, [[-0.4, -0.1], [0, -0.05], [0.4, -0.1]]);
    person(2, -0.32, 2.2, CLIMB[1]);
    person(3, 0.52, 2.62, CLIMB[0]);
    if (here(4)) person(4, 0.12, 1.5, CLIMB[1]);
  },
  (spot) => { // a chain of buckets, and tea in between
    const { paints: { look }, colors, serial, person, here } = spot;
    rolledSail(spot, false);
    person(0, 0.7, -0.02, posed({ hands: [[-0.12, -0.26], [0.18, -0.3]], face: -0.3 }, SIT), { mood: 'closed', held: [null, (p) => {
      p.box(ring(colors, serial + 1), -0.02, -0.08, 0.1, 0.1, 0.02);
      p.arc(ring(colors, serial + 1), 0.016, 0.09, -0.03, 0.03, -1.4, 1.4);
      p.curve(look.pale, 0.016, [[0.02, -0.12], [0.05, -0.17], [0.01, -0.22], [0.04, -0.27]]);
    }] });
    if (here(1)) person(1, 1.2, -0.02, posed({ hands: [[-0.2, -0.24], [0.14, -0.14]], face: -0.5 }, SIT), { mood: 'laugh' });
    if (here(2)) person(2, -0.96, -0.02, posed({ hands: [[-0.2, -0.6], [0.28, -0.54]], face: 0.4, feet: [[-0.12, 0], [0.1, 0]] }), { mood: 'smile', held: [null, bucket(ring(colors, serial + 2), near(look, 200, 0.5))] });
    person(3, -0.1, 1.72, posed({ hip: [0, -0.46], neck: [-0.05, -0.78], hands: [[-0.36, -0.9], [0.3, -0.46]], feet: [[-0.1, 0], [0.12, -0.02]], face: -0.3, legs: [1, -1], arms: [-1, 1] }), { mood: 'open', held: [null, bucket(ring(colors, serial), near(look, 200, 0.5))] });
    if (here(4)) person(4, 0.62, 2.6, posed({ hands: [[-0.2, -1.1], [0.2, -0.94]], feet: [[-0.11, 0], [0.12, -0.18]], back: true, arms: [-1, 1], legs: [1, -1] }));
    if (here(5)) person(5, -0.74, 2.66, CLIMB[1]);
  },
];

/** A net of tarred ropes: the cross ropes run over and under, and are knotted where they lie on top */
function drawNet(pen: Pen, line: string, height: number) {
  const across = [-1.5, -1.0, -0.5, 0.5, 1.0, 1.5];
  const at = (k: number, y: number): Dot => [across[k] * mix(0.1, 1, y / height), y];
  const levels = Array.from({ length: 9 }, (_, i) => 0.46 + i * 0.285);
  for (const [k] of across.entries()) rope(pen, line, 0.055, [at(k, 0.02), at(k, height)]);
  for (const [i, y] of levels.entries()) {
    const [a, b] = [at(0, y), at(5, y)];
    rope(pen, line, 0.042, [[a[0] - 0.05, y], [0, y + 0.05], [b[0] + 0.05, y]]);
    for (const [k] of across.entries()) {
      const [x] = at(k, y);
      const sag = 0.05 * (1 - (x / (b[0] || 1)) ** 2);
      if ((i + k) % 2) rope(pen, line, 0.055, [at(k, y + sag - 0.07), at(k, y + sag + 0.07)]);
      else pen.ball(line, x, y + sag, 0.044, undefined, 0, pen.rim);
    }
  }
}

const WIDE = 4.36;
const HIGH = 2.72;

// scheme-mode: semantic — bg decides day or night at sea, foregrounds colour sails and clothes
export const shipRiggingClimbers: PatternGenerator = {
  name: 'ship-rigging-climbers',
  displayName: 'Ship Rigging Climbers',
  description:
    'High in the ropes of old sailing ships: sailors climb nets, roll sails and hang up washing between painted cloth, one writes a letter, a parrot unties what others tie, a monkey has the lookout and a boy holds on to everything.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const riggingSize = getParam(options, paramDefs, 'riggingSize');
    const ropes = getParam(options, paramDefs, 'ropes');
    const crew = getParam(options, paramDefs, 'crew');

    const look = lookOf(bg, fgColors);
    const { night, single, pale, ink } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.168 * riggingSize, 40);
    const [slideX, slideY, first, firstTone, step, turnRoll, firstSail] = rolls(forkRand(rand), 7);
    const crewAt = forkPlaces(rand);
    const ropeAt = forkPlaces(rand);
    const seaAt = forkPlaces(rand);

    const sea = single ? (night ? lerpColor(bg, pale, 0.13) : lerpColor(ink, pale, 0.66)) : toned(look, near(look, 200, 0.5), night ? 0.24 : 0.6);
    const paints: Paints = {
      look,
      colors: look.brights,
      rope: single ? lerpColor(ink, pale, 0.86) : lerpColor(near(look, 42, 0.8), pale, 0.45),
      wood: single ? lerpColor(ink, pale, 0.4) : lerpColor(near(look, 28, 0.4), ink, 0.12),
      canvas: lerpColor(pale, near(look, 42, 0.8), 0.06),
      sea,
    };
    const { rope: line, wood } = paints;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    const angle = (turnRoll < 0.5 ? -1 : 1) * 0.15;
    ctx.rotate(angle);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0105);
    const [cos, sin] = [Math.cos(angle), Math.abs(Math.sin(angle))];
    const [halfX, halfY] = [(width * cos + height * sin) / 2 / unit, (height * cos + width * sin) / 2 / unit];
    const seen = pictureTest({ width, height }, { unit, angle });

    // The sea far below: rows of small scallops, a few boats and a whale
    pen.flat(sea, -halfX, -halfY, halfX * 2, halfY * 2);
    const [dark, crest] = [deep(look, sea, 0.16), lerpColor(sea, pale, night ? 0.22 : 0.4)];
    const [sx, sy] = [0.44, 0.2];
    for (let j = Math.floor(-halfY / sy); j * sy < halfY + sy; j++) {
      const shift = wrapIndex(j, 2) * 0.5;
      pen.stroke(wrapIndex(j, 4) ? dark : crest, 0.022, (c) => {
        for (let i = Math.floor(-halfX / sx) - 1; i * sx < halfX + sx; i++) {
          c.moveTo((i + shift + 0.46) * sx, j * sy);
          c.arc((i + shift) * sx, j * sy, sx * 0.46, 0, Math.PI);
        }
      });
    }
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH * 2];
    const [c0, c1] = [Math.floor((-halfX - offX) / WIDE) - 1, Math.ceil((halfX - offX) / WIDE) + 1];
    const yOf = (row: number, col: number) => offY + (row + wrapIndex(col, 2) * 0.5) * HIGH;
    const [r0, r1] = [Math.floor((-halfY - offY) / HIGH) - 2, Math.ceil((halfY - offY) / HIGH) + 1];
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
      const [px, py, kind, turn] = rolls(seaAt(row, col), 4);
      const [x, y] = [offX + (col + 0.5 + (px - 0.5) * 0.12) * WIDE, yOf(row, col) + py * HIGH * 0.5];
      if (!seen(x, y, 1)) continue;
      if (kind < 0.34) pen.at(x, y, 0.4, (p) => { // a rowing boat from above
        for (const s of [-1, 1]) for (const k of [-0.2, 0.3]) p.line(wood, 0.06, [k, s * 0.2], [k - 0.2, s * 0.66]);
        p.blob(ring(look.brights, row + col), [[-0.8, 0], [-0.5, -0.3], [0.3, -0.3], [0.9, 0], [0.3, 0.3], [-0.5, 0.3]]);
        p.blob(light(look, wood, 0.4), [[-0.6, 0], [-0.4, -0.18], [0.3, -0.18], [0.66, 0], [0.3, 0.18], [-0.4, 0.18]]);
        for (const k of [-0.25, 0.2]) p.ball(pale, k, 0, 0.13);
      }, turn * 1.4 - 0.7);
      else if (kind < 0.62) pen.at(x, y, 0.5, (p) => { // a whale breathes
        const skin = deep(look, sea, 0.55);
        p.blob(skin, [[-0.7, 0.06], [-0.3, -0.26], [0.4, -0.2], [0.8, 0.02], [0.4, 0.16], [-0.3, 0.2]]);
        p.poly(skin, [[0.72, 0.02], [1.04, -0.24], [0.96, 0.02], [1.08, 0.24]]);
        for (const s of [-1, 1]) p.curve(crest, 0.06, [[-0.3, -0.24], [-0.3 + s * 0.06, -0.5], [-0.3 + s * 0.24, -0.52]]);
      }, turn * 0.6 - 0.3);
      else gullUp(pen, look, x, y, 0.34, turn * 3 - 1.5);
    }

    // The stays between the masts lie behind the sails and in front of the sea
    const thick = 0.075;
    const stay = (from: Dot, to: Dot, sag = 0.1) => rope(pen, line, thick, [from, [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2 + sag], to]);
    for (let col = c0; col <= c1; col++) for (let row = r0; row <= r1; row++) {
      const [x, y] = [offX + col * WIDE, yOf(row, col)];
      const right: Dot = [x + WIDE, yOf(row, col + 1)];
      const [a, b] = rolls(ropeAt(row, col), 2);
      if (a < 0.35 + ropes * 0.75) stay([x, y - 0.2], [right[0], right[1] + HIGH - 0.2]);
      if (b < ropes * 1.1) stay([x, y + HIGH - 0.2], [right[0], right[1] - 0.2]);
    }
    for (let col = c0; col <= c1; col++) {
      const x = offX + col * WIDE;
      pen.box(wood, x - 0.115, -halfY - 0.2, 0.23, halfY * 2 + 0.4, 0);
      pen.flat(light(look, wood, 0.3), x - 0.075, -halfY - 0.2, 0.05, halfY * 2 + 0.4);
    }

    const stride = pick([1, 2, 3], step);
    const cells: [number, number][] = [];
    for (let row = r0; row <= r1; row++) for (const odd of [0, 1]) for (let col = c0; col <= c1; col++) if (wrapIndex(col, 2) === odd) cells.push([row, col]);
    const spotOf = (row: number, col: number, x: number, y: number, go: (spot: Spot) => void) => pen.at(x, y, 1, (p) => {
      const serial = col * stride + row + Math.floor(firstTone * 7);
      const colors = look.brights.map((_, i) => ring(look.brights, i + serial));
      const spot: Spot = {
        pen: p,
        paints,
        colors,
        serial,
        here: (k) => crewAt(row, col, 90 + k)() < crew * 1.08,
        wear: (k, change) => {
          const own = crewAt(row, col, k);
          const hat = pick<Hat>(['sailor', 'cap', 'scarf', 'band', 'bobble', 'sailor', 'none', 'none', 'straw'], own());
          const striped = own() < 0.5;
          return wearOf(look, own, sea, { hat, ...(striped ? { cloth: 1 } : {}), ...change }, look.brights);
        },
        person: (k, px, py, pose, extra, change, turn = 0, size = 1) => {
          const wear = spot.wear(k, change);
          p.at(px, py, size * (wear.child ? 0.8 : 1), (q) => drawPerson(q, wear, pose, extra), turn);
        },
      };
      go(spot);
    });
    const kindOf = (row: number, col: number) => wrapIndex(row + Math.floor(col / 2), 2);
    const turnOf = (row: number, col: number) => Math.floor((row + Math.floor(col / 2)) / 2) + col * stride;
    const shown = cells.filter(([row, col]) => seen(offX + col * WIDE, yOf(row, col) + 0.9, 2.6));
    const drawYard = (p: Pen) => {
      p.limb(wood, [[-1.94, 0], [-0.9, 0], [0, 0], [0.9, 0], [1.94, 0]], [0.045, 0.075, 0.09, 0.075, 0.045]);
      p.line(light(look, wood, 0.3), 0.03, [-1.7, -0.03], [1.7, -0.03]);
    };
    // Cloth and nets first, so that the crew of one mast can lean over the next
    for (const [row, col] of shown) pen.at(offX + col * WIDE, yOf(row, col), 1, (p) => {
      if (kindOf(row, col)) return drawNet(p, line, HIGH - 0.02);
      const design = turnOf(row, col) + Math.floor(firstSail * SAILS.length);
      const tone = design * 2 + Math.floor(firstTone * 5);
      const a = ring(look.brights, tone);
      drawYard(p);
      drawSail(p, paints, design, a, distinct(a, [ring(look.brights, tone + 1), ring(look.brights, tone + 2), ink], 90));
    });
    for (const [row, col] of shown) {
      const [x, y] = [offX + col * WIDE, yOf(row, col)];
      const which = turnOf(row, col) + Math.floor(first * 4);
      pen.at(x, y, 1, (p) => {
        if (kindOf(row, col)) drawYard(p);
        for (const s of [-1, 1]) hitch(p, line, s * 1.74, 0, 0.12);
      });
      if (kindOf(row, col)) {
        lashing(pen, line, x, y, 0.2);
        spotOf(row, col, x, y, ring(NETS, which));
      } else {
        // Whoever hangs head down on the left needs the cloth there
        spotOf(row, col, x, y, ring(CLOTH, wrapIndex(which, 4) === 3 ? row * 2 : which + row));
        lashing(pen, line, x, y, 0.2);
        spotOf(row, col, x, y - 0.06, ring(ABOVE, which));
      }
    }
    // Tied ropes from yard to yard, in front of everything
    for (const [row, col] of shown) {
      const [x, y] = [offX + col * WIDE + 1.78, yOf(row, col)];
      const [a, b] = [yOf(row, col + 1), yOf(row - 1, col + 1)];
      const own = rolls(ropeAt(row, col, 1), 2);
      const to = offX + (col + 1) * WIDE - 1.78;
      const color = ring(look.brights, row + col * 2 + Math.floor(firstTone * 5));
      for (const [k, far] of [a, b].entries()) {
        if (own[k] > ropes * 1.05) continue;
        const mid: Dot = [(x + to) / 2, (y + far) / 2];
        rope(pen, line, 0.06, [[x, y], [mix(x, mid[0], 0.6), mix(y, mid[1], 0.6)], mid]);
        rope(pen, color, 0.06, [mid, [mix(to, mid[0], 0.6), mix(far, mid[1], 0.6)], [to, far]]);
        reefKnot(pen, line, color, mid[0], mid[1], 0.25, Math.atan2(far - y, to - x));
      }
    }
    ctx.restore();
  },
};
