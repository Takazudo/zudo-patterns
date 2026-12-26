import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'animalSize', label: 'Animal Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'strokeWidth', label: 'Stroke Width', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'escapees', label: 'Escapees', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Paint = string | CanvasGradient;
type Trace = (ctx: Ctx) => void;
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
type Hues = ReturnType<typeof huesOf>;
const brightsOf = ({ red, gold, blue, green, plum, orange }: Hues) => [red, gold, blue, green, plum, orange];
// ── Wax ─────────

/** Draws like a child of six: thick lines that shake, and fills that miss the edge */
class Wax {
  constructor(
    readonly pen: Pen,
    readonly rand: Rand,
    readonly paper: string,
    /** Width of a crayon */
    readonly wide: number,
  ) {}
  private shaky([x, y]: Dot, by: number): Dot {
    return [x + (this.rand() - 0.5) * by, y + (this.rand() - 0.5) * by];
  }
  line(color: string, points: readonly Dot[], { width = 1, closed = false, shake = 0.03 }: { width?: number; closed?: boolean; shake?: number } = {}) {
    const { pen, wide } = this;
    const loose = points.map((point) => this.shaky(point, shake));
    // A closed line never quite meets its own beginning
    const all = closed ? [...loose, this.shaky(points[0], shake * 1.5), this.shaky(points[1], shake * 2)] : loose;
    const spots = sampleLimb(all, [0], all.length < 3 ? 6 : 5);
    pen.stroke(color, wide * width, (c) => {
      for (const [x, y] of spots) c.lineTo(x, y);
    });
    this.flecks(spots, wide * width);
  }
  /** Where the wax did not reach the paper */
  private flecks(spots: readonly (readonly number[])[], width: number) {
    const { pen, rand } = this;
    const gaps: number[][] = [];
    for (let k = 2; k < spots.length * 2; k++) {
      const i = k >> 1;
      const [a, b] = [spots[i - 1], spots[i]];
      const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const [side, start, size, here] = [(rand() - 0.5) * 0.92, rand(), rand(), rand()];
      if (long < 0.004 || here > 0.72) continue;
      const [nx, ny] = [(-(b[1] - a[1]) / long) * side * width, ((b[0] - a[0]) / long) * side * width];
      const to = Math.min(1.2, start + 0.12 + size * size * 0.8);
      gaps.push([mix(a[0], b[0], start) + nx, mix(a[1], b[1], start) + ny, mix(a[0], b[0], to) + nx, mix(a[1], b[1], to) + ny]);
    }
    if (pen.pixel * width < 2.4) return;
    pen.stroke(this.paper, width * 0.09, (c) => {
      for (const [x0, y0, x1, y1] of gaps) {
        c.moveTo(x0, y0);
        c.lineTo(x1, y1);
      }
    });
  }
  /** One long zigzag over the inside of an outline */
  hatch(color: string, outline: readonly Dot[], angle = 0.5, gap = 1.25, width = 1) {
    const { rand, wide } = this;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const turned = sampleLimb([...outline, outline[0]], [0], 3).map(([x, y]): Dot => [x * cos + y * sin, y * cos - x * sin]);
    const rows = turned.map(([, y]) => y);
    const [top, end] = [Math.min(...rows), Math.max(...rows)];
    const points: Dot[] = [];
    const step = Math.max(wide * width * gap, (end - top) / 26);
    for (let y = top + step * 0.6, k = 0; y < end; y += step, k++) {
      const hits: number[] = [];
      for (let i = 0; i < turned.length; i++) {
        const [a, b] = [turned[i], turned[(i + 1) % turned.length]];
        if (a[1] > y !== b[1] > y) hits.push(mix(a[0], b[0], (y - a[1]) / (b[1] - a[1])));
      }
      const miss = [(rand() - 0.42) * wide * 2.2, (rand() - 0.42) * wide * 2.2];
      if (hits.length < 2) continue;
      const [x0, x1] = [Math.min(...hits) - miss[0], Math.max(...hits) + miss[1]];
      const row: Dot[] = [[x0, y], [x1, y + step * 0.3]];
      for (const [x, v] of k % 2 ? row.reverse() : row) points.push([x * cos - v * sin, x * sin + v * cos]);
    }
    if (points.length < 2) return;
    this.pen.stroke(color, wide * width, (c) => {
      for (const point of points) c.lineTo(...point);
    });
    const spots = points.flatMap((point, i) => (i ? [0.25, 0.5, 0.75, 1].map((t) => between(points[i - 1], point, t)) : [point]));
    this.flecks(spots, wide * width);
  }
  /** Filled, then drawn round */
  shape(color: string, edge: string, outline: readonly Dot[], angle = 0.5, gap = 1.25) {
    this.hatch(color, outline, angle, gap);
    this.line(edge, outline, { closed: true });
  }
  dot(color: string, x: number, y: number, size = 1) {
    this.pen.disc(color, x, y, this.wide * 0.62 * size, this.wide * 0.7 * size);
  }
}

