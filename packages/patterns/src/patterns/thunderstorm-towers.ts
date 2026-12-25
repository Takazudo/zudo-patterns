import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { enterVisibleFrame, forkPlaces, nearestHue, withoutColor, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cloudSize', label: 'Cloud Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bolts', label: 'Lightning Bolts', min: 1, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'rain', label: 'Rain', min: 0.25, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fill();
}

function disc(ctx: Ctx, color: string, x: number, y: number, r: number) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

interface Sky {
  /** Cloud colours from the shadow side to the light side. */
  ramp: (t: number) => string;
  flash: string;
  haze: string;
  rain: string;
}

interface Storm {
  x: number;
  /** Height of the flat cloud base. */
  y: number;
  /** Height of a storm; low clouds stay below half of it. */
  size: number;
  /** 0 is close, 1 is on the horizon. */
  far: number;
  /** Height of the ground under it. */
  ground: number;
  /** A low cloud has no anvil and no lightning. */
  kind: 'storm' | 'low';
  /** -1 or 1: the way the wind blows, the same for the whole picture. */
  wind: number;
  /** One of many copies: it grows into a long bank that joins its neighbours. */
  bank: boolean;
  /** Its rain does not reach the ground. */
  aloft: boolean;
  own: readonly number[];
  random: Rand;
}

// ── Cloud: base on y = 0, highest tower about 1 high ────────────────────────

interface Tower {
  x: number;
  half: number;
  high: number;
  main: boolean;
}

/**
 * Three to five joined towers, more in a bank. A storm climbs in steps against the wind up to its main tower;
 * a low cloud has none that stands out.
 */
function towersOf({ kind, own, wind, bank }: Storm): Tower[] {
  const vary = (i: number) => mix(0.86, 1.14, own[i]);
  if (kind === 'low') {
    const count = 3 + Math.floor(own[0] * 3) + (bank ? 2 : 0);
    const long = bank ? 2.1 : 1.5;
    return Array.from({ length: count }, (_, i) => ({
      x: ((i + 0.5) / count - 0.5) * long + (own[i + 1] - 0.5) * 0.1,
      half: ((long * 0.75) / count) * vary(i + 4),
      high: mix(0.24, 0.5, own[i + 6]) * (i === 0 || i === count - 1 ? 0.7 : 1),
      main: false,
    }));
  }
  const [before, after] = bank ? [4, 2] : pick([[2, 1], [2, 2], [3, 1]] as const, own[0]);
  const towers: Tower[] = [{ x: 0, half: 0.34 * vary(1), high: 0.97, main: true }];
  for (let i = 0; i < before; i++) towers.push({ x: -wind * (0.42 + i * 0.35) * mix(0.95, 1.08, own[i + 2]), half: [0.29, 0.27, 0.25, 0.2][i] * vary(i + 4), high: [0.7, 0.52, 0.39, 0.26][i] * vary(i + 6), main: false });
  for (let i = 0; i < after; i++) towers.push({ x: wind * (0.44 + i * 0.36) * mix(0.95, 1.08, own[i + 8]), half: [0.3, 0.24][i] * vary(i + 9), high: [0.5, 0.29][i] * vary(i + 10), main: false });
  return towers;
}

