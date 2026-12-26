import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'panelSize', label: 'Panel Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'applique', label: 'Appliqué', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'stitchers', label: 'Stitchers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

/** Poses of a person who is one unit tall. The far hand and foot come first; y = 0 is the ground or the seat. */
const STANCES = {
  /** On the ground with the knees up */
  floor: { hip: [0, -0.06], neck: [-0.04, -0.4], hands: [[0.2, -0.24], [0.22, -0.26]], feet: [[0.36, 0], [0.28, 0.01]] },
  /** On the ground with the legs stretched out, leaning back on one hand */
  lounge: { hip: [0, -0.06], neck: [-0.16, -0.37], hands: [[-0.28, -0.03], [0.14, -0.3]], feet: [[0.44, -0.03], [0.41, 0]], arms: [-1, 1] },
} as const satisfies Record<string, Pose>;

interface Things {
  white: string;
  red: string;
  blue: string;
  gold: string;
  green: string;
  plum: string;
  coral: string;
  coal: string;
  wood: string;
  ground: string;
  shade: string;
  chalk: string;
}

/** Cloth of one panel */
interface Cloth {
  base: string;
  arch: string;
  inner: string;
  one: string;
  two: string;
  three: string;
}

// ── Cut cloth ─────────

/** Short stitches across the edge of whatever path is given */
function overcast(pen: Pen, color: string, trace: (c: Ctx) => void, wide = 0.12) {
  if (pen.pixel < 14) return;
  const { ctx } = pen;
  ctx.save();
  ctx.beginPath();
  trace(ctx);
  ctx.setLineDash([0.036, 0.13]);
  ctx.lineCap = 'butt';
  ctx.lineWidth = wide;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.restore();
}

/** Running stitches along a line */
function running(pen: Pen, color: string, trace: (c: Ctx) => void, wide = 0.036) {
  const { ctx } = pen;
  ctx.save();
  ctx.beginPath();
  trace(ctx);
  ctx.setLineDash([0.13, 0.1]);
  ctx.lineCap = 'round';
  ctx.lineWidth = wide;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.restore();
}

interface Hand {
  /** Only chalk lines, nothing is sewn on yet */
  chalk?: string;
}

/** A piece of cloth with its shadow and its stitches */
function patch(pen: Pen, color: string, trace: (c: Ctx) => void, { chalk }: Hand = {}, fine = false) {
  if (chalk) {
    running(pen, chalk, trace, 0.05);
    return;
  }
  pen.at(0.035, 0.055, 1, (p) => p.form(withAlpha(pen.look.ink, 0.24), trace, 0));
  pen.form(color, trace, 0.014);
  overcast(pen, distinct(color, [pen.look.pale, pen.look.ink], 70), trace, fine ? 0.07 : 0.12);
}

const poly = (dots: readonly Dot[]) => (c: Ctx) => {
  dots.forEach((dot, i) => (i ? c.lineTo(...dot) : c.moveTo(...dot)));
  c.closePath();
};

/** A curl like a fern, thick at its foot */
function curl(pen: Pen, color: string, foot: Dot, x: number, y: number, r: number, from: number, way: number, hand: Hand) {
  const spine: Dot[] = [foot, ...Array.from({ length: 11 }, (_, i) => polar(r * (1 - (i / 10) * 0.66), from + way * (i / 10) * 5.6, x, y))];
  if (hand.chalk) {
    running(pen, hand.chalk, (c) => spine.forEach((dot, i) => (i ? c.lineTo(...dot) : c.moveTo(...dot))), 0.05);
    return;
  }
  const widths = [0.16, 0.14, 0.11, 0.09, 0.07];
  pen.at(0.035, 0.055, 1, (p) => p.limb(withAlpha(pen.look.ink, 0.24), spine, widths, 0));
  pen.limb(color, spine, widths, 0.014);
  running(pen, distinct(color, [pen.look.pale, pen.look.ink], 70), (c) => {
    sampleLimb(spine, [1], 3).forEach(([px, py], i) => (i ? c.lineTo(px, py) : c.moveTo(px, py)));
  }, 0.032);
  pen.ball(color, ...polar(r * 0.3, from + way * 5.8, x, y), 0.115);
}

