import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'towerHeight', label: 'Tower Height', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stones', label: 'Stones per Tower', min: 5, max: 10, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'shoreLife', label: 'Shore Life', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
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

// ── Pebbles ─────────

interface Pebble {
  base: string;
  mark: string;
  second: string;
  kind: number;
  own: readonly number[];
}
const PEBBLE_KINDS = 12;

/** A smooth stone about the origin, one unit to its sides and `flat` units up and down */
function drawPebble(pen: Pen, { base, mark, second, kind, own }: Pebble, flat: number, face?: (pen: Pen) => void) {
  const { look, pixel } = pen;
  const outline = Array.from({ length: 10 }, (_, i): Dot => {
    const a = (i / 10) * TAU + 0.2;
    const [c, s] = [Math.cos(a), Math.sin(a)];
    const k = 0.98 + (own[i % own.length] - 0.5) * 0.09;
    return [Math.sign(c) * Math.abs(c) ** 0.86 * k, Math.sign(s) * Math.abs(s) ** 0.8 * flat * k];
  });
  const shape = (c: Ctx) => traceSmooth(c, outline);
  pen.form(base, shape);
  if (pixel < 5) return;
  pen.clip(shape, () => {
    const bend = (own[3] - 0.5) * 0.5;
    const across = (y: number, width: number, color: string) => pen.curve(color, width, [[-1.2, y * flat + bend * flat], [-0.4, y * flat - bend * flat * 0.5], [0.4, y * flat + bend * flat * 0.4], [1.2, y * flat - bend * flat]]);
    const down = (x: number, width: number, color: string) => pen.curve(color, width, [[x - 0.16, -flat * 1.2], [x + bend * 0.3, 0], [x + 0.14, flat * 1.2]]);
    if (kind === 0) for (const y of [-0.55, 0, 0.55]) across(y, flat * 0.24, mark);
    if (kind === 1) {
      across(-0.1, flat * 0.62, mark);
      across(-0.1, flat * 0.16, second);
    }
    if (kind === 2) for (let i = 0; i < 22; i++) pen.disc(i % 4 ? mark : second, (((i * 0.618 + own[1]) % 1) * 2 - 1) * 0.92, (((i * 0.381 + own[2]) % 1) * 2 - 1) * flat * 0.86, i % 3 ? 0.055 : 0.09);
    if (kind === 3) {
      pen.curve(mark, 0.13, [[-1, flat * 0.3], [-0.3, -flat * 0.2], [0.2, flat * 0.35], [1.1, -flat * 0.5]]);
      pen.curve(mark, 0.07, [[-0.3, -flat * 0.2], [0, -flat * 0.6], [0.1, -flat * 1.1]]);
    }
    if (kind === 4) for (const r of [0.86, 0.6, 0.34]) pen.stroke(mark, 0.11, (c) => c.ellipse(bend * 0.4, 0, r, r * flat, 0, 0, TAU));
    if (kind === 5) for (const x of [-0.72, -0.36, 0, 0.36, 0.72]) down(x, 0.17, mark);
    if (kind === 6) pen.form(mark, (c) => {
      c.moveTo(-1.2, flat * 0.1);
      c.quadraticCurveTo(-0.2, -flat * 0.35, 1.2, flat * 0.25);
      c.lineTo(1.2, flat * 1.3);
      c.lineTo(-1.2, flat * 1.3);
    }, 0);
    if (kind === 7) for (let i = 0; i < 9; i++) pen.disc(i % 2 ? mark : second, -0.85 + i * 0.215, (i % 3 - 1) * flat * 0.44, 0.17, 0.15 * Math.max(0.6, flat));
    if (kind === 8) {
      down(-0.5, 0.36, mark);
      down(-0.06, 0.08, mark);
      down(0.55, 0.16, second);
    }
    if (kind === 9) for (const y of [-0.6, -0.1, 0.4, 0.9]) pen.stroke(mark, 0.1, (c) => {
      c.moveTo(-1.1, y * flat);
      for (let i = 0; i < 8; i++) c.lineTo(-1.1 + (i + 1) * 0.29, (y + (i % 2 ? 0 : -0.42)) * flat);
    });
    if (kind === 10) pen.stroke(mark, 0.1, (c) => {
      for (let i = 0; i <= 34; i++) {
        const [r, a] = [0.05 + i * 0.017, i * 0.42];
        c.lineTo(0.08 + Math.cos(a) * r * 1.15, Math.sin(a) * r * Math.max(0.75, flat));
      }
    });
    if (kind === 11) {
      pen.disc(mark, -0.45, -flat * 0.15, 0.32, flat * 0.5);
      pen.disc(mark, 0.42, flat * 0.2, 0.42, flat * 0.52);
      pen.disc(second, 0.42, flat * 0.2, 0.18, flat * 0.24);
    }
    // Light from the upper left, a dark belly
    pen.form(withAlpha(look.ink, 0.2), (c) => {
      c.moveTo(-1.2, flat * 0.55);
      c.quadraticCurveTo(0.5, flat * 0.62, 1.2, -flat * 0.5);
      c.lineTo(1.3, flat * 1.3);
      c.lineTo(-1.2, flat * 1.3);
    }, 0);
    pen.stroke(withAlpha(look.pale, 0.6), 0.07, (c) => c.ellipse(0, 0.02, 0.84, flat * 0.76, 0, Math.PI * 1.1, Math.PI * 1.45));
  });
  face?.(pen);
}

