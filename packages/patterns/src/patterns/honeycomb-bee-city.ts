import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkPlaces,
  forkRand,
  nearestHue,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellSize', label: 'Cell Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'rooms', label: 'Rooms (few to many)', min: 0.4, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'honey', label: 'Honey', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
const ROOT3 = Math.sqrt(3);
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const chroma = (color: string) => {
  const [r, g, b] = hexToRgb(color);
  return (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
};
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

interface Palette {
  ink: string;
  pale: string;
  bee: string;
  face: string;
  stripe: string;
  cheek: string;
  wax: string;
  waxLight: string;
  waxDark: string;
  honey: string;
  honeyLight: string;
  honeyDark: string;
  leaf: string;
  sky: string;
  lamp: string;
  timber: string;
  metal: string;
  brights: string[];
}

/**
 * One cell, seen from the front. Its unit is the radius of the cell, the origin
 * lies in the middle of the floor, and up is negative. The walls stand at
 * x = ±0.8 and are 0.9 high; the gable ends at y = -1.36.
 */
interface Room extends Palette {
  ctx: Ctx;
  wall: string;
  a: string;
  b: string;
  rand: Rand;
}

// ── Shapes ──────────────────────────────────────────────────────────────────

function rect(ctx: Ctx, color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.stroke();
}

function arc(ctx: Ctx, color: string, width: number, from: Dot, bend: Dot, to: Dot) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(...from);
  ctx.quadraticCurveTo(...bend, ...to);
  ctx.stroke();
}

function hexagon(ctx: Ctx, x: number, y: number, r: number) {
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU - Math.PI / 2;
    if (i === 0) ctx.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    else ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
  }
  ctx.closePath();
}

// ── Bees ────────────────────────────────────────────────────────────────────

type Hat = 'none' | 'chef' | 'nightcap' | 'crown' | 'helmet' | 'glasses' | 'bow' | 'spear' | 'scarf';

interface Pose {
  arms?: readonly [Dot, Dot];
  hat?: Hat;
  hatColor?: string;
  asleep?: boolean;
  legs?: boolean;
}

/** A bee on its hind legs, 1 high, looking to the right. Hands reach for the two `arms` points. */
function bee(room: Room, x: number, y: number, size: number, face: 1 | -1, pose: Pose = {}) {
  const { ctx, ink, pale, stripe } = room;
  const { arms = [[0.24, -0.36], [0.2, -0.3]], hat = 'none', hatColor = room.a, asleep = false, legs = true } = pose;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(face * size, size);
  for (const [lift, long] of [[-0.24, 1], [0.02, 0.78]]) {
    ctx.beginPath();
    ctx.moveTo(-0.06, -0.47);
    ctx.bezierCurveTo(-0.3 * long, -0.72 + lift, -0.72 * long, -0.66 + lift, -0.58 * long, -0.44 + lift * 0.4);
    ctx.bezierCurveTo(-0.5 * long, -0.3 + lift * 0.2, -0.2, -0.36, -0.06, -0.47);
    ctx.fillStyle = withAlpha(pale, 0.82);
    ctx.fill();
    ctx.strokeStyle = withAlpha(ink, 0.45);
    ctx.lineWidth = 0.018;
    ctx.stroke();
  }
  if (legs) {
    for (const [from, to] of [[-0.07, -0.08], [0.07, 0.09]]) {
      line(ctx, stripe, 0.05, [[from, -0.14], [to, -0.03]]);
      disc(ctx, stripe, to + 0.025, -0.022, 0.05, 0.028);
    }
  }
  poly(ctx, stripe, [[-0.16, -0.2], [-0.25, -0.06], [-0.08, -0.13]]);
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(-0.01, -0.34, 0.195, 0.255, 0.1, 0, TAU);
  ctx.fillStyle = room.bee;
  ctx.fill();
  ctx.clip();
  for (const at of [-0.46, -0.3, -0.145]) {
    ctx.strokeStyle = stripe;
    ctx.lineWidth = 0.078;
    ctx.beginPath();
    ctx.moveTo(-0.28, at + 0.02);
    ctx.quadraticCurveTo(0, at + 0.075, 0.26, at - 0.01);
    ctx.stroke();
  }
  ctx.restore();
  for (const [i, from] of [[0, 0.02], [1, 0.1]] as const) {
    arc(ctx, stripe, 0.05, [from, -0.5], [mix(from, arms[i][0], 0.6) + 0.02, mix(-0.5, arms[i][1], 0.5) + 0.06], arms[i]);
  }
  if (hat === 'scarf') {
    line(ctx, hatColor, 0.085, [[-0.09, -0.585], [0.13, -0.59]]);
    line(ctx, hatColor, 0.07, [[-0.06, -0.58], [-0.12, -0.4]]);
  }
  arc(ctx, stripe, 0.026, [-0.03, -0.9], [-0.05, -1.03], [-0.13, -1.07]);
  arc(ctx, stripe, 0.026, [0.08, -0.92], [0.1, -1.05], [0.2, -1.08]);
  disc(ctx, stripe, -0.13, -1.07, 0.034);
  disc(ctx, stripe, 0.2, -1.08, 0.034);
  disc(ctx, room.bee, 0.03, -0.765, 0.205, 0.195);
  disc(ctx, room.face, 0.085, -0.755, 0.148, 0.145);
  for (const ex of [0.035, 0.155]) {
    if (asleep) arc(ctx, ink, 0.022, [ex - 0.035, -0.775], [ex, -0.745], [ex + 0.035, -0.775]);
    else {
      disc(ctx, ink, ex, -0.785, 0.031, 0.044);
      disc(ctx, pale, ex + 0.01, -0.802, 0.012);
    }
  }
  disc(ctx, withAlpha(room.cheek, 0.75), 0.0, -0.715, 0.028, 0.02);
  disc(ctx, withAlpha(room.cheek, 0.75), 0.19, -0.715, 0.028, 0.02);
  arc(ctx, ink, 0.018, [0.06, -0.705], [0.095, -0.67], [0.13, -0.705]);
  switch (hat) {
    case 'chef':
      rect(ctx, pale, -0.09, -1.02, 0.25, 0.11, 0.02);
      for (const [hx, hy, r] of [[-0.07, -1.06, 0.085], [0.04, -1.11, 0.1], [0.14, -1.06, 0.085]]) disc(ctx, pale, hx, hy, r);
      line(ctx, withAlpha(ink, 0.3), 0.012, [[-0.08, -0.985], [0.15, -0.985]]);
      break;
    case 'nightcap':
      ctx.fillStyle = hatColor;
      ctx.beginPath();
      ctx.moveTo(-0.17, -0.87);
      ctx.quadraticCurveTo(0.0, -1.22, -0.34, -1.1);
      ctx.quadraticCurveTo(0.02, -1.42, 0.2, -0.88);
      ctx.fill();
      line(ctx, pale, 0.06, [[-0.16, -0.87], [0.2, -0.885]]);
      disc(ctx, pale, -0.35, -1.08, 0.055);
      break;
    case 'crown':
      poly(ctx, room.lamp, [[-0.13, -0.92], [-0.17, -1.14], [-0.06, -1.03], [0.03, -1.2], [0.12, -1.03], [0.23, -1.14], [0.19, -0.92]]);
      for (const [hx, hy] of [[-0.17, -1.14], [0.03, -1.2], [0.23, -1.14]]) disc(ctx, room.cheek, hx, hy, 0.03);
      break;
    case 'helmet':
      ctx.fillStyle = hatColor;
      ctx.beginPath();
      ctx.arc(0.03, -0.86, 0.2, Math.PI, TAU);
      ctx.closePath();
      ctx.fill();
      line(ctx, hatColor, 0.05, [[-0.2, -0.86], [0.3, -0.86]]);
      break;
    case 'glasses':
      ctx.strokeStyle = ink;
      ctx.lineWidth = 0.02;
      ctx.beginPath();
      for (const ex of [0.03, 0.16]) {
        ctx.moveTo(ex + 0.06, -0.785);
        ctx.arc(ex, -0.785, 0.06, 0, TAU);
      }
      ctx.stroke();
      break;
    case 'bow':
      poly(ctx, hatColor, [[-0.08, -0.94], [-0.24, -1.03], [-0.22, -0.85]]);
      poly(ctx, hatColor, [[-0.08, -0.94], [0.06, -1.03], [0.05, -0.86]]);
      disc(ctx, hatColor, -0.08, -0.94, 0.035);
      break;
    default:
  }
  ctx.restore();
}

