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
  { type: 'slider', key: 'vesselSize', label: 'Vessel Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'colourMix', label: 'Colour Mix', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'shine', label: 'Shine', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Trace = (ctx: Ctx) => void;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (n: number, length: number) => ((n % length) + length) % length;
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

function glasses(all: readonly string[], light: string, dark: string): Record<Role, string> {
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

interface Room {
  ctx: Ctx;
  light: string;
  dark: string;
  /** The lit wall. */
  wall: string;
  night: boolean;
  shine: number;
  /** Screen pixels per unit of a vessel. */
  px: number;
}
/** Colours of one piece: at the foot, at the lip, in the pattern, and a pale one. */
interface Melt {
  a: string;
  b: string;
  c: string;
  pale: string;
  deep: string;
}

// ── Blown forms, one unit high, with the foot at the origin ─────────────────

/** Half the breadth at each height from 0 to 1. */
type Half = (t: number) => number;
const STEPS = 48;
function blow(points: readonly Dot[]): Half {
  const list = Array.from({ length: STEPS + 1 }, (_, i) => {
    const t = i / STEPS;
    let k = 0;
    while (k < points.length - 2 && points[k + 1][0] < t) k++;
    const [p0, p1, p2, p3] = [points[Math.max(0, k - 1)], points[k], points[k + 1], points[Math.min(points.length - 1, k + 2)]];
    const span = p2[0] - p1[0];
    // Smooth without bulges between the points: flat at a turning point, else the harmonic mean
    const rise = (a: Dot, b: Dot) => (b[0] > a[0] ? (b[1] - a[1]) / (b[0] - a[0]) : 0);
    const slope = (one: number, two: number) => (one * two > 0 ? (2 * one * two) / (one + two) : 0) * span;
    const middle = rise(p1, p2);
    const [m1, m2, u] = [slope(k ? rise(p0, p1) : middle, middle), slope(middle, k < points.length - 2 ? rise(p2, p3) : middle), (t - p1[0]) / span];
    return Math.max(0.012, (2 * u ** 3 - 3 * u ** 2 + 1) * p1[1] + (u ** 3 - 2 * u ** 2 + u) * m1 + (-2 * u ** 3 + 3 * u ** 2) * p2[1] + (u ** 3 - u ** 2) * m2);
  });
  return (t) => {
    const at = Math.max(0, Math.min(STEPS - 1e-6, t * STEPS));
    const k = Math.floor(at);
    return mix(list[k], list[k + 1], at - k);
  };
}
const outlineOf =
  (half: Half, foot = 0.02): Trace =>
  (ctx) => {
    ctx.moveTo(-half(0) + foot, 0);
    ctx.lineTo(half(0) - foot, 0);
    for (let i = 1; i <= STEPS; i++) ctx.lineTo(half(i / STEPS), -i / STEPS);
    ctx.lineTo(-half(1), -1);
    for (let i = STEPS - 1; i > 0; i--) ctx.lineTo(-half(i / STEPS), -i / STEPS);
    ctx.closePath();
  };

/** Draws inside the clipped piece. */
type Work = (room: Room, half: Half, melt: Melt, rand: Rand) => void;

/** A line on the round wall, given by turn and height; the far side shows faintly through the glass. */
function thread({ ctx, px }: Room, half: Half, lines: readonly (readonly Dot[])[], color: string, wide: number, back = 0.3) {
  for (const front of [false, true]) {
    if (!front && back === 0) continue;
    ctx.beginPath();
    for (const line of lines) {
      let open = false;
      for (const [turn, t] of line) {
        const near = Math.cos(turn);
        if (near >= -0.02 === front) {
          const [x, y] = [Math.sin(turn) * half(t) * 0.985, -t + near * half(t) * 0.13];
          if (open) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
          open = true;
        } else open = false;
      }
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = withAlpha(color, front ? 0.92 : back);
    ctx.lineWidth = Math.max(wide * (front ? 1 : 0.8), 0.9 / px);
    ctx.stroke();
  }
}
const coil = (count: number, turns: number, from = 0.04, to = 0.97, start = 0): Dot[][] =>
  Array.from({ length: count }, (_, i) => Array.from({ length: 49 }, (_s, k): Dot => [start + (i / count) * TAU + (k / 48) * turns * TAU, mix(from, to, k / 48)]));
const hoops = (heights: readonly number[]): Dot[][] => heights.map((t) => Array.from({ length: 33 }, (_, k): Dot => [(k / 32) * TAU + Math.PI, t]));

/** A round patch on the wall that gets narrower towards the edge. */
function patch(ctx: Ctx, half: Half, turn: number, t: number, r: number, trace: Trace) {
  ctx.save();
  ctx.translate(Math.sin(turn) * half(t), -t + Math.cos(turn) * half(t) * 0.13);
  ctx.scale(Math.max(0.25, Math.cos(turn)) * r, r);
  trace(ctx);
  ctx.restore();
}
const circle: Trace = (ctx) => {
  ctx.moveTo(1, 0);
  ctx.arc(0, 0, 1, 0, TAU);
};
function bubbles({ ctx, light, px }: Room, half: Half, count: number, from: number, to: number, size: number, rand: Rand) {
  ctx.beginPath();
  const shines: [number, number, number][] = [];
  for (let i = 0; i < count; i++) {
    const [a, b, c] = rolls(rand, 3);
    const t = mix(from, to, a);
    const r = size * mix(0.35, 1, c * c);
    const x = (b * 2 - 1) * Math.max(0, half(t) - r * 1.6);
    ctx.moveTo(x + r, -t);
    ctx.arc(x, -t, r, 0, TAU);
    shines.push([x, -t, r]);
  }
  ctx.fillStyle = withAlpha(light, 0.3);
  ctx.fill();
  ctx.strokeStyle = withAlpha(light, 0.85);
  ctx.lineWidth = Math.max(0.006, 0.6 / px);
  ctx.stroke();
  ctx.fillStyle = light;
  ctx.beginPath();
  for (const [x, y, r] of shines) {
    ctx.moveTo(x - r * 0.1, y - r * 0.35);
    ctx.arc(x - r * 0.35, y - r * 0.35, r * 0.26, 0, TAU);
  }
  ctx.fill();
}

const swirl: Work = (room, half, melt) => {
  thread(room, half, coil(5, 0.9), melt.c, 0.05);
  thread(room, half, coil(5, 0.9, 0.04, 0.97, 0.5), melt.pale, 0.014);
};
const lattice: Work = (room, half, melt) => {
  thread(room, half, coil(12, 0.45, 0.45), melt.pale, 0.009, 0.4);
  thread(room, half, coil(12, -0.45, 0.45), melt.pale, 0.009, 0.4);
  thread(room, half, coil(3, 2.6, 0.06, 0.45), melt.c, 0.022);
};
const flowers: Work = ({ ctx, light, dark }, half, melt, rand) => {
  for (let row = 0; row < 7; row++) {
    for (let col = 0; col < 7; col++) {
      const [turn, t] = [((col + (row % 2) * 0.5) / 7) * Math.PI - Math.PI / 2 + rand() * 0.08, 0.1 + row * 0.115];
      const roll = rand();
      if (Math.abs(turn) > 1.45) continue;
      const ring = [melt.c, melt.pale, melt.b][Math.floor(roll * 3)];
      const heart = contrastingColor(ring, [melt.pale, melt.a, melt.c, dark], 1.4);
      ctx.fillStyle = lerpColor(ring, dark, 0.4);
      ctx.beginPath();
      patch(ctx, half, turn, t, 0.058, circle);
      ctx.fill();
      ctx.fillStyle = ring;
      ctx.beginPath();
      patch(ctx, half, turn, t, 0.052, (c) => {
        for (let k = 0; k < 7; k++) {
          const angle = (k / 7) * TAU;
          c.moveTo(Math.cos(angle) * 0.62 + 0.34, Math.sin(angle) * 0.62);
          c.arc(Math.cos(angle) * 0.62, Math.sin(angle) * 0.62, 0.34, 0, TAU);
        }
      });
      ctx.fill();
      ctx.fillStyle = heart;
      ctx.beginPath();
      patch(ctx, half, turn, t, 0.022, circle);
      ctx.fill();
      ctx.fillStyle = light;
      ctx.beginPath();
      patch(ctx, half, turn, t, 0.009, circle);
      ctx.fill();
    }
  }
};
const meridians =
  (count: number, wide: number, from = 0.02, to = 1): Work =>
  (room, half, melt) => {
    const lines = (shift: number) => Array.from({ length: count }, (_, i) => Array.from({ length: 25 }, (_s, k): Dot => [((i + shift) / count) * TAU, mix(from, to, k / 24)]));
    thread(room, half, lines(0), melt.c, wide, 0.25);
    thread(room, half, lines(0.5), melt.pale, wide * 0.45, 0.25);
  };
/** Threads wound on hot, then combed into arches. */
const festoon: Work = (room, half, melt) => {
  for (let i = 0; i < 9; i++) {
    const line = Array.from({ length: 81 }, (_, k): Dot => {
      const turn = (k / 80) * TAU - Math.PI;
      return [turn, 0.12 + i * 0.075 + 0.07 * Math.abs(Math.sin(turn * 3 + 0.4))];
    });
    thread(room, half, [line], [melt.c, melt.pale, melt.b][i % 3], i % 3 === 1 ? 0.014 : 0.03, 0);
  }
};
const trailed: Work = (room, half, melt) => {
  thread(room, half, coil(1, 7, 0.08, 0.5), melt.c, 0.026, 0.2);
  thread(room, half, coil(1, 4, 0.58, 0.8), melt.pale, 0.018, 0.2);
};
const spots: Work = ({ ctx, light }, half, melt) => {
  for (let row = 0; row < 5; row++) {
    for (let col = 0; col < 5; col++) {
      const [turn, t] = [((col + (row % 2) * 0.5 + 0.25) / 5) * Math.PI - Math.PI / 2, 0.12 + row * 0.13];
      if (Math.abs(turn) > 1.4) continue;
      for (const [r, color] of [[0.05, (row + col) % 2 ? melt.c : melt.pale], [0.024, (row + col) % 2 ? melt.pale : melt.c]] as const) {
        ctx.fillStyle = color;
        ctx.beginPath();
        patch(ctx, half, turn, t, r, circle);
        ctx.fill();
      }
      ctx.fillStyle = withAlpha(light, 0.7);
      ctx.beginPath();
      patch(ctx, half, turn - 0.05, t + 0.02, 0.009, circle);
      ctx.fill();
    }
  }
};
const crackle: Work = ({ ctx, light, px }, half, melt, rand) => {
  const [cols, rows] = [6, 9];
  const nodes = Array.from({ length: rows + 1 }, (_, r) => Array.from({ length: cols + 1 }, (_c, c): Dot => {
    const t = Math.min(1, Math.max(0, (r + (rand() - 0.5) * 0.8) / rows));
    return [(((c + (r % 2) * 0.5 + (rand() - 0.5) * 0.6) / cols) * 2 - 1) * half(t) * 1.05, -t];
  }));
  ctx.beginPath();
  nodes.forEach((row, r) => row.forEach(([x, y], c) => {
    for (const next of [row[c + 1], nodes[r + 1]?.[c], nodes[r + 1]?.[c + (r % 2 ? 1 : -1)]]) {
      if (!next || rand() < 0.12) continue;
      ctx.moveTo(x, y);
      ctx.lineTo(next[0], next[1]);
    }
  }));
  ctx.strokeStyle = withAlpha(melt.deep, 0.35);
  ctx.lineWidth = Math.max(0.016, 1 / px);
  ctx.stroke();
  ctx.strokeStyle = withAlpha(light, 0.85);
  ctx.lineWidth = Math.max(0.008, 0.7 / px);
  ctx.stroke();
};
/** Bubbles of different glass, joined while hot. */
const joined: Work = (room, half, melt) => {
  const { ctx } = room;
  for (const [from, to, color] of [[0, 0.24, melt.a], [0.24, 0.48, melt.c], [0.48, 1, melt.b]] as const) {
    ctx.fillStyle = withAlpha(color, 0.62);
    ctx.beginPath();
    const line = (t: number, back: boolean) => {
      for (let k = 0; k <= 12; k++) {
        const turn = ((back ? 12 - k : k) / 12) * Math.PI - Math.PI / 2;
        ctx.lineTo(Math.sin(turn) * half(t) * 1.02, -t + Math.cos(turn) * half(t) * 0.13);
      }
    };
    line(from, false);
    line(to, true);
    ctx.fill();
  }
  thread(room, half, hoops([0.24, 0.48]), melt.pale, 0.016, 0.3);
};
const freckles: Work = ({ ctx, px }, half, melt, rand) => {
  for (const [color, count] of [[melt.c, 70], [melt.pale, 46], [melt.b, 40]] as const) {
    ctx.fillStyle = withAlpha(color, 0.9);
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const [a, b, c] = rolls(rand, 3);
      const t = a ** 1.5;
      const r = Math.max(mix(0.006, 0.018, c), 0.6 / px);
      ctx.ellipse((b * 2 - 1) * half(t), -t, r * 1.3, r * 0.8, b * 3, 0, TAU);
      ctx.closePath();
    }
    ctx.fill();
  }
};
/** A coloured drop inside a thick clear coat, with a string of air. */
const sunk: Work = (room, half, melt) => {
  const { ctx, light } = room;
  const inner = (grow: number, from: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i <= 30; i++) ctx.lineTo(half(mix(from, 1, i / 30)) * grow, -mix(from, 1, i / 30));
    for (let i = 30; i >= 0; i--) ctx.lineTo(-half(mix(from, 1, i / 30)) * grow, -mix(from, 1, i / 30));
    ctx.fill();
  };
  inner(0.76, 0.07, withAlpha(melt.c, 0.55));
  inner(0.52, 0.13, withAlpha(melt.b, 0.75));
  ctx.fillStyle = withAlpha(light, 0.85);
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const [y, r] = [-0.17 - i * 0.07, 0.022 - i * 0.0025];
    ctx.moveTo(r, y);
    ctx.arc(0, y, r, 0, TAU);
  }
  ctx.fill();
};
const airy: Work = (room, half, _melt, rand) => bubbles(room, half, 34, 0.05, 0.86, 0.034, rand);
/** A flower under the dome. */
const garden: Work = (room, half, melt, rand) => {
  const { ctx, light, dark } = room;
  ctx.fillStyle = withAlpha(lerpColor(melt.a, dark, 0.25), 0.85);
  ctx.beginPath();
  ctx.ellipse(0, -0.1, half(0.2) * 0.86, 0.1, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = melt.pale;
  ctx.beginPath();
  for (let i = 0; i < 26; i++) {
    const [a, b] = rolls(rand, 2);
    const [x, y] = [Math.cos(a * TAU) * half(0.2) * 0.76 * Math.sqrt(b), -0.1 + Math.sin(a * TAU) * 0.08 * Math.sqrt(b)];
    ctx.moveTo(x + 0.02, y);
    ctx.arc(x, y, 0.02, 0, TAU);
  }
  ctx.fill();
  for (const [x, y, r, color] of [[-0.3, -0.36, 0.17, melt.b], [0.32, -0.34, 0.17, melt.b], [0, -0.5, 0.26, melt.c]] as const) {
    for (const [grow, tone] of [[1, lerpColor(color, dark, 0.25)], [0.86, color]] as const) {
      ctx.fillStyle = tone;
      ctx.beginPath();
      for (let k = 0; k < 6; k++) {
        const angle = (k / 6) * TAU + 0.3;
        ctx.ellipse(x + Math.cos(angle) * r * 0.55, y + Math.sin(angle) * r * 0.42, r * 0.46 * grow, r * 0.27 * grow, angle * 0.9, 0, TAU);
        ctx.closePath();
      }
      ctx.fill();
    }
    ctx.fillStyle = contrastingColor(color, [melt.pale, light, dark], 1.4);
    ctx.beginPath();
    ctx.ellipse(x, y, r * 0.24, r * 0.19, 0, 0, TAU);
    ctx.fill();
  }
  bubbles(room, half, 7, 0.55, 0.9, 0.04, rand);
};
const blush: Work = (room, half, melt, rand) => {
  thread(room, half, coil(7, 0.18, 0.05, 0.8), melt.c, 0.02, 0);
  bubbles(room, half, 9, 0.1, 0.6, 0.022, rand);
};

// ── The pieces ──────────────────────────────────────────────────────────────

/** Blown rod: a handle, a stem or a fin. */
function rod({ ctx, light, px }: Room, color: string, deep: string, wide: number, trace: Trace) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [tone, w] of [[lerpColor(color, deep, 0.75), 1], [withAlpha(color, 0.95), 0.72], [withAlpha(light, 0.45), 0.3]] as const) {
    ctx.beginPath();
    trace(ctx);
    ctx.strokeStyle = tone;
    ctx.lineWidth = Math.max(wide * w, 0.8 / px);
    ctx.stroke();
  }
}

