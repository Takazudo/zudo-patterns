import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'frogSize', label: 'Frog Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lilyPatterns', label: 'Lily Patterns', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'pond', label: 'Pond Life', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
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
  limb(color: string | CanvasGradient, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string | CanvasGradient, more: number) => {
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
    if (rim > 0) paint(typeof color === 'string' ? deep(look, color, 0.72) : look.ink, Math.max(rim, 1.2 / pixel) / 2);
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

const starTrace = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) {
    const [px, py] = polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y);
    if (i) c.lineTo(px, py);
    else c.moveTo(px, py);
  }
  c.closePath();
};

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

/** The palette's colour closest to a hue, with one brightness for light palettes and one for dark ones */
const toner = (look: Look) => (hue: number, day: number, dark = day) => near(look, hue, look.night ? dark : day);

const heartTrace = (c: Ctx, x: number, y: number, r: number) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
  c.closePath();
};

/**
 * A chessboard with bent edges. Frogs stand on the black squares and lilies on the white ones, a square is two units
 * wide. Both kinds of tile use the same two edges, so there is never a gap. The outline looks the same upside down.
 */
const SIDE: readonly Dot[] = [[1, -1], [1.03, -0.76], [0.68, -0.56], [0.36, -0.34], [0.98, 0], [0.36, 0.34], [0.68, 0.56], [1.03, 0.76], [1, 1]];
const HEAD: readonly Dot[] = [[-1, -1], [-0.76, -1.05], [-0.76, -0.78], [-0.5, -0.6], [-0.66, -1.16], [-0.34, -1.52], [0, -1.18], [0.34, -1.52], [0.66, -1.16], [0.5, -0.6], [0.76, -0.78], [0.76, -1.05], [1, -1]];

function along(c: Ctx, points: readonly Dot[]) {
  for (let i = 1; i < points.length - 1; i++) {
    const [p, next] = [points[i], points[i + 1]];
    c.quadraticCurveTo(...p, ...(i === points.length - 2 ? next : between(p, next, 0.5)));
  }
}
const mapped = (points: readonly Dot[], change: (x: number, y: number) => Dot) => points.map(([x, y]) => change(x, y));
const FROG_EDGES = [HEAD, SIDE, mapped(HEAD, (x, y) => [-x, -y]), mapped(SIDE, (x, y) => [-x, -y])];
/** The four neighbours of a lily, each with the edge that they share */
const LILY_EDGES = [
  mapped(HEAD, (x, y) => [x, -y - 2]),
  mapped(SIDE, (x, y) => [2 - x, y]),
  mapped(HEAD, (x, y) => [-x, y + 2]),
  mapped(SIDE, (x, y) => [x - 2, -y]),
];
const outlineOf = (edges: readonly (readonly Dot[])[]) => (c: Ctx) => {
  c.moveTo(...edges[0][0]);
  for (const edge of edges) along(c, edge);
  c.closePath();
};
const frogOutline = outlineOf(FROG_EDGES);
const lilyOutline = outlineOf(LILY_EDGES);

interface Pond {
  look: Look;
  line: string;
  gold: string;
  frogs: readonly string[];
  petals: readonly string[];
  patterns: number;
  life: number;
}

// ── Frogs ─────────

