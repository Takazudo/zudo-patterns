import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'blotSize', label: 'Blot Size', min: 0.8, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spread', label: 'Spread', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'additions', label: 'Pen Additions', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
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

// ── Small helpers ─────────

const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));

// ── Wet ink: lobes and necks that run into each other, folded at x = 0 ─────────

/** x, y, half width, half height, turn */
type Lobe = readonly [number, number, number, number?, number?];

type Neck = readonly [points: readonly Dot[], widths: readonly number[]];

interface Blot {
  lobes: readonly Lobe[];
  necks?: readonly Neck[];
  /** Where the paper stays free */
  gaps?: readonly Lobe[];
}

const REACH = 1.17;
const CELLS = 78;
const GRID = (REACH * 2) / CELLS;

/** Distance to the edge of the ink, negative inside, for one half of the sheet */
function wetness({ lobes, necks = [], gaps = [] }: Blot, phase: number) {
  const soft = 0.055;
  const join = (a: number, b: number) => {
    const h = Math.max(soft - Math.abs(a - b), 0) / soft;
    return Math.min(a, b) - (h * h * soft) / 4;
  };
  const oval = (x: number, y: number, [cx, cy, rx, ry = rx, turn = 0]: Lobe) => {
    const [dx, dy] = [x - cx, y - cy];
    const [u, v] = [dx * Math.cos(turn) + dy * Math.sin(turn), dy * Math.cos(turn) - dx * Math.sin(turn)];
    const [far, q] = [Math.hypot(u, v), Math.hypot(u / rx, v / ry)];
    return q < 0.02 ? -Math.min(rx, ry) : far - far / q;
  };
  return (x: number, y: number) => {
    let d = 9;
    for (const lobe of lobes) d = join(d, oval(x, y, lobe));
    for (const [points, widths] of necks) for (let i = 0; i < points.length - 1; i++) {
      const [[ax, ay], [bx, by]] = [points[i], points[i + 1]];
      const [vx, vy] = [bx - ax, by - ay];
      const t = clamp(((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy), 0, 1);
      d = join(d, Math.hypot(x - ax - vx * t, y - ay - vy * t) - mix(widths[i], widths[i + 1], t));
    }
    for (const gap of gaps) d = -join(-d, oval(x, y, gap));
    return d + 0.009 * Math.sin(x * 17 + phase + Math.sin(y * 11 + phase * 2) * 1.4) + 0.007 * Math.sin(y * 23 - phase * 1.7 + x * 8);
  };
}

/** Closed outlines where the wetness passes a level */
function shoreline(field: readonly Float32Array[], level: number): Dot[][] {
  const next = new Map<number, number>();
  const spot = new Map<number, Dot>();
  const wide = CELLS + 1;
  const cross = (i: number, j: number, down: number): number => {
    const key = (j * wide + i) * 2 + down;
    if (!spot.has(key)) {
      const [a, b] = [field[j][i] - level, field[j + down][i + 1 - down] - level];
      const t = a / (a - b);
      spot.set(key, [(i + (down ? 0 : t)) * GRID - REACH, (j + (down ? t : 0)) * GRID - REACH]);
    }
    return key;
  };
  for (let j = 0; j < CELLS; j++) for (let i = 0; i < CELLS; i++) {
    const wet = [field[j][i], field[j][i + 1], field[j + 1][i + 1], field[j + 1][i]].map((value) => value < level);
    if (wet.every((value) => value === wet[0])) continue;
    const sides = [() => cross(i, j, 0), () => cross(i + 1, j, 1), () => cross(i, j + 1, 0), () => cross(i, j, 1)];
    // Walk round the cell: from where the ink is left to where it is entered again
    for (let k = 0; k < 4; k++) {
      if (!wet[k] || wet[(k + 1) % 4]) continue;
      let e = (k + 3) % 4;
      while (wet[e]) e = (e + 3) % 4;
      next.set(sides[k](), sides[e]());
    }
  }
  const loops: Dot[][] = [];
  while (next.size > 0) {
    let [key] = next.keys();
    const loop: Dot[] = [];
    while (next.has(key)) {
      loop.push(spot.get(key)!);
      const following = next.get(key)!;
      next.delete(key);
      key = following;
    }
    if (loop.length > 5) loops.push(loop);
  }
  return loops;
}

interface Stain {
  rings: Dot[][][];
  /** Places on the outer edge, for splashes */
  edge: Dot[];
  /** Distance to the ink on the right half */
  wet: (x: number, y: number) => number;
}

function soak(blot: Blot, phase: number, spread: number): Stain {
  const wet = wetness(blot, phase);
  const field = Array.from({ length: CELLS + 1 }, (_, j) => {
    const line = new Float32Array(CELLS + 1);
    for (let i = 0; i <= CELLS / 2; i++) line[i] = line[CELLS - i] = Math.min(i, j, CELLS - j) === 0 ? 1 : wet(REACH - i * GRID, j * GRID - REACH);
    return line;
  });
  const level = (spread - 0.4) * 0.05;
  const rings = [0.022, 0, -0.022, -0.085].map((step) => shoreline(field, level + step));
  return { rings, edge: rings[1].reduce((most, loop) => (loop.length > most.length ? loop : most), rings[1][0]), wet: (x, y) => wet(x, y) - level };
}

// ── Pen and gouache ─────────

interface Studio {
  look: Look;
  /** Colour of the pen, of the paper and of the ink under the drawing */
  nib: string;
  paper: string;
  ink: string;
  accent: string;
  second: string;
  /** White of an eye */
  white: string;
}

type Sketch = (pen: Pen, studio: Studio) => void;
const NIB = 0.022;

/** Two dots of paper left free, with pupils that look somewhere */
function eyes(pen: Pen, { nib, white, look }: Studio, x: number, y: number, r: number, [gx, gy]: Dot = [0, 0.2]) {
  for (const s of [-1, 1]) {
    pen.disc(white, s * x, y, r);
    pen.disc(look.night ? look.bg : nib, s * x + gx * r, y + gy * r, r * 0.55);
    pen.disc(white, s * x + gx * r - r * 0.18, y + gy * r - r * 0.2, r * 0.16);
  }
}

/** Closed eyes */
function lids(pen: Pen, { paper }: Studio, x: number, y: number, r: number) {
  for (const s of [-1, 1]) {
    pen.arc(paper, 0.03, s * x, y, r, 0.15, Math.PI - 0.15);
    for (const a of [0.7, 1.57, 2.44]) pen.line(paper, 0.018, polar(r, a, s * x, y), polar(r * 1.5, a, s * x, y));
  }
}

function smileOn(pen: Pen, { paper }: Studio, x: number, y: number, r: number) {
  pen.arc(paper, 0.028, x, y - r * 0.6, r, 0.5, Math.PI - 0.5);
}

function spectacles(pen: Pen, { nib, white, look }: Studio, x: number, y: number, r: number) {
  for (const s of [-1, 1]) {
    pen.disc(white, s * x, y, r);
    pen.arc(nib, 0.034, s * x, y, r, 0, TAU);
    pen.disc(look.night ? look.bg : nib, s * x + r * 0.1, y + r * 0.15, r * 0.4);
    pen.line(nib, 0.03, [s * (x + r), y - 0.02], [s * (x + r * 1.7), y - r * 0.5]);
  }
  pen.arc(nib, 0.034, 0, y + 0.02, Math.max(0.03, x - r) * 1.15, Math.PI + 0.4, TAU - 0.4);
}

/** A thing in outline: paper inside, pen line round it */
function sketch(pen: Pen, { nib, paper }: Studio, trace: (ctx: Ctx) => void, color = paper) {
  pen.form(color, trace, 0);
  pen.stroke(nib, NIB, trace);
}

const cornered = (points: readonly Dot[]) => (ctx: Ctx) => {
  for (const point of points) ctx.lineTo(...point);
  ctx.closePath();
};

function crownOf(pen: Pen, studio: Studio, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    sketch(p, studio, cornered([[-0.5, 0], [-0.62, -0.62], [-0.28, -0.3], [0, -0.78], [0.28, -0.3], [0.62, -0.62], [0.5, 0]]), studio.accent);
    for (const [cx, cy] of [[-0.62, -0.66], [0, -0.82], [0.62, -0.66]]) sketch(p, studio, (c) => c.ellipse(cx, cy, 0.09, 0.09, 0, 0, TAU));
    p.line(studio.nib, NIB, [-0.5, -0.14], [0.5, -0.14]);
  });
}

