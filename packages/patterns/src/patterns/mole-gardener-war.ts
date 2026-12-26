import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lawnSize', label: 'Lawn Size', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tunnels', label: 'Tunnels', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'peace', label: 'Peace', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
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
const PRINTS: readonly Print[] = ['stripes', 'dots', 'zigzag', 'checks', 'diamonds', 'scales', 'bars', 'stars', 'waves', 'flowers', 'rings', 'tartan', 'crosses'];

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

/** An outline with ornament inside */
function printed(pen: Pen, base: string, trace: (c: Ctx) => void, area: Area, print: Print, color: string, size: number, second = color) {
  pen.form(base, trace);
  pen.clip(trace, () => printArea(pen, print, area, color, size, second));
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

/** The palette's colour closest to a hue, with one brightness for light palettes and one for dark ones */
const toner = (look: Look) => (hue: number, day: number, dark = day) => near(look, hue, look.night ? dark : day);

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

/** A five-petalled flower */
function bloom(pen: Pen, petal: string, heart: string, x: number, y: number, r: number, petals = 6, turn = 0) {
  pen.form(petal, (c) => {
    for (let i = 0; i < petals; i++) {
      const [px, py] = polar(r * 0.62, (i / petals) * TAU + turn, x, y);
      c.moveTo(px + r * 0.42, py);
      c.arc(px, py, r * 0.42, 0, TAU);
    }
  });
  pen.disc(petal, x, y, r * 0.6);
  pen.ball(heart, x, y, r * 0.3, undefined, 0, pen.rim * 0.5);
}

/** Middle of the hole in the vault */
const HOLE = -1.09;

/** The sun is the same for everybody: so far a beam moves aside for each unit it falls */
const SLOPE = 0.46;

/** Where the beam through the hole of a bay has got to at this height */
const along = (y: number) => (y - HOLE) * SLOPE;

interface Estate {
  look: Look;
  sky: string;
  grass: readonly [string, string];
  soil: readonly string[];
  hollow: string;
  root: string;
  carrot: string;
  leaf: string;
  gold: string;
  wood: string;
  glow: string;
  worm: string;
  cloths: readonly string[];
}

// ── Moles, about 0.9 high, on y = 0, looking to the right ─────────

type Pit = 'smile' | 'shut' | 'laugh' | 'oh';

function moleHead(pen: Pen, coat: Coat, mood: Pit, glasses: boolean, hat: number, color: string) {
  const { look } = pen;
  const { ink } = look;
  pen.blob(coat.base, [[-0.24, 0.12], [-0.25, -0.1], [-0.08, -0.25], [0.14, -0.2], [0.34, -0.04], [0.4, 0.05], [0.26, 0.16], [0, 0.2]]);
  pen.blob(coat.soft, [[0.12, 0.02], [0.3, -0.02], [0.4, 0.05], [0.28, 0.15], [0.08, 0.17]], 0);
  pen.ball(coat.pink, 0.41, 0.02, 0.06, 0.052);
  const mark = distinct(coat.soft, [ink, look.pale], 90);
  if (mood === 'laugh' || mood === 'oh') pen.disc(mark, 0.23, 0.1, 0.035, mood === 'oh' ? 0.045 : 0.03);
  else pen.arc(mark, 0.018, 0.24, 0.06, 0.05, 0.4, Math.PI - 0.4);
  if (glasses) {
    pen.line(ink, 0.024, [-0.18, -0.06], [0.06, -0.06]);
    pen.ball(light(look, color, 0.62), 0.12, -0.06, 0.078, undefined, 0, 0.02);
  }
  const eye = distinct(glasses ? look.pale : coat.base, [ink, look.pale], 90);
  if (mood === 'shut' || mood === 'laugh') pen.arc(eye, 0.018, 0.12, mood === 'shut' ? -0.075 : -0.045, 0.034, mood === 'shut' ? 0.1 : Math.PI + 0.1, mood === 'shut' ? Math.PI - 0.1 : TAU - 0.1);
  else pen.disc(eye, 0.12, -0.06, 0.02);
  for (const d of [0, 0.045]) pen.line(mark, 0.01, [0.3, 0.05 + d * 0.6], [0.42, 0.1 + d]);
  if (hat === 1) { // Helmet with a lamp
    pen.form(color, (c) => { c.moveTo(-0.24, -0.1); c.bezierCurveTo(-0.24, -0.42, 0.16, -0.42, 0.2, -0.16); c.closePath(); });
    pen.ball(look.single ? look.pale : near(look, 52, 0.86), 0.15, -0.26, 0.05);
  } else if (hat === 2) { // Flat cap
    pen.blob(color, [[-0.26, -0.14], [-0.16, -0.32], [0.08, -0.32], [0.18, -0.2], [0.3, -0.17], [0.12, -0.14]]);
  } else if (hat === 3) { // Bowler
    pen.box(ink, -0.16, -0.42, 0.28, 0.22, [0.1, 0.1, 0, 0]);
    pen.box(ink, -0.25, -0.22, 0.46, 0.055, 0.025);
    pen.flat(color, -0.16, -0.27, 0.28, 0.05);
  }
}

interface Digger {
  hands: readonly [Dot, Dot];
  mood?: Pit;
  hat?: number;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  lean?: number;
  sunk?: boolean;
}

function mole(pen: Pen, estate: Estate, k: number, { hands, mood = 'smile', hat = wrap(k, 4), held, lean = 0, sunk = false }: Digger) {
  const { look, cloths } = estate;
  const coat = coatOf(look, 'mole', wrap(k * 0.37, 1));
  const vest = distinct(coat.base, [cloths[wrap(k, cloths.length)], cloths[wrap(k + 1, cloths.length)], look.pale], 60);
  const paw = ([x, y]: Dot, from: Dot, front: boolean) => {
    const tone = front ? coat.base : deep(look, coat.base, 0.16);
    pen.limb(tone, [from, elbow(from, [x, y], 0.17, 0.17, 1), [x, y]], [0.06, 0.055, 0.05]);
    pen.ball(coat.pink, x, y, 0.07, 0.06);
    if (pen.pixel > 40) for (const s of [-0.7, 0, 0.7]) { const a = Math.atan2(y - from[1], x - from[0]) + s; pen.line(coat.pink, 0.03, polar(0.04, a, x, y), polar(0.095, a, x, y)); }
  };
  if (!sunk) for (const s of [-1, 1]) pen.blob(coat.pink, [[s * 0.1 - 0.07, -0.05], [s * 0.1 + 0.08, -0.07], [s * 0.1 + 0.15, 0], [s * 0.1 - 0.07, 0.01]]);
  pen.limb(coat.pink, [[-0.2, -0.1], [-0.34, -0.12]], [0.028, 0.012]);
  pen.at(0, -0.1, 1, (p) => p.at(0, 0.1, 1, (q) => {
    paw(hands[0], [0.02, -0.44], false);
    held?.[0] && q.at(hands[0][0], hands[0][1], 1, held[0]);
    q.blob(coat.base, [[-0.25, -0.06], [-0.27, -0.32], [-0.17, -0.58], [0.1, -0.6], [0.22, -0.36], [0.22, -0.08], [0, 0]]);
    q.blob(vest, [[-0.24, -0.16], [-0.25, -0.34], [-0.16, -0.53], [0.02, -0.52], [0.05, -0.34], [0.02, -0.14], [-0.12, -0.1]]);
    q.disc(coat.soft, 0.13, -0.28, 0.08, 0.16);
    for (const y of [-0.4, -0.28]) q.disc(estate.gold, -0.01, y, 0.02);
    q.at(0.02, -0.66, 1, (h) => moleHead(h, coat, mood, k % 3 !== 1, hat, cloths[wrap(k + 2, cloths.length)]));
    paw(hands[1], [-0.05, -0.42], true);
    held?.[1] && q.at(hands[1][0], hands[1][1], 1, held[1]);
  }), lean);
}

const REST: readonly [Dot, Dot] = [[0.2, -0.24], [0.1, -0.2]];

const blossom = (pen: Pen, { cloths, look, leaf }: Estate, x: number, y: number, h: number, k: number, lean = 0) => {
  const color = cloths[wrap(k, cloths.length)];
  pen.limb(leaf, [[x, y], [x + lean * 0.5, y - h * 0.5], [x + lean, y - h]], [0.02, 0.016]);
  pen.blob(leaf, [[x, y - h * 0.2], [x + 0.12, y - h * 0.42], [x + 0.17, y - h * 0.5], [x + 0.05, y - h * 0.24]], 0.01);
  if (k % 3 === 0) pen.poly(color, [[x + lean - 0.09, y - h - 0.12], [x + lean - 0.03, y - h - 0.06], [x + lean, y - h - 0.15], [x + lean + 0.03, y - h - 0.06], [x + lean + 0.09, y - h - 0.12], [x + lean + 0.06, y - h + 0.05], [x + lean - 0.06, y - h + 0.05]]);
  else bloom(pen, color, look.pale, x + lean, y - h, 0.1, k % 3 === 1 ? 6 : 8, k);
};

function carrot(pen: Pen, { carrot: color, leaf, look }: Estate, x: number, y: number, long: number, turn = 0) {
  pen.at(x, y, 1, (p) => {
    for (const s of [-1, 0, 1]) p.blob(leaf, [[0, 0.02], [s * 0.14 - 0.05, -0.2], [s * 0.2, -0.38], [s * 0.14 + 0.05, -0.18]], 0.012);
    p.blob(color, [[-0.12, 0], [0, -0.04], [0.12, 0], [0.09, long * 0.5], [0, long], [-0.09, long * 0.5]]);
    for (const t of [0.2, 0.42, 0.62]) p.line(deep(look, color, 0.3), 0.018, [t % 0.4 < 0.1 ? 0.01 : -0.08, long * t], [t % 0.4 < 0.1 ? 0.08 : -0.01, long * t + 0.01]);
  }, turn);
}

/** A round hill of fresh earth */
function hill(pen: Pen, { soil, look }: Estate, x: number, w: number) {
  const color = soil[0];
  pen.form(color, (c) => { c.moveTo(x - w, 0.05); c.bezierCurveTo(x - w * 0.7, -w * 0.95, x + w * 0.7, -w * 0.95, x + w, 0.05); c.closePath(); });
  for (const [dx, dy] of [[-0.4, -0.2], [0.1, -0.5], [0.42, -0.24], [-0.1, -0.18]]) pen.ball(light(look, color, 0.22), x + dx * w, dy * w, w * 0.1, w * 0.075, 0, 0.01);
}

interface Front {
  estate: Estate;
  k: number;
  own: readonly number[];
  who: (i: number) => Wear;
  calm: boolean;
}

// ── Above. The lawn is at y = 0, a scene is about 3.4 wide. ─────────

const ABOVE: readonly ((pen: Pen, front: Front) => void)[] = [
  // A man with a lamp
  (pen, f) => {
    const { estate, k, who } = f;
    hill(pen, estate, 0.86, 0.42);
    pen.facet(withAlpha(estate.glow, 0.42), [-0.06, -0.78], [-0.02, -0.66], [0.6, 0.02], [1.3, -0.1]);
    pen.at(-0.42, 0, 1.06, (p) => drawPerson(p, { ...who(0), hat: 'bobble' }, posed('look', { hands: [[0.12, -0.5], [0.32, -0.68]], mood: 'open', hip: [-0.04, -0.44], neck: [0.04, -0.74] }), { held: [null, (h) => { h.box(estate.gold, -0.05, -0.08, 0.18, 0.15, 0.03); h.disc(estate.glow, 0.13, 0, 0.05, 0.07); }] }), 0, false, 0.017);
    pen.at(0.86, -0.12, 0.86, (p) => p.clip((c) => c.rect(-1, -2, 2, 1.86), () => mole(p, estate, k, { hands: [[0.2, -0.3], [-0.3, -0.84]], mood: 'laugh', sunk: true })), 0, true, 0.02);
    hill(pen, estate, 0.86, 0.26);
  },
  // Measures the velvet
  (pen, f) => {
    const { estate, who, k } = f;
    const { look, gold, leaf, cloths } = estate;
    pen.at(-0.3, 0, 1.06, (p) => drawPerson(p, { ...who(0), hat: 'straw' }, posed('floor', { hands: [[0.28, -0.12], [0.42, -0.06]], mood: 'puff' }), { held: [null, (h) => { for (const s of [-1, 1]) { h.limb(look.pale, [[0, 0], [0.24, s * 0.05 + 0.01]], [0.018, 0.008]); h.stroke(cloths[wrap(k, cloths.length)], 0.024, (c) => c.arc(-0.04, s * 0.035, 0.03, 0, TAU)); } }] }), 0, false, 0.017);
    pen.box(gold, 0.5, -0.24, 0.8, 0.06, 0.01);
    for (let i = 0; i < 8; i++) { pen.line(look.ink, 0.012, [0.55 + i * 0.1, -0.23], [0.55 + i * 0.1, -0.2]); pen.line(leaf, 0.03, [0.55 + i * 0.1, 0], [0.55 + i * 0.1, i === 5 ? -0.32 : -0.17]); }
    for (const x of [0.52, 1.28]) pen.limb(gold, [[x, 0], [x, -0.24]], [0.016]);
  },
  // Water into the wrong hole
  (pen, f) => {
    const { estate, who, k } = f;
    const { look } = estate;
    const water = look.single ? toned(look, look.brights[0], 0.7) : near(look, 200, 0.66);
    hill(pen, estate, 0.2, 0.3);
    hill(pen, estate, 1.22, 0.32);
    pen.at(-0.66, 0, 1.06, (p) => drawPerson(p, { ...who(0), hat: 'cap' }, posed('hold', { hands: [[0.24, -0.5], [0.34, -0.5]], mood: 'puff' }), { held: [null, (h) => h.poly(estate.gold, [[-0.06, -0.05], [0.12, -0.02], [0.12, 0.04], [-0.06, 0.06]])] }), 0, false, 0.017);
    pen.curve(estate.leaf, 0.07, [[-1.5, -0.04], [-1.1, -0.06], [-0.66, -0.14], [-0.3, -0.52]]);
    pen.limb(water, [[-0.18, -0.54], [0.08, -0.52], [0.2, -0.24]], [0.03, 0.045]);
    pen.limb(water, [[1.22, -0.2], [1.24, -0.8]], [0.08, 0.12]);
    for (const s of [-1, 1]) pen.curve(water, 0.06, [[1.24, -0.84], [1.24 + s * 0.2, -1.0], [1.24 + s * 0.34, -0.6]]);
    pen.at(1.24, -0.76, 0.7, (p) => mole(p, estate, k + 1, { hands: [[0.3, -0.6], [-0.3, -0.64]], mood: 'laugh', hat: 3 }), 0.1, true, 0.026);
  },
  // Dances on his own lawn
  (pen, f) => {
    const { estate, who, k } = f;
    for (const [x, w] of [[-0.9, 0.28], [0.72, 0.34], [1.24, 0.22]]) hill(pen, estate, x, w);
    pen.at(-0.1, -0.1, 1.08, (p) => drawPerson(p, { ...who(0), hat: 'none' }, posed('cheer', { feet: [[-0.2, -0.02], [0.22, -0.12]], mood: 'open' })), -0.06, false, 0.017);
    for (const [i, x] of [-0.46, 0.34].entries()) pen.curve(estate.look.pale, 0.024, [[x, -0.02], [x + (i ? 0.08 : -0.08), -0.1], [x + (i ? 0.02 : -0.02), -0.17]]);
    pen.at(0.72, -0.06, 0.8, (p) => p.clip((c) => c.rect(-1, -2, 2, 1.82), () => mole(p, estate, k + 2, { hands: [[0.26, -0.26], [0.16, -0.24]], sunk: true })), 0, true, 0.022);
    hill(pen, estate, 0.72, 0.22);
  },
  // The machine rolls over velvet
  (pen, f) => {
    const { estate, who, k } = f;
    const { look, cloths, gold, wood } = estate;
    pen.at(-0.56, 0, 1.06, (p) => drawPerson(p, { ...who(0), hat: 'straw' }, posed('push', { hands: [[0.32, -0.56], [0.34, -0.52]] })), 0, false, 0.017);
    pen.limb(wood, [[-0.22, -0.56], [0.24, -0.16]], [0.022]);
    pen.box(cloths[wrap(k, cloths.length)], 0.12, -0.36, 0.54, 0.24, 0.06);
    pen.box(gold, 0.24, -0.46, 0.2, 0.12, 0.03);
    for (const x of [0.2, 0.6]) { pen.ball(look.ink, x, -0.1, 0.11); pen.disc(gold, x, -0.1, 0.04); }
    for (const [x, y] of [[0.8, -0.2], [0.92, -0.34], [0.86, -0.46], [1.04, -0.22], [1.08, -0.44]]) pen.line(estate.leaf, 0.026, [x, y], [x + 0.07, y - 0.05]);
  },
  // Sits with tea and does not see it
  (pen, f) => {
    const { estate, who, k } = f;
    const { look, cloths, gold } = estate;
    const color = cloths[wrap(k + 1, cloths.length)];
    pen.limb(estate.wood, [[-0.02, -1.36], [-0.02, 0]], [0.024]);
    pen.form(color, (c) => { c.moveTo(-0.84, -1.06); c.quadraticCurveTo(-0.02, -1.74, 0.8, -1.06); c.closePath(); });
    pen.form(look.pale, (c) => { c.moveTo(-0.3, -1.06); c.quadraticCurveTo(-0.16, -1.5, -0.02, -1.4); c.quadraticCurveTo(0.12, -1.5, 0.26, -1.06); c.closePath(); });
    pen.at(-0.4, 0, 1.02, (p) => drawPerson(p, who(0), posed('sit', { hip: [0, -0.34], neck: [0, -0.64], hands: [[0.18, -0.56], [0.12, -0.36]], feet: [[0.2, 0], [0.28, 0]], mood: 'shut' }), { held: [(h) => h.box(look.pale, 0, -0.09, 0.1, 0.1, 0.03), null] }), 0, false, 0.017);
    pen.box(estate.wood, -0.62, -0.36, 0.36, 0.36, 0.03);
    pen.box(gold, 0.16, -0.36, 0.5, 0.05, 0.01);
    pen.limb(gold, [[0.4, -0.32], [0.4, 0]], [0.02]);
    pen.at(1.06, 0, 0.8, (p) => mole(p, estate, k + 3, { hands: [[0.58, -0.44], [0.5, -0.4]], mood: 'smile', hat: 2 }), 0, true, 0.022);
    pen.ball(estate.carrot, 0.54, -0.42, 0.07);
  },
  // Peace: they bring him flowers
  (pen, f) => {
    const { estate, who, k } = f;
    const bunch = (p: Pen) => { for (const [i, d] of [-0.12, 0.02, 0.16].entries()) blossom(p, estate, 0.02, 0.06, 0.26, k + i, d); };
    pen.at(-0.6, 0, 1.06, (p) => drawPerson(p, { ...who(0), hat: 'straw' }, posed('look', { hands: [[0.12, -0.7], [0.3, -0.6]], mood: 'smile' })), 0, false, 0.017);
    pen.at(0.32, 0, 0.98, (p) => mole(p, estate, k, { hands: [[0.24, -0.5], [0.3, -0.56]], mood: 'laugh', hat: 3, held: [null, bunch] }), 0, true, 0.018);
    pen.at(0.92, 0, 0.8, (p) => mole(p, estate, k + 1, { hands: [[0.24, -0.44], [0.3, -0.5]], mood: 'shut', hat: 2, held: [null, (h) => blossom(h, estate, 0, 0.05, 0.3, k + 4)] }), 0, true, 0.02);
    hill(pen, estate, 1.36, 0.24);
  },
  // Peace: supper on the lawn
  (pen, f) => {
    const { estate, who, k } = f;
    const { look, cloths } = estate;
    const cloth = cloths[wrap(k + 1, cloths.length)];
    printed(pen, cloth, (c) => { c.moveTo(-0.56, -0.02); c.lineTo(0.64, -0.02); c.lineTo(0.8, 0.14); c.lineTo(-0.72, 0.14); c.closePath(); }, [-0.8, -0.06, 0.9, 0.2], 'checks' as Print, look.pale, 0.12);
    pen.at(-0.66, 0, 1.04, (p) => drawPerson(p, who(0), posed('floor', { hands: [[0.24, -0.34], [0.34, -0.46]], mood: 'laugh' }), { held: [null, (h) => h.box(look.pale, -0.02, -0.08, 0.1, 0.11, 0.02)] }), 0, false, 0.017);
    pen.at(0.72, 0.02, 0.92, (p) => mole(p, estate, k, { hands: [[0.34, -0.46], [0.24, -0.24]], mood: 'laugh', hat: 0, held: [(h) => h.box(look.pale, -0.02, -0.08, 0.1, 0.11, 0.02), null] }), 0, true, 0.018);
    pen.box(estate.gold, -0.12, -0.2, 0.36, 0.2, 0.04);
    for (const x of [-0.04, 0.06, 0.16]) pen.ball(estate.carrot, x, -0.23, 0.06);
    pen.at(1.24, 0, 0.62, (p) => mole(p, estate, k + 2, { hands: REST, hat: 1 }), 0, true, 0.028);
  },
];

// ── Below. A room is an oval around (0, 0) that is about 2.2 wide and 1 high, its floor at y = 0.4. ─────────

const BELOW: readonly ((pen: Pen, front: Front) => void)[] = [
  // The plan of the lawn
  (pen, f) => {
    const { estate, k } = f;
    const { look, grass, wood } = estate;
    pen.box(wood, -0.4, -0.5, 0.86, 0.6, 0.03);
    pen.box(look.pale, -0.35, -0.45, 0.76, 0.5, 0.01, 0.012);
    pen.flat(grass[0], -0.33, -0.28, 0.72, 0.06);
    for (const x of [-0.2, 0.06, 0.26]) pen.form(estate.soil[0], (c) => { c.arc(x, -0.28, 0.06, Math.PI, TAU); c.closePath(); }, 0.01);
    dotted(pen, look.ink, [[-0.2, -0.24], [-0.12, -0.08], [0.06, -0.06], [0.06, -0.24]], 0.012, 0.055);
    dotted(pen, look.ink, [[0.06, -0.06], [0.24, -0.02], [0.26, -0.24]], 0.012, 0.055);
    pen.at(-0.72, 0.4, 0.84, (p) => mole(p, estate, k, { hands: [[0.24, -0.3], [0.42, -0.72]], mood: 'oh', hat: 3, held: [null, (h) => h.limb(estate.gold, [[0, 0], [0.24, -0.06]], [0.014])] }), 0, false, 0.02);
    pen.at(0.72, 0.42, 0.72, (p) => mole(p, estate, k + 1, { hands: REST, hat: 1 }), 0, true, 0.024);
  },
  // Digs
  (pen, f) => {
    const { estate, k } = f;
    const { wood, look, soil } = estate;
    pen.at(-0.32, 0.42, 0.9, (p) => mole(p, estate, k, { hands: [[0.3, -0.36], [0.4, -0.3]], hat: 1, mood: 'smile', lean: 0.1, held: [null, (h) => { h.limb(wood, [[-0.26, -0.2], [0.24, 0.16]], [0.02]); h.poly(lerpColor(look.pale, look.ink, 0.25), [[0.18, 0.1], [0.3, 0.06], [0.42, 0.24], [0.36, 0.32], [0.22, 0.24]]); }] }), 0, false, 0.018);
    for (const [x, y, r] of [[0.74, 0.34, 0.17], [0.94, 0.24, 0.15], [0.84, 0.14, 0.12], [0.58, 0.4, 0.09]]) pen.ball(light(look, soil[0], 0.14), x, y, r, r * 0.8);
    for (const [x, y] of [[0.44, -0.1], [0.56, -0.24], [0.66, -0.06]]) pen.ball(soil[0], x, y, 0.04);
  },
  // Kitchen
  (pen, f) => {
    const { estate, k } = f;
    const { gold, look, wood, glow } = estate;
    pen.box(estate.cloths[wrap(k + 2, estate.cloths.length)], 0.26, -0.06, 0.52, 0.48, 0.03);
    pen.ball(glow, 0.52, 0.2, 0.12);
    pen.box(gold, 0.3, -0.26, 0.42, 0.2, [0.02, 0.02, 0.08, 0.08]);
    for (const [x, y] of [[0.4, -0.36], [0.52, -0.46], [0.6, -0.36]]) pen.curve(look.pale, 0.022, [[x, y + 0.06], [x + 0.03, y], [x, y - 0.06]]);
    pen.at(-0.16, 0.42, 0.86, (p) => mole(p, estate, k, { hands: [[0.34, -0.4], [0.5, -0.66]], hat: 0, mood: 'shut', held: [null, (h) => h.limb(wood, [[0, -0.12], [0.1, 0.04]], [0.018, 0.03])] }), 0, false, 0.02);
    pen.box(wood, -0.98, -0.12, 0.46, 0.05, 0.01);
    for (const [i, x] of [-0.92, -0.76, -0.62].entries()) pen.box(estate.cloths[wrap(k + i, estate.cloths.length)], x - 0.05, -0.26, 0.11, 0.14, 0.03);
  },
  // Bedroom
  (pen, f) => {
    const { estate, k } = f;
    const { look, wood, cloths, gold } = estate;
    const quilt = cloths[wrap(k + 1, cloths.length)];
    pen.box(wood, -0.86, -0.04, 1.5, 0.42, [0.08, 0.08, 0.02, 0.02]);
    pen.box(look.pale, -0.8, -0.02, 0.44, 0.22, 0.08);
    pen.at(-0.52, 0.06, 0.9, (p) => moleHead(p, coatOf(look, 'mole', 0.5), 'shut', false, 0, quilt), -0.5, false, 0.02);
    printed(pen, quilt, (c) => { c.moveTo(-0.34, 0.02); c.quadraticCurveTo(0.1, -0.24, 0.6, 0.06); c.lineTo(0.64, 0.36); c.lineTo(-0.4, 0.36); c.closePath(); }, [-0.44, -0.2, 0.7, 0.4], PRINTS[wrap(k, PRINTS.length)], distinct(quilt, [look.pale, look.ink], 80), 0.13, gold);
    pen.limb(gold, [[0.84, 0.4], [0.84, 0.04]], [0.018]);
    pen.disc(estate.glow, 0.84, -0.02, 0.09);
  },
  // Post and railway
  (pen, f) => {
    const { estate, k } = f;
    const { gold, wood, look, cloths } = estate;
    pen.line(wood, 0.04, [-1.0, 0.4], [1.0, 0.4]);
    const cart = (x: number, load: (p: Pen) => void) => pen.at(x, 0, 1, (p) => { load(p); p.poly(cloths[wrap(k, cloths.length)], [[-0.34, 0.02], [0.34, 0.02], [0.26, 0.3], [-0.26, 0.3]]); for (const wx of [-0.17, 0.17]) { p.ball(look.ink, wx, 0.31, 0.08); p.disc(gold, wx, 0.31, 0.03); } });
    cart(0.5, (p) => { for (const [x, t] of [[-0.18, -0.4], [0, 0.1], [0.18, 0.5]]) carrot(p, estate, x, -0.14, 0.3, t); });
    cart(-0.42, (p) => p.at(0, 0.38, 0.84, (q) => mole(q, estate, k, { hands: [[0.3, -0.58], [-0.3, -0.78]], mood: 'laugh', hat: 1, sunk: true }), 0, false, 0.02));
    pen.line(look.ink, 0.03, [-0.1, 0.2], [0.18, 0.2]);
  },
  // Tailor and mirror, before the peace talks
  (pen, f) => {
    const { estate, k } = f;
    const { gold, look } = estate;
    const glass = light(look, look.single ? look.brights[0] : near(look, 200, 0.8), 0.4);
    pen.ball(gold, 0.6, -0.02, 0.24, 0.42);
    pen.disc(glass, 0.6, -0.02, 0.19, 0.36);
    pen.line(look.pale, 0.03, [0.52, -0.1], [0.64, -0.26]);
    pen.at(0.02, 0.42, 0.88, (p) => mole(p, estate, k, { hands: [[0.16, -0.48], [0.14, -0.5]], mood: 'shut', hat: 3 }), 0, false, 0.02);
    pen.at(-0.72, 0.42, 0.7, (p) => mole(p, estate, k + 1, { hands: [[0.42, -0.6], [0.44, -0.44]], hat: 2, mood: 'oh' }), 0, false, 0.024);
  },
  // Pantry of roots with a worm that is a guest
  (pen, f) => {
    const { estate, k } = f;
    const { wood, worm, look, cloths } = estate;
    pen.box(cloths[wrap(k, cloths.length)], -0.14, 0.08, 0.74, 0.06, 0.02);
    pen.limb(wood, [[0.22, 0.12], [0.22, 0.4]], [0.03]);
    for (const x of [0.06, 0.38]) pen.box(look.pale, x - 0.05, -0.02, 0.1, 0.1, 0.03);
    pen.at(-0.5, 0.42, 0.84, (p) => mole(p, estate, k, { hands: [[0.34, -0.42], [0.2, -0.28]], mood: 'laugh', hat: 2 }), 0, false, 0.02);
    pen.limb(worm, [[1.02, 0.36], [0.8, 0.38], [0.74, 0.14], [0.8, -0.1], [0.7, -0.24]], [0.04, 0.06, 0.06, 0.06, 0.075]);
    for (const [x, y] of [[0.76, 0.2], [0.78, 0.04]]) pen.line(deep(look, worm, 0.25), 0.02, [x - 0.05, y], [x + 0.05, y]);
    pen.disc(look.ink, 0.66, -0.26, 0.016);
    pen.arc(look.ink, 0.014, 0.66, -0.22, 0.025, 0.2, Math.PI - 0.3);
    pen.box(look.ink, 0.62, -0.34, 0.17, 0.03, 0.01);
    pen.box(look.ink, 0.65, -0.43, 0.11, 0.1, 0.01);
  },
];

// scheme-mode: semantic — ground in the browns, lawn in the greens, waistcoats and flowers in the bright colours
export const moleGardenerWar: PatternGenerator = {
  name: 'mole-gardener-war',
  displayName: 'Mole Gardener War',
  description:
    'The gardener has a lawn like velvet and the mole has plans: below is a city with a drawing of the lawn, above a man with a lamp, a carrot is pulled from both sides, the moles bring him flowers, and peace is near.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lawnSize = getParam(options, paramDefs, 'lawnSize');
    const tunnels = getParam(options, paramDefs, 'tunnels');
    const peace = getParam(options, paramDefs, 'peace');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.205, 36);
    const [slideX, slideY, firstAbove, firstBelow, firstColor] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.02);
    const tone = toner(look);
    const solo = (level: number) => toned(look, brights[0], level);

    const brown = (level: number) => (single ? solo(night ? level * 0.52 : level) : lerpColor(lerpColor(near(look, 22, level), near(look, 40, level), 0.4), ink, night ? 0.44 : 0.04));
    const estate: Estate = {
      look,
      sky: single ? solo(night ? 0.16 : 0.92) : night ? tone(225, 0.84, 0.22) : lerpColor(tone(195, 0.86, 0.3), pale, 0.4),
      grass: single ? [solo(night ? 0.56 : 0.42), solo(night ? 0.66 : 0.56)] : [tone(130, 0.5, 0.46), tone(105, 0.62, 0.54)],
      soil: [brown(0.5), brown(0.58), brown(0.44)],
      hollow: single ? solo(night ? 0.12 : 0.88) : night ? lerpColor(ink, near(look, 38, 0.7), 0.6) : lerpColor(near(look, 38, 0.86), pale, 0.35),
      root: single ? solo(night ? 0.5 : 0.8) : lerpColor(near(look, 36, 0.76), pale, 0.2),
      carrot: single ? solo(0.7) : near(look, 26, 0.64),
      leaf: single ? solo(night ? 0.6 : 0.36) : near(look, 125, night ? 0.54 : 0.42),
      gold: single ? solo(0.82) : near(look, 44, 0.76),
      wood: single ? solo(0.34) : near(look, 20, 0.38),
      glow: single ? solo(0.93) : near(look, 52, 0.86),
      worm: single ? solo(0.76) : near(look, 350, 0.74),
      cloths: single ? [0.76, 0.42, 0.88, 0.58].map(solo) : [near(look, 5, 0.56), near(look, 46, 0.78), near(look, 330, 0.62), near(look, 210, 0.54), near(look, 280, 0.52), near(look, 160, 0.52)],
    };
    const { sky, grass, soil, hollow, root } = estate;
    

    const air = 1.5 * (0.6 + lawnSize * 0.4);
    const [wide, high] = [3.5, air + 2.62];
    const [offX, offY] = [(slideX - 0.5) * wide, (slideY - 0.5) * high - 0.2];
    for (let row = Math.floor((-halfY - offY - high) / high); row <= Math.ceil((halfY - offY + 2) / high); row++) {
      const lawn = offY + row * high;
      if (lawn - air > halfY || lawn + high - air + 0.4 < -halfY) continue;
      const shift = offX + wrap(row, 2) * wide * 0.5;
      const [c0, c1] = span(halfX, shift, wide);
      const cells = Array.from({ length: c1 - c0 + 1 }, (_, i) => ({ x: shift + (c0 + i) * wide, own: rolls(cellAt(c0 + i, row), 14), serial: c0 + i + row * 3, col: c0 + i }));
      // Sky with hedges, and the ground in bands
      pen.flat(sky, -halfX, lawn - air, halfX * 2, air + 0.1);
      const hedge = lerpColor(grass[0], sky, 0.62);
      for (const { x, own } of cells) for (let i = 0; i < 4; i++) { const r = 0.4 + wrap(own[0] * 3 + i * 0.37, 1) * 0.24; pen.disc(hedge, x - wide / 2 + (i + 0.5) * (wide / 4), lawn - 0.06, wide * 0.17, r); }
      const wave = (y: number, amp: number, color: string, phase: number) => pen.form(color, (c) => {
        const step = wide / 4;
        const [s0, s1] = span(halfX, shift, step);
        c.moveTo(shift + s0 * step, lawn + y);
        for (let i = s0; i < s1; i++) c.quadraticCurveTo(shift + (i + 0.5) * step, lawn + y + (wrap(i + phase, 2) ? amp : -amp), shift + (i + 1) * step, lawn + y);
        c.lineTo(shift + s1 * step, lawn + high - air + 0.02);
        c.lineTo(shift + s0 * step, lawn + high - air + 0.02);
        c.closePath();
      }, 0);
      pen.flat(soil[0], -halfX, lawn, halfX * 2, high - air + 0.02);
      wave(0.62, 0.12, soil[1], 0);
      wave(1.26, 0.14, soil[0], 1);
      wave(1.94, 0.12, soil[2], 0);
      // Stones and roots
      for (const { x, own } of cells) for (let i = 0; i < 9; i++) {
        const [sx, sy] = [x + (wrap(own[1] * 7 + i * 0.381, 1) - 0.5) * wide, lawn + 0.34 + wrap(own[2] * 5 + i * 0.271, 1) * 2];
        if (i % 3) pen.ball(light(look, soil[1], i % 2 ? 0.2 : 0.32), sx, sy, 0.05 + (i % 4) * 0.016, 0.045, 0, 0.012);
        else pen.disc(deep(look, soil[0], 0.22), sx, sy, 0.05, 0.034);
      }
      // Tunnels first, so that the rooms open into them
      const rooms = cells.flatMap(({ x, own, serial, col }) => [
        { x: x + (own[3] - 0.5) * 0.2, y: lawn + 0.92, own, serial, col, i: 0 },
        { x: x + wide / 2 + (own[4] - 0.5) * 0.2, y: lawn + 1.78, own, serial, col, i: 1 },
      ]);
      const paths: Dot[][] = [];
      for (const [i, room] of rooms.entries()) {
        const next = rooms[i + 1];
        if (!next) continue;
        if (room.own[5 + room.i] < 0.35 + tunnels * 0.65) paths.push([[room.x + 0.5, room.y + 0.16], [mix(room.x, next.x, 0.42), mix(room.y, next.y, 0.3) + 0.2], [mix(room.x, next.x, 0.62), mix(room.y, next.y, 0.75) + 0.12], [next.x - 0.5, next.y + 0.16]]);
        if (!room.i) { // Up to the light
          const out = room.x + (HILLS[wrap(room.serial * 5 + Math.floor(firstAbove * 8), HILLS.length)]);
          if (room.own[7] < tunnels) paths.push([[room.x + (out > room.x ? 0.6 : -0.6), room.y], [mix(room.x, out, 1.1), lawn + 0.5], [out, lawn + 0.12]]);
          if (room.own[8] < tunnels) paths.push([[room.x - 0.7, room.y + 0.1], [room.x - 1.3, room.y + 0.3], [room.x - 1.55, room.y - 0.1], [room.x - 1.4, room.y - 0.42]]);
        } else if (room.own[8] < tunnels * 0.8) paths.push([[room.x + 0.7, room.y + 0.1], [room.x + 1.3, room.y + 0.24], [room.x + 1.6, room.y - 0.06]]);
      }
      for (const [w, color] of [[0.34, ink], [0.29, hollow]] as const) for (const path of paths) pen.curve(color, w, path);
      const back = night ? light(look, hollow, 0.08) : deep(look, hollow, 0.08);
      const shape = (x: number, y: number, own: readonly number[], f = 1): Dot[] => Array.from({ length: 12 }, (_, i) => { const a = (i / 12) * TAU; const lift = 1 + 0.07 * Math.sin(a * 3 + own[9] * TAU); return [x + Math.cos(a) * 1.16 * lift * f, y + 0.02 + (Math.sin(a) > 0 ? Math.min(0.5, Math.sin(a) * 0.62) : Math.sin(a) * 0.62 * lift) * f]; });
      const here = (room: (typeof rooms)[number]) => room.own[10 + room.i] < 0.25 + tunnels * 0.8;
      for (const { x, own } of cells) { // Roots hang from the lawn, a worm looks out
        const rx = x - wide * 0.25 + own[0] * 0.4;
        for (const [dx, long] of [[0, 0.44], [0.1, 0.3], [-0.12, 0.34]]) pen.limb(root, [[rx + dx, lawn + 0.24], [rx + dx * 1.6 + 0.05, lawn + 0.24 + long * 0.5], [rx + dx * 1.4, lawn + 0.24 + long]], [0.022, 0.016, 0.006], 0.01);
        const [wx, wy] = [x + wide * 0.27, lawn + 2.24 + own[1] * 0.1];
        pen.limb(estate.worm, [[wx - 0.3, wy], [wx - 0.12, wy - 0.12], [wx + 0.08, wy + 0.04], [wx + 0.28, wy - 0.06]], [0.03, 0.045, 0.045, 0.05], 0.014);
        pen.disc(ink, wx + 0.29, wy - 0.08, 0.012);
      }
      for (const room of rooms) {
        if (Math.abs(room.x) > halfX + 1.6 || room.y < -halfY - 1 || room.y > halfY + 1) continue;
        if (!here(room)) { // Carrots and bulbs grow where nobody digs
          for (const [i, dx] of [-0.6, 0, 0.6].entries()) pen.ball(i % 2 ? light(look, soil[0], 0.4) : deep(look, soil[0], 0.2), room.x + dx, room.y + (i % 2) * 0.2, 0.2, 0.14);
          continue;
        }
        pen.blob(hollow, shape(room.x, room.y, room.own));
        pen.blob(back, shape(room.x, room.y - 0.04, room.own, 0.84), 0);
        const front: Front = { estate, k: room.serial * 2 + room.i * 5 + Math.floor(firstColor * 30), own: room.own, who: (i) => wearOf(look, wearAt(room.col * 7 + i + 3, row), hollow, estate.cloths), calm: false };
        const kind = wrap(room.serial * 2 + room.i * 3 + Math.floor(firstBelow * BELOW.length), BELOW.length);
        pen.at(room.x, room.y + 0.02, 1, (p) => BELOW[kind](p, front), 0, room.own[9] < 0.4 && kind !== 0);
      }
      // The lawn itself
      const edge = lawn + 0.02;
      pen.form(grass[0], (c) => {
        const step = 0.24;
        const [g0, g1] = span(halfX, shift, step);
        c.moveTo(shift + g0 * step, edge - 0.09);
        c.lineTo(shift + g1 * step, edge - 0.09);
        c.lineTo(shift + g1 * step, edge + 0.12);
        for (let i = g1; i > g0; i--) c.quadraticCurveTo(shift + (i - 0.5) * step, edge + (wrap(i, 3) ? 0.26 : 0.38), shift + (i - 1) * step, edge + 0.12);
        c.closePath();
      });
      const stripes = 0.44;
      const [m0, m1] = span(halfX, shift, stripes * 2);
      for (let i = m0; i <= m1; i++) pen.flat(grass[1], shift + i * stripes * 2, edge - 0.08, stripes, 0.13);
      for (const { x, own, serial, col } of cells) {
        if (Math.abs(x) > halfX + 2.4) continue;
        const k = serial + Math.floor(firstColor * 30);
        const calm = own[12] < peace * 0.72;
        const kind = calm ? 6 + wrap(serial, 2) : wrap(serial * 5 + Math.floor(firstAbove * 8), 6);
        const front: Front = { estate, k, own, who: (i) => wearOf(look, wearAt(col * 7 + i, row), sky, estate.cloths), calm };
        pen.at(x, lawn - 0.02, 1, (p) => ABOVE[kind](p, front));
        const bx = x + wide / 2;
        // The carrot is pulled from both sides
        if (own[13] < 0.85 && (kind === 0 || kind === 3 || kind === 4)) {
          carrot(pen, estate, bx, lawn - 0.04, 0.72);
          pen.at(bx - 0.46, lawn - 0.02, 0.98, (p) => drawPerson(p, { ...front.who(1), hat: 'cap' }, posed('pull', { hands: [[0.4, -0.3], [0.42, -0.26]], face: 1, hip: [-0.06, -0.4], neck: [-0.02, -0.7], feet: [[0.14, 0], [-0.14, 0]], mood: 'puff' })), 0, false, 0.018);
          pen.disc(hollow, bx + 0.02, lawn + 0.92, 0.42, 0.34);
          pen.stroke(ink, 0.022, (c) => c.ellipse(bx + 0.02, lawn + 0.92, 0.42, 0.34, 0, 0, TAU));
          carrot(pen, estate, bx, lawn - 0.04, 0.72);
          pen.at(bx - 0.16, lawn + 1.22, 0.62, (p) => mole(p, estate, k + 4, { hands: [[0.24, -0.86], [0.3, -0.8]], hat: 0, mood: 'oh' }), 0, false, 0.028);
        } else for (const [i, dx] of [-0.36, -0.12, 0.14, 0.38].entries()) blossom(pen, estate, bx + dx, lawn - 0.02, 0.3 + wrap(own[13] * 5 + i * 0.37, 1) * 0.3, k + i, i % 2 ? 0.05 : -0.05);
      }
    }
    ctx.restore();
  },
};

/** Where the hill of each scene stands, so that a tunnel ends in it */
const HILLS: readonly number[] = [0.86, 0.9, 1.22, 0.72, 0.9, 1.06];
