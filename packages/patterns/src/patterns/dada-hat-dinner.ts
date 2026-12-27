import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'plateSize', label: 'Plate Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'oddities', label: 'Oddities', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.5, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Ways to stand ─────────

/** A ladder from its foot up, `tall` long */
function ladder(pen: Pen, color: string, tall: number, wide = 0.15, step = 0.12) {
  const edge = deep(pen.look, color, 0.6);
  for (const pass of [0, 1]) {
    const [tone, more] = pass ? [color, 0] : [edge, 0.016];
    for (let y = step * 0.6; y < tall; y += step) pen.line(tone, 0.02 + more, [-wide / 2, -y], [wide / 2, -y]);
    for (const s of [-1, 1]) pen.line(tone, 0.026 + more, [(s * wide) / 2, 0], [(s * wide) / 2, -tall]);
  }
}

// ── Guests: two unlike things each, cut off by the table at y = 0 ─────────

interface Dress {
  hues: Hues;
  /** Coat, shirt or ornament, and the head */
  coat: string;
  shirt: string;
  head: string;
}
type Part = (pen: Pen, dress: Dress) => void;

/** Shoulders in a coat with a collar */
const jacket: Part = (pen, { coat, shirt, hues }) => {
  pen.blob(coat, [[-0.2, 0.1], [-0.2, -0.12], [-0.13, -0.21], [0, -0.23], [0.13, -0.21], [0.2, -0.12], [0.2, 0.1]]);
  pen.facet(shirt, [-0.075, -0.225], [0.075, -0.225], [0, -0.02]);
  pen.poly(hues.red, [[0, -0.18], [-0.055, -0.215], [-0.055, -0.145]]);
  pen.poly(hues.red, [[0, -0.18], [0.055, -0.215], [0.055, -0.145]]);
};
/** A pleated collar on a dress */
const ruff: Part = (pen, { coat, shirt }) => {
  pen.blob(coat, [[-0.19, 0.1], [-0.15, -0.14], [0, -0.2], [0.15, -0.14], [0.19, 0.1]]);
  for (let i = 0; i < 7; i++) pen.ball(shirt, -0.15 + i * 0.05, -0.185 + Math.abs(i - 3) * 0.006, 0.034, 0.05);
};
const eyes = (pen: Pen, hues: Hues, x: number, y: number, gap: number, r = 0.036, look = 0.01) => {
  for (const s of [-1, 1]) {
    pen.ball(hues.white, x + s * gap, y, r, r * 1.1);
    pen.disc(hues.line, x + s * gap + look, y + 0.004, r * 0.5);
  }
};
const moustache = (pen: Pen, color: string, x: number, y: number, size: number) => pen.at(x, y, size, (p) => {
  for (const s of [-1, 1]) p.limb(color, [[0, 0], [s * 0.35, 0.12], [s * 0.72, 0.02], [s * 0.95, -0.24]], [0.12, 0.17, 0.1, 0.02], 0);
});
const GUESTS: readonly Part[] = [
  (pen, d) => { // The bowler hat has come without anybody under it
    jacket(pen, d);
    const { hues, head } = d;
    pen.form(head, (c) => {
      c.moveTo(-0.17, -0.3);
      c.bezierCurveTo(-0.19, -0.62, 0.19, -0.62, 0.17, -0.3);
      c.closePath();
    });
    pen.flat(hues.red, -0.168, -0.37, 0.336, 0.05);
    pen.limb(head, [[-0.27, -0.33], [-0.14, -0.29], [0.14, -0.29], [0.27, -0.33]], [0.02, 0.026, 0.026, 0.02]);
    eyes(pen, hues, 0, -0.44, 0.055);
  },
  (pen, d) => { // The fish holds a speech
    ruff(pen, d);
    const { hues, head } = d;
    pen.poly(d.coat, [[0.13, -0.34], [0.25, -0.46], [0.22, -0.26]]);
    pen.poly(d.coat, [[-0.13, -0.36], [-0.25, -0.46], [-0.21, -0.27]]);
    pen.blob(head, [[-0.12, -0.21], [-0.15, -0.4], [-0.09, -0.58], [0, -0.65], [0.09, -0.58], [0.15, -0.4], [0.12, -0.21]]);
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3 - (j % 2); i++) pen.arc(lerpColor(head, hues.line, 0.55), 0.012, -0.07 + i * 0.07 + (j % 2) * 0.035, -0.35 + j * 0.055, 0.032, 0, Math.PI);
    pen.ball(hues.line, 0, -0.61, 0.05, 0.034);
    eyes(pen, hues, 0, -0.47, 0.075, 0.034);
    pen.at(0.23, -0.14, 1, (p) => {
      p.box(hues.white, -0.06, -0.1, 0.14, 0.19, 0.008);
      for (const y of [-0.06, -0.02, 0.02]) p.line(hues.line, 0.01, [-0.035, y], [0.05, y]);
    }, 0.16);
  },
  (pen, d) => { // Lips
    jacket(pen, d);
    const { hues, head } = d;
    pen.limb(hues.sand, [[0, -0.2], [0, -0.32]], [0.04, 0.04]);
    pen.blob(head, [[-0.24, -0.42], [-0.13, -0.54], [-0.05, -0.57], [0, -0.54], [0.05, -0.57], [0.13, -0.54], [0.24, -0.42], [0.12, -0.31], [0, -0.28], [-0.12, -0.31]]);
    pen.blob(hues.line, [[-0.18, -0.42], [-0.06, -0.46], [0.06, -0.46], [0.18, -0.42], [0, -0.38]], 0);
    for (const x of [-0.05, 0, 0.05]) pen.box(hues.white, x - 0.023, -0.452, 0.046, 0.04, 0.008, 0.006);
  },
  (pen, d) => { // The gramophone tells stories
    ruff(pen, d);
    const { hues, head } = d;
    pen.curve(hues.line, 0.045, [[0, -0.2], [-0.05, -0.3], [0.0, -0.36]]);
    pen.poly(head, [[-0.02, -0.34], [0.02, -0.4], [0.24, -0.34], [0.05, -0.64]]);
    pen.poly(head, [[-0.03, -0.37], [-0.18, -0.58], [0.26, -0.32]]);
    pen.ball(lerpColor(head, hues.white, 0.35), 0.05, -0.47, 0.23, 0.1, 0.55);
    pen.disc(hues.line, 0.05, -0.47, 0.08, 0.034, 0.55);
    eyes(pen, hues, -0.13, -0.6, 0.045, 0.034);
  },
  (pen, d) => { // The umbrella
    jacket(pen, d);
    const { hues, head, shirt } = d;
    pen.line(hues.line, 0.03, [0, -0.2], [0, -0.7]);
    const canopy: Trace = (c) => {
      c.moveTo(-0.28, -0.36);
      c.quadraticCurveTo(-0.24, -0.66, 0, -0.66);
      c.quadraticCurveTo(0.24, -0.66, 0.28, -0.36);
      for (const x of [0.093, -0.093, -0.28]) c.quadraticCurveTo(x + 0.093, -0.42, x, -0.36);
    };
    pen.form(head, canopy);
    pen.clip(canopy, () => {
      pen.poly(shirt, [[0, -0.68], [-0.093, -0.34], [0.093, -0.34]], 0);
      for (const s of [-1, 1]) pen.poly(shirt, [[0, -0.68], [s * 0.28, -0.3], [s * 0.42, -0.4]], 0);
    });
    eyes(pen, hues, 0, -0.47, 0.13);
  },
  (pen, d) => { // The lamp has been ordered
    ruff(pen, d);
    const { hues, head } = d;
    pen.limb(hues.brown, [[0, -0.2], [0, -0.38]], [0.028, 0.022]);
    pen.ball(hues.white, 0, -0.35, 0.05);
    pen.poly(head, [[-0.23, -0.34], [-0.12, -0.62], [0.12, -0.62], [0.23, -0.34]]);
    for (const s of [-1, 0, 1]) pen.line(d.shirt, 0.02, [s * 0.06, -0.61], [s * 0.115, -0.35]);
    for (let i = 0; i < 9; i++) pen.disc(hues.gold, -0.216 + i * 0.054, -0.325, 0.018);
    eyes(pen, hues, 0, -0.45, 0.06, 0.03, -0.01);
  },
  (pen, d) => { // The ladder is right, as always
    const { hues, head, coat } = d;
    pen.at(0, 0.06, 1, (p) => ladder(p, head, 0.72, 0.24, 0.125));
    pen.limb(coat, [[-0.15, -0.26], [0, -0.22], [0.15, -0.26]], [0.045, 0.05, 0.045]);
    pen.limb(coat, [[0.09, -0.24], [0.13, -0.12], [0.1, -0.02]], [0.04, 0.045, 0.05]);
    for (const y of [-0.09, -0.04]) pen.line(d.shirt, 0.02, [0.075, y], [0.15, y]);
    eyes(pen, hues, 0, -0.5, 0.055, 0.045);
    pen.arc(hues.line, 0.02, 0, -0.42, 0.055, 0.3, Math.PI - 0.3);
  },
  (pen, d) => { // The hand agrees
    const { hues, head, coat, shirt } = d;
    pen.poly(coat, [[-0.16, 0.1], [-0.12, -0.2], [0.12, -0.2], [0.16, 0.1]]);
    pen.box(shirt, -0.14, -0.27, 0.28, 0.08, 0.02);
    pen.limb(head, [[0.09, -0.36], [0.2, -0.42], [0.24, -0.5]], [0.05, 0.042, 0.034]);
    for (const [x, y] of [[-0.1, -0.58], [-0.035, -0.66], [0.033, -0.65], [0.095, -0.57]]) pen.limb(head, [[x * 0.8, -0.36], [x, y]], [0.036, 0.033]);
    pen.box(head, -0.11, -0.42, 0.22, 0.16, 0.05);
    pen.flat(head, -0.095, -0.46, 0.19, 0.1);
    pen.line(hues.gold, 0.026, [-0.066, -0.53], [-0.005, -0.535]);
    eyes(pen, hues, 0, -0.38, 0.045, 0.03);
    pen.arc(hues.line, 0.014, 0, -0.33, 0.03, 0.2, Math.PI - 0.2);
  },
  (pen, d) => { // The teapot has a moustache of its own
    jacket(pen, d);
    const { hues, head } = d;
    pen.limb(head, [[0.12, -0.38], [0.22, -0.42], [0.27, -0.54]], [0.045, 0.034, 0.026]);
    pen.stroke(hues.line, 0.05, (c) => c.arc(-0.17, -0.41, 0.075, 0.6, 5.6));
    pen.stroke(head, 0.03, (c) => c.arc(-0.17, -0.41, 0.075, 0.6, 5.6));
    pen.ball(head, 0, -0.4, 0.175, 0.165);
    pen.limb(d.shirt, [[-0.1, -0.54], [0, -0.565], [0.1, -0.54]], [0.018]);
    pen.ball(d.shirt, 0, -0.6, 0.03);
    eyes(pen, hues, 0, -0.45, 0.055);
    moustache(pen, hues.line, 0, -0.36, 0.14);
  },
  (pen, d) => { // One large eye in evening dress
    ruff(pen, d);
    const { hues, head } = d;
    for (let i = 0; i < 7; i++) {
      const a = Math.PI * (1.17 + i * 0.11);
      pen.line(hues.line, 0.022, [Math.cos(a) * 0.18, -0.4 + Math.sin(a) * 0.12], [Math.cos(a) * 0.26, -0.4 + Math.sin(a) * 0.23]);
    }
    pen.blob(hues.white, [[-0.23, -0.4], [-0.1, -0.52], [0, -0.545], [0.1, -0.52], [0.23, -0.4], [0.1, -0.29], [0, -0.265], [-0.1, -0.29]]);
    pen.ball(head, 0.02, -0.405, 0.1);
    pen.disc(hues.line, 0.02, -0.405, 0.055);
    pen.disc(hues.white, -0.01, -0.435, 0.022);
  },
  (pen, d) => { // A boot, a little too tight
    ruff(pen, d);
    const { hues, head } = d;
    pen.form(head, (c) => {
      c.moveTo(-0.13, -0.22);
      c.lineTo(-0.13, -0.66);
      c.lineTo(0.05, -0.66);
      c.quadraticCurveTo(0.04, -0.44, 0.13, -0.4);
      c.quadraticCurveTo(0.29, -0.36, 0.27, -0.22);
      c.closePath();
    });
    pen.box(hues.line, -0.14, -0.24, 0.42, 0.04, 0.01, 0);
    for (let i = 0; i < 4; i++) pen.line(hues.white, 0.018, [0.035, -0.6 + i * 0.055], [0.095 + (i > 2 ? 0.02 : 0), -0.61 + i * 0.055]);
    eyes(pen, hues, 0.075, -0.32, 0.05, 0.032);
  },
  (pen, d) => { // In the cage lives a small cloud
    jacket(pen, d);
    const { hues, head } = d;
    pen.form(d.shirt, (c) => {
      c.moveTo(-0.17, -0.25);
      c.lineTo(-0.17, -0.45);
      c.bezierCurveTo(-0.17, -0.7, 0.17, -0.7, 0.17, -0.45);
      c.lineTo(0.17, -0.25);
      c.closePath();
    }, 0.03, head);
    for (const [x, y, r] of [[-0.06, -0.41, 0.045], [0.0, -0.44, 0.06], [0.065, -0.41, 0.045]]) pen.disc(hues.sky, x, y, r);
    pen.flat(hues.sky, -0.07, -0.42, 0.14, 0.055, 0.02);
    for (const s of [-1, 1]) pen.disc(hues.line, s * 0.03, -0.42, 0.011);
    for (const x of [-0.085, 0, 0.085]) pen.line(head, 0.014, [x, -0.26], [x, -0.6]);
    pen.box(head, -0.19, -0.27, 0.38, 0.04, 0.01);
    pen.arc(head, 0.022, 0, -0.67, 0.035, 0, TAU);
  },
  (pen, d) => { // A pear with glasses reads the menu
    jacket(pen, d);
    const { hues, head } = d;
    pen.blob(head, [[0, -0.63], [0.07, -0.58], [0.09, -0.48], [0.17, -0.38], [0.15, -0.25], [0, -0.2], [-0.15, -0.25], [-0.17, -0.38], [-0.09, -0.48], [-0.07, -0.58]]);
    pen.limb(hues.brown, [[0, -0.62], [0.03, -0.7]], [0.014, 0.012]);
    pen.blob(hues.green, [[0.03, -0.67], [0.1, -0.73], [0.17, -0.7], [0.1, -0.65]]);
    for (const s of [-1, 1]) pen.form(hues.sky, (c) => c.arc(s * 0.062, -0.4, 0.052, 0, TAU), 0.024, hues.line);
    for (const s of [-1, 1]) pen.disc(hues.line, s * 0.062, -0.395, 0.018);
    pen.arc(hues.line, 0.016, 0, -0.31, 0.04, 0.2, Math.PI - 0.2);
  },
  (pen, d) => { // Scissors, sharp tonight
    ruff(pen, d);
    const { hues, head } = d;
    for (const s of [-1, 1]) {
      pen.limb(hues.grey, [[-s * 0.05, -0.2], [s * 0.05, -0.42]], [0.022, 0.034]);
      pen.form(hues.white, (c) => c.ellipse(s * 0.1, -0.52, 0.075, 0.1, s * 0.35, 0, TAU), 0.055, head);
      pen.disc(hues.line, s * 0.1 + 0.01, -0.5, 0.03);
    }
    pen.ball(hues.gold, 0, -0.33, 0.024);
  },
  (pen, d) => { // A top hat and a moustache with nothing in between
    jacket(pen, d);
    const { hues, head } = d;
    pen.box(head, -0.13, -0.72, 0.26, 0.26, [0.02, 0.02, 0, 0]);
    pen.flat(hues.gold, -0.13, -0.53, 0.26, 0.05);
    pen.box(head, -0.22, -0.49, 0.44, 0.04, 0.02);
    moustache(pen, d.coat === hues.line ? hues.red : hues.line, 0, -0.32, 0.23);
    pen.stroke(hues.gold, 0.02, (c) => c.arc(0.08, -0.4, 0.045, 0, TAU));
  },
];