function drawCloud(ctx: Ctx, storm: Storm, sky: Sky, sun: number) {
  const { x, y, size, far, own, random, kind, wind } = storm;
  const lit = 1 - far * 0.45;
  const tone = (t: number, flash = 0) => {
    const color = lerpColor(sky.ramp(clamp01(t)), sky.haze, far * 0.55);
    return flash > 0 ? lerpColor(color, sky.flash, Math.min(0.92, flash)) : color;
  };
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size, size);

  // The flashes light different towers, never one whole column.
  const flashes = [
    { x: wind * mix(0.06, 0.24, own[11]), y: -0.18, r: 0.36 },
    { x: -wind * mix(0.3, 0.44, own[12]), y: -mix(0.38, 0.52, own[13]), r: 0.25 },
    { x: -wind * mix(0.66, 0.84, own[14]), y: -0.15, r: 0.2 },
  ].slice(0, kind === 'low' ? 0 : 3);
  const flashAt = (px: number, py: number) =>
    flashes.reduce((sum, { x: fx, y: fy, r }) => sum + 1.5 * clamp01(1 - Math.hypot(px - fx, (py - fy) * 1.1) / r) ** 1.1, 0) * lit;

  const towers = towersOf(storm);
  const left = Math.min(...towers.map((tower) => tower.x - tower.half));
  const right = Math.max(...towers.map((tower) => tower.x + tower.half));

  // One lobe: a ball with a shadow side, a middle tone and a lit cap.
  const lobe = (px: number, py: number, r: number, tower: Tower, level = py) => {
    const flash = flashAt(px, py);
    const across = ((px - left) / (right - left)) * 2 - 1;
    const side = clamp01(0.5 + ((px - tower.x) / tower.half) * sun * 0.36 + across * sun * 0.24);
    const base = 0.02 + 0.32 * side - 0.22 * level;
    disc(ctx, tone(base, flash * 0.5), px, py, r);
    ctx.save();
    ctx.beginPath();
    ctx.arc(px, py, r, 0, TAU);
    ctx.clip();
    disc(ctx, tone(base + 0.17, flash * 0.8), px + sun * r * 0.2, py - r * 0.22, r * 0.94);
    disc(ctx, tone(base + 0.18 + 0.34 * side, flash), px + sun * r * 0.42, py - r * 0.46, r * 0.8);
    ctx.restore();
  };

  // ── Anvil: the wind drags it far to one side and combs its end into streaks ──
  const sheet = -0.88;
  if (kind === 'storm') {
    const [stub, long] = [towers[0].half * 0.78 + mix(0.08, 0.17, own[15]), mix(1.5, 1.95, own[16])];
    const at = (u: number) => u * wind;
    /** Lower edge of the sheet, `u` from the main tower along the wind. */
    const under = (u: number) => sheet + 0.026 + 0.29 * clamp01(1 - u / long) ** 1.5;
    const slab = () => {
      ctx.beginPath();
      ctx.moveTo(at(-stub), sheet + 0.05);
      ctx.quadraticCurveTo(at(-stub * 0.8), sheet - 0.004, at(-stub * 0.2), sheet);
      ctx.lineTo(at(long * 0.55), sheet + 0.004);
      ctx.quadraticCurveTo(at(long * 0.8), sheet + 0.008, at(long), sheet + 0.026);
      const scallops = 12;
      for (let i = 1; i <= scallops; i++) {
        const [a, b] = [mix(long, 0.1, (i - 1) / scallops), mix(long, 0.1, i / scallops)];
        ctx.quadraticCurveTo(at((a + b) / 2), (under(a) + under(b)) / 2 + 0.05 * (1 - a / long) ** 0.7, at(b), under(b));
      }
      ctx.quadraticCurveTo(at(-stub * 0.55), sheet + 0.17, at(-stub), sheet + 0.05);
      ctx.closePath();
    };
    const streak = (u: number, py: number, span: number, thick: number, color: string) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(at(u), py);
      ctx.quadraticCurveTo(at(u + span * 0.3), py - thick, at(u + span), py + thick * 0.4);
      ctx.quadraticCurveTo(at(u + span * 0.3), py + thick, at(u), py);
      ctx.fill();
    };
    const feathers = 9;
    for (let i = 0; i < feathers; i++) {
      const [a, b, c] = [(own[(i * 3 + 1) % own.length] * 5.3 + i * 0.37) % 1, (own[(i * 5 + 2) % own.length] * 3.1 + i * 0.61) % 1, i / (feathers - 1)];
      const from = long * mix(0.42, 0.78, a);
      streak(from, sheet + mix(-0.006, 0.085, c), long * mix(0.3, 0.62, b) * (1.12 - c * 0.5), mix(0.013, 0.024, a), tone(mix(0.74, 0.42, c)));
    }
    slab();
    ctx.fillStyle = tone(0.44);
    ctx.fill();
    ctx.save();
    slab();
    ctx.clip();
    for (const [drop, t] of [[0.74, 0.56], [0.48, 0.7], [0.24, 0.88]]) {
      ctx.fillStyle = tone(t);
      ctx.beginPath();
      ctx.moveTo(at(-stub * 1.1), sheet - 0.03);
      ctx.lineTo(at(-stub * 1.1), sheet + drop * 0.24);
      for (let i = 0; i <= 8; i++) ctx.lineTo(at((i / 8) * long), sheet + (under((i / 8) * long) - sheet) * drop);
      ctx.lineTo(at(long), sheet - 0.03);
      ctx.fill();
    }
    for (let i = 0; i < 12; i++) {
      const [a, b] = [(own[(i + 4) % own.length] * 3.7 + i * 0.29) % 1, (own[(i * 5 + 2) % own.length] * 2.3 + i * 0.53) % 1];
      const u = long * mix(0.12, 0.8, a);
      streak(u, mix(sheet + 0.012, under(u) - 0.012, b), long * mix(0.14, 0.34, a), 0.009, tone(b < 0.5 ? 0.98 : 0.5));
    }
    ctx.restore();
    // Pouches that shrink along the underside and come out from behind the main tower
    for (let i = 6; i >= 0; i--) {
      const u = 0.26 + (i + (own[(i * 5 + 1) % own.length] - 0.5) * 0.5) * 0.11;
      ctx.save();
      ctx.translate(at(u), under(u) - mix(0.03, 0.008, i / 6));
      ctx.scale(1.3, 0.8);
      ctx.translate(-at(u), 0);
      lobe(at(u), 0, mix(0.105, 0.036, i / 6) * mix(0.7, 1.25, own[(i * 3) % own.length]), { x: at(u) - sun * 0.1, half: 0.3, high: 1, main: false }, sheet);
      ctx.restore();
    }
  }

  // ── Towers, the tallest at the back ──
  const dome = (u: number) => Math.sqrt(Math.max(0, 1 - u * u));
  for (const tower of [...towers].sort((a, b) => b.high - a.high)) {
    const { x: cx, half, high, main } = tower;
    /** Half the width at the share `t` of the tower's height; the top is round. */
    const wide = (t: number) => half * (1.06 - 0.3 * t) * (t > 0.55 ? 0.24 + 0.76 * dome((t - 0.55) / 0.46) : 1);
    // The main tower bends over and feeds the sheet.
    const drag = (t: number) => (main ? wind * 0.13 * clamp01((t - 0.6) / 0.35) ** 1.6 : 0);
    // A solid body behind the lobes, so that no sky shows between them.
    const body: Dot[] = [];
    for (let i = 0; i <= 12; i++) {
      const t = 0.03 + (i / 12) * 0.9;
      body.push([cx + drag(t) + wide(t) * 0.96, -t * high]);
      body.unshift([cx + drag(t) - wide(t) * 0.96, -t * high]);
    }
    poly(ctx, tone(0.2, 0.3), body);
    const grain = Math.min(1.12, Math.max(0.72, half / 0.3));
    const rows = Math.max(4, Math.round(high / (0.088 * grain)) + 1);
    for (let row = 0; row < rows; row++) {
      const t = 0.95 - (row / (rows - 1)) * 0.86;
      const r = mix(0.068, 0.108, 1 - t) * grain;
      const count = Math.max(3, Math.round((wide(t) * 2) / (r * 1.2)));
      const slots = Array.from({ length: count }, (_, i) => ({ i, roll: random(), dy: random(), dr: random() }));
      // Edges first, so the middle bulges towards the viewer.
      slots.sort((a, b) => Math.abs(b.i - (count - 1) / 2) - Math.abs(a.i - (count - 1) / 2));
      for (const { i, roll, dy, dr } of slots) {
        const u = (i / (count - 1)) * 2 - 1;
        const big = r * mix(0.68, 1.36, dr ** 1.5);
        const px = cx + drag(t) + u * wide(t) + (roll - 0.5) * r * 0.8;
        const py = Math.min(-big * 0.92 - 0.03, -t * high + (dy - 0.5) * r + Math.abs(u) * 0.03);
        if (Math.abs(u) > 0.9) {
          // Small knobs make the edge crisp.
          lobe(px + u * big * 0.72, py - big * 0.42, big * 0.42, tower);
          lobe(px + u * big * 0.86, py + big * 0.24, big * 0.34, tower);
        }
        lobe(px, py, big, tower);
      }
    }
  }

  // ── One long, flat, dark base with a ragged lower edge; the flash shines through it ──
  const strike = wind * mix(0.06, 0.24, own[11]);
  const [from, to] = [left - 0.015, right + 0.015];
  const base = () => {
    ctx.beginPath();
    ctx.moveTo(from, -0.03);
    ctx.bezierCurveTo(mix(from, to, 0.1), -0.07, mix(from, to, 0.24), -0.08, mix(from, to, 0.36), -0.06);
    ctx.quadraticCurveTo(mix(from, to, 0.5), -0.04, mix(from, to, 0.64), -0.06);
    ctx.bezierCurveTo(mix(from, to, 0.76), -0.08, mix(from, to, 0.9), -0.07, to, -0.03);
    const bumps = 17;
    for (let i = 0; i < bumps; i++) {
      const [a, b] = [mix(to, from, i / bumps), mix(to, from, (i + 1) / bumps)];
      const end = i === bumps - 1 ? -0.03 : 0.004 - 0.016 * own[(i * 3) % own.length];
      // The base hangs lower under the main tower.
      const sag = kind === 'storm' ? 0.05 * clamp01(1 - Math.abs((a + b) / 2 - strike) / 0.26) : 0;
      ctx.quadraticCurveTo((a + b) / 2, 0.016 + sag + own[(i * 2 + 1) % own.length] * 0.034, b, end + (i === bumps - 1 ? 0 : sag));
    }
    ctx.closePath();
  };
  base();
  ctx.fillStyle = tone(kind === 'low' ? 0.1 : 0.02);
  ctx.fill();
  if (kind === 'storm') {
    ctx.save();
    base();
    ctx.clip();
    const glow = ctx.createRadialGradient(strike, -0.05, 0, strike, -0.05, 0.36);
    glow.addColorStop(0, withAlpha(sky.flash, 0.85 * lit));
    glow.addColorStop(0.4, withAlpha(sky.flash, 0.38 * lit));
    glow.addColorStop(1, withAlpha(sky.flash, 0));
    ctx.fillStyle = glow;
    ctx.fillRect(from, -0.3, to - from, 0.5);
    ctx.restore();
  }
  ctx.restore();
  return { x: x + strike * size, y };
}

