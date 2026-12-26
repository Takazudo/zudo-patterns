import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bearSize', label: 'Bear Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'patchDesigns', label: 'Patch Designs', min: 2, max: 8, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'menders', label: 'Menders', min: 0.6, max: 1, step: 0.05, defaultValue: 1 },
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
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

/** Bold ornament over an area, for cloth, shells and tiles. Clip first. */
function ornament(pen: Pen, kind: number, color: string, second: string, [x0, y0, x1, y1]: readonly [number, number, number, number], step: number) {
  const gap = Math.max(step, 3.2 / pen.pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / gap), Math.ceil((y1 - y0) / gap)];
  const way = wrap(kind, 8);
  if (way === 0) for (let i = 0; i <= rows; i++) pen.flat(i % 4 === 2 ? second : color, x0, y0 + i * gap, x1 - x0, gap * 0.45);
  else if (way === 1) for (let i = 0; i <= cols; i++) pen.flat(i % 4 === 2 ? second : color, x0 + i * gap, y0, gap * 0.45, y1 - y0);
  else if (way === 3) for (let j = 0; j <= rows; j++) pen.stroke(j % 2 ? color : second, gap * 0.3, (c) => {
    for (let i = 0; i <= cols * 2; i++) c.lineTo(x0 + i * gap * 0.5, y0 + (j + (i % 2 ? 0 : 0.5)) * gap);
  });
  else for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
    const [x, y] = [x0 + (i + (j % 2 ? 0.5 : 0)) * gap, y0 + (j + 0.3) * gap];
    const tone = (i + j) % 3 ? color : second;
    if (way === 2) pen.disc(tone, x, y, gap * 0.27);
    else if (way === 4) { if ((i + j) % 2) pen.flat(color, x0 + i * gap, y0 + j * gap, gap, gap); }
    else if (way === 5) pen.facet(tone, [x, y - gap * 0.42], [x + gap * 0.32, y], [x, y + gap * 0.42], [x - gap * 0.32, y]);
    else if (way === 6) {
      for (let k = 0; k < 5; k++) pen.disc(color, ...polar(gap * 0.22, (k / 5) * TAU - 1.57, x, y), gap * 0.13);
      pen.disc(second, x, y, gap * 0.11);
    } else {
      pen.arc(color, gap * 0.13, x, y, gap * 0.42, 0, Math.PI);
      pen.arc(second, gap * 0.1, x, y, gap * 0.18, 0, Math.PI);
    }
  }
}

