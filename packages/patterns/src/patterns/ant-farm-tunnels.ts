import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  enterVisibleFrame,
  forkPlaces,
  forkRand,
  nearestHue,
  tossLayout,
  traceClosedPath,
  withoutColor,
  type Point,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'chambers', label: 'Chambers (few to many)', min: 0.45, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'tunnelWidth', label: 'Tunnel Width', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'antTraffic', label: 'Ant Traffic', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** All sizes are shares of the canvas's short side. */
const SURFACE = 0.185;
const CELL_X = 0.68;
const CELL_Y = 0.35;
const TUNNEL = 0.04;
const ANT = 0.064;
const ANT_STEP = 0.185;
const HILL = 0.06;

type Ctx = CanvasRenderingContext2D;
type Job = 'eggs' | 'seeds' | 'leaves' | 'sleepers' | 'mushrooms' | 'queen';
const JOBS: readonly Job[] = ['eggs', 'seeds', 'sleepers', 'leaves', 'mushrooms', 'eggs', 'seeds'];

interface Room {
  x: number;
  y: number;
  rx: number;
  ry: number;
  job: Job;
  /** A place without a room is only a bend where tunnels meet. */
  open: boolean;
  random: Rand;
}

interface Tunnel {
  path: Point[];
  random: Rand;
  ends: Room[];
}

interface Walker extends Point {
  angle: number;
  /** Distance from the middle of the tunnel to the wall it walks on; 0 above ground. */
  drop: number;
  heading: number;
  rank: number;
  random: Rand;
}

interface AntLook {
  body: string;
  tail: string;
  band: string;
  gap: string;
}

/** Catmull-Rom curve through `points`. */
function smooth(points: readonly Point[], perSegment: number): Point[] {
  const at = (i: number) => points[Math.max(0, Math.min(points.length - 1, i))];
  const result: Point[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    for (let s = 0; s < perSegment; s++) {
      const t = s / perSegment;
      const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
      const spline = (p: number, q: number, r: number, v: number) =>
        0.5 * (2 * q + (r - p) * t + (2 * p - 5 * q + 4 * r - v) * t * t + (3 * q - p - 3 * r + v) * t * t * t);
      result.push({ x: spline(a.x, b.x, c.x, d.x), y: spline(a.y, b.y, c.y, d.y) });
    }
  }
  result.push(points[points.length - 1]);
  return result;
}

/** Outline of a ribbon, always in the same turning direction so overlapping ribbons fill as one shape. */
function ribbon(path: readonly Point[], halfAt: (i: number) => number): Point[] {
  const left: Point[] = [];
  const right: Point[] = [];
  path.forEach((point, i) => {
    const before = path[Math.max(0, i - 1)];
    const after = path[Math.min(path.length - 1, i + 1)];
    const length = Math.hypot(after.x - before.x, after.y - before.y) || 1;
    const nx = (-(after.y - before.y) / length) * halfAt(i);
    const ny = ((after.x - before.x) / length) * halfAt(i);
    left.push({ x: point.x - nx, y: point.y - ny });
    right.push({ x: point.x + nx, y: point.y + ny });
  });
  return [...left, ...right.reverse()];
}

function roomOutline(room: Room): Point[] {
  const random = room.random;
  const count = 14;
  return Array.from({ length: count }, (_, i) => {
    const angle = (i / count) * TAU;
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    const wobble = 0.94 + random() * 0.12;
    const x = Math.sign(c) * Math.abs(c) ** 0.8 * room.rx * wobble;
    const y = s > 0 ? s ** 0.62 * room.ry * 0.86 : s * room.ry * wobble;
    return { x: room.x + x, y: room.y + y };
  });
}

// ── Ants and what they keep ─────────────────────────────────────────────────

