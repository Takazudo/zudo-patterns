import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'laneWidth', label: 'Lane Width', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'throws', label: 'Throws', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'players', label: 'Players', min: 0.35, max: 1, step: 0.05, defaultValue: 0.9 },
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

/** About one unit long, feet at y = 0, turned to the right. `run` stretches the legs. */
function drawDog(pen: Pen, fur: string, dark: string, collar: string, pose: 'sit' | 'walk' | 'run' = 'walk', mouth?: (pen: Pen) => void) {
  const { look } = pen;
  const far = deep(look, fur, 0.22);
  const step = pose === 'run' ? 0.26 : 0.08;
  if (pose === 'sit') {
    pen.limb(fur, [[-0.26, -0.1], [-0.46, -0.16], [-0.54, -0.36]], [0.05, 0.05, 0.03]);
    pen.form(fur, (c) => {
      c.moveTo(-0.34, 0);
      c.bezierCurveTo(-0.42, -0.4, -0.06, -0.46, 0, -0.74);
      c.lineTo(0.24, -0.74);
      c.quadraticCurveTo(0.3, -0.36, 0.24, 0);
      c.closePath();
    });
  } else {
    const lift = pose === 'run' ? -0.08 : 0;
    pen.limb(fur, [[-0.42, -0.5], [-0.6, -0.66], [-0.62, -0.84]], [0.05, 0.045, 0.025]);
    pen.limb(far, [[-0.34, -0.36], [-0.34 - step, lift]], [0.08, 0.05]);
    pen.limb(far, [[0.24, -0.36], [0.28 + step, lift]], [0.08, 0.05]);
    const body: readonly Dot[] = [[-0.46, -0.56], [0, -0.56], [0.36, -0.66], [0.4, -0.36], [0.02, -0.28], [-0.42, -0.28]];
    pen.blob(fur, body);
    pen.clip((c) => traceSmooth(c, body), () => pen.disc(dark, -0.12, -0.56, 0.18, 0.14));
    pen.limb(fur, [[-0.32, -0.38], [-0.24 - step * 0.6, 0]], [0.085, 0.05]);
    pen.limb(fur, [[0.28, -0.38], [0.18 + step * 1.6, 0]], [0.085, 0.05]);
  }
  const [hx, hy] = pose === 'sit' ? [0.14, -0.86] : [0.46, -0.82];
  pen.line(collar, 0.07, [hx - 0.16, hy + 0.18], [hx + 0.06, hy + 0.2]);
  pen.blob(fur, [[hx - 0.2, hy - 0.12], [hx, hy - 0.22], [hx + 0.16, hy - 0.1], [hx + 0.42, hy - 0.02], [hx + 0.42, hy + 0.1], [hx + 0.1, hy + 0.18], [hx - 0.18, hy + 0.12]]);
  const nose = inkOn(look, fur);
  pen.disc(nose, hx + 0.42, hy, 0.05, 0.04);
  pen.disc(nose, hx + 0.1, hy - 0.06, 0.028, 0.036);
  pen.limb(dark, [[hx - 0.1, hy - 0.14], [hx - 0.2, hy + 0.04], [hx - 0.16, hy + 0.2]], [0.05, 0.075, 0.05]);
  if (mouth) pen.at(hx + 0.4, hy + 0.12, 1, mouth);
}

const starPath = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) c.lineTo(...polar(i % 2 ? r * inner : r, turn + (i * Math.PI) / points, x, y));
  c.closePath();
};

// ── The floor: `u` runs along the lanes, `v` across them, `z` up ─────────

const U: Dot = [0.86, -0.27];
const V: Dot = [0.5, 0.52];
const floor = (u: number, v: number, z = 0): Dot => [u * U[0] + v * V[0], u * U[1] + v * V[1] - z];
/** Length of a lane with its approach, and where its parts begin */
const LANE = 3.7;
const FOUL = 0.72;
const PINS = 2.72;
const PIT = 3.22;

interface Paints {
  look: Look;
  colors: string[];
  wood: string[];
  gutter: string;
  pinned: string;
  shade: string;
  paper: string;
}

// ── Pins and balls ─────────

type PinMood = 'calm' | 'afraid' | 'glad' | 'dizzy' | 'bored';
interface Pin {
  /** Place in the triangle, in steps */
  row: number;
  side: number;
  z?: number;
  turn?: number;
  mood?: PinMood;
  arms?: 'up' | 'out' | 'eyes' | 'hips';
  legs?: 'stand' | 'run' | 'jump';
  prop?: 'umbrella' | 'pillow' | 'flag';
  shift?: Dot;
}
const TRIANGLE: readonly Pin[] = [0, 1, 2, 3].flatMap((row) => Array.from({ length: row + 1 }, (_, i) => ({ row, side: i - row / 2 })));
const withPins = (change: (pin: Pin, i: number) => Partial<Pin> | null): Pin[] =>
  TRIANGLE.flatMap((pin, i) => {
    const more = change(pin, i);
    return more ? [{ ...pin, ...more }] : [];
  });

