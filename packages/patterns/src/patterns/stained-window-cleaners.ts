import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'windowSize', label: 'Window Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'colouredLight', label: 'Coloured Light', min: 0.15, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'cleaners', label: 'Cleaners', min: 0.25, max: 1, step: 0.05, defaultValue: 0.95 },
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top' | 'swim' | 'sou';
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
  /** 0 plain, 1 stripes, 2 dots, 3 a band, 4 diamonds, 5 checks, 6 stripes along the body, 7 flowers */
  cloth: number;
  legs: 'trousers' | 'shorts' | 'skirt' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
  /** Grey hair and a few lines */
  old?: boolean;
  /** Rims of tinted glasses */
  glasses?: string;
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
    cloth: Math.floor(own[9] * 8),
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
function drawHead(pen: Pen, { skin, hair, style, hat, hatColor, old, glasses }: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor' | 'old' | 'glasses'>, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawHead(other, { skin, hair, style, hat, hatColor, old, glasses }, 1, mood), 0, true);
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
  if (old && pen.pixel > 9) for (const side of front ? [-1, 1] : [-1]) pen.arc(withAlpha(feature, 0.55), 0.06, front ? side * 0.62 : 0.1, 0.12, 0.2, side < 0 ? Math.PI * 0.8 : -Math.PI * 0.2, side < 0 ? Math.PI * 1.2 : Math.PI * 0.2);
  if (glasses) {
    for (const side of [-1, 1]) {
      pen.disc(withAlpha(glasses, 0.35), cx + side * (gap + 0.03), 0.02, 0.25, 0.24);
      pen.arc(glasses, 0.085, cx + side * (gap + 0.03), 0.02, 0.25, 0, TAU);
    }
    if (!front) pen.line(glasses, 0.08, [cx - gap - 0.26, 0], [-0.3, 0.02]);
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
  else if (hat === 'swim') {
    pen.form(color, dome(-0.22, -1.62));
    for (const [x, y] of [[-0.6, -0.72], [0, -0.98], [0.6, -0.72]]) {
      for (let i = 0; i < 5; i++) pen.disc(light(look, color, 0.65), ...polar(0.16, (i / 5) * TAU, x, y), 0.13);
      pen.disc(deep(look, color, 0.4), x, y, 0.09);
    }
  } else if (hat === 'sou') {
    pen.ball(color, front ? 0 : -0.24, -0.42, 1.42, 0.34, front ? 0 : -0.24);
    pen.form(color, dome(-0.42, -1.6));
  } else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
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
    if (cloth === 5) {
      for (const a of [0.2, 0.5, 0.8]) pen.line(trim, 0.024, at(a, -0.2), at(a, 0.2));
      for (const b of [-0.06, 0, 0.06]) pen.line(trim, 0.012, at(0, b), at(1.1, b));
    }
    if (cloth === 6) for (const b of [-0.09, -0.045, 0, 0.045, 0.09]) pen.line(trim, 0.017, at(0, b), at(1.2, b));
    if (cloth === 7) for (let i = 0; i < 8; i++) {
      const [x, y] = at(0.18 + Math.floor(i / 2) * 0.24, (i % 2 ? 0.045 : -0.045) + (Math.floor(i / 2) % 2) * 0.03);
      for (let k = 0; k < 4; k++) pen.disc(trim, ...polar(0.012, k * 1.57 + i, x, y), 0.0115);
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

/** The middle of the picture is the origin, and one unit is `share` of its short side. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, 0.012), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

/** Usual ways to stand and sit; hands are added per person */
const STAND = { hip: [0, -0.46], neck: [0, -0.78], feet: [[-0.07, 0], [0.07, 0]] } as const;
const WALK = { hip: [0, -0.46], neck: [0.04, -0.77], feet: [[-0.2, -0.03], [0.17, 0]] } as const;
const CLIMB = { hip: [-0.05, -0.42], neck: [0.03, -0.73], feet: [[-0.03, 0], [0.1, -0.14]] } as const;

// ── Glass. A window stands on y = 0; it is `w` half wide and `h` high. ─────────

interface Glass {
  /** Five colours of glass, light to deep */
  panes: string[];
  lead: string;
  clear: string;
  sky: string;
  gold: string;
  leaf: string;
  rose: string;
  fur: string;
  dark: string;
}

type Frame = 'pointed' | 'round' | 'rose';
const windowPath = (frame: Frame, w: number, h: number) => (c: Ctx) => {
  if (frame === 'rose') {
    c.moveTo(w, -h / 2);
    c.arc(0, -h / 2, w, 0, TAU);
    return;
  }
  const spring = frame === 'pointed' ? -h + w * 1.35 : -h + w;
  c.moveTo(-w, 0);
  c.lineTo(-w, spring);
  if (frame === 'pointed') {
    c.quadraticCurveTo(-w * 0.94, -h + w * 0.42, 0, -h);
    c.quadraticCurveTo(w * 0.94, -h + w * 0.42, w, spring);
  } else c.arc(0, spring, w, Math.PI, TAU);
  c.lineTo(w, 0);
  c.closePath();
};

/** The ground of a window: rays and rings of glass with lead between them, and a row of small panes round the edge */
function drawGround(pen: Pen, { panes, lead }: Glass, frame: Frame, w: number, h: number, seed: number) {
  const [cx, cy] = [0, frame === 'rose' ? -h / 2 : -h * 0.56];
  const rays = frame === 'rose' ? 16 : 14;
  const rings = [0, 0.34, 0.66, 1, 1.4, 1.9].map((r) => r * (frame === 'rose' ? w * 0.8 : 0.86));
  const at = (ring: number, ray: number): Dot => polar(rings[ring] * (1 + 0.05 * Math.sin(ray * 2.3 + ring + seed)), ((ray + (ring % 2) * 0.24) / rays) * TAU - Math.PI / 2, cx, cy);
  for (let ring = 0; ring < rings.length - 1; ring++) for (let ray = 0; ray < rays; ray++) {
    const next = ray + 1;
    const color = panes[wrap(ring * 2 + (ray % 2) * 3 + seed + (ray % 5 === 0 ? 1 : 0), panes.length)];
    pen.facet(color, at(ring, ray), at(ring, next), at(ring + 1, next), at(ring + 1, ray));
  }
  for (let ray = 0; ray < rays; ray++) pen.line(lead, 0.026, ...rings.map((_, ring) => at(ring, ray)));
  for (let ring = 1; ring < rings.length; ring++) pen.curve(lead, 0.026, Array.from({ length: rays }, (_, ray) => at(ring, ray)), true);
}

const starDots = (x: number, y: number, r: number, points: number, notch: number, turn = 0): Dot[] => Array.from({ length: points * 2 }, (_, k) => polar(k % 2 ? r * notch : r, (k / points) * Math.PI - Math.PI / 2 + turn, x, y));

/** The people and animals in the glass, about one unit and a half high on y = 0 */
const FIGURES: readonly ((pen: Pen, glass: Glass, wear: Wear, happy: boolean) => void)[] = [
  // A lion with a mane like a sun
  (pen, { gold, rose, fur, dark, clear }, _wear, happy) => {
    pen.limb(gold, [[0.3, -0.1], [0.56, -0.16], [0.52, -0.5]], [0.05, 0.045, 0.035]);
    pen.ball(fur, 0.52, -0.56, 0.09, 0.11);
    pen.blob(gold, [[0, -0.78], [0.28, -0.6], [0.36, -0.2], [0.32, 0], [-0.32, 0], [-0.36, -0.2], [-0.28, -0.6]]);
    for (const s of [-1, 1]) {
      pen.limb(gold, [[s * 0.15, -0.5], [s * 0.15, -0.08]], [0.1, 0.085]);
      pen.ball(clear, s * 0.16, -0.05, 0.12, 0.06);
    }
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * TAU;
      pen.poly(i % 2 ? fur : rose, [polar(0.24, a - 0.24, 0, -1), polar(0.5, a - 0.12, 0, -1), polar(0.5, a + 0.12, 0, -1), polar(0.24, a + 0.24, 0, -1)]);
    }
    pen.ball(gold, 0, -1, 0.29, 0.28);
    for (const s of [-1, 1]) {
      pen.ball(gold, s * 0.24, -1.22, 0.075);
      if (happy) pen.arc(dark, 0.028, s * 0.11, -1.02, 0.052, Math.PI * 1.1, Math.PI * 1.9);
      else pen.disc(dark, s * 0.11, -1.04, 0.032, 0.042);
      pen.ball(clear, s * 0.075, -0.885, 0.085, 0.07, 0, 0.02);
    }
    pen.poly(rose, [[-0.06, -0.97], [0.06, -0.97], [0, -0.9]], 0.018);
    pen.arc(dark, 0.024, 0, -0.86, 0.06, 0.2, Math.PI - 0.2);
  },
  // A gardener who holds a bucket for the cleaners
  (pen, { gold, clear, leaf }, wear) => {
    drawPerson(pen, { ...wear, legs: 'skirt', hat: 'straw', hatColor: gold, cloth: 0, sleeve: 0.95, build: 1.15 }, { hip: [0, -0.62], neck: [0, -1.04], hands: [[-0.26, -0.9], [0.32, -0.7]], feet: [[-0.1, -0.12], [0.1, -0.12]], face: 0, mood: 'smile' }, {
      held: [(p) => {
        p.line(leaf, 0.04, [0, 0.3], [-0.02, -0.3]);
        p.blob(leaf, [[-0.02, 0.1], [-0.18, 0], [-0.2, 0.14]]);
        p.ball(gold, -0.02, -0.34, 0.13);
        p.ball(clear, -0.02, -0.34, 0.06);
      }, (p) => {
        p.arc(p.look.ink, 0.024, 0, 0.12, 0.12, Math.PI, TAU);
        p.poly(clear, [[-0.13, 0.12], [0.13, 0.12], [0.1, 0.36], [-0.1, 0.36]]);
        for (const x of [-0.07, 0.02, 0.09]) p.ball(p.look.pale, x, 0.11, 0.055, undefined, 0, 0.014);
      }],
    });
  },
  // An owl
  (pen, { fur, clear, gold, dark, rose, panes }) => {
    pen.line(rose, 0.09, [-0.5, -0.12], [0.5, -0.12]);
    pen.blob(fur, [[0, -1.3], [0.34, -1.24], [0.4, -0.8], [0.32, -0.3], [0, -0.12], [-0.32, -0.3], [-0.4, -0.8], [-0.34, -1.24]]);
    for (const s of [-1, 1]) {
      pen.poly(fur, [[s * 0.34, -1.2], [s * 0.36, -1.44], [s * 0.12, -1.28]]);
      pen.blob(panes[1], [[s * 0.3, -0.92], [s * 0.42, -0.7], [s * 0.3, -0.24], [s * 0.2, -0.5]]);
    }
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3 - (j % 2); i++) pen.arc(clear, 0.03, (i - (j % 2 ? 0.5 : 1)) * 0.14, -0.74 + j * 0.13, 0.055, 0, Math.PI);
    for (const s of [-1, 1]) {
      pen.ball(gold, s * 0.16, -1.04, 0.165);
      pen.ball(clear, s * 0.16, -1.04, 0.105);
      pen.disc(dark, s * 0.145, -1.03, 0.058);
      for (const k of [-0.05, 0.05]) pen.line(gold, 0.045, [s * 0.12 + k, -0.17], [s * 0.12 + k, -0.09]);
    }
    pen.poly(rose, [[-0.06, -0.96], [0.06, -0.96], [0, -0.8]]);
  },
  // A fiddler
  (pen, { gold, dark, clear }, wear) => {
    drawPerson(pen, { ...wear, legs: 'trousers', hat: 'bow', cloth: 0, sleeve: 0.95 }, { hip: [0, -0.62], neck: [0, -1.04], hands: [[-0.34, -0.98], [0.2, -0.84]], feet: [[-0.13, -0.06], [0.13, -0.06]], face: 0, nod: -0.16, mood: 'shut' });
    pen.at(-0.17, -0.99, 1, (p) => {
      p.blob(gold, [[0.2, -0.02], [0.13, -0.11], [0.03, -0.05], [-0.07, -0.09], [-0.12, 0], [-0.07, 0.09], [0.03, 0.05], [0.13, 0.11]]);
      p.line(dark, 0.035, [-0.08, 0], [-0.32, 0]);
    }, 0.14);
    pen.line(clear, 0.03, [0.24, -0.76], [-0.16, -1.26]);
  },
  // A hare with a drum
  (pen, { clear, rose, gold, dark, panes }, _wear, happy) => {
    for (const s of [-1, 1]) {
      pen.limb(clear, [[s * 0.09, -1.14], [s * 0.13, -1.42], [s * 0.2, -1.62]], [0.075, 0.085, 0.03]);
      pen.limb(rose, [[s * 0.1, -1.22], [s * 0.13, -1.4]], [0.03, 0.03], 0);
      pen.limb(clear, [[s * 0.12, -0.24], [s * 0.2, -0.05]], [0.12, 0.08]);
    }
    pen.blob(panes[2], [[0, -0.86], [0.2, -0.76], [0.28, -0.4], [0.24, -0.16], [-0.24, -0.16], [-0.28, -0.4], [-0.2, -0.76]]);
    pen.ball(clear, 0, -1.02, 0.23, 0.22);
    for (const s of [-1, 1]) {
      if (happy) pen.arc(dark, 0.024, s * 0.1, -1.04, 0.04, Math.PI * 1.1, Math.PI * 1.9);
      else pen.disc(dark, s * 0.1, -1.05, 0.026, 0.036);
      pen.limb(clear, [[s * 0.2, -0.7], [s * 0.36, -0.58], [s * 0.24, -0.5]], [0.06, 0.05, 0.05]);
      pen.line(dark, 0.03, [s * 0.24, -0.5], [s * 0.06, -0.42]);
    }
    pen.poly(rose, [[-0.04, -0.99], [0.04, -0.99], [0, -0.94]], 0.014);
    pen.box(rose, -0.24, -0.38, 0.48, 0.28, 0.03);
    pen.curve(gold, 0.03, [[-0.22, -0.33], [-0.12, -0.14], [0, -0.33], [0.12, -0.14], [0.22, -0.33]]);
    pen.ball(clear, 0, -0.38, 0.25, 0.06);
  },
  // A cockerel
  (pen, { gold, rose, leaf, clear, dark, panes, fur }) => {
    for (const [i, a] of [-2.7, -2.35, -2.0, -1.68].entries()) pen.limb([leaf, panes[1], gold, rose][i], [[-0.2, -0.5], polar(0.4, a, -0.2, -0.56), polar(0.62, a - 0.3, -0.16, -0.62)], [0.09, 0.09, 0.03]);
    for (const x of [-0.02, 0.14]) {
      pen.line(dark, 0.05, [x, -0.3], [x, -0.06]);
      pen.line(dark, 0.035, [x - 0.08, -0.04], [x + 0.1, -0.04]);
    }
    pen.blob(fur, [[-0.34, -0.66], [-0.1, -0.62], [0.12, -0.86], [0.3, -0.72], [0.3, -0.42], [0.08, -0.24], [-0.2, -0.32]]);
    pen.blob(clear, [[0.08, -0.72], [0.14, -1.06], [0.28, -1.18], [0.42, -1.04], [0.4, -0.74], [0.24, -0.62]]);
    pen.blob(gold, [[-0.22, -0.6], [0.08, -0.6], [0.14, -0.46], [-0.06, -0.36], [-0.24, -0.46]]);
    pen.poly(rose, [[0.16, -1.12], [0.12, -1.32], [0.22, -1.24], [0.28, -1.38], [0.34, -1.24], [0.44, -1.28], [0.4, -1.1]]);
    pen.poly(gold, [[0.41, -1.08], [0.56, -1.02], [0.41, -0.96]]);
    pen.ball(rose, 0.42, -0.9, 0.045, 0.08);
    pen.disc(dark, 0.31, -1.06, 0.032);
  },
  // A bear with a horn
  (pen, { fur, gold, dark, clear, panes }, _wear, happy) => {
    pen.blob(fur, [[0, -0.92], [0.28, -0.78], [0.38, -0.36], [0.32, -0.02], [-0.32, -0.02], [-0.38, -0.36], [-0.28, -0.78]]);
    pen.blob(panes[0], [[0, -0.7], [0.18, -0.52], [0.2, -0.24], [0, -0.12], [-0.2, -0.24], [-0.18, -0.52]]);
    for (const s of [-1, 1]) {
      pen.ball(fur, s * 0.24, -1.26, 0.1);
      pen.ball(fur, s * 0.2, -0.06, 0.13, 0.09);
    }
    pen.ball(fur, 0, -1.06, 0.31, 0.27);
    pen.ball(clear, 0.04, -0.98, 0.14, 0.105);
    pen.disc(dark, 0.05, -1.03, 0.045, 0.032);
    for (const s of [-1, 1]) {
      if (happy) pen.arc(dark, 0.026, s * 0.14, -1.09, 0.04, Math.PI * 1.1, Math.PI * 1.9);
      else pen.disc(dark, s * 0.14, -1.11, 0.028, 0.034);
    }
    pen.poly(gold, [[0.1, -0.95], [0.12, -0.89], [0.44, -0.72], [0.56, -0.98]]);
    pen.ball(gold, 0.51, -0.84, 0.06, 0.15, 0.42);
    pen.limb(fur, [[0.26, -0.7], [0.4, -0.6], [0.36, -0.76]], [0.08, 0.07, 0.06]);
    pen.limb(fur, [[-0.26, -0.7], [-0.34, -0.5], [-0.2, -0.4]], [0.08, 0.07, 0.06]);
  },
  // A gardener with a can and sunflowers
  (pen, { gold, leaf, clear, dark }, wear) => {
    for (const [x, h] of [[0.36, 1.12], [0.5, 0.78]]) {
      pen.line(dark, 0.075, [x, 0], [x, -h]);
      pen.line(leaf, 0.045, [x, 0], [x, -h]);
      pen.blob(leaf, [[x, -h * 0.4], [x + 0.13, -h * 0.55], [x + 0.03, -h * 0.6]]);
      pen.poly(gold, starDots(x, -h, 0.19, 9, 0.66));
      pen.ball(dark, x, -h, 0.075);
    }
    drawPerson(pen, { ...wear, legs: 'trousers', hat: 'scarf', cloth: 0, sleeve: 0.45, build: 1.1 }, { hip: [-0.2, -0.62], neck: [-0.18, -1.04], hands: [[-0.02, -0.78], [0.08, -0.84]], feet: [[-0.3, -0.05], [-0.08, -0.05]], face: 1, mood: 'smile' }, { held: [null, (p) => {
      p.box(clear, -0.05, 0, 0.2, 0.19, 0.03);
      p.poly(clear, [[0.15, 0.12], [0.3, -0.03], [0.33, 0.02], [0.15, 0.18]]);
      p.arc(dark, 0.026, 0.05, 0, 0.07, Math.PI, TAU);
    }] });
  },
];

// scheme-mode: semantic — bg for the stone, foregrounds for the glass, its light and the clothes
export const stainedWindowCleaners: PatternGenerator = {
  name: 'stained-window-cleaners',
  displayName: 'Stained Window Cleaners',
  description:
    'The tall coloured windows are being cleaned, and the figures in the glass help. A glass gardener holds the bucket, a glass lion is washed behind the ears, one pane has been put in the wrong way and is now sky, and patches of coloured light lie on the stone and on the cleaners.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const windowSize = getParam(options, paramDefs, 'windowSize');
    const colouredLight = getParam(options, paramDefs, 'colouredLight');
    const cleaners = getParam(options, paramDefs, 'cleaners');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstFigure, firstHue] = rolls(forkRand(rand), 4);
    const bayAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.29, 62);

    const lead = lerpColor(ink, look.brights[0], 0.04);
    const tones = single ? [0.5, 0.72, 0.34, 0.6].map((by) => toned(look, look.brights[0], by)) : look.brights;
    const stone = night ? toned(look, lerpColor(bg, pale, 0.3), 0.42) : lerpColor(lerpColor(pale, near(look, 36, 0.7), single ? 0 : 0.2), ink, 0.12);
    const seam = lerpColor(stone, ink, 0.24);
    const trim = lerpColor(stone, pale, 0.45);
    const shadeStone = lerpColor(stone, ink, 0.4);
    const glassOf = (n: number): Glass => {
      const [one, two] = [tones[wrap(n, tones.length)], tones[wrap(n + 1 + (n % 2), tones.length)]];
      return {
        panes: [toned(look, one, 0.74), toned(look, two, 0.56), toned(look, one, 0.5), toned(look, two, 0.72), toned(look, one, 0.38)],
        lead,
        clear: lerpColor(pale, one, 0.08),
        sky: single ? toned(look, tones[0], 0.72) : near(look, 205, 0.72),
        gold: single ? toned(look, tones[0], 0.86) : near(look, 46, 0.74),
        leaf: single ? toned(look, tones[0], 0.4) : near(look, 140, 0.5),
        rose: single ? toned(look, tones[0], 0.56) : near(look, 4, 0.54),
        fur: single ? toned(look, tones[0], 0.28) : near(look, 24, 0.42),
        dark: lead,
      };
    };

    const down = 3.05;
    const bay = 1.98;
    const offY = (slideY - 0.5) * down + 1.5;
    pen.flat(stone, -halfX, -halfY, halfX * 2, halfY * 2);
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + down; row++) {
      const base = offY + row * down;
      const top = base - down;
      if (top > halfY || base + 0.1 < -halfY) continue;
      const slide = (slideX * 8 + row * 2.5) * bay;
      // Blocks of stone
      for (let j = 0; j < 12; j++) {
        const y = top + (j * down) / 12;
        pen.line(seam, 0.014, [-halfX, y], [halfX, y]);
        for (let i = Math.floor((-halfX - slide) / 0.66); i * 0.66 + slide < halfX; i++) pen.line(seam, 0.014, [i * 0.66 + slide + (j % 2) * 0.33, y], [i * 0.66 + slide + (j % 2) * 0.33, y + down / 12]);
      }
      const floor = base - 0.02;
      const bays: { x: number; id: number; n: number; frame: Frame; w: number; h: number; sill: number; own: Rand; glass: Glass; clean: number }[] = [];
      for (let i = Math.floor((-halfX - slide) / bay) - 1; i * bay + slide < halfX + bay; i++) {
        const x = slide + (i + 0.5) * bay;
        if (Math.abs(x) > halfX + bay) continue;
        const own = bayAt(row, i);
        const n = i + row * 3 + Math.floor(firstFigure * 8);
        const frame: Frame = wrap(i + row, 2) ? 'round' : 'pointed';
        bays.push({ x, id: i, n, frame, w: 0.72 * windowSize, h: (frame === 'pointed' ? 2.36 : 2.12) * windowSize, sill: base - 0.42, own, glass: glassOf(n * 2 + Math.floor(firstHue * 5)), clean: own() });
      }
      // Pillars between the windows
      for (const { x } of bays) {
        const px = x + bay / 2;
        pen.box(trim, px - 0.09, top + 0.24, 0.18, down - 0.36, 0, 0.018);
        pen.flat(seam, px + 0.03, top + 0.24, 0.045, down - 0.36);
        pen.box(trim, px - 0.17, top + 0.16, 0.34, 0.1, 0.02, 0.018);
        pen.box(trim, px - 0.17, base - 0.14, 0.34, 0.12, 0.02, 0.018);
      }
      for (const { x, n, frame, w, h, sill, glass, clean, own } of bays) {
        const wear = wearOf(look, own, glass.panes[0], tones.map((color) => toned(look, color, 0.5)));
        pen.at(x, sill, 1, (p) => {
          p.form(trim, windowPath(frame, w + 0.12, h + 0.14), 0.024);
          p.form(shadeStone, windowPath(frame, w + 0.045, h + 0.05), 0.014);
          p.clip(windowPath(frame, w, h), () => {
            drawGround(p, glass, frame, w, h, Math.abs(n));
            const kind = wrap(n, FIGURES.length);
            const s = windowSize * (frame === 'pointed' ? 1.06 : 1);
            p.at(0, -0.22 * s, s, (q) => {
              q.poly(glass.leaf, [[-1, 0], [-0.5, -0.06], [0, 0], [0.5, -0.06], [1, 0], [1, 0.4], [-1, 0.4]]);
              for (const k of [-0.5, 0, 0.5]) q.line(lead, 0.026, [k, -0.04], [k * 1.2, 0.4]);
              FIGURES[kind](q, glass, wear, clean < 0.72);
            }, 0, false, 0.034);
            // One pane is the wrong way round and is now sky
            const [px, py] = [(n % 2 ? -1 : 1) * w * 0.52, -h * 0.72];
            if (wrap(n, 3) === 1) p.at(px, py, 1.15, (q) => {
              const pane = (c: Ctx) => c.rect(-0.17, -0.17, 0.34, 0.34);
              q.form(glass.sky, pane, 0.05, lead);
              q.clip(pane, () => {
                for (const [bx, by, r] of [[-0.06, 0.1, 0.07], [0.03, 0.07, 0.085], [0.12, 0.11, 0.06]]) q.disc(pale, bx, by, r);
                for (const s of [-1, 1]) q.curve(lead, 0.018, [[0, -0.05], [s * 0.035, -0.085], [s * 0.08, -0.07]]);
              });
            }, clean < 0.5 ? 0.2 : -0.24);
            // Dust until the cleaner has passed
            const dust = toned(look, lerpColor(stone, seam, 0.5), night ? 0.4 : 0.66);
            if (clean > 0.36) {
              const edge = -h * (1.12 - (clean - 0.36) * 1.15);
              p.form(withAlpha(dust, 0.72), (c) => {
                c.moveTo(-w - 0.1, -h - 0.1);
                c.lineTo(w + 0.1, -h - 0.1);
                c.lineTo(w + 0.1, edge - 0.18);
                c.quadraticCurveTo(w * 0.74, edge + 0.12, w * 0.4, edge - 0.02);
                c.quadraticCurveTo(w * 0.1, edge - 0.18, -w * 0.2, edge + 0.1);
                c.quadraticCurveTo(-w * 0.6, edge + 0.34, -w - 0.1, edge + 0.16);
                c.closePath();
              }, 0);
            } else for (const t of [-0.5, 0.1]) p.facet(withAlpha(pale, 0.34), [t * w, -h], [t * w + 0.16, -h], [t * w - 0.5, 0], [t * w - 0.66, 0]);
          });
          p.stroke(lead, 0.05, windowPath(frame, w, h));
          p.box(trim, -w - 0.2, 0, w * 2 + 0.4, 0.1, 0.02, 0.02);
        });
      }
      // The floor, with coloured light from every window
      pen.flat(lerpColor(stone, ink, 0.3), -halfX, base - 0.24, halfX * 2, 0.26);
      pen.line(lead, 0.026, [-halfX, base - 0.24], [halfX, base - 0.24]);
      const beam = (x: number, y: number, w: number, h: number, glass: Glass, alpha: number) => {
        for (let k = 0; k < 6; k++) {
          const [a, b] = [x + ((k % 3) - 1.5) * w, y + Math.floor(k / 3) * h];
          pen.facet(withAlpha(glass.panes[(k * 2) % 5], alpha), [a + 0.02, b + 0.01], [a + w - 0.01, b + 0.01], [a + w + h * 0.55 - 0.01, b + h - 0.01], [a + h * 0.55 + 0.02, b + h - 0.01]);
        }
      };
      for (const { x, glass } of bays) {
        beam(x + 0.18, base - 0.22, 0.34, 0.1, glass, 0.4 + colouredLight * 0.5);
        beam(x + bay / 2 + 0.02, base - 1.36, 0.14, 0.24, glass, colouredLight * 0.85);
      }
      pen.line(lead, 0.03, [-halfX, base], [halfX, base]);

      // Cleaners
      for (const { x, id, n, frame, w, h, sill, own, glass, clean } of bays) {
        const crew = [0, 1].map(() => wearOf(look, own, glass.panes[0], tones.map((color) => toned(look, color, 0.46))));
        const [there, second, hatRoll, bob] = rolls(own, 4);
        const kind = wrap(n, FIGURES.length);
        const wear = (who: 0 | 1): Wear => ({ ...crew[who], hat: pick(['cap', 'scarf', 'band', 'bobble'] as const, (hatRoll + who * 0.37) % 1), hatColor: distinct(crew[who].hair, [tones[wrap(n + who, tones.length)], pale, ink], 80), old: hatRoll > 0.8, hair: hatRoll > 0.8 && !who ? distinct(crew[who].skin, [lerpColor(ink, pale, 0.85), ink], 40) : crew[who].hair });
        /** The coloured light lies on the cleaners too */
        const lit = (p: Pen, turn: number) => {
          for (let k = 0; k < 3; k++) p.facet(withAlpha(glass.panes[(k * 2 + 1) % 5], colouredLight * 0.8), [-0.07 + k * 0.045, 0.06 + turn], [-0.03 + k * 0.045, 0.06 + turn], [0 + k * 0.045, 0.2 + turn], [-0.04 + k * 0.045, 0.2 + turn]);
        };
        const cloth = (p: Pen) => {
          p.blob(pale, [[-0.06, -0.06], [0.06, -0.07], [0.09, 0.02], [0.03, 0.08], [-0.06, 0.06]], 0.014);
          for (const [a, b, r] of [[0.1, -0.08, 0.035], [0.04, -0.12, 0.026], [0.14, 0, 0.024]]) p.ball(pale, a, b, r, undefined, 0, 0.01);
        };
        const squeegee = (p: Pen) => {
          p.line(lead, 0.04, [0, 0], [0.09, -0.14]);
          p.box(glass.gold, 0.01, -0.19, 0.2, 0.05, 0.01, 0.014);
        };
        const side = n % 2 ? -1 : 1;
        if (there * 0.95 < cleaners) {
          // One sits in a rope chair, where the dust begins
          const edge = clean > 0.36 ? sill - h * (1.06 - (clean - 0.36) * 1.15) : kind === 0 ? sill - 1.0 * windowSize : sill - h * 0.5;
          const y = Math.min(sill - 0.14, Math.max(sill - h * 0.76, edge + 0.62 + bob * 0.08));
          const px = x - side * (w * 0.92);
          for (const d of [-0.12, 0.12]) pen.line(lead, 0.036, [px + d, y - 0.24], [px + d * 0.4, top + 0.04]);
          for (const d of [-0.12, 0.12]) pen.line(trim, 0.018, [px + d, y - 0.24], [px + d * 0.4, top + 0.04]);
          pen.at(px, y, 0.78, (p) => {
            p.box(glass.fur, -0.17, -0.27, 0.34, 0.05, 0.015);
            drawPerson(p, wear(0), { hip: [-0.02, -0.3], neck: [0.01, -0.62], feet: [[0.14, -0.05], [0.22, -0.09]], hands: [[0.1, -0.84], [0.33, -0.72]], mood: hatRoll < 0.5 ? 'laugh' : 'smile' }, { held: [null, kind === 0 ? cloth : hatRoll < 0.5 ? squeegee : cloth], chest: (c) => lit(c, 0) });
          }, 0, side < 0, 0.028);
          // Its own bucket hangs below
          pen.line(lead, 0.018, [px - side * 0.13, y - 0.2], [px - side * 0.15, y + 0.03]);
          pen.poly(glass.rose, [[px - side * 0.15 - 0.075, y + 0.03], [px - side * 0.15 + 0.075, y + 0.03], [px - side * 0.15 + 0.055, y + 0.17], [px - side * 0.15 - 0.055, y + 0.17]], 0.018);
        }
        if (second * 0.95 < cleaners && frame === 'round') {
          // Another mops the light from the floor, or wrings a cloth
          const px = x + side * 0.3;
          pen.at(px, floor - 0.06, 0.8, (p) => {
            if (wrap(id, 4) < 2) {
              drawPerson(p, wear(1), { ...WALK, hands: [[0.16, -0.6], [0.26, -0.44]], mood: 'smile' }, { chest: (c) => lit(c, 0), held: [null, null] });
              p.line(lead, 0.045, [0.12, -0.72], [0.46, 0]);
              p.line(glass.fur, 0.028, [0.12, -0.72], [0.46, 0]);
              for (const t of [-0.1, -0.03, 0.04, 0.11]) p.limb(pale, [[0.45, -0.04], [0.46 + t, 0.06]], [0.025, 0.03], 0.012);
            } else {
              drawPerson(p, wear(1), { ...STAND, hands: [[0.1, -0.62], [0.24, -0.66]], mood: 'puff' }, { chest: (c) => lit(c, 0), held: [null, cloth] });
              p.poly(glass.gold, [[0.24, -0.2], [0.46, -0.2], [0.42, 0], [0.28, 0]]);
              for (const [a, r] of [[0.29, 0.05], [0.36, 0.06], [0.42, 0.045]]) p.ball(pale, a, -0.21, r, undefined, 0, 0.012);
            }
          }, 0, side > 0, 0.028);
        } else if (second * 0.95 < cleaners) {
          // On a ladder at the side
          const lx = x + side * (w + 0.06);
          for (const d of [-0.11, 0.11]) pen.line(lead, 0.052, [lx + d, floor - 0.04], [lx + d - side * 0.1, sill - 1.32]);
          for (const d of [-0.11, 0.11]) pen.line(glass.fur, 0.034, [lx + d, floor - 0.04], [lx + d - side * 0.1, sill - 1.32]);
          for (let k = 0; k < 8; k++) pen.line(glass.fur, 0.032, [lx - 0.11 - side * k * 0.0125, floor - 0.16 - k * 0.19], [lx + 0.11 - side * k * 0.0125, floor - 0.16 - k * 0.19]);
          pen.at(lx, floor - 0.54, 0.78, (p) => drawPerson(p, wear(1), { ...CLIMB, hands: [[0.16, -0.62], [0.26, -0.94]], mood: 'smile' }, { chest: (c) => lit(c, 0), held: [null, cloth] }), 0, side > 0, 0.028);
        }
      }
    }
    ctx.restore();
  },
};