/** Slanting curtains of rain, heaviest on the side the wind blows to. */
function drawRain(ctx: Ctx, storm: Storm, sky: Sky, strength: number, slant: number, unit: number) {
  const { x, y, size, ground, far, own, wind, kind, aloft } = storm;
  const drop = ground - y;
  const towers = towersOf(storm);
  const [left, right] = [Math.min(...towers.map((tower) => tower.x - tower.half)), Math.max(...towers.map((tower) => tower.x + tower.half))];
  // Shares of the base from the windward end; together they wet its whole length.
  const curtains = ([[0.04, 0.42, 0.62], [0.3, 0.74, 0.8], [0.52, 0.97, 1], [0.68, 0.9, 0.6]] as const).slice(kind === 'low' ? 1 : 0, kind === 'low' ? 3 : 4);
  for (const [index, [near, away, weight]] of curtains.entries()) {
    const shift = (own[index + 8] - 0.5) * 0.05;
    const ends = [near, away].map((share) => x + (wind > 0 ? mix(left, right, share + shift) : mix(right, left, share + shift)) * size);
    const [a, b] = [Math.min(...ends), Math.max(...ends)];
    const alpha = Math.min(1, strength * 1.3) * weight * (1 - far * 0.35);
    const veil = ctx.createLinearGradient(0, y, 0, ground);
    // Rain from the clouds high up in the picture dries out on its way.
    const reach = aloft ? 0 : 1;
    veil.addColorStop(0, withAlpha(sky.rain, alpha * 0.92));
    veil.addColorStop(0.6, withAlpha(sky.rain, alpha * mix(0.3, 0.74, reach)));
    veil.addColorStop(1, withAlpha(sky.rain, alpha * 0.5 * reach));
    ctx.fillStyle = veil;
    ctx.beginPath();
    ctx.moveTo(a, y - size * 0.02);
    ctx.lineTo(b, y - size * 0.02);
    ctx.lineTo(b + slant * drop, ground);
    ctx.lineTo(a + slant * drop, ground);
    ctx.fill();
    const count = Math.round((b - a) / Math.max(4, unit * 0.0125));
    for (const [light, opacity] of [[0, 0.55], [1, 0.62]] as const) {
      ctx.strokeStyle = withAlpha(light ? sky.flash : sky.rain, alpha * opacity);
      ctx.lineWidth = Math.max(0.8, unit * 0.0036) * (1 - far * 0.4);
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i < count; i++) {
        const [roll, roll2] = [(own[(i * 7 + index + light) % own.length] * 13.7 + i * 0.618) % 1, (own[(i * 5 + 3 + light) % own.length] * 9.1 + i * 0.377) % 1];
        const px = mix(a, b, (i + roll * 0.8) / count);
        const t0 = roll2 * 0.72;
        const t1 = Math.min(1, t0 + mix(0.12, 0.36, roll));
        ctx.moveTo(px + slant * drop * t0, y + drop * t0);
        ctx.lineTo(px + slant * drop * t1, y + drop * t1);
      }
      ctx.stroke();
    }
  }
}