/** A larva: a plump white grub with a happy face. */
function grub({ ctx, pale, ink, cheek, wax }: Room, x: number, y: number, r: number) {
  ctx.strokeStyle = lerpColor(pale, wax, 0.25);
  ctx.lineWidth = r * 0.72;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(x, y, r * 0.56, 0.25 * Math.PI, 1.6 * Math.PI);
  ctx.stroke();
  disc(ctx, pale, x + r * 0.18, y - r * 0.54, r * 0.46);
  for (const dx of [0.06, 0.36]) disc(ctx, ink, x + r * dx, y - r * 0.58, r * 0.06, r * 0.08);
  arc(ctx, ink, r * 0.05, [x + r * 0.12, y - r * 0.42], [x + r * 0.21, y - r * 0.33], [x + r * 0.3, y - r * 0.42]);
  disc(ctx, withAlpha(cheek, 0.6), x - r * 0.04, y - r * 0.44, r * 0.07);
}

// ── Furnishings ─────────────────────────────────────────────────────────────

function pendant({ ctx, ink, lamp, a }: Room, x: number, y: number) {
  poly(ctx, withAlpha(lamp, 0.2), [[x - 0.08, y], [x + 0.08, y], [x + 0.34, -0.06], [x - 0.34, -0.06]]);
  line(ctx, ink, 0.014, [[x, y - 0.06], [x, -1.3 + Math.abs(x) * 0.55]]);
  disc(ctx, lamp, x, y + 0.005, 0.045);
  ctx.fillStyle = a;
  ctx.beginPath();
  ctx.ellipse(x, y, 0.13, 0.1, 0, Math.PI, TAU);
  ctx.fill();
}

function jar({ ctx, honey, honeyLight, pale, b }: Room, x: number, y: number, s: number, level = 0.7) {
  rect(ctx, withAlpha(pale, 0.75), x - s * 0.36, y - s * 0.85, s * 0.72, s * 0.85, s * 0.14);
  rect(ctx, honey, x - s * 0.3, y - s * (0.08 + 0.7 * level), s * 0.6, s * (0.03 + 0.7 * level), s * 0.1);
  rect(ctx, honeyLight, x - s * 0.22, y - s * (0.02 + 0.62 * level), s * 0.1, s * 0.5 * level, s * 0.05);
  rect(ctx, b, x - s * 0.32, y - s * 1.0, s * 0.64, s * 0.18, s * 0.05);
}

function pot({ ctx, leaf, brights, b, pale }: Room, x: number, y: number, s: number, kind: number, color: number) {
  const bloom = pick(brights, color);
  for (const [dx, h, r] of [[-0.13, 0.5, 0.1], [0.02, 0.72, 0.13], [0.16, 0.44, 0.09]]) {
    arc(ctx, leaf, s * 0.045, [x + dx * s * 0.4, y - s * 0.26], [x + dx * s * 0.5, y - s * h * 0.7], [x + dx * s * 1.6, y - s * h - s * 0.12]);
    disc(ctx, leaf, x + dx * s * 1.1 + s * 0.05, y - s * h * 0.62, s * 0.08, s * 0.035, -0.6);
    const [fx, fy] = [x + dx * s * 1.6, y - s * h - s * 0.14];
    if (kind < 0.5) {
      for (let i = 0; i < 6; i++) disc(ctx, bloom, fx + Math.cos((i / 6) * TAU) * r * s * 0.75, fy + Math.sin((i / 6) * TAU) * r * s * 0.75, r * s * 0.48);
      disc(ctx, pale, fx, fy, r * s * 0.42);
    } else {
      poly(ctx, bloom, [[fx - r * s, fy - r * s], [fx - r * s * 0.4, fy - r * s * 0.3], [fx, fy - r * s * 1.2], [fx + r * s * 0.4, fy - r * s * 0.3], [fx + r * s, fy - r * s], [fx + r * s * 0.7, fy + r * s * 0.6], [fx - r * s * 0.7, fy + r * s * 0.6]]);
    }
  }
  poly(ctx, b, [[x - s * 0.24, y - s * 0.3], [x + s * 0.24, y - s * 0.3], [x + s * 0.17, y], [x - s * 0.17, y]]);
  rect(ctx, b, x - s * 0.27, y - s * 0.35, s * 0.54, s * 0.09, s * 0.02);
}

function table({ ctx, timber }: Room, x: number, w: number, h: number) {
  for (const at of [x + 0.03, x + w - 0.07]) rect(ctx, timber, at, -h, 0.04, h);
  rect(ctx, timber, x, -h - 0.025, w, 0.05, 0.015);
}

function roundWindow({ ctx, waxLight, sky, lamp, pale }: Room, x: number, y: number, r: number, night: boolean) {
  disc(ctx, waxLight, x, y, r * 1.18);
  disc(ctx, night ? lerpColor(sky, '#000000', 0.45) : sky, x, y, r);
  if (night) {
    disc(ctx, lamp, x + r * 0.25, y - r * 0.2, r * 0.34);
    disc(ctx, lerpColor(sky, '#000000', 0.45), x + r * 0.42, y - r * 0.3, r * 0.3);
    for (const [dx, dy] of [[-0.5, -0.3], [-0.2, 0.4], [0.5, 0.5], [-0.6, 0.3]]) disc(ctx, pale, x + r * dx, y + r * dy, r * 0.06);
  } else {
    disc(ctx, lamp, x + r * 0.3, y - r * 0.3, r * 0.26);
    disc(ctx, pale, x - r * 0.35, y + r * 0.1, r * 0.3, r * 0.14);
  }
  line(ctx, waxLight, r * 0.12, [[x - r, y], [x + r, y]]);
  line(ctx, waxLight, r * 0.12, [[x, y - r], [x, y + r]]);
}

// ── Rooms ───────────────────────────────────────────────────────────────────

type Furnish = (room: Room) => void;

const bedroom: Furnish = (room) => {
  const { ctx, a, b, pale, timber, lamp } = room;
  roundWindow(room, -0.36, -0.86, 0.2, true);
  rect(ctx, timber, -0.72, -0.42, 0.07, 0.42, 0.03);
  rect(ctx, timber, 0.66, -0.56, 0.08, 0.56, 0.03);
  rect(ctx, timber, -0.68, -0.2, 1.38, 0.12);
  rect(ctx, pale, -0.64, -0.3, 1.3, 0.13, 0.05);
  rect(ctx, pale, 0.3, -0.42, 0.36, 0.16, 0.07);
  ctx.save();
  ctx.translate(-0.02, -0.33);
  ctx.rotate(Math.PI / 2 - 0.12);
  bee(room, 0, 0, 0.66, -1, { asleep: true, hat: 'nightcap', hatColor: b, legs: false, arms: [[0.1, -0.4], [0.1, -0.4]] });
  ctx.restore();
  ctx.fillStyle = a;
  ctx.beginPath();
  ctx.moveTo(-0.66, -0.14);
  ctx.lineTo(-0.66, -0.34);
  ctx.bezierCurveTo(-0.5, -0.56, 0.05, -0.62, 0.3, -0.42);
  ctx.quadraticCurveTo(0.34, -0.3, 0.32, -0.14);
  ctx.closePath();
  ctx.fill();
  ctx.save();
  ctx.clip();
  for (let i = 0; i < 6; i++) for (let j = 0; j < 3; j++) if ((i + j) % 2 === 0) rect(ctx, (i + j) % 4 === 0 ? b : pale, -0.66 + i * 0.17, -0.6 + j * 0.16, 0.17, 0.16);
  ctx.restore();
  line(ctx, room.ink, 0.014, [[0.42, -1.12], [0.42, -0.98]]);
  disc(ctx, lamp, 0.42, -0.94, 0.05);
};

