import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'animalSize', label: 'Animal Size', min: 0.85, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'slotDepth', label: 'Slot Depth', min: 0.6, max: 1.3, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'builders', label: 'Builders', min: 0.6, max: 1, step: 0.05, defaultValue: 1 },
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

// ── The plane ─────────

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

// ── Animals on two legs, one unit tall, standing on y = 0 ─────────

type Kind = 'mouse' | 'cat' | 'bear' | 'rabbit' | 'fox' | 'frog' | 'wombat' | 'beaver' | 'otter' | 'dog' | 'pig' | 'mole' | 'goat' | 'sheep' | 'kangaroo' | 'lion' | 'monkey' | 'penguin' | 'duck' | 'elephant' | 'hedgehog' | 'owl' | 'raccoon' | 'koala';

interface Coat {
  kind: Kind;
  base: string;
  mark: string;
  muzzle: string;
  nose: string;
  inner: string;
  /** For eyes and mouth on the fur, and on the muzzle */
  line: string;
  lip: string;
}
const FURS: Record<Kind, readonly [hue: number, level: number]> = {
  mouse: [-1, 0.66], cat: [32, 0.6], bear: [24, 0.38], rabbit: [-1, 0.86], fox: [18, 0.52], frog: [120, 0.55], wombat: [24, 0.44], beaver: [22, 0.36],
  otter: [24, 0.4], dog: [36, 0.72], pig: [350, 0.72], mole: [250, 0.46], goat: [-1, 0.9], sheep: [-1, 0.94], kangaroo: [22, 0.56], lion: [42, 0.68],
  monkey: [24, 0.4], penguin: [220, 0.2], duck: [48, 0.8], elephant: [215, 0.58], hedgehog: [28, 0.42], owl: [30, 0.46], raccoon: [-1, 0.52], koala: [-1, 0.6],
};

/** The natural colour as far as the palette has it, and clear of what lies behind */
function coatOf(look: Look, kind: Kind, behind: string, shift = 0): Coat {
  const [hue, level] = FURS[kind];
  const wanted = hue < 0 ? lerpColor(look.ink, look.pale, level) : near(look, hue, Math.max(0.12, Math.min(0.95, level + shift)));
  // A pale fur has its dark outline on a pale ground
  let base = level > 0.8 && !look.night ? wanted : distinct(behind, [wanted, light(look, wanted, 0.35), deep(look, wanted, 0.4), look.pale, look.ink], 58);
  // Fur is never so dark that eyes would have to be pale
  if (kind !== 'penguin') for (let k = 0; k < 7 && distinct(base, [look.ink, look.pale], 90) !== look.ink; k++) base = lerpColor(base, look.pale, 0.1);
  const muzzle = distinct(base, [kind === 'sheep' || kind === 'goat' ? deep(look, base, 0.24) : light(look, base, 0.62), deep(look, base, 0.35)], 34);
  const line = distinct(base, [look.ink, look.pale], 90);
  return { kind, base, mark: distinct(base, [deep(look, base, 0.45), light(look, base, 0.5)], 40), muzzle, nose: kind === 'pig' ? deep(look, base, 0.2) : line, inner: lerpColor(base, look.single ? look.pale : near(look, 355, 0.68), 0.6), line, lip: distinct(muzzle, [look.ink, look.pale], 90) };
}

/** Which animals have which ears */
const EARS: Partial<Record<Kind, 'round' | 'point' | 'long' | 'flop' | 'wide'>> = {
  mouse: 'wide', cat: 'point', bear: 'round', rabbit: 'long', fox: 'point', wombat: 'round', beaver: 'round', otter: 'round', dog: 'flop', pig: 'point', goat: 'flop', sheep: 'flop',
  kangaroo: 'long', lion: 'round', monkey: 'round', hedgehog: 'round', raccoon: 'point', koala: 'wide',
};

