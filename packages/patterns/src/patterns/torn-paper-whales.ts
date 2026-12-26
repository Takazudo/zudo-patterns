import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'whaleSize', label: 'Whale Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tornEdge', label: 'Torn Edge', min: 0.2, max: 1.6, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'seaLayers', label: 'Layers of Sea', min: 2, max: 6, step: 1, defaultValue: 4 },
  granularityParam({ min: 0.8 }),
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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

type Tone = (hue: number, level: number, plain?: number) => string;
/** Tints by hue and brightness. A palette with few hues takes `plain` as the brightness, so that parts still differ. */
function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

// ── Outlines that fit together ─────────

type Corner = readonly [x: number, y: number, sharp?: 1];

/** A closed outline, smooth between its sharp corners */
function outlineOf(corners: readonly Corner[], steps = 8): Dot[] {
  const first = corners.findIndex(([, , sharp]) => sharp);
  const loop = [...corners.slice(first), ...corners.slice(0, first + 1)];
  const result: Dot[] = [];
  let run: Corner[] = [loop[0]];
  for (const corner of loop.slice(1)) {
    run.push(corner);
    if (!corner[2]) continue;
    result.push(...sampleLimb(run.map(([x, y]): Dot => [x, y]), [0], steps).slice(0, -1).map(([x, y]): Dot => [x, y]));
    run = [corner];
  }
  return result;
}
const traceStraight = (ctx: Ctx, points: readonly Dot[], dx = 0, dy = 0) => {
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x + dx, y + dy) : ctx.moveTo(x + dx, y + dy)));
  ctx.closePath();
};

/** A fixed roll for tooth `i` of a tear */
const jag = (i: number, seed: number) => wrap(Math.sin(i * 12.9898 + seed * 78.233) * 43758.5453, 1);

/** Moves an outline outwards by `out`, and roughens it by `rough` */
function tear(line: readonly Dot[], out: number, rough: number, seed: number): Dot[] {
  const n = line.length;
  let area = 0;
  for (let i = 0; i < n; i++) area += line[i][0] * line[(i + 1) % n][1] - line[(i + 1) % n][0] * line[i][1];
  const way = area > 0 ? 1 : -1;
  return line.map(([x, y], i) => {
    const [a, b] = [line[(i + n - 1) % n], line[(i + 1) % n]];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const by = ((out + (jag(i, seed) - 0.5) * rough) * way) / (Math.hypot(dx, dy) || 1);
    return [x + dy * by, y - dx * by];
  });
}

interface Paper {
  base: string;
  mark: string;
  /** 0 grain, 1 dots, 2 slanted stripes, 3 checks, 4 a map, 5 waves, 6 sums paper, 7 flowers, 8 zigzags, 9 bars */
  print: number;
}

