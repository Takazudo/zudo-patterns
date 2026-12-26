import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fireSize', label: 'Fire Size', min: 0.6, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ghosts', label: 'Ghosts', min: 2, max: 6, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'woods', label: 'Woods', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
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

type Kind = 'cat' | 'dog' | 'bear' | 'mouse' | 'rabbit' | 'fox' | 'frog' | 'duck' | 'beaver' | 'otter' | 'lion' | 'pig' | 'sheep' | 'owl' | 'crocodile' | 'hedgehog' | 'mole' | 'goat';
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
  if (kind === 'cat' || kind === 'otter') limb(fur, [[0, 0], [0.17, 0.05], [0.25, -0.1], [0.2, -0.25]], [0.03, 0.03, 0.028, 0.022]);
  else if (kind === 'fox') {
    limb(fur, [[0, 0], [0.16, 0.08], [0.28, -0.04], [0.3, -0.2]], [0.03, 0.06, 0.075, 0.02]);
    limb(belly, [[0.29, -0.13], [0.3, -0.2]], [0.045, 0.015]);
  } else if (kind === 'mouse' || kind === 'pig') limb(kind === 'pig' ? fur : belly, [[0, 0], [0.16, 0.1], [0.27, 0.0], [0.36, 0.06]], [0.012, 0.011, 0.009, 0.006]);
  else if (kind === 'lion' || kind === 'dog') {
    limb(fur, [[0, 0], [0.15, 0.02], [0.24, -0.12]], [0.022, 0.018, 0.016]);
    if (kind === 'lion') limb(mark, [[0.24, -0.1], [0.27, -0.2]], [0.04, 0.012]);
  } else if (kind === 'beaver') {
    limb(mark, [[0, 0.02], [0.14, 0.16], [0.24, 0.3]], [0.03, 0.075, 0.05]);
  } else if (kind === 'crocodile') limb(fur, [[0, 0], [0.12, 0.2], [0.26, 0.36], [0.42, 0.38]], [0.07, 0.055, 0.035, 0.008]);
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
  else pen.ball(fur, 0, 0, 0.98, 0.95);

  if (kind === 'dog') {
    pen.disc(mark, g + 0.36, -0.14, 0.32, 0.38);
    both((s) => pen.limb(mark, [[s * 0.66, -0.72], [s * 1.08, -0.35], [s * 1.02, 0.4]], [0.2, 0.3, 0.2]));
  }
  if (kind === 'cat') for (const x of [-0.24, 0, 0.24]) pen.line(mark, 0.12, [x + g * 0.5, -0.86], [x * 0.8 + g * 0.5, -0.58]);
  if (kind === 'fox') both((s) => pen.blob(belly, [[s * 0.92, 0.12], [s * 0.4 + g, 0.3], [g * 0.5, 0.86], [s * 0.62, 0.72]], 0));
  if (kind === 'sheep') for (const [x, y, r] of [[-0.5, -0.78, 0.36], [0.5, -0.78, 0.36], [0, -1, 0.42], [0, -0.7, 0.4]]) pen.ball(mark, x, y, r, r, 0, r > 0.41 ? undefined : 0);
  if (kind === 'owl') both((s) => pen.ball(belly, s * 0.42 + g, -0.05, 0.44, 0.46, 0, 0.05));

  // Muzzle, nose, mouth
  const my = 0.42;
  if (kind === 'dog' || kind === 'bear' || kind === 'lion' || kind === 'otter' || kind === 'beaver') {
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
  } else if (kind === 'crocodile') {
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
  if (kind !== 'duck' && kind !== 'owl' && kind !== 'crocodile') {
    const tone = kind === 'dog' || kind === 'bear' || kind === 'lion' || kind === 'otter' || kind === 'beaver' ? nose : dark;
    const y = kind === 'pig' ? 0.52 : kind === 'frog' ? 0.02 : kind === 'goat' || kind === 'sheep' ? 0.5 : kind === 'mole' ? 0.5 : kind === 'hedgehog' ? 0.44 : my - 0.06;
    if (mood === 'open') pen.disc(tone, g, y + 0.2, 0.13, 0.15);
    else if (kind === 'frog') pen.arc(tone, 0.08, g, y - 0.1, 0.66, 0.15 * Math.PI, 0.85 * Math.PI);
    else if (kind === 'pig' || kind === 'goat' || kind === 'sheep' || kind === 'mole' || kind === 'hedgehog') pen.arc(tone, 0.07, g, y, 0.24, 0.15 * Math.PI, 0.85 * Math.PI);
    else both((s) => pen.arc(tone, 0.065, g + s * 0.14, y, 0.15, 0.05 * Math.PI, (s < 0 ? 0.95 : 0.9) * Math.PI));
  }
  if ((kind === 'cat' || kind === 'mouse' || kind === 'otter') && pen.pixel > 9) both((s) => {
    for (const k of [-0.08, 0.1]) pen.line(dark, 0.035, [g + s * 0.55, my - 0.05 + k * 0.6], [g + s * 1.15, my - 0.1 + k * 2]);
  });
  // Eyes
  const [ex, ey] = kind === 'frog' ? [0.56, -0.6] : kind === 'crocodile' ? [0.5, -0.8] : kind === 'owl' ? [0.42, -0.05] : kind === 'goat' || kind === 'sheep' ? [0.34, -0.14] : kind === 'mole' ? [0.44, -0.12] : [0.42, -0.12];
  both((s) => {
    const x = s * ex + g * (kind === 'frog' || kind === 'crocodile' ? 0.5 : 1);
    const tone = kind === 'owl' ? nose : kind === 'dog' && s > 0 ? distinct(mark, [look.ink, look.pale], 90) : dark;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.09, x, ey + (mood === 'sleep' ? -0.06 : 0.07), 0.16, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(tone, x, ey, kind === 'owl' ? 0.17 : 0.115, kind === 'owl' ? 0.19 : 0.15);
  });
}
function note(pen: Pen, color: string, r: number, pair = false) {
  pen.disc(color, -r * 0.3, r * 0.5, r * 0.34, r * 0.25, -0.4);
  pen.line(color, r * 0.14, [0, r * 0.45], [0, -r * 0.7]);
  if (pair) {
    pen.disc(color, r * 0.6, r * 0.35, r * 0.34, r * 0.25, -0.4);
    pen.line(color, r * 0.14, [r * 0.9, r * 0.3], [r * 0.9, -r * 0.85]);
    pen.line(color, r * 0.28, [0, -r * 0.65], [r * 0.9, -r * 0.8]);
  } else pen.line(color, r * 0.16, [0, -r * 0.7], [r * 0.45, -r * 0.3]);
}

