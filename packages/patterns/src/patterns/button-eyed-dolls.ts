import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dollSize', label: 'Doll Size', min: 0.8, max: 1.12, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'buttons', label: 'Buttons', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'repairs', label: 'Repairs', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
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
/** On the ground */
const LOW = { hip: [-0.1, -0.07], neck: [-0.08, -0.39], feet: [[0.24, 0], [0.3, 0]] } as const;
const CLIMB = { hip: [-0.05, -0.42], neck: [0.03, -0.73], feet: [[-0.03, 0], [0.1, -0.14]] } as const;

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

// ── Geometric tiles ─────────

/** A star of two squares when `n` is 8; its notches lie where the sides of the squares cross */
const starDots = (n: number, r: number, x = 0, y = 0, turn = 0): Dot[] => {
  const notch = n === 6 ? 0.577 : Math.cos(TAU / n) / Math.cos(Math.PI / n);
  return Array.from({ length: n * 2 }, (_, i) => polar(i % 2 ? r * notch : r, turn + (i / n) * Math.PI, x, y));
};
const ringDots = (n: number, r: number, x = 0, y = 0, turn = 0): Dot[] => Array.from({ length: n }, (_, i) => polar(r, turn + (i / n) * TAU, x, y));

// ── Buttons with a radius of one ─────────

