import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'roomSize', label: 'Room Size', min: 0.85, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'weather', label: 'Weather', min: 0.5, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'residents', label: 'Residents', min: 0.25, max: 1, step: 0.05, defaultValue: 0.95 },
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
const WALK = { hip: [0, -0.46], neck: [0.04, -0.77], feet: [[-0.2, -0.03], [0.17, 0]] } as const;
/** On a seat 0.24 high */
const SEATED = { hip: [-0.08, -0.27], neck: [-0.05, -0.59], feet: [[0.13, 0], [0.19, 0]] } as const;
const KNEEL = { hip: [-0.08, -0.24], neck: [0.02, -0.55], feet: [[-0.26, 0], [0.12, 0]] } as const;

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
  sit(pen: Pen, fur: Fur, mood: CatMood, push = false) {
    furLimb(pen, fur, [[0.22, -0.08], [0.5, -0.03], [0.68, -0.14], [0.6, -0.3]], [0.06, 0.06, 0.055, 0.03], true);
    pelt(pen, fur, [[0, -0.74], [0.18, -0.64], [0.28, -0.4], [0.35, -0.12], [0.26, 0], [-0.26, 0], [-0.35, -0.12], [-0.28, -0.4], [-0.18, -0.64]], [-0.36, -0.76, 0.36, 0.02], false, () => {
      if (fur.belly !== fur.base) pen.disc(fur.belly, 0, -0.42, 0.13, 0.24);
    });
    for (const s of [-1, 1]) {
      pen.curve(fur.line, 0.012, [[s * 0.2, -0.27], [s * 0.31, -0.18], [s * 0.3, -0.05]]);
      paw(pen, fur, s * 0.25, -0.035, 0.05);
    }
    if (push) {
      furLimb(pen, fur, [[0.06, -0.44], [0.07, -0.24], [0.06, -0.06]], [0.07, 0.056, 0.052]);
      paw(pen, fur, 0.05, -0.035);
      furLimb(pen, fur, [[-0.12, -0.56], [-0.34, -0.5], [-0.52, -0.6]], [0.075, 0.06, 0.055]);
      paw(pen, fur, -0.54, -0.61, 0.058, 3.4);
    } else for (const s of [-1, 1]) {
      furLimb(pen, fur, [[s * 0.09, -0.46], [s * 0.085, -0.24], [s * 0.075, -0.06]], [0.066, 0.056, 0.052]);
      paw(pen, fur, s * 0.07 - 0.01, -0.035);
    }
    headAt(pen, fur, push ? -0.03 : 0, -0.84, 0.215, mood, push ? -0.12 : 0, push ? [-0.9, 0.4] : [0, 0]);
  },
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

// ── Geometric tiles ─────────

/** A star of two squares when `n` is 8; its notches lie where the sides of the squares cross */
const starDots = (n: number, r: number, x = 0, y = 0, turn = 0): Dot[] => {
  const notch = n === 6 ? 0.577 : Math.cos(TAU / n) / Math.cos(Math.PI / n);
  return Array.from({ length: n * 2 }, (_, i) => polar(i % 2 ? r * notch : r, turn + (i / n) * Math.PI, x, y));
};
const ringDots = (n: number, r: number, x = 0, y = 0, turn = 0): Dot[] => Array.from({ length: n }, (_, i) => polar(r, turn + (i / n) * TAU, x, y));

// ── One room a day ─────────

type Day =
  | 'sun' | 'snow' | 'rain' | 'storm' | 'fog' | 'leaves' | 'stars' | 'hail' | 'lights' | 'heat' | 'blossom' | 'twister'
  | 'frost' | 'sunset' | 'puddle' | 'clouds' | 'kite' | 'drift' | 'dew' | 'shower' | 'lantern' | 'clean' | 'moon' | 'spring';
const DAYS: readonly Day[] = [
  'sun', 'snow', 'leaves', 'storm', 'blossom', 'stars', 'rain', 'heat', 'fog', 'lights', 'kite', 'drift',
  'sunset', 'puddle', 'frost', 'spring', 'twister', 'moon', 'clouds', 'shower', 'clean', 'hail', 'dew', 'lantern',
];

const cloudTrace = (x: number, y: number, s: number) => (c: Ctx) => {
  c.moveTo(x - 0.24 * s, y + 0.07 * s);
  c.arc(x - 0.17 * s, y, 0.085 * s, Math.PI * 0.6, Math.PI * 1.5);
  c.arc(x - 0.03 * s, y - 0.07 * s, 0.125 * s, Math.PI * 1.1, Math.PI * 1.85);
  c.arc(x + 0.15 * s, y - 0.01 * s, 0.1 * s, Math.PI * 1.45, Math.PI * 0.45);
  c.closePath();
};

