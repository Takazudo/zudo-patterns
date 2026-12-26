import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fieldFlow', label: 'Field Flow', min: 0.1, max: 0.5, step: 0.02, defaultValue: 0.3 },
  { type: 'slider', key: 'earSize', label: 'Ear Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'foxes', label: 'Foxes', min: 0.55, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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

const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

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

const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];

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

interface Stage extends Scene {
  look: Look;
  tone: Tone;
  unit: number;
}

/** Colours and an endless plane whose unit is `share` of the short side. The caller restores the context. */
function openStage(ctx: Ctx, options: PatternOptions, colors: { bg: string; fgColors: readonly string[] }, granularity: number, share: number, smallest: number, rim: number): Stage {
  const look = lookOf(colors.bg, colors.fgColors);
  const unit = unitOf(options, granularity, share, smallest);
  return { ...openScene(options, ctx, look, unit, rim), look, tone: toneOf(look), unit };
}

interface Farm {
  look: Look;
  fox: string;
  cream: string;
  sock: string;
  ear: string;
  straw: string;
  red: string;
  blue: string;
  crow: string;
  wood: string;
  mouse: string;
  leaf: string;
  gold: string;
}

/** A place in the current of the wind: `along` runs with the band, `up` stands on it */
type Wind = (along: number, up: number) => Dot;

function brushTail(pen: Pen, farm: Farm, points: readonly Dot[], size = 1) {
  const long = sampleLimb(points, [0.05, 0.12, 0.17, 0.15, 0.015].map((w) => w * size), 6);
  const cut = Math.floor(long.length * 0.72);
  const part = (color: string, list: typeof long, rim?: number) => pen.limb(color, list.map(([x, y]): Dot => [x, y]), list.map(([, , w]) => w), rim);
  part(farm.fox, long);
  part(farm.cream, long.slice(cut), 0);
}

type Grin = 'glad' | 'shut' | 'sly' | 'open';
/** Looks to the right, about one unit across around (0, 0) */
function foxHead(pen: Pen, farm: Farm, grin: Grin) {
  const { look } = pen;
  const { fox, cream, sock } = farm;
  const line = distinct(fox, [look.ink, look.pale], 90);
  pen.poly(fox, [[-0.36, -0.2], [-0.34, -0.78], [0, -0.38]]);
  pen.poly(sock, [[-0.27, -0.42], [-0.28, -0.66], [-0.12, -0.46]], 0);
  pen.poly(fox, [[-0.02, -0.34], [0.16, -0.78], [0.28, -0.24]]);
  pen.blob(fox, [[-0.46, 0.02], [-0.38, -0.3], [-0.02, -0.42], [0.3, -0.26], [0.52, -0.02], [0.8, 0.12], [0.76, 0.24], [0.4, 0.32], [0, 0.4], [-0.34, 0.3]]);
  pen.blob(cream, [[-0.36, 0.14], [-0.1, 0.06], [0.2, 0.14], [0.52, 0.12], [0.77, 0.16], [0.72, 0.24], [0.4, 0.31], [0, 0.38], [-0.3, 0.28]], 0);
  pen.ball(sock, 0.8, 0.14, 0.08, 0.07, 0, 0.02);
  if (grin === 'shut' || grin === 'glad') pen.arc(line, 0.06, 0.18, grin === 'glad' ? -0.02 : -0.1, 0.1, grin === 'glad' ? Math.PI + 0.1 : 0.1, grin === 'glad' ? TAU - 0.1 : Math.PI - 0.1);
  else {
    pen.disc(line, 0.18, -0.06, 0.065, 0.085);
    if (grin === 'sly') pen.line(line, 0.05, [0.04, -0.22], [0.3, -0.16]);
  }
  if (grin === 'open') pen.poly(farm.red, [[0.4, 0.26], [0.68, 0.25], [0.5, 0.42]]);
  else pen.arc(distinct(cream, [look.ink, look.pale], 90), 0.045, 0.48, 0.14, 0.12, 0.3, 1.9);
}

