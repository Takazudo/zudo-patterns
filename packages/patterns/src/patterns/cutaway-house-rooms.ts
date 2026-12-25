import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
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
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'roomSize', label: 'Room Size', min: 21, max: 36, step: 1, defaultValue: 27 },
  { type: 'slider', key: 'clutter', label: 'Clutter', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'stairs', label: 'Stairs', min: 0.3, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

interface Palette {
  bg: string;
  ink: string;
  pale: string;
  wood: string;
  leaf: string;
  metal: string;
  lamp: string;
  water: string;
  skins: string[];
  /** Skin made of the palette's own tints, which only lightness sets apart from what is around it. */
  tinted: boolean;
  hairs: string[];
  brights: string[];
}

/**
 * One room, seen straight on. Its unit is the height of its floor, the origin
 * is where the left wall meets the floor, and up is negative.
 */
interface Room extends Palette {
  ctx: Ctx;
  w: number;
  /** Height of the ceiling. */
  c: number;
  wall: string;
  /** Furniture colours that stand out from the wallpaper. */
  a: string;
  b: string;
  timber: string;
  rand: Rand;
  /** Draws an extra when the clutter control allows it, on a stream of its own. */
  extra: (draw: (rand: Rand) => void) => void;
}

/** The palette's blue at the lightness of open air, without going grey. */
function daylight(blue: string, lightness: number): string {
  const { h, s } = rgbToHsl(...hexToRgb(blue));
  return rgbToHex(...hslToRgb(h, s < 8 ? s : 46, lightness));
}

// ── Shapes ──────────────────────────────────────────────────────────────────

function rect(ctx: Ctx, x: number, y: number, w: number, h: number, color: string, r: number | number[] = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function disc(ctx: Ctx, x: number, y: number, rx: number, ry: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
  ctx.fill();
}

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.stroke();
}

// ── People and the cat ──────────────────────────────────────────────────────

/** Skin and hair of one person: tints are told apart from `ground` and from each other. */
function complexion(room: Room, skinRoll: number, hairRoll: number, ground: string): [string, string] {
  const [skin, hair] = [pick(room.skins, skinRoll), pick(room.hairs, hairRoll)];
  if (!room.tinted) return [skin, hair];
  const tone = contrastingColor(ground, [skin, ...room.skins], 1.5);
  return [tone, contrastingColor(tone, [hair, room.ink, room.pale], 1.6)];
}

type Pose = 'stand' | 'walk' | 'sit' | 'reach' | 'climb';

const JOINTS: Record<Pose, { hip: Dot; neck: Dot; legs: Dot[][]; arms: Dot[][] }> = {
  stand: { hip: [0, -0.27], neck: [0, -0.44], legs: [[[-0.028, -0.13], [-0.03, 0]], [[0.028, -0.13], [0.032, 0]]], arms: [[[-0.075, -0.34], [-0.07, -0.25]], [[0.08, -0.34], [0.11, -0.27]]] },
  walk: { hip: [0, -0.265], neck: [0.012, -0.435], legs: [[[-0.03, -0.14], [-0.09, -0.02]], [[0.055, -0.15], [0.065, 0]]], arms: [[[-0.075, -0.33], [-0.05, -0.24]], [[0.07, -0.33], [0.12, -0.3]]] },
  sit: { hip: [0, -0.19], neck: [0, -0.36], legs: [[[0.12, -0.2], [0.115, 0]], [[0.14, -0.19], [0.15, 0]]], arms: [[[0.03, -0.26], [0.12, -0.27]], [[0.045, -0.25], [0.135, -0.25]]] },
  reach: { hip: [0, -0.27], neck: [0.005, -0.44], legs: [[[-0.028, -0.13], [-0.03, 0]], [[0.028, -0.13], [0.032, 0]]], arms: [[[-0.06, -0.35], [-0.02, -0.28]], [[0.09, -0.4], [0.16, -0.46]]] },
  climb: { hip: [0, -0.26], neck: [0.015, -0.43], legs: [[[-0.02, -0.12], [-0.02, 0]], [[0.075, -0.2], [0.06, -0.09]]], arms: [[[0.06, -0.4], [0.1, -0.5]], [[0.09, -0.34], [0.12, -0.38]]] },
};

function person(room: Room, x: number, y: number, pose: Pose, face: 1 | -1, rand: Rand, size = 1) {
  const { ctx } = room;
  const [skinRoll, hairRoll, shirtRoll, lowRoll, style] = rolls(rand, 5);
  const [own, hair] = complexion(room, skinRoll, hairRoll, room.wall);
  const skin = contrastingColor(room.wall, [own, ...room.skins], 1.25);
  const shirt = contrastingColor(room.wall, [pick(room.brights, shirtRoll), room.a, room.pale, room.ink], 1.35);
  const low = contrastingColor(shirt, [pick(room.brights, lowRoll), room.ink, room.pale], 1.35);
  const { hip, neck, legs, arms } = JOINTS[pose];
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(face * size, size);
  const arm = (i: number) => {
    line(ctx, shirt, 0.045, [[neck[0], neck[1] + 0.035], arms[i][0]]);
    line(ctx, skin, 0.034, arms[i]);
  };
  arm(0);
  for (const leg of legs) {
    const [fx, fy] = leg[leg.length - 1];
    line(ctx, low, 0.054, [hip, ...leg.slice(0, -1), [fx, fy - 0.032]]);
    rect(ctx, fx - 0.028, fy - 0.024, 0.075, 0.034, room.ink, 0.014);
  }
  line(ctx, skin, 0.04, [neck, [neck[0], neck[1] - 0.05]]);
  line(ctx, shirt, 0.105, [[neck[0], neck[1] + 0.045], [hip[0], hip[1] - 0.02]]);
  if (style < 0.4 && pose !== 'sit') poly(ctx, shirt, [[-0.05, neck[1] + 0.06], [0.05, neck[1] + 0.06], [0.095, hip[1] + 0.13], [-0.095, hip[1] + 0.13]]);
  arm(1);
  const [hx, hy] = [neck[0] + 0.006, neck[1] - 0.088];
  if (style > 0.25 && style < 0.62) disc(ctx, hx - 0.03, hy + 0.022, 0.05, 0.07, hair);
  disc(ctx, hx, hy, 0.053, 0.058, skin);
  ctx.fillStyle = hair;
  ctx.beginPath();
  ctx.ellipse(hx - 0.008, hy - 0.012, 0.06, 0.06, 0, Math.PI * 0.72, Math.PI * 1.93);
  ctx.quadraticCurveTo(hx + 0.01, hy - 0.012, hx - 0.03, hy + 0.03);
  ctx.fill();
  if (style < 0.16) disc(ctx, hx - 0.03, hy - 0.07, 0.03, 0.03, hair);
  disc(ctx, hx + 0.032, hy + 0.004, 0.0065, 0.0085, room.ink);
  ctx.restore();
}

function cat(room: Room, x: number, y: number, rand: Rand) {
  const { ctx } = room;
  const [pose, coat, side] = rolls(rand, 3);
  const color = contrastingColor(room.wall, coat < 0.5 ? [room.ink, room.pale] : [room.pale, room.ink], 1.8);
  const eye = color === room.ink ? room.lamp : room.ink;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(side < 0.5 ? 1 : -1, 1);
  const head = (hx: number, hy: number) => {
    disc(ctx, hx, hy, 0.042, 0.036, color);
    poly(ctx, color, [[hx - 0.04, hy - 0.01], [hx - 0.036, hy - 0.062], [hx - 0.006, hy - 0.03]]);
    poly(ctx, color, [[hx + 0.04, hy - 0.01], [hx + 0.036, hy - 0.062], [hx + 0.006, hy - 0.03]]);
    disc(ctx, hx - 0.015, hy - 0.003, 0.007, 0.009, eye);
    disc(ctx, hx + 0.017, hy - 0.003, 0.007, 0.009, eye);
  };
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.022;
  ctx.beginPath();
  if (pose < 0.55) {
    ctx.moveTo(-0.04, -0.015);
    ctx.bezierCurveTo(-0.15, 0, -0.14, -0.1, -0.1, -0.12);
    ctx.stroke();
    poly(ctx, color, [[-0.065, 0], [-0.05, -0.08], [0.005, -0.13], [0.04, -0.09], [0.045, 0]]);
    disc(ctx, -0.022, -0.038, 0.052, 0.04, color);
    head(0.02, -0.142);
  } else {
    ctx.moveTo(-0.08, -0.09);
    ctx.bezierCurveTo(-0.16, -0.1, -0.13, -0.2, -0.17, -0.22);
    ctx.stroke();
    rect(ctx, -0.1, -0.115, 0.19, 0.068, color, 0.034);
    for (const leg of [-0.085, -0.055, 0.045, 0.07]) rect(ctx, leg, -0.07, 0.02, 0.07, color, 0.008);
    head(0.105, -0.13);
  }
  ctx.restore();
}

// ── Furnishings ─────────────────────────────────────────────────────────────

function pendant({ ctx, c, ink, lamp, a }: Room, x: number, drop: number, size = 1) {
  poly(ctx, withAlpha(lamp, 0.2), [[x - 0.07 * size, -c + drop], [x + 0.07 * size, -c + drop], [x + 0.32 * size, 0], [x - 0.32 * size, 0]]);
  line(ctx, ink, 0.012, [[x, -c], [x, -c + drop - 0.06]], 'butt');
  disc(ctx, x, -c + drop + 0.004, 0.036 * size, 0.03 * size, lamp);
  ctx.fillStyle = a;
  ctx.beginPath();
  ctx.ellipse(x, -c + drop, 0.105 * size, 0.09 * size, 0, Math.PI, TAU);
  ctx.fill();
}

function floorLamp({ ctx, timber, lamp, b }: Room, x: number) {
  poly(ctx, withAlpha(lamp, 0.22), [[x - 0.09, -0.52], [x + 0.09, -0.52], [x + 0.2, 0], [x - 0.2, 0]]);
  line(ctx, timber, 0.018, [[x, 0], [x, -0.52]], 'butt');
  rect(ctx, x - 0.055, -0.018, 0.11, 0.022, timber, 0.01);
  poly(ctx, b, [[x - 0.055, -0.64], [x + 0.055, -0.64], [x + 0.1, -0.5], [x - 0.1, -0.5]]);
}

function tableLamp({ ctx, timber, lamp, b }: Room, x: number, y: number) {
  disc(ctx, x, y - 0.1, 0.13, 0.12, withAlpha(lamp, 0.24));
  rect(ctx, x - 0.012, y - 0.08, 0.024, 0.08, timber);
  poly(ctx, b, [[x - 0.03, y - 0.15], [x + 0.03, y - 0.15], [x + 0.058, y - 0.07], [x - 0.058, y - 0.07]]);
}

function plant(room: Room, x: number, y: number, size: number, rand: Rand) {
  const { ctx, a, b } = room;
  const [kind, tone, pot] = rolls(rand, 3);
  const leaf = contrastingColor(room.wall, [room.leaf, lerpColor(room.leaf, room.ink, 0.45), room.pale, room.ink], 1.35);
  const second = lerpColor(leaf, tone < 0.5 ? room.pale : room.ink, 0.25);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size, size);
  const stem = (points: readonly Dot[]) => line(ctx, second, 0.014, points);
  if (kind < 0.34) {
    for (const [i, turn] of [-1.05, -0.55, -0.12, 0.35, 0.8, 1.15].entries()) {
      ctx.save();
      ctx.translate(0, -0.12);
      ctx.rotate(turn);
      ctx.fillStyle = i % 2 === 0 ? leaf : second;
      ctx.beginPath();
      ctx.moveTo(-0.012, 0);
      ctx.quadraticCurveTo(-0.055, -0.17, 0, -0.33 + Math.abs(turn) * 0.05);
      ctx.quadraticCurveTo(0.055, -0.17, 0.012, 0);
      ctx.fill();
      ctx.restore();
    }
  } else if (kind < 0.68) {
    stem([[0, -0.1], [0.01, -0.3]]);
    for (const [px, py, r] of [[-0.06, -0.25, 0.06], [0.07, -0.29, 0.065], [0, -0.36, 0.075], [-0.07, -0.36, 0.05], [0.05, -0.2, 0.045]]) {
      disc(ctx, px, py, r, r * 0.92, py < -0.28 ? leaf : second);
    }
  } else {
    // Cactus with arms.
    rect(ctx, -0.042, -0.38, 0.084, 0.3, leaf, 0.042);
    line(ctx, leaf, 0.045, [[0, -0.18], [0.09, -0.18], [0.09, -0.27]]);
    line(ctx, leaf, 0.04, [[0, -0.24], [-0.08, -0.24], [-0.08, -0.31]]);
    line(ctx, second, 0.01, [[0, -0.35], [0, -0.12]]);
  }
  poly(ctx, pot < 0.5 ? a : b, [[-0.07, -0.12], [0.07, -0.12], [0.05, 0], [-0.05, 0]]);
  ctx.restore();
}

