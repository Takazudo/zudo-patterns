import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'starSize', label: 'Star Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'planting', label: 'Planting', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'builders', label: 'Builders', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.7 }),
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
  /** Too small to show cuffs, soles and rims inside the figure */
  const tiny = pixel < 34;

  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start = at(0.16, front ? side * 0.074 * build : side * way * 0.026);
    const joint = elbow(start, hands[i], 0.168, 0.162, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.16);
    if (!tiny || sleeve <= 0.6) pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
    if (sleeve > 0) pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], sleeve * 0.82)] : [start, between(start, joint, sleeve * 1.7)], [0.046 * thin, 0.038 * thin, 0.034 * thin]);
    pen.ball(skin, hands[i][0], hands[i][1], 0.034, 0.034, 0, tiny ? 0 : undefined);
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
    if (tiny) {
      pen.disc(shoe, ankle[0] + (front ? 0 : way * 0.02), ankle[1] - 0.012, 0.05, 0.03);
      return;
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
  arm(0);
  leg(0);
  leg(1);
  if (wear.legs === 'skirt' || wear.legs === 'robe') {
    const robe = wear.legs === 'robe';
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const drop = robe ? Math.max(feet[0][1], feet[1][1]) - 0.02 : Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const [f0, f1] = robe ? [Math.min(feet[0][0], feet[1][0]) - 0.05, Math.max(feet[0][0], feet[1][0]) + 0.05] : [0, 0];
    const [x0, x1] = [Math.min(a[0] - 0.05, hip[0] - 0.13 * build, hip[0] + f0), Math.max(b[0] + 0.05, hip[0] + 0.13 * build, hip[0] + f1)];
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
  pen.limb(skin, [at(0.08, 0), at(-0.16, 0)], [0.038, 0.036]);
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
  const size = wear.beast ? 0.145 : wear.child ? 0.15 : 0.128;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    if (wear.beast) beastHead(head, wear.beast, face, mood);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

const STANCES = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.48], [0.23, -1.04]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'laugh' },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.23, -1.04], [0.23, -1.04]], feet: [[-0.1, 0], [0.1, 0]], face: 0, mood: 'laugh' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.12, -0.48], [0.3, -0.9]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  walk: { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[-0.13, -0.5], [0.2, -0.54]], feet: [[-0.17, -0.03], [0.14, 0]] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  carry: { hip: [0, -0.45], neck: [0.02, -0.77], hands: [[0.06, -1.09], [-0.1, -1.09]], feet: [[-0.15, -0.02], [0.13, 0]], arms: [1, -1], mood: 'puff' },
  push: { hip: [-0.16, -0.42], neck: [0.06, -0.68], hands: [[0.34, -0.72], [0.34, -0.6]], feet: [[-0.42, 0], [-0.08, 0]], mood: 'puff' },
  pull: { hip: [-0.1, -0.42], neck: [-0.22, -0.72], hands: [[0.16, -0.62], [0.1, -0.58]], feet: [[0.18, 0], [0.04, 0]], mood: 'puff' },
  hold: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.22, -0.62], [0.24, -0.58]], feet: [[-0.07, 0], [0.08, 0]] },
  look: { hip: [-0.02, -0.46], neck: [0.02, -0.78], hands: [[0.2, -0.92], [0.24, -0.88]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, 1] },
  sit: { hip: [0, -0.04], neck: [0, -0.36], hands: [[0.16, -0.14], [0.2, -0.1]], feet: [[0.24, 0.26], [0.2, 0.28]] },
  sitFront: { hip: [0, -0.04], neck: [0, -0.36], hands: [[-0.15, -0.12], [0.15, -0.12]], feet: [[-0.09, 0.26], [0.09, 0.26]], face: 0 },
  floor: { hip: [0, -0.06], neck: [-0.03, -0.38], hands: [[0.16, -0.18], [0.2, -0.14]], feet: [[0.34, -0.03], [0.3, 0]], legs: [-1, -1] },
  bend: { hip: [-0.06, -0.44], neck: [0.18, -0.62], hands: [[0.3, -0.34], [0.34, -0.3]], feet: [[-0.09, 0], [0.09, 0]] },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.22, -0.98], [0.24, -0.76]], feet: [[0.05, -0.12], [-0.02, 0]] },
  row: { hip: [0, -0.04], neck: [-0.08, -0.35], hands: [[0.2, -0.28], [0.22, -0.24]], feet: [[0.3, 0.06], [0.28, 0.08]], legs: [-1, -1] },
} satisfies Record<string, Pose>;

type Stance = keyof typeof STANCES;

/** A stance with a few parts changed */
const posed = (stance: Stance, change: Partial<Pose> = {}): Pose => ({ ...STANCES[stance], ...change });

// ── Animals ─────────

type Species = 'bear' | 'fox' | 'cat' | 'rabbit' | 'mouse' | 'pig' | 'lion' | 'goat' | 'sheep' | 'cow' | 'dog' | 'monkey' | 'elephant' | 'frog' | 'badger' | 'penguin' | 'owl' | 'duck' | 'croc' | 'camel' | 'horse' | 'hen' | 'mongoose' | 'mole';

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

const EARS: Partial<Record<Species, 'round' | 'big' | 'point' | 'long' | 'flop' | 'side'>> = {
  bear: 'round', monkey: 'round', badger: 'round', lion: 'round', mongoose: 'round', mouse: 'big', fox: 'point', cat: 'point', pig: 'point', horse: 'point',
  rabbit: 'long', dog: 'flop', goat: 'side', sheep: 'side', cow: 'side', camel: 'side',
};

function beastEars(pen: Pen, { species, base, pink }: Coat, lean: number) {
  const { look } = pen;
  const kind = EARS[species];
  if (species === 'elephant') for (const s of [-1, 1]) pen.blob(deep(look, base, 0.1), [[s * 0.6 + lean, -0.75], [s * 1.35 + lean, -1.05], [s * 1.85 + lean, -0.3], [s * 1.5 + lean, 0.6], [s * 0.8 + lean, 0.5]]);
  if (!kind) return;
  for (const s of [-1, 1]) {
    if (kind === 'round') {
      pen.ball(base, s * 0.72 + lean, -0.68, 0.36);
      pen.disc(pink, s * 0.72 + lean, -0.66, 0.19);
    } else if (kind === 'big') {
      pen.ball(base, s * 0.9 + lean, -0.74, 0.6);
      pen.disc(pink, s * 0.9 + lean, -0.72, 0.38);
    } else if (kind === 'point') {
      const h = species === 'pig' ? 1.1 : 1.38;
      pen.form(base, (c) => {
        c.moveTo(s * 0.98 + lean, -0.1);
        c.quadraticCurveTo(s * 1.12 + lean, -0.8, s * 0.9 + lean, -h);
        c.quadraticCurveTo(s * 0.44 + lean, -1.08, s * 0.14 + lean, -0.74);
        c.closePath();
      });
      pen.facet(pink, [s * 0.8 + lean, -0.6], [s * 0.82 + lean, -h * 0.82], [s * 0.42 + lean, -0.84]);
    } else if (kind === 'long') {
      const tip = s > 0 ? -1.75 : -2.05;
      pen.limb(base, [[s * 0.34 + lean, -0.6], [s * 0.42 + lean, -1.3], [s * 0.56 + lean + (s > 0 ? 0.3 : 0), tip]], [0.24, 0.3, 0.14]);
      pen.limb(pink, [[s * 0.36 + lean, -0.8], [s * 0.43 + lean, -1.3], [s * 0.52 + lean + (s > 0 ? 0.2 : 0), tip + 0.2]], [0.1, 0.14, 0.05], 0);
    } else if (kind === 'side') pen.limb(base, [[s * 0.75 + lean, -0.34], [s * 1.2 + lean, -0.38], [s * 1.52 + lean, -0.16]], [0.17, 0.22, 0.05]);
  }
}

