import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fireSize', label: 'Fire Size', min: 0.6, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sprites', label: 'Sprites', min: 0.7, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'warmth', label: 'Warmth', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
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
  legs: 'trousers' | 'shorts' | 'skirt' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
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

  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start = at(0.16, front ? side * 0.074 * build : side * way * 0.026);
    const joint = elbow(start, hands[i], 0.168, 0.162, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.16);
    pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
    if (sleeve > 0) pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], sleeve * 0.82)] : [start, between(start, joint, sleeve * 1.7)], [0.046 * thin, 0.038 * thin, 0.034 * thin]);
    pen.ball(skin, hands[i][0], hands[i][1], 0.031);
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
  arm(0);
  leg(0);
  leg(1);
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
  const size = wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

interface Kit {
  look: Look;
  ink: string;
  /** From the edge of a flame to its heart */
  fire: readonly [string, string, string, string];
  soot: string;
  iron: string;
  wood: string;
  ash: string;
  cloths: readonly string[];
  bread: string;
}

/** A flat tongue of fire. The foot is at (0, 0), the tip near (lean, −high) */
function tongue(p: Pen, kit: Kit, x: number, y: number, wide: number, high: number, lean: number, bands = 4) {
  for (let k = 0; k < bands; k++) {
    const [w, h] = [wide * (1 - k * 0.235), high * (1 - k * 0.215)];
    const l = lean * (1 - k * 0.2);
    p.form(kit.fire[k], (c) => {
      c.moveTo(x, y);
      c.bezierCurveTo(x - w * 0.62, y, x - w * 0.62, y - h * 0.36, x - w * 0.3 + l * 0.2, y - h * 0.58);
      c.bezierCurveTo(x - w * 0.14 + l * 0.5, y - h * 0.72, x - w * 0.12 + l * 0.6, y - h * 0.84, x + l, y - h);
      c.bezierCurveTo(x + w * 0.3 + l * 0.6, y - h * 0.78, x + w * 0.16 + l * 0.4, y - h * 0.62, x + w * 0.36 + l * 0.1, y - h * 0.44);
      c.bezierCurveTo(x + w * 0.6, y - h * 0.2, x + w * 0.5, y, x, y);
      c.closePath();
    }, k ? 0 : 0.02, deep(kit.look, kit.fire[0], 0.45));
  }
}
function log(p: Pen, kit: Kit, x: number, y: number, long: number, r: number, turn: number) {
  const { look, fire, soot } = kit;
  const bark = lerpColor(kit.wood, soot, 0.45);
  p.at(x, y, 1, (q) => {
    q.box(bark, -long / 2, -r, long, r * 2, r * 0.6);
    // Cracks glow
    q.stroke(fire[0], 0.03, (c) => {
      for (let k = 0; k < 6; k++) {
        const cx = -long / 2 + (k + 0.6) * (long / 6.3);
        c.moveTo(cx, -r * 0.8);
        c.lineTo(cx + 0.03, -r * 0.15);
        c.lineTo(cx - 0.015, r * 0.25);
        c.lineTo(cx + 0.02, r * 0.8);
        if (k < 5) {
          c.moveTo(cx + 0.03, -r * 0.15);
          c.lineTo(cx + long / 9, -r * 0.35 + (k % 2) * r * 0.6);
        }
      }
    });
    q.stroke(fire[2], 0.012, (c) => {
      for (let k = 0; k < 6; k++) {
        const cx = -long / 2 + (k + 0.6) * (long / 6.3);
        c.moveTo(cx, -r * 0.8);
        c.lineTo(cx + 0.03, -r * 0.15);
        c.lineTo(cx - 0.015, r * 0.25);
        c.lineTo(cx + 0.02, r * 0.8);
      }
    });
    q.ball(light(look, kit.wood, 0.3), long / 2 - r * 0.2, 0, r * 0.62, r);
    q.arc(kit.wood, 0.012, long / 2 - r * 0.2, 0, r * 0.36, 0, TAU);
  }, turn);
}

// ── Sprites. The feet are at (0, 0), they are one unit tall ─────────

