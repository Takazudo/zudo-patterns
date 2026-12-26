import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'kiteSize', label: 'Kite Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'duels', label: 'Duels (crossed and cut lines)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'roofs', label: 'Roofs (busy people)', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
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
  /** Takes the place of the head, for animals that walk upright; the radius is one */
  mask?: (pen: Pen) => void;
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
    if (extra.mask) extra.mask(head);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

/** A pen in the middle of the picture, and half the size of the picture in its units */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Common poses ─────────

const POSES = {
  stand: { hip: [0, -0.47], neck: [0, -0.78], hands: [[-0.15, -0.46], [0.15, -0.46]], feet: [[-0.065, -0.03], [0.065, -0.03]], face: 0 },
  wave: { hip: [0, -0.47], neck: [0.01, -0.78], hands: [[-0.16, -0.48], [0.23, -0.98]], feet: [[-0.07, -0.03], [0.07, -0.03]], face: 0, arms: [1, -1], mood: 'laugh' },
  cheer: { hip: [0, -0.48], neck: [0, -0.79], hands: [[-0.23, -1.02], [0.23, -1.02]], feet: [[-0.09, -0.03], [0.09, -0.03]], face: 0, arms: [1, -1], mood: 'laugh' },
  walk: { hip: [0, -0.46], neck: [0.03, -0.77], hands: [[0.17, -0.53], [-0.12, -0.5]], feet: [[0.14, -0.04], [-0.15, -0.04]], face: 1 },
  run: { hip: [0, -0.46], neck: [0.09, -0.75], hands: [[0.26, -0.6], [-0.14, -0.56]], feet: [[0.2, -0.12], [-0.22, -0.13]], face: 1, mood: 'laugh' },
  point: { hip: [0, -0.47], neck: [0, -0.78], hands: [[-0.1, -0.49], [0.31, -0.81]], feet: [[-0.07, -0.03], [0.08, -0.03]], face: 1, mood: 'open' },
  carry: { hip: [0, -0.46], neck: [-0.01, -0.77], hands: [[0.24, -0.57], [0.22, -0.55]], feet: [[0.12, -0.04], [-0.12, -0.04]], face: 1 },
  up: { hip: [0, -0.47], neck: [0.01, -0.78], hands: [[0.12, -1.06], [0.2, -1.03]], feet: [[-0.07, -0.03], [0.09, -0.03]], face: 1, nod: -0.25, mood: 'smile' },
  climb: { hip: [-0.05, -0.45], neck: [-0.03, -0.77], hands: [[0.12, -1], [0.13, -0.82]], feet: [[0.1, -0.22], [0.08, -0.03]], face: 1, nod: -0.1 },
  sit: { hip: [0, -0.3], neck: [0, -0.61], hands: [[-0.12, -0.36], [0.12, -0.36]], feet: [[-0.09, -0.03], [0.09, -0.03]], face: 0 },
  sitSide: { hip: [0, -0.28], neck: [0, -0.59], hands: [[0.18, -0.4], [0.2, -0.38]], feet: [[0.21, -0.03], [0.24, -0.03]], face: 1 },
  sleep: { hip: [0, -0.28], neck: [-0.04, -0.58], hands: [[0.1, -0.3], [0.12, -0.28]], feet: [[0.25, -0.03], [0.29, -0.03]], face: 1, nod: 0.35, mood: 'sleep' },
} satisfies Record<string, Pose>;

// ── Animals ─────────

type Kind = 'bear' | 'cat' | 'dog' | 'mouse' | 'rabbit' | 'fox' | 'pig' | 'monkey' | 'elephant' | 'zebra' | 'giraffe' | 'lion' | 'panda' | 'frog' | 'sloth' | 'koala' | 'crocodile' | 'owl';

