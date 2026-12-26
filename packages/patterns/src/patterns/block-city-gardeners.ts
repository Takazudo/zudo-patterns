import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'blockSize', label: 'Block Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'gardens', label: 'Gardens', min: 0.5, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'gardeners', label: 'Gardeners', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── A roof is a square from -0.5 to 0.5 in u (to the lower right) and v (to the lower left), z goes up ─────────

const [HALF, RISE] = [1, 0.56];
const iso = (u: number, v: number, z = 0): Dot => [(u - v) * HALF, (u + v) * RISE - z];

/** A block in three tones: light from above, the left side in the colour itself, the right side in shadow */
function block(pen: Pen, color: string, u0: number, v0: number, u1: number, v1: number, z: number, high: number, top?: string, rim?: number) {
  const { look } = pen;
  pen.poly(color, [iso(u0, v1, z), iso(u1, v1, z), iso(u1, v1, z + high), iso(u0, v1, z + high)], rim);
  pen.poly(deep(look, color, 0.34), [iso(u1, v1, z), iso(u1, v0, z), iso(u1, v0, z + high), iso(u1, v1, z + high)], rim);
  pen.poly(top ?? light(look, color, 0.42), [iso(u0, v0, z + high), iso(u1, v0, z + high), iso(u1, v1, z + high), iso(u0, v1, z + high)], rim);
}

interface Soil {
  leaf: string;
  dark: string;
  earth: string;
  wood: string;
  gold: string;
  red: string;
  orange: string;
  pink: string;
  violet: string;
  water: string;
}

/** One plant that stands on (0, 0) */
type Crop = (pen: Pen, s: Soil) => void;
const tuft = (pen: Pen, tone: string, high: number, spread: number, n = 3, wide = 0.05) => {
  for (let k = 0; k < n; k++) pen.at(0, 0, 1, (p) => p.form(tone, leafPath(high, wide)), -Math.PI / 2 + (n > 1 ? (k / (n - 1) - 0.5) * spread : 0));
};
const CROPS = {
  pumpkin(pen, s) {
    pen.ball(s.orange, 0, -0.08, 0.115, 0.09);
    pen.ball(light(pen.look, s.orange, 0.14), 0, -0.08, 0.05, 0.088, 0, 0.011);
    pen.line(s.dark, 0.026, [0, -0.16], [0.02, -0.2]);
  },
  cabbage(pen, s) {
    for (const [x, y, r] of [[-0.06, -0.06, 0.07], [0.06, -0.06, 0.07], [0, -0.04, 0.075]]) pen.ball(s.dark, x, y, r);
    pen.ball(light(pen.look, s.leaf, 0.35), 0, -0.09, 0.07, 0.065);
    pen.curve(s.leaf, 0.012, [[-0.03, -0.05], [0, -0.11], [0.035, -0.05]]);
  },
  corn(pen, s) {
    pen.line(s.dark, 0.026, [0, 0], [0, -0.42]);
    for (const [y, t] of [[-0.12, -0.5], [-0.2, -2.6], [-0.3, -0.7]]) pen.at(0, y, 1, (p) => p.form(s.leaf, leafPath(0.17, 0.05)), t);
    pen.ball(s.gold, 0.02, -0.33, 0.04, 0.085);
  },
  sunflower(pen, s) {
    pen.line(s.dark, 0.026, [0, 0], [0, -0.4]);
    pen.at(0, -0.16, 1, (p) => p.form(s.leaf, leafPath(0.15, 0.08)), -0.4);
    pen.at(0, -0.45, 1, (p) => p.form(s.gold, starPath(10, 0.125, 0.08)));
    pen.disc(s.earth, 0, -0.45, 0.05);
  },
  tomato(pen, s) {
    pen.line(s.wood, 0.02, [0, 0], [0, -0.36]);
    pen.blob(s.dark, [[-0.08, -0.06], [-0.09, -0.24], [0, -0.36], [0.09, -0.24], [0.08, -0.06]]);
    for (const [x, y] of [[-0.04, -0.12], [0.045, -0.17], [-0.03, -0.25], [0.035, -0.08]]) pen.ball(s.red, x, y, 0.035, 0.035, 0, 0.008);
  },
  carrot(pen, s) {
    pen.ball(s.orange, 0, -0.01, 0.045, 0.03);
    tuft(pen, s.leaf, 0.2, 1.1, 3, 0.05);
  },
  beet(pen, s) {
    tuft(pen, s.dark, 0.2, 1.3, 3, 0.09);
    pen.ball(s.violet, 0, -0.03, 0.068, 0.058);
  },
  strawberry(pen, s) {
    pen.blob(s.leaf, [[-0.12, -0.01], [-0.08, -0.11], [0.02, -0.13], [0.12, -0.06], [0.1, 0.01]]);
    for (const [x, y] of [[-0.06, -0.02], [0.05, -0.04], [0, -0.08]]) pen.poly(s.red, [[x - 0.032, y - 0.02], [x + 0.032, y - 0.02], [x, y + 0.035]], 0.008);
    pen.disc(pen.look.pale, 0.075, -0.09, 0.018);
  },
  leek(pen, s) {
    pen.box(pen.look.pale, -0.022, -0.12, 0.044, 0.12, 0.01);
    pen.at(0, -0.1, 1, (p) => tuft(p, s.dark, 0.25, 0.9, 3, 0.05));
  },
  tulip(pen, s) {
    pen.line(s.dark, 0.02, [0, 0], [0, -0.17]);
    pen.poly(s.pink, [[-0.045, -0.15], [-0.055, -0.25], [-0.02, -0.21], [0, -0.26], [0.02, -0.21], [0.055, -0.25], [0.045, -0.15]]);
  },
} satisfies Record<string, Crop>;
type CropName = keyof typeof CROPS;