interface Move {
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  mood?: 'smile' | 'laugh' | 'sleep' | 'sad' | 'puff';
  look?: number;
  /** 0 nearly out, 1 burns well */
  glow?: number;
}
function sprite(p: Pen, kit: Kit, x: number, y: number, size: number, tone: number, { hands, feet, mood = 'smile', look: gaze = 0, glow = 1 }: Move, turn = 0, held?: (q: Pen) => void, before?: (q: Pen) => void) {
  const { look, ink, fire, ash } = kit;
  const out = glow < 0.5;
  const skin = out ? ash : [fire[2], fire[1], fire[3]][tone % 3];
  const flame = out ? deep(look, ash, 0.25) : [fire[0], fire[3], fire[1]][tone % 3];
  const limb = out ? deep(look, ash, 0.4) : deep(look, fire[0], 0.35);
  p.at(x, y, size, (q) => {
    before?.(q);
    for (const [k, foot] of feet.entries()) {
      const s = k ? 1 : -1;
      q.limb(limb, [[s * 0.1, -0.26], [mix(s * 0.12, foot[0], 0.5) + s * 0.03, mix(-0.24, foot[1], 0.5)], foot], [0.035, 0.032, 0.03]);
      q.ball(limb, foot[0] + 0.03, foot[1], 0.065, 0.04);
    }
    q.limb(limb, [[-0.2, -0.45], between([-0.26, -0.42], hands[0], 0.5), hands[0]], [0.034, 0.03, 0.034]);
    // The hair is a small flame
    if (glow > 0.2) q.form(flame, (c) => {
      c.moveTo(-0.27, -0.52);
      c.bezierCurveTo(-0.34, -0.8, -0.16, -0.86, -0.17, -1.02);
      c.bezierCurveTo(-0.04, -0.98, -0.04, -0.9, 0.0, -0.86);
      c.bezierCurveTo(0.06, -0.96, 0.05, -1.06, 0.13, -1.16);
      c.bezierCurveTo(0.2, -0.98, 0.36, -0.8, 0.27, -0.52);
      c.closePath();
    });
    q.form(skin, (c) => {
      c.moveTo(0, -0.9);
      c.bezierCurveTo(0.12, -0.78, 0.31, -0.68, 0.29, -0.44);
      c.bezierCurveTo(0.27, -0.16, -0.27, -0.16, -0.29, -0.44);
      c.bezierCurveTo(-0.31, -0.68, -0.12, -0.78, 0, -0.9);
      c.closePath();
    });
    q.disc(light(look, skin, 0.55), 0, -0.32, 0.15, 0.08);
    const g = gaze * 0.07;
    for (const s of [-1, 1]) {
      if (mood === 'sleep' || mood === 'laugh') q.arc(ink, 0.034, g + s * 0.1, mood === 'sleep' ? -0.55 : -0.51, 0.045, mood === 'sleep' ? 0.2 : Math.PI + 0.2, mood === 'sleep' ? Math.PI - 0.2 : TAU - 0.2);
      else q.disc(ink, g + s * 0.1, -0.53, 0.034, 0.045);
      q.disc(out ? skin : kit.fire[0], g + s * 0.19, -0.44, 0.04, 0.026);
    }
    if (mood === 'laugh') q.form(ink, (c) => {
      c.arc(g, -0.45, 0.065, 0, Math.PI);
      c.closePath();
    }, 0);
    else if (mood === 'puff') q.disc(ink, g + 0.02, -0.42, 0.028);
    else q.arc(ink, 0.028, g, mood === 'sad' ? -0.39 : -0.47, 0.05, mood === 'sad' ? Math.PI + 0.4 : 0.4, mood === 'sad' ? TAU - 0.4 : Math.PI - 0.4);
    q.limb(limb, [[0.2, -0.45], between([0.26, -0.42], hands[1], 0.5), hands[1]], [0.034, 0.03, 0.034]);
    if (held) q.at(hands[1][0], hands[1][1], 1, held);
  }, turn, false, 0.045);
}
const FREE: Move = { hands: [[-0.42, -0.62], [0.42, -0.62]], feet: [[-0.13, 0], [0.13, 0]] };