const BUTTONS = 15;
function drawButton(pen: Pen, kind: number, [one, two, thread]: readonly [string, string, string]) {
  const { look } = pen;
  const k = wrap(kind, BUTTONS);
  const rim = 0.11;
  const holes = (n: 2 | 4, r = 0.24, turn = Math.PI / 4) => {
    const spots = Array.from({ length: n }, (_, i): Dot => polar(r, turn + (i / n) * TAU));
    for (const [x, y] of spots) pen.disc(look.ink, x, y, 0.12);
    if (n === 4) {
      pen.line(thread, 0.09, spots[0], spots[2]);
      pen.line(thread, 0.09, spots[1], spots[3]);
    } else pen.line(thread, 0.1, spots[0], spots[1]);
  };
  const petals = (n: number, r: number, size: number) => {
    pen.form(one, (c) => {
      for (let i = 0; i <= n * 6; i++) {
        const a = (i / (n * 6)) * TAU;
        c.lineTo(...polar(r + size * Math.abs(Math.cos((a * n) / 2)), a));
      }
      c.closePath();
    }, rim);
  };
  if (k === 0) {
    pen.ball(one, 0, 0, 1, 1, 0, rim);
    pen.arc(two, 0.13, 0, 0, 0.72, 0, TAU);
    holes(4);
  } else if (k === 1) {
    pen.ball(two, 0, 0, 1, 1, 0, rim);
    pen.disc(one, 0, 0, 0.64);
    holes(2);
  } else if (k === 2) {
    petals(6, 0.72, 0.3);
    pen.disc(two, 0, 0, 0.5);
    holes(4, 0.2);
  } else if (k === 3) {
    pen.box(one, -0.86, -0.86, 1.72, 1.72, 0.26, rim);
    pen.stroke(two, 0.12, (c) => c.roundRect(-0.6, -0.6, 1.2, 1.2, 0.14));
    holes(4);
  } else if (k === 4) {
    pen.ball(one, 0, 0, 1, 1, 0, rim);
    pen.poly(two, starDots(8, 0.82), 0);
    pen.disc(one, 0, 0, 0.4);
    holes(2, 0.18, 0);
  } else if (k === 5) {
    pen.ball(one, 0, 0, 1, 1, 0, rim);
    for (let i = 0; i < 10; i++) pen.disc(two, ...polar(0.74, (i / 10) * TAU), 0.13);
    holes(4);
  } else if (k === 6) {
    // Wood with rings
    pen.ball(one, 0, 0, 1, 1, 0, rim);
    for (const r of [0.82, 0.6, 0.4]) pen.arc(two, 0.07, 0.08, 0.05, r, 0.4, TAU - 0.5);
    holes(2, 0.2, 0.8);
  } else if (k === 7) {
    pen.ball(one, 0, 0, 1, 1, 0, rim);
    pen.form(two, (c) => {
      c.arc(0, 0, 0.96, -0.6, Math.PI - 0.6);
      c.closePath();
    }, 0);
    holes(4);
  } else if (k === 8) {
    // A heart
    pen.form(one, (c) => {
      c.moveTo(0, 1.0);
      c.bezierCurveTo(-1.7, -0.1, -0.9, -1.35, 0, -0.52);
      c.bezierCurveTo(0.9, -1.35, 1.7, -0.1, 0, 1.0);
    }, rim);
    holes(2, 0.24, 0);
  } else if (k === 9) {
    pen.ball(one, 0, 0, 1, 1, 0, rim);
    for (let i = 0; i < 8; i++) pen.facet(two, [0, 0], polar(0.95, (i / 8) * TAU), polar(0.95, ((i + 0.5) / 8) * TAU));
    pen.disc(one, 0, 0, 0.42);
    holes(4, 0.18);
  } else if (k === 10) {
    pen.poly(one, ringDots(6, 1.06, 0, 0, Math.PI / 6), rim);
    pen.poly(two, ringDots(6, 0.7, 0, 0, Math.PI / 6), 0);
    pen.poly(one, ringDots(6, 0.5, 0, 0, Math.PI / 6), 0);
    holes(2, 0.2, 0);
  } else if (k === 11) {
    // A coat button with a deep plate
    pen.ball(one, 0, 0, 1.08, 1.08, 0, rim);
    pen.disc(deep(look, one, 0.3), 0, 0, 0.8);
    pen.disc(one, 0.05, 0.06, 0.7);
    holes(4, 0.27);
  } else if (k === 12) {
    petals(10, 0.86, 0.14);
    pen.arc(two, 0.1, 0, 0, 0.62, 0, TAU);
    pen.arc(two, 0.07, 0, 0, 0.44, 0, TAU);
    holes(2, 0.16, 0.6);
  } else if (k === 13) {
    pen.ball(one, 0, 0, 1, 1, 0, rim);
    pen.clip((c) => c.arc(0, 0, 0.95, 0, TAU), () => {
      for (let j = -2; j < 2; j++) for (let i = -2; i < 2; i++) if (wrap(i + j, 2)) pen.flat(two, i * 0.5, j * 0.5, 0.5, 0.5);
    });
    holes(4);
  } else {
    // Mother of pearl
    pen.ball(lerpColor(look.pale, one, 0.24), 0, 0, 1, 1, 0, rim);
    pen.arc(one, 0.1, 0, 0, 0.72, 0.3, 2.2);
    pen.arc(two, 0.1, 0, 0, 0.72, 2.6, 4.3);
    pen.arc(thread, 0.1, 0, 0, 0.72, 4.7, 6.2);
    holes(4);
  }
  if (pen.pixel > 8) pen.arc(withAlpha(look.pale, 0.55), 0.09, 0, 0, 0.86, 3.6, 4.5);
}

// ── Soft dolls that sit. One unit and a half tall, from y = 0. ─────────

type Kind = 'rabbit' | 'bear' | 'cat' | 'elephant' | 'girl' | 'boy' | 'owl' | 'fox' | 'frog' | 'pig' | 'octopus' | 'lion' | 'dog' | 'giraffe';
const KINDS: readonly Kind[] = ['rabbit', 'bear', 'girl', 'elephant', 'cat', 'owl', 'lion', 'boy', 'frog', 'fox', 'octopus', 'dog', 'giraffe', 'pig'];

interface Soft {
  kind: Kind;
  cloth: string;
  mark: string;
  print: number;
  /** Ears inside, muzzle, belly */
  second: string;
  patch: string;
  wool: string;
  line: string;
  thread: string;
  cheek: string;
}

