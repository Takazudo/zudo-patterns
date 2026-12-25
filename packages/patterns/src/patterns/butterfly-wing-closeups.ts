import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'wingSize', label: 'Wing Size', min: 0.85, max: 1.35, step: 0.05, defaultValue: 1.05 },
  { type: 'slider', key: 'scales', label: 'Wing Scales', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'spots', label: 'Eye Spots', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Distance between wing centres, as a share of the canvas's short side. Wings are wide enough to leave no holes. */
const STEP = 0.58;
const CELLS = 9;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const ease = (t: number) => {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
};
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

/**
 * Where each vein leaves its trunk. Two trunks run from the root and enclose a
 * long middle cell; most veins split off from them on the way to the rim.
 */
const VEINS: readonly { trunk: number; leaves: number }[] = [
  { trunk: 0, leaves: 0 },
  { trunk: 0.2, leaves: 0.2 },
  { trunk: 0.2, leaves: 0.31 },
  { trunk: 0.2, leaves: 0.41 },
  { trunk: 0.34, leaves: 0.46 },
  { trunk: 0.5, leaves: 0.46 },
  { trunk: 0.64, leaves: 0.39 },
  { trunk: 0.64, leaves: 0.26 },
  { trunk: 0.8, leaves: 0.02 },
  { trunk: 1, leaves: 0 },
];

/** Shape of one wing: `u` runs from the front edge to the back edge, `v` from the root to the rim. */
interface Wing {
  size: number;
  at: (u: number, v: number) => Dot;
  /** Place across the wing of a vein, by its number. */
  vein: (k: number, v: number) => number;
}

function makeWing(size: number, span: number, sweep: number, scallop: number, tail: number, hollow: number): Wing {
  const reach = (u: number) => {
    const front = 1 - 0.3 * Math.max(0, 1 - u / 0.2) ** 2;
    const back = 1 - 0.14 * ease((u - 0.5) / 0.4) - 0.2 * Math.max(0, (u - 0.84) / 0.16) ** 2;
    const wave = scallop * (Math.cos(u * CELLS * TAU) - 1) * 0.5;
    const dip = -hollow * Math.exp(-(((u - 0.42) / 0.17) ** 2));
    const point = tail * Math.exp(-(((u - 0.725) / 0.035) ** 2));
    return size * (front * back + wave + dip + point);
  };
  return {
    size,
    at: (u, v) => {
      const r = v * reach(u);
      const angle = (u - 0.5) * span * (0.74 + 0.4 * v - 0.16 * v * v) + sweep * (v - 0.6) * (v - 0.1) * 2.2;
      return [Math.cos(angle) * r, Math.sin(angle) * r];
    },
    vein: (k, v) => {
      const { trunk, leaves } = VEINS[k];
      return mix(trunk, k / CELLS, ease((v - leaves) / (1.04 - leaves)));
    },
  };
}

interface Look {
  /** Colour of the veins and of everything below the cells. */
  net: string;
  main: string;
  second: string;
  pale: string;
  dark: string;
  accent: string;
}

interface Bench {
  ctx: Ctx;
  wing: Wing;
  look: Look;
  /** One pixel in drawing units. */
  px: number;
  spots: number;
  rand: Rand;
}

function trace(ctx: Ctx, points: readonly Dot[]) {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
}

/** Vein width at `v`, as a share of the wing's breadth. */
const veinHalf = (v: number, weight: number) => weight * mix(1.7, 0.75, v);

/**
 * Part of the field between two veins, from `v0` to `v1`. Its ends bow by `bow0`
 * and `bow1`: that gives the scalloped bands of real wings.
 */
function patch(bench: Bench, k: number, v0: number, v1: number, color: string, weight: number, bow0 = 0, bow1 = 0, side = 0) {
  const { ctx, wing } = bench;
  const start = Math.max(v0, Math.max(VEINS[k].leaves, VEINS[k + 1].leaves) * (VEINS[k].trunk === VEINS[k + 1].trunk ? 1 : 0) + 0.02);
  if (start >= v1) return;
  const inside = (s: number, v: number) => {
    const inset = veinHalf(v, weight) + side * (1 / CELLS);
    const [a, b] = [wing.vein(k, v) + inset, wing.vein(k + 1, v) - inset];
    return a < b ? mix(a, b, s) : (a + b) / 2;
  };
  const steps = Math.max(3, Math.ceil((v1 - start) * (bench.px >= 1 / 260 ? 7 : 16)));
  const points: Dot[] = [];
  for (let i = 0; i <= steps; i++) {
    const v = mix(start, v1, i / steps);
    points.push(wing.at(inside(0, v), v));
  }
  for (let i = 1; i < 6; i++) {
    const v = v1 + bow1 * Math.sin((i / 6) * Math.PI);
    points.push(wing.at(inside(i / 6, v1), v));
  }
  for (let i = steps; i >= 0; i--) {
    const v = mix(start, v1, i / steps);
    points.push(wing.at(inside(1, v), v));
  }
  for (let i = 5; i > 0; i--) {
    const v = start + bow0 * Math.sin((i / 6) * Math.PI);
    points.push(wing.at(inside(i / 6, start), v));
  }
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx, points);
  ctx.closePath();
  ctx.fill();
}

