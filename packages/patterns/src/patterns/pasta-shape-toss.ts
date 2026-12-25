import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pastaSize', label: 'Pasta Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'shapeMix', label: 'Shape Mix (few to all)', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'herbs', label: 'Basil and Pepper', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

/** One dough: `deep` is for hollows, `line` for ridges, `light` for rims and edges. */
interface Dough {
  mid: string;
  light: string;
  deep: string;
  line: string;
}

interface Piece {
  ctx: Ctx;
  dough: Dough;
  bg: string;
  rand: Rand;
  /** Radius in pixels, for the level of detail. */
  px: number;
}

function doughOf(color: string, pale: string, ink: string): Dough {
  const tones = (mid: string, light: string, deep: string): Dough => ({ mid, light, deep, line: lerpColor(mid, deep, 0.62) });
  if (contrastRatio(color, ink) < 1.9) return tones(lerpColor(color, pale, 0.34), lerpColor(color, pale, 0.74), color);
  if (contrastRatio(color, pale) < 1.3) return tones(lerpColor(color, ink, 0.14), color, lerpColor(color, ink, 0.55));
  return tones(color, lerpColor(color, pale, 0.5), lerpColor(color, ink, 0.5));
}

function trace(ctx: Ctx, points: readonly Dot[], close = true) {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  if (close) ctx.closePath();
}

function fill(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx, points);
  ctx.fill();
}

const span = (count: number) => Array.from({ length: count + 1 }, (_, i) => i / count);

// ── Tubes ───────────────────────────────────────────────────────────────────

interface Tube {
  /** Half of the tube's length and width. */
  half: number;
  h: number;
  /** Slant of the cut ends. */
  slant: number;
  /** How far the open end turns towards the viewer. */
  open: number;
  ridges: number;
  /** Bend the straight tube, given as distance along and across it. */
  map?: (s: number, y: number) => Dot;
}

/** A ridged tube that opens on its right end. */
function drawTube({ ctx, dough, px }: Piece, { half, h, slant, open, ridges, map = (s, y) => [s, y] }: Tube) {
  const at = (end: number, turn: number, scale = 1): Dot => {
    const y = h * Math.cos(turn) * scale;
    return map(end + slant * y - open * Math.sin(turn) * scale, y);
  };
  const steps = 18;
  const front = span(steps).map((t) => t * Math.PI);
  const along = (y: number, from: number, to: number) => span(steps).map((t): Dot => map(from + (to - from) * t, y));
  const body = [
    ...along(h, -half + slant * h, half + slant * h),
    ...front.map((turn) => at(half, turn)),
    ...along(-h, half - slant * h, -half - slant * h),
    ...[...front].reverse().map((turn) => at(-half, turn)),
  ];
  fill(ctx, dough.mid, body);
  // Shade along the lower side.
  ctx.save();
  ctx.beginPath();
  trace(ctx, body);
  ctx.clip();
  fill(ctx, dough.line, [
    ...along(h * 1.1, -half * 1.6, half * 1.6),
    ...along(h * 0.66, -half * 1.6, half * 1.6).reverse(),
  ]);
  fill(ctx, dough.light, [
    ...along(-h * 0.42, -half * 1.6, half * 1.6),
    ...along(-h * 0.62, -half * 1.6, half * 1.6).reverse(),
  ]);
  if (px > 11) {
    ctx.strokeStyle = dough.deep;
    ctx.lineWidth = Math.max(0.028, 0.75 / px);
    ctx.beginPath();
    for (let i = 1; i < ridges; i++) {
      const turn = (i / ridges) * Math.PI;
      const y = h * Math.cos(turn);
      const bulge = slant * y - open * Math.sin(turn);
      trace(ctx, along(y, -half + bulge, half + bulge), false);
    }
    ctx.stroke();
  }
  ctx.restore();
  const ring = span(steps * 2).map((t) => t * TAU);
  fill(ctx, dough.light, ring.map((turn) => at(half, turn)));
  fill(ctx, dough.deep, ring.map((turn) => at(half, turn, 0.74)));
}

