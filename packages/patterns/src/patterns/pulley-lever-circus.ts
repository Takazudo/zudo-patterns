import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'machineSize', label: 'Machine Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'forces', label: 'Forces (at rest to full swing)', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'artists', label: 'Artists', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85 },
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

const RIM = 0.009;

interface Show {
  a: string;
  b: string;
  c: string;
  gold: string;
  wood: string;
  metal: string;
  rope: string;
  wear: readonly Wear[];
  /** 0 at rest, 1 in full swing */
  force: number;
}

// ── Animals, about one unit tall, looking to the right, on y = 0 ─────────

const PEN = 0.022;
const eye = (pen: Pen, x: number, y: number, r = 0.025) => pen.disc(pen.look.ink, x, y, r, r * 1.25);

function elephant(pen: Pen, hide: string, cloth: string, trim: string, trunkUp = true) {
  const { look } = pen;
  const dark = deep(look, hide, 0.24);
  pen.limb(hide, [[-0.5, -0.62], [-0.62, -0.5], [-0.6, -0.34]], [0.022, 0.018, 0.024], PEN);
  for (const [x, color] of [[-0.2, dark], [0.26, dark], [-0.36, hide], [0.12, hide]] as const) {
    pen.box(color, x - 0.09, -0.42, 0.18, 0.42, 0.05, PEN);
    for (const dx of [-0.05, 0, 0.05]) pen.arc(look.pale, 0.014, x + dx, -0.005, 0.02, Math.PI, TAU);
  }
  pen.blob(hide, [[-0.54, -0.5], [-0.42, -0.84], [-0.05, -0.92], [0.26, -0.8], [0.3, -0.42], [0, -0.3], [-0.42, -0.3]], PEN);
  pen.blob(cloth, [[-0.3, -0.89], [0.08, -0.92], [0.1, -0.56], [-0.1, -0.5], [-0.32, -0.55]], PEN);
  for (const [x, y] of [[-0.28, -0.56], [-0.19, -0.525], [-0.1, -0.505], [0, -0.525], [0.09, -0.565]] as const) pen.disc(trim, x, y, 0.028);
  pen.limb(hide, trunkUp ? [[0.5, -0.66], [0.72, -0.5], [0.84, -0.7], [0.78, -0.92]] : [[0.5, -0.66], [0.66, -0.44], [0.66, -0.22], [0.76, -0.1]], [0.12, 0.08, 0.06, 0.045], PEN);
  pen.ball(hide, 0.42, -0.76, 0.23, 0.22, 0, PEN);
  pen.blob(look.pale, [[0.5, -0.6], [0.6, -0.54], [0.7, -0.6], [0.58, -0.47], [0.47, -0.52]], PEN * 0.6);
  pen.blob(dark, [[0.32, -0.92], [0.12, -0.96], [0.04, -0.72], [0.16, -0.52], [0.32, -0.62]], PEN);
  eye(pen, 0.52, -0.79);
  pen.poly(cloth, [[0.34, -0.97], [0.54, -0.93], [0.44, -1.13]], PEN);
  pen.ball(trim, 0.44, -1.13, 0.035, 0.035, 0, PEN * 0.6);
}

/** Stands upright. The paws are where `hands` says. */
function mouse(pen: Pen, fur: string, cloth: string, hands: readonly [Dot, Dot] = [[0.3, -0.6], [0.34, -0.5]], lean = 0) {
  const { look } = pen;
  const rosy = lerpColor(fur, look.single ? look.pale : near(look, 0, 0.7), 0.55);
  pen.curve(rosy, 0.04, [[-0.2, -0.12], [-0.5, -0.05], [-0.62, -0.24], [-0.8, -0.16]]);
  for (const x of [-0.12, 0.12]) pen.ball(rosy, x + 0.04, -0.03, 0.12, 0.045, 0, PEN);
  pen.at(0, -0.1, 1, (p) => {
    p.blob(cloth, [[-0.24, 0.06], [-0.2, -0.3], [0, -0.44], [0.2, -0.28], [0.24, 0.06]], PEN);
    for (const x of [-0.18, 0.08]) {
      p.ball(fur, x, -0.88, 0.17, 0.18, 0, PEN);
      p.disc(rosy, x, -0.87, 0.1, 0.11);
    }
    p.blob(fur, [[-0.24, -0.56], [-0.14, -0.78], [0.1, -0.78], [0.42, -0.54], [0.1, -0.38], [-0.14, -0.4]], PEN);
    p.disc(look.ink, 0.41, -0.55, 0.045);
    eye(p, 0.14, -0.62, 0.032);
    for (const dy of [-0.03, 0.05]) p.line(look.ink, 0.01, [0.3, -0.5], [0.42, -0.46 + dy]);
  }, lean);
  for (const hand of hands) pen.limb(fur, [[0.06 + lean * 0.3, -0.42], hand], [0.05, 0.04], PEN);
}

function bear(pen: Pen, fur: string, cloth: string) {
  const { look } = pen;
  const muzzle = lerpColor(fur, look.pale, 0.5);
  for (const x of [-0.16, 0.16]) pen.limb(fur, [[x, -0.3], [x * 1.5, -0.1], [x * 1.6 + 0.08, -0.05]], [0.13, 0.1, 0.07], PEN);
  pen.blob(fur, [[-0.32, -0.12], [-0.3, -0.52], [0, -0.68], [0.3, -0.52], [0.32, -0.12], [0, -0.02]], PEN);
  pen.disc(muzzle, 0, -0.3, 0.19, 0.2);
  for (const side of [-1, 1]) {
    pen.limb(fur, [[side * 0.25, -0.5], [side * 0.36, -0.36], [side * 0.26, -0.24]], [0.09, 0.075, 0.07], PEN);
    pen.ball(fur, side * 0.17, -0.98, 0.08, 0.08, 0, PEN);
  }
  pen.ball(fur, 0, -0.8, 0.25, 0.21, 0, PEN);
  pen.disc(muzzle, 0, -0.73, 0.12, 0.09);
  pen.disc(look.ink, 0, -0.77, 0.045, 0.032);
  pen.arc(look.ink, 0.016, 0, -0.74, 0.05, 0.4, Math.PI - 0.4);
  for (const side of [-1, 1]) eye(pen, side * 0.1, -0.84, 0.024);
  for (let i = -2; i <= 2; i++) pen.disc(cloth, i * 0.08, -0.6 + Math.abs(i) * -0.012, 0.06, 0.05);
}

