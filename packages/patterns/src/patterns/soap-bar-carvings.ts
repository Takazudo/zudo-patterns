import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'soapSize', label: 'Soap Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'carving', label: 'Carving (just begun to finished)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'washRoom', label: 'Washroom (dry to foamy)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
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
  /** Another head instead of a human one, with a radius of one */
  skull?: (pen: Pen) => void;
  /** Size of that head */
  skullSize?: number;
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
  const size = extra.skullSize ?? (wear.child ? 0.128 : 0.106);
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    if (extra.skull) extra.skull(head);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

/** Animals that wear clothes: their fur is the skin. No human hair, no shoes. */
function beastWear(look: Look, fur: string, top: string, low: string, trim: string, cloth: number, legs: Wear['legs'] = 'bare'): Wear {
  return { skin: fur, hair: fur, top, low, trim, shoe: deep(look, fur, 0.22), hat: 'none', hatColor: trim, style: 0, cloth, legs, sleeve: 0.45, build: 1.12, child: false };
}

/** The head of a mouse with a radius of one, looking to the right */
function mouseHead(pen: Pen, fur: string, mood: Mood = 'smile') {
  const { look } = pen;
  const inner = lerpColor(fur, look.single ? look.pale : near(look, 355, 0.72), 0.6);
  const feature = distinct(fur, [look.ink, look.pale], 70);
  for (const [x, y, r] of [[0.25, -0.98, 0.66], [-0.72, -0.72, 0.8]] as const) {
    pen.ball(fur, x, y, r);
    pen.disc(inner, x + 0.04, y + 0.04, r * 0.64);
  }
  pen.blob(fur, [[-0.95, 0], [-0.6, -0.74], [0.2, -0.78], [0.86, -0.2], [1.55, 0.34], [1.3, 0.62], [0.4, 0.82], [-0.6, 0.74]]);
  pen.disc(feature, 1.52, 0.36, 0.2, 0.18);
  if (mood === 'laugh' || mood === 'sleep' || mood === 'shut') pen.arc(feature, 0.12, 0.42, -0.02, 0.18, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
  else pen.disc(feature, 0.42, -0.08, 0.15, 0.2);
  pen.disc(inner, 0.2, 0.38, 0.22, 0.15);
  if (mood === 'open') pen.disc(feature, 0.98, 0.62, 0.15, 0.18);
  else pen.curve(feature, 0.09, [[1.2, 0.58], [0.95, 0.66], [0.74, 0.5]]);
  if (pen.pixel > 9) for (const y of [0.2, 0.46]) pen.line(withAlpha(feature, 0.75), 0.045, [1.08, 0.34], [0.72, y - 0.16 + (y - 0.3) * 0.8]);
}

// ── Woven, printed and painted patterns. The caller clips them to a shape. ─────────

type Motif = (c: Ctx, x: number, y: number, r: number, i: number, j: number) => void;
const rhomb: Motif = (c, x, y, r) => {
  c.moveTo(x, y - r);
  c.lineTo(x + r * 0.8, y);
  c.lineTo(x, y + r);
  c.lineTo(x - r * 0.8, y);
  c.closePath();
};
const spot: Motif = (c, x, y, r) => {
  c.moveTo(x + r, y);
  c.arc(x, y, r, 0, TAU);
};
const MOTIFS: Record<string, Motif> = {
  dots: (c, x, y, r) => spot(c, x, y, r * 0.62, 0, 0),
  diamonds: rhomb,
  checks: (c, x, y, r, i, j) => {
    if (wrap(i + j, 2) === 0) c.rect(x - r, y - r, r * 2, r * 2);
  },
  triangles: (c, x, y, r) => {
    c.moveTo(x, y - r * 0.8);
    c.lineTo(x + r * 0.86, y + r * 0.72);
    c.lineTo(x - r * 0.86, y + r * 0.72);
    c.closePath();
  },
  stars: (c, x, y, r) => {
    for (let k = 0; k < 16; k++) {
      const [a, q] = [(k / 16) * TAU - Math.PI / 2, k % 2 ? r * 0.44 : r * 0.96];
      if (k) c.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
      else c.moveTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
    }
    c.closePath();
  },
  flowers: (c, x, y, r) => {
    for (let k = 0; k < 5; k++) spot(c, x + Math.cos((k / 5) * TAU - 1.57) * r * 0.56, y + Math.sin((k / 5) * TAU - 1.57) * r * 0.56, r * 0.36, 0, 0);
  },
  hearts: (c, x, y, r) => {
    c.moveTo(x, y + r * 0.8);
    c.bezierCurveTo(x - r * 1.5, y - r * 0.3, x - r * 0.6, y - r * 1.1, x, y - r * 0.35);
    c.bezierCurveTo(x + r * 0.6, y - r * 1.1, x + r * 1.5, y - r * 0.3, x, y + r * 0.8);
  },
  leaves: (c, x, y, r, i) => {
    const s = wrap(i, 2) ? 1 : -1;
    c.moveTo(x - r * 0.7 * s, y + r * 0.8);
    c.quadraticCurveTo(x - r * 0.9 * s, y - r * 0.6, x + r * 0.7 * s, y - r * 0.8);
    c.quadraticCurveTo(x + r * 0.9 * s, y + r * 0.6, x - r * 0.7 * s, y + r * 0.8);
  },
};

// ── Soap ─────────

interface Soap {
  light: string;
  mid: string;
  dark: string;
  line: string;
}

/** A polygon with round corners */
const roundPoly = (points: readonly Dot[], r: number) => (c: Ctx) => {
  const n = points.length;
  c.moveTo(...between(points[n - 1], points[0], 0.5));
  for (let i = 0; i < n; i++) c.arcTo(...points[i], ...between(points[i], points[(i + 1) % n], 0.5), r);
  c.closePath();
};

/** Three clear tones on a carved form: the dark lies at the lower right, the light at the upper left. */
function carve(pen: Pen, soap: Soap, points: readonly Dot[], bevel = 0.05) {
  const { ctx } = pen;
  const shape = (c: Ctx) => traceSmooth(c, points);
  pen.form(soap.dark, shape, pen.rim, soap.line);
  pen.clip(shape, () => {
    for (const [tone, k] of [[soap.mid, 1], [soap.light, 2.5]] as const) {
      ctx.save();
      ctx.translate(-bevel * k, -bevel * k * 0.8);
      pen.form(tone, shape, 0);
      ctx.restore();
    }
  });
}

const stare = (pen: Pen, { line }: Soap, x: number, y: number, r = 0.028) => pen.disc(line, x, y, r, r * 1.2);
const groove = (pen: Pen, { line }: Soap, ...points: Dot[]) => pen.curve(withAlpha(line, 0.7), 0.022, points);

type Figure = (pen: Pen, soap: Soap) => void;

/** Carved figures, about one unit high, growing out of the block at y = 0 */
const FIGURES: Record<string, Figure> = {
  swan: (pen, s) => {
    carve(pen, s, [[-0.62, 0.06], [-0.66, -0.3], [-0.52, -0.46], [-0.2, -0.36], [0.1, -0.34], [0.24, -0.52], [0.12, -0.76], [0.2, -0.98], [0.42, -0.98], [0.62, -0.8], [0.44, -0.8], [0.34, -0.72], [0.46, -0.44], [0.48, -0.12], [0.4, 0.06]]);
    carve(pen, s, [[-0.56, -0.36], [-0.18, -0.3], [0.2, -0.26], [0.12, -0.06], [-0.2, -0.02], [-0.34, -0.12], [-0.44, -0.12]], 0.03);
    groove(pen, s, [-0.4, -0.22], [-0.16, -0.19], [0.06, -0.17]);
    stare(pen, s, 0.33, -0.89);
  },
  lion: (pen, s) => {
    carve(pen, s, [[-0.4, 0.06], [-0.36, -0.3], [0.36, -0.3], [0.42, 0.06]]);
    carve(pen, s, Array.from({ length: 22 }, (_, i) => polar(i % 2 ? 0.44 : 0.53, (i / 22) * TAU, 0, -0.52)));
    for (let i = 0; i < 11; i++) groove(pen, s, polar(0.33, (i / 11) * TAU, 0, -0.52), polar(0.45, (i / 11) * TAU + 0.12, 0, -0.52));
    carve(pen, s, [[-0.26, -0.7], [0, -0.78], [0.26, -0.7], [0.28, -0.46], [0.14, -0.26], [-0.14, -0.26], [-0.28, -0.46]], 0.03);
    for (const x of [-0.11, 0.11]) stare(pen, s, x, -0.58);
    pen.poly(s.line, [[-0.06, -0.47], [0.06, -0.47], [0, -0.41]], 0);
    groove(pen, s, [-0.1, -0.36], [-0.04, -0.33], [0, -0.41], [0.04, -0.33], [0.1, -0.36]);
  },
  tap: (pen, s) => {
    carve(pen, s, [[-0.28, 0.06], [-0.24, -0.1], [-0.16, -0.16], [-0.16, -0.5], [0, -0.66], [0.34, -0.66], [0.52, -0.5], [0.52, -0.3], [0.34, -0.3], [0.32, -0.44], [0.1, -0.46], [0.08, -0.16], [0.16, -0.1], [0.2, 0.06]]);
    carve(pen, s, [[-0.06, -0.62], [-0.05, -0.84], [0.05, -0.84], [0.06, -0.62]], 0.02);
    carve(pen, s, [[-0.3, -0.84], [-0.28, -0.96], [0, -0.92], [0.28, -0.96], [0.3, -0.84], [0, -0.82]], 0.025);
  },
  duck: (pen, s) => {
    carve(pen, s, [[-0.6, -0.36], [-0.34, -0.3], [-0.04, -0.34], [0, -0.5], [-0.04, -0.74], [0.16, -0.94], [0.42, -0.84], [0.48, -0.66], [0.38, -0.46], [0.46, -0.22], [0.36, 0.06], [-0.4, 0.06]]);
    carve(pen, s, [[0.4, -0.72], [0.66, -0.7], [0.68, -0.62], [0.44, -0.56]], 0.02);
    carve(pen, s, [[-0.44, -0.24], [-0.1, -0.26], [0.12, -0.18], [0, 0], [-0.26, 0]], 0.03);
    stare(pen, s, 0.26, -0.74, 0.034);
  },
  fish: (pen, s) => {
    carve(pen, s, [[0.44, 0.06], [0.5, -0.24], [0.3, -0.46], [0.02, -0.56], [-0.14, -0.72], [-0.2, -0.96], [-0.34, -0.82], [-0.58, -0.86], [-0.42, -0.66], [-0.38, -0.36], [-0.28, 0.06]]);
    groove(pen, s, [0.2, -0.42], [0.12, -0.22], [0.2, 0]);
    for (const [x, y] of [[-0.18, -0.4], [-0.06, -0.24], [-0.16, -0.14], [-0.02, -0.42], [0.02, -0.08]] as const) pen.arc(withAlpha(s.line, 0.7), 0.02, x, y, 0.06, 0.6, 2.8);
    stare(pen, s, 0.34, -0.24, 0.036);
  },
  cat: (pen, s) => {
    carve(pen, s, [[-0.36, 0.06], [-0.4, -0.22], [-0.24, -0.46], [0.24, -0.46], [0.36, -0.2], [0.34, 0.06]]);
    carve(pen, s, [[-0.32, -0.66], [-0.32, -1.04], [-0.13, -0.88], [0.13, -0.88], [0.32, -1.04], [0.32, -0.66], [0.18, -0.44], [-0.18, -0.44]]);
    for (const x of [-0.13, 0.13]) {
      stare(pen, s, x, -0.68);
      groove(pen, s, [x * 1.4, -0.56], [x * 2.7, -0.6]);
    }
    groove(pen, s, [-0.07, -0.54], [-0.03, -0.51], [0, -0.56], [0.03, -0.51], [0.07, -0.54]);
    for (const x of [-0.08, 0.08]) groove(pen, s, [x, 0], [x, -0.2]);
  },
  elephant: (pen, s) => {
    carve(pen, s, [[-0.54, 0.06], [-0.58, -0.42], [-0.3, -0.7], [0.06, -0.7], [0.24, -0.84], [0.48, -0.76], [0.56, -0.5], [0.56, -0.28], [0.72, -0.24], [0.74, -0.38], [0.82, -0.34], [0.78, -0.12], [0.54, -0.1], [0.42, -0.3], [0.36, 0.06]]);
    carve(pen, s, [[0.18, -0.74], [-0.02, -0.7], [-0.06, -0.46], [0.08, -0.32], [0.24, -0.44], [0.26, -0.62]], 0.03);
    stare(pen, s, 0.38, -0.6);
    groove(pen, s, [-0.1, 0], [-0.12, -0.16], [0.02, -0.2], [0.04, 0]);
  },
  shell: (pen, s) => {
    carve(pen, s, [[-0.16, 0.06], [-0.24, -0.14], [-0.56, -0.44], [-0.48, -0.64], [-0.36, -0.78], [-0.18, -0.9], [0, -0.94], [0.18, -0.9], [0.36, -0.78], [0.48, -0.64], [0.56, -0.44], [0.24, -0.14], [0.16, 0.06]]);
    for (const k of [-3, -2, -1, 0, 1, 2, 3]) groove(pen, s, [k * 0.03, -0.1], [k * 0.09, -0.46], [k * 0.135, -0.84 + Math.abs(k) * 0.075]);
  },
  whale: (pen, s) => {
    carve(pen, s, [[-0.6, 0.06], [-0.62, -0.26], [-0.36, -0.5], [0.04, -0.46], [0.3, -0.26], [0.46, -0.5], [0.34, -0.78], [0.54, -0.72], [0.66, -0.9], [0.72, -0.66], [0.62, -0.5], [0.58, -0.16], [0.4, 0.06]]);
    groove(pen, s, [-0.62, -0.16], [-0.4, -0.12], [-0.28, -0.18]);
    stare(pen, s, -0.36, -0.28);
    for (const [a, b] of [[-0.12, -0.1], [0.02, 0.1]] as const) pen.limb(s.light, [[-0.22, -0.5], [-0.22 + a, -0.72], [-0.22 + a * 2.4 + b, -0.7]], [0.03, 0.035, 0.03], 0.014);
  },
  rabbit: (pen, s) => {
    for (const [x, k] of [[-0.12, -0.3], [0.1, 0.16]] as const) carve(pen, s, [[x - 0.08, -0.6], [x - 0.1 + k * 0.2, -0.9], [x + k * 0.4, -1.08], [x + 0.1 + k * 0.2, -0.88], [x + 0.08, -0.6]], 0.03);
    carve(pen, s, [[-0.4, 0.06], [-0.4, -0.22], [-0.2, -0.4], [0.22, -0.4], [0.38, -0.18], [0.36, 0.06]]);
    carve(pen, s, [[-0.26, -0.5], [-0.16, -0.7], [0.14, -0.7], [0.27, -0.5], [0.18, -0.32], [-0.16, -0.32]]);
    for (const x of [-0.1, 0.12]) stare(pen, s, x, -0.54);
    pen.disc(s.line, 0.01, -0.46, 0.03, 0.022);
    groove(pen, s, [-0.08, -0.42], [-0.03, -0.38], [0.01, -0.42], [0.05, -0.38], [0.1, -0.42]);
  },
  gentleman: (pen, s) => {
    carve(pen, s, [[-0.5, 0.06], [-0.44, -0.2], [-0.16, -0.3], [0.18, -0.3], [0.46, -0.2], [0.5, 0.06]]);
    carve(pen, s, [[-0.26, -0.5], [-0.27, -0.8], [0, -0.96], [0.27, -0.8], [0.26, -0.5], [0, -0.24]]);
    carve(pen, s, [[-0.3, -0.7], [-0.34, -0.92], [-0.1, -1.06], [0.24, -1.02], [0.34, -0.84], [0.28, -0.72], [0.1, -0.86]], 0.03);
    for (const x of [-0.11, 0.11]) stare(pen, s, x, -0.64, 0.022);
    carve(pen, s, [[-0.045, -0.62], [0.04, -0.62], [0.07, -0.48], [-0.07, -0.48]], 0.02);
    for (const side of [-1, 1]) pen.limb(s.light, [[0, -0.42], [side * 0.14, -0.38], [side * 0.27, -0.48]], [0.03, 0.05, 0.014], 0.014);
  },
};
const FIGURE_NAMES = Object.keys(FIGURES);

/** The block: front, side and top, with its lower edge at y = 0 */
function block(pen: Pen, soap: Soap, w: number, h: number, stamp: number) {
  const [dx, dy] = [0.17, 0.13];
  const r = 0.07;
  const outline: Dot[] = [[-w / 2, 0], [-w / 2, -h], [-w / 2 + dx, -h - dy], [w / 2 + dx, -h - dy], [w / 2 + dx, -dy], [w / 2, 0]];
  const shape = roundPoly(outline, r);
  pen.form(soap.mid, shape, pen.rim, soap.line);
  pen.clip(shape, () => {
    pen.facet(soap.dark, [w / 2, 0.1], [w / 2, -h], [w / 2 + dx, -h - dy], [w / 2 + dx, 0.1]);
    pen.facet(soap.light, [-w / 2 - 0.02, -h], [w / 2, -h], [w / 2 + dx, -h - dy - 0.01], [-w / 2 + dx, -h - dy - 0.01]);
    pen.line(soap.light, 0.03, [-w / 2, -h], [w / 2, -h], [w / 2, 0]);
  });
  // A stamped picture on the front
  const [cx, cy] = [-0.02, -h * 0.48];
  const [rx, ry] = [Math.min(w * 0.34, 0.27), h * 0.33];
  pen.disc(soap.dark, cx - 0.008, cy - 0.008, rx, ry);
  pen.disc(soap.light, cx + 0.01, cy + 0.01, rx, ry);
  pen.disc(soap.mid, cx, cy, rx, ry);
  pen.form(soap.dark, (c) => pick([MOTIFS.flowers, MOTIFS.stars, MOTIFS.hearts, MOTIFS.leaves], stamp)(c, cx, cy, ry * 0.74, 0, 0), 0);
}

const STANCES = {
  chisel: { hip: [-0.02, -0.46], neck: [0.02, -0.78], hands: [[0.26, -0.74], [0.16, -0.98]], feet: [[-0.1, 0], [0.09, 0]], arms: [1, -1] },
  climb: { hip: [-0.05, -0.44], neck: [0.02, -0.75], hands: [[0.25, -0.86], [0.24, -0.66]], feet: [[0.04, -0.11], [-0.02, 0]] },
  polish: { hip: [0, -0.46], neck: [0.05, -0.77], hands: [[0.28, -0.8], [0.31, -0.62]], feet: [[-0.13, 0], [0.08, 0]], mood: 'laugh' },
  sweep: { hip: [0, -0.46], neck: [0.04, -0.77], hands: [[0.16, -0.6], [0.22, -0.46]], feet: [[-0.12, 0], [0.1, 0]] },
  admire: { hip: [0, -0.46], neck: [-0.03, -0.78], hands: [[-0.12, -0.48], [0.1, -0.7]], feet: [[-0.08, 0], [0.08, 0]], nod: -0.22, mood: 'open' },
  sit: { hip: [0, -0.02], neck: [-0.03, -0.34], hands: [[-0.16, -0.04], [0.16, -0.12]], feet: [[0.2, 0.3], [0.12, 0.32]], legs: [-1, -1], mood: 'laugh' },
} satisfies Record<string, Pose>;

type Between = 'tap' | 'sponge' | 'mouse' | 'brush' | 'smaller' | 'bubble';
const BETWEEN: readonly Between[] = ['tap', 'mouse', 'sponge', 'bubble', 'brush'];
const [ACROSS, DOWN] = [1.62, 1.3];

// scheme-mode: semantic — tiles toned from the bg, foregrounds in three soft steps for the soaps
export const soapBarCarvings: PatternGenerator = {
  name: 'soap-bar-carvings',
  displayName: 'Soap Bar Carvings',
  description:
    'Tiny sculptors on ladders carve bathroom soap: a swan is ready and gets smaller each morning, a lion loses his mane in the shower, one has carved a tap, a mouse polishes, shavings snow down and a bubble carries the smallest work away.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const soapSize = getParam(options, paramDefs, 'soapSize');
    const carving = getParam(options, paramDefs, 'carving');
    const washRoom = getParam(options, paramDefs, 'washRoom');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.385, 130);
    const seed = rolls(forkRand(rand), 8);
    const placeAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(seed[0] - 0.5) * ACROSS, 0.5 + (seed[1] - 0.5) * 0.36];
    const reach = halfX + 0.2;

    const white = lerpColor(pale, '#ffffff', night ? 0.2 : 0.5);
    const soaps: Soap[] = (single ? [0.9, 0.62, 0.78] : [0, 1, 2, 3, 4, 5, 6]).map((k) => {
      const hue = single ? brights[0] : brights[k % brights.length];
      const level = single ? k : 0.82;
      const drop = night ? 0.17 : 0.15;
      return { light: lerpColor(toned(look, hue, Math.min(0.96, level + 0.06)), white, 0.5), mid: toned(look, hue, level - 0.06), dark: toned(look, hue, level - 0.06 - drop * 1.35), line: toned(look, hue, night ? 0.12 : 0.14) };
    });
    const metal: Soap = { light: white, mid: lerpColor(ink, pale, 0.68), dark: lerpColor(ink, pale, 0.42), line: lerpColor(ink, pale, 0.08) };
    const water = single ? toned(look, brights[0], 0.72) : near(look, 205, 0.7);
    const wallHues = brights.map((color) => (night ? toned(look, lerpColor(bg, color, 0.45), 0.24) : lerpColor(bg, toned(look, color, 0.8), single ? 0.3 : 0.55)));
    const order = pick([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], seed[2]);
    const figureShift = Math.floor(seed[3] * FIGURE_NAMES.length);
    const betweenShift = Math.floor(seed[4] * BETWEEN.length);

    const curl = (x: number, y: number, r: number, soap: Soap, turn: number) => {
      pen.stroke(soap.line, r * 0.62, (c) => {
        for (let i = 0; i <= 14; i++) c.lineTo(...polar(r * (0.35 + i * 0.05), turn + i * 0.42, x, y));
      });
      pen.stroke(soap.light, r * 0.4, (c) => {
        for (let i = 0; i <= 14; i++) c.lineTo(...polar(r * (0.35 + i * 0.05), turn + i * 0.42, x, y));
      });
    };
    const bubble = (x: number, y: number, r: number) => {
      pen.disc(withAlpha(night ? water : white, night ? 0.24 : 0.5), x, y, r);
      pen.arc(lerpColor(water, night ? white : ink, night ? 0.4 : 0.25), Math.max(0.008, r * 0.07), x, y, r, 0, TAU);
      pen.arc(white, r * 0.16, x, y, r * 0.72, Math.PI * 1.05, Math.PI * 1.42);
      pen.disc(white, x + r * 0.42, y + r * 0.46, r * 0.1);
    };
    const foam = (x: number, y: number, w: number, k: number) => {
      const count = 7;
      const spots = Array.from({ length: count }, (_, i) => [x + (i / (count - 1) - 0.5) * w, y - 0.01 - wrap(i * 0.618 + k, 1) * 0.045, 0.055 + wrap(i * 0.38 + k, 1) * 0.05] as const);
      pen.form(lerpColor(white, water, 0.12), (c) => {
        for (const [fx, fy, r] of spots) {
          c.moveTo(fx + r, fy);
          c.arc(fx, fy, r, 0, TAU);
        }
      }, 0.014, lerpColor(water, ink, 0.4));
      for (const [fx, fy, r] of spots) pen.disc(white, fx - r * 0.15, fy - r * 0.2, r * 0.7);
    };

    for (let row = Math.floor((-halfY - offY) / DOWN) - 1; row <= Math.ceil((halfY - offY) / DOWN) + 1; row++) {
      const y = offY + row * DOWN;
      const top = y - DOWN + 0.2;
      if (top - 0.2 > halfY || y + 0.35 < -halfY) continue;
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;

      // ── Tiles, a border and the ledge
      const wall = wallHues[wrap(row + Math.floor(seed[5] * 7), wallHues.length)];
      const grout = night ? lerpColor(wall, ink, 0.35) : lerpColor(wall, white, 0.55);
      pen.flat(wall, -reach, top, reach * 2, DOWN);
      const tile = 0.27;
      const accent = lerpColor(wall, night ? pale : ink, 0.09);
      for (let i = Math.floor((-reach - shift) / tile); i * tile + shift < reach; i++) for (let j = 0; j < 4; j++) if (placeAt(row, i, j, 3)() < 0.2) {
        const [tx, ty] = [shift + i * tile, y - (j + 1) * tile];
        pen.flat(accent, tx, ty, tile, tile);
        pen.form(wall, (c) => MOTIFS.flowers(c, tx + tile / 2, ty + tile / 2, tile * 0.32, 0, 0), 0);
      }
      pen.stroke(grout, 0.014, (c) => {
        for (let i = Math.floor((-reach - shift) / tile); i * tile + shift < reach; i++) {
          c.moveTo(shift + i * tile, top);
          c.lineTo(shift + i * tile, y);
        }
        for (let j = 1; j < 5; j++) {
          c.moveTo(-reach, y - j * tile);
          c.lineTo(reach, y - j * tile);
        }
      });
      const ledge = night ? lerpColor(bg, pale, 0.42) : lerpColor(bg, white, 0.6);
      pen.flat(lerpColor(ledge, ink, night ? 0.3 : 0.06), -reach, y - 0.16, reach * 2, 0.3);
      pen.flat(ledge, -reach, y - 0.15, reach * 2, 0.25);
      pen.flat(lerpColor(ledge, ink, 0.22), -reach, y + 0.1, reach * 2, 0.12);
      pen.flat(lerpColor(ledge, ink, 0.4), -reach, y + 0.19, reach * 2, 0.02);

      const [first, last] = [Math.floor((-halfX - shift) / ACROSS) - 1, Math.ceil((halfX - shift) / ACROSS) + 1];
      for (let col = first; col <= last; col++) {
        const own = rolls(placeAt(row, col), 16);
        const x = shift + col * ACROSS;
        const soap = soaps[wrap(col * 2 + row * 3 + Math.floor(seed[6] * 7), soaps.length)];
        const cloth = brights.map((color) => toned(look, color, night ? 0.6 : 0.42));
        const person = (px: number, py: number, size: number, stance: keyof typeof STANCES, k: number, toLeft = false, held?: readonly [((p: Pen) => void) | null, ((p: Pen) => void) | null]) => {
          const crowd = crowdAt(row, col, k);
          const wear = wearOf(look, crowd, soap.mid, cloth);
          const hat = crowd();
          wear.hat = hat < 0.3 ? 'cap' : hat < 0.5 ? 'scarf' : hat < 0.62 ? 'bobble' : 'none';
          pen.at(px, py, size, (p) => drawPerson(p, wear, STANCES[stance], held ? { held } : {}), 0, toLeft, 0.03);
        };
        const chisel: readonly [(p: Pen) => void, (p: Pen) => void] = [
          (p) => p.limb(metal.mid, [[-0.02, 0], [0.13, -0.02]], [0.02, 0.012], 0.02),
          (p) => {
            p.line(metal.line, 0.03, [0, 0.02], [0.05, -0.14]);
            p.box(metal.mid, -0.03, -0.2, 0.16, 0.07, 0.01, 0.02);
          },
        ];

        // ── Between the blocks: taps, sponge hills, brushes, a mouse and what flies away
        const bx = x + ACROSS / 2 + 0.06;
        const what = BETWEEN[wrap(col * 2 + row + betweenShift, BETWEEN.length)];
        if (what === 'tap') pen.at(bx, y - 0.5, 0.42, (p) => {
          p.ball(metal.mid, -0.46, -0.32, 0.08, 0.19);
          p.limb(metal.mid, [[-0.42, -0.32], [-0.1, -0.32]], [0.07, 0.07]);
          FIGURES.tap(new Pen(ctx, look, p.pixel, 0.028), metal);
          for (const [dx, dy, r] of [[0.43, -0.14, 0.05], [0.43, 0.2, 0.065], [0.43, 0.66, 0.05]] as const) p.form(water, (c) => {
            c.moveTo(dx, dy - r * 2);
            c.quadraticCurveTo(dx + r * 1.6, dy + r, dx, dy + r);
            c.quadraticCurveTo(dx - r * 1.6, dy + r, dx, dy - r * 2);
          }, 0.02);
        });
        else if (what === 'sponge') {
          const sponge = single ? toned(look, brights[0], 0.68) : near(look, 44, 0.72);
          const hill = (c: Ctx) => c.roundRect(bx - 0.27, y - 0.3, 0.54, 0.32, [0.12, 0.14, 0.05, 0.05]);
          pen.form(sponge, hill);
          pen.clip(hill, () => {
            pen.flat(lerpColor(sponge, ink, 0.2), bx - 0.3, y - 0.09, 0.6, 0.15);
            for (let i = 0; i < 17; i++) pen.disc(lerpColor(sponge, ink, 0.32), bx - 0.25 + wrap(i * 0.618, 1) * 0.5, y - 0.28 + wrap(i * 0.377, 1) * 0.28, 0.014 + (i % 3) * 0.009, 0.012 + (i % 3) * 0.007);
          });
          person(bx - 0.03, y - 0.3, 0.34, 'sit', 7, own[8] < 0.5);
        } else if (what === 'mouse') {
          const small = soaps[wrap(col * 2 + row * 3 + 4 + Math.floor(seed[6] * 7), soaps.length)];
          pen.at(bx + 0.16, y - 0.0, 0.32, (p) => FIGURES[FIGURE_NAMES[wrap(col * 3 + row + 5, FIGURE_NAMES.length)]](p, small), 0, false, 0.035);
          const fur = lerpColor(ink, pale, 0.62);
          const wear = beastWear(look, fur, pick(cloth, own[9]), fur, white, 1, 'shorts');
          wear.low = distinct(wear.top, [pick(cloth, own[10]), ink, pale], 80);
          pen.at(bx - 0.17, y + 0.02, 0.4, (p) => drawPerson(p, wear, STANCES.polish, {
            skull: (h) => mouseHead(h, fur, 'laugh'),
            skullSize: 0.13,
            back: (b) => b.curve(lerpColor(fur, ink, 0.25), 0.024, [[-0.04, 0.34], [-0.22, 0.42], [-0.3, 0.3], [-0.42, 0.36]]),
            held: [null, (h) => h.blob(white, [[-0.05, -0.08], [0.07, -0.12], [0.1, 0.02], [0.02, 0.08], [-0.06, 0.05]])],
          }), 0, false, 0.03);
        } else if (what === 'brush') {
          const handle = soaps[wrap(col + row + 2, soaps.length)];
          pen.limb(handle.mid, [[bx - 0.02, y - 0.02], [bx + 0.03, y - 0.5], [bx + 0.02, y - 0.86]], [0.04, 0.034, 0.045]);
          pen.box(white, bx - 0.14, y - 0.9, 0.13, 0.26, 0.02);
          for (const k of [0, 1, 2, 3, 4]) pen.line(lerpColor(water, ink, 0.2), 0.012, [bx - 0.14, y - 0.87 + k * 0.05], [bx - 0.02, y - 0.87 + k * 0.05]);
          person(bx + 0.24, y + 0.03, 0.4, 'sweep', 8, true, [null, (h) => {
            h.line(metal.line, 0.026, [-0.06, -0.3], [0.1, 0.42]);
            h.poly(handle.mid, [[0.05, 0.36], [0.15, 0.34], [0.22, 0.47], [0.02, 0.48]], 0.02);
          }]);
        } else {
          bubble(bx, y - 0.62, 0.21);
          pen.at(bx, y - 0.52, 0.2, (p) => FIGURES.duck(p, soaps[wrap(col + row + 1, soaps.length)]), 0, own[8] < 0.5, 0.05);
          person(bx + 0.02, y + 0.03, 0.4, 'admire', 9, own[8] < 0.5);
        }

        // ── The dish with its block, the figure, and the sculptors
        const s = soapSize;
        const [w, h] = [0.72 * s, 0.3 * s];
        const dish = soaps[wrap(col * 2 + row * 3 + 3, soaps.length)];
        const floor = y + 0.02;
        pen.disc(withAlpha(ink, 0.22), x + 0.1, floor + 0.02, 0.58 * s, 0.06);
        pen.form(dish.dark, (c) => {
          c.moveTo(x - 0.52 * s, floor - 0.09);
          c.quadraticCurveTo(x - 0.4 * s, floor + 0.04, x - 0.26 * s, floor + 0.04);
          c.lineTo(x + 0.4 * s, floor + 0.04);
          c.quadraticCurveTo(x + 0.54 * s, floor + 0.04, x + 0.64 * s, floor - 0.09);
          c.closePath();
        });
        pen.ball(dish.mid, x + 0.06 * s, floor - 0.09, 0.58 * s, 0.05);
        const name = FIGURE_NAMES[wrap(col * order + row * 4 + figureShift, FIGURE_NAMES.length)];
        const ready = Math.min(1, carving + (own[0] - 0.5) * 0.3);
        const base = floor - 0.07;
        pen.at(x, base, 1, (p) => block(p, soap, w, h, own[1]));
        const shelf = base - h - 0.055 * s;
        const grown = s * (0.5 + ready * 0.22);
        const sunk = (1 - ready) * 0.3 * grown;
        pen.clip((c) => c.rect(x - 1, shelf - 2, 2, 2.045), () => pen.at(x + 0.05 * s, shelf + sunk + 0.02, grown, (p) => FIGURES[name](p, soap), 0, own[2] < 0.5 && name !== 'tap', 0.018));
        // Rough steps where the chisel has not been yet
        const steps = Math.round((1 - ready) * 5) + 1;
        for (let k = 0; k < 5; k++) if (k < steps) pen.box(soap.light, x - w * 0.4 + k * w * 0.21, shelf - 0.02 - (k % 2) * 0.03, w * 0.17, 0.06 + (k % 2) * 0.03, 0.014, 0.01);

        if (name === 'lion') {
          // The shower
          const sx = x + 0.05;
          pen.limb(metal.mid, [[sx + 0.36, top + 0.02], [sx + 0.2, top + 0.02], [sx, top + 0.06]], [0.022, 0.022, 0.022]);
          pen.poly(metal.mid, [[sx - 0.05, top + 0.05], [sx + 0.05, top + 0.05], [sx + 0.16, top + 0.13], [sx - 0.16, top + 0.13]]);
          for (let k = 0; k < 7; k++) for (const j of [0, 1, 2]) pen.line(water, 0.014, [sx + (k - 3) * (0.05 + j * 0.022), top + 0.17 + j * 0.1 + (k % 2) * 0.03], [sx + (k - 3) * (0.055 + j * 0.022), top + 0.22 + j * 0.1 + (k % 2) * 0.03]);
          for (const k of [0, 1, 2]) curl(x - 0.3 + k * 0.32, base - h * 0.4 + (k % 2) * 0.06, 0.05, soap, k);
        }
        if (name === 'swan') for (const [k, z] of [0.3, 0.2, 0.13].entries()) pen.at(x - 0.47 + k * 0.23 - k * k * 0.02, y + 0.09, z, (p) => FIGURES.swan(p, soap), 0, false, 0.04);

        // A ladder on the left, a carver at the top of it, another one on the right
        const side = own[3] < 0.5 ? -1 : 1;
        const [lx0, lx1] = [x + side * (0.62 * s + 0.02), x + side * 0.4 * s];
        const [ly0, ly1] = [y + 0.07, shelf - 0.2];
        const rail = lerpColor(near(look, 30, single ? 0.4 : 0.5), ink, night ? 0 : 0.15);
        for (const dx of [-0.035, 0.035]) pen.line(rail, 0.018, [lx0 + dx, ly0], [lx1 + dx, ly1]);
        for (let k = 1; k < 8; k++) {
          const [rx, ry] = between([lx0, ly0], [lx1, ly1], k / 8);
          pen.line(rail, 0.013, [rx - 0.035, ry], [rx + 0.035, ry]);
        }
        const [px, py] = between([lx0, ly0], [lx1, ly1], 0.42);
        person(px, py, 0.4, own[4] < 0.72 ? 'chisel' : 'climb', 0, side > 0, own[4] < 0.72 ? chisel : undefined);
        person(x - side * (0.66 * s), y + 0.09, 0.42, own[5] < 0.6 ? 'chisel' : 'admire', 1, side < 0, own[5] < 0.6 ? chisel : undefined);

        // Shavings snow down and pile up
        for (let k = 0; k < 9; k++) {
          const [a, b] = rolls(placeAt(row, col, 20 + k), 2);
          if (k < 4) curl(x + (a - 0.5) * 0.9 * s, y + 0.03 + b * 0.05, 0.034, soap, a * 6);
          else if (k < 4 + washRoom * 5) pen.stroke(soap.light, 0.018, (c) => {
            const [cx, cy] = [x + side * -0.2 + (a - 0.5) * 0.9, y - 0.36 - b * 0.55];
            c.moveTo(cx, cy);
            c.quadraticCurveTo(cx + 0.03, cy - 0.03, cx + 0.05, cy + 0.005);
          });
        }
        if (own[6] < washRoom) foam(x + 0.44 * s, y + 0.12, 0.3 + washRoom * 0.16, own[7]);
        for (let k = 0; k < 5; k++) {
          const [a, b, c] = rolls(placeAt(row, col, 40 + k), 3);
          if (k < washRoom * 5) bubble(x + (a - 0.5) * ACROSS, y - 0.72 - b * 0.34, 0.022 + c * c * 0.05);
        }
      }
    }
    ctx.restore();
  },
};
