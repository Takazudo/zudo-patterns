import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'beetleSize', label: 'Ladybird Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dotMix', label: 'Dot Mix (classic to strange)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'leafCover', label: 'Leaf Cover', min: 0.35, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const CELL_X = 0.42;
const CELL_Y = 0.3;

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const range = (from: number, to: number, steps: number) => Array.from({ length: steps + 1 }, (_, i) => mix(from, to, i / steps));

interface Colors {
  bg: string;
  light: string;
  ink: string;
  leaves: string[];
  shells: string[];
  aphid: string;
  egg: string;
  shade: string;
  dark: boolean;
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

function stroke(ctx: Ctx, color: string, width: number, trace: () => void) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  trace();
  ctx.stroke();
}

// ── Leaves ──────────────────────────────────────────────────────────────────

/** Half width along the leaf, from the stalk (0) to the tip (1). */
const PROFILES: ((t: number) => number)[] = [
  // Broad with a toothed edge
  (t) => Math.sin(Math.PI * t ** 0.72) ** 0.85 * (0.94 + 0.07 * Math.abs(((t * 15) % 1) - 0.15)),
  // Heart
  (t) => 1.12 * Math.sin(Math.PI * t ** 0.5) ** 0.8,
  // Long and smooth
  (t) => 0.66 * Math.sin(Math.PI * t ** 0.85) ** 0.8,
  // Lobed
  (t) => 1.05 * Math.sin(Math.PI * t ** 0.7) ** 0.75 * (0.84 + 0.17 * Math.sin(t * 26 - 1.4)),
];

interface Leaf {
  x: number;
  y: number;
  turn: number;
  long: number;
  wide: number;
  bend: number;
  kind: number;
  level: number;
  tone: string;
  rand: Rand;
}

interface Spot {
  x: number;
  y: number;
  r: number;
}

/** The midrib at `t`, the direction across the leaf there, and the half width. */
function across(leaf: Leaf, t: number) {
  const { long, wide, bend } = leaf;
  const slope = bend * Math.PI * Math.cos(t * Math.PI);
  const length = Math.hypot(1, slope);
  return {
    x: (t - 0.45) * long,
    y: bend * long * (Math.sin(t * Math.PI) - 0.5),
    nx: -slope / length,
    ny: 1 / length,
    half: PROFILES[leaf.kind](Math.max(0, Math.min(1, t))) * wide,
  };
}

/** A place on the leaf: `t` along the midrib, `side` from -1 to 1 across. */
function onLeaf(leaf: Leaf, t: number, side: number): Dot {
  const { x, y, nx, ny, half } = across(leaf, t);
  return [x + nx * half * side, y + ny * half * side];
}

/** How much of the half width is left at `t` on one side, from 0 to 1, after the bites. */
function leftOver(leaf: Leaf, bites: readonly Spot[], t: number, side: number): number {
  const { x, y, nx, ny, half } = across(leaf, t);
  let left = half;
  for (const bite of bites) {
    const [dx, dy] = [bite.x - x, bite.y - y];
    const out = (dx * nx + dy * ny) * side;
    const off = dx * dx + dy * dy - out * out;
    if (out > 0 && off < bite.r * bite.r) left = Math.min(left, Math.max(half * 0.12, out - Math.sqrt(bite.r * bite.r - off)));
  }
  return half > 0 ? left / half : 1;
}