/** Head of an animal with a radius of one. Looks to the left (-1), to us (0) or to the right (1). */
function beastHead(pen: Pen, coat: Coat, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => beastHead(other, coat, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const { species, base, soft, mark, pink } = coat;
  const front = face === 0;
  const lean = front ? 0 : -0.16;
  const cx = front ? 0 : 0.34;
  const feature = distinct(base, [look.ink, look.pale], 95);
  const nose = distinct(soft, [look.ink, look.pale], 95);
  if (species === 'lion') {
    for (let i = 0; i < 13; i++) pen.ball(mark, ...polar(1.12, (i / 13) * TAU, lean, 0), 0.42);
    pen.disc(mark, lean, 0, 1.2);
  }
  if (species === 'sheep') for (let i = 0; i < 9; i++) pen.ball(mark, ...polar(0.86, Math.PI * (0.8 + i * 0.175), lean, -0.1), 0.42);
  beastEars(pen, coat, lean);
  if (species === 'goat') for (const s of [-1, 1]) pen.limb(mark, [[s * 0.3 + lean, -0.7], [s * 0.42 + lean - 0.1, -1.35], [s * 0.78 + lean - 0.3, -1.8]], [0.19, 0.15, 0.04]);
  if (species === 'cow') for (const s of [-1, 1]) pen.limb(mark, [[s * 0.5 + lean, -0.72], [s * 0.96 + lean, -0.92], [s * 1.02 + lean, -1.34]], [0.15, 0.13, 0.04]);
  if (species === 'hen') for (const [x, r] of [[-0.3, 0.24], [0.02, 0.32], [0.34, 0.24]]) pen.ball(pink, x, -1, r);
  const long = species === 'horse' || species === 'camel' || species === 'goat' || species === 'cow';
  if (species === 'croc' && !front) pen.blob(base, [[-0.8, -0.3], [-0.3, -0.8], [0.4, -0.6], [1.2, -0.12], [2.1, -0.1], [2.25, 0.25], [1.9, 0.5], [0.6, 0.62], [-0.5, 0.6]]);
  else if (species === 'frog') {
    for (const s of [-1, 1]) pen.ball(base, s * 0.55 + (front ? 0 : 0.1), -0.68, 0.38);
    pen.ball(base, 0, 0.08, 1.12, 0.78);
  } else if (species === 'fox' || species === 'mongoose') pen.blob(base, front ? [[0, -0.86], [0.7, -0.66], [1.02, 0], [0.5, 0.62], [0, 0.98], [-0.5, 0.62], [-1.02, 0], [-0.7, -0.66]] : [[-0.1, -0.86], [0.55, -0.62], [0.8, -0.05], [1.5, 0.42], [0.9, 0.74], [0, 0.84], [-0.86, 0.5], [-1, -0.2], [-0.7, -0.68]]);
  else pen.ball(base, 0, 0, long ? 0.84 : 0.98, long ? 0.88 : 0.93);
  if (species === 'sheep' || species === 'camel') for (const [x, r] of [[-0.42, 0.34], [0, 0.42], [0.4, 0.32]]) pen.ball(mark, x + lean, -0.84, r);
  if (species === 'horse') pen.limb(mark, [[-0.1 + lean, -1.05], [0.05 + lean, -0.6], [0.2 + lean, -0.25]], [0.3, 0.26, 0.05]);
  // Marks and muzzle
  const face2 = (x: number) => (front ? x : 0.34 + x * 0.72);
  if (species === 'badger') {
    pen.clip((c) => c.ellipse(0, 0, 0.98, 0.93, 0, 0, TAU), () => {
      pen.flat(soft, cx - 1.2, -1, 2.4, 2);
      for (const s of [-1, 1]) pen.limb(mark, [[cx + s * 0.62, -1], [cx + s * 0.42, -0.1], [cx + s * 0.3, 0.6]], [0.24, 0.26, 0.1], 0);
    });
  }
  if (species === 'fox' || species === 'mongoose') {
    const trace = (c: Ctx) => traceSmooth(c, front ? [[-1.02, 0.05], [-0.42, 0.08], [0, 0.42], [0.42, 0.08], [1.02, 0.05], [0.5, 0.64], [0, 0.98], [-0.5, 0.64]] : [[-0.9, 0.36], [-0.2, 0.12], [0.6, 0.38], [1.5, 0.44], [0.9, 0.74], [0, 0.84]]);
    pen.form(soft, trace, 0);
    pen.ball(nose, front ? 0 : 1.46, front ? 0.72 : 0.38, 0.17, 0.14, 0, 0);
  } else if (species === 'monkey') {
    for (const s of [-1, 1]) pen.disc(soft, face2(s * 0.34), -0.08, 0.42, 0.44);
    pen.disc(soft, cx, 0.4, 0.62, 0.42);
    for (const s of [-1, 1]) pen.disc(nose, cx + s * 0.09, 0.2, 0.05);
  } else if (species === 'penguin' || species === 'owl' || species === 'duck' || species === 'hen') {
    if (species === 'penguin' || species === 'owl') for (const s of [-1, 1]) pen.disc(soft, face2(s * 0.38), 0, species === 'owl' ? 0.5 : 0.42, species === 'owl' ? 0.5 : 0.56);
    if (species === 'owl') for (const s of [-1, 1]) pen.poly(base, [[s * 0.4 + lean, -0.76], [s * 0.92 + lean, -1.3], [s * 0.92 + lean, -0.4]]);
    const beak = species === 'hen' ? mark : pink;
    if (front) pen.form(beak, (c) => c.ellipse(0, 0.36, species === 'duck' ? 0.52 : 0.24, 0.24, 0, 0, TAU));
    else if (species === 'duck') pen.blob(beak, [[0.7, 0.05], [1.2, 0.22], [1.7, 0.2], [1.66, 0.46], [0.8, 0.56]]);
    else pen.poly(beak, [[0.78, 0.02], [1.5, 0.32], [0.72, 0.5]]);
    if (species === 'hen') pen.ball(pink, front ? 0 : 0.8, 0.82, 0.17, 0.26);
  } else if (species === 'pig') {
    pen.ball(pink, front ? 0 : 0.78, 0.26, front ? 0.42 : 0.34, 0.33);
    for (const s of [-1, 1]) pen.disc(deep(look, pink, 0.55), (front ? 0 : 0.84) + s * 0.13, 0.26, 0.07, 0.11);
  } else if (species === 'elephant') {
    pen.limb(base, front ? [[0, 0.1], [0.04, 0.8], [0.34, 1.3], [0.72, 1.16]] : [[0.62, 0.1], [1.08, 0.7], [1.2, 1.3], [1.62, 1.42]], [0.36, 0.28, 0.2, 0.15]);
    for (let i = 0; i < 3; i++) pen.line(deep(look, base, 0.35), 0.05, front ? [-0.2, 0.5 + i * 0.2] : [0.72 + i * 0.12, 0.6 + i * 0.22], front ? [0.18, 0.5 + i * 0.2] : [1.08 + i * 0.08, 0.5 + i * 0.22]);
  } else if (species === 'croc') {
    if (front) pen.ball(light(look, base, 0.2), 0, 0.45, 0.76, 0.42);
    const [from, to, y] = front ? [-0.6, 0.6, 0.52] : [0.5, 2, 0.3];
    for (let i = 0; i < 6; i++) pen.facet(look.pale, [mix(from, to, i / 6), y], [mix(from, to, (i + 1) / 6), y], [mix(from, to, (i + 0.5) / 6), y + 0.2]);
    pen.line(feature, 0.07, [from, y], [to, y]);
  } else if (species !== 'frog' && species !== 'badger') {
    const [mx, my, rx, ry] = long ? [front ? 0 : 0.62, 0.48, 0.62, 0.46] : species === 'mouse' || species === 'mole' ? [front ? 0 : 0.72, 0.32, 0.36, 0.26] : [front ? 0 : 0.58, 0.34, 0.5, 0.38];
    pen.ball(soft, mx, my, rx, ry, 0, front ? 0 : undefined);
    if (long) for (const s of [-1, 1]) pen.disc(nose, mx + (front ? 0 : 0.2) + s * 0.2, my - 0.1, 0.07, 0.09);
    else pen.disc(species === 'mouse' || species === 'mole' || species === 'rabbit' ? pink : nose, mx + (front ? 0 : rx * 0.66), my - ry * 0.55, 0.19, 0.14);
  } else if (species === 'badger') pen.disc(nose, front ? 0 : 0.72, 0.42, 0.2, 0.15);
  if (species === 'dog') for (const s of [-1, 1]) pen.blob(mark, [[s * 0.5 + lean, -0.86], [s * 1.02 + lean, -0.72], [s * 1.3 + lean, 0], [s * 1.16 + lean, 0.56], [s * 0.86 + lean, 0.3], [s * 0.78 + lean, -0.36]]);
  // Eyes
  const eyeY = species === 'frog' ? -0.72 : -0.12;
  for (const s of [-1, 1]) {
    const x = species === 'frog' ? s * 0.55 + (front ? 0 : 0.1) : species === 'croc' && !front ? 0.02 + s * 0.24 : face2(s * 0.38);
    const y = species === 'croc' && !front ? -0.44 : eyeY;
    const dark = species === 'badger' ? distinct(mark, [look.pale, look.ink], 95) : species === 'penguin' || species === 'owl' || species === 'monkey' ? nose : feature;
    if (species === 'frog') pen.disc(look.pale, x, y, 0.26);
    const tone = species === 'frog' ? distinct(look.pale, [look.ink, base], 95) : dark;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.1, x, mood === 'sleep' ? y - 0.05 : y + 0.08, 0.15, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(tone, x, y, 0.11, 0.14);
  }
  // Mouth
  const lip = species === 'frog' ? feature : nose;
  if (['penguin', 'owl', 'duck', 'hen', 'croc', 'elephant', 'pig'].includes(species)) return;
  const [ux, uy] = species === 'frog' ? [front ? 0 : 0.2, 0.2] : front ? [0, long ? 0.6 : species === 'fox' || species === 'mongoose' ? 0.5 : 0.42] : [long ? 0.7 : species === 'fox' || species === 'mongoose' ? 1 : 0.66, long ? 0.66 : species === 'fox' || species === 'mongoose' ? 0.52 : 0.44];
  if (mood === 'laugh' || mood === 'open') pen.form(lip, (c) => c.ellipse(ux, uy + 0.12, 0.17, mood === 'open' ? 0.14 : 0.18, 0, 0, TAU), 0);
  else pen.arc(lip, 0.075, ux, uy - 0.02, species === 'frog' ? 0.6 : 0.2, 0.15 * Math.PI, 0.85 * Math.PI);
}

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

/** The palette's colour closest to a hue, with one brightness for light palettes and one for dark ones */
const toner = (look: Look) => (hue: number, day: number, dark = day) => near(look, hue, look.night ? dark : day);

/** Dots of an even size along a line */
function dotted(pen: Pen, color: string, points: readonly Dot[], size: number, gap: number) {
  const spots = sampleLimb(points, [0], 14);
  let left = 0;
  pen.ctx.fillStyle = color;
  pen.ctx.beginPath();
  for (let i = 1; i < spots.length; i++) {
    const [a, b] = [spots[i - 1], spots[i]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (; left < long; left += gap) {
      const [x, y] = [mix(a[0], b[0], left / long), mix(a[1], b[1], left / long)];
      pen.ctx.moveTo(x + size, y);
      pen.ctx.arc(x, y, size, 0, TAU);
    }
    left -= long;
  }
  pen.ctx.fill();
}

/** Middle of the hole in the vault */
const HOLE = -1.09;

/** The sun is the same for everybody: so far a beam moves aside for each unit it falls */
const SLOPE = 0.46;

/** Where the beam through the hole of a bay has got to at this height */
const along = (y: number) => (y - HOLE) * SLOPE;
const star = (r: number, x = 0, y = 0, points = 8, inner = 0.62, turn = 0): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, (i / points) * Math.PI + turn, x, y));

