import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'plantSize', label: 'Plant Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wards', label: 'Wards (beds, drips, plasters)', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'visitors', label: 'Visitors and Staff', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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
  /** Darker tones that were mixed already: every rim needs one */
  mixed: Map<string, string>;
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
    mixed: new Map(),
  };
}

function deep({ ink, mixed }: Look, color: string, by = 0.3): string {
  const key = `${color}${by}`;
  const known = mixed.get(key);
  if (known) return known;
  const tone = lerpColor(color, ink, by);
  mixed.set(key, tone);
  return tone;
}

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
  /** A form with a darker crescent on the side away from the light */
  solid(color: string, trace: (ctx: Ctx) => void, dx: number, dy: number, dark = deep(this.look, color, 0.2), rim = this.rim) {
    const { ctx } = this;
    this.form(color, trace, rim);
    if (this.pixel * Math.max(Math.abs(dx), Math.abs(dy)) < 1) return;
    this.clip(trace, () => {
      ctx.beginPath();
      ctx.rect(-50, -50, 100, 100);
      ctx.translate(-dx, -dy);
      trace(ctx);
      ctx.fillStyle = dark;
      ctx.fill('evenodd');
    });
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

// ── People, one unit tall, standing on y = 0 ─────────

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top';

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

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
  legs: 'trousers' | 'shorts' | 'skirt' | 'gown' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
  /** An animal in clothes */
  beast?: Beast;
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

interface Pose {
  hip: Dot;
  neck: Dot;
  /** The far one first; from the front, the one on the left first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  /** Looks to the left (-1), to us (0) or to the right (1) */
  face?: -1 | 0 | 1;
  /** Turn of the head */
  nod?: number;
  mood?: Mood;
  /** Stretched toes */
  point?: boolean;
}

interface Extras {
  /** Drawn behind the person; the pen stands at the neck and turns with the back */
  back?: (pen: Pen) => void;
  /** On the chest, before the near arm */
  chest?: (pen: Pen) => void;
  /** On the head, with a radius of one */
  head?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

/** Hair and hats behind, face, hair and hats in front. The head has a radius of one. */
function drawHead(pen: Pen, { skin, hair, style, hat, hatColor }: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor'>, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawHead(other, { skin, hair, style, hat, hatColor }, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const front = face === 0;
  const under = hat === 'baker' || hat === 'helmet' || hat === 'turban';
  // What hangs down behind
  if (hat === 'veil') pen.blob(hatColor, [[0.3, -1.2], [-0.9, -1.05], [-1.35, 0], [-1.45, 1.5], [-0.5, 1.9], [front ? 0.5 : 0, 1.5], [front ? 1.35 : 0.6, 0.6], [front ? 1.3 : 0.8, -0.6]]);
  else if (style === 1) pen.blob(hair, front ? [[0, -1.15], [1.05, -0.7], [1.2, 0.5], [1.05, 1.5], [0, 1.2], [-1.05, 1.5], [-1.2, 0.5], [-1.05, -0.7]] : [[-0.1, -1.12], [-1.05, -0.7], [-1.35, 0.3], [-1.3, 1.4], [-0.55, 1.45], [0, 0.8]]);
  else if (style === 7) pen.blob(hair, front ? [[0, -1.15], [1.1, -0.6], [1.15, 0.6], [0.6, 0.9], [-0.6, 0.9], [-1.15, 0.6], [-1.1, -0.6]] : [[-0.1, -1.12], [-1.1, -0.6], [-1.22, 0.5], [-0.7, 0.95], [0, 0.7]]);
  else if (style === 2 && !under) pen.ball(hair, front ? 0 : -0.62, -1.12, 0.46);
  else if (style === 3) pen.limb(hair, front ? [[0.5, -0.7], [1.25, -0.4], [1.3, 0.6]] : [[-0.7, -0.5], [-1.5, -0.3], [-1.6, 0.7]], [0.3, 0.36, 0.1]);
  else if (style === 5) for (const side of front ? [-1, 1] : [-1]) pen.limb(hair, [[side * 0.75, 0.1], [side * 1.12, 0.7], [side * 1.05, 1.45]], [0.3, 0.27, 0.12]);
  if (style === 4 && !under) for (let i = 0; i < 9; i++) pen.ball(hair, ...polar(0.92, Math.PI * (0.86 + i * 0.16), front ? 0 : -0.14, -0.1), 0.36);
  if (front) for (const side of [-1, 1]) pen.ball(skin, side * 0.98, 0.12, 0.18, 0.24);
  pen.ball(skin, 0, 0, 0.96, 1);
  // Hair over the forehead
  if (style === 6) {
    if (front) pen.form(hair, (c) => {
      c.moveTo(-0.96, 0.05);
      c.bezierCurveTo(-1.05, 1.6, 1.05, 1.6, 0.96, 0.05);
      c.quadraticCurveTo(0.7, 0.5, 0, 0.42);
      c.quadraticCurveTo(-0.7, 0.5, -0.96, 0.05);
    });
    else pen.form(hair, (c) => {
      c.moveTo(-0.5, -0.1);
      c.bezierCurveTo(-0.6, 1.4, 0.7, 1.7, 0.95, 0.5);
      c.quadraticCurveTo(0.5, 0.42, 0.2, 0.44);
      c.quadraticCurveTo(-0.2, 0.4, -0.5, -0.1);
    });
  } else if (front) pen.form(hair, (c) => {
    c.moveTo(-1, 0.16);
    c.bezierCurveTo(-1.32, -1.46, 1.32, -1.46, 1, 0.16);
    c.quadraticCurveTo(0.86, -0.3, 0.5, -0.5);
    c.quadraticCurveTo(-0.1, -0.36, -0.42, -0.56);
    c.quadraticCurveTo(-0.84, -0.3, -1, 0.16);
  });
  else pen.form(hair, (c) => {
    c.moveTo(0.86, -0.5);
    c.quadraticCurveTo(0.2, -0.42, -0.12, -0.3);
    c.quadraticCurveTo(-0.2, 0.05, -0.42, 0.25);
    c.quadraticCurveTo(-0.6, 0.6, -0.78, 0.62);
    c.quadraticCurveTo(-1.2, 0.1, -0.98, -0.5);
    c.quadraticCurveTo(-0.6, -1.2, 0.08, -1.13);
    c.quadraticCurveTo(0.7, -1.05, 0.86, -0.5);
  });
  if (!front) pen.disc(deep(look, skin, 0.12), -0.3, 0.2, 0.17, 0.22);
  // Face
  const feature = distinct(skin, [look.ink, look.pale], 55);
  const [cx, gap] = front ? [0, 0.36] : [0.5, 0.24];
  const cheek = lerpColor(skin, look.single ? look.ink : near(look, 8, 0.5), 0.24);
  for (const side of [-1, 1]) {
    const x = cx + side * gap;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, x, mood === 'sleep' ? -0.06 : 0.08, 0.14, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(feature, x, 0, 0.09, 0.125);
    if (front || side < 0) pen.disc(cheek, front ? side * 0.6 : 0.12, 0.36, mood === 'puff' ? 0.28 : 0.19, mood === 'puff' ? 0.24 : 0.13);
  }
  if (style !== 6 || mood !== 'smile') {
    const [mx, my] = [front ? 0 : 0.54, 0.4];
    if (mood === 'laugh') pen.form(feature, (c) => {
      c.moveTo(mx - 0.26, my);
      c.quadraticCurveTo(mx, my + 0.06, mx + 0.26, my);
      c.quadraticCurveTo(mx, my + 0.56, mx - 0.26, my);
    }, 0);
    else if (mood === 'open') pen.disc(feature, mx, my + 0.12, 0.13, 0.17);
    else if (mood === 'puff' || mood === 'sleep') pen.line(feature, 0.09, [mx - 0.08, my + 0.08], [mx + 0.08, my + 0.08]);
    else pen.arc(feature, 0.095, mx, my - 0.1, 0.25, 0.2 * Math.PI, 0.8 * Math.PI);
  }
  drawHat(pen, hat, hatColor, front);
}

function drawHat(pen: Pen, hat: Hat, color: string, front: boolean) {
  const { look } = pen;
  const dome = (low = -0.42, high = -1.5) => (c: Ctx) => {
    c.moveTo(-1.06, low);
    c.bezierCurveTo(-1.1, high, 1.08, high, 1.04, low - 0.06);
    c.quadraticCurveTo(0, low - 0.22, -1.06, low);
  };
  if (hat === 'cap') {
    pen.form(color, dome());
    pen.form(deep(look, color, 0.2), (c) => {
      if (front) {
        c.moveTo(-0.7, -0.56);
        c.quadraticCurveTo(0, -0.2, 0.7, -0.56);
        c.quadraticCurveTo(0, -0.82, -0.7, -0.56);
      } else {
        c.moveTo(0.3, -0.58);
        c.quadraticCurveTo(1.1, -0.72, 1.62, -0.36);
        c.quadraticCurveTo(1, -0.4, 0.3, -0.4);
      }
      c.closePath();
    });
  } else if (hat === 'bobble') {
    pen.form(color, dome(-0.4, -1.7));
    pen.limb(light(look, color, 0.4), [[-1.02, -0.46], [0, -0.62], [1, -0.5]], [0.17, 0.17, 0.17]);
    pen.ball(light(look, color, 0.5), 0, -1.5, 0.3);
  } else if (hat === 'straw') {
    pen.ball(color, 0, -0.55, 1.75, 0.36, front ? 0 : -0.06);
    pen.form(color, (c) => {
      c.moveTo(-0.86, -0.6);
      c.bezierCurveTo(-0.84, -1.6, 0.8, -1.6, 0.84, -0.64);
      c.quadraticCurveTo(0, -0.42, -0.86, -0.6);
    });
    pen.stroke(distinct(color, [near(look, 4, 0.42), look.ink, look.pale], 80), 0.16, (c) => {
      c.moveTo(-0.84, -0.72);
      c.quadraticCurveTo(0, -0.52, 0.82, -0.74);
    });
  } else if (hat === 'top') {
    pen.box(color, -0.72, -1.75, 1.44, 1.15, [0.12, 0.12, 0, 0]);
    pen.box(color, -1.3, -0.74, 2.6, 0.2, 0.1);
    pen.flat(distinct(color, [near(look, 4, 0.42), look.pale], 80), -0.7, -0.98, 1.4, 0.22);
  } else if (hat === 'baker') {
    for (const [x, y, r] of [[-0.62, -1.42, 0.52], [0.6, -1.42, 0.5], [0, -1.66, 0.6]]) pen.ball(color, x, y, r);
    pen.box(color, -0.82, -1.36, 1.64, 0.88, 0.1);
    pen.flat(color, -0.7, -1.5, 1.4, 0.4);
    for (const x of [-0.36, 0.02, 0.4]) pen.line(deep(look, color, 0.22), 0.05, [x, -1.24], [x + 0.02, -0.82]);
  } else if (hat === 'scarf' || hat === 'veil') {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.02 : 0.8, -0.36);
      c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
      c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
      c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
    });
    if (hat === 'scarf') pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
  } else if (hat === 'turban') {
    pen.blob(color, [[-1.12, -0.36], [-1.2, -1], [-0.5, -1.55], [0.4, -1.56], [1.12, -1.04], [1.06, -0.42], [0.1, -0.62]]);
    for (const k of [0, 1, 2]) pen.curve(deep(look, color, 0.35), 0.06, [[-1.05 + k * 0.26, -0.52 - k * 0.32], [-0.1 + k * 0.16, -0.74 - k * 0.3], [1 - k * 0.06, -0.66 - k * 0.3]]);
  } else if (hat === 'helmet') {
    pen.form(color, dome(-0.3, -1.62));
    pen.line(light(look, color, 0.5), 0.12, [-0.4, -1.1], [0.36, -1.12]);
  } else if (hat === 'band') pen.stroke(color, 0.24, (c) => {
    c.moveTo(-0.98, -0.36);
    c.quadraticCurveTo(0, -0.74, 0.94, -0.42);
  });
  else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
}