function penne(piece: Piece) {
  drawTube(piece, { half: 0.72, h: 0.27, slant: 0.72, open: 0.1, ridges: 7 });
}

function rigatoni(piece: Piece) {
  drawTube(piece, { half: 0.62, h: 0.44, slant: 0, open: 0.17, ridges: 10 });
}

function elbow(piece: Piece) {
  const radius = 0.52;
  piece.ctx.translate(0, 0.2);
  drawTube(piece, {
    half: 0.98,
    h: 0.29,
    slant: 0,
    open: 0.12,
    ridges: 7,
    map: (s, y) => [Math.sin(s / radius) * (radius - y), -Math.cos(s / radius) * (radius - y)],
  });
}

// ── Folded, twisted and pressed shapes ──────────────────────────────────────

/** Points of a pinked cut from `from` to `to`. */
function pinked(from: Dot, to: Dot, teeth: number, depth: number): Dot[] {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const nx = (to[1] - from[1]) / length;
  const ny = -(to[0] - from[0]) / length;
  return span(teeth * 2).map((t, i) => {
    const out = i % 2 === 0 ? 0 : depth;
    return [from[0] + (to[0] - from[0]) * t + nx * out, from[1] + (to[1] - from[1]) * t + ny * out];
  });
}

function farfalle({ ctx, dough, rand, px }: Piece) {
  const lean = 0.06 + rand() * 0.08;
  const outline = () => {
    ctx.beginPath();
    ctx.moveTo(-0.92, -0.56 + lean);
    ctx.bezierCurveTo(-0.55, -0.6, -0.3, -0.2, 0, -0.19);
    ctx.bezierCurveTo(0.3, -0.2, 0.55, -0.6, 0.92, -0.56 - lean);
    for (const [x, y] of pinked([0.92, -0.56 - lean], [0.92, 0.56 - lean], 7, 0.085)) ctx.lineTo(x, y);
    ctx.bezierCurveTo(0.55, 0.6, 0.3, 0.2, 0, 0.19);
    ctx.bezierCurveTo(-0.3, 0.2, -0.55, 0.6, -0.92, 0.56 + lean);
    for (const [x, y] of pinked([-0.92, 0.56 + lean], [-0.92, -0.56 + lean], 7, 0.085)) ctx.lineTo(x, y);
    ctx.closePath();
  };
  ctx.fillStyle = dough.mid;
  outline();
  ctx.fill();
  ctx.save();
  outline();
  ctx.clip();
  // The wings curl: their lower halves lie in shade, their upper rims catch light.
  for (const side of [-1, 1]) {
    ctx.fillStyle = dough.line;
    ctx.beginPath();
    ctx.moveTo(0, 0.05);
    ctx.bezierCurveTo(side * 0.35, 0.08, side * 0.6, 0.26, side * 1.05, 0.3 - side * lean);
    ctx.lineTo(side * 1.05, 0.7);
    ctx.lineTo(0, 0.4);
    ctx.fill();
    ctx.fillStyle = dough.light;
    ctx.beginPath();
    ctx.moveTo(0, -0.08);
    ctx.bezierCurveTo(side * 0.35, -0.1, side * 0.6, -0.24, side * 1.05, -0.22 - side * lean);
    ctx.lineTo(side * 1.05, -0.4 - side * lean);
    ctx.bezierCurveTo(side * 0.6, -0.4, side * 0.35, -0.12, 0, -0.08);
    ctx.fill();
  }
  ctx.fillStyle = dough.deep;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(-0.44, side * 0.18);
    ctx.quadraticCurveTo(0, side * -0.01, 0.44, side * 0.18);
    ctx.quadraticCurveTo(0, side * 0.13, -0.44, side * 0.18);
    ctx.fill();
  }
  ctx.restore();
  if (px > 24) {
    ctx.strokeStyle = dough.deep;
    ctx.lineWidth = 0.022;
    ctx.beginPath();
    for (const side of [-1, 1]) {
      for (const y of [-0.3, 0.02, 0.34]) {
        ctx.moveTo(side * 0.62, y * 0.72 - side * lean);
        ctx.lineTo(side * 0.8, y - side * lean);
      }
    }
    ctx.stroke();
  }
}