// ── Ghosts, about one unit tall, their hem on y = 0 ─────────

type Haunt = 'teller' | 'afraid' | 'hidden' | 'roast' | 'camper' | 'knit' | 'laugh' | 'gentleman' | 'cat' | 'music' | 'asleep' | 'twins' | 'bow';
const HAUNTS: readonly Haunt[] = ['teller', 'afraid', 'roast', 'camper', 'knit', 'laugh', 'hidden', 'gentleman', 'asleep', 'cat', 'music', 'twins', 'bow'];

interface Sheet {
  tone: string;
  /** Where the fire shines on it */
  glow: string;
  edge: string;
  warm: string;
  /** The fire is to the left (-1) or right (1) */
  way: number;
  /** Colours for hats, wool and quilts */
  paint: (k: number) => string;
}

/** The body, see-through towards the hem */
function sheet(pen: Pen, { tone, glow, edge, way }: Sheet, w: number, h: number, sway: number) {
  const { ctx, pixel } = pen;
  const trace = (c: Ctx) => {
    const r = w * 0.92;
    c.moveTo(-w + sway * 0.6, -0.02);
    c.bezierCurveTo(-w * 1.02 + sway * 0.4, -h * 0.35, -r, -h * 0.5, -r, -h + r);
    c.bezierCurveTo(-r, -h - r * 0.12, r, -h - r * 0.12, r, -h + r);
    c.bezierCurveTo(r, -h * 0.5, w * 1.02 + sway * 0.4, -h * 0.35, w + sway * 0.6, -0.02);
    for (let k = 0; k < 4; k++) {
      const x = w + sway * 0.6 - ((k + 1) * w) / 2;
      c.quadraticCurveTo(x + w * 0.25, k % 2 ? -0.17 : 0.13, x, -0.02);
    }
    c.closePath();
  };
  const fade = (color: string, low: number) => {
    const g = ctx.createLinearGradient(0, -h, 0, 0.06);
    g.addColorStop(0, color);
    g.addColorStop(0.5, color);
    g.addColorStop(1, withAlpha(color, low));
    return g;
  };
  ctx.beginPath();
  trace(ctx);
  ctx.fillStyle = fade(tone, 0.34);
  ctx.fill();
  pen.clip(trace, () => {
    ctx.beginPath();
    ctx.rect(-3, -3, 6, 6);
    ctx.translate(-way * w * 0.3, 0.03);
    trace(ctx);
    ctx.fillStyle = fade(glow, 0.2);
    ctx.fill('evenodd');
  });
  ctx.beginPath();
  trace(ctx);
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(0.035, 1.1 / pixel);
  ctx.strokeStyle = fade(edge, 0.45);
  ctx.stroke();
}

function ghostFace(pen: Pen, { edge, warm, way }: Sheet, y: number, mood: 'tell' | 'fear' | 'laugh' | 'glad' | 'sleep' | 'oh', size = 1) {
  pen.at(way * 0.06, y, size, (p) => {
    for (const s of [-1, 1]) {
      const x = s * 0.125;
      if (mood === 'laugh') p.arc(edge, 0.036, x, 0.03, 0.055, Math.PI, TAU);
      else if (mood === 'sleep') p.arc(edge, 0.034, x, -0.02, 0.055, 0.1, Math.PI - 0.1);
      else p.disc(edge, x, 0, mood === 'fear' ? 0.062 : 0.05, mood === 'fear' ? 0.092 : 0.075);
      if (mood === 'tell') p.line(edge, 0.03, [x + s * 0.06, -0.15], [x - s * 0.04, -0.1]);
      if (mood === 'fear') p.disc(p.look.pale, x + way * 0.015, -0.03, 0.022);
      p.disc(warm, s * 0.225, 0.1, 0.05, 0.034);
    }
    if (mood === 'tell' || mood === 'laugh') p.form(edge, (c) => {
      c.moveTo(-0.1, 0.1);
      c.quadraticCurveTo(0, 0.13, 0.1, 0.1);
      c.quadraticCurveTo(0.02, 0.34, -0.1, 0.1);
    }, 0);
    else if (mood === 'fear') p.curve(edge, 0.032, [[-0.09, 0.16], [-0.045, 0.12], [0, 0.16], [0.045, 0.12], [0.09, 0.16]]);
    else if (mood === 'oh') p.disc(edge, 0, 0.14, 0.04, 0.055);
    else p.arc(edge, 0.03, 0, 0.07, 0.07, 0.2, Math.PI - 0.2);
  });
}

