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
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bookSize', label: 'Book Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'height', label: 'Pop-up Height', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'scenes', label: 'Different Scenes', min: 4, max: 12, step: 1, defaultValue: 12 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Trace = (ctx: Ctx) => void;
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

function inks(all: readonly string[], light: string, dark: string): Record<Role, string> {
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

/** Path data with absolute M, L, Q, C and Z. */
function pathOf(data: string): Trace {
  const steps = [...data.matchAll(/([MLQCZ])([^MLQCZ]*)/g)].map(([, name, rest]) => ({ name, at: (rest.match(/-?[\d.]+/g) ?? []).map(Number) }));
  return (ctx) => {
    for (const { name, at } of steps) {
      if (name === 'M') ctx.moveTo(at[0], at[1]);
      else if (name === 'L') ctx.lineTo(at[0], at[1]);
      else if (name === 'Q') ctx.quadraticCurveTo(at[0], at[1], at[2], at[3]);
      else if (name === 'C') ctx.bezierCurveTo(at[0], at[1], at[2], at[3], at[4], at[5]);
      else ctx.closePath();
    }
  };
}

const disc = (x: number, y: number, rx: number, ry = rx): string => {
  const [k, m] = [rx * 0.552, ry * 0.552];
  return `M${x + rx} ${y} C${x + rx} ${y + m} ${x + k} ${y + ry} ${x} ${y + ry} C${x - k} ${y + ry} ${x - rx} ${y + m} ${x - rx} ${y} C${x - rx} ${y - m} ${x - k} ${y - ry} ${x} ${y - ry} C${x + k} ${y - ry} ${x + rx} ${y - m} ${x + rx} ${y} Z`;
};
const box = (x: number, y: number, w: number, h: number, r = 0.1): string =>
  `M${x + r} ${y} L${x + w - r} ${y} Q${x + w} ${y} ${x + w} ${y + r} L${x + w} ${y + h - r} Q${x + w} ${y + h} ${x + w - r} ${y + h} L${x + r} ${y + h} Q${x} ${y + h} ${x} ${y + h - r} L${x} ${y + r} Q${x} ${y} ${x + r} ${y} Z`;
// ── Paper pieces ────────────────────────────────────────────────────────────

/** `solid` pieces are cut from card and show their edge; the rest is printed on them. */
interface Part {
  solid: boolean;
  color: Role | 'A' | 'B';
  trace: Trace;
}
/** A colour letter for cut card, or a dot and a letter for print. */
type Row = readonly [color: string, data: string];
/** Stands on the page: base at y = 0, up is negative, and the fold is at x = 0. */
type Layer = readonly Part[];
const layer = (...rows: readonly (Row | readonly Row[])[]): Layer =>
  rows
    .flatMap((row) => (typeof row[0] === 'string' ? [row as Row] : [...(row as readonly Row[])]))
    .map(([code, data]) => ({ solid: code[0] !== '.', color: code[code.length - 1] as Part['color'], trace: pathOf(data) }));

const poly = (...points: readonly number[]): string =>
  points.reduce((text, value, i) => text + (i % 2 === 0 ? (i === 0 ? 'M' : ' L') : ' ') + value.toFixed(3), '') + ' Z';
const cloud = (x: number, y: number, s: number): Row[] => [
  ['s', box(x - 0.008, y, 0.016, -y, 0.004)],
  ['w', `M${x - s} ${y} C${x - s * 1.35} ${y} ${x - s * 1.3} ${y - s * 0.6} ${x - s * 0.8} ${y - s * 0.55} C${x - s * 0.7} ${y - s * 1.1} ${x} ${y - s * 1.15} ${x + s * 0.15} ${y - s * 0.7} C${x + s * 0.5} ${y - s} ${x + s * 0.95} ${y - s * 0.75} ${x + s * 0.85} ${y - s * 0.42} C${x + s * 1.3} ${y - s * 0.4} ${x + s * 1.2} ${y} ${x + s * 0.9} ${y} Z`],
];
const tree = (x: number, h: number, r: number, color = 'g'): Row[] => [
  ['n', poly(x - 0.025, 0, x + 0.025, 0, x + 0.018, -h, x - 0.018, -h)],
  [color, disc(x, -h - r * 0.55, r, r * 1.05)],
  ['.e', `M${x + r * 0.1} ${-h + r * 0.35} C${x + r * 0.8} ${-h + r * 0.2} ${x + r * 0.9} ${-h - r * 0.9} ${x + r * 0.35} ${-h - r * 1.4} C${x + r * 0.5} ${-h - r * 0.7} ${x + r * 0.5} ${-h - r * 0.1} ${x + r * 0.1} ${-h + r * 0.35} Z`],
];
const fir = (x: number, h: number, w: number, snow = false): Row[] => [
  ['n', poly(x - 0.02, 0, x + 0.02, 0, x + 0.02, -h * 0.2, x - 0.02, -h * 0.2)],
  ['e', poly(x, -h, x + w * 0.55, -h * 0.62, x + w * 0.32, -h * 0.62, x + w * 0.8, -h * 0.36, x + w * 0.5, -h * 0.36, x + w, -h * 0.1, x - w, -h * 0.1, x - w * 0.5, -h * 0.36, x - w * 0.8, -h * 0.36, x - w * 0.32, -h * 0.62, x - w * 0.55, -h * 0.62)],
  ...(snow ? ([['.w', poly(x, -h, x + w * 0.36, -h * 0.75, x + w * 0.12, -h * 0.79, x, -h * 0.72, x - w * 0.14, -h * 0.79, x - w * 0.36, -h * 0.75)]] as Row[]) : []),
];
const wave = (color: string, base: number, h: number, count: number, from = -0.95, to = 0.95): Row => {
  const step = (to - from) / count;
  let data = `M${from} 0 L${from} ${-base}`;
  for (let i = 0; i < count; i++) {
    const x = from + i * step;
    data += ` C${(x + step * 0.3).toFixed(3)} ${-base} ${(x + step * 0.35).toFixed(3)} ${-base - h} ${(x + step * 0.72).toFixed(3)} ${-base - h} C${(x + step * 0.5).toFixed(3)} ${-base - h * 0.6} ${(x + step * 0.62).toFixed(3)} ${-base} ${(x + step).toFixed(3)} ${-base}`;
  }
  return [color, `${data} L${to} 0 Z`];
};
const hills = (color: string, ...tops: readonly number[]): Row => {
  const step = 1.86 / tops.length;
  let data = 'M-0.93 0';
  tops.forEach((top, i) => {
    const x = -0.93 + i * step;
    data += ` L${x.toFixed(3)} -0.08 Q${(x + step / 2).toFixed(3)} ${-top * 2 + 0.08} ${(x + step).toFixed(3)} -0.08`;
  });
  return [color, `${data} L0.93 0 Z`];
};
const windows = (x: number, y: number, cols: number, rows: number, dx: number, dy: number, w: number, h: number, color = '.y'): Row[] =>
  Array.from({ length: cols * rows }, (_, i): Row => [(i * 7) % 5 === 1 ? '.k' : color, box(x + (i % cols) * dx, y + Math.floor(i / cols) * dy, w, h, 0.004)]);
const crenels = (color: string, x: number, y: number, w: number, count: number): Row => {
  const step = w / (count * 2 - 1);
  const points: number[] = [x, y + 0.05];
  for (let i = 0; i < count; i++) points.push(x + i * 2 * step, y - 0.05, x + (i * 2 + 1) * step, y - 0.05, x + (i * 2 + 1) * step, y, ...(i < count - 1 ? [x + (i * 2 + 2) * step, y] : []));
  return [color, poly(...points, x + w, y + 0.05)];
};
const flag = (x: number, y: number, color: string): Row[] => [
  ['k', box(x - 0.006, y - 0.16, 0.012, 0.17, 0.004)],
  [color, poly(x, y - 0.16, x + 0.13, y - 0.12, x, y - 0.07)],
];
const flower = (x: number, h: number, r: number, color: string): Row[] => [
  ['g', `M${x - 0.012} 0 Q${x + 0.03} ${-h / 2} ${x - 0.01} ${-h} L${x + 0.014} ${-h} Q${x + 0.055} ${-h / 2} ${x + 0.012} 0 Z`],
  ['g', `M${x} -0.04 Q${x + r} ${-h * 0.2} ${x + r * 1.3} ${-h * 0.5} Q${x + r * 0.3} ${-h * 0.4} ${x} -0.04 Z`],
  ...Array.from({ length: 7 }, (_, i): Row => {
    const a = (i / 7) * TAU;
    return [color, disc(x + Math.cos(a) * r * 0.62, -h + Math.sin(a) * r * 0.62, r * 0.42)];
  }),
  ['.y', disc(x, -h, r * 0.42)],
];

interface Scene {
  /** Colour printed on the pages, and what lies on it. */
  ground: Role;
  print: Layer;
  back: Layer;
  middle: Layer;
  front: Layer;
}

const SCENES: readonly Scene[] = [
  // Castle
  {
    ground: 'g',
    print: layer(['.y', 'M-0.1 0.5 C-0.16 0.2 0.16 0.1 0.02 -0.3 L0.16 -0.3 C0.3 0.1 0.1 0.2 0.24 0.5 Z']),
    back: layer(cloud(-0.62, -0.86, 0.16), ['o', disc(0.62, -0.84, 0.15)], ['s', box(0.612, -0.7, 0.016, 0.7, 0.004)], hills('e', 0.36, 0.44, 0.34)),
    middle: layer(
      ['w', box(-0.12, -0.98, 0.24, 0.5, 0.01)],
      ['A', poly(-0.17, -0.96, 0, -1.3, 0.17, -0.96)],
      flag(0, -1.27, 'B'),
      ['w', box(-0.4, -0.56, 0.8, 0.56, 0.01)],
      crenels('w', -0.4, -0.57, 0.8, 6),
      ['w', box(-0.64, -0.72, 0.24, 0.72, 0.01)],
      ['w', box(0.4, -0.72, 0.24, 0.72, 0.01)],
      ['A', poly(-0.69, -0.7, -0.52, -1.02, -0.35, -0.7)],
      ['A', poly(0.35, -0.7, 0.52, -1.02, 0.69, -0.7)],
      flag(-0.52, -0.99, 'B'),
      flag(0.52, -0.99, 'B'),
      ['.k', 'M-0.03 -0.74 L-0.03 -0.84 Q0 -0.9 0.03 -0.84 L0.03 -0.74 Z'],
      ['.k', 'M-0.55 -0.44 L-0.55 -0.54 Q-0.52 -0.6 -0.49 -0.54 L-0.49 -0.44 Z'],
      ['.k', 'M0.49 -0.44 L0.49 -0.54 Q0.52 -0.6 0.55 -0.54 L0.55 -0.44 Z'],
      ['.k', 'M-0.27 -0.34 L-0.27 -0.42 Q-0.24 -0.48 -0.21 -0.42 L-0.21 -0.34 Z'],
      ['.k', 'M0.21 -0.34 L0.21 -0.42 Q0.24 -0.48 0.27 -0.42 L0.27 -0.34 Z'],
      ['.n', 'M-0.14 0 L-0.14 -0.24 Q0 -0.42 0.14 -0.24 L0.14 0 Z'],
      ['.k', poly(-0.1, 0, -0.1, -0.2, -0.085, -0.2, -0.085, 0)],
      ['.k', poly(0.085, 0, 0.085, -0.2, 0.1, -0.2, 0.1, 0)],
    ),
    front: layer(tree(-0.76, 0.16, 0.17), tree(-0.44, 0.08, 0.12), tree(0.5, 0.1, 0.13), tree(0.8, 0.18, 0.16), ['e', 'M-0.93 0 L-0.93 -0.08 Q-0.8 -0.16 -0.66 -0.08 Q-0.5 -0.16 -0.34 -0.06 L-0.26 0 Z'], ['e', 'M0.93 0 L0.93 -0.08 Q0.8 -0.16 0.66 -0.08 Q0.5 -0.16 0.34 -0.06 L0.26 0 Z']),
  },
  // Jungle with a tiger
  {
    ground: 'e',
    print: layer(['.b', 'M-0.9 0.1 C-0.4 0 0.3 0.3 0.96 0.12 L0.98 0.26 C0.3 0.42 -0.4 0.12 -0.93 0.24 Z']),
    back: layer(
      ['y', disc(0.1, -0.82, 0.24)],
      ['s', box(0.09, -0.6, 0.02, 0.6, 0.004)],
      ...[-0.66, 0.66].flatMap((x, i): Row[] => [
        ['n', `M${x - 0.05} 0 Q${x + (i ? 0.06 : -0.06)} -0.5 ${x - 0.02} -0.94 L${x + 0.03} -0.94 Q${x + (i ? 0.12 : 0)} -0.5 ${x + 0.05} 0 Z`],
        ...[-168, -140, -40, -12, -90].map((turn): Row => {
          const a = (turn * Math.PI) / 180;
          const at = (u: number, v: number) => `${(x + Math.cos(a) * u - Math.sin(a) * v).toFixed(3)} ${(-0.95 + Math.sin(a) * u + Math.cos(a) * v + u * u * 0.9).toFixed(3)}`;
          return ['g', `M${at(0, 0)} Q${at(0.2, -0.13)} ${at(0.38, 0)} Q${at(0.2, 0.06)} ${at(0, 0)} Z`];
        }),
      ]),
    ),
    middle: layer(
      ...[-0.8, -0.56, 0.58, 0.82].map((x, i): Row => [i % 2 ? 'g' : 'e', `M${x} 0 C${x - 0.22} -0.2 ${x - 0.2} -0.52 ${x + (x < 0 ? -0.04 : 0.04)} -0.72 C${x + 0.22} -0.5 ${x + 0.2} -0.2 ${x} 0 Z`]),
      // Tiger
      ['o', 'M-0.36 0 C-0.42 -0.22 -0.32 -0.34 -0.24 -0.4 L0.24 -0.4 C0.32 -0.34 0.42 -0.22 0.36 0 Z'],
      ['o', disc(-0.27, -0.76, 0.1)],
      ['o', disc(0.27, -0.76, 0.1)],
      ['.p', disc(-0.27, -0.76, 0.05)],
      ['.p', disc(0.27, -0.76, 0.05)],
      ['o', 'M0 -0.84 C0.24 -0.84 0.38 -0.7 0.38 -0.54 C0.38 -0.34 0.2 -0.24 0 -0.24 C-0.2 -0.24 -0.38 -0.34 -0.38 -0.54 C-0.38 -0.7 -0.24 -0.84 0 -0.84 Z'],
      ['.w', 'M0 -0.5 C0.16 -0.56 0.24 -0.4 0.16 -0.32 C0.08 -0.25 -0.08 -0.25 -0.16 -0.32 C-0.24 -0.4 -0.16 -0.56 0 -0.5 Z'],
      ['.k', poly(-0.06, -0.47, 0.06, -0.47, 0, -0.41)],
      ['.k', disc(-0.15, -0.59, 0.036, 0.046)],
      ['.k', disc(0.15, -0.59, 0.036, 0.046)],
      ['.k', poly(-0.03, -0.84, 0.03, -0.84, 0, -0.68)],
      ['.k', poly(-0.13, -0.82, -0.08, -0.83, -0.08, -0.72)],
      ['.k', poly(0.13, -0.82, 0.08, -0.83, 0.08, -0.72)],
      ['.k', poly(-0.38, -0.56, -0.37, -0.48, -0.25, -0.5)],
      ['.k', poly(0.38, -0.56, 0.37, -0.48, 0.25, -0.5)],
      ['.k', poly(-0.35, -0.42, -0.31, -0.36, -0.22, -0.42)],
      ['.k', poly(0.35, -0.42, 0.31, -0.36, 0.22, -0.42)],
      ['.k', poly(-0.38, -0.2, -0.38, -0.12, -0.22, -0.14)],
      ['.k', poly(0.38, -0.2, 0.38, -0.12, 0.22, -0.14)],
    ),
    front: layer(
      ...[-0.86, -0.62, -0.4, 0.42, 0.64, 0.88].flatMap((x, i): Row[] => [
        [i % 2 ? 'e' : 'g', `M${x} 0 C${x - 0.16} -0.08 ${x - 0.18} -0.26 ${x - 0.1} -0.4 C${x + 0.08} -0.34 ${x + 0.14} -0.12 ${x} 0 Z`],
        [i % 2 ? 'g' : 'e', `M${x + 0.04} 0 C${x + 0.02} -0.14 ${x + 0.1} -0.26 ${x + 0.2} -0.3 C${x + 0.22} -0.14 ${x + 0.16} -0.04 ${x + 0.04} 0 Z`],
      ]),
      ['A', disc(-0.5, -0.4, 0.06)],
      ['B', disc(0.72, -0.36, 0.06)],
    ),
  },
  // Ship on the waves
  {
    ground: 'b',
    print: layer(['.s', 'M-0.8 0.2 Q-0.5 0.12 -0.2 0.2 Q-0.5 0.16 -0.8 0.2 Z'], ['.s', 'M0.2 0.3 Q0.5 0.22 0.84 0.3 Q0.5 0.26 0.2 0.3 Z'], ['.s', 'M0.24 0.02 Q0.5 -0.04 0.7 0.02 Q0.5 0 0.24 0.02 Z']),
    back: layer(cloud(-0.56, -0.8, 0.2), cloud(0.66, -0.66, 0.14), ['y', disc(0.3, -0.84, 0.17)], ['s', box(0.29, -0.7, 0.02, 0.7, 0.004)], wave('b', 0.2, 0.12, 5)),
    middle: layer(
      ['n', box(-0.02, -1.16, 0.04, 0.9, 0.01)],
      ['n', box(-0.42, -0.86, 0.03, 0.6, 0.01)],
      ['n', box(0.38, -0.8, 0.03, 0.56, 0.01)],
      ['w', 'M-0.26 -1.04 L0.26 -1.04 C0.34 -0.84 0.32 -0.66 0.26 -0.54 C0.1 -0.46 -0.1 -0.46 -0.26 -0.54 C-0.2 -0.68 -0.2 -0.86 -0.26 -1.04 Z'],
      ['.A', 'M-0.215 -0.88 C-0.1 -0.84 0.16 -0.84 0.31 -0.88 L0.315 -0.72 C0.16 -0.66 -0.1 -0.66 -0.215 -0.72 Z'],
      ['w', 'M-0.6 -0.78 L-0.26 -0.78 C-0.22 -0.64 -0.22 -0.54 -0.26 -0.46 C-0.38 -0.42 -0.5 -0.42 -0.6 -0.46 C-0.56 -0.56 -0.56 -0.68 -0.6 -0.78 Z'],
      ['w', 'M0.24 -0.72 L0.56 -0.72 C0.62 -0.6 0.6 -0.5 0.56 -0.42 C0.44 -0.38 0.34 -0.38 0.24 -0.42 C0.28 -0.52 0.28 -0.62 0.24 -0.72 Z'],
      ['B', poly(0, -1.18, 0.2, -1.12, 0, -1.05)],
      ['n', 'M-0.72 -0.42 L-0.5 -0.4 L-0.48 -0.32 L0.52 -0.32 L0.56 -0.44 L0.86 -0.5 C0.76 -0.2 0.66 -0.06 0.56 0 L-0.5 0 C-0.62 -0.1 -0.7 -0.24 -0.72 -0.42 Z'],
      ['.o', 'M-0.68 -0.26 L0.7 -0.26 L0.66 -0.18 L-0.65 -0.18 Z'],
      ...[-0.42, -0.2, 0.02, 0.24, 0.46].map((x): Row => ['.k', disc(x, -0.12, 0.035)]),
    ),
    front: layer(wave('s', 0.1, 0.11, 6), ['b', 'M-0.72 0 C-0.76 -0.16 -0.74 -0.22 -0.72 -0.28 C-0.86 -0.28 -0.94 -0.36 -0.96 -0.46 C-0.84 -0.48 -0.74 -0.42 -0.68 -0.36 C-0.62 -0.42 -0.52 -0.48 -0.4 -0.46 C-0.42 -0.36 -0.5 -0.28 -0.64 -0.28 C-0.62 -0.2 -0.6 -0.1 -0.56 0 Z'], wave('w', 0.02, 0.08, 7)),
  },
  // Circus
  {
    ground: 'y',
    print: layer(['.A', 'M0 -0.16 C0.5 -0.16 0.7 -0.02 0.7 0.1 C0.7 0.26 0.5 0.36 0 0.36 C-0.5 0.36 -0.7 0.26 -0.7 0.1 C-0.7 -0.02 -0.5 -0.16 0 -0.16 Z']),
    back: layer(
      ['w', poly(-0.78, 0, 0.78, 0, 0.78, -0.42, -0.78, -0.42)],
      ...[-0.78, -0.468, -0.156, 0.156, 0.468].map((x): Row => ['.A', poly(x, 0, x + 0.156, 0, x + 0.156, -0.42, x, -0.42)]),
      ['w', 'M-0.88 -0.4 Q-0.2 -0.66 0 -1.12 Q0.2 -0.66 0.88 -0.4 Z'],
      ['.A', 'M-0.88 -0.4 Q-0.2 -0.66 0 -1.12 Q-0.14 -0.7 -0.6 -0.4 Z'],
      ['.A', 'M-0.32 -0.4 Q-0.06 -0.7 0 -1.12 Q0 -0.7 -0.06 -0.4 Z'],
      ['.A', 'M0.88 -0.4 Q0.2 -0.66 0 -1.12 Q0.14 -0.7 0.6 -0.4 Z'],
      ['.A', 'M0.32 -0.4 Q0.06 -0.7 0 -1.12 Q0.06 -0.7 0.1 -0.4 Z'],
      ...Array.from({ length: 8 }, (_, i): Row => ['B', `M${-0.88 + i * 0.22} -0.42 L${-0.66 + i * 0.22} -0.42 Q${-0.77 + i * 0.22} -0.26 ${-0.88 + i * 0.22} -0.42 Z`]),
      flag(0, -1.1, 'B'),
    ),
    middle: layer(
      ['B', poly(-0.34, 0, 0.36, 0, 0.3, -0.2, -0.28, -0.2)],
      ['.w', poly(-0.2, 0, -0.06, -0.2, 0.08, 0)],
      ['b', 'M-0.28 -0.48 C-0.34 -0.8 0.02 -0.84 0.16 -0.74 C0.22 -0.9 0.48 -0.88 0.5 -0.68 C0.52 -0.6 0.48 -0.54 0.5 -0.46 C0.52 -0.36 0.6 -0.38 0.62 -0.5 L0.69 -0.48 C0.68 -0.24 0.44 -0.24 0.4 -0.42 C0.39 -0.48 0.36 -0.5 0.3 -0.5 L0.3 -0.2 L0.15 -0.2 L0.14 -0.36 L-0.06 -0.36 L-0.07 -0.2 L-0.22 -0.2 L-0.24 -0.42 Z'],
      ['s', 'M0.2 -0.8 C0.06 -0.84 0 -0.66 0.06 -0.56 C0.14 -0.48 0.26 -0.52 0.26 -0.64 Z'],
      ['.k', disc(0.38, -0.7, 0.025)],
      ['A', 'M-0.16 -0.78 L0.04 -0.8 L0.04 -0.52 L-0.16 -0.5 Z'],
      ['y', disc(0.34, -0.96, 0.1)],
      ['.r', 'M0.34 -1.06 C0.42 -1.02 0.42 -0.9 0.34 -0.86 C0.36 -0.92 0.36 -1 0.34 -1.06 Z'],
      ['r', disc(-0.62, -0.86, 0.1)],
      ['y', disc(-0.76, -0.68, 0.09)],
      ['g', disc(-0.5, -0.66, 0.09)],
      ['k', 'M-0.63 -0.76 Q-0.6 -0.4 -0.62 0 L-0.6 0 Q-0.58 -0.4 -0.61 -0.76 Z'],
      ['k', 'M-0.76 -0.6 Q-0.7 -0.4 -0.62 -0.24 L-0.62 -0.2 Q-0.72 -0.4 -0.78 -0.6 Z'],
      ['k', 'M-0.5 -0.58 Q-0.54 -0.4 -0.6 -0.24 L-0.6 -0.2 Q-0.51 -0.4 -0.48 -0.58 Z'],
    ),
    front: layer(...Array.from({ length: 9 }, (_, i): Row => [i % 2 ? 'w' : 'r', box(-0.94 + i * 0.21, -0.2, 0.2, 0.2, 0.03)]), ...Array.from({ length: 9 }, (_, i): Row => ['.y', disc(-0.84 + i * 0.21, -0.1, 0.05)])),
  },
  // City
  {
    ground: 's',
    print: layer(['.k', 'M-1 0.3 L-0.9 -0.06 L0.9 -0.06 L1 0.3 Z'], ...[-0.7, -0.35, 0.05, 0.4, 0.75].map((x): Row => ['.w', poly(x, 0.1, x + 0.16, 0.1, x + 0.17, 0.14, x, 0.14)])),
    back: layer(
      ['v', box(-0.86, -0.66, 0.3, 0.66, 0.01)],
      ['b', box(-0.5, -0.98, 0.26, 0.98, 0.01)],
      ['A', 'M-0.18 0 L-0.18 -0.92 L-0.12 -0.92 L-0.12 -1.04 L-0.06 -1.04 L0 -1.3 L0.06 -1.04 L0.12 -1.04 L0.12 -0.92 L0.18 -0.92 L0.18 0 Z'],
      ['b', 'M0.24 0 L0.24 -0.8 L0.52 -0.98 L0.52 0 Z'],
      ['v', box(0.58, -0.72, 0.28, 0.72, 0.01)],
      windows(-0.82, -0.6, 3, 5, 0.085, 0.11, 0.05, 0.065),
      windows(-0.46, -0.9, 3, 7, 0.07, 0.11, 0.04, 0.065),
      windows(-0.14, -0.86, 4, 7, 0.075, 0.11, 0.045, 0.065),
      windows(0.28, -0.72, 3, 6, 0.075, 0.11, 0.045, 0.065),
      windows(0.62, -0.66, 3, 5, 0.075, 0.11, 0.045, 0.065),
    ),
    middle: layer(
      ...([[-0.9, 0.34, 0.4, 'o'], [-0.52, 0.3, 0.46, 'p'], [0.22, 0.32, 0.42, 'w'], [0.58, 0.32, 0.5, 'y']] as const).flatMap(([x, w, h, color], i): Row[] => [
        [color, box(x, -h, w, h, 0.01)],
        [i % 2 ? 'r' : 'e', poly(x - 0.03, -h, x + w / 2, -h - 0.18, x + w + 0.03, -h)],
        ['.k', box(x + w * 0.38, -0.16, w * 0.24, 0.16, 0.01)],
        ['.b', box(x + w * 0.14, -h + 0.07, w * 0.25, 0.1, 0.008)],
        ['.b', box(x + w * 0.6, -h + 0.07, w * 0.25, 0.1, 0.008)],
      ]),
      tree(-0.02, 0.2, 0.15),
    ),
    front: layer(
      ['A', 'M-0.76 -0.08 L-0.76 -0.24 L-0.64 -0.26 L-0.56 -0.38 L-0.28 -0.38 L-0.2 -0.26 L-0.06 -0.22 L-0.06 -0.08 Z'],
      ['.s', poly(-0.58, -0.26, -0.53, -0.34, -0.44, -0.34, -0.44, -0.26)],
      ['.s', poly(-0.41, -0.26, -0.41, -0.34, -0.31, -0.34, -0.26, -0.26)],
      ['k', disc(-0.6, -0.07, 0.075)],
      ['k', disc(-0.22, -0.07, 0.075)],
      ['.w', disc(-0.6, -0.07, 0.035)],
      ['.w', disc(-0.22, -0.07, 0.035)],
      ['r', box(0.12, -0.52, 0.72, 0.46, 0.05)],
      ['.y', box(0.12, -0.32, 0.72, 0.05, 0.01)],
      ...[0.17, 0.33, 0.49, 0.65].flatMap((x): Row[] => [['.s', box(x, -0.48, 0.13, 0.13, 0.015)], ['.s', box(x, -0.24, 0.13, 0.1, 0.015)]]),
      ['k', disc(0.28, -0.07, 0.075)],
      ['k', disc(0.68, -0.07, 0.075)],
      ['.w', disc(0.28, -0.07, 0.035)],
      ['.w', disc(0.68, -0.07, 0.035)],
    ),
  },
  // Dragon
  {
    ground: 'v',
    print: layer(['.y', disc(-0.5, 0.2, 0.05, 0.03)], ['.y', disc(0.5, 0.3, 0.05, 0.03)], ['.y', disc(0.72, 0.12, 0.05, 0.03)], ['.y', disc(-0.3, 0.32, 0.05, 0.03)]),
    back: layer(
      ['A', 'M-0.1 -0.2 L-0.3 -0.86 L-0.94 -1.02 C-0.84 -0.88 -0.86 -0.76 -0.92 -0.62 C-0.8 -0.66 -0.7 -0.62 -0.66 -0.5 C-0.56 -0.56 -0.46 -0.5 -0.44 -0.38 C-0.36 -0.42 -0.26 -0.36 -0.2 0 Z'],
      ['A', 'M0.1 -0.2 L0.3 -0.86 L0.94 -1.02 C0.84 -0.88 0.86 -0.76 0.92 -0.62 C0.8 -0.66 0.7 -0.62 0.66 -0.5 C0.56 -0.56 0.46 -0.5 0.44 -0.38 C0.36 -0.42 0.26 -0.36 0.2 0 Z'],
      ['.k', poly(-0.3, -0.84, -0.9, -0.64, -0.29, -0.8)],
      ['.k', poly(-0.29, -0.8, -0.65, -0.52, -0.27, -0.75)],
      ['.k', poly(-0.27, -0.76, -0.44, -0.4, -0.25, -0.7)],
      ['.k', poly(0.3, -0.84, 0.9, -0.64, 0.29, -0.8)],
      ['.k', poly(0.29, -0.8, 0.65, -0.52, 0.27, -0.75)],
      ['.k', poly(0.27, -0.76, 0.44, -0.4, 0.25, -0.7)],
    ),
    middle: layer(
      ...([[-0.74, -0.2], [-0.67, -0.42], [-0.47, -0.58], [-0.36, -0.78], [-0.26, -0.98], [-0.05, -1.12]] as const).map(([x, y]): Row => ['r', poly(x, y + 0.12, x - 0.11, y - 0.06, x + 0.12, y - 0.05)]),
      ['g', 'M-0.64 0 C-0.82 -0.42 -0.42 -0.52 -0.34 -0.76 C-0.28 -1 0.02 -1.14 0.24 -1.02 L0.6 -0.9 C0.72 -0.85 0.7 -0.74 0.58 -0.74 L0.3 -0.73 L0.54 -0.63 C0.6 -0.55 0.46 -0.51 0.36 -0.53 C0.2 -0.55 0.06 -0.58 0.02 -0.64 C-0.04 -0.42 0.2 -0.3 0.22 0 Z'],
      ['.y', 'M-0.06 0 C-0.1 -0.24 -0.28 -0.32 -0.2 -0.52 C-0.16 -0.62 -0.12 -0.68 -0.1 -0.78 C-0.02 -0.74 0 -0.7 0.02 -0.64 C-0.04 -0.42 0.2 -0.3 0.22 0 Z'],
      ['o', 'M0 -1.02 C-0.1 -1.16 -0.26 -1.2 -0.36 -1.16 C-0.26 -1.1 -0.16 -1 -0.1 -0.92 Z'],
      ['.w', disc(0.16, -0.92, 0.055)],
      ['.k', disc(0.18, -0.915, 0.028)],
      ['.k', disc(0.58, -0.84, 0.018)],
      ['.w', poly(0.4, -0.735, 0.45, -0.735, 0.425, -0.67)],
      ['.w', poly(0.5, -0.738, 0.55, -0.738, 0.525, -0.68)],
      ['o', 'M0.56 -0.66 C0.72 -0.8 0.78 -0.62 0.92 -0.72 C0.88 -0.6 0.98 -0.56 0.96 -0.44 C0.86 -0.5 0.84 -0.38 0.72 -0.42 C0.72 -0.52 0.62 -0.5 0.56 -0.66 Z'],
      ['.y', 'M0.62 -0.64 C0.72 -0.68 0.76 -0.58 0.86 -0.58 C0.8 -0.5 0.68 -0.52 0.62 -0.64 Z'],
    ),
    front: layer(
      ['y', 'M-0.2 0 C-0.1 -0.16 0.06 -0.24 0.24 -0.26 C0.5 -0.28 0.74 -0.16 0.86 0 Z'],
      ...([[0.05, -0.1], [0.2, -0.18], [0.36, -0.12], [0.5, -0.2], [0.64, -0.1], [0.24, -0.05], [0.48, -0.06]] as const).map(([x, y]): Row => ['.o', disc(x, y, 0.045, 0.03)]),
      ['r', poly(0.3, -0.32, 0.38, -0.38, 0.46, -0.32, 0.38, -0.2)],
      ['n', box(-0.86, -0.26, 0.46, 0.26, 0.03)],
      ['n', 'M-0.86 -0.24 C-0.86 -0.42 -0.4 -0.42 -0.4 -0.24 Z'],
      ['.y', box(-0.86, -0.25, 0.46, 0.04, 0.005)],
      ['.y', box(-0.67, -0.27, 0.08, 0.12, 0.02)],
    ),
  },
  // Space
  {
    ground: 'k',
    print: layer(...([[-0.7, 0.1], [-0.4, 0.3], [0.3, 0.05], [0.6, 0.3], [0.8, 0], [-0.2, 0]] as const).map(([x, y]): Row => ['.w', disc(x, y, 0.022, 0.014)]), ['.s', 'M0.1 0.24 C0.3 0.18 0.5 0.2 0.44 0.28 C0.3 0.34 0.1 0.32 0.1 0.24 Z']),
    back: layer(
      ['s', box(-0.56, -0.7, 0.02, 0.7, 0.004)],
      ['s', box(0.6, -0.5, 0.02, 0.5, 0.004)],
      ['o', disc(-0.55, -0.8, 0.24)],
      ['.y', 'M-0.78 -0.84 C-0.6 -0.76 -0.46 -0.78 -0.32 -0.86 L-0.31 -0.77 C-0.46 -0.68 -0.62 -0.68 -0.79 -0.76 Z'],
      ['y', 'M-0.92 -0.62 C-0.98 -0.72 -0.82 -0.78 -0.79 -0.76 C-0.86 -0.7 -0.86 -0.66 -0.76 -0.68 C-0.56 -0.72 -0.34 -0.84 -0.26 -0.94 C-0.22 -1 -0.28 -1 -0.36 -0.96 C-0.34 -1.04 -0.16 -1.08 -0.18 -0.96 C-0.24 -0.8 -0.8 -0.54 -0.92 -0.62 Z'],
      ['v', disc(0.61, -0.62, 0.17)],
      ['.p', disc(0.55, -0.67, 0.045)],
      ['.p', disc(0.67, -0.58, 0.035)],
      ['b', 'M-0.93 0 C-0.6 -0.3 0.6 -0.3 0.93 0 Z'],
    ),
    middle: layer(
      ['o', 'M-0.1 -0.24 L0.1 -0.24 L0.08 -0.08 L0 0 L-0.08 -0.08 Z'],
      ['w', box(-0.015, -0.2, 0.03, 0.2, 0.004)],
      ['A', 'M-0.14 -0.46 L-0.32 -0.24 L-0.3 -0.08 L-0.12 -0.22 Z'],
      ['A', 'M0.14 -0.46 L0.32 -0.24 L0.3 -0.08 L0.12 -0.22 Z'],
      ['w', 'M0 -1.16 C0.24 -0.92 0.24 -0.46 0.14 -0.2 L-0.14 -0.2 C-0.24 -0.46 -0.24 -0.92 0 -1.16 Z'],
      ['.A', 'M0 -1.16 C0.1 -1.06 0.16 -0.96 0.19 -0.84 L-0.19 -0.84 C-0.16 -0.96 -0.1 -1.06 0 -1.16 Z'],
      ['.b', disc(0, -0.64, 0.085)],
      ['.s', disc(-0.02, -0.66, 0.045)],
      ['.B', 'M-0.18 -0.38 L0.18 -0.38 L0.15 -0.28 L-0.15 -0.28 Z'],
      ['y', poly(-0.68, -0.38, -0.64, -0.29, -0.54, -0.28, -0.62, -0.21, -0.59, -0.1, -0.68, -0.16, -0.77, -0.1, -0.74, -0.21, -0.82, -0.28, -0.72, -0.29)],
      ['s', box(-0.69, -0.14, 0.02, 0.14, 0.004)],
    ),
    front: layer(
      ['s', 'M-0.93 0 L-0.93 -0.12 C-0.7 -0.24 -0.5 -0.06 -0.3 -0.1 C-0.1 -0.14 0.1 -0.02 0.3 -0.08 C0.5 -0.16 0.76 -0.2 0.93 -0.1 L0.93 0 Z'],
      ['.b', disc(-0.6, -0.07, 0.07, 0.025)],
      ['.b', disc(0.16, -0.03, 0.06, 0.02)],
      // Little green visitor
      ['g', 'M0.5 -0.06 C0.46 -0.24 0.54 -0.28 0.62 -0.28 C0.7 -0.28 0.78 -0.24 0.74 -0.06 Z'],
      ['g', 'M0.62 -0.58 C0.8 -0.58 0.86 -0.44 0.82 -0.36 C0.78 -0.26 0.46 -0.26 0.42 -0.36 C0.38 -0.44 0.44 -0.58 0.62 -0.58 Z'],
      ['g', poly(0.5, -0.55, 0.42, -0.7, 0.44, -0.71, 0.53, -0.57)],
      ['g', poly(0.74, -0.55, 0.82, -0.7, 0.8, -0.71, 0.71, -0.57)],
      ['y', disc(0.42, -0.71, 0.035)],
      ['y', disc(0.82, -0.71, 0.035)],
      ['.w', disc(0.55, -0.42, 0.06)],
      ['.w', disc(0.7, -0.42, 0.06)],
      ['.k', disc(0.55, -0.41, 0.028)],
      ['.k', disc(0.69, -0.41, 0.028)],
    ),
  },
  // Under the sea
  {
    ground: 'y',
    print: layer(['.o', disc(-0.5, 0.2, 0.06, 0.035)], ['.w', disc(0.4, 0.28, 0.05, 0.03)], ['.w', disc(0.7, 0.06, 0.04, 0.025)]),
    back: layer(
      ['b', 'M-0.93 0 L-0.93 -0.7 C-0.7 -0.96 0.7 -0.96 0.93 -0.7 L0.93 0 Z'],
      ['.s', disc(-0.6, -0.6, 0.04)],
      ['.s', disc(-0.54, -0.7, 0.025)],
      ['.s', disc(0.64, -0.5, 0.045)],
      ['.s', disc(0.7, -0.62, 0.03)],
      ['.s', 'M-0.2 -0.88 L0 -0.9 L-0.3 -0.2 L-0.6 -0.2 Z'],
      ['.s', 'M0.2 -0.89 L0.36 -0.87 L0.5 -0.2 L0.3 -0.2 Z'],
    ),
    middle: layer(
      ['s', box(-0.02, -0.4, 0.04, 0.4, 0.004)],
      ['A', 'M0.4 -0.66 C0.56 -0.8 0.66 -0.92 0.8 -0.92 C0.74 -0.74 0.74 -0.52 0.8 -0.34 C0.66 -0.36 0.54 -0.46 0.4 -0.58 Z'],
      ['A', 'M-0.14 -0.86 C0 -1.1 0.24 -1.08 0.32 -0.98 C0.24 -0.92 0.24 -0.86 0.26 -0.8 Z'],
      ['o', 'M-0.6 -0.6 C-0.44 -0.92 0.2 -1.02 0.5 -0.62 C0.2 -0.22 -0.44 -0.28 -0.6 -0.6 Z'],
      ['.w', 'M-0.2 -0.865 C-0.12 -0.88 -0.04 -0.885 0.02 -0.88 C0.1 -0.7 0.1 -0.5 0.02 -0.345 C-0.06 -0.34 -0.12 -0.345 -0.2 -0.36 C-0.1 -0.5 -0.1 -0.72 -0.2 -0.865 Z'],
      ['.w', 'M0.22 -0.83 C0.28 -0.8 0.32 -0.78 0.36 -0.75 C0.4 -0.66 0.4 -0.58 0.36 -0.48 C0.32 -0.45 0.28 -0.42 0.22 -0.4 C0.28 -0.52 0.28 -0.7 0.22 -0.83 Z'],
      ['.w', disc(-0.4, -0.66, 0.06)],
      ['.k', disc(-0.41, -0.66, 0.032)],
      ['.k', 'M-0.58 -0.55 Q-0.5 -0.48 -0.4 -0.5 Q-0.5 -0.53 -0.58 -0.55 Z'],
      ['g', 'M-0.8 0 C-0.9 -0.2 -0.7 -0.3 -0.8 -0.52 C-0.62 -0.3 -0.8 -0.2 -0.7 0 Z'],
      ['g', 'M0.76 0 C0.66 -0.2 0.86 -0.24 0.76 -0.44 C0.96 -0.24 0.78 -0.16 0.88 0 Z'],
    ),
    front: layer(
      ['r', 'M-0.66 0 L-0.64 -0.14 C-0.8 -0.14 -0.84 -0.24 -0.82 -0.36 L-0.76 -0.36 C-0.78 -0.24 -0.72 -0.2 -0.64 -0.2 L-0.64 -0.46 L-0.56 -0.46 L-0.56 -0.26 C-0.44 -0.26 -0.42 -0.32 -0.42 -0.42 L-0.36 -0.42 C-0.34 -0.26 -0.44 -0.18 -0.56 -0.18 L-0.52 0 Z'],
      ['p', 'M0.4 0 C0.3 -0.1 0.24 -0.26 0.3 -0.32 C0.36 -0.36 0.4 -0.3 0.42 -0.2 C0.42 -0.36 0.48 -0.4 0.54 -0.4 C0.6 -0.4 0.62 -0.34 0.6 -0.2 C0.64 -0.32 0.72 -0.34 0.76 -0.28 C0.8 -0.22 0.72 -0.08 0.62 0 Z'],
      ['y', poly(-0.06, -0.24, -0.01, -0.13, 0.1, -0.12, 0.02, -0.05, 0.04, 0, -0.16, 0, -0.14, -0.05, -0.22, -0.12, -0.11, -0.13)],
      ['o', 'M-0.93 0 C-0.84 -0.1 -0.76 -0.08 -0.7 0 Z'],
      ['o', 'M0.74 0 C0.8 -0.1 0.9 -0.1 0.93 0 Z'],
    ),
  },
  // Winter wood with a stag
  {
    ground: 'w',
    print: layer(['.s', 'M-0.3 0.5 C-0.2 0.2 0.3 0.2 0 -0.3 L0.1 -0.3 C0.5 0.16 0.1 0.24 0.06 0.5 Z']),
    back: layer(['w', disc(0.3, -0.9, 0.2)], ['s', box(0.29, -0.7, 0.02, 0.7, 0.004)], ['.s', disc(0.24, -0.94, 0.04)], ['.s', disc(0.36, -0.84, 0.03)], fir(-0.76, 0.86, 0.2, true), fir(-0.4, 1.04, 0.22, true), fir(0.76, 0.96, 0.21, true), ['s', 'M-0.93 0 C-0.6 -0.2 0.4 -0.24 0.93 0 Z']),
    middle: layer(
      ['n', 'M-0.3 0 L-0.28 -0.3 C-0.36 -0.42 -0.3 -0.56 -0.14 -0.56 L0.12 -0.55 C0.2 -0.6 0.2 -0.7 0.24 -0.78 L0.2 -0.86 L0.29 -0.83 L0.38 -0.88 L0.37 -0.79 L0.5 -0.7 C0.5 -0.64 0.44 -0.64 0.36 -0.66 C0.36 -0.54 0.34 -0.4 0.26 -0.32 L0.28 0 L0.21 0 L0.18 -0.28 L-0.16 -0.28 L-0.2 -0.16 L-0.22 0 Z'],
      ['o', 'M0.26 -0.82 C0.1 -0.86 0.02 -0.96 0.04 -1.12 L0.08 -1.12 C0.08 -1.04 0.1 -1 0.14 -0.96 L0.13 -1.12 L0.17 -1.12 C0.17 -1 0.2 -0.92 0.29 -0.84 Z'],
      ['o', 'M0.32 -0.84 C0.36 -0.92 0.42 -1 0.42 -1.12 L0.46 -1.12 L0.45 -0.98 C0.5 -1.02 0.52 -1.06 0.52 -1.12 L0.56 -1.12 C0.58 -0.98 0.48 -0.86 0.36 -0.82 Z'],
      ['.w', disc(-0.3, -0.48, 0.045, 0.06)],
      ['.k', disc(0.36, -0.75, 0.02)],
      ['.k', disc(0.48, -0.68, 0.022)],
      ['.A', 'M0.2 -0.64 L0.37 -0.6 L0.35 -0.52 L0.19 -0.57 Z'],
      ['.w', disc(-0.12, -0.5, 0.02)],
      ['.w', disc(-0.02, -0.46, 0.02)],
      ['.w', disc(-0.16, -0.42, 0.02)],
      fir(-0.72, 0.5, 0.17, true),
      fir(0.72, 0.42, 0.15, true),
    ),
    front: layer(
      ['w', 'M-0.93 0 L-0.93 -0.14 C-0.7 -0.24 -0.5 -0.06 -0.24 -0.08 C0 -0.1 0.1 -0.2 0.36 -0.18 C0.6 -0.16 0.8 -0.24 0.93 -0.12 L0.93 0 Z'],
      ['B', 'M-0.66 -0.06 C-0.7 -0.2 -0.6 -0.26 -0.52 -0.24 C-0.48 -0.34 -0.34 -0.34 -0.32 -0.24 L-0.26 -0.22 L-0.32 -0.19 C-0.34 -0.08 -0.44 -0.04 -0.52 -0.04 Z'],
      ['.w', disc(-0.4, -0.25, 0.018)],
    ),
  },
  // Dinosaurs
  {
    ground: 'o',
    print: layer(['.s', 'M0.3 0.02 C0.6 -0.04 0.8 0.08 0.7 0.18 C0.5 0.26 0.2 0.18 0.3 0.02 Z']),
    back: layer(
      ['n', poly(-0.3, 0, 0.08, -0.72, 0.28, -0.72, 0.7, 0)],
      ['r', 'M0.06 -0.7 C0.02 -0.92 0.12 -0.88 0.12 -1.06 C0.2 -0.96 0.22 -1.02 0.26 -1.14 C0.34 -0.98 0.32 -0.84 0.3 -0.7 L0.34 -0.5 L0.24 -0.58 L0.18 -0.4 L0.12 -0.58 L0.02 -0.52 Z'],
      ['.y', 'M0.12 -0.7 C0.12 -0.82 0.16 -0.84 0.18 -0.92 C0.24 -0.84 0.26 -0.8 0.24 -0.7 Z'],
      tree(-0.78, 0.5, 0.16, 'e'),
      tree(0.82, 0.4, 0.14, 'e'),
    ),
    middle: layer(
      ['g', 'M-0.94 -0.26 C-0.8 -0.16 -0.7 -0.24 -0.56 -0.4 C-0.4 -0.56 -0.1 -0.56 0.02 -0.44 C0.08 -0.38 0.1 -0.5 0.08 -0.66 C0.06 -0.86 0.08 -1.06 0.28 -1.06 C0.46 -1.06 0.5 -0.96 0.46 -0.9 C0.42 -0.86 0.3 -0.88 0.27 -0.84 C0.22 -0.74 0.3 -0.42 0.2 -0.26 C0.17 -0.2 0.16 -0.18 0.16 -0.14 L0.16 0 L0.04 0 L0 -0.14 L-0.34 -0.14 L-0.36 0 L-0.5 0 L-0.5 -0.2 C-0.64 -0.08 -0.86 -0.1 -0.94 -0.26 Z'],
      ['.e', disc(-0.36, -0.42, 0.05)],
      ['.e', disc(-0.2, -0.36, 0.05)],
      ['.e', disc(-0.06, -0.42, 0.04)],
      ['.e', disc(-0.46, -0.3, 0.04)],
      ['.k', disc(0.34, -0.98, 0.025)],
      ['A', 'M0.44 0 L0.46 -0.2 C0.42 -0.3 0.46 -0.44 0.56 -0.46 C0.54 -0.6 0.62 -0.68 0.74 -0.66 C0.86 -0.66 0.94 -0.6 0.92 -0.52 L0.76 -0.5 L0.9 -0.44 C0.88 -0.38 0.78 -0.38 0.72 -0.4 C0.74 -0.3 0.72 -0.2 0.66 -0.16 L0.68 0 L0.58 0 L0.56 -0.12 L0.52 0 Z'],
      ['.w', disc(0.72, -0.58, 0.028)],
      ['.k', disc(0.73, -0.58, 0.014)],
    ),
    front: layer(
      ...[-0.84, -0.6, 0.2, 0.86].flatMap((x, k): Row[] =>
        [-60, -25, 10, 45].map((turn, i): Row => {
          const a = ((turn - 90 + k * 4) * Math.PI) / 180;
          const long = 0.26 - Math.abs(i - 1.5) * 0.03;
          const [tx, ty] = [x + Math.cos(a) * long, Math.sin(a) * long];
          return [i % 2 ? 'g' : 'e', `M${x - 0.03} 0 Q${(x + tx) / 2 - 0.05} ${ty * 0.7} ${tx} ${ty} Q${(x + tx) / 2 + 0.05} ${ty * 0.45} ${x + 0.03} 0 Z`];
        }),
      ),
      ['w', disc(-0.24, -0.09, 0.075, 0.095)],
      ['w', disc(-0.1, -0.08, 0.07, 0.09)],
      ['.B', disc(-0.25, -0.11, 0.02)],
      ['.B', disc(-0.1, -0.07, 0.02)],
    ),
  },
  // Garden of giant flowers
  {
    ground: 'g',
    print: layer(['.e', disc(-0.5, 0.2, 0.1, 0.04)], ['.e', disc(0.5, 0.3, 0.12, 0.04)], ['.p', disc(0.1, 0.1, 0.04, 0.025)]),
    back: layer(flower(-0.64, 0.82, 0.24, 'p'), flower(0, 1.04, 0.28, 'A'), flower(0.66, 0.76, 0.24, 'v'), ['e', 'M-0.93 0 L-0.93 -0.16 Q-0.6 -0.34 -0.3 -0.14 Q0 -0.34 0.34 -0.14 Q0.6 -0.32 0.93 -0.14 L0.93 0 Z']),
    middle: layer(
      ['w', 'M-0.1 0 C-0.04 -0.12 -0.08 -0.24 -0.1 -0.34 L0.12 -0.34 C0.1 -0.24 0.08 -0.12 0.14 0 Z'],
      ['r', 'M-0.36 -0.3 C-0.36 -0.62 0.38 -0.62 0.38 -0.3 C0.2 -0.24 -0.18 -0.24 -0.36 -0.3 Z'],
      ['.w', disc(-0.16, -0.42, 0.06, 0.05)],
      ['.w', disc(0.08, -0.47, 0.05, 0.04)],
      ['.w', disc(0.24, -0.36, 0.045, 0.04)],
      ['.k', 'M-0.03 0 L-0.03 -0.13 Q0.02 -0.2 0.07 -0.13 L0.07 0 Z'],
      ['s', box(0.62, -0.3, 0.016, 0.3, 0.004)],
      ['B', 'M0.62 -0.4 C0.5 -0.66 0.34 -0.6 0.36 -0.46 C0.38 -0.36 0.52 -0.34 0.62 -0.38 C0.5 -0.32 0.46 -0.2 0.54 -0.18 C0.62 -0.18 0.64 -0.3 0.63 -0.38 C0.64 -0.3 0.68 -0.18 0.76 -0.2 C0.82 -0.24 0.76 -0.34 0.64 -0.38 C0.76 -0.36 0.88 -0.4 0.88 -0.5 C0.88 -0.62 0.72 -0.64 0.63 -0.4 Z'],
      ['.k', disc(0.626, -0.38, 0.018, 0.1)],
      ['.y', disc(0.47, -0.48, 0.035)],
      ['.y', disc(0.78, -0.5, 0.035)],
    ),
    front: layer(
      ['g', 'M-0.93 0 L-0.9 -0.18 L-0.82 -0.06 L-0.74 -0.22 L-0.66 -0.06 L-0.56 -0.16 L-0.5 0 Z'],
      ['g', 'M0.4 0 L0.46 -0.16 L0.54 -0.05 L0.64 -0.22 L0.72 -0.06 L0.82 -0.18 L0.93 0 Z'],
      // Snail
      ['y', 'M-0.5 0 C-0.46 -0.08 -0.3 -0.08 -0.1 -0.07 C-0.06 -0.12 -0.08 -0.24 0 -0.26 C0.08 -0.27 0.1 -0.2 0.07 -0.12 C0.05 -0.04 0 0 -0.1 0 Z'],
      ['o', disc(-0.24, -0.2, 0.15)],
      ['.y', disc(-0.24, -0.19, 0.1)],
      ['.o', disc(-0.22, -0.18, 0.055)],
      ['y', poly(0, -0.24, -0.02, -0.36, 0, -0.36, 0.02, -0.24)],
      ['y', poly(0.05, -0.24, 0.08, -0.35, 0.1, -0.34, 0.07, -0.23)],
      ['k', disc(-0.01, -0.37, 0.02)],
      ['k', disc(0.09, -0.35, 0.02)],
    ),
  },
  // Balloons over the mountains
  {
    ground: 'g',
    print: layer(['.b', 'M-0.2 -0.3 C0.1 0 -0.4 0.2 -0.1 0.5 L0.12 0.5 C-0.14 0.2 0.3 0 -0.08 -0.3 Z']),
    back: layer(
      ['v', poly(-0.93, 0, -0.93, -0.2, -0.6, -0.74, -0.3, -0.3, 0.02, -0.92, 0.36, -0.34, 0.62, -0.68, 0.93, -0.2, 0.93, 0)],
      ['.w', poly(-0.6, -0.74, -0.48, -0.57, -0.56, -0.6, -0.62, -0.52, -0.68, -0.61)],
      ['.w', poly(0.02, -0.92, 0.15, -0.7, 0.06, -0.74, 0, -0.64, -0.06, -0.74, -0.12, -0.7)],
      ['.w', poly(0.62, -0.68, 0.72, -0.55, 0.64, -0.57, 0.58, -0.5, 0.54, -0.57)],
    ),
    middle: layer(
      ...([[-0.44, -0.9, 0.27, 'A'], [0.46, -0.72, 0.23, 'B']] as const).flatMap(([x, y, r, color]): Row[] => [
        ['s', box(x - 0.01, y + r * 1.9, 0.02, -(y + r * 1.9), 0.004)],
        ['k', poly(x - r * 0.36, y + r * 1.02, x - r * 0.2, y + r * 1.6, x - r * 0.16, y + r * 1.6, x - r * 0.26, y + r * 1.02)],
        ['k', poly(x + r * 0.36, y + r * 1.02, x + r * 0.2, y + r * 1.6, x + r * 0.16, y + r * 1.6, x + r * 0.26, y + r * 1.02)],
        [color, `M${x} ${y - r} C${x + r * 1.35} ${y - r} ${x + r * 1.1} ${y + r * 0.45} ${x + r * 0.36} ${y + r * 1.1} L${x - r * 0.36} ${y + r * 1.1} C${x - r * 1.1} ${y + r * 0.45} ${x - r * 1.35} ${y - r} ${x} ${y - r} Z`],
        ['.w', `M${x} ${y - r} C${x + r * 0.62} ${y - r} ${x + r * 0.5} ${y + r * 0.45} ${x + r * 0.16} ${y + r * 1.1} L${x - r * 0.16} ${y + r * 1.1} C${x - r * 0.5} ${y + r * 0.45} ${x - r * 0.62} ${y - r} ${x} ${y - r} Z`],
        [color === 'A' ? '.B' : '.A', `M${x} ${y - r} C${x + r * 0.24} ${y - r} ${x + r * 0.2} ${y + r * 0.45} ${x + r * 0.07} ${y + r * 1.1} L${x - r * 0.07} ${y + r * 1.1} C${x - r * 0.2} ${y + r * 0.45} ${x - r * 0.24} ${y - r} ${x} ${y - r} Z`],
        ['n', box(x - r * 0.26, y + r * 1.56, r * 0.52, r * 0.38, 0.02)],
      ]),
      cloud(0.02, -0.4, 0.13),
    ),
    front: layer(fir(-0.8, 0.44, 0.14), fir(-0.56, 0.32, 0.11), fir(0.84, 0.4, 0.13), ['r', box(0.36, -0.2, 0.26, 0.2, 0.005)], ['k', poly(0.32, -0.19, 0.49, -0.34, 0.66, -0.19)], ['.w', box(0.46, -0.13, 0.07, 0.13, 0.005)], ['e', 'M-0.93 0 C-0.7 -0.12 -0.4 -0.1 -0.2 0 Z'], ['e', 'M0.2 0 C0.5 -0.08 0.8 -0.12 0.93 0 Z']),
  },
];

// ── The book ────────────────────────────────────────────────────────────────

interface Look {
  ctx: Ctx;
  ink: Record<Role, string>;
  bright: Role[];
  light: string;
  dark: string;
  shade: string;
  skins: string[];
  hairs: string[];
}

interface Tones {
  a: Role;
  b: Role;
}

/** How far the outer ends of a layer stand back from its middle fold. */
const FOLD = 0.1;

const inkOf = (look: Look, tones: Tones, color: Part['color']) => look.ink[color === 'A' ? tones.a : color === 'B' ? tones.b : color];

/** Draw both halves of a folded piece; `paint` gets how dark this half is. */
function folded(ctx: Ctx, paint: (dim: number) => void) {
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(side < 0 ? -2 : 0, -3, 2, 4);
    ctx.clip();
    ctx.transform(1, side < 0 ? FOLD : -FOLD, 0, 1, 0, 0);
    paint(side < 0 ? 0 : 0.16);
    ctx.restore();
  }
}