/** A raised bed with rows of one crop */
function bed(pen: Pen, s: Soil, crop: CropName, u0: number, v0: number, u1: number, v1: number, rows: number, count: number) {
  block(pen, s.wood, u0, v0, u1, v1, 0, 0.09, s.earth);
  for (let j = 0; j < rows; j++) for (let i = 0; i < count; i++) {
    const [x, y] = iso(mix(u0, u1, (i + 0.5) / count), mix(v0, v1, (j + 0.5) / rows), 0.09);
    // Crops of a few pixels need no rim
    pen.at(x, y, 1, (p) => CROPS[crop](p, s), 0, false, pen.pixel < 36 ? 0 : pen.rim);
  }
}

function tree(pen: Pen, s: Soil, fruit: string | null, size: number, tone = s.leaf) {
  pen.at(0, 0, size, (p) => {
    p.limb(s.wood, [[0, 0], [0.01, -0.3], [0, -0.5]], [0.045, 0.035, 0.03]);
    p.blob(tone, [[-0.3, -0.5], [-0.34, -0.74], [-0.16, -0.96], [0.08, -1.0], [0.3, -0.84], [0.34, -0.6], [0.2, -0.44], [-0.1, -0.42]]);
    p.blob(light(p.look, tone, 0.2), [[-0.2, -0.72], [-0.12, -0.9], [0.06, -0.92], [0.06, -0.76], [-0.08, -0.66]], 0);
    if (fruit) for (const [x, y] of [[-0.2, -0.6], [0, -0.55], [0.2, -0.64], [0.12, -0.84], [-0.1, -0.82], [0.02, -0.7]]) p.ball(fruit, x, y, 0.05, 0.05, 0, 0.01);
  });
}

function cow(pen: Pen) {
  const { look } = pen;
  const beast = beastOf(look, 'cow');
  for (const x of [-0.24, -0.14, 0.1, 0.2]) {
    pen.limb(beast.fur, [[x, -0.24], [x, -0.03]], [0.045, 0.034]);
    pen.box(look.ink, x - 0.04, -0.04, 0.08, 0.045, 0.01);
  }
  const body = (c: Ctx) => traceSmooth(c, [[-0.36, -0.5], [-0.1, -0.54], [0.24, -0.54], [0.32, -0.38], [0.24, -0.2], [-0.1, -0.17], [-0.3, -0.2], [-0.38, -0.36]]);
  pen.limb(beast.fur, [[-0.36, -0.46], [-0.46, -0.34], [-0.44, -0.18]], [0.018, 0.014, 0.024]);
  pen.form(beast.fur, body);
  pen.clip(body, () => {
    pen.disc(beast.mark, -0.2, -0.45, 0.12, 0.1);
    pen.disc(beast.mark, 0.1, -0.3, 0.1, 0.08);
    pen.disc(beast.warm, -0.12, -0.17, 0.09, 0.05);
  });
  pen.at(0.36, -0.58, 0.145, (p) => drawBeast(p, beast, 'laugh', 1), 0, false, 0.1);
}

const hen = (pen: Pen, s: Soil) => {
  pen.line(s.gold, 0.018, [0, 0], [0, -0.07]);
  pen.blob(pen.look.pale, [[-0.14, -0.2], [-0.05, -0.13], [0.05, -0.24], [0.1, -0.24], [0.11, -0.12], [0.02, -0.05], [-0.09, -0.07]]);
  pen.disc(s.red, 0.075, -0.265, 0.03, 0.022);
  pen.poly(s.gold, [[0.11, -0.22], [0.15, -0.2], [0.11, -0.185]], 0.006);
  pen.disc(pen.look.ink, 0.075, -0.215, 0.011);
};
const duck = (pen: Pen, s: Soil) => {
  pen.blob(pen.look.pale, [[-0.12, -0.09], [-0.02, -0.06], [0.03, -0.15], [0.09, -0.16], [0.1, -0.07], [0.04, 0.01], [-0.08, 0.0]]);
  pen.poly(s.orange, [[0.1, -0.14], [0.16, -0.115], [0.1, -0.1]], 0.006);
  pen.disc(pen.look.ink, 0.065, -0.13, 0.011);
};
const bee = (pen: Pen, s: Soil) => {
  for (const x of [-0.018, 0.022]) pen.ball(pen.look.pale, x, -0.045, 0.02, 0.032, 0, 0.007);
  pen.ball(s.gold, 0, 0, 0.05, 0.034, 0, 0.009);
  for (const x of [-0.015, 0.015]) pen.line(pen.look.ink, 0.014, [x, -0.027], [x, 0.027]);
};

