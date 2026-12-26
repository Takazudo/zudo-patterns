import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hallSize', label: 'Hall Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'walls', label: 'Walls', min: 0.7, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wanderers', label: 'Wanderers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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

type Area = readonly [number, number, number, number];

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

/** Fur, feathers and horns of a kind, made from the palette */
function coatOf(look: Look, species: Species, roll = 0): Coat {
  const { ink, pale, single } = look;
  const n = (hue: number, level: number) => near(look, hue, level);
  const pink = single ? lerpColor(pale, ink, 0.4) : n(8, 0.66);
  const beak = single ? lerpColor(ink, pale, 0.5) : n(36, 0.7);
  const cream = single ? pale : lerpColor(pale, n(40, 0.8), 0.25);
  const grey = lerpColor(ink, pale, 0.58);
  const brown = lerpColor(n(24, 0.4), ink, 0.12);
  const make = (base: string, soft: string, mark: string, nose = pink): Coat => ({ species, base, soft, mark, pink: nose });
  switch (species) {
    case 'bear': return roll < 0.5 ? make(brown, light(look, brown, 0.55), ink) : roll < 0.75 ? make(cream, pale, brown) : make(lerpColor(ink, pale, 0.2), light(look, n(30, 0.6), 0.4), ink);
    case 'fox': case 'mongoose': return make(species === 'fox' ? n(18, 0.56) : lerpColor(n(30, 0.52), grey, 0.45), pale, ink);
    case 'cat': return roll < 0.35 ? make(n(28, 0.62), pale, n(20, 0.4)) : roll < 0.7 ? make(lerpColor(ink, pale, 0.16), pale, ink) : make(grey, pale, ink);
    case 'rabbit': return make(roll < 0.5 ? cream : light(look, brown, 0.3), pale, brown);
    case 'mouse': return make(grey, light(look, grey, 0.6), ink);
    case 'mole': return make(lerpColor(ink, pale, 0.25), light(look, grey, 0.4), ink);
    case 'pig': return make(light(look, pink, 0.4), pale, pink);
    case 'lion': return make(n(42, 0.72), cream, n(20, 0.42));
    case 'goat': return make(roll < 0.5 ? pale : light(look, brown, 0.35), cream, lerpColor(ink, n(36, 0.6), 0.55));
    case 'sheep': return make(lerpColor(ink, pale, 0.3), lerpColor(ink, pale, 0.45), pale);
    case 'cow': return make(roll < 0.5 ? pale : brown, light(look, pink, 0.5), cream);
    case 'dog': return make(roll < 0.5 ? cream : n(32, 0.6), pale, roll < 0.5 ? brown : lerpColor(ink, brown, 0.4));
    case 'monkey': return make(brown, light(look, n(30, 0.7), 0.45), ink);
    case 'elephant': return make(single ? grey : lerpColor(grey, n(215, 0.55), 0.35), pale, pale);
    case 'frog': return make(n(110, 0.56), light(look, n(90, 0.7), 0.4), ink);
    case 'croc': return make(n(130, 0.46), pale, ink);
    case 'badger': return make(grey, pale, lerpColor(ink, pale, 0.08));
    case 'penguin': return make(lerpColor(ink, pale, 0.12), pale, ink, beak);
    case 'owl': return make(light(look, brown, 0.15), cream, ink, beak);
    case 'duck': return make(roll < 0.5 ? pale : n(50, 0.8), pale, ink, beak);
    case 'hen': return make(roll < 0.6 ? pale : brown, pale, beak, n(4, 0.5));
    case 'camel': return make(lerpColor(n(36, 0.66), pale, 0.15), cream, lerpColor(brown, n(36, 0.6), 0.3));
    case 'horse': return make(roll < 0.5 ? brown : grey, light(look, roll < 0.5 ? brown : grey, 0.35), lerpColor(ink, pale, 0.1));
  }
}

// ── Ornament ─────────

type Print = 'plain' | 'stripes' | 'bars' | 'checks' | 'dots' | 'zigzag' | 'diamonds' | 'waves' | 'scales' | 'stars' | 'flowers' | 'tartan' | 'crosses' | 'rings';

const starTrace = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) {
    const [px, py] = polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y);
    if (i) c.lineTo(px, py);
    else c.moveTo(px, py);
  }
  c.closePath();
};