/**
 * The plan: octagons and squares that fill the plane, with sides of one unit. From the middle of each side two bands
 * start at 45°, which gives an eight-pointed star in each octagon and a four-pointed one in each square. A band goes
 * over at one crossing and under at the next.
 */
const STEP = 1 + Math.SQRT2;
const TIP = STEP / 2;
const BEND = 0.9239;
const SMALL_TIP = 0.5;
const SMALL_BEND = Math.SQRT1_2 / 2;

const starPoints = (count: number, tip: number, bend: number, turn: number): Dot[] =>
  Array.from({ length: count * 2 }, (_, i) => polar(i % 2 ? bend : tip, turn + (i / count) * Math.PI));

interface Garden {
  look: Look;
  hedge: string;
  water: string;
  pale: string;
  path: string;
  earth: string;
  lawns: readonly string[];
  blooms: readonly string[];
  gold: string;
  wood: string;
  shade: string;
  line: string;
  turn: number;
}

const polygon = (points: readonly Dot[], x = 0, y = 0) => (c: Ctx) => {
  for (const [i, [px, py]] of points.entries()) c[i ? 'lineTo' : 'moveTo'](x + px, y + py);
  c.closePath();
};

// ── Things with a height, seen from the front and a little from above, on y = 0 ─────────

const shadow = (pen: Pen, garden: Garden, w: number, long = 1.6) => pen.facet(garden.shade, [-w, -0.02], [w, 0.03], [w + long * 0.62, long * 0.26], [w * 0.2 + long * 0.62, long * 0.34]);

