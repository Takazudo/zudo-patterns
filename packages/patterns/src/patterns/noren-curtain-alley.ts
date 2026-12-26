import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'curtainSize', label: 'Curtain Size', min: 0.8, max: 1.12, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'guests', label: 'Guests (few to many)', min: 0.25, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'lanterns', label: 'Lanterns (few to many)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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

// ── The alley ─────────

interface Alley {
  look: Look;
  line: string;
  /** Strong colours, never empty */
  paints: string[];
  cream: string;
  gold: string;
  red: string;
  green: string;
  wood: string;
  beam: string;
  plaster: string;
  /** Light from inside */
  glow: string;
  stone: string;
  steel: string;
}

/** Keeps a colour of the palette as it is, unless it is very dark or very pale */
function vivid(look: Look, color: string): string {
  const level = Math.log(lightness(color) / lightness(look.ink)) / Math.max(0.05, Math.log(lightness(look.pale) / lightness(look.ink)));
  return level < 0.34 ? toned(look, color, 0.36) : level > 0.76 ? toned(look, color, 0.7) : color;
}

// ── Signs, dyed into the cloth in two tones, in a square from -0.5 to 0.5 ─────────

type Sign = (pen: Pen, main: string, second: string, cloth: string) => void;

const steam = (pen: Pen, color: string, x: number, y: number, h: number, w = 0.05) => pen.curve(color, w, [[x, y], [x + h * 0.09, y - h * 0.2], [x + h * 0.03, y - h * 0.45], [x - h * 0.05, y - h * 0.68], [x + h * 0.04, y - h]]);

const noodles: Sign = (pen, main, second, cloth) => {
  for (const x of [-0.18, 0.02, 0.2]) steam(pen, main, x, -0.16, 0.32, 0.045);
  for (const [a, b] of [[[0.1, -0.1], [0.48, -0.42]], [[0.18, -0.08], [0.52, -0.34]]] as const) pen.line(second, 0.035, a, b);
  pen.form(main, (c) => {
    c.moveTo(-0.44, -0.08);
    c.lineTo(0.44, -0.08);
    c.bezierCurveTo(0.42, 0.24, 0.2, 0.36, 0.14, 0.36);
    c.lineTo(-0.14, 0.36);
    c.bezierCurveTo(-0.2, 0.36, -0.42, 0.24, -0.44, -0.08);
  }, 0);
  pen.box(main, -0.16, 0.37, 0.32, 0.06, 0.02, 0);
  pen.stroke(second, 0.045, (c) => {
    for (let i = 0; i < 6; i++) c.arc(-0.27 + i * 0.108, 0.04, 0.054, Math.PI, 0, i % 2 === 1);
  });
  pen.line(cloth, 0.022, [-0.4, 0.13], [0.4, 0.13]);
};

const fan: Sign = (pen, main, second, cloth) => {
  const [y, a, b] = [0.36, Math.PI * 1.14, Math.PI * 1.86];
  pen.form(main, (c) => {
    c.arc(0, y, 0.74, a, b);
    c.arc(0, y, 0.3, b, a, true);
    c.closePath();
  }, 0);
  for (let i = 0; i <= 8; i++) {
    const t = a + ((b - a) * i) / 8;
    pen.line(main, 0.026, polar(0.04, t, 0, y), polar(0.32, t, 0, y));
    pen.line(cloth, 0.014, polar(0.32, t, 0, y), polar(0.74, t, 0, y));
  }
  pen.disc(second, 0.06, -0.16, 0.13);
  pen.stroke(second, 0.04, (c) => c.arc(0, y, 0.4, a + 0.08, b - 0.08));
  pen.disc(second, 0, y, 0.05);
};

const umbrella: Sign = (pen, main, second, cloth) => {
  pen.line(main, 0.04, [0, -0.4], [0, 0.34]);
  pen.stroke(main, 0.045, (c) => c.arc(0.07, 0.34, 0.07, Math.PI, 0.2, true));
  pen.form(main, (c) => {
    c.moveTo(-0.48, 0.02);
    c.bezierCurveTo(-0.4, -0.28, -0.14, -0.38, 0, -0.42);
    c.bezierCurveTo(0.14, -0.38, 0.4, -0.28, 0.48, 0.02);
    for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.36 - i * 0.24, -0.08, 0.24 - i * 0.24, 0.02);
    c.closePath();
  }, 0);
  pen.form(second, (c) => {
    c.moveTo(-0.24, 0.02);
    c.quadraticCurveTo(-0.2, -0.26, 0, -0.42);
    c.quadraticCurveTo(0.2, -0.26, 0.24, 0.02);
    c.quadraticCurveTo(0.12, -0.08, 0, 0.02);
    c.quadraticCurveTo(-0.12, -0.08, -0.24, 0.02);
  }, 0);
  pen.line(cloth, 0.018, [0, -0.4], [0, 0.01]);
  for (const [x, y] of [[-0.36, 0.2], [0.34, 0.24], [-0.2, 0.36]]) pen.form(main, (c) => {
    c.moveTo(x, y - 0.08);
    c.quadraticCurveTo(x + 0.07, y + 0.05, x, y + 0.05);
    c.quadraticCurveTo(x - 0.07, y + 0.05, x, y - 0.08);
  }, 0);
};

const tofu: Sign = (pen, main, second, cloth) => {
  pen.ball(main, 0, 0.3, 0.48, 0.12, 0, 0);
  pen.disc(cloth, 0, 0.27, 0.36, 0.07);
  pen.facet(main, [-0.3, -0.12], [0, -0.26], [0.3, -0.12], [0.3, 0.16], [0, 0.31], [-0.3, 0.16]);
  pen.line(cloth, 0.022, [-0.3, -0.12], [0, 0.02]);
  pen.line(cloth, 0.022, [0.3, -0.12], [0, 0.02]);
  pen.line(cloth, 0.022, [0, 0.02], [0, 0.3]);
  for (const [x, y, t] of [[-0.05, -0.17, 0.4], [0.07, -0.14, -0.5], [0.0, -0.09, 0]]) pen.disc(second, x, y, 0.055, 0.02, t);
  for (const s of [-1, 1]) pen.disc(second, s * 0.09, -0.36, 0.12, 0.055, s * 0.5);
};