/** One unit tall, standing on y = 0 */
function drawPin(pen: Pen, { look, colors, pinned }: Paints, tone: number, { mood = 'calm', arms, legs, prop }: Pin) {
  const ink = inkOn(look, pinned);
  const limb = distinct(pinned, [look.night ? lerpColor(look.ink, look.pale, 0.45) : look.ink, look.pale], 60);
  const bone = (points: readonly Dot[]) => pen.curve(limb, 0.06, points);
  const lift = legs ? 0.2 : 0;
  if (legs) {
    const steps: readonly (readonly Dot[])[] =
      legs === 'run' ? [[[-0.08, -0.2], [-0.26, -0.12], [-0.42, -0.16]], [[0.08, -0.2], [0.24, -0.1], [0.3, 0]]] : legs === 'jump' ? [[[-0.08, -0.2], [-0.24, -0.14], [-0.2, 0]], [[0.08, -0.2], [0.24, -0.14], [0.2, 0]]] : [[[-0.08, -0.2], [-0.09, 0]], [[0.08, -0.2], [0.09, 0]]];
    for (const leg of steps) {
      bone(leg);
      pen.ball(ring(colors, tone + 1), leg[leg.length - 1][0] + 0.03, leg[leg.length - 1][1], 0.08, 0.045);
    }
  }
  if (arms === 'hips') for (const s of [-1, 1]) bone([[s * 0.18, -0.5 - lift], [s * 0.36, -0.4 - lift], [s * 0.2, -0.26 - lift]]);
  if (prop === 'umbrella') {
    pen.line(limb, 0.05, [0.3, -0.5 - lift], [0.24, -1.34 - lift]);
    pen.form(ring(colors, tone), (c) => {
      const y = -1.12 - lift;
      c.moveTo(-0.36, y);
      c.bezierCurveTo(-0.3, y - 0.52, 0.72, y - 0.52, 0.8, y);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.8 - (i + 0.5) * 0.29, y - 0.12, 0.8 - (i + 1) * 0.29, y);
      c.closePath();
    });
    bone([[0.16, -0.5 - lift], [0.3, -0.6 - lift]]);
  }
  const body: readonly Dot[] = [[-0.15, 0], [-0.21, -0.18], [-0.2, -0.38], [-0.12, -0.6], [-0.085, -0.72], [-0.125, -0.86], [-0.08, -0.98], [0, -1.01], [0.08, -0.98], [0.125, -0.86], [0.085, -0.72], [0.12, -0.6], [0.2, -0.38], [0.21, -0.18], [0.15, 0], [0, 0.03]];
  const place = body.map(([x, y]): Dot => [x, y - lift]);
  pen.blob(pinned, place);
  pen.clip((c) => traceSmooth(c, place), () => {
    pen.disc(withAlpha(look.ink, 0.12), 0.24, -0.3 - lift, 0.14, 0.6);
    for (const y of [-0.64, -0.71]) pen.line(ring(colors, tone), 0.04, [-0.2, y - lift], [0.2, y - lift]);
  });
  const [x, y] = [-0.02, -0.33 - lift];
  if (mood === 'dizzy') for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(ink, 0.026, [x + s * 0.075 - 0.028, y - k * 0.028], [x + s * 0.075 + 0.028, y + k * 0.028]);
  else if (mood === 'glad') for (const s of [-1, 1]) pen.arc(ink, 0.028, x + s * 0.075, y + 0.015, 0.032, Math.PI, TAU);
  else if (mood === 'bored') for (const s of [-1, 1]) pen.line(ink, 0.03, [x + s * 0.075 - 0.03, y], [x + s * 0.075 + 0.03, y]);
  else for (const s of [-1, 1]) pen.disc(ink, x + s * 0.075, y, mood === 'afraid' ? 0.03 : 0.024, mood === 'afraid' ? 0.042 : 0.032);
  if (mood === 'afraid') pen.disc(ink, x, y + 0.1, 0.03, 0.036);
  else if (mood === 'glad') pen.form(ink, (c) => {
    c.arc(x, y + 0.065, 0.05, 0, Math.PI);
    c.closePath();
  }, 0);
  else if (mood === 'dizzy' || mood === 'bored') pen.line(ink, 0.024, [x - 0.03, y + 0.1], [x + 0.03, y + 0.1]);
  else pen.arc(ink, 0.026, x, y + 0.05, 0.045, 0.3, Math.PI - 0.3);
  if (arms === 'up') for (const s of [-1, 1]) bone([[s * 0.16, -0.5 - lift], [s * 0.34, -0.62 - lift], [s * 0.36, -0.86 - lift]]);
  if (arms === 'out') for (const s of [-1, 1]) bone([[s * 0.16, -0.48 - lift], [s * 0.34, -0.5 - lift], [s * 0.48, -0.42 - lift]]);
  if (arms === 'eyes') for (const s of [-1, 1]) {
    bone([[s * 0.18, -0.46 - lift], [s * 0.3, -0.36 - lift], [s * 0.1, -0.35 - lift]]);
    pen.ball(pinned, x + s * 0.08, y, 0.065, 0.055);
  }
  if (prop === 'flag') {
    bone([[0.16, -0.5 - lift], [0.34, -0.6 - lift]]);
    pen.line(limb, 0.04, [0.34, -0.5 - lift], [0.34, -1.1 - lift]);
    pen.poly(look.pale, [[0.34, -1.1 - lift], [0.7, -0.98 - lift], [0.34, -0.86 - lift]]);
  }
}

