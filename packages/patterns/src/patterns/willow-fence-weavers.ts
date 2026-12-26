import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fenceSize', label: 'Fence Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'weaving', label: 'Weaving (fine to bold)', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'neighbours', label: 'Neighbours', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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
  /** Another head instead of the human one, with a radius of one */
  skull?: (pen: Pen) => void;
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
    if (extra.skull) extra.skull(head);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}
/** Ways to stand and sit. Seats are as high as the hip. */
const STANCES = {
  sit: { hip: [-0.02, -0.02], neck: [0, -0.35], hands: [[0.16, -0.12], [0.2, -0.1]], feet: [[0.27, 0.22], [0.3, 0.24]] },
  walk: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[-0.12, -0.5], [0.18, -0.54]], feet: [[-0.15, -0.03], [0.14, 0]] },
  hold: { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.2, -0.66], [0.24, -0.62]], feet: [[-0.07, 0], [0.09, 0]] },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.98], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.28, -0.96]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
} satisfies Record<string, Pose>;

// ── Animals dressed like people. The head has a radius of one. ─────────

type BeastKind = 'cat' | 'mouse' | 'hedgehog' | 'badger' | 'mole' | 'fox' | 'owl' | 'rabbit' | 'bear' | 'frog' | 'bat' | 'sheep';

interface Coat {
  base: string;
  /** Stripes, prickles, the back of the head */
  mark: string;
  belly: string;
  pink: string;
}

function coatOf(look: Look, kind: BeastKind): Coat {
  const { ink, pale, single } = look;
  const grey = (level: number) => lerpColor(ink, pale, level);
  const hue = (at: number, level: number, blend = 0) => (single ? grey(level) : lerpColor(near(look, at, level), grey(level), blend));
  const pink = single ? grey(0.5) : near(look, 6, 0.66);
  const coats: Record<BeastKind, readonly [string, string, string]> = {
    cat: [hue(30, 0.66), hue(18, 0.4), pale],
    mouse: [hue(30, 0.68, 0.62), hue(30, 0.5, 0.5), grey(0.94)],
    hedgehog: [lerpColor(hue(36, 0.8), pale, 0.4), hue(26, 0.36, 0.4), pale],
    badger: [grey(0.94), grey(0.16), grey(0.62)],
    mole: [hue(250, 0.4, 0.6), grey(0.2), hue(20, 0.7, 0.4)],
    fox: [hue(18, 0.56), hue(14, 0.32), pale],
    owl: [hue(28, 0.5, 0.25), hue(24, 0.32, 0.2), lerpColor(hue(40, 0.82), pale, 0.4)],
    rabbit: [hue(34, 0.78, 0.55), hue(30, 0.6, 0.4), pale],
    bear: [hue(24, 0.42, 0.25), hue(20, 0.26, 0.2), hue(34, 0.72, 0.2)],
    frog: [hue(125, 0.56), hue(140, 0.36), hue(80, 0.84)],
    bat: [hue(280, 0.36, 0.4), hue(280, 0.22, 0.3), hue(330, 0.6, 0.4)],
    sheep: [grey(0.4), pale, grey(0.5)],
  };
  const [base, mark, belly] = coats[kind];
  return { base, mark, belly, pink };
}

