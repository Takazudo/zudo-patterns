import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'animalSize', label: 'Animal Size', min: 0.88, max: 1.08, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'organKinds', label: 'Organ Kinds', min: 3, max: 10, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'pupils', label: 'Pupils', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top';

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

/** The whole numbers from the first to the last place of a row that can show */
function span(from: number, to: number, step: number, shift: number, margin = 1): number[] {
  const first = Math.floor((from - shift) / step) - margin;
  const last = Math.ceil((to - shift) / step) + margin;
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
}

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

/** Colours from the palette with an even strength for large areas; at least four */
function dyes(look: Look, level = look.night ? 0.54 : 0.48): string[] {
  if (look.single) return [0.36, 0.62, 0.48, 0.76].map((by) => lerpColor(look.ink, look.pale, by));
  const list = [...new Set(look.brights)].map((color) => toned(look, color, level));
  while (list.length < 4) list.push(lerpColor(list[list.length - 1], list.length % 2 ? look.pale : look.ink, 0.32));
  return list;
}

/** The colours of `list` from a place on, clear of what lies behind first */
function turned(list: readonly string[], from: number): string[] {
  const start = wrap(Math.floor(from), list.length);
  return [...list.slice(start), ...list.slice(0, start)];
}
/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}
/** Colours by hue and brightness. `plain` is the brightness that keeps things apart when the palette has hardly any hue. */
type Tone = (hue: number, level: number, plain?: number) => string;

function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

// ── The scene ─────────

/** The endless plane with the colours that most things on it need */
interface Kit extends Scene {
  look: Look;
  tone: Tone;
  cloths: readonly string[];
  white: string;
  line: string;
  gold: string;
  red: string;
  blue: string;
  green: string;
  wood: string;
  pink: string;
}

/** Puts the origin in the middle and makes one unit `share` of the short side. The caller restores the context. */
function openKit(ctx: Ctx, options: PatternOptions, granularity: number, share: number, smallest: number, rim: number): Kit {
  const { bg, fgColors } = setupPatternRender(ctx, options);
  const look = lookOf(bg, fgColors);
  const { ink, pale, single, night } = look;
  const tone = toneOf(look);
  return {
    ...openScene(options, ctx, look, unitOf(options, granularity, share, smallest), rim),
    look,
    tone,
    cloths: dyes(look, night ? 0.56 : 0.5),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    line: lerpColor(ink, near(look, 20, 0.2), 0.2),
    gold: tone(44, 0.74, 0.8),
    red: tone(4, 0.5, 0.4),
    blue: tone(212, 0.44, 0.34),
    green: tone(150, 0.44, 0.5),
    wood: tone(26, 0.44, 0.44),
    pink: tone(350, 0.7, 0.72),
  };
}

type BalloonKind = 'round' | 'spiky' | 'square' | 'cloud';

/** A speech balloon with half sizes `w` and `h` whose tail ends at `tip`, all about (x, y) */
function balloon(pen: Pen, kind: BalloonKind, color: string, x: number, y: number, w: number, h: number, tip: Dot, rim?: number) {
  const angle = Math.atan2((tip[1] - y) / h, (tip[0] - x) / w);
  const edge = (t: number, k = 0.86): Dot => [x + Math.cos(t) * w * k, y + Math.sin(t) * h * k];
  const tail = (c: Ctx) => {
    c.moveTo(...edge(angle - 0.3));
    c.lineTo(...tip);
    c.lineTo(...edge(angle + 0.3));
    c.closePath();
  };
  const body = (c: Ctx) => {
    if (kind === 'square') c.roundRect(x - w, y - h, w * 2, h * 2, Math.min(w, h) * 0.24);
    else if (kind === 'spiky') {
      for (let i = 0; i < 26; i++) c.lineTo(...edge((i / 26) * TAU, i % 2 ? 0.98 : i % 4 ? 1.22 : 1.34));
      c.closePath();
    } else if (kind === 'cloud') {
      for (let i = 0; i < 9; i++) {
        const t = (i / 9) * TAU;
        const [px, py] = edge(t, 0.74);
        c.moveTo(px + w * 0.38, py);
        c.ellipse(px, py, w * 0.38, h * 0.4, 0, 0, TAU);
      }
    } else c.ellipse(x, y, w, h, 0, 0, TAU);
  };
  pen.form(color, tail, rim);
  pen.form(color, body, rim);
  pen.form(color, tail, 0);
  if (kind === 'cloud') pen.disc(color, x, y, w * 0.8, h * 0.8);
}

