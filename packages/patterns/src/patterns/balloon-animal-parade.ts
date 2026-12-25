import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  hslToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHex,
  rgbToHsl,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'animalSize', label: 'Animal Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'shine', label: 'Shine', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'parade', label: 'Parade (hats, flags, confetti)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const luminance = (color: string) => contrastRatio(color, '#000000');

// ── Colours ─────────────────────────────────────────────────────────────────

/** k black, w white, r red, o orange, y yellow, g green, e deep green, b blue, s sky, p pink, v violet, n brown. */
type Role = 'k' | 'w' | 'r' | 'o' | 'y' | 'g' | 'e' | 'b' | 's' | 'p' | 'v' | 'n';

/** Wished hue, and how deep the colour is when a palette has only tints to offer. */
const ROLES: readonly [Role, number, number][] = [
  ['r', 4, 0.6],
  ['y', 46, 0.18],
  ['g', 140, 0.5],
  ['b', 215, 0.74],
  ['o', 28, 0.36],
  ['p', 335, 0.28],
  ['v', 280, 0.62],
  ['s', 195, 0.22],
  ['e', 150, 0.8],
  ['n', 24, 0.76],
];

function far(a: string, b: string): number {
  const [p, q] = [hexToRgb(a), hexToRgb(b)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

/** Degrees between a colour and a hue; a grey is far from all of them. */
function hueGap(color: string, hue: number): number {
  const { h, s } = rgbToHsl(...hexToRgb(color));
  return s < 15 ? 180 : Math.min(Math.abs(h - hue), 360 - Math.abs(h - hue));
}

/** The same hue at the lightness of a pastel, without going grey. */
function paler(color: string): string {
  const { h, s, l } = rgbToHsl(...hexToRgb(color));
  return rgbToHex(...hslToRgb(h, s, Math.max(l, 74)));
}

function skins(all: readonly string[], light: string, dark: string): Record<Role, string> {
  // A blue black counts as black, not as the palette's blue.
  const chroma = (color: string) => Math.max(...hexToRgb(color)) - Math.min(...hexToRgb(color));
  const strongest = Math.max(...all.map(chroma));
  const vivid = all.filter((color) => chroma(color) >= Math.max(28, strongest * 0.3));
  const pool = vivid.length > 0 ? vivid : all;
  const colors: Partial<Record<Role, string>> = { k: lerpColor(dark, light, 0.05), w: lerpColor(light, dark, 0.03) };
  let unused = pool;
  for (const [role, hue, depth] of ROLES) {
    const [any, own] = [nearestHue(pool, hue), nearestHue(unused, hue)];
    const near = hueGap(own, hue) < 45 ? own : any;
    const others = unused.filter((color) => color !== near);
    unused = others.length > 0 ? others : pool;
    let color = lerpColor(near, lerpColor(light, dark, depth), hueGap(near, hue) < 45 ? 0 : 0.65);
    // Orange may be mixed from red and yellow.
    if (role === 'o' && hueGap(own, hue) >= 45 && colors.r && colors.y) color = lerpColor(colors.r, colors.y, 0.5);
    if (role === 'n' || role === 'e') color = lerpColor(color, dark, 0.45);
    if (role === 's' || role === 'p') color = paler(color);
    const taken = Object.values(colors);
    for (let i = 0; i < 4 && taken.some((other) => far(other, color) < 42); i++) {
      color = lerpColor(color, depth < 0.5 ? light : dark, 0.22);
    }
    colors[role] = color;
  }
  return colors as Record<Role, string>;
}

// ── Balloons ────────────────────────────────────────────────────────────────

/** An inflated piece between two twists. `c` picks one of the animal's colours. */
interface Tube {
  line: readonly Dot[];
  w: number;
  c: number;
  /** Behind the rest, so a little darker. */
  far: boolean;
}

/** Straight or bent piece; `bend` moves the middle sideways by a share of the length. */
function s(x0: number, y0: number, x1: number, y1: number, w: number, c = 0, bend = 0, far = false): Tube {
  const long = Math.hypot(x1 - x0, y1 - y0);
  if (long < w) {
    const more = (w / long - 1) / 2;
    return s(x0 - (x1 - x0) * more, y0 - (y1 - y0) * more, x1 + (x1 - x0) * more, y1 + (y1 - y0) * more, w * 0.999, c, bend, far);
  }
  const [mx, my] = [(x0 + x1) / 2 - (y1 - y0) * bend * 2, (y0 + y1) / 2 + (x1 - x0) * bend * 2];
  const line = Array.from({ length: 17 }, (_, i): Dot => {
    const t = i / 16;
    return [(1 - t) ** 2 * x0 + 2 * t * (1 - t) * mx + t * t * x1, (1 - t) ** 2 * y0 + 2 * t * (1 - t) * my + t * t * y1];
  });
  return { line, w, c, far };
}
const behind = (tube: Tube): Tube => ({ ...tube, far: true });
/** Smooth line through some points. */
function curve(points: readonly Dot[], w: number, c = 0): Tube {
  const line: Dot[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [p0, p1, p2, p3] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
    for (let k = 0; k < 8; k++) {
      const t = k / 8;
      const at = (n: 0 | 1) => 0.5 * (2 * p1[n] + (p2[n] - p0[n]) * t + (2 * p0[n] - 5 * p1[n] + 4 * p2[n] - p3[n]) * t * t + (3 * p1[n] - p0[n] - 3 * p2[n] + p3[n]) * t ** 3);
      line.push([at(0), at(1)]);
    }
  }
  line.push(points[points.length - 1]);
  return { line, w, c, far: false };
}
/** A loop whose two ends meet in one twist at the angle `from`. */
function ring(cx: number, cy: number, rx: number, ry: number, w: number, c = 0, from = Math.PI / 2): Tube {
  const line = Array.from({ length: 41 }, (_, i): Dot => [cx + Math.cos(from + (i / 40) * TAU) * rx, cy + Math.sin(from + (i / 40) * TAU) * ry]);
  return { line, w, c, far: false };
}
function spiral(cx: number, cy: number, r0: number, r1: number, turns: number, w: number, c: number, from: number): Tube {
  const line = Array.from({ length: 73 }, (_, i): Dot => {
    const [t, angle] = [i / 72, from + (i / 72) * turns * TAU];
    const r = mix(r0, r1, t ** 0.85);
    return [cx + Math.cos(angle) * r, cy + Math.sin(angle) * r];
  });
  return { line, w, c, far: false };
}
const round = (x: number, y: number, size: number, c = 0): Tube => s(x - size / 2, y, x + size / 2, y, size, c);
/** Pieces that fan out from one twist. */
const fan = (x: number, y: number, long: number, angles: readonly number[], w: number, c: number, bend = 0): Tube[] =>
  angles.map((angle) => s(x, y, x + Math.cos(angle) * long, y + Math.sin(angle) * long, w, c, bend));

type Mark = readonly ['eye' | 'smile' | 'dot' | 'tooth' | 'nose', number, number, number, number?];

interface Animal {
  tubes: readonly Tube[];
  marks: readonly Mark[];
  /** Top of the head and its slant. */
  hat?: readonly [number, number, number];
  /** The tied end of the balloon and where it points. */
  tail?: readonly [number, number, number];
  /** Floats on a string tied here. */
  string?: Dot;
  colors: readonly string[];
  /** May lose some air. */
  tires?: boolean;
}

const legs = (list: readonly (readonly [number, number, number, number])[], w: number, c = 0): Tube[] => list.map(([x0, y0, x1, isFar]) => s(x0, y0, x1, 0, w, c, 0, isFar > 0));

const ANIMALS: readonly Animal[] = [
  // Dog
  {
    tubes: [
      ...legs([[-0.31, -0.42, -0.4, 1], [0.15, -0.42, 0.06, 1]], 0.14),
      behind(s(0.24, -0.72, 0.31, -0.98, 0.11)),
      s(-0.31, -0.42, -0.46, -0.72, 0.09, 0, 0.12),
      s(-0.31, -0.42, 0.15, -0.42, 0.18),
      ...legs([[-0.31, -0.42, -0.23, 0], [0.15, -0.42, 0.24, 0]], 0.14),
      s(0.15, -0.42, 0.24, -0.7, 0.14),
      s(0.24, -0.72, 0.52, -0.68, 0.16),
      s(0.24, -0.72, 0.12, -0.97, 0.12),
    ],
    marks: [['eye', 0.345, -0.735, 0.042]],
    hat: [0.27, -0.8, 0.14],
    tail: [0.53, -0.68, 0],
    tires: true,
    colors: ['rk', 'bk', 'yk', 'vk'],
  },
  // Giraffe
  {
    tubes: [
      ...legs([[-0.27, -0.54, -0.35, 1], [0.13, -0.54, 0.05, 1]], 0.1),
      s(-0.27, -0.54, -0.4, -0.3, 0.05, 1, -0.1),
      s(-0.27, -0.54, 0.13, -0.56, 0.18),
      ...legs([[-0.27, -0.54, -0.21, 0], [0.13, -0.56, 0.2, 0]], 0.1),
      s(0.13, -0.56, 0.22, -0.86, 0.13),
      s(0.22, -0.86, 0.28, -1.14, 0.12),
      s(0.28, -1.16, 0.25, -1.33, 0.045, 1),
      s(0.28, -1.16, 0.34, -1.33, 0.045, 1),
      s(0.28, -1.16, 0.13, -1.22, 0.075),
      s(0.28, -1.16, 0.52, -1.08, 0.13),
    ],
    marks: [['eye', 0.36, -1.165, 0.036], ['dot', -0.17, -0.57, 0.034], ['dot', -0.05, -0.51, 0.028], ['dot', 0.05, -0.59, 0.03], ['dot', 0.16, -0.7, 0.026], ['dot', 0.2, -0.79, 0.02], ['dot', 0.24, -0.95, 0.024], ['dot', 0.26, -1.05, 0.018]],
    tail: [0.53, -1.075, 0.3],
    tires: true,
    colors: ['yn', 'on', 'yo'],
  },
  // Swan
  {
    tubes: [
      s(-0.4, -0.3, -0.6, -0.46, 0.09, 0, 0.1),
      ring(-0.08, -0.25, 0.34, 0.17, 0.16, 0, 0.3),
      curve([[0.22, -0.2], [0.4, -0.34], [0.34, -0.58], [0.2, -0.78], [0.28, -0.96], [0.44, -0.92]], 0.115),
      s(0.45, -0.92, 0.6, -0.84, 0.075, 1),
      ring(-0.14, -0.33, 0.24, 0.12, 0.12, 0, 0.3),
    ],
    marks: [['eye', 0.36, -0.965, 0.034]],
    hat: [0.31, -1.0, 0],
    colors: ['wo', 'wo', 'po', 'ky'],
  },
  // Snail
  {
    tubes: [
      s(0.46, -0.52, 0.36, -0.8, 0.045, 0),
      s(0.46, -0.52, 0.6, -0.78, 0.045, 0),
      round(0.35, -0.83, 0.085, 1),
      round(0.61, -0.81, 0.085, 1),
      curve([[-0.62, -0.05], [-0.3, -0.075], [0.1, -0.075], [0.36, -0.1], [0.45, -0.3]], 0.15),
      s(0.44, -0.28, 0.47, -0.56, 0.2),
      spiral(-0.08, -0.44, 0.31, 0.03, 2.2, 0.145, 1, 1.4),
    ],
    marks: [['eye', 0.5, -0.46, 0.036], ['smile', 0.5, -0.37, 0.04]],
    colors: ['go', 'pv', 'yb', 'er'],
  },
  // Dragon
  {
    tubes: [
      ...fan(0.02, -0.4, 0.5, [-2.5, -2.1, -1.7], 0.11, 1, 0.06).map(behind),
      ...legs([[-0.36, -0.36, -0.42, 1], [0.12, -0.34, 0.06, 1]], 0.1),
      s(-0.62, -0.24, -0.78, -0.46, 0.09),
      s(-0.78, -0.46, -0.92, -0.54, 0.07, 1),
      s(-0.78, -0.46, -0.72, -0.62, 0.07, 1),
      round(-0.42, -0.44, 0.09, 1),
      round(-0.22, -0.42, 0.09, 1),
      s(-0.62, -0.24, -0.36, -0.36, 0.13),
      s(-0.36, -0.36, -0.12, -0.32, 0.16),
      s(-0.12, -0.32, 0.18, -0.36, 0.17),
      ...legs([[-0.36, -0.36, -0.28, 0], [0.12, -0.34, 0.2, 0]], 0.1),
      ...fan(0.02, -0.4, 0.46, [-2.7, -2.25, -1.85], 0.1, 1, 0.06),
      s(0.18, -0.36, 0.3, -0.6, 0.14),
      s(0.3, -0.6, 0.28, -0.84, 0.13),
      s(0.28, -0.88, 0.14, -1.08, 0.06, 1),
      s(0.28, -0.88, 0.26, -1.1, 0.06, 1),
      s(0.3, -0.8, 0.5, -0.7, 0.09),
      s(0.28, -0.88, 0.56, -0.84, 0.17),
      ...fan(0.58, -0.74, 0.22, [-0.35, 0.05, 0.42], 0.07, 2),
    ],
    marks: [['eye', 0.4, -0.9, 0.042], ['tooth', 0.46, -0.77, 0.035], ['tooth', 0.53, -0.77, 0.035], ['dot', -0.24, -0.32, 0.03], ['dot', 0.0, -0.34, 0.03]],
    colors: ['gry', 'ryo', 'vpo', 'eyo'],
  },
  // Bicycle
  {
    tubes: [
      ring(-0.4, -0.28, 0.235, 0.235, 0.09, 0),
      ring(0.4, -0.28, 0.235, 0.235, 0.09, 0),
      ...fan(-0.4, -0.28, 0.2, [0.4, 1.97, 3.54, 5.11], 0.035, 3),
      ...fan(0.4, -0.28, 0.2, [0.4, 1.97, 3.54, 5.11], 0.035, 3),
      s(-0.4, -0.28, -0.02, -0.24, 0.07, 1),
      s(-0.4, -0.28, -0.14, -0.62, 0.07, 1),
      s(-0.02, -0.24, -0.14, -0.62, 0.075, 1),
      s(-0.02, -0.24, 0.28, -0.62, 0.075, 1),
      s(-0.14, -0.62, 0.28, -0.62, 0.075, 1),
      s(0.4, -0.28, 0.28, -0.64, 0.075, 1),
      round(-0.02, -0.24, 0.11, 2),
      s(-0.02, -0.24, 0.08, -0.12, 0.05, 2),
      s(0.28, -0.64, 0.25, -0.8, 0.06, 2),
      curve([[0.25, -0.8], [0.4, -0.86], [0.46, -0.76], [0.36, -0.7]], 0.065, 2),
      s(-0.26, -0.7, 0.02, -0.7, 0.11, 2),
      s(-0.14, -0.62, -0.13, -0.7, 0.05, 1),
      ring(0.52, -0.9, 0.05, 0.05, 0.05, 2),
    ],
    marks: [],
    colors: ['krys', 'bows', 'grys', 'vysw'],
  },
  // Elephant
  {
    tubes: [
      ...legs([[-0.36, -0.42, -0.42, 1], [0.06, -0.42, 0, 1]], 0.16),
      s(-0.44, -0.52, -0.58, -0.28, 0.05, 0, -0.12),
      s(-0.42, -0.5, 0.14, -0.5, 0.32),
      ...legs([[-0.32, -0.38, -0.27, 0], [0.12, -0.38, 0.16, 0]], 0.16),
      curve([[0.42, -0.62], [0.56, -0.5], [0.58, -0.28], [0.7, -0.2], [0.8, -0.32]], 0.11),
      s(0.4, -0.5, 0.56, -0.36, 0.05, 2),
      s(0.1, -0.64, 0.46, -0.68, 0.29),
      ring(0.1, -0.66, 0.13, 0.19, 0.115, 1, 0),
    ],
    marks: [['eye', 0.35, -0.72, 0.042]],
    hat: [0.27, -0.83, 0],
    tires: true,
    colors: ['spw', 'bsw', 'psw', 'vpw'],
  },
  // Flamingo
  {
    tubes: [
      s(0.02, -0.5, 0.2, -0.3, 0.05, 1, 0, true),
      s(0.2, -0.3, 0.02, -0.22, 0.05, 1, 0, true),
      s(-0.02, -0.5, -0.02, 0, 0.055, 1),
      ...fan(-0.22, -0.58, 0.28, [-2.55, -2.9, -3.3], 0.08, 0),
      ring(-0.02, -0.58, 0.22, 0.12, 0.14, 0, 0),
      curve([[0.18, -0.56], [0.32, -0.7], [0.2, -0.9], [0.14, -1.06], [0.26, -1.2], [0.38, -1.12]], 0.085),
      s(0.37, -1.13, 0.44, -0.96, 0.07, 2),
    ],
    marks: [['eye', 0.29, -1.165, 0.03]],
    colors: ['prk', 'rok', 'opk'],
  },
  // Rabbit with a carrot
  {
    tubes: [
      s(-0.28, -0.16, -0.36, -0.18, 0.15, 1),
      behind(s(0.0, -0.8, 0.1, -1.2, 0.1)),
      s(-0.1, -0.08, -0.04, -0.56, 0.32),
      s(-0.06, -0.07, 0.28, -0.07, 0.13),
      s(0.24, -0.2, 0.37, -0.5, 0.1, 2),
      ...fan(0.37, -0.5, 0.16, [-1.5, -1.0], 0.05, 3),
      s(-0.02, -0.42, 0.27, -0.3, 0.09),
      s(-0.02, -0.8, -0.14, -1.18, 0.11),
      s(-0.1, -0.7, 0.2, -0.68, 0.26),
      round(0.21, -0.67, 0.065, 1),
    ],
    marks: [['eye', 0.09, -0.74, 0.04], ['smile', 0.13, -0.62, 0.035], ['tooth', 0.155, -0.6, 0.04]],
    colors: ['wpog', 'spog', 'nwog', 'pwog'],
  },
  // Octopus
  {
    tubes: [
      curve([[-0.06, -0.42], [-0.3, -0.36], [-0.36, -0.14], [-0.56, -0.06], [-0.6, -0.2]], 0.085),
      curve([[0.06, -0.42], [0.3, -0.36], [0.36, -0.14], [0.56, -0.06], [0.6, -0.2]], 0.085),
      curve([[-0.04, -0.42], [-0.18, -0.26], [-0.12, -0.12], [-0.26, -0.05], [-0.34, -0.1]], 0.085),
      curve([[0.04, -0.42], [0.18, -0.26], [0.12, -0.12], [0.26, -0.05], [0.34, -0.1]], 0.085),
      curve([[0, -0.42], [-0.05, -0.24], [0.04, -0.12], [-0.03, -0.04]], 0.085),
      s(0, -0.42, 0, -0.96, 0.44),
    ],
    marks: [['eye', -0.09, -0.68, 0.055], ['eye', 0.09, -0.68, 0.055], ['smile', 0, -0.55, 0.07], ['dot', -0.12, -0.86, 0.03], ['dot', -0.02, -0.9, 0.022], ['dot', 0.13, -0.85, 0.026]],
    hat: [0, -0.95, 0],
    colors: ['vy', 'rw', 'by', 'op'],
  },
  // Caterpillar
  {
    tubes: [
      ...[-0.58, -0.38, 0.2, 0.36].map((x) => s(x, -0.12, x + 0.01, 0, 0.055, 2)),
      s(-0.68, -0.14, -0.48, -0.16, 0.2, 0),
      s(-0.48, -0.16, -0.32, -0.3, 0.21, 1),
      s(-0.32, -0.3, -0.14, -0.42, 0.21, 0),
      s(-0.14, -0.42, 0.06, -0.34, 0.21, 1),
      s(0.06, -0.34, 0.18, -0.18, 0.21, 0),
      s(0.18, -0.16, 0.38, -0.17, 0.21, 1),
      s(0.46, -0.44, 0.36, -0.68, 0.04, 2),
      s(0.5, -0.44, 0.6, -0.68, 0.04, 2),
      round(0.35, -0.7, 0.08, 1),
      round(0.61, -0.7, 0.08, 1),
      s(0.42, -0.18, 0.5, -0.48, 0.28, 0),
    ],
    marks: [['eye', 0.43, -0.37, 0.042], ['eye', 0.55, -0.37, 0.042], ['smile', 0.49, -0.26, 0.05]],
    colors: ['gyr', 'ybr', 'opv', 'sgk'],
  },
  // Crocodile
  {
    tubes: [
      ...legs([[-0.3, -0.18, -0.38, 1], [0.12, -0.18, 0.06, 1]], 0.1),
      ...[-0.5, -0.36, -0.22, -0.08, 0.06].map((x) => round(x, -0.33 + Math.abs(x + 0.2) * 0.16, 0.09, 1)),
      s(-0.58, -0.17, -0.86, -0.26, 0.09, 0, -0.1),
      s(-0.32, -0.21, -0.58, -0.17, 0.15),
      s(-0.32, -0.21, 0.16, -0.21, 0.2),
      ...legs([[-0.28, -0.18, -0.22, 0], [0.12, -0.18, 0.2, 0]], 0.1),
      s(0.16, -0.18, 0.66, -0.15, 0.1),
      s(0.16, -0.26, 0.64, -0.48, 0.12),
      round(0.18, -0.38, 0.12, 2),
    ],
    marks: [['eye', 0.19, -0.385, 0.03], ...[0.3, 0.38, 0.46, 0.54].map((x): Mark => ['tooth', x, -0.27 - (x - 0.3) * 0.42, 0.035]), ...[0.34, 0.43, 0.52, 0.6].map((x): Mark => ['tooth', x, -0.205, -0.035])],
    tail: [0.65, -0.49, -0.5],
    colors: ['gyw', 'eow', 'byw'],
  },
  // Lion
  {
    tubes: [
      ...legs([[-0.36, -0.4, -0.44, 1], [0.06, -0.4, 0, 1]], 0.14),
      curve([[-0.36, -0.44], [-0.54, -0.5], [-0.52, -0.7], [-0.62, -0.8]], 0.055),
      round(-0.63, -0.83, 0.13, 1),
      s(-0.36, -0.42, 0.08, -0.42, 0.2),
      ...legs([[-0.34, -0.4, -0.27, 0], [0.08, -0.4, 0.16, 0]], 0.14),
      ...fan(0.24, -0.7, 0.33, Array.from({ length: 10 }, (_, i) => (i / 10) * TAU + 0.2), 0.14, 1),
      s(0.14, -0.7, 0.34, -0.7, 0.3),
    ],
    marks: [['eye', 0.17, -0.75, 0.04], ['eye', 0.32, -0.75, 0.04], ['nose', 0.245, -0.68, 0.035], ['smile', 0.245, -0.63, 0.055]],
    colors: ['yo', 'on', 'yr'],
  },
  // Monkey on a palm tree
  {
    tubes: [
      s(0.02, 0, 0.05, -0.36, 0.11, 1),
      s(0.05, -0.36, 0.1, -0.7, 0.1, 1),
      s(0.1, -0.7, 0.13, -1.02, 0.09, 1),
      s(0.13, -1.04, -0.34, -0.86, 0.1, 2, 0.17),
      s(0.13, -1.04, 0.58, -0.86, 0.1, 2, -0.17),
      s(0.13, -1.04, -0.22, -1.24, 0.1, 2, 0.12),
      s(0.13, -1.04, 0.46, -1.24, 0.1, 2, -0.12),
      s(0.13, -1.04, 0.13, -1.34, 0.1, 2),
      round(0.05, -0.97, 0.1, 1),
      round(0.2, -0.96, 0.1, 1),
      curve([[-0.1, -0.34], [-0.28, -0.24], [-0.36, -0.38], [-0.26, -0.46]], 0.045),
      s(-0.08, -0.34, -0.06, -0.62, 0.18),
      s(-0.06, -0.56, 0.16, -0.66, 0.06),
      s(-0.06, -0.36, 0.14, -0.3, 0.06),
      round(-0.19, -0.76, 0.1, 3),
      round(0.09, -0.76, 0.1, 3),
      s(-0.1, -0.75, 0, -0.75, 0.22),
    ],
    marks: [['eye', -0.09, -0.78, 0.034], ['eye', 0.01, -0.78, 0.034], ['smile', -0.04, -0.7, 0.045]],
    colors: ['ongo', 'yngo', 'rngp'],
  },
  // Butterfly on a string
  {
    tubes: [
      ring(-0.25, -0.9, 0.19, 0.17, 0.12, 0, 0.5),
      ring(0.25, -0.9, 0.19, 0.17, 0.12, 0, 2.6),
      ring(-0.19, -0.58, 0.14, 0.12, 0.1, 1, -0.6),
      ring(0.19, -0.58, 0.14, 0.12, 0.1, 1, 3.7),
      s(0, -1.0, -0.12, -1.22, 0.035, 2),
      s(0, -1.0, 0.12, -1.22, 0.035, 2),
      s(0, -0.44, 0, -0.76, 0.11, 2),
      s(0, -0.76, 0, -1.04, 0.15, 2),
    ],
    marks: [['eye', -0.035, -0.92, 0.026], ['eye', 0.035, -0.92, 0.026], ['smile', 0, -0.86, 0.03]],
    string: [0, -0.44],
    colors: ['pyk', 'oyb', 'srv', 'vpn'],
  },
  // Flower
  {
    tubes: [
      s(0, 0, 0, -0.5, 0.07, 2),
      s(0, -0.22, -0.28, -0.4, 0.1, 2, -0.1),
      s(0, -0.22, 0.28, -0.36, 0.1, 2, 0.1),
      ...fan(0, -0.78, 0.36, Array.from({ length: 7 }, (_, i) => (i / 7) * TAU - Math.PI / 2), 0.2, 0),
      round(0, -0.78, 0.22, 1),
    ],
    marks: [['eye', -0.045, -0.8, 0.028], ['eye', 0.045, -0.8, 0.028], ['smile', 0, -0.74, 0.04]],
    colors: ['ryg', 'wyg', 'pog', 'vyg'],
  },
  // Parrot in a hoop
  {
    tubes: [
      ring(0, -0.6, 0.38, 0.52, 0.08, 1),
      s(-0.02, -0.4, -0.12, -0.02, 0.07, 2),
      s(-0.02, -0.4, 0, 0.0, 0.07, 3),
      s(-0.02, -0.38, 0.06, -0.74, 0.21),
      s(0.0, -0.68, -0.14, -0.3, 0.12, 2, 0.06),
      s(0.05, -0.8, 0.13, -0.84, 0.22),
      s(0.21, -0.86, 0.27, -0.72, 0.075, 1),
      ...fan(0.04, -0.9, 0.16, [-2.3, -1.85], 0.05, 2),
    ],
    marks: [['eye', 0.12, -0.87, 0.036]],
    colors: ['rybg', 'gyrb', 'byrg'],
  },
  // Dinosaur
  {
    tubes: [
      ...legs([[-0.24, -0.4, -0.31, 1], [0.14, -0.38, 0.08, 1]], 0.13),
      ...[[-0.52, 0.12], [-0.36, 0.16], [-0.18, 0.2], [0, 0.2], [0.17, 0.16]].map(([x, h]) => s(x, -0.4 - h * 0.9, x - 0.03, -0.4 - h * 2.1, 0.11, 1)),
      s(-0.6, -0.36, -0.86, -0.2, 0.08),
      s(-0.34, -0.46, -0.62, -0.36, 0.15),
      s(-0.36, -0.46, 0.2, -0.44, 0.29),
      ...legs([[-0.22, -0.38, -0.16, 0], [0.16, -0.36, 0.22, 0]], 0.13),
      s(0.22, -0.46, 0.42, -0.5, 0.14),
      s(0.42, -0.52, 0.66, -0.46, 0.16),
    ],
    marks: [['eye', 0.51, -0.54, 0.038], ['smile', 0.6, -0.45, 0.035], ['dot', -0.2, -0.42, 0.034], ['dot', -0.04, -0.52, 0.028], ['dot', 0.1, -0.42, 0.03]],
    hat: [0.46, -0.6, 0],
    tires: true,
    colors: ['go', 'sv', 'yr', 'eb'],
  },
];

// ── Drawing ─────────────────────────────────────────────────────────────────

interface Show {
  ctx: Ctx;
  skin: Record<Role, string>;
  light: string;
  dark: string;
  bg: string;
  shade: string;
  night: boolean;
  shine: number;
  /** Screen pixels per unit of an animal. */
  px: number;
}

interface Slice {
  x: number;
  y: number;
  nx: number;
  ny: number;
  r: number;
  t: number;
}
/** Centre, side and half width along a tube, closed round at both twists. */
function slices({ line, w }: Tube): Slice[] {
  const lengths = [0];
  for (let i = 1; i < line.length; i++) lengths.push(lengths[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
  const total = lengths[lengths.length - 1];
  const cap = Math.min(w * 0.55, total / 2);
  const inner = Math.max(line.length, 13);
  const stops = [0, 0.04, 0.14, 0.32, 0.62].map((d) => d * cap);
  const at = [...stops, ...Array.from({ length: inner }, (_, i) => cap + ((total - cap * 2) * i) / (inner - 1)), ...stops.map((d) => total - d).reverse()];
  let k = 0;
  return at.map((d) => {
    while (k < line.length - 2 && lengths[k + 1] < d) k++;
    const [a, b] = [line[k], line[k + 1]];
    const step = lengths[k + 1] - lengths[k] || 1;
    const u = (d - lengths[k]) / step;
    const edge = Math.min(1, Math.min(d, total - d) / cap);
    return { x: mix(a[0], b[0], u), y: mix(a[1], b[1], u), nx: -(b[1] - a[1]) / step, ny: (b[0] - a[0]) / step, r: (w / 2) * (0.16 + 0.84 * Math.sqrt(1 - (1 - edge) ** 2)), t: d / total };
  });
}
const SLICES = new Map<Tube, Slice[]>();
for (const { tubes } of ANIMALS) for (const tube of tubes) SLICES.set(tube, slices(tube));
/** Leftmost and rightmost point of each animal. */
const REACH = ANIMALS.map(({ tubes }): Dot => {
  const ends = tubes.flatMap(({ line, w }) => line.flatMap(([x]) => [x - w / 2, x + w / 2]));
  return [Math.min(...ends), Math.max(...ends)];
});

/** Band along a tube between two offsets across it, given as shares of its half width. */
function band(ctx: Ctx, list: readonly Slice[], side: (slice: Slice) => number, from: number, to: number, t0 = 0, t1 = 1) {
  const part = list.filter(({ t }) => t >= t0 && t <= t1);
  if (part.length < 2) return;
  ctx.moveTo(part[0].x + part[0].nx * part[0].r * side(part[0]) * from, part[0].y + part[0].ny * part[0].r * side(part[0]) * from);
  for (const slice of part) ctx.lineTo(slice.x + slice.nx * slice.r * side(slice) * from, slice.y + slice.ny * slice.r * side(slice) * from);
  for (let i = part.length - 1; i >= 0; i--) {
    const slice = part[i];
    ctx.lineTo(slice.x + slice.nx * slice.r * side(slice) * to, slice.y + slice.ny * slice.r * side(slice) * to);
  }
  ctx.closePath();
}

function drawTube(show: Show, tube: Tube, base: string, slack: number) {
  const { ctx, light, dark, shine, px } = show;
  let list = SLICES.get(tube) ?? slices(tube);
  if (slack > 0) {
    // A tired balloon is thin, sags and gets dents.
    list = list.map((slice, i) => ({ ...slice, y: slice.y * (1 - 0.24 * slack) + Math.abs(slice.x) * 0.1 * slack, r: slice.r * (1 - 0.24 * slack - (i % 4 === 1 ? 0.1 * slack : 0)) }));
  }
  const color = tube.far ? lerpColor(base, dark, 0.16) : base;
  const wide = tube.w * px;
  // The lower right side of the tube lies in its own shade.
  const middle = list[Math.floor(list.length / 2)];
  const flip = middle.nx * 0.45 + middle.ny * 0.9 >= 0 ? 1 : -1;
  const turning = tube.line.length > 17;
  const low = (slice: Slice) => (turning ? Math.max(-1, Math.min(1, (slice.nx * 0.45 + slice.ny * 0.9) * 2.2)) : flip);
  ctx.beginPath();
  band(ctx, list, () => 1, -1, 1);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = lerpColor(color, dark, luminance(color) > 9 ? 0.45 : 0.38);
  ctx.lineWidth = Math.max(0.0085, 0.75 / px);
  const outline = () => {
    ctx.beginPath();
    band(ctx, list, () => 1, -1, 1);
    ctx.stroke();
  };
  if (wide > 2.4) {
    ctx.fillStyle = withAlpha(lerpColor(color, dark, 0.7), 0.3);
    ctx.beginPath();
    band(ctx, list, low, 0.42, 1);
    ctx.fill();
  }
  if (wide > 5) {
    // Thinner, clearer skin next to the twists
    ctx.fillStyle = withAlpha(light, 0.26);
    ctx.beginPath();
    band(ctx, list, () => 1, -0.92, 0.92, 0, 0.14);
    band(ctx, list, () => 1, -0.92, 0.92, 0.86, 1);
    ctx.fill();
  }
  outline();
  if (wide > 2.4 && slack < 0.5) {
    ctx.fillStyle = withAlpha(light, 0.25 + 0.6 * shine);
    ctx.beginPath();
    const long = tube.w > 0.35 ? 0.62 : 0.8;
    band(ctx, list, low, -0.66, -0.66 + 0.1 + 0.2 * shine, 0.34, long);
    if (wide > 9) {
      // A window with its cross, bent by the skin
      const [a, b] = [0.12, 0.28];
      band(ctx, list, low, -0.74, -0.54, a, b);
      band(ctx, list, low, -0.48, -0.26, a, b);
    } else band(ctx, list, low, -0.7, -0.35, 0.12, 0.28);
    ctx.fill();
  }
  if (slack > 0.4 && wide > 5) {
    ctx.strokeStyle = withAlpha(dark, 0.4);
    ctx.lineWidth = Math.max(0.006, 0.6 / px);
    ctx.beginPath();
    for (let i = 6; i < list.length - 6; i += 3) {
      const { x, y, nx, ny, r } = list[i];
      ctx.moveTo(x + nx * r * 0.8, y + ny * r * 0.8);
      ctx.lineTo(x + nx * r * 0.1 + ny * 0.015, y + ny * r * 0.1 - nx * 0.015);
    }
    ctx.stroke();
  }
}

function drawHat(show: Show, x: number, y: number, turn: number, size: number, a: string, b: string) {
  const { ctx, dark, light } = show;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size, size);
  ctx.fillStyle = a;
  ctx.strokeStyle = lerpColor(a, dark, 0.45);
  ctx.lineWidth = 0.035;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(-0.42, 0);
  ctx.quadraticCurveTo(0, 0.18, 0.42, 0);
  ctx.lineTo(0.04, -1.05);
  ctx.lineTo(-0.04, -1.05);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = b;
  ctx.beginPath();
  for (const [dx, dy, r] of [[-0.12, -0.14, 0.1], [0.16, -0.32, 0.085], [-0.04, -0.58, 0.075]]) {
    ctx.moveTo(dx + r, dy);
    ctx.arc(dx, dy, r, 0, TAU);
  }
  ctx.fill();
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * TAU;
    ctx.moveTo(Math.cos(angle) * 0.11 + 0.1, -1.1 + Math.sin(angle) * 0.11);
    ctx.arc(Math.cos(angle) * 0.11, -1.1 + Math.sin(angle) * 0.11, 0.1, 0, TAU);
  }
  ctx.fill();
  ctx.fillStyle = withAlpha(light, 0.35);
  ctx.beginPath();
  ctx.moveTo(-0.3, -0.06);
  ctx.lineTo(-0.16, -0.02);
  ctx.lineTo(-0.02, -0.95);
  ctx.fill();
  ctx.restore();
}

function drawMarks(show: Show, animal: Animal, tones: readonly string[], slack: number) {
  const { ctx, dark, light, px } = show;
  for (const [kind, x, y0, size] of animal.marks) {
    const y = y0 * (1 - 0.24 * slack) + Math.abs(x) * 0.1 * slack;
    if (kind === 'eye') {
      const r = Math.max(size, 1.4 / px);
      ctx.fillStyle = light;
      ctx.beginPath();
      ctx.ellipse(x, y, r * 0.95, r * 1.15, 0, 0, TAU);
      ctx.fill();
      ctx.fillStyle = dark;
      ctx.beginPath();
      if (slack > 0) ctx.ellipse(x, y + r * 0.35, r * 0.8, r * 0.3, 0, 0, TAU);
      else ctx.ellipse(x + r * 0.2, y + r * 0.1, r * 0.62, r * 0.8, 0, 0, TAU);
      ctx.fill();
      if (r * px > 4 && slack === 0) {
        ctx.fillStyle = light;
        ctx.beginPath();
        ctx.arc(x + r * 0.38, y - r * 0.25, r * 0.24, 0, TAU);
        ctx.fill();
      }
    } else if (kind === 'smile') {
      ctx.strokeStyle = contrastingColor(tones[0], [dark, light], 2);
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(size * 0.28, 0.8 / px);
      ctx.beginPath();
      if (slack > 0) ctx.arc(x, y + size, size * 0.8, Math.PI * 1.2, Math.PI * 1.8);
      else ctx.arc(x, y - size * 0.4, size, 0.45, Math.PI - 0.45);
      ctx.stroke();
    } else if (kind === 'tooth') {
      ctx.fillStyle = light;
      ctx.beginPath();
      ctx.moveTo(x - 0.022, y);
      ctx.lineTo(x + 0.022, y);
      ctx.lineTo(x, y + size * 1.3);
      ctx.fill();
    } else {
      ctx.fillStyle = kind === 'nose' ? contrastingColor(tones[0], [dark, light], 2) : withAlpha(contrastingColor(tones[0], [tones[1], dark, light], 1.3), 0.85);
      ctx.beginPath();
      ctx.ellipse(x, y, size, size * (kind === 'nose' ? 0.7 : 0.9), 0.3, 0, TAU);
      ctx.fill();
    }
  }
}

/** The tied nozzle at the end of a balloon. */
function drawNozzle(show: Show, x: number, y: number, turn: number, color: string) {
  const { ctx, dark } = show;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.fillStyle = lerpColor(color, dark, 0.22);
  ctx.beginPath();
  ctx.moveTo(-0.01, -0.014);
  ctx.lineTo(0.05, -0.038);
  ctx.quadraticCurveTo(0.066, 0, 0.05, 0.038);
  ctx.lineTo(-0.01, 0.014);
  ctx.fill();
  ctx.restore();
}

const WEIGHT: readonly Dot[] = Array.from({ length: 10 }, (_, i) => {
  const angle = -Math.PI / 2 + (i / 10) * TAU;
  const r = i % 2 ? 0.045 : 0.1;
  return [Math.cos(angle) * r, Math.sin(angle) * r - 0.07];
});
function drawWeight({ ctx }: Show, x: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const [dx, dy] of WEIGHT) ctx.lineTo(x + dx, dy);
  ctx.fill();
}

function drawAnimal(show: Show, animal: Animal, [left, right]: Dot, hats: number, rand: Rand) {
  const { ctx, skin, bg, dark, light, shade, night } = show;
  const [toneRoll, slackRoll, hatRoll, hatTone] = rolls(rand, 4);
  const key = pick(animal.colors, toneRoll);
  const tones = [...key].map((role) => contrastingColor(bg, [skin[role as Role], lerpColor(skin[role as Role], night ? light : dark, night ? 0.4 : 0.14), light, dark], 1.12));
  const slack = animal.tires && slackRoll < 0.2 ? mix(0.7, 1, slackRoll / 0.2) : 0;
  ctx.fillStyle = withAlpha(shade, 0.26);
  ctx.beginPath();
  ctx.ellipse(animal.string ? 0 : (left + right) / 2, 0.012, animal.string ? 0.16 : (right - left) * 0.47, 0.04, 0, 0, TAU);
  ctx.fill();
  if (animal.string) {
    const [x, y] = animal.string;
    ctx.strokeStyle = contrastingColor(bg, [skin.k, dark, light], 3);
    ctx.lineWidth = Math.max(0.008, 0.7 / show.px);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.bezierCurveTo(x + 0.08, y * 0.7, x - 0.08, y * 0.35, x, -0.06);
    ctx.stroke();
    drawWeight(show, x, tones[1]);
  }
  for (const tube of animal.tubes) drawTube(show, tube, tones[tube.c % tones.length], slack);
  if (slack > 0) {
    // Air that hisses out
    ctx.strokeStyle = contrastingColor(bg, [lerpColor(bg, night ? light : dark, 0.45), light, dark], 1.6);
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.014, 0.8 / show.px);
    ctx.beginPath();
    for (const [dy, long] of [[-0.05, 0.1], [0, 0.15], [0.05, 0.1]]) {
      ctx.moveTo(left - 0.02, -0.52 + dy);
      ctx.lineTo(left - 0.02 - long, -0.55 + dy * 1.8);
    }
    ctx.stroke();
  }
  if (animal.tail && slack === 0) drawNozzle(show, animal.tail[0], animal.tail[1], animal.tail[2], tones[0]);
  drawMarks(show, animal, tones, slack);
  if (animal.hat && hatRoll < hats) {
    const [x, y, turn] = animal.hat;
    const a = pick(['r', 'y', 'b', 'v', 'g'] as Role[], hatTone);
    const cone = contrastingColor(tones[0], [skin[a], skin.y, skin.b, light], 1.25);
    drawHat(show, x, y * (1 - 0.24 * slack) + 0.02, turn - 0.12, 0.26, cone, contrastingColor(cone, [light, skin.y, dark], 1.5));
  }
}