function picture(room: Room, x: number, y: number, rand: Rand) {
  const { ctx, pale, timber } = room;
  const [kind, wide, one, two, high] = rolls(rand, 5);
  const [w, h] = [0.12 + wide * 0.12, 0.13 + high * 0.08];
  const [c1, c2] = [pick(room.brights, one), pick(room.brights, two)];
  rect(ctx, x - w / 2, y - h / 2, w, h, timber, 0.005);
  rect(ctx, x - w / 2 + 0.015, y - h / 2 + 0.015, w - 0.03, h - 0.03, pale);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x - w / 2 + 0.015, y - h / 2 + 0.015, w - 0.03, h - 0.03);
  ctx.clip();
  if (kind < 0.35) {
    disc(ctx, x + w * 0.15, y - h * 0.12, 0.022, 0.022, c1);
    poly(ctx, c2, [[x - w / 2, y + h / 2], [x - w * 0.12, y - h * 0.08], [x + w * 0.12, y + h * 0.22], [x + w * 0.28, y + h * 0.05], [x + w / 2, y + h / 2]]);
  } else if (kind < 0.65) {
    disc(ctx, x, y + h * 0.42, w * 0.3, h * 0.36, c1);
    disc(ctx, x, y - h * 0.08, 0.026, 0.032, c2);
  } else {
    rect(ctx, x - w / 2, y - h / 2, w * 0.5, h, c1);
    disc(ctx, x + w * 0.05, y, h * 0.2, h * 0.2, c2);
  }
  ctx.restore();
}

function books(room: Room, x: number, y: number, w: number, h: number, rand: Rand) {
  let at = x;
  while (at < x + w - 0.012) {
    const [thick, tall, color, lean] = rolls(rand, 4);
    const t = Math.min(0.018 + thick * 0.02, x + w - at);
    if (lean > 0.1) rect(room.ctx, at, y - h * (0.66 + tall * 0.3), t - 0.003, h * (0.66 + tall * 0.3), pick([...room.brights, room.pale], color));
    at += t;
  }
}

function bookcase(room: Room, x: number, w: number, h: number, rand: Rand) {
  const { ctx, timber, ink } = room;
  rect(ctx, x, -h, w, h, timber);
  const shelves = Math.max(2, Math.round(h / 0.17));
  const pitch = (h - 0.02) / shelves;
  for (let i = 0; i < shelves; i++) {
    const y = -0.02 - i * pitch;
    rect(ctx, x + 0.015, y - pitch + 0.018, w - 0.03, pitch - 0.018, lerpColor(timber, ink, 0.5));
    books(room, x + 0.02, y, w - 0.04, pitch - 0.03, rand);
  }
}

function chair({ ctx, timber }: Room, x: number, face: 1 | -1) {
  line(ctx, timber, 0.022, [[x - 0.07 * face, -0.4], [x - 0.06 * face, 0]], 'butt');
  line(ctx, timber, 0.022, [[x + 0.06 * face, -0.16], [x + 0.07 * face, 0]], 'butt');
  rect(ctx, x - 0.08, -0.18, 0.16, 0.028, timber, 0.01);
}

function table({ ctx, timber }: Room, x: number, w: number, h = 0.27) {
  for (const at of [x + 0.03, x + w - 0.055]) rect(ctx, at, -h, 0.025, h, timber);
  rect(ctx, x, -h - 0.02, w, 0.035, timber, 0.008);
}

function rug({ ctx, b, pale }: Room, x: number, w: number) {
  rect(ctx, x, -0.012, w, 0.026, b, 0.012);
  for (let i = 0; i < 4; i++) rect(ctx, x + w * (0.12 + i * 0.22), -0.012, w * 0.08, 0.026, pale);
}

function windowPane(room: Room, x: number, y: number, w: number, h: number, curtains: string | null) {
  const { ctx, pale, water, lamp } = room;
  rect(ctx, x - 0.02, y - 0.02, w + 0.04, h + 0.04, pale, 0.008);
  rect(ctx, x, y, w, h, water);
  disc(ctx, x + w * 0.7, y + h * 0.28, Math.min(w, h) * 0.12, Math.min(w, h) * 0.12, lamp);
  rect(ctx, x + w / 2 - 0.007, y, 0.014, h, pale);
  rect(ctx, x, y + h * 0.5 - 0.007, w, 0.014, pale);
  if (!curtains) return;
  line(ctx, room.timber, 0.014, [[x - 0.07, y - 0.035], [x + w + 0.07, y - 0.035]]);
  poly(ctx, curtains, [[x - 0.06, y - 0.035], [x + w * 0.34, y - 0.035], [x + w * 0.06, y + h * 0.5], [x - 0.01, y + h + 0.06], [x - 0.07, y + h + 0.06]]);
  poly(ctx, curtains, [[x + w + 0.06, y - 0.035], [x + w * 0.66, y - 0.035], [x + w * 0.94, y + h * 0.5], [x + w + 0.01, y + h + 0.06], [x + w + 0.07, y + h + 0.06]]);
}

function clock({ ctx, pale, ink, a }: Room, x: number, y: number, rand: Rand) {
  disc(ctx, x, y, 0.062, 0.062, a);
  disc(ctx, x, y, 0.048, 0.048, pale);
  const turn = rand() * TAU;
  line(ctx, ink, 0.009, [[x + Math.cos(turn) * 0.036, y + Math.sin(turn) * 0.036], [x, y], [x + Math.cos(turn * 12) * 0.024, y + Math.sin(turn * 12) * 0.024]]);
}

function door({ ctx, a, ink, lamp }: Room, x: number, y: number) {
  rect(ctx, x - 0.02, y - 0.64, 0.3, 0.64, lerpColor(a, ink, 0.35));
  rect(ctx, x, y - 0.62, 0.26, 0.62, a);
  for (const py of [-0.55, -0.28]) rect(ctx, x + 0.045, y + py, 0.17, 0.2, lerpColor(a, ink, 0.2), 0.01);
  disc(ctx, x + 0.225, y - 0.31, 0.014, 0.014, lamp);
}

// ── Rooms ───────────────────────────────────────────────────────────────────

type Furnish = (room: Room) => void;

const bedroom: Furnish = (room) => {
  const { ctx, w, c, a, b, pale, timber, rand, extra } = room;
  const x = w - 0.86;
  windowPane(room, 0.2, -c + 0.18, 0.24, 0.3, b);
  rect(ctx, x + 0.76, -0.44, 0.045, 0.44, timber, 0.015);
  rect(ctx, x - 0.01, -0.24, 0.04, 0.24, timber, 0.015);
  rect(ctx, x, -0.17, 0.79, 0.09, timber);
  rect(ctx, x + 0.02, -0.25, 0.75, 0.09, pale, 0.03);
  rect(ctx, x + 0.56, -0.31, 0.2, 0.085, pale, 0.04);
  const sleeper = forkRand(rand);
  const [skinRoll, hairRoll, there] = rolls(sleeper, 3);
  if (there < 0.75) {
    const [skin, hair] = complexion(room, skinRoll, hairRoll, pale);
    disc(ctx, x + 0.655, -0.335, 0.06, 0.054, skin);
    ctx.fillStyle = hair;
    ctx.beginPath();
    ctx.ellipse(x + 0.67, -0.345, 0.062, 0.058, 0, -Math.PI * 0.85, Math.PI * 0.4);
    ctx.fill();
  }
  ctx.fillStyle = a;
  ctx.beginPath();
  ctx.moveTo(x + 0.01, -0.12);
  ctx.lineTo(x + 0.01, -0.27);
  ctx.bezierCurveTo(x + 0.14, there < 0.75 ? -0.38 : -0.28, x + 0.4, there < 0.75 ? -0.37 : -0.28, x + 0.6, -0.27);
  ctx.lineTo(x + 0.6, -0.12);
  ctx.closePath();
  ctx.fill();
  for (let i = 0; i < 4; i++) rect(ctx, x + 0.07 + i * 0.13, -0.24, 0.045, 0.12, i % 2 === 0 ? b : pale);
  extra((own) => picture(room, x + 0.44, -c + 0.26, own));
  extra(() => {
    rect(ctx, x - 0.24, -0.2, 0.17, 0.2, timber, 0.01);
    rect(ctx, x - 0.22, -0.13, 0.13, 0.016, pale);
    tableLamp(room, x - 0.155, -0.2);
  });
  extra(() => rug(room, 0.08, 0.36));
};