/** Fills an area with ornament in one colour. Clip it first. The parts never get finer than some pixels. */
function printArea(pen: Pen, print: Print, [x0, y0, x1, y1]: Area, color: string, size: number, second = color) {
  if (print === 'plain') return;
  const { ctx, pixel } = pen;
  const g = Math.max(size, 6 / pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / g) + 1, Math.ceil((y1 - y0) / g) + 1];
  if (cols * rows > 6000) return;
  const each = (draw: (x: number, y: number, i: number, j: number) => void, fill = color) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) draw(x0 + (i + 0.5) * g, y0 + (j + 0.5) * g, i, j);
    ctx.fill();
  };
  const lines = (width: number, trace: (x: number, y: number, i: number) => void, upright: boolean, tone = color) => pen.stroke(tone, width, () => {
    for (let i = 0; i < (upright ? cols : rows); i++) trace(x0 + (i + 0.5) * g, y0 + (i + 0.5) * g, i);
  });
  if (print === 'stripes') for (let i = 0; i < cols; i++) pen.flat(i % 2 ? second : color, x0 + (i + 0.25) * g, y0, g * 0.5, y1 - y0);
  else if (print === 'bars') for (let j = 0; j < rows; j++) pen.flat(j % 2 ? second : color, x0, y0 + (j + 0.25) * g, x1 - x0, g * 0.5);
  else if (print === 'checks') each((x, y, i, j) => { if ((i + j) % 2) ctx.rect(x - g / 2, y - g / 2, g, g); });
  else if (print === 'dots') each((x, y, i, j) => {
    const cx = x + (j % 2 ? g / 2 : 0);
    ctx.moveTo(cx + g * 0.26, y);
    ctx.arc(cx, y, g * 0.26, 0, TAU);
  });
  else if (print === 'zigzag' || print === 'waves') lines(g * 0.3, (_, y) => {
    ctx.moveTo(x0, y);
    for (let k = 1; k <= cols * 2; k++) {
      const [x, up] = [x0 + (k * g) / 2, k % 2 ? -g * 0.42 : 0];
      if (print === 'zigzag') ctx.lineTo(x, y + up);
      else ctx.quadraticCurveTo(x - g / 4, y + (k % 2 ? -g * 0.34 : g * 0.34), x, y);
    }
  }, false);
  else if (print === 'diamonds') each((x, y, _, j) => {
    const cx = x + (j % 2 ? g / 2 : 0);
    ctx.moveTo(cx, y - g * 0.5);
    ctx.lineTo(cx + g * 0.34, y);
    ctx.lineTo(cx, y + g * 0.5);
    ctx.lineTo(cx - g * 0.34, y);
    ctx.closePath();
  });
  else if (print === 'scales') pen.stroke(color, g * 0.14, () => {
    for (let j = 0; j < rows * 2; j++) for (let i = 0; i <= cols; i++) {
      const [cx, cy] = [x0 + (i + (j % 2) * 0.5) * g, y0 + (j * g) / 2];
      ctx.moveTo(cx + g / 2, cy);
      ctx.arc(cx, cy, g / 2, 0, Math.PI);
    }
  });
  else if (print === 'stars') each((x, y, _, j) => starTrace(ctx, x + (j % 2 ? g / 2 : 0), y, g * 0.42));
  else if (print === 'rings') pen.stroke(color, g * 0.15, () => {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const [cx, cy] = [x0 + (i + 0.5 + (j % 2) * 0.5) * g, y0 + (j + 0.5) * g];
      ctx.moveTo(cx + g * 0.3, cy);
      ctx.arc(cx, cy, g * 0.3, 0, TAU);
    }
  });
  else if (print === 'flowers') {
    each((x, y, _, j) => {
      const cx = x + (j % 2 ? g / 2 : 0);
      for (let k = 0; k < 5; k++) {
        const [px, py] = polar(g * 0.22, (k / 5) * TAU, cx, y);
        ctx.moveTo(px + g * 0.15, py);
        ctx.arc(px, py, g * 0.15, 0, TAU);
      }
    });
    each((x, y, _, j) => {
      const cx = x + (j % 2 ? g / 2 : 0);
      ctx.moveTo(cx + g * 0.11, y);
      ctx.arc(cx, y, g * 0.11, 0, TAU);
    }, second === color ? pen.look.pale : second);
  } else if (print === 'tartan') {
    for (let i = 0; i < cols; i++) pen.flat(withAlpha(color, 0.55), x0 + (i + 0.2) * g, y0, g * 0.42, y1 - y0);
    for (let j = 0; j < rows; j++) pen.flat(withAlpha(color, 0.55), x0, y0 + (j + 0.2) * g, x1 - x0, g * 0.42);
  } else if (print === 'crosses') pen.stroke(color, g * 0.16, () => {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const [cx, cy, r] = [x0 + (i + 0.5 + (j % 2) * 0.5) * g, y0 + (j + 0.5) * g, g * 0.22];
      ctx.moveTo(cx - r, cy - r);
      ctx.lineTo(cx + r, cy + r);
      ctx.moveTo(cx + r, cy - r);
      ctx.lineTo(cx - r, cy + r);
    }
  });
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

interface BearPose {
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  head?: Dot;
  face?: -1 | 0 | 1;
  mood?: Mood;
  nod?: number;
  /** Leaves out legs and lower body, for bears that stand in something */
  sunk?: boolean;
}

function bear(pen: Pen, coat: Coat, pose: BearPose, seated = false) {
  const { look } = pen;
  const { base, soft } = coat;
  const { hands, feet, face = 0, mood, nod = 0, sunk = false } = pose;
  const drop = seated ? 0 : -0.14;
  const head = pose.head ?? [face * 0.05, -0.74 + drop];
  if (!seated && !sunk) for (const [i, [x, y]] of feet.entries()) {
    pen.limb(base, [[(i ? 0.1 : -0.1), drop - 0.1], [x, y - 0.05]], [0.11, 0.088]);
    pen.ball(base, x + (face || (i ? 1 : -1)) * 0.03, y - 0.035, 0.1, 0.06);
  }
  if (!sunk) pen.ball(base, -0.25 * (face || 0), drop - 0.12, 0.06);
  pen.blob(base, [[-0.13, drop - 0.58], [0.13, drop - 0.58], [0.25, drop - 0.3], [0.26, drop - 0.06], [0, drop + 0.02], [-0.26, drop - 0.06], [-0.25, drop - 0.3]]);
  pen.disc(soft, face * 0.06, drop - 0.24, 0.155, 0.2);
  if (seated) for (const [i, [x, y]] of feet.entries()) {
    pen.limb(base, [[(i ? 0.14 : -0.14), -0.08], [x, y - 0.02]], [0.1, 0.085]);
    pen.ball(base, x, y - 0.03, 0.085, 0.1);
    pen.disc(soft, x, y - 0.03, 0.045, 0.055);
  }
  for (const [i, [x, y]] of hands.entries()) {
    const from: Dot = [(i ? 0.17 : -0.17) * (face ? 0.6 : 1), drop - 0.46];
    const mid: Dot = [mix(from[0], x, 0.5) + (i ? 0.045 : -0.045) * (face ? 0 : 1), mix(from[1], y, 0.5) + 0.03];
    pen.limb(i || !face ? base : deep(look, base, 0.14), [from, mid, [x, y]], [0.08, 0.072, 0.062]);
  }
  pen.at(head[0], head[1], 0.24, (p) => beastHead(p, coat, face, mood), nod, false, 0.09);
}

/** Trunk up or down, with room for a cloth on its back at y = -0.95 */
function drawElephant(pen: Pen, hide: string, cloth: string, trim: string, trunk: readonly Dot[] = [[0.62, -0.72], [0.8, -0.5], [0.78, -0.26], [0.9, -0.18]]) {
  const { look } = pen;
  const shade = deep(look, hide, 0.24);
  for (const x of [-0.3, 0.26]) pen.limb(shade, [[x, -0.4], [x, -0.03]], [0.13, 0.1]);
  pen.curve(shade, 0.035, [[-0.52, -0.72], [-0.62, -0.56], [-0.6, -0.36]]);
  const body: readonly Dot[] = [[-0.52, -0.72], [-0.3, -0.95], [0.1, -0.98], [0.42, -0.9], [0.46, -0.42], [0.1, -0.32], [-0.3, -0.32], [-0.5, -0.44]];
  pen.blob(hide, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.flat(cloth, -0.3, -1.05, 0.44, 0.52, 0.04);
    pen.flat(trim, -0.3, -0.6, 0.44, 0.055);
    for (const x of [-0.24, -0.08, 0.08]) pen.disc(trim, x, -0.76, 0.045);
  });
  for (const x of [-0.38, 0.36]) {
    pen.limb(hide, [[x, -0.44], [x, -0.05]], [0.15, 0.11]);
    for (const dx of [-0.06, 0, 0.06]) pen.disc(light(look, hide, 0.5), x + dx, -0.02, 0.026, 0.02);
  }
  pen.limb(hide, trunk, [0.13, 0.1, 0.07, 0.05]);
  pen.ball(hide, 0.5, -0.82, 0.24, 0.25);
  pen.curve(look.pale, 0.05, [[0.62, -0.64], [0.72, -0.58], [0.82, -0.62]]);
  pen.disc(look.ink, 0.6, -0.86, 0.028, 0.036);
  pen.blob(light(look, hide, 0.14), [[0.32, -1.02], [0.46, -0.96], [0.46, -0.72], [0.34, -0.54], [0.16, -0.66], [0.12, -0.9]]);
}

