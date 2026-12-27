import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'fishDesigns', label: 'Fish Designs', min: 1, max: 7, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'bootDesigns', label: 'Boot Designs', min: 1, max: 7, step: 1, defaultValue: 7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Paint = string | CanvasGradient;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** The item at any place of an endless row, also before its start */
const ring = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];

/** Counts through the repeats of a row that can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.floor((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.ceil((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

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
    skins: warm ? ['#f2c6a4', '#8f5c40', '#d9a07a', '#6f4532', '#c98c61', '#f0b994', '#a86f4c'] : tones([0.98, 0.7, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#a85f30', '#d9a24e', '#26211f'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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

/** Strong colours of the palette, one after the other, at the given brightnesses */
const tonesOf = (look: Look, levels: readonly number[], start = 0): string[] =>
  levels.map((level, i) => (look.single ? lerpColor(look.ink, look.pale, level) : toned(look, ring(look.brights, i + start), level)));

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
    readonly rim = 0.012,
  ) {}
  /** The same drawing plane moved, turned and scaled. Small things get a slightly thinner rim. */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim / size ** 0.75) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim * 2, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.74) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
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
    if (rim > 0) paint(deep(look, color, 0.74), Math.max(rim, 0.6 / pixel));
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

// One fish and one boot fill a cell of 2 by 1.66. Every edge is written once and used by both neighbours.
const WIDE = 2;
const TALL = 1.66;
/** The gap between toe and heel of one row lies this far inside the next one, where the boot has its pull tab */
const TAB = 0.35;

type Part = readonly [Dot, Dot, Dot];
type Curve = readonly Part[];

/** Under the soles, from x = 0 to 2. It is symmetric about 0 and 1, so a turned row fits as well. A fin goes into the arch. */
const SOLE: Curve = [
  [[0.07, -0.19], [0.08, -0.01], [0.2, 0.01]],
  [[0.25, 0.015], [0.3, 0.015], [TAB, 0.015]],
  [[0.45, 0.015], [0.58, 0.012], [0.66, 0]],
  [[0.78, -0.02], [0.8, -0.32], [1, -0.32]],
  [[1.2, -0.32], [1.22, -0.02], [1.34, 0]],
  [[1.42, 0.012], [1.55, 0.015], [WIDE - TAB, 0.015]],
  [[1.7, 0.015], [1.75, 0.015], [1.8, 0.01]],
  [[1.92, -0.01], [1.93, -0.19], [2, -0.19]],
];
/** Down the back of a boot: first along the nose of a fish, then along a toe */
const BACK: Curve = [
  [[0.01, 0.113], [0.03, 0.181], [0.08, 0.271]],
  [[0.17, 0.452], [0.17, 0.61], [0.07, 0.836]],
  [[0.04, 0.904], [0, 0.949], [0, 1.017]],
  [[0.15, 1.1], [0.15, 1.36], [0, TALL - 0.19]],
];
/** Down the shin, round the tail of the fish and over the foot */
const SHIN: Curve = [
  [[0.84, 0.113], [0.97, 0.203], [0.95, 0.339]],
  [[0.93, 0.475], [0.8, 0.565], [0.74, 0.768]],
  [[0.88, 0.791], [1.0, 0.701], [1.09, 0.633]],
  [[1.16, 0.701], [1.24, 0.949], [1.48, 1.051]],
  [[1.68, 1.13], [1.88, 1.073], [2, 1.017]],
];

const moved = (curve: Curve, dx: number, dy = 0): Curve => curve.map(([a, b, c]) => [[a[0] + dx, a[1] + dy], [b[0] + dx, b[1] + dy], [c[0] + dx, c[1] + dy]]);
/** The same edge, seen from the other side */
function back(start: Dot, curve: Curve): Curve {
  const ends = [start, ...curve.map((part) => part[2])];
  return curve.map((_, i): Part => {
    const k = curve.length - 1 - i;
    return [curve[k][1], curve[k][0], ends[k]];
  });
}
const outline = (start: Dot, curves: readonly Curve[]) => (c: Ctx) => {
  c.moveTo(...start);
  for (const curve of curves) for (const [a, b, d] of curve) c.bezierCurveTo(...a, ...b, ...d);
  c.closePath();
};