// ── What is inside. A room is one wide and one high, its floor on y = 1. ─────────

type Organ = 'fridge' | 'pumps' | 'conductor' | 'stairs' | 'shelves' | 'stove' | 'ice' | 'bath' | 'gears' | 'library';
const ORGANS: readonly Organ[] = ['fridge', 'pumps', 'conductor', 'stairs', 'shelves', 'stove', 'ice', 'bath', 'gears', 'library'];

function fish(pen: Pen, color: string, eye: string, x: number, y: number, size: number, turn = 0) {
  pen.at(x, y, size, (p) => {
    p.poly(color, [[0.3, 0], [0.62, -0.26], [0.62, 0.26]], 0.05);
    p.ball(color, -0.05, 0, 0.44, 0.25, 0, 0.05);
    p.disc(eye, -0.28, -0.05, 0.06);
  }, turn);
}

function gear(pen: Pen, color: string, hub: string, x: number, y: number, r: number, turn: number) {
  pen.poly(color, Array.from({ length: 32 }, (_, i): Dot => polar(r * (i % 4 < 2 ? 1 : 0.76), (i / 32) * TAU + turn, x, y)), 0.03);
  pen.disc(hub, x, y, r * 0.34);
}

function organ(pen: Pen, kit: Kit, what: Organ, tint: string) {
  const { look, white, line, gold, red, blue, green, wood } = kit;
  const steel = lerpColor(look.pale, look.ink, 0.32);
  if (what === 'fridge') {
    // Open, with the light on
    pen.box(white, 0.2, 0.1, 0.56, 0.86, 0.06, 0.03);
    pen.flat(lerpColor(gold, white, 0.45), 0.25, 0.16, 0.46, 0.74, 0.03);
    for (const y of [0.4, 0.65]) pen.line(steel, 0.03, [0.25, y], [0.71, y]);
    fish(pen, blue, line, 0.47, 0.3, 0.3);
    fish(pen, red, line, 0.46, 0.55, 0.3);
    pen.box(white, 0.3, 0.71, 0.12, 0.18, 0.02, 0.02);
    pen.ball(green, 0.58, 0.81, 0.09, 0.09, 0, 0.02);
    pen.poly(white, [[0.2, 0.1], [0.04, 0.02], [0.04, 1], [0.2, 0.96]], 0.03);
    pen.line(steel, 0.035, [0.08, 0.4], [0.08, 0.6]);
  } else if (what === 'pumps') {
    for (const [i, x] of [0.28, 0.74].entries()) {
      pen.box(steel, x - 0.05, 0.06 + i * 0.1, 0.1, 0.4, 0.02, 0.025);
      pen.box(gold, x - 0.14, 0.04 + i * 0.1, 0.28, 0.09, 0.03, 0.025);
      pen.form(i ? tint : red, (c) => {
        c.moveTo(x, 0.94);
        c.bezierCurveTo(x - 0.34, 0.66, x - 0.24, 0.32, x, 0.5);
        c.bezierCurveTo(x + 0.24, 0.32, x + 0.34, 0.66, x, 0.94);
      }, 0.03);
    }
    pen.curve(line, 0.11, [[0.36, 0.76], [0.51, 0.86], [0.64, 0.72]]);
    pen.curve(steel, 0.06, [[0.36, 0.76], [0.51, 0.86], [0.64, 0.72]]);
  } else if (what === 'conductor') {
    pen.box(wood, 0.28, 0.8, 0.44, 0.2, 0.03, 0.025);
    pen.at(0.5, 0.82, 0.74, (p) => {
      p.poly(line, [[-0.16, -0.5], [0.16, -0.5], [0.2, 0], [-0.2, 0]], 0.02);
      p.poly(white, [[-0.06, -0.5], [0.06, -0.5], [0, -0.22]], 0.01);
      p.limb(line, [[-0.14, -0.44], [-0.34, -0.56], [-0.36, -0.76]], [0.05, 0.05, 0.04], 0.02);
      p.limb(line, [[0.14, -0.44], [0.34, -0.52], [0.4, -0.7]], [0.05, 0.05, 0.04], 0.02);
      p.line(white, 0.03, [0.4, -0.72], [0.62, -0.94]);
      p.ball(line, 0, -0.66, 0.18, 0.18, 0, 0.02);
      for (const s of [-1, 1]) p.disc(white, s * 0.06, -0.64, 0.07, 0.08);
      for (const s of [-1, 1]) p.disc(line, s * 0.06, -0.65, 0.025);
      p.facet(gold, [-0.05, -0.6], [0.05, -0.6], [0, -0.52]);
      for (const s of [-1, 1]) p.poly(red, [[0, -0.47], [s * 0.09, -0.52], [s * 0.09, -0.41]], 0.01);
    });
  } else if (what === 'stairs') {
    pen.form(tint, (c) => {
      c.moveTo(0.02, 1);
      for (let i = 0; i < 5; i++) {
        c.lineTo(0.06 + i * 0.18, 0.92 - i * 0.16);
        c.lineTo(0.24 + i * 0.18, 0.92 - i * 0.16);
      }
      c.lineTo(0.96, 1);
      c.closePath();
    }, 0.025);
    pen.line(gold, 0.04, [0.06, 0.6], [0.82, -0.02]);
    for (let i = 0; i < 4; i++) pen.line(gold, 0.025, [0.14 + i * 0.18, 0.55 - i * 0.148], [0.14 + i * 0.18, 0.9 - i * 0.16]);
    fish(pen, blue, line, 0.36, 0.5, 0.26, -0.5);
  } else if (what === 'shelves') {
    for (const y of [0.32, 0.63, 0.94]) pen.box(wood, 0.04, y, 0.92, 0.06, 0.01, 0.02);
    for (const [k, y] of [0.21, 0.52, 0.83].entries()) for (const x of [0.2, 0.52, 0.82]) fish(pen, [red, blue, tint, gold][(k + Math.round(x * 5)) % 4], line, x, y, 0.24);
  } else if (what === 'stove') {
    pen.box(line, 0.44, -0.02, 0.12, 0.3, 0.01, 0.02);
    pen.box(lerpColor(look.ink, look.pale, 0.22), 0.16, 0.24, 0.68, 0.68, 0.08, 0.03);
    pen.box(gold, 0.27, 0.42, 0.46, 0.36, 0.05, 0.03);
    pen.blob(red, [[0.5, 0.46], [0.6, 0.6], [0.6, 0.74], [0.4, 0.74], [0.4, 0.6]], 0);
    pen.disc(lerpColor(gold, white, 0.5), 0.5, 0.7, 0.055, 0.07);
    for (const x of [0.24, 0.76]) pen.line(line, 0.05, [x, 0.92], [x, 1]);
  } else if (what === 'ice') {
    const cold = lerpColor(kit.tone(200, 0.7, 0.72), white, 0.35);
    for (const [x, y] of [[0.08, 0.62], [0.4, 0.62], [0.24, 0.28]]) {
      pen.box(cold, x, y, 0.32, 0.34, 0.05, 0.025);
      pen.line(white, 0.04, [x + 0.07, y + 0.18], [x + 0.17, y + 0.08]);
    }
    pen.line(steel, 0.06, [0.86, 0.1], [0.86, 0.98]);
    pen.line(red, 0.06, [0.86, 0.12], [0.7, 0.16], [0.62, 0.3]);
  } else if (what === 'bath') {
    for (const x of [0.22, 0.78]) pen.ball(gold, x, 0.94, 0.06, 0.06, 0, 0.02);
    pen.form(white, (c) => {
      c.moveTo(0.04, 0.5);
      c.lineTo(0.96, 0.5);
      c.bezierCurveTo(0.92, 0.94, 0.8, 0.94, 0.5, 0.94);
      c.bezierCurveTo(0.2, 0.94, 0.08, 0.94, 0.04, 0.5);
    }, 0.03);
    for (const [x, y, r] of [[0.2, 0.46, 0.1], [0.36, 0.4, 0.12], [0.55, 0.42, 0.12], [0.72, 0.46, 0.1]]) pen.ball(lerpColor(blue, white, 0.75), x, y, r, r, 0, 0.02);
    pen.ball(gold, 0.52, 0.24, 0.12, 0.1, 0, 0.02);
    pen.ball(gold, 0.6, 0.12, 0.08, 0.08, 0, 0.02);
    pen.facet(red, [0.67, 0.09], [0.76, 0.13], [0.67, 0.16]);
    pen.disc(line, 0.62, 0.1, 0.016);
  } else if (what === 'gears') {
    gear(pen, gold, line, 0.34, 0.42, 0.3, 0.1);
    gear(pen, tint, line, 0.72, 0.68, 0.24, 0.3);
    gear(pen, red, line, 0.74, 0.22, 0.15, 0);
  } else {
    for (const y of [0.46, 0.94]) pen.box(wood, 0.04, y, 0.92, 0.06, 0.01, 0.02);
    for (const [k, y] of [0.46, 0.94].entries()) for (let i = 0; i < 6; i++) {
      const h = 0.26 + ((i * 7 + k * 3) % 4) * 0.035;
      pen.box([red, blue, gold, green, white, tint][(i + k * 2) % 6], 0.08 + i * 0.14, y - h, 0.12, h, 0.015, 0.02);
    }
  }
}