type Mark = (pen: Pen, color: string, second: string, base: string) => void;
/** Drawings on the back, inside the outline, between the head at y = -0.7 and the seat at y = 1.1 */
const BACKS: readonly Mark[] = [
  (pen, color, second) => { // Rings
    for (const [x, y, r] of [[0, 0.05, 0.2], [-0.34, -0.26, 0.12], [0.34, -0.26, 0.12], [-0.38, 0.36, 0.14], [0.38, 0.36, 0.14], [0, 0.62, 0.15], [-0.3, 0.95, 0.12], [0.3, 0.95, 0.12], [0, -0.38, 0.09], [-0.72, -0.72, 0.07], [0.72, -0.72, 0.07], [-0.76, 0.78, 0.07], [0.76, 0.78, 0.07]]) {
      pen.disc(color, x, y, r);
      pen.disc(second, x, y, r * 0.5);
    }
  },
  (pen, color) => { // Stripes along
    for (const x of [-0.42, -0.14, 0.14, 0.42]) pen.limb(color, [[x * 0.8, -0.56], [x * 1.05, 0], [x, 0.6], [x * 0.7, 1.25]], [0.05, 0.075, 0.075, 0.04], 0);
  },
  (pen, color, second) => { // Bands across
    for (let i = 0; i < 6; i++) pen.limb(i % 2 ? second : color, [[-1.1, -0.46 + i * 0.3], [-0.4, -0.5 + i * 0.3], [0, -0.42 + i * 0.3], [0.4, -0.5 + i * 0.3], [1.1, -0.46 + i * 0.3]], [0.055], 0);
  },
  (pen, color) => { // Dots
    for (let j = 0; j < 7; j++) for (let i = -4; i <= 4; i++) pen.disc(color, (i + (j % 2) * 0.5) * 0.24, -0.46 + j * 0.26, 0.06);
  },
  (pen, color, second) => { // A leaf
    pen.blob(color, [[0, -0.56], [0.3, -0.1], [0.32, 0.4], [0, 1.02], [-0.32, 0.4], [-0.3, -0.1]], 0);
    pen.line(second, 0.05, [0, -0.44], [0, 0.94]);
    for (const y of [-0.1, 0.16, 0.42, 0.66]) for (const s of [-1, 1]) pen.line(second, 0.035, [0, y + 0.06], [s * 0.22, y - 0.1]);
  },
  (pen, color, second) => { // Diamonds down the back
    for (const [y, r] of [[-0.34, 0.19], [0.06, 0.24], [0.5, 0.24], [0.9, 0.19]]) {
      pen.facet(color, [0, y - r * 1.1], [r, y], [0, y + r * 1.1], [-r, y]);
      pen.facet(second, [0, y - r * 0.5], [r * 0.45, y], [0, y + r * 0.5], [-r * 0.45, y]);
      for (const s of [-1, 1]) pen.facet(color, [s * 0.46, y + 0.08], [s * 0.56, y + 0.2], [s * 0.46, y + 0.32], [s * 0.36, y + 0.2]);
    }
  },
  (pen, color) => { // Zigzag
    for (const y0 of [-0.4, -0.06, 0.28, 0.62, 0.96]) pen.line(color, 0.085, ...Array.from({ length: 11 }, (_, i): Dot => [-1 + i * 0.2, y0 + (i % 2 ? -0.09 : 0.09)]));
  },
  (pen, color, second) => { // Patches
    for (const [x, y, rx, ry, t] of [[-0.2, -0.2, 0.24, 0.17, 0.4], [0.28, 0.14, 0.24, 0.2, -0.3], [-0.24, 0.44, 0.24, 0.2, 0.2], [0.18, 0.82, 0.24, 0.16, 0.5], [-0.8, -0.76, 0.12, 0.09, 0.8], [0.78, 0.78, 0.14, 0.1, 0.8], [0.64, -0.6, 0.12, 0.08, -0.8], [-0.62, 0.64, 0.13, 0.09, -0.8]]) {
      pen.disc(color, x, y, rx, ry, t);
      pen.disc(second, x + rx * 0.2, y - ry * 0.1, rx * 0.4, ry * 0.4, t);
    }
  },
  (pen, color, second) => { // Stars
    for (const [x, y, r] of [[0, -0.22, 0.17], [-0.3, 0.12, 0.13], [0.3, 0.14, 0.13], [0, 0.42, 0.2], [-0.34, 0.72, 0.13], [0.34, 0.74, 0.13], [0, 0.96, 0.12]]) pen.form(y === 0.42 ? second : color, (c) => starTrace(c, x, y, r), 0);
  },
  (pen, color, second) => { // A whirl
    for (const [r, tone] of [[0.52, color], [0.4, second], [0.28, color], [0.15, second]] as const) pen.disc(tone, 0, 0.24, r, r * 1.16);
    for (const s of [-1, 1]) for (const y of [-0.72, 0.74]) pen.disc(color, s * 0.74, y, 0.09);
  },
];

