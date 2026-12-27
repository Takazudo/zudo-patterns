import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stoneSize', label: 'Stone Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crackWidth', label: 'Crack Width', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'traffic', label: 'Traffic', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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
type Hues = ReturnType<typeof huesOf>;

// ── Small animals ─────────

/** The places of a row that can show: a thing at `i * step + shift` reaches `before` to the one side and `after` to the other */
function places(half: number, step: number, shift: number, before = step, after = before): number[] {
  const first = Math.ceil((-half - after - shift) / step);
  const count = Math.floor((half + before - shift) / step) - first + 1;
  return Array.from({ length: Math.max(0, count) }, (_, i) => first + i);
}
/** The entry at an index that can be negative or too large */
const ring = <T,>(list: readonly T[], index: number): T => list[wrap(Math.floor(index), list.length)];

// ── Ants ─────────

interface Ant {
  color: string;
  hat: string;
  /** 0 none, 1 cap, 2 top hat, 3 scarf */
  wears: number;
  /** 0 nothing, 1 leaf, 2 suitcase, 3 crumb, 4 berry, 5 umbrella */
  load: number;
  things: string;
}
const antFace = (pen: Pen, { line, white, rose }: Hues, color: string, x: number, y: number) => {
  for (const s of [-1, 1]) {
    pen.disc(white, x + s * 0.02, y - 0.006, 0.017, 0.019);
    pen.disc(line, x + s * 0.02 + 0.003, y - 0.004, 0.009, 0.011);
  }
  pen.disc(lerpColor(color, rose, 0.6), x + 0.038, y + 0.018, 0.009, 0.006);
  pen.arc(distinct(color, [white, line], 90), 0.008, x + 0.004, y + 0.018, 0.014, 0.2, Math.PI - 0.2);
};
const antHat = (pen: Pen, wears: number, color: string, x: number, y: number) => {
  if (wears === 1) {
    pen.form(color, (c) => {
      c.arc(x, y, 0.045, Math.PI, 0);
      c.lineTo(x + 0.08, y + 0.006);
      c.closePath();
    });
  } else if (wears === 2) {
    pen.box(color, x - 0.032, y - 0.075, 0.064, 0.075, 0.006);
    pen.box(color, x - 0.055, y - 0.01, 0.11, 0.016, 0.006);
  } else if (wears === 3) pen.poly(color, [[x - 0.055, y + 0.02], [x, y - 0.045], [x + 0.055, y + 0.02]]);
};
/** Walks to the right; feet on y = 0, about 0.36 long */
function ant(pen: Pen, hues: Hues, a: Ant) {
  const { line, white, red, green } = hues;
  const { color, load, things } = a;
  for (const [x, foot] of [[-0.04, -0.1], [-0.01, -0.03], [0.02, 0.03], [0.04, 0.1]]) pen.line(line, 0.013, [x, -0.075], [mix(x, foot, 0.6), -0.055], [foot, 0], [foot + 0.014, 0]);
  pen.ball(color, -0.115, -0.105, 0.075, 0.058, -0.18);
  for (const x of [-0.14, -0.1]) pen.line(lerpColor(color, white, 0.35), 0.009, [x, -0.15], [x - 0.012, -0.062]);
  pen.ball(color, 0, -0.085, 0.052, 0.038);
  pen.ball(color, 0.092, -0.13, 0.056, 0.054);
  for (const [x, y] of [[0.1, -0.225], [0.15, -0.2]]) pen.curve(line, 0.01, [[0.1, -0.175], [x, y + 0.02], [x + 0.03, y]]);
  antFace(pen, hues, color, 0.1, -0.13);
  antHat(pen, a.wears, a.hat, 0.09, -0.166);
  if (load === 0) return;
  // Everything is carried above the back
  for (const x of [-0.03, 0.02]) pen.line(line, 0.012, [x, -0.1], [x - 0.01, -0.19]);
  if (load === 1) {
    pen.blob(green, [[-0.24, -0.23], [-0.12, -0.33], [0.05, -0.3], [0.1, -0.2], [-0.05, -0.18]]);
    pen.line(lerpColor(green, white, 0.45), 0.01, [-0.2, -0.235], [0.07, -0.225]);
  } else if (load === 2) {
    pen.box(things, -0.1, -0.31, 0.17, 0.115, 0.015);
    pen.arc(line, 0.012, -0.015, -0.31, 0.03, Math.PI, TAU);
    pen.line(lerpColor(things, white, 0.5), 0.014, [-0.06, -0.305], [-0.06, -0.2]);
  } else if (load === 3) {
    pen.blob(lerpColor(hues.sand, hues.orange, 0.25), [[-0.13, -0.2], [-0.11, -0.32], [0.02, -0.35], [0.1, -0.27], [0.07, -0.19]]);
    for (const [x, y] of [[-0.05, -0.28], [0.03, -0.25]]) pen.disc(white, x, y, 0.015);
  } else if (load === 4) {
    pen.ball(red, -0.02, -0.26, 0.075);
    pen.disc(white, -0.045, -0.285, 0.015);
    pen.line(green, 0.016, [-0.02, -0.33], [0.02, -0.375]);
  } else {
    pen.line(line, 0.014, [0, -0.1], [0, -0.3]);
    pen.form(things, (c) => {
      c.arc(0, -0.28, 0.12, Math.PI, 0);
      c.quadraticCurveTo(0.08, -0.31, 0.04, -0.28);
      c.quadraticCurveTo(0, -0.31, -0.04, -0.28);
      c.quadraticCurveTo(-0.08, -0.31, -0.12, -0.28);
    });
  }
}
/** Comes towards us or goes away; feet on y = 0 */
function antFront(pen: Pen, hues: Hues, a: Ant, away: boolean) {
  const { line, white } = hues;
  const { color } = a;
  for (const s of [-1, 1]) for (const [y, foot, x] of [[-0.1, -0.12, 0.13], [-0.08, -0.04, 0.12], [-0.06, 0, 0.07]]) pen.line(line, 0.013, [s * 0.03, y], [s * x * 0.8, y - 0.03], [s * x, foot]);
  if (away) {
    pen.ball(color, 0, -0.18, 0.05, 0.05);
    antHat(pen, a.wears, a.hat, 0, -0.21);
    pen.ball(color, 0, -0.085, 0.07, 0.078);
    for (const y of [-0.11, -0.07]) pen.line(lerpColor(color, white, 0.35), 0.009, [-0.055, y], [0.055, y]);
    return;
  }
  pen.ball(color, 0, -0.07, 0.05, 0.06);
  if (a.load === 2) {
    pen.box(a.things, 0.06, -0.09, 0.1, 0.08, 0.01);
    pen.arc(line, 0.01, 0.11, -0.09, 0.02, Math.PI, TAU);
  }
  for (const s of [-1, 1]) pen.curve(line, 0.01, [[s * 0.02, -0.21], [s * 0.05, -0.26], [s * 0.09, -0.27]]);
  pen.ball(color, 0, -0.165, 0.062, 0.057);
  antFace(pen, hues, color, 0, -0.165);
  antHat(pen, a.wears, a.hat, 0, -0.2);
}