interface Fire {
  p: Pen;
  kit: Kit;
  high: number;
}
/** Who is in the fire. The fire place is 1.6 wide, the logs lie at −0.2 */
const JOBS: readonly (readonly ((fire: Fire) => void)[])[] = [
  [
    ({ p, kit }) => { // From log to log
      p.stroke(kit.fire[3], 0.016, (c) => {
        for (let k = 0; k < 7; k++) {
          const a = Math.PI + 0.25 + k * 0.32;
          c.moveTo(...polar(0.26, a, -0.32, -0.3));
          c.lineTo(...polar(0.26, a + 0.13, -0.32, -0.3));
        }
      });
      sprite(p, kit, -0.33, -0.44, 0.24, 0, { hands: [[-0.46, -0.72], [0.46, -0.72]], feet: [[-0.3, -0.06], [0.28, -0.1]], mood: 'laugh' }, 0.12);
    },
    ({ p, kit }) => { // Toast
      sprite(p, kit, 0.5, -0.27, 0.25, 1, { ...FREE, hands: [[-0.34, -0.4], [-0.4, -0.5]], look: -1 }, 0, (q) => {
        q.line(kit.ink, 0.07, [0.1, 0.03], [-0.72, -0.24]);
        q.line(kit.iron, 0.04, [0.1, 0.03], [-0.72, -0.24]);
        q.form(kit.bread, (c) => c.roundRect(-1.02, -0.5, 0.4, 0.42, [0.16, 0.16, 0.05, 0.05]));
        q.flat(light(kit.look, kit.bread, 0.45), -0.96, -0.43, 0.28, 0.29, [0.1, 0.1, 0.03, 0.03]);
      });
    },
    ({ p, kit, high }) => { // Down the flame
      const y = -0.2 - high * 0.42;
      sprite(p, kit, 0.03, y, 0.2, 2, { hands: [[-0.4, -0.86], [0.42, -0.9]], feet: [[0.26, -0.02], [0.34, -0.12]], mood: 'laugh' }, -0.5);
      for (const d of [0, 0.06]) p.line(kit.fire[3], 0.014, [-0.05 - d, y - 0.19 - d * 0.8], [-0.1 - d, y - 0.27 - d * 0.8]);
    },
    ({ p, kit }) => { // One is nearly out
      sprite(p, kit, -0.64, -0.04, 0.21, 0, { hands: [[-0.16, -0.3], [0.16, -0.3]], feet: [[-0.13, 0], [0.13, 0]], mood: 'sad', glow: 0.3 }, 0, undefined);
      p.at(-0.64, -0.04, 0.21, (q) => {
        const wool = kit.cloths[0];
        q.blob(wool, [[-0.36, -0.44], [-0.12, -0.36], [0.12, -0.36], [0.36, -0.44], [0.44, -0.04], [0, 0.04], [-0.44, -0.04]], 0.05);
        for (const x of [-0.24, 0, 0.24]) q.line(kit.look.pale, 0.05, [x, -0.3], [x * 1.25, -0.02]);
      });
    },
    ({ p, kit }) => sprite(p, kit, -0.4, -0.03, 0.24, 1, { ...FREE, hands: [[-0.52, -0.42], [0.36, -0.36]], look: -1 }),
    ({ p, kit }) => { // Bellows
      sprite(p, kit, 0.24, -0.02, 0.23, 0, { ...FREE, hands: [[0.3, -0.36], [0.46, -0.5]], mood: 'puff', look: 1 }, 0, (q) => {
        q.poly(kit.wood, [[-0.06, -0.2], [0.36, -0.1], [0.36, 0.0], [-0.06, 0.16]], 0.05);
        q.poly(kit.iron, [[0.36, -0.08], [0.6, -0.05], [0.36, 0.0]], 0.04);
        for (const x of [0.06, 0.18]) q.line(kit.ink, 0.03, [x, -0.14], [x, 0.08]);
      });
    },
    ({ p, kit }) => sprite(p, kit, 0.66, -0.02, 0.2, 2, { hands: [[-0.2, -0.3], [0.3, -0.34]], feet: [[0.12, 0.0], [0.26, 0.0]], mood: 'sleep' }, 0.24),
  ],
  [
    ({ p, kit }) => { // The pot
      const { iron, ink, fire } = kit;
      p.line(ink, 0.03, [0.02, -1.0], [0.02, -0.72]);
      p.arc(iron, 0.024, 0.02, -0.56, 0.17, Math.PI, TAU);
      p.form(iron, (c) => {
        c.moveTo(-0.2, -0.57);
        c.bezierCurveTo(-0.26, -0.24, 0.3, -0.24, 0.24, -0.57);
        c.closePath();
      });
      p.ball(light(kit.look, iron, 0.35), 0.02, -0.57, 0.22, 0.035);
      p.disc(fire[1], 0.02, -0.565, 0.18, 0.022);
      sprite(p, kit, 0.17, -0.59, 0.24, 1, { ...FREE, hands: [[-0.4, -0.5], [-0.42, -0.36]], look: -1 }, 0, (q) => {
        q.line(ink, 0.08, [0.1, -0.3], [-0.16, 0.36]);
        q.line(kit.wood, 0.05, [0.1, -0.3], [-0.16, 0.36]);
      });
    },
    ({ p, kit }) => { // A fiddler
      sprite(p, kit, -0.52, -0.27, 0.25, 2, { ...FREE, hands: [[-0.14, -0.3], [0.38, -0.36]], mood: 'sleep' }, -0.06, (q) => {
        q.line(kit.ink, 0.045, [-0.5, -0.26], [0.1, 0.08]);
      });
      p.at(-0.55, -0.35, 0.25, (q) => {
        q.blob(kit.wood, [[-0.28, -0.1], [-0.14, -0.14], [-0.04, -0.08], [0.1, -0.06], [0.08, 0.1], [-0.08, 0.06], [-0.22, 0.08]], 0.04);
        q.line(kit.ink, 0.05, [-0.26, -0.04], [-0.52, -0.16]);
      });
    },
    ({ p, kit }) => { // Two dance
      for (const [k, x] of [-0.12, 0.14].entries()) sprite(p, kit, x, -0.02, 0.23, k, { hands: k ? [[-0.52, -0.7], [0.4, -0.3]] : [[-0.4, -0.3], [0.56, -0.7]], feet: k ? [[-0.12, 0], [0.32, -0.14]] : [[-0.32, -0.14], [0.12, 0]], mood: 'laugh' }, k ? 0.1 : -0.1);
    },
    ({ p, kit }) => { // Chestnuts
      sprite(p, kit, 0.6, -0.26, 0.24, 0, { ...FREE, hands: [[-0.36, -0.34], [-0.42, -0.42]], look: -1 }, 0, (q) => {
        q.line(kit.ink, 0.07, [0.12, -0.04], [-0.3, 0.1]);
        q.ball(kit.iron, -0.52, 0.16, 0.24, 0.09, 0, 0.05);
        for (const x of [-0.64, -0.52, -0.4]) q.ball(kit.wood, x, 0.08, 0.065, 0.065, 0, 0.035);
      });
    },
    ({ p, kit }) => { // Bed in a matchbox
      p.box(kit.cloths[1 % kit.cloths.length], -0.76, -0.12, 0.36, 0.12, 0.02);
      sprite(p, kit, -0.53, -0.1, 0.19, 1, { hands: [[-0.2, -0.3], [0.2, -0.3]], feet: [[-0.1, -0.1], [0.1, -0.1]], mood: 'sleep' }, -1.45);
      p.box(kit.cloths[0], -0.63, -0.15, 0.23, 0.13, 0.03);
      for (const x of [-0.57, -0.5]) p.disc(kit.look.pale, x, -0.09, 0.014);
    },
    ({ p, kit, high }) => sprite(p, kit, -0.36, -0.2 - high * 0.5, 0.22, 2, { hands: [[-0.42, -0.86], [0.42, -0.9]], feet: [[-0.3, -0.1], [0.1, 0.02]], mood: 'laugh' }, 0.45),
    ({ p, kit }) => { // Coal for the night
      sprite(p, kit, 0.55, -0.01, 0.21, 2, { ...FREE, hands: [[-0.2, -0.92], [0.2, -0.92]], mood: 'puff' }, 0, undefined, undefined);
      p.poly(kit.soot, [[0.48, -0.22], [0.52, -0.29], [0.6, -0.29], [0.63, -0.21], [0.56, -0.19]], 0.014);
    },
  ],
];

