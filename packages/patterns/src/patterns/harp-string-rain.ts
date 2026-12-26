import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stringSpacing', label: 'String Spacing', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'music', label: 'Music', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'weather', label: 'Weather', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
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

// ── One harp: a place 2 wide, the ground at y = 0, a cloud as its frame ─────────

const WIDE = 2;
const HIGH = 1.5;
/** The lower edge of the neck, the same height at both ends so that harps join up */
const neckAt = (x: number) => {
  const t = (x / WIDE) * TAU;
  return -1.03 - 0.1 * Math.cos(t) + 0.055 * Math.sin(t);
};

/** Pulls one string and its neighbours from where they hang to a hand */
interface Pull {
  x: number;
  y: number;
  to: number;
}
/** Strings that swing after they were plucked, from one place to another */
interface Swing {
  from: number;
  to: number;
  y: number;
}
interface Act {
  pulls: readonly Pull[];
  swings: readonly Swing[];
  /** No rain falls here: from, to, and the height of the roof */
  dry?: readonly [number, number, (x: number) => number];
  draw: (stage: Stage) => void;
}
interface Paints {
  look: Look;
  colors: string[];
  cloud: string;
  curl: string;
  gold: string;
  water: string;
  shade: string;
  leaf: string;
  wood: string;
}
interface Stage {
  pen: Pen;
  paints: Paints;
  music: number;
  wear: (k: number, change?: Partial<Wear>) => Wear;
  person: (x: number, y: number, size: number, wear: Wear, pose: Pose, extra?: Extras, mirror?: boolean) => void;
}

function stool({ pen, paints }: Stage, x: number, tall: number, kind: number) {
  const { look, leaf, wood, colors, cloud } = paints;
  if (kind === 0) { // a toadstool
    pen.form(cloud, (c) => {
      c.moveTo(x - 0.05, -tall);
      c.quadraticCurveTo(x - 0.03, -tall * 0.4, x - 0.075, 0.01);
      c.lineTo(x + 0.075, 0.01);
      c.quadraticCurveTo(x + 0.03, -tall * 0.4, x + 0.05, -tall);
      c.closePath();
    });
    const cap = (c: Ctx) => {
      c.moveTo(x - 0.21, -tall + 0.05);
      c.bezierCurveTo(x - 0.19, -tall - 0.11, x + 0.19, -tall - 0.11, x + 0.21, -tall + 0.05);
      c.quadraticCurveTo(x, -tall + 0.1, x - 0.21, -tall + 0.05);
      c.closePath();
    };
    pen.form(ring(colors, 0), cap);
    for (const [dx, dy, r] of [[-0.12, 0.0, 0.024], [0.0, -0.035, 0.03], [0.12, 0.005, 0.022]]) pen.disc(cloud, x + dx, -tall + dy, r, r * 0.8);
  } else if (kind === 1) { // a stone with moss
    const stone = lerpColor(look.ink, look.pale, 0.55);
    pen.blob(stone, [[x - 0.22, 0.02], [x - 0.2, -tall * 0.7], [x - 0.08, -tall - 0.01], [x + 0.12, -tall], [x + 0.22, -tall * 0.55], [x + 0.21, 0.02]]);
    pen.blob(leaf, [[x - 0.19, -tall * 0.75], [x - 0.07, -tall - 0.015], [x + 0.13, -tall - 0.005], [x + 0.18, -tall * 0.72], [x + 0.06, -tall * 0.8], [x - 0.06, -tall * 0.62]]);
  } else { // a round music stool
    for (const s of [-1, 0, 1]) pen.limb(wood, [[x + s * 0.04, -tall], [x + s * 0.13, 0]], [0.017, 0.013]);
    pen.box(ring(colors, 1), x - 0.15, -tall - 0.01, 0.3, 0.065, 0.03);
  }
}