const bathroom: Furnish = (room) => {
  const { ctx, w, c, a, b, pale, metal, ink, water, rand, extra } = room;
  const tiles = lerpColor(room.wall, pale, 0.4);
  rect(ctx, 0, -c * 0.56, w, c * 0.56, tiles);
  ctx.strokeStyle = room.wall;
  ctx.lineWidth = 0.008;
  ctx.beginPath();
  for (let i = 1; i * 0.09 < w; i++) {
    ctx.moveTo(i * 0.09, -c * 0.56);
    ctx.lineTo(i * 0.09, 0);
  }
  for (let i = 1; i * 0.09 < c * 0.56; i++) {
    ctx.moveTo(0, -i * 0.09);
    ctx.lineTo(w, -i * 0.09);
  }
  ctx.stroke();
  rect(ctx, 0, -c * 0.56 - 0.025, w, 0.03, b);
  const x = w - 0.8;
  line(ctx, metal, 0.02, [[w - 0.09, -0.3], [w - 0.09, -0.78], [w - 0.2, -0.78]]);
  poly(ctx, metal, [[w - 0.23, -0.78], [w - 0.17, -0.78], [w - 0.13, -0.73], [w - 0.27, -0.73]]);
  const [skinRoll, hairRoll] = rolls(forkRand(rand), 2);
  const [skin, hair] = complexion(room, skinRoll, hairRoll, tiles);
  disc(ctx, x + 0.17, -0.43, 0.058, 0.062, skin);
  ctx.fillStyle = hair;
  ctx.beginPath();
  ctx.ellipse(x + 0.16, -0.445, 0.064, 0.062, 0, Math.PI * 0.6, Math.PI * 1.9);
  ctx.fill();
  line(ctx, skin, 0.04, [[x + 0.26, -0.33], [x + 0.36, -0.43], [x + 0.42, -0.36]]);
  for (const [px, r] of [[0.3, 0.05], [0.4, 0.06], [0.5, 0.045], [0.56, 0.06], [0.64, 0.04]]) disc(ctx, x + px, -0.33, r, r * 0.8, room.pale);
  ctx.fillStyle = a;
  ctx.beginPath();
  ctx.moveTo(x, -0.35);
  ctx.lineTo(x + 0.7, -0.35);
  ctx.bezierCurveTo(x + 0.7, -0.1, x + 0.62, -0.06, x + 0.5, -0.06);
  ctx.lineTo(x + 0.2, -0.06);
  ctx.bezierCurveTo(x + 0.08, -0.06, x, -0.1, x, -0.35);
  ctx.fill();
  rect(ctx, x - 0.025, -0.37, 0.75, 0.04, pale, 0.02);
  for (const foot of [0.16, 0.54]) poly(ctx, metal, [[x + foot - 0.03, -0.07], [x + foot + 0.03, -0.07], [x + foot + 0.012, 0], [x + foot - 0.012, 0]]);
  rect(ctx, 0.1, -0.36, 0.26, 0.055, pale, [0.01, 0.01, 0.04, 0.04]);
  rect(ctx, 0.2, -0.32, 0.06, 0.32, pale);
  line(ctx, metal, 0.018, [[0.23, -0.36], [0.23, -0.43], [0.28, -0.43]]);
  disc(ctx, 0.23, -0.62, 0.1, 0.13, b);
  disc(ctx, 0.23, -0.62, 0.08, 0.11, water);
  line(ctx, withAlpha(pale, 0.8), 0.014, [[0.19, -0.6], [0.25, -0.68]]);
  extra(() => {
    disc(ctx, x + 0.6, -0.4, 0.035, 0.024, room.lamp);
    disc(ctx, x + 0.62, -0.435, 0.02, 0.02, room.lamp);
    poly(ctx, ink, [[x + 0.637, -0.44], [x + 0.66, -0.432], [x + 0.637, -0.426]]);
  });
  extra((own) => plant(room, 0.31, -0.37, 0.42, own));
  extra(() => rect(ctx, x + 0.12, -0.012, 0.4, 0.024, b, 0.01));
};

const kitchen: Furnish = (room) => {
  const { ctx, w, c, a, b, pale, ink, metal, timber, rand, extra } = room;
  const run = w - 0.42;
  rect(ctx, 0.06, -0.72, 0.27, 0.72, b, 0.03);
  rect(ctx, 0.06, -0.47, 0.27, 0.016, lerpColor(b, ink, 0.35));
  for (const y of [-0.62, -0.38]) rect(ctx, 0.285, y, 0.018, 0.1, metal, 0.008);
  rect(ctx, 0.38, -0.31, run, 0.31, a);
  rect(ctx, 0.36, -0.34, run + 0.04, 0.045, pale);
  const units = Math.max(2, Math.floor(run / 0.24));
  const stove = units - 1;
  for (let i = 0; i < units; i++) {
    const [x, u] = [0.38 + (i * run) / units, run / units];
    if (i === stove) {
      rect(ctx, x + 0.01, -0.3, u - 0.02, 0.29, ink, 0.01);
      rect(ctx, x + 0.035, -0.21, u - 0.07, 0.15, room.lamp, 0.01);
      for (let k = 0; k < 3; k++) disc(ctx, x + u * (0.25 + k * 0.25), -0.262, 0.012, 0.012, pale);
      rect(ctx, x + u * 0.2, -0.43, u * 0.56, 0.09, metal, [0.01, 0.01, 0.025, 0.025]);
      line(ctx, metal, 0.018, [[x + u * 0.1, -0.41], [x + u * 0.86, -0.41]]);
      for (const [k, dx] of [[0, 0.36], [1, 0.58]]) {
        ctx.strokeStyle = withAlpha(pale, 0.75);
        ctx.lineWidth = 0.018;
        ctx.beginPath();
        ctx.moveTo(x + u * dx, -0.46);
        ctx.bezierCurveTo(x + u * dx + 0.04, -0.5, x + u * dx - 0.04, -0.54, x + u * dx + 0.01, -0.58 - k * 0.03);
        ctx.stroke();
      }
      poly(ctx, metal, [[x + u * 0.32, -c], [x + u * 0.68, -c], [x + u * 0.68, -0.74], [x + u, -0.65], [x, -0.65], [x + u * 0.32, -0.74]]);
    } else {
      rect(ctx, x + 0.012, -0.28, u - 0.024, 0.26, lerpColor(a, ink, 0.18), 0.008);
      disc(ctx, x + u - 0.035, -0.17, 0.011, 0.011, pale);
    }
  }
  const shelf = run - run / units - 0.06;
  rect(ctx, 0.42, -0.6, shelf, 0.022, timber);
  extra((own) => {
    for (let x = 0.45; x < 0.42 + shelf - 0.05; x += 0.085) {
      const [kind, color] = rolls(own, 2);
      const tint = pick([...room.brights, pale], color);
      if (kind < 0.45) disc(ctx, x + 0.03, -0.637, 0.037, 0.037, contrastingColor(room.wall, [tint, pale, ink], 1.3));
      else if (kind < 0.8) rect(ctx, x, -0.66, 0.055, 0.06, contrastingColor(room.wall, [tint, ink, pale], 1.3), 0.012);
      else rect(ctx, x + 0.012, -0.69, 0.028, 0.09, contrastingColor(room.wall, [tint, ink, pale], 1.3), [0.014, 0.014, 0, 0]);
    }
  });
  person(room, 0.38 + run * 0.58, 0, 'reach', 1, forkRand(rand));
  extra(() => pendant(room, 0.42 + shelf * 0.4, 0.17, 0.8));
  extra((own) => {
    const [first, second] = rolls(own, 2);
    disc(ctx, 0.52, -0.365, 0.06, 0.03, pale);
    for (const [i, color] of [first, second, first].entries()) disc(ctx, 0.485 + i * 0.035, -0.385, 0.022, 0.022, pick(room.brights, (color + i * 0.3) % 1));
  });
};

const livingRoom: Furnish = (room) => {
  const { ctx, w, c, a, b, ink, pale, lamp, timber, rand, extra } = room;
  const sofa = Math.min(0.86, w * 0.5);
  const x = w - sofa - 0.28;
  extra(() => rug(room, x - 0.3, sofa + 0.4));
  rect(ctx, x, -0.36, sofa, 0.32, a, 0.05);
  rect(ctx, x - 0.05, -0.27, 0.11, 0.25, lerpColor(a, ink, 0.18), 0.045);
  rect(ctx, x + sofa - 0.06, -0.27, 0.11, 0.25, lerpColor(a, ink, 0.18), 0.045);
  rect(ctx, x + 0.05, -0.18, sofa / 2 - 0.06, 0.08, lerpColor(a, pale, 0.25), 0.025);
  rect(ctx, x + sofa / 2 + 0.01, -0.18, sofa / 2 - 0.06, 0.08, lerpColor(a, pale, 0.25), 0.025);
  for (const foot of [0.02, sofa - 0.045]) rect(ctx, x + foot, -0.03, 0.025, 0.03, timber);
  const sitter = forkRand(rand);
  person(room, x + sofa * 0.36, 0, 'sit', -1, sitter);
  rect(ctx, x + sofa * 0.36 - 0.18, -0.32, 0.075, 0.085, pale, 0.006);
  extra(() => {
    rect(ctx, x + sofa * 0.66, -0.31, 0.13, 0.13, b, 0.03);
  });
  floorLamp(room, w - 0.13);
  // Fireplace or television on the other side.
  if (rand() < 0.55) {
    rect(ctx, 0.05, -0.42, 0.46, 0.42, pale);
    rect(ctx, 0.02, -0.46, 0.52, 0.045, timber, 0.008);
    rect(ctx, 0.13, -0.3, 0.3, 0.3, ink, [0.12, 0.12, 0, 0]);
    const flame = (dx: number, h: number, color: string) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(0.28 + dx - h * 0.35, -0.03);
      ctx.quadraticCurveTo(0.28 + dx - h * 0.4, -h * 0.6, 0.28 + dx, -h - 0.03);
      ctx.quadraticCurveTo(0.28 + dx + h * 0.45, -h * 0.5, 0.28 + dx + h * 0.35, -0.03);
      ctx.fill();
    };
    flame(-0.04, 0.13, nearestHue(room.brights, 12));
    flame(0.05, 0.16, nearestHue(room.brights, 12));
    flame(0.01, 0.1, lamp);
    line(ctx, timber, 0.03, [[0.19, -0.02], [0.37, -0.02]]);
    extra((own) => picture(room, 0.28, -0.65, own));
    extra((own) => clock(room, 0.09, -0.68, own));
  } else {
    rect(ctx, 0.08, -0.16, 0.46, 0.16, timber, 0.01);
    rect(ctx, 0.1, -0.46, 0.4, 0.27, ink, 0.02);
    rect(ctx, 0.12, -0.44, 0.36, 0.23, room.water, 0.01);
    poly(ctx, lamp, [[0.12, -0.21], [0.24, -0.33], [0.33, -0.25], [0.4, -0.3], [0.48, -0.21]]);
    line(ctx, ink, 0.012, [[0.2, -0.56], [0.3, -0.46], [0.42, -0.57]]);
    extra((own) => plant(room, 0.49, -0.16, 0.5, own));
  }
  extra((own) => picture(room, x + sofa * 0.3, -c + 0.27, own));
  extra((own) => picture(room, x + sofa * 0.75, -c + 0.3, own));
};