const rosette = (x: number, y: number, r: number, count: number, deepness: number, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i <= count * 10; i++) c.lineTo(...polar(r * (1 - deepness + deepness * Math.abs(Math.sin((i / 10) * Math.PI))), (i / (count * 10)) * TAU + turn, x, y));
  c.closePath();
};

const starOf = (x: number, y: number, r: number, count: number, deepness: number) => poly(Array.from({ length: count * 2 }, (_, i) => polar(i % 2 ? r * deepness : r, (i / (count * 2)) * TAU - Math.PI / 2, x, y)));

const leafOf = (x: number, y: number, a: number, r: number) => (c: Ctx) => {
  c.moveTo(x, y);
  c.quadraticCurveTo(...polar(r * 0.66, a + 0.8, x, y), ...polar(r, a, x, y));
  c.quadraticCurveTo(...polar(r * 0.66, a - 0.8, x, y), x, y);
};

/** An arch: round with bows, or drawn to a point */
const archOf = (half: number, foot: number, top: number, pointed: boolean) => (c: Ctx) => {
  const spring = top + half * 1.06;
  c.moveTo(-half, foot);
  c.lineTo(-half, spring);
  if (pointed) {
    c.bezierCurveTo(-half, spring - half * 0.66, -half * 0.36, top + half * 0.4, 0, top);
    c.bezierCurveTo(half * 0.36, top + half * 0.4, half, spring - half * 0.66, half, spring);
  } else for (let i = 0; i < 5; i++) {
    const a = Math.PI + ((i + 0.5) / 5) * Math.PI;
    const [px, py] = polar(half * 0.9, a, 0, spring);
    c.arc(px, py, half * 0.32, a - 1.35, a + 1.35);
  }
  c.lineTo(half, spring);
  c.lineTo(half, foot);
  c.closePath();
};

const [HALF, HIGH] = [2.75, 5.7];

type Motif = 'star' | 'moon' | 'bird' | 'vine';

