import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'monsterSize', label: 'Monster Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'colourSlip', label: 'Colour Slip', min: 0.2, max: 1.2, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'dots', label: 'Dots (fine to coarse)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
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

// ── Printing. A drawing is a list of shapes from back to front, and every plate prints them once. ─────────

type Trace = (ctx: Ctx) => void;
/** The first ink, the second, both over each other, bare paper, solid black, or only a line */
type Inks = 'a' | 'b' | 'ab' | 'paper' | 'black' | 'line';
interface Shape {
  inks: Inks;
  trace: Trace;
  /** Has a dot screen on its shadow side: the way the shadow lies, and how strong it is */
  tone?: readonly [number, number, number];
  /** Width of a line */
  w?: number;
  /** Printed without an outline */
  bare?: boolean;
  /** Lies inside a shape that covers the same things already */
  inner?: boolean;
  /** A tooth or a finger: gone in very small pictures */
  tiny?: boolean;
}
type Sheet = readonly Shape[];

/** Runs from front to back; what lies in front covers what is behind it, on every plate */
function eachVisible(ctx: Ctx, sheet: Sheet, wanted: (shape: Shape) => boolean, print: (shape: Shape) => void) {
  let front: Shape[] = [];
  const without = (shapes: readonly Shape[]) => {
    ctx.beginPath();
    ctx.rect(-3, -3, 6, 6);
    for (const shape of shapes) shape.trace(ctx);
    ctx.clip('evenodd');
  };
  ctx.save();
  for (let i = sheet.length - 1; i >= 0; i--) {
    const shape = sheet[i];
    if (wanted(shape)) {
      // Spots never touch each other, so all of them go into one clip
      const spots = front.filter(({ bare }) => bare);
      if (spots.length) without(spots);
      for (const other of front) if (!other.bare) without([other]);
      front = [];
      print(shape);
    }
    if (shape.inks !== 'line' && !shape.inner) front.push(shape);
  }
  ctx.restore();
}

const smooth = (inks: Inks, points: readonly Dot[], tone?: Shape['tone']): Shape => ({ inks, tone, trace: (c) => traceSmooth(c, points) });
const edgy = (inks: Inks, points: readonly Dot[], tone?: Shape['tone']): Shape => ({
  inks,
  tone,
  trace: (c) => {
    points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    c.closePath();
  },
});
const oval = (inks: Inks, x: number, y: number, rx: number, ry = rx, turn = 0, tone?: Shape['tone']): Shape => ({
  inks,
  tone,
  trace: (c) => {
    c.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
    c.ellipse(x, y, rx, ry, turn, 0, TAU);
  },
});
const stroke = (w: number, ...points: Dot[]): Shape => ({ inks: 'line', w, trace: (c) => traceSmooth(c, points, false) });
/** A limb as one closed outline */
function tube(inks: Inks, points: readonly Dot[], widths: readonly number[], tone?: Shape['tone']): Shape {
  const spots = sampleLimb(points, widths, 5);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  const side = (s: 1 | -1) => spots.map(([x, y, w], i): Dot => [x + s * Math.sin(heading[i]) * w, y - s * Math.cos(heading[i]) * w]);
  return {
    inks,
    tone,
    trace: (c) => {
      const [left, right] = [side(1), side(-1).reverse()];
      left.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
      const [x1, y1, w1] = spots[last];
      c.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (const [x, y] of right) c.lineTo(x, y);
      const [x0, y0, w0] = spots[0];
      c.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      c.closePath();
    },
  };
}
const spot = (inks: Inks, x: number, y: number, r: number): Shape => ({ ...oval(inks, x, y, r), bare: true });

// ── Parts of monsters ─────────

