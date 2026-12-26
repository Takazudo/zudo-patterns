import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'birdSize', label: 'Bird Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dusterKinds', label: 'Duster Kinds', min: 1, max: 5, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'helpers', label: 'Helpers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Small animals ─────────

/** The places of a row that can show: a thing at `i * step + shift` reaches `before` to the one side and `after` to the other */
function places(half: number, step: number, shift: number, before = step, after = before): number[] {
  const first = Math.ceil((-half - after - shift) / step);
  const count = Math.floor((half + before - shift) / step) - first + 1;
  return Array.from({ length: Math.max(0, count) }, (_, i) => first + i);
}
/** The entry at an index that can be negative or too large */
const ring = <T,>(list: readonly T[], index: number): T => list[wrap(Math.floor(index), list.length)];

// ── The cleaners ─────────

interface Cleaner {
  feather: string;
  bare: string;
  apron: string;
  mark: string;
  design: number;
  duster: number;
  tuft: string;
  scarf: string;
  mood: 'calm' | 'keen' | 'shut';
}
/** What sits at the end of a wing; the handle goes from (0, 0) up, 0.5 long */
function duster(pen: Pen, { line, white, gold }: Hues, kind: number, tuft: string) {
  pen.line(line, 0.05, [0, 0.05], [0, -0.26]);
  pen.line(gold, 0.03, [0, 0.05], [0, -0.26]);
  const dark = lerpColor(tuft, line, 0.25);
  if (kind === 0) {
    // A cloud of feathers
    for (const [x, y] of [[-0.09, -0.3], [0.09, -0.3], [-0.12, -0.41], [0.12, -0.41], [-0.06, -0.52], [0.06, -0.52]]) pen.ball(tuft, x, y, 0.085);
    pen.ball(tuft, 0, -0.41, 0.12, 0.13, 0, 0);
    for (const [x, y] of [[-0.05, -0.34], [0.06, -0.38], [-0.03, -0.46]]) pen.arc(dark, 0.016, x, y, 0.045, 0.3, Math.PI - 0.3);
  } else if (kind === 1) {
    // Three long plumes
    for (const s of [-1, 1, 0]) pen.limb(s ? tuft : lerpColor(tuft, white, 0.35), [[0, -0.24], [s * 0.1, -0.42], [s * 0.2, -0.58]], [0.03, 0.085, 0.03]);
  } else if (kind === 2) {
    // A broad mop
    for (let i = -3; i < 4; i++) pen.limb(i % 2 ? tuft : lerpColor(tuft, white, 0.35), [[i * 0.018, -0.25], [i * 0.055, -0.38], [i * 0.062, -0.5]], [0.02, 0.034, 0.034]);
    pen.box(line, -0.07, -0.29, 0.14, 0.06, 0.02, 0);
  } else if (kind === 3) {
    // A brush for difficult corners
    pen.box(tuft, -0.09, -0.56, 0.18, 0.32, 0.08);
    for (const y of [-0.5, -0.42, -0.34]) pen.line(white, 0.026, [-0.085, y + 0.02], [0.085, y - 0.02]);
  } else {
    // A cloth, folded once
    pen.poly(tuft, [[-0.13, -0.2], [0.02, -0.28], [0.14, -0.22], [0.17, -0.44], [0.03, -0.52], [-0.12, -0.44]]);
    for (const [x, y] of [[-0.05, -0.34], [0.07, -0.38], [0.01, -0.44], [0.08, -0.28]]) pen.disc(white, x, y, 0.024);
  }
}
/** Feet on y = 0, about 1.4 high, looks to the right; `head` is where the head is held */
function ostrich(pen: Pen, hues: Hues, c: Cleaner, head: Dot, reach: Dot, lean: number) {
  const { line, white, orange, rose } = hues;
  const { feather, bare } = c;
  const lower = lerpColor(bare, line, 0.12);
  // Legs with knees that bend the other way
  for (const [x, foot, tone] of [[0.03, 0.2, lower], [-0.09, -0.12, bare]] as const) {
    pen.limb(tone, [[x, -0.5], [x - 0.07, -0.28], [foot, -0.03]], [0.055, 0.034, 0.026]);
    pen.limb(tone, [[foot - 0.02, -0.02], [foot + 0.12, -0.012]], [0.03, 0.022]);
  }
  // Tail
  for (const [x, y] of [[-0.46, -0.72], [-0.5, -0.61], [-0.44, -0.52]]) pen.ball(white, x, y, 0.105, 0.075, 0.2);
  // Neck, then the body over it
  const [hx, hy] = head;
  pen.limb(bare, [[0.24, -0.62], [0.42, -0.7], [mix(0.42, hx, 0.35) + 0.05, mix(-0.7, hy, 0.5)], [hx - 0.04, hy + 0.02]], [0.085, 0.058, 0.045, 0.05]);
  for (const [x, y] of [[-0.3, -0.76], [-0.08, -0.82], [0.14, -0.77], [-0.4, -0.6], [0.24, -0.62], [-0.24, -0.47], [0, -0.44], [0.17, -0.5]]) pen.ball(feather, x, y, 0.13);
  pen.ball(feather, -0.07, -0.63, 0.33, 0.2, 0, 0);
  // Apron
  const bib: Dot[] = [[0.02, -0.84], [0.27, -0.8], [0.33, -0.6], [0.24, -0.34], [0.02, -0.29], [-0.14, -0.35], [-0.09, -0.6]];
  pen.blob(c.apron, bib);
  pen.clip((ctx) => traceSmooth(ctx, bib), () => {
    if (c.design === 0) for (let j = 0; j < 6; j++) for (let i = 0; i < 6; i++) {
      if ((i + j) % 2 === 0) pen.flat(c.mark, -0.18 + i * 0.09, -0.86 + j * 0.1, 0.09, 0.1);
    } else if (c.design === 1) for (let j = 0; j < 5; j++) for (let i = 0; i < 5; i++) pen.disc(c.mark, -0.13 + (i + (j % 2) * 0.5) * 0.11, -0.8 + j * 0.115, 0.032);
    else if (c.design === 2) for (let i = 0; i < 6; i++) pen.flat(c.mark, -0.17 + i * 0.1, -0.9, 0.05, 0.7);
    else {
      for (let j = 0; j < 3; j++) pen.line(c.mark, 0.045, ...Array.from({ length: 8 }, (_, i): Dot => [-0.2 + i * 0.09, -0.74 + j * 0.17 + (i % 2 ? 0.035 : -0.035)]));
    }
  });
  pen.limb(c.apron, [[-0.12, -0.58], [-0.3, -0.62], [-0.44, -0.6]], [0.02, 0.018, 0.018]);
  for (const s of [-1, 1]) pen.ball(c.apron, -0.46, -0.6 + s * 0.055, 0.06, 0.034, s * 0.7);
  // The wing that works
  const [rx, ry] = reach;
  const wing: Dot[] = [[-0.12, -0.7], [mix(-0.12, rx, 0.55), mix(-0.7, ry, 0.4) + 0.05], [rx, ry]];
  pen.at(rx, ry, 0.88, (p) => duster(p, hues, c.duster, c.tuft), lean);
  pen.limb(feather, wing, [0.12, 0.095, 0.045]);
  for (const t of [0.45, 0.62, 0.78]) {
    const [x, y] = between(wing[0], wing[2], t);
    pen.disc(white, x, y + 0.085, 0.052, 0.036, 0.5);
  }
  // Head
  pen.at(hx, hy, 1, (p) => {
    p.poly(orange, [[0.07, -0.05], [0.24, 0.02], [0.23, 0.045], [0.07, 0.06]]);
    p.line(line, 0.012, [0.09, 0.022], [0.22, 0.032]);
    p.ball(bare, 0, 0, 0.115, 0.1);
    // The scarf keeps the dust out
    p.blob(c.scarf, [[-0.12, 0.02], [-0.12, -0.07], [-0.03, -0.14], [0.07, -0.11], [0.09, -0.055], [-0.02, -0.055]]);
    for (const [x, y] of [[-0.06, -0.07], [0.02, -0.1]]) p.disc(white, x, y, 0.014);
    for (const s of [-1, 1]) p.ball(c.scarf, -0.16, 0.0 + s * 0.04, 0.05, 0.026, s * 0.6);
    if (c.mood === 'shut') p.arc(line, 0.02, 0.03, -0.01, 0.032, 0.2, Math.PI - 0.2);
    else {
      p.ball(white, 0.035, -0.005, 0.044, 0.048, 0, 0.01);
      p.disc(line, 0.048 + (c.mood === 'keen' ? 0.006 : -0.004), 0.0, 0.026, 0.03);
      p.line(line, 0.014, [-0.01, -0.03], [-0.035, -0.055]);
      p.line(line, 0.014, [0.02, -0.05], [0.01, -0.075]);
    }
    p.disc(rose, -0.02, 0.045, 0.024, 0.016);
  });
}