/** A wall of the tent, lying flat. Its middle is the origin. */
function panel(pen: Pen, things: Things, cloth: Cloth, motif: Motif, level: number, pointed: boolean, open = false) {
  const { base, arch, inner, one, two, three } = cloth;
  const [top, foot] = [-HIGH / 2, HIGH / 2];
  pen.box(base, -HALF, top, HALF * 2, HIGH, 0.06);
  for (const s of [-1, 1]) pen.line(deep(pen.look, base, 0.12), 0.05, [s * HALF * 0.4, top + 0.1], [s * HALF * 0.38, foot - 0.1]);
  // Both halves are the same, but on an open panel one of them is only drawn
  const each = (draw: (p: Pen, hand: Hand) => void) => {
    pen.at(0, 0, 1, (p) => draw(p, {}));
    pen.at(0, 0, 1, (p) => draw(p, open ? { chalk: things.chalk } : {}), 0, true);
  };
  const middle = (draw: (p: Pen, hand: Hand) => void) => {
    if (!open) return draw(pen, {});
    pen.clip((c) => c.rect(-9, -9, 9, 18), () => draw(pen, {}));
    pen.clip((c) => c.rect(0, -9, 9, 18), () => draw(pen, { chalk: things.chalk }));
  };
  // Hem of triangles
  each((p, hand) => {
    const n = 6;
    for (let i = 0; i < n; i++) {
      const y = top + 0.28 + (i / n) * (HIGH - 0.5);
      const h = (HIGH - 0.5) / n;
      patch(p, i % 2 ? one : two, poly([[-HALF + 0.1, y], [-HALF + 0.52, y + h / 2], [-HALF + 0.1, y + h * 0.96]]), hand);
    }
  });
  middle((p, hand) => patch(p, arch, archOf(2.02, foot - 0.2, top + 0.24, pointed), hand));
  middle((p, hand) => patch(p, inner, archOf(1.66, foot - 0.2, top + 0.72, pointed), hand));
  each((p, hand) => {
    patch(p, three, leafOf(-2.0, top + 0.5, 0.5, 0.62), hand, true);
    if (level > 0.3) patch(p, two, rosette(-1.98, top + 0.5, 0.27, 7, 0.3), hand, true);
  });
  if (motif === 'star') {
    each((p, hand) => {
      curl(p, two, [-0.2, foot - 0.4], -0.98, foot - 1.1, 0.56, 1.2, 1, hand);
      if (level > 0.25) curl(p, three, [-0.36, foot - 1.6], -1.0, foot - 2.2, 0.41, 1.0, 1, hand);
      if (level > 0.5) patch(p, one, leafOf(-0.4, foot - 0.5, -2.1, 0.7), hand, true);
      if (level > 0.65) patch(p, three, leafOf(-1.4, foot - 0.34, -1.0, 0.44), hand, true);
    });
    middle((p, hand) => {
      patch(p, one, rosette(0, -0.5, 1.12, 8, 0.2), hand);
      patch(p, two, starOf(0, -0.5, 0.92, 8, 0.62), hand);
      patch(p, three, rosette(0, -0.5, 0.42, 6, 0.3), hand, true);
    });
  } else if (motif === 'moon') {
    each((p, hand) => {
      curl(p, three, [-0.1, foot - 0.36], -0.92, foot - 0.96, 0.54, 1.2, 1, hand);
      if (level > 0.45) patch(p, two, leafOf(-0.12, foot - 0.62, -1.9, 0.62), hand, true);
    });
    // Only leaves beside the moon, never a star
    each((p, hand) => {
      if (level > 0.3) patch(p, two, leafOf(-1.3, 1.25, -1.2, 0.6), hand, true);
    });
  } else if (motif === 'bird') {
    each((p, hand) => {
      curl(p, two, [-0.1, foot - 0.36], -0.9, foot - 1.0, 0.51, 1.2, 1, hand);
      if (level > 0.3) curl(p, one, [-0.08, top + 2.0], -0.72, top + 1.76, 0.37, 0.6, -1, hand);
      if (level > 0.6) patch(p, three, leafOf(-1.36, foot - 1.7, -1.4, 0.56), hand, true);
    });
  } else {
    middle((p, hand) => patch(p, one, poly([[-0.12, foot - 0.3], [-0.08, -1.2], [0, -1.7], [0.08, -1.2], [0.12, foot - 0.3]]), hand));
    each((p, hand) => {
      curl(p, one, [-0.04, foot - 0.6], -0.86, foot - 1.3, 0.59, 1.2, 1, hand);
      curl(p, two, [-0.04, 0.6], -0.84, 0.1, 0.51, 1.2, 1, hand);
      if (level > 0.3) curl(p, three, [-0.04, -0.7], -0.64, -1.0, 0.37, 1.2, 1, hand);
      if (level > 0.5) for (const [x, y, a] of [[-0.1, 1.0, -2.5], [-0.1, -0.2, -2.4]]) patch(p, three, leafOf(x, y, a, 0.52), hand, true);
      if (level > 0.7) patch(p, two, rosette(-1.3, foot - 0.5, 0.2, 5, 0.34), hand, true);
    });
    middle((p, hand) => {
      patch(p, two, rosette(0, -1.6, 0.44, 7, 0.3), hand, true);
      patch(p, one, rosette(0, -1.6, 0.2, 5, 0.2), hand, true);
    });
  }
}

// ── Tools ─────────

