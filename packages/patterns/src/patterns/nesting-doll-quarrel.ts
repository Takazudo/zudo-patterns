import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dollSize', label: 'Doll Size', min: 0.8, max: 1.12, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'openings', label: 'Openings', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'quarrel', label: 'Quarrel', min: 0.25, max: 1, step: 0.05, defaultValue: 0.95 },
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
  /** Only the face and two paws come over the roofs */
  peek(pen: Pen, fur: Fur, mood: CatMood) {
    pelt(pen, fur, [[0, -0.6], [0.34, -0.46], [0.46, -0.1], [0.4, 0.06], [-0.4, 0.06], [-0.46, -0.1], [-0.34, -0.46]], [-0.47, -0.6, 0.47, 0.06], false);
    headAt(pen, fur, 0, -0.62, 0.3, mood, 0, [0.4, 0.9]);
    for (const s of [-1, 1]) {
      furLimb(pen, fur, [[s * 0.42, -0.06], [s * 0.46, -0.22], [s * 0.4, -0.27]], [0.1, 0.085, 0.074]);
      pen.at(s * 0.4, -0.27, 0.088, (p) => {
        p.form(fur.tips, (c) => c.ellipse(0, 0, 1.05, 0.9, 0, 0, TAU), 0.15, fur.line);
        for (const k of [-0.34, 0.34]) p.line(fur.line, 0.11, [k, 0.12], [k, 0.72]);
      });
    }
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

/** A place on a painted surface: u from -1.57 to 1.57 across, v from 0 to 1 downwards */
type Wall = (u: number, v: number) => Dot;

const GLAZES = 16;
/** Sixteen patterns that follow the surface. `size` scales the spots, `round` makes them narrow at the sides */
function glaze(pen: Pen, kind: number, wall: Wall, ground: string, one: string, two: string, size = 1, round = true) {
  const around = [9, 13, 1, 10, 10, 6, 9, 8, 6, 8, 8, 9, 10, 5, 7, 8][kind];
  const rows = [5, 1, 7, 6, 4, 3, 5, 4, 3, 2, 5, 5, 5, 3, 3, 4][kind];
  const step = Math.PI / around;
  const at = (i: number, j: number, [dx, dy]: Dot): Dot => wall(Math.max(-1.6, Math.min(1.6, -Math.PI / 2 + (i + dx) * step)), (j + dy) / rows);
  const patch = (color: string, i: number, j: number, dots: readonly Dot[]) => pen.poly(color, dots.map((dot) => at(i, j, dot)), 0);
  const spot = (color: string, i: number, j: number, dx: number, dy: number, r: number) => {
    const [x, y] = at(i, j, [dx, dy]);
    const u = -Math.PI / 2 + (i + dx) * step;
    pen.disc(color, x, y, round ? Math.max(0.006, r * size * Math.cos(u)) : r * size, r * size);
  };
  const box: Dot[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const ring = (color: string, width: number, v: (t: number) => number) => pen.line(color, width * size, ...Array.from({ length: 33 }, (_, t) => wall(-1.6 + t * 0.1, v(t))));
  for (let j = 0; j < rows; j++) {
    if (kind === 2) ring(j % 2 ? two : one, j % 3 === 0 ? 0.07 : 0.035, () => (j + 0.6) / rows);
    if (kind === 9) ring(two, 0.022, (t) => (j + 0.5 + 0.24 * Math.sin(t * 0.8)) / rows);
    if (kind === 11) for (const d of [0.25, 0.7]) ring(d < 0.5 ? one : two, 0.03, (t) => (j + d + 0.16 * Math.sin(t * 1.2 + j)) / rows);
    for (let i = -1; i <= around; i++) {
      const odd = wrap(i + j, 2) === 1;
      const half = (j % 2) * 0.5;
      if (kind === 0) spot(odd ? one : two, i, j, 0.5 + half, 0.5, 0.05);
      else if (kind === 1) patch(wrap(i, 3) === 0 ? two : one, i, j, [[0.18, 0], [0.7, 0], [0.7, 1], [0.18, 1]]);
      else if (kind === 3 && odd) patch(one, i, j, box);
      else if (kind === 4) patch(j % 2 ? two : one, i, j, [[0, 0.6], [0.5, 0.1], [1, 0.6], [1, 1], [0.5, 0.5], [0, 1]]);
      else if (kind === 5) {
        for (let p = 0; p < 5; p++) spot(odd ? one : two, i, j, 0.5 + half + 0.2 * Math.cos(p * 1.257 - 1.57), 0.5 + 0.23 * Math.sin(p * 1.257 - 1.57), 0.052);
        spot(odd ? two : one, i, j, 0.5 + half, 0.5, 0.036);
        spot(two, i, j, half, 0.04, 0.02);
      } else if (kind === 6) {
        for (const [r, color] of [[0.5, one], [0.32, ground], [0.18, two]] as const) patch(color, i, j, Array.from({ length: 7 }, (_, t): Dot => [0.5 + half + Math.cos((t / 6) * Math.PI) * r, 1 - Math.sin((t / 6) * Math.PI) * r * 1.7]));
      } else if (kind === 7) {
        patch(odd ? one : two, i, j, [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]]);
        patch(ground, i, j, [[0.5, 0.3], [0.7, 0.5], [0.5, 0.7], [0.3, 0.5]]);
      } else if (kind === 8) {
        patch(odd ? one : two, i, j, starDots(8, 0.44, 0.5 + half, 0.5, 0));
        spot(ground, i, j, 0.5 + half, 0.5, 0.026);
      } else if (kind === 9) {
        const s = odd ? -1 : 1;
        patch(one, i, j, [[0.5, 0.5], [0.3, 0.5 - s * 0.24], [0.5, 0.5 - s * 0.42], [0.75, 0.5 - s * 0.22]]);
        spot(two, i, j, 0, 0.5 + s * 0.3, 0.032);
      } else if (kind === 10) {
        if (wrap(i, 2)) patch(withAlpha(one, 0.6), i, j, box);
        if (j % 2) patch(withAlpha(one, 0.6), i, j, box);
        patch(two, i, j, [[0.44, 0], [0.56, 0], [0.56, 1], [0.44, 1]]);
      } else if (kind === 12) patch(j % 2 ? two : one, i, j, [[half, 0.94], [0.5 + half, 0.1], [1 + half, 0.94]]);
      else if (kind === 13) {
        patch(odd ? one : two, i, j, [[0.1 + half, 0.5], [0.3 + half, 0.22], [0.6 + half, 0.3], [0.72 + half, 0.46], [0.9 + half, 0.22], [0.9 + half, 0.78], [0.72 + half, 0.54], [0.6 + half, 0.7], [0.3 + half, 0.78]]);
        spot(ground, i, j, 0.26 + half, 0.46, 0.017);
      } else if (kind === 14) {
        patch(two, i, j, [[0.46 + half, 0.5], [0.54 + half, 0.5], [0.54 + half, 0.98], [0.46 + half, 0.98]]);
        patch(two, i, j, [[0.5 + half, 0.9], [0.24 + half, 0.6], [0.36 + half, 0.86]]);
        patch(one, i, j, [[0.28 + half, 0.1], [0.4 + half, 0.24], [0.5 + half, 0.06], [0.6 + half, 0.24], [0.72 + half, 0.1], [0.7 + half, 0.46], [0.5 + half, 0.58], [0.3 + half, 0.46]]);
      } else if (kind === 15) {
        patch(odd ? one : two, i, j, [[0.5, 0.06], [0.72, 0.56], [0.66, 0.82], [0.5, 0.9], [0.34, 0.82], [0.28, 0.56]]);
        spot(ground, i, j, 0.5, 0.66, 0.018);
      }
    }
  }
}

// ── Turned dolls. One unit tall, standing on y = 0; they open at SPLIT. ─────────

const SPLIT = -0.47;
const oval = (y: number, middle: number, rx: number, ry: number) => rx * Math.sqrt(Math.max(0, 1 - ((y - middle) / ry) ** 2));
/** Half width at a height: a round head that runs into a round body */
const girth = (y: number) => (oval(y, -0.785, 0.235, 0.215) ** 3 + oval(y, -0.26, 0.345, 0.41) ** 3) ** (1 / 3);

type Cast = 'granny' | 'sailor' | 'baker' | 'king' | 'keeper' | 'cat' | 'bear' | 'pilot' | 'farmer' | 'swimmer' | 'player' | 'turban' | 'snow';
const CAST: readonly Cast[] = ['granny', 'sailor', 'king', 'cat', 'farmer', 'keeper', 'baker', 'swimmer', 'bear', 'player', 'snow', 'pilot', 'turban'];

interface Doll {
  cast: Cast;
  /** Hat and shoulders */
  cap: string;
  coat: string;
  one: string;
  two: string;
  gold: string;
  skin: string;
  hair: string;
  line: string;
  pale: string;
  kind: number;
}

/** What is painted above the opening */
function paintHead(pen: Pen, { cast, cap, coat, one, two, gold, skin, hair, line, pale }: Doll, mood: Mood, gaze: number) {
  const fy = -0.775;
  const x = gaze * 0.03;
  pen.flat(coat, -0.5, -0.62, 1, 0.2);
  // The top of the wood is the hat
  pen.flat(cap, -0.4, -1.05, 0.8, 0.45);
  if (cast === 'granny') {
    for (let i = 0; i < 9; i++) {
      const [px, py] = polar(0.205, Math.PI * (0.94 + i * 0.14), x, fy);
      pen.disc(i % 2 ? one : pale, px, py, 0.026);
    }
    pen.poly(cap, [[-0.05, -0.6], [-0.18, -0.5], [-0.08, -0.49], [0, -0.58], [0.08, -0.49], [0.18, -0.5], [0.05, -0.6]], 0.014);
  } else if (cast === 'king') {
    pen.flat(hair, -0.3, -0.86, 0.6, 0.24);
    pen.poly(gold, [[-0.3, -0.86], [-0.3, -1.02], [-0.16, -0.93], [-0.08, -1.02], [0, -0.94], [0.08, -1.02], [0.16, -0.93], [0.3, -1.02], [0.3, -0.86]], 0.014);
    for (const k of [-0.13, 0, 0.13]) pen.disc(one, k, -0.885, 0.022);
    pen.flat(pale, -0.5, -0.63, 1, 0.09);
    for (let i = -4; i < 5; i++) pen.disc(line, i * 0.07, -0.585, 0.012, 0.02);
  } else if (cast === 'sailor') {
    pen.flat(hair, -0.3, -0.86, 0.6, 0.24);
    pen.box(pale, -0.32, -0.93, 0.64, 0.07, 0.02, 0.014);
    pen.line(one, 0.02, [-0.3, -0.895], [0.3, -0.895]);
    for (const y of [-0.61, -0.555, -0.5]) pen.line(pale, 0.024, [-0.4, y], [0, y + 0.05], [0.4, y]);
  } else if (cast === 'baker') {
    pen.flat(hair, -0.3, -0.86, 0.6, 0.24);
    pen.flat(pale, -0.4, -1.05, 0.8, 0.19);
    for (const k of [-0.12, -0.04, 0.04, 0.12]) pen.line(deep(pen.look, pale, 0.24), 0.016, [k, -0.99], [k * 0.9, -0.89]);
    pen.poly(one, [[0, -0.6], [-0.12, -0.63], [-0.12, -0.54]], 0.012);
    pen.poly(one, [[0, -0.6], [0.12, -0.63], [0.12, -0.54]], 0.012);
  } else if (cast === 'keeper') {
    pen.flat(lerpColor(pale, gold, 0.3), -0.3, -0.92, 0.6, 0.3);
    for (let i = -4; i <= 4; i++) {
      pen.line(withAlpha(line, 0.35), 0.01, [i * 0.055 - 0.1, -0.9], [i * 0.055 + 0.1, -0.62]);
      pen.line(withAlpha(line, 0.35), 0.01, [i * 0.055 + 0.1, -0.9], [i * 0.055 - 0.1, -0.62]);
    }
    pen.box(cap, -0.32, -0.935, 0.64, 0.04, 0.01, 0.012);
  } else if (cast === 'cat' || cast === 'bear') {
    pen.flat(cap, -0.4, -1.05, 0.8, 0.5);
    for (const s of [-1, 1]) {
      if (cast === 'cat') pen.poly(two, [[s * 0.06, -0.94], [s * 0.15, -0.995], [s * 0.18, -0.86]], 0.012);
      else pen.ball(two, s * 0.14, -0.92, 0.045, undefined, 0, 0.012);
    }
  } else if (cast === 'pilot') {
    pen.arc(gold, 0.045, x, fy, 0.185, 0, TAU);
    for (const [px, py] of [[-0.1, -0.97], [0.1, -0.97]]) pen.poly(gold, starDots(8, 0.035, px, py), 0);
  } else if (cast === 'farmer') {
    pen.flat(gold, -0.4, -1.05, 0.8, 0.2);
    for (let j = 0; j < 3; j++) for (let i = -4; i < 5; i++) if (wrap(i + j, 2)) pen.flat(deep(pen.look, gold, 0.25), i * 0.05, -1 + j * 0.035, 0.05, 0.035);
    pen.box(gold, -0.33, -0.905, 0.66, 0.045, 0.02, 0.014);
    pen.flat(hair, -0.3, -0.855, 0.6, 0.22);
  } else if (cast === 'swimmer') {
    for (const [px, py] of [[-0.12, -0.92], [0, -0.96], [0.12, -0.92]]) {
      for (let k = 0; k < 5; k++) pen.disc(k % 2 ? pale : one, ...polar(0.032, k * 1.257, px, py), 0.024);
      pen.disc(gold, px, py, 0.016);
    }
  } else if (cast === 'player') {
    pen.flat(hair, -0.3, -0.86, 0.6, 0.24);
    pen.box(cap, -0.33, -0.9, 0.66, 0.045, 0.02, 0.014);
    pen.line(one, 0.03, [-0.3, -0.925], [0.3, -0.925]);
  } else if (cast === 'turban') for (const k of [0, 1, 2]) pen.curve(two, 0.022, [[-0.28 + k * 0.05, -0.88 - k * 0.035], [0, -0.91 - k * 0.035], [0.28, -0.85 - k * 0.04]]);
  else {
    // A hood with a rim of fur
    for (let i = 0; i < 13; i++) pen.disc(pale, ...polar(0.185, (i / 13) * TAU, x, fy), 0.045);
  }
  // Face
  const face = cast === 'cat' || cast === 'bear' ? lerpColor(cap, pale, 0.5) : skin;
  pen.ball(face, x, fy, 0.16, 0.155, 0, 0.014);
  const mark = distinct(face, [line, pale], 60);
  if (!['cat', 'bear', 'pilot', 'snow', 'keeper'].includes(cast)) pen.form(hair, (c) => {
    c.moveTo(x - 0.155, fy - 0.02);
    c.quadraticCurveTo(x - 0.12, fy - 0.165, x, fy - 0.157);
    c.quadraticCurveTo(x + 0.12, fy - 0.165, x + 0.155, fy - 0.02);
    c.quadraticCurveTo(x + 0.08, fy - 0.1, x, fy - 0.12);
    c.quadraticCurveTo(x - 0.08, fy - 0.1, x - 0.155, fy - 0.02);
  }, 0);
  for (const s of [-1, 1]) {
    const ex = x + s * 0.062 + gaze * 0.022;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(mark, 0.016, ex, fy + (mood === 'laugh' ? 0.01 : -0.012), 0.024, mood === 'laugh' ? Math.PI : 0, mood === 'laugh' ? TAU : Math.PI);
    else pen.disc(mark, ex, fy - 0.005, 0.017, 0.024);
    if (mood === 'puff' || mood === 'open') pen.line(mark, 0.013, [ex - 0.028, fy - (s > 0 ? 0.04 : 0.055)], [ex + 0.028, fy - (s > 0 ? 0.055 : 0.04)]);
    pen.disc(lerpColor(face, near(pen.look, 4, 0.5), 0.45), x + s * 0.1 + gaze * 0.012, fy + 0.05, 0.03);
  }
  const mx = x + gaze * 0.022;
  if (cast === 'cat' || cast === 'bear') {
    pen.disc(mark, mx, fy + 0.03, 0.02, 0.014);
    if (cast === 'cat') for (const s of [-1, 1]) for (const d of [0.03, 0.055]) pen.line(mark, 0.008, [mx + s * 0.05, fy + 0.04 + (d - 0.03) * 0.5], [mx + s * 0.13, fy + d]);
  }
  if (cast === 'player' || cast === 'king') for (const s of [-1, 1]) pen.limb(hair, [[mx, fy + 0.045], [mx + s * 0.05, fy + 0.05], [mx + s * 0.085, fy + 0.03]], [0.016, 0.014, 0.004], 0);
  if (mood === 'open') pen.disc(mark, mx, fy + 0.088, 0.024, 0.03);
  else if (mood === 'laugh') pen.form(mark, (c) => {
    c.moveTo(mx - 0.045, fy + 0.066);
    c.quadraticCurveTo(mx, fy + 0.15, mx + 0.045, fy + 0.066);
    c.closePath();
  }, 0);
  else if (mood === 'puff') pen.arc(mark, 0.014, mx, fy + 0.115, 0.03, Math.PI + 0.3, TAU - 0.3);
  else pen.arc(mark, 0.014, mx, fy + 0.058, 0.034, 0.3, Math.PI - 0.3);
}

/** What is painted below the opening; the wall follows the round wood */
function paintCoat(pen: Pen, { cast, coat, one, two, gold, line, pale, skin, kind }: Doll) {
  const wall: Wall = (u, v) => {
    const y = SPLIT - 0.02 + v * -SPLIT * 1.02;
    return [Math.sin(u) * girth(y), y + Math.cos(u) * 0.05 * v];
  };
  if (pen.pixel > 30) glaze(pen, kind, wall, coat, one, two, 0.72);
  else for (const y of [-0.36, -0.14]) pen.flat(y < -0.3 ? one : two, -0.4, y, 0.8, 0.09);
  // Apron, buttons or a large flower
  const front = distinct(coat, [pale, gold, line], 60);
  if (cast === 'granny' || cast === 'baker' || cast === 'farmer' || cast === 'swimmer') {
    pen.blob(front, [[-0.12, -0.47], [0.12, -0.47], [0.2, -0.2], [0.14, 0.02], [-0.14, 0.02], [-0.2, -0.2]], 0.014);
    for (let k = 0; k < 6; k++) pen.disc(one === front ? two : one, ...polar(0.055, (k / 6) * TAU, 0, -0.2), 0.036);
    pen.disc(gold, 0, -0.2, 0.034);
    for (const s of [-1, 1]) pen.blob(near(pen.look, 130, 0.46), [[s * 0.03, -0.12], [s * 0.1, -0.13], [s * 0.12, -0.06], [s * 0.04, -0.07]], 0);
  } else if (cast === 'sailor' || cast === 'pilot' || cast === 'player' || cast === 'king') {
    pen.flat(front, -0.05, -0.5, 0.1, 0.56);
    for (const y of [-0.38, -0.27, -0.16, -0.05]) pen.ball(gold === front ? one : gold, 0, y, 0.026, undefined, 0, 0.01);
  } else {
    pen.ball(front, 0, -0.17, 0.13, 0.16, 0, 0.014);
    const mark = distinct(front, [one, two, gold, line], 80);
    pen.poly(mark, starDots(8, 0.075, 0, -0.14), 0);
    pen.disc(front, 0, -0.14, 0.024);
    for (const s of [-1, 1]) pen.disc(distinct(front, [two, gold, line], 80), s * 0.045, -0.045, 0.02);
  }
  // Painted arms
  for (const s of [-1, 1]) {
    pen.limb(lerpColor(coat, line, 0.16), [[s * 0.25, -0.46], [s * 0.27, -0.33], [s * 0.12, -0.28]], [0.045, 0.045, 0.034], 0.012);
    pen.ball(cast === 'cat' || cast === 'bear' ? lerpColor(coat, pale, 0.5) : skin, s * 0.09, -0.275, 0.032, undefined, 0, 0.01);
  }
}

/** The light comes from the left */
function shadeWood(pen: Pen, from: number, to: number) {
  for (const [t, alpha] of [[0.45, 0.08], [0.76, 0.13]]) pen.form(withAlpha(pen.look.ink, alpha), (c) => {
    for (let k = 0; k <= 12; k++) {
      const y = mix(from, to, k / 12);
      c.lineTo(girth(y) * t, y);
    }
    c.lineTo(0.5, to + 0.1);
    c.lineTo(0.5, from - 0.1);
    c.closePath();
  }, 0);
  pen.line(withAlpha(pen.look.pale, 0.4), 0.022, ...Array.from({ length: 5 }, (_, k): Dot => {
    const y = mix(from + 0.1, to - 0.1, k / 4);
    return [-girth(y) * 0.8, y];
  }));
}

const outer = (from: number, to: number, bulge = 0) => (c: Ctx) => {
  // Closer steps at the round top
  for (let k = 0; k <= 22; k++) {
    const y = mix(from, to, (k / 22) ** 1.7);
    c.lineTo(-girth(y), y);
  }
  c.quadraticCurveTo(0, to + bulge, girth(to), to);
  for (let k = 22; k >= 0; k--) {
    const y = mix(from, to, (k / 22) ** 1.7);
    c.lineTo(girth(y), y);
  }
  c.closePath();
};

function drawTop(pen: Pen, doll: Doll, mood: Mood, gaze = 0) {
  const trace = outer(-1, SPLIT, 0.1);
  pen.form(doll.cap, trace);
  pen.clip(trace, () => {
    paintHead(pen, doll, mood, gaze);
    shadeWood(pen, -1, SPLIT + 0.05);
  });
  pen.stroke(doll.line, 0.02, trace);
}

function drawBottom(pen: Pen, doll: Doll) {
  const trace = outer(SPLIT, 0, 0.09);
  pen.form(doll.coat, trace);
  pen.clip(trace, () => {
    paintCoat(pen, doll);
    shadeWood(pen, SPLIT - 0.05, 0.04);
  });
  pen.stroke(doll.line, 0.02, trace);
}

function drawDoll(pen: Pen, doll: Doll, mood: Mood, gaze = 0) {
  drawBottom(pen, doll);
  drawTop(pen, doll, mood, gaze);
  // The ring where it opens
  pen.curve(doll.line, 0.016, [[-girth(SPLIT), SPLIT], [0, SPLIT + 0.05], [girth(SPLIT), SPLIT]]);
  pen.curve(doll.gold, 0.02, [[-girth(SPLIT), SPLIT - 0.022], [0, SPLIT + 0.028], [girth(SPLIT), SPLIT - 0.022]]);
}

/** Open lower half: rim, hollow, what is in it, and the front */
function drawOpen(pen: Pen, doll: Doll, wood: string, inside: (pen: Pen) => void) {
  const r = girth(SPLIT);
  pen.ball(wood, 0, SPLIT, r, 0.062);
  pen.disc(deep(pen.look, wood, 0.5), 0, SPLIT + 0.004, r * 0.86, 0.046);
  inside(pen);
  drawBottom(pen, doll);
  pen.stroke(wood, 0.034, (c) => c.ellipse(0, SPLIT, r * 0.96, 0.056, 0, 0, Math.PI));
  pen.stroke(doll.line, 0.013, (c) => c.ellipse(0, SPLIT - 0.004, r * 0.9, 0.042, 0, 0, Math.PI));
}

/** The upper half stands on the table like a bell */
function drawBell(pen: Pen, doll: Doll, wood: string, mood: Mood, gaze = 0) {
  const r = girth(SPLIT);
  pen.at(0, -SPLIT - 0.05, 1, (p) => {
    p.ball(wood, 0, SPLIT + 0.018, r, 0.055);
    drawTop(p, doll, mood, gaze);
  });
}

type Scene = 'house' | 'roll' | 'wrong' | 'cat' | 'open' | 'carver' | 'stranger';
const SCENES: readonly [Scene, number][] = [['house', 1.75], ['roll', 2.35], ['wrong', 1.3], ['carver', 2.0], ['cat', 1.75], ['open', 1.7], ['stranger', 1.95]];
const BENCH = SCENES.reduce((sum, [, wide]) => sum + wide, 0);

// scheme-mode: semantic — bg sets the light in the workshop, foregrounds for the painted clothes and flowers
export const nestingDollQuarrel: PatternGenerator = {
  name: 'nesting-doll-quarrel',
  displayName: 'Nesting Doll Quarrel',
  description:
    'The wooden dolls have been opened, and no one wants to go back in. The largest says that she is the house, the smallest rolls away, two halves have been put together wrong, a cat has taken an empty half, and a stranger claims to belong.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dollSize = getParam(options, paramDefs, 'dollSize');
    const openings = getParam(options, paramDefs, 'openings');
    const quarrel = getParam(options, paramDefs, 'quarrel');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstScene, firstHue, firstCast] = rolls(forkRand(rand), 5);
    const sceneAt = forkPlaces(rand);
    const shelfAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.345, 70);

    const colors = single ? [toned(look, look.brights[0], 0.4), toned(look, look.brights[0], 0.66)] : look.brights.map((color) => toned(look, color, 0.5));
    const tone = (hue: number, level: number) => (single ? toned(look, colors[0], level) : near(look, hue, level));
    const line = lerpColor(ink, colors[0], 0.06);
    const gold = single ? toned(look, colors[0], 0.8) : near(look, 44, 0.72);
    const wall = night ? lerpColor(tone(200, 0.24), ink, 0.1) : lerpColor(tone(120, 0.8), pale, 0.42);
    const wood = lerpColor(tone(36, 0.72), pale, 0.2);
    const bench = night ? tone(26, 0.34) : lerpColor(tone(26, 0.5), tone(40, 0.56), 0.35);
    const furs = furList(look, line);

    const dollOf = (n: number, roll: number): Doll => {
      const k = n + Math.floor(firstHue * 7);
      const cast = CAST[wrap(n + Math.floor(firstCast * 13), CAST.length)];
      const beast = cast === 'cat' ? tone(30, 0.62) : cast === 'bear' ? tone(24, 0.4) : null;
      const coat = distinct(wall, [colors[wrap(k, colors.length)], colors[wrap(k + 1, colors.length)], ...colors, pale], 70);
      const one = distinct(coat, [n % 3 ? pale : gold, colors[wrap(k + 3, colors.length)], ink], 100);
      const two = distinct(coat, [colors[wrap(k + 2, colors.length)], colors[wrap(k + 4, colors.length)], gold, pale, ink], 85);
      const skin = pick(look.skins, roll);
      return {
        cast,
        cap: beast ?? distinct(coat, [cast === 'pilot' || cast === 'baker' ? pale : colors[wrap(k + 2, colors.length)], colors[wrap(k + 5, colors.length)], pale, ink], 80),
        coat,
        one,
        two,
        gold,
        skin,
        hair: distinct(skin, [cast === 'granny' ? lerpColor(ink, pale, 0.8) : pick(look.hairs, (roll * 7) % 1), ...look.hairs, ink], 60),
        line,
        pale,
        kind: wrap(n * 5 + Math.floor(firstCast * GLAZES), GLAZES),
      };
    };

    const down = 2.72;
    const offY = (slideY - 0.5) * down + 1.36;
    pen.flat(wall, -halfX, -halfY, halfX * 2, halfY * 2);
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + down; row++) {
      const base = offY + row * down;
      const top = base - down;
      if (top > halfY || base + 0.1 < -halfY) continue;
      const slide = (slideX + row * 0.39) * BENCH;
      pen.flat(wall, -halfX, top, halfX * 2, down);
      // Painted flowers on the wall
      const vine = lerpColor(wall, tone(130, night ? 0.5 : 0.5), 0.3);
      for (let i = Math.floor((-halfX - slide) / 0.92) - 1; i * 0.92 + slide < halfX + 0.92; i++) for (const [j, y] of [1.02, 1.72].entries()) {
        const [fx, fy] = [slide + (i + j * 0.5) * 0.92, top + y];
        const petal = lerpColor(wall, colors[wrap(i + j * 2 + row, colors.length)], 0.34);
        for (let k = 0; k < 8; k++) pen.disc(k % 2 ? petal : vine, ...polar(k % 2 ? 0.13 : 0.2, (k / 8) * TAU + 0.39, fx, fy), k % 2 ? 0.075 : 0.05);
        pen.disc(lerpColor(wall, gold, 0.5), fx, fy, 0.07);
      }
      // A shelf with those who wait
      const shelf = top + 0.62;
      const place = 0.46;
      for (let i = Math.floor((-halfX - slide) / place) - 1; i * place + slide < halfX + place; i++) {
        const [roll, high, there, look2] = rolls(shelfAt(row, i), 4);
        if (there * 0.8 > quarrel) continue;
        const moods: Mood[] = ['smile', 'open', 'shut', 'laugh', 'smile', 'puff', 'shut'];
        pen.at(slide + (i + 0.5) * place, shelf, 0.44 + high * 0.1, (p) => drawDoll(p, dollOf(i * 4 + row, roll), pick(moods, look2), look2 * 2 - 1), 0, false, 0.034);
      }
      pen.box(bench, -halfX - 0.1, shelf, halfX * 2 + 0.2, 0.09, 0, 0.024);
      for (let i = Math.floor((-halfX - slide) / 0.2) - 1; i * 0.2 + slide < halfX + 0.2; i++) pen.disc(i % 2 ? gold : pale, slide + i * 0.2, shelf + 0.045, 0.024);
      // The bench
      pen.flat(bench, -halfX, base - 0.3, halfX * 2, 0.31);
      pen.line(line, 0.024, [-halfX, base - 0.3], [halfX, base - 0.3]);
      for (const y of [-0.2, -0.05]) pen.line(deep(look, bench, 0.24), 0.018, [-halfX, base + y], [halfX, base + y]);

      const front = base - 0.12;
      for (let loop = Math.floor((-halfX - slide) / BENCH) - 1; loop * BENCH + slide < halfX + 1; loop++) {
        let atX = slide + loop * BENCH;
        for (let k = 0; k < SCENES.length; k++) {
          const [scene, wide] = SCENES[wrap(k + Math.floor(firstScene * 7), 7)];
          const x = atX + wide / 2;
          atX += wide;
          if (Math.abs(x) > halfX + 1.5) continue;
          const own = sceneAt(row, loop, k);
          const maker = wearOf(look, own, wall, colors.map((color) => light(look, color, 0.12)));
          const odds = rolls(own, 14);
          const n = k * 3 + loop * 7 + row * 5;
          const m = odds[0] < 0.5 ? -1 : 1;
          const doll = (d: number) => dollOf(n + d, odds[1 + d]);
          const s = dollSize;
          const shadow = (px: number, w: number, dy = 0) => pen.disc(withAlpha(ink, 0.24), px + w * 0.16, front + dy, w, 0.05);
          const stand = (d: number, px: number, size: number, mood: Mood, gaze: number, dy = 0, turn = 0) => {
            shadow(px, size * 0.36, dy);
            pen.at(px, front + dy, size, (p) => drawDoll(p, doll(d), mood, gaze), turn, false, Math.max(0.018, 0.018 / size));
          };
          const opened = (d: number, px: number, size: number, dy: number, inside: (p: Pen) => void) => {
            shadow(px, size * 0.36, dy);
            pen.at(px, front + dy, size, (p) => drawOpen(p, doll(d), wood, inside), 0, false, Math.max(0.018, 0.018 / size));
          };
          const bell = (d: number, px: number, size: number, dy: number, mood: Mood, gaze: number) => {
            shadow(px, size * 0.36, dy);
            pen.at(px, front + dy, size, (p) => drawBell(p, doll(d), wood, mood, gaze), 0, false, Math.max(0.018, 0.018 / size));
          };
          const isOpen = odds[12] * 0.95 <= openings;
          if (scene === 'house') {
            // The largest says that she is the house
            const big = 1.72 * s;
            stand(0, x, big, 'open', 0);
            pen.at(x, front, big, (p) => {
              for (const [hx, hy, w, h, who] of [[-0.17, -0.23, 0.13, 0.15, 1], [0.17, -0.23, 0.13, 0.15, 2], [0, -0.13, 0.16, 0.24, 0]]) {
                const arch = (c: Ctx) => c.roundRect(hx - w / 2, hy - h / 2, w, h, [w / 2, w / 2, 0, 0]);
                p.stroke(line, 0.034, arch);
                p.stroke(pale, 0.02, arch);
                p.form(who ? gold : doll(3).coat, arch, 0);
                if (who) p.clip(arch, () => p.at(hx, hy + h * 1.05, 0.25, (q) => drawDoll(q, doll(who), who === 1 ? 'laugh' : 'smile', who === 1 ? 1 : -1), 0, false, 0.05));
                else p.ball(gold, hx + 0.045, hy + 0.02, 0.014, undefined, 0, 0.006);
              }
            });
            if (odds[8] * 0.95 <= quarrel) stand(4, x + 0.72 * m, 0.52, 'puff', -m, 0.06);
          } else if (scene === 'roll') {
            // From the large one to the small one, and the smallest rolls away
            const sizes = [1.24, 0.98, 0.74, 0.52];
            let px = x - 1.0 * m;
            sizes.forEach((size, d) => {
              stand(d, px, size * s, (['puff', 'open', 'shut', 'open'] as const)[d], d === 3 ? m : odds[4 + d] < 0.5 ? -1 : 1, d * 0.015);
              px += (size * 0.3 + 0.22) * m * s;
            });
            if (odds[8] * 0.95 <= quarrel) {
              shadow(x + 1.0 * m, 0.16, 0.06);
              pen.at(x + 1.0 * m, front - 0.02, 0.36 * s, (p) => drawDoll(p, doll(4), 'laugh', 0), 1.25 * m, false, 0.05);
              for (const [d, r] of [[0.0, 0.1], [0.14, 0.07]]) pen.arc(line, 0.02, x + (0.78 - d) * m, front - 0.06, r, m > 0 ? 2.4 : -0.7, m > 0 ? 3.9 : 0.8);
            }
          } else if (scene === 'wrong') {
            // The upper half belongs to somebody else
            const size = 1.22 * s;
            shadow(x, size * 0.36);
            pen.at(x, front, size, (p) => {
              p.ball(wood, 0, SPLIT, girth(SPLIT), 0.055);
              drawBottom(p, doll(0));
              p.at(0.05 * m, SPLIT - 0.03, 0.8, (q) => q.at(0, -SPLIT, 1, (h) => {
                h.ball(wood, 0, SPLIT + 0.012, girth(SPLIT), 0.05);
                drawTop(h, doll(6), 'puff', -m);
              }), 0.13 * m);
            });
            if (odds[8] * 0.95 <= quarrel) stand(3, x + 0.5 * m, 0.46 * s, 'laugh', -m, 0.06);
          } else if (scene === 'cat') {
            const size = 1.3 * s;
            const px = x - 0.36 * m;
            if (isOpen) {
              opened(1, px, size, 0, (p) => p.at(0, SPLIT + 0.1, 0.54, (q) => POSES.peek(q, furs[wrap(n, furs.length)], odds[9] < 0.5 ? 'happy' : 'calm'), 0, false, 0.034));
              bell(1, x + 0.44 * m, size * 0.98, 0.03, 'puff', -m);
            } else {
              stand(1, px, size, 'puff', m);
              pen.at(x + 0.42 * m, front, 0.7, (p) => POSES.sit(p, furs[wrap(n, furs.length)], 'calm'), 0, m > 0, 0.03);
            }
          } else if (scene === 'open') {
            // Nobody wants to go back in
            const size = 1.36 * s;
            const px = x - 0.3 * m;
            if (isOpen) {
              opened(2, px, size, 0, (p) => p.at(0, SPLIT + 0.26, 0.72, (q) => drawDoll(q, doll(3), 'puff', m), 0.06 * m, false, 0.026));
              bell(2, x + 0.52 * m, size, 0.02, 'open', -m);
              if (odds[8] * 0.95 <= quarrel) stand(5, x + 0.16 * m, 0.4, 'shut', m, 0.08);
            } else {
              stand(2, px, size, 'puff', m);
              stand(3, x + 0.48 * m, 0.98 * s, 'puff', -m, 0.02);
            }
          } else if (scene === 'carver') {
            // The carver only wanted to paint
            const px = x - 0.45 * m;
            shadow(px, 0.3);
            pen.at(px, front, 1.42, (p) => drawPerson(p, { ...maker, old: true, hair: distinct(maker.skin, [lerpColor(ink, pale, 0.82), ink], 40), glasses: gold, sleeve: 0.95, hat: 'band', hatColor: colors[wrap(n, colors.length)] }, { ...STAND, hands: [[0.16, -0.44], [0.32, -0.58]], mood: 'open' }, {
              chest: (q) => q.box(distinct(maker.top, [pale, gold], 80), -0.09, 0.12, 0.18, 0.5, 0.03, 0.012),
              held: [null, (q) => {
                q.line(line, 0.024, [-0.05, 0.05], [0.09, -0.08]);
                q.line(wood, 0.014, [-0.05, 0.05], [0.09, -0.08]);
                q.limb(doll(1).one, [[0.08, -0.07], [0.12, -0.11]], [0.018, 0.005], 0.008);
              }],
            }), 0, m < 0, 0.018);
            stand(1, x + 0.36 * m, 1.02 * s, odds[9] < 0.5 ? 'laugh' : 'puff', -m, 0.02);
            pen.at(x + 0.84 * m, front + 0.05, 0.6, (p) => {
              for (const [d, dx] of [-0.09, 0, 0.1].entries()) {
                p.line(line, 0.05, [dx * 0.6, -0.2], [dx * 1.6, -0.62]);
                p.line(wood, 0.026, [dx * 0.6, -0.2], [dx * 1.6, -0.62]);
                p.ball(colors[wrap(n + d, colors.length)], dx * 1.65, -0.66, 0.036, 0.055, 0, 0.016);
              }
              p.poly(colors[wrap(n + 2, colors.length)], [[-0.17, -0.36], [0.17, -0.36], [0.14, 0], [-0.14, 0]]);
              p.line(pale, 0.04, [-0.15, -0.2], [0.15, -0.2]);
            }, 0, false, 0.034);
          } else {
            // A skittle with a suitcase claims to belong
            stand(0, x - 0.62 * m, 1.12 * s, 'shut', m);
            stand(3, x - 0.1 * m, 0.72 * s, 'puff', m, 0.04);
            shadow(x + 0.46 * m, 0.24);
            pen.at(x + 0.46 * m, front, 1.02 * s, (p) => {
              const pin: Dot[] = [[-0.13, 0], [-0.24, -0.3], [-0.1, -0.62], [-0.14, -0.82], [0, -0.96], [0.14, -0.82], [0.1, -0.62], [0.24, -0.3], [0.13, 0]];
              p.blob(pale, pin);
              p.clip((c) => traceSmooth(c, pin), () => {
                for (const y of [-0.62, -0.56]) p.flat(colors[wrap(n + 1, colors.length)], -0.3, y, 0.6, 0.03);
                p.form(withAlpha(ink, 0.12), (c) => c.rect(0.08, -1, 0.3, 1.1), 0);
                // It has put on a scarf to look like them
                p.poly(colors[wrap(n + 2, colors.length)], [[-0.3, -1], [0.3, -1], [0.3, -0.86], [0, -0.92], [-0.3, -0.86]], 0.014);
              });
              for (const s2 of [-1, 1]) {
                p.disc(line, s2 * 0.05 - 0.02 * m, -0.79, 0.016, 0.022);
                p.disc(near(look, 4, 0.6), s2 * 0.085 - 0.02 * m, -0.745, 0.022);
              }
              p.arc(line, 0.014, -0.02 * m, -0.75, 0.04, 0.2, Math.PI - 0.2);
              for (let f = 0; f < 5; f++) p.disc(colors[wrap(n + 1, colors.length)], ...polar(0.06, f * 1.257, 0, -0.3), 0.04);
              p.disc(gold, 0, -0.3, 0.03);
            }, -0.05 * m, false, 0.02);
            pen.at(x + 0.84 * m, front + 0.04, 0.56, (p) => {
              p.stroke(line, 0.04, (c) => c.arc(0, -0.34, 0.09, Math.PI, 0));
              p.box(tone(24, 0.44), -0.26, -0.34, 0.52, 0.34, 0.05);
              for (const dx of [-0.15, 0.12]) p.flat(gold, dx, -0.33, 0.04, 0.32);
            }, 0, false, 0.034);
          }
        }
      }
      pen.line(line, 0.03, [-halfX, base], [halfX, base]);
    }
    ctx.restore();
  },
};
