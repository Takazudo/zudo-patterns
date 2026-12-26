import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hairLength', label: 'Hair Length', min: 0.45, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'currents', label: 'Currents', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'travellers', label: 'Travellers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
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

function drawDuck(pen: Pen, body: string, head: string, beak: string) {
  const { look } = pen;
  pen.blob(body, [[-0.6, -0.42], [-0.3, -0.3], [0.1, -0.36], [0.4, -0.3], [0.42, -0.06], [0.1, 0.06], [-0.36, 0.04]]);
  pen.limb(head, [[0.28, -0.24], [0.32, -0.46], [0.34, -0.56]], [0.13, 0.1, 0.15]);
  pen.blob(beak, [[0.46, -0.62], [0.66, -0.56], [0.7, -0.5], [0.46, -0.48]]);
  pen.disc(look.ink, 0.38, -0.62, 0.03);
  pen.blob(deep(look, body, 0.24), [[-0.42, -0.3], [0, -0.28], [0.16, -0.16], [-0.1, -0.04], [-0.32, -0.12]], 0);
}

// ── Hair that flows. A stream is a list of points with a direction and a half width. ─────────

interface Spot {
  x: number;
  y: number;
  /** Direction of the flow */
  turn: number;
  wide: number;
}
const smoothStep = (t: number) => {
  const s = Math.max(0, Math.min(1, t));
  return s * s * (3 - 2 * s);
};

