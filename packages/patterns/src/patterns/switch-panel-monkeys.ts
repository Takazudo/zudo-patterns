import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'panelSize', label: 'Panel Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wiring', label: 'Wiring', min: 0.6, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'effects', label: 'Effects', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Monkeys. They stand like people, with a head and a tail of their own. ─────────

interface Ape {
  fur: string;
  face: string;
  /** Hair around the face */
  ruff: string;
  /** 0 round, 1 long whiskers, 2 a tuft, 3 a white brow, 4 a coloured nose */
  kind: number;
  nose: string;
}

function drawApeHead(pen: Pen, { fur, face, ruff, kind, nose }: Ape, look: number, mood: Mood, cap: string, trim: string) {
  const { ink, pale } = pen.look;
  const x = look * 0.3;
  for (const s of [-1, 1]) {
    pen.ball(fur, s * 1.08 - x * 0.3, 0.02, 0.4, 0.44);
    pen.disc(face, s * 1.1 - x * 0.3, 0.04, 0.22, 0.26);
  }
  if (kind === 1) for (const s of [-1, 1]) for (const d of [0.1, 0.45, 0.8]) pen.poly(ruff, [[s * 0.6, d - 0.25], [s * 1.55, d + 0.25], [s * 0.5, d + 0.35]]);
  pen.ball(kind === 1 ? ruff : fur, 0, 0, 1.06, 1.08);
  if (kind === 2) pen.blob(fur, [[-0.4, -0.9], [-0.3, -1.6], [0, -1.3], [0.2, -1.7], [0.5, -0.9]]);
  pen.form(face, (c) => {
    c.moveTo(x, -0.38);
    c.bezierCurveTo(x + 0.3, -0.86, x + 0.98, -0.6, x + 0.72, 0.0);
    c.bezierCurveTo(x + 1.0, 0.5, x + 0.62, 1.0, x, 1.0);
    c.bezierCurveTo(x - 0.62, 1.0, x - 1.0, 0.5, x - 0.72, 0.0);
    c.bezierCurveTo(x - 0.98, -0.6, x - 0.3, -0.86, x, -0.38);
  }, 0.07);
  const mark = distinct(face, [ink, pale], 90);
  if (kind === 3) pen.curve(ruff, 0.2, [[x - 0.66, -0.4], [x, -0.52], [x + 0.66, -0.4]]);
  for (const s of [-1, 1]) {
    const ex = x + s * 0.34 + look * 0.08;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(mark, 0.1, ex, mood === 'laugh' ? 0.02 : -0.1, 0.14, mood === 'laugh' ? Math.PI : 0.1, mood === 'laugh' ? TAU : Math.PI - 0.1);
    else pen.disc(mark, ex, -0.05, 0.1, 0.14);
  }
  if (kind === 4) {
    pen.limb(nose, [[x + look * 0.1, 0.0], [x + look * 0.14, 0.38]], [0.13, 0.17], 0.05);
    for (const s of [-1, 1]) pen.line(ruff, 0.09, [x + s * 0.3, 0.2], [x + s * 0.4, 0.5]);
  } else for (const s of [-1, 1]) pen.disc(mark, x + look * 0.16 + s * 0.08, 0.3, 0.05, 0.04);
  const mx = x + look * 0.14;
  if (mood === 'open') pen.disc(mark, mx, 0.7, 0.15, 0.17);
  else if (mood === 'laugh') pen.form(mark, (c) => {
    c.moveTo(mx - 0.34, 0.52);
    c.quadraticCurveTo(mx, 1.08, mx + 0.34, 0.52);
    c.closePath();
  }, 0);
  else pen.arc(mark, 0.085, mx, 0.36, 0.36, 0.5, Math.PI - 0.5);
  // The cap of the night shift
  pen.form(cap, (c) => {
    c.moveTo(-0.82, -0.62);
    c.bezierCurveTo(-1.1, -1.75, 1.1, -1.75, 0.82, -0.62);
    c.closePath();
  });
  pen.line(trim, 0.16, [-0.8, -0.74], [0.8, -0.74]);
  pen.form(deep(pen.look, cap, 0.35), (c) => {
    c.moveTo(x - 0.62, -0.62);
    c.quadraticCurveTo(x + look * 0.7, -0.24, x + 0.62, -0.62);
    c.closePath();
  });
  pen.ball(trim, x, -1.02, 0.13);
}