/** The bend of an arm or a leg that points out and down */
function bent(from: Dot, to: Dot, upper: number, lower: number, side: number, way?: number): Dot {
  if (way) return elbow(from, to, upper, lower, way);
  const [a, b] = [elbow(from, to, upper, lower, 1), elbow(from, to, upper, lower, -1)];
  return a[0] * side + a[1] * 0.8 > b[0] * side + b[1] * 0.8 ? a : b;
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

/** Colours by hue and brightness. `plain` is the brightness that keeps things apart when the palette has hardly any hue. */
type Tone = (hue: number, level: number, plain?: number) => string;

function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

/** Bold cloth inside a circle or outline that is already the path of a clip */
function draped(pen: Pen, trace: (ctx: Ctx) => void, base: string, kind: number, color: string, second: string, box: readonly [number, number, number, number], step: number, rim?: number) {
  pen.form(base, trace, rim);
  pen.clip(trace, () => ornament(pen, kind, color, second, box, step));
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

interface Basket {
  look: Look;
  furs: readonly string[];
  cloths: readonly string[];
  thread: string;
  steel: string;
  wood: string;
  cane: string;
  fluff: string;
  dark: string;
  red: string;
  designs: readonly number[];
}

interface Mend {
  /** Fur, plain or patterned */
  fur: number;
  /** Rolls for the patches */
  own: readonly number[];
}

interface BearPose {
  hands: readonly [Dot, Dot];
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  turn?: number;
  nod?: number;
  feel?: 'glad' | 'shut' | 'open' | 'keen';
  /** A sock in place of one ear */
  sock?: boolean;
  /** The elbow that has just been mended, 0 or 1 */
  elbow?: 0 | 1;
  /** Eyes made of two buttons that do not match */
  odd?: boolean;
  legs?: boolean;
}

/** A patch with cross stitches along its edge */
function patch(pen: Pen, kit: Basket, x: number, y: number, r: number, turn: number, which: number) {
  const color = kit.cloths[wrap(which, kit.cloths.length)];
  const second = distinct(color, [kit.look.pale, kit.look.ink], 130);
  const kind = kit.designs[wrap(which, kit.designs.length)];
  pen.at(x, y, r, (p) => {
    if (which % 5 === 4) {
      // Woven darn
      p.box(color, -0.86, -0.8, 1.72, 1.6, 0.3);
      for (const v of [-0.56, -0.19, 0.19, 0.56]) p.line(second, 0.13, [v, -0.98], [v, 0.98]);
      for (const [i, v] of [-0.5, -0.17, 0.17, 0.5].entries()) for (const u of [-0.75, -0.37, 0, 0.37, 0.75]) if (Math.round(u / 0.37 + i) % 2 === 0) p.line(color, 0.17, [u - 0.16, v], [u + 0.16, v]);
      return;
    }
    draped(p, (c) => c.roundRect(-0.9, -0.86, 1.8, 1.72, 0.2), color, kind, second, kit.cloths[wrap(which + 2, kit.cloths.length)], [-0.9, -0.86, 0.9, 0.86], 0.62);
    for (const [ux, uy] of [[0, -0.88], [0, 0.88], [-0.92, 0], [0.92, 0], [-0.62, -0.88], [0.62, -0.88], [-0.62, 0.88], [0.62, 0.88]]) {
      p.line(kit.thread, 0.085, [ux - 0.13, uy - 0.13], [ux + 0.13, uy + 0.13]);
      p.line(kit.thread, 0.085, [ux + 0.13, uy - 0.13], [ux - 0.13, uy + 0.13]);
    }
  }, turn, false, pen.rim / r);
}

function buttonEye(pen: Pen, kit: Basket, color: string, x: number, y: number, r: number) {
  pen.ball(color, x, y, r, r, 0, r * 0.3);
  const hole = distinct(color, [kit.look.ink, kit.look.pale], 120);
  for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) pen.disc(hole, x + a * r * 0.32, y + b * r * 0.32, r * 0.17);
}

function bearHead(pen: Pen, kit: Basket, { fur, own }: Mend, { turn = 0, feel = 'glad', sock = false, odd = false }: BearPose) {
  const { look } = kit;
  const base = kit.furs[wrap(fur, kit.furs.length)];
  const snout = light(look, base, 0.5);
  const line = distinct(base, [look.ink, look.pale], 90);
  for (const s of [-1, 1]) {
    if (sock && s > 0) {
      const cloth = kit.cloths[Math.floor(own[7] * kit.cloths.length)];
      const second = distinct(cloth, [look.pale, look.ink], 130);
      pen.limb(cloth, [[0.17, -0.2], [0.27, -0.48], [0.5, -0.52]], [0.1, 0.1, 0.09]);
      for (const [a, b] of [[[0.12, -0.31], [0.32, -0.27]], [[0.16, -0.42], [0.36, -0.36]], [[0.4, -0.6], [0.4, -0.43]]] as [Dot, Dot][]) pen.line(second, 0.045, a, b);
      for (const v of [0.12, 0.2, 0.28]) pen.line(kit.thread, 0.02, [v - 0.02, -0.25], [v + 0.02, -0.17]);
      continue;
    }
    pen.ball(base, s * 0.27, -0.23, 0.125);
    pen.disc(snout, s * 0.27, -0.22, 0.068);
  }
  pen.ball(base, 0, 0, 0.35, 0.31);
  if (own[1] < 0.55) patch(pen, kit, own[2] < 0.5 ? -0.2 : 0.2, -0.17, 0.105, own[3] - 0.5, Math.floor(own[4] * 20));
  const dx = turn * 0.09;
  for (const [v, w] of [[-0.29, 0.02], [-0.22, 0.02], [-0.15, 0.02]]) pen.line(deep(look, base, 0.36), 0.016, [dx * 0.6 - w, v], [dx * 0.6 + w, v + 0.01]);
  pen.ball(snout, dx * 1.5, 0.11, 0.165, 0.13);
  pen.ball(kit.dark, dx * 1.7, 0.05, 0.055, 0.04, 0, 0.008);
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.145 + dx, -0.04];
    if (odd) buttonEye(pen, kit, kit.cloths[s < 0 ? 0 : 1], x, y, s < 0 ? 0.075 : 0.058);
    else if (feel === 'shut') pen.arc(line, 0.028, x, y - 0.02, 0.045, 0.1, Math.PI - 0.1);
    else if (feel === 'glad') pen.arc(line, 0.028, x, y + 0.02, 0.045, Math.PI + 0.1, TAU - 0.1);
    else {
      pen.disc(line, x, y, 0.036, 0.042);
      pen.disc(base, x - 0.012, y - 0.014, 0.012);
      if (feel === 'keen') pen.line(line, 0.022, [x - s * 0.04, y - 0.1], [x + s * 0.05, y - 0.08]);
    }
  }
  if (feel === 'open') pen.ball(kit.red, dx * 1.6, 0.165, 0.035, 0.032, 0, 0.012);
  else for (const s of [-1, 1]) pen.arc(distinct(snout, [look.ink, look.pale], 90), 0.02, dx * 1.6 + s * 0.036, 0.11, 0.036, 0.15, Math.PI - 0.15);
}