/** `turn` moves the face to one side, from -1 to 1. */
function beastHead(pen: Pen, kind: BeastKind, { base, mark, belly, pink }: Coat, turn = 0, mood: Mood = 'smile') {
  const { look } = pen;
  const s = turn * 0.3;
  const both = (draw: (side: number) => void) => [-1, 1].forEach(draw);
  const eyeAt = (side: number): Dot => [s + side * 0.42, -0.06];
  const eyes = (behind: string, size = 0.13, lift = 0) => both((side) => {
    const [x, y] = eyeAt(side);
    const tone = distinct(behind, [look.ink, look.pale], 90);
    if (mood === 'shut' || mood === 'sleep' || mood === 'laugh') {
      const up = mood === 'laugh';
      pen.arc(tone, 0.11, x, y + lift + (up ? 0.08 : -0.06), 0.17, up ? Math.PI + 0.2 : 0.2, up ? TAU - 0.2 : Math.PI - 0.2);
    } else {
      pen.disc(tone, x, y + lift, size, size * 1.25);
      pen.disc(distinct(tone, [look.pale, look.ink], 90), x + size * 0.3, y + lift - size * 0.45, size * 0.36);
    }
  });
  const mouth = (behind: string, y: number, w = 0.17) => {
    const tone = distinct(behind, [look.ink, look.pale], 90);
    if (mood === 'open' || mood === 'laugh') pen.form(tone, (c) => {
      c.moveTo(s * 1.3 - w * 1.2, y);
      c.quadraticCurveTo(s * 1.3, y + 0.06, s * 1.3 + w * 1.2, y);
      c.quadraticCurveTo(s * 1.3, y + w * 2.8, s * 1.3 - w * 1.2, y);
    }, 0);
    else both((side) => pen.arc(tone, 0.085, s * 1.3 + side * w * 0.8, y - 0.02, w * 0.8, 0.1, Math.PI - 0.1));
  };
  const nose = (color: string, y: number, r = 0.14) => pen.ball(color, s * 1.4, y, r, r * 0.76, 0, 0);
  const whiskers = (behind: string) => both((side) => {
    for (const k of [-0.1, 0.12]) pen.line(distinct(behind, [look.ink, look.pale], 90), 0.05, [s + side * 0.62, 0.42 + k * 0.6], [s + side * 1.22, 0.38 + k * 1.8]);
  });
  const skull = (color: string, rx = 1, ry = 0.94) => pen.blob(color, [[0, -ry], [rx * 0.76, -ry * 0.68], [rx, 0.1], [rx * 0.66, 0.78], [0, 0.98], [-rx * 0.66, 0.78], [-rx, 0.1], [-rx * 0.76, -ry * 0.68]]);
  if (kind === 'cat' || kind === 'fox') {
    const tall = kind === 'fox' ? 1.66 : 1.42;
    both((side) => {
      pen.blob(base, [[side * 0.94, -0.1], [side * 0.92, -tall * 0.8], [side * 0.8, -tall], [side * 0.5, -tall * 0.76], [side * 0.14, -0.7]]);
      pen.facet(kind === 'fox' ? mark : pink, [side * 0.82, -0.5], [side * 0.78, -tall + 0.24], [side * 0.36, -0.76]);
    });
    skull(base);
    if (kind === 'fox') both((side) => pen.blob(belly, [[s * 1.3, 0.34], [s + side * 0.5, 0.2], [side * 0.96, 0.24], [side * 0.62, 0.78], [s * 0.6, 0.95]], 0));
    else {
      for (const k of [-1, 0, 1]) pen.line(mark, 0.12, [s * 0.6 + k * 0.24, -0.84], [s * 0.8 + k * 0.17, -0.5]);
      both((side) => pen.line(mark, 0.12, [side * 0.92, 0.16], [side * 0.66, 0.2]));
      pen.disc(belly, s * 1.2, 0.5, 0.42, 0.32);
    }
    eyes(base);
    nose(kind === 'fox' ? look.ink : pink, 0.32, kind === 'fox' ? 0.17 : 0.12);
    mouth(belly, 0.5);
    if (kind === 'cat') whiskers(base);
  } else if (kind === 'mouse') {
    both((side) => {
      pen.ball(base, side * 0.86, -0.82, 0.62);
      pen.disc(pink, side * 0.86, -0.78, 0.38);
    });
    pen.blob(base, [[0, -0.86], [0.76, -0.56], [0.92, 0.1], [0.5 + s, 0.72], [s * 1.4, 0.98], [-0.5 + s, 0.72], [-0.92, 0.1], [-0.76, -0.56]]);
    pen.disc(belly, s * 1.3, 0.6, 0.36, 0.3);
    eyes(base);
    nose(pink, 0.44, 0.17);
    mouth(belly, 0.62, 0.13);
    whiskers(base);
  } else if (kind === 'hedgehog') {
    pen.form(mark, (c) => {
      for (let i = 0; i <= 30; i++) c.lineTo(...polar(i % 2 ? 1.5 : 1.16, Math.PI * (0.78 + (i / 30) * 1.44), 0, 0));
      c.closePath();
    });
    both((side) => pen.ball(base, side * 0.74, -0.5, 0.24));
    pen.blob(base, [[0, -0.42], [0.5, -0.66], [0.88, -0.1], [0.72, 0.56], [s * 0.8, 0.96], [-0.72, 0.56], [-0.88, -0.1], [-0.5, -0.66]]);
    eyes(base);
    both((side) => pen.disc(pink, s + side * 0.56, 0.34, 0.15, 0.1));
    nose(look.ink, 0.38, 0.19);
    mouth(base, 0.6, 0.14);
  } else if (kind === 'badger') {
    both((side) => {
      pen.ball(mark, side * 0.78, -0.72, 0.32);
      pen.disc(belly, side * 0.78, -0.7, 0.15);
    });
    skull(base);
    both((side) => pen.blob(mark, [[side * 0.3 + s * 0.4, -0.92], [side * 0.72, -0.6], [side * 0.72 + s * 0.8, 0], [side * 0.3 + s * 1.2, 0.46], [side * 0.2 + s, -0.1]], 0));
    eyes(mark, 0.11);
    nose(look.ink, 0.5, 0.2);
    mouth(base, 0.68);
  } else if (kind === 'mole') {
    skull(base, 0.96);
    pen.blob(belly, [[s * 0.8 - 0.3, 0.06], [s * 0.8 + 0.3, 0.06], [s * 1.3 + 0.36, 0.5], [s * 1.2, 0.8], [s * 1.3 - 0.36, 0.5]]);
    pen.ball(pink, s * 1.8, 0.24, 0.3, 0.24);
    eyes(base, 0.09, -0.14);
    mouth(belly, 0.56, 0.12);
  } else if (kind === 'owl') {
    both((side) => pen.blob(base, [[side * 0.3, -0.8], [side * 0.86, -1.4], [side * 1, -0.3]]));
    skull(base, 1.04, 0.96);
    both((side) => pen.ball(belly, s + side * 0.42, -0.02, 0.47, 0.5, 0, 0.07));
    eyes(belly, 0.2);
    pen.poly(look.single ? look.pale : near(look, 42, 0.72), [[s * 1.3 - 0.17, 0.16], [s * 1.3 + 0.17, 0.16], [s * 1.4, 0.56]], 0.07);
    for (const k of [-0.36, 0, 0.36]) pen.arc(mark, 0.08, k + s * 0.5, 0.66, 0.14, 0.2, Math.PI - 0.2);
  } else if (kind === 'rabbit') {
    both((side) => {
      pen.limb(base, [[side * 0.36, -0.6], [side * 0.5, -1.4], [side * 0.66, -2.05]], [0.24, 0.32, 0.2]);
      pen.limb(pink, [[side * 0.4, -0.9], [side * 0.5, -1.4], [side * 0.63, -1.9]], [0.1, 0.15, 0.08], 0);
    });
    skull(base, 0.92);
    pen.disc(belly, s * 1.2, 0.5, 0.4, 0.3);
    eyes(base);
    nose(pink, 0.32, 0.13);
    mouth(belly, 0.48);
  } else if (kind === 'bear') {
    both((side) => {
      pen.ball(base, side * 0.76, -0.76, 0.38);
      pen.disc(belly, side * 0.76, -0.74, 0.2);
    });
    skull(base, 1.02);
    pen.ball(belly, s * 1.2, 0.42, 0.46, 0.36, 0, 0);
    eyes(base);
    nose(look.ink, 0.28, 0.18);
    mouth(belly, 0.5, 0.14);
  } else if (kind === 'frog') {
    both((side) => pen.ball(base, side * 0.56, -0.7, 0.4));
    pen.blob(base, [[0, -0.6], [0.7, -0.5], [1.18, 0.2], [0.7, 0.8], [0, 0.92], [-0.7, 0.8], [-1.18, 0.2], [-0.7, -0.5]]);
    both((side) => {
      const lid = mood === 'shut' || mood === 'sleep';
      pen.disc(lid ? mark : look.pale, side * 0.56 + s * 0.2, -0.72, 0.25);
      if (!lid) pen.disc(look.ink, side * 0.56 + s * 0.5, -0.72, 0.13);
    });
    if (mood === 'open' || mood === 'laugh') pen.form(distinct(base, [look.ink, look.pale], 90), (c) => {
      c.moveTo(-0.74, 0.16);
      c.quadraticCurveTo(0, 0.4, 0.74, 0.16);
      c.quadraticCurveTo(0, 1.16, -0.74, 0.16);
    }, 0);
    else pen.arc(distinct(base, [look.ink, look.pale], 90), 0.1, 0, -0.22, 0.8, 0.2 * Math.PI, 0.8 * Math.PI);
  } else if (kind === 'bat') {
    both((side) => {
      pen.blob(base, [[side * 0.2, -0.7], [side * 0.74, -1.56], [side * 1.16, -1.5], [side * 1.1, -0.5], [side * 0.8, 0]]);
      pen.blob(belly, [[side * 0.5, -0.7], [side * 0.82, -1.26], [side * 0.98, -1.2], [side * 0.88, -0.5]], 0);
    });
    skull(base, 0.92, 0.84);
    eyes(base);
    pen.ball(belly, s * 1.3, 0.34, 0.26, 0.2, 0, 0.06);
    mouth(base, 0.56, 0.16);
    if (mood !== 'shut' && mood !== 'sleep') both((side) => pen.facet(look.pale, [s * 1.3 + side * 0.08, 0.58], [s * 1.3 + side * 0.22, 0.58], [s * 1.3 + side * 0.15, 0.78]));
  } else {
    for (const side of [-1, 1]) pen.limb(base, [[side * 0.7, -0.1], [side * 1.4, 0.16]], [0.2, 0.17]);
    pen.blob(base, [[0, -0.7], [0.7, -0.4], [0.66, 0.4], [0.4 + s, 0.94], [-0.4 + s, 0.94], [-0.66, 0.4], [-0.7, -0.4]]);
    for (let i = 0; i < 7; i++) pen.ball(mark, ...polar(0.76, Math.PI * (1.02 + i * 0.16), 0, -0.3), 0.32);
    pen.disc(mark, 0, -0.7, 0.62, 0.4);
    eyes(base);
    nose(belly, 0.5, 0.16);
    mouth(base, 0.68, 0.14);
  }
}

