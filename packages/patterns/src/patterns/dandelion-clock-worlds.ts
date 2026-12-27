import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'clockSize', label: 'Clock Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'branchDepth', label: 'Branch Depth', min: 1, max: 3, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'travellers', label: 'Travellers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

type Tone = (hue: number, level: number, plain?: number) => string;

/** Tints by hue and brightness. A palette with few hues takes `plain` as the brightness, so that parts still differ. */
function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

/** Strong tones for clothes and things. With few hues they differ in brightness. */
const paintsOf = (tone: Tone): string[] => [tone(4, 0.5, 0.62), tone(44, 0.7, 0.86), tone(210, 0.42, 0.34), tone(158, 0.46, 0.5), tone(300, 0.44, 0.24), tone(20, 0.66, 0.74)];

/** Round eyes with pupils that look somewhere */
function eyes(pen: Pen, spots: readonly Dot[], r: number, look: Look, gaze: Dot = [0.2, 0.1], lid?: string, lids = 0) {
  const white = lerpColor(look.pale, '#ffffff', look.single ? 0 : 0.5);
  for (const [x, y] of spots) {
    pen.ball(white, x, y, r, r * 1.05);
    pen.disc(look.ink, x + gaze[0] * r, y + gaze[1] * r, r * 0.52, r * 0.58);
    pen.disc(white, x + gaze[0] * r - r * 0.16, y + gaze[1] * r - r * 0.2, r * 0.16);
    if (lid && lids > 0) pen.clip((c) => c.ellipse(x, y, r, r * 1.05, 0, 0, TAU), () => pen.flat(lid, x - r * 1.2, y - r * 1.2, r * 2.4, r * 2.2 * lids));
  }
}

const ACROSS = 4.7;
const DOWN = 4.1;
const BIG = 1.12;

interface Meadow {
  look: Look;
  line: string;
  white: string;
  gold: string;
  red: string;
  stem: string;
  seed: string;
  paints: readonly string[];
}

/** One seed: a brown grain, a stalk, and a parasol of hairs. Stands on (0, 0), one long. */
function seedling(pen: Pen, { seed, white }: Meadow, hairs: number) {
  pen.line(white, 0.045, [0, -0.1], [0, -0.7]);
  pen.blob(seed, [[0, 0.06], [0.07, -0.08], [0, -0.24], [-0.07, -0.08]], 0.02);
  for (let i = 0; i < hairs; i++) {
    const a = -Math.PI / 2 + ((i / (hairs - 1)) * 2 - 1) * 1.15;
    pen.line(white, 0.03, [0, -0.7], polar(0.36, a, 0, -0.7));
    pen.disc(white, ...polar(0.37, a, 0, -0.7), 0.04);
  }
}