/** Even steps along a line, so that waves and plaits keep their size on steep parts */
function streamOf(line: readonly Dot[], count: number, width: (t: number) => number): Spot[] {
  const far = [0];
  for (let i = 1; i < line.length; i++) far.push(far[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
  const dots: Dot[] = [];
  let k = 0;
  for (let i = 0; i <= count; i++) {
    const want = (i / count) * far[far.length - 1];
    while (k < far.length - 2 && far[k + 1] < want) k++;
    dots.push(between(line[k], line[k + 1], (want - far[k]) / Math.max(1e-6, far[k + 1] - far[k])));
  }
  return dots.map(([x, y], i) => {
    const [a, b] = [dots[Math.max(0, i - 1)], dots[Math.min(count, i + 1)]];
    return { x, y, turn: Math.atan2(b[1] - a[1], b[0] - a[0]), wide: width(i / count) };
  });
}
/** A place in the stream: t along it, v across it from -1 to 1 */
function placeIn(stream: readonly Spot[], t: number, v: number): Dot {
  const at = Math.max(0, Math.min(stream.length - 1.001, t * (stream.length - 1)));
  const [a, b] = [stream[Math.floor(at)], stream[Math.floor(at) + 1]];
  const f = at % 1;
  const [x, y] = between([a.x, a.y], [b.x, b.y], f);
  const [turn, wide] = [mix(a.turn, b.turn, f), mix(a.wide, b.wide, f)];
  return [x - Math.sin(turn) * v * wide, y + Math.cos(turn) * v * wide];
}
const turnIn = (stream: readonly Spot[], t: number) => stream[Math.round(Math.max(0, Math.min(1, t)) * (stream.length - 1))].turn;

interface Tress {
  color: string;
  dark: string;
  bright: string;
  /** For rings, ribbons and beads */
  trim: string;
}
type Weave = (pen: Pen, stream: readonly Spot[], tress: Tress, long: number) => void;

const ribbonOf = (stream: readonly Spot[], steps: number, edge: (t: number, side: number) => number) => (c: Ctx) => {
  for (const side of [-1, 1]) for (let i = 0; i <= steps; i++) {
    const t = side < 0 ? i / steps : 1 - i / steps;
    c.lineTo(...placeIn(stream, t, side * edge(t, side)));
  }
  c.closePath();
};
const strand = (pen: Pen, color: string, width: number, stream: readonly Spot[], from: number, to: number, v: (t: number) => number, steps = 34) => pen.stroke(color, width, (c) => {
  for (let i = 0; i <= steps; i++) {
    const t = mix(from, to, i / steps);
    c.lineTo(...placeIn(stream, t, v(t)));
  }
});

const WEAVES: readonly Weave[] = [
  // Straight and shining
  (pen, stream, { color, dark, bright }) => {
    pen.form(color, ribbonOf(stream, 60, () => 1));
    for (const [v, tone, from, to] of [[-0.72, dark, 0.02, 0.97], [-0.4, bright, 0.06, 0.62], [-0.12, dark, 0, 0.99], [0.2, dark, 0.1, 0.96], [0.46, bright, 0.3, 0.92], [0.74, dark, 0.02, 0.95]] as const) strand(pen, tone, tone === bright ? 0.045 : 0.026, stream, from, to, () => v);
  },
  // Long waves
  (pen, stream, { color, dark, bright }, long) => {
    const sway = (t: number) => Math.sin(t * long * 7.5) * 0.2;
    pen.form(color, (c) => {
      for (const side of [-1, 1]) for (let i = 0; i <= 90; i++) {
        const t = side < 0 ? i / 90 : 1 - i / 90;
        c.lineTo(...placeIn(stream, t, side + sway(t)));
      }
      c.closePath();
    });
    for (const [v, tone, from, to] of [[-0.66, dark, 0.02, 0.96], [-0.34, bright, 0.04, 0.7], [0, dark, 0.02, 0.99], [0.34, dark, 0.08, 0.97], [0.68, bright, 0.24, 0.94]] as const) strand(pen, tone, tone === bright ? 0.05 : 0.028, stream, from, to, (t) => v + sway(t), 70);
  },
  // Curls: every lock rolls over
  (pen, stream, { color, dark, bright }, long) => {
    const count = Math.round(long * 3.1);
    const step = 1 / count;
    pen.form(color, ribbonOf(stream, count * 8, (t, side) => 0.84 + Math.abs(Math.sin((t * count + (side > 0 ? 0.5 : 0)) * Math.PI)) * 0.24));
    for (let i = 0; i < count; i++) for (const side of [-1, 1]) {
      const t = (i + (side > 0 ? 0.5 : 0) + 0.45) * step;
      if (t > 0.97) continue;
      const [x, y] = placeIn(stream, t, side * 0.42);
      const spot = stream[Math.round(t * (stream.length - 1))];
      const size = spot.wide * 0.43;
      pen.at(x, y, 1, (p) => {
        p.stroke(i % 3 === 1 ? bright : dark, i % 3 === 1 ? 0.042 : 0.03, (c) => {
          for (let k = 0; k <= 16; k++) c.lineTo(...polar(size * (1.05 - k * 0.052), -2.6 + k * 0.52));
        });
      }, spot.turn, false);
    }
  },
  // Close coils
  (pen, stream, { color, dark, bright }, long) => {
    const count = Math.round(long * 5.2);
    pen.form(color, (c) => {
      ribbonOf(stream, 40, () => 0.82)(c);
      for (let i = 0; i <= count; i++) for (const side of [-1, 1]) {
        const t = Math.min(1, (i + (side > 0 ? 0.5 : 0)) / count);
        const [x, y] = placeIn(stream, t, side * 0.8);
        const r = 0.05 + stream[Math.round(t * (stream.length - 1))].wide * 0.22;
        c.moveTo(x + r, y);
        c.arc(x, y, r, 0, TAU);
      }
    });
    for (let i = 0; i < count; i++) for (const lane of [-2, -1, 0, 1, 2]) {
      const t = (i + (lane & 1 ? 0.5 : 0) + 0.4) / count;
      if (t > 0.96) continue;
      const [x, y] = placeIn(stream, t, lane * 0.36);
      const light = (i * 3 + lane * 2 + 10) % 5 === 0;
      pen.arc(light ? bright : dark, light ? 0.036 : 0.026, x, y, stream[Math.round(t * (stream.length - 1))].wide * 0.17, 0.6 + lane, 5.2 + lane);
    }
  },
  // A thick plait
  (pen, stream, { color, dark, bright, trim }, long) => {
    const count = Math.round(long * 3.6);
    for (let i = 0; i <= count; i++) for (const side of [-1, 1]) {
      const t = Math.min(0.94, ((i + (side > 0 ? 0.5 : 0)) / count) * 0.94);
      const spot = stream[Math.round(t * (stream.length - 1))];
      const [x, y] = placeIn(stream, t, side * 0.36);
      pen.at(x, y, spot.wide, (p) => {
        p.blob(color, [[-0.62, side * 0.5], [-0.1, side * 0.72], [0.52, side * 0.26], [0.74, side * -0.42], [0.3, side * -0.36], [-0.4, side * -0.02]], 0.07);
        p.curve(dark, 0.07, [[-0.36, side * 0.42], [0.1, side * 0.36], [0.5, side * -0.1]]);
        if (i % 2) p.curve(bright, 0.1, [[-0.3, side * 0.2], [0.12, side * 0.1], [0.4, side * -0.18]]);
      }, spot.turn);
    }
    const end = stream[Math.round(0.95 * (stream.length - 1))];
    pen.at(end.x, end.y, 1, (p) => {
      p.blob(color, [[0, -0.09], [0.16, -0.15], [0.36, -0.05], [0.32, 0.08], [0.14, 0.14], [0, 0.09]]);
      for (const y of [-0.05, 0.03]) p.line(dark, 0.022, [0.06, y], [0.28, y * 0.8]);
      for (const side of [-1, 1]) p.poly(trim, [[0, 0], [-0.1, side * 0.24], [0.12, side * 0.2]]);
      p.ball(trim, 0, 0, 0.06);
    }, end.turn);
  },
  // Twisted ropes with rings
  (pen, stream, { color, dark, bright, trim }, long) => {
    for (const [k, v] of [-0.78, 0.78, -0.27, 0.27].entries()) {
      const to = 0.98 - (k % 3) * 0.045;
      const lane = (t: number) => v + Math.sin(t * long * 2.4 + k * 1.9) * 0.16 * smoothStep(t * 5);
      const wide = 0.082;
      const rope: Dot[] = Array.from({ length: 46 }, (_, i) => placeIn(stream, (i / 45) * to, lane((i / 45) * to)));
      pen.stroke(deep(pen.look, color, 0.72), wide * 2 + pen.rim, (c) => traceSmooth(c, rope, false));
      pen.stroke(color, wide * 2, (c) => traceSmooth(c, rope, false));
      const steps = Math.round(long * 7);
      for (let i = 1; i < steps; i++) {
        const t = (i / steps) * to;
        const [x, y] = placeIn(stream, t, lane(t));
        const turn = turnIn(stream, t);
        pen.at(x, y, 1, (p) => {
          if ((i + k * 3) % 9 === 4) p.box(trim, -0.03, -0.095, 0.06, 0.19, 0.02, 0.014);
          else p.line((i + k) % 4 ? dark : bright, 0.026, [-0.04, -0.055], [0.04, 0.055]);
        }, turn);
      }
    }
  },
];

/** Somebody large and calm. The head has a radius of one; `kind` changes the face. */
function sleeper(pen: Pen, skin: string, tress: Tress, cloth: string, trim: string, kind: number, weave: number) {
  const { look } = pen;
  const { color, dark, bright } = tress;
  const feature = distinct(skin, [look.ink, look.pale], 55);
  // Shoulders
  pen.limb(skin, [[0, 0.7], [0, 1.4]], [0.3, 0.32]);
  const bust: readonly Dot[] = [[-0.36, 1.24], [-0.95, 1.4], [-1.3, 1.8], [-1.36, 2.24], [0, 2.32], [1.36, 2.24], [1.3, 1.8], [0.95, 1.4], [0.36, 1.24], [0, 1.5]];
  pen.blob(cloth, bust);
  pen.clip((c) => traceSmooth(c, bust), () => {
    if (kind % 3 === 0) for (const y of [1.62, 1.84, 2.06]) pen.curve(trim, 0.1, [[-1.4, y + 0.14], [0, y], [1.4, y + 0.14]]);
    else if (kind % 3 === 1) for (let i = 0; i < 12; i++) pen.disc(trim, -1.1 + (i % 6) * 0.44 + (i > 5 ? 0.2 : 0), i > 5 ? 2.04 : 1.72, 0.085);
    else pen.stroke(trim, 0.15, (c) => traceSmooth(c, [[-0.5, 1.2], [-0.3, 1.66], [0, 1.8], [0.3, 1.66], [0.5, 1.2]], false));
  });
  for (const side of [-1, 1]) pen.ball(skin, side * 0.8, 0.12, 0.15, 0.21);
  pen.ball(skin, 0, 0, 0.8, 0.96);
  // Beard
  if (kind === 3) pen.blob(color, [[-0.8, 0.1], [-0.72, 0.8], [-0.3, 1.3], [0, 1.44], [0.3, 1.3], [0.72, 0.8], [0.8, 0.1], [0.46, 0.42], [0, 0.34], [-0.46, 0.42]]);
  // Parted on the left, and from there everything flows over to the river
  const cap = (c: Ctx) => {
    c.moveTo(-0.86, 0.34);
    c.bezierCurveTo(-1.3, -0.5, -0.98, -1.34, -0.2, -1.36);
    c.bezierCurveTo(0.7, -1.5, 1.4, -0.9, 1.12, 0.5);
    c.quadraticCurveTo(0.98, 0.62, 0.84, 0.36);
    c.quadraticCurveTo(0.86, -0.2, 0.5, -0.44);
    c.quadraticCurveTo(-0.02, -0.52, -0.34, -0.86);
    c.quadraticCurveTo(-0.52, -0.46, -0.72, -0.24);
    c.quadraticCurveTo(-0.84, 0, -0.86, 0.34);
  };
  if (weave === 2 || weave === 3) pen.form(color, (c) => {
    const count = weave === 2 ? 8 : 11;
    for (let i = 0; i < count; i++) {
      const [x, y] = polar(1.02, Math.PI * (0.96 + (i * 1.1) / (count - 1)), 0.02, -0.1);
      const size = weave === 2 ? 0.34 : 0.26;
      c.moveTo(x + size, y);
      c.arc(x, y, size, 0, TAU);
    }
  });
  pen.form(color, cap);
  if (weave === 3) for (let i = 0; i < 11; i++) {
    const [x, y] = polar(i % 2 ? 0.86 : 1.12, Math.PI * (1.08 + i * 0.085), 0.02, -0.08);
    pen.arc(i % 4 === 1 ? bright : dark, 0.07, x, y, 0.13, 0.6 + i, 5.2 + i);
  } else if (weave === 2) for (const [i, [x, y]] of ([[-0.8, -0.5], [-0.3, -1.08], [0.26, -1.0], [0.76, -0.62], [0.98, -0.1]] as const).entries()) pen.stroke(i % 3 === 1 ? bright : dark, 0.075, (c) => {
    for (let k = 0; k <= 14; k++) c.lineTo(...polar(0.25 * (1.05 - k * 0.06), -2 + k * 0.52, x, y));
  });
  else {
    for (const [d, tone] of [[0, dark], [0.17, bright], [0.33, dark], [0.48, dark]] as const) pen.curve(tone, tone === bright ? 0.1 : 0.06, [[-0.3 + d * 0.1, -0.92 - d * 0.7], [0.2 + d * 0.2, -0.72 - d * 1.05], [0.74 + d * 0.3, -0.42 - d * 1.1], [0.98 + d * 0.14, 0.06 - d * 0.9]]);
    for (const [d, tone] of [[0, dark], [0.2, bright]] as const) pen.curve(tone, 0.06, [[-0.42 - d * 0.1, -0.88 - d * 0.6], [-0.68 - d * 0.5, -0.6 - d * 0.6], [-0.9 - d * 0.6, -0.1 - d]]);
  }
  // Face at rest
  const brow = distinct(skin, [color, feature], 60);
  for (const side of [-1, 1]) {
    pen.arc(feature, 0.075, side * 0.34, 0.02, 0.17, 0.12 * Math.PI, 0.88 * Math.PI);
    for (const t of [0.24, 0.5, 0.76]) pen.line(feature, 0.045, polar(0.17, t * Math.PI, side * 0.34, 0.02), polar(0.25, t * Math.PI, side * 0.34, 0.02));
    pen.arc(brow, 0.075, side * 0.34, -0.06, 0.24, -0.72 * Math.PI, -0.3 * Math.PI);
    pen.disc(lerpColor(skin, look.single ? look.ink : near(look, 8, 0.5), 0.22), side * 0.5, 0.38, 0.16, 0.11);
  }
  pen.curve(deep(look, skin, 0.36), 0.055, [[-0.02, 0.1], [0.08, 0.3], [-0.04, 0.34]]);
  pen.arc(kind === 3 ? light(look, skin, 0.3) : feature, 0.07, 0, 0.42, 0.24, 0.2 * Math.PI, 0.8 * Math.PI);
  if (kind === 1) for (const side of [-1, 1]) pen.arc(trim, 0.06, side * 0.36, 0.06, 0.29, 0, TAU);
  if (kind === 1) pen.line(trim, 0.06, [-0.08, 0.02], [0.08, 0.02]);
  if (kind === 2) for (const side of [-1, 1]) for (const [x, y] of [[0.42, 0.28], [0.54, 0.24], [0.52, 0.36]]) pen.disc(deep(look, skin, 0.36), side * x, y, 0.028);
  if (kind === 4) for (const side of [-1, 1]) pen.ball(trim, side * 0.84, 0.44, 0.1);
  if (kind === 5) for (const side of [-1, 1]) pen.curve(deep(look, skin, 0.3), 0.04, [[side * 0.42, 0.34], [side * 0.52, 0.48], [side * 0.48, 0.64]]);
}

// ── Travellers ─────────

interface Yard {
  look: Look;
  line: string;
  wood: string;
  gold: string;
  red: string;
  leaf: string;
  steel: string;
  colors: readonly string[];
  wear: (k: number) => Wear;
}
type Figure = (pen: Pen, yard: Yard) => void;
const person = (pen: Pen, wear: Wear, x: number, y: number, size: number, pose: Pose, extra: Extras = {}, mirror = false) => pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), 0, mirror, 0.024);
const STAND: Pose = { hip: [0, -0.45], neck: [0.02, -0.77], hands: [[0.16, -0.5], [0.2, -0.54]], feet: [[-0.07, 0], [0.09, 0]] };
const WALK: Pose = { hip: [0, -0.44], neck: [0.05, -0.76], hands: [[-0.12, -0.5], [0.2, -0.54]], feet: [[-0.15, -0.02], [0.16, 0]] };
const SEAT: Pose = { hip: [0, -0.1], neck: [0, -0.42], hands: [[0.2, -0.3], [0.22, -0.26]], feet: [[0.28, 0.02], [0.32, 0.03]], legs: [-1, -1] };
const wake = (pen: Pen, color: string, w: number) => {
  for (const [dx, y] of [[0, 0.03], [-0.06, 0.09]]) pen.curve(color, 0.02, [[-w + dx, y], [-w * 0.4 + dx, y + 0.03], [w * 0.3 + dx, y - 0.01], [w + dx, y + 0.03]]);
};