function dog(pen: Pen, fur: string, cloth: string, run = 1) {
  const { look } = pen;
  const dark = deep(look, fur, 0.4);
  pen.limb(fur, [[-0.36, -0.48], [-0.5, -0.62], [-0.48, -0.74]], [0.045, 0.036, 0.02], PEN);
  for (const [x, dx, color] of [[-0.24, 0.22, dark], [0.2, -0.2, dark], [-0.3, -0.2, fur], [0.26, 0.24, fur]] as const) pen.limb(color, [[x, -0.34], [x + dx * run * 0.6, -0.18], [x + dx * run, -0.03]], [0.07, 0.05, 0.045], PEN);
  pen.blob(fur, [[-0.42, -0.44], [-0.2, -0.56], [0.24, -0.6], [0.38, -0.42], [0.14, -0.26], [-0.34, -0.28]], PEN);
  pen.ball(fur, 0.42, -0.72, 0.19, 0.17, 0, PEN);
  pen.ball(lerpColor(fur, look.pale, 0.5), 0.56, -0.67, 0.12, 0.085, 0, PEN);
  pen.disc(look.ink, 0.66, -0.71, 0.04, 0.032);
  pen.blob(dark, [[0.34, -0.86], [0.2, -0.8], [0.18, -0.56], [0.3, -0.58]], PEN);
  eye(pen, 0.46, -0.77);
  pen.limb(cloth, [[0.26, -0.58], [0.34, -0.53], [0.46, -0.53]], [0.04, 0.045, 0.04], PEN);
}

function ape(pen: Pen, fur: string, cloth: string, trim: string) {
  const { look } = pen;
  const face = lerpColor(fur, look.pale, 0.55);
  for (const x of [0.06, 0.2]) pen.limb(fur, [[x - 0.06, -0.26], [x + 0.26, -0.3], [x + 0.3, -0.05]], [0.12, 0.09, 0.07], PEN);
  pen.blob(fur, [[-0.3, -0.12], [-0.34, -0.52], [-0.06, -0.74], [0.24, -0.54], [0.26, -0.16], [0, -0.06]], PEN);
  pen.blob(cloth, [[-0.3, -0.3], [-0.31, -0.54], [-0.06, -0.72], [0.22, -0.54], [0.24, -0.3], [0, -0.24]], PEN);
  for (const y of [-0.52, -0.4]) pen.disc(trim, 0.04, y, 0.028);
  for (const side of [-1, 1]) pen.ball(face, side * 0.22, -0.92, 0.07, 0.08, 0, PEN);
  pen.ball(fur, 0, -0.94, 0.22, 0.22, 0, PEN);
  pen.blob(face, [[-0.15, -0.98], [-0.06, -1.06], [0, -1.02], [0.06, -1.06], [0.15, -0.98], [0.17, -0.82], [0, -0.74], [-0.17, -0.82]], 0);
  for (const side of [-1, 1]) {
    pen.arc(look.ink, 0.018, side * 0.07, -0.97, 0.035, 0.2, Math.PI - 0.2);
    pen.disc(look.ink, side * 0.025, -0.885, 0.012);
  }
  pen.arc(look.ink, 0.018, 0, -0.87, 0.07, 0.4, Math.PI - 0.4);
  // Tea, with the little finger out
  pen.limb(cloth, [[-0.24, -0.54], [-0.36, -0.34], [-0.14, -0.3]], [0.085, 0.075, 0.06], PEN);
  pen.disc(look.pale, -0.04, -0.27, 0.13, 0.03);
  pen.limb(cloth, [[0.2, -0.56], [0.42, -0.5], [0.34, -0.72]], [0.085, 0.07, 0.06], PEN);
  pen.ball(fur, 0.33, -0.76, 0.055, 0.055, 0, PEN);
  pen.line(fur, 0.03, [0.36, -0.78], [0.44, -0.86]);
  pen.blob(look.pale, [[0.16, -0.86], [0.32, -0.86], [0.3, -0.74], [0.24, -0.71], [0.18, -0.74]], PEN * 0.7);
  for (const x of [0.2, 0.27]) pen.curve(look.pale, 0.014, [[x, -0.9], [x + 0.02, -0.95], [x - 0.01, -1], [x + 0.02, -1.05]]);
}

function pig(pen: Pen, skin: string, cloth: string) {
  const { look } = pen;
  const dark = deep(look, skin, 0.2);
  pen.curve(dark, 0.03, [[-0.42, -0.46], [-0.54, -0.52], [-0.5, -0.62], [-0.44, -0.55], [-0.56, -0.48]]);
  for (const [x, color] of [[-0.18, dark], [0.22, dark], [-0.28, skin], [0.12, skin]] as const) pen.box(color, x - 0.05, -0.26, 0.1, 0.26, 0.03, PEN);
  pen.ball(skin, -0.05, -0.44, 0.4, 0.27, 0, PEN);
  pen.blob(cloth, [[-0.24, -0.68], [0.08, -0.7], [0.1, -0.4], [-0.08, -0.34], [-0.26, -0.4]], PEN);
  pen.ball(skin, 0.36, -0.54, 0.2, 0.19, 0, PEN);
  for (const x of [0.24, 0.42]) pen.poly(dark, [[x - 0.07, -0.66], [x + 0.08, -0.68], [x + 0.03, -0.82]], PEN);
  pen.ball(dark, 0.52, -0.5, 0.075, 0.085, 0, PEN);
  for (const dy of [-0.025, 0.03]) pen.disc(look.ink, 0.54, -0.5 + dy, 0.014);
  eye(pen, 0.4, -0.6);
}

// ── Parts of machines ─────────