const cats: Sign = (pen, main, second, cloth) => {
  pen.form(main, (c) => {
    c.moveTo(-0.36, -0.42);
    c.lineTo(-0.12, -0.26);
    c.lineTo(0.12, -0.26);
    c.lineTo(0.36, -0.42);
    c.bezierCurveTo(0.46, -0.1, 0.42, 0.2, 0, 0.22);
    c.bezierCurveTo(-0.42, 0.2, -0.46, -0.1, -0.36, -0.42);
  }, 0);
  pen.arc(cloth, 0.04, -0.17, -0.06, 0.07, Math.PI, TAU);
  pen.disc(cloth, 0.17, -0.07, 0.045, 0.065);
  pen.disc(second, 0, 0.03, 0.04, 0.03);
  for (const s of [-1, 1]) {
    pen.arc(cloth, 0.022, s * 0.045, 0.06, 0.045, 0.2, Math.PI - 0.2);
    for (const k of [0, 1]) pen.line(cloth, 0.016, [s * 0.2, 0.06 + k * 0.05], [s * 0.36, 0.03 + k * 0.08]);
  }
  // The fish on the menu
  pen.form(second, (c) => {
    c.moveTo(-0.3, 0.36);
    c.quadraticCurveTo(-0.06, 0.22, 0.14, 0.34);
    c.lineTo(0.3, 0.26);
    c.lineTo(0.27, 0.36);
    c.lineTo(0.3, 0.47);
    c.lineTo(0.14, 0.39);
    c.quadraticCurveTo(-0.06, 0.5, -0.3, 0.36);
  }, 0);
  pen.disc(cloth, -0.18, 0.34, 0.02);
};

const teapot: Sign = (pen, main, second, cloth) => {
  pen.stroke(main, 0.055, (c) => c.ellipse(0, -0.12, 0.27, 0.32, 0, Math.PI * 1.06, Math.PI * 1.94));
  pen.limb(main, [[0.24, 0.12], [0.36, 0.02], [0.46, -0.14]], [0.07, 0.05, 0.035], 0);
  pen.ball(main, 0, 0.12, 0.33, 0.27, 0, 0);
  pen.disc(main, 0, -0.2, 0.05);
  pen.line(cloth, 0.022, [-0.2, -0.07], [0.2, -0.07]);
  for (let i = 0; i < 5; i++) pen.disc(second, ...polar(0.085, i * 1.256 - 1.57, 0, 0.13), 0.052);
  pen.disc(cloth, 0, 0.13, 0.03);
  steam(pen, second, 0.46, -0.2, 0.2, 0.035);
};

const dumplings: Sign = (pen, main, second, cloth) => {
  for (const s of [-1, 1]) pen.at(0, 0, 1, (p) => {
    p.line(second, 0.035, [0, 0.48], [0, -0.4]);
    for (const [i, y] of [-0.28, -0.05, 0.18].entries()) {
      p.disc(i === 1 ? second : main, 0, y, 0.125);
      p.arc(cloth, 0.02, 0, y, 0.085, 3.4, 4.4);
    }
  }, s * 0.42);
};

const sandals: Sign = (pen, main, second, cloth) => {
  for (const s of [-1, 1]) pen.at(s * 0.2, 0, 1, (p) => {
    p.box(main, -0.15, -0.38, 0.3, 0.76, 0.13, 0);
    p.curve(second, 0.06, [[-0.13, 0.02], [-0.07, -0.13], [0, -0.21], [0.07, -0.13], [0.13, 0.02]]);
    p.disc(second, 0, -0.22, 0.045);
    p.line(cloth, 0.02, [-0.09, 0.24], [0.09, 0.24]);
  }, s * 0.14);
};

const lanternSign: Sign = (pen, main, second, cloth) => {
  pen.box(second, -0.16, -0.44, 0.32, 0.08, 0.02, 0);
  pen.box(second, -0.16, 0.3, 0.32, 0.08, 0.02, 0);
  pen.ball(main, 0, -0.03, 0.34, 0.35, 0, 0);
  for (let i = -3; i <= 3; i++) pen.stroke(cloth, 0.016, (c) => c.ellipse(0, -0.03 + i * 0.09, 0.34 * Math.sqrt(1 - (i * 0.09 / 0.35) ** 2), 0.03, 0, 0, Math.PI));
  pen.limb(second, [[0, 0.02], [0.02, -0.1], [-0.01, -0.22]], [0.09, 0.07, 0.01], 0);
  pen.line(second, 0.03, [0, 0.38], [0, 0.5]);
};

const bath: Sign = (pen, main, second, cloth) => {
  // A duck in a tub
  pen.disc(second, 0.06, -0.28, 0.13, 0.12);
  pen.facet(main, [0.16, -0.31], [0.32, -0.25], [0.16, -0.21]);
  pen.disc(cloth, 0.09, -0.31, 0.02);
  pen.blob(second, [[-0.3, -0.14], [-0.1, -0.12], [0.02, -0.2], [0.18, -0.2], [0.22, 0], [0, 0.06], [-0.2, 0.04]], 0);
  pen.form(main, (c) => {
    c.moveTo(-0.46, -0.02);
    for (let i = 0; i < 5; i++) c.quadraticCurveTo(-0.46 + i * 0.184 + 0.092, 0.08, -0.46 + (i + 1) * 0.184, -0.02);
    c.lineTo(0.36, 0.42);
    c.lineTo(-0.36, 0.42);
    c.closePath();
  }, 0);
  for (const y of [0.14, 0.32]) pen.line(cloth, 0.028, [-0.42, y], [0.42, y]);
  for (const x of [-0.2, 0, 0.2]) pen.line(cloth, 0.014, [x * 1.1, 0.06], [x, 0.4]);
};

const pinwheel: Sign = (pen, main, second, cloth) => {
  pen.line(main, 0.04, [0, 0], [0, 0.5]);
  for (let i = 0; i < 6; i++) pen.at(0, -0.06, 1, (p) => p.form(i % 2 ? second : main, (c) => {
    c.moveTo(0, 0);
    c.quadraticCurveTo(0.04, -0.3, 0.26, -0.36);
    c.quadraticCurveTo(0.3, -0.12, 0, 0);
  }, 0), (i / 6) * TAU);
  pen.disc(cloth, 0, -0.06, 0.05);
};

const octopus: Sign = (pen, main, second, cloth) => {
  for (const [i, x] of [-0.27, -0.09, 0.09, 0.27].entries()) pen.limb(main, [[x * 0.7, 0.08], [x * 1.2, 0.28], [x * 1.5 + (i % 2 ? 0.05 : -0.05), 0.4], [x * 1.3 + (i < 2 ? -0.12 : 0.12), 0.36]], [0.09, 0.06, 0.045, 0.02], 0);
  pen.ball(main, 0, -0.12, 0.3, 0.31, 0, 0);
  pen.limb(second, [[-0.29, -0.3], [0, -0.36], [0.29, -0.3]], [0.035, 0.04, 0.035], 0);
  pen.blob(second, [[0.28, -0.3], [0.42, -0.38], [0.44, -0.24], [0.4, -0.16]], 0);
  for (const s of [-1, 1]) pen.arc(cloth, 0.035, s * 0.12, -0.08, 0.055, Math.PI, TAU);
  pen.ball(cloth, 0, 0.04, 0.045, 0.045, 0, 0);
};

// ── Guests: what shows below the cloth ─────────