function marshmallow(pen: Pen, tone: string, warm: string, r: number) {
  pen.box(tone, -r, -r * 0.8, r * 2, r * 1.6, r * 0.5, 0.025);
  pen.flat(warm, -r * 0.95, r * 0.22, r * 1.9, r * 0.5, r * 0.4);
}

function drawGhost(pen: Pen, s: Sheet, haunt: Haunt, sway: number) {
  const { look } = pen;
  const { tone, edge, way, paint } = s;
  const arm = (points: readonly Dot[], width = 0.062) => pen.limb(tone, points, [width, width, width * 0.85], 0.045);
  if (haunt === 'teller') {
    sheet(pen, s, 0.36, 1.12, sway);
    ghostFace(pen, s, -0.76, 'tell', 1.12);
    for (const k of [-1, 1]) arm([[k * 0.3, -0.5], [k * 0.54, -0.68], [k * 0.52, -0.96]], 0.07);
  } else if (haunt === 'afraid') {
    sheet(pen, s, 0.3, 0.9, sway);
    ghostFace(pen, s, -0.6, 'fear', 1.1);
    for (const k of [-1, 1]) {
      arm([[k * 0.27, -0.24], [k * 0.3, -0.38], [k * 0.12, -0.36]], 0.055);
      for (const r of [0.42, 0.52]) pen.curve(tone, 0.03, [[k * r, -0.78], [k * (r + 0.05), -0.66], [k * r, -0.54], [k * (r + 0.05), -0.42]]);
    }
  } else if (haunt === 'hidden') {
    // A small one under a quilt of its own
    sheet(pen, s, 0.26, 0.6, sway);
    const quilt = (c: Ctx) => {
      c.moveTo(-0.44, 0.02);
      c.bezierCurveTo(-0.44, -0.5, -0.34, -0.82, 0, -0.82);
      c.bezierCurveTo(0.34, -0.82, 0.44, -0.5, 0.44, 0.02);
      c.lineTo(0.2, -0.02);
      c.bezierCurveTo(0.34, -0.7, -0.34, -0.7, -0.2, -0.02);
      c.closePath();
    };
    pen.form(paint(0), quilt, 0.04);
    pen.clip(quilt, () => {
      for (let i = 0; i < 30; i++) if (i % 2) pen.flat(paint(1 + (i % 3)), -0.48 + (i % 6) * 0.165, -0.84 + Math.floor(i / 6) * 0.18 + 0, 0.165, 0.18);
    });
    ghostFace(pen, s, -0.33, 'fear', 0.86);
  } else if (haunt === 'roast') {
    sheet(pen, s, 0.33, 0.98, sway);
    ghostFace(pen, s, -0.68, 'glad', 1.05);
    pen.line(look.ink, 0.05, [way * 0.3, -0.36], [way * 0.86, -0.62]);
    for (const k of [0, 1]) pen.at(way * (0.72 + k * 0.14), -0.56 - k * 0.07, 1, (p) => marshmallow(p, look.pale, s.warm, 0.085), -way * 0.4);
    arm([[way * 0.2, -0.32], [way * 0.38, -0.3], [way * 0.46, -0.42]]);
  } else if (haunt === 'knit') {
    sheet(pen, s, 0.38, 0.92, sway);
    ghostFace(pen, s, -0.62, 'glad', 0.95);
    for (const k of [-1, 1]) pen.stroke(edge, 0.03, (c) => c.arc(way * 0.06 + k * 0.125, -0.61, 0.1, 0, TAU));
    pen.ball(tone, 0, -0.96, 0.14);
    pen.poly(paint(0), [[-0.2, -0.3], [0.2, -0.3], [0.24, -0.02], [0.02, 0.05], [-0.22, -0.02]], 0.03);
    for (const y of [-0.22, -0.12]) pen.line(paint(1), 0.04, [-0.19, y], [0.2, y]);
    for (const k of [-1, 1]) {
      pen.line(look.pale, 0.035, [k * 0.3, -0.42], [-k * 0.08, -0.24]);
      arm([[k * 0.34, -0.2], [k * 0.34, -0.3], [k * 0.2, -0.32]], 0.055);
    }
  } else if (haunt === 'laugh') {
    sheet(pen, s, 0.4, 0.84, sway);
    ghostFace(pen, s, -0.54, 'laugh', 1.2);
    arm([[-0.36, -0.3], [-0.42, -0.18], [-0.16, -0.16]]);
    arm([[0.36, -0.42], [0.54, -0.56], [0.58, -0.76]]);
  } else if (haunt === 'gentleman') {
    sheet(pen, s, 0.27, 1.2, sway);
    ghostFace(pen, s, -0.86, 'oh', 0.95);
    pen.stroke(paint(2), 0.035, (c) => c.arc(way * 0.06 + 0.12, -0.86, 0.09, 0, TAU));
    pen.box(paint(0), -0.2, -1.46, 0.4, 0.34, 0.03, 0.035);
    pen.box(paint(0), -0.34, -1.16, 0.68, 0.075, 0.035, 0.035);
    pen.flat(paint(1), -0.19, -1.24, 0.38, 0.075);
    for (const k of [-1, 1]) pen.poly(paint(1), [[0, -0.54], [k * 0.15, -0.63], [k * 0.15, -0.45]], 0.03);
    arm([[-way * 0.24, -0.36], [-way * 0.4, -0.3], [-way * 0.36, -0.18]], 0.05);
  } else if (haunt === 'cat') {
    pen.limb(tone, [[-way * 0.24, -0.1], [-way * 0.56, -0.16], [-way * 0.6, -0.5], [-way * 0.44, -0.62]], [0.07, 0.07, 0.06, 0.04], 0.045);
    for (const k of [-1, 1]) pen.poly(tone, [[k * 0.05, -0.66], [k * 0.28, -0.94], [k * 0.32, -0.5]], 0.035);
    sheet(pen, s, 0.33, 0.74, sway);
    ghostFace(pen, s, -0.46, 'glad', 1);
    for (const k of [-1, 1]) for (const y of [-0.4, -0.34]) pen.line(edge, 0.022, [way * 0.06 + k * 0.2, y], [way * 0.06 + k * 0.42, y * 1.5 + 0.2]);
  } else if (haunt === 'music') {
    sheet(pen, s, 0.33, 1, sway);
    ghostFace(pen, s, -0.72, 'laugh', 1);
    pen.at(0, -0.26, 1, (p) => {
      p.line(look.ink, 0.075, [0.1, 0], [0.58, 0]);
      p.box(look.ink, 0.56, -0.06, 0.14, 0.12, 0.02, 0);
      p.blob(paint(0), [[-0.32, 0], [-0.22, -0.19], [-0.04, -0.12], [0.12, -0.15], [0.18, 0], [0.12, 0.15], [-0.04, 0.12], [-0.22, 0.19]], 0.035);
      p.disc(look.ink, -0.02, 0, 0.06);
    }, -0.38, way < 0);
    arm([[-0.28, -0.4], [-0.32, -0.28], [-0.1, -0.24]], 0.055);
    arm([[0.28, -0.44], [0.44, -0.36], [0.4, -0.42]], 0.055);
    note(pen, tone, 0.2);
  } else if (haunt === 'asleep') {
    pen.at(0, -0.02, 1, (p) => {
      sheet(p, s, 0.34, 0.86, sway);
      ghostFace(p, s, -0.52, 'sleep', 1);
      p.form(paint(0), (c) => {
        c.moveTo(-0.32, -0.66);
        c.bezierCurveTo(-0.3, -1.06, 0.12, -1.16, 0.5, -0.8);
        c.quadraticCurveTo(0.28, -0.86, 0.32, -0.66);
        c.quadraticCurveTo(0, -0.76, -0.32, -0.66);
      }, 0.035);
      p.curve(look.pale, 0.075, [[-0.31, -0.67], [0, -0.75], [0.31, -0.67]]);
      p.ball(look.pale, 0.5, -0.76, 0.075, 0.075, 0, 0.03);
    }, way * 0.16);
    pen.ball(tone, way * 0.2, -0.3, 0.09, 0.09, 0, 0.025);
  } else if (haunt === 'twins') {
    for (const k of [-1, 1]) pen.at(k * 0.21, k > 0 ? 0 : -0.06, 0.8, (p) => {
      sheet(p, s, 0.27, 0.84, sway * k);
      ghostFace(p, s, -0.56, k > 0 ? 'oh' : 'fear', 1);
    });
    arm([[-0.14, -0.22], [0, -0.16], [0.14, -0.2]], 0.05);
  } else if (haunt === 'bow') {
    sheet(pen, s, 0.32, 0.94, sway);
    ghostFace(pen, s, -0.64, 'glad', 1.05);
    for (const k of [-1, 1]) pen.poly(paint(0), [[0.12, -0.95], [0.12 + k * 0.2, -1.08], [0.12 + k * 0.2, -0.84]], 0.035);
    pen.ball(paint(1), 0.12, -0.95, 0.05, 0.05, 0, 0.02);
    // A warm drink
    arm([[way * 0.3, -0.36], [way * 0.44, -0.28], [way * 0.4, -0.34]], 0.05);
    pen.box(paint(2), way * 0.42 - 0.09, -0.48, 0.18, 0.19, 0.03, 0.03);
  }
}

