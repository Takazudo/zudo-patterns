import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs = [
  { key: 'stagSize', label: 'Stag Size', type: 'slider', min: 0.75, max: 1.45, step: 0.05, defaultValue: 1 },
  { key: 'branching', label: 'Branching', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { key: 'dwellers', label: 'Dwellers', type: 'slider', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
] satisfies ParamDef[];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const frac = (value: number) => value - Math.floor(value);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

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
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  // A palette of equal colours gets black or white as its second tone.
  if (contrastRatio(pale, ink) < 2) [pale, ink] = night ? ['#ffffff', ink] : [pale, '#000000'];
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
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#2a2224', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span);
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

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

/** Points along a smooth line, with a half width at each of them. */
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

/** Outline of an arm, a neck or a tail: half widths at each point, round ends */
const limbOf = (points: readonly Dot[], widths: readonly number[], steps = 6): Trace => (ctx) => {
  const spots = sampleLimb(points, widths, points.length < 3 ? 1 : steps);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  spots.forEach(([x, y, w], i) => {
    const [px, py] = [x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w];
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  });
  const [x1, y1, w1] = spots[last];
  ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
  for (let i = last; i >= 0; i--) {
    const [x, y, w] = spots[i];
    ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
  }
  const [x0, y0, w0] = spots[0];
  ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
  ctx.closePath();
};

const blobOf = (points: readonly Dot[]): Trace => (ctx) => traceSmooth(ctx, points);

const ballOf = (x: number, y: number, rx: number, ry = rx, turn = 0): Trace => (ctx) => {
  ctx.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
};

const polyOf = (points: readonly Dot[]): Trace => (ctx) => {
  points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
  ctx.closePath();
};

const boxOf = (x: number, y: number, w: number, h: number, r: number | number[] = 0): Trace => (ctx) => ctx.roundRect(x, y, w, h, r);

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
  /** One shape made of one or more outlines: the rim goes round all of them together. */
  form(color: string | CanvasGradient, traces: Trace | readonly Trace[], rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    const list = typeof traces === 'function' ? [traces] : traces;
    if (rim > 0) {
      // Round corners cost much and do not show on small things
      ctx.lineJoin = pixel < 60 ? 'bevel' : 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      for (const trace of list) {
        ctx.beginPath();
        trace(ctx);
        ctx.stroke();
      }
    }
    ctx.fillStyle = color;
    for (const trace of list) {
      ctx.beginPath();
      trace(ctx);
      ctx.fill();
    }
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, boxOf(x, y, w, h, r), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, polyOf(points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, ballOf(x, y, rx, ry, turn), rim);
  }
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim?: number) {
    this.form(color, limbOf(points, widths, this.pixel > 70 ? 6 : 3), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.form(color, boxOf(x, y, w, h, r), 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.form(color, ballOf(x, y, rx, ry, turn), 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.form(color, polyOf(points), 0);
  }
  patch(color: string, points: readonly Dot[]) {
    this.form(color, blobOf(points), 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point))));
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from = 0, to = TAU) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: Trace) {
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
  clip(traces: Trace | readonly Trace[], draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    for (const trace of typeof traces === 'function' ? [traces] : traces) trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

type Season = 'spring' | 'summer' | 'autumn' | 'winter';
const SEASONS: readonly Season[] = ['spring', 'summer', 'autumn', 'winter'];

/** The colours of one crown */
interface Crown {
  season: Season;
  leaf: string;
  shade: string;
  lit: string;
  /** Blossom, fruit, bright leaves or berries at the tips */
  bud: string;
  heart: string;
  bone: string;
  snow: string;
}

interface Coat {
  body: string;
  soft: string;
  dark: string;
  ear: string;
  nose: string;
}

/** One piece of an antler, from thick to thin */
interface Twig {
  points: readonly [Dot, Dot, Dot];
  wide: number;
  level: number;
  tip: boolean;
}

/** The one rule of all antlers: a beam bends upwards, sends out a tine half way and forks at its end. */
function growAntler(from: Dot, angle: number, long: number, wide: number, side: number, depth: number, own: readonly number[], level = 0, id = 1): Twig[] {
  const wild = (k: number) => frac(nth(own, id + k) * 7.3 + id * 0.317) - 0.5;
  const up = -Math.PI / 2;
  const second = mix(angle, up, level ? 0.3 : 0.62) + wild(0) * 0.25;
  const middle = polar(long * 0.52, angle, ...from);
  const end = polar(long * 0.5, second, ...middle);
  const twig: Twig = { points: [from, middle, end], wide, level, tip: depth <= 0 };
  if (depth <= 0) return [twig];
  const child = (start: Dot, turn: number, ratio: number, less: number, k: number) => growAntler(start, second + turn, long * ratio, wide * (0.42 + ratio * 0.38), side, depth - less, own, level + 1, id * 3 + k);
  return [
    twig,
    ...child(middle, -side * (0.95 + wild(1) * 0.3), 0.74, 1.6, 0),
    ...child(end, side * (0.62 + wild(2) * 0.3), 0.8, 1, 1),
    ...child(end, -side * (0.52 + wild(3) * 0.3), 0.76, 1, 2),
  ];
}

function drawTwigs(pen: Pen, twigs: readonly Twig[], { bone, snow, season }: Crown) {
  if (pen.pixel < 170) {
    // From afar every level of the antlers is one line
    const levels = [0, 1, 2, 3, 4, 5].map((level) => twigs.filter((twig) => twig.level === level)).filter((list) => list.length > 0);
    for (const rim of [true, false]) for (const list of levels) pen.stroke(rim ? deep(pen.look, bone, 0.7) : bone, list[0].wide * 1.7 + (rim ? 2 / pen.pixel : 0), (c) => {
      for (const { points: [a, b, d] } of list) {
        c.moveTo(...a);
        c.quadraticCurveTo(...b, ...d);
      }
    });
    return;
  }
  const shape = ({ points, wide }: Twig) => limbOf(points, [wide, wide * 0.86, wide * 0.62], wide > 0.006 ? 5 : 3);
  // Thin pieces first, so that every fork is clean
  const order = [...twigs].sort((a, b) => b.level - a.level);
  pen.form(bone, order.map(shape), pen.rim);
  for (const { points: [a, b, d], wide, level } of twigs) {
    if (level < 2) pen.curve(deep(pen.look, bone, 0.2), 0.0022, [between(a, b, 0.2), [b[0] + wide * 0.3, b[1]], between(b, d, 0.7)].map(([x, y]): Dot => [x + wide * 0.35, y]));
    if (season === 'winter') pen.curve(snow, wide * 0.8, [between(a, b, 0.35), b, between(b, d, 0.85)].map(([x, y]): Dot => [x, y - wide * 0.75]));
  }
}

/** The outline of the leaves around the antlers. Every season has its own edge. */
function canopyOf(season: Season, rx: number, ry: number, own: readonly number[]): Trace {
  const count = { spring: 13, summer: 19, autumn: 17, winter: 11 }[season];
  const at = (k: number, by: number): Dot => {
    const a = ((k + own[0]) / count) * TAU;
    const wave = 1 + 0.05 * Math.sin(a * 3 + own[1] * TAU) + 0.04 * Math.sin(a * 5 + own[2] * TAU);
    return [Math.cos(a) * rx * by * wave, Math.sin(a) * ry * by * wave * (Math.sin(a) > 0 ? 0.92 : 1.04)];
  };
  const [low, high] = { spring: [0.92, 1.2], summer: [0.95, 1.13], autumn: [0.93, 1.12], winter: [0.95, 1.14] }[season];
  return (c) => {
    c.moveTo(...at(0, low));
    for (let k = 0; k < count; k++) {
      if (season === 'autumn') {
        c.quadraticCurveTo(...at(k + 0.2, high), ...at(k + 0.55, high * 1.02));
        c.quadraticCurveTo(...at(k + 0.85, high * 0.98), ...at(k + 1, low));
      } else c.bezierCurveTo(...at(k + 0.08, high), ...at(k + 0.92, high), ...at(k + 1, low));
    }
    c.closePath();
  };
}

function drawBlossom(pen: Pen, color: string, heart: string, x: number, y: number, r: number, turn: number) {
  if (pen.pixel * r > 5) for (let k = 0; k < 5; k++) pen.ball(color, ...polar(r * 0.62, turn + (k / 5) * TAU, x, y), r * 0.5, r * 0.42, turn + (k / 5) * TAU, pen.rim * 0.5);
  else pen.disc(color, x, y, r * 0.95);
  pen.disc(heart, x, y, r * 0.3);
}

function drawLeaf(pen: Pen, color: string, x: number, y: number, long: number, turn: number, rim = pen.rim * 0.5) {
  pen.at(x, y, long, (leaf) => {
    leaf.form(color, (c) => {
      c.moveTo(0, 0);
      c.bezierCurveTo(0.25, -0.42, 0.7, -0.38, 1, 0);
      c.bezierCurveTo(0.7, 0.38, 0.25, 0.42, 0, 0);
      c.closePath();
    }, rim / long);
    if (leaf.pixel > 14) leaf.line(deep(leaf.look, color, 0.3), 0.05, [0.08, 0], [0.75, 0]);
  }, turn);
}

/** What grows at the end of a tine */
function drawSprig(pen: Pen, crown: Crown, [x, y]: Dot, own: number, k: number) {
  const { season, leaf, lit, bud, heart, snow } = crown;
  if (season === 'spring') {
    if (k % 3 === 1) drawLeaf(pen, near(pen.look, 135, 0.62), x, y, 0.022, own * TAU);
    drawBlossom(pen, k % 2 ? snow : bud, heart, x, y, 0.0165 + frac(own * 5) * 0.007, own * TAU);
  } else if (season === 'summer') {
    for (const a of [-1.5, -0.4, -2.6]) drawLeaf(pen, a === -1.5 ? lit : light(pen.look, leaf, 0.12), x, y, 0.031, a + (own - 0.5));
    if (k % 4 === 1) pen.ball(bud, x + 0.004, y + 0.014, 0.0115, 0.0115, 0, pen.rim * 0.6);
  } else if (season === 'autumn') {
    for (const [i, a] of [-1.2, -2.3, 0.1].entries()) drawLeaf(pen, nth([bud, heart, lit], i + k), x, y, 0.034, a + (own - 0.5) * 1.4);
  } else {
    pen.ball(snow, x, y - 0.005, 0.0115 + own * 0.004, 0.0095, 0, 0);
    if (k % 3 === 1) for (const [dx, dy] of [[-0.007, 0.012], [0.006, 0.013], [0, 0.02]]) pen.disc(bud, x + dx, y + dy, 0.0055);
  }
}

// ── Who lives in the crowns. Every one is about one unit tall. The branch is at y = 0.
const eyes = (pen: Pen, x: number, y: number, gap: number, r: number) => {
  for (const s of [-1, 1]) pen.disc(pen.look.ink, x + s * gap, y, r, r * 1.15);
};

function drawDweller(pen: Pen, kind: number, colors: readonly string[], own: number) {
  const { look } = pen;
  const { ink, pale } = look;
  const [a, b, d] = colors;
  const wood = near(look, 28, 0.42);
  const fur = near(look, 24, 0.5);
  const glow = near(look, 48, 0.86);
  const rope = (x: number, long: number, x0 = x) => pen.line(ink, 0.035, [x0, 0], [x, long]);
  if (kind === 0) {
    // Owl
    const body = toned(look, a, 0.44);
    pen.form(body, blobOf([[-0.3, -0.95], [0, -0.86], [0.3, -0.95], [0.36, -0.5], [0.24, -0.06], [0, 0], [-0.24, -0.06], [-0.36, -0.5]]));
    pen.patch(light(look, body, 0.5), [[0, -0.46], [0.2, -0.32], [0.14, -0.06], [0, -0.03], [-0.14, -0.06], [-0.2, -0.32]]);
    for (const [x, y] of [[-0.07, -0.3], [0.07, -0.3], [0, -0.2], [-0.07, -0.12], [0.07, -0.12]]) pen.line(body, 0.035, [x - 0.035, y], [x, y + 0.035], [x + 0.035, y]);
    for (const s of [-1, 1]) {
      pen.form(deep(look, body, 0.25), blobOf([[s * 0.34, -0.55], [s * 0.4, -0.3], [s * 0.26, -0.08], [s * 0.24, -0.4]]), pen.rim * 0.7);
      pen.ball(pale, s * 0.135, -0.66, 0.145, 0.145, 0, pen.rim * 0.7);
      if (own < 0.3) pen.arc(ink, 0.04, s * 0.135, -0.68, 0.075, 0.1 * Math.PI, 0.9 * Math.PI);
      else pen.disc(ink, s * 0.125 + (own - 0.6) * 0.1, -0.66, 0.075);
    }
    pen.poly(glow, [[-0.05, -0.6], [0.05, -0.6], [0, -0.48]], pen.rim * 0.6);
  } else if (kind === 1) {
    // Nest with open beaks
    for (const [k, x] of [-0.25, 0.02, 0.28].entries()) {
      const y = -0.42 - (k % 2) * 0.12;
      pen.ball(nth([a, b, d], k), x, y, 0.13, 0.14);
      for (const s of [-1, 1]) pen.poly(glow, [[x - 0.02, y - 0.12], [x + s * 0.085, y - 0.26], [x + 0.02, y - 0.12]], pen.rim * 0.6);
      eyes(pen, x, y - 0.03, 0.05, 0.022);
    }
    pen.form(wood, blobOf([[-0.52, -0.4], [0, -0.3], [0.52, -0.4], [0.36, -0.06], [0, 0.02], [-0.36, -0.06]]));
    for (const [x0, y0, x1, y1] of [[-0.42, -0.3, 0.1, -0.12], [-0.1, -0.26, 0.42, -0.3], [-0.3, -0.12, 0.3, -0.2], [0, -0.05, 0.34, -0.14]]) pen.line(light(look, wood, 0.4), 0.035, [x0, y0], [x1, y1]);
  } else if (kind === 2) {
    // Lantern
    pen.disc(withAlpha(glow, 0.35), 0, 0.62, 0.55);
    rope(0, 0.25);
    pen.box(toned(look, a, 0.36), -0.2, 0.24, 0.4, 0.12, 0.05);
    pen.box(glow, -0.22, 0.36, 0.44, 0.48, 0.1);
    for (const x of [-0.08, 0.08]) pen.line(toned(look, a, 0.36), 0.035, [x, 0.38], [x, 0.82]);
    pen.box(toned(look, a, 0.36), -0.2, 0.82, 0.4, 0.1, 0.04);
  } else if (kind === 3) {
    // Tree house
    pen.at(0, 0, 1.45, (p) => {
      for (const y of [0.1, 0.24, 0.38]) p.line(wood, 0.03, [0.2, y], [0.36, y]);
      for (const x of [0.21, 0.35]) p.line(ink, 0.024, [x, 0], [x, 0.46]);
      p.box(toned(look, b, 0.74), -0.3, -0.5, 0.6, 0.5);
      for (const y of [-0.38, -0.25, -0.12]) p.line(toned(look, b, 0.58), 0.018, [-0.29, y], [0.29, y]);
      p.box(toned(look, a, 0.34), 0.06, -0.34, 0.17, 0.34, [0.08, 0.08, 0, 0], p.rim * 0.7);
      p.box(glow, -0.21, -0.36, 0.17, 0.17, 0.03, p.rim * 0.7);
      p.line(ink, 0.02, [-0.125, -0.36], [-0.125, -0.19]);
      p.box(wood, 0.13, -0.92, 0.1, 0.22);
      p.poly(toned(look, a, 0.5), [[-0.42, -0.46], [-0.02, -0.88], [0.42, -0.46]]);
      p.box(wood, -0.42, -0.02, 0.86, 0.07, 0.03);
    });
  } else if (kind === 4) {
    // Squirrel with an acorn
    pen.form(fur, limbOf([[-0.12, -0.08], [-0.4, -0.2], [-0.42, -0.6], [-0.2, -0.86], [-0.32, -0.98]], [0.07, 0.13, 0.17, 0.12, 0.05]));
    pen.form(fur, blobOf([[0.02, -0.55], [0.18, -0.34], [0.16, -0.04], [-0.14, -0.02], [-0.18, -0.26]]));
    pen.patch(light(look, fur, 0.6), [[0.1, -0.42], [0.17, -0.26], [0.13, -0.08], [0.03, -0.14]]);
    pen.poly(fur, [[0.03, -0.72], [0.02, -0.92], [0.14, -0.78]]);
    pen.ball(fur, 0.12, -0.62, 0.16, 0.14, 0.15);
    pen.disc(ink, 0.17, -0.65, 0.028);
    pen.disc(ink, 0.275, -0.61, 0.022);
    pen.limb(fur, [[0.06, -0.38], [0.2, -0.32], [0.28, -0.38]], [0.045, 0.04, 0.03], pen.rim * 0.7);
    pen.ball(glow, 0.32, -0.38, 0.075, 0.095, 0, pen.rim * 0.7);
    pen.form(wood, (c) => {
      c.arc(0.32, -0.42, 0.085, Math.PI, TAU);
      c.closePath();
    }, pen.rim * 0.7);
  } else if (kind === 5) {
    // A mouse on a swing
    const lean = (own - 0.5) * 0.5;
    pen.at(0, 0, 1, (p) => {
      for (const x of [-0.22, 0.22]) p.line(ink, 0.03, [x, 0], [x, 0.95]);
      p.box(toned(look, b, 0.6), -0.3, 0.92, 0.6, 0.08, 0.03);
      const grey = near(look, 230, 0.68);
      p.curve(grey, 0.04, [[-0.1, 0.9], [-0.3, 1.05], [-0.36, 1.2]]);
      p.form(toned(look, a, 0.5), blobOf([[0, 0.6], [0.14, 0.78], [0.12, 0.93], [-0.12, 0.93], [-0.14, 0.78]]));
      for (const s of [-1, 1]) p.ball(grey, s * 0.13, 0.38, 0.095, 0.095);
      p.ball(grey, 0, 0.5, 0.15, 0.135);
      eyes(p, 0.01, 0.49, 0.055, 0.022);
      p.disc(near(look, 350, 0.6), 0.01, 0.555, 0.025);
    }, lean);
  } else if (kind === 6) {
    // Beehive
    rope(0, 0.14);
    pen.form(glow, [ballOf(0, 0.22, 0.17, 0.11), ballOf(0, 0.39, 0.28, 0.13), ballOf(0, 0.57, 0.32, 0.14), ballOf(0, 0.75, 0.25, 0.12)]);
    for (const [y, r] of [[0.3, 0.2], [0.48, 0.28], [0.66, 0.27]]) pen.curve(deep(look, glow, 0.35), 0.03, [[-r, y], [0, y + 0.05], [r, y]]);
    pen.disc(ink, 0, 0.6, 0.07, 0.085);
    for (const [x, y] of [[0.46, 0.3], [-0.45, 0.62], [0.42, 0.78]]) {
      pen.disc(pale, x, y - 0.07, 0.05, 0.04);
      pen.ball(glow, x, y, 0.075, 0.052, 0, pen.rim * 0.6);
      pen.line(ink, 0.03, [x, y - 0.045], [x, y + 0.045]);
    }
  } else if (kind === 7) {
    // Two birds that sing to each other
    for (const s of [-1, 1]) pen.at(s * 0.26, 0, 1, (p) => {
      const color = toned(look, s < 0 ? a : b, 0.56);
      p.poly(deep(look, color, 0.3), [[-0.12, -0.2], [-0.42, -0.02], [-0.32, -0.26]]);
      p.form(color, blobOf([[0.02, -0.56], [0.17, -0.44], [0.16, -0.16], [0, -0.04], [-0.18, -0.14], [-0.14, -0.38]]));
      p.poly(glow, [[0.13, -0.5], [0.32, -0.56], [0.16, -0.42]], p.rim * 0.7);
      p.form(deep(look, color, 0.22), blobOf([[0, -0.32], [-0.02, -0.14], [-0.22, -0.12], [-0.16, -0.26]]), p.rim * 0.7);
      p.disc(ink, 0.06, -0.44, 0.03);
      for (const x of [-0.04, 0.04]) p.line(ink, 0.03, [x, -0.05], [x, 0.02]);
    }, 0, s > 0);
    pen.form(near(look, 355, 0.55), (c) => {
      c.moveTo(0, -0.6);
      c.bezierCurveTo(-0.22, -0.78, -0.08, -0.96, 0, -0.82);
      c.bezierCurveTo(0.08, -0.96, 0.22, -0.78, 0, -0.6);
      c.closePath();
    }, pen.rim * 0.7);
  } else if (kind === 8) {
    // Birdhouse
    rope(0, 0.2);
    pen.box(toned(look, a, 0.62), -0.24, 0.36, 0.48, 0.5, 0.03);
    pen.poly(toned(look, b, 0.4), [[-0.36, 0.44], [0, 0.14], [0.36, 0.44]]);
    pen.disc(ink, 0, 0.58, 0.1);
    pen.disc(glow, 0.0, 0.6, 0.055);
    pen.poly(near(look, 15, 0.55), [[0.02, 0.58], [0.14, 0.61], [0.02, 0.64]], 0);
    pen.line(ink, 0.04, [0, 0.76], [0, 0.84]);
  } else if (kind === 9) {
    // Someone sleeps in a hammock
    for (const s of [-1, 1]) pen.line(ink, 0.03, [s * 0.62, -0.02], [s * 0.46, 0.34]);
    pen.ball(fur, -0.26, 0.38, 0.14, 0.12);
    pen.ball(fur, -0.37, 0.28, 0.06);
    pen.arc(ink, 0.03, -0.25, 0.37, 0.045, 0.1 * Math.PI, 0.9 * Math.PI);
    pen.form(light(look, toned(look, a, 0.6), 0.1), blobOf([[-0.12, 0.34], [0.1, 0.26], [0.36, 0.34], [0.3, 0.5], [-0.1, 0.52]]));
    const net: Trace = (c) => {
      c.moveTo(-0.5, 0.3);
      c.bezierCurveTo(-0.3, 0.5, 0.3, 0.5, 0.5, 0.3);
      c.bezierCurveTo(0.34, 0.82, -0.34, 0.82, -0.5, 0.3);
      c.closePath();
    };
    pen.form(toned(look, b, 0.6), net);
    pen.clip(net, () => {
      for (let x = -0.4; x < 0.5; x += 0.2) pen.line(pale, 0.06, [x, 0.2], [x * 0.8, 0.9]);
    });
  } else if (kind === 10) {
    // Hedgehog with a spyglass
    const spikes = near(look, 24, 0.3);
    pen.form(spikes, (c) => {
      c.moveTo(0.2, -0.02);
      for (let k = 0; k <= 18; k++) {
        const a = Math.PI * (2 - (k + 1) / 20);
        const r = k % 2 ? 0.47 : 0.34;
        c.lineTo(-0.1 + Math.cos(a) * r, -0.02 + Math.sin(a) * r * 1.2);
      }
      c.lineTo(-0.44, -0.02);
      c.closePath();
    });
    pen.form(near(look, 35, 0.72), blobOf([[0.12, -0.44], [0.3, -0.3], [0.38, -0.2], [0.26, -0.06], [0.06, -0.04], [0.02, -0.26]]));
    pen.disc(ink, 0.39, -0.21, 0.035);
    pen.at(0.24, -0.34, 1, (p) => {
      p.box(toned(look, a, 0.5), 0, -0.06, 0.26, 0.12, 0.02, p.rim * 0.7);
      p.box(glow, 0.24, -0.085, 0.24, 0.17, 0.03, p.rim * 0.7);
    }, -0.42);
  } else if (kind === 11) {
    // Mushrooms and a snail
    for (const [x, tall, r, color] of [[-0.3, 0.6, 0.28, a], [0.06, 0.38, 0.19, b]] as const) {
      pen.form(pale, limbOf([[x, 0], [x, -tall * 0.7]], [0.075, 0.055]));
      pen.form(toned(look, color, 0.5), (c) => {
        c.moveTo(x - r, -tall * 0.62);
        c.bezierCurveTo(x - r, -tall - r * 0.75, x + r, -tall - r * 0.75, x + r, -tall * 0.62);
        c.quadraticCurveTo(x, -tall * 0.5, x - r, -tall * 0.62);
        c.closePath();
      });
      for (const [dx, dy] of [[-0.5, 0.05], [0.1, 0.4], [0.55, 0]]) pen.disc(pale, x + dx * r, -tall * 0.78 - dy * r, r * 0.13);
    }
    pen.form(near(look, 40, 0.74), limbOf([[0.22, -0.035], [0.46, -0.035], [0.54, -0.16]], [0.03, 0.045, 0.04]));
    pen.ball(toned(look, d, 0.5), 0.36, -0.17, 0.13);
    pen.arc(pale, 0.03, 0.36, -0.17, 0.065, 0, 1.4 * Math.PI);
    pen.line(ink, 0.025, [0.55, -0.18], [0.6, -0.27]);
  } else if (kind === 12) {
    // A bat hangs upside down
    const body = near(look, 285, 0.34);
    for (const x of [-0.06, 0.06]) pen.line(ink, 0.035, [x, 0], [x, 0.12]);
    for (const s of [-1, 1]) pen.poly(body, [[s * 0.03, 0.72], [s * 0.15, 0.96], [s * 0.16, 0.68]]);
    pen.ball(light(look, body, 0.3), 0, 0.6, 0.17, 0.16);
    pen.form(body, [blobOf([[0, 0.08], [0.24, 0.2], [0.2, 0.48], [0, 0.56], [-0.2, 0.48], [-0.24, 0.2]])]);
    pen.line(light(look, body, 0.4), 0.025, [0, 0.14], [0.03, 0.52]);
    for (const s of [-1, 1]) pen.arc(ink, 0.03, s * 0.07, 0.62, 0.035, 1.1 * Math.PI, 1.9 * Math.PI);
  } else {
    // A fox with a book
    const fox = near(look, 18, 0.55);
    pen.form(fox, limbOf([[-0.12, -0.08], [-0.42, -0.08], [-0.56, -0.3]], [0.09, 0.13, 0.04]));
    pen.form(pale, limbOf([[-0.5, -0.22], [-0.56, -0.32]], [0.07, 0.03]), 0);
    pen.form(fox, blobOf([[0, -0.6], [0.17, -0.3], [0.18, -0.02], [-0.18, -0.02], [-0.17, -0.3]]));
    for (const s of [-1, 1]) pen.poly(fox, [[s * 0.06, -0.8], [s * 0.2, -1.02], [s * 0.22, -0.74]]);
    pen.form(fox, blobOf([[0, -0.86], [0.24, -0.74], [0.16, -0.58], [0, -0.48], [-0.16, -0.58], [-0.24, -0.74]]));
    pen.patch(pale, [[0, -0.64], [0.14, -0.62], [0, -0.49], [-0.14, -0.62]]);
    eyes(pen, 0, -0.68, 0.085, 0.025);
    pen.disc(ink, 0, -0.52, 0.035);
    for (const s of [-1, 1]) pen.poly(toned(look, a, 0.5), [[0, -0.12], [s * 0.3, -0.2], [s * 0.3, -0.42], [0, -0.34]]);
    pen.line(pale, 0.03, [0, -0.33], [0, -0.13]);
  }
}
/** Sitting or standing on the branch, or hanging from it */
const HANGS = [2, 5, 6, 8, 9, 12];
const DWELLERS = 14;

interface Gaze {
  face: number;
  /** 0 open, 1 closed, 2 looks up, 3 looks aside */
  look: number;
  /** 1 butterfly, 2 daisy in the mouth, 3 tinted glasses, 4 little bird on the nose */
  prop: number;
  doe: boolean;
  young: boolean;
}

/** A deer's head from the front, one unit from the forehead to the chin, a little turned by `face` */
function drawDeerHead(pen: Pen, coat: Coat, crown: Crown, { face, look: eye, prop, doe, young }: Gaze) {
  const { look, pixel } = pen;
  const { body, soft, dark, ear, nose } = coat;
  /** The muzzle turns more than the forehead */
  const at = (x: number, y: number): Dot => [x * (1 - 0.13 * Math.abs(face) * (Math.sign(x) === Math.sign(face) ? 1 : -0.2)) + face * 0.13 * clamp((y + 0.45) / 0.8), y];
  const long = doe || young ? 1.12 : 1;
  for (const s of [-1, 1]) {
    const thin = s === face ? 0.8 : 1;
    const leaf = (k: number): Trace => (c) => {
      const [x0, y0] = [s * 0.16, -0.3];
      const [x1, y1] = [s * (0.16 + 0.5 * thin * long), -0.46 + (doe ? 0.02 : 0.08)];
      const p = (t: number, off: number): Dot => [mix(x0, x1, t), mix(y0, y1, t) + off * k];
      c.moveTo(...p(0.04 + (1 - k) * 0.3, 0.02));
      c.bezierCurveTo(...p(0.25, -0.2), ...p(0.75, -0.18), ...p(1 - (1 - k) * 0.22, 0));
      c.bezierCurveTo(...p(0.8, 0.12), ...p(0.4, 0.17), ...p(0.04 + (1 - k) * 0.3, 0.05));
      c.closePath();
    };
    pen.form(body, leaf(1));
    pen.form(ear, leaf(0.6), 0);
  }
  const half: Dot[] = young
    ? [[0.15, -0.44], [0.24, -0.28], [0.25, -0.06], [0.18, 0.14], [0.12, 0.28], [0.085, 0.38]]
    : [[0.13, -0.45], [0.215, -0.31], [0.235, -0.12], [0.172, 0.08], [0.137, 0.24], [0.13, 0.37], [0.075, 0.465]];
  const chin = young ? 0.41 : 0.485;
  pen.form(body, blobOf([at(0, -0.475), ...half.map(([x, y]) => at(x, y)), at(0, chin), ...[...half].reverse().map(([x, y]) => at(-x, y))]));
  if (pixel < 26) {
    pen.patch(soft, [at(0, 0.16), at(0.11, 0.24), at(0.08, 0.42), at(0, 0.46), at(-0.08, 0.42), at(-0.11, 0.24)]);
    pen.disc(nose, ...at(0, 0.27), 0.075, 0.055);
    for (const s of [-1, 1]) pen.disc(look.ink, ...at(s * 0.155, -0.09), 0.04, 0.05);
    return;
  }
  const down = young ? -0.05 : 0;
  // A dark blaze, a pale muzzle
  pen.patch(dark, [at(0, -0.44), at(0.09, -0.34), at(0.055, -0.12), at(0.075, 0.1), at(0.085, 0.24 + down), at(-0.085, 0.24 + down), at(-0.075, 0.1), at(-0.055, -0.12), at(-0.09, -0.34)]);
  pen.patch(soft, [at(0, 0.3 + down), at(0.09, 0.2 + down), at(0.128, 0.26 + down), at(0.115, 0.38 + down), at(0.06, 0.452 + down), at(0, 0.465 + down), at(-0.06, 0.452 + down), at(-0.115, 0.38 + down), at(-0.128, 0.26 + down), at(-0.09, 0.2 + down)]);
  for (const s of [-1, 1]) {
    const [x, y] = at(s * 0.158, -0.08);
    const wide = s === face ? 0.82 : 1;
    pen.patch(soft, [[x - 0.062 * wide, y + 0.01], [x, y - 0.085], [x + 0.062 * wide, y + 0.01], [x, y + 0.07]]);
    if (eye === 1) {
      pen.curve(look.ink, 0.022, [[x - 0.05 * wide, y - 0.008], [x, y + 0.028], [x + 0.05 * wide, y - 0.008]]);
      for (const k of [-1, 0, 1]) pen.line(look.ink, 0.013, [x + k * 0.028 * wide, y + 0.018], [x + k * 0.042 * wide + s * 0.01, y + 0.05]);
    } else {
      pen.disc(look.ink, x, y, 0.045 * wide, 0.052);
      const [gx, gy] = eye === 2 ? [0, -0.022] : eye === 3 ? [face * 0.018 || 0.016, -0.006] : [-0.012, -0.018];
      pen.disc(look.pale, x + gx, y + gy, 0.0145, 0.0165);
      pen.curve(look.ink, 0.02, [[x - s * 0.045 * wide, y - 0.045], [x, y - 0.062], [x + s * 0.062 * wide, y - 0.03]]);
      if (doe) for (const k of [0, 1, 2]) pen.line(look.ink, 0.013, [x + s * (0.03 + k * 0.012), y - 0.05 + k * 0.012], [x + s * (0.055 + k * 0.016), y - 0.085 + k * 0.022]);
    }
    if (young) for (const [dx, dy] of [[0.03, -0.24], [0.07, -0.17]]) pen.disc(soft, ...at(s * (0.06 + dx), dy), 0.016, 0.02);
  }
  pen.form(nose, blobOf([at(-0.078, 0.245 + down), at(0, 0.222 + down), at(0.078, 0.245 + down), at(0.05, 0.315 + down), at(0, 0.335 + down), at(-0.05, 0.315 + down)]), 0);
  pen.disc(light(look, nose, 0.6), ...at(-0.022, 0.25 + down), 0.022, 0.01);
  pen.line(nose, 0.014, at(0, 0.33 + down), at(0, 0.38 + down));
  pen.curve(nose, 0.015, [at(-0.072, 0.383 + down), at(-0.03, 0.402 + down), at(0, 0.38 + down), at(0.03, 0.402 + down), at(0.072, 0.383 + down)]);
  const [nx, ny] = at(0, 0.22 + down);
  if (prop === 1) {
    const wing = distinct(body, [crown.bud, near(look, 205, 0.7), look.pale], 90);
    for (const s of [-1, 1]) pen.form(wing, [ballOf(nx + s * 0.075, ny - 0.1, 0.07, 0.055, s * -0.7), ballOf(nx + s * 0.055, ny - 0.035, 0.045, 0.036, s * 0.5)], pen.rim * 0.7);
    pen.line(look.ink, 0.022, [nx, ny], [nx, ny - 0.11]);
    for (const s of [-1, 1]) pen.line(look.ink, 0.01, [nx, ny - 0.11], [nx + s * 0.035, ny - 0.17]);
  } else if (prop === 2) {
    const [x, y] = at(0.05, 0.4 + down);
    const end: Dot = [x + 0.3, y - 0.05];
    pen.curve(near(look, 135, 0.45), 0.02, [[x - 0.06, y], [x + 0.12, y + 0.02], end]);
    for (let k = 0; k < 7; k++) pen.ball(look.pale, ...polar(0.06, (k / 7) * TAU, ...end), 0.045, 0.026, (k / 7) * TAU, pen.rim * 0.5);
    pen.disc(near(look, 48, 0.72), ...end, 0.035);
  } else if (prop === 3) {
    const lens = withAlpha(near(look, 330, 0.62), 0.5);
    const frame = near(look, 45, 0.7);
    for (const s of [-1, 1]) {
      const [x, y] = at(s * 0.15, -0.06);
      pen.disc(lens, x, y, 0.1);
      pen.arc(look.ink, 0.034, x, y, 0.1);
      pen.arc(frame, 0.018, x, y, 0.1);
    }
    pen.curve(frame, 0.02, [at(-0.055, -0.08), at(0, -0.1), at(0.055, -0.08)]);
  } else if (prop === 4) pen.at(nx, ny, 0.24, (p) => {
    const color = distinct(body, [toned(look, crown.bud, 0.6), near(look, 205, 0.66), look.pale], 90);
    p.poly(deep(look, color, 0.3), [[-0.2, -0.3], [-0.62, -0.5], [-0.52, -0.2]]);
    p.form(color, blobOf([[0.05, -0.95], [0.34, -0.72], [0.28, -0.2], [0, -0.03], [-0.32, -0.24], [-0.22, -0.62]]));
    p.poly(near(look, 45, 0.7), [[0.28, -0.8], [0.6, -0.7], [0.3, -0.58]]);
    p.disc(look.ink, 0.12, -0.72, 0.055);
  }, 0, nx > 0);
}

/** Neck and shaggy chest, down to where the next crown begins */
function drawNeck(pen: Pen, coat: Coat, crown: Crown, doe: boolean, own: readonly number[]) {
  const { look } = pen;
  const { body, soft, dark } = coat;
  const wide = doe ? 0.85 : 1;
  pen.form(deep(look, body, 0.14), (c) => {
    c.moveTo(-0.034 * wide, -0.3);
    c.bezierCurveTo(-0.06 * wide, -0.2, -0.13 * wide, -0.14, -0.15 * wide, 0.05);
    c.bezierCurveTo(-0.15 * wide, 0.12, -0.1 * wide, 0.2, 0, 0.22);
    c.bezierCurveTo(0.1 * wide, 0.2, 0.15 * wide, 0.12, 0.15 * wide, 0.05);
    c.bezierCurveTo(0.13 * wide, -0.14, 0.06 * wide, -0.2, 0.034 * wide, -0.3);
    c.closePath();
  });
  for (const s of [-1, 1]) for (const [x, y, d] of [[0.078, -0.15, 0.022], [0.098, -0.105, 0.024], [0.116, -0.06, 0.024]]) pen.line(dark, 0.005, [s * x * wide, y], [s * (x + 0.004) * wide, y + d]);
  const tuft: Dot[] = [[-0.045, -0.215], [-0.062, -0.165], [-0.05, -0.17], [-0.056, -0.115], [-0.036, -0.13], [-0.034, -0.065], [-0.012, -0.095], [0, -0.03], [0.012, -0.095], [0.034, -0.065], [0.036, -0.13], [0.056, -0.115], [0.05, -0.17], [0.062, -0.165], [0.045, -0.215]];
  pen.poly(soft, tuft.map(([x, y]): Dot => [x * wide, y]), pen.rim * 0.8);
  const { season, bud, heart, snow } = crown;
  const band = (t: number): Dot => [mix(-0.084, 0.084, t) * wide, -0.168 + 0.034 * Math.sin(t * Math.PI)];
  if (season === 'spring' || (season === 'summer' && own[0] < 0.4)) {
    // A chain of daisies
    for (let k = 0; k <= 6; k++) drawBlossom(pen, k % 2 ? bud : snow, k % 2 ? snow : near(look, 48, 0.7), ...band(k / 6), 0.0175, k);
  } else if (season === 'summer') {
    const cloth = distinct(body, [heart, bud, near(look, 210, 0.5)], 90);
    pen.poly(cloth, [band(0), band(0.5), band(1), [0.012, -0.055]], pen.rim * 0.9);
    pen.limb(cloth, [band(0), band(0.5), band(1)], [0.011, 0.013, 0.011]);
    for (const [x, y] of [[-0.03, -0.122], [0.004, -0.1], [0.036, -0.122], [0.008, -0.074]]) pen.disc(snow, x, y, 0.0042);
  } else {
    // A knitted scarf
    const [one, two] = season === 'winter' ? [distinct(body, [toned(look, bud, 0.5), near(look, 5, 0.5)], 90), snow] : [distinct(body, [near(look, 205, 0.45), heart], 90), distinct(near(look, 205, 0.45), [bud, snow], 90)];
    const tail: Dot[] = [[0.05, -0.15], [0.068, -0.1], [0.062, -0.045]];
    const strips = (list: readonly Dot[], r: number, from: number) => {
      pen.limb(one, list, [r, r, r]);
      pen.clip(limbOf(list, [r, r, r]), () => {
        for (let k = from; k < 8; k += 2) {
          const t = k / 7;
          const p = t < 0.5 ? between(list[0], list[1], t * 2) : between(list[1], list[2], t * 2 - 1);
          const flat = Math.abs(list[2][0] - list[0][0]) > 0.06;
          pen.line(two, 0.009, flat ? [p[0], p[1] - 0.05] : [p[0] - 0.05, p[1]], flat ? [p[0], p[1] + 0.05] : [p[0] + 0.05, p[1]]);
        }
      });
    };
    strips(tail, 0.018, 1);
    strips([band(0), band(0.5), band(1)], 0.02, 0);
  }
}

/** Leaves, antlers and all who live there, about (0, 0) */
function drawCanopy(pen: Pen, crown: Crown, rx: number, ry: number, own: readonly number[]) {
  const { season, leaf, shade, lit, snow } = crown;
  const shape = canopyOf(season, rx, ry, own);
  pen.form(shade, shape);
  pen.clip(shape, () => {
    // Large soft lumps of leaves
    pen.at(-0.012, -0.02, 0.93, (p) => p.form(leaf, canopyOf(season, rx, ry * 0.94, own.slice(3)), 0));
    for (const [k, x, y, r] of [[0, -0.45, -0.42, 0.42], [1, 0.3, -0.6, 0.36], [2, 0.55, 0.0, 0.3], [3, -0.62, 0.22, 0.26]] as const) {
      const grow = 0.85 + own[4 + k] * 0.4;
      pen.at((x + (own[5 + k] - 0.5) * 0.16) * rx, y * ry, 1, (p) => p.form(k % 2 ? light(pen.look, leaf, 0.09) : lit, canopyOf(season === 'winter' ? 'spring' : season, r * grow * rx, r * grow * ry * 1.05, own.slice(k + 1)), 0));
    }
    if (season === 'winter') pen.form(snow, (c) => {
      c.moveTo(-rx * 1.3, -ry * 1.4);
      const n = 9;
      for (let k = 0; k <= n; k++) {
        const x = mix(-1.15, 1.15, k / n) * rx;
        const y = -ry * (0.42 + 0.42 * Math.sqrt(Math.max(0, 1 - (x / rx / 1.15) ** 2)) + 0.12 * Math.sin(k * 2.4 + own[7] * TAU)) + ry * 0.1;
        c.quadraticCurveTo(x - (rx * 1.15) / n, y + ry * 0.26, x, y);
      }
      c.lineTo(rx * 1.3, -ry * 1.4);
      c.closePath();
    }, 0);
  });
}

/** Two small groups of thin trees on a mossy hat: the crown of a doe */
function drawGrove(pen: Pen, crown: Crown, own: readonly number[]) {
  const { look } = pen;
  const { season, leaf, shade, lit, bud, bone, snow } = crown;
  const spots: [number, number, number][] = [[-0.09, -0.012, 0.27], [0.095, -0.012, 0.25], [0.004, -0.022, 0.33], [-0.162, 0.012, 0.18], [0.166, 0.012, 0.19], [-0.052, 0.006, 0.16], [0.056, 0.006, 0.175]];
  for (const [k, [x, y, tall]] of spots.entries()) {
    const kind = Math.floor(own[k] * 3);
    const color = nth([leaf, lit, light(look, leaf, 0.12)], k);
    pen.limb(bone, [[x, y + 0.02], [x * 1.08, y - tall * 0.8]], [0.0085, 0.005]);
    if (kind === 0) for (const [t, r] of [[0.12, 0.074], [0.38, 0.06], [0.64, 0.044]]) {
      const top = y - tall * (t + 0.4);
      pen.poly(color, [[x * 1.06 - r, y - tall * t + 0.012], [x * 1.08, top], [x * 1.06 + r, y - tall * t + 0.012], [x * 1.06, y - tall * t + 0.001]], pen.rim * 0.8);
      if (season === 'winter') pen.facet(snow, [x * 1.08 - r * 0.4, top + (r * 1.1)], [x * 1.08, top], [x * 1.08 + r * 0.4, top + r * 1.1], [x * 1.08, top + r * 0.8]);
    }
    else {
      const [rx, ry] = kind === 1 ? [0.056, tall * 0.4] : [0.074, tall * 0.3];
      pen.at(x * 1.08, y - tall * (kind === 1 ? 0.6 : 0.7), 1, (p) => {
        p.form(color, canopyOf(season, rx, ry, own.slice(k + 2)), p.rim * 0.8);
        p.disc(light(look, color, 0.25), -rx * 0.35, -ry * 0.4, rx * 0.3, ry * 0.24);
        if (season === 'winter') p.patch(snow, [[-rx * 0.9, -ry * 0.35], [-rx * 0.5, -ry * 0.95], [rx * 0.3, -ry * 1.02], [rx * 0.92, -ry * 0.3], [rx * 0.4, -ry * 0.45], [0, -ry * 0.2], [-rx * 0.4, -ry * 0.5]]);
        else for (let i = 0; i < 4; i++) p.disc(season === 'summer' ? bud : i % 2 ? bud : snow, Math.cos(i * 1.9 + k) * rx * 0.55, Math.sin(i * 1.9 + k) * ry * 0.6, 0.0065);
      });
    }
  }
  pen.form(season === 'winter' ? snow : shade, (c) => {
    c.moveTo(-0.2, 0.05);
    c.bezierCurveTo(-0.19, -0.03, 0.19, -0.03, 0.2, 0.05);
    for (let k = 0; k < 8; k++) c.quadraticCurveTo(0.2 - (k + 0.5) * 0.05, 0.05 + (k % 2 ? 0.034 : 0.052), 0.2 - (k + 1) * 0.05, 0.05);
    c.closePath();
  });
  for (let k = 0; k < 7; k++) drawBlossom(pen, k % 2 ? snow : bud, k % 2 ? bud : snow, -0.165 + k * 0.055, 0.04 - 0.012 * Math.sin((k / 6) * Math.PI), 0.0165, k);
}

// scheme-mode: semantic — four seasons in the crowns, warm coats, bone near the light end
export const antlerForestCrowns: PatternGenerator = {
  name: 'antler-forest-crowns',
  displayName: 'Antler Forest Crowns',
  description:
    'Calm stags carry whole forests on their antlers: blossom, summer leaves, autumn fire and snow. Owls, nests, lanterns, a tree house, a hammock and a fox with a book live in the branches, does wear groves as hats, and two tangled stags take tea.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stagSize = getParam(options, paramDefs, 'stagSize');
    const branching = getParam(options, paramDefs, 'branching');
    const dwellers = getParam(options, paramDefs, 'dwellers');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 8);

    const look = lookOf(bg, fgColors);
    const { pale, night, brights } = look;
    const level = (day: number, dark: number) => (night ? dark : day);
    // Stags shrink more slowly than the slider grows, so faces stay readable.
    const short = Math.min(width, height) / getOversampleScale(options);
    const unit = Math.max(short / granularity ** 0.62, Math.min(short, 84));
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.0042);

    const bone = near(look, 42, 0.9);
    const snow = lerpColor(pale, near(look, 205, 0.9), 0.12);
    const make = (season: Season, hue: number, at: number, bud: string, heart: string): Crown => {
      const leaf = near(look, hue, at);
      return { season, leaf, shade: deep(look, leaf, 0.24), lit: light(look, leaf, 0.2), bud, heart, bone, snow };
    };
    const crowns = [
      make('spring', 345, level(0.72, 0.6), near(look, 345, 0.86), near(look, 45, 0.66)),
      make('summer', 140, level(0.42, 0.42), near(look, 8, 0.52), near(look, 42, 0.7)),
      make('autumn', 8, level(0.46, 0.46), near(look, 46, 0.72), near(look, 24, 0.6)),
      make('winter', 215, level(0.36, 0.36), near(look, 3, 0.52), near(look, 45, 0.7)),
    ];
    const coats = [26, 40, 12, 300].map((hue, i): Coat => {
      const body = near(look, hue, [0.46, 0.56, 0.38, 0.42][i]);
      return { body, soft: light(look, body, 0.66), dark: deep(look, body, 0.28), ear: lerpColor(light(look, body, 0.4), near(look, 350, 0.7), 0.5), nose: look.ink };
    });

    const S = stagSize * 0.93;
    const [colW, rowH] = [0.455 * S, 0.665 * S];
    const shift: Dot = [(scene[0] - 0.5) * 0.3, (scene[1] - 0.5) * 0.3];

    // ── Sky with a far forest
    const sky = night ? near(look, 215, 0.17) : near(look, 46, 0.92);
    pen.flat(sky, -w, -h, w * 2, h * 2);
    const far = rowH / 2;
    for (let j = Math.floor(-h / far) - 1; j * far < h + 0.3; j++) {
      const tint = lerpColor(sky, near(look, 150, level(0.66, 0.4)), 0.22 + 0.16 * wrapIndex(j, 2));
      const slim = 0.055;
      for (let i = Math.floor(-w / slim) - 1; i * slim < w + 0.1; i++) {
        const own = rolls(place(1, j, i), 3);
        const [x, y, tall] = [(i + own[0]) * slim, j * far, 0.12 + own[1] * 0.12];
        pen.facet(tint, [x - 0.035, y], [x, y - tall], [x + 0.035, y]);
      }
      pen.flat(tint, -w, j * far - 0.002, w * 2, far);
    }

    // ── One stag, doe or tangled pair in every place. A crown hides the chest above it.
    interface Cell { i: number; j: number; x: number; y: number; z: number; own: number[]; kind: number }
    const cells: Cell[] = [];
    for (let i = Math.floor((-w - shift[0]) / colW) - 2; i * colW + shift[0] < w + 0.4 * S + colW; i++) for (let j = Math.floor((-h - shift[1]) / rowH) - 2; ; j++) {
      const own = rolls(place(2, i, j), 40);
      const kind = wrapIndex(i * 3 + j * 5 + Math.floor(scene[2] * 9), 9);
      const x = i * colW + shift[0] + (own[0] - 0.5) * 0.03;
      const y = (j + (wrapIndex(i, 2) ? 0.5 : 0) + (own[1] - 0.5) * 0.05) * rowH + shift[1];
      if (y - 0.84 * S > h) break;
      if (y + 0.06 * S < -h || Math.abs(x) > w + 0.36 * S) continue;
      cells.push({ i, j, x, y, z: y + (kind === 0 ? rowH * 0.51 : 0), own, kind });
    }
    cells.sort((a, b) => a.z - b.z || a.i - b.i);
    const depth = 1.4 + branching * 2.6;
    for (const { i, j, x, y, own, kind } of cells) pen.at(x, y - (kind === 0 ? 0.075 * S : 0), S, (p) => {
      const crown = crowns[wrapIndex(i + j * 2 + Math.floor(scene[3] * 4) + (own[2] < 0.15 ? 1 : 0), 4)];
      const coat = pick(coats, own[3]);
      const colors = [pick(brights, own[4]), pick(brights, own[5]), pick(brights, own[6])];
      const gaze: Gaze = { face: Math.floor(own[7] * 3) - 1, look: Math.floor(own[8] * 4), prop: Math.floor(own[9] * 7), doe: false, young: false };
      const [rx, ry] = [0.3, 0.19];
      const middle: Dot = [0, -0.6];
      const antlers = (root: Dot, side: number, long: number, wild: readonly number[]) => growAntler(root, -Math.PI / 2 + side * 0.88, long, 0.0165, side, depth, wild);
      /** Everyone finds a place that is not taken */
      const settle = (twigs: readonly Twig[], count: number) => {
        const taken: Dot[] = [];
        const spots = twigs.filter(({ level: l }) => l > 0 && l < 4).map(({ points }) => between(points[1], points[2], 0.4));
        let seat = Math.floor(own[10] * DWELLERS);
        for (let k = 0; k < spots.length * 2 && taken.length < count; k++) {
          const [sx, sy] = nth(spots, k * 7 + own[11] * 90);
          const who = nth([0, 3, 1, 2, 4, 9, 7, 6, 10, 5, 13, 8, 11, 12], seat);
          const hangs = HANGS.includes(who);
          const size = 0.096;
          const reach: Dot = [sx, sy + (hangs ? 0.045 : -0.04)];
          if (Math.abs(reach[0] / rx) > 0.95 || reach[1] < middle[1] - ry * 1.15 || reach[1] > -0.415 || (hangs && reach[1] > -0.47)) continue;
          if (taken.some(([tx, ty]) => Math.hypot(tx - reach[0], (ty - reach[1]) * 1.1) < 0.118)) continue;
          taken.push(reach);
          seat++;
          p.at(sx, sy, size, (q) => drawDweller(q, who, nth([colors, [colors[1], colors[2], colors[0]], [colors[2], colors[0], colors[1]]], k), frac(own[12] + k * 0.37)), 0, sx > 0 && who !== 2, 0.035);
        }
      };
      const sprigs = (twigs: readonly Twig[]) => {
        const done: Dot[] = [];
        for (const { points: [, , end], tip } of twigs) {
          if (!tip || done.some(([tx, ty]) => Math.hypot(tx - end[0], ty - end[1]) < 0.029)) continue;
          done.push(end);
          drawSprig(p, crown, end, frac(own[13] + done.length * 0.618), done.length);
        }
      };
      const falling = () => {
        for (let k = 0; k < 5; k++) {
          const [a, b] = [frac(own[14] + k * 0.618), frac(own[15] + k * 0.382)];
          const [fx, fy] = [(k % 2 ? 1 : -1) * (0.11 + a * 0.09), -0.37 + b * 0.26];
          if (crown.season === 'winter') p.disc(crown.snow, fx, fy, 0.0055 + a * 0.004);
          else if (crown.season === 'spring') p.disc(crown.bud, fx, fy, 0.009, 0.005, a * TAU);
          else drawLeaf(p, crown.season === 'summer' ? crown.lit : nth([crown.bud, crown.heart], k), fx, fy, 0.026, a * TAU);
        }
      };
      const count = Math.round(dwellers * (4 + own[16] * 3));
      if (kind === 0) {
        // Two stags with tangled antlers sit down for tea
        const other = nth(coats, coats.indexOf(coat) + 1 + own[17] * 2);
        const both = [-1, 1].map((s) => ({ s, coat: s < 0 ? coat : other }));
        const size = 0.84;
        for (const { s, coat: c } of both) p.at(s * 0.125, 0.0, size, (q) => drawNeck(q, c, crown, false, own.slice(18)), s * -0.05);
        p.at(0, middle[1] + 0.055, 1, (q) => drawCanopy(q, crown, rx * 1.12, ry * 0.98, own.slice(20)));
        const root = (s: number, side: number): Dot => [s * 0.125 + side * 0.02 - s * 0.018, -0.33];
        const parts = [antlers(root(-1, -1), -1, 0.1, own), antlers(root(1, -1), -1, 0.125, own.slice(5)), antlers(root(-1, 1), 1, 0.125, own.slice(9)), antlers(root(1, 1), 1, 0.1, own.slice(13))];
        for (const part of parts) drawTwigs(p, part, crown);
        sprigs(parts.flat());
        settle(parts.flat(), count);
        for (const { s, coat: c } of both) p.at(s * 0.112, -0.258, 0.2 * size, (q) => drawDeerHead(q, c, crown, { face: -s, look: s < 0 ? 0 : 1, prop: 0, doe: false, young: false }), s * -0.1, false, 0.021);
        drawTea(p, coat, other, colors);
        return;
      }
      if (kind === 3 || kind === 7) {
        // A doe with a grove for a hat, and her fawn
        const left = own[17] < 0.5 ? -1 : 1;
        p.at(left * 0.035, 0, 1, (q) => {
          drawNeck(q, coat, crown, true, own.slice(18));
          drawDeerHeadAt(q, [0, -0.285], 0.192, { ...gaze, doe: true }, (own[18] - 0.5) * 0.16);
          q.at(0, -0.4, 1.12, (g) => drawGrove(g, crown, own.slice(20)), (own[18] - 0.5) * 0.16);
        });
        p.at(-left * 0.105, -0.005, 0.72, (q) => {
          drawNeck(q, coat, crown, true, own.slice(24));
          for (const s of [-1, 1]) {
            q.curve(crown.bone, 0.008, [[s * 0.018, -0.375], [s * 0.032, -0.41], [s * 0.03, -0.445]]);
            drawLeaf(q, crown.season === 'winter' ? near(look, 135, 0.5) : crown.lit, s * 0.03, -0.44, 0.045, -Math.PI / 2 + s * 0.7);
          }
          drawDeerHeadAt(q, [0, -0.285], 0.19, { ...gaze, face: left, look: 2, prop: 0, young: true }, left * 0.12);
        });
        falling();
        return;
      }
      function drawDeerHeadAt(q: Pen, [hx, hy]: Dot, size: number, g: Gaze, tilt: number) {
        q.at(hx, hy, size, (head) => drawDeerHead(head, coat, crown, g), tilt, false, 0.021);
      }
      drawNeck(p, coat, crown, false, own.slice(18));
      p.at(middle[0], middle[1], 1, (q) => drawCanopy(q, crown, rx, ry, own.slice(20)));
      const parts = [antlers([-0.02, -0.385], -1, 0.15, own), antlers([0.02, -0.385], 1, 0.15, own.slice(7))];
      for (const part of parts) drawTwigs(p, part, crown);
      sprigs(parts.flat());
      settle(parts.flat(), count);
      drawDeerHeadAt(p, [0, -0.3], 0.205, gaze, (own[19] - 0.5) * 0.14);
      falling();
    });
    ctx.restore();
  },
};

