import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'peopleSize', label: 'People Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dozing', label: 'Dozing', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'morningLight', label: 'Morning Light', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;

type Ctx = CanvasRenderingContext2D;

type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

const wrap = (value: number, count: number) => ((value % count) + count) % count;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86', '#7d4e37'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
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

type Paint = string | CanvasGradient;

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
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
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
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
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
    const trace = (more: number) => {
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
    if (rim > 0) {
      ctx.fillStyle = deep(look, color, 0.72);
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = color;
    trace(0);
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

type Hat = 'none' | 'cap' | 'bobble' | 'brim' | 'band' | 'helmet' | 'scarf' | 'turban' | 'straw' | 'chef' | 'topper' | 'beret' | 'crown' | 'hood' | 'tarboosh';

interface Outfit {
  skin: string;
  hair: string;
  top: string;
  low: string;
  shoe: string;
  hat: string;
  trim: string;
  /** Hair, 0 to 6 */
  style: number;
  cap: Hat;
  dress: 'trousers' | 'skirt' | 'robe';
  /** Stripes on the shirt */
  striped: boolean;
}

function outfitOf(look: Look, rand: Rand, ground: string, hats: readonly Hat[] = ['none'], colors: readonly string[] = look.brights): Outfit {
  const [skinRoll, hairRoll, topRoll, lowRoll, shoeRoll, hatRoll, style, dress, capRoll, stripes] = rolls(rand, 10);
  const skin = distinct(ground, [pick(look.skins, skinRoll), ...look.skins], 45);
  const seen = (list: readonly string[]) => [...list.filter((color) => contrastRatio(color, ground) > 1.25), look.ink, look.pale];
  const top = distinct(skin, seen([pick(colors, topRoll), ...colors]), 85);
  const low = distinct(top, seen([pick(colors, lowRoll), look.ink, ...colors]), 85);
  const hair = distinct(skin, [pick(look.hairs, hairRoll), ...look.hairs, look.ink], 60);
  return {
    skin,
    hair,
    top,
    low,
    shoe: distinct(ground, [shoeRoll < 0.5 ? look.ink : top, look.ink, look.pale], 70),
    hat: distinct(hair, [pick(colors, hatRoll), ...colors, look.pale], 85),
    trim: distinct(top, [look.pale, low, look.ink], 80),
    style: Math.floor(style * 7),
    cap: pick(hats, capRoll),
    dress: dress < 0.36 ? 'skirt' : 'trousers',
    striped: stripes < 0.3,
  };
}

// ── Animals, about one unit long, feet at y = 0, turned to the right ─────────

function drawCat(pen: Pen, fur: string, dark: string, pose: 'sit' | 'sleep' | 'walk' | 'reach') {
  const { look } = pen;
  const head = (x: number, y: number, shut = false) => pen.at(x, y, 0.24, (h) => {
    h.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
    h.ball(fur, 0, 0, 1.02, 0.86);
    h.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
    if (shut) for (const side of [-1, 1]) h.arc(dark, 0.12, side * 0.42, -0.08, 0.2, 0.2, Math.PI - 0.2);
    else for (const side of [-1, 1]) h.disc(dark, side * 0.42, -0.02, 0.13, 0.2);
    h.facet(near(look, 350, 0.6), [-0.13, 0.22], [0.13, 0.22], [0, 0.38]);
    if (h.pixel > 16) for (const side of [-1, 1]) for (const dy of [0.22, 0.42]) h.line(dark, 0.05, [side * 0.55, dy], [side * 1.25, dy + (dy - 0.32) * 0.8]);
  }, 0, false, 0.1);
  if (pose === 'sleep') {
    pen.ball(fur, 0, -0.24, 0.52, 0.25);
    for (const x of [-0.14, 0.04, 0.22]) pen.curve(dark, 0.04, [[x, -0.47 + Math.abs(x) * 0.05], [x + 0.05, -0.38], [x + 0.03, -0.3]]);
    pen.limb(fur, [[-0.42, -0.14], [-0.4, -0.03], [0.05, -0.02], [0.26, -0.05]], [0.06, 0.07, 0.065, 0.05]);
    head(0.4, -0.24, true);
  } else if (pose === 'sit') {
    pen.limb(fur, [[-0.24, -0.08], [-0.5, -0.06], [-0.56, -0.3], [-0.46, -0.42]], [0.06, 0.06, 0.055, 0.04]);
    pen.form(fur, (c) => {
      c.moveTo(-0.3, 0);
      c.bezierCurveTo(-0.46, -0.4, -0.12, -0.5, -0.04, -0.78);
      c.lineTo(0.22, -0.78);
      c.quadraticCurveTo(0.3, -0.4, 0.26, 0);
      c.closePath();
    });
    pen.line(dark, 0.02, [0.12, 0], [0.12, -0.26]);
    head(0.1, -0.88);
  } else if (pose === 'walk') {
    pen.limb(fur, [[-0.4, -0.42], [-0.62, -0.56], [-0.6, -0.86], [-0.48, -0.94]], [0.05, 0.05, 0.05, 0.035]);
    for (const [x, to] of [[-0.3, -0.38], [0.22, 0.32]]) pen.limb(deep(look, fur, 0.2), [[x, -0.34], [to, 0]], [0.07, 0.05]);
    pen.blob(fur, [[-0.42, -0.5], [0, -0.52], [0.36, -0.56], [0.36, -0.3], [0, -0.24], [-0.4, -0.26]]);
    for (const [x, to] of [[-0.28, -0.2], [0.26, 0.18]]) pen.limb(fur, [[x, -0.34], [to, 0]], [0.075, 0.05]);
    for (const x of [-0.2, -0.02, 0.16]) pen.line(dark, 0.04, [x, -0.52], [x + 0.02, -0.4]);
    head(0.46, -0.68);
  } else {
    // Stands on its hind legs with a paw up
    pen.limb(fur, [[-0.1, -0.12], [-0.4, -0.04], [-0.6, -0.16], [-0.58, -0.36]], [0.05, 0.05, 0.05, 0.035]);
    pen.limb(fur, [[-0.04, -0.2], [0, 0]], [0.11, 0.06]);
    pen.limb(fur, [[0.08, -0.7], [0.32, -0.98], [0.36, -1.18]], [0.06, 0.05, 0.055]);
    pen.limb(fur, [[-0.06, -0.24], [0.02, -0.52], [0.06, -0.78]], [0.17, 0.14, 0.11]);
    pen.limb(fur, [[0.06, -0.7], [0.24, -0.6], [0.32, -0.7]], [0.06, 0.05, 0.05]);
    head(0.02, -0.98);
  }
}

// ── Colours for things ─────────

interface Paints {
  wood: string;
  metal: string;
  leaf: string;
  moss: string;
  red: string;
  gold: string;
  blue: string;
  pink: string;
  plum: string;
  paper: string;
  dark: string;
  stone: string;
  /** Lamp light */
  glow: string;
}

function paintsOf(look: Look): Paints {
  const { ink, pale, single, night } = look;
  return {
    wood: lerpColor(near(look, 28, 0.42), ink, 0.12),
    metal: lerpColor(ink, pale, 0.52),
    leaf: near(look, 140, single ? 0.46 : 0.45),
    moss: near(look, 90, single ? 0.62 : 0.6),
    red: near(look, 6, single ? 0.34 : 0.46),
    gold: near(look, 42, single ? 0.78 : 0.7),
    blue: near(look, 212, single ? 0.52 : 0.4),
    pink: near(look, 350, single ? 0.72 : 0.66),
    plum: near(look, 300, single ? 0.28 : 0.34),
    paper: lerpColor(pale, ink, 0.03),
    dark: lerpColor(ink, pale, night ? 0.1 : 0.07),
    stone: lerpColor(ink, pale, 0.74),
    glow: lerpColor(near(look, 46, 0.88), pale, 0.3),
  };
}

/** A pen that draws every edge with the same black ink line */
class InkPen extends Pen {
  override at(x: number, y: number, size: number, draw: (pen: InkPen) => void, turn = 0, mirror = false, rim = this.rim / size) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new InkPen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  override form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge: string = this.look.ink) {
    super.form(color, trace, rim, edge);
  }
  override limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const line = Math.max(rim, 1.2 / this.pixel) / 2;
    if (rim > 0) super.limb(this.look.ink, points, widths.map((w) => w + line), 0);
    super.limb(color, points, widths, 0);
  }
}

