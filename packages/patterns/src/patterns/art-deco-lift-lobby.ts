import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'doorSize', label: 'Door Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'ornament', label: 'Ornament', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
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

// ── Doors: metal inlay from -0.5 to 0.5 across and from -1.3 up to 0 ─────────

/** `rich` from 0 to 1 gives the number of rays and steps */
type Inlay = (pen: Pen, gold: string, second: string, base: string, rich: number) => void;
const ray = (pen: Pen, color: string, x: number, y: number, long: number, from: number, to: number) => pen.facet(color, [x, y], polar(long, from, x, y), polar(long, to, x, y));
const INLAYS: readonly Inlay[] = [
  (pen, gold, second, base, rich) => { // Sunrise
    const n = 5 + Math.round(rich * 3) * 2;
    for (let i = 0; i < n; i++) ray(pen, i % 2 ? second : gold, 0, 0.02, 1.7, Math.PI * (1 + i / n), Math.PI * (1 + (i + 0.62) / n));
    pen.disc(base, 0, 0, 0.36);
    pen.disc(gold, 0, 0, 0.3);
    pen.disc(second, 0, 0, 0.19);
    pen.disc(gold, 0, 0, 0.09);
  },
  (pen, gold, second, base, rich) => { // Fans on fans
    const r = 0.25;
    for (let j = 0; j < 7; j++) for (let i = -3; i <= 3; i++) {
      const [x, y] = [(i + (j % 2) * 0.5) * r * 2, -1.26 + j * 0.25];
      const steps = 2 + Math.round(rich * 2);
      for (let k = 0; k < steps; k++) pen.disc(k % 2 ? base : j % 2 ? second : gold, x, y, r * (0.98 - (k / steps) * 0.95));
    }
  },
  (pen, gold, second, base, rich) => { // A stepped tower
    const n = 3 + Math.round(rich * 2);
    for (let k = 0; k < n; k++) {
      const [w, h] = [0.47 - k * 0.092, 0.5 + k * 0.19];
      pen.flat(k % 2 ? second : gold, -w, -h, w * 2, h + 0.02);
      pen.flat(base, -w + 0.028, -h + 0.028, w * 2 - 0.056, h);
    }
    pen.flat(gold, -0.035, -1.3, 0.07, 1.3);
    for (const s of [-1, 1]) ray(pen, second, s * 0.5, -1.3, 0.42, Math.PI / 2, Math.PI / 2 + s * 0.8);
  },
  (pen, gold, second, _, rich) => { // Chevrons
    const n = 5 + Math.round(rich * 3);
    for (let k = -1; k < n; k++) {
      const [y, t] = [-1.36 + (k * 1.5) / n, 0.62 / n];
      for (const s of [-1, 1]) pen.facet(k % 3 ? gold : second, [0, y + 0.34], [s * 0.52, y], [s * 0.52, y + t], [0, y + 0.34 + t]);
    }
  },
  (pen, gold, second, base, rich) => { // Fountain
    for (let k = 2 + Math.round(rich * 2); k >= 1; k--) for (const s of [-1, 1]) pen.stroke(k % 2 ? gold : second, 0.05, (c) => {
      c.moveTo(0, -0.24);
      c.bezierCurveTo(0, -1.2 + k * 0.08, s * k * 0.12, -1.42 + k * 0.12, s * k * 0.112, -0.62 + k * 0.05);
    });
    pen.flat(gold, -0.025, -1.24, 0.05, 1.1);
    for (const [w, y] of [[0.46, -0.26], [0.32, -0.15], [0.2, -0.05]]) pen.form(gold, (c) => {
      c.arc(0, y, w, 0, Math.PI);
      c.closePath();
    }, 0.02, base);
    pen.disc(second, 0, -1.2, 0.07);
  },
  (pen, gold, second, base, rich) => { // Sunburst in a ring
    const n = 10 + Math.round(rich * 4) * 2;
    for (let i = 0; i < n; i++) ray(pen, i % 2 ? second : gold, 0, -0.68, i % 2 ? 0.95 : 1.2, (i / n) * TAU, ((i + 0.5) / n) * TAU);
    pen.disc(base, 0, -0.68, 0.33);
    pen.disc(gold, 0, -0.68, 0.28);
    pen.disc(base, 0, -0.68, 0.23);
    for (let i = 0; i < 6; i++) ray(pen, gold, 0, -0.68, 0.2, (i / 6) * TAU, (i / 6 + 0.09) * TAU);
  },
  (pen, gold, second, base, rich) => { // Diamonds in each other
    const n = 3 + Math.round(rich * 2);
    for (const y of [-1.3, -0.65, 0]) for (let k = 0; k < n; k++) {
      const t = 1 - k / n;
      pen.facet(k % 2 ? base : y === -0.65 ? gold : second, [-0.5 * t, y], [0, y - 0.62 * t], [0.5 * t, y], [0, y + 0.62 * t]);
    }
  },
  (pen, gold, second, base, rich) => { // Papyrus
    for (const [x, h] of [[-0.31, 0.82], [0.31, 0.82], [0, 1.02]]) {
      pen.flat(gold, x - 0.02, -h, 0.04, h);
      const n = 3 + Math.round(rich * 2) * 2;
      for (let i = 0; i < n; i++) ray(pen, i % 2 ? second : gold, x, -h + 0.1, 0.29, Math.PI * (1.16 + (0.68 * i) / n), Math.PI * (1.16 + (0.68 * (i + 0.8)) / n));
      pen.disc(base, x, -h + 0.08, 0.055);
      pen.disc(gold, x, -h + 0.08, 0.035);
    }
    for (const s of [-1, 1]) for (const k of [0, 1]) pen.at(s * 0.16, 0, 1, (p) => p.form(k ? gold : second, leafPath(0.5 - k * 0.16, 0.13), 0), -Math.PI / 2 + s * (0.25 + k * 0.5));
  },
  (pen, gold, second, base, rich) => { // Clouds of quarter rings
    for (let j = 0; j < 4; j++) for (const s of [-1, 1]) for (let k = 0, n = 2 + Math.round(rich * 2); k < n; k++) pen.form(k % 2 ? base : (j + (s > 0 ? 1 : 0)) % 2 ? second : gold, (c) => {
      const y = -0.98 + j * 0.33;
      c.moveTo(s * 0.5 * ((j % 2) * 2 - 1) * -1, y);
      c.arc(s * 0.5 * ((j % 2) * 2 - 1) * -1, y, 0.47 * (1 - k / n), 0, TAU);
    }, 0);
  },
];