function tree(pen: Pen, garden: Garden, k: number, h: number) {
  const { look, hedge, blooms, wood, gold } = garden;
  shadow(pen, garden, h * 0.12, h * 0.8);
  if (k % 3 === 0) { // Cypress
    pen.limb(wood, [[0, 0], [0, -h * 0.2]], [h * 0.05]);
    pen.blob(deep(look, hedge, 0.16), [[0, -h * 1.1], [h * 0.17, -h * 0.6], [h * 0.15, -h * 0.18], [0, -h * 0.08], [-h * 0.15, -h * 0.18], [-h * 0.17, -h * 0.6]]);
    pen.limb(light(look, hedge, 0.2), [[-h * 0.05, -h * 0.76], [-h * 0.08, -h * 0.4]], [0.006, 0.014], 0);
    return;
  }
  pen.limb(wood, [[0, 0], [0, -h * 0.5]], [h * 0.055, h * 0.045]);
  const crown = k % 3 === 1 ? hedge : light(look, hedge, 0.2);
  pen.blob(crown, Array.from({ length: 11 }, (_, i) => polar(h * (0.32 + (i % 2) * 0.05), (i / 11) * TAU, 0, -h * 0.72)));
  pen.disc(light(look, crown, 0.18), -h * 0.09, -h * 0.8, h * 0.15, h * 0.11);
  const fruit = k % 3 === 1 ? gold : blooms[wrap(k, blooms.length)];
  for (const [x, y] of [[-0.16, -0.62], [0.05, -0.86], [0.17, -0.68], [-0.03, -0.62], [-0.2, -0.82]]) pen.ball(fruit, x * h, y * h, h * 0.05, undefined, 0, 0.008);
}

function pavilion(pen: Pen, garden: Garden, k: number) {
  const { look, pale, gold, blooms, path } = garden;
  const [dome, wall] = [blooms[wrap(k, blooms.length)], pale];
  shadow(pen, garden, 0.36, 0.9);
  pen.box(path, -0.44, -0.08, 0.88, 0.12, 0.02);
  pen.flat(deep(look, wall, 0.55), -0.34, -0.5, 0.68, 0.43);
  for (const x of [-0.34, -0.12, 0.1, 0.28]) pen.box(wall, x, -0.52, 0.07, 0.46, 0.01);
  for (const x of [-0.27, -0.05, 0.17]) pen.form(wall, (c) => { c.moveTo(x, -0.52); c.lineTo(x, -0.42); c.quadraticCurveTo(x + 0.02, -0.5, x + 0.075, -0.51); c.quadraticCurveTo(x + 0.13, -0.5, x + 0.15, -0.42); c.lineTo(x + 0.15, -0.52); c.closePath(); }, 0.008);
  pen.box(wall, -0.4, -0.62, 0.8, 0.12, 0.01);
  for (let i = 0; i < 9; i++) pen.facet(i % 2 ? dome : gold, [-0.38 + i * 0.085, -0.56], [-0.34 + i * 0.085, -0.6], [-0.3 + i * 0.085, -0.56], [-0.34 + i * 0.085, -0.52]);
  pen.form(dome, (c) => { c.moveTo(-0.27, -0.62); c.bezierCurveTo(-0.4, -0.88, -0.1, -0.98, 0, -1.14); c.bezierCurveTo(0.1, -0.98, 0.4, -0.88, 0.27, -0.62); c.closePath(); });
  for (const x of [-0.13, 0, 0.13]) pen.curve(light(look, dome, 0.35), 0.018, [[x, -0.64], [x * 1.5, -0.8], [x * 0.5, -0.98]]);
  pen.limb(gold, [[0, -1.12], [0, -1.24]], [0.014]);
  pen.ball(gold, 0, -1.26, 0.032);
}

function peacock(pen: Pen, garden: Garden) {
  const { look, blooms, gold, hedge } = garden;
  const blue = look.single ? toned(look, look.brights[0], 0.4) : near(look, 210, 0.42);
  shadow(pen, garden, 0.2, 0.5);
  for (const [r, color, n] of [[0.62, hedge, 13], [0.47, light(look, hedge, 0.25), 11]] as const) for (let i = 0; i < n; i++) {
    const a = Math.PI + (i / (n - 1)) * Math.PI;
    const [x, y] = polar(r, a, 0, -0.14);
    pen.limb(color, [[0, -0.14], [x, y]], [0.02, 0.075]);
    pen.disc(gold, x, y, 0.05);
    pen.disc(blue, x, y, 0.028);
  }
  for (const x of [-0.05, 0.05]) pen.limb(gold, [[x, -0.12], [x, 0]], [0.012]);
  pen.blob(blue, [[-0.14, -0.2], [-0.07, -0.42], [-0.05, -0.56], [0.05, -0.56], [0.07, -0.42], [0.14, -0.2], [0, -0.08]]);
  pen.ball(blue, 0, -0.6, 0.075);
  pen.poly(gold, [[-0.025, -0.59], [0.025, -0.59], [0, -0.54]], 0.008);
  for (const s of [-1, 1]) pen.arc(look.pale, 0.014, s * 0.034, -0.61, 0.018, 0.1, Math.PI - 0.1);
  for (const s of [-1, 0, 1]) { pen.line(blue, 0.012, [0, -0.66], [s * 0.05, -0.74]); pen.disc(blooms[0], s * 0.05, -0.75, 0.017); }
}

function bather(pen: Pen, garden: Garden, x: number, y: number) {
  const { look } = garden;
  const skin = near(look, 90, 0.52);
  pen.at(x, y, 0.13, (p) => {
    p.disc(withAlpha(look.pale, 0.6), 0, 0.5, 1.5, 0.34);
    for (const s of [-1, 1]) p.ball(skin, s * 0.5, -0.6, 0.4);
    p.ball(skin, 0, 0, 1.05, 0.72);
    for (const s of [-1, 1]) p.arc(look.ink, 0.15, s * 0.5, -0.6, 0.17, Math.PI + 0.1, TAU - 0.1);
    p.arc(look.ink, 0.13, 0, -0.1, 0.5, 0.3, Math.PI - 0.3);
  }, 0, false, 0.1);
}

// ── What a large star is filled with. `flat` lies on the ground, `tall` stands on it. ─────────