/** Rows of dots like the grey film that is glued on a comic page */
function dotTone(pen: Pen, trace: (c: Ctx) => void, color: string, [x0, y0, x1, y1]: readonly [number, number, number, number], step = 0.085) {
  if (pen.pixel * step < 3.4) return;
  const { ctx } = pen;
  pen.clip(trace, () => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let j = 0; y0 + j * step * 0.5 < y1; j++) for (let x = x0 + (j % 2) * step * 0.5; x < x1; x += step) {
      ctx.moveTo(x + step * 0.24, y0 + j * step * 0.5);
      ctx.arc(x, y0 + j * step * 0.5, step * 0.24, 0, TAU);
    }
    ctx.fill();
  });
}

// ── A sleeping head from the front, of radius one ─────────

type Crown = 'none' | 'beanie' | 'school' | 'scarf' | 'turban' | 'hood' | 'phones' | 'bobble';

interface Sleeper extends Outfit { crown: Crown; age: 'child' | 'adult' | 'old'; glasses: boolean }

/** `dip` moves the face down when the chin sinks to the chest and up when the head falls back. */
function drawSleeper(pen: InkPen, who: Sleeper, dip: number, mouth: number, awake = false) {
  const { look } = pen;
  const { skin, hair, hat, trim, style, crown, age, glasses } = who;
  const line = lerpColor(skin, look.ink, 0.92);
  const covered = crown === 'scarf' || crown === 'turban' || crown === 'hood';
  const top = dip * 0.55;
  if (crown === 'hood') pen.blob(who.top, [[0, -1.34], [0.96, -0.98], [1.26, 0], [1.0, 1.0], [0, 1.3], [-1.0, 1.0], [-1.26, 0], [-0.96, -0.98]]);
  if (crown === 'scarf') pen.blob(hat, [[0, -1.24], [0.86, -0.92], [1.16, 0], [1.0, 1.0], [0.6, 1.42], [-0.6, 1.42], [-1.0, 1.0], [-1.16, 0], [-0.86, -0.92]]);
  if (!covered) {
    if (style === 1) pen.blob(hair, [[0, -1.16], [0.9, -0.84], [1.2, 0.1], [1.16, 0.92], [0.6, 1.0], [-0.6, 1.0], [-1.16, 0.92], [-1.2, 0.1], [-0.9, -0.84]]);
    if (style === 5) pen.blob(hair, [[0, -1.16], [0.9, -0.84], [1.18, 0.2], [1.3, 1.3], [1.1, 2.1], [0.5, 1.7], [-0.5, 1.7], [-1.1, 2.1], [-1.3, 1.3], [-1.18, 0.2], [-0.9, -0.84]]);
    if (style === 2) pen.ball(hair, 0.1, -1.24 + top * 0.3, 0.46, 0.42);
    if (style === 4) for (let k = 0; k < 9; k++) pen.ball(hair, Math.cos(Math.PI * (0.94 + k * 0.14)) * 0.98, -0.12 + Math.sin(Math.PI * (0.94 + k * 0.14)) * 0.94, 0.42);
    if (style === 6 && age === 'child') for (const side of [-1, 1]) pen.blob(hair, [[side * 0.86, -0.3], [side * 1.36, -0.5], [side * 1.6, 0.1], [side * 1.4, 0.7], [side * 1.12, 0.3]]);
  }
  for (const side of [-1, 1]) pen.ball(skin, side * 0.96, 0.1 + dip * 0.4, 0.17, 0.22);
  pen.blob(skin, [[0, -1], [0.7, -0.74], [0.97, -0.05], [0.8, 0.6], [0.38, 0.98], [0, 1.05], [-0.38, 0.98], [-0.8, 0.6], [-0.97, -0.05], [-0.7, -0.74]]);
  // Face
  const blush = lerpColor(skin, near(look, 5, 0.5), look.single ? 0 : 0.4);
  for (const side of [-1, 1]) pen.disc(blush, side * 0.6, 0.42 + dip, 0.2, 0.13);
  for (const side of [-1, 1]) {
    const [ex, ey] = [side * 0.42, 0.1 + dip];
    if (awake) {
      pen.disc(look.ink, ex, ey + 0.04, 0.1, 0.13);
      pen.line(line, 0.09, [ex - 0.2, ey - 0.1], [ex + 0.2, ey - 0.1]);
    } else {
      pen.arc(line, 0.095, ex, ey - 0.06, 0.22, 0.3, Math.PI - 0.3);
      if (style % 2 && age !== 'old') for (const k of [0.5, 0.9]) pen.line(line, 0.06, [ex + side * Math.cos(k) * 0.22, ey - 0.06 + Math.sin(k) * 0.22], [ex + side * Math.cos(k) * 0.34, ey - 0.04 + Math.sin(k) * 0.32]);
    }
    if (age === 'old') pen.arc(line, 0.045, ex, ey + 0.16, 0.2, 0.6, Math.PI - 0.6);
    pen.curve(age === 'old' && style === 3 ? hair : line, age === 'old' ? 0.13 : 0.08, [[ex - side * 0.2, ey - 0.36], [ex, ey - 0.43], [ex + side * 0.2, ey - 0.36]]);
  }
  pen.curve(line, 0.065, [[0.03, 0.18 + dip], [0.13, 0.36 + dip], [0.0, 0.4 + dip]]);
  const my = 0.66 + dip * 0.9;
  if (mouth === 0) pen.arc(line, 0.075, 0.02, my - 0.12, 0.2, 0.5, Math.PI - 0.5);
  else if (mouth === 1) {
    pen.ball(deep(look, near(look, 5, 0.4), 0.55), 0.02, my, 0.19, 0.17, 0, 0.06);
    pen.disc(near(look, 5, 0.55), 0.02, my + 0.08, 0.11, 0.06);
  } else {
    pen.line(line, 0.075, [-0.1, my], [0.14, my]);
    pen.blob(light(look, near(look, 215, 0.6), 0.5), [[0.16, my], [0.24, my + 0.16], [0.16, my + 0.24], [0.08, my + 0.14]], 0.04);
  }
  if (!covered) {
    if (style === 3) { // Bald on top, with a moustache
      for (const side of [-1, 1]) pen.blob(hair, [[side * 0.86, -0.5], [side * 1.12, -0.24], [side * 1.08, 0.18], [side * 0.86, 0.06]]);
      if (age !== 'child') for (const side of [-1, 1]) pen.blob(hair, [[0.02, 0.44 + dip], [side * 0.26, 0.42 + dip], [side * 0.42, 0.62 + dip], [side * 0.14, 0.58 + dip]], 0.05);
    } else {
      const low = -0.34 + top;
      pen.form(hair, (c) => {
        c.moveTo(-1.02, 0.06 + top * 0.4);
        c.bezierCurveTo(-1.2, -0.9, -0.62, -1.18, 0, -1.16);
        c.bezierCurveTo(0.62, -1.18, 1.2, -0.9, 1.02, 0.06 + top * 0.4);
        if (style === 0 || style === 6) for (const [x, y] of [[0.84, low - 0.02], [0.66, low + 0.18], [0.44, low - 0.1], [0.2, low + 0.16], [-0.04, low - 0.12], [-0.3, low + 0.16], [-0.52, low - 0.08], [-0.76, low + 0.16]]) c.lineTo(x, y);
        else if (style === 1) {
          c.quadraticCurveTo(0.92, low + 0.1, 0.78, low + 0.12);
          c.quadraticCurveTo(0, low + 0.24, -0.78, low + 0.12);
        } else if (style === 4) for (let k = 0; k < 5; k++) c.quadraticCurveTo(0.72 - k * 0.36, low + 0.24, 0.56 - k * 0.36, low - 0.06);
        else {
          c.quadraticCurveTo(0.8, low - 0.1, 0.22, low - 0.42);
          c.quadraticCurveTo(-0.5, low - 0.1, -0.86, low + 0.24);
        }
        c.closePath();
      });
      if (pen.pixel > 18) pen.curve(light(look, hair, 0.4), 0.07, [[-0.56, -0.86], [-0.2, -1.0], [0.16, -1.0]]);
    }
  }
  if (glasses) for (const side of [-1, 1]) {
    pen.form(withAlpha(look.pale, 0.34), (c) => c.ellipse(side * 0.44, 0.22 + dip * 1.2, 0.33, 0.3, 0, 0, TAU), 0);
    pen.arc(hat, 0.1, side * 0.44, 0.22 + dip * 1.2, 0.32, 0, TAU);
    pen.line(hat, 0.09, [side * 0.1, 0.2 + dip * 1.2], [0, 0.17 + dip * 1.2]);
  }
  const brow = -0.4 + top;
  if (crown === 'beanie' || crown === 'bobble') {
    if (crown === 'bobble') pen.ball(trim, 0, -1.42, 0.32);
    pen.form(hat, (c) => {
      c.moveTo(-1.08, brow);
      c.bezierCurveTo(-1.14, -1.5, 1.14, -1.5, 1.08, brow);
      c.closePath();
    });
    pen.box(trim, -1.16, brow - 0.2, 2.32, 0.38, 0.16);
    for (let k = 0; k < 7; k++) pen.line(deep(look, trim, 0.3), 0.05, [-0.9 + k * 0.3, brow - 0.12], [-0.9 + k * 0.3, brow + 0.1]);
  } else if (crown === 'school') {
    pen.form(hat, (c) => {
      c.moveTo(-1.02, brow);
      c.bezierCurveTo(-1.4, -1.36, 1.4, -1.36, 1.02, brow);
      c.closePath();
    });
    pen.blob(look.ink, [[-0.9, brow - 0.02], [0, brow - 0.14], [0.9, brow - 0.02], [0.6, brow + 0.24], [0, brow + 0.3], [-0.6, brow + 0.24]]);
    pen.ball(trim, 0, brow - 0.34, 0.16, undefined, 0, 0.05);
  } else if (crown === 'scarf') {
    pen.form(hat, (c) => {
      c.moveTo(-1.02, 0.2);
      c.bezierCurveTo(-1.16, -1.36, 1.16, -1.36, 1.02, 0.2);
      c.bezierCurveTo(0.86, brow - 0.18, -0.86, brow - 0.18, -1.02, 0.2);
      c.closePath();
    });
  } else if (crown === 'turban') {
    pen.blob(hat, [[-1.08, brow + 0.14], [-1.24, -0.84], [-0.5, -1.44], [0.5, -1.44], [1.24, -0.84], [1.08, brow + 0.14], [0, brow - 0.18]]);
    for (const side of [-1, 1]) for (const k of [0, 1]) pen.curve(deep(look, hat, 0.4), 0.06, [[side * -0.2, brow - 0.2 - k * 0.3], [side * 0.5, -0.86 - k * 0.24], [side * 1.0, -0.78 + k * 0.1]]);
  } else if (crown === 'hood') pen.stroke(who.trim, 0.16, (c) => c.ellipse(0, 0.04, 1.02, 1.1, 0, Math.PI * 0.86, Math.PI * 2.14));
  else if (crown === 'phones') {
    pen.arc(look.ink, 0.2, 0, -0.06, 1.12, Math.PI * 1.04, Math.PI * 1.96);
    for (const side of [-1, 1]) pen.ball(hat, side * 1.08, 0.1, 0.24, 0.34);
  }
}