const diningRoom: Furnish = (room) => {
  const { ctx, w, c, b, pale, rand, extra } = room;
  const m = w / 2;
  extra((own) => plant(room, w - 0.1, 0, 1.25, own));
  extra((own) => picture(room, w - 0.24, -c + 0.24, own));
  pendant(room, m, 0.26, 1.2);
  chair(room, m - 0.38, 1);
  chair(room, m + 0.38, -1);
  person(room, m - 0.38, 0, 'sit', 1, forkRand(rand));
  person(room, m + 0.38, 0, 'sit', -1, forkRand(rand));
  table(room, m - 0.3, 0.6);
  poly(ctx, b, [[m - 0.24, -0.295], [m + 0.24, -0.295], [m + 0.25, -0.16], [m + 0.17, -0.19], [m + 0.08, -0.15], [m, -0.19], [m - 0.08, -0.15], [m - 0.17, -0.19], [m - 0.25, -0.16]]);
  for (const side of [-1, 1]) rect(ctx, m + side * 0.19 - 0.05, -0.31, 0.1, 0.016, pale, 0.008);
  extra((own) => {
    const [cake, top] = rolls(own, 2);
    rect(ctx, m - 0.07, -0.385, 0.14, 0.075, pick(room.brights, cake), 0.01);
    rect(ctx, m - 0.07, -0.395, 0.14, 0.03, pale, 0.012);
    for (const x of [-0.035, 0, 0.035]) rect(ctx, m + x - 0.005, -0.44, 0.01, 0.045, pick(room.brights, top));
  });
  extra((own) => {
    const [first] = rolls(own, 1);
    line(ctx, room.timber, 0.008, [[0.04, -c + 0.1], [w * 0.27, -c + 0.18], [w / 2 - 0.08, -c + 0.1]]);
    for (let i = 0; i < 4; i++) {
      const x = 0.1 + i * (w / 2 - 0.2) * 0.3;
      const y = -c + 0.125 + (i % 3 === 0 ? 0 : 0.035);
      poly(ctx, pick(room.brights, (first + i * 0.27) % 1), [[x, y], [x + 0.07, y], [x + 0.035, y + 0.08]]);
    }
  });
};

const musicRoom: Furnish = (room) => {
  const { ctx, w, c, a, b, ink, pale, timber, rand, extra } = room;
  const x = w - 0.72;
  const body = contrastingColor(room.wall, [ink, timber, pale], 1.5);
  rect(ctx, x, -0.46, 0.64, 0.46, body, 0.015);
  rect(ctx, x - 0.02, -0.49, 0.68, 0.04, lerpColor(body, pale, 0.2), 0.01);
  rect(ctx, x - 0.1, -0.255, 0.72, 0.045, lerpColor(body, pale, 0.2), 0.01);
  rect(ctx, x - 0.09, -0.285, 0.7, 0.035, pale);
  for (let i = 0; i < 14; i++) if (i % 7 !== 2 && i % 7 !== 6) rect(ctx, x - 0.05 + i * 0.047, -0.285, 0.02, 0.022, ink);
  rect(ctx, x - 0.08, -0.22, 0.035, 0.22, lerpColor(body, pale, 0.2));
  rect(ctx, x + 0.16, -0.44, 0.24, 0.13, pale, 0.004);
  for (let i = 0; i < 3; i++) line(ctx, ink, 0.006, [[x + 0.18, -0.41 + i * 0.03], [x + 0.38, -0.41 + i * 0.03]]);
  rect(ctx, x - 0.29, -0.18, 0.17, 0.04, a, 0.015);
  line(ctx, timber, 0.022, [[x - 0.255, -0.14], [x - 0.27, 0]]);
  line(ctx, timber, 0.022, [[x - 0.155, -0.14], [x - 0.14, 0]]);
  person(room, x - 0.21, 0, 'sit', 1, forkRand(rand));
  extra((own) => {
    // Notes drift up from the piano.
    for (let i = 0; i < 3; i++) {
      const [dx, dy] = rolls(own, 2);
      const [nx, ny] = [x + 0.05 + i * 0.17 + dx * 0.06, -0.62 - dy * 0.12];
      disc(ctx, nx, ny, 0.022, 0.017, b);
      line(ctx, b, 0.011, [[nx + 0.018, ny], [nx + 0.018, ny - 0.085], [nx + 0.05, ny - 0.065]]);
    }
  });
  extra(() => {
    // Double bass in the corner.
    disc(ctx, 0.16, -0.14, 0.11, 0.115, timber);
    disc(ctx, 0.16, -0.31, 0.08, 0.08, timber);
    rect(ctx, 0.145, -0.72, 0.03, 0.55, ink, 0.01);
    rect(ctx, 0.12, -0.17, 0.08, 0.016, pale);
    for (const side of [-1, 1]) line(ctx, ink, 0.01, [[0.16 + side * 0.05, -0.26], [0.16 + side * 0.04, -0.18]]);
  });
  extra((own) => picture(room, 0.36, -c + 0.27, own));
  extra((own) => plant(room, x + 0.54, -0.49, 0.42, own));
};

const study: Furnish = (room) => {
  const { ctx, w, c, a, b, ink, pale, rand, extra } = room;
  const shelf = Math.min(0.46, w * 0.34);
  bookcase(room, w - shelf - 0.03, shelf, c * 0.92, forkRand(rand));
  chair(room, 0.24, 1);
  person(room, 0.25, 0, 'sit', 1, forkRand(rand));
  table(room, 0.32, 0.46);
  rect(ctx, 0.66, -0.27, 0.1, 0.27, a);
  for (const y of [-0.24, -0.15]) rect(ctx, 0.675, y, 0.07, 0.065, lerpColor(a, pale, 0.4), 0.006);
  rect(ctx, 0.52, -0.46, 0.18, 0.13, ink, 0.012);
  rect(ctx, 0.53, -0.45, 0.16, 0.11, room.lamp);
  rect(ctx, 0.6, -0.34, 0.02, 0.05, ink);
  extra((own) => {
    rect(ctx, 0.1, -c + 0.12, 0.42, 0.25, room.timber, 0.008);
    for (let i = 0; i < 6; i++) {
      const [color, dy] = rolls(own, 2);
      rect(ctx, 0.13 + (i % 3) * 0.125, -c + 0.145 + Math.floor(i / 3) * 0.105 + dy * 0.015, 0.09, 0.075, pick([...room.brights, pale], color));
    }
  });
  extra(() => {
    if (w - shelf < 1) return;
    disc(ctx, w - shelf - 0.14, -0.39, 0.075, 0.075, room.water);
    disc(ctx, w - shelf - 0.16, -0.4, 0.035, 0.03, room.leaf);
    line(ctx, b, 0.014, [[w - shelf - 0.14, -0.31], [w - shelf - 0.14, 0]]);
    line(ctx, b, 0.014, [[w - shelf - 0.2, 0], [w - shelf - 0.14, -0.08], [w - shelf - 0.08, 0]]);
  });
};

const laundry: Furnish = (room) => {
  const { ctx, w, c, a, b, ink, pale, water, rand, extra } = room;
  for (const [i, x] of [0.06, 0.39].entries()) {
    rect(ctx, x, -0.38, 0.3, 0.38, i === 0 ? pale : a, 0.02);
    disc(ctx, x + 0.15, -0.17, 0.105, 0.105, lerpColor(i === 0 ? pale : a, ink, 0.35));
    disc(ctx, x + 0.15, -0.17, 0.078, 0.078, water);
    disc(ctx, x + 0.13, -0.15, 0.04, 0.03, b);
    rect(ctx, x + 0.03, -0.35, 0.1, 0.035, lerpColor(i === 0 ? pale : a, ink, 0.2));
    disc(ctx, x + 0.24, -0.333, 0.016, 0.016, ink);
  }
  const y = -c + 0.15;
  line(ctx, room.timber, 0.01, [[0.02, y], [w / 2, y + 0.035], [w - 0.02, y]]);
  const washing = forkRand(rand);
  for (let x = 0.1; x < w - 0.17; x += 0.19) {
    const [kind, color] = rolls(washing, 2);
    const tint = contrastingColor(room.wall, [pick(room.brights, color), pale, ink], 1.4);
    const top = y + 0.02;
    if (kind < 0.4) poly(ctx, tint, [[x, top], [x + 0.13, top], [x + 0.175, top + 0.08], [x + 0.135, top + 0.1], [x + 0.13, top + 0.2], [x, top + 0.2], [x - 0.005, top + 0.1], [x - 0.045, top + 0.08]]);
    else if (kind < 0.7) poly(ctx, tint, [[x + 0.01, top], [x + 0.12, top], [x + 0.135, top + 0.22], [x + 0.08, top + 0.22], [x + 0.065, top + 0.08], [x + 0.05, top + 0.22], [x - 0.005, top + 0.22]]);
    else rect(ctx, x, top, 0.12, 0.16, tint);
  }
  person(room, w - 0.24, 0, 'reach', -1, forkRand(rand));
  extra(() => {
    poly(ctx, b, [[w - 0.62, -0.14], [w - 0.38, -0.14], [w - 0.42, 0], [w - 0.58, 0]]);
    for (const [dx, color] of [[-0.57, pale], [-0.5, a], [-0.44, pale]] as const) disc(ctx, w + dx, -0.15, 0.05, 0.035, color);
  });
  extra(() => {
    rect(ctx, 0.1, -0.47, 0.06, 0.09, b, 0.01);
    rect(ctx, 0.19, -0.45, 0.075, 0.07, room.lamp, 0.01);
  });
};

const kidsRoom: Furnish = (room) => {
  const { ctx, w, c, a, b, pale, timber, rand, extra } = room;
  const x = w - 0.76;
  for (const at of [x, x + 0.66]) rect(ctx, at, -0.72, 0.035, 0.72, timber);
  for (const [y, blanket] of [[-0.16, a], [-0.52, b]] as const) {
    rect(ctx, x, y, 0.69, 0.05, timber);
    rect(ctx, x + 0.035, y - 0.065, 0.62, 0.07, pale, 0.02);
    rect(ctx, x + 0.035, y - 0.085, 0.42, 0.1, blanket, 0.03);
    rect(ctx, x + 0.5, y - 0.1, 0.13, 0.06, pale, 0.03);
  }
  for (let i = 0; i < 5; i++) rect(ctx, x - 0.02, -0.12 - i * 0.12, 0.13, 0.02, timber);
  rect(ctx, x - 0.025, -0.66, 0.018, 0.66, timber);
  const [skinRoll, hairRoll] = rolls(forkRand(rand), 2);
  const [skin, hair] = complexion(room, skinRoll, hairRoll, pale);
  disc(ctx, x + 0.55, -0.65, 0.05, 0.046, skin);
  disc(ctx, x + 0.565, -0.665, 0.05, 0.036, hair);
  person(room, 0.42, 0, 'reach', -1, forkRand(rand), 0.72);
  // Tower of blocks.
  const blocks = forkRand(rand);
  for (const [bx, by] of [[0.08, 0], [0.18, 0], [0.13, 1], [0.13, 2], [0.13, 3]]) {
    rect(ctx, bx, -0.09 * (by + 1), 0.085, 0.085, contrastingColor(room.wall, [pick(room.brights, blocks()), pale], 1.3), 0.008);
  }
  poly(ctx, a, [[0.12, -0.36], [0.225, -0.36], [0.1725, -0.45]]);
  extra((own) => {
    for (let i = 0; i < 6; i++) {
      const [px, py, r] = rolls(own, 3);
      const [sx, sy, s] = [0.1 + px * (w - 0.95), -c + 0.08 + py * 0.22, 0.022 + r * 0.016];
      ctx.fillStyle = room.lamp;
      ctx.beginPath();
      for (let k = 0; k < 10; k++) ctx.lineTo(sx + Math.cos((k / 10) * TAU - Math.PI / 2) * s * (k % 2 === 0 ? 1 : 0.45), sy + Math.sin((k / 10) * TAU - Math.PI / 2) * s * (k % 2 === 0 ? 1 : 0.45));
      ctx.fill();
    }
  });
  extra(() => {
    const bx = x - 0.13;
    disc(ctx, bx, -0.055, 0.055, 0.055, b);
    line(ctx, pale, 0.014, [[bx - 0.045, -0.07], [bx + 0.045, -0.04]]);
  });
};