function teapot(pen: Pen, studio: Studio, x: number, y: number, size: number, turn = 0) {
  pen.at(x, y, size, (p) => {
    p.stroke(studio.nib, 0.15, (c) => c.arc(-0.52, -0.02, 0.26, 1.2, 5.1));
    p.stroke(studio.paper, 0.08, (c) => c.arc(-0.52, -0.02, 0.26, 1.2, 5.1));
    sketch(p, studio, (c) => traceSmooth(c, [[0.4, 0.14], [0.66, 0.02], [0.78, -0.3], [0.94, -0.34], [0.84, -0.04], [0.56, 0.3]]), studio.second);
    sketch(p, studio, (c) => c.ellipse(0, 0.04, 0.54, 0.42, 0, 0, TAU), studio.second);
    sketch(p, studio, (c) => c.ellipse(0, -0.34, 0.27, 0.09, 0, 0, TAU));
    sketch(p, studio, (c) => c.ellipse(0, -0.48, 0.07, 0.07, 0, 0, TAU));
    for (const k of [-1, 0, 1]) p.disc(studio.paper, k * 0.26, 0.06, 0.07);
    p.stroke(studio.nib, NIB * 2, (c) => {
      c.moveTo(-0.44, 0.22);
      c.quadraticCurveTo(0, 0.42, 0.44, 0.22);
    });
  }, turn);
  if (size > 0.2) for (const k of [0, 1]) pen.curve(studio.nib, 0.016, Array.from({ length: 5 }, (_, i): Dot => [x + Math.cos(turn) * size * (0.9 + k * 0.16) + Math.sin(i * 1.6 + k) * 0.022, y + Math.sin(turn) * size * 0.9 - size * 0.5 - i * 0.045]));
}

function cup(pen: Pen, studio: Studio, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    p.arc(studio.nib, 0.07, 0.4, -0.02, 0.16, -1.4, 1.6);
    sketch(p, studio, (c) => {
      c.moveTo(-0.4, -0.3);
      c.bezierCurveTo(-0.36, 0.3, 0.36, 0.3, 0.4, -0.3);
      c.closePath();
    }, studio.accent);
    sketch(p, studio, (c) => c.ellipse(0, 0.24, 0.5, 0.07, 0, 0, TAU));
  });
}

function plantPot(pen: Pen, studio: Studio, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    for (const s of [-1, 1]) {
      p.curve(studio.nib, 0.05, [[0, 0], [s * 0.1, -0.4], [s * 0.3, -0.62 - s * 0.14]]);
      for (let i = 0; i < 5; i++) sketch(p, studio, (c) => c.ellipse(...polar(0.13, i * 1.257, s * 0.3, -0.66 - s * 0.14), 0.09, 0.09, 0, 0, TAU));
      sketch(p, studio, (c) => c.ellipse(s * 0.3, -0.66 - s * 0.14, 0.07, 0.07, 0, 0, TAU), studio.accent);
    }
    sketch(p, studio, cornered([[-0.3, 0], [0.3, 0], [0.22, 0.44], [-0.22, 0.44]]), studio.second);
    sketch(p, studio, cornered([[-0.36, -0.1], [0.36, -0.1], [0.36, 0.04], [-0.36, 0.04]]), studio.second);
  });
}

function topHat(pen: Pen, studio: Studio, x: number, y: number, size: number, turn = 0) {
  pen.at(x, y, size, (p) => {
    sketch(p, studio, cornered([[-0.34, 0], [-0.4, -0.7], [0.4, -0.7], [0.34, 0]]));
    p.facet(studio.accent, [-0.35, -0.03], [-0.365, -0.22], [0.365, -0.22], [0.35, -0.03]);
    sketch(p, studio, (c) => c.ellipse(0, 0, 0.62, 0.1, 0, 0, TAU));
    for (const k of [0, 1, 2]) p.line(studio.nib, NIB * 1.6, [-0.28 + k * 0.09, -0.64], [-0.26 + k * 0.09, -0.3]);
  }, turn);
}

function bowTie(pen: Pen, studio: Studio, x: number, y: number, size: number, turn = 0) {
  pen.at(x, y, size, (p) => {
    for (const s of [-1, 1]) sketch(p, studio, cornered([[0, 0], [s * 0.6, -0.36], [s * 0.68, 0], [s * 0.6, 0.36]]), studio.accent);
    sketch(p, studio, (c) => c.ellipse(0, 0, 0.16, 0.18, 0, 0, TAU));
  }, turn);
}

/** Musical notes, or drops, or hearts: something in the air */
function notes(pen: Pen, { nib }: Studio, spots: readonly Dot[]) {
  spots.forEach(([x, y], i) => {
    pen.disc(nib, x, y, 0.034, 0.026, -0.4);
    pen.line(nib, 0.017, [x + 0.028, y - 0.01], [x + 0.034, y - 0.15]);
    if (i % 2) pen.curve(nib, 0.017, [[x + 0.034, y - 0.15], [x + 0.08, y - 0.11], [x + 0.07, y - 0.06]]);
    else {
      pen.line(nib, 0.03, [x + 0.034, y - 0.15], [x + 0.13, y - 0.17]);
      pen.line(nib, 0.017, [x + 0.13, y - 0.17], [x + 0.124, y - 0.03]);
      pen.disc(nib, x + 0.098, y - 0.022, 0.034, 0.026, -0.4);
    }
  });
}

/** A thin leg with a striped stocking and a buckled shoe */
function legWithShoe(pen: Pen, studio: Studio, from: Dot, knee: Dot, foot: Dot, s: number) {
  pen.curve(studio.nib, 0.024, [from, knee, foot]);
  for (const t of [0.4, 0.55, 0.7, 0.85]) {
    const [x, y] = between(knee, foot, t);
    pen.line(studio.nib, 0.018, [x - 0.026, y], [x + 0.026, y]);
  }
  sketch(pen, studio, (c) => traceSmooth(c, [[foot[0] - s * 0.05, foot[1] - 0.05], [foot[0] + s * 0.04, foot[1] - 0.04], [foot[0] + s * 0.16, foot[1] + 0.0], [foot[0] + s * 0.17, foot[1] + 0.05], [foot[0] - s * 0.05, foot[1] + 0.05]]), studio.accent);
}

// ── The creatures. The first list is what the ink did, the second what the pen did. ─────────

interface Creature {
  blot: Blot;
  /** Always there: the face */
  face: Sketch;
  extras: readonly Sketch[];
}

