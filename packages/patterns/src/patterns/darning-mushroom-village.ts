import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'mushroomSize', label: 'Mushroom Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'mending', label: 'Mending', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'villagers', label: 'Villagers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

function yarn(pen: Pen, color: string, r: number) {
  pen.ball(color, 0, 0, r);
  for (const k of [-0.5, 0, 0.5]) pen.arc(deep(pen.look, color, 0.4), r * 0.12, k * r * 0.6, r * 0.3, r * 0.75, -2.4, -0.7);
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

/** Knitted pictures: which of three yarns the stitch in column i and row j has */
type Knit = (i: number, j: number) => 0 | 1 | 2;
const PICTURE = (rows: readonly string[], shift = 0): Knit => (i, j) => {
  const row = rows[wrap(j, rows.length)];
  return Number(row[wrap(i + (Math.floor(j / rows.length) % 2) * shift, row.length)]) as 0 | 1 | 2;
};
const KNITS: readonly Knit[] = [
  (_, j) => (wrap(j, 4) < 2 ? 0 : wrap(j, 8) < 4 ? 1 : 2), // Broad stripes
  (i, j) => (wrap(Math.floor(i / 2) + Math.floor(j / 2), 2) ? 1 : 0), // Chessboard
  (i, j) => { // Diamonds with a heart
    const d = Math.abs(wrap(i, 8) - 4) + Math.abs(wrap(j, 8) - 4);
    return d < 2 ? 2 : d < 4 ? 1 : 0;
  },
  PICTURE(['0000000', '0110110', '1111111', '1111111', '0111110', '0011100', '0001000'], 3), // Hearts, upside up after the turn below
  (i, j) => (wrap(j + Math.abs(wrap(i, 6) - 3), 5) < 2 ? 1 : wrap(j + Math.abs(wrap(i, 6) - 3), 5) === 3 ? 2 : 0), // Zigzag
  (i, j) => (wrap(i + (wrap(Math.floor(j / 3), 2) ? 2 : 0), 4) < 2 && wrap(j, 3) < 2 ? (wrap(Math.floor(j / 3), 2) ? 2 : 1) : 0), // Dots in turns
  PICTURE(['0000100', '0001110', '0011111', '0001110', '0111111', '0000200', '0000000'].reverse(), 3), // Fir trees
  (i, j) => (wrap(i, 6) === 0 || wrap(j, 6) === 0 ? 2 : wrap(i, 6) < 3 !== wrap(j, 6) < 3 ? 1 : 0), // Tartan
  PICTURE(['00000000', '01000010', '00111100', '01111110', '00111100', '01000010', '00000000', '20022002'], 4), // Stars and a seam
  (i, j) => (wrap(i + j, 6) < 2 ? 1 : wrap(i + j, 6) === 3 ? 2 : 0), // Slanting
  (i, j) => (wrap(i, 5) === 0 ? 1 : wrap(i, 5) === 2 && wrap(j, 3) === 0 ? 2 : 0), // Ribs with pearls
  PICTURE(['11000', '11011', '00011', '01100', '01100'], 0), // Crumbs
];

interface Yarn {
  a: string;
  b: string;
  c: string;
}

/** Rows of small V's along (u, v) with u from -1 to 1 and v from 0 to 1; `place` puts them on the cloth. One path for each yarn. */
function stitches(pen: Pen, knit: Knit, yarn: Yarn, across: number, rows: number, place: (u: number, v: number) => Dot) {
  const { ctx } = pen;
  const tones = [yarn.a, yarn.b, yarn.c];
  const small = pen.pixel < 62;
  for (const which of [1, 2, 0] as const) {
    const tone = which === 0 ? deep(pen.look, yarn.a, 0.2) : tones[which];
    if (which === 0 && small) continue;
    ctx.beginPath();
    for (let j = 0; j < rows; j++) for (let i = -across; i <= across; i++) if (knit(i, j) === which) {
      const [u, v] = [i / (across + 0.5), (j + 0.5) / rows];
      const half = 0.5 / (across + 0.5);
      const [x, y] = place(u, v);
      const [xl, yl] = place(u - half * 0.96, v + 0.5 / rows);
      const [xr, yr] = place(u + half * 0.96, v + 0.5 / rows);
      const drop = (y - (yl + yr) / 2) * 0.9;
      if (which === 0) {
        ctx.moveTo(xl, yl);
        ctx.lineTo(x, y + drop);
        ctx.lineTo(xr, yr);
      } else {
        // Two plump halves of a stitch
        ctx.moveTo(xl, yl);
        ctx.lineTo(x, y + drop * 0.4);
        ctx.lineTo(xr, yr);
        ctx.lineTo(xr, yr + drop * 1.7);
        ctx.lineTo(x, y + drop * 2.1);
        ctx.lineTo(xl, yl + drop * 1.7);
        ctx.closePath();
      }
    }
    if (which === 0) {
      ctx.strokeStyle = tone;
      ctx.lineWidth = Math.max(0.011, 0.6 / pen.pixel);
      ctx.lineJoin = 'round';
      ctx.lineCap = 'butt';
      ctx.stroke();
    } else {
      ctx.fillStyle = tone;
      ctx.fill();
    }
  }
}

/** A darn: threads over and under each other, with ends that stick out */
function darn(pen: Pen, a: string, b: string, n: number, size: number) {
  const step = size / n;
  const z = -size / 2;
  pen.flat(deep(pen.look, a, 0.62), z, z, size, size, 0.02);
  for (let i = 0; i < n; i++) {
    const at = z + (i + 0.5) * step;
    const out = 0.035 + (i % 3) * 0.018;
    pen.line(a, step * 0.8, [at, z - out], [at, -z + out * 0.8]);
    pen.line(b, step * 0.8, [z - out * 0.9, at], [-z + out, at]);
  }
  // Where the upright thread lies on top
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if ((i + j) % 2) pen.box(a, z + (i + 0.1) * step, z + (j - 0.04) * step, step * 0.8, step * 1.08, 0, Math.min(0.012, step * 0.16));
  else pen.box(b, z + (i - 0.04) * step, z + (j + 0.1) * step, step * 1.08, step * 0.8, 0, Math.min(0.012, step * 0.16));
}

/** Standing on y = 0: a turned stem and a cap of 1.5 across under a stretched cloth. The top is at -1.62. */
const CAP: Dot = [0.76, 0.74];
const onCap = (u: number, v: number): Dot => {
  const wide = Math.sqrt(Math.max(0, 1 - (v * 0.985) ** 2.3));
  return [CAP[0] * (Math.sin(u * 1.25) / Math.sin(1.25)) * wide, -0.86 - CAP[1] * v + 0.1 * (1 - u * u) * (1 - v)];
};
function mushroom(pen: Pen, wood: string, yarn: Yarn, knit: Knit, door: string, lit: string, shape: number) {
  const { look } = pen;
  const dark = deep(look, wood, 0.32);
  const stem = (c: Ctx) => {
    const w = shape === 1 ? 0.27 : shape === 2 ? 0.2 : 0.23;
    c.moveTo(-0.36, 0);
    c.lineTo(-0.36, -0.08);
    c.quadraticCurveTo(-0.34, -0.14, -w - 0.02, -0.15);
    c.bezierCurveTo(-w - 0.1, -0.3, -w - 0.08, -0.55, -w + 0.04, -0.64);
    c.quadraticCurveTo(-w - 0.09, -0.7, -w + 0.04, -0.76);
    c.lineTo(-w + 0.02, -0.95);
    c.lineTo(w - 0.02, -0.95);
    c.lineTo(w - 0.04, -0.76);
    c.quadraticCurveTo(w + 0.09, -0.7, w - 0.04, -0.64);
    c.bezierCurveTo(w + 0.08, -0.55, w + 0.1, -0.3, w + 0.02, -0.15);
    c.quadraticCurveTo(0.34, -0.14, 0.36, -0.08);
    c.lineTo(0.36, 0);
    c.closePath();
  };
  pen.form(wood, stem);
  pen.clip(stem, () => {
    for (const x of [-0.27, -0.19, 0.17, 0.25]) pen.curve(dark, 0.013, [[x, 0], [x * 1.12, -0.3], [x * 0.86, -0.64], [x * 0.9, -0.9]]);
    pen.ball(wood, 0.24, -0.4, 0.035, 0.07, 0, 0.012);
    for (const y of [-0.64, -0.76, -0.15]) pen.line(dark, 0.022, [-0.4, y], [0.4, y]);
    pen.flat(light(look, wood, 0.4), -0.31, -0.6, 0.035, 0.36, 0.02);
  });
  // Door with a button as its knob
  pen.box(deep(look, wood, 0.55), -0.145, -0.5, 0.29, 0.5, [0.145, 0.145, 0, 0], 0.012);
  pen.box(door, -0.11, -0.46, 0.22, 0.46, [0.11, 0.11, 0, 0], 0.01);
  pen.ball(lit, 0, -0.34, 0.05, 0.05, 0, 0.012);
  pen.disc(look.pale, 0.065, -0.2, 0.017);
  // The rest of the cloth, tied below the cap
  const hang = deep(look, yarn.a, 0.16);
  pen.poly(hang, [[-0.3, -0.86], [0.3, -0.86], [0.37, -0.6], [0.27, -0.64], [0.2, -0.57], [0.1, -0.63], [0, -0.56], [-0.1, -0.63], [-0.2, -0.57], [-0.27, -0.64], [-0.37, -0.6]]);
  for (const x of [-0.2, -0.07, 0.07, 0.2]) pen.line(deep(look, yarn.a, 0.4), 0.014, [x, -0.8], [x * 1.12, -0.64]);
  // Cap
  const cap = (c: Ctx) => {
    c.moveTo(-CAP[0], -0.86);
    c.bezierCurveTo(-CAP[0] - 0.03, -1.3, -0.45, -0.86 - CAP[1] - 0.02, 0, -0.86 - CAP[1] - 0.02);
    c.bezierCurveTo(0.45, -0.86 - CAP[1] - 0.02, CAP[0] + 0.03, -1.3, CAP[0], -0.86);
    c.bezierCurveTo(0.7, -0.68, -0.7, -0.68, -CAP[0], -0.86);
  };
  pen.form(deep(look, yarn.a, 0.24), cap);
  pen.clip(cap, () => {
    pen.form(yarn.a, (c) => {
      c.moveTo(-CAP[0] - 0.05, -0.9);
      c.quadraticCurveTo(0, -0.7, CAP[0] + 0.05, -0.9);
      c.lineTo(CAP[0] + 0.1, -1.8);
      c.lineTo(-CAP[0] - 0.1, -1.8);
    }, 0);
    stitches(pen, knit, yarn, 10, 12, onCap);
    pen.facet(look.ink + '1e', [0.42, -1.7], [0.9, -1.7], [0.9, -0.6], [0.5, -0.6], [0.62, -0.95], [0.6, -1.2]);
  });
  pen.stroke(deep(look, yarn.a, 0.72), pen.rim, cap);
  for (const s of [-1, 1]) pen.at(s * 0.47, -0.8, 1, (p) => p.form(yarn.b, leafPath(0.13, 0.06), 0.01), s > 0 ? 0.5 : Math.PI - 0.5);
}

/** A needle that stands in the ground, its eye on top */
function needle(pen: Pen, metal: string, x: number, high: number, lean = 0) {
  pen.at(x, 0, 1, (p) => {
    p.poly(metal, [[-0.016, 0.03], [-0.024, -high + 0.06], [-0.018, -high], [0.018, -high], [0.024, -high + 0.06], [0.016, 0.03]], 0.011);
    p.box(p.look.ink, -0.008, -high + 0.025, 0.016, 0.09, 0.008, 0);
  }, lean);
}
const pin = (pen: Pen, metal: string, head: string, x: number, high: number, lean = 0) => pen.at(x, 0, 1, (p) => {
  p.line(metal, 0.02, [0, 0.02], [0, -high]);
  p.ball(head, 0, -high, 0.06, 0.06, 0, 0.012);
  p.disc(p.look.pale, -0.02, -high - 0.02, 0.015);
}, lean);

function reel(pen: Pen, wood: string, thread: string, w: number, high: number) {
  pen.box(thread, -w * 0.4, -high + 0.05, w * 0.8, high - 0.1, 0.02);
  for (let y = 0.09; y < high - 0.07; y += 0.045) pen.line(deep(pen.look, thread, 0.3), 0.012, [-w * 0.4, -y], [w * 0.4, -y - 0.018]);
  for (const y of [-0.07, -high]) pen.box(wood, -w / 2, y, w, 0.07, 0.015);
}

function thimble(pen: Pen, metal: string, w: number, high: number) {
  const shape = (c: Ctx) => {
    c.moveTo(-w * 0.5, 0);
    c.lineTo(-w * 0.36, -high * 0.8);
    c.quadraticCurveTo(0, -high * 1.16, w * 0.36, -high * 0.8);
    c.lineTo(w * 0.5, 0);
    c.closePath();
  };
  pen.form(metal, shape);
  const dot = deep(pen.look, metal, 0.4);
  for (let j = 0; j < 4; j++) for (let i = 0; i < 5; i++) pen.disc(dot, (i - 2 + (j % 2) * 0.5 - 0.25) * w * 0.17, -high * (0.32 + j * 0.16), w * 0.035);
  pen.box(light(pen.look, metal, 0.5), -w * 0.53, -high * 0.17, w * 1.06, high * 0.17, 0.02);
}

/** Yarn, wound up */
const ball = (pen: Pen, color: string, r: number) => {
  pen.ball(color, 0, 0, r);
  for (const k of [-0.5, 0, 0.5]) pen.arc(deep(pen.look, color, 0.4), r * 0.12, k * r * 0.6, r * 0.3, r * 0.75, -2.4, -0.7);
};
const reelOn = (pen: Pen, x: number, thread: string, wood: string) => pen.at(x, -0.29, 1, (p) => reel(p, wood, thread, 0.17, 0.24));

const button = (pen: Pen, color: string, r: number) => {
  pen.ball(color, 0, 0, r);
  pen.disc(deep(pen.look, color, 0.22), 0, 0, r * 0.7);
  for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) pen.disc(pen.look.ink, x * r * 0.24, y * r * 0.24, r * 0.12);
};