/** The long cell in the middle, closed by a short cross vein. */
function middleCell(bench: Bench, v0: number, v1: number, color: string, weight: number) {
  const { ctx, wing } = bench;
  const end = Math.min(v1, 0.46);
  if (v0 >= end) return;
  const side = (from: number, to: number, u: number, sign: number) =>
    Array.from({ length: 9 }, (_, i): Dot => {
      const v = mix(from, to, i / 8);
      return wing.at(u + sign * veinHalf(v, weight), v);
    });
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx, [...side(v0, end, 0.2, 1), wing.at(0.42, end - (end > 0.44 ? 0.035 : 0)), ...side(end, v0, 0.64, -1)]);
  ctx.closePath();
  ctx.fill();
}

/** Whether the field between two veins is a branch that begins at the middle cell. */
const EDGE_CELLS = Array.from({ length: CELLS }, (_, k) => k);

function ring(ctx: Ctx, [x, y]: Dot, rx: number, ry: number, turn: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

/** An eye spot: rings around a dark pupil with a glint. */
function eyeSpot(bench: Bench, u: number, v: number, r: number, colors: readonly string[]) {
  const { ctx, wing, look, px } = bench;
  const [x, y] = wing.at(u, v);
  const turn = Math.atan2(y, x);
  const sizes = [1, 0.8, 0.62, 0.46];
  colors.forEach((color, i) => ring(ctx, [x, y], r * sizes[i] * 1.06, r * sizes[i], turn, color));
  if (r < 7 * px) return;
  ctx.fillStyle = look.pale;
  ctx.beginPath();
  ctx.arc(x - r * 0.12, y - r * 0.14, r * 0.15, 0, TAU);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x + r * 0.12, y + r * 0.13, r * 0.07, 0, TAU);
  ctx.fill();
}

/** Two rows of light dots in the dark rim, two in each field. */
function rimDots(bench: Bench, v: number, r: number, color: string, pair = true) {
  const { ctx, wing } = bench;
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const k of EDGE_CELLS) {
    for (const s of pair ? [0.28, 0.72] : [0.5]) {
      const [x, y] = wing.at(mix(wing.vein(k, v), wing.vein(k + 1, v), s), v);
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
  }
  ctx.fill();
}

const cellWidth = ({ wing }: Bench, v: number) => (wing.size * v * 1.35) / CELLS;

// ── Kinds of wing. Each paints the cells; veins, scales and rim follow later. ─

type Kind = { span: number; sweep: number; scallop: number; tail: number; hollow: number; weight: number; clear?: boolean; paint: (bench: Bench) => void };

