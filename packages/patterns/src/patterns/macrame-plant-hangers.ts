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
  { type: 'slider', key: 'hangerSize', label: 'Hanger Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'knots', label: 'Knot Work', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'plants', label: 'Plant Growth', min: 0.4, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Trace = (ctx: Ctx) => void;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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

function tones(all: readonly string[], light: string, dark: string): Record<Role, string> {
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

interface Room {
  ctx: Ctx;
  tone: Record<Role, string>;
  light: string;
  dark: string;
  bg: string;
  wood: string;
  shade: string;
  night: boolean;
  /** Deep, middle and pale green. */
  green: readonly [string, string, string];
  /** Screen pixels per unit of a hanger. */
  px: number;
}

// ── Cord and knots ──────────────────────────────────────────────────────────

/** One or more cords on the same level: dark edge, yarn, twist. */
function cords({ ctx, dark, light, px }: Room, color: string, wide: number, trace: Trace) {
  const w = Math.max(wide, 1.5 / px);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace(ctx);
  ctx.strokeStyle = lerpColor(color, dark, 0.55);
  ctx.lineWidth = w + Math.max(0.0055, 0.9 / px);
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = w;
  ctx.stroke();
  if (w * px < 3.4) return;
  ctx.lineCap = 'butt';
  ctx.setLineDash([w * 0.3, w * 0.55]);
  ctx.strokeStyle = withAlpha(lerpColor(color, dark, 0.6), 0.32);
  ctx.lineWidth = w * 0.82;
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = withAlpha(light, 0.4);
  ctx.lineWidth = w * 0.24;
  ctx.stroke();
}

const straight =
  (...points: Dot[]): Trace =>
  (ctx) =>
    points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));

/** A cord that swings from side to side `count` times between two points, which may lie on a slant. */
const swing =
  ([x0, y0]: Dot, [x1, y1]: Dot, reach: number, count: number, side: number): Trace =>
  (ctx) => {
    const long = Math.hypot(x1 - x0, y1 - y0);
    const [dx, dy] = [(x1 - x0) / long, (y1 - y0) / long];
    const at = (along: number, off: number): Dot => [x0 + dx * along - dy * off, y0 + dy * along + dx * off];
    const step = long / count;
    ctx.moveTo(...at(0, side * reach * 0.5));
    for (let i = 0; i < count; i++) {
      const s = i % 2 ? -side : side;
      const [a, b, c] = [at((i + 0.1) * step, s * reach * 1.25), at((i + 0.55) * step, s * reach * 1.25), at((i + 0.5) * step, 0)];
      const d = at((i + 1) * step, -s * reach * 0.62);
      ctx.bezierCurveTo(...a, ...at((i + 0.3) * step, s * reach * 1.3), ...at((i + 0.42) * step, s * reach * 0.7));
      ctx.quadraticCurveTo(...(i < count - 1 ? c : b), ...d);
    }
  };

/** Square knots: two cords swing against each other around the straight ones in the middle. */
function squareKnots(room: Room, color: string, from: Dot, to: Dot, reach: number, wide: number) {
  const long = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const count = Math.max(2, Math.round(long / Math.max(wide * 2.1, 3.4 / room.px)));
  cords(room, color, wide, swing(from, to, reach, count, -1));
  cords(room, color, wide * 0.9, straight(from, to));
  cords(room, color, wide, swing(from, to, reach, count, 1));
}

/** Half knots, always in the same direction, wind round the middle like a stair. */
function spiralKnots(room: Room, color: string, from: Dot, to: Dot, reach: number, wide: number) {
  const long = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const [dx, dy] = [(to[0] - from[0]) / long, (to[1] - from[1]) / long];
  const step = Math.max(wide * 0.92, 2 / room.px);
  const count = Math.max(2, Math.round(long / step));
  cords(room, color, wide, straight(from, to));
  for (let i = 0; i < count; i++) {
    const along = ((i + 0.5) / count) * long;
    const swell = reach * (0.72 + 0.5 * Math.abs(Math.sin(i * 0.52)));
    const lean = step * 0.95;
    const at = (a: number, off: number): Dot => [from[0] + dx * a - dy * off, from[1] + dy * a + dx * off];
    cords(room, color, wide, (ctx) => {
      ctx.moveTo(...at(along - lean, swell));
      ctx.quadraticCurveTo(...at(along + lean * 0.4, swell * 0.4), ...at(along + lean, -swell));
    });
  }
}

/** Cord wound round all the others. */
function gather(room: Room, color: string, x: number, y0: number, y1: number, half: number, wide: number) {
  const count = Math.max(2, Math.round((y1 - y0) / Math.max(wide, 2.2 / room.px)));
  for (let i = 0; i < count; i++) {
    const y = y0 + ((i + 0.5) / count) * (y1 - y0);
    cords(room, color, wide * 0.95, straight([x - half, y - wide * 0.12], [x + half, y + wide * 0.12]));
  }
}

function bead({ ctx, dark, light, px }: Room, x: number, y: number, r: number, color: string) {
  ctx.fillStyle = color;
  ctx.strokeStyle = lerpColor(color, dark, 0.5);
  ctx.lineWidth = Math.max(0.005, 0.7 / px);
  ctx.beginPath();
  ctx.ellipse(x, y, r, r * 0.88, 0, 0, TAU);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = withAlpha(light, 0.6);
  ctx.beginPath();
  ctx.ellipse(x - r * 0.35, y - r * 0.35, r * 0.28, r * 0.18, -0.6, 0, TAU);
  ctx.fill();
}

// ── Leaves: the stem ends at the origin, the tip is one unit up ─────────────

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

const HEART = pathOf('M0 0 C-0.18 0.12 -0.5 0.04 -0.48 -0.3 C-0.46 -0.62 -0.16 -0.8 0 -1 C0.16 -0.8 0.46 -0.62 0.48 -0.3 C0.5 0.04 0.18 0.12 0 0 Z');
const OVAL = pathOf('M0 0 C-0.34 -0.2 -0.36 -0.7 0 -1 C0.36 -0.7 0.34 -0.2 0 0 Z');
const SLIM = pathOf('M0 0 C-0.2 -0.25 -0.17 -0.7 0 -1 C0.17 -0.7 0.2 -0.25 0 0 Z');
const IVY = pathOf('M0 0 L-0.2 0.08 L-0.52 -0.1 L-0.36 -0.3 L-0.52 -0.6 L-0.2 -0.55 L0 -1 L0.2 -0.55 L0.52 -0.6 L0.36 -0.3 L0.52 -0.1 L0.2 0.08 Z');
const SPLIT = pathOf(
  'M0 0 C-0.2 0.14 -0.5 0.1 -0.56 -0.14 L-0.24 -0.24 L-0.6 -0.27 C-0.61 -0.4 -0.57 -0.48 -0.53 -0.54 L-0.2 -0.44 L-0.46 -0.68 C-0.36 -0.82 -0.2 -0.92 0 -1 C0.2 -0.92 0.36 -0.82 0.46 -0.68 L0.2 -0.44 L0.53 -0.54 C0.57 -0.48 0.61 -0.4 0.6 -0.27 L0.24 -0.24 L0.56 -0.14 C0.5 0.1 0.2 0.14 0 0 Z',
);