interface Star {
  flat: (pen: Pen, garden: Garden, k: number) => void;
  tall?: (pen: Pen, garden: Garden, k: number, crew: Crew) => void;
}
interface Crew {
  who: (i: number) => Wear;
  here: (i: number) => boolean;
}
const SMALL = 0.62;
const worker = (pen: Pen, garden: Garden, crew: Crew, i: number, x: number, y: number, pose: Pose, held?: Extras['held'], mirror = false) => {
  if (!crew.here(i)) return;
  pen.at(x, y, SMALL, (p) => {
    shadow(p, garden, 0.13, 0.9);
    drawPerson(p, crew.who(i), pose, { held });
  }, 0, mirror, 0.024);
};
const ringOf = (pen: Pen, count: number, r: number, turn: number, draw: (x: number, y: number, a: number, i: number) => void) => {
  for (let i = 0; i < count; i++) {
    const a = turn + (i / count) * TAU;
    draw(...polar(r, a), a, i);
  }
};
const basin = (pen: Pen, { water, pale, look }: Garden, r: number, turn: number, points = 8) => {
  pen.form(pale, polygon(Array.from({ length: points }, (_, i) => polar(r, turn + ((i + 0.5) / points) * TAU))));
  pen.form(water, polygon(Array.from({ length: points }, (_, i) => polar(r * 0.82, turn + ((i + 0.5) / points) * TAU))));
  for (const k of [0.55, 0.32]) pen.stroke(light(look, water, 0.45), 0.018, (c) => c.arc(0, 0, r * k, 0, TAU));
};
const tulip = (pen: Pen, color: string, stem: string, x: number, y: number, a: number, r = 0.055) => pen.at(x, y, 1, (p) => {
  p.line(stem, 0.018, [-r * 2.4, 0], [0, 0]);
  p.poly(color, [[-r * 0.4, -r * 0.8], [r * 1.5, -r], [r * 0.9, 0], [r * 1.5, r], [-r * 0.4, r * 0.8]], 0.01);
}, a);

const STARS: readonly Star[] = [
  { // A basin, which has to be tested
    flat: (pen, garden, k) => {
      const { turn, blooms, look, hedge } = garden;
      ringOf(pen, 24, 0.8, turn, (x, y, _, i) => pen.ball(blooms[wrap(k + (i % 3 ? 0 : 1), blooms.length)], x, y, 0.052, undefined, 0, 0.01));
      ringOf(pen, 16, 0.67, turn, (x, y) => pen.disc(light(look, hedge, 0.3), x, y, 0.036));
      basin(pen, garden, 0.58, turn);
    },
    tall: (pen, garden, _k, crew) => {
      pen.limb(garden.pale, [[0, 0], [0, -0.2]], [0.05, 0.03]);
      for (const s of [-1, 1]) for (const w of [0.12, 0.24]) pen.curve(garden.pale, 0.026, [[0, -0.22], [s * w * 0.6, -0.42], [s * w, -0.04]]);
      bather(pen, garden, -0.27, 0.16);
      worker(pen, garden, crew, 0, 0.62, 0.42, posed('hold', { mood: 'open' }), undefined, true);
    },
  },
  { // The rope draws the circle
    flat: (pen, { earth, look, turn, line, pale }) => {
      pen.form(lerpColor(earth, pale, 0.12), (c) => c.arc(0, 0, 0.86, 0, TAU), 0);
      for (let i = 0; i < 8; i++) pen.line(deep(look, earth, 0.3), 0.012, polar(0.84, turn + (i / 8) * TAU), polar(0.84, turn + ((i + 3) / 8) * TAU));
      pen.stroke(pale, 0.04, (c) => c.arc(0, 0, 0.66, -0.5, Math.PI * 1.3));
      dotted(pen, line, Array.from({ length: 7 }, (_, i) => polar(0.66, Math.PI * 1.3 + (i / 6) * 0.95)), 0.014, 0.075);
    },
    tall: (pen, garden, _k, crew) => {
      const { gold, wood, pale } = garden;
      pen.limb(wood, [[0, 0.02], [0, -0.24]], [0.028, 0.02]);
      pen.line(gold, 0.024, [0, -0.12], [0.32, -0.02], [0.62, -0.18]);
      worker(pen, garden, crew, 0, 0.72, 0.2, posed('pull', { hip: [-0.02, -0.44], neck: [-0.14, -0.74], hands: [[-0.2, -0.6], [-0.14, -0.55]], face: -1, feet: [[0.16, 0], [-0.04, 0]] }));
      worker(pen, garden, crew, 1, -0.4, -0.22, posed('look', { mood: 'open' }));
      if (crew.here(1)) for (const x of [-0.62, -0.7]) pen.limb(pale, [[x, 0.42], [x + 0.03, 0.2]], [0.02]);
    },
  },
  { // The peacock is in the middle and will not go
    flat: (pen, { blooms, look, turn, path, hedge }, k) => {
      pen.form(path, (c) => c.arc(0, 0, 0.8, 0, TAU));
      ringOf(pen, 8, 0.52, turn + Math.PI / 8, (x, y, a, i) => pen.at(x, y, 1, (p) => p.blob(blooms[wrap(k + (i % 2), blooms.length)], [[0.24, 0], [0.02, 0.17], [-0.2, 0], [0.02, -0.17]], 0.016), a));
      ringOf(pen, 8, 0.52, turn + Math.PI / 8, (x, y) => pen.disc(look.pale, x, y, 0.045));
      ringOf(pen, 16, 0.75, turn, (x, y) => pen.disc(hedge, x, y, 0.034));
    },
    tall: (pen, garden, _k, crew) => {
      pen.at(0, 0.18, 1.0, (p) => peacock(p, garden));
      worker(pen, garden, crew, 0, -0.68, 0.36, posed('push', { hip: [-0.1, -0.43], neck: [0.06, -0.72], hands: [[0.34, -0.66], [0.36, -0.54]], feet: [[-0.3, 0], [0, 0]] }));
      worker(pen, garden, crew, 1, 0.74, 0.34, posed('cheer', { mood: 'open' }));
    },
  },
  { // Tulips by the angle
    flat: (pen, { blooms, hedge, earth, look, turn }, k) => {
      pen.form(lerpColor(earth, look.ink, 0.12), (c) => c.arc(0, 0, 0.84, 0, TAU), 0);
      for (const [r, n] of [[0.24, 8], [0.42, 16], [0.6, 16], [0.78, 24]] as const) ringOf(pen, n, r, turn, (x, y, a, i) => tulip(pen, blooms[wrap(k + Math.floor((i * 8) / n), blooms.length)], light(look, hedge, 0.2), x, y, a));
      pen.disc(look.pale, 0, 0, 0.09);
    },
    tall: (pen, garden, _k, crew) => {
      const { gold } = garden;
      worker(pen, garden, crew, 0, 0.36, 0.38, posed('bend', { face: 1, mood: 'puff' }), [null, (p) => { p.stroke(gold, 0.05, (c) => { c.arc(0.08, 0.1, 0.17, Math.PI, TAU); c.closePath(); }); p.limb(garden.hedge, [[0.02, 0.06], [0.05, -0.1]], [0.016]); }]);
    },
  },
  { // A floor of tiles
    flat: (pen, { blooms, look, turn, pale, water }, k) => {
      const [a, b] = [blooms[wrap(k, blooms.length)], blooms[wrap(k + 1, blooms.length)]];
      pen.form(pale, (c) => c.arc(0, 0, 0.86, 0, TAU), 0);
      ringOf(pen, 16, 0.7, turn, (x, y, t, i) => pen.at(x, y, 1, (p) => p.poly(i % 2 ? a : water, [[0.15, 0], [0, 0.1], [-0.15, 0], [0, -0.1]], 0.01), t));
      pen.form(b, polygon(starPoints(8, 0.56, 0.4, turn)), 0.016);
      pen.form(pale, polygon(starPoints(8, 0.4, 0.28, turn + Math.PI / 8)), 0.016);
      pen.form(a, polygon(starPoints(8, 0.27, 0.15, turn)), 0.016);
      pen.disc(look.pale, 0, 0, 0.06);
    },
    tall: (pen, garden, k, crew) => {
      const tile = garden.blooms[wrap(k, garden.blooms.length)];
      for (let i = 0; i < 4; i++) pen.box(i % 2 ? tile : garden.pale, 0.42, 0.18 - i * 0.05, 0.2, 0.06, 0.01, 0.012);
      worker(pen, garden, crew, 0, 0.02, 0.4, posed('bend', { hands: [[0.3, -0.24], [0.36, -0.2]], mood: 'smile' }), [null, (p) => p.poly(tile, [[-0.02, 0.1], [0.1, 0], [0.22, 0.1], [0.1, 0.2]])], true);
    },
  },
  { // Pavilion among roses
    flat: (pen, { blooms, look, turn, hedge }, k) => {
      ringOf(pen, 16, 0.74, turn, (x, y, _, i) => { pen.ball(hedge, x, y, 0.1, undefined, 0, 0.012); pen.disc(blooms[wrap(k + i, blooms.length)], x, y, 0.05); pen.disc(look.pale, x, y, 0.018); });
    },
    tall: (pen, garden, k, crew) => {
      pen.at(0, 0.3, 1, (p) => pavilion(p, garden, k + 1));
      worker(pen, garden, crew, 0, 0.62, 0.5, posed('point', { hands: [[-0.14, -0.48], [0.24, -0.96]], mood: 'open' }), undefined, true);
    },
  },
  { // Orange trees
    flat: (pen, { look, turn, water, pale, lawns }) => {
      for (let i = 0; i < 4; i++) {
        const a = turn + (i / 4) * Math.PI;
        pen.line(pale, 0.13, polar(0.86, a), polar(-0.86, a));
        pen.line(water, 0.07, polar(0.86, a), polar(-0.86, a));
      }
      pen.ball(pale, 0, 0, 0.24);
      pen.disc(water, 0, 0, 0.17);
      pen.stroke(light(look, water, 0.5), 0.014, (c) => c.arc(0, 0, 0.09, 0, TAU));
      ringOf(pen, 24, 0.5, turn, (x, y) => pen.disc(light(look, lawns[0], 0.25), x, y, 0.022));
    },
    tall: (pen, garden, _k, crew) => {
      const spots = Array.from({ length: 8 }, (_, i) => polar(0.62, garden.turn + ((i + 0.5) / 8) * TAU)).sort((a, b) => a[1] - b[1]);
      for (const [x, y] of spots) pen.at(x, y + 0.1, 1, (p) => tree(p, garden, 1, 0.5));
      worker(pen, garden, crew, 0, 0.04, 0.36, posed('hold'), [null, (p) => { p.box(garden.gold, -0.04, -0.1, 0.24, 0.2, 0.03); p.limb(garden.gold, [[0.19, 0.04], [0.36, -0.1]], [0.026, 0.02]); for (let i = 0; i < 3; i++) p.line(garden.water, 0.024, [0.4 + i * 0.03, -0.07], [0.44 + i * 0.05, 0.12]); }]);
    },
  },
  { // The plan is larger than the hill
    flat: (pen, { look, lawns, turn, blooms }, k) => {
      for (const [r, by] of [[0.84, 0.12], [0.62, 0.24], [0.4, 0.36]] as const) pen.form(light(look, lawns[wrap(k, lawns.length)], by), polygon(starPoints(8, r, r * 0.8, turn)), 0.014);
      ringOf(pen, 16, 0.71, turn, (x, y, _, i) => pen.disc(blooms[wrap(k + i, blooms.length)], x, y, 0.036));
    },
    tall: (pen, garden, _k, crew) => {
      const { pale, look, line, blooms, water } = garden;
      worker(pen, garden, crew, 0, -0.92, 0.32, posed('cheer', { mood: 'puff', face: 1, hands: [[0.12, -0.96], [0.2, -0.9]] }));
      worker(pen, garden, crew, 1, 0.92, 0.32, posed('cheer', { mood: 'puff', face: -1, hands: [[-0.12, -0.96], [-0.2, -0.9]] }));
      const sheet: readonly Dot[] = [[-0.82, -0.52], [0, -0.42], [0.82, -0.52], [0.88, 0.22], [0, 0.34], [-0.88, 0.22]];
      pen.poly(pale, sheet);
      pen.at(0, -0.06, 1, (p) => {
        p.ctx.scale(1, 0.84);
        const blue = distinct(pale, [water, blooms[0], line], 60);
        p.stroke(blue, 0.02, polygon(starPoints(8, 0.37, 0.283, 0)));
        p.stroke(blue, 0.014, (c) => { for (let i = 0; i < 8; i++) { c.moveTo(...polar(0.37, (i / 8) * TAU)); c.lineTo(...polar(0.37, ((i + 3) / 8) * TAU)); } });
        p.stroke(blue, 0.012, (c) => c.arc(0, 0, 0.42, 0, TAU));
        for (const x of [-0.65, 0.65]) p.stroke(blue, 0.014, polygon(starPoints(4, 0.13, 0.08, 0), x, 0));
      });
      for (const s of [-1, 1]) pen.limb(deep(look, pale, 0.14), [[s * 0.84, -0.54], [s * 0.9, 0.24]], [0.035]);
      worker(pen, garden, crew, 2, 0.1, 0.62, posed('stand', { hands: [[-0.1, -0.5], [0.12, -0.82]], face: 0, mood: 'open' }));
    },
  },
];