/** Radius one, with a swirl that turns with the ball */
function drawBall(pen: Pen, { look }: Paints, color: string, trim: string, turn: number, mood = 0) {
  pen.ball(color, 0, 0, 1);
  pen.clip((c) => c.arc(0, 0, 1, 0, TAU), () => {
    pen.at(0, 0, 1, (p) => {
      for (let k = 0; k < 3; k++) {
        const points = Array.from({ length: 9 }, (_, i): Dot => polar(0.14 + i * 0.125, k * 2.094 + i * 0.36));
        p.limb(trim, points, points.map((_, i) => 0.03 + Math.sin((i / 8) * Math.PI) * 0.11), 0);
      }
    }, turn);
    pen.form(withAlpha(look.ink, 0.22), (c) => {
      c.arc(0, 0, 1.02, 0, TAU);
      c.arc(-0.26, -0.28, 1.04, 0, TAU, true);
    }, 0);
    pen.disc(withAlpha(look.pale, 0.75), -0.42, -0.5, 0.22, 0.12, -0.7);
  });
  if (mood) {
    pen.disc(color, 0.12, 0.02, 0.5, 0.42);
    const ink = inkOn(look, color);
    for (const x of [-0.08, 0.32]) {
      if (mood > 1) pen.arc(ink, 0.09, x, 0, 0.1, 0.2, Math.PI - 0.2);
      else pen.disc(ink, x, -0.04, 0.08, 0.11);
    }
    pen.arc(ink, 0.09, 0.12, 0.14, 0.14, 0.3, Math.PI - 0.3);
  } else for (const [x, y] of [[0.1, -0.36], [0.4, -0.3], [0.26, -0.02]]) pen.disc(deep(look, color, 0.72), x, y, 0.1, 0.085);
}

// ── What happens on a lane ─────────

interface Wave {
  /** The ball that pushes it, and how high it goes */
  at: number;
  high: number;
}
interface Turn {
  look: Look;
  paints: Paints;
  serial: number;
  /** 0 is a quiet evening, 1 a wild one */
  wild: number;
  wear: (k: number, change?: Partial<Wear>) => Wear;
  /** Something that stands on the lane; the pen's origin is its place on the floor */
  put: (u: number, v: number, draw: (pen: Pen) => void, z?: number, first?: boolean) => void;
  person: (u: number, v: number, k: number, pose: Pose, change?: Partial<Wear>, extra?: Extras, size?: number, guest?: boolean) => void;
  ball: (u: number, v: number, tone: number, more?: { z?: number; mood?: number; fast?: boolean }) => void;
  pins: (pins: readonly Pin[]) => void;
}
interface Moment {
  wave?: Wave;
  play: (turn: Turn) => void;
}

const LUNGE: Pose = { hip: [-0.02, -0.33], neck: [0.12, -0.61], hands: [[-0.22, -0.66], [0.36, -0.3]], feet: [[-0.42, -0.02], [0.16, 0]], face: 0.85, arms: [1, 1], legs: [-1, -1] };
const JOY: Pose = { hip: [0, -0.5], neck: [0.02, -0.82], hands: [[-0.2, -1.06], [0.24, -1.04]], feet: [[-0.2, -0.16], [0.06, 0]], face: 0.5, arms: [1, -1], legs: [1, -1] };
const SULK: Pose = { hip: [-0.03, -0.45], neck: [0.05, -0.74], hands: [[0.02, -0.38], [0.1, -0.37]], feet: [[-0.07, 0], [0.06, 0]], face: 0.7, nod: 0.45, arms: [1, 1], legs: [-1, -1] };
const WALK: Pose = { hip: [0, -0.47], neck: [0.05, -0.78], hands: [[-0.14, -0.52], [0.24, -0.66]], feet: [[-0.17, -0.02], [0.17, 0]], face: 0.85, nod: 0.16, arms: [1, 1], legs: [-1, -1] };
const WAIT: Pose = { hip: [0, -0.47], neck: [0, -0.79], hands: [[-0.15, -0.5], [0.08, -0.62]], feet: [[-0.07, 0], [0.07, 0]], face: 0.6, arms: [1, 1], legs: [-1, -1] };

const holdBall = (turn: Turn, tone: number, r = 0.1): ((pen: Pen) => void) => (pen) => {
  const color = ring(turn.paints.colors, tone);
  pen.at(0.02, -0.05, r, (p) => drawBall(p, turn.paints, color, distinct(color, [turn.look.pale, turn.look.ink], 90), 0.4));
};
const drink = ({ look, paints }: Turn): ((pen: Pen) => void) => (pen) => {
  pen.poly(ring(paints.colors, 2), [[-0.035, -0.08], [0.045, -0.08], [0.03, 0.03], [-0.02, 0.03]]);
  pen.line(inkOn(look, paints.wood[0]), 0.009, [0.0, -0.06], [0.04, -0.15]);
};
/** A bubble with a drawing in it, never a word */
function bubble(pen: Pen, { look, paper, colors }: Paints, kind: number, tone: number) {
  pen.form(paper, (c) => {
    c.ellipse(0, 0, 0.17, 0.125, 0, 0.75 * Math.PI, 2.62 * Math.PI);
    c.lineTo(-0.15, 0.17);
    c.closePath();
  });
  const color = distinct(paper, [ring(colors, tone), look.ink], 100);
  if (kind === 0) pen.form(color, (c) => {
    c.moveTo(0, 0.07);
    c.bezierCurveTo(-0.13, -0.01, -0.07, -0.1, 0, -0.035);
    c.bezierCurveTo(0.07, -0.1, 0.13, -0.01, 0, 0.07);
  }, 0);
  else if (kind === 1) for (const x of [-0.08, 0, 0.08]) pen.disc(color, x, 0, 0.02);
  else pen.curve(color, 0.02, [[-0.1, 0.02], [-0.05, -0.05], [0, 0.02], [0.05, -0.05], [0.1, 0.02]]);
}