function standLayer(look: Look, parts: Layer, tones: Tones, at: { y: number; width: number; tall: number }, px: number) {
  const { ctx, light, dark, shade } = look;
  const solids = parts.filter(({ solid }) => solid);
  const every = (action: (part: Part) => void, list: readonly Part[]) => {
    for (const part of list) {
      ctx.beginPath();
      part.trace(ctx);
      action(part);
    }
  };
  ctx.save();
  ctx.translate(0, at.y);
  // Contact shadow that falls back over the page
  ctx.fillStyle = withAlpha(shade, 0.26);
  ctx.beginPath();
  const reach = at.width * 0.9;
  ctx.moveTo(-reach, -reach * FOLD);
  ctx.lineTo(0, 0.01);
  ctx.lineTo(reach, -reach * FOLD);
  ctx.lineTo(Math.min(reach + 0.02, 0.84), -reach * FOLD - 0.1);
  ctx.lineTo(0.08, -0.13);
  ctx.lineTo(-reach + 0.12, -reach * FOLD - 0.1);
  ctx.fill();
  ctx.scale(at.width, at.tall);
  // Glued feet
  ctx.fillStyle = lerpColor(light, dark, 0.12);
  for (const x of [-0.6, 0.48]) {
    ctx.beginPath();
    ctx.moveTo(x, -Math.abs(x) * FOLD);
    ctx.lineTo(x + 0.12, -Math.abs(x + 0.12) * FOLD);
    ctx.lineTo(x + 0.14, 0.05 - Math.abs(x) * FOLD);
    ctx.lineTo(x - 0.02, 0.05 - Math.abs(x) * FOLD);
    ctx.fill();
  }
  ctx.lineJoin = 'round';
  folded(ctx, (dim) => {
    // Card has a pale cut edge with a dark line round it.
    for (const [color, width] of [[lerpColor(dark, light, 0.16), Math.max(0.034, 2.6 / px)], [lerpColor(light, dark, 0.04 + dim), Math.max(0.02, 1.4 / px)]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      every(() => ctx.stroke(), solids);
    }
    every(({ color, solid }) => {
      ctx.fillStyle = lerpColor(inkOf(look, tones, color), dark, dim);
      ctx.fill();
      if (!solid) return;
      ctx.strokeStyle = withAlpha(dark, 0.4);
      ctx.lineWidth = Math.max(0.006, 0.6 / px);
      ctx.stroke();
    }, parts);
  });
  ctx.restore();
}

/** Half a page: the front edge rises at the fold and sinks towards the side. */
function tracePage(ctx: Ctx, side: number, grow = 0) {
  ctx.moveTo(0, -0.33 - grow * 0.4);
  ctx.bezierCurveTo(side * 0.2, -0.37 - grow * 0.4, side * 0.5, -0.36 - grow * 0.4, side * (0.82 + grow), -0.33 - grow * 0.4);
  ctx.lineTo(side * (1 + grow), 0.42 + grow * 0.5);
  ctx.bezierCurveTo(side * 0.6, 0.36 + grow * 0.5, side * 0.16, 0.36 + grow * 0.5, 0, 0.44 + grow * 0.5);
  ctx.closePath();
}

function drawBook(look: Look, scene: Scene, tones: Tones, cover: Role, tall: number, tabs: number, px: number) {
  const { ctx, light, dark, shade, ink } = look;
  const board = ink[cover];
  // Cover and its shadow
  ctx.fillStyle = withAlpha(shade, 0.34);
  ctx.beginPath();
  ctx.moveTo(-0.84, -0.32);
  ctx.lineTo(0.94, -0.3);
  ctx.lineTo(1.16, 0.56);
  ctx.lineTo(-1.02, 0.58);
  ctx.fill();
  for (const [color, drop] of [[lerpColor(board, dark, 0.45), 0.045], [board, 0]] as const) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(-0.86, -0.38 + drop);
    ctx.lineTo(0.86, -0.38 + drop);
    ctx.lineTo(1.07, 0.46 + drop);
    ctx.lineTo(0.05, 0.5 + drop);
    ctx.lineTo(-0.05, 0.5 + drop);
    ctx.lineTo(-1.07, 0.46 + drop);
    ctx.closePath();
    ctx.fill();
  }
  // Pull tab
  if (tabs > 0.35) {
    const side = tabs > 0.68 ? 1 : -1;
    ctx.save();
    ctx.translate(side * 0.92, 0.16);
    ctx.scale(side, 1);
    ctx.fillStyle = withAlpha(shade, 0.35);
    ctx.beginPath();
    ctx.roundRect(0.02, -0.035, 0.27, 0.13, 0.05);
    ctx.fill();
    ctx.fillStyle = ink[tones.b];
    ctx.beginPath();
    ctx.roundRect(0, -0.06, 0.26, 0.13, 0.05);
    ctx.fill();
    ctx.strokeStyle = contrastingColor(ink[tones.b], [ink.w, ink.k], 1.8);
    ctx.lineWidth = Math.max(0.018, 1 / px);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0.1, 0.005);
    ctx.lineTo(0.21, 0.005);
    ctx.moveTo(0.17, -0.03);
    ctx.lineTo(0.21, 0.005);
    ctx.lineTo(0.17, 0.04);
    ctx.stroke();
    ctx.restore();
  }
  const ground = ink[scene.ground];
  for (const side of [-1, 1]) {
    // Stack of thick pages
    for (let i = 3; i > 0; i--) {
      ctx.save();
      ctx.translate(side * i * 0.007, i * 0.016);
      ctx.beginPath();
      tracePage(ctx, side);
      ctx.fillStyle = lerpColor(light, dark, i % 2 ? 0.22 : 0.05);
      ctx.fill();
      ctx.restore();
    }
    ctx.beginPath();
    tracePage(ctx, side);
    ctx.fillStyle = lerpColor(light, dark, 0.03);
    ctx.fill();
    ctx.save();
    ctx.scale(0.955, 0.93);
    ctx.beginPath();
    tracePage(ctx, side);
    ctx.fillStyle = lerpColor(ground, light, 0.25);
    ctx.fill();
    ctx.clip();
    for (const { color, trace } of scene.print) {
      ctx.fillStyle = lerpColor(inkOf(look, tones, color), light, 0.15);
      ctx.beginPath();
      trace(ctx);
      ctx.fill();
    }
    const fold = ctx.createLinearGradient(0, 0, side * 0.42, 0);
    fold.addColorStop(0, withAlpha(shade, 0.42));
    fold.addColorStop(1, withAlpha(shade, 0));
    ctx.fillStyle = fold;
    ctx.fillRect(side < 0 ? -0.42 : 0, -0.5, 0.42, 1.1);
    ctx.restore();
  }
  // Slits that the layers go through
  ctx.strokeStyle = withAlpha(dark, 0.7);
  ctx.lineWidth = Math.max(0.01, 0.8 / px);
  ctx.beginPath();
  for (const [y, w] of [[-0.22, 0.8], [0.0, 0.88], [0.22, 0.95]] as const) {
    ctx.moveTo(-w * 0.9, y - FOLD * 0.8 + 0.01);
    ctx.lineTo(0, y + 0.012);
    ctx.lineTo(w * 0.9, y - FOLD * 0.8 + 0.01);
  }
  ctx.stroke();
  standLayer(look, scene.back, tones, { y: -0.22, width: 0.84, tall: 0.84 * tall }, px);
  standLayer(look, scene.middle, tones, { y: 0.0, width: 0.92, tall: 0.86 * tall }, px);
  standLayer(look, scene.front, tones, { y: 0.24, width: 0.98, tall: 0.9 * tall }, px);
}