// ── What frightens a ghost. Within a radius of one. ─────────

const FEARS: readonly ((pen: Pen, paint: (k: number) => string, wear: Wear) => void)[] = [
  (pen, paint, wear) => { // The man with the vacuum cleaner
    pen.curve(pen.look.ink, 0.12, [[0.1, -0.05], [0.5, -0.32], [0.62, 0.1], [0.5, 0.36]]);
    pen.at(-0.42, 0.82, 1.5, (p) => drawPerson(p, wear, STANCES.show, {}), 0, false, 0.05);
    pen.line(pen.look.ink, 0.11, [0, -0.2], [0.08, 0.76]);
    pen.box(pen.look.ink, -0.06, 0.7, 0.36, 0.14, 0.05, 0);
    pen.ball(paint(0), 0.62, 0.5, 0.34, 0.3, 0, 0.06);
    pen.disc(pen.look.ink, 0.44, 0.78, 0.11);
    pen.disc(pen.look.ink, 0.8, 0.78, 0.11);
  },
  (pen, paint) => { // The washing machine with a sheet inside
    pen.box(pen.look.pale, -0.7, -0.78, 1.4, 1.6, 0.14, 0.07);
    pen.line(pen.look.ink, 0.06, [-0.66, -0.42], [0.66, -0.42]);
    for (const x of [-0.46, -0.24]) pen.disc(paint(1), x, -0.6, 0.08);
    pen.ball(paint(0), 0, 0.2, 0.5, 0.5, 0, 0.07);
    pen.ball(pen.look.pale, 0.02, 0.3, 0.27, 0.32, 0.5, 0.05);
    for (const x of [-0.08, 0.12]) pen.disc(pen.look.ink, x, 0.22, 0.05, 0.07);
  },
  (pen, paint) => { // The iron
    pen.stroke(pen.look.ink, 0.16, (c) => {
      c.moveTo(-0.5, 0.1);
      c.bezierCurveTo(-0.5, -0.6, 0.2, -0.6, 0.42, -0.3);
    });
    pen.form(paint(0), (c) => {
      c.moveTo(-0.76, 0.5);
      c.lineTo(-0.66, 0.04);
      c.quadraticCurveTo(0.4, -0.14, 0.96, 0.5);
      c.closePath();
    }, 0.07);
    pen.box(pen.look.pale, -0.8, 0.48, 1.8, 0.16, 0.05, 0.06);
    for (const x of [-0.5, 0, 0.5]) pen.curve(paint(1), 0.07, [[x, 0.98], [x + 0.08, 0.88], [x - 0.02, 0.78]]);
  },
  (pen, paint) => { // Pegs on a line
    pen.curve(pen.look.ink, 0.07, [[-1, -0.5], [0, -0.32], [1, -0.5]]);
    pen.form(pen.look.pale, (c) => {
      c.moveTo(-0.56, -0.44);
      c.quadraticCurveTo(0, -0.3, 0.56, -0.44);
      c.lineTo(0.5, 0.66);
      c.quadraticCurveTo(0.36, 0.5, 0.24, 0.72);
      c.quadraticCurveTo(0, 0.44, -0.24, 0.72);
      c.quadraticCurveTo(-0.36, 0.5, -0.5, 0.66);
      c.closePath();
    }, 0.06);
    for (const s of [-1, 1]) {
      pen.box(paint(0), s * 0.5 - 0.07, -0.66, 0.14, 0.38, 0.04, 0.05);
      pen.line(pen.look.ink, 0.06, [s * 0.2 - 0.09, -0.04], [s * 0.2 + 0.09, 0.12]);
      pen.line(pen.look.ink, 0.06, [s * 0.2 + 0.09, -0.04], [s * 0.2 - 0.09, 0.12]);
    }
    pen.arc(pen.look.ink, 0.06, 0, 0.44, 0.12, Math.PI + 0.2, TAU - 0.2);
  },
  (pen, paint) => { // Morning has come
    pen.at(0, 0.1, 1, (p) => {
      for (const s of [-1, 1]) {
        p.ball(paint(1), s * 0.44, -0.62, 0.28, 0.2, s * 0.6, 0.06);
        p.line(p.look.ink, 0.12, [s * 0.34, 0.5], [s * 0.5, 0.76]);
      }
      p.ball(paint(0), 0, 0, 0.66, 0.66, 0, 0.07);
      p.ball(p.look.pale, 0, 0, 0.48, 0.48, 0, 0.04);
      p.line(p.look.ink, 0.08, [0, -0.32], [0, 0], [0.22, 0.12]);
      for (const s of [-1, 1]) p.arc(p.look.ink, 0.06, 0, -0.1, 0.94, s > 0 ? -0.35 : Math.PI - 0.15, s > 0 ? 0.15 : Math.PI + 0.35);
    });
  },
];