/** A head with a radius of one. `turn` from -1 to 1 looks to a side. */
function beastHead(pen: Pen, coat: Coat, mood: Mood = 'smile', turn = 0) {
  const { look } = pen;
  const { kind, base, mark, muzzle, nose, inner, line, lip } = coat;
  const ears = EARS[kind];
  const dx = turn * 0.3;
  if (kind === 'lion') pen.form(mark, (c) => {
    for (let i = 0; i < 14; i++) c.arc(...polar(1.12, (i / 14) * TAU, 0, 0.02), 0.34, (i / 14) * TAU - 1.3, (i / 14) * TAU + 1.3);
    c.closePath();
  });
  if (kind === 'hedgehog') pen.poly(mark, Array.from({ length: 34 }, (_, i): Dot => polar(i % 2 ? 1.08 : 1.48, (i / 34) * TAU, -dx * 0.6, -0.12)));
  if (kind === 'sheep') pen.form(base, (c) => {
    for (let i = 0; i < 10; i++) c.arc(...polar(0.92, (i / 10) * TAU, 0, -0.16), 0.4, (i / 10) * TAU - 1.2, (i / 10) * TAU + 1.2);
    c.closePath();
  });
  if (kind === 'goat') for (const s of [-1, 1]) pen.limb(light(look, nose, 0.35), [[s * 0.3, -0.7], [s * 0.5, -1.4], [s * 0.95, -1.66]], [0.17, 0.14, 0.04]);
  if (kind === 'elephant') for (const s of [-1, 1]) {
    const ear: Dot[] = [[s * 0.6, -0.72], [s * 1.35, -0.95], [s * 1.9, -0.35], [s * 1.7, 0.5], [s * 1.1, 0.75], [s * 0.7, 0.4]];
    pen.blob(base, ear);
    pen.blob(inner, ear.map(([x, y]): Dot => [s * 1.15 + (x - s * 1.15) * 0.66, y * 0.66 - 0.03]), 0);
  }
  if (ears) for (const s of [-1, 1]) {
    if (kind === 'otter') pen.ball(base, s * 0.9 + dx * 0.4, -0.5, 0.22);
    else if (ears === 'round') {
      pen.ball(base, s * 0.7 + dx * 0.4, -0.66, 0.34);
      pen.disc(inner, s * 0.7 + dx * 0.4, -0.64, 0.18);
    } else if (ears === 'wide') {
      pen.ball(base, s * 0.92 + dx * 0.4, -0.62, 0.55);
      pen.disc(inner, s * 0.92 + dx * 0.4, -0.6, 0.35);
    } else if (ears === 'point') {
      const up = kind === 'pig' ? 0.24 : 0;
      pen.poly(base, [[s * 0.2, -0.72], [s * 0.86, -1.36 + up], [s * 1.0, -0.2]]);
      pen.facet(inner, [s * 0.44, -0.74], [s * 0.8, -1.1 + up], [s * 0.84, -0.5]);
    } else if (ears === 'long') {
      pen.limb(base, [[s * 0.36, -0.6], [s * 0.48, -1.35], [s * (kind === 'rabbit' ? 0.62 : 0.86), -1.95]], [0.2, 0.3, 0.12]);
      pen.limb(inner, [[s * 0.4, -0.85], [s * 0.49, -1.35], [s * (kind === 'rabbit' ? 0.58 : 0.76), -1.76]], [0.08, 0.15, 0.05], 0);
    } else pen.limb(kind === 'dog' ? mark : muzzle, [[s * 0.66, -0.56], [s * 1.18, -0.3], [s * 1.2, 0.35]], [0.2, 0.3, 0.2]);
  }
  if (kind === 'frog') for (const s of [-1, 1]) pen.ball(base, s * 0.5 + dx, -0.72, 0.38);
  const wide = kind === 'frog' || kind === 'otter' ? 1.14 : kind === 'wombat' || kind === 'beaver' ? 1.08 : kind === 'goat' || kind === 'kangaroo' || kind === 'sheep' ? 0.8 : 1;
  const face = kind === 'sheep' ? muzzle : base;
  const skull: Dot[] = [[0, -0.92], [0.62 * wide, -0.76], [0.98 * wide, -0.12], [0.9 * wide, 0.5], [0.42 * wide, 0.9], [0, 0.96], [-0.42 * wide, 0.9], [-0.9 * wide, 0.5], [-0.98 * wide, -0.12], [-0.62 * wide, -0.76]];
  const outline = (c: Ctx) => traceSmooth(c, skull);
  pen.form(face, outline);
  pen.clip(outline, () => {
    if (kind === 'cat') for (const x of [-0.3, 0, 0.3]) pen.limb(mark, [[x * 1.2 + dx, -1], [x * 0.8 + dx, -0.5]], [0.11, 0.03], 0);
    if (kind === 'fox') for (const s of [-1, 1]) pen.disc(muzzle, s * 0.72 + dx, 0.62, 0.62, 0.5);
    if (kind === 'raccoon') for (const s of [-1, 1]) pen.disc(mark, s * 0.46 + dx, -0.05, 0.42, 0.27, s * 0.35);
    if (kind === 'penguin' || kind === 'owl' || kind === 'monkey') for (const s of [-1, 1]) pen.disc(muzzle, s * 0.38 + dx, 0.05, 0.5, 0.52);
    if (kind === 'monkey') pen.disc(muzzle, dx, 0.5, 0.68, 0.48);
    if (kind === 'hedgehog') pen.disc(muzzle, dx, 0.3, 0.78, 0.72);
    if (kind === 'dog') pen.disc(mark, 0.5 + dx, -0.2, 0.42, 0.5, 0.2);
  });
  const patched = kind === 'penguin' || kind === 'owl' || kind === 'monkey' || kind === 'hedgehog' || kind === 'sheep';
  const [ey, gap] = kind === 'frog' ? [-0.74, 0.5] : [-0.08, kind === 'goat' || kind === 'kangaroo' || kind === 'sheep' ? 0.4 : 0.44];
  for (const s of [-1, 1]) {
    const tone = kind === 'raccoon' ? distinct(mark, [look.pale, look.ink], 90) : kind === 'dog' && s > 0 ? distinct(mark, [look.ink, look.pale], 90) : patched ? lip : line;
    const x = s * gap + dx;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.11, x, mood === 'sleep' ? ey - 0.08 : ey + 0.1, 0.17, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else {
      pen.disc(tone, x, ey, 0.13, 0.17);
      pen.disc(distinct(tone, [look.pale, look.ink], 90), x - 0.04, ey - 0.06, 0.045);
    }
    if (kind !== 'frog' && kind !== 'raccoon') pen.disc(withAlpha(inner, 0.7), s * 0.68 + dx, 0.24, 0.18, 0.12);
  }
  const mx = dx * 1.7;
  if (kind === 'duck' || kind === 'penguin' || kind === 'owl') {
    const bill = distinct(muzzle, [look.single ? look.ink : near(look, 34, 0.62), look.ink, look.pale], 60);
    if (kind === 'duck') {
      if (mood === 'open' || mood === 'laugh') pen.ball(deep(look, bill, 0.35), mx, 0.52, 0.4, 0.26);
      pen.ball(bill, mx, 0.34, 0.6, 0.24);
      for (const s of [-1, 1]) pen.disc(deep(look, bill, 0.6), mx + s * 0.14, 0.27, 0.05, 0.03);
    } else pen.poly(bill, [[mx - 0.2, 0.12], [mx + 0.2, 0.12], [mx, 0.56]]);
    return;
  }
  if (kind === 'elephant') {
    pen.limb(base, [[mx, 0.1], [mx * 1.2, 0.7], [mx * 1.4 + 0.1, 1.25], [mx * 1.4 + 0.42, 1.42]], [0.32, 0.27, 0.2, 0.16]);
    for (const y of [0.45, 0.72, 0.98]) pen.arc(mark, 0.05, mx * 1.2, y - 0.1, 0.24, 0.8, 2.34);
    for (const s of [-1, 1]) pen.limb(look.pale, [[mx * 0.6 + s * 0.42, 0.55], [mx * 0.6 + s * 0.62, 0.85]], [0.1, 0.05]);
    return;
  }
  if (kind === 'pig') {
    pen.ball(nose, mx, 0.28, 0.42, 0.3);
    for (const s of [-1, 1]) pen.disc(deep(look, nose, 0.7), mx + s * 0.15, 0.28, 0.07, 0.11);
  } else if (kind !== 'frog' && kind !== 'sheep' && kind !== 'monkey' && kind !== 'hedgehog') {
    const big = kind === 'goat' || kind === 'kangaroo' ? 1.1 : 1;
    pen.disc(muzzle, mx, 0.42 * big, 0.5, 0.38 * big);
  }
  const my = kind === 'frog' ? 0.14 : 0.44;
  const mouth = kind === 'frog' ? line : lip;
  // The nose
  if (kind === 'mole') pen.ball(inner, mx, 0.16, 0.26, 0.2);
  else if (kind === 'koala') pen.ball(nose, mx, 0.12, 0.22, 0.34);
  else if (kind === 'wombat') pen.ball(nose, mx, 0.16, 0.34, 0.2);
  else if (kind === 'frog') for (const s of [-1, 1]) pen.disc(line, mx + s * 0.12, -0.18, 0.04);
  else if (kind === 'monkey') for (const s of [-1, 1]) pen.disc(lip, mx + s * 0.09, 0.26, 0.05);
  else if (kind !== 'pig') pen.form(kind === 'mouse' || kind === 'rabbit' || kind === 'cat' ? deep(look, inner, 0.25) : lip, (c) => {
    c.moveTo(mx - 0.2, 0.12);
    c.quadraticCurveTo(mx, 0.04, mx + 0.2, 0.12);
    c.quadraticCurveTo(mx + 0.12, 0.33, mx, 0.35);
    c.quadraticCurveTo(mx - 0.12, 0.33, mx - 0.2, 0.12);
  }, 0);
  if (kind === 'beaver') {
    for (const s of [-1, 1]) pen.box(look.pale, mx + (s < 0 ? -0.17 : 0), 0.58, 0.17, 0.32, [0, 0, 0.05, 0.05], 0.06);
  }
  if (mood === 'open' || mood === 'laugh') pen.form(deep(look, near(look, 5, 0.35), 0.3), (c) => {
    const [w, h] = mood === 'open' ? [0.17, 0.4] : [0.3, 0.46];
    c.moveTo(mx - w, my + 0.1);
    c.quadraticCurveTo(mx, my + 0.16, mx + w, my + 0.1);
    c.bezierCurveTo(mx + w, my + h, mx - w, my + h, mx - w, my + 0.1);
  }, 0);
  else if (kind === 'frog') pen.arc(mouth, 0.09, mx, -0.25, 0.7, 0.2 * Math.PI, 0.8 * Math.PI);
  else if (mood === 'puff') pen.line(mouth, 0.09, [mx - 0.14, my + 0.2], [mx + 0.14, my + 0.2]);
  else for (const s of [-1, 1]) pen.arc(mouth, 0.075, mx + s * 0.15, my + 0.02, 0.15, s < 0 ? 0.1 : 0.15 * Math.PI, s < 0 ? 0.85 * Math.PI : Math.PI - 0.1);
  if (kind === 'goat') pen.poly(base, [[mx - 0.2, 0.86], [mx + 0.2, 0.86], [mx + 0.05, 1.35]]);
  if ((kind === 'mouse' || kind === 'cat' || kind === 'otter' || kind === 'rabbit') && pen.pixel > 9) for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(withAlpha(line, 0.8), 0.035, [mx + s * 0.42, 0.38 + k * 0.07], [mx + s * 1.12, 0.36 + k * 0.17]);
  if (kind === 'sheep') pen.form(base, (c) => {
    for (const x of [-0.34, 0, 0.34]) c.ellipse(x + dx, -0.78, 0.27, 0.27, 0, 0, TAU);
  }, 0);
}
const STAND: Pose = { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.15, -0.45], [0.15, -0.45]], feet: [[-0.06, 0], [0.06, 0]], face: 0 };

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** The strong tones of a picture, with a grey step for each when there is one colour only */
interface Tones {
  line: string;
  white: string;
  red: string;
  gold: string;
  blue: string;
  green: string;
  plum: string;
  coral: string;
  bright: readonly string[];
}
function tonesOf(look: Look): Tones {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const [red, gold, blue, green, plum, coral] = single
    ? [by(0.45), by(0.86), by(0.3), by(0.6), by(0.38), by(0.74)]
    : [near(look, 4, 0.5), near(look, 44, 0.7), near(look, 210, 0.42), near(look, 155, 0.48), near(look, 300, 0.44), near(look, 18, 0.66)];
  return {
    line: lerpColor(ink, single ? ink : near(look, 230, 0.2), 0.25),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    red, gold, blue, green, plum, coral,
    bright: [red, gold, blue, coral, green, plum],
  };
}
/** A person or an animal at a place of the plane */
const put = (pen: Pen, x: number, y: number, size: number, draw: (pen: Pen) => void, mirror = false, turn = 0) => pen.at(x, y, size, draw, turn, mirror, 0.024);