/** Beds for the fields between the stars, all cut to shape */
const BEDS: readonly ((pen: Pen, garden: Garden, k: number) => void)[] = [
  () => {},
  (pen, { blooms, look, hedge }, k) => { for (let j = -5; j <= 5; j++) for (let i = -5; i <= 5; i++) { const [x, y] = [(i + (j % 2) * 0.5) * 0.17, j * 0.15]; pen.disc(hedge, x + 0.02, y + 0.03, 0.045); pen.disc(blooms[wrap(k + j, blooms.length)], x, y, 0.048); pen.disc(look.pale, x, y, 0.016); } },
  (pen, { blooms }, k) => { for (let i = -6; i <= 6; i++) pen.limb(blooms[wrap(k + i, blooms.length)], [[-1, i * 0.13 - 0.2], [-0.4, i * 0.13 - 0.14], [0.3, i * 0.13 - 0.02], [1, i * 0.13 + 0.06]], [0.03], 0); },
  (pen, { pale, water }) => { for (let j = -6; j <= 6; j++) for (let i = -6; i <= 6; i++) if ((i + j) % 2) pen.flat(j % 4 === 0 ? water : pale, i * 0.14, j * 0.14, 0.14, 0.14); },
  (pen, { look, lawns }, k) => { for (let j = -6; j <= 6; j++) pen.line(light(look, lawns[wrap(k + 1, lawns.length)], 0.3), 0.045, ...Array.from({ length: 15 }, (_, i): Dot => [-1 + i * 0.145, j * 0.15 + (i % 2 ? -0.05 : 0.05)])); },
  (pen, { blooms, pale }, k) => { const a = blooms[wrap(k, blooms.length)]; for (let j = -4; j <= 4; j++) for (let i = -4; i <= 4; i++) pen.form((i + j) % 2 ? a : pale, polygon(starPoints(4, 0.12, 0.055, 0), i * 0.2, j * 0.2), 0.008); },
  (pen, { hedge, look }) => { for (let j = -5; j <= 5; j++) for (let i = -5; i <= 5; i++) { const [x, y] = [(i + (j % 2) * 0.5) * 0.18, j * 0.15]; pen.ball(light(look, hedge, 0.14), x, y, 0.062, undefined, 0, 0.01); pen.disc(light(look, hedge, 0.4), x - 0.016, y - 0.02, 0.02); } },
];

