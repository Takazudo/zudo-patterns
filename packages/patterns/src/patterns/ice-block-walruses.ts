import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'blockSize', label: 'Block Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stackHeight', label: 'Stack Height', min: 1, max: 2, step: 1, defaultValue: 1 },
  { type: 'slider', key: 'builders', label: 'Builders', min: 0.5, max: 1, step: 0.05, defaultValue: 1 },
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

/** The bend of an arm or a leg that points out and down */
function bent(from: Dot, to: Dot, upper: number, lower: number, side: number, way?: number): Dot {
  if (way) return elbow(from, to, upper, lower, way);
  const [a, b] = [elbow(from, to, upper, lower, 1), elbow(from, to, upper, lower, -1)];
  return a[0] * side + a[1] * 0.8 > b[0] * side + b[1] * 0.8 ? a : b;
}

/** A heart about its middle, one unit to each side */
const heart = (x: number, y: number, r: number) => (c: Ctx) => {
  c.moveTo(x, y + r * 0.9);
  c.bezierCurveTo(x - r * 1.5, y - r * 0.1, x - r * 0.8, y - r * 1.1, x, y - r * 0.4);
  c.bezierCurveTo(x + r * 0.8, y - r * 1.1, x + r * 1.5, y - r * 0.1, x, y + r * 0.9);
};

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

const iso = (x: number, y: number, z: number): Dot => [(x - y) * 0.866, (x + y) * 0.5 - z];

/** Colours by hue and brightness. `plain` is the brightness that keeps things apart when the palette has hardly any hue. */
type Tone = (hue: number, level: number, plain?: number) => string;

function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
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

interface Bay {
  look: Look;
  top: string;
  left: string;
  right: string;
  /** Edges of the blocks */
  edge: string;
  clear: string;
  brown: string;
  snout: string;
  tusk: string;
  helmet: string;
  chief: string;
  plan: string;
  fish: string;
  steel: string;
  wood: string;
  rope: string;
  water: string;
  ripple: string;
  scarves: readonly string[];
}

interface Walrus {
  hands: readonly [Dot, Dot];
  turn?: number;
  feel?: 'smile' | 'shut' | 'open' | 'stern';
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  chief?: boolean;
  lean?: number;
  wet?: boolean;
}