function shears(pen: Pen, things: Things, x: number, y: number, turn: number) {
  pen.at(x, y, 1, (p) => {
    for (const s of [-1, 1]) {
      p.stroke(deep(p.look, things.red, 0.5), 0.13, (c) => c.ellipse(s * 0.17, 0.34, 0.13, 0.18, s * 0.3, 0, TAU));
      p.stroke(things.red, 0.09, (c) => c.ellipse(s * 0.17, 0.34, 0.13, 0.18, s * 0.3, 0, TAU));
      p.poly(lerpColor(things.white, things.coal, 0.24), [[s * 0.1, 0.18], [s * -0.18, -0.62], [s * -0.05, -0.12]]);
    }
    p.disc(things.coal, 0, 0.0, 0.035);
  }, turn);
}

function spool(pen: Pen, things: Things, x: number, y: number, color: string) {
  pen.at(x, y, 1, (p) => {
    p.box(color, -0.15, -0.36, 0.3, 0.3, 0.02);
    for (const k of [0, 1, 2]) p.line(deep(p.look, color, 0.3), 0.024, [-0.14, -0.28 + k * 0.08], [0.14, -0.31 + k * 0.08]);
    for (const k of [-0.42, -0.07]) p.box(things.wood, -0.2, k, 0.4, 0.09, 0.03);
  });
}

const needle = (things: Things, thread: string) => (hand: Pen) => {
  hand.line(thread, 0.018, [0.05, -0.05], [0.0, 0.05], [-0.04, 0.12]);
  hand.line(lerpColor(things.white, things.coal, 0.3), 0.02, [-0.01, 0.03], [0.09, -0.1]);
};

/** A stitcher at work, sitting on the cloth */
interface Seat {
  x: number;
  y: number;
  way: 1 | -1;
  pose: Pose;
}

const SEW: Pose = { hip: [0, -0.06], neck: [0.02, -0.4], hands: [[0.2, -0.24], [0.26, -0.34]], feet: [[0.36, 0], [0.24, 0.03]], nod: 0.2 };
const KNEEL: Pose = { hip: [-0.08, -0.2], neck: [0.06, -0.5], hands: [[0.26, -0.12], [0.32, -0.2]], feet: [[-0.22, -0.02], [-0.27, 0]], nod: 0.24 };

interface Scene {
  motif: Motif;
  open?: boolean;
  seats: readonly Seat[];
  more?: (pen: Pen, things: Things, cloth: Cloth, wears: readonly Wear[]) => void;
}

const PERSON = 1.95;