/** Sits facing us, about 1.2 high on y = 0 */
function bear(pen: Pen, kit: Basket, mend: Mend, pose: BearPose) {
  const { look } = kit;
  const { fur, own } = mend;
  const { hands, held, elbow, nod = 0, legs = true } = pose;
  const base = kit.furs[wrap(fur, kit.furs.length)];
  const belly = light(look, base, 0.4);
  const seam = deep(look, base, 0.36);
  if (legs) for (const s of [-1, 1]) {
    pen.limb(base, [[s * 0.18, -0.16], [s * 0.4, -0.12]], [0.14, 0.13]);
    pen.ball(base, s * 0.45, -0.14, 0.13, 0.15);
    if (own[s < 0 ? 5 : 6] < 0.5) patch(pen, kit, s * 0.45, -0.14, 0.085, 0.2 * s, Math.floor(own[8] * 20) + s + 1);
    else pen.disc(belly, s * 0.45, -0.13, 0.08, 0.095);
  }
  const body = (c: Ctx) => traceSmooth(c, [[-0.2, -0.68], [0.2, -0.68], [0.32, -0.44], [0.36, -0.18], [0.24, 0], [-0.24, 0], [-0.36, -0.18], [-0.32, -0.44]]);
  pen.form(base, body);
  if (own[0] < 0.45) pen.clip(body, () => ornament(pen, wrap(Math.floor(own[0] * 30), 8), lerpColor(base, belly, 0.55), belly, [-0.4, -0.7, 0.4, 0.02], 0.15));
  for (let v = -0.6; v < -0.04; v += 0.085) pen.line(seam, 0.016, [-0.02, v], [0.02, v + 0.012]);
  patch(pen, kit, own[9] < 0.5 ? -0.13 : 0.14, -0.24 - own[3] * 0.08, 0.125, (own[4] - 0.5) * 0.6, Math.floor(own[2] * 20));
  pen.at(Math.sin(nod) * 0.24, -0.93 + (1 - Math.cos(nod)) * 0.24, 1, (p) => bearHead(p, kit, mend, pose), nod);
  for (const i of [0, 1] as const) {
    const s = i ? 1 : -1;
    const start: Dot = [s * 0.26, -0.56];
    const joint = bent(start, hands[i], 0.21, 0.19, s);
    const thing = held?.[i];
    if (thing) pen.at(...hands[i], 1, thing);
    pen.limb(base, [start, joint, hands[i]], [0.1, 0.095, 0.085]);
    if (elbow === i || (elbow === undefined && own[10 + i] < 0.6)) patch(pen, kit, ...joint, elbow === i ? 0.115 : 0.09, Math.atan2(hands[i][1] - start[1], hands[i][0] - start[0]), Math.floor(own[5] * 20) + i * 3);
    pen.disc(belly, hands[i][0], hands[i][1], 0.042);
  }
}

