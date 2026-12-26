import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boatSize', label: 'Boat Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lullaby', label: 'Lullaby', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'waves', label: 'Waves', min: 0.2, max: 1, step: 0.05, defaultValue: 0.5 },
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

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

/** Dots on a slanted grid. `full` gives their size from 0 to 0.7, and they never sit closer than some pixels. */
function screenTone(pen: Pen, color: string, [x0, y0, x1, y1]: Area, full: (x: number, y: number) => number, gap = 0.02) {
  const { ctx } = pen;
  const step = Math.max(gap, 4.4 / pen.pixel);
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let j = Math.floor(y0 / step); j * step <= y1; j++) for (let i = Math.floor(x0 / step); i * step <= x1; i++) {
    const [x, y] = [(i + (j % 2 ? 0.5 : 0)) * step, j * step];
    const r = Math.min(0.66, full(x, y)) * step;
    if (r < step * 0.1) continue;
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  }
  ctx.fill();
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
/** On the ground */
const LOW = { hip: [-0.1, -0.07], neck: [-0.08, -0.39], feet: [[0.24, 0], [0.3, 0]] } as const;

// ── Cats. One unit is about as high as a cat that sits. ─────────

interface Fur {
  base: string;
  mark: string;
  second: string;
  belly: string;
  /** Ears, paws and the end of the tail */
  tips: string;
  kind: 'plain' | 'tabby' | 'patches' | 'spots' | 'mask' | 'bib';
  eye: string;
  pink: string;
  line: string;
  shade: string;
}
type CatMood = 'calm' | 'happy' | 'sleep' | 'keen';

/** Fur with its marks and a tone on the side away from the light */
function pelt(pen: Pen, fur: Fur, points: readonly Dot[], [x0, y0, x1, y1]: Area, lying = true, more?: () => void) {
  const trace = (c: Ctx) => traceSmooth(c, points);
  const [w, h] = [x1 - x0, y1 - y0];
  pen.form(fur.base, trace, pen.rim, fur.line);
  pen.clip(trace, () => {
    if (fur.kind === 'tabby') {
      const count = Math.round((lying ? w : h) / 0.115);
      for (let i = 0; i < count; i++) {
        const t = (i + 0.4) / count;
        if (lying) pen.limb(fur.mark, [[x0 + w * t, y0 - 0.02], [x0 + w * t + 0.025, y0 + h * 0.24], [x0 + w * t - 0.015, y0 + h * (0.44 + (i % 2) * 0.12)]], [0.026, 0.02, 0.003], 0);
        else for (const s of [0, 1]) pen.limb(fur.mark, [[s ? x1 : x0, y0 + h * t], [mix(s ? x1 : x0, x0 + w / 2, 0.42), y0 + h * t + 0.02], [mix(s ? x1 : x0, x0 + w / 2, 0.72), y0 + h * t]], [0.026, 0.02, 0.003], 0);
      }
    }
    if (fur.kind === 'patches') for (const [x, y, rx, ry, which] of [[0.2, 0.2, 0.2, 0.34, 0], [0.62, 0.12, 0.17, 0.28, 1], [0.9, 0.55, 0.16, 0.34, 0], [0.42, 0.72, 0.1, 0.14, 1]]) {
      pen.blob(which ? fur.second : fur.mark, Array.from({ length: 7 }, (_, i): Dot => polar(1 + (i % 2 ? 0.16 : -0.12), (i / 7) * TAU + x * 5)).map(([a, b]): Dot => [x0 + w * x + a * w * rx, y0 + h * y + b * h * ry]), 0);
    }
    if (fur.kind === 'spots') for (let j = 0; j * 0.1 < h; j++) for (let i = 0; i * 0.13 < w; i++) pen.disc(fur.mark, x0 + i * 0.13 + (j % 2) * 0.065, y0 + 0.03 + j * 0.1, 0.027 + ((i * 3 + j) % 3) * 0.007, 0.021, i + j);
    more?.();
    screenTone(pen, fur.shade, [x0, y0, x1, y1], (x, y) => ((y - y0) / h - 0.42) * 0.62 + ((x - x0) / w - 0.5) * 0.34);
  });
}

function furLimb(pen: Pen, fur: Fur, points: readonly Dot[], widths: readonly number[], tail = false, far = false) {
  const base = far ? lerpColor(fur.base, fur.line, 0.2) : fur.base;
  pen.limb(base, points, widths);
  const spots = sampleLimb(points, widths, 5);
  if (fur.kind === 'tabby' || (tail && fur.kind === 'spots')) for (let i = 2; i < spots.length - 1; i += tail ? 2 : 3) {
    const [[x, y, r], [nx, ny]] = [spots[i], spots[i + 1]];
    const a = Math.atan2(ny - y, nx - x) + Math.PI / 2;
    pen.line(far ? deep(pen.look, fur.mark, 0.2) : fur.mark, 0.032, [x + Math.cos(a) * r * 0.92, y + Math.sin(a) * r * 0.92], tail ? [x - Math.cos(a) * r * 0.92, y - Math.sin(a) * r * 0.92] : [x + Math.cos(a) * r * 0.1, y + Math.sin(a) * r * 0.1]);
  }
  if (fur.tips !== fur.base) {
    const from = Math.floor(spots.length * (tail ? 0.72 : 0.7));
    pen.limb(far ? lerpColor(fur.tips, fur.line, 0.2) : fur.tips, spots.slice(from).map(([x, y]): Dot => [x, y]), spots.slice(from).map(([, , r]) => r), 0);
  }
}

function paw(pen: Pen, fur: Fur, x: number, y: number, r = 0.062, turn = 0) {
  pen.at(x, y, r, (p) => {
    p.form(fur.tips, (c) => c.ellipse(0.15, 0, 1.32, 0.86, 0, 0, TAU), 0.17, fur.line);
    for (const k of [0.45, 0.95]) p.line(fur.tips === fur.line ? pen.look.pale : fur.line, 0.13, [k, 0.02], [k + 0.08, 0.56]);
  }, turn);
}