/** The points of the chart are counted in dots, like dice */
function point(pen: Pen, kit: Kit, count: number, x: number, y: number) {
  const { white, line } = kit;
  pen.ball(white, x, y, 0.105);
  const dots: readonly Dot[] = count === 1 ? [[0, 0]] : count === 2 ? [[-0.4, 0], [0.4, 0]] : count === 3 ? [[-0.42, 0.32], [0.42, 0.32], [0, -0.4]] : [[-0.36, -0.36], [0.36, -0.36], [-0.36, 0.36], [0.36, 0.36]];
  for (const [a, b] of dots) pen.disc(line, x + a * 0.1, y + b * 0.1, 0.022);
}

interface Subject {
  coat: string;
  belly: string;
  bill: string;
  organs: readonly Organ[];
  tints: readonly string[];
  side: boolean;
}

/** The large penguin, two units high, opened like a cupboard */
function drawSubject(pen: Pen, kit: Kit, { coat, belly, bill, organs, tints, side }: Subject) {
  const { look, white, line, red, gold } = kit;
  for (const s of [-1, 1]) {
    const x = s * 0.24 + (side ? 0.08 : 0);
    pen.blob(bill, [[x - 0.1, -0.12], [x + 0.1, -0.12], [x + 0.2 + (side ? 0.1 : s * 0.04), 0], [x + 0.02, 0.05], [x - 0.18 + (side ? 0.1 : s * 0.04), 0]]);
  }
  // The feet are only rented
  pen.line(line, 0.02, [-0.32, -0.02], [-0.6, -0.08]);
  pen.at(-0.58, -0.08, 1.15, (p) => {
    p.poly(gold, [[-0.07, 0], [0, -0.07], [0.2, -0.07], [0.2, 0.09], [0, 0.09]]);
    p.disc(line, 0, 0.01, 0.022);
    for (const y of [-0.025, 0.04]) p.line(line, 0.018, [0.055, y], [0.165, y]);
  }, Math.PI - 0.1);
  const shape: Dot[] = side
    ? [[0.06, -1.98], [0.32, -1.88], [0.4, -1.62], [0.38, -1.4], [0.6, -1], [0.64, -0.55], [0.44, -0.14], [0, -0.06], [-0.46, -0.08], [-0.7, 0], [-0.52, -0.42], [-0.44, -1], [-0.28, -1.42], [-0.26, -1.76]]
    : [[0, -1.98], [0.32, -1.86], [0.42, -1.56], [0.46, -1.3], [0.62, -0.95], [0.64, -0.5], [0.46, -0.12], [0, -0.04], [-0.46, -0.12], [-0.64, -0.5], [-0.62, -0.95], [-0.46, -1.3], [-0.42, -1.56], [-0.32, -1.86]];
  if (!side) for (const s of [-1, 1]) pen.limb(coat, [[s * 0.44, -1.22], [s * 0.76, -0.92], [s * 0.86, -0.56]], [0.1, 0.12, 0.04]);
  else pen.limb(coat, [[-0.3, -1.16], [-0.66, -0.9], [-0.86, -0.62]], [0.09, 0.12, 0.04]);
  pen.blob(coat, shape);
  if (side) {
    pen.blob(belly, [[0.16, -1.86], [0.33, -1.74], [0.36, -1.5], [0.14, -1.5], [0.04, -1.68]], 0);
    pen.poly(bill, [[0.34, -1.76], [0.72, -1.62], [0.33, -1.56]]);
    pen.disc(line, 0.2, -1.7, 0.05, 0.065);
    pen.disc(white, 0.185, -1.725, 0.018);
    pen.disc(lerpColor(red, belly, 0.4), 0.16, -1.58, 0.06, 0.04);
  } else {
    for (const s of [-1, 1]) pen.disc(belly, s * 0.15, -1.66, 0.18, 0.2);
    for (const s of [-1, 1]) {
      pen.disc(line, s * 0.16, -1.68, 0.05, 0.065);
      pen.disc(white, s * 0.16 - 0.017, -1.705, 0.018);
      pen.disc(lerpColor(red, belly, 0.4), s * 0.26, -1.57, 0.055, 0.04);
    }
    pen.poly(bill, [[-0.11, -1.61], [0.11, -1.61], [0, -1.45]]);
  }
  // The opening: three floors with rooms
  const cx = side ? 0.08 : 0;
  const open = (c: Ctx) => traceSmooth(c, [[cx, -1.38], [cx + 0.3, -1.3], [cx + 0.48, -0.9], [cx + 0.48, -0.44], [cx + 0.3, -0.16], [cx, -0.12], [cx - 0.3, -0.16], [cx - 0.48, -0.44], [cx - 0.48, -0.9], [cx - 0.3, -1.3]]);
  pen.form(belly, open, 0.075, white);
  pen.clip(open, () => {
    const floors: readonly (readonly [number, number, number, number, number])[] = [[-0.21, -1.35, 0.42, 0.42, 0], [-0.46, -0.93, 0.46, 0.42, 1], [0, -0.93, 0.46, 0.42, 2], [-0.42, -0.51, 0.42, 0.37, 3], [0, -0.51, 0.42, 0.37, 4]];
    for (const [x, y, w, h, i] of floors) {
      pen.flat(lerpColor(belly, tints[i % tints.length], 0.3), i === 0 ? cx - 0.6 : cx + x, y - (i === 0 ? 0.1 : 0), i === 0 ? 1.2 : w, h + (i === 0 ? 0.1 : i > 2 ? 0.1 : 0));
      pen.at(cx + x + (w - h) / 2, y + 0.015, h - 0.03, (p) => organ(p, kit, organs[i], tints[(i + 1) % tints.length]));
    }
    for (const y of [-0.93, -0.51]) pen.line(line, 0.03, [cx - 0.6, y], [cx + 0.6, y]);
    pen.line(line, 0.03, [cx, -0.93], [cx, 0]);
  });
  pen.form(withAlpha(white, 0), open, 0.03, look.ink);
}