/** One unit tall on y = 0 */
function walrus(pen: Pen, bay: Bay, { hands, turn = 0, feel = 'smile', held, chief = false, lean = 0, wet = false }: Walrus, own: readonly number[]) {
  const { look } = pen;
  const { brown, snout, tusk } = bay;
  const base = own[0] < 0.5 ? brown : lerpColor(brown, snout, 0.3);
  const line = distinct(base, [look.ink, look.pale], 90);
  for (const s of [-1, 1]) pen.blob(base, [[s * 0.1, -0.08], [s * 0.4, -0.06], [s * 0.54, 0.04], [s * 0.34, 0.09], [s * 0.12, 0.05]]);
  pen.at(0, 0, 1, (p) => {
    p.blob(base, [[-0.36, 0.0], [-0.46, -0.22], [-0.38, -0.5], [-0.28, -0.78], [-0.16, -0.94], [0, -0.98], [0.16, -0.94], [0.28, -0.78], [0.38, -0.5], [0.46, -0.22], [0.36, 0], [0, 0.05]]);
    p.disc(lerpColor(base, snout, 0.6), turn * 0.06, -0.2, 0.27, 0.19);
    const scarf = bay.scarves[Math.floor(own[1] * bay.scarves.length)];
    if (own[2] < 0.6) {
      p.limb(scarf, [[-0.33, -0.5], [0, -0.42], [0.33, -0.5]], [0.055, 0.065, 0.055]);
      p.limb(scarf, [[0.2, -0.44], [0.25, -0.2]], [0.05, 0.06]);
    }
    const dx = turn * 0.09;
    for (const s of [-1, 1]) p.limb(tusk, [[s * 0.085 + dx * 1.5, -0.58], [s * 0.1 + dx * 1.5, -0.32]], [0.036, 0.016]);
    if (feel === 'open') p.ball(look.ink, dx * 1.5, -0.54, 0.06, 0.07);
    for (const s of [-1, 1]) {
      p.ball(snout, s * 0.105 + dx * 1.5, -0.65, 0.13, 0.105);
      for (const [x, y] of [[0.05, -0.02], [0.1, 0.02], [0.08, -0.05]]) p.disc(line, s * (0.05 + x) + dx * 1.5, -0.64 + y, 0.01);
    }
    p.ball(look.ink, dx * 1.7, -0.735, 0.055, 0.038, 0, 0);
    for (const s of [-1, 1]) {
      const [x, y] = [s * 0.145 + dx, -0.81];
      if (feel === 'shut') p.arc(line, 0.024, x, y + 0.01, 0.036, Math.PI + 0.1, TAU - 0.1);
      else p.disc(line, x, y, 0.026, 0.034);
      if (feel === 'stern') p.line(line, 0.024, [x - s * 0.05, y - 0.045], [x + s * 0.04, y - 0.07]);
    }
    const hat = chief ? bay.chief : bay.helmet;
    p.form(hat, (c) => {
      c.moveTo(-0.25 + dx * 0.4, -0.88);
      c.bezierCurveTo(-0.26 + dx * 0.4, -1.2, 0.26 + dx * 0.4, -1.2, 0.25 + dx * 0.4, -0.88);
      c.closePath();
    });
    p.limb(hat, [[-0.28 + dx * 0.6, -0.88], [0.28 + dx * 0.6, -0.88]], [0.03, 0.03]);
    p.limb(light(look, hat, 0.45), [[dx * 0.4, -1.08], [dx * 0.5, -0.93]], [0.028, 0.028], 0);
    if (wet) for (const [x, y] of [[-0.36, -0.9], [0.38, -0.86], [0.42, -0.66]]) p.blob(bay.clear, [[x, y - 0.07], [x + 0.035, y + 0.01], [x, y + 0.045], [x - 0.035, y + 0.01]], 0.012);
  }, lean);
  for (const i of [0, 1] as const) {
    const s = i ? 1 : -1;
    const start: Dot = [s * 0.31 + lean * 0.4, -0.47];
    const joint = bent(start, hands[i], 0.18, 0.17, s);
    const thing = held?.[i];
    if (thing) pen.at(...hands[i], 1, thing);
    pen.limb(base, [start, joint, hands[i]], [0.075, 0.075, 0.062]);
  }
}

function fish(pen: Pen, color: string, x: number, y: number, size: number, turn = 0) {
  pen.at(x, y, size, (p) => {
    p.poly(color, [[-0.28, 0], [-0.56, -0.24], [-0.5, 0], [-0.56, 0.24]]);
    p.blob(color, [[-0.36, 0], [-0.08, -0.24], [0.28, -0.18], [0.46, 0.02], [0.26, 0.2], [-0.08, 0.22]]);
    p.disc(p.look.pale, 0.26, -0.05, 0.07);
    p.disc(p.look.ink, 0.28, -0.05, 0.036);
    for (const a of [-0.08, 0.08]) p.arc(light(p.look, color, 0.4), 0.034, a, 0, 0.1, -1, 1);
  }, turn);
}
const plan = (bay: Bay) => (pen: Pen) => {
  pen.poly(bay.plan, [[-0.3, -0.16], [0.26, -0.22], [0.3, 0.16], [-0.26, 0.22]]);
  for (const [a, b] of [[[-0.18, 0.1], [-0.18, -0.08]], [[-0.18, -0.08], [0, -0.1]], [[0, -0.1], [0, 0.06]], [[0, 0.06], [0.18, 0.04]], [[0.18, 0.04], [0.18, 0.1]]] as [Dot, Dot][]) pen.line(pen.look.pale, 0.026, a, b);
};
const saw = (bay: Bay) => (pen: Pen) => {
  pen.poly(bay.steel, [[0.02, -0.07], [0.6, -0.03], [0.6, 0.05], [0.54, 0.09], [0.48, 0.05], [0.42, 0.1], [0.36, 0.06], [0.3, 0.11], [0.24, 0.07], [0.18, 0.12], [0.02, 0.1]]);
  pen.ball(bay.chief, 0, 0.02, 0.085);
};