function drawLeaf(ctx: Ctx, leaf: Leaf, colors: Colors, px: number) {
  const { tone, long, wide, rand } = leaf;
  const [flip, eaten, wet, crowd, clutch] = rolls(rand, 5);
  const { ink, light, bg } = colors;
  const deep = lerpColor(tone, ink, 0.24);
  const vein = lerpColor(tone, contrastingColor(tone, [light, ink], 1.6), 0.5);
  const dry = lerpColor(deep, colors.egg, 0.18);

  // Rows of round bites along the edge, and a few holes further in
  const biteRand = forkRand(rand);
  const bites: Spot[] = [];
  const holes: Spot[] = [];
  const spot = (t: number, side: number, r: number): Spot => {
    const [x, y] = onLeaf(leaf, t, side);
    return { x, y, r };
  };
  for (let i = 0; i < 4; i++) {
    const [there, where, sideRoll, size, inner] = rolls(biteRand, 5);
    if (there > 0.35 + eaten * 0.6) continue;
    const t = 0.18 + where * 0.62;
    const side = sideRoll < 0.5 ? -1 : 1;
    const r = (0.1 + size * 0.1) * wide;
    if (inner < 0.55) for (const k of [-1, 0, 1]) bites.push(spot(t + (k * r * 1.15) / long, side * 1.02, r * (k ? 0.85 : 1.1)));
    else if (r * 0.6 > px * 0.8) {
      for (const hole of [spot(t, side * 0.52, r * 0.6), spot(t + (r * 1.9) / long, side * 0.4, r * 0.34)]) {
        if (holes.every((other) => Math.hypot(other.x - hole.x, other.y - hole.y) > other.r + hole.r)) holes.push(hole);
      }
    }
  }

  // Closer steps at both ends, where the outline turns fastest
  const along = range(0, 1, Math.round(Math.max(36, Math.min(110, 0.34 / px)))).map((k) => (1 - Math.cos(k * Math.PI)) / 2);
  const edges = [-1, 1].map((side) =>
    along.map((t) => {
      const left = leftOver(leaf, bites, t, side);
      return { at: onLeaf(leaf, t, side * left), bitten: left < 0.995 };
    }),
  );
  const outline = () => {
    ctx.beginPath();
    for (const { at } of edges[0]) ctx.lineTo(...at);
    for (let i = along.length - 1; i >= 0; i--) ctx.lineTo(...edges[1][i].at);
    ctx.closePath();
  };

  ctx.save();
  if (holes.length > 0) {
    ctx.beginPath();
    ctx.rect(-2, -2, 4, 4);
    for (const { x, y, r } of holes) {
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.clip('evenodd');
  }
  // Shadow on what lies below
  ctx.save();
  ctx.translate(Math.cos(0.9 - leaf.turn) * 0.02, Math.sin(0.9 - leaf.turn) * 0.02);
  outline();
  ctx.fillStyle = colors.shade;
  ctx.fill();
  ctx.restore();

  const stalk = () => {
    const [x, y] = onLeaf(leaf, 0, 0);
    const slope = leaf.bend * Math.PI;
    ctx.moveTo(x + 0.02, y + slope * 0.02);
    ctx.quadraticCurveTo(x - 0.07, y - slope * 0.07, x - 0.12, y - slope * 0.1 + (flip - 0.5) * 0.12);
  };
  stroke(ctx, bg, 0.026, stalk);
  stroke(ctx, deep, 0.014, stalk);
  outline();
  ctx.strokeStyle = bg;
  ctx.lineWidth = 0.011;
  ctx.stroke();
  ctx.fillStyle = tone;
  ctx.fill();
  // One half lies in the shade.
  const s = flip < 0.5 ? -1 : 1;
  ctx.beginPath();
  for (const { at } of edges[s < 0 ? 0 : 1]) ctx.lineTo(...at);
  for (const t of range(1, 0, 12)) ctx.lineTo(...onLeaf(leaf, t, 0));
  ctx.fillStyle = withAlpha(ink, 0.13);
  ctx.fill();
  const ribs = leaf.kind === 2 ? 9 : 7;
  const bends = range(0, 1, px < 0.005 ? 8 : 5);
  const veins = (width: number, color: string, shift: number) => {
    ctx.strokeStyle = color;
    for (let i = 0; i < ribs; i++) {
      const t0 = 0.05 + (i / ribs) * 0.86;
      ctx.lineWidth = Math.max(px * 0.9, width * (1 - i / ribs / 1.6));
      ctx.beginPath();
      for (const side of [-1, 1]) {
        for (const k of bends) {
          const t = Math.min(1, t0 + shift + (0.2 - 0.1 * (i / ribs)) * k ** 1.25);
          if (k * 0.93 > leftOver(leaf, bites, t, side) - 0.05) break;
          const [x, y] = onLeaf(leaf, t, side * k * 0.93);
          if (k === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }
  };
  // The leaf bulges between its veins.
  if (px < 0.004) veins(0.016, withAlpha(ink, 0.1), 0.028);
  veins(0.0062, vein, 0);
  if (px < 0.003) {
    ctx.lineWidth = 0.0022;
    ctx.strokeStyle = withAlpha(vein, 0.6);
    ctx.beginPath();
    for (let i = 0; i < ribs - 1; i++) {
      const t0 = 0.05 + ((i + 0.5) / ribs) * 0.86;
      for (const side of [-1, 1]) {
        for (const k of [0.32, 0.56, 0.78]) {
          const t = t0 + (0.2 - 0.1 * (i / ribs)) * k ** 1.25;
          if (t > 0.92 || k + 0.1 > leftOver(leaf, bites, t, side)) continue;
          ctx.moveTo(...onLeaf(leaf, t - 0.05, side * k));
          ctx.quadraticCurveTo(...onLeaf(leaf, t, side * (k + 0.05)), ...onLeaf(leaf, t + 0.05, side * k));
        }
      }
    }
    ctx.stroke();
  }
  stroke(ctx, vein, 0.012, () => range(0, 0.98, 14).forEach((t) => ctx.lineTo(...onLeaf(leaf, t, 0))));
  if (bites.length + holes.length > 0) {
    stroke(ctx, dry, Math.max(0.004, px), () => {
      for (const { x, y, r } of holes) {
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r + 0.002, 0, TAU);
      }
      for (const edge of edges) {
        edge.forEach(({ at, bitten }, i) => {
          if (!bitten) return;
          if (edge[i - 1]?.bitten) ctx.lineTo(...at);
          else ctx.moveTo(...at);
        });
      }
    });
  }

  // ── What lives on it
  const lodger = forkRand(rand);
  const drops = Math.round(wet * 6);
  for (let i = 0; i < 6; i++) {
    const [t, side, size] = rolls(lodger, 3);
    const [x, y] = onLeaf(leaf, 0.15 + t * 0.7, (side - 0.5) * 1.4);
    const r = 0.0065 + size * size * 0.016;
    if (i >= drops || r < px * 1.6 || [...holes, ...bites].some((hole) => Math.hypot(hole.x - x, hole.y - y) < hole.r + r)) continue;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-leaf.turn);
    disc(ctx, withAlpha(ink, 0.3), r * 0.25, r * 0.3, r, r * 0.94);
    disc(ctx, lerpColor(tone, light, 0.36), 0, 0, r, r * 0.94);
    disc(ctx, withAlpha(ink, 0.16), -r * 0.12, -r * 0.14, r * 0.8, r * 0.74);
    disc(ctx, lerpColor(tone, light, 0.36), r * 0.12, r * 0.14, r * 0.74, r * 0.68);
    disc(ctx, light, -r * 0.36, -r * 0.4, r * 0.25, r * 0.17, -0.7);
    ctx.restore();
  }
  if (px < 0.0035) {
    if (crowd < 0.42) {
      // Aphids sit in rows along the midrib.
      for (let i = 0; i < 9; i++) {
        const [skip, off, turn] = rolls(lodger, 3);
        const [x, y] = onLeaf(leaf, 0.22 + i * 0.055, (i % 2 ? 1 : -1) * (0.07 + off * 0.09));
        if (skip < 0.25 || holes.some((hole) => Math.hypot(hole.x - x, hole.y - y) < hole.r + 0.01)) continue;
        drawAphid(ctx, x, y, turn * 1.4 - 0.7 + (i % 2 ? 0.5 : -0.5), 0.0105, colors);
      }
    } else if (clutch < 0.32) {
      // A clutch of eggs
      const [cx, cy] = onLeaf(leaf, 0.4, 0.45 * s);
      for (let i = 0; i < 11; i++) {
        const [x, y] = [cx + ((i % 4) - 1.5) * 0.0125 + (Math.floor(i / 4) % 2) * 0.006, cy + (Math.floor(i / 4) - 1) * 0.013];
        disc(ctx, withAlpha(ink, 0.35), x + 0.002, y + 0.003, 0.0058, 0.0074);
        disc(ctx, colors.egg, x, y, 0.0056, 0.0072);
        disc(ctx, lerpColor(colors.egg, light, 0.6), x - 0.0015, y - 0.002, 0.0018);
      }
    }
  }
  ctx.restore();
}

function drawAphid(ctx: Ctx, x: number, y: number, turn: number, size: number, colors: Colors) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size, size);
  const line = lerpColor(colors.aphid, colors.ink, 0.6);
  stroke(ctx, line, 0.14, () => {
    for (const s of [-1, 1]) {
      for (const k of [-0.4, 0, 0.4]) {
        ctx.moveTo(k, 0);
        ctx.lineTo(k * 1.7, s * 1.05);
      }
      ctx.moveTo(0.8, s * 0.1);
      ctx.lineTo(1.7, s * 0.6);
      ctx.moveTo(-0.7, s * 0.3);
      ctx.lineTo(-1.2, s * 0.55);
    }
  });
  disc(ctx, line, -0.1, 0, 0.98, 0.7);
  disc(ctx, colors.aphid, -0.12, -0.03, 0.86, 0.58);
  disc(ctx, colors.aphid, 0.68, 0, 0.34, 0.32);
  disc(ctx, colors.ink, 0.78, -0.16, 0.09);
  disc(ctx, colors.ink, 0.78, 0.16, 0.09);
  ctx.restore();
}