/** The head of an animal from the front, with a radius of one */
function beastHead(pen: Pen, kind: Kind, fur: string, mark: string, mood: Mood = 'smile') {
  const { look } = pen;
  const belly = light(look, fur, 0.55);
  const feature = distinct(fur, [look.ink, look.pale], 95);
  const cheek = lerpColor(belly, look.single ? look.ink : near(look, 8, 0.5), 0.3);
  const sides = [-1, 1] as const;
  // Ears and horns
  for (const s of sides) {
    if (kind === 'bear' || kind === 'panda' || kind === 'lion') {
      if (kind !== 'lion') {
        pen.ball(kind === 'panda' ? mark : fur, s * 0.74, -0.78, 0.36);
        pen.disc(kind === 'panda' ? mark : belly, s * 0.74, -0.76, 0.18);
      }
    } else if (kind === 'mouse' || kind === 'koala' || kind === 'monkey') {
      const [x, y, r] = kind === 'mouse' ? [0.82, -0.78, 0.56] : kind === 'koala' ? [1.02, -0.42, 0.52] : [1.02, 0, 0.36];
      pen.ball(fur, s * x, y, r);
      pen.disc(cheek, s * x, y, r * 0.58);
    } else if (kind === 'cat' || kind === 'fox') {
      pen.form(fur, (c) => {
        c.moveTo(s * 0.98, 0);
        c.quadraticCurveTo(s * 1.14, -0.8, s, -1.3);
        c.quadraticCurveTo(s * 0.5, -1.1, s * 0.12, -0.72);
        c.closePath();
      });
      pen.facet(kind === 'fox' ? mark : cheek, [s * 0.84, -0.5], [s * 0.92, -1.06], [s * 0.42, -0.8]);
    } else if (kind === 'rabbit') {
      pen.limb(fur, [[s * 0.36, -0.7], [s * 0.5, -1.5], [s * 0.62, -1.95]], [0.2, 0.28, 0.14]);
      pen.limb(cheek, [[s * 0.38, -0.9], [s * 0.5, -1.5], [s * 0.6, -1.8]], [0.09, 0.14, 0.05], 0);
    } else if (kind === 'pig') pen.poly(fur, [[s * 0.25, -0.8], [s * 0.95, -1.2], [s * 0.9, -0.4]]);
    else if (kind === 'elephant') pen.blob(fur, [[s * 0.6, -0.8], [s * 1.5, -1], [s * 1.95, -0.2], [s * 1.6, 0.6], [s * 1, 0.7], [s * 0.7, 0.2]]);
    else if (kind === 'zebra' || kind === 'giraffe') {
      pen.limb(fur, [[s * 0.5, -0.7], [s * 0.98, -1.06]], [0.2, 0.12]);
      if (kind === 'giraffe') {
        pen.limb(fur, [[s * 0.26, -0.8], [s * 0.3, -1.35]], [0.1, 0.09]);
        pen.ball(mark, s * 0.3, -1.42, 0.16);
      }
    } else if (kind === 'owl') pen.poly(mark, [[s * 0.2, -0.86], [s * 0.86, -1.34], [s * 0.94, -0.4]]);
  }
  if (kind === 'lion') for (let i = 0; i < 12; i++) pen.ball(mark, ...polar(0.98, (i / 12) * TAU), 0.42);
  if (kind === 'lion') pen.disc(mark, 0, 0, 1.05);
  if (kind === 'zebra') pen.limb(mark, [[0, -0.7], [0.02, -1.25]], [0.26, 0.2]);
  // Skull
  const long = kind === 'zebra' || kind === 'giraffe';
  const skull: Dot[] = long
    ? [[0, -0.92], [0.56, -0.78], [0.7, -0.2], [0.52, 0.5], [0.56, 0.98], [0, 1.24], [-0.56, 0.98], [-0.52, 0.5], [-0.7, -0.2], [-0.56, -0.78]]
    : kind === 'frog'
      ? [[0, -0.62], [0.7, -0.6], [1.14, 0.1], [0.84, 0.68], [0, 0.84], [-0.84, 0.68], [-1.14, 0.1], [-0.7, -0.6]]
      : [[0, -0.92], [0.62, -0.78], [0.98, -0.16], [0.86, 0.5], [0, 0.88], [-0.86, 0.5], [-0.98, -0.16], [-0.62, -0.78]];
  if (kind === 'frog') for (const s of sides) pen.ball(fur, s * 0.56, -0.62, 0.38);
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(fur, trace);
  pen.clip(trace, () => {
    if (kind === 'zebra') for (const y of [-0.62, -0.3, 0.06, 0.42]) for (const s of sides) pen.limb(mark, [[s * 0.9, y - 0.12], [s * 0.2, y + 0.08]], [0.12, 0.02], 0);
    if (kind === 'giraffe') for (const [x, y] of [[-0.4, -0.55], [0.42, -0.5], [0, -0.2], [-0.5, 0.2], [0.5, 0.24]]) pen.disc(mark, x, y, 0.17, 0.14);
    if (kind === 'panda' || kind === 'sloth') for (const s of sides) pen.disc(mark, s * 0.44, 0.02, 0.32, kind === 'panda' ? 0.36 : 0.2, s * 0.5);
    if (kind === 'fox') for (const s of sides) pen.disc(belly, s * 0.62, 0.56, 0.56, 0.5);
    if (kind === 'monkey') {
      for (const s of sides) pen.disc(belly, s * 0.34, -0.08, 0.42, 0.44);
      pen.disc(belly, 0, 0.46, 0.68, 0.46);
    }
    if (kind === 'dog') pen.disc(mark, -0.52, -0.2, 0.48, 0.6);
    if (long) pen.disc(kind === 'zebra' ? mark : belly, 0, 0.98, 0.6, 0.44);
    if (kind === 'owl') for (const s of sides) pen.disc(belly, s * 0.42, -0.02, 0.46);
    if (kind === 'cat') for (const x of [-0.26, 0, 0.26]) pen.limb(mark, [[x * 1.2, -1], [x * 0.9, -0.5]], [0.09, 0.03], 0);
  });
  if (kind === 'dog') for (const s of sides) pen.limb(mark, [[s * 0.66, -0.78], [s * 1.12, -0.4], [s * 1.08, 0.3]], [0.16, 0.3, 0.22]);
  // Nose and snout
  const nose = distinct(belly, [look.ink, look.pale], 95);
  if (['bear', 'cat', 'dog', 'mouse', 'rabbit', 'lion', 'panda'].includes(kind)) pen.disc(belly, 0, 0.42, 0.48, 0.34);
  const mouthY = kind === 'frog' ? 0.22 : long ? 1.02 : 0.52;
  if (kind === 'pig') {
    pen.ball(cheek, 0, 0.3, 0.42, 0.3);
    for (const s of sides) pen.disc(nose, s * 0.15, 0.3, 0.07, 0.11);
  } else if (kind === 'elephant') {
    pen.limb(fur, [[0, 0.1], [0.02, 0.8], [0.12, 1.4], [0.5, 1.6]], [0.32, 0.27, 0.2, 0.16]);
    for (const y of [0.5, 0.8, 1.1]) pen.line(deep(look, fur, 0.35), 0.06, [-0.16, y], [0.18, y + 0.04]);
  } else if (kind === 'koala') pen.ball(nose, 0, 0.2, 0.22, 0.34);
  else if (kind === 'crocodile') {
    pen.blob(fur, [[-0.5, 0.05], [0.5, 0.05], [0.62, 0.9], [0.4, 1.3], [-0.4, 1.3], [-0.62, 0.9]]);
    for (const s of sides) {
      pen.disc(nose, s * 0.18, 1.08, 0.07);
      for (const y of [0.5, 0.8, 1.06]) pen.facet(look.pale, [s * 0.62, y - 0.1], [s * 0.62, y + 0.1], [s * 0.42, y]);
    }
  } else if (kind === 'owl') pen.poly(near(look, 42, 0.7), [[-0.16, 0.12], [0.16, 0.12], [0, 0.48]]);
  else if (long) for (const s of sides) pen.disc(kind === 'zebra' ? belly : nose, s * 0.22, 0.86, 0.07, 0.1);
  else if (kind !== 'frog') pen.disc(nose, 0, kind === 'monkey' ? 0.22 : 0.26, 0.16, 0.11);
  // Eyes and mouth
  for (const s of sides) {
    const [x, y] = kind === 'frog' ? [s * 0.56, -0.62] : long ? [s * 0.46, -0.24] : [s * 0.4, -0.06];
    const around = kind === 'panda' || kind === 'sloth' ? mark : kind === 'dog' && s < 0 ? mark : kind === 'monkey' || kind === 'owl' ? belly : fur;
    const eye = distinct(around, [look.ink, look.pale], 95);
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(eye, 0.1, x, mood === 'sleep' ? y - 0.05 : y + 0.08, 0.17, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(eye, x, y, kind === 'owl' ? 0.2 : 0.12, kind === 'owl' ? 0.2 : 0.16);
  }
  if (kind === 'elephant' || kind === 'crocodile' || kind === 'owl') return;
  const lip = kind === 'frog' || kind === 'pig' || kind === 'koala' || kind === 'sloth' ? feature : kind === 'zebra' ? belly : nose;
  if (mood === 'laugh' || mood === 'open') pen.disc(lip, 0, mouthY + (kind === 'pig' ? 0.18 : 0.06), mood === 'laugh' ? 0.24 : 0.14, 0.13);
  else pen.arc(lip, 0.08, 0, mouthY - (kind === 'frog' ? 0.4 : 0.12), kind === 'frog' ? 0.62 : 0.2, 0.15 * Math.PI, 0.85 * Math.PI);
}

/** A cat that sits and looks at us, one unit tall */
function cat(pen: Pen, fur: string, mark: string, mood: Mood = 'smile') {
  const { look } = pen;
  pen.limb(fur, [[0.2, -0.06], [0.48, -0.03], [0.6, -0.2], [0.5, -0.36]], [0.06, 0.06, 0.055, 0.035]);
  const body: Dot[] = [[0, -0.7], [0.18, -0.6], [0.28, -0.36], [0.32, -0.1], [0.22, 0], [-0.22, 0], [-0.32, -0.1], [-0.28, -0.36], [-0.18, -0.6]];
  pen.blob(fur, body);
  pen.disc(light(look, fur, 0.5), 0, -0.36, 0.12, 0.2);
  for (const s of [-1, 1]) pen.limb(fur, [[s * 0.08, -0.36], [s * 0.08, -0.03]], [0.055, 0.055]);
  pen.at(0, -0.74, 0.24, (head) => beastHead(head, 'cat', fur, mark, mood), 0, false, 0.09);
}

/** Fills an outline with one of twelve bold designs. `step` is the size of the repeat. */
function cloth(pen: Pen, trace: (ctx: Ctx) => void, [x0, y0, x1, y1]: readonly [number, number, number, number], kind: number, colors: readonly [string, string, string], step: number, rim = pen.rim) {
  const [a, b, c] = colors;
  pen.form(a, trace, rim);
  if (step * pen.pixel < 3) return;
  pen.clip(trace, () => {
    const cols = Math.ceil((x1 - x0) / step) + 1;
    const rows = Math.ceil((y1 - y0) / step) + 1;
    const each = (draw: (x: number, y: number, i: number, j: number) => void) => {
      for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) draw(x0 + i * step, y0 + j * step, i, j);
    };
    const h = step / 2;
    if (kind === 0) for (let j = 0; j < rows; j++) pen.flat(j % 2 ? b : c, x0, y0 + j * step, x1 - x0, step * 0.55);
    if (kind === 1) for (let i = 0; i < cols; i++) pen.flat(b, x0 + i * step, y0, step * 0.5, y1 - y0);
    if (kind === 2) each((x, y, _, j) => pen.disc(b, x + (j % 2) * h, y + h, step * 0.27));
    if (kind === 3) for (let j = 0; j < rows; j++) pen.line(j % 2 ? c : b, step * 0.26, ...Array.from({ length: cols * 2 }, (_, i): Dot => [x0 + i * h, y0 + j * step + (i % 2 ? h : 0)]));
    if (kind === 4) each((x, y, i, j) => (i + j) % 2 && pen.flat(b, x, y, step * 1.02, step * 1.02));
    if (kind === 5) each((x, y, i, j) => pen.facet((i + j) % 2 ? b : c, [x + h, y], [x + step * 0.9, y + h], [x + h, y + step], [x + step * 0.1, y + h]));
    if (kind === 6) {
      for (let i = 0; i < cols; i++) pen.flat(withAlpha(b, 0.6), x0 + i * step, y0, step * 0.5, y1 - y0);
      for (let j = 0; j < rows; j++) pen.flat(withAlpha(b, 0.6), x0, y0 + j * step, x1 - x0, step * 0.5);
      for (let i = 0; i < cols; i++) pen.flat(c, x0 + (i + 0.72) * step, y0, step * 0.07, y1 - y0);
    }
    if (kind === 7) each((x, y, _, j) => {
      const [mx, my] = [x + h + (j % 2) * h, y + h];
      for (let k = 0; k < 5; k++) pen.disc(b, ...polar(step * 0.2, (k / 5) * TAU, mx, my), step * 0.13);
      pen.disc(c, mx, my, step * 0.11);
    });
    if (kind === 8) each((x, y, _, j) => {
      pen.disc(j % 2 ? b : c, x + (j % 2) * h, y + step, h * 1.02);
      pen.disc(a, x + (j % 2) * h, y + step, h * 0.55);
    });
    if (kind === 9) for (let i = -rows; i < cols; i++) pen.line(b, step * 0.36, [x0 + i * step, y0], [x0 + i * step + (y1 - y0), y1]);
    if (kind === 10) each((x, y, i, j) => {
      pen.facet((i + j) % 2 ? b : c, [x, y + step], [x + h, y + step * 0.1], [x + step, y + step]);
    });
    if (kind === 11) each((x, y, i, j) => {
      const s = step * 0.17;
      if ((i + j) % 2) pen.disc(c, x + h, y + h, s * 0.8);
      else for (const t of [0, 1, 2]) pen.line(b, s * 0.7, polar(step * 0.36, (t / 3) * Math.PI, x + h, y + h), polar(step * 0.36, (t / 3) * Math.PI + Math.PI, x + h, y + h));
    });
  });
}