/** Head with a radius of one */
function catHead(pen: Pen, fur: Fur, mood: CatMood, gaze: Dot = [0, 0]) {
  const { look } = pen;
  const { base, mark, second, belly, tips, kind, eye, pink, line } = fur;
  for (const s of [-1, 1]) {
    const tone = kind === 'mask' ? tips : kind === 'patches' ? (s < 0 ? mark : second) : base;
    pen.form(tone, (c) => {
      c.moveTo(s * 1.0, 0);
      c.quadraticCurveTo(s * 1.14, -0.8, s * 1.0, -1.26);
      c.quadraticCurveTo(s * 0.52, -1.08, s * 0.16, -0.74);
      c.closePath();
    }, pen.rim, line);
    pen.facet(pink, [s * 0.84, -0.5], [s * 0.9, -1.02], [s * 0.44, -0.8]);
  }
  const skull: Dot[] = [[0, -0.84], [0.56, -0.76], [0.98, -0.26], [1.12, 0.2], [0.76, 0.66], [0, 0.82], [-0.76, 0.66], [-1.12, 0.2], [-0.98, -0.26], [-0.56, -0.76]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(base, trace, pen.rim, line);
  pen.clip(trace, () => {
    if (kind === 'tabby') {
      for (const x of [-0.28, 0, 0.28]) pen.limb(mark, [[x * 1.2, -0.95], [x * 0.8, -0.44]], [0.1, 0.03], 0);
      for (const s of [-1, 1]) for (const y of [0, 0.26]) pen.limb(mark, [[s * 1.2, y - 0.05], [s * 0.74, y + 0.04]], [0.075, 0.02], 0);
    }
    if (kind === 'patches') {
      pen.disc(mark, -0.62, -0.42, 0.56, 0.6, 0.4);
      pen.disc(second, 0.78, -0.56, 0.42, 0.44);
    }
    if (kind === 'spots') for (const [x, y] of [[-0.3, -0.62], [0, -0.68], [0.3, -0.62], [-0.84, 0.1], [0.84, 0.1], [-0.72, 0.34], [0.72, 0.34]]) pen.disc(mark, x, y, 0.09, 0.07);
    if (kind === 'mask') pen.disc(tips, 0, 0.16, 0.66, 0.6);
    if (kind === 'bib') pen.facet(belly, [0, -0.6], [0.34, 0.2], [0.8, 1], [-0.8, 1], [-0.34, 0.2]);
    screenTone(pen, fur.shade, [-1.2, -0.2, 1.2, 0.9], (x, y) => (y - 0.2) * 0.62 + x * 0.2, 0.1);
  });
  const muzzle = kind === 'mask' ? lerpColor(tips, base, 0.3) : belly;
  for (const s of [-1, 1]) pen.disc(muzzle, s * 0.2, 0.36, 0.3, 0.25);
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.46, -0.06];
    const dark = distinct(kind === 'patches' ? (s < 0 ? mark : base) : kind === 'mask' ? tips : base, [look.ink, look.pale], 95);
    if (mood === 'calm' || mood === 'keen') {
      const r = mood === 'keen' ? 0.29 : 0.25;
      pen.ball(eye, x, y, r, r * 1.04, 0, 0.07);
      pen.disc(look.ink, x + gaze[0] * 0.08, y + gaze[1] * 0.06, mood === 'keen' ? 0.2 : 0.1, mood === 'keen' ? 0.22 : 0.21);
      pen.disc(look.pale, x + gaze[0] * 0.08 - 0.07, y + gaze[1] * 0.06 - 0.1, 0.065);
    } else pen.arc(dark, 0.095, x, y + (mood === 'happy' ? 0.12 : -0.08), 0.22, mood === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, mood === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
  }
  const lip = distinct(muzzle, [look.ink, look.pale], 95);
  pen.form(pink, (c) => {
    c.moveTo(-0.13, 0.17);
    c.quadraticCurveTo(0, 0.12, 0.13, 0.17);
    c.quadraticCurveTo(0.08, 0.3, 0, 0.31);
    c.quadraticCurveTo(-0.08, 0.3, -0.13, 0.17);
  }, 0.03, look.ink);
  pen.curve(lip, 0.055, [[-0.26, 0.4], [-0.12, 0.49], [0, 0.32], [0.12, 0.49], [0.26, 0.4]]);
  for (const s of [-1, 1]) for (const k of [-1, 0, 1]) pen.line(withAlpha(look.ink, 0.85), 0.03, [s * 0.62, 0.34 + k * 0.09], [s * 1.5, 0.3 + k * 0.24]);
}
const headAt = (pen: Pen, fur: Fur, x: number, y: number, r: number, mood: CatMood, turn = 0, gaze: Dot = [0, 0]) => pen.at(x, y, r, (head) => catHead(head, fur, mood, gaze), turn, false, 0.07);

const POSES = {
  sleep(pen: Pen, fur: Fur) {
    pelt(pen, fur, [[-0.7, -0.08], [-0.68, -0.3], [-0.42, -0.5], [-0.02, -0.54], [0.34, -0.44], [0.54, -0.2], [0.5, 0], [-0.54, 0]], [-0.7, -0.55, 0.56, 0.02], true);
    pen.curve(fur.line, 0.013, [[-0.2, -0.3], [-0.42, -0.34], [-0.55, -0.16], [-0.4, -0.02]]);
    furLimb(pen, fur, [[-0.62, -0.12], [-0.54, -0.02], [-0.2, 0], [0.14, -0.03]], [0.06, 0.066, 0.06, 0.036], true);
    furLimb(pen, fur, [[0.2, -0.14], [0.4, -0.03], [0.7, -0.03]], [0.07, 0.058, 0.052]);
    paw(pen, fur, 0.74, -0.03);
    headAt(pen, fur, 0.47, -0.24, 0.215, 'sleep', 0.16);
  },
  belly(pen: Pen, fur: Fur) {
    furLimb(pen, fur, [[-0.5, -0.1], [-0.76, -0.04], [-0.96, -0.12], [-1.02, -0.28]], [0.055, 0.055, 0.05, 0.028], true);
    furLimb(pen, fur, [[-0.24, -0.34], [-0.2, -0.56], [-0.08, -0.62]], [0.1, 0.066, 0.05], false, true);
    furLimb(pen, fur, [[0.34, -0.3], [0.42, -0.5], [0.52, -0.5]], [0.07, 0.054, 0.05], false, true);
    pelt(pen, fur, [[-0.56, -0.04], [-0.6, -0.22], [-0.42, -0.4], [-0.02, -0.46], [0.34, -0.38], [0.54, -0.18], [0.5, 0], [-0.4, 0.01]], [-0.62, -0.47, 0.56, 0.02], true, () => pen.disc(lerpColor(fur.belly, fur.base, 0.12), 0, -0.42, 0.46, 0.17));
    furLimb(pen, fur, [[-0.4, -0.26], [-0.44, -0.54], [-0.3, -0.64]], [0.13, 0.075, 0.054]);
    paw(pen, fur, -0.27, -0.66, 0.058, -0.6);
    furLimb(pen, fur, [[0.2, -0.32], [0.18, -0.54], [0.3, -0.58]], [0.08, 0.06, 0.05]);
    paw(pen, fur, 0.33, -0.585, 0.056, 0.4);
    headAt(pen, fur, 0.68, -0.27, 0.215, 'happy', 1.75);
  },
};