// ── Ladybirds: heading along -y, the wing case is a half ball of radius 1 ───

type Marks = (put: (x: number, y: number, r: number) => void) => void;

/** Dots on the right wing case; the left one mirrors them. The seam runs along x = 0. */
const DOTS: Marks[] = [
  // Seven, one of them shared on the seam
  (put) => [[0, -0.62, 0.2], [0.46, -0.36, 0.2], [0.66, 0.14, 0.18], [0.36, 0.52, 0.18]].forEach(([x, y, r]) => put(x, y, r)),
  // Two
  (put) => put(0.44, 0.02, 0.27),
  // Many
  (put) => {
    for (const [x, y, r] of [[0.2, -0.66, 0.09], [0.52, -0.6, 0.1], [0.3, -0.32, 0.1], [0.66, -0.28, 0.1], [0.18, 0.02, 0.09], [0.5, 0.04, 0.11], [0.8, 0.06, 0.08], [0.3, 0.36, 0.1], [0.64, 0.38, 0.1], [0.18, 0.68, 0.08], [0.44, 0.66, 0.08]]) put(x, y, r);
  },
  // Ten in two rows
  (put) => [[0.24, -0.5, 0.14], [0.62, -0.42, 0.14], [0.28, 0.02, 0.15], [0.7, 0.06, 0.13], [0.36, 0.5, 0.15]].forEach(([x, y, r]) => put(x, y, r)),
  // Four large
  (put) => [[0.44, -0.36, 0.25], [0.44, 0.34, 0.25]].forEach(([x, y, r]) => put(x, y, r)),
];
const KINDS = ['seven', 'two', 'many', 'ten', 'four', 'squares', 'rings', 'grid', 'bands', 'drops', 'moons'] as const;

