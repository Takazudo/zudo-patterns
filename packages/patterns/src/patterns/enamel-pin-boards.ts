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
import { forkPlaces, forkRand, nearestHue, tossLayout, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pinSize', label: 'Pin Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crowding', label: 'Crowding', min: 0.45, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'shine', label: 'Shine', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Trace = (ctx: Ctx) => void;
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

function enamels(all: readonly string[], light: string, dark: string): Record<Role, string> {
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

// ── Pins, in a square from -1 to 1 ──────────────────────────────────────────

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
const fan = (points: number, outer: number, inner: number, turn = -90): string[] => {
  const at = (i: number) => {
    const a = ((turn + (i * 180) / points) * Math.PI) / 180;
    const r = i % 2 === 0 ? outer : inner;
    return `${(Math.cos(a) * r).toFixed(3)} ${(Math.sin(a) * r).toFixed(3)}`;
  };
  return Array.from({ length: points * 2 }, (_, i) => `M0 0 L${at(i)} L${at(i + 1)} Z`);
};
const petals = (count: number, from: number, to: number, wide: number, turn = 0): string[] =>
  Array.from({ length: count }, (_, i) => {
    const a = (((i / count) * 360 + turn) * Math.PI) / 180;
    const at = (u: number, v: number) => `${(Math.cos(a) * u - Math.sin(a) * v).toFixed(3)} ${(Math.sin(a) * u + Math.cos(a) * v).toFixed(3)}`;
    const mid = mix(from, to, 0.6);
    return `M${at(from, -wide * 0.4)} C${at(mid, -wide * 1.2)} ${at(to, -wide)} ${at(to, 0)} C${at(to, wide)} ${at(mid, wide * 1.2)} ${at(from, wide * 0.4)} Z`;
  });

/**
 * `area` is enamel in a metal ridge, `wire` a thick enamel line, `line` a bare
 * metal line and `dot` enamel without a ridge. A and B stand for the pin's own
 * two colours.
 */
type Kind = 'area' | 'wire' | 'line' | 'dot';
interface Part {
  kind: Kind;
  color: Role | 'A' | 'B';
  width: number;
  trace: Trace;
}
type Row = readonly [color: string, data: string];
/** `A` an area, `A:0.1` a wire of that width, `-` a line, `.k` a dot. */
const pin = (rows: readonly Row[]): readonly Part[] =>
  rows.map(([code, data]) => {
    const trace = pathOf(data);
    if (code === '-') return { kind: 'line', color: 'k', width: 0, trace };
    if (code[0] === '.') return { kind: 'dot', color: code[1] as Part['color'], width: 0, trace };
    const width = Number(code.slice(2) || 0);
    return { kind: width > 0 ? 'wire' : 'area', color: code[0] as Part['color'], width, trace };
  });

const HEART = 'M0 0.88 C-0.5 0.52 -0.96 0.18 -0.96 -0.3 C-0.96 -0.68 -0.68 -0.88 -0.42 -0.86 C-0.2 -0.84 -0.06 -0.7 0 -0.5 C0.06 -0.7 0.2 -0.84 0.42 -0.86 C0.68 -0.88 0.96 -0.68 0.96 -0.3 C0.96 0.18 0.5 0.52 0 0.88 Z';
const CLOUD = 'M-0.5 0 C-0.72 0 -0.72 -0.32 -0.5 -0.32 C-0.46 -0.6 -0.08 -0.62 0 -0.4 C0.16 -0.52 0.38 -0.4 0.34 -0.22 C0.52 -0.22 0.52 0 0.34 0 Z';
const moved = (data: string, dx: number, dy: number, sx = 1, sy = sx): string => {
  let i = 0;
  return data.replace(/-?\d+(\.\d+)?/g, (value) => (i++ % 2 === 0 ? Number(value) * sx + dx : Number(value) * sy + dy).toFixed(3));
};

const PINS: readonly (readonly Part[])[] = [
  // Sleeping moon with a star
  pin([
    ['y', 'M0.34 -0.94 C-0.5 -0.98 -0.98 -0.42 -0.92 0.16 C-0.86 0.7 -0.32 1.02 0.2 0.94 C0.52 0.88 0.74 0.7 0.88 0.46 C0.5 0.52 0.2 0.42 0.02 0.22 L0.16 0.06 L-0.12 -0.06 C-0.18 -0.44 0.02 -0.78 0.34 -0.94 Z'],
    ['-', 'M-0.52 -0.02 Q-0.4 0.12 -0.24 0.02'],
    ['-', 'M-0.34 0.5 Q-0.16 0.58 0 0.44'],
    ['.p', disc(-0.42, 0.28, 0.1)],
    ...fan(5, 0.34, 0.15).map((data): Row => ['w', moved(data, 0.58, -0.22)]),
  ]),
  // Sitting cat
  pin([
    ['A', 'M0.34 0.94 C0.96 1.02 1.06 0.46 0.78 0.2 C0.66 0.1 0.54 0.24 0.64 0.36 C0.78 0.54 0.66 0.68 0.4 0.64 Z'],
    ['A', 'M-0.52 0.95 C-0.7 0.4 -0.5 0 -0.34 -0.14 L0.34 -0.14 C0.5 0 0.7 0.4 0.52 0.95 Z'],
    ['w', 'M-0.2 0.02 C-0.06 0.1 0.06 0.1 0.2 0.02 C0.26 0.3 0.14 0.5 0 0.54 C-0.14 0.5 -0.26 0.3 -0.2 0.02 Z'],
    ['A', 'M-0.54 -0.98 L-0.2 -0.74 C-0.08 -0.78 0.08 -0.78 0.2 -0.74 L0.54 -0.98 C0.64 -0.64 0.64 -0.4 0.52 -0.2 C0.36 0.08 -0.36 0.08 -0.52 -0.2 C-0.64 -0.4 -0.64 -0.64 -0.54 -0.98 Z'],
    ['y', disc(-0.23, -0.4, 0.14)],
    ['y', disc(0.23, -0.4, 0.14)],
    ['.k', disc(-0.22, -0.4, 0.045, 0.11)],
    ['.k', disc(0.22, -0.4, 0.045, 0.11)],
    ['.p', 'M-0.07 -0.22 L0.07 -0.22 L0 -0.13 Z'],
    ['-', 'M-0.12 -0.06 Q-0.04 -0.02 0 -0.12 Q0.04 -0.02 0.12 -0.06'],
    ['-', 'M-0.14 0.94 L-0.14 0.72'],
    ['-', 'M0.14 0.94 L0.14 0.72'],
  ]),
  // Cassette
  pin([
    ['A', box(-0.98, -0.64, 1.96, 1.28, 0.12)],
    ['w', box(-0.78, -0.48, 1.56, 0.74, 0.06)],
    ['B', 'M-0.78 -0.2 L0.78 -0.2 L0.78 0 L-0.78 0 Z'],
    ['k', box(-0.5, -0.26, 1, 0.34, 0.16)],
    ['w', disc(-0.3, -0.09, 0.12)],
    ['w', disc(0.3, -0.09, 0.12)],
    ['B', 'M-0.52 0.64 L-0.4 0.38 L0.4 0.38 L0.52 0.64 Z'],
  ]),
  // Toadstool
  pin([
    ['g', 'M-0.8 0.98 L-0.72 0.6 L-0.54 0.82 L-0.4 0.52 L-0.26 0.84 L0.26 0.84 L0.42 0.5 L0.54 0.82 L0.74 0.62 L0.8 0.98 Z'],
    ['w', 'M-0.28 0.08 C-0.18 0.4 -0.26 0.66 -0.36 0.9 C-0.12 1 0.12 1 0.36 0.9 C0.26 0.66 0.18 0.4 0.28 0.08 Z'],
    ['A', 'M-0.94 0.06 C-0.94 -0.56 -0.48 -0.94 0 -0.94 C0.48 -0.94 0.94 -0.56 0.94 0.06 C0.5 0.24 -0.5 0.24 -0.94 0.06 Z'],
    ['w', disc(-0.44, -0.34, 0.18)],
    ['w', disc(0.12, -0.62, 0.15)],
    ['w', disc(0.52, -0.16, 0.16)],
    ['w', disc(0, -0.1, 0.12)],
  ]),
  // Ghost
  pin([
    ['w', 'M-0.64 0.62 C-0.72 0 -0.68 -0.94 0 -0.94 C0.68 -0.94 0.72 0 0.64 0.62 C0.62 0.9 0.5 1 0.4 0.92 C0.3 0.8 0.24 0.76 0.16 0.86 C0.06 0.98 -0.06 0.98 -0.16 0.86 C-0.24 0.76 -0.3 0.8 -0.4 0.92 C-0.5 1 -0.62 0.9 -0.64 0.62 Z'],
    ['w', 'M-0.6 -0.06 C-0.84 -0.1 -0.98 0.08 -0.88 0.22 C-0.78 0.32 -0.64 0.24 -0.58 0.18 Z'],
    ['w', 'M0.6 -0.06 C0.84 -0.1 0.98 0.08 0.88 0.22 C0.78 0.32 0.64 0.24 0.58 0.18 Z'],
    ['.k', disc(-0.22, -0.36, 0.1, 0.15)],
    ['.k', disc(0.22, -0.36, 0.1, 0.15)],
    ['.k', disc(0, -0.08, 0.09, 0.11)],
    ['.p', disc(-0.4, -0.14, 0.1, 0.07)],
    ['.p', disc(0.4, -0.14, 0.1, 0.07)],
    ['A', 'M0 0.24 L-0.28 0.1 L-0.28 0.42 Z'],
    ['A', 'M0 0.24 L0.28 0.1 L0.28 0.42 Z'],
    ['B', disc(0, 0.25, 0.09)],
  ]),
  // Bicycle
  pin([
    ['s', disc(-0.56, 0.36, 0.4)],
    ['s', disc(0.56, 0.36, 0.4)],
    ['-', 'M-0.96 0.36 L-0.16 0.36 M-0.56 -0.04 L-0.56 0.76 M-0.84 0.08 L-0.28 0.64 M-0.84 0.64 L-0.28 0.08'],
    ['-', 'M0.96 0.36 L0.16 0.36 M0.56 -0.04 L0.56 0.76 M0.84 0.08 L0.28 0.64 M0.84 0.64 L0.28 0.08'],
    ['k:0.1', disc(-0.56, 0.36, 0.4)],
    ['k:0.1', disc(0.56, 0.36, 0.4)],
    ['A:0.12', 'M-0.56 0.36 L-0.24 -0.22 L0.36 -0.26 L0 0.36 Z M-0.3 -0.42 L0 0.36 M0.26 -0.6 L0.56 0.36'],
    ['n:0.12', 'M0.12 -0.62 Q0.34 -0.7 0.44 -0.56'],
    ['n', 'M-0.52 -0.5 Q-0.3 -0.58 -0.12 -0.48 Q-0.16 -0.36 -0.34 -0.36 Q-0.5 -0.36 -0.52 -0.5 Z'],
    ['B', 'M0.46 -0.44 L0.94 -0.44 L0.86 -0.08 L0.54 -0.08 Z'],
    ['y', disc(0.6, -0.54, 0.12)],
    ['r', disc(0.8, -0.58, 0.12)],
    ['k', disc(0, 0.36, 0.09)],
  ]),
  // Heart in two halves
  pin([
    ['A', HEART],
    ['B', 'M0 0.88 L-0.12 0.44 L0.14 0.2 L-0.12 -0.08 L0 -0.5 C0.06 -0.7 0.2 -0.84 0.42 -0.86 C0.68 -0.88 0.96 -0.68 0.96 -0.3 C0.96 0.18 0.5 0.52 0 0.88 Z'],
  ]),
  // Star
  pin(fan(5, 1, 0.44).map((data, i): Row => [i % 2 === 0 ? 'A' : 'y', data])),
  // Ringed planet
  pin([
    ['A', disc(0, 0, 0.64)],
    ['B', 'M-0.62 -0.14 C-0.3 0.02 0.3 -0.1 0.56 -0.3 C0.62 -0.18 0.64 -0.1 0.64 0 C0.3 0.18 -0.3 0.24 -0.64 0.08 Z'],
    ['w', disc(-0.2, -0.38, 0.1)],
    ['y:0.13', 'M-0.6 -0.02 C-1.06 0.24 -1.06 0.5 -0.72 0.44 C-0.2 0.36 0.7 -0.08 0.92 -0.36 C1.06 -0.58 0.76 -0.54 0.54 -0.42'],
    ['w', disc(0.62, 0.56, 0.12)],
  ]),
  // Rainbow
  pin([
    ['r', 'M-0.9 0.5 C-0.9 -1.02 0.9 -1.02 0.9 0.5 Z'],
    ['o', 'M-0.72 0.5 C-0.72 -0.76 0.72 -0.76 0.72 0.5 Z'],
    ['y', 'M-0.55 0.5 C-0.55 -0.5 0.55 -0.5 0.55 0.5 Z'],
    ['g', 'M-0.38 0.5 C-0.38 -0.24 0.38 -0.24 0.38 0.5 Z'],
    ['b', 'M-0.2 0.5 C-0.2 0 0.2 0 0.2 0.5 Z'],
    ['w', moved(CLOUD, -0.5, 0.66, 0.8)],
    ['w', moved(CLOUD, 0.58, 0.66, 0.8)],
  ]),
  // Cactus
  pin([
    ['g', 'M-0.24 0.3 L-0.24 -0.6 C-0.24 -1.02 0.24 -1.02 0.24 -0.6 L0.24 0.3 Z'],
    ['g', 'M-0.24 0.08 L-0.44 0.08 C-0.74 0.08 -0.76 -0.1 -0.76 -0.34 C-0.76 -0.56 -0.5 -0.56 -0.5 -0.34 L-0.5 -0.2 L-0.24 -0.2 Z'],
    ['g', 'M0.24 -0.06 L0.44 -0.06 C0.74 -0.06 0.76 -0.24 0.76 -0.46 C0.76 -0.68 0.5 -0.68 0.5 -0.46 L0.5 -0.34 L0.24 -0.34 Z'],
    ['-', 'M0 -0.7 L0 -0.5 M0 -0.3 L0 -0.1 M-0.63 -0.36 L-0.63 -0.2 M0.63 -0.48 L0.63 -0.32'],
    ['p', disc(0, -0.9, 0.13)],
    ['A', 'M-0.44 0.42 L0.44 0.42 L0.34 0.96 L-0.34 0.96 Z'],
    ['B', box(-0.52, 0.22, 1.04, 0.24, 0.06)],
  ]),
  // Camera
  pin([
    ['k', 'M-0.36 -0.46 L-0.24 -0.72 L0.24 -0.72 L0.36 -0.46 Z'],
    ['r', box(-0.78, -0.6, 0.26, 0.2, 0.06)],
    ['A', box(-0.98, -0.48, 1.96, 1.16, 0.16)],
    ['k', 'M-0.98 -0.14 L0.98 -0.14 L0.98 0.4 L-0.98 0.4 Z'],
    ['w', disc(0, 0.12, 0.46)],
    ['b', disc(0, 0.12, 0.32)],
    ['s', disc(-0.08, 0.04, 0.13)],
    ['y', box(0.56, -0.38, 0.28, 0.16, 0.04)],
  ]),
  // Lightning
  pin([
    ['y', 'M0.28 -0.98 L-0.6 0.14 L-0.08 0.14 L-0.3 0.98 L0.62 -0.26 L0.1 -0.26 Z'],
    ['A', 'M0.28 -0.98 L-0.6 0.14 L-0.34 0.14 L0.12 -0.5 Z'],
  ]),
  // Eye
  pin([
    ['y:0.09', 'M0 -0.58 L0 -0.9 M-0.36 -0.5 L-0.52 -0.78 M0.36 -0.5 L0.52 -0.78 M-0.66 -0.3 L-0.88 -0.5 M0.66 -0.3 L0.88 -0.5'],
    ['w', 'M-0.98 0.08 C-0.5 -0.66 0.5 -0.66 0.98 0.08 C0.5 0.74 -0.5 0.74 -0.98 0.08 Z'],
    ['A', disc(0, 0.04, 0.42)],
    ['B', disc(0, 0.04, 0.27)],
    ['k', disc(0, 0.04, 0.14)],
    ['.w', disc(0.13, -0.1, 0.08)],
  ]),
  // Cherries
  pin([
    ['e:0.08', 'M-0.42 0.24 C-0.3 -0.3 0 -0.6 0.3 -0.84 C0.34 -0.4 0.42 -0.1 0.44 0.3'],
    ['g', 'M0.28 -0.8 C-0.1 -1.06 -0.5 -0.96 -0.7 -0.66 C-0.4 -0.46 0.02 -0.46 0.28 -0.8 Z'],
    ['A', disc(-0.46, 0.5, 0.42)],
    ['A', disc(0.48, 0.52, 0.38)],
    ['.w', disc(-0.6, 0.36, 0.09)],
    ['.w', disc(0.36, 0.4, 0.08)],
  ]),
  // Avocado
  pin([
    ['e', 'M0 -0.98 C0.34 -0.98 0.4 -0.6 0.5 -0.26 C0.6 0 0.78 0.14 0.78 0.42 C0.78 0.78 0.42 0.98 0 0.98 C-0.42 0.98 -0.78 0.78 -0.78 0.42 C-0.78 0.14 -0.6 0 -0.5 -0.26 C-0.4 -0.6 -0.34 -0.98 0 -0.98 Z'],
    ['y', 'M0 -0.8 C0.2 -0.8 0.26 -0.5 0.35 -0.2 C0.43 0.06 0.6 0.18 0.6 0.42 C0.6 0.68 0.32 0.8 0 0.8 C-0.32 0.8 -0.6 0.68 -0.6 0.42 C-0.6 0.18 -0.43 0.06 -0.35 -0.2 C-0.26 -0.5 -0.2 -0.8 0 -0.8 Z'],
    ['n', disc(0, 0.36, 0.3)],
    ['.w', disc(-0.1, 0.26, 0.07)],
  ]),
  // Fried egg
  pin([
    ['w', 'M-0.2 -0.86 C0.2 -1 0.4 -0.7 0.66 -0.6 C1.02 -0.46 1 -0.06 0.86 0.2 C0.74 0.46 0.86 0.7 0.5 0.84 C0.16 0.98 -0.08 0.74 -0.38 0.82 C-0.8 0.9 -1.02 0.6 -0.92 0.26 C-0.84 0 -0.98 -0.2 -0.84 -0.5 C-0.7 -0.8 -0.46 -0.78 -0.2 -0.86 Z'],
    ['y', disc(0.02, 0, 0.42)],
    ['.w', disc(-0.12, -0.16, 0.1)],
  ]),
  // Cup of coffee
  pin([
    ['A:0.13', 'M0.5 -0.06 C0.98 -0.16 0.98 0.52 0.42 0.46'],
    ['A', 'M-0.64 -0.22 L0.6 -0.22 C0.6 0.36 0.46 0.72 0.2 0.76 L-0.24 0.76 C-0.5 0.72 -0.64 0.36 -0.64 -0.22 Z'],
    ['n', disc(-0.02, -0.22, 0.62, 0.15)],
    ['w', disc(-0.02, 0.24, 0.24)],
    ['.r', moved(HEART, -0.02, 0.25, 0.14)],
    ['B', 'M-0.86 0.78 L0.82 0.78 C0.7 0.96 0.5 0.98 0.36 0.98 L-0.4 0.98 C-0.56 0.98 -0.74 0.96 -0.86 0.78 Z'],
    ['w:0.09', 'M-0.24 -0.52 C-0.4 -0.68 -0.08 -0.78 -0.24 -0.96 M0.2 -0.52 C0.04 -0.68 0.36 -0.78 0.2 -0.96'],
  ]),
  // Record
  pin([
    ['k', disc(0, 0, 0.96)],
    ['-', disc(0, 0, 0.8)],
    ['-', disc(0, 0, 0.66)],
    ['-', disc(0, 0, 0.52)],
    ['A', disc(0, 0, 0.38)],
    ['B', 'M0 -0.38 C0.5 -0.38 0.5 0.38 0 0.38 Z'],
    ['w', disc(0, 0, 0.1)],
  ]),
  // Long-necked dinosaur
  pin([
    ['A', 'M-0.98 0.3 C-0.8 0.4 -0.66 0.3 -0.5 0.06 C-0.34 -0.18 0 -0.24 0.18 -0.1 C0.3 0 0.36 -0.1 0.36 -0.3 C0.36 -0.6 0.36 -0.94 0.66 -0.94 C0.9 -0.94 1 -0.78 0.96 -0.64 C0.9 -0.54 0.76 -0.58 0.7 -0.54 C0.62 -0.46 0.7 -0.1 0.62 0.16 C0.56 0.34 0.5 0.4 0.5 0.5 L0.5 0.9 L0.26 0.9 L0.22 0.54 L-0.2 0.54 L-0.24 0.9 L-0.48 0.9 L-0.5 0.48 C-0.66 0.6 -0.9 0.6 -0.98 0.3 Z'],
    ['B', 'M-0.44 0.02 L-0.4 -0.26 L-0.22 -0.13 L-0.1 -0.4 L0.04 -0.16 C-0.12 -0.22 -0.32 -0.12 -0.44 0.02 Z'],
    ['.w', disc(0.74, -0.76, 0.06)],
    ['.B', disc(-0.18, 0.14, 0.08)],
    ['.B', disc(0.08, 0.22, 0.07)],
    ['.B', disc(-0.36, 0.3, 0.06)],
  ]),
  // Whale
  pin([
    ['s:0.08', 'M-0.3 -0.36 C-0.3 -0.7 -0.62 -0.8 -0.66 -0.56 M-0.3 -0.36 C-0.3 -0.7 0.02 -0.8 0.06 -0.56'],
    ['b', 'M-0.96 0.2 C-0.96 -0.24 -0.56 -0.4 -0.2 -0.36 C0.2 -0.32 0.36 0.1 0.62 0.06 C0.74 0.04 0.7 -0.14 0.6 -0.26 C0.48 -0.42 0.46 -0.6 0.5 -0.68 C0.66 -0.66 0.76 -0.56 0.8 -0.42 C0.86 -0.52 0.94 -0.6 1 -0.6 C1.02 -0.3 0.98 0.4 0.62 0.62 C0.3 0.84 -0.96 0.98 -0.96 0.2 Z'],
    ['w', 'M-0.96 0.24 C-0.6 0.36 -0.2 0.36 0.1 0.72 C-0.4 0.84 -0.92 0.76 -0.96 0.24 Z'],
    ['-', 'M-0.7 0.4 L-0.62 0.7 M-0.46 0.42 L-0.36 0.76'],
    ['.k', disc(-0.58, 0.06, 0.07)],
  ]),
  // Flying saucer
  pin([
    ['y', 'M-0.36 0.2 L0.36 0.2 L0.62 0.96 L-0.62 0.96 Z'],
    ['s', 'M-0.46 -0.26 C-0.46 -0.96 0.46 -0.96 0.46 -0.26 Z'],
    ['g', disc(0, -0.38, 0.17, 0.22)],
    ['.k', disc(-0.07, -0.4, 0.04, 0.06)],
    ['.k', disc(0.07, -0.4, 0.04, 0.06)],
    ['A', 'M-0.98 0 C-0.98 -0.24 -0.5 -0.32 0 -0.32 C0.5 -0.32 0.98 -0.24 0.98 0 C0.98 0.24 0.5 0.32 0 0.32 C-0.5 0.32 -0.98 0.24 -0.98 0 Z'],
    ['.w', disc(-0.62, 0, 0.1)],
    ['.w', disc(-0.2, 0.08, 0.1)],
    ['.w', disc(0.2, 0.08, 0.1)],
    ['.w', disc(0.62, 0, 0.1)],
  ]),
  // Rocket
  pin([
    ['o', 'M-0.22 0.5 L0.22 0.5 L0.16 0.76 L0 1 L-0.16 0.76 Z'],
    ['A', 'M-0.3 0.08 L-0.66 0.46 L-0.62 0.74 L-0.26 0.52 Z'],
    ['A', 'M0.3 0.08 L0.66 0.46 L0.62 0.74 L0.26 0.52 Z'],
    ['w', 'M0 -0.98 C0.44 -0.6 0.44 0.1 0.26 0.56 L-0.26 0.56 C-0.44 0.1 -0.44 -0.6 0 -0.98 Z'],
    ['A', 'M0 -0.98 C0.2 -0.8 0.3 -0.6 0.34 -0.42 L-0.34 -0.42 C-0.3 -0.6 -0.2 -0.8 0 -0.98 Z'],
    ['s', disc(0, -0.12, 0.18)],
    ['B', 'M-0.33 0.3 L0.33 0.3 L0.26 0.56 L-0.26 0.56 Z'],
  ]),
  // Bee
  pin([
    ['s', 'M0.02 -0.2 C-0.3 -0.9 0.24 -1.08 0.36 -0.72 C0.44 -0.5 0.26 -0.26 0.1 -0.16 Z'],
    ['s', 'M-0.1 -0.2 C-0.7 -0.86 -0.92 -0.5 -0.7 -0.24 C-0.56 -0.1 -0.3 -0.1 -0.1 -0.14 Z'],
    ['y', 'M-0.62 0.22 C-0.62 -0.16 -0.24 -0.3 0.1 -0.28 C0.6 -0.26 0.96 0 0.96 0.24 C0.96 0.54 0.6 0.74 0.12 0.74 C-0.26 0.74 -0.62 0.6 -0.62 0.22 Z'],
    ['k', 'M-0.02 -0.28 C0.08 -0.3 0.18 -0.28 0.24 -0.27 C0.36 0.06 0.36 0.4 0.24 0.73 C0.16 0.75 0.06 0.74 -0.04 0.73 C0.1 0.4 0.1 0.04 -0.02 -0.28 Z'],
    ['k', 'M0.5 -0.2 C0.6 -0.17 0.68 -0.12 0.74 -0.08 C0.82 0.12 0.82 0.38 0.74 0.56 C0.68 0.6 0.6 0.64 0.52 0.66 C0.62 0.4 0.62 0.08 0.5 -0.2 Z'],
    ['k', disc(-0.62, 0.2, 0.3)],
    ['.w', disc(-0.72, 0.14, 0.07)],
    ['k:0.05', 'M-0.72 -0.06 Q-0.8 -0.3 -0.96 -0.3 M-0.56 -0.08 Q-0.56 -0.3 -0.7 -0.4'],
  ]),
  // Daisy
  pin([...petals(9, 0.2, 0.98, 0.26).map((data): Row => ['w', data]), ['y', disc(0, 0, 0.3)], ['.o', disc(0.05, 0.06, 0.14)]]),
  // Game pad
  pin([
    ['A', 'M-0.6 -0.44 C-0.4 -0.44 -0.36 -0.36 -0.2 -0.36 L0.2 -0.36 C0.36 -0.36 0.4 -0.44 0.6 -0.44 C0.94 -0.44 1.04 0.24 0.96 0.54 C0.88 0.8 0.62 0.74 0.5 0.5 C0.42 0.34 0.34 0.28 0.2 0.28 L-0.2 0.28 C-0.34 0.28 -0.42 0.34 -0.5 0.5 C-0.62 0.74 -0.88 0.8 -0.96 0.54 C-1.04 0.24 -0.94 -0.44 -0.6 -0.44 Z'],
    ['k', 'M-0.62 -0.24 L-0.46 -0.24 L-0.46 -0.1 L-0.32 -0.1 L-0.32 0.06 L-0.46 0.06 L-0.46 0.2 L-0.62 0.2 L-0.62 0.06 L-0.76 0.06 L-0.76 -0.1 L-0.62 -0.1 Z'],
    ['r', disc(0.54, -0.2, 0.09)],
    ['y', disc(0.7, -0.02, 0.09)],
    ['g', disc(0.54, 0.16, 0.09)],
    ['b', disc(0.38, -0.02, 0.09)],
    ['.w', box(-0.12, -0.12, 0.24, 0.1, 0.04)],
  ]),
  // Paint palette
  pin([
    ['n', 'M0.1 -0.8 C0.66 -0.8 0.98 -0.42 0.96 -0.04 C0.94 0.28 0.66 0.3 0.42 0.26 C0.16 0.22 0.06 0.36 0.16 0.52 C0.28 0.72 0.1 0.86 -0.14 0.82 C-0.7 0.74 -0.98 0.34 -0.96 -0.04 C-0.94 -0.52 -0.5 -0.8 0.1 -0.8 Z'],
    ['r', disc(-0.56, -0.2, 0.17)],
    ['y', disc(-0.18, -0.5, 0.17)],
    ['g', disc(0.28, -0.52, 0.16)],
    ['b', disc(0.64, -0.2, 0.16)],
    ['v', disc(-0.6, 0.24, 0.16)],
    ['w', disc(-0.18, 0.5, 0.13)],
  ]),
  // Butterfly
  pin([
    ['A', 'M-0.06 -0.1 C-0.2 -0.7 -0.7 -0.98 -0.94 -0.72 C-1.08 -0.4 -0.7 0.02 -0.06 0.06 Z'],
    ['A', 'M0.06 -0.1 C0.2 -0.7 0.7 -0.98 0.94 -0.72 C1.08 -0.4 0.7 0.02 0.06 0.06 Z'],
    ['B', 'M-0.06 0.04 C-0.5 0.02 -0.86 0.26 -0.72 0.6 C-0.56 0.92 -0.14 0.66 -0.06 0.24 Z'],
    ['B', 'M0.06 0.04 C0.5 0.02 0.86 0.26 0.72 0.6 C0.56 0.92 0.14 0.66 0.06 0.24 Z'],
    ['w', disc(-0.62, -0.5, 0.15)],
    ['w', disc(0.62, -0.5, 0.15)],
    ['y', disc(-0.44, 0.4, 0.12)],
    ['y', disc(0.44, 0.4, 0.12)],
    ['k:0.045', 'M0 -0.4 Q-0.1 -0.76 -0.28 -0.84 M0 -0.4 Q0.1 -0.76 0.28 -0.84'],
    ['k', 'M0 -0.44 C0.12 -0.4 0.1 0.4 0 0.6 C-0.1 0.4 -0.12 -0.4 0 -0.44 Z'],
  ]),
  // Sunglasses
  pin([
    ['A', 'M-0.98 -0.36 L0.98 -0.36 L0.94 -0.1 C0.92 0.36 0.7 0.5 0.46 0.5 C0.2 0.5 0.12 0.2 0.08 0 L-0.08 0 C-0.12 0.2 -0.2 0.5 -0.46 0.5 C-0.7 0.5 -0.92 0.36 -0.94 -0.1 Z'],
    ['k', 'M-0.8 -0.2 L-0.2 -0.2 C-0.2 0.12 -0.28 0.36 -0.48 0.36 C-0.7 0.36 -0.8 0.14 -0.8 -0.2 Z'],
    ['k', 'M0.8 -0.2 L0.2 -0.2 C0.2 0.12 0.28 0.36 0.48 0.36 C0.7 0.36 0.8 0.14 0.8 -0.2 Z'],
    ['.s', 'M-0.66 -0.14 L-0.5 -0.14 L-0.62 0.16 L-0.7 0.04 Z'],
    ['.s', 'M0.34 -0.14 L0.5 -0.14 L0.38 0.16 L0.3 0.04 Z'],
  ]),
  // Ice lolly
  pin([
    ['n', box(-0.13, 0.4, 0.26, 0.58, 0.12)],
    ['A', 'M-0.5 0.48 L-0.5 -0.44 C-0.5 -1.14 0.5 -1.14 0.5 -0.44 L0.5 0.48 Z'],
    ['w', 'M-0.5 -0.16 C-0.24 -0.02 0.2 -0.3 0.5 -0.14 L0.5 0.2 C0.2 0.04 -0.24 0.32 -0.5 0.18 Z'],
    ['B', 'M-0.5 0.18 C-0.24 0.32 0.2 0.04 0.5 0.2 L0.5 0.48 L-0.5 0.48 Z'],
  ]),
  // Roller skate
  pin([
    ['r', disc(-0.52, 0.76, 0.2)],
    ['r', disc(0.5, 0.76, 0.2)],
    ['k', box(-0.74, 0.42, 1.48, 0.18, 0.06)],
    ['A', 'M-0.62 -0.92 L0 -0.92 C0 -0.5 0.04 -0.24 0.24 -0.12 C0.5 0 0.82 0.02 0.86 0.44 L-0.66 0.44 C-0.72 0 -0.56 -0.5 -0.62 -0.92 Z'],
    ['B', 'M-0.64 -0.94 L0.02 -0.94 L0.02 -0.68 L-0.61 -0.68 Z'],
    ['w:0.07', 'M-0.16 -0.5 L0.06 -0.46 M-0.14 -0.28 L0.14 -0.22 M-0.02 -0.08 L0.3 -0.06'],
    ['.w', disc(-0.52, 0.76, 0.07)],
    ['.w', disc(0.5, 0.76, 0.07)],
  ]),
];

/** Pins that stay clear when they are tiny. */
const BUTTONS: readonly (readonly Part[])[] = [
  PINS[6],
  PINS[7],
  PINS[12],
  PINS[14],
  PINS[16],
  PINS[24],
  // Smile
  pin([['A', disc(0, 0, 0.94)], ['.k', disc(-0.32, -0.2, 0.1, 0.15)], ['.k', disc(0.32, -0.2, 0.1, 0.15)], ['k:0.1', 'M-0.46 0.2 C-0.3 0.6 0.3 0.6 0.46 0.2']]),
  // Striped button
  pin([['A', disc(0, 0, 0.94)], ['B', 'M-0.9 -0.28 L0.9 -0.28 L0.94 0 L0.9 0.28 L-0.9 0.28 L-0.94 0 Z']]),
  // Gem
  pin([
    ['A', 'M-0.94 -0.24 L-0.5 -0.74 L0.5 -0.74 L0.94 -0.24 L0 0.88 Z'],
    ['s', 'M-0.4 -0.24 L0 -0.74 L0.4 -0.24 L0 0.88 Z'],
    ['B', 'M-0.94 -0.24 L-0.5 -0.74 L0 -0.74 L-0.4 -0.24 Z'],
  ]),
  // Drop
  pin([['b', 'M0 -0.98 C0.3 -0.4 0.7 0 0.7 0.36 C0.7 0.74 0.38 0.96 0 0.96 C-0.38 0.96 -0.7 0.74 -0.7 0.36 C-0.7 0 -0.3 -0.4 0 -0.98 Z'], ['s', disc(-0.26, 0.36, 0.17, 0.24)]]),
];

interface Look {
  ctx: Ctx;
  enamel: Record<Role, string>;
  bright: Role[];
  light: string;
  dark: string;
  metals: string[];
  shine: number;
}

/** One pin at the current origin, one unit big. `scale` is its size in screen pixels. */
function drawPin(look: Look, parts: readonly Part[], own: { a: Role; b: Role; metal: string; under: string; scale: number; back: boolean }) {
  const { ctx, enamel, light, dark, shine } = look;
  const { metal, scale } = own;
  const [bright, deep] = [lerpColor(metal, light, 0.6), lerpColor(metal, dark, 0.5)];
  const solid = parts.filter(({ kind }) => kind === 'area' || kind === 'wire');
  const colorOf = ({ color }: Part) => enamel[color === 'A' ? own.a : color === 'B' ? own.b : color];
  const least = 0.75 / scale;
  const body = (color: string, grow: number, dx: number, dy: number) => {
    ctx.save();
    ctx.translate(dx, dy);
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    for (const { kind, trace, width } of solid) {
      ctx.lineWidth = width + grow;
      ctx.beginPath();
      trace(ctx);
      if (kind === 'area') ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  };
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  body(lerpColor(own.under, dark, 0.3), 0.22, 0.08, 0.14);
  body(lerpColor(own.under, dark, 0.5), 0.2, 0.04, 0.07);
  body(deep, 0.2, 0, 0.015);
  if (own.back) {
    body(metal, 0.13, 0, 0);
    body(lerpColor(metal, dark, 0.14), 0.02, 0, 0);
    // The needle in its clutch, a brass clip with two wings
    const loop = (rx: number, ry: number, color: string, x: number, y: number) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
      ctx.fill();
    };
    for (const [grow, color, dy] of [[0.05, deep, 0.05], [0, bright, 0], [-0.07, lerpColor(metal, dark, 0.3), 0]] as const) {
      loop(0.2 + grow, 0.13 + grow, color, -0.26, dy);
      loop(0.2 + grow, 0.13 + grow, color, 0.26, dy);
    }
    loop(0.24, 0.24, deep, 0, 0.03);
    loop(0.21, 0.21, bright, 0, 0);
    loop(0.14, 0.14, metal, 0, 0);
    loop(0.045, 0.045, dark, 0, 0);
    return;
  }
  body(metal, 0.17, -0.005, -0.01);
  for (const part of parts) {
    const { kind, trace, width } = part;
    const color = colorOf(part);
    ctx.beginPath();
    trace(ctx);
    if (kind === 'dot') {
      ctx.fillStyle = color;
      ctx.fill();
    } else if (kind === 'line') {
      ctx.strokeStyle = metal;
      ctx.lineWidth = Math.max(0.045, least);
      ctx.stroke();
    } else if (kind === 'wire') {
      for (const [tone, extra] of [[deep, 0.09], [metal, 0.06], [color, 0]] as const) {
        ctx.strokeStyle = tone;
        ctx.lineWidth = width + extra;
        ctx.stroke();
      }
      ctx.save();
      ctx.translate(-width * 0.16, -width * 0.2);
      ctx.beginPath();
      trace(ctx);
      ctx.strokeStyle = withAlpha(light, 0.6 * shine);
      ctx.lineWidth = Math.max(width * 0.18, least * 0.7);
      ctx.stroke();
      ctx.restore();
    } else {
      ctx.fillStyle = color;
      ctx.fill();
      if (scale > 14) {
        // Enamel sinks towards the ridges, and one line of light runs across the whole pin.
        ctx.save();
        ctx.clip();
        ctx.strokeStyle = withAlpha(dark, 0.22);
        ctx.lineWidth = 0.17;
        ctx.stroke();
        ctx.fillStyle = withAlpha(light, 0.52 * shine);
        ctx.beginPath();
        ctx.moveTo(-1.1, 0.42);
        ctx.lineTo(0.5, -1.18);
        ctx.lineTo(0.74, -1.02);
        ctx.lineTo(-1.1, 0.8);
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(-1.1, 0.95);
        ctx.lineTo(0.88, -1.0);
        ctx.lineTo(0.96, -0.94);
        ctx.lineTo(-1.1, 1.1);
        ctx.fill();
        ctx.restore();
        ctx.beginPath();
        trace(ctx);
      }
      ctx.strokeStyle = deep;
      ctx.lineWidth = Math.max(0.085, least * 1.3);
      ctx.stroke();
      ctx.strokeStyle = metal;
      ctx.lineWidth = Math.max(0.055, least);
      ctx.stroke();
      if (scale > 20) {
        ctx.save();
        ctx.translate(-0.008, -0.012);
        ctx.beginPath();
        trace(ctx);
        ctx.strokeStyle = withAlpha(bright, 0.4 + 0.6 * shine);
        ctx.lineWidth = 0.02;
        ctx.stroke();
        ctx.restore();
      }
    }
  }
}

/** A sagging chain of small links between two pins. */
function drawChain({ ctx, dark }: Look, from: number, to: number, sag: number, metal: string, scale: number) {
  const links = 15;
  const at = (t: number) => [mix(from, to, t), Math.sin(t * Math.PI) * sag - 0.1] as const;
  ctx.lineCap = 'round';
  for (const [color, width] of [[lerpColor(metal, dark, 0.55), 0.08], [metal, 0.04]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / scale);
    ctx.beginPath();
    for (let i = 0; i <= links; i++) {
      const [x, y] = at(i / links);
      ctx.moveTo(x + 0.035, y);
      ctx.arc(x, y, 0.035, 0, TAU);
    }
    ctx.stroke();
  }
}

// ── Boards ──────────────────────────────────────────────────────────────────

/** Breadth and height of one place on the wall, as shares of the canvas's short side. */
const [WALL_W, WALL_H] = [1.06, 0.82];

interface Board {
  x: number;
  y: number;
  /** Half breadth and half height of the part that takes pins. */
  w: number;
  h: number;
  cork: boolean;
  color: string;
  trim: string;
  rand: Rand;
}

function drawCork(look: Look, board: Board, px: number, frame: string) {
  const { ctx, light, dark } = look;
  const { w, h, color, rand } = board;
  const edge = 0.034;
  ctx.fillStyle = withAlpha(dark, 0.35);
  ctx.beginPath();
  ctx.roundRect(-w - edge + 0.012, -h - edge + 0.02, (w + edge) * 2, (h + edge) * 2, 0.012);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.fillRect(-w, -h, w * 2, h * 2);
  // Crumbs of cork
  const crumbs = px * 0.006 < 0.7 ? 60 : 420;
  for (const [tone, share] of [[lerpColor(color, dark, 0.3), 0.4], [lerpColor(color, light, 0.42), 0.35], [lerpColor(color, dark, 0.6), 0.12]] as const) {
    ctx.fillStyle = tone;
    ctx.beginPath();
    for (let i = 0; i < crumbs * share; i++) {
      const [a, b, r, turn] = rolls(rand, 4);
      const [x, y, size] = [(a * 2 - 1) * (w - 0.01), (b * 2 - 1) * (h - 0.01), mix(0.0022, 0.0068, r * r)];
      ctx.moveTo(x + size, y);
      ctx.ellipse(x, y, size, size * 0.55, turn * 3, 0, TAU);
    }
    ctx.fill();
  }
  // Shadow of the frame, then the frame with mitred corners
  ctx.fillStyle = withAlpha(dark, 0.3);
  ctx.fillRect(-w, -h, w * 2, 0.014);
  ctx.fillRect(-w, -h, 0.009, h * 2);
  const side = (points: readonly (readonly [number, number])[], tone: string) => {
    ctx.fillStyle = tone;
    ctx.beginPath();
    points.forEach(([x, y]) => ctx.lineTo(x, y));
    ctx.closePath();
    ctx.fill();
  };
  const [ow, oh] = [w + edge, h + edge];
  side([[-ow, -oh], [ow, -oh], [w, -h], [-w, -h]], lerpColor(frame, light, 0.2));
  side([[-ow, -oh], [-w, -h], [-w, h], [-ow, oh]], lerpColor(frame, light, 0.08));
  side([[ow, -oh], [w, -h], [w, h], [ow, oh]], lerpColor(frame, dark, 0.12));
  side([[-ow, oh], [ow, oh], [w, h], [-w, h]], lerpColor(frame, dark, 0.24));
  ctx.strokeStyle = lerpColor(frame, dark, 0.55);
  ctx.lineWidth = Math.max(0.0022, 0.8 / px);
  ctx.strokeRect(-ow, -oh, ow * 2, oh * 2);
  ctx.strokeRect(-w, -h, w * 2, h * 2);
}

/** Felt banner on a rod, with a hem of stitches and a cut lower edge. */
function drawFelt(look: Look, board: Board, px: number, wood: string) {
  const { ctx, light, dark } = look;
  const { w, h, color, trim, rand } = board;
  const [cut, tassels] = rolls(rand, 2);
  const drop = 0.075;
  const bottom = (inset: number) => {
    const [l, r, low] = [-w + inset, w - inset, h - inset * 0.6];
    if (cut < 0.34) {
      const teeth = 8;
      for (let i = 0; i < teeth; i++) {
        ctx.lineTo(r - ((i + 0.5) / teeth) * (r - l), low + drop);
        ctx.lineTo(r - ((i + 1) / teeth) * (r - l), low);
      }
    } else if (cut < 0.67) {
      const waves = 7;
      for (let i = 0; i < waves; i++) {
        const [a, b] = [r - (i / waves) * (r - l), r - ((i + 1) / waves) * (r - l)];
        ctx.bezierCurveTo(a, low + drop * 1.2, b, low + drop * 1.2, b, low);
      }
    } else {
      ctx.lineTo((l + r) / 2, low + drop);
      ctx.lineTo(l, low);
    }
  };
  const cloth = (inset: number) => {
    ctx.beginPath();
    ctx.moveTo(-w + inset, -h - 0.03 + inset);
    ctx.lineTo(w - inset, -h - 0.03 + inset);
    ctx.lineTo(w - inset, h - inset * 0.6);
    bottom(inset);
    ctx.closePath();
  };
  const rod = -h - 0.034;
  // Cord to a nail
  ctx.strokeStyle = lerpColor(wood, dark, 0.35);
  ctx.lineWidth = Math.max(0.006, 1 / px);
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(-w * 0.86, rod);
  ctx.lineTo(0, rod - 0.085);
  ctx.lineTo(w * 0.86, rod);
  ctx.stroke();
  ctx.save();
  ctx.translate(0.01, 0.018);
  cloth(0);
  ctx.fillStyle = withAlpha(dark, 0.35);
  ctx.fill();
  ctx.restore();
  cloth(0);
  ctx.fillStyle = color;
  ctx.fill();
  // Fibres
  ctx.save();
  ctx.clip();
  ctx.lineWidth = Math.max(0.0015, 0.6 / px);
  for (const tone of [withAlpha(light, 0.22), withAlpha(dark, 0.2)]) {
    ctx.strokeStyle = tone;
    ctx.beginPath();
    for (let i = 0; i < 130; i++) {
      const [a, b, turn] = rolls(rand, 3);
      const [x, y] = [(a * 2 - 1) * w, (b * 2 - 1) * (h + drop)];
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + Math.cos(turn * TAU) * 0.012, y + Math.sin(turn * TAU) * 0.004, x + Math.cos(turn * TAU) * 0.016, y + Math.sin(turn * TAU) * 0.016);
    }
    ctx.stroke();
  }
  ctx.restore();
  cloth(0.022);
  ctx.strokeStyle = trim;
  ctx.lineWidth = Math.max(0.0055, 1 / px);
  ctx.lineCap = 'butt';
  ctx.setLineDash([0.018, 0.012]);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = lerpColor(wood, dark, 0.35);
  ctx.beginPath();
  ctx.roundRect(-w - 0.04, rod - 0.011, w * 2 + 0.08, 0.03, 0.012);
  ctx.fill();
  ctx.fillStyle = lerpColor(wood, light, 0.12);
  ctx.beginPath();
  ctx.roundRect(-w - 0.04, rod - 0.013, w * 2 + 0.08, 0.02, 0.01);
  ctx.fill();
  for (const x of [-w - 0.04, w + 0.04]) {
    ctx.beginPath();
    ctx.arc(x, rod, 0.02, 0, TAU);
    ctx.fill();
    if (tassels < 0.5) continue;
    ctx.strokeStyle = trim;
    ctx.lineWidth = Math.max(0.005, 0.8 / px);
    ctx.beginPath();
    for (let i = -3; i <= 3; i++) {
      ctx.moveTo(x, rod + 0.055);
      ctx.quadraticCurveTo(x + i * 0.006, rod + 0.075, x + i * 0.0055, rod + 0.13);
    }
    ctx.moveTo(x, rod + 0.01);
    ctx.lineTo(x, rod + 0.055);
    ctx.stroke();
    ctx.fillStyle = trim;
    ctx.beginPath();
    ctx.arc(x, rod + 0.055, 0.013, 0, TAU);
    ctx.fill();
    ctx.fillStyle = lerpColor(wood, light, 0.12);
  }
}

// scheme-mode: semantic — bg for the wall, all foreground colours and their tints for enamel, metal, felt and cork
export const enamelPinBoards: PatternGenerator = {
  name: 'enamel-pin-boards',
  displayName: 'Enamel Pin Boards',
  description:
    'Felt banners and cork boards full of glossy enamel pins: moons, cats, cassettes, mushrooms, ghosts, bikes, hearts and rockets with raised metal lines, some paired by a chain. Badge collection, lapel pins, buttons.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pinSize = getParam(options, paramDefs, 'pinSize');
    const crowding = getParam(options, paramDefs, 'crowding');
    const shine = getParam(options, paramDefs, 'shine');
    const granularity = getParam(options, paramDefs, 'granularity');

    const all = [bg, ...fgColors];
    const light = all.reduce((best, color) => (luminance(color) > luminance(best) ? color : best));
    const deepest = all.reduce((best, color) => (luminance(color) < luminance(best) ? color : best));
    const dark = contrastRatio(light, deepest) < 4 ? lerpColor(deepest, '#000000', 0.68) : deepest;
    const night = contrastRatio(bg, light) > contrastRatio(bg, dark);
    const enamel = enamels(all, light, dark);
    const silver = lerpColor(light, dark, 0.2);
    const gold = lerpColor(enamel.y, light, 0.3);
    const look: Look = {
      ctx,
      enamel,
      bright: ['r', 'y', 'g', 'b', 'o', 'p', 'v', 's'],
      light,
      dark,
      metals: [gold, gold, silver, lerpColor(enamel.o, light, 0.35)],
      shine,
    };
    const unit = Math.min(width, height) / granularity;
    const px = unit;
    const places = forkPlaces(rand);
    const first = Math.floor(places(0)() * PINS.length);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    // Wall of tongue and groove boards
    const plank = 0.115;
    ctx.fillStyle = lerpColor(bg, night ? light : dark, night ? 0.1 : 0.08);
    for (let i = -Math.ceil(halfX / plank); i <= halfX / plank; i++) ctx.fillRect(i * plank, -halfY, Math.max(0.004, 0.8 / px), halfY * 2);

    const boards = new Map<string, Board>();
    const start = places(1)();
    const boardAt = (col: number, row: number): Board => {
      const key = `${col},${row}`;
      const known = boards.get(key);
      if (known) return known;
      const own = places(2, col, row);
      const [dx, dy, wide, tall, kind, tint, trim] = rolls(own, 7);
      const cork = ((col + row + (start < 0.5 ? 0 : 1)) & 1) === 0 ? kind < 0.75 : kind < 0.2;
      const shift = (row & 1) * 0.5 + start - 0.5;
      const felts = [enamel.b, enamel.r, enamel.e, enamel.v, enamel.g, enamel.y].filter((color) => contrastRatio(color, bg) > 1.3);
      const color = cork ? lerpColor(lerpColor(enamel.o, enamel.y, 0.4), lerpColor(light, dark, 0.2), 0.5) : felts.length > 0 ? pick(felts, tint) : enamel.k;
      const board: Board = {
        x: (col + shift) * WALL_W + (dx - 0.5) * 0.02,
        y: (row + 0.12) * WALL_H + (dy - 0.5) * 0.05,
        w: mix(0.445, 0.475, wide),
        h: mix(0.295, 0.325, tall),
        cork,
        color,
        trim: luminance(color) > 6 ? pick([enamel.k, enamel.r, enamel.b], trim) : pick([enamel.w, enamel.y, enamel.p], trim),
        rand: own,
      };
      boards.set(key, board);
      return board;
    };
    const boardUnder = (x: number, y: number): Board => {
      const row = Math.round(y / WALL_H - 0.12);
      const shift = (row & 1) * 0.5 + start - 0.5;
      return boardAt(Math.round(x / WALL_W - shift), row);
    };
    const wood = lerpColor(enamel.o, enamel.n, 0.55);
    for (let row = Math.floor(-halfY / WALL_H - 1); row <= halfY / WALL_H + 1; row++) {
      for (let col = Math.floor(-halfX / WALL_W - 1.5); col <= halfX / WALL_W + 1.5; col++) {
        const board = boardAt(col, row);
        if (Math.abs(board.x) > halfX + 0.6 || Math.abs(board.y) > halfY + 0.5) continue;
        ctx.save();
        ctx.translate(board.x, board.y);
        if (board.cork) drawCork(look, board, px, wood);
        else drawFelt(look, board, px, wood);
        ctx.restore();
      }
    }
    ctx.restore();

    // On tiny boards fewer, larger pins stay readable.
    const size = pinSize * Math.max(1, Math.min(1.6, 250 / unit));
    const items = tossLayout(forkRand(rand), {
      width,
      height,
      granularity,
      gap: mix(0.03, 0.006, crowding),
      tiers: [
        { radius: 0.112 * size, jitter: 0.08, fill: mix(0.55, 1, crowding) },
        { radius: 0.092 * size, jitter: 0.08, fill: mix(0.35, 1, crowding) },
        { radius: 0.064 * size, jitter: 0.12, fill: mix(0.2, 1, crowding) },
        { radius: 0.036 * size, jitter: 0.12, fill: mix(0, 1, crowding) },
        { radius: 0.009, jitter: 0.2, fill: 0.11 },
      ],
      accept: (x, y, r) => {
        const [bx, by] = [(x - width / 2) / unit, (y - height / 2) / unit];
        const board = boardUnder(bx, by);
        const edge = r / unit + (r / unit > 0.02 ? 0.006 : 0.03);
        return Math.abs(bx - board.x) <= board.w - edge && Math.abs(by - board.y) <= board.h - edge;
      },
    });
    for (const item of [...items].reverse()) {
      const { rand: own, tier } = item;
      const [bx, by] = [(item.x - width / 2) / unit, (item.y - height / 2) / unit];
      const under = boardUnder(bx, by).color;
      const [turn, a, b, metalRoll, special, other] = rolls(own, 6);
      ctx.save();
      ctx.translate(item.x, item.y);
      if (tier === 4) {
        // Brass tacks fill the smallest gaps
        if (item.r > 1.4) {
          const s = item.r;
          for (const [r, color, d] of [[1, lerpColor(under, dark, 0.45), 0.25], [0.9, lerpColor(gold, dark, 0.25), 0], [0.62, gold, -0.12], [0.24, light, -0.3]] as const) {
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.arc(s * d, s * d, s * r, 0, TAU);
            ctx.fill();
          }
        }
        ctx.restore();
        continue;
      }
      const back = tier < 3 && other < 0.05;
      const cell = [Math.floor(bx / 0.155), Math.floor(by / 0.155)];
      const list = tier === 3 || back ? BUTTONS : PINS;
      const index = cell[0] * 7 + cell[1] * 12 + first;
      const choice = ((index % list.length) + list.length) % list.length;
      const mainIndex = Math.floor(a * look.bright.length);
      const roles = { a: look.bright[mainIndex], b: look.bright[(mainIndex + 1 + Math.floor(b * (look.bright.length - 1))) % look.bright.length] };
      const metal = pick(look.metals, metalRoll);
      ctx.rotate((turn - 0.5) * 0.4);
      if (tier === 0 && !back && special < 0.2) {
        // A pair on a chain
        const size = item.r * 0.56;
        ctx.scale(size, size);
        const second = PINS[(choice + 5) % PINS.length];
        drawChain({ ...look }, -0.9, 0.9, 0.95, metal, size);
        drawChain({ ...look }, -0.9, 0.9, 1.5, metal, size);
        for (const [side, parts] of [[-1, PINS[choice]], [1, second]] as const) {
          ctx.save();
          ctx.translate(side * 0.98, side * 0.08 - 0.25);
          ctx.rotate(side * 0.12);
          ctx.scale(0.9, 0.9);
          drawPin(look, parts, { ...roles, metal, under, scale: size * 0.9, back: false });
          ctx.restore();
        }
      } else {
        if (back) ctx.rotate(1.1 + turn * 2);
        const size = item.r * 0.94;
        ctx.scale(size, size);
        drawPin(look, list[choice], { ...roles, metal, under, scale: size, back });
      }
      ctx.restore();
    }
  },
};