/** One unit tall, sitting on y = 0. Arms go to `hands`. */
function drawFrog(pen: Pen, skin: string, belly: string, mark: string, hands: readonly [Dot, Dot], mood: 'smile' | 'sing' | 'sleep' = 'smile') {
  const { look } = pen;
  const ink = inkOn(look, skin);
  for (const s of [-1, 1]) {
    pen.limb(skin, [[s * 0.2, -0.16], [s * 0.46, -0.3], [s * 0.36, -0.06]], [0.12, 0.13, 0.06]);
    for (const k of [-1, 0, 1]) pen.limb(skin, [[s * 0.36, -0.04], [s * (0.5 + k * 0.09), 0.0]], [0.035, 0.028]);
  }
  const body: readonly Dot[] = [[-0.3, -0.06], [-0.34, -0.34], [-0.22, -0.66], [0, -0.74], [0.22, -0.66], [0.34, -0.34], [0.3, -0.06], [0, 0]];
  pen.blob(skin, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.disc(belly, 0, -0.2, 0.22, 0.34);
    for (const [x, y] of [[-0.27, -0.44], [0.28, -0.4], [-0.3, -0.2], [0.3, -0.18]]) pen.disc(mark, x, y, 0.05, 0.06);
  });
  for (const s of [-1, 1]) pen.ball(skin, s * 0.19, -0.98, 0.14, 0.14);
  pen.blob(skin, [[-0.4, -0.76], [-0.28, -0.96], [0, -0.97], [0.28, -0.96], [0.4, -0.76], [0.24, -0.6], [0, -0.56], [-0.24, -0.6]]);
  for (const s of [-1, 1]) {
    pen.disc(mood === 'sleep' ? skin : look.pale, s * 0.19, -0.99, 0.09);
    if (mood === 'sleep') pen.arc(ink, 0.03, s * 0.19, -1.01, 0.07, 0.2, Math.PI - 0.2);
    else pen.ball(look.ink, s * 0.19 + 0.025, -0.985, 0.04, 0.055, 0, 0);
  }
  if (mood === 'sing') pen.form(ink, (c) => c.ellipse(0, -0.7, 0.14, 0.08, 0, 0, TAU), 0);
  else pen.arc(ink, 0.028, 0, -0.92, 0.24, 0.2 * Math.PI, 0.8 * Math.PI);
  hands.forEach((hand, i) => {
    const s = i ? 1 : -1;
    pen.limb(skin, [[s * 0.2, -0.54], between([s * 0.36, -0.46], hand, 0.35), hand], [0.07, 0.055, 0.045]);
    for (const k of [-1, 0, 1]) pen.disc(skin, hand[0] + k * 0.045, hand[1] - 0.045 + Math.abs(k) * 0.02, 0.03);
  });
}

const splash = (pen: Pen, color: string, x: number, y: number, size: number) => {
  for (const [a, far] of [[-2.6, 1], [-2.1, 1.35], [-1.57, 1.1], [-1.04, 1.4], [-0.54, 1]]) {
    const [dx, dy] = polar(size * far, a, x, y);
    pen.line(color, 0.014, [mix(x, dx, 0.45), mix(y, dy, 0.45)], [dx, dy]);
    pen.disc(color, ...polar(size * far * 1.25, a, x, y), 0.013);
  }
};

const SIT: Pose = { hip: [-0.06, -0.38], neck: [0.0, -0.69], hands: [[0.27, -0.74], [0.3, -0.54]], feet: [[0.2, 0], [0.12, 0]], face: 0.7, arms: [1, 1], legs: [-1, -1] };
const PLAY: Pose = { hip: [0, -0.47], neck: [0.03, -0.79], hands: [[0.3, -0.92], [0.31, -0.66]], feet: [[-0.09, 0], [0.09, 0]], face: 0.75, arms: [1, 1], legs: [-1, -1] };