function traceCase(ctx: Ctx, side: -1 | 1) {
  ctx.moveTo(0, -0.92);
  ctx.bezierCurveTo(side * 0.62, -0.98, side * 1.02, -0.5, side * 1.02, 0.02);
  ctx.bezierCurveTo(side * 1.02, 0.56, side * 0.52, 1.02, 0, 1.08);
  ctx.closePath();
}

function drawCase(ctx: Ctx, side: -1 | 1, kind: (typeof KINDS)[number], shell: string, mark: string, second: string, bg: string) {
  ctx.beginPath();
  traceCase(ctx, side);
  ctx.strokeStyle = bg;
  ctx.lineWidth = 0.13;
  ctx.stroke();
  ctx.fillStyle = shell;
  ctx.fill();
  ctx.save();
  ctx.beginPath();
  traceCase(ctx, side);
  ctx.clip();
  // Dots flatten towards the rim, as they do on a ball.
  const put = (color: string) => (x: number, y: number, r: number) => {
    const far = Math.min(0.96, Math.hypot(x, y));
    disc(ctx, color, side * x, y, r * Math.sqrt(1 - far * far * 0.8), r, side > 0 ? Math.atan2(y, x) : Math.atan2(y, -x));
  };
  const index = KINDS.indexOf(kind);
  if (index < DOTS.length) DOTS[index](put(mark));
  else if (kind === 'rings') {
    const spots = [[0.4, -0.44, 0.26], [0.62, 0.14, 0.23], [0.3, 0.52, 0.22]];
    for (const [x, y, r] of spots) put(second)(x, y, r);
    for (const [x, y, r] of spots) put(mark)(x, y, r * 0.56);
  } else if (kind === 'squares') {
    ctx.fillStyle = mark;
    for (let row = 0; row < 6; row++) {
      for (let col = 0; col < 3; col++) {
        if ((row + col) % 2) continue;
        const [x0, x1] = [Math.sin(col * 0.5) * 1.05, Math.sin((col + 1) * 0.5) * 1.05];
        const [y0, y1] = [Math.sin(-1.4 + row * 0.47) * 1.02, Math.sin(-1.4 + (row + 1) * 0.47) * 1.02];
        ctx.fillRect(side > 0 ? x0 : -x1, y0, x1 - x0, y1 - y0);
      }
    }
  } else if (kind === 'grid') {
    stroke(ctx, mark, 0.13, () => {
      for (const x of [0.36, 0.76]) {
        ctx.moveTo(side * x * 0.7, -1);
        ctx.quadraticCurveTo(side * x * 1.3, 0, side * x * 0.6, 1.1);
      }
      for (const y of [-0.52, -0.04, 0.44]) {
        ctx.moveTo(0, y);
        ctx.quadraticCurveTo(side * 0.6, y + 0.08, side * 1.1, y - 0.1);
      }
    });
  } else if (kind === 'bands') {
    ctx.fillStyle = mark;
    for (const [y, h] of [[-0.56, 0.24], [-0.06, 0.26], [0.46, 0.2]]) {
      ctx.beginPath();
      ctx.moveTo(0, y - h * 0.3);
      ctx.bezierCurveTo(side * 0.3, y - h, side * 0.6, y + h * 0.2, side * 0.94, y - h * 0.6);
      ctx.bezierCurveTo(side * 0.98, y + h * 0.6, side * 0.6, y + h * 1.4, side * 0.4, y + h * 0.6);
      ctx.quadraticCurveTo(side * 0.2, y + h * 0.4, 0, y + h * 0.8);
      ctx.fill();
    }
  } else if (kind === 'drops') {
    ctx.fillStyle = mark;
    for (const [x, y, r, a] of [[0.24, -0.52, 0.13, 0.1], [0.62, -0.34, 0.13, 0.5], [0.34, 0.06, 0.13, 0.2], [0.76, 0.2, 0.11, 0.5], [0.3, 0.6, 0.11, 0]]) {
      ctx.save();
      ctx.translate(side * x, y);
      ctx.rotate(side * -a);
      ctx.beginPath();
      ctx.moveTo(0, -r * 1.9);
      ctx.bezierCurveTo(r * 0.5, -r * 0.7, r, -r * 0.3, r, r * 0.3);
      ctx.arc(0, r * 0.3, r, 0, Math.PI);
      ctx.bezierCurveTo(-r, -r * 0.3, -r * 0.5, -r * 0.7, 0, -r * 1.9);
      ctx.fill();
      ctx.restore();
    }
  } else {
    put(mark)(0.46, -0.24, 0.34);
    put(shell)(0.58, -0.3, 0.27);
    put(mark)(0.36, 0.5, 0.26);
    put(shell)(0.46, 0.44, 0.2);
  }
  ctx.restore();
}