// ── Those who live at the shore ─────────

function gull(pen: Pen, wing: string, open: boolean) {
  const { look } = pen;
  const white = toned(look, look.pale, 0.97);
  const beak = near(look, 42, 0.68);
  for (const x of [-0.02, 0.09]) pen.line(beak, 0.035, [x, -0.2], [x + 0.02, 0]);
  if (open) pen.blob(lerpColor(wing, look.pale, 0.25), [[0, -0.42], [-0.12, -0.8], [-0.5, -1.02], [-0.34, -0.66], [-0.22, -0.38]]);
  pen.blob(white, [[0.38, -0.72], [0.52, -0.6], [0.4, -0.36], [0.16, -0.14], [-0.22, -0.18], [-0.72, -0.34], [-0.36, -0.44], [0.06, -0.5], [0.18, -0.66]]);
  pen.blob(wing, [[0.12, -0.42], [0.06, -0.24], [-0.28, -0.22], [-0.86, -0.36], [-0.36, -0.44]]);
  pen.poly(beak, [[0.47, -0.67], [0.74, -0.58], [0.48, -0.55]]);
  pen.disc(look.ink, 0.38, -0.64, 0.034);
}

function crab(pen: Pen, color: string) {
  const { look } = pen;
  for (const side of [-1, 1]) for (const k of [0, 1, 2]) pen.limb(color, [[side * 0.26, -0.16], [side * (0.46 + k * 0.05), -0.24 + k * 0.08], [side * (0.52 + k * 0.06), k * 0.03]], [0.035, 0.03, 0.012]);
  for (const [x, y] of [[-0.5, -0.36], [0.62, -0.42]] as const) {
    pen.limb(color, [[Math.sign(x) * 0.28, -0.24], [x * 0.92, -0.2], [x, y]], [0.045, 0.045, 0.05]);
    pen.form(color, (c) => {
      c.moveTo(x, y);
      c.arc(x + 0.02, y - 0.12, 0.17, 0.4, Math.PI * 1.36);
      c.lineTo(x + 0.02, y - 0.12);
      c.closePath();
    });
  }
  for (const x of [-0.12, 0.12]) {
    pen.line(deep(look, color, 0.4), 0.04, [x, -0.34], [x, -0.48]);
    pen.disc(look.ink, x, -0.5, 0.055);
  }
  pen.blob(color, [[-0.36, -0.2], [-0.22, -0.38], [0.22, -0.38], [0.36, -0.2], [0.2, -0.06], [-0.2, -0.06]]);
  pen.arc(distinct(color, [look.ink, look.pale], 80), 0.03, 0, -0.24, 0.1, 0.3, Math.PI - 0.3);
}

