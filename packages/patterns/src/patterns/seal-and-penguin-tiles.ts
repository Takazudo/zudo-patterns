import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.8, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'patternPlay', label: 'Pattern Play', min: 0.15, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'outfits', label: 'Outfits', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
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

// ── The tiling ─────────
// Six free lines make both animals. Every line belongs to two of them, so there is no gap:
// the back of a seal is the belly of the penguin above it, the belly of the seal is the back of the penguin below,
// the tail of the next seal rests on the crown of that penguin, and its feet lie on the forehead of the seal.

/** x, y, and whether the line has a corner here */
type Knot = readonly [number, number, 1?];
/** From one seal to the next, and from one row to the next */
const [ALONG, ASIDE, DOWN] = [2.2, 0.4, 1.34];
/** Belly, flipper and chest of the seal / back and nape of the penguin */
const UNDER: readonly Knot[] = [[0.42, -0.04], [0.62, 0.03], [0.86, 0.045], [1.06, 0.03, 1], [1.0, 0.14], [0.96, 0.26, 1], [1.12, 0.25], [1.28, 0.17], [1.42, 0.06, 1], [1.56, 0.035], [1.7, -0.03], [1.83, -0.17], [1.93, -0.38]];
/** Tail of the next seal from below / crown and beak of the penguin */
const CROWN: readonly Knot[] = [[1.93, -0.38], [2.05, -0.43], [2.19, -0.41], [2.31, -0.31], [2.38, -0.17, 1], [2.49, -0.13], [2.62, -0.04]];
/** Throat and nose of the seal / end of the next seal's tail */
const THROAT: readonly Knot[] = [[1.93, -0.38], [1.9, -0.5], [1.95, -0.59, 1], [2.05, -0.6], [2.14, -0.665], [2.165, -0.77]];
/** Forehead of the seal / feet of the penguin above it */
const BROW: readonly Knot[] = [[1.72, -1.04], [1.86, -1.02], [1.98, -0.94], [2.05, -0.84, 1], [2.11, -0.83], [2.165, -0.77]];
/** Tail, back and nape of the seal / belly and throat of the penguin above it */
const BACK: readonly Knot[] = [[-0.035, -0.77], [0.08, -0.78], [0.2, -0.7], [0.28, -0.54, 1], [0.42, -0.45], [0.62, -0.42], [0.86, -0.45], [1.08, -0.55], [1.26, -0.72], [1.4, -0.9], [1.55, -1.02], [1.72, -1.04]];
/** Lower beak and throat of the penguin / tail of the next penguin */
const CHIN: readonly Knot[] = [[2.22, -1.38], [2.08, -1.335], [1.95, -1.31, 1], [1.9, -1.2], [1.82, -1.09], [1.72, -1.04]];

/** Points close together on a smooth line that keeps its corners */
function trackOf(knots: readonly Knot[], steps: number): Dot[] {
  const track: Dot[] = [];
  let start = 0;
  for (let end = 1; end < knots.length; end++) {
    if (!knots[end][2] && end < knots.length - 1) continue;
    const part = knots.slice(start, end + 1).map(([x, y]): Dot => [x, y]);
    track.push(...sampleLimb(part, [0], steps).slice(0, -1).map(([x, y]): Dot => [x, y]));
    start = end;
  }
  const [x, y] = knots[knots.length - 1];
  return [...track, [x, y]];
}
/** Both outlines, from the same six lines */
function outlines(steps: number) {
  const [under, crown, throat, brow, back, chin] = [UNDER, CROWN, THROAT, BROW, BACK, CHIN].map((knots) => trackOf(knots, steps));
  const moved = (track: readonly Dot[], dx: number, dy: number) => track.map(([x, y]): Dot => [x + dx, y + dy]);
  const turned = (track: readonly Dot[]) => [...track].reverse();
  return {
    seal: [...back, ...brow, ...turned(throat), ...turned(under), ...turned(moved(crown, -ALONG, 0)), ...moved(throat, -ALONG, 0)],
    penguin: [...under, ...crown, ...moved(chin, ASIDE, DOWN), ...turned(moved(back, ASIDE, DOWN)), ...turned(moved(brow, ASIDE - ALONG, DOWN)), ...turned(moved(chin, ASIDE - ALONG, DOWN))],
  };
}
const traceOf = (points: readonly Dot[]) => (ctx: Ctx) => {
  points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
  ctx.closePath();
};

