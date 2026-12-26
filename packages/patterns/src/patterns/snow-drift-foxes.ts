import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'foxSize', label: 'Fox Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'drifts', label: 'Drifts (flat to steep)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'below', label: 'Mouse Rooms Below', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const nth = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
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
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  return {
    bg,
    ink,
    pale,
    brights: single ? [0.62, 0.34, 0.8].map((by) => lerpColor(ink, pale, by)) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span, 0, 1);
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

interface Coat {
  fur: string;
  bib: string;
  sock: string;
}

interface Kit {
  look: Look;
  coats: Coat[];
  brights: string[];
  snow: string;
  side: string;
  warm: string;
  wood: string;
  mouse: string;
  glow: string;
}

type Mood = 'open' | 'shut' | 'wide';

// ── Foxes, about one unit long, they look to the right ─────────

function sideHead(pen: Pen, { fur, bib, sock }: Coat, mood: Mood) {
  const { look } = pen;
  pen.poly(deep(look, fur, 0.25), [[-0.01, -0.09], [0.05, -0.29], [0.11, -0.08]]);
  pen.blob(fur, [[-0.15, 0.01], [-0.09, -0.12], [0.05, -0.135], [0.15, -0.06], [0.29, 0.0], [0.315, 0.05], [0.2, 0.1], [0.04, 0.14], [-0.11, 0.11]]);
  pen.blob(bib, [[0.3, 0.045], [0.16, 0.02], [0.05, 0.02], [-0.06, 0.09], [0.04, 0.13], [0.2, 0.095]], 0);
  pen.poly(fur, [[-0.13, -0.05], [-0.1, -0.29], [0.03, -0.11]]);
  pen.facet(sock, [-0.095, -0.1], [-0.093, -0.22], [-0.02, -0.12]);
  pen.disc(sock, 0.31, 0.02, 0.03, 0.025);
  if (mood === 'shut') pen.arc(sock, 0.02, 0.1, -0.05, 0.03, 0.1, Math.PI - 0.1);
  else pen.disc(sock, 0.1, -0.035, mood === 'wide' ? 0.03 : 0.022, mood === 'wide' ? 0.034 : 0.026);
}

function frontHead(pen: Pen, { fur, bib, sock }: Coat, mood: Mood) {
  const { look } = pen;
  for (const side of [-1, 1]) {
    pen.poly(fur, [[side * 0.17, -0.05], [side * 0.18, -0.31], [side * 0.03, -0.14]]);
    pen.facet(sock, [side * 0.145, -0.11], [side * 0.157, -0.23], [side * 0.07, -0.145]);
  }
  pen.blob(fur, [[-0.2, -0.01], [-0.13, -0.14], [0, -0.16], [0.13, -0.14], [0.2, -0.01], [0.12, 0.09], [0.035, 0.17], [-0.035, 0.17], [-0.12, 0.09]]);
  for (const side of [-1, 1]) {
    pen.blob(bib, [[side * 0.19, 0.0], [side * 0.09, 0.015], [side * 0.025, 0.09], [side * 0.012, 0.165], [side * 0.11, 0.09]], 0);
    if (mood === 'shut') pen.arc(sock, 0.02, side * 0.075, -0.02, 0.032, 0.15, Math.PI - 0.15);
    else {
      const r = mood === 'wide' ? 0.032 : 0.025;
      pen.disc(sock, side * 0.075, -0.015, r, r * 1.15);
      pen.disc(look.pale, side * 0.075 + 0.009, -0.026, r * 0.32);
    }
  }
  pen.disc(sock, 0, 0.145, 0.034, 0.026);
}

/** A tail from its root, `turn` is where it points, `sway` bends the tip */
function brush(pen: Pen, { fur, bib }: Coat, x: number, y: number, turn: number, sway = 0.25, long = 0.56) {
  pen.at(x, y, long / 0.56, (p) => {
    const outline: Dot[] = [[0, -0.03], [0.14, -0.1], [0.32, -0.12 + sway * 0.12], [0.47, -0.07 + sway * 0.3], [0.58, sway * 0.5], [0.45, 0.08 + sway * 0.32], [0.3, 0.11 + sway * 0.14], [0.13, 0.08], [0, 0.03]];
    p.blob(fur, outline);
    p.clip((c) => traceSmooth(c, outline), () => p.blob(bib, [[0.7, -0.2], [0.42, -0.2], [0.44, -0.04 + sway * 0.2], [0.37, 0.02 + sway * 0.2], [0.45, 0.08 + sway * 0.25], [0.4, 0.3], [0.7, 0.4]], 0));
  }, turn);
}