const can = (tone: string) => (pen: Pen) => {
  pen.stroke(tone, 0.022, (c) => c.arc(-0.09, 0.02, 0.055, Math.PI * 0.4, Math.PI * 1.6));
  pen.poly(tone, [[0.05, 0.02], [0.17, -0.06], [0.19, -0.03], [0.07, 0.08]]);
  pen.poly(tone, [[-0.09, -0.04], [0.07, -0.04], [0.08, 0.11], [-0.1, 0.11]]);
};
const spade = (wood: string, metal: string) => (pen: Pen) => {
  pen.line(wood, 0.026, [0.02, -0.14], [-0.02, 0.34]);
  pen.poly(metal, [[-0.075, 0.32], [0.04, 0.33], [0.03, 0.46], [-0.025, 0.5], [-0.07, 0.45]]);
};

interface Roof {
  s: Soil;
  look: Look;
  cloths: readonly string[];
  /** Colour of the house */
  tone: string;
  metal: string;
  a: number;
  /** Somebody at (u, v). A gardener, unless `kind` or `as` says otherwise */
  folk: (k: number, u: number, v: number, stance: Stance, more?: Partial<Pose>, extra?: Extras, mirror?: boolean, change?: Partial<Wear>, kind?: Kind) => void;
  /** Drawn after all blocks */
  later: (draw: (pen: Pen) => void) => void;
}
const at = (pen: Pen, u: number, v: number, draw: (pen: Pen) => void, size = 1, mirror = false) => pen.at(...iso(u, v), size, draw, 0, mirror);