// ── Ornament ─────────

interface Cloth {
  base: string;
  mark: string;
  extra: string;
  soft: string;
  scarf: string;
  stripe: string;
}
type Fill = (p: Pen, cloth: Cloth, own: number, area: Area) => void;
/** The part of the animal that gets ornament: x, y, width, height */
type Area = readonly [number, number, number, number];

/** Calls `draw` on a staggered grid over the area */
const grid = ([left, top, wide, high]: Area, dx: number, dy: number, draw: (x: number, y: number, n: number, row: number) => void) => {
  let n = 0;
  for (let row = 0; row * dy < high + dy * 0.6; row++) for (let i = 0; i * dx < wide + dx * 0.6; i++) draw(left + (i + (row % 2) / 2 - 0.2) * dx, top + row * dy, n++, row);
};
const flower = (p: Pen, color: string, heart: string, x: number, y: number, r: number, petals = 6, turn = 0) => {
  for (let k = 0; k < petals; k++) {
    const a = turn + (k / petals) * TAU;
    p.disc(color, ...polar(r * 0.62, a, x, y), r * 0.42, r * 0.27, a);
  }
  p.disc(heart, x, y, r * 0.28);
};
const zigzag = (p: Pen, color: string, width: number, [left, , wide]: Area, y: number, high: number, step = 0.08) => p.line(color, width, ...Array.from({ length: Math.ceil(wide / step) + 1 }, (_, i): Dot => [left + i * step, y + (i % 2) * high]));
const wavy = (p: Pen, color: string, width: number, [left, , wide]: Area, y: number, high: number, step = 0.12) => p.stroke(color, width, (c) => {
  c.moveTo(left, y);
  for (let i = 0; i * step < wide; i++) c.quadraticCurveTo(left + (i + 0.5) * step, y + (i % 2 ? high : -high), left + (i + 1) * step, y);
});

const FILLS: readonly Fill[] = [
  (p, { mark, extra, base }, own, area) => grid(area, 0.25, 0.155, (x, y, n) => { // Rings, as seals have them
    const r = 0.052 + ((n * 0.37 + own) % 1) * 0.026;
    p.disc(n % 4 === 1 ? extra : mark, x, y, r * 1.2, r, (n % 5) * 0.4);
    p.disc(base, x + 0.008, y, r * 0.62, r * 0.46, (n % 5) * 0.4);
    if (n % 2) p.disc(mark, x + 0.125, y + 0.03, 0.02, 0.016);
  }),
  (p, { mark, extra, soft }, _, area) => { // Fair Isle
    const [left, top, wide, high] = area;
    for (let y = top; y < top + high; y += 0.29) {
      zigzag(p, mark, 0.034, area, y, 0.07);
      for (let i = 0; i * 0.08 < wide; i++) p.disc(i % 2 ? extra : soft, left + i * 0.08, y + (i % 2 ? 0.02 : 0.055) + 0.09, 0.017);
      p.line(mark, 0.02, [left, y + 0.19], [left + wide, y + 0.19]);
    }
  },
  (p, { mark, extra }, _, [left, top, wide, high]) => { // Sailor
    for (let k = 0; k * 0.155 < wide; k++) p.limb(k % 4 === 3 ? extra : mark, [[left + k * 0.155, top - 0.05], [left - 0.05 + k * 0.155, top + high * 0.34], [left + 0.05 + k * 0.155, top + high * 0.67], [left + k * 0.155, top + high]], [0.03, 0.03, 0.03, 0.03], 0);
  },
  (p, { mark, extra, soft }, own, area) => grid(area, 0.31, 0.2, (x, y, n) => { // Meadow
    if (n % 3 === 0) flower(p, extra, mark, x, y, 0.088, 6, n + own);
    else if (n % 3 === 1) flower(p, mark, soft, x, y, 0.074, 5, n);
    else flower(p, soft, extra, x, y, 0.066, 5, n);
    p.disc(mark, x + 0.155, y + 0.02, 0.014);
  }),
  (p, { mark, extra, soft }, _, [left, top, wide, high]) => { // Tartan
    for (let x = left; x < left + wide; x += 0.27) p.flat(withAlpha(mark, 0.6), x, top, 0.12, high);
    for (let y = top; y < top + high; y += 0.24) p.flat(withAlpha(mark, 0.6), left, y, wide, 0.1);
    for (let x = left + 0.185; x < left + wide; x += 0.27) p.flat(extra, x, top, 0.022, high);
    for (let y = top + 0.165; y < top + high; y += 0.24) p.flat(soft, left, y, wide, 0.018);
  },
  (p, { mark, extra }, _, area) => { // Waves
    for (let k = 0; k * 0.125 < area[3]; k++) wavy(p, k % 3 === 1 ? extra : mark, k % 3 === 1 ? 0.045 : 0.026, area, area[1] + k * 0.125, 0.045);
  },
  (p, { mark, extra, soft }, _, area) => grid(area, 0.22, 0.17, (x, y, n, row) => { // Harlequin
    p.facet(row % 2 ? mark : extra, [x, y - 0.155], [x + 0.095, y], [x, y + 0.155], [x - 0.095, y]);
    if (n % 2 === 0) p.disc(soft, x, y, 0.018);
  }),
  (p, { mark, extra, base }, _, area) => grid(area, 0.2, 0.13, (x, y, n, row) => { // Scales
    p.disc(row % 3 ? mark : extra, x, y, 0.098, 0.12);
    p.disc(base, x, y - 0.024, 0.07, 0.088);
    p.disc(row % 3 ? extra : mark, x, y - 0.02, 0.022, 0.034);
  }),
  (p, { mark, extra, soft }, own, area) => grid(area, 0.36, 0.23, (x, y, n) => { // Curls of the sea
    const tone = [mark, extra, soft][n % 3];
    p.stroke(tone, 0.026, (c) => {
      for (let t = 0; t <= 22; t++) c.lineTo(...polar(0.012 + t * 0.0042, t * 0.5 + own * 6 + n, x, y));
    });
    p.disc(mark, x + 0.18, y, 0.02);
  }),
  (p, { mark, extra, soft }, _, area) => grid(area, 0.26, 0.17, (x, y, n) => { // Stars
    const r = n % 3 ? 0.044 : 0.075;
    p.facet([soft, mark, extra][n % 3], ...Array.from({ length: 10 }, (_, k) => polar(k % 2 ? r * 0.45 : r, k * 0.628 + n, x, y)));
  }),
];