/** A leg with a dark sock */
function leg(pen: Pen, { fur, sock }: Coat, points: readonly Dot[], far = false, thick = 0.06) {
  const color = far ? deep(pen.look, fur, 0.25) : fur;
  const last = points[points.length - 1];
  pen.limb(color, points, [thick * 1.25, thick * 0.75, thick * 0.6]);
  pen.limb(sock, [between(last, points[points.length - 2], 0.45), last], [thick * 0.72, thick * 0.66], 0);
}

type Fox = (pen: Pen, kit: Kit, coat: Coat, id: number) => void;

/** Everything under the snow is hidden, and a soft rim with flying crumbs closes the hole */
function buried(pen: Pen, kit: Kit, wide: number, draw: () => void) {
  pen.clip((c) => c.rect(-2, -2, 4, 2.06), draw);
  const lumps = [[-1.25, 0.07, 0.07], [-0.75, 0.05, 0.1], [-0.15, 0.07, 0.11], [0.45, 0.05, 0.1], [1.05, 0.07, 0.08]] as const;
  for (const [x, y, r] of lumps) pen.form(kit.snow, (c) => c.arc(x * wide, y, r, Math.PI, TAU), 0.024, deep(pen.look, kit.side, 0.15));
  for (const [x, y, r] of lumps) pen.disc(kit.snow, x * wide, y + 0.015, r, r);
  for (const [x, y, r] of [[-1.5, -0.2, 0.024], [-1.0, -0.32, 0.034], [1.05, -0.28, 0.03], [1.55, -0.16, 0.022], [-1.8, -0.06, 0.018], [1.8, -0.33, 0.016]] as const) pen.ball(kit.snow, x * wide, y, r, r, 0, 0.014);
}

const DOWN = Math.PI / 2;