const SCENES: readonly Scene[] = [
  {
    motif: 'star',
    seats: [{ x: -1.9, y: 2.1, way: 1, pose: SEW }, { x: 2.1, y: 0.5, way: -1, pose: { ...KNEEL, mood: 'open' } }],
    more: (pen, things) => shears(pen, things, 0.6, 2.36, 1.1),
  },
  {
    // He tries to sit on the moon
    motif: 'moon',
    seats: [{ x: 1.95, y: 2.2, way: -1, pose: { ...SEW, mood: 'laugh', nod: -0.1 } }],
    more: (pen, things, cloth, wears) => {
      const moon = (c: Ctx) => {
        c.arc(0.05, -0.62, 1.14, -0.5, Math.PI + 0.2);
        c.bezierCurveTo(-0.7, -0.1, 0.62, 0.0, 1.06, -1.16);
        c.closePath();
      };
      patch(pen, cloth.two, moon);
      const line = distinct(cloth.two, [pen.look.ink, pen.look.pale], 110);
      for (const s of [-1, 1]) pen.arc(line, 0.05, 0.02 + s * 0.24, 0.06, 0.1, 0.2, Math.PI - 0.2);
      pen.arc(line, 0.05, 0.02, 0.2, 0.13, 0.3, Math.PI - 0.3);
      pen.at(0.02, -0.34, 1.75, (p) => drawPerson(p, { ...wears[2], child: true, legs: 'shorts' }, { hip: [0, -0.06], neck: [-0.03, -0.4], hands: [[-0.2, -0.62], [0.24, -0.6]], feet: [[0.28, 0.1], [0.18, 0.16]], arms: [1, -1], mood: 'laugh' }));
      spool(pen, things, -1.9, 2.4, cloth.one);
    },
  },
  {
    // Sewn in by mistake, and he sings on
    motif: 'bird',
    seats: [{ x: -2.0, y: 1.9, way: 1, pose: { ...KNEEL, hands: [[0.2, -0.62], [0.24, -0.6]], nod: 0, mood: 'open' } }],
    more: (pen, things, cloth) => {
      const color = distinct(cloth.inner, [things.gold, things.red, things.white, things.blue], 110);
      pen.at(0.1, 0.0, 1.55, (p) => {
        const wing = distinct(color, [things.red, things.blue, things.white], 90);
        for (const k of [0, 1, 2]) p.limb(k % 2 ? color : wing, [[-0.4, 0.1], [-0.8, 0.2 + k * 0.16]], [0.09, 0.07]);
        for (const x of [0.0, 0.16]) p.curve(things.coal, 0.045, [[x, 0.4], [x + 0.02, 0.62], [x + 0.12, 0.66]]);
        p.blob(color, [[-0.5, 0.1], [-0.2, -0.26], [0.2, -0.4], [0.42, -0.1], [0.3, 0.32], [-0.1, 0.42]]);
        p.ball(color, 0.34, -0.5, 0.29);
        p.poly(things.coral, [[0.56, -0.62], [0.96, -0.8], [0.62, -0.5]]);
        p.poly(things.coral, [[0.58, -0.48], [0.92, -0.34], [0.54, -0.36]]);
        p.disc(p.look.ink, 0.42, -0.58, 0.045);
        for (const k of [0, 1, 2]) p.limb(wing, [[0.24 - k * 0.05, -0.74], [0.18 - k * 0.12, -0.98 + k * 0.05]], [0.05, 0.03]);
        // The strip that holds him
        p.at(0, 0.06, 1, (q) => patch(q, cloth.arch, poly([[-0.7, 0.16], [0.5, -0.26], [0.62, 0.02], [-0.58, 0.44]])));
      });
      for (const [x, y] of [[1.42, -1.7], [0.9, -2.1]]) {
        const note = distinct(cloth.inner, [things.white, things.coal, things.gold], 110);
        pen.disc(note, x, y, 0.13, 0.1, -0.3);
        pen.line(note, 0.05, [x + 0.11, y - 0.02], [x + 0.11, y - 0.5], [x + 0.32, y - 0.4]);
      }
      shears(pen, things, 1.7, 2.3, -0.7);
    },
  },
  {
    // One half is sewn, the other one is still chalk
    motif: 'vine',
    open: true,
    seats: [{ x: 1.7, y: 2.2, way: -1, pose: { ...KNEEL, mood: 'puff' } }, { x: -2.1, y: 1.0, way: 1, pose: SEW }],
    more: (pen, things, cloth) => {
      pen.limb(things.chalk, [[1.0, 1.7], [1.16, 1.84]], [0.05, 0.05]);
      for (const [x, y, a, color] of [[2.0, -1.6, 0.4, cloth.one], [2.2, -0.9, 2.2, cloth.three], [1.5, -2.2, 1.2, cloth.two]] as const) patch(pen, color, leafOf(x, y, a, 0.6), {}, true);
      shears(pen, things, 0.5, 2.34, 1.9);
    },
  },
  {
    motif: 'vine',
    seats: [{ x: 2.0, y: 2.0, way: -1, pose: SEW }, { x: -2.1, y: -0.3, way: 1, pose: { ...KNEEL, mood: 'laugh' } }],
    more: (pen, things, cloth) => spool(pen, things, -0.5, 2.6, cloth.two),
  },
];