// ── Nine pictures of the town, 1.24 wide and 0.86 high, on y = 0 ─────────

interface Town {
  sky: string;
  ground: string;
  colors: readonly string[];
  gold: string;
  line: string;
  water: string;
  leaf: string;
  purple: string;
  /** The switch really does something */
  on: boolean;
}

function house(pen: Pen, x: number, y: number, w: number, h: number, wall: string, roof: string, glass: string) {
  pen.box(wall, x - w / 2, y - h, w, h, 0, 0.012);
  pen.poly(roof, [[x - w * 0.62, y - h], [x, y - h - w * 0.55], [x + w * 0.62, y - h]], 0.012);
  for (const s of [-1, 1]) pen.box(glass, x + s * w * 0.23 - w * 0.12, y - h * 0.78, w * 0.24, h * 0.34, 0.01, 0.008);
}

const TOWNS: readonly ((pen: Pen, t: Town) => void)[] = [
  // The tram goes backwards
  (pen, { colors, gold, line, ground, on, sky }) => {
    house(pen, -0.48, -0.16, 0.22, 0.2, lerpColor(colors[1], sky, 0.5), lerpColor(colors[2], sky, 0.4), gold);
    house(pen, 0.5, -0.16, 0.24, 0.26, lerpColor(colors[3], sky, 0.5), lerpColor(colors[0], sky, 0.4), gold);
    pen.line(line, 0.014, [-0.7, -0.76], [0.7, -0.76]);
    for (const x of [-0.5, -0.1, 0.3]) pen.line(deep(pen.look, ground, 0.3), 0.024, [x, -0.05], [x + 0.2, -0.05]);
    pen.line(line, 0.016, [0.05, -0.55], [-0.05, -0.66], [0.06, -0.76]);
    pen.box(colors[0], -0.36, -0.52, 0.74, 0.42, 0.07, 0.016);
    pen.flat(pen.look.pale, -0.35, -0.22, 0.72, 0.05);
    for (let k = 0; k < 4; k++) {
      pen.box(gold, -0.32 + k * 0.17, -0.46, 0.14, 0.18, 0.02, 0.01);
      if (k < 3) {
        pen.disc(line, -0.25 + k * 0.17, -0.31, 0.034, 0.05);
        pen.disc(pen.look.skins[k % 2], -0.25 + k * 0.17, -0.37, 0.034);
      }
    }
    for (const x of [-0.2, 0.22]) pen.ball(line, x, -0.09, 0.06, undefined, 0, 0.01);
    if (on) for (const y of [-0.46, -0.34, -0.22]) pen.line(pen.look.pale, 0.02, [0.42, y], [0.56, y]);
    if (on) for (const y of [-0.4, -0.28]) pen.poly(pen.look.pale, [[-0.4, y - 0.05], [-0.5, y], [-0.4, y + 0.05]], 0.01);
  },
  // The fountain is purple
  (pen, { colors, purple, water, line, on, leaf }) => {
    for (const x of [-0.48, 0.48]) {
      pen.line(line, 0.03, [x, -0.14], [x, -0.34]);
      pen.ball(leaf, x, -0.42, 0.14, 0.17, 0, 0.012);
    }
    const juice = on ? purple : water;
    for (const s of [-1, 1]) for (const [w, h] of [[0.34, 0.5], [0.22, 0.62], [0.1, 0.7]]) pen.stroke(juice, 0.034, (c) => {
      c.moveTo(0, -0.42);
      c.bezierCurveTo(s * w * 0.3, -h - 0.16, s * w * 0.95, -h + 0.02, s * w, -0.2);
    });
    pen.poly(colors[2], [[-0.05, -0.12], [-0.04, -0.4], [-0.12, -0.44], [0.12, -0.44], [0.04, -0.4], [0.05, -0.12]], 0.012);
    pen.ball(juice, 0, -0.18, 0.4, 0.07, 0, 0.012);
    pen.poly(pen.look.pale, [[-0.42, -0.18], [-0.34, -0.03], [0.34, -0.03], [0.42, -0.18], [0.3, -0.13], [0, -0.11], [-0.3, -0.13]], 0.014);
  },
  // This street sleeps too early
  (pen, { colors, gold, line, on, sky }) => {
    pen.disc(gold, 0.44, -0.68, 0.09);
    if (on) pen.disc(sky, 0.4, -0.71, 0.08);
    for (const [k, [x, w, h]] of [[-0.42, 0.34, 0.36], [0, 0.38, 0.46], [0.42, 0.34, 0.32]].entries()) {
      const wall = colors[(k + 1) % colors.length];
      pen.box(wall, x - w / 2, -0.12 - h, w, h, 0, 0.014);
      pen.poly(colors[(k + 3) % colors.length], [[x - w * 0.6, -0.12 - h], [x + w * 0.1, -0.12 - h - 0.2], [x + w * 0.6, -0.12 - h]], 0.014);
      const mark = distinct(wall, [line, pen.look.pale], 90);
      for (const s of [-1, 1]) {
        const ex = x + s * 0.08;
        if (on) pen.arc(mark, 0.018, ex, -0.16 - h * 0.6, 0.04, 0.1, Math.PI - 0.1);
        else pen.box(gold, ex - 0.04, -0.2 - h * 0.6, 0.08, 0.09, 0.01, 0.01);
      }
      pen.box(deep(pen.look, wall, 0.4), x - 0.045, -0.27, 0.09, 0.15, [0.045, 0.045, 0, 0], 0.01);
    }
  },
  // The bridge goes up for a paper boat
  (pen, { colors, water, line, gold, on }) => {
    pen.flat(water, -0.7, -0.22, 1.4, 0.24);
    for (const x of [-0.4, 0, 0.4]) pen.curve(pen.look.pale, 0.016, [[x - 0.12, -0.07], [x - 0.05, -0.1], [x + 0.03, -0.06], [x + 0.1, -0.09]]);
    const up = on ? 0.75 : 0.06;
    for (const s of [-1, 1]) {
      pen.at(s * 0.42, -0.3, 1, (p) => {
        p.box(colors[0], 0, -0.04, 0.4, 0.08, 0.01, 0.014);
        for (const x of [0.06, 0.16, 0.26]) p.line(line, 0.012, [x, -0.03], [x + 0.06, 0.03]);
      }, s > 0 ? up : -up, s > 0);
      pen.box(colors[2], s * 0.52 - 0.09, -0.56, 0.18, 0.46, 0, 0.014);
      pen.poly(colors[3], [[s * 0.52 - 0.12, -0.56], [s * 0.52, -0.72], [s * 0.52 + 0.12, -0.56]], 0.014);
      pen.disc(gold, s * 0.52, -0.42, 0.035);
    }
    pen.poly(pen.look.pale, [[-0.2, -0.24], [0.2, -0.24], [0.12, -0.12], [-0.12, -0.12]], 0.014);
    pen.poly(pen.look.pale, [[-0.1, -0.24], [0, -0.42], [0.1, -0.24]], 0.014);
  },
  // The great wheel is far too fast
  (pen, { colors, line, gold, on }) => {
    for (const s of [-1, 1]) pen.line(line, 0.03, [0, -0.44], [s * 0.2, -0.06]);
    pen.arc(line, 0.026, 0, -0.45, 0.31, 0, TAU);
    for (let k = 0; k < 8; k++) {
      const [x, y] = polar(0.31, (k / 8) * TAU + 0.2, 0, -0.45);
      pen.line(line, 0.012, [0, -0.45], [x, y]);
      pen.ball(colors[k % colors.length], x, y, 0.066, undefined, 0, 0.012);
    }
    pen.ball(gold, 0, -0.45, 0.06, undefined, 0, 0.012);
    if (on) for (const [r, a] of [[0.43, 0.3], [0.43, 2.4], [0.43, 4.5]]) pen.arc(pen.look.pale, 0.024, 0, -0.45, r, a, a + 0.8);
  },
  // Snow falls on one house only
  (pen, { colors, line, gold, on, leaf }) => {
    pen.ball(leaf, 0.46, -0.3, 0.14, 0.2, 0, 0.012);
    pen.ball(gold, 0.5, -0.7, 0.07, undefined, 0, 0);
    house(pen, -0.06, -0.12, 0.44, 0.28, colors[1], colors[0], gold);
    pen.box(deep(pen.look, colors[1], 0.4), -0.1, -0.26, 0.08, 0.14, 0, 0.01);
    for (const [x, r] of [[-0.2, 0.11], [-0.06, 0.15], [0.1, 0.12]]) pen.disc(lerpColor(pen.look.ink, pen.look.pale, 0.66), x, -0.76, r, r * 0.8);
    if (on) {
      pen.poly(pen.look.pale, [[-0.34, -0.38], [-0.06, -0.66], [0.22, -0.38], [0.12, -0.42], [0.04, -0.4], [-0.06, -0.45], [-0.16, -0.4], [-0.24, -0.42]], 0.012);
      pen.disc(pen.look.pale, -0.06, -0.09, 0.4, 0.05);
      for (let k = 0; k < 9; k++) pen.disc(pen.look.pale, -0.34 + ((k * 5) % 9) * 0.07, -0.64 + k * 0.05, 0.02);
    } else for (const x of [-0.2, 0, 0.1]) pen.line(line, 0.01, [x, -0.68], [x - 0.02, -0.6]);
  },
  // Street lamps come out as flowers
  (pen, { colors, line, gold, on }) => {
    for (const [k, x] of [-0.44, -0.15, 0.15, 0.44].entries()) {
      const y = -0.5 - (k % 2) * 0.1;
      if (on) for (const r of [0.19, 0.13]) pen.disc(withAlpha(gold, 0.24), x, y, r);
      pen.line(line, 0.028, [x, -0.08], [x, y]);
      if (on) for (let p = 0; p < 6; p++) pen.ball(colors[k % colors.length], ...polar(0.075, (p / 6) * TAU, x, y), 0.05, undefined, 0, 0.01);
      pen.ball(on ? gold : lerpColor(line, gold, 0.3), x, y, 0.055, undefined, 0, 0.012);
    }
  },
  // Hearts rise from the bakery
  (pen, { colors, line, gold, on }) => {
    const red = near(pen.look, 4, 0.5);
    pen.box(colors[3], 0.13, -0.6, 0.13, 0.3, 0, 0.014);
    house(pen, 0, -0.12, 0.62, 0.32, colors[2], colors[0], gold);
    for (let k = 0; k < 6; k++) pen.poly(k % 2 ? pen.look.pale : colors[0], [[-0.33 + k * 0.11, -0.28], [-0.22 + k * 0.11, -0.28], [-0.24 + k * 0.11, -0.2], [-0.35 + k * 0.11, -0.2]], 0.008);
    for (const x of [-0.16, 0, 0.16]) pen.ball(gold, x, -0.15, 0.055, 0.03, 0, 0.01);
    for (const [k, [x, y]] of [[0.26, -0.66], [0.38, -0.74], [0.5, -0.6]].entries()) {
      if (on) pen.form(red, (c) => {
        const r = 0.05 + k * 0.008;
        c.moveTo(x, y + r);
        c.bezierCurveTo(x - r * 2, y - r * 0.4, x - r * 0.8, y - r * 1.6, x, y - r * 0.5);
        c.bezierCurveTo(x + r * 0.8, y - r * 1.6, x + r * 2, y - r * 0.4, x, y + r);
      }, 0.012);
      else pen.disc(lerpColor(line, pen.look.pale, 0.6), x, y, 0.05);
    }
  },
  // The park is watered from below
  (pen, { colors, water, leaf, line, on }) => {
    for (const x of [-0.46, 0.46]) {
      pen.line(line, 0.04, [x, -0.1], [x, -0.34]);
      for (const [dx, dy, r] of [[-0.09, -0.4, 0.12], [0.09, -0.4, 0.12], [0, -0.52, 0.13]]) pen.ball(leaf, x + dx, dy, r, undefined, 0, 0.012);
    }
    // Somebody holds the umbrella the wrong way round, because it is right today
    const y = on ? -0.64 : -0.6;
    pen.line(line, 0.018, [0.07, -0.34], [0.07, y]);
    pen.at(0, -0.06, 0.42, (p) => drawPerson(p, { skin: pen.look.skins[1], hair: line, top: colors[1], low: colors[2], trim: colors[3], shoe: line, hat: 'none', hatColor: line, style: 0, cloth: 0, legs: 'trousers', sleeve: 0.9, build: 1, child: false }, { ...STAND, hands: [[0.1, -0.5], [0.17, -0.64]], nod: -0.1 }), 0, false, 0.034);
    pen.form(colors[0], (c) => {
      c.arc(0.07, y, 0.24, on ? 0 : Math.PI, on ? Math.PI : 0);
      c.closePath();
    }, 0.014);
    if (on) for (let k = 0; k < 10; k++) {
      const x = -0.29 + k * 0.075;
      const dy = -0.3 - ((k * 3) % 5) * 0.11;
      pen.line(water, 0.02, [x, dy], [x, dy - 0.07]);
      pen.disc(water, x, dy - 0.08, 0.018);
    }
  },
];