const TALL = 0.72;
/** An old man and a cat. They wanted to watch */
function sleepers(p: Pen, kit: Kit, wear: Wear, n: number, seat: string) {
  const { look, wood, ink, fire } = kit;
  p.box(deep(look, seat, 0.12), -0.42, -0.72, 0.3, 0.66, [0.14, 0.1, 0.04, 0.04]);
  p.box(seat, -0.32, -0.3, 0.52, 0.2, 0.05);
  for (const x of [-0.34, 0.12]) p.limb(wood, [[x, -0.08], [x, -0.005]], [0.028, 0.018]);
  p.at(-0.12, 0, TALL, (q) => drawPerson(q, wear, { hip: [-0.06, -0.37], neck: [-0.13, -0.69], hands: [[0.12, -0.45], [0.15, -0.47]], feet: [[0.3, 0], [0.4, 0]], legs: [-1, -1], arms: [1, 1], face: 1, nod: 0.28, mood: 'sleep' }), 0, false, 0.026);
  p.box(seat, -0.34, -0.36, 0.42, 0.11, 0.05);
  // Blanket and cat
  const wool = kit.cloths[wrap(n + 1, kit.cloths.length)];
  p.blob(wool, [[-0.06, -0.34], [0.12, -0.36], [0.2, -0.28], [0.24, -0.1], [0.0, -0.09]]);
  for (const k of [0, 1, 2]) p.line(look.pale, 0.016, [-0.02 + k * 0.08, -0.32], [0.03 + k * 0.08, -0.11]);
  const fur = [kit.bread, look.pale, lerpColor(ink, look.pale, 0.3)][wrap(n, 3)];
  p.at(0.5, 0, 1, (q) => {
    q.ball(kit.cloths[wrap(n + 2, kit.cloths.length)], 0, 0.0, 0.26, 0.05);
    q.limb(fur, [[0.12, -0.05], [0.0, -0.01], [-0.14, -0.03]], [0.035, 0.034, 0.026]);
    q.blob(fur, [[-0.17, -0.04], [-0.12, -0.17], [0.04, -0.21], [0.17, -0.12], [0.17, -0.02], [0, 0.0]]);
    for (const x of [0.02, 0.07, 0.12]) q.line(deep(look, fur, 0.35), 0.017, [x, -0.2 + (x - 0.02) * 0.4], [x + 0.01, -0.13]);
    for (const s of [-1, 1]) q.poly(fur, [[-0.12 + s * 0.025, -0.16], [-0.12 + s * 0.075, -0.23], [-0.12 + s * 0.085, -0.13]]);
    q.ball(fur, -0.12, -0.1, 0.095, 0.078);
    for (const s of [-1, 1]) q.arc(ink, 0.013, -0.12 + s * 0.037, -0.115, 0.02, 0.2, 2.9);
    q.facet(fire[0], [-0.133, -0.088], [-0.107, -0.088], [-0.12, -0.072]);
  });
  // Breath
  for (const [x, y, r] of [[0.02, -0.72, 0.02], [0.08, -0.8, 0.032], [0.16, -0.91, 0.046]] as const) p.ball(withAlpha(look.pale, 0.55), x, y, r, r, 0, 0.012);
}