// ── Dinosaurs for cutting out, looking to the right, feet on y = 0 ─────────

interface Beast {
  outline: readonly Dot[];
  /** Middle, width and height of the legs */
  legs: readonly (readonly [x: number, w: number, h: number])[];
  /** Where the cross slices stand */
  ribs: readonly number[];
  eye: Dot;
  /** Start, middle and end of the mouth */
  mouth: readonly [Dot, Dot, Dot];
}
const BEASTS: readonly Beast[] = [
  // Long neck
  {
    outline: [[-0.7, -0.27], [-0.45, -0.37], [-0.24, -0.47], [-0.04, -0.5], [0.12, -0.47], [0.22, -0.62], [0.26, -0.84], [0.33, -0.95], [0.46, -0.95], [0.55, -0.87], [0.51, -0.81], [0.4, -0.8], [0.38, -0.62], [0.33, -0.36], [0.2, -0.2], [0, -0.16], [-0.22, -0.2], [-0.45, -0.28]],
    legs: [[-0.19, 0.12, 0.26], [0.16, 0.12, 0.26]],
    ribs: [-0.4, -0.28, -0.16, -0.04, 0.08],
    eye: [0.41, -0.9],
    mouth: [[0.54, -0.86], [0.49, -0.84], [0.44, -0.855]],
  },
  // Tyrant
  {
    outline: [[-0.66, -0.34], [-0.4, -0.41], [-0.16, -0.53], [0.0, -0.62], [0.06, -0.8], [0.18, -0.92], [0.36, -0.93], [0.53, -0.83], [0.53, -0.74], [0.42, -0.73], [0.47, -0.67], [0.36, -0.62], [0.27, -0.6], [0.24, -0.42], [0.12, -0.26], [-0.06, -0.24], [-0.32, -0.29]],
    legs: [[-0.03, 0.17, 0.34]],
    ribs: [-0.42, -0.31, -0.2, -0.09, 0.02, 0.13],
    eye: [0.27, -0.84],
    mouth: [[0.5, -0.76], [0.38, -0.735], [0.27, -0.75]],
  },
  // Three horns
  {
    outline: [[-0.6, -0.18], [-0.44, -0.33], [-0.22, -0.46], [-0.02, -0.49], [0.08, -0.48], [0.09, -0.68], [0.2, -0.7], [0.3, -0.58], [0.44, -0.44], [0.57, -0.28], [0.5, -0.2], [0.36, -0.2], [0.24, -0.24], [0.12, -0.17], [-0.12, -0.14], [-0.38, -0.18]],
    legs: [[-0.25, 0.12, 0.24], [0.13, 0.12, 0.24]],
    ribs: [-0.4, -0.28, -0.16, -0.04],
    eye: [0.33, -0.42],
    mouth: [[0.52, -0.25], [0.44, -0.24], [0.37, -0.28]],
  },
  // Plates on the back
  {
    outline: [[-0.68, -0.25], [-0.46, -0.32], [-0.26, -0.5], [-0.02, -0.57], [0.2, -0.46], [0.34, -0.34], [0.47, -0.36], [0.58, -0.27], [0.53, -0.18], [0.38, -0.19], [0.2, -0.15], [-0.1, -0.14], [-0.36, -0.18]],
    legs: [[-0.26, 0.12, 0.24], [0.17, 0.11, 0.24]],
    ribs: [-0.42, -0.3, 0.2, 0.31],
    eye: [0.46, -0.29],
    mouth: [[0.55, -0.235], [0.5, -0.215], [0.44, -0.225]],
  },
  // Trumpet on the head
  {
    outline: [[-0.66, -0.3], [-0.38, -0.39], [-0.16, -0.51], [0.04, -0.57], [0.15, -0.7], [0.22, -0.82], [0.36, -0.84], [0.45, -0.76], [0.56, -0.7], [0.54, -0.63], [0.36, -0.63], [0.31, -0.46], [0.2, -0.29], [0.02, -0.21], [-0.18, -0.22], [-0.4, -0.27]],
    legs: [[-0.1, 0.16, 0.32], [0.17, 0.08, 0.34]],
    ribs: [-0.42, -0.31, -0.2, -0.09, 0.02, 0.13],
    eye: [0.34, -0.76],
    mouth: [[0.53, -0.67], [0.45, -0.655], [0.38, -0.68]],
  },
  // Armour
  {
    outline: [[-0.7, -0.21], [-0.5, -0.27], [-0.34, -0.38], [-0.1, -0.5], [0.12, -0.5], [0.3, -0.42], [0.42, -0.42], [0.56, -0.32], [0.57, -0.21], [0.42, -0.17], [0.2, -0.14], [-0.15, -0.12], [-0.42, -0.17]],
    legs: [[-0.23, 0.13, 0.2], [0.2, 0.13, 0.2]],
    ribs: [-0.38, -0.27, -0.16, -0.05, 0.06, 0.17],
    eye: [0.43, -0.33],
    mouth: [[0.55, -0.25], [0.49, -0.225], [0.42, -0.24]],
  },
];