/** A small bird that runs from the water */
function runner(pen: Pen, back: string, belly: string) {
  const { look } = pen;
  pen.line(look.ink, 0.05, [0, -0.3], [-0.22, -0.02]);
  pen.line(look.ink, 0.05, [0.06, -0.3], [0.2, 0]);
  pen.blob(belly, [[0.5, -0.78], [0.42, -0.5], [0.12, -0.26], [-0.3, -0.34], [-0.62, -0.54], [-0.1, -0.62], [0.26, -0.78]]);
  pen.blob(back, [[0.34, -0.86], [0.22, -0.68], [0.1, -0.44], [-0.34, -0.46], [-0.72, -0.58], [-0.1, -0.68], [0.2, -0.84]]);
  pen.line(look.ink, 0.045, [0.5, -0.72], [0.86, -0.64]);
  pen.disc(look.ink, 0.38, -0.74, 0.04);
}

function dog(pen: Pen, coat: string, ear: string) {
  const { look } = pen;
  pen.limb(coat, [[-0.34, -0.12], [-0.56, -0.26], [-0.6, -0.5]], [0.06, 0.05, 0.03]);
  pen.blob(coat, [[0.12, -0.66], [0.22, -0.3], [0.2, 0], [-0.36, 0], [-0.44, -0.24], [-0.14, -0.56]]);
  pen.box(coat, 0.08, -0.3, 0.12, 0.3, 0.05);
  pen.box(light(look, coat, 0.2), 0.08, -0.05, 0.2, 0.07, 0.03);
  pen.blob(coat, [[-0.1, -0.84], [0.16, -0.96], [0.36, -0.8], [0.62, -0.72], [0.6, -0.58], [0.3, -0.54], [0, -0.58]]);
  pen.blob(ear, [[0.02, -0.92], [-0.16, -0.8], [-0.2, -0.5], [-0.04, -0.54], [0.08, -0.76]]);
  pen.disc(look.ink, 0.6, -0.71, 0.05, 0.042);
  pen.disc(distinct(coat, [look.ink, look.pale], 80), 0.28, -0.76, 0.035, 0.045);
}

/** He sat down between the stones for a minute, long ago. Feet at y = 0, the top of the head at y = -1. */
function monk(pen: Pen, skin: string, robe: string) {
  const { look } = pen;
  const shade = deep(look, robe, 0.3);
  pen.blob(robe, [[-0.62, -0.02], [-0.66, -0.18], [-0.34, -0.3], [0.34, -0.3], [0.66, -0.18], [0.62, -0.02], [0, 0.02]]);
  pen.blob(robe, [[0, -0.64], [0.28, -0.58], [0.36, -0.2], [0.2, -0.06], [-0.2, -0.06], [-0.36, -0.2], [-0.28, -0.58]]);
  pen.form(shade, (c) => {
    c.moveTo(-0.24, -0.6);
    c.quadraticCurveTo(0.02, -0.3, 0.3, -0.18);
    c.lineTo(0.18, -0.08);
    c.quadraticCurveTo(-0.16, -0.26, -0.3, -0.5);
  }, 0);
  pen.curve(shade, 0.03, [[-0.56, -0.12], [-0.2, -0.2], [0.1, -0.08]]);
  for (const side of [-1, 1]) pen.limb(robe, [[side * 0.28, -0.54], [side * 0.42, -0.3], [side * 0.12, -0.2]], [0.08, 0.09, 0.07]);
  pen.ball(skin, 0, -0.19, 0.13, 0.07);
  pen.ball(skin, 0, -0.8, 0.2, 0.21);
  for (const side of [-1, 1]) pen.ball(skin, side * 0.2, -0.78, 0.035, 0.055);
  const feature = distinct(skin, [look.ink, look.pale], 55);
  for (const side of [-1, 1]) pen.arc(feature, 0.024, side * 0.075, -0.83, 0.036, 0.1, Math.PI - 0.1);
  pen.arc(feature, 0.022, 0.0, -0.76, 0.06, 0.3, Math.PI - 0.3);
}