const kitchen: Furnish = (room) => {
  const { ctx, a, b, pale, metal, ink, timber, honey, lamp } = room;
  line(ctx, timber, 0.03, [[-0.62, -0.92], [0.02, -0.92]]);
  for (const [x, r] of [[-0.5, 0.1], [-0.24, 0.12]]) {
    line(ctx, metal, 0.025, [[x, -0.92], [x, -0.8]]);
    disc(ctx, metal, x, -0.74, r, r * 0.85);
  }
  rect(ctx, a, 0.12, -0.44, 0.62, 0.44, 0.03);
  rect(ctx, pale, 0.09, -0.48, 0.68, 0.06, 0.02);
  rect(ctx, ink, 0.24, -0.3, 0.38, 0.22, 0.03);
  disc(ctx, lamp, 0.43, -0.14, 0.12, 0.07);
  for (const x of [0.28, 0.43, 0.58]) disc(ctx, pale, x, -0.365, 0.022);
  rect(ctx, b, 0.24, -0.72, 0.38, 0.24, [0.02, 0.02, 0.08, 0.08]);
  disc(ctx, honey, 0.43, -0.72, 0.18, 0.045);
  line(ctx, b, 0.04, [[0.18, -0.64], [0.68, -0.64]]);
  for (const [dx, dy] of [[0, 0], [0.14, -0.05]]) {
    ctx.strokeStyle = withAlpha(pale, 0.8);
    ctx.lineWidth = 0.035;
    ctx.beginPath();
    ctx.moveTo(0.4 + dx, -0.8 + dy);
    ctx.bezierCurveTo(0.48 + dx, -0.88 + dy, 0.32 + dx, -0.94 + dy, 0.42 + dx, -1.04 + dy);
    ctx.stroke();
  }
  bee(room, -0.2, 0, 0.76, 1, { hat: 'chef', arms: [[0.62, -0.96], [0.3, -0.5]] });
  line(ctx, timber, 0.035, [[0.3, -0.98], [0.38, -0.74]]);
};

const library: Furnish = (room) => {
  const { ctx, timber, brights, pale, ink, a, b, rand, lamp } = room;
  const books = forkRand(rand);
  rect(ctx, timber, -0.72, -0.98, 0.84, 0.98, 0.02);
  for (let row = 0; row < 4; row++) {
    rect(ctx, lerpColor(timber, ink, 0.45), -0.68, -0.94 + row * 0.235, 0.76, 0.2);
    for (let x = -0.67; x < 0.02; ) {
      const [w, h, color, lean] = rolls(books, 4);
      const wide = 0.045 + w * 0.04;
      const high = 0.13 + h * 0.055;
      if (lean > 0.12) rect(ctx, pick([...brights, pale], color), x, -0.74 + row * 0.235 - high, wide - 0.006, high, 0.006);
      x += wide;
    }
  }
  poly(ctx, withAlpha(lamp, 0.24), [[0.52, -0.92], [0.72, -0.92], [0.78, -0.2], [0.24, -0.2]]);
  line(ctx, ink, 0.022, [[0.7, 0], [0.7, -0.9], [0.6, -0.96]]);
  poly(ctx, b, [[0.52, -1.0], [0.68, -1.02], [0.74, -0.88], [0.5, -0.88]]);
  rect(ctx, a, 0.1, -0.62, 0.2, 0.6, 0.09);
  rect(ctx, a, 0.12, -0.28, 0.5, 0.22, 0.07);
  bee(room, 0.36, -0.12, 0.7, 1, { hat: 'glasses', legs: false, arms: [[0.24, -0.42], [0.34, -0.42]] });
  line(ctx, room.stripe, 0.04, [[0.4, -0.18], [0.58, -0.16], [0.6, -0.04]]);
  poly(ctx, pale, [[0.5, -0.36], [0.62, -0.42], [0.62, -0.55], [0.5, -0.5]]);
  poly(ctx, b, [[0.62, -0.42], [0.75, -0.39], [0.75, -0.52], [0.62, -0.55]]);
};

const nursery: Furnish = (room) => {
  const { ctx, a, b, pale, timber, brights, ink } = room;
  line(ctx, ink, 0.012, [[0, -1.25], [0, -1.08]]);
  line(ctx, timber, 0.02, [[-0.24, -1.08], [0.24, -1.08]]);
  for (const [i, x] of [-0.24, 0, 0.24].entries()) {
    line(ctx, ink, 0.01, [[x, -1.08], [x, -0.98]]);
    ctx.fillStyle = pick(brights, (i * 0.37) % 1);
    ctx.beginPath();
    hexagon(ctx, x, -0.92, 0.065);
    ctx.fill();
  }
  for (const [x, y] of [[-0.46, -0.52], [-0.04, -0.52]]) {
    disc(ctx, pale, x, y, 0.19);
    ctx.fillStyle = a;
    ctx.beginPath();
    hexagon(ctx, x, y, 0.23);
    hexagon(ctx, x, y, 0.17);
    ctx.fill('evenodd');
    grub(room, x, y + 0.02, 0.13);
  }
  // A cradle on rockers.
  poly(ctx, b, [[-0.6, -0.26], [0.04, -0.26], [-0.04, -0.06], [-0.52, -0.06]]);
  arc(ctx, timber, 0.035, [-0.62, -0.05], [-0.28, 0.06], [0.06, -0.05]);
  ctx.save();
  ctx.beginPath();
  ctx.rect(-0.7, -0.6, 1, 0.34);
  ctx.clip();
  grub(room, -0.32, -0.24, 0.15);
  ctx.restore();
  bee(room, 0.46, 0, 0.78, -1, { hat: 'bow', hatColor: b, arms: [[0.6, -0.42], [0.22, -0.34]] });
  line(ctx, pale, 0.07, [[-0.02, -0.36], [-0.1, -0.41]]);
  line(ctx, room.cheek, 0.035, [[-0.12, -0.42], [-0.15, -0.44]]);
};

const pantry: Furnish = (room) => {
  const { ctx, timber, rand } = room;
  const own = forkRand(rand);
  for (const y of [-0.88, -0.56]) {
    rect(ctx, timber, -0.72, y, 1.44, 0.04);
    for (let i = 0; i < 6; i++) {
      const [level, size, gone] = rolls(own, 3);
      if (gone > 0.12 && Math.abs(-0.58 + i * 0.23) < (y < -0.8 ? 0.62 : 0.8)) jar(room, -0.58 + i * 0.23, y, 0.17 + size * 0.05, 0.35 + level * 0.65);
    }
  }
  jar(room, 0.52, 0, 0.42, 0.85);
  jar(room, 0.16, 0, 0.3, 0.5);
  bee(room, -0.32, 0, 0.74, 1, { hat: 'scarf', arms: [[0.42, -0.46], [0.36, -0.36]] });
  jar(room, 0.02, -0.2, 0.22, 0.8);
};