/** A closed wavy outline around a place */
const blobAt = (x: number, y: number, rx: number, ry: number, wave: number, turn: number, points = 11): Dot[] =>
  Array.from({ length: points }, (_, i) => {
    const a = (i / points) * TAU + turn;
    const r = 1 + Math.sin(i * 2.4 + turn * 3) * wave;
    return [x + Math.cos(a) * rx * r, y + Math.sin(a) * ry * r];
  });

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

/** Clothes on an animal: the paws take the colour of the fur */
function dressBeast(look: Look, wear: Wear, coat: Coat): Wear {
  const top = distinct(coat.base, [wear.top, wear.trim, ...look.brights, look.pale, look.ink], 70);
  return { ...wear, beast: coat, skin: coat.base, top, trim: distinct(top, [wear.trim, look.pale, look.ink], 80), shoe: deep(look, coat.base, 0.35), hat: 'none' };
}

/** Middle of the hole in the vault */
const HOLE = -1.09;

/** The sun is the same for everybody: so far a beam moves aside for each unit it falls */
const SLOPE = 0.46;

/** Where the beam through the hole of a bay has got to at this height */
const along = (y: number) => (y - HOLE) * SLOPE;

// ── The museum. A hall is `WIDE` by `DEEP` units; its back wall stands on y = 0. ─────────

const WIDE = 0.98;
const DEEP = 0.8;

interface Museum {
  look: Look;
  line: string;
  gold: string;
  stone: string;
  stoneDark: string;
  glass: string;
  beam: string;
  red: string;
  brights: string[];
  tall: number;
}

type Draw = (pen: Pen, museum: Museum, own: readonly number[]) => void;

const plinth = (pen: Pen, { look, stone }: Museum, w = 0.26, h = 0.14) => {
  pen.box(stone, -w / 2, -h, w, h);
  pen.box(light(look, stone, 0.35), -w / 2 - 0.02, -h - 0.03, w + 0.04, 0.04, 0.01);
  pen.flat(deep(look, stone, 0.2), w / 2 - 0.06, -h + 0.01, 0.06, h - 0.01);
};

/** A glass case with something in it, from y = -0.14 up */
const showcase = (pen: Pen, museum: Museum, w: number, h: number, inside: (pen: Pen) => void) => {
  const { look, line, glass } = museum;
  plinth(pen, museum, w, 0.12);
  pen.form(withAlpha(glass, 0.4), (c) => c.rect(-w / 2 + 0.01, -0.15 - h, w - 0.02, h), 0.014, line);
  pen.at(0, -0.15, 1, inside);
  pen.line(withAlpha(look.pale, 0.75), 0.018, [-w / 2 + 0.05, -0.12 - h * 0.55], [-w / 2 + 0.12, -0.12 - h * 0.92]);
  pen.line(withAlpha(look.pale, 0.55), 0.012, [-w / 2 + 0.05, -0.12 - h * 0.35], [-w / 2 + 0.16, -0.12 - h * 0.9]);
};

const bust = (pen: Pen, museum: Museum, own: readonly number[], nose: boolean) => {
  const { look, stone, stoneDark, red } = museum;
  plinth(pen, museum, 0.24, 0.17);
  pen.blob(stone, [[-0.13, -0.2], [-0.1, -0.3], [0, -0.33], [0.1, -0.3], [0.13, -0.2], [0, -0.17]]);
  pen.at(0, -0.4, 0.105, (p) => {
    drawHead(p, { skin: stone, hair: stoneDark, style: nose ? 6 : 4, hat: 'none', hatColor: red }, own[2] < 0.5 ? 0 : 1, own[3] < 0.5 ? 'puff' : 'shut');
    if (own[3] > 0.7) { // Somebody has lent it a pair of glasses
      for (const s of [-1, 1]) p.stroke(red, 0.14, (c) => c.arc((own[2] < 0.5 ? 0 : 0.5) + s * 0.34, 0.02, 0.24, 0, TAU));
    }
  }, 0, false, 0.11);
};

/** A suit of armour. One hand can point. */
const armour = (pen: Pen, museum: Museum, points: boolean) => {
  const { look, line, red } = museum;
  const steel = lerpColor(look.ink, look.pale, 0.66);
  const dark = deep(look, steel, 0.4);
  plinth(pen, museum, 0.26, 0.05);
  pen.at(0, -0.07, 0.52, (p) => {
    for (const s of [-1, 1]) {
      p.limb(steel, [[s * 0.07, -0.42], [s * 0.08, -0.03]], [0.07, 0.055]);
      p.ball(dark, s * 0.08, -0.23, 0.055, 0.045);
      p.blob(steel, [[s * 0.03, 0], [s * 0.05, -0.06], [s * 0.18, -0.02], [s * 0.18, 0.01]]);
    }
    p.limb(steel, [[-0.13, -0.72], [-0.2, -0.56], [-0.16, -0.42]], [0.055, 0.045, 0.045]);
    p.blob(steel, [[-0.14, -0.78], [0.14, -0.78], [0.13, -0.56], [0.09, -0.42], [-0.09, -0.42], [-0.13, -0.56]]);
    p.line(dark, 0.02, [0, -0.76], [0, -0.44]);
    p.limb(steel, points ? [[0.13, -0.72], [0.28, -0.7], [0.44, -0.78]] : [[0.13, -0.72], [0.22, -0.56], [0.2, -0.44]], [0.055, 0.045, 0.045]);
    if (points) p.limb(steel, [[0.46, -0.79], [0.58, -0.83]], [0.022, 0.018]);
    else {
      p.line(line, 0.03, [0.22, 0], [0.22, -1.1]);
      p.poly(steel, [[0.16, -1.08], [0.22, -1.26], [0.28, -1.08], [0.22, -1.02]]);
    }
    for (const s of [-1, 1]) p.ball(dark, s * 0.14, -0.74, 0.07, 0.06);
    p.form(steel, (c) => c.roundRect(-0.12, -1.06, 0.24, 0.28, [0.12, 0.12, 0.05, 0.05]));
    p.line(look.ink, 0.035, [-0.05, -0.93], [0.11, -0.93]);
    p.line(dark, 0.02, [0.04, -0.88], [0.04, -0.81]);
    p.limb(red, [[0, -1.06], [-0.08, -1.2], [-0.2, -1.12]], [0.03, 0.05, 0.02]);
  }, 0, false, 0.026);
};