const FOXES = {
  /** Only the tail looks out */
  tail: (pen, kit, coat) => {
    buried(pen, kit, 0.17, () => brush(pen, coat, 0, 0.14, -DOWN - 0.12, 0.35, 0.74));
  },
  /** Head first up to the hips, the back legs kick */
  legs: (pen, kit, coat) => buried(pen, kit, 0.22, () => {
    leg(pen, coat, [[0.05, -0.2], [0.2, -0.4], [0.14, -0.58]], true);
    brush(pen, coat, -0.06, -0.3, -DOWN - 0.75, 0.3);
    pen.limb(coat.fur, [[0.0, 0.2], [0.01, -0.1], [-0.02, -0.26]], [0.17, 0.165, 0.13]);
    leg(pen, coat, [[-0.02, -0.22], [0.08, -0.46], [-0.06, -0.62]]);
  }),
  /** In the air, at the top of the curve */
  dive: (pen, kit, coat) => {
    leg(pen, coat, [[-0.24, -0.62], [-0.4, -0.54], [-0.52, -0.64]], true);
    leg(pen, coat, [[0.2, -0.62], [0.22, -0.46], [0.33, -0.36]], true);
    brush(pen, coat, -0.28, -0.7, Math.PI + 0.35, -0.35);
    pen.limb(coat.fur, [[-0.28, -0.66], [-0.08, -0.79], [0.14, -0.72], [0.27, -0.55]], [0.115, 0.125, 0.13, 0.1]);
    pen.limb(coat.bib, [[0.02, -0.67], [0.14, -0.62], [0.22, -0.51]], [0.02, 0.035, 0.04], 0);
    leg(pen, coat, [[-0.27, -0.62], [-0.36, -0.47], [-0.5, -0.5]]);
    leg(pen, coat, [[0.14, -0.62], [0.12, -0.46], [0.23, -0.36]]);
    pen.at(0.35, -0.43, 1, (p) => sideHead(p, coat, 'shut'), 1.05);
    for (const [x, y] of [[-0.62, -0.3], [-0.5, -0.24], [-0.36, -0.2]] as const) pen.disc(kit.snow, x, y, 0.022);
  },
  /** Just off the ground */
  rise: (pen, kit, coat) => {
    leg(pen, coat, [[-0.18, -0.3], [-0.3, -0.18], [-0.44, -0.04]], true);
    leg(pen, coat, [[0.16, -0.6], [0.32, -0.6], [0.34, -0.48]], true);
    brush(pen, coat, -0.26, -0.32, Math.PI - 0.15, 0.3);
    pen.limb(coat.fur, [[-0.22, -0.3], [-0.04, -0.46], [0.15, -0.64]], [0.12, 0.125, 0.115]);
    pen.limb(coat.bib, [[0.06, -0.47], [0.2, -0.58]], [0.03, 0.045], 0);
    leg(pen, coat, [[-0.22, -0.27], [-0.2, -0.12], [-0.36, 0.02]]);
    leg(pen, coat, [[0.13, -0.56], [0.27, -0.5], [0.27, -0.38]]);
    pen.at(0.26, -0.76, 1, (p) => sideHead(p, coat, 'wide'), -0.1);
    for (const [x, y] of [[-0.5, -0.12], [-0.4, -0.18], [-0.22, 0.0]] as const) pen.disc(kit.snow, x, y, 0.022);
  },
  /** Stands still and listens to the floor */
  listen: (pen, kit, coat) => {
    brush(pen, coat, -0.28, -0.36, Math.PI - 0.5, 0.4);
    leg(pen, coat, [[-0.2, -0.32], [-0.24, -0.16], [-0.16, 0.03]], true);
    leg(pen, coat, [[0.24, -0.34], [0.26, -0.15], [0.25, 0.03]], true);
    pen.limb(coat.fur, [[-0.24, -0.35], [0, -0.38], [0.2, -0.42]], [0.12, 0.115, 0.125]);
    pen.blob(coat.bib, [[0.2, -0.5], [0.33, -0.42], [0.26, -0.26], [0.14, -0.3]], 0);
    leg(pen, coat, [[-0.26, -0.32], [-0.32, -0.16], [-0.26, 0.05]]);
    leg(pen, coat, [[0.18, -0.32], [0.17, -0.15], [0.17, 0.05]]);
    pen.at(0.3, -0.56, 1, (p) => frontHead(p, coat, 'open'), 0.62);
    for (const r of [0.08, 0.14]) pen.arc(kit.side, 0.018, 0.5, -0.02, r, Math.PI * 1.15, Math.PI * 1.85);
  },
  /** Rump up, ready to go */
  crouch: (pen, _kit, coat) => {
    brush(pen, coat, -0.26, -0.4, Math.PI + 0.9, 0.35);
    leg(pen, coat, [[-0.2, -0.34], [-0.13, -0.16], [-0.2, 0.02]], true);
    pen.limb(coat.fur, [[-0.24, -0.36], [-0.02, -0.29], [0.18, -0.16]], [0.13, 0.12, 0.105]);
    leg(pen, coat, [[-0.24, -0.32], [-0.18, -0.16], [-0.27, 0.05]]);
    leg(pen, coat, [[0.16, -0.1], [0.27, 0.01], [0.42, 0.03]]);
    pen.at(0.3, -0.2, 1, (p) => sideHead(p, coat, 'wide'), 0.1);
  },
  /** Sits with what it caught */
  glove: (pen, kit, coat, id) => {
    const wool = nth(kit.brights, id + 1);
    brush(pen, coat, -0.12, -0.05, Math.PI + 0.25, -0.5);
    pen.blob(coat.fur, [[-0.06, -0.52], [0.1, -0.5], [0.16, -0.25], [0.13, 0.03], [-0.16, 0.04], [-0.24, -0.1], [-0.18, -0.3]]);
    pen.blob(coat.bib, [[0.0, -0.46], [0.12, -0.44], [0.14, -0.26], [0.05, -0.2], [-0.01, -0.3]], 0);
    for (const x of [0.02, 0.12]) leg(pen, coat, [[x, -0.26], [x, -0.1], [x + 0.02, 0.03]], false, 0.05);
    pen.arc(deep(pen.look, coat.fur, 0.6), 0.016, -0.09, -0.02, 0.11, Math.PI * 1.1, Math.PI * 1.8);
    pen.at(0.07, -0.6, 1, (p) => {
      frontHead(p, coat, 'shut');
      p.at(0.02, 0.19, 1, (q) => {
        q.limb(wool, [[-0.04, 0.05], [-0.13, 0.05]], [0.03, 0.028]);
        q.blob(wool, [[-0.06, -0.01], [0.06, -0.01], [0.08, 0.1], [0.05, 0.2], [-0.03, 0.2], [-0.07, 0.1]]);
        q.box(distinct(wool, [q.look.pale, q.look.ink]), -0.075, -0.05, 0.15, 0.06, 0.02);
      }, 0.15);
    }, -0.12);
  },
  /** Comes up again with a hat of snow */
  pop: (pen, kit, coat) => buried(pen, kit, 0.2, () => {
    pen.limb(coat.fur, [[0, 0.16], [0, -0.06]], [0.15, 0.13]);
    pen.blob(coat.bib, [[-0.08, -0.05], [0.08, -0.05], [0.07, 0.14], [-0.07, 0.14]], 0);
    pen.at(0, -0.2, 1.05, (p) => {
      frontHead(p, coat, 'wide');
      p.form(kit.snow, (c) => {
        c.moveTo(-0.13, -0.12);
        c.quadraticCurveTo(-0.12, -0.27, 0, -0.27);
        c.quadraticCurveTo(0.13, -0.27, 0.13, -0.12);
        c.quadraticCurveTo(0.06, -0.08, 0.03, -0.12);
        c.quadraticCurveTo(-0.03, -0.07, -0.13, -0.12);
        c.closePath();
      }, 0.018, kit.side);
    });
  }),
} satisfies Record<string, Fox>;