/** A mitten from far away, separate fingers close by */
function drawHand(pen: Pen, skin: string, from: Dot, [x, y]: Dot, side: number) {
  if (pen.pixel < 190) {
    pen.ball(skin, x, y, 0.031);
    return;
  }
  pen.at(x, y, 1, (hand) => {
    hand.limb(skin, [[0.004, side * 0.014], [0.022, side * 0.036]], [0.011, 0.009], 0.012);
    for (const k of [-1.5, -0.5, 0.5, 1.5]) hand.limb(skin, [[0.012, k * 0.0125], [0.05 - Math.abs(k) * 0.005, k * 0.0145]], [0.0085, 0.0075], 0.01);
    hand.ball(skin, 0.004, 0, 0.026, 0.027, 0, 0.01);
    hand.disc(skin, 0.012, 0, 0.022, 0.022);
  }, Math.atan2(y - from[1], x - from[0]));
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look, pixel } = pen;
  const { hip, neck, hands, feet, face = 1, nod = 0, mood, point = false } = pose;
  const { skin, top, low, trim, shoe, build, cloth, sleeve } = wear;
  const front = face === 0;
  const way = face < 0 ? -1 : 1;
  const arms = pose.arms ?? (front ? [1, -1] : [way, way]);
  const legs = pose.legs ?? (front ? [1, -1] : [-way, -way]);
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  /** A place on the body: along the back from the neck (0) to the hip (1), and across it */
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const thin = 0.86 + (build - 1) * 0.6;

  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start = at(0.16, front ? side * 0.074 * build : side * way * 0.026);
    const joint = elbow(start, hands[i], 0.168, 0.162, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.16);
    pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
    if (sleeve > 0) pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], sleeve * 0.82)] : [start, between(start, joint, sleeve * 1.7)], [0.046 * thin, 0.038 * thin, 0.034 * thin]);
    drawHand(pen, skin, joint, hands[i], (i ? 1 : -1) * (front ? 1 : way));
    const held = extra.held?.[i];
    if (held) pen.at(hands[i][0], hands[i][1], 1, held);
  };
  const leg = (i: 0 | 1) => {
    const start = at(1, (i ? 1 : -1) * (front ? 0.044 * build : 0.022 * way));
    const ankle = feet[i];
    const knee = elbow(start, ankle, 0.228, 0.222, legs[i]);
    const wide = [0.058 * thin, 0.047 * thin, 0.034 * thin];
    if (wear.legs === 'trousers') pen.limb(i || front ? low : deep(look, low, 0.16), [start, knee, between(knee, ankle, 0.96)], wide);
    else {
      pen.limb(skin, [start, knee, ankle], [0.052 * thin, 0.04 * thin, 0.028 * thin]);
      if (wear.legs === 'shorts') pen.limb(low, [start, between(start, knee, 0.8)], [0.062 * thin, 0.056 * thin]);
    }
    const shin = Math.atan2(ankle[1] - knee[1], ankle[0] - knee[0]);
    const toe = front ? (i ? 1 : -1) : way;
    pen.at(ankle[0], ankle[1], 1, (foot) => {
      if (point) foot.limb(shoe, [[-0.012, 0], [0.085, 0]], [0.03, 0.014]);
      else foot.form(shoe, (c) => {
        c.moveTo(-0.02, -0.036);
        c.lineTo(0.03, -0.036);
        c.lineTo(0.034, 0.08);
        c.quadraticCurveTo(0.012, 0.1, 0, 0.07);
        c.quadraticCurveTo(-0.012, 0.03, -0.024, 0.026);
        c.closePath();
      });
    }, point ? shin : shin + (front ? toe * 0.5 : 0), !point && toe > 0 ? false : !point);
  };

  if (extra.back) pen.at(neck[0], neck[1], 1, extra.back, axis);
  if (wear.beast) beastTail(pen, wear.beast, at(1, -0.03 * way), way);
  arm(0);
  leg(0);
  leg(1);
  if (wear.legs === 'gown') {
    // Down to the ankles
    const [x0, x1] = [Math.min(feet[0][0], feet[1][0]) - 0.09, Math.max(feet[0][0], feet[1][0]) + 0.09];
    const hem = Math.max(feet[0][1], feet[1][1]) - 0.01;
    const gown = (c: Ctx) => {
      c.moveTo(...at(0.72, -0.062 * build));
      c.bezierCurveTo(hip[0] - 0.13 * build, hip[1] + 0.06, x0 + 0.04, hem - 0.2, x0, hem);
      c.quadraticCurveTo((x0 + x1) / 2, hem + 0.05, x1, hem);
      c.bezierCurveTo(x1 - 0.04, hem - 0.2, hip[0] + 0.13 * build, hip[1] + 0.06, ...at(0.72, 0.062 * build));
      c.closePath();
    };
    pen.form(low, gown);
    if (pixel > 60) pen.clip(gown, () => {
      for (const y of [0.05, 0.11]) pen.stroke(trim, 0.022, (c) => {
        c.moveTo(x0 - 0.02, hem - y);
        c.quadraticCurveTo((x0 + x1) / 2, hem + 0.05 - y, x1 + 0.02, hem - y);
      });
    });
  }
  if (wear.legs === 'skirt') {
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const drop = Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const [x0, x1] = [Math.min(a[0] - 0.05, hip[0] - 0.13 * build), Math.max(b[0] + 0.05, hip[0] + 0.13 * build)];
    const skirt = (c: Ctx) => {
      c.moveTo(...at(0.72, -0.062 * build));
      c.quadraticCurveTo(hip[0] - 0.11 * build, hip[1] + 0.02, x0, drop);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.05, x1, drop);
      c.quadraticCurveTo(hip[0] + 0.11 * build, hip[1] + 0.02, ...at(0.72, 0.062 * build));
      c.closePath();
    };
    pen.form(low, skirt);
    if (pixel > 60) pen.clip(skirt, () => pen.stroke(trim, 0.022, (c) => {
      c.moveTo(x0, drop - 0.034);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.016, x1, drop - 0.034);
    }));
  }
  pen.limb(skin, [at(0.08, 0), at(-0.16, 0)], [0.034, 0.032]);
  const w = front ? 1 : 0.88;
  const body = [at(0.02, -0.045 * w), at(0.12, -0.094 * build * w), at(0.45, -0.076 * build * w), at(0.78, -0.074 * build ** 1.5 * w), at(1.06, -0.08 * build * w), at(1.14, 0), at(1.06, 0.08 * build * w), at(0.78, 0.074 * build ** 1.5 * w), at(0.45, 0.076 * build * w), at(0.12, 0.094 * build * w), at(0.02, 0.045 * w), at(0.07, 0)];
  const shape = (c: Ctx) => traceSmooth(c, body);
  if (wear.legs === 'trousers' || wear.legs === 'shorts') {
    pen.form(low, shape);
    pen.clip(shape, () => pen.facet(top, at(-0.2, -0.3), at(-0.2, 0.3), at(0.9, 0.3), at(0.9, -0.3)));
  } else pen.form(top, shape);
  if (pixel > 46 && cloth > 0) pen.clip(shape, () => {
    if (cloth === 1) for (const a of [0.2, 0.42, 0.64, 0.86]) pen.line(trim, 0.03, at(a, -0.2), at(a, 0.2));
    if (cloth === 2) for (let i = 0; i < 15; i++) pen.disc(trim, ...at(0.14 + Math.floor(i / 3) * 0.18, ((i % 3) - 1) * 0.062 + (Math.floor(i / 3) % 2) * 0.03), 0.014);
    if (cloth === 3) pen.facet(trim, at(0.3, -0.2), at(0.3, 0.2), at(0.56, 0.2), at(0.56, -0.2));
    if (cloth === 4) for (let i = 0; i < 9; i++) {
      const [a, b] = [0.2 + Math.floor(i / 3) * 0.28, ((i % 3) - 1) * 0.07 + (Math.floor(i / 3) % 2) * 0.035];
      pen.facet(trim, at(a - 0.11, b), at(a, b + 0.03), at(a + 0.11, b), at(a, b - 0.03));
    }
  });
  if (extra.chest) pen.at(neck[0], neck[1], 1, extra.chest, axis);
  const size = wear.beast ? 0.135 : wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    if (wear.beast) {
      drawBeast(head, wear.beast, mood, face);
      drawHat(head, wear.hat, wear.hatColor, true);
    } else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

type Stance = 'stand' | 'wave' | 'point' | 'walk' | 'run' | 'sit' | 'show' | 'climb' | 'kneel' | 'cheer' | 'bow' | 'think' | 'carry' | 'hold';

const STANCES: Record<Stance, Pose> = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.46], [0.22, -1.02]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'laugh' },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -1.03], [0.2, -1.05]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.3, -0.92]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  walk: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.17, -0.52], [-0.15, -0.5]], feet: [[-0.17, -0.03], [0.15, 0]] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  sit: { hip: [0, -0.24], neck: [-0.01, -0.56], hands: [[0.19, -0.33], [0.21, -0.36]], feet: [[0.22, -0.01], [0.25, 0]] },
  show: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.24, -0.66], [0.27, -0.7]], feet: [[-0.07, 0], [0.09, 0]], arms: [-1, -1] },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.16, -1.02], [0.17, -0.8]], feet: [[0.12, -0.2], [0.1, 0]], arms: [-1, -1] },
  kneel: { hip: [-0.02, -0.24], neck: [0.08, -0.55], hands: [[0.28, -0.32], [0.31, -0.28]], feet: [[-0.2, -0.02], [0.1, 0]] },
  bow: { hip: [-0.06, -0.45], neck: [0.2, -0.64], hands: [[0.32, -0.36], [0.36, -0.4]], feet: [[-0.09, 0], [0.05, 0]] },
  think: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.1, -0.56], [0.1, -0.79]], feet: [[-0.07, 0], [0.07, 0]], arms: [-1, 1], mood: 'puff' },
  carry: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.17, -1.04], [0.17, -1.04]], feet: [[-0.08, 0], [0.08, 0]], face: 0 },
  hold: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.58], [0.1, -0.58]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
};

// ── Animals. A head has a radius of one. ─────────

type Kind = 'cat' | 'dog' | 'bear' | 'mouse' | 'rabbit' | 'fox' | 'frog' | 'duck' | 'beaver' | 'otter' | 'lion' | 'pig' | 'sheep' | 'owl' | 'crocodile' | 'hedgehog' | 'mole' | 'goat' | 'elephant' | 'tiger' | 'monkey' | 'horse' | 'zebra' | 'cow' | 'walrus' | 'penguin';

interface Beast {
  kind: Kind;
  fur: string;
  /** Mane, spikes, stripes, wool */
  mark: string;
  /** Muzzle and belly */
  belly: string;
  /** Bill, inner ears, nose of a mole */
  warm: string;
}

function beastTail(pen: Pen, { kind, fur, mark, belly }: Beast, [x, y]: Dot, way: number) {
  const limb = (color: string, points: readonly Dot[], widths: readonly number[]) => pen.limb(color, points.map(([px, py]) => [x - px * way, y + py]), widths);
  if (kind === 'cat' || kind === 'otter' || kind === 'tiger' || kind === 'monkey') limb(fur, [[0, 0], [0.17, 0.05], [0.25, -0.1], [0.2, -0.25]], [0.03, 0.03, 0.028, 0.022]);
  else if (kind === 'fox') {
    limb(fur, [[0, 0], [0.16, 0.08], [0.28, -0.04], [0.3, -0.2]], [0.03, 0.06, 0.075, 0.02]);
    limb(belly, [[0.29, -0.13], [0.3, -0.2]], [0.045, 0.015]);
  } else if (kind === 'mouse' || kind === 'pig') limb(kind === 'pig' ? fur : belly, [[0, 0], [0.16, 0.1], [0.27, 0.0], [0.36, 0.06]], [0.012, 0.011, 0.009, 0.006]);
  else if (kind === 'lion' || kind === 'dog') {
    limb(fur, [[0, 0], [0.15, 0.02], [0.24, -0.12]], [0.022, 0.018, 0.016]);
    if (kind === 'lion') limb(mark, [[0.24, -0.1], [0.27, -0.2]], [0.04, 0.012]);
  } else if (kind === 'beaver') {
    limb(mark, [[0, 0.02], [0.14, 0.16], [0.24, 0.3]], [0.03, 0.075, 0.05]);
  } else if (kind === 'horse' || kind === 'zebra') limb(mark, [[0, 0], [0.14, 0.04], [0.18, 0.26]], [0.025, 0.05, 0.015]);
  else if (kind === 'elephant' || kind === 'cow') limb(fur, [[0, 0], [0.13, 0.05], [0.16, 0.22]], [0.014, 0.012, 0.02]);
  else if (kind === 'crocodile') limb(fur, [[0, 0], [0.12, 0.2], [0.26, 0.36], [0.42, 0.38]], [0.07, 0.055, 0.035, 0.008]);
}