/** They swim or sail and stand on y = 0 */
const SAILORS: readonly Figure[] = [
  // A sailing boat
  (pen, yard) => {
    const { look, line, wood, red, colors } = yard;
    pen.line(line, 0.03, [0.04, -0.1], [0.04, -0.72]);
    pen.poly(look.pale, [[0.07, -0.7], [0.4, -0.2], [0.07, -0.18]]);
    pen.poly(colors[0], [[0.0, -0.66], [0.0, -0.18], [-0.16, -0.18]]);
    person(pen, yard.wear(0), -0.2, -0.08, 0.38, { ...SEAT, hands: [[0.24, -0.34], [0.3, -0.3]], mood: 'laugh' });
    pen.poly(red, [[-0.46, -0.16], [0.5, -0.16], [0.34, 0.04], [-0.32, 0.04]]);
    pen.line(look.pale, 0.03, [-0.4, -0.09], [0.44, -0.09]);
    pen.disc(wood, 0.04, -0.72, 0.02);
    wake(pen, look.pale, 0.46);
  },
  // A hairbrush is a good raft
  (pen, yard) => {
    const { look, line, wood, gold } = yard;
    for (let i = 0; i < 9; i++) pen.line(line, 0.018, [-0.3 + i * 0.075, -0.04], [-0.31 + i * 0.077, 0.06]);
    pen.limb(gold, [[0.3, -0.08], [0.56, -0.12], [0.82, -0.18]], [0.05, 0.035, 0.05]);
    pen.ball(gold, 0, -0.07, 0.4, 0.08);
    pen.line(wood, 0.026, [-0.24, -0.62], [-0.46, 0.08]);
    person(pen, { ...yard.wear(1), hat: 'straw' }, -0.06, -0.1, 0.42, { ...STAND, hands: [[-0.36, -0.7], [-0.44, -0.52]], arms: [-1, -1], mood: 'smile' });
    wake(pen, look.pale, 0.4);
  },
  // Ducks
  (pen, yard) => {
    const { look, line, gold, leaf, red } = yard;
    pen.at(0.22, 0, 0.42, (p) => drawDuck(p, look.pale, leaf, gold), 0, false, 0.05);
    for (const [k, x] of [-0.1, -0.3, -0.5].entries()) pen.at(x, 0.01 + (k % 2) * 0.03, 0.22, (p) => drawDuck(p, gold, gold, red), 0, false, 0.08);
    wake(pen, lerpColor(look.pale, line, 0.06), 0.5);
  },
  // A swimmer with a ring
  (pen, yard) => {
    const { look, red } = yard;
    const wear = { ...yard.wear(2), hat: 'band' as const };
    pen.clip((c) => c.rect(-0.5, -0.7, 1, 0.68), () => person(pen, wear, 0, 0.1, 0.5, { hip: [0, -0.1], neck: [0, -0.42], hands: [[-0.3, -0.66], [0.3, -0.66]], feet: [[-0.04, 0.1], [0.04, 0.1]], face: 0, mood: 'laugh', arms: [1, -1] }));
    pen.ball(red, 0, -0.03, 0.24, 0.1);
    for (let i = 0; i < 5; i++) pen.disc(look.pale, Math.cos(0.4 + i * 0.6) * 0.18, -0.01 + Math.sin(0.4 + i * 0.6) * 0.06, 0.035, 0.026);
    wake(pen, look.pale, 0.34);
  },
  // Two children slide down
  (pen, yard) => {
    const { look, colors } = yard;
    for (const [x, k] of [[-0.2, 3], [0.14, 4]] as const) person(pen, { ...yard.wear(k), child: true }, x, 0.02, 0.42, { ...SEAT, hands: [[-0.06, -0.8], [0.12, -0.84]], arms: [-1, 1], mood: 'laugh' });
    pen.limb(colors[1 % colors.length], [[-0.34, 0.03], [0, 0.05], [0.3, 0.02]], [0.03, 0.035, 0.03]);
    for (const [x, y] of [[-0.42, -0.1], [-0.5, -0.2], [-0.46, -0.3]]) pen.line(look.pale, 0.02, [x, y], [x - 0.14, y - 0.02]);
  },
];