function print(pen: Pen, { base, mark, print: kind }: Paper, x0: number, y0: number, x1: number, y1: number) {
  const { look } = pen;
  const cells = (step: number, draw: (i: number, k: number) => void, high = step) => {
    for (let k = Math.floor(y0 / high); k * high < y1; k++) for (let i = Math.floor(x0 / step); i * step < x1; i++) draw(i, k);
  };
  if (kind === 1) pen.form(mark, (c) => cells(0.2, (i, k) => {
    const x = (i + wrap(k, 2) / 2) * 0.2;
    c.moveTo(x + 0.045, k * 0.16);
    c.arc(x, k * 0.16, 0.045, 0, TAU);
  }, 0.16), 0);
  else if (kind === 2) pen.stroke(mark, 0.075, (c) => {
    const high = y1 - y0;
    for (let i = Math.floor((x0 - high) / 0.2); i * 0.2 < x1; i++) {
      c.moveTo(i * 0.2, y1);
      c.lineTo(i * 0.2 + high, y0);
    }
  });
  else if (kind === 3) pen.form(mark, (c) => cells(0.15, (i, k) => {
    if (wrap(i + k, 2)) c.rect(i * 0.15, k * 0.15, 0.15, 0.15);
  }), 0);
  else if (kind === 4) {
    // Islands with lines of height, and a way between them
    for (let i = Math.floor(x0 / 0.8); i * 0.8 < x1 + 0.4; i++) {
      const [x, y] = [i * 0.8 + 0.1, -0.3 + jag(i, 3) * 0.26];
      for (const [r, color] of [[0.27, mark], [0.2, base], [0.16, light(look, mark, 0.3)], [0.08, mark]] as const) pen.blob(color, [polar(r, 0.2, x, y), polar(r * 0.7, 1.4, x, y), polar(r * 1.1, 2.6, x, y), polar(r * 0.8, 3.9, x, y), polar(r, 5.1, x, y)], 0);
    }
  } else if (kind === 5) pen.stroke(mark, 0.04, (c) => {
    for (let k = Math.floor(y0 / 0.16); k * 0.16 < y1; k++) {
      const from = Math.floor(x0 / 0.2);
      c.moveTo(from * 0.2, k * 0.16);
      for (let i = from; i * 0.2 < x1; i++) c.quadraticCurveTo((i + 0.5) * 0.2, k * 0.16 + (wrap(i, 2) ? 0.08 : -0.08), (i + 1) * 0.2, k * 0.16);
    }
  });
  else if (kind === 6) pen.stroke(mark, 0.018, (c) => {
    for (let i = Math.ceil(x0 / 0.13); i * 0.13 < x1; i++) {
      c.moveTo(i * 0.13, y0);
      c.lineTo(i * 0.13, y1);
    }
    for (let k = Math.ceil(y0 / 0.13); k * 0.13 < y1; k++) {
      c.moveTo(x0, k * 0.13);
      c.lineTo(x1, k * 0.13);
    }
  });
  else if (kind === 7) {
    const petals: Dot[] = [];
    cells(0.32, (i, k) => petals.push([(i + wrap(k, 2) / 2) * 0.32, k * 0.24]), 0.24);
    pen.form(mark, (c) => petals.forEach(([x, y]) => {
      for (let i = 0; i < 5; i++) {
        const [px, py] = polar(0.05, (i / 5) * TAU, x, y);
        c.moveTo(px + 0.036, py);
        c.arc(px, py, 0.036, 0, TAU);
      }
    }), 0);
  } else if (kind === 8) pen.stroke(mark, 0.045, (c) => {
    for (let k = Math.floor(y0 / 0.2); k * 0.2 < y1 + 0.2; k++) {
      const from = Math.floor(x0 / 0.1);
      for (let i = from; i * 0.1 < x1; i++) i === from ? c.moveTo(i * 0.1, k * 0.2) : c.lineTo(i * 0.1, k * 0.2 + (wrap(i, 2) ? 0.09 : 0));
    }
  });
  else if (kind === 9) pen.form(mark, (c) => cells(0.5, (i, k) => {
    c.rect(i * 0.5, k * 0.11, 0.42 - jag(i + k * 7, 5) * 0.2, 0.05);
  }, 0.11), 0);
  else pen.form(mark, (c) => cells(0.26, (i, k) => {
    const [x, y] = [(i + jag(i * 5 + k, 1)) * 0.26, (k + jag(i + k * 9, 2)) * 0.18];
    c.moveTo(x, y);
    c.lineTo(x + 0.07, y + 0.012);
    c.lineTo(x + 0.03, y + 0.03);
    c.closePath();
  }, 0.18), 0);
}

interface Table {
  /** How wide the torn edge is */
  edge: number;
  pale: string;
  dark: string;
  /** Length of a tooth of the tear */
  tooth: number;
  shadow: string;
  papers: readonly Paper[];
}