/** One leg with a foot that points to the right. `foot` 0 sandal on blocks, 1 boot, 2 shoe, 3 split sock, 4 paw */
function foot(pen: Pen, alley: Alley, kind: number, color: string, skin: string) {
  const { line, wood, look } = alley;
  if (kind === 0) {
    pen.blob(skin, [[-0.03, -0.045], [0.03, -0.05], [0.09, -0.03], [0.1, -0.02], [-0.03, -0.02]], 0.014);
    pen.box(wood, -0.05, -0.026, 0.165, 0.024, 0.006, 0.014);
    for (const x of [-0.02, 0.06]) pen.box(wood, x - 0.012, -0.008, 0.028, 0.03, 0.004, 0.012);
    pen.line(color, 0.018, [0.0, -0.05], [0.06, -0.028]);
  } else if (kind === 1) {
    pen.form(color, (c) => {
      c.moveTo(-0.045, -0.17);
      c.lineTo(0.042, -0.17);
      c.lineTo(0.04, -0.06);
      c.quadraticCurveTo(0.12, -0.055, 0.12, 0.015);
      c.lineTo(-0.045, 0.015);
      c.closePath();
    }, 0.018);
    pen.line(lerpColor(color, look.pale, 0.45), 0.018, [-0.04, -0.15], [0.036, -0.15]);
    pen.disc(withAlpha(look.pale, 0.6), 0.06, -0.028, 0.02, 0.01, 0.4);
  } else if (kind === 2) {
    pen.form(color, (c) => {
      c.moveTo(-0.034, -0.05);
      c.lineTo(0.034, -0.05);
      c.quadraticCurveTo(0.11, -0.035, 0.11, 0.015);
      c.lineTo(-0.034, 0.015);
      c.closePath();
    }, 0.016);
    pen.line(line, 0.014, [-0.034, 0.015], [0.11, 0.015]);
  } else if (kind === 3) {
    pen.form(alley.cream, (c) => {
      c.moveTo(-0.034, -0.09);
      c.lineTo(0.032, -0.09);
      c.lineTo(0.036, -0.04);
      c.quadraticCurveTo(0.1, -0.035, 0.1, 0);
      c.lineTo(-0.036, 0);
      c.closePath();
    }, 0.016);
    pen.line(line, 0.01, [0.075, -0.03], [0.078, -0.004]);
    pen.box(color, -0.045, -0.004, 0.155, 0.02, 0.008, 0.012);
  } else {
    pen.ball(color, 0.02, -0.02, 0.055, 0.034, 0, 0.018);
    for (const x of [0.035, 0.056]) pen.line(deep(look, color, 0.5), 0.01, [x, -0.016], [x + 0.002, 0.006]);
  }
}

interface Legs {
  pants: string;
  shoe: string;
  skin: string;
  second: string;
  /** 0 to 9, see `guest` */
  kind: number;
  roll: number;
}

/** Somebody behind the cloth, from the feet up to the waist. They stand on y = 0 and look to the right. */
function guest(pen: Pen, alley: Alley, { pants, shoe, skin, second, kind, roll }: Legs) {
  const { look, green, red, gold, line, cream } = alley;
  const leg = (x: number, tone: string, wide: number, knee = 0.02, to = -0.05) => pen.limb(tone, [[x * 0.7, -0.5], [x + knee, -0.24], [x, to]], [wide * 1.2, wide, wide * 0.76], 0.02);
  const feet = (style: number, color: string, gap = 0.07) => {
    for (const s of [-1, 1]) pen.at(s * gap, 0, 1, (p) => foot(p, alley, style, color, skin));
  };
  if (kind === 0 || kind === 1) {
    // A long robe above sandals or white socks
    for (const s of [-1, 1]) leg(s * 0.045, skin, 0.03);
    feet(kind ? 3 : 0, shoe, 0.055);
    const robe = (c: Ctx) => {
      c.moveTo(-0.13, -0.55);
      c.quadraticCurveTo(-0.13, -0.3, -0.115, -0.1);
      c.quadraticCurveTo(0, -0.075, 0.12, -0.1);
      c.quadraticCurveTo(0.14, -0.3, 0.13, -0.55);
      c.closePath();
    };
    pen.form(pants, robe, 0.022);
    pen.clip(robe, () => {
      for (let i = 0; i < 9; i++) {
        const [x, y] = [-0.1 + (i % 3) * 0.095 + (Math.floor(i / 3) % 2) * 0.045, -0.42 + Math.floor(i / 3) * 0.125];
        if (roll < 0.4) pen.disc(second, x, y, 0.022);
        else if (roll < 0.7) for (let k = 0; k < 5; k++) pen.disc(second, ...polar(0.02, k * 1.256, x, y), 0.014);
        else pen.stroke(second, 0.012, (c) => c.arc(x, y, 0.04, Math.PI, TAU));
      }
      pen.line(deep(look, pants, 0.4), 0.016, [0.05, -0.55], [0.03, -0.08]);
      pen.flat(second, -0.2, -0.125, 0.4, 0.026);
    });
  } else if (kind === 2) {
    // Rolled up trousers
    for (const s of [-1, 1]) {
      leg(s * 0.065, skin, 0.034);
      pen.limb(pants, [[s * 0.05, -0.5], [s * 0.065 + 0.018, -0.17]], [0.06, 0.055], 0.02);
      pen.box(lerpColor(pants, look.pale, 0.35), s * 0.065 - 0.045, -0.2, 0.125, 0.04, 0.012, 0.016);
    }
    feet(roll < 0.6 ? 0 : 3, shoe);
  } else if (kind === 3) {
    // Rubber boots
    for (const s of [-1, 1]) leg(s * 0.065, pants, 0.05);
    feet(1, shoe);
  } else if (kind === 4) {
    for (const s of [-1, 1]) leg(s * 0.062, pants, 0.052, 0.02, -0.04);
    feet(2, shoe);
  } else if (kind === 5) {
    // Stockings, a skirt and shoes
    for (const s of [-1, 1]) {
      leg(s * 0.05, second, 0.034);
      for (const y of [-0.1, -0.16, -0.22]) pen.line(pants, 0.018, [s * 0.05 - 0.024, y], [s * 0.05 + 0.034, y]);
    }
    feet(2, shoe, 0.055);
    pen.poly(pants, [[-0.11, -0.52], [0.11, -0.52], [0.18, -0.27], [-0.17, -0.27]], 0.022);
    for (const x of [-0.07, 0.01, 0.09]) pen.line(deep(look, pants, 0.35), 0.013, [x * 0.7, -0.5], [x * 1.1, -0.28]);
  } else if (kind === 6) {
    // A fox in a robe, who forgot to hide its tail
    const fur = lerpColor(red, gold, 0.45);
    pen.limb(fur, [[-0.08, -0.34], [-0.22, -0.28], [-0.28, -0.12], [-0.22, -0.03]], [0.03, 0.055, 0.065, 0.02], 0.02);
    pen.limb(cream, [[-0.268, -0.1], [-0.22, -0.035]], [0.045, 0.014], 0);
    for (const s of [-1, 1]) leg(s * 0.05, line, 0.024);
    feet(4, line, 0.05);
    pen.form(pants, (c) => {
      c.moveTo(-0.13, -0.55);
      c.lineTo(-0.115, -0.15);
      c.quadraticCurveTo(0, -0.125, 0.12, -0.15);
      c.lineTo(0.13, -0.55);
      c.closePath();
    }, 0.022);
    pen.line(second, 0.03, [-0.11, -0.18], [0.115, -0.18]);
  } else if (kind === 7) {
    // A cat on its hind legs
    const fur = [alley.steel, cream, lerpColor(gold, red, 0.35)][Math.floor(roll * 3)];
    pen.curve(deep(look, fur, 0.72), 0.075, [[-0.08, -0.22], [-0.2, -0.16], [-0.24, -0.3], [-0.32, -0.32]]);
    pen.curve(fur, 0.055, [[-0.08, -0.22], [-0.2, -0.16], [-0.24, -0.3], [-0.32, -0.32]]);
    for (const s of [-1, 1]) leg(s * 0.055, fur, 0.048, -0.01, -0.03);
    pen.ball(fur, 0, -0.38, 0.13, 0.17, 0, 0.02);
    for (const y of [-0.12, -0.18]) for (const s of [-1, 1]) pen.line(deep(look, fur, 0.3), 0.018, [s * 0.055 - 0.03, y], [s * 0.055 + 0.01, y - 0.005]);
    feet(4, fur, 0.055);
  } else if (kind === 8) {
    // Somebody green with webbed feet, straight from the river
    for (const s of [-1, 1]) {
      leg(s * 0.065, green, 0.034, 0.03, -0.02);
      pen.poly(gold, [[s * 0.065 - 0.02, -0.03], [s * 0.065 + 0.02, -0.03], [s * 0.065 + 0.12, 0.012], [s * 0.065 + 0.07, 0.006], [s * 0.065 + 0.04, 0.018], [s * 0.065, 0.008], [s * 0.065 - 0.05, 0.014]], 0.014);
    }
    pen.ball(deep(look, green, 0.3), -0.06, -0.42, 0.15, 0.17, 0, 0.02);
    for (const [x, y] of [[0.1, -0.02], [-0.13, 0.01], [0.17, 0.02]]) pen.ball(lerpColor(alley.steel, look.pale, 0.5), x, y, 0.024, 0.01, 0, 0.01);
  } else {
    // A crane needs only one leg
    pen.line(line, 0.028, [0.01, -0.36], [0.015, -0.01]);
    pen.disc(line, 0.012, -0.17, 0.022);
    for (const x of [-0.05, 0.06, 0.1]) pen.line(line, 0.018, [0.015, -0.01], [x, 0.012]);
    pen.blob(cream, [[-0.2, -0.36], [-0.1, -0.52], [0.12, -0.52], [0.17, -0.4], [0.02, -0.29]], 0.02);
    pen.blob(line, [[-0.24, -0.3], [-0.16, -0.42], [-0.06, -0.36], [-0.12, -0.29]], 0);
  }
}