const CREATURES: readonly Creature[] = [
  { // Two bears dance, paw to paw
    blot: {
      lobes: [[0.52, -0.52, 0.23, 0.21], [0.35, -0.74, 0.085], [0.72, -0.73, 0.085], [0.32, -0.45, 0.1, 0.085], [0.58, 0.1, 0.32, 0.4, -0.1], [0.98, -0.4, 0.085], [0.26, 0.86, 0.13, 0.07], [1.0, 0.6, 0.08, 0.13, 0.5]],
      necks: [[[[0.42, -0.1], [0.2, 0.0], [0, -0.2]], [0.1, 0.085, 0.09]], [[[0.76, -0.1], [0.94, -0.14], [0.98, -0.38]], [0.11, 0.09, 0.075]], [[[0.46, 0.4], [0.38, 0.64], [0.34, 0.82]], [0.16, 0.13, 0.1]], [[[0.74, 0.38], [0.88, 0.54], [0.98, 0.56]], [0.15, 0.12, 0.09]]],
    },
    face: (pen, studio) => {
      for (const s of [-1, 1]) {
        pen.arc(studio.paper, 0.03, s * 0.44, -0.55, 0.045, 0.2, Math.PI - 0.2);
        pen.disc(studio.paper, s * 0.245, -0.49, 0.036, 0.026);
        pen.arc(studio.paper, 0.022, s * 0.32, -0.44, 0.06, s > 0 ? 1.4 : 0.4, s > 0 ? 2.7 : 1.7);
        for (const x of [0.37, 0.71]) pen.disc(lerpColor(studio.ink, studio.paper, 0.5), s * x, -0.745, 0.036);
        pen.disc(lerpColor(studio.ink, studio.paper, 0.28), s * 0.54, 0.12, 0.17, 0.22, -s * 0.1);
      }
    },
    extras: [
      (pen, studio) => topHat(pen, studio, -0.54, -0.72, 0.26, -0.12),
      (pen, studio) => bowTie(pen, studio, 0.54, -0.76, 0.2, 0.1),
      (pen, studio) => {
        for (const s of [-1, 1]) for (let i = 0; i < 6; i++) sketch(pen, studio, (c) => c.ellipse(s * (0.33 + i * 0.085), 0.42 - i * 0.02 + (i % 2) * 0.02, 0.052, 0.085, 0, 0, TAU), i % 2 ? studio.paper : studio.accent);
      },
      (pen, studio) => notes(pen, studio, [[-0.12, -0.72], [0.08, -0.9], [-0.98, 0.2], [0.02, 0.44]]),
    ],
  },
  { // A moth with a crown
    blot: {
      lobes: [[0.5, -0.32, 0.48, 0.34, -0.45], [0.42, 0.34, 0.3, 0.36, -0.3], [0, 0.08, 0.13, 0.5], [0, -0.44, 0.17, 0.15], [0.5, 0.74, 0.07, 0.14, -0.3]],
      necks: [[[[0.08, -0.54], [0.2, -0.76], [0.42, -0.86]], [0.03, 0.022, 0.045]]],
      gaps: [[0.58, -0.36, 0.13, 0.11, -0.4], [0.44, 0.36, 0.08, 0.11, -0.3]],
    },
    face: (pen, studio) => {
      eyes(pen, studio, 0.075, -0.47, 0.05, [0, 0.1]);
      smileOn(pen, studio, 0, -0.35, 0.05);
      for (const s of [-1, 1]) {
        pen.disc(studio.ink, s * 0.58, -0.36, 0.05);
        for (const y of [0.02, 0.16, 0.3, 0.44]) pen.arc(studio.paper, 0.022, 0, y - 0.1, 0.13, 0.9, Math.PI - 0.9);
      }
    },
    extras: [
      (pen, studio) => crownOf(pen, studio, 0, -0.58, 0.28),
      (pen, studio) => {
        for (const s of [-1, 1]) for (let i = 0; i < 5; i++) pen.curve(studio.paper, 0.02, [[s * (0.22 + i * 0.03), -0.3 + i * 0.06], [s * (0.5 + i * 0.03), -0.14 + i * 0.02], [s * (0.8 - i * 0.02), -0.18 + i * 0.05]]);
      },
      (pen, studio) => cup(pen, studio, 0.0, 0.88, 0.3),
      (pen, studio) => {
        for (const s of [-1, 1]) legWithShoe(pen, studio, [s * 0.08, 0.5], [s * 0.2, 0.7], [s * 0.16, 0.94], s);
      },
    ],
  },
  { // A very old frog
    blot: {
      lobes: [[0, 0.24, 0.52, 0.46], [0, -0.2, 0.5, 0.27], [0.3, -0.47, 0.15], [0.74, 0.34, 0.2, 0.27, 0.5], [0.96, 0.78, 0.13, 0.045], [0.42, 0.86, 0.05], [0.28, 0.88, 0.05], [0.54, 0.82, 0.05]],
      necks: [[[[0.72, 0.5], [0.74, 0.68], [0.96, 0.78]], [0.1, 0.06, 0.05]], [[[0.36, 0.3], [0.52, 0.56], [0.42, 0.8]], [0.12, 0.08, 0.06]]],
    },
    face: (pen, studio) => {
      spectacles(pen, studio, 0.3, -0.46, 0.13);
      pen.curve(studio.paper, 0.03, [[-0.36, -0.16], [-0.2, -0.08], [0, -0.06], [0.2, -0.08], [0.36, -0.16]]);
      for (const s of [-1, 1]) for (const k of [0, 1]) pen.arc(studio.paper, 0.018, s * 0.4, -0.16, 0.06 + k * 0.05, s > 0 ? -0.7 : Math.PI - 0.7, s > 0 ? 0.7 : Math.PI + 0.7);
    },
    extras: [
      (pen, studio) => {
        for (let i = -4; i < 5; i++) pen.curve(studio.paper, 0.024, [[i * 0.055, 0.0], [i * 0.062 + 0.02, 0.18], [i * 0.045 - 0.01, 0.42 - Math.abs(i) * 0.035]]);
      },
      (pen, studio) => {
        pen.curve(studio.nib, 0.05, [[0.66, 0.94], [0.66, 0.1], [0.68, -0.06], [0.8, -0.1], [0.86, 0.0]]);
        pen.curve(studio.accent, 0.022, [[0.66, 0.92], [0.66, 0.1], [0.68, -0.06], [0.8, -0.1], [0.86, 0.0]]);
      },
      (pen, studio) => {
        for (const s of [-1, 1]) pen.curve(studio.nib, 0.03, [[s * 0.18, -0.64], [s * 0.28, -0.7], [s * 0.42, -0.62]]);
        for (const x of [-0.06, 0, 0.06]) pen.curve(studio.nib, 0.018, [[x, -0.44], [x * 1.5, -0.56], [x * 3 + 0.02, -0.6]]);
      },
      (pen, studio) => { // His snail
        pen.curve(studio.nib, 0.03, [[-0.88, -0.02], [-0.96, -0.02], [-1.0, -0.12]]);
        sketch(pen, studio, (c) => traceSmooth(c, [[-0.98, -0.12], [-0.92, -0.06], [-0.62, -0.05], [-0.56, 0.02], [-0.96, 0.02]]), studio.second);
        sketch(pen, studio, (c) => c.ellipse(-0.76, -0.14, 0.14, 0.13, 0, 0, TAU), studio.accent);
        pen.curve(studio.nib, 0.02, [[-0.76, -0.12], [-0.72, -0.16], [-0.78, -0.2], [-0.84, -0.14], [-0.78, -0.06], [-0.67, -0.1]]);
      },
    ],
  },
  { // Twins who whisper
    blot: {
      lobes: [[0.48, -0.4, 0.3, 0.32], [0.17, -0.36, 0.06, 0.05], [0.64, -0.8, 0.16, 0.14], [0.21, -0.22, 0.07, 0.035], [0.3, -0.1, 0.12, 0.09], [0.62, 0.66, 0.44, 0.36], [0.12, 0.02, 0.07, 0.09]],
      necks: [[[[0.52, -0.1], [0.56, 0.4]], [0.12, 0.2]], [[[0.5, 0.36], [0.22, 0.34], [0.12, 0.06]], [0.11, 0.07, 0.05]]],
    },
    face: (pen, studio) => {
      for (const s of [-1, 1]) {
        pen.arc(studio.paper, 0.03, s * 0.34, -0.42, 0.055, 0.2, Math.PI - 0.2);
        pen.curve(studio.paper, 0.024, [[s * 0.27, -0.56], [s * 0.35, -0.6], [s * 0.43, -0.56]]);
        pen.disc(lerpColor(studio.ink, studio.accent, 0.6), s * 0.44, -0.28, 0.06, 0.045);
        pen.arc(studio.paper, 0.02, s * 0.62, -0.36, 0.05, -1.6, 1.6);
      }
    },
    extras: [
      (pen, studio) => {
        for (const s of [-1, 1]) for (let i = 0; i < 3; i++) sketch(pen, studio, (c) => c.ellipse(s * 0.6, 0.48 + i * 0.16, 0.036, 0.036, 0, 0, TAU));
        for (const s of [-1, 1]) for (let i = 0; i < 5; i++) sketch(pen, studio, (c) => c.ellipse(s * (0.42 + i * 0.08), 0.18 + (i % 2) * 0.02, 0.05, 0.05, 0, 0, TAU), i % 2 ? studio.accent : studio.paper);
      },
      (pen, studio) => {
        for (let i = 0; i < 4; i++) pen.arc(studio.nib, 0.02, 0, -0.62 - i * 0.075, 0.03 + i * 0.03, Math.PI + 0.5, TAU - 0.5);
      },
      (pen, studio) => { for (const s of [-1, 1]) pen.at(s * 0.52, -0.94, 1, (p) => bowTie(p, studio, 0, 0, 0.17), s * 0.3); },
      (pen, studio) => { // One has a plan
        sketch(pen, studio, cornered([[-0.96, 0.02], [-0.66, -0.06], [-0.6, 0.18], [-0.9, 0.26]]));
        pen.curve(studio.accent, 0.022, [[-0.88, 0.16], [-0.82, 0.08], [-0.76, 0.12], [-0.7, 0.04]]);
        for (const [x, y] of [[-0.88, 0.16], [-0.7, 0.04]]) pen.disc(studio.nib, x, y, 0.02);
      },
    ],
  },
  { // A dragon with bagpipes
    blot: {
      lobes: [[0, -0.46, 0.24, 0.2], [0.12, -0.26, 0.12, 0.09], [0, -0.24, 0.16, 0.1], [0, 0.26, 0.27, 0.4], [0.88, -0.3, 0.05], [0.24, 0.72, 0.13, 0.07], [0.83, 0.42, 0.09, 0.06, 0.9]],
      necks: [
        [[[0.14, -0.6], [0.24, -0.78], [0.18, -0.98]], [0.07, 0.05, 0.02]],
        [[[0.2, 0.04], [0.44, -0.34], [0.56, -0.62], [0.88, -0.32]], [0.05, 0.06, 0.05, 0.03]],
        [[[0.56, -0.56], [0.62, -0.1], [0.24, 0.14]], [0.06, 0.12, 0.08]],
        [[[0.5, -0.4], [0.7, -0.22], [0.87, -0.3]], [0.1, 0.12, 0.05]],
        [[[0.14, 0.58], [0.5, 0.92], [0.8, 0.74], [0.82, 0.44]], [0.1, 0.09, 0.07, 0.03]],
      ],
    },
    face: (pen, studio) => {
      eyes(pen, studio, 0.1, -0.5, 0.062, [0.1, 0.2]);
      for (const s of [-1, 1]) pen.disc(studio.paper, s * 0.09, -0.27, 0.024);
      pen.arc(studio.paper, 0.024, 0, -0.26, 0.1, 0.7, Math.PI - 0.7);
      for (const y of [0.06, 0.2, 0.34, 0.48]) pen.arc(studio.paper, 0.022, 0, y - 0.12, 0.16, 0.8, Math.PI - 0.8);
    },
    extras: [
      (pen, studio) => { // Bagpipes, on one side
        for (const [i, x] of [-0.62, -0.5, -0.38].entries()) {
          pen.line(studio.nib, 0.06, [-0.4 + i * 0.05, 0.1], [x, -0.72 - i * 0.05]);
          pen.line(studio.paper, 0.026, [-0.4 + i * 0.05, 0.1], [x, -0.72 - i * 0.05]);
          sketch(pen, studio, (c) => c.ellipse(x, -0.72 - i * 0.05, 0.05, 0.03, -0.1, 0, TAU), studio.accent);
        }
        pen.curve(studio.nib, 0.03, [[-0.02, -0.18], [-0.12, -0.04], [-0.26, 0.04]]);
        pen.line(studio.nib, 0.05, [-0.3, 0.3], [-0.12, 0.62]);
        const bag = (c: Ctx) => traceSmooth(c, [[-0.18, 0.04], [-0.42, -0.02], [-0.66, 0.12], [-0.66, 0.34], [-0.42, 0.42], [-0.2, 0.28]]);
        sketch(pen, studio, bag, studio.second);
        pen.clip(bag, () => {
          for (let i = 0; i < 6; i++) pen.line(studio.nib, 0.016, [-0.74 + i * 0.12, -0.1], [-0.74 + i * 0.12, 0.5]);
          for (let i = 0; i < 4; i++) pen.line(studio.paper, 0.022, [-0.74, 0.05 + i * 0.11], [-0.1, 0.05 + i * 0.11]);
        });
      },
      (pen, studio) => notes(pen, studio, [[-0.94, -0.74], [-0.8, -0.92], [0.42, -0.84], [0.96, 0.02]]),
      (pen, studio) => topHat(pen, studio, 0.0, -0.64, 0.2, 0.1),
      (pen, studio) => { for (const s of [-1, 1]) for (let i = 0; i < 3; i++) pen.arc(studio.paper, 0.02, s * (0.58 + i * 0.09), -0.32 + i * 0.05, 0.12, s > 0 ? 0.4 : 1.4, s > 0 ? 1.7 : 2.7); },
    ],
  },
  { // An elephant who can balance a teapot
    blot: {
      lobes: [[0, -0.28, 0.32, 0.36], [0.62, -0.26, 0.34, 0.4, 0.15], [0, 0.36, 0.5, 0.36], [0.3, 0.86, 0.15, 0.1], [0.72, -0.74, 0.03]],
      necks: [[[[0, -0.1], [0, 0.26]], [0.17, 0.11]], [[[0.28, 0.5], [0.3, 0.84]], [0.16, 0.13]], [[[0.24, -0.18], [0.36, -0.2]], [0.16, 0.14]]],
      gaps: [[0.13, 0.12, 0.035, 0.2, 0.05]],
    },
    face: (pen, studio) => {
      eyes(pen, studio, 0.17, -0.34, 0.055, [0, -0.3]);
      for (const y of [-0.12, -0.02, 0.08, 0.18, 0.28]) pen.arc(studio.paper, 0.02, 0, y - 0.05, 0.08, 0.7, Math.PI - 0.7);
      for (const s of [-1, 1]) for (const x of [-0.07, 0, 0.07]) pen.arc(studio.paper, 0.018, s * 0.3 + x, 0.91, 0.03, Math.PI, TAU);
    },
    extras: [
      (pen, studio) => teapot(pen, studio, 0, -0.8, 0.31),
      (pen, studio) => { for (const s of [-1, 1]) for (let i = 0; i < 8; i++) sketch(pen, studio, (c) => c.ellipse(s * 0.62 + Math.cos(i * 0.785) * 0.2, -0.26 + Math.sin(i * 0.785) * 0.25, 0.045, 0.045, 0, 0, TAU), i % 2 ? studio.accent : studio.paper); },
      (pen, studio) => bowTie(pen, studio, 0, 0.5, 0.2),
      (pen, studio) => plantPot(pen, studio, -0.84, 0.62, 0.36),
    ],
  },
  { // Two hares at tea
    blot: {
      lobes: [[0.52, -0.24, 0.18, 0.17], [0.4, -0.18, 0.08, 0.07], [0.64, 0.3, 0.26, 0.38, -0.15], [0.9, 0.56, 0.09], [0.36, 0.72, 0.16, 0.06]],
      necks: [[[[0.5, -0.36], [0.44, -0.62], [0.46, -0.92]], [0.06, 0.075, 0.04]], [[[0.6, -0.34], [0.72, -0.56], [0.92, -0.72]], [0.06, 0.07, 0.04]], [[[0.56, 0.04], [0.36, 0.12], [0.22, 0.0]], [0.08, 0.055, 0.05]], [[[0.6, 0.6], [0.36, 0.72]], [0.16, 0.06]]],
    },
    face: (pen, studio) => {
      for (const s of [-1, 1]) {
        pen.disc(studio.white, s * 0.47, -0.27, 0.045);
        pen.disc(studio.look.night ? studio.look.bg : studio.nib, s * 0.46, -0.26, 0.025);
        pen.disc(studio.accent, s * 0.325, -0.19, 0.025, 0.02);
        for (const y of [0, 0.05]) pen.line(studio.nib, 0.014, [s * 0.34, -0.15 + y], [s * 0.18, -0.13 + y * 2]);
        pen.curve(studio.paper, 0.02, [[s * 0.5, -0.5], [s * 0.46, -0.7], [s * 0.47, -0.82]]);
      }
    },
    extras: [
      (pen, studio) => { // One small table for both
        sketch(pen, studio, (c) => c.ellipse(0, 0.32, 0.27, 0.06, 0, 0, TAU), studio.accent);
        pen.line(studio.nib, 0.03, [0, 0.38], [0, 0.74]);
        for (const s of [-1, 0, 1]) pen.curve(studio.nib, 0.024, [[0, 0.68], [s * 0.09, 0.76], [s * 0.15, 0.86]]);
        teapot(pen, studio, 0, 0.16, 0.24);
      },
      (pen, studio) => { cup(pen, studio, -0.19, -0.1, 0.17); cup(pen, studio, 0.19, -0.1, 0.17); },
      (pen, studio) => { // Fine weather
        for (let i = 0; i < 10; i++) pen.line(studio.nib, 0.02, polar(0.15, i * 0.628, 0, -0.72), polar(0.21 + (i % 2) * 0.04, i * 0.628, 0, -0.72));
        sketch(pen, studio, (c) => c.ellipse(0, -0.72, 0.11, 0.11, 0, 0, TAU), studio.accent);
      },
      (pen, studio) => { for (const s of [-1, 1]) for (const y of [0.14, 0.28, 0.42]) sketch(pen, studio, (c) => c.ellipse(s * 0.56, y, 0.03, 0.03, 0, 0, TAU)); bowTie(pen, studio, -0.54, -0.04, 0.17); },
    ],
  },
  { // An owl who reads
    blot: {
      lobes: [[0, 0.12, 0.46, 0.62], [0.2, -0.46, 0.27, 0.26], [0, -0.4, 0.3, 0.26], [0.5, 0.24, 0.16, 0.46, 0.16], [0.18, 0.86, 0.09, 0.05], [0.32, 0.84, 0.05]],
      necks: [[[[0.3, -0.62], [0.42, -0.92]], [0.1, 0.025]]],
      gaps: [[0.2, -0.42, 0.17]],
    },
    face: (pen, studio) => {
      const { nib, paper, white, look, accent } = studio;
      for (const s of [-1, 1]) {
        if (look.night) pen.disc(white, s * 0.2, -0.42, 0.15);
        for (let i = 0; i < 12; i++) pen.line(studio.ink, 0.02, polar(0.13, i * 0.524, s * 0.2, -0.42), polar(0.18, i * 0.524, s * 0.2, -0.42));
        pen.disc(look.night ? look.bg : nib, s * 0.19, -0.38, 0.075);
        pen.disc(white, s * 0.17, -0.41, 0.024);
      }
      sketch(pen, studio, cornered([[-0.05, -0.3], [0.05, -0.3], [0, -0.14]]), accent);
      for (let j = 0; j < 3; j++) for (let i = 0; i < 4 - (j % 2); i++) pen.arc(paper, 0.022, (i - (3 - (j % 2)) / 2) * 0.16, 0.0 + j * 0.13, 0.055, 0.2, Math.PI - 0.2);
    },
    extras: [
      (pen, studio) => { // Open book, with lines and no letters
        for (const s of [-1, 1]) {
          sketch(pen, studio, (c) => {
            c.moveTo(0, 0.46);
            c.quadraticCurveTo(s * 0.2, 0.36, s * 0.42, 0.44);
            c.lineTo(s * 0.46, 0.76);
            c.quadraticCurveTo(s * 0.2, 0.68, 0, 0.78);
            c.closePath();
          });
          for (const y of [0.5, 0.56, 0.62, 0.68]) pen.curve(studio.nib, 0.012, [[s * 0.06, y + 0.01], [s * 0.2, y - 0.03], [s * 0.36, y]]);
        }
        pen.line(studio.accent, 0.03, [0.02, 0.46], [0.04, 0.9]);
      },
      (pen, studio) => spectacles(pen, studio, 0.2, -0.42, 0.18),
      (pen, studio) => { // Night cap
        sketch(pen, studio, (c) => traceSmooth(c, [[-0.3, -0.66], [0, -0.74], [0.3, -0.66], [0.3, -0.86], [0.56, -1.0], [0.62, -0.84], [0.5, -0.86], [0.36, -0.7]]), studio.second);
        sketch(pen, studio, (c) => c.ellipse(0.62, -0.8, 0.055, 0.055, 0, 0, TAU));
      },
      (pen, studio) => cup(pen, studio, -0.84, 0.72, 0.28),
    ],
  },
  { // An octopus at the piano, or something like it
    blot: {
      lobes: [[0, -0.46, 0.42, 0.44], [0, -0.1, 0.3, 0.2], [0.98, 0.0, 0.06], [0.86, 0.86, 0.06], [0.24, 0.94, 0.05]],
      necks: [
        [[[0.24, -0.1], [0.56, -0.06], [0.76, 0.14], [0.97, 0.0]], [0.12, 0.09, 0.06, 0.035]],
        [[[0.2, 0.0], [0.46, 0.22], [0.58, 0.6], [0.86, 0.84]], [0.12, 0.09, 0.07, 0.035]],
        [[[0.08, 0.02], [0.2, 0.34], [0.14, 0.64], [0.26, 0.92]], [0.1, 0.09, 0.065, 0.035]],
      ],
    },
    face: (pen, studio) => {
      eyes(pen, studio, 0.15, -0.34, 0.085, [0, 0.4]);
      smileOn(pen, studio, 0, -0.12, 0.09);
      for (const s of [-1, 1]) for (const [x, y] of [[0.5, 0.06], [0.64, 0.18], [0.44, 0.32], [0.52, 0.5], [0.2, 0.26], [0.17, 0.44], [0.16, 0.6]]) pen.disc(studio.paper, s * x, y, 0.025);
    },
    extras: [
      (pen, studio) => topHat(pen, studio, 0.08, -0.84, 0.36, 0.14),
      (pen, studio) => { // Knitting on two needles, all in one long scarf
        pen.line(studio.nib, 0.024, [-1.02, 0.1], [-0.72, -0.34]);
        sketch(pen, studio, cornered([[-1.0, 0.0], [-0.74, -0.02], [-0.72, 0.42], [-0.82, 0.38], [-0.92, 0.44], [-1.02, 0.4]]), studio.second);
        for (const y of [0.08, 0.18, 0.28]) pen.line(studio.paper, 0.03, [-0.98, y], [-0.76, y]);
        pen.curve(studio.second, 0.022, [[-0.74, 0.0], [-0.5, 0.86], [-0.4, 0.94], [-0.34, 0.86], [-0.44, 0.8]]);
      },
      (pen, studio) => cup(pen, studio, 0.98, -0.12, 0.24),
      (pen, studio) => { for (const s of [-1, 1]) pen.disc(studio.accent, s * 0.27, -0.2, 0.05, 0.035); pen.curve(studio.nib, 0.02, [[0.3, -0.62], [0.6, -0.72], [0.74, -0.62], [0.66, -0.52]]); },
    ],
  },
  { // A stag who carries the washing
    blot: {
      lobes: [[0, -0.1, 0.17, 0.26], [0, 0.12, 0.12, 0.1], [0.3, -0.24, 0.13, 0.05, -0.35], [0, 0.66, 0.34, 0.36], [0.44, 0.92, 0.12, 0.1]],
      necks: [
        [[[0, 0.16], [0, 0.6]], [0.12, 0.24]],
        [[[0.08, -0.3], [0.2, -0.56], [0.54, -0.64], [0.72, -0.96]], [0.045, 0.045, 0.04, 0.02]],
        [[[0.16, -0.5], [0.16, -0.72], [0.26, -0.94]], [0.04, 0.034, 0.018]],
        [[[0.42, -0.62], [0.44, -0.8], [0.5, -0.92]], [0.034, 0.03, 0.016]],
        [[[0.56, -0.66], [0.78, -0.6], [0.94, -0.72]], [0.034, 0.03, 0.016]],
      ],
    },
    face: (pen, studio) => {
      lids(pen, studio, 0.09, -0.12, 0.05);
      pen.disc(studio.paper, 0, 0.12, 0.07, 0.045);
      for (const s of [-1, 1]) pen.disc(studio.nib, s * 0.026, 0.115, 0.012, 0.016);
      pen.arc(studio.paper, 0.02, 0, 0.12, 0.09, 0.8, Math.PI - 0.8);
      for (const [x, y] of [[0, 0.5], [0.1, 0.6], [-0.1, 0.6], [0.02, 0.7], [0.18, 0.72], [-0.18, 0.72]]) pen.disc(studio.paper, x, y, 0.028);
    },
    extras: [
      (pen, studio) => { // From antler to antler
        pen.curve(studio.nib, 0.02, [[-0.7, -0.62], [-0.35, -0.44], [0, -0.42], [0.35, -0.44], [0.7, -0.62]]);
        const cloth: readonly (readonly [number, number, Dot[]])[] = [[-0.52, -0.52, [[-0.1, 0], [0.1, 0], [0.09, 0.26], [0, 0.28], [-0.1, 0.26]]], [0.52, -0.52, [[-0.08, 0], [0.08, 0], [0.09, 0.3], [0.02, 0.3], [0, 0.12], [-0.02, 0.3], [-0.09, 0.3]]]];
        for (const [i, [x, y, shape]] of cloth.entries()) pen.at(x, y, 1, (p) => sketch(p, studio, cornered(shape), i ? studio.accent : studio.second));
        for (const x of [-0.2, 0.2]) pen.at(x, -0.43, 1, (p) => sketch(p, studio, cornered([[-0.03, 0], [0.03, 0], [0.03, 0.1], [0.08, 0.15], [-0.03, 0.15]])));
      },
      (pen, studio) => bowTie(pen, studio, 0, 0.36, 0.2),
      (pen, studio) => { // Small birds have moved in
        for (const [x, y, s] of [[0.72, -0.99, -1], [-0.5, -0.95, 1]]) pen.at(x, y, 1, (p) => {
          sketch(p, studio, (c) => traceSmooth(c, [[-0.09, -0.02], [-0.02, -0.08], [0.06, -0.1], [0.1, -0.04], [0.04, 0.04], [-0.06, 0.04], [-0.14, 0.04]]), studio.accent);
          p.disc(studio.nib, 0.055, -0.06, 0.012);
        }, 0, s < 0);
      },
      (pen, studio) => plantPot(pen, studio, 0.8, 0.5, 0.34),
    ],
  },
  { // A beetle with an umbrella
    blot: {
      lobes: [[0.18, 0.3, 0.3, 0.5, 0.08], [0, -0.2, 0.26, 0.17], [0, -0.44, 0.17, 0.14]],
      necks: [
        [[[0.08, -0.52], [0.2, -0.76], [0.1, -0.96]], [0.05, 0.045, 0.02]],
        [[[0.24, -0.16], [0.6, -0.34], [0.78, -0.14]], [0.055, 0.04, 0.03]],
        [[[0.4, 0.14], [0.74, 0.1], [0.94, 0.34]], [0.055, 0.04, 0.03]],
        [[[0.4, 0.5], [0.7, 0.62], [0.78, 0.92]], [0.055, 0.04, 0.03]],
      ],
      gaps: [[0, 0.36, 0.018, 0.4]],
    },
    face: (pen, studio) => {
      eyes(pen, studio, 0.09, -0.46, 0.055, [0.2, 0]);
      for (const s of [-1, 1]) for (const [x, y, r] of [[0.24, 0.06, 0.07], [0.32, 0.32, 0.08], [0.2, 0.56, 0.065]]) {
        pen.disc(studio.paper, s * x, y, r);
        pen.disc(studio.accent, s * x, y, r * 0.55);
      }
    },
    extras: [
      (pen, studio) => {
        pen.line(studio.nib, 0.03, [-0.78, 0.0], [-0.78, -0.72]);
        sketch(pen, studio, (c) => {
          c.moveTo(-1.12, -0.6);
          c.quadraticCurveTo(-1.04, -1.0, -0.76, -1.02);
          c.quadraticCurveTo(-0.44, -1.0, -0.4, -0.6);
          for (const x of [-0.58, -0.76, -0.94, -1.12]) c.quadraticCurveTo(x + 0.09, -0.68, x, -0.6);
          c.closePath();
        }, studio.second);
        for (const x of [-0.94, -0.76, -0.58]) pen.curve(studio.nib, 0.016, [[x, -0.6], [x * 0.5 - 0.38, -0.84], [-0.76, -1.02]]);
      },
      (pen, studio) => { for (const s of [-1, 1]) for (const [x, y] of [[0.94, 0.38], [0.8, 0.96]]) sketch(pen, studio, (c) => traceSmooth(c, [[s * x - s * 0.05, y - 0.06], [s * x + s * 0.03, y - 0.05], [s * x + s * 0.14, y], [s * x + s * 0.14, y + 0.05], [s * x - s * 0.06, y + 0.05]]), studio.accent); },
      (pen, studio) => { // Luggage
        pen.arc(studio.nib, 0.03, -0.9, 0.62, 0.07, Math.PI, TAU);
        sketch(pen, studio, (c) => c.roundRect(-1.06, 0.62, 0.32, 0.24, 0.03), studio.accent);
        for (const x of [-0.98, -0.82]) pen.line(studio.nib, NIB, [x, 0.63], [x, 0.85]);
      },
      (pen, studio) => { for (let i = 0; i < 5; i++) pen.line(studio.nib, 0.02, [0.42 + i * 0.13, -0.9 + (i % 2) * 0.12], [0.39 + i * 0.13, -0.8 + (i % 2) * 0.12]); },
    ],
  },
  { // A cat who sat for its portrait
    blot: {
      lobes: [[0, -0.42, 0.34, 0.29], [0, 0.34, 0.4, 0.5], [0.16, 0.84, 0.14, 0.08], [0.14, -0.28, 0.12, 0.09]],
      necks: [[[[0.2, -0.6], [0.32, -0.88]], [0.12, 0.025]], [[[0.3, 0.76], [0.74, 0.84], [0.92, 0.5], [0.7, 0.24], [0.62, 0.42]], [0.09, 0.085, 0.075, 0.06, 0.05]]],
    },
    face: (pen, studio) => {
      for (const s of [-1, 1]) {
        pen.disc(studio.white, s * 0.15, -0.44, 0.085, 0.07, -s * 0.2);
        pen.disc(studio.look.night ? studio.look.bg : studio.nib, s * 0.15, -0.44, 0.024, 0.06);
        for (const k of [0, 1, 2]) pen.line(studio.nib, 0.014, [s * 0.24, -0.28 + k * 0.03], [s * 0.56, -0.36 + k * 0.09]);
        pen.arc(studio.paper, 0.022, s * 0.05, -0.27, 0.05, 0.2, Math.PI - 0.2);
      }
      pen.facet(studio.accent, [-0.04, -0.32], [0.04, -0.32], [0, -0.27]);
    },
    extras: [
      (pen, studio) => { // A ruff
        for (let i = 0; i < 9; i++) sketch(pen, studio, (c) => c.ellipse((i - 4) * 0.075, -0.1 + Math.abs(i - 4) * -0.012 + (i % 2) * 0.03, 0.05, 0.09, (i - 4) * -0.1, 0, TAU));
      },
      (pen, studio) => { // Picture frame round everything
        for (const inset of [0, 0.07]) pen.stroke(studio.nib, 0.022, (c) => c.roundRect(-1.06 + inset, -1.02 + inset, 2.12 - inset * 2, 2.02 - inset * 2, 0.05));
        for (const [x, y] of [[-1.025, -0.985], [1.025, -0.985], [-1.025, 0.965], [1.025, 0.965]]) sketch(pen, studio, (c) => c.ellipse(x, y, 0.06, 0.06, 0, 0, TAU), studio.accent);
      },
      (pen, studio) => { pen.curve(studio.nib, 0.03, [[0.24, 0.1], [0.12, 0.26], [0, 0.3], [-0.12, 0.26], [-0.24, 0.1]]); sketch(pen, studio, (c) => c.ellipse(0, 0.36, 0.07, 0.08, 0, 0, TAU), studio.accent); },
      (pen, studio) => crownOf(pen, studio, 0, -0.7, 0.26),
    ],
  },
  { // Two herons who are proud of their hats
    blot: {
      lobes: [[0.62, 0.12, 0.3, 0.2, -0.5], [0.3, -0.66, 0.11, 0.09], [0.86, 0.32, 0.12, 0.05, 0.7]],
      necks: [[[[0.5, 0.02], [0.28, -0.1], [0.42, -0.36], [0.32, -0.62]], [0.12, 0.07, 0.05, 0.055]], [[[0.26, -0.66], [0.02, -0.54]], [0.045, 0.012]], [[[0.38, -0.72], [0.62, -0.84]], [0.035, 0.015]], [[[0.56, 0.26], [0.5, 0.54], [0.54, 0.86]], [0.04, 0.026, 0.024]], [[[0.54, 0.88], [0.36, 0.92]], [0.026, 0.018]], [[[0.66, 0.26], [0.72, 0.56], [0.72, 0.88]], [0.04, 0.026, 0.024]], [[[0.72, 0.9], [0.56, 0.94]], [0.026, 0.018]]],
    },
    face: (pen, studio) => {
      for (const s of [-1, 1]) {
        pen.disc(studio.white, s * 0.29, -0.68, 0.034);
        pen.disc(studio.look.night ? studio.look.bg : studio.nib, s * 0.285, -0.68, 0.017);
        for (let i = 0; i < 4; i++) pen.arc(studio.paper, 0.022, s * (0.52 + i * 0.09), 0.02 + i * 0.05, 0.09, s > 0 ? 0.2 : 1.4, s > 0 ? 1.7 : 2.9);
      }
    },
    extras: [
      (pen, studio) => { topHat(pen, studio, -0.32, -0.75, 0.24, -0.1); topHat(pen, studio, 0.32, -0.75, 0.18, 0.1); },
      (pen, studio) => { // Between them a letter that is sealed
        sketch(pen, studio, cornered([[-0.16, -0.5], [0.16, -0.5], [0.16, -0.28], [-0.16, -0.28]]));
        pen.line(studio.nib, 0.02, [-0.16, -0.5], [0, -0.38], [0.16, -0.5]);
        pen.disc(studio.accent, 0, -0.38, 0.032);
      },
      (pen, studio) => { for (const s of [-1, 1]) bowTie(pen, studio, s * 0.34, -0.42, 0.15, s * 0.3); },
      (pen, studio) => { for (let i = 0; i < 3; i++) pen.curve(studio.nib, 0.018, [[-0.8 + i * 0.1, 0.98 + i * 0.03], [-0.3 + i * 0.1, 0.95 + i * 0.03], [0.2 + i * 0.1, 0.99 + i * 0.03], [0.7 + i * 0.1, 0.96 + i * 0.03]]); },
    ],
  },
  { // A crab who cooks
    blot: {
      lobes: [[0, 0.16, 0.56, 0.36], [0.84, -0.5, 0.13, 0.16, 0.4], [0.62, -0.62, 0.1, 0.15, -0.5]],
      necks: [
        [[[0.4, 0.0], [0.76, -0.06], [0.78, -0.4]], [0.09, 0.075, 0.07]],
        [[[0.16, -0.1], [0.2, -0.42]], [0.05, 0.05]],
        [[[0.46, 0.26], [0.84, 0.3], [0.98, 0.58]], [0.06, 0.045, 0.022]],
        [[[0.4, 0.36], [0.68, 0.54], [0.72, 0.84]], [0.06, 0.045, 0.022]],
        [[[0.28, 0.42], [0.42, 0.68], [0.36, 0.92]], [0.06, 0.045, 0.022]],
      ],
    },
    face: (pen, studio) => {
      eyes(pen, studio, 0.2, -0.44, 0.075, [0, 0.3]);
      smileOn(pen, studio, 0, 0.2, 0.14);
      for (const s of [-1, 1]) for (const [x, y] of [[0.3, 0.02], [0.4, 0.14], [0.3, 0.26]]) pen.disc(studio.paper, s * x, y, 0.024);
    },
    extras: [
      (pen, studio) => { // Cook's hat
        sketch(pen, studio, (c) => traceSmooth(c, [[-0.17, -0.62], [-0.34, -0.74], [-0.26, -0.94], [-0.06, -0.92], [0.08, -1.02], [0.26, -0.92], [0.33, -0.74], [0.17, -0.62]]));
        sketch(pen, studio, cornered([[-0.18, -0.6], [0.18, -0.6], [0.18, -0.46], [-0.18, -0.46]]), studio.accent);
      },
      (pen, studio) => { // A pan with an egg
        pen.line(studio.nib, 0.05, [-0.72, -0.72], [-0.5, -0.9]);
        sketch(pen, studio, (c) => c.ellipse(-0.9, -0.84, 0.2, 0.09, 0.1, 0, TAU));
        pen.disc(studio.accent, -0.9, -0.86, 0.06, 0.035);
      },
      (pen, studio) => { // A spoon
        pen.line(studio.nib, 0.034, [0.74, -0.6], [0.8, -0.98]);
        sketch(pen, studio, (c) => c.ellipse(0.8, -0.98, 0.06, 0.085, 0.1, 0, TAU));
      },
      (pen, studio) => bowTie(pen, studio, 0, 0.44, 0.2),
    ],
  },
  { // A fox who is all face
    blot: {
      lobes: [[0, -0.12, 0.5, 0.4], [0.32, 0.08, 0.3, 0.22, 0.5], [0, 0.34, 0.17, 0.24], [0, 0.56, 0.09]],
      necks: [[[[0.36, -0.36], [0.6, -0.92]], [0.2, 0.03]], [[[0.42, 0.14], [0.86, 0.22]], [0.16, 0.02]], [[[0.36, 0.26], [0.66, 0.5]], [0.12, 0.02]]],
      gaps: [[0.42, -0.5, 0.05, 0.16, 0.38]],
    },
    face: (pen, studio) => {
      lids(pen, studio, 0.22, -0.1, 0.09);
      sketch(pen, studio, (c) => c.ellipse(0, 0.54, 0.08, 0.055, 0, 0, TAU), studio.accent);
      for (const s of [-1, 1]) {
        pen.curve(studio.paper, 0.026, [[0, 0.62], [s * 0.05, 0.4], [s * 0.2, 0.2], [s * 0.44, 0.16]]);
        for (const k of [0, 1]) pen.line(studio.nib, 0.014, [s * 0.16, 0.48 + k * 0.04], [s * 0.5, 0.56 + k * 0.1]);
      }
    },
    extras: [
      (pen, studio) => { // Tea on the head
        teapot(pen, studio, 0.02, -0.62, 0.3, 0.12);
      },
      (pen, studio) => { // A moustache made with care
        for (const s of [-1, 1]) pen.curve(studio.nib, 0.05, [[0, 0.68], [s * 0.18, 0.74], [s * 0.36, 0.68], [s * 0.42, 0.56], [s * 0.34, 0.54]]);
      },
      (pen, studio) => { pen.arc(studio.nib, 0.034, 0.22, -0.06, 0.17, 0, TAU); pen.curve(studio.nib, 0.018, [[0.38, 0.0], [0.56, 0.3], [0.5, 0.72], [0.62, 0.96]]); },
      (pen, studio) => bowTie(pen, studio, 0, 0.92, 0.26),
    ],
  },
];