type Mood2 = 'awake' | 'sleeps' | 'sings' | 'crowned' | 'turned' | 'eats' | 'glasses';

function frog(pen: Pen, pond: Pond, k: number, mood: Mood2, own: readonly number[]) {
  const { look, line, gold, frogs } = pond;
  const skin = frogs[wrap(k, frogs.length)];
  const color = distinct(skin, [frogs[wrap(k + 2 + Math.floor(own[0] * 3), frogs.length)], look.pale, look.ink], 90);
  const second = distinct(color, [skin, look.pale, gold], 70);
  const belly = light(look, skin, 0.42);
  const shade = deep(look, skin, 0.38);
  pen.form(skin, frogOutline, 0);
  if (pen.pixel < 9) return;
  pen.clip(frogOutline, () => {
    BACKS[wrap(k * 3 + Math.floor(own[1] * 2), BACKS.length)](pen, color, second, skin);
    if (mood === 'eats') { // He has started at the top
      pen.blob(skin, [[-0.7, -0.6], [0.7, -0.6], [0.72, 0.04], [0.5, 0.2], [0.34, 0.06], [0.16, 0.28], [-0.04, 0.1], [-0.24, 0.3], [-0.42, 0.1], [-0.66, 0.2]], 0);
      for (const [x, y] of [[-0.3, -0.02], [0.24, -0.1], [0.02, 0.0]]) pen.disc(color, x, y, 0.03);
    }
    // Lighter toes and heels
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) pen.disc(belly, sx * 1.02, sy * 1.02, 0.22);
    pen.disc(skin, 0, -1.0, 0.56, 0.46);
  });
  // Folds of the arms and legs
  for (const s of [-1, 1]) {
    pen.curve(shade, 0.045, [[s * 0.54, -0.4], [s * 0.42, -0.5], [s * 0.4, -0.64]]);
    pen.curve(shade, 0.045, [[s * 0.5, 0.36], [s * 0.36, 0.52], [s * 0.34, 0.76], [s * 0.46, 0.94]]);
    for (const t of [0.42, 0.72]) for (const y of [-1, 1]) pen.line(shade, 0.032, [s * (0.99 - t * 0.12), y * (0.81 + t * 0.12)], [s * (0.9 - t * 0.13), y * (0.74 + t * 0.13)]);
  }
  // Seat
  pen.curve(shade, 0.045, [[0, 1.24], [0.0, 1.12], [0, 1.02]]);
  // Face
  const dark = distinct(skin, [look.ink, look.pale], 80);
  pen.blob(belly, [[-0.5, -0.94], [-0.2, -0.86], [0.2, -0.86], [0.5, -0.94], [0.44, -0.68], [0, -0.52], [-0.44, -0.68]], 0);
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.335, -1.16];
    if (mood === 'sleeps') {
      pen.ball(light(look, skin, 0.22), x, y, 0.17, 0.165, 0, 0.04);
      pen.arc(line, 0.05, x, y - 0.02, 0.12, 0.15, Math.PI - 0.15);
    } else if (mood === 'eats') {
      pen.ball(gold, x, y, 0.17, 0.165, 0, 0.04);
      pen.arc(line, 0.06, x, y + 0.05, 0.1, Math.PI + 0.2, TAU - 0.2);
    } else {
      pen.ball(gold, x, y, 0.17, 0.165, 0, 0.04);
      const [lx, ly] = mood === 'turned' ? [s * -0.05, 0.05] : [(own[2] - 0.5) * 0.12, (own[3] - 0.5) * 0.09];
      pen.disc(line, x + lx, y + ly, 0.105, 0.075);
      pen.disc(look.pale, x + lx - 0.04, y + ly - 0.03, 0.026);
    }
    pen.disc(single2(look, skin), s * 0.42, -0.82, 0.08, 0.055);
    pen.disc(dark, s * 0.06, -0.94, 0.022);
  }
  if (mood === 'sings') {
    pen.form(line, (c) => c.ellipse(0, -0.73, 0.21, 0.13, 0, 0, TAU), 0);
    pen.disc(near(look, 355, 0.62), 0, -0.68, 0.12, 0.06);
    pen.ball(light(look, belly, 0.35), 0, -0.43, 0.23, 0.18, 0, 0.04);
    pen.limb(withAlpha(look.pale, 0.7), [[-0.1, -0.5], [0, -0.53]], [0.02], 0);
  } else if (mood === 'eats') {
    pen.form(line, (c) => c.ellipse(0, -0.72, 0.25, 0.12, 0, 0, TAU), 0);
    pen.blob(color, [[-0.16, -0.74], [0.16, -0.74], [0.22, -0.5], [0.08, -0.42], [0, -0.5], [-0.1, -0.4], [-0.22, -0.52]], 0.035);
    for (const [x, y] of [[-0.09, -0.6], [0.08, -0.56]]) pen.disc(second, x, y, 0.04);
  } else if (mood === 'turned') {
    pen.disc(line, 0, -0.72, 0.09, 0.075);
    // Which way up?
    for (const s of [-1, 1]) {
      pen.arc(line, 0.12, 0, 0.26, 0.36, s < 0 ? 2.4 : -0.75, s < 0 ? 3.9 : 0.75);
      pen.arc(look.pale, 0.06, 0, 0.26, 0.36, s < 0 ? 2.4 : -0.75, s < 0 ? 3.9 : 0.75);
      pen.at(...polar(0.36, s < 0 ? 3.9 : 0.75, 0, 0.26), 1, (p) => p.poly(look.pale, [[-0.12, 0], [0.12, 0], [0, 0.17]], 0.045), s < 0 ? -2.5 : 0.72);
    }
  } else pen.curve(line, 0.045, [[-0.36, -0.79], [-0.2, -0.7], [0, -0.67], [0.2, -0.7], [0.36, -0.79]]);
  if (mood === 'crowned') {
    pen.poly(gold, [[-0.2, -0.98], [-0.24, -1.24], [-0.11, -1.12], [0, -1.27], [0.11, -1.12], [0.24, -1.24], [0.2, -0.98]], 0.045);
    for (const x of [-0.1, 0, 0.1]) pen.disc(near(look, 355, 0.52), x, -1.03, 0.026);
  } else if (mood === 'glasses') {
    for (const s of [-1, 1]) pen.stroke(line, 0.05, (c) => c.arc(s * 0.335, -1.13, 0.215, s < 0 ? 0 : -0.5 + Math.PI * 0.1, s < 0 ? Math.PI * 1.1 : Math.PI));
    pen.line(line, 0.05, [-0.12, -1.12], [0.12, -1.12]);
  }
}
const single2 = (look: Look, skin: string) => lerpColor(skin, look.single ? look.ink : near(look, 5, 0.58), 0.4);