/** Upper and lower edge of an outline at a place */
function spanAt(outline: readonly Dot[], x: number): Dot {
  const hits: number[] = [];
  outline.forEach(([x0, y0], i) => {
    const [x1, y1] = outline[(i + 1) % outline.length];
    if (x0 <= x !== x1 <= x) hits.push(mix(y0, y1, (x - x0) / (x1 - x0)));
  });
  return hits.length ? [Math.min(...hits), Math.max(...hits)] : [-0.3, -0.3];
}

interface Board {
  /** Cut edge, plain board, shaded board */
  edge: string;
  face: string;
  shade: string;
}

function drawDinosaur(pen: Pen, kind: number, paint: string, second: string, style: number, board: Board, depth: number, { white, line, red }: Tones, more: { wet?: string; inside?: (pen: Pen) => void }) {
  const { look } = pen;
  const { outline, legs, ribs, eye, mouth } = BEASTS[kind];
  const far = lerpColor(paint, look.ink, 0.32);
  /** A slice: its cut edge shows below and to the left */
  const slice = (color: string, trace: (ctx: Ctx) => void) => {
    pen.at(-0.016, 0.013, 1, (q) => q.form(board.edge, trace));
    pen.form(color, trace);
  };
  // Cross slices stand square to the body: half of them behind it, half in front
  const cross = (x: number, front: boolean) => {
    const [top, bottom] = spanAt(outline, x);
    const [mid, high] = [(top + bottom) / 2, (bottom - top) / 2 + 0.035];
    const z = (front ? 0.11 : -0.11) * depth;
    const half = (c: Ctx) => {
      c.moveTo(x, mid - high);
      c.bezierCurveTo(x - z * 0.62, mid - high + z * 0.42, x - z * 0.62, mid + high + z * 0.42, x, mid + high);
      c.closePath();
    };
    if (front) pen.at(-0.013, 0.004, 1, (q) => q.form(board.edge, half));
    pen.form(front ? board.face : board.shade, half);
  };
  const leg = (x: number, w: number, h: number, color: string, near: boolean) => {
    const shape = (c: Ctx) => {
      c.moveTo(x - w * 0.62, -h);
      c.quadraticCurveTo(x - w * 0.7, -h * 0.5, x - w * 0.42, -0.06);
      c.lineTo(x - w * 0.46, 0);
      c.lineTo(x + w * 0.74, 0);
      c.quadraticCurveTo(x + w * 0.76, -0.06, x + w * 0.42, -0.07);
      c.quadraticCurveTo(x + w * 0.62, -h * 0.5, x + w * 0.62, -h);
      c.quadraticCurveTo(x, -h * 1.35, x - w * 0.62, -h);
      c.closePath();
    };
    if (near) slice(color, shape);
    else pen.form(color, shape);
    if (more.wet) pen.clip(shape, () => pen.form(more.wet as string, (c) => {
      c.moveTo(x - 0.3, 0.1);
      for (let i = 0; i <= 8; i++) c.lineTo(x - 0.3 + i * 0.075, -0.1 - (i % 2) * 0.03);
      c.lineTo(x + 0.3, 0.1);
      c.closePath();
    }, 0.008));
    for (let i = 0; i < 3; i++) pen.arc(white, 0.012, x + w * (0.66 - i * 0.26), 0.004, w * 0.1, Math.PI, TAU);
  };

  for (const [x, w, h] of legs) leg(x + 0.1, w * 0.92, h, more.wet ? lerpColor(far, more.wet, 0.3) : far, false);
  for (const x of ribs) cross(x, false);
  // What stands on the back or on the head
  if (kind === 2) for (const [a, b] of [[[0.29, -0.55], [0.44, -0.78]], [[0.5, -0.36], [0.6, -0.48]]] as [Dot, Dot][]) pen.limb(white, [a, between(a, b, 0.5), b], [0.038, 0.026, 0.004]);
  if (kind === 3) for (const [x, r] of [[-0.44, 0.06], [-0.31, 0.085], [-0.16, 0.105], [0.0, 0.115], [0.15, 0.09], [0.28, 0.06]] as const) {
    const y = spanAt(outline, x)[0] - r * 0.72;
    slice(second, (c) => {
      for (const [dx, dy] of [[0, -1.25], [0.85, -0.1], [0.4, 1], [-0.4, 1], [-0.85, -0.1]]) c.lineTo(x + dx * r, y + dy * r);
      c.closePath();
    });
  }
  if (kind === 4) pen.limb(second, [[0.3, -0.79], [0.16, -0.92], [-0.02, -0.96]], [0.055, 0.05, 0.03]);
  if (kind === 5) {
    pen.ball(second, -0.71, -0.215, 0.09, 0.075);
    for (const x of [-0.38, -0.24, -0.1, 0.04, 0.18, 0.3]) {
      const y = spanAt(outline, x)[0];
      pen.poly(second, [[x - 0.055, y + 0.03], [x + 0.005, y - 0.09], [x + 0.055, y + 0.03]]);
    }
  }
  const shape = (c: Ctx) => traceSmooth(c, outline);
  slice(paint, shape);
  pen.clip(shape, () => {
    const way = wrap(style, 4);
    if (way === 0) for (let i = 0; i < 16; i++) pen.disc(second, -0.64 + i * 0.08, -0.32 - wrap(i * 5, 8) * 0.055 - (i > 9 ? 0.12 : 0), 0.034 + (i % 3) * 0.01);
    else if (way === 1) for (let i = 0; i < 12; i++) pen.facet(second, [-0.72 + i * 0.12, -1], [-0.67 + i * 0.12, -1], [-0.68 + i * 0.12, 0], [-0.73 + i * 0.12, 0]);
    else if (way === 2) for (let i = 0; i < 9; i++) pen.facet(second, [-0.68 + i * 0.13, -1.02], [-0.54 + i * 0.13, -1.02], [-0.61 + i * 0.13, spanAt(outline, -0.61 + i * 0.13)[0] + 0.12]);
    else for (let i = 0; i < 6; i++) pen.stroke(second, 0.034, (c) => {
      for (let k = 0; k <= 18; k++) c.lineTo(-0.72 + k * 0.08, -0.2 - i * 0.15 - (k % 2) * 0.05);
    });
  });
  for (const x of ribs) cross(x, true);
  for (const [x, w, h] of legs) leg(x, w, h, paint, true);
  if (kind === 2) {
    pen.limb(white, [[0.25, -0.5], [0.34, -0.64], [0.37, -0.79]], [0.042, 0.028, 0.004]);
    pen.arc(second, 0.03, 0.12, -0.46, 0.17, -1.5, 0.9);
  }
  if (kind === 1) pen.limb(paint, [[0.18, -0.5], [0.3, -0.44], [0.36, -0.5]], [0.036, 0.03, 0.022]);
  // The face
  pen.ball(white, eye[0], eye[1], 0.052);
  pen.disc(line, eye[0] + 0.014, eye[1] + 0.004, 0.027);
  pen.disc(white, eye[0] + 0.006, eye[1] - 0.008, 0.009);
  pen.curve(distinct(paint, [line, white], 80), 0.016, mouth);
  if (kind === 1) for (let i = 0; i < 4; i++) pen.facet(white, [0.29 + i * 0.05, -0.745 + i * 0.002], [0.33 + i * 0.05, -0.742], [0.31 + i * 0.05, -0.705]);
  pen.disc(withAlpha(look.single ? look.ink : red, 0.3), eye[0] - 0.015, eye[1] + 0.085, 0.032, 0.022);
  more.inside?.(pen);
}