/** Shade on the far side and a bright window on the near side make a half ball. */
function shine(ctx: Ctx, side: -1 | 1 | 0, sun: number, colors: Colors) {
  ctx.save();
  ctx.beginPath();
  if (side <= 0) traceCase(ctx, -1);
  if (side >= 0) traceCase(ctx, 1);
  ctx.clip();
  const [lx, ly] = [Math.cos(sun), Math.sin(sun)];
  const rim = (reach: number, strength: number) => {
    ctx.fillStyle = withAlpha(colors.ink, strength);
    ctx.beginPath();
    ctx.rect(-2, -2, 4, 4);
    ctx.ellipse(lx * reach, ly * reach + 0.05, 1.02, 1.04, 0, 0, TAU);
    ctx.fill('evenodd');
  };
  rim(0.17, 0.17);
  rim(0.36, 0.13);
  ctx.save();
  ctx.translate(lx * 0.52, ly * 0.54);
  ctx.rotate(sun + Math.PI / 2);
  ctx.fillStyle = withAlpha(colors.light, 0.82);
  ctx.beginPath();
  ctx.ellipse(0, 0, 0.27, 0.125, 0, 0, TAU);
  ctx.fill();
  disc(ctx, withAlpha(colors.light, 0.82), 0.4, 0.06, 0.055);
  ctx.restore();
  // Light that the leaf throws back
  ctx.strokeStyle = withAlpha(colors.light, 0.3);
  ctx.lineWidth = 0.06;
  ctx.beginPath();
  ctx.arc(0, 0.05, 0.92, sun + Math.PI - 0.6, sun + Math.PI + 0.6);
  ctx.stroke();
  ctx.restore();
}