/** A finished wall is up already, and there is tea in its shade */
function awning(pen: Pen, things: Things, cloth: Cloth, wears: readonly Wear[], level: number, there: boolean) {
  pen.disc(things.shade, 0.2, 2.0, 2.9, 0.9);
  for (const s of [-1, 1]) {
    pen.line(things.white, 0.045, [s * 2.5, -2.4], [s * 3.0, 2.3]);
    pen.limb(things.wood, [[s * 2.46, -2.7], [s * 2.42, 2.3]], [0.09, 0.09]);
    pen.ball(things.gold, s * 2.46, -2.78, 0.16);
  }
  pen.box(cloth.arch, -1.5, 1.5, 3, 0.9, 0.3);
  running(pen, distinct(cloth.arch, [pen.look.pale, pen.look.ink], 70), (c) => c.roundRect(-1.36, 1.62, 2.72, 0.66, 0.24));
  const wall = (c: Ctx) => {
    c.moveTo(-2.5, -2.6);
    c.quadraticCurveTo(0, -2.2, 2.5, -2.6);
    c.lineTo(2.44, 0.1);
    for (let i = 0; i < 6; i++) {
      const x = 2.44 - i * 0.813;
      c.quadraticCurveTo(x - 0.4, 0.86, x - 0.813, 0.1);
    }
    c.closePath();
  };
  pen.form(cloth.base, wall);
  pen.clip(wall, () => {
    for (let i = 0; i < 6; i++) if (i % 2) pen.facet(cloth.arch, [-2.44 + i * 0.813, 0.1], [-1.627 + i * 0.813, 0.1], [-1.627 + i * 0.813, 1], [-2.44 + i * 0.813, 1]);
    pen.line(cloth.two, 0.16, [-2.6, 0.06], [2.6, 0.06]);
  });
  for (const x of [-1.62, 0, 1.62]) pen.at(x, 0, 1, (p) => {
    patch(p, x ? cloth.arch : cloth.inner, archOf(0.68, -0.08, -2.18, false));
    if (x === 0) {
      patch(p, cloth.two, starOf(0, -1.1, 0.5, 8, 0.6));
      patch(p, cloth.one, rosette(0, -1.1, 0.22, 6, 0.3), {}, true);
    } else {
      patch(p, cloth.two, rosette(0, -1.4, 0.32, 6, 0.3), {}, true);
      if (level > 0.4) for (const s of [-1, 1]) patch(p, cloth.three, leafOf(0, -0.3, -Math.PI / 2 + s * 0.7, 0.62), {}, true);
    }
  });
  if (!there) return;
  pen.at(-0.84, 2.02, PERSON, (p) => drawPerson(p, wears[0], { ...STANCES.lounge, mood: 'shut' }));
  pen.at(1.1, 2.06, PERSON, (p) => drawPerson(p, wears[1], { ...STANCES.floor, mood: 'laugh', hands: [[0.14, -0.2], [0.2, -0.42]] }, { held: [null, (hand) => hand.box(things.white, -0.03, -0.07, 0.08, 0.09, 0.02)] }), 0, true);
  pen.at(0.14, 2.24, 1, (p) => {
    p.ball(things.gold, 0, -0.2, 0.2, 0.17);
    p.limb(things.gold, [[0.14, -0.2], [0.34, -0.34]], [0.05, 0.03]);
    p.ball(things.gold, 0, -0.4, 0.05);
  });
}