// ── The house of the mice ─────────

function mouse(pen: Pen, { mouse: fur, look }: Kit, cloth: string, sleeps = false) {
  pen.curve(deep(look, fur, 0.4), 0.014, [[-0.07, -0.02], [-0.16, 0.0], [-0.19, -0.08]]);
  pen.blob(cloth, [[-0.06, 0], [-0.075, -0.09], [0, -0.16], [0.07, -0.08], [0.06, 0]], 0.014);
  pen.ball(fur, -0.045, -0.235, 0.042, 0.042, 0, 0.014);
  pen.blob(fur, [[-0.065, -0.18], [-0.02, -0.245], [0.05, -0.225], [0.115, -0.165], [0.04, -0.13], [-0.04, -0.13]], 0.014);
  pen.ball(fur, 0.01, -0.25, 0.046, 0.046, 0, 0.014);
  pen.disc(lerpColor(fur, near(look, 5, 0.6), 0.45), 0.01, -0.25, 0.026);
  pen.disc(look.ink, 0.115, -0.168, 0.014);
  if (sleeps) pen.arc(look.ink, 0.012, 0.05, -0.19, 0.016, 0.1, 3);
  else pen.disc(look.ink, 0.05, -0.19, 0.012);
}

/** A hall in the snow, 0.9 wide */
function room(pen: Pen, kit: Kit, kind: number, id: number) {
  const { look, wood, glow } = kit;
  const [a, b] = [nth(kit.brights, id), nth(kit.brights, id + 1)];
  const hall = (c: Ctx, more = 0) => {
    c.moveTo(-0.43 - more, 0.04 + more);
    c.bezierCurveTo(-0.52 - more, -0.3 - more, -0.25, -0.42 - more, 0, -0.42 - more);
    c.bezierCurveTo(0.27, -0.42 - more, 0.52 + more, -0.3 - more, 0.43 + more, 0.04 + more);
    c.quadraticCurveTo(0, 0.09 + more, -0.43 - more, 0.04 + more);
    c.closePath();
  };
  pen.form(lerpColor(kit.snow, look.pale, 0.6), (c) => hall(c, 0.035), 0.022, kit.side);
  pen.form(kit.warm, hall, 0.014, deep(look, kit.warm, 0.5));
  pen.clip(hall, () => {
    pen.disc(glow, 0, -0.27, 0.2);
    pen.flat(lerpColor(kit.warm, wood, 0.55), -0.6, -0.0, 1.2, 0.2);
  });
  pen.line(wood, 0.014, [0, -0.41], [0, -0.33]);
  pen.poly(a, [[-0.055, -0.28], [0.055, -0.28], [0.025, -0.34], [-0.025, -0.34]], 0.014);
  pen.disc(look.pale, 0, -0.272, 0.022, 0.014);
  if (kind === 0) {
    // Tea
    pen.box(wood, -0.12, -0.12, 0.24, 0.026, 0.01, 0.014);
    for (const x of [-0.08, 0.08]) pen.line(wood, 0.024, [x, -0.09], [x, 0.0]);
    pen.ball(b, 0.0, -0.165, 0.045, 0.038, 0, 0.014);
    pen.line(b, 0.018, [0.04, -0.165], [0.075, -0.19]);
    for (const x of [-0.02, 0.02]) pen.curve(withAlpha(look.pale, 0.9), 0.01, [[x, -0.215], [x + 0.012, -0.235], [x, -0.255]]);
    for (const side of [-1, 1]) pen.at(side * 0.24, 0.01, 1, (p) => {
      mouse(p, kit, side > 0 ? a : b);
      p.box(look.pale, 0.075, -0.115, 0.05, 0.042, 0.012, 0.012);
      p.limb(kit.mouse, [[0.03, -0.1], [0.075, -0.09]], [0.014, 0.012], 0.01);
    }, 0, side > 0);
  } else if (kind === 1) {
    // Bed, and a neighbour who listens to the ceiling
    pen.box(wood, -0.34, -0.17, 0.03, 0.18, 0.01, 0.014);
    pen.box(wood, -0.05, -0.11, 0.03, 0.12, 0.01, 0.014);
    pen.box(look.pale, -0.31, -0.13, 0.11, 0.06, 0.03, 0.012);
    pen.at(-0.23, 0.045, 0.85, (p) => mouse(p, kit, a, true));
    pen.box(b, -0.31, -0.085, 0.27, 0.085, [0.04, 0.03, 0, 0], 0.014);
    for (const x of [-0.24, -0.16, -0.08]) pen.disc(light(look, b, 0.6), x, -0.045, 0.016);
    pen.at(0.22, 0.01, 1, (p) => mouse(p, kit, a), -0.3, true);
    pen.line(wood, 0.016, [0.12, -0.24], [0.06, -0.32]);
  } else {
    // Stove and soup
    pen.box(lerpColor(look.ink, wood, 0.3), -0.33, -0.15, 0.17, 0.16, 0.02, 0.014);
    pen.disc(glow, -0.245, -0.06, 0.035);
    pen.line(lerpColor(look.ink, wood, 0.3), 0.034, [-0.3, -0.16], [-0.3, -0.33]);
    pen.box(a, -0.27, -0.21, 0.1, 0.06, [0, 0, 0.03, 0.03], 0.014);
    pen.at(-0.07, 0.01, 1, (p) => mouse(p, kit, b), 0, true);
    pen.box(wood, 0.13, -0.17, 0.2, 0.02, 0.005, 0.012);
    for (const [k, x] of [0.165, 0.23, 0.295].entries()) pen.ball(nth(kit.brights, id + k), x, -0.2, 0.026, 0.03, 0, 0.012);
    pen.at(0.23, 0.01, 0.75, (p) => mouse(p, kit, a), 0, k0(id));
  }
}