const ACTS: readonly Act[] = [
  { // Plays with both hands, in her best dress
    pulls: [{ x: 1.02, y: -0.51, to: 0.915 }, { x: 1.13, y: -0.365, to: 0.935 }],
    swings: [{ from: 1.18, to: 1.95, y: -0.5 }],
    draw: (stage) => {
      stool(stage, 0.68, 0.25, 0);
      stage.person(0.72, 0.02, 0.7, stage.wear(0, { cut: 'dress', style: 1, child: false, hat: 'none', beard: 0 }), SIT, { mood: 'closed' });
    },
  },
  { // A frog plucks a single drop
    pulls: [{ x: 1.02, y: -0.4, to: 0.86 }],
    swings: [{ from: 1.2, to: 1.8, y: -0.4 }],
    draw: (stage) => {
      const { pen, paints } = stage;
      const { look, leaf, water, colors } = paints;
      stool(stage, 0.66, 0.16, 1);
      const skin = lerpColor(leaf, look.pale, 0.2);
      pen.at(0.66, -0.15, 0.44, (p) => drawFrog(p, skin, lerpColor(skin, look.pale, 0.6), deep(look, skin, 0.35), [[-0.34, -0.2], [0.44, -0.56]]));
      pen.form(water, (c) => {
        c.moveTo(0.865, -0.55);
        c.quadraticCurveTo(0.935, -0.4, 0.9, -0.36);
        c.quadraticCurveTo(0.865, -0.32, 0.83, -0.36);
        c.quadraticCurveTo(0.795, -0.4, 0.865, -0.55);
      });
      pen.disc(look.pale, 0.85, -0.4, 0.013, 0.022);
      // A bow tie, because this is a concert
      for (const s of [-1, 1]) pen.poly(ring(colors, 0), [[0.66, -0.37], [0.66 + s * 0.06, -0.405], [0.66 + s * 0.06, -0.335]]);
      const guest = stage.wear(1, { child: true, hat: 'none' });
      stage.person(0.28, 0.02, 0.5, guest, { ...PLAY, hands: [[-0.12, -0.6], [0.1, -0.9]], arms: [1, -1] }, { mood: 'closed' });
    },
  },
  { // Birds sit on a low note
    pulls: [{ x: 1.63, y: -0.44, to: 1.53 }],
    swings: [{ from: 1.7, to: 1.95, y: -0.5 }],
    dry: [0.3, 1.12, () => -0.98],
    draw: (stage) => {
      const { pen, paints, music } = stage;
      const { look, colors, gold, cloud } = paints;
      // The low strings hang through and carry them
      const sag = (x: number) => -0.46 - ((x - 0.71) / 0.41) ** 4 * 0.6;
      const rope: Dot[] = Array.from({ length: 15 }, (_, i) => 0.3 + (i / 14) * 0.82).map((x): Dot => [x, sag(x)]);
      for (const [k, w] of [[0, 0.034], [0.1, 0.02], [0.19, 0.012]] as const) {
        const line = rope.map(([x, y]): Dot => [x, y + k * (1 - ((x - 0.71) / 0.41) ** 4)]);
        pen.curve(deep(look, k ? cloud : gold, 0.7), w + 0.014, line);
        pen.curve(k ? cloud : gold, w, line);
      }
      const birds: readonly [number, number, boolean, boolean][] = [[0.42, 0.24, false, false], [0.58, 0.2, false, true], [0.73, 0.3, true, false], [0.9, 0.21, true, true]];
      birds.forEach(([x, size, mirror, sings], i) => {
        const color = ring(colors, i);
        pen.at(x, sag(x) - 0.012, size, (p) => drawBird(p, color, deep(look, color, 0.24), gold, sings), 0, mirror);
      });
      if (music > 0.3) for (const [i, [x, y]] of ([[0.6, -0.86], [0.86, -0.94]] as const).entries()) note(pen, cloud, x, y, 0.1, i === 1);
      stage.person(1.32, 0.02, 0.66, stage.wear(0, { child: false, cut: 'coat', beard: 1, hat: 'brim' }), { ...PLAY, hands: [[0.32, -0.7], [0.08, -0.92]], arms: [1, -1] }, { mood: 'smile' });
    },
  },
  { // The umbrella interrupts the tune
    pulls: [{ x: 1.64, y: -0.47, to: 1.72 }],
    swings: [{ from: 1.36, to: 1.66, y: -0.42 }, { from: 0.14, to: 0.36, y: -0.4 }],
    dry: [0.44, 1.26, (x) => -0.86 + ((x - 0.85) / 0.42) ** 2 * 0.2],
    draw: (stage) => {
      const { pen, paints } = stage;
      const { look, water, wood } = paints;
      const girl = stage.wear(0, { child: true, cut: 'dress', style: 3, beard: 0, hat: 'none' });
      const [color, second] = [ring(paints.colors, 0), light(look, ring(paints.colors, 0), 0.6)];
      pen.line(deep(look, wood, 0.4), 0.022, [0.85, -0.82], [0.88, -0.2]);
      stage.person(0.8, 0.02, 0.6, girl, { hip: [0, -0.45], neck: [0.02, -0.76], hands: [[-0.16, -0.56], [0.13, -0.68]], feet: [[-0.2, -0.04], [0.14, 0]], face: 0.4, arms: [1, 1], legs: [-1, -1] }, { mood: 'laugh' });
      const roof = (c: Ctx) => {
        c.moveTo(0.43, -0.62);
        c.bezierCurveTo(0.5, -0.94, 1.2, -0.94, 1.27, -0.62);
        for (let i = 0; i < 5; i++) c.quadraticCurveTo(1.27 - (i + 0.5) * 0.168, -0.69, 1.27 - (i + 1) * 0.168, -0.62);
        c.closePath();
      };
      pen.form(color, roof);
      pen.clip(roof, () => {
        for (const [a, b] of [[0.6, 0.77], [0.94, 1.1]]) pen.form(second, (c) => {
          c.moveTo(0.85, -0.88);
          c.quadraticCurveTo(a + (a < 0.85 ? -0.03 : 0.04), -0.8, a, -0.6);
          c.lineTo(b, -0.6);
          c.quadraticCurveTo(b + (a < 0.85 ? 0 : 0.03), -0.8, 0.85, -0.88);
        }, 0);
      });
      pen.line(deep(look, wood, 0.4), 0.02, [0.85, -0.86], [0.85, -0.92]);
      for (const x of [0.52, 0.66, 0.78, 0.94, 1.06, 1.18]) splash(pen, water, x, -0.87 + ((x - 0.85) / 0.42) ** 2 * 0.2, 0.05);
      const man = stage.wear(1, { child: false, cut: 'trousers', style: 7 });
      stage.person(1.5, 0.02, 0.66, man, { ...PLAY, face: 0.4, hands: [[-0.2, -0.56], [0.34, -0.74]], arms: [1, 1], nod: -0.06 }, { mood: 'open' });
    },
  },
  { // The puddle keeps the rhythm
    pulls: [{ x: 1.4, y: -0.43, to: 1.27 }],
    swings: [{ from: 1.42, to: 1.95, y: -0.55 }, { from: 0.1, to: 0.5, y: -0.4 }],
    draw: (stage) => {
      const { pen, paints } = stage;
      const { look, water, colors } = paints;
      pen.ball(water, 0.72, 0.03, 0.4, 0.075);
      for (const k of [0.55, 0.8]) pen.stroke(look.pale, 0.012, (c) => c.ellipse(0.72, 0.03, 0.4 * k, 0.075 * k, 0, 0, TAU));
      const coat = near(look, 48, 0.72);
      const dancer = stage.wear(0, { child: false, cut: 'coat', top: coat, trim: deep(look, coat, 0.4), shoe: ring(colors, 1), hat: 'brim', cap: coat, sleeve: 1, cloth: 0 });
      stage.person(0.72, -0.07, 0.68, dancer, { hip: [0, -0.46], neck: [0.03, -0.77], hands: [[-0.28, -0.78], [0.3, -0.84]], feet: [[-0.2, -0.12], [0.1, 0]], face: 0.4, arms: [1, -1], legs: [-1, -1] }, { mood: 'laugh' });
      for (const s of [-1, 1]) for (const [a, b] of [[0.2, 0.1], [0.3, 0.17], [0.38, 0.08]]) {
        pen.form(water, (c) => {
          const [x, y] = [0.76 + s * a, 0.01 - b];
          c.moveTo(x + s * 0.03, y - 0.05);
          c.quadraticCurveTo(x + s * 0.03, y + 0.01, x, y + 0.012);
          c.quadraticCurveTo(x - s * 0.03, y, x + s * 0.03, y - 0.05);
        }, 0.006);
      }
      stool(stage, 1.12, 0.2, 2);
      stage.person(1.13, 0.02, 0.5, stage.wear(1, { child: true, cut: 'trousers' }), { ...SIT, hip: [-0.03, -0.44], neck: [0.01, -0.74], hands: [[0.32, -1.0], [0.34, -0.86]] }, { mood: 'smile' });
    },
  },
  { // A string as an instrument for the whole body
    pulls: [{ x: 1.28, y: -0.43, to: 0.885 }, { x: 1.2, y: -0.4, to: 0.88 }],
    swings: [{ from: 1.36, to: 1.95, y: -0.6 }],
    draw: (stage) => {
      const child = stage.wear(0, { child: true, cut: 'shorts' });
      stage.person(0.72, 0.02, 0.6, child, { hip: [-0.16, -0.4], neck: [-0.09, -0.7], hands: [[0.3, -0.76], [0.31, -0.7]], feet: [[0.16, 0], [0.04, 0]], face: 0.8, arms: [1, 1], legs: [1, 1] }, { mood: 'blow' });
      const { pen, paints } = stage;
      const fur = distinct(paints.shade.startsWith('#') ? paints.shade : paints.curl, [lerpColor(paints.look.pale, near(paints.look, 28, 0.5), 0.5), paints.look.pale], 60);
      pen.at(0.32, 0.02, 0.32, (p) => drawCat(p, fur, inkOn(paints.look, fur), 'sit'));
    },
  },
  { // A duet of old friends
    pulls: [{ x: 0.85, y: -0.57, to: 0.75 }, { x: 1.14, y: -0.36, to: 1.25 }],
    swings: [{ from: 1.62, to: 1.95, y: -0.5 }, { from: 0.1, to: 0.32, y: -0.5 }],
    draw: (stage) => {
      stool(stage, 0.5, 0.25, 2);
      stool(stage, 1.5, 0.25, 0);
      const old = lerpColor(stage.paints.look.ink, stage.paints.look.pale, 0.78);
      const a = stage.wear(0, { child: false, cut: 'trousers', beard: 2, wide: 1.4, hat: 'none', style: 6 });
      a.hair = distinct(a.skin, [old, stage.paints.look.ink], 50);
      stage.person(0.54, 0.02, 0.7, a, { ...SIT, hands: [[0.32, -0.86], [0.24, -0.58]] }, { mood: 'closed' });
      stage.person(1.46, 0.02, 0.7, stage.wear(1, { child: false, cut: 'dress', hat: 'none', specs: true, beard: 0 }), SIT, { mood: 'smile' }, true);
    },
  },
  { // Rolls up and plays the bass
    pulls: [{ x: 1.14, y: -0.54, to: 1.01 }],
    swings: [{ from: 1.24, to: 1.95, y: -0.46 }],
    draw: (stage) => {
      const { look, colors, gold } = stage.paints;
      const metal = lerpColor(look.ink, look.pale, 0.66);
      const frame = ring(colors, 1);
      stage.person(0.8, 0.02, 0.7, stage.wear(0, { child: false, cut: 'trousers', hat: 'beret' }), { hip: [-0.04, -0.34], neck: [0.0, -0.66], hands: [[0.3, -0.8], [0.31, -0.6]], feet: [[0.26, -0.09], [0.22, -0.08]], face: 0.8, arms: [1, 1], legs: [-1, -1] }, {
        mood: 'closed',
        behind: (p) => p.limb(frame, [[-0.13, 0.02], [-0.11, 0.36], [0.14, 0.38]], [0.022, 0.026, 0.024]),
        lap: (p) => {
          p.arc(deep(look, frame, 0.5), 0.05, -0.06, -0.19, 0.185, 0, TAU);
          p.arc(metal, 0.022, -0.06, -0.19, 0.185, 0, TAU);
          for (let i = 0; i < 8; i++) p.line(metal, 0.008, [-0.06, -0.19], polar(0.18, i * 0.785 + 0.2, -0.06, -0.19));
          p.arc(metal, 0.03, 0.26, -0.05, 0.045, 0, TAU);
        },
      });
      stage.pen.at(0.28, 0.02, 0.2, (p) => drawBird(p, look.pale, light(look, gold, 0.3), gold, true));
    },
  },
  { // Snails climb the slow part
    pulls: [{ x: 0.65, y: -0.5, to: 0.755 }],
    swings: [{ from: 0.1, to: 0.56, y: -0.55 }],
    draw: (stage) => {
      const { pen, paints } = stage;
      const { look, colors } = paints;
      stage.person(0.98, 0.02, 0.68, stage.wear(0, { child: false, cut: 'skirt', hat: 'turban', beard: 0 }), { ...PLAY, hands: [[0.33, -0.76], [0.08, -0.56]], arms: [1, 1] }, { mood: 'smile' }, true);
      for (const [i, [x, y, size]] of ([[1.36, -0.36, 1], [1.52, -0.66, 0.8], [1.7, -0.22, 0.7]] as const).entries()) pen.at(x, y, size, (p) => {
        const skin = lerpColor(look.pale, near(look, 30, 0.5), 0.35);
        p.limb(skin, [[-0.02, 0.13], [-0.015, 0], [-0.025, -0.14]], [0.012, 0.03, 0.026]);
        for (const s of [-1, 1]) p.line(deep(look, skin, 0.7), 0.012, [-0.025, -0.15], [-0.025 + s * 0.03 - 0.01, -0.21]);
        const shell = ring(colors, i);
        p.ball(shell, 0.055, 0.02, 0.09);
        p.curve(light(look, shell, 0.6), 0.016, Array.from({ length: 10 }, (_, k): Dot => polar(0.075 - k * 0.007, k * 0.95, 0.055, 0.02)));
      });
    },
  },
  { // The frogs have formed a choir
    pulls: [{ x: 0.45, y: -0.456, to: 0.556 }],
    swings: [{ from: 1.5, to: 1.92, y: -0.5 }],
    draw: (stage) => {
      const { pen, paints } = stage;
      const { look, leaf, colors } = paints;
      stage.person(0.78, 0.02, 0.68, stage.wear(0, { child: false, cut: 'trousers', hat: 'none', style: 4 }), { ...PLAY, hands: [[0.33, -0.7], [-0.02, -1.08]], arms: [1, -1], nod: -0.1 }, { mood: 'open' }, true);
      for (const [i, [x, y, size]] of ([[1.16, 0, 0.28], [1.4, 0.03, 0.36], [1.68, 0, 0.24]] as const).entries()) {
        const skin = i === 1 ? lerpColor(leaf, look.pale, 0.35) : lerpColor(ring(colors, i), look.pale, 0.25);
        pen.disc(paints.shade, x, y + 0.01, size * 0.6, size * 0.12);
        pen.at(x, y, size, (p) => drawFrog(p, skin, lerpColor(skin, look.pale, 0.6), deep(look, skin, 0.35), [[-0.18, -0.34], [0.18, -0.34]], i === 2 ? 'smile' : 'sing'));
      }
    },
  },
];