interface Gallop {
  /** How high the back is above the band */
  up?: number;
  tail?: number;
  grin?: Grin;
  scarf?: boolean;
  bite?: boolean;
  size?: number;
}
/** Runs inside the band: back, tail and legs follow the curve of the wind */
function gallop(pen: Pen, farm: Farm, wind: Wind, { up = 0.26, tail = 1, grin = 'glad', scarf = false, bite = false, size = 1 }: Gallop) {
  const { fox, sock, cream } = farm;
  const w = (a: number, b: number): Dot => wind(a * size, b * size);
  brushTail(pen, farm, [w(-0.42, up + 0.02), w(-0.66, up - 0.02), w(-0.94, up + 0.08 * tail), w(-1.22, up + 0.2 * tail), w(-1.46, up + 0.12 * tail)], size);
  const leg = (from: Dot, knee: Dot, foot: Dot) => {
    pen.limb(fox, [w(...from), w(...knee), w(...foot)], [0.085 * size, 0.06 * size, 0.045 * size]);
    pen.limb(sock, [between(w(...knee), w(...foot), 0.45), w(...foot)], [0.05 * size, 0.045 * size], 0);
  };
  leg([-0.34, up - 0.06], [-0.6, up - 0.2], [-0.74, up - 0.34]);
  leg([0.28, up - 0.06], [0.52, up - 0.14], [0.74, up - 0.2]);
  pen.limb(fox, [w(-0.44, up - 0.02), w(-0.18, up + 0.06), w(0.1, up + 0.04), w(0.36, up + 0.02), w(0.5, up + 0.1)], [0.13, 0.17, 0.155, 0.17, 0.12].map((v) => v * size));
  pen.limb(cream, [w(0.12, up - 0.08), w(0.34, up - 0.08), w(0.5, up)], [0.02, 0.07, 0.05].map((v) => v * size), 0);
  leg([-0.28, up - 0.08], [-0.4, up - 0.28], [-0.54, up - 0.42]);
  leg([0.36, up - 0.08], [0.6, up - 0.24], [0.8, up - 0.34]);
  const [hx2, hy2] = w(0.66, up + 0.2);
  const [ax, ay] = w(0.5, up);
  const [bx, by] = w(0.8, up);
  if (scarf) {
    pen.limb(farm.blue, [w(0.46, up + 0.12), w(0.2, up + 0.26), w(-0.06, up + 0.3), w(-0.26, up + 0.4)], [0.05, 0.05, 0.06, 0.07].map((v) => v * size));
    pen.limb(farm.blue, [w(0.42, up + 0.14), w(0.58, up - 0.04)], [0.07 * size, 0.07 * size]);
  }
  pen.at(hx2, hy2, 0.44 * size, (p) => {
    if (bite) p.at(0.66, 0.3, 1.1, (q) => wheatEar(q, farm.ear, 1), 1.1);
    foxHead(p, farm, grin);
  }, Math.atan2(by - ay, bx - ax) * 0.8, false, pen.rim / (0.44 * size));
}

/** One ear standing on (0, 0), about one unit long */
function wheatEar(pen: Pen, color: string, size: number) {
  pen.line(deep(pen.look, color, 0.2), 0.05, [0, 0.4], [0, -0.1]);
  for (let i = 0; i < 4; i++) for (const s of [-1, 1]) pen.ball(color, s * 0.11 * size, (-0.12 - i * 0.2) * size, 0.1 * size, 0.15 * size, s * 0.5, 0.03);
  pen.ball(color, 0, -0.94 * size, 0.09 * size, 0.15 * size, 0, 0.03);
}