const k0 = (id: number) => id % 2 === 0;

function birch(pen: Pen, kit: Kit, bark: string, tall: number, id: number) {
  const { look } = kit;
  const dark = lerpColor(look.ink, kit.side, 0.15);
  for (const [t, side, long] of [[0.5, 1, 0.24], [0.62, -1, 0.26], [0.76, 1, 0.2], [0.88, -1, 0.15]] as const) {
    const y = -tall * t;
    pen.curve(dark, 0.016, [[0, y], [side * long * 0.5, y - long * 0.55], [side * long, y - long * 0.7]]);
    pen.curve(dark, 0.011, [[side * long * 0.5, y - long * 0.55], [side * long * 0.62, y - long * 0.95]]);
  }
  pen.poly(bark, [[-0.042, 0.4], [-0.03, -tall * 0.6], [-0.008, -tall * 1.08], [0.008, -tall * 1.08], [0.028, -tall * 0.6], [0.042, 0.4]], 0.016);
  for (let i = 0; i < 6; i++) pen.line(dark, 0.018, [i % 2 ? -0.03 : 0.006, -tall * (0.02 + i * 0.145)], [i % 2 ? -0.004 : 0.028, -tall * (0.02 + i * 0.145) + 0.008]);
  if (id % 3 === 0) {
    // Somebody small watches
    pen.ball(nth(kit.brights, id), 0.14, -tall * 0.5 - 0.17, 0.05, 0.045, 0, 0.014);
    pen.disc(look.ink, 0.165, -tall * 0.5 - 0.18, 0.01);
    pen.facet(kit.glow, [0.185, -tall * 0.5 - 0.175], [0.215, -tall * 0.5 - 0.165], [0.185, -tall * 0.5 - 0.155]);
  }
}

