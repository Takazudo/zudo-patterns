import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'umbrellaSize', label: 'Umbrella Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'canopyDesigns', label: 'Canopy Designs', min: 3, max: 14, step: 1, defaultValue: 14 },
  { type: 'slider', key: 'gaps', label: 'Gaps', min: 0, max: 1, step: 0.05, defaultValue: 0.4 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

/** Hair and hats behind, face, hair and hats in front. The head has a radius of one. */
function drawHead(pen: Pen, { skin, hair, style, hat, hatColor }: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor'>, face: number, mood: Mood = 'smile', gaze = 0) {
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
  const [cx, gap] = front ? [gaze * 0.24, 0.36] : [0.5, 0.24];
  const cheek = lerpColor(skin, look.single ? look.ink : near(look, 8, 0.5), 0.24);
  for (const side of [-1, 1]) {
    const x = cx + side * gap;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, x, mood === 'sleep' ? -0.06 : 0.08, 0.14, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(feature, x, 0, 0.09, 0.125);
    if (front || side < 0) pen.disc(cheek, front ? side * 0.6 + gaze * 0.14 : 0.12, 0.36, mood === 'puff' ? 0.28 : 0.19, mood === 'puff' ? 0.24 : 0.13);
  }
  if (style !== 6 || mood !== 'smile') {
    const [mx, my] = [front ? gaze * 0.24 : 0.54, 0.4];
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

// ── Paints ─────────

/** Named tones. A palette with one colour gets steps between dark and light instead. */
interface Paints {
  red: string;
  orange: string;
  coral: string;
  gold: string;
  lime: string;
  green: string;
  teal: string;
  blue: string;
  plum: string;
  pink: string;
  brown: string;
  wood: string;
  cream: string;
  white: string;
  grey: string;
  line: string;
  /** Strong tones for clothes and paint, next to each other always different */
  gay: readonly string[];
}

function paintsOf(look: Look): Paints {
  const { ink, pale, single } = look;
  const tone = (hue: number, level: number, alone: number) => (single ? lerpColor(ink, pale, alone) : near(look, hue, level));
  const white = single ? pale : lerpColor(pale, '#ffffff', 0.45);
  const [red, gold, blue, green, plum, coral, teal] = [tone(4, 0.5, 0.42), tone(44, 0.72, 0.82), tone(212, 0.4, 0.3), tone(140, 0.46, 0.55), tone(300, 0.42, 0.36), tone(18, 0.66, 0.7), tone(180, 0.56, 0.62)];
  return {
    red,
    orange: tone(22, 0.62, 0.66),
    coral,
    gold,
    lime: tone(80, 0.7, 0.78),
    green,
    teal,
    blue,
    plum,
    pink: tone(350, 0.72, 0.74),
    brown: tone(22, 0.34, 0.3),
    wood: tone(32, 0.56, 0.58),
    cream: single ? lerpColor(ink, pale, 0.92) : lerpColor(near(look, 42, 0.88), pale, 0.5),
    white,
    grey: lerpColor(ink, pale, 0.52),
    line: single ? ink : lerpColor(ink, near(look, 20, 0.2), 0.3),
    gay: [red, gold, blue, coral, green, white, plum, teal],
  };
}
type Box = readonly [number, number, number, number];

/** Fills a box with a bold design; `size` is one repeat. Use it inside a clip. */
function clothFill(pen: Pen, design: number, [x0, y0, x1, y1]: Box, size: number, base: string, mark: string, second: string) {
  const { ctx } = pen;
  pen.flat(base, x0, y0, x1 - x0, y1 - y0);
  const [c0, c1, r0, r1] = [Math.floor(x0 / size), Math.ceil(x1 / size), Math.floor(y0 / size), Math.ceil(y1 / size)];
  const paint = (color: string, trace: (x: number, y: number, odd: boolean) => void) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) trace(c * size, r * size, wrap(r + c, 2) === 1);
    ctx.fill();
  };
  const spot = (x: number, y: number, r: number) => {
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  };
  const rhomb = (x: number, y: number, w: number, h: number) => {
    ctx.moveTo(x, y - h);
    ctx.lineTo(x + w, y);
    ctx.lineTo(x, y + h);
    ctx.lineTo(x - w, y);
    ctx.closePath();
  };
  const bands = (color: string, from: number, high: number, trace: (y: number) => void) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = high * size;
    ctx.lineJoin = 'miter';
    ctx.lineCap = 'butt';
    ctx.beginPath();
    for (let r = r0 - 1; r <= r1; r++) trace((r + from) * size);
    ctx.stroke();
  };
  const s = size;
  if (design === 0) {
    paint(mark, (x) => ctx.rect(x, y0, s * 0.5, y1 - y0));
    paint(second, (x) => ctx.rect(x + s * 0.68, y0, s * 0.12, y1 - y0));
  } else if (design === 1) paint(mark, (x, y, odd) => odd && ctx.rect(x, y, s, s));
  else if (design === 2) paint(mark, (x, y) => spot(x + (wrap(Math.round(y / s), 2) ? s * 0.5 : 0), y, s * 0.3));
  else if (design === 3) {
    for (const [color, from] of [[mark, 0.2], [second, 0.7]] as const) bands(color, from, 0.24, (y) => {
      for (let c = c0 * 2; c <= c1 * 2 + 1; c++) ctx[c === c0 * 2 ? 'moveTo' : 'lineTo']((c * s) / 2, y + (wrap(c, 2) ? s * 0.4 : 0));
    });
  } else if (design === 4) {
    paint(mark, (x, y, odd) => odd && rhomb(x, y, s, s));
    paint(second, (x, y, odd) => odd && rhomb(x, y, s * 0.4, s * 0.4));
  } else if (design === 5) {
    paint(mark, (x, y, odd) => {
      if (odd) for (let i = 0; i < 5; i++) spot(...polar(s * 0.34, i * 1.257, x, y), s * 0.27);
    });
    paint(second, (x, y, odd) => spot(x, y, odd ? s * 0.22 : s * 0.12));
  } else if (design === 6) {
    paint(mark, (_x, y) => ctx.rect(x0, y, x1 - x0, s * 0.45));
    paint(second, (_x, y) => ctx.rect(x0, y + s * 0.64, x1 - x0, s * 0.14));
  } else if (design === 7) {
    for (const [color, r] of [[mark, 0.5], [base, 0.36], [second, 0.2]] as const) paint(color, (x, y) => {
      const left = x + (wrap(Math.round(y / s), 2) ? s * 0.5 : 0);
      ctx.moveTo(left + s * r, y);
      ctx.arc(left, y, s * r, 0, Math.PI);
    });
  } else if (design === 8) {
    paint(withAlpha(mark, 0.6), (x) => ctx.rect(x, y0, s * 0.45, y1 - y0));
    paint(withAlpha(mark, 0.6), (_x, y) => ctx.rect(x0, y, x1 - x0, s * 0.45));
    paint(second, (x) => ctx.rect(x + s * 0.68, y0, s * 0.1, y1 - y0));
    paint(second, (_x, y) => ctx.rect(x0, y + s * 0.68, x1 - x0, s * 0.1));
  } else if (design === 9) {
    paint(mark, (x, y) => {
      ctx.moveTo(x, y + s * 0.92);
      ctx.lineTo(x + s * 0.5, y + s * 0.1);
      ctx.lineTo(x + s, y + s * 0.92);
      ctx.closePath();
    });
    paint(second, (x, y) => spot(x + s * 0.5, y + s * 0.68, s * 0.13));
  } else if (design === 10) {
    for (const [color, from, high] of [[mark, 0.25, 0.3], [second, 0.72, 0.12]] as const) bands(color, from, high, (y) => {
      ctx.moveTo(c0 * s, y);
      for (let c = c0; c <= c1; c++) ctx.bezierCurveTo((c + 0.3) * s, y - s * 0.36, (c + 0.7) * s, y + s * 0.36, (c + 1) * s, y);
    });
  } else if (design === 11) {
    for (const [color, r] of [[mark, 0.62], [base, 0.44], [second, 0.26]] as const) paint(color, (x, y, odd) => odd && spot(x, y, s * r));
  } else if (design === 12) {
    paint(mark, (x, y, odd) => {
      if (!odd) return;
      for (const side of [-1, 1]) {
        ctx.moveTo(x, y + s * 0.5);
        ctx.quadraticCurveTo(x + side * s * 0.7, y + s * 0.3, x + side * s * 0.6, y - s * 0.5);
        ctx.quadraticCurveTo(x + side * s * 0.05, y - s * 0.3, x, y + s * 0.5);
      }
    });
    paint(second, (x, y, odd) => spot(x, y - (odd ? s * 0.45 : 0), s * 0.14));
  } else {
    paint(mark, (x, y, odd) => {
      if (!odd) return;
      ctx.moveTo(x, y + s * 0.55);
      ctx.bezierCurveTo(x - s, y - s * 0.1, x - s * 0.4, y - s * 0.7, x, y - s * 0.22);
      ctx.bezierCurveTo(x + s * 0.4, y - s * 0.7, x + s, y - s * 0.1, x, y + s * 0.55);
    });
    paint(second, (x, y, odd) => !odd && spot(x, y, s * 0.13));
  }
}