const KINDS: readonly Kind[] = [
  {
    // Strong dark veins, a black rim with two rows of white dots.
    span: 1.85, sweep: -0.12, scallop: 0.02, tail: 0, hollow: 0.05, weight: 0.0095,
    paint: (bench) => {
      const { look, spots } = bench;
      middleCell(bench, 0.05, 0.46, look.main, 0.012);
      for (const k of EDGE_CELLS) {
        patch(bench, k, 0.05, 0.8, look.main, 0.0105, -0.04, 0.03);
        patch(bench, k, 0.05, 0.45, lerpColor(look.main, look.dark, 0.18), 0.0105, 0, -0.04);
        if (k < 3) patch(bench, k, 0.62, 0.72, look.pale, 0.02, -0.02, 0.02);
      }
      const r = cellWidth(bench, 0.9) * mix(0.09, 0.15, spots);
      rimDots(bench, 0.875, r, look.pale);
      rimDots(bench, 0.945, r * 0.78, look.pale);
    },
  },
  {
    // One shining colour that fades into a dark rim.
    span: 1.75, sweep: -0.2, scallop: 0.012, tail: 0, hollow: 0.09, weight: 0.0035,
    paint: (bench) => {
      const { look, spots } = bench;
      const tones = [0.62, 0.34, 0.12, 0, -0.16, -0.3];
      const shade = (t: number) => (t > 0 ? lerpColor(look.main, look.dark, t) : lerpColor(look.main, look.pale, -t));
      middleCell(bench, 0.04, 0.46, shade(0.34), 0.006);
      middleCell(bench, 0.2, 0.46, shade(0.16), 0.012);
      for (const k of EDGE_CELLS) {
        tones.forEach((t, i) => patch(bench, k, 0.04 + i * 0.125, 0.83, shade(t), 0.004, -0.045));
        patch(bench, k, 0.68, 0.83, shade(0.2), 0.004, 0.035);
        patch(bench, k, 0.76, 0.83, shade(0.52), 0.004, 0.03);
      }
      rimDots(bench, 0.9, cellWidth(bench, 0.9) * mix(0.08, 0.17, spots), look.pale, false);
      rimDots(bench, 0.965, cellWidth(bench, 0.9) * 0.06, lerpColor(look.main, look.pale, 0.4));
    },
  },
  {
    // A huge eye near the front corner and a row of small ones.
    span: 1.8, sweep: 0.05, scallop: 0.03, tail: 0, hollow: 0.03, weight: 0.004,
    paint: (bench) => {
      const { look, spots } = bench;
      middleCell(bench, 0.04, 0.46, look.main, 0.006);
      middleCell(bench, 0.3, 0.4, look.dark, 0.014);
      for (const k of EDGE_CELLS) {
        patch(bench, k, 0.04, 0.9, look.main, 0.005);
        patch(bench, k, 0.04, 0.36, lerpColor(look.main, look.dark, 0.32), 0.005, 0, 0.03);
        patch(bench, k, 0.86, 0.97, look.second, 0.006, -0.03);
        patch(bench, k, 0.89, 0.97, look.dark, 0.012, -0.02);
      }
      const big = bench.wing.size * mix(0.1, 0.17, spots);
      eyeSpot(bench, 0.27, 0.68, big, [look.dark, look.pale, look.accent, look.dark]);
      for (const [k, share] of [[5, 0.5], [6, 0.62], [7, 0.5]]) {
        eyeSpot(bench, (k + 0.5) / CELLS, 0.71, cellWidth(bench, 0.71) * share * mix(0.6, 1.1, spots), [look.pale, look.second, look.accent, look.dark]);
      }
    },
  },
  {
    // Fine ripples like bark around an owl's eye.
    span: 1.9, sweep: 0.12, scallop: 0.035, tail: 0, hollow: 0, weight: 0.005,
    paint: (bench) => {
      const { ctx, wing, look, px, spots, rand } = bench;
      const base = lerpColor(look.main, look.dark, 0.3);
      middleCell(bench, 0.03, 0.46, base, 0.006);
      for (const k of EDGE_CELLS) {
        patch(bench, k, 0.03, 0.98, base, 0.006);
        patch(bench, k, 0.6, 0.98, lerpColor(look.main, look.pale, 0.18), 0.006, -0.05, 0);
        patch(bench, k, 0.84, 0.95, lerpColor(look.main, look.dark, 0.55), 0.012, -0.04, -0.02);
      }
      ctx.strokeStyle = lerpColor(look.main, look.dark, 0.66);
      ctx.lineCap = 'round';
      const rows = Math.max(9, Math.min(26, Math.round((wing.size * 0.8) / (9 * px))));
      ctx.lineWidth = Math.max(1.1 * px, (wing.size / rows) * 0.16);
      ctx.beginPath();
      for (let i = 0; i < rows; i++) {
        const v = 0.12 + (i / rows) * 0.7;
        const phase = rand() * TAU;
        let down = false;
        for (let j = 0; j <= 48; j++) {
          const u = 0.02 + (j / 48) * 0.96;
          const show = Math.sin(j * 0.9 + phase * 3) > -0.55;
          const [x, y] = wing.at(u, v + Math.sin(u * 30 + phase) * 0.008);
          if (show && down) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
          down = show;
        }
      }
      ctx.stroke();
      const big = wing.size * mix(0.12, 0.2, spots);
      eyeSpot(bench, 0.63, 0.55, big, [look.dark, look.accent, look.dark, lerpColor(look.dark, look.second, 0.5)]);
      eyeSpot(bench, 0.2, 0.68, big * 0.46, [look.dark, look.accent, look.dark]);
    },
  },
  {
    // Clear windows in a coloured frame.
    span: 1.8, sweep: -0.1, scallop: 0.01, tail: 0, hollow: 0.07, weight: 0.007, clear: true,
    paint: (bench) => {
      const { look, spots } = bench;
      for (const k of EDGE_CELLS) {
        patch(bench, k, 0.86, 0.97, look.main, 0.012, 0.03, -0.01);
        if (k < 3) patch(bench, k, 0.62, 0.74, look.pale, 0.008, 0.02, 0.02);
      }
      rimDots(bench, 0.925, cellWidth(bench, 0.9) * mix(0.09, 0.17, spots), look.pale, false);
    },
  },
  {
    // Dark bars across a light wing, half moons at the rim and a tail.
    span: 1.7, sweep: 0.02, scallop: 0.04, tail: 0.17, hollow: 0, weight: 0.0055,
    paint: (bench) => {
      const { look, spots } = bench;
      const light = lerpColor(look.pale, look.main, 0.3);
      middleCell(bench, 0.04, 0.46, light, 0.007);
      for (const v of [0.1, 0.22, 0.34]) middleCell(bench, v, v + 0.055, look.dark, 0.007);
      for (const k of EDGE_CELLS) {
        patch(bench, k, 0.04, 0.95, light, 0.007);
        if (k > 6) patch(bench, k, 0.04, 0.3, look.dark, 0.007, 0, 0.02);
        patch(bench, k, 0.52, 0.57, look.dark, 0.0, 0.03, 0.03);
        patch(bench, k, 0.68, 0.97, look.dark, 0.0, 0.05, 0);
        patch(bench, k, 0.74, 0.82, k > 5 ? look.second : look.main, 0.014, 0.03, 0.03);
        patch(bench, k, 0.88, 0.94, light, 0.018, -0.02, 0.01);
      }
      eyeSpot(bench, (7 + 0.5) / CELLS, 0.77, cellWidth(bench, 0.77) * mix(0.42, 0.72, spots), [look.dark, look.accent, look.second]);
    },
  },
  {
    // A pale moth with a sleepy moon in the middle.
    span: 1.95, sweep: 0.16, scallop: 0.0, tail: 0, hollow: 0.05, weight: 0.0024,
    paint: (bench) => {
      const { ctx, wing, look, spots } = bench;
      const base = lerpColor(look.main, look.pale, 0.55);
      middleCell(bench, 0.03, 0.46, base, 0.003);
      for (const k of EDGE_CELLS) {
        patch(bench, k, 0.03, 1, base, 0.003);
        patch(bench, k, 0.03, 0.3, lerpColor(look.main, look.pale, 0.24), 0.003, 0, 0.03);
        patch(bench, k, 0.72, 0.755, look.second, 0.0, 0.025, 0.025);
        patch(bench, k, 0.77, 0.79, look.pale, 0.0, 0.025, 0.025);
        patch(bench, k, 0.88, 1, lerpColor(look.main, look.dark, 0.12), 0.003, -0.02, 0);
      }
      // The front edge is a thick coloured rib.
      ctx.strokeStyle = look.second;
      ctx.lineWidth = wing.size * 0.035;
      ctx.lineCap = 'round';
      ctx.beginPath();
      trace(ctx, Array.from({ length: 16 }, (_, i) => wing.at(0.012, i / 15)));
      ctx.stroke();
      const r = wing.size * mix(0.075, 0.13, spots);
      eyeSpot(bench, 0.43, 0.5, r, [look.dark, look.accent, base, look.second]);
      const [x, y] = wing.at(0.43, 0.5);
      ctx.strokeStyle = look.dark;
      ctx.lineWidth = r * 0.2;
      ctx.beginPath();
      ctx.arc(x, y, r * 0.86, Math.atan2(y, x) + 2.1, Math.atan2(y, x) + 4.2);
      ctx.stroke();
    },
  },
  {
    // Bold light lanes and round blots, like a tiger moth.
    span: 1.9, sweep: -0.04, scallop: 0.012, tail: 0, hollow: 0.02, weight: 0.002,
    paint: (bench) => {
      const { ctx, wing, look, spots, rand } = bench;
      middleCell(bench, 0.03, 0.46, look.main, 0.002);
      for (const k of EDGE_CELLS) patch(bench, k, 0.03, 0.96, look.main, 0.002);
      for (const [v, count, size] of [[0.34, 3, 0.08], [0.58, 5, 0.085], [0.82, 7, 0.07]]) {
        for (let i = 0; i < count; i++) {
          const [a, b, c] = rolls(rand, 3);
          const p = wing.at((i + 0.5 + (a - 0.5) * 0.3) / count, v + (b - 0.5) * 0.05);
          const r = wing.size * size * mix(0.6, 1, c) * mix(0.72, 1.15, spots);
          const turn = Math.atan2(p[1], p[0]);
          ring(ctx, p, r * 1.24, r * 0.98, turn, look.pale);
          ring(ctx, p, r * 0.98, r * 0.74, turn, look.dark);
          ring(ctx, p, r * 0.44, r * 0.3, turn, look.second);
        }
      }
    },
  },
];