const round = (x: number, y: number, rx: number, ry = rx, count = 9): Dot[] => Array.from({ length: count }, (_, i) => polar(1, (i / count) * TAU - 1).map((v, k) => (k ? y + v * ry : x + v * rx)) as unknown as Dot);

interface Crayons {
  black: string;
  /** Of an eye */
  white: string;
  pupil: string;
  paper: string;
  red: string;
  gold: string;
  green: string;
  blue: string;
}

/** Both eyes on the same side, as it should be */
function smile(w: Wax, c: Crayons, x: number, y: number, size: number, open: boolean) {
  for (const s of [-1, 1]) {
    w.pen.ball(c.white, x + s * size * 0.34, y - size * 0.2, size * 0.24, size * 0.27, 0, w.wide * 0.5, c.black);
    w.pen.disc(c.pupil, x + s * size * 0.34 + size * 0.07, y - size * 0.17, size * 0.11);
  }
  if (open) {
    const mouth: Dot[] = [[x - size * 0.42, y + size * 0.26], [x, y + size * 0.34], [x + size * 0.42, y + size * 0.26], [x, y + size * 0.72]];
    w.hatch(c.red, mouth, 0, 0.9, 0.8);
    w.line(c.black, mouth, { closed: true, width: 0.6, shake: 0.01 });
  } else w.line(c.black, [[x - size * 0.45, y + size * 0.24], [x, y + size * 0.5], [x + size * 0.45, y + size * 0.2]], { width: 0.75, shake: 0.015 });
}

/** Legs in full run: at the hip, at the knee, at the toes */
function legs(w: Wax, color: string, at: readonly (readonly [number, number, number])[], width = 1.5) {
  for (const [x, top, kick] of at) w.line(color, [[x, top], [x + kick * 0.55, top * 0.52], [x + kick, -0.02], [x + kick + 0.07, -0.03]], { width });
}