// ── Lanterns and things for sale ─────────

function lantern(pen: Pen, alley: Alley, x: number, y: number, s: number, color: string, mark: Sign | null, round = true) {
  const { look, line, glow } = alley;
  const bright = lerpColor(color, glow, 0.3);
  if (s > 0.15) for (const r of [1.05, 0.78]) pen.disc(withAlpha(glow, look.night ? 0.13 : 0.2), x, y + s * 0.1, s * r);
  pen.at(x, y, s, (p) => {
    p.line(line, 0.06, [0, -0.62], [0, -0.4]);
    const [w, h] = round ? [0.42, 0.42] : [0.27, 0.5];
    p.ball(bright, 0, 0.08, w, h, 0, 0.07);
    p.clip((c) => c.ellipse(0, 0.08, w, h, 0, 0, TAU), () => {
      p.disc(lerpColor(bright, glow, 0.65), -w * 0.1, 0.12, w * 0.62, h * 0.66);
      if (p.pixel > 30) for (let i = -3; i <= 3; i++) p.stroke(deep(look, bright, 0.24), 0.026, (c) => c.ellipse(0, 0.08 + i * h * 0.25, w * 1.02, 0.05, 0, 0, Math.PI));
    });
    if (mark && s * pen.pixel > 26) p.at(0, 0.08, 0.52, (q) => mark(q, line, deep(look, color, 0.5), lerpColor(bright, glow, 0.65)));
    for (const b of [0.08 - h - 0.05, 0.08 + h - 0.05]) p.box(line, -w * 0.52, b, w * 1.04, 0.1, 0.03, 0);
    p.line(color, 0.07, [0, 0.08 + h + 0.06], [0, 0.08 + h + 0.24]);
  });
}

interface Shop {
  sign: Sign;
  /** What stands or hangs beside the door, about 0.4 wide, on the ground */
  goods(pen: Pen, alley: Alley, color: string): void;
  /** These guests come here above all */
  regulars: readonly number[];
}

const tub = (pen: Pen, alley: Alley, x: number, y: number, w: number, h: number) => {
  pen.poly(lerpColor(alley.wood, alley.look.pale, 0.25), [[x - w / 2, y - h], [x + w / 2, y - h], [x + w * 0.44, y], [x - w * 0.44, y]], 0.02);
  for (const k of [0.3, 0.78]) pen.line(alley.gold, 0.016, [x - w * 0.47, y - h * k], [x + w * 0.47, y - h * k]);
};