interface Leaf {
  x: number;
  y: number;
  turn: number;
  size: number;
}
/** Leaves of one colour, with a thin dark edge and a pale rib. */
function leaves({ ctx, dark, light, px }: Room, shape: Trace, color: string, list: readonly Leaf[], rib = true) {
  if (list.length === 0) return;
  const each = (trace: Trace) => {
    ctx.beginPath();
    for (const { x, y, turn, size } of list) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.scale(size, size);
      trace(ctx);
      ctx.restore();
    }
  };
  each(shape);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = lerpColor(color, dark, 0.45);
  ctx.lineWidth = Math.max(0.0055, 0.6 / px);
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
  if (!rib || list[0].size * px < 9) return;
  each((c) => {
    c.moveTo(0, -0.05);
    c.lineTo(0, -0.82);
  });
  ctx.strokeStyle = withAlpha(light, 0.5);
  ctx.lineWidth = Math.max(0.004, 0.5 / px);
  ctx.stroke();
}
function stems({ ctx, px }: Room, color: string, wide: number, trace: Trace) {
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(wide, 0.8 / px);
  ctx.beginPath();
  trace(ctx);
  ctx.stroke();
}

/** Vines from the rim down, as points with the direction they run in. */
function vines(count: number, reach: number, long: number, steps: number, rand: Rand): Dot[][] {
  return Array.from({ length: count }, (_, i) => {
    const [a, b, c] = rolls(rand, 3);
    const side = count === 1 ? 0 : (i / (count - 1)) * 2 - 1;
    const x0 = side * reach * 0.8;
    const length = long * mix(0.45, 1, a) * (1 - 0.25 * Math.abs(Math.sin(i * 2.4)));
    return Array.from({ length: steps + 1 }, (_step, k): Dot => {
      const t = k / steps;
      return [x0 + side * reach * 0.45 * Math.sin(Math.min(1, t * 2.4) * 1.57) + Math.sin(t * 5 + b * TAU) * 0.014 + (c - 0.5) * 0.05 * t, -0.03 * Math.sin(Math.min(1, t * 4) * Math.PI) + length * t];
    });
  });
}
const alongVines =
  (lines: readonly Dot[][]): Trace =>
  (ctx) => {
    for (const line of lines) line.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  };

/** Rim at the origin; `reach` is half the breadth of the pot. */
type Grow = (room: Room, reach: number, lush: number, rand: Rand) => void;
interface Plant {
  /** Behind the front cords. */
  up?: Grow;
  /** Over the rim and the cords. */
  down?: Grow;
}
const many = (count: number, lush: number) => Math.max(2, Math.round(count * mix(0.45, 1.08, lush)));

function vineLeaves(shape: Trace, size: number, count: number, long: number, steps: number, second: (room: Room) => string, swingOut = 0.9): Grow {
  return (room, reach, lush, rand) => {
    const { green } = room;
    const lines = vines(many(count, lush), reach, long * mix(0.5, 1.1, lush), steps, rand);
    stems(room, lerpColor(green[0], room.dark, 0.2), 0.006, alongVines(lines));
    const [one, two]: [Leaf[], Leaf[]] = [[], []];
    for (const line of lines) {
      line.forEach(([x, y], k) => {
        const side = k % 2 ? 1 : -1;
        (rand() < 0.68 ? one : two).push({ x, y, turn: Math.PI - side * swingOut * mix(0.6, 1.1, rand()), size: size * mix(0.75, 1.1, rand()) * (1 - 0.3 * (k / line.length)) });
      });
    }
    leaves(room, shape, green[1], one);
    leaves(room, shape, second(room), two);
  };
}
/** A tuft that hides the rim. */
const tuft = (shape: Trace, size: number, count: number, spread: number, second: (room: Room) => string): Grow => (room, reach, lush, rand) => {
  const total = many(count, lush);
  const lists: Leaf[][] = [[], [], []];
  for (let i = 0; i < total; i++) {
    const t = total === 1 ? 0 : (i / (total - 1)) * 2 - 1;
    lists[Math.floor(rand() * 3)].push({ x: t * reach * 0.55, y: 0.015, turn: t * spread + (rand() - 0.5) * 0.3, size: size * mix(0.7, 1.1, rand()) * (1 - 0.2 * Math.abs(t)) });
  }
  leaves(room, shape, room.green[0], lists[0]);
  leaves(room, shape, room.green[1], lists[1]);
  leaves(room, shape, second(room), lists[2]);
};