// ── What has to be clean ─────────

/** The lion lies very still; about 1 wide */
function lion(pen: Pen, { line, white, orange, gold, brown }: Hues, coat: string) {
  const mane = distinct(coat, [lerpColor(brown, orange, 0.4), orange, line], 60);
  pen.limb(coat, [[-0.46, -0.1], [-0.66, -0.06], [-0.74, -0.2]], [0.03, 0.028, 0.024]);
  pen.ball(mane, -0.75, -0.24, 0.055, 0.075);
  pen.blob(coat, [[-0.44, -0.26], [-0.2, -0.36], [0.14, -0.34], [0.3, -0.1], [0.2, 0], [-0.4, 0], [-0.52, -0.1]]);
  pen.ball(coat, -0.36, -0.1, 0.15, 0.1);
  for (const x of [0.2, 0.36]) pen.limb(coat, [[x - 0.1, -0.05], [x + 0.12, -0.03]], [0.055, 0.05]);
  pen.at(0.2, -0.42, 1, (p) => {
    for (let i = 0; i < 13; i++) p.ball(i % 2 ? mane : lerpColor(mane, line, 0.2), ...polar(0.23, (i / 13) * TAU), 0.088);
    p.disc(mane, 0, 0, 0.23);
    p.ball(coat, 0, 0.01, 0.165, 0.16);
    for (const s of [-1, 1]) {
      p.ball(coat, s * 0.13, -0.13, 0.05);
      // Eyes shut, breath held
      p.arc(line, 0.02, s * 0.07, -0.02, 0.034, 0.2, Math.PI - 0.2);
      p.disc(white, s * 0.04, 0.08, 0.05, 0.04);
    }
    p.facet(line, [-0.032, 0.03], [0.032, 0.03], [0, 0.065]);
    p.ball(line, 0, 0.115, 0.016, 0.014, 0, 0);
  });
  // Not a hair out of place: a sparkle
  for (const [x, y] of [[0.52, -0.66], [0.6, -0.5]]) pen.facet(gold, [x, y - 0.07], [x + 0.018, y - 0.018], [x + 0.07, y], [x + 0.018, y + 0.018], [x, y + 0.07], [x - 0.018, y + 0.018], [x - 0.07, y], [x - 0.018, y - 0.018]);
}
/** One side is done, the stripes on the other are still under dust */
function zebra(pen: Pen, { line, white, sand }: Hues) {
  const dusty = lerpColor(sand, line, 0.12);
  for (const [x, tone] of [[-0.2, dusty], [0.28, lerpColor(white, line, 0.14)], [-0.32, dusty], [0.18, white]] as const) {
    pen.limb(tone, [[x, -0.42], [x, -0.2], [x, -0.03]], [0.075, 0.042, 0.042]);
    if (x > 0) for (const y of [-0.28, -0.2, -0.12]) pen.line(line, 0.022, [x - 0.036, y], [x + 0.036, y]);
    pen.box(line, x - 0.045, -0.05, 0.09, 0.05, 0.01, 0);
  }
  pen.limb(dusty, [[-0.4, -0.58], [-0.5, -0.4], [-0.48, -0.26]], [0.026, 0.02, 0.03]);
  const body: Dot[] = [[-0.38, -0.66], [0, -0.66], [0.32, -0.7], [0.38, -0.5], [0.24, -0.36], [0, -0.34], [-0.32, -0.36], [-0.44, -0.5]];
  pen.blob(white, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    for (let i = 0; i < 5; i++) pen.limb(line, [[0.02 + i * 0.085, -0.78], [0.04 + i * 0.07, -0.55], [0.0 + i * 0.09, -0.38]], [0.022, 0.02, 0.008], 0);
    pen.blob(dusty, [[-0.6, -0.9], [-0.05, -0.8], [0.02, -0.62], [-0.06, -0.5], [0.02, -0.3], [-0.6, -0.2]], 0);
  });
  pen.limb(white, [[0.26, -0.6], [0.44, -0.84], [0.5, -0.94]], [0.12, 0.09, 0.08]);
  for (const [a, b] of [[[0.24, -0.76], [0.42, -0.64]], [[0.31, -0.85], [0.48, -0.74]], [[0.38, -0.92], [0.53, -0.83]]] as const) pen.line(line, 0.03, a, b);
  for (let i = 0; i < 4; i++) pen.ball(line, 0.22 + i * 0.068, -0.8 - i * 0.075, 0.042, 0.042, 0, 0);
  pen.ball(white, 0.42, -1.06, 0.035, 0.07, -0.2);
  pen.limb(white, [[0.48, -0.96], [0.64, -0.86], [0.68, -0.83]], [0.085, 0.066, 0.06]);
  pen.disc(line, 0.69, -0.82, 0.055, 0.05);
  pen.ball(white, 0.54, -0.95, 0.032, 0.036, 0, 0.008);
  pen.disc(line, 0.55, -0.945, 0.018);
}
function thorn(pen: Pen, trunk: string, crown: string, glint: string) {
  pen.limb(trunk, [[0, 0], [0.02, -0.5], [-0.14, -0.94]], [0.075, 0.045, 0.028]);
  pen.limb(trunk, [[0.02, -0.5], [0.2, -0.76], [0.28, -0.96]], [0.04, 0.03, 0.024]);
  for (const [x, y, w] of [[-0.24, -0.98, 0.32], [0.3, -1.0, 0.3], [0.02, -1.12, 0.36]]) pen.ball(crown, x, y, w, 0.1);
  for (const [x, y, w] of [[-0.24, -1.01, 0.18], [0.3, -1.03, 0.16], [0.02, -1.16, 0.2]]) pen.disc(glint, x, y, w, 0.03);
}
/** Dust: round, flat and offended */
function dust(pen: Pen, color: string, line: string, face: boolean) {
  const low = lerpColor(color, line, 0.16);
  for (const [x, y, r] of [[-0.24, -0.09, 0.11], [0.25, -0.1, 0.12], [-0.1, -0.17, 0.14], [0.1, -0.18, 0.15], [0, -0.09, 0.12]]) pen.ball(color, x, y, r, r * 0.86);
  pen.ball(color, 0, -0.12, 0.25, 0.1, 0, 0);
  for (const [x, y] of [[-0.24, -0.08], [0.26, -0.09]]) pen.arc(low, 0.018, x, y, 0.06, 0.3, 3);
  if (!face) return;
  for (const s of [-1, 1]) {
    pen.disc(line, s * 0.06, -0.15, 0.018, 0.022);
    pen.line(line, 0.015, [s * 0.035, -0.195], [s * 0.09, -0.205]);
  }
  pen.arc(line, 0.016, 0, -0.07, 0.035, Math.PI + 0.3, TAU - 0.3);
}