const bathroom: Furnish = (room) => {
  const { ctx, a, pale, sky, metal, wall, lamp, b } = room;
  ctx.strokeStyle = lerpColor(wall, pale, 0.4);
  ctx.lineWidth = 0.014;
  ctx.beginPath();
  for (let i = -4; i <= 4; i++) {
    ctx.moveTo(i * 0.18, 0);
    ctx.lineTo(i * 0.18, -0.54);
  }
  for (const y of [-0.18, -0.36, -0.54]) {
    ctx.moveTo(-0.8, y);
    ctx.lineTo(0.8, y);
  }
  ctx.stroke();
  roundWindow(room, 0.34, -0.88, 0.17, false);
  line(ctx, metal, 0.035, [[-0.62, -0.1], [-0.62, -1.0], [-0.4, -1.0]]);
  poly(ctx, metal, [[-0.47, -1.0], [-0.33, -1.0], [-0.26, -0.92], [-0.54, -0.92]]);
  for (let i = 0; i < 4; i++) line(ctx, sky, 0.016, [[-0.5 + i * 0.07, -0.88], [-0.5 + i * 0.07, -0.76]]);
  bee(room, 0.0, -0.16, 0.78, 1, { asleep: true, legs: false, arms: [[0.4, -0.52], [-0.24, -0.44]] });
  for (const [x, y, r] of [[-0.44, -0.44, 0.08], [-0.3, -0.48, 0.1], [0.2, -0.46, 0.11], [0.36, -0.48, 0.08], [0.5, -0.44, 0.09], [-0.12, -0.44, 0.08], [0.06, -0.43, 0.09]]) disc(ctx, pale, x, y, r);
  for (const [x, y, r] of [[0.56, -0.66, 0.04], [-0.3, -0.7, 0.035], [0.42, -0.62, 0.025]]) disc(ctx, withAlpha(pale, 0.7), x, y, r);
  ctx.fillStyle = a;
  ctx.beginPath();
  ctx.moveTo(-0.6, -0.42);
  ctx.lineTo(0.64, -0.42);
  ctx.bezierCurveTo(0.66, -0.12, 0.5, -0.07, 0.34, -0.07);
  ctx.lineTo(-0.3, -0.07);
  ctx.bezierCurveTo(-0.5, -0.07, -0.6, -0.16, -0.6, -0.42);
  ctx.fill();
  rect(ctx, pale, -0.65, -0.45, 1.34, 0.06, 0.03);
  for (const x of [-0.36, 0.36]) disc(ctx, metal, x, -0.035, 0.055, 0.04);
  disc(ctx, lamp, 0.5, -0.49, 0.05, 0.035);
  disc(ctx, lamp, 0.53, -0.54, 0.03);
  disc(ctx, b, 0.57, -0.535, 0.016, 0.01);
};

const workshop: Furnish = (room) => {
  const { ctx, wax, waxLight, waxDark, metal, timber, a } = room;
  for (const [x, kind] of [[-0.5, 0], [-0.28, 1], [-0.06, 2]]) {
    line(ctx, timber, 0.035, [[x, -0.98], [x, -0.78]]);
    if (kind === 0) rect(ctx, metal, x - 0.08, -1.0, 0.16, 0.07, 0.01);
    if (kind === 1) poly(ctx, metal, [[x - 0.05, -0.78], [x + 0.05, -0.78], [x + 0.03, -0.6], [x - 0.03, -0.6]]);
    if (kind === 2) disc(ctx, metal, x, -0.99, 0.05);
  }
  // A new comb grows cell by cell.
  for (const [col, row] of [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [0, 2]]) {
    const [x, y] = [0.66 - col * 0.235 - (row % 2) * 0.117, -0.13 - row * 0.204];
    ctx.fillStyle = (col + row) % 2 === 0 ? wax : waxLight;
    ctx.beginPath();
    hexagon(ctx, x, y, 0.132);
    ctx.fill();
    ctx.fillStyle = waxDark;
    ctx.beginPath();
    hexagon(ctx, x, y, 0.082);
    ctx.fill();
  }
  bee(room, -0.34, 0, 0.8, 1, { hat: 'helmet', hatColor: a, arms: [[0.34, -0.86], [0.46, -0.42]] });
  line(ctx, timber, 0.04, [[-0.14, -0.62], [0.0, -0.8]]);
  ctx.save();
  ctx.translate(0.02, -0.82);
  ctx.rotate(0.65);
  rect(ctx, metal, -0.11, -0.05, 0.22, 0.1, 0.02);
  ctx.restore();
};

const greenhouse: Furnish = (room) => {
  const { ctx, timber, metal, sky, rand, leaf } = room;
  const own = forkRand(rand);
  rect(ctx, timber, -0.74, -0.52, 0.74, 0.045);
  for (const [x, y, s] of [[-0.56, -0.52, 0.34], [-0.2, -0.52, 0.32], [-0.54, 0, 0.42], [-0.14, 0, 0.38]]) pot(room, x, y, s, own(), own());
  for (const x of [-0.5, -0.2, 0.12, 0.4]) {
    arc(ctx, leaf, 0.022, [x, -1.3 + Math.abs(x) * 0.56], [x + 0.05, -1.1], [x - 0.03, -1.0 + Math.abs(x) * 0.2]);
    for (let i = 0; i < 3; i++) disc(ctx, leaf, x + (i % 2 ? 0.05 : -0.03), -1.17 + i * 0.07 + Math.abs(x) * 0.36, 0.045, 0.022, i % 2 ? -0.5 : 0.5);
  }
  bee(room, 0.5, 0, 0.8, -1, { hat: 'scarf', arms: [[0.46, -0.44], [0.4, -0.38]] });
  poly(ctx, metal, [[0.02, -0.46], [0.24, -0.46], [0.22, -0.26], [0.04, -0.26]]);
  line(ctx, metal, 0.035, [[0.05, -0.32], [-0.06, -0.45]]);
  arc(ctx, metal, 0.028, [0.23, -0.44], [0.34, -0.4], [0.22, -0.29]);
  for (const [x, y] of [[-0.09, -0.38], [-0.12, -0.32], [-0.07, -0.31]]) disc(ctx, sky, x, y, 0.014, 0.022);
};

const musicRoom: Furnish = (room) => {
  const { ctx, timber, ink, brights, pale, a, rand, honey } = room;
  const own = forkRand(rand);
  for (let i = 0; i < 4; i++) {
    const [dx, dy, color] = rolls(own, 3);
    const [x, y] = [-0.5 + i * 0.32 + dx * 0.08, -0.92 - dy * 0.1 + Math.abs(i - 1.5) * 0.05];
    const tint = contrastingColor(room.wall, [pick(brights, color), pale, ink], 1.5);
    disc(ctx, tint, x, y, 0.045, 0.034, -0.3);
    line(ctx, tint, 0.02, [[x + 0.04, y - 0.01], [x + 0.04, y - 0.18], [x + 0.11, y - 0.14]]);
  }
  bee(room, 0.32, 0, 0.8, -1, { hat: 'bow', hatColor: a, arms: [[0.4, -0.62], [0.24, -0.3]] });
  // A cello between the two players.
  const wood = lerpColor(timber, honey, 0.35);
  disc(ctx, wood, -0.02, -0.19, 0.16, 0.16);
  disc(ctx, wood, -0.02, -0.4, 0.12, 0.11);
  rect(ctx, ink, -0.045, -0.84, 0.05, 0.6, 0.01);
  line(ctx, ink, 0.02, [[-0.07, -0.8], [0.03, -0.8]]);
  rect(ctx, pale, -0.075, -0.25, 0.11, 0.022);
  line(ctx, pale, 0.018, [[-0.2, -0.32], [0.24, -0.26]]);
  bee(room, -0.5, 0, 0.66, 1, { hat: 'none', arms: [[0.32, -0.62], [0.36, -0.56]] });
  poly(ctx, honey, [[-0.3, -0.39], [-0.3, -0.43], [-0.14, -0.52], [-0.14, -0.32]]);
};