/** One torn piece: a shadow, the white inside of the paper, its printed face */
function piece(pen: Pen, table: Table, paper: Paper, corners: readonly Corner[], seed: number, flat = false) {
  const { edge, pale } = table;
  // Teeth of about the same length on large pieces and on small ones
  const around = corners.reduce((sum, [x, y], i) => sum + Math.hypot(x - corners[(i + 1) % corners.length][0], y - corners[(i + 1) % corners.length][1]), 0);
  const steps = Math.max(1, Math.round(around / corners.length / table.tooth));
  const line = outlineOf(corners.some(([, , sharp]) => sharp) ? corners : corners.map(([x, y], i): Corner => (i ? [x, y] : [x, y, 1])), steps);
  const trace = (points: readonly Dot[]) => (c: Ctx) => traceStraight(c, points);
  const back = tear(line, edge * 0.042, edge * 0.05, seed);
  pen.at(0.025, 0.035, 1, (p) => p.form(table.shadow, trace(back), 0));
  pen.form(pale, trace(back), 0);
  const face = tear(line, -edge * 0.012, edge * 0.034, seed + 7);
  pen.form(paper.base, trace(face), 0);
  if (flat) return;
  const [xs, ys] = [face.map((p) => p[0]), face.map((p) => p[1])];
  pen.clip(trace(face), () => print(pen, paper, Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)));
}

const BODY: readonly Corner[] = [[1.0, -0.2], [0.9, -0.5], [0.52, -0.7], [0.02, -0.66], [-0.42, -0.44], [-0.82, -0.36], [-0.88, -0.2], [-0.5, -0.06], [0.0, 0.1], [0.5, 0.15], [0.88, 0.04]];
const BELLY: readonly Corner[] = [[0.98, -0.14], [0.62, -0.12], [0.2, -0.1], [-0.2, -0.08], [-0.46, -0.04], [0.0, 0.11], [0.5, 0.15], [0.86, 0.05]];
const FLUKE: readonly Corner[] = [[-0.76, -0.3], [-0.94, -0.58], [-1.28, -0.72, 1], [-1.14, -0.44], [-1.36, -0.2, 1], [-1.0, -0.16], [-0.8, -0.2]];
const FIN: readonly Corner[] = [[0.42, -0.14], [0.28, 0.12], [0.02, 0.3, 1], [0.04, 0.06], [0.16, -0.14]];

interface Whale {
  body: Paper;
  part: Paper;
  belly: Paper;
}
type Mind = 'open' | 'shut' | 'sing' | 'cross';

/** A whale two and a half long that swims to the right, its middle at (0, -0.2) */
function whale(pen: Pen, table: Table, { body, part, belly }: Whale, seed: number, mind: Mind = 'open', over?: (pen: Pen) => void) {
  const { dark, pale } = table;
  piece(pen, table, part, FLUKE, seed + 1);
  piece(pen, table, body, BODY, seed);
  over?.(pen);
  piece(pen, table, belly, BELLY, seed + 2, true);
  pen.stroke(belly.mark, 0.028, (c) => {
    for (const [i, y] of [-0.05, 0.01, 0.065].entries()) {
      c.moveTo(-0.24 + i * 0.12, y - 0.01);
      c.quadraticCurveTo(0.3, y + 0.03, 0.86 - i * 0.1, y - 0.03);
    }
  });
  piece(pen, table, part, FIN, seed + 3);
  // Eye of two scraps
  pen.disc(pale, 0.63, -0.3, 0.1, 0.095);
  if (mind === 'shut') pen.arc(dark, 0.034, 0.64, -0.32, 0.055, 0.1, Math.PI - 0.1);
  else pen.disc(dark, 0.655, -0.295, 0.05, 0.055);
  if (mind === 'cross') pen.line(dark, 0.034, [0.54, -0.42], [0.72, -0.37]);
  if (mind === 'sing') pen.disc(dark, 0.92, -0.17, 0.06, 0.08);
  else pen.curve(dark, 0.034, [[0.74, -0.16], [0.84, -0.12], [0.95, -0.2]]);
}