type Rider = (pen: Pen, meadow: Meadow, coat: string) => void;
/** Travellers about 0.8 tall on (0, 0), the right hand up at (0.24, -0.72) for the umbrella */
const face = (pen: Pen, { look }: Meadow, x: number, y: number, r: number, open = false) => {
  eyes(pen, [[x - r * 0.42, y], [x + r * 0.42, y]], r * 0.34, look, [0.25, 0.1]);
  if (open) pen.disc(look.ink, x, y + r * 0.5, r * 0.14, r * 0.18);
  else pen.arc(look.ink, r * 0.12, x, y + r * 0.26, r * 0.26, 0.3, Math.PI - 0.3);
};
const RIDERS: readonly Rider[] = [
  // Beetle with a bow tie who calls it a waste
  (pen, m, coat) => {
    for (const s of [-1, 1]) pen.limb(m.line, [[s * 0.1, -0.12], [s * 0.13, 0]], [0.045, 0.045]);
    pen.limb(m.line, [[-0.18, -0.36], [-0.32, -0.26], [-0.2, -0.2]], [0.04, 0.035, 0.035]);
    pen.ball(coat, 0, -0.32, 0.24, 0.26);
    pen.line(m.line, 0.035, [0, -0.56], [0, -0.08]);
    for (const [x, y] of [[-0.12, -0.36], [0.12, -0.36], [-0.09, -0.2], [0.09, -0.2]]) pen.disc(m.line, x, y, 0.045);
    pen.limb(m.line, [[0.16, -0.4], [0.27, -0.52], [0.24, -0.72]], [0.04, 0.035, 0.04]);
    pen.ball(m.line, 0, -0.63, 0.17, 0.15);
    for (const s of [-1, 1]) pen.curve(m.line, 0.025, [[s * 0.06, -0.76], [s * 0.12, -0.88], [s * 0.2, -0.9]]);
    face(pen, m, 0, -0.65, 0.17);
  },
  // Ant with a suitcase
  (pen, m, coat) => {
    const body = lerpColor(m.line, m.white, 0.12);
    pen.box(m.gold, -0.5, -0.24, 0.28, 0.24, 0.03);
    pen.line(m.line, 0.03, [-0.42, -0.24], [-0.42, -0.31], [-0.3, -0.31], [-0.3, -0.24]);
    pen.flat(m.red, -0.5, -0.14, 0.28, 0.04);
    for (const s of [-1, 1]) pen.limb(body, [[s * 0.05, -0.2], [s * 0.1, 0]], [0.035, 0.04]);
    pen.limb(body, [[-0.08, -0.42], [-0.26, -0.36], [-0.34, -0.3]], [0.035, 0.03, 0.035]);
    pen.ball(body, 0, -0.23, 0.13, 0.15);
    pen.ball(coat, 0, -0.42, 0.12, 0.13);
    pen.limb(body, [[0.08, -0.44], [0.2, -0.5], [0.24, -0.72]], [0.035, 0.03, 0.035]);
    pen.ball(body, 0, -0.64, 0.17, 0.15);
    for (const s of [-1, 1]) pen.curve(body, 0.025, [[s * 0.06, -0.76], [s * 0.1, -0.92], [s * 0.2, -0.96]]);
    face(pen, m, 0, -0.65, 0.17, true);
  },
  // Snail
  (pen, m, coat) => {
    const skin = lerpColor(m.gold, m.white, 0.5);
    pen.limb(skin, [[-0.42, -0.04], [0.06, -0.06], [0.16, -0.3], [0.14, -0.5]], [0.03, 0.08, 0.09, 0.1]);
    pen.ball(coat, -0.16, -0.3, 0.26);
    pen.stroke(m.white, 0.05, (c) => {
      for (let i = 0; i <= 22; i++) c.lineTo(...polar(0.2 - i * 0.0085, i * 0.42, -0.16, -0.3));
    });
    pen.line(skin, 0.045, [0.1, -0.56], [0.04, -0.76]);
    pen.line(skin, 0.045, [0.18, -0.56], [0.24, -0.72]);
    pen.disc(m.line, 0.04, -0.78, 0.04);
    face(pen, m, 0.15, -0.5, 0.12);
  },
  // Mouse in a scarf
  (pen, m, coat) => {
    const fur = lerpColor(m.white, m.line, 0.42);
    pen.curve(lerpColor(m.red, m.white, 0.5), 0.035, [[-0.12, -0.06], [-0.34, -0.04], [-0.4, -0.22]]);
    pen.blob(fur, [[0, -0.5], [0.18, -0.2], [0.13, 0], [-0.13, 0], [-0.18, -0.2]]);
    pen.limb(fur, [[0.1, -0.4], [0.22, -0.5], [0.24, -0.72]], [0.045, 0.035, 0.04]);
    for (const s of [-1, 1]) {
      pen.ball(fur, s * 0.16, -0.76, 0.12);
      pen.disc(lerpColor(m.red, m.white, 0.5), s * 0.16, -0.76, 0.07);
    }
    pen.ball(fur, 0, -0.6, 0.18, 0.16);
    face(pen, m, 0, -0.62, 0.17);
    pen.limb(coat, [[-0.14, -0.44], [0.0, -0.4], [0.14, -0.44]], [0.045, 0.05, 0.045]);
    pen.limb(coat, [[-0.1, -0.42], [-0.18, -0.24]], [0.04, 0.045]);
  },
  // Ladybird child on the back of its mother
  (pen, m, coat) => {
    pen.ball(m.line, 0.26, -0.16, 0.13);
    pen.form(coat, (c) => {
      c.ellipse(-0.06, -0.06, 0.34, 0.32, 0, Math.PI, TAU);
      c.closePath();
    });
    for (const [x, y] of [[-0.24, -0.14], [-0.08, -0.24], [0.1, -0.15], [-0.08, -0.1]]) pen.disc(m.line, x, y, 0.045);
    eyes(pen, [[0.3, -0.19]], 0.045, m.look, [0.3, 0]);
    pen.ball(coat, -0.02, -0.5, 0.13, 0.14);
    for (const [x, y] of [[-0.07, -0.47], [0.05, -0.5]]) pen.disc(m.line, x, y, 0.025);
    pen.limb(m.line, [[0.06, -0.54], [0.18, -0.58], [0.24, -0.72]], [0.03, 0.025, 0.03]);
    pen.ball(m.line, -0.01, -0.68, 0.1);
    eyes(pen, [[-0.05, -0.69], [0.04, -0.69]], 0.035, m.look, [0.2, 0]);
  },
];