const winterGarden: Furnish = (room) => {
  const { ctx, w, c, pale, water, timber, rand, extra } = room;
  const [gx, gw] = [0.08, w - 0.16];
  rect(ctx, gx, -c + 0.08, gw, c - 0.3, pale);
  const cols = Math.max(2, Math.round(gw / 0.3));
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < 2; j++) rect(ctx, gx + 0.012 + (i * gw) / cols, -c + 0.092 + j * ((c - 0.31) / 2), gw / cols - 0.024, (c - 0.31) / 2 - 0.012, lerpColor(water, pale, j * 0.25));
  }
  rect(ctx, gx + 0.02, -0.2, gw - 0.04, 0.03, timber);
  for (const x of [gx + 0.06, gx + gw - 0.09]) rect(ctx, x, -0.2, 0.025, 0.2, timber);
  const green = forkRand(rand);
  for (let x = gx + 0.12; x < gx + gw - 0.1; x += 0.19) plant(room, x, -0.2, 0.78 + green() * 0.35, green);
  person(room, w * 0.5, 0, 'reach', 1, forkRand(rand));
  rect(ctx, w * 0.5 + 0.14, -0.5, 0.09, 0.07, room.a, 0.01);
  line(ctx, room.a, 0.016, [[w * 0.5 + 0.22, -0.45], [w * 0.5 + 0.29, -0.5]]);
  extra((own) => {
    for (const x of [w * 0.24, w * 0.78]) {
      const y = -c + 0.2;
      line(ctx, timber, 0.008, [[x - 0.06, y], [x, -c], [x + 0.06, y]]);
      for (let i = 0; i < 5; i++) {
        const drop = 0.07 + own() * 0.14;
        line(ctx, room.leaf, 0.022, [[x - 0.06 + i * 0.03, y], [x - 0.085 + i * 0.042, y + drop]]);
      }
      poly(ctx, room.b, [[x - 0.075, y - 0.02], [x + 0.075, y - 0.02], [x + 0.05, y + 0.055], [x - 0.05, y + 0.055]]);
    }
  });
};

const hallway: Furnish = (room) => {
  const { ctx, w, c, a, b, ink, pale, timber, rand, extra } = room;
  door(room, w - 0.36, 0);
  rect(ctx, 0.08, -0.6, Math.max(0.24, w - 0.56), 0.03, timber);
  const coats = forkRand(rand);
  for (let x = 0.13; x < w - 0.5; x += 0.13) {
    const color = contrastingColor(room.wall, [pick(room.brights, coats()), pale, ink], 1.35);
    poly(ctx, color, [[x - 0.02, -0.59], [x + 0.03, -0.59], [x + 0.07, -0.52], [x + 0.065, -0.26], [x - 0.055, -0.26], [x - 0.06, -0.52]]);
    line(ctx, lerpColor(color, ink, 0.4), 0.008, [[x + 0.005, -0.56], [x + 0.005, -0.27]]);
  }
  extra(() => {
    rect(ctx, 0.07, -0.13, 0.1, 0.13, b, 0.01);
    for (const [x, color] of [[0.095, a], [0.135, ink]] as const) line(ctx, color, 0.024, [[x, -0.12], [x + 0.012, -0.3]]);
  });
  extra((own) => {
    for (let i = 0; i < 2; i++) {
      const color = pick(room.brights, own());
      for (const dx of [0, 0.045]) rect(ctx, 0.23 + i * 0.13 + dx, -0.036, 0.04, 0.036, color, [0.01, 0.018, 0, 0]);
    }
  });
  extra((own) => clock(room, w * 0.3, -c + 0.15, own));
};

const cellar: Furnish = (room) => {
  const { ctx, w, a, b, ink, pale, lamp, timber, rand, extra } = room;
  const wood = contrastingColor(room.wall, [timber, pale, ink], 1.4);
  const barrel = (x: number, y: number) => {
    disc(ctx, x, y, 0.14, 0.14, wood);
    disc(ctx, x, y, 0.112, 0.112, lerpColor(wood, ink, 0.22));
    for (const dx of [-0.05, 0, 0.05]) line(ctx, wood, 0.008, [[x + dx, y - 0.09], [x + dx, y + 0.09]]);
    disc(ctx, x, y + 0.05, 0.018, 0.018, lamp);
  };
  barrel(0.18, -0.14);
  barrel(0.47, -0.14);
  barrel(0.325, -0.385);
  const rack = Math.max(0.36, w - 0.86);
  const x = w - rack - 0.05;
  rect(ctx, x, -0.7, rack, 0.7, lerpColor(wood, ink, 0.55));
  const cells = Math.max(3, Math.round(rack / 0.115));
  const s = rack / cells;
  const wine = forkRand(rand);
  for (let j = 0; j < Math.floor(0.68 / s); j++) {
    for (let i = 0; i < cells; i++) {
      const [there, color] = rolls(wine, 2);
      if (there < 0.8) disc(ctx, x + (i + 0.5) * s, -(j + 0.5) * s - 0.01, s * 0.33, s * 0.33, pick([a, b, room.leaf, pale], color));
    }
  }
  for (let i = 0; i <= cells; i++) rect(ctx, x + i * s - 0.006, -0.7, 0.012, 0.7, wood);
  extra(() => pendant(room, w * 0.45, 0.2, 0.8));
  extra((own) => person(room, 0.71, 0, 'walk', 1, own));
};

const workshop: Furnish = (room) => {
  const { ctx, w, c, a, b, ink, pale, metal, timber, rand, extra } = room;
  // Tools on the wall above the bench.
  rect(ctx, 0.1, -c + 0.12, w * 0.55, 0.3, lerpColor(room.wall, ink, 0.22), 0.01);
  const tools = forkRand(rand);
  for (let x = 0.16; x < w * 0.55 + 0.02; x += 0.095) {
    const kind = tools();
    const top = -c + 0.16;
    if (kind < 0.35) {
      rect(ctx, x + 0.012, top + 0.04, 0.02, 0.17, b);
      rect(ctx, x - 0.012, top, 0.068, 0.045, metal, 0.008);
    } else if (kind < 0.7) {
      poly(ctx, metal, [[x, top + 0.07], [x + 0.055, top + 0.07], [x + 0.03, top + 0.22]]);
      rect(ctx, x + 0.004, top, 0.046, 0.075, a, 0.015);
    } else {
      line(ctx, metal, 0.022, [[x + 0.022, top + 0.05], [x + 0.022, top + 0.2]]);
      disc(ctx, x + 0.022, top + 0.03, 0.028, 0.028, metal);
    }
  }
  table(room, 0.08, w * 0.56, 0.29);
  rect(ctx, 0.14, -0.36, 0.13, 0.05, timber);
  rect(ctx, 0.31, -0.4, 0.09, 0.09, a, 0.01);
  person(room, w * 0.56 + 0.16, 0, 'reach', -1, forkRand(rand));
  // Bicycle waiting for its repair.
  const [bx, r] = [w - 0.45, 0.115];
  const frame = contrastingColor(room.wall, [a, b, pale], 1.5);
  extra(() => {
    ctx.strokeStyle = contrastingColor(room.wall, [ink, pale], 1.5);
    ctx.lineWidth = 0.02;
    for (const dx of [0, 0.31]) {
      ctx.beginPath();
      ctx.arc(bx + dx, -r - 0.01, r, 0, TAU);
      ctx.stroke();
    }
    line(ctx, frame, 0.022, [[bx, -r], [bx + 0.09, -0.27], [bx + 0.25, -0.28], [bx + 0.14, -r], [bx, -r]]);
    line(ctx, frame, 0.022, [[bx + 0.07, -0.33], [bx + 0.14, -r]]);
    line(ctx, frame, 0.022, [[bx + 0.31, -r], [bx + 0.24, -0.35], [bx + 0.29, -0.37]]);
    rect(ctx, bx + 0.025, -0.35, 0.09, 0.025, ink, 0.012);
  });
};

const storeRoom: Furnish = (room) => {
  const { ctx, w, c, a, ink, pale, metal, lamp, timber, rand, extra } = room;
  // Boiler with its pipes, then shelves of jars.
  line(ctx, metal, 0.04, [[0.14, -0.6], [0.14, -c]], 'butt');
  line(ctx, metal, 0.03, [[0.27, -0.6], [0.27, -0.78], [w, -0.78]], 'butt');
  rect(ctx, 0.05, -0.64, 0.32, 0.62, a, 0.08);
  rect(ctx, 0.11, -0.26, 0.2, 0.17, ink, 0.02);
  for (const x of [0.15, 0.2, 0.25]) poly(ctx, lamp, [[x - 0.02, -0.11], [x + 0.022, -0.11], [x, -0.22]]);
  disc(ctx, 0.21, -0.45, 0.05, 0.05, pale);
  line(ctx, ink, 0.01, [[0.21, -0.45], [0.235, -0.475]]);
  const [x, s] = [0.48, w - 0.54];
  const jars = forkRand(rand);
  for (let i = 0; i < 4; i++) {
    const y = -0.02 - i * 0.17;
    rect(ctx, x, y - 0.012, s, 0.022, timber);
    for (let at = x + 0.03; at < x + s - 0.07; at += 0.085) {
      const [there, color, tall] = rolls(jars, 3);
      if (there > 0.82) continue;
      const h = 0.075 + tall * 0.04;
      rect(ctx, at, y - 0.012 - h, 0.062, h, contrastingColor(room.wall, [pick(room.brights, color), pale], 1.3), 0.014);
      rect(ctx, at + 0.004, y - 0.03 - h, 0.054, 0.022, pale);
    }
  }
  for (const at of [x, x + s - 0.02]) rect(ctx, at, -0.62, 0.022, 0.62, timber);
  extra((own) => person(room, x + s * 0.5, 0, 'reach', own() < 0.5 ? 1 : -1, own));
};