const EXHIBITS: readonly Draw[] = [
  (pen, museum, own) => bust(pen, museum, own, true),
  (pen, museum) => armour(pen, museum, true),
  (pen, museum, own) => { // The best vase, once repaired
    const { look, brights, gold } = museum;
    showcase(pen, museum, 0.3, 0.36, (p) => {
      const clay = pick(brights, own[2]);
      const trace = (c: Ctx) => traceSmooth(c, [[-0.05, 0], [-0.1, -0.12], [-0.05, -0.23], [-0.06, -0.29], [0.06, -0.29], [0.05, -0.23], [0.1, -0.12], [0.05, 0]]);
      p.form(clay, trace);
      p.clip(trace, () => printArea(p, pick(['zigzag', 'waves', 'dots'], own[3]), [-0.12, -0.2, 0.12, -0.06], distinct(clay, [look.pale, gold], 80), 0.05));
      p.line(look.ink, 0.01, [0.02, -0.28], [0.05, -0.2], [0.01, -0.14]);
    });
  },
  (pen, museum) => { // The elephant has a child asleep on its back
    const { look, brights, gold } = museum;
    pen.box(museum.stone, -0.36, -0.06, 0.76, 0.06, 0.01);
    pen.at(0, -0.06, 0.52, (p) => {
      drawElephant(p, coatOf(look, 'elephant').base, brights[0], gold);
      p.limb(brights[1 % brights.length], [[-0.34, -1.02], [-0.1, -1.09], [0.08, -1.1]], [0.07, 0.09, 0.08]);
      p.ball(look.skins[1 % look.skins.length], -0.4, -0.94, 0.045);
      p.at(0.2, -1.12, 0.12, (h) => drawHead(h, { skin: look.skins[1 % look.skins.length], hair: look.hairs[0], style: 7, hat: 'none', hatColor: gold }, 0, 'sleep'), 0.5, false, 0.12);
    }, 0, false, 0.028);
  },
  (pen, museum) => { // Somebody very old with good teeth
    const { look, stoneDark } = museum;
    pen.box(museum.stone, -0.34, -0.09, 0.68, 0.09, 0.01);
    const bone = lerpColor(look.pale, museum.gold, 0.12);
    pen.at(0, -0.1, 1, (p) => {
      p.line(stoneDark, 0.02, [-0.16, 0], [-0.16, -0.16]);
      p.poly(bone, [[-0.22, -0.02], [0.3, -0.04], [0.31, -0.1], [-0.14, -0.13]]);
      p.blob(bone, [[-0.28, -0.14], [-0.3, -0.32], [-0.12, -0.42], [0.06, -0.36], [0.3, -0.3], [0.34, -0.18], [0.1, -0.15]]);
      for (let i = 0; i < 6; i++) {
        p.facet(look.pale, [-0.02 + i * 0.055, -0.165], [0.03 + i * 0.055, -0.165], [0.005 + i * 0.055, -0.105]);
        p.facet(look.pale, [0.0 + i * 0.05, -0.085], [0.045 + i * 0.05, -0.085], [0.022 + i * 0.05, -0.13]);
      }
      p.disc(look.ink, -0.08, -0.3, 0.052, 0.058);
      p.disc(look.ink, 0.24, -0.25, 0.022, 0.018);
      p.disc(look.ink, -0.2, -0.25, 0.028, 0.045);
    });
  },
  (pen, museum, own) => { // A mummy case, painted in good spirits
    const { look, brights, gold, line } = museum;
    const [a, b] = [brights[0], brights[1 % brights.length]];
    pen.at(0, 0, 1, (p) => {
      const shape: Dot[] = [[0, -0.64], [0.12, -0.6], [0.15, -0.48], [0.2, -0.36], [0.14, -0.04], [0.1, 0], [-0.1, 0], [-0.14, -0.04], [-0.2, -0.36], [-0.15, -0.48], [-0.12, -0.6]];
      const trace = (c: Ctx) => traceSmooth(c, shape);
      p.form(gold, trace);
      p.clip(trace, () => {
        for (let i = 0; i < 6; i++) p.flat(i % 2 ? a : b, -0.3, -0.32 + i * 0.056, 0.6, 0.03);
        p.flat(gold, -0.03, -0.36, 0.06, 0.4);
        for (let i = 0; i < 5; i++) p.flat(a, -0.2, -0.64 + i * 0.056, 0.4, 0.028);
      });
      p.ball(light(look, gold, 0.35), 0, -0.5, 0.085, 0.095);
      for (const s of [-1, 1]) {
        p.disc(line, s * 0.036, -0.51, 0.013, 0.012);
        p.line(line, 0.009, [s * 0.036, -0.51], [s * 0.07, -0.515]);
        p.limb(gold, [[s * 0.16, -0.34], [-s * 0.04, -0.27]], [0.026, 0.022], 0.014);
      }
      p.arc(line, 0.011, 0, -0.478, 0.032, 0.3, Math.PI - 0.3);
    }, own[2] < 0.5 ? 0 : 0.05);
  },
  (pen, museum, own) => { // The globe is a little out of date
    const { look, gold, brights } = museum;
    pen.poly(gold, [[-0.12, 0], [0.12, 0], [0.03, -0.12], [-0.03, -0.12]]);
    const [sea, land] = [near(look, 205, 0.6), brights[1 % brights.length]];
    pen.stroke(gold, 0.026, (c) => c.arc(0, -0.32, 0.23, 0.2, Math.PI + 0.6));
    pen.ball(sea, 0, -0.32, 0.19);
    pen.clip((c) => c.arc(0, -0.32, 0.19, 0, TAU), () => {
      pen.blob(distinct(sea, [land, look.pale], 70), blobAt(-0.08 + own[2] * 0.08, -0.38, 0.1, 0.075, 0.3, own[3] * 6), 0);
      pen.blob(distinct(sea, [land, look.pale], 70), blobAt(0.08, -0.22, 0.08, 0.06, 0.3, own[2] * 6), 0);
      pen.disc(light(look, sea, 0.6), -0.07, -0.42, 0.04, 0.025, -0.5);
    });
  },
  (pen, museum) => { // A crown nobody is allowed to try
    const { look, gold, red } = museum;
    showcase(pen, museum, 0.32, 0.27, (p) => {
      p.box(red, -0.12, -0.05, 0.24, 0.05, 0.02);
      p.poly(gold, [[-0.1, -0.05], [-0.12, -0.18], [-0.055, -0.12], [0, -0.21], [0.055, -0.12], [0.12, -0.18], [0.1, -0.05]]);
      for (const [x, y] of [[-0.12, -0.19], [0, -0.22], [0.12, -0.19]]) p.ball(look.pale, x, y, 0.018);
    });
  },
  (pen, museum) => { // A stone head that is only the top part
    const { look, stone, stoneDark } = museum;
    pen.blob(stone, [[-0.19, 0], [-0.17, -0.36], [-0.1, -0.52], [0.12, -0.52], [0.18, -0.34], [0.18, 0]]);
    pen.poly(stoneDark, [[-0.15, -0.4], [0.17, -0.4], [0.15, -0.34], [-0.13, -0.33]]);
    pen.limb(light(look, stone, 0.25), [[0.03, -0.36], [0.04, -0.17]], [0.026, 0.05]);
    for (const s of [-1, 1]) pen.arc(stoneDark, 0.016, 0.03 + s * 0.085, -0.31, 0.032, 0.2, Math.PI - 0.2);
    pen.line(stoneDark, 0.022, [-0.04, -0.08], [0.11, -0.08]);
  },
  (pen, museum) => { // The bear is stuffed and polite: it carries the hats
    const { look, brights, gold } = museum;
    pen.box(museum.stoneDark, -0.17, -0.05, 0.34, 0.05, 0.01);
    pen.at(0, -0.05, 0.54, (p) => bear(p, coatOf(look, 'bear', 0.1), { hands: [[-0.36, -0.56], [0.36, -0.6]], feet: [[-0.12, 0], [0.12, 0]], mood: 'smile' }), 0, false, 0.028);
    pen.at(0.2, -0.38, 0.09, (p) => drawHat(p, 'top', brights[1 % brights.length], true));
    pen.at(-0.2, -0.36, 0.08, (p) => drawHat(p, 'straw', gold, true));
  },
  (pen, museum, own) => { // Fish of the deep, or a lamp
    const { look, brights, gold } = museum;
    showcase(pen, museum, 0.42, 0.28, (p) => {
      const color = pick(brights, own[3]);
      p.poly(color, [[-0.09, -0.14], [-0.18, -0.21], [-0.17, -0.07]]);
      p.blob(color, [[-0.11, -0.14], [0, -0.23], [0.13, -0.17], [0.15, -0.1], [0.02, -0.05]]);
      p.ball(look.pale, 0.07, -0.16, 0.026);
      p.disc(look.ink, 0.076, -0.158, 0.012);
      p.curve(gold, 0.012, [[0.03, -0.22], [0.1, -0.26], [0.16, -0.22]]);
      p.disc(gold, 0.165, -0.21, 0.018);
    });
  },
  (pen, museum, own) => { // A mobile made of the last school trip
    const { look, line, brights } = museum;
    pen.line(line, 0.018, [0, 0], [0, -0.58], [0.2, -0.6]);
    pen.line(line, 0.01, [0.16, -0.6], [0.16, -0.48], [-0.02, -0.46], [0.3, -0.5]);
    pen.ball(brights[0], 0.0, -0.38, 0.055);
    pen.poly(brights[1 % brights.length], [[0.24, -0.42], [0.34, -0.42], [0.29, -0.31]]);
    pen.box(brights[2 % brights.length], 0.11, -0.36, 0.09, 0.09);
    pen.line(line, 0.008, [0.16, -0.48], [0.16, -0.36]);
    pen.ball(museum.stoneDark, 0, -0.01, 0.13, 0.04);
  },
];