// ── Those who come out ─────────

function elephant(pen: Pen, bow: string) {
  const { look } = pen;
  const beast = beastOf(look, 'elephant');
  const dark = deep(look, beast.fur, 0.22);
  pen.ball(beast.fur, 0, -0.5, 0.46, 0.44);
  pen.disc(dark, 0, -0.34, 0.34, 0.26);
  for (const s of [-1, 1]) {
    pen.limb(beast.fur, [[s * 0.25, -0.42], [s * 0.25, -0.1]], [0.14, 0.13]);
    for (const k of [-1, 0, 1]) pen.disc(look.pale, s * 0.25 + k * 0.075, -0.02, 0.034, 0.04);
  }
  for (const s of [-1, 1]) pen.poly(bow, [[0, -0.56], [s * 0.2, -0.68], [s * 0.2, -0.46]]);
  pen.at(0, -0.88, 0.235, (head) => {
    drawBeast(head, beast, 'smile', 0.3);
    drawHat(head, 'top', look.ink, true);
  }, 0, false, 0.11);
}

/** Sits and has waited long enough */
function cheetah(pen: Pen, collar: string) {
  const { look } = pen;
  const fur = lerpColor(near(look, 40, 0.76), look.pale, 0.2);
  const spot = lerpColor(look.ink, fur, 0.1);
  const cream = lerpColor(fur, look.pale, 0.7);
  pen.limb(fur, [[-0.2, -0.05], [-0.42, -0.02], [-0.52, -0.16], [-0.44, -0.3]], [0.035, 0.035, 0.032, 0.026]);
  for (const [x, y] of [[-0.42, -0.02], [-0.5, -0.12]]) pen.disc(spot, x, y, 0.024);
  const body: readonly Dot[] = [[0.06, -0.62], [-0.1, -0.52], [-0.22, -0.24], [-0.25, 0], [0.14, 0], [0.2, -0.3], [0.2, -0.55]];
  pen.limb(fur, [[0.14, -0.42], [0.17, -0.2], [0.17, -0.02]], [0.06, 0.042, 0.036]);
  pen.blob(fur, body);
  pen.ball(fur, -0.1, -0.13, 0.15, 0.13);
  pen.limb(fur, [[0.06, -0.42], [0.08, -0.2], [0.08, -0.02]], [0.06, 0.042, 0.036]);
  for (const [x, y] of [[0.13, -0.01], [0.22, -0.01], [0.02, -0.01]]) pen.ball(cream, x, y, 0.055, 0.03);
  for (const [x, y] of [[-0.05, -0.46], [-0.12, -0.36], [0.02, -0.38], [-0.17, -0.24], [-0.05, -0.27], [-0.13, -0.14], [-0.02, -0.14], [-0.2, -0.08], [-0.08, -0.05], [0.07, -0.3], [0.08, -0.18]]) pen.disc(spot, x, y, 0.021, 0.017);
  pen.limb(collar, [[-0.02, -0.57], [0.1, -0.53], [0.2, -0.57]], [0.028, 0.028, 0.028]);
  pen.at(0.11, -0.72, 0.16, (head) => {
    drawBeast(head, { kind: 'bear', fur, mark: spot, belly: cream, warm: near(look, 356, 0.66) }, 'sleep', 0.5);
    for (const s of [-1, 1]) head.curve(spot, 0.09, [[s * 0.3 + 0.1, 0.06], [s * 0.26 + 0.1, 0.3], [s * 0.4 + 0.1, 0.56]]);
    for (const [x, y] of [[-0.3, -0.6], [0.05, -0.7], [0.36, -0.58], [-0.62, -0.2]]) head.disc(spot, x, y, 0.09);
  }, 0, false, 0.12);
}