/** A bolt breaks its way down in steps and sends out thinner arms. */
function boltPaths(random: Rand, from: Point, to: Point, width: number, depth = 0): { points: Point[]; width: number }[] {
  const steps = depth === 0 ? 13 : 7;
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  const [nx, ny] = [-(to.y - from.y) / (length || 1), (to.x - from.x) / (length || 1)];
  let sway = 0;
  const points: Point[] = [from];
  const paths: { points: Point[]; width: number }[] = [];
  for (let i = 1; i <= steps; i++) {
    const [kick, along, arm, armLong, armSide, armAngle] = rolls(random, 6);
    sway = sway * 0.55 + (kick - 0.5) * length * 0.17;
    const t = Math.min(1, (i + (i < steps ? (along - 0.5) * 0.7 : 0)) / steps);
    const bend = i === steps ? 0 : sway;
    const point = { x: mix(from.x, to.x, t) + nx * bend, y: mix(from.y, to.y, t) + ny * bend };
    points.push(point);
    if (depth < 2 && i > 1 && i < steps - 1 && arm < (depth === 0 ? 0.52 : 0.3)) {
      const angle = Math.atan2(to.y - from.y, to.x - from.x) + (armSide < 0.5 ? -1 : 1) * mix(0.45, 1.05, armAngle);
      const reach = length * mix(0.16, 0.42, armLong) * (1 - t * 0.4);
      paths.push(...boltPaths(random, point, { x: point.x + Math.cos(angle) * reach, y: point.y + Math.sin(angle) * reach }, width * mix(0.8, 0.4, t) * 0.62, depth + 1));
    }
  }
  return [{ points, width }, ...paths];
}