/** A book that is just being opened or closed: the scene is squeezed between the covers. */
function drawHalfClosed(look: Look, scene: Scene, tones: Tones, cover: Role, tall: number, px: number) {
  const { ctx, light, dark, shade, ink } = look;
  const board = ink[cover];
  const wing = (side: number, points: readonly (readonly [number, number])[], color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    points.forEach(([x, y]) => ctx.lineTo(side * x, y));
    ctx.closePath();
    ctx.fill();
  };
  ctx.fillStyle = withAlpha(shade, 0.34);
  ctx.beginPath();
  ctx.ellipse(0.08, 0.4, 0.8, 0.14, 0, 0, TAU);
  ctx.fill();
  for (const side of [-1, 1]) {
    // Inside of the back half of each cover
    wing(side, [[0, 0.12], [0.62, -0.72], [0.66, -0.7], [0.02, 0.16]], lerpColor(board, dark, 0.4));
    wing(side, [[0, 0.12], [0.6, -0.7], [0.72, -0.44], [0, 0.44]], lerpColor(ink[scene.ground], side < 0 ? light : dark, 0.22));
  }
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(0, 0.44);
  ctx.lineTo(-0.72, -0.44);
  ctx.lineTo(-0.72, -1.6);
  ctx.lineTo(0.72, -1.6);
  ctx.lineTo(0.72, -0.44);
  ctx.clip();
  ctx.translate(0, 0.02);
  ctx.scale(0.52, 0.92);
  standLayer(look, scene.back, tones, { y: 0, width: 0.84, tall: 0.8 * tall }, px);
  ctx.translate(0, 0.14);
  standLayer(look, scene.middle, tones, { y: 0, width: 0.92, tall: 0.84 * tall }, px);
  ctx.translate(0, 0.14);
  standLayer(look, scene.front, tones, { y: 0, width: 0.8, tall: 0.86 * tall }, px);
  ctx.restore();
  for (const side of [-1, 1]) {
    // Front edges of the pages and the cover
    wing(side, [[0, 0.46], [0.72, -0.46], [0.8, -0.42], [0.02, 0.54]], lerpColor(light, dark, side < 0 ? 0.04 : 0.16));
    ctx.strokeStyle = lerpColor(light, dark, 0.4);
    ctx.lineWidth = Math.max(0.006, 0.6 / px);
    ctx.beginPath();
    for (const t of [0.33, 0.66]) {
      ctx.moveTo(side * 0.01 * t, 0.46 + 0.08 * t);
      ctx.lineTo(side * (0.72 + 0.08 * t), -0.46 + 0.04 * t);
    }
    ctx.stroke();
    wing(side, [[0, 0.54], [0.8, -0.44], [0.86, -0.4], [0.04, 0.6], [0, 0.6]], board);
  }
}