/** They have business on the bank */
const BANK: readonly Figure[] = [
  // The barber has lost the way
  (pen, yard) => {
    const { look, line, red, leaf, steel } = yard;
    pen.box(look.pale, 0.42, -0.52, 0.12, 0.46, 0.03);
    pen.clip((c) => c.rect(0.43, -0.51, 0.1, 0.44), () => {
      for (let i = 0; i < 6; i++) pen.line(red, 0.045, [0.4, -0.5 + i * 0.12], [0.56, -0.58 + i * 0.12]);
    });
    for (const y of [-0.56, -0.05]) pen.box(steel, 0.4, y, 0.16, 0.05, 0.02);
    person(pen, { ...yard.wear(5), style: 6, hat: 'none', legs: 'trousers', cloth: 0 }, 0, 0, 0.54, { ...STAND, hands: [[0.24, -0.52], [0.28, -0.5]], mood: 'open', nod: 0.18 }, {
      chest: (p) => {
        p.box(look.pale, -0.02, 0.1, 0.13, 0.42, 0.02, 0.016);
        p.line(line, 0.016, [0.02, 0.22], [0.08, 0.22]);
      },
      held: [null, (p) => {
        p.poly(look.pale, [[-0.12, -0.16], [0.02, -0.1], [0.14, -0.17], [0.28, -0.11], [0.28, 0.13], [0.14, 0.07], [0.02, 0.14], [-0.12, 0.08]], 0.022);
        p.curve(red, 0.024, [[-0.08, 0], [0.04, -0.03], [0.12, 0.03], [0.24, -0.04]]);
        p.disc(leaf, 0.0, 0.07, 0.03);
      }],
    });
  },
  // An angler has caught a bow
  (pen, yard) => {
    const { line, red, wood } = yard;
    pen.box(wood, -0.16, -0.12, 0.24, 0.12, 0.02);
    person(pen, { ...yard.wear(6), hat: 'straw' }, -0.04, -0.1, 0.5, { ...SEAT, feet: [[0.24, 0.16], [0.28, 0.18]], hands: [[0.24, -0.34], [0.3, -0.36]], mood: 'smile' });
    pen.curve(line, 0.02, [[0.1, -0.24], [0.42, -0.62], [0.62, -0.72]]);
    pen.line(line, 0.012, [0.62, -0.72], [0.64, -0.34]);
    for (const s of [-1, 1]) pen.poly(red, [[0.64, -0.3], [0.64 + s * 0.13, -0.38], [0.64 + s * 0.13, -0.22]]);
  },
  // Washing day
  (pen, yard) => {
    const { look, steel, line } = yard;
    person(pen, { ...yard.wear(7), hat: 'scarf' }, -0.1, 0, 0.52, { ...STAND, neck: [0.06, -0.76], hands: [[0.22, -0.62], [0.32, -0.66]], mood: 'smile' }, {
      held: [null, (p) => {
        p.box(steel, -0.08, -0.12, 0.2, 0.18, 0.02, 0.022);
        p.line(line, 0.05, [0.1, -0.02], [0.28, -0.12]);
        p.line(steel, 0.03, [0.1, -0.02], [0.28, -0.12]);
        for (const k of [0, 1, 2]) p.line(look.pale, 0.02, [0.3 + k * 0.03, -0.1 + k * 0.02], [0.34 + k * 0.05, 0.12 + k * 0.06]);
      }],
    });
    for (const [x, y, r] of [[0.2, -0.1, 0.07], [0.3, -0.16, 0.08], [0.4, -0.09, 0.08], [0.31, -0.04, 0.07], [0.16, -0.02, 0.05], [0.44, -0.24, 0.03]]) pen.ball(look.pale, x, y, r, undefined, 0, 0.012);
  },
];