// ── The town ─────────

/** A house on y = 0, about 0.3 wide */
function house(pen: Pen, { line, white, gold, red, brown }: Hues, kind: number, wall: string, roof: string) {
  if (kind === 0) {
    pen.box(wall, -0.13, -0.24, 0.26, 0.24, 0.01);
    pen.poly(roof, [[-0.17, -0.23], [0, -0.38], [0.17, -0.23]]);
    pen.box(brown, -0.035, -0.11, 0.07, 0.11, [0.035, 0.035, 0, 0], 0);
    for (const x of [-0.085, 0.085]) pen.disc(gold, x, -0.16, 0.026);
  } else if (kind === 1) {
    // An acorn
    pen.blob(wall, [[-0.12, -0.22], [0.12, -0.22], [0.11, -0.07], [0.05, 0], [-0.05, 0], [-0.11, -0.07]]);
    pen.blob(roof, [[-0.15, -0.2], [-0.12, -0.31], [0, -0.36], [0.12, -0.31], [0.15, -0.2], [0, -0.225]]);
    pen.line(roof, 0.026, [0, -0.35], [0.02, -0.41]);
    pen.disc(line, 0, -0.06, 0.035, 0.05);
    for (const x of [-0.06, 0.06]) pen.disc(gold, x, -0.15, 0.024);
  } else if (kind === 2) {
    // A matchbox on end, four floors
    pen.box(roof, -0.1, -0.46, 0.2, 0.46, 0.01);
    pen.box(wall, -0.07, -0.43, 0.14, 0.32, 0.005, 0);
    for (const y of [-0.39, -0.29, -0.19]) for (const x of [-0.045, 0.015]) pen.flat(gold, x, y, 0.032, 0.05);
    pen.box(line, -0.028, -0.08, 0.056, 0.08, 0.008, 0);
  } else {
    // A mushroom with a chimney
    pen.box(red, 0.06, -0.36, 0.045, 0.1, 0);
    pen.box(wall, -0.075, -0.2, 0.15, 0.2, 0.03);
    pen.blob(roof, [[-0.18, -0.18], [-0.13, -0.29], [0, -0.33], [0.13, -0.29], [0.18, -0.18], [0, -0.165]]);
    for (const [x, y] of [[-0.09, -0.24], [0.02, -0.28], [0.1, -0.23]]) pen.disc(white, x, y, 0.022);
    pen.box(brown, -0.03, -0.1, 0.06, 0.1, [0.03, 0.03, 0, 0], 0);
  }
}
function lamp(pen: Pen, line: string, glow: string) {
  pen.disc(withAlpha(glow, 0.35), 0, -0.36, 0.1);
  pen.line(line, 0.02, [0, 0], [0, -0.33]);
  pen.ball(glow, 0, -0.36, 0.042);
  pen.line(line, 0.018, [-0.035, 0], [0.035, 0]);
}
/** A beetle with a timetable; 0.95 long, wheels on y = 0 */
function tram(pen: Pen, hues: Hues, shell: string, riders: readonly string[]) {
  const { line, white, gold } = hues;
  for (const x of [-0.32, -0.12, 0.08, 0.26]) pen.line(line, 0.022, [x, -0.07], [x + 0.04, -0.03], [x + 0.02, 0]);
  pen.ball(line, 0.42, -0.15, 0.1, 0.095, 0, 0);
  for (const y of [-0.3, -0.25]) pen.curve(line, 0.014, [[0.46, -0.22], [0.52, y], [0.58, y - 0.01]]);
  pen.form(shell, (c) => {
    c.moveTo(-0.46, -0.06);
    c.bezierCurveTo(-0.5, -0.36, -0.2, -0.43, 0, -0.43);
    c.bezierCurveTo(0.24, -0.43, 0.4, -0.34, 0.4, -0.06);
    c.closePath();
  });
  pen.box(white, -0.35, -0.29, 0.65, 0.12, 0.03);
  riders.forEach((tone, i) => {
    const x = -0.27 + i * 0.16;
    pen.disc(tone, x, -0.215, 0.05, 0.048);
    for (const s of [-1, 1]) pen.disc(white, x + s * 0.017, -0.222, 0.013);
    for (const s of [-1, 1]) pen.disc(line, x + s * 0.017 + 0.003, -0.22, 0.007);
  });
  for (const x of [-0.19, -0.03, 0.13]) pen.flat(line, x - 0.008, -0.29, 0.016, 0.12);
  pen.flat(gold, -0.45, -0.13, 0.84, 0.026);
  pen.ball(white, 0.46, -0.17, 0.026, 0.028, 0, 0);
  pen.disc(line, 0.466, -0.168, 0.014);
  pen.disc(gold, 0.51, -0.115, 0.018);
}

