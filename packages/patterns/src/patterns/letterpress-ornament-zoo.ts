import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ornamentSize', label: 'Ornament Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'animals', label: 'Animals', min: 3, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'inkTexture', label: 'Ink Texture', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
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
  hold: { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.2, -0.66], [0.24, -0.62]], feet: [[-0.07, 0], [0.09, 0]] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
} satisfies Record<string, Pose>;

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

// ── Shapes for one path. All run the same way round, so they never cancel each other. ─────────

function loop(c: Ctx, points: readonly Dot[], smooth: boolean) {
  const area = points.reduce((sum, [x, y], i) => {
    const [x2, y2] = points[(i + 1) % points.length];
    return sum + x * y2 - x2 * y;
  }, 0);
  const list = area < 0 ? [...points].reverse() : points;
  if (smooth) traceSmooth(c, list);
  else {
    list.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    c.closePath();
  }
}
const blob = (c: Ctx, ...points: Dot[]) => loop(c, points, true);
const poly = (c: Ctx, ...points: Dot[]) => loop(c, points, false);
function disc(c: Ctx, x: number, y: number, rx: number, ry = rx, turn = 0) {
  c.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  c.ellipse(x, y, rx, ry, turn, 0, TAU);
  c.closePath();
}
function stem(c: Ctx, points: readonly Dot[], widths: readonly number[]) {
  const spots = sampleLimb(points, widths, points.length < 3 ? 1 : 6);
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  const side = (way: number) => spots.map(([x, y, w], i): Dot => polar(w, heading[i] + (way * Math.PI) / 2, x, y));
  loop(c, [...side(-1), ...side(1).reverse()], false);
  for (const i of [0, spots.length - 1]) disc(c, spots[i][0], spots[i][1], spots[i][2]);
}

// ── The ornaments of the type case. Each is about one unit long and points to the right. ─────────

type Trace = (c: Ctx) => void;
/** What is printed, and what stays free inside of it */
interface Ornament {
  print: Trace;
  free?: Trace;
}

const LEAF: Ornament = {
  print: (c) => blob(c, [-0.5, 0], [-0.24, -0.2], [0.1, -0.24], [0.5, 0], [0.1, 0.24], [-0.24, 0.2]),
  free: (c) => {
    stem(c, [[-0.4, 0], [0.3, 0]], [0.026, 0.014]);
    for (const x of [-0.2, 0.0, 0.18]) for (const side of [-1, 1]) stem(c, [[x - 0.06, 0], [x + 0.06, side * 0.13]], [0.018, 0.012]);
  },
};
const HAND: Ornament = {
  print: (c) => {
    poly(c, [-0.52, -0.19], [-0.34, -0.17], [-0.34, 0.2], [-0.52, 0.22]);
    blob(c, [-0.3, -0.14], [-0.04, -0.16], [0.06, -0.06], [0.06, 0.16], [-0.08, 0.22], [-0.3, 0.17]);
    stem(c, [[-0.06, -0.08], [0.46, -0.08]], [0.075, 0.058]);
    stem(c, [[-0.14, -0.1], [0.02, -0.22], [0.12, -0.23]], [0.06, 0.052, 0.04]);
    for (const [k, y] of [0.035, 0.12, 0.195].entries()) stem(c, [[-0.06, y], [0.13 - k * 0.04, y]], [0.046, 0.046]);
  },
  free: (c) => {
    stem(c, [[-0.43, -0.13], [-0.43, 0.15]], [0.018, 0.018]);
    for (const y of [-0.008, 0.077, 0.158]) stem(c, [[-0.04, y], [0.12, y]], [0.009, 0.009]);
  },
};
/** A flourish: a stem that rolls up, with two buds */
const FLOURISH: Ornament = {
  print: (c) => {
    const roll = Array.from({ length: 13 }, (_, j): Dot => polar(0.25 * (1 - j / 15), Math.PI / 2 - j * 0.6, 0.18, -0.02));
    stem(c, [[-0.5, 0.12], [-0.2, 0.24], ...roll], [0.03, 0.055, ...roll.map((_, j) => 0.062 - j * 0.0026)]);
    disc(c, 0.17, -0.02, 0.075);
    blob(c, [-0.26, 0.22], [-0.2, 0.02], [-0.06, -0.06], [-0.12, 0.14]);
  },
};
const PALMETTE: Ornament = {
  print: (c) => {
    for (const [a, r] of [[-1.1, 0.42], [-0.56, 0.54], [0, 0.62], [0.56, 0.54], [1.1, 0.42]]) stem(c, [polar(0.12, a, -0.4, 0), polar(r * 0.8, a, -0.4, 0), polar(r * 1.2, a, -0.4, 0)], [0.028, 0.08, 0.066]);
    disc(c, -0.4, 0, 0.12);
  },
  free: (c) => disc(c, -0.4, 0, 0.045),
};
const HEART: Ornament = {
  print: (c) => {
    blob(c, [0.42, 0], [0.12, -0.24], [-0.16, -0.26], [-0.2, -0.04], [-0.2, 0.04], [-0.16, 0.26], [0.12, 0.24]);
    stem(c, [[-0.14, 0], [-0.34, -0.02], [-0.48, -0.16]], [0.04, 0.04, 0.05]);
  },
  free: (c) => blob(c, [0.22, 0], [0.04, -0.11], [-0.08, -0.05], [-0.08, 0.05], [0.04, 0.11]),
};
const TILE: Ornament = {
  print: (c) => poly(c, [-0.46, -0.46], [0.46, -0.46], [0.46, 0.46], [-0.46, 0.46]),
  free: (c) => {
    for (let k = 0; k < 4; k++) disc(c, ...polar(0.19, (k / 4) * TAU + Math.PI / 4), 0.13);
    for (const x of [-0.36, 0.36]) for (const y of [-0.36, 0.36]) disc(c, x, y, 0.045);
  },
};
const DIAMOND: Ornament = {
  print: (c) => poly(c, [-0.48, 0], [0, -0.48], [0.48, 0], [0, 0.48]),
  free: (c) => {
    poly(c, [-0.28, 0], [0, -0.28], [0.28, 0], [0, 0.28]);
  },
};
const ROSETTE: Ornament = {
  print: (c) => {
    for (let k = 0; k < 8; k++) disc(c, ...polar(0.33, (k / 8) * TAU), 0.16);
    disc(c, 0, 0, 0.34);
  },
  free: (c) => {
    for (let k = 0; k < 8; k++) disc(c, ...polar(0.27, (k / 8 + 1 / 16) * TAU), 0.045);
    disc(c, 0, 0, 0.13);
  },
};
const SCALE: Ornament = {
  print: (c) => {
    c.moveTo(0, -0.5);
    c.arc(0, 0, 0.5, -Math.PI / 2, Math.PI / 2);
    c.closePath();
  },
  free: (c) => {
    for (const r of [0.33]) {
      c.moveTo(0, -r);
      c.arc(0, 0, r, -Math.PI / 2, Math.PI / 2);
      c.arc(0, 0, r - 0.09, Math.PI / 2, -Math.PI / 2, true);
      c.closePath();
    }
  },
};
const SPEAR: Ornament = {
  print: (c) => {
    poly(c, [-0.5, -0.045], [0.12, -0.045], [0.12, 0.045], [-0.5, 0.045]);
    blob(c, [0.54, 0], [0.2, -0.13], [0.04, 0], [0.2, 0.13]);
    disc(c, -0.1, 0, 0.09);
  },
};
const STAR: Ornament = { print: (c) => loop(c, Array.from({ length: 16 }, (_, k) => polar(k % 2 ? 0.2 : 0.48, (k / 16) * TAU)), false), free: (c) => disc(c, 0, 0, 0.09) };