/** Eight coats for cats */
function furList(look: Look, line: string): Fur[] {
  const { ink, pale, single } = look;
  const [orange, dark, grey] = [lerpColor(near(look, 14, 0.62), near(look, 42, 0.76), 0.5), lerpColor(ink, pale, 0.1), lerpColor(ink, pale, 0.6)];
  const cream = lerpColor(pale, near(look, 40, 0.8), single ? 0 : 0.3);
  const brown = lerpColor(near(look, 24, 0.34), ink, 0.2);
  const sand = lerpColor(near(look, 40, 0.68), pale, 0.2);
  const pink = single ? lerpColor(pale, ink, 0.3) : near(look, 352, 0.66);
  const coats: Pick<Fur, 'base' | 'mark' | 'second' | 'belly' | 'tips' | 'kind'>[] = [
    { base: orange, mark: lerpColor(near(look, 14, 0.42), near(look, 30, 0.4), 0.4), second: dark, belly: pale, tips: pale, kind: 'tabby' },
    { base: pale, mark: orange, second: dark, belly: pale, tips: pale, kind: 'patches' },
    { base: dark, mark: dark, second: dark, belly: pale, tips: pale, kind: 'bib' },
    { base: grey, mark: lerpColor(ink, pale, 0.28), second: dark, belly: lerpColor(grey, pale, 0.7), tips: grey, kind: 'tabby' },
    { base: cream, mark: brown, second: brown, belly: cream, tips: brown, kind: 'mask' },
    { base: sand, mark: brown, second: brown, belly: pale, tips: sand, kind: 'spots' },
    { base: brown, mark: lerpColor(brown, ink, 0.4), second: sand, belly: sand, tips: sand, kind: 'tabby' },
    { base: grey, mark: grey, second: grey, belly: grey, tips: grey, kind: 'plain' },
  ];
  return coats.map((coat) => ({ ...coat, eye: near(look, 62, 0.84), pink, line: coat.base === dark ? lerpColor(ink, pale, 0.45) : line, shade: withAlpha(ink, 0.2) }));
}

// ── Cloth ─────────

const PRINTS = 16;
/** Fills an area with one of sixteen patterns. Clip to the shape first. The repeat never gets smaller than some pixels. */
function print(pen: Pen, kind: number, [x0, y0, x1, y1]: Area, one: string, two: string, size: number) {
  const { ctx } = pen;
  const s = Math.max(size, 5 / pen.pixel);
  pen.flat(one, x0, y0, x1 - x0, y1 - y0);
  const [i0, i1, j0, j1] = [Math.floor(x0 / s) - 1, Math.ceil(x1 / s) + 1, Math.floor(y0 / s) - 1, Math.ceil(y1 / s) + 1];
  const each = (step: number, draw: (x: number, y: number, i: number, j: number) => void) => {
    for (let j = Math.floor(j0 / step); j * step <= j1; j++) for (let i = Math.floor(i0 / step); i * step <= i1; i++) draw((i + (wrap(j, 2) ? 0.5 : 0)) * s * step, j * s * step, i, j);
  };
  const shape = (points: readonly Dot[]) => {
    ctx.moveTo(...points[0]);
    for (const point of points.slice(1)) ctx.lineTo(...point);
    ctx.closePath();
  };
  const k = wrap(kind, PRINTS);
  if (k === 8 || k === 9 || k === 5) {
    // Rings, scales and zigzags are lines
    if (k === 5) for (let j = j0; j <= j1; j++) pen.stroke(two, s * 0.36, (c) => {
      for (let i = i0; i <= i1; i++) c.lineTo(i * s * 0.5 + (x0 + x1) / 4, j * s + (wrap(i, 2) ? s * 0.42 : 0));
    });
    else if (k === 8) each(1.25, (x, y) => pen.arc(two, s * 0.17, x, y, s * 0.36, 0, TAU));
    else for (let j = j0; j * 0.5 <= j1; j++) for (let i = i0; i <= i1; i++) {
      const [x, y] = [(i + (wrap(j, 2) ? 0.5 : 0)) * s, j * s * 0.5];
      pen.disc(wrap(j, 2) ? two : lerpColor(one, two, 0.3), x, y, s * 0.5);
      pen.arc(one, s * 0.09, x, y, s * 0.48, 0, Math.PI);
    }
    return;
  }
  if (k === 6 || k === 13) {
    const soft = withAlpha(two, 0.5);
    for (let i = i0; i <= i1; i++) pen.flat(soft, i * s, y0, s * 0.5, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(soft, x0, j * s, x1 - x0, s * 0.5);
    if (k === 13) {
      for (let i = i0; i <= i1; i++) pen.flat(two, (i + 0.7) * s, y0, s * 0.1, y1 - y0);
      for (let j = j0; j <= j1; j++) pen.flat(two, x0, (j + 0.7) * s, x1 - x0, s * 0.1);
    }
    return;
  }
  ctx.fillStyle = two;
  ctx.beginPath();
  if (k === 0) for (let i = i0; i <= i1; i++) ctx.rect(i * s, y0, s * 0.5, y1 - y0);
  if (k === 1) for (let j = j0; j <= j1; j++) ctx.rect(x0, j * s, x1 - x0, s * 0.5);
  if (k === 2) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (wrap(i + j, 2)) ctx.rect(i * s, j * s, s, s);
  if (k === 3) each(0.9, (x, y) => {
    ctx.moveTo(x + s * 0.27, y);
    ctx.arc(x, y, s * 0.27, 0, TAU);
  });
  if (k === 4) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) shape([[(i + 0.5) * s, j * s * 1.6], [(i + 1) * s, (j + 0.5) * s * 1.6], [(i + 0.5) * s, (j + 1) * s * 1.6], [i * s, (j + 0.5) * s * 1.6]]);
  if (k === 7) each(1.4, (x, y) => shape(Array.from({ length: 8 }, (_, n): Dot => polar(s * (n % 2 ? 0.2 : 0.56), (n / 8) * TAU, x, y))));
  if (k === 10) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) shape([[(i + 0.5) * s, j * s], [(i + 1) * s, (j + 1) * s], [i * s, (j + 1) * s]]);
  if (k === 11) each(1.35, (x, y) => {
    for (let n = 0; n < 5; n++) {
      const [a, b] = polar(s * 0.28, n * 1.257 - 1.57, x, y);
      ctx.moveTo(a + s * 0.2, b);
      ctx.arc(a, b, s * 0.2, 0, TAU);
    }
  });
  if (k === 12) for (let i = i0 - (j1 - j0); i <= i1; i++) shape([[i * s, y1], [(i + 0.5) * s, y1], [(i + 0.5) * s + y1 - y0, y0], [i * s + y1 - y0, y0]]);
  if (k === 14) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    if (wrap(i + j, 2)) for (const t of [0.08, 0.42, 0.76]) ctx.rect((i + t) * s, (j + 0.06) * s, s * 0.18, s * 0.88);
    else for (const t of [0.08, 0.42, 0.76]) ctx.rect((i + 0.06) * s, (j + t) * s, s * 0.88, s * 0.18);
  }
  if (k === 15) each(1.1, (x, y, i) => {
    const turn = wrap(i, 2) ? 0.7 : -0.7;
    ctx.moveTo(...polar(s * 0.5, turn - 1.57, x, y));
    ctx.quadraticCurveTo(...polar(s * 0.36, turn, x, y), ...polar(s * 0.5, turn + 1.57, x, y));
    ctx.quadraticCurveTo(...polar(s * 0.36, turn + Math.PI, x, y), ...polar(s * 0.5, turn - 1.57, x, y));
  });
  ctx.fill();
  if (k === 11) each(1.35, (x, y) => pen.disc(one, x, y, s * 0.13));
}