/** Contents of an attic stand near the ridge, where there is head room. */
const atticStudio: Furnish = (room) => {
  const { ctx, w, a, b, pale, timber, rand, extra } = room;
  const m = w / 2;
  line(ctx, timber, 0.024, [[m + 0.08, 0], [m + 0.2, -0.56], [m + 0.32, 0]]);
  rect(ctx, m + 0.05, -0.5, 0.3, 0.32, pale, 0.005);
  disc(ctx, m + 0.27, -0.41, 0.045, 0.045, a);
  poly(ctx, b, [[m + 0.06, -0.19], [m + 0.15, -0.36], [m + 0.23, -0.25], [m + 0.28, -0.3], [m + 0.34, -0.19]]);
  person(room, m - 0.13, 0, 'reach', 1, forkRand(rand));
  extra((own) => {
    for (let i = 0; i < 3; i++) {
      const color = pick(room.brights, own());
      rect(ctx, m + 0.42 + i * 0.055, -0.06, 0.045, 0.06, color, 0.006);
    }
  });
  extra(() => {
    rect(ctx, m - 0.62, -0.25, 0.22, 0.25, a);
    rect(ctx, m - 0.57, -0.31, 0.24, 0.31, b);
    rect(ctx, m - 0.545, -0.285, 0.19, 0.26, pale);
  });
};

const atticStore: Furnish = (room) => {
  const { ctx, w, a, b, ink, pale, metal, timber, lamp, rand, extra } = room;
  const m = w / 2;
  // Telescope on its tripod, somebody at the eyepiece.
  line(ctx, timber, 0.022, [[m - 0.04, 0], [m + 0.06, -0.36], [m + 0.16, 0]]);
  ctx.save();
  ctx.translate(m + 0.06, -0.38);
  ctx.rotate(-0.55);
  rect(ctx, -0.16, -0.035, 0.24, 0.07, a, 0.015);
  rect(ctx, 0.06, -0.05, 0.2, 0.1, b, 0.015);
  rect(ctx, 0.24, -0.06, 0.035, 0.12, metal, 0.01);
  ctx.restore();
  person(room, m - 0.2, 0, 'stand', 1, forkRand(rand));
  const chest = (x: number) => {
    rect(ctx, x, -0.2, 0.32, 0.2, timber, 0.012);
    rect(ctx, x, -0.25, 0.32, 0.09, lerpColor(timber, ink, 0.25), [0.05, 0.05, 0, 0]);
    for (const dx of [0.05, 0.25]) rect(ctx, x + dx, -0.25, 0.025, 0.25, lamp);
  };
  chest(m + 0.3);
  extra((own) => {
    const [first, second] = rolls(own, 2);
    rect(ctx, m - 0.68, -0.17, 0.24, 0.17, pick(room.brights, first));
    rect(ctx, m - 0.63, -0.31, 0.18, 0.14, pale);
    rect(ctx, m - 0.58, -0.17, 0.035, 0.17, pick(room.brights, second));
    rect(ctx, m - 0.56, -0.31, 0.03, 0.14, pick(room.brights, second));
  });
};

const atticDen: Furnish = (room) => {
  const { ctx, w, a, b, ink, pale, lamp, rand, extra } = room;
  const m = w / 2;
  // A tent made of blankets, with somebody reading beside it.
  poly(ctx, a, [[m + 0.02, 0], [m + 0.28, -0.52], [m + 0.54, 0]]);
  for (let i = 0; i < 3; i++) poly(ctx, b, [[m + 0.28 + (i - 1) * 0.17 - 0.03, 0], [m + 0.28, -0.52], [m + 0.28 + (i - 1) * 0.17 + 0.03, 0]]);
  poly(ctx, ink, [[m + 0.17, 0], [m + 0.28, -0.32], [m + 0.39, 0]]);
  poly(ctx, lamp, [[m + 0.22, 0], [m + 0.28, -0.17], [m + 0.34, 0]]);
  rect(ctx, m - 0.36, -0.1, 0.3, 0.1, b, 0.045);
  ctx.save();
  ctx.translate(0, 0.08);
  person(room, m - 0.22, -0.03, 'sit', 1, forkRand(rand), 0.86);
  ctx.restore();
  rect(ctx, m - 0.12, -0.27, 0.08, 0.075, pale, 0.005);
  extra((own) => {
    const [first] = rolls(own, 1);
    for (let i = 0; i < 7; i++) {
      const t = i / 6;
      disc(ctx, m - 0.42 + t * 0.6, -0.72 + Math.sin(t * Math.PI) * 0.08, 0.02, 0.024, i % 2 === 0 ? lamp : pick(room.brights, first));
    }
  });
};

/** Forgotten things under the slopes, on both sides of what fills the middle. */
function atticSides(room: Room, middle: number, headroom: (x: number) => number, rand: Rand) {
  const { ctx, w, a, b, ink, pale, timber, lamp } = room;
  for (let x = 0.36; x < w - 0.3; x += 0.36) {
    const own = forkRand(rand);
    const [kind, first, second, there] = rolls(own, 4);
    if (Math.abs(x - middle) < 0.82 || headroom(x) < 0.3 || there < 0.1) continue;
    const tint = contrastingColor(room.wall, [pick(room.brights, first), a, pale], 1.35);
    const other = contrastingColor(tint, [pick(room.brights, second), pale, ink], 1.35);
    if (kind < 0.24) {
      // Suitcases in a pile.
      for (const [i, [dx, sw, sh]] of ([[0, 0.28, 0.1], [0.02, 0.23, 0.085], [-0.01, 0.17, 0.07]] as const).entries()) {
        const y = [0, 0.1, 0.185][i];
        rect(ctx, x - sw / 2 + dx, -y - sh, sw, sh - 0.006, i % 2 === 0 ? tint : other, 0.018);
        rect(ctx, x + dx - 0.025, -y - sh * 0.62, 0.05, 0.016, ink, 0.006);
      }
    } else if (kind < 0.46) {
      rect(ctx, x - 0.14, -0.19, 0.28, 0.19, timber);
      rect(ctx, x - 0.155, -0.23, 0.31, 0.05, lerpColor(timber, pale, 0.25));
      rect(ctx, x - 0.03, -0.19, 0.06, 0.09, tint);
    } else if (kind < 0.64) {
      // Old armchair.
      rect(ctx, x - 0.11, -0.36, 0.22, 0.3, tint, 0.06);
      rect(ctx, x - 0.15, -0.21, 0.09, 0.18, lerpColor(tint, ink, 0.2), 0.035);
      rect(ctx, x + 0.06, -0.21, 0.09, 0.18, lerpColor(tint, ink, 0.2), 0.035);
      for (const dx of [-0.11, 0.09]) rect(ctx, x + dx, -0.03, 0.022, 0.03, ink);
    } else if (kind < 0.82) {
      // Rocking horse.
      line(ctx, timber, 0.02, [[x - 0.15, -0.045], [x - 0.08, -0.012], [x + 0.08, -0.012], [x + 0.15, -0.045]]);
      for (const dx of [-0.07, 0.07]) line(ctx, tint, 0.026, [[x + dx * 0.8, -0.17], [x + dx * 1.2, -0.02]]);
      rect(ctx, x - 0.095, -0.22, 0.19, 0.08, tint, 0.035);
      line(ctx, tint, 0.05, [[x + 0.07, -0.19], [x + 0.11, -0.29], [x + 0.155, -0.27]]);
      line(ctx, other, 0.022, [[x + 0.05, -0.23], [x + 0.08, -0.31]]);
      line(ctx, other, 0.022, [[x - 0.09, -0.2], [x - 0.13, -0.12]]);
      rect(ctx, x - 0.04, -0.235, 0.07, 0.035, other, 0.01);
    } else {
      disc(ctx, x, -0.32, 0.12, 0.1, withAlpha(lamp, 0.22));
      rect(ctx, x - 0.1, -0.2, 0.2, 0.2, b, 0.01);
      line(ctx, timber, 0.016, [[x, -0.2], [x, -0.29]]);
      poly(ctx, lamp, [[x - 0.035, -0.37], [x + 0.035, -0.37], [x + 0.065, -0.28], [x - 0.065, -0.28]]);
    }
  }
}

/** Two floors high: a flight of stairs up to a gallery with a door. */
const stairHall: Furnish = (room) => {
  const { ctx, w, c, a, b, ink, pale, bg, timber, rand, extra } = room;
  const flip = rand() < 0.5;
  const gallery = Math.min(0.42, w * 0.34);
  const steps = 9;
  const [from, to] = [0.1, w - gallery];
  extra((own) => picture(room, w * (flip ? 0.8 : 0.2), -c + 0.36, own));
  extra((own) => picture(room, w * (flip ? 0.84 : 0.16), -c + 0.66, own));
  ctx.save();
  if (flip) {
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
  }
  door(room, w - gallery + 0.08, -1);
  rect(ctx, w - gallery, -1.0, gallery, 0.055, bg);
  rect(ctx, w - gallery, -1.015, gallery, 0.025, timber);
  const tread = (to - from) / steps;
  ctx.fillStyle = contrastingColor(room.wall, [a, b, pale], 1.35);
  ctx.beginPath();
  ctx.moveTo(from, 0);
  for (let i = 0; i < steps; i++) {
    ctx.lineTo(from + i * tread, -(i + 1) / steps);
    ctx.lineTo(from + (i + 1) * tread, -(i + 1) / steps);
  }
  ctx.lineTo(to, -0.8);
  ctx.lineTo(from + tread * 1.7, 0);
  ctx.closePath();
  ctx.fill();
  for (let i = 0; i < steps; i++) rect(ctx, from + i * tread - 0.012, -(i + 1) / steps - 0.012, tread + 0.014, 0.022, timber);
  const climber = forkRand(rand);
  const at = 2 + Math.floor(climber() * 4);
  person(room, from + (at + 0.5) * tread, -(at + 1) / steps - 0.01, 'climb', 1, climber, 0.96);
  for (let i = 0; i < steps; i++) rect(ctx, from + (i + 0.5) * tread - 0.006, -(i + 1) / steps - 0.24, 0.012, 0.24, pale);
  line(ctx, timber, 0.028, [[from + tread * 0.4, -1 / steps - 0.24], [to + 0.01, -1.24]]);
  for (let x = w - gallery + 0.04; x < w - 0.02; x += 0.075) rect(ctx, x, -1.24, 0.012, 0.24, pale);
  line(ctx, timber, 0.028, [[w - gallery + 0.01, -1.24], [w, -1.24]], 'butt');
  extra((own) => plant(room, w - 0.17, 0, 1.3, own));
  extra((own) => cat(room, w - gallery - 0.1, 0, own));
  ctx.restore();
  // A chandelier hangs through both floors.
  const x = w / 2;
  const y = -c + 0.34;
  line(ctx, ink, 0.012, [[x, -c], [x, y]], 'butt');
  line(ctx, room.lamp, 0.02, [[x - 0.13, y - 0.02], [x - 0.09, y + 0.03], [x, y + 0.04], [x + 0.09, y + 0.03], [x + 0.13, y - 0.02]]);
  for (const dx of [-0.13, 0, 0.13]) disc(ctx, x + dx, y - 0.035, 0.024, 0.032, room.lamp);
};