/** Simple faces for a tower that is a family portrait: grandfather, mother, father, child, baby */
function pebbleFace(pen: Pen, who: number, flat: number, accent: string, base: string) {
  const { look } = pen;
  const feature = distinct(base, [look.ink, look.pale], 90);
  const y = -flat * 0.08;
  for (const side of [-1, 1]) {
    if (who === 0 || who === 4) pen.arc(feature, 0.07, side * 0.26, y - 0.04, 0.11, 0.1, Math.PI - 0.1);
    else pen.disc(feature, side * 0.26, y, 0.07, 0.1);
    pen.disc(withAlpha(accent, 0.6), side * 0.5, y + flat * 0.3, 0.13, 0.09);
  }
  if (who === 0 || who === 2) for (const side of [-1, 1]) pen.limb(who ? look.ink : look.pale, [[0, y + flat * 0.32], [side * 0.22, y + flat * 0.4], [side * 0.42, y + flat * 0.24]], [0.07, 0.08, 0.02]);
  else pen.arc(feature, 0.06, 0, y + flat * 0.16, 0.17, 0.3, Math.PI - 0.3);
  if (who === 1) for (const side of [-1, 1]) pen.line(feature, 0.05, [side * 0.33, y - 0.06], [side * 0.43, y - 0.14]);
}

const STANCES = {
  reach: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.24, -1.05], [0.3, -0.98]], feet: [[-0.1, 0], [0.08, 0]], mood: 'puff' },
  admire: { hip: [0, -0.46], neck: [-0.03, -0.78], hands: [[-0.13, -0.5], [0.13, -0.72]], feet: [[-0.08, 0], [0.08, 0]], nod: -0.25, mood: 'open' },
  kneel: { hip: [-0.06, -0.26], neck: [0.04, -0.57], hands: [[0.32, -0.42], [0.34, -0.34]], feet: [[-0.3, -0.03], [0.14, 0]], mood: 'smile' },
  carry: { hip: [0, -0.45], neck: [-0.05, -0.77], hands: [[0.2, -0.6], [0.2, -0.54]], feet: [[-0.16, 0], [0.14, 0]], mood: 'puff' },
  sit: { hip: [0, -0.07], neck: [-0.06, -0.39], hands: [[-0.2, -0.03], [0.22, -0.24]], feet: [[0.34, 0], [0.4, -0.01]], arms: [-1, 1], mood: 'shut' },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -1.04], [0.2, -1.06]], feet: [[-0.1, 0], [0.1, 0]], face: 0, mood: 'laugh' },
} satisfies Record<string, Pose>;

type Story = 'gull' | 'family' | 'crab' | 'monk' | 'builder' | 'dog' | 'admirer' | 'child' | 'carrier' | 'plain' | 'sitter';
const STORIES: readonly Story[] = ['monk', 'gull', 'builder', 'family', 'crab', 'admirer', 'gull', 'child', 'dog', 'sitter', 'carrier'];
const [ACROSS, DOWN] = [1.04, 0.74];