/** Round outline with tufts of fur */
const furry = (x: number, y: number, rx: number, ry: number, tufts: number, long = 0.12): Dot[] => Array.from({ length: tufts * 2 }, (_, i): Dot => {
  const a = (i / (tufts * 2)) * TAU - Math.PI / 2;
  const r = i % 2 ? 1 - long * 0.4 : 1 + long;
  return [x + Math.cos(a + (i % 2 ? 0 : 0.07)) * rx * r, y + Math.sin(a + (i % 2 ? 0 : 0.07)) * ry * r];
});
const eye = (x: number, y: number, r: number, [gx, gy]: Dot = [0, 0], ry = r): Shape[] => [
  oval('paper', x, y, r, ry),
  { inks: 'black', inner: true, trace: (c) => {
    const [px, py] = [x + gx * r * 0.45, y + gy * ry * 0.45];
    c.moveTo(px + r * 0.48, py);
    c.ellipse(px, py, r * 0.48, r * 0.54, 0, 0, TAU);
    // Runs the other way round, so that the light spot stays free
    c.moveTo(px + r * 0.37, py - r * 0.2);
    c.arc(px + r * 0.16, py - r * 0.2, r * 0.21, 0, TAU, true);
  } },
];
/** A wide open mouth with teeth like pegs */
const grin = (x: number, y: number, w: number, h: number, teeth = 4): Shape[] => [
  { inks: 'black', trace: (c) => {
    c.moveTo(x - w, y);
    c.quadraticCurveTo(x, y + h * 0.3, x + w, y);
    c.bezierCurveTo(x + w * 0.8, y + h * 1.4, x - w * 0.8, y + h * 1.4, x - w, y);
  } },
  { inks: 'b', trace: (c) => {
    c.moveTo(x + w * 0.5, y + h * 0.8);
    c.ellipse(x, y + h * 0.8, w * 0.5, h * 0.2, 0, 0, TAU);
  } },
  ...Array.from({ length: teeth }, (_, i): Shape => {
    const t = (i + 0.5) / teeth;
    const cx = x + (t * 2 - 1) * w * 0.8;
    const top = y + h * 0.27 * (1 - (t * 2 - 1) ** 2) * 0.55 + 0.004;
    const tw = (w * 0.62) / teeth;
    return { ...edgy('paper', [[cx - tw, top], [cx + tw, top], [cx + tw * 0.7, top + h * 0.28], [cx - tw * 0.7, top + h * 0.28]]), tiny: true };
  }),
];
/** Arm with three fingers; the hand opens in the direction of `turn` */
function arm(inks: Inks, points: readonly Dot[], w: number, turn: number, spread = 0.5): Shape[] {
  const [hx, hy] = points[points.length - 1];
  return [
    ...[-1, 0, 1].map((k) => ({ ...tube(inks, [[hx, hy], polar(w * 2.3, turn + k * spread, hx, hy)], [w * 0.55, w * 0.42]), tiny: true })),
    tube(inks, points, points.map((_, i) => w * mix(1.15, 0.92, i / (points.length - 1))), [0.4, 0.8, 0.5]),
  ];
}
const foot = (inks: Inks, x: number, r = 0.09): Shape[] => [
  { inks, tone: [0, 1, 0.5], trace: (c) => {
    c.moveTo(x - r, 0);
    c.bezierCurveTo(x - r * 1.15, -r * 1.25, x + r * 1.15, -r * 1.25, x + r, 0);
    c.closePath();
  } },
  ...[-0.3, 0.3].map((k) => stroke(0.012, [x + k * r, -r * 0.4], [x + k * r, -r * 0.08])),
];
const horn = (x: number, y: number, long: number, lean: number, inks: Inks = 'b'): Shape[] => [
  smooth(inks, [[x - 0.045, y + 0.02], [x - 0.03 + lean * 0.4, y - long * 0.6], [x + lean, y - long], [x + 0.03 + lean * 0.5, y - long * 0.5], [x + 0.045, y + 0.02]]),
  stroke(0.01, [x - 0.03 + lean * 0.2, y - long * 0.3], [x + 0.034 + lean * 0.2, y - long * 0.24]),
];
const heart = (inks: Inks, x: number, y: number, r: number): Shape => ({ inks, trace: (c) => {
  c.moveTo(x, y + r * 0.9);
  c.bezierCurveTo(x - r * 1.5, y - r * 0.1, x - r * 0.8, y - r * 1.2, x, y - r * 0.45);
  c.bezierCurveTo(x + r * 0.8, y - r * 1.2, x + r * 1.5, y - r * 0.1, x, y + r * 0.9);
} });

// ── The monsters. Each stands on y = 0, is about 0.85 high and has its own trouble with the printer. ─────────