const tallLibrary: Furnish = (room) => {
  const { ctx, w, c, a, ink, timber, rand, extra } = room;
  bookcase(room, 0.04, w - 0.08, c - 0.12, forkRand(rand));
  const ladder = 0.3 + rand() * (w - 0.8);
  for (const dx of [0, 0.14]) line(ctx, room.pale, 0.022, [[ladder + dx - 0.12, 0], [ladder + dx + 0.06, -c + 0.3]]);
  for (let i = 1; i < 12; i++) {
    const t = i / 12;
    line(ctx, room.pale, 0.016, [[ladder - 0.12 + 0.18 * t, (-c + 0.3) * t], [ladder + 0.02 + 0.18 * t, (-c + 0.3) * t]]);
  }
  person(room, ladder + 0.02, -0.78, 'climb', 1, forkRand(rand));
  const x = w - 0.4;
  rect(ctx, x, -0.36, 0.3, 0.34, a, 0.06);
  rect(ctx, x - 0.03, -0.2, 0.1, 0.18, lerpColor(a, ink, 0.2), 0.04);
  rect(ctx, x + 0.23, -0.2, 0.1, 0.18, lerpColor(a, ink, 0.2), 0.04);
  for (const foot of [0.02, 0.25]) rect(ctx, x + foot, -0.03, 0.025, 0.03, timber);
  extra((own) => cat(room, x + 0.15, -0.18, own));
};

const treeRoom: Furnish = (room) => {
  const { ctx, w, c, a, b, pale, rand, extra } = room;
  windowPane(room, 0.14, -c + 0.16, w - 0.28, c - 0.75, null);
  const m = w * (0.42 + rand() * 0.16);
  const bark = contrastingColor(room.water, [room.wood, room.ink, pale], 1.4);
  line(ctx, bark, 0.07, [[m, -0.1], [m + 0.02, -0.7], [m - 0.02, -1.1]]);
  line(ctx, bark, 0.04, [[m + 0.02, -0.62], [m + 0.2, -0.95]]);
  line(ctx, bark, 0.04, [[m, -0.75], [m - 0.2, -1.05]]);
  const crown = forkRand(rand);
  const spread = Math.min(0.42, w * 0.36);
  for (let i = 0; i < 16; i++) {
    const [angle, away, tone] = rolls(crown, 3);
    const r = 0.13 + tone * 0.06;
    const d = Math.sqrt(away) * spread;
    disc(ctx, m + Math.cos(angle * TAU) * d, -1.2 + Math.sin(angle * TAU) * d * 0.8, r, r * 0.9, lerpColor(room.leaf, i % 3 === 0 ? pale : room.ink, i % 3 === 0 ? 0.2 : tone * 0.22));
  }
  for (let i = 0; i < 6; i++) {
    const [angle, away] = rolls(crown, 2);
    disc(ctx, m + Math.cos(angle * TAU) * away * spread, -1.2 + Math.sin(angle * TAU) * away * spread * 0.8, 0.035, 0.035, i % 2 === 0 ? a : b);
  }
  rect(ctx, m - 0.2, -0.16, 0.4, 0.16, a, [0.01, 0.01, 0.05, 0.05]);
  extra((own) => person(room, m + 0.32, 0, 'reach', -1, own));
  extra((own) => cat(room, m - 0.32, 0, own));
};

interface Kind {
  furnish: Furnish;
  /** Preferred width in floor heights. */
  width: number;
}
const LIVING: Kind[] = [
  { furnish: livingRoom, width: 1.75 },
  { furnish: bathroom, width: 1.3 },
  { furnish: bedroom, width: 1.45 },
  { furnish: kitchen, width: 1.5 },
  { furnish: musicRoom, width: 1.35 },
  { furnish: diningRoom, width: 1.3 },
  { furnish: study, width: 1.5 },
  { furnish: kidsRoom, width: 1.45 },
  { furnish: winterGarden, width: 1.2 },
  { furnish: laundry, width: 1.3 },
  { furnish: hallway, width: 0.92 },
];
const LOWER: Kind[] = [
  { furnish: cellar, width: 1.35 },
  { furnish: workshop, width: 1.5 },
  { furnish: storeRoom, width: 1.2 },
  { furnish: laundry, width: 1.3 },
  { furnish: kitchen, width: 1.5 },
  { furnish: hallway, width: 0.92 },
];
const ATTIC: Furnish[] = [atticStudio, atticStore, atticDen];
const TALL: Furnish[] = [tallLibrary, treeRoom];

function wallpaper(ctx: Ctx, w: number, c: number, wall: string, second: string, rand: Rand) {
  const [kind, size] = rolls(rand, 2);
  const s = 0.09 + size * 0.05;
  ctx.fillStyle = second;
  ctx.strokeStyle = second;
  if (kind < 0.2) {
    for (let x = s / 2; x < w; x += s) ctx.fillRect(x, -c, s * 0.42, c);
  } else if (kind < 0.4) {
    ctx.beginPath();
    for (let j = 0; j * s < c; j++) {
      for (let x = (j % 2) * s * 0.5 + s * 0.3; x < w; x += s) {
        ctx.moveTo(x + s * 0.15, -c + (j + 0.5) * s);
        ctx.arc(x, -c + (j + 0.5) * s, s * 0.15, 0, TAU);
      }
    }
    ctx.fill();
  } else if (kind < 0.58) {
    ctx.lineWidth = 0.012;
    ctx.beginPath();
    for (let x = -c; x < w + c; x += s * 1.3) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x + c, -c);
      ctx.moveTo(x, -c);
      ctx.lineTo(x + c, 0);
    }
    ctx.stroke();
  } else if (kind < 0.76) {
    ctx.beginPath();
    for (let j = 0; j * s * 1.3 < c; j++) {
      for (let x = (j % 2) * s * 0.65 + s * 0.4; x < w; x += s * 1.3) {
        const y = -c + (j + 0.5) * s * 1.3;
        ctx.moveTo(x, y + s * 0.4);
        ctx.quadraticCurveTo(x - s * 0.42, y, x, y - s * 0.4);
        ctx.quadraticCurveTo(x + s * 0.42, y, x, y + s * 0.4);
      }
    }
    ctx.fill();
  } else {
    // Panelling below, plain paint above.
    ctx.fillRect(0, -0.34, w, 0.34);
    ctx.fillStyle = wall;
    for (let x = 0.05; x < w - 0.1; x += 0.2) ctx.fillRect(x, -0.29, Math.min(0.15, w - x - 0.05), 0.22);
  }
}