// ── Things of the parade, standing on the origin at the scale of an animal ──

type Prop = { half: number; draw: (show: Show, tones: readonly string[]) => void };
const PROPS: readonly Prop[] = [
  // Hand pump that fills a long balloon
  {
    half: 0.26,
    draw: (show, [a, b, c]) => {
      const { ctx, dark, light } = show;
      ctx.lineJoin = 'round';
      const metal = lerpColor(light, dark, 0.3);
      ctx.fillStyle = metal;
      ctx.fillRect(-0.075, -0.62, 0.03, 0.24);
      ctx.fillStyle = b;
      ctx.beginPath();
      ctx.roundRect(-0.19, -0.67, 0.26, 0.06, 0.03);
      ctx.fill();
      ctx.fillStyle = a;
      ctx.beginPath();
      ctx.roundRect(-0.14, -0.42, 0.16, 0.42, 0.025);
      ctx.fill();
      ctx.fillStyle = withAlpha(light, 0.45);
      ctx.fillRect(-0.115, -0.4, 0.03, 0.38);
      ctx.fillStyle = lerpColor(a, dark, 0.35);
      ctx.fillRect(-0.03, -0.4, 0.045, 0.38);
      ctx.fillStyle = b;
      ctx.fillRect(-0.15, -0.44, 0.18, 0.05);
      ctx.beginPath();
      ctx.roundRect(-0.2, -0.045, 0.3, 0.045, 0.02);
      ctx.fill();
      ctx.strokeStyle = metal;
      ctx.lineWidth = 0.03;
      ctx.beginPath();
      ctx.moveTo(0.02, -0.08);
      ctx.quadraticCurveTo(0.12, -0.08, 0.12, -0.2);
      ctx.stroke();
      drawTube(show, curve([[0.12, -0.2], [0.13, -0.42], [0.09, -0.62], [0.16, -0.82]], 0.09), c, 0);
      drawTube(show, s(0.16, -0.82, 0.2, -0.93, 0.025), c, 0);
    },
  },
  // Three round balloons on strings
  {
    half: 0.3,
    draw: (show, tones) => {
      const { ctx, dark, light, bg, skin, shine } = show;
      const spots: Dot[] = [[-0.17, -0.82], [0.16, -0.88], [0, -1.12]];
      ctx.strokeStyle = contrastingColor(bg, [skin.k, dark, light], 3);
      ctx.lineWidth = Math.max(0.008, 0.7 / show.px);
      ctx.beginPath();
      for (const [x, y] of spots) {
        ctx.moveTo(x, y + 0.15);
        ctx.quadraticCurveTo(x * 0.7, -0.3, 0, -0.05);
      }
      ctx.stroke();
      drawWeight(show, 0, tones[1]);
      spots.forEach(([x, y], i) => {
        const color = tones[i];
        drawNozzle(show, x, y + 0.165, Math.PI / 2, color);
        ctx.fillStyle = color;
        ctx.strokeStyle = lerpColor(color, dark, 0.42);
        ctx.lineWidth = Math.max(0.0085, 0.75 / show.px);
        ctx.beginPath();
        ctx.moveTo(x, y + 0.17);
        ctx.bezierCurveTo(x - 0.11, y + 0.1, x - 0.16, y + 0.02, x - 0.15, y - 0.04);
        ctx.bezierCurveTo(x - 0.13, y - 0.21, x + 0.13, y - 0.21, x + 0.15, y - 0.04);
        ctx.bezierCurveTo(x + 0.16, y + 0.02, x + 0.11, y + 0.1, x, y + 0.17);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = withAlpha(lerpColor(color, dark, 0.7), 0.26);
        ctx.beginPath();
        ctx.moveTo(x, y + 0.17);
        ctx.bezierCurveTo(x + 0.11, y + 0.1, x + 0.16, y + 0.02, x + 0.15, y - 0.04);
        ctx.quadraticCurveTo(x + 0.14, y - 0.12, x + 0.09, y - 0.14);
        ctx.quadraticCurveTo(x + 0.12, y + 0.06, x, y + 0.17);
        ctx.fill();
        ctx.fillStyle = withAlpha(light, 0.25 + 0.6 * shine);
        ctx.beginPath();
        ctx.ellipse(x - 0.07, y - 0.08, 0.026, 0.045, 0.6, 0, TAU);
        ctx.fill();
      });
    },
  },
  // Drum with sticks
  {
    half: 0.26,
    draw: ({ ctx, dark, light, skin }, [a, b]) => {
      ctx.strokeStyle = lerpColor(skin.n, light, 0.3);
      ctx.lineCap = 'round';
      ctx.lineWidth = 0.028;
      ctx.beginPath();
      ctx.moveTo(-0.16, -0.62);
      ctx.lineTo(0.02, -0.38);
      ctx.moveTo(0.2, -0.6);
      ctx.lineTo(0.04, -0.38);
      ctx.stroke();
      ctx.fillStyle = a;
      ctx.fillRect(-0.2, -0.36, 0.4, 0.34);
      ctx.fillStyle = withAlpha(dark, 0.22);
      ctx.fillRect(0.08, -0.36, 0.12, 0.34);
      ctx.strokeStyle = light;
      ctx.lineWidth = 0.018;
      ctx.beginPath();
      for (let i = 0; i <= 8; i++) ctx.lineTo(-0.2 + i * 0.05, i % 2 ? -0.06 : -0.3);
      ctx.stroke();
      ctx.fillStyle = b;
      ctx.beginPath();
      ctx.roundRect(-0.22, -0.06, 0.44, 0.06, 0.02);
      ctx.roundRect(-0.22, -0.37, 0.44, 0.06, 0.02);
      ctx.fill();
      ctx.fillStyle = lerpColor(light, b, 0.12);
      ctx.beginPath();
      ctx.ellipse(0, -0.37, 0.21, 0.05, 0, 0, TAU);
      ctx.fill();
    },
  },
  // Hat and flat balloons
  {
    half: 0.3,
    draw: (show, [a, b, c]) => {
      const { ctx, light, dark } = show;
      ctx.lineCap = 'round';
      ctx.lineWidth = 0.034;
      [a, b, c].forEach((color, i) => {
        ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.moveTo(-0.02 + i * 0.07, -0.02);
        ctx.bezierCurveTo(0.1 + i * 0.05, -0.12 - i * 0.03, 0.18, 0.02, 0.32 - i * 0.04, -0.03 - i * 0.04);
        ctx.stroke();
      });
      drawHat(show, -0.1, -0.02, -0.08, 0.36, c, contrastingColor(c, [light, a, dark], 1.5));
    },
  },
];