/** Rows of small overlapping scales inside a slanting patch of light. */
function drawScales(bench: Bench, amount: number, weight: { light: string; dark: string }, clear: boolean) {
  const { ctx, wing, px, rand } = bench;
  const [a, b, c] = rolls(rand, 3);
  const size = Math.max(0.0135, 6.5 * px * (px > 1 / 240 ? 1.25 : 1));
  const rows = Math.min(90, Math.floor(wing.size / (size * 0.78)));
  const [cu, cv, turn] = [mix(0.3, 0.7, a), mix(0.45, 0.75, b), (c - 0.5) * 1.4];
  const reach = mix(0.2, 0.62, amount);
  const light: Dot[][] = [];
  const dark: Dot[][] = [];
  for (let row = 2; row < rows; row++) {
    const v = row / rows;
    const across = Math.round((wing.size * v * 1.75) / size);
    for (let i = 0; i < across; i++) {
      const u = (i + (row & 1) * 0.5 + 0.25) / across;
      if (u < 0.02 || u > 0.98 || (clear && v < 0.84)) continue;
      const [du, dv] = [(u - cu) * 1.5, v - cv];
      const along = du * Math.cos(turn) + dv * Math.sin(turn);
      const off = -du * Math.sin(turn) + dv * Math.cos(turn);
      const depth = 1 - Math.hypot(along * 0.62, off * 1.5) / reach;
      const grain = ((row * 7919 + i * 104729) % 97) / 97;
      if (depth * 1.6 < grain) continue;
      const step = 0.5 / across;
      const tip = v + 0.95 / rows;
      const tile = [wing.at(u - step * 0.86, v), wing.at(u - step * 0.8, tip - 0.3 / rows), wing.at(u - step * 0.3, tip), wing.at(u + step * 0.3, tip), wing.at(u + step * 0.8, tip - 0.3 / rows), wing.at(u + step * 0.86, v)];
      (grain * 5 % 1 < 0.6 ? light : dark).push(tile);
    }
  }
  for (const [tiles, color] of [[dark, weight.dark], [light, weight.light]] as const) {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const tile of tiles) {
      trace(ctx, tile);
      ctx.closePath();
    }
    ctx.fill();
  }
}