const HEEL: Dot = [0, 0.015];
const SHAFT: Dot = [TAB * 2, 0.015];
const boot = outline(HEEL, [
  moved(SOLE.slice(6), TAB - WIDE),
  moved(SOLE.slice(0, 2), TAB),
  SHIN,
  moved(BACK.slice(3), WIDE),
  back([0, TALL - 0.19], moved(SOLE, 0, TALL)),
  back(HEEL, BACK),
]);
const fish = outline(SHAFT, [moved(SOLE.slice(2, 6), TAB), moved(BACK.slice(0, 3), WIDE), back(SHAFT, SHIN)]);

interface Sea {
  look: Look;
  line: string;
  white: string;
  gold: string;
  red: string;
  skin: string;
  /** Fewer details where a tile is small */
  fine: boolean;
}

function skinOf(pen: Pen, kind: number, second: string, third: string) {
  if (kind === 0) {
    for (let r = 0; r < 8; r++) for (let i = 0; i < 9; i++) pen.arc(second, 0.028, 0.86 + i * 0.13 + (r % 2) * 0.065, -0.14 + r * 0.14, 0.075, -1.3, 1.3);
  } else if (kind === 1) for (let i = 0; i < 6; i++) pen.curve(i % 2 ? third : second, 0.085, [[0.92 + i * 0.16, -0.3], [0.99 + i * 0.16, 0.35], [0.92 + i * 0.16, 1.1]]);
  else if (kind === 2) for (let i = 0; i < 30; i++) pen.disc(i % 3 ? second : third, 0.86 + (i % 6) * 0.17 + (Math.floor(i / 6) % 2) * 0.085, -0.1 + Math.floor(i / 6) * 0.22, 0.056);
  else if (kind === 3) for (let r = 0; r < 6; r++) pen.line(r % 2 ? third : second, 0.075, ...Array.from({ length: 11 }, (_, i): Dot => [0.72 + i * 0.12, -0.14 + r * 0.2 + (i % 2 ? 0.07 : -0.07)]));
  else if (kind === 4) for (let r = 0; r < 6; r++) pen.curve(r % 2 ? third : second, 0.07, [[0.7, 0.3 + (r - 2.5) * 0.1], [1.1, 0.4 + (r - 2.5) * 0.17], [1.5, 0.42 + (r - 2.5) * 0.19], [2, 0.42 + (r - 2.5) * 0.17]]);
  else if (kind === 5) for (let i = 0; i < 24; i++) {
    const [x, y] = [0.86 + (i % 4) * 0.24 + (Math.floor(i / 4) % 2) * 0.12, -0.14 + Math.floor(i / 4) * 0.18];
    pen.facet(second, [x - 0.1, y], [x, y - 0.12], [x + 0.1, y], [x, y + 0.12]);
    pen.disc(third, x, y, 0.036);
  } else {
    // Lying leaves
    for (let i = 0; i < 25; i++) pen.disc(i % 2 ? second : third, 0.86 + (i % 5) * 0.19 + (Math.floor(i / 5) % 2) * 0.09, -0.08 + Math.floor(i / 5) * 0.22, 0.085, 0.036, i % 2 ? 0.6 : -0.6);
  }
}