const needle = (kit: Basket, turn: number, long = 0.34) => (pen: Pen) => pen.at(0, 0, 1, (p) => {
  p.limb(kit.steel, [[-long * 0.5, 0], [long * 0.55, 0]], [0.024, 0.006], 0.014);
  p.disc(kit.dark, -long * 0.42, 0, 0.01);
}, turn);
function thread(pen: Pen, color: string, points: readonly Dot[]) {
  pen.curve(deep(pen.look, color, 0.4), 0.036, points);
  pen.curve(color, 0.022, points);
}
function spool(pen: Pen, kit: Basket, x: number, y: number, size: number, which: number) {
  pen.at(x, y, size, (p) => {
    const color = kit.cloths[wrap(which, kit.cloths.length)];
    p.box(color, -0.15, -0.36, 0.3, 0.3, 0.03);
    for (const v of [-0.29, -0.22, -0.15]) p.line(deep(kit.look, color, 0.24), 0.018, [-0.14, v + 0.02], [0.14, v - 0.01]);
    p.box(kit.wood, -0.21, -0.43, 0.42, 0.09, 0.03);
    p.box(kit.wood, -0.21, -0.09, 0.42, 0.09, 0.03);
  });
}
function basket(pen: Pen, kit: Basket, x: number, y: number, size: number, fill: (p: Pen) => void) {
  pen.at(x, y, size, (p) => {
    p.stroke(deep(kit.look, kit.cane, 0.55), 0.07, (c) => c.arc(0, -0.34, 0.36, Math.PI, TAU));
    p.stroke(kit.cane, 0.04, (c) => c.arc(0, -0.34, 0.36, Math.PI, TAU));
    fill(p);
    p.poly(kit.cane, [[-0.44, -0.36], [0.44, -0.36], [0.35, 0], [-0.35, 0]]);
    for (const v of [-0.26, -0.13]) for (let u = -0.32; u < 0.34; u += 0.16) p.line(deep(kit.look, kit.cane, 0.3), 0.024, [u + (v < -0.2 ? 0 : 0.08), v], [u + 0.08 + (v < -0.2 ? 0 : 0.08), v]);
  });
}
function wool(pen: Pen, kit: Basket, x: number, y: number, r: number, which: number) {
  const color = kit.cloths[wrap(which, kit.cloths.length)];
  pen.ball(color, x, y, r);
  for (const a of [-0.5, 0.1, 0.7]) pen.arc(deep(kit.look, color, 0.24), r * 0.13, x + a * r * 0.5, y + r * 0.6, r * 0.9, -2.2 + a * 0.4, -1.1 + a * 0.4);
}

interface Sunday {
  kit: Basket;
  own: readonly number[];
  sits: (p: Pen, k: number, x: number, y: number, size: number, pose: BearPose) => void;
}