const school: Furnish = (room) => {
  const { ctx, ink, pale, timber, lamp, cheek, a, leaf } = room;
  rect(ctx, timber, -0.6, -1.0, 0.86, 0.52, 0.02);
  rect(ctx, lerpColor(leaf, ink, 0.62), -0.56, -0.96, 0.78, 0.44);
  // The dance that tells where the flowers are.
  ctx.strokeStyle = pale;
  ctx.lineWidth = 0.018;
  ctx.beginPath();
  ctx.ellipse(-0.26, -0.74, 0.11, 0.13, 0, 0, TAU);
  ctx.moveTo(0.04, -0.74);
  ctx.ellipse(-0.06, -0.74, 0.1, 0.13, 0, 0, TAU);
  ctx.moveTo(-0.16, -0.62);
  for (let i = 1; i < 7; i++) ctx.lineTo(-0.16 + (i % 2 ? 0.02 : -0.02), -0.62 - i * 0.04);
  ctx.stroke();
  disc(ctx, lamp, -0.46, -0.87, 0.045);
  for (let i = 0; i < 5; i++) disc(ctx, cheek, 0.13 + Math.cos((i / 5) * TAU) * 0.035, -0.85 + Math.sin((i / 5) * TAU) * 0.035, 0.024);
  bee(room, 0.54, 0, 0.84, -1, { hat: 'glasses', arms: [[0.42, -0.72], [0.2, -0.3]] });
  line(ctx, timber, 0.02, [[0.18, -0.6], [0.0, -0.7]]);
  for (const x of [-0.54, -0.12]) {
    bee(room, x - 0.04, -0.02, 0.44, 1, { hat: x < -0.3 ? 'scarf' : 'none', hatColor: a, legs: false, arms: [[0.3, -0.36], [0.34, -0.34]] });
    rect(ctx, timber, x - 0.1, -0.17, 0.34, 0.035, 0.01);
    rect(ctx, timber, x + 0.16, -0.16, 0.03, 0.16);
    rect(ctx, pale, x + 0.03, -0.19, 0.13, 0.02);
  }
};

const tearoom: Furnish = (room) => {
  const { ctx, a, b, pale, brights, rand, cheek } = room;
  pendant(room, 0, -0.98);
  const [cake] = rolls(rand, 1);
  bee(room, -0.5, 0, 0.72, 1, { hat: 'bow', hatColor: a, arms: [[0.36, -0.52], [0.3, -0.46]] });
  bee(room, 0.5, 0, 0.72, -1, { hat: 'scarf', hatColor: b, arms: [[0.36, -0.52], [0.3, -0.46]] });
  table(room, -0.3, 0.6, 0.3);
  poly(ctx, pale, [[-0.32, -0.34], [0.32, -0.34], [0.33, -0.18], [0.22, -0.22], [0.11, -0.17], [0, -0.22], [-0.11, -0.17], [-0.22, -0.22], [-0.33, -0.18]]);
  const cream = pick(brights, cake);
  rect(ctx, cream, -0.11, -0.47, 0.22, 0.13, 0.02);
  rect(ctx, pale, -0.12, -0.5, 0.24, 0.055, 0.025);
  disc(ctx, cheek, 0, -0.53, 0.028);
  for (const x of [-0.22, 0.22]) {
    rect(ctx, a, x - 0.045, -0.42, 0.09, 0.075, [0.01, 0.01, 0.035, 0.035]);
    arc(ctx, withAlpha(pale, 0.8), 0.018, [x, -0.45], [x + 0.04, -0.5], [x, -0.56]);
  }
};

const pollenStore: Furnish = (room) => {
  const { ctx, brights, rand, timber, honeyLight } = room;
  const own = forkRand(rand);
  for (const [row, count] of [[0, 8], [1, 7], [2, 5], [3, 3]]) {
    for (let i = 0; i < count; i++) {
      const [dx, color, r] = rolls(own, 3);
      const x = 0.36 + (i - (count - 1) / 2) * 0.115 + (dx - 0.5) * 0.03;
      if (x > 0.76) continue;
      const tint = pick([...brights, honeyLight], color);
      disc(ctx, tint, x, -0.07 - row * 0.11, 0.07 + r * 0.012);
      disc(ctx, lerpColor(tint, room.pale, 0.45), x - 0.02, -0.09 - row * 0.11, 0.02);
    }
  }
  roundWindow(room, 0.3, -0.86, 0.16, false);
  bee(room, -0.36, 0, 0.8, 1, { arms: [[0.42, -0.46], [0.34, -0.42]], hat: 'none' });
  poly(ctx, timber, [[-0.1, -0.44], [0.2, -0.44], [0.15, -0.24], [-0.05, -0.24]]);
  for (const [i, x] of [-0.05, 0.05, 0.15].entries()) disc(ctx, pick(brights, (i * 0.31 + 0.1) % 1), x, -0.46, 0.06);
};

const gate: Furnish = (room) => {
  const { ctx, sky, leaf, lamp, pale, brights, waxLight, metal, timber, a } = room;
  // The way out, with a meadow beyond.
  disc(ctx, waxLight, 0.24, -0.46, 0.5, 0.52);
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(0.24, -0.46, 0.44, 0.46, 0, 0, TAU);
  ctx.clip();
  rect(ctx, sky, -0.3, -1, 1.1, 1);
  disc(ctx, lamp, 0.42, -0.72, 0.09);
  disc(ctx, pale, 0.08, -0.68, 0.13, 0.05);
  disc(ctx, leaf, 0.1, 0.0, 0.5, 0.24);
  disc(ctx, lerpColor(leaf, pale, 0.2), 0.52, 0.02, 0.4, 0.22);
  for (const [i, x] of [-0.02, 0.18, 0.4, 0.56].entries()) {
    line(ctx, leaf, 0.02, [[x, -0.1], [x, -0.28]]);
    for (let k = 0; k < 5; k++) disc(ctx, pick(brights, (i * 0.29) % 1), x + Math.cos((k / 5) * TAU) * 0.035, -0.3 + Math.sin((k / 5) * TAU) * 0.035, 0.028);
    disc(ctx, lamp, x, -0.3, 0.02);
  }
  ctx.restore();
  line(ctx, timber, 0.03, [[-0.2, 0], [-0.2, -0.96]]);
  poly(ctx, metal, [[-0.27, -0.94], [-0.2, -1.14], [-0.13, -0.94]]);
  bee(room, -0.42, 0, 0.84, 1, { hat: 'helmet', hatColor: metal, arms: [[0.26, -0.56], [0.24, -0.36]] });
  ctx.save();
  ctx.translate(0.42, -0.5);
  ctx.rotate(-0.4);
  bee(room, 0, 0.18, 0.36, -1, { legs: false, hat: 'scarf', hatColor: a });
  ctx.restore();
};

const studio: Furnish = (room) => {
  const { ctx, timber, pale, brights, leaf, rand, lamp } = room;
  const [first, second] = rolls(rand, 2);
  line(ctx, timber, 0.03, [[0.18, 0], [0.38, -0.92], [0.6, 0]]);
  rect(ctx, pale, 0.12, -0.84, 0.54, 0.5, 0.01);
  const petal = pick(brights, first);
  line(ctx, leaf, 0.03, [[0.39, -0.37], [0.39, -0.56]]);
  for (let i = 0; i < 6; i++) disc(ctx, petal, 0.39 + Math.cos((i / 6) * TAU) * 0.085, -0.64 + Math.sin((i / 6) * TAU) * 0.085, 0.058);
  disc(ctx, lamp, 0.39, -0.64, 0.055);
  rect(ctx, timber, 0.1, -0.35, 0.58, 0.035);
  for (const [i, [x, y, w]] of ([[-0.56, -0.9, 0.2], [-0.24, -1.0, 0.22]] as const).entries()) {
    rect(ctx, timber, x, y, w, w * 1.1);
    rect(ctx, pick(brights, (second + i * 0.4) % 1), x + 0.025, y + 0.025, w - 0.05, w * 1.1 - 0.05);
    disc(ctx, pale, x + w / 2, y + w * 0.55, w * 0.2);
  }
  bee(room, -0.28, 0, 0.8, 1, { hat: 'nightcap', hatColor: room.b, arms: [[0.52, -0.66], [0.3, -0.34]] });
  line(ctx, timber, 0.025, [[0.1, -0.5], [0.24, -0.58]]);
  disc(ctx, timber, 0.0, -0.27, 0.11, 0.07, -0.2);
  for (const [i, dx] of [-0.05, 0, 0.05].entries()) disc(ctx, pick(brights, (i * 0.33 + 0.05) % 1), dx, -0.28, 0.022);
};