// ── Boats. The water line is y = 0, a boat is about two units long and looks to the right. ─────────

interface Paint {
  hull: string;
  band: string;
  deck: string;
  roof: string;
  quilt: string;
  patch: string;
  kind: number;
  glass: string;
  lamp: string;
  wood: string;
  line: string;
  pale: string;
}
type Doze = 'shut' | 'half' | 'sing' | 'beg';

/** Two portholes and a mouth */
function drawFace(pen: Pen, { glass, line, hull, lamp }: Paint, x: number, y: number, r: number, doze: Doze) {
  const lip = distinct(hull, [line, pen.look.pale], 90);
  for (const s of [-1, 1]) {
    const cx = x + s * r * 1.35;
    pen.ball(lamp, cx, y, r * 1.02);
    pen.disc(glass, cx, y, r * 0.78);
    if (doze === 'half' || doze === 'beg') {
      pen.disc(line, cx + r * 0.14, y + r * 0.12, r * 0.36, r * 0.42);
      pen.disc(pen.look.pale, cx, y - r * 0.02, r * 0.13);
      pen.form(hull, (c) => {
        c.arc(cx, y, r * 0.86, Math.PI * (doze === 'beg' ? 1.2 : 1), TAU - (doze === 'beg' ? 0.2 * Math.PI : 0));
        c.closePath();
      }, 0);
    } else {
      pen.disc(hull, cx, y, r * 0.8);
      pen.arc(lip, r * 0.22, cx, y - r * 0.2, r * 0.52, 0.15, Math.PI - 0.15);
    }
  }
  const my = y + r * 1.2;
  if (doze === 'sing') pen.ball(line, x, my + r * 0.2, r * 0.36, r * 0.48);
  else if (doze === 'beg') pen.arc(lip, r * 0.22, x, my + r * 0.5, r * 0.4, Math.PI * 1.15, Math.PI * 1.85);
  else pen.arc(lip, r * 0.22, x, my - r * 0.2, r * 0.46, 0.25, Math.PI - 0.25);
  for (const s of [-1, 1]) pen.disc(withAlpha(near(pen.look, 8, 0.6), 0.6), x + s * r * 2.3, my - r * 0.05, r * 0.42, r * 0.3);
}

/** A round hull between two ends; `sheer` lifts the bow */
function drawHull(pen: Pen, paint: Paint, half: number, high: number, sheer: number) {
  const trace = (c: Ctx) => {
    c.moveTo(-half, -high * 0.92);
    c.quadraticCurveTo(0, -high * 0.72, half * 1.04, -high - sheer);
    c.bezierCurveTo(half * 1.02, -high * 0.2, half * 0.86, 0.3, half * 0.5, 0.34);
    c.lineTo(-half * 0.66, 0.34);
    c.bezierCurveTo(-half * 0.98, 0.3, -half * 1.05, -high * 0.3, -half, -high * 0.92);
    c.closePath();
  };
  pen.form(paint.hull, trace);
  pen.clip(trace, () => {
    pen.curve(paint.band, 0.08, [[-half * 1.1, -high * 0.8], [0, -high * 0.66], [half * 1.1, -high * 0.9 - sheer]]);
    pen.facet(lerpColor(paint.hull, paint.line, 0.28), [-half * 1.1, -0.04], [half * 1.1, -0.04], [half * 1.1, 0.4], [-half * 1.1, 0.4]);
  });
}

/** A quilt over a deck, its edge hangs in scallops */
function drawQuilt(pen: Pen, { quilt, patch, kind }: Paint, x0: number, x1: number, y: number, drop: number, hump = 0.1) {
  const trace = (c: Ctx) => {
    c.moveTo(x0, y);
    c.bezierCurveTo(mix(x0, x1, 0.2), y - hump * 1.5, mix(x0, x1, 0.8), y - hump * 1.5, x1, y);
    c.lineTo(x1 + 0.02, y + drop);
    const n = Math.max(3, Math.round((x1 - x0) / 0.17));
    for (let i = 0; i < n; i++) c.quadraticCurveTo(mix(x1, x0, (i + 0.5) / n), y + drop + 0.075, mix(x1, x0, (i + 1) / n), y + drop);
    c.closePath();
  };
  pen.form(quilt, trace);
  pen.clip(trace, () => print(pen, kind, [x0 - 0.02, y - hump * 2, x1 + 0.04, y + drop + 0.1], quilt, patch, 0.13));
  pen.stroke(deep(pen.look, quilt, 0.7), 0.026, trace);
}