/** The press lays one ornament after the other. Ink 0 is the dark one. */
interface Press {
  put: (ink: 0 | 1 | 2, ornament: Ornament, x: number, y: number, size: number, turn?: number, mirror?: boolean) => void;
  solid: (ink: 0 | 1 | 2, trace: Trace) => void;
  free: (trace: Trace) => void;
  own: readonly number[];
}
const DEG = Math.PI / 180;
const eye = ({ free, solid }: Press, x: number, y: number, r: number) => {
  free((c) => disc(c, x, y, r));
  solid(0, (c) => disc(c, x + r * 0.2, y, r * 0.55));
};

type Animal = (press: Press) => void;

/** Hands and leaves make a wheel */
const peacock: Animal = (press) => {
  const { put, solid } = press;
  for (let k = 0; k < 11; k++) put(k % 2 ? 1 : 2, LEAF, ...polar(0.45, (-172 + k * 16.4) * DEG, 0, 0.12), 0.2, (-172 + k * 16.4) * DEG);
  for (let k = 0; k < 10; k++) put(0, HAND, ...polar(0.31, (-168 + k * 17.4) * DEG, 0, 0.12), 0.2, (-168 + k * 17.4) * DEG);
  for (let k = 0; k < 7; k++) put(1, HEART, ...polar(0.18, (-160 + k * 23.4) * DEG, 0, 0.12), 0.13, (-160 + k * 23.4) * DEG);
  solid(2, (c) => {
    blob(c, [0, -0.02], [0.11, 0.12], [0.1, 0.3], [0, 0.38], [-0.1, 0.3], [-0.11, 0.12]);
    stem(c, [[0, 0.1], [0.012, -0.04], [0, -0.16]], [0.06, 0.042, 0.048]);
  });
  for (const [x, y] of [[0, 0.1], [-0.04, 0.18], [0.04, 0.18], [0, 0.26]]) put(0, SCALE, x, y, 0.075, Math.PI / 2);
  for (const a of [-120, -90, -60]) put(0, SPEAR, ...polar(0.075, a * DEG, 0, -0.18), 0.08, a * DEG);
  solid(1, (c) => poly(c, [0.03, -0.175], [0.1, -0.15], [0.03, -0.135]));
  eye(press, 0.012, -0.165, 0.018);
  for (const x of [-0.04, 0.04]) solid(0, (c) => stem(c, [[x, 0.36], [x, 0.45], [x + 0.04, 0.46]], [0.012, 0.012, 0.012]));
};