function moth(pen: Pen, wing: string, body: string) {
  for (const s of [-1, 1]) {
    pen.poly(wing, [[0, -0.12], [s * 0.36, -0.3], [s * 0.42, -0.08], [s * 0.2, 0.04], [0, 0.02]]);
    pen.poly(deep(pen.look, wing, 0.16), [[0, -0.02], [s * 0.24, 0.0], [s * 0.26, 0.16], [s * 0.08, 0.14]]);
    pen.ball(body, s * 0.25, -0.15, 0.055, 0.055, 0, 0.012);
    pen.curve(body, 0.014, [[s * 0.02, -0.24], [s * 0.08, -0.36], [s * 0.16, -0.38]]);
  }
  pen.limb(body, [[0, -0.12], [0, 0.15]], [0.055, 0.035]);
  pen.ball(body, 0, -0.18, 0.09, 0.085);
  for (const s of [-1, 1]) {
    pen.disc(pen.look.pale, s * 0.035, -0.19, 0.027);
    pen.disc(pen.look.ink, s * 0.035, -0.185, 0.013);
  }
  pen.arc(pen.look.pale, 0.012, 0, -0.155, 0.03, 0.3, Math.PI - 0.3);
}

/** A sock flat on the ground, 2 wide; its hole is a pond */
function sockPond(pen: Pen, yarn: Yarn, knit: Knit, water: string) {
  const sock = (c: Ctx) => traceSmooth(c, [[-0.98, -0.44], [-0.62, -0.5], [-0.2, -0.46], [0.3, -0.52], [0.78, -0.48], [1.02, -0.3], [0.98, -0.06], [0.6, 0.04], [0.1, 0.03], [-0.3, 0.06], [-0.66, 0.02], [-0.99, 0.06], [-1.04, -0.2]]);
  pen.form(yarn.a, sock);
  pen.clip(sock, () => {
    stitches(pen, knit, yarn, 15, 7, (u, v) => [u * 1.06, 0.1 - v * 0.66]);
    pen.flat(yarn.b, -1.1, -0.6, 0.24, 0.8);
    for (let k = 0; k < 5; k++) pen.line(deep(pen.look, yarn.b, 0.35), 0.016, [-1.08, -0.5 + k * 0.13], [-0.87, -0.5 + k * 0.13]);
    pen.disc(yarn.c, 1.0, -0.24, 0.2, 0.32);
  });
  pen.stroke(deep(pen.look, yarn.a, 0.72), pen.rim, sock);
  const rim: Dot[] = Array.from({ length: 22 }, (_, k): Dot => {
    const t = (k / 22) * TAU;
    const r = k % 2 ? 1.12 : 0.96;
    return [0.02 + Math.cos(t) * 0.58 * r, -0.21 + Math.sin(t) * 0.165 * r];
  });
  pen.blob(deep(pen.look, yarn.a, 0.5), rim, 0.012);
  pen.ball(water, 0.02, -0.2, 0.51, 0.132, 0, 0.012);
  for (const [x, y] of [[-0.24, -0.23], [0.2, -0.17], [0.06, -0.26]]) pen.arc(pen.look.pale, 0.012, x, y, 0.05, 0.3, Math.PI - 0.3);
}