const observatory: Furnish = (room) => {
  const { ctx, sky, lamp, pale, metal, timber, b } = room;
  const night = lerpColor(sky, '#000000', 0.5);
  poly(ctx, night, [[0.08, -1.14], [0.62, -0.9], [0.62, -0.44], [0.08, -0.44]]);
  for (const [x, y, r] of [[0.2, -0.94, 0.018], [0.34, -0.68, 0.014], [0.5, -0.84, 0.02], [0.28, -0.54, 0.014], [0.54, -0.54, 0.016], [0.16, -0.74, 0.013]]) disc(ctx, pale, x, y, r);
  disc(ctx, lamp, 0.42, -0.9, 0.06);
  line(ctx, timber, 0.035, [[-0.02, 0], [0.06, -0.46], [0.18, 0]]);
  ctx.save();
  ctx.translate(0.06, -0.5);
  ctx.rotate(-0.5);
  rect(ctx, metal, -0.26, -0.05, 0.3, 0.1, 0.02);
  rect(ctx, b, 0.02, -0.075, 0.32, 0.15, 0.03);
  ctx.restore();
  bee(room, -0.36, 0, 0.8, 1, { hat: 'scarf', arms: [[0.32, -0.52], [0.28, -0.4]] });
  rect(ctx, timber, 0.4, -0.2, 0.3, 0.2, 0.01);
  disc(ctx, sky, 0.55, -0.31, 0.11);
  disc(ctx, room.leaf, 0.52, -0.33, 0.05, 0.035);
};

const ROOMS: readonly Furnish[] = [
  bedroom, kitchen, library, nursery, pantry, bathroom, workshop, greenhouse,
  musicRoom, school, tearoom, pollenStore, gate, studio, observatory,
];

/** What goes on above a pool of honey. The origin lies on its surface, and `s` scales the scene to the room left. */
const HONEY_SCENES: readonly ((room: Room, s: number) => void)[] = [
  // Bathing in a ring
  (room, s) => {
    const { ctx, a, pale, honey } = room;
    bee(room, 0.05, s * 0.12, s * 0.86, 1, { legs: false, arms: [[0.42, -0.5], [-0.3, -0.42]] });
    disc(ctx, a, 0.05, s * 0.02, s * 0.36, s * 0.11);
    for (const dx of [-0.25, 0, 0.25]) disc(ctx, pale, 0.05 + dx * s, s * (0.05 + (dx === 0 ? 0.03 : 0)), s * 0.05, s * 0.035);
    disc(ctx, honey, 0.05, s * 0.14, s * 0.42, s * 0.07);
  },
  // Out in a boat
  (room, s) => {
    const { ctx, a, b, pale, timber } = room;
    bee(room, -0.16 * s, s * 0.04, s * 0.7, 1, { legs: false, hat: 'scarf', hatColor: b, arms: [[0.5, -0.46], [0.36, -0.3]] });
    line(ctx, timber, s * 0.03, [[s * 0.3, 0], [s * 0.3, -s * 0.92]]);
    poly(ctx, pale, [[s * 0.33, -s * 0.9], [s * 0.66, -s * 0.26], [s * 0.33, -s * 0.26]]);
    poly(ctx, a, [[-s * 0.56, -s * 0.18], [s * 0.66, -s * 0.18], [s * 0.46, s * 0.06], [-s * 0.38, s * 0.06]]);
    line(ctx, pale, s * 0.025, [[-s * 0.48, -s * 0.1], [s * 0.57, -s * 0.1]]);
  },
  // A ladder and a dipper
  (room, s) => {
    const { ctx, timber, honeyLight } = room;
    for (const x of [-0.5, -0.24]) line(ctx, timber, s * 0.035, [[x * s, s * 0.2], [x * s, -s * 0.85]]);
    for (let y = -0.75; y < 0.1; y += 0.17) line(ctx, timber, s * 0.028, [[-s * 0.5, y * s], [-s * 0.24, y * s]]);
    bee(room, -s * 0.32, -s * 0.06, s * 0.72, 1, { hat: 'bow', hatColor: room.a, arms: [[0.66, -0.5], [0.52, -0.38]] });
    line(ctx, timber, s * 0.045, [[s * 0.1, -s * 0.44], [s * 0.42, -s * 0.24]]);
    for (const i of [0, 1, 2, 3]) disc(ctx, i % 2 ? timber : honeyLight, s * (0.4 + i * 0.045), -s * (0.25 - i * 0.03), s * 0.03, s * (i === 0 || i === 3 ? 0.08 : 0.11), 0.56);
    line(ctx, honeyLight, s * 0.03, [[s * 0.5, -s * 0.12], [s * 0.5, 0]]);
  },
  // Sipping through a straw on a shelf
  (room, s) => {
    const { ctx, cheek, timber } = room;
    rect(ctx, timber, s * 0.02, -s * 0.18, 0.9, s * 0.05, s * 0.01);
    bee(room, s * 0.4, -s * 0.16, s * 0.74, -1, { hat: 'glasses', arms: [[0.4, -0.54], [0.34, -0.42]] });
    line(ctx, cheek, s * 0.035, [[s * 0.24, -s * 0.68], [s * 0.06, -s * 0.66], [-s * 0.16, s * 0.12]]);
  },
];