/** A grooved wheel. The rope runs in the groove, at the radius `r`. */
function pulley(pen: Pen, x: number, y: number, r: number, color: string, hub: string) {
  pen.ball(deep(pen.look, color, 0.3), x, y, r, r, 0, RIM);
  pen.disc(color, x, y, r * 0.78);
  pen.ball(hub, x, y, r * 0.28, r * 0.28, 0, RIM * 0.7);
}
const rope = (pen: Pen, color: string, trace: (c: Ctx) => void, wide = 0.012) => {
  pen.stroke(deep(pen.look, color, 0.72), wide + 0.012, trace);
  pen.stroke(color, wide, trace);
};
function cog(pen: Pen, x: number, y: number, r: number, teeth: number, turn: number, color: string, hub: string) {
  const shape = (c: Ctx) => {
    for (let i = 0; i < teeth; i++) for (const [k, far] of [[0, r * 0.9], [0.22, r * 1.06], [0.5, r * 1.06], [0.72, r * 0.9]] as const) c.lineTo(...polar(far, turn + ((i + k) / teeth) * TAU, x, y));
    c.closePath();
  };
  pen.form(color, shape);
  pen.stroke(deep(pen.look, color, 0.3), 0.012, (c) => c.arc(x, y, r * 0.72, 0, TAU));
  for (let i = 0; i < 5; i++) pen.disc(deep(pen.look, color, 0.4), ...polar(r * 0.48, turn + (i / 5) * TAU, x, y), r * 0.13);
  pen.ball(hub, x, y, r * 0.18, r * 0.18, 0, RIM);
}
/** Lines that show where something has just been */
const trail = (pen: Pen, color: string, points: readonly Dot[]) => {
  pen.ctx.setLineDash([0.035, 0.035]);
  pen.curve(color, 0.011, points);
  pen.ctx.setLineDash([]);
};
const person = (pen: Pen, x: number, y: number, size: number, wear: Wear, pose: Pose, extra: Extras = {}, turn = 0) => pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), turn, false, 0.02);
const clown = (wear: Wear, { a, b }: Show): Wear => ({ ...wear, style: 4, hair: a, hat: 'none', trim: b, cloth: 2 });
const redNose = (head: Pen) => head.disc(near(head.look, 5, 0.5), 0.5, 0.2, 0.24);

// ── Acts, in a box from -0.62 to 0.62 and one unit high ─────────