type Hat3 = 'none' | 'cap' | 'bobble' | 'band' | 'bow' | 'top' | 'scholar';

/** A pupil or a teacher, one unit high */
function smallPenguin(pen: Pen, kit: Kit, coat: string, bill: string, hat: Hat3, color: string, mood: 'look' | 'laugh' | 'sleep' | 'cross' | 'open', wings: readonly [number, number], scarf: boolean, stick?: Dot) {
  const { look, white, line, red, gold } = kit;
  for (const s of [-1, 1]) pen.blob(bill, [[s * 0.05, -0.06], [s * 0.13, -0.08], [s * 0.26, -0.01], [s * 0.2, 0.035], [s * 0.05, 0.03]]);
  pen.blob(coat, [[0, -1], [0.2, -0.93], [0.27, -0.72], [0.29, -0.5], [0.34, -0.26], [0.26, -0.05], [0, 0], [-0.26, -0.05], [-0.34, -0.26], [-0.29, -0.5], [-0.27, -0.72], [-0.2, -0.93]]);
  pen.disc(white, 0, -0.27, 0.23, 0.25);
  for (const s of [-1, 1]) pen.disc(white, s * 0.088, -0.73, 0.112, 0.145);
  for (const s of [-1, 1]) {
    if (mood === 'laugh' || mood === 'sleep') pen.arc(line, 0.024, s * 0.095, mood === 'sleep' ? -0.79 : -0.75, 0.038, mood === 'sleep' ? 0.1 : Math.PI, mood === 'sleep' ? Math.PI - 0.1 : TAU);
    else pen.disc(line, s * 0.095, -0.76, 0.028, 0.037);
    if (mood === 'cross') pen.line(line, 0.026, [s * 0.05, -0.83], [s * 0.15, -0.88]);
    pen.disc(lerpColor(red, white, 0.4), s * 0.16, -0.68, 0.035, 0.024);
  }
  if (mood === 'open') pen.ball(bill, 0, -0.655, 0.055, 0.06, 0, 0.014);
  else pen.poly(bill, [[-0.065, -0.7], [0.065, -0.7], [0, -0.61]], 0.014);
  if (scarf) {
    pen.limb(color, [[-0.24, -0.54], [0, -0.49], [0.24, -0.54]], [0.05, 0.055, 0.05]);
    pen.limb(color, [[0.12, -0.5], [0.16, -0.36], [0.14, -0.25]], [0.045, 0.045, 0.05]);
  }
  wings.forEach((lift, i) => {
    const s = i ? 1 : -1;
    const angle = Math.PI / 2 - lift * (Math.PI / 2);
    const from: Dot = [s * 0.27, -0.49];
    const tip: Dot = [from[0] + s * Math.cos(angle) * 0.28, from[1] + Math.sin(angle) * 0.28];
    if (i && stick) {
      pen.line(line, 0.05, tip, stick);
      pen.line(gold, 0.028, tip, stick);
      pen.ball(red, ...stick, 0.032, 0.032, 0, 0.014);
    }
    pen.limb(coat, [from, [mix(from[0], tip[0], 0.55) + s * 0.03, mix(from[1], tip[1], 0.55)], tip], [0.05, 0.062, 0.028]);
  });
  if (hat === 'scholar') {
    pen.box(line, -0.17, -1.04, 0.34, 0.12, 0.03, 0.014);
    pen.poly(lerpColor(line, look.pale, 0.12), [[-0.34, -1.06], [0, -1.18], [0.34, -1.06], [0, -0.96]], 0.016);
    pen.line(gold, 0.025, [0, -1.07], [0.26, -1.02], [0.27, -0.88]);
  } else if (hat !== 'none') pen.at(0, -0.73, 0.235, (h) => drawHat(h, hat, color, true), 0, false, 0.08);
}