const hatBox = (pen: Pen, a: string, b: string, w: number, h: number, kind: number) => {
  pen.box(a, -w / 2, -h, w, h, 0.02);
  if (kind === 0) for (const x of [-0.3, 0, 0.3]) pen.flat(b, x * w - w * 0.07, -h * 0.72, w * 0.14, h * 0.72);
  else if (kind === 1) for (const x of [-0.34, -0.12, 0.12, 0.34]) pen.disc(b, x * w, -h * 0.34, h * 0.13);
  else pen.flat(b, -w * 0.07, -h, w * 0.14, h);
  pen.box(lerpColor(a, pen.look.pale, 0.4), -w / 2 - 0.012, -h, w + 0.024, h * 0.3, 0.015);
};

const trumpet = (color: string) => (pen: Pen) => {
  pen.line(color, 0.03, [-0.02, 0], [0.2, -0.05]);
  pen.poly(color, [[0.18, -0.06], [0.3, -0.15], [0.33, -0.02], [0.18, -0.03]], 0.015);
};

/** White shirt and a bow tie, over the black of the evening */
const shirt = (color: string) => ({
  chest: (pen: Pen) => {
    pen.poly(pen.look.pale, [[-0.045, 0.015], [0.045, 0.015], [0.012, 0.22], [-0.012, 0.22]], 0);
    for (const s of [-1, 1]) pen.poly(color, [[0, 0.03], [s * 0.05, 0.005], [s * 0.05, 0.058]], 0.008);
  },
});