// ── What they wear and carry ─────────

interface Mind {
  /** 0 to 2 open, 3 closed, 4 strict */
  eye: number;
  scarf: boolean;
  /** Cap, goggles, earmuffs, bow, or nothing */
  head: number;
  /** Something to carry, or −1 */
  gear: number;
}

function scarfOn(p: Pen, { scarf, stripe }: Cloth, band: readonly Dot[], knot: Dot, width: number) {
  const { look } = p;
  const rim = 0.02;
  // Ends fly behind
  for (const [k, [dy, long]] of [[0.06, 0.44], [-0.03, 0.56]].entries()) {
    const tail: Dot[] = [knot, [knot[0] - long * 0.35, knot[1] + dy - 0.03], [knot[0] - long * 0.7, knot[1] + dy + 0.05], [knot[0] - long, knot[1] + dy - 0.01]];
    p.limb(k ? scarf : deep(look, scarf, 0.18), tail, [width * 0.6, width * 0.8, width * 0.86, width], rim);
    for (const t of [0.6, 0.82]) p.line(stripe, 0.026, [knot[0] - long * t, knot[1] + dy + (t > 0.7 ? 0.02 : 0.045) - width * 0.72], [knot[0] - long * t - 0.01, knot[1] + dy + (t > 0.7 ? 0.02 : 0.045) + width * 0.72]);
    for (const s of [-0.6, 0, 0.6]) p.line(scarf, 0.022, [knot[0] - long - width * 0.8, knot[1] + dy + s * width], [knot[0] - long - width * 1.5, knot[1] + dy + s * width * 1.3]);
  }
  p.limb(scarf, band, band.map(() => width), rim);
  const spots = sampleLimb(band, [0], 3);
  for (let i = 1; i < spots.length - 1; i += 2) {
    const [a, b] = [spots[i - 1], spots[i + 1]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]) + Math.PI / 2;
    p.line(stripe, 0.028, polar(width * 0.8, turn, spots[i][0], spots[i][1]), polar(-width * 0.8, turn, spots[i][0], spots[i][1]));
  }
}
function eyeOf(p: Pen, x: number, y: number, r: number, eye: number, white: string) {
  const { ink, pale } = p.look;
  if (eye === 3) {
    p.arc(ink, 0.026, x, y - r * 0.2, r, 0.2, 2.9);
    return;
  }
  p.disc(white, x, y, r * 1.36);
  p.disc(ink, x + r * 0.12, y, r);
  p.disc(pale, x + r * 0.4, y - r * 0.38, r * 0.34);
  if (eye === 4) p.line(ink, 0.03, [x - r * 1.4, y - r * 1.9], [x + r * 1.1, y - r * 1.1]);
  if (eye === 2) for (const a of [-2.7, -2.2, -1.7]) p.line(ink, 0.016, polar(r * 1.36, a, x, y), polar(r * 2.1, a, x, y));
}
const goggles = (p: Pen, x: number, y: number, r: number, band: string, glass: string, back: Dot) => {
  p.line(band, 0.055, back, [x, y]);
  p.ball(band, x, y, r * 1.25, r * 1.15, 0, 0.018);
  p.disc(glass, x, y, r * 0.95, r * 0.84);
  p.line(p.look.pale, 0.02, [x - r * 0.4, y + r * 0.2], [x + r * 0.1, y - r * 0.5]);
};