/** A mane of flourishes */
const lion: Animal = (press) => {
  const { put, solid, free } = press;
  solid(1, (c) => blob(c, [-0.05, 0.02], [0.3, 0.02], [0.44, 0.14], [0.42, 0.34], [0.2, 0.3], [-0.05, 0.32]));
  for (const x of [-0.06, 0.1, 0.28, 0.4]) {
    solid(1, (c) => stem(c, [[x, 0.2], [x, 0.42]], [0.055, 0.046]));
    put(0, TILE, x, 0.43, 0.085);
  }
  for (const [x, y] of [[0.14, 0.12], [0.26, 0.12], [0.37, 0.16], [0.2, 0.22], [0.31, 0.24]]) put(2, DIAMOND, x, y, 0.1);
  solid(0, (c) => stem(c, [[0.42, 0.16], [0.52, 0.04], [0.47, -0.12]], [0.022, 0.02, 0.018]));
  put(1, FLOURISH, 0.44, -0.2, 0.2, -1.2);
  for (let k = 0; k < 14; k++) put(k % 2 ? 0 : 2, FLOURISH, ...polar(0.29, (k / 14) * TAU, -0.18, -0.1), 0.23, (k / 14) * TAU + 0.5);
  solid(1, (c) => disc(c, -0.18, -0.1, 0.2));
  for (const side of [-1, 1]) solid(1, (c) => disc(c, -0.18 + side * 0.15, -0.26, 0.055));
  free((c) => disc(c, -0.18, -0.03, 0.09, 0.07));
  solid(0, (c) => poly(c, [-0.22, -0.09], [-0.14, -0.09], [-0.18, -0.045]));
  solid(0, (c) => {
    for (const side of [-1, 1]) stem(c, [[-0.18, -0.05], [-0.18 + side * 0.03, -0.005], [-0.18 + side * 0.065, -0.015]], [0.009, 0.009, 0.007]);
  });
  for (const side of [-1, 1]) eye(press, -0.18 + side * 0.075, -0.15, 0.03);
};

/** A snake of borders */
const snake: Animal = (press) => {
  const { put, solid } = press;
  const at = (t: number): Dot => [-0.48 + t * 0.88, 0.08 - Math.cos(t * TAU * 1.5) * 0.24 * (0.45 + t * 0.55)];
  // Equal steps along the curve
  let [walked, next] = [0, 0];
  let [k, last] = [0, at(0)];
  for (let i = 1; i <= 400; i++) {
    const spot = at(i / 400);
    walked += Math.hypot(spot[0] - last[0], spot[1] - last[1]);
    if (walked >= next && i < 392) {
      const size = 0.07 + 0.09 * Math.min(1, (i / 400) * 2);
      put(([0, 1, 2, 1] as const)[k % 4], k % 2 ? DIAMOND : TILE, ...spot, size, Math.atan2(spot[1] - last[1], spot[0] - last[0]));
      next = walked + size * 0.74;
      k++;
    }
    last = spot;
  }
  const [hx, hy] = at(1);
  solid(0, (c) => blob(c, [hx - 0.09, hy - 0.02], [hx - 0.02, hy - 0.12], [hx + 0.1, hy - 0.12], [hx + 0.17, hy - 0.04], [hx + 0.08, hy + 0.03], [hx - 0.04, hy + 0.05]));
  eye(press, hx + 0.045, hy - 0.075, 0.026);
  solid(1, (c) => {
    stem(c, [[hx + 0.15, hy - 0.03], [hx + 0.22, hy - 0.01]], [0.01, 0.009]);
    for (const y of [-0.04, 0.03]) stem(c, [[hx + 0.22, hy - 0.01], [hx + 0.26, hy + y]], [0.009, 0.006]);
  });
  for (const [x, y, k] of [[-0.42, -0.3, 1], [0.12, -0.32, 2], [-0.12, 0.4, 1]] as const) put(k, STAR, x, y, 0.1);
};

/** A curl that looks like a bird, and the egg that it laid */
const curlBird: Animal = (press) => {
  const { put, solid, free } = press;
  const shape: Dot[] = [[0.36, 0.24], [0.16, 0.06], [-0.06, -0.16], [-0.12, -0.32], [0.0, -0.42], [0.12, -0.33], [0.06, -0.18], [-0.14, -0.04], [-0.28, 0.12], [-0.2, 0.3], [0.0, 0.32], [0.18, 0.18], [0.3, -0.02]];
  solid(0, (c) => stem(c, shape, [0.03, 0.055, 0.062, 0.045, 0.034, 0.04, 0.046, 0.055, 0.072, 0.066, 0.046, 0.036, 0.026]));
  put(1, FLOURISH, 0.4, -0.1, 0.24, -0.9);
  put(2, LEAF, 0.44, 0.27, 0.2, 0.3);
  free((c) => stem(c, [[-0.27, 0.12], [-0.2, 0.28], [-0.05, 0.32]], [0.016, 0.02, 0.012]));
  // Its face is where the upper bow is
  solid(0, (c) => disc(c, 0.0, -0.33, 0.13));
  eye(press, 0.04, -0.36, 0.036);
  solid(1, (c) => poly(c, [0.12, -0.37], [0.27, -0.32], [0.12, -0.27]));
  for (const a of [-130, -95, -60]) put(1, HEART, ...polar(0.16, a * DEG, 0, -0.33), 0.1, a * DEG);
  put(2, LEAF, -0.05, 0.12, 0.26, 0.5);
  for (const x of [-0.12, 0.0]) solid(1, (c) => stem(c, [[x, 0.36], [x, 0.45], [x + 0.045, 0.45]], [0.012, 0.012, 0.012]));
  solid(2, (c) => blob(c, [-0.42, 0.16], [-0.32, 0.32], [-0.34, 0.43], [-0.42, 0.46], [-0.5, 0.43], [-0.52, 0.32]));
  put(0, HEART, -0.42, 0.34, 0.13, -Math.PI / 2);
  for (let k = 0; k < 5; k++) put(1, LEAF, -0.56 + k * 0.075, 0.47, 0.13, (-150 + k * 30) * DEG);
};