/** What lies about where four sheets meet */
function clutter(pen: Pen, studio: Studio, kind: number) {
  const { look, accent, second, nib, paper, ink } = studio;
  if (kind === 0) { // Ink pot
    pen.disc(withAlpha(look.ink, 0.25), 0.05, 0.06, 0.2);
    pen.ball(lerpColor(paper, second, 0.2), 0, 0, 0.2);
    pen.ball(ink, 0, 0, 0.13);
    pen.arc(light(look, ink, 0.6), 0.02, 0, 0, 0.09, 3.4, 4.6);
  } else if (kind === 1) { // Nib pen
    pen.line(withAlpha(look.ink, 0.25), 0.06, [-0.34, 0.06], [0.3, 0.06]);
    pen.limb(accent, [[-0.42, 0], [0.12, 0]], [0.018, 0.036]);
    pen.poly(second, [[0.12, -0.036], [0.24, -0.036], [0.4, 0], [0.24, 0.036], [0.12, 0.036]]);
    pen.line(nib, 0.012, [0.24, 0], [0.38, 0]);
  } else { // A mouse has walked through it
    pen.disc(withAlpha(look.ink, 0.22), 0.03, 0.05, 0.17, 0.11);
    const coat = lerpColor(paper, look.ink, look.night ? 0.3 : 0.24);
    pen.curve(light(look, accent, 0.3), 0.024, [[-0.14, 0], [-0.28, 0.05], [-0.36, -0.05], [-0.46, 0.0]]);
    pen.blob(coat, [[0.24, 0], [0.12, 0.08], [-0.06, 0.1], [-0.17, 0], [-0.06, -0.1], [0.12, -0.08]]);
    for (const s of [-1, 1]) {
      pen.ball(light(look, accent, 0.4), 0.09, s * 0.08, 0.05);
      pen.disc(look.ink, 0.17, s * 0.03, 0.012);
    }
    for (let i = 0; i < 4; i++) pen.disc(ink, -0.3 - i * 0.12, i % 2 ? 0.07 : -0.07, 0.024, 0.017);
  }
}