// ── Tools ─────────

const scissors = (color: string, steel: string) => (pen: Pen) => {
  for (const s of [-1, 1]) {
    pen.limb(steel, [[0, 0], [s * 0.06, -0.2]], [0.026, 0.006], 0.012);
    pen.arc(color, 0.028, s * -0.05, 0.07, 0.045, 0, TAU);
  }
};
const tapeRoll = (color: string, hole: string) => (pen: Pen) => {
  pen.ball(color, 0, 0, 0.1);
  pen.ball(hole, 0, 0, 0.055);
};
const brush = (handle: string, paint: string) => (pen: Pen) => {
  pen.limb(handle, [[-0.05, 0.08], [0.1, -0.16]], [0.018, 0.018]);
  pen.limb(paint, [[0.1, -0.16], [0.17, -0.27]], [0.04, 0.012]);
};

// scheme-mode: semantic — bg tints the board, foregrounds for paint, clothes and tape
export const corrugatedDinosaurBuilders: PatternGenerator = {
  name: 'corrugated-dinosaur-builders',
  displayName: 'Corrugated Dinosaur Builders',
  description:
    'The dinosaurs were cut from cardboard, and now they want to go outside. One has got wet feet already, one keeps its tail with tape only, one neck needed a second box, and the cat has moved in between the ribs.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const animalSize = getParam(options, paramDefs, 'animalSize');
    const depth = getParam(options, paramDefs, 'slotDepth');
    const builders = getParam(options, paramDefs, 'builders');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const tones = tonesOf(look);
    const { line, white, red, gold, blue, green, plum, coral, bright } = tones;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity') / animalSize, 0.385, 98);
    const own = forkRand(rand);
    const [slideX, slideY, firstKind, firstPaint] = rolls(own, 4);
    const paintDeck = deckOf(own, 6);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, hx, hy } = openScene(options, ctx, look, unit, 0.011);
    const by = (level: number) => lerpColor(ink, pale, level);

    const [colW, rowH] = [1.43, 1.08];
    const [offX, offY] = [(slideX - 0.5) * colW, (slideY - 0.5) * 0.7 + 0.4];
    const kraft = (level: number) => (single ? by(level) : lerpColor(near(look, 34, level), '#c79a63', night ? 0.15 : 0.35));
    const ground = lerpColor(kraft(night ? 0.3 : 0.86), bg, night ? 0.15 : 0.35);
    const floor = lerpColor(ground, night ? pale : ink, 0.12);
    const board: Board = { edge: kraft(night ? 0.86 : 0.9), face: kraft(night ? 0.58 : 0.64), shade: kraft(night ? 0.4 : 0.44) };
    const tape = single ? by(0.93) : lerpColor(gold, white, 0.72);
    const water = single ? by(0.4) : toned(look, blue, night ? 0.5 : 0.56);
    const steel = lerpColor(line, white, 0.6);

    // The board: broad sheets with their waves showing
    pen.flat(ground, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    for (const i of repeats(offX, 0.125, hx)) pen.line(lerpColor(ground, night ? pale : ink, 0.035), 0.022, [offX + i * 0.125, -hy], [offX + i * 0.125, hy]);

    for (const row of repeats(offY, rowH, hy, 1)) {
      const y0 = row * rowH + offY;
      const slide = offX + wrap(row, 2) * colW * 0.5;
      // The edge of the sheet that they stand on
      pen.flat(floor, -hx - 0.1, y0 - 0.05, hx * 2 + 0.2, 0.14);
      pen.flat(board.edge, -hx - 0.1, y0 + 0.09, hx * 2 + 0.2, 0.05);
      pen.stroke(board.shade, 0.012, (c) => {
        for (const i of repeats(slide, 0.03, hx)) c.lineTo(slide + i * 0.03, y0 + (i % 2 ? 0.096 : 0.134));
      });

      for (const col of repeats(slide, colW, hx, 1.2)) {
        const place = col + row * 2;
        const roll = rolls(cellAt(row, col), 6);
        const kind = wrap(place + Math.floor(firstKind * 6), 6);
        const paint = [green, coral, blue, gold, red, plum][paintDeck[wrap(place * 5 + row + Math.floor(firstPaint * 6), 6)]];
        const second = distinct(paint, [[white, gold, red, line][wrap(place + row, 4)], white, line], 90);
        const flip = roll[0] < 0.5;
        const child = (salt: number): Wear => {
          const wear = wearOf(look, wearAt(row, col, salt), ground, bright);
          return { ...wear, child: true, build: 0.95, style: wear.style === 6 ? 4 : wear.style, hair: distinct(wear.skin, [look.hairs[wrap(place + salt * 2, look.hairs.length)], ...look.hairs, ink], 60) };
        };

        pen.at(slide + col * colW, y0, 1, (p) => {
          const kid = (salt: number, x: number, y: number, size: number, pose: Pose, extra: Extras = {}, mirror = false) => {
            if (cellAt(row, col, salt)() < builders || salt === 1) put(p, x, y, size, (q) => drawPerson(q, child(salt), pose, extra), mirror);
          };
          p.disc(withAlpha(ink, 0.13), 0, 0.012, 0.6, 0.035);
          if (kind === 1) {
            // Wet feet
            p.ball(water, 0.03, 0.035, 0.42, 0.062, 0, 0.008);
            p.line(lerpColor(water, white, 0.5), 0.012, [-0.26, 0.04], [-0.12, 0.055]);
          }
          if (kind === 0) {
            // The neck needs another box, and somebody has to climb
            for (const x of [0.5, 0.68]) p.line(board.shade, 0.028, [x, 0.02], [x - 0.02, -0.52]);
            for (let i = 0; i < 5; i++) p.line(board.shade, 0.022, [0.5, -0.06 - i * 0.1], [0.67, -0.06 - i * 0.1]);
          }

          drawDinosaur(p, kind, paint, second, place, board, depth, tones, {
            wet: kind === 1 ? water : undefined,
            inside: kind === 3 ? (q) => {
              // The cat has moved in
              const hole = (c: Ctx) => c.roundRect(-0.21, -0.47, 0.34, 0.28, 0.07);
              q.form(board.edge, (c) => c.roundRect(-0.235, -0.495, 0.39, 0.33, 0.09));
              q.form(line, hole);
              const coat = coatOf(look, 'cat', line);
              q.clip(hole, () => {
                q.ball(red, -0.04, -0.17, 0.17, 0.06);
                q.blob(coat.base, [[-0.17, -0.18], [-0.12, -0.3], [0.02, -0.3], [0.09, -0.18]]);
              });
              q.at(-0.04, -0.315, 0.105, (h) => beastHead(h, coat, wrap(place, 4) < 2 ? 'smile' : 'sleep', 0), 0, false, 0.13);
              for (const x of [-0.1, 0.03]) q.ball(coat.base, x, -0.185, 0.032, 0.022);
            } : undefined,
          });

          if (kind === 0) {
            const box = board.face;
            p.at(0.3, -0.66, 1, (q) => {
              q.poly(board.shade, [[0.1, -0.1], [0.16, -0.145], [0.16, 0.055], [0.1, 0.1]]);
              q.poly(board.edge, [[-0.12, -0.1], [-0.06, -0.145], [0.16, -0.145], [0.1, -0.1]]);
              q.box(box, -0.12, -0.1, 0.22, 0.2);
              q.flat(tape, -0.035, -0.1, 0.05, 0.2);
              q.facet(red, [-0.075, -0.02], [-0.095, 0.01], [-0.055, 0.01]);
              q.line(red, 0.012, [-0.075, 0], [-0.075, 0.045]);
            }, -0.06);
            kid(1, 0.59, -0.36, 0.44, { hip: [0.0, -0.43], neck: [-0.04, -0.74], hands: [[-0.32, -0.8], [-0.24, -0.62]], feet: [[-0.06, 0], [0.08, -0.02]], face: -1, mood: 'open' }, { held: [tapeRoll(tape, board.shade), null] });
            kid(2, -0.42, 0.05, 0.45, { ...STAND, hands: [[-0.16, -0.4], [0.26, -0.98]], arms: [1, 1], mood: 'laugh' }, { held: [scissors(red, steel), null] });
          } else if (kind === 1) {
            for (const [x, y] of [[-0.2, -0.05], [0.28, -0.04], [0.36, -0.1], [-0.28, -0.1]] as const) p.limb(water, [[x, y], [x + 0.004, y + 0.022]], [0.004, 0.013], 0.005);
            kid(1, 0.46, 0.04, 0.46, { hip: [0, -0.4], neck: [-0.06, -0.7], hands: [[-0.34, -0.42], [-0.3, -0.34]], feet: [[-0.1, 0], [0.12, 0]], face: -1, mood: 'open' }, { held: [null, (h) => {
              h.box(red, -0.2, -0.09, 0.2, 0.11, 0.04);
              h.limb(red, [[-0.02, 0], [0.01, 0.11]], [0.026, 0.026]);
              for (const k of [-1, 0, 1]) h.curve(white, 0.018, [[-0.24, -0.035 + k * 0.05], [-0.32, -0.05 + k * 0.07], [-0.4, -0.025 + k * 0.09]]);
            }] });
            kid(2, -0.48, 0.05, 0.43, { ...STAND, hands: [[-0.24, -0.9], [0.24, -0.9]], arms: [-1, 1], mood: 'open' });
          } else if (kind === 2) {
            // The tail holds, as long as this child does
            const joint: Dot = [-0.42, -0.27];
            for (const t of [-0.35, 0.3, 0.95]) p.at(joint[0], joint[1], 1, (q) => q.box(tape, -0.03, -0.12, 0.055, 0.24, 0.006), t);
            kid(1, -0.6, 0.05, 0.47, { hip: [-0.02, -0.4], neck: [0.05, -0.7], hands: [[0.34, -0.64], [0.3, -0.42]], feet: [[-0.12, 0], [0.12, 0]], face: 1, mood: 'puff' }, { held: [null, tapeRoll(tape, board.shade)] });
            kid(2, 0.62, 0.05, 0.42, { ...STAND, hands: [[-0.26, -0.62], [0.17, -0.42]], arms: [-1, -1], mood: 'laugh' }, { held: [null, scissors(blue, steel)] });
          } else if (kind === 3) {
            kid(1, -0.5, 0.05, 0.44, { ...STAND, hands: [[-0.17, -0.42], [0.34, -0.7]], arms: [1, 1], face: 1, mood: 'smile' }, { held: [scissors(gold, steel), (h) => {
              h.blob(coral, [[0.02, 0], [0.12, -0.05], [0.2, 0], [0.12, 0.05]]);
              h.facet(coral, [0.18, 0], [0.26, -0.05], [0.26, 0.05]);
            }] });
            kid(2, 0.66, 0.05, 0.42, { ...STAND, hands: [[-0.08, -0.72], [0.17, -0.42]], arms: [1, -1], mood: 'shut' }, { held: [null, tapeRoll(tape, board.shade)] });
          } else if (kind === 4) {
            // This one goes for a walk, and the child goes with it
            p.curve(red, 0.022, [[0.26, -0.55], [0.45, -0.44], [0.56, -0.42]]);
            p.limb(red, [[0.19, -0.6], [0.27, -0.54], [0.35, -0.56]], [0.024, 0.026, 0.024]);
            kid(1, 0.66, 0.05, 0.45, { hip: [0.06, -0.4], neck: [0.14, -0.7], hands: [[-0.2, -0.98], [-0.16, -0.92]], feet: [[-0.06, 0], [0.18, -0.02]], face: -1, mood: 'laugh' });
            kid(2, -0.44, 0.05, 0.45, { hip: [-0.02, -0.42], neck: [0.04, -0.73], hands: [[0.3, -0.62], [0.26, -0.5]], feet: [[-0.16, 0], [0.12, 0]], face: 1, mood: 'puff' }, { held: [null, tapeRoll(tape, board.shade)] });
          } else {
            // Fresh paint
            kid(1, -0.06, 0.06, 0.46, { ...STAND, hands: [[-0.2, -0.38], [0.22, -0.78]], arms: [1, 1], mood: 'smile' }, { held: [(h) => {
              h.poly(steel, [[-0.07, 0], [0.07, 0], [0.055, 0.14], [-0.055, 0.14]]);
              h.ball(second, 0, 0, 0.07, 0.022);
            }, brush(gold, second)] });
            kid(2, 0.63, 0.05, 0.42, { ...STAND, hands: [[-0.17, -0.44], [0.17, -0.44]], mood: 'shut' }, { held: [null, scissors(red, steel)] });
          }

          // Scraps between two dinosaurs
          const sx = colW / 2 + 0.02;
          if (roll[1] < 0.55) {
            p.facet(board.face, [sx - 0.1, 0.07], [sx + 0.02, 0.04], [sx + 0.08, 0.075]);
            p.facet(paint, [sx - 0.03, 0.05], [sx + 0.05, 0.02], [sx + 0.09, 0.055]);
          }
        }, 0, flip);
      }
    }
    ctx.restore();
  },
};