type Beastie = (w: Wax, color: string, edge: string, second: string, c: Crayons, open: boolean) => void;
/** They run to the right on y = 0, about one unit long */
const ZOO: Record<string, Beastie> = {
  lion(w, color, edge, second, c, open) {
    legs(w, edge, [[-0.36, -0.3, -0.2], [-0.2, -0.3, 0.1], [-0.02, -0.28, -0.08], [0.12, -0.3, 0.12], [0.24, -0.3, 0.26]]); // that is one too many
    w.shape(color, edge, round(-0.1, -0.42, 0.36, 0.19), 0.3);
    w.line(edge, [[-0.44, -0.44], [-0.62, -0.56], [-0.58, -0.76], [-0.7, -0.8]]);
    for (let i = 0; i < 12; i++) w.line(second, [polar(0.2, i * 0.524, 0.34, -0.6), polar(0.36, i * 0.524 + 0.1, 0.34, -0.6)], { width: 1.5 });
    w.shape(color, edge, round(0.34, -0.6, 0.21), 1.2);
    smile(w, c, 0.35, -0.61, 0.2, open);
  },
  giraffe(w, color, edge, second, c, open) {
    legs(w, edge, [[-0.28, -0.4, -0.16], [-0.14, -0.4, 0.08], [0.06, -0.4, -0.06], [0.18, -0.4, 0.2]], 1.3);
    const body: Dot[] = [[-0.32, -0.58], [0, -0.62], [0.14, -0.8], [0.2, -1.14], [0.34, -1.12], [0.32, -0.7], [0.24, -0.42], [-0.28, -0.4]];
    w.shape(color, edge, body, 0.9, 1.35);
    for (const [x, y] of [[-0.2, -0.5], [-0.04, -0.5], [0.12, -0.54], [0.24, -0.72], [0.26, -0.94]]) w.line(second, [[x, y], [x + 0.04, y + 0.03]], { width: 2.2 });
    for (const x of [0.24, 0.38]) w.line(edge, [[x, -1.24], [x + 0.02, -1.4]], { width: 1 });
    w.shape(color, edge, round(0.36, -1.18, 0.2, 0.13), 0.3);
    smile(w, c, 0.38, -1.2, 0.15, open);
    w.line(edge, [[-0.32, -0.54], [-0.46, -0.4]]);
  },
  zebra(w, _color, _edge, _second, c, open) {
    legs(w, c.black, [[-0.32, -0.32, -0.2], [-0.18, -0.32, 0.06], [0.08, -0.32, -0.04], [0.2, -0.32, 0.24]], 1.3);
    const body = round(-0.06, -0.46, 0.38, 0.18);
    w.pen.blob(c.paper, body, 0);
    w.line(c.black, body, { closed: true });
    for (let i = 0; i < 6; i++) w.line(c.black, [[-0.34 + i * 0.11, -0.58], [-0.3 + i * 0.11, -0.45], [-0.34 + i * 0.11, -0.34]], { width: 1.2 });
    const neck: Dot[] = [[0.18, -0.54], [0.3, -0.84], [0.54, -0.86], [0.6, -0.72], [0.4, -0.7], [0.32, -0.48]];
    w.pen.blob(c.paper, neck, 0);
    w.line(c.black, neck, { closed: true });
    for (let i = 0; i < 5; i++) w.line(c.black, [[0.14 + i * 0.05, -0.62 - i * 0.07], [0.04 + i * 0.05, -0.68 - i * 0.07]], { width: 1.2 });
    smile(w, c, 0.42, -0.77, 0.13, open);
  },
  crocodile(w, color, edge, _second, c) {
    legs(w, edge, [[-0.26, -0.12, -0.1], [-0.1, -0.12, 0.08], [0.1, -0.12, -0.06], [0.24, -0.12, 0.12]], 1.6);
    const body: Dot[] = [[-0.78, -0.1], [-0.4, -0.26], [0, -0.34], [0.3, -0.34], [0.4, -0.2], [0.26, -0.1], [-0.3, -0.1]];
    w.shape(color, edge, body, 0.2);
    for (let i = 0; i < 6; i++) w.line(edge, [[-0.46 + i * 0.12, -0.26 - i * 0.016], [-0.4 + i * 0.12, -0.38 - i * 0.012], [-0.34 + i * 0.12, -0.27 - i * 0.014]], { width: 0.9, shake: 0.015 });
    for (const [y0, y1] of [[-0.3, -0.52], [-0.2, -0.16]]) w.line(edge, [[0.3, y0], [0.58, (y0 + y1) / 2 - 0.02], [0.84, y1]], { width: 1.7 });
    for (let i = 0; i < 4; i++) w.line(c.black, [[0.5 + i * 0.09, -0.36 - i * 0.03], [0.53 + i * 0.09, -0.27 - i * 0.03]], { width: 0.6 });
    w.pen.ball(c.white, 0.3, -0.42, 0.075, 0.085, 0, w.wide * 0.5, c.black);
    w.dot(c.pupil, 0.32, -0.41);
  },
  monkey(w, color, edge, second, c, open) {
    w.line(edge, [[-0.18, -0.24], [-0.4, -0.2], [-0.5, -0.4], [-0.36, -0.5], [-0.34, -0.38]], { width: 1.3 });
    legs(w, edge, [[-0.08, -0.24, -0.2], [0.08, -0.24, 0.18]], 1.4);
    for (const s of [-1, 1]) w.line(edge, [[s * 0.12, -0.42], [s * 0.34, -0.58], [s * 0.38, -0.84]], { width: 1.4 });
    w.shape(color, edge, round(0, -0.34, 0.18, 0.2), 1);
    for (const s of [-1, 1]) w.line(edge, round(s * 0.24, -0.72, 0.08, 0.09, 6), { closed: true });
    w.shape(color, edge, round(0, -0.72, 0.21, 0.19), 0.4);
    const face = round(0.01, -0.68, 0.15, 0.13);
    w.pen.blob(lerpColor(second, c.paper, 0.6), face, 0);
    smile(w, c, 0.01, -0.7, 0.17, open);
  },
  snake(w, color, edge, second, c) {
    const back: Dot[] = Array.from({ length: 9 }, (_, i) => [-0.66 + i * 0.13, -0.16 - (i % 2 ? 0.24 : 0)]);
    w.line(edge, back, { width: 3.6 });
    w.line(color, back, { width: 2.7, shake: 0.02 });
    w.line(second, back, { width: 0.8, shake: 0.05 });
    w.shape(color, edge, round(0.5, -0.34, 0.17, 0.12), 0.3);
    for (const s of [-1, 1]) w.line(c.red, [[0.66, -0.32], [0.8, -0.32], [0.88, -0.32 + s * 0.06]], { width: 0.7, shake: 0.01 });
    w.pen.ball(c.white, 0.5, -0.4, 0.07, 0.08, 0, w.wide * 0.5, c.black);
    w.dot(c.pupil, 0.52, -0.39);
  },
  penguin(w, _color, _edge, _second, c) {
    for (const s of [-1, 1]) w.line(c.gold, [[s * 0.1, -0.06], [s * 0.16, 0], [s * 0.26, -0.02]], { width: 2 });
    for (const s of [-1, 1]) w.line(c.black, [[s * 0.2, -0.5], [s * 0.42, -0.46 - s * 0.1]], { width: 2 });
    const body = round(0, -0.42, 0.25, 0.36);
    w.shape(c.black, c.black, body, 0.2);
    w.pen.blob(c.paper, round(0.03, -0.32, 0.15, 0.22), 0);
    w.line(c.black, [[-0.04, -0.2], [0.03, -0.18], [0.1, -0.21]], { width: 0.5 });
    for (const s of [-1, 1]) {
      w.pen.ball(c.white, 0.03 + s * 0.08, -0.62, 0.06, 0.07, 0, w.wide * 0.4, c.pupil);
      w.pen.disc(c.pupil, 0.05 + s * 0.08, -0.61, 0.028);
    }
    w.hatch(c.gold, [[0.0, -0.55], [0.14, -0.53], [0.04, -0.46]], 0, 0.8, 0.7);
  },
  hippo(w, color, edge, _second, c, open) {
    legs(w, edge, [[-0.36, -0.2, -0.1], [-0.18, -0.18, 0.05], [0.06, -0.18, -0.05], [0.22, -0.2, 0.12]], 2.2);
    w.shape(color, edge, round(-0.1, -0.38, 0.42, 0.25), 0.6);
    for (const x of [0.24, 0.46]) w.line(edge, round(x, -0.72, 0.05, 0.06, 5), { closed: true });
    w.shape(color, edge, [[0.2, -0.66], [0.46, -0.68], [0.66, -0.46], [0.62, -0.26], [0.3, -0.24], [0.16, -0.4]], 0.1);
    smile(w, c, 0.36, -0.5, 0.22, open);
    for (const x of [0.54, 0.6]) w.dot(c.black, x, -0.48, 0.7);
    w.line(edge, [[-0.5, -0.44], [-0.6, -0.54]]);
  },
  flamingo(w, color, edge, _second, c) {
    w.line(edge, [[-0.04, -0.4], [-0.1, -0.2], [-0.02, 0], [0.08, -0.01]], { width: 1 });
    w.line(edge, [[0.06, -0.4], [0.22, -0.26], [0.08, -0.16]], { width: 1 });
    w.shape(color, edge, [[-0.4, -0.62], [-0.1, -0.66], [0.2, -0.58], [0.18, -0.42], [-0.1, -0.36], [-0.3, -0.46]], 0.8);
    w.line(edge, [[0.16, -0.54], [0.36, -0.66], [0.2, -0.84], [0.3, -1.02], [0.44, -1]], { width: 1.9 });
    w.line(color, [[0.16, -0.54], [0.36, -0.66], [0.2, -0.84], [0.3, -1.02], [0.44, -1]], { width: 1.1 });
    w.line(c.black, [[0.46, -0.99], [0.58, -0.94], [0.56, -0.86]], { width: 1.5 });
    w.pen.ball(c.white, 0.36, -1.02, 0.055, 0.06, 0, w.wide * 0.4, c.black);
    w.dot(c.pupil, 0.37, -1.02, 0.7);
  },
  tortoise(w, color, edge, second, c, open) {
    legs(w, edge, [[-0.24, -0.16, -0.12], [-0.08, -0.16, 0.04], [0.14, -0.16, 0.12]], 1.8);
    w.shape(second, edge, [[-0.38, -0.16], [-0.32, -0.4], [-0.02, -0.56], [0.26, -0.42], [0.32, -0.16]], 0.7);
    for (const [x, y] of [[-0.16, -0.32], [0.08, -0.36], [-0.04, -0.22]]) w.line(edge, round(x, y, 0.08, 0.07, 6), { closed: true, width: 0.8 });
    w.shape(color, edge, round(0.46, -0.34, 0.15, 0.13), 0.3);
    smile(w, c, 0.47, -0.35, 0.15, open);
  },
  tiger(w, color, edge, _second, c, open) {
    legs(w, edge, [[-0.34, -0.28, -0.24], [-0.2, -0.28, 0.02], [0.08, -0.28, 0.02], [0.2, -0.28, 0.28]], 1.5);
    w.shape(color, edge, round(-0.06, -0.42, 0.38, 0.17), 0.15);
    for (let i = 0; i < 5; i++) w.line(c.black, [[-0.34 + i * 0.12, -0.56], [-0.3 + i * 0.12, -0.36]], { width: 1.1 });
    w.line(edge, [[-0.42, -0.44], [-0.62, -0.5], [-0.66, -0.72], [-0.54, -0.76]], { width: 1.4 });
    for (const x of [0.24, 0.48]) w.line(edge, [[x - 0.06, -0.72], [x, -0.86], [x + 0.06, -0.72]]);
    w.shape(color, edge, round(0.36, -0.58, 0.21, 0.19), 1);
    for (const s of [-1, 1]) w.line(c.black, [[0.36 + s * 0.28, -0.54], [0.36 + s * 0.16, -0.54]], { width: 0.7 });
    smile(w, c, 0.36, -0.6, 0.19, open);
  },
  camel(w, color, edge, _second, c, open) {
    legs(w, edge, [[-0.3, -0.34, -0.18], [-0.16, -0.34, 0.08], [0.08, -0.34, -0.06], [0.2, -0.34, 0.2]], 1.3);
    w.shape(color, edge, [[-0.4, -0.42], [-0.36, -0.6], [-0.24, -0.86], [-0.1, -0.62], [0.04, -0.86], [0.18, -0.6], [0.26, -0.4], [-0.1, -0.34]], 0.4);
    w.line(edge, [[0.22, -0.48], [0.4, -0.46], [0.44, -0.76]], { width: 2.4 });
    w.shape(color, edge, round(0.5, -0.84, 0.18, 0.13), 0.2);
    smile(w, c, 0.5, -0.86, 0.15, open);
    w.line(edge, [[-0.4, -0.5], [-0.52, -0.36]]);
  },
};
const KINDS = Object.keys(ZOO);