// scheme-mode: semantic — bg sets the walls of the house, foregrounds for the weather, floors and clothes
export const calendarWeatherHouse: PatternGenerator = {
  name: 'calendar-weather-house',
  displayName: 'Calendar Weather House',
  description:
    'Every day has a room with its own weather. It snows in one, a man takes his umbrella from room to room, a cat moves always to the sun, two rooms quarrel over a rainbow, and at the end of the month they all clean up.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const roomSize = getParam(options, paramDefs, 'roomSize');
    const weather = getParam(options, paramDefs, 'weather');
    const residents = getParam(options, paramDefs, 'residents');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstDay, firstHue] = rolls(forkRand(rand), 4);
    const roomAt = forkPlaces(rand);
    const wallAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.262, 60);

    const colors = single ? [toned(look, look.brights[0], 0.4), toned(look, look.brights[0], 0.68)] : look.brights.map((color) => toned(look, color, 0.54));
    const tone = (hue: number, level: number) => (single ? toned(look, colors[0], level) : near(look, hue, level));
    const line = lerpColor(ink, colors[0], 0.06);
    const gold = single ? toned(look, colors[0], 0.84) : near(look, 45, 0.76);
    const house = night ? lerpColor(tone(24, 0.3), ink, 0.2) : lerpColor(pale, tone(36, 0.7), 0.16);
    const beam = night ? tone(28, 0.44) : tone(24, 0.44);
    const hue = (n: number) => colors[wrap(n + Math.floor(firstHue * 7), colors.length)];
    const water = tone(210, 0.42);
    const cloud = lerpColor(pale, tone(215, 0.6), 0.16);
    const grey = lerpColor(cloud, ink, 0.34);
    const leaf = tone(130, 0.46);
    const furs = furList(look, line);
    /** The air in each room */
    const air: Record<Day, string> = {
      sun: tone(200, 0.72), snow: tone(222, 0.46), rain: tone(214, 0.62), storm: tone(262, 0.27), fog: lerpColor(tone(200, 0.7), lerpColor(ink, pale, 0.7), 0.6), leaves: tone(44, 0.76),
      stars: tone(232, 0.2), hail: tone(190, 0.4), lights: tone(230, 0.17), heat: tone(18, 0.66), blossom: tone(340, 0.76), twister: tone(56, 0.6),
      frost: tone(196, 0.84), sunset: tone(8, 0.54), puddle: tone(182, 0.6), clouds: tone(212, 0.54), kite: tone(174, 0.7), drift: tone(208, 0.76),
      dew: tone(96, 0.76), shower: tone(50, 0.8), lantern: tone(282, 0.28), clean: lerpColor(pale, tone(40, 0.8), 0.3), moon: tone(214, 0.3), spring: tone(120, 0.8),
    };
    /** Snow on the floor is snow, elsewhere there are boards, grass and carpets */
    const ground: Record<Day, string> = {
      sun: tone(100, 0.5), snow: pale, rain: tone(28, 0.44), storm: tone(262, 0.42), fog: tone(120, 0.44), leaves: tone(20, 0.46),
      stars: tone(150, 0.32), hail: tone(24, 0.52), lights: cloud, heat: tone(40, 0.74), blossom: tone(120, 0.56), twister: tone(28, 0.46),
      frost: cloud, sunset: tone(268, 0.34), puddle: tone(80, 0.52), clouds: tone(214, 0.32), kite: tone(110, 0.5), drift: pale,
      dew: tone(130, 0.44), shower: tone(130, 0.5), lantern: tone(20, 0.4), clean: tone(28, 0.56), moon: tone(200, 0.46), spring: tone(130, 0.52),
    };

    const w = 0.96 * roomSize;
    const h = 0.96 * roomSize;
    const offX = (slideX - 0.5) * w;
    const offY = (slideY - 0.5) * h;
    pen.flat(house, -halfX, -halfY, halfX * 2, halfY * 2);
    const cols = [Math.floor((-halfX - offX) / w) - 2, Math.ceil((halfX - offX) / w) + 1];
    const rows = [Math.floor((-halfY - offY) / h) - 1, Math.ceil((halfY - offY) / h) + 1];
    const dayAt = (col: number, row: number): Day => DAYS[wrap(col + row * 7 + Math.floor(firstDay * 24), 24)];
    /** Does a rainbow stand on the wall to the right of this room? */
    const arched = (col: number, row: number) => wrap(col + row * 4, 13) === 5;
    const later: (() => void)[] = [];

    for (let row = rows[0]; row <= rows[1]; row++) for (let col = cols[0]; col <= cols[1]; col++) {
      const cx = offX + (col + 0.5) * w;
      const floor = offY + (row + 1) * h - 0.075 * roomSize;
      if (Math.abs(cx) > halfX + w * 1.2 || floor < -halfY - 0.3 || floor - h > halfY + 0.2) continue;
      const own = roomAt(row, col);
      const day = dayAt(col, row);
      const sky = air[day];
      const base = ground[day];
      const spots = rolls(own, 36);
      const odds = rolls(own, 12);
      const wear = wearOf(look, own, sky, colors);
      const wear2 = wearOf(look, own, sky, colors);
      const n = col * 3 + row * 5;
      const m = odds[0] < 0.5 ? -1 : 1;
      // Whoever lives beside a rainbow is busy with it
      const lives = odds[1] * 0.95 <= residents && !arched(col, row) && !arched(col - 1, row);
      // Each room is one unit wide and high, its floor is y = 0
      const size = 0.87 * roomSize;
      const [L, T] = [-0.5, -0.99];
      const inside = (c: Ctx) => c.roundRect(L, T, 1, 1.0, [0.12, 0.12, 0.02, 0.02]);
      pen.at(cx, floor, size, (p) => {
        p.form(sky, inside, 0.05, line);
        /** Many small things, evenly over the room */
        const fall = (count: number, draw: (x: number, y: number, k: number, roll: number) => void, low = -0.16) => {
          const real = Math.round(count * weather);
          for (let k = 0; k < Math.min(real, 34); k++) {
            const across = wrap(k * 0.7549 + spots[0], 1);
            draw(L + 0.06 + across * 0.88, mix(T + 0.1, low, wrap(k * 0.5698 + spots[1], 1)), k, spots[(k + 7) % 36]);
          }
        };
        const flake = (x: number, y: number, r: number, color = pale) => {
          for (let a = 0; a < 3; a++) p.line(color, r * 0.36, polar(r, a * 1.047 + 0.5, x, y), polar(-r, a * 1.047 + 0.5, x, y));
        };
        const sunAt = (x: number, y: number, r: number, color = gold) => {
          for (let a = 0; a < 12; a++) p.facet(color, polar(r * 1.55, a * 0.5236, x, y), polar(r * 1.08, a * 0.5236 + 0.2, x, y), polar(r * 1.08, a * 0.5236 - 0.2, x, y));
          p.ball(color, x, y, r, undefined, 0, 0.018);
        };
        const cloudAt = (x: number, y: number, s: number, color = cloud) => p.form(color, cloudTrace(x, y, s), 0.018);
        const hills = (color: string, y = -0.24) => p.blob(color, [[-0.7, 0.2], [-0.66, y + 0.06], [-0.26, y - 0.08], [0.1, y + 0.06], [0.42, y - 0.05], [0.7, y + 0.08], [0.7, 0.2]], 0);
        const drop = (x: number, y: number, s: number, color: string) => p.line(color, 0.026, [x + s * 0.3, y - s], [x, y]);
        const ground2 = () => p.flat(base, L, -0.12, 1, 0.13);
        p.clip(inside, () => {
          if (day === 'sun') {
            sunAt(0.2 * -m, -0.72, 0.13 * (0.8 + weather * 0.2));
            hills(light(look, base, 0.24));
          } else if (day === 'snow') fall(20, (x, y, k) => (k % 2 ? flake(x, y, 0.045) : p.disc(pale, x, y, 0.022)));
          else if (day === 'rain') {
            fall(24, (x, y) => drop(x, y, 0.1, water));
            cloudAt(-0.2, -0.86, 1.2, grey);
            cloudAt(0.24, -0.88, 1.1, cloud);
          } else if (day === 'storm') {
            cloudAt(-0.22, -0.84, 1.3, grey);
            cloudAt(0.22, -0.88, 1.2, lerpColor(grey, ink, 0.2));
            p.poly(gold, [[0.1 * m, -0.76], [-0.1 * m, -0.46], [0.03 * m, -0.47], [-0.08 * m, -0.16], [0.2 * m, -0.54], [0.06 * m, -0.53], [0.22 * m, -0.76]], 0.018);
            fall(9, (x, y) => drop(x, y, 0.08, lerpColor(sky, pale, 0.5)));
          } else if (day === 'fog') hills(deep(look, sky, 0.14), -0.3);
          else if (day === 'leaves') {
            p.limb(tone(22, 0.32), [[-0.42 * m, 0], [-0.36 * m, -0.44], [-0.42 * m, -0.8]], [0.06, 0.042, 0.03], 0.02);
            p.limb(tone(22, 0.32), [[-0.37 * m, -0.5], [-0.2 * m, -0.68], [-0.06 * m, -0.7]], [0.03, 0.022, 0.012], 0.018);
            fall(19, (x, y, k, roll) => p.at(x, y, 0.055, (q) => {
              q.poly([tone(12, 0.5), tone(26, 0.54), tone(350, 0.42)][k % 3], [[0, -1], [0.72, 0], [0, 1.1], [-0.72, 0]], 0);
              q.line(line, 0.14, [0, -0.5], [0, 1.3]);
            }, roll * 6));
          } else if (day === 'stars') {
            fall(20, (x, y, k) => (k % 3 ? p.disc(gold, x, y, 0.018) : p.poly(pale, starDots(4, 0.05, x, y, 0), 0)), -0.3);
            hills(deep(look, base, 0.2), -0.18);
          } else if (day === 'hail') {
            cloudAt(0, -0.86, 1.7, grey);
            fall(17, (x, y, k) => p.ball(pale, x, y, 0.03 + (k % 3) * 0.009, undefined, 0, 0.014), -0.1);
          } else if (day === 'lights') {
            for (const [k, color] of [tone(140, 0.62), tone(174, 0.6), tone(290, 0.52)].entries()) {
              const y = -0.62 + k * 0.13;
              p.blob(withAlpha(color, 0.85), [[-0.6, y - 0.18], [-0.3, y - 0.34], [0, y - 0.2], [0.3, y - 0.36], [0.6, y - 0.2], [0.6, y - 0.06], [0.3, y - 0.16], [0, y + 0.02], [-0.3, y - 0.13], [-0.6, y + 0.02]], 0);
            }
            p.facet(lerpColor(sky, pale, 0.5), [-0.5, -0.1], [-0.24, -0.4], [0.02, -0.1]);
            p.facet(lerpColor(sky, pale, 0.36), [-0.08, -0.1], [0.24, -0.34], [0.52, -0.1]);
          } else if (day === 'heat') {
            sunAt(0, -0.66, 0.2, tone(48, 0.84));
            hills(lerpColor(base, sky, 0.4), -0.16);
            const x = -0.34 * m;
            for (const [points, r] of [[[[x, 0], [x, -0.46]], 0.055], [[[x, -0.18], [x + 0.13, -0.2], [x + 0.13, -0.34]], 0.036], [[[x, -0.24], [x - 0.11, -0.26], [x - 0.11, -0.38]], 0.034]] as [Dot[], number][]) p.limb(leaf, points, [r, r, r], 0.02);
          } else if (day === 'blossom') {
            p.limb(tone(20, 0.32), [[-0.52 * m, -0.5], [-0.2 * m, -0.7], [0.2 * m, -0.78]], [0.045, 0.034, 0.016], 0.018);
            p.limb(tone(20, 0.32), [[-0.26 * m, -0.67], [-0.08 * m, -0.56], [0.1 * m, -0.58]], [0.026, 0.02, 0.012], 0.016);
            for (const [bx, by] of [[-0.36, -0.68], [-0.2, -0.79], [-0.04, -0.7], [0.12, -0.84], [0.22, -0.74], [0.1, -0.56], [-0.08, -0.5], [-0.24, -0.56]]) for (let a = 0; a < 5; a++) p.disc(a ? pale : lerpColor(pale, tone(340, 0.5), 0.3), ...polar(0.036, a * 1.257, bx * m, by), 0.034);
            fall(9, (x, y, _, roll) => p.disc(pale, x, y, 0.032, 0.018, roll * 6), -0.1);
          } else if (day === 'twister') {
            hills(deep(look, base, 0.1), -0.14);
            const swirl = deep(look, sky, 0.42);
            for (let k = 0; k < 8; k++) p.ball(k % 2 ? swirl : light(look, swirl, 0.3), -0.16 * m + Math.sin(k * 1.1) * 0.05, -0.1 - k * 0.1, 0.05 + k * 0.034, 0.05, 0, 0.012);
          } else if (day === 'frost') {
            for (let k = 0; k < 8; k++) p.poly(k % 2 ? tone(200, 0.68) : pale, [[-0.5 + k * 0.125, -1], [-0.375 + k * 0.125, -1], [-0.44 + k * 0.125, -0.72 + wrap(k * 3, 4) * 0.045]], 0.014);
            flake(0.24 * -m, -0.5, 0.13, tone(210, 0.46));
            flake(0.3 * m, -0.6, 0.08, tone(210, 0.46));
          } else if (day === 'sunset') {
            p.disc(tone(30, 0.66), 0, -0.22, 0.42);
            p.disc(gold, 0, -0.22, 0.28);
            for (const [x, y, s] of [[-0.24, -0.68, 0.36], [0.2, -0.78, 0.3], [0.3, -0.5, 0.26]]) p.flat(tone(340, 0.7), x - s / 2, y, s, 0.05, 0.025);
          } else if (day === 'puddle') fall(16, (x, y) => drop(x, y, 0.07, pale), -0.2);
          else if (day === 'clouds') {
            // Clouds as sheep, there is a fence too
            for (const [k, [x, y]] of ([[-0.24, -0.76], [0.22, -0.6], [-0.16, -0.42]] as Dot[]).entries()) {
              for (const d of [-0.08, 0.08]) p.line(line, 0.026, [x + d, y + 0.05], [x + d + 0.02, y + 0.14]);
              cloudAt(x, y, 0.86);
              p.ball(k === 1 ? cloud : line, x + 0.2 * m, y - 0.02, 0.055, 0.045, 0, 0.012);
            }
          } else if (day === 'kite') {
            hills(light(look, base, 0.2), -0.2);
            for (const y of [-0.36, -0.52]) p.curve(pale, 0.026, [[-0.4, y], [-0.1, y - 0.05], [0.18, y + 0.02], [0.24, y - 0.07], [0.15, y - 0.09]]);
          } else if (day === 'drift') {
            fall(12, (x, y) => p.disc(pale, x, y, 0.026), -0.3);
            p.poly(tone(150, 0.36), [[0.18 * m, -0.1], [0.34 * m, -0.6], [0.5 * m, -0.1]], 0.016);
            p.poly(pale, [[0.27 * m, -0.38], [0.34 * m, -0.6], [0.41 * m, -0.38]], 0);
          } else if (day === 'dew') {
            // A web full of drops in the corner
            const [x, y] = [-0.46 * m, -0.94];
            for (let a = 0; a < 5; a++) p.line(pale, 0.014, [x, y], polar(0.62, m > 0 ? a * 0.3927 : Math.PI - a * 0.3927, x, y));
            for (const r of [0.2, 0.36, 0.52]) {
              p.line(pale, 0.014, ...Array.from({ length: 5 }, (_, a) => polar(r, m > 0 ? a * 0.3927 : Math.PI - a * 0.3927, x, y)));
              for (let a = 1; a < 5; a++) p.disc(water, ...polar(r * 0.98, m > 0 ? a * 0.3927 - 0.2 : Math.PI - a * 0.3927 + 0.2, x, y), 0.026);
            }
          } else if (day === 'shower') {
            sunAt(0.32 * m, -0.8, 0.1);
            fall(13, (x, y) => drop(x, y, 0.09, tone(204, 0.56)));
            cloudAt(-0.16 * m, -0.84, 1.2);
          } else if (day === 'lantern') {
            p.curve(line, 0.018, [[-0.5, -0.86], [0, -0.74], [0.5, -0.86]]);
            for (const [k, x] of [-0.32, 0, 0.32].entries()) {
              const color = [gold, tone(8, 0.56), tone(160, 0.6)][wrap(k + n, 3)];
              p.disc(withAlpha(gold, 0.24), x, -0.64, 0.17);
              p.ball(color, x, -0.64, 0.095, 0.11, 0, 0.018);
              for (const d of [-0.04, 0.04]) p.arc(deep(look, color, 0.3), 0.012, x + d * 0.2, -0.64, 0.085, d < 0 ? 2.2 : -0.9, d < 0 ? 4.1 : 0.9);
            }
          } else if (day === 'clean') {
            // What is left of the month hangs on a line
            p.curve(line, 0.018, [[-0.5, -0.8], [0, -0.7], [0.5, -0.8]]);
            cloudAt(-0.24, -0.62, 0.72, tone(212, 0.76));
            sunAt(0.05, -0.56, 0.07);
            p.at(0.3, -0.6, 1, (q) => {
              for (const [k, r] of [0.15, 0.105, 0.06].entries()) q.arc([tone(4, 0.5), gold, water][k], 0.045, 0, 0.06, r, Math.PI, TAU);
            });
          } else if (day === 'moon') {
            p.disc(withAlpha(gold, 0.24), 0.14 * m, -0.68, 0.24);
            p.ball(lerpColor(gold, pale, 0.4), 0.14 * m, -0.68, 0.16, undefined, 0, 0.016);
            for (const [x, y, r] of [[0.1, -0.72, 0.035], [0.2, -0.64, 0.028], [0.1, -0.6, 0.02]]) p.disc(lerpColor(gold, ink, 0.2), x * m, y, r);
            p.flat(lerpColor(sky, pale, 0.3), -0.42, -0.5, 0.5, 0.045, 0.02);
          } else hills(light(look, base, 0.3));

          ground2();
          p.line(deep(look, base, 0.4), 0.014, [L, -0.12], [0.5, -0.12]);
          if (day === 'rain' || day === 'clean' || day === 'hail' || day === 'twister') for (let k = 0; k < 4; k++) p.line(deep(look, base, 0.24), 0.012, [L + 0.12 + k * 0.25, -0.12], [L + 0.06 + k * 0.27, 0]);
          if (day === 'puddle') for (const [x, r] of [[-0.24, 0.17], [0.28, 0.13]]) p.ball(water, x, -0.045, r, 0.035, 0, 0.014);
          if (day === 'spring' || day === 'sun' || day === 'dew' || day === 'kite') for (let k = 0; k < 6; k++) {
            const [x, tall] = [L + 0.1 + k * 0.165, day === 'spring' ? 0.2 : 0.08];
            p.line(deep(look, base, 0.3), 0.02, [x, -0.04], [x, -0.04 - tall]);
            for (let a = 0; a < 5; a++) p.disc(hue(k + n), ...polar(0.034, a * 1.257, x, -0.05 - tall), 0.026);
            p.disc(gold, x, -0.05 - tall, 0.02);
          }
          if (day === 'leaves') for (let k = 0; k < 8; k++) p.disc([tone(12, 0.5), tone(350, 0.42), gold][k % 3], 0.1 * m + k * 0.05 * m, -0.05 - (k % 3) * 0.04, 0.05, 0.03, k);
        });

        // Those who live there
        const hats = pick(['none', 'cap', 'band', 'scarf', 'none'] as const, odds[2]);
        const who = (x: number, tall: number, pose: Pose, more: Partial<Wear> = {}, extra?: Extras, second = false, flip = m < 0) => {
          if (!lives) return;
          const own2 = second ? wear2 : wear;
          p.at(x, -0.035, tall, (q) => drawPerson(q, { ...own2, hat: hats, hatColor: distinct(own2.hair, [hue(n + 1), pale], 80), ...more }, pose, extra), 0, flip, 0.032);
        };
        const animal = (x: number, y: number, s: number, draw: (q: Pen) => void, flip = m < 0) => {
          if (lives) p.at(x, y, s, draw, 0, flip, 0.036);
        };
        const fur = furs[wrap(n, furs.length)];
        const umbrella = (color: string) => (q: Pen) => {
          q.line(line, 0.036, [0, 0.1], [0, -0.42]);
          q.form(color, (c) => {
            c.moveTo(-0.42, -0.4);
            c.quadraticCurveTo(-0.34, -0.8, 0, -0.82);
            c.quadraticCurveTo(0.34, -0.8, 0.42, -0.4);
            c.quadraticCurveTo(0.28, -0.49, 0.14, -0.4);
            c.quadraticCurveTo(0, -0.49, -0.14, -0.4);
            c.quadraticCurveTo(-0.28, -0.49, -0.42, -0.4);
          });
          for (const d of [-1, 1]) q.curve(deep(look, color, 0.4), 0.02, [[d * 0.14, -0.41], [d * 0.12, -0.66], [0, -0.82]]);
        };
        const bright = (k: number) => distinct(sky, [hue(n + k), hue(n + k + 1), pale, ink], 90);
        const warmly = { sleeve: 0.95, legs: 'trousers', hat: 'bobble' } as const;
        if (day === 'sun') animal(0.1 * m, -0.05, 0.62, (q) => POSES.sleep(q, fur));
        else if (day === 'snow') who(-0.08 * m, 0.6, { ...STAND, hands: [[-0.28, -0.86], [0.28, -0.88]], face: 0, mood: 'laugh' }, { ...warmly, child: true });
        else if (day === 'rain') who(-0.06 * m, 0.62, { ...STAND, hands: [[-0.12, -0.5], [0.16, -0.66]], mood: 'smile' }, { hat: 'none' }, { held: [null, umbrella(bright(2))] });
        else if (day === 'storm') who(-0.24 * m, 0.6, { ...KNEEL, hands: [[0.12, -0.7], [0.1, -0.68]], mood: 'open' }, { child: true }), animal(0.26 * m, -0.05, 0.4, (q) => POSES.sit(q, fur, 'keen'), m > 0);
        else if (day === 'fog') {
          who(-0.2 * m, 0.62, { ...WALK, hands: [[0.34, -0.66], [0.38, -0.6]], mood: 'open' }, { hat: 'cap', sleeve: 0.95 });
          for (const [k, y] of [-0.78, -0.6, -0.4, -0.2].entries()) p.flat(withAlpha(pale, 0.66), -0.44 + (k % 2) * 0.12, y, 0.72, 0.085, 0.042);
        } else if (day === 'leaves') who(-0.02 * m, 0.62, { ...STAND, hands: [[0.12, -0.36], [0.2, -0.54]], mood: 'smile' }, { hat: 'cap' }, { held: [null, (q) => {
          q.line(line, 0.036, [-0.08, -0.24], [0.16, 0.44]);
          for (const d of [-0.1, 0, 0.1]) q.line(gold, 0.028, [0.15, 0.42], [0.2 + d, 0.54]);
        }] });
        else if (day === 'stars') {
          who(0.04 * -m, 0.62, { ...STAND, hands: [[0.14, -0.7], [0.2, -0.74]], nod: -0.3, mood: 'open' });
          if (lives) p.at(0.2 * m, -0.52, 0.2, (q) => {
            q.line(line, 0.12, [0, 0.1], [-0.5, 2.3]);
            q.line(line, 0.12, [0, 0.1], [0.5, 2.3]);
            q.box(gold, -0.62, -0.18, 1.3, 0.36, 0.06, 0.1);
          }, 0, false);
          if (lives) p.at(0.23 * m, -0.52, 0.19, (q) => {
            q.box(gold, -0.6, -0.2, 1.3, 0.4, 0.06, 0.1);
            q.box(bright(1), 0.5, -0.27, 0.3, 0.54, 0.06, 0.1);
          }, -0.6 * m, m < 0);
        } else if (day === 'hail') who(0, 0.6, { ...STAND, hands: [[-0.2, -1.0], [0.2, -1.0]], face: 0, mood: 'open' }, { hat: 'none' }, { head: (q) => {
          // A pot does too
          q.form(tone(8, 0.5), (c) => c.roundRect(-1.0, -1.7, 2, 1.3, [0.3, 0.3, 0, 0]), 0.12);
          q.line(line, 0.2, [1.0, -1.2], [1.8, -1.2]);
        } });
        else if (day === 'lights') {
          who(-0.14 * m, 0.58, { ...STAND, nod: -0.3, hands: [[-0.1, -0.5], [0.26, -0.8]], mood: 'open' }, warmly);
          who(0.18 * m, 0.42, { ...STAND, hands: [[-0.12, -0.46], [0.2, -0.86]], nod: -0.3, mood: 'laugh' }, { ...warmly, child: true }, {}, true);
        } else if (day === 'heat') who(0.12 * m, 0.6, { ...STAND, hands: [[-0.14, -0.46], [0.24, -0.7]], mood: 'shut' }, { hat: 'straw', legs: 'shorts', sleeve: 0.4 }, { held: [null, (q) => {
          q.poly(bright(1), [[-0.02, 0.02], [-0.16, -0.2], [0, -0.28], [0.17, -0.2]]);
        }] });
        else if (day === 'blossom') who(0.04 * m, 0.6, { ...SEATED, hip: [0, -0.1], neck: [-0.02, -0.4], hands: [[0.2, -0.3], [0.24, -0.28]], feet: [[0.34, 0], [0.4, 0]], mood: 'shut' }, { legs: 'trousers' }, { held: [null, (q) => q.ball(pale, 0.03, -0.03, 0.07, 0.055)] });
        else if (day === 'twister') {
          // It has the washing, and a cow
          who(0.28 * m, 0.56, { ...STAND, hands: [[-0.1, -0.6], [0.3, -0.92]], mood: 'open' }, { hat: 'none' }, {}, false, m > 0);
          p.poly(bright(1), [[-0.32 * m, -0.7], [-0.14 * m, -0.76], [-0.1 * m, -0.56], [-0.3 * m, -0.5]], 0.016);
          animal(0.12 * m, -0.66, 0.2, (q) => {
            for (const d of [-0.4, -0.1, 0.2, 0.44]) q.line(line, 0.12, [d, 0], [d * 1.2, 0.5]);
            q.blob(pale, [[-0.6, -0.3], [0, -0.46], [0.5, -0.36], [0.56, 0.1], [0, 0.18], [-0.56, 0.1]]);
            q.disc(line, -0.2, -0.14, 0.2, 0.14);
            q.ball(pale, 0.76, -0.36, 0.22, 0.2);
            q.disc(line, 0.76, -0.42, 0.05);
          });
        } else if (day === 'frost') {
          for (const [k, x] of [-0.2, 0.04, 0.26].entries()) animal(x * m, -0.04, 0.36 - k * 0.05, (q) => {
            // Penguins feel at home
            for (const d of [-0.1, 0.1]) q.ball(gold, d + 0.03, -0.03, 0.1, 0.045);
            q.blob(line, [[0, -1], [0.24, -0.84], [0.32, -0.36], [0.2, -0.04], [-0.2, -0.04], [-0.32, -0.36], [-0.24, -0.84]]);
            q.disc(pale, 0.06, -0.38, 0.2, 0.31);
            q.disc(pale, 0.1, -0.8, 0.11, 0.09);
            q.disc(line, 0.12, -0.82, 0.03);
            q.poly(gold, [[0.2, -0.82], [0.36, -0.75], [0.18, -0.71]], 0.02);
            q.limb(hue(n + k), [[-0.2, -0.64], [0.02, -0.59], [0.22, -0.65]], [0.05, 0.05, 0.05]);
          }, k === 2 ? m > 0 : m < 0);
        } else if (day === 'sunset') {
          who(-0.14, 0.58, { ...STAND, hands: [[-0.16, -0.46], [0.16, -0.44]] }, {}, {}, false, false);
          who(0.14, 0.54, { ...STAND, hands: [[-0.1, -0.5], [0.16, -0.48]] }, {}, {}, true, true);
        } else if (day === 'puddle') {
          who(-0.22 * m, 0.52, { ...STAND, hip: [0, -0.52], neck: [0, -0.82], hands: [[-0.3, -0.96], [0.3, -0.96]], feet: [[-0.16, -0.16], [0.16, -0.16]], face: 0, mood: 'laugh' }, { child: true, hat: 'sou', top: gold, hatColor: gold, sleeve: 0.95, cloth: 0 });
          animal(0.27 * m, -0.05, 0.27, (q) => {
            q.blob(pale, [[-0.5, -0.34], [-0.2, -0.3], [0.1, -0.42], [0.1, -0.72], [0.3, -0.84], [0.46, -0.66], [0.36, -0.3], [0.1, 0], [-0.3, -0.02]]);
            q.poly(tone(28, 0.6), [[0.44, -0.72], [0.68, -0.62], [0.42, -0.56]]);
            q.disc(line, 0.32, -0.7, 0.045);
          });
        } else if (day === 'clouds') who(0.26 * m, 0.46, { ...STAND, hands: [[0.12, -0.5], [0.24, -0.62]], mood: 'sleep' }, { hat: 'straw', old: true }, { held: [null, (q) => q.curve(gold, 0.045, [[0, 0.6], [0, -0.44], [0.08, -0.56], [0.16, -0.46]])] }, false, m > 0);
        else if (day === 'kite') who(-0.12 * m, 0.56, { ...WALK, neck: [-0.08, -0.72], hands: [[0.24, -0.8], [0.28, -0.88]], nod: -0.2, mood: 'laugh' }, { child: true });
        else if (day === 'drift') {
          // A snowman gets a scarf
          p.ball(pale, 0.12 * m, -0.17, 0.15, 0.14, 0, 0.018);
          p.ball(pale, 0.12 * m, -0.38, 0.105, undefined, 0, 0.018);
          for (const d of [-0.035, 0.035]) p.disc(line, 0.1 * m + d, -0.4, 0.014);
          p.poly(tone(24, 0.6), [[0.11 * m, -0.38], [0.0, -0.35], [0.11 * m, -0.35]], 0.01);
          p.limb(bright(2), [[0.03 * m, -0.29], [0.12 * m, -0.27], [0.21 * m, -0.3]], [0.024, 0.026, 0.024], 0.014);
          who(-0.24 * m, 0.56, { ...STAND, hands: [[0.24, -0.6], [0.3, -0.56]], mood: 'laugh' }, warmly);
        } else if (day === 'dew') who(0.12 * m, 0.58, { ...KNEEL, hands: [[0.2, -0.34], [0.3, -0.42]], mood: 'smile' }, { hat: 'straw' }, { held: [null, (q) => {
          q.arc(line, 0.05, 0.12, -0.08, 0.12, 0, TAU);
          q.disc(withAlpha(pale, 0.7), 0.12, -0.08, 0.1);
        }] }, false, m > 0);
        else if (day === 'shower') who(0, 0.6, { ...STAND, hands: [[-0.32, -0.76], [0.32, -0.78]], face: 0, nod: 0, mood: 'shut' }, { legs: 'skirt', hat: 'swim' });
        else if (day === 'lantern') {
          who(-0.17, 0.56, { ...STAND, hands: [[0.1, -0.6], [0.2, -0.56]], mood: 'laugh' }, {}, {}, false, false);
          who(0.2, 0.52, { ...STAND, hands: [[0.1, -0.6], [0.2, -0.56]], mood: 'smile' }, {}, {}, true, true);
        } else if (day === 'clean') {
          // At the end of the month
          who(-0.14 * m, 0.6, { ...WALK, hands: [[0.12, -0.42], [0.22, -0.56]], mood: 'smile' }, { hat: 'scarf' }, { held: [null, (q) => {
            q.line(line, 0.04, [-0.1, -0.26], [0.18, 0.4]);
            q.poly(gold, [[0.12, 0.34], [0.23, 0.3], [0.4, 0.52], [0.16, 0.56]]);
          }] });
          for (let k = 0; k < 7; k++) {
            const [x, y] = [(0.26 + (k % 3) * 0.07) * m, -0.05 - Math.floor(k / 3) * 0.055];
            if (k % 3 === 0) flake(x, y, 0.04, water);
            else p.disc(k % 3 === 1 ? tone(12, 0.5) : tone(204, 0.5), x, y, 0.036, 0.024, k);
          }
        } else if (day === 'moon') animal(-0.06 * m, -0.05, 0.56, (q) => POSES.sit(q, fur, 'keen'));
        else if (day === 'spring') who(0, 0.6, { ...STAND, hands: [[0.12, -0.4], [0.22, -0.46]], mood: 'laugh' }, { hat: 'straw', legs: 'skirt' }, { held: [null, (q) => {
          q.poly(water, [[-0.02, -0.06], [0.2, -0.06], [0.18, 0.14], [0, 0.14]]);
          q.line(line, 0.04, [0.18, 0.08], [0.34, -0.06]);
          for (const d of [0, 0.05, 0.1]) q.line(tone(204, 0.6), 0.022, [0.36 + d * 0.6, -0.02], [0.38 + d, 0.16]);
        }] });
      }, 0, false, 0.024);

      // Things that go through the walls, each room with the next one on its right
      const past = rolls(wallAt(row, col), 4);
      const wx = cx + w / 2;
      const next = dayAt(col + 1, row);
      if (day === 'kite') later.push(() => {
        // The string goes up through the ceiling
        const [x0, y0] = [cx + 0.04 * m * size, floor - 0.52 * size];
        const [x1, y1] = [cx + 0.3 * m * size, floor - h - 0.42 * size];
        pen.curve(line, 0.018, [[x0, y0], [cx + 0.24 * m * size, floor - 0.72 * size], [x1, y1 + 0.1]]);
        const color = hue(n + 2);
        pen.poly(color, [[x1, y1 - 0.17], [x1 + 0.12, y1], [x1, y1 + 0.15], [x1 - 0.12, y1]], 0.02);
        pen.facet(distinct(color, [pale, gold, ink], 80), [x1, y1 - 0.15], [x1 + 0.1, y1], [x1, y1]);
        pen.facet(distinct(color, [pale, gold, ink], 80), [x1, y1 + 0.13], [x1 - 0.1, y1], [x1, y1]);
      });
      // In every seventh wall there is a door, and a man on his way with his umbrella
      const busy = [-1, 0, 1].some((by) => arched(col + by, row));
      if (wrap(col + row * 2, 7) === 2 && !busy && past[0] * 0.95 <= residents) later.push(() => {
        const color = hue(n + 4);
        const s = 0.56 * roomSize;
        pen.form(lerpColor(air[day], air[next], 0.5), (c) => c.roundRect(wx - 0.15, floor - 0.74 * roomSize, 0.3, 0.74 * roomSize, [0.15, 0.15, 0, 0]), 0.026, line);
        pen.at(wx, floor - 0.02, s, (p) => drawPerson(p, { ...wearOf(look, wallAt(row, col, 1), air[day], colors), style: 6, hat: 'none', legs: 'trousers', sleeve: 0.95 }, { ...WALK, hands: [[-0.14, -0.44], [0.16, -0.66]], mood: 'smile' }, {
          held: [null, (q) => {
            q.line(line, 0.036, [0, 0.1], [0, -0.42]);
            q.form(color, (c) => {
              c.moveTo(-0.38, -0.4);
              c.quadraticCurveTo(-0.3, -0.76, 0, -0.78);
              c.quadraticCurveTo(0.3, -0.76, 0.38, -0.4);
              c.quadraticCurveTo(0.19, -0.5, 0, -0.4);
              c.quadraticCurveTo(-0.19, -0.5, -0.38, -0.4);
            });
            q.poly(distinct(color, [pale, gold, ink], 80), [[-0.13, -0.44], [0, -0.77], [0.13, -0.44], [0, -0.41]], 0);
          }],
        }), 0, false, 0.034);
      });
      // Two rooms and one rainbow
      if (arched(col, row)) later.push(() => {
        const foot = floor - 0.12;
        pen.clip((c) => {
          for (const x of [cx, cx + w]) c.roundRect(x - size / 2, floor - 0.99 * size, size, 0.99 * size, 0.1);
        }, () => {
          for (const [k, color] of [tone(4, 0.52), tone(28, 0.62), gold, leaf, water, tone(280, 0.46)].entries()) pen.arc(color, 0.056, wx, foot, (0.72 - k * 0.052) * roomSize, Math.PI, TAU);
        });
        if (past[1] * 0.95 > residents) return;
        for (const s of [-1, 1]) pen.at(wx + s * 0.24 * roomSize, floor - 0.02, 0.46 * roomSize, (p) => drawPerson(p, { ...wearOf(look, wallAt(row, col, s > 0 ? 2 : 3), s > 0 ? air[next] : air[day], colors), hat: s > 0 ? 'band' : 'none' }, { ...STAND, neck: [-0.08, -0.74], hands: [[0.24, -0.86], [0.3, -0.7]], mood: s > 0 ? 'open' : 'puff' }), 0, s > 0, 0.04);
      });
    }

    // Beams between the floors, with a lamp or a knob where they meet
    for (let row = rows[0]; row <= rows[1]; row++) {
      const y = offY + (row + 1) * h;
      pen.box(beam, -halfX - 0.1, y - 0.065 * roomSize, halfX * 2 + 0.2, 0.05 * roomSize, 0, 0.018);
      for (let col = cols[0]; col <= cols[1]; col++) pen.poly(col % 2 ? gold : hue(row), ringDots(4, 0.045 * roomSize, offX + col * w, y - 0.04 * roomSize), 0.016);
    }
    for (const draw of later) draw();
    ctx.restore();
  },
};
