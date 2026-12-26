import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'leafSize', label: 'Leaf Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'inkTexture', label: 'Ink Texture', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'animals', label: 'Animals', min: 0.5, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Paint = string | CanvasGradient;
type Trace = (ctx: Ctx) => void;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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
  form(color: Paint, trace: Trace, rim = this.rim, edge?: string) {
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
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number, edge?: string) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim, edge);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
      edge,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim, edge);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number, edge?: string) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim, edge);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim, edge?: string) {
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
    if (rim > 0) paint(edge ?? deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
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
  clip(trace: Trace, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}
// ── Tones ─────────

/** The colours a scene is painted with: palette colours near a hue, or steps of the single one */
function huesOf(look: Look) {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const tone = (hue: number, level: number, mono: number) => (single ? by(mono) : near(look, hue, level));
  const white = lerpColor(pale, '#ffffff', single ? 0 : 0.45);
  const brown = single ? by(0.32) : lerpColor(near(look, 24, 0.36), ink, 0.12);
  return {
    white,
    line: lerpColor(ink, tone(20, 0.2, 0.1), 0.25),
    red: tone(4, 0.5, 0.42),
    orange: single ? by(0.66) : lerpColor(near(look, 8, 0.54), near(look, 46, 0.72), 0.5),
    gold: tone(44, 0.7, 0.78),
    green: tone(152, 0.42, 0.36),
    leaf: tone(130, 0.54, 0.54),
    blue: tone(212, 0.4, 0.28),
    sky: lerpColor(tone(205, 0.72, 0.84), white, single ? 0 : 0.2),
    plum: tone(310, 0.42, 0.48),
    rose: tone(352, 0.7, 0.72),
    brown,
    sand: lerpColor(tone(38, 0.8, 0.88), white, single ? 0 : 0.3),
    grey: by(0.56),
    dark: lerpColor(ink, brown, 0.22),
  };
}
// ── Leaves: the stalk is at (0, 0), the tip at (1, 0) ─────────

interface Leaf {
  /** The upper half, from the stalk to the tip */
  edge: readonly Dot[];
  /** Where side veins leave the middle one, and how far they reach */
  veins: readonly (readonly [at: number, x: number, y: number])[];
  round: boolean;
}
const LEAVES: Record<string, Leaf> = {
  beech: { edge: [[0, 0], [0.16, -0.17], [0.42, -0.27], [0.7, -0.2], [1, 0]], veins: [[0.12, 0.3, -0.2], [0.28, 0.46, -0.23], [0.44, 0.62, -0.2], [0.6, 0.76, -0.14]], round: true },
  oak: { edge: [[0, 0], [0.1, -0.08], [0.2, -0.24], [0.3, -0.12], [0.42, -0.34], [0.54, -0.15], [0.68, -0.34], [0.78, -0.12], [0.92, -0.17], [1, 0]], veins: [[0.1, 0.2, -0.2], [0.28, 0.42, -0.28], [0.5, 0.66, -0.28], [0.72, 0.88, -0.13]], round: true },
  willow: { edge: [[0, 0], [0.24, -0.08], [0.56, -0.09], [1, 0]], veins: [[0.16, 0.28, -0.06], [0.34, 0.46, -0.07], [0.52, 0.64, -0.06]], round: true },
  birch: { edge: [[0, 0], [0.08, -0.22], [0.2, -0.38], [0.26, -0.3], [0.38, -0.34], [0.42, -0.25], [0.56, -0.26], [0.6, -0.17], [0.76, -0.15], [1, 0]], veins: [[0.06, 0.22, -0.28], [0.2, 0.4, -0.26], [0.38, 0.58, -0.18]], round: false },
  maple: { edge: [[0, 0], [-0.08, -0.2], [0.02, -0.24], [0.02, -0.4], [0.16, -0.36], [0.28, -0.58], [0.38, -0.44], [0.54, -0.48], [0.5, -0.26], [0.62, -0.18], [0.76, -0.2], [0.8, -0.09], [1, 0]], veins: [[0.02, 0.02, -0.3], [0.04, 0.38, -0.42], [0.4, 0.66, -0.14]], round: false },
  ginkgo: { edge: [[0, 0], [0.24, -0.1], [0.44, -0.42], [0.62, -0.52], [0.72, -0.4], [0.82, -0.3], [0.84, -0.14], [0.72, 0]], veins: [[0.1, 0.54, -0.38], [0.1, 0.7, -0.26], [0.1, 0.74, -0.12]], round: true },
  poplar: { edge: [[0, 0], [0.02, -0.26], [0.22, -0.42], [0.5, -0.3], [0.76, -0.1], [1, 0]], veins: [[0.05, 0.2, -0.32], [0.22, 0.44, -0.26], [0.42, 0.62, -0.15]], round: true },
  hazel: { edge: [[0, 0], [0.04, -0.24], [0.14, -0.3], [0.2, -0.38], [0.34, -0.38], [0.42, -0.43], [0.56, -0.36], [0.64, -0.36], [0.74, -0.22], [0.86, -0.16], [1, 0]], veins: [[0.06, 0.2, -0.3], [0.2, 0.4, -0.34], [0.38, 0.62, -0.28], [0.56, 0.78, -0.15]], round: false },
};
const KINDS = Object.keys(LEAVES);

/** Prints one leaf after the other */
class Press {
  constructor(
    readonly pen: Pen,
    readonly rand: Rand,
    readonly paper: string,
    readonly texture: number,
  ) {}
  /** From the stalk at (x, y) to the tip, `long` away in the direction `turn`. `wide` stretches it sideways. */
  leaf(kind: string, ink: string, x: number, y: number, long: number, turn: number, wide = 1, other?: string) {
    const { pen, paper } = this;
    const { edge, veins, round } = LEAVES[kind];
    const seed = forkRand(this.rand);
    const points: Dot[] = [...edge, ...edge.slice(1, -1).reverse().map(([a, b]): Dot => [a, -b])].map(([a, b]) => [a, b * wide]);
    const trace: Trace = (c) => {
      if (round) traceSmooth(c, points);
      else {
        for (const point of points) c.lineTo(...point);
        c.closePath();
      }
    };
    pen.at(x, y, long, (p) => {
      const px = p.pixel;
      // A thin border of paper lies between two prints
      p.form(ink, trace, Math.min(0.05, 2.2 / px + 0.012), paper);
      const small = px < 13;
      p.clip(trace, () => {
        if (other) p.flat(other, -0.2, 0, 1.4, 0.8); // autumn on one side only
        // Too much ink here, too little there
        for (let i = 0; i < 3; i++) {
          const [a, b, r] = [seed(), seed(), seed()];
          if (small || this.texture <= 0) continue;
          p.disc(withAlpha(i ? paper : deep(pen.look, ink, 0.6), (i ? 0.2 : 0.3) * this.texture), a, (b - 0.5) * 0.6 * wide, 0.12 + r * 0.14, 0.07 + r * 0.08, a * 3);
        }
        const specks = Math.round(Math.min(46, px * 0.4) * this.texture);
        pen.ctx.fillStyle = paper;
        pen.ctx.beginPath();
        for (let i = 0; i < 46; i++) {
          const [a, b, r] = [seed(), seed(), seed()];
          if (i < specks) pen.ctx.rect(a, (b - 0.5) * 0.9 * wide, Math.max(0.006 + r * r * 0.02, 0.8 / px), Math.max(0.006 + r * 0.01, 0.8 / px));
        }
        pen.ctx.fill();
      });
      // Pale veins
      p.stroke(paper, 0.022, (c) => {
        c.moveTo(-0.02, 0);
        c.lineTo(edge[edge.length - 1][0] * 0.94, 0);
      });
      if (!small) p.stroke(paper, 0.013, (c) => {
        for (const [at, vx, vy] of veins) for (const s of [-1, 1]) {
          c.moveTo(at, 0);
          c.quadraticCurveTo(mix(at, vx, 0.6), vy * wide * 0.4 * s, vx, vy * wide * s);
        }
      });
    }, turn);
  }
  /** A stalk, printed too */
  stalk(ink: string, width: number, ...points: Dot[]) {
    this.pen.curve(ink, width, points);
  }
  eye(x: number, y: number, r: number, shut = false) {
    const { pen, paper } = this;
    if (shut) pen.arc(paper, r * 0.7, x, y, r, 0.1, Math.PI - 0.1);
    else {
      pen.disc(paper, x, y, r * 1.45);
      pen.disc(pen.look.night ? this.paper : pen.look.ink, x, y, r * 0.8);
      if (pen.look.night) pen.disc(pen.look.ink, x, y, r * 0.8);
    }
  }
}

interface Inks {
  main: string;
  second: string;
  dark: string;
  /** The other side in autumn */
  autumn: string | undefined;
  tail: string;
}
type Animal = (p: Press, k: Inks, shut: boolean) => void;

/** Runs to the right on y = 0, about 1.3 units long */
const fox: Animal = (p, k, shut) => {
  p.leaf(k.tail, k.main, -0.34, -0.42, 0.72, Math.PI * 1.08, 1.05, k.autumn);
  for (const [x, y, long, turn] of [[-0.3, -0.36, 0.42, 2.3], [-0.16, -0.32, 0.36, 1.75], [0.24, -0.34, 0.36, 1.25], [0.32, -0.38, 0.42, 0.62]] as const) p.leaf('willow', k.dark, x, y, long, turn, 1.5);
  p.leaf('beech', k.main, -0.42, -0.42, 0.9, -0.06, 0.92, k.autumn);
  p.leaf('willow', k.second, -0.2, -0.32, 0.5, 0.0, 1.3);
  for (const [x, y, turn] of [[0.42, -0.62, -1.9], [0.56, -0.64, -1.35]] as const) p.leaf('beech', k.dark, x, y, 0.3, turn, 1.1);
  p.leaf('poplar', k.main, 0.34, -0.54, 0.54, 0.22, 0.72, k.autumn);
  p.pen.disc(k.dark, 0.87, -0.42, 0.04, 0.036);
  p.eye(0.56, -0.53, 0.034, shut);
};
const sittingFox: Animal = (p, k, shut) => {
  p.leaf(k.tail, k.main, -0.14, -0.08, 0.78, Math.PI * 1.22, 1.0, k.autumn);
  p.leaf('hazel', k.main, 0.04, 0.02, 0.72, -Math.PI / 2, 0.78, k.autumn);
  p.leaf('willow', k.second, 0.12, -0.02, 0.5, -Math.PI / 2 + 0.06, 1.7);
  for (const x of [0.0, 0.18]) p.leaf('willow', k.dark, x, -0.34, 0.36, Math.PI / 2 - 0.06, 1.3);
  for (const [x, turn] of [[-0.06, -1.95], [0.16, -1.2]] as const) p.leaf('beech', k.dark, x, -0.78, 0.32, turn, 1.1);
  p.leaf('poplar', k.main, -0.1, -0.76, 0.54, 0.34, 0.8, k.autumn);
  p.pen.disc(k.dark, 0.4, -0.58, 0.04, 0.036);
  p.eye(0.1, -0.71, 0.034, shut);
};
const hedgehog: Animal = (p, k, shut) => {
  // Fir twigs, one beside the other
  for (let i = 0; i < 9; i++) {
    const a = Math.PI * (1.02 + i * 0.105);
    const [x, y] = polar(0.12, a, 0, -0.14);
    p.stalk(k.dark, 0.022, [x, y], polar(0.46, a, 0, -0.14));
    p.pen.stroke(k.dark, 0.018, (c) => {
      for (let n = 1; n < 6; n++) for (const s of [-1, 1]) {
        const at = polar(0.14 + n * 0.055, a, 0, -0.14);
        c.moveTo(...at);
        c.lineTo(...polar(0.09, a + s * 0.62, ...at));
      }
    });
  }
  for (const x of [-0.16, 0.12]) p.leaf('beech', k.dark, x, -0.12, 0.17, 1.4, 0.9);
  p.leaf('poplar', k.second, 0.02, -0.16, 0.5, 0.1, 0.62);
  p.pen.disc(k.dark, 0.52, -0.11, 0.036);
  p.eye(0.24, -0.2, 0.028, shut);
};
const bird: Animal = (p, k, shut) => {
  p.stalk(k.dark, 0.022, [-0.02, -0.16], [0.0, 0]);
  p.stalk(k.dark, 0.022, [0.1, -0.16], [0.12, 0]);
  p.leaf('willow', k.dark, -0.18, -0.32, 0.46, Math.PI * 0.94, 1.6);
  p.leaf('hazel', k.main, -0.26, -0.24, 0.68, -0.36, 0.62);
  p.leaf('birch', k.second, 0.12, -0.36, 0.42, Math.PI * 0.92, 0.8);
  p.leaf('ginkgo', k.main, 0.3, -0.36, 0.32, -Math.PI * 0.6, 0.8);
  p.leaf('willow', k.dark, 0.34, -0.5, 0.2, 0.1, 2);
  p.eye(0.26, -0.52, 0.03, shut);
};
const snail: Animal = (p, k, shut) => {
  p.leaf('willow', k.second, -0.5, -0.06, 0.96, -0.03, 1.1);
  p.leaf('willow', k.second, 0.24, -0.08, 0.38, -1.1, 1.5);
  p.leaf('hazel', k.main, -0.36, -0.28, 0.62, -0.1, 1.05);
  // It has eaten holes into the next print, that is why it is so round
  p.pen.curve(p.paper, 0.028, Array.from({ length: 18 }, (_, i) => polar(0.02 + i * 0.011, i * 0.62, -0.06, -0.3)));
  for (const x of [0.4, 0.52]) p.stalk(k.dark, 0.018, [0.4, -0.36], [x, -0.54]);
  p.eye(0.4, -0.54, 0.024, shut);
  p.eye(0.52, -0.54, 0.024, shut);
};
const hare: Animal = (p, k, shut) => {
  for (const turn of [-2.2, -1.85]) p.leaf('willow', k.main, 0.3, -0.62, 0.52, turn, 2);
  p.leaf('ginkgo', k.second, -0.36, -0.36, 0.22, Math.PI * 1.1, 1);
  for (const [x, turn] of [[-0.2, 2.5], [0.24, 0.6]] as const) p.leaf('willow', k.dark, x, -0.24, 0.42, turn, 1.7);
  p.leaf('hazel', k.main, -0.42, -0.34, 0.78, -0.24, 0.72, k.autumn);
  p.leaf('beech', k.dark, -0.12, -0.26, 0.34, 2.0, 1.2);
  p.leaf('beech', k.main, 0.2, -0.56, 0.38, 0.16, 1.05);
  p.eye(0.4, -0.56, 0.03, shut);
};
const owl: Animal = (p, k, shut) => {
  for (const s of [-1, 1]) p.leaf('beech', k.dark, s * 0.16, -0.64, 0.24, -Math.PI / 2 + s * 0.5, 1);
  p.leaf('hazel', k.main, 0, 0.02, 0.86, -Math.PI / 2, 0.84);
  for (const s of [-1, 1]) p.leaf('oak', k.second, s * 0.2, -0.52, 0.5, Math.PI / 2 - s * 0.12, 0.62);
  for (const s of [-1, 1]) p.leaf('poplar', k.second, s * 0.02, -0.62, 0.22, s < 0 ? Math.PI : 0, 1.05);
  for (const s of [-1, 1]) p.eye(s * 0.13, -0.62, 0.05, shut);
  p.leaf('willow', k.dark, 0, -0.58, 0.16, Math.PI / 2, 2.6);
};

// scheme-mode: semantic — bg for the paper, foregrounds for five printing inks
export const leafPrintFoxes: PatternGenerator = {
  name: 'leaf-print-foxes',
  displayName: 'Leaf Print Foxes',
  description:
    'The foxes are printed from real leaves and rustle when they run. An oak leaf makes a fine tail, one fox has autumn on one side only, a hedgehog is a handful of fir twigs, and a snail has eaten holes into a print.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const leafSize = getParam(options, paramDefs, 'leafSize');
    const inkTexture = getParam(options, paramDefs, 'inkTexture');
    const animals = getParam(options, paramDefs, 'animals');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const hues = huesOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 66);
    const [slideX, slideY, firstAnimal, firstInk, firstLeaf] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const printAt = forkPlaces(rand);
    const looseAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const paper = night ? lerpColor(bg, pale, 0.03) : lerpColor(bg, '#ffffff', single ? 0 : 0.25);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.6, 1.04];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    pen.flat(paper, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // Fibres in the paper
    const fibre = lerpColor(paper, night ? pale : ink, 0.09);

    const seen = (color: string) => contrastingColor(paper, [color, lerpColor(color, night ? pale : ink, 0.3), night ? pale : ink], 1.6);
    const inks = (single ? [0.0, 0.3, 0.45, 0.18] .map((k) => lerpColor(night ? pale : ink, paper, k)) : [hues.orange, hues.red, hues.gold, hues.green, hues.blue, hues.plum]).map(seen);
    const foxInks = single ? inks : [inks[0], inks[1], inks[0], inks[2]];
    const dark = seen(single ? (night ? pale : ink) : lerpColor(hues.brown, night ? pale : ink, 0.25));

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 1.3 < halfY; row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      const flip = wrap(row, 2) === 1;
      for (let col = Math.floor((-halfX - shift) / across) - 1; shift + col * across - 1.2 < halfX; col++) {
        const own = rolls(cellAt(row, col), 8);
        const [x, y] = [shift + col * across + (own[0] - 0.5) * 0.12, row * down + offY + (own[1] - 0.5) * 0.14];
        for (let k = 0; k < 3; k++) {
          const [a, b, c] = rolls(cellAt(row, col, k + 1), 3);
          pen.curve(fibre, 0.008, [[x + a * across, y - b * down], [x + a * across + 0.06, y - b * down + (c - 0.5) * 0.1], [x + a * across + 0.13, y - b * down]]);
        }
        // Loose leaves lie above and beside everybody
        for (const [k, [dx, dy]] of ([[0.8, 0.0], [0.74, -0.66]] as const).entries()) {
          const mine = rolls(looseAt(row, col, k), 5);
          const kind = KINDS[wrap(col * 3 + row * 5 + k * 3 + Math.floor(firstLeaf * 8), 8)];
          const long = (0.24 + mine[0] * 0.14) * leafSize;
          const turn = mine[1] * TAU;
          const [lx, ly] = [x + dx + (mine[2] - 0.5) * 0.14 - Math.cos(turn) * long * 0.5, y + dy + (mine[3] - 0.5) * 0.12 - Math.sin(turn) * long * 0.5];
          const print = new Press(pen, looseAt(row, col, k + 5), paper, inkTexture);
          print.leaf(kind, inks[wrap(col + row * 2 + k * 2 + Math.floor(firstInk * 6), inks.length)], lx, ly, long, turn);
        }
        const print = new Press(pen, printAt(row, col), paper, inkTexture);
        const serial = wrap(col * 2 + row * 3 + Math.floor(firstAnimal * 14), 7);
        const first = inks[wrap(col + row * 3 + Math.floor(firstInk * 6), inks.length)];
        if (own[2] > animals) {
          // A plain leaf, large, with holes in it
          const kind = KINDS[wrap(col + row, 8)];
          print.leaf(kind, first, x - 0.36, y - 0.14, 0.9 * leafSize, -0.5);
          for (const [hx, hy, r] of [[0, -0.36, 0.07], [0.08, -0.42, 0.05], [0.16, -0.3, 0.04]]) pen.disc(paper, x + hx, y + hy, r);
          continue;
        }
        // Three of seven are foxes, the others live there too
        const isFox = serial % 2 === 0;
        const guests: readonly Animal[] = [hedgehog, bird, snail, hare, owl];
        const draw = isFox ? (serial === 2 ? sittingFox : fox) : guests[wrap(col + row * 2 + serial, 5)];
        const main = isFox ? foxInks[wrap(col + row, foxInks.length)] : first;
        const second = distinct(main, [single ? lerpColor(main, paper, 0.42) : isFox ? seen(lerpColor(hues.gold, hues.white, 0.2)) : inks[wrap(col + row * 3 + 2 + Math.floor(firstInk * 6), inks.length)], ...inks, dark], 60);
        const kind = { main, second, dark: distinct(main, [dark, ...inks], 40), autumn: isFox && own[3] < 0.3 ? distinct(main, [seen(hues.green), lerpColor(main, paper, 0.4)], 60) : undefined, tail: pick(['oak', 'oak', 'maple', 'birch', 'oak'], own[4]) };
        pen.at(x, y, leafSize * (isFox ? 0.94 : 0.86), (p) => draw(new Press(p, printAt(row, col, 1), paper, inkTexture), kind, own[5] < 0.24), (own[6] - 0.5) * 0.14, flip !== own[7] < 0.12);
      }
    }
    ctx.restore();
  },
};