/** Three blades that wind around one axis. Far parts are drawn first. */
function fusilli({ ctx, dough, px }: Piece) {
  const blades = 3;
  const h = 0.36;
  const steps = 54;
  const turns = 1.55;
  const shade = lerpColor(dough.mid, dough.line, 0.6);
  const quads: { z: number; points: Dot[]; color: string; edge: Dot[] | null }[] = [];
  for (let blade = 0; blade < blades; blade++) {
    for (let i = 0; i < steps; i++) {
      const place = (k: number) => {
        const t = k / steps;
        const turn = t * turns * TAU + (blade / blades) * TAU;
        const taper = Math.min(1, 0.55 + Math.min(t, 1 - t) * 6);
        return { x: (t * 2 - 1) * 0.96, y: Math.cos(turn) * h * taper, z: Math.sin(turn) };
      };
      const [a, b] = [place(i), place(i + 1.35)];
      const z = (a.z + b.z) / 2;
      const lean = Math.cos(((i + 0.5) / steps) * turns * TAU + (blade / blades) * TAU);
      const color = z < -0.35 ? dough.deep : lean < -0.1 ? shade : dough.mid;
      quads.push({ z, color, points: [[a.x, 0], [b.x, 0], [b.x, b.y], [a.x, a.y]], edge: z > -0.25 ? [[a.x, a.y], [b.x, b.y]] : null });
    }
  }
  quads.sort((a, b) => a.z - b.z);
  ctx.lineCap = 'round';
  for (const { points, color, edge } of quads) {
    fill(ctx, color, points);
    if (!edge) continue;
    ctx.strokeStyle = dough.light;
    ctx.lineWidth = Math.max(0.085, 1.1 / px);
    ctx.beginPath();
    trace(ctx, edge, false);
    ctx.stroke();
  }
}

function shell({ ctx, dough, px }: Piece) {
  const outline = () => {
    ctx.beginPath();
    ctx.moveTo(-0.94, 0.12);
    ctx.bezierCurveTo(-0.72, -0.5, -0.36, -0.74, 0.04, -0.72);
    ctx.bezierCurveTo(0.48, -0.7, 0.78, -0.42, 0.94, 0.06);
    ctx.bezierCurveTo(0.78, 0.46, 0.4, 0.66, 0, 0.66);
    ctx.bezierCurveTo(-0.42, 0.66, -0.76, 0.48, -0.94, 0.12);
    ctx.closePath();
  };
  ctx.fillStyle = dough.mid;
  outline();
  ctx.fill();
  ctx.save();
  outline();
  ctx.clip();
  ctx.fillStyle = dough.line;
  ctx.beginPath();
  ctx.moveTo(-1, 0.1);
  ctx.quadraticCurveTo(0, 0.86, 1, 0.06);
  ctx.lineTo(1, 1);
  ctx.lineTo(-1, 1);
  ctx.fill();
  if (px > 10) {
    // Ridges run from tip to tip, like lines of longitude.
    ctx.strokeStyle = dough.deep;
    ctx.lineWidth = Math.max(0.03, 0.75 / px);
    ctx.beginPath();
    for (const bend of [-1.16, -0.94, -0.7, -0.46, 0.62, 0.86, 1.08]) {
      ctx.moveTo(-0.95, 0.11);
      ctx.bezierCurveTo(-0.6, bend * 0.86, 0.6, bend * 0.86, 0.95, 0.06);
    }
    ctx.stroke();
  }
  ctx.restore();
  // The mouth, with one lip rolled over the other.
  ctx.fillStyle = dough.deep;
  ctx.beginPath();
  ctx.moveTo(-0.84, 0.11);
  ctx.bezierCurveTo(-0.4, -0.16, 0.42, -0.2, 0.84, 0.06);
  ctx.bezierCurveTo(0.44, 0.3, -0.4, 0.36, -0.84, 0.11);
  ctx.fill();
  ctx.strokeStyle = dough.light;
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.1;
  ctx.beginPath();
  ctx.moveTo(-0.84, 0.1);
  ctx.bezierCurveTo(-0.4, -0.17, 0.42, -0.21, 0.84, 0.05);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-0.8, 0.13);
  ctx.bezierCurveTo(-0.4, 0.36, 0.44, 0.31, 0.8, 0.09);
  ctx.stroke();
}