// ── The stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Strong colours, or tones when the palette has one colour only */
  colors: string[];
  halfX: number;
  halfY: number;
}

/** Fills the ground and puts the origin into the middle. The pattern calls `ctx.restore()` at its end. */
function openStage(ctx: Ctx, options: PatternOptions, granularity: number, share: number, smallest: number, rim: number): Stage {
  const { bg, fgColors } = setupPatternRender(ctx, options);
  const look = lookOf(bg, fgColors);
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), look, colors: look.brights, halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

/** A small animal that sits upright, one unit tall with its feet on y = 0 */
function sittingBeast(pen: Pen, kind: BeastKind, mood: Mood = 'smile', turn = 0.5, extra?: (pen: Pen) => void) {
  const coat = coatOf(pen.look, kind);
  if (kind === 'cat' || kind === 'fox') pen.limb(kind === 'fox' ? coat.base : coat.mark, [[-0.2, -0.08], [-0.5, -0.06], [-0.62, -0.3], [-0.5, -0.5]], kind === 'fox' ? [0.08, 0.13, 0.14, 0.05] : [0.06, 0.07, 0.07, 0.05]);
  if (kind === 'mouse') pen.limb(coat.pink, [[-0.2, -0.04], [-0.5, -0.02], [-0.66, -0.2]], [0.035, 0.03, 0.015]);
  pen.blob(kind === 'hedgehog' ? coat.mark : coat.base, [[0, -0.66], [0.2, -0.5], [0.3, -0.16], [0.22, 0], [-0.22, 0], [-0.32, -0.18], [-0.2, -0.5]]);
  pen.disc(coat.belly, 0.05, -0.22, 0.15, 0.2);
  for (const side of [-1, 1]) pen.ball(coat.base, 0.06 + side * 0.13, -0.035, 0.1, 0.055);
  extra?.(pen);
  pen.at(0.02, -0.7, 0.26, (head) => beastHead(head, kind, coat, turn, mood), 0, false, 0.12);
}

// ── Weaving: rods are cut into pieces, and every piece knows how far in front it lies ─────────