function drawNightcap(pen: Pen, color: string, ball: string, x: number, y: number, w: number) {
  pen.at(x, y, w, (p) => {
    p.form(color, (c) => {
      c.moveTo(-0.62, 0);
      c.quadraticCurveTo(-0.4, -1, 0.2, -1.1);
      c.quadraticCurveTo(0.9, -1.1, 1.05, -0.4);
      c.quadraticCurveTo(0.76, -0.72, 0.62, 0);
      c.closePath();
    });
    for (const [x, y] of [[-0.24, -0.42], [0.24, -0.78], [0.3, -0.3], [0.68, -0.82]]) p.disc(ball, x, y, 0.11);
    p.box(deep(p.look, color, 0.24), -0.7, -0.14, 1.4, 0.26, 0.12);
    p.ball(ball, 1.06, -0.32, 0.18);
  }, 0, false, 0.12);
}

const lantern = (pen: Pen, { lamp, line }: Paint, x: number, y: number, r = 0.06) => {
  for (const by of [3.4, 2.3]) pen.disc(withAlpha(lamp, 0.2), x, y, r * by);
  pen.box(lamp, x - r, y - r * 1.2, r * 2, r * 2.4, r * 0.6);
  pen.box(line, x - r * 0.8, y - r * 1.7, r * 1.6, r * 0.6, r * 0.2, 0);
};
const chimney = (pen: Pen, { band, hull, pale }: Paint, x: number, y: number, w: number, h: number, cap: string) => {
  pen.box(band, x - w / 2, y - h, w, h, 0.02);
  pen.flat(pale, x - w / 2 + 0.012, y - h * 0.62, w - 0.024, h * 0.24);
  drawNightcap(pen, cap, distinct(cap, [pale, hull], 80), x, y - h, w * 0.86);
};
const cabin = (pen: Pen, { deck, roof, glass, line }: Paint, x: number, y: number, w: number, h: number, count: number) => {
  pen.box(deck, x, y - h, w, h, 0.04);
  pen.box(roof, x - 0.05, y - h - 0.06, w + 0.1, 0.09, 0.04);
  for (let i = 0; i < count; i++) {
    const wx = x + ((i + 0.5) / count) * w;
    pen.box(glass, wx - 0.055, y - h * 0.74, 0.11, 0.14, 0.03, 0.018);
    pen.line(line, 0.012, [wx, y - h * 0.74], [wx, y - h * 0.74 + 0.14]);
  }
};