const PLANTS: readonly Plant[] = [
  // String of pearls
  {
    up: tuft(OVAL, 0.05, 14, 1.4, ({ green }) => green[2]),
    down: (room, reach, lush, rand) => {
      const { ctx, green, dark, light, px } = room;
      const lines = vines(many(13, lush), reach, 0.44 * mix(0.5, 1.1, lush), 22, rand);
      stems(room, green[0], 0.004, alongVines(lines));
      const r = Math.max(0.0105, 1.1 / px);
      for (const [tone, grow, shift] of [[lerpColor(green[1], dark, 0.45), 0.004, 0], [green[1], 0, 0], [withAlpha(light, 0.65), -r * 0.66, -r * 0.3]] as const) {
        ctx.fillStyle = tone;
        ctx.beginPath();
        for (const line of lines) {
          line.forEach(([x, y], k) => {
            const at = x + (k % 2 ? 0.006 : -0.006) + shift;
            ctx.moveTo(at + r + grow, y + shift);
            ctx.arc(at, y + shift, r + grow, 0, TAU);
          });
        }
        ctx.fill();
      }
    },
  },
  // Ivy
  { up: tuft(IVY, 0.095, 9, 1.5, ({ green }) => green[2]), down: vineLeaves(IVY, 0.075, 6, 0.42, 9, ({ green }) => green[2]) },
  // Fern
  {
    up: (room, reach, lush, rand) => {
      const { green } = room;
      const count = many(13, lush);
      for (let i = 0; i < count; i++) {
        const t = ((i * 5) % count) / (count - 1);
        const side = t * 2 - 1;
        const long = mix(0.2, 0.29, rand()) * mix(0.75, 1.05, lush);
        const [ex, ey] = [side * long * 1.02, -long * (1 - 0.85 * side * side) + 0.1 * side * side];
        const [mx, my] = [ex * 0.45, Math.min(-0.1, ey * 1.05 - 0.09)];
        const color = green[i % 3];
        const at = (u: number): Dot => [2 * u * (1 - u) * mx + u * u * ex + side * reach * 0.4 * (1 - u), 2 * u * (1 - u) * my + u * u * ey];
        const list: Leaf[] = [];
        const pairs = 13;
        for (let k = 1; k <= pairs; k++) {
          const u = k / pairs;
          const [[x, y], [bx, by]] = [at(u), at(u - 0.06)];
          const angle = Math.atan2(y - by, x - bx) + Math.PI / 2;
          const size = 0.054 * Math.sin((0.25 + 0.72 * (1 - u)) * Math.PI) ** 0.8 + 0.012;
          list.push({ x, y, turn: angle - 1.15, size }, { x, y, turn: angle + 1.15, size });
        }
        leaves(room, SLIM, color, list, false);
        stems(room, lerpColor(color, room.light, 0.35), 0.0055, (ctx) => {
          ctx.moveTo(...at(0));
          ctx.quadraticCurveTo(mx, my, ex, ey);
        });
      }
    },
  },
  // Spider plant
  {
    up: (room, reach, lush, rand) => {
      const { ctx, green, light, dark, px } = room;
      const count = many(17, lush);
      const blade = (x0: number, y0: number, side: number, long: number, wide: number, color: string) => {
        const [ex, ey] = [x0 + side * long, y0 - long * (0.95 - 1.25 * Math.abs(side) ** 1.6)];
        const [mx, my] = [x0 + side * long * 0.42, y0 - long * 1.05];
        const trace = (w: number) => {
          ctx.beginPath();
          ctx.moveTo(x0 - w, y0);
          ctx.quadraticCurveTo(mx - w, my, ex, ey);
          ctx.quadraticCurveTo(mx + w, my + w * 1.8, x0 + w, y0);
          ctx.closePath();
        };
        trace(wide);
        ctx.strokeStyle = lerpColor(color, dark, 0.45);
        ctx.lineWidth = Math.max(0.0055, 0.6 / px);
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.fill();
        trace(wide * 0.34);
        ctx.fillStyle = lerpColor(green[2], light, 0.6);
        ctx.fill();
      };
      for (let i = 0; i < count; i++) {
        const t = ((i * 7) % count) / (count - 1);
        const side = t * 2 - 1;
        blade(side * reach * 0.5, 0.02, side, mix(0.18, 0.28, rand()) * mix(0.7, 1.05, lush), 0.014, green[i % 2]);
      }
      // Runners with little plants
      const runners = many(3, lush);
      for (let i = 0; i < runners; i++) {
        const side = i % 2 ? 1 : -1;
        const [x, y] = [side * mix(0.17, 0.23, rand()), mix(0.2, 0.4, rand())];
        stems(room, lerpColor(green[2], light, 0.2), 0.006, (c) => {
          c.moveTo(side * reach * 0.3, 0);
          c.quadraticCurveTo(side * 0.2, -0.12, x, y);
        });
        for (const s of [-0.95, 0.95, -0.5, 0.5, 0]) blade(x, y, s, 0.065, 0.007, green[1]);
      }
    },
  },
  // Heart leaves, some with cream
  { up: tuft(HEART, 0.12, 9, 1.4, ({ green, light }) => lerpColor(green[2], light, 0.45)), down: vineLeaves(HEART, 0.085, 5, 0.46, 9, ({ green, light }) => lerpColor(green[2], light, 0.45), 0.7) },
  // Snake plant
  {
    up: (room, reach, lush, rand) => {
      const { ctx, green, dark, light, px, tone } = room;
      const count = many(9, lush);
      for (let i = 0; i < count; i++) {
        const t = ((i * 4) % count) / Math.max(1, count - 1);
        const side = t * 2 - 1;
        const [long, w] = [mix(0.18, 0.3, rand()) * mix(0.8, 1.05, lush), 0.026];
        const [x0, x1] = [side * reach * 0.62, side * reach * 1.0 + (rand() - 0.5) * 0.03];
        const trace = () => {
          ctx.beginPath();
          ctx.moveTo(x0 - w * 0.7, 0.03);
          ctx.quadraticCurveTo(mix(x0, x1, 0.5) - w * 1.35, -long * 0.6, x1, -long);
          ctx.quadraticCurveTo(mix(x0, x1, 0.5) + w * 1.35, -long * 0.6, x0 + w * 0.7, 0.03);
        };
        trace();
        ctx.fillStyle = green[i % 2];
        ctx.fill();
        ctx.save();
        ctx.clip();
        ctx.strokeStyle = withAlpha(lerpColor(green[2], light, 0.4), 0.8);
        ctx.lineWidth = Math.max(0.006, 0.7 / px);
        ctx.beginPath();
        for (let y = 0; y > -long; y -= 0.026) {
          const x = mix(x0, x1, -y / long);
          ctx.moveTo(x - w * 1.3, y);
          ctx.quadraticCurveTo(x - w * 0.4, y - 0.014, x, y);
          ctx.quadraticCurveTo(x + w * 0.4, y + 0.014, x + w * 1.3, y - 0.004);
        }
        ctx.stroke();
        ctx.restore();
        trace();
        ctx.strokeStyle = contrastingColor(green[i % 2], [tone.y, light, dark], 1.4);
        ctx.lineWidth = Math.max(0.008, 0.8 / px);
        ctx.stroke();
      }
    },
  },
  // Split leaves
  {
    up: (room, reach, lush, rand) => {
      const count = many(7, lush);
      const list = Array.from({ length: count }, (_, i): Leaf => {
        const side = (((i * 3) % count) / (count - 1)) * 2 - 1;
        return { x: side * 0.16, y: -0.07 - 0.13 * (1 - side * side) - rand() * 0.05, turn: side * 1.25 + (rand() - 0.5) * 0.3, size: mix(0.14, 0.18, rand()) };
      });
      stems(room, room.green[0], 0.01, (ctx) => {
        for (const { x, y } of list) {
          ctx.moveTo(x * reach * 2, 0.02);
          ctx.quadraticCurveTo(x * 0.5, y * 0.7, x, y);
        }
      });
      list.forEach((leaf, i) => leaves(room, SPLIT, room.green[i % 3 === 2 ? 2 : i % 2], [leaf]));
    },
  },
  // Rosettes
  {
    up: (room, reach, lush, rand) => {
      const { tone, green, light } = room;
      const spots: Dot[] = [[-reach * 0.5, -0.025], [reach * 0.52, -0.02], [0, -0.055]];
      spots.forEach(([x, y], i) => {
        const [size, spin] = [mix(0.08, 0.1, lush) * (i === 2 ? 1.25 : 0.95), rand()];
        const color = [green[1], lerpColor(tone.p, green[2], 0.35), green[2]][i];
        for (const [ring, n] of [[1, 9], [0.7, 7], [0.42, 5]]) {
          leaves(room, OVAL, lerpColor(color, light, (1 - ring) * 0.6), Array.from({ length: n }, (_, k): Leaf => ({ x, y, turn: ((k + spin + ring) / n) * TAU, size: size * ring })), false);
        }
      });
    },
    down: vineLeaves(OVAL, 0.045, 4, 0.2, 7, ({ green }) => green[2]),
  },
  // Cactus with flowers
  {
    up: (room, _reach, lush, rand) => {
      const { ctx, green, dark, light, tone, px } = room;
      const list: [number, number, number][] = [[-0.065, 0.055, 0.17], [0.07, 0.05, 0.12], [0.008, 0.052, 0.24]];
      for (const [x, w, h0] of list) {
        const h = h0 * mix(0.75, 1.1, lush);
        const color = green[x > 0.05 ? 2 : x < 0 ? 0 : 1];
        ctx.fillStyle = color;
        ctx.strokeStyle = lerpColor(color, dark, 0.45);
        ctx.lineWidth = Math.max(0.0055, 0.6 / px);
        ctx.beginPath();
        ctx.roundRect(x - w, -h, w * 2, h + 0.03, w);
        ctx.fill();
        ctx.stroke();
        ctx.beginPath();
        for (const at of [-0.5, 0, 0.5]) {
          ctx.moveTo(x + at * w * 0.6, -h + w * 0.25);
          ctx.quadraticCurveTo(x + at * w * 1.6, -h + w, x + at * w * 1.3, 0.02);
        }
        ctx.stroke();
        ctx.fillStyle = withAlpha(light, 0.8);
        ctx.beginPath();
        for (let y = -h + w * 0.6; y < 0; y += 0.028) for (const at of [-0.75, -0.25, 0.25, 0.75]) ctx.rect(x + at * w * 1.1 - 0.003, y + rand() * 0.004, 0.006, 0.006);
        ctx.fill();
        const flower = contrastingColor(color, [x > 0 ? tone.p : tone.r, tone.y, light], 1.5);
        leaves(room, OVAL, flower, [-1.1, -0.55, 0, 0.55, 1.1].map((turn): Leaf => ({ x, y: -h + 0.012, turn, size: 0.05 })), false);
      }
    },
  },
  // Painted leaves
  {
    up: (room, reach, lush, rand) => {
      const { ctx, green, light, dark, tone, px } = room;
      const count = many(10, lush);
      for (let i = 0; i < count; i++) {
        const side = (((i * 3) % count) / (count - 1)) * 2 - 1;
        const leaf = { x: side * reach * 0.5, y: 0.015, turn: side * 1.4 + (rand() - 0.5) * 0.25, size: mix(0.17, 0.24, rand()) * mix(0.8, 1.05, lush) };
        const color = i % 4 === 3 ? contrastingColor(room.bg, [lerpColor(tone.v, green[0], 0.3), green[0]], 1.2) : green[i % 2];
        leaves(room, OVAL, color, [leaf], false);
        if (leaf.size * px < 14) continue;
        ctx.save();
        ctx.translate(leaf.x, leaf.y);
        ctx.rotate(leaf.turn);
        ctx.scale(leaf.size, leaf.size);
        ctx.strokeStyle = contrastingColor(color, [lerpColor(green[2], light, 0.4), light, dark], 1.4);
        ctx.lineCap = 'round';
        ctx.lineWidth = 0.035;
        ctx.beginPath();
        ctx.moveTo(0, -0.08);
        ctx.lineTo(0, -0.88);
        for (let k = 0; k < 5; k++) {
          const y = -0.26 - k * 0.13;
          const w = 0.17 * Math.sin(((-y - 0.05) / 0.95) * Math.PI) + 0.02;
          ctx.moveTo(-w, y - 0.07);
          ctx.lineTo(0, y);
          ctx.lineTo(w, y - 0.07);
        }
        ctx.stroke();
        ctx.restore();
      }
    },
  },
  // Geranium
  {
    up: (room, reach, lush, rand) => {
      const { ctx, green, tone, light, dark, px, bg } = room;
      const total = many(5, lush);
      const heads = Array.from({ length: total }, (_, i): Dot => {
        const side = (i / (total - 1)) * 2 - 1;
        return [side * 0.17 + (rand() - 0.5) * 0.02, -0.15 - 0.09 * (1 - side * side) - rand() * 0.05];
      });
      stems(room, green[0], 0.007, (c) => {
        for (const [x, y] of heads) {
          c.moveTo(x * reach * 2.4, 0.02);
          c.quadraticCurveTo(x * 0.6, y * 0.6, x, y);
        }
      });
      tuft(HEART, 0.095, 13, 1.5, ({ green: list }) => list[2])(room, reach, lush, rand);
      const color = contrastingColor(bg, [rand() < 0.6 ? tone.r : tone.p, tone.v, dark], 1.35);
      for (const [x, y] of heads) {
        ctx.fillStyle = color;
        ctx.strokeStyle = lerpColor(color, dark, 0.4);
        ctx.lineWidth = Math.max(0.0055, 0.6 / px);
        ctx.beginPath();
        for (let k = 0; k < 9; k++) {
          const [r, angle] = k ? [0.032, (k / 8) * TAU] : [0, 0];
          const [cx, cy] = [x + Math.cos(angle) * r, y + Math.sin(angle) * r * 0.85];
          ctx.moveTo(cx + 0.02, cy);
          ctx.arc(cx, cy, 0.02, 0, TAU);
        }
        ctx.stroke();
        ctx.fill();
        ctx.fillStyle = withAlpha(light, 0.7);
        ctx.beginPath();
        for (let k = 0; k < 6; k++) ctx.rect(x + Math.cos(k * 1.9) * 0.028 - 0.003, y + Math.sin(k * 1.9) * 0.024 - 0.003, 0.007, 0.007);
        ctx.fill();
      }
    },
    down: vineLeaves(HEART, 0.06, 4, 0.16, 5, ({ green }) => green[2]),
  },
  // String of hearts
  { up: tuft(HEART, 0.05, 9, 1.5, ({ tone, green }) => lerpColor(tone.p, green[2], 0.25)), down: vineLeaves(HEART, 0.042, 9, 0.5, 11, ({ tone, green }) => lerpColor(tone.p, green[2], 0.25), 0.8) },
  // Thick tails
  {
    up: tuft(OVAL, 0.05, 11, 1.5, ({ green }) => green[2]),
    down: (room, reach, lush, rand) => {
      const { green, light } = room;
      const lines = vines(many(6, lush), reach, 0.36 * mix(0.5, 1.1, lush), 13, rand);
      for (const [i, line] of lines.entries()) {
        const color = lerpColor(green[i % 2 ? 1 : 2], light, 0.18);
        [...line].reverse().forEach(([x, y]) => leaves(room, OVAL, color, [-0.75, 0.75, 0].map((turn): Leaf => ({ x, y: y - 0.008, turn: Math.PI + turn, size: 0.036 })), false));
      }
    },
  },
  // Purple leaves
  {
    up: tuft(SLIM, 0.13, 12, 1.5, ({ tone, green }) => lerpColor(tone.v, green[0], 0.15)),
    down: vineLeaves(SLIM, 0.09, 6, 0.32, 9, ({ tone, green }) => lerpColor(tone.v, green[0], 0.15), 0.75),
  },
];