type Kind2 = 'ice' | 'clear' | 'cut';
interface Cube {
  x: number;
  y: number;
  z: number;
  kind?: Kind2;
}
interface Hand {
  x: number;
  y: number;
  z: number;
  walrus?: Walrus;
  /** Something else than a walrus; the pen stands on the block */
  draw?: (pen: Pen, bay: Bay) => void;
  size?: number;
}
interface Site {
  /** Three rows of three, the far corner first */
  plan: readonly number[];
  cubes?: readonly Cube[];
  /** The stacks keep their height */
  fixed?: boolean;
  crew: (bay: Bay) => readonly Hand[];
}

const SITES: readonly Site[] = [
  // One block has a fish in it, and it is everybody's favourite
  {
    plan: [1, 1, 2, 1, 1, 1, 1, 1, 1],
    cubes: [{ x: 1, y: 1, z: 1, kind: 'clear' }],
    crew: (bay) => [
      { x: 2.5, y: 0.5, z: 2, walrus: { hands: [[-0.42, -0.78], [0.42, -0.78]], turn: -0.6, feel: 'open' } },
      { x: 2.55, y: 1.6, z: 1, walrus: { hands: [[-0.42, -0.56], [0.34, -0.24]], turn: -1, feel: 'shut' } },
      { x: 0.5, y: 2.5, z: 1, walrus: { hands: [[-0.3, -0.24], [0.44, -0.54]], turn: 1, feel: 'open' } },
      { x: 1.75, y: 1.75, z: 1, size: 0.4, draw: (p) => p.form(bay.helmet, heart(0.1, -1.1, 0.3)) },
    ],
  },
  // The wall is finished and slides away
  {
    plan: [1, 1, 1, 1, 1, 1, 1, 1, 1],
    fixed: true,
    cubes: [0, 1, 2].flatMap((k) => [{ x: 0.42 + k, y: 0.5, z: 1 }, ...(k < 2 ? [{ x: 0.92 + k, y: 0.5, z: 2 }] : [])]),
    crew: (bay) => [
      { x: 0.12, y: 1.6, z: 1, draw: (p) => {
        for (const [x, w] of [[-0.2, 0.5], [-0.12, 0.34], [0.1, 0.44]]) p.line(bay.edge, 0.035, [x, x * 0.577 - 0.1], [x + w, (x + w) * 0.577 - 0.1]);
      } },
      { x: 0.5, y: 2.25, z: 1, walrus: { hands: [[-0.36, -0.8], [0.46, -0.76]], turn: 1, feel: 'open', wet: true, lean: 0.1 } },
      { x: 2, y: 2.45, z: 1, walrus: { hands: [[-0.3, -0.3], [0.3, -0.3]], turn: 0.6, feel: 'shut', chief: true, held: [null, plan(bay)] } },
      { x: 1.92, y: 1, z: 3, walrus: { hands: [[-0.42, -0.74], [0.42, -0.8]], feel: 'smile' } },
    ],
  },
  // Stairs that nobody has asked for
  {
    plan: [3, 2, 1, 3, 2, 1, 3, 2, 1],
    crew: (bay) => [
      { x: 0.5, y: 0.6, z: 3, walrus: { hands: [[-0.36, -0.3], [0.44, -0.74]], turn: 0.8, chief: true, feel: 'stern' } },
      { x: 1.5, y: 1.7, z: 2, walrus: { hands: [[-0.2, -1.16], [0.2, -1.16]], feel: 'open', held: [null, (p) => p.at(-0.2, -0.24, 0.6, (q) => cube(q, bay, 0, 0, 0))] } },
      { x: 2.5, y: 0.8, z: 1, walrus: { hands: [[-0.3, -0.24], [0.4, -0.6]], turn: 0.5, feel: 'shut', held: [null, (p) => fish(p, bay.fish, 0.02, -0.12, 0.5, -1.2)] } },
      { x: 2.5, y: 2.5, z: 1, walrus: { hands: [[-0.38, -0.44], [0.38, -0.3]], turn: -0.7, held: [saw(bay), null] } },
    ],
  },
  // The arch
  {
    plan: [1, 1, 1, 3, 1, 3, 1, 1, 1],
    cubes: [{ x: 0, y: 1, z: 3 }, { x: 1, y: 1, z: 3 }, { x: 2, y: 1, z: 3 }],
    crew: (bay) => [
      { x: 1.3, y: 2.4, z: 1, walrus: { hands: [[-0.34, -0.26], [0.42, -0.78]], feel: 'smile' } },
      { x: 1.5, y: 1.5, z: 4, walrus: { hands: [[-0.3, -0.22], [0.34, -0.36]], turn: 0.5, feel: 'shut', chief: true, held: [null, (p) => {
        p.box(bay.helmet, -0.08, -0.14, 0.16, 0.17, 0.02);
        for (const x of [-0.03, 0.04]) p.curve(p.look.pale, 0.018, [[x, -0.2], [x + 0.03, -0.26], [x, -0.32]]);
      }] } },
      { x: 2.5, y: 0.5, z: 1, walrus: { hands: [[-0.4, -0.7], [0.3, -0.24]], turn: -0.8, feel: 'open' } },
    ],
  },
  // The foreman melts his seat
  {
    plan: [1, 1, 1, 1, 1, 1, 1, 1, 1],
    cubes: [{ x: 1, y: 1, z: 1, kind: 'cut' }],
    crew: (bay) => [
      { x: 1.5, y: 1.5, z: 1.5, walrus: { hands: [[-0.34, -0.22], [0.36, -0.36]], feel: 'stern', chief: true, wet: true, held: [null, plan(bay)] } },
      { x: 2.5, y: 0.55, z: 1, walrus: { hands: [[-0.36, -0.36], [0.36, -0.36]], turn: -0.6, feel: 'open' } },
      { x: 0.5, y: 2.5, z: 1, walrus: { hands: [[-0.36, -0.3], [0.22, -0.62]], turn: 0.8, feel: 'shut' } },
      { x: 1.4, y: 2.6, z: 1, size: 0.8, draw: (p) => fish(p, bay.fish, 0, -0.2, 0.9) },
    ],
  },
  // The plan is a good seat
  {
    plan: [1, 1, 1, 2, 1, 1, 2, 1, 1],
    crew: (bay) => [
      { x: 0.5, y: 2.4, z: 2, walrus: { hands: [[-0.44, -0.74], [0.34, -0.26]], turn: 0.7, feel: 'open' } },
      { x: 1.5, y: 1.62, z: 1, draw: (p) => {
        p.poly(bay.plan, [[-0.86, 0.02], [0, -0.5], [0.86, 0.02], [0, 0.52]]);
        for (const [a, b] of [[[-0.6, 0.02], [-0.3, 0.2]], [[-0.3, 0.2], [0, 0.02]], [[0.6, 0.02], [0.2, 0.26]], [[0.2, 0.26], [0, 0.38]]] as [Dot, Dot][]) p.line(p.look.pale, 0.035, a, b);
      } },
      { x: 1.52, y: 1.66, z: 1, walrus: { hands: [[-0.36, -0.24], [0.36, -0.24]], feel: 'shut' } },
      { x: 2.5, y: 0.6, z: 1, walrus: { hands: [[-0.2, -0.98], [0.4, -0.4]], feel: 'stern', chief: true } },
      { x: 2.45, y: 2.55, z: 1, walrus: { hands: [[-0.34, -0.26], [0.34, -0.34]], turn: 0.8, held: [null, saw(bay)] } },
    ],
  },
  // Up on the rope
  {
    plan: [1, 1, 1, 3, 1, 1, 3, 1, 1],
    crew: (bay) => [
      { x: 0.5, y: 2.3, z: 3, walrus: { hands: [[-0.3, -0.26], [0.42, -0.6]], turn: 0.8, feel: 'open' } },
      { x: 1.5, y: 0.7, z: 1, draw: (p) => {
        p.limb(bay.wood, [[-1.36, -2.2], [0.36, -2.98]], [0.05, 0.045]);
        p.ball(bay.steel, 0.3, -2.94, 0.1);
        p.limb(bay.rope, [[0.36, -2.9], [0.3, -1.62]], [0.022, 0.022]);
        p.at(0.3, -1.5, 0.66, (q) => cube(q, bay, 0, 0, 0));
        p.limb(bay.rope, [[0.3, -1.84], [0.3, -1.17], [0.3, -0.84]], [0.024, 0.024, 0.024]);
        p.limb(bay.rope, [[0.22, -2.9], [0.86, -0.2]], [0.022, 0.022]);
      } },
      { x: 2.5, y: 1.2, z: 1, walrus: { hands: [[-0.16, -0.86], [-0.04, -0.62]], turn: -0.7, feel: 'stern', lean: 0.16 } },
      { x: 1.7, y: 2.45, z: 1, walrus: { hands: [[-0.38, -0.8], [0.38, -0.8]], feel: 'open', chief: true } },
    ],
  },
];