// ── Readers ─────────────────────────────────────────────────────────────────

/** Someone looks over the edge of the book. Drawn before the book, which hides the lower half. */
function drawReader(look: Look, x: number, y: number, side: number, rand: Rand) {
  const { ctx, ink, dark, light } = look;
  const [kind, skinRoll, hairRoll, shirtRoll, style] = rolls(rand, 5);
  const oval = (color: string, cx: number, cy: number, rx: number, ry: number, turn = 0) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, turn, 0, TAU);
    ctx.fill();
  };
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(-side, 1);
  const eyes = (color: string, gap: number, ey: number, r: number) => {
    oval(color, 0.045 - gap, ey, r, r * 1.3);
    oval(color, 0.045 + gap, ey, r, r * 1.3);
  };
  if (kind < 0.62) {
    const skin = pick(look.skins, skinRoll);
    const hair = contrastingColor(skin, [pick(look.hairs, hairRoll), ink.k, ink.y, ink.w], 1.4);
    const shirt = contrastingColor(skin, [ink[pick(look.bright, shirtRoll)], ink.b, ink.k, ink.w], 1.7);
    // Body and an arm on the table
    ctx.fillStyle = shirt;
    ctx.beginPath();
    ctx.moveTo(-0.28, 0.62);
    ctx.bezierCurveTo(-0.3, 0.3, -0.2, 0.2, -0.02, 0.18);
    ctx.bezierCurveTo(0.18, 0.2, 0.26, 0.3, 0.26, 0.62);
    ctx.fill();
    oval(skin, 0, 0.17, 0.07, 0.08);
    if (style > 0.5) {
      // Long hair behind the head
      oval(hair, -0.02, 0.05, 0.215, 0.25);
    }
    oval(skin, 0, -0.02, 0.185, 0.195);
    oval(skin, -0.17, 0, 0.045, 0.05);
    ctx.fillStyle = hair;
    ctx.beginPath();
    ctx.moveTo(-0.2, 0.02);
    ctx.bezierCurveTo(-0.26, -0.28, 0.24, -0.34, 0.2, -0.04);
    ctx.bezierCurveTo(0.12, -0.1, 0.06, -0.13, 0.02, -0.15);
    ctx.bezierCurveTo(-0.04, -0.1, -0.12, -0.08, -0.15, 0.02);
    ctx.closePath();
    ctx.fill();
    if (style < 0.25) oval(hair, -0.06, -0.26, 0.075, 0.07);
    const line = contrastingColor(skin, [dark, light], 3);
    eyes(line, 0.065, 0.0, 0.018);
    ctx.strokeStyle = line;
    ctx.lineWidth = 0.016;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(0.05, 0.05, 0.055, 0.25, Math.PI - 0.25);
    ctx.stroke();
    oval(withAlpha(ink.r, 0.35), -0.06, 0.065, 0.032, 0.024);
    oval(withAlpha(ink.r, 0.35), 0.15, 0.065, 0.028, 0.024);
  } else {
    // A cat or a teddy bear
    const cat = kind < 0.84;
    const fur = cat ? pick([ink.k, ink.o, ink.w, ink.n], hairRoll) : pick([ink.n, ink.o, ink.y], hairRoll);
    const inner = contrastingColor(fur, [cat ? ink.p : ink.y, ink.w, ink.k], 1.4);
    oval(fur, 0, 0.4, 0.24, 0.28);
    if (cat) {
      for (const ear of [-1, 1]) {
        ctx.fillStyle = fur;
        ctx.beginPath();
        ctx.moveTo(ear * 0.19, 0);
        ctx.lineTo(ear * 0.19, -0.29);
        ctx.lineTo(ear * 0.02, -0.15);
        ctx.fill();
        ctx.fillStyle = inner;
        ctx.beginPath();
        ctx.moveTo(ear * 0.155, -0.1);
        ctx.lineTo(ear * 0.16, -0.225);
        ctx.lineTo(ear * 0.07, -0.14);
        ctx.fill();
      }
    } else {
      for (const ear of [-1, 1]) {
        oval(fur, ear * 0.16, -0.16, 0.08, 0.08);
        oval(inner, ear * 0.16, -0.16, 0.042, 0.042);
      }
    }
    oval(fur, 0, 0, 0.21, 0.18);
    oval(inner, 0.05, 0.065, 0.085, 0.06);
    const eye = contrastingColor(fur, [cat ? ink.y : ink.k, ink.k, ink.w], 2);
    eyes(eye, 0.085, -0.03, cat ? 0.03 : 0.022);
    if (cat) eyes(contrastingColor(eye, [ink.k, ink.w], 2), 0.085, -0.03, 0.013);
    oval(contrastingColor(inner, [ink.k, ink.r, ink.w], 1.8), 0.05, 0.04, 0.026, 0.018);
  }
  ctx.restore();
}