function drawSoft(pen: Pen, soft: Soft, eyes: readonly ((pen: Pen) => void)[], size: number, turn: number) {
  const { kind, cloth, mark, print: weave, second, patch, wool, line, thread, cheek } = soft;
  const { ctx } = pen;
  /** Cloth with its print, a seam and a dark edge */
  const sewn = (trace: (c: Ctx) => void, area: Area, color = cloth, over = mark, kind2 = weave, scale = 0.11) => {
    pen.form(color, trace);
    pen.clip(trace, () => print(pen, kind2, area, color, over, scale));
    pen.stroke(line, 0.018, trace);
  };
  const stitches = (points: readonly Dot[], color = thread) => {
    if (pen.pixel < 60) return;
    const spots = sampleLimb(points, [0], 5);
    for (let i = 0; i < spots.length - 1; i += 2) pen.line(color, 0.014, [spots[i][0], spots[i][1]], [spots[i + 1][0], spots[i + 1][1]]);
  };
  const smooth = (points: readonly Dot[]) => (c: Ctx) => traceSmooth(c, points);
  if (kind === 'octopus') {
    for (let k = 0; k < 6; k++) {
      const s = k < 3 ? -1 : 1;
      const d = k % 3;
      pen.limb(d === 1 ? second : cloth, [[s * (0.1 + d * 0.09), -0.42], [s * (0.18 + d * 0.17), -0.16 - d * 0.03], [s * (0.24 + d * 0.2), -0.06], [s * (0.32 + d * 0.2), -0.16 - d * 0.05]], [0.1, 0.085, 0.07, 0.035], 0.03);
    }
  } else {
    // Legs to the front, with soles
    for (const s of [-1, 1]) {
      pen.limb(cloth, [[s * 0.14, -0.2], [s * 0.3, -0.12], [s * 0.42, -0.12]], [0.14, 0.13, 0.13]);
      pen.ball(second, s * 0.43, -0.13, 0.125, 0.14);
      pen.poly(patch, ringDots(4, 0.05, s * 0.43, -0.13), 0);
    }
    if (kind === 'fox' || kind === 'cat' || kind === 'lion' || kind === 'dog') pen.limb(cloth, [[0.2, -0.14], [0.56, -0.34], [0.52, -0.62]], kind === 'fox' ? [0.08, 0.14, 0.03] : [0.055, 0.05, 0.05]);
    if (kind === 'lion') pen.ball(wool, 0.52, -0.66, 0.1);
    const body: Dot[] = [[0, -0.76], [0.2, -0.66], [0.3, -0.34], [0.24, -0.06], [0, 0], [-0.24, -0.06], [-0.3, -0.34], [-0.2, -0.66]];
    sewn(smooth(body), [-0.36, -0.8, 0.36, 0.04]);
    pen.ball(second, 0, -0.3, 0.17, 0.2, 0, 0.018);
    stitches([[0, -0.68], [0.01, -0.5]], line);
    if (kind === 'girl') pen.poly(patch, [[-0.13, -0.66], [0.13, -0.66], [0.3, -0.12], [0, -0.05], [-0.3, -0.12]]);
    if (kind === 'girl') for (const [x, y] of [[-0.12, -0.24], [0.02, -0.34], [0.12, -0.2]]) for (let p = 0; p < 5; p++) pen.disc(second, ...polar(0.03, p * 1.257, x, y), 0.022);
    for (const s of [-1, 1]) {
      pen.limb(cloth, [[s * 0.2, -0.6], [s * 0.38, -0.46], [s * 0.4, -0.3]], [0.085, 0.09, 0.095]);
      pen.arc(line, 0.016, s * 0.4, -0.29, 0.05, 0.4, 2.7);
    }
  }
  ctx.save();
  ctx.translate(0, -0.72);
  ctx.rotate(turn);
  ctx.translate(0, 0.72);
  const y = -1.02;
  // Behind the head
  if (kind === 'rabbit') for (const s of [-1, 1]) {
    const bent = s > 0;
    const ear: Dot[] = bent ? [[0.06, -1.24], [0.16, -1.66], [0.38, -1.72], [0.5, -1.5], [0.38, -1.42], [0.28, -1.24]] : [[-0.06, -1.24], [-0.14, -1.7], [-0.24, -1.8], [-0.34, -1.66], [-0.28, -1.22]];
    sewn(smooth(ear), [-0.5, -1.9, 0.6, -1.1]);
    pen.limb(second, bent ? [[0.17, -1.3], [0.24, -1.56], [0.36, -1.6]] : [[-0.17, -1.3], [-0.22, -1.5], [-0.23, -1.66]], [0.05, 0.06, 0.03], 0);
  }
  if (kind === 'bear' || kind === 'lion' || kind === 'dog' || kind === 'giraffe') for (const s of [-1, 1]) if (kind !== 'dog') {
    pen.ball(cloth, s * 0.28, y - 0.26, 0.12);
    pen.disc(second, s * 0.28, y - 0.25, 0.065);
  }
  if (kind === 'giraffe') for (const s of [-1, 1]) {
    pen.line(line, 0.07, [s * 0.09, y - 0.3], [s * 0.11, y - 0.5]);
    pen.line(cloth, 0.04, [s * 0.09, y - 0.3], [s * 0.11, y - 0.5]);
    pen.ball(wool, s * 0.11, y - 0.52, 0.055);
  }
  if (kind === 'lion') for (let k = 0; k < 16; k++) pen.ball(k % 2 ? wool : lerpColor(wool, line, 0.18), ...polar(0.4, (k / 16) * TAU, 0, y), 0.12, undefined, 0, 0.02);
  if (kind === 'elephant') for (const s of [-1, 1]) {
    pen.blob(cloth, [[s * 0.24, y - 0.24], [s * 0.6, y - 0.34], [s * 0.72, y], [s * 0.54, y + 0.24], [s * 0.26, y + 0.14]]);
    pen.blob(second, [[s * 0.34, y - 0.16], [s * 0.56, y - 0.22], [s * 0.62, y], [s * 0.5, y + 0.14], [s * 0.34, y + 0.08]], 0);
  }
  if (kind === 'girl') for (const s of [-1, 1]) {
    // Plaits of wool
    for (let k = 0; k < 5; k++) pen.ball(wool, s * (0.4 + k * 0.03), y + 0.06 + k * 0.1, 0.075 - k * 0.006, 0.07, 0, 0.018);
    pen.poly(patch, [[s * 0.5, y + 0.5], [s * 0.42, y + 0.44], [s * 0.42, y + 0.58], [s * 0.62, y + 0.44], [s * 0.62, y + 0.58]], 0.014);
  }
  if (kind === 'frog') for (const s of [-1, 1]) pen.ball(cloth, s * 0.2, y - 0.25, 0.2);
  if (kind === 'fox' || kind === 'cat' || kind === 'pig' || kind === 'owl') for (const s of [-1, 1]) {
    const tall = kind === 'pig' ? 0.38 : kind === 'owl' ? 0.44 : 0.54;
    pen.poly(cloth, [[s * 0.07, y - 0.28], [s * (kind === 'pig' ? 0.36 : 0.29), y - tall], [s * 0.36, y - 0.1]]);
    pen.poly(second, [[s * 0.16, y - 0.29], [s * (kind === 'pig' ? 0.33 : 0.275), y - tall + 0.08], [s * 0.31, y - 0.17]], 0);
  }
  // Head
  const wide = kind === 'frog' ? 0.44 : kind === 'octopus' ? 0.42 : kind === 'giraffe' ? 0.33 : 0.39;
  const high = kind === 'octopus' ? 0.44 : kind === 'giraffe' ? 0.37 : 0.35;
  const [hy, plain] = [kind === 'octopus' ? y + 0.12 : y, kind === 'girl' || kind === 'boy'];
  const head = (c: Ctx) => c.ellipse(0, hy, wide, high, 0, 0, TAU);
  if (plain) pen.form(second, head);
  else sewn(head, [-0.5, hy - 0.5, 0.5, hy + 0.5]);
  stitches([[0, hy - high], [0.02, hy - high + 0.1], [0, hy - high + 0.2]], line);
  if (kind === 'dog') for (const s of [-1, 1]) pen.limb(patch, [[s * 0.24, y - 0.28], [s * 0.42, y - 0.18], [s * 0.46, y + 0.12]], [0.07, 0.11, 0.08]);
  if (kind === 'girl' || kind === 'boy') {
    for (let k = 0; k < 9; k++) {
      const t = (k + 0.5) / 9;
      const [x0, y0] = polar(0.38, Math.PI * (1.02 + t * 0.96), 0, y + 0.01);
      if (kind === 'girl') pen.limb(wool, [[0, y - 0.35], [(x0 * 0.8), (y0 + y - 0.35) / 2], [x0, y0]], [0.04, 0.05, 0.045], 0.016);
      else pen.limb(wool, [[x0 * 0.8, mix(y, y0, 0.86)], [x0 * 1.2, mix(y, y0, 1.3)]], [0.05, 0.03], 0.018);
    }
  }
  if (kind === 'fox') pen.form(second, (c) => {
    c.moveTo(-0.36, y + 0.06);
    c.quadraticCurveTo(-0.14, y + 0.02, 0, y + 0.1);
    c.quadraticCurveTo(0.14, y + 0.02, 0.36, y + 0.06);
    c.quadraticCurveTo(0.2, y + 0.36, 0, y + 0.345);
    c.quadraticCurveTo(-0.2, y + 0.36, -0.36, y + 0.06);
  }, 0.016);
  if (['bear', 'cat', 'lion', 'dog', 'giraffe', 'rabbit'].includes(kind)) pen.ball(second, 0, y + 0.17, 0.17, 0.125, 0, 0.018);
  if (kind === 'owl') {
    for (const s of [-1, 1]) pen.disc(second, s * 0.17, y - 0.02, 0.2);
  }
  // Eyes are new, and they do not match
  const [ex, ey] = kind === 'frog' ? [0.2, y - 0.27] : kind === 'octopus' ? [0.17, hy + 0.02] : [0.165, y - 0.04];
  eyes.forEach((eye, i) => {
    const third = i === 2;
    const r = (third ? 0.09 : i ? 0.13 : 0.11) * size;
    pen.at(third ? 0 : (i ? 1 : -1) * ex, third ? y - 0.23 : ey, r, eye, i * 0.5, false, 0.13);
  });
  const my = kind === 'octopus' ? hy + 0.2 : y + (kind === 'frog' ? 0.1 : 0.16);
  if (kind === 'elephant') {
    pen.limb(cloth, [[0, y + 0.04], [0.01, y + 0.24], [0.08, y + 0.4], [0.22, y + 0.38]], [0.1, 0.085, 0.07, 0.055]);
    for (const d of [0.14, 0.22, 0.3]) pen.line(line, 0.014, [-0.05, y + d], [0.06, y + d]);
  } else if (kind === 'pig') {
    pen.ball(second, 0, y + 0.13, 0.13, 0.095);
    for (const s of [-1, 1]) pen.disc(line, s * 0.045, y + 0.13, 0.022, 0.032);
    pen.arc(line, 0.022, 0, y + 0.2, 0.09, 0.4, Math.PI - 0.4);
  } else if (kind === 'owl') pen.poly(patch, [[-0.055, y + 0.06], [0.055, y + 0.06], [0, y + 0.18]], 0.018);
  else {
    if (kind !== 'frog' && kind !== 'octopus') pen.poly(kind === 'fox' ? line : patch, [[-0.05, my - 0.06], [0.05, my - 0.06], [0, my]], 0.016);
    pen.arc(line, 0.022, 0, my - 0.03, kind === 'frog' ? 0.2 : 0.1, 0.45, Math.PI - 0.45);
  }
  for (const s of [-1, 1]) pen.disc(withAlpha(cheek, 0.6), s * 0.28, my + 0.0, 0.05, 0.04);
  ctx.restore();
  // A patch with large stitches
  pen.at(0.2, -0.52, 1, (p) => {
    p.poly(patch, [[-0.08, -0.07], [0.07, -0.08], [0.09, 0.06], [-0.07, 0.08]], 0.016);
    for (const [a, b] of [[[-0.03, -0.1], [-0.03, -0.05]], [[0.04, -0.11], [0.04, -0.05]], [[0.06, 0.0], [0.11, 0.0]], [[-0.1, 0.0], [-0.05, 0.0]], [[0.02, 0.04], [0.02, 0.09]]] as const) p.line(thread, 0.016, a, b);
  }, 0.2);
}