// ── Pots: the rim is at the origin ──────────────────────────────────────────

function drawPot({ ctx, dark, light, tone, px }: Room, kind: number, color: string, second: string, reach: number, deep: number) {
  const foot = reach * [0.66, 0.5, 0.86, 0.6][kind];
  const trace = () => {
    ctx.beginPath();
    ctx.moveTo(-reach, 0);
    ctx.lineTo(reach, 0);
    if (kind === 1) ctx.bezierCurveTo(reach * 1.18, deep * 0.55, foot * 1.35, deep, foot, deep);
    else if (kind === 3) ctx.bezierCurveTo(reach * 1.05, deep * 0.4, foot * 1.5, deep * 0.62, foot, deep);
    else ctx.lineTo(foot, deep);
    ctx.lineTo(-foot, deep);
    if (kind === 1) ctx.bezierCurveTo(-foot * 1.35, deep, -reach * 1.18, deep * 0.55, -reach, 0);
    else if (kind === 3) ctx.bezierCurveTo(-foot * 1.5, deep * 0.62, -reach * 1.05, deep * 0.4, -reach, 0);
    ctx.closePath();
  };
  trace();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.fillStyle = second;
  ctx.strokeStyle = second;
  ctx.lineWidth = Math.max(0.011, 0.9 / px);
  ctx.beginPath();
  if (kind === 0) {
    for (let i = 0; i <= 12; i++) ctx.lineTo(-reach + (i / 12) * reach * 2, deep * (i % 2 ? 0.4 : 0.62));
    ctx.stroke();
    ctx.fillRect(-reach, deep * 0.76, reach * 2, 0.012);
  } else if (kind === 1) {
    for (let i = 0; i < 3; i++) for (let k = 0; k < 8; k++) {
      const [x, y] = [-reach + ((k + (i % 2) * 0.5) / 7.5) * reach * 2, deep * (0.3 + i * 0.22)];
      ctx.moveTo(x + 0.011, y);
      ctx.arc(x, y, 0.011, 0, TAU);
    }
    ctx.fill();
  } else if (kind === 2) {
    ctx.fillRect(-reach, deep * 0.62, reach * 2, deep);
  } else {
    for (let i = 0; i < 5; i++) {
      const x = -reach + ((i + 0.5) / 5) * reach * 2;
      ctx.moveTo(x - 0.022, deep * 0.66);
      ctx.arc(x, deep * 0.66, 0.022, Math.PI, 0);
    }
    ctx.stroke();
  }
  const round = ctx.createLinearGradient(-reach, 0, reach, 0);
  round.addColorStop(0, withAlpha(light, 0.28));
  round.addColorStop(0.35, withAlpha(light, 0.1));
  round.addColorStop(0.6, withAlpha(dark, 0));
  round.addColorStop(1, withAlpha(dark, 0.4));
  ctx.fillStyle = round;
  ctx.fillRect(-reach * 1.3, 0, reach * 2.6, deep);
  ctx.restore();
  ctx.strokeStyle = lerpColor(color, dark, 0.5);
  ctx.lineWidth = Math.max(0.006, 0.7 / px);
  trace();
  ctx.stroke();
  // Soil and rim
  ctx.fillStyle = lerpColor(tone.n, dark, 0.45);
  ctx.beginPath();
  ctx.ellipse(0, -0.004, reach * 0.98, 0.022, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = lerpColor(color, light, 0.22);
  ctx.beginPath();
  ctx.ellipse(0, -0.004, reach * 1.05, 0.03, 0, 0, Math.PI);
  ctx.ellipse(0, -0.006, reach * 0.95, 0.017, 0, Math.PI, 0, true);
  ctx.fill();
  ctx.stroke();
}

// ── A hanger from its ring at the origin ────────────────────────────────────

interface Hanger {
  plant: Plant;
  pot: number;
  potColor: string;
  potSecond: string;
  color: string;
  beads: string;
  /** Length of the knotted rope above the four arms. */
  rope: number;
  spiral: boolean;
  net: boolean;
  knots: number;
  lush: number;
}

function drawHanger(room: Room, hanger: Hanger, rand: Rand) {
  const { ctx, px, dark, light, wood, tone } = room;
  const { color, rope, spiral, net, knots, lush, plant } = hanger;
  const plantRand = forkPlaces(rand);
  const [beadRoll, potRoll] = rolls(rand, 2);
  const w = 0.0125;
  const knot = spiral ? spiralKnots : squareKnots;
  const top = 0.075;
  const split = top + rope;
  const reach = mix(0.105, 0.125, potRoll);
  const deep = [0.165, 0.15, 0.155, 0.17][hanger.pot];
  const rim = split + mix(0.24, 0.28, potRoll);
  const bottom = rim + deep;
  const tie = bottom + 0.035;
  const outer = reach + 0.016;
  const inner = reach * 0.36;

  // Back cords, seen above the pot
  cords(room, lerpColor(color, dark, 0.25), w, (c) => {
    for (const x of [-0.6, 0.62]) {
      c.moveTo(0, split);
      c.lineTo(x * reach, rim - 0.01);
    }
  });
  // Outer arms, two cords each
  for (const side of [-1, 1]) {
    cords(room, color, w, (c) => {
      for (const off of [-0.006, 0.006]) {
        c.moveTo(side * 0.006 + off, split);
        c.lineTo(side * outer + off * 0.6, rim + 0.02);
      }
    });
    if (knots > 0.35) {
      const [t0, t1] = [mix(0.42, 0.3, knots), mix(0.5, 0.78, knots)];
      const at = (t: number): Dot => [side * mix(0.006, outer, t), mix(split, rim + 0.02, t)];
      knot(room, color, at(t0), at(t1), 0.015, w * 0.9);
    }
  }
  ctx.save();
  ctx.translate(0, rim);
  plant.up?.(room, reach, lush, plantRand(1));
  drawPot(room, hanger.pot, hanger.potColor, hanger.potSecond, reach, deep);
  ctx.restore();

  // Front arms, then the net round the pot
  const mid = rim + deep * 0.55;
  const under: Dot = [0, tie];
  const potAt = (t: number) => mix(outer, reach * 0.78, t);
  cords(room, color, w, (c) => {
    for (const side of [-1, 1]) {
      for (const off of [-0.006, 0.006]) {
        c.moveTo(side * 0.004 + off, split);
        c.lineTo(side * inner + off, rim + 0.03);
      }
    }
  });
  const crossings: Dot[] = net ? [[-potAt(0.6), mid], [0, mid + 0.012], [potAt(0.6), mid]] : [];
  cords(room, color, w, (c) => {
    if (net) {
      for (const side of [-1, 1]) {
        // Every pair parts at the rim and meets its neighbour half way down
        c.moveTo(side * outer, rim + 0.03);
        c.quadraticCurveTo(side * outer * 1.02, rim + deep * 0.3, side * potAt(0.6), mid);
        c.moveTo(side * inner, rim + 0.04);
        c.lineTo(side * potAt(0.6), mid);
        c.moveTo(side * inner, rim + 0.04);
        c.lineTo(0, mid + 0.012);
        c.moveTo(side * potAt(0.6), mid);
        c.quadraticCurveTo(side * reach * 0.76, bottom + 0.005, ...under);
        c.moveTo(side * potAt(0.6), mid);
        c.quadraticCurveTo(side * reach * 0.5, bottom - 0.01, ...under);
        c.moveTo(side * 0.007, mid + 0.02);
        c.lineTo(side * 0.007, tie);
      }
    } else {
      for (const side of [-1, 1]) {
        for (const off of [-0.006, 0.006]) {
          c.moveTo(side * outer + off * 0.6, rim + 0.03);
          c.bezierCurveTo(side * outer * 1.02, rim + deep * 0.6, side * reach * 0.8, bottom + 0.005, off, tie);
          c.moveTo(side * inner + off, rim + 0.04);
          c.bezierCurveTo(side * inner * 1.1, rim + deep * 0.6, side * inner * 0.8, bottom, off, tie);
        }
      }
    }
  });
  for (const side of [-1, 1]) {
    squareKnots(room, color, [side * outer, rim + 0.002], [side * outer, rim + 0.05], 0.015, w * 0.95);
    squareKnots(room, color, [side * inner, rim + 0.006], [side * inner, rim + 0.054], 0.016, w * 0.95);
    if (beadRoll < 0.5) bead(room, side * outer * 0.8, mix(split, rim + 0.02, 0.8), 0.021, hanger.beads);
    if (knots > 0.35) {
      const [t0, t1] = [0.24, mix(0.34, 0.5, knots)];
      const at = (t: number): Dot => [side * mix(0.004, inner, t), mix(split, rim + 0.02, t)];
      knot(room, color, at(t0), at(t1), 0.014, w * 0.9);
    }
  }
  for (const [x, y] of crossings) squareKnots(room, color, [x, y - 0.018], [x, y + 0.024], 0.016, w * 0.95);

  // Rope above: plain cords, knots, a bead
  const from = top - 0.02;
  cords(room, color, w, (c) => {
    for (const x of [-0.0135, -0.0045, 0.0045, 0.0135]) {
      c.moveTo(x * 0.8, from);
      c.quadraticCurveTo(x * 1.5, (from + split) / 2, x, split);
    }
  });
  if (rope > 0.05) {
    const knotted = rope * mix(0.3, 0.98, knots);
    const beadAt = beadRoll < 0.72 && rope > 0.12;
    const start = split - knotted;
    if (beadAt) {
      const middle = start + knotted * 0.5;
      knot(room, color, [0, start], [0, middle - 0.03], 0.024, w);
      knot(room, color, [0, middle + 0.03], [0, split], 0.024, w);
      bead(room, 0, middle, 0.03, hanger.beads);
    } else knot(room, color, [0, start], [0, split], 0.024, w);
  }
  gather(room, color, 0, split - 0.012, split + 0.018, 0.021, w);
  gather(room, color, 0, top - 0.035, top + 0.005, 0.019, w);
  // Ring
  ctx.strokeStyle = lerpColor(wood, dark, 0.45);
  ctx.lineWidth = 0.02;
  ctx.beginPath();
  ctx.arc(0, 0.014, 0.03, 0, TAU);
  ctx.stroke();
  ctx.strokeStyle = lerpColor(tone.y, wood, 0.4);
  ctx.lineWidth = 0.012;
  ctx.stroke();

  // Fringe
  const fringe = mix(0.12, 0.17, beadRoll);
  const strands = px < 130 ? 8 : 15;
  cords(room, color, 0.0062, (c) => {
    for (let i = 0; i < strands; i++) {
      const t = (i / (strands - 1)) * 2 - 1;
      c.moveTo(t * 0.014, tie + 0.02);
      c.quadraticCurveTo(t * 0.05, tie + fringe * 0.5, t * 0.045 + Math.sin(i * 2.7) * 0.004, tie + fringe * (1 - 0.14 * Math.abs(t)) + Math.sin(i * 4.1) * 0.008);
    }
  });
  gather(room, color, 0, tie - 0.012, tie + 0.034, 0.022, w);
  if (beadRoll > 0.62) bead(room, 0, tie + 0.055, 0.026, hanger.beads);
  if (plant.down) {
    ctx.save();
    ctx.translate(0, rim);
    plant.down(room, reach, lush, plantRand(2));
    ctx.restore();
  }
  ctx.strokeStyle = withAlpha(light, 0);
}

// ── Window with somebody asleep ─────────────────────────────────────────────

/** Curled up on the sill at the origin, one unit wide. */
function drawCat({ ctx, dark, light, tone, bg, px }: Room, colorRoll: number, flip: boolean) {
  const coat = contrastingColor(bg, [tone[pick(['o', 'k', 'w', 'n'] as Role[], colorRoll)], tone.o, dark, light], 1.35);
  const line = contrastingColor(coat, [dark, light], 2.2);
  ctx.save();
  if (flip) ctx.scale(-1, 1);
  ctx.strokeStyle = lerpColor(coat, dark, 0.5);
  ctx.lineWidth = Math.max(0.02, 0.8 / px);
  ctx.lineJoin = 'round';
  ctx.fillStyle = coat;
  ctx.beginPath();
  ctx.moveTo(-0.46, 0);
  ctx.bezierCurveTo(-0.56, -0.3, -0.24, -0.46, 0.06, -0.42);
  ctx.bezierCurveTo(0.38, -0.4, 0.52, -0.2, 0.46, 0);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  // Stripes on the back
  ctx.strokeStyle = withAlpha(lerpColor(coat, dark, 0.6), 0.7);
  ctx.lineWidth = 0.036;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const [x, y] of [[0.02, -0.41], [0.15, -0.395], [0.28, -0.34]]) {
    ctx.moveTo(x, y + 0.015);
    ctx.quadraticCurveTo(x + 0.03, y + 0.07, x + 0.01, y + 0.14);
  }
  ctx.stroke();
  // Tail round the front
  ctx.strokeStyle = lerpColor(coat, dark, 0.5);
  ctx.lineWidth = 0.13;
  ctx.beginPath();
  ctx.moveTo(0.42, -0.06);
  ctx.quadraticCurveTo(0.2, 0.0, -0.08, -0.055);
  ctx.stroke();
  ctx.strokeStyle = coat;
  ctx.lineWidth = 0.09;
  ctx.stroke();
  // Head on the paws
  ctx.strokeStyle = lerpColor(coat, dark, 0.5);
  ctx.lineWidth = Math.max(0.02, 0.8 / px);
  ctx.beginPath();
  ctx.moveTo(-0.48, -0.32);
  ctx.lineTo(-0.47, -0.44);
  ctx.lineTo(-0.36, -0.36);
  ctx.quadraticCurveTo(-0.29, -0.375, -0.22, -0.36);
  ctx.lineTo(-0.11, -0.44);
  ctx.lineTo(-0.1, -0.31);
  ctx.bezierCurveTo(-0.02, -0.14, -0.14, -0.04, -0.29, -0.04);
  ctx.bezierCurveTo(-0.45, -0.04, -0.57, -0.14, -0.48, -0.32);
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = line;
  ctx.lineWidth = Math.max(0.018, 0.7 / px);
  ctx.beginPath();
  for (const x of [-0.4, -0.18]) {
    ctx.moveTo(x - 0.045, -0.215);
    ctx.quadraticCurveTo(x, -0.175, x + 0.045, -0.215);
  }
  ctx.moveTo(-0.29, -0.15);
  ctx.quadraticCurveTo(-0.32, -0.11, -0.355, -0.125);
  ctx.moveTo(-0.29, -0.15);
  ctx.quadraticCurveTo(-0.26, -0.11, -0.225, -0.125);
  ctx.stroke();
  ctx.fillStyle = contrastingColor(coat, [tone.p, line], 1.3);
  ctx.beginPath();
  ctx.moveTo(-0.315, -0.17);
  ctx.lineTo(-0.265, -0.17);
  ctx.lineTo(-0.29, -0.14);
  ctx.fill();
  ctx.restore();
}