type Act = (pen: Pen, show: Show, line: string) => void;
const ACTS: readonly Act[] = [
  // Nine pulleys: a mouse lifts an elephant
  (pen, s) => {
    const { look } = pen;
    const lift = 0.06 + s.force * 0.2;
    for (const x of [-0.56, 0.56]) {
      pen.box(s.a, x - 0.022, -1.02, 0.044, 1.02, 0.01);
      for (let i = 0; i < 6; i++) pen.flat(look.pale, x - 0.02, -0.96 + i * 0.17, 0.04, 0.07);
    }
    pen.box(s.a, -0.62, -1.06, 1.24, 0.06, 0.015);
    const r = 0.042;
    const top = -0.93;
    const low = -0.6 - lift;
    const step = r * 2;
    const first = -0.42;
    // The rope starts on the beam, goes round every wheel, and ends with the mouse
    const upper = Array.from({ length: 5 }, (_, i) => first + step + i * step * 2);
    const lower = Array.from({ length: 4 }, (_, i) => first + step * 2 + i * step * 2);
    rope(pen, s.rope, (c) => {
      for (let i = 0; i < 4; i++) {
        c.moveTo(upper[i] + r, top);
        c.lineTo(lower[i] - r, low);
        c.arc(lower[i], low, r, Math.PI, 0, true);
        c.lineTo(upper[i + 1] - r, top);
        c.arc(upper[i + 1], top, r, Math.PI, TAU);
      }
      c.lineTo(upper[4] + r, -0.09);
    });
    rope(pen, s.rope, (c) => {
      c.moveTo(upper[0] - r, low + 0.05);
      c.lineTo(upper[0] - r, top);
      c.arc(upper[0], top, r, Math.PI, TAU);
    });
    for (const x of upper) pulley(pen, x, top, r * 0.94, s.b, s.gold);
    for (const x of lower) pulley(pen, x, low, r * 0.94, s.c, s.gold);
    pen.box(s.wood, first + step - r - 0.03, low + 0.035, step * 8 + 0.02, 0.035, 0.01);
    for (const x of [-0.32, 0.2]) pen.line(look.ink, 0.012, [x, low + 0.07], [x + (x < 0 ? 0.03 : -0.05), low + 0.18]);
    pen.at(-0.09, -lift + 0.0, 0.52, (p) => elephant(p, lerpColor(near(look, 215, 0.5), look.pale, 0.2), s.b, s.gold), 0, false, 0.02);
    pen.disc(deep(look, s.wood, 0.4), -0.09, 0, 0.28, 0.02);
    pen.at(0.47, 0, 0.2, (p) => mouse(p, lerpColor(look.pale, look.ink, 0.3), s.c, [[0.46, -1.12], [0.46, -0.72]], -0.1), 0, true, 0.03);
  },
  // The long lever throws a clown into his trousers
  (pen, s, line) => {
    const { look } = pen;
    const tip = 0.12 + s.force * 0.16;
    pen.poly(s.b, [[-0.2, 0], [0.0, 0], [-0.1, -0.17]]);
    pen.at(-0.1, -0.18, 1, (p) => {
      p.box(s.wood, -0.42, -0.02, 0.92, 0.04, 0.015);
      p.box(s.gold, 0.4, -0.045, 0.1, 0.03, 0.01);
    }, -tip);
    const [wx, wy] = [-0.1 - Math.cos(tip) * 0.34, -0.2 + Math.sin(tip) * 0.34];
    person(pen, wx, wy, 0.42, { ...s.wear[0], legs: 'shorts', sleeve: 0, build: 1.4, child: false }, { hip: [0, -0.44], neck: [0.02, -0.76], hands: [[-0.2, -0.98], [0.2, -0.98]], feet: [[-0.12, -0.02], [0.12, -0.02]], face: 0, mood: 'puff' });
    pen.line(look.ink, 0.018, [wx - 0.16, wy - 0.43], [wx + 0.16, wy - 0.43]);
    for (const side of [-1, 1]) pen.ball(look.ink, wx + side * 0.17, wy - 0.43, 0.055);
    // The way through the air, down into the trousers
    trail(pen, line, [[0.34, -0.36], [0.28, -0.72], [0.36, -0.94], [0.5, -0.86]]);
    for (const x of [0.4, 0.62]) pen.box(s.a, x - 0.012, -0.44, 0.024, 0.44, 0.006);
    pen.poly(s.c, [[0.42, -0.42], [0.6, -0.42], [0.61, -0.12], [0.53, -0.12], [0.51, -0.3], [0.49, -0.12], [0.41, -0.12]]);
    for (const [x, y] of [[0.45, -0.34], [0.56, -0.3], [0.46, -0.2], [0.57, -0.18]] as const) pen.disc(s.gold, x, y, 0.016);
    pen.disc(look.ink, 0.51, -0.42, 0.085, 0.016);
    const air = 0.54 + s.force * 0.12;
    person(pen, 0.5 - (1 - s.force) * 0.06, -air + 0.12, 0.36, { ...clown(s.wear[1], s), legs: 'bare' }, { hip: [0, -0.44], neck: [0, -0.74], hands: [[-0.26, -0.96], [0.26, -0.94]], feet: [[-0.1, -0.06], [0.1, -0.02]], face: 0, mood: 'laugh' }, { head: (h) => h.disc(near(h.look, 5, 0.5), 0, 0.22, 0.24) });
  },
  // Wheels turn a tightrope
  (pen, s) => {
    const { look } = pen;
    const r = 0.13;
    const y = -0.58;
    for (const x of [-0.42, 0.42]) {
      pen.poly(s.wood, [[x - 0.1, 0], [x - 0.05, 0], [x + 0.012, y], [x - 0.012, y]]);
      pen.poly(s.wood, [[x + 0.1, 0], [x + 0.05, 0], [x - 0.012, y], [x + 0.012, y]]);
    }
    rope(pen, s.rope, (c) => {
      c.arc(-0.42, y, r, Math.PI / 2, Math.PI * 1.5);
      c.arc(0.42, y, r, -Math.PI / 2, Math.PI / 2);
      c.closePath();
    }, 0.016);
    for (const [x, color] of [[-0.42, s.a], [0.42, s.b]] as const) {
      pen.ball(color, x, y, r * 0.9);
      for (let i = 0; i < 6; i++) pen.line(look.pale, 0.014, [x, y], polar(r * 0.72, i * 1.047 + s.force, x, y));
      pen.ball(s.gold, x, y, 0.03);
    }
    // The dog in the wheel drives the left axle by a belt
    const [dx, dy, dr] = [-0.06, -0.2, 0.19];
    rope(pen, s.c, (c) => {
      c.moveTo(-0.42 - 0.02, y + 0.04);
      c.lineTo(dx - 0.05, dy + 0.05);
      c.moveTo(-0.42 + 0.04, y - 0.02);
      c.lineTo(dx + 0.05, dy - 0.04);
    }, 0.01);
    pen.ball(lerpColor(s.gold, look.pale, 0.5), dx, dy, dr);
    pen.stroke(s.a, 0.03, (c) => c.arc(dx, dy, dr, 0, TAU));
    for (let i = 0; i < 12; i++) pen.disc(look.pale, ...polar(dr, (i / 12) * TAU + s.force, dx, dy), 0.01);
    pen.at(dx - 0.02, dy + 0.15, 0.27, (p) => dog(p, lerpColor(look.hairs[1], look.skins[1], 0.5), s.b, 0.4 + s.force), 0, false, 0.03);
    // Two walk against the rope and stay where they are
    const step = 0.08 + s.force * 0.1;
    person(pen, 0.16, y - r, 0.36, { ...s.wear[0], legs: 'skirt' }, { hip: [0, -0.48], neck: [0, -0.8], hands: [[-0.3, -0.76], [0.3, -0.76]], feet: [[-step, -0.03], [step, -0.03]], face: -1, mood: 'smile' }, { held: [null, (h) => {
      h.line(look.ink, 0.016, [0, 0.03], [0, -0.3]);
      h.form(s.a, (c) => { c.moveTo(-0.24, -0.28); c.quadraticCurveTo(0, -0.62, 0.24, -0.28); c.quadraticCurveTo(0, -0.36, -0.24, -0.28); }, 0.018);
    }] });
    person(pen, -0.18, y - r, 0.34, { ...s.wear[1], legs: 'trousers' }, { hip: [0, -0.48], neck: [-0.03, -0.8], hands: [[-0.36, -0.66], [0.36, -0.62]], feet: [[-step, -0.03], [step, -0.03]], face: -1, mood: 'open' });
    pen.line(s.wood, 0.012, [-0.42, y - r - 0.23], [0.06, y - r - 0.2]);
  },
  // A screw is a slide
  (pen, s) => {
    const { look } = pen;
    const turns = 3.2;
    const high = 0.87;
    const wide = 0.33;
    const at = (t: number): Dot => [Math.sin(t * turns * TAU) * wide * (0.62 + t * 0.38), -high + t * (high - 0.03)];
    const n = 120;
    const ribbon = (front: boolean) => {
      for (let i = 0; i < n; i++) {
        const mid = Math.cos(((i + 0.5) / n) * turns * TAU) > 0;
        if (mid !== front) continue;
        const [p, q] = [at(i / n), at((i + 1.15) / n)];
        const band = Math.floor(i / 7) % 2 ? s.a : look.pale;
        pen.facet(front ? band : deep(look, band, 0.34), p, q, [q[0], q[1] + 0.07], [p[0], p[1] + 0.07]);
        pen.line(deep(look, s.a, 0.7), 0.009, p, q);
        pen.line(deep(look, s.a, 0.7), 0.009, [p[0], p[1] + 0.07], [q[0], q[1] + 0.07]);
      }
    };
    ribbon(false);
    pen.poly(s.b, [[-0.1, -0.88], [0.1, -0.88], [0.14, 0], [-0.14, 0]]);
    for (const y of [-0.62, -0.36]) pen.ball(s.gold, 0, y, 0.035);
    ribbon(true);
    pen.box(s.gold, -0.17, -0.91, 0.34, 0.035, 0.01);
    pen.poly(s.c, [[-0.16, -0.98], [0.16, -0.98], [0, -1.12]]);
    for (const x of [-0.13, 0.13]) pen.line(s.wood, 0.014, [x, -0.98], [x, -0.9]);
    // They sit on the front of the turns
    for (const [k, t0] of [0.35, 0.665].entries()) {
      const t = t0 - (1 - s.force) * 0.05 * (k + 1);
      const [x, y] = at(t);
      person(pen, x, y + 0.02, 0.27, { ...s.wear[k], legs: 'trousers', child: k === 0 }, { hip: [0, -0.06], neck: [-0.08, -0.38], hands: [[-0.3, -0.62], [0.2, -0.66]], feet: [[0.36, 0.02], [0.4, 0.06]], face: 1, mood: 'laugh' });
    }
    person(pen, 0.0, -0.9, 0.2, s.wear[2], { hip: [0, -0.2], neck: [0, -0.4], hands: [[-0.16, -0.12], [0.16, -0.12]], feet: [[-0.04, 0], [0.04, 0]], face: 1, mood: 'open' });
    pen.at(0.5, 0, 0.36, (p) => pig(p, lerpColor(near(look, 5, 0.6), look.pale, 0.4), s.c), 0, true, 0.03);
  },
  // An ape who has understood it all
  (pen, s) => {
    const { look } = pen;
    const turn = s.force * 0.5;
    cog(pen, -0.36, -0.24, 0.22, 14, turn, s.a, s.gold);
    cog(pen, -0.06, -0.075, 0.12, 8, -turn * 1.8 + 0.2, s.b, s.gold);
    // The big wheel tips the pot by a rod, and the pot fills the next cup
    pen.line(s.metal, 0.024, polar(0.14, turn - 1.1, -0.36, -0.24), [-0.3, -0.72]);
    pen.box(s.wood, -0.56, -0.74, 0.44, 0.03, 0.01);
    pen.at(-0.2, -0.8, 0.105, (p) => {
      p.arc(deep(look, s.c, 0.3), 0.17, -0.95, 0, 0.42, Math.PI * 0.5, Math.PI * 1.5);
      p.limb(s.c, [[0.6, 0.2], [1.1, -0.1], [1.4, -0.6]], [0.26, 0.17, 0.12], 0.09);
      p.ball(s.c, 0, 0, 1, 0.8, 0, 0.09);
      p.ball(s.gold, 0, -0.9, 0.18, 0.18, 0, 0.09);
    }, 0.1 + s.force * 0.5);
    const tea = near(look, 26, 0.45);
    pen.curve(tea, 0.016, [[-0.05, -0.76], [0.0, -0.66], [0.02, -0.42]]);
    pen.poly(look.pale, [[-0.04, -0.42], [0.08, -0.42], [0.06, -0.33], [-0.02, -0.33]]);
    pen.box(s.wood, -0.08, -0.33, 0.2, 0.025, 0.008);
    pen.line(s.wood, 0.024, [0.02, -0.31], [0.02, -0.18]);
    // The armchair
    pen.blob(deep(look, s.c, 0.18), [[0.14, -0.02], [0.13, -0.5], [0.24, -0.64], [0.5, -0.62], [0.58, -0.46], [0.56, -0.02]]);
    pen.at(0.33, -0.12, 0.62, (p) => ape(p, deep(look, look.hairs[1], 0.25), s.b, s.gold), 0, false, 0.02);
    for (const x of [0.12, 0.5]) pen.box(s.c, x, -0.3, 0.11, 0.28, 0.05);
    pen.box(s.c, 0.18, -0.13, 0.36, 0.1, 0.04);
    for (const x of [0.16, 0.56]) pen.box(s.wood, x - 0.015, -0.03, 0.03, 0.03, 0);
  },
  // A slope carries half the weight
  (pen, s) => {
    const { look } = pen;
    const t = 0.25 + s.force * 0.3;
    const [x0, x1, high] = [-0.58, 0.4, 0.52];
    const angle = -Math.atan2(high, x1 - x0);
    pen.poly(s.b, [[x0, 0], [x1, -high], [x1 + 0.2, -high], [x1 + 0.2, 0]]);
    for (let i = 1; i < 6; i++) pen.facet(lerpColor(s.b, look.pale, 0.24), [mix(x0, x1, i / 6), 0], [mix(x0, x1, i / 6), -high * (i / 6)], [mix(x0, x1, (i + 0.5) / 6), -high * ((i + 0.5) / 6)], [mix(x0, x1, (i + 0.5) / 6), 0]);
    const [bx, by] = [mix(x0, x1, t), -high * t];
    pulley(pen, x1 + 0.03, -high - 0.24, 0.05, s.a, s.gold);
    pen.line(s.wood, 0.026, [x1 + 0.03, -high], [x1 + 0.03, -high - 0.2]);
    const r = 0.17;
    const centre: Dot = [bx + Math.sin(angle) * -r * -1, by - Math.cos(angle) * r];
    rope(pen, s.rope, (c) => {
      c.moveTo(centre[0], centre[1] - 0.02);
      c.lineTo(x1 + 0.0, -high - 0.285);
      c.arc(x1 + 0.03, -high - 0.24, 0.05, -Math.PI * 0.7, 0);
      c.lineTo(x1 + 0.09, -high - 0.16);
    });
    pen.ball(s.gold, ...centre, r);
    pen.at(...centre, 1, (p) => {
      p.stroke(s.a, 0.03, (c) => c.arc(0, 0, r * 0.66, 0, TAU));
      for (let i = 0; i < 5; i++) p.poly(look.pale, [polar(r * 0.44, i * 1.257 - 0.2), polar(r * 0.44, i * 1.257 + 0.2), polar(r * 0.12, i * 1.257)], 0);
    }, t * 5);
    person(pen, bx - 0.33, by + 0.17, 0.38, { ...s.wear[0], legs: 'trousers' }, { hip: [-0.1, -0.46], neck: [0.12, -0.72], hands: [[0.4, -0.86], [0.44, -0.72]], feet: [[-0.36, 0.13], [-0.06, -0.03]], face: 1, mood: 'puff', legs: [-1, -1] });
    person(pen, x1 + 0.13, -high, 0.36, { ...s.wear[1], legs: 'trousers' }, { hip: [0.14, -0.4], neck: [0.2, -0.72], hands: [[-0.08, -0.6], [-0.06, -0.5]], feet: [[-0.06, -0.03], [0.08, -0.03]], face: -1, mood: 'puff', legs: [1, 1] });
  },
  // A large wheel on a thin axle
  (pen, s) => {
    const { look } = pen;
    const lift = 0.1 + s.force * 0.26;
    for (const x of [-0.5, 0.5]) pen.poly(s.wood, [[x - 0.09, 0], [x + 0.09, 0], [x + 0.022, -0.76], [x - 0.022, -0.76]]);
    pen.box(s.metal, -0.54, -0.74, 1.08, 0.05, 0.02);
    for (let i = 0; i < 6; i++) pen.line(s.rope, 0.022, [0.1 + i * 0.026, -0.75], [0.112 + i * 0.026, -0.68]);
    rope(pen, s.rope, (c) => {
      c.moveTo(0.17, -0.69);
      c.lineTo(0.17, -0.42 - lift + 0.06);
    });
    pen.poly(s.c, [[-0.06, -lift], [0.4, -lift], [0.44, -lift - 0.05], [-0.1, -lift - 0.05]]);
    for (const x of [-0.07, 0.41]) pen.line(look.ink, 0.01, [x, -lift - 0.04], [0.17, -0.38 - lift]);
    pen.at(0.17, -lift - 0.04, 0.38, (p) => bear(p, lerpColor(look.hairs[1], look.skins[2], 0.3), s.b), 0, false, 0.026);
    const [cx, cy, r] = [-0.32, -0.715, 0.27];
    pen.stroke(deep(look, s.a, 0.6), 0.062, (c) => c.arc(cx, cy, r, 0, TAU));
    pen.stroke(s.a, 0.044, (c) => c.arc(cx, cy, r, 0, TAU));
    for (let i = 0; i < 8; i++) {
      pen.line(s.a, 0.02, [cx, cy], polar(r, i * 0.785 + s.force, cx, cy));
      pen.limb(s.gold, [polar(r + 0.015, i * 0.785 + s.force, cx, cy), polar(r + 0.075, i * 0.785 + s.force, cx, cy)], [0.013, 0.015], RIM * 0.7);
    }
    pen.ball(s.gold, cx, cy, 0.05);
    person(pen, -0.52, 0, 0.42, { ...s.wear[0], legs: 'trousers' }, { hip: [-0.06, -0.48], neck: [0.0, -0.79], hands: [[0.1, -1.12], [0.2, -1.08]], feet: [[-0.24, -0.03], [0.08, -0.03]], face: 1, mood: 'puff', legs: [-1, -1] });
  },
  // Far out, a mouse is as heavy as a bear
  (pen, s) => {
    const { look } = pen;
    const sway = (s.force - 0.5) * 0.16;
    pen.poly(s.a, [[-0.4, 0], [-0.14, 0], [-0.27, -0.3]]);
    pen.ball(s.gold, -0.27, -0.3, 0.035);
    pen.at(-0.27, -0.33, 1, (p) => {
      p.box(s.wood, -0.26, -0.02, 1.1, 0.04, 0.012);
      for (let i = 1; i < 6; i++) p.line(deep(look, s.wood, 0.45), 0.008, [i * 0.14, -0.018], [i * 0.14, 0.018]);
      p.at(-0.15, -0.02, 0.5, (q) => bear(q, lerpColor(look.hairs[1], look.skins[2], 0.3), s.b), 0, false, 0.022);
      p.at(0.76, -0.02, 0.24, (q) => {
        q.ball(s.gold, 0, -0.16, 0.2, 0.16, 0, 0.03);
        q.at(0, -0.3, 1, (m) => mouse(m, lerpColor(look.pale, look.ink, 0.3), s.c, [[-0.3, -0.66], [0.34, -0.7]]));
      }, 0, true, 0.03);
    }, sway);
    person(pen, 0.2, 0, 0.42, { ...s.wear[0], hat: 'top', legs: 'trousers' }, { hip: [0, -0.48], neck: [0, -0.8], hands: [[-0.18, -0.5], [0.24, -0.62]], feet: [[-0.08, -0.02], [0.08, -0.02]], face: 1, mood: 'open' });
  },
  // Three cogs turn the merry-go-round
  (pen, s) => {
    const { look } = pen;
    const turn = s.force * 0.6;
    pen.box(s.metal, -0.03, -0.78, 0.06, 0.66, 0.01);
    pen.poly(s.a, [[-0.5, -0.74], [0.5, -0.74], [0, -1.06]]);
    for (const k of [-0.5, -0.1, 0.3]) pen.facet(look.pale, [k, -0.74], [k + 0.2, -0.74], [0, -1.06]);
    for (let i = 0; i < 8; i++) pen.form(i % 2 ? s.a : s.gold, (c) => c.arc(-0.4375 + i * 0.125, -0.74, 0.0625, 0, Math.PI), 0.006);
    pen.ball(s.gold, 0, -1.08, 0.035);
    pen.box(s.c, -0.48, -0.24, 0.96, 0.05, 0.02);
    for (const [i, x] of [-0.34, 0.34, 0.02].entries()) {
      const y = -0.33 - (i % 2 ? 0.07 : 0.02) - s.force * (i === 1 ? 0.05 : 0);
      pen.line(s.gold, 0.016, [x, -0.72], [x, -0.24]);
      const coat = [look.pale, s.b, s.gold][i];
      pen.at(x, y, 0.27, (p) => {
        for (const [lx, dx] of [[-0.22, -0.16], [-0.12, 0.08], [0.16, 0.18], [0.24, -0.04]] as const) p.limb(coat, [[lx, -0.02], [lx + dx, 0.12], [lx + dx - 0.08, 0.24]], [0.06, 0.045, 0.036], 0.03);
        p.blob(coat, [[-0.34, -0.1], [-0.1, -0.22], [0.22, -0.2], [0.32, -0.06], [0, 0.06], [-0.3, 0.04]], 0.03);
        p.limb(coat, [[0.22, -0.14], [0.36, -0.42], [0.56, -0.32]], [0.11, 0.09, 0.06], 0.03);
        p.limb(s.a, [[0.16, -0.24], [0.26, -0.48]], [0.05, 0.03], 0.02);
        p.limb(s.a, [[-0.34, -0.08], [-0.48, 0.02], [-0.46, 0.16]], [0.045, 0.05, 0.015], 0.02);
        eye(p, 0.44, -0.4);
        p.at(-0.02, 0.02, 0.9, (q) => drawPerson(q, { ...s.wear[i], child: true, legs: 'trousers' }, { hip: [0, -0.26], neck: [0.02, -0.56], hands: [[0.3, -0.42], i === 1 ? [0.2, -0.88] : [0.28, -0.4]], feet: [[0.12, 0.08], [0.06, 0.1]], face: 1, mood: 'laugh' }));
      }, i % 2 ? -0.08 : 0.06, false, 0.03);
    }
    cog(pen, 0, -0.1, 0.1, 9, turn, s.b, s.gold);
    cog(pen, 0.2, -0.1, 0.1, 9, -turn + 0.35, s.a, s.gold);
    cog(pen, 0.4, -0.1, 0.1, 9, turn, s.c, s.gold);
    person(pen, 0.57, 0, 0.36, { ...s.wear[3], legs: 'trousers' }, { hip: [0.02, -0.46], neck: [-0.03, -0.76], hands: [[-0.34, -0.42], [-0.3, -0.36]], feet: [[-0.08, -0.03], [0.16, -0.03]], face: -1, mood: 'puff' });
    pen.line(s.metal, 0.02, [0.4, -0.1], [0.45, -0.15]);
  },
  // One goes up because the other comes down
  (pen, s) => {
    const { look } = pen;
    const d = (s.force - 0.3) * 0.34;
    pen.box(s.b, -0.03, -1.0, 0.06, 1.0, 0.01);
    for (let i = 0; i < 6; i++) pen.flat(look.pale, -0.026, -0.94 + i * 0.16, 0.052, 0.07);
    pen.box(s.b, -0.34, -1.04, 0.68, 0.05, 0.015);
    const y = -0.93;
    const [left, right] = [-0.34 - d, -0.34 + d];
    rope(pen, s.rope, (c) => {
      c.moveTo(-0.37, left - 0.3);
      c.lineTo(-0.37, y);
      c.arc(-0.3, y, 0.07, Math.PI, -Math.PI / 2);
      c.lineTo(0.3, y - 0.07);
      c.arc(0.3, y, 0.07, -Math.PI / 2, 0);
      c.lineTo(0.37, right - 0.24);
    });
    for (const x of [-0.3, 0.3]) pulley(pen, x, y, 0.065, s.a, s.gold);
    // Three light ones on the swing, and one heavy pig in the basket
    pen.line(s.wood, 0.03, [-0.53, left + 0.04], [-0.21, left + 0.04]);
    for (const x of [-0.52, -0.22]) pen.line(look.ink, 0.01, [x, left + 0.03], [-0.37, left - 0.3]);
    person(pen, -0.44, left + 0.03, 0.3, { ...s.wear[0], child: true, legs: 'trousers' }, { hip: [0, -0.08], neck: [0, -0.38], hands: [[-0.2, -0.68], [0.24, -0.3]], feet: [[-0.06, 0.32], [0.02, 0.34]], face: 1, mood: 'laugh' });
    person(pen, -0.3, left + 0.03, 0.3, { ...s.wear[1], legs: 'trousers' }, { hip: [0, -0.08], neck: [0, -0.4], hands: [[-0.1, -0.56], [0.2, -0.7]], feet: [[-0.03, 0.34], [0.06, 0.32]], face: 1, mood: 'open' });
    for (const x of [0.2, 0.54]) pen.line(look.ink, 0.01, [x, right + 0.06], [0.37, right - 0.24]);
    pen.at(0.35, right + 0.13, 0.4, (p) => pig(p, lerpColor(near(look, 5, 0.6), look.pale, 0.4), s.b), 0, false, 0.026);
    pen.poly(s.c, [[0.16, right + 0.04], [0.58, right + 0.04], [0.52, right + 0.2], [0.22, right + 0.2]]);
    for (let i = 0; i < 5; i++) pen.line(deep(look, s.c, 0.35), 0.01, [0.22 + i * 0.075, right + 0.05], [0.24 + i * 0.065, right + 0.19]);
  },
];