interface Joke {
  sheet: Sheet;
  /** Half the width it needs */
  half: number;
  /** Its colours lie here instead of just a little beside the lines */
  far?: Dot;
  /** A second outline */
  twice?: boolean;
}
const SHADE = [0.55, 0.85, 0.75] as const;
const JOKES: readonly Joke[] = [
  { // The mouth stands beside the face
    half: 0.52,
    sheet: [
      ...foot('b', -0.24), ...foot('b', 0.02),
      ...arm('a', [[-0.34, -0.36], [-0.45, -0.24], [-0.42, -0.12]], 0.042, 1.7),
      smooth('a', furry(-0.11, -0.4, 0.29, 0.34, 15), SHADE),
      ...horn(-0.25, -0.7, 0.16, -0.05), ...horn(0.03, -0.7, 0.16, 0.05),
      ...eye(-0.19, -0.52, 0.09, [0.95, 0.15]), ...eye(0.01, -0.52, 0.075, [0.95, 0.2]),
      stroke(0.022, [-0.28, -0.66], [-0.18, -0.68], [-0.12, -0.64]), stroke(0.022, [-0.05, -0.64], [0.02, -0.69], [0.08, -0.65]),
      ...arm('a', [[0.02, -0.28], [0.1, -0.2], [0.21, -0.22]], 0.042, -0.3, 0.42),
      ...grin(0.37, -0.42, 0.13, 0.15),
    ],
  },
  { // Looks for its red
    half: 0.6,
    far: [-0.42, 0.02],
    sheet: [
      ...foot('a', 0.13), ...foot('a', 0.36),
      smooth('a', [[0.24, -0.82], [0.38, -0.72], [0.45, -0.48], [0.5, -0.2], [0.42, -0.06], [0.24, -0.04], [0.06, -0.06], [0, -0.2], [0.04, -0.48], [0.1, -0.72]]),
      ...[-0.16, 0, 0.16].map((k) => smooth('a', [[0.21 + k, -0.76 + Math.abs(k) * 0.5], [0.24 + k * 1.3, -0.92 + Math.abs(k) * 0.4], [0.28 + k, -0.76 + Math.abs(k) * 0.5]])),
      ...eye(0.16, -0.56, 0.075, [-0.9, 0.5]), ...eye(0.33, -0.56, 0.075, [-0.9, 0.5]),
      stroke(0.02, [0.17, -0.38], [0.24, -0.41], [0.31, -0.37]),
      ...[0.18, 0.3].map((x) => stroke(0.013, [x, -0.2], [x + 0.03, -0.17], [x + 0.06, -0.2])),
      ...arm('a', [[0.42, -0.4], [0.52, -0.3], [0.46, -0.18]], 0.04, 2.4),
      // The hand over the eyes
      ...arm('a', [[0.06, -0.42], [-0.06, -0.52], [0.05, -0.67]], 0.04, 0.1, 0.24),
    ],
  },
  { // Enjoys two outlines
    half: 0.46,
    twice: true,
    sheet: [
      ...foot('a', -0.14, 0.1), ...foot('a', 0.14, 0.1),
      ...arm('a', [[-0.2, -0.36], [-0.34, -0.42], [-0.4, -0.58]], 0.045, -1.8), ...arm('a', [[0.2, -0.36], [0.34, -0.42], [0.4, -0.58]], 0.045, -1.3),
      smooth('a', [[0, -0.84], [0.2, -0.78], [0.27, -0.56], [0.24, -0.3], [0.28, -0.1], [0.14, -0.04], [-0.14, -0.04], [-0.28, -0.1], [-0.24, -0.3], [-0.27, -0.56], [-0.2, -0.78]], SHADE),
      smooth('b', [[0, -0.34], [0.15, -0.26], [0.16, -0.12], [0, -0.07], [-0.16, -0.12], [-0.15, -0.26]]),
      ...[-0.05, 0, 0.05].map((x) => tube('a', [[x, -0.82], [x * 1.5, -0.89], [x * 2.6, -0.95]], [0.014, 0.012, 0.022])),
      ...eye(0, -0.62, 0.15, [0.2, -0.3]),
      ...grin(0, -0.43, 0.13, 0.12, 5),
    ],
  },
  { // Eats dots from its own cheek
    half: 0.5,
    sheet: [
      ...foot('b', -0.18, 0.11), ...foot('b', 0.12, 0.11),
      smooth('a', [[-0.05, -0.76], [0.2, -0.7], [0.37, -0.5], [0.38, -0.26], [0.24, -0.06], [-0.05, -0.03], [-0.32, -0.07], [-0.42, -0.26], [-0.38, -0.52], [-0.24, -0.7]]),
      ...horn(-0.2, -0.69, 0.13, -0.09), ...horn(0.1, -0.71, 0.13, 0.06),
      ...eye(-0.17, -0.55, 0.075, [0.8, 0.5]), ...eye(0.02, -0.56, 0.075, [0.6, 0.6]),
      // The cheek has lost some already
      ...Array.from({ length: 19 }, (_, i): Dot => [0.1 + (i % 5) * 0.062 + (Math.floor(i / 5) % 2) * 0.031, -0.47 + Math.floor(i / 5) * 0.056]).filter(([x, y], i) => Math.hypot(x - 0.23, y + 0.38) < 0.145 && i % 7 !== 3).map(([x, y]) => spot('b', x, y, 0.024)),
      { inks: 'black', trace: (c) => {
        c.moveTo(-0.2, -0.36);
        c.quadraticCurveTo(-0.08, -0.42, 0.05, -0.36);
        c.quadraticCurveTo(0.03, -0.2, -0.08, -0.19);
        c.quadraticCurveTo(-0.19, -0.2, -0.2, -0.36);
      } },
      oval('b', -0.09, -0.25, 0.05, 0.03),
      ...[-0.13, -0.03].map((x) => edgy('paper', [[x - 0.024, -0.385], [x + 0.024, -0.387], [x, -0.33]])),
      spot('b', -0.05, -0.3, 0.026),
      ...arm('a', [[0.3, -0.24], [0.42, -0.14], [0.46, -0.32], [0.38, -0.42]], 0.038, -2.6, 0.5),
      spot('b', 0.3, -0.44, 0.026),
      ...arm('a', [[-0.36, -0.28], [-0.3, -0.16], [-0.16, -0.14]], 0.038, 0.2, 0.4),
      spot('b', 0.44, -0.62, 0.022), spot('b', 0.37, -0.74, 0.017),
    ],
  },
  { // The printer's mouse runs with a pot
    half: 0.72,
    sheet: [
      // What it has spilled
      smooth('b', [[-0.68, -0.05], [-0.5, -0.075], [-0.3, -0.03], [-0.1, -0.05], [-0.06, 0], [-0.3, 0.01], [-0.55, 0.01], [-0.7, 0]]),
      ...[[-0.54, -0.2, 0.03], [-0.42, -0.31, 0.022], [-0.36, -0.16, 0.034]].map(([x, y, r]) => spot('b', x, y, r)),
      tube('ab', [[0, -0.2], [-0.16, -0.14], [-0.22, -0.32], [-0.36, -0.42]], [0.016, 0.014, 0.012, 0.006]),
      tube('a', [[0.06, -0.18], [-0.05, -0.1], [-0.17, -0.12]], [0.05, 0.034, 0.024]), smooth('paper', [[-0.14, -0.16], [-0.23, -0.17], [-0.25, -0.07], [-0.19, -0.06], [-0.14, -0.1]]),
      tube('a', [[0.14, -0.16], [0.25, -0.13], [0.27, -0.05]], [0.05, 0.034, 0.024]), smooth('paper', [[0.24, -0.06], [0.3, -0.06], [0.38, -0.02], [0.36, 0], [0.23, 0]]),
      smooth('a', [[0.02, -0.14], [0.02, -0.32], [0.12, -0.44], [0.22, -0.4], [0.24, -0.24], [0.18, -0.13]], SHADE),
      // An apron
      smooth('paper', [[0.14, -0.38], [0.22, -0.38], [0.26, -0.2], [0.2, -0.12], [0.12, -0.16]]),
      oval('a', 0.07, -0.69, 0.09, 0.1, 0, SHADE), oval('b', 0.07, -0.69, 0.05, 0.06),
      smooth('a', [[0.05, -0.56], [0.14, -0.66], [0.27, -0.63], [0.43, -0.5], [0.42, -0.45], [0.28, -0.41], [0.12, -0.42]], SHADE),
      oval('a', 0.21, -0.7, 0.08, 0.095, 0.1), oval('b', 0.21, -0.7, 0.045, 0.055, 0.1),
      oval('black', 0.43, -0.48, 0.03, 0.026),
      ...eye(0.27, -0.55, 0.034, [0.8, 0]),
      ...[-0.02, 0.02].map((k) => stroke(0.008, [0.37, -0.46 + k], [0.3, -0.43 + k * 2.4])),
      stroke(0.014, [0.3, -0.43], [0.35, -0.42], [0.38, -0.44]),
      // The pot
      tube('a', [[0.16, -0.34], [0.28, -0.3], [0.4, -0.3]], [0.034, 0.028, 0.026]),
      edgy('paper', [[0.4, -0.36], [0.62, -0.42], [0.62, -0.21], [0.44, -0.16]], [0.2, 0.9, 0.7]),
      oval('b', 0.51, -0.39, 0.11, 0.03, -0.27),
      smooth('b', [[0.44, -0.37], [0.48, -0.37], [0.5, -0.27], [0.47, -0.25], [0.45, -0.3]]),
      ...[[0.36, -0.42, 0.024], [0.62, -0.52, 0.02]].map(([x, y, r]) => spot('b', x, y, r)),
    ],
  },
  { // Sleeps under a blanket of its own colour
    half: 0.62,
    sheet: [
      ...arm('a', [[-0.36, -0.2], [-0.5, -0.16], [-0.54, -0.07]], 0.04, 1.8),
      smooth('a', [[-0.32, -0.5], [-0.12, -0.52], [0.06, -0.38], [0.08, -0.12], [-0.06, -0.01], [-0.36, -0.01], [-0.5, -0.12], [-0.5, -0.36]], SHADE),
      ...[-0.42, -0.14].map((x) => smooth('a', [[x - 0.07, -0.44], [x - 0.09, -0.6], [x + 0.03, -0.62], [x + 0.08, -0.5]])),
      ...[-0.36, -0.14].flatMap((x) => [stroke(0.02, [x - 0.06, -0.3], [x, -0.26], [x + 0.06, -0.3])]),
      stroke(0.018, [-0.32, -0.16], [-0.25, -0.13], [-0.18, -0.16]),
      edgy('paper', [[-0.3, -0.152], [-0.26, -0.137], [-0.285, -0.1]]),
      ...foot('b', 0.56, 0.08),
      smooth('ab', [[0.02, -0.5], [0.24, -0.46], [0.46, -0.3], [0.6, -0.12], [0.56, -0.02], [0.3, 0], [0.02, 0], [-0.07, -0.1], [-0.01, -0.26], [-0.06, -0.4]], SHADE),
      ...[[0.14, -0.34], [0.3, -0.24], [0.14, -0.14], [0.42, -0.12], [0.27, -0.08]].map(([x, y]) => spot('paper', x, y, 0.036)),
      // Bubbles from the nose
      oval('paper', -0.02, -0.62, 0.03), oval('paper', 0.05, -0.74, 0.045), oval('paper', 0.17, -0.84, 0.06),
    ],
  },
  { // As long as the page is high
    half: 0.42,
    sheet: [
      tube('a', [[0.3, -0.05], [0.12, -0.06], [-0.1, -0.06], [-0.28, -0.12], [-0.24, -0.27], [0, -0.27], [0.2, -0.33], [0.18, -0.48], [0.02, -0.52], [-0.04, -0.62]], [0.02, 0.05, 0.075, 0.08, 0.08, 0.08, 0.08, 0.08, 0.08, 0.085], SHADE),
      ...[[-0.14, -0.27], [0.04, -0.28], [0.2, -0.4]].map(([x, y]) => spot('b', x, y, 0.036)),
      ...[[-0.24, -0.1], [-0.08, -0.06]].map(([x, y]) => spot('b', x, y, 0.03)),
      // A scarf that has slipped
      smooth('b', [[0.06, -0.55], [0.14, -0.46], [0.2, -0.3], [0.1, -0.29], [0.04, -0.44]], [0, 1, 0.7]),
      smooth('a', [[-0.04, -0.86], [0.1, -0.84], [0.2, -0.72], [0.14, -0.6], [-0.04, -0.56], [-0.22, -0.6], [-0.28, -0.7], [-0.18, -0.83]], SHADE),
      smooth('b', [[-0.14, -0.6], [0.0, -0.56], [0.13, -0.6], [0.12, -0.51], [0, -0.48], [-0.12, -0.51]]),
      ...eye(-0.15, -0.77, 0.06, [-0.3, 0.6]), ...eye(-0.02, -0.8, 0.065, [0, 0.7]), ...eye(0.11, -0.76, 0.055, [0.4, 0.6]),
      stroke(0.018, [-0.16, -0.66], [-0.04, -0.63], [0.1, -0.66]),
      tube('b', [[-0.06, -0.635], [-0.1, -0.56], [-0.2, -0.54]], [0.016, 0.014, 0.012]),
    ],
  },
  { // Two heads, two colours, one heart
    half: 0.5,
    sheet: [
      ...foot('a', -0.14, 0.1), ...foot('b', 0.14, 0.1),
      ...arm('a', [[-0.24, -0.26], [-0.38, -0.22], [-0.42, -0.36]], 0.04, -1.6), ...arm('b', [[0.24, -0.26], [0.38, -0.22], [0.42, -0.36]], 0.04, -1.5),
      tube('a', [[-0.1, -0.24], [-0.16, -0.38], [-0.2, -0.5]], [0.1, 0.07, 0.065]), tube('b', [[0.1, -0.24], [0.16, -0.38], [0.2, -0.5]], [0.1, 0.07, 0.065]),
      smooth('ab', [[0, -0.36], [0.2, -0.34], [0.28, -0.18], [0.2, -0.05], [0, -0.03], [-0.2, -0.05], [-0.28, -0.18], [-0.2, -0.34]], SHADE),
      heart('paper', 0, -0.2, 0.075),
      ...horn(-0.32, -0.73, 0.13, -0.06, 'paper'),
      smooth('a', furry(-0.22, -0.61, 0.17, 0.15, 11, 0.13), SHADE),
      ...eye(-0.27, -0.65, 0.045, [0.9, 0]), ...eye(-0.15, -0.65, 0.05, [0.9, 0]),
      ...grin(-0.2, -0.57, 0.08, 0.075, 3),
      ...horn(0.32, -0.73, 0.13, 0.06, 'paper'),
      smooth('b', furry(0.22, -0.61, 0.17, 0.15, 11, 0.13), SHADE),
      ...eye(0.15, -0.65, 0.05, [-0.9, 0]), ...eye(0.27, -0.65, 0.045, [-0.9, 0]),
      stroke(0.018, [0.14, -0.55], [0.2, -0.52], [0.26, -0.55]),
    ],
  },
  { // Flies, although it was printed a little too heavy
    half: 0.6,
    sheet: [
      ...[-1, 1].map((s) => smooth('b', [[s * 0.14, -0.5], [s * 0.3, -0.76], [s * 0.56, -0.74], [s * 0.6, -0.5], [s * 0.46, -0.48], [s * 0.42, -0.34], [s * 0.3, -0.4], [s * 0.2, -0.3]], [0, 1, 0.7])),
      ...[-1, 1].flatMap((s) => [stroke(0.011, [s * 0.2, -0.46], [s * 0.36, -0.6], [s * 0.5, -0.64]), stroke(0.011, [s * 0.2, -0.42], [s * 0.34, -0.48], [s * 0.44, -0.47])]),
      ...[-0.08, 0.1].map((x) => tube('a', [[x, -0.2], [x + 0.02, -0.13], [x - 0.02, -0.08]], [0.04, 0.034, 0.04])),
      smooth('a', furry(0, -0.42, 0.23, 0.25, 13, 0.11), SHADE),
      ...[-1, 1].map((s) => edgy('a', [[s * 0.07, -0.64], [s * 0.2, -0.82], [s * 0.2, -0.56]])),
      ...eye(-0.09, -0.49, 0.08, [0.2, 0.75]), ...eye(0.09, -0.49, 0.08, [-0.2, 0.75]),
      ...grin(0, -0.36, 0.1, 0.09, 2),
      ...[[-0.24, 0.13], [0.02, 0.17], [0.26, 0.12]].map(([x, w]): Shape => ({ inks: 'paper', trace: (c) => {
        c.moveTo(x + w, -0.03);
        c.ellipse(x, -0.03, w, 0.026, 0, 0, TAU);
      } })),
    ],
  },
  { // Juggles with everything it was printed from
    half: 0.54,
    sheet: [
      ...Array.from({ length: 5 }, (_, i) => tube('a', [[(i - 2) * 0.07, -0.2], [(i - 2) * 0.13, -0.1], [(i - 2) * 0.16, -0.03], [(i - 2) * 0.2 + 0.05, -0.05]], [0.05, 0.036, 0.028, 0.013], [0, 1, 0.6])),
      tube('a', [[-0.18, -0.34], [-0.36, -0.3], [-0.42, -0.46]], [0.04, 0.032, 0.02]), tube('a', [[0.18, -0.34], [0.36, -0.3], [0.42, -0.46]], [0.04, 0.032, 0.02]),
      smooth('a', [[0, -0.58], [0.18, -0.52], [0.24, -0.36], [0.2, -0.2], [0, -0.16], [-0.2, -0.2], [-0.24, -0.36], [-0.18, -0.52]], SHADE),
      ...eye(-0.08, -0.4, 0.07, [-0.4, -0.9]), ...eye(0.08, -0.4, 0.07, [-0.2, -0.9]),
      oval('black', 0, -0.26, 0.035, 0.03),
      ...([['a', -0.42, -0.54], ['b', -0.28, -0.74], ['ab', 0, -0.83], ['paper', 0.28, -0.74], ['b', 0.42, -0.54]] as const).map(([inks, x, y]) => oval(inks, x, y, 0.07, 0.07, 0, [0.6, 0.8, 0.8])),
      ...[-0.12, 0.13].map((x) => stroke(0.012, [x * 2.8, -0.86], [x * 2.1, -0.92], [x * 1.4, -0.94])),
    ],
  },
  { // Too large for the frame, and its small friend
    half: 0.6,
    sheet: [
      tube('a', [[0.26, -1.2], [0.24, -0.8], [0.2, -0.3]], [0.32, 0.28, 0.22], SHADE),
      ...[[0.1, -0.6], [0.36, -0.72], [0.28, -0.46], [0.12, -0.84]].map(([x, y]) => spot('b', x, y, 0.05)),
      smooth('a', [[0.02, -0.34], [0.36, -0.34], [0.54, -0.18], [0.56, -0.02], [0.3, 0], [-0.12, 0], [-0.2, -0.05], [-0.16, -0.18]], SHADE),
      ...[-0.11, 0.03, 0.18].map((x) => smooth('b', [[x - 0.05, 0], [x - 0.045, -0.08], [x, -0.12], [x + 0.045, -0.08], [x + 0.05, 0]])),
      // It has brought a flower
      ...foot('b', -0.46, 0.045), ...foot('b', -0.36, 0.045),
      tube('ab', [[-0.33, -0.18], [-0.26, -0.2], [-0.24, -0.27]], [0.02, 0.018, 0.016]),
      stroke(0.012, [-0.24, -0.26], [-0.23, -0.36]),
      ...Array.from({ length: 5 }, (_, i) => oval('b', ...polar(0.03, i * 1.257 - 1.57, -0.23, -0.4), 0.02)), oval('paper', -0.23, -0.4, 0.016),
      smooth('ab', furry(-0.41, -0.19, 0.11, 0.15, 9, 0.12), SHADE),
      ...eye(-0.4, -0.23, 0.055, [0.7, -0.8]),
      stroke(0.014, [-0.43, -0.13], [-0.39, -0.11], [-0.35, -0.14]),
    ],
  },
  { // Pushes its colour back where it belongs
    half: 0.62,
    far: [0.36, 0],
    sheet: [
      ...foot('a', -0.4, 0.09), ...foot('a', -0.14, 0.09),
      smooth('a', [[-0.18, -0.8], [-0.04, -0.72], [0, -0.52], [-0.05, -0.28], [-0.06, -0.08], [-0.22, -0.04], [-0.42, -0.06], [-0.46, -0.2], [-0.4, -0.44], [-0.34, -0.7]]),
      ...[0, 1, 2, 3].map((i) => edgy('b', [[-0.34 - i * 0.03, -0.7 + i * 0.15], [-0.46 - i * 0.03, -0.71 + i * 0.15], [-0.38 - i * 0.025, -0.58 + i * 0.15]])),
      ...eye(-0.12, -0.6, 0.075, [0.9, 0.1]),
      stroke(0.024, [-0.22, -0.72], [-0.12, -0.7], [-0.05, -0.66]),
      edgy('paper', [[-0.14, -0.44], [-0.04, -0.45], [-0.045, -0.4], [-0.14, -0.39]]), stroke(0.01, [-0.09, -0.446], [-0.09, -0.394]),
      ...arm('a', [[-0.22, -0.34], [-0.04, -0.3], [0.1, -0.38]], 0.042, -0.2, 0.7),
      ...[[0.04, -0.82], [0.12, -0.74], [0.1, -0.9]].map(([x, y]) => smooth('b', [[x, y - 0.03], [x + 0.016, y], [x, y + 0.014], [x - 0.016, y]])),
    ],
  },
];