const fish: Animal = (press) => {
  const { put, solid } = press;
  put(0, PALMETTE, 0.42, 0.02, 0.3);
  for (const [x, y, a] of [[-0.02, -0.27, -65], [0.12, -0.22, -45], [0.02, 0.29, 60]]) put(1, LEAF, x, y, 0.2, a * DEG);
  const body: Trace = (c) => blob(c, [-0.46, 0.02], [-0.26, -0.2], [0.02, -0.25], [0.3, -0.06], [0.34, 0.02], [0.3, 0.1], [0.02, 0.29], [-0.26, 0.24]);
  solid(2, body);
  for (let i = 0; i < 6; i++) for (let j = -2; j <= 2; j++) {
    const [x, y] = [-0.16 + i * 0.075, 0.02 + (j + (i % 2) * 0.5) * 0.1];
    if (Math.abs(y - 0.02) < 0.2 - Math.max(0, i - 1.5) * 0.045) put(i % 2 ? 1 : 0, SCALE, x, y, 0.095, Math.PI);
  }
  eye(press, -0.3, -0.04, 0.045);
  solid(0, (c) => stem(c, [[-0.43, 0.08], [-0.37, 0.1], [-0.33, 0.07]], [0.012, 0.012, 0.01]));
  for (const [x, y, s] of [[-0.5, -0.16, 0.07], [-0.44, -0.28, 0.1], [-0.52, -0.4, 0.07]]) put(2, ROSETTE, x, y, s);
};

const owl: Animal = (press) => {
  const { put, solid } = press;
  solid(0, (c) => {
    blob(c, [-0.2, -0.3], [0.2, -0.3], [0.24, 0.0], [0.17, 0.34], [-0.17, 0.34], [-0.24, 0.0]);
    for (const side of [-1, 1]) poly(c, [side * 0.21, -0.24], [side * 0.23, -0.46], [side * 0.06, -0.33]);
  });
  for (const side of [-1, 1]) for (let k = 0; k < 5; k++) put(k % 2 ? 1 : 2, LEAF, side * (0.25 + (k % 2) * 0.05), -0.08 + k * 0.09, 0.23, (90 - side * (28 - k * 3)) * DEG);
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4 - (j % 2); i++) put(j % 2 ? 1 : 2, SCALE, (i - (3 - (j % 2)) / 2) * 0.09, 0.02 + j * 0.075, 0.09, Math.PI / 2);
  for (const side of [-1, 1]) {
    put(2, ROSETTE, side * 0.1, -0.17, 0.21);
    eye(press, side * 0.1, -0.17, 0.05);
  }
  solid(1, (c) => poly(c, [-0.035, -0.12], [0.035, -0.12], [0, -0.04]));
  solid(0, (c) => stem(c, [[-0.44, 0.4], [0.44, 0.4]], [0.022, 0.022]));
  for (const side of [-1, 1]) {
    put(1, PALMETTE, side * 0.09, 0.4, 0.1, Math.PI / 2);
    put(2, HEART, side * 0.42, 0.33, 0.14, (-90 + side * 30) * DEG);
  }
};

const elephant: Animal = (press) => {
  const { put, solid } = press;
  solid(2, (c) => {
    blob(c, [-0.2, -0.2], [0.14, -0.27], [0.42, -0.14], [0.47, 0.12], [0.3, 0.2], [-0.16, 0.2]);
    disc(c, -0.24, -0.12, 0.18, 0.2);
    for (const x of [-0.13, 0.04, 0.24, 0.39]) stem(c, [[x, 0.1], [x, 0.4]], [0.07, 0.064]);
  });
  for (const x of [-0.13, 0.04, 0.24, 0.39]) put(0, TILE, x, 0.4, 0.12);
  for (const [k, [x, y]] of ([[0.16, -0.12], [0.31, -0.06], [0.2, 0.05], [0.36, 0.1]] as Dot[]).entries()) put(k % 2 ? 0 : 1, ROSETTE, x, y, 0.14);
  // A trunk of beads
  for (let k = 0; k < 9; k++) {
    const [x, y] = [-0.38 - Math.sin(k * 0.24) * 0.1 - (k > 6 ? (k - 6) * 0.045 : 0), -0.04 + Math.min(k, 7) * 0.058 - (k > 7 ? 0.0 : 0)];
    solid(k % 2 ? 0 : 1, (c) => disc(c, x, y, 0.062 - k * 0.0035, 0.034));
  }
  put(0, PALMETTE, -0.1, -0.1, 0.32, 0.25);
  eye(press, -0.31, -0.17, 0.028);
  solid(0, (c) => stem(c, [[0.46, 0.0], [0.53, 0.1], [0.5, 0.2]], [0.014, 0.012, 0.012]));
  put(1, HEART, 0.5, 0.25, 0.1, Math.PI / 2);
  for (let k = 0; k < 4; k++) put(1, DIAMOND, 0.02 + k * 0.1, -0.24 + Math.abs(k - 1) * 0.012, 0.07);
};