/** Mending parties about 2.6 wide, on y = 0 */
const PARTIES: readonly ((pen: Pen, sunday: Sunday) => void)[] = [
  // An elbow gets a checked patch
  (pen, { kit, sits, own }) => {
    sits(pen, 0, -0.62, 0, 1, { hands: [[-0.42, -0.4], [0.62, -0.62]], elbow: 1, feel: 'shut', turn: 0.4 });
    sits(pen, 1, 0.66, 0, 1, { hands: [[-0.52, -0.78], [0.36, -0.24]], turn: -0.8, feel: 'keen', held: [needle(kit, 2.7), null] });
    thread(pen, kit.cloths[Math.floor(own[1] * 6)], [[-0.1, -0.5], [-0.02, -0.86], [0.16, -0.94], [0.3, -0.7], [0.62, -0.1], [0.94, 0.02], [1.2, -0.08]]);
    spool(pen, kit, 1.24, 0.04, 0.72, Math.floor(own[1] * 6));
  },
  // One ear is a sock now
  (pen, { kit, sits }) => {
    sits(pen, 0, -0.6, 0, 1.02, { hands: [[-0.42, -0.3], [0.42, -1.06]], sock: true, turn: 0.7, feel: 'glad' });
    sits(pen, 1, 0.76, 0, 0.94, { hands: [[-0.44, -0.62], [0.4, -0.4]], turn: -0.7, feel: 'open', held: [(p) => {
      p.limb(kit.wood, [[0, 0.02], [-0.02, -0.16]], [0.03, 0.03]);
      p.ball(kit.wood, -0.04, -0.36, 0.2, 0.24);
      p.disc(kit.steel, -0.04, -0.36, 0.15, 0.19);
      p.line(kit.look.pale, 0.03, [-0.1, -0.32], [0.0, -0.46]);
    }, null] });
  },
  // Without filling, and glad of the rest
  (pen, { kit, sits, own }) => {
    const fur = Math.floor(own[2] * kit.furs.length);
    const base = kit.furs[fur];
    const mend: Mend = { fur, own: Array.from({ length: 14 }, (_, i) => wrap(own[3] * 7 + i * 0.37, 1)) };
    pen.at(-0.5, 0.05, 1, (p) => {
      p.limb(base, [[0.34, -0.12], [0.62, -0.02], [0.84, 0.0]], [0.09, 0.07, 0.08]);
      p.limb(base, [[-0.1, -0.12], [0.2, -0.16], [0.5, -0.12]], [0.12, 0.15, 0.1]);
      p.limb(base, [[0.36, -0.1], [0.56, 0.06], [0.78, 0.13]], [0.09, 0.07, 0.08]);
      patch(p, kit, 0.2, -0.13, 0.1, 0.1, Math.floor(own[4] * 20));
      patch(p, kit, 0.6, 0.06, 0.07, 0.4, Math.floor(own[5] * 20));
      p.limb(base, [[-0.04, -0.12], [0.02, 0.06], [-0.1, 0.12]], [0.07, 0.06, 0.065]);
      p.limb(kit.cloths[Math.floor(own[1] * 6)], [[-0.66, 0.0], [-0.2, 0.0]], [0.1, 0.1]);
      p.at(-0.42, -0.2, 0.94, (q) => bearHead(q, kit, mend, { hands: [[0, 0], [0, 0]], feel: 'shut' }), -0.5);
    });
    for (const [x, y, r] of [[0.52, -0.1, 0.15], [0.74, -0.08, 0.13], [0.62, -0.26, 0.13], [0.42, -0.02, 0.1]]) pen.ball(kit.fluff, x, y, r);
    sits(pen, 1, 0.96, 0, 0.92, { hands: [[-0.42, -0.6], [0.34, -0.24]], turn: -0.7, feel: 'glad', held: [(p) => {
      for (const [x, y, r] of [[-0.09, -0.02, 0.09], [0.05, -0.08, 0.1], [0.04, 0.05, 0.08]]) p.ball(kit.fluff, x, y, r);
    }, null] });
  },
  // Buttons are chosen like jewels
  (pen, { kit, sits, own }) => {
    sits(pen, 0, -0.74, 0, 0.98, { hands: [[-0.36, -0.24], [0.34, -0.78]], turn: 0.7, feel: 'keen', held: [null, (p) => buttonEye(p, kit, kit.cloths[Math.floor(own[1] * 6)], 0.06, -0.12, 0.13)] });
    sits(pen, 1, 0.8, 0, 0.98, { hands: [[-0.34, -0.36], [0.34, -0.9]], odd: true, feel: 'open' });
    pen.box(kit.wood, -0.32, -0.3, 0.68, 0.34, 0.03);
    pen.box(kit.dark, -0.28, -0.34, 0.6, 0.1, 0.03);
    for (const [i, [x, y, r]] of ([[-0.18, -0.39, 0.09], [0.02, -0.41, 0.11], [0.21, -0.39, 0.085], [-0.08, -0.52, 0.075], [0.12, -0.55, 0.085]] as const).entries()) buttonEye(pen, kit, kit.cloths[wrap(i + Math.floor(own[2] * 6), 6)], x, y, r);
    pen.box(kit.cane, -0.3, -0.24, 0.64, 0.24, 0.02);
  },
  // Darning over the wooden mushroom
  (pen, { kit, sits, own }) => {
    sits(pen, 0, -0.56, 0, 1.02, { hands: [[-0.18, -0.38], [0.3, -0.5]], feel: 'shut', nod: 0.1, held: [(p) => {
      p.limb(kit.wood, [[0.08, 0.16], [0.08, -0.02]], [0.045, 0.045]);
      const c0 = kit.cloths[Math.floor(own[2] * 6)];
      p.ball(c0, 0.08, -0.06, 0.2, 0.12);
      for (const v of [-0.04, 0.04, 0.12, 0.2]) p.line(distinct(c0, [kit.look.pale, kit.look.ink], 130), 0.018, [v, -0.14], [v, 0.02]);
      for (const v of [-0.1, -0.05, 0]) p.line(distinct(c0, [kit.look.pale, kit.look.ink], 130), 0.018, [-0.04, v], [0.2, v]);
    }, needle(kit, -0.5)] });
    basket(pen, kit, 0.72, 0.03, 1.1, (p) => {
      wool(p, kit, -0.26, -0.42, 0.15, 0);
      p.at(0.05, -0.36, 0.7, (q) => sits(q, 1, 0, 0.5, 1, { hands: [[-0.36, -0.44], [0.36, -0.44]], feel: 'open', legs: false }));
      wool(p, kit, 0.3, -0.4, 0.13, 3);
    });
  },
  // Threading takes two
  (pen, { kit, sits, own }) => {
    const color = kit.cloths[Math.floor(own[1] * 6)];
    sits(pen, 0, 0.7, 0, 1, { hands: [[-0.46, -0.5], [0.36, -0.3]], turn: -0.7, feel: 'open' });
    pen.limb(kit.steel, [[0.18, 0], [0.14, -1.24]], [0.012, 0.05], 0.018);
    pen.ball(kit.steel, 0.14, -1.24, 0.07, 0.15);
    pen.disc(kit.dark, 0.14, -1.25, 0.026, 0.09);
    sits(pen, 1, -0.68, 0, 1, { hands: [[-0.4, -0.34], [0.5, -1.0]], turn: 0.7, feel: 'keen' });
    thread(pen, color, [[0.13, -1.25], [-0.04, -1.2], [-0.18, -1.02], [-0.02, -0.5], [-0.22, -0.1], [-0.1, 0.05], [0.4, 0.06], [1.1, 0.04]]);
  },
  // Tea break on the spools
  (pen, { kit, sits, own }) => {
    const cup = (p: Pen) => {
      p.arc(kit.fluff, 0.03, 0.1, -0.06, 0.05, -1.4, 1.4);
      p.box(kit.fluff, -0.08, -0.13, 0.17, 0.14, [0.01, 0.01, 0.06, 0.06]);
      p.curve(kit.fluff, 0.02, [[0, -0.18], [0.03, -0.24], [0, -0.3]]);
    };
    spool(pen, kit, -0.62, 0.03, 1.1, Math.floor(own[1] * 6));
    sits(pen, 0, -0.62, -0.32, 0.9, { hands: [[-0.36, -0.36], [0.36, -0.66]], feel: 'shut', held: [null, cup] });
    pen.ball(kit.red, 0.04, -0.13, 0.22, 0.16);
    for (const [i, a] of [-2.2, -1.6, -1].entries()) {
      const [x, y] = polar(0.36, a, 0.04, -0.13);
      pen.line(kit.steel, 0.018, [0.04 + (x - 0.04) * 0.4, -0.13 + (y + 0.13) * 0.4], [x, y]);
      pen.ball(kit.cloths[i + 1], x, y, 0.036, 0.036, 0, 0.012);
    }
    sits(pen, 1, 0.74, 0, 1, { hands: [[-0.36, -0.68], [0.42, -0.36]], turn: -0.4, feel: 'glad', sock: own[4] < 0.4, held: [cup, null] });
  },
];