/** From the front; `gaze` moves the features to the left (-1) or right (1) */
function drawBeast(pen: Pen, { kind, fur, mark, belly, warm }: Beast, mood: Mood = 'smile', gaze = 0) {
  const { look } = pen;
  const g = gaze * 0.2;
  const dark = distinct(fur, [look.ink, look.pale], 125);
  const inner = lerpColor(warm, fur, 0.25);
  const both = (draw: (side: number) => void) => [-1, 1].forEach(draw);
  const nose = distinct(belly, [look.ink, look.pale], 90);
  // Behind the head
  if (kind === 'cat' || kind === 'fox') both((s) => {
    pen.poly(fur, [[s * 0.2, -0.8], [s * 0.86, -1.5], [s * 0.98, -0.3]]);
    pen.poly(kind === 'fox' ? mark : inner, [[s * 0.45, -0.85], [s * 0.78, -1.2], [s * 0.86, -0.55]], 0);
  });
  else if (kind === 'bear' || kind === 'beaver' || kind === 'otter' || kind === 'lion') both((s) => {
    const [r, y] = kind === 'bear' ? [0.38, -0.76] : kind === 'lion' ? [0.32, -0.98] : [0.24, -0.78];
    if (kind !== 'lion') {
      pen.ball(fur, s * 0.74, y, r);
      pen.disc(inner, s * 0.74, y, r * 0.55);
    }
  });
  else if (kind === 'mouse') both((s) => {
    pen.ball(fur, s * 0.92, -0.78, 0.6);
    pen.disc(inner, s * 0.92, -0.76, 0.4);
  });
  else if (kind === 'rabbit') both((s) => {
    pen.limb(fur, [[s * 0.36, -0.7], [s * 0.42, -1.3], [s * (0.5 + (s > 0 ? 0.24 : 0)), -1.95]], [0.2, 0.27, 0.12]);
    pen.limb(inner, [[s * 0.38, -0.9], [s * 0.43, -1.3], [s * (0.48 + (s > 0 ? 0.2 : 0)), -1.8]], [0.07, 0.13, 0.05], 0);
  });
  else if (kind === 'pig') both((s) => pen.poly(fur, [[s * 0.3, -0.85], [s * 0.95, -1.25], [s * 0.96, -0.4]]));
  else if (kind === 'goat') both((s) => {
    pen.limb(mark, [[s * 0.3, -0.8], [s * 0.46, -1.35], [s * 0.86, -1.6]], [0.17, 0.12, 0.04]);
    pen.limb(fur, [[s * 0.75, -0.35], [s * 1.35, -0.2]], [0.2, 0.1]);
  });
  if (kind === 'elephant') both((s) => {
    pen.blob(fur, [[s * 0.6, -0.8], [s * 1.5, -1.05], [s * 2.05, -0.35], [s * 1.7, 0.6], [s * 1.1, 0.85], [s * 0.7, 0.3]]);
    pen.blob(inner, [[s * 0.8, -0.55], [s * 1.42, -0.75], [s * 1.75, -0.25], [s * 1.5, 0.35], [s * 1.1, 0.5]], 0);
  });
  else if (kind === 'tiger' || kind === 'monkey') both((s) => {
    const [x, y, r] = kind === 'tiger' ? [0.72, -0.78, 0.36] : [1.02, -0.05, 0.36];
    pen.ball(fur, s * x, y, r);
    pen.disc(kind === 'tiger' ? inner : belly, s * x, y, r * 0.58);
  });
  else if (kind === 'horse' || kind === 'zebra') both((s) => pen.at(s * 0.42, -0.7, 1, (p) => {
    p.form(fur, leafPath(0.95, 0.42));
    p.form(inner, leafPath(0.7, 0.22), 0);
  }, -Math.PI / 2 + s * 0.28));
  else if (kind === 'cow') both((s) => {
    pen.limb(lerpColor(look.pale, fur, 0.15), [[s * 0.45, -0.75], [s * 0.95, -1.0], [s * 0.95, -1.5]], [0.17, 0.14, 0.04]);
    pen.blob(fur, [[s * 0.7, -0.45], [s * 1.2, -0.62], [s * 1.55, -0.3], [s * 1.15, -0.08]]);
  });
  if (kind === 'lion') {
    pen.form(mark, (c) => {
      for (let i = 0; i <= 13; i++) {
        const a = (i / 13) * TAU;
        if (i) c.quadraticCurveTo(...polar(1.75, a - Math.PI / 13), ...polar(1.36, a));
        else c.moveTo(...polar(1.36, a));
      }
    });
    both((s) => pen.ball(fur, s * 0.8, -0.78, 0.28));
  }
  if (kind === 'hedgehog') pen.form(mark, (c) => {
    for (let i = 0; i <= 38; i++) c.lineTo(...polar(i % 2 ? 1.2 : 1.5, Math.PI * 0.8 + (i / 38) * Math.PI * 1.4, 0, 0));
    c.closePath();
  });
  if (kind === 'sheep') both((s) => pen.limb(fur, [[s * 0.75, -0.25], [s * 1.35, -0.05]], [0.18, 0.12]));
  if (kind === 'owl') both((s) => pen.poly(fur, [[s * 0.1, -0.85], [s * 0.85, -1.4], [s * 0.95, -0.4]]));

  // The head itself
  if (kind === 'crocodile') pen.ball(fur, 0, -0.1, 0.92, 0.85);
  else if (kind === 'frog') {
    pen.ball(fur, 0, 0.12, 1.12, 0.8);
    both((s) => pen.ball(fur, s * 0.56, -0.58, 0.38));
  } else if (kind === 'otter' || kind === 'beaver') pen.ball(fur, 0, 0, 1.02, 0.92);
  else if (kind === 'hedgehog') pen.ball(fur, g * 0.6, 0.12, 0.86, 0.84);
  else if (kind === 'goat' || kind === 'sheep') pen.ball(fur, 0, 0.05, 0.74, 0.98);
  else if (kind === 'horse' || kind === 'zebra' || kind === 'cow') {
    const wide = kind === 'cow' ? 0.86 : 0.74;
    const skull = (c: Ctx) => traceSmooth(c, [[0, -0.98], [wide * 0.86, -0.7], [wide, -0.1], [0.58, 0.62], [0.5, 1.0], [0, 1.16], [-0.5, 1.0], [-0.58, 0.62], [-wide, -0.1], [-wide * 0.86, -0.7]]);
    pen.form(fur, skull);
    pen.clip(skull, () => {
      if (kind === 'zebra') both((s) => {
        for (const [k, y] of [-0.75, -0.42, 0.2, 0.46].entries()) pen.limb(mark, [[s * 1, y - 0.1], [s * (k > 1 ? 0.3 : 0.22), y + 0.12]], [0.1, 0.02], 0);
      });
      if (kind === 'cow') pen.blob(mark, [[0.1, -1], [0.9, -0.9], [0.95, 0.1], [0.4, 0.3], [0.1, -0.2]], 0);
      if (kind === 'horse') pen.limb(belly, [[g * 0.5, -0.5], [g, 0.6]], [0.1, 0.14], 0);
    });
    if (kind !== 'cow') pen.blob(mark, [[-0.3, -0.95], [0, -1.3], [0.3, -0.98], [0.16, -0.5], [0, -0.3], [-0.18, -0.52]]);
  }
  else pen.ball(fur, 0, 0, 0.98, 0.95);

  if (kind === 'dog') {
    pen.disc(mark, g + 0.36, -0.14, 0.32, 0.38);
    both((s) => pen.limb(mark, [[s * 0.66, -0.72], [s * 1.08, -0.35], [s * 1.02, 0.4]], [0.2, 0.3, 0.2]));
  }
  if (kind === 'tiger') {
    for (const x of [-0.26, 0, 0.26]) pen.limb(mark, [[x + g * 0.5, -0.92], [x * 0.7 + g * 0.5, -0.5]], [0.08, 0.02], 0);
    both((s) => {
      for (const y of [-0.02, 0.3]) pen.limb(mark, [[s * 0.94, y], [s * 0.62, y + 0.06]], [0.08, 0.02], 0);
    });
  }
  if (kind === 'monkey') {
    both((s) => pen.disc(belly, s * 0.32 + g, -0.14, 0.4, 0.42));
    pen.disc(belly, g, 0.36, 0.66, 0.46);
  }
  if (kind === 'penguin') {
    both((s) => pen.disc(belly, s * 0.34 + g, -0.06, 0.42, 0.46));
    pen.disc(belly, g, 0.42, 0.5, 0.42);
  }
  if (kind === 'cat') for (const x of [-0.24, 0, 0.24]) pen.line(mark, 0.12, [x + g * 0.5, -0.86], [x * 0.8 + g * 0.5, -0.58]);
  if (kind === 'fox') both((s) => pen.blob(belly, [[s * 0.92, 0.12], [s * 0.4 + g, 0.3], [g * 0.5, 0.86], [s * 0.62, 0.72]], 0));
  if (kind === 'sheep') for (const [x, y, r] of [[-0.5, -0.78, 0.36], [0.5, -0.78, 0.36], [0, -1, 0.42], [0, -0.7, 0.4]]) pen.ball(mark, x, y, r, r, 0, r > 0.41 ? undefined : 0);
  if (kind === 'owl') both((s) => pen.ball(belly, s * 0.42 + g, -0.05, 0.44, 0.46, 0, 0.05));

  // Muzzle, nose, mouth
  const my = 0.42;
  if (kind === 'dog' || kind === 'bear' || kind === 'lion' || kind === 'otter' || kind === 'beaver' || kind === 'tiger') {
    pen.disc(belly, g, my, kind === 'otter' ? 0.62 : 0.5, kind === 'otter' ? 0.36 : 0.4);
    pen.disc(nose, g, my - 0.17, kind === 'dog' ? 0.21 : 0.17, 0.12);
  } else if (kind === 'cat' || kind === 'fox' || kind === 'rabbit' || kind === 'mouse') pen.disc(kind === 'cat' || kind === 'rabbit' ? warm : nose, g, my - 0.2, kind === 'mouse' ? 0.15 : 0.12, 0.09);
  else if (kind === 'pig') {
    pen.ball(deep(look, fur, 0.12), g, 0.26, 0.38, 0.28, 0, 0.06);
    both((s) => pen.disc(dark, g + s * 0.14, 0.26, 0.055, 0.09));
  } else if (kind === 'duck') {
    pen.ball(warm, g * 1.6, 0.36, 0.62, 0.26, 0, 0.07);
    pen.line(deep(look, warm, 0.6), 0.05, [g * 1.6 - 0.5, 0.38], [g * 1.6, 0.46], [g * 1.6 + 0.5, 0.38]);
    pen.limb(fur, [[0, -0.85], [0.12, -1.16], [0.34, -1.2]], [0.13, 0.1, 0.04]);
  } else if (kind === 'elephant') {
    both((s) => pen.limb(look.pale, [[g + s * 0.36, 0.5], [g + s * 0.56, 0.98]], [0.11, 0.05]));
    pen.limb(fur, [[g, 0.12], [g * 1.4, 0.8], [g * 1.6 + 0.08, 1.4], [g * 1.6 + 0.46, 1.62]], [0.34, 0.27, 0.2, 0.15]);
    for (const y of [0.55, 0.82, 1.09]) pen.line(deep(look, fur, 0.3), 0.055, [g * 1.35 - 0.15, y], [g * 1.35 + 0.17, y + 0.02]);
  } else if (kind === 'horse' || kind === 'zebra' || kind === 'cow') {
    pen.disc(kind === 'cow' ? lerpColor(warm, look.pale, 0.35) : kind === 'zebra' ? mark : deep(look, fur, 0.3), g * 0.5, 0.78, 0.54, 0.36);
    both((s) => pen.disc(kind === 'zebra' ? look.pale : dark, g * 0.5 + s * 0.22, 0.7, 0.07, 0.09));
  } else if (kind === 'walrus') {
    both((s) => pen.limb(look.pale, [[g + s * 0.3, 0.55], [g + s * 0.34, 1.5]], [0.13, 0.05]));
    both((s) => {
      pen.ball(belly, g + s * 0.3, 0.42, 0.4, 0.33);
      for (const [x, y] of [[0.2, 0.36], [0.42, 0.34], [0.32, 0.5]]) pen.disc(nose, g + s * x, y, 0.04);
    });
    pen.disc(nose, g, 0.2, 0.17, 0.12);
  } else if (kind === 'monkey') {
    both((s) => pen.disc(dark, g + s * 0.08, 0.22, 0.045, 0.04));
  } else if (kind === 'penguin') pen.poly(warm, [[g * 1.4 - 0.2, 0.16], [g * 1.4 + 0.2, 0.16], [g * 1.6, 0.5]], 0.07);
  else if (kind === 'crocodile') {
    pen.ball(fur, g * 0.7, 0.55, 0.66, 0.56);
    both((s) => {
      pen.ball(fur, s * 0.5, -0.78, 0.33);
      pen.disc(dark, g * 0.7 + s * 0.22, 0.24, 0.07, 0.05);
      for (const k of [0.2, 0.42]) pen.poly(look.pale, [[g * 0.7 + s * (k - 0.09), 0.72], [g * 0.7 + s * (k + 0.09), 0.7], [g * 0.7 + s * k, 0.9]], 0.03);
    });
    pen.arc(dark, 0.07, g * 0.7, 0.5, 0.52, 0.15 * Math.PI, 0.85 * Math.PI);
  } else if (kind === 'owl') pen.poly(warm, [[g - 0.15, 0.08], [g + 0.15, 0.08], [g, 0.46]]);
  else if (kind === 'mole') {
    pen.limb(warm, [[g, 0.1], [g * 2.2, 0.42]], [0.26, 0.2]);
    pen.disc(deep(look, warm, 0.4), g * 2.2, 0.42, 0.1, 0.08);
  } else if (kind === 'hedgehog') {
    pen.ball(fur, g * 1.6, 0.4, 0.34, 0.26);
    pen.disc(nose, g * 2, 0.3, 0.16, 0.13);
  } else if (kind === 'goat' || kind === 'sheep') {
    if (kind === 'goat') pen.poly(mark, [[g - 0.2, 0.86], [g + 0.2, 0.86], [g, 1.5]]);
    both((s) => pen.disc(dark, g + s * 0.13, 0.42, 0.05, 0.07));
  }
  if (kind === 'beaver' || kind === 'rabbit' || kind === 'mouse') pen.box(look.pale, g - 0.13, my + 0.12, 0.26, kind === 'beaver' ? 0.32 : 0.22, 0.04, 0.04);
  if (kind !== 'duck' && kind !== 'owl' && kind !== 'crocodile' && kind !== 'elephant' && kind !== 'walrus' && kind !== 'penguin') {
    const tone = kind === 'dog' || kind === 'bear' || kind === 'lion' || kind === 'otter' || kind === 'beaver' || kind === 'tiger' || kind === 'monkey' ? nose : kind === 'zebra' ? look.pale : dark;
    const y = kind === 'pig' ? 0.52 : kind === 'horse' || kind === 'zebra' || kind === 'cow' ? 0.76 :  kind === 'frog' ? 0.02 : kind === 'goat' || kind === 'sheep' ? 0.5 : kind === 'mole' ? 0.5 : kind === 'hedgehog' ? 0.44 : my - 0.06;
    if (mood === 'open') pen.disc(tone, g, y + 0.2, 0.13, 0.15);
    else if (kind === 'frog') pen.arc(tone, 0.08, g, y - 0.1, 0.66, 0.15 * Math.PI, 0.85 * Math.PI);
    else if (kind === 'pig' || kind === 'horse' || kind === 'zebra' || kind === 'cow' || kind === 'monkey' || kind === 'goat' || kind === 'sheep' || kind === 'mole' || kind === 'hedgehog') pen.arc(tone, 0.07, g, y, 0.24, 0.15 * Math.PI, 0.85 * Math.PI);
    else both((s) => pen.arc(tone, 0.065, g + s * 0.14, y, 0.15, 0.05 * Math.PI, (s < 0 ? 0.95 : 0.9) * Math.PI));
  }
  if ((kind === 'cat' || kind === 'mouse' || kind === 'otter') && pen.pixel > 9) both((s) => {
    for (const k of [-0.08, 0.1]) pen.line(dark, 0.035, [g + s * 0.55, my - 0.05 + k * 0.6], [g + s * 1.15, my - 0.1 + k * 2]);
  });
  // Eyes
  const [ex, ey] = kind === 'frog' ? [0.56, -0.6] : kind === 'crocodile' ? [0.5, -0.8] : kind === 'owl' ? [0.42, -0.05] : kind === 'goat' || kind === 'sheep' ? [0.34, -0.14] : kind === 'mole' ? [0.44, -0.12] : kind === 'horse' || kind === 'zebra' ? [0.46, -0.16] : kind === 'monkey' || kind === 'penguin' ? [0.32, -0.12] : [0.42, -0.12];
  both((s) => {
    const x = s * ex + g * (kind === 'frog' || kind === 'crocodile' ? 0.5 : 1);
    const tone = kind === 'owl' || kind === 'monkey' || kind === 'penguin' ? nose : kind === 'cow' && s > 0 ? distinct(mark, [look.pale, look.ink], 90) : kind === 'dog' && s > 0 ? distinct(mark, [look.ink, look.pale], 90) : dark;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.09, x, ey + (mood === 'sleep' ? -0.06 : 0.07), 0.16, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(tone, x, ey, kind === 'owl' ? 0.17 : 0.115, kind === 'owl' ? 0.19 : 0.15);
  });
}