const WINDOW_W = 0.62;
const WINDOW_H = 0.5;
/** A window with its sill at the origin. */
function drawWindow(room: Room, rand: Rand) {
  const { ctx, tone, light, dark, bg, wood, shade, night } = room;
  const [view, sunX, guest, coat, turn, hill] = rolls(rand, 6);
  const [x0, y0] = [-WINDOW_W / 2, -WINDOW_H];
  ctx.fillStyle = withAlpha(shade, 0.16);
  ctx.fillRect(x0 - 0.02, y0 - 0.02, WINDOW_W + 0.065, WINDOW_H + 0.05);
  const sky = night ? lerpColor(lerpColor(tone.b, dark, 0.45), bg, 0.2) : lerpColor(tone.s, light, 0.42);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0, y0, WINDOW_W, WINDOW_H);
  ctx.clip();
  ctx.fillStyle = sky;
  ctx.fillRect(x0, y0, WINDOW_W, WINDOW_H);
  ctx.fillStyle = night ? lerpColor(tone.w, sky, 0.1) : lerpColor(tone.y, sky, 0.15);
  ctx.beginPath();
  ctx.arc(mix(-0.2, 0.2, sunX), y0 + 0.13, 0.055, 0, TAU);
  ctx.fill();
  ctx.fillStyle = withAlpha(light, night ? 0.25 : 0.85);
  ctx.beginPath();
  for (const [cx, cy, s] of [[-0.17, -0.3, 0.8], [0.19, -0.25, 0.65]]) {
    for (const [dx, r] of [[-0.05, 0.026], [0, 0.04], [0.05, 0.03]]) {
      ctx.moveTo(cx + dx * s + r * s, cy);
      ctx.arc(cx + dx * s, cy, r * s, 0, TAU);
    }
  }
  ctx.fill();
  const ground = (color: string, height: number, wave: number, shift: number) => {
    ctx.fillStyle = lerpColor(color, sky, 0.42);
    ctx.beginPath();
    ctx.moveTo(x0, 0);
    for (let i = 0; i <= 20; i++) ctx.lineTo(x0 + (i / 20) * WINDOW_W, -height - wave * Math.sin((i / 20) * 5 + shift));
    ctx.lineTo(-x0, 0);
    ctx.fill();
  };
  ground(tone.g, 0.16, 0.035, hill * TAU);
  if (view < 0.5) {
    // Roofs
    for (let i = 0; i < 5; i++) {
      const [hx, h] = [x0 + 0.05 + i * 0.125, 0.1 + (((i * 7) % 4) / 4) * 0.07];
      const wall = lerpColor([tone.p, tone.w, tone.y, tone.o, tone.s][i], sky, 0.35);
      ctx.fillStyle = wall;
      ctx.fillRect(hx, -h, 0.095, h);
      ctx.fillStyle = lerpColor(i % 2 ? tone.r : tone.n, sky, 0.3);
      ctx.beginPath();
      ctx.moveTo(hx - 0.012, -h);
      ctx.lineTo(hx + 0.0475, -h - 0.055);
      ctx.lineTo(hx + 0.107, -h);
      ctx.fill();
      ctx.fillStyle = night ? lerpColor(tone.y, sky, 0.1) : lerpColor(tone.b, sky, 0.3);
      ctx.fillRect(hx + 0.02, -h + 0.025, 0.02, 0.026);
      ctx.fillRect(hx + 0.055, -h + 0.025, 0.02, 0.026);
    }
  } else {
    ground(tone.e, 0.09, 0.028, hill * 9);
    ctx.fillStyle = lerpColor(tone.e, sky, 0.3);
    ctx.beginPath();
    for (const [tx, h] of [[-0.24, 0.17], [-0.17, 0.13], [0.12, 0.15], [0.21, 0.19]]) {
      ctx.moveTo(tx - 0.035, -0.07);
      ctx.lineTo(tx, -0.07 - h);
      ctx.lineTo(tx + 0.035, -0.07);
    }
    ctx.fill();
  }
  ctx.fillStyle = withAlpha(light, night ? 0.08 : 0.22);
  ctx.beginPath();
  ctx.moveTo(x0 + 0.05, 0);
  ctx.lineTo(x0 + 0.25, y0);
  ctx.lineTo(x0 + 0.36, y0);
  ctx.lineTo(x0 + 0.16, 0);
  ctx.fill();
  ctx.restore();
  // Frame
  const frame = night ? lerpColor(wood, light, 0.15) : lerpColor(light, wood, 0.18);
  const edge = lerpColor(frame, dark, 0.4);
  ctx.strokeStyle = edge;
  ctx.lineWidth = 0.034;
  ctx.strokeRect(x0, y0, WINDOW_W, WINDOW_H);
  ctx.beginPath();
  ctx.moveTo(0, y0);
  ctx.lineTo(0, 0);
  ctx.moveTo(x0, y0 * 0.62);
  ctx.lineTo(-x0, y0 * 0.62);
  ctx.lineWidth = 0.022;
  ctx.stroke();
  ctx.strokeStyle = frame;
  ctx.lineWidth = 0.014;
  ctx.stroke();
  ctx.lineWidth = 0.025;
  ctx.strokeRect(x0, y0, WINDOW_W, WINDOW_H);
  ctx.fillStyle = edge;
  ctx.fillRect(x0 - 0.045, -0.004, WINDOW_W + 0.09, 0.038);
  ctx.fillStyle = frame;
  ctx.fillRect(x0 - 0.045, -0.004, WINDOW_W + 0.09, 0.026);
  ctx.save();
  ctx.translate(mix(-0.12, 0.12, turn), 0);
  if (guest < 0.75) {
    ctx.scale(0.27, 0.27);
    drawCat({ ...room, bg: sky, px: room.px * 0.27 }, coat, turn < 0.5);
  } else {
    // Watering can
    const can = contrastingColor(sky, [tone.b, tone.r, dark], 1.4);
    ctx.fillStyle = can;
    ctx.strokeStyle = can;
    ctx.lineWidth = 0.014;
    ctx.fillRect(-0.05, -0.1, 0.1, 0.1);
    ctx.beginPath();
    ctx.moveTo(0.04, -0.035);
    ctx.lineTo(0.12, -0.115);
    ctx.moveTo(-0.05, -0.02);
    ctx.bezierCurveTo(-0.12, -0.03, -0.1, -0.15, 0.02, -0.14);
    ctx.lineTo(0.04, -0.1);
    ctx.stroke();
    ctx.fillStyle = lerpColor(can, light, 0.4);
    ctx.fillRect(-0.05, -0.078, 0.1, 0.012);
    ctx.fillRect(-0.05, -0.034, 0.1, 0.012);
  }
  ctx.restore();
}