const CLEAR = 0.54;
const GROUND = 0.05;

// scheme-mode: semantic — bg for the street, all foreground colours and their tints for the balloons
export const balloonAnimalParade: PatternGenerator = {
  name: 'balloon-animal-parade',
  displayName: 'Balloon Animal Parade',
  description:
    'Animals twisted from long shiny balloons walk in a parade: dogs, giraffes, swans, a snail, a dragon, a lion, an elephant and a bicycle, with clown hats, pumps, flags and confetti. Birthday, circus, balloon art, party.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const animalSize = getParam(options, paramDefs, 'animalSize');
    const shine = getParam(options, paramDefs, 'shine');
    const parade = getParam(options, paramDefs, 'parade');
    const granularity = getParam(options, paramDefs, 'granularity');

    const all = [bg, ...fgColors];
    const light = all.reduce((best, color) => (luminance(color) > luminance(best) ? color : best));
    const deepest = all.reduce((best, color) => (luminance(color) < luminance(best) ? color : best));
    const dark = contrastRatio(light, deepest) < 4 ? lerpColor(deepest, '#000000', 0.68) : deepest;
    const night = contrastRatio(bg, light) > contrastRatio(bg, dark);
    const skin = skins(all, light, dark);
    const shade = lerpColor(dark, '#000000', night ? 0.6 : 0);
    const plain = Math.min(width, height) / granularity;
    // Tiny animals get a little larger, and fewer, so their twists stay readable.
    const unit = plain * Math.max(1, Math.min(1.35, (220 / plain) ** 0.6));
    const places = forkPlaces(rand);
    const [startX, startY, startKind] = rolls(places(0), 3);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const size = 0.33 * animalSize;
    const pitch = CLEAR * mix(1, animalSize, 0.85);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const rows = Math.ceil(halfY / pitch) + 1;
    const flagRoles: Role[] = ['r', 'y', 'b', 'g', 'o', 'v', 'p'];
    for (let row = -rows; row <= rows; row++) {
      const floor = (row + 0.32 + startY * 0.3) * pitch;
      if (floor < -halfY - 0.1 || floor - pitch > halfY) continue;
      const own = places(2, row);
      const [roadTone, bunting, sway] = rolls(own, 3);
      const road = skin[pick(['s', 'y', 'p', 'g', 'o'] as Role[], roadTone)];
      // Street
      ctx.fillStyle = lerpColor(bg, road, night ? 0.34 : 0.42);
      ctx.fillRect(-halfX, floor - 0.022, halfX * 2, GROUND + 0.022);
      ctx.fillStyle = lerpColor(bg, road, night ? 0.5 : 0.62);
      ctx.fillRect(-halfX, floor + GROUND - 0.012, halfX * 2, 0.012);
      // Bunting between posts, higher than the heads
      const top = floor - pitch + GROUND;
      const span = 0.62;
      const count = Math.round(mix(5, 9, parade));
      const string = contrastingColor(bg, [lerpColor(skin.n, dark, 0.3), light], 2);
      for (let i = Math.floor(-halfX / span) - 1; i <= halfX / span + 1; i++) {
        const x0 = (i + sway) * span;
        const sag = 0.055;
        ctx.strokeStyle = string;
        ctx.lineWidth = Math.max(0.0035, 0.7 / unit);
        ctx.beginPath();
        ctx.moveTo(x0, top);
        ctx.quadraticCurveTo(x0 + span / 2, top + sag * 2, x0 + span, top);
        ctx.stroke();
        for (let k = 0; k < count; k++) {
          const t = (k + 0.5) / count;
          const [x, y] = [x0 + t * span, top + sag * 4 * t * (1 - t)];
          const w = 0.024;
          ctx.fillStyle = skin[flagRoles[(((i * count + k + Math.floor(bunting * 7)) % 7) + 7) % 7]];
          ctx.beginPath();
          ctx.moveTo(x - w, y - 0.002);
          ctx.lineTo(x + w, y - 0.002);
          ctx.lineTo(x, y + 0.055);
          ctx.fill();
        }
      }
      // Confetti
      const cell = 0.11;
      for (let i = Math.floor(-halfX / cell) - 1; i <= halfX / cell; i++) {
        for (let k = 0; k < 5; k++) {
          const [keep, x, y, tone, turn, shape] = rolls(places(3, row, i, k), 6);
          if (keep > parade * 0.62) continue;
          ctx.save();
          ctx.translate((i + x) * cell, floor - 0.04 - ((k + y) / 5) * (pitch - 0.14));
          ctx.rotate(turn * TAU);
          ctx.fillStyle = skin[flagRoles[Math.floor(tone * 7)]];
          const r = Math.max(0.0055, 0.8 / unit);
          if (shape < 0.5) ctx.fillRect(-r * 1.3, -r * 0.6, r * 2.6, r * 1.2);
          else if (shape < 0.8 || unit < 200) {
            ctx.beginPath();
            ctx.arc(0, 0, r * 0.85, 0, TAU);
            ctx.fill();
          } else {
            ctx.strokeStyle = ctx.fillStyle;
            ctx.lineWidth = 0.004;
            ctx.beginPath();
            ctx.moveTo(-0.022, 0);
            ctx.bezierCurveTo(-0.012, -0.02, -0.004, 0.02, 0.004, 0);
            ctx.quadraticCurveTo(0.012, -0.016, 0.022, 0);
            ctx.stroke();
          }
          ctx.restore();
        }
      }

      // Animals walk to the right in one row and to the left in the next
      const walk = row & 1 ? -1 : 1;
      const start = (startX - 0.5 + (row & 1) * 0.5) * 0.4;
      const show: Show = { ctx, skin, light, dark, bg, shade, night, shine, px: unit * size };
      for (const side of [-1, 1]) {
        let x = start;
        for (let i = side > 0 ? 0 : 1; i < 3000 && Math.abs(x) < halfX + 0.4; i++) {
          const slot = side * i;
          const itemRand = places(1, row, slot);
          const [propRoll, propKind, tone, gap, lift] = rolls(itemRand, 5);
          const kind = (((slot * 5 + row * 7 + Math.floor(startKind * ANIMALS.length)) % ANIMALS.length) + ANIMALS.length) % ANIMALS.length;
          const [left, right] = REACH[kind];
          const w = (right - left) * size + mix(0.015, 0.035, gap);
          const middle = x + (side * w) / 2;
          if (Math.abs(middle) < halfX + w) {
            ctx.save();
            ctx.translate(middle - ((left + right) / 2) * size * walk, floor + lift * 0.008);
            ctx.scale(size * walk, size);
            drawAnimal(show, ANIMALS[kind], REACH[kind], parade * 0.8, itemRand);
            ctx.restore();
          }
          x += side * w;
          if (propRoll < parade * 0.5) {
            const prop = pick(PROPS, propKind);
            const pw = prop.half * 2 * size + 0.02;
            const at = x + (side * pw) / 2;
            if (Math.abs(at) < halfX + pw) {
              const first = Math.floor(tone * 7);
              ctx.save();
              ctx.translate(at, floor + 0.004);
              ctx.scale(size * 0.92, size * 0.92);
              prop.draw(show, [0, 2, 5].map((step) => skin[flagRoles[(first + step) % 7]]));
              ctx.restore();
            }
            x += side * pw;
          }
        }
      }
    }
    ctx.restore();
  },
};