// ── What stands under the table, from y = 0 down to `low` ─────────

const LEGS: readonly ((pen: Pen, color: string, hues: Hues, low: number) => void)[] = [
  (pen, color, { line }, low) => {
    for (const s of [-1, 1]) {
      pen.limb(color, [[s * 0.06, -0.05], [s * 0.07, low - 0.05]], [0.042, 0.034]);
      pen.limb(line, [[s * 0.07, low - 0.025], [s * 0.14, low - 0.02]], [0.026, 0.022]);
    }
  },
  (pen, color, { line, white }, low) => { // Wheels
    pen.box(color, -0.13, -0.05, 0.26, low - 0.06, 0.02);
    for (const s of [-1, 1]) {
      pen.ball(line, s * 0.1, low - 0.065, 0.065);
      pen.disc(white, s * 0.1, low - 0.065, 0.036);
      pen.disc(line, s * 0.1, low - 0.065, 0.012);
    }
  },
  (pen, _, { orange }, low) => { // A hen's
    for (const s of [-1, 1]) {
      pen.line(orange, 0.026, [s * 0.05, -0.05], [s * 0.07, low - 0.02]);
      for (const dx of [-0.06, 0, 0.06]) pen.line(orange, 0.022, [s * 0.07, low - 0.04], [s * 0.07 + dx, low - 0.008]);
    }
  },
  (pen, color, _, low) => { // One leg of a chair is enough
    pen.limb(color, [[0, -0.05], [0, low * 0.3], [0, low * 0.55], [0, low - 0.03]], [0.03, 0.06, 0.024, 0.045]);
    pen.ball(color, 0, low * 0.62, 0.05, 0.022);
  },
  (pen, color, { red, line }, low) => { // Stockings and red heels
    for (const s of [-1, 1]) {
      pen.limb(color, [[s * 0.05, -0.05], [s * 0.09, low * 0.4], [s * 0.04, low - 0.06]], [0.045, 0.036, 0.02]);
      pen.poly(red, [[s * 0.04 - 0.03, low - 0.075], [s * 0.04 + 0.03, low - 0.075], [s * 0.04 + 0.1, low - 0.008], [s * 0.04 + 0.03, low - 0.008], [s * 0.04 - 0.012, low - 0.045], [s * 0.04 - 0.02, low - 0.008], [s * 0.04 - 0.032, low - 0.008]]);
      pen.line(line, 0.01, [s * 0.09, low * 0.3], [s * 0.05, low * 0.75]);
    }
  },
  (pen, color, { line }, low) => { // A spring
    const points: Dot[] = Array.from({ length: 9 }, (_, i) => [i % 2 ? 0.07 : -0.07, -0.02 + (i / 8) * (low - 0.03)]);
    pen.line(line, 0.044, ...points);
    pen.line(color, 0.024, ...points);
    pen.box(color, -0.1, low - 0.04, 0.2, 0.035, 0.015);
  },
  (pen, color, { white }, low) => { // A fish tail
    pen.poly(color, [[-0.08, -0.05], [0.08, -0.05], [0.025, low * 0.6], [0.15, low - 0.01], [0, low * 0.86], [-0.15, low - 0.01], [-0.025, low * 0.6]]);
    for (const y of [0.2, 0.42]) pen.arc(white, 0.012, 0, low * y, 0.03, 0, Math.PI);
  },
];