// ── What is held on the lap. x = 0 is the middle of the person, y = 0 the seat. ─────────

interface Car { p: Paints; look: Look; roll: number; hue: (k: number) => string }

type Burden = (pen: InkPen, car: Car) => void;

const folded = (pen: InkPen, skin: string) => { // Two hands with their fingers
  for (const side of [-1, 1]) {
    pen.ball(skin, side * 0.1, -0.1, 0.115, 0.095, side * -0.3);
    for (const k of [0, 1, 2]) pen.line(deep(pen.look, skin, 0.7), 0.018, [side * (0.02 + k * 0.035), -0.13 + k * 0.012], [side * (0.03 + k * 0.035), -0.045 + k * 0.004]);
  }
};

const fishHeld: Burden = (pen, { p, look }) => pen.at(0.06, -0.42, 1, (own) => {
  const back = light(look, p.blue, 0.16);
  own.poly(back, [[-0.12, 0.5], [-0.32, 0.86], [0, 0.72], [0.3, 0.86], [0.12, 0.5]]);
  own.blob(back, [[0, -0.72], [0.2, -0.5], [0.27, -0.1], [0.2, 0.34], [0.08, 0.56], [-0.08, 0.56], [-0.2, 0.34], [-0.27, -0.1], [-0.2, -0.5]]);
  own.blob(look.pale, [[0.02, -0.6], [0.16, -0.4], [0.2, 0], [0.08, 0.4], [-0.02, 0.1]], 0);
  own.ball(look.pale, -0.08, -0.46, 0.085, undefined, 0, 0.03);
  own.disc(look.ink, -0.08, -0.45, 0.042);
  own.arc(look.ink, 0.03, 0, -0.5, 0.26, 0.5, 2.3);
  own.poly(p.blue, [[-0.24, -0.12], [-0.44, 0.02], [-0.24, 0.12]]);
  // Wrapped in checked paper
  const paper = (c: Ctx) => {
    c.moveTo(-0.34, -0.06);
    c.lineTo(0, 0.08);
    c.lineTo(0.36, -0.1);
    c.lineTo(0.26, 0.5);
    c.lineTo(-0.24, 0.52);
    c.closePath();
  };
  own.form(look.pale, paper);
  own.clip(paper, () => {
    for (let k = 0; k < 6; k++) {
      own.line(p.red, 0.03, [-0.4 + k * 0.15, -0.1], [-0.4 + k * 0.15, 0.6]);
      own.line(p.red, 0.03, [-0.4, 0.0 + k * 0.12], [0.4, 0.0 + k * 0.12]);
    }
  });
}, 0.24);