// scheme-mode: semantic — bg tints the plain, foregrounds for aprons, dusters and helpers
export const ostrichFeatherDusters: PatternGenerator = {
  name: 'ostrich-feather-dusters',
  displayName: 'Ostrich Feather Dusters',
  description:
    'The ostriches have taken over the cleaning of the plain. A lion holds still under his mane, a rock shines, one has dusted the termites away, and the dust now lives next door.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const birdSize = getParam(options, paramDefs, 'birdSize');
    const dusterKinds = Math.round(getParam(options, paramDefs, 'dusterKinds'));
    const helpers = getParam(options, paramDefs, 'helpers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const hues = huesOf(look);
    const { white, line, red, orange, gold, green, leaf, blue, plum, rose, brown, sand, grey } = hues;
    const by = (level: number) => lerpColor(ink, pale, level);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.25, 76);
    const first = rolls(forkRand(rand), 8);
    const cellAt = forkPlaces(rand);
    const extraAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.92, 1.32];
    const [offX, offY] = [(first[0] - 0.5) * across, (first[1] - 0.5) * down];
    const plains = single
      ? [by(night ? 0.3 : 0.7), by(night ? 0.24 : 0.62), by(night ? 0.36 : 0.78)]
      : [lerpColor(gold, sand, 0.45), lerpColor(orange, sand, 0.45), lerpColor(rose, sand, 0.55)].map((tone) => (night ? lerpColor(tone, ink, 0.5) : tone));
    const blacks = single ? [by(0.08), by(0.16)] : [lerpColor(ink, brown, 0.12), lerpColor(ink, plum, 0.22), lerpColor(ink, blue, 0.2)];
    const skins = single ? [by(0.88), by(0.7)] : [lerpColor(rose, white, 0.35), lerpColor(rose, orange, 0.3), lerpColor(sand, rose, 0.35)];
    const aprons = single ? [by(1), by(0.56), by(0.4)] : [white, red, blue, green, plum, gold];
    const tufts = single ? [by(1), by(0.6)] : [red, plum, blue, lerpColor(leaf, green, 0.4), white, orange];

    pen.flat(plains[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (const row of places(halfY, down, offY, 1.7, 0.4)) {
      const y = row * down + offY;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const ground = plains[wrap(row, 3)];
      pen.form(ground, (c) => {
        c.moveTo(-halfX - 0.2, y + 0.42);
        for (let x = -halfX - 0.2; x < halfX + 0.4; x += 0.2) c.lineTo(x, y - 0.95 + Math.sin(x * 1.3 + row * 2) * 0.05);
        c.lineTo(halfX + 0.4, y + 0.42);
        c.closePath();
      }, 0);
      const cols = places(halfX, across, shift, 1.7, 1.7);
      const straw = lerpColor(ground, ink, 0.2);
      for (const col of places(halfX, 0.5, shift, 0.3)) {
        const [a, b] = rolls(extraAt(row, col, 5), 2);
        const [x, gy] = [shift + (col + a) * 0.5, y - 0.55 + b * 0.75];
        for (const d of [-0.03, 0, 0.03]) pen.line(straw, 0.014, [x, gy], [x + d, gy - 0.09]);
      }
      // Far away it stands about in clean rows
      for (const col of cols) {
        const own = rolls(cellAt(row, col, 3), 3);
        if (wrap(col + row, 2)) pen.at(shift + (col + 0.72) * across, y - 0.62, 0.62, (p) => thorn(p, brown, distinct(ground, [single ? by(0.36) : green, pale], 60), lerpColor(single ? by(0.36) : green, white, 0.3)), 0, own[0] < 0.5);
      }
      const kindOf = (col: number) => wrap(col * 2 + row * 3 + Math.floor(first[2] * 5), 5);
      const seen = (col: number, k: number) => rolls(extraAt(row, col, 10 + k), 1)[0] < helpers;
      for (const col of cols) {
        const own = rolls(cellAt(row, col), 10);
        const x = shift + col * across;
        const kind = kindOf(col);
        const feather = distinct(ground, [ring(blacks, col + row), pale], 60);
        const cloth = distinct(feather, [ring(aprons, col + row * 2 + own[0] * 3), pale], 90);
        const cleaner: Cleaner = {
          feather,
          bare: distinct(ground, [ring(skins, col + own[1] * 3), white], 26),
          apron: cloth,
          mark: distinct(cloth, [ring([white, red, blue, gold, ink], col + row + own[2] * 5), white, ink], 100),
          design: wrap(col + row + Math.floor(first[3] * 4), 4),
          duster: wrap(col * 2 + row + Math.floor(first[4] * 5), dusterKinds) + (dusterKinds < 5 ? Math.floor(first[4] * (6 - dusterKinds)) : 0),
          tuft: distinct(ground, [distinct(cloth, [ring(tufts, col + row * 2 + own[3] * 3), white], 70), pale, ink], 70),
          scarf: distinct(ground, [ring([red, blue, white, green], col * 3 + row), pale], 70),
          mood: own[4] < 0.3 ? 'shut' : own[4] < 0.65 ? 'keen' : 'calm',
        };
        pen.disc(withAlpha(ink, 0.18), x - 0.02, y + 0.005, 0.4, 0.05);
        const show = seen(col, 0);
        const tx = x + across * 0.49;
        if (show) {
          if (kind === 0) pen.at(tx + 0.04, y + 0.06, 0.9, (p) => {
            p.disc(withAlpha(ink, 0.18), 0, 0, 0.58, 0.06);
            lion(p, hues, distinct(ground, [single ? by(0.86) : lerpColor(gold, sand, 0.3), white], 26));
          }, 0, true);
          else if (kind === 1) pen.at(tx + 0.02, y + 0.03, 0.86, (p) => {
            // The rock has never looked like this
            const stone = distinct(ground, [grey, lerpColor(grey, ink, 0.3), pale], 60);
            p.disc(withAlpha(ink, 0.18), 0, 0, 0.42, 0.05);
            p.blob(stone, [[-0.36, 0], [-0.38, -0.24], [-0.18, -0.46], [0.12, -0.48], [0.34, -0.28], [0.36, 0]]);
            p.limb(white, [[-0.24, -0.16], [-0.2, -0.3], [-0.06, -0.39]], [0.02, 0.042, 0.02], 0);
            for (const s of [-1, 1]) p.arc(line, 0.02, 0.06 + s * 0.08, -0.22, 0.035, Math.PI + 0.2, TAU - 0.2);
            p.arc(line, 0.02, 0.06, -0.17, 0.045, 0.2, Math.PI - 0.2);
            for (const [sx, sy, r] of [[0.32, -0.54, 0.11], [-0.36, -0.5, 0.08], [0.46, -0.34, 0.06]]) p.poly(white, Array.from({ length: 8 }, (_, i) => polar(i % 2 ? r * 0.28 : r, (i * Math.PI) / 4, sx, sy)), 0.008);
          });
          else if (kind === 2) pen.at(tx - 0.19, y + 0.05, 0.86, (p) => zebra(p, hues));
          else if (kind === 3) pen.at(tx + 0.04, y + 0.04, 0.9, (p) => {
            // The mound, without its termites
            const earth = distinct(ground, [lerpColor(brown, orange, 0.3), brown, pale], 50);
            p.blob(earth, [[-0.3, 0], [-0.24, -0.26], [-0.14, -0.4], [-0.1, -0.66], [0.02, -0.78], [0.1, -0.56], [0.2, -0.42], [0.24, -0.2], [0.32, 0]]);
            for (const [a, b] of [[-0.05, -0.5], [0.08, -0.32], [-0.12, -0.2]]) p.ball(line, a, b, 0.036, 0.046, 0, 0);
            // They leave with their luggage
            for (const k of [0, 1, 2]) p.at(0.36 + k * 0.16, 0.05 - k * 0.02, 1, (t) => {
              for (const [a, r] of [[-0.05, 0.034], [0, 0.026], [0.045, 0.03]]) t.ball(lerpColor(sand, white, 0.3), a, -0.05, r, r, 0, 0.008);
              for (const a of [-0.04, 0, 0.04]) t.line(line, 0.01, [a, -0.03], [a, 0]);
              t.box(ring([red, blue, green], k + col), -0.045, -0.145, 0.08, 0.055, 0.01, 0.008);
            });
          });
          else pen.at(tx + 0.02, y + 0.02, 1.16, (p) => {
            // The dust has moved in next door
            const grain = distinct(ground, [lerpColor(ground, white, 0.62), lerpColor(ground, ink, 0.35)], 26);
            p.at(-0.1, 0, 1, (q) => dust(q, grain, line, true));
            p.at(0.26, 0.05, 0.62, (q) => dust(q, grain, line, true));
            p.at(0.06, -0.3, 0.5, (q) => dust(q, grain, line, false));
          });
        }
        const [head, reach, lean]: readonly [Dot, Dot, number] = kind === 0 ? [[0.42, -1.2], [0.42, -0.86], 1.2] : kind === 1 ? [[0.54, -1.02], [0.42, -0.66], 1.35] : kind === 2 ? [[0.36, -1.26], [0.3, -0.98], 0.75] : kind === 3 ? [[0.44, -1.2], [0.4, -0.84], 1.0] : [[0.5, -1.12], [0.36, -0.6], 1.75];
        pen.at(x - 0.12, y, 0.96 * birdSize, (p) => ostrich(p, hues, cleaner, head, reach, lean), 0, false);
        // Small clouds where it has just been
        if (seen(col, 1)) {
          const grain = distinct(ground, [lerpColor(ground, white, 0.62), lerpColor(ground, ink, 0.35)], 26);
          pen.at(x - 0.66, y + 0.12, 0.46 + own[5] * 0.12, (p) => dust(p, grain, line, own[6] < 0.5));
        }
      }
    }
    ctx.restore();
  },
};