function boat(pen: Pen, table: Table, hull: Paper, sail: Paper, seed: number) {
  pen.line(table.dark, 0.034, [0.02, -0.2], [0.02, -0.74]);
  piece(pen, table, sail, [[0.07, -0.72, 1], [0.36, -0.26, 1], [0.07, -0.24, 1]], seed);
  piece(pen, table, hull, [[-0.36, -0.2, 1], [0.4, -0.2, 1], [0.24, 0.02, 1], [-0.24, 0.02, 1]], seed + 1);
}

function gull(pen: Pen, table: Table, x: number, y: number, size: number, seed: number) {
  pen.at(x, y, size, (p) => {
    piece(p, table, table.papers[0], [[0, 0, 1], [-0.24, -0.3, 1], [-0.6, -0.26, 1], [-0.24, -0.08, 1]], seed, true);
    piece(p, table, table.papers[0], [[0, 0, 1], [0.24, -0.34, 1], [0.62, -0.34, 1], [0.24, -0.08, 1]], seed + 1, true);
  });
}

const SIGHTS = ['map', 'swim', 'boat', 'leap', 'dive', 'scrap', 'spout', 'float', 'family', 'sing', 'glue', 'hill'] as const;
type Sight = (typeof SIGHTS)[number];

function sight(pen: Pen, table: Table, what: Sight, kin: (i: number) => Whale, seed: number) {
  const { papers, dark, pale } = table;
  const first = kin(0);
  if (what === 'map') {
    // It is made from a map and knows the way
    const red = papers[2].base;
    whale(pen, table, { ...first, body: papers[4] }, seed, 'open', (p) => {
      p.ctx.setLineDash([0.075, 0.075]);
      p.curve(red, 0.042, [[-0.6, -0.26], [-0.3, -0.36], [-0.06, -0.24], [0.16, -0.5], [0.44, -0.5]]);
      p.ctx.setLineDash([]);
      p.disc(red, 0.46, -0.52, 0.05);
    });
  } else if (what === 'boat') {
    whale(pen, table, first, seed, 'cross');
    // Stuck on upside down
    pen.at(0.02, -0.72, 0.92, (p) => boat(p, table, kin(2).body, papers[0], seed + 4), Math.PI - 0.12);
    pen.at(-0.05, -0.84, 1, (p) => p.box(papers[9].base, -0.16, -0.05, 0.32, 0.1, 0, 0), -0.3);
  } else if (what === 'leap') pen.at(0, -0.16, 0.92, (p) => whale(p, table, first, seed, 'open'), -0.62);
  else if (what === 'dive') {
    // Only its tail is still up here
    piece(pen, table, first.body, [[-0.22, 0.3], [-0.12, -0.2], [-0.06, -0.52], [0.08, -0.52], [0.18, -0.2], [0.34, 0.3]], seed);
    piece(pen, table, first.part, [[0.01, -0.44], [-0.2, -0.72], [-0.62, -0.9, 1], [-0.44, -1.02], [-0.1, -0.96], [0.02, -0.84, 1], [0.14, -0.96], [0.5, -1.04], [0.66, -0.92, 1], [0.24, -0.72]], seed + 1);
    for (const [i, [x, y]] of ([[-0.6, -0.2], [0.64, -0.24], [-0.42, -0.46], [0.5, -0.5]] as const).entries()) piece(pen, table, papers[0], [[x, y - 0.09], [x + 0.07, y], [x, y + 0.05], [x - 0.07, y]], seed + 3 + i, true);
  } else if (what === 'scrap') {
    // Still only a scrap, but it has an eye already
    piece(pen, table, first.body, [[-0.36, -0.5, 1], [0.26, -0.62, 1], [0.46, -0.16, 1], [0.0, 0.04, 1], [-0.44, -0.1, 1]], seed);
    pen.disc(pale, 0.2, -0.36, 0.1);
    pen.disc(dark, 0.225, -0.355, 0.05, 0.055);
    pen.arc(dark, 0.034, 0.22, -0.22, 0.09, 0.3, Math.PI - 0.5);
    piece(pen, table, first.part, [[-0.78, -0.62, 1], [-0.58, -0.72, 1], [-0.52, -0.46, 1], [-0.7, -0.4, 1]], seed + 2);
    piece(pen, table, first.belly, [[0.62, -0.62, 1], [0.8, -0.56, 1], [0.7, -0.4, 1]], seed + 3, true);
  } else if (what === 'spout') {
    for (const [i, [x, y, r]] of ([[0.28, -0.86, 0.09], [0.16, -1.04, 0.1], [0.42, -1.04, 0.1], [0.0, -1.16, 0.08], [0.58, -1.16, 0.08], [0.29, -1.2, 0.07]] as const).entries()) piece(pen, table, i % 2 ? papers[0] : papers[5], [[x, y - r], [x + r * 0.8, y], [x, y + r], [x - r * 0.8, y]], seed + 5 + i, true);
    whale(pen, table, first, seed, 'shut');
  } else if (what === 'float') pen.at(0, -0.5, 0.92, (p) => whale(p, table, first, seed, 'shut'), Math.PI, false);
  else if (what === 'family') {
    pen.at(-0.1, -0.06, 0.94, (p) => whale(p, table, first, seed));
    pen.at(0.76, 0.1, 0.42, (p) => whale(p, table, kin(1), seed + 9, 'sing'));
  } else if (what === 'sing') {
    whale(pen, table, first, seed, 'sing');
    for (const [x, y, r] of [[1.1, -0.44, 0.07], [1.26, -0.62, 0.09], [1.16, -0.84, 0.06]]) pen.stroke(pale, 0.04, (c) => c.arc(x, y, r, 0, TAU));
  } else if (what === 'glue') {
    // It holds a tube of glue, for later
    whale(pen, table, first, seed);
    pen.at(0.94, -0.62, 1, (p) => {
      piece(p, table, papers[2], [[-0.1, -0.2, 1], [0.12, -0.2, 1], [0.09, 0.2, 1], [-0.07, 0.2, 1]], seed + 5, true);
      p.poly(pale, [[-0.05, -0.22], [0.07, -0.22], [0.03, -0.36], [-0.01, -0.36]], 0.02);
      p.flat(pale, -0.08, -0.06, 0.18, 0.12);
    }, 0.4);
  } else if (what === 'hill') {
    // An island with a house, or a whale with its eye shut
    piece(pen, table, papers[7], [[-0.9, 0.3], [-0.62, -0.26], [-0.1, -0.56], [0.5, -0.36], [0.92, 0.3]], seed);
    piece(pen, table, papers[2], [[-0.26, -0.5, 1], [-0.26, -0.78, 1], [-0.08, -0.98, 1], [0.1, -0.78, 1], [0.1, -0.5, 1]], seed + 1, true);
    pen.flat(dark, -0.13, -0.72, 0.1, 0.22);
    pen.arc(dark, 0.036, 0.48, -0.16, 0.07, 0.1, Math.PI - 0.1);
    pen.curve(dark, 0.034, [[0.56, 0.04], [0.66, 0.07], [0.76, 0.0]]);
  } else whale(pen, table, first, seed);
}