function drawFish(pen: Pen, sea: Sea, kind: number, main: string, second: string, third: string, extra: number) {
  const { line, white, look, gold, fine } = sea;
  pen.form(main, fish);
  pen.clip(fish, () => {
    skinOf(pen, kind, second, third);
    // A plain face, and a belly
    pen.form(main, (c) => c.ellipse(1.98, 0.46, 0.45, 0.8, 0, 0, TAU), 0);
    pen.arc(lerpColor(main, line, 0.5), 0.03, 1.98, 0.46, 0.47, 2.35, 3.95);
    // Tail and fins have ribs
    pen.facet(second, [0.6, -0.1], [0.98, -0.1], [1.0, 0.3], [0.98, 0.58], [0.6, 0.88]);
    for (const [y0, y1] of [[0.32, 0.12], [0.36, 0.3], [0.42, 0.46], [0.48, 0.6]]) pen.line(lerpColor(second, line, 0.4), 0.02, [1.0, y0], [0.72, y1]);
    pen.facet(second, [1.08, -0.02], [1.35, -0.42], [1.62, -0.02]);
    if (fine) for (const x of [1.24, 1.35, 1.46]) pen.line(lerpColor(second, line, 0.4), 0.02, [x, -0.03], [x + (x - 1.35) * -0.3, -0.24]);
  });
  pen.form(second, (c) => {
    c.moveTo(1.5, 0.5);
    c.quadraticCurveTo(1.36, 0.44, 1.18, 0.56);
    c.quadraticCurveTo(1.3, 0.74, 1.5, 0.64);
    c.closePath();
  });
  pen.disc(lerpColor(main, near(look, 5, 0.55), 0.4), 1.68, 0.64, 0.075, 0.05);
  pen.ball(white, 1.76, 0.38, 0.105);
  pen.disc(line, 1.785, 0.39, 0.058, 0.066);
  pen.disc(white, 1.765, 0.365, 0.02);
  const mood = extra === 1 ? -1 : 1;
  pen.stroke(line, 0.03, (c) => {
    c.moveTo(1.84, 0.68);
    c.quadraticCurveTo(1.93, 0.68 + mood * 0.05, 2.02, 0.63);
  });
  if (extra === 2) {
    // The other one, on the fin where it fits
    const shoe = distinct(second, [sea.red, gold, line], 90);
    pen.at(1.2, 0.6, 1, (p) => {
      p.form(shoe, (c) => {
        c.moveTo(-0.14, -0.13);
        c.lineTo(0.03, -0.13);
        c.lineTo(0.05, 0.0);
        c.quadraticCurveTo(0.24, 0.02, 0.24, 0.12);
        c.lineTo(-0.14, 0.12);
        c.closePath();
      });
      p.line(white, 0.03, [-0.14, 0.11], [0.24, 0.11]);
      p.line(white, 0.022, [-0.13, -0.09], [0.03, -0.09]);
    }, 0.25);
  } else if (extra === 3) {
    // A tag with the size: two strokes. The neighbour has the same
    pen.curve(line, 0.014, [[1.34, 0.05], [1.3, 0.14], [1.3, 0.2]]);
    pen.poly(white, [[1.3, 0.17], [1.41, 0.26], [1.41, 0.46], [1.19, 0.46], [1.19, 0.26]]);
    for (const x of [1.26, 1.34]) pen.line(sea.red, 0.03, [x, 0.3], [x, 0.4]);
  } else if (extra === 4 && fine) for (const [x, y, r] of [[1.86, 0.17, 0.028], [1.8, 0.1, 0.02]]) pen.ball(white, x, y, r, r, 0, 0.008);
}