// scheme-mode: semantic — cloth hills and yarn from the foregrounds, warm wood, bg tints the ground
export const darningMushroomVillage: PatternGenerator = {
  name: 'darning-mushroom-village',
  displayName: 'Darning Mushroom Village',
  description:
    'A village lives in the sewing basket: wooden darning mushrooms are its houses, the hole in a sock is a pond, careful grandmothers weave the bridge over it, needles are fences, and a moth has moved in and is watched.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const M = getParam(options, paramDefs, 'mushroomSize');
    const mending = getParam(options, paramDefs, 'mending');
    const villagers = getParam(options, paramDefs, 'villagers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const { pen, halfX, halfY } = stageOf(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.25, 42, 0.014);
    const [slideX, slideY, firstTale, taleStep, firstKnit, knitStep, firstHue] = rolls(forkRand(rand), 7);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    const [across, down] = [2.02 * M, 1.7 * M];
    const [offX, offY] = [(slideX - 0.5) * across, 0.86 + (slideY - 0.5) * 0.5];
    const colors = single ? [0.36, 0.54, 0.76].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const cloths = colors.map((color) => toned(look, color, 0.56));
    const gold = near(look, 44, 0.76);
    const red = near(look, 4, 0.5);
    const metal = lerpColor(ink, pale, 0.76);
    const timber = single ? toned(look, colors[0], 0.68) : lerpColor(near(look, 30, 0.66), '#d8a566', hasWarmth(fgColors) ? 0.5 : 0);
    const TALES = 12;
    const [stride, knitBy] = [pick([1, 5, 7, 11], taleStep), pick([5, 7], knitStep)];

    const firstRow = Math.floor((-halfY - offY) / down);
    for (let row = firstRow; (row - 1) * down + offY < halfY + 0.4; row++) {
      const y0 = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const hue = colors[wrap(row * 2 + Math.floor(firstHue * colors.length), colors.length)];
      const ground = night ? toned(look, lerpColor(bg, hue, 0.4), 0.2 + wrap(row, 2) * 0.05) : lerpColor(lerpColor(bg, pale, 0.3), hue, (single ? 0.24 : 0.36) + wrap(row, 2) * 0.08);
      const hill = (x: number) => Math.sin(x * 0.9 + row * 2.1) * 0.07;
      // A fold of cloth, hemmed along the top
      const back = y0 - 0.42 * M;
      pen.form(ground, (c) => {
        c.moveTo(-halfX - 1, back + 9);
        for (let x = -halfX - 1; x < halfX + 1.3; x += 0.25) c.lineTo(x, back + hill(x));
        c.lineTo(halfX + 1.3, back + 9);
      });
      const thread = lerpColor(ground, night ? pale : ink, 0.42);
      for (let k = Math.floor((-halfX - offX) / 0.13) - 2; k * 0.13 + offX < halfX + 0.2; k++) {
        const x = k * 0.13 + offX;
        pen.line(thread, 0.02, [x, back + hill(x) + 0.07], [x + 0.07, back + hill(x + 0.07) + 0.07]);
      }
      for (let k = Math.floor((-halfX - offX) / 0.3) - 1; k * 0.3 + offX < halfX + 0.2; k++) for (const j of [0, 1, 2]) {
        const [x, y] = [k * 0.3 + offX + (j % 2) * 0.15, back + 0.24 + j * 0.26];
        pen.line(lerpColor(ground, night ? pale : ink, 0.12), 0.026, [x - 0.035, y], [x + 0.035, y]);
        pen.line(lerpColor(ground, night ? pale : ink, 0.12), 0.026, [x, y - 0.035], [x, y + 0.035]);
      }

      const near2: (() => void)[] = [];
      for (let col = Math.floor((-halfX - shift) / across) - 1; (col - 1) * across + shift < halfX; col++) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + across * 0.85) continue;
        const [patch, who, where, plot, turn, crowd] = rolls(cellAt(row, col), 6);
        const cell = col + row * 5;
        const tale = wrap(cell * stride + Math.floor(firstTale * TALES), TALES);
        const pond = tale === 1 || tale === 7;
        const k0 = wrap(cell * 2 + Math.floor(firstHue * 9), colors.length);
        const yarnA = toned(look, colors[k0], single ? [0.42, 0.6, 0.8][wrap(cell, 3)] : 0.55);
        const yarnB = distinct(yarnA, [pale, toned(look, colors[wrap(k0 + 1, colors.length)], 0.72), ink], 90);
        const yarnC = distinct(yarnA, [toned(look, colors[wrap(k0 + 2, colors.length)], 0.66), gold, ink, pale], 80);
        const yarn: Yarn = { a: yarnA, b: wrap(cell, 3) ? yarnB : yarnC, c: wrap(cell, 3) ? yarnC : yarnB };
        const knit = KNITS[wrap(cell * knitBy + Math.floor(firstKnit * KNITS.length), KNITS.length)];
        const there = (k: number) => cellAt(row, col, k)() * 0.999 < villagers;
        const wear = (k: number, more: Partial<Wear> = {}): Wear => ({ ...wearOf(look, wearAt(row, col, k), ground, cloths), ...more });
        const grey = lerpColor(ink, pale, 0.82);
        const grandma = (k: number): Wear => wear(k, { hair: grey, style: 2, legs: 'gown', cloth: 2, build: 1.2 });
        const glasses = (head: Pen) => {
          for (const s of [0.26, 0.74]) head.arc(ink, 0.09, s, 0, 0.23, 0, TAU);
        };
        const folk = (k: number, px: number, py: number, stance: Stance, size = 0.62, more: Partial<Pose> = {}, extra: Extras = {}, as?: Wear, mirror = false) => {
          if (there(k) || (tale === 7 && k === 1)) pen.at(px, py, size, (p) => drawPerson(p, as ?? castOf(look, wearAt(row, col, k), ground, cloths, 0.3, ['mouse', 'hedgehog', 'rabbit', 'mole']), { ...STANCES[stance], ...more }, extra), 0, mirror);
        };
        const yarnOn = (k: number) => cloths[wrap(k0 + k, cloths.length)];

        if (pond) {
          pen.at(x, y0 + 0.12, M * 0.98, (p) => sockPond(p, yarn, knit, near(look, 200, 0.58)));
          const py = y0 + 0.12 - 0.2 * M;
          if (tale === 1) {
            // The bridge is a darn, woven from both sides
            pen.at(x + 0.02, py - 0.03, M, (p) => {
              p.ctx.scale(1, 0.62);
              darn(p, pale, red, 6, 0.42);
              for (const s of [-1, 1]) for (const j of [-1, 0, 1]) p.line(pale, 0.02, [s * 0.2, j * 0.13], [s * 0.56, j * 0.15]);
            });
            for (const s of [-1, 1]) folk(s + 2, x + s * 0.66 * M, y0 + 0.0, 'kneel', 0.72, { mood: 'shut', hands: [[0.26, -0.24], [0.32, -0.3]] }, { head: glasses, held: [null, (p) => {
              p.line(metal, 0.022, [-0.12, -0.1], [0.12, 0.1]);
              p.curve(red, 0.014, [[-0.12, -0.1], [-0.2, 0], [-0.1, 0.12], [0.1, 0.16]]);
            }] }, grandma(s + 2), s > 0);
          } else {
            // A button is a boat, a pin is its mast
            pen.at(x - 0.05, py + 0.02, M, (p) => {
              p.ball(yarnOn(1), 0, -0.02, 0.22, 0.07);
              p.disc(deep(look, yarnOn(1), 0.25), 0, -0.035, 0.17, 0.045);
              p.line(metal, 0.018, [0.09, -0.04], [0.09, -0.62]);
              p.poly(pale, [[0.12, -0.58], [0.12, -0.16], [0.36, -0.2]]);
              p.ball(red, 0.09, -0.64, 0.04, 0.04, 0, 0.01);
            });
            folk(1, x - 0.14 * M, py, 'sit', 0.6, { hip: [0, -0.1], neck: [0, -0.42], feet: [[0.2, -0.02], [0.24, 0]], hands: [[0.16, -0.24], [0.22, -0.3]], mood: 'laugh' });
            folk(2, x + 0.76 * M, y0 + 0.02, 'wave', 0.6);
            pen.at(x - 0.8 * M, y0 + 0.02, M, (p) => pin(p, metal, gold, 0, 0.5, -0.08));
          }
          continue;
        }

        const house = tale === 3 ? 0.97 : 0.92 + turn * 0.12;
        const hx = x + (where - 0.5) * 0.12;
        const rug = distinct(yarnA, [cloths[wrap(k0 + 2, cloths.length)], cloths[wrap(k0 + 1, cloths.length)], red, pale], 70);
        pen.disc(ink + '26', hx + 0.08, y0 + 0.01, 0.52 * M, 0.06);
        pen.at(hx, y0, M * house, (p) => {
          mushroom(p, lerpColor(timber, [ink, pale, near(look, 14, 0.5)][wrap(cell, 3)], 0.1), yarn, knit, rug, lerpColor(gold, pale, 0.3), wrap(cell, 3));
          if (tale === 0 || patch * 0.999 < mending) {
            const [u, v] = tale === 0 ? [0.3, 0.34] : [(plot - 0.5) * 0.9, 0.3 + who * 0.26];
            const [dx, dy] = onCap(u, v);
            const threads = [pale, gold, ...cloths, red];
            const from = (k: number) => threads.map((_, i) => threads[wrap(i + k, threads.length)]);
            const one = distinct(yarn.a, [...from(cell), pale, ink], 100);
            p.at(dx, dy, 1, (q) => darn(q, one, distinct(one, [...from(cell + 2).filter((color) => color !== yarn.a), ink, pale], 90), q.pixel > 90 ? 6 : 4, tale === 0 ? 0.42 : 0.3 + plot * 0.12), (plot - 0.5) * 0.5 + u * 0.3);
          }
        });
        const [side, sm] = [turn < 0.5 ? -1 : 1, M];
        const fx = hx + side * 0.7 * sm;
        const fy = y0 + 0.14;
        if (tale === 0) {
          // The roof needs a stitch
          near2.push(() => {
            const lx = hx + 0.52 * sm;
            for (const s of [-1, 1]) pen.line(deep(look, timber, 0.4), 0.034, [lx + s * 0.08, y0 + 0.06], [lx - 0.05 + s * 0.07, y0 - 1.02 * sm]);
            for (let j = 0; j < 7; j++) pen.line(deep(look, timber, 0.4), 0.026, [lx - 0.08 - j * 0.006, y0 - 0.06 - j * 0.14 * sm], [lx + 0.08 - j * 0.006, y0 - 0.06 - j * 0.14 * sm]);
            folk(1, lx + 0.03, y0 - 0.42 * sm, 'climb', 0.7, { mood: 'shut' }, { head: glasses, held: [(p) => {
              p.line(metal, 0.028, [-0.14, -0.14], [0.12, 0.12]);
              p.curve(red, 0.016, [[-0.14, -0.14], [-0.3, 0], [-0.2, 0.3], [-0.05, 0.5]]);
            }, null] }, grandma(1), true);
          });
        } else if (tale === 2) {
          pen.at(fx, fy, sm, (p) => reel(p, timber, yarnOn(1), 0.42, 0.52));
          folk(1, fx, fy - 0.52 * sm, 'cheer', 0.5, {}, {}, wear(1, { child: true }));
          near2.push(() => {
            pen.curve(yarnOn(1), 0.026, [[fx - side * 0.15, fy - 0.2], [fx - side * 0.5, fy + 0.02], [fx - side * 0.75, fy - 0.12], [fx - side * 1.02, fy - 0.2]]);
            folk(2, fx - side * 1.1, fy + 0.03, 'run', 0.54, {}, {}, wear(2, { child: true }), side > 0);
          });
        } else if (tale === 3) {
          // The new neighbour, and the neighbourhood watch
          pen.at(hx + 0.12, y0 - 1.66 * M * house, 1, (p) => {
            moth(p, lerpColor(gold, pale, 0.5), deep(look, timber, 0.45));
            p.box(red, 0.16, 0.02, 0.2, 0.14, 0.02);
          }, 0.08);
          for (const s of [-1, 1]) folk(s + 2, hx + s * 0.68 * sm, fy, 'think', 0.62, { face: 1, nod: -0.42, mood: 'open', hands: [[0.12, -0.5], [0.16, -0.88]] }, { held: [null, (p) => {
            p.limb(ink, [[-0.03, 0.02], [0.08, -0.05]], [0.035, 0.045], 0);
          }] }, undefined, s > 0);
        } else if (tale === 4) {
          // Soup in the thimble
          pen.at(fx, fy, sm, (p) => {
            for (const s of [-1, 1]) p.line(deep(look, timber, 0.5), 0.05, [s * 0.14, 0.02], [-s * 0.1, -0.06]);
            p.poly(gold, [[-0.1, -0.03], [-0.05, -0.17], [0, -0.07], [0.05, -0.18], [0.1, -0.03]], 0.01);
            p.at(0, -0.14, 1, (q) => q.at(0, -0.36, 1, (z) => thimble(z, metal, 0.42, 0.38), Math.PI));
            for (const k of [-0.09, 0.06]) p.curve(pale, 0.024, [[k, -0.55], [k + 0.05, -0.65], [k - 0.02, -0.76]]);
          });
          folk(1, fx - side * 0.42, fy + 0.02, 'show', 0.6, {}, { held: [null, (p) => p.line(timber, 0.03, [0, 0.03], [0.14, -0.1])] }, undefined, side < 0);
        } else if (tale === 5) {
          near2.push(() => {
            pen.at(fx, fy - 0.17, 1, (p) => ball(p, yarnOn(1), 0.23));
            pen.curve(yarnOn(1), 0.026, [[fx - side * 0.1, fy + 0.05], [fx - side * 0.5, fy + 0.09], [fx - side * 0.9, fy], [fx - side * 1.4, fy + 0.07]]);
            folk(1, fx - side * 0.5, fy + 0.02, 'run', 0.56, {}, {}, { ...dressed(look, wearAt(row, col, 1), ground, 'mouse', cloths) }, side < 0);
          });
        } else if (tale === 6) {
          for (const s of [-1, 1]) pen.at(hx + s * 0.74 * sm, fy, sm, (p) => pin(p, metal, s < 0 ? gold : red, 0, 0.74, s * 0.05));
          folk(1, hx - 0.62 * sm, fy + 0.03, 'walk', 0.6, {}, {}, wear(1, { legs: 'skirt' }));
          folk(2, hx - 0.36 * sm, fy + 0.03, 'walk', 0.62, { mood: 'laugh' }, {}, wear(2, { legs: 'trousers' }));
        } else if (tale === 8) {
          // Down the roof on a button
          const [bx, by] = onCap(-0.62, 0.6);
          pen.at(hx + bx * M * house, y0 + by * M * house - 0.02, 1, (p) => {
            p.ball(yarnOn(2), 0, 0, 0.18, 0.05);
            if (there(1)) p.at(0.02, 0.0, 0.56, (q) => drawPerson(q, wear(1, { child: true }), { hip: [0, -0.08], neck: [0.02, -0.4], hands: [[-0.2, -0.66], [0.2, -0.64]], feet: [[-0.2, 0], [-0.24, 0.02]], legs: [1, 1], face: 0, mood: 'laugh' }));
          }, -0.72);
          pen.at(hx - 0.86 * sm, fy, 1, (p) => {
            for (const [dx, tone] of [[-0.12, yarnOn(1)], [0.12, red], [0, gold]] as const) p.at(dx, -0.09 - (dx ? 0 : 0.12), 1, (q) => ball(q, tone, 0.12));
          });
          folk(2, hx + 0.72 * sm, fy, 'cheer', 0.6);
        } else if (tale === 9) {
          // A swing from a safety pin
          near2.push(() => pen.at(hx + side * 0.86 * sm, fy, sm, (p) => {
            p.stroke(metal, 0.036, (c) => {
              c.moveTo(-0.22, 0.02);
              c.lineTo(-0.18, -0.86);
              c.quadraticCurveTo(0, -1.06, 0.18, -0.86);
              c.lineTo(0.22, 0.02);
            });
            p.box(red, -0.26, -0.98, 0.52, 0.12, 0.06);
            for (const s of [-1, 1]) p.line(ink, 0.014, [s * 0.09, -0.86], [s * 0.1, -0.2]);
            p.box(timber, -0.14, -0.22, 0.28, 0.04);
            if (there(1)) p.at(0, -0.21, 0.52, (q) => drawPerson(q, wear(1, { child: true, legs: 'skirt' }), { hip: [0, -0.06], neck: [0, -0.38], arms: [-1, 1], hands: [[-0.17, -0.42], [0.17, -0.42]], feet: [[-0.07, 0.3], [0.07, 0.32]], face: 0, mood: 'laugh' }));
          }));
        } else if (tale === 10) {
          // Where the wool comes from
          near2.push(() => pen.at(fx, fy, sm, (p) => p.at(0, 0, 1, (q) => {
            for (const lx of [-0.14, -0.04, 0.08, 0.18]) q.line(ink, 0.045, [lx, -0.16], [lx, 0]);
            for (const [bx, by, r] of [[-0.18, -0.26, 0.13], [-0.04, -0.34, 0.15], [0.12, -0.33, 0.14], [0.2, -0.22, 0.12], [0, -0.2, 0.16], [-0.12, -0.18, 0.12]]) q.ball(pale, bx, by, r);
            for (const [bx, by, r] of [[-0.18, -0.26, 0.12], [-0.04, -0.34, 0.14], [0.12, -0.33, 0.13], [0.2, -0.22, 0.11], [0, -0.22, 0.18]]) q.disc(pale, bx, by, r);
            q.at(-0.27, -0.38, 0.12, (z) => drawBeast(z, beastOf(look, 'sheep'), 'shut', -1), 0, false, 0.1);
          }, 0, side < 0)));
          folk(1, hx - side * 0.68 * sm, fy, 'hold', 0.62, { mood: 'shut' }, { chest: (p) => {
            for (const s of [-1, 1]) p.line(metal, 0.02, [s * 0.16, 0.12], [-s * 0.06, 0.3]);
            p.box(yarnOn(1), -0.09, 0.26, 0.18, 0.24, 0.02);
          } });
        } else {
          // The snail post on button wheels
          near2.push(() => pen.at(fx + side * 0.05, fy, sm, (p) => p.at(0, 0, 1, (q) => {
            q.box(timber, -0.26, -0.3, 0.44, 0.14, 0.02);
            reelOn(q, -0.14, yarnOn(1), timber);
            reelOn(q, 0.06, red, timber);
            for (const wx of [-0.18, 0.1]) q.at(wx, -0.1, 1, (z) => button(z, yarnOn(2), 0.1));
            q.line(ink, 0.016, [0.18, -0.24], [0.4, -0.2]);
            const skin = lerpColor(gold, pale, 0.4);
            q.limb(skin, [[0.3, -0.03], [0.5, -0.04], [0.66, -0.06], [0.7, -0.22]], [0.02, 0.04, 0.045, 0.05]);
            for (const ex of [0.67, 0.76]) {
              q.line(skin, 0.02, [0.7, -0.24], [ex, -0.36]);
              q.ball(ink, ex, -0.37, 0.018, 0.018, 0, 0);
            }
            q.ball(yarnOn(1), 0.46, -0.18, 0.15);
            q.arc(pale, 0.022, 0.46, -0.18, 0.08, 0.4, 5);
          }, 0, side > 0)));
          folk(1, hx - side * 0.66 * sm, fy, 'wave', 0.62);
        }
        if (crowd < 0.45 && tale !== 3 && tale !== 6) folk(9, hx + 0.02, y0 + 0.2, 'walk', 0.56, {}, {}, undefined, who < 0.5);
      }
      for (const draw of near2) draw();
      // The fence of needles along the front, with gaps
      for (let i = Math.floor((-halfX - shift) / across) - 1; (i - 1) * across + shift < halfX; i++) {
        const [open, kind] = rolls(cellAt(row, i, 40), 2);
        const x = shift + (i + 0.5) * across;
        const y = y0 + 0.3 * M;
        if (open < 0.68) {
          const n = 5;
          pen.at(x, y, M, (p) => {
            for (let k = 0; k < n; k++) needle(p, metal, (k - (n - 1) / 2) * 0.17, 0.46 + (k % 2) * 0.05, (k - 2) * 0.02);
            p.curve(red, 0.024, Array.from({ length: n }, (_, k): Dot => [(k - (n - 1) / 2) * 0.17, -0.32 + (k % 2) * 0.05]));
            p.curve(red, 0.024, Array.from({ length: n }, (_, k): Dot => [(k - (n - 1) / 2) * 0.17, -0.16 - (k % 2) * 0.04]));
          });
        } else pen.at(x, y, M, (p) => {
          if (kind < 0.5) {
            thimble(p, metal, 0.32, 0.3);
            for (const [fx, t] of [[-0.06, -0.3], [0.06, 0.25]] as const) p.at(0, -0.26, 1, (q) => pin(q, metal, t < 0 ? red : gold, fx, 0.26, t));
          } else for (const [k, dx] of [[0, -0.16], [1, 0.02], [2, 0.18]]) pin(p, metal, cloths[wrap(i + k, cloths.length)], dx, 0.3 + (k % 2) * 0.12, (k - 1) * 0.14);
        });
      }
    }
    ctx.restore();
  },
};