/** Flames in four clear layers; the pen stands on the logs, height about one */
function blaze(pen: Pen, tones: readonly string[], lean: number, lick: number) {
  const layer = (color: string, k: number, rim: number) => pen.form(color, (c) => {
    const [w, h] = [0.46 * k, 1.05 * k];
    c.moveTo(-w * 0.8, 0.02);
    c.bezierCurveTo(-w * 1.36, -h * 0.26, -w * 0.92, -h * 0.4, -w * (0.98 - lick * 0.2), -h * (0.62 + lick * 0.12));
    c.bezierCurveTo(-w * 0.6, -h * 0.55, -w * 0.62, -h * 0.42, -w * 0.46, -h * 0.4);
    c.bezierCurveTo(-w * 0.62, -h * 0.72, -w * 0.02 + lean * 0.1, -h * 0.78, lean * 0.16 * k, -h * 1.08);
    c.bezierCurveTo(w * 0.42, -h * 0.84, w * 0.3, -h * 0.62, w * 0.42, -h * 0.46);
    c.bezierCurveTo(w * 0.62, -h * 0.5, w * 0.7, -h * 0.62, w * (0.8 + lick * 0.2), -h * (0.76 - lick * 0.12));
    c.bezierCurveTo(w * 0.98, -h * 0.46, w * 1.36, -h * 0.26, w * 0.8, 0.02);
    c.closePath();
  }, rim);
  layer(tones[0], 1, 0.045);
  layer(tones[1], 0.78, 0);
  layer(tones[2], 0.54, 0);
  layer(tones[3], 0.3, 0);
}