const BURDENS: readonly Burden[] = [
  () => undefined,
  (pen, { p, look, hue }) => { // Briefcase
    const color = hue(2);
    pen.arc(look.ink, 0.06, 0, -0.36, 0.11, Math.PI, TAU);
    pen.box(color, -0.38, -0.36, 0.76, 0.46, 0.05);
    pen.line(deep(look, color, 0.45), 0.035, [-0.37, -0.2], [0.37, -0.2]);
    pen.box(p.gold, -0.06, -0.24, 0.12, 0.09, 0.01, 0.024);
  },
  (pen, { p, look }) => { // Flowers
    for (const [k, [x, y]] of [[-0.24, -0.72], [0, -0.86], [0.24, -0.74], [-0.1, -0.62], [0.14, -0.6]].entries()) {
      pen.ball(k % 2 ? p.gold : k % 4 ? p.pink : p.red, x, y, 0.13);
      pen.disc(look.pale, x, y, 0.045);
    }
    pen.poly(light(look, p.leaf, 0.5), [[-0.34, -0.6], [0, -0.48], [0.34, -0.6], [0.08, 0.04], [-0.08, 0.04]]);
    pen.line(p.red, 0.05, [-0.12, -0.16], [0.12, -0.16]);
  },
  (pen, { p, look, hue }) => { // A bag, and the dog in it
    const fur = light(look, p.wood, 0.42);
    for (const side of [-1, 1]) pen.blob(p.dark, [[side * 0.14, -0.62], [side * 0.28, -0.56], [side * 0.3, -0.34], [side * 0.18, -0.36]]);
    pen.ball(fur, 0, -0.44, 0.2, 0.19);
    for (const side of [-1, 1]) pen.arc(look.ink, 0.028, side * 0.08, -0.48, 0.045, 0.3, Math.PI - 0.3);
    pen.disc(look.ink, 0, -0.38, 0.04, 0.03);
    pen.box(hue(4), -0.36, -0.32, 0.72, 0.42, [0.03, 0.03, 0.12, 0.12]);
    for (const x of [-0.2, 0, 0.2]) pen.disc(look.pale, x, -0.12, 0.04);
  },
  (pen, { p, look }) => { // Cake with a ribbon
    pen.box(look.pale, -0.32, -0.36, 0.64, 0.42, 0.02);
    pen.flat(p.pink, -0.05, -0.36, 0.1, 0.42);
    pen.flat(p.pink, -0.31, -0.2, 0.62, 0.09);
    for (const side of [-1, 1]) pen.ball(p.pink, side * 0.1, -0.41, 0.1, 0.055, side * -0.4);
  },
  (pen, { p, look }) => { // A baby that sleeps as well
    pen.blob(p.gold, [[-0.26, -0.5], [0.2, -0.56], [0.32, -0.16], [0.1, 0.08], [-0.24, 0.04], [-0.34, -0.24]]);
    pen.at(-0.02, -0.62, 0.2, (own) => drawSleeper(own, { skin: look.skins[0], hair: look.hairs[0], top: p.gold, low: p.gold, shoe: p.gold, hat: p.pink, trim: look.pale, style: 0, cap: 'none', dress: 'robe', striped: false, crown: 'bobble', age: 'child', glasses: false }, 0.1, 0), 0.3, false, pen.rim / 0.24);
  },
  (pen, { p, look, hue }) => { // Rucksack
    const color = hue(1);
    pen.box(color, -0.32, -0.6, 0.64, 0.7, [0.2, 0.2, 0.06, 0.06]);
    pen.box(light(look, color, 0.3), -0.24, -0.28, 0.48, 0.32, 0.06);
    pen.line(look.ink, 0.03, [-0.24, -0.38], [0.24, -0.38]);
    pen.disc(p.gold, 0.18, -0.36, 0.035);
  },
  (pen, { p, look }) => { // An open book, face down
    pen.poly(p.red, [[-0.36, -0.12], [0, -0.3], [0.36, -0.12], [0.36, 0.0], [0, -0.16], [-0.36, 0.0]]);
    pen.poly(look.pale, [[-0.32, 0.01], [0, -0.14], [0.32, 0.01], [0, -0.06]], 0.024);
  },
  (pen, car) => { // A plant on its way to the office
    const { p, look } = car;
    for (const [a, long] of [[-0.9, 0.5], [-0.4, 0.66], [0.1, 0.72], [0.6, 0.58]] as const) pen.limb(a < 0 ? p.leaf : light(look, p.leaf, 0.2), [[0, -0.28], [Math.sin(a) * long * 0.6, -0.3 - Math.cos(a) * long * 0.7], [Math.sin(a) * long * 1.1, -0.26 - Math.cos(a) * long * 0.86]], [0.03, 0.1, 0.02], 0.03);
    pen.poly(p.red, [[-0.2, -0.32], [0.2, -0.32], [0.15, 0.04], [-0.15, 0.04]]);
  },
];

const BABY = 5;

interface Seat { who: Sleeper; car: Car; lean: number; tilt: number; dip: number; mouth: number; burden: number; crossed: boolean; bubble: number; size: number; tone: boolean }