type Boat = (pen: Pen, paint: Paint, doze: Doze) => void;
/** Thirteen kinds */
const BOATS: readonly Boat[] = [
  // A tug that sings
  (pen, paint) => {
    chimney(pen, paint, -0.12, -0.62, 0.22, 0.4, paint.quilt);
    cabin(pen, paint, 0.06, -0.42, 0.42, 0.42, 2);
    drawHull(pen, paint, 0.82, 0.42, 0.12);
    for (let i = 0; i < 6; i++) pen.ball(paint.line, -0.6 + i * 0.27, -0.02, 0.085, 0.1);
    lantern(pen, paint, 0.27, -0.98);
    drawFace(pen, paint, 0.36, -0.24, 0.09, 'sing');
  },
  // A ferry that wants one more story
  (pen, paint) => {
    cabin(pen, paint, -0.74, -0.78, 1.14, 0.28, 5);
    cabin(pen, paint, -0.92, -0.46, 1.6, 0.32, 7);
    chimney(pen, paint, -0.4, -1.08, 0.2, 0.26, paint.quilt);
    drawHull(pen, paint, 1.1, 0.48, 0.06);
    lantern(pen, paint, 0.72, -0.72);
    drawFace(pen, paint, 0.6, -0.27, 0.11, 'beg');
  },
  // Three small ones under one sail
  (pen, paint) => {
    for (const [i, x] of [-0.72, 0, 0.72].entries()) {
      const own: Paint = { ...paint, hull: [paint.hull, paint.band, paint.roof][i] };
      pen.at(x, -0.08, 0.66, (p) => {
        drawHull(p, own, 0.62, 0.36, 0.12);
        drawFace(p, own, 0.14, -0.17, 0.09, 'shut');
      }, (i - 1) * 0.05);
    }
    drawQuilt(pen, paint, -1.1, 1.04, -0.38, 0.1, 0.15);
    pen.line(paint.wood, 0.04, [-0.36, -0.5], [-0.36, -0.86]);
    pen.poly(paint.pale, [[-0.34, -0.86], [-0.02, -0.7], [-0.34, -0.62]]);
  },
  // A sailing boat with its sail pulled up like a blanket
  (pen, paint, doze) => {
    pen.line(paint.line, 0.07, [-0.06, -0.3], [-0.06, -1.36]);
    pen.line(paint.wood, 0.045, [-0.06, -0.3], [-0.06, -1.36]);
    const sail = (c: Ctx) => {
      c.moveTo(0.0, -1.3);
      c.quadraticCurveTo(0.5, -0.9, 0.66, -0.5);
      c.lineTo(0.0, -0.44);
      c.closePath();
    };
    pen.form(paint.pale, sail);
    pen.clip(sail, () => print(pen, 1, [0, -1.4, 0.8, -0.4], paint.pale, paint.quilt, 0.3));
    pen.stroke(paint.line, 0.026, sail);
    pen.form(paint.roof, (c) => {
      c.moveTo(-0.12, -1.24);
      c.quadraticCurveTo(-0.4, -0.86, -0.6, -0.48);
      c.lineTo(-0.12, -0.46);
      c.closePath();
    });
    drawHull(pen, paint, 0.86, 0.38, 0.1);
    drawQuilt(pen, paint, -0.7, 0.16, -0.36, 0.13);
    drawFace(pen, paint, 0.44, -0.2, 0.085, doze);
  },
  // A steamer with two funnels
  (pen, paint, doze) => {
    chimney(pen, paint, -0.38, -0.7, 0.2, 0.42, paint.quilt);
    chimney(pen, paint, 0.02, -0.7, 0.2, 0.42, paint.roof);
    cabin(pen, paint, -0.72, -0.42, 1.12, 0.32, 5);
    drawHull(pen, paint, 1.08, 0.46, 0.14);
    drawFace(pen, paint, 0.62, -0.26, 0.105, doze);
    for (const x of [-0.7, -0.4, -0.1]) pen.ball(paint.glass, x, -0.2, 0.06);
  },
  // A house boat with a garden
  (pen, paint, doze) => {
    pen.box(paint.deck, -0.66, -0.86, 1.06, 0.48, 0.02);
    pen.poly(paint.roof, [[-0.8, -0.84], [-0.56, -1.16], [0.3, -1.16], [0.54, -0.84]]);
    pen.box(paint.band, -0.42, -1.3, 0.14, 0.22, 0.01);
    for (const x of [-0.52, 0.12]) {
      pen.box(paint.lamp, x, -0.76, 0.2, 0.2, 0.02);
      pen.line(paint.line, 0.018, [x + 0.1, -0.76], [x + 0.1, -0.56]);
    }
    pen.box(paint.quilt, -0.2, -0.78, 0.2, 0.4, [0.1, 0.1, 0, 0]);
    drawHull(pen, paint, 1.0, 0.38, 0.02);
    for (const x of [0.56, 0.72, 0.86]) {
      pen.line(near(pen.look, 130, 0.45), 0.024, [x, -0.38], [x, -0.54]);
      pen.ball(paint.quilt, x, -0.57, 0.05);
    }
    drawFace(pen, paint, 0.5, -0.2, 0.085, doze);
  },
  // A submarine with a nightcap
  (pen, paint) => {
    pen.poly(paint.band, [[-0.9, -0.12], [-1.18, -0.42], [-1.18, 0.16]]);
    pen.box(paint.roof, -0.24, -0.76, 0.42, 0.4, [0.1, 0.1, 0, 0]);
    pen.line(paint.line, 0.075, [0.06, -0.74], [0.06, -1.0], [0.2, -1.0]);
    pen.line(paint.band, 0.045, [0.06, -0.74], [0.06, -1.0], [0.2, -1.0]);
    drawNightcap(pen, paint.quilt, paint.pale, -0.1, -0.76, 0.2);
    pen.ball(paint.hull, 0, -0.1, 1.04, 0.38);
    for (const x of [-0.6, -0.28]) pen.ball(paint.glass, x, -0.16, 0.08);
    drawFace(pen, paint, 0.5, -0.18, 0.11, 'shut');
  },
  // A fishing boat, its nets hung up to dry
  (pen, paint, doze) => {
    pen.line(paint.line, 0.06, [-0.5, -0.4], [-0.5, -1.2], [0.04, -0.86]);
    pen.line(paint.wood, 0.036, [-0.5, -0.4], [-0.5, -1.2], [0.04, -0.86]);
    pen.clip((c) => {
      c.moveTo(-0.5, -1.16);
      c.lineTo(0.02, -0.86);
      c.quadraticCurveTo(-0.2, -0.44, -0.5, -0.44);
    }, () => {
      for (let k = -6; k < 10; k++) {
        pen.line(paint.pale, 0.016, [-0.7 + k * 0.1, -1.3], [-0.1 + k * 0.1, -0.4]);
        pen.line(paint.pale, 0.016, [-0.1 + k * 0.1, -1.3], [-0.7 + k * 0.1, -0.4]);
      }
    });
    cabin(pen, paint, 0.1, -0.42, 0.4, 0.4, 2);
    drawHull(pen, paint, 0.94, 0.44, 0.14);
    drawQuilt(pen, paint, -0.82, -0.04, -0.4, 0.14);
    lantern(pen, paint, 0.3, -0.98);
    drawFace(pen, paint, 0.48, -0.24, 0.095, doze);
  },
  // A barge with straw to sleep on
  (pen, paint) => {
    for (const [x, y] of [[-0.7, -0.38], [-0.3, -0.38], [0.1, -0.38], [-0.5, -0.62], [-0.1, -0.62]]) {
      pen.box(paint.lamp, x - 0.19, y - 0.24, 0.38, 0.25, 0.05);
      for (const d of [-0.08, 0.08]) pen.line(paint.wood, 0.024, [x + d, y - 0.24], [x + d, y]);
    }
    drawHull(pen, paint, 1.1, 0.36, 0.04);
    pen.at(-0.3, -0.86, 0.4, (p) => POSES.sleep(p, furList(pen.look, paint.line)[wrap(paint.kind, 8)]), 0, false, 0.036);
    drawFace(pen, paint, 0.66, -0.18, 0.085, 'shut');
  },
  // A paddle steamer
  (pen, paint, doze) => {
    cabin(pen, paint, -0.6, -0.68, 0.9, 0.24, 4);
    cabin(pen, paint, -0.8, -0.4, 1.24, 0.28, 5);
    for (const x of [-0.42, -0.2]) chimney(pen, paint, x, -0.96, 0.13, 0.34, x < -0.3 ? paint.quilt : paint.band);
    drawHull(pen, paint, 1.0, 0.42, 0.04);
    pen.ball(paint.roof, -0.36, -0.12, 0.36);
    for (let k = 0; k < 8; k++) pen.line(paint.pale, 0.035, polar(0.08, k * 0.785, -0.36, -0.12), polar(0.31, k * 0.785, -0.36, -0.12));
    pen.ball(paint.lamp, -0.36, -0.12, 0.08);
    drawFace(pen, paint, 0.52, -0.22, 0.09, doze);
  },
  // A long narrow boat with a high prow
  (pen, paint) => {
    pen.form(paint.hull, (c) => {
      c.moveTo(-1.16, -0.66);
      c.quadraticCurveTo(-0.96, -0.2, -0.4, -0.22);
      c.lineTo(0.5, -0.22);
      c.quadraticCurveTo(0.92, -0.24, 1.0, -0.96);
      c.quadraticCurveTo(1.24, -0.9, 1.16, -0.6);
      c.quadraticCurveTo(1.04, 0.3, 0.4, 0.32);
      c.lineTo(-0.5, 0.32);
      c.quadraticCurveTo(-1.1, 0.2, -1.16, -0.66);
      c.closePath();
    });
    drawQuilt(pen, paint, -0.8, 0.34, -0.22, 0.12, 0.16);
    lantern(pen, paint, -1.12, -0.8, 0.055);
    drawFace(pen, paint, 0.66, -0.06, 0.08, 'shut');
  },
  // A toy boat between the large ones
  (pen, paint, doze) => {
    pen.line(paint.wood, 0.05, [0, -0.3], [0, -0.92]);
    pen.poly(paint.quilt, [[0.02, -0.92], [0.36, -0.78], [0.02, -0.64]]);
    cabin(pen, paint, -0.34, -0.34, 0.3, 0.26, 1);
    drawHull(pen, paint, 0.68, 0.36, 0.1);
    drawFace(pen, paint, 0.2, -0.17, 0.1, doze);
  },
];