/** A block of edge 1; its lowest front corner of the ground plan is at (0, 0.5) */
function cube(pen: Pen, bay: Bay, x: number, y: number, z: number, kind: Kind2 | 'floe' = 'ice', hide: readonly [boolean, boolean, boolean] = [false, false, false]) {
  const high = kind === 'cut' ? 0.5 : kind === 'floe' ? FLOE : 1;
  const p = (dx: number, dy: number, dz: number): Dot => {
    const [sx, sy] = iso(x + dx - 0.5, y + dy - 0.5, z + dz * high);
    return [sx, sy];
  };
  const clear = kind === 'clear';
  const face = (color: string, points: Dot[]) => pen.form(color, (c) => {
    points.forEach(([a, b], i) => (i ? c.lineTo(a, b) : c.moveTo(a, b)));
    c.closePath();
  }, 0.03, bay.edge);
  if (!hide[1]) face(clear ? lerpColor(bay.left, bay.clear, 0.62) : bay.left, [p(0, 1, 0), p(1, 1, 0), p(1, 1, 1), p(0, 1, 1)]);
  if (!hide[2]) face(clear ? lerpColor(bay.right, bay.clear, 0.5) : bay.right, [p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)]);
  if (!hide[0]) face(clear ? bay.clear : kind === 'floe' ? lerpColor(bay.top, pen.look.pale, 0.5) : bay.top, [p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)]);
  const shine = lerpColor(bay.top, pen.look.pale, 0.6);
  if (!hide[1] && kind === 'ice') pen.line(shine, 0.035, p(0.14, 1, 0.84), p(0.14, 1, 0.5));
  if (kind === 'cut') {
    // Meltwater runs down the block
    for (const [t, l] of [[0.3, 0.5], [0.56, 0.8], [0.8, 0.4]]) pen.limb(bay.clear, [p(t, 1, 1), p(t, 1, 1 - l)], [0.05, 0.07], 0.014);
    for (const [t, l] of [[0.3, 0.7], [0.66, 0.44]]) pen.limb(bay.clear, [p(1, t, 1), p(1, t, 1 - l)], [0.05, 0.07], 0.014);
  }
  if (clear) {
    fish(pen, bay.fish, ...p(0.56, 0.56, 0.42), 0.92, -0.08);
    for (const [a, b, c] of [[0.8, 0.5, 0.74], [0.9, 0.6, 0.86]]) pen.ball(bay.clear, ...p(a, b, c), 0.04, 0.04, 0, 0.014);
    pen.line(pen.look.pale, 0.045, p(0.12, 1, 0.86), p(0.12, 1, 0.3));
    pen.line(pen.look.pale, 0.045, p(1, 0.12, 0.86), p(1, 0.12, 0.6));
  }
}