const [WIDE, HIGH] = [2.62, 1.58];

// scheme-mode: semantic — quiet walls from the ground, worn brown bears, patches in the brightest colours
export const darnedElbowBears: PatternGenerator = {
  name: 'darned-elbow-bears',
  displayName: 'Darned Elbow Bears',
  description:
    'The old teddy bears mend each other on Sundays: an elbow gets a checked patch, one ear is a sock now, a bear without filling lies there and enjoys the rest, and buttons are chosen like jewels.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const bearSize = getParam(options, paramDefs, 'bearSize');
    const patchDesigns = Math.round(getParam(options, paramDefs, 'patchDesigns'));
    const menders = getParam(options, paramDefs, 'menders');
    const { pen, hx, hy, see, look, tone } = openStage(ctx, options, colors, getParam(options, paramDefs, 'granularity'), 0.245, 56, 0.019);
    const { ink, pale, night } = look;
    const [slideX, slideY, order] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const folk = forkPlaces(rand);
    const deck = deckOf(rand, PARTIES.length);
    const designs = deckOf(rand, 8);

    const kit: Basket = {
      look,
      furs: [tone(26, 0.52, 0.52), tone(34, 0.66, 0.66), lerpColor(tone(20, 0.68, 0.68), pale, 0.2), tone(16, 0.42, 0.42), lerpColor(tone(210, 0.66, 0.62), pale, 0.16)],
      cloths: [tone(4, 0.5, 0.42), tone(208, 0.46, 0.38), tone(46, 0.78, 0.8), tone(150, 0.5, 0.5), tone(335, 0.62, 0.6), tone(276, 0.46, 0.4)],
      thread: distinct(tone(30, 0.6, 0.6), [ink, pale], 100),
      steel: lerpColor(pale, tone(212, 0.6, 0.56), 0.36),
      wood: tone(28, 0.46, 0.42),
      cane: tone(40, 0.7, 0.7),
      fluff: pale,
      dark: lerpColor(ink, pale, 0.08),
      red: tone(4, 0.5, 0.42),
      designs: designs.slice(0, patchDesigns),
    };
    const walls = [[200, 0.5], [44, 0.42], [345, 0.5], [150, 0.5]].map(([hue, by]) => (night ? lerpColor(ink, tone(hue, 0.44, 0.44), 0.3) : lerpColor(tone(hue, 0.82, 0.82), pale, by)));
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH + 0.6];
    const start = Math.floor(order * 210);
    pen.flat(walls[0], -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    for (const row of repeats(offY, HIGH, hy, HIGH)) {
      const y = offY + row * HIGH;
      const shift = offX + wrap(row, 2) * WIDE * 0.5;
      const wall = walls[wrap(row, 4)];
      const top = y - HIGH + 0.24;
      pen.flat(wall, -hx - 0.1, top, hx * 2 + 0.2, HIGH + 0.2);
      // Quiet squares of cloth on the wall
      const quiet = night ? lerpColor(wall, pale, 0.07) : lerpColor(wall, ink, 0.05);
      const side = (HIGH - 0.34) / 2;
      for (const k of repeats(shift, side, hx)) for (const j of [0, 1]) {
        const [x, by] = [shift + k * side, top + j * side];
        if (wrap(k + j, 2)) pen.flat(quiet, x, by, side, side);
        else ornament(pen, kit.designs[wrap(k * 3 + j + row, kit.designs.length)], quiet, quiet, [x, by, x + side, by + side], side / 3);
      }
      // A long mended blanket is the bench
      for (const k of repeats(shift, 0.72, hx)) {
        const x = shift + k * 0.72;
        const which = Math.floor(place(row, k, 5)() * 6);
        const cloth = night ? lerpColor(kit.cloths[which], ink, 0.5) : lerpColor(kit.cloths[which], pale, 0.48);
        const second = night ? lerpColor(cloth, pale, 0.18) : lerpColor(cloth, pale, 0.6);
        draped(pen, (c) => c.rect(x, y - 0.1, 0.72, 0.34), cloth, kit.designs[wrap(k + row, kit.designs.length)], second, second, [x, y - 0.1, x + 0.72, y + 0.24], 0.17);
        for (const v of [-0.03, 0.07, 0.17]) {
          pen.line(kit.thread, 0.02, [x - 0.035, y + v - 0.03], [x + 0.035, y + v + 0.03]);
          pen.line(kit.thread, 0.02, [x + 0.035, y + v - 0.03], [x - 0.035, y + v + 0.03]);
        }
      }
      pen.line(deep(look, wall, 0.5), 0.024, [-hx - 0.1, y - 0.1], [hx + 0.1, y - 0.1]);
      pen.line(deep(look, wall, 0.5), 0.024, [-hx - 0.1, y + 0.24], [hx + 0.1, y + 0.24]);
      for (const col of repeats(shift, WIDE, hx, WIDE * 0.6)) {
        const x = shift + col * WIDE;
        if (!see(x, y - 0.6, 1.7)) continue;
        const own = rolls(place(row, col), 7);
        const sunday: Sunday = {
          kit,
          own,
          sits: (p, k, px, py, size, pose) => {
            const mine = rolls(folk(row, col, k), 14);
            if (k === 0 || mine[13] < menders) p.at(px, py, size * bearSize, (q) => bear(q, kit, { fur: Math.floor(own[6] * 5) + k * 2, own: mine }, pose), 0, false, 0.019);
          },
        };
        pen.at(x, y + 0.03, 1, (p) => PARTIES[dealt(deck, start + col + row * 3)](p, sunday));
      }
    }
    ctx.restore();
  },
};