const PITCH = 0.78;
const SLOT = 0.276;

// scheme-mode: semantic — bg for the wall, all foreground colours and their tints for cords, pots, plants and windows
export const macramePlantHangers: PatternGenerator = {
  name: 'macrame-plant-hangers',
  displayName: 'Macrame Plant Hangers',
  description:
    'Knotted cotton plant hangers with square and spiral knots, wooden beads and fringes hold pots of ivy, fern, string of pearls, cactus and spider plant in front of a wall with windows and a sleeping cat. Boho, houseplants, macramé.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hangerSize = getParam(options, paramDefs, 'hangerSize');
    const knots = getParam(options, paramDefs, 'knots');
    const growth = getParam(options, paramDefs, 'plants');
    const granularity = getParam(options, paramDefs, 'granularity');

    const all = [bg, ...fgColors];
    const light = all.reduce((best, color) => (luminance(color) > luminance(best) ? color : best));
    const deepest = all.reduce((best, color) => (luminance(color) < luminance(best) ? color : best));
    const dark = contrastRatio(light, deepest) < 4 ? lerpColor(deepest, '#000000', 0.68) : deepest;
    const night = contrastRatio(bg, light) > contrastRatio(bg, dark);
    const tone = tones(all, light, dark);
    const shade = lerpColor(dark, '#000000', night ? 0.6 : 0);
    const wood = lerpColor(lerpColor(tone.y, tone.n, 0.68), light, 0.1);
    const onWall = (color: string) => contrastingColor(bg, [color, lerpColor(color, night ? light : dark, 0.35), lerpColor(color, night ? light : dark, 0.6)], 1.3);
    const green = [onWall(lerpColor(tone.g, dark, 0.28)), onWall(tone.g), onWall(lerpColor(tone.g, light, 0.32))] as const;
    const plain = Math.min(width, height) / granularity;
    // Tiny hangers get a little larger, and fewer, so their knots stay readable.
    const unit = plain * Math.max(1, Math.min(1.5, (260 / plain) ** 0.7));
    const size = 0.73 * hangerSize;
    const pitch = PITCH * mix(1, hangerSize, 0.9);
    const slotWidth = SLOT * hangerSize * 0.92;
    const places = forkPlaces(rand);
    const [startX, startY, startPlant, startPot] = rolls(places(0), 4);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const room: Room = { ctx, tone, light, dark, bg, wood, shade, night, green, px: unit * size };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    // Bricks that show through the paint here and there
    ctx.strokeStyle = lerpColor(bg, night ? light : dark, 0.075);
    ctx.lineWidth = Math.max(0.004, 0.7 / unit);
    const [bw, bh] = [0.17, 0.062];
    ctx.beginPath();
    for (let row = Math.floor(-halfY / bh) - 1; row <= halfY / bh + 1; row++) {
      for (let col = Math.floor(-halfX / bw) - 1; col <= halfX / bw + 1; col++) {
        if (places(4, Math.floor(row / 3), Math.floor((col + (row & 1)) / 2))() > 0.4) continue;
        const x = (col + (row & 1) * 0.5) * bw;
        ctx.rect(x + 0.006, row * bh + 0.006, bw - 0.012, bh - 0.012);
      }
    }
    ctx.stroke();

    const rows = Math.ceil(halfY / pitch) + 2;
    const visible: { row: number; rail: number }[] = [];
    for (let row = -rows; row <= rows; row++) {
      const rail = (row - 0.55 + startY * 0.35) * pitch;
      if (rail < halfY + 0.1 && rail + pitch * 1.25 > -halfY) visible.push({ row, rail });
    }
    // Windows of all rows lie behind everything that hangs
    const span = WINDOW_W * 2.15;
    for (const { row, rail } of visible) {
      for (let i = Math.floor(-halfX / span) - 2; i <= halfX / span + 2; i++) {
        const x = (i + 0.35 + startX * 0.5 + (row & 1) * 0.5) * span;
        if (Math.abs(x) > halfX + WINDOW_W) continue;
        ctx.save();
        ctx.translate(x, rail + pitch * 0.93);
        ctx.scale(hangerSize * 0.92, hangerSize * 0.92);
        drawWindow({ ...room, px: unit * hangerSize * 0.92 }, places(3, row, i));
        ctx.restore();
      }
    }
    for (const { row, rail } of visible) {
      // Rod on brackets
      const thick = 0.026;
      ctx.fillStyle = withAlpha(shade, 0.18);
      ctx.fillRect(-halfX, rail + thick * 0.6, halfX * 2, 0.018);
      ctx.fillStyle = lerpColor(wood, dark, 0.4);
      ctx.beginPath();
      for (let i = Math.floor(-halfX / span) - 1; i <= halfX / span + 1; i++) {
        const x = (i + startX) * span;
        ctx.moveTo(x + 0.02, rail - 0.03);
        ctx.arc(x, rail - 0.03, 0.02, 0, TAU);
        ctx.rect(x - 0.008, rail - 0.03, 0.016, 0.05);
      }
      ctx.fill();
      ctx.fillStyle = wood;
      ctx.fillRect(-halfX, rail - thick / 2, halfX * 2, thick);
      ctx.fillStyle = lerpColor(wood, light, 0.35);
      ctx.fillRect(-halfX, rail - thick / 2, halfX * 2, thick * 0.3);
      ctx.fillStyle = lerpColor(wood, dark, 0.35);
      ctx.fillRect(-halfX, rail + thick * 0.32, halfX * 2, thick * 0.18);

      const first = Math.floor((-halfX - 0.4) / slotWidth);
      const last = Math.ceil((halfX + 0.4) / slotWidth);
      for (let slot = first; slot <= last; slot++) {
        const own = places(1, row, slot);
        const [jitter, lengthRoll, spiral, net, dye, potRoll, second, beadRoll, tilt] = rolls(own, 9);
        const x = (slot + startX + (row & 1) * 0.5 + (jitter - 0.5) * 0.16) * slotWidth;
        const order = slot + row * 5;
        const potColors: Role[] = ['o', 'b', 'w', 'r', 'y', 's', 'p', 'v', 'k'];
        const potFirst = order * 2 + Math.floor(startPot * potColors.length);
        const potColor = potColors.map((_, k) => tone[potColors[wrap(potFirst + k, potColors.length)]]).find((color) => contrastRatio(color, bg) > 1.18 && contrastRatio(color, green[1]) > 1.2) ?? tone.o;
        const cotton = lerpColor(light, tone.y, 0.1);
        const color = dye < 0.62 ? cotton : lerpColor(tone[pick(['y', 'p', 'o', 's', 'r'] as Role[], (dye - 0.62) / 0.38)], light, 0.25);
        // Long and short ones take turns, so that the pots do not touch
        const rope = mix(0.0, 0.07, lengthRoll) + [0.05, 0.27, 0.14, 0.34][wrap(slot, 4)] * 0.8;
        ctx.save();
        ctx.translate(x, rail + 0.012);
        ctx.scale(size, size);
        ctx.rotate((tilt - 0.5) * 0.03);
        drawHanger(
          room,
          {
            plant: PLANTS[wrap(order * 3 + Math.floor(startPlant * PLANTS.length), PLANTS.length)],
            pot: Math.floor(potRoll * 4),
            potColor,
            potSecond: contrastingColor(potColor, [tone[pick(['w', 'y', 'b', 'r', 'k'] as Role[], second)], light, dark], 1.5),
            color,
            beads: contrastingColor(color, [beadRoll < 0.6 ? lerpColor(wood, light, 0.1) : tone[pick(['r', 'b', 'g', 'y'] as Role[], (beadRoll - 0.6) / 0.4)], wood, dark], 1.4),
            rope,
            spiral: spiral < 0.45,
            net: net < mix(0.15, 0.85, knots),
            knots,
            lush: growth,
          },
          own,
        );
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