/** Those who are not on yet, beside the ring */
const EXTRAS: readonly Act[] = [
  // Juggler
  (pen, s, line) => {
    person(pen, 0, 0, 0.36, s.wear[4], { hip: [0, -0.48], neck: [0, -0.8], hands: [[-0.22, -0.68], [0.22, -0.68]], feet: [[-0.1, -0.02], [0.1, -0.02]], face: 0, mood: 'smile', nod: -0.1, arms: [-1, 1] });
    trail(pen, line, [[-0.09, -0.3], [-0.1, -0.5], [0, -0.58], [0.1, -0.5], [0.09, -0.3]]);
    for (const [i, [x, y]] of ([[-0.1, -0.42], [-0.03, -0.575], [0.08, -0.54]] as const).entries()) pen.ball([s.a, s.b, s.gold][i], x, y, 0.028);
  },
  // Seal with a ball
  (pen, s) => {
    const { look } = pen;
    const skin = lerpColor(look.ink, near(look, 215, 0.5), look.single ? 0.5 : 0.7);
    pen.poly(s.a, [[-0.14, 0], [0.14, 0], [0.1, -0.12], [-0.1, -0.12]]);
    pen.blob(skin, [[-0.18, -0.13], [-0.06, -0.24], [-0.02, -0.38], [0.05, -0.43], [0.1, -0.36], [0.07, -0.22], [0.08, -0.12]]);
    pen.blob(skin, [[-0.14, -0.13], [-0.28, -0.24], [-0.24, -0.14], [-0.28, -0.1]]);
    pen.limb(skin, [[0.03, -0.2], [0.13, -0.14]], [0.03, 0.02]);
    pen.disc(look.pale, 0.055, -0.38, 0.01);
    pen.disc(look.ink, 0.07, -0.435, 0.012);
    pen.ball(s.b, 0.07, -0.51, 0.065);
    pen.arc(s.gold, 0.018, 0.07, -0.51, 0.04, -1.2, 1.2);
  },
  // Clown with a horn
  (pen, s) => person(pen, 0, 0, 0.37, { ...clown(s.wear[4], s), legs: 'trousers' }, { hip: [0, -0.48], neck: [-0.01, -0.8], hands: [[0.16, -0.88], [0.26, -0.9]], feet: [[-0.09, -0.02], [0.11, -0.02]], face: 1, mood: 'puff' }, { head: redNose, held: [null, (h) => {
    h.poly(s.gold, [[-0.12, -0.02], [0.06, -0.03], [0.2, -0.13], [0.2, 0.11], [0.06, 0.015], [-0.12, 0.015]], 0.016);
  }] }),
  // One on one wheel
  (pen, s) => {
    pen.stroke(pen.look.ink, 0.018, (c) => c.arc(0, -0.09, 0.08, 0, TAU));
    for (let i = 0; i < 4; i++) pen.line(s.metal, 0.008, polar(0.075, i * 0.785, 0, -0.09), polar(-0.075, i * 0.785, 0, -0.09));
    pen.line(s.a, 0.018, [0, -0.09], [0, -0.25]);
    person(pen, 0, -0.07, 0.36, { ...s.wear[4], legs: 'trousers' }, { hip: [0, -0.52], neck: [0.01, -0.84], hands: [[-0.32, -0.88], [0.32, -0.9]], feet: [[-0.07, -0.0], [0.08, -0.12]], face: 1, mood: 'open' });
  },
  // Dog on a drum
  (pen, s) => {
    pen.box(s.b, -0.13, -0.15, 0.26, 0.15, 0.015);
    pen.curve(s.gold, 0.012, [[-0.12, -0.03], [-0.06, -0.12], [0, -0.03], [0.06, -0.12], [0.12, -0.03]]);
    pen.box(s.gold, -0.14, -0.17, 0.28, 0.03, 0.01);
    pen.at(-0.01, -0.165, 0.3, (p) => dog(p, lerpColor(p.look.hairs[1], p.look.skins[1], 0.6), s.a, 0.1), 0, false, 0.028);
  },
];