function elephant(w: Wax, color: string, edge: string, second: string, c: Crayons) {
  legs(w, edge, [[-0.36, -0.28, -0.12], [-0.16, -0.26, 0.02], [0.1, -0.26, -0.02], [0.26, -0.28, 0.14]], 3.4);
  w.shape(color, edge, round(-0.1, -0.52, 0.46, 0.33, 11), 0.5, 1.2);
  w.line(edge, [[-0.55, -0.56], [-0.68, -0.46], [-0.7, -0.3]], { width: 1.2 });
  w.shape(color, edge, round(0.36, -0.68, 0.27, 0.26), 1.1, 1.2);
  // Trunk in the air, and a puff of happiness
  w.line(edge, [[0.58, -0.6], [0.78, -0.52], [0.88, -0.72], [0.8, -0.94]], { width: 3.4 });
  w.line(color, [[0.58, -0.6], [0.78, -0.52], [0.88, -0.72], [0.8, -0.94]], { width: 2.4 });
  for (const [x, y] of [[0.7, -1.06], [0.8, -1.12], [0.9, -1.05]]) w.line(c.blue, [[x, y], [x + (x - 0.8) * 0.6, y - 0.1]], { width: 0.9 });
  w.shape(second, edge, [[0.2, -0.86], [0, -0.9], [-0.1, -0.66], [0.02, -0.44], [0.2, -0.5]], 0.9, 1.2);
  smile(w, c, 0.42, -0.68, 0.22, true);
}