interface Piece {
  points: readonly Dot[];
  /** Below 0 behind the posts, above 0 in front of them */
  z: number;
  color: string;
  w: number;
}

/** Cuts one rod into pieces. `at` gives its place for t from 0 to 1, `z` its depth. */
function rod(pieces: Piece[], color: string, w: number, count: number, at: (t: number) => Dot, z: (t: number) => number) {
  for (let i = 0; i < count; i++) {
    const [t0, t1] = [i / count, (i + 1) / count];
    pieces.push({ points: [at(t0 - 0.012 / count), at((t0 + t1) / 2), at(t1 + 0.012 / count)], z: z((t0 + t1) / 2), color, w });
  }
}

function drawPieces(pen: Pen, pieces: readonly Piece[], line: string) {
  const { ctx, look, pixel } = pen;
  const rim = Math.max(0.011, 1.1 / pixel);
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  const stroke = (color: string, w: number, [a, b, d]: readonly Dot[]) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(...a);
    // Through the middle point
    ctx.quadraticCurveTo(2 * b[0] - (a[0] + d[0]) / 2, 2 * b[1] - (a[1] + d[1]) / 2, ...d);
    ctx.stroke();
  };
  for (const { points, color, w } of [...pieces].sort((p, q) => p.z - q.z)) {
    const [a, b, d] = points;
    const long = Math.hypot(d[0] - a[0], d[1] - a[1]) || 1;
    // The colour is a little longer than the dark rim, so pieces of one rod join without a seam
    const more = Math.min(0.2, (rim * 1.2) / long);
    const longer = [between(a, d, -more), b, between(d, a, -more)];
    stroke(line, w + rim * 2, points);
    stroke(color, w, longer);
    if (w * pixel > 9) {
      const n = Math.atan2(d[1] - a[1], d[0] - a[0]) + Math.PI / 2;
      const side = (by: number) => longer.map(([x, y]): Dot => polar(w * by, n, x, y));
      stroke(lerpColor(color, look.ink, 0.34), w * 0.085, side(-0.16));
      stroke(lerpColor(color, look.ink, 0.34), w * 0.085, side(0.18));
      stroke(lerpColor(color, look.pale, 0.42), w * 0.1, side(-0.34));
    }
  }
}

function leaf(c: Ctx, x: number, y: number, long: number, angle: number) {
  const tip = polar(long, angle, x, y);
  c.moveTo(x, y);
  c.quadraticCurveTo(...polar(long * 0.55, angle - 0.42, x, y), ...tip);
  c.quadraticCurveTo(...polar(long * 0.55, angle + 0.42, x, y), x, y);
}

/** A living twig with narrow leaves */
function twig(pen: Pen, wood: string, green: string, x: number, y: number, long: number, angle: number, bend: number) {
  const at = (t: number): Dot => polar(long * t, angle + bend * t, x, y);
  pen.curve(wood, 0.016, [at(0), at(0.5), at(1)]);
  pen.form(green, (c) => {
    for (let k = 1; k <= 5; k++) for (const side of [-1, 1]) leaf(c, ...at(k / 5.4), 0.1, angle + bend * (k / 5) + side * 0.75);
    leaf(c, ...at(0.96), 0.1, angle + bend);
  }, 0.008);
}

type Weave = 'plain' | 'twill' | 'double' | 'wave' | 'braid' | 'lattice' | 'rings' | 'arrow';
const WEAVES: readonly Weave[] = ['plain', 'braid', 'twill', 'rings', 'wave', 'lattice', 'double', 'arrow'];