/** Small things to play and draw with lie between the books. */
function drawFiller(look: Look, rand: Rand, r: number) {
  const { ctx, ink, light, dark, shade } = look;
  const [kind, tone, second, turn] = rolls(rand, 4);
  const color = ink[pick(look.bright, tone)];
  const other = contrastingColor(color, [ink[pick(look.bright, second)], ink.w, ink.k], 1.3);
  ctx.rotate(turn * TAU);
  ctx.scale(r, r);
  const [sx, sy] = [Math.cos(-turn * TAU + 1) * 0.12, Math.sin(-turn * TAU + 1) * 0.12];
  if (kind < 0.5) {
    // Pencil
    const long = (fill: string, x: number, w: number, dx = 0, dy = 0) => {
      ctx.fillStyle = fill;
      ctx.fillRect(x + dx, -0.12 + dy, w, 0.24);
    };
    ctx.fillStyle = withAlpha(shade, 0.3);
    ctx.fillRect(-0.95 + sx, -0.12 + sy, 1.7, 0.24);
    long(color, -0.7, 1.35);
    ctx.fillStyle = lerpColor(color, light, 0.45);
    ctx.fillRect(-0.7, -0.12, 1.35, 0.08);
    ctx.fillStyle = lerpColor(color, dark, 0.25);
    ctx.fillRect(-0.7, 0.05, 1.35, 0.07);
    long(lerpColor(light, dark, 0.3), -0.82, 0.13);
    ctx.fillStyle = ink.p;
    ctx.beginPath();
    ctx.roundRect(-0.96, -0.12, 0.16, 0.24, [0.08, 0, 0, 0.08]);
    ctx.fill();
    ctx.fillStyle = lerpColor(ink.y, light, 0.5);
    ctx.beginPath();
    ctx.moveTo(0.65, -0.12);
    ctx.lineTo(1, 0);
    ctx.lineTo(0.65, 0.12);
    ctx.fill();
    ctx.fillStyle = lerpColor(color, dark, 0.2);
    ctx.beginPath();
    ctx.moveTo(0.88, -0.042);
    ctx.lineTo(1, 0);
    ctx.lineTo(0.88, 0.042);
    ctx.fill();
  } else if (kind < 0.78) {
    // Paper star
    const star = (fill: string, dx: number, dy: number, s: number) => {
      ctx.fillStyle = fill;
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * TAU - Math.PI / 2;
        const q = (i % 2 ? 0.27 : 0.62) * s;
        ctx.lineTo(Math.cos(a) * q + dx, Math.sin(a) * q + dy);
      }
      ctx.closePath();
      ctx.fill();
    };
    star(withAlpha(shade, 0.3), sx, sy, 1);
    star(lerpColor(color, dark, 0.35), 0, 0, 1.08);
    star(color, 0, 0, 1);
    star(lerpColor(color, light, 0.35), 0, 0, 0.55);
  } else {
    // Wooden block
    ctx.fillStyle = withAlpha(shade, 0.3);
    ctx.fillRect(-0.45 + sx, -0.45 + sy, 0.9, 0.9);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(-0.45, -0.45, 0.9, 0.9, 0.1);
    ctx.fill();
    ctx.fillStyle = ink.w;
    ctx.fillRect(-0.32, -0.32, 0.64, 0.64);
    ctx.fillStyle = other === ink.w ? ink.k : other;
    ctx.beginPath();
    if (second < 0.5) ctx.arc(0, 0, 0.2, 0, TAU);
    else {
      ctx.moveTo(0, -0.22);
      ctx.lineTo(0.23, 0.18);
      ctx.lineTo(-0.23, 0.18);
    }
    ctx.fill();
  }
}