// scheme-mode: semantic — the darkest tones for walls and doors, warm ones for the metal, all others for the guests
export const artDecoLiftLobby: PatternGenerator = {
  name: 'art-deco-lift-lobby',
  displayName: 'Art Deco Lift Lobby',
  description:
    'Golden lift doors in a grand hotel: behind one stands an elephant, behind one an orchestra, a page carries eleven hat boxes, a lady waits with a bored cheetah, and the lift boy has seen everything twice.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const doorSize = getParam(options, paramDefs, 'doorSize');
    const guests = getParam(options, paramDefs, 'guests');
    const ornament = getParam(options, paramDefs, 'ornament');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const { pen, halfX, halfY, unit } = stageOf(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.27, 42, 0.014);
    const [slideX, slideY, firstTale, taleStep, firstInlay, inlayStep, firstHue] = rolls(forkRand(rand), 7);
    const liftAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    const S = doorSize;
    const [across, down, wallHigh] = [1.86 * S, 2.02 * S, 1.6 * S];
    const [offX, offY] = [(slideX - 0.5) * across, 0.55 + (slideY - 0.5) * 0.5];
    const colors = single ? [0.5, 0.7, 0.84].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const gold = lerpColor(near(look, 44, 0.76), pale, 0.06);
    const brass = lerpColor(near(look, 40, 0.56), ink, 0.1);
    const darks = (single ? [look.brights[0]] : [...look.brights]).map((color) => toned(look, lerpColor(color, ink, 0.25), 0.24));
    const silks = colors.map((color) => toned(look, color, 0.62));
    const TALES = 12;
    const stride = pick([1, 5, 7, 11], taleStep);
    const inlayStride = pick([1, 2, 4, 5], inlayStep);
    const near2 = Math.abs(across);

    for (let row = Math.floor((-halfY - offY) / down); (row - 1) * down + offY < halfY; row++) {
      const ground = offY + row * down;
      const top = ground - wallHigh;
      const hue = wrap(row + Math.floor(firstHue * darks.length), darks.length);
      const wall = lerpColor(darks[hue], ink, 0.35);
      const shift = offX + wrap(row, 2) * across * 0.5;
      pen.flat(wall, -halfX - 1, top - 0.02, halfX * 2 + 2, wallHigh + 0.04);

      // Slanted floor in light and dark stone
      const [light1, dark1] = [toned(look, lerpColor(pale, gold, 0.25), 0.86), lerpColor(darks[hue], ink, 0.55)];
      pen.flat(dark1, -halfX - 1, ground, halfX * 2 + 2, down - wallHigh + 0.02);
      const depth = [0, 0.09, 0.225, down - wallHigh + 0.02];
      for (let j = 0; j < 3; j++) for (let i = Math.floor((-halfX - 1) / 0.52); i * 0.52 < halfX + 1; i++) {
        const [y0, y1] = [depth[j], depth[j + 1]];
        const x = i * 0.52 + (j % 2) * 0.26 + shift;
        pen.facet(light1, [x - y0 * 0.9, ground + y0], [x + 0.26 - y0 * 0.9, ground + y0], [x + 0.26 - y1 * 0.9, ground + y1], [x - y1 * 0.9, ground + y1]);
      }
      // Cornice and skirting of the wall
      for (const [y, h, color] of [[0, 0.05, gold], [0.05, 0.035, ink], [0.085, 0.022, brass], [wallHigh - 0.07, 0.07, ink], [wallHigh - 0.085, 0.02, gold]] as const) pen.flat(color, -halfX - 1, top + y, halfX * 2 + 2, h);

      const front: (() => void)[] = [];
      for (let col = Math.floor((-halfX - shift) / across) - 1; (col - 1) * across + shift < halfX; col++) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + near2) continue;
        const [there, a, b, e, f] = rolls(liftAt(row, col), 5);
        const cell = col + row * 5;
        const tale = wrap(cell * stride + Math.floor(firstTale * TALES), TALES);
        const inlay = INLAYS[wrap(cell * inlayStride + row + Math.floor(firstInlay * INLAYS.length), INLAYS.length)];
        const base = darks[wrap(hue + 1 + wrap(cell, Math.max(1, darks.length - 1)), darks.length)];
        const second = distinct(base, [toned(look, colors[wrap(cell + 2, colors.length)], 0.52), brass, pale], 60);
        const here = there * 0.999 < guests;
        const doorFor: Record<number, number> = { 0: 1, 1: 1, 2: 0.5, 5: 1, 7: 0.42, 9: 1, 11: 0.2 };
        const open = here ? (doorFor[tale] ?? 0) : 0;
        const cabin = lerpColor(near(look, 44, 0.8), pale, 0.25);
        const cloth = silks.map((color) => color);
        const someone = (k: number, behind: string, more: Partial<Wear> = {}): Wear => ({ ...wearOf(look, wearAt(row, col, k), behind, cloth), hat: 'none', ...more });
        const beast = (k: number, kind: Kind, behind: string, more: Partial<Wear> = {}): Wear => ({ ...dressed(look, wearAt(row, col, k), behind, kind, cloth), ...more });
        const uniform = distinct(base, [near(look, 5, 0.48), near(look, 210, 0.55), pale], 60);
        const boy = (k: number, behind: string): Wear => someone(k, behind, { top: uniform, low: lerpColor(uniform, ink, 0.35), trim: gold, hat: 'helmet', hatColor: uniform, cloth: 1, legs: 'trousers', sleeve: 0.95, build: 0.9, style: 0 });

        pen.at(x, ground, S, (p) => {
          // Stepped frame with the hand that shows the floor
          for (const [w, h, color] of [[0.72, 1.37, ink], [0.7, 1.36, brass], [0.655, 1.355, ink], [0.635, 1.35, gold], [0.565, 1.33, ink]] as const) p.flat(color, -w, -h, w * 2, h);
          p.form(ink, (c) => c.arc(0, -1.33, 0.2, Math.PI, TAU), 0);
          p.form(gold, (c) => c.arc(0, -1.33, 0.185, Math.PI, TAU), 0);
          p.form(lerpColor(pale, gold, 0.15), (c) => c.arc(0, -1.33, 0.15, Math.PI, TAU), 0);
          for (let k = 0; k < 6; k++) ray(p, k % 2 ? base : brass, 0, -1.33, 0.145, Math.PI * (1.03 + k * 0.16), Math.PI * (1.11 + k * 0.16));
          p.disc(ink, 0, -1.34, 0.035);
          p.line(ink, 0.024, [0, -1.34], polar(0.13, Math.PI * (1.15 + a * 0.7), 0, -1.34));
          // The cabin and who is in it
          const shaft = (c: Ctx) => c.rect(-0.54, -1.3, 1.08, 1.3);
          p.form(cabin, shaft, 0);
          p.clip(shaft, () => {
            if (open > 0) {
              p.facet(lerpColor(cabin, brass, 0.4), [-0.54, -1.3], [-0.38, -1.2], [-0.38, -0.12], [-0.54, 0]);
              p.facet(lerpColor(cabin, brass, 0.4), [0.54, -1.3], [0.38, -1.2], [0.38, -0.12], [0.54, 0]);
              p.facet(lerpColor(cabin, brass, 0.65), [-0.54, 0], [-0.38, -0.12], [0.38, -0.12], [0.54, 0]);
              for (const k of [-0.13, 0.13]) p.line(lerpColor(cabin, brass, 0.55), 0.014, [k, -1.2], [k, -0.12]);
              if (tale === 0) p.at(0, -0.02, 1.02, (q) => elephant(q, near(look, 4, 0.5)));
              else if (tale === 1) {
                p.at(-0.3, -0.05, 0.86, (q) => drawPerson(q, someone(3, cabin, { top: ink, trim: pale, cloth: 0 }), STANCES.show, { ...shirt(gold), held: [null, trumpet(gold)] }));
                p.at(0.3, -0.05, 0.9, (q) => {
                  drawPerson(q, beast(4, 'bear', cabin, { top: ink, trim: pale, cloth: 0 }), { ...STANCES.hold, hands: [[-0.16, -0.75], [0.1, -0.5]] });
                  q.at(-0.1, -0.3, 1, (v) => {
                    const wood = near(look, 20, 0.46);
                    v.line(ink, 0.035, [0, -0.2], [0, -0.66]);
                    v.solid(wood, (c) => traceSmooth(c, [[0, -0.3], [0.12, -0.24], [0.08, -0.1], [0.18, 0.1], [0, 0.24], [-0.18, 0.1], [-0.08, -0.1], [-0.12, -0.24]]), -0.03, 0);
                    v.line(pale, 0.014, [0, -0.6], [0, 0.12]);
                  });
                });
                p.at(0, 0, 0.8, (q) => drawPerson(q, someone(5, cabin, { top: ink, trim: pale, cloth: 0, low: ink, style: 4 }), { ...STANCES.cheer, hands: [[-0.26, -0.92], [0.24, -0.98]] }, { ...shirt(gold), held: [null, (h) => h.line(pale, 0.016, [0, 0], [0.13, -0.16])] }));
              } else if (tale === 5) p.at(0, -0.03, 0.98, (q) => drawPerson(q, beast(3, 'walrus', cabin, { build: 1.42, top: ink, trim: pale, cloth: 0, hat: 'top', hatColor: ink }), STANCES.stand, shirt(near(look, 4, 0.5))));
              else if (tale === 9) {
                p.at(-0.2, -0.05, 0.93, (q) => drawPerson(q, someone(3, cabin, { legs: 'gown', style: 2 }), { ...STANCES.hold, mood: 'laugh' }));
                p.at(0.2, -0.03, 0.96, (q) => drawPerson(q, beast(4, pick(['lion', 'fox', 'tiger'] as const, e), cabin, { top: ink, trim: pale, cloth: 0 }), { ...STANCES.stand, mood: 'laugh' }, shirt(gold)));
              } else if (tale === 2) p.at(0, -0.03, 0.95, (q) => drawPerson(q, boy(3, cabin), { ...STANCES.hold, mood: 'puff' }));
              else if (tale === 7) p.at(0.02, -0.03, 0.95, (q) => drawPerson(q, beast(3, 'crocodile', cabin), { ...STANCES.hold, mood: 'open' }));
              else p.at(0, -0.6, 0.2, (q) => {
                drawBeast(q, beastOf(look, 'mouse'), 'open');
              });
            }
            // Two leaves that carry one picture
            for (const s of [-1, 1]) {
              const slide = s * open * 0.47;
              p.at(slide, 0, 1, (q) => q.clip((c) => c.rect(s < 0 ? -0.54 : 0, -1.3, 0.54, 1.3), () => {
                q.flat(base, -0.6, -1.4, 1.2, 1.5);
                inlay(q, gold, second, base, ornament);
                q.flat(ink, s < 0 ? -0.012 : 0, -1.3, 0.012, 1.3);
                if (unit > 60) q.facet(withAlpha(pale, 0.13), [s * 0.27 - 0.12, -1.3], [s * 0.27, -1.3], [s * 0.27 - 0.16, 0], [s * 0.27 - 0.28, 0]);
                q.flat(ink, s * 0.05 - 0.013, -0.68, 0.026, 0.16, 0.01);
              }));
            }
          });
          // Lamp between two lifts
          p.at(across / S / 2, -0.98, 1, (q) => {
            q.facet(withAlpha(gold, 0.16), [-0.05, 0], [-0.24, -0.5], [0.24, -0.5], [0.05, 0]);
            for (let k = 0, n = 3 + Math.round(ornament * 2) * 2; k < n; k++) ray(q, k % 2 ? gold : lerpColor(pale, gold, 0.3), 0, 0.12, 0.24, Math.PI * (1.22 + (0.56 * k) / n), Math.PI * (1.22 + (0.56 * (k + 1)) / n));
            q.poly(brass, [[-0.075, 0.05], [0.075, 0.05], [0.03, 0.22], [-0.03, 0.22]]);
            if (ornament > 0.45) for (const [w, y] of [[0.026, 0.3], [0.018, 0.4]]) q.flat(gold, -w, y, w * 2, 0.36);
            q.at(-0.14, 0.42, 1, (k) => k.box(gold, -0.028, -0.055, 0.056, 0.11, 0.012, 0.01));
          });
        });
        if (!here) continue;

        // Guests in the hall
        const stone = dark1;
        const G = S * 0.96;
        const put = (dx: number, dy: number, size: number, draw: (p: Pen) => void, wide = 0.13, tall = 1) => front.push(() => {
          const [gx, gy] = [x + dx * S, ground + dy * S];
          pen.facet(withAlpha(ink, 0.34), [gx - wide * S, gy], [gx + wide * S, gy], [gx + (wide - 0.3 * tall) * S, gy + 0.26 * S], [gx - (wide + 0.3 * tall) * S, gy + 0.26 * S]);
          pen.at(gx, gy, G * size, draw);
        });
        const mirrored = f < 0.5;
        const way = mirrored ? -1 : 1;
        if (tale === 0) {
          put(-0.72, 0.13, 0.92, (p) => drawPerson(p, someone(0, stone, { legs: 'gown', style: 7 }), { ...STANCES.cheer, face: 1, hands: [[0.22, -0.9], [-0.18, -0.96]], arms: [-1, 1], mood: 'open' }));
          put(0.74, 0.1, 0.9, (p) => drawPerson(p, boy(1, stone), { ...STANCES.stand, mood: 'puff', hands: [[-0.1, -0.44], [0.1, -0.44]] }));
        } else if (tale === 1) {
          put(0.74, 0.12, 0.94, (p) => drawPerson(p, castOf(look, wearAt(row, col, 0), stone, cloth, 0.5, ['rabbit', 'pig', 'owl']), { ...STANCES.show, face: -1, hands: [[-0.12, -0.72], [-0.1, -0.8]], arms: [1, 1], mood: 'laugh' }));
        } else if (tale === 2) {
          put(0.72, 0.13, 0.96, (p) => drawPerson(p, someone(1, stone, { top: ink, low: ink, trim: pale, cloth: 0, hat: 'top', hatColor: ink }), { ...STANCES.show, face: -1, hands: [[-0.16, -0.5], [-0.2, -0.46]], arms: [1, 1] }, { ...shirt(gold), held: [null, (h) => h.line(gold, 0.026, [0, -0.03], [-0.02, 0.46])] }));
        } else if (tale === 3) {
          // Eleven hat boxes
          put(0.1, 0.16, 1, (p) => {
            drawPerson(p, boy(0, stone), { ...STANCES.hold, hands: [[-0.2, -0.56], [0.2, -0.56]], feet: [[-0.12, 0], [0.12, 0]], nod: -0.5 }, {});
            p.at(0, -0.54, 1, (q) => {
              const sizes = [0.44, 0.34, 0.4, 0.27, 0.3, 0.21];
              let y = 0;
              for (let k = 0; k < 6; k++) {
                const h = 0.115 - k * 0.006;
                const w = sizes[k];
                const lean = Math.sin(k * 1.3 + a * 3) * 0.035 + k * 0.012 * way;
                if (k === 1 || k === 3 || k === 4) for (const s of [-1, 1]) q.at(lean + s * 0.14, y, 1, (box) => hatBox(box, silks[wrap(k + cell + (s > 0 ? 1 : 0), silks.length)], pale, w * 0.72, h, (k + s + 3) % 3), s * 0.03);
                else q.at(lean, y, 1, (box) => hatBox(box, silks[wrap(k + cell, silks.length)], k % 2 ? gold : pale, w, h, k % 3), Math.sin(k * 2) * 0.05);
                y -= h;
              }
              q.at(0.3 * way, y + 0.5, 1, (box) => hatBox(box, gold, uniform, 0.18, 0.12, 2), 0.5 * way);
            });
          }, 0.16, 1.2);
          put(-0.66, 0.08, 0.86, (p) => drawPerson(p, beast(2, 'pig', stone, { legs: 'gown', hat: 'bow' }), { ...STANCES.point, face: 1, mood: 'open' }));
        } else if (tale === 4) {
          // The lady and the cheetah
          put(-0.34 * way, 0.12, 1, (p) => p.at(0, 0, 1, (q) => drawPerson(q, someone(0, stone, { legs: 'gown', style: 7, hat: 'band', hatColor: gold, build: 0.9 }), { ...STANCES.think, face: 1, mood: 'shut', hands: [[0.24, -0.52], [-0.16, -0.5]], arms: [-1, 1] }, { chest: (c) => {
            for (let k = 0; k < 5; k++) c.disc(pale, -0.05 + k * 0.025, 0.04 + Math.sin(k * 0.785) * 0.045, 0.014);
          } }), 0, mirrored));
          put(0.28 * way, 0.2, 0.96, (p) => p.at(0, 0, 1, (q) => {
            q.curve(gold, 0.018, [[-0.38, -0.55], [-0.2, -0.42], [0.02, -0.56]]);
            cheetah(q, near(look, 4, 0.5));
          }, 0, mirrored), 0.24, 0.8);
        } else if (tale === 5) {
          put(-0.76, 0.14, 0.9, (p) => drawPerson(p, someone(1, stone, { style: 2, hair: lerpColor(ink, pale, 0.8), legs: 'gown' }), { ...STANCES.walk, mood: 'smile' }));
          put(-0.32, 0.23, 0.5, (p) => p.at(0, 0, 1, (q) => { // Her small dog
            const dog = beastOf(look, 'dog');
            q.limb(dog.fur, [[-0.24, -0.34], [-0.36, -0.52]], [0.05, 0.03]);
            for (const lx of [-0.18, 0.16]) q.limb(dog.fur, [[lx, -0.25], [lx, -0.03]], [0.06, 0.045]);
            q.ball(dog.fur, -0.02, -0.32, 0.27, 0.16);
            q.at(0.24, -0.56, 0.23, (h) => drawBeast(h, dog, 'smile', 0.6), 0, false, 0.12);
          }), 0.18, 0.5);
        } else if (tale === 6) {
          // A trunk on wheels, and on it a trumpet of a hat
          put(0.42 * way, 0.15, 0.96, (p) => p.at(0, 0, 1, (q) => {
            const trunk = silks[wrap(cell, silks.length)];
            for (const wx of [-0.5, -0.1]) q.ball(ink, wx, -0.04, 0.045);
            q.box(gold, -0.62, -0.12, 0.62, 0.045, 0.01);
            q.curve(gold, 0.032, [[-0.02, -0.1], [0.0, -0.4], [0.08, -0.56]]);
            q.box(trunk, -0.58, -0.44, 0.5, 0.32, 0.03);
            for (const wx of [-0.48, -0.22]) q.flat(brass, wx, -0.44, 0.05, 0.32);
            q.box(silks[wrap(cell + 1, silks.length)], -0.52, -0.64, 0.38, 0.2, 0.025);
            q.at(-0.33, -0.64, 1, (box) => hatBox(box, pale, uniform, 0.26, 0.12, 0));
            drawPerson(q, boy(1, stone), { ...STANCES.walk, hip: [0.36, -0.46], neck: [0.38, -0.78], hands: [[0.12, -0.56], [0.1, -0.55]], feet: [[0.2, -0.03], [0.52, 0]], face: -1, mood: 'puff' });
          }, 0, mirrored), 0.4, 0.8);
        } else if (tale === 7) {
          put(-0.72, 0.12, 0.92, (p) => drawPerson(p, beast(1, 'cat', stone, { legs: 'gown' }), { ...STANCES.stand, mood: 'smile' }));
          put(0.72, 0.16, 0.94, (p) => drawPerson(p, someone(2, stone, { top: ink, low: ink, trim: pale, cloth: 0 }), { ...STANCES.point, face: -1, hands: [[0.14, -0.5], [-0.3, -0.84]], arms: [-1, 1] }, shirt(gold)));
        } else if (tale === 8) {
          // Dances while the lift takes its time
          put(0, 0.17, 0.98, (p) => {
            drawPerson(p, someone(1, stone, { top: ink, low: ink, trim: pale, cloth: 0 }), { hip: [-0.12, -0.46], neck: [-0.15, -0.78], hands: [[-0.36, -0.86], [0.2, -0.58]], feet: [[-0.24, 0], [0.0, 0]], face: 1, mood: 'shut' }, shirt(gold));
            drawPerson(p, someone(2, stone, { legs: 'gown', style: 1, top: silks[wrap(cell, silks.length)], low: silks[wrap(cell, silks.length)] }), { hip: [0.16, -0.46], neck: [0.12, -0.77], hands: [[-0.13, -0.66], [0.02, -0.6]], feet: [[0.08, 0], [0.34, 0]], arms: [1, 1], face: -1, mood: 'laugh', nod: 0.2 });
          }, 0.26);
        } else if (tale === 9) {
          put(0.76, 0.12, 0.92, (p) => drawPerson(p, boy(5, stone), { ...STANCES.bow, face: 1 }));
        } else if (tale === 10) {
          // A family of penguins, who came as they are
          for (const [k, dx, size] of [[0, -0.34, 0.82], [1, 0.06, 0.74], [2, 0.38, 0.46], [3, 0.62, 0.4]]) put(dx, 0.1 + k * 0.03, size, (p) => {
            const bird = beastOf(look, 'penguin');
            const warm = bird.warm;
            for (const s of [-1, 1]) p.ball(warm, s * 0.1, -0.02, 0.1, 0.045);
            for (const s of [-1, 1]) p.limb(bird.fur, [[s * 0.22, -0.62], [s * 0.34, -0.36]], [0.07, 0.04]);
            p.ball(bird.fur, 0, -0.42, 0.29, 0.4);
            p.disc(pale, 0, -0.38, 0.2, 0.32);
            for (const s of [-1, 1]) p.poly(k % 2 ? near(look, 4, 0.52) : gold, [[0, -0.66], [s * 0.11, -0.73], [s * 0.11, -0.59]]);
            p.at(0, -0.88, 0.21, (h) => drawBeast(h, bird, k === 1 ? 'shut' : 'smile', way * 0.6), 0, false, 0.12);
            if (k === 1) p.at(0.05, -1.05, 0.2, (h) => {
              h.limb(near(look, 330, 0.6), [[0, 0], [0.1, -0.6], [0.5, -0.8]], [0.16, 0.2, 0.06]);
            });
          }, 0.2, size);
        } else {
          put(-0.42, 0.14, 0.95, (p) => drawPerson(p, someone(0, stone, { legs: 'gown', style: 4, hat: 'none' }), { ...STANCES.kneel, hip: [0, -0.45], neck: [0.12, -0.74], hands: [[0.3, -0.6], [0.26, -0.5]], feet: [[-0.08, 0], [0.08, 0]], mood: 'open' }));
          put(0.6, 0.15, 0.94, (p) => drawPerson(p, boy(1, stone), { ...STANCES.think, face: -1, mood: 'sleep', hands: [[0.1, -0.5], [-0.12, -0.5]], arms: [-1, 1] }));
          if (b < 0.8) put(0.08, 0.24, 0.62, (p) => drawPerson(p, someone(6, stone, { child: true }), { ...STANCES.point, mood: 'laugh' }));
        }
      }
      for (const draw of front) draw();
    }
    ctx.restore();
  },
};