/** Lies on y = 0 in the middle, looks to the right */
function fish(p: Pen, x: number, y: number, size: number, tone: string, stripe: string, turn: number) {
  p.at(x, y, size, (q) => {
    q.poly(tone, [[-0.62, 0], [-1.0, -0.3], [-0.92, 0], [-1.0, 0.3]]);
    q.form(tone, (c) => {
      c.moveTo(0.72, 0);
      c.quadraticCurveTo(0.1, -0.62, -0.72, 0);
      c.quadraticCurveTo(0.1, 0.62, 0.72, 0);
      c.closePath();
    });
    for (const dx of [-0.24, 0, 0.2]) q.arc(stripe, 0.07, dx - 0.2, 0, 0.26, -0.8, 0.8);
    q.disc(q.look.pale, 0.46, -0.06, 0.09);
    q.disc(q.look.ink, 0.48, -0.06, 0.05);
  }, turn, false, 0.09);
}
function ballOf(p: Pen, x: number, y: number, r: number, tones: readonly string[], turn: number) {
  p.at(x, y, r, (q) => {
    q.ball(q.look.pale, 0, 0, 1);
    for (let k = 0; k < 3; k++) {
      const a = turn + (k / 3) * TAU;
      q.form(tones[k % tones.length], (c) => {
        c.moveTo(0, 0);
        c.quadraticCurveTo(...polar(0.6, a - 0.35), ...polar(0.98, a));
        c.arc(0, 0, 0.98, a, a + 1.0);
        c.quadraticCurveTo(...polar(0.6, a + 0.75), 0, 0);
      }, 0);
    }
    q.disc(q.look.pale, 0, 0, 0.18);
  }, 0, false, 0.12);
}