/** A comb lies from bank to bank and people walk over it */
function combBridge(pen: Pen, yard: Yard, color: string, long: number) {
  const { look } = pen;
  for (let i = 0; i < 17; i++) {
    const x = (i / 16 - 0.5) * (long - 0.16);
    pen.limb(color, [[x, 0.04], [x, i % 16 ? 0.3 : 0.34]], [i % 16 ? 0.015 : 0.032, i % 16 ? 0.01 : 0.026], 0.014);
  }
  pen.box(color, -long / 2, -0.05, long, 0.13, 0.06);
  pen.line(light(look, color, 0.5), 0.022, [-long / 2 + 0.07, -0.015], [long / 2 - 0.07, -0.015]);
  for (const x of [-0.42, 0, 0.42]) pen.disc(deep(look, color, 0.4), x * long, 0.035, 0.022);
}

const tree = (pen: Pen, leaf: string, trunk: string, x: number, y: number, h: number, kind: number) => {
  pen.line(trunk, 0.05, [x, y], [x, y - h * 0.4]);
  if (kind < 0.5) pen.blob(leaf, [[x, y - h * 1.2], [x + h * 0.2, y - h * 0.7], [x + h * 0.13, y - h * 0.24], [x - h * 0.13, y - h * 0.24], [x - h * 0.2, y - h * 0.7]]);
  else {
    pen.ball(leaf, x, y - h * 0.62, h * 0.32, h * 0.34);
    pen.arc(light(pen.look, leaf, 0.3), 0.025, x - h * 0.06, y - h * 0.66, h * 0.17, 3, 4.4);
  }
};
const cottage = (pen: Pen, { look, red, wood, gold, line }: Yard, x: number, y: number) => {
  pen.box(wood, x + 0.06, y - 0.42, 0.07, 0.16);
  pen.box(look.pale, x - 0.17, y - 0.2, 0.34, 0.2);
  pen.poly(red, [[x - 0.24, y - 0.19], [x, y - 0.4], [x + 0.24, y - 0.19]]);
  pen.box(gold, x - 0.12, y - 0.15, 0.08, 0.08, 0, 0.012);
  pen.box(line, x + 0.02, y - 0.14, 0.09, 0.14, 0.01, 0);
};