// scheme-mode: semantic
export const pulleyLeverCircus: PatternGenerator = {
  name: 'pulley-lever-circus',
  displayName: 'Pulley Lever Circus',
  description:
    'A circus that explains machines: a mouse lifts an elephant with nine pulleys, a long lever throws a clown exactly into his trousers, wheels turn a tightrope, a screw is a slide, and an ape has understood it all and drinks tea.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const machineSize = getParam(options, paramDefs, 'machineSize');
    const forces = getParam(options, paramDefs, 'forces');
    const artists = getParam(options, paramDefs, 'artists');
    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.49 * machineSize, 76);

    const [slideX, slideY, hueFirst, actFirst, extraFirst] = rolls(forkRand(rand), 5);
    const actAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.78, 1.38];
    const offX = slideX * across;
    const offY = 0.5 + (slideY - 0.5) * 0.4;
    const hue = (i: number) => (single ? lerpColor(ink, pale, night ? [0.62, 0.84, 0.46][wrap(i, 3)] : [0.3, 0.56, 0.16][wrap(i, 3)]) : brights[wrap(i + Math.floor(hueFirst * brights.length), brights.length)]);
    const base = new Pen(ctx, look, unit, RIM);

    for (let row = Math.floor((-halfY - offY) / down); row * down + offY - down < halfY; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      // The tent: broad quiet stripes
      const tint = hue(row * 2 + 1);
      const cloth = lerpColor(bg, tint, single ? 0.06 : night ? 0.1 : 0.12);
      const stripe = lerpColor(bg, tint, single ? 0.12 : night ? 0.17 : 0.24);
      const top = ground - down + 0.22;
      base.flat(cloth, -halfX - 0.1, top, halfX * 2 + 0.2, down);
      for (let i = Math.floor((-halfX - shift) / (across / 4)); i * (across / 4) + shift < halfX; i++) if (wrap(i, 2)) base.flat(stripe, i * (across / 4) + shift, top, across / 4, down);
      const sand = single ? lerpColor(bg, night ? pale : ink, 0.2) : lerpColor(near(look, 40, 0.74), bg, night ? 0.62 : 0.4);
      base.flat(sand, -halfX - 0.1, ground - 0.1, halfX * 2 + 0.2, 0.33);

      const homes: { x: number; col: number; show: Show; roll: number[]; line: string }[] = [];
      for (let col = Math.floor((-halfX - shift) / across) - 1; col * across + shift < halfX + 1.2; col++) {
        const x = shift + (col + 0.5) * across;
        if (Math.abs(x) > halfX + 1.2) continue;
        const roll = rolls(actAt(row, col, 0), 8);
        const serial = col * 2 + row * 3;
        const pool = [...Array.from({ length: Math.max(3, brights.length) }, (_, i) => hue(serial + i)), ink, pale].filter((color) => contrastRatio(color, cloth) >= (night ? 2 : 1.45));
        const a = pool[0] ?? ink;
        const b = distinct(a, pool.slice(1), 100);
        homes.push({
          x,
          col,
          roll,
          line: lerpColor(cloth, night ? pale : ink, 0.55),
          show: {
            a,
            b,
            c: distinct(b, [...pool.slice(2), ...pool].filter((color) => color !== a), 90),
            gold: near(look, 46, 0.84),
            wood: single ? lerpColor(ink, pale, night ? 0.5 : 0.4) : lerpColor(look.hairs[1], look.skins[2], night ? 0.75 : 0.45),
            metal: lerpColor(pale, ink, 0.34),
            rope: lerpColor(near(look, 40, 0.72), pale, 0.45),
            wear: Array.from({ length: 5 }, (_, k) => wearOf(look, wearAt(row, col, k), cloth)),
            force: Math.max(0, Math.min(1, forces + (roll[0] - 0.5) * 0.16)),
          },
        });
      }
      for (const { x, show } of homes) {
        // A quiet ring with a low wall
        base.disc(deep(look, sand, 0.26), x, ground + 0.055, 0.76, 0.11);
        base.disc(show.a, x, ground + 0.03, 0.76, 0.11);
        for (let i = 0; i < 12; i++) if (i % 2) base.form(night && single ? ink : pale, (c) => {
          c.ellipse(x, ground + 0.03, 0.76, 0.11, 0, (i / 12) * Math.PI, ((i + 1) / 12) * Math.PI);
          c.ellipse(x, ground + 0.0, 0.72, 0.09, 0, ((i + 1) / 12) * Math.PI, (i / 12) * Math.PI, true);
          c.closePath();
        }, 0);
        base.disc(lerpColor(sand, night ? pale : bg, night ? 0.1 : 0.5), x, ground, 0.71, 0.09);
              }
      for (const { x, col, show, line, roll } of homes) {
        const act = ACTS[wrap((col * 3 + row) * 3 + Math.floor(actFirst * ACTS.length), ACTS.length)];
        base.at(x, ground + 0.02, 1, (pen) => act(pen, show, line));
        const extra = EXTRAS[wrap(col * 2 + row + Math.floor(extraFirst * EXTRAS.length), EXTRAS.length)];
        if (roll[1] < artists) base.at(x + across / 2 + (roll[2] - 0.5) * 0.06, ground + 0.13, 1, (pen) => extra(pen, show, line), 0, roll[3] < 0.5);
      }
    }
    ctx.restore();
  },
};