// ── Lilies ─────────

/** Directions of the eight outer petals, as the outline has them */
const TIPS: readonly Dot[] = [[1.4, -0.42], [0.72, -1.2], [-0.72, -1.2], [-1.4, -0.42], [-1.4, 0.42], [-0.72, 1.2], [0.72, 1.2], [1.4, 0.42]];
const GAPS: readonly Dot[] = [[1.12, -0.98], [0, -0.72], [-1.12, -0.98], [-1.16, 0], [-1.12, 0.98], [0, 0.72], [1.12, 0.98], [1.16, 0]];

const petal = (pen: Pen, color: string, turn: number, from: number, to: number, w: number, rim: number) => pen.at(0, 0, 1, (p) => p.form(color, (c) => {
  c.moveTo(from, 0);
  c.bezierCurveTo(mix(from, to, 0.25), -w, mix(from, to, 0.72), -w * 0.9, to, 0);
  c.bezierCurveTo(mix(from, to, 0.72), w * 0.9, mix(from, to, 0.25), w, from, 0);
}, rim), turn);

function lily(pen: Pen, pond: Pond, k: number, own: readonly number[], guest: number) {
  const { look, line, gold, petals, patterns } = pond;
  const outer = petals[wrap(k, petals.length)];
  const other = petals[wrap(k + 1 + Math.floor(own[0] * 3), petals.length)];
  const mark = distinct(outer, [deep(look, outer, 0.45), look.pale, other], 60);
  const seam = deep(look, outer, 0.55);
  const kind = own[1] < patterns ? 1 + Math.floor(own[2] * 6) : 0;
  pen.form(outer, lilyOutline, 0);
  if (pen.pixel < 9) {
    pen.disc(light(look, outer, 0.5), 0, 0, 0.5);
    pen.disc(gold, 0, 0, 0.2);
    return;
  }
  pen.clip(lilyOutline, () => {
    if (kind === 1) for (const [i, [x, y]] of TIPS.entries()) if (i % 2) pen.at(0, 0, 1, (p) => p.facet(light(look, outer, 0.4), [0, 0], GAPS[i], [x * 1.3, y * 1.3], GAPS[wrap(i + 1, 8)]));
    if (kind === 2) for (const r of [1.42, 1.18]) pen.stroke(mark, 0.075, (c) => c.arc(0, 0, r, 0, TAU));
    if (kind === 3) for (const [x, y] of TIPS) for (const [t, s, r] of [[0.9, 0, 0.06], [0.76, 0.11, 0.045], [0.76, -0.11, 0.045], [0.63, 0, 0.045]]) pen.disc(mark, x * t - y * s, y * t + x * s, r);
    if (kind === 4) for (const [x, y] of TIPS) for (const s of [-0.13, 0, 0.13]) pen.limb(mark, [[x * 0.45, y * 0.45], [x * 0.92 - y * s, y * 0.92 + x * s]], [0.012, 0.028], 0);
    if (kind === 5) for (const [x, y] of TIPS) { pen.disc(light(look, outer, 0.45), x, y, 0.3); pen.disc(other, x, y, 0.13); }
    if (kind === 6) for (const [x, y] of TIPS) pen.form(mark, (c) => heartTrace(c, x * 0.8, y * 0.8 - 0.05, 0.1), 0);
  });
  for (const [x, y] of GAPS) pen.line(seam, 0.045, [x * 0.35, y * 0.35], [x * 0.97, y * 0.97]);
  if (kind === 0) for (const [x, y] of TIPS) pen.line(mark, 0.032, [x * 0.55, y * 0.55], [x * 0.84, y * 0.84]);
  const [middle, inner] = [light(look, outer, 0.26), light(look, outer, 0.66)];
  for (const [x, y] of TIPS) petal(pen, middle, Math.atan2(y, x), 0.1, 1.0, 0.27, 0.045);
  for (const [x, y] of TIPS) if (pen.pixel > 40) pen.line(deep(look, middle, 0.25), 0.025, [x * 0.36, y * 0.36], [x * 0.6, y * 0.6]);
  for (const [i, [x, y]] of GAPS.entries()) petal(pen, inner, Math.atan2(y, x), 0.05, i % 2 ? 0.62 : 0.72, 0.19, 0.04);
  if (guest === 1) { // A bee has moved in
    pen.ball(gold, 0, 0.02, 0.27, 0.21, 0, 0.045);
    pen.clip((c) => c.ellipse(0, 0.02, 0.27, 0.21, 0, 0, TAU), () => { for (const x of [-0.1, 0.05]) pen.flat(line, x, -0.3, 0.075, 0.6); });
    for (const s of [-1, 1]) pen.ball(look.pale, -0.04 + s * 0.08, -0.2, 0.1, 0.15, s * 0.5, 0.035);
    pen.arc(line, 0.03, 0.19, 0, 0.035, 0.1, Math.PI - 0.1);
  } else if (guest === 2) { // Someone very small has a bath
    const skin = pond.frogs[wrap(k + 1, pond.frogs.length)];
    pen.disc(near(look, 195, 0.66), 0, 0, 0.32, 0.29);
    pen.at(0, 0.02, 0.2, (p) => {
      for (const s of [-1, 1]) p.ball(skin, s * 0.5, -0.62, 0.42, 0.42, 0, 0.16);
      p.ball(skin, 0, 0, 1.05, 0.78, 0, 0.16);
      for (const s of [-1, 1]) p.arc(line, 0.17, s * 0.5, -0.66, 0.2, Math.PI + 0.1, TAU - 0.1);
      p.arc(line, 0.15, 0, -0.08, 0.5, 0.3, Math.PI - 0.3);
    });
  } else {
    pen.ball(gold, 0, 0, 0.21, undefined, 0, 0.045);
    for (let i = 0; i < 9; i++) pen.disc(deep(look, gold, 0.4), ...polar(0.13, (i / 9) * TAU), 0.028);
    pen.disc(deep(look, gold, 0.4), 0, 0, 0.035);
  }
}