/** The hall takes up three cells: two side by side and the one above them. Its unit is still one cell radius. */
function drawHall(room: Room) {
  const { ctx, a, b, pale, lamp, ink, timber, cheek, honey } = room;
  // Banners and a chandelier
  for (const side of [-1, 1]) {
    poly(ctx, side < 0 ? a : b, [[side * 1.02 - 0.15, -1.06], [side * 1.02 + 0.15, -1.06], [side * 1.02 + 0.15, -0.5], [side * 1.02, -0.62], [side * 1.02 - 0.15, -0.5]]);
    ctx.fillStyle = lamp;
    ctx.beginPath();
    hexagon(ctx, side * 1.02, -0.86, 0.085);
    ctx.fill();
  }
  line(ctx, ink, 0.02, [[0, -2.7], [0, -2.1]]);
  arc(ctx, honey, 0.04, [-0.42, -2.1], [0, -1.86], [0.42, -2.1]);
  for (const x of [-0.42, -0.21, 0, 0.21, 0.42]) {
    const y = -2.1 + (1 - (x / 0.42) ** 2) * 0.11;
    rect(ctx, pale, x - 0.025, y - 0.13, 0.05, 0.13);
    disc(ctx, withAlpha(lamp, 0.25), x, y - 0.19, 0.14);
    disc(ctx, lamp, x, y - 0.18, 0.032, 0.055);
  }
  // Steps, carpet and throne
  rect(ctx, timber, -0.86, -0.1, 1.72, 0.1, 0.01);
  rect(ctx, lerpColor(timber, pale, 0.2), -0.68, -0.2, 1.36, 0.1, 0.01);
  poly(ctx, cheek, [[-0.24, -0.2], [0.24, -0.2], [0.34, 0], [-0.34, 0]]);
  ctx.fillStyle = b;
  ctx.beginPath();
  ctx.moveTo(-0.5, -0.2);
  ctx.lineTo(-0.5, -1.25);
  ctx.quadraticCurveTo(0, -1.85, 0.5, -1.25);
  ctx.lineTo(0.5, -0.2);
  ctx.fill();
  ctx.fillStyle = a;
  ctx.beginPath();
  ctx.moveTo(-0.38, -0.3);
  ctx.lineTo(-0.38, -1.2);
  ctx.quadraticCurveTo(0, -1.64, 0.38, -1.2);
  ctx.lineTo(0.38, -0.3);
  ctx.fill();
  for (const [x, y] of [[-0.5, -1.27], [0.5, -1.27], [0, -1.56]]) disc(ctx, lamp, x, y, 0.06);
  bee(room, -0.02, -0.18, 1.2, 1, { hat: 'crown', arms: [[0.42, -0.5], [-0.24, -0.34]] });
  // Robe and sceptre
  poly(ctx, cheek, [[-0.24, -0.84], [-0.1, -0.9], [-0.16, -0.24], [-0.42, -0.2]]);
  line(ctx, pale, 0.05, [[-0.42, -0.22], [-0.15, -0.25]]);
  line(ctx, lamp, 0.035, [[0.48, -0.5], [0.52, -1.0]]);
  disc(ctx, honey, 0.52, -1.06, 0.075);
  // Courtiers bring gifts.
  bee(room, -0.98, 0, 0.72, 1, { hat: 'bow', hatColor: b, arms: [[0.42, -0.44], [0.36, -0.36]] });
  jar(room, -0.64, -0.24, 0.24, 0.9);
  bee(room, 1.0, 0, 0.72, -1, { hat: 'scarf', hatColor: a, arms: [[0.42, -0.44], [0.36, -0.36]] });
  pot(room, 0.68, -0.22, 0.3, 0.2, 0.6);
  bee(room, -1.4, 0, 0.6, 1, { hat: 'helmet', hatColor: room.metal });
  bee(room, 1.42, 0, 0.6, -1, { hat: 'helmet', hatColor: room.metal });
}