const butterfly: Animal = (press) => {
  const { put, solid } = press;
  for (const side of [-1, 1]) {
    solid(1, (c) => blob(c, [side * 0.04, -0.04], [side * 0.2, -0.38], [side * 0.46, -0.38], [side * 0.48, -0.12], [side * 0.26, 0.04]));
    solid(2, (c) => blob(c, [side * 0.04, 0.02], [side * 0.28, 0.02], [side * 0.42, 0.18], [side * 0.3, 0.38], [side * 0.12, 0.3]));
    put(0, ROSETTE, side * 0.33, -0.22, 0.24);
    put(2, HEART, side * 0.17, -0.12, 0.17, side > 0 ? -0.7 : Math.PI + 0.7);
    put(1, DIAMOND, side * 0.26, 0.2, 0.19);
    for (let k = 0; k < 6; k++) put(0, SCALE, ...polar(0.5 - (k > 3 ? 0.06 : 0) - Math.abs(k - 1.5) * 0.012, (side > 0 ? -44 + k * 15 : -136 - k * 15) * DEG, 0, 0), 0.085, (side > 0 ? -44 + k * 15 : -136 - k * 15) * DEG);
    solid(0, (c) => {
      stem(c, [[side * 0.015, -0.24], [side * 0.05, -0.38], [side * 0.13, -0.43]], [0.01, 0.009, 0.009]);
      disc(c, side * 0.14, -0.43, 0.024);
    });
  }
  for (let k = 0; k < 6; k++) solid(k % 2 ? 2 : 0, (c) => disc(c, 0, -0.1 + k * 0.075, 0.05 - Math.max(0, k - 1) * 0.005, 0.04));
  solid(0, (c) => disc(c, 0, -0.2, 0.07));
  for (const side of [-1, 1]) eye(press, side * 0.03, -0.21, 0.02);
};

const turtle: Animal = (press) => {
  const { put, solid, free } = press;
  for (const [x, a] of [[-0.24, 120], [-0.12, 95], [0.2, 85], [0.33, 60]]) put(2, LEAF, x, 0.3, 0.25, a * DEG);
  solid(2, (c) => stem(c, [[0.3, 0.12], [0.46, 0.0], [0.5, -0.06]], [0.06, 0.055, 0.08]));
  put(2, LEAF, -0.45, 0.24, 0.16, 160 * DEG);
  const shell: Trace = (c) => {
    c.moveTo(-0.42, 0.2);
    c.bezierCurveTo(-0.38, -0.42, 0.34, -0.42, 0.38, 0.2);
    c.closePath();
  };
  solid(0, shell);
  put(1, ROSETTE, -0.02, -0.09, 0.27);
  for (const side of [-1, 1]) {
    put(2, DIAMOND, -0.02 + side * 0.2, -0.05, 0.17);
    put(1, HEART, -0.02 + side * 0.25, 0.1, 0.15, side > 0 ? 0.5 : Math.PI - 0.5);
  }
  for (let k = 0; k < 9; k++) put(k % 2 ? 1 : 2, TILE, -0.38 + k * 0.09, 0.2, 0.088);
  free((c) => disc(c, 0.52, -0.08, 0.026));
  solid(0, (c) => {
    disc(c, 0.525, -0.08, 0.014);
    stem(c, [[0.5, -0.02], [0.54, -0.01], [0.57, -0.035]], [0.008, 0.008, 0.007]);
  });
};

const porcupine: Animal = (press) => {
  const { put, solid } = press;
  for (let j = 0; j < 3; j++) for (let k = 0; k < 11 - j * 2; k++) {
    const a = (-196 + j * 14 + k * 15.5) * DEG;
    put(([0, 1, 2] as const)[(j + k) % 3], SPEAR, ...polar(0.36 - j * 0.09, a, 0.05, 0.2), 0.27, a);
  }
  solid(0, (c) => {
    blob(c, [-0.46, 0.24], [-0.32, 0.1], [-0.12, 0.05], [0.18, 0.06], [0.34, 0.22], [0.28, 0.36], [-0.2, 0.36]);
    disc(c, -0.24, 0.07, 0.05);
  });
  solid(1, (c) => disc(c, -0.47, 0.235, 0.034));
  eye(press, -0.31, 0.17, 0.03);
  for (const x of [-0.16, 0.0, 0.18]) put(2, ROSETTE, x, 0.24, 0.13);
  for (const x of [-0.2, -0.08, 0.14, 0.24]) put(1, HEART, x, 0.41, 0.11, Math.PI / 2);
};