const ACROSS = 2.42;
const DOWN = 2.3;

// scheme-mode: semantic
export const inkBlotCreatures: PatternGenerator = {
  name: 'ink-blot-creatures',
  displayName: 'Ink Blot Creatures',
  description:
    'Sheets with folded ink blots that turned into creatures: dancing bears, a moth, a very old frog, twins who whisper and a dragon. A pen has added spectacles, a teapot and bagpipes where the blot asked for it.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const blotSize = getParam(options, paramDefs, 'blotSize');
    const spread = getParam(options, paramDefs, 'spread');
    const additions = getParam(options, paramDefs, 'additions');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.2, 44);
    const scene = rolls(forkRand(rand), 8);
    const deck = forkRand(rand);
    const sheetAt = forkPlaces(rand);
    const cornerAt = forkPlaces(rand);
    const order = CREATURES.map((_, i) => ({ i, roll: deck() })).sort((a, b) => a.roll - b.roll).map(({ i }) => i);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const at = (hue: number, level: number) => near(look, hue, level);

    // Inks: no plain red, a red blot looks like an accident
    const inks = night
      ? [at(212, 0.72), at(165, 0.7), at(285, 0.72), at(38, 0.76), at(335, 0.74)]
      : [at(218, 0.3), at(165, 0.32), at(285, 0.32), lerpColor(ink, at(220, 0.3), 0.3), lerpColor(at(46, 0.5), at(10, 0.42), 0.42)];
    const accents = night ? [at(46, 0.6), at(8, 0.55), at(165, 0.5)] : [at(46, 0.8), at(10, 0.62), at(168, 0.68), at(330, 0.75)];
    const papers = night
      ? [toned(look, at(230, 0.3), 0.2), toned(look, at(285, 0.3), 0.18), toned(look, at(165, 0.3), 0.18), toned(look, bg, 0.14)]
      : [pale, lerpColor(pale, at(46, 0.8), 0.16), lerpColor(pale, at(210, 0.7), 0.14), lerpColor(pale, at(345, 0.75), 0.15), pale];
    const desk = night ? toned(look, bg, 0.05) : lerpColor(nth([at(168, 0.6), at(205, 0.62), at(30, 0.66)], scene[0] * 3), bg, single ? 0.55 : 0.34);
    pen.flat(desk, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const stains = new Map<number, Stain>();
    const stainOf = (kind: number) => {
      const known = stains.get(kind) ?? soak(CREATURES[kind].blot, scene[1] * TAU + kind * 2.3, spread);
      stains.set(kind, known);
      return known;
    };
    const [slideX, slideY] = [(scene[2] - 0.5) * ACROSS, (scene[3] - 0.5) * DOWN];
    const loops = (rings: readonly (readonly Dot[])[], thin: number) => (c: Ctx) => {
      for (const ring of rings) traceSmooth(c, thin > 1 ? ring.filter((_, i) => i % thin === 0) : ring);
    };

    const rows: [number, number][] = [];
    for (let row = Math.floor((-halfY - slideY - 1.3) / DOWN); row * DOWN + slideY < halfY + 1.3; row++) for (let col = Math.floor((-halfX - slideX - 1.6) / ACROSS) - 1; (col - 1) * ACROSS + slideX < halfX + 1.6; col++) rows.push([row, col]);
    const spot = (row: number, col: number): Dot => [(col + wrapIndex(row, 2) * 0.5) * ACROSS + slideX, row * DOWN + slideY + (wrapIndex(col, 2) - 0.5) * 0.12];

    for (const [row, col] of rows) {
      const own = rolls(sheetAt(row, col), 34);
      const [x, y] = spot(row, col);
      if (Math.abs(x) > halfX + 1.35 || Math.abs(y) > halfY + 1.35) continue;
      const kind = order[wrapIndex(col + row * 5, order.length)];
      const { blot: _, face, extras } = CREATURES[kind];
      const { rings, edge, wet } = stainOf(kind);
      const paper = nth(papers, col + row * 2 + Math.floor(own[0] * 2));
      const color = nth(inks, col * 2 + row * 3 + Math.floor(scene[4] * 5));
      const studio: Studio = {
        look, paper, ink: color, white: night ? pale : paper,
        nib: night ? lerpColor(pale, paper, 0.05) : lerpColor(ink, paper, 0.08),
        accent: distinct(color, [nth(accents, col + row), nth(accents, col + row + 1), pale], 70),
        second: distinct(color, [lerpColor(nth(accents, col + row + 2), paper, 0.35), pale], 60),
      };
      const turn = (own[1] - 0.5) * 0.1;
      pen.at(x + (own[2] - 0.5) * 0.08, y + (own[3] - 0.5) * 0.08, 1, (sheet) => {
        // The sheet, with a soft fold in the middle
        const [w, h] = [1.17 + own[4] * 0.03, 1.12 + own[5] * 0.03];
        const outline: Dot[] = [[-w, -h], [0, -h + 0.015], [w, -h], [w, h], [0, h + 0.015], [-w, h]];
        sheet.at(0.05, 0.07, 1, (p) => p.facet(withAlpha(ink, night ? 0.4 : 0.2), ...outline));
        sheet.poly(paper, outline, 0.012);
        sheet.facet(withAlpha(ink, night ? 0.16 : 0.05), [0, -h + 0.015], [w, -h], [w, h], [0, h + 0.015]);
        const [shade, glow] = [lerpColor(paper, ink, night ? 0.4 : 0.16), lerpColor(paper, pale, night ? 0.12 : 0.7)];
        sheet.line(shade, 0.016, [0.008, -h + 0.02], [0.008, h + 0.01]);
        sheet.line(glow, 0.012, [-0.01, -h + 0.02], [-0.01, h + 0.01]);

        sheet.at(0, 0, blotSize, (p) => {
          const thin = p.pixel < 60 ? 2 : 1;
          // Ink: a pale tide mark, a dark line of pigment, the wash and a deep middle
          p.form(lerpColor(paper, color, 0.26), loops(rings[0], thin), 0);
          p.form(lerpColor(paper, color, 0.62), loops(rings[1], thin), 0);
          p.form(color, loops(rings[2], thin), 0);
          p.form(night ? lerpColor(color, paper, 0.16) : deep(look, color, 0.3), loops(rings[3], thin), 0);
          // Splashes, the same on both sides
          for (let k = 0; k < 12; k++) {
            const [a, b] = [own[6 + k], own[18 + (k % 12)]];
            const i = Math.floor(a * edge.length);
            const [ex, ey] = edge[i];
            const [qx, qy] = edge[(i + 2) % edge.length];
            const length = Math.max(0.001, Math.hypot(qx - ex, qy - ey));
            const far = 0.05 + b * 0.13;
            const r = (0.012 + (1 - b) * 0.03) * (0.55 + spread * 0.9);
            if (k / 12 > 0.15 + spread * 0.85) continue;
            // To the dry side of the outline
            const side = Math.sign(ex) || 1;
            let [dx, dy] = [((qy - ey) / length) * far, (-(qx - ex) / length) * far];
            if (Math.hypot(ex + dx, ey + dy) < Math.hypot(ex, ey)) [dx, dy] = [-dx, -dy];
            const [sx, sy] = [Math.abs(ex + dx) * side, ey + dy];
            if (Math.abs(sx) > 1.1 || Math.abs(sy) > 1.05 || wet(Math.abs(sx), sy) < r * 1.5 + 0.012) continue;
            for (const s of [-1, 1]) {
              p.disc(lerpColor(paper, color, 0.3), s * sx, sy, r * 1.5);
              p.disc(color, s * sx, sy, r);
            }
          }
          face(p, studio);
          extras.forEach((extra, i) => {
            if (own[30 + i] * 0.8 + i * 0.1 < additions * 1.08) extra(p, studio);
          });
        });
      }, turn);
    }

    for (const [row, col] of rows) {
      const own = rolls(cornerAt(row, col), 5);
      const [x, y] = spot(row, col);
      if (own[0] > 0.42) continue;
      pen.at(x + ACROSS / 2 + (own[1] - 0.5) * 0.1, y + DOWN / 2 - 0.02, 1.15, (p) => clutter(p, {
        look, white: pale, paper: night ? papers[0] : pale, ink: nth(inks, row + col), nib: night ? pale : ink, accent: nth(accents, row * 2 + col), second: nth(accents, row * 2 + col + 1),
      }, Math.floor(own[2] * 3)), own[3] * TAU);
    }
    ctx.restore();
  },
};