const STEP = 0.96;
const SKY = 1.16;
const WIDE = 2.6;

// scheme-mode: semantic — seas in the blues and greens of the palette, whales in its warm and dark papers
export const tornPaperWhales: PatternGenerator = {
  name: 'torn-paper-whales',
  displayName: 'Torn Paper Whales',
  description:
    'The whales are torn from coloured paper and leave a white edge wherever they go: one is made from a map and knows the way, a boat has been stuck on upside down, one brings the glue, and a small one is still only a scrap.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const whaleSize = getParam(options, paramDefs, 'whaleSize');
    const tornEdge = getParam(options, paramDefs, 'tornEdge');
    const seaLayers = Math.round(getParam(options, paramDefs, 'seaLayers'));
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const tone = toneOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.24, 44);
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, SIGHTS.length);
    const coatDeck = deckOf(rand, 8);

    const dark = toned(look, ink, 0.05);
    const paper = (hue: number, level: number, plain: number, kind: number, by = 0.3): Paper => {
      const base = tone(hue, level, plain);
      return { base, mark: level > 0.6 ? deep(look, base, by * 0.7) : light(look, base, by), print: kind };
    };
    const papers = [
      { base: light(look, bg, night ? 0.86 : 0.7), mark: lerpColor(pale, ink, 0.2), print: 0 },
      paper(44, 0.8, 0.88, 1), paper(6, 0.54, 0.4, 2), paper(330, 0.72, 0.7, 3),
      { base: lerpColor(tone(44, 0.88, 0.94), pale, 0.3), mark: tone(150, 0.62, 0.6), print: 4 },
      paper(200, 0.8, 0.82, 5), paper(24, 0.68, 0.74, 8), paper(150, 0.5, 0.44, 7), paper(290, 0.4, 0.24, 1, 0.4),
      { base: lerpColor(pale, ink, 0.1), mark: lerpColor(pale, ink, 0.42), print: 9 },
    ];
    const table: Table = { edge: tornEdge, pale, dark, tooth: unit > 50 ? 0.06 : 0.1, shadow: withAlpha(toned(look, ink, 0.02), 0.22), papers };
    const coats = [papers[2], papers[1], papers[8], papers[3], papers[6], papers[9], papers[1], papers[2]];
    const seas = ([[205, 0.6, 0.62, 5], [180, 0.5, 0.5, 0], [214, 0.44, 0.38, 1], [165, 0.42, 0.44, 5], [220, 0.36, 0.3, 6], [195, 0.5, 0.54, 2]] as const).map(([hue, level, plain, kind]) => paper(hue, level, plain, kind, 0.16));
    const skies = [paper(200, night ? 0.5 : 0.86, night ? 0.5 : 0.86, 0, 0.2), paper(330, night ? 0.42 : 0.84, night ? 0.44 : 0.84, 0, 0.2), paper(44, night ? 0.5 : 0.88, night ? 0.5 : 0.9, 0, 0.2)];
    const hills = [paper(150, 0.62, 0.64, 7, 0.2), paper(290, 0.6, 0.5, 2, 0.2), paper(24, 0.72, 0.7, 1, 0.2)];

    ctx.fillStyle = seas[0].base;
    ctx.fillRect(0, 0, options.width, options.height);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.02);
    const span = SKY + seaLayers * STEP;
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * span];
    const start = Math.floor(first * 96);
    const TOOTH = unit > 50 ? 0.06 : 0.12;

    /** A sheet over the whole width with a torn upper edge */
    const sheet = (own: Paper, y: number, high: number, wave: (x: number) => number, seed: number) => {
      const xs = repeats(offX, TOOTH, hx, 0.3);
      const edge = (out: number, rough: number, salt: number) => xs.map((i): Dot => {
        const x = offX + i * TOOTH;
        return [x, y + wave(x - offX) - out + (jag(i, seed + salt) - 0.5) * rough];
      });
      const fill = (color: string, points: readonly Dot[], drop = 0) => pen.poly(color, [...points.map(([a, b]): Dot => [a, b + drop]), [hx + 0.5, y + high], [-hx - 0.5, y + high]], 0);
      const back = edge(0.05 * tornEdge, 0.05 * tornEdge, 0);
      fill(table.shadow, back, -0.05);
      fill(pale, back);
      const face = edge(0, 0.04 * tornEdge, 5);
      fill(own.base, face);
      pen.clip((c) => traceStraight(c, [...face, [hx + 0.5, y + high], [-hx - 0.5, y + high]]), () => print(pen, own, -hx - 0.1, Math.max(y - 0.4, -hy - 0.2), hx + 0.1, Math.min(y + high, hy + 0.2)));
    };
    const roll = (k: number, tall: number) => (x: number) => Math.sin(((x / WIDE) * 2 + k * 0.37) * TAU) * tall + Math.sin(((x / WIDE) * 3 + k * 0.61) * TAU) * tall * 0.4;

    for (const block of repeats(offY, span, hy, span)) {
      const top = offY + block * span;
      if (top > hy + 0.6 || top + span < -hy - 0.4) continue;
      const turn = wrap(block + start, 3);
      // Sky, a sun or a moon, far hills
      sheet(skies[turn], top, SKY + 0.4, roll(turn, 0.04), block * 17);
      for (const col of repeats(offX, WIDE, hx, 1.4)) {
        const own = rolls(place(block, col, 9), 4);
        const x = offX + (col + 0.5) * WIDE;
        if (wrap(col + start, 2)) pen.at(x - 0.1 + own[0] * 0.2, top + 0.56, 1, (p) => piece(p, table, papers[turn === 2 ? 2 : 1], Array.from({ length: 9 }, (_, i): Corner => polar(0.32, (i / 9) * TAU)), 5 + turn, true));
        else pen.at(x, top + 0.5, 1, (p) => piece(p, table, papers[0], [[-0.62, 0.12, 1], [-0.5, -0.08], [-0.24, -0.1], [-0.06, -0.26], [0.2, -0.2], [0.34, -0.06], [0.6, 0.0], [0.64, 0.12, 1]], 11 + turn));
        gull(pen, table, x - 1.1 + own[1] * 0.4, top + 0.46 + own[2] * 0.2, 0.46, 3 + col);
        gull(pen, table, x + 0.64 + own[3] * 0.2, top + 0.36 + own[1] * 0.2, 0.34, 8 + col);
      }
      sheet(hills[turn], top + SKY * 0.72, 1, roll(turn + 1, 0.17), block * 17 + 3);
      for (let layer = 0; layer <= seaLayers; layer++) {
        const y = top + SKY + layer * STEP;
        // The boats and the whales swim behind the next sheet of water
        const shift = offX + (layer % 2) * WIDE * 0.5 + (layer % 3) * 0.2;
        if (layer > 0 && y > -hy - 1.6 && y - 1.7 < hy) for (const col of repeats(shift, WIDE, hx, 1.5)) {
          const own = rolls(place(block, col, layer), 4);
          const x = shift + col * WIDE + (own[0] - 0.5) * 0.24;
          if (!see(x, y - 0.4, 1.5)) continue;
          const n = col * 5 + layer * 4 + block * 7 + start;
          const sea = seas[wrap(layer - 1 + block, seas.length)].base;
          const kin = (i: number): Whale => {
            const body = coats[dealt(coatDeck, n + i * 3)];
            const clear = contrastRatio(body.base, sea) > 1.25 ? body : papers[0];
            const part = coats[dealt(coatDeck, n + i * 3 + 1)];
            return { body: clear, part: part.base === clear.base ? papers[5] : part, belly: { base: lerpColor(pale, clear.base, 0.14), mark: lerpColor(pale, clear.base, 0.6), print: 0 } };
          };
          const what = SIGHTS[dealt(deck, n)];
          pen.at(x, y - 0.12 + own[1] * 0.06, whaleSize, (p) => sight(p, table, what, kin, wrap(n, 60)), (own[2] - 0.5) * 0.12, own[3] < 0.4 && what !== 'float');
          if (layer === 1 && wrap(col, 2)) pen.at(x + WIDE / 2, y - 0.28, 0.9, (p) => boat(p, table, papers[2], papers[wrap(n, 2) ? 3 : 1], wrap(n, 40) + 4), 0.06);
        }
        if (layer < seaLayers && y - 0.5 < hy && y + STEP * 2 > -hy) sheet(seas[wrap(layer + block, seas.length)], y, STEP + 0.6, roll(layer * 2 + turn, 0.075), block * 17 + layer + 20);
      }
    }
    ctx.restore();
  },
};