const GARDENS: readonly ((pen: Pen, r: Roof) => void)[] = [
  (pen, { s, folk }) => { // Pumpkins let themselves down
    bed(pen, s, 'pumpkin', -0.4, -0.42, 0.42, 0.04, 2, 3);
    folk(1, -0.12, 0.3, 'kneel', { mood: 'laugh' });
    for (const [u, long] of [[-0.2, 0.5], [0.12, 0.3], [0.38, 0.62]]) {
      const [x, y] = iso(u, 0.47);
      pen.curve(s.dark, 0.026, [[x, y - 0.04], [x - 0.04, y + 0.03], [x - 0.02, y + long * 0.5], [x - 0.04, y + long]]);
      for (const [k, t] of [[0.3, 0.3], [0.7, 2.8]]) pen.at(x - 0.03, y + long * k, 1, (p) => p.form(s.leaf, leafPath(0.12, 0.09)), t);
      pen.at(x - 0.04, y + long + 0.16, 1, (p) => CROPS.pumpkin(p, s));
    }
  },
  (pen, { s, folk, later, metal, look }) => { // The neighbour below gets it as well
    bed(pen, s, 'tulip', -0.42, -0.42, 0.1, 0.0, 2, 4);
    at(pen, 0.3, -0.26, (p) => tree(p, s, null, 0.66, s.dark));
    folk(1, 0.12, 0.28, 'show', { hands: [[0.2, -0.66], [0.26, -0.68]], mood: 'smile' }, { held: [null, can(metal)] }, false);
    later((p) => {
      const [x, y] = iso(0.12, 0.28);
      for (let k = 0; k < 3; k++) p.curve(lerpColor(s.water, look.pale, 0.35), 0.022, [[x + 0.3, y - 0.42 + k * 0.012], [x + 0.42 + k * 0.045, y - 0.3], [x + 0.46 + k * 0.065, y + 0.55]]);
      for (const [dx, dy] of [[0.4, 0.62], [0.54, 0.58], [0.64, 0.66], [0.47, 0.7]]) p.disc(lerpColor(s.water, look.pale, 0.35), x + dx, y + dy, 0.024, 0.032);
    });
  },
  (pen, { s, folk, look }) => { // The best view in town
    at(pen, -0.36, -0.36, (p) => tree(p, s, null, 0.7));
    for (let k = 0; k < 5; k++) at(pen, -0.4 + k * 0.17, 0.42, (p) => tuft(p, s.dark, 0.14, 1.2, 3, 0.03));
    at(pen, 0.05, 0.05, cow, 1.18);
    folk(1, -0.24, 0.32, 'sit', { hip: [0, -0.16], neck: [0.02, -0.48], feet: [[0.14, -0.01], [0.16, 0]], hands: [[0.18, -0.2], [0.22, -0.24]], mood: 'shut' }, { held: [null, (p) => p.poly(look.pale, [[-0.03, -0.08], [0.05, -0.08], [0.04, 0.03], [-0.02, 0.03]])] });
  },
  (pen, { s, folk, look, metal }) => { // A house of glass
    block(pen, metal, -0.4, -0.4, 0.4, 0.16, 0, 0.06, s.earth);
    for (const [u, v] of [[-0.24, -0.26], [0.02, -0.26], [0.26, -0.26], [-0.24, 0], [0.04, 0]]) at(pen, u, v, (p) => CROPS.tomato(p, s), 1.15);
    folk(1, 0.24, -0.02, 'hold', { mood: 'smile' });
    const glass = lerpColor(s.water, look.pale, 0.55);
    const [z, ridge] = [0.52, 0.82];
    const wall = (points: Dot[], alpha: string) => {
      pen.facet(glass + alpha, ...points);
      pen.line(look.pale, 0.03, ...points, points[0]);
    };
    wall([iso(-0.4, 0.16, 0.06), iso(0.4, 0.16, 0.06), iso(0.4, 0.16, z), iso(-0.4, 0.16, z)], '4d');
    wall([iso(0.4, 0.16, 0.06), iso(0.4, -0.4, 0.06), iso(0.4, -0.4, z), iso(0.4, -0.12, ridge), iso(0.4, 0.16, z)], '33');
    wall([iso(-0.4, 0.16, z), iso(0.4, 0.16, z), iso(0.4, -0.12, ridge), iso(-0.4, -0.12, ridge)], '73');
    for (const u of [-0.14, 0.14]) pen.line(look.pale, 0.02, iso(u, 0.16, 0.06), iso(u, 0.16, z), iso(u, -0.12, ridge));
    at(pen, -0.2, 0.36, (p) => hen(p, s));
  },
  (pen, { s, folk, look, cloths }) => { // Pond with a view
    pen.poly(look.pale, [iso(-0.4, -0.4), iso(0.4, -0.4), iso(0.4, 0.24), iso(-0.4, 0.24)]);
    pen.poly(s.water, [iso(-0.34, -0.34), iso(0.34, -0.34), iso(0.34, 0.18), iso(-0.34, 0.18)]);
    pen.facet(deep(look, s.water, 0.2), iso(-0.34, -0.34), iso(0.34, -0.34), iso(0.34, -0.26), iso(-0.34, -0.26));
    for (const [u, v] of [[-0.2, -0.1], [0.24, 0.06]]) at(pen, u, v, (p) => {
      p.ball(s.leaf, 0, 0, 0.1, 0.05);
      p.poly(s.pink, [[-0.05, -0.01], [-0.04, -0.08], [0, -0.05], [0.04, -0.08], [0.05, -0.01]], 0.008);
    });
    at(pen, 0.0, -0.06, (p) => duck(p, s), 1.15);
    at(pen, 0.18, -0.2, (p) => duck(p, s), 0.8);
    folk(1, -0.3, 0.38, 'sit', { hip: [0, -0.14], neck: [0, -0.46], feet: [[0.2, -0.02], [0.24, 0]], hands: [[0.16, -0.36], [0.2, -0.38]] }, { held: [null, (p) => {
      p.line(s.wood, 0.018, [-0.06, 0.04], [0.42, -0.24]);
      p.line(look.ink, 0.009, [0.42, -0.24], [0.44, 0.12]);
    }] });
    at(pen, 0.42, 0.42, (p) => {
      p.line(s.wood, 0.02, [0, 0], [0, -0.5]);
      for (let k = 0; k < 4; k++) p.poly(k % 2 ? look.pale : cloths[0], [[0, -0.62], [-0.24 + k * 0.12, -0.44], [-0.12 + k * 0.12, -0.44]], 0.008);
    });
  },
  (pen, { s, folk }) => { // Apples
    at(pen, -0.12, -0.16, (p) => tree(p, s, s.red, 1.06));
    at(pen, 0.26, 0.02, (p) => {
      for (const x of [-0.07, 0.07]) p.line(s.wood, 0.028, [x, 0.02], [x * 0.7 - 0.14, -0.72]);
      for (let k = 1; k < 6; k++) p.line(s.wood, 0.022, [-0.065 - k * 0.022, -k * 0.115], [0.055 - k * 0.028, -k * 0.115]);
    });
    folk(1, 0.12, -0.12, 'climb', { mood: 'smile' }, {}, true);
    at(pen, 0.02, 0.34, (p) => {
      p.poly(s.wood, [[-0.13, -0.14], [0.13, -0.14], [0.09, 0.02], [-0.09, 0.02]]);
      for (const [x, y] of [[-0.07, -0.16], [0.02, -0.18], [0.08, -0.15]]) p.ball(s.red, x, y, 0.045, 0.045, 0, 0.01);
    });
    at(pen, 0.36, 0.3, (p) => hen(p, s), 1, true);
  },
  (pen, { s, folk, look }) => { // The bees have a tower of their own
    const [w, high] = [0.2, 1.06];
    for (let k = 0; k < 4; k++) block(pen, k % 2 ? light(look, s.gold, 0.35) : s.gold, -0.22 - w, -0.22 - w, -0.22 + w, -0.22 + w, k * (high / 4), high / 4);
    for (let k = 0; k < 4; k++) for (const side of [0, 1]) for (const t of [-0.1, 0.1]) {
      const [x, y] = side ? iso(-0.22 + w, -0.22 + t, k * (high / 4) + 0.13) : iso(-0.22 + t, -0.22 + w, k * (high / 4) + 0.13);
      pen.disc(look.ink, x, y, 0.032, 0.036);
    }
    for (const [x, y] of [[0.34, -0.5], [0.5, -0.86], [0.24, -1.1], [-0.52, -0.72], [-0.36, -1.16], [0.44, -0.24], [0.1, -1.42]]) pen.at(x, y, 1, (p) => bee(p, s));
    for (const [u, v] of [[0.36, -0.36], [0.4, -0.12], [-0.3, 0.38]]) at(pen, u, v, (p) => CROPS.tulip(p, s), 1.1);
    folk(1, 0.18, 0.24, 'show', { mood: 'smile', face: 0, hands: [[-0.2, -0.56], [0.2, -0.56]], arms: [1, -1] }, { head: (h) => {
      h.ball(look.pale, 0, -0.7, 1.5, 0.4);
      h.ball(look.pale, 0, -0.95, 0.75, 0.5);
      h.form(look.pale + '55', (c) => traceSmooth(c, [[-1.3, -0.6], [1.3, -0.6], [1.15, 1.0], [0, 1.3], [-1.15, 1.0]]), 0.05, look.ink);
    } }, false, { top: look.pale, low: look.pale, cloth: 0, legs: 'trousers' });
  },
  (pen, { s, folk, look, metal, tone }) => { // A lift that brings only earth
    const mast = (u: number, v: number) => pen.line(metal, 0.04, iso(u, v), iso(u, v, 1.2));
    mast(-0.42, -0.42);
    mast(-0.02, -0.42);
    block(pen, distinct(tone, [s.red, s.gold], 60), -0.4, -0.4, -0.04, -0.06, 0.34, 0.34, s.earth);
    pen.ball(s.earth, ...iso(-0.22, -0.23, 0.74), 0.24, 0.13);
    mast(-0.42, -0.04);
    mast(-0.02, -0.04);
    pen.poly(s.red, [iso(-0.44, -0.44, 1.2), iso(0, -0.44, 1.2), iso(0, 0, 1.2), iso(-0.44, 0, 1.2)]);
    pen.line(look.ink, 0.018, iso(-0.22, -0.22, 1.2), iso(-0.22, -0.22, 0.86));
    at(pen, 0.32, -0.2, (p) => {
      p.poly(s.earth, [[-0.24, 0.04], [-0.12, -0.14], [0, -0.2], [0.14, -0.1], [0.24, 0.04]]);
    });
    folk(1, 0.0, 0.3, 'show', { hands: [[0.12, -0.44], [0.16, -0.6]], mood: 'puff' }, { held: [null, spade(s.wood, metal)] });
  },
  (pen, { s, folk }) => { // Corn, and someone in it
    bed(pen, s, 'corn', -0.42, -0.42, 0.42, 0.14, 3, 4);
    folk(1, 0.0, 0.34, 'walk', { mood: 'laugh', hands: [[0.12, -0.56], [0.17, -0.58]] }, { held: [null, (p) => {
      p.poly(s.wood, [[-0.12, -0.02], [0.12, -0.02], [0.09, 0.12], [-0.09, 0.12]]);
      for (const x of [-0.06, 0.02, 0.08]) p.ball(s.gold, x, -0.05, 0.032, 0.06);
    }] });
  },
  (pen, { s, folk }) => { // One cabbage for each and one for the rabbit
    bed(pen, s, 'cabbage', -0.42, -0.42, 0.42, 0.02, 2, 4);
    folk(1, -0.26, 0.26, 'run', { mood: 'laugh', hands: [[0.12, -0.52], [0.16, -0.54]] }, { held: [null, (p) => p.at(0.04, 0.04, 1.25, (q) => CROPS.cabbage(q, s))] }, true, {}, 'rabbit');
    folk(2, 0.3, 0.16, 'point', { mood: 'open' }, {}, true);
  },
  (pen, { s, folk, look, cloths }) => { // Sunflowers, grandmother and a deck chair
    bed(pen, s, 'sunflower', -0.44, -0.44, 0.44, -0.18, 1, 5);
    at(pen, -0.02, 0.22, (p) => {
      for (const [a, b] of [[[-0.3, 0.02], [0.12, -0.24]], [[-0.02, 0.02], [-0.3, -0.42]]] as [Dot, Dot][]) p.line(s.wood, 0.036, a, b);
      p.limb(cloths[0], [[-0.3, -0.42], [-0.12, -0.14], [0.14, -0.2]], [0.05, 0.05, 0.05]);
    });
    folk(1, -0.05, 0.19, 'sit', { hip: [0.02, -0.2], neck: [-0.17, -0.44], feet: [[0.34, -0.08], [0.38, -0.06]], hands: [[0.08, -0.34], [0.1, -0.32]], mood: 'sleep', nod: -0.1 }, {}, false, { hair: lerpColor(look.ink, look.pale, 0.82), style: 2, legs: 'gown', cloth: 2 });
    at(pen, 0.36, 0.3, (p) => {
      p.ball(s.orange, 0, -0.08, 0.13, 0.08);
      p.at(0.11, -0.12, 0.065, (q) => drawBeast(q, beastOf(look, 'cat'), 'sleep', 0), 0, false, 0.14);
    });
  },
  (pen, { s, folk }) => { // It would not come out
    bed(pen, s, 'carrot', -0.42, -0.42, 0.42, -0.12, 2, 5);
    const [x, y] = iso(0.18, 0.1);
    pen.disc(s.earth, x, y + 0.01, 0.2, 0.09);
    pen.at(x, y, 1, (p) => {
      p.poly(s.orange, [[-0.15, -0.3], [0.15, -0.3], [0.1, 0.03], [-0.1, 0.03]]);
      for (const k of [-0.06, -0.17]) p.line(deep(p.look, s.orange, 0.3), 0.014, [-0.07, k], [0.02, k + 0.01]);
      p.at(0, -0.29, 1, (q) => tuft(q, s.leaf, 0.36, 1.5, 5, 0.09));
    });
    folk(1, -0.12, 0.34, 'show', { hip: [-0.1, -0.42], neck: [-0.18, -0.72], hands: [[0.2, -0.62], [0.24, -0.66]], feet: [[0.02, 0], [0.12, 0]], mood: 'puff' });
    folk(2, -0.36, 0.5, 'show', { hip: [-0.1, -0.42], neck: [-0.18, -0.72], hands: [[0.14, -0.56], [0.18, -0.5]], feet: [[0.02, 0], [0.12, 0]], mood: 'open' }, {}, false, {}, 'mouse');
  },
  (pen, { s, folk, look, cloths }) => { // Lunch among the strawberries
    bed(pen, s, 'strawberry', -0.44, -0.44, 0.0, 0.42, 4, 2);
    const cloth: Dot[] = [iso(0.06, -0.36), iso(0.44, -0.36), iso(0.44, 0.2), iso(0.06, 0.2)];
    pen.poly(cloths[1 % cloths.length], cloth);
    for (const t of [-0.22, -0.02, 0.12]) pen.line(look.pale, 0.03, iso(0.07, t), iso(0.43, t));
    pen.line(look.pale, 0.03, iso(0.25, -0.35), iso(0.25, 0.19));
    at(pen, 0.2, 0.02, (p) => {
      p.ball(look.pale, 0, 0, 0.12, 0.05);
      p.ball(s.pink, 0, -0.05, 0.09, 0.05);
    });
    folk(1, 0.32, -0.28, 'sit', { hip: [0, -0.1], neck: [0, -0.42], face: 0, hands: [[-0.14, -0.2], [0.18, -0.36]], feet: [[-0.16, 0], [0.16, 0]], arms: [1, -1], mood: 'laugh' });
    folk(2, 0.3, 0.36, 'sit', { hip: [0, -0.1], neck: [0, -0.42], face: -1, hands: [[-0.16, -0.24], [-0.18, -0.3]], arms: [1, 1], feet: [[-0.24, 0], [-0.26, 0]], legs: [1, 1], mood: 'smile' });
  },
  (pen, { s, folk, look, cloths }) => { // Leeks below the washing
    bed(pen, s, 'leek', -0.42, -0.42, 0.42, -0.1, 2, 5);
    const [l, r] = [iso(-0.42, 0.36), iso(0.42, 0.02)];
    for (const [x, y] of [l, r]) pen.line(s.wood, 0.03, [x, y], [x, y - 0.8]);
    pen.curve(look.ink, 0.012, [[l[0], l[1] - 0.76], [(l[0] + r[0]) / 2, (l[1] + r[1]) / 2 - 0.68], [r[0], r[1] - 0.76]]);
    for (let k = 0; k < 4; k++) {
      const t = 0.16 + k * 0.22;
      const [x, y] = [mix(l[0], r[0], t), mix(l[1], r[1], t) - 0.7];
      const c = cloths[k % cloths.length];
      if (k % 2) pen.poly(c, [[x - 0.1, y], [x + 0.1, y], [x + 0.1, y + 0.26], [x - 0.1, y + 0.26]]);
      else pen.poly(c, [[x - 0.13, y], [x + 0.13, y], [x + 0.13, y + 0.09], [x + 0.08, y + 0.08], [x + 0.08, y + 0.25], [x - 0.08, y + 0.25], [x - 0.08, y + 0.08], [x - 0.13, y + 0.09]]);
    }
    folk(1, 0.12, 0.34, 'carry', { mood: 'shut' });
  },
  (pen, { s, folk }) => { // A tent of beans
    for (const [u, v] of [[-0.3, -0.38], [0.14, -0.38], [-0.38, 0.02], [0.1, 0.06]]) {
      const [x, y] = iso(u, v);
      const [tx, ty] = iso(-0.12, -0.18, 0.98);
      pen.line(s.wood, 0.026, [x, y], [tx, ty]);
      for (let k = 1; k < 6; k++) pen.at(mix(x, tx, k / 6.4), mix(y, ty, k / 6.4), 1, (p) => {
        p.form(k % 2 ? s.leaf : s.dark, leafPath(0.17, 0.12));
        p.form(k % 2 ? s.dark : s.leaf, leafPath(-0.15, 0.11));
        if (k % 2) p.ball(s.red, 0.03, 0.04, 0.03, 0.03, 0, 0.008);
      }, k * 0.7);
    }
    folk(1, -0.08, 0.02, 'sit', { hip: [0, -0.1], neck: [0, -0.42], face: 0, hands: [[-0.1, -0.2], [0.1, -0.2]], arms: [1, -1], feet: [[-0.14, 0], [0.14, 0]], mood: 'laugh' }, {}, false, { child: true });
    bed(pen, s, 'beet', 0.2, -0.42, 0.44, 0.42, 4, 1);
  },
  (pen, { s, folk, metal }) => { // Everything here is a cube
    for (const [u, v, w, k] of [[-0.24, -0.26, 0.17, 0], [0.28, -0.26, 0.14, 1]]) {
      at(pen, u, v, (p) => p.line(s.wood, 0.05, [0, 0], [0, -0.3]));
      block(pen, k ? s.dark : s.leaf, u - w, v - w, u + w, v + w, 0.28, 0.4);
      if (!k) block(pen, s.leaf, u - w * 0.6, v - w * 0.6, u + w * 0.6, v + w * 0.6, 0.72, 0.24);
    }
    folk(1, 0.12, 0.2, 'point', { hands: [[0.18, -0.92], [0.24, -0.96]], arms: [-1, -1], mood: 'shut' }, { held: [null, (p) => {
      for (const t of [-0.26, 0.26]) p.at(0, 0, 1, (q) => q.poly(metal, [[0, -0.02], [0.26, -0.012], [0.26, 0.012], [0, 0.02]], 0.009), -0.9 + t);
      p.ball(s.red, -0.01, 0.01, 0.035);
    }] }, true);
    at(pen, -0.3, 0.38, (p) => p.poly(s.leaf, [[-0.14, 0.04], [-0.05, -0.08], [0.06, -0.06], [0.14, 0.04]]));
  },
];