function drawSeal(p: Pen, shape: (ctx: Ctx) => void, cloth: Cloth, fill: number, own: number, { eye, scarf, head, gear }: Mind) {
  const { look } = p;
  const { base, mark, soft } = cloth;
  const line = look.ink;
  p.form(base, shape, 0);
  p.clip(shape, () => {
    if (fill >= 0) FILLS[fill](p, cloth, own, [0.08, -1.0, 1.95, 1.2]);
    // Head, tail and belly stay plain
    p.blob(base, [[1.3, -0.98], [1.46, -0.66], [1.72, -0.46], [2.0, -0.36], [2.4, -0.6], [2.2, -1.1], [1.7, -1.3]], 0);
    p.blob(base, [[-0.4, -0.9], [0.1, -0.9], [0.32, -0.6], [0.2, -0.34], [0.12, -0.12], [-0.4, -0.2]], 0);
    if (fill < 0) p.blob(soft, [[0.5, 0.12], [0.9, -0.06], [1.4, -0.08], [1.62, -0.3], [1.86, -0.44], [2.1, -0.3], [1.8, 0.2]], 0);
    p.disc(soft, 2.03, -0.69, 0.16, 0.13);
    // Tail
    for (const [a, b] of [[[-0.2, -0.62], [0.08, -0.52]], [[-0.24, -0.46], [0.06, -0.42]]] as const) p.line(deep(look, base, 0.34), 0.022, a, b);
    // Flipper
    p.blob(base, [[1.06, 0.04], [1.08, -0.12], [1.22, -0.21], [1.38, -0.17], [1.46, -0.04], [1.36, 0.16], [1.1, 0.3], [0.9, 0.3]], 0);
    p.curve(line, 0.026, [[1.06, 0.03], [1.08, -0.11], [1.22, -0.2], [1.38, -0.16], [1.46, -0.03], [1.42, 0.06]]);
    for (const x of [1.04, 1.12]) p.line(line, 0.018, [x, 0.25], [x + 0.05, 0.14]);
    if (head === 0) { // Bathing cap
      p.blob(cloth.scarf, [[1.3, -1.2], [1.42, -0.84], [1.62, -0.88], [1.82, -0.95], [2.02, -1.06], [1.8, -1.3]], 0.024);
      for (const [x, y] of [[1.55, -0.96], [1.7, -0.99], [1.63, -1.04], [1.8, -1.03]]) p.disc(cloth.stripe, x, y, 0.026);
    }
    if (scarf) scarfOn(p, cloth, [[1.33, -0.86], [1.43, -0.62], [1.62, -0.44], [1.95, -0.36]], [1.44, -0.5], 0.066);
    if (gear === 1) p.stroke(cloth.stripe, 0.05, (c) => { // Medal
      c.moveTo(1.4, -0.7);
      c.quadraticCurveTo(1.52, -0.34, 1.86, -0.3);
    });
  });
  // Face
  p.disc(withAlpha(near(look, 355, 0.6), 0.7), 1.76, -0.7, 0.055, 0.042);
  p.ball(line, 2.125, -0.775, 0.044, 0.034, 0.3, 0);
  p.curve(line, 0.024, [[2.11, -0.735], [2.05, -0.66], [1.96, -0.665]]);
  for (const [x, y] of [[2.02, -0.735], [2.06, -0.71], [1.98, -0.71]]) p.disc(line, x, y, 0.009);
  if (p.pixel > 60) for (const [x, y] of [[1.92, -0.56], [1.87, -0.62]]) p.line(line, 0.01, [2.02, -0.7], [x, y]);
  if (head === 1) goggles(p, 1.87, -0.85, 0.082, cloth.scarf, light(look, near(look, 200, 0.74), 0.3), [1.42, -0.88]);
  else eyeOf(p, 1.87, -0.85, 0.05, eye, light(look, base, 0.62));
  if (head === 2) { // A monocle
    p.arc(cloth.stripe, 0.024, 1.87, -0.85, 0.088, 0, TAU);
    p.curve(cloth.stripe, 0.012, [[1.8, -0.8], [1.72, -0.6], [1.74, -0.46]]);
  }
  if (gear === 1) p.at(1.66, -0.28, 0.12, (q) => {
    q.poly(look.ink, Array.from({ length: 16 }, (_, k) => polar(k % 2 ? 0.86 : 1.08, k * 0.3927)));
    q.disc(cloth.stripe, 0, 0, 0.78);
    q.facet(mark, ...Array.from({ length: 10 }, (_, k) => polar(k % 2 ? 0.24 : 0.52, k * 0.628 - 1.57)));
  });
}