function drawLadybird(ctx: Ctx, rand: Rand, dotMix: number, flying: boolean, sun: number, colors: Colors, px: number) {
  const [kindRoll, a, b, step, blink] = rolls(rand, 5);
  const { bg, ink, light } = colors;
  const kind = KINDS[Math.floor(kindRoll * Math.max(2, Math.round(dotMix * KINDS.length)))];
  const shell = pick(colors.shells, a * (0.35 + 0.65 * dotMix));
  const body = colors.shells.length < 2 ? shell : contrastingColor(bg, [ink, lerpColor(light, ink, 0.55)], 1.25);
  const limbs = contrastRatio(ink, bg) > 1.8 ? ink : light;
  const others = withoutColor(colors.shells, shell);
  const mark = contrastingColor(shell, b < 0.3 + 0.55 * (1 - dotMix) ? [ink, light] : [pick([...others, light, ink], b), ink, light, bg], 2);
  const second = contrastingColor(shell, [light, ink], 1.5);

  // Legs in a walking tripod: three move forward while three push back.
  const legs = () => {
    for (const side of [-1, 1] as const) {
      [[-0.56, -0.5], [0.02, 0.02], [0.52, 0.5]].forEach(([y, lean], i) => {
        const swing = ((i + (side > 0 ? 1 : 0)) % 2 ? 1 : -1) * (0.06 + step * 0.08) * (flying ? 0.3 : 1);
        ctx.moveTo(side * 0.7, y);
        ctx.lineTo(side * 1.12, y + lean * 0.42 - swing * 0.6);
        ctx.lineTo(side * 1.25, y + lean * 0.86 - swing);
        ctx.lineTo(side * 1.33, y + lean * 0.94 - swing - 0.06);
      });
    }
  };
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  stroke(ctx, bg, 0.24, legs);
  stroke(ctx, limbs, Math.max(0.105, px * 1.1), legs);
  const feelers = () => {
    for (const side of [-1, 1]) {
      ctx.moveTo(side * 0.16, -1.42);
      ctx.quadraticCurveTo(side * 0.2, -1.6, side * (0.4 + blink * 0.1), -1.66);
    }
  };
  stroke(ctx, bg, 0.22, feelers);
  stroke(ctx, limbs, Math.max(0.075, px), feelers);
  for (const side of [-1, 1]) disc(ctx, limbs, side * (0.4 + blink * 0.1), -1.66, 0.07);

  if (flying) {
    // The thin wings are longer than the beetle and folded out from below the cases.
    for (const side of [-1, 1] as const) {
      ctx.save();
      ctx.scale(side, 1);
      ctx.rotate(0.12 - step * 0.35);
      ctx.beginPath();
      ctx.moveTo(0.1, -0.5);
      ctx.bezierCurveTo(0.9, -1.0, 2.2, -0.6, 2.62, 0.3);
      ctx.bezierCurveTo(2.7, 0.86, 1.8, 1.02, 1.2, 0.74);
      ctx.bezierCurveTo(0.7, 0.5, 0.3, 0.2, 0.1, 0.1);
      ctx.closePath();
      ctx.strokeStyle = bg;
      ctx.lineWidth = 0.14;
      ctx.stroke();
      const film = lerpColor(light, colors.dark ? bg : nearestHue([ink, ...colors.shells], 220), colors.dark ? 0.2 : 0.22);
      ctx.fillStyle = withAlpha(film, 0.86);
      ctx.fill();
      stroke(ctx, lerpColor(film, ink, 0.6), Math.max(0.045, px * 0.8), () => {
        ctx.moveTo(0.1, -0.5);
        ctx.bezierCurveTo(0.9, -1.0, 2.2, -0.6, 2.62, 0.3);
        ctx.bezierCurveTo(2.7, 0.86, 1.8, 1.02, 1.2, 0.74);
        ctx.moveTo(0.1, -0.45);
        ctx.bezierCurveTo(0.9, -0.9, 2.0, -0.5, 2.5, 0.25);
        ctx.moveTo(0.3, -0.35);
        ctx.bezierCurveTo(0.9, -0.5, 1.7, -0.1, 2.0, 0.55);
        ctx.moveTo(0.3, -0.2);
        ctx.bezierCurveTo(0.8, -0.2, 1.3, 0.1, 1.4, 0.7);
        ctx.moveTo(1.55, -0.42);
        ctx.lineTo(1.74, 0.06);
      });
      ctx.restore();
    }
    disc(ctx, bg, 0, 0.12, 0.72, 0.98);
    disc(ctx, body, 0, 0.12, 0.64, 0.9);
    stroke(ctx, lerpColor(body, contrastingColor(body, [light, ink], 2), 0.4), 0.05, () => {
      for (const y of [-0.1, 0.16, 0.42, 0.66]) {
        const w = 0.56 * Math.sqrt(Math.max(0.05, 1 - ((y - 0.12) / 0.9) ** 2));
        ctx.moveTo(-w, y);
        ctx.quadraticCurveTo(0, y + 0.1, w, y);
      }
    });
  }

  for (const side of [-1, 1] as const) {
    ctx.save();
    if (flying) {
      ctx.translate(side * 0.16, -0.82);
      ctx.rotate(side * -(0.86 + step * 0.3));
      ctx.scale(0.92, 0.92);
      ctx.translate(0, 0.86);
    }
    drawCase(ctx, side, kind, shell, mark, second, bg);
    if (flying) shine(ctx, side, sun + side * 0.86, colors);
    ctx.restore();
  }
  if (!flying) {
    shine(ctx, 0, sun, colors);
    const seam = contrastRatio(shell, ink) > 1.6 ? ink : mark;
    stroke(ctx, seam, 0.055, () => {
      ctx.moveTo(0, -0.9);
      ctx.lineTo(0, 1.05);
    });
    // The small shield where the cases meet
    ctx.fillStyle = seam;
    ctx.beginPath();
    ctx.moveTo(-0.13, -0.9);
    ctx.lineTo(0.13, -0.9);
    ctx.lineTo(0, -0.66);
    ctx.fill();
  }

  // Neck shield with two pale cheeks, and the head
  const head = () => {
    ctx.ellipse(0, -1.26, 0.35, 0.26, 0, 0, TAU);
  };
  const shield = () => {
    ctx.moveTo(-0.62, -0.84);
    ctx.bezierCurveTo(-0.66, -1.12, -0.42, -1.28, 0, -1.28);
    ctx.bezierCurveTo(0.42, -1.28, 0.66, -1.12, 0.62, -0.84);
    ctx.quadraticCurveTo(0, -0.98, -0.62, -0.84);
    ctx.closePath();
  };
  const face = contrastRatio(ink, bg) > 1.25 ? ink : lerpColor(ink, light, 0.22);
  const pale = contrastingColor(face, [light, bg], 2);
  for (const trace of [head, shield]) {
    ctx.beginPath();
    trace();
    ctx.strokeStyle = bg;
    ctx.lineWidth = 0.12;
    ctx.stroke();
    ctx.fillStyle = face;
    ctx.fill();
  }
  for (const side of [-1, 1]) {
    disc(ctx, pale, side * 0.44, -1.0, 0.13, 0.095, side * 0.7);
    disc(ctx, pale, side * 0.19, -1.38, 0.07, 0.06);
  }
}