// scheme-mode: semantic — bg for the page between the panels, foregrounds are the printing inks
export const misprintMonsterComics: PatternGenerator = {
  name: 'misprint-monster-comics',
  displayName: 'Misprint Monster Comics',
  description:
    'Cheap prints of friendly monsters whose colours have slipped. A mouth stands beside its face, one looks for its red, one enjoys two outlines, one eats dots from its cheek, and the printer mouse runs with a pot.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const monsterSize = getParam(options, paramDefs, 'monsterSize');
    const colourSlip = getParam(options, paramDefs, 'colourSlip');
    const dots = getParam(options, paramDefs, 'dots');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.48, 88);
    const [slideX, slideY, firstJoke, firstHue, jokeStep, wave] = rolls(forkRand(rand), 6);
    const stride = pick([1, 5, 7, 11], jokeStep);
    const cellAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const paper = single ? pale : lerpColor(pale, near(look, 46, 0.9), 0.14);
    const inks = look.brights.map((color) => toned(look, color, single ? 0.62 : Math.max(0.56, Math.min(0.74, Math.log(lightness(color) / lightness(ink)) / Math.log(lightness(pale) / lightness(ink))))));
    const hueAt = (k: number) => inks[wrap(k + Math.floor(firstHue * inks.length), inks.length)];
    const rim = Math.max(0.017, 1.3 / unit);
    const page = night ? bg : lerpColor(bg, pale, 0.3);
    ctx.fillStyle = page;
    ctx.fillRect(-halfX, -halfY, halfX * 2, halfY * 2);

    /** A slanted dot screen; the size of the dots comes from `full`, 0 to 0.7 */
    const screen = (color: string, [x0, y0, x1, y1]: readonly [number, number, number, number], step: number, turn: number, full: (x: number, y: number) => number) => {
      const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
      const far = Math.hypot(x1 - x0, y1 - y0) / 2 + step;
      const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
      ctx.fillStyle = color;
      ctx.beginPath();
      for (let v = -Math.ceil(far / step); v * step <= far; v++) for (let u = -Math.ceil(far / step); u * step <= far; u++) {
        const [x, y] = [cx + (u * cos - v * sin) * step, cy + (u * sin + v * cos) * step];
        if (x < x0 - step || x > x1 + step || y < y0 - step || y > y1 + step) continue;
        const r = Math.min(0.68, full(x, y)) * step;
        if (r < step * 0.1) continue;
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, TAU);
      }
      ctx.fill();
    };
    const step = Math.max(0.022 + dots * 0.03, (3 + dots * 2) / unit);

    const heights = [1.06, 0.92];
    const pair = heights[0] + heights[1];
    const offY = (slideY - 0.5) * 0.5 - 0.5;
    const gutter = 0.034;
    for (let row = Math.floor((-halfY - offY) / pair) * 2 - 1; row <= Math.ceil((halfY - offY) / pair) * 2 + 1; row++) {
      const top = offY + Math.floor(row / 2) * pair + (wrap(row, 2) ? heights[0] : 0);
      const tall = heights[wrap(row, 2)];
      if (top > halfY + 0.1 || top + tall < -halfY - 0.1) continue;
      // The gutters are crooked, but neighbours share them
      const cut = (y: number, r: number, x: number) => y + 0.045 * Math.sin(x * 1.7 + r * 2.1 + wave * 6);
      const widths = [1.02, 1.42, 0.92, 1.24, 1.1];
      const sum = widths.reduce((a, b) => a + b, 0);
      const shift = (slideX + row * 0.37) * sum;
      for (let lap = Math.floor((-halfX - shift) / sum) - 1; lap <= Math.ceil((halfX - shift) / sum); lap++) {
        let left = shift + lap * sum;
        for (let i = 0; i < widths.length; i++) {
          const right = left + widths[i];
          const [xa, xb] = [left, right];
          left = right;
          if (xb < -halfX - 0.07 || xa > halfX + 0.07) continue;
          const col = lap * widths.length + i;
          const own = rolls(cellAt(row, col), 8);
          const slant = (k: number) => 0.055 * (wrap(k * 7 + row * 3, 5) / 2 - 1);
          const corners: Dot[] = ([[xa + slant(col), top, 1, row], [xb + slant(col + 1), top, -1, row], [xb - slant(col + 1), top + tall, -1, row + 1], [xa - slant(col), top + tall, 1, row + 1]] as const).map(([x, y, s, r]): Dot => [x + s * gutter * 0.5, cut(y, r, x) + (r === row ? 0.5 : -0.5) * gutter]);
          const frame = (c: Ctx) => {
            corners.forEach(([x, y], k) => (k ? c.lineTo(x, y) : c.moveTo(x, y)));
            c.closePath();
          };
          const joke = JOKES[wrap(col * stride + row * 5 + Math.floor(firstJoke * JOKES.length), JOKES.length)];
          const [cx, floor] = [(xa + xb) / 2, top + tall - 0.12];
          const size = Math.min((tall - 0.2) / 0.98, (xb - xa - 0.1) / (joke.half * 2)) * monsterSize * 0.98;
          const mirror = own[0] < 0.5;
          const first = hueAt(col + row * 2);
          const second = distinct(first, [hueAt(col + row * 2 + 1 + Math.floor(own[1] * 2)), ...inks, lerpColor(paper, ink, 0.4)], 110);
          const ground = distinct(first, [hueAt(col + row * 2 + 3), ...inks], 90);
          const slip = colourSlip * 0.052;
          const wrong = own[2] * TAU;
          const box = [xa - 0.1, top - 0.1, xb + 0.1, top + tall + 0.1] as const;

          ctx.save();
          ctx.beginPath();
          frame(ctx);
          ctx.fillStyle = paper;
          ctx.fill();
          ctx.save();
          ctx.clip();
          // Behind the monster: one flat ink, a screen or both. It has slipped as well.
          const soft = lerpColor(ground, paper, 0.55);
          const behind = Math.floor(own[3] * 4);
          ctx.save();
          ctx.translate(-Math.cos(wrong) * slip * 0.7, -Math.sin(wrong) * slip * 0.7);
          ctx.fillStyle = soft;
          if (behind === 0) {
            for (let k = 0; k < 11; k++) {
              ctx.beginPath();
              ctx.moveTo(cx, floor - 0.42);
              ctx.lineTo(...polar(2, (k / 11) * TAU + own[4], cx, floor - 0.42));
              ctx.lineTo(...polar(2, ((k + 0.5) / 11) * TAU + own[4], cx, floor - 0.42));
              ctx.fill();
            }
          } else if (behind === 1) {
            ctx.fillRect(xa + 0.03, top + 0.03, xb - xa - 0.06, tall - 0.06);
            screen(lerpColor(ground, paper, 0.05), box, step * 1.25, 0.5, (_, y) => 0.62 * Math.max(0, (y - top) / tall - 0.15));
          } else if (behind === 2) {
            ctx.fillStyle = lerpColor(ground, paper, 0.25);
            ctx.beginPath();
            ctx.arc(cx, floor - 0.42, tall * 0.43, 0, TAU);
            ctx.fill();
            screen(soft, box, step * 1.4, 0.5, () => 0.3);
          } else screen(lerpColor(ground, paper, 0.12), box, step * 1.5, 0.5, (x, y) => 0.66 * Math.max(0, 1 - (y - top) / tall * 0.75 - Math.abs(x - cx) * 0.12));
          ctx.fillStyle = lerpColor(ground, paper, 0.05);
          ctx.fillRect(xa - 0.1, floor - 0.06, xb - xa + 0.2, 0.4);
          ctx.restore();

          // The monster, plate by plate
          const { far, twice } = joke;
          // Lines thinner than a pixel stay away
          const sheet = unit * size < 80 ? joke.sheet.filter(({ w = 1, tiny }) => w > 0.0135 && !(tiny && unit * size < 64)) : joke.sheet;
          const plate = (dx: number, dy: number, draw: () => void) => {
            ctx.save();
            ctx.translate(cx + dx, floor + dy);
            ctx.scale(mirror ? -size : size, size);
            draw();
            ctx.restore();
          };
          const paint = (color: string, which: (inks: Inks) => boolean, toned: (inks: Inks) => boolean) => eachVisible(ctx, sheet, (shape) => which(shape.inks), ({ inks: kind, trace, tone }) => {
            ctx.fillStyle = color;
            ctx.beginPath();
            trace(ctx);
            ctx.fill();
            if (!tone || !toned(kind)) return;
            // The dot screen in the shadow
            const [dx, dy, much] = tone;
            ctx.save();
            ctx.clip();
            screen(lerpColor(first, ink, 0.4), [-0.75, -1.1, 0.75, 0.02], step / size, 0.26, (x, y) => much * (0.1 + (x * dx + (y + 0.42) * dy) * 1.15));
            ctx.restore();
          });
          const [sx, sy] = [Math.cos(wrong) * slip, Math.sin(wrong) * slip];
          // The hole that the other inks were to leave free
          plate(-sx * 0.35, -sy * 0.35, () => {
            ctx.fillStyle = paper;
            for (const shape of sheet) if (shape.inks !== 'line' && !shape.inner && !shape.bare) {
              ctx.beginPath();
              shape.trace(ctx);
              ctx.fill();
            }
          });
          const [ax, ay] = far ? [far[0] * size * (mirror ? -1 : 1) * Math.min(1, 0.55 + colourSlip * 0.6), far[1]] : [sx, sy];
          ctx.globalCompositeOperation = 'multiply';
          plate(ax, ay, () => paint(first, (k) => k === 'a' || k === 'ab', () => true));
          plate(-sy * 1.05, sx * 1.05, () => paint(second, (k) => k === 'b' || k === 'ab', (k) => k === 'b'));
          ctx.globalCompositeOperation = 'source-over';
          const outline = (color: string) => eachVisible(ctx, sheet, (shape) => !shape.bare, ({ inks: kind, trace, w }) => {
            ctx.beginPath();
            trace(ctx);
            ctx.lineWidth = Math.max(w ?? rim, 1.1 / (unit * size)) * (w ? 1.25 : 1.15);
            ctx.strokeStyle = color;
            ctx.stroke();
            if (kind === 'black') {
              ctx.fillStyle = color;
              ctx.fill();
            }
          });
          if (twice) plate(0.03 + slip, -0.02 - slip * 0.3, () => outline(lerpColor(second, ink, 0.25)));
          plate(0, 0, () => outline(ink));
          ctx.restore();

          ctx.beginPath();
          frame(ctx);
          ctx.lineWidth = rim * 1.25;
          ctx.strokeStyle = night ? lerpColor(ink, pale, 0.06) : ink;
          ctx.stroke();
          ctx.restore();
        }
      }
    }
    ctx.restore();
  },
};