/** The keeper is a stick, and a quick one */
function keeper(w: Wax, c: Crayons) {
  const { black } = c;
  w.line(black, [[0, -0.36], [0.05, -0.68]], { width: 1.1 });
  w.line(black, [[0, -0.36], [-0.14, -0.2], [-0.32, -0.2]], { width: 1.1 });
  w.line(black, [[0, -0.36], [0.18, -0.24], [0.14, -0.02], [0.24, -0.02]], { width: 1.1 });
  w.line(black, [[0.04, -0.6], [0.24, -0.66], [0.34, -0.82]], { width: 1.1 });
  w.line(black, [[0.04, -0.6], [-0.2, -0.66], [-0.3, -0.54]], { width: 1.1 });
  const face = round(0.08, -0.84, 0.15, 0.15);
  w.pen.blob(c.paper, face, 0);
  w.line(black, face, { closed: true });
  smile(w, c, 0.09, -0.82, 0.15, true);
  w.hatch(c.blue, [[-0.09, -0.94], [-0.04, -1.08], [0.16, -1.1], [0.22, -0.98]], 0.1, 0.9);
  w.line(c.blue, [[0.06, -0.96], [0.34, -0.95]], { width: 1.4 });
  // The net has a hole
  w.line(c.red, [[0.34, -0.82], [0.44, -1.06]], { width: 1 });
  w.line(c.red, round(0.52, -1.16, 0.13, 0.11, 7), { closed: true, width: 1 });
}