const SHOPS: readonly Shop[] = [
  { // The noodle cook
    sign: noodles,
    regulars: [4, 2, 0],
    goods(pen, alley) {
      const { wood, steel, cream, look } = alley;
      tub(pen, alley, 0, 0, 0.3, 0.2);
      pen.box(steel, -0.13, -0.38, 0.26, 0.19, [0.02, 0.02, 0.05, 0.05], 0.022);
      pen.box(steel, -0.16, -0.4, 0.32, 0.035, 0.012, 0.018);
      pen.curve(cream, 0.022, [[-0.08, -0.42], [-0.09, -0.48], [0.0, -0.46], [0.06, -0.5], [0.09, -0.42]]);
      pen.line(wood, 0.024, [0.04, -0.4], [0.16, -0.62]);
      for (const x of [-0.05, 0.05]) steam(pen, withAlpha(look.pale, 0.7), x, -0.5, 0.3, 0.026);
    },
  },
  { // The fan maker
    sign: fan,
    regulars: [0, 1, 6],
    goods(pen, alley) {
      const { line, wood, paints, cream } = alley;
      for (const x of [-0.17, 0.17]) pen.line(line, 0.028, [x, -0.62], [x, 0]);
      for (const y of [-0.6, -0.3]) pen.line(wood, 0.024, [-0.19, y], [0.19, y]);
      for (const [i, [x, y]] of [[-0.09, -0.36], [0.1, -0.36], [0.0, -0.05]].entries()) pen.at(x, y, i === 2 ? 0.34 : 0.24, (p) => fan(p, paints[(i + 1) % paints.length], cream, line));
    },
  },
  { // The umbrella mender
    sign: umbrella,
    regulars: [3, 8, 0],
    goods(pen, alley, color) {
      const { line, cream, paints, gold, wood } = alley;
      const open = (x: number, y: number, r: number, tone: string, turn: number) => pen.at(x, y, r, (p) => {
        for (let i = 0; i < 12; i++) p.facet(i % 2 ? tone : cream, [0, 0], polar(1, (i / 12) * TAU), polar(1, ((i + 1) / 12) * TAU));
        p.stroke(line, 0.09, (c) => c.arc(0, 0, 1, 0, TAU));
        for (const k of [0.4, 0.72]) p.stroke(tone, 0.07, (c) => c.arc(0, 0, k, 0, TAU));
        p.ball(gold, 0, 0, 0.11, 0.11, 0, 0.06);
      }, turn);
      open(-0.02, -0.2, 0.2, color, 0.2);
      for (const [i, x] of [-0.12, -0.02, 0.09].entries()) pen.limb(paints[i % paints.length], [[x, -0.02], [x + 0.015, -0.34], [x + 0.02, -0.5]], [0.012, 0.034, 0.014], 0.018);
      pen.box(wood, -0.18, -0.14, 0.34, 0.14, 0.015, 0.02);
      open(0.2, -0.1, 0.12, paints[2 % paints.length], 0.5);
    },
  },
  { // The tofu seller
    sign: tofu,
    regulars: [3, 1, 4],
    goods(pen, alley) {
      const { look, cream, steel } = alley;
      tub(pen, alley, 0, 0, 0.42, 0.24);
      pen.ball(lerpColor(steel, look.pale, 0.4), 0, -0.24, 0.2, 0.05, 0, 0.018);
      for (const [x, y] of [[-0.09, -0.25], [0.05, -0.27], [0.1, -0.22]]) {
        pen.box(cream, x - 0.05, y - 0.045, 0.1, 0.055, 0.008, 0.014);
        pen.facet(look.pale, [x - 0.05, y - 0.045], [x - 0.03, y - 0.068], [x + 0.065, y - 0.068], [x + 0.05, y - 0.045]);
      }
      pen.line(alley.wood, 0.024, [0.12, -0.28], [0.22, -0.5]);
    },
  },
  { // The cat bar
    sign: cats,
    regulars: [7, 7, 7],
    goods(pen, alley) {
      const { line, wood, steel, red } = alley;
      for (const x of [-0.17, 0.17]) pen.line(line, 0.028, [x, -0.56], [x * 1.1, 0]);
      pen.line(wood, 0.026, [-0.2, -0.54], [0.2, -0.54]);
      for (const [i, x] of [-0.1, 0.0, 0.1].entries()) pen.at(x, -0.4, 0.26, (p) => {
        p.line(line, 0.04, [0, -0.55], [0, -0.42]);
        p.form(i === 1 ? red : steel, (c) => {
          c.moveTo(0, -0.46);
          c.bezierCurveTo(0.24, -0.2, 0.16, 0.14, 0.04, 0.24);
          c.lineTo(0.16, 0.46);
          c.lineTo(0, 0.38);
          c.lineTo(-0.16, 0.46);
          c.lineTo(-0.04, 0.24);
          c.bezierCurveTo(-0.16, 0.14, -0.24, -0.2, 0, -0.46);
        }, 0.07);
        p.disc(line, 0.05, -0.24, 0.035);
      });
      pen.box(alley.cream, -0.1, -0.06, 0.2, 0.06, [0, 0, 0.04, 0.04], 0.018);
    },
  },
  { // Tea on a bench outside
    sign: teapot,
    regulars: [1, 0, 9],
    goods(pen, alley) {
      const { red, wood, cream, green, look } = alley;
      for (const x of [-0.17, 0.17]) pen.box(wood, x - 0.016, -0.16, 0.032, 0.16, 0.006, 0.018);
      pen.box(red, -0.22, -0.22, 0.44, 0.075, 0.012, 0.02);
      pen.box(cream, -0.06, -0.3, 0.09, 0.08, [0.01, 0.01, 0.03, 0.03], 0.018);
      pen.disc(green, -0.015, -0.296, 0.034, 0.01);
      steam(pen, withAlpha(look.pale, 0.7), -0.01, -0.33, 0.17, 0.018);
      pen.ball(green, 0.13, -0.27, 0.05, 0.05, 0, 0.018);
    },
  },
  { // Dumplings on sticks
    sign: dumplings,
    regulars: [5, 2, 6],
    goods(pen, alley) {
      const { wood, cream, line, green, red, gold } = alley;
      pen.box(wood, -0.18, -0.24, 0.36, 0.24, 0.012, 0.022);
      pen.line(line, 0.014, [-0.18, -0.12], [0.18, -0.12]);
      pen.box(cream, -0.2, -0.27, 0.4, 0.035, 0.01, 0.016);
      for (const [i, x] of [-0.13, -0.045, 0.04, 0.125].entries()) {
        pen.line(wood, 0.014, [x, -0.27], [x, -0.52]);
        for (const [k, y] of [-0.33, -0.4, -0.47].entries()) pen.ball([red, cream, green, gold][(i + k) % 4], x, y, 0.036, 0.036, 0, 0.014);
      }
    },
  },
  { // Sandals and clogs
    sign: sandals,
    regulars: [3, 2, 5],
    goods(pen, alley) {
      const { wood, paints } = alley;
      for (let j = 0; j < 3; j++) {
        const y = -j * 0.18 - 0.03;
        pen.box(wood, -0.2 + j * 0.02, y, 0.4 - j * 0.04, 0.035, 0.008, 0.018);
        for (let i = 0; i < 2; i++) pen.at(-0.11 + i * 0.17, y - 0.02, 0.95, (p) => {
          p.box(lerpColor(wood, alley.look.pale, 0.35), -0.05, -0.03, 0.13, 0.022, 0.006, 0.014);
          for (const x of [-0.02, 0.045]) p.box(lerpColor(wood, alley.look.pale, 0.2), x - 0.01, -0.012, 0.024, 0.026, 0.004, 0.01);
          p.curve(paints[(i + j) % paints.length], 0.02, [[-0.02, -0.035], [0.01, -0.065], [0.055, -0.035]]);
        });
      }
    },
  },
  { // The lantern maker
    sign: lanternSign,
    regulars: [4, 6, 1],
    goods(pen, alley) {
      const { wood, paints } = alley;
      lantern(pen, alley, -0.1, -0.16, 0.3, paints[0], null);
      lantern(pen, alley, 0.12, -0.14, 0.24, paints[1 % paints.length], null, false);
      // A frame without its paper yet
      for (let i = 0; i < 5; i++) pen.stroke(wood, 0.014, (c) => c.ellipse(0.03, -0.56 + i * 0.055, 0.1 * Math.sin((i + 1) * 0.52), 0.016, 0, 0, TAU));
      for (const x of [-0.05, 0.11]) pen.curve(wood, 0.012, [[0.03 + (x - 0.03) * 0.4, -0.59], [x + (x < 0 ? -0.02 : 0.02), -0.45], [0.03 + (x - 0.03) * 0.4, -0.3]]);
    },
  },
  { // The bath house
    sign: bath,
    regulars: [2, 8, 7],
    goods(pen, alley, color) {
      const { cream, look } = alley;
      tub(pen, alley, -0.06, 0, 0.26, 0.14);
      tub(pen, alley, -0.05, -0.15, 0.25, 0.13);
      tub(pen, alley, 0.14, 0, 0.17, 0.1);
      pen.blob(color, [[-0.16, -0.28], [0.06, -0.3], [0.09, -0.12], [0.0, -0.14], [-0.02, -0.24], [-0.15, -0.23]], 0.018);
      pen.line(cream, 0.02, [0.03, -0.17], [0.08, -0.17]);
      for (const x of [-0.08, 0.02]) steam(pen, withAlpha(look.pale, 0.6), x, -0.32, 0.26, 0.022);
    },
  },
  { // Pinwheels
    sign: pinwheel,
    regulars: [5, 2, 7],
    goods(pen, alley) {
      const { paints, cream, line } = alley;
      tub(pen, alley, 0, 0, 0.22, 0.2);
      for (const [i, [x, y, s]] of [[-0.14, -0.5, 0.24], [0.02, -0.62, 0.26], [0.15, -0.44, 0.22]].entries()) {
        pen.line(line, 0.014, [x * 0.4, -0.18], [x, y]);
        pen.at(x, y + 0.015, s, (p) => {
          for (let k = 0; k < 6; k++) p.at(0, -0.06, 1, (q) => q.form(k % 2 ? cream : paints[(i + 1) % paints.length], (c) => {
            c.moveTo(0, 0);
            c.quadraticCurveTo(0.04, -0.3, 0.26, -0.36);
            c.quadraticCurveTo(0.3, -0.12, 0, 0);
          }, 0.05), (k / 6) * TAU + i);
          p.disc(line, 0, -0.06, 0.05);
        });
      }
    },
  },
  { // Fried octopus balls
    sign: octopus,
    regulars: [9, 5, 4],
    goods(pen, alley) {
      const { line, gold, red, wood, steel, look } = alley;
      pen.box(red, -0.2, -0.26, 0.4, 0.26, 0.012, 0.022);
      for (const x of [-0.1, 0.1]) pen.line(deep(look, red, 0.35), 0.014, [x, -0.24], [x, -0.02]);
      pen.box(steel, -0.21, -0.31, 0.42, 0.055, 0.01, 0.02);
      for (let i = 0; i < 5; i++) pen.ball(lerpColor(gold, wood, 0.4), -0.15 + i * 0.075, -0.325, 0.034, 0.032, 0, 0.014);
      pen.line(line, 0.012, [0.075, -0.33], [0.13, -0.5]);
      for (const x of [-0.1, 0.02]) steam(pen, withAlpha(look.pale, 0.7), x, -0.4, 0.24, 0.022);
    },
  },
];