/** What hangs on the walls: `w` by `h`, middle at the origin */
const PAINTINGS: readonly ((pen: Pen, museum: Museum, w: number, h: number, own: number) => void)[] = [
  (pen, { look, brights, gold }, w, h) => { // Hills at noon
    pen.flat(light(look, brights[0], 0.6), -w / 2, -h / 2, w, h);
    pen.disc(gold, w * 0.2, -h * 0.18, h * 0.16);
    pen.disc(brights[1 % brights.length], -w * 0.2, h * 0.5, w * 0.42, h * 0.5);
    pen.disc(deep(look, brights[1 % brights.length], 0.3), w * 0.3, h * 0.55, w * 0.4, h * 0.4);
  },
  (pen, { look, brights }, w, h) => { // Her smile has been discussed for years
    pen.flat(deep(look, brights[2 % brights.length], 0.3), -w / 2, -h / 2, w, h);
    pen.blob(brights[0], [[-h * 0.4, h * 0.6], [-h * 0.22, h * 0.2], [h * 0.22, h * 0.2], [h * 0.4, h * 0.6]], 0);
    pen.at(0, -h * 0.04, h * 0.23, (p) => drawHead(p, { skin: look.skins[0], hair: look.hairs[1 % look.hairs.length], style: 1, hat: 'none', hatColor: brights[0] }, 0, 'smile'), 0, false, 0.08);
  },
  (pen, { look, brights, gold }, w, h) => { // Modern
    pen.flat(look.pale, -w / 2, -h / 2, w, h);
    pen.flat(brights[0], -w / 2, -h / 2, w * 0.4, h * 0.55);
    pen.flat(gold, w * 0.14, h * 0.06, w * 0.36, h * 0.44);
    pen.flat(brights[1 % brights.length], w * 0.3, -h / 2, w * 0.2, h * 0.3);
    pen.line(look.ink, h * 0.07, [-w * 0.1, -h * 0.47], [-w * 0.1, h * 0.47]);
    pen.line(look.ink, h * 0.07, [-w * 0.47, h * 0.05], [w * 0.47, h * 0.05]);
  },
  (pen, { look, line, gold, red }, w, h) => { // The way out. It is wrong.
    pen.flat(lerpColor(look.pale, gold, 0.25), -w / 2, -h / 2, w, h);
    pen.poly(line, [[w * 0.18, h * 0.4], [w * 0.18, -h * 0.34], [w * 0.38, -h * 0.34], [w * 0.38, h * 0.4]], 0);
    pen.poly(gold, [[w * 0.18, h * 0.4], [w * 0.18, -h * 0.34], [w * 0.05, -h * 0.22], [w * 0.05, h * 0.47]], 0);
    dotted(pen, red, [[-w * 0.42, h * 0.32], [-w * 0.3, -h * 0.05], [-w * 0.15, h * 0.18], [0, h * 0.3]], h * 0.045, h * 0.15);
    pen.facet(red, [-w * 0.44, -h * 0.28], [-w * 0.2, -h * 0.28], [-w * 0.2, -h * 0.4], [-w * 0.04, -h * 0.22], [-w * 0.2, -h * 0.04], [-w * 0.2, -h * 0.16], [-w * 0.44, -h * 0.16]);
  },
  (pen, { look, brights }, w, h) => { // Portrait of a cat of rank
    pen.flat(brights[1 % brights.length], -w / 2, -h / 2, w, h);
    pen.at(0, h * 0.08, h * 0.3, (p) => beastHead(p, coatOf(look, 'cat', 0.1), 0, 'shut'), 0, false, 0.08);
  },
  (pen, { look, brights, gold }, w, h) => { // Ship in weather
    pen.flat(light(look, brights[2 % brights.length], 0.5), -w / 2, -h / 2, w, h);
    pen.facet(look.pale, [-w * 0.02, -h * 0.4], [w * 0.2, h * 0.08], [-w * 0.02, h * 0.08]);
    pen.facet(gold, [-w * 0.06, -h * 0.3], [-w * 0.2, h * 0.08], [-w * 0.06, h * 0.08]);
    pen.facet(look.ink, [-w * 0.26, h * 0.12], [w * 0.26, h * 0.12], [w * 0.16, h * 0.3], [-w * 0.18, h * 0.3]);
    for (let i = 0; i < 5; i++) pen.disc(near(look, 205, 0.4), -w * 0.4 + i * w * 0.2, h * 0.42, w * 0.13, h * 0.16);
  },
  (pen, { look, gold, red }, w, h) => { // Fruit
    pen.flat(deep(look, gold, 0.6), -w / 2, -h / 2, w, h);
    pen.flat(look.pale, -w / 2, h * 0.2, w, h * 0.3);
    for (const [x, y, c] of [[-0.16, 0.08, red], [0.02, 0.04, near(look, 110, 0.55)], [0.18, 0.1, gold]] as const) pen.disc(c, x * w, y * h, h * 0.17);
  },
];