function drawPenguin(p: Pen, shape: (ctx: Ctx) => void, cloth: Cloth, fill: number, own: number, { eye, scarf, head, gear }: Mind, bill: string, jersey: boolean) {
  const { look } = p;
  const { base, mark, soft } = cloth;
  const { ink } = look;
  const white = look.night ? light(look, base, 0.86) : light(look, base, 0.92);
  p.form(base, shape, 0);
  p.clip(shape, () => {
    const belly = (): Dot[] => [[2.36, 0.06], [2.16, 0.12], [1.92, 0.2], [1.62, 0.36], [1.2, 0.5], [0.8, 0.5], [0.5, 0.46], [0.3, 0.6], [0.8, 1.2], [1.6, 1.1], [2.3, 0.5]];
    if (!jersey && fill >= 0) FILLS[fill](p, cloth, own, [0.28, -0.1, 1.6, 0.7]);
    p.blob(white, belly(), 0);
    if (jersey) {
      // Woollen things reach from the neck to the feet
      p.clip((c) => {
        c.moveTo(1.7, -0.3);
        c.quadraticCurveTo(1.72, 0.1, 2.06, 0.42);
        c.lineTo(1.6, 1.2);
        c.lineTo(0.5, 1.2);
        c.quadraticCurveTo(0.66, 0.4, 0.5, -0.3);
        c.closePath();
      }, () => {
        p.flat(cloth.soft, -0.4, -0.5, 3, 1.8);
        FILLS[fill](p, { ...cloth, base: cloth.soft, soft: base }, own, [0.44, -0.16, 1.6, 1.16]);
      });
      p.limb(mark, [[0.5, -0.12], [0.6, 0.24], [0.6, 0.6], [0.52, 0.96]], [0.045, 0.045, 0.045, 0.045], 0.018);
    } else if (fill < 0) for (const [x, y] of [[1.1, 0.72], [1.3, 0.66], [1.5, 0.56], [0.9, 0.7], [1.2, 0.8], [1.68, 0.44]]) p.arc(mark, 0.018, x, y, 0.045, 0.3, 2.8);
    // Tail, feet, crown
    p.blob(base, [[0.1, -0.1], [0.44, -0.1], [0.44, 0.16], [0.3, 0.24], [0.08, 0.2]], 0);
    p.blob(base, [[1.72, -0.18], [1.9, -0.6], [2.3, -0.6], [2.6, -0.2], [2.36, 0.06], [2.12, 0.1], [1.9, 0.12]], 0);
    for (const [y, dy, tone] of [[0.36, 0, deep(look, bill, 0.16)], [0.5, 0.04, bill]] as const) {
      p.blob(tone, [[-0.12, y - 0.13], [0.12, y - 0.13 + dy], [0.32, y - 0.06], [0.42, y + 0.04], [0.3, y + 0.11], [0.04, y + 0.13]], 0.022);
      for (const by of [0, 0.09]) p.line(deep(look, tone, 0.4), 0.016, [-0.04, y - 0.06 + by], [0.17, y - 0.03 + by * 0.6]);
    }
    // White cheek
    p.blob(white, [[2.12, -0.32], [2.3, -0.24], [2.36, -0.06], [2.3, 0.16], [2.1, 0.24], [1.98, 0.08], [2.0, -0.18]], 0);
    if (!scarf && !jersey) p.blob(near(look, 46, 0.72), [[2.0, 0.02], [2.12, 0.14], [2.24, 0.2], [2.1, 0.34], [1.92, 0.22]], 0);
    if (head === 0) { // Woolly cap
      p.blob(cloth.scarf, [[1.8, -0.24], [1.98, -0.28], [2.2, -0.25], [2.42, -0.2], [2.4, -0.6], [1.8, -0.6]], 0.024);
      p.limb(cloth.stripe, [[1.82, -0.2], [2.08, -0.27], [2.4, -0.2]], [0.042, 0.042, 0.042], 0.018);
    }
    if (scarf) scarfOn(p, cloth, [[1.7, -0.14], [1.82, 0.12], [2.0, 0.27], [2.22, 0.36]], [1.82, 0.16], 0.064);
  });
  // Beak
  p.form(bill, (c) => {
    c.moveTo(2.36, -0.17);
    c.quadraticCurveTo(2.5, -0.13, 2.61, -0.042);
    c.quadraticCurveTo(2.48, 0.0, 2.35, 0.03);
    c.closePath();
  }, 0.02);
  p.curve(ink, 0.02, [[2.6, -0.045], [2.46, -0.06], [2.34, -0.05], [2.29, -0.08]]);
  if (head === 1) goggles(p, 2.2, -0.15, 0.08, cloth.scarf, light(look, near(look, 200, 0.74), 0.3), [1.84, -0.2]);
  else eyeOf(p, 2.2, -0.14, 0.046, eye, white);
  // Wing
  const wing: Dot[] = [[1.66, 0.14], [1.46, 0.1], [1.2, 0.3], [0.86, 0.38], [0.76, 0.46], [1.0, 0.54], [1.36, 0.5], [1.62, 0.34]];
  const carries = gear === 1;
  if (carries) { // On the way to the office
    p.arc(ink, 0.03, 1.02, 0.45, 0.075, Math.PI, TAU);
    p.box(near(look, 24, 0.44), 0.76, 0.46, 0.52, 0.32, 0.045, 0.026);
    p.line(deep(look, near(look, 24, 0.44), 0.4), 0.02, [0.77, 0.58], [1.27, 0.58]);
    for (const x of [0.88, 1.13]) p.flat(near(look, 44, 0.74), x, 0.55, 0.045, 0.065, 0.01);
  }
  p.blob(jersey ? mark : base, wing, 0.026);
  if (p.pixel > 45) for (const [x, y] of [[0.95, 0.44], [1.1, 0.42], [1.25, 0.37]]) p.curve(jersey ? soft : light(look, base, 0.36), 0.018, [[x, y - 0.02], [x - 0.06, y + 0.02], [x, y + 0.05]]);
  if (head === 3) for (const s of [-1, 1]) p.poly(cloth.scarf, [[2.13, 0.3], [2.13 + s * 0.14, 0.2], [2.13 + s * 0.14, 0.4]], 0.02);
}