function mouse(pen: Pen, farm: Farm) {
  const { mouse: grey, red } = farm;
  pen.curve(grey, 0.035, [[-0.2, -0.12], [-0.42, -0.2], [-0.5, -0.4]]);
  for (const x of [-0.1, 0.12]) pen.limb(grey, [[x, -0.12], [x * 1.4, 0.02]], [0.04, 0.036]);
  pen.blob(grey, [[-0.22, -0.1], [-0.16, -0.36], [0.02, -0.48], [0.16, -0.34], [0.2, -0.1], [0, -0.04]]);
  for (const s of [-1, 1]) pen.limb(grey, [[s * 0.1, -0.34], [s * 0.34, -0.42]], [0.036, 0.03]);
  for (const s of [-1, 1]) {
    pen.ball(grey, s * 0.17, -0.74, 0.12);
    pen.disc(red, s * 0.17, -0.74, 0.06);
  }
  pen.ball(grey, 0, -0.58, 0.2, 0.18);
  pen.at(0, -0.57, 0.15, (f) => drawFace(f, grey, 'laugh', red));
}

function crowBird(pen: Pen, farm: Farm) {
  const { crow, gold, look } = farm;
  pen.poly(crow, [[-0.2, -0.16], [-0.5, -0.02], [-0.44, 0.06], [-0.12, -0.02]]);
  pen.blob(crow, [[-0.26, -0.1], [-0.1, -0.32], [0.1, -0.5], [0.28, -0.44], [0.28, -0.26], [0.14, -0.04], [-0.1, 0]]);
  pen.poly(gold, [[0.26, -0.44], [0.5, -0.33], [0.26, -0.3]]);
  pen.disc(look.pale, 0.18, -0.39, 0.045);
  pen.disc(look.ink, 0.19, -0.39, 0.022);
}