// scheme-mode: semantic — wings in the foreground colours, veins in the darkest palette colour, bg under clear windows
export const butterflyWingCloseups: PatternGenerator = {
  name: 'butterfly-wing-closeups',
  displayName: 'Butterfly Wing Close-ups',
  description:
    'Butterfly and moth wings so close that they fill the picture: branching veins, eye spots, scalloped bands, clear windows and rows of tiny shining scales. Insect macro, lepidoptera, nature.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const wingSize = getParam(options, paramDefs, 'wingSize');
    const scales = getParam(options, paramDefs, 'scales');
    const spots = getParam(options, paramDefs, 'spots');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.min(width, height) / granularity;
    const px = 1 / unit;
    /** Wings of about 200 pixels: the soft parts would not show. */
    const small = unit <= 260;

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const bright = withoutColor(withoutColor(fgColors, ink), pale);
    const place = forkPlaces(rand);
    const [shiftX, shiftY, deal] = rolls(place(0), 3);
    const seen = pictureTest({ width, height }, { unit });

    const wings: { x: number; y: number; order: number; col: number; row: number }[] = [];
    const rowStep = STEP * 0.866;
    const cols = Math.ceil(width / 2 / unit / STEP) + 3;
    const rows = Math.ceil(height / 2 / unit / rowStep) + 3;
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const [jx, jy, order] = rolls(place(1, col, row), 3);
        const x = (col + (row & 1) * 0.5 + shiftX - 0.5) * STEP + (jx - 0.5) * 0.08;
        const y = (row + shiftY - 0.5) * rowStep + (jy - 0.5) * 0.08;
        if (seen(x, y, 0.95 * wingSize)) wings.push({ x, y, order, col, row });
      }
    }
    wings.sort((a, b) => a.order - b.order);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    for (const { x, y, col, row } of wings) {
      const random = place(2, col, row);
      const [turnRoll, sizeRoll, mirror, hue1, hue2, hue3] = rolls(random, 6);
      const index = (((col * 3 + row * 5 + Math.floor(deal * KINDS.length)) % KINDS.length) + KINDS.length) % KINDS.length;
      const kind = KINDS[index];
      const size = 1.02 * wingSize * mix(0.94, 1.08, sizeRoll);
      const wing = makeWing(size, kind.span, kind.sweep, kind.scallop, kind.tail, kind.hollow);
      const heading = (((col * 2 + row * 3) % 6) / 6) * TAU + (turnRoll - 0.5) * 1.1;

      const main = [nearestHue(bright, 28), nearestHue(bright, 212), pick(bright, hue1), pick(bright, hue1), pick(bright, hue1), nearestHue(bright, 45), nearestHue(bright, 130), pick(bright, hue1)][index];
      const others = withoutColor(bright, main);
      const second = pick(others, hue2);
      const dark = lerpColor(ink, main, 0.1);
      const solid = contrastingColor(dark, [main, lerpColor(main, pale, 0.22), lerpColor(main, pale, 0.45), pale], 1.7);
      const look: Look = {
        net: dark,
        main: solid,
        second: contrastingColor(solid, [second, lerpColor(second, pale, 0.5), dark], 1.35),
        pale: contrastingColor(dark, [lerpColor(pale, solid, 0.08), pale], 1.7),
        dark,
        accent: contrastingColor(dark, [pick(others, hue3), nearestHue(bright, 45), pale], 1.7),
      };
      const bench: Bench = { ctx, wing, look, px, spots, rand: random };

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(heading);
      if (mirror < 0.5) ctx.scale(1, -1);
      ctx.translate(-size * 0.57, 0);
      const rimSteps = small ? 40 : 72;
      const rim = Array.from({ length: rimSteps + 1 }, (_, i) => wing.at(i / rimSteps, 1));
      const outline = () => {
        ctx.beginPath();
        trace(ctx, [
          ...Array.from({ length: 12 }, (_, i) => wing.at(0, i / 12)),
          ...rim,
          ...Array.from({ length: 12 }, (_, i) => wing.at(1, 1 - (i + 1) / 12)),
        ]);
        ctx.closePath();
      };
      // A soft shadow on the wings below.
      outline();
      for (const [w, alpha] of small ? [[0.04, 0.36]] : [[0.055, 0.12], [0.032, 0.18], [0.014, 0.3]]) {
        ctx.strokeStyle = withAlpha(lerpColor(ink, '#000000', 0.4), alpha);
        ctx.lineWidth = w;
        ctx.stroke();
      }
      ctx.fillStyle = kind.clear ? withAlpha(lerpColor(pale, solid, 0.25), 0.3) : look.net;
      ctx.fill();
      ctx.save();
      ctx.clip();
      if (kind.clear) {
        // Clear wings show what lies below, so only their frame and veins are solid.
        ctx.strokeStyle = look.net;
        ctx.lineWidth = size * 0.29;
        ctx.beginPath();
        trace(ctx, rim);
        ctx.stroke();
      }
      kind.paint(bench);

      drawScales(bench, scales, { light: withAlpha(pale, 0.34), dark: withAlpha(ink, 0.22) }, kind.clear === true);

      // Veins.
      const veinColor = kind.weight > 0.003 ? look.net : lerpColor(solid, dark, 0.5);
      ctx.strokeStyle = veinColor;
      ctx.lineCap = 'round';
      for (let k = 0; k <= CELLS; k++) {
        const steps = small ? 11 : 22;
        const from = VEINS[k].trunk === (VEINS[k - 1]?.trunk ?? -1) ? VEINS[k].leaves : 0.02;
        if (k === 4 || k === 5) continue;
        const points = Array.from({ length: steps + 1 }, (_, i) => {
          const v = mix(from, 1, i / steps);
          return wing.at(wing.vein(k, v), v);
        });
        for (const [cut, w] of small ? [[steps, 1], [5, 1.5]] : [[steps, 1], [16, 1.22], [11, 1.45], [6, 1.7]]) {
          ctx.lineWidth = Math.max(1.1 * px, kind.weight * size * 1.7 * w);
          ctx.beginPath();
          trace(ctx, points.slice(0, cut + 1));
          ctx.stroke();
        }
      }
      ctx.lineWidth = Math.max(1.1 * px, kind.weight * size * 1.9);
      ctx.beginPath();
      trace(ctx, [wing.at(0.2, 0.41), wing.at(0.27, 0.45), wing.at(0.42, 0.43), wing.at(0.57, 0.45), wing.at(0.64, 0.39)]);
      for (const k of [4, 5]) {
        trace(ctx, Array.from({ length: 17 }, (_, i) => {
          const v = mix(0.44, 1, i / 16);
          return wing.at(wing.vein(k, v), v);
        }));
      }
      ctx.stroke();

      // A wide gleam that follows the wing from side to side.
      if (!kind.clear && !small) {
        const [gx, gy] = wing.at(mix(0.3, 0.7, hue3), 0.66);
        const gleam = ctx.createRadialGradient(gx, gy, 0, gx, gy, size * 0.42);
        gleam.addColorStop(0, withAlpha(pale, 0.26));
        gleam.addColorStop(1, withAlpha(pale, 0));
        ctx.fillStyle = gleam;
        ctx.fillRect(-size, -size, size * 3, size * 2);
      }

      // Long hairs at the root.
      const hairs = Math.min(70, Math.round((size * 0.5) / (2.2 * px)));
      for (const [color, share] of [[lerpColor(solid, dark, 0.62), 1], [lerpColor(solid, pale, 0.25), 0.5]] as const) {
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1.2 * px, 0.0035);
        ctx.beginPath();
        for (let i = 0; i < hairs * share; i++) {
          const u = (i + 0.5) / (hairs * share);
          const long = 0.13 + 0.12 * Math.abs(Math.sin(i * 12.9898) * 0.8 + 0.2);
          const [ax, ay] = wing.at(u, 0.01);
          const [bx, by] = wing.at(u + Math.sin(i * 4.1) * 0.02, long * 0.6);
          const [ex, ey] = wing.at(u + Math.sin(i * 4.1) * 0.07, long);
          ctx.moveTo(ax, ay);
          ctx.quadraticCurveTo(bx, by, ex, ey);
        }
        ctx.stroke();
      }
      ctx.restore();

      // The fringe along the rim, light and dark in turn.
      ctx.lineCap = 'butt';
      ctx.lineWidth = Math.max(1.6 * px, size * 0.013);
      ctx.strokeStyle = look.net;
      ctx.beginPath();
      trace(ctx, rim);
      ctx.stroke();
      ctx.strokeStyle = look.pale;
      ctx.lineWidth = Math.max(px, size * 0.0045);
      ctx.beginPath();
      for (let k = 0; k < CELLS; k++) trace(ctx, rim.slice(k * 8 + 2, k * 8 + 7));
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  },
};