/** One hall and who is lost in it. A torch throws its light from the hand to the side the person looks to. */
interface Lost {
  pose: Pose;
  wear?: Partial<Wear>;
  beast?: Species;
  torch?: boolean;
  extra?: (museum: Museum) => Extras;
  /** Second person in the same hall */
  other?: { pose: Pose; x: number; wear?: Partial<Wear> };
}

const cap = (museum: Museum): Partial<Wear> => ({ hat: 'cap', hatColor: museum.brights[0] });
const LOST: readonly Lost[] = [
  { // The thief, since Tuesday
    pose: posed('walk', { hands: [[-0.16, -0.66], [0.26, -0.62]], feet: [[-0.2, -0.04], [0.14, 0]], mood: 'puff' }), torch: true,
    wear: { cloth: 1, legs: 'trousers', sleeve: 0.95, style: 0, hat: 'cap' },
    extra: ({ look, gold, line }) => ({
      back: (p) => {
        p.ball(lerpColor(gold, look.pale, 0.4), -0.2, 0.1, 0.17, 0.2);
        p.line(line, 0.02, [-0.12, -0.08], [-0.02, -0.02]);
      },
      head: (p) => {
        p.limb(look.ink, [[-0.5, -0.1], [0.2, -0.06], [0.95, -0.08]], [0.12, 0.2, 0.16], 0);
        for (const x of [0.28, 0.72]) {
          p.disc(look.skins[0], x, -0.05, 0.11, 0.1);
          p.disc(look.ink, x + 0.02, -0.05, 0.055, 0.075);
        }
      },
    }),
  },
  { // Two guards who meet every hour
    pose: posed('cheer', { face: 1, hands: [[-0.2, -0.96], [0.2, -0.98]], mood: 'open' }), torch: false, wear: { cloth: 0, legs: 'trousers', style: 0, hat: 'cap' },
    other: { x: 0.36, pose: posed('cheer', { face: -1, hands: [[-0.18, -0.9], [0.24, -1.0]], mood: 'open' }), wear: { cloth: 0, legs: 'trousers', style: 6, hat: 'cap' } },
  },
  { // A guard with a torch
    pose: posed('walk', { hands: [[-0.13, -0.5], [0.26, -0.66]] }), torch: true, wear: { cloth: 0, legs: 'trousers', hat: 'cap' },
  },
  { // Two visitors with a plan that is upside down
    pose: posed('hold', { mood: 'open', hands: [[0.18, -0.62], [0.26, -0.6]] }), wear: { hat: 'straw', cloth: 2 },
    extra: ({ look, red }) => ({ held: [null, (p) => {
      p.poly(look.pale, [[-0.1, -0.14], [0.05, -0.1], [0.2, -0.15], [0.22, 0.1], [0.06, 0.14], [-0.08, 0.1]]);
      p.curve(red, 0.02, [[-0.05, 0.05], [0.04, -0.03], [0.16, 0]]);
    }] }),
    other: { x: 0.3, pose: posed('point', { face: -1, hands: [[-0.26, -0.82], [0.14, -0.48]], arms: [-1, 1], mood: 'open' }) },
  },
  { // The cleaner knows the way and is not asked
    pose: posed('hold', { hands: [[0.16, -0.7], [0.24, -0.5]], mood: 'laugh' }), wear: { hat: 'scarf', legs: 'skirt', cloth: 2 },
    extra: ({ look, line }) => ({ held: [null, (p) => {
      p.line(line, 0.03, [-0.1, -0.36], [0.1, 0.44]);
      for (let i = 0; i < 5; i++) p.limb(look.pale, [[0.1, 0.42], [0.02 + i * 0.05, 0.53]], [0.022, 0.026], 0.01);
    }] }),
  },
  { // A mouse that lives here
    pose: posed('walk', { hands: [[-0.13, -0.5], [0.24, -0.6]], mood: 'laugh' }), beast: 'mouse', torch: true,
  },
  { // Child with a teddy
    pose: posed('stand', { hands: [[-0.16, -0.46], [0.12, -0.6]], mood: 'open' }), wear: { child: true, cloth: 2 },
    extra: ({ look }) => ({ held: [(p) => p.at(-0.04, 0.32, 0.32, (q) => bear(q, coatOf(look, 'bear', 0.1), { hands: [[-0.2, -0.3], [0.1, -0.9]], feet: [[-0.12, 0], [0.12, 0]] })), null] }),
  },
  { // On all fours with a magnifying glass
    pose: posed('bend', { hands: [[0.3, -0.3], [0.38, -0.36]], mood: 'puff' }), torch: false, wear: { hat: 'cap', cloth: 4 },
    extra: ({ look, line, glass }) => ({ held: [null, (p) => {
      p.line(line, 0.03, [0, 0], [0.09, -0.07]);
      p.form(withAlpha(glass, 0.6), (c) => c.arc(0.17, -0.13, 0.095, 0, TAU), 0.03, look.pale);
    }] }),
  },
  { // A lady from a painting stretches her legs
    pose: posed('walk', { mood: 'shut' }), torch: true, wear: { legs: 'robe', style: 2, cloth: 4 },
  },
  { // A cat goes where it wants
    pose: posed('walk'), beast: 'cat', torch: false,
  },
];