const GAGS: readonly ((pen: Pen, farm: Farm, wind: Wind, own: readonly number[]) => void)[] = [
  (pen, farm, wind) => gallop(pen, farm, wind, { grin: 'glad' }),
  // One tail is a wave
  (pen, farm, wind) => {
    pen.limb(farm.fox, sampleLimb([wind(-0.4, 0.3), wind(-0.7, 0.22), wind(-0.98, 0.5), wind(-1.26, 0.28), wind(-1.5, 0.56), wind(-1.7, 0.42)], [1, 1, 1, 1, 1, 1], 5).map(([x, y]): Dot => [x, y]), Array.from({ length: 26 }, (_, i) => 0.05 + Math.sin((i / 25) * Math.PI) * 0.1));
    gallop(pen, farm, wind, { tail: 0.4, grin: 'open', size: 0.94, up: 0.32 });
  },
  // Which one is the tail
  (pen, farm, wind, own) => {
    const at = Math.floor(own[1] * 3);
    for (const [i, x] of [-0.72, -0.24, 0.24, 0.72].entries()) {
      const [px, py] = wind(x, 0.02);
      if (i === at) brushTail(pen, farm, [[px, py + 0.3], [px + 0.06, py - 0.04], [px + 0.2, py - 0.34], [px + 0.42, py - 0.56], [px + 0.66, py - 0.66]], 1.02);
      else pen.at(px, py, 0.76, (p) => wheatEar(p, farm.ear, 1.05), 0.62, false, 0.026);
    }
    const [hx3, hy3] = wind(at * 0.48 - 0.24, 0.16);
    pen.at(hx3, hy3, 0.4, (p) => foxHead(p, farm, 'sly'), 0.1, false, 0.045);
  },
  // Mother and cub
  (pen, farm, wind) => {
    gallop(pen, farm, (a, b) => wind(a + 0.4, b), { grin: 'shut', scarf: true, size: 0.96 });
    gallop(pen, farm, (a, b) => wind(a - 0.84, b - 0.04), { grin: 'open', size: 0.56, up: 0.34 });
  },
  // A mouse surfs on an ear
  (pen, farm, wind) => {
    const [x, y] = wind(-0.1, 0.34);
    const [bx, by] = wind(0.4, 0.34);
    const turn = Math.atan2(by - y, bx - x);
    pen.at(x, y, 1, (p) => {
      p.curve(deep(farm.look, farm.ear, 0.2), 0.05, [[-1.1, 0.5], [-0.8, 0.24], [-0.5, 0.06]]);
      p.at(-0.56, 0.06, 1.24, (q) => wheatEar(q, farm.ear, 1), Math.PI / 2, false, 0.018);
      p.at(0.06, -0.08, 0.8, (q) => mouse(q, farm), 0.08, false, 0.024);
      for (const [dx, dy] of [[-0.9, -0.24], [-1.02, -0.06]]) p.line(farm.cream, 0.03, [dx, dy], [dx + 0.32, dy]);
    }, turn);
  },
  // Carries the harvest home
  (pen, farm, wind) => gallop(pen, farm, wind, { bite: true, grin: 'sly', tail: 1.4 }),
  // The scarecrow leans with the wind and has a red coat too
  (pen, farm, wind) => {
    const { straw, red, wood, blue, cream, look } = farm;
    const [x, y] = wind(-0.3, -0.2);
    pen.at(x, y, 1, (p) => {
      p.limb(wood, [[0, 0.2], [0, -1.3]], [0.045, 0.04]);
      p.limb(wood, [[-0.62, -0.78], [0.62, -0.78]], [0.035, 0.035]);
      for (const s of [-1, 1]) for (const a of [-0.3, 0, 0.3]) p.line(straw, 0.035, [s * 0.52, -0.78], [s * 0.72, -0.78 + a * 0.4]);
      p.blob(red, [[-0.56, -0.88], [0, -0.94], [0.56, -0.88], [0.56, -0.68], [0.26, -0.64], [0.3, -0.06], [-0.34, -0.06], [-0.26, -0.64], [-0.56, -0.68]]);
      p.line(deep(look, red, 0.4), 0.022, [0, -0.9], [0, -0.08]);
      for (const by of [-0.66, -0.44, -0.22]) p.disc(farm.gold, 0.07, by, 0.032);
      p.box(blue, -0.24, -0.36, 0.16, 0.15, 0.01);
      p.limb(cream, [[0.02, -0.9], [0.3, -0.98], [0.56, -1.08], [0.76, -1.04]], [0.05, 0.05, 0.05, 0.03]);
      p.ball(straw, 0, -1.12, 0.2, 0.21);
      p.at(0, -1.09, 0.17, (f) => drawFace(f, straw, 'laugh', red));
      p.ball(wood, 0, -1.26, 0.35, 0.07);
      p.form(wood, (c) => {
        c.moveTo(-0.19, -1.28);
        c.quadraticCurveTo(-0.14, -1.54, 0.08, -1.56);
        c.quadraticCurveTo(0.2, -1.5, 0.19, -1.28);
        c.closePath();
      });
      p.at(-0.46, -0.86, 0.62, (q) => crowBird(q, farm), -0.2, true, 0.03);
    }, 0.3);
    const [hx4, hy4] = wind(0.72, 0.12);
    pen.at(hx4, hy4, 0.42, (p) => foxHead(p, farm, 'glad'), -0.15, true, 0.045);
  },
  // Leaps over the band
  (pen, farm, wind) => gallop(pen, farm, wind, { up: 0.46, tail: -0.9, grin: 'open' }),
  // A far farm that a fox has all to itself
  (pen, farm, wind) => {
    const [x, y] = wind(0.1, 0);
    const { cream, wood, blue, leaf } = farm;
    pen.at(x, y, 1, (p) => {
      p.limb(leaf, [[0.7, 0.2], [0.7, -0.6]], [0.17, 0.05]);
      p.limb(leaf, [[0.94, 0.2], [0.94, -0.46]], [0.15, 0.05]);
      p.box(cream, -0.46, -0.36, 0.86, 0.6);
      p.poly(blue, [[-0.58, -0.34], [-0.34, -0.76], [0.28, -0.76], [0.52, -0.34]]);
      p.box(wood, -0.12, -0.18, 0.2, 0.4);
      for (const wx of [-0.36, 0.18]) p.box(blue, wx, -0.22, 0.15, 0.15);
      p.box(cream, 0.12, -0.92, 0.12, 0.24);
    });
    gallop(pen, farm, (a, b) => wind(a - 0.55, b - 0.1), { size: 0.66, grin: 'sly', up: 0.3 });
  },
];