/** Sits on y = 0 and faces us. The shoes stand at y = 0.95. */
function drawSeated(pen: InkPen, { who, car, lean, tilt, dip, mouth, burden, crossed, bubble, tone }: Seat) {
  const { look } = pen;
  const { skin, top, low, shoe, trim } = who;
  const skirt = who.dress === 'skirt';
  const splay = 0.05 + car.roll * 0.08;
  for (const side of [-1, 1]) {
    pen.limb(skirt ? skin : low, [[side * 0.19, 0.12], [side * (0.2 + splay), 0.5], [side * (0.17 + splay * 0.4), 0.84]], skirt ? [0.1, 0.095, 0.07] : [0.15, 0.14, 0.125]);
    pen.blob(shoe, [[side * (0.17 + splay * 0.4) - 0.14, 0.95], [side * (0.17 + splay * 0.4) - 0.12, 0.8], [side * (0.17 + splay * 0.4) + 0.12, 0.8], [side * (0.17 + splay * 0.4) + 0.14, 0.95]]);
  }
  const body = (c: Ctx) => {
    c.moveTo(-0.36, 0.06);
    c.bezierCurveTo(-0.4, -0.3, -0.46, -0.72, -0.34, -0.88);
    c.quadraticCurveTo(-0.2, -0.99, 0, -0.99);
    c.quadraticCurveTo(0.2, -0.99, 0.34, -0.88);
    c.bezierCurveTo(0.46, -0.72, 0.4, -0.3, 0.36, 0.06);
    c.closePath();
  };
  pen.at(0, 0, 1, (own) => {
    own.limb(skin, [[0, -0.86], [0, -1.08]], [0.115, 0.11]);
    own.form(top, body);
    if (tone) dotTone(own, body, deep(look, top, 0.5), [0.06, -1, 0.5, 0.1]);
    own.clip(body, () => {
      if (who.striped) for (let y = -0.78; y < 0.1; y += 0.2) own.line(trim, 0.075, [-0.5, y], [0, y + 0.03], [0.5, y]);
      else if (who.style % 3 === 0) { // Jacket, shirt and tie
        own.facet(look.pale, [-0.17, -1], [0.17, -1], [0, -0.42]);
        own.facet(who.hat, [-0.045, -0.92], [0.045, -0.92], [0.06, -0.54], [0, -0.44], [-0.06, -0.54]);
        for (const side of [-1, 1]) own.curve(look.ink, 0.03, [[side * 0.18, -1], [side * 0.22, -0.74], [0, -0.4]]);
      } else if (who.style % 3 === 1) { // Buttons
        own.line(look.ink, 0.028, [0, -0.94], [0, 0.1]);
        for (const y of [-0.74, -0.52, -0.3]) own.ball(trim, 0.09, y, 0.04, undefined, 0, 0.02);
      }
    });
    if (who.style % 3 === 2 && !who.striped) own.blob(trim, [[-0.26, -0.98], [0, -0.88], [0.26, -0.98], [0.3, -0.84], [0, -0.7], [-0.3, -0.84]]);
  }, lean);
  // The lap
  if (skirt) pen.form(low, (c) => {
    c.moveTo(-0.34, -0.1);
    c.quadraticCurveTo(-0.46, 0.2, -0.42, 0.42);
    c.quadraticCurveTo(0, 0.52, 0.42, 0.42);
    c.quadraticCurveTo(0.46, 0.2, 0.34, -0.1);
    c.closePath();
  });
  else for (const side of [-1, 1]) pen.blob(low, [[side * 0.02, -0.1], [side * 0.34, -0.12], [side * (0.39 + splay * 0.4), 0.12], [side * (0.3 + splay * 0.4), 0.3], [side * 0.1, 0.28], [side * 0.03, 0.12]]);
  pen.at(0, 0, 1, (own) => {
    if (burden >= 0) (burden === BURDENS.length ? fishHeld : BURDENS[burden])(own, car);
    const wide = burden === BURDENS.length ? 0.16 : burden > 0 ? 0.3 : 0.12;
    if (crossed && burden === 0) {
      own.limb(top, [[-0.36, -0.76], [-0.45, -0.42], [0.18, -0.38]], [0.125, 0.12, 0.09]);
      own.ball(skin, 0.24, -0.4, 0.09, 0.08);
      own.limb(top, [[0.36, -0.76], [0.45, -0.38], [-0.16, -0.3]], [0.125, 0.12, 0.09]);
      own.ball(skin, -0.22, -0.31, 0.09, 0.08);
    } else {
      for (const side of [-1, 1]) {
        own.limb(top, [[side * 0.36, -0.77], [side * 0.47, -0.4], [side * (wide + 0.08), -0.14]], [0.125, 0.115, 0.09]);
        if (burden > 0) {
          own.ball(skin, side * wide, -0.12, 0.1, 0.095);
          for (const k of [0, 1, 2]) own.line(deep(look, skin, 0.7), 0.018, [side * (wide - 0.08), -0.16 + k * 0.04], [side * (wide - 0.01), -0.17 + k * 0.045]);
        }
      }
      if (burden === 0) folded(own, skin);
    }
    own.at(0, -1.33 + Math.max(0, dip) * 0.2, who.age === 'child' ? 0.37 : 0.335, (head) => {
      drawSleeper(head, who, dip, mouth);
      if (bubble > 0) {
        head.ball(withAlpha(look.pale, 0.86), 0.44 + bubble * 0.2, 0.42 + dip, 0.26 + bubble * 0.3);
        head.arc(light(look, near(look, 215, 0.6), 0.3), 0.06, 0.44 + bubble * 0.2, 0.42 + dip, 0.16 + bubble * 0.22, 3.4, 4.6);
      }
    }, tilt, false, pen.rim / 0.4);
  }, lean);
}

/** The only one who is awake */
function drawFox(pen: InkPen, { p, look }: Car) {
  const fur = lerpColor(p.gold, p.red, look.single ? 0 : 0.5);
  pen.limb(fur, [[0.3, -0.1], [0.62, 0.16], [0.5, 0.56]], [0.12, 0.2, 0.1]);
  pen.limb(look.pale, [[0.55, 0.42], [0.46, 0.68]], [0.13, 0.03]);
  for (const side of [-1, 1]) {
    pen.limb(p.dark, [[side * 0.17, 0.1], [side * 0.22, 0.5], [side * 0.17, 0.88]], [0.13, 0.11, 0.08]);
    pen.ball(p.dark, side * 0.17, 0.9, 0.12, 0.07);
  }
  pen.form(p.leaf, (c) => {
    c.moveTo(-0.38, 0.2);
    c.bezierCurveTo(-0.42, -0.3, -0.4, -0.78, -0.2, -0.92);
    c.lineTo(0.2, -0.92);
    c.bezierCurveTo(0.4, -0.78, 0.42, -0.3, 0.38, 0.2);
    c.closePath();
  });
  pen.poly(look.pale, [[-0.16, -0.94], [0.16, -0.94], [0, -0.5]]);
  pen.at(0, -1.24, 0.36, (head) => {
    for (const side of [-1, 1]) {
      head.poly(fur, [[side * 0.2, -0.7], [side * 0.86, -1.56], [side * 1.0, -0.3]]);
      head.facet(p.dark, [side * 0.52, -0.84], [side * 0.8, -1.26], [side * 0.86, -0.7]);
    }
    head.blob(fur, [[0, -0.92], [0.72, -0.66], [1.06, 0.0], [0.62, 0.5], [0.16, 0.92], [-0.16, 0.92], [-0.62, 0.5], [-1.06, 0.0], [-0.72, -0.66]]);
    for (const side of [-1, 1]) {
      head.blob(look.pale, [[side * 0.98, 0.04], [side * 0.5, 0.06], [side * 0.08, 0.66], [side * 0.16, 0.9], [side * 0.6, 0.52]], 0);
      head.ball(look.pale, side * 0.4, 0.0, 0.17, 0.15, 0, 0.05);
      head.disc(look.ink, side * 0.38, 0.05, 0.09, 0.1);
      head.line(look.ink, 0.07, [side * 0.22, -0.2], [side * 0.6, -0.22]);
    }
    head.ball(look.ink, 0, 0.8, 0.17, 0.12, 0, 0);
    head.arc(p.gold, 0.07, -0.4, 0.02, 0.3, 0, TAU);
    head.arc(p.gold, 0.07, 0.4, 0.02, 0.3, 0, TAU);
  }, 0, false, pen.rim / 0.4);
  // The book has only pictures
  pen.poly(p.red, [[-0.46, -0.66], [0, -0.58], [0.46, -0.66], [0.46, -0.08], [0, 0.0], [-0.46, -0.08]]);
  pen.line(look.ink, 0.035, [0, -0.58], [0, 0]);
  pen.disc(p.gold, 0.23, -0.4, 0.11);
  pen.facet(look.pale, [0.08, -0.12], [0.22, -0.3], [0.4, -0.15]);
  pen.disc(look.pale, -0.23, -0.36, 0.13);
  pen.disc(p.red, -0.18, -0.39, 0.11);
  for (const side of [-1, 1]) {
    pen.limb(p.leaf, [[side * 0.32, -0.74], [side * 0.52, -0.42], [side * 0.46, -0.28]], [0.11, 0.105, 0.09]);
    pen.ball(p.dark, side * 0.45, -0.28, 0.1, 0.09);
  }
}