function wheel({ ctx, dough, bg, px }: Piece) {
  const spokes = 6;
  const rim = (dy: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    const notches = px > 14 ? 22 : 0;
    const steps = notches ? notches * 4 : 48;
    for (let i = 0; i < steps; i++) {
      const turn = (i / steps) * TAU;
      const r = 0.86 + (notches ? 0.022 * Math.cos(turn * notches) : 0);
      ctx.lineTo(Math.cos(turn) * r, Math.sin(turn) * r + dy);
    }
    ctx.closePath();
    // Six openings between the spokes.
    for (let i = 0; i < spokes; i++) {
      const from = ((i + 0.17) / spokes) * TAU;
      const to = ((i + 0.83) / spokes) * TAU;
      const inner = ((i + 0.3) / spokes) * TAU;
      const innerTo = ((i + 0.7) / spokes) * TAU;
      ctx.moveTo(Math.cos(from) * 0.63, Math.sin(from) * 0.63 + dy);
      ctx.arc(0, dy, 0.63, from, to);
      ctx.quadraticCurveTo(Math.cos(to) * 0.42, Math.sin(to) * 0.42 + dy, Math.cos(innerTo) * 0.33, Math.sin(innerTo) * 0.33 + dy);
      ctx.arc(0, dy, 0.33, innerTo, inner, true);
      ctx.quadraticCurveTo(Math.cos(from) * 0.42, Math.sin(from) * 0.42 + dy, Math.cos(from) * 0.63, Math.sin(from) * 0.63 + dy);
      ctx.closePath();
    }
    ctx.fill('evenodd');
  };
  rim(0.09, dough.deep);
  rim(-0.03, dough.mid);
  ctx.strokeStyle = dough.light;
  ctx.lineWidth = 0.06;
  ctx.beginPath();
  ctx.arc(0, -0.03, 0.745, 0, TAU);
  ctx.stroke();
  for (const [color, r, y] of [[dough.light, 0.2, -0.03], [dough.deep, 0.13, -0.03], [bg, 0.09, 0]] as const) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(0, y, r, 0, TAU);
    ctx.fill();
  }
}

/** A flat noodle with two ruffled edges. */
function ruffledRibbon({ ctx, dough, rand, px }: Piece) {
  const bend = 0.26 + rand() * 0.16;
  const flip = rand() < 0.5 ? -1 : 1;
  const steps = 84;
  const waves = 8;
  const spine = (t: number): { x: number; y: number; nx: number; ny: number } => {
    const x = (t * 2 - 1) * 0.93;
    const y = flip * bend * Math.sin((t * 2 - 1) * Math.PI);
    const slope = (flip * bend * Math.cos((t * 2 - 1) * Math.PI) * Math.PI) / 0.93;
    const length = Math.hypot(1, slope);
    return { x, y, nx: -slope / length, ny: 1 / length };
  };
  const side = (offset: number, wave: number, phase = 0) =>
    span(steps).map((t): Dot => {
      const { x, y, nx, ny } = spine(t);
      const out = offset + wave * Math.sin(t * waves * TAU + phase);
      return [x + nx * out, y + ny * out];
    });
  fill(ctx, dough.deep, [...side(0.25, 0.05, 2.2), ...side(-0.25, 0.05, 2.2).reverse()]);
  fill(ctx, dough.light, [...side(0.245, 0.055), ...side(-0.245, 0.055).reverse()]);
  fill(ctx, dough.mid, [...side(0.14, 0.018), ...side(-0.14, 0.018).reverse()]);
  if (px < 20) return;
  // Small folds from the flat middle out to every wave.
  ctx.strokeStyle = dough.line;
  ctx.lineWidth = 0.022;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let i = 0; i < waves; i++) {
    for (const edge of [-1, 1]) {
      const t = (i + (edge > 0 ? 0.75 : 0.25)) / waves;
      const { x, y, nx, ny } = spine(t);
      ctx.moveTo(x + nx * edge * 0.13, y + ny * edge * 0.13);
      ctx.lineTo(x + nx * edge * 0.23, y + ny * edge * 0.23);
    }
  }
  ctx.stroke();
}