// ── Plates, with their middle at (0, 0) ─────────

const DISHES: readonly ((pen: Pen, hues: Hues) => void)[] = [
  (pen, { line, orange }) => { // Soup with a moustache
    pen.ball(orange, 0, -0.012, 0.135, 0.05);
    moustache(pen, line, 0, -0.02, 0.1);
  },
  (pen, { line, white, gold, red }) => { // The clock in slices
    pen.ball(gold, 0, -0.03, 0.13, 0.062);
    pen.disc(white, 0, -0.035, 0.108, 0.05);
    pen.facet(gold, [0, -0.03], [0.14, -0.045], [0.12, 0.03], [0.05, 0.045]);
    for (let i = 3; i < 12; i++) pen.disc(line, Math.cos(i * 0.5236) * 0.086, -0.035 + Math.sin(i * 0.5236) * 0.038, 0.009);
    pen.line(line, 0.014, [-0.05, -0.05], [0, -0.035], [0, -0.075]);
    pen.poly(white, [[0.1, 0.02], [0.215, -0.005], [0.2, 0.045]], 0.014, red);
  },
  (pen, { red, white }) => { // A glove
    for (const [x, y] of [[-0.07, -0.13], [-0.025, -0.165], [0.025, -0.16], [0.07, -0.12]]) pen.limb(red, [[x * 0.6, -0.04], [x, y]], [0.024, 0.02]);
    pen.limb(red, [[0.03, -0.02], [0.11, -0.055]], [0.024, 0.018]);
    pen.box(red, -0.055, -0.07, 0.11, 0.08, 0.02);
    pen.box(white, -0.065, -0.012, 0.13, 0.03, 0.012);
  },
  (pen, { white, gold, line }) => { // The egg looks back
    pen.blob(white, [[-0.12, -0.02], [-0.05, -0.065], [0.05, -0.05], [0.12, -0.015], [0.06, 0.03], [-0.06, 0.025]]);
    for (const x of [-0.035, 0.045]) {
      pen.ball(gold, x, -0.03, 0.032, 0.026);
      pen.disc(line, x + 0.006, -0.03, 0.013);
    }
  },
  (pen, { blue, white, red, brown }) => { // Heavy sea in the soup
    pen.ball(blue, 0, -0.012, 0.135, 0.05);
    pen.poly(brown, [[-0.065, -0.05], [0.065, -0.05], [0.04, -0.01], [-0.04, -0.01]]);
    pen.poly(white, [[0.008, -0.06], [0.008, -0.2], [0.075, -0.06]]);
    pen.poly(red, [[-0.008, -0.06], [-0.008, -0.17], [-0.06, -0.06]]);
    pen.curve(white, 0.014, [[-0.11, 0.0], [-0.07, 0.012], [-0.02, 0.0], [0.03, 0.014], [0.1, 0.0]]);
  },
  (pen, { brown, line, white }) => { // Roast shoe
    pen.form(brown, (c) => {
      c.moveTo(-0.12, 0.01);
      c.lineTo(-0.11, -0.11);
      c.lineTo(-0.02, -0.11);
      c.quadraticCurveTo(0.02, -0.05, 0.1, -0.045);
      c.quadraticCurveTo(0.15, -0.03, 0.14, 0.01);
      c.closePath();
    });
    pen.line(line, 0.02, [-0.12, 0.01], [0.14, 0.01]);
    for (let i = 0; i < 4; i++) pen.disc(white, -0.105 + i * 0.027, -0.12, 0.02);
    for (let i = 0; i < 3; i++) pen.line(white, 0.012, [-0.02 + i * 0.03, -0.09 + i * 0.02], [0.012 + i * 0.03, -0.1 + i * 0.022]);
  },
  (pen, { rose, red, white, gold, line }) => { // A candle burns in the pudding
    pen.form(rose, (c) => {
      c.moveTo(-0.11, 0.015);
      c.bezierCurveTo(-0.1, -0.13, 0.1, -0.13, 0.11, 0.015);
      c.closePath();
    });
    for (const x of [-0.05, 0, 0.05]) pen.line(red, 0.014, [x, -0.075], [x * 1.4, 0.005]);
    pen.box(white, -0.016, -0.18, 0.032, 0.09, 0.006);
    pen.blob(gold, [[0, -0.26], [0.024, -0.205], [0, -0.185], [-0.024, -0.205]]);
    pen.disc(line, 0, -0.2, 0.006);
  },
  (pen, { gold, line, green }) => { // A key with salad
    for (const x of [-0.1, -0.03, 0.05, 0.11]) pen.ball(green, x, -0.012, 0.045, 0.026);
    pen.line(line, 0.04, [-0.02, -0.04], [0.13, -0.075], [0.135, -0.04]);
    pen.line(gold, 0.022, [-0.02, -0.04], [0.13, -0.075], [0.135, -0.04]);
    pen.stroke(line, 0.044, (c) => c.arc(-0.06, -0.03, 0.036, 0, TAU));
    pen.stroke(gold, 0.024, (c) => c.arc(-0.06, -0.03, 0.036, 0, TAU));
  },
];