// scheme-mode: semantic — bg tints the land, foregrounds give the dyed hair and the clothes
export const longHairRivers: PatternGenerator = {
  name: 'long-hair-rivers',
  displayName: 'Long Hair Rivers',
  description:
    'Calm people whose hair is so long that it runs through the land as rivers, straight, curled, coiled and plaited: boats sail on it, a comb is a bridge, children slide, ducks swim and the barber looks at the map.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hairLength = getParam(options, paramDefs, 'hairLength');
    const currents = getParam(options, paramDefs, 'currents');
    const travellers = getParam(options, paramDefs, 'travellers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.245, 58);
    const [slideX, slideY, slope, phaseA, phaseB, firstWeave, firstTone, firstSkin, firstFigure, weaveStep] = rolls(forkRand(rand), 10);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const landAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.022);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [3.7, 1.42];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.9];
    const line = lerpColor(ink, look.brights[0], 0.05);
    const colors = look.single ? [0.42, 0.7, 0.56].map((level) => toned(look, look.brights[0], level)) : look.brights.map((color, i) => toned(look, color, 0.54 + [0, 0.12, -0.06][i % 3]));
    const green = look.single ? look.brights[0] : nearestHue(look.brights, 130);
    const land = night ? toned(look, lerpColor(bg, green, 0.5), 0.2) : lerpColor(bg, toned(look, green, 0.7), look.single ? 0.24 : 0.42);
    const field = night ? lerpColor(land, pale, 0.07) : lerpColor(land, pale, 0.2);
    const sand = night ? lerpColor(land, pale, 0.34) : lerpColor(pale, land, 0.12);
    const leaf = night ? toned(look, green, 0.42) : toned(look, green, 0.46);
    pen.flat(land, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    // Natural tones first, then what the dyer has in stock
    const natural = look.single ? [0.12, 0.62, 0.34, 0.84, 0.22].map((by) => lerpColor(ink, pale, by)) : hasWarmth(fgColors) ? ['#2f2724', '#a4522c', '#6b4129', '#e0b060', '#b7b2ab', '#47302a'] : [0.12, 0.6, 0.34, 0.84, 0.2].map((by) => lerpColor(ink, pale, by));
    const dyed = colors;
    const tresses = natural.flatMap((tone, i) => [tone, dyed[(i * 2 + Math.floor(firstTone * dyed.length)) % dyed.length]]);

    const tilt = (slope - 0.5) * 0.2;
    const force = mix(0.06, 0.46, currents);
    const flow = (x: number, row: number) => offY + row * down + x * tilt + force * (Math.sin(x * 1.12 + phaseA * TAU + row * 0.4) * 0.6 + Math.sin(x * 0.51 + phaseB * TAU - row * 0.55) * 0.6);

    const spanY = halfY + 1.6 + Math.abs(tilt) * halfX;
    const weaveStride = pick([1, 5], weaveStep);
    const [firstRow, lastRow] = [Math.floor((-spanY - offY) / down) - 1, Math.ceil((spanY - offY) / down)];
    const rows = Array.from({ length: lastRow - firstRow + 1 }, (_, index) => {
      const row = firstRow + index;
      const shift = offX + wrap(row, 2) * across * 0.5 + wrap(row, 3) * 0.2;
      const cells = [];
      for (let col = Math.floor((-halfX - shift) / across) - 2; col <= Math.ceil((halfX - shift) / across) + 1; col++) {
        const [dx, size, face, cloth] = rolls(cellAt(row, col), 4);
        const x = shift + col * across + (dx - 0.5) * 0.3;
        const y = flow(x, row) - 0.12;
        const serial = col + row * 2;
        const shown = x + across + 0.6 > -halfX && x - 0.8 < halfX && y + 1.6 > -halfY && y - 1.5 < halfY;
        cells.push({ x, y, col, serial, size: 0.36 + size * 0.05, face, cloth, shown });
      }
      const streams = cells.map(({ x, y, col, serial, shown }) => {
        const weave = wrap(serial * weaveStride + Math.floor(firstWeave * WEAVES.length), WEAVES.length);
        const long = across * mix(0.62, 1.02, (hairLength - 0.45) / 0.55);
        const falls = weave === 4;
        const cliff = x + long * 0.5;
        const points: Dot[] = Array.from({ length: 121 }, (_, i) => {
          const px = x + 0.02 + (i / 120) * (long - 0.02);
          const drop = falls ? 0.56 * smoothStep((px - cliff) / 0.2) * (1 - smoothStep((px - cliff - 0.4) / (long * 0.34))) : 0;
          return [px, mix(y - 0.12, flow(px, row) + drop, smoothStep((px - x) / 0.62))];
        });
        const stream = streamOf(points, 90, (t) => 0.33 * (1 + 0.1 * Math.sin(t * 9 + serial)) * (weave === 4 ? 1 : 1 - 0.78 * smoothStep((t - 0.8) / 0.2)));
        const color = tresses[wrap(serial * 3 + row + Math.floor(firstTone * tresses.length), tresses.length)];
        const level = lightness(color) / lightness(ink) < 3;
        const tress: Tress = { color, dark: level ? lerpColor(color, ink, 0.55) : deep(look, color, 0.42), bright: light(look, color, level ? 0.3 : 0.45), trim: distinct(color, [colors[wrap(serial, colors.length)], colors[wrap(serial + 1, colors.length)], pale], 90) };
        const [bankThere, bankAt] = rolls(cellAt(row, col, 3), 2);
        const place = placeIn(stream, falls ? 0.2 : 0.62 + bankAt * 0.08, 1.1);
        const bank: Dot | null = bankThere < travellers * 0.85 ? [place[0], place[1] + 0.42] : null;
        return { weave, long, stream, tress, falls, shown, bank };
      });

      const yardAt = (col: number, k: number): Yard => ({
        look,
        line,
        wood: lerpColor(near(look, 28, 0.5), near(look, 36, 0.6), 0.4),
        gold: near(look, 45, 0.76),
        red: near(look, 5, 0.5),
        leaf: near(look, 140, 0.46),
        steel: lerpColor(ink, pale, 0.68),
        colors,
        wear: (n) => wearOf(look, wearAt(row, col, k * 20 + n), land, colors),
      });
      return { row, cells, streams, yardAt };
    });

    // Fields first, then all rivers, then everybody who lives there
    for (const { row, cells } of rows) for (const { x: head, col, shown } of cells) for (let i = 0; i < 5; i++) {
      const [dx, dy, wide, high] = rolls(landAt(row, col, i, 1), 4);
      const x = head + ((i + dx) * across) / 5;
      if (shown) pen.disc(field, x, flow(x, row) - 0.7 + (dy - 0.5) * 0.3, 0.4 + wide * 0.4, 0.12 + high * 0.1);
    }
    for (const { streams } of rows) streams.forEach(({ stream, weave, tress, long, falls, shown }) => {
        if (!shown) return;
        // Sandy banks
        pen.stroke(sand, 0.17, ribbonOf(stream, 60, () => 1.02));
        if (falls) {
          // The rock it falls from
          const [x0, y0] = placeIn(stream, 0.43, 0.8);
          const stone = lerpColor(ink, pale, night ? 0.42 : 0.62);
          const wall: Dot[] = [[x0 - 0.62, y0 - 0.02], [x0 - 0.2, y0 - 0.1], [x0 + 0.42, y0 - 0.1], [x0 + 0.4, y0 + 0.62], [x0 + 0.02, y0 + 0.66], [x0 - 0.3, y0 + 0.5], [x0 - 0.52, y0 + 0.3]];
          pen.poly(stone, wall);
          pen.facet(lerpColor(stone, ink, 0.2), [x0 - 0.1, y0], [x0 + 0.42, y0 - 0.1], [x0 + 0.4, y0 + 0.62], [x0 + 0.02, y0 + 0.66]);
          for (const [dx, dy] of [[-0.36, 0.14], [-0.1, 0.3], [-0.2, 0.46], [0.06, 0.12]]) pen.line(lerpColor(stone, ink, 0.45), 0.024, [x0 + dx, y0 + dy], [x0 + dx + 0.12, y0 + dy + 0.02]);
        }
        WEAVES[weave](pen, stream, tress, long);
        if (falls) {
          // Foam at the foot
          const low = stream.reduce((best, one, i) => (i > 40 && i < 72 && one.y > best.y ? one : best), stream[45]);
          for (const [dx, dy, r] of [[-0.42, 0.14, 0.07], [-0.33, 0.23, 0.1], [-0.18, 0.3, 0.12], [0.0, 0.32, 0.1], [0.14, 0.31, 0.07], [-0.46, 0.02, 0.035], [0.24, 0.26, 0.04]]) pen.ball(pale, low.x + dx, low.y + dy, r, undefined, 0, 0.014);
        }
    });
    rows.forEach(({ row, cells, streams, yardAt }, index) => {
      // Who and what already stands in the meadow above this river
      const taken: [number, number][] = [...cells.map(({ x }): [number, number] => [x, 0.72]), ...(rows[index - 1]?.cells ?? []).map(({ x }): [number, number] => [x, 0.7]), ...(rows[index - 1]?.streams ?? []).flatMap(({ bank }): [number, number][] => (bank ? [[bank[0], 0.62]] : []))];
      const free = (x: number, room: number) => taken.every(([at, half]) => Math.abs(at - x) > half + room);
      for (const { x: head, col, shown } of cells) {
        if (!shown) continue;
        const [there, dx] = rolls(cellAt(row, col, 1), 2);
        const home = head + across * (0.42 + dx * 0.3);
        if (there < 0.75 && free(home, 0.1)) {
          taken.push([home, 0.24]);
          cottage(pen, yardAt(col, 0), home, flow(home, row) - 0.5);
        }
        for (let i = 0; i < 9; i++) {
          const [slip, kind, size] = rolls(landAt(row, col, i), 3);
          const x = head + ((i + slip) * across) / 9;
          const y = flow(x, row) - 0.5;
          if (kind < 0.6 && free(x, 0.06)) {
            taken.push([x, 0.1]);
            tree(pen, kind < 0.3 ? leaf : deep(look, leaf, 0.14), lerpColor(ink, near(look, 28, 0.5), 0.6), x, y, 0.28 + size * 0.1, size);
          } else if (free(x, -0.1)) for (const [tx, ty] of [[0, 0], [0.14, 0.05], [-0.1, 0.07]]) for (const s of [-1, 0, 1]) pen.line(leaf, 0.022, [x + tx, y - 0.1 + ty], [x + tx + s * 0.04, y - 0.18 + ty]);
        }
      }

      cells.forEach(({ x, y, col, serial, size, face, cloth, shown }, i) => {
        if (!shown) return;
        const { weave, stream, tress, falls, bank, long } = streams[i];
        const kind = Math.floor(face * 6);
        const skin = look.skins[wrap(serial * 2 + row + Math.floor(firstSkin * look.skins.length), look.skins.length)];
        const top = distinct(land, [colors[wrap(serial + Math.floor(cloth * 5), colors.length)], colors[wrap(serial + 1, colors.length)], pale], 80);
        pen.at(x, y, size, (p) => sleeper(p, skin, tress, distinct(skin, [top, pale, ink], 80), distinct(top, [colors[wrap(serial + 2, colors.length)], pale], 85), kind, weave), (cloth - 0.5) * 0.24, false, 0.055);
        // Grass in front of the shoulders
        for (let k = 0; k < 7; k++) pen.disc(k % 2 ? land : field, x - 0.54 + k * 0.18, y + size * 2.24 + (k % 3) * 0.02, 0.15, 0.075);
        for (const [dx, dy] of [[-0.42, 0], [-0.14, 0.05], [0.2, 0.0], [0.46, 0.04]]) for (const s of [-1, 0, 1]) pen.line(leaf, 0.026, [x + dx, y + size * 2.28 + dy], [x + dx + s * 0.05, y + size * 2.28 + dy - 0.11]);

        const [bridge, sail, second, way] = rolls(cellAt(row, col, 2), 4);
        const at = wrap(serial + Math.floor(firstFigure * SAILORS.length), SAILORS.length);
        const sails = (t: number, k: number) => {
          const [px, py] = placeIn(stream, t, 0.1);
          pen.at(px, py, 0.96, (p) => SAILORS[k](p, yardAt(col, 1 + k)), turnIn(stream, t) * 0.7);
        };
        const crosses = bridge < 0.44 * travellers + 0.04 && !falls;
        if (crosses) {
          const [px, py] = placeIn(stream, 0.42, 0);
          const lean = way < 0.5 ? -0.62 : 0.6;
          const yard = yardAt(col, 9);
          pen.at(px, py, 1, (p) => combBridge(p, yard, distinct(tress.color, [colors[wrap(serial + 2, colors.length)], yard.gold, pale], 90), 1.42), lean);
          for (const [k, d] of [-0.34, 0.12, 0.42].entries()) if (k < 2 || second < travellers) person(pen, { ...yard.wear(k), child: k === 1 }, px + d * Math.cos(lean), py + d * Math.sin(lean) - 0.05, k === 1 ? 0.34 : 0.42, { ...WALK, mood: k ? 'laugh' : 'smile' });
        }
        if (sail < travellers) sails(crosses ? 0.7 : Math.max(0.34, 1.3 / long), at);
        if (second < travellers - 0.1 && hairLength > 0.6) sails(falls ? 0.82 : crosses ? 0.88 : 0.66, wrap(at + 2, SAILORS.length));
        if (bank) pen.at(bank[0], bank[1], 0.9, (p) => BANK[wrap(serial + row + Math.floor(firstFigure * 7), BANK.length)](p, yardAt(col, 7)));
      });
    });
    ctx.restore();
  },
};