/** Side view, walking right. The body runs from -1 to 1 and the feet stand on y = 0.66. */
function drawAnt(ctx: Ctx, look: AntLook, phase: number, options: { tail?: number; asleep?: boolean } = {}) {
  const tail = options.tail ?? 1;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = look.body;
  const hips = [-0.02, 0.1, 0.22];
  const reach = [-0.62, 0.06, 0.66];
  for (const far of [1, 0]) {
    ctx.lineWidth = 0.085;
    ctx.beginPath();
    hips.forEach((hip, i) => {
      const turn = (i + far) % 2 ? Math.PI : 0;
      const step = Math.sin(phase + turn) * 0.15;
      const lift = Math.max(0, Math.cos(phase + turn)) * 0.1;
      const foot = hip + reach[i] + step + far * 0.08;
      ctx.moveTo(hip, 0.02);
      ctx.lineTo(hip + reach[i] * 0.62 + step * 0.4 + (i === 1 ? 0.12 : 0), 0.16 - (i === 1 ? 0 : 0.14));
      ctx.lineTo(foot, 0.62 - lift);
      ctx.lineTo(foot + 0.11, 0.65 - lift);
    });
    ctx.stroke();
  }
  // Feelers
  ctx.lineWidth = 0.07;
  ctx.beginPath();
  for (const spread of [0, 0.17]) {
    ctx.moveTo(0.74, -0.3);
    ctx.lineTo(0.84 - spread, -0.68 - spread * 0.2);
    ctx.lineTo(1.18 - spread, -0.74 - spread * 0.7);
  }
  ctx.stroke();
  // Hind body
  const length = 0.44 * tail;
  const hind = () => {
    ctx.beginPath();
    ctx.ellipse(-0.24 - length, -0.12 - (tail - 1) * 0.06, length, 0.29 * Math.min(1.25, tail ** 0.5), 0.18, 0, TAU);
  };
  hind();
  ctx.fillStyle = look.tail;
  ctx.fill();
  ctx.save();
  hind();
  ctx.clip();
  ctx.strokeStyle = look.band;
  ctx.lineWidth = 0.085;
  const bands = tail > 1.3 ? 5 : 2;
  for (let i = 0; i < bands; i++) {
    const x = -0.24 - length * 2 * ((i + 0.9) / (bands + 0.8));
    ctx.beginPath();
    ctx.moveTo(x + 0.03, -0.62);
    ctx.quadraticCurveTo(x - 0.1, -0.1, x - 0.04, 0.4);
    ctx.stroke();
  }
  ctx.restore();
  // Waist, chest and head
  ctx.fillStyle = look.body;
  ctx.beginPath();
  ctx.arc(-0.2, -0.02, 0.085, 0, TAU);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(0.12, -0.06, 0.255, 0.155, -0.12, 0, TAU);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(0.64, -0.14, 0.265, 0.235, 0.3, 0, TAU);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(0.78, 0.02);
  ctx.lineTo(1.0, 0.0);
  ctx.lineTo(0.9, 0.14);
  ctx.lineTo(0.7, 0.08);
  ctx.fill();
  ctx.fillStyle = look.gap;
  ctx.strokeStyle = look.gap;
  ctx.lineWidth = 0.055;
  ctx.beginPath();
  if (options.asleep) {
    ctx.arc(0.7, -0.22, 0.075, 0.1 * Math.PI, 0.9 * Math.PI);
    ctx.stroke();
  } else {
    ctx.arc(0.7, -0.2, 0.068, 0, TAU);
    ctx.fill();
  }
}

function traceLeaf(ctx: Ctx, length: number, fat = 0.36) {
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(length * 0.45, -length * fat * 1.35, length, 0);
  ctx.quadraticCurveTo(length * 0.45, length * fat * 1.35, 0, 0);
  ctx.closePath();
}

function drawLeaf(ctx: Ctx, length: number, color: string, vein: string) {
  traceLeaf(ctx, length);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = vein;
  ctx.lineWidth = length * 0.045;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(length * 0.06, 0);
  ctx.lineTo(length * 0.86, 0);
  for (const t of [0.32, 0.55]) {
    for (const side of [-1, 1]) {
      ctx.moveTo(length * t, 0);
      ctx.lineTo(length * (t + 0.16), side * length * 0.17);
    }
  }
  ctx.stroke();
}

function drawSeed(ctx: Ctx, kind: number, r: number, color: string, mark: string, gap: string) {
  ctx.fillStyle = color;
  ctx.strokeStyle = gap;
  ctx.lineCap = 'round';
  ctx.lineWidth = r * 0.3;
  ctx.beginPath();
  if (kind < 0.55) {
    ctx.moveTo(0, -r * 1.35);
    ctx.bezierCurveTo(r * 0.5, -r * 0.8, r * 1.0, r * 0.4, r * 0.55, r * 0.95);
    ctx.quadraticCurveTo(0, r * 1.3, -r * 0.55, r * 0.95);
    ctx.bezierCurveTo(-r, r * 0.4, -r * 0.5, -r * 0.8, 0, -r * 1.35);
    ctx.stroke();
    ctx.fill();
    ctx.strokeStyle = mark;
    ctx.lineWidth = r * 0.2;
    ctx.beginPath();
    for (const x of [-0.32, 0.32]) {
      ctx.moveTo(x * r * 0.5, -r * 0.55);
      ctx.lineTo(x * r, r * 0.7);
    }
    ctx.stroke();
  } else {
    ctx.arc(0, r * 0.1, r * 0.95, 0, TAU);
    ctx.stroke();
    ctx.fill();
    ctx.fillStyle = mark;
    ctx.beginPath();
    ctx.arc(-r * 0.28, -r * 0.2, r * 0.24, 0, TAU);
    ctx.fill();
  }
}

/** Places for a heap on the floor, bottom row first. */
function heap(bottom: number, rows: number, step: number, rise: number): Point[] {
  return Array.from({ length: rows }, (_, row) =>
    Array.from({ length: Math.max(0, bottom - row) }, (__, i) => ({ x: (i - (bottom - row - 1) / 2) * step, y: -row * rise })),
  ).flat();
}