const DESIGNS = 14;
const DIAMOND: readonly Dot[] = [[0, -1], [0.84, -0.12], [0, 1], [-0.84, -0.12]];

/** A paper kite with a radius of one: two spars and a small fin, no tail */
function kite(pen: Pen, design: number, [a, b, c]: readonly [string, string, string], tilt: number) {
  pen.at(0, 0, 1, (p) => {
    p.poly(b, [[0, 0.8], [0.22, 1.26], [-0.22, 1.26]]);
    const outline = (x: Ctx) => {
      x.moveTo(...DIAMOND[0]);
      x.quadraticCurveTo(0.5, -0.5, ...DIAMOND[1]);
      x.quadraticCurveTo(0.42, 0.34, ...DIAMOND[2]);
      x.quadraticCurveTo(-0.42, 0.34, ...DIAMOND[3]);
      x.quadraticCurveTo(-0.5, -0.5, ...DIAMOND[0]);
      x.closePath();
    };
    p.form(a, outline);
    p.clip(outline, () => {
      if (design === 0) p.flat(b, 0, -1, 1, 2);
      if (design === 1) {
        p.flat(b, 0, -1, 1, 0.88);
        p.flat(b, -1, -0.12, 1, 1.2);
      }
      if (design === 2) p.flat(b, -1, -0.4, 2, 0.56);
      if (design === 3) {
        p.disc(b, 0, -0.1, 0.46);
        p.disc(c, 0, -0.1, 0.23);
      }
      if (design === 4) for (const y of [-0.7, -0.1, 0.5]) p.line(b, 0.24, [-1, y + 0.6], [0, y], [1, y + 0.6]);
      if (design === 5) for (const x of [-0.72, -0.24, 0.24, 0.72]) p.flat(b, x - 0.12, -1, 0.24, 2);
      if (design === 6) {
        p.facet(b, [0, -0.66], [0.52, -0.1], [0, 0.6], [-0.52, -0.1]);
        p.facet(c, [0, -0.36], [0.26, -0.08], [0, 0.26], [-0.26, -0.08]);
      }
      if (design === 7) for (const s of [-1, 1]) p.disc(b, s * 0.78, -0.12, 0.5);
      if (design === 8) for (let j = 0; j < 7; j++) for (let i = 0; i < 6; i++) if ((i + j) % 2) p.flat(b, -0.9 + i * 0.3, -1 + j * 0.3, 0.305, 0.305);
      if (design === 9) p.facet(b, [0, -0.72], [0.12, -0.24], [0.56, -0.12], [0.12, 0], [0, 0.48], [-0.12, 0], [-0.56, -0.12], [-0.12, -0.24]);
      if (design === 10) for (let k = -2; k < 4; k++) p.line(k % 2 ? b : c, 0.24, [-1, k * 0.5 + 0.4], [1, k * 0.5 - 0.7]);
      if (design === 11) for (const [x, y] of [[0, -0.6], [-0.36, -0.22], [0.36, -0.22], [0, 0.1], [0, -0.22], [0, 0.5]]) p.disc(b, x, y, 0.12);
      if (design === 12) {
        p.flat(b, -1, -1, 2, 0.6);
        p.flat(c, -1, 0.2, 2, 0.9);
      }
      if (design === 13) {
        // A kite that looks back
        for (const s of [-1, 1]) {
          p.disc(p.look.pale, s * 0.3, -0.24, 0.2);
          p.disc(p.look.ink, s * 0.25, -0.18, 0.1);
        }
        p.facet(b, [-0.3, 0.16], [0.3, 0.16], [0, 0.5]);
      }
    });
    if (p.pixel > 14) {
      const spar = withAlpha(p.look.ink, 0.6);
      p.line(spar, 0.045, [0, -0.95], [0, 0.95]);
      p.curve(spar, 0.045, [[-0.8, -0.12], [0, -0.34], [0.8, -0.12]]);
    }
  }, tilt);
}