/** Tagliatelle wound into a nest. */
function nest({ ctx, dough, rand, px }: Piece) {
  ctx.fillStyle = dough.deep;
  ctx.beginPath();
  ctx.ellipse(0, 0, 0.84, 0.78, 0, 0, TAU);
  ctx.fill();
  ctx.lineCap = 'round';
  const loops = px > 40 ? 17 : px > 18 ? 12 : 8;
  const wide = px > 40 ? 0.12 : px > 18 ? 0.15 : 0.2;
  for (let i = 0; i < loops; i++) {
    const t = i / (loops - 1);
    const [a, b, c, d] = [rand(), rand(), rand(), rand()];
    const r = 0.86 - t * 0.56 + (a - 0.5) * 0.08;
    const [cx, cy] = [(b - 0.5) * 0.2, (c - 0.5) * 0.2];
    const from = d * TAU;
    const sweep = TAU * (0.62 + a * 0.3);
    for (const [color, width] of [[dough.deep, wide + Math.max(0.05, 1.4 / px)], [i % 3 === 1 ? dough.light : dough.mid, wide]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.ellipse(cx, cy, r, r * (0.82 + b * 0.16), c * Math.PI, from, from + sweep);
      ctx.stroke();
    }
  }
}

function ravioli({ ctx, dough, px }: Piece) {
  const s = 0.68;
  const corners: Dot[] = [[-s, -s], [s, -s], [s, s], [-s, s]];
  const edge = (dy: number) => corners.flatMap((from, i) => pinked(from, corners[(i + 1) % 4], 7, 0.075).map(([x, y]): Dot => [x, y + dy]));
  fill(ctx, dough.deep, edge(0.07));
  fill(ctx, dough.mid, edge(0));
  const pillow = (inset: number, color: string, dx: number, dy: number) => {
    const p = s - inset;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(-p + dx, -p + dy);
    ctx.quadraticCurveTo(dx, -p * 1.12 + dy, p + dx, -p + dy);
    ctx.quadraticCurveTo(p * 1.12 + dx, dy, p + dx, p + dy);
    ctx.quadraticCurveTo(dx, p * 1.12 + dy, -p + dx, p + dy);
    ctx.quadraticCurveTo(-p * 1.12 + dx, dy, -p + dx, -p + dy);
    ctx.fill();
  };
  pillow(0.2, dough.line, 0.025, 0.035);
  pillow(0.225, dough.light, -0.01, -0.015);
  pillow(0.28, dough.mid, 0.03, 0.04);
  if (px < 16) return;
  ctx.strokeStyle = dough.line;
  ctx.lineWidth = Math.max(0.034, 0.8 / px);
  ctx.beginPath();
  for (const [from, to] of [[[-s, -s], [s, -s]], [[s, -s], [s, s]], [[s, s], [-s, s]], [[-s, s], [-s, -s]]] as const) {
    for (let i = 1; i < 10; i++) {
      const x = from[0] + ((to[0] - from[0]) * i) / 10;
      const y = from[1] + ((to[1] - from[1]) * i) / 10;
      ctx.moveTo(x * 0.96, y * 0.96);
      ctx.lineTo(x * 0.83, y * 0.83);
    }
  }
  ctx.stroke();
}

function littleEar({ ctx, dough, px }: Piece) {
  const disc = (x: number, y: number, rx: number, ry: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
    ctx.fill();
  };
  disc(0, 0.06, 0.8, 0.7, dough.deep);
  disc(0, 0, 0.8, 0.68, dough.light);
  disc(0.02, 0.05, 0.62, 0.5, dough.line);
  disc(0.05, 0.12, 0.52, 0.4, dough.mid);
  if (px < 14) return;
  ctx.strokeStyle = dough.line;
  ctx.lineWidth = 0.04;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const [x, y, w] of [[-0.12, 0.02, 0.24], [0.02, 0.14, 0.34], [0.06, 0.26, 0.22]]) {
    ctx.moveTo(x - w / 2, y);
    ctx.quadraticCurveTo(x, y + 0.05, x + w / 2, y);
  }
  ctx.stroke();
}