// ── Small things, about one unit large ─────────

const starPath = (points: number, outer: number, inner: number, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) c.lineTo(...polar(i % 2 ? inner : outer, turn + (i / points) * Math.PI));
  c.closePath();
};

const heartPath = (r: number) => (c: Ctx) => {
  c.moveTo(0, r);
  c.bezierCurveTo(-r * 1.9, -r * 0.2, -r * 0.9, -r * 1.5, 0, -r * 0.45);
  c.bezierCurveTo(r * 0.9, -r * 1.5, r * 1.9, -r * 0.2, 0, r);
};

/** Points to the right, starts at the origin */
const leafPath = (long: number, wide: number) => (c: Ctx) => {
  c.moveTo(0, 0);
  c.quadraticCurveTo(long * 0.4, -wide, long, 0);
  c.quadraticCurveTo(long * 0.4, wide, 0, 0);
};

function beastOf(look: Look, kind: Kind): Beast {
  const { ink, pale } = look;
  const brown = lerpColor(near(look, 24, 0.42), ink, 0.12);
  const sand = lerpColor(near(look, 38, 0.72), pale, 0.15);
  const green = near(look, 130, 0.52);
  const fur: Record<Kind, string> = {
    cat: near(look, 26, 0.62),
    dog: sand,
    bear: brown,
    mouse: lerpColor(ink, pale, 0.62),
    rabbit: lerpColor(pale, near(look, 30, 0.7), 0.16),
    fox: near(look, 14, 0.56),
    frog: green,
    duck: lerpColor(pale, near(look, 48, 0.8), 0.2),
    beaver: lerpColor(brown, near(look, 20, 0.5), 0.4),
    otter: lerpColor(brown, pale, 0.18),
    lion: near(look, 42, 0.7),
    pig: near(look, 350, 0.74),
    sheep: lerpColor(ink, pale, 0.34),
    owl: lerpColor(brown, sand, 0.4),
    crocodile: lerpColor(green, near(look, 90, 0.5), 0.5),
    hedgehog: lerpColor(sand, pale, 0.4),
    mole: lerpColor(ink, pale, 0.27),
    goat: lerpColor(ink, pale, 0.86),
    elephant: lerpColor(ink, pale, 0.56),
    tiger: lerpColor(near(look, 14, 0.62), near(look, 42, 0.76), 0.5),
    monkey: lerpColor(brown, near(look, 20, 0.5), 0.3),
    horse: lerpColor(near(look, 22, 0.5), brown, 0.35),
    zebra: lerpColor(pale, ink, 0.03),
    cow: lerpColor(pale, ink, 0.05),
    walrus: lerpColor(near(look, 16, 0.5), lerpColor(ink, pale, 0.5), 0.5),
    penguin: lerpColor(ink, pale, 0.16),
  };
  const mark: Partial<Record<Kind, string>> = { lion: near(look, 18, 0.42), sheep: lerpColor(pale, ink, 0.06), hedgehog: lerpColor(brown, ink, 0.25), dog: brown, tiger: ink, zebra: lerpColor(ink, pale, 0.04), cow: lerpColor(ink, pale, 0.14), horse: lerpColor(brown, ink, 0.5) };
  return {
    kind,
    fur: fur[kind],
    mark: mark[kind] ?? deep(look, fur[kind], 0.34),
    belly: lerpColor(fur[kind], pale, 0.66),
    warm: kind === 'duck' || kind === 'penguin' ? near(look, 32, 0.66) : near(look, 356, 0.66),
  };
}

/** An animal as a person: same body, own head and tail */
function dressed(look: Look, rand: Rand, behind: string, kind: Kind, colors?: readonly string[]): Wear {
  const beast = beastOf(look, kind);
  const wear = wearOf(look, rand, behind, colors);
  const top = distinct(beast.fur, [wear.top, wear.trim, ...look.brights, look.pale, look.ink], 85);
  return { ...wear, beast, skin: beast.fur, top, low: distinct(top, [wear.low, look.ink, look.pale], 85), hat: 'none', hatColor: wear.top };
}

/** The plane around the middle of the picture, in drawing units. The caller ends it with `ctx.restore()`. */
function stageOf(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number, rim: number) {
  const { width, height } = options;
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { unit, pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

/** A person or, with the given chance, one of the animals. Draws one number from `rand`. */
function castOf(look: Look, rand: Rand, behind: string, colors: readonly string[], chance: number, kinds: readonly Kind[]): Wear {
  const own = forkRand(rand);
  const [animal, which] = [own(), own()];
  return animal < chance ? dressed(look, own, behind, pick(kinds, which), colors) : wearOf(look, own, behind, colors);
}

/** Ornament for cloth and clay over the square from -0.5 to 0.5 across and 0 to 1 down. The ground is painted already. */
type Print = (pen: Pen, a: string, b: string) => void;

const PRINTS: readonly Print[] = [
  (pen, a) => { // Bars across
    for (let k = 0; k < 5; k++) pen.flat(a, -0.6, 0.08 + k * 0.2, 1.2, 0.09);
  },
  (pen, a) => { // Dots
    for (let j = 0; j < 6; j++) for (let i = 0; i < 6; i++) pen.disc(a, -0.5 + i * 0.2 + (j % 2) * 0.1, 0.06 + j * 0.18, 0.045);
  },
  (pen, a, b) => { // Zigzag
    for (let k = 0; k < 4; k++) pen.stroke(k % 2 ? b : a, 0.07, (c) => {
      for (let i = 0; i <= 8; i++) c.lineTo(-0.6 + i * 0.15, 0.06 + k * 0.26 + (i % 2) * 0.12);
    });
  },
  (pen, a, b) => { // Diamonds
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
      const [x, y] = [-0.45 + i * 0.3, 0.14 + j * 0.27];
      pen.facet((i + j) % 2 ? a : b, [x - 0.11, y], [x, y - 0.13], [x + 0.11, y], [x, y + 0.13]);
    }
  },
  (pen, a, b) => { // Lines that cross
    for (let k = 0; k < 4; k++) pen.flat(a, -0.47 + k * 0.27, 0, 0.08, 1);
    for (let k = 0; k < 4; k++) pen.flat(b, -0.6, 0.12 + k * 0.27, 1.2, 0.05);
  },
  (pen, a, b) => { // Flowers
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
      const [x, y] = [-0.45 + i * 0.32 + (j % 2) * 0.16, 0.12 + j * 0.26];
      for (let k = 0; k < 5; k++) pen.disc(a, ...polar(0.055, k * 1.257 + i, x, y), 0.038);
      pen.disc(b, x, y, 0.032);
    }
  },
  (pen, a) => { // Upright bars
    for (let k = 0; k < 6; k++) pen.flat(a, -0.5 + k * 0.19, -0.05, 0.08, 1.1);
  },
  (pen, a, b) => { // Triangles
    for (let j = 0; j < 4; j++) for (let i = 0; i < 5; i++) {
      const [x, y] = [-0.6 + i * 0.26 + (j % 2) * 0.13, 0.04 + j * 0.26];
      pen.facet((i + j) % 3 ? a : b, [x, y + 0.18], [x + 0.11, y], [x + 0.22, y + 0.18]);
    }
  },
  (pen, a, b) => { // Waves
    for (let k = 0; k < 5; k++) pen.curve(k % 2 ? a : b, 0.055, [-0.6, -0.4, -0.2, 0, 0.2, 0.4, 0.6].map((x, i): Dot => [x, 0.08 + k * 0.2 + (i % 2 ? 0.05 : -0.05)]));
  },
];