/** Teapot, cups, cake and four hooves */
function drawTea(pen: Pen, left: Coat, right: Coat, colors: readonly string[]) {
  const { look } = pen;
  const { pale } = look;
  const china = toned(look, colors[0], 0.78);
  const mark = toned(look, colors[1], 0.46);
  pen.ball(distinct(left.body, [pale, china], 60), 0, -0.052, 0.135, 0.03);
  pen.poly(toned(look, colors[2], 0.6), [[-0.128, -0.045], [0.128, -0.045], [0.14, 0.06], [-0.14, 0.06]]);
  pen.disc(light(look, toned(look, colors[2], 0.6), 0.5), 0, -0.056, 0.125, 0.024);
  // Steam, pot
  for (const s of [-1, 1]) pen.curve(pale, 0.005, [[s * 0.006, -0.15], [s * 0.014, -0.166], [s * 0.004, -0.182]]);
  pen.arc(look.ink, 0.017, -0.046, -0.095, 0.02, 0.5 * Math.PI, 1.5 * Math.PI);
  pen.arc(china, 0.01, -0.046, -0.095, 0.02, 0.5 * Math.PI, 1.5 * Math.PI);
  pen.limb(china, [[0.03, -0.085], [0.056, -0.1], [0.064, -0.128]], [0.011, 0.007, 0.005]);
  pen.ball(china, 0, -0.092, 0.046, 0.036);
  pen.ball(china, 0, -0.127, 0.022, 0.008);
  pen.ball(mark, 0, -0.139, 0.007);
  for (const [x, y] of [[-0.02, -0.092], [0.002, -0.08], [0.022, -0.096]]) pen.disc(mark, x, y, 0.0065);
  for (const s of [-1, 1]) {
    const coat = s < 0 ? left : right;
    const cup: Dot = [s * 0.076, s < 0 ? -0.176 : -0.142];
    pen.limb(coat.body, [[s * 0.18, -0.02], [s * 0.15, -0.075], [cup[0] + s * 0.026, cup[1] + 0.014]], [0.026, 0.022, 0.014]);
    pen.limb(look.ink, [[cup[0] + s * 0.036, cup[1] + 0.02], [cup[0] + s * 0.018, cup[1] + 0.012]], [0.013, 0.012], 0);
    pen.form(china, (c) => {
      c.moveTo(cup[0] - 0.025, cup[1] - 0.012);
      c.lineTo(cup[0] + 0.025, cup[1] - 0.012);
      c.quadraticCurveTo(cup[0] + 0.02, cup[1] + 0.022, cup[0], cup[1] + 0.022);
      c.quadraticCurveTo(cup[0] - 0.02, cup[1] + 0.022, cup[0] - 0.025, cup[1] - 0.012);
      c.closePath();
    });
    pen.line(mark, 0.005, [cup[0] - 0.021, cup[1]], [cup[0] + 0.021, cup[1]]);
  }
}