// scheme-mode: semantic — houses from the foregrounds, crops from the hues they need, streets from bg
export const blockCityGardeners: PatternGenerator = {
  name: 'block-city-gardeners',
  displayName: 'Block City Gardeners',
  description:
    'On the roofs of the block towers everyone gardens: a man waters the neighbour below, a cow has the best view, pumpkins hang down the wall, the bees have a tower of their own, and one lift brings nothing but earth.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const B = getParam(options, paramDefs, 'blockSize');
    const gardens = getParam(options, paramDefs, 'gardens');
    const gardeners = getParam(options, paramDefs, 'gardeners');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const stage = stageOf(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.215 * B, 38, 0.014);
    const { pen, halfX, halfY } = stage;
    const [slideX, slideY, firstTale, taleStep, firstHue] = rolls(forkRand(rand), 5);
    const roofAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    const colors = single ? [0.4, 0.54, 0.7].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const houses = colors.map((color) => toned(look, color, night ? 0.5 : 0.62));
    const cloths = colors.map((color) => toned(look, color, 0.6));
    const green = near(look, 130, 0.5);
    const s: Soil = {
      leaf: single ? toned(look, colors[0], 0.5) : green,
      dark: single ? toned(look, colors[0], 0.36) : deep(look, green, 0.28),
      earth: single ? toned(look, colors[0], 0.26) : deep(look, near(look, 24, 0.36), 0.12),
      wood: single ? toned(look, colors[0], 0.62) : near(look, 30, 0.56),
      gold: near(look, 46, 0.76),
      red: near(look, 4, 0.52),
      orange: near(look, 24, 0.64),
      pink: near(look, 345, 0.68),
      violet: near(look, 310, 0.42),
      water: near(look, 200, 0.6),
    };
    const metal = lerpColor(ink, pale, 0.72);
    const lawn = lerpColor(lerpColor(s.leaf, pale, 0.52), near(look, 80, 0.75), 0.25);
    const [offX, offY] = [(slideX - 0.5) * 2, (slideY - 0.5) * 1.1];
    const TALES = GARDENS.length;
    const stride = pick([3, 5, 7, 11, 13], taleStep);
    const PITCH = 1.17;
    const DEPTH = 1.6;
    const edge = 0.5;

    pen.flat(night ? toned(look, bg, 0.05) : lerpColor(ink, bg, 0.24), -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    /** Every second row is higher, in both directions */
    const level = (i: number, j: number) => (wrap(i, 2) + wrap(j, 2)) * 0.4 + roofAt(i, j, 3)() * 0.22;
    const lasts: (() => void)[] = [];
    const steps = Math.ceil((halfY + 2.4) / (RISE * PITCH)) + 1;
    const wide = Math.ceil((halfX + 1.4) / (HALF * PITCH)) + 1;
    for (let sum = -steps - 1; sum <= steps; sum++) for (let diff = -wide; diff <= wide; diff++) {
      if ((sum + diff) & 1) continue;
      const [i, j] = [(sum + diff) / 2, (sum - diff) / 2];
      const high = level(i, j);
      const [cx, y] = [diff * HALF * PITCH + offX, sum * RISE * PITCH + offY];
      const cy = y - high;
      if (Math.abs(cx) > halfX + 1.02 || cy - 1.5 > halfY || cy + 1.6 < -halfY) continue;
      const [garden, sill, flags, a] = rolls(roofAt(i, j), 4);
      const cell = i + j * 6;
      const tale = wrap(cell * stride + Math.floor(firstTale * TALES), TALES);
      const tone = houses[wrap(i * 2 + j * 3 + Math.floor(firstHue * 9), houses.length)];
      const planted = garden * 0.999 < gardens;

      pen.at(cx, cy, 1, (p) => {
        block(p, tone, -edge, -edge, edge, edge, -DEPTH, DEPTH, light(look, tone, 0.45));
        // Windows with a light in some of them, a shutter or a flower box
        const pane = p.pixel < 36 ? 0 : 0.012;
        for (const side of [0, 1]) for (let floor = 0; floor < 2; floor++) for (const t of [-0.24, 0.24]) {
          const z = -0.52 - floor * 0.5;
          const on = wrap(Math.floor(sill * 97) + floor * 5 + side * 3 + (t > 0 ? 7 : 0), 5);
          const spot = (d: number, up: number) => (side ? iso(edge, t + d, z + up) : iso(t + d, edge, z + up));
          p.poly(on < 2 ? lerpColor(s.gold, pale, 0.4) : deep(look, tone, 0.66), [spot(-0.1, 0), spot(0.1, 0), spot(0.1, 0.26), spot(-0.1, 0.26)], pane);
          if (p.pixel > 44) {
            p.line(light(look, tone, 0.6), 0.018, spot(0, 0), spot(0, 0.26));
            if (on === 4) {
              p.line(s.wood, 0.06, spot(-0.12, -0.04), spot(0.12, -0.04));
              for (const d of [-0.08, 0, 0.08]) p.disc(d ? s.red : s.pink, spot(d, 0)[0], spot(d, 0.02)[1], 0.036);
            }
          }
        }
        // The roof: a low wall around the grass
        const inner = 0.445;
        p.poly(planted || tale === 2 ? lawn : lerpColor(light(look, tone, 0.45), pale, 0.3), [iso(-inner, -inner), iso(inner, -inner), iso(inner, inner), iso(-inner, inner)], 0.012);
        for (let k = 0; k < 5 && p.pixel > 44; k++) {
          const [u, v] = [wrap(a * 5 + k * 0.37, 1) * 0.8 - 0.4, wrap(a * 9 + k * 0.61, 1) * 0.8 - 0.4];
          p.line(lerpColor(lawn, s.dark, 0.35), 0.016, iso(u, v), [iso(u, v)[0], iso(u, v)[1] - 0.05]);
        }
        const roof: Roof = {
          s,
          look,
          cloths,
          tone,
          metal,
          a,
          folk: (k, u, v, stance, more = {}, extra = {}, mirror = false, change = {}, kind) => {
            if (roofAt(i, j, k)() * 0.999 >= gardeners) return;
            const own = wearAt(i, j, k);
            const wear = kind ? dressed(look, own, lawn, kind, cloths) : castOf(look, own, lawn, cloths, 0.22, ['bear', 'mouse', 'frog', 'fox', 'hedgehog']);
            const person: Wear = { ...wear, hat: wear.beast || k > 1 ? wear.hat : pick(['straw', 'none', 'scarf', 'straw', 'cap'] as const, a), hatColor: a < 0.7 ? distinct(wear.hair, [s.gold, wear.hatColor], 70) : wear.hatColor, ...(change.style === undefined ? {} : { hat: 'none' as const }), ...change };
            p.at(...iso(u, v), 0.72, (q) => drawPerson(q, person, { ...STANCES[stance], ...more }, extra), 0, mirror);
          },
          later: (draw) => lasts.push(() => pen.at(cx, cy, 1, draw)),
        };
        // Only the wall reaches into the picture
        if (cy + 0.64 < -halfY && tale !== 0 && tale !== 1) return;
        if (planted) GARDENS[tale](p, roof);
        else {
          // Not yet: a water tank or a crate with young trees
          if (sill < 0.5) {
            for (const x of [-0.14, 0.14]) p.line(s.wood, 0.05, [x, 0.02], [x, -0.24]);
            p.box(s.wood, -0.24, -0.6, 0.48, 0.38, 0.03);
            for (const x of [-0.12, 0, 0.12]) p.line(deep(look, s.wood, 0.3), 0.014, [x, -0.58], [x, -0.24]);
            p.poly(tone, [[-0.29, -0.58], [0.29, -0.58], [0, -0.82]]);
          } else {
            block(p, s.wood, -0.2, -0.2, 0.2, 0.2, 0, 0.2, s.earth);
            for (const [u, v] of [[-0.1, -0.1], [0.1, 0], [-0.06, 0.12]]) p.at(...iso(u, v, 0.2), 0.42, (q) => tree(q, s, null, 1));
          }
          roof.folk(1, 0.02, 0.34, 'think');
        }
        // Up to the neighbour behind
        const behind = level(i - 1, j) - high;
        if (behind > 0.22 && flags < 0.7) {
          const [tx, ty] = iso(-edge - (PITCH - 1), 0.18, behind + 0.12);
          const [fx, fy] = iso(-edge + 0.1, 0.18);
          for (const d of [-0.07, 0.07]) p.line(s.wood, 0.03, [fx + d, fy - d * 0.5], [tx + d, ty - d * 0.5]);
          for (let k = 1; k < 6; k++) p.line(s.wood, 0.024, [mix(fx, tx, k / 6) - 0.07, mix(fy, ty, k / 6) + 0.035], [mix(fx, tx, k / 6) + 0.07, mix(fy, ty, k / 6) - 0.035]);
        }
      });
      // A line of flags to the neighbour on the right
      if (flags > 0.76) lasts.push(() => {
        const [x0, y0] = [cx + 0.98, cy - 0.02];
        const [x1, y1] = [cx + 2 * HALF * PITCH - 0.98, y - level(i + 1, j - 1) - 0.02];
        const from: Dot = [x0 - 0.2, y0 - 0.5];
        const to: Dot = [x1 + 0.2, y1 - 0.5];
        for (const [a0, a1] of [[[x0 - 0.2, y0], from], [[x1 + 0.2, y1], to]] as [Dot, Dot][]) pen.line(s.wood, 0.03, a0, a1);
        const sag = (t: number): Dot => [mix(from[0], to[0], t), mix(from[1], to[1], t) + Math.sin(t * Math.PI) * 0.14];
        pen.curve(ink, 0.014, [0, 0.25, 0.5, 0.75, 1].map(sag));
        for (let k = 0; k < 5; k++) {
          const [fx, fy] = sag(0.12 + k * 0.19);
          pen.poly(cloths[wrap(k + i, cloths.length)], [[fx - 0.055, fy], [fx + 0.055, fy], [fx, fy + 0.13]], 0.009);
        }
      });
    }
    for (const draw of lasts) draw();
    ctx.restore();
  },
};