// ── Plants. They grow upwards from (0, 0), the rim of a pot, and are about 0.9 high ─────────

interface Green {
  leaf: string;
  dark: string;
  soft: string;
  bloom: string;
  heart: string;
  /** 0 stands up, 1 hangs its head */
  ill: number;
}
type Plant = (pen: Pen, g: Green) => void;

/** One leaf from a point, with its middle rib */
const blade = (pen: Pen, color: string, x: number, y: number, long: number, wide: number, angle: number, rib = true) => pen.at(x, y, 1, (p) => {
  p.form(color, leafPath(long, wide));
  if (rib) p.line(deep(p.look, color, 0.4), 0.011, [0.02, 0], [long * 0.84, 0]);
}, angle);
const UP = -Math.PI / 2;

const PLANTS = {
  fern(pen, { leaf, dark, ill }) {
    for (const [k, side, reach, high] of [[0, -1, 0.5, 0.42], [1, 1, 0.5, 0.42], [2, -1, 0.4, 0.66], [3, 1, 0.4, 0.66], [4, -1, 0.16, 0.8], [5, 1, 0.2, 0.78]]) {
      const tip: Dot = [side * reach, -high * (0.62 - ill * 0.2) + (k < 4 ? 0.16 : 0)];
      const spine = sampleLimb([[0, 0], [side * reach * 0.35, -high], [side * reach * 0.8, -high * 0.96], tip], [1], 4);
      const color = k % 2 ? leaf : dark;
      for (let i = 1; i < spine.length - 1; i++) {
        const a = Math.atan2(spine[i + 1][1] - spine[i - 1][1], spine[i + 1][0] - spine[i - 1][0]);
        const long = 0.15 * Math.sin((i / spine.length) * 2.6 + 0.35);
        for (const s of [-1, 1]) pen.at(spine[i][0], spine[i][1], 1, (p) => p.form(color, leafPath(long, 0.05), 0.009), a + s * 1.15);
      }
      pen.curve(deep(pen.look, leaf, 0.45), 0.016, spine.map(([x, y]): Dot => [x, y]));
    }
  },
  cactus(pen, { leaf, dark, bloom }) {
    for (const [s, y, h] of [[-1, -0.3, 0.3], [1, -0.42, 0.24]]) pen.limb(leaf, [[s * 0.1, y], [s * 0.29, y - 0.01], [s * 0.3, y - h]], [0.075, 0.08, 0.07]);
    pen.limb(leaf, [[0, 0], [0, -0.42], [0, -0.78]], [0.15, 0.165, 0.14]);
    for (const x of [-0.075, 0, 0.075]) pen.curve(dark, 0.014, [[x, -0.02], [x * 1.2, -0.42], [x, -0.84]]);
    for (let j = 0; j < 6; j++) for (const x of [-0.11, -0.036, 0.036, 0.11]) pen.line(pen.look.pale, 0.012, [x, -0.1 - j * 0.13], [x + Math.sign(x) * 0.02, -0.12 - j * 0.13]);
    for (const k of [-0.7, 0, 0.7]) pen.at(0, -0.88, 1, (p) => p.form(bloom, leafPath(0.15, 0.08), 0.012), UP + k);
  },
  rubber(pen, { leaf, dark, ill }) {
    pen.limb(near(pen.look, 24, 0.4), [[0, 0], [0.02, -0.4], [-0.02, -0.86]], [0.026, 0.022, 0.015]);
    for (let k = 0; k < 7; k++) blade(pen, k % 2 ? leaf : dark, 0, -0.12 - k * 0.12, 0.42 - k * 0.022, 0.24, (k % 2 ? 0 : Math.PI) + (k % 2 ? 1 : -1) * (ill * 0.7 - 0.42 - k * 0.06));
    blade(pen, leaf, -0.02, -0.84, 0.3, 0.2, UP);
  },
  palm(pen, { leaf, dark, ill }) {
    pen.limb(near(pen.look, 30, 0.52), [[0, 0], [0.05, -0.3], [0, -0.56]], [0.06, 0.045, 0.035]);
    for (const y of [-0.1, -0.22, -0.34, -0.46]) pen.line(near(pen.look, 24, 0.34), 0.014, [-0.02, y], [0.08, y + 0.02]);
    for (const [k, a] of [-2.95, -0.2, -2.45, -0.7, -1.95, -1.2].entries()) {
      const s = Math.cos(a) < 0 ? -1 : 1;
      const long = 0.44;
      pen.form(k % 2 ? leaf : dark, (c) => {
        const tip = polar(long, a + s * ill * 0.4, 0, -0.56);
        c.moveTo(0, -0.58);
        c.quadraticCurveTo(tip[0] * 0.6, tip[1] - 0.16, tip[0], tip[1] + 0.06);
        for (let i = 4; i > 0; i--) {
          const t = i / 5;
          c.lineTo(tip[0] * t, mix(-0.5, tip[1], t) + 0.09);
          c.lineTo(tip[0] * (t - 0.07), mix(-0.53, tip[1], t) - 0.015);
        }
        c.closePath();
      });
    }
  },
  monstera(pen, { leaf, dark, ill }) {
    for (const [k, x, y, a, r] of [[0, -0.32, -0.42, -2.6, 0.24], [1, 0.33, -0.44, -0.5, 0.24], [0, -0.2, -0.78, -2.0, 0.22], [1, 0.18, -0.8, -1.05, 0.22], [2, 0, -0.5, -1.57, 0.25]]) {
      pen.curve(dark, 0.024, [[0, 0], [x * 0.5, y * 0.7], [x, y + ill * 0.08]]);
      pen.at(x, y + ill * 0.08, r, (p) => {
        p.form(k === 1 ? dark : leaf, (c) => {
          c.moveTo(-0.55, 0);
          for (const s of [-1, 1]) for (let i = 0; i < 4; i++) {
            const t = s < 0 ? i : 3 - i;
            const [px, py] = [-0.4 + t * 0.4, s * [0.86, 0.96, 0.8, 0.4][t]];
            if (s < 0) {
              c.quadraticCurveTo(px - 0.24, py * 1.05, px + 0.04, py);
              c.lineTo(px + 0.1, py * 0.4);
            } else {
              c.lineTo(px + 0.1, py * 0.4);
              c.lineTo(px + 0.04, py);
              c.quadraticCurveTo(px - 0.24, py * 1.05, px - 0.3, py * 0.5);
            }
            if (s < 0 && i === 3) c.quadraticCurveTo(1.05, -0.2, 1.15, 0);
          }
          c.closePath();
        }, 0.07);
        p.line(deep(p.look, leaf, 0.5), 0.06, [-0.5, 0], [0.95, 0]);
      }, a + (a < UP ? -1 : 1) * ill * 0.3, a < UP - 0.1 ? false : false);
    }
  },
  sword(pen, { leaf, dark, soft }) {
    for (const [k, x, h, a] of [[0, -0.12, 0.72, -0.16], [1, 0.13, 0.78, 0.15], [2, -0.05, 0.92, -0.04], [3, 0.06, 0.62, 0.08]]) pen.at(x, 0, 1, (p) => {
      const shape = (c: Ctx) => {
        c.moveTo(-0.05, 0);
        c.bezierCurveTo(-0.11, -h * 0.4, -0.08, -h * 0.8, 0, -h);
        c.bezierCurveTo(0.08, -h * 0.8, 0.11, -h * 0.4, 0.05, 0);
        c.closePath();
      };
      p.form(soft, shape);
      p.clip(shape, () => {
        p.form(k % 2 ? leaf : dark, (c) => {
          c.moveTo(-0.03, 0.02);
          c.bezierCurveTo(-0.08, -h * 0.4, -0.05, -h * 0.75, 0, -h * 0.9);
          c.bezierCurveTo(0.05, -h * 0.75, 0.08, -h * 0.4, 0.03, 0.02);
        }, 0);
        for (let j = 0; j < 8; j++) p.line(soft, 0.012, [-0.06, -0.07 - j * 0.1], [0, -0.1 - j * 0.1], [0.06, -0.07 - j * 0.1]);
      });
    }, a);
  },
  orchid(pen, { leaf, dark, bloom, heart, ill }) {
    for (const [a, l] of [[-2.7, 0.36], [-0.45, 0.36], [-2.2, 0.26]]) blade(pen, a < -2.5 ? dark : leaf, 0, 0, l, 0.16, a);
    const bow: Dot[] = [[0, 0], [-0.06, -0.5], [0.12, -0.84], [0.42, -0.74 + ill * 0.2]];
    pen.curve(dark, 0.022, bow);
    for (const [x, y, r] of [[-0.02, -0.68, 0.11], [0.14, -0.84, 0.125], [0.31, -0.76, 0.12], [0.44, -0.6 + ill * 0.2, 0.095]]) pen.at(x, y, r, (p) => {
      for (let k = 0; k < 5; k++) p.ball(bloom, ...polar(0.6, UP + k * 1.257), 0.5, 0.4, UP + k * 1.257, 0.1);
      p.ball(heart, 0, 0.12, 0.26, 0.3, 0, 0.08);
    });
  },
  pear(pen, { leaf, dark, bloom }) {
    for (const [k, x, y, rx, ry, a] of [[0, 0, -0.2, 0.19, 0.24, 0], [1, -0.22, -0.52, 0.14, 0.19, -0.5], [1, 0.22, -0.5, 0.15, 0.2, 0.5], [0, -0.03, -0.66, 0.13, 0.18, 0], [1, 0.32, -0.8, 0.1, 0.13, 0.3]]) {
      pen.ball(k ? leaf : dark, x, y, rx, ry, a);
      for (let i = 0; i < 6; i++) pen.disc(pen.look.pale, ...polar(rx * 0.55, i * 1.05, x, y), 0.011);
    }
    for (const [x, y] of [[-0.3, -0.7], [-0.03, -0.86], [0.36, -0.95], [0.1, -0.68]]) pen.ball(bloom, x, y, 0.05, 0.06);
  },
  bonsai(pen, { leaf, dark, ill }) {
    pen.limb(near(pen.look, 22, 0.36), [[0, 0], [0.14, -0.2], [-0.08, -0.4], [0.08, -0.62]], [0.07, 0.055, 0.045, 0.03]);
    pen.limb(near(pen.look, 22, 0.36), [[-0.04, -0.36], [-0.26, -0.44]], [0.03, 0.018]);
    for (const [x, y, r, color] of [[-0.28, -0.5, 0.2, dark], [0.26, -0.4 + ill * 0.06, 0.18, leaf], [0.08, -0.74, 0.25, leaf]] as const) {
      pen.blob(color, [[x - r, y + 0.03], [x - r * 0.8, y - 0.1], [x - r * 0.2, y - 0.16], [x + r * 0.5, y - 0.14], [x + r, y - 0.02], [x + r * 0.6, y + 0.07], [x - r * 0.4, y + 0.08]]);
      for (const k of [-0.5, 0, 0.45]) pen.arc(deep(pen.look, color, 0.4), 0.014, x + k * r, y - 0.02, 0.045, Math.PI, TAU);
    }
  },
  aloe(pen, { leaf, dark, soft, ill }) {
    for (const [k, a, l] of [[0, -2.85, 0.44], [1, -0.3, 0.44], [0, -2.4, 0.56], [1, -0.75, 0.56], [0, -1.95, 0.66], [1, -1.2, 0.66], [0, -1.57, 0.74]]) pen.at(0, 0, 1, (p) => {
      p.form(k ? leaf : dark, (c) => {
        c.moveTo(0, -0.07);
        c.quadraticCurveTo(l * 0.6, -0.1, l, a < UP ? 0.05 : -0.05);
        c.quadraticCurveTo(l * 0.55, 0.09, 0, 0.07);
        c.closePath();
      });
      for (let j = 1; j < 5; j++) p.disc(soft, l * j * 0.17, (j % 2 ? 1 : -1) * 0.02, 0.016, 0.01);
    }, a + (a < UP ? -1 : 1) * ill * 0.12);
  },
  coins(pen, { leaf, dark, soft, ill }) {
    for (let k = 0; k < 11; k++) {
      const a = Math.PI * (1.03 + wrap(k * 0.618, 1) * 0.94);
      const l = 0.36 + wrap(k * 0.37, 1) * 0.38;
      const [x, y] = polar(l, a);
      pen.curve(dark, 0.014, [[0, 0], [x * 0.6, y * 0.4 - 0.08], [x, y + ill * 0.08]]);
      pen.ball(k % 2 ? leaf : dark, x, y + ill * 0.08, 0.115, 0.11);
      pen.disc(soft, x - 0.02, y - 0.02 + ill * 0.08, 0.02);
    }
  },
  trap(pen, { leaf, dark, soft, heart }) {
    for (const [x, y, a, r] of [[-0.3, -0.42, -0.5, 0.2], [0.3, -0.46, 0.45, 0.2], [0, -0.74, 0, 0.25]]) {
      pen.curve(dark, 0.034, [[0, 0], [x * 0.7, y * 0.5], [x, y]]);
      pen.at(x, y, r, (p) => {
        for (let k = 0; k < 7; k++) for (const s of [-1, 1]) p.line(soft, 0.06, polar(0.86, Math.PI * (k / 6), 0, s * 0.1 - 0.12), polar(1.12, Math.PI * (s < 0 ? 0.1 + (k / 6) * 0.8 : 1.1 + (k / 6) * 0.8), 0, -0.15));
        p.form(heart, (c) => c.ellipse(0, -0.14, 0.96, 0.42, 0, 0, TAU), 0.08);
        p.form(leaf, (c) => {
          c.moveTo(-1, -0.2);
          c.quadraticCurveTo(0, 0.42, 1, -0.2);
          c.bezierCurveTo(0.9, 0.95, -0.9, 0.95, -1, -0.2);
        }, 0.08);
        p.form(leaf, (c) => {
          c.moveTo(-1, -0.24);
          c.quadraticCurveTo(0, -0.62, 1, -0.24);
          c.bezierCurveTo(0.8, -1.2, -0.8, -1.2, -1, -0.24);
        }, 0.08);
      }, a);
    }
  },
  tulips(pen, { leaf, dark, bloom, heart, ill }) {
    for (const [a, l] of [[-2.2, 0.42], [-0.95, 0.42], [-1.7, 0.36]]) blade(pen, dark, 0, 0, l, 0.13, a + (a < UP ? -1 : 1) * ill * 0.5);
    for (const [k, x, h] of [[0, -0.24, 0.56], [1, 0.24, 0.6], [2, 0, 0.8]]) {
      const lean = (x === 0 ? 0.3 : Math.sign(x)) * ill;
      const [tx, ty] = [x + lean * 0.16, -h + ill * 0.14];
      pen.curve(leaf, 0.024, [[0, 0], [x * 0.7, -h * 0.6], [x + lean * 0.05, -h - 0.02], [tx, ty]]);
      pen.at(tx, ty, 1, (p) => p.poly(k === 1 ? heart : bloom, [[-0.09, 0.02], [-0.12, -0.2], [-0.05, -0.13], [0, -0.23], [0.05, -0.13], [0.12, -0.2], [0.09, 0.02], [0, 0.07]]), lean * 1.9);
    }
  },
  rosette(pen, { leaf, soft, bloom }) {
    for (const [n, r, l, y] of [[9, 0.1, 0.34, 0], [8, 0.07, 0.27, -0.06], [6, 0.03, 0.2, -0.12]]) for (let k = 0; k < n; k++) {
      const a = Math.PI * (1.04 + ((k + 0.5) / n) * 0.92);
      const [x, yy] = polar(r, a, 0, y - 0.05);
      pen.at(x, yy, 1, (p) => {
        p.form(n % 2 ? leaf : soft, (c) => {
          c.moveTo(0, -0.05);
          c.bezierCurveTo(l * 0.6, -0.13, l * 0.9, -0.07, l, 0);
          c.bezierCurveTo(l * 0.9, 0.07, l * 0.6, 0.13, 0, 0.05);
          c.closePath();
        });
        p.disc(bloom, l * 0.95, 0, 0.02);
      }, a);
    }
  },
  spider(pen, { leaf, dark, soft, ill }) {
    for (const [k, s, r, h] of [[0, -1, 0.46, 0.3], [1, 1, 0.46, 0.3], [2, -1, 0.36, 0.5], [3, 1, 0.38, 0.52], [4, -1, 0.18, 0.62], [5, 1, 0.16, 0.6]]) {
      const points: Dot[] = [[0, 0], [s * r * 0.45, -h], [s * r, -h * (0.45 - ill * 0.3)]];
      pen.limb(k % 2 ? leaf : dark, points, [0.03, 0.045, 0.006]);
      pen.curve(soft, 0.014, points);
    }
    for (const s of [-1, 1]) {
      pen.curve(dark, 0.014, [[0, -0.05], [s * 0.3, -0.2], [s * 0.42, 0.18]]);
      for (const k of [-2.6, -1.57, -0.5, 0.5, 2.6]) blade(pen, leaf, s * 0.42, 0.2, 0.13, 0.05, k, false);
    }
  },
  weed(pen, { leaf, dark, heart }) {
    // Teeth on the leaves, a yellow head, muscles
    for (const [a, l] of [[-2.9, 0.44], [-0.24, 0.44], [-2.5, 0.36], [-0.64, 0.36]]) pen.at(0, 0, 1, (p) => p.poly(a < -2.7 || a > -0.4 ? leaf : dark, [[0, -0.03], [l * 0.25, -0.09], [l * 0.3, -0.04], [l * 0.55, -0.12], [l * 0.6, -0.05], [l * 0.82, -0.09], [l, 0], [l * 0.82, 0.09], [l * 0.6, 0.05], [l * 0.55, 0.12], [l * 0.3, 0.04], [l * 0.25, 0.09], [0, 0.03]]), a);
    pen.limb(leaf, [[0, 0], [0, -0.38], [0, -0.66]], [0.05, 0.07, 0.045]);
    for (const s of [-1, 1]) {
      pen.limb(leaf, [[s * 0.03, -0.46], [s * 0.22, -0.4], [s * 0.3, -0.44]], [0.04, 0.06, 0.045]);
      pen.limb(leaf, [[s * 0.3, -0.44], [s * 0.3, -0.58], [s * 0.21, -0.66]], [0.045, 0.036, 0.04]);
    }
    for (const [n, r, color] of [[17, 0.25, heart], [15, 0.2, lerpColor(heart, pen.look.pale, 0.25)]] as const) pen.at(0, -0.86, 1, (p) => p.form(color, starPath(n, r, r * 0.78)));
    pen.ball(heart, 0, -0.86, 0.13);
    for (const s of [-1, 1]) pen.disc(pen.look.ink, s * 0.045, -0.88, 0.014, 0.02);
    pen.arc(pen.look.ink, 0.014, 0, -0.85, 0.055, 0.2, Math.PI - 0.2);
  },
} satisfies Record<string, Plant>;
type PlantName = keyof typeof PLANTS;
const NAMES = Object.keys(PLANTS).filter((name) => name !== 'weed') as PlantName[];