/** Hangs from the strap by one arm and sleeps. Stands on y = 0.95. */
function drawHanging(pen: InkPen, who: Sleeper, { p, look }: Car, strap: number, swing: number) {
  const { skin, shoe } = who;
  const cloth = who.age === 'child' ? deep(look, near(look, 225, 0.3), look.single ? 0 : 0.3) : who.top;
  const reach: Dot = [0.34 + swing * 0.3, strap];
  for (const side of [-1, 1]) {
    const foot: Dot = [side * 0.16 - 0.16, 0.86 - (side > 0 ? 0.03 : 0)];
    pen.limb(cloth, [[side * 0.13, -0.36], [side * 0.2 - 0.02, 0.24], foot], [0.17, 0.14, 0.11]);
    pen.blob(shoe, [[foot[0] - 0.14, 0.96], [foot[0] - 0.12, 0.82], [foot[0] + 0.13, 0.82], [foot[0] + 0.16, 0.96]]);
  }
  if (who.age === 'child') for (const side of [-1, 1]) pen.box(p.red, side * 0.42 - 0.12, -1.12, 0.24, 0.66, 0.06);
  pen.blob(cloth, [[-0.36, -0.3], [-0.38, -0.8], [-0.3, -1.14], [0.02, -1.24], [0.3, -1.22], [0.4, -0.9], [0.34, -0.3], [0, -0.22]]);
  pen.line(look.ink, 0.03, [0.03, -1.2], [0.02, -0.26]);
  for (const y of [-1.06, -0.84, -0.62, -0.42]) pen.ball(p.gold, 0.02, y, 0.05, undefined, 0, 0.024);
  if (who.age === 'child') for (const side of [-1, 1]) pen.line(p.red, 0.09, [side * 0.24, -1.18], [side * 0.27, -0.72]);
  // One arm dangles, the other one holds everything
  pen.limb(cloth, [[-0.3, -1.06], [-0.46, -0.66], [-0.42, -0.24]], [0.12, 0.11, 0.09]);
  for (const k of [-1, 0, 1]) pen.limb(skin, [[-0.41 + k * 0.05, -0.16], [-0.41 + k * 0.06, 0.02]], [0.032, 0.026], 0.024);
  pen.ball(skin, -0.41, -0.16, 0.09, 0.09);
  pen.limb(cloth, [[0.28, -1.08], [0.46, -1.5], [reach[0] + 0.02, reach[1] + 0.18]], [0.13, 0.115, 0.09]);
  pen.at(0.1, -1.5, who.age === 'child' ? 0.38 : 0.34, (head) => {
    drawSleeper(head, who, 0.2, 2);
    head.ball(withAlpha(look.pale, 0.86), -0.62, 0.7, 0.44);
  }, 0.42, false, pen.rim / 0.4);
  // The strap
  pen.line(p.wood, 0.075, [reach[0] - swing * 0.2, strap - 0.7], [reach[0], strap - 0.14]);
  pen.arc(look.ink, 0.13, reach[0], reach[1] + 0.02, 0.15, 0, TAU);
  pen.arc(p.gold, 0.07, reach[0], reach[1] + 0.02, 0.15, 0, TAU);
  pen.ball(skin, reach[0], reach[1] + 0.15, 0.115, 0.1);
  for (const k of [-1.5, -0.5, 0.5, 1.5]) pen.limb(skin, [[reach[0] + k * 0.055, reach[1] + 0.2], [reach[0] + k * 0.055, reach[1] + 0.1]], [0.034, 0.034], 0.022);
}

/** Luggage on y = 0, up to one unit wide */
const LUGGAGE: readonly ((pen: InkPen, car: Car) => void)[] = [
  (pen, { p, look, hue }) => {
    pen.box(hue(1), -0.5, -0.44, 1.0, 0.44, 0.05);
    for (const x of [-0.3, 0.3]) pen.flat(deep(look, hue(1), 0.4), x - 0.04, -0.43, 0.08, 0.42);
    pen.box(p.gold, -0.08, -0.26, 0.16, 0.1, 0.01, 0.024);
  },
  (pen, { look, hue }) => {
    const color = light(look, hue(2), 0.4);
    pen.box(color, -0.36, -0.36, 0.72, 0.36, 0.02);
    pen.box(hue(2), -0.42, -0.48, 0.84, 0.16, 0.03);
    for (const x of [-0.22, 0, 0.22]) pen.line(hue(2), 0.06, [x, -0.3], [x, -0.03]);
  },
  (pen, { p, look, roll }) => { // Somebody who does not pay
    const fur = [lerpColor(p.gold, p.red, 0.2), light(look, p.stone, 0.5), look.pale][Math.floor(roll * 2.99)];
    pen.limb(fur, [[0.42, -0.08], [0.6, 0.1], [0.54, 0.42], [0.66, 0.5]], [0.08, 0.07, 0.06, 0.05]);
    pen.blob(fur, [[-0.4, 0], [-0.42, -0.24], [-0.1, -0.42], [0.34, -0.36], [0.54, -0.12], [0.48, 0]]);
    for (const x of [0.06, 0.2, 0.34]) pen.curve(p.dark, 0.05, [[x, -0.38], [x + 0.06, -0.26]]);
    pen.limb(fur, [[-0.2, -0.06], [-0.24, 0.22]], [0.075, 0.07]);
    pen.poly(fur, [[-0.62, -0.18], [-0.6, -0.48], [-0.44, -0.38], [-0.28, -0.38], [-0.12, -0.48], [-0.1, -0.18]]);
    pen.ball(fur, -0.36, -0.2, 0.27, 0.2);
    for (const x of [-0.47, -0.25]) pen.arc(look.ink, 0.032, x, -0.23, 0.06, 0.3, Math.PI - 0.3);
    pen.disc(p.red, -0.36, -0.14, 0.03, 0.022);
    for (const side of [-1, 1]) pen.line(look.ink, 0.018, [-0.36 + side * 0.12, -0.12], [-0.36 + side * 0.32, -0.15]);
  },
  (pen, { p, look, hue }) => {
    pen.limb(hue(3), [[-0.44, -0.1], [0.36, -0.1]], [0.1, 0.05]);
    pen.arc(p.wood, 0.06, 0.48, -0.16, 0.08, 0, Math.PI * 1.4);
    pen.box(light(look, p.wood, 0.4), -0.3, -0.46, 0.5, 0.26, 0.02);
    pen.line(p.red, 0.04, [-0.05, -0.46], [-0.05, -0.2]);
  },
];

const CAT = 2;

/** How the sleepers of one bench lean: to the right when positive. The one with 0 holds them all. */
const DOMINOES: readonly (readonly number[])[] = [
  [0.96, 1, 1, 0.9, 0, -0.9, -1, -1],
  [0, -0.9, -1, 0.9, 1, 1, 0.94, 0],
  [1, 0.9, 0, -0.9, -1, 0.94, 0.9, 0],
  [0, -0.9, -1, -1, -0.96, 0, -0.9, -1],
];