/** The cloud that is the frame: billows on top, scrolls inside, a rail with pegs below */
function drawFrame(pen: Pen, { look, cloud, curl, gold }: Paints, roll: readonly number[], volume: number, xs: readonly number[]) {
  const puffs = Array.from({ length: 9 }, (_, i) => {
    const x = 0.02 + (i / 8) * (WIDE - 0.04);
    const r = (0.13 + 0.075 * roll[i % roll.length] + (i % 2 ? 0.045 : 0)) * volume;
    return [x, neckAt(x) - 0.1 - r * 0.25, r] as const;
  });
  pen.form(cloud, (c) => {
    for (const [x, y, r] of puffs) {
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, TAU);
    }
    c.moveTo(0, neckAt(0) - 0.12);
    for (let i = 0; i <= 20; i++) c.lineTo((i / 20) * WIDE, neckAt((i / 20) * WIDE) - 0.12);
    for (let i = 20; i >= 0; i--) c.lineTo((i / 20) * WIDE, neckAt((i / 20) * WIDE) - 0.01);
    c.closePath();
  }, pen.rim, curl);
  // Scrolls
  for (const [i, [x, y, r]] of puffs.entries()) if (i > 0 && i < 8) {
    const way = i % 2 ? 1 : -1;
    pen.curve(curl, 0.014, Array.from({ length: 13 }, (_, k): Dot => polar(r * (0.72 - k * 0.052), way * (0.5 + k * 0.62) + (way < 0 ? Math.PI : 0), x, y)));
  }
  const edge = Array.from({ length: 21 }, (_, i): Dot => [(i / 20) * WIDE, neckAt((i / 20) * WIDE)]);
  pen.curve(deep(look, gold, 0.72), 0.066, edge);
  pen.curve(gold, 0.046, edge);
  pen.curve(light(look, gold, 0.55), 0.012, edge.map(([x, y]): Dot => [x, y - 0.012]));
  xs.forEach((x, i) => {
    if (i % 2 === 0) pen.ball(light(look, gold, 0.35), x, neckAt(x), 0.018, 0.018, 0, 0.005);
  });
}