const MANTEL: readonly ((p: Pen, kit: Kit) => void)[] = [
  (p, kit) => { // Candle
    p.box(kit.iron, -0.05, -0.04, 0.1, 0.04, 0.01);
    p.box(kit.look.pale, -0.025, -0.15, 0.05, 0.12, 0.01);
    tongue(p, kit, 0, -0.15, 0.06, 0.09, 0.01, 3);
  },
  (p, kit) => { // Vase
    const color = kit.cloths[0];
    for (const [k, a] of [-2.1, -1.57, -1.0].entries()) {
      p.line(deep(kit.look, color, 0.4), 0.012, [0, -0.1], polar(0.14, a, 0, -0.1));
      p.ball(kit.fire[k], ...polar(0.15, a, 0, -0.1), 0.032);
    }
    p.blob(color, [[-0.05, 0], [-0.075, -0.07], [-0.03, -0.12], [0.03, -0.12], [0.075, -0.07], [0.05, 0]]);
  },
  (p, kit) => { // Ship
    p.poly(kit.wood, [[-0.13, -0.06], [0.13, -0.06], [0.08, 0], [-0.08, 0]]);
    p.poly(kit.look.pale, [[0.01, -0.22], [0.01, -0.07], [0.12, -0.07]]);
    p.poly(kit.cloths[0], [[-0.01, -0.2], [-0.01, -0.07], [-0.09, -0.07]]);
  },
  (p, kit) => { // Pot with a lid
    p.ball(kit.cloths[1 % kit.cloths.length], 0, -0.07, 0.09, 0.07);
    p.box(kit.look.pale, -0.07, -0.15, 0.14, 0.03, 0.012);
    p.ball(kit.look.pale, 0, -0.165, 0.02);
    for (const x of [-0.04, 0, 0.04]) p.disc(kit.look.pale, x, -0.07, 0.013);
  },
];