/** All rods of one field between x = 0 and `wide`, from the ground up to `-tall` */
function weave(kind: Weave, wide: number, tall: number, posts: number, bold: number, tones: readonly string[]): Piece[] {
  const pieces: Piece[] = [];
  const gap = wide / posts;
  const tone = (k: number) => tones[wrap(k, tones.length)];
  /** Rods that run across, each in front of some of the posts */
  const across = (rows: number, front: (i: number, j: number) => boolean, lift: (t: number, j: number) => number, w: number) => {
    for (let j = 0; j < rows; j++) {
      const y = -tall * ((j + 0.5) / rows);
      rod(pieces, tone(j), w, posts * 2, (t) => [t * wide, y + lift(t, j)], (t) => {
        const i = Math.round((t * wide) / gap - 0.5);
        const mid = Math.abs((t * wide) / gap - 0.5 - i) > 0.26;
        return (front(i, j) ? 1 : -1) * (mid ? 0.5 : 1);
      });
    }
  };
  const fit = (size: number) => Math.max(3, Math.round(tall / (size * bold)));
  if (kind === 'plain') across(fit(0.125), (i, j) => wrap(i + j, 2) === 0, () => 0, (tall / fit(0.125)) * 0.84);
  else if (kind === 'twill') across(fit(0.108), (i, j) => wrap(i + j, 4) < 2, () => 0, (tall / fit(0.108)) * 0.84);
  else if (kind === 'double') across(fit(0.095), (i, j) => wrap(i + Math.floor(j / 2), 2) === 0, () => 0, (tall / fit(0.095)) * 0.86);
  else if (kind === 'wave') across(fit(0.13), (i, j) => wrap(i + j, 2) === 0, (t) => Math.sin(t * TAU * 1.5) * 0.045, (tall / fit(0.13)) * 0.82);
  else if (kind === 'arrow') across(fit(0.11), (i, j) => wrap(i < posts / 2 ? i + j : i - j, 4) < 2, () => 0, (tall / fit(0.11)) * 0.84);
  else if (kind === 'braid') {
    const braids = bold > 1.15 ? 1 : 2;
    for (let b = 0; b < braids; b++) {
      const y = -tall * ((b + 0.5) / braids);
      const swing = (tall / braids) * 0.3;
      for (let k = 0; k < 3; k++) {
        const phase = (k * TAU) / 3 + b * 1.1;
        const turns = braids === 1 ? 1.5 : 2;
        rod(pieces, tone(k + b * 2), (tall / braids) * 0.25, 40, (t) => [t * wide, y + Math.sin(t * TAU * turns + phase) * swing], (t) => 2 + Math.sin(2 * (t * TAU * turns + phase)));
      }
    }
  } else if (kind === 'lattice') {
    const across2 = bold > 1.1 ? 4 : 6;
    const step = wide / across2;
    const rise = tall / 2;
    for (const way of [1, -1]) for (let m = -2; m < across2 + 2; m++) {
      // Each rod climbs through the field; crossings sit at every half step
      const from = m * step + (way < 0 ? step : 0);
      const count = 8;
      rod(pieces, tone(way > 0 ? m * 2 : m * 2 + 1), 0.066 * bold, count, (t) => {
        const x = from + way * t * step * 2;
        return [Math.max(0, Math.min(wide, x)), -t * rise * 2 * 0.98];
      }, (t) => {
        // The number of the crossing that this piece is part of
        const n = Math.round(t * 4 - 0.5 + 0.5);
        return 2 + (wrap(n + (way > 0 ? 0 : 1), 2) ? 0.5 : -0.5);
      });
    }
    return pieces.filter(({ points }) => Math.abs(points[2][0] - points[0][0]) > 0.004);
  } else {
    const count = bold > 1.1 ? 5 : 6;
    const r = wide / (count * 1.26 + 0.74) / 1.0;
    const rows = Math.max(1, Math.round(tall / (r * 2.2)));
    for (let b = 0; b < rows; b++) for (let k = 0; k < count; k++) {
      const [x, y] = [r * 1.02 + k * r * 1.26 * ((wide - r * 2.04) / (r * 1.26 * (count - 1))), -tall * ((b + 0.5) / rows)];
      rod(pieces, tone(k + b), 0.062 * bold, 16, (t) => polar(Math.min(r, tall / rows / 2) - 0.04, t * TAU, x, y), (t) => 2 - Math.sign(Math.cos(t * TAU) * Math.sin(t * TAU)) * 0.5);
    }
  }
  return pieces;
}

/** Where people look over the fence; no twigs grow there */
const HEADS: readonly (readonly number[])[] = [[0.46, 1.18], [0.64, 0.8, 0.96, 1.3], [0.36, 1.26], [0.46, 1.18, 0.7, 1.0], [0.8]];