// scheme-mode: semantic — the yellowest foreground makes bees, wax and honey, all foregrounds furnish the rooms
export const honeycombBeeCity: PatternGenerator = {
  name: 'honeycomb-bee-city',
  displayName: 'Honeycomb Bee City',
  description:
    'A cut-open honeycomb where every cell is a home: bees sleep, cook, read, bathe, make music and feed their babies next to cells full of honey, and a queen holds court in her hall. Cute, busy, hidden details, hive.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const roomShare = getParam(options, paramDefs, 'rooms');
    const honeyLevel = getParam(options, paramDefs, 'honey');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { width, height } = options;
    const radius = (Math.min(width, height) * 0.2 * cellSize) / granularity;
    const place = forkPlaces(rand);
    const start = rolls(place(0), 2);
    const shuffle = rolls(place(4), ROOMS.length);
    const order = ROOMS.map((_, i) => i).sort((p, q) => shuffle[p] - shuffle[q]);

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = withoutColor(withoutColor(byLight, ink), pale);
    const colors = found.some((color) => color !== pale) ? found : [0.3, 0.5, 0.7].map((t) => lerpColor(ink, pale, t));
    const vivid = [...colors, ...(chroma(pale) > 0.35 ? [pale] : [])];
    const gold = nearestHue(vivid, 44);
    const amber = nearestHue(vivid, 32);
    const dark = bg === ink;
    const wax = lerpColor(lerpColor(gold, pale, 0.28), ink, dark ? 0.36 : 0.04);
    const base: Palette = {
      ink,
      pale,
      bee: lerpColor(gold, pale, 0.1),
      face: lerpColor(gold, pale, 0.55),
      stripe: lerpColor(ink, gold, 0.06),
      cheek: nearestHue(colors, 6),
      wax,
      waxLight: lerpColor(wax, pale, 0.42),
      waxDark: lerpColor(lerpColor(wax, amber, 0.4), ink, 0.42),
      honey: lerpColor(lerpColor(gold, amber, 0.5), ink, 0.12),
      honeyLight: lerpColor(gold, pale, 0.45),
      honeyDark: lerpColor(amber, ink, 0.42),
      leaf: nearestHue(colors, 130),
      sky: lerpColor(nearestHue(colors, 205), pale, 0.35),
      lamp: lerpColor(gold, pale, 0.4),
      timber: lerpColor(nearestHue(colors, 25), ink, 0.42),
      metal: lerpColor(lerpColor(ink, pale, 0.55), nearestHue(colors, 205), 0.2),
      brights: colors,
    };

    // The comb itself, with the light on the upper edges of its walls.
    ctx.fillStyle = base.wax;
    ctx.fillRect(0, 0, width, height);

    const [stepX, stepY] = [ROOT3 * radius, 1.5 * radius];
    const originX = width / 2 + (start[0] - 0.5) * stepX;
    const originY = height / 2 + (start[1] - 0.5) * stepY * 0.8;
    const centre = (col: number, row: number): Dot => [originX + (col + (row & 1) * 0.5) * stepX, originY + row * stepY];
    const inner = radius * 0.895;
    const floor = 0.42;
    const cool = withoutColor(withoutColor(colors, gold), amber);
    const walls = cool.length > 0 ? cool : colors;
    const wall = (roll: number, tone: number) => lerpColor(lerpColor(pick(walls, roll), dark ? ink : pale, dark ? 0.55 : 0.5), wax, 0.1 + tone * 0.12);

    /** The side walls of a cell: its roof lies in shadow, its lower walls catch the light. */
    const depth = (middle: number) => {
      const shade = ctx.createLinearGradient(0, middle - inner, 0, middle + inner);
      shade.addColorStop(0, lerpColor(base.waxDark, ink, 0.25));
      shade.addColorStop(0.45, base.waxDark);
      shade.addColorStop(1, lerpColor(base.waxDark, wax, 0.75));
      return shade;
    };
    /** Inside of a cell or hall: `trace` adds its outline at a given radius to the path. */
    const niche = (trace: (r: number, dy: number) => void, back: string, middle: number) => {
      ctx.fillStyle = base.waxLight;
      ctx.beginPath();
      trace(inner * 1.045, -inner * 0.012);
      ctx.fill();
      ctx.beginPath();
      trace(inner, 0);
      ctx.fillStyle = depth(middle);
      ctx.fill();
      ctx.fillStyle = back;
      ctx.beginPath();
      trace(inner * 0.89, inner * 0.03);
      ctx.fill();
    };
    const roomAt = (x: number, y: number, back: string, own: Rand, tint: number): Room => {
      ctx.save();
      ctx.translate(x, y + floor * inner);
      ctx.scale(inner, inner);
      const choice = colors.filter((color) => contrastRatio(color, back) > 1.35);
      const usable = choice.length > 1 ? choice : [lerpColor(back, ink, 0.5), lerpColor(back, pale, 0.6), ...choice];
      return { ...base, ctx, wall: back, a: pick(usable, tint), b: pick(usable, (tint + 0.45) % 1), rand: own };
    };
    /** Floor boards, and under them a tank that the honey control fills. */
    const drawFloor = (half: number, bottoms: readonly number[]) => {
      ctx.fillStyle = base.waxLight;
      ctx.beginPath();
      ctx.moveTo(-half, 0.02);
      ctx.lineTo(half, 0.02);
      ctx.lineTo(half - 0.1, -0.09);
      ctx.lineTo(-half + 0.1, -0.09);
      ctx.fill();
      for (const x of bottoms) {
        poly(ctx, base.honeyDark, [[x - 0.87, 0.02], [x + 0.87, 0.02], [x + 0.87, 0.08], [x, 0.58], [x - 0.87, 0.08]]);
        const top = mix(0.42, 0.1, honeyLevel);
        const reach = Math.min(0.87, (0.58 - top) * ROOT3);
        poly(ctx, base.honey, [[x - reach, top], [x + reach, top], [x, 0.58]]);
        rect(ctx, base.honeyLight, x - reach + 0.05, top, reach * 2 - 0.1, 0.028, 0.012);
      }
      rect(ctx, base.timber, -half, 0.0, half * 2, 0.055);
    };

    // ── Which cells belong to a hall ──
    const [spanX, spanY] = [7, 5];
    const hallOf = (col: number, row: number) => {
      const [mx, my] = [Math.floor((col + 3) / spanX), Math.floor((row + 2) / spanY)];
      const [dx, dy] = rolls(place(1, mx, my), 2);
      // The lower left cell of the hall.
      const left = mx * spanX - 3 + 1 + Math.floor(dx * 4);
      const low = my * spanY - 2 + 2 + Math.floor(dy * 2);
      return { left, low, seat: place(2, mx, my) };
    };
    const [cols, rows] = [Math.ceil(width / 2 / stepX) + 2, Math.ceil(height / 2 / stepY) + 2];
    const seen = (x: number, y: number, r: number) => x > -r && x < width + r && y > -r && y < height + r;
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const { left, low, seat } = hallOf(col, row);
        const [x, y] = centre(col, row);
        const over = low - 1;
        const topCol = left + (low & 1 ? 1 : 0);
        if (row === over && col === topCol) continue;
        if (row === low && col === left + 1) {
          // Draw the hall once, from its lower right cell. Its outline is three cells melted into one.
          const [ax, ay] = centre(left, low);
          const [cx, cy] = [(ax + x) / 2, ay];
          if (!seen(cx, cy - radius * 0.5, radius * 2.6)) continue;
          const [tone, tint] = rolls(seat, 2);
          const half = ROOT3 / 2;
          const back = wall(tone, tint);
          niche((r, dy) => {
            const [h, w, reach] = [r / 2, r * half, stepX / 2];
            const waist = -r - (reach - w) / ROOT3;
            const points: Dot[] = [
              [0, -stepY - r], [w, -stepY - h], [w, waist], [reach + w, -h], [reach + w, h], [reach, r],
              [0, r - reach / ROOT3], [-reach, r], [-reach - w, h], [-reach - w, -h], [-w, waist], [-w, -stepY - h],
            ];
            points.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(cx + px, cy + py + dy) : ctx.lineTo(cx + px, cy + py + dy)));
            ctx.closePath();
          }, back, cy);
          const room = roomAt(cx, cy, back, forkRand(seat), tint);
          drawFloor((stepX / 2 + inner * 0.866) / inner - 0.02, [-stepX / 2 / inner, stepX / 2 / inner]);
          drawHall(room);
          ctx.restore();
          continue;
        }
        if (row === low && col === left) continue;
        if (!seen(x, y, radius)) continue;
        const own = place(3, col, row);
        const [kind, choice, tone, tint, level, extra] = rolls(own, 6);
        const inside = forkRand(own);
        const hex = (r: number, dy: number) => hexagon(ctx, x, y + dy, r);
        if (kind < roomShare * 0.94) {
          const back = wall(tone, tint);
          niche(hex, back, y);
          const room = roomAt(x, y, back, inside, tint);
          ctx.beginPath();
          hexagon(ctx, 0, -floor, 0.99);
          ctx.clip();
          drawFloor(0.86, [0]);
          if (extra < 0.5) ctx.scale(-1, 1);
          // Steps of 1 and 4 through the shuffled list keep equal rooms far apart.
          const at = (((col + row * 4) % ROOMS.length) + ROOMS.length) % ROOMS.length;
          ROOMS[order[at]](room);
          ctx.restore();
          continue;
        }
        if (extra < 0.24 + honeyLevel * 0.42) {
          // Honey with a level surface.
          niche(hex, base.waxDark, y);
          ctx.save();
          ctx.beginPath();
          hexagon(ctx, x, y, inner);
          ctx.clip();
          const top = y + inner * mix(0.55, -0.62, honeyLevel * mix(0.75, 1.1, level));
          rect(ctx, base.honey, x - inner, top, inner * 2, inner * 2);
          rect(ctx, base.honeyLight, x - inner, top, inner * 2, inner * 0.05);
          const drops = forkRand(inside);
          for (let i = 0; i < 6; i++) {
            const [bx, by, r] = rolls(drops, 3);
            const depth = mix(0.15, 0.95, by) * (y + inner - top);
            disc(ctx, withAlpha(base.honeyLight, 0.75), x + (bx - 0.5) * inner * 1.1, top + depth, inner * mix(0.02, 0.06, r));
          }
          ctx.strokeStyle = withAlpha(base.pale, 0.5);
          ctx.lineWidth = inner * 0.05;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(x - inner * 0.62, Math.max(top + inner * 0.14, y - inner * 0.16));
          ctx.lineTo(x - inner * 0.62, y + inner * 0.3);
          ctx.stroke();
          ctx.restore();
          const free = (top - y) / inner + 1;
          if (free > 0.62) {
            const room = roomAt(x, y - (y + floor * inner - top), base.honey, inside, tint);
            ctx.beginPath();
            hexagon(ctx, 0, (y - top) / inner, 0.99);
            ctx.clip();
            HONEY_SCENES[Math.floor(choice * HONEY_SCENES.length)](room, Math.min(1, free / 1.12));
            ctx.restore();
          }
        } else if (extra < 0.84) {
          // A capped cell: a domed lid of fresh wax.
          ctx.fillStyle = base.waxDark;
          ctx.beginPath();
          hexagon(ctx, x, y, inner);
          ctx.fill();
          for (const [r, color, dy] of [[0.95, lerpColor(wax, base.honey, 0.5), 0], [0.82, lerpColor(wax, base.honey, 0.2), -0.025]] as const) {
            ctx.fillStyle = color;
            ctx.beginPath();
            hexagon(ctx, x, y + dy * inner, inner * r);
            ctx.fill();
          }
          ctx.save();
          ctx.translate(x, y - inner * 0.02);
          ctx.scale(inner, inner);
          line(ctx, base.waxLight, 0.06, [[-0.6, 0.22], [-0.6, -0.34], [-0.1, -0.63]]);
          const seal = lerpColor(wax, base.waxDark, 0.42);
          if (choice < 0.4) {
            for (let i = 0; i < 6; i++) disc(ctx, seal, Math.cos((i / 6) * TAU + 0.5) * 0.24, Math.sin((i / 6) * TAU + 0.5) * 0.24, 0.135);
            disc(ctx, base.waxLight, 0, 0, 0.12);
          } else if (choice < 0.7) {
            for (let i = 0; i < 7; i++) {
              const [hx, hy] = i === 6 ? [0, 0] : [Math.cos((i / 6) * TAU) * 0.27, Math.sin((i / 6) * TAU) * 0.27];
              ctx.fillStyle = i === 6 ? base.waxLight : seal;
              ctx.beginPath();
              hexagon(ctx, hx, hy, 0.135);
              ctx.fill();
            }
          } else {
            ctx.fillStyle = seal;
            ctx.beginPath();
            ctx.moveTo(0, 0.32);
            ctx.bezierCurveTo(-0.56, -0.06, -0.24, -0.42, 0, -0.14);
            ctx.bezierCurveTo(0.24, -0.42, 0.56, -0.06, 0, 0.32);
            ctx.fill();
          }
          ctx.restore();
        } else {
          // A baby in its cell.
          niche(hex, lerpColor(base.waxDark, pale, 0.2), y);
          const room = roomAt(x, y, base.waxDark, inside, tint);
          disc(ctx, base.honeyLight, 0, -0.1, 0.62, 0.32);
          grub(room, 0, -0.42, 0.44);
          ctx.restore();
        }
      }
    }
  },
};