function drawBolt(ctx: Ctx, paths: readonly { points: Point[]; width: number }[], color: string, core: string) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [spread, alpha] of [[9, 0.1], [5, 0.16], [2.6, 0.32]]) {
    ctx.strokeStyle = withAlpha(color, alpha);
    for (const { points, width } of paths) {
      ctx.lineWidth = width * spread;
      ctx.beginPath();
      for (const { x, y } of points) ctx.lineTo(x, y);
      ctx.stroke();
    }
  }
  ctx.fillStyle = core;
  for (const { points, width } of paths) {
    const last = points.length - 1;
    const sides: Dot[] = [];
    const back: Dot[] = [];
    points.forEach((point, i) => {
      const before = points[Math.max(0, i - 1)];
      const after = points[Math.min(last, i + 1)];
      const length = Math.hypot(after.x - before.x, after.y - before.y) || 1;
      const half = Math.max(0.35, (width / 2) * (1 - (i / last) * 0.82));
      const [nx, ny] = [(-(after.y - before.y) / length) * half, ((after.x - before.x) / length) * half];
      sides.push([point.x + nx, point.y + ny]);
      back.unshift([point.x - nx, point.y - ny]);
    });
    poly(ctx, core, [...sides, ...back]);
  }
}

// ── The small land. One unit is the height of the barn. ─────────────────────

function drawTree(ctx: Ctx, x: number, y: number, s: number, bend: number, dark: string, light: string) {
  ctx.strokeStyle = dark;
  ctx.lineCap = 'round';
  ctx.lineWidth = s * 0.12;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.quadraticCurveTo(x, y - s * 0.4, x + bend * s * 0.2, y - s * 0.7);
  ctx.stroke();
  for (const [dx, dy, r] of [[-0.2, -0.62, 0.26], [0.22, -0.68, 0.28], [0.04, -0.92, 0.3]]) disc(ctx, dark, x + (dx + bend * -dy * 0.25) * s, y + dy * s, r * s);
  for (const [dx, dy, r] of [[0.12, -1.0, 0.16], [0.3, -0.74, 0.12]]) disc(ctx, light, x + (dx + bend * -dy * 0.25) * s, y + dy * s, r * s);
}

function drawFarm(ctx: Ctx, x: number, y: number, s: number, colors: { wall: string; roof: string; pale: string; dark: string; lamp: string }, face: number) {
  const { wall, roof, pale, dark, lamp } = colors;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s * face, s);
  // Silo
  ctx.fillStyle = lerpColor(pale, dark, 0.35);
  ctx.beginPath();
  ctx.moveTo(0.62, 0);
  ctx.lineTo(0.62, -1.2);
  ctx.arc(0.82, -1.2, 0.2, Math.PI, TAU);
  ctx.lineTo(1.02, 0);
  ctx.fill();
  poly(ctx, lerpColor(pale, dark, 0.62), [[0.86, 0], [0.86, -1.38], [1.02, -1.2], [1.02, 0]]);
  // Barn
  poly(ctx, wall, [[-0.55, 0], [-0.55, -0.56], [-0.4, -0.85], [0, -1.04], [0.4, -0.85], [0.55, -0.56], [0.55, 0]]);
  ctx.strokeStyle = roof;
  ctx.lineWidth = 0.11;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const [px, py] of [[-0.62, -0.52], [-0.42, -0.88], [0, -1.07], [0.42, -0.88], [0.62, -0.52]]) ctx.lineTo(px, py);
  ctx.stroke();
  ctx.fillStyle = pale;
  ctx.fillRect(-0.22, -0.46, 0.44, 0.46);
  ctx.strokeStyle = wall;
  ctx.lineWidth = 0.055;
  ctx.beginPath();
  for (const side of [-1, 1]) {
    ctx.moveTo(side * 0.2, -0.02);
    ctx.lineTo(0, -0.44);
    ctx.moveTo(0, -0.02);
    ctx.lineTo(side * 0.2, -0.44);
  }
  ctx.moveTo(0, 0);
  ctx.lineTo(0, -0.46);
  ctx.stroke();
  ctx.fillStyle = lamp;
  ctx.fillRect(-0.09, -0.78, 0.18, 0.18);
  // House
  poly(ctx, pale, [[-1.7, 0], [-1.7, -0.45], [-1.32, -0.78], [-0.94, -0.45], [-0.94, 0]]);
  poly(ctx, roof, [[-1.82, -0.4], [-1.32, -0.86], [-0.82, -0.4], [-0.9, -0.34], [-1.32, -0.72], [-1.74, -0.34]]);
  ctx.fillRect(-1.12, -0.95, 0.1, 0.3);
  ctx.fillStyle = lamp;
  ctx.fillRect(-1.56, -0.34, 0.17, 0.18);
  ctx.fillRect(-1.24, -0.34, 0.17, 0.18);
  ctx.restore();
}