// scheme-mode: semantic — bg and foregrounds for walls, guests and table cloths, like sheets of cut paper
export const dadaHatDinner: PatternGenerator = {
  name: 'dada-hat-dinner',
  displayName: 'Dada Hat Dinner',
  description:
    'The guests at this dinner are hats, and the soup has a moustache. A fish holds a speech, the clock is served in slices, an umbrella has ordered the lamp, and everybody agrees with the ladder.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const plateSize = getParam(options, paramDefs, 'plateSize');
    const oddities = getParam(options, paramDefs, 'oddities');
    const guests = getParam(options, paramDefs, 'guests');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const hues = huesOf(look);
    const { white, line, red, orange, gold, green, leaf, blue, sky, plum, rose, brown, sand, grey } = hues;
    const by = (level: number) => lerpColor(ink, pale, level);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36, 76);
    const first = rolls(forkRand(rand), 8);
    const cellAt = forkPlaces(rand);
    const extraAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [0.53, 1.36];
    const [offX, offY] = [(first[0] - 0.5) * across, (first[1] - 0.5) * down];
    const low = 0.36;
    const papers = single
      ? [by(0.66), by(0.48), by(0.58), by(0.4)]
      : [lerpColor(sand, white, 0.2), lerpColor(rose, white, 0.25), lerpColor(gold, white, 0.12), lerpColor(sky, white, 0.1), lerpColor(night ? blue : leaf, white, 0.3)];
    const cloths = single ? [ink, by(0.42), by(0.2)] : [red, blue, line, green, plum];
    const coats = single ? [by(0.12), by(0.36), by(0.8)] : [line, blue, green, red, plum, brown];
    // Dark tones only where they cannot be taken for a face
    const heads = single ? [by(1), by(0.9), by(0.96)] : [red, gold, lerpColor(blue, white, 0.35), orange, lerpColor(green, white, 0.3), lerpColor(plum, white, 0.3), white];
    const darkHeads = single ? [by(0.1), by(1)] : [line, blue, red, green];
    for (const row of places(halfY, down, offY, 0.75, 0.62)) {
      const y = row * down + offY;
      const wall = papers[wrap(row * 2 + Math.floor(first[2] * papers.length), papers.length)];
      const second = papers[wrap(row * 2 + 1 + Math.floor(first[2] * papers.length), papers.length)];
      const cloth = ring(cloths, row + first[3] * cloths.length);
      const shift = offX + wrap(row, 2) * across * 0.5;
      pen.flat(wall, -halfX - 0.1, y - 0.79, halfX * 2 + 0.2, 0.82);
      const seats = places(halfX, across, shift, 0.32);
      for (const col of seats) {
        // Tall panels behind every second guest
        if (wrap(col, 2)) continue;
        pen.form(second, (c) => {
          const x = shift + col * across;
          c.moveTo(x - across / 2, y);
          c.lineTo(x - across / 2, y - 0.52);
          c.arc(x, y - 0.52, across / 2, Math.PI, TAU);
          c.lineTo(x + across / 2, y);
        }, 0);
      }
      // The floor, in the shade of the table
      const shade = lerpColor(cloth, ink, single ? 0.55 : 0.62);
      const floor = contrastRatio(shade, wall) > 1.6 ? shade : ink;
      pen.flat(floor, -halfX - 0.1, y, halfX * 2 + 0.2, down - 0.78);
      const tile = 0.14;
      for (const i of places(halfX, tile * 2, offX)) pen.flat(lerpColor(floor, wall, 0.62), i * tile * 2 + offX, y + 0.2 + low - 0.045, tile, 0.09);
      const own = seats.map((col) => rolls(cellAt(row, col), 6));
      const guestAt = (col: number) => wrap(col * 4 + row * 7 + Math.floor(first[4] * GUESTS.length), GUESTS.length);
      seats.forEach((col, i) => {
        const x = shift + col * across;
        const behind = wrap(col, 2) ? wall : second;
        const taken = own[i][0] < guests;
        // A chair with a round back, or the guest in front of it
        const chair = distinct(behind, [ring(coats, col + row), ...coats, ink], 100);
        if (!taken) {
          pen.stroke(chair, 0.035, (c) => {
            c.moveTo(x - 0.14, y);
            c.lineTo(x - 0.14, y - 0.24);
            c.arc(x, y - 0.24, 0.14, Math.PI, TAU);
            c.lineTo(x + 0.14, y);
          });
          for (const dx of [-0.05, 0.05]) pen.line(chair, 0.026, [x + dx, y], [x + dx, y - 0.36]);
        }
        const coat = distinct(behind, [ring(coats, own[i][1] * 6), ...coats, ink, pale], 110);
        const guest = guestAt(col);
        const choice = guest >= 10 && guest !== 12 ? darkHeads : guest === 2 && !single ? [red, orange, plum] : heads;
        const from = wrap(col * 2 + row + Math.floor(first[6] * 7), choice.length);
        const head = distinct(behind, [...choice.slice(from), ...choice, pale, ink].filter((color) => color !== coat), 85);
        const dress: Dress = { hues, coat, head, shirt: distinct(coat, [white, gold, line], 110) };
        if (taken) pen.at(x, y, 1, (p) => GUESTS[guest](p, dress), 0, own[i][3] < 0.35 && guest !== 1);
        const leg = distinct(floor, [ring(heads, own[i][4] * heads.length), ...heads, white, line], 110);
        const dressed = { ...hues, line: distinct(floor, [line, brown, white], 90), red: distinct(floor, [red, gold, white], 90), orange: distinct(floor, [orange, gold, white], 90) };
        const at = wrap(col * 3 + row + Math.floor(own[i][5] * 3), LEGS.length);
        if (taken) pen.at(x, y + 0.2, 1, (p) => LEGS[at](p, leg, dressed, low));
        else for (const dx of [-0.12, 0.12]) pen.line(leg, 0.03, [x + dx, y + 0.1], [x + dx, y + 0.2 + low - 0.02]);
      });
      // The table cloth hangs in scallops
      pen.flat(lerpColor(floor, ink, 0.4), -halfX - 0.1, y + 0.2, halfX * 2 + 0.2, 0.05);
      const scallop = across / 3;
      const mark = distinct(cloth, [white, gold, line], 110);
      pen.form(cloth, (c) => {
        const spots = places(halfX, scallop, shift);
        c.moveTo(spots[0] * scallop + shift, y + 0.02);
        for (const i of spots) c.arc((i + 0.5) * scallop + shift, y + 0.17, scallop / 2, Math.PI, 0, true);
        c.lineTo((spots[spots.length - 1] + 1) * scallop + shift, y + 0.02);
      });
      for (const i of places(halfX, scallop, shift)) pen.disc(mark, (i + 0.5) * scallop + shift, y + 0.18, 0.026);
      const top = lerpColor(cloth, white, 0.86);
      pen.flat(top, -halfX - 0.1, y - 0.03, halfX * 2 + 0.2, 0.13);
      pen.flat(mark, -halfX - 0.1, y + 0.1, halfX * 2 + 0.2, 0.014);
      const metal = distinct(top, [grey, line], 60);
      seats.forEach((col) => {
        const x = shift + col * across;
        const [a, b] = rolls(extraAt(row, col), 2);
        const s = plateSize;
        pen.ball(white, x, y + 0.045, 0.19 * s, 0.062 * s, 0, 0.012, line);
        pen.stroke(distinct(white, [ring(cloths, col + row), line], 90), 0.014, (c) => c.ellipse(x, y + 0.042, 0.165 * s, 0.05 * s, 0, 0, TAU));
        const dish = wrap(col * 3 + row * 5 + Math.floor(first[5] * 8), DISHES.length);
        pen.at(x, y + 0.045, s, (p) => {
          if (a < oddities) DISHES[dish](p, hues);
          else for (const [dx, dy] of [[-0.05, 0], [0, -0.02], [0.05, 0], [0, 0.015]]) p.ball(b < 0.5 ? green : red, dx, dy, 0.026, 0.022);
        });
        // Fork and spoon stand between the plates
        const mid = x + across / 2;
        pen.line(metal, 0.018, [mid - 0.02, y + 0.08], [mid - 0.02, y - 0.01]);
        pen.line(metal, 0.036, [mid - 0.02, y - 0.012], [mid - 0.02, y - 0.03]);
        pen.line(metal, 0.018, [mid + 0.03, y + 0.08], [mid + 0.03, y - 0.0]);
        pen.disc(metal, mid + 0.03, y - 0.015, 0.02, 0.026);
      });
    }
    ctx.restore();
  },
};