const PITCH = 4.5;
/** Height of the floe under every site */
const FLOE = 0.3;

// scheme-mode: semantic — ice in three blues, dark water, brown builders and warm helmets
export const iceBlockWalruses: PatternGenerator = {
  name: 'ice-block-walruses',
  displayName: 'Ice Block Walruses',
  description:
    'Walruses build with ice blocks and sit on the plan: a finished wall slides away, one block has a fish in it and is the favourite of everybody, and the foreman melts his own seat.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const blockSize = getParam(options, paramDefs, 'blockSize');
    const base = Math.round(getParam(options, paramDefs, 'stackHeight')) - 1;
    const builders = getParam(options, paramDefs, 'builders');
    const { pen, hx, hy, see, look, tone } = openStage(ctx, options, colors, getParam(options, paramDefs, 'granularity'), 0.152 * blockSize, 33, 0.02);
    const { ink, pale, night } = look;
    const [slideX, slideY, order] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, SITES.length);

    const blue = tone(204, 0.52, 0.5);
    const bay: Bay = {
      look,
      top: night ? lerpColor(blue, pale, 0.5) : lerpColor(blue, pale, 0.68),
      left: night ? lerpColor(blue, pale, 0.16) : lerpColor(blue, pale, 0.34),
      right: night ? lerpColor(blue, ink, 0.24) : blue,
      edge: night ? lerpColor(blue, ink, 0.62) : lerpColor(blue, ink, 0.36),
      clear: lerpColor(tone(188, 0.84, 0.86), pale, 0.55),
      brown: tone(22, 0.46, 0.44),
      snout: lerpColor(tone(28, 0.7, 0.72), pale, 0.42),
      tusk: pale,
      helmet: tone(46, 0.78, 0.8),
      chief: tone(6, 0.5, 0.44),
      plan: tone(222, 0.38, 0.3),
      fish: tone(18, 0.6, 0.58),
      steel: lerpColor(pale, tone(212, 0.6, 0.56), 0.36),
      wood: tone(30, 0.42, 0.38),
      rope: tone(40, 0.7, 0.72),
      water: night ? lerpColor(ink, tone(212, 0.36, 0.34), 0.3) : lerpColor(tone(210, 0.38, 0.3), ink, 0.22),
      ripple: night ? lerpColor(ink, tone(204, 0.5, 0.5), 0.6) : lerpColor(tone(204, 0.5, 0.5), pale, 0.1),
      scarves: [tone(6, 0.5, 0.42), tone(150, 0.5, 0.5), tone(46, 0.76, 0.78), tone(320, 0.54, 0.5)],
    };
    const [stepX, stepY] = [PITCH * 0.866, PITCH * 0.5];
    const [offX, offY] = [(slideX - 0.5) * stepX * 2, (slideY - 0.5) * stepY * 2 + 1];
    const start = Math.floor(order * 210);
    pen.flat(bay.water, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    for (const row of repeats(offY, stepY, hy, 5 + base)) for (const col of repeats(offX, stepX, hx, stepX * 1.2)) {
      if (wrap(row + col, 2)) continue;
      const [x0, y0] = [offX + col * stepX, offY + row * stepY];
      const [i, j] = [(row + col) / 2, (row - col) / 2];
      const at = (x: number, y: number, z: number): Dot => {
        const [sx, sy] = iso(x - 1.5, y - 1.5, z < 1 ? z * FLOE : z - 1 + FLOE);
        return [x0 + sx, y0 + sy];
      };
      // Rings on the water around every site
      for (const [far, a, b] of [[0.17, 0.1, 0.8], [0.34, 0.3, 0.62]]) {
        const edge = 3 + far;
        pen.line(bay.ripple, 0.045, at(edge * a, edge, 0), at(edge * b, edge, 0));
        pen.line(bay.ripple, 0.045, at(edge, edge * (1 - b), 0), at(edge, edge * (1 - a), 0));
      }
      if (!see(x0, y0 - 1.6 - base * 0.5, 3.4 + base * 0.5)) continue;
      const site = SITES[dealt(deck, start + i + j * 3)];
      const lift = (z: number) => (z >= 2 && !site.fixed ? z + base : z);
      const cubes: Cube[] = [];
      for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) for (let z = 0; z < lift(site.plan[y * 3 + x]); z++) cubes.push({ x, y, z });
      for (const own of site.cubes ?? []) cubes.push({ ...own, z: lift(own.z) });
      const taken = new Set(cubes.filter((c) => c.kind === undefined).map((c) => `${c.x},${c.y},${c.z}`));
      const has = (x: number, y: number, z: number) => taken.has(`${x},${y},${z}`);
      const jobs: { z: number; depth: number; draw: () => void }[] = cubes.map((c) => ({
        z: Math.floor(c.z),
        depth: c.x + c.y + 1,
        draw: () => {
          const [px, py] = at(c.x + 0.5, c.y + 0.5, c.z);
          pen.at(px, py, 1, (p) => cube(p, bay, 0, 0, 0, c.z === 0 ? 'floe' : c.kind, [has(c.x, c.y, c.z + 1), has(c.x, c.y + 1, c.z), has(c.x + 1, c.y, c.z)]), 0, false, 0.024);
        },
      }));
      site.crew(bay).forEach((hand, k) => {
        const own = rolls(place(i, j, k), 4);
        if (hand.walrus && k > 0 && own[3] > builders) return;
        const [px, py] = at(hand.x, hand.y, lift(hand.z));
        jobs.push({
          z: Math.floor(lift(hand.z)),
          depth: hand.x + hand.y + 0.01 * k,
          draw: () => {
            const { walrus: who, draw } = hand;
            if (who) pen.at(px, py + 0.1, 1.04, (p) => walrus(p, bay, who, own), 0, false, 0.022);
            else if (draw) pen.at(px, py, hand.size ?? 1, (p) => draw(p, bay), 0, false, 0.022);
          },
        });
      });
      // Somebody always brings something by sea
      {
        const own = rolls(place(i, j, 9), 5);
        const [px, py] = [x0 + stepX, y0 + 0.28];
        if (own[4] < builders) {
          pen.stroke(bay.ripple, 0.045, (c) => c.ellipse(px, py - 0.02, 0.72, 0.3, 0, 0.3, Math.PI - 0.3));
          pen.clip((c) => c.rect(px - 1.2, py - 2, 2.4, 2), () => pen.at(px, py + 0.36, 1.04, (p) => walrus(p, bay, own[3] < 0.5
            ? { hands: [[-0.5, -0.5], [0.5, -0.72]], feel: 'open', wet: true, held: [null, (q) => fish(q, bay.fish, 0.04, -0.1, 0.5, -1.3)] }
            : { hands: [[-0.42, -0.5], [0.42, -0.5]], feel: 'shut', turn: -0.6, wet: true }, own), 0, false, 0.022));
          pen.stroke(bay.top, 0.05, (c) => c.ellipse(px, py - 0.02, 0.48, 0.12, 0, 0.05, Math.PI - 0.05));
        }
      }
      jobs.sort((a, b) => a.z - b.z || a.depth - b.depth).forEach((job) => job.draw());
    }
    ctx.restore();
  },
};