type PotMood = 'ill' | 'cold' | 'smile' | 'sleep' | 'oh';
/** Shoulder width 0.5; it stands on y = 0 and is 0.4 high. `print` fills the clay, the face sits on a calm field. */
function pot(pen: Pen, clay: string, a: string, b: string, print: number, mood: PotMood) {
  const { look } = pen;
  const shape = (c: Ctx) => {
    c.moveTo(-0.25, -0.34);
    c.lineTo(0.25, -0.34);
    c.quadraticCurveTo(0.24, -0.1, 0.17, 0);
    c.lineTo(-0.17, 0);
    c.quadraticCurveTo(-0.24, -0.1, -0.25, -0.34);
  };
  pen.form(clay, shape);
  pen.clip(shape, () => pen.at(0, -0.34, 0.56, (p) => PRINTS[print](p, a, b)));
  pen.disc(clay, 0, -0.17, 0.135, 0.115);
  pen.stroke(deep(look, clay, 0.72), pen.rim, shape);
  pen.box(lerpColor(clay, look.pale, 0.2), -0.28, -0.42, 0.56, 0.1, 0.03);
  const tone = distinct(clay, [look.ink, look.pale], 90);
  for (const s of [-1, 1]) {
    if (mood === 'sleep') pen.arc(tone, 0.014, s * 0.055, -0.2, 0.026, 0.1, Math.PI - 0.1);
    else pen.disc(tone, s * 0.055, -0.19, 0.016, 0.021);
    if (mood === 'ill' || mood === 'cold') pen.line(tone, 0.011, [s * 0.035, -0.235], [s * 0.085, -0.222]);
    pen.disc(lerpColor(clay, near(look, 4, 0.5), 0.5), s * 0.1, -0.15, 0.024, 0.017);
  }
  if (mood === 'smile') pen.arc(tone, 0.014, 0, -0.16, 0.04, 0.2, Math.PI - 0.2);
  else if (mood === 'oh') pen.disc(tone, 0, -0.125, 0.018, 0.022);
  else pen.arc(tone, 0.014, 0, -0.09, 0.035, Math.PI + 0.3, TAU - 0.3);
}

const plaster = (pen: Pen, x: number, y: number, turn: number, tone: string) => pen.at(x, y, 1, (p) => {
  p.box(tone, -0.085, -0.032, 0.17, 0.064, 0.03, 0.01);
  p.flat(lerpColor(tone, p.look.pale, 0.55), -0.03, -0.026, 0.06, 0.052);
}, turn);

const scarf = (pen: Pen, a: string, b: string) => {
  pen.limb(a, [[-0.27, -0.33], [0, -0.28], [0.27, -0.33]], [0.045, 0.05, 0.045]);
  pen.limb(a, [[0.13, -0.29], [0.17, -0.06]], [0.045, 0.045]);
  for (const x of [-0.2, -0.08, 0.05, 0.2]) pen.line(b, 0.026, [x - 0.01, -0.345 + (0.2 - Math.abs(x)) * 0.2], [x + 0.01, -0.27 + (0.2 - Math.abs(x)) * 0.2]);
  for (const y of [-0.18, -0.1]) pen.line(b, 0.026, [0.12, y], [0.2, y]);
};

function wateringCan(pen: Pen, tone: string) {
  pen.stroke(tone, 0.03, (c) => c.arc(-0.16, -0.1, 0.09, Math.PI * 0.4, Math.PI * 1.6));
  pen.poly(tone, [[0.1, -0.08], [0.3, -0.24], [0.33, -0.21], [0.12, 0.0]]);
  pen.poly(tone, [[-0.15, -0.2], [0.13, -0.2], [0.15, 0.02], [-0.17, 0.02]]);
  pen.at(0.315, -0.225, 1, (p) => p.poly(lerpColor(tone, p.look.pale, 0.4), [[-0.02, -0.06], [0.03, -0.08], [0.03, 0.08], [-0.02, 0.06]]), -0.7);
}