const HIGH = 0.98;
const WIDE = 2.5;

// scheme-mode: semantic — wheat in golden tones, foxes in the red next to them, everything else sparing
export const wheatFieldFoxes: PatternGenerator = {
  name: 'wheat-field-foxes',
  displayName: 'Wheat Field Foxes',
  description:
    'The wind runs through the wheat and so do the foxes, and nobody can tell which is which: one tail is a wave, a mouse surfs on an ear, and the scarecrow leans with the wind in a red coat of its own.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const fieldFlow = getParam(options, paramDefs, 'fieldFlow');
    const earSize = getParam(options, paramDefs, 'earSize');
    const foxes = getParam(options, paramDefs, 'foxes');
    const { pen, hx, hy, see, look, tone } = openStage(ctx, options, colors, getParam(options, paramDefs, 'granularity'), 0.222, 44, 0.02);
    const { ink, pale, night } = look;
    const [slideX, slideY, order, sway, drift] = rolls(forkRand(rand), 5);
    const place = forkPlaces(rand);
    const seeds = forkPlaces(rand);
    const deck = deckOf(rand, GAGS.length);

    const gold = tone(44, 0.74, 0.76);
    const farm: Farm = {
      look,
      fox: tone(10, 0.5, 0.46),
      cream: lerpColor(pale, gold, 0.1),
      sock: lerpColor(ink, tone(10, 0.4, 0.36), 0.2),
      ear: night ? lerpColor(gold, ink, 0.16) : tone(42, 0.68, 0.7),
      straw: tone(48, 0.84, 0.86),
      red: tone(356, 0.46, 0.38),
      blue: tone(206, 0.48, 0.42),
      crow: lerpColor(ink, pale, night ? 0.3 : 0.12),
      wood: tone(28, 0.44, 0.38),
      mouse: lerpColor(pale, ink, 0.34),
      leaf: tone(140, 0.42, 0.42),
      gold: tone(46, 0.8, 0.82),
    };
    const fields = [[44, 0.34], [38, 0.5], [48, 0.18], [42, 0.42], [34, 0.56]].map(([hue, by]) => (night ? lerpColor(ink, tone(hue, 0.6, 0.6), 0.16 + by * 0.56) : lerpColor(tone(hue, 0.8, 0.8), pale, 0.62 - by)));
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH + 0.4];
    const curve = (x: number, row: number) => fieldFlow * (Math.sin(x * 1.05 + sway * TAU + row * 0.42) + 0.34 * Math.sin(x * 2.2 + drift * TAU - row * 0.3));
    const reach = Math.ceil(0.7 / HIGH + 1) * HIGH;
    const start = Math.floor(order * 270);
    const tiny = pen.pixel * 0.1 < 4;
    pen.flat(fields[0], -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    for (const row of repeats(offY, HIGH, hy, reach)) {
      const y = offY + row * HIGH;
      const field = fields[wrap(row, fields.length)];
      const steps = Math.ceil((hx * 2 + 0.6) / 0.16);
      const line = (down: number) => Array.from({ length: steps + 1 }, (_, i): Dot => {
        const x = -hx - 0.3 + i * 0.16;
        return [x, y + down + curve(x, row)];
      });
      pen.form(field, (c) => {
        line(0).forEach(([x, py], i) => (i ? c.lineTo(x, py) : c.moveTo(x, py)));
        c.lineTo(hx + 0.6, y + HIGH * 2.2);
        c.lineTo(-hx - 0.6, y + HIGH * 2.2);
        c.closePath();
      }, 0);
      const streak = night ? lerpColor(field, pale, 0.12) : lerpColor(field, ink, 0.09);
      for (const down of [0.26, 0.46, 0.68]) pen.curve(streak, 0.05, line(down));
      // The fringe of ears leans with the wind; one path for all keeps it fast
      const pitch = 0.27;
      const ears = repeats(offX, pitch, hx, 0.6);
      const color = night ? lerpColor(farm.ear, field, 0.3) : lerpColor(farm.ear, field, 0.22);
      const edge = deep(look, color, 0.42);
      const each = (half: number, draw: (x: number, py: number, turn: number, size: number) => void) => {
        for (const k of ears) {
          if (wrap(k, 2) !== half) continue;
          const own = rolls(seeds(row, k), 3);
          const x = offX + (k + (own[0] - 0.5) * 0.4) * pitch;
          const slope = Math.atan((curve(x + 0.1, row) - curve(x - 0.1, row)) / 0.2);
          draw(x, y + 0.08 + curve(x, row), 0.72 + slope * 0.7 + (own[1] - 0.5) * 0.3, earSize * (0.44 + own[2] * 0.1));
        }
      };
      for (const half of [0, 1]) {
        pen.stroke(edge, 0.03, (c) => each(half, (x, py, turn, size) => {
          c.moveTo(x - 0.04, py + 0.2);
          c.lineTo(x + Math.sin(turn) * 0.2 * size, py - Math.cos(turn) * 0.2 * size);
        }));
        const grains = (c: Ctx) => each(half, (x, py, turn, size) => {
          const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
          const grain = (a: number, b: number, rx: number, ry: number, lean: number) => {
            const [gx, gy] = [x + (a * cos + b * sin) * size, py + (a * sin - b * cos) * size];
            c.moveTo(gx + rx * size * Math.cos(turn + lean), gy + rx * size * Math.sin(turn + lean));
            c.ellipse(gx, gy, rx * size, ry * size, turn + lean, 0, TAU);
          };
          if (tiny) grain(0, 0.56, 0.16, 0.5, 0);
          else {
            for (let i = 0; i < 4; i++) for (const s of [-1, 1]) grain(s * 0.12, 0.14 + i * 0.22, 0.095, 0.15, s * 0.5);
            grain(0, 1, 0.09, 0.16, 0);
          }
        });
        pen.form(color, grains, 0.03, edge);
        if (!tiny) pen.stroke(edge, 0.014, grains);
      }

      const shift = offX + wrap(row * 2, 5) * WIDE * 0.2;
      for (const col of repeats(shift, WIDE, hx, WIDE * 0.75)) {
        const x = shift + col * WIDE;
        if (!see(x, y, 1.9)) continue;
        const own = rolls(place(row, col), 8);
        const wind: Wind = (along, up) => [x + along, y + curve(x + along, row) + 0.12 - up];
        // Few poppies between the runners
        for (const k of [0, 1]) if (own[2 + k] < 0.62) {
          const px = x + WIDE * 0.5 + (k - 0.5) * 0.36 + own[4 + k] * 0.12;
          const py = y + curve(px, row) + 0.12 - own[6 + k] * 0.16;
          pen.curve(farm.leaf, 0.03, [[px - 0.06, py + 0.3], [px - 0.04, py + 0.12], [px, py]]);
          for (const [dx, dy] of [[-0.06, 0], [0.06, 0], [0, -0.05]]) pen.ball(farm.red, px + dx, py + dy, 0.075, 0.065);
          pen.disc(farm.sock, px, py - 0.01, 0.034);
        }
        if (own[0] < foxes) GAGS[dealt(deck, start + col + row * 4)](pen, farm, wind, own);
      }
    }
    ctx.restore();
  },
};