/** The young beetle: a dark, spiky little crocodile with bright patches. */
function drawLarva(ctx: Ctx, rand: Rand, colors: Colors) {
  const [a, sway] = rolls(rand, 2);
  const { bg, ink, light } = colors;
  const skin = contrastRatio(ink, bg) > 1.25 ? ink : lerpColor(ink, light, 0.28);
  const patch = contrastingColor(skin, [pick(colors.shells, a), light], 1.8);
  const spine = range(0, 1, 8).map((t): [number, number, number] => [Math.sin(t * 4 + sway * 4) * 0.12, -1.1 + t * 2.4, 0.34 * Math.sin(Math.PI * (0.18 + t * 0.74)) + 0.04]);
  ctx.lineCap = 'round';
  const legs = () => {
    for (const s of [-1, 1]) {
      for (const i of [1, 2, 3]) {
        const [x, y] = spine[i];
        ctx.moveTo(x, y);
        ctx.lineTo(x + s * 0.56, y - 0.12 + i * 0.05);
        ctx.lineTo(x + s * 0.74, y + 0.08 + i * 0.06);
      }
    }
  };
  stroke(ctx, bg, 0.24, legs);
  stroke(ctx, skin, 0.1, legs);
  for (const [color, grow] of [[bg, 0.09], [skin, 0]] as const) for (const [x, y, r] of spine) disc(ctx, color, x, y, r + grow, 0.2 + grow);
  disc(ctx, skin, spine[0][0], -1.24, 0.19, 0.16);
  spine.forEach(([x, y, r], i) => {
    if (i === 0) return;
    const bright = i === 2 || i === 5;
    for (const s of [-1, 1]) {
      disc(ctx, bright ? patch : lerpColor(skin, light, 0.3), x + s * r * 0.55, y, bright ? 0.115 : 0.055, 0.075);
      stroke(ctx, skin, 0.05, () => {
        ctx.moveTo(x + s * r * 0.9, y);
        ctx.lineTo(x + s * (r + 0.13), y - 0.05);
      });
    }
  });
}