function cage(w: Wax, c: Crayons, color: string) {
  const [x0, x1, y0, y1] = [-0.52, 0.52, -0.98, -0.02];
  w.line(color, [[x0, y0], [0, y0 - 0.03], [x1, y0]], { width: 1.8 });
  w.line(color, [[x0, y1], [0, y1 + 0.01], [x1, y1]], { width: 1.8 });
  for (const [i, x] of [-0.5, -0.32, -0.14, 0.5].entries()) w.line(color, [[x, y0], [x + 0.01, (y0 + y1) / 2], [x, y1]], { width: 1.2, shake: i * 0.01 + 0.02 });
  // Bitten off
  for (const [x, a, b] of [[0.06, -0.74, -0.3], [0.26, -0.8, -0.2]]) {
    w.line(color, [[x, y0], [x + 0.02, a], [x + 0.08, a + 0.03]], { width: 1.2 });
    w.line(color, [[x, y1], [x + 0.01, b], [x - 0.07, b + 0.02]], { width: 1.2 });
  }
  for (const [x, y] of [[0.62, -0.3], [0.68, -0.12]]) w.line(color, [[x, y], [x + 0.12, y - 0.05]], { width: 1.1 });
  w.line(c.red, [[-0.3, -1.1], [0, -1.16], [0.3, -1.1]], { width: 1.4 });
}