/** A reel for the line, held at its middle */
function reel(pen: Pen, wood: string, thread: string) {
  pen.at(0, -0.02, 1, (p) => {
    p.line(wood, 0.03, [-0.12, 0], [0.12, 0]);
    p.box(thread, -0.06, -0.05, 0.12, 0.1, 0.02);
  }, 0.4);
}

function waterTank(pen: Pen, wood: string, band: string) {
  for (const x of [-0.13, 0.13]) pen.line(deep(pen.look, wood, 0.4), 0.025, [x, 0.03], [x * 0.9, -0.16]);
  pen.line(deep(pen.look, wood, 0.4), 0.016, [-0.13, 0], [0.12, -0.14]);
  pen.box(wood, -0.16, -0.44, 0.32, 0.29, 0.02);
  for (const x of [-0.08, 0, 0.08]) pen.line(deep(pen.look, wood, 0.25), 0.007, [x, -0.43], [x, -0.17]);
  for (const y of [-0.38, -0.23]) pen.flat(band, -0.16, y, 0.32, 0.022);
  pen.poly(band, [[-0.19, -0.44], [0, -0.55], [0.19, -0.44]]);
}

type Roof = 'grandmother' | 'laundry' | 'monkey' | 'sleeper' | 'family' | 'stairs';
const ROOFS: readonly Roof[] = ['grandmother', 'monkey', 'family', 'laundry', 'sleeper', 'stairs'];