// scheme-mode: semantic — leaves are tones of the greenest colour, wing cases use all other fgColors
export const ladybirdLeafWalk: PatternGenerator = {
  name: 'ladybird-leaf-walk',
  displayName: 'Ladybird Leaf Walk',
  description:
    'Glossy ladybirds in many colours, with two, seven or many dots, squares, rings and grids, walk over big veined leaves with bite holes, dew drops and aphids, and some spread their wings. Ladybug, beetle, spots, garden.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const beetleSize = getParam(options, paramDefs, 'beetleSize');
    const dotMix = getParam(options, paramDefs, 'dotMix');
    const leafCover = getParam(options, paramDefs, 'leafCover');
    const granularity = getParam(options, paramDefs, 'granularity');

    const place = forkPlaces(rand);
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const light = byLight[0];
    const ink = byLight[byLight.length - 1];
    const dark = contrastRatio(bg, '#000000') < 4.5;
    const green = nearestHue(fgColors, 135);
    const single = fgColors.every((color) => color === fgColors[0]);
    const leaves = single
      ? [0.16, 0.26, 0.36].map((k) => lerpColor(bg, green, k))
      : dark
        ? [lerpColor(green, bg, 0.5), lerpColor(green, bg, 0.66), lerpColor(lerpColor(green, nearestHue(fgColors, 180), 0.6), bg, 0.55), lerpColor(green, bg, 0.32)]
        : [lerpColor(green, light, 0.12), lerpColor(green, light, 0.42), lerpColor(green, ink, 0.22), lerpColor(lerpColor(green, nearestHue(fgColors, 50), 0.4), light, 0.2)];
    const rest = single ? fgColors : withoutColor(fgColors, green).filter((color) => leaves.every((leaf) => contrastRatio(color, leaf) > 1.02));
    // The warm colours come first, so that a low dot mix keeps classic red beetles.
    const warmth = (color: string) => fgColors.indexOf(color) - (color === nearestHue(fgColors, 6) ? 40 : 0) - (color === nearestHue(fgColors, 38) ? 20 : 0);
    const shells = [...new Set(rest.length > 0 ? rest : fgColors)].sort((p, q) => warmth(p) - warmth(q));
    const colors: Colors = {
      bg,
      light,
      ink,
      leaves,
      shells,
      aphid: single ? lerpColor(bg, green, 0.6) : lerpColor(green, dark ? light : nearestHue(fgColors, 60), dark ? 0.35 : 0.6),
      egg: nearestHue(fgColors, 48),
      shade: withAlpha(dark ? lerpColor(ink, '#000000', 0.4) : ink, dark ? 0.55 : 0.26),
      dark,
    };

    const unit = Math.min(width, height) / granularity;
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;
    const px = 1 / unit;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const [shiftX, shiftY] = [place(0)(), place(1)()];
    const foliage: Leaf[] = [];
    const margin = 0.5;
    for (let row = Math.floor((-reachY - margin) / CELL_Y) - 1; row * CELL_Y < reachY + margin; row++) {
      for (let col = Math.floor((-reachX - margin) / CELL_X) - 1; (col - 1) * CELL_X < reachX + margin; col++) {
        const own = place(2, col, row);
        const [jx, jy, turn, long, wide, bend, kind, level, tone, there] = rolls(own, 10);
        const [x, y] = [(col + shiftX + (row & 1) * 0.5 + (jx - 0.5) * 0.5) * CELL_X, (row + shiftY + (jy - 0.5) * 0.5) * CELL_Y];
        if (there > 0.3 + leafCover * 0.72 || Math.abs(x) > reachX + margin || Math.abs(y) > reachY + margin) continue;
        const size = 0.66 + leafCover * 0.5;
        foliage.push({
          x,
          y,
          turn: turn * TAU,
          long: (0.5 + long * 0.24) * size,
          wide: (0.15 + wide * 0.06) * size,
          bend: (bend - 0.5) * 0.3,
          kind: Math.floor(kind * PROFILES.length),
          level,
          tone: pick(leaves, tone),
          rand: forkRand(own),
        });
      }
    }
    foliage.sort((p, q) => p.level - q.level);
    for (const leaf of foliage) {
      ctx.save();
      ctx.translate(leaf.x, leaf.y);
      ctx.rotate(leaf.turn);
      drawLeaf(ctx, leaf, colors, px);
      ctx.restore();
    }

    const bugs = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.142 * beetleSize, jitter: 0.12, fill: 0.62 },
        { radius: 0.082 * beetleSize, jitter: 0.15, fill: 0.6 },
        { radius: 0.045 * beetleSize, jitter: 0.2, fill: 0.5 },
      ],
    });
    for (const item of bugs) {
      const [role, open] = rolls(item.rand, 2);
      const r = item.r / unit;
      const larva = item.tier === 1 && role > 0.8;
      const flying = item.tier < 2 && open < 0.24;
      const size = flying ? r / 2.15 : larva ? r / 1.32 : r / 1.4;
      if (size < px * 2) continue;
      ctx.save();
      ctx.translate((item.x - width / 2) / unit, (item.y - height / 2) / unit);
      ctx.save();
      const lift = flying ? 0.62 : 0.2;
      ctx.translate(Math.cos(0.9) * size * lift, Math.sin(0.9) * size * lift);
      ctx.rotate(item.rotation);
      disc(ctx, withAlpha(ink, dark ? 0.6 : 0.3), 0, 0, size * (flying ? 1.5 : larva ? 0.4 : 1.06), size * (flying ? 1.0 : 1.18));
      ctx.restore();
      ctx.rotate(item.rotation);
      ctx.scale(size, size);
      if (larva) drawLarva(ctx, item.rand, colors);
      else drawLadybird(ctx, item.rand, dotMix, flying, -2.24 - item.rotation, colors, px / size);
      ctx.restore();
    }
    ctx.restore();
  },
};