function sun(w: Wax, c: Crayons) {
  for (let i = 0; i < 13; i++) w.line(c.gold, [polar(0.36, i * 0.483, 0, -0.55), polar(0.52 + (i % 2) * 0.08, i * 0.483 + 0.05, 0, -0.55)], { width: 1.4 });
  w.shape(c.gold, c.gold, round(0, -0.55, 0.27), 0.7, 1.1);
  // Glasses, because of the glare
  for (const s of [-1, 1]) w.pen.blob(c.black, round(s * 0.12, -0.6, 0.1, 0.085), 0);
  w.line(c.black, [[-0.27, -0.63], [0, -0.62], [0.27, -0.63]], { width: 0.8 });
  for (const s of [-1, 1]) w.line(c.paper, [[s * 0.12 - 0.04, -0.63], [s * 0.12 + 0.01, -0.57]], { width: 0.5, shake: 0.01 });
  w.line(c.black, [[-0.13, -0.44], [0, -0.38], [0.14, -0.45]], { width: 0.9 });
}
function tree(w: Wax, c: Crayons, trunk: string) {
  for (const x of [-0.07, 0, 0.07]) w.line(trunk, [[x, 0], [x * 0.8, -0.44]], { width: 1.7 });
  w.shape(c.green, c.green, round(0, -0.76, 0.36, 0.33, 10), 0.6, 1.3);
  for (const [x, y] of [[-0.16, -0.84], [0.08, -0.94], [0.18, -0.68], [-0.08, -0.6]]) w.hatch(c.red, round(x, y, 0.055, 0.055, 6), 0, 0.8);
}
function house(w: Wax, c: Crayons, wall: string) {
  w.shape(wall, wall, [[-0.34, -0.02], [-0.35, -0.3], [-0.34, -0.56], [0, -0.57], [0.34, -0.56], [0.35, -0.3], [0.34, -0.02], [0, 0]], 0, 1.35);
  w.hatch(c.red, [[-0.46, -0.56], [0, -0.98], [0.46, -0.56], [0, -0.57]], 0.2, 1.1);
  w.line(c.black, [[-0.46, -0.56], [0, -0.98]]);
  w.line(c.black, [[0, -0.98], [0.46, -0.56]]);
  for (const [x, y, wd, h] of [[-0.09, -0.26, 0.17, 0.26], [0.14, -0.44, 0.14, 0.14], [-0.28, -0.44, 0.14, 0.14]]) {
    w.pen.flat(c.paper, x, y, wd, h);
    for (const [a, b] of [[[x, y], [x + wd, y]], [[x + wd, y], [x + wd, y + h]], [[x + wd, y + h], [x, y + h]], [[x, y + h], [x, y]]] as const) w.line(c.black, [a, b], { width: 0.8, shake: 0.02 });
  }
  // Smoke
  w.line(c.blue, [[0.24, -0.86], [0.34, -0.98], [0.22, -1.06], [0.34, -1.16], [0.26, -1.22]], { width: 1 });
}
function flower(w: Wax, c: Crayons, color: string) {
  w.line(c.green, [[0, 0], [0.02, -0.2], [0, -0.38]], { width: 1.2 });
  w.line(c.green, [[0, -0.1], [0.12, -0.2]], { width: 1.4 });
  for (let i = 0; i < 6; i++) w.line(color, [polar(0.05, i * 1.047, 0, -0.44), polar(0.15, i * 1.047, 0, -0.44)], { width: 1.9 });
  w.dot(c.gold, 0, -0.44, 2);
}