// scheme-mode: semantic — frogs take the strong colours, lilies the light ones, and one dark line runs between them
export const frogAndLilyTiles: PatternGenerator = {
  name: 'frog-and-lily-tiles',
  displayName: 'Frog and Lily Tiles',
  description:
    'Frogs and water lilies fill the whole pond without a drop of water left: each frog is the edge of four flowers, one has turned around, one eats his own pattern, and a very small one uses the seam as a path.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const frogSize = getParam(options, paramDefs, 'frogSize');
    const lilyPatterns = getParam(options, paramDefs, 'lilyPatterns');
    const life = getParam(options, paramDefs, 'pond');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.152, 21) * frogSize;
    const [slideX, slideY, lean, firstFrog, firstLily, firstMood] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.05);
    const tone = toner(look);

    const line = lerpColor(ink, brights[0], 0.1);
    const pond: Pond = {
      look,
      line,
      gold: single ? toned(look, brights[0], 0.8) : near(look, 44, 0.78),
      frogs: single ? [0.32, 0.5, 0.24, 0.42].map((level) => toned(look, brights[0], level)) : [tone(140, 0.44, 0.42), tone(175, 0.42, 0.4), tone(28, 0.54, 0.5), tone(95, 0.5, 0.46), tone(215, 0.4, 0.42), tone(5, 0.48, 0.46), tone(280, 0.42, 0.42), tone(155, 0.32, 0.32)],
      petals: single ? [0.78, 0.66, 0.88, 0.72].map((level) => toned(look, brights[0], level)) : [near(look, 335, 0.7), lerpColor(pale, near(look, 335, 0.8), 0.14), near(look, 44, 0.82), near(look, 285, 0.66), near(look, 10, 0.68), near(look, 210, 0.7), near(look, 25, 0.76)],
      patterns: lilyPatterns,
      life,
    };
    if (!night && !single) pond.petals = pond.petals.map((color) => light(look, color, 0.08));

    const turn = (lean - 0.5) * 0.7;
    ctx.rotate(turn);
    const [cos, sin] = [Math.cos(turn), Math.abs(Math.sin(turn))];
    const [spanX, spanY] = [halfX * cos + halfY * sin, halfY * cos + halfX * sin];
    const [offX, offY] = [(slideX - 0.5) * 4, (slideY - 0.5) * 4];
    const [c0, c1] = span(spanX, offX, 2);
    const [r0, r1] = span(spanY, offY, 2);
    const MOODS: readonly Mood2[] = ['awake', 'crowned', 'sleeps', 'turned', 'awake', 'sings', 'eats', 'glasses', 'sleeps', 'awake', 'sings'];
    const walkers: (() => void)[] = [];
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
      const [x, y] = [offX + col * 2, offY + row * 2];
      // Outside of the turned picture
      const [px, py] = [x * Math.cos(turn) - y * Math.sin(turn), x * Math.sin(turn) + y * Math.cos(turn)];
      if (Math.abs(px) > halfX + 1.8 || Math.abs(py) > halfY + 1.8) continue;
      const own = rolls(cellAt(col, row), 8);
      const half = Math.floor((col + row) / 2);
      if (wrap(col + row, 2)) {
        const mood = MOODS[wrap(half + row * 4 + Math.floor(firstMood * MOODS.length), MOODS.length)];
        pen.at(x, y, 1, (p) => frog(p, pond, half + row * 3 + Math.floor(firstFrog * 8), mood, own), mood === 'turned' ? Math.PI : 0);
        // On the way along the seam
        if (own[4] < life * 0.42 && unit > 30) walkers.push(() => {
          const s = own[5] < 0.5 ? -1 : 1;
          pen.at(x + s * 0.63, y + 0.08, 0.36, (p) => {
            const skin = distinct(pond.frogs[wrap(half + row * 3 + Math.floor(firstFrog * 8), pond.frogs.length)], [pond.frogs[wrap(half + 2, pond.frogs.length)], pond.gold, pale], 70);
            const rim = 0.09;
            // Stick and bundle
            p.limb(pond.gold, [[-0.5, -0.86], [0.3, -0.42]], [0.03], rim);
            p.ball(pond.petals[wrap(half, pond.petals.length)], -0.56, -0.76, 0.2, 0.2, 0, rim);
            p.limb(skin, [[-0.14, -0.2], [-0.34, -0.12], [-0.2, 0.06]], [0.1, 0.08, 0.05], rim);
            p.limb(skin, [[0.06, -0.2], [0.22, -0.1], [0.14, 0.08], [0.3, 0.08]], [0.09, 0.07, 0.05, 0.05], rim);
            p.blob(skin, [[-0.24, -0.2], [-0.16, -0.52], [0.12, -0.6], [0.26, -0.34], [0.1, -0.12]], rim);
            p.ball(skin, 0.2, -0.86, 0.17, 0.17, 0, rim);
            p.ball(skin, 0.2, -0.62, 0.33, 0.24, 0, rim);
            p.disc(line, 0.26, -0.87, 0.06, 0.075);
            p.curve(line, 0.05, [[0.12, -0.55], [0.3, -0.5], [0.48, -0.6]]);
            p.limb(skin, [[0.06, -0.38], [0.24, -0.34], [0.28, -0.46]], [0.06, 0.05, 0.05], rim);
          }, 0, s < 0);
        });
      } else {
        const guest = own[4] < life * 0.24 ? 1 : own[4] > 1 - life * 0.2 ? 2 : 0;
        pen.at(x, y, 1, (p) => lily(p, pond, half * 2 + row * 3 + Math.floor(firstLily * 7), own, guest), own[6] < 0.5 && !guest ? Math.PI : 0);
      }
    }
    // One dark line between all of them
    const wide = Math.max(0.085, 1.6 / unit);
    pen.stroke(line, wide, (c) => {
      for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
        if (!wrap(col + row, 2)) continue;
        const [x, y] = [offX + col * 2, offY + row * 2];
        for (const edge of FROG_EDGES) {
          c.moveTo(x + edge[0][0], y + edge[0][1]);
          along(c, mapped(edge, (ex, ey) => [x + ex, y + ey]));
        }
      }
    });
    for (const walk of walkers) walk();
    ctx.restore();
  },
};