// scheme-mode: semantic — hedges and lawns take the greens, beds the strong colours of the palette
export const geometricGardenBuilders: PatternGenerator = {
  name: 'geometric-garden-builders',
  displayName: 'Geometric Garden Builders',
  description:
    'Gardeners build stars of hedges and water after a plan that is larger than the hill: a rope draws the circle, a peacock sits in the middle and will not go, tulips are planted by the angle, and a frog tests every basin.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const starSize = getParam(options, paramDefs, 'starSize');
    const planting = getParam(options, paramDefs, 'planting');
    const builders = getParam(options, paramDefs, 'builders');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.2, 34) * starSize;
    const [slideX, slideY, lean, firstStar, firstBed] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.016);
    const tone = toner(look);

    const turn = (lean - 0.5) * 0.5;
    const hedge = single ? toned(look, brights[0], night ? 0.46 : 0.34) : tone(135, 0.4, 0.4);
    const garden: Garden = {
      look,
      hedge,
      water: single ? toned(look, brights[0], night ? 0.7 : 0.72) : tone(195, 0.66, 0.6),
      pale: single ? pale : lerpColor(pale, near(look, 40, 0.86), 0.2),
      path: single ? toned(look, brights[0], night ? 0.3 : 0.86) : lerpColor(tone(38, 0.82, 0.42), pale, night ? 0 : 0.25),
      earth: single ? toned(look, brights[0], night ? 0.22 : 0.8) : tone(30, 0.68, 0.36),
      lawns: single ? [0.66, 0.76, 0.6].map((level) => toned(look, brights[0], night ? level - 0.4 : level)) : [tone(110, 0.62, 0.3), lerpColor(tone(85, 0.7, 0.33), tone(110, 0.7, 0.33), 0.4), tone(150, 0.6, 0.28)],
      blooms: single ? [0.3, 0.86, 0.5].map((level) => toned(look, brights[0], level)) : [near(look, 5, 0.56), near(look, 44, 0.78), near(look, 330, 0.6), near(look, 280, 0.5), near(look, 24, 0.64)],
      gold: single ? toned(look, brights[0], 0.8) : near(look, 42, 0.74),
      wood: single ? toned(look, brights[0], 0.3) : near(look, 26, 0.42),
      shade: withAlpha(ink, 0.2),
      line: lerpColor(ink, hedge, 0.2),
      turn,
    };
    const { lawns, earth, line } = garden;

    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    const place = (x: number, y: number): Dot => [x * cos - y * sin, x * sin + y * cos];
    const [offX, offY] = [(slideX - 0.5) * STEP, (slideY - 0.5) * STEP];
    const reachX = halfX * cos + halfY * Math.abs(sin);
    const reachY = halfY * cos + halfX * Math.abs(sin);
    const [c0, c1] = span(reachX, offX, STEP);
    const [r0, r1] = span(reachY, offY, STEP);
    const seen = ([x, y]: Dot, r: number) => Math.abs(x) < halfX + r && Math.abs(y) < halfY + r;

    const standing: { y: number; draw: () => void }[] = [];
    const segments: { points: [Dot, Dot, Dot] }[] = [];
    const crossings: [Dot, Dot][] = [];
    /** The bands inside one polygon of the plan */
    const bands = ([x, y]: Dot, sides: number, tip: number, bend: number, first: number) => {
      for (let i = 0; i < sides; i++) {
        const a = turn + first + (i / sides) * TAU;
        const step = TAU / sides;
        const [from, mid, to] = [polar(tip, a, x, y), polar(bend, a + step / 2, x, y), polar(tip, a + step, x, y)];
        segments.push({ points: [from, mid, to] });
        // Goes over where it starts, and straight on into the neighbour
        const long = Math.hypot(mid[0] - from[0], mid[1] - from[1]);
        crossings.push([from, [from[0] + ((mid[0] - from[0]) / long) * 0.2, from[1] + ((mid[1] - from[1]) / long) * 0.2]]);
      }
    };

    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
      const own = rolls(cellAt(col, row), 16);
      const crew = (shift: number): Crew => ({
        here: (i) => wrap(own[13] + (i + shift) * 0.37, 1) < builders,
        who: (i) => {
          const roll = wearAt(col * 13 + shift + i, row);
          const w = wearOf(look, roll, lawns[0], garden.blooms);
          const [a, b] = rolls(roll, 2);
          return { ...w, hat: (['straw', 'turban', 'scarf', 'none', 'cap'] as const)[Math.floor(a * 5)], hatColor: distinct(w.hair, [garden.blooms[Math.floor(b * garden.blooms.length)], garden.gold, pale], 80), legs: a < 0.5 ? 'trousers' : 'robe' };
        },
      });
      const serial = col + row * 3;
      const centre = place(offX + col * STEP, offY + row * STEP);
      if (seen(centre, 1.7)) {
        const kind = wrap(serial + Math.floor(firstStar * STARS.length), STARS.length);
        const bare = own[0] > planting * 0.7 + 0.42 && kind !== 1;
        const star = STARS[bare ? 1 : kind];
        const shape = polygon(starPoints(8, TIP, BEND, turn), ...centre);
        pen.form(bare || kind === 1 ? earth : lawns[wrap(serial, lawns.length)], shape, 0);
        pen.at(...centre, 1, (p) => star.flat(p, garden, serial));
        bands(centre, 8, TIP, BEND, 0);
        standing.push({ y: centre[1] + 0.3, draw: () => pen.at(...centre, 1, (p) => star.tall?.(p, garden, serial, crew(0)), 0, own[1] < 0.4) });
      }
      const [qx, qy] = [offX + (col + 0.5) * STEP, offY + (row + 0.5) * STEP];
      const small = place(qx, qy);
      if (!seen(small, 1.8)) continue;
      const k = serial + Math.floor(firstBed * 20);
      // Four beds around each small star
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * TAU;
        const corner = polar(Math.SQRT1_2, a, qx, qy);
        const [m1, m2, m3] = [polar(Math.SQRT1_2 + 0.5, a, qx, qy), polar(SMALL_TIP, a + Math.PI / 4, qx, qy), polar(SMALL_TIP, a - Math.PI / 4, qx, qy)];
        const towards = (side: number): Dot => {
          const [ax, ay] = polar(STEP * Math.SQRT1_2, a + (side * Math.PI) / 4, qx, qy);
          const t = Math.atan2(corner[1] - ay, corner[0] - ax);
          return polar(BEND, t, ax, ay);
        };
        const bed = [m1, towards(1), m2, polar(SMALL_BEND, a, qx, qy), m3, towards(-1)].map(([x, y]) => place(x, y));
        const middle = place(...polar(Math.SQRT1_2 + 0.12, a, qx, qy));
        const planted = own[2 + i] < planting;
        const fill = planted ? 1 + wrap(k + i * 2 + row, BEDS.length - 1) : 0;
        const ground = fill === 0 ? earth : fill === 3 ? garden.blooms[wrap(k, garden.blooms.length)] : fill === 5 ? garden.water : lawns[wrap(k + i, lawns.length)];
        pen.form(ground, polygon(bed), 0);
        if (fill && pen.pixel > 24) pen.clip(polygon(bed), () => pen.at(...middle, 1, (p) => BEDS[fill](p, garden, k + i)));
        const wide = own[6 + i];
        if (wide < 0.5 * planting) standing.push({ y: middle[1] + 0.12, draw: () => pen.at(middle[0], middle[1] + 0.12, 1, (p) => tree(p, garden, k + i, 0.62 + own[10] * 0.16)) });
        else if (wide > 1 - builders * 0.42) standing.push({ y: middle[1] + 0.2, draw: () => pen.at(middle[0], middle[1] + 0.2, 1, (p) => {
          const everyone = { ...crew(5 + i * 2), here: () => true };
          const job = wrap(k + i * 3, 5);
          const { gold, wood, blooms } = garden;
          const bloomed = blooms[wrap(k + i, blooms.length)];
          if (job === 0) { // Barrow
            p.box(wood, 0.18, -0.24, 0.34, 0.15, [0.02, 0.02, 0.08, 0.08]);
            for (const x of [0.24, 0.34, 0.44]) p.ball(bloomed, x, -0.27, 0.05);
            p.ball(gold, 0.44, -0.05, 0.06);
            p.limb(wood, [[0.2, -0.2], [0.02, -0.26]], [0.016]);
            worker(p, garden, everyone, 0, -0.12, 0, posed('walk', { hands: [[0.2, -0.46], [0.22, -0.42]] }));
          } else if (job === 1) worker(p, garden, everyone, 0, 0, 0, posed('hold', { hands: [[0.2, -0.76], [0.14, -0.46]] }), [(h) => { h.limb(wood, [[0, -0.2], [0.04, 0.62]], [0.02]); h.poly(gold, [[-0.04, 0.6], [0.12, 0.6], [0.1, 0.82], [0.02, 0.84]]); }, null]);
          else if (job === 2) worker(p, garden, everyone, 0, 0, 0, posed('carry', { hands: [[0.12, -1.06], [-0.1, -1.06]], face: 0 }), [null, (h) => { h.poly(gold, [[-0.12, -0.24], [0.34, -0.24], [0.26, 0.02], [-0.04, 0.02]]); h.ball(garden.hedge, 0.11, -0.42, 0.24); for (const [x, y] of [[0.02, -0.46], [0.18, -0.38], [0.12, -0.54]]) h.ball(bloomed, x, y, 0.05); }]);
          else if (job === 3) worker(p, garden, everyone, 0, 0, 0, posed('look', { hands: [[0.24, -0.78], [0.3, -0.74]] }), [null, (h) => { // A pair of compasses
            h.limb(gold, [[0, 0], [-0.1, 0.62]], [0.026, 0.012]);
            h.limb(gold, [[0, 0], [0.28, 0.58]], [0.026, 0.012]);
            h.ball(gold, 0, -0.03, 0.05);
          }]);
          else worker(p, garden, everyone, 0, 0, 0, posed('hold', { hands: [[0.18, -0.68], [0.28, -0.62]] }), [null, (h) => { for (const s of [-1, 1]) { h.limb(garden.pale, [[0.02, 0], [0.32, s * 0.07 - 0.02]], [0.024, 0.01]); h.limb(wood, [[0.02, 0], [-0.1, s * 0.06]], [0.02]); } }]);
        }) });
      }
      // The small star
      pen.form(own[11] < planting ? garden.path : earth, polygon(starPoints(4, SMALL_TIP, SMALL_BEND, turn + Math.PI / 4), ...small), 0);
      const middle = wrap(k + row, 4);
      pen.at(...small, 1, (p) => {
        if (middle === 0) basin(p, garden, 0.27, turn);
        else if (middle === 1) p.form(garden.blooms[wrap(k, garden.blooms.length)], polygon(starPoints(8, 0.26, 0.17, turn)));
        else p.ball(lawns[1], 0, 0, 0.24);
      });
      bands(small, 4, SMALL_TIP, SMALL_BEND, Math.PI / 4);
      if (middle > 1) standing.push({ y: small[1] + 0.1, draw: () => pen.at(small[0], small[1] + 0.1, 1, (p) => (middle === 2 ? tree(p, garden, 0, 0.72) : potted(p, garden, k))) });
    }

    // Hedge, stone edge and water, first all of them and then again where they go over
    const layers = [[0.265, line], [0.235, garden.hedge], [0.13, garden.pale], [0.085, garden.water]] as const;
    ctx.lineJoin = 'miter';
    ctx.lineCap = 'butt';
    for (const [width, color] of layers) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      for (const { points: [a, b, c] } of segments) { ctx.moveTo(...a); ctx.lineTo(...b); ctx.lineTo(...c); }
      ctx.stroke();
    }
    for (const [i, [width, color]] of layers.entries()) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      for (const [a, b] of crossings) { const t = i ? 1.06 : 0.92; ctx.moveTo(a[0] - (b[0] - a[0]) * 0.02, a[1] - (b[1] - a[1]) * 0.02); ctx.lineTo(mix(a[0], b[0], t), mix(a[1], b[1], t)); }
      ctx.stroke();
    }
    if (unit > 58) { // Leaves on the hedges
      ctx.fillStyle = light(look, garden.hedge, 0.24);
      ctx.beginPath();
      for (const { points: [a, b, c] } of segments) for (const [p, q] of [[a, b], [b, c]] as const) {
        const [dx, dy] = [q[0] - p[0], q[1] - p[1]];
        const long = Math.hypot(dx, dy);
        const [nx, ny] = [-dy / long, dx / long];
        for (let t = 0.22; t < long - 0.2; t += 0.09) for (const s of [-1, 1]) {
          const [x, y] = [p[0] + (dx / long) * t + nx * s * 0.092, p[1] + (dy / long) * t + ny * s * 0.092];
          ctx.moveTo(x + 0.013, y);
          ctx.arc(x, y, 0.013, 0, TAU);
        }
      }
      ctx.fill();
    }
    for (const { draw } of standing.sort((a, b) => a.y - b.y)) draw();
    ctx.restore();
  },
};

/** A pot with something round */
function potted(pen: Pen, garden: Garden, k: number) {
  const { gold, hedge, blooms } = garden;
  shadow(pen, garden, 0.1, 0.4);
  pen.poly(gold, [[-0.13, -0.18], [0.13, -0.18], [0.09, 0], [-0.09, 0]]);
  pen.ball(hedge, 0, -0.34, 0.19);
  for (const [x, y] of [[-0.09, -0.38], [0.07, -0.42], [0.1, -0.28], [-0.03, -0.27]]) pen.ball(blooms[wrap(k, blooms.length)], x, y, 0.036, undefined, 0, 0.008);
}