function drawBoot(pen: Pen, sea: Sea, kind: number, main: string, second: string, third: string, extra: number, rubber: string) {
  const { line, white, gold, fine } = sea;
  pen.form(main, boot);
  const dark = lerpColor(main, line, 0.45);
  pen.clip(boot, () => {
    if (kind === 0) for (const y of [0.42, 0.6, 0.78]) pen.line(second, 0.085, [-0.1, y], [1.2, y]);
    else if (kind === 1) for (let i = 0; i < 40; i++) pen.disc(i % 2 ? second : third, 0.1 + (i % 8) * 0.25 + (Math.floor(i / 8) % 2) * 0.125, 0.4 + Math.floor(i / 8) * 0.19, 0.05);
    else if (kind === 2) {
      // Checked cloth
      for (const x of [0.16, 0.46, 0.76, 1.06, 1.36, 1.66]) pen.flat(withAlpha(second, 0.75), x, 0.2, 0.1, 1.3);
      for (const y of [0.4, 0.66, 0.92, 1.18]) pen.flat(withAlpha(third, 0.65), -0.1, y, 2.3, 0.09);
    } else if (kind === 3) {
      // Swings and stars from the west
      for (const d of [0, 0.09]) pen.curve(d ? third : second, 0.032, [[0.16 + d, 0.3], [0.1 + d, 0.62], [0.42, 0.86 - d], [0.72 - d, 0.6], [0.66 - d, 0.3]]);
      pen.poly(gold, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.06 : 0.14, (i / 10) * TAU - 1.57, 0.42, 0.52)));
      for (const d of [0, 0.09]) pen.curve(second, 0.03, [[1.1 + d, 0.86 + d * 0.6], [1.36 + d, 1.02], [1.24 + d, 1.18]]);
    } else if (kind === 4) for (let i = 0; i < 9; i++) pen.line(i % 2 ? third : second, 0.075, [-0.3 + i * 0.28, 1.5], [0.35 + i * 0.28, 0.2]);
    else if (kind === 5) for (const [x, y] of [[0.24, 0.5], [0.58, 0.66], [0.3, 0.88], [0.72, 1.02], [1.1, 1.0], [1.44, 1.14], [0.34, 1.2], [1.76, 1.06]]) {
      for (let k = 0; k < 5; k++) pen.disc(second, ...polar(0.06, (k / 5) * TAU, x, y), 0.044);
      pen.disc(third, x, y, 0.034);
    } else {
      // Two straps with buckles
      for (const [y, x0, x1] of [[0.44, -0.1, 1.05], [0.84, -0.1, 1.4]]) {
        pen.line(second, 0.12, [x0, y], [x1, y + 0.02]);
        pen.box(gold, 0.42, y - 0.085, 0.17, 0.18, 0.02);
        pen.flat(second, 0.465, y - 0.04, 0.08, 0.09);
      }
    }
    // Cuff, sole and heel
    pen.flat(second, -0.2, -0.3, 1.4, 0.53);
    pen.line(dark, 0.022, [-0.1, 0.235], [1.05, 0.235]);
    if (fine) for (const x of [0.12, 0.24, 0.36, 0.48, 0.6, 0.72, 0.84]) pen.line(lerpColor(second, line, 0.3), 0.018, [x, 0.06], [x, 0.18]);
    const edge = (c: Ctx) => {
      c.moveTo(0, TALL - 0.19);
      for (const [a, b, d] of moved(SOLE, 0, TALL)) c.bezierCurveTo(...a, ...b, ...d);
    };
    pen.stroke(lerpColor(rubber, line, 0.6), 0.31, edge);
    pen.stroke(rubber, 0.26, edge);
    pen.flat(lerpColor(rubber, line, 0.45), -0.1, TALL - 0.25, 0.85, 0.3);
    if (fine) for (const y of [0.17, 0.09]) pen.line(lerpColor(rubber, line, 0.75), 0.018, [0, TALL - y], [0.72, TALL - y]);
  });
  // The tab at the top fills the gap between two soles
  pen.stroke(lerpColor(second, line, 0.55), 0.026, (c) => c.ellipse(TAB, -0.07, 0.036, 0.055, 0, 0, TAU));
  if (kind !== 3 && kind !== 6 && kind !== 0) for (const [k, y] of [0.36, 0.52, 0.68].entries()) {
    const x = [0.78, 0.7, 0.66][k];
    pen.line(white, 0.032, [x - 0.12, y - 0.04], [x + 0.08, y + 0.05]);
    pen.line(white, 0.032, [x + 0.1, y - 0.06], [x - 0.12, y + 0.06]);
  }
  // Laces, tied where the tail of the fish leaves room
  pen.ball(white, 1.0, 0.77, 0.07, 0.034, -0.7);
  pen.ball(white, 1.11, 0.79, 0.07, 0.034, 0.8);
  pen.ball(white, 1.06, 0.79, 0.026);
  pen.at(0, 0.13, 1, (p) => gag(p, sea, main, extra));
}

function gag(pen: Pen, { line, white, gold, red, skin, look, fine }: Sea, main: string, extra: number) {
  if (extra === 1) {
    // It has swallowed a sardine
    for (const x of [1.42, 1.62]) {
      pen.ball(white, x, 0.99, 0.062);
      pen.disc(line, x + 0.012, 1.0, 0.032);
    }
    pen.form(line, (c) => {
      c.moveTo(1.3, 1.17);
      c.quadraticCurveTo(1.6, 1.09, 2.02, 1.1);
      c.quadraticCurveTo(2.02, 1.27, 1.86, 1.28);
      c.quadraticCurveTo(1.5, 1.28, 1.3, 1.17);
    });
    const silver = lerpColor(near(look, 210, 0.7), white, 0.4);
    pen.poly(silver, [[1.5, 1.14], [1.76, 1.15], [1.92, 1.09], [1.89, 1.19], [1.93, 1.26], [1.76, 1.21], [1.5, 1.23]]);
    if (fine) pen.line(line, 0.014, [1.82, 1.17], [1.89, 1.15]);
  } else if (extra === 2) {
    // A toe is out, and somebody has noticed
    pen.blob(line, [[1.56, 1.06], [1.72, 1.0], [1.94, 1.04], [1.96, 1.18], [1.76, 1.25], [1.6, 1.2]]);
    pen.limb(skin, [[1.68, 1.13], [1.86, 1.12]], [0.085, 0.08]);
    pen.ball(lerpColor(skin, white, 0.6), 1.9, 1.095, 0.035, 0.028);
    const tiny = distinct(main, [gold, white, red], 90);
    pen.poly(tiny, [[1.26, 1.1], [1.18, 1.03], [1.19, 1.19]]);
    pen.ball(tiny, 1.38, 1.11, 0.14, 0.085);
    pen.disc(line, 1.44, 1.09, 0.018);
    pen.poly(line, [[1.52, 1.1], [1.46, 1.13], [1.53, 1.15]], 0);
  }
}