/** Height of the snow on a drift, 0 on its crest */
const surface = (x: number, half: number, bend: number) => 0.98 * Math.min(1, Math.abs(x - 0.06) / half) ** bend;

type Place = readonly [Fox, number, number, number, boolean?];

/** Who is on one drift: fox, place, size */
const SCENES: readonly (readonly Place[])[] = [
  [[FOXES.dive, 0.0, 0, 1]],
  [[FOXES.tail, 0.52, 0, 0.9], [FOXES.listen, -0.18, 0.04, 0.86]],
  [[FOXES.glove, 0.08, 0.03, 0.98]],
  [[FOXES.rise, -0.02, 0.03, 1]],
  [[FOXES.legs, 0.36, 0, 0.94], [FOXES.pop, -0.32, 0, 0.82]],
  [[FOXES.listen, 0.02, 0.03, 0.98]],
  [[FOXES.crouch, -0.2, 0.02, 0.86], [FOXES.tail, 0.52, 0, 0.8]],
  [[FOXES.pop, 0.08, 0, 1.05]],
  [[FOXES.dive, -0.2, 0, 0.84], [FOXES.legs, 0.6, 0, 0.6]],
];

// scheme-mode: semantic
export const snowDriftFoxes: PatternGenerator = {
  name: 'snow-drift-foxes',
  displayName: 'Snow Drift Foxes',
  description: 'Foxes dive nose first into snow that lies like waves: a tail looks out, one is in the air, one listens with the head on one side, one has caught a glove, and in a warm hall below the mice drink tea',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const foxSize = getParam(options, paramDefs, 'foxSize');
    const drifts = getParam(options, paramDefs, 'drifts');
    const below = getParam(options, paramDefs, 'below');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.315, 56);
    const [slideX, slideY, firstScene, firstCoat, strideRoll] = rolls(forkRand(rand), 5);
    const sceneAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // ── Colours
    const level = (day: number, dark: number) => (night ? dark : day);
    const blue = (at: number) => near(look, 215, at);
    const snow = night ? lerpColor(blue(0.62), pale, 0.12) : lerpColor(blue(0.96), pale, 0.6);
    const side = blue(level(0.72, 0.42));
    const haze = [blue(level(0.87, 0.34)), blue(level(0.8, 0.26))];
    const orange = near(look, 20, level(0.58, 0.64));
    const bib = toned(look, lerpColor(pale, near(look, 40, 0.8), 0.1), level(0.98, 0.95));
    const sock = lerpColor(ink, orange, 0.08);
    const kit: Kit = {
      look, snow, side,
      coats: [{ fur: orange, bib, sock }, { fur: single ? toned(look, orange, level(0.68, 0.76)) : lerpColor(near(look, 20, level(0.66, 0.72)), near(look, 42, level(0.72, 0.78)), 0.5), bib, sock }, { fur: near(look, 8, level(0.5, 0.58)), bib, sock }, { fur: single ? toned(look, brights[0], level(0.4, 0.8)) : lerpColor(ink, pale, level(0.24, 0.86)), bib, sock }],
      brights: single ? [0.5, 0.75, 0.35].map((by) => toned(look, brights[0], by)) : brights.map((color) => toned(look, color, 0.6)),
      warm: near(look, 38, level(0.8, 0.72)),
      glow: near(look, 48, 0.92),
      wood: near(look, 26, 0.42),
      mouse: lerpColor(near(look, 30, 0.62), pale, 0.25),
    };

    // ── Rows of drifts, each in front of the one above
    const [across, down] = [1.86, 1.26];
    const [offX, offY] = [(slideX - 0.5) * across, 0.35 + (slideY - 0.5) * 0.5];
    const bend = mix(2.8, 1.65, drifts);
    const half = across * 0.82;
    const stride = pick([1, 2, 4, 5], strideRoll);
    const [from, to] = [Math.floor((-halfX - offX) / across) - 2, Math.ceil((halfX - offX) / across) + 1];
    const first = Math.floor((-halfY - offY) / down) - 1;
    pen.flat(haze[1], -halfX, -halfY, halfX * 2, halfY * 2);
    for (let row = first; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const cells = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const own = rolls(sceneAt(row, col), 7);
        return { x: offX + (col + wrapIndex(row, 2) * 0.5) * across, own, lift: (wrapIndex(col, 2) ? 0.12 : 0) + own[0] * 0.05, id: col + row * 2 + 60, scene: (col + row * 3) * stride + Math.floor(firstScene * SCENES.length), mirror: own[1] < 0.5 };
      });
      // Low sun and thin birches behind the drifts
      for (const { x, own, lift, id } of cells) {
        const y = ground + lift;
        if (wrapIndex(id, 5) === 2) {
          pen.disc(lerpColor(haze[1], near(look, 34, 0.75), 0.35), x + 0.7, y + 0.1, 0.5);
          pen.disc(near(look, 30, level(0.74, 0.72)), x + 0.7, y + 0.1, 0.37);
        } else if (own[2] < 0.75) {
          pen.at(x + 0.6 + own[3] * 0.1, y + 0.1, 1, (p) => birch(p, kit, night ? lerpColor(pale, side, 0.3) : pale, 0.72 + own[4] * 0.16, id));
          if (own[2] < 0.35) pen.at(x + 0.86, y + 0.16, 1, (p) => birch(p, kit, night ? lerpColor(pale, side, 0.3) : pale, 0.52 + own[3] * 0.14, id + 1));
        }
      }
      // Every second drift lies in front
      for (const layer of [1, 0]) for (const { x, own, lift, id, mirror } of cells) {
        if (wrapIndex(id, 2) !== layer) continue;
        pen.at(x, ground + lift, 1, (p) => {
                    const crest = (from: number, to: number) => Array.from({ length: 13 }, (_, i): Dot => {
            const px = mix(from, to, i / 12);
            return [px, surface(px, half, bend)];
          });
          p.form(snow, (c) => {
            traceSmooth(c, crest(0.06 - half, 0.06 + half), false);
            c.lineTo(half, 1.9);
            c.lineTo(-half, 1.9);
            c.closePath();
          }, 0.024, lerpColor(side, ink, night ? 0.35 : 0.2));
          // The side away from the light
          p.form(side, (c) => {
            traceSmooth(c, crest(0.06, 0.06 + half), false);
            c.lineTo(half * 0.5, 1.5);
            c.bezierCurveTo(half * 0.3, 1.0, half * 0.52, 0.62, half * 0.34, 0.36);
            c.bezierCurveTo(half * 0.24, 0.2, half * 0.22, 0.05, 0.06, 0.012);
            c.closePath();
          }, 0);
          p.curve(haze[0], 0.022, [-0.62, -0.4, -0.12].map((t): Dot => [t * half, surface(t * half, half, bend) + 0.2]));
        }, 0, mirror);
        // The room is cut into the drift
        pen.at(x + (mirror ? 0.2 : -0.2), ground + lift + 0.69, 0.92, (p) => own[5] < below && room(p, kit, wrapIndex(id + row, 3), id), 0, mirror);
      }
      // The lower snow lies in haze, this is the air behind the next row
      for (const [k, tone] of haze.entries()) pen.form(tone, (c) => {
        const wave = across / 3;
        const y = ground + 0.92 + k * 0.17;
        c.moveTo(offX + from * across, y + 2);
        for (let i = from * 3; offX + i * wave < halfX + across; i++) c.quadraticCurveTo(offX + (i - 0.5) * wave, y - 0.1, offX + i * wave, y);
        c.lineTo(halfX + across * 2, y + 2);
        c.closePath();
      }, 0);
      for (const { x, own, lift, id, scene, mirror } of cells) {
        const cast = nth(SCENES, scene);
        pen.at(x, ground + lift, 1, (p) => {
          // Tracks up to the place
          for (let i = 0; i < 6; i++) {
            const t = 0.35 + i * 0.1;
            const px = mix(-1.05, 0.05, t);
            p.disc(side, px, surface(px, half, bend) + 0.08 + (i % 2) * 0.045, 0.026, 0.016, -0.4);
          }
          for (const [k, [fox, fx, fy, size]] of cast.entries()) p.at(fx, surface(fx, half, bend) + fy, size * foxSize * 0.95, (q) => fox(q, kit, nth(kit.coats, wrapIndex(id * 3 + k + Math.floor(firstCoat * 7), 7) === 6 ? 3 : wrapIndex(id + k + Math.floor(firstCoat * 7), 3)), id + k), (own[6] - 0.5) * 0.08);
        }, 0, mirror);
      }
    }
    ctx.restore();
  },
};