/** Half the width of a book, as a share of the canvas's short side. */
const BOOK = 0.262;

// scheme-mode: semantic — bg for the table, all foreground colours and their tints for paper, covers and readers
export const popUpBookSpreads: PatternGenerator = {
  name: 'pop-up-book-spreads',
  displayName: 'Pop-up Book Spreads',
  description:
    'Open pop-up books from which folded paper scenes rise: castle, jungle tiger, sailing ship, circus, city, dragon, rocket and dinosaurs, with pull tabs, layers and children, cats and bears who peek in. Paper craft, fairy tale, reading.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bookSize = getParam(options, paramDefs, 'bookSize');
    const tallness = getParam(options, paramDefs, 'height');
    const scenes = Math.round(getParam(options, paramDefs, 'scenes'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const all = [bg, ...fgColors];
    const light = all.reduce((best, color) => (luminance(color) > luminance(best) ? color : best));
    const deepest = all.reduce((best, color) => (luminance(color) < luminance(best) ? color : best));
    const dark = contrastRatio(light, deepest) < 4 ? lerpColor(deepest, '#000000', 0.68) : deepest;
    const night = contrastRatio(bg, light) > contrastRatio(bg, dark);
    const ink = inks(all, light, dark);
    const natural = fgColors.length > 2 && hasWarmth(fgColors);
    const look: Look = {
      ctx,
      ink,
      bright: ['r', 'y', 'g', 'b', 'o', 'p', 'v'],
      light,
      dark,
      shade: lerpColor(dark, '#000000', night ? 0.6 : 0),
      skins: natural ? ['#f2c9a5', '#d99f6c', '#a8683c', '#6f4327'] : [0.12, 0.3, 0.5].map((t) => lerpColor(light, dark, t)),
      hairs: [ink.k, ink.n, ink.o, ink.y],
    };
    const places = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;
    // Tiny books get larger, and fewer, so their scenes stay readable.
    const size = BOOK * bookSize * Math.max(1, Math.min(1.5, 80 / (unit * BOOK)));
    const px = unit * size;
    const [stepX, stepY] = [2.62 * size, (1.02 + 0.44 * tallness) * size];
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [startX, startY, startScene] = rolls(places(0), 3);
    const order = Array.from({ length: SCENES.length }, (_, i) => i)
      .map((i) => ({ i, at: places(3, i)() }))
      .sort((a, b) => a.at - b.at)
      .map(({ i }) => i)
      .slice(0, scenes);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    // Rug with broad stripes and a row of dots
    const stripe = 0.34;
    const [soft, softer] = [lerpColor(bg, night ? light : dark, 0.07), lerpColor(bg, night ? light : dark, 0.13)];
    for (let i = -Math.ceil(halfY / stripe) - 1; i <= halfY / stripe + 1; i++) {
      const y = i * stripe;
      ctx.fillStyle = soft;
      ctx.fillRect(-halfX, y, halfX * 2, stripe * 0.5);
      ctx.fillStyle = softer;
      ctx.fillRect(-halfX, y + stripe * 0.06, halfX * 2, 0.005);
      ctx.fillRect(-halfX, y + stripe * 0.42, halfX * 2, 0.005);
      ctx.beginPath();
      for (let x = Math.floor(-halfX / 0.07) * 0.07; x < halfX; x += 0.07) {
        ctx.moveTo(x, y + stripe * 0.16);
        ctx.lineTo(x + 0.02, y + stripe * 0.24);
        ctx.lineTo(x, y + stripe * 0.32);
        ctx.lineTo(x - 0.02, y + stripe * 0.24);
      }
      ctx.fill();
    }

    const rowsBack = Math.ceil(halfY / stepY) + 2;
    const cols = Math.ceil(halfX / stepX) + 2;
    for (let row = -rowsBack; row <= rowsBack; row++) {
      for (let col = -cols; col <= cols; col++) {
        const own = places(1, row, col);
        const [dx, dy, a, b, cover, tabs, half, reader, where, second] = rolls(own, 10);
        const x = (col + (row & 1) * 0.5 + startX * 0.5 - 0.25 + (dx - 0.5) * 0.08) * stepX;
        const y = (row + 0.35 + (startY - 0.5) * 0.4 + (dy - 0.5) * 0.12) * stepY;
        if (Math.abs(x) > halfX + size * 1.5 || y < -halfY - size * 0.8 || y > halfY + size * 1.6 * tallness) continue;
        // Neighbours never show the same scene.
        const index = (((col + row * (order.length < 7 ? 2 : 3) + Math.floor(startScene * 12)) % order.length) + order.length) % order.length;
        const scene = SCENES[order[index]];
        const taken = new Set<Role>([scene.ground]);
        const free = (roll: number) => {
          const list = look.bright.filter((role) => !taken.has(role));
          const role = pick(list, roll);
          taken.add(role);
          return role;
        };
        const tones: Tones = { a: free(a), b: free(b) };
        const jacket = free(cover);
        ctx.save();
        ctx.translate(x, y);
        for (const [filler, fx, fy] of [[1, -1.32, 0.3], [2, 1.28, -0.18]] as const) {
          ctx.save();
          const place = places(2, row, col, filler);
          const [ox, oy] = rolls(place, 2);
          ctx.translate((fx + (ox - 0.5) * 0.12) * size, (fy + (oy - 0.5) * 0.3) * size);
          if (px > 40) drawFiller(look, place, size * 0.15);
          ctx.restore();
        }
        ctx.scale(size, size);
        const closing = half < 0.13;
        if (!closing && reader < 0.62) drawReader(look, (where < 0.5 ? -1 : 1) * 1.0, -0.36, where < 0.5 ? -1 : 1, own);
        else rolls(own, 5);
        if (!closing && second < 0.2) drawReader(look, (where < 0.5 ? 1 : -1) * 1.02, -0.32, where < 0.5 ? 1 : -1, own);
        ctx.rotate((dx - 0.5) * 0.07);
        if (closing) drawHalfClosed(look, scene, tones, jacket, tallness, px);
        else drawBook(look, scene, tones, jacket, tallness, tabs, px);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