// ── Small things ────────────────────────────────────────────────────────────

function soupStar({ ctx, dough, bg }: Piece) {
  ctx.beginPath();
  for (let i = 0; i < 12; i++) {
    const r = i % 2 === 0 ? 0.85 : 0.5;
    ctx.lineTo(Math.cos((i / 12) * TAU) * r, Math.sin((i / 12) * TAU) * r);
  }
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.lineWidth = 0.2;
  ctx.strokeStyle = dough.mid;
  ctx.fillStyle = dough.mid;
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.arc(0, 0, 0.2, 0, TAU);
  ctx.fill();
}

function shortTube(piece: Piece) {
  drawTube(piece, { half: 0.4, h: 0.62, slant: 0, open: 0.27, ridges: 7 });
}

function leaf(ctx: Ctx, color: string, shade: string, vein: string, length: number, px: number) {
  ctx.save();
  ctx.scale(length, length);
  const half = (side: number, tone: string) => {
    ctx.fillStyle = tone;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(0.08, side * 0.42, 0.5, side * 0.56, 0.78, side * 0.24);
    ctx.quadraticCurveTo(0.9, side * 0.1, 1.04, 0);
    ctx.quadraticCurveTo(0.5, side * -0.05, 0, 0);
    ctx.fill();
  };
  half(-1, color);
  half(1, shade);
  if (px * length > 12) {
    ctx.strokeStyle = vein;
    ctx.lineWidth = 0.032;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-0.12, 0);
    ctx.quadraticCurveTo(0.5, 0.03, 0.92, 0);
    for (const [x, reach] of [[0.18, 0.24], [0.38, 0.28], [0.58, 0.2]]) {
      for (const side of [-1, 1]) {
        ctx.moveTo(x, 0.01);
        ctx.quadraticCurveTo(x + 0.1, side * reach * 0.5, x + 0.2, side * reach);
      }
    }
    ctx.stroke();
  }
  ctx.restore();
}

/** A top of basil: two pairs of leaves, and small ones in the middle. */
function basil(ctx: Ctx, color: string, shade: string, vein: string, px: number, rand: Rand) {
  for (const [turn, length] of [[0, 0.98], [Math.PI, 0.92], [Math.PI * 0.52, 0.72], [-Math.PI * 0.47, 0.76], [0.9, 0.36], [0.9 + Math.PI, 0.34]]) {
    ctx.save();
    ctx.rotate(turn + (rand() - 0.5) * 0.3);
    ctx.translate(0.03, 0);
    leaf(ctx, color, shade, vein, length, px);
    ctx.restore();
  }
}

const LARGE = [farfalle, nest, rigatoni, shell, fusilli, ruffledRibbon, wheel, ravioli, penne, elbow];
const SLIM = new Set([penne, fusilli]);
const SMALL = [soupStar, shortTube, littleEar];