function drawBanana(pen: Pen, peel: string, line: string) {
  pen.limb(peel, [[-0.16, 0.05], [-0.06, 0.11], [0.08, 0.08], [0.17, -0.06]], [0.022, 0.055, 0.055, 0.02]);
  pen.disc(line, 0.175, -0.07, 0.022);
  pen.disc(line, -0.17, 0.045, 0.016);
}

type Job = 'pull' | 'push' | 'banana' | 'nap' | 'scratch' | 'plug';
const JOBS: readonly Job[] = ['pull', 'banana', 'push', 'plug', 'nap', 'scratch'];

// scheme-mode: semantic — bg sets the light in the control room, foregrounds for cables, lamps and the town
export const switchPanelMonkeys: PatternGenerator = {
  name: 'switch-panel-monkeys',
  displayName: 'Switch Panel Monkeys',
  description:
    'Monkeys have the night shift at the control panel, and every switch does something. A tram goes backwards, a fountain is purple, a street sleeps too early, and one monkey has put a banana in the wrong socket, which works best of all.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const panelSize = getParam(options, paramDefs, 'panelSize');
    const wiring = getParam(options, paramDefs, 'wiring');
    const effects = getParam(options, paramDefs, 'effects');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstJob, firstHue, firstTown] = rolls(forkRand(rand), 5);
    const seatAt = forkPlaces(rand);
    const wireAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.35, 72);

    const colors = single ? [toned(look, look.brights[0], 0.42), toned(look, look.brights[0], 0.7)] : look.brights.map((color) => toned(look, color, 0.54));
    const tone = (hue: number, level: number) => (single ? toned(look, colors[0], level) : near(look, hue, level));
    const line = lerpColor(ink, colors[0], 0.06);
    const gold = single ? toned(look, colors[0], 0.84) : near(look, 46, 0.74);
    const room = night ? lerpColor(tone(210, 0.18), ink, 0.1) : lerpColor(tone(180, 0.76), pale, 0.3);
    const metal = night ? lerpColor(tone(200, 0.34), lerpColor(ink, pale, 0.3), 0.4) : lerpColor(tone(200, 0.56), lerpColor(ink, pale, 0.6), 0.35);
    const floor = night ? lerpColor(tone(26, 0.24), ink, 0.1) : tone(26, 0.42);
    const town = (n: number, on: boolean): Town => {
      const list = Array.from({ length: 5 }, (_, k) => colors[wrap(n + k + Math.floor(firstHue * 7), colors.length)]);
      return {
        sky: single ? toned(look, colors[0], night ? 0.3 : 0.86) : near(look, 205, n % 3 === 0 ? 0.32 : night ? 0.4 : 0.74),
        ground: tone(120, night ? 0.38 : 0.5),
        colors: list,
        gold,
        line,
        water: tone(205, 0.52),
        leaf: tone(130, 0.46),
        purple: single ? toned(look, colors[0], 0.5) : near(look, 300, 0.54),
        on,
      };
    };
    const furOf = (n: number): Ape => {
      const brown = lerpColor(tone(24, 0.38), ink, 0.1);
      const list: Ape[] = [
        { fur: brown, face: lerpColor(tone(28, 0.74), pale, 0.3), ruff: pale, kind: 0, nose: brown },
        { fur: lerpColor(ink, pale, 0.7), face: lerpColor(tone(8, 0.66), pale, 0.1), ruff: lerpColor(ink, pale, 0.86), kind: 1, nose: brown },
        { fur: lerpColor(tone(28, 0.6), tone(44, 0.66), 0.5), face: lerpColor(ink, tone(24, 0.4), 0.7), ruff: lerpColor(tone(36, 0.7), pale, 0.1), kind: 2, nose: brown },
        { fur: lerpColor(ink, pale, 0.16), face: lerpColor(tone(28, 0.7), pale, 0.4), ruff: pale, kind: 3, nose: brown },
        { fur: lerpColor(tone(60, 0.36), ink, 0.2), face: tone(210, 0.68), ruff: pale, kind: 4, nose: tone(4, 0.5) },
        { fur: tone(14, 0.44), face: lerpColor(tone(30, 0.78), pale, 0.3), ruff: tone(14, 0.44), kind: 2, nose: brown },
      ];
      return list[wrap(n, list.length)];
    };

    const down = 2.86;
    const unit = 1.4 * panelSize;
    const offY = (slideY - 0.5) * down + 1.4;
    pen.flat(room, -halfX, -halfY, halfX * 2, halfY * 2);
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + down; row++) {
      const base = offY + row * down;
      const top = base - down;
      if (top > halfY || base + 0.1 < -halfY) continue;
      const slide = (slideX * 9 + row * 1.41) * unit;
      const from = Math.floor((-halfX - slide) / unit) - 3;
      const to = Math.ceil((halfX - slide) / unit) + 3;
      const mid = (i: number) => slide + (i + 0.5) * unit;
      const visible = (x: number, w: number) => Math.abs(x) < halfX + w;
      pen.flat(room, -halfX, top, halfX * 2, down);
      pen.flat(lerpColor(room, line, 0.16), -halfX, top, halfX * 2, 0.08);
      pen.flat(floor, -halfX, base - 0.34, halfX * 2, 0.35);
      for (let i = from * 5; i < to * 5; i++) if (wrap(i, 2)) pen.flat(lerpColor(floor, pale, 0.14), slide + (i * unit) / 5, base - 0.34, unit / 5, 0.35);
      const bottom = top + 1.12;
      const board = base - 1.12;
      const works = (i: number) => rolls(wireAt(row, i, 1), 1)[0] * 0.95 <= effects;

      // The long control board
      pen.box(metal, -halfX - 0.1, board, halfX * 2 + 0.2, 0.84, 0, 0.026);
      pen.flat(lerpColor(metal, pale, 0.3), -halfX, board, halfX * 2, 0.06);
      pen.flat(lerpColor(metal, ink, 0.3), -halfX, base - 0.38, halfX * 2, 0.1);

      // Every picture hangs on a cable of its own; three neighbours change places
      const orders = [[1, 2, 0], [2, 0, 1], [2, 1, 0], [1, 0, 2], [0, 2, 1]];
      const plugOf = (i: number) => {
        const group = Math.floor(i / 3);
        const [roll] = rolls(wireAt(row, group), 1);
        return group * 3 + pick(orders, roll)[wrap(i, 3)];
      };
      const thick = 0.05 * wiring;
      for (let i = from; i <= to; i++) {
        const goal = plugOf(i);
        const [x0, x1] = [mid(i), mid(goal) + 0.42 * panelSize];
        if (Math.max(x0, x1) < -halfX - 0.2 || Math.min(x0, x1) > halfX + 0.2) continue;
        const color = colors[wrap(i + row * 2 + Math.floor(firstHue * 7), colors.length)];
        const level = bottom + 0.13 + wrap(i, 3) * 0.17;
        const turn = Math.min(0.09, Math.abs(x1 - x0) / 2);
        const s = Math.sign(x1 - x0) || 1;
        const path = (end: number) => (c: Ctx) => {
          c.moveTo(x0, bottom - 0.02);
          c.lineTo(x0, level - turn);
          c.quadraticCurveTo(x0, level, x0 + s * turn, level);
          c.lineTo(x1 - s * turn, level);
          c.quadraticCurveTo(x1, level, x1, level + turn);
          c.lineTo(x1, end);
        };
        pen.stroke(room, thick + 0.085, path(board - 0.06));
        pen.stroke(line, thick + 0.034, path(board + 0.2));
        pen.stroke(color, thick, path(board + 0.2));
      }

      for (let i = from; i <= to; i++) {
        const x = mid(i);
        if (!visible(x, unit)) continue;
        const n = i + row * 4;
        const t = town(n, works(i));
        const paint = TOWNS[wrap(n + Math.floor(firstTown * 9), 9)];
        const w = 1.24;
        const px = panelSize;
        const cable = colors[wrap(i + row * 2 + Math.floor(firstHue * 7), colors.length)];
        const h = 0.86;
        const cy = bottom - 0.08;
        pen.box(cable, x - (w / 2) * px - 0.05, cy - h - 0.05, w * px + 0.1, h + 0.1, 0.09, 0.026);
        const frame = (c: Ctx) => c.roundRect(x - (w / 2) * px, cy - h, w * px, h, 0.05);
        pen.form(t.sky, frame, 0.02);
        pen.clip(frame, () => pen.at(x, cy, 1, (p) => {
          p.flat(lerpColor(t.sky, pale, 0.16), -0.8, -0.44, 1.6, 0.5);
          p.flat(t.ground, -0.8, -0.13, 1.6, 0.2);
          paint(p, t);
        }, 0, false, 0.016));
        pen.box(cable, x - 0.07, bottom - 0.04, 0.14, 0.08, 0.02, 0.018);
      }

      // Switches, lamps and dials
      const own = Array.from({ length: to - from + 1 }, (_, k) => k + from).filter((i) => visible(mid(i), unit)).map((i) => ({ i, x: mid(i), rand: seatAt(row, i) }));
      for (const { i, x } of own) {
        const n = i + row * 4;
        const p2 = panelSize;
        const at = (k: number) => colors[wrap(n + k + Math.floor(firstHue * 7), colors.length)];
        const job = JOBS[wrap(i + row * 2 + Math.floor(firstJob * 6), 6)];
        const lit = works(i);
        pen.line(lerpColor(metal, ink, 0.35), 0.02, [x - unit / 2, board + 0.07], [x - unit / 2, base - 0.4]);
        // Socket
        const sx = x + 0.42 * p2;
        pen.ball(pale, sx, board + 0.24, 0.12, undefined, 0, 0.02);
        const comes = Array.from({ length: 3 }, (_, k) => Math.floor(i / 3) * 3 + k).find((k) => plugOf(k) === i) ?? i;
        pen.box(colors[wrap(comes + row * 2 + Math.floor(firstHue * 7), colors.length)], sx - 0.06, board + 0.13, 0.12, 0.15, 0.03, 0.02);
        // A dial
        const dx = x - 0.44 * p2;
        pen.ball(pale, dx, board + 0.26, 0.15, undefined, 0, 0.024);
        for (let k = 0; k < 5; k++) pen.disc(k > 2 ? tone(4, 0.5) : tone(130, 0.5), ...polar(0.105, Math.PI * (1.05 + k * 0.225), dx, board + 0.28), 0.02);
        pen.line(line, 0.024, [dx, board + 0.29], polar(0.1, Math.PI * (lit ? 1.8 : 1.2), dx, board + 0.29));
        // Levers and lamps
        for (let k = 0; k < 3; k++) {
          const lx = x + (-0.18 + k * 0.17) * p2;
          const up = wrap(n + k, 3) !== 0;
          pen.box(lerpColor(metal, ink, 0.45), lx - 0.026, board + 0.19, 0.052, 0.24, 0.02, 0.012);
          pen.line(pale, 0.03, [lx, board + 0.31], [lx, board + (up ? 0.19 : 0.43)]);
          pen.ball(at(k), lx, board + (up ? 0.18 : 0.44), 0.05, undefined, 0, 0.018);
        }
        for (let k = 0; k < 7; k++) {
          const glow = wrap(k * 3 + n, 4) !== 0 && (lit || job === 'banana');
          const lx = x + (-0.5 + k * 0.166) * p2;
          if (glow) pen.disc(withAlpha(gold, 0.3), lx, board + 0.6, 0.065);
          pen.ball(glow ? (k % 2 ? gold : at(k)) : lerpColor(metal, ink, 0.4), lx, board + 0.6, 0.038, undefined, 0, 0.014);
        }
      }
      // The night shift
      const front = base - 0.08;
      for (const { i, x, rand: mine } of own) {
        const n = i + row * 4;
        const p2 = panelSize;
        const wear = wearOf(look, mine, metal, colors);
        const [cap, mood, turn, tail] = rolls(mine, 4);
        const job = JOBS[wrap(i + row * 2 + Math.floor(firstJob * 6), 6)];
        const ape = furOf(n * 5 + Math.floor(firstTown * 6));
        const m = turn < 0.5 ? -1 : 1;
        const top2 = distinct(ape.fur, [wear.top, ...colors, pale], 100);
        const capColor = distinct(ape.fur, [colors[wrap(n + Math.floor(cap * 3), colors.length)], ...colors, pale], 100);
        const trim = distinct(capColor, [gold, pale, ink], 90);
        const ape2 = (px: number, dy: number, size: number, pose: Pose, flip: boolean, face: number, feel: Mood, held?: Extras['held']) => {
          pen.disc(withAlpha(ink, 0.26), px, front + dy, 0.24, 0.045);
          pen.at(px, front + dy, size, (p) => {
            // Long tail with a curl
            const [hx, hy] = pose.hip;
            p.limb(ape.fur, [[hx - 0.04, hy], [hx - 0.2, hy + 0.14], [hx - 0.35, hy + 0.04 - tail * 0.08], [hx - 0.3, hy - 0.11 - tail * 0.08], [hx - 0.2, hy - 0.05 - tail * 0.08]], [0.026, 0.026, 0.023, 0.02, 0.014]);
            drawPerson(p, { ...wear, skin: ape.fur, hair: ape.fur, style: 0, hat: 'none', top: top2, low: distinct(top2, [wear.low, pale, ink], 80), shoe: ape.face, legs: 'shorts', sleeve: 0.4, child: true }, pose, {
              held,
              head: (h) => drawApeHead(h, ape, face, feel, capColor, trim),
            });
          }, 0, flip, 0.026);
        };
        const feel: Mood = mood < 0.4 ? 'smile' : mood < 0.7 ? 'laugh' : 'open';
        if (job === 'pull') ape2(x + 0.12 * m, 0, 0.92, { hip: [-0.1, -0.4], neck: [-0.05, -0.7], hands: [[0.12, -0.86], [0.18, -0.84]], feet: [[-0.02, 0], [0.12, -0.02]] }, m < 0, 1, 'open');
        else if (job === 'push') ape2(x - 0.1 * m, 0, 0.92, { hip: [-0.05, -0.44], neck: [0.02, -0.74], hands: [[-0.24, -0.84], [0.26, -0.8]], feet: [[-0.06, 0], [0.24, -0.34]] }, m < 0, 1, 'laugh');
        else if (job === 'banana') {
          // The wrong socket, and it works best of all
          const bx = x + 0.42 * p2;
          for (const r of [0.34, 0.24]) pen.disc(withAlpha(gold, 0.3), bx, board + 0.24, r);
          for (let k = 0; k < 10; k++) pen.line(gold, 0.03, polar(0.24, (k / 10) * TAU, bx, board + 0.24), polar(k % 2 ? 0.33 : 0.39, (k / 10) * TAU, bx, board + 0.24));
          pen.ball(pale, bx, board + 0.24, 0.12, undefined, 0, 0.02);
          pen.at(bx, board + 0.22, 0.95, (p) => drawBanana(p, gold, line), -0.5, false, 0.024);
          ape2(x + 0.02 * p2, 0.02, 0.92, { ...STAND, hands: [[-0.2, -0.9], [0.27, -0.68]] }, false, 0.7, 'laugh');
        } else if (job === 'plug') ape2(x - 0.02, 0.02, 0.92, { ...WALK, hands: [[-0.1, -0.6], [0.3, -0.64]] }, m < 0, 1, feel, [null, (p) => {
          p.limb(colors[wrap(n, colors.length)], [[0, 0], [0.04, 0.14], [-0.06, 0.26], [0.08, 0.36]], [0.022, 0.022, 0.022, 0.022], 0.014);
          p.box(pale, -0.03, -0.09, 0.07, 0.1, 0.015, 0.014);
          for (const d of [-0.012, 0.024]) p.line(line, 0.014, [d, -0.1], [d, -0.14]);
        }]);
        else if (job === 'nap') {
          pen.box(colors[wrap(n + 2, colors.length)], x - 0.18, front - 0.25, 0.36, 0.25, 0.04, 0.024);
          ape2(x + 0.04 * m, 0, 0.92, { ...SEATED, hands: [[0.1, -0.32], [0.14, -0.28]], nod: 0.25 }, m < 0, 0.6, 'sleep');
          pen.at(x + 0.36 * m, front + 0.02, 0.5, (p) => {
            p.stroke(line, 0.05, (c) => c.arc(0.15, -0.13, 0.07, -1.4, 1.4));
            p.box(pale, -0.14, -0.26, 0.28, 0.26, 0.04, 0.034);
            for (const d of [-0.05, 0.05]) p.curve(withAlpha(pale, 0.8), 0.035, [[d, -0.32], [d + 0.04, -0.42], [d - 0.03, -0.52]]);
          });
        } else ape2(x, 0.02, 0.92, { ...STAND, hands: [[-0.12, -0.44], [0.14, -1.0]] }, m < 0, 0.4, feel);
      }
      pen.line(line, 0.03, [-halfX, base], [halfX, base]);
    }
    ctx.restore();
  },
};