type Job = 'needle' | 'carry' | 'ladder' | 'look' | 'thread' | 'none';
const JOBS: readonly Job[] = ['needle', 'carry', 'none', 'ladder', 'look', 'none', 'thread'];

// scheme-mode: semantic — bg sets the cloth behind, foregrounds for buttons, prints and wool
export const buttonEyedDolls: PatternGenerator = {
  name: 'button-eyed-dolls',
  displayName: 'Button Eyed Dolls',
  description:
    'The rag dolls have been given new eyes, and they do not match. One has a coat button and looks surprised for ever, a bear has three, a doctor with a needle is very gentle, and a drawer full of eyes looks back. Buttons lie between them like dots.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dollSize = getParam(options, paramDefs, 'dollSize');
    const buttons = getParam(options, paramDefs, 'buttons');
    const repairs = getParam(options, paramDefs, 'repairs');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstKind, firstHue, firstPrint] = rolls(forkRand(rand), 5);
    const dollAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.37, 72);

    const colors = single ? [toned(look, look.brights[0], 0.4), toned(look, look.brights[0], 0.68)] : look.brights.map((color) => toned(look, color, 0.54));
    const tone = (hue: number, level: number) => (single ? toned(look, colors[0], level) : near(look, hue, level));
    const line = lerpColor(ink, colors[0], 0.06);
    const gold = single ? toned(look, colors[0], 0.84) : near(look, 44, 0.74);
    const wall = night ? lerpColor(tone(225, 0.24), ink, 0.12) : lerpColor(tone(350, 0.84), pale, 0.42);
    const wood = night ? tone(26, 0.36) : lerpColor(tone(28, 0.56), tone(42, 0.6), 0.4);
    const hue = (n: number) => colors[wrap(n + Math.floor(firstHue * 7), colors.length)];
    const buttonOf = (n: number) => {
      const one = n % 5 === 0 ? pale : hue(n);
      const two = distinct(one, [hue(n + 2), gold, pale, ink], 80);
      return (p: Pen) => drawButton(p, n * 4 + 1, [one, two, distinct(one, [pale, gold, ink], 90)]);
    };

    const down = 2.3;
    const step = 1.62;
    const offY = (slideY - 0.5) * down + 1.1;
    pen.flat(wall, -halfX, -halfY, halfX * 2, halfY * 2);
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + down; row++) {
      const base = offY + row * down;
      const top = base - down;
      if (top > halfY || base + 0.1 < -halfY) continue;
      const slide = (slideX * 14 + row * 5.43) * step;
      pen.flat(wall, -halfX, top, halfX * 2, down);
      // Buttons as an even rhythm of dots
      const gap = step / 4;
      for (let j = 0; j < 4; j++) for (let i = Math.floor((-halfX - slide) / gap) - 1; i * gap + slide < halfX + gap; i++) {
        const [x, y] = [slide + (i + (j % 2) * 0.5) * gap, top + 0.24 + j * 0.42];
        const n = i * 3 + j * 5 + row * 7;
        pen.at(x, y, 0.105 * buttons, (p) => {
          const soft = lerpColor(wall, n % 5 === 0 ? pale : hue(n), 0.62);
          drawButton(p, n, [soft, lerpColor(wall, hue(n + 2), 0.4), lerpColor(wall, pale, 0.6)]);
        }, wrap(n, 6), false, 0.06);
      }
      // The drawer of eyes looks back
      const drawer = base - 0.46;
      pen.box(wood, -halfX - 0.1, drawer, halfX * 2 + 0.2, 0.47, 0, 0.026);
      const box = step / 2;
      for (let i = Math.floor((-halfX - slide) / box) - 1; i * box + slide < halfX + box; i++) {
        const x = slide + (i + 0.5) * box;
        pen.box(lerpColor(wood, ink, 0.55), x - box / 2 + 0.04, drawer + 0.08, box - 0.08, 0.31, 0.03, 0.02);
        for (let k = 0; k < 4; k++) pen.at(x + (k - 1.5) * 0.175, drawer + 0.235 + (k % 2 ? 0.045 : -0.03), 0.098 * Math.min(1.1, buttons), buttonOf(i * 4 + k + row * 3), k + i, false, 0.12);
      }

      const seat = drawer + 0.03;
      const later: (() => void)[] = [];
      for (let i = Math.floor((-halfX - slide) / step) - 1; i * step + slide < halfX + step; i++) {
        const x = slide + (i + 0.5) * step;
        if (Math.abs(x) > halfX + 1.2) continue;
        const own = dollAt(row, i);
        const wear = wearOf(look, own, wall, colors);
        const [lean, a, b, hat, turn, tint] = rolls(own, 6);
        const n = i + row * 3 + Math.floor(firstKind * 14);
        const kind = KINDS[wrap(n, KINDS.length)];
        const cloth = distinct(wall, [tint < 0.24 ? pale : hue(n * 2), hue(n * 2 + 1), ...colors], 80);
        const mark = distinct(cloth, [a < 0.5 ? pale : hue(n * 2 + 3), pale, ink], 85);
        const soft: Soft = {
          kind,
          cloth,
          mark,
          print: wrap(n * 3 + Math.floor(firstPrint * PRINTS), PRINTS),
          second: kind === 'girl' || kind === 'boy' ? pick([lerpColor(pale, tone(28, 0.7), 0.3), tone(28, 0.6), lerpColor(tone(24, 0.44), pale, 0.1)], b) : distinct(cloth, [lerpColor(pale, gold, 0.14), ink], 70),
          patch: distinct(cloth, [hue(n * 2 + 4), hue(n * 2 + 2), gold, ink], 85),
          wool: distinct(wall, [distinct(cloth, [[gold, tone(14, 0.5), tone(24, 0.34)][wrap(n, 3)], gold, ink], 60), ink], 60),
          line,
          thread: distinct(cloth, [pale, ink], 80),
          cheek: near(look, 356, 0.58),
        };
        const face = kind === 'girl' || kind === 'boy' ? soft.second : cloth;
        /** Eyes stand out from the cloth */
        const eye = (k: number) => {
          const one = distinct(face, [hue(n + k * 3), gold, pale, ink], 110);
          const two = distinct(one, [k % 2 ? pale : hue(n + k + 1), pale, ink], 90);
          return (p: Pen) => drawButton(p, n * 5 + k * 7 + 2, [one, two, distinct(one, [pale, ink], 100)]);
        };
        const s = 1.03 * dollSize;
        pen.disc(withAlpha(ink, 0.2), x, seat, 0.62 * s, 0.05);
        pen.at(x, seat, s, (p) => drawSoft(p, soft, kind === 'bear' ? [eye(0), eye(1), eye(2)] : [eye(0), eye(1)], buttons, (lean - 0.5) * 0.24), 0, false, 0.024);

        const job = JOBS[wrap(i + row * 3, JOBS.length)];
        if (job === 'none' || a * 0.95 > repairs) continue;
        // Those who mend are small and careful
        const m = turn < 0.5 ? -1 : 1;
        const gx = x + step * 0.5;
        later.push(() => {
          const hatOf = pick(['none', 'band', 'scarf', 'cap'] as const, hat);
          const person = (px: number, py: number, size: number, pose: Pose, flip: boolean, more: Partial<Wear> = {}, extra?: Extras) => pen.at(px, py, size, (p) => drawPerson(p, { ...wear, hat: hatOf, hatColor: distinct(wear.hair, [hue(n + 1), pale], 80), ...more }, pose, extra), 0, flip, 0.026);
          const yarn = distinct(wall, [hue(n + 2), hue(n + 3), ink], 90);
          if (job === 'needle') person(gx + 0.02, seat + 0.02, 0.78, { ...STAND, hands: [[0.16, -0.74], [0.26, -0.78]], mood: 'smile' }, m > 0, { top: pale, trim: tone(4, 0.5), cloth: 3, low: hue(n + 1), glasses: gold, sleeve: 0.95 }, {
            held: [null, (p) => {
              p.line(line, 0.05, [-0.12, 0.1], [0.24, -0.22]);
              p.line(lerpColor(pale, ink, 0.24), 0.026, [-0.12, 0.1], [0.24, -0.22]);
              p.curve(yarn, 0.026, [[-0.12, 0.1], [-0.24, 0.02], [-0.3, 0.2], [-0.2, 0.42], [-0.3, 0.6]]);
            }],
          });
          else if (job === 'carry') {
            person(gx, seat + 0.02, 0.8, { ...WALK, hands: [[0.2, -0.64], [0.24, -0.6]], mood: 'laugh' }, m < 0);
            pen.at(gx + 0.26 * m, seat - 0.52, 0.2, buttonOf(n * 3 + 1), 0.4, false, 0.1);
          } else if (job === 'ladder') {
            for (const d of [-0.08, 0.08]) pen.line(line, 0.05, [gx + d, seat], [gx + d - 0.12 * m, seat - 0.98]);
            for (const d of [-0.08, 0.08]) pen.line(wood, 0.026, [gx + d, seat], [gx + d - 0.12 * m, seat - 0.98]);
            for (let k = 1; k < 7; k++) pen.line(wood, 0.026, [gx - 0.08 - k * 0.017 * m, seat - k * 0.14], [gx + 0.08 - k * 0.017 * m, seat - k * 0.14]);
            person(gx + 0.02 * m, seat - 0.4, 0.72, { ...CLIMB, hands: [[0.12, -0.8], [0.3, -0.92]], mood: 'smile' }, m > 0, {}, { held: [null, (p) => {
              // A cloth to polish the eyes
              p.blob(pale, [[-0.04, -0.05], [0.05, -0.07], [0.09, 0.02], [0.02, 0.09], [-0.05, 0.05]]);
            }] });
          } else if (job === 'look') {
            // Looks through a button
            person(gx, seat + 0.02, 0.7, { ...STAND, hands: [[-0.1, -0.46], [0.18, -0.86]], mood: 'open' }, m < 0, { child: true });
            pen.at(gx + 0.17 * m, seat - 0.63, 0.13, buttonOf(n * 3 + 4), 0, false, 0.12);
          } else {
            pen.ball(yarn, gx + 0.24 * m, seat - 0.11, 0.13, undefined, 0, 0.022);
            for (const d of [0.3, 0.9, 1.5]) pen.arc(distinct(yarn, [pale, ink], 80), 0.016, gx + 0.24 * m, seat - 0.11, 0.09, d, d + 2);
            person(gx - 0.08 * m, seat + 0.02, 0.8, { ...LOW, hands: [[0.14, -0.34], [0.2, -0.38]], mood: 'shut' }, m < 0, {}, { held: [null, (p) => {
              p.curve(yarn, 0.024, [[0, 0], [0.12, 0.1], [0.16, 0.24]]);
              p.line(line, 0.03, [-0.05, 0.02], [0.08, -0.08]);
            }] });
          }
        });
      }
      for (const draw of later) draw();
      pen.line(line, 0.03, [-halfX, base], [halfX, base]);
    }
    ctx.restore();
  },
};