// scheme-mode: semantic — light rooms from bg, leaves from the green end of the palette, the rest for pots, cloth and people
export const housePlantHospital: PatternGenerator = {
  name: 'house-plant-hospital',
  displayName: 'House Plant Hospital',
  description:
    'The house plants are ill today: a fern has a cold, a cactus gets its hug with gloves on, a doctor listens to a rubber tree, a palm is on holiday in the window, and a weed that sneaked in is the healthiest of all.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const S = getParam(options, paramDefs, 'plantSize');
    const wards = getParam(options, paramDefs, 'wards');
    const visitors = getParam(options, paramDefs, 'visitors');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const { pen, halfX, halfY } = stageOf(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.27, 44, 0.014);
    const [slideX, slideY, firstTale, taleStep, firstPlant, plantStep, firstHue] = rolls(forkRand(rand), 7);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    const [across, down] = [1.78, 1.94];
    const [offX, offY] = [(slideX - 0.5) * across, 0.72 + (slideY - 0.5) * 0.5];
    const colors = single ? [0.42, 0.58, 0.76].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const base = night ? toned(look, bg, 0.2) : lerpColor(bg, pale, 0.4);
    const steel = lerpColor(ink, pale, 0.6);
    const sheet = lerpColor(pale, ink, 0.05);
    const red = near(look, 4, 0.52);
    const skinPink = single ? toned(look, colors[0], 0.8) : lerpColor(near(look, 20, 0.76), pale, 0.2);
    const greenHue = single ? colors[0] : nearestHue(look.brights, 130);
    // A palette without a green gets one that leans to its coolest colour
    const greens = [toned(look, greenHue, 0.46), toned(look, lerpColor(greenHue, near(look, 85, 0.6), 0.35), 0.54), toned(look, lerpColor(greenHue, near(look, 200, 0.5), 0.35), 0.44)];
    const cloths = colors.map((color) => toned(look, color, 0.56));
    const TALES = 12;
    const stride = pick([1, 5, 7, 11], taleStep);
    const plantStride = pick([1, 2, 4, 7], plantStep);

    for (let row = Math.floor((-halfY - offY) / down); (row - 1) * down + offY < halfY; row++) {
      const floor = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const top = floor + 0.3 - down;
      const after: (() => void)[] = [];
      for (let col = Math.floor((-halfX - shift) / across) - 1; (col - 1) * across + shift < halfX; col++) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + across) continue;
        const [there, kit, a, b, e] = rolls(cellAt(row, col), 5);
        const cell = col + row * 5;
        const tale = wrap(cell * stride + Math.floor(firstTale * TALES), TALES);
        const staffed = there * 0.999 < visitors;
        const equipped = kit * 0.999 < wards;
        const hue = colors[wrap(Math.floor(cell / 2) + row + Math.floor(firstHue * colors.length), colors.length)];
        const wall = night ? lerpColor(base, toned(look, hue, 0.3), 0.55) : lerpColor(base, hue, single ? 0.12 : 0.2);
        const [x0, x1] = [x - across / 2, x + across / 2];

        // The room
        pen.flat(wall, x0 - 0.01, top, across + 0.02, down - 0.3);
        for (let k = 0; k < 7; k++) pen.flat(lerpColor(wall, night ? pale : ink, 0.05), x0 + (k * across) / 7, top, across / 14, down - 0.68);
        pen.flat(lerpColor(wall, night ? ink : pale, 0.45), x0 - 0.01, floor - 0.38, across + 0.02, 0.38);
        pen.flat(lerpColor(wall, ink, 0.32), x0 - 0.01, floor - 0.4, across + 0.02, 0.025);
        for (let k = 0; k < 6; k++) pen.line(lerpColor(wall, ink, 0.12), 0.01, [x0 + (k * across) / 6, floor - 0.36], [x0 + (k * across) / 6, floor]);

        const paint = (k: number) => cloths[wrap(cell + k, cloths.length)];
        const foliage = (k: number, ill = 0.5): Green => {
          const leaf = distinct(wall, [greens[wrap(cell + k, 3)], toned(look, greenHue, night ? 0.6 : 0.3), toned(look, greenHue, night ? 0.72 : 0.2), pale], 55);
          return { leaf, dark: deep(look, leaf, 0.24), soft: lerpColor(leaf, pale, 0.55), bloom: single ? toned(look, colors[0], 0.8) : near(look, pick([350, 280, 20], a), 0.62), heart: near(look, 46, 0.78), ill };
        };
        /** A plant in its pot; the pen stands at the foot of the pot */
        const potted = (p: Pen, name: PlantName, k: number, mood: PotMood, ill = 0.5) => {
          const clay = distinct(wall, [toned(look, colors[wrap(cell + k, colors.length)], 0.52), pale, ink], 50);
          p.at(0, -0.4, 1, (q) => PLANTS[name](q, foliage(k, ill)));
          pot(p, clay, distinct(clay, [lerpColor(clay, pale, 0.6), pale, ink], 50), distinct(clay, [paint(k + 2), lerpColor(clay, ink, 0.5)], 50), wrap(cell * 2 + k, PRINTS.length), mood);
        };
        const other = (k: number) => NAMES[wrap(cell * plantStride + k * 5 + Math.floor(firstPlant * NAMES.length), NAMES.length)];
        const put = (dx: number, dy: number, size: number, draw: (p: Pen) => void, mirror = false, turn = 0) => after.push(() => {
          pen.disc(withAlpha(ink, 0.22), x + dx, floor + dy, 0.27 * size, 0.055 * size);
          pen.at(x + dx, floor + dy, size, draw, turn, mirror);
        });

        // Windows, shelves and curtains
        const window_ = (wx: number, w: number, h: number, view: (p: Pen) => void) => {
          const glass = (c: Ctx) => c.roundRect(wx - w / 2, top + 0.2, w, h, [w * 0.2, w * 0.2, 0, 0]);
          pen.form(near(look, 205, night ? 0.5 : 0.84), glass, 0.075, pale);
          pen.stroke(lerpColor(wall, ink, 0.45), 0.015, (c) => c.roundRect(wx - w / 2 - 0.045, top + 0.155, w + 0.09, h + 0.09, [w * 0.24, w * 0.24, 0, 0]));
          pen.clip(glass, () => pen.at(wx, top + 0.2 + h, 1, view));
          pen.box(pale, wx - w / 2 - 0.1, top + 0.2 + h, w + 0.2, 0.06, 0.02);
        };
        const clouds = (p: Pen) => {
          for (const [cx, cy, r] of [[-0.2, -0.42, 0.09], [-0.09, -0.46, 0.11], [0.03, -0.42, 0.08]]) p.disc(pale, cx + (b - 0.5) * 0.3, cy, r, r * 0.8);
          p.disc(lerpColor(greens[0], pale, 0.35), -0.3, 0.02, 0.34, 0.2);
          p.disc(lerpColor(greens[1], pale, 0.3), 0.3, 0.02, 0.36, 0.14);
          p.flat(pale, -0.015, -0.9, 0.03, 0.9);
        };
        const shelf = (sx: number, names: readonly PlantName[]) => {
          pen.box(lerpColor(near(look, 30, 0.6), pale, 0.2), sx - 0.36, top + 0.74, 0.72, 0.045, 0.01);
          for (const [i, name] of names.entries()) pen.at(sx - 0.17 + i * 0.34, top + 0.74, 0.44 * Math.min(S, 1.1), (p) => potted(p, name, 5 + i, pick(['ill', 'sleep', 'oh', 'smile'] as const, wrap(b + i * 0.3, 1)), 0.3));
        };
        const drip = (dx: number, tone: string, to: Dot) => {
          if (!equipped) return;
          after.push(() => {
            const [px, py] = [x + dx, floor + 0.05];
            pen.box(steel, px - 0.015, py - 1.42, 0.03, 1.42, 0.01, 0.01);
            pen.line(steel, 0.03, [px - 0.12, py], [px + 0.12, py]);
            pen.line(steel, 0.026, [px, py - 1.4], [px + 0.14, py - 1.4]);
            pen.at(px + 0.12, py - 1.2, 0.72, (p) => wateringCan(p, tone), 0.35);
            pen.curve(near(look, 205, 0.6), 0.02, [[px + 0.37, py - 1.27], [px + 0.42, py - 0.95], [x + to[0], floor + to[1]]]);
            for (const k of [0, 1, 2]) pen.at(px + 0.4, py - 1.16 + k * 0.1, 1, (p) => p.form(near(look, 205, 0.55), (c) => {
              c.moveTo(0, -0.045);
              c.bezierCurveTo(0.045, 0.02, 0.02, 0.04, 0, 0.04);
              c.bezierCurveTo(-0.02, 0.04, -0.045, 0.02, 0, -0.045);
            }, 0.008));
          });
        };

        // People
        const kinds = ['bear', 'mouse', 'rabbit', 'owl', 'pig', 'cat', 'sheep', 'mole'] as const;
        const visitor = (k: number, more: Partial<Wear> = {}): Wear => ({ ...castOf(look, wearAt(row, col, k), wall, cloths, 0.3, kinds), ...more });
        const nurse = (k: number): Wear => {
          const wear = visitor(k);
          const dress = distinct(wall, [near(look, 200, 0.7), near(look, 350, 0.7), pale], 45);
          return { ...wear, top: dress, low: pale, trim: dress, cloth: 0, legs: 'skirt', sleeve: 0.45, shoe: ink, build: Math.min(wear.build, 1.15) };
        };
        const doctor = (k: number): Wear => ({ ...visitor(k), top: pale, low: pale, trim: lerpColor(pale, ink, 0.2), cloth: 0, legs: 'gown', sleeve: 0.95, shoe: ink });
        // A leaf is the sign of the house
        const cap: Extras = { head: (h) => {
          h.box(pale, -0.52, -1.42, 1.04, 0.5, 0.12, 0.09);
          h.at(-0.24, -1.17, 1, (p) => p.form(greens[0], leafPath(0.5, 0.3), 0.05));
        } };
        const white: Extras = {
          head: (h) => {
            h.stroke(ink, 0.13, (c) => {
              c.moveTo(-0.95, -0.42);
              c.quadraticCurveTo(0, -0.8, 0.95, -0.42);
            });
            h.ball(lerpColor(pale, near(look, 205, 0.8), 0.3), 0.3, -0.68, 0.26, 0.26, 0, 0.09);
          },
          chest: (p) => {
            p.curve(ink, 0.016, [[-0.05, 0], [-0.04, 0.14], [0.03, 0.15], [0.05, 0]]);
            p.line(lerpColor(pale, ink, 0.3), 0.012, [0, 0.18], [0, 0.5]);
          },
        };

        if (tale === 0) {
          // The fern has a cold
          window_(x - 0.42, 0.62, 0.66, clouds);
          shelf(x + 0.42, [other(1), other(2)]);
          put(-0.36, 0.06, S * 1.06, (p) => {
            potted(p, 'fern', 0, 'cold', 0.6);
            if (equipped) scarf(p, red, pale);
            p.line(pale, 0.03, [0.04, -0.125], [0.2, -0.08]);
            p.disc(red, 0.2, -0.08, 0.022);
          });
          if (staffed) put(0.36, 0.09, 0.96, (p) => drawPerson(p, nurse(0), { ...STANCES.bow, face: 1, hands: [[0.3, -0.36], [0.38, -0.42]] }, { ...cap, held: [null, (h) => h.poly(pale, [[-0.02, -0.02], [0.05, -0.13], [0.09, -0.06], [0.17, -0.07], [0.13, 0.03], [0.18, 0.11], [0.07, 0.09], [0, 0.13]])] }), true);
        } else if (tale === 1) {
          // A hug, with gloves
          window_(x + 0.3, 0.74, 0.62, clouds);
          put(0.08, 0.05, S * 1.14, (p) => {
            potted(p, 'cactus', 0, 'smile', 0);
            for (const k of [0, 1]) p.at(0.42 + k * 0.14, -1.18 - k * 0.14, 1, (q) => q.form(red, heartPath(0.05 + k * 0.02), 0.012));
          });
          if (staffed) put(-0.3, 0.09, 1, (p) => {
            const glove = near(look, 42, 0.68);
            drawPerson(p, visitor(0, { sleeve: 0.95 }), { hip: [-0.03, -0.46], neck: [0.05, -0.77], hands: [[0.32, -0.86], [0.36, -0.7]], feet: [[-0.12, 0], [0.06, 0]], arms: [-1, 1], mood: 'shut', nod: 0.12 }, { held: [null, (h) => {
              for (const [gx, gy] of [[0.0, 0], [-0.02, -0.17]]) {
                h.ball(glove, gx + 0.03, gy, 0.08, 0.065);
                h.ball(glove, gx + 0.03, gy - 0.055, 0.032, 0.04, 0.5);
                h.limb(glove, [[gx - 0.05, gy - 0.035], [gx - 0.05, gy + 0.045]], [0.03, 0.03]);
              }
            }] });
          });
          put(0.66, 0.02, S * 0.7, (p) => potted(p, other(3), 1, 'oh'));
        } else if (tale === 2) {
          // Please breathe in
          shelf(x - 0.4, [other(4), other(6)]);
          put(0.32, 0.05, S * 1.1, (p) => {
            potted(p, 'rubber', 0, 'oh', 0.35);
            if (equipped) plaster(p, 0.2, -0.75, -0.4, skinPink);
          });
          if (staffed) put(-0.34, 0.08, 1, (p) => {
            drawPerson(p, doctor(0), { ...STANCES.show, hands: [[0.2, -0.56], [0.36, -0.44]], mood: 'shut', nod: 0.12 }, white);
            p.curve(ink, 0.018, [[0.05, -0.76], [0.2, -0.36], [0.38, -0.42]]);
            p.ball(steel, 0.42, -0.36, 0.05);
          });
        } else if (tale === 3) {
          // On holiday from its window
          window_(x - 0.06, 1.24, 0.92, (p) => {
            p.flat(near(look, 205, night ? 0.42 : 0.6), -0.7, -0.42, 1.4, 0.2);
            p.flat(near(look, 44, 0.84), -0.7, -0.24, 1.4, 0.3);
            p.disc(near(look, 44, 0.8), 0.4, -0.72, 0.12);
            p.at(-0.28, -0.05, 0.62, (q) => {
              for (const s of [-1, 1]) q.line(near(look, 24, 0.4), 0.04, [s * 0.3, 0.06], [-s * 0.26, -0.22]);
              potted(q, 'palm', 0, 'smile', 0);
              for (const s of [-1, 1]) q.ball(ink, s * 0.06, -0.19, 0.05, 0.04);
              q.line(ink, 0.02, [-0.1, -0.2], [0.1, -0.2]);
            }, -0.12);
            p.at(0.12, -0.02, 0.8, (q) => {
              q.poly(near(look, 20, 0.62), [[-0.08, -0.22], [0.08, -0.22], [0, -0.09]]);
              q.line(ink, 0.015, [0, -0.09], [0, 0]);
              q.at(0.05, -0.23, 1, (u) => u.form(red, (c) => {
                c.arc(0, 0, 0.09, Math.PI, TAU);
                c.closePath();
              }), 0.3);
            });
          });
          if (staffed) put(0.52, 0.1, 0.98, (p) => drawPerson(p, nurse(0), { ...STANCES.think, hands: [[0.14, -0.46], [0.13, -0.98]], mood: 'open' }, cap), true);
          put(-0.66, 0.04, S * 0.84, (p) => potted(p, other(2), 3, 'ill'));
        } else if (tale === 4) {
          // It came in by itself and feels wonderful
          window_(x - 0.45, 0.6, 0.6, clouds);
          after.push(() => {
            for (const [dx, dy] of [[-0.16, 0.03], [0.1, 0.05], [0.2, 0.01]]) pen.poly(lerpColor(wall, ink, 0.3), [[x + dx - 0.05, floor + dy], [x + dx + 0.03, floor + dy - 0.06], [x + dx + 0.07, floor + dy + 0.03]]);
          });
          put(0, 0.05, S * 1.16, (p) => PLANTS.weed(p, { ...foliage(1), leaf: distinct(wall, [greens[1], toned(look, greenHue, night ? 0.6 : 0.3), toned(look, greenHue, night ? 0.72 : 0.2), pale], 55) }));
          after.push(() => {
            for (let k = 0; k < 7; k++) pen.line(near(look, 44, 0.76), 0.022, polar(0.36 * S, Math.PI * (1.02 + k * 0.16), x, floor - 1.0 * S), polar(0.44 * S, Math.PI * (1.02 + k * 0.16), x, floor - 1.0 * S));
          });
          if (staffed) {
            put(0.6, 0.1, 0.96, (p) => drawPerson(p, doctor(1), { ...STANCES.point, hands: [[-0.12, -0.5], [0.24, -0.72]], mood: 'open' }, white), true);
            put(-0.6, 0.07, 0.94, (p) => drawPerson(p, visitor(2), { ...STANCES.stand, face: 1, mood: 'open' }));
          }
        } else if (tale === 5) {
          // In bed, with a drip from the can
          drip(0.34, paint(1), [0.16, -0.46]);
          shelf(x - 0.36, [other(5), other(7)]);
          put(-0.05, 0.06, 1, (p) => {
            if (equipped) for (const s of [-1, 1]) {
              p.box(steel, s * 0.62 - 0.025, s < 0 ? -0.72 : -0.5, 0.05, s < 0 ? 0.72 : 0.5, 0.02);
              p.ball(ink, s * 0.62, 0, 0.04);
            }
            p.at(-0.3, -0.32, S * 0.86, (q) => potted(q, 'tulips', 0, 'sleep', 1), -0.24);
            if (equipped) {
              p.box(pale, -0.6, -0.36, 1.2, 0.13, 0.05);
              p.form(paint(2), (c) => {
                c.moveTo(-0.24, -0.46);
                c.quadraticCurveTo(0.2, -0.56, 0.6, -0.4);
                c.lineTo(0.6, -0.14);
                c.quadraticCurveTo(0.1, -0.2, -0.32, -0.12);
                c.closePath();
              });
              for (const k of [0.0, 0.2, 0.4]) p.line(lerpColor(paint(2), pale, 0.55), 0.03, [k - 0.06, -0.48 + k * 0.08], [k - 0.12, -0.17]);
              p.limb(sheet, [[-0.26, -0.45], [-0.32, -0.16]], [0.045, 0.045]);
            }
          });
          if (staffed) put(0.74, 0.1, 0.92, (p) => drawPerson(p, visitor(1, { legs: 'gown' }), { ...STANCES.hold, face: 1, mood: 'shut' }), true);
        } else if (tale === 6) {
          // The plaster for the torn leaf
          window_(x + 0.46, 0.6, 0.66, clouds);
          put(0.2, 0.05, S * 1.12, (p) => {
            potted(p, 'monstera', 0, 'ill', 0.4);
            if (equipped) for (const [px, py, t] of [[-0.35, -0.84, 0.5], [0.33, -0.8, -0.6], [0.02, -0.96, 0.2]]) plaster(p, px, py, t, skinPink);
          });
          if (staffed) put(-0.5, 0.08, 1, (p) => {
            for (const [sx, h] of [[0.1, 0.12], [-0.06, 0.24]]) p.box(near(look, 32, 0.62), sx - 0.16, -h, 0.32, h, 0.02);
            p.at(-0.05, -0.23, 0.94, (q) => drawPerson(q, nurse(0), { ...STANCES.show, hands: [[0.26, -0.6], [0.3, -0.66]], feet: [[-0.06, 0], [0.06, 0]] }, { ...cap, held: [null, (h) => plaster(h, 0.05, -0.02, 0.4, skinPink)] }));
          });
        } else if (tale === 7) {
          // Say ah
          shelf(x + 0.44, [other(8), other(3)]);
          put(-0.3, 0.05, S * 1.12, (p) => potted(p, 'trap', 0, 'smile', 0));
          if (staffed) put(0.42, 0.1, 0.98, (p) => drawPerson(p, doctor(0), { ...STANCES.show, hands: [[0.14, -0.6], [0.3, -0.88]], arms: [-1, 1], mood: 'open' }, { ...white, held: [null, (h) => {
            h.line(steel, 0.022, [0, 0], [0.16, -0.03]);
            h.ball(near(look, 20, 0.6), 0.2, -0.05, 0.05, 0.028);
          }] }), true);
        } else if (tale === 8) {
          // Off to the light
          window_(x - 0.3, 0.86, 0.64, clouds);
          put(0.2, 0.08, 1, (p) => {
            if (equipped) {
              p.box(steel, -0.38, -0.26, 0.74, 0.05, 0.02);
              p.line(steel, 0.034, [-0.36, -0.24], [-0.46, -0.62]);
              for (const wx of [-0.28, 0.26]) {
                p.line(steel, 0.03, [wx, -0.22], [wx, -0.06]);
                p.ball(ink, wx, -0.04, 0.05);
              }
            }
            p.at(0, equipped ? -0.26 : 0, S * 0.98, (q) => potted(q, 'bonsai', 0, 'smile', 0.3));
          });
          if (staffed) put(-0.52, 0.09, 0.96, (p) => drawPerson(p, nurse(0), { ...STANCES.walk, hands: [[0.24, -0.62], [0.26, -0.6]], mood: 'laugh' }, cap));
        } else if (tale === 9) {
          // They have brought a picture and a small cake
          window_(x + 0.36, 0.64, 0.6, clouds);
          put(0.34, 0.05, S * 1.08, (p) => {
            potted(p, 'aloe', 0, 'smile', 0.5);
            if (equipped) p.limb(sheet, [[-0.27, -0.24], [0, -0.2], [0.26, -0.26]], [0.035, 0.035, 0.035]);
          });
          if (staffed) {
            put(-0.62, 0.05, 0.96, (p) => drawPerson(p, visitor(0, { style: 2, hair: lerpColor(ink, pale, 0.82), legs: 'gown' }), { ...STANCES.stand, face: 1 }));
            put(-0.24, 0.12, 0.72, (p) => drawPerson(p, visitor(1, { child: true }), { ...STANCES.show, hands: [[0.22, -0.72], [0.26, -0.64]], mood: 'laugh' }, { held: [null, (h) => {
              h.box(pale, -0.02, -0.2, 0.3, 0.26, 0.01);
              h.disc(near(look, 46, 0.78), 0.13, -0.1, 0.05);
              h.line(greens[0], 0.02, [0.13, -0.05], [0.13, 0.04]);
            }] }));
          } else put(-0.5, 0.05, S * 0.96, (p) => potted(p, other(1), 2, 'sleep', 0.7));
        } else if (tale === 10) {
          // Bandaged from top to toe, beside one who only came along
          drip(-0.86, paint(3), [-0.3, -0.5]);
          window_(x + 0.42, 0.62, 0.64, clouds);
          put(-0.22, 0.04, S * 1.08, (p) => {
            potted(p, 'sword', 0, 'ill', 0);
            if (equipped) for (const [y, w] of [[-0.62, 0.17], [-0.71, 0.18], [-0.8, 0.17]]) p.limb(sheet, [[-w, y + 0.02], [0, y + 0.05], [w, y]], [0.036, 0.04, 0.036]);
          });
          put(0.5, 0.07, S * 1.02, (p) => potted(p, 'orchid', 2, 'smile', 0.3));
          if (staffed) put(0.12, 0.14, 0.62, (p) => drawPerson(p, visitor(1, { child: true }), { ...STANCES.kneel, mood: 'puff' }), true);
        } else {
          // The spider plant has had its young
          shelf(x - 0.42, [other(2), other(9)]);
          put(0.3, 0.05, S * 1.06, (p) => p.at(0, 0, 1, (q) => potted(q, 'spider', 0, 'sleep', 0.6)));
          if (staffed) put(-0.36, 0.1, 0.98, (p) => drawPerson(p, nurse(0), { ...STANCES.hold, face: 1, hands: [[0.12, -0.54], [0.16, -0.6]], arms: [-1, -1], mood: 'shut', nod: 0.2 }, { ...cap, held: [null, (h) => {
            for (const k of [-2.4, -1.9, -1.57, -1.2, -0.7]) blade(h, greens[1], 0.02, -0.06, 0.2, 0.07, k, false);
            h.blob(pale, [[-0.1, -0.06], [0.12, -0.08], [0.14, 0.04], [0.04, 0.1], [-0.08, 0.06]]);
          }] }));
          else put(-0.36, 0.05, S * 0.96, (p) => potted(p, other(1), 2, 'ill', 0.7));
        }
        if (wrap(cell, 2) === 0) after.unshift(() => {
          // A curtain hangs between two wards
          if (!equipped) return;
          const drape = distinct(wall, [lerpColor(paint(4), pale, 0.35), pale], 40);
          pen.line(steel, 0.03, [x1 - 0.18, top + 0.12], [x1 + 0.18, top + 0.12]);
          pen.poly(drape, [[x1 - 0.12, top + 0.13], [x1 + 0.12, top + 0.13], [x1 + 0.1, floor - 0.5], [x1 + 0.15, floor - 0.06], [x1 - 0.14, floor - 0.06], [x1 - 0.09, floor - 0.5]]);
          for (const k of [-0.05, 0.03]) pen.line(deep(look, drape, 0.25), 0.014, [x1 + k, top + 0.16], [x1 + k * 1.3, floor - 0.1]);
        });
      }
      const tile = night ? toned(look, bg, 0.32) : lerpColor(lerpColor(base, ink, 0.16), colors[0], 0.08);
      pen.flat(tile, -halfX - 1, floor, halfX * 2 + 2, 0.31);
      pen.flat(lerpColor(tile, ink, 0.45), -halfX - 1, floor - 0.012, halfX * 2 + 2, 0.024);
      pen.flat(lerpColor(tile, ink, 0.45), -halfX - 1, floor + 0.24, halfX * 2 + 2, 0.07);
      for (const draw of after) draw();
    }
    ctx.restore();
  },
};