/** Base, mark and second colour of the k-th cloth */
function clothTones({ gay, white, line }: Paints, k: number, shift: number): readonly [string, string, string] {
  const at = (i: number) => gay[wrap(i, gay.length)];
  const base = at(k + shift);
  const mark = distinct(base, [at(k * 3 + shift + 1), at(k + shift + 2), white, line], 100);
  return [base, mark, distinct(mark, [at(k * 5 + shift + 3), white, line], 90)];
}

// ── Animals ─────────

type Beast = 'dog' | 'fox' | 'hare' | 'bear' | 'mouse' | 'owl' | 'squirrel' | 'deer' | 'bird' | 'frog' | 'sheep' | 'goat' | 'pig' | 'cat' | 'otter';
type Feel = 'awake' | 'happy' | 'sleep' | 'open' | 'sad' | 'cross';

interface Fur {
  kind: Beast;
  fur: string;
  /** Muzzle, belly and cheeks */
  soft: string;
  /** Ears, marks, horns */
  dark: string;
}

/** The head of an animal from the front, radius one */
function beastHead(pen: Pen, { kind, fur, soft, dark }: Fur, feel: Feel, { pink, gold, line }: Paints) {
  const { look } = pen;
  const both = (draw: (s: number) => void) => [-1, 1].forEach(draw);
  if (kind === 'hare') both((s) => pen.at(s * 0.36, -0.7, 1, (p) => {
    p.ball(fur, 0, -0.7, 0.26, 0.85);
    p.disc(pink, 0, -0.64, 0.12, 0.6);
  }, s * 0.16));
  else if (kind === 'bear' || kind === 'otter') both((s) => {
    const r = kind === 'bear' ? 0.34 : 0.22;
    pen.ball(fur, s * 0.74, -0.68, r);
    pen.disc(dark, s * 0.74, -0.66, r * 0.55);
  });
  else if (kind === 'mouse') both((s) => {
    pen.ball(fur, s * 0.84, -0.72, 0.56);
    pen.disc(pink, s * 0.84, -0.7, 0.36);
  });
  else if (kind === 'fox' || kind === 'cat') both((s) => {
    pen.poly(fur, [[s * 0.18, -0.72], [s * 0.84, -1.44], [s * 1, -0.2]]);
    pen.facet(kind === 'fox' ? dark : pink, [s * 0.46, -0.84], [s * 0.78, -1.2], [s * 0.84, -0.6]);
  });
  else if (kind === 'squirrel') both((s) => {
    pen.blob(fur, [[s * 0.3, -0.7], [s * 0.62, -1.62], [s * 0.88, -0.5]]);
    pen.limb(dark, [[s * 0.6, -1.3], [s * 0.7, -1.68]], [0.09, 0.02], 0);
  });
  else if (kind === 'deer' || kind === 'goat' || kind === 'sheep') both((s) => {
    pen.at(s * 0.8, -0.34, 1, (p) => {
      p.ball(kind === 'sheep' ? dark : fur, s * 0.4, 0, 0.46, 0.2);
      p.disc(pink, s * 0.42, 0.02, 0.28, 0.09);
    }, s * (kind === 'deer' ? -0.35 : 0.25));
    if (kind === 'goat') pen.limb(dark, [[s * 0.3, -0.8], [s * 0.5, -1.4], [s * 0.86, -1.6]], [0.17, 0.12, 0.03]);
  });
  else if (kind === 'owl') both((s) => pen.poly(fur, [[s * 0.2, -0.8], [s * 0.86, -1.3], [s * 0.96, -0.3]]));
  else if (kind === 'pig') both((s) => pen.poly(dark, [[s * 0.3, -0.8], [s * 0.96, -1.1], [s * 0.86, -0.4]]));
  else if (kind === 'frog') both((s) => pen.ball(fur, s * 0.52, -0.7, 0.36));
  else if (kind === 'bird') for (const [x, y] of [[-0.24, -1.4], [0.04, -1.5], [0.3, -1.36]]) pen.limb(dark, [[0, -0.8], [x, y]], [0.12, 0.05]);

  const narrow = kind === 'deer' || kind === 'goat';
  const skull: Dot[] = narrow
    ? [[0, -0.94], [0.66, -0.74], [0.76, -0.1], [0.56, 0.6], [0.44, 1.08], [0, 1.24], [-0.44, 1.08], [-0.56, 0.6], [-0.76, -0.1], [-0.66, -0.74]]
    : kind === 'fox' || kind === 'mouse'
      ? [[0, -0.86], [0.66, -0.74], [1.02, -0.14], [0.74, 0.46], [0.2, 0.96], [-0.2, 0.96], [-0.74, 0.46], [-1.02, -0.14], [-0.66, -0.74]]
      : kind === 'frog'
        ? [[0, -0.6], [0.8, -0.56], [1.16, 0.1], [0.8, 0.72], [0, 0.88], [-0.8, 0.72], [-1.16, 0.1], [-0.8, -0.56]]
        : [[0, -0.94], [0.66, -0.78], [1, -0.16], [0.94, 0.42], [0.58, 0.84], [0, 0.96], [-0.58, 0.84], [-0.94, 0.42], [-1, -0.16], [-0.66, -0.78]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  const face = kind === 'sheep' ? dark : fur;
  pen.form(face, trace);
  pen.clip(trace, () => {
    if (kind === 'fox') both((s) => pen.blob(soft, [[0, 0.3], [s * 0.5, 0.06], [s * 1.2, 0.2], [s * 0.6, 1.2], [0, 1.2]], 0));
    else if (kind === 'owl') both((s) => pen.disc(soft, s * 0.42, -0.06, 0.52, 0.56));
    else if (kind === 'bird') pen.disc(soft, 0, 0.8, 0.8, 0.6);
    else if (kind === 'frog') pen.disc(soft, 0, 0.9, 0.9, 0.44);
    else if (kind === 'dog') {
      pen.disc(dark, 0.5, -0.24, 0.44, 0.48);
      pen.disc(soft, 0, 0.5, 0.5, 0.5);
      pen.facet(soft, [-0.12, -1], [0.12, -1], [0.24, 0.4], [-0.24, 0.4]);
    } else if (kind === 'squirrel') both((s) => pen.disc(soft, s * 0.34, 0.46, 0.46, 0.38));
    else if (narrow) pen.disc(soft, 0, 0.96, 0.5, 0.42);
    else if (kind !== 'sheep' && kind !== 'pig') pen.disc(soft, 0, 0.44, 0.5, 0.42);
  });
  if (kind === 'sheep') for (const [x, y, r] of [[-0.6, -0.66, 0.34], [-0.22, -0.9, 0.38], [0.24, -0.9, 0.38], [0.62, -0.66, 0.34], [0, -0.62, 0.3]]) pen.ball(fur, x, y, r);
  if (kind === 'dog') both((s) => pen.limb(dark, [[s * 0.66, -0.74], [s * 1.12, -0.42], [s * 1.16, 0.3]], [0.18, 0.28, 0.2]));

  // Eyes
  const mark = distinct(face, [look.ink, look.pale], 90);
  const [ex, ey] = kind === 'frog' ? [0.52, -0.74] : narrow ? [0.4, -0.12] : [0.42, -0.1];
  both((s) => {
    const x = s * ex;
    if (kind === 'owl' && feel !== 'sleep' && feel !== 'happy') {
      pen.ball(gold, x, ey, 0.3, 0.3, 0, 0.06);
      pen.disc(look.ink, x, ey, 0.16);
      pen.disc(look.pale, x - 0.06, ey - 0.07, 0.06);
    } else if (feel === 'happy' || feel === 'sleep') pen.arc(kind === 'owl' ? distinct(soft, [look.ink, look.pale]) : mark, 0.12, x, ey + (feel === 'happy' ? 0.08 : -0.08), 0.19, feel === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, feel === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
    else {
      pen.disc(mark, x, ey, 0.14, 0.18);
      pen.disc(face, x - 0.05, ey - 0.07, 0.05);
    }
    if (feel === 'sad' || feel === 'cross') pen.line(mark, 0.1, [s * (ex - 0.22), ey - (feel === 'sad' ? 0.42 : 0.24)], [s * (ex + 0.2), ey - (feel === 'sad' ? 0.26 : 0.42)]);
    if (kind !== 'owl' && kind !== 'sheep' && !narrow) pen.disc(lerpColor(face, pink, 0.6), s * 0.72, 0.28, 0.16, 0.11);
  });
  // Nose and mouth
  if (kind === 'owl' || kind === 'bird') {
    pen.poly(gold, [[-0.2, 0.08], [0, -0.04], [0.2, 0.08], [0, 0.48]]);
    if (feel === 'open') pen.poly(gold, [[-0.14, 0.5], [0.14, 0.5], [0, 0.72]]);
    return;
  }
  const low = narrow ? 0.86 : kind === 'fox' || kind === 'mouse' ? 0.62 : kind === 'frog' ? 0.1 : 0.3;
  const under = kind === 'sheep' || kind === 'pig' ? face : soft;
  const lip = distinct(under, [line, look.ink, look.pale], 90);
  if (kind === 'pig') {
    pen.ball(pink, 0, 0.3, 0.38, 0.28);
    both((s) => pen.disc(lip, s * 0.13, 0.3, 0.06, 0.09));
  } else if (kind !== 'frog') pen.disc(kind === 'hare' ? pink : lip, 0, low, kind === 'dog' || kind === 'bear' || kind === 'deer' ? 0.23 : 0.16, 0.13);
  const my = kind === 'frog' ? 0.3 : low + (kind === 'pig' ? 0.38 : 0.14);
  if (feel === 'open') {
    pen.disc(look.ink, 0, my + 0.16, 0.2, 0.2);
    pen.disc(pink, 0, my + 0.26, 0.12, 0.09);
  } else if (feel === 'sad' || feel === 'cross') pen.arc(lip, 0.08, 0, my + 0.28, 0.2, Math.PI * 1.15, Math.PI * 1.85);
  else if (kind === 'frog') pen.arc(mark, 0.09, 0, -0.16, 0.72, 0.18 * Math.PI, 0.82 * Math.PI);
  else pen.curve(lip, 0.08, [[-0.26, my + 0.08], [-0.13, my + 0.16], [0, my], [0.13, my + 0.16], [0.26, my + 0.08]]);
  if (kind === 'hare' || kind === 'squirrel' || kind === 'mouse') pen.box(look.pale, -0.1, my + 0.14, 0.2, 0.18, 0.04, 0.04);
  if (kind === 'goat') pen.limb(soft, [[0, 1.16], [0.04, 1.66]], [0.2, 0.03]);
  if (kind === 'cat' || kind === 'mouse' || kind === 'otter') both((s) => {
    for (const k of [-1, 1]) pen.line(lip, 0.035, [s * 0.46, 0.5 + k * 0.07], [s * 1.12, 0.46 + k * 0.17]);
  });
}

/** Fur colours for an animal, taken from the palette */
function furOfKind(look: Look, paints: Paints, kind: Beast, roll: number): Fur {
  const { orange, grey, brown, cream, white, green, blue, wood, pink, line, gold, red, teal } = paints;
  const k = Math.floor(roll * 3);
  const choose = (...list: string[]) => list[k % list.length];
  if (kind === 'fox') return { kind, fur: orange, soft: white, dark: line };
  if (kind === 'frog') return { kind, fur: choose(green, teal), soft: lerpColor(green, white, 0.6), dark: line };
  if (kind === 'sheep') return { kind, fur: white, soft: cream, dark: lerpColor(look.ink, look.pale, 0.24) };
  if (kind === 'pig') return { kind, fur: pink, soft: pink, dark: lerpColor(pink, line, 0.2) };
  if (kind === 'bird') return { kind, fur: choose(blue, red, gold), soft: cream, dark: choose(teal, orange, brown) };
  if (kind === 'owl') return { kind, fur: choose(brown, grey, wood), soft: cream, dark: line };
  if (kind === 'mouse') return { kind, fur: choose(lerpColor(grey, white, 0.2), wood), soft: white, dark: grey };
  if (kind === 'squirrel') return { kind, fur: choose(orange, lerpColor(orange, brown, 0.55), lerpColor(orange, red, 0.4)), soft: cream, dark: brown };
  if (kind === 'dog') return { kind, fur: choose(cream, wood, white), soft: white, dark: choose(brown, brown, line) };
  if (kind === 'hare') return { kind, fur: choose(cream, wood, lerpColor(grey, white, 0.4)), soft: white, dark: brown };
  if (kind === 'goat') return { kind, fur: choose(white, wood, cream), soft: cream, dark: brown };
  return { kind, fur: choose(wood, brown, lerpColor(brown, wood, 0.5)), soft: cream, dark: brown };
}

type Tone3 = readonly [string, string, string];
type Kind = 'umbrella' | 'tuba' | 'cake' | 'couple' | 'duck' | 'dog' | 'drum' | 'face';

interface Place {
  x: number;
  y: number;
  /** Size in the crowd */
  far: number;
  turn: number;
  kind: Kind;
}

const RIBS = 8;
const STEPS = 48;

/** A canopy from above, pressed by its neighbours. Its designs follow the pressed shape. */
class Canopy {
  readonly reach: number[] = [];
  constructor(readonly place: Place, near: readonly Place[], wide: number, readonly steps: number) {
    const { x, y, far, turn } = place;
    for (let i = 0; i < steps; i++) {
      const a = turn + (i / steps) * TAU;
      const [cx, cy] = [Math.cos(a), Math.sin(a)];
      let r = far * wide;
      for (const other of near) {
        const [dx, dy] = [other.x - x, other.y - y];
        const along = dx * cx + dy * cy;
        if (along <= 0.01) continue;
        const d = dx * dx + dy * dy;
        r = Math.min(r, (d + far * far - other.far * other.far) / 2 / along);
      }
      // The cloth hangs in a little between two ribs
      const hang = Math.abs(((i / steps) * RIBS) % 1 - 0.5) * 2;
      this.reach.push(r * (0.925 + 0.06 * hang ** 1.6));
    }
  }
  /** `a` in turns from the first rib, `f` from the tip (0) to the hem (1) */
  at(a: number, f: number): Dot {
    const i = wrap(a, 1) * this.steps;
    const low = Math.floor(i) % this.steps;
    const r = mix(this.reach[low], this.reach[(low + 1) % this.steps], i - Math.floor(i));
    return polar(r * f, this.place.turn + a * TAU, this.place.x, this.place.y);
  }
  ring(c: Ctx, f: number) {
    for (let i = 0; i < this.steps; i++) c.lineTo(...this.at(i / this.steps, f));
    c.closePath();
  }
  wedge(c: Ctx, from: number, to: number, low: number, high: number) {
    const n = Math.max(2, Math.round((to - from) * this.steps));
    for (let i = 0; i <= n; i++) c[i ? 'lineTo' : 'moveTo'](...this.at(mix(from, to, i / n), high));
    if (low > 0) for (let i = n; i >= 0; i--) c.lineTo(...this.at(mix(from, to, i / n), low));
    else c.lineTo(...this.at(0, 0));
    c.closePath();
  }
}

function drawCanopy(pen: Pen, canopy: Canopy, design: number, [base, mark, second]: Tone3) {
  const { look, pixel } = pen;
  const { place } = canopy;
  const many = (color: string, count: number, trace: (c: Ctx, i: number) => void) => pen.form(color, (c) => {
    for (let i = 0; i < count; i++) trace(c, i);
  }, 0);
  const petal = (c: Ctx, a: number, low: number, high: number, wide: number) => {
    c.moveTo(...canopy.at(a, low));
    c.quadraticCurveTo(...canopy.at(a - wide, mix(low, high, 0.62)), ...canopy.at(a, high));
    c.quadraticCurveTo(...canopy.at(a + wide, mix(low, high, 0.62)), ...canopy.at(a, low));
  };
  const dots = (color: string, count: number, f: number, r: number, off = 0) => many(color, count, (c, i) => {
    const [x, y] = canopy.at((i + off) / count, f);
    c.moveTo(x + r, y);
    c.arc(x, y, r, 0, TAU);
  });
  pen.form(base, (c) => canopy.ring(c, 1));
  if (design === 0) many(mark, RIBS / 2, (c, i) => canopy.wedge(c, (i * 2) / RIBS, (i * 2 + 1) / RIBS, 0, 1));
  else if (design === 1) for (const [color, f] of [[mark, 0.84], [base, 0.62], [second, 0.42], [base, 0.2]] as const) pen.form(color, (c) => canopy.ring(c, f), 0);
  else if (design === 2) {
    dots(mark, 8, 0.78, 0.066);
    dots(mark, 8, 0.5, 0.054, 0.5);
    dots(second, 4, 0.24, 0.036);
  } else if (design === 3) {
    many(mark, RIBS, (c, i) => petal(c, (i + 0.5) / RIBS, 0.1, 0.94, 0.07));
    dots(second, 1, 0, 0.1);
  } else if (design === 4) many(mark, RIBS, (c, i) => {
    for (let k = 0; k <= 6; k++) c[k ? 'lineTo' : 'moveTo'](...canopy.at((i + k * 0.13) / RIBS, k / 6));
    for (let k = 6; k >= 0; k--) c.lineTo(...canopy.at((i + 0.5 + k * 0.13) / RIBS, k / 6));
    c.closePath();
  });
  else if (design === 5) for (let k = 0; k < 4; k++) many(k === 3 ? second : mark, RIBS, (c, i) => canopy.wedge(c, (i + (k % 2) * 0.5) / RIBS, (i + 0.5 + (k % 2) * 0.5) / RIBS, 0.08 + k * 0.23, 0.31 + k * 0.23));
  else if (design === 6) for (const [color, f, d] of [[mark, 0.92, 0.2], [base, 0.7, 0.2], [second, 0.5, 0.16]] as const) pen.form(color, (c) => {
    for (let i = 0; i < RIBS * 2; i++) c.lineTo(...canopy.at(i / RIBS / 2, i % 2 ? f - d : f));
    c.closePath();
  }, 0);
  else if (design === 7) {
    // One panel has been mended with another cloth
    many(mark, 1, (c) => canopy.wedge(c, 1 / RIBS, 2 / RIBS, 0, 1));
    many(second, 1, (c) => canopy.wedge(c, 0, 1, 0.86, 0.94));
    dots(second, 3, 0.55, 0.05, 0.2);
  } else if (design === 8) {
    pen.form(mark, (c) => {
      for (let i = 0; i < RIBS * 2; i++) c.lineTo(...canopy.at(i / RIBS / 2, i % 2 ? 0.4 : 0.92));
      c.closePath();
    }, 0);
    dots(second, RIBS, 0.78, 0.04, 0.5);
    dots(base, 1, 0, 0.1);
  } else if (design === 9) {
    pen.clip((c) => canopy.ring(c, 1), () => pen.at(place.x, place.y, 1, (p) => clothFill(p, 8, [-0.8, -0.8, 0.8, 0.8], 0.27, base, mark, second), place.turn));
  } else if (design === 10) for (const [k, f] of [0.96, 0.7, 0.44].entries()) dots(k % 2 ? second : mark, RIBS, f - 0.15, 0.125 - k * 0.026, k % 2 ? 0.5 : 0);
  else if (design === 11) {
    // Half a lemon
    pen.form(mark, (c) => canopy.ring(c, 0.86), 0);
    many(second, RIBS, (c, i) => canopy.wedge(c, (i + 0.09) / RIBS, (i + 0.91) / RIBS, 0.13, 0.76));
  } else if (design === 12) many(mark, RIBS, (c, i) => {
    const a = (i + 0.5) / RIBS;
    c.moveTo(...canopy.at(a, 0.36));
    c.bezierCurveTo(...canopy.at(a - 0.075, 0.7), ...canopy.at(a - 0.05, 0.96), ...canopy.at(a, 0.78));
    c.bezierCurveTo(...canopy.at(a + 0.05, 0.96), ...canopy.at(a + 0.075, 0.7), ...canopy.at(a, 0.36));
  });
  else {
    many(mark, 1, (c) => canopy.wedge(c, 0, 0.5, 0, 1));
    many(second, 2, (c, i) => petal(c, 0.25 + i * 0.5, 0.2, 0.8, 0.09));
  }
  // Panels rise and fall, ribs and the tip
  if (pixel > 36) many(withAlpha(look.ink, 0.11), RIBS, (c, i) => canopy.wedge(c, i / RIBS, (i + 0.5) / RIBS, 0, 1));
  if (pixel > 44) pen.stroke(withAlpha(look.ink, 0.5), 0.012, (c) => {
    for (let i = 0; i < RIBS / 2; i++) {
      c.moveTo(...canopy.at(i / RIBS, 1));
      c.lineTo(...canopy.at(0, 0));
      c.lineTo(...canopy.at(i / RIBS + 0.5, 1));
    }
  });
  pen.ball(distinct(base, [second, look.ink, look.pale], 90), place.x, place.y, 0.034);
}

// scheme-mode: semantic — bg tints the wet street, all foreground colours are umbrellas
export const paradeUmbrellaCrush: PatternGenerator = {
  name: 'parade-umbrella-crush',
  displayName: 'Parade Umbrella Crush',
  description:
    'It rained on the parade, and from above there are only umbrellas. A tuba sticks out, one of them is a cake stand, two people hold the same one and have fallen in love, and the duck needs none.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const umbrellaSize = getParam(options, paramDefs, 'umbrellaSize');
    const canopyDesigns = Math.round(getParam(options, paramDefs, 'canopyDesigns'));
    const gaps = getParam(options, paramDefs, 'gaps');

    const look = lookOf(bg, fgColors);
    const { night, single, ink, pale } = look;
    const paints = paintsOf(look);
    const { red, orange, gold, white, wood, pink, blue, brown, cream, line } = paints;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.205, 60) * umbrellaSize;
    const [slideX, slideY, first, firstCloth] = rolls(forkRand(rand), 4);
    const placeAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const street = single ? lerpColor(bg, night ? pale : ink, night ? 0.14 : 0.45) : lerpColor(ink, near(look, 215, 0.3), night ? 0.6 : 0.5);
    const wet = lerpColor(street, pale, 0.2);
    pen.flat(street, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const HIGH = 0.86;
    const kept = new Map<string, Place>();
    const start = Math.floor(first * 60);
    const place = (row: number, col: number): Place => {
      const key = `${row},${col}`;
      const known = kept.get(key);
      if (known) return known;
      const [jx, jy, far, turn] = rolls(placeAt(row, col), 4);
      // Every fifth place belongs to something else, never two side by side
      const turnOf = col + row * 2 + start;
      const special = wrap(turnOf, 5) === 0;
      const kind: Kind = special ? (['tuba', 'couple', 'cake', 'duck', 'face', 'dog', 'drum', 'couple'] as const)[wrap(Math.floor(turnOf / 5) * 3 + row, 8)] : 'umbrella';
      const own: Place = { x: (col + wrap(row, 2) * 0.5 + (jx - 0.5) * 0.3 + slideX) * 1, y: (row + (jy - 0.5) * 0.3 + slideY) * HIGH, far: special ? 0.56 : 0.47 + far * 0.22, turn: turn * TAU, kind };
      kept.set(key, own);
      return own;
    };
    const wide = 1.1 - gaps * 0.2;
    const steps = unit > 66 ? STEPS : unit > 40 ? 24 : 16;
    const [r0, r1, c0, c1] = [Math.floor(-halfY / HIGH - slideY) - 1, Math.ceil(halfY / HIGH - slideY) + 1, Math.floor(-halfX - slideX) - 1, Math.ceil(halfX - slideX) + 1];
    const crowd: { canopy: Canopy; row: number; col: number }[] = [];
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
      const { x, y } = place(row, col);
      if (Math.abs(x) > halfX + 0.72 || Math.abs(y) > halfY + 0.72) continue;
      const near: Place[] = [];
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) if (dr || dc) near.push(place(row + dr, col + dc));
      crowd.push({ canopy: new Canopy(place(row, col), near, wide, steps), row, col });
    }
    // Wet street with rings, and people who look out between the umbrellas
    for (const { canopy: { place: { x, y, turn } }, row, col } of crowd) {
      if (unit > 40) for (const r of [0.16, 0.28]) pen.stroke(wet, 0.018, (c) => c.ellipse(x + 0.5, y + 0.42, r, r * 0.8, 0, 0, TAU));
      const [bx, by] = polar(0.52, turn, x, y);
      const wear = wearOf(look, placeAt(row, col, 1), street);
      pen.at(bx, by, 0.13, (p) => drawHead(p, { ...wear, hat: (['none', 'cap', 'straw', 'bobble', 'top', 'bow'] as const)[wrap(row * 5 + col * 7, 6)] }, 0, 'smile'), 0, false, 0.13);
    }
    ctx.save();
    ctx.translate(0.05, 0.075);
    for (const { canopy } of crowd) if (canopy.place.kind === 'umbrella' || canopy.place.kind === 'cake') pen.form(withAlpha(ink, 0.36), (c) => canopy.ring(c, 1), 0);
    ctx.restore();

    const hold = Math.floor(firstCloth * 40);
    const tonesOf = (row: number, col: number): Tone3 => {
      const [base, mark, second] = clothTones(paints, col * 3 + row * 5, hold);
      const clear = distinct(street, [base, gold, white], 70);
      return [clear, distinct(clear, [mark, white, line], 90), distinct(mark, [second, white, line], 80)];
    };
    for (const { canopy, row, col } of crowd) {
      const { x, y, kind } = canopy.place;
      if (kind !== 'umbrella') continue;
      const [roll] = rolls(placeAt(row, col, 2), 1);
      drawCanopy(pen, canopy, wrap(col * 3 + row * 4 + hold + Math.floor(roll * 2), canopyDesigns), tonesOf(row, col));
      if (unit > 34) pen.arc(withAlpha(white, 0.5), 0.022, x, y, 0.3, -2.5, -1.9);
    }
    // Those who are not an umbrella
    for (const { canopy, row, col } of crowd) {
      const { x, y, kind, turn } = canopy.place;
      if (kind === 'umbrella') continue;
      const look2 = (part: number) => wearOf(look, placeAt(row, col, part), street);
      const brass = single ? lerpColor(ink, pale, 0.8) : gold;
      pen.at(x, y, 1, (p) => {
        const shoulders = (color: string, w: number, h: number, dx = 0, dy = 0) => p.ball(color, dx, dy, w, h);
        if (kind === 'tuba') {
          const wear = look2(3);
          p.at(0.24, 0.26, 1, (q) => {
            q.ball(wear.top, 0, 0.1, 0.22, 0.13);
            q.at(0, -0.02, 0.155, (h) => drawHead(h, { ...wear, hat: 'cap' }, 0, 'puff'), 0, false, 0.12);
          });
          p.limb(brass, [[0.2, 0.42], [-0.2, 0.44], [-0.32, 0.2], [-0.12, 0.02]], [0.05, 0.07, 0.09, 0.12]);
          p.limb(brass, [[0.24, 0.32], [0.02, 0.32], [-0.06, 0.12]], [0.03, 0.035, 0.05]);
          p.ball(brass, -0.08, -0.12, 0.39);
          p.ball(lerpColor(brass, ink, 0.24), -0.08, -0.12, 0.29);
          p.ball(lerpColor(brass, ink, 0.6), -0.07, -0.1, 0.17);
          p.arc(lerpColor(brass, white, 0.7), 0.035, -0.08, -0.12, 0.34, -2.8, -1.8);
          // Rain has filled it
          p.disc(single ? pale : lerpColor(blue, white, 0.4), -0.06, -0.09, 0.12, 0.1);
        } else if (kind === 'cake') {
          p.ball(white, 0, 0, 0.5);
          for (let i = 0; i < 16; i++) p.disc(distinct(white, [pink, line], 40), ...polar(0.45, (i * TAU) / 16), 0.026);
          for (let i = 0; i < 9; i++) p.at(...polar(0.335, (i * TAU) / 9 + turn), 0.092, (q) => {
            const top = [pink, brown, gold][i % 3];
            q.ball(wood, 0, 0, 1);
            q.ball(top, 0, 0, 0.8, 0.8, 0, 0.06);
            q.disc(i % 3 ? red : white, 0, 0, 0.3);
          }, 0, false, 0.12);
          p.ball(white, 0, 0, 0.22, 0.22);
          for (let i = 0; i < 5; i++) p.at(...polar(0.135, i * 1.257), 0.07, (q) => {
            q.ball([gold, pink][i % 2], 0, 0, 1);
            q.disc(white, 0, 0, 0.4);
          }, 0, false, 0.14);
          p.ball(red, 0, 0, 0.05);
        } else if (kind === 'couple') {
          // Under one umbrella that is far too small for two
          const [a, b] = [look2(4), look2(5)];
          shoulders(a.top, 0.2, 0.15, -0.24, 0.26);
          shoulders(b.top, 0.2, 0.15, 0.24, 0.26);
          p.limb(a.top, [[-0.3, 0.32], [-0.12, 0.42], [0, 0.36]], [0.05, 0.045, 0.04]);
          p.limb(b.top, [[0.3, 0.32], [0.12, 0.42], [0.02, 0.36]], [0.05, 0.045, 0.04]);
          p.ball(a.skin, 0, 0.36, 0.045);
          p.at(-0.17, 0.12, 0.16, (h) => drawHead(h, a, 1, 'shut'), 0.12, false, 0.12);
          p.at(0.17, 0.12, 0.16, (h) => drawHead(h, b, -1, 'shut'), -0.12, false, 0.12);
          const tones = tonesOf(row, col);
          const small = new Canopy({ x: 0, y: -0.24, far: 0.3, turn: 0.2, kind }, [], 1, 24);
          drawCanopy(p, small, 12, [distinct(street, [red, pale], 70), distinct(red, [white, ink], 80), tones[2]]);
          p.blob(red, [[0, 0.6], [-0.13, 0.48], [-0.065, 0.4], [0, 0.45], [0.065, 0.4], [0.13, 0.48]]);
        } else if (kind === 'duck') {
          p.ball(single ? lerpColor(street, pale, 0.3) : lerpColor(blue, street, 0.3), 0, 0.04, 0.5, 0.42, 0, 0);
          for (const r of [0.44, 0.34]) p.stroke(wet, 0.02, (c) => c.ellipse(0, 0.06, r, r * 0.8, 0, 0, TAU));
          const body = distinct(street, [white, gold], 80);
          p.blob(body, [[-0.38, -0.06], [-0.2, 0.18], [0.12, 0.2], [0.24, 0], [0.1, -0.12], [-0.14, -0.1]]);
          p.limb(lerpColor(body, ink, 0.16), [[0.08, 0.02], [-0.1, 0.08], [-0.26, 0.02]], [0.06, 0.08, 0.02]);
          p.ball(body, 0.17, -0.16, 0.15);
          p.poly(orange, [[0.29, -0.2], [0.44, -0.13], [0.28, -0.09]]);
          p.arc(ink, 0.024, 0.2, -0.17, 0.035, Math.PI, TAU);
        } else if (kind === 'dog') {
          const fur = furOfKind(look, paints, 'dog', placeAt(row, col, 6)());
          p.limb(fur.fur, [[-0.3, 0.1], [-0.46, -0.1]], [0.05, 0.03]);
          p.blob(fur.fur, [[-0.34, 0.2], [-0.26, -0.02], [0.1, -0.02], [0.2, 0.2], [0, 0.36], [-0.24, 0.36]]);
          for (const dx of [-0.18, 0.06]) p.ball(fur.fur, dx, 0.37, 0.07, 0.05);
          p.at(0.08, -0.12, 0.23, (h) => beastHead(h, fur, 'open', paints), 0, false, 0.09);
          // Shakes the rain off
          for (let i = 0; i < 7; i++) p.disc(lerpColor(wet, white, 0.5), ...polar(0.46, -2.9 + i * 0.44, 0.02, 0), 0.026);
        } else if (kind === 'drum') {
          const wear = look2(7);
          p.ball(wear.top, 0, -0.16, 0.26, 0.14);
          p.at(0, -0.3, 0.155, (h) => drawHead(h, { ...wear, hat: 'cap' }, 0, 'laugh'), 0, false, 0.12);
          p.ball(red, 0, 0.18, 0.36);
          p.ball(distinct(red, [cream, pale], 80), 0, 0.16, 0.3);
          for (let i = 0; i < 10; i++) p.disc(brass, ...polar(0.33, i * 0.628, 0, 0.17), 0.026);
          for (const s of [-1, 1]) {
            p.line(wood, 0.035, [s * 0.3, -0.04], [s * 0.08, 0.14]);
            p.ball(wear.skin, s * 0.3, -0.04, 0.05);
          }
          for (const [dx, dy] of [[-0.14, 0.24], [0.12, 0.28], [0.02, 0.04]]) p.disc(single ? lerpColor(ink, pale, 0.5) : lerpColor(blue, white, 0.45), dx, dy, 0.03);
        } else {
          // Looks up and catches the rain
          const wear = look2(8);
          p.limb(wear.top, [[-0.2, 0.2], [-0.4, 0.1]], [0.07, 0.05]);
          p.limb(wear.top, [[0.2, 0.2], [0.4, 0.1]], [0.07, 0.05]);
          for (const s of [-1, 1]) p.ball(wear.skin, s * 0.42, 0.07, 0.06);
          p.ball(wear.top, 0, 0.2, 0.28, 0.16);
          p.at(0, -0.04, 0.24, (h) => drawHead(h, { ...wear, hat: 'none' }, 0, 'open'), 0, false, 0.08);
        }
      }, kind === 'duck' || kind === 'dog' ? 0 : (turn / TAU - 0.5) * 0.5, false);
    }
    // A few drops
    for (let i = Math.floor(-halfX / 1.7) - 1; i * 1.7 < halfX + 1; i++) for (let k = Math.floor(-halfY / 1.3) - 1; k * 1.3 < halfY + 1; k++) {
      const [u, v] = rolls(placeAt(k, i, 9), 2);
      pen.line(withAlpha(pale, 0.8), 0.02, [(i + u) * 1.7, (k + v) * 1.3], [(i + u) * 1.7 - 0.05, (k + v) * 1.3 + 0.2]);
    }
    ctx.restore();
  },
};