// scheme-mode: semantic
export const willowFenceWeavers: PatternGenerator = {
  name: 'willow-fence-weavers',
  displayName: 'Willow Fence Weavers',
  description:
    'A fence of living willow that does not hold still. It has a braid now and grows leaves, one weaver has woven herself in, a hedgehog asked for a door, a post is in bloom, and two neighbours have woven a bench into it, so it is not a border any more.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const fenceSize = getParam(options, paramDefs, 'fenceSize');
    const weaving = getParam(options, paramDefs, 'weaving');
    const neighbours = getParam(options, paramDefs, 'neighbours');
    const { pen, look, colors, halfX, halfY } = openStage(ctx, options, getParam(options, paramDefs, 'granularity'), 0.52, 132, 0.012);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstWeave, firstScene] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    const line = ink;
    const [wide, high] = [1.72, 1.32];
    const [offX, offY] = [(slideX - 0.5) * wide, 0.48 + (slideY - 0.5) * 0.4];
    const reach = halfX + 0.1;
    const tall = 0.62 * fenceSize;
    const posts = 6;
    const grey = (level: number) => lerpColor(ink, pale, level);
    const hue = (at: number, level: number, blend = 0.1) => (single ? grey(level) : lerpColor(near(look, at, level), grey(level), blend));
    const green = single ? grey(night ? 0.62 : 0.3) : near(look, 125, night ? 0.5 : 0.42);
    const bark = hue(26, 0.36);
    const pink = single ? grey(0.9) : near(look, 340, 0.68);
    const gold = single ? grey(0.8) : near(look, 44, 0.74);
    const red = single ? grey(0.42) : near(look, 6, 0.5);
    const rods = [hue(40, 0.64), hue(24, 0.5), hue(80, 0.54), hue(12, 0.44), hue(48, 0.76), hue(130, 0.42)];

    for (let row = Math.floor((-halfY - offY) / high) - 1; row <= Math.ceil((halfY - offY) / high) + 1; row++) {
      const base = offY + row * high;
      if (base - high > halfY || base + 0.4 < -halfY) continue;
      const shift = offX + wrap(row, 2) * wide * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / wide - 0.6), Math.ceil((halfX - shift) / wide + 0.6)];
      const far = base - high + 0.2;
      const meadow = single ? grey(night ? 0.2 : 0.88 - wrap(row, 2) * 0.05) : lerpColor(toned(look, near(look, [105, 60, 160][wrap(row, 3)], 0.6), night ? 0.26 : 0.8), night ? ink : pale, night ? 0.1 : 0.2);
      const soil = lerpColor(meadow, single ? ink : bark, night ? 0.4 : 0.34);

      // Gardens behind the fence, with beds, hills of bean poles and small trees
      pen.form(meadow, (c) => {
        for (let x = -reach; x <= reach + 0.08; x += 0.08) c.lineTo(x, far + Math.sin((x - shift) * 3.65) * 0.03);
        c.lineTo(reach + 0.1, base + 0.2);
        c.lineTo(-reach, base + 0.2);
      }, 0.01, soil);
      for (let i = Math.floor((-reach - shift) / 0.86) - 1; i * 0.86 + shift < reach + 0.9; i++) {
        const own = rolls(cellAt(row, i, 2), 4);
        const x = shift + i * 0.86;
        const y = base - tall - 0.02;
        if (wrap(i, 2)) {
          // A round tree with fruit
          const crown = lerpColor(green, meadow, 0.34);
          pen.box(lerpColor(bark, meadow, 0.3), x + 0.27, y - 0.26, 0.05, 0.3, 0);
          pen.form(crown, (c) => {
            for (const [dx, dy, r] of [[0.12, -0.32, 0.12], [0.44, -0.32, 0.12], [0.2, -0.44, 0.13], [0.38, -0.45, 0.13], [0.29, -0.33, 0.15]]) {
              c.moveTo(x + dx + r, y + dy);
              c.arc(x + dx, y + dy, r, 0, TAU);
            }
          });
          pen.form(lerpColor(own[0] < 0.5 ? red : gold, meadow, 0.12), (c) => {
            for (const [dx, dy] of [[0.12, -0.34], [0.24, -0.46], [0.3, -0.32], [0.4, -0.42], [0.46, -0.3], [0.2, -0.25]]) {
              c.moveTo(x + dx + 0.024, y + dy);
              c.arc(x + dx, y + dy, 0.024, 0, TAU);
            }
          }, 0.007);
        } else {
          // Beans on poles
          for (const k of [0, 1, 2]) {
            const px = x + 0.12 + k * 0.17;
            pen.line(lerpColor(bark, meadow, 0.3), 0.016, [px - 0.07, y], [px, y - 0.42]);
            pen.line(lerpColor(bark, meadow, 0.3), 0.016, [px + 0.07, y], [px, y - 0.42]);
            pen.form(lerpColor(green, meadow, 0.24), (c) => {
              for (let j = 0; j < 7; j++) leaf(c, px + (j % 2 ? 0.03 : -0.03), y - 0.05 - j * 0.05, 0.075, j % 2 ? -0.5 : Math.PI + 0.5);
            }, 0.006);
          }
        }
      }

      const cells = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        return { col, x: shift + col * wide, scene: wrap(col + row * 3 + Math.floor(firstScene * 5), 5), crowd: rolls(crowdAt(row, col), 12), own: rolls(cellAt(row, col), 20) };
      });
      const personOf = (col: number, k: number, behind: string, more: Partial<Wear> = {}): Wear => {
        const wear = wearOf(look, crowdAt(row, col, k + 1), behind, colors.map((color) => toned(look, color, single ? 0.4 : 0.44)));
        const hat = (['straw', 'none', 'scarf', 'none', 'cap'] as const)[wrap(col * 2 + k + row, 5)];
        return { ...wear, sleeve: 0.95, hat, hatColor: distinct(wear.hair, [hat === 'straw' ? gold : red, pale, gold], 80), ...more };
      };

      // Those who stand behind the fence and look over it
      for (const { col, x, scene, crowd, own } of cells) {
        const over = (k: number, dx: number, size: number, pose: Pose, extra: Extras = {}, mirror = false) => {
          if (crowd[k] < neighbours) pen.at(x + dx, base - tall + 0.4 * size + (1 - fenceSize) * 0.1, size, (p) => drawPerson(p, personOf(col, k, meadow), pose, extra), 0, mirror, 0.03);
        };
        const willow = (long: number, turn: number): ((pen: Pen) => void) => (q) => {
          q.curve(line, 0.045, [polar(long * 0.4, turn + Math.PI), [0, 0], polar(long, turn - 0.2)]);
          q.curve(rods[0], 0.028, [polar(long * 0.4, turn + Math.PI), [0, 0], polar(long, turn - 0.2)]);
          q.form(green, (c) => {
            for (const t of [0.6, 0.75, 0.9]) for (const side of [-1, 1]) leaf(c, ...polar(long * t, turn - 0.15 * t), 0.09, turn + side * 0.8);
          }, 0.012);
        };
        if (scene === 0 || scene === 3) {
          over(0, 0.42, 0.74, { ...STANCES.hold, hands: [[0.2, -0.62], [0.3, -0.7]], mood: 'laugh' }, { held: [null, willow(0.5, -0.5)] });
          over(1, 1.22, 0.74, { ...STANCES.hold, hands: [[0.14, -0.6], [0.3, -0.62]] }, scene === 3 ? { held: [null, (q) => q.box(gold, -0.03, -0.1, 0.12, 0.11, [0, 0, 0.04, 0.04], 0.022)] } : {}, true);
        } else if (scene === 1) over(2, 1.34, 0.72, { ...STANCES.wave, hands: [[-0.12, -0.52], [0.2, -1.04]] }, {});
        else if (scene === 2) {
          over(3, 0.36, 0.56, { ...STANCES.wave }, {});
          over(4, 1.2, 0.74, { ...STANCES.hold, hands: [[0.2, -0.62], [0.3, -0.74]] }, { held: [null, willow(0.44, -0.9)] }, own[2] < 0.5);
        } else {
          over(5, 0.8, 0.74, { ...STANCES.point, mood: 'laugh' }, {}, own[3] < 0.5);
        }
      }

      // Ground in front of the fence
      pen.form(soil, (c) => {
        for (let x = -reach; x <= reach + 0.06; x += 0.06) c.lineTo(x, base - 0.02 + Math.sin((x - shift) * 7.3) * 0.008);
        c.lineTo(reach + 0.1, base + 0.3);
        c.lineTo(-reach, base + 0.3);
      }, 0);

      // The fence, field by field
      for (const { col, x, scene, crowd, own } of cells) {
        const serial = col + row * 3 + Math.floor(firstWeave * 8);
        const kind = scene === 1 ? (['wave', 'plain', 'double'] as const)[wrap(serial, 3)] : WEAVES[wrap(serial, 8)];
        const start = Math.floor(own[0] * 6);
        const tones = Array.from({ length: 5 }, (_, k) => lerpColor(rods[wrap(start + k * (own[1] < 0.5 ? 1 : 2), rods.length)], ink, night ? 0.1 : 0));
        pen.at(x, base, 1, (fence) => {
          const pieces = weave(kind, wide, tall, posts, weaving, tones);
          const gap = wide / posts;
          drawPieces(fence, pieces.filter(({ z }) => z < 0), line);
          for (let i = 0; i < posts; i++) {
            const px = (i + 0.5) * gap;
            const post = lerpColor(bark, pale, 0.1);
            fence.box(post, px - 0.036, -tall - 0.045, 0.072, tall + 0.07, 0.012);
            fence.flat(lerpColor(post, pale, 0.3), px - 0.022, -tall - 0.03, 0.016, tall + 0.05);
            fence.ball(lerpColor(post, pale, 0.44), px, -tall - 0.045, 0.037, 0.018);
          }
          if (scene === 1 && crowd[6] < neighbours) {
            // One weaver has woven herself in
            fence.at(0.8, 0.03, 1.02 * fenceSize, (p) => drawPerson(p, personOf(col, 6, tones[0], { legs: 'trousers', hat: 'none', style: 5, build: 1.05, top: distinct(tones[0], [red, single ? pale : near(look, 215, 0.4), pale], 90) }), { ...STANCES.wave, hands: [[-0.36, -0.96], [0.36, -0.92]], feet: [[-0.12, 0], [0.12, 0]], mood: 'laugh' }), 0, false, 0.026);
          }
          drawPieces(fence, pieces.filter(({ z }) => z >= 0), line);
          // A rim on top, bound with twigs
          fence.limb(lerpColor(rods[1], pale, 0.1), [[-0.02, -tall + 0.005], [wide / 2, -tall - 0.006], [wide + 0.02, -tall + 0.005]], [0.021, 0.021, 0.021]);
          for (let i = 0; i < posts; i++) for (const dx of [-0.014, 0.014]) fence.line(line, 0.009, [(i + 0.5) * gap + dx, -tall - 0.022], [(i + 0.5) * gap + dx + 0.012, -tall + 0.028]);
          // It is alive
          const heads = HEADS[scene];
          for (let k = 0; k < 5; k++) if (!heads.some((h) => Math.abs(h - (Math.floor(own[4 + k] * posts) + (k % 2 ? 1 : 0.02)) * gap) < 0.17)) twig(fence, bark, green, (Math.floor(own[4 + k] * posts) + (k % 2 ? 1 : 0.02)) * gap, -tall, 0.15 + own[9 + k] * 0.1, -Math.PI / 2 + (own[14 + k] - 0.5) * 1.3, (own[14 + k] - 0.5) * 0.9);

          if (scene === 2) {
            // The door of the hedgehog
            const [dx, r] = [0.86, 0.2];
            const door = (c: Ctx) => {
              c.moveTo(dx - r, 0.02);
              c.lineTo(dx - r, -0.17);
              c.arc(dx, -0.17, r, Math.PI, TAU);
              c.lineTo(dx + r, 0.02);
              c.closePath();
            };
            fence.form(rods[4], (c) => {
              c.moveTo(dx - r - 0.05, 0.02);
              c.lineTo(dx - r - 0.05, -0.17);
              c.arc(dx, -0.17, r + 0.05, Math.PI, TAU);
              c.lineTo(dx + r + 0.05, 0.02);
              c.closePath();
            });
            fence.form(lerpColor(meadow, pale, night ? 0.26 : 0.4), door);
            fence.at(dx - 0.01, 0.03, 0.4, (p) => sittingBeast(p, 'hedgehog', 'laugh', 0.4), 0, false, 0.034);
            fence.at(dx + r + 0.03, 0.02, 1, (p) => {
              p.poly(red, [[0, 0], [0, -0.2], [0.03, -0.3], [0.1, -0.33], [0.1, 0.03]]);
              p.ball(gold, 0.07, -0.13, 0.014);
            });
          }
          if (scene === 3) {
            // The bench of the two neighbours
            fence.box(rods[0], 0.4, -0.27, 0.92, 0.06, 0.02);
            for (const bx of [0.46, 1.22]) for (const side of [0, 1]) fence.limb(rods[1 + side], [[bx + side * 0.05, -0.21], [bx + 0.03 - side * 0.03, -0.1], [bx + side * 0.05, 0.05]], [0.018, 0.018, 0.018]);
            for (const [k, bx, mirror] of [[7, 0.64, false], [8, 1.06, true]] as const) if (crowd[k] < neighbours) fence.at(bx, -0.275, 0.68, (p) => drawPerson(p, personOf(col, k, tones[0], { top: distinct(tones[0], [k % 2 ? red : single ? pale : near(look, 215, 0.4), pale, ink], 90), build: k % 2 ? 1.25 : 1 }), { ...STANCES.sit, hands: [[0.16, -0.2], [0.24, -0.24]], feet: [[0.22, 0.42], [0.27, 0.43]], mood: k % 2 ? 'laugh' : 'smile' }, { held: [null, (q) => q.box(gold, -0.03, -0.08, 0.1, 0.09, [0, 0, 0.03, 0.03], 0.02)] }), 0, mirror, 0.03);
          }
        });
        // A thick post between two fields, one of them in bloom
        const bloom = wrap(col + row, 3) === 0;
        pen.box(lerpColor(bark, ink, 0.12), x - 0.055, base - tall - 0.1, 0.11, tall + 0.13, 0.02);
        pen.flat(lerpColor(bark, pale, 0.3), x - 0.03, base - tall - 0.07, 0.024, tall + 0.07);
        pen.ball(lerpColor(bark, pale, 0.44), x, base - tall - 0.1, 0.056, 0.026);
        if (bloom) {
          for (const [k, angle] of [-2.4, -1.9, -1.5, -1.1, -0.7].entries()) twig(pen, bark, green, x, base - tall - 0.08, 0.2 + (k % 2) * 0.05, angle, 0);
          for (const [dx, dy, r] of [[-0.02, -0.16, 0.055], [-0.14, -0.24, 0.05], [0.12, -0.25, 0.052], [0.0, -0.32, 0.056], [0.03, 0.14, 0.045], [-0.04, 0.3, 0.05], [0.04, 0.46, 0.042], [-0.2, -0.13, 0.04], [0.2, -0.13, 0.04]]) {
            const y = base - tall + dy;
            pen.form(pink, (c) => {
              for (let k = 0; k < 5; k++) {
                const [px, py] = polar(r * 0.62, (k / 5) * TAU + dx * 9, x + dx, y);
                c.moveTo(px + r * 0.5, py);
                c.arc(px, py, r * 0.5, 0, TAU);
              }
            }, 0.008);
            pen.disc(gold, x + dx, y, r * 0.34);
          }
        }
      }

      // In front: weavers with bundles, beds and animals
      for (const { col, x, scene, crowd, own } of cells) {
        const y = base + 0.15;
        const cabbage = (dx: number, tone: string) => pen.at(x + dx, y - 0.02, 0.1, (p) => {
          for (const [px, py, r] of [[-0.6, 0, 0.5], [0.6, 0, 0.5], [0, -0.1, 0.72]]) p.ball(tone, px, py - 0.3, r, r * 0.8);
          p.curve(light(look, tone, 0.4), 0.09, [[0, 0.1], [-0.05, -0.4], [0.1, -0.7]]);
        }, 0, false, 0.09);
        const flowers = (dx: number) => {
          for (const k of [0, 1, 2]) {
            const fx = x + dx + k * 0.07;
            pen.line(green, 0.014, [fx, y], [fx + 0.01, y - 0.14 - (k % 2) * 0.05]);
            pen.ball([red, pale, pink][k], fx + 0.01, y - 0.16 - (k % 2) * 0.05, 0.032, 0.032, 0, 0.009);
            pen.disc(gold, fx + 0.01, y - 0.16 - (k % 2) * 0.05, 0.012);
          }
        };
        if (scene === 0) {
          // Kneels and weaves the lowest rod
          if (crowd[9] < neighbours) pen.at(x + 0.98, y - 0.02, 0.66, (p) => drawPerson(p, personOf(col, 9, rods[0], { legs: 'trousers' }), { hip: [-0.12, -0.2], neck: [0.02, -0.5], hands: [[0.2, -0.36], [0.26, -0.26]], feet: [[-0.3, -0.02], [0.06, 0]], legs: [-1, -1], mood: 'smile' }, {
            held: [null, (q) => {
              q.curve(line, 0.044, [[-0.3, 0.12], [0, 0], [0.4, -0.06]]);
              q.curve(rods[4], 0.028, [[-0.3, 0.12], [0, 0], [0.4, -0.06]]);
            }],
          }), 0, own[2] < 0.5, 0.032);
          cabbage(0.3, green);
          cabbage(0.5, lerpColor(green, gold, 0.3));
        } else if (scene === 1) {
          pen.at(x + 0.32, y, 0.34, (p) => sittingBeast(p, 'cat', 'sleep', 0.5), 0, own[3] < 0.5, 0.04);
          flowers(1.24);
        } else if (scene === 2) {
          flowers(0.3);
          cabbage(1.42, green);
        } else if (scene === 3) {
          pen.at(x + 0.24, y, 0.28, (p) => sittingBeast(p, 'rabbit', 'smile', 0.6), 0, false, 0.045);
        } else {
          // Brings a bundle
          if (crowd[10] < neighbours) pen.at(x + 0.62, y, 0.7, (p) => drawPerson(p, personOf(col, 10, rods[0]), { ...STANCES.walk, hands: [[0.16, -0.62], [0.22, -0.66]] }, {
            back: (q) => q.at(-0.02, 0.06, 1, (b) => {
              for (let k = 0; k < 6; k++) {
                b.line(line, 0.05, [-0.34, 0.02 + k * 0.022], [0.3, -0.1 + k * 0.03]);
                b.line(rods[k], 0.034, [-0.34, 0.02 + k * 0.022], [0.3, -0.1 + k * 0.03]);
              }
            }),
          }), 0, own[2] < 0.5, 0.03);
          if (crowd[11] < neighbours) pen.at(x + 1.2, y, 0.5, (p) => drawPerson(p, personOf(col, 11, rods[0], { child: true }), { ...STANCES.run }, {}), 0, own[3] < 0.5, 0.035);
          cabbage(0.22, green);
        }
      }
    }
    ctx.restore();
  },
};