const crocodile: Animal = (press) => {
  const { put, solid, free } = press;
  const back = (x: number) => -0.02 + 0.1 * Math.max(0, x - 0.1) ** 2 * 6;
  for (let k = 0; k < 9; k++) put(k % 2 ? 1 : 0, SPEAR, -0.1 + k * 0.075, back(-0.1 + k * 0.075) - 0.05, 0.15, -100 * DEG);
  solid(2, (c) => {
    stem(c, [[-0.2, 0.1], [0.1, 0.1], [0.34, 0.16], [0.54, 0.32]], [0.12, 0.13, 0.09, 0.02]);
    poly(c, [-0.18, -0.02], [-0.56, 0.02], [-0.56, 0.09], [-0.18, 0.14]);
    poly(c, [-0.18, 0.12], [-0.52, 0.24], [-0.5, 0.29], [-0.14, 0.24]);
    disc(c, -0.2, -0.03, 0.07);
    disc(c, -0.54, 0.04, 0.045);
  });
  solid(1, (c) => poly(c, [-0.16, 0.13], [-0.55, 0.08], [-0.5, 0.245]));
  for (let k = 0; k < 6; k++) {
    free((c) => poly(c, [-0.54 + k * 0.058, 0.082 + k * 0.007], [-0.49 + k * 0.058, 0.088 + k * 0.007], [-0.512 + k * 0.058, 0.14 + k * 0.004]));
    free((c) => poly(c, [-0.5 + k * 0.055, 0.236 - k * 0.019], [-0.45 + k * 0.055, 0.218 - k * 0.019], [-0.48 + k * 0.055, 0.18 - k * 0.014]));
  }
  for (let k = 0; k < 6; k++) put(k % 2 ? 0 : 1, k % 2 ? DIAMOND : TILE, -0.1 + k * 0.095, 0.1 + Math.max(0, k - 3) * 0.035, 0.1 - Math.max(0, k - 3) * 0.012);
  for (const x of [-0.12, 0.18]) for (const dx of [0, 0.1]) put(0, PALMETTE, x + dx, 0.28, 0.17, Math.PI / 2);
  eye(press, -0.2, -0.05, 0.032);
};

const cock: Animal = (press) => {
  const { put, solid } = press;
  for (let k = 0; k < 6; k++) put(([0, 1, 2] as const)[k % 3], FLOURISH, 0.26 + k * 0.022, -0.2 + k * 0.075, 0.38 - k * 0.02, (-62 + k * 17) * DEG);
  solid(1, (c) => {
    blob(c, [-0.26, -0.14], [-0.14, 0.02], [0.08, 0.02], [0.22, -0.02], [0.18, 0.2], [0.0, 0.3], [-0.2, 0.22], [-0.3, 0.04]);
    stem(c, [[-0.18, 0.04], [-0.22, -0.16], [-0.2, -0.26]], [0.1, 0.065, 0.065]);
  });
  for (const a of [-140, -105, -70, -35]) put(0, HEART, ...polar(0.09, a * DEG, -0.2, -0.28), 0.12, a * DEG);
  for (const [k, [x, y]] of ([[-0.17, 0.05], [-0.05, 0.06], [-0.11, 0.15], [0.02, 0.15]] as Dot[]).entries()) put(k % 2 ? 0 : 2, SCALE, x, y, 0.12, Math.PI / 2);
  put(2, LEAF, 0.08, 0.1, 0.25, 0.2);
  solid(2, (c) => poly(c, [-0.255, -0.29], [-0.36, -0.25], [-0.255, -0.22]));
  put(0, HEART, -0.25, -0.16, 0.09, Math.PI / 2);
  eye(press, -0.215, -0.27, 0.022);
  for (const x of [-0.08, 0.05]) {
    solid(0, (c) => stem(c, [[x, 0.26], [x, 0.4]], [0.014, 0.014]));
    put(0, PALMETTE, x, 0.42, 0.11, Math.PI / 2);
  }
};

const ANIMALS: readonly Animal[] = [peacock, lion, snake, curlBird, butterfly, elephant, fish, owl, crocodile, turtle, cock, porcupine];