// scheme-mode: semantic — bg tints the night floor, foregrounds colour the wings, carpets and clothes
export const museumNightMaze: PatternGenerator = {
  name: 'museum-night-maze',
  displayName: 'Museum Night Maze',
  description:
    'The museum is a maze and it is closed: a thief has been lost since Tuesday, two guards meet every hour and are surprised, the armour points the way, a child sleeps on the elephant, and the painting of the exit is wrong.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hallSize = getParam(options, paramDefs, 'hallSize');
    const walls = getParam(options, paramDefs, 'walls');
    const wanderers = getParam(options, paramDefs, 'wanderers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36, 62) * hallSize;
    const [slideX, slideY, firstWing, firstThing, firstLost, firstPicture] = rolls(forkRand(rand), 6);
    const mazeAt = forkPlaces(rand);
    const hallAt = forkPlaces(rand);
    const folkAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.013);

    const tall = 0.38 * walls;
    const thick = 0.07 + 0.045 * walls;
    const line = lerpColor(ink, brights[0], 0.06);
    const museum: Museum = {
      look,
      line,
      gold: single ? toned(look, brights[0], 0.76) : near(look, 44, 0.74),
      stone: lerpColor(ink, pale, 0.78),
      stoneDark: lerpColor(ink, pale, 0.46),
      glass: single ? pale : near(look, 195, 0.86),
      beam: lerpColor(single ? pale : near(look, 48, 0.88), pale, 0.25),
      red: single ? toned(look, brights[0], 0.4) : near(look, 5, 0.5),
      brights: brights.map((color) => toned(look, color, single ? 0.5 : 0.56)),
      tall,
    };

    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * DEEP + 0.3];
    const c0 = Math.floor((-halfX - offX) / WIDE) - 1;
    const c1 = Math.ceil((halfX - offX) / WIDE);
    const r0 = Math.floor((-halfY - offY) / DEEP) - 1;
    const r1 = Math.ceil((halfY - offY + tall) / DEEP);

    // A maze with exactly one way between any two halls: in each row, runs of open halls,
    // and each run has one door to the row behind it.
    const closes = (col: number, row: number) => mazeAt(col, row, 1)() < 0.38;
    const doorCache = new Map<string, number>();
    const doorOf = (col: number, row: number) => {
      let from = col;
      while (!closes(from - 1, row)) from--;
      const key = `${from}:${row}`;
      const known = doorCache.get(key);
      if (known !== undefined) return known;
      let to = from;
      while (!closes(to, row)) to++;
      const door = from + Math.floor(mazeAt(from, row, 2)() * (to - from + 1));
      doorCache.set(key, door);
      return door;
    };
    const openBack = (col: number, row: number) => doorOf(col, row) === col;

    const wingOf = (col: number, row: number) => wrap(Math.floor((col + wrap(Math.floor(row / 2), 2) * 2) / 3) * 2 + Math.floor(row / 2) * 3 + Math.floor(firstWing * 7), brights.length);
    const things = EXHIBITS.length;
    const thingOf = (col: number, row: number) => wrap(col * 5 + row * 2 + Math.floor(firstThing * things), things);

    for (let row = r0; row <= r1; row++) {
      const y = offY + row * DEEP;
      const isLit = (col: number) => mazeAt(col, row, 3)() < 0.24;
      // Floors and carpets
      for (let col = c0; col <= c1; col++) {
        const x = offX + col * WIDE;
        const hue = brights[wingOf(col, row)];
        const lit = isLit(col);
        const floor = toned(look, lerpColor(hue, single ? ink : bg, 0.35), lit ? 0.72 : 0.24);
        pen.flat(floor, x - 0.01, y - 0.01, WIDE + 0.02, DEEP + 0.02);
        const seam = lerpColor(floor, lit ? pale : ink, 0.3);
        pen.clip((c) => c.rect(x, y, WIDE, DEEP), () => {
          for (let i = 0; i < 6; i++) for (let j = 0; j < 5; j++) if ((i + j) % 2) pen.flat(seam, x + (i * WIDE) / 6, y + (j * DEEP) / 5, WIDE / 6, DEEP / 5);
        });
        const carpet = toned(look, brights[(wingOf(col, row) + 1) % brights.length], lit ? 0.5 : 0.4);
        const trim = lerpColor(museum.gold, carpet, 0.2);
        const [cx, cy, w] = [x + WIDE / 2, y + 0.24, 0.17];
        const runs: [number, number, number, number][] = [];
        if (!closes(col, row)) runs.push([cx - w / 2, cy - w / 2, WIDE / 2 + w / 2, w]);
        if (!closes(col - 1, row)) runs.push([x, cy - w / 2, WIDE / 2 + w / 2, w]);
        if (openBack(col, row)) runs.push([cx - w / 2, y, w, cy - y + w / 2]);
        if (openBack(col, row + 1)) runs.push([cx - w / 2, cy - w / 2, w, y + DEEP - cy + w / 2]);
        for (const [a, b, rw, rh] of runs) pen.flat(trim, a, b, rw, rh);
        const e = 0.022;
        for (const [a, b, rw, rh] of runs) {
          const [left, right] = [a <= x + 0.001 ? 0 : e, a + rw >= x + WIDE - 0.001 ? 0 : e];
          const [top, foot] = [b <= y + 0.001 ? 0 : e, b + rh >= y + DEEP - 0.001 ? 0 : e];
          pen.flat(carpet, a + left, b + top, rw - left - right, rh - top - foot);
        }
        for (const [a, b, rw, rh] of runs) if (unit > 90) {
          const across = rw > rh;
          const n = Math.floor((across ? rw : rh) / 0.1);
          for (let i = 0; i < n; i++) {
            const [px, py] = across ? [a + (i + 0.5) * 0.1, cy] : [cx, b + (i + 0.5) * 0.1];
            pen.facet(trim, [px - 0.024, py], [px, py - 0.024], [px + 0.024, py], [px, py + 0.024]);
          }
        }
      }
      // The walls at the back of this row, with their paintings
      for (let col = c0; col <= c1; col++) {
        const x = offX + col * WIDE;
        const lit = isLit(col);
        const paint = toned(look, brights[wingOf(col, row)], lit ? 0.6 : 0.36);
        const top = lerpColor(ink, pale, 0.86);
        if (!openBack(col, row)) {
          pen.box(paint, x, y - tall, WIDE, tall);
          pen.flat(deep(look, paint, 0.35), x, y - 0.055, WIDE, 0.05);
          pen.flat(light(look, paint, 0.35), x, y - tall + 0.012, WIDE, 0.022);
          const own = rolls(hallAt(col, row, 7), 5);
          const h = tall * 0.56;
          const kinds = own[0] < 0.6 ? [0] : [-0.24, 0.24];
          for (const [i, dx] of kinds.entries()) {
            const w = kinds.length > 1 ? h * 1.0 : h * (1.35 + own[1] * 0.5);
            const kind = wrap(col * 3 + row * 5 + i * 2 + Math.floor(firstPicture * PAINTINGS.length), PAINTINGS.length);
            pen.at(x + WIDE / 2 + dx, y - tall * 0.52, 1, (p) => {
              p.box(museum.gold, -w / 2 - 0.028, -h / 2 - 0.028, w + 0.056, h + 0.056, 0.008);
              p.clip((c) => c.rect(-w / 2, -h / 2, w, h), () => PAINTINGS[kind](p, museum, w, h, own[2]));
              p.stroke(line, 0.008, (c) => c.rect(-w / 2, -h / 2, w, h));
            }, (own[3] - 0.5) * (own[4] < 0.3 ? 0.24 : 0.03));
          }
          pen.box(top, x - thick / 2, y - tall - thick, WIDE + thick, thick);
        }
      }
      // What stands in the halls
      for (let col = c0; col <= c1; col++) {
        const x = offX + col * WIDE;
        const [there, side, who, turn, shift] = rolls(hallAt(col, row, 3), 5);
        const own = rolls(hallAt(col, row, 4), 5);
        const foot = y + Math.min(DEEP - tall - 0.05, 0.4) + (closes(col, row) ? 0 : 0.02);
        const lit = isLit(col);
        if (lit) { // A lamp somebody forgot to switch off
          pen.ctx.globalAlpha = 0.28;
          pen.disc(museum.beam, x + WIDE / 2, y + 0.24, 0.42, 0.18);
          pen.ctx.globalAlpha = 1;
        }
        const left = side < 0.5;
        const busy = who < wanderers * 0.72;
        const thing = there < 0.74;
        const wide = thingOf(col, row) === 3 || thingOf(col, row) === 4;
        const shade = withAlpha(ink, 0.35);
        if (busy) {
          const lost = LOST[wrap(col * 3 + row * 7 + Math.floor(firstLost * LOST.length), LOST.length)];
          const way = left ? 1 : -1;
          const px = x + WIDE * (thing ? (left ? 0.72 : 0.28) + (wide ? 0.1 * way : 0) : 0.42 + shift * 0.16) - (lost.other ? 0.09 * way : 0);
          const mirror = turn < 0.5;
          if (lost.torch) {
            const s = mirror ? -1 : 1;
            const handX = px + s * 0.12;
            const wallX = s > 0 ? (closes(col, row) ? x + WIDE - thick / 2 : x + WIDE * 1.3) : closes(col - 1, row) ? x + thick / 2 : x - WIDE * 0.3;
            const far = Math.max(0.12, Math.min(0.62, Math.abs(wallX - handX)));
            pen.ctx.globalAlpha = 0.62;
            pen.facet(museum.beam, [handX, foot - 0.27], [handX + s * far, foot - 0.27 - far * 0.42], [handX + s * far, foot - 0.27 + far * 0.5]);
            pen.disc(museum.beam, handX + s * far, foot - 0.27 + far * 0.04, far * 0.12, far * 0.46);
            pen.ctx.globalAlpha = 1;
          }
          const floor = toned(look, brights[wingOf(col, row)], lit ? 0.72 : 0.24);
          const draw = (k: number, dx: number, pose: Pose, change: Partial<Wear> | undefined, extra: Extras) => {
            const base: Wear = { ...wearOf(look, folkAt(col, row, k), floor, museum.brights), ...(change?.hat === 'cap' ? cap(museum) : {}), ...change };
            if (lost === LOST[0]) base.skin = look.skins[0];
            const wear = lost.beast ? dressBeast(look, base, coatOf(look, lost.beast, own[1])) : base;
            const held = lost.torch ? { held: [null, (p: Pen) => {
              p.limb(line, [[-0.02, 0], [0.1, 0]], [0.026, 0.026], 0);
              p.poly(museum.gold, [[0.08, -0.03], [0.15, -0.055], [0.15, 0.055], [0.08, 0.03]]);
            }] as const } : {};
            pen.disc(shade, px + dx, foot + 0.005, 0.12, 0.03);
            pen.at(px + dx, foot, 0.46, (p) => drawPerson(p, wear, pose, { ...held, ...extra }), 0, mirror, 0.026);
          };
          if (lost.other) draw(2, lost.other.x * (mirror ? -0.8 : 0.8), lost.other.pose, lost.other.wear, {});
          draw(1, 0, lost.pose, lost.wear, lost.extra?.(museum) ?? {});
        }
        if (thing) {
          const kind = thingOf(col, row);
          const px = x + WIDE * (busy ? (left ? 0.27 : 0.73) + (wide ? (left ? 0.13 : -0.13) : 0) : 0.5);
          pen.disc(shade, px + 0.02, foot + 0.02, 0.2, 0.045);
          pen.at(px, foot + 0.02, 1, (p) => EXHIBITS[kind](p, museum, own), 0, kind === 1 || kind === 3 ? !left : false);
        }
      }
      // Walls that run towards us, seen from above
      for (let col = c0; col <= c1; col++) if (closes(col, row)) {
        const x = offX + (col + 1) * WIDE;
        const top = lerpColor(ink, pale, 0.86);
        const paint = toned(look, brights[wingOf(col, row)], 0.36);
        pen.flat(withAlpha(ink, 0.3), x + thick / 2, y, 0.05, DEEP);
        pen.box(deep(look, paint, 0.25), x - thick / 2, y + DEEP - tall, thick, tall);
        pen.box(top, x - thick / 2, y - tall - thick, thick, DEEP + thick);
        pen.flat(top, x - thick / 2 + 0.006, y - tall - thick - 0.02, thick - 0.012, 0.05);
      }
    }
    ctx.restore();
  },
};