/** Overlapping fans, the front ones over the back ones */
function drawScallops(pen: Pen, x0: number, x1: number, y: number, r: number, shift: number, tones: readonly [string, string, string], moon: (x: number) => boolean, glint: string) {
  const { ctx } = pen;
  const spots: number[] = [];
  for (let i = Math.floor((x0 - shift) / (r * 2)) - 1; i * r * 2 + shift < x1 + r; i++) spots.push(i * r * 2 + shift);
  const paint = (color: string, scale: number, which: (x: number) => boolean) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const x of spots) if (which(x)) {
      ctx.moveTo(x + r * scale, y);
      ctx.arc(x, y, r * scale, 0, TAU);
    }
    ctx.fill();
  };
  const all = () => true;
  const dark = (x: number) => !moon(x);
  paint(tones[0], 1.08, all);
  paint(tones[1], 0.98, all);
  paint(tones[2], 0.78, all);
  paint(tones[1], 0.6, all);
  paint(tones[2], 0.4, dark);
  paint(glint, 0.98, moon);
  paint(tones[1], 0.86, moon);
  paint(lerpColor(tones[2], glint, 0.4), 0.62, moon);
  paint(tones[2], 0.4, moon);
}

type Extra = 'none' | 'story' | 'anchor' | 'child' | 'song' | 'lamp';