// scheme-mode: semantic
export const letterpressOrnamentZoo: PatternGenerator = {
  name: 'letterpress-ornament-zoo',
  displayName: 'Letterpress Ornament Zoo',
  description:
    'The metal ornaments have left the type case and formed animals: a peacock of hands and leaves, a lion of flourishes, a snake of borders. The printer tries to catch them and has ink on the nose, and a big curl has laid an egg.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const ornamentSize = getParam(options, paramDefs, 'ornamentSize');
    const animals = Math.round(getParam(options, paramDefs, 'animals'));
    const inkTexture = getParam(options, paramDefs, 'inkTexture');
    const { pen, look, colors, halfX, halfY } = openStage(ctx, options, getParam(options, paramDefs, 'granularity'), 0.44, 124, 0.0105);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, first, firstJob] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    const [wide, high] = [1.2, 1.06];
    const [offX, offY] = [(slideX - 0.5) * wide, (slideY - 0.5) * high * 0.5];
    const grey = (level: number) => lerpColor(ink, pale, level);
    const gold = single ? grey(night ? 0.62 : 0.6) : near(look, 44, 0.72);
    const paper = single ? grey(night ? 0.06 : 0.97) : night ? lerpColor(ink, near(look, 220, 0.4), 0.1) : lerpColor(pale, gold, 0.1);
    const dark = night ? grey(0.94) : grey(0.04);
    const inks = [
      dark,
      single ? grey(night ? 0.7 : 0.34) : near(look, 8, night ? 0.6 : 0.5),
      single ? grey(night ? 0.46 : 0.6) : near(look, 205, night ? 0.6 : 0.42),
    ];
    const greens = [inks[2], single ? inks[2] : near(look, 135, night ? 0.56 : 0.42), single ? inks[2] : near(look, 44, night ? 0.7 : 0.62)];

    pen.flat(paper, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (let row = Math.floor((-halfY - offY) / high) - 1; row <= Math.ceil((halfY - offY) / high) + 1; row++) {
      const shift = offX + wrap(row, 2) * wide * 0.5;
      const cy = offY + row * high;
      for (let col = Math.floor((-halfX - shift) / wide) - 1; col <= Math.ceil((halfX - shift) / wide) + 1; col++) {
        const cx = shift + col * wide;
        const own = rolls(cellAt(row, col), 12);
        const serial = col + row * 6;
        const job = wrap(serial + Math.floor(firstJob * 5), 5) === 0;
        const third = greens[wrap(col + row * 2, 3)];
        const tones = [inks[0], inks[1], third];
        // The inks do not meet exactly
        const offset = [0, 1, 2].map((k): Dot => polar(0.002 + (0.004 + own[k] * 0.011) * inkTexture, own[k + 3] * TAU));

        // Halftone dots behind, thicker below
        const tint = lerpColor(paper, job ? gold : [gold, inks[1], third][wrap(col * 2 + row, 3)], night ? 0.36 : 0.4);
        for (let i = -8; i <= 8; i++) for (let j = -7; j <= 7; j++) {
          const [x, y] = [(i + wrap(j, 2) * 0.5) * 0.066, j * 0.066];
          const far = (x / 0.54) ** 2 + (y / 0.47) ** 2;
          if (far < 1) pen.disc(tint, cx + x, cy + y, 0.012 + (1 - far) * 0.012 + (y + 0.46) * 0.013);
        }

        const pressAt = (p: Pen): Press => {
          const lay = (color: string, trace: Trace, [dx, dy]: Dot) => {
            p.ctx.save();
            p.ctx.translate(dx, dy);
            p.ctx.fillStyle = color;
            p.ctx.beginPath();
            trace(p.ctx);
            p.ctx.fill();
            p.ctx.restore();
          };
          return {
            own,
            solid: (k, trace) => lay(tones[k], trace, offset[k]),
            free: (trace) => lay(paper, trace, [0, 0]),
            put: (k, { print, free }, x, y, size, turn = 0, mirror = false) => {
              const { ctx: c } = p;
              c.save();
              c.translate(x + offset[k][0], y + offset[k][1]);
              c.rotate(turn);
              c.scale(size * ornamentSize, size * ornamentSize * (mirror ? -1 : 1));
              // A thin free edge, so that the ornaments stay apart
              c.fillStyle = tones[k];
              c.strokeStyle = paper;
              c.lineWidth = 0.013 / size;
              c.lineJoin = 'round';
              c.beginPath();
              print(c);
              c.stroke();
              c.fill();
              if (free) {
                c.fillStyle = paper;
                c.beginPath();
                free(c);
                c.fill();
              }
              c.restore();
            },
          };
        };

        if (!job) {
          // Turns through the animals and leaves out the jobs
          const index = serial - Math.floor((serial + Math.floor(firstJob * 5)) / 5);
          const animal = ANIMALS[wrap(index + Math.floor(first * animals), animals)];
          pen.at(cx, cy, 1.02, (p) => animal(pressAt(p)), 0, own[6] < 0.5);
        } else {
          const wear: Wear = { ...wearOf(look, crowdAt(row, col, 1), tint, colors.map((color) => toned(look, color, night ? 0.6 : 0.46))), sleeve: 0.5, legs: 'trousers' };
          const apron: Extras['chest'] = (q) => q.form(lerpColor(inks[2], ink, 0.2), (c) => {
            c.moveTo(-0.07, 0.05);
            c.lineTo(0.08, 0.05);
            c.lineTo(0.14, 0.44);
            c.lineTo(-0.1, 0.44);
            c.closePath();
          });
          const inkNose: Extras['head'] = (q) => {
            q.disc(ink, 0.76, 0.14, 0.2, 0.17);
          };
          const iron = lerpColor(ink, pale, night ? 0.34 : 0.2);
          const task = wrap(Math.floor((serial + Math.floor(firstJob * 5)) / 5), 3);
          pen.at(cx, cy + 0.46, 1, (p) => {
            if (task === 0) {
              // The iron press
              for (const x of [-0.42, 0.1]) p.box(iron, x, -0.82, 0.08, 0.82, 0.01);
              p.form(iron, (c) => {
                c.moveTo(-0.46, -0.76);
                c.quadraticCurveTo(-0.13, -1.02, 0.22, -0.76);
                c.lineTo(0.22, -0.68);
                c.lineTo(-0.46, -0.68);
                c.closePath();
              });
              p.at(-0.12, -0.8, 0.13, (q) => {
                q.form(gold, (c) => STAR.print(c), 0.07);
              });
              p.box(gold, -0.155, -0.7, 0.07, 0.2);
              for (const y of [-0.64, -0.58]) p.line(ink, 0.01, [-0.15, y], [-0.09, y - 0.02]);
              p.box(inks[1], -0.33, -0.5, 0.42, 0.07, 0.01);
              p.box(pale, -0.31, -0.33, 0.38, 0.025);
              p.box(gold, -0.36, -0.3, 0.48, 0.06, 0.01);
              p.box(iron, -0.38, -0.24, 0.52, 0.05, 0.01);
              for (const x of [-0.46, 0.06]) p.box(iron, x, -0.05, 0.16, 0.05, 0.01);
              p.line(ink, 0.05, [-0.1, -0.58], [0.26, -0.5]);
              p.line(inks[1], 0.03, [-0.1, -0.58], [0.26, -0.5]);
              p.at(0.4, 0, 0.72, (q) => drawPerson(q, { ...wear, hat: 'cap' }, { ...STANCES.hold, hands: [[0.2, -0.66], [0.22, -0.7]], mood: 'puff' }, { chest: apron, head: inkNose }), 0, true, 0.0145);
            } else if (task === 1) {
              // Catches an ornament that flies away
              p.at(-0.2, 0, 0.84, (q) => drawPerson(q, wear, { ...STANCES.run, hands: [[-0.2, -0.62], [0.37, -0.82]], arms: [1, 1], mood: 'open' }, { chest: apron, head: inkNose, held: [null, (t) => {
                t.line(ink, 0.05, [-0.1, 0.12], [0.2, -0.24]);
                t.line(gold, 0.03, [-0.1, 0.12], [0.2, -0.24]);
                t.form(withAlpha(pale, 0.7), (c) => {
                  c.moveTo(0.16, -0.3);
                  c.quadraticCurveTo(0.24, -0.02, 0.46, -0.02);
                  c.quadraticCurveTo(0.46, -0.2, 0.36, -0.36);
                  c.closePath();
                });
                t.curve(inks[1], 0.034, [[0.15, -0.3], [0.26, -0.37], [0.37, -0.37]]);
              }] }), 0, false, 0.0125);
              const press = pressAt(p);
              for (const [k, [x, y, a, o]] of ([[0.36, -0.86, -0.5, HAND], [0.44, -0.62, 0.3, LEAF], [0.12, -0.92, -1.2, HEART], [0.42, -0.24, 0.5, FLOURISH], [-0.44, -0.8, -2.4, STAR]] as const).entries()) {
                press.put(([0, 1, 2] as const)[k % 3], o, x, y, 0.2, a);
                // Small legs
                for (const dx of [-0.03, 0.03]) p.line(dark, 0.012, [x + dx, y + 0.06], [x + dx * 1.6, y + 0.12], [x + dx * 1.6 + 0.025, y + 0.12]);
              }
            } else {
              // Rolls out the ink
              p.box(gold, -0.14, -0.34, 0.6, 0.06, 0.01);
              for (const x of [-0.1, 0.38]) p.box(gold, x, -0.29, 0.05, 0.29);
              p.box(pale, -0.08, -0.375, 0.46, 0.035);
              p.form(inks[1], (c) => blob(c, [0.0, -0.37], [0.14, -0.395], [0.33, -0.385], [0.36, -0.36], [0.16, -0.355]), 0);
              p.at(-0.3, 0, 0.82, (q) => drawPerson(q, { ...wear, hat: 'band', hatColor: inks[1] }, { ...STANCES.hold, hands: [[0.3, -0.66], [0.36, -0.68]], mood: 'smile' }, { chest: apron, head: inkNose }), 0, false, 0.0128);
              p.line(ink, 0.05, [-0.02, -0.56], [0.1, -0.5]);
              p.line(gold, 0.03, [-0.02, -0.56], [0.1, -0.5]);
              p.arc(ink, 0.022, 0.15, -0.46, 0.07, Math.PI * 0.9, Math.PI * 1.9);
              p.ball(inks[1], 0.16, -0.44, 0.066);
              p.ball(ink, 0.16, -0.44, 0.02, 0.02, 0, 0);
              const press = pressAt(p);
              press.put(0, ROSETTE, 0.32, -0.72, 0.24);
              press.put(1, LEAF, 0.34, -0.14, 0.2, 0.4);
              press.put(2, HAND, 0.1, -0.13, 0.22, -0.3);
            }
          });
        }

        // Small ornaments between the animals
        const corner = pressAt(pen);
        corner.put(1, STAR, cx - wide * 0.5, cy - high * 0.26, 0.085);
        corner.put(2, DIAMOND, cx - wide * 0.5, cy - high * 0.38, 0.05);
        corner.put(0, DIAMOND, cx - wide * 0.5, cy - high * 0.15, 0.05);
        // The metal did not take the ink everywhere
        const flecks = 130;
        const spots = cellAt(row, col, 5);
        ctx.fillStyle = paper;
        ctx.beginPath();
        for (let k = 0; k < flecks; k++) {
          const [a, b, d] = [spots(), spots(), spots()];
          if (k >= inkTexture * flecks) continue;
          const [x, y, r] = [cx + (a - 0.5) * wide, cy + (b - 0.5) * high, 0.003 + d * d * 0.0075];
          disc(ctx, x, y, r, r * (0.6 + a * 0.4), d * 3);
        }
        ctx.fill();
      }
    }
    ctx.restore();
  },
};