// scheme-mode: semantic
export const commuterTrainDoze: PatternGenerator = {
  name: 'commuter-train-doze',
  displayName: 'Commuter Train Doze',
  description: 'The first train of the morning and everyone is asleep: heads lean on shoulders like dominoes, a schoolboy hangs from a strap, a man still holds his fish, a cat sleeps on the rack, a fox reads and the sun runs through the car.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const peopleSize = getParam(options, paramDefs, 'peopleSize');
    const dozing = getParam(options, paramDefs, 'dozing');
    const morningLight = getParam(options, paramDefs, 'morningLight');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const p = paintsOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.122, 20) * peopleSize;
    const [slideX, slideY, firstHue, firstRow, foxRoll, sunRoll] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);
    const seatAt = forkPlaces(rand);
    const peopleAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new InkPen(ctx, look, unit, 0.042);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.brights;
    const hueOf = (k: number) => toned(look, colors[wrap(k + Math.floor(firstHue * 7), colors.length)], night ? 0.5 : single ? 0.44 : 0.48);
    const [step, seats] = [0.98, 8];
    const door = 2.1;
    const module = step * seats + door;
    const down = 4.72;
    const offY = (slideY - 0.5) * down + 0.6;
    const slant = sunRoll < 0.5 ? 1 : -1;
    const sunny = night ? toned(look, p.gold, 0.62) : light(look, p.gold, 0.42);

    const first = Math.floor((-halfY - offY) / down) - 1;
    const last = Math.ceil((halfY + 3.6 - offY) / down) + 1;
    for (let row = first; row <= last; row++) {
      const seat = row * down + offY;
      if (seat - 3.6 > halfY || seat + 1.4 < -halfY) continue;
      const hueRow = hueOf(row * 2 + 1);
      const wall = night ? toned(look, lerpColor(bg, hueRow, 0.45), 0.2) : light(look, hueRow, single ? 0.66 : 0.62);
      const plush = hueOf(row * 2 + 3);
      const floor = night ? toned(look, lerpColor(bg, p.stone, 0.4), 0.14) : lerpColor(wall, ink, single ? 0.34 : 0.3);
      const [x0, x1] = [-halfX - 1, halfX + 1];
      pen.flat(wall, x0, seat - 3.56, x1 - x0, 4);
      pen.flat(floor, x0, seat + 0.36, x1 - x0, 0.92);
      const shift = slideX * module + row * module * 0.42;
      const starts: number[] = [];
      for (let m = Math.floor((x0 - shift) / module) - 1; shift + m * module < x1; m++) starts.push(m);

      // ── Windows, bench, doors
      const sky = night ? toned(look, lerpColor(p.red, p.gold, 0.4), mix(0.2, 0.42, morningLight)) : light(look, lerpColor(p.gold, p.pink, 0.4), mix(0.5, 0.66, morningLight));
      const land = [0.34, 0.62].map((t) => (night ? toned(look, lerpColor(p.blue, bg, t), 0.1 + t * 0.12) : lerpColor(p.blue, sky, 1 - t)));
      const view = (x: number, y: number, w: number, h: number, id: number) => {
        const trace = (c: Ctx) => c.roundRect(x, y, w, h, 0.16);
        pen.box(night ? light(look, wall, 0.2) : light(look, wall, 0.5), x - 0.12, y - 0.12, w + 0.24, h + 0.24, 0.24);
        pen.form(sky, trace);
        const [sunX, hill, town] = rolls(cellAt(row, id, 3), 3);
        pen.clip(trace, () => {
          if (wrap(id, 3) === 0) {
            const [sx, sy] = [x + w * mix(0.3, 0.7, sunX), y + h * mix(0.86, 0.42, morningLight)];
            pen.disc(night ? toned(look, p.gold, 0.7) : light(look, p.gold, 0.12), sx, sy, 0.44);
            pen.arc(night ? toned(look, p.gold, 0.7) : light(look, p.gold, 0.12), 0.045, sx, sy, 0.58, 0, TAU);
          }
          for (const y2 of [0.16, 0.26]) pen.line(night ? light(look, sky, 0.3) : pale, 0.05, [x + w * hill, y + h * y2], [x + w * hill + 0.9, y + h * y2]);
          pen.blob(land[1], [[x - 0.4, y + h + 0.3], [x - 0.2, y + h * (0.62 + hill * 0.14)], [x + w * 0.4, y + h * (0.5 + town * 0.2)], [x + w * 0.8, y + h * 0.7], [x + w + 0.4, y + h * (0.58 + sunX * 0.14)], [x + w + 0.4, y + h + 0.3]], 0);
          for (let k = 0; k < 6; k++) {
            const [bx, bh] = [x + ((k + town) / 6) * w, 0.2 + wrap(town * 7 + k * 0.37, 1) * 0.34];
            pen.flat(land[0], bx, y + h - bh, w / 7, bh);
            if (k % 2) pen.facet(land[0], [bx - 0.03, y + h - bh], [bx + w / 14, y + h - bh - 0.14], [bx + w / 7 + 0.03, y + h - bh]);
          }
        });
        pen.facet(withAlpha(pale, 0.3), [x + w * 0.1, y + h], [x + w * 0.3, y + h], [x + w * 0.5, y], [x + w * 0.3, y]);
      };
      const bars: [number, number][] = [];
      const cats: number[] = [];
      for (const m of starts) {
        const x = shift + m * module;
        if (x > x1 + 1 || x + module < x0 - 1) continue;
        const bench = seats * step;
        for (let k = 0; k < 3; k++) {
          const [wx, ww] = [x + 0.22 + k * (bench / 3), bench / 3 - 0.44];
          view(wx, seat - 2.42, ww, 1.36, m * 4 + k);
          bars.push([wx, ww]);
        }
        // Doors
        const dx = x + bench + 0.14;
        pen.box(light(look, wall, 0.26), dx, seat - 2.72, door - 0.28, 3.12, [0.14, 0.14, 0, 0]);
        for (const k of [0, 1]) view(dx + 0.22 + k * 0.86, seat - 2.34, 0.52, 1.5, m * 4 + 3);
        pen.line(ink, 0.035, [dx + door / 2 - 0.14, seat - 2.7], [dx + door / 2 - 0.14, seat + 0.4]);
        // Bench
        pen.box(plush, x + 0.04, seat - 0.98, bench - 0.08, 1.0, [0.2, 0.2, 0.02, 0.02]);
        const spots = light(look, plush, 0.42);
        for (let k = 0; k < seats * 3; k++) for (const j of [0, 1, 2]) pen.disc(spots, x + 0.24 + (k + (j % 2) * 0.5) * (step / 3), seat - 0.8 + j * 0.24, 0.045);
        pen.box(light(look, plush, 0.2), x + 0.02, seat - 0.08, bench - 0.04, 0.3, 0.08);
        const under = (c: Ctx) => c.rect(x + 0.14, seat + 0.22, bench - 0.28, 0.36);
        pen.form(deep(look, floor, 0.4), under, 0.03);
        dotTone(pen, under, deep(look, floor, 0.75), [x + 0.14, seat + 0.24, x + bench - 0.14, seat + 0.58], 0.11);
        // Rack with luggage
        const things = rolls(cellAt(row, m, 1), 8);
        for (let k = 0; k < 6; k++) {
          const cat = k === Math.floor(things[7] * 6);
          if (!cat && things[k] > 0.72) continue;
          const car: Car = { p, look, roll: things[k], hue: (n) => hueOf(n + k * 2 + m) };
          if (cat) cats.push(x + 0.76 + k * 1.28 + (things[k] < 0.36 ? 0.36 : -0.36));
          pen.at(x + 0.76 + k * 1.28, seat - 2.76, 1, (own) => LUGGAGE[cat ? CAT : [0, 1, 3][Math.floor((things[k] / 0.72) * 2.99)]](own, car), 0, things[k] < 0.36);
        }
        for (const y of [-2.72, -2.6]) {
          pen.line(ink, 0.11, [x + 0.06, seat + y], [x + bench - 0.06, seat + y]);
          pen.line(night ? pale : p.metal, 0.05, [x + 0.06, seat + y], [x + bench - 0.06, seat + y]);
        }
        for (let k = 0; k < 4; k++) pen.line(ink, 0.05, [x + 0.1 + (k * (bench - 0.2)) / 3, seat - 2.9], [x + 0.1 + (k * (bench - 0.2)) / 3, seat - 2.5]);
      }

      // ── Everybody on the bench, those who carry the others first
      for (const m of starts) {
        const x = shift + m * module;
        if (x > x1 + 1 || x + module < x0 - 1) continue;
        const pattern = DOMINOES[wrap(Math.floor(firstRow * DOMINOES.length) + m + row * 3, DOMINOES.length)];
        const depth = pattern.map((lean, k) => {
          let steps = 0;
          for (let n = k; pattern[n] && steps < 9; n += Math.sign(pattern[n])) steps++;
          return steps;
        });
        const fox = wrap(m + row + Math.floor(foxRoll * 3), 2) === 0 ? pattern.indexOf(0) : -1;
        const fishy = wrap(Math.floor(foxRoll * 11) + m * 3 + row * 5, seats);
        const [goods] = rolls(cellAt(row, m, 4), 1);
        const order = pattern.map((_, k) => k).sort((a, b) => depth[a] - depth[b]);
        for (const k of order) {
          const cx = x + (k + 0.5) * step;
          const [sizeRoll, crownRoll, ageRoll, tiltRoll, dipRoll, mouthRoll, burdenRoll, crossRoll, bubbleRoll, glassRoll, jitter, toneRoll] = rolls(seatAt(row, m, k), 12);
          const base = outfitOf(look, peopleAt(row, m, k), plush, ['none']);
          const lean = pattern[k];
          if (Math.abs(cx) > halfX + 1.3) continue;
          const car: Car = { p, look, roll: jitter, hue: (n) => hueOf(n + k + m) };
          if (k === fox) {
            pen.at(cx, seat, 1, (own) => drawFox(own, car));
            continue;
          }
          const fish = k === fishy;
          const child = lean !== 0 && sizeRoll < 0.2 && !fish;
          const age = child ? 'child' : ageRoll < 0.26 || fish ? 'old' : 'adult';
          const crowns: readonly Crown[] = child ? ['bobble', 'school', 'none', 'none'] : ['none', 'none', 'beanie', 'scarf', 'none', 'phones', 'turban', 'none', 'hood', 'none'];
          const who: Sleeper = { ...base, hair: age === 'old' ? distinct(base.skin, [light(look, p.stone, 0.7), pale], 60) : base.hair, crown: pick(crowns, crownRoll), age, glasses: !child && glassRoll < 0.24 };
          if (fish) Object.assign(who, { style: 3, crown: 'none', dress: 'trousers', glasses: false });
          const good = 1 + wrap(Math.floor(goods * 9) + k * 4, BURDENS.length - 1);
          const back = lean === 0 && dipRoll < 0.4;
          const size = child ? 0.76 : 0.96 + sizeRoll * 0.08;
          const tip = lean * dozing * (0.29 + tiltRoll * 0.07) * (child ? 1.15 : 1);
          pen.at(cx, seat + (child ? 0.03 : 0), size, (own) => drawSeated(own, {
            who, car, lean: tip, size,
            tilt: lean * mix(0.04, 0.34, dozing) + (lean ? 0 : (tiltRoll - 0.5) * 0.16),
            dip: (back ? -0.26 : lean ? 0.06 + dipRoll * 0.12 : 0.26) * mix(0.4, 1, dozing),
            mouth: back ? 1 : [0, 0, 2, 0, 1][Math.floor(mouthRoll * 5)],
            burden: fish ? BURDENS.length : burdenRoll < 0.3 || (child && good === BABY) ? 0 : good,
            crossed: crossRoll < 0.4,
            bubble: bubbleRoll < dozing * 0.3 ? bubbleRoll + 0.1 : 0,
            tone: toneRoll < 0.4,
          }), 0, false, 0.042 / size);
        }
      }

      // ── In front of the doors
      for (const m of starts) {
        const x = shift + m * module + seats * step;
        if (x > x1 + 1 || x + door < x0 - 1) continue;
        const [childRoll, swayRoll, crownRoll, dogRoll] = rolls(cellAt(row, m, 2), 4);
        for (const px of [x + 0.02, x + door - 0.02]) {
          pen.line(ink, 0.15, [px, seat - 3.4], [px, seat + 0.62]);
          pen.line(night ? pale : p.metal, 0.08, [px, seat - 3.4], [px, seat + 0.62]);
        }
        const base = outfitOf(look, peopleAt(row, m, 20), wall, ['none']);
        const child = childRoll < 0.68;
        const who: Sleeper = { ...base, style: child ? 0 : base.style, crown: child ? 'school' : crownRoll < 0.5 ? 'none' : 'beanie', age: child ? 'child' : 'adult', glasses: false, hat: child ? deep(look, near(look, 225, 0.3), single ? 0 : 0.3) : base.hat, trim: child ? p.gold : base.trim };
        const size = child ? 0.86 : 1.06;
        const strap = (-2.62 + (1 - size) * 0.95) / size;
        pen.disc(withAlpha(ink, 0.3), x + door / 2 - 0.1, seat + 1.0, 0.6, 0.09);
        pen.at(x + door / 2 - (swayRoll < 0.5 ? 0.1 : -0.1), seat + 0.06 + (1 - size) * 0.95, size, (own) => drawHanging(own, who, { p, look, roll: childRoll, hue: hueOf }, strap, 0.2 * dozing), (0.03 + 0.05 * dozing), swayRoll < 0.5, 0.042 / size);
        if (dogRoll < 0.4) pen.at(x + door / 2 + (swayRoll < 0.5 ? 0.62 : -0.62), seat + 1.06, 0.56, (own) => drawCat(own, light(look, p.stone, 0.5), p.dark, 'sleep'));
      }

      // ── The sun runs through the car
      const beam = withAlpha(sunny, (night ? 0.3 : 0.9) * morningLight);
      ctx.globalCompositeOperation = night ? 'source-over' : 'overlay'; // Keeps the ink black
      if (morningLight > 0) for (const [wx, ww] of bars) {
        const fall = slant * 2.5;
        for (const [a, b] of [[0.04, 0.46], [0.54, 0.96]]) pen.facet(beam, [wx + ww * a, seat - 2.3], [wx + ww * b, seat - 2.3], [wx + ww * b + fall, seat + 1.28], [wx + ww * a + fall, seat + 1.28]);
      }
      ctx.globalCompositeOperation = 'source-over';
      // Ceiling with straps that all swing the same way
      const lid = night ? light(look, wall, 0.1) : light(look, wall, 0.34);
      const swing = slant * 0.16 * mix(0.4, 1, dozing);
      for (const m of starts) for (let k = 0; k < 4; k++) {
        const sx = shift + m * module + 0.98 + k * 1.96;
        if (Math.abs(sx) > halfX + 1 || cats.some((at) => Math.abs(at - sx - Math.sin(-swing) * 0.5) < 0.62)) continue;
        pen.at(sx, seat - 3.4, 1, (own) => {
          own.line(ink, 0.12, [0, 0], [0, 0.42]);
          own.line(p.wood, 0.06, [0, 0], [0, 0.42]);
          own.arc(ink, 0.12, 0, 0.55, 0.13, 0, TAU);
          own.arc(p.gold, 0.06, 0, 0.55, 0.13, 0, TAU);
        }, swing);
      }
      pen.flat(lid, x0, seat - 3.58, x1 - x0, 0.2);
      pen.line(ink, 0.045, [x0, seat - 3.38], [x1, seat - 3.38]);
      pen.flat(ink, x0, seat + 1.12, x1 - x0, 0.1);
    }
    ctx.restore();
  },
};