// scheme-mode: semantic — dough from the palette's warmest colour, a few coloured pieces, green for basil
export const pastaShapeToss: PatternGenerator = {
  name: 'pasta-shape-toss',
  displayName: 'Pasta Shape Toss',
  description:
    'Dry pasta tossed across the table: bow ties, penne, rigatoni, fusilli spirals, shells, wheels, ravioli, ruffled ribbons and tagliatelle nests, with ridges and shading, basil leaves and peppercorns. Italian food.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pastaSize = getParam(options, paramDefs, 'pastaSize');
    const shapeMix = getParam(options, paramDefs, 'shapeMix');
    const herbs = getParam(options, paramDefs, 'herbs');
    const granularity = getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.5);
    const pool = withoutColor(visible.length > 0 ? visible : fgColors, bg);
    const wheat = nearestHue(pool, 42);
    const green = nearestHue(pool, 135);
    const others = withoutColor(withoutColor(pool, wheat), green);
    const tomato = nearestHue(others, 8);
    const plain = doughOf(wheat, pale, ink);
    const egg = doughOf(lerpColor(wheat, pale, 0.28), pale, ink);
    const whole = doughOf(lerpColor(wheat, tomato, 0.34), pale, ink);
    const pepper = contrastingColor(bg, [ink, pale, ...pool], 2);

    const deck = forkRand(rand);
    const order = LARGE.map((draw) => ({ draw, key: deck() })).sort((a, b) => a.key - b.key);
    const shapes = order.slice(0, Math.max(3, Math.round(shapeMix * LARGE.length))).map(({ draw }) => draw);
    const dyed = doughOf(others[Math.floor(deck() * others.length)], pale, ink);

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.175 * pastaSize, jitter: 0.1 },
        { radius: 0.112 * pastaSize, jitter: 0.12 },
        { radius: 0.05 * pastaSize, jitter: 0.2 },
        { radius: 0.0115, jitter: 0.35, fill: 0.42 },
      ],
    });
    ctx.lineJoin = 'round';
    items.forEach(({ x, y, r, rotation, tier, rand: random }) => {
      const [kind, toneRoll, herbRoll, pairRoll] = [random(), random(), random(), random()];
      const dough = toneRoll < 0.42 ? plain : toneRoll < 0.68 ? egg : toneRoll < 0.86 ? whole : dyed;
      const piece: Piece = { ctx, dough, bg, rand: random, px: r };
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rotation);
      ctx.scale(r, r);
      if (tier === 3) {
        if (herbRoll < herbs && r > 1.2) {
          ctx.fillStyle = toneRoll < 0.8 ? pepper : tomato;
          ctx.beginPath();
          ctx.moveTo(0.8, 0.1);
          ctx.quadraticCurveTo(0.6, 0.8, -0.2, 0.7);
          ctx.quadraticCurveTo(-0.9, 0.5, -0.75, -0.2);
          ctx.quadraticCurveTo(-0.4, -0.85, 0.3, -0.7);
          ctx.quadraticCurveTo(0.8, -0.5, 0.8, 0.1);
          ctx.fill();
        }
      } else if (tier > 0 && herbRoll < herbs * 0.42) {
        const shade = contrastRatio(green, ink) < 1.6 ? lerpColor(green, pale, 0.25) : lerpColor(green, ink, 0.3);
        const vein = lerpColor(green, contrastingColor(green, [pale, ink], 1.8), 0.6);
        if (tier === 1) basil(ctx, green, shade, vein, r, random);
        else {
          ctx.translate(-0.95, 0);
          leaf(ctx, green, shade, vein, 1.85, r);
        }
      } else if (tier === 2) {
        SMALL[Math.floor(kind * SMALL.length)](piece);
      } else {
        const draw = shapes[Math.floor(kind * shapes.length)];
        if (SLIM.has(draw)) {
          // Two slim pieces fill one place better than one.
          const lean = (pairRoll - 0.5) * 0.5;
          for (const side of [-1, 1]) {
            ctx.save();
            ctx.translate(side * lean * 0.3, side * 0.42);
            ctx.rotate(lean * side * 0.55 + (side > 0 ? Math.PI : 0));
            ctx.scale(0.88, 0.88);
            draw({ ...piece, px: r * 0.88, dough: side > 0 && pairRoll > 0.5 ? plain : dough });
            ctx.restore();
          }
        } else draw(piece);
      }
      ctx.restore();
    });
  },
};