// scheme-mode: semantic — bg sets how deep the night is, foregrounds for boats, quilts and the moon path
export const boatLullabyHarbour: PatternGenerator = {
  name: 'boat-lullaby-harbour',
  displayName: 'Boat Lullaby Harbour',
  description:
    'In the harbour the boats are put to bed. A tug sings, a ferry begs for one more story, three small boats lie in a row under one sail, a lighthouse turns its lamp down, a captain tucks in the anchor, funnels wear nightcaps, and the sea breathes slowly in scallops.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boatSize = getParam(options, paramDefs, 'boatSize');
    const lullaby = getParam(options, paramDefs, 'lullaby');
    const waves = getParam(options, paramDefs, 'waves');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstBoat, firstHue, moonAt] = rolls(forkRand(rand), 5);
    const berthAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.285, 60);

    const colors = single ? [toned(look, look.brights[0], 0.6), toned(look, look.brights[0], 0.78)] : look.brights.map((color) => toned(look, color, 0.54));
    const line = lerpColor(ink, colors[0], 0.05);
    const sea = (level: number) => (single ? toned(look, colors[0], level) : near(look, 214, level));
    const dim = night ? 0.18 : 0.3;
    const gold = single ? pale : near(look, 46, 0.76);
    const shimmer = lerpColor(gold, sea(0.5), 0.3);
    const wood = single ? toned(look, colors[0], 0.5) : near(look, 28, 0.44);
    const paintOf = (n: number): Paint => {
      const hull = colors[wrap(n, colors.length)];
      const other = (k: number) => distinct(hull, [colors[wrap(n + k, colors.length)], colors[wrap(n + k + 1, colors.length)], pale], 80);
      return { hull, band: distinct(hull, [lerpColor(pale, hull, 0.1), ink], 80), deck: lerpColor(pale, hull, 0.14), roof: other(1), quilt: other(2), patch: distinct(other(2), [pale, gold, ink], 90), kind: n * 5 + 3, glass: sea(night ? 0.3 : 0.4), lamp: gold, wood, line, pale };
    };
    const down = 0.98;
    const step = 2.5;
    const r = 0.25 + waves * 0.15;
    const offY = (slideY - 0.5) * down;
    const moonX = (moonAt - 0.5) * 2;
    pen.flat(sea(dim), -halfX, -halfY, halfX * 2, halfY * 2);

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + 1.7; row++) {
      const base = offY + row * down;
      const slide = (slideX * 5 + row * 0.42) * step;
      const breath = Math.sin(row * 1.7 + slideX * 6);
      const level = dim + 0.07 * (0.5 + breath * 0.5);
      const tones = [lerpColor(sea(level), ink, 0.35), sea(level + 0.12), sea(level)] as const;
      const half = 0.5 + 0.16 * Math.abs(wrap(row, 6) - 3) * 1.6;
      const lit = (x: number) => Math.abs(x - moonX - Math.round((x - moonX) / 6) * 6) < half;
      // The water behind the boats of this row
      drawScallops(pen, -halfX, halfX, base - 0.34, r, slide * 0.7 + r, tones, lit, shimmer);
      drawScallops(pen, -halfX, halfX, base - 0.12, r, slide * 0.7, tones, lit, shimmer);

      for (let i = Math.floor((-halfX - slide) / step) - 1; i * step + slide < halfX + step; i++) {
        const own = berthAt(row, i);
        const [dx, dy, tilt, turn, doze, there, hue] = rolls(own, 7);
        const crew = wearOf(look, own, tones[1], colors.map((color) => light(look, color, 0.14)));
        const x = slide + (i + 0.5) * step + (dx - 0.5) * 0.3;
        if (Math.abs(x) > halfX + 1.7 || base - 1.9 > halfY) continue;
        const n = i * 4 + row * 7 + Math.floor(firstBoat * 13);
        const kind = wrap(n, 14);
        const paint = paintOf(n + Math.floor(firstHue * 7 + hue * 2));
        const y = base + (dy - 0.5) * 0.08;
        const mirror = turn < 0.45;
        const awake = there < lullaby + 0.08;
        const mood: Doze = doze < 0.62 ? 'shut' : 'half';
        const size = 0.92 * boatSize;
        const person = (px: number, py: number, s: number, pose: Pose, more: Partial<Wear> = {}, extra?: Extras, flip = false) => pen.at(px, py, s, (p) => drawPerson(p, { ...crew, ...more }, pose, extra), 0, flip, 0.032);
        const capHat: Partial<Wear> = { hat: 'cap', hatColor: distinct(crew.hair, [pale, gold], 60) };

        if (kind === 13) {
          // The lighthouse turns its lamp down
          pen.at(x, y + 0.1, size, (p) => {
            p.blob(lerpColor(wood, ink, 0.3), [[-0.8, 0.2], [-0.62, -0.14], [-0.2, -0.26], [0.3, -0.24], [0.66, -0.1], [0.84, 0.2]]);
            for (const s of [1.05, 0.74, 0.48]) p.disc(withAlpha(gold, 0.15), 0, -1.42, s * (awake ? 0.72 : 1));
            const tower = (c: Ctx) => {
              c.moveTo(-0.32, -0.14);
              c.lineTo(-0.2, -1.22);
              c.lineTo(0.2, -1.22);
              c.lineTo(0.32, -0.14);
              c.closePath();
            };
            p.form(paint.pale, tower);
            p.clip(tower, () => {
              for (const ty of [-0.34, -1.06]) p.flat(paint.hull, -0.5, ty - 0.1, 1, 0.24);
            });
            p.stroke(line, 0.026, tower);
            p.box(line, -0.28, -1.28, 0.56, 0.08, 0.03);
            p.box(awake ? lerpColor(gold, wood, 0.3) : gold, -0.15, -1.54, 0.3, 0.26, 0.02);
            p.facet(withAlpha(ink, 0.4), [-0.15, -1.54], [0.15, -1.54], [0.15, -1.4], [-0.15, -1.4]);
            drawNightcap(p, paint.quilt, paint.pale, 0, -1.54, 0.27);
            drawFace(p, { ...paint, hull: paint.pale }, 0, -0.78, 0.085, 'half');
          }, 0, mirror, 0.028);
          if (awake) person(x + (mirror ? 0.62 : -0.62), y - 0.04, 0.6, { ...STAND, hands: [[0.12, -0.5], [0.27, -0.8]], mood: 'smile' }, { ...capHat, style: 6, old: true }, { held: [null, (h) => lantern(h, paint, 0, 0.1, 0.06)] }, mirror);
        } else {
          const extra: Extra = kind === 1 ? 'story' : kind === 0 ? 'song' : kind === 4 || kind === 7 ? 'child' : kind === 9 || kind === 12 ? 'anchor' : 'none';
          const boat = BOATS[Math.min(kind, 12) === 12 ? 11 : kind];
          pen.at(x, y, size, (p) => boat(p, paint, mood), (tilt - 0.5) * (0.06 + waves * 0.16), mirror, 0.028);
          const way = mirror ? -1 : 1;
          if (extra === 'song') {
            for (const [k, [a, b]] of [[0.7, -0.62], [0.96, -0.9], [0.68, -1.12]].entries()) if (k / 3 < lullaby) {
              // Notes of the lullaby
              const [nx, ny] = [x + way * a * size, y + b * size];
              pen.line(gold, 0.028, [nx + 0.05, ny], [nx + 0.05, ny - 0.19], [nx + 0.15, ny - 0.14]);
              pen.ball(gold, nx, ny, 0.055, 0.042, -0.3, 0.016);
            }
          } else if (extra === 'story' && awake) {
            // One more story, read from a dinghy
            const bx = x + way * 1.42 * size;
            pen.at(bx, y + 0.1, 0.5, (p) => {
              p.at(0.02, -0.26, 1.25, (q) => drawPerson(q, { ...crew, old: true, hair: distinct(crew.skin, [lerpColor(ink, pale, 0.86), ink], 40), glasses: gold }, { ...LOW, hands: [[0.2, -0.24], [0.24, -0.26]], mood: 'smile', nod: 0.1 }, { held: [null, (h) => {
                h.poly(paint.quilt, [[-0.04, -0.02], [0.02, 0.02], [0.14, -0.08], [0.1, -0.2], [0.02, -0.12], [-0.08, -0.16]]);
                h.facet(pale, [0.02, 0], [0.12, -0.08], [0.09, -0.18], [0.02, -0.11]);
              }] }), 0, false, 0.04);
              drawHull(p, { ...paint, hull: paint.roof }, 0.7, 0.3, 0.06);
            }, 0, !mirror, 0.05);
          } else if (extra === 'child' && awake) {
            person(x - way * 0.02, y - 0.38 * size, 0.42, { ...LOW, hands: [[0.12, -0.3], [0.18, -0.24]], mood: 'sleep', nod: 0.2 }, { child: true }, undefined, mirror);
          } else if (extra === 'anchor' && awake) {
            // The anchor has a bed of its own
            const bx = x - way * 1.22;
            pen.at(bx, y + 0.02, 0.9, (p) => {
              p.box(wood, -0.52, -0.12, 1.02, 0.2, 0.03);
              for (const s of [-0.4, 0.38]) p.ball(paint.band, s, 0.08, 0.1);
              p.box(wood, -0.52, -0.5, 0.07, 0.5, 0.02);
              p.ball(pale, -0.32, -0.2, 0.16, 0.09);
              p.stroke(line, 0.05, (c) => c.arc(-0.32, -0.32, 0.06, 0, TAU));
              p.line(line, 0.07, [-0.26, -0.29], [0.2, -0.2]);
              p.line(line, 0.05, [-0.2, -0.42], [-0.12, -0.18]);
              drawQuilt(p, paint, -0.12, 0.44, -0.16, 0.14, 0.12);
            }, 0, mirror, 0.03);
            person(bx + way * 0.36, y - 0.02, 0.62, { hip: [-0.06, -0.44], neck: [0.1, -0.72], hands: [[0.28, -0.46], [0.34, -0.42]], feet: [[-0.12, 0], [0.08, 0]], nod: 0.2, mood: 'shut' }, { ...capHat, style: 6 }, undefined, !mirror);
          }
        }
      }
      // And the water in front of them
      drawScallops(pen, -halfX, halfX, base + 0.27, r, slide * 0.7 + r, tones, lit, shimmer);
    }
    ctx.restore();
  },
};