function bat(pen: Pen, color: string, lamp: string, flap: number) {
  const { look } = pen;
  for (const s of [-1, 1]) pen.form(color, (c) => {
    c.moveTo(s * 0.06, -0.1);
    c.quadraticCurveTo(s * 0.3, -0.42 - flap * 0.16, s * 0.68, -0.28 - flap * 0.2);
    c.quadraticCurveTo(s * 0.62, -0.06, s * 0.6, 0.04);
    c.quadraticCurveTo(s * 0.46, -0.1, s * 0.38, 0.08);
    c.quadraticCurveTo(s * 0.26, -0.06, s * 0.08, 0.12);
    c.closePath();
  }, 0.03);
  for (const s of [-1, 1]) pen.poly(color, [[s * 0.02, -0.2], [s * 0.13, -0.36], [s * 0.15, -0.12]], 0.03);
  pen.ball(color, 0, -0.02, 0.15, 0.18, 0, 0.03);
  const eye = distinct(color, [look.pale, look.ink], 100);
  for (const s of [-1, 1]) pen.disc(eye, s * 0.055, -0.07, 0.03, 0.036);
  pen.arc(eye, 0.022, 0, 0, 0.05, 0.2, Math.PI - 0.2);
  // The lamp
  pen.disc(withAlpha(lamp, 0.24), 0, 0.48, 0.42);
  pen.line(color, 0.035, [0, 0.14], [0, 0.3]);
  pen.box(lamp, -0.1, 0.34, 0.2, 0.26, 0.05, 0.035);
  pen.box(color, -0.12, 0.28, 0.24, 0.07, 0.02, 0);
  pen.box(color, -0.12, 0.59, 0.24, 0.06, 0.02, 0);
}