// scheme-mode: semantic — the fire stays warm, bg tints the wall, foregrounds dye chairs and stones
export const fireplaceEmberSprites: PatternGenerator = {
  name: 'fireplace-ember-sprites',
  displayName: 'Fireplace Ember Sprites',
  description:
    'Small sprites of ember live in the fire: they jump from log to log, toast bread, slide down a flame, one is almost out and gets a blanket, sparks play tag up the chimney, and a cat and an old man have fallen asleep watching.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fireSize = getParam(options, paramDefs, 'fireSize');
    const sprites = getParam(options, paramDefs, 'sprites');
    const warmth = getParam(options, paramDefs, 'warmth');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.48, 128);
    const [slideX, slideY, firstJob, firstTone, firstWall] = rolls(forkRand(rand), 5);
    const homeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.015);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const base = brights[0];
    const hued = (hue: number, level: number) => (single ? toned(look, base, level) : near(look, hue, level));
    const kit: Kit = {
      look,
      ink: lerpColor(ink, base, 0.06),
      fire: [hued(8, 0.52), hued(24, 0.68), hued(44, 0.82), lerpColor(pale, hued(48, 0.9), 0.3)],
      soot: lerpColor(ink, hued(12, 0.2), 0.3),
      iron: lerpColor(ink, pale, 0.3),
      wood: hued(26, 0.44),
      ash: lerpColor(pale, lerpColor(ink, hued(215, 0.4), 0.4), 0.42),
      cloths: single ? [0.7, 0.36, 0.54].map((level) => toned(look, base, level)) : [hued(212, 0.54), hued(155, 0.5), hued(280, 0.52), hued(345, 0.64)],
      bread: hued(36, 0.66),
    };
    const { fire, soot, iron } = kit;
    const wallHue = [205, 155, 280][Math.floor(firstWall * 3)];
    const wall = single ? toned(look, base, night ? 0.24 : 0.7) : night ? hued(wallHue, 0.26) : lerpColor(pale, hued(wallHue, 0.6), 0.55);
    const floorTone = hued(28, night ? 0.32 : 0.5);

    // A hearth and an armchair, again and again
    const [STEP, DOWN] = [2.74, 1.52];
    const offY = 0.62 + (slideY - 0.5) * 0.6;
    pen.flat(wall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let row = Math.floor((-halfY - offY) / DOWN); offY + row * DOWN - 1.6 < halfY; row++) {
      const floor = offY + row * DOWN;
      if (floor + 0.25 < -halfY) continue;
      const offX = slideX * STEP * 8 + row * STEP * 0.5;
      // Wall paper
      ctx.fillStyle = night ? light(look, wall, 0.1) : deep(look, wall, 0.09);
      ctx.beginPath();
      for (let k = 0; k < 9; k++) for (let i = Math.floor((-halfX - offX) / 0.2) - 1; offX + i * 0.2 < halfX + 0.2; i++) {
        const [x, y] = [offX + (i + (k % 2) * 0.5) * 0.2, floor - DOWN + 0.26 + k * 0.15];
        ctx.moveTo(x, y - 0.05);
        ctx.quadraticCurveTo(x + 0.045, y, x, y + 0.045);
        ctx.quadraticCurveTo(x - 0.045, y, x, y - 0.05);
      }
      ctx.fill();
      const [first, last] = [Math.floor((-halfX - offX) / STEP) - 1, Math.ceil((halfX - offX) / STEP) + 1];
      // Warm light on the wall
      for (let i = first; i <= last; i++) {
        const x = offX + i * STEP;
        for (const r of [1.5, 1.24, 1.0]) pen.disc(withAlpha(fire[1], warmth * (night ? 0.16 : 0.24)), x, floor - 0.42, r * (0.7 + warmth * 0.4), r * 0.66 * (0.7 + warmth * 0.3));
      }
      pen.flat(floorTone, -halfX - 0.1, floor - 0.04, halfX * 2 + 0.2, 0.3);
      for (const y of [0.06, 0.15]) pen.line(deep(look, floorTone, 0.25), 0.012, [-halfX - 0.1, floor + y], [halfX + 0.1, floor + y]);
      pen.flat(pale, -halfX - 0.1, floor - 0.075, halfX * 2 + 0.2, 0.04);
      for (let i = first; i <= last; i++) {
        const x = offX + i * STEP;
        if (Math.abs(x) > halfX + 2.4) continue;
        const own = rolls(homeAt(row, i), 14);
        const n = i + row * 3 + Math.floor(firstJob * 12);
        const high = (0.6 + own[0] * 0.08) * fireSize;
        pen.disc(withAlpha(fire[2], warmth * 0.4), x, floor + 0.1, 0.95, 0.1);
        pen.at(x, floor, 1, (p) => {
          const stone = [hued(205, night ? 0.44 : 0.62), hued(20, night ? 0.44 : 0.6), lerpColor(ink, pale, 0.62), hued(280, night ? 0.42 : 0.6)][wrap(n + Math.floor(firstTone * 4), 4)];
          // Chimney breast
          p.box(light(look, stone, 0.22), -0.86, -1.42, 1.72, 0.44, 0.02);
          p.box(stone, -1.06, -1.02, 2.12, 1.03, 0.03);
          const opening: (c: Ctx) => void = (c) => {
            c.moveTo(-0.82, 0.01);
            c.lineTo(-0.82, -0.6);
            c.bezierCurveTo(-0.8, -1.0, 0.8, -1.0, 0.82, -0.6);
            c.lineTo(0.82, 0.01);
            c.closePath();
          };
          // Stones, one by one
          for (const s of [-1, 1]) for (let k = 0; k < 5; k++) p.box(k % 2 ? light(look, stone, 0.26) : deep(look, stone, 0.12), s < 0 ? -1.07 - (k % 2) * 0.02 : 0.8, -0.14 - k * 0.125, 0.27 + (k % 2) * 0.02, 0.115, 0.035);
          for (let k = 0; k < 9; k++) {
            const a = Math.PI + 0.38 + k * 0.298;
            p.at(Math.cos(a) * 0.88, -0.56 + Math.sin(a) * 0.4, 1, (q) => q.box(k % 2 ? light(look, stone, 0.26) : deep(look, stone, 0.12), -0.12, -0.085, 0.24, 0.15, 0.035), Math.atan2(Math.sin(a) * 0.8, Math.cos(a) * 0.5) + Math.PI / 2);
          }
          p.form(soot, opening, 0.02);
          p.clip(opening, () => {
            ctx.strokeStyle = light(look, soot, 0.12);
            ctx.lineWidth = 0.012;
            ctx.beginPath();
            for (let k = 0; k < 8; k++) {
              ctx.moveTo(-0.85, -0.1 - k * 0.12);
              ctx.lineTo(0.85, -0.1 - k * 0.12);
              for (let j = 0; j < 7; j++) {
                const bx = -0.8 + (j + (k % 2) * 0.5) * 0.26;
                ctx.moveTo(bx, -0.1 - k * 0.12);
                ctx.lineTo(bx, 0.02 - k * 0.12);
              }
            }
            ctx.stroke();
            p.disc(withAlpha(fire[0], 0.2 + warmth * 0.3), 0, -0.24, 0.8, 0.62);
            // Flames behind the logs
            for (const [fx, w, h, l] of [[-0.58, 0.34, 0.62, 0.05], [0.56, 0.36, 0.66, -0.05], [-0.28, 0.42, 0.94, -0.05], [0.3, 0.42, 0.86, 0.06], [0.0, 0.46, 1.12, 0.03]] as const) tongue(p, kit, fx, -0.12, w, high * h, l + (own[1] - 0.5) * 0.08);
            log(p, kit, -0.34, -0.17, 0.74, 0.08, 0.07);
            log(p, kit, 0.36, -0.18, 0.72, 0.08, -0.09);
            log(p, kit, 0.02, -0.09, 0.96, 0.085, 0.02);
            p.blob(kit.ash, [[-0.84, 0.03], [-0.6, -0.035], [-0.2, -0.01], [0.2, -0.04], [0.6, -0.02], [0.84, 0.03]], 0);
            for (let k = 0; k < 11; k++) p.disc(fire[k % 3], -0.7 + k * 0.14, -0.005 + (k % 2) * 0.012, 0.022, 0.014);
            // Sparks play tag up the chimney
            for (let k = 0; k < 5; k++) {
              if (own[2 + k] > sprites * 0.9 + 0.1) continue;
              const [sx, sy] = [0.42 - k * 0.2 + Math.sin(k * 2.3) * 0.05, -0.76 - Math.sin(k * 0.72) * 0.08];
              p.stroke(fire[1], 0.012, (c) => {
                c.moveTo(sx + 0.05, sy + 0.05);
                c.quadraticCurveTo(sx + 0.09, sy + 0.06, sx + 0.11, sy + 0.1);
              });
              sprite(p, kit, sx, sy + 0.065, 0.125, k, { hands: [[-0.5, -0.6], [0.46, -0.76]], feet: [[-0.26, -0.02], [0.24, -0.1]], mood: 'laugh', look: -1 }, -0.3);
            }
          });
          // Irons
          for (const s of [-1, 1]) {
            p.line(kit.ink, 0.04, [s * 0.72, 0.02], [s * 0.72, -0.24]);
            p.line(iron, 0.022, [s * 0.72, 0.02], [s * 0.72, -0.24]);
            p.ball(kit.bread, s * 0.72, -0.27, 0.034);
          }
          const jobs = JOBS[wrap(n, JOBS.length)];
          const crew: Fire = { p, kit, high };
          jobs.forEach((job, k) => own[7 + k] <= sprites && job(crew));
          // Mantel
          p.box(kit.wood, -1.12, -1.08, 2.24, 0.1, 0.025);
          p.line(light(look, kit.wood, 0.3), 0.014, [-1.06, -1.055], [1.06, -1.055]);
          for (const [k, mx] of [-0.86, -0.3, 0.32, 0.88].entries()) p.at(mx, -1.085, 1, (q) => MANTEL[wrap(k + n, MANTEL.length)](q, kit));
          p.box(lerpColor(stone, ink, 0.25), -1.1, -0.01, 2.2, 0.08, 0.02);
        });
        // The ones who watch
        const wear = wearOf(look, wearAt(row, i), wall, kit.cloths);
        const seat = kit.cloths[wrap(n + 1, kit.cloths.length)];
        const old: Wear = { ...wear, style: 6, hair: lerpColor(pale, ink, 0.12), top: distinct(seat, [wear.top, ...kit.cloths, pale], 90), legs: 'trousers', sleeve: 0.95, hat: 'none', child: false, build: 1.2 };
        pen.at(x + STEP / 2 + (wrap(n, 2) ? 0.08 : -0.08), floor + 0.13, 0.93, (p) => sleepers(p, kit, old, n, seat), 0, wrap(n, 2) === 0);
      }
      pen.flat(lerpColor(ink, kit.wood, 0.25), -halfX - 0.1, floor + 0.2, halfX * 2 + 0.2, 0.06);
    }
    ctx.restore();
  },
};