// scheme-mode: semantic — bg for the paper, foregrounds for the crayons
export const crayonZooBreakout: PatternGenerator = {
  name: 'crayon-zoo-breakout',
  displayName: 'Crayon Zoo Breakout',
  description:
    'The wax crayon animals have eaten their cage, it was only four lines. A lion runs with a leg too many, the elephant fills the page, the sun wears glasses, and the zookeeper is a stick and runs with his net.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const animalSize = getParam(options, paramDefs, 'animalSize');
    const strokeWidth = getParam(options, paramDefs, 'strokeWidth');
    const escapees = getParam(options, paramDefs, 'escapees');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const hues = huesOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.41, 76);
    const [slideX, slideY, firstKind, firstDye, firstPlace] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const waxAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [0.54, 0.66];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const paper = night ? lerpColor(bg, pale, 0.05) : lerpColor(bg, '#ffffff', single ? 0 : 0.35);
    pen.flat(paper, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    /** Crayons that can be seen on this paper */
    const seen = (color: string) => contrastingColor(paper, [color, lerpColor(color, night ? pale : ink, 0.35), night ? pale : ink], 1.5);
    const crayons: Crayons = { black: night ? pale : ink, white: hues.white, pupil: hues.line, paper, red: seen(hues.red), gold: seen(hues.gold), green: seen(hues.green), blue: seen(hues.blue) };
    const dyes = [...brightsOf(hues), hues.rose, hues.leaf].map(seen);
    const edgeOf = (color: string) => lerpColor(color, night ? pale : ink, 0.42);
    const natural: Record<string, string> = single ? {} : { lion: crayons.gold, crocodile: crayons.green, flamingo: seen(hues.rose), tiger: seen(hues.orange), giraffe: crayons.gold, hippo: seen(hues.plum) };

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 1 < halfY; row++) {
      const y = row * down + offY;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const from = Math.floor((-halfX - shift) / across) - 2;
      const to = Math.ceil((halfX - shift) / across) + 2;
      if (y > -halfY - 0.1 && y < halfY + 0.2) {
        // Grass, in one go
        for (let col = from; col <= to; col++) {
          const w = new Wax(pen, waxAt(row, col, 1), paper, 0.026 * strokeWidth);
          const [a, b, sprout] = rolls(cellAt(row, col, 7), 3);
          const x = shift + col * across;
          const points: Dot[] = Array.from({ length: 7 }, (_, i) => [x + (i / 6) * across, y + 0.03 + (i % 2 ? -0.045 - a * 0.02 : 0.012) + Math.sin((col + i / 6) * 1.7) * 0.008]);
          w.line(crayons.green, points, { shake: 0.012 + b * 0.01, width: 0.9 });
          if (sprout < 0.3) w.line(crayons.green, [[x + 0.2, y + 0.02], [x + 0.23, y - 0.09]], { width: 0.9 });
        }
      }
      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col), 6);
        const place = wrap(col + row * 6 + Math.floor(firstPlace * 13), 13);
        const x = shift + col * across;
        // The elephant takes two places here and three in the row above
        const upstairs = wrap(col + (row + 1) * 6 + Math.floor(firstPlace * 13), 13);
        if (place === 1 || upstairs < 2 || upstairs === (wrap(row, 2) ? 12 : 2)) continue;
        if (x < -halfX - 0.8 || x > halfX + 0.8 || y < -halfY - 0.1) continue;
        const dye = dyes[wrap(col * 3 + row * 2 + Math.floor(firstDye * 8), dyes.length)];
        const second = distinct(dye, [dyes[wrap(col + row + 3, dyes.length)], ...dyes], 80);
        const draw = (size: number, paint: (w: Wax) => void, turn = 0, dx = 0) => pen.at(x + dx, y + 0.01, size, (p) => paint(new Wax(p, waxAt(row, col), paper, (0.026 * strokeWidth) / size)), turn);
        const beast = (size: number, dx = 0) => {
          const kind = KINDS[wrap(col * 5 + row * 3 + Math.floor(firstKind * KINDS.length), KINDS.length)];
          const color = natural[kind] ?? dye;
          draw(size * animalSize, (w) => ZOO[kind](w, color, edgeOf(color), distinct(color, [second, ...dyes], 80), crayons, own[2] < 0.45), (own[3] - 0.5) * 0.16, dx);
        };
        if (place === 0) draw(1.02 * Math.min(1.1, animalSize), (w) => elephant(w, dye, edgeOf(dye), second, crayons), 0, across * 0.5);
        else if (place === 4) draw(0.52, (w) => cage(w, crayons, crayons.black));
        else if (place === 3) {
          if (own[0] < 0.4) draw(0.52, (w) => sun(w, crayons));
          else if (own[0] < 0.7) draw(0.5, (w) => house(w, crayons, seen(hues.gold)));
          else draw(0.52, (w) => tree(w, crayons, seen(hues.brown)));
        } else if (place === 12) draw(0.5, (w) => keeper(w, crayons));
        else if (own[1] < escapees) beast(0.5);
        else draw(0.5, (w) => flower(w, crayons, dye));
      }
    }
    ctx.restore();
  },
};