const MOMENTS: readonly Moment[] = [
  { // The ball ploughs a wave into the boards
    wave: { at: 1.5, high: 0.15 },
    play: (turn) => {
      turn.person(0.58, 0, 0, LUNGE, { cut: 'trousers' }, { mood: 'open' });
      turn.ball(1.5, 0, 0, { fast: true, z: 0.02 });
      turn.pins(withPins((pin) => ({ mood: pin.row < 2 ? 'afraid' : 'calm', arms: pin.row === 0 ? 'eyes' : undefined })));
    },
  },
  { // Everything flies, and somebody dances
    play: (turn) => {
      turn.person(0.4, 0, 0, JOY, { cloth: 6 }, { mood: 'laugh' });
      turn.ball(2.94, 0.02, 1, { fast: true });
      const w = turn.wild;
      turn.pins(withPins((_, i) => ({ z: (0.12 + ((i * 7) % 5) * 0.1) * (0.25 + w * 0.75), turn: (((i * 5) % 7) - 3) * 0.4 * w, mood: i % 3 ? 'glad' : 'afraid', arms: i % 2 ? 'up' : 'out', legs: 'jump', shift: [((i * 3) % 5) * 0.05 - 0.12, (((i * 2) % 5) - 2) * 0.03] })));
    },
  },
  { // Walks after the ball and talks to it
    play: (turn) => {
      turn.person(1.34, -0.02, 0, WALK, { cut: 'coat', beard: 1, child: false }, { mood: 'open' });
      turn.ball(1.86, 0.02, 2, { mood: 2 });
      turn.put(1.34, -0.02, (pen) => pen.at(0.32, -0.72, 1, (p) => bubble(p, turn.paints, 0, turn.serial)));
      turn.pins(withPins((_, i) => ({ mood: 'bored', arms: i % 4 === 1 ? 'hips' : undefined, prop: i === 5 ? 'pillow' : undefined })));
    },
  },
  { // One pin hides behind the other
    wave: { at: 2.2, high: 0.07 },
    play: (turn) => {
      turn.person(0.5, 0, 0, { ...LUNGE, hands: [[-0.2, -0.7], [0.42, -0.42]] }, { cut: 'skirt', child: false, hat: 'band' }, { mood: 'smile' });
      turn.ball(2.2, -0.02, 3, { fast: true });
      const crowd: Pin[] = [{ row: 0, side: 0, mood: 'afraid', arms: 'out', legs: 'stand' }];
      for (let i = 1; i < 6; i++) crowd.push({ row: 0.62 * i, side: (i % 2 ? 0.16 : -0.12) + i * 0.04, mood: 'afraid', arms: i % 2 ? 'eyes' : undefined });
      crowd.push({ row: 1.4, side: 1.25, mood: 'afraid', legs: 'run', arms: 'up' }, { row: 2.2, side: 1.5, mood: 'afraid', legs: 'run' });
      turn.pins(crowd);
    },
  },
  { // One has fainted before the ball came
    play: (turn) => {
      turn.person(0.3, 0, 0, { ...WAIT, hands: [[-0.1, -0.62], [0.1, -0.66]], arms: [-1, 1] }, { hat: 'cap', cut: 'trousers' }, { mood: 'calm', held: [null, holdBall(turn, 0, 0.11)] });
      turn.pins(withPins((pin, i) => (i === 0 ? { mood: 'dizzy', turn: -1.45, shift: [-0.24, 0.06] } : { mood: pin.row === 1 ? 'afraid' : 'calm', arms: i === 1 ? 'out' : i === 2 ? 'eyes' : undefined })));
      turn.put(PINS - 0.24, 0.1, (pen) => {
        for (const [i, a] of [3.6, 4.4, 5.2].entries()) pen.form(ring(turn.paints.colors, i), (c) => starPath(c, ...polar(0.13, a, -0.26, -0.06), 0.03), 0.005);
      });
    },
  },
  { // The dog fetches it back
    play: (turn) => {
      const { look, paints } = turn;
      const fur = distinct(paints.wood[0], [lerpColor(look.pale, near(look, 30, 0.6), 0.3), look.ink], 70);
      turn.person(0.34, 0.02, 0, { ...WAIT, hip: [-0.02, -0.36], neck: [0.08, -0.65], hands: [[0.28, -0.54], [0.32, -0.42]], feet: [[-0.12, 0], [0.12, 0]] }, { child: true, cut: 'shorts' }, { mood: 'laugh' });
      turn.put(1.3, 0, (pen) => {
        pen.disc(paints.shade, 0, 0.0, 0.26, 0.05);
        pen.at(0, 0, 0.44, (p) => drawDog(p, fur, distinct(fur, [near(look, 24, 0.3), look.ink], 80), paints.colors[0], 'run', (m) => {
          const color = ring(paints.colors, 1);
          m.at(0.16, 0.02, 0.23, (q) => drawBall(q, paints, color, distinct(color, [look.pale, look.ink], 90), 1.2));
        }), 0, true);
        for (const y of [-0.12, -0.2, -0.28]) pen.line(withAlpha(look.ink, 0.5), 0.012, [0.36, y], [0.5 + Math.abs(y), y - 0.03]);
      });
      turn.pins(withPins((_, i) => ({ mood: 'glad', arms: i % 3 === 0 ? 'up' : undefined })));
    },
  },
  { // With both hands between the legs
    wave: { at: 1.06, high: 0.05 },
    play: (turn) => {
      turn.person(0.62, 0, 0, { hip: [-0.1, -0.33], neck: [0.05, -0.58], hands: [[0.2, -0.22], [0.24, -0.2]], feet: [[-0.2, 0], [0.12, 0]], face: 0.8, arms: [1, 1], legs: [-1, 1] }, { child: true, cloth: 1, cut: 'shorts' }, { mood: 'blow' });
      turn.ball(1.06, 0, 4);
      turn.person(0.18, 0.06, 1, { ...WAIT, hands: [[-0.2, -0.98], [0.22, -1.0]], arms: [1, -1] }, { child: false, cut: 'dress' }, { mood: 'laugh' }, 0.62, true);
      turn.pins(withPins((_, i) => ({ mood: 'calm', prop: i === 6 ? 'umbrella' : undefined })));
    },
  },
  { // In the gutter: the pins are happy about it
    play: (turn) => {
      turn.person(0.6, 0, 0, SULK, { cut: 'trousers', cloth: 5 }, { mood: 'sour' });
      turn.ball(2.3, 0.415, 5, { mood: 1 });
      turn.pins(withPins((_, i) => ({ mood: 'glad', arms: i % 2 ? 'up' : 'out', legs: i % 3 ? 'jump' : undefined, z: i % 3 ? 0.05 + ((i * 3) % 4) * 0.03 * turn.wild : 0, prop: i === 9 ? 'flag' : undefined })));
    },
  },
  { // The fingers stay in the ball
    wave: { at: 2.08, high: 0.09 },
    play: (turn) => {
      const { look } = turn;
      turn.person(1.62, 0, 0, { hip: [-0.2, -0.2], neck: [0.1, -0.23], hands: [[0.34, -0.12], [0.36, -0.1]], feet: [[-0.6, -0.24], [-0.62, -0.1]], face: 0.8, nod: -1.05, arms: [1, 1], legs: [1, -1], point: true }, { cut: 'trousers', style: 3, hat: 'none' }, { mood: 'open' });
      turn.ball(2.08, 0, 6, { fast: true });
      turn.put(1.62, 0, (pen) => {
        for (const [x, y] of [[-0.6, -0.36], [-0.66, 0.02], [-0.5, -0.46]]) pen.line(withAlpha(look.ink, 0.5), 0.012, [x, y], [x - 0.2, y + 0.06]);
      });
      turn.pins(withPins((pin, i) => ({ mood: 'afraid', legs: 'run', arms: 'up', shift: [0.05 * pin.row, (i % 2 ? 0.02 : -0.02)] })));
    },
  },
  { // Two are left and wave to each other
    play: (turn) => {
      turn.person(0.36, 0, 0, { ...WAIT, hands: [[-0.18, -0.46], [0.13, -0.92]], arms: [1, -1] }, { child: false, wide: 1.4, beard: 2, cut: 'trousers' }, { mood: 'calm', held: [holdBall(turn, 2, 0.1), null] });
      turn.person(0.0, -0.04, 1, { ...WAIT, face: 0.8 }, { cut: 'skirt', child: false }, { mood: 'smile', held: [null, drink(turn)] }, 0.6, true);
      turn.pins([{ row: 3, side: -1.5, mood: 'glad', arms: 'up' }, { row: 3, side: 1.5, mood: 'glad', arms: 'up' }]);
    },
  },
  { // Somebody rolls, with a ramp
    wave: { at: 1.7, high: 0.05 },
    play: (turn) => {
      const { look, paints } = turn;
      const metal = lerpColor(look.ink, look.pale, 0.6);
      const frame = paints.colors[1 % paints.colors.length];
      turn.person(0.4, 0, 0, { hip: [-0.04, -0.34], neck: [0.02, -0.66], hands: [[0.24, -0.42], [0.28, -0.4]], feet: [[0.26, -0.09], [0.22, -0.08]], face: 0.85, arms: [1, 1], legs: [-1, -1] }, { child: false, cut: 'trousers' }, {
        mood: 'laugh',
        behind: (p) => p.limb(frame, [[-0.13, 0.02], [-0.11, 0.36], [0.14, 0.38]], [0.022, 0.026, 0.024]),
        lap: (p) => {
          p.arc(deep(look, frame, 0.5), 0.05, -0.06, -0.19, 0.185, 0, TAU);
          p.arc(metal, 0.022, -0.06, -0.19, 0.185, 0, TAU);
          for (let i = 0; i < 8; i++) p.line(metal, 0.008, [-0.06, -0.19], polar(0.18, i * 0.785 + 0.2, -0.06, -0.19));
          p.arc(metal, 0.03, 0.26, -0.05, 0.045, 0, TAU);
        },
      });
      turn.put(0.76, 0, (pen) => {
        pen.poly(ring(paints.colors, 3), [[-0.1, -0.27], [-0.04, -0.29], [0.22, -0.09], [0.24, -0.05], [-0.06, 0.02]]);
        pen.line(look.pale, 0.02, [-0.06, -0.25], [0.2, -0.08]);
      });
      turn.ball(1.7, 0, 1, { fast: true });
      turn.pins(withPins((pin, i) => ({ mood: i % 2 ? 'afraid' : 'calm', arms: pin.row === 3 ? 'up' : undefined })));
    },
  },
  { // The ball has been thrown, not rolled
    play: (turn) => {
      const { look } = turn;
      turn.person(0.56, 0, 0, { ...JOY, hip: [0, -0.46], neck: [0.06, -0.77], feet: [[-0.16, 0], [0.12, 0]], hands: [[-0.2, -0.62], [0.33, -0.98]], face: 0.85, arms: [1, 1] }, { cut: 'dress', child: false, style: 1 }, { mood: 'laugh' });
      const [tone, z] = [3, 0.34 + 0.2 * turn.wild];
      turn.put(1.66, 0, (pen) => {
        for (let i = 0; i < 7; i++) {
          const t = i / 7;
          pen.line(withAlpha(look.ink, 0.5), 0.013, [-0.72 + t * 0.66, 0.2 - 0.62 - Math.sin(t * 2.2) * 0.26 * turn.wild], [-0.72 + (t + 0.07) * 0.66, 0.2 - 0.62 - Math.sin((t + 0.07) * 2.2) * 0.26 * turn.wild]);
        }
      });
      turn.ball(1.66, 0, tone, { z, mood: 1 });
      turn.pins(withPins((_, i) => ({ mood: 'afraid', prop: i === 1 || i === 8 ? 'umbrella' : undefined, arms: i % 4 === 0 ? 'eyes' : undefined })));
    },
  },
  { // A cat sleeps on the warm boards, and everybody waits
    play: (turn) => {
      const { look, paints } = turn;
      const fur = distinct(paints.wood[0], [lerpColor(look.ink, look.pale, look.night ? 0.8 : 0.16), look.pale], 90);
      turn.person(0.44, 0, 0, { ...WAIT, hands: [[-0.1, -0.6], [0.12, -0.64]], arms: [-1, 1], nod: 0.1 }, { hat: 'turban', cut: 'trousers', child: false }, { mood: 'calm', held: [null, holdBall(turn, 4, 0.11)] });
      turn.person(0.08, 0.05, 1, { ...WAIT, hands: [[-0.16, -0.5], [0.07, -0.82]], arms: [1, -1] }, { child: true }, { mood: 'open' }, 0.52, true);
      turn.put(1.72, 0, (pen) => {
        pen.disc(paints.shade, 0, 0, 0.26, 0.06);
        pen.at(0, 0.03, 0.44, (p) => drawCat(p, fur, inkOn(look, fur), 'sleep'));
        for (const k of [0, 1, 2]) pen.arc(withAlpha(look.ink, 0.55), 0.012, 0.26 + k * 0.07, -0.26 - k * 0.09, 0.02 + k * 0.012, 0, TAU);
      });
      turn.pins(withPins((_, i) => ({ mood: i % 3 ? 'bored' : 'glad', arms: i % 4 === 0 ? 'hips' : undefined })));
    },
  },
  { // The boards get polished
    play: (turn) => {
      const { look, paints } = turn;
      turn.person(1.28, 0, 0, { ...WALK, hands: [[0.12, -0.56], [0.2, -0.44]], nod: 0.1 }, { cut: 'trousers', hat: 'scarf', child: false }, {
        mood: 'closed',
        lap: (p) => {
          p.limb(lerpColor(look.ink, look.pale, 0.4), [[0.02, -0.76], [0.42, -0.08]], [0.012, 0.012]);
          p.blob(paints.paper, [[0.32, -0.12], [0.5, -0.12], [0.62, 0.02], [0.46, 0.06], [0.28, 0.03]]);
          for (const x of [0.38, 0.45, 0.52]) p.line(lerpColor(paints.paper, look.ink, 0.4), 0.01, [x, -0.08], [x + 0.02, 0.03]);
        },
      });
      turn.put(1.95, 0, (pen) => {
        for (const [x, y, s] of [[-0.1, -0.02, 0.05], [0.16, 0.02, 0.035], [0.04, -0.12, 0.03]]) pen.form(paints.paper, (c) => starPath(c, x, y, s * 1.5, 4, 0.25), 0.004);
      }, 0, true);
      turn.pins(withPins((_, i) => ({ mood: 'glad', arms: i === 0 ? 'hips' : undefined })));
    },
  },
];