interface Piece {
  /** Height on the shelf. */
  tall: number;
  half: Half;
  shape: Trace;
  work: Work;
  /** Open at the top. */
  mouth?: boolean;
  /** Breadth to each side, when handles or fins reach past the body. */
  reach: number;
  under?: (room: Room, melt: Melt) => void;
  over?: (room: Room, melt: Melt, rand: Rand) => void;
}
const turned = (tall: number, points: readonly Dot[], work: Work, more: Partial<Piece> = {}): Piece => {
  const half = blow(points);
  return { tall, half, shape: outlineOf(half), work, mouth: true, reach: Math.max(...points.map(([, x]) => x)), ...more };
};
const stopper = (size: number, long = 0) => (room: Room, melt: Melt) => {
  const { ctx, light } = room;
  rod(room, melt.b, melt.deep, size * 0.8, (c) => {
    c.moveTo(0, -0.99);
    c.lineTo(0, -1.03 - long * 0.5);
  });
  const y = -1.03 - long - size * 0.8;
  ctx.fillStyle = lerpColor(melt.c, melt.deep, 0.55);
  ctx.beginPath();
  if (long) ctx.ellipse(0, y, size * 0.8, size * 1.5, 0, 0, TAU);
  else ctx.arc(0, y, size, 0, TAU);
  ctx.fill();
  ctx.fillStyle = melt.c;
  ctx.beginPath();
  ctx.ellipse(size * 0.06, y + size * 0.06, size * (long ? 0.62 : 0.82), size * (long ? 1.25 : 0.82), 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = withAlpha(light, 0.8);
  ctx.beginPath();
  ctx.ellipse(-size * 0.3, y - size * 0.35, size * 0.2, size * 0.3, 0.6, 0, TAU);
  ctx.fill();
};
const foot = (wide: number) => (room: Room, melt: Melt) => {
  const { ctx } = room;
  ctx.fillStyle = lerpColor(melt.a, melt.deep, 0.5);
  ctx.beginPath();
  ctx.ellipse(0, -0.02, wide, 0.034, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = lerpColor(melt.a, melt.pale, 0.3);
  ctx.beginPath();
  ctx.ellipse(0, -0.03, wide * 0.92, 0.022, 0, 0, TAU);
  ctx.fill();
};

const FISH = pathOf(
  'M-0.74 -0.5 C-0.6 -0.86 -0.06 -1 0.3 -0.68 C0.44 -0.82 0.64 -0.96 0.86 -1 C0.76 -0.74 0.74 -0.56 0.86 -0.26 C0.66 -0.28 0.44 -0.38 0.3 -0.46 C0 -0.1 -0.56 -0.12 -0.74 -0.5 Z',
);
const BIRD = pathOf('M-0.6 -0.72 C-0.56 -1 -0.16 -1.04 -0.08 -0.76 C0.08 -0.68 0.4 -0.7 0.86 -0.98 C0.8 -0.56 0.56 -0.06 0.08 -0.03 C-0.32 0 -0.6 -0.26 -0.52 -0.56 C-0.56 -0.6 -0.6 -0.66 -0.6 -0.72 Z');
const WING = pathOf('M-0.22 -0.5 C0 -0.64 0.36 -0.62 0.62 -0.74 C0.52 -0.4 0.22 -0.2 -0.02 -0.24 C-0.18 -0.28 -0.26 -0.4 -0.22 -0.5 Z');
const CAP = pathOf('M-0.5 -0.5 C-0.5 -0.84 -0.24 -1 0 -1 C0.24 -1 0.5 -0.84 0.5 -0.5 C0.5 -0.42 0.3 -0.4 0 -0.4 C-0.3 -0.4 -0.5 -0.42 -0.5 -0.5 Z');
const SWEET = pathOf('M-0.42 -0.5 C-0.4 -0.86 -0.2 -1 0 -1 C0.2 -1 0.4 -0.86 0.42 -0.5 C0.4 -0.14 0.2 0 0 0 C-0.2 0 -0.4 -0.14 -0.42 -0.5 Z');
const WRAPPER = pathOf('M0.38 -0.5 L0.92 -0.92 L0.86 -0.72 L1 -0.62 L0.88 -0.5 L1 -0.36 L0.86 -0.26 L0.92 -0.08 Z M-0.38 -0.5 L-0.92 -0.92 L-0.86 -0.72 L-1 -0.62 L-0.88 -0.5 L-1 -0.36 L-0.86 -0.26 L-0.92 -0.08 Z');
const SHELL: Trace = (ctx) => {
  ctx.moveTo(0.5, -0.56);
  ctx.arc(0.08, -0.56, 0.42, 0, TAU);
  ctx.closePath();
};

const flat = (x: number): Half => () => x;
function eye({ ctx, light, dark }: Room, x: number, y: number, r: number) {
  for (const [grow, tone] of [[1, light], [0.58, dark]] as const) {
    ctx.fillStyle = tone;
    ctx.beginPath();
    ctx.arc(x, y, r * grow, 0, TAU);
    ctx.fill();
  }
  ctx.fillStyle = light;
  ctx.beginPath();
  ctx.arc(x + r * 0.18, y - r * 0.2, r * 0.2, 0, TAU);
  ctx.fill();
}
function fill({ ctx, px }: Room, trace: Trace, color: string, deep: string, alpha = 0.85) {
  ctx.beginPath();
  trace(ctx);
  ctx.fillStyle = withAlpha(color, alpha);
  ctx.fill();
  ctx.strokeStyle = withAlpha(deep, 0.85);
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(0.014, 0.8 / px);
  ctx.stroke();
}

const PIECES: readonly Piece[] = [
  // Bottle with twisted colour
  turned(0.44, [[0, 0.17], [0.04, 0.2], [0.5, 0.2], [0.62, 0.15], [0.72, 0.055], [0.94, 0.05], [0.96, 0.075], [1, 0.075]], swirl, { over: stopper(0.075) }),
  // Round vase with little flowers
  turned(0.34, [[0, 0.19], [0.05, 0.27], [0.4, 0.45], [0.68, 0.34], [0.84, 0.17], [0.93, 0.17], [1, 0.23]], flowers),
  // Bowl with a wavy lip
  {
    ...turned(0.21, [[0, 0.3], [0.07, 0.26], [0.16, 0.36], [0.5, 0.74], [0.85, 0.98], [1, 1.06]], meridians(20, 0.045), { mouth: false }),
    over: (room, melt) => {
      const { ctx, light } = room;
      const lip = (deep: number): Dot[] => Array.from({ length: 61 }, (_, i): Dot => {
        const angle = (i / 60) * TAU;
        return [Math.cos(angle) * 1.08, -1 + Math.sin(angle) * deep + Math.sin(angle * 9) * 0.085];
      });
      const trace: Trace = (c) => lip(0.15).forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
      ctx.beginPath();
      trace(ctx);
      ctx.fillStyle = withAlpha(lerpColor(melt.b, melt.deep, 0.45), 0.6);
      ctx.fill();
      rod(room, melt.c, melt.deep, 0.07, trace);
      ctx.strokeStyle = withAlpha(light, 0.5);
      ctx.lineWidth = 0.014;
      ctx.stroke();
    },
  },
  // Fish with bands
  {
    tall: 0.25,
    half: flat(0.8),
    shape: FISH,
    reach: 0.84,
    work: (room, _half, melt, rand) => {
      const { ctx } = room;
      ctx.lineWidth = 0.1;
      [[-0.3, melt.c], [-0.1, melt.pale], [0.08, melt.c], [0.24, melt.pale]].forEach(([x, tone]) => {
        ctx.strokeStyle = withAlpha(tone as string, 0.9);
        ctx.beginPath();
        ctx.moveTo((x as number) - 0.05, -1);
        ctx.quadraticCurveTo((x as number) + 0.16, -0.55, (x as number) - 0.05, -0.05);
        ctx.stroke();
      });
      ctx.lineWidth = 0.03;
      ctx.strokeStyle = withAlpha(melt.c, 0.8);
      ctx.beginPath();
      for (const y of [-0.86, -0.72, -0.58, -0.44, -0.34]) {
        ctx.moveTo(0.4, -0.58);
        ctx.lineTo(0.9, y);
      }
      ctx.stroke();
      ctx.save();
      ctx.translate(-0.25, 0);
      bubbles(room, flat(0.36), 9, 0.3, 0.75, 0.035, rand);
      ctx.restore();
    },
    under: (room, melt) => {
      fill(room, pathOf('M-0.3 -0.3 C-0.34 -0.12 -0.44 -0.02 -0.5 0 L0.12 0 C0.02 -0.08 0 -0.2 0.02 -0.3 Z'), melt.b, melt.deep);
      fill(room, pathOf('M-0.3 -0.82 C-0.2 -1.06 0.06 -1.18 0.3 -1.12 C0.22 -1 0.2 -0.9 0.22 -0.76 Z'), melt.b, melt.deep);
    },
    over: (room, melt) => {
      eye(room, -0.47, -0.6, 0.085);
      rod(room, melt.c, melt.deep, 0.05, (c) => {
        c.moveTo(-0.755, -0.5);
        c.arc(-0.79, -0.5, 0.035, 0, TAU);
      });
    },
  },
  // Goblet with a net of white threads
  turned(0.4, [[0, 0.2], [0.03, 0.17], [0.07, 0.035], [0.18, 0.03], [0.24, 0.06], [0.3, 0.03], [0.42, 0.035], [0.5, 0.15], [0.68, 0.225], [0.88, 0.215], [1, 0.235]], lattice, { under: foot(0.2) }),
  // Decanter with cracks
  turned(0.42, [[0, 0.25], [0.04, 0.3], [0.3, 0.32], [0.46, 0.24], [0.58, 0.09], [0.86, 0.075], [0.94, 0.11], [1, 0.11]], crackle, {
    reach: 0.4,
    under: (room, melt) =>
      rod(room, melt.b, melt.deep, 0.05, (c) => {
        c.moveTo(0.06, -0.84);
        c.bezierCurveTo(0.34, -0.96, 0.46, -0.66, 0.24, -0.43);
      }),
    over: stopper(0.07, 0.08),
  }),
  // Bird with freckles
  {
    tall: 0.2,
    half: flat(0.8),
    shape: BIRD,
    reach: 0.84,
    work: (room, _half, melt, rand) => freckles(room, flat(0.72), melt, rand),
    over: (room, melt) => {
      const { ctx, light } = room;
      fill(room, WING, melt.b, melt.deep, 0.75);
      ctx.strokeStyle = withAlpha(light, 0.6);
      ctx.lineWidth = 0.025;
      ctx.beginPath();
      ctx.moveTo(-0.1, -0.44);
      ctx.quadraticCurveTo(0.2, -0.46, 0.44, -0.6);
      ctx.moveTo(-0.06, -0.34);
      ctx.quadraticCurveTo(0.14, -0.36, 0.32, -0.46);
      ctx.stroke();
      fill(room, pathOf('M-0.58 -0.84 L-0.82 -0.72 L-0.56 -0.68 Z'), contrastingColor(melt.a, [melt.c, melt.pale], 1.3), melt.deep, 1);
      eye(room, -0.38, -0.8, 0.055);
    },
  },
  // Paperweight
  turned(0.19, [[0, 0.44], [0.06, 0.56], [0.35, 0.64], [0.62, 0.56], [0.85, 0.36], [0.96, 0.16], [1, 0.03]], garden, { mouth: false }),
  // Bud vase, a drop in clear glass
  turned(0.45, [[0, 0.12], [0.04, 0.17], [0.2, 0.2], [0.38, 0.12], [0.55, 0.05], [0.85, 0.036], [0.95, 0.055], [1, 0.1]], sunk),
  // Gourd with a wound thread
  turned(0.38, [[0, 0.16], [0.05, 0.24], [0.24, 0.31], [0.46, 0.17], [0.54, 0.15], [0.68, 0.21], [0.82, 0.13], [0.9, 0.075], [0.96, 0.08], [1, 0.12]], trailed),
  // Jug with spots
  turned(0.33, [[0, 0.24], [0.05, 0.31], [0.3, 0.38], [0.55, 0.33], [0.75, 0.21], [0.88, 0.2], [1, 0.27]], spots, {
    reach: 0.5,
    under: (room, melt) =>
      rod(room, melt.c, melt.deep, 0.065, (c) => {
        c.moveTo(0.2, -0.9);
        c.bezierCurveTo(0.56, -1.04, 0.62, -0.5, 0.34, -0.4);
      }),
  }),
  // Amphora with combed arches
  turned(0.44, [[0, 0.12], [0.03, 0.13], [0.07, 0.07], [0.25, 0.21], [0.46, 0.265], [0.62, 0.22], [0.74, 0.085], [0.9, 0.07], [0.96, 0.1], [1, 0.12]], festoon, {
    reach: 0.32,
    under: (room, melt) =>
      rod(room, melt.b, melt.deep, 0.042, (c) => {
        for (const side of [-1, 1]) {
          c.moveTo(side * 0.07, -0.9);
          c.bezierCurveTo(side * 0.3, -0.96, side * 0.34, -0.74, side * 0.19, -0.64);
        }
      }),
  }),
  // Sweet in its paper
  {
    tall: 0.1,
    half: flat(0.42),
    shape: SWEET,
    reach: 1,
    work: ({ ctx }, _half, melt) => {
      ctx.lineWidth = 0.13;
      for (let i = 0; i < 6; i++) {
        ctx.strokeStyle = withAlpha(i % 2 ? melt.pale : melt.c, 0.95);
        ctx.beginPath();
        ctx.moveTo(-0.62 + i * 0.2, 0.1);
        ctx.bezierCurveTo(-0.6 + i * 0.2, -0.5, -0.3 + i * 0.2, -0.5, -0.28 + i * 0.2, -1.1);
        ctx.stroke();
      }
    },
    under: (room, melt) => {
      const { ctx, light } = room;
      fill(room, WRAPPER, melt.b, melt.deep, 0.75);
      ctx.strokeStyle = withAlpha(light, 0.7);
      ctx.lineWidth = 0.035;
      ctx.beginPath();
      for (const side of [-1, 1]) for (const y of [-0.74, -0.5, -0.26]) {
        ctx.moveTo(side * 0.5, -0.5 + (y + 0.5) * 0.25);
        ctx.lineTo(side * 0.84, y);
      }
      ctx.stroke();
    },
  },
  // Pear
  turned(0.22, [[0, 0.2], [0.06, 0.36], [0.3, 0.46], [0.52, 0.36], [0.72, 0.22], [0.9, 0.17], [1, 0.04]], blush, {
    mouth: false,
    over: (room, melt) => {
      rod(room, melt.c, melt.deep, 0.06, (c) => {
        c.moveTo(0, -0.97);
        c.quadraticCurveTo(0.02, -1.12, 0.1, -1.2);
      });
      fill(room, pathOf('M0.04 -1.06 C0.14 -1.26 0.36 -1.26 0.5 -1.12 C0.36 -0.98 0.16 -0.94 0.04 -1.06 Z'), melt.b, melt.deep, 0.9);
    },
  }),
  // Tumbler with coloured rods
  turned(0.24, [[0, 0.27], [0.04, 0.3], [0.5, 0.33], [1, 0.38]], meridians(18, 0.055, 0.04, 0.96)),
  // Scent bottle of three colours
  turned(0.27, [[0, 0.26], [0.05, 0.33], [0.36, 0.38], [0.6, 0.3], [0.74, 0.1], [0.92, 0.085], [1, 0.14]], joined, { over: stopper(0.12, 0.1) }),
  // Snail
  {
    tall: 0.19,
    half: flat(0.5),
    shape: SHELL,
    reach: 0.8,
    work: ({ ctx }, _half, melt) => {
      for (const [tone, wide, shift] of [[melt.c, 0.11, 0], [melt.pale, 0.03, 0.5]] as const) {
        ctx.strokeStyle = withAlpha(tone, 0.95);
        ctx.lineWidth = wide;
        ctx.beginPath();
        for (let i = 0; i <= 60; i++) {
          const [angle, r] = [(i / 60) * TAU * 2.4 + 1.6 + shift, mix(0.42, 0.02, i / 60)];
          ctx.lineTo(0.08 + Math.cos(angle) * r, -0.56 + Math.sin(angle) * r);
        }
        ctx.stroke();
      }
    },
    under: (room, melt) => {
      rod(room, melt.b, melt.deep, 0.17, (c) => {
        c.moveTo(0.74, -0.08);
        c.lineTo(-0.36, -0.09);
        c.quadraticCurveTo(-0.6, -0.1, -0.6, -0.42);
      });
      rod(room, melt.b, melt.deep, 0.05, (c) => {
        c.moveTo(-0.62, -0.46);
        c.lineTo(-0.74, -0.76);
        c.moveTo(-0.58, -0.46);
        c.lineTo(-0.5, -0.76);
      });
      eye(room, -0.74, -0.8, 0.07);
      eye(room, -0.5, -0.8, 0.07);
    },
  },
  // Mushroom
  {
    tall: 0.23,
    half: flat(0.5),
    shape: CAP,
    reach: 0.52,
    work: ({ ctx, light }, _half, melt) => {
      ctx.fillStyle = withAlpha(melt.pale, 0.95);
      ctx.beginPath();
      for (const [x, y, r] of [[-0.3, -0.62, 0.07], [-0.1, -0.82, 0.08], [0.06, -0.56, 0.065], [0.22, -0.76, 0.07], [0.38, -0.55, 0.05]]) {
        ctx.moveTo(x + r, y);
        ctx.ellipse(x, y, r, r * 0.85, 0, 0, TAU);
      }
      ctx.fill();
      ctx.fillStyle = withAlpha(light, 0.2);
      ctx.fillRect(-0.5, -0.47, 1, 0.1);
    },
    under: (room, melt) => fill(room, pathOf('M-0.12 -0.45 C-0.1 -0.24 -0.16 -0.1 -0.22 0 L0.22 0 C0.16 -0.1 0.1 -0.24 0.12 -0.45 Z'), lerpColor(melt.b, melt.pale, 0.35), melt.deep, 0.9),
  },
];
/** Tall ones for the back of the shelf. */
const TALL = [0, 5, 8, 11, 4, 9];
/** Round ones that hang on a string. */
const HANGING: readonly Piece[] = [
  turned(0.15, [[0, 0.05], [0.12, 0.3], [0.45, 0.5], [0.8, 0.34], [0.95, 0.1], [1, 0.06]], swirl, { mouth: false }),
  turned(0.19, [[0, 0.02], [0.14, 0.2], [0.34, 0.27], [0.6, 0.16], [0.86, 0.05], [1, 0.03]], airy, { mouth: false }),
];

function drawPiece(room: Room, piece: Piece, melt: Melt, rand: Rand, simple = false, behind?: () => void) {
  const { ctx, light, wall, night, shine, px } = room;
  const { half, shape, work, mouth } = piece;
  if (!simple) piece.under?.(room, melt);
  ctx.save();
  ctx.beginPath();
  shape(ctx);
  ctx.clip();
  // Lit wall behind the glass, then whatever stands there, moved by the curve
  ctx.fillStyle = withAlpha(lerpColor(wall, light, night ? 0.3 : 0.6), behind ? 0.94 : 0.55);
  ctx.fillRect(-1.2, -1.2, 2.4, 1.4);
  behind?.();
  const melting = ctx.createLinearGradient(0, 0, 0, -1);
  melting.addColorStop(0, withAlpha(melt.a, 0.88));
  melting.addColorStop(0.45, withAlpha(lerpColor(melt.a, melt.b, 0.4), 0.74));
  melting.addColorStop(1, withAlpha(melt.b, 0.82));
  ctx.fillStyle = melting;
  ctx.fillRect(-1.2, -1.2, 2.4, 1.4);
  if (!simple && px > 16) work(room, half, melt, rand);
  // Light gathers in the middle, the edges go dark
  const reach = half(0.35);
  const glow = ctx.createRadialGradient(reach * 0.2, -0.36, 0, reach * 0.2, -0.36, Math.max(0.3, reach * 0.95));
  glow.addColorStop(0, withAlpha(light, 0.2 + 0.22 * shine));
  glow.addColorStop(1, withAlpha(light, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(-1.2, -1.2, 2.4, 1.4);
  ctx.lineJoin = 'round';
  ctx.beginPath();
  shape(ctx);
  for (const [wide, alpha] of simple ? [[0.09, 0.4]] : [[0.15, 0.16], [0.08, 0.26], [0.035, 0.55]]) {
    ctx.strokeStyle = withAlpha(melt.deep, alpha);
    ctx.lineWidth = wide;
    ctx.stroke();
  }
  ctx.restore();
  ctx.beginPath();
  shape(ctx);
  ctx.strokeStyle = withAlpha(melt.deep, simple ? 0.5 : 0.95);
  ctx.lineWidth = Math.max(0.011, 0.8 / px);
  ctx.stroke();
  if (simple) return;

  if (mouth) {
    const w = half(1);
    ctx.beginPath();
    ctx.ellipse(0, -1, w, w * 0.17 + 0.008, 0, 0, TAU);
    ctx.fillStyle = withAlpha(lerpColor(melt.b, melt.deep, 0.4), 0.8);
    ctx.fill();
    ctx.strokeStyle = melt.deep;
    ctx.lineWidth = Math.max(0.026, 1 / px);
    ctx.stroke();
    ctx.strokeStyle = lerpColor(melt.b, light, 0.5);
    ctx.lineWidth = Math.max(0.013, 0.6 / px);
    ctx.stroke();
  }
  piece.over?.(room, melt, rand);
  // Reflections
  const strength = 0.2 + 0.7 * shine;
  ctx.fillStyle = withAlpha(light, strength);
  ctx.beginPath();
  if (half(0.2) === half(0.7)) {
    const x = piece.shape === SHELL ? -0.1 : piece.shape === FISH ? -0.2 : piece.shape === BIRD ? -0.3 : -0.2;
    const y = piece.shape === FISH ? -0.76 : piece.shape === BIRD ? -0.9 : -0.8;
    ctx.ellipse(x, y, 0.13, 0.035, -0.45, 0, TAU);
    ctx.moveTo(x + 0.21, y - 0.02);
    ctx.ellipse(x + 0.19, y - 0.045, 0.028, 0.022, 0, 0, TAU);
  } else {
    const strip = (from: number, to: number, side: number, outer: number, wide: number) => {
      for (let i = 0; i <= 12; i++) {
        const t = mix(from, to, i / 12);
        ctx[i ? 'lineTo' : 'moveTo'](side * half(t) * outer, -t);
      }
      for (let i = 12; i >= 0; i--) {
        const t = mix(from, to, i / 12);
        ctx.lineTo(side * (half(t) * outer - wide * Math.sin((i / 12) * Math.PI) ** 0.6), -t);
      }
      ctx.closePath();
    };
    strip(0.14, 0.5, -1, 0.84, half(0.3) * 0.2);
    strip(0.55, 0.62, -1, 0.82, half(0.58) * 0.2);
    strip(0.7, 0.93, -1, 0.7, half(0.8) * 0.24);
    strip(0.1, 0.4, 1, 0.87, half(0.3) * 0.06);
  }
  ctx.fill();
  if (mouth !== false && half(0) > 0.06) {
    // Thick foot
    ctx.fillStyle = withAlpha(light, 0.45);
    ctx.beginPath();
    ctx.ellipse(0.02, -0.022, half(0) * 0.62, 0.011, 0, 0, TAU);
    ctx.fill();
  }
}

const PITCH = 0.6;
const BOARD = 0.026;

// scheme-mode: semantic — bg for the wall, all foreground colours and their tints for the glass and its light
export const blownGlassShelf: PatternGenerator = {
  name: 'blown-glass-shelf',
  displayName: 'Blown Glass Shelf',
  description:
    'Hand-blown glass on lit shelves: bottles, vases, goblets, wavy bowls, fish, birds and paperweights with swirls, bubbles, threads and little flowers that throw coloured light on the wall. Glassware, studio glass, colourful.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const vesselSize = getParam(options, paramDefs, 'vesselSize');
    const colourMix = getParam(options, paramDefs, 'colourMix');
    const shine = getParam(options, paramDefs, 'shine');
    const granularity = getParam(options, paramDefs, 'granularity');

    const all = [bg, ...fgColors];
    const light = all.reduce((best, color) => (luminance(color) > luminance(best) ? color : best));
    const deepest = all.reduce((best, color) => (luminance(color) < luminance(best) ? color : best));
    const dark = contrastRatio(light, deepest) < 4 ? lerpColor(deepest, '#000000', 0.68) : deepest;
    const night = contrastRatio(bg, light) > contrastRatio(bg, dark);
    const glass = glasses(all, light, dark);
    const plain = Math.min(width, height) / granularity;
    // Tiny pieces get a little larger, and fewer, so their colours stay readable.
    const unit = plain * Math.max(1, Math.min(1.5, (240 / plain) ** 0.7));
    const pitch = PITCH * mix(1, vesselSize, 0.9);
    const places = forkPlaces(rand);
    const [startX, startY, startPiece, startTone] = rolls(places(0), 4);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const wall = night ? lerpColor(bg, light, 0.1) : bg;
    // In the order of the colour wheel: neighbours melt into each other without going grey
    const roles: Role[] = ['r', 'o', 'y', 'g', 's', 'b', 'v', 'p'];
    const meltOf = (order: number, own: Rand): Melt => {
      const [mixed, second, third] = rolls(own, 3);
      const first = wrap(order * 3 + Math.floor(startTone * roles.length), roles.length);
      const a = glass[roles[first]];
      const many = mixed < colourMix;
      const other = (step: number) => glass[roles[wrap(first + step, roles.length)]];
      const b = many ? other([-2, -1, 1, 2][Math.floor(second * 4)]) : lerpColor(a, light, 0.35);
      const c = many ? contrastingColor(lerpColor(a, b, 0.5), [other(3 + Math.floor(third * 3)), other(4), light, dark], 1.35) : contrastingColor(a, [lerpColor(a, dark, 0.45), light], 1.35);
      return { a, b, c, pale: lerpColor(light, a, 0.06), deep: lerpColor(lerpColor(a, b, 0.3), dark, 0.55) };
    };
    const room = (px: number): Room => ({ ctx, light, dark, wall, night, shine, px });

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const rows = Math.ceil(halfY / pitch) + 1;
    for (let row = -rows; row <= rows; row++) {
      const floor = (row + 0.34 + startY * 0.32) * pitch;
      const top = floor - pitch + BOARD;
      if (top - 0.1 > halfY || floor + 0.2 < -halfY) continue;
      // Light comes up from the shelf
      const lamp = ctx.createLinearGradient(0, floor, 0, top);
      lamp.addColorStop(0, lerpColor(bg, light, night ? 0.3 : 0.9));
      lamp.addColorStop(0.55, lerpColor(bg, light, night ? 0.1 : 0.3));
      lamp.addColorStop(0.9, night ? bg : lerpColor(bg, glass.b, 0.09));
      ctx.fillStyle = lamp;
      ctx.fillRect(-halfX, top, halfX * 2, pitch - BOARD);

      interface Stand {
        x: number;
        y: number;
        size: number;
        piece: Piece;
        melt: Melt;
        flip: number;
        rand: Rand;
      }
      const at = ({ x, y, size, flip }: Stand, draw: () => void) => {
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(size * flip, size);
        draw();
        ctx.restore();
      };
      const start = (startX - 0.5 + (row & 1) * 0.5) * 0.3;
      const front: Stand[] = [];
      for (const side of [-1, 1]) {
        let x = start;
        for (let i = side > 0 ? 0 : 1; i < 4000 && Math.abs(x) < halfX + 0.4; i++) {
          const slot = side * i;
          const own = places(1, row, slot);
          const [grow, gap, flip] = rolls(own, 3);
          const piece = PIECES[wrap(slot * 5 + row * 7 + Math.floor(startPiece * PIECES.length), PIECES.length)];
          const size = piece.tall * mix(0.92, 1.12, grow) * vesselSize;
          // Neighbours may overlap a little, so that their colours mix
          const w = Math.max(0.1, piece.reach * 2 * size + mix(-0.035, 0.02, gap));
          front.push({ x: x + (side * w) / 2, y: floor - 0.004, size, piece, melt: meltOf(slot + row * 3, own), flip: flip < 0.5 && piece.shape !== FISH ? 1 : flip < 0.5 ? -1 : 1, rand: own });
          x += side * w;
        }
      }
      const back: Stand[] = [];
      const step = 0.33 * vesselSize;
      for (let i = Math.floor((-halfX - 0.3) / step); i <= (halfX + 0.3) / step; i++) {
        const own = places(2, row, i);
        const [keep, shift, grow] = rolls(own, 3);
        const piece = PIECES[TALL[wrap(i * 2 + row + Math.floor(startPiece * 6), TALL.length)]];
        if (keep > 0.72) continue;
        back.push({ x: (i + startX + (shift - 0.5) * 0.4) * step, y: floor - 0.018, size: piece.tall * mix(1.0, 1.14, grow) * vesselSize, piece, melt: meltOf(i + row * 5 + 4, own), flip: 1, rand: own });
      }

      // Coloured light on the wall, thrown to the right
      for (const stand of [...back, ...front]) {
        const { x, y, size, piece, melt } = stand;
        ctx.save();
        ctx.translate(x + size * 0.1, y);
        ctx.transform(size, 0, size * -0.42, size * 0.86, 0, 0);
        for (const [grow, tone, alpha] of [[1.06, melt.a, 0.1 + 0.2 * shine], [0.8, melt.b, 0.08 + 0.18 * shine], [0.45, light, 0.12 + 0.3 * shine]] as const) {
          ctx.save();
          ctx.translate(0, (grow - 1) * 0.45);
          ctx.scale(grow, grow);
          ctx.fillStyle = withAlpha(tone, alpha);
          ctx.beginPath();
          piece.shape(ctx);
          ctx.fill();
          ctx.restore();
        }
        ctx.restore();
      }
      // Things that hang from the shelf above
      const hang = 0.41;
      for (let i = Math.floor((-halfX - 0.2) / hang); i <= (halfX + 0.2) / hang; i++) {
        const own = places(3, row, i);
        const [keep, shift, kind, drop] = rolls(own, 4);
        if (keep > 0.5) continue;
        const piece = HANGING[kind < 0.55 ? 0 : 1];
        const size = piece.tall * vesselSize * 0.72;
        const [x, y] = [(i + shift * 0.8 + startX) * hang, top + size + mix(0.03, 0.08, drop)];
        ctx.strokeStyle = withAlpha(night ? light : dark, 0.55);
        ctx.lineWidth = Math.max(0.0025, 0.6 / unit);
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, y - size);
        ctx.stroke();
        const stand: Stand = { x, y, size, piece, melt: meltOf(i * 3 + row + 1, own), flip: 1, rand: own };
        at(stand, () => drawPiece(room(unit * size), piece, stand.melt, own));
      }

      for (const stand of back) at(stand, () => drawPiece(room(unit * stand.size), stand.piece, stand.melt, stand.rand));
      // Haze between the back and the front of the shelf
      ctx.fillStyle = withAlpha(lerpColor(bg, light, night ? 0.16 : 0.6), 0.2);
      ctx.fillRect(-halfX, top, halfX * 2, pitch - BOARD);
      // Board of thick glass
      const slab = lerpColor(lerpColor(bg, glass.s, 0.45), light, night ? 0.1 : 0.35);
      ctx.fillStyle = slab;
      ctx.fillRect(-halfX, floor - 0.024, halfX * 2, BOARD + 0.024);
      for (const { x, size, piece, melt } of front) {
        for (const [grow, alpha] of [[1.25, 0.2], [0.85, 0.3]]) {
          ctx.fillStyle = withAlpha(melt.a, alpha);
          ctx.beginPath();
          ctx.ellipse(x + size * 0.14, floor - 0.008, Math.max(0.03, piece.reach * size * 0.8) * grow, 0.0135, 0, 0, TAU);
          ctx.fill();
        }
      }
      ctx.fillStyle = lerpColor(slab, dark, 0.38);
      ctx.fillRect(-halfX, floor + BOARD * 0.3, halfX * 2, BOARD * 0.7);
      ctx.fillStyle = lerpColor(slab, light, 0.75);
      ctx.fillRect(-halfX, floor + BOARD * 0.18, halfX * 2, BOARD * 0.22);

      for (const stand of front) {
        const { x, size, piece } = stand;
        const reach = piece.reach * size;
        const near = size * unit > 70 ? back.filter((other) => Math.abs(other.x - x) < reach * 1.3 + other.piece.reach * other.size) : [];
        at(stand, () =>
          drawPiece(room(unit * size), piece, stand.melt, stand.rand, false, () => {
            if (near.length === 0) return;
            // Back into the shelf's own measure, drawn in and turned round by the curved wall
            ctx.save();
            ctx.scale(stand.flip / size, 1 / size);
            ctx.scale(-0.72, 0.94);
            ctx.translate(-x, -floor + 0.004);
            for (const other of near) at(other, () => drawPiece(room(unit * other.size), other.piece, other.melt, other.rand, true));
            ctx.restore();
          }),
        );
      }
    }
    ctx.restore();
  },
};