/** Someone who holds a line: place on the roof, size, and which hand holds it */
interface Flyer {
  x: number;
  size: number;
  hand: Dot;
  /** Where the kite is, from the middle of the roof and up from the horizon */
  to: Dot;
  /** Size of the kite */
  big: number;
}

const PULL: Pose = { hip: [0, -0.47], neck: [-0.04, -0.78], hands: [[0.12, -0.82], [0.21, -0.98]], feet: [[-0.13, -0.03], [0.09, -0.03]], face: 1, nod: -0.32, mood: 'smile' };
const HEAVE: Pose = { hip: [-0.05, -0.43], neck: [-0.13, -0.72], hands: [[0.12, -0.72], [0.2, -0.84]], feet: [[-0.1, -0.03], [0.17, -0.03]], face: 1, nod: -0.25, mood: 'open' };

// scheme-mode: semantic — bg sets day or night, foregrounds for kites, houses and clothes
export const rooftopKiteBattles: PatternGenerator = {
  name: 'rooftop-kite-battles',
  displayName: 'Rooftop Kite Battles',
  description:
    'Paper kites fill a warm evening sky above stepped flat roofs. Lines cross and are cut, a grandmother wins against six boys, a kite hangs in the laundry, a monkey has the reel, and one sleeps under his kite.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const kiteSize = getParam(options, paramDefs, 'kiteSize');
    const duels = getParam(options, paramDefs, 'duels');
    const roofs = getParam(options, paramDefs, 'roofs');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, brights, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.46, 76);
    const [slideX, slideY, first, firstDesign, sunX] = rolls(forkRand(rand), 5);
    const roofAt = forkPlaces(rand);
    const kiteAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.008);

    const warm = (hue: number, level: number, plain: number) => (single ? lerpColor(ink, pale, plain) : near(look, hue, level));
    const sky = night ? lerpColor(warm(350, 0.34, 0.3), bg, 0.35) : lerpColor(warm(24, 0.74, 0.8), pale, 0.1);
    const glow = night ? warm(24, 0.52, 0.52) : lerpColor(warm(46, 0.88, 0.96), pale, 0.25);
    const wood = warm(28, 0.44, 0.4);
    const thread = distinct(sky, [night ? pale : ink, ink, pale], 120);
    const walls = [warm(28, night ? 0.4 : 0.62, 0.62), warm(12, night ? 0.36 : 0.54, 0.5), lerpColor(warm(40, 0.7, 0.75), night ? ink : pale, 0.3), warm(330, night ? 0.36 : 0.52, 0.56)].map((color) => lerpColor(color, sky, 0.14));
    const papers = single
      ? [pale, lerpColor(ink, pale, 0.2), lerpColor(ink, pale, 0.55)]
      : [...brights.map((color) => toned(look, color, 0.5)), pale, near(look, 48, 0.8), ...brights.map((color) => toned(look, color, 0.66)), lerpColor(ink, pale, 0.1)];

    const [across, down] = [1.24, 1.86];
    const [offX, offY] = [(slideX - 0.5) * across, 0.5 + (slideY - 0.5) * 0.24];

    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      /** The lowest roofs of this street */
      const base = offY + row * down;
      const shift = offX + wrap(row * 2, 5) * across * 0.43;
      const evening = ctx.createLinearGradient(0, base - 1.1, 0, base + 0.1);
      evening.addColorStop(0, withAlpha(glow, 0));
      evening.addColorStop(1, glow);
      pen.flat(evening, -halfX - 0.1, base - 1.1, halfX * 2 + 0.2, 1.2);
      if (row === 0) {
        const x = (sunX - 0.5) * Math.min(halfX, 1.6);
        pen.disc(withAlpha(pale, 0.28), x, base - 0.62, 0.42);
        pen.disc(lerpColor(glow, pale, 0.6), x, base - 0.62, 0.3);
      }
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];

      // The town far away
      const far = lerpColor(glow, single ? ink : near(look, 330, 0.4), night ? 0.3 : 0.28);
      const farTop = (i: number) => base - 0.28 - rolls(kiteAt(row, i, 50), 1)[0] * 0.2;
      for (let i = Math.floor(-halfX / 0.25) - 1; i * 0.25 < halfX + 0.25; i++) pen.flat(far, i * 0.25, farTop(i), 0.255, 0.9);

      const lines: (() => void)[] = [];
      const kites: (() => void)[] = [];
      const people: (() => void)[] = [];
      const fronts: (() => void)[] = [];
      for (let col = from; col <= to; col++) {
        const [height, wallRoll, busy, mirror, windowRoll, tankRoll, clothRoll] = rolls(roofAt(row, col), 7);
        const kind = ROOFS[wrap(col + row * 2 + Math.floor(first * ROOFS.length), ROOFS.length)];
        const step = [0, 0.2, 0.1][wrap(col, 3)] + height * 0.06;
        const [cx, top] = [shift + col * across, base - step];
        const s = mirror < 0.5 ? -1 : 1;
        const full = busy < roofs;
        const person = (x: number, size: number, pose: Pose, k: number, turned: boolean, extra: Extras = {}, change: Partial<Wear> = {}) => people.push(() => {
          const wear = wearOf(look, roofAt(row, col, k), glow, brights.map((color) => toned(look, color, 0.5)));
          Object.assign(wear, change);
          pen.at(cx + x, top + 0.035, size, (p) => drawPerson(p, wear, pose, extra), 0, turned, 0.022);
        });
        const paint = (k: number): [string, string, string] => {
          const n = wrap(k * 5 + col * 3 + row, papers.length);
          const a = papers[n];
          const b = distinct(a, [papers[(n + 2) % papers.length], papers[(n + 3) % papers.length], pale, ink], 120);
          return [a, b, distinct(b, [papers[(n + 5) % papers.length], pale, ink], 120)];
        };
        const fly = (x: number, y: number, size: number, k: number, tilt: number) => kites.push(() => pen.at(x, y, size * kiteSize, (p) => kite(p, wrap(k * 3 + col * 5 + row + Math.floor(firstDesign * DESIGNS), DESIGNS), paint(k), tilt), 0, false, 0.05));

        // Who flies a kite here
        const flyers: Flyer[] = [];
        const hold = (x: number, size: number, turned: boolean, to2: Dot, big: number, hand: Dot = [0.21, -0.98]) => flyers.push({ x, size, hand: [turned ? -hand[0] : hand[0], hand[1]], to: to2, big });
        const holding: Extras = { held: [(p) => reel(p, wood, pale), null] };
        if (!full) {
          const tall = 0.36 + clothRoll * 0.05;
          hold(-0.2 * s, tall, s < 0, [0.12 * s, 0.62], 0.13);
          person(-0.2 * s, tall, PULL, 1, s < 0, holding);
        } else if (kind === 'grandmother') {
          // Six boys against one grandmother
          hold(-0.42 * s, 0.38, s < 0, [0.06 * s, 0.86], 0.2);
          person(-0.42 * s, 0.38, { ...PULL, mood: 'laugh' }, 1, s < 0, holding, { hair: lerpColor(ink, pale, 0.8), style: 2, legs: 'skirt', build: 1.25, sleeve: 0.95 });
          for (let i = 0; i < 6; i++) {
            const x = (-0.1 + i * 0.118) * s;
            const size = 0.24 + ((i * 2) % 3) * 0.022;
            hold(x, size, s > 0, [[-0.42, -0.24, 0.3, 0.5, 0.42, 0.66][i] * s, [0.52, 1.05, 0.5, 0.74, 1.08, 0.94][i]], 0.105, [0.2, -0.84]);
            person(x, size, { ...HEAVE, mood: i % 2 ? 'open' : 'puff' }, 2 + i, s > 0, {}, { child: true, hair: look.hairs[i % look.hairs.length], style: [0, 4][i % 2], legs: i % 3 ? 'shorts' : 'trousers', build: 0.95 });
          }
        } else if (kind === 'monkey') {
          // The monkey on the tank has the reel
          people.push(() => {
            const fur = warm(28, 0.42, 0.36);
            pen.at(cx + 0.3 * s, top + 0.02, 1, (p) => waterTank(p, lerpColor(wood, pale, 0.15), deep(look, wood, 0.35)));
            const wear: Wear = { ...wearOf(look, roofAt(row, col, 9), glow), skin: fur, top: fur, low: fur, trim: fur, shoe: fur, cloth: 0, legs: 'trousers', build: 1, sleeve: 0.95 };
            pen.at(cx + 0.3 * s, top - 0.5, 0.3, (p) => {
              p.limb(fur, [[-0.06, -0.24], [-0.32, -0.2], [-0.38, -0.5], [-0.24, -0.56]], [0.03, 0.03, 0.026, 0.02]);
              drawPerson(p, wear, { ...POSES.sitSide, hands: [[0.16, -0.5], [0.25, -0.62]] }, { mask: (q) => beastHead(q, 'monkey', fur, lerpColor(fur, pale, 0.6), 'laugh'), held: [(q) => reel(q, wood, pale), null] });
            }, 0, s > 0, 0.026);
          });
          lines.push(() => pen.curve(thread, 0.006, [[cx + 0.22 * s, top - 0.69], [cx + 0.05 * s, top - 0.9], [cx - 0.3 * s, base - 1.16]]));
          fly(cx - 0.3 * s, base - 1.16, 0.17, 1, -0.4 * s);
          person(-0.02 * s, 0.3, { ...POSES.up, hands: [[0.16, -1.04], [0.26, -0.96]], mood: 'open' }, 1, s < 0, {}, { child: true });
          hold(-0.44 * s, 0.38, s < 0, [0.2 * s, 0.84], 0.15);
          person(-0.44 * s, 0.38, PULL, 2, s < 0, holding);
        } else if (kind === 'laundry') {
          // One kite has caught the washing
          people.push(() => {
            for (const x of [-0.12, 0.54]) pen.line(wood, 0.02, [cx + x * s, top + 0.04], [cx + x * s, top - 0.42]);
            const rope = (t: number): Dot => [cx + mix(-0.12, 0.54, t) * s, top - 0.4 + Math.sin(t * Math.PI) * 0.06];
            pen.curve(thread, 0.007, Array.from({ length: 7 }, (_, i) => rope(i / 6)));
            for (const [t, k] of [[0.14, 0], [0.36, 1], [0.84, 2]]) {
              const [x, y] = rope(t);
              const color = brights[wrap(k + col, brights.length)];
              const cloths: Dot[][] = [
                [[-0.09, 0], [-0.045, 0], [0, 0.02], [0.045, 0], [0.09, 0], [0.12, 0.08], [0.07, 0.1], [0.07, 0.22], [-0.07, 0.22], [-0.07, 0.1], [-0.12, 0.08]],
                [[-0.06, 0], [0.06, 0], [0.075, 0.24], [0.02, 0.24], [0, 0.08], [-0.02, 0.24], [-0.075, 0.24]],
                [[-0.07, 0], [0.07, 0], [0.08, 0.2], [-0.06, 0.2]],
              ];
              pen.poly(k === 2 ? pale : toned(look, color, 0.6), cloths[k].map(([a, b]): Dot => [x + a, y + b]));
            }
            const [x, y] = rope(0.6);
            pen.at(x, y + 0.03, 0.15 * kiteSize, (p) => kite(p, 13, paint(4), 2.5 * s), 0, false, 0.05);
          });
          person(-0.24 * s, 0.38, { ...POSES.cheer, mood: 'open' }, 1, false, {}, { legs: 'skirt', style: 5 });
          hold(-0.48 * s, 0.34, s < 0, [-0.1 * s, 0.7], 0.14);
          person(-0.48 * s, 0.34, PULL, 2, s < 0, holding);
        } else if (kind === 'sleeper') {
          // Asleep under a kite that came down
          people.push(() => {
            const wear = wearOf(look, roofAt(row, col, 1), glow, brights.map((color) => toned(look, color, 0.5)));
            Object.assign(wear, { legs: 'trousers' });
            pen.box(toned(look, brights[wrap(col, brights.length)], 0.6), cx - 0.46 * s - (s > 0 ? 0 : 0.5), top - 0.045, 0.5, 0.06, 0.02);
            pen.at(cx - 0.02 * s, top - 0.09, 0.4, (p) => drawPerson(p, wear, { hip: [0, -0.5], neck: [0, -0.81], hands: [[0.09, -0.5], [0.12, -0.6]], feet: [[-0.03, -0.05], [0.05, -0.04]], face: 1, mood: 'sleep', nod: 0.1 }), -Math.PI / 2 * s, s < 0, 0.022);
            pen.at(cx - 0.17 * s, top - 0.17, 0.17 * kiteSize, (p) => kite(p, 6, paint(3), 1.35 * s), 0, false, 0.05);
          });
          lines.push(() => pen.curve(thread, 0.006, [[cx - 0.17 * s, top - 0.17], [cx + 0.02 * s, top - 0.34], [cx + 0.1 * s, top - 0.16], [cx + 0.16 * s, top]]));
          people.push(() => pen.at(cx + 0.14 * s, top + 0.03, 0.2, (p) => cat(p, warm(32, 0.6, 0.6), warm(20, 0.4, 0.35), 'smile'), 0, false, 0.035));
          hold(0.4 * s, 0.39, s > 0, [0.02 * s, 0.94], 0.17);
          person(0.4 * s, 0.39, HEAVE, 2, s > 0, holding);
        } else if (kind === 'stairs') {
          person(-0.42 * s, 0.29, { ...POSES.up, hands: [[0.1, -1.02], [0.2, -1.02]] }, 1, s < 0, { held: [null, (p) => p.at(0.06, -0.22, 0.3, (q) => kite(q, 3, paint(6), 0.2), 0, false, 0.05)] }, { child: true });
          hold(-0.14 * s, 0.4, s < 0, [0.36 * s, 0.68], 0.15);
          person(-0.14 * s, 0.4, HEAVE, 2, s < 0, holding);
          hold(0.44 * s, 0.37, s > 0, [-0.12 * s, 1.08], 0.16);
          person(0.44 * s, 0.37, PULL, 3, s > 0, holding);
        } else {
          hold(-0.46 * s, 0.4, s < 0, [0.02 * s, 0.66], 0.16);
          person(-0.46 * s, 0.4, PULL, 1, s < 0, holding, { style: 6 });
          person(-0.24 * s, 0.25, POSES.cheer, 2, false, {}, { child: true });
          hold(0.02 * s, 0.38, s < 0, [0.44 * s, 0.98], 0.17);
          person(0.02 * s, 0.38, HEAVE, 3, s < 0, holding);
          if (tankRoll < 0.6) people.push(() => pen.at(cx + 0.36 * s, top + 0.02, 0.9, (p) => waterTank(p, lerpColor(wood, pale, 0.15), deep(look, wood, 0.35))));
          else person(0.38 * s, 0.36, { ...POSES.point, hands: [[-0.1, -0.49], [0.26, -1]], nod: -0.3 }, 4, s > 0);
        }

        // Lines, some of them cut
        for (const [i, one] of flyers.entries()) {
          const [dx, dy, cutRoll, where, tiltRoll] = rolls(kiteAt(row, col, i), 5);
          const hand: Dot = [cx + one.x + one.hand[0] * one.size, top + 0.035 + one.hand[1] * one.size];
          // Duels pull the kites across to each other
          const end: Dot = [cx + mix(one.x + (one.to[0] - one.x) * 0.25, one.to[0] * 1.15, 0.35 + duels * 0.65) + (dx - 0.5) * 0.12, base - 0.42 - one.to[1] * 0.78 + (dy - 0.5) * 0.1];
          const sway = (end[0] - hand[0]) * 0.22;
          const middle: Dot = [mix(hand[0], end[0], 0.5) + sway, mix(hand[1], end[1], 0.5) + 0.05];
          const tilt = Math.max(-0.6, Math.min(0.6, (end[0] - hand[0]) * 0.8)) + (tiltRoll - 0.5) * 0.4;
          const winner = kind === 'grandmother' && i === 0 && full;
          if (!winner && cutRoll < duels * 0.45) {
            const cut = between(hand, middle, 0.75 + where * 0.25);
            lines.push(() => {
              pen.curve(thread, 0.006, [hand, between(hand, cut, 0.6), cut, [cut[0] + 0.05, cut[1] + 0.05], [cut[0] + 0.02, cut[1] + 0.1], [cut[0] + 0.07, cut[1] + 0.14]]);
              pen.curve(thread, 0.006, [end, [end[0] + 0.04, end[1] + 0.12], [end[0] - 0.05, end[1] + 0.2], [end[0] + 0.03, end[1] + 0.27]]);
              for (const a of [-2.5, -1.6, -0.7]) pen.line(thread, 0.008, polar(0.03, a, ...cut), polar(0.06, a, ...cut));
            });
            fly(end[0], end[1], one.big, i + 1, 1.2 + tiltRoll * 1.6);
          } else {
            lines.push(() => pen.curve(thread, 0.006, [hand, middle, end]));
            fly(end[0], end[1], one.big, i + 1, tilt);
          }
        }
        // Flyers in the street behind, with small kites
        for (let k = 0; k < 5; k++) {
          const [dx, dy, tilt, tone] = rolls(kiteAt(row, col, 20 + k), 4);
          const x = cx + (k - 2 + (dx - 0.5) * 0.5) * 0.25;
          const foot = farTop(Math.floor(x / 0.25));
          const right = tilt < 0.5 ? -1 : 1;
          const [kx, ky] = [x + right * (0.12 + dx * 0.2), base - 0.86 - ((k * 2) % 5) * 0.14 - dy * 0.12];
          const color = lerpColor(far, ink, 0.72);
          lines.push(() => {
            pen.curve(withAlpha(thread, 0.6), 0.004, [[x + right * 0.03, foot - 0.13], [mix(x, kx, 0.7), mix(foot, ky, 0.45)], [kx, ky]]);
            for (const s2 of [-1, 1]) pen.line(color, 0.013, [x, foot - 0.06], [x + s2 * 0.018, foot]);
            pen.line(toned(look, brights[Math.floor(tone * brights.length)], night ? 0.5 : 0.38), 0.036, [x, foot - 0.09], [x, foot - 0.055]);
            pen.line(color, 0.01, [x, foot - 0.1], [x + right * 0.03, foot - 0.13]);
            pen.disc(color, x, foot - 0.13, 0.02);
            pen.at(kx, ky, (0.055 + dx * 0.025) * kiteSize, (p) => kite(p, wrap(k * 5 + col, 13), paint(k + 7), right * (0.2 + tilt * 0.4)), 0, false, 0.08);
          });
        }

        // The house in front of their feet
        fronts.push(() => {
          const wall = walls[wrap(col + row + Math.floor(wallRoll * 2), walls.length)];
          const left = cx - across / 2;
          const haze = base + 0.62;
          pen.flat(wall, left, top, across, haze - top);
          pen.line(ink, pen.rim, [left, top], [left, haze]);
          pen.line(ink, pen.rim, [left + across, top], [left + across, haze]);
          // Parapet
          pen.box(lerpColor(wall, pale, night ? 0.16 : 0.32), left - 0.012, top, across + 0.024, 0.05, 0.004);
          for (let i = 0; i < 12; i++) pen.flat(deep(look, wall, 0.3), left + (i + 0.3) * (across / 12), top + 0.064, 0.042, 0.03);
          // Windows, a door and stairs on the wall
          const lit = warm(46, 0.86, 0.94);
          for (let i = 0; i < 4; i++) {
            const x = left + (i + 0.5) * (across / 4);
            if (kind === 'stairs' && i > 0 && i < 3) continue;
            const on = wrap(i * 3 + Math.floor(windowRoll * 9), 4) < 2;
            pen.form(on ? lit : deep(look, wall, 0.5), (c) => {
              c.moveTo(x - 0.06, top + 0.34);
              c.lineTo(x - 0.06, top + 0.22);
              c.quadraticCurveTo(x - 0.06, top + 0.17, x, top + 0.145);
              c.quadraticCurveTo(x + 0.06, top + 0.17, x + 0.06, top + 0.22);
              c.lineTo(x + 0.06, top + 0.34);
              c.closePath();
            });
            pen.line(ink, 0.006, [x, top + 0.16], [x, top + 0.34]);
            pen.box(lerpColor(wall, pale, 0.3), x - 0.08, top + 0.34, 0.16, 0.022, 0.003);
          }
          if (kind === 'stairs') {
            const steps: Dot[] = [];
            for (let i = 0; i < 9; i++) steps.push([cx + (-0.32 + i * 0.07) * s, top + 0.05 + i * 0.062], [cx + (-0.32 + (i + 1) * 0.07) * s, top + 0.05 + i * 0.062]);
            pen.poly(lerpColor(wall, pale, night ? 0.14 : 0.26), [...steps, [cx + 0.31 * s, haze], [cx - 0.32 * s, haze]]);
          }
        });
      }
      for (const list of [lines, kites, people, fronts]) for (const draw of list) draw();
      // Haze over the streets below
      const haze = ctx.createLinearGradient(0, base + 0.2, 0, base + 0.62);
      haze.addColorStop(0, withAlpha(sky, 0));
      haze.addColorStop(1, sky);
      pen.flat(haze, -halfX - 0.1, base + 0.2, halfX * 2 + 0.2, 0.44);
    }
    ctx.restore();
  },
};