/** The pillar between two harps, with a cloud as its foot */
function drawPillar(pen: Pen, { look, cloud, curl, gold, colors }: Paints, tone: number) {
  const color = ring(colors, tone);
  const shaft = (c: Ctx) => {
    c.moveTo(-0.045, -1.1);
    c.quadraticCurveTo(-0.03, -0.55, -0.055, -0.02);
    c.lineTo(0.055, -0.02);
    c.quadraticCurveTo(0.03, -0.55, 0.045, -1.1);
    c.closePath();
  };
  pen.form(color, shaft);
  pen.clip(shaft, () => {
    for (let i = 0; i < 12; i++) pen.line(light(look, color, 0.6), 0.024, [-0.08, -0.02 - i * 0.1], [0.08, -0.1 - i * 0.1]);
  });
  for (const y of [-0.98, -0.16]) pen.box(gold, -0.075, y, 0.15, 0.05, 0.02);
  pen.form(cloud, (c) => {
    for (const [x, y, r] of [[-0.11, -0.03, 0.075], [0, -0.06, 0.09], [0.11, -0.03, 0.075]]) {
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, TAU);
    }
  }, pen.rim, curl);
  for (const s of [-1, 1]) {
    pen.ball(gold, s * 0.115, -1.12, 0.075);
    pen.curve(deep(look, gold, 0.6), 0.013, Array.from({ length: 10 }, (_, k): Dot => polar(0.056 - k * 0.0052, s * (-1.2 + k * 0.7) + (s < 0 ? Math.PI : 0), s * 0.115, -1.12)));
  }
  pen.ball(cloud, 0, -1.16, 0.09, 0.085, 0, undefined);
}