// scheme-mode: semantic — a night tinted by bg, foregrounds for woods, wool and hats, warm tones for the fire
export const campfireGhostTales: PatternGenerator = {
  name: 'campfire-ghost-tales',
  displayName: 'Campfire Ghost Tales',
  description:
    'Pale ghosts sit around big fires and tell stories of people: the vacuum cleaner man, washing day and pegs. A small one hides under a quilt, marshmallows float, a real camper has joined unnoticed, and a bat holds the lamp.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fireSize = getParam(options, paramDefs, 'fireSize');
    const ghosts = getParam(options, paramDefs, 'ghosts');
    const woods = getParam(options, paramDefs, 'woods');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.127, 21);
    const [slideX, slideY, firstHue, strideRoll, firstFear, firstHaunt] = rolls(forkRand(rand), 6);
    const treeAt = forkPlaces(rand);
    const campAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.035);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [4.4, 3.95];
    const [offX, offY] = [(slideX - 0.5) * across, -0.75 + (slideY - 0.5) * 1.2];
    const colors = single ? [0.4, 0.58, 0.76].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const stride = pick([1, 2, 3, 4], strideRoll);
    const base = night ? 0.2 : 0.33;
    const flame = single ? [0.96, 0.4, 0.74, 1].map((level) => toned(look, look.brights[0], level)) : [near(look, 10, 0.5), near(look, 26, 0.62), near(look, 44, 0.78), lerpColor(near(look, 52, 0.9), pale, 0.6)];
    const amber = near(look, 36, 0.66);
    const line = lerpColor(ink, bg, night ? 0 : 0.04);

    const rowFrom = Math.floor((-halfY - offY) / down) - 1;
    for (let row = rowFrom; row <= Math.ceil((halfY - offY + 3.6) / down); row++) {
      const y = offY + row * down;
      if (y - 3.6 > halfY || y + 3.4 < -halfY) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const hue = colors[wrap(row + Math.floor(firstHue * 7), colors.length)];
      const ground = toned(look, lerpColor(bg, hue, night ? 0.45 : 0.75), base);
      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;
      const hill = (x: number) => y - 1.62 + Math.sin(x * 0.7 + row * 2.1) * 0.13;
      const cone = (x: number, foot: number, h: number, color: string, eyes: number, gaze: number, bare: boolean) => {
        const lit = distinct(color, [near(look, 46, 0.8), pale, ink], 80);
        if (bare) {
          // A leafless tree with a face in its trunk
          const w = h * 0.1;
          for (const s of [-1, 1]) {
            pen.limb(color, [[x, foot - h * 0.5], [x + s * h * 0.2, foot - h * 0.72], [x + s * h * 0.24, foot - h]], [w * 0.6, w * 0.4, 0.02]);
            pen.limb(color, [[x + s * h * 0.18, foot - h * 0.7], [x + s * h * 0.38, foot - h * 0.8]], [w * 0.36, 0.02]);
          }
          pen.poly(color, [[x - w * 1.8, foot], [x - w * 0.9, foot - h * 0.24], [x - w * 0.8, foot - h * 0.66], [x + w * 0.8, foot - h * 0.66], [x + w * 0.9, foot - h * 0.24], [x + w * 1.8, foot]]);
        } else {
          pen.box(deep(look, color, 0.4), x - h * 0.05, foot - h * 0.18, h * 0.1, h * 0.2);
          for (const [k, w] of [[0, 0.36], [1, 0.29], [2, 0.2]]) pen.poly(color, [[x - h * w, foot - h * (0.1 + k * 0.26)], [x, foot - h * (0.56 + k * 0.22)], [x + h * w, foot - h * (0.1 + k * 0.26)], [x + h * w * 0.4, foot - h * (0.15 + k * 0.26)], [x, foot - h * (0.08 + k * 0.26)], [x - h * w * 0.4, foot - h * (0.15 + k * 0.26)]]);
        }
        if (eyes > woods) return;
        const [ey, r] = [foot - h * (bare ? 0.46 : 0.34), bare ? h * 0.042 : h * 0.055];
        for (const s of [-1, 1]) {
          pen.disc(lit, x + s * r * 1.35, ey, r, r * 1.2);
          pen.disc(ink, x + s * r * 1.35 + gaze * r * 0.36, ey, r * 0.42, r * 0.6);
        }
      };

      // The wood behind this row's clearings
      const step = 0.98;
      for (const back of [1, 0]) for (let i = Math.floor((-halfX - offX) / step) - 1; i * step + offX < halfX + 1; i++) {
        const [a, b, c, d, e] = rolls(treeAt(row, i, back), 5);
        if (wrap(i * 0.618 + back * 0.37 + a * 0.2, 1) > (back ? 0.35 + woods * 0.8 : woods)) continue;
        const color = back ? toned(look, ground, base * 0.72) : distinct(ground, [toned(look, lerpColor(hue, colors[wrap(i + row, colors.length)], 0.5), base * (night ? 1.9 : 0.62)), ink], 22);
        const x = offX + i * step + (b - 0.5) * 0.4 + back * 0.5;
        cone(x, hill(x) + 0.12, (back ? 1.45 : 1.05) + c * 0.32, color, back ? 2 : d * 1.2, e < 0.5 ? -1 : 1, e > 0.72 && !back);
      }
      pen.form(ground, (c) => {
        for (let x = -halfX - 1; x <= halfX + 1.4; x += 0.4) c.lineTo(x, hill(x));
        c.lineTo(halfX + 2, y + down + 1);
        c.lineTo(-halfX - 2, y + down + 1);
        c.closePath();
      }, 0);
      // Tufts on the ground
      for (let i = Math.floor((-halfX - offX) / 0.7) - 1; i * 0.7 + offX < halfX + 1; i++) {
        const [a, b] = rolls(treeAt(row, i, 7), 2);
        const [x, ty] = [offX + (i + a) * 0.7, y - 1.2 + wrap(i * 0.618 + b * 0.2, 1) * 2.2];
        for (const s of [-1, 0, 1]) pen.line(toned(look, ground, base * 1.35), 0.04, [x + s * 0.05, ty], [x + s * 0.12, ty - 0.14]);
      }

      for (let col = from; col <= to; col++) {
        const [dx, dy, lean, lick, batRoll, sparkRoll, sway] = rolls(campAt(row, col), 7);
        const x = shift + col * across + (dx - 0.5) * 0.24;
        if (Math.abs(x) > halfX + 2.6) continue;
        const cy = y + (dy - 0.5) * 0.2;
        const cell = col + row * 2;
        const paint = (k: number) => distinct(pale, [toned(look, colors[wrap(cell + k, colors.length)], [0.5, 0.68, 0.4, 0.58][wrap(k, 4)]), toned(look, colors[wrap(cell + k + 1, colors.length)], 0.5), ink], 80);

        // Light on the ground in clear steps
        for (const [r, by] of [[2, 0.16], [1.6, 0.34], [1.18, 0.56], [0.74, 0.85]]) pen.form(lerpColor(ground, amber, by), (c) => {
          const rr = r * (0.86 + fireSize * 0.14);
          for (let k = 0; k <= 72; k++) {
            const a = (k / 72) * TAU;
            c.lineTo(x + Math.cos(a) * rr * (1 + Math.sin(a * 9 + r * 4) * 0.018), cy - 0.06 + Math.sin(a) * rr * 0.62 * (1 + Math.sin(a * 9 + r * 4) * 0.03));
          }
        }, 0);

        // The round: those behind the fire first
        const seats = Array.from({ length: ghosts }, (_, k) => (k + 0.5) / ghosts).map((t, k) => ({ k, sx: (t - 0.5) * 3.75, depth: Math.cos((t - 0.5) * Math.PI) }));
        for (const { k, sx, depth } of seats.sort((a, b) => b.depth - a.depth)) {
          const haunt = k === 0 ? 'teller' : HAUNTS[1 + wrap(cell * (ghosts - 1) + k - 1 + Math.floor(firstHaunt * 12), HAUNTS.length - 1)];
          const [a, b] = rolls(campAt(row, col, 10 + k), 2);
          const way = sx > 0.02 ? -1 : 1;
          const [gx, gy] = [x + sx, cy + 0.36 - depth * 0.78 + (a - 0.5) * 0.08];
          const own = colors[wrap(cell * 2 + k, colors.length)];
          const tone = lerpColor(lerpColor(pale, own, single ? 0.05 : 0.17), ink, single && !night ? 0.02 : 0);
          pen.disc(withAlpha(ink, 0.26), gx, gy + 0.08, 0.36, 0.09);
          if (haunt === 'camper') {
            // One of us, with a mug, on a log
            const wear = wearOf(look, wearAt(row, col), amber, colors.map((c) => toned(look, c, 0.44)));
            const bark = lerpColor(near(look, 26, 0.36), ink, 0.1);
            pen.limb(bark, [[gx - 0.3, gy - 0.04], [gx + 0.3, gy - 0.04]], [0.12, 0.12]);
            pen.at(gx, gy + 0.05, 1.2, (p) => drawPerson(p, { ...wear, hat: 'bobble', child: true, legs: 'trousers' }, { ...STANCES.sit, mood: 'smile' }, {
              held: [null, (q) => q.box(paint(1), -0.03, -0.1, 0.09, 0.1, 0.015, 0.02)],
            }), 0, way < 0, 0.03);
            continue;
          }
          pen.at(gx, gy - (haunt === 'asleep' ? 0.1 : 0.02), 1.06, (p) => drawGhost(p, { tone, glow: lerpColor(tone, amber, 0.55), edge: line, warm: lerpColor(tone, near(look, 6, 0.6), 0.5), way, paint }, haunt, (b - 0.5) * 0.24));
        }

        // Stones, logs and the fire
        for (let k = 0; k < 9; k++) {
          const a = Math.PI * (0.02 + k * 0.12);
          pen.ball(lerpColor(ink, pale, 0.34 + (k % 3) * 0.12), x + Math.cos(a) * 0.62, cy + 0.42 + Math.sin(a) * 0.14, 0.115, 0.085);
        }
        const log = lerpColor(near(look, 24, 0.36), ink, 0.12);
        pen.limb(log, [[x - 0.46, cy + 0.46], [x + 0.3, cy + 0.3]], [0.085, 0.075]);
        pen.limb(log, [[x + 0.46, cy + 0.46], [x - 0.3, cy + 0.3]], [0.085, 0.075]);
        for (const s of [-1, 1]) pen.disc(light(look, log, 0.45), x + s * 0.48, cy + 0.465, 0.055);
        pen.at(x, cy + 0.4, fireSize * 1.02, (p) => blaze(p, flame, lean - 0.5, lick));
        const reach = fireSize * 1.1;
        for (let k = 0; k < 9; k++) {
          const t = wrap(k * 0.618 + sparkRoll, 1);
          pen.disc(flame[1 + (k % 3)], x + (wrap(k * 0.737 + lean, 1) - 0.5) * 0.9 * (0.6 + t), cy + 0.3 - reach * (0.75 + t * 0.7), 0.028 + (k % 3) * 0.012);
        }

        // The story rises with the smoke, or marshmallows do
        const tale = wrap(cell * stride + Math.floor(firstFear * 6), 6);
        const [tx, ty] = [x + 0.35, cy - 2.06];
        if (tale < 5) {
          const cloud = lerpColor(pale, ground, 0.08);
          for (const [px, py, r] of [[x - 1.0, cy - 1.18, 0.06], [x - 0.78, cy - 1.42, 0.09], [x - 0.5, cy - 1.66, 0.12]]) pen.ball(cloud, px, py, r, r * 0.86, 0, 0.03);
          pen.form(cloud, (c) => {
            for (let k = 0; k <= 9; k++) {
              const at = (n: number, m: number): Dot => [tx + Math.cos((n / 9) * TAU) * 0.62 * m, ty + Math.sin((n / 9) * TAU) * 0.5 * m];
              if (k) c.quadraticCurveTo(...at(k - 0.5, 1.36), ...at(k, 1));
              else c.moveTo(...at(0, 1));
            }
          }, 0.04);
          pen.at(tx, ty, 0.46, (p) => FEARS[tale](p, paint, wearOf(look, wearAt(row, col, 3), pale, colors.map((c) => toned(look, c, 0.42)))), 0, false, 0.07);
        } else for (let k = 0; k < 6; k++) pen.at(x + (wrap(k * 0.618 + lean, 1) - 0.5) * 1.5, cy - 1.4 - wrap(k * 0.737 + lick, 1) * 0.8, 1, (p) => {
          marshmallow(p, pale, flame[2], 0.12);
          for (const s of [-1, 1]) p.disc(ink, s * 0.04, -0.03, 0.016, 0.022);
        }, (k - 2.5) * 0.3);
        // The lamp for the dark place between two fires
        if (batRoll < 0.8) pen.at(x + across / 2 + (sway - 0.5) * 0.2, cy - 1.3 - batRoll * 0.3, 0.92, (p) => bat(p, distinct(ground, [toned(look, colors[wrap(cell + 2, colors.length)], night ? 0.5 : 0.18), ink, pale], 60), flame[2], lick));
      }
    }
    ctx.restore();
  },
};