// scheme-mode: semantic — fish from the pale side of the palette, boots from its dark side
export const fishAndBootTiles: PatternGenerator = {
  name: 'fish-and-boot-tiles',
  displayName: 'Fish and Boot Tiles',
  description:
    'Fish and boots share every edge: fins fill the arches of the soles, laces the notch of a tail. The anglers catch only boots, a fish wears the other one, a boot has swallowed a sardine, and one toe is out and gets nibbled.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const fishDesigns = getParam(options, paramDefs, 'fishDesigns');
    const bootDesigns = getParam(options, paramDefs, 'bootDesigns');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.2, 58) * tileSize;
    const [slideX, slideY, first, hop, hue, order] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0095);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const line = lerpColor(ink, near(look, 250, 0.14), single ? 0 : 0.3);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * TALL];
    const sea: Sea = {
      look, line, white,
      gold: single ? by(0.84) : near(look, 45, 0.76),
      red: single ? by(0.4) : near(look, 5, 0.52),
      skin: pick(look.skins, order),
      fine: pen.pixel > 70,
    };
    const start = Math.floor(hue * 6);
    const skins = single ? [by(0.94), by(0.78), by(0.86)] : [lerpColor(near(look, 45, 0.8), white, 0.15), lerpColor(near(look, 200, 0.74), white, 0.3), lerpColor(near(look, 10, 0.68), white, 0.25), lerpColor(near(look, 150, 0.72), white, 0.3), lerpColor(pale, white, 0.4), lerpColor(near(look, 28, 0.7), white, 0.2)];
    const marks = tonesOf(look, single ? [0.6, 0.5, 0.68] : [0.58, 0.52, 0.62, 0.55, 0.6, 0.5], start);
    const hides = tonesOf(look, single ? [0.16, 0.3, 0.08, 0.24] : night ? [0.34, 0.3, 0.38, 0.32, 0.36, 0.3] : [0.34, 0.28, 0.38, 0.3, 0.36, 0.32], start + 1);
    const trims = single ? [by(0.6), by(0.72)] : [near(look, 45, 0.7), near(look, 5, 0.56), near(look, 200, 0.62), near(look, 150, 0.6), pale];

    const soles = single ? [by(0.5), by(0.04), by(0.7)] : [near(look, 28, 0.46), lerpColor(ink, near(look, 220, 0.3), 0.3), lerpColor(near(look, 42, 0.72), pale, 0.35), near(look, 8, 0.42)];

    const draw = (fishes: boolean) => {
      for (const row of repeats(offY, TALL, halfY, TALL)) {
        const turned = wrapIndex(row + (hop < 0.5 ? 0 : 1), 2) === 1;
        const y = offY + row * TALL;
        // A row and its turned neighbour meet at the gaps of the soles
        const from = offX + (turned ? TAB : 0);
        for (const col of repeats(from, WIDE, halfX, WIDE)) {
          const own = rolls(placeAt(row, col, fishes ? 1 : 2), 4);
          const n = col * 2 + row * 3 + Math.floor(own[0] * 2);
          pen.at(from + col * WIDE, y, 1, (p) => {
            if (fishes) {
              const main = ring(skins, n);
              const second = distinct(main, [ring(marks, n + 1), ring(marks, n + 2), ink], 60);
              const slot = wrapIndex(col * 2 + row * 3 + Math.floor(first * 5), 5);
              drawFish(p, sea, wrapIndex(wrapIndex(col * 3 + row * 2, Math.round(fishDesigns)) + Math.floor(order * 7), 7), main, second, distinct(main, [ring(marks, n + 3), second], 60), slot);
            } else {
              const main = ring(hides, n);
              const second = distinct(main, [ring(trims, n), ring(trims, n + 1), pale], 100);
              const slot = wrapIndex(col + row * 2 + Math.floor(first * 4), 4);
              drawBoot(p, sea, wrapIndex(wrapIndex(col * 2 + row * 3, Math.round(bootDesigns)) + Math.floor(order * 7), 7), main, second, distinct(main, [ring(trims, n + 2), pale], 90), slot, ring(soles, col + row * 2));
            }
          }, 0, turned);
        }
      }
    };
    draw(false);
    draw(true);
    ctx.restore();
  },
};