// scheme-mode: semantic — bg tints the sky, foregrounds colour strings, pillars and clothes
export const harpStringRain: PatternGenerator = {
  name: 'harp-string-rain',
  displayName: 'Harp String Rain',
  description:
    'It rains in straight strings and somebody plays on them: scrolled clouds are the frames of great harps, harpists bend the rain with their hands, a frog plucks one drop, birds sit on a low note and an umbrella interrupts the tune.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stringSpacing = getParam(options, paramDefs, 'stringSpacing');
    const music = getParam(options, paramDefs, 'music');
    const weather = getParam(options, paramDefs, 'weather');

    const look = lookOf(bg, fgColors);
    const { night, single, pale, ink } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.335, 80);
    const [slideX, slideY, firstAct, firstTone, step] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const dropAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.009);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(slideX - 0.5) * WIDE, 0.52 + (slideY - 0.5) * 0.3];
    const stride = pick([1, 3, 7, 9], step);

    for (let row = Math.floor((-halfY - offY) / HIGH); row <= Math.ceil((halfY - offY) / HIGH) + 1; row++) {
      const ground = offY + row * HIGH;
      const shift = offX + wrapIndex(row, 2) * WIDE * 0.5;
      const top = ground - HIGH + 0.1;
      // A deep sky, so that the strings shine
      const hue = single ? look.brights[0] : ring([near(look, 212, 0.4), near(look, 250, 0.36), near(look, 180, 0.4)], row + Math.floor(firstTone * 3));
      const sky = single ? lerpColor(ink, pale, night ? 0.1 : 0.16 + wrapIndex(row, 2) * 0.1) : toned(look, lerpColor(hue, night ? bg : ink, night ? 0.5 : 0.12), night ? 0.12 : 0.27);
      const far = lerpColor(sky, night ? pale : bg, 0.1);
      const land = single ? lerpColor(ink, pale, night ? 0.34 : 0.62) : toned(look, lerpColor(near(look, 125, 0.5), hue, 0.25), night ? 0.32 : 0.56);
      const colors = (single ? [lerpColor(ink, pale, 0.7), lerpColor(ink, pale, 0.5), lerpColor(ink, pale, 0.84)] : look.brights.map((color) => (contrastRatio(color, sky) < 2 ? toned(look, color, 0.62) : color)));
      const paints: Paints = {
        look,
        colors,
        cloud: lerpColor(pale, hue, single ? 0 : 0.06),
        curl: lerpColor(sky, ink, 0.25),
        gold: single ? lerpColor(ink, pale, 0.72) : near(look, 44, 0.68),
        water: single ? lerpColor(ink, pale, 0.8) : near(look, 205, 0.66),
        shade: withAlpha(ink, 0.3),
        leaf: single ? lerpColor(ink, pale, 0.66) : near(look, 120, 0.56),
        wood: single ? lerpColor(ink, pale, 0.4) : near(look, 26, 0.42),
      };
      pen.flat(sky, -halfX - 0.1, top, halfX * 2 + 0.2, HIGH);
      // Rain far away and soft hills
      for (let i = Math.floor((-halfX - shift) / 1.1) - 1; i * 1.1 + shift < halfX + 0.9; i++) {
        const [size, tall] = rolls(cellAt(row, i, 5), 2);
        pen.disc(far, shift + i * 1.1, ground, 0.5 + size * 0.3, 0.2 + tall * 0.18);
      }
      pen.form(land, (c) => c.rect(-halfX - 0.1, ground - 0.05, halfX * 2 + 0.2, 0.36), pen.rim);
      for (let i = Math.floor((-halfX - shift) / 0.4) - 1; i * 0.4 + shift < halfX + 0.4; i++) {
        const [dx, dy, wide] = rolls(cellAt(row, i, 6), 3);
        pen.line(lerpColor(land, dy < 0.5 ? ink : pale, 0.22), 0.014, [shift + i * 0.4 + dx * 0.3, ground + 0.04 + dy * 0.12], [shift + i * 0.4 + dx * 0.3 + 0.05 + wide * 0.08, ground + 0.04 + dy * 0.12]);
      }

      const [from, to] = [Math.floor((-halfX - 0.3 - shift) / WIDE), Math.floor((halfX + 0.3 - shift) / WIDE)];
      const cells = Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
      const gap = 0.066 * stringSpacing;
      const count = Math.round((WIDE - 0.16) / gap);
      const xs = Array.from({ length: count }, (_, i) => 0.08 + ((i + 0.5) / count) * (WIDE - 0.16));
      for (const col of cells) {
        const serial = col * stride + row * 4;
        const [mirrorRoll] = rolls(cellAt(row, col), 1);
        const mirror = mirrorRoll < 0.5;
        const act = ring(ACTS, serial + Math.floor(firstAct * ACTS.length));
        const own = { ...paints, colors: colors.map((_, i) => ring(colors, i + serial)) };
        pen.at(shift + col * WIDE + (mirror ? WIDE : 0), ground, 1, (cell) => {
          // The strings of rain
          const drops = rolls(dropAt(row, col), count * 2);
          xs.forEach((x, i) => {
            const thick = i % 7 === 3 ? 2 : i % 7 === 0 ? 1 : 0;
            const strong = thick === 2 ? ring(own.colors, Math.floor(i / 7)) : thick === 1 ? light(look, ring(own.colors, Math.floor(i / 7) + 1), 0.5) : paints.cloud;
            const width = Math.max([0.0105, 0.02, 0.034][thick], [1.1, 1.8, 2.6][thick] / unit);
            const [y0, end] = [neckAt(x), 0.02 + ((i * 5) % 7) * 0.018];
            const dry = act.dry && x > act.dry[0] && x < act.dry[1];
            const y1 = dry && act.dry ? act.dry[2](x) : end;
            let pull: Pull | undefined;
            let give = 0;
            for (const one of act.pulls) {
              const away = Math.abs(one.x - x) / gap;
              const share = away <= 0.5 ? 1 : away <= 1.5 ? 0.55 : away <= 2.5 ? 0.22 : 0;
              if (share > give) [pull, give] = [one, share];
            }
            const swing = act.swings.find((one) => x >= one.from && x <= one.to);
            const path: Dot[] = [];
            if (y1 <= y0 + 0.01) return;
            if (pull) {
              // The hand always reaches its string, however loud it plays
              const reach = x + (pull.to - pull.x) * give * (give === 1 ? 1 : 0.4 + 0.6 * music) + (give === 1 ? pull.x - x : 0);
              path.push([x, y0], [reach, pull.y], [x, y1]);
              cell.line(strong, width, ...path);
            } else if (swing) {
              const place = (x - swing.from) / (swing.to - swing.from);
              const middle = swing.y + 0.34 * (0.5 - place);
              const amp = 0.052 * music * (1 - place * 0.35) * Math.min(1.2, stringSpacing);
              for (let k = 0; k <= 26; k++) {
                const y = mix(y0, y1, k / 26);
                const d = (y - middle) / 0.2;
                path.push([x + amp * Math.exp(-d * d) * Math.sin((y - middle) * 27) * Math.min(1, (y - y0) * 8, (y1 - y) * 8), y]);
              }
              cell.curve(strong, width, path);
            } else cell.line(strong, width, [x, y0], [x, y1]);
            // Beads of water run down and land in rings
            if (!pull && !swing && drops[i] < 0.2 + weather * 0.5 && unit > 60) {
              const y = mix(y0 + 0.12, y1 - 0.1, drops[count + i]);
              const r = 0.012 + thick * 0.006;
              cell.form(strong, (c) => {
                c.moveTo(x, y - r * 3);
                c.quadraticCurveTo(x + r * 1.5, y, x, y + r * 1.2);
                c.quadraticCurveTo(x - r * 1.5, y, x, y - r * 3);
              }, 0);
            }
            if (!dry && drops[i] < 0.25 + weather * 0.6) {
              const r = 0.028 + thick * 0.016 + drops[count + i] * 0.02 * weather;
              cell.stroke(withAlpha(pale, 0.85), 0.009, (c) => c.ellipse(x, end, r, r * 0.32, 0, 0, TAU));
              if (thick && weather > 0.4) cell.stroke(withAlpha(pale, 0.6), 0.008, (c) => c.ellipse(x, end, r * 1.8, r * 0.58, 0, 0, TAU));
            }
          });
          const stage: Stage = {
            pen: cell,
            paints: own,
            music,
            wear: (k, change) => wearOf(look, crowdAt(row, col, k), sky, change, colors),
            person: (x, y, size, wear, pose, extra, flip = false) => {
              cell.disc(paints.shade, x, y, 0.2 * size, 0.05 * size);
              cell.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), 0, flip);
            },
          };
          act.draw(stage);
          drawFrame(cell, own, rolls(cellAt(row, col, 1), 6), 0.82 + weather * 0.3, xs);
          // Notes that rise from the strings that swing
          for (const [i, swing] of act.swings.entries()) for (let k = 0; k < 2; k++) if (music > 0.3 + k * 0.4) {
            const x = mix(swing.from, swing.to, 0.35 + k * 0.4);
            note(cell, ring(own.colors, i + k), x, -0.72 - k * 0.08 + i * 0.1, 0.11, k === 1, mirror ? -0.1 : 0.1);
          }
        }, 0, mirror);
      }
      for (const col of [...cells, to + 1]) pen.at(shift + col * WIDE, ground, 1, (p) => drawPillar(p, paints, col + row));
    }
    ctx.restore();
  },
};