/** How far the panels beside a gap are pushed away */
const LEANS = [-0.42, -0.26, -0.12];

// scheme-mode: semantic — bg mixed into plaster and street, foregrounds for cloth, robes and lanterns
export const norenCurtainAlley: PatternGenerator = {
  name: 'noren-curtain-alley',
  displayName: 'Noren Curtain Alley',
  description:
    'An evening alley of small shops with split curtains in their doors: noodles, fans, umbrellas, tofu, a bath house and a bar for cats. Only the legs of the guests show below the cloth, in sandals, boots and on paws.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const curtainSize = getParam(options, paramDefs, 'curtainSize');
    const guests = getParam(options, paramDefs, 'guests');
    const lights = getParam(options, paramDefs, 'lanterns');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.42, 96);
    const [slideX, slideY, firstShop, shopStep, firstPaint] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.5, 1.66];
    const [offX, offY] = [(slideX - 0.5) * across, 0.62 + (slideY - 0.5) * 0.3];
    const line = lerpColor(ink, pale, night ? 0.02 : 0.05);
    const tone = (level: number) => toned(look, look.brights[0], level);
    const paints = single ? [look.brights[1], look.brights[0], look.brights[2]] : look.brights.map((color) => vivid(look, color));
    const wood = single ? tone(0.42) : near(look, 26, 0.38);
    const gold = single ? tone(0.8) : near(look, 44, 0.72);
    const alley: Alley = {
      look,
      line,
      paints,
      cream: lerpColor(pale, near(look, 44, 0.85), single ? 0 : 0.18),
      gold,
      red: single ? tone(0.36) : near(look, 6, 0.48),
      green: single ? tone(0.54) : near(look, 130, 0.52),
      wood,
      beam: single ? tone(0.24) : near(look, 24, 0.24),
      plaster: single ? lerpColor(tone(night ? 0.2 : 0.74), bg, 0.2) : lerpColor(near(look, 30, night ? 0.2 : 0.74), bg, night ? 0.3 : 0.6),
      glow: lerpColor(gold, pale, 0.35),
      stone: single ? tone(night ? 0.16 : 0.62) : lerpColor(lerpColor(ink, pale, night ? 0.24 : 0.68), near(look, 225, night ? 0.24 : 0.5), 0.22),
      steel: lerpColor(ink, pale, 0.66),
    };
    const { cream, beam, plaster, glow, stone } = alley;
    const stride = pick([1, 5, 7], shopStep);
    const rows = [Math.floor((-halfY - offY) / down), Math.ceil((halfY - offY + 1.4) / down)];

    for (let row = rows[0]; row <= rows[1]; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const cols = [Math.floor((-halfX - shift) / across - 0.5), Math.ceil((halfX - shift) / across + 0.5)];
      const wide = halfX * 2 + 0.4;
      const left = -halfX - 0.2;

      // Street with stones, front wall
      pen.flat(stone, left, ground - 0.06, wide, down * 0.5);
      for (let j = 0; j < 3; j++) for (let i = Math.floor((left - shift) / 0.34); i * 0.34 + shift < halfX + 0.3; i++) {
        const [w, lift] = rolls(placeAt(row, i, 20 + j), 2);
        pen.box(lerpColor(stone, w < 0.5 ? pale : ink, 0.06 + lift * 0.06), shift + (i + (j % 2) * 0.5) * 0.34 + 0.012, ground + 0.02 + j * 0.1, 0.316, 0.085, 0.03, 0);
      }
      pen.flat(plaster, left, ground - 1.24, wide, 1.24);

      for (let col = cols[0]; col <= cols[1]; col++) {
        const x = shift + col * across;
        const luck = rolls(placeAt(row, col), 16);
        const shop = SHOPS[wrap((col + row * 4) * stride + Math.floor(firstShop * SHOPS.length), SHOPS.length)];
        const cloth = paints[wrap(col * 2 + row + Math.floor(firstPaint * paints.length), paints.length)];
        const dyed = luck[0] < 0.22 ? cream : cloth;
        const main = luck[0] < 0.22 ? cloth : cream;
        const second = distinct(dyed, [luck[0] < 0.22 ? pick(paints, luck[1]) : lerpColor(gold, pale, 0.2), pick(paints, luck[1]), alley.red, line], 100);
        const [door, w] = [x - 0.2, 0.98];

        // Inside: light, a counter and stools
        pen.flat(lerpColor(glow, gold, 0.35), door - w / 2, ground - 1.04, w, 1.04);
        pen.disc(withAlpha(pale, 0.5), door, ground - 0.42, w * 0.42, 0.3);
        pen.box(alley.wood, door - w * 0.46, ground - 0.4, w * 0.92, 0.34, 0.01, 0.018);
        for (let i = 1; i < 6; i++) pen.line(deep(look, alley.wood, 0.3), 0.012, [door - w * 0.46 + i * w * 0.153, ground - 0.39], [door - w * 0.46 + i * w * 0.153, ground - 0.07]);
        pen.flat(lerpColor(alley.wood, glow, 0.4), door - w / 2, ground - 0.07, w, 0.07);

        // Guests
        const parted = luck[2] < 0.4;
        const gapAt = 1 + Math.floor(luck[3] * 2);
        const places = [-0.36, -0.13, 0.12, 0.36];
        for (const [i, px] of places.entries()) {
          const own = rolls(guestAt(row, col, i), 9);
          const inGap = parted && Math.abs(px - (gapAt === 1 ? -0.2 : 0.18)) < 0.2;
          if (inGap || own[0] > guests * 0.95) continue;
          const kind = own[1] < 0.6 ? shop.regulars[Math.floor((own[1] / 0.6) * 3)] : Math.floor(own[2] * 10);
          const pants = distinct(alley.wood, [pick(paints, own[3]), pick(paints, own[4]), cream], 70);
          pen.at(door + px + (own[5] - 0.5) * 0.05, ground - 0.02, 0.98, (p) => guest(p, alley, {
            pants,
            shoe: distinct(pants, [pick(paints, own[6]), line, alley.red], 70),
            skin: pick(look.skins, own[7]),
            second: distinct(pants, [pick(paints, own[8]), cream, line], 90),
            kind,
            roll: own[8],
          }), 0, own[5] < 0.5, 0.02);
        }
        // The cloth hangs from a pole in panels that move on their own
        const [top, long, panels] = [ground - 1.08, 0.66 * curtainSize, 4];
        const cw = w * Math.min(1.04, 0.9 + (curtainSize - 0.8) * 0.45);
        for (let i = 0; i < panels; i++) {
          const [sway, wave] = rolls(placeAt(row, col, 30 + i), 2);
          const x0 = door - cw / 2 + (i * cw) / panels;
          const pw = cw / panels;
          let lean = (sway - 0.5) * 0.09;
          if (parted) lean = i <= gapAt ? LEANS[gapAt - i] : -LEANS[i - gapAt - 1];
          const panel = (c: Ctx) => {
            c.moveTo(x0, top);
            c.lineTo(x0 + pw, top);
            c.quadraticCurveTo(x0 + pw + 0.012, top + long * 0.5, x0 + pw - 0.004, top + long);
            c.quadraticCurveTo(x0 + pw * 0.75, top + long + 0.02 * wave, x0 + pw * 0.5, top + long);
            c.quadraticCurveTo(x0 + pw * 0.25, top + long - 0.02 * wave, x0 + 0.004, top + long);
            c.quadraticCurveTo(x0 - 0.012, top + long * 0.5, x0, top);
          };
          ctx.save();
          // Leans about the pole
          ctx.transform(1, 0, lean, 1, -lean * top, 0);
          pen.form(dyed, panel, 0.02);
          pen.clip(panel, () => {
            pen.at(door, top + long * 0.52, Math.min(cw * 0.74, long * 0.98), (p) => shop.sign(p, main, second, dyed));
            pen.flat(main, x0 - 0.05, top + long - 0.045, pw + 0.1, 0.018);
            pen.facet(withAlpha(ink, 0.13), [x0 + pw * 0.62, top], [x0 + pw * 0.86, top], [x0 + pw * 0.98, top + long + 0.03], [x0 + pw * 0.7, top + long + 0.03]);
            pen.facet(withAlpha(pale, 0.1), [x0 + pw * 0.1, top], [x0 + pw * 0.26, top], [x0 + pw * 0.3, top + long + 0.03], [x0 + pw * 0.06, top + long + 0.03]);
          });
          ctx.restore();
        }
        pen.limb(alley.wood, [[door - cw / 2 - 0.05, top - 0.012], [door + cw / 2 + 0.05, top - 0.012]], [0.018, 0.018], 0.018);
        for (let i = 0; i <= 8; i++) pen.box(dyed, door - cw / 2 + (i / 8) * (cw - 0.035), top - 0.034, 0.035, 0.05, 0.008, 0.012);

        const [gapX, shoved] = [door + (gapAt === 1 ? -0.2 : 0.18), rolls(guestAt(row, col, 9), 1)[0]];
        if (parted) {
          // Somebody comes out and pushes the cloth aside
          const wear = wearOf(look, guestAt(row, col, 8), alley.wood, paints);
          wear.hat = shoved < 0.3 ? 'scarf' : shoved < 0.5 ? 'straw' : 'none';
          pen.at(gapX, ground + 0.07, 0.86, (p) => drawPerson(p, wear, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.27, -0.8], [0.27, -0.82]], feet: [[-0.08, -0.02], [0.08, 0]], face: 0, mood: shoved < 0.6 ? 'laugh' : 'smile' }), 0, false, 0.026);
        }

        // Posts, a window with paper behind the bars, and goods below it
        for (const px of [door - w / 2 - 0.035, door + w / 2 - 0.005]) pen.box(beam, px, ground - 1.24, 0.045, 1.26, 0, 0.016);
        const wx = x + 0.54;
        pen.box(lerpColor(glow, cream, 0.3), wx - 0.18, ground - 1.0, 0.36, 0.34, 0.005, 0.022);
        const seen = luck[4];
        if (seen < 0.6) pen.clip((c) => c.rect(wx - 0.18, ground - 1.0, 0.36, 0.34), () => {
          // A shadow on the paper: a cook, a cat or a bottle row
          const shade = lerpColor(glow, line, 0.42);
          if (seen < 0.24) {
            pen.disc(shade, wx, ground - 0.82, 0.07);
            pen.blob(shade, [[wx - 0.13, ground - 0.62], [wx - 0.1, ground - 0.73], [wx, ground - 0.76], [wx + 0.1, ground - 0.73], [wx + 0.13, ground - 0.62]], 0);
            pen.box(shade, wx - 0.06, ground - 0.93, 0.12, 0.07, 0.03, 0);
          } else if (seen < 0.42) {
            pen.blob(shade, [[wx - 0.1, ground - 0.65], [wx - 0.08, ground - 0.8], [wx + 0.04, ground - 0.8], [wx + 0.1, ground - 0.65]], 0);
            pen.facet(shade, [wx - 0.1, ground - 0.92], [wx - 0.04, ground - 0.86], [wx + 0.02, ground - 0.92], [wx + 0.03, ground - 0.78], [wx - 0.11, ground - 0.78]);
          } else for (const [i, bx] of [-0.11, -0.03, 0.05, 0.13].entries()) {
            pen.box(shade, wx + bx - 0.03, ground - 0.8 - (i % 2) * 0.03, 0.06, 0.2, 0.012, 0);
            pen.flat(shade, wx + bx - 0.012, ground - 0.87 - (i % 2) * 0.03, 0.024, 0.08);
          }
        });
        for (let i = 1; i < 6; i++) pen.flat(beam, wx - 0.18 + i * 0.06 - 0.007, ground - 1.0, 0.014, 0.34);
        pen.flat(beam, wx - 0.18, ground - 0.84, 0.36, 0.014);
        pen.box(beam, wx - 0.22, ground - 0.665, 0.44, 0.035, 0.005, 0.014);
        pen.disc(withAlpha(ink, 0.22), wx, ground + 0.035, 0.24, 0.03);
        pen.at(wx, ground + 0.03, 1, (p) => shop.goods(p, alley, cloth));

        // Out in the street: light from the door, and those who wait
        pen.facet(withAlpha(glow, night ? 0.16 : 0.32), [door - w * 0.48, ground], [door + w * 0.48, ground], [door + w * 0.56, ground + 0.22], [door - w * 0.56, ground + 0.22]);
        const waits = luck[5];
        const spot = door + (luck[6] < 0.5 ? -0.42 : 0.4);
        if (waits < 0.2) {
          // A dog waits for its master
          const coat = lerpColor(alley.wood, pale, 0.45);
          pen.at(spot, ground + 0.14, 0.9, (p) => {
            p.disc(withAlpha(ink, 0.22), 0, 0.005, 0.15, 0.025);
            p.curve(deep(look, coat, 0.72), 0.06, [[-0.1, -0.05], [-0.17, -0.12], [-0.12, -0.18]]);
            p.curve(coat, 0.042, [[-0.1, -0.05], [-0.17, -0.12], [-0.12, -0.18]]);
            p.blob(coat, [[-0.12, 0], [-0.11, -0.13], [0.0, -0.24], [0.08, -0.2], [0.09, 0]], 0.02);
            p.blob(coat, [[-0.04, -0.24], [0.0, -0.36], [0.1, -0.35], [0.2, -0.28], [0.19, -0.23], [0.06, -0.2]], 0.02);
            p.poly(deep(look, coat, 0.2), [[-0.03, -0.34], [-0.03, -0.45], [0.05, -0.36]], 0.018);
            p.disc(line, 0.2, -0.28, 0.018, 0.014);
            p.disc(line, 0.09, -0.3, 0.011);
            p.limb(alley.red, [[-0.03, -0.21], [0.08, -0.19]], [0.018, 0.018], 0.014);
          }, 0, luck[6] >= 0.5);
        } else if (waits < 0.4) {
          // A child looks below the cloth
          const wear = wearOf(look, guestAt(row, col, 7), stone, paints);
          wear.child = true;
          pen.at(spot, ground + 0.13, 0.56, (p) => {
            p.disc(withAlpha(ink, 0.22), 0, 0.005, 0.2, 0.035);
            drawPerson(p, wear, { hip: [-0.12, -0.42], neck: [0.14, -0.56], hands: [[0.12, -0.24], [0.16, -0.24]], feet: [[-0.14, -0.02], [-0.02, 0]], mood: 'open', nod: 0.35 });
          }, 0, luck[6] >= 0.5, 0.034);
        }

        // Lanterns under the eaves
        if (luck[7] < lights * 1.25) lantern(pen, alley, door - w / 2 - 0.09, ground - 0.94, 0.3, alley.red, shop.sign);
        if (luck[8] < lights * 1.1) lantern(pen, alley, door + w / 2 + 0.03, ground - 0.97, 0.22, luck[9] < 0.5 ? cream : pick(paints, luck[9] * 2 - 1), null, false);
      }

      // Roof with round tile ends, a cat and small lights on a cord
      const eave = ground - 1.2;
      const roofPaint = lerpColor(paints[wrap(row + 1, paints.length)], ink, night ? 0.5 : 0.42);
      pen.flat(withAlpha(ink, 0.22), left, eave + 0.02, wide, 0.06);
      pen.box(roofPaint, left, eave - 0.2, wide, 0.2, 0, 0.02);
      const tileStep = 0.115;
      for (let i = Math.floor((left - shift) / tileStep); i * tileStep + shift < halfX + 0.2; i++) {
        const tx = shift + i * tileStep;
        pen.flat(lerpColor(roofPaint, pale, 0.14), tx - 0.026, eave - 0.2, 0.052, 0.2);
        pen.line(deep(look, roofPaint, 0.5), 0.014, [tx + tileStep / 2 - 0.02, eave - 0.2], [tx + tileStep / 2 - 0.02, eave - 0.01]);
        pen.ball(lerpColor(roofPaint, pale, 0.24), tx, eave + 0.004, 0.038, 0.038, 0, 0.016);
        pen.disc(roofPaint, tx, eave + 0.004, 0.018);
      }
      pen.box(lerpColor(roofPaint, pale, 0.1), left, eave - 0.245, wide, 0.055, 0.02, 0.018);
      for (let col = cols[0]; col <= cols[1]; col++) {
        const x = shift + col * across;
        const luck = rolls(placeAt(row, col, 2), 6);
        for (let i = 0; i < 7; i++) {
          if (i / 7 > lights * 1.1 - 0.15) continue;
          const t = (i + 0.5) / 7;
          const lx = x - across / 2 + t * across;
          lantern(pen, alley, lx, eave + 0.075 + Math.sin(t * Math.PI) * 0.045, 0.1, paints[wrap(i + col, paints.length)], null);
        }
        if (luck[0] < 0.4) {
          const coat = pick([lerpColor(ink, pale, 0.16), cream, lerpColor(gold, alley.red, 0.35), alley.steel], luck[1]);
          pen.at(x + (luck[2] - 0.5) * 0.9, eave - 0.24, 1, (p) => {
            p.curve(deep(look, coat, 0.72), 0.05, [[0.12, -0.02], [0.18, 0.05], [0.15, 0.14]]);
            p.curve(coat, 0.034, [[0.12, -0.02], [0.18, 0.05], [0.15, 0.14]]);
            p.blob(coat, [[-0.13, 0], [-0.12, -0.08], [0.0, -0.12], [0.12, -0.09], [0.14, 0]], 0.02);
            p.blob(coat, [[-0.2, -0.06], [-0.2, -0.17], [-0.14, -0.14], [-0.08, -0.14], [-0.02, -0.17], [-0.02, -0.06], [-0.11, -0.02]], 0.02);
            const face = distinct(coat, [line, pale], 90);
            for (const s of [-1, 1]) p.arc(face, 0.011, -0.11 + s * 0.04, -0.09, 0.016, 0, Math.PI);
            p.disc(alley.red, -0.11, -0.065, 0.01, 0.008);
          }, 0, luck[3] < 0.5);
        }
      }
    }
    ctx.restore();
  },
};