// scheme-mode: semantic — bg tints the ground, foregrounds for cloth, thread and clothes
export const tentPanelStitchers: PatternGenerator = {
  name: 'tent-panel-stitchers',
  displayName: 'Tent Panel Stitchers',
  description:
    'Stitchers sew the walls of a festival tent from cut arches, stars and curls. One thread leads from hand to hand, a boy sits on the moon, a bird has been sewn in by mistake and sings on, and a finished wall already gives shade.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const panelSize = getParam(options, paramDefs, 'panelSize');
    const applique = getParam(options, paramDefs, 'applique');
    const stitchers = getParam(options, paramDefs, 'stitchers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.088, 16) * panelSize;
    const [slideX, slideY, flip, sceneRoll, clothRoll, groundRoll, tiltRoll] = rolls(forkRand(rand), 7);
    const place = forkPlaces(rand);

    const day = (hue: number, level: number, after: number) => near(look, hue, night ? after : level);
    const tone = (level: number) => toned(look, look.brights[0], level);
    const things: Things = {
      white: toned(look, pale, night ? 0.92 : 0.99),
      red: single ? tone(night ? 0.6 : 0.36) : day(6, 0.5, 0.56),
      blue: single ? tone(night ? 0.34 : 0.2) : day(212, 0.34, 0.46),
      gold: single ? tone(night ? 0.86 : 0.74) : day(45, 0.78, 0.76),
      green: single ? tone(night ? 0.46 : 0.5) : day(150, 0.44, 0.5),
      plum: single ? tone(night ? 0.26 : 0.28) : day(305, 0.38, 0.48),
      coral: single ? tone(0.7) : lerpColor(day(14, 0.66, 0.68), pale, 0.08),
      coal: toned(look, ink, night ? 0.06 : 0.08),
      wood: day(28, 0.44, 0.48),
      ground: '',
      shade: '',
      chalk: '',
    };
    things.ground = single ? toned(look, bg, night ? 0.16 : 0.84) : lerpColor(day(pick([42, 120, 30], groundRoll), 0.8, 0.22), night ? ink : pale, 0.24);
    things.shade = deep(look, things.ground, night ? 0.4 : 0.18);
    things.chalk = things.white;
    const { white, red, blue, gold, green, plum, coral } = things;
    const cloths: readonly Cloth[] = [
      { base: white, arch: red, inner: blue, one: green, two: gold, three: coral },
      { base: gold, arch: plum, inner: white, one: red, two: single ? red : blue, three: green },
      { base: blue, arch: gold, inner: red, one: white, two: single ? white : gold, three: coral },
      { base: coral, arch: blue, inner: gold, one: plum, two: red, three: single ? blue : green },
      { base: green, arch: white, inner: plum, one: gold, two: coral, three: white },
    ];
    const clothes = single ? [white, things.coal, gold] : [red, gold, blue, plum, white, green];

    ctx.fillStyle = things.ground;
    ctx.fillRect(0, 0, width, height);
    const [CELL, ROW] = [6.35, 6.6];
    const tilt = (0.05 + tiltRoll * 0.07) * -1;
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit * (flip < 0.5 ? 1 : -1), unit);
    const root = new Pen(ctx, look, unit, 0.022);
    const [cos, sin] = [Math.cos(tilt), Math.sin(tilt)];
    const count = SCENES.length + 1;
    const at = (col: number, row: number): Dot => {
      const [u, v] = [(col + slideX + wrap(row, 2) * 0.5) * CELL, (row + slideY) * ROW];
      return [u * cos - v * sin, u * sin + v * cos];
    };
    const sceneOf = (col: number, row: number) => wrap(col + row * 2 + Math.floor(sceneRoll * count), count);
    const cells: { col: number; row: number; x: number; y: number; kind: number }[] = [];
    const [reachRow, reachCol] = [Math.ceil((halfY + halfX * Math.abs(sin)) / ROW) + 2, Math.ceil((halfX + halfY * Math.abs(sin)) / CELL) + 2];
    for (let row = -reachRow; row <= reachRow; row++) for (let col = -reachCol; col <= reachCol; col++) {
      const [x, y] = at(col, row);
      if (Math.abs(x) > halfX + CELL * 0.75 || Math.abs(y) > halfY + ROW * 0.75) continue;
      cells.push({ col, row, x, y, kind: sceneOf(col, row) });
    }
    const wobble = (col: number, row: number) => rolls(place(col, row + 700), 2);
    // Tufts of grass between the walls
    for (const { col, row, x, y } of cells) {
      const [a, b] = wobble(col, row);
      for (const [dx, dy] of [[CELL * 0.5, (a - 0.5) * ROW * 0.8], [(b - 0.5) * CELL, ROW * 0.5]]) for (const k of [-0.1, 0, 0.1]) root.line(things.shade, 0.045, [x + dx + k * 0.6, y + dy + 0.08], [x + dx + k * 1.6, y + dy - 0.14]);
    }
    const people = (kind: number): readonly Seat[] => (kind < SCENES.length ? SCENES[kind].seats : []);
    // Flat walls first, everybody else upon them
    const lives = cells.map((cell) => {
      const own = place(cell.col, cell.row);
      const [turn, form, cut, ...crowd] = rolls(own, 7);
      const cloth = cloths[wrap(cell.col * 2 + cell.row + Math.floor(clothRoll * 5), cloths.length)];
      const wears = [0, 1, 2].map((i) => {
        const wear = wearOf(look, forkRand(own), i < 2 ? things.ground : cloth.inner, clothes);
        const hat = pick(['none', 'none', 'straw', 'scarf', 'cap', 'veil', 'turban'] as const, crowd[i]);
        return { ...wear, hat: i === 2 ? 'none' as const : hat };
      });
      return { ...cell, turn: tilt + (turn - 0.5) * 0.09, pointed: form < 0.5, cut, crowd, cloth, wears };
    });
    for (const { x, y, kind, turn, pointed, cloth } of lives) {
      if (kind >= SCENES.length) continue;
      root.at(x + 0.09, y + 0.14, 1, (p) => p.flat(things.shade, -HALF, -HIGH / 2, HALF * 2, HIGH, 0.06), turn);
      const { motif, open } = SCENES[kind];
      // On a pale wall the chalk is blue
      const own = { ...things, chalk: distinct(cloth.base, [things.white, things.blue, things.coal], 110) };
      root.at(x, y, 1, (p) => panel(p, own, cloth, motif, applique, pointed, open), turn);
    }
    // One thread leads from hand to hand along each row
    const seatAt = (cell: (typeof cells)[number], i: number): Dot => {
      const { x, y, way, pose } = people(cell.kind)[i];
      const [hx, hy] = pose.hands[1];
      return [cell.x + x + way * hx * PERSON, cell.y + y + hy * PERSON];
    };
    for (let row = -reachRow; row <= reachRow; row++) {
      const dots = cells.filter((cell) => cell.row === row).flatMap((cell) => {
        const seats = people(cell.kind).map((_, i) => seatAt(cell, i)).sort((a, b) => a[0] - b[0]);
        return seats.length > 0 ? seats : [[cell.x - 1.2, cell.y + 2.7], [cell.x + 1.4, cell.y + 2.66]] as Dot[];
      });
      for (let i = 1; i < dots.length; i++) {
        const [[ax, ay], [bx, by]] = [dots[i - 1], dots[i]];
        const drop = Math.max(ay, by) + 0.7;
        root.stroke(deep(look, things.red, 0.5), 0.085, (c) => {
          c.moveTo(ax, ay);
          c.bezierCurveTo(mix(ax, bx, 0.25), drop, mix(ax, bx, 0.7), drop, bx, by);
        });
        root.stroke(things.red, 0.055, (c) => {
          c.moveTo(ax, ay);
          c.bezierCurveTo(mix(ax, bx, 0.25), drop, mix(ax, bx, 0.7), drop, bx, by);
        });
      }
    }
    for (const { x, y, kind, turn, cloth, wears, crowd } of lives) root.at(x, y, 1, (p) => {
      if (kind >= SCENES.length) {
        awning(p, things, cloth, wears, applique, crowd[3] < 0.2 + stitchers * 0.85);
        return;
      }
      p.at(0, 0, 1, (q) => SCENES[kind].more?.(q, things, cloth, wears), turn);
      SCENES[kind].seats.forEach(({ x: sx, y: sy, way, pose }, i) => {
        if (crowd[i] > (i ? 0 : 0.3) + stitchers * 0.95) return;
        p.disc(withAlpha(ink, 0.22), sx + way * 0.2, sy + 0.04, 0.8, 0.2);
        p.at(sx, sy, PERSON, (q) => drawPerson(q, wears[i], pose, { held: [null, needle(things, things.red)] }), 0, way < 0);
      });
    });
    ctx.restore();
  },
};