const [WIDE, HIGH] = [2.16, 2.86];
const HATS: readonly Hat3[] = ['cap', 'bobble', 'none', 'bow', 'cap', 'band', 'bobble', 'top'];

// scheme-mode: semantic — bg tints the classroom, foregrounds the charts, caps and machines
export const penguinAnatomyChart: PatternGenerator = {
  name: 'penguin-anatomy-chart',
  displayName: 'Penguin Anatomy Chart',
  description:
    'How does a penguin work? Inside there are a fridge, two pumps and a very small conductor, the feet are rented, and the one who has to hold the chart does not agree with point four at all.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const kit = openKit(ctx, options, getParam(options, paramDefs, 'granularity'), 0.236, 58, 0.018);
    const animalSize = getParam(options, paramDefs, 'animalSize');
    const kinds = Math.round(getParam(options, paramDefs, 'organKinds'));
    const pupils = getParam(options, paramDefs, 'pupils');
    const { pen, hx, hy, see, look, tone, cloths, white, line, gold, red, wood } = kit;
    const { ink, pale, night, single, bg } = look;
    const [slideX, slideY, first, second] = rolls(forkRand(rand), 4);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, ORGANS.length);

    const wall = night ? lerpColor(bg, tone(200, 0.36, 0.24), 0.42) : lerpColor(bg, tone(165, 0.78, 0.86), 0.5);
    const floor = night ? lerpColor(wall, tone(28, 0.4, 0.34), 0.45) : lerpColor(wall, tone(30, 0.5, 0.5), 0.5);
    const coats = [lerpColor(ink, tone(220, 0.3, 0.2), 0.45), lerpColor(ink, tone(250, 0.36, 0.3), 0.6), single ? lerpColor(ink, pale, 0.34) : lerpColor(ink, tone(190, 0.36, 0.34), 0.72)];
    const plumes = night ? [tone(215, 0.46, 0.5), tone(260, 0.46, 0.46), tone(185, 0.46, 0.54)] : coats;
    const bill = single ? lerpColor(ink, pale, 0.66) : lerpColor(gold, red, 0.35);
    const papers = [48, 200, 350, 130].map((h) => lerpColor(white, tone(h, 0.76, 0.82), 0.42));
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH + 1.2];
    for (const j of span(-hy, hy, HIGH, offY, 1)) {
      const y = offY + j * HIGH;
      if (y + 0.3 < -hy || y - HIGH > hy) continue;
      pen.flat(wall, -hx, y - HIGH + 0.16, hx * 2, HIGH);
      const quiet = night ? lerpColor(wall, pale, 0.07) : lerpColor(wall, ink, 0.07);
      const shift = offX + wrap(j, 2) * WIDE * 0.5;
      for (const k of span(-hx, hx, WIDE / 6, shift, 1)) pen.flat(quiet, shift + (k * WIDE) / 6, y - HIGH + 0.16, WIDE / 12, HIGH - 0.4);
      pen.box(floor, -hx - 1, y - 0.36, hx * 2 + 2, 0.52);
      pen.box(wood, -hx - 1, y - 0.42, hx * 2 + 2, 0.07);
      const cols = span(-hx, hx, WIDE, shift, 1).filter((i) => see(shift + i * WIDE, y - 1.3, 1.9));
      for (const i of cols) {
        const x = shift + i * WIDE;
        const own = rolls(place(i, j), 8);
        const side = wrap(i + j, 2) === 1;
        const flip = side && own[0] < 0.5;
        const n = i * 5 + j * 3 + Math.floor(first * 50);
        const paper = papers[wrap(i + j * 2 + Math.floor(second * 4), 4)];
        const organs = Array.from({ length: 5 }, (_, k) => ORGANS[deck[wrap(n + k, kinds)]]);
        // Sheet with two rods, on a hook
        const [top, w] = [y - 2.62, 0.96];
        pen.box(withAlpha(ink, 0.18), x - w + 0.05, top + 0.06, w * 2, 2.16, 0, 0);
        pen.box(paper, x - w, top, w * 2, 2.16, 0.02);
        const halo = distinct(paper, [lerpColor(paper, cloths[wrap(i + j, cloths.length)], 0.42), lerpColor(paper, ink, 0.3)], 30);
        pen.disc(halo, x, top + 1.02, 0.8, 0.88);
        pen.at(x, top + 2.02, 0.95 * animalSize, (p) => {
          drawSubject(p, kit, {
            coat: distinct(halo, [coats[wrap(n, coats.length)], pale, ink], 70), belly: lerpColor(white, paper, 0.3), bill, organs, side,
            tints: turned(cloths, n),
          });
          // Pointer lines from the rooms to the points
          for (const [k, [sx, ty, fx, fy]] of ([[-1, -1.72, -0.1, -1.18], [1, -1.4, 0.24, -0.82], [-1, -0.46, -0.26, -0.42], [1, -0.62, 0.28, -0.36]] as const).entries()) {
            const px = sx * 0.83;
            p.line(line, 0.024, [fx + (side ? 0.08 : 0), fy], [sx * 0.6, ty], [px, ty]);
            p.disc(line, fx + (side ? 0.08 : 0), fy, 0.032);
            point(p, kit, k + 1, px, ty);
          }
        }, 0, flip);
        for (const e of [0, 2.16]) {
          pen.box(wood, x - w - 0.06, top + e - 0.04, w * 2 + 0.12, 0.09, 0.04);
          for (const s of [-1, 1]) pen.ball(gold, x + s * (w + 0.08), top + e, 0.05);
        }
        // Lines that say nothing, in two corners
        for (const [k, s] of [-1, 1].entries()) for (const r of [0, 1]) pen.line(withAlpha(line, 0.5), 0.022, [x + s * 0.56, top + (k ? 0.16 : 1.98) + r * 0.07], [x + s * (0.84 - r * 0.08), top + (k ? 0.16 : 1.98) + r * 0.07]);
      }
      for (const i of cols) {
        const x = shift + i * WIDE;
        const own = rolls(place(i, j), 8);
        const side = wrap(i + j, 2) === 1;
        const flip = side && own[0] < 0.5;
        const n = i * 5 + j * 3 + Math.floor(first * 50);
        const coat = distinct(wall, [plumes[wrap(n + 1, plumes.length)], pale, ink], 40);
        const top = y - 2.62;
        // Holds the chart and does not agree with point four
        const four: Dot = [x + (flip ? -1 : 1) * 0.79 * animalSize, top + 2.02 - 0.59 * animalSize];
        const [px, py] = [x + (flip ? -1 : 1) * 1.08, y + 0.02];
        // The one of the chart on the left may stand there already
        if (flip && !(wrap(i - 1 + j, 2) === 1 && place(i - 1, j)() < 0.5)) continue;
        const sulky = own[1] < 0.72;
        const size = 0.86;
        const reach: Dot = [((four[0] - px) * (flip ? -1 : 1)) / -size, (four[1] - py) / size + 0.1];
        pen.disc(withAlpha(ink, 0.2), px, py, 0.27, 0.05);
        pen.at(px, py, size, (p) => smallPenguin(p, kit, coat, bill, 'scholar', red, sulky ? 'cross' : 'open', [0.1, 1.1], false, [Math.max(0.2, Math.min(0.46, reach[0])), reach[1]]), 0, !flip);
        if (sulky) {
          const [bx, by] = [px + (flip ? -0.02 : 0.02), py - 1.5];
          balloon(pen, 'spiky', white, bx, by, 0.23, 0.2, [px, py - 0.92]);
          pen.at(bx, by, 1.1, (p) => {
            point(p, kit, 4, 0, 0);
            p.line(red, 0.045, [-0.14, 0.12], [0.14, -0.12]);
          });
        }
      }
      // The class in front
      for (const k of span(-hx, hx, WIDE / 4, shift, 1)) {
        const own = rolls(place(k, j, 2), 7);
        const slot = wrap(k, 4);
        if (own[0] >= pupils || slot === 2) continue;
        const x = shift + ((k + 0.12) * WIDE) / 4 + (own[1] - 0.5) * 0.08;
        const fy = y + 0.1 + (slot % 2) * 0.03;
        const color = distinct(plumes[0], [cloths[wrap(k + j, cloths.length)], red, pale], 80);
        const coat = distinct(floor, [plumes[wrap(k, plumes.length)], pale, ink], 40);
        const mood = own[2] < 0.12 ? 'sleep' : own[2] < 0.45 ? 'laugh' : own[2] < 0.7 ? 'open' : 'look';
        const up = own[3] < 0.35;
        pen.disc(withAlpha(ink, 0.2), x, fy, 0.18, 0.035);
        pen.at(x, fy, 0.56 + own[4] * 0.06, (p) => smallPenguin(p, kit, coat, bill, HATS[wrap(k * 3 + j, HATS.length)], color, mood, [0.15, up ? 1.7 : 0.4], own[5] < 0.6, up ? [0.42, -1.22] : undefined), 0, own[6] < 0.5);
      }
    }
    ctx.restore();
  },
};