// scheme-mode: semantic — bg for the wet sand, toned foregrounds for stones, one strong colour for clothes and accents
export const pebbleTowerBalance: PatternGenerator = {
  name: 'pebble-tower-balance',
  displayName: 'Pebble Tower Balance',
  description:
    'Slim towers of banded and speckled pebbles stand on a mirror of wet sand. A gull has the last stone, one tower is a family portrait, a crab pulls at the lowest, a monk has forgotten how to leave the middle, and the tide stands still and watches.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const towerHeight = getParam(options, paramDefs, 'towerHeight');
    const count = Math.round(getParam(options, paramDefs, 'stones'));
    const shoreLife = getParam(options, paramDefs, 'shoreLife');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 112);
    const scene = rolls(forkRand(rand), 8);
    const placeAt = forkPlaces(rand);
    const stoneAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(scene[0] - 0.5) * ACROSS, (scene[1] - 0.5) * DOWN];

    const accent = single ? toned(look, look.brights[0], night ? 0.8 : 0.3) : toned(look, pick(look.brights, scene[2]), night ? 0.66 : 0.5);
    const seaHue = near(look, 205, night ? 0.34 : 0.62);
    const sand = night ? toned(look, lerpColor(bg, near(look, 32, 0.4), 0.42), single ? 0.13 : 0.2) : lerpColor(bg, near(look, 38, 0.82), single ? 0.1 : 0.2);
    const wet = night ? lerpColor(sand, seaHue, 0.35) : lerpColor(lerpColor(sand, ink, 0.08), seaHue, single ? 0.16 : 0.28);
    const sea = night ? lerpColor(sand, seaHue, 0.75) : lerpColor(wet, seaHue, 0.62);
    const foam = night ? lerpColor(sea, pale, 0.72) : lerpColor(pale, '#ffffff', 0.4);
    const quiet = (level: number, hue: number, amount: number) => toned(look, lerpColor(lerpColor(ink, pale, 0.55), near(look, hue, 0.55), single ? 0.4 : amount), level);
    const rocks = night
      ? [quiet(0.82, 30, 0.24), quiet(0.6, 215, 0.3), quiet(0.92, 40, 0.14), quiet(0.48, 20, 0.36), quiet(0.72, 160, 0.26), quiet(0.55, 280, 0.2)]
      : [quiet(0.5, 215, 0.3), quiet(0.76, 34, 0.3), quiet(0.28, 220, 0.24), quiet(0.62, 20, 0.36), quiet(0.9, 40, 0.14), quiet(0.42, 160, 0.28)];

    // ── Sand banks, wet sand and tongues of the sea, seen from a little above
    pen.flat(sand, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const reach = halfX + 0.4;
    const edge = (row: number, k: number, lift: number) => {
      const own = rolls(placeAt(row, 900 + k), 4);
      return (x: number) => lift + Math.sin(x * 1.1 + own[0] * TAU) * 0.075 + Math.sin(x * 2.3 + own[1] * TAU) * 0.035;
    };
    const steps = Math.ceil((reach * 2) / 0.12);
    const bankBetween = (upper: (x: number) => number, lower: (x: number) => number) => (c: Ctx) => {
      for (let i = 0; i <= steps; i++) c.lineTo(-reach + i * 0.12, upper(-reach + i * 0.12));
      for (let i = steps; i >= 0; i--) c.lineTo(-reach + i * 0.12, lower(-reach + i * 0.12));
      c.closePath();
    };
    const lineAlong = (at: (x: number) => number, color: string, w: number, lift = 0) => pen.stroke(color, w, (c) => {
      for (let i = 0; i <= steps; i++) c.lineTo(-reach + i * 0.12, at(-reach + i * 0.12) + lift);
    });
    const [firstRow, lastRow] = [Math.floor((-halfY - offY) / DOWN) - 1, Math.ceil((halfY + 1.4 * towerHeight - offY) / DOWN) + 1];
    const tides = Math.floor(scene[3] * 2);
    const seaRow = (row: number) => wrap(row + tides, 2) === 0;
    for (let row = firstRow; row <= lastRow; row++) {
      const y = offY + row * DOWN;
      if (y - DOWN > halfY + 0.5) continue;
      if (seaRow(row)) {
        const [a, b, c2, d] = [edge(row, 0, y - 0.3), edge(row, 1, y - 0.17), edge(row, 2, y + 0.18), edge(row, 3, y + 0.36)];
        pen.form(wet, bankBetween(a, d), 0);
        pen.form(sea, bankBetween(b, c2), 0);
        const bright = lerpColor(sea, foam, 0.45);
        for (const [k, t] of [0.25, 0.52, 0.78].entries()) pen.stroke(bright, 0.014, (c) => {
          for (let i = -Math.ceil(reach / 0.5); i * 0.5 < reach; i++) {
            const x = i * 0.5 + wrap(k * 0.618 + row * 0.3, 1) * 0.5;
            const w = 0.1 + wrap(i * 0.37 + k * 0.21, 1) * 0.16;
            const at = (q: number) => mix(b(q), c2(q), t);
            c.moveTo(x, at(x));
            c.quadraticCurveTo(x + w / 2, at(x + w / 2) - 0.018, x + w, at(x + w));
          }
        });
        lineAlong(b, foam, 0.018);
        lineAlong(c2, foam, 0.042);
        lineAlong(c2, lerpColor(wet, foam, 0.5), 0.012, 0.055);
      } else for (let i = -Math.ceil(reach / 0.21); i * 0.21 < reach; i++) {
        const [a, b] = rolls(placeAt(row, 400, i), 2);
        pen.disc(night ? light(look, sand, 0.08) : deep(look, sand, 0.16), i * 0.21 + a * 0.2, y - 0.1 + b * 0.36, 0.008 + a * 0.008, 0.006 + a * 0.005);
        if (a < 0.12) pen.disc(night ? light(look, sand, 0.2) : deep(look, sand, 0.3), i * 0.21, y + b * 0.3, 0.03, 0.017);
      }
    }

    // ── Towers from back to front
    const storyShift = Math.floor(scene[4] * STORIES.length);
    const stride = pick([2, 3, 4, 5], scene[5]);
    for (let row = firstRow; row <= lastRow; row++) {
      const y0 = offY + row * DOWN;
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      for (let col = Math.floor((-halfX - shift) / ACROSS) - 1; col <= Math.ceil((halfX - shift) / ACROSS) + 1; col++) {
        const own = rolls(placeAt(row, col), 16);
        const serial = col + row * stride;
        const x = shift + col * ACROSS + (own[0] - 0.5) * 0.3;
        const y = y0 + (own[1] - 0.5) * 0.18 + (seaRow(row) ? 0.02 : 0.06);
        const rank = wrap(col * 2 + row, 3);
        const story: Story = own[2] < shoreLife ? STORIES[wrap(serial + storyShift, STORIES.length)] : 'plain';
        const important = story === 'monk' || story === 'family' || story === 'builder';
        const depth = important ? 1.05 : [0.98, 0.72, 0.46][rank];
        const tall = 1.02 * depth * towerHeight * (0.9 + own[3] * 0.2);
        if (y - tall - 0.5 > halfY || y + 0.5 < -halfY) continue;

        // Build the tower from the ground: sizes shrink, and each stone sits a little off
        const wanted = Math.max(3, Math.round(count * (0.66 + depth * 0.34)));
        const heights = Array.from({ length: wanted }, (_, i) => (story === 'family' ? 1 : 0.65 + stoneAt(row, col, i, 7)() * 0.7) * (1.25 - (i / wanted) * 0.62));
        const sum = heights.reduce((a, b) => a + b, 0) + (story === 'monk' ? 2.6 : 0);
        let lift = 0;
        let sway = 0;
        const middle = Math.floor(wanted * 0.45);
        const stones: { x: number; y: number; rx: number; ry: number; tilt: number; pebble: Pebble }[] = [];
        let monkAt: { x: number; y: number; h: number } | undefined;
        for (let i = 0; i < wanted; i++) {
          const mine = rolls(stoneAt(row, col, i), 16);
          if (story === 'monk' && i === middle) {
            const h = (tall * 2.6) / sum;
            monkAt = { x: sway, y: -lift, h };
            lift += h;
          }
          const h = (tall * heights[i]) / sum;
          const wide = depth * (0.225 - (i / wanted) * 0.12) * (0.78 + mine[10] * 0.55);
          const rx = Math.max(h * 0.62, wide);
          const strong = mine[12] < 0.1;
          const base = strong ? accent : pick(rocks, mine[11]);
          const mark = distinct(base, mine[13] < 0.5 ? [lerpColor(base, pale, 0.72), lerpColor(base, ink, 0.6)] : [lerpColor(base, ink, 0.55), lerpColor(base, pale, 0.7)], 70);
          stones.push({ x: sway, y: -lift - h / 2, rx, ry: h / 2, tilt: (mine[14] - 0.5) * 0.26, pebble: { base, mark, second: mine[15] < 0.3 ? accent : lerpColor(mark, base, 0.45), kind: Math.floor(mine[15] * PEBBLE_KINDS), own: mine } });
          lift += h * 0.95;
          sway += (mine[9] - 0.5) * rx * 0.85;
          if (story !== 'monk' || i !== middle - 1) sway *= 0.94;
          else sway *= 0.6;
        }
        const mirror = seaRow(row);

        // The mirror picture in the wet, and the long shadow
        const darkness = withAlpha(ink, night ? 0.42 : 0.2);
        pen.form(darkness, (c) => {
          for (const s of [...stones, ...(monkAt ? [{ x: monkAt.x, y: monkAt.y - monkAt.h / 2, rx: monkAt.h * 0.4, ry: monkAt.h / 2 }] : [])]) {
            const [px, py] = [x + s.x - s.y * 0.72, y - s.y * -0.2];
            c.moveTo(px + s.rx * 0.9, py);
            c.ellipse(px, py, Math.max(s.rx * 0.8, s.ry * 1.1), s.rx * 0.24, 0.27, 0, TAU);
          }
        }, 0);
        if (mirror) for (const s of stones) pen.disc(withAlpha(s.pebble.base, 0.42), x + s.x, y - s.y * 0.36 + 0.015, s.rx * 0.94, s.ry * 0.36);

        // Somebody who stands behind the tower
        const cloth = distinct(accent, look.brights.map((color) => toned(look, color, night ? 0.6 : 0.42)), 60);
        const person = (px: number, py: number, size: number, stance: keyof typeof STANCES, k: number, turn = false, child = false, held?: (p: Pen) => void, hat = true) => {
          const crowd = placeAt(row, col, 60 + k);
          const wear = wearOf(look, crowd, sand, [accent, cloth, toned(look, accent, night ? 0.86 : 0.7)]);
          const hatRoll = crowd();
          wear.hat = !hat ? 'none' : hatRoll < 0.3 ? 'straw' : hatRoll < 0.45 ? 'cap' : hatRoll < 0.6 ? 'scarf' : 'none';
          wear.child = child;
          pen.disc(darkness, px + size * 0.2, py, size * 0.3, size * 0.05);
          pen.at(px, py, size, (p) => drawPerson(p, wear, STANCES[stance], held ? { held: [null, held] } : {}), 0, turn, 0.026);
        };
        const top = stones[stones.length - 1];
        const loose = (r: number, k: number) => (p: Pen) => p.at(0.03, -0.05, r, (q) => drawPebble(q, { base: pick(rocks, own[k]), mark: lerpColor(pick(rocks, own[k]), pale, 0.7), second: accent, kind: Math.floor(own[k + 1] * PEBBLE_KINDS), own }, 0.66), 0, false, 0.05);

        for (const [i, s] of stones.entries()) {
          if (monkAt && i === middle) pen.at(x + monkAt.x, y + monkAt.y, monkAt.h * 1.04, (p) => monk(p, look.skins[1], accent), 0, false, 0.022);
          pen.at(x + s.x, y + s.y, s.rx, (p) => {
            const flat = s.ry / s.rx;
            if (story === 'family') {
              const base = rocks[wrap(i + col, 3) === 0 ? 1 : wrap(i + col, 3) === 1 ? 4 : 3];
              drawPebble(p, { ...s.pebble, base, kind: 99 }, flat, i >= wanted - 5 || wanted < 6 ? (q) => pebbleFace(q, wrap(i - (wanted - 5), 5), flat, accent, base) : undefined);
            } else drawPebble(p, s.pebble, flat);
          }, s.tilt * (story === 'family' ? 0.4 : 1), false, 0.012 / s.rx);
        }

        const [topX, topY] = [x + top.x, y + top.y - top.ry];
        const small = depth;
        if (story === 'gull') pen.at(topX, topY + 0.01, 0.3 * mix(0.8, 1, small), (p) => gull(p, toned(look, lerpColor(ink, pale, 0.5), 0.55), own[6] < 0.4), 0, own[7] < 0.5, 0.035);
        if (story === 'family') pen.at(topX, topY + 0.02, 0.05, (p) => {
          p.poly(accent, [[-1, -0.1], [-1, -1.5], [0, -0.7], [1, -1.5], [1, -0.1], [0, -0.55]]);
        }, 0, false, 0.14);
        if (story === 'crab') {
          const low = stones[0];
          pen.at(x - low.rx - 0.16, y + 0.05, 0.3, (p) => crab(p, accent), 0.06, false, 0.035);
          for (const k of [0, 1, 2]) pen.line(withAlpha(ink, 0.5), 0.01, [x - low.rx - 0.36 - k * 0.01, y - 0.14 + k * 0.06], [x - low.rx - 0.44 - k * 0.02, y - 0.15 + k * 0.07]);
        }
        const side = own[8] < 0.5 ? -1 : 1;
        const beside = stones[0].rx + 0.17;
        if (story === 'builder') {
          person(x - side * beside, y + 0.07, 0.5, 'reach', 0, side < 0, false, loose(0.09, 9));
          person(x + side * (beside + 0.02), y + 0.12, 0.3, 'cheer', 1, false, true);
        }
        if (story === 'admirer') person(x + side * (beside + 0.02), y + 0.08, 0.46, 'admire', 2, side > 0);
        if (story === 'child') person(x + side * (beside + 0.04), y + 0.1, 0.36, 'kneel', 3, side > 0, true, loose(0.09, 10));
        if (story === 'carrier') person(x + side * (beside + 0.06), y + 0.1, 0.46, 'carry', 4, side > 0, false, loose(0.17, 11));
        if (story === 'sitter') person(x + side * (beside + 0.06), y + 0.12, 0.46, 'sit', 5, side > 0);
        if (story === 'dog') pen.at(x + side * (beside + 0.06), y + 0.09, 0.32, (p) => dog(p, rocks[own[12] < 0.5 ? 1 : 4], deep(look, accent, 0.25)), 0, side > 0, 0.035);

        // Birds, single pebbles, and the tide that looks out of the water
        if (own[13] < 0.4 * shoreLife + 0.1) for (const k of [0, 1, 2]) pen.at(x + 0.33 + k * 0.1, y + 0.2 - (k % 2) * 0.05, 0.1, (p) => runner(p, toned(look, rocks[3], 0.4), pale), 0, own[14] < 0.5, 0.05);
        else pen.at(x + 0.36, y + 0.16, 0.05, (p) => drawPebble(p, { base: pick(rocks, own[14]), mark: lerpColor(pick(rocks, own[14]), pale, 0.6), second: accent, kind: Math.floor(own[15] * PEBBLE_KINDS), own }, 0.6), 0, false, 0.2);
        if (mirror && wrap(col + Math.floor(row / 2), 3) === 1 && own[4] < 0.35 + shoreLife * 0.65) {
          const [tx, ty] = [x + ACROSS * 0.46, y0 + 0.02];
          pen.at(tx, ty, 0.2, (p) => {
            const water = lerpColor(sea, near(look, 205, night ? 0.5 : 0.42), 0.55);
            p.form(water, (c) => {
              c.moveTo(-1.5, 0.3);
              c.quadraticCurveTo(-0.9, 0.2, -0.75, -0.4);
              c.bezierCurveTo(-0.6, -1.3, 0.55, -1.35, 0.85, -0.65);
              c.bezierCurveTo(0.95, -0.35, 0.6, -0.3, 0.56, -0.5);
              c.quadraticCurveTo(0.5, 0.2, 1.4, 0.3);
              c.closePath();
            });
            p.curve(foam, 0.13, [[-0.72, -0.5], [-0.35, -1.02], [0.3, -1.08], [0.76, -0.72], [0.74, -0.46]]);
            p.curve(foam, 0.07, [[-1.3, 0.3], [-0.4, 0.2], [0.4, 0.28], [1.3, 0.3]]);
            const eye = distinct(water, [ink, pale], 90);
            for (const ex of [-0.2, 0.2]) p.disc(eye, ex, -0.42, 0.08, 0.12);
            p.disc(eye, 0.02, -0.12, 0.07, 0.055);
          }, 0, own[5] < 0.5, 0.05);
        }
      }
    }
    ctx.restore();
  },
};