// scheme-mode: semantic — bg tints the joints, foregrounds for ants, houses and traffic
export const paverCrackAnts: PatternGenerator = {
  name: 'paver-crack-ants',
  displayName: 'Paver Crack Ants',
  description:
    'Between the paving stones the ants have a city with evening traffic. A crumb blocks the junction, the tram is a beetle, a chewing gum is the town square, and a shoe is announced for noon.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stoneSize = getParam(options, paramDefs, 'stoneSize');
    const crackWidth = getParam(options, paramDefs, 'crackWidth');
    const traffic = getParam(options, paramDefs, 'traffic');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const hues = huesOf(look);
    const { white, line, red, orange, gold, green, blue, sky, plum, rose, brown, sand } = hues;
    const by = (level: number) => lerpColor(ink, pale, level);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.35, 80);
    const first = rolls(forkRand(rand), 8);
    const cellAt = forkPlaces(rand);
    const extraAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.01);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const crack = 0.4 * crackWidth;
    const [across, down] = [1.5 * stoneSize + crack, 0.98 * stoneSize + crack];
    const [offX, offY] = [(first[0] - 0.5) * across, (first[1] - 0.5) * down];
    const sandy = single ? by(night ? 0.42 : 0.84) : lerpColor(lerpColor(sand, orange, 0.2), ink, night ? 0.38 : 0.03);
    const track = lerpColor(sandy, ink, 0.13);
    const stone = single ? by(night ? 0.2 : 0.52) : lerpColor(lerpColor(ink, white, night ? 0.24 : 0.56), blue, 0.12);
    const stones = [stone, lerpColor(stone, white, 0.09), lerpColor(stone, ink, 0.08), lerpColor(stone, single ? white : sand, 0.14)];
    const edge = lerpColor(stone, ink, 0.4);
    const antTones = single ? [by(0.06), by(0.22)] : [lerpColor(ink, brown, 0.3), lerpColor(brown, ink, 0.25), lerpColor(red, ink, 0.45)];
    const walls = single ? [by(1), by(0.9)] : [white, lerpColor(gold, white, 0.5), lerpColor(rose, white, 0.45), lerpColor(sky, white, 0.4)];
    const roofs = single ? [by(0.2), by(0.42)] : [red, blue, green, plum, orange];
    const glow = single ? by(1) : lerpColor(gold, white, 0.35);

    // The joints: sand with a track in the middle
    pen.flat(sandy, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const cols = places(halfX, across, offX, 0.45, across + 0.3);
    const rows = places(halfY, down, offY, 0.7, down + 0.3);
    for (const row of rows) {
      const y = row * down + offY + crack * 0.2;
      for (const i of places(halfX, 0.26, offX)) pen.flat(track, offX + i * 0.26, y - 0.012, 0.15, 0.024);
    }
    for (const col of cols) for (const j of places(halfY, 0.26, offY)) pen.flat(track, col * across + offX - 0.012, offY + j * 0.26, 0.024, 0.15);

    // Slabs; the joints inside a group are thin
    for (const row of rows) for (const col of cols) {
      const own = rolls(cellAt(row, col), 8);
      const [x0, y0] = [offX + col * across + crack / 2, offY + row * down + crack / 2];
      const [w, h] = [across - crack, down - crack];
      const laying = wrap(col * 2 + row * 3 + Math.floor(first[2] * 5), 5);
      const slabs: readonly (readonly [number, number, number, number])[] = laying === 0 ? [[0, 0, 0.62, 1], [0.62, 0, 0.38, 0.5], [0.62, 0.5, 0.38, 0.5]]
        : laying === 1 ? [[0, 0, 0.34, 0.5], [0.34, 0, 0.66, 0.5], [0, 0.5, 0.66, 0.5], [0.66, 0.5, 0.34, 0.5]]
          : laying === 2 ? [[0, 0, 0.25, 1], [0.25, 0, 0.5, 0.34], [0.25, 0.34, 0.5, 0.33], [0.25, 0.67, 0.5, 0.33], [0.75, 0, 0.25, 1]]
            : laying === 3 ? [[0, 0, 0.7, 0.36], [0.7, 0, 0.3, 0.68], [0.3, 0.68, 0.7, 0.32], [0, 0.36, 0.3, 0.64], [0.3, 0.36, 0.4, 0.32]]
              : [[0, 0, 1, 1]];
      const gap = 0.045;
      pen.box(edge, x0 - 0.012, y0 + 0.02, w + 0.024, h + 0.025, 0.06, 0);
      slabs.forEach(([a, b, c, d], k) => {
        const tone = ring(stones, k + col + row * 2 + own[0] * 3);
        const [sx, sy, sw, sh] = [x0 + a * w + (a > 0 ? gap / 2 : 0), y0 + b * h + (b > 0 ? gap / 2 : 0), c * w - (a > 0 ? gap / 2 : 0) - (a + c < 0.99 ? gap / 2 : 0), d * h - (b > 0 ? gap / 2 : 0) - (b + d < 0.99 ? gap / 2 : 0)];
        pen.box(tone, sx, sy, sw, sh, 0.05, 0.012, edge);
        pen.line(lerpColor(tone, white, 0.3), 0.014, [sx + 0.05, sy + 0.025], [sx + sw - 0.05, sy + 0.025]);
        for (const [m, n] of [[0.2, 0.3], [0.7, 0.72], [0.82, 0.24]]) pen.disc(lerpColor(tone, ink, 0.12), sx + sw * m, sy + sh * n, 0.016, 0.011);
      });
      // A print here and there
      const [px, py] = [x0 + w * (laying === 0 ? 0.31 : 0.5), y0 + h * (laying === 1 ? 0.75 : laying === 2 ? 0.17 : 0.52)];
      const print = lerpColor(stone, ink, 0.26);
      if (laying === 4) {
        // A shoe has been here before
        pen.at(px, py, 1, (p) => {
          p.blob(print, [[-0.44, -0.1], [-0.3, -0.13], [-0.18, -0.09], [-0.18, 0.09], [-0.3, 0.13], [-0.44, 0.1]], 0);
          p.blob(print, [[-0.1, -0.08], [0.1, -0.13], [0.34, -0.17], [0.47, -0.08], [0.47, 0.07], [0.3, 0.15], [0.08, 0.11], [-0.1, 0.08]], 0);
          for (const t of [0.02, 0.12, 0.22, 0.32]) p.line(stone, 0.026, [t - 0.03, -0.17], [t + 0.03, 0], [t - 0.03, 0.17]);
          for (const t of [-0.35, -0.27]) p.line(stone, 0.026, [t, -0.14], [t, 0.14]);
        }, (own[1] - 0.5) * 0.4, own[2] < 0.5);
      } else if (laying === 0) {
        for (let k = 0; k < 4; k++) pen.disc(print, ...polar(0.1, -2.6 + k * 0.69, px, py), 0.034, 0.042);
        pen.disc(print, px, py + 0.02, 0.062, 0.05);
      }
    }

    // What happens in the streets
    const antOf = (rand: Rand): Ant => {
      const own = rolls(rand, 5);
      return {
        color: distinct(sandy, [pick(antTones, own[0]), ink], 100),
        hat: distinct(sandy, [pick([red, blue, green, plum], own[1]), ink], 60),
        wears: Math.floor(own[2] * 4),
        load: Math.floor(own[3] * 6),
        things: distinct(sandy, [pick([red, blue, plum, green, white], own[4]), ink], 60),
      };
    };
    const plotOf = (row: number, col: number) => wrap(col * 2 + row * 3 + Math.floor(first[3] * 5), 5);
    for (const row of rows) {
      const y = row * down + offY;
      const floor = y + crack * 0.36;
      for (const col of cols) {
        const own = rolls(cellAt(row, col, 1), 8);
        const x = col * across + offX;
        const mid = [x + crack / 2, x + across - crack / 2] as const;
        // Houses stand with their backs to the stones
        for (const [k, t] of [0.13, 0.5, 0.87].entries()) {
          const kind = wrap(col + row * 2 + k * 3 + Math.floor(own[0] * 2), 4);
          pen.at(mix(mid[0], mid[1], t) + (own[1 + k] - 0.5) * 0.12, y - crack * 0.12, 0.98, (p) => house(p, hues, kind, ring(walls, k + col + row), distinct(ring(walls, k + col + row), [ring(roofs, k * 2 + col + row * 3), ink], 80)));
        }
        for (const t of [0.31, 0.69]) pen.at(mix(mid[0], mid[1], t), y - crack * 0.1, 0.9, (p) => lamp(p, line, glow));
        // Street from the junction downwards
        for (const k of [0, 1, 2]) {
          const mine = rolls(extraAt(row, col, k), 3);
          const a = antOf(extraAt(row, col, 10 + k));
          if (mine[0] < traffic) pen.at(x + (k % 2 ? 0.09 : -0.09) * crackWidth, y + crack * 0.62 + (k + 0.75) * ((down - crack) / 3), 1, (p) => antFront(p, hues, a, k % 2 === 1));
        }
        const rides = wrap(col + row * 2 + Math.floor(first[4] * 3), 3) === 0;
        if (rides) {
          const shell = distinct(sandy, [ring([green, red, blue, plum], col + row), ink], 70);
          pen.at(mix(mid[0], mid[1], 0.42 + own[5] * 0.12), floor + 0.02, 1, (p) => tram(p, hues, shell, [0, 1, 2, 3].map((k) => ring(antTones, k + col))), 0, own[6] < 0.5);
        } else for (const k of [0, 1, 2, 3]) {
          const mine = rolls(extraAt(row, col, 4 + k), 3);
          const a = antOf(extraAt(row, col, 14 + k));
          if (mine[0] < traffic) pen.at(mix(mid[0], mid[1], 0.14 + k * 0.24), floor + (k % 2) * 0.03, 1.02, (p) => ant(p, hues, a), 0, wrap(row + col, 2) === 1);
        }
      }
      // Junctions
      for (const col of cols) {
        const x = col * across + offX;
        const plot = plotOf(row, col);
        const own = rolls(cellAt(row, col, 2), 4);
        if (plot === 0) pen.at(x, y + 0.02, 1, (p) => {
          // Nothing moves until this has been eaten
          const crust = distinct(sandy, [single ? by(0.6) : lerpColor(gold, orange, 0.45), ink], 40);
          p.disc(withAlpha(ink, 0.2), 0, 0.17, 0.32, 0.05);
          p.poly(crust, [[-0.27, 0.12], [-0.3, -0.05], [-0.2, -0.13], [-0.18, -0.26], [-0.02, -0.24], [0.08, -0.33], [0.2, -0.24], [0.22, -0.1], [0.3, -0.02], [0.25, 0.13], [0.08, 0.17], [-0.1, 0.15]]);
          for (const [a, b, r] of [[-0.13, -0.1, 0.036], [0.05, -0.17, 0.045], [0.14, -0.03, 0.034], [-0.03, 0.03, 0.04], [-0.18, 0.04, 0.024]]) p.disc(lerpColor(crust, line, 0.28), a, b, r, r * 0.75);
          for (const s of [-1, 1]) p.at(s * 0.42, 0.2, 1.05, (q) => ant(q, hues, { ...antOf(extraAt(row, col, 20 + s)), load: 0 }), s * 0.12, s > 0);
          p.at(0.02, -0.3, 0.95, (q) => antFront(q, hues, { ...antOf(extraAt(row, col, 23)), load: 0 }, false));
        });
        else if (plot === 1) pen.at(x, y, 1, (p) => {
          // The town square, slightly sticky
          const gum = distinct(sandy, [single ? by(0.66) : lerpColor(rose, white, 0.15), pale, ink], 40);
          p.blob(gum, [[-0.42, 0.02], [-0.33, -0.17], [-0.06, -0.21], [0.2, -0.22], [0.4, -0.08], [0.41, 0.12], [0.2, 0.24], [-0.05, 0.21], [-0.28, 0.22]]);
          p.limb(lerpColor(gum, white, 0.55), [[-0.3, -0.06], [-0.18, -0.13], [0, -0.15]], [0.012, 0.022, 0.01], 0);
          p.ball(lerpColor(sky, white, 0.3), 0, 0.03, 0.14, 0.06);
          p.box(white, -0.03, -0.13, 0.06, 0.16, 0.01);
          for (const s of [-1, 1]) p.curve(distinct(gum, [blue, white], 60), 0.016, [[0, -0.14], [s * 0.05, -0.19], [s * 0.1, -0.03]]);
          for (const s of [-1, 1]) p.at(s * 0.26, 0.13, 0.95, (q) => antFront(q, hues, { ...antOf(extraAt(row, col, 26 + s)), load: 0 }, false));
        });
        else if (plot === 2) pen.at(x, y + 0.13, 1, (p) => {
          // A tuft of grass is a park with a bench
          const blade = distinct(sandy, [single ? by(0.36) : green, ink], 60);
          for (const [a, b, c, tone] of [[-0.22, -0.4, -0.34, 1], [-0.1, -0.14, -0.52, 0], [0, 0.03, -0.62, 1], [0.1, 0.2, -0.5, 0], [0.2, 0.4, -0.36, 1], [0.03, -0.27, -0.44, 1], [0.05, 0.3, -0.42, 0]]) p.poly(tone ? blade : lerpColor(blade, white, 0.22), [[a - 0.045, 0], [mix(a, b, 0.5) - 0.025, c * 0.6], [b, c], [mix(a, b, 0.5) + 0.03, c * 0.55], [a + 0.045, 0]], 0.009);
          p.ball(gold, -0.15, -0.5, 0.05);
          p.disc(orange, -0.15, -0.5, 0.022);
          p.box(brown, -0.17, -0.07, 0.34, 0.03, 0.005);
          for (const s of [-1, 1]) p.line(line, 0.016, [s * 0.13, -0.04], [s * 0.13, 0.03]);
          p.at(-0.06, -0.05, 0.85, (q) => antFront(q, hues, { ...antOf(extraAt(row, col, 30)), load: 0 }, false));
        });
        else if (plot === 3) pen.at(x, y + 0.12, 1, (p) => {
          // The shoe is announced: today, when the sun is at the top
          for (const s of [-1, 1]) p.line(line, 0.028, [s * 0.2, 0.05], [s * 0.2, -0.2]);
          p.box(white, -0.31, -0.6, 0.62, 0.44, 0.02);
          p.box(distinct(white, [red, ink], 80), -0.31, -0.6, 0.62, 0.06, [0.02, 0.02, 0, 0], 0);
          p.at(0, -0.47, 1, (q) => {
            q.disc(gold, 0, 0, 0.034);
            for (let k = 0; k < 8; k++) q.line(gold, 0.012, polar(0.046, k * 0.785), polar(0.064, k * 0.785));
          });
          p.blob(distinct(white, [blue, ink], 80), [[-0.2, -0.36], [-0.09, -0.38], [-0.03, -0.31], [0.1, -0.28], [0.2, -0.25], [0.21, -0.21], [-0.2, -0.21]], 0.008);
          p.flat(line, -0.21, -0.215, 0.43, 0.024);
          p.line(red, 0.02, [0.25, -0.5], [0.25, -0.3]);
          p.facet(red, [0.215, -0.31], [0.285, -0.31], [0.25, -0.25]);
          for (const s of [-1, 1]) p.at(s * 0.33, 0.13, 1, (q) => ant(q, hues, { ...antOf(extraAt(row, col, 33 + s)), load: own[1] < 0.5 ? 2 : 0 }), 0, s > 0);
        });
        else pen.at(x, y + 0.1, 1, (p) => {
          // Somebody small directs the rest
          const base = distinct(sandy, [red, ink], 60);
          p.ball(base, 0, 0.01, 0.13, 0.05);
          p.ball(white, 0, -0.02, 0.1, 0.035);
          p.at(0, -0.02, 1.15, (q) => antFront(q, hues, { ...antOf(extraAt(row, col, 36)), load: 0, wears: 1 }, false));
          for (const s of [-1, 1]) p.disc(distinct(sandy, [s > 0 ? green : red, ink], 60), s * 0.17, -0.17, 0.045);
        });
      }
    }
    ctx.restore();
  },
};
