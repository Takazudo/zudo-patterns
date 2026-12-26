import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cloudSize', label: 'Cloud Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'gossip', label: 'Gossip', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'weather', label: 'Weather', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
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

function beastOf(look: Look, kind: Kind): Beast {
  const { ink, pale } = look;
  const brown = lerpColor(near(look, 24, 0.42), ink, 0.12);
  const sand = lerpColor(near(look, 38, 0.72), pale, 0.15);
  const green = near(look, 130, 0.52);
  const fur: Record<Kind, string> = {
    cat: near(look, 26, 0.62),
    dog: sand,
    bear: brown,
    mouse: lerpColor(ink, pale, 0.62),
    rabbit: lerpColor(pale, near(look, 30, 0.7), 0.16),
    fox: near(look, 14, 0.56),
    frog: green,
    duck: lerpColor(pale, near(look, 48, 0.8), 0.2),
    beaver: lerpColor(brown, near(look, 20, 0.5), 0.4),
    otter: lerpColor(brown, pale, 0.18),
    lion: near(look, 42, 0.7),
    pig: near(look, 350, 0.74),
    sheep: lerpColor(ink, pale, 0.34),
    owl: lerpColor(brown, sand, 0.4),
    crocodile: lerpColor(green, near(look, 90, 0.5), 0.5),
    hedgehog: lerpColor(sand, pale, 0.4),
    mole: lerpColor(ink, pale, 0.27),
    goat: lerpColor(ink, pale, 0.86),
  };
  const mark: Partial<Record<Kind, string>> = { lion: near(look, 18, 0.42), sheep: lerpColor(pale, ink, 0.06), hedgehog: lerpColor(brown, ink, 0.25), dog: brown };
  return {
    kind,
    fur: fur[kind],
    mark: mark[kind] ?? deep(look, fur[kind], 0.34),
    belly: lerpColor(fur[kind], pale, 0.66),
    warm: kind === 'duck' ? near(look, 32, 0.66) : near(look, 356, 0.66),
  };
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

/** An animal as a person: same body, own head and tail */
function dressed(look: Look, rand: Rand, behind: string, kind: Kind, colors?: readonly string[]): Wear {
  const beast = beastOf(look, kind);
  const wear = wearOf(look, rand, behind, colors);
  const top = distinct(beast.fur, [wear.top, wear.trim, ...look.brights, look.pale, look.ink], 85);
  return { ...wear, beast, skin: beast.fur, top, low: distinct(top, [wear.low, look.ink, look.pale], 85), hat: 'none', hatColor: wear.top };
}
const heartPath = (r: number) => (c: Ctx) => {
  c.moveTo(0, r);
  c.bezierCurveTo(-r * 1.9, -r * 0.2, -r * 0.9, -r * 1.5, 0, -r * 0.45);
  c.bezierCurveTo(r * 0.9, -r * 1.5, r * 1.9, -r * 0.2, 0, r);
};
/** Swims to the right */
const fishPath = (r: number) => (c: Ctx) => {
  c.moveTo(r, 0);
  c.quadraticCurveTo(r * 0.3, -r * 0.8, -r * 0.45, -r * 0.08);
  c.lineTo(-r, -r * 0.5);
  c.quadraticCurveTo(-r * 0.75, 0, -r, r * 0.5);
  c.lineTo(-r * 0.45, r * 0.08);
  c.quadraticCurveTo(r * 0.3, r * 0.8, r, 0);
};
/** Points to the right, starts at the origin */
const leafPath = (long: number, wide: number) => (c: Ctx) => {
  c.moveTo(0, 0);
  c.quadraticCurveTo(long * 0.4, -wide, long, 0);
  c.quadraticCurveTo(long * 0.4, wide, 0, 0);
};
function flower(pen: Pen, petal: string, heart: string, r: number, petals = 5) {
  for (let i = 0; i < petals; i++) pen.ball(petal, ...polar(r * 0.6, (i / petals) * TAU), r * 0.42);
  pen.disc(heart, 0, 0, r * 0.34);
}

// ── What they say. The same news, a little more wrong each time; within a radius of one. ─────────

type News = (pen: Pen, tone: (k: number) => string) => void;
const NEWS: readonly News[] = [
  (pen, tone) => { // A balloon in the sky
    pen.form(tone(0), (c) => {
      c.moveTo(-0.24, 0.42);
      c.bezierCurveTo(-1.02, -0.3, -0.5, -0.98, 0, -0.98);
      c.bezierCurveTo(0.5, -0.98, 1.02, -0.3, 0.24, 0.42);
      c.closePath();
    });
    pen.form(tone(1), (c) => {
      c.moveTo(-0.08, 0.42);
      c.bezierCurveTo(-0.4, -0.3, -0.2, -0.98, 0, -0.98);
      c.bezierCurveTo(0.2, -0.98, 0.4, -0.3, 0.08, 0.42);
      c.closePath();
    }, 0.04);
    for (const s of [-1, 1]) pen.line(pen.look.ink, 0.05, [s * 0.2, 0.42], [s * 0.17, 0.66]);
    pen.box(tone(2), -0.22, 0.66, 0.44, 0.3, 0.06);
  },
  (pen, tone) => { // A pear
    pen.blob(tone(3), [[0, -0.7], [0.26, -0.44], [0.36, 0], [0.66, 0.42], [0.4, 0.88], [-0.4, 0.88], [-0.66, 0.42], [-0.36, 0], [-0.26, -0.44]]);
    pen.line(pen.look.ink, 0.1, [0, -0.7], [0.08, -0.98]);
    pen.at(0.06, -0.8, 1, (p) => p.form(tone(3), leafPath(0.5, 0.2)), -0.3);
  },
  (pen, tone) => { // A lamp bulb
    pen.form(tone(1), (c) => {
      c.moveTo(-0.24, 0.46);
      c.bezierCurveTo(-0.26, 0.16, -0.66, 0.06, -0.62, -0.36);
      c.bezierCurveTo(-0.56, -1.1, 0.56, -1.1, 0.62, -0.36);
      c.bezierCurveTo(0.66, 0.06, 0.26, 0.16, 0.24, 0.46);
      c.closePath();
    });
    pen.line(pen.look.ink, 0.06, [-0.14, 0.4], [-0.2, -0.2], [0, 0], [0.2, -0.2], [0.14, 0.4]);
    pen.box(tone(2), -0.24, 0.46, 0.48, 0.4, 0.1);
    pen.line(pen.look.ink, 0.06, [-0.22, 0.66], [0.22, 0.62]);
  },
  (pen, tone) => { // An ice cream
    pen.poly(tone(2), [[-0.42, -0.02], [0.42, -0.02], [0, 1]]);
    for (const [x, y, k] of [[-0.28, -0.24, 0], [0.28, -0.24, 1], [0, -0.62, 3]] as const) pen.ball(tone(k), x, y, 0.36);
    pen.ball(tone(0), 0, -0.98, 0.13);
  },
  (pen, tone) => { // A fish that stands on its tail
    pen.at(0, -0.04, 1, (p) => {
      p.form(tone(0), fishPath(0.98));
      p.disc(p.look.ink, 0.5, -0.12, 0.09);
      for (const x of [0.1, -0.12]) p.arc(p.look.ink, 0.06, x - 0.1, 0, 0.24, -0.8, 0.8);
    }, -Math.PI / 2);
  },
  (pen, tone) => { // A hat with a flower
    pen.ball(tone(1), 0, 0.42, 0.98, 0.3);
    pen.form(tone(1), (c) => {
      c.moveTo(-0.56, 0.4);
      c.bezierCurveTo(-0.6, -0.84, 0.6, -0.84, 0.56, 0.4);
      c.quadraticCurveTo(0, 0.6, -0.56, 0.4);
    });
    pen.curve(tone(0), 0.17, [[-0.54, 0.22], [0, 0.38], [0.54, 0.22]]);
    pen.at(0.44, 0.02, 1, (p) => flower(p, tone(3), tone(2), 0.32));
  },
  (pen, tone) => { // A cat
    pen.at(0, 0.16, 0.7, (p) => drawBeast(p, { ...beastOf(p.look, 'cat'), fur: tone(0), mark: tone(2), belly: p.look.pale }, 'smile'), 0, false, 0.11);
  },
  (pen, tone) => { // Two hearts
    pen.at(-0.24, 0.16, 1, (p) => p.form(tone(0), heartPath(0.5)), -0.2);
    pen.at(0.46, -0.36, 1, (p) => p.form(tone(1), heartPath(0.32)), 0.25);
  },
];

// ── Clouds. Lumps as x, y, radius; about 2.3 wide, the middle on the origin. ─────────

type Lump = readonly [number, number, number];
const CLOUDS: readonly (readonly Lump[])[] = [
  [[-0.76, 0.16, 0.4], [-0.32, -0.16, 0.52], [0.26, -0.26, 0.56], [0.8, 0.12, 0.42], [0.2, 0.24, 0.42], [-0.3, 0.26, 0.4]],
  [[-0.9, 0.22, 0.3], [-0.48, 0, 0.42], [0, -0.3, 0.54], [0.5, 0, 0.42], [0.92, 0.22, 0.3], [0, 0.2, 0.44]],
  [[-0.62, -0.2, 0.42], [0.02, -0.38, 0.46], [0.6, -0.14, 0.42], [0.54, 0.28, 0.38], [-0.06, 0.34, 0.42], [-0.6, 0.24, 0.38], [0, 0, 0.5]],
  [[-1.06, 0.12, 0.26], [-0.68, 0.02, 0.36], [-0.2, -0.08, 0.42], [0.3, -0.04, 0.4], [0.76, 0.06, 0.34], [1.12, 0.14, 0.24], [0, 0.16, 0.34]],
  [[-0.66, 0.26, 0.38], [-0.46, -0.24, 0.42], [0.1, 0.1, 0.52], [0.68, 0.24, 0.36], [0.44, -0.1, 0.4], [-0.1, -0.5, 0.36]],
  [[-0.8, 0.1, 0.36], [-0.3, 0.02, 0.44], [0.3, -0.12, 0.5], [0.72, -0.46, 0.36], [0.8, 0.1, 0.38], [0.1, 0.28, 0.4]],
  [[-0.52, 0.16, 0.5], [0.52, 0.16, 0.5], [0, -0.22, 0.58], [0, 0.26, 0.46]],
  [[-0.94, -0.06, 0.3], [-0.5, -0.24, 0.4], [0.04, -0.12, 0.48], [0.54, -0.28, 0.4], [0.94, -0.02, 0.32], [0.4, 0.24, 0.36], [-0.36, 0.24, 0.38]],
];
const cloudPath = (lumps: readonly Lump[], more = 0) => (c: Ctx) => {
  for (const [x, y, r] of lumps) {
    c.moveTo(x + r + more, y);
    c.arc(x, y, r + more, 0, TAU);
  }
};

type Temper = 'angry' | 'laugh' | 'whisper' | 'aside' | 'blow' | 'sleepy' | 'gasp' | 'glad';

function cloudFace(pen: Pen, tone: string, cheek: string, temper: Temper, gaze: number) {
  const { look } = pen;
  const line = distinct(tone, [look.ink, look.pale], 120);
  const g = gaze * 0.07;
  for (const s of [-1, 1]) {
    const x = s * 0.27 + g * 2;
    if (temper === 'laugh') pen.arc(line, 0.055, x, 0.03, 0.11, Math.PI * 1.08, Math.PI * 1.92);
    else if (temper === 'sleepy') pen.arc(line, 0.055, x, -0.05, 0.1, 0.15, Math.PI - 0.15);
    else {
      pen.ball(look.pale, x, -0.02, 0.115, temper === 'gasp' ? 0.155 : 0.13, 0, 0.035);
      pen.disc(look.ink, x + g * 0.8, -0.01 + (temper === 'aside' ? -0.04 : 0.02), 0.06, 0.075);
    }
    if (temper === 'angry') pen.line(line, 0.065, [x + s * 0.14, -0.27], [x - s * 0.1, -0.16]);
    if (temper === 'gasp' || temper === 'aside') pen.arc(line, 0.045, x, -0.12, 0.13, Math.PI * 1.2, Math.PI * 1.8);
    pen.disc(cheek, s * 0.45 + g * 2, 0.17, 0.1, 0.065);
  }
  const [mx, my] = [g * 3, 0.22];
  if (temper === 'laugh') pen.form(line, (c) => {
    c.moveTo(mx - 0.17, my - 0.07);
    c.quadraticCurveTo(mx, my - 0.02, mx + 0.17, my - 0.07);
    c.quadraticCurveTo(mx, my + 0.3, mx - 0.17, my - 0.07);
  }, 0);
  else if (temper === 'angry') pen.form(line, (c) => {
    c.moveTo(mx - 0.13, my + 0.07);
    c.quadraticCurveTo(mx, my - 0.18, mx + 0.13, my + 0.07);
    c.closePath();
  }, 0);
  else if (temper === 'gasp') pen.disc(line, mx, my + 0.03, 0.08, 0.11);
  else if (temper === 'blow' || temper === 'aside') pen.stroke(line, 0.05, (c) => c.ellipse(mx + gaze * 0.06, my, 0.05, 0.06, 0, 0, TAU));
  else if (temper === 'sleepy') pen.line(line, 0.05, [mx - 0.07, my], [mx + 0.07, my]);
  else pen.arc(line, 0.055, mx, my - 0.08, 0.15, 0.15 * Math.PI, 0.85 * Math.PI);
}

/** A cloud as a speech balloon with a tail from `from`; the pen stands in its middle */
function balloon(pen: Pen, color: string, edge: string, r: number, from: Dot, lobes: number) {
  const [fx, fy] = from;
  const a = Math.atan2(fy, fx);
  const tail = (c: Ctx) => {
    c.moveTo(...polar(r * 0.8, a - 0.36));
    c.quadraticCurveTo(...polar(Math.hypot(fx, fy) * 0.7, a - 0.2), fx, fy);
    c.quadraticCurveTo(...polar(Math.hypot(fx, fy) * 0.66, a + 0.04), ...polar(r * 0.8, a + 0.36));
    c.closePath();
  };
  const cloud = (c: Ctx) => {
    for (let i = 0; i <= lobes; i++) {
      const at = (k: number): Dot => [Math.cos((k / lobes) * TAU) * r * 1.06, Math.sin((k / lobes) * TAU) * r * 0.9];
      if (i) c.quadraticCurveTo(...(([x, y]: Dot): Dot => [x * 1.42, y * 1.42])(at(i - 0.5)), ...at(i));
      else c.moveTo(...at(0));
    }
  };
  pen.form(color, tail, 0.05, edge);
  pen.form(color, cloud, 0.05, edge);
  pen.form(color, tail, 0);
}

function umbrella(pen: Pen, color: string, second: string, face: boolean) {
  const { look } = pen;
  pen.line(look.ink, 0.03, [0, 0.04], [0, -0.42]);
  pen.form(color, (c) => {
    c.moveTo(-0.36, -0.34);
    c.bezierCurveTo(-0.3, -0.78, 0.3, -0.78, 0.36, -0.34);
    for (let k = 0; k < 4; k++) c.quadraticCurveTo(0.27 - k * 0.18, -0.42, 0.18 - k * 0.18, -0.34);
    c.closePath();
  }, 0.026);
  pen.form(second, (c) => {
    c.moveTo(-0.18, -0.34);
    c.quadraticCurveTo(-0.14, -0.62, 0, -0.67);
    c.quadraticCurveTo(0.14, -0.62, 0.18, -0.34);
    c.quadraticCurveTo(0.09, -0.42, 0, -0.34);
    c.quadraticCurveTo(-0.09, -0.42, -0.18, -0.34);
  }, 0);
  if (face) {
    const tone = distinct(second, [look.ink, look.pale], 100);
    for (const s of [-1, 1]) pen.disc(tone, s * 0.06, -0.52, 0.02, 0.028);
    pen.arc(tone, 0.016, 0, -0.48, 0.04, 0.2, 2.9);
  }
}

// scheme-mode: semantic — bg tints sky and clouds, foregrounds for roofs, news and clothes
export const weatherGossipClouds: PatternGenerator = {
  name: 'weather-gossip-clouds',
  displayName: 'Weather Gossip Clouds',
  description:
    'Clouds with moods gossip over the roofs in balloons that are clouds as well: thunder has heard something, rain laughs until it drips, a small one repeats the picture wrong, the sun looks away, and an umbrella answers.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cloudSize = getParam(options, paramDefs, 'cloudSize');
    const gossip = getParam(options, paramDefs, 'gossip');
    const weather = getParam(options, paramDefs, 'weather');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.156, 24);
    const [slideX, slideY, firstKind, firstHue, strideRoll, firstNews] = rolls(forkRand(rand), 6);
    const cloudAt = forkPlaces(rand);
    const crewAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.04);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [3.5, 4.75];
    const [offX, offY] = [(slideX - 0.5) * across, 1.7 + (slideY - 0.5) * 1.1];
    const colors = single ? [0.4, 0.58, 0.76].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const stride = pick([1, 3, 5, 7], strideRoll);
    const paper = lerpColor(pale, ink, 0.015);
    const drop = near(look, 210, night ? 0.66 : 0.46);
    const bolt = near(look, 46, 0.78);

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY + 4.4) / down); row++) {
      const roof = offY + row * down;
      const top = roof - down + 0.5;
      if (top > halfY || roof + 0.6 < -halfY) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const hue = colors[wrap(row + Math.floor(firstHue * 7), colors.length)];
      const sky = night ? toned(look, lerpColor(bg, hue, 0.6), 0.24) : lerpColor(pale, hue, single ? 0.34 : 0.5);
      pen.flat(sky, -halfX - 1, top, halfX * 2 + 2, down);
      // Broad bands of wind in the sky
      for (const [y, h, by] of [[0.5, 0.5, 0.1], [1.5, 0.8, 0.16], [2.7, 1.6, 0.24]]) pen.form(lerpColor(sky, pale, night ? by * 0.5 : by * 1.2), (c) => {
        for (let x = -halfX - 1; x <= halfX + 1.4; x += 0.5) c.lineTo(x, top + y + Math.sin(x * 0.9 + row * 2 + y) * 0.12);
        for (let x = halfX + 1.5; x >= -halfX - 1; x -= 0.5) c.lineTo(x, top + y + h + Math.sin(x * 0.8 + row + y * 2) * 0.14);
        c.closePath();
      }, 0);

      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;

      // Roofs with chimneys
      const homes = 1.75;
      for (let i = Math.floor((-halfX - shift) / homes) - 1; i * homes + shift < halfX + homes; i++) {
        const [a, b, c2, d] = rolls(cloudAt(row, i, 70), 4);
        const [x, w, h] = [shift + i * homes, homes, 0.42 + a * 0.24];
        const wall = distinct(sky, [toned(look, colors[wrap(i * 2 + row, colors.length)], night ? 0.44 : 0.64), pale, ink], 50);
        const tiles = distinct(sky, [toned(look, colors[wrap(i * 3 + row + 1, colors.length)], night ? 0.36 : 0.44), ink, pale], 60);
        pen.box(toned(look, tiles, 0.36), x + w * (0.12 + c2 * 0.1), roof - h - 0.34, 0.22, 0.6, 0.02);
        pen.box(wall, x + 0.05, roof - 0.12, w - 0.1, 0.8, 0);
        const slope = (c: Ctx) => {
          c.moveTo(x - 0.08, roof - 0.02);
          c.lineTo(x + 0.26, roof - h);
          c.lineTo(x + w - 0.26, roof - h);
          c.lineTo(x + w + 0.08, roof - 0.02);
          c.closePath();
        };
        pen.form(tiles, slope);
        pen.clip(slope, () => {
          for (let j = 0; j < 4; j++) for (let k = 0; k < 10; k++) pen.arc(light(look, tiles, 0.25), 0.03, x - 0.06 + (k + (j % 2) / 2) * 0.2, roof - h + j * 0.17, 0.1, 0, Math.PI);
        });
        for (const t of [0.24, 0.62]) pen.box(d + t > 0.9 ? bolt : deep(look, wall, 0.5), x + w * t, roof + 0.12, 0.26, 0.4, [0.1, 0.1, 0, 0]);
        if (b < 0.2) for (const s of [0, 1, 2]) pen.disc(withAlpha(pale, 0.6 - s * 0.12), x + w * (0.12 + c2 * 0.1) + 0.12 + s * 0.08, roof - h - 0.5 - s * 0.2, 0.09 + s * 0.035);
      }

      for (const layer of [0, 1]) for (let col = from; col <= to; col++) {
        const [dx, dy, tint, newsRoll, second, small, heightRoll] = rolls(cloudAt(row, col), 7);
        const x = shift + col * across + (dx - 0.5) * 0.3;
        if (Math.abs(x) > halfX + 3.2) continue;
        const kind = wrap((col + row * 3) * stride + Math.floor(firstKind * 8), 8);
        const y = roof - 3.0 + (dy - 0.5) * 0.36;
        const way = wrap(row, 2) ? -1 : 1;
        const own = colors[wrap(col * 2 + row + Math.floor(tint * 2), colors.length)];
        const white = lerpColor(paper, own, single ? 0.06 : 0.1);
        const grey = night ? toned(look, lerpColor(ink, own, 0.35), 0.4) : toned(look, lerpColor(ink, own, 0.35), 0.38);
        const body = kind === 0 ? grey : kind === 1 ? toned(look, lerpColor(lerpColor(ink, pale, 0.7), drop, 0.4), 0.68) : kind === 7 ? lerpColor(white, ink, 0.12) : white;
        const cheek = lerpColor(body, single ? ink : near(look, 5, 0.6), 0.4);
        const temper: Temper = (['angry', 'laugh', 'aside', 'blow', 'gasp', 'whisper', 'glad', 'sleepy'] as const)[kind];
        const S = cloudSize * 1.06;
        const toneOf = (k: number) => distinct(paper, [toned(look, colors[wrap(col + k + Math.floor(firstHue * 5), colors.length)], [0.5, 0.66, 0.42, 0.56][k % 4]), ink], 60);
        const said = (k: number) => NEWS[wrap(col + k + row * 3 + Math.floor(firstNews * NEWS.length), NEWS.length)];

        const cloud = (p: Pen, lumps: readonly Lump[], tone: string, mood: Temper, gaze: number) => {
          p.form(tone, cloudPath(lumps), 0.1);
          p.clip(cloudPath(lumps), () => {
            // Light from above, shade in broad bows below
            for (const [lx, ly, r] of lumps) p.disc(lerpColor(tone, pale, 0.5), lx - 0.05, ly - 0.09, r * 0.82);
            p.disc(tone, 0, 0.12, 1.1, 0.42);
            p.form(lerpColor(tone, lerpColor(sky, ink, 0.2), 0.3), (c) => {
              c.moveTo(-1.6, 1);
              for (let k = 0; k < 6; k++) c.quadraticCurveTo(-1.33 + k * 0.54, 0.26, -1.06 + k * 0.54, 0.46);
              c.lineTo(1.8, 1);
              c.closePath();
            }, 0);
          });
          cloudFace(p, tone, cheek, mood, gaze);
        };

        if (layer === 0) {
          // Rainbows stand behind all clouds
          if (kind === 6) pen.at(x, y, S, (p) => {
            for (let k = 0; k < 4; k++) p.arc(toned(look, colors[wrap(k, colors.length)], 0.58), 0.13, -way * 0.95, 0.26, 0.98 + weather * 0.2 - k * 0.12, Math.PI * (way > 0 ? 1.0 : 1.12), Math.PI * (way > 0 ? 1.88 : 2));
          });
          continue;
        }
        pen.at(x, y, S, (p) => {
          // The weather that comes out of it
          const n = Math.round(weather * 9);
          if (kind === 0) for (const [k, bx] of [-0.5, 0.42, -0.02].entries()) if (k < 1 + weather * 2.4) p.at(bx, 0.5 + (k === 2 ? 0.1 : 0), 0.8 + weather * 0.35, (q) => q.poly(bolt, [[0.08, -0.1], [-0.2, 0.36], [-0.02, 0.34], [-0.14, 0.76], [0.24, 0.2], [0.05, 0.22], [0.22, -0.1]], 0.045), 0.06);
          if (kind === 1) for (let i = 0; i < n * 2; i++) p.at(-0.86 + wrap(i * 0.618, 1) * 1.72, 0.66 + wrap(i * 0.737, 1) * 0.66, 1, (q) => q.form(drop, leafPath(0.22, 0.13), 0.026), Math.PI * 0.56);
          if (kind === 2) {
            // The sun is behind this one
            for (let k = 0; k < 14; k++) p.at(0.24, -0.56, 1, (q) => q.poly(bolt, [[0.74, -0.1], [0.98 + weather * 0.16, 0], [0.74, 0.1]], 0.03), (k / 14) * TAU);
            p.ball(near(look, 40, 0.72), 0.24, -0.56, 0.72);
          }
          if (kind === 4) for (let i = 0; i < n; i++) p.at(-0.82 + wrap(i * 0.618, 1) * 1.64, 0.72 + wrap(i * 0.737, 1) * 0.5, 0.11, (q) => {
            for (const t of [0, 1.047, 2.094]) q.line(paper, 0.3, polar(1, t), polar(-1, t));
          });
          if (kind === 3) for (let i = 0; i < 2 + weather * 3; i++) {
            const wy = 0.06 + i * 0.17;
            p.stroke(paper, 0.055, (c) => {
              c.moveTo(way * 1.1, wy);
              c.lineTo(way * (1.5 + (i % 2) * 0.24), wy);
              c.arc(way * (1.5 + (i % 2) * 0.24), wy - 0.11, 0.11, Math.PI / 2, Math.PI * (way > 0 ? -0.9 : 1.9), way > 0);
            });
          }
          cloud(p, CLOUDS[kind], body, temper, way);
          if (kind === 2) {
            // The sun looks away over its edge and whistles
            p.at(0.24, -0.92, 0.7, (q) => cloudFace(q, near(look, 40, 0.72), near(look, 10, 0.6), 'aside', -way));
          }
          if (kind === 5) p.limb(body, [[way * 0.36, 0.62], [way * 0.62, 0.42], [way * 0.44, 0.24]], [0.09, 0.1, 0.12]);
        });

        // What it says is a cloud as well
        if (newsRoll < gossip || kind === 0) {
          const [bx, by, r] = [x + way * across * 0.46, roof - 3.72 + dy * 0.3, 0.5 + gossip * 0.09];
          const mouth: Dot = [x + way * 0.52 * S - bx, y + 0.2 * S - by];
          const reach = 0.74;
          pen.at(bx, by, 1, (p) => {
            balloon(p, paper, lerpColor(ink, sky, 0.12), r, [mouth[0] * reach, mouth[1] * reach], 7 + wrap(col, 3));
            p.at(0, 0, r * 0.72, (q) => said(0)(q, toneOf), (newsRoll - 0.5) * 0.3, false, 0.075);
          });
        }

        // Lower down: a small one that repeats it wrong, or the balloon they talk about
        const [lx, ly] = [x + across * 0.5, roof - 1.98 - heightRoll * 0.16];
        if (small < 0.34) pen.at(lx + way * 0.1, ly - 0.02, 0.86, (p) => {
          p.form(toned(look, own, 0.54), (c) => {
            c.moveTo(-0.2, 0.44);
            c.bezierCurveTo(-0.94, -0.16, -0.62, -0.94, 0, -0.94);
            c.bezierCurveTo(0.62, -0.94, 0.94, -0.16, 0.2, 0.44);
            c.closePath();
          });
          for (const [s, w] of [[-1, 0.42], [1, 0.42]]) p.form(paper, (c) => {
            c.moveTo(s * 0.16, 0.44);
            c.bezierCurveTo(s * 0.6, -0.16, s * w, -0.8, 0, -0.94);
            c.bezierCurveTo(s * 0.24, -0.7, s * 0.3, -0.16, s * 0.07, 0.44);
            c.closePath();
          }, 0);
          for (const s of [-1, 1]) p.line(ink, 0.025, [s * 0.19, 0.44], [s * 0.21, 0.84]);
          p.clip((c) => c.rect(-1, -0.2, 2, 1.2), () => { for (const s of [-1, 1]) {
            const wear = wearOf(look, crewAt(row, col, 5 + s), sky, colors.map((c) => toned(look, c, night ? 0.64 : 0.46)));
            p.at(s * 0.1, 1.24, 0.62, (q) => drawPerson(q, wear, s < 0 ? STANCES.wave : STANCES.point), 0, s < 0, 0.036);
          } });
          p.box(lerpColor(near(look, 30, 0.56), ink, 0.06), -0.25, 0.84, 0.5, 0.3, 0.05);
          for (const by2 of [0.93, 1.03]) p.line(deep(look, near(look, 30, 0.56), 0.4), 0.025, [-0.23, by2], [0.23, by2]);
        });
        else if (small < 0.34 + gossip * 0.6) {
          const gaze = second < 0.5 ? 1 : -1;
          pen.at(lx - gaze * 0.42, ly + 0.06, 0.58 * S, (p) => cloud(p, CLOUDS[wrap(kind + 3, CLOUDS.length)], white, second < 0.3 ? 'gasp' : 'glad', gaze), 0, false, 0.06);
          pen.at(lx + gaze * 0.56, ly - 0.16, 1, (p) => {
            balloon(p, paper, lerpColor(ink, sky, 0.12), 0.33, [-gaze * 0.6, 0.3], 7);
            p.at(0, 0, 0.23, (q) => said(3)(q, toneOf), Math.PI, false, 0.09);
          });
        }

        // People on the roofs
        const crew = rolls(crewAt(row, col), 6);
        for (const k of [0, 1]) {
          const px = x + (k ? 1.05 : -0.2) + (crew[k] - 0.5) * 0.4;
          const [animal, wear2] = [crew[k + 2], crewAt(row, col, k + 1)];
          const people = colors.map((color) => toned(look, color, night ? 0.64 : 0.44));
          const wear = animal < 0.16 ? dressed(look, wear2, sky, pick(['cat', 'mouse', 'rabbit', 'bear', 'frog'] as const, animal * 6.2), people) : wearOf(look, wear2, sky, people);
          if (!wear.beast) wear.hat = pick(['none', 'cap', 'none', 'straw', 'scarf', 'band'] as const, wrap(animal * 11, 1));
          const rainy = kind <= 1 || kind === 4 ? 0.75 : 0.3;
          const withUmbrella = crew[k + 4] < rainy;
          const shade = distinct(sky, [toned(look, colors[wrap(col + k * 3 + 2, colors.length)], 0.5), ink, pale], 80);
          pen.at(px, roof - 0.38, 1.02, (p) => drawPerson(p, wear, withUmbrella ? { ...STANCES.stand, hands: [[-0.15, -0.5], [0.12, -0.7]], mood: 'smile' } : pick([STANCES.point, STANCES.wave, STANCES.think, STANCES.show], crew[k]), withUmbrella ? { held: [null, (q) => q.at(0, -0.02, 1.12, (u) => umbrella(u, shade, distinct(shade, [toned(look, colors[wrap(col + k + 4, colors.length)], 0.7), pale], 60), true))] } : {}), 0, k > 0, 0.032);
          // One umbrella answers
          if (withUmbrella && k === 0 && crew[5] < gossip) pen.at(px - 0.78, roof - 1.5, 1, (p) => {
            balloon(p, paper, lerpColor(ink, sky, 0.12), 0.25, [0.46, 0.14], 6);
            for (let r = 0; r < 8; r++) p.line(bolt, 0.05, polar(0.12, (r / 8) * TAU), polar(0.2, (r / 8) * TAU));
            p.ball(bolt, 0, 0, 0.1, 0.1, 0, 0.025);
          });
        }
      }
    }
    ctx.restore();
  },
};
