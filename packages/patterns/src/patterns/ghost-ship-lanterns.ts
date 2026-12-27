import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shipSize', label: 'Ship Size', min: 0.86, max: 1.1, step: 0.02, defaultValue: 1 },
  { type: 'slider', key: 'lanternGlow', label: 'Lantern Glow', min: 0.5, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crew', label: 'Crew', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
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
type Feel = 'smile' | 'laugh' | 'shut' | 'sleep' | 'open' | 'proud' | 'cross' | 'puzzled' | 'shy' | 'wink';

/** Eyes and a mouth on any thing, about one unit to each side */
function drawFace(pen: Pen, base: string, feel: Feel, blush?: string, look2 = 0) {
  const { look } = pen;
  const dark = distinct(base, [look.ink, look.pale], 100);
  const dx = look2 * 0.18;
  for (const s of [-1, 1]) {
    const x = s * 0.42 + dx;
    if (blush) pen.disc(lerpColor(blush, base, 0.35), s * 0.72 + dx, 0.2, 0.19, 0.13);
    if (feel === 'shut' || feel === 'laugh' || feel === 'proud' || (feel === 'wink' && s > 0)) pen.arc(dark, 0.12, x, 0.04, 0.17, Math.PI + 0.15, TAU - 0.15);
    else if (feel === 'sleep') pen.arc(dark, 0.12, x, -0.12, 0.17, 0.15, Math.PI - 0.15);
    else {
      pen.disc(dark, x, -0.06, 0.13, feel === 'open' || feel === 'puzzled' ? 0.19 : 0.16);
      pen.disc(distinct(dark, [look.pale, look.ink], 90), x - 0.04, -0.12, 0.045);
    }
    if (feel === 'cross') pen.line(dark, 0.1, [x - s * 0.17, -0.27], [x + s * 0.17, -0.4]);
    if (feel === 'puzzled') pen.line(dark, 0.09, [x - 0.16, -0.38 - (s > 0 ? 0.12 : 0)], [x + 0.16, -0.38 - (s > 0 ? 0.16 : 0)]);
  }
  if (feel === 'laugh' || feel === 'open') pen.form(dark, (c) => {
    if (feel === 'open') c.ellipse(dx, 0.4, 0.13, 0.17, 0, 0, TAU);
    else {
      c.moveTo(dx - 0.3, 0.26);
      c.quadraticCurveTo(dx, 0.34, dx + 0.3, 0.26);
      c.bezierCurveTo(dx + 0.26, 0.72, dx - 0.26, 0.72, dx - 0.3, 0.26);
    }
  }, 0);
  else if (feel === 'cross') pen.arc(dark, 0.1, dx, 0.58, 0.2, Math.PI * 1.2, Math.PI * 1.8);
  else if (feel === 'puzzled') pen.curve(dark, 0.1, [[dx - 0.2, 0.4], [dx - 0.05, 0.34], [dx + 0.08, 0.42], [dx + 0.22, 0.36]]);
  else if (feel === 'sleep' || feel === 'shy') pen.arc(dark, 0.1, dx, 0.28, 0.1, 0.2, Math.PI - 0.2);
  else pen.arc(dark, 0.1, dx, 0.16, 0.26, 0.25 * Math.PI, 0.75 * Math.PI);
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

interface Night {
  /** Sky, water from far to near */
  sky: string;
  seas: readonly string[];
  /** Everything that is not quite there */
  mist: string;
  edge: string;
  glow: string;
  flame: string;
}

// ── Lanterns. One hangs from (0, 0) and is about 1.1 high. ─────────

type Form = 'round' | 'cage' | 'box' | 'bottle' | 'star' | 'onion';
const FORMS: readonly Form[] = ['round', 'cage', 'box', 'onion', 'star', 'bottle'];

function lamp(pen: Pen, kit: Kit, night: Night, form: Form, color: string, guest: 'none' | 'jelly' | 'face') {
  const { look, white, red } = kit;
  const iron = lerpColor(look.ink, night.edge, 0.12);
  const fire = lerpColor(night.flame, white, 0.35);
  pen.arc(iron, 0.06, 0, 0.06, 0.08, 0, TAU);
  const body: Record<Form, (c: Ctx) => void> = {
    round: (c) => c.ellipse(0, 0.6, 0.42, 0.4, 0, 0, TAU),
    cage: (c) => {
      for (const [x, y] of [[-0.2, 0.22], [0.2, 0.22], [0.42, 0.6], [0.24, 0.98], [-0.24, 0.98], [-0.42, 0.6]]) c.lineTo(x, y);
      c.closePath();
    },
    box: (c) => c.roundRect(-0.32, 0.22, 0.64, 0.76, 0.05),
    bottle: (c) => {
      c.moveTo(-0.12, 0.16);
      c.lineTo(0.12, 0.16);
      c.lineTo(0.13, 0.4);
      c.bezierCurveTo(0.44, 0.5, 0.36, 1.02, 0.28, 1.02);
      c.lineTo(-0.28, 1.02);
      c.bezierCurveTo(-0.36, 1.02, -0.44, 0.5, -0.13, 0.4);
      c.closePath();
    },
    star: (c) => {
      for (let i = 0; i < 12; i++) c.lineTo(...polar(i % 2 ? 0.27 : 0.5, (i / 12) * TAU - Math.PI / 2, 0, 0.62));
      c.closePath();
    },
    onion: (c) => traceSmooth(c, [[0, 0.16], [0.14, 0.36], [0.42, 0.62], [0.26, 0.96], [0, 1.02], [-0.26, 0.96], [-0.42, 0.62], [-0.14, 0.36]]),
  };
  pen.form(color, body[form], 0.06, iron);
  pen.clip(body[form], () => {
    pen.disc(lerpColor(color, night.flame, 0.6), 0, 0.66, 0.3, 0.32);
    if (guest === 'jelly') {
      // It has moved in and likes the warmth
      const skin = lerpColor(kit.tone(330, 0.66, 0.5), white, 0.2);
      for (const x of [-0.13, -0.04, 0.05, 0.14]) pen.curve(skin, 0.045, [[x, 0.62], [x + 0.05, 0.76], [x - 0.03, 0.9]]);
      pen.form(skin, (c) => {
        c.arc(0, 0.62, 0.21, Math.PI, TAU);
        c.closePath();
      }, 0.03);
    } else {
      pen.blob(fire, [[0, 0.42], [0.11, 0.66], [0.07, 0.84], [-0.07, 0.84], [-0.11, 0.66]], 0);
    }
  });
  if (guest === 'jelly') pen.at(0, 0.55, 0.12, (p) => drawFace(p, kit.tone(330, 0.66, 0.5), 'laugh'));
  if (guest === 'face') pen.at(0, 0.64, 0.24, (p) => drawFace(p, fire, 'proud', red));
  if (form === 'cage') for (const x of [-0.14, 0.14]) pen.line(iron, 0.045, [x * 0.9, 0.24], [x * 1.4, 0.6], [x, 0.96]);
  if (form === 'box') for (const x of [-0.32, 0.32]) pen.line(iron, 0.06, [x, 0.24], [x, 0.96]);
  pen.box(iron, -0.19, 0.13, 0.38, 0.11, 0.03, 0);
  if (form !== 'star') pen.box(iron, -0.24, 0.96, 0.48, 0.09, 0.03, 0);
}

/** Light is two flat rings and nothing else */
function rings(pen: Pen, night: Night, x: number, y: number, r: number) {
  pen.disc(withAlpha(night.glow, 0.13), x, y, r);
  pen.disc(withAlpha(night.glow, 0.2), x, y, r * 0.64);
}

// ── The crew, standing on y = 0, about one unit high ─────────

function ghost(pen: Pen, kit: Kit, night: Night, feel: Feel, hat: 'none' | 'cook' | 'cap' | 'bandana', wave: number) {
  const { white, red, blue } = kit;
  const veil = lerpColor(night.edge, white, 0.4);
  pen.blob(veil, [[0, -1.04], [0.24, -0.94], [0.3, -0.66], [0.31, -0.3], [0.38, 0.02], [0.18, -0.06], [0.02, 0.05], [-0.16, -0.06], [-0.36, 0.03], [-0.31, -0.3], [-0.3, -0.66], [-0.24, -0.94]]);
  for (const s of [-1, 1]) {
    const up = s > 0 ? wave : 0;
    pen.limb(veil, [[s * 0.26, -0.56], [s * 0.4, -0.52 - up * 0.1], [s * 0.5, -0.44 - up * 0.42]], [0.07, 0.075, 0.04]);
  }
  pen.at(0, -0.72, 0.22, (p) => drawFace(p, veil, feel, red));
  if (hat === 'cook') {
    for (const [x, y] of [[-0.15, -1.18], [0.15, -1.18], [0, -1.25]]) pen.ball(white, x, y, 0.15);
    pen.box(white, -0.21, -1.16, 0.42, 0.2, 0.03);
  } else if (hat === 'cap') {
    pen.form(blue, (c) => {
      c.arc(0, -0.9, 0.25, Math.PI, TAU);
      c.closePath();
    });
    pen.limb(blue, [[0, -0.91], [0.38, -0.88]], [0.04, 0.025]);
  } else if (hat === 'bandana') {
    pen.form(red, (c) => {
      c.arc(0, -0.86, 0.265, Math.PI, TAU);
      c.closePath();
    });
    pen.poly(red, [[-0.24, -0.87], [-0.48, -0.96], [-0.44, -0.76]]);
    for (const [x, y] of [[-0.12, -0.96], [0.04, -1.03], [0.14, -0.93]]) pen.disc(white, x, y, 0.034);
  }
}

/** Paints the dark, so that there is enough of it */
function painter(pen: Pen, kit: Kit, night: Night) {
  const { white, line, red, wood } = kit;
  const bone = lerpColor(white, night.edge, 0.15);
  const limb = (...points: Dot[]) => {
    pen.line(line, 0.105, ...points);
    pen.line(bone, 0.065, ...points);
    for (const [x, y] of points) pen.ball(bone, x, y, 0.05, 0.05, 0, 0.018);
  };
  for (const s of [-1, 1]) {
    limb([s * 0.08, -0.4], [s * 0.12, -0.2], [s * 0.12, -0.03]);
    pen.ball(bone, s * 0.16, -0.01, 0.09, 0.04);
  }
  limb([0, -0.72], [0, -0.42]);
  for (const [y, w] of [[-0.66, 0.17], [-0.57, 0.17], [-0.48, 0.13]]) {
    pen.arc(line, 0.07, 0, y - 0.05, w, 0.3, Math.PI - 0.3);
    pen.arc(bone, 0.042, 0, y - 0.05, w, 0.3, Math.PI - 0.3);
  }
  limb([-0.16, -0.72], [-0.3, -0.54], [-0.28, -0.34]);
  pen.poly(wood, [[-0.42, -0.34], [-0.14, -0.34], [-0.18, -0.08], [-0.38, -0.08]]);
  pen.disc(line, -0.28, -0.34, 0.14, 0.04);
  limb([0.16, -0.72], [0.34, -0.72], [0.46, -0.92]);
  pen.line(wood, 0.06, [0.42, -0.86], [0.6, -1.12]);
  pen.box(line, 0.54, -1.3, 0.2, 0.22, 0.03);
  pen.blob(bone, [[0, -1.22], [0.2, -1.14], [0.23, -0.98], [0.13, -0.88], [0.11, -0.79], [-0.11, -0.79], [-0.13, -0.88], [-0.23, -0.98], [-0.2, -1.14]]);
  for (const s of [-1, 1]) pen.disc(line, s * 0.09, -1.0, 0.05, 0.06);
  pen.arc(line, 0.024, 0, -0.93, 0.08, 0.4, Math.PI - 0.4);
  pen.form(red, (c) => {
    c.ellipse(0, -1.17, 0.27, 0.13, -0.12, 0, TAU);
  });
  pen.ball(red, 0.02, -1.3, 0.035);
}

/** The captain is a coat. There is a hat above it, and nothing in between. */
function captain(pen: Pen, kit: Kit, night: Night) {
  const { gold, red, blue, line, white } = kit;
  const coat = distinct(night.sky, [blue, red, night.edge], 60);
  for (const s of [-1, 1]) pen.box(line, s * 0.12 - 0.08, -0.12, 0.17, 0.13, 0.03);
  for (const s of [-1, 1]) pen.limb(coat, [[s * 0.22, -0.74], [s * 0.4, -0.56], [s * 0.26, -0.38]], [0.09, 0.09, 0.1]);
  pen.form(coat, (c) => {
    c.moveTo(-0.2, -0.86);
    c.lineTo(0.2, -0.86);
    c.bezierCurveTo(0.3, -0.5, 0.32, -0.3, 0.36, -0.08);
    c.quadraticCurveTo(0, 0.0, -0.36, -0.08);
    c.bezierCurveTo(-0.32, -0.3, -0.3, -0.5, -0.2, -0.86);
  });
  pen.disc(line, 0, -0.87, 0.17, 0.05);
  pen.line(gold, 0.03, [0, -0.8], [0, -0.05]);
  for (const y of [-0.7, -0.54, -0.38]) for (const s of [-1, 1]) pen.disc(gold, s * 0.09, y, 0.032);
  for (const s of [-1, 1]) {
    pen.ball(gold, s * 0.24, -0.82, 0.11, 0.045);
    pen.box(gold, s * 0.25 - 0.1, -0.42, 0.2, 0.07, 0.02, 0.014);
  }
  // The hat floats at the height of a head
  pen.blob(line, [[-0.44, -1.12], [-0.3, -1.4], [0, -1.32], [0.3, -1.4], [0.44, -1.12], [0, -1.2]]);
  pen.curve(gold, 0.035, [[-0.4, -1.14], [0, -1.22], [0.4, -1.14]]);
  pen.disc(white, 0, -1.29, 0.05);
  for (const s of [-1, 1]) pen.disc(night.flame, s * 0.08, -1.05, 0.032, 0.042);
}

// ── The ship, on a waterline at y = 0, about 5.6 long ─────────

const deckAt = (x: number) => -1.02 - 0.055 * x * x * (x < 0 ? 1.5 : 1);

interface Vessel {
  flag: string;
  patch: string;
  masts: number;
  forms: readonly Form[];
  lamps: readonly string[];
  jelly: number;
  crew: (k: number) => boolean;
  feel: number;
  glow: number;
}

function hull(c: Ctx) {
  c.moveTo(-2.7, deckAt(-2.7) - 0.1);
  for (let x = -2.4; x <= 2.5; x += 0.35) c.lineTo(x, deckAt(x));
  c.lineTo(2.95, deckAt(2.95) - 0.12);
  c.bezierCurveTo(2.5, -0.5, 2.2, 0.1, 1.9, 0.5);
  c.lineTo(-1.9, 0.5);
  c.bezierCurveTo(-2.4, 0.2, -2.5, -0.6, -2.7, deckAt(-2.7) - 0.1);
}

function drawShip(pen: Pen, kit: Kit, night: Night, vessel: Vessel) {
  const { look, white, line } = kit;
  const { mist, edge } = night;
  const { forms, lamps, jelly, crew, feel, glow } = vessel;
  const ghostly = withAlpha(mist, 0.42);
  const sails: readonly (readonly [number, number, number, number])[] = vessel.masts === 2 ? [[-1.1, 1.5, 2.9, 0], [1.05, 1.36, 2.6, 0]] : [[0, 1.9, 3.1, 0]];
  const spots: { x: number; y: number; form: Form; guest: 'none' | 'jelly' | 'face'; size: number }[] = [];
  for (const [n, [x, w, high]] of sails.entries()) {
    const foot = deckAt(x);
    pen.line(line, 0.16, [x, foot], [x, foot - high]);
    pen.line(edge, 0.09, [x, foot], [x, foot - high]);
    for (const [k, [y0, y1]] of ([[0.86, 1.78], [1.9, high - 0.16]] as const).entries()) {
      const half = (w / 2) * (k ? 0.74 : 1);
      const sail = (c: Ctx) => {
        c.moveTo(x - half, foot - y1);
        c.lineTo(x + half, foot - y1);
        c.quadraticCurveTo(x + half * 1.24, foot - (y0 + y1) / 2, x + half, foot - y0);
        c.quadraticCurveTo(x, foot - y0 - 0.26, x - half, foot - y0);
        c.quadraticCurveTo(x - half * 0.76, foot - (y0 + y1) / 2, x - half, foot - y1);
      };
      pen.form(withAlpha(mist, 0.34), sail, 0.035, edge);
      pen.clip(sail, () => {
        for (let i = -2; i < 3; i++) if (wrap(i, 2)) pen.flat(withAlpha(edge, 0.24), x + i * half * 0.42 - half * 0.2, foot - y1 - 0.1, half * 0.4, y1 - y0 + 0.4);
      });
      if (k === n % 2) {
        // Mended with love
        pen.box(vessel.patch, x - 0.05, foot - y1 + 0.3, 0.3, 0.28, 0.02, 0.03);
        for (const [a, b] of [[-0.05, 0.36], [0.25, 0.4], [0.1, 0.3]]) pen.line(white, 0.03, [x + a - 0.04, foot - y1 + b], [x + a + 0.04, foot - y1 + b]);
      }
      pen.line(line, 0.13, [x - half - 0.1, foot - y1], [x + half + 0.1, foot - y1]);
      pen.line(edge, 0.07, [x - half - 0.1, foot - y1], [x + half + 0.1, foot - y1]);
      if (k === 1) for (const s of [-1, 1]) spots.push({ x: x + s * (half + 0.04), y: foot - y1 + 0.02, form: forms[(n * 2 + (s > 0 ? 1 : 0)) % 6], guest: 'none', size: 0.56 });
    }
    pen.poly(vessel.flag, [[x, foot - high], [x + 0.6, foot - high + 0.14], [x, foot - high + 0.32]]);
    // Few thick ropes
    for (const s of [-1, 1]) pen.line(withAlpha(edge, 0.75), 0.04, [x, foot - high + 0.2], [x + s * 1.18, deckAt(x + s * 1.18)]);
  }
  pen.form(ghostly, hull, 0.05, edge);
  pen.clip(hull, () => {
    for (const y of [-0.62, -0.22]) pen.curve(withAlpha(edge, 0.4), 0.05, [[-2.8, y - 0.4], [-1, y], [1, y], [3, y - 0.36]]);
    // The galley behind the planks
    pen.box(withAlpha(night.flame, 0.34), -0.78, -0.98, 1.56, 1.1, 0.2, 0);
  });
  if (crew(3)) {
    pen.at(-0.24, 0.0, 0.78, (p) => ghost(p, kit, night, 'laugh', 'cook', 0.4));
    // Soup made of light
    pen.form(lerpColor(look.ink, edge, 0.3), (c) => {
      c.moveTo(0.16, -0.5);
      c.lineTo(0.72, -0.5);
      c.bezierCurveTo(0.72, 0, 0.16, 0, 0.16, -0.5);
    });
    pen.ball(lerpColor(night.flame, white, 0.3), 0.44, -0.5, 0.28, 0.07, 0, 0.02);
    for (const [x, y, r] of [[0.34, -0.72, 0.06], [0.52, -0.82, 0.075], [0.42, -0.98, 0.045]]) pen.disc(night.flame, x, y, r);
  }
  for (const x of [-1.62, 1.52]) {
    pen.ball(line, x, -0.42, 0.21, 0.21, 0, 0.05);
    pen.disc(withAlpha(night.flame, 0.7), x, -0.42, 0.15);
  }
  // Rail and those who stand behind it
  const feels: readonly Feel[] = ['smile', 'proud', 'open', 'sleep', 'wink', 'laugh'];
  const stand = (k: number, x: number, size: number, draw: (p: Pen) => void, mirror = false) => {
    if (crew(k)) pen.at(x, deckAt(x) + 0.02, size, draw, 0, mirror);
  };
  stand(0, 2.05, 0.94, (p) => captain(p, kit, night));
  stand(1, vessel.masts === 2 ? -0.1 : -0.98, 0.94, (p) => painter(p, kit, night), feel % 2 === 0);
  stand(2, -2.05, 0.88, (p) => ghost(p, kit, night, feels[feel % 6], 'bandana', 1));
  stand(4, vessel.masts === 2 ? 0.62 : 0.92, 0.8, (p) => ghost(p, kit, night, feels[(feel + 2) % 6], 'cap', 0));
  pen.curve(line, 0.15, [[-2.72, deckAt(-2.72) - 0.12], [-1.4, deckAt(-1.4) - 0.06], [0, deckAt(0) - 0.05], [1.5, deckAt(1.5) - 0.06], [2.95, deckAt(2.95) - 0.14]]);
  pen.curve(edge, 0.08, [[-2.72, deckAt(-2.72) - 0.12], [-1.4, deckAt(-1.4) - 0.06], [0, deckAt(0) - 0.05], [1.5, deckAt(1.5) - 0.06], [2.95, deckAt(2.95) - 0.14]]);
  // Bowsprit
  pen.line(line, 0.13, [2.8, deckAt(2.8)], [3.6, deckAt(2.8) - 0.6]);
  pen.line(edge, 0.07, [2.8, deckAt(2.8)], [3.6, deckAt(2.8) - 0.6]);
  spots.push({ x: 3.55, y: deckAt(2.8) - 0.56, form: forms[4], guest: 'face', size: 0.82 });
  for (const [k, x] of [-2.35, -1.45, 0.98, 1.9].entries()) spots.push({ x, y: deckAt(x) + 0.02, form: forms[(k + 1) % 6], guest: k === jelly ? 'jelly' : 'none', size: k === jelly ? 0.86 : 0.7 });
  for (const { x, y, size } of spots) rings(pen, night, x, y + size * 0.6, size * 1.08 * glow);
  for (const [k, { x, y, form, guest, size }] of spots.entries()) pen.at(x, y, size, (p) => lamp(p, kit, night, guest === 'jelly' ? 'round' : form, lamps[k % lamps.length], guest));
}

const [WIDE, HIGH] = [7.7, 4.7];

// scheme-mode: semantic — bg is darkened to the sea at night, foregrounds glow in the lanterns
export const ghostShipLanterns: PatternGenerator = {
  name: 'ghost-ship-lanterns',
  displayName: 'Ghost Ship Lanterns',
  description:
    'Of the ghost ship one sees only the lanterns, and the crew is proud of its tidy deck: a skeleton paints the dark, a jellyfish has moved into a lamp, the cook serves light soup, and the captain is a coat.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const kit = openKit(ctx, options, getParam(options, paramDefs, 'granularity'), 0.128, 29, 0.035);
    const shipSize = getParam(options, paramDefs, 'shipSize');
    const lanternGlow = getParam(options, paramDefs, 'lanternGlow');
    const crew = getParam(options, paramDefs, 'crew');
    const { pen, hx, hy, see, look, tone, cloths, white, gold } = kit;
    const { ink, pale, single, night: dark, bg } = look;
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, 6);

    const base = dark ? lerpColor(bg, ink, 0.4) : ink;
    const sky = lerpColor(base, tone(185, 0.3, 0.2), 0.34);
    const mist = lerpColor(tone(165, 0.72, 0.7), pale, 0.4);
    const night: Night = {
      sky,
      seas: [0.3, 0.2, 0.12].map((by) => lerpColor(base, tone(165, 0.42, 0.46), by + 0.14)),
      mist,
      edge: lerpColor(sky, mist, 0.78),
      glow: single ? pale : lerpColor(gold, tone(40, 0.8, 0.84), 0.4),
      flame: lerpColor(tone(44, 0.8, 0.86), white, 0.12),
    };
    const lamps = [tone(38, 0.68, 0.76), tone(8, 0.58, 0.6), tone(165, 0.6, 0.68), tone(48, 0.8, 0.84), tone(285, 0.6, 0.56), tone(200, 0.66, 0.72)];
    pen.flat(sky, -hx, -hy, hx * 2, hy * 2);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH + 1.3];
    // Moons behind bands of fog, in the gaps between the ships
    const rows = span(-hy, hy, HIGH, offY, 1);
    for (const j of rows) {
      const y = offY + j * HIGH;
      const shift = offX + wrap(j, 2) * WIDE * 0.5;
      for (const i of span(-hx, hx, WIDE, shift, 1)) {
        const [mx, my] = [shift + (i + 0.5) * WIDE + 0.1, y - 2.7];
        if (!see(mx, my, 2.2)) continue;
        if (wrap(i + j, 2) === 0) {
          for (const [r, by] of [[1.7, 0.08], [1.3, 0.16]]) pen.disc(lerpColor(sky, night.glow, by), mx, my, r);
          pen.disc(lerpColor(mist, white, 0.5), mx, my, 0.92);
          for (const [x, dy, r] of [[-0.34, -0.26, 0.2], [0.3, 0.1, 0.26], [-0.2, 0.42, 0.14]]) pen.disc(lerpColor(mist, sky, 0.14), mx + x, my + dy, r);
        } else for (const [x, dy, r] of [[-0.6, -0.5, 0.09], [0.5, -0.8, 0.12], [0.1, 0.1, 0.07], [0.9, 0.2, 0.09], [-0.9, 0.4, 0.06]]) pen.poly(night.flame, Array.from({ length: 8 }, (_, k): Dot => polar(k % 2 ? r * 0.36 : r * 1.5, (k / 8) * TAU, mx + x, my + dy)), 0);
        for (const [dy, w, x] of [[0.5, 2.5, 0.5], [0.92, 3.2, -0.4], [-0.36, 1.5, -0.9]]) pen.flat(lerpColor(sky, mist, 0.26 - dy * 0.05), mx + x - w / 2, my + dy, w, 0.24, 0.12);
      }
    }
    const wave = (y: number, k: number, color: string, tall: number) => {
      const step = 1.1;
      const from = Math.floor((-hx - offX) / step) - 1;
      pen.form(color, (c) => {
        const x0 = offX + (from + (k % 2) * 0.5) * step;
        c.moveTo(x0, y);
        const count = Math.ceil((hx * 2) / step) + 3;
        for (let n = 0; n < count; n++) {
          const x = x0 + n * step;
          c.bezierCurveTo(x + step * 0.34, y, x + step * 0.52, y - 0.34, x + step * 0.66, y - 0.36);
          c.bezierCurveTo(x + step * 0.58, y - 0.14, x + step * 0.8, y, x + step, y);
        }
        c.lineTo(hx + 1.5, y + tall);
        c.lineTo(-hx - 1.5, y + tall);
        c.closePath();
      }, 0.04, lerpColor(color, mist, 0.42));
    };
    for (const j of rows) {
      const y = offY + j * HIGH;
      if (y + 1.4 < -hy || y - HIGH - 0.6 > hy) continue;
      const shift = offX + wrap(j, 2) * WIDE * 0.5;
      wave(y - 0.12, 1, night.seas[0], 1);
      for (const i of span(-hx, hx, WIDE, shift, 1)) {
        const x = shift + i * WIDE;
        if (!see(x, y - 2, 4.4)) continue;
        const own = rolls(place(i, j), 10);
        const n = i + j * 3 + Math.floor(first * 30);
        const forms = FORMS.map((_, k) => FORMS[deck[wrap(k + n, 6)]]);
        pen.at(x, y, shipSize, (p) => drawShip(p, kit, night, {
          flag: distinct(sky, [cloths[wrap(n, cloths.length)], pale], 90), patch: distinct(sky, [cloths[wrap(n + 1, cloths.length)], pale], 90), masts: wrap(n, 3) === 0 ? 1 : 2,
          forms, lamps: turned(lamps, n), jelly: Math.floor(own[0] * 4), crew: (k) => own[k + 1] < crew, feel: Math.floor(own[7] * 6), glow: lanternGlow,
        }), (own[8] - 0.5) * 0.09, own[9] < 0.5);
      }
      wave(y + 0.34, 0, night.seas[1], 1);
      wave(y + 0.82, 1, night.seas[2], 0.75);
      // Lights lie on the water
      for (const i of span(-hx, hx, WIDE / 4, shift, 1)) {
        const own = rolls(place(i, j, 1), 2);
        pen.flat(withAlpha(night.glow, 0.5), shift + (i * WIDE) / 4 + own[0], y + 0.56 + (wrap(i, 2) ? 0.5 : 0), 0.36 + own[1] * 0.4, 0.07, 0.035);
      }
    }
    ctx.restore();
  },
};