/** A bold umbrella with its hand grip at (0, 0) */
function umbrella(pen: Pen, { line, white }: Meadow, color: string, plan: number) {
  pen.line(line, 0.04, [0, 0.1], [0, -0.42]);
  const [r, y] = [0.46, -0.4];
  const second = plan % 3 === 0 ? white : distinct(color, [white, line], 90);
  for (let k = 0; k < 4; k++) pen.form(plan % 3 !== 2 && k % 2 ? second : color, (c) => {
    const [a, b] = [-r + (k * r) / 2, -r + ((k + 1) * r) / 2];
    c.moveTo(a, y);
    c.quadraticCurveTo(a * 0.8, y - 0.32, 0, y - 0.38);
    c.quadraticCurveTo(b * 0.8, y - 0.32, b, y);
    c.quadraticCurveTo((a + b) / 2, y - 0.08, a, y);
  });
  if (plan % 3 === 2) for (const [x, v] of [[-0.24, -0.12], [0.02, -0.22], [0.25, -0.13]]) pen.disc(second, x, y + v, 0.05);
  pen.disc(line, 0, y - 0.39, 0.03);
}

// scheme-mode: semantic — bg tints the evening, foregrounds for umbrellas and travellers
export const dandelionClockWorlds: PatternGenerator = {
  name: 'dandelion-clock-worlds',
  displayName: 'Dandelion Clock Worlds',
  description:
    'On each seed of the clock sits another clock with smaller seeds. A gust is expected, a family has packed, the smallest one blows as well, and a beetle calls the whole thing a waste of umbrellas.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const clockSize = getParam(options, paramDefs, 'clockSize');
    const depth = getParam(options, paramDefs, 'branchDepth');
    const travellers = getParam(options, paramDefs, 'travellers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const tone = toneOf(look);
    const paints = paintsOf(tone);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.188 * clockSize, 45);
    const [slideX, slideY, turnRider, turnPaint, wind] = rolls(forkRand(rand), 5);
    const riders = deckOf(rand, RIDERS.length);
    const placeAt = forkPlaces(rand);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.026);

    const line = lerpColor(ink, tone(220, 0.12, 0.04), 0.4);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const meadow: Meadow = { look, line, white, gold: tone(44, 0.74, 0.84), red: tone(4, 0.52, 0.54), stem: tone(140, 0.5, 0.5), seed: tone(28, 0.5, 0.5), paints };
    const ground = night ? [tone(222, 0.12, 0.07), tone(218, 0.18, 0.13), tone(212, 0.25, 0.19)] : [tone(218, 0.24, 0.18), tone(212, 0.32, 0.26), tone(206, 0.4, 0.34)];
    const blow = wind < 0.5 ? -1 : 1;

    pen.flat(ground[0], -hx, -hy, hx * 2, hy * 2);
    const [offX, offY] = [(slideX - 0.5) * ACROSS, (slideY - 0.5) * DOWN * 0.8];
    const heads: { x: number; y: number; r: number; row: number; col: number; small: boolean }[] = [];
    for (const row of repeats(offY, DOWN, hy, 3)) {
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      for (const col of repeats(shift, ACROSS, hx, 3)) {
        const own = rolls(placeAt(row, col), 4);
        const [x, y] = [shift + col * ACROSS + (own[0] - 0.5) * 0.4, offY + row * DOWN + (own[1] - 0.5) * 0.4];
        heads.push({ x, y, r: 1, row, col, small: false });
        heads.push({ x: x + ACROSS / 2 + (own[2] - 0.5) * 0.3, y: y + 0.3 + (own[3] - 0.5) * 0.4, r: 0.52, row, col: col + 500, small: true });
      }
    }
    // Evening in wide bands: soft hills, each with the stems of one row behind it
    for (const row of repeats(offY, DOWN, hy, 3)) {
      for (const { x, y, r, row: own } of heads) if (own === row && see(x, y + 1.6, 2.6)) {
        const wide = 0.05 + r * 0.045;
        pen.limb(meadow.stem, [[x, y], [x + blow * 0.12 * r, y + 1.1], [x - blow * 0.1, y + 2.4], [x - blow * 0.34, y + 3.6]], [wide, wide, wide * 1.15, wide * 1.3]);
      }
      const y = offY + row * DOWN + 2.75;
      for (const k of [0, 1]) {
        const crest = (x: number) => y + k * 1.7 + Math.sin(x * 0.55 + row * 1.9 + k) * 0.2;
        const color = ground[wrap(row * 2 + k, 3)];
        for (const i of repeats(0, 0.62, hx, 0.4)) {
          const x = i * 0.62 + Math.sin(i * 5 + row) * 0.2;
          for (const s of [-1, 0, 1]) pen.facet(color, [x + s * 0.06 - 0.04, crest(x) + 0.1], [x + s * 0.15, crest(x) - 0.26 + Math.abs(s) * 0.08], [x + s * 0.06 + 0.04, crest(x) + 0.1]);
        }
        pen.form(color, (c) => {
          c.moveTo(-hx - 1, y + DOWN + 2);
          for (let i = Math.floor(-hx * 2) - 2; i <= hx * 2 + 3; i++) c.lineTo(i / 2, crest(i / 2));
          c.lineTo(hx + 2, y + DOWN + 2);
          c.closePath();
        }, 0);
      }
    }

    /** A round clock: branches from a core, each with a smaller clock at its end */
    const clock = (p: Pen, r: number, level: number, turn: number, lost: number) => {
      const wide = p.pixel * r;
      if (level === 0 || wide < 5) {
        p.disc(white, 0, 0, r * 0.62);
        return;
      }
      const count = level === 3 ? 13 : level === 2 ? 11 : 9;
      const child = level === 3 ? r * 0.27 : r * 0.24;
      p.disc(withAlpha(white, level === 3 ? 0.1 : 0.2), 0, 0, r * (level === 3 ? 1.24 : 1.18));
      for (let i = 0; i < count; i++) {
        if (i < lost) continue;
        const a = turn + (i / count) * TAU;
        const [x, y] = polar(r, a);
        p.line(white, r * (level === 3 ? 0.034 : 0.05), polar(r * 0.16, a), [x, y]);
        if (level === 3) {
          // An inner ring of single seeds keeps the head round
          const [u, v] = [polar(r * 0.17, a + 0.24), polar(r * 0.56, a + 0.24)];
          p.line(white, r * 0.022, u, v);
          for (const k of [-0.7, -0.35, 0, 0.35, 0.7]) p.line(white, r * 0.016, v, polar(r * 0.13, a + 0.24 + k, ...v));
        }
        p.at(x, y, 1, (q) => clock(q, child, level - 1, a, 0));
      }
      p.ball(meadow.seed, 0, 0, r * 0.2, r * 0.2, 0, r * 0.03);
      for (let i = 0; i < 7; i++) p.disc(meadow.gold, ...polar(i ? r * 0.115 : 0, i * 1.047), r * 0.032);
    };

    const spots: { x: number; y: number; size: number; key: readonly [number, number, number]; sits: boolean }[] = [];
    for (const { x, y, r, row, col, small } of heads) {
      if (!see(x, y, 1.9 * r + 0.6)) continue;
      const own = rolls(placeAt(row, col, 7), 3);
      const lost = !small && own[0] < 0.4 ? 1 : 0;
      const turn = -Math.PI / 2 + 0.24 + own[1] * 0.3;
      const level = small ? Math.max(1, depth - 1) : depth;
      const radius = small ? r * 0.98 : r * BIG * (depth === 1 ? 1.16 : 1);
      if (level === 1 && !small) {
        // Only single seeds with their own hairs
        pen.disc(withAlpha(white, 0.1), x, y, radius * 1.3);
        for (let i = 0; i < 15; i++) pen.at(...polar(0.16, turn + (i / 15) * TAU, x, y), 1.02, (p) => seedling(p, meadow, 7), turn + (i / 15) * TAU + Math.PI / 2);
        pen.ball(meadow.seed, x, y, 0.22);
      } else pen.at(x, y, 1, (p) => clock(p, radius, level + (small ? 0 : 0), turn, lost));
      // Three have a seat on the upper clocks
      if (!small) for (const [k, a] of [-2.35, -1.57, -0.8].entries()) spots.push({ x: x + Math.cos(a) * 1.4, y: y + Math.sin(a) * 1.36, size: 0.62, key: [row, col, k + 20], sits: true });
      else spots.push({ x, y: y - 0.68, size: 0.6, key: [row, col, 20], sits: true });
    }
    // Others are on their way already, with the wind
    for (const row of repeats(offY + DOWN * 0.5, DOWN / 2, hy, 1)) for (const col of repeats(offX, ACROSS / 2, hx, 1)) {
      const own = rolls(placeAt(row, col, 60), 3);
      const [x, y] = [offX + (col + 0.5) * (ACROSS / 2) + (own[0] - 0.5) * 0.5, offY + DOWN * 0.5 + (row * DOWN) / 2 + (own[1] - 0.5) * 0.5];
      if (heads.some((head) => Math.hypot(head.x - x, head.y - y + 0.3) < head.r * 1.36 + 0.5)) continue;
      spots.push({ x, y, size: 0.66, key: [row, col, 61], sits: false });
    }
    for (const { x, y, size, key, sits } of spots.sort((a, b) => a.y - b.y)) {
      if (!see(x, y - 0.4, 0.9)) continue;
      const own = rolls(placeAt(...key), 4);
      if (own[0] >= travellers) continue;
      const id = key[1] * 2 + key[0] * 3 + key[2];
      const color = paints[wrap(id + Math.floor(turnPaint * 6), 6)];
      const shown = distinct(ground[1], [color, meadow.gold, white], 80);
      const coat = distinct(ground[1], [paints[wrap(id + 2 + Math.floor(turnPaint * 6), 6)], meadow.red, white], 80);
      const kind = riders[wrap(id + Math.floor(turnRider * 5), RIDERS.length)];
      pen.at(x, y, size, (p) => {
        if (!sits && own[3] < 0.4) p.at(0.24, 0.02, 1, (q) => seedling(q, { ...meadow }, 9), 0.04);
        RIDERS[kind](p, meadow, coat);
        p.at(0.24, -0.72, 1.12, (q) => umbrella(q, meadow, shown, id), 0.1);
      }, sits ? (own[1] - 0.5) * 0.12 : blow * (0.16 + own[1] * 0.2), blow < 0, 0.034);
    }
    // Lone seeds in the gust
    for (const j of repeats(0, 1.7, hy, 1)) for (const i of repeats(0, 2.1, hx, 1)) {
      const own = rolls(placeAt(i, j, 90), 4);
      const [x, y] = [(i + own[0]) * 2.1, (j + own[1]) * 1.7];
      if (own[2] < 0.55 && !heads.some((head) => Math.hypot(head.x - x, head.y - y) < head.r * 1.5 + 0.2)) pen.at(x, y, 0.34, (p) => seedling(p, meadow, 7), blow * (0.4 + own[3] * 0.7), false, 0.04);
    }
    ctx.restore();
  },
};