interface Colors {
  bg: string;
  ink: string;
  bright: readonly string[];
  green: string;
}

const lookOf = (colors: Colors, random: Rand): AntLook => {
  const accent = colors.bright[Math.floor(random() * colors.bright.length)];
  const tail = random() < 0.6 ? colors.ink : accent;
  return { body: colors.ink, tail, band: contrastingColor(tail, [colors.bg], 1.2), gap: colors.bg };
};

/** What lies on the floor of a room. The origin is the middle of the floor. */
function drawContents(ctx: Ctx, room: Room, colors: Colors, unit: number, ant: number) {
  const { random } = room;
  const { bg, ink, bright, green } = colors;
  const w = room.rx * unit;
  const h = room.ry * unit;
  const color = (i: number) => bright[Math.abs(i) % bright.length];
  const base = Math.floor(random() * 50);
  const flip = random() < 0.5 ? -1 : 1;
  const nurse = (x: number, face: number, scale = 1, extra: { tail?: number; asleep?: boolean } = {}, look = lookOf(colors, random)) => {
    ctx.save();
    ctx.translate(x, -0.62 * ant * scale);
    ctx.scale(face * ant * scale, ant * scale);
    drawAnt(ctx, look, random() * TAU, extra);
    ctx.restore();
  };
  ctx.save();
  ctx.scale(flip, 1);
  if (room.job === 'eggs') {
    const r = h * 0.19;
    const shell = lerpColor(color(base), bg, 0.42);
    const spot = contrastingColor(shell, [bg, color(base)], 1.25);
    for (const { x, y } of heap(5, 3, r * 1.72, r * 1.55)) {
      ctx.save();
      ctx.translate(x - w * 0.34, y - r);
      ctx.rotate((random() - 0.5) * 0.7);
      ctx.beginPath();
      ctx.ellipse(0, 0, r * 0.82, r * 1.08, 0, 0, TAU);
      ctx.fillStyle = shell;
      ctx.strokeStyle = bg;
      ctx.lineWidth = r * 0.3;
      ctx.stroke();
      ctx.fill();
      ctx.fillStyle = spot;
      ctx.beginPath();
      ctx.ellipse(-r * 0.25, -r * 0.35, r * 0.17, r * 0.3, 0.3, 0, TAU);
      ctx.fill();
      ctx.restore();
    }
    nurse(w * 0.54, -1);
  } else if (room.job === 'seeds') {
    const r = h * 0.2;
    for (const { x, y } of heap(5, 4, r * 1.75, r * 1.55)) {
      const pick = Math.floor(random() * bright.length);
      const kind = random();
      const turn = (random() - 0.5) * 0.9;
      ctx.save();
      ctx.translate(x - w * 0.28, y - r);
      ctx.rotate(turn);
      drawSeed(ctx, kind, r, color(pick), contrastingColor(color(pick), [bg, ink], 1.6), bg);
      ctx.restore();
    }
    nurse(w * 0.64, -1, 0.9);
  } else if (room.job === 'leaves') {
    const count = 6;
    for (let i = 0; i < count; i++) {
      const tone = i % 2 ? lerpColor(green, bg, 0.35) : green;
      ctx.save();
      ctx.translate(-w * 0.18 + (random() - 0.5) * w * 0.06, 0);
      ctx.rotate(-Math.PI / 2 + ((i + 0.5) / count - 0.5) * 2.5);
      drawLeaf(ctx, h * (1.22 + random() * 0.14), tone, contrastingColor(tone, [bg, green], 1.25));
      ctx.restore();
    }
    nurse(w * 0.6, -1);
  } else if (room.job === 'sleepers') {
    for (const [i, x] of [-0.45, 0.42].entries()) {
      const cover = color(base + i);
      const trim = contrastingColor(cover, [color(base + i + 1), bg], 1.4);
      const s = h * 0.78;
      ctx.save();
      ctx.translate(x * w, 0);
      // Pillow, sleeping head, striped blanket
      ctx.fillStyle = lerpColor(cover, bg, 0.55);
      ctx.beginPath();
      ctx.ellipse(s * 0.66, -s * 0.16, s * 0.38, s * 0.17, 0, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = ink;
      ctx.lineWidth = s * 0.055;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(s * 0.68, -s * 0.6);
      ctx.lineTo(s * 0.82, -s * 0.86);
      ctx.lineTo(s * 1.06, -s * 0.72);
      ctx.moveTo(s * 0.6, -s * 0.6);
      ctx.lineTo(s * 0.62, -s * 0.94);
      ctx.lineTo(s * 0.86, -s * 0.98);
      ctx.stroke();
      ctx.fillStyle = ink;
      ctx.beginPath();
      ctx.arc(s * 0.6, -s * 0.42, s * 0.27, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = bg;
      ctx.lineWidth = s * 0.06;
      ctx.beginPath();
      ctx.arc(s * 0.7, -s * 0.46, s * 0.085, 0.1 * Math.PI, 0.9 * Math.PI);
      ctx.stroke();
      const blanket = () => {
        ctx.beginPath();
        ctx.moveTo(-s * 0.95, 0);
        ctx.bezierCurveTo(-s * 0.95, -s * 0.72, -s * 0.2, -s * 0.8, s * 0.12, -s * 0.52);
        ctx.quadraticCurveTo(s * 0.5, -s * 0.42, s * 0.52, 0);
        ctx.closePath();
      };
      blanket();
      ctx.fillStyle = cover;
      ctx.strokeStyle = bg;
      ctx.lineWidth = s * 0.1;
      ctx.stroke();
      ctx.fill();
      ctx.save();
      blanket();
      ctx.clip();
      ctx.strokeStyle = trim;
      ctx.lineWidth = s * 0.13;
      ctx.beginPath();
      for (const t of [-0.62, -0.26, 0.1]) {
        ctx.moveTo(s * (t - 0.12), -s * 0.9);
        ctx.quadraticCurveTo(s * (t + 0.1), -s * 0.4, s * (t + 0.02), s * 0.1);
      }
      ctx.stroke();
      ctx.restore();
      ctx.restore();
    }
  } else if (room.job === 'mushrooms') {
    const caps = [[-0.72, 0.86, 0.34], [-0.28, 1.26, 0.45], [0.12, 0.72, 0.28]];
    caps.forEach(([x, tall, r], i) => {
      const cap = color(base + (i % 2));
      const top = -h * tall;
      const half = h * r * 1.15;
      ctx.fillStyle = lerpColor(cap, bg, 0.6);
      ctx.beginPath();
      ctx.moveTo(x * w - half * 0.2, top);
      ctx.quadraticCurveTo(x * w - half * 0.16, -h * 0.2, x * w - half * 0.34, 0);
      ctx.lineTo(x * w + half * 0.34, 0);
      ctx.quadraticCurveTo(x * w + half * 0.16, -h * 0.2, x * w + half * 0.2, top);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(x * w - half, top + half * 0.28);
      ctx.bezierCurveTo(x * w - half * 0.95, top - half * 0.95, x * w + half * 0.95, top - half * 0.95, x * w + half, top + half * 0.28);
      ctx.quadraticCurveTo(x * w, top + half * 0.52, x * w - half, top + half * 0.28);
      ctx.fillStyle = cap;
      ctx.fill();
      ctx.fillStyle = contrastingColor(cap, [bg], 1.2);
      ctx.beginPath();
      for (const [dx, dy, size] of [[-0.45, -0.05, 0.12], [0.02, -0.28, 0.16], [0.46, 0.0, 0.11]]) {
        ctx.moveTo(x * w + dx * half + size * half, top + dy * half);
        ctx.arc(x * w + dx * half, top + dy * half, size * half, 0, TAU);
      }
      ctx.fill();
    });
    nurse(w * 0.7, -1, 0.95);
  } else {
    const robe = color(base);
    const trim = contrastingColor(robe, [color(base + 1), bg], 1.4);
    // Cushion
    ctx.fillStyle = lerpColor(color(base + 2), bg, 0.35);
    ctx.beginPath();
    ctx.ellipse(-w * 0.02, -h * 0.04, w * 0.78, h * 0.15, 0, 0, TAU);
    ctx.fill();
    const scale = (h * 0.92) / ant;
    ctx.save();
    ctx.translate(w * 0.14, -h * 0.08);
    nurse(0, 1, scale, { tail: 1.75 }, { body: ink, tail: robe, band: trim, gap: bg });
    // Crown
    const s = ant * scale;
    ctx.translate(0.6 * s, -1.0 * s);
    ctx.rotate(-0.08);
    ctx.fillStyle = contrastingColor(bg, [nearestHue(bright, 45)], 1.2);
    ctx.beginPath();
    ctx.moveTo(-0.24 * s, 0.04 * s);
    ctx.lineTo(-0.29 * s, -0.3 * s);
    ctx.lineTo(-0.12 * s, -0.14 * s);
    ctx.lineTo(0, -0.38 * s);
    ctx.lineTo(0.12 * s, -0.14 * s);
    ctx.lineTo(0.29 * s, -0.3 * s);
    ctx.lineTo(0.24 * s, 0.04 * s);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

// scheme-mode: semantic — bg sky and hollows, three foregrounds for soil, the greenest for grass, the strongest for ants
export const antFarmTunnels: PatternGenerator = {
  name: 'ant-farm-tunnels',
  displayName: 'Ant Farm Tunnels',
  description:
    'A cut through an ant hill: winding tunnels join nurseries, seed stores, bedrooms and the queen\'s hall under a strip of grass, busy with marching ants. Underground, soil, insects.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const chambers = getParam(options, paramDefs, 'chambers');
    const tunnelWidth = getParam(options, paramDefs, 'tunnelWidth');
    const antTraffic = getParam(options, paramDefs, 'antTraffic');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const place = forkPlaces(rand);
    const oversample = getOversampleScale(options);

    // ── Colours
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : fgColors;
    const byContrast = [...new Set(pool)].sort((a, b) => contrastRatio(a, bg) - contrastRatio(b, bg));
    const ink = byContrast[byContrast.length - 1];
    const green = nearestHue(withoutColor(pool, ink), 125);
    const earths = byContrast.filter((color) => color !== ink && color !== green);
    const soils =
      earths.length >= 3
        ? (() => {
            const drop = Math.floor(whole() * (earths.length - 2));
            const second = drop + 1 + Math.floor(whole() * (earths.length - drop - 2));
            return [earths[drop], earths[second], earths[earths.length - 1]];
          })()
        : [0.62, 0.42, 0.2].map((t, i) => lerpColor(earths[i % Math.max(1, earths.length)] ?? ink, bg, t));
    const colors: Colors = { bg, ink, green, bright: withoutColor(pool, ink) };

    // ── Frame
    const { width, height } = enterVisibleFrame(ctx, options);
    const marginX = ((oversample - 1) * width) / 2;
    const marginY = ((oversample - 1) * height) / 2;
    const unit = Math.min(width, height) / granularity;
    const left = -marginX / unit - 0.2;
    const right = (width + marginX) / unit + 0.2;
    const bottom = (height + marginY) / unit + 0.2;
    const slide = whole() * 9;
    const hill = whole() * TAU;
    const surface = (x: number) =>
      SURFACE + Math.sin((x - width / unit / 2) * 2.1 + hill) * 0.022 + Math.sin((x - width / unit / 2) * 4.7 + hill * 2) * 0.008;
    const seams = [0.4 + whole() * 0.05, 0.7 + whole() * 0.05].map((share, i) => {
      const [a, b] = [whole() * TAU, whole() * TAU];
      return (x: number) =>
        (share * height) / unit + Math.sin(x * (1.7 + i * 0.5) + a) * 0.04 + Math.sin(x * 4.1 + b) * 0.012;
    });
    const layerAt = (x: number, y: number) => (y < seams[0](x) ? 0 : y < seams[1](x) ? 1 : 2);

    ctx.scale(unit, unit);

    // ── Rooms and tunnels
    const middle = width / unit / 2;
    const rooms = new Map<string, Room>();
    const roomAt = (col: number, row: number): Room => {
      const key = `${col},${row}`;
      const known = rooms.get(key);
      if (known) return known;
      const random = place(1, col, row);
      const x = middle + (col + (row & 1) * 0.5 + (random() - 0.5) * 0.26) * CELL_X + (slide % CELL_X);
      const y = SURFACE + 0.205 + (row + (random() - 0.5) * 0.22) * CELL_Y;
      const royal = random() < 0.16;
      const size = royal ? 1.18 : 0.84 + random() * 0.24;
      const open = random() < chambers || (((col + row * 2) % 3) + 3) % 3 === 0;
      const job = royal ? 'queen' : JOBS[(((col * 3 + row * 2 + Math.floor(random() * 2)) % JOBS.length) + JOBS.length) % JOBS.length];
      const room: Room = { x, y, rx: 0.192 * size, ry: 0.108 * size, job, open, random };
      rooms.set(key, room);
      return room;
    };
    const tunnels: Tunnel[] = [];
    const dig = (a: Point, b: Point, random: Rand, ends: Room[], shaft: Point[] = []) => {
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      const [nx, ny] = [-(b.y - a.y) / length, (b.x - a.x) / length];
      const swing = (random() < 0.5 ? 1 : -1) * (0.035 + random() * 0.035);
      const bends = [0.28, 0.55, 0.8].map((t, i) => ({
        x: a.x + (b.x - a.x) * t + nx * swing * (i % 2 ? -1 : 1),
        y: a.y + (b.y - a.y) * t + ny * swing * (i % 2 ? -1 : 1),
      }));
      tunnels.push({ path: smooth([...shaft, a, ...bends, b], 7), random, ends });
    };
    const cols = [Math.floor((left - middle - (slide % CELL_X)) / CELL_X) - 1, Math.ceil((right - middle - (slide % CELL_X)) / CELL_X) + 1];
    const lastRow = Math.ceil((bottom - SURFACE) / CELL_Y);
    const doors: Point[] = [];
    for (let row = 0; row <= lastRow; row++) {
      for (let col = cols[0]; col <= cols[1]; col++) {
        const room = roomAt(col, row);
        const random = place(2, col, row);
        const [across, up, both] = [random(), random(), random()];
        if (across < 0.42) dig(room, roomAt(col + 1, row), place(3, col, row), [room, roomAt(col + 1, row)]);
        if (row === 0) {
          if (up < 0.6 || col % 2 === 0) {
            const x = room.x + (both - 0.5) * 0.22;
            const door = { x, y: surface(x) - HILL - 0.015 };
            doors.push(door);
            dig({ x, y: surface(x) + 0.035 }, room, place(4, col, row), [room], [door]);
          }
          continue;
        }
        const above = [roomAt(col - ((row & 1) ^ 1), row - 1), roomAt(col - ((row & 1) ^ 1) + 1, row - 1)];
        const first = up < 0.5 ? 0 : 1;
        dig(above[first], room, place(5, col, row), [room, above[first]]);
        if (both < 0.3) dig(above[1 - first], room, place(6, col, row), [room, above[1 - first]]);
      }
    }
    const open = [...rooms.values()].filter((room) => room.open);

    // ── Soil, with a little hill around every door
    const ground = (x: number) =>
      surface(x) - doors.reduce((rise, door) => Math.max(rise, HILL * Math.exp(-(((door.x - x) / 0.1) ** 2))), 0);
    const traceSoil = (top: (x: number) => number) => {
      ctx.beginPath();
      ctx.moveTo(left, bottom);
      for (let x = left; x < right + 0.03; x += 0.02) ctx.lineTo(x, top(x));
      ctx.lineTo(right + 0.03, bottom);
    };
    for (const [layer, top] of [ground, ...seams].entries()) {
      ctx.fillStyle = soils[layer];
      traceSoil(top);
      ctx.fill();
    }

    // Keep stones and roots away from hollows: look up tunnel points by cell.
    const CELL = 0.12;
    const hollow = new Map<string, Point[]>();
    for (const { path } of tunnels) {
      for (const point of path) {
        const key = `${Math.floor(point.x / CELL)},${Math.floor(point.y / CELL)}`;
        const cell = hollow.get(key);
        if (cell) cell.push(point);
        else hollow.set(key, [point]);
      }
    }
    const isSolid = (x: number, y: number, r: number) => {
      const near = TUNNEL * tunnelWidth + r + 0.006;
      for (let cy = Math.floor(y / CELL) - 1; cy <= Math.floor(y / CELL) + 1; cy++) {
        for (let cx = Math.floor(x / CELL) - 1; cx <= Math.floor(x / CELL) + 1; cx++) {
          for (const point of hollow.get(`${cx},${cy}`) ?? []) {
            if (Math.hypot(point.x - x, point.y - y) < near) return false;
          }
        }
      }
      return open.every((room) => Math.hypot((room.x - x) / (room.rx + r), (room.y - y) / (room.ry + r)) > 1.06);
    };

    // ── Stones, pebbles and roots in the soil
    const stones = tossLayout(rand, {
      width: width * oversample,
      height: height * oversample,
      granularity: granularity * oversample,
      gap: 0.02,
      tiers: [
        { radius: 0.05, jitter: 0.25, fill: 0.8 },
        { radius: 0.022, jitter: 0.3, fill: 0.7 },
        { radius: 0.008, jitter: 0.3, fill: 0.5 },
      ],
      accept: (px, py, pr) => {
        const [x, y, r] = [(px - marginX) / unit, (py - marginY) / unit, pr / unit];
        return y - r > surface(x) + 0.03 && isSolid(x, y, r);
      },
    });
    for (let i = Math.floor(left / 0.42); i <= right / 0.42; i++) {
      const random = place(7, i);
      const x = (i + random() * 0.7) * 0.42;
      if (doors.some((door) => Math.abs(door.x - x) < 0.1)) continue;
      const length = 0.13 + random() * 0.15;
      const lean = (random() - 0.5) * 0.14;
      const color = lerpColor(soils[0], contrastingColor(soils[0], [bg, ink], 1.35), 0.55);
      ctx.fillStyle = color;
      const root = (from: Point, to: Point, bend: number, thick: number) => {
        const path = smooth([from, { x: (from.x + to.x) / 2 + bend, y: (from.y + to.y) / 2 }, to], 6);
        ctx.beginPath();
        traceClosedPath(ctx, ribbon(path, (step) => thick * (1 - (step / (path.length - 1)) * 0.92)));
        ctx.fill();
        return path;
      };
      const start = { x, y: ground(x) - 0.004 };
      const main = root(start, { x: x + lean, y: start.y + length }, (random() - 0.5) * 0.06, 0.013);
      for (const [step, side] of [[3, -1], [5, 1], [8, -1]] as const) {
        const from = main[step];
        const reach = 0.04 + random() * 0.05;
        root(from, { x: from.x + side * reach, y: from.y + reach * (0.7 + random() * 0.6) }, side * 0.012, 0.0065);
      }
    }
    for (const stone of stones) {
      const [x, y, r] = [(stone.x - marginX) / unit, (stone.y - marginY) / unit, stone.r / unit];
      const soil = soils[layerAt(x, y)];
      const pale = lerpColor(soil, contrastingColor(soil, [bg, ink], 1.3), stone.tier === 2 ? 0.45 : 0.3);
      const dark = lerpColor(soil, contrastingColor(soil, [ink, bg], 1.3), 0.3);
      ctx.fillStyle = stone.tier === 2 || stone.rand() < 0.62 ? pale : dark;
      ctx.beginPath();
      if (stone.tier === 2) {
        ctx.arc(x, y, r, 0, TAU);
        ctx.fill();
        continue;
      }
      const corners = 7;
      const flat = 0.62 + stone.rand() * 0.2;
      traceClosedPath(
        ctx,
        Array.from({ length: corners }, (_, i) => {
          const angle = stone.rotation + ((i + (stone.rand() - 0.5) * 0.4) / corners) * TAU;
          return { x: x + Math.cos(angle) * r, y: y + Math.sin(angle) * r * flat };
        }),
      );
      ctx.fill();
      if (stone.tier === 0) {
        ctx.strokeStyle = soil;
        ctx.lineWidth = r * 0.12;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x - r * 0.45, y - r * 0.05);
        ctx.quadraticCurveTo(x - r * 0.1, y - r * 0.35, x + r * 0.4, y - r * 0.18);
        ctx.moveTo(x - r * 0.1, y + r * 0.2);
        ctx.quadraticCurveTo(x + r * 0.15, y + r * 0.08, x + r * 0.42, y + r * 0.16);
        ctx.stroke();
      }
    }

    // ── Hollows
    const half = TUNNEL * tunnelWidth;
    const area = (points: readonly Point[]) =>
      points.reduce((sum, a, i) => sum + a.x * points[(i + 1) % points.length].y - points[(i + 1) % points.length].x * a.y, 0);
    // In a tight bend the inner side of a ribbon folds over itself and would leave crumbs of soil.
    const elbows = tunnels.flatMap(({ path }) =>
      path.filter((point, i) => {
        if (i === 0 || i === path.length - 1) return false;
        const [a, b] = [path[i - 1], path[i + 1]];
        const [ux, uy, vx, vy] = [point.x - a.x, point.y - a.y, b.x - point.x, b.y - point.y];
        const turn = Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy));
        return Math.hypot(ux, uy) < turn * half * 1.8;
      }),
    );
    const outlines = new Map(open.map((room) => [room, roomOutline(room)]));
    const wobbles = tunnels.map(({ random }) => [random() * TAU, 0.6 + random() * 0.5]);
    /** One path around every room and tunnel, `rim` wider than the hollow itself. */
    const traceHollows = (rim: number) => {
      ctx.beginPath();
      const circle = (x: number, y: number, r: number) => {
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, TAU);
      };
      for (const room of rooms.values()) {
        const outline = outlines.get(room);
        if (!outline) circle(room.x, room.y, half * 1.2 + rim);
        else {
          const [sx, sy] = [1 + rim / room.rx, 1 + rim / room.ry];
          traceClosedPath(ctx, outline.map(({ x, y }) => ({ x: room.x + (x - room.x) * sx, y: room.y + (y - room.y) * sy })));
        }
      }
      tunnels.forEach(({ path }, i) => {
        const [start, rate] = wobbles[i];
        const shape = ribbon(path, (step) => half * (1 + Math.sin(start + step * rate) * 0.13) + rim);
        traceClosedPath(ctx, area(shape) < 0 ? shape.reverse() : shape);
      });
      for (const { x, y } of elbows) circle(x, y, half + rim);
    };
    ctx.save();
    traceSoil(ground);
    ctx.clip();
    traceHollows(0.013);
    ctx.globalAlpha = 0.28;
    ctx.fillStyle = ink;
    ctx.fill();
    ctx.restore();
    traceHollows(0);
    ctx.fillStyle = bg;
    ctx.fill();

    // ── Ants in the tunnels, feet on the lower wall
    const ant = ANT * Math.min(1.12, 0.62 + 0.38 * tunnelWidth);
    const walkers: Walker[] = [];
    for (const { path, random, ends } of tunnels) {
      const heading = random() < 0.5 ? 1 : -1;
      const lengths = [0];
      for (let i = 1; i < path.length; i++) lengths.push(lengths[i - 1] + Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y));
      const total = lengths[lengths.length - 1];
      const slots = Math.floor(total / ANT_STEP) + 1;
      for (let slot = 0; slot < slots; slot++) {
        const [chance, shift, rank] = [random(), random(), random()];
        const own = forkRand(random);
        const at = ((slot + 0.5) / slots) * total + (shift - 0.5) * 0.03;
        const index = Math.max(1, lengths.findIndex((value) => value >= at));
        const t = (at - lengths[index - 1]) / (lengths[index] - lengths[index - 1]);
        const x = path[index - 1].x + (path[index].x - path[index - 1].x) * t;
        const y = path[index - 1].y + (path[index].y - path[index - 1].y) * t;
        if (chance > antTraffic || y < surface(x) + 0.05) continue;
        if (ends.some((room) => room.open && Math.hypot((room.x - x) / (room.rx + ant * 1.05), (room.y - y) / (room.ry + ant * 0.75)) < 1)) continue;
        const [dx, dy] = [path[index].x - path[index - 1].x, path[index].y - path[index - 1].y];
        const flat = Math.atan2(dy, dx);
        const angle = Math.cos(flat) < 0 ? flat + Math.PI : flat;
        walkers.push({ x, y, angle, drop: TUNNEL * tunnelWidth * 0.94, heading, rank, random: own });
      }
    }
    for (let i = Math.floor(left / 0.27); i <= right / 0.27; i++) {
      const random = place(9, i);
      const x = (i + 0.2 + random() * 0.6) * 0.27;
      const [chance, rank] = [random(), random()];
      if (chance > antTraffic * 0.75 || doors.some((door) => Math.abs(door.x - x) < 0.09)) continue;
      const angle = Math.atan2(ground(x + 0.04) - ground(x - 0.04), 0.08);
      walkers.push({ x, y: ground(x) + 0.004, angle, drop: 0, heading: random() < 0.5 ? 1 : -1, rank, random });
    }
    const drawWalker = ({ x, y, angle, drop, heading, random }: Walker) => {
      const look = lookOf(colors, random);
      const [phase, load, pick] = [random(), random(), random()];
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      ctx.translate(0, drop - 0.66 * ant);
      ctx.scale(heading * ant, ant);
      drawAnt(ctx, look, phase * TAU);
      if (load < 0.45) {
        // A piece of leaf or a seed held high
        const color = colors.bright[Math.floor(pick * colors.bright.length)];
        ctx.translate(0.98, -0.08);
        if (load < 0.25) {
          ctx.rotate(-0.9);
          drawLeaf(ctx, 0.85, green, contrastingColor(green, [bg], 1.2));
        } else drawSeed(ctx, 1, 0.24, color, contrastingColor(color, [bg], 1.2), bg);
      }
      ctx.restore();
    };
    // Where two ants would overlap, the one with the higher rank stays.
    const crowd = walkers.filter((a) =>
      walkers.every((b) => a === b || b.rank < a.rank || Math.hypot(a.x - b.x, a.y - b.y) > ant * 2.1),
    );
    for (const walker of crowd) if (walker.drop > 0) drawWalker(walker);

    // ── Rooms
    for (const room of open) {
      ctx.save();
      ctx.translate(room.x, room.y + room.ry * 0.8);
      drawContents(ctx, room, colors, 1, ant);
      ctx.restore();
    }

    // ── Grass, flowers and the ants above ground
    const nearDoor = (x: number, reach: number) => doors.some((door) => Math.abs(door.x - x) < reach);
    const TUFT = 0.034;
    for (let i = Math.floor(left / TUFT); i <= right / TUFT; i++) {
      const random = place(8, i);
      const x = (i + random()) * TUFT;
      const [tall, lean, tone, bloom, tint] = Array.from({ length: 5 }, random);
      if (nearDoor(x, TUNNEL * tunnelWidth + 0.03)) continue;
      const y = ground(x) + 0.008;
      if (bloom < 0.13) {
        const top = { x: x + (lean - 0.5) * 0.03, y: y - 0.085 - tall * 0.045 };
        const petal = colors.bright[Math.floor(tint * colors.bright.length)];
        ctx.strokeStyle = green;
        ctx.lineWidth = 0.006;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x, (y + top.y) / 2, top.x, top.y);
        ctx.stroke();
        ctx.fillStyle = petal === green ? nearestHue(colors.bright, 350) : petal;
        ctx.beginPath();
        for (let p = 0; p < 6; p++) {
          const angle = (p / 6) * TAU + tint * 3;
          ctx.moveTo(top.x, top.y);
          ctx.ellipse(top.x + Math.cos(angle) * 0.014, top.y + Math.sin(angle) * 0.014, 0.012, 0.0075, angle, 0, TAU);
        }
        ctx.fill();
        ctx.fillStyle = contrastingColor(petal, [nearestHue(colors.bright, 48), bg], 1.3);
        ctx.beginPath();
        ctx.arc(top.x, top.y, 0.0075, 0, TAU);
        ctx.fill();
        continue;
      }
      ctx.fillStyle = tone < 0.65 ? green : lerpColor(green, bg, 0.35);
      ctx.beginPath();
      for (const [dx, scale] of [[-0.011, 0.75], [0, 1], [0.012, 0.65]]) {
        const h = (0.03 + tall * 0.042) * scale;
        const tip = x + dx * 2.2 + (lean - 0.5) * 0.03;
        ctx.moveTo(x + dx - 0.0055, y);
        ctx.quadraticCurveTo(x + dx - 0.004, y - h * 0.6, tip, y - h);
        ctx.quadraticCurveTo(x + dx + 0.007, y - h * 0.55, x + dx + 0.0055, y);
      }
      ctx.fill();
    }
    for (const walker of crowd) if (walker.drop === 0) drawWalker(walker);
    ctx.restore();
  },
};