// scheme-mode: semantic — bg for the cut walls and floors, foregrounds for wallpaper, furniture, clothes and the roof
export const cutawayHouseRooms: PatternGenerator = {
  name: 'cutaway-house-rooms',
  displayName: 'Cutaway House Rooms',
  description:
    'Doll house cross-section of a tall home with its front removed: bedroom, bath, kitchen, piano, library and cellar, each with its own wallpaper, stairs between the floors, an attic under the roof, people and a cat.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const clutter = getParam(options, paramDefs, 'clutter');
    const stairs = getParam(options, paramDefs, 'stairs');

    const plan = forkRand(rand);
    const floorAt = forkPlaces(rand);
    const roomAt = forkPlaces(rand);
    const deckRand = forkRand(rand);

    const visible = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : [contrastingColor(bg, [...fgColors, '#808080'], 1.5)];
    const glow = (color: string) => contrastRatio(color, '#000000');
    const palest = [bg, ...pool].reduce((best, color) => (glow(color) > glow(best) ? color : best));
    const darkest = [bg, ...pool].reduce((best, color) => (glow(color) < glow(best) ? color : best));
    const rich = pool.length > 2;
    const day = glow(bg) > 6;
    const ink = lerpColor(darkest, '#000000', 0.2);
    const pale = lerpColor(palest, '#ffffff', 0.35);
    const blue = nearestHue(pool, 208);
    const warm = nearestHue(pool, 28);
    const tinted = rich && !hasWarmth([bg, ...fgColors]);
    const palette: Palette = {
      bg,
      ink,
      pale,
      wood: rich ? lerpColor(warm, ink, 0.42) : lerpColor(bg, pool[0], day ? 0.8 : 0.55),
      leaf: rich ? nearestHue(pool, 135) : pool[0],
      metal: lerpColor(pale, ink, 0.42),
      lamp: rich ? lerpColor(nearestHue(pool, 48), pale, 0.35) : pale,
      water: rich ? daylight(blue, day ? 74 : 60) : lerpColor(bg, pool[0], 0.3),
      skins: tinted
        ? [0.06, 0.24, 0.44, 0.64].map((share) => lerpColor(palest, darkest, share))
        : rich
          ? ([[27, 66, 80], [25, 58, 68], [22, 48, 50], [18, 42, 34]] as const).map(([hue, s, l]) => rgbToHex(...hslToRgb(hue, s, l)))
          : [pale, lerpColor(pale, ink, 0.85)],
      tinted,
      hairs: rich ? [ink, lerpColor(ink, warm, 0.35), lerpColor(warm, nearestHue(pool, 45), 0.4)] : [ink],
      brights: rich ? pool : [pool[0], lerpColor(bg, pool[0], 0.55), pale],
    };
    const strengths = rich ? (day ? [0.38, 0.62, 0.9, 0.5, 0.75] : [0.42, 0.6, 0.78, 0.5]) : [0.16, 0.36, 0.24, 0.5];

    const { width, height } = enterVisibleFrame(ctx, options);
    const target = ((getParam(options, paramDefs, 'roomSize') / 100) * Math.min(width, height)) / granularity;
    const floors = Math.max(3, Math.round(height / target));
    const shares = Array.from({ length: floors }, (_, i) => (i === 0 ? 1.12 : 0.92 + floorAt(i)() * 0.16));
    const total = shares.reduce((sum, share) => sum + share, 0);
    const heights = shares.map((share) => (share / total) * height);
    const tops = heights.map((_, i) => heights.slice(0, i).reduce((sum, h) => sum + h, 0));
    const base = height / floors;
    const cut = base * 0.055;

    let previous = bg;
    const apart = (one: string, two: string) => {
      const [p, q] = [hexToRgb(one), hexToRgb(two)];
      return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    };
    const makeRoom = (x: number, bottom: number, w: number, tall: number, scale: number, own: Rand): Room => {
      // Of three candidates the one furthest from the neighbour's wall wins.
      const candidates = Array.from({ length: 3 }, () => {
        const color = pick(pool, own());
        return { color, wall: lerpColor(bg, color, pick(strengths, own())) };
      });
      const { color, wall } = candidates.reduce((best, next) => (apart(next.wall, previous) > apart(best.wall, previous) ? next : best));
      previous = wall;
      const others = withoutColor(pool, color);
      const [first, second] = rolls(own, 2);
      const a = contrastingColor(wall, [pick(others, first), ...others, pale, ink], 1.6);
      const b = contrastingColor(wall, [pick(withoutColor(others, a), second), ...withoutColor(others, a), pale, ink], 1.45);
      const room: Room = {
        ...palette,
        ctx,
        w: w / scale,
        c: tall / scale,
        wall,
        a,
        b,
        timber: contrastingColor(wall, [palette.wood, pale, ink], 1.6),
        rand: own,
        extra: (draw) => {
          const itemRand = forkRand(own);
          if (own() < clutter) draw(itemRand);
        },
      };
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, bottom - tall, w, tall);
      ctx.clip();
      ctx.fillStyle = wall;
      ctx.fillRect(x, bottom - tall, w, tall);
      ctx.translate(x, bottom - 0.03 * scale);
      ctx.scale(scale, scale);
      return room;
    };
    const finish = (room: Room, furnish: Furnish, own: Rand) => {
      const strong = lerpColor(room.wall, contrastRatio(room.wall, pale) > contrastRatio(room.wall, ink) ? pale : ink, 0.13);
      wallpaper(ctx, room.w, room.c, room.wall, strong, forkRand(own));
      rect(ctx, 0, -0.012, room.w, 0.06, room.timber);
      furnish(room);
      ctx.restore();
    };

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    // Sky and roof.
    const sky = rich ? day ? daylight(blue, 80) : lerpColor(bg, blue, 0.32) : lerpColor(bg, pool[0], 0.12);
    const roofColor = rich ? nearestHue(withoutColor(pool, blue), 10) : pool[0];
    const eaves = heights[0];
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, eaves);
    const gables = Math.max(1, Math.round(width / (base * 3.7)));
    const span = width / gables;
    for (let i = 0; i < Math.round(gables * 4); i++) {
      const [sx, sy, size] = rolls(floorAt(i, 77), 3);
      if (day) {
        for (const [dx, dy, r] of [[-0.12, 0, 0.07], [0, -0.03, 0.1], [0.13, 0.005, 0.075]]) disc(ctx, sx * width + dx * base, (0.1 + sy * 0.35) * eaves + dy * base, r * base * (0.6 + size), r * base * 0.62 * (0.6 + size), lerpColor(sky, pale, 0.7));
      } else disc(ctx, sx * width, sy * eaves * 0.7, base * (0.008 + size * 0.012), base * (0.008 + size * 0.012), palette.lamp);
    }
    for (let g = 0; g < gables; g++) {
      const own = roomAt(0, g);
      const [ridgeRoll, chimney, tone] = rolls(own, 3);
      const left = g * span;
      const ridge = left + span * (0.42 + ridgeRoll * 0.16);
      const high = eaves * 0.06;
      const knee = eaves * 0.46;
      const inset = Math.min(span * 0.13, base * 0.42);
      // Gambrel roof: steep at the eaves, flatter towards the ridge.
      const outer: Dot[] = [[left, eaves], [left + inset, knee], [ridge, high], [left + span - inset, knee], [left + span, eaves]];
      const thick = base * 0.11;
      const cx = left + span * (chimney < 0.5 ? 0.24 : 0.76);
      const brick = contrastingColor(sky, [pick(pool, tone), palette.wood, ink], 1.4);
      rect(ctx, cx - base * 0.09, eaves * 0.04, base * 0.18, eaves * 0.5, brick);
      rect(ctx, cx - base * 0.12, eaves * 0.04, base * 0.24, base * 0.05, lerpColor(brick, ink, 0.3));
      poly(ctx, roofColor, outer);
      // Rows of tiles along the slopes.
      const inner: Dot[] = [[left + thick * 1.05, eaves], [left + inset + thick * 0.75, knee + thick * 0.35], [ridge, high + thick * 1.05], [left + span - inset - thick * 0.75, knee + thick * 0.35], [left + span - thick * 1.05, eaves]];
      ctx.strokeStyle = lerpColor(roofColor, ink, 0.3);
      ctx.lineWidth = base * 0.016;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      for (let s = 0; s < 4; s++) {
        const length = Math.hypot(outer[s + 1][0] - outer[s][0], outer[s + 1][1] - outer[s][1]);
        const count = Math.max(2, Math.round(length / (base * 0.1)));
        for (let k = 0; k < count; k++) {
          const t = (k + 0.5) / count;
          ctx.moveTo(outer[s][0] + (outer[s + 1][0] - outer[s][0]) * t, outer[s][1] + (outer[s + 1][1] - outer[s][1]) * t);
          ctx.lineTo(inner[s][0] + (inner[s + 1][0] - inner[s][0]) * t, inner[s][1] + (inner[s + 1][1] - inner[s][1]) * t);
        }
      }
      ctx.stroke();
      ctx.save();
      ctx.beginPath();
      inner.forEach(([x, y]) => ctx.lineTo(x, y));
      ctx.closePath();
      ctx.fillStyle = bg;
      ctx.fill();
      const pad = cut * 0.9;
      ctx.beginPath();
      inner.forEach(([x, y], i) => ctx.lineTo(x + (i < 2 ? pad : i > 2 ? -pad : 0), y + (i === 2 ? pad * 1.4 : i === 1 || i === 3 ? pad * 0.6 : 0)));
      ctx.closePath();
      ctx.clip();
      const room = makeRoom(left, eaves - cut, span, eaves, heights[0] * 0.92, own);
      const furnish = ATTIC[(g + Math.floor(plan() * ATTIC.length)) % ATTIC.length];
      const shift = (ridge - left - span / 2) / (heights[0] * 0.92);
      finish(room, (self) => {
        // Beams follow the roof.
        const [bx, by] = [(ridge - left) / (heights[0] * 0.92), -self.c + 0.16];
        line(ctx, self.timber, 0.03, [[bx - 0.55, by + 0.24], [bx + 0.55, by + 0.24]], 'butt');
        disc(ctx, bx, by + 0.12, 0.052, 0.052, self.pale);
        disc(ctx, bx, by + 0.12, 0.038, 0.038, self.water);
        const [foot, bend] = [thick * 1.05 + pad, inset + thick * 0.75 + pad].map((x) => x / (heights[0] * 0.92));
        const kneeHeight = (eaves - cut - knee - thick * 0.35 - pad * 0.6) / (heights[0] * 0.92);
        const headroom = (x: number) => (kneeHeight * (Math.min(x, self.w - x) - 0.16 - foot)) / (bend - foot);
        atticSides(self, bx, headroom, forkRand(own));
        ctx.save();
        ctx.translate(shift, 0);
        furnish(self);
        ctx.restore();
      }, own);
      ctx.restore();
    }

    // Halls that join two floors, on alternate sides of the house.
    interface Slot {
      from: number;
      to: number;
    }
    const taken: Slot[][] = heights.map(() => []);
    const blocks = Math.max(1, Math.floor(width / base / 5.4));
    const block = width / blocks;
    const roomy = block / base >= 5.4;
    const forced = Math.floor(plan() * blocks);
    const firstPair = plan() < 0.5 || floors < 4 ? 1 : 2;
    for (let floor = 1; floor < floors - 1; floor++) {
      for (let i = 0; i < blocks; i++) {
        const own = roomAt(floor, i, 5);
        const [wide, nudge, isStairs, isTall, which] = rolls(own, 5);
        const climbs = isStairs < stairs || (i === forced && floor === firstPair);
        if (!climbs && isTall > 0.45) continue;
        if (block / base < 2.9 && floor % 2 === 0) continue;
        // More stairs means more of these halls, and wider ones.
        const w = (climbs ? 0.96 + wide * 0.14 + stairs * 0.4 : 1.06 + wide * 0.24) * base;
        const margin = roomy ? (0.95 + nudge * 0.35) * base : 0;
        const from = (floor + i) % 2 === 0 ? i * block + margin : (i + 1) * block - margin - w;
        taken[floor].push({ from, to: from + w });
        taken[floor + 1].push({ from, to: from + w });
        const bottom = tops[floor + 1] + heights[floor + 1];
        const room = makeRoom(from + cut / 2, bottom - cut, w - cut, heights[floor] + heights[floor + 1] - cut, heights[floor + 1], own);
        finish(room, climbs ? stairHall : pick(TALL, which), own);
      }
    }

    // Everything else is dealt from a shuffled deck, so each floor mixes its rooms.
    const deal = (kinds: readonly Kind[]) => {
      let deck: Kind[] = [];
      return () => {
        if (deck.length === 0) {
          deck = [...kinds];
          for (let i = deck.length - 1; i > 0; i--) {
            const j = Math.floor(deckRand() * (i + 1));
            [deck[i], deck[j]] = [deck[j], deck[i]];
          }
        }
        return deck.pop()!;
      };
    };
    const upstairs = deal(LIVING);
    const downstairs = deal(LOWER);
    const homes: { x: number; y: number; scale: number; room: Room }[] = [];
    for (let floor = 1; floor < floors; floor++) {
      const gaps: Slot[] = [];
      let at = 0;
      for (const slot of [...taken[floor]].sort((p, q) => p.from - q.from)) {
        if (slot.from - at > 1) gaps.push({ from: at, to: slot.from });
        at = slot.to;
      }
      if (width - at > 1) gaps.push({ from: at, to: width });
      for (const [index, gap] of gaps.entries()) {
        const length = (gap.to - gap.from) / heights[floor];
        const kinds: Kind[] = [];
        let used = 0;
        while (used < length - 0.55 || kinds.length === 0) {
          const kind = floor === floors - 1 && floors > 3 ? downstairs() : upstairs();
          kinds.push(kind);
          used += kind.width;
        }
        let x = gap.from;
        for (const [i, kind] of kinds.entries()) {
          const w = (kind.width / used) * (gap.to - gap.from);
          const own = roomAt(floor, index, i, 9);
          const bottom = tops[floor] + heights[floor] - cut;
          const room = makeRoom(x + cut / 2, bottom, w - cut, heights[floor] - cut, heights[floor], own);
          // Narrow rooms shrink their furniture instead of cropping it.
          const squeeze = Math.min(1, room.w / (kind.width * 0.86));
          finish(room, (self) => {
            ctx.save();
            ctx.scale(squeeze, squeeze);
            kind.furnish({ ...self, w: self.w / squeeze, c: self.c / squeeze });
            ctx.restore();
          }, own);
          homes.push({ x: x + w * 0.5, y: bottom - 0.03 * heights[floor], scale: heights[floor], room });
          x += w;
        }
      }
    }

    // There is always a cat somewhere near the middle.
    const byMiddle = [...homes].sort((p, q) => Math.hypot(p.x - width / 2, p.y - height / 2) - Math.hypot(q.x - width / 2, q.y - height / 2));
    const catRand = forkRand(deckRand);
    for (const [i, home] of byMiddle.entries()) {
      const [there, dx] = rolls(catRand, 2);
      if (i !== 1 && there > 0.1 + clutter * 0.1) continue;
      ctx.save();
      ctx.translate(home.x + (dx - 0.5) * 0.3 * home.scale, home.y);
      ctx.scale(home.scale, home.scale);
      cat(home.room, 0, 0, forkRand(catRand));
      ctx.restore();
    }
    ctx.restore();
  },
};