// scheme-mode: semantic — bg tints the boards, foregrounds colour the gutters, balls and shirts
export const bowlingAlleyLanes: PatternGenerator = {
  name: 'bowling-alley-lanes',
  displayName: 'Bowling Alley Lanes',
  description:
    'Long polished lanes run side by side: a ball ploughs a wave into the boards, pins jump, hide or faint in advance, one player dances, one walks beside the slow ball and talks to it, and a dog fetches it back.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const laneWidth = getParam(options, paramDefs, 'laneWidth');
    const throws = getParam(options, paramDefs, 'throws');
    const players = getParam(options, paramDefs, 'players');

    const look = lookOf(bg, fgColors);
    const { night, single, pale, ink } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 74);
    const [slideX, slideY, firstMoment, firstTone, step] = rolls(forkRand(rand), 5);
    const laneAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    const board = single ? toned(look, look.brights[0], night ? 0.42 : 0.84) : lerpColor(near(look, 34, night ? 0.58 : 0.8), bg, night ? 0.1 : 0.22);
    const colors = (single ? [lerpColor(ink, pale, night ? 0.7 : 0.16), lerpColor(ink, pale, night ? 0.56 : 0.36), lerpColor(ink, pale, night ? 0.84 : 0.26)] : look.brights).map((color) => distinct(board, [color, toned(look, color, night ? 0.72 : 0.36), ink], 70));
    const paints: Paints = {
      look,
      colors,
      wood: [board, lerpColor(board, night ? pale : ink, 0.1), lerpColor(board, night ? ink : pale, 0.2)],
      gutter: lerpColor(ink, colors[0], 0.12),
      pinned: night ? lerpColor(pale, ink, 0.04) : pale,
      shade: withAlpha(ink, night ? 0.42 : 0.25),
      paper: pale,
    };
    const grain = lerpColor(board, ink, 0.32);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.009);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const wide = 0.78 * laneWidth;
    const [offU, offV] = [(slideX - 0.5) * LANE, (slideY - 0.5) * wide];
    // The floor coordinates of the picture's corners
    const det = U[0] * V[1] - U[1] * V[0];
    const vOf = (x: number, y: number) => (U[0] * y - U[1] * x) / det;
    const vMax = Math.max(vOf(halfX, halfY), vOf(-halfX, halfY)) + 0.2;
    const [first, last] = [Math.floor((-vMax - offV) / wide) - 1, Math.ceil((vMax + 1.4 - offV) / wide) + 1];
    /** Where a lane enters and leaves the picture */
    const span = (v: number): Dot => {
      const near0 = [(-halfX - v * V[0]) / U[0], (halfX - v * V[0]) / U[0]];
      const near1 = [(halfY - v * V[1]) / U[1], (-halfY - v * V[1]) / U[1]];
      return [Math.max(near0[0], near1[0]) - 1.5, Math.min(near0[1], near1[1]) + 1.5];
    };
    const inside = (u: number, v: number, more: number) => {
      const [x, y] = floor(u, v);
      return Math.abs(x) < halfX + more && y > -halfY - 0.1 && y < halfY + more;
    };
    const stride = pick([1, 3, 5, 9], step);
    const sprites: { y: number; draw: () => void }[] = [];

    for (let lane = first; lane <= last; lane++) {
      const v = offV + lane * wide;
      const [slip, tint, accent] = rolls(laneAt(lane), 3);
      const start = offU + slip * LANE;
      const [from, to] = span(v);
      if (to <= from) continue;
      const main = pick(paints.wood, tint);
      const divider = ring(colors, lane + Math.floor(firstTone * 7));
      const quad = (color: string, u0: number, u1: number, v0: number, v1: number, rim = 0) => pen.poly(color, [floor(u0, v0), floor(u1, v0), floor(u1, v1), floor(u0, v1)], rim);
      quad(paints.gutter, from, to, v - wide * 0.5, v + wide * 0.5);
      quad(divider, from, to, v - wide * 0.5, v - wide * 0.435);
      pen.line(light(look, divider, 0.5), 0.012, floor(from, v - wide * 0.478), floor(to, v - wide * 0.478));
      for (const s of [-1, 1]) pen.line(withAlpha(pale, night ? 0.28 : 0.4), 0.014, floor(from, v + s * wide * 0.4), floor(to, v + s * wide * 0.4));

      for (let cell = Math.floor((from - start) / LANE); cell * LANE + start < to; cell++) {
        const u0 = start + cell * LANE;
        const serial = lane * stride + cell * 4 + Math.floor(firstMoment * MOMENTS.length);
        const moment = ring(MOMENTS, serial);
        const wave = moment.wave;
        const half = wide * 0.36;
        const high = wave ? wave.high * (0.2 + 0.95 * throws) : 0;
        /** Height of the boards: a crest in front of the ball, ripples behind it */
        const rise = (u: number) => {
          if (!wave || u < FOUL * 0.9 || u > wave.at + 0.5) return 0;
          const back = wave.at - u;
          return high * (back < 0 ? Math.exp(-((back / 0.17) ** 2)) * 0.3 : Math.cos(back * 9.5 + 1.1) * Math.exp(-back * 1.5) * Math.min(1, (u - FOUL * 0.9) * 3) + Math.exp(-back * 1.5) * 0.35);
        };
        const strip = (color: string, a: number, b: number, v0: number, v1: number) => {
          const steps = wave ? Math.ceil((b - a) / 0.05) : 1;
          const us = Array.from({ length: steps + 1 }, (_, i) => mix(a, b, i / steps));
          pen.form(color, (c) => {
            for (const u of us) c.lineTo(...floor(u0 + u, v0, rise(u)));
            for (const u of [...us].reverse()) c.lineTo(...floor(u0 + u, v1, rise(u)));
            c.closePath();
          }, 0);
        };
        const along = (color: string, thick: number, a: number, b: number, vv: number) => {
          const steps = wave ? Math.ceil((b - a) / 0.05) : 1;
          pen.line(color, thick, ...Array.from({ length: steps + 1 }, (_, i) => mix(a, b, i / steps)).map((u) => floor(u0 + u, vv, rise(u))));
        };
        // Approach, lane, pit
        const mat = lerpColor(ring(colors, serial + Math.floor(accent * 5)), main, night ? 0.35 : 0.3);
        if (wave) strip(deep(look, main, 0.45), FOUL, PIT, v - half, v + half + 0.035);
        strip(main, FOUL, PIT, v - half, v + half);
        for (let k = 0; k < 5; k++) if (k % 2) strip(lerpColor(main, k === 1 ? ink : pale, k === 1 ? 0.09 : 0.2), FOUL, PIT, v - half + (k * half * 2) / 5, v - half + ((k + 1) * half * 2) / 5);
        for (let k = 1; k < 5; k++) along(withAlpha(grain, 0.75), 0.008, FOUL, PIT, v - half + (k * half * 2) / 5);
        for (let k = 0; k < 9; k++) {
          const u = FOUL + 0.16 + ((k * 0.61803) % 1) * (PIT - FOUL - 0.3);
          const vv = v - half + ((k % 5) * half * 2) / 5;
          pen.line(withAlpha(grain, 0.75), 0.008, floor(u0 + u, vv, rise(u)), floor(u0 + u, vv + (half * 2) / 5, rise(u)));
        }
        strip(mat, 0.02, FOUL, v - half, v + half);
        quad(lerpColor(ink, colors[0], 0.1), u0 + PIT, u0 + LANE + 0.02, v - half, v + half);
        for (const k of [0, 1, 2]) pen.line(withAlpha(pale, 0.3), 0.01, floor(u0 + PIT + 0.1 + k * 0.11, v - half), floor(u0 + PIT + 0.1 + k * 0.11, v + half));
        pen.line(night ? pale : ink, 0.026, floor(u0 + FOUL, v - half), floor(u0 + FOUL, v + half));
        for (const vv of [v - half, v + half]) along(deep(look, main, 0.74), 0.012, 0.02, PIT, vv);
        // Darts and dots to aim at
        const dart = distinct(main, [divider, ring(colors, lane + 1), ink], 80);
        for (let k = -2; k <= 2; k++) {
          const [u, vv] = [FOUL + 0.72 - Math.abs(k) * 0.09, v + k * half * 0.38];
          pen.poly(dart, [floor(u0 + u + 0.13, vv, rise(u)), floor(u0 + u, vv + 0.028, rise(u)), floor(u0 + u + 0.025, vv, rise(u)), floor(u0 + u, vv - 0.028, rise(u))], 0);
          pen.disc(dart, ...floor(u0 + FOUL + 0.24, vv, rise(FOUL + 0.24)), 0.014, 0.01);
        }
        // Light on the polish
        for (const [u, w] of [[FOUL + 0.35, 0.16], [FOUL + 1.35, 0.24]]) strip(withAlpha(pale, night ? 0.12 : 0.32), u, u + w, v - half, v + half);

        const put: Turn['put'] = (u, vv, draw, z = 0, flat = false) => {
          if (!inside(u0 + u, v + vv, 1)) return;
          const [x, y] = floor(u0 + u, v + vv, z);
          sprites.push({ y: flat ? -99 : y + z, draw: () => pen.at(x, y, 1, draw) });
        };
        const sizeOf = 0.62;
        const turn: Turn = {
          look,
          paints: { ...paints, colors: colors.map((_, i) => ring(colors, i + serial)) },
          serial,
          wild: throws,
          wear: (k, change) => wearOf(look, crowdAt(lane, cell, k), main, { cloth: ring([6, 1, 2, 5, 4], serial + k), ...change }, colors),
          put,
          person: (u, vv, k, pose, change, extra, size = sizeOf, guest = false) => {
            const [there] = rolls(crowdAt(lane, cell, k + 20), 1);
            if (guest ? there > players * 1.05 - 0.15 : there > players + 0.1) return;
            put(u, vv, (p) => {
              p.disc(paints.shade, 0, 0.0, 0.17 * size * 1.4, 0.055 * size * 1.4);
              p.at(0, 0, size, (q) => drawPerson(q, turn.wear(k, change), pose, extra));
            });
          },
          ball: (u, vv, tone, { z = 0, mood = 0, fast = false } = {}) => {
            const color = ring(turn.paints.colors, tone);
            const r = 0.125;
            put(u, vv, (p) => p.disc(paints.shade, 0.02, 0.01, r * 1.05, r * 0.5));
            put(u, vv, (p) => {
              const [dx, dy] = [-U[0], -U[1]];
              if (fast) for (const k of [-1, 0, 1]) p.line(withAlpha(night ? pale : ink, 0.5), 0.014, [dx * 0.2, dy * 0.2 - r + k * 0.075], [dx * (0.2 + (0.2 + (k ? 0 : 0.12)) * throws), dy * (0.2 + (0.2 + (k ? 0 : 0.12)) * throws) - r + k * 0.075]);
              p.at(0, -r, r, (q) => drawBall(q, paints, color, distinct(color, [pale, ink], 90), serial + u * 3, mood));
            }, z + rise(u));
          },
          pins: (pins) => pins.forEach((pin, i) => {
            const [du, dv] = pin.shift ?? [0, 0];
            const [u, vv] = [PINS + pin.row * 0.125 + du, pin.side * half * 0.62 + dv];
            const size = 0.32;
            put(u, vv, (p) => p.disc(paints.shade, 0, 0, 0.07, 0.035));
            put(u, vv, (p) => p.at(0, 0, size, (q) => q.at(0, -0.4, 1, (r) => r.at(0, 0.4, 1, (s) => drawPin(s, paints, lane, { ...pin, mood: pin.mood ?? (i % 2 ? 'calm' : 'glad') })), pin.turn ?? 0)), pin.z ?? 0);
          }),
        };
        moment.play(turn);
      }
    }
    sprites.sort((a, b) => a.y - b.y);
    for (const sprite of sprites) sprite.draw();
    ctx.restore();
  },
};