// scheme-mode: semantic — the darkest colour makes the storm, the lightest and warmest the light on it
export const thunderstormTowers: PatternGenerator = {
  name: 'thunderstorm-towers',
  displayName: 'Thunderstorm Towers',
  description:
    'Wide storm clouds with wind-blown anvil tops glow from the inside above a tiny farm, trees and a road, with forked lightning and slanting curtains of rain. Thunder, weather, prairie, dramatic sky.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cloudSize = getParam(options, paramDefs, 'cloudSize');
    const bolts = Math.round(getParam(options, paramDefs, 'bolts'));
    const rain = getParam(options, paramDefs, 'rain');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const unit = short / granularity ** 0.5;
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 8);
    const sun = scene[0] < 0.5 ? -1 : 1;
    // The light comes from behind the storm, so that the climbing towers shine.
    const wind = -sun;
    const slant = wind * mix(0.18, 0.34, scene[1]);

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, darkest] = [byLight[0], byLight[byLight.length - 1]];
    const ink = contrastRatio(darkest, '#000000') > 2.4 ? lerpColor(darkest, '#000000', 0.45) : darkest;
    const colors = withoutColor(withoutColor(byLight, darkest), pale);
    const cool = nearestHue(colors, 235);
    const warm = nearestHue(colors, 38);
    const rose = nearestHue(colors, 350);
    const green = nearestHue(colors, 125);
    const stops = [lerpColor(ink, cool, 0.16), lerpColor(ink, cool, 0.48), lerpColor(lerpColor(cool, rose, 0.45), pale, 0.28), lerpColor(lerpColor(rose, warm, 0.6), pale, 0.55), lerpColor(pale, warm, 0.16)];
    const ramp = (t: number) => {
      const at = Math.min(stops.length - 1.001, Math.max(0, t * (stops.length - 1)));
      return lerpColor(stops[Math.floor(at)], stops[Math.floor(at) + 1], at % 1);
    };
    const skyTop = lerpColor(ink, cool, 0.36);
    const flash = lerpColor(pale, warm, 0.22);
    // Lightning has to stand out from the brightest part of the sky.
    let skyLow = lerpColor(lerpColor(warm, rose, 0.25), pale, 0.12);
    for (let i = 0; i < 10 && contrastRatio(skyLow, flash) < 2.3; i++) skyLow = lerpColor(skyLow, ink, 0.12);
    const sky: Sky = { ramp, flash, haze: lerpColor(lerpColor(skyTop, cool, 0.5), skyLow, 0.35), rain: lerpColor(ink, cool, 0.45) };

    // ── Sky and far land ──
    const horizon = height - Math.min(height * 0.5, short * 0.15 * granularity ** 0.4);
    const air = ctx.createLinearGradient(0, 0, 0, horizon);
    air.addColorStop(0, skyTop);
    air.addColorStop(0.45, lerpColor(skyTop, cool, 0.45));
    air.addColorStop(0.8, lerpColor(lerpColor(cool, rose, 0.5), skyLow, 0.45));
    air.addColorStop(1, skyLow);
    ctx.fillStyle = air;
    ctx.fillRect(-1, -1, width + 2, horizon + 2);

    // Rows of clouds: small ones on the horizon first, close ones higher up last.
    const storms: Storm[] = [];
    const size = 0.53 * unit * cloudSize;
    const lift = 0.2 * unit;
    const layers = Math.max(1, Math.min(12, Math.round((horizon - lift) / (0.56 * unit * Math.max(1, cloudSize)))));
    const addRow = (row: number, pitch: number, size: number, y: number, far: number, ground: number, shift: number) => {
      const reach = Math.ceil(width / 2 / pitch + 2.4);
      const line: Storm[] = [];
      for (let i = -reach; i <= reach; i++) {
        const own = rolls(place(1, row, i), 20);
        const x = width / 2 + (i + shift + (own[17] - 0.5) * (far === 0 && layers > 1 ? 0.4 : 0.2)) * pitch;
        const bank = far === 0 && layers > 1;
        const high = size * (bank ? mix(0.8, 1.16, own[18]) : mix(0.92, 1.08, own[18]));
        if (Math.abs(x - width / 2) > width / 2 + high * 3) continue;
        const kind = (i + (far > 0 ? row : 0)) % 2 === 0 ? 'storm' : 'low';
        line.push({ x, y: y + (own[19] - 0.5) * high * (bank ? 0.3 : 0.1), size: high, far, ground, kind, wind, bank, aloft: far === 0 && row > 0, own, random: place(2, row, i) });
      }
      // Storms stand in front of the low clouds between them.
      storms.push(...line.filter(({ kind }) => kind === 'low'), ...line.filter(({ kind }) => kind === 'storm'));
    };
    addRow(100, unit * 0.52, size * 0.32, horizon - unit * 0.035, 1, horizon, scene[2]);
    addRow(101, unit * 0.86, size * 0.5, horizon - unit * 0.1, 0.55, horizon + unit * 0.01, scene[3]);
    const rise = layers > 1 ? (horizon - lift - 0.5 * unit) / (layers - 1) : 0;
    for (let row = 0; row < layers; row++) {
      // Clouds that hang higher in the picture are closer.
      const scale = layers > 1 ? mix(0.78, 1.08, row / (layers - 1)) : 1;
      const shift = (scene[4] - 0.5) * 0.24 + (row % 2);
      const y = horizon - lift - row * rise;
      addRow(row, unit * (layers > 1 ? 1.2 : 1.12) * Math.max(0.9, cloudSize) * scale, size * scale, y, 0, row === 0 ? horizon + (height - horizon) * 0.35 : y + rise * 0.6, shift);
    }

    // ── Land ──
    const land = height - horizon;
    const paintLand = () => {
      ctx.fillStyle = lerpColor(lerpColor(green, ink, 0.42), skyLow, 0.12);
      ctx.fillRect(-1, horizon, width + 2, land + 2);
      const vanish = width * mix(0.35, 0.65, scene[5]);
      const fields = 11;
      for (let i = -fields; i < fields; i++) {
        const own = rolls(place(5, i), 2);
        const [a, b] = [i, i + 0.9].map((k) => k * unit * 0.36);
        const tint = lerpColor(lerpColor(pick([green, warm, green, cool], own[0]), ink, mix(0.35, 0.62, own[1])), skyLow, 0.08);
        poly(ctx, tint, [[vanish + a * 0.22, horizon], [vanish + b * 0.22, horizon], [vanish + b * 1.6, height + 2], [vanish + a * 1.6, height + 2]]);
        if (own[0] < 0.6) {
          ctx.strokeStyle = lerpColor(tint, ink, 0.28);
          ctx.lineWidth = Math.max(0.6, unit * 0.0022);
          ctx.beginPath();
          for (let k = 1; k < 6; k++) {
            const at = mix(a, b, k / 6);
            ctx.moveTo(vanish + at * 0.22, horizon);
            ctx.lineTo(vanish + at * 1.6, height);
          }
          ctx.stroke();
        }
      }
      // Far wood on the horizon.
      ctx.fillStyle = lerpColor(ink, green, 0.2);
      ctx.beginPath();
      ctx.moveTo(-2, horizon + unit * 0.006);
      const tuft = unit * 0.021;
      for (let i = 0; i * tuft < width + tuft; i++) {
        const [tall] = rolls(place(6, i), 1);
        const wood = Math.sin((i * tuft) / unit * 2.3 + scene[6] * TAU) > -0.15;
        ctx.quadraticCurveTo((i + 0.5) * tuft, horizon - (wood ? tuft * mix(0.7, 1.7, tall) : -tuft * 0.2), (i + 1) * tuft, horizon + unit * 0.004);
      }
      ctx.lineTo(width + 2, horizon + unit * 0.012);
      ctx.lineTo(-2, horizon + unit * 0.012);
      ctx.fill();
      // Road
      const bendBy = (scene[7] - 0.5) * unit * 0.5;
      const road = (t: number) => vanish + bendBy * Math.sin(t * Math.PI) * t + (scene[5] - 0.5) * unit * 0.5 * t;
      const halfRoad = (t: number) => unit * mix(0.002, 0.036, t ** 1.25);
      const [edgeA, edgeB]: Dot[][] = [[], []];
      for (let i = 0; i <= 14; i++) {
        const t = i / 14;
        const y = horizon + land * t ** 1.4;
        edgeA.push([road(t) - halfRoad(t), y]);
        edgeB.unshift([road(t) + halfRoad(t), y]);
      }
      poly(ctx, lerpColor(pale, ink, 0.42), [...edgeA, ...edgeB]);
      ctx.fillStyle = sky.flash;
      for (let i = 4; i < 14; i++) {
        const t = i / 14;
        const y = horizon + land * t ** 1.4;
        ctx.fillRect(road(t) - halfRoad(t) * 0.09, y, halfRoad(t) * 0.18, land * 0.035 * t);
      }
    };

    // ── Painting ──
    const boltWidth = Math.max(1.3, unit * 0.0085);
    const paintStorm = (storm: Storm) => {
      const { size: high, ground, far, random, y, x } = storm;
      if (storm.kind === 'storm' || far === 0) drawRain(ctx, storm, sky, storm.kind === 'low' ? rain * 0.6 : rain, slant, unit);
      const strike = drawCloud(ctx, storm, sky, sun);
      if (storm.kind === 'low') return;
      const count = storm.aloft ? Math.ceil(bolts / 2) : bolts;
      for (let i = 0; i < 5; i++) {
        const [place1, reach, there] = rolls(random, 3);
        const own = place(7, Math.round(x), i, Math.round(y));
        const wanted = far === 0 ? i < count : far < 0.8 && i === 0 && there < 0.25 + bolts * 0.11;
        if (!wanted) continue;
        const sideways = [0, 0.34, -0.24, 0.17, -0.42][i] * sun;
        const from = { x: strike.x + (sideways + (place1 - 0.5) * 0.12) * high, y };
        // The first bolt hits the ground, the second runs off sideways, the others vary.
        // From the clouds high up they all run sideways, because the ground is out of reach.
        const crawls = i === 1 || storm.aloft;
        const [run, fall] = crawls ? [(i % 2 === 0 ? -sun : sun) * mix(0.42, 0.75, reach), mix(0.35, 0.62, place1)] : [(reach - 0.5) * 0.34, i === 0 ? 1 : mix(0.55, 1, place1)];
        const to = { x: from.x + run * high, y: mix(y, ground, fall) };
        drawBolt(ctx, boltPaths(own, from, to, boltWidth * (far > 0 ? 0.5 : i === 0 ? 1.25 : 0.8)), sky.flash, lerpColor(pale, '#ffffff', 0.35));
      }
    };
    const distant = storms.filter(({ far }) => far > 0);
    const near = storms.filter(({ far }) => far === 0);
    for (const storm of distant) paintStorm(storm);
    paintLand();
    for (const storm of near) paintStorm(storm);

    // Farms and trees stand in front of the rain.
    const farmPitch = unit * 0.85;
    const farms = Math.ceil(width / 2 / farmPitch) + 1;
    const fieldRows = Math.max(1, Math.round(land / (unit * 0.2)));
    for (let row = 0; row < fieldRows; row++) {
      const near01 = (row + 0.5) / fieldRows;
      const y = horizon + land * mix(0.12, 0.92, near01);
      const s = unit * mix(0.036, 0.066, near01);
      for (let i = -farms; i <= farms; i++) {
        const own = rolls(place(8, i, row), 12);
        const x = width / 2 + (i + (row % 2) * 0.5 + (own[0] - 0.5) * 0.45) * farmPitch;
        const [treeDark, treeLight] = [lerpColor(ink, green, 0.3), lerpColor(green, ink, 0.25)];
        for (let k = 0; k < 4; k++) {
          const side = k < 2 ? -1 : 1;
          drawTree(ctx, x + side * s * (2.4 + own[k + 1] * 2.6), y - s * 0.1 * own[k + 5], s * mix(0.7, 1.15, own[k + 3]), Math.sign(slant) * 0.6, treeDark, treeLight);
        }
        drawFarm(ctx, x, y, s, { wall: lerpColor(nearestHue(colors, 8), ink, 0.08), roof: lerpColor(ink, cool, 0.15), pale, dark: ink, lamp: warm }, own[9] < 0.5 ? -1 : 1);
      }
    }
    ctx.restore();
  },
};