// scheme-mode: semantic — dark ends dress the penguins, foregrounds the seals
export const sealAndPenguinTiles: PatternGenerator = {
  name: 'seal-and-penguin-tiles',
  displayName: 'Seal and Penguin Tiles',
  description:
    'Seals and penguins fit together without a gap: the back of every seal is the belly of a penguin. All slide the same way, in ringed fur, jerseys and scarves, some with a fish in the beak, a ball on the nose or a briefcase.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const patternPlay = getParam(options, paramDefs, 'patternPlay');
    const outfits = getParam(options, paramDefs, 'outfits');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.27, 62) * tileSize;
    const [slideX, slideY, firstTone, firstFill, firstMind, lean] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    // Downhill
    const turn = 0.1 + lean * 0.06;
    ctx.rotate(turn);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.03);
    const base = brights[0];
    const hued = (hue: number, level: number) => (single ? toned(look, base, level) : near(look, hue, level));
    const steps = unit > 110 ? 9 : unit > 60 ? 6 : 4;
    const { seal, penguin } = outlines(steps);
    const [sealShape, penguinShape] = [traceOf(seal), traceOf(penguin)];
    const bill = hued(40, single ? 0.62 : 0.76);

    const count = brights.length;
    const strong = (n: number, level: number) => (single ? toned(look, base, level) : toned(look, brights[wrap(n, count)], level));
    const sealCloth = (n: number, k: number): Cloth => {
      const tone = single ? toned(look, base, [0.74, 0.86, 0.64][wrap(n, 3)]) : strong(n, [0.7, 0.78, 0.66][wrap(n, 3)]);
      const extra = strong(n + 2, single ? 0.5 : 0.58);
      return {
        base: tone,
        mark: deep(look, tone, 0.36),
        extra: distinct(tone, [extra, strong(n + 3, 0.5), light(look, tone, 0.6)], 70),
        soft: light(look, tone, 0.66),
        scarf: distinct(tone, [strong(n + 1 + k, 0.5), strong(n + 3, 0.46), deep(look, tone, 0.5)], 90),
        stripe: distinct(strong(n + 1 + k, 0.5), [pale, hued(46, 0.78)], 60),
      };
    };
    const penguinCloth = (n: number, k: number): Cloth => {
      const tone = single ? toned(look, base, [0.14, 0.26, 0.2][wrap(n, 3)]) : lerpColor(ink, strong(n, 0.34), night ? 0.66 : 0.5);
      const extra = strong(n + 1, 0.62);
      return {
        base: tone,
        mark: strong(n + 2, single ? 0.44 : 0.5),
        extra,
        soft: light(look, strong(n + 1, 0.76), 0.5),
        scarf: strong(n + 1 + k, single ? 0.62 : 0.56),
        stripe: distinct(strong(n + 1 + k, 0.56), [pale, hued(46, 0.8)], 60),
      };
    };

    // The part of the plane that shows, in the turned frame
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    const [spanX, spanY] = [halfX * cos + halfY * sin, halfX * sin + halfY * cos];
    const [x0, y0] = [-1.0 - slideX * ALONG, -0.2 - slideY * DOWN];
    const tiles: { x: number; y: number; column: number; row: number }[] = [];
    for (let row = Math.floor((-spanY - y0 - 1) / DOWN); y0 + row * DOWN - 1.1 < spanY; row++) for (let column = Math.floor((-spanX - x0 - row * ASIDE - 2.7) / ALONG); x0 + column * ALONG + row * ASIDE - 0.3 < spanX; column++) {
      const [x, y] = [x0 + column * ALONG + row * ASIDE, y0 + row * DOWN];
      // Middle of the pair, back in the picture
      const [mx, my] = [(x + 1.1) * cos - (y - 0.05) * sin, (x + 1.1) * sin + (y - 0.05) * cos];
      if (Math.abs(mx) < halfX + 1.75 && Math.abs(my) < halfY + 1.3) tiles.push({ x, y, column, row });
    }
    const mindOf = (own: readonly number[], n: number): Mind => ({
      eye: wrap(n, 5),
      scarf: own[1] < outfits * 0.72 && wrap(n, 5) !== 2,
      head: own[2] < outfits * 0.7 ? wrap(n + Math.floor(firstMind * 4), 4) : -1,
      gear: own[3] < outfits * 0.85 ? wrap(n * 2 + Math.floor(firstMind * 9), 3) : -1,
    });
    const about = ({ column, row }: { column: number; row: number }) => {
      const own = rolls(placeAt(0, row, column), 10);
      const sealN = column * 2 + row * 3 + Math.floor(firstTone * 12);
      const penguinN = column + row * 3 + Math.floor(firstTone * 7) + 1;
      return {
        own,
        sealN,
        penguinN,
        sealFill: own[0] < patternPlay ? wrap(column * 3 + row * 4 + Math.floor(firstFill * 10), FILLS.length) : -1,
        penguinFill: own[5] < patternPlay ? wrap(column * 3 + row * 7 + 4 + Math.floor(firstFill * 10), FILLS.length) : -1,
        sealMind: mindOf(own, sealN),
        penguinMind: mindOf([own[5], own[6], own[7], own[8]], penguinN),
        colors: [sealCloth(sealN, wrap(row, 2)), penguinCloth(penguinN, wrap(column, 2))] as const,
      };
    };
    const known = tiles.map((tile) => ({ ...tile, ...about(tile) }));
    for (const { x, y, own, sealFill, penguinFill, sealMind, penguinMind, colors } of known) {
      pen.at(x, y, 1, (p) => {
        drawSeal(p, sealShape, colors[0], sealFill, own[4], sealMind);
        drawPenguin(p, penguinShape, colors[1], penguinFill, own[9], penguinMind, bill, penguinFill > 0 && penguinFill < 8 && penguinFill % 2 === 1);
      });
    }
    // One bold line round everybody
    ctx.strokeStyle = night ? deep(look, ink, 0.2) : ink;
    ctx.lineWidth = Math.max(0.046, 1.6 / unit);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const { x, y } of known) for (const list of [seal, penguin]) {
      list.forEach(([px, py], i) => (i ? ctx.lineTo(x + px, y + py) : ctx.moveTo(x + px, y + py)));
      ctx.closePath();
    }
    ctx.stroke();
    // Things that reach over the line
    for (const { x, y, sealN, penguinN, sealMind, penguinMind, colors } of known) {
      pen.at(x, y, 1, (p) => {
        if (sealMind.gear === 0) ballOf(p, 2.24, -0.98, 0.17, [strong(sealN + 1, 0.56), strong(sealN + 2, 0.6), hued(46, 0.76)], sealN);
        if (sealMind.gear === 2) fish(p, 2.1, -0.63, 0.17, strong(sealN + 3, 0.66), pale, 0.9);
        if (penguinMind.gear === 0) fish(p, 2.56, 0.02, 0.21, strong(penguinN + 3, 0.68), pale, 1.2);
        if (penguinMind.head === 0) p.ball(colors[1].stripe, 2.08, -0.45, 0.065, 0.06, 0, 0.026);
        if (penguinMind.head === 2) { // Earmuffs
          p.stroke(colors[1].scarf, 0.045, (c) => c.arc(2.1, -0.2, 0.245, -2.75, -1.0));
          p.ball(colors[1].scarf, 1.97, -0.14, 0.085, 0.1, 0, 0.026);
        }
      });
    }
    ctx.restore();
  },
};
