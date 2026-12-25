import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  enterVisibleFrame,
  forkPlaces,
  forkRand,
  hasWarmth,
  nearestHue,
  tossLayout,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'domeSize', label: 'Dome Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'buildings', label: 'Buildings', min: 0.4, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'astronauts', label: 'Astronauts', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const modulo = (value: number, by: number) => ((value % by) + by) % by;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

// ── Shapes ──────────────────────────────────────────────────────────────────

function shape(ctx: Ctx, color: string | CanvasGradient, trace: () => void) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace();
  ctx.fill();
}

function disc(ctx: Ctx, color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
  shape(ctx, color, () => ctx.ellipse(x, y, rx, ry, turn, 0, TAU));
}

function box(ctx: Ctx, color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
  shape(ctx, color, () => ctx.roundRect(x, y, w, h, r));
}

function poly(ctx: Ctx, color: string | CanvasGradient, points: readonly Dot[]) {
  shape(ctx, color, () => points.forEach(([x, y]) => ctx.lineTo(x, y)));
}

function line(ctx: Ctx, color: string | CanvasGradient, width: number, trace: () => void, cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace();
  ctx.stroke();
}

function placed(ctx: Ctx, x: number, y: number, scale: number, draw: () => void, turn = 0, flip = 1) {
  ctx.save();
  ctx.translate(x, y);
  if (turn !== 0) ctx.rotate(turn);
  ctx.scale(scale * flip, scale);
  draw();
  ctx.restore();
}

/** Every colour of one row. Its shadows are the same drawings with all colours alike. */
interface Kit {
  hull: string;
  hullShade: string;
  metal: string;
  metalDark: string;
  dark: string;
  pale: string;
  lamp: string;
  glow: string;
  night: string;
  leaf: string;
  leafDark: string;
  water: string;
  wood: string;
  skin: string;
  brights: readonly string[];
  /** One pixel in the units of the current drawing */
  px: number;
}

const bright = (kit: Kit, index: number) => kit.brights[modulo(index, kit.brights.length)];
const flatKit = (color: string, px: number): Kit => ({
  hull: color, hullShade: color, metal: color, metalDark: color, dark: color, pale: color, lamp: color, glow: color,
  night: color, leaf: color, leafDark: color, water: color, wood: color, skin: color, brights: [color], px,
});

// ── People ──────────────────────────────────────────────────────────────────

type Pose = 'hop' | 'plant' | 'throw' | 'catch' | 'wave' | 'carry' | 'sit' | 'walk';

/** Joints of an astronaut one unit tall, facing right, feet at y = 0. */
const JOINTS: Record<Pose, { legs: Dot[][]; arms: Dot[][]; lean: number }> = {
  hop: { legs: [[[-0.07, -0.3], [-0.19, -0.2], [-0.3, -0.25]], [[0.07, -0.3], [0.2, -0.24], [0.17, -0.08]]], arms: [[[-0.1, -0.52], [-0.25, -0.58], [-0.33, -0.7]], [[0.12, -0.52], [0.27, -0.56], [0.35, -0.68]]], lean: 0.08 },
  plant: { legs: [[[-0.07, -0.3], [-0.1, -0.15], [-0.12, -0.03]], [[0.07, -0.3], [0.12, -0.16], [0.12, -0.03]]], arms: [[[-0.1, -0.52], [0.08, -0.42], [0.28, -0.44]], [[0.12, -0.52], [0.22, -0.5], [0.3, -0.56]]], lean: 0.06 },
  throw: { legs: [[[-0.07, -0.3], [-0.13, -0.16], [-0.2, -0.03]], [[0.07, -0.3], [0.15, -0.18], [0.13, -0.03]]], arms: [[[-0.1, -0.52], [-0.22, -0.46], [-0.2, -0.33]], [[0.12, -0.54], [0.23, -0.66], [0.34, -0.8]]], lean: -0.1 },
  catch: { legs: [[[-0.07, -0.3], [-0.14, -0.17], [-0.12, -0.03]], [[0.07, -0.3], [0.14, -0.17], [0.18, -0.03]]], arms: [[[-0.08, -0.54], [0.12, -0.6], [0.24, -0.76]], [[0.12, -0.52], [0.25, -0.54], [0.36, -0.66]]], lean: 0.02 },
  wave: { legs: [[[-0.07, -0.3], [-0.08, -0.16], [-0.09, -0.03]], [[0.07, -0.3], [0.08, -0.16], [0.09, -0.03]]], arms: [[[-0.1, -0.52], [-0.22, -0.44], [-0.21, -0.3]], [[0.12, -0.54], [0.25, -0.62], [0.24, -0.82]]], lean: 0 },
  carry: { legs: [[[-0.07, -0.3], [-0.1, -0.16], [-0.18, -0.05]], [[0.07, -0.3], [0.14, -0.18], [0.13, -0.03]]], arms: [[[-0.06, -0.5], [0.08, -0.38], [0.26, -0.4]], [[0.12, -0.5], [0.18, -0.38], [0.32, -0.4]]], lean: -0.08 },
  sit: { legs: [[[-0.03, -0.28], [0.18, -0.3], [0.2, -0.12]], [[0.05, -0.27], [0.24, -0.28], [0.27, -0.1]]], arms: [[[-0.06, -0.5], [0.12, -0.42], [0.27, -0.46]], [[0.1, -0.5], [0.19, -0.4], [0.32, -0.45]]], lean: -0.04 },
  walk: { legs: [[[-0.07, -0.3], [-0.12, -0.17], [-0.22, -0.07]], [[0.07, -0.3], [0.17, -0.19], [0.16, -0.03]]], arms: [[[-0.1, -0.52], [-0.2, -0.42], [-0.14, -0.31]], [[0.12, -0.52], [0.22, -0.42], [0.3, -0.48]]], lean: 0.05 },
};

function drawAstronaut(ctx: Ctx, kit: Kit, pose: Pose, trim: string) {
  const { legs, arms, lean } = JOINTS[pose];
  const limb = (points: readonly Dot[], color: string, cuff: string, width: number) => {
    line(ctx, color, width, () => points.forEach(([x, y]) => ctx.lineTo(x, y)));
    const [end, before] = [points[points.length - 1], points[points.length - 2]];
    line(ctx, cuff, width * 1.06, () => {
      ctx.moveTo(mix(before[0], end[0], 0.8), mix(before[1], end[1], 0.8));
      ctx.lineTo(end[0], end[1]);
    });
  };
  ctx.save();
  ctx.rotate(lean);
  limb(arms[0], kit.hullShade, trim, 0.1);
  box(ctx, kit.metalDark, -0.25, -0.66, 0.2, 0.36, 0.05);
  box(ctx, trim, -0.25, -0.6, 0.2, 0.05);
  limb(legs[0], kit.hullShade, kit.metalDark, 0.13);
  limb(legs[1], kit.hull, kit.metalDark, 0.13);
  box(ctx, kit.hull, -0.145, -0.64, 0.3, 0.38, 0.1);
  shape(ctx, kit.hullShade, () => ctx.roundRect(-0.145, -0.64, 0.1, 0.38, [0.1, 0, 0, 0.1]));
  box(ctx, trim, -0.145, -0.37, 0.3, 0.055);
  box(ctx, kit.metalDark, 0.02, -0.54, 0.1, 0.075, 0.015);
  disc(ctx, trim, 0.045, -0.5, 0.017);
  disc(ctx, kit.lamp, 0.09, -0.5, 0.017);
  limb(arms[1], kit.hull, trim, 0.105);
  disc(ctx, kit.hull, 0.02, -0.79, 0.2);
  shape(ctx, kit.hullShade, () => {
    ctx.arc(0.02, -0.79, 0.2, Math.PI * 0.55, Math.PI * 1.35);
    ctx.quadraticCurveTo(-0.12, -0.75, -0.01, -0.6);
  });
  box(ctx, trim, -0.12, -0.63, 0.29, 0.045, 0.02);
  shape(ctx, kit.night, () => ctx.ellipse(0.085, -0.79, 0.135, 0.125, 0, 0, TAU));
  shape(ctx, kit.lamp, () => {
    ctx.arc(0.085, -0.79, 0.105, -Math.PI * 0.62, -Math.PI * 0.08);
    ctx.quadraticCurveTo(0.12, -0.85, 0.05, -0.89);
  });
  disc(ctx, kit.pale, 0.03, -0.77, 0.022);
  ctx.restore();
}

/** A dog in its own round helmet. */
function drawMoonDog(ctx: Ctx, kit: Kit, trim: string) {
  for (const [x, y] of [[-0.24, -0.02], [-0.14, 0], [0.13, -0.02], [0.23, 0]]) line(ctx, kit.hullShade, 0.075, () => { ctx.moveTo(x * 0.85, -0.2); ctx.lineTo(x, y - 0.03); });
  line(ctx, kit.hull, 0.05, () => { ctx.moveTo(-0.25, -0.33); ctx.quadraticCurveTo(-0.4, -0.38, -0.4, -0.52); });
  box(ctx, kit.hull, -0.29, -0.4, 0.55, 0.24, 0.11);
  box(ctx, trim, -0.12, -0.4, 0.09, 0.24);
  disc(ctx, kit.wood, 0.28, -0.52, 0.12);
  disc(ctx, kit.wood, 0.37, -0.48, 0.075, 0.055);
  disc(ctx, kit.dark, 0.43, -0.49, 0.025);
  disc(ctx, kit.dark, 0.31, -0.55, 0.02);
  shape(ctx, kit.dark, () => ctx.ellipse(0.19, -0.5, 0.04, 0.09, 0.3, 0, TAU));
  disc(ctx, withAlpha(kit.pale, 0.28), 0.29, -0.51, 0.2);
  line(ctx, kit.pale, 0.02, () => ctx.arc(0.29, -0.51, 0.2, 0, TAU));
}

/** Someone at home, without a space suit. */
function drawResident(ctx: Ctx, kit: Kit, x: number, y: number, s: number, shirt: string, sitting = false) {
  placed(ctx, x, y, s, () => {
    if (!sitting) for (const side of [-1, 1]) line(ctx, kit.dark, 0.11, () => { ctx.moveTo(side * 0.07, -0.35); ctx.lineTo(side * 0.08, -0.02); });
    shape(ctx, shirt, () => {
      ctx.moveTo(-0.11, -0.72);
      ctx.quadraticCurveTo(0, -0.8, 0.11, -0.72);
      ctx.lineTo(0.17, -0.3);
      ctx.lineTo(-0.17, -0.3);
    });
    disc(ctx, kit.skin, 0, -0.88, 0.125);
    shape(ctx, kit.dark, () => {
      ctx.arc(0, -0.9, 0.14, Math.PI * 0.95, Math.PI * 2.05);
      ctx.quadraticCurveTo(0, -0.95, -0.14, -0.88);
    });
  });
}

// ── Life inside the domes. The floor is an ellipse of 0.9 by 0.17, radius 1. ─

function drawTree(ctx: Ctx, kit: Kit, x: number, y: number, tall: number, fruit?: string) {
  line(ctx, kit.wood, tall * 0.09, () => { ctx.moveTo(x, y); ctx.lineTo(x, y - tall * 0.6); });
  for (const [dx, dy, r] of [[-0.17, -0.55, 0.2], [0.18, -0.58, 0.2], [0, -0.78, 0.25]]) disc(ctx, kit.leafDark, x + dx * tall + tall * 0.03, y + dy * tall + tall * 0.03, r * tall);
  for (const [dx, dy, r] of [[-0.18, -0.58, 0.17], [0.15, -0.62, 0.16], [-0.02, -0.8, 0.21]]) disc(ctx, kit.leaf, x + dx * tall, y + dy * tall, r * tall);
  if (fruit) for (const [dx, dy] of [[-0.2, -0.52], [0.12, -0.66], [-0.06, -0.86], [0.2, -0.5], [-0.02, -0.68]]) disc(ctx, fruit, x + dx * tall, y + dy * tall, tall * 0.045);
}

function drawPalm(ctx: Ctx, kit: Kit, x: number, y: number, tall: number) {
  line(ctx, kit.wood, tall * 0.08, () => { ctx.moveTo(x, y); ctx.quadraticCurveTo(x - tall * 0.08, y - tall * 0.5, x + tall * 0.06, y - tall * 0.8); });
  for (let i = 0; i < 7; i++) {
    const angle = Math.PI * (1.02 + (i / 6) * 0.96);
    const [ex, ey] = [x + tall * 0.06 + Math.cos(angle) * tall * 0.42, y - tall * 0.8 + Math.sin(angle) * tall * 0.2 + tall * 0.12];
    shape(ctx, i % 2 ? kit.leaf : kit.leafDark, () => {
      ctx.moveTo(x + tall * 0.06, y - tall * 0.8);
      ctx.quadraticCurveTo(mix(x, ex, 0.55), ey - tall * 0.3, ex, ey);
      ctx.quadraticCurveTo(mix(x, ex, 0.55), ey - tall * 0.14, x + tall * 0.06, y - tall * 0.77);
    });
  }
}

function drawFlowers(ctx: Ctx, kit: Kit, x: number, y: number, count: number, step: number, tone: number) {
  for (let i = 0; i < count; i++) {
    const [px, tall] = [x + i * step, 0.1 + ((i * 7) % 4) * 0.018];
    line(ctx, kit.leaf, 0.014, () => { ctx.moveTo(px, y); ctx.lineTo(px, y - tall); });
    disc(ctx, bright(kit, tone + i), px, y - tall, 0.036);
    disc(ctx, kit.lamp, px, y - tall, 0.013);
  }
}

type Inside = { floor: (kit: Kit) => string; draw: (ctx: Ctx, kit: Kit, own: readonly number[]) => void };

const INSIDES: Inside[] = [
  // Garden with a bench
  { floor: (kit) => kit.leafDark, draw: (ctx, kit, own) => {
    const tone = Math.floor(own[0] * 7);
    disc(ctx, kit.leaf, 0, 0.03, 0.8, 0.11);
    drawPalm(ctx, kit, -0.42, 0, 0.74);
    drawTree(ctx, kit, 0.4, -0.02, 0.66, bright(kit, tone));
    drawTree(ctx, kit, -0.02, -0.06, 0.5);
    disc(ctx, kit.water, 0.02, 0.07, 0.25, 0.045);
    drawFlowers(ctx, kit, -0.72, 0.07, 5, 0.1, tone);
    drawFlowers(ctx, kit, 0.38, 0.09, 4, 0.1, tone + 2);
    drawResident(ctx, kit, 0.2, 0.03, 0.34, bright(kit, tone + 1));
  } },
  // Bedroom with bunks
  { floor: (kit) => kit.wood, draw: (ctx, kit, own) => {
    const tone = Math.floor(own[0] * 7);
    disc(ctx, bright(kit, tone + 1), 0, 0.05, 0.46, 0.075);
    disc(ctx, kit.pale, 0, 0.05, 0.3, 0.045);
    for (const [x, wide, levels] of [[-0.78, 0.62, 2], [0.2, 0.6, 1]] as const) {
      for (let k = 0; k < levels; k++) {
        const y = 0.02 - k * 0.36;
        box(ctx, kit.pale, x, y - 0.16, wide, 0.1, 0.03);
        disc(ctx, kit.skin, x + 0.11, y - 0.2, 0.05);
        shape(ctx, bright(kit, tone + k * 2), () => {
          ctx.moveTo(x + 0.17, y - 0.1);
          ctx.quadraticCurveTo(x + 0.2, y - 0.27, x + 0.36, y - 0.22);
          ctx.quadraticCurveTo(x + wide - 0.1, y - 0.19, x + wide, y - 0.2);
          ctx.lineTo(x + wide, y - 0.08);
          ctx.lineTo(x + 0.17, y - 0.08);
        });
        box(ctx, kit.metalDark, x - 0.02, y - 0.09, wide + 0.04, 0.05);
      }
      for (const side of [0, wide]) line(ctx, kit.metalDark, 0.035, () => { ctx.moveTo(x + side, 0.04); ctx.lineTo(x + side, levels === 2 ? -0.62 : -0.26); });
    }
    line(ctx, kit.dark, 0.014, () => { ctx.moveTo(0.02, -1); ctx.lineTo(0.02, -0.62); });
    shape(ctx, bright(kit, tone + 3), () => ctx.arc(0.02, -0.56, 0.12, Math.PI, TAU));
    disc(ctx, kit.lamp, 0.02, -0.54, 0.05);
    drawFlowers(ctx, kit, 0.62, -0.2, 2, 0.07, tone);
  } },
  // Café
  { floor: (kit) => bright(kit, 2), draw: (ctx, kit, own) => {
    const tone = Math.floor(own[0] * 7);
    drawPalm(ctx, kit, 0.66, 0, 0.52);
    for (const [x, y] of [[-0.36, 0], [0.28, 0.05]]) {
      drawResident(ctx, kit, x - 0.2, y, 0.42, bright(kit, tone + (x > 0 ? 1 : 0)), true);
      drawResident(ctx, kit, x + 0.2, y, 0.42, bright(kit, tone + (x > 0 ? 3 : 2)), true);
      line(ctx, kit.metalDark, 0.03, () => { ctx.moveTo(x, y + 0.04); ctx.lineTo(x, y - 0.18); });
      disc(ctx, kit.pale, x, y - 0.18, 0.18, 0.035);
      disc(ctx, bright(kit, tone + 4), x - 0.05, y - 0.21, 0.035, 0.04);
      line(ctx, kit.dark, 0.014, () => { ctx.moveTo(x, -1); ctx.lineTo(x, -0.66); });
      disc(ctx, kit.lamp, x, -0.6, 0.075);
    }
  } },
  // Pool
  { floor: (kit) => kit.pale, draw: (ctx, kit, own) => {
    const tone = Math.floor(own[0] * 7);
    drawPalm(ctx, kit, -0.6, -0.02, 0.62);
    drawPalm(ctx, kit, 0.66, -0.02, 0.48);
    disc(ctx, kit.metalDark, 0.02, 0.035, 0.6, 0.115);
    disc(ctx, kit.water, 0.02, 0.045, 0.56, 0.095);
    line(ctx, kit.pale, 0.014, () => { for (const [x, y] of [[-0.3, 0.05], [0.1, 0.09], [0.24, 0.02]]) { ctx.moveTo(x, y); ctx.quadraticCurveTo(x + 0.06, y - 0.025, x + 0.12, y); } });
    disc(ctx, kit.skin, -0.12, -0.03, 0.055);
    line(ctx, bright(kit, tone), 0.05, () => ctx.ellipse(-0.12, 0.03, 0.12, 0.035, 0, 0, TAU));
    line(ctx, kit.metalDark, 0.03, () => { ctx.moveTo(0.36, -0.02); ctx.lineTo(0.36, -0.42); });
    for (let i = 0; i < 6; i++) shape(ctx, i % 2 ? kit.pale : bright(kit, tone + 1), () => {
      const [a, b] = [Math.PI * (1 + i / 6), Math.PI * (1 + (i + 1) / 6)];
      ctx.moveTo(0.36, -0.6);
      ctx.lineTo(0.36 + Math.cos(a) * 0.32, -0.38);
      ctx.quadraticCurveTo(0.36 + Math.cos((a + b) / 2) * 0.32, -0.42, 0.36 + Math.cos(b) * 0.32, -0.38);
    });
  } },
  // Library
  { floor: (kit) => bright(kit, 0), draw: (ctx, kit, own) => {
    const tone = Math.floor(own[0] * 7);
    for (const [x, tall] of [[-0.68, 0.5], [-0.32, 0.7], [0.36, 0.56]]) {
      box(ctx, kit.wood, x, -tall, 0.34, tall + 0.01, 0.02);
      const shelves = Math.round(tall / 0.17);
      for (let k = 0; k < shelves; k++) {
        const y = -tall + 0.03 + k * 0.17;
        box(ctx, kit.dark, x + 0.025, y, 0.29, 0.14);
        for (let b = 0; b < 6; b++) box(ctx, bright(kit, tone + b * 3 + k), x + 0.032 + b * 0.046, y + 0.02 + ((b * 5 + k) % 3) * 0.014, 0.036, 0.12 - ((b * 5 + k) % 3) * 0.014);
      }
    }
    shape(ctx, bright(kit, tone + 1), () => ctx.roundRect(0.02, -0.26, 0.3, 0.28, [0.1, 0.1, 0.02, 0.02]));
    drawResident(ctx, kit, 0.17, 0.05, 0.42, bright(kit, tone + 3), true);
    box(ctx, kit.pale, 0.09, -0.16, 0.16, 0.07, 0.01);
    line(ctx, kit.metalDark, 0.02, () => { ctx.moveTo(-0.08, 0.04); ctx.lineTo(-0.08, -0.4); });
    disc(ctx, kit.lamp, -0.08, -0.44, 0.09);
  } },
  // Sheep meadow
  { floor: (kit) => kit.leafDark, draw: (ctx, kit, own) => {
    const tone = Math.floor(own[0] * 7);
    disc(ctx, kit.leaf, 0, 0.03, 0.82, 0.11);
    drawTree(ctx, kit, -0.36, -0.03, 0.72, bright(kit, tone));
    for (const [x, y, s, face] of [[0.05, 0, 0.9, 1], [0.48, 0.03, 1, -1], [-0.5, 0.08, 1.05, 1]]) placed(ctx, x, y, s, () => {
      for (const leg of [-0.08, -0.03, 0.05, 0.09]) line(ctx, kit.dark, 0.022, () => { ctx.moveTo(leg, -0.06); ctx.lineTo(leg, 0); });
      for (const [dx, dy, r] of [[-0.09, -0.12, 0.07], [0.08, -0.12, 0.07], [0, -0.16, 0.085], [0, -0.09, 0.08]]) disc(ctx, kit.pale, dx, dy, r);
      disc(ctx, kit.dark, 0.17, -0.15, 0.05, 0.036, 0.5);
    }, 0, face);
    drawFlowers(ctx, kit, 0.14, 0.12, 4, 0.12, tone);
  } },
  // Playground
  { floor: (kit) => bright(kit, 4), draw: (ctx, kit, own) => {
    const tone = Math.floor(own[0] * 7);
    drawTree(ctx, kit, 0.7, -0.02, 0.46);
    line(ctx, kit.metalDark, 0.03, () => { ctx.moveTo(-0.74, 0.03); ctx.lineTo(-0.62, -0.56); ctx.lineTo(-0.5, 0.03); ctx.moveTo(-0.12, 0.03); ctx.lineTo(-0.22, -0.56); ctx.lineTo(-0.34, 0.03); ctx.moveTo(-0.62, -0.56); ctx.lineTo(-0.22, -0.56); });
    line(ctx, kit.dark, 0.014, () => { ctx.moveTo(-0.48, -0.56); ctx.lineTo(-0.56, -0.16); ctx.moveTo(-0.38, -0.56); ctx.lineTo(-0.46, -0.14); });
    drawResident(ctx, kit, -0.51, 0, 0.36, bright(kit, tone), true);
    line(ctx, bright(kit, tone + 1), 0.07, () => { ctx.moveTo(0.18, -0.46); ctx.quadraticCurveTo(0.3, -0.12, 0.56, 0.02); });
    line(ctx, kit.metalDark, 0.025, () => { ctx.moveTo(0.16, 0.03); ctx.lineTo(0.16, -0.46); ctx.moveTo(0.05, 0.03); ctx.lineTo(0.05, -0.46); for (let k = 0; k < 4; k++) { ctx.moveTo(0.05, -0.08 - k * 0.11); ctx.lineTo(0.16, -0.08 - k * 0.11); } });
    drawResident(ctx, kit, 0.12, -0.45, 0.34, bright(kit, tone + 2));
    disc(ctx, bright(kit, tone + 3), -0.04, 0.07, 0.07);
  } },
];

// ── Buildings and vehicles. Feet at y = 0, light from the left. ─────────────

function drawDome(ctx: Ctx, kit: Kit, own: readonly number[], inside: Inside, solid: boolean) {
  const trim = bright(kit, Math.floor(own[1] * 7));
  disc(ctx, kit.metalDark, 0, 0.035, 1.1, 0.235);
  disc(ctx, kit.metal, 0, 0, 1.1, 0.235);
  shape(ctx, kit.hull, () => ctx.ellipse(0, 0, 1.1, 0.235, 0, Math.PI * 0.62, Math.PI * 1.1));
  const glass = () => {
    ctx.moveTo(-1, 0);
    ctx.arc(0, 0, 1, Math.PI, TAU);
    ctx.ellipse(0, 0, 1, 0.2, 0, 0, Math.PI);
  };
  if (solid) return shape(ctx, kit.dark, glass);
  const warm = ctx.createRadialGradient(0, -0.1, 0.1, 0, -0.2, 1.05);
  warm.addColorStop(0, kit.glow);
  warm.addColorStop(0.55, lerpColor(kit.glow, kit.lamp, 0.55));
  warm.addColorStop(1, lerpColor(kit.lamp, kit.night, 0.55));
  shape(ctx, warm, glass);
  disc(ctx, inside.floor(kit), 0, 0.01, 0.93, 0.165);
  ctx.save();
  ctx.beginPath();
  glass();
  ctx.clip();
  inside.draw(ctx, kit, own);
  // Glass: shaded side, ribs, bright window panes
  shape(ctx, withAlpha(kit.night, 0.3), () => {
    ctx.arc(0, 0, 1.02, -Math.PI * 0.42, Math.PI * 0.2);
    ctx.quadraticCurveTo(0.82, -0.55, 0.25, -1);
  });
  line(ctx, withAlpha(kit.pale, 0.55), Math.max(0.014, kit.px * 0.8), () => {
    for (const x of [0.34, 0.74]) {
      ctx.moveTo(-x, 0.14);
      ctx.ellipse(0, 0, x, 1, 0, Math.PI, TAU);
      ctx.lineTo(x, 0.14);
    }
    for (const h of [0.42, 0.76]) {
      const r = Math.sqrt(1 - h * h);
      ctx.moveTo(r, -h);
      ctx.ellipse(0, -h, r, r * 0.17, 0, 0, Math.PI);
    }
  });
  for (const [from, to, inner] of [[1.13, 1.27, 0.8], [1.3, 1.36, 0.83]]) shape(ctx, withAlpha(kit.pale, 0.62), () => {
    ctx.arc(0, 0, 0.93, Math.PI * from, Math.PI * to);
    ctx.arc(0, 0, inner, Math.PI * to, Math.PI * from, true);
  });
  ctx.restore();
  line(ctx, kit.pale, Math.max(0.026, kit.px), () => ctx.arc(0, 0, 1, Math.PI, TAU));
  line(ctx, trim, Math.max(0.05, kit.px), () => ctx.ellipse(0, 0.01, 1.04, 0.215, 0, Math.PI * 0.02, Math.PI * 0.98));
  // Air lock in front
  const x = own[2] < 0.5 ? -0.62 : 0.6;
  box(ctx, kit.hullShade, x - 0.17, -0.27, 0.36, 0.47, [0.17, 0.17, 0, 0]);
  box(ctx, kit.hull, x - 0.2, -0.26, 0.34, 0.47, [0.17, 0.17, 0, 0]);
  box(ctx, kit.night, x - 0.12, -0.16, 0.18, 0.36, [0.09, 0.09, 0, 0]);
  disc(ctx, kit.lamp, x - 0.03, -0.07, 0.045);
}

type Thing = (ctx: Ctx, kit: Kit, own: readonly number[]) => void;

/** Buildings with the half width that they need. */
const BUILDINGS: { half: number; draw: Thing }[] = [
  // Living module on legs
  { half: 0.8, draw: (ctx, kit, own) => {
    const trim = bright(kit, Math.floor(own[1] * 7));
    for (const x of [-0.5, 0, 0.5]) line(ctx, kit.metalDark, 0.05, () => { ctx.moveTo(x, -0.26); ctx.lineTo(x - 0.09, 0); ctx.moveTo(x, -0.26); ctx.lineTo(x + 0.09, 0); });
    box(ctx, kit.hull, -0.74, -0.86, 1.48, 0.64, 0.32);
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(-0.74, -0.86, 1.48, 0.64, 0.32);
    ctx.clip();
    box(ctx, kit.hullShade, -0.8, -0.42, 1.6, 0.24);
    box(ctx, trim, -0.36, -0.9, 0.09, 0.7);
    box(ctx, trim, 0.3, -0.9, 0.09, 0.7);
    ctx.restore();
    for (const x of [-0.52, -0.13, 0.13, 0.53]) {
      disc(ctx, kit.metalDark, x, -0.58, 0.115);
      disc(ctx, kit.lamp, x, -0.58, 0.085);
    }
    disc(ctx, kit.skin, 0.13, -0.56, 0.04);
    line(ctx, kit.metal, 0.03, () => { ctx.moveTo(-0.18, -0.24); ctx.lineTo(-0.24, 0.02); ctx.moveTo(-0.06, -0.24); ctx.lineTo(-0.12, 0.02); for (let k = 1; k < 4; k++) { ctx.moveTo(-0.18 - k * 0.015, -0.24 + k * 0.065); ctx.lineTo(-0.06 - k * 0.015, -0.24 + k * 0.065); } });
    line(ctx, kit.metal, 0.025, () => { ctx.moveTo(0.52, -0.86); ctx.lineTo(0.52, -1.16); });
    disc(ctx, trim, 0.52, -1.18, 0.045);
  } },
  // Greenhouse
  { half: 0.9, draw: (ctx, kit, own) => {
    const tone = Math.floor(own[1] * 7);
    box(ctx, kit.metalDark, -0.86, -0.12, 1.72, 0.14, 0.03);
    shape(ctx, lerpColor(kit.glow, kit.leaf, 0.25), () => ctx.roundRect(-0.8, -0.66, 1.6, 0.56, [0.3, 0.3, 0, 0]));
    for (let i = 0; i < 7; i++) {
      const x = -0.66 + i * 0.22;
      disc(ctx, kit.leafDark, x, -0.2, 0.11, 0.12);
      disc(ctx, kit.leaf, x - 0.02, -0.25, 0.08, 0.09);
      disc(ctx, bright(kit, tone + (i % 2)), x + 0.04, -0.22, 0.038);
    }
    for (let i = 0; i < 6; i++) disc(ctx, kit.leaf, -0.55 + i * 0.22, -0.46, 0.05, 0.075);
    line(ctx, withAlpha(kit.pale, 0.8), Math.max(0.02, kit.px * 0.8), () => {
      ctx.roundRect(-0.8, -0.66, 1.6, 0.56, [0.3, 0.3, 0, 0]);
      for (const x of [-0.4, 0, 0.4]) { ctx.moveTo(x, -0.66); ctx.lineTo(x, -0.1); }
      ctx.moveTo(-0.8, -0.38);
      ctx.lineTo(0.8, -0.38);
    });
    box(ctx, withAlpha(kit.pale, 0.55), -0.68, -0.6, 0.3, 0.06, 0.03);
  } },
  // Observatory
  { half: 0.52, draw: (ctx, kit, own) => {
    const trim = bright(kit, Math.floor(own[1] * 7));
    box(ctx, kit.hull, -0.4, -0.62, 0.8, 0.64, 0.02);
    box(ctx, kit.hullShade, 0.08, -0.62, 0.32, 0.64, 0.02);
    placed(ctx, 0.02, -0.72, 1, () => {
      box(ctx, kit.metalDark, 0, -0.1, 0.72, 0.2, 0.04);
      box(ctx, trim, 0.58, -0.13, 0.13, 0.26, 0.03);
    }, -0.75);
    shape(ctx, kit.hull, () => ctx.arc(0, -0.62, 0.47, Math.PI, TAU));
    shape(ctx, kit.hullShade, () => { ctx.arc(0, -0.62, 0.47, Math.PI * 1.62, TAU); ctx.quadraticCurveTo(0.26, -0.86, 0.16, -1.06); });
    shape(ctx, kit.night, () => { ctx.moveTo(0.02, -1.09); ctx.quadraticCurveTo(0.2, -1.06, 0.3, -0.95); ctx.lineTo(0.17, -0.7); ctx.lineTo(0.03, -0.72); });
    placed(ctx, 0.08, -0.78, 1, () => box(ctx, kit.metal, 0, -0.06, 0.52, 0.12, 0.03), -0.85);
    box(ctx, trim, -0.5, -0.65, 1, 0.075, 0.03);
    box(ctx, kit.night, -0.1, -0.3, 0.2, 0.32, [0.1, 0.1, 0, 0]);
    for (const x of [-0.27, 0.27]) disc(ctx, kit.lamp, x, -0.4, 0.065);
  } },
  // Listening dish
  { half: 0.62, draw: (ctx, kit, own) => {
    const trim = bright(kit, Math.floor(own[1] * 7));
    line(ctx, kit.metal, 0.045, () => {
      for (const x of [-0.32, 0.32]) { ctx.moveTo(0, -0.75); ctx.lineTo(x, 0); }
      ctx.moveTo(-0.2, -0.28);
      ctx.lineTo(0.2, -0.28);
      ctx.lineTo(-0.1, -0.52);
    });
    line(ctx, kit.metalDark, 0.07, () => { ctx.moveTo(0, -0.02); ctx.lineTo(0, -0.8); });
    placed(ctx, 0, -0.95, 1, () => {
      shape(ctx, kit.hullShade, () => { ctx.moveTo(-0.62, 0); ctx.bezierCurveTo(-0.5, 0.36, 0.5, 0.36, 0.62, 0); });
      disc(ctx, kit.hull, 0, 0, 0.62, 0.17);
      disc(ctx, kit.metalDark, 0.05, 0.02, 0.5, 0.115);
      disc(ctx, kit.metal, -0.03, 0.025, 0.4, 0.085);
      line(ctx, kit.pale, 0.025, () => { for (const x of [-0.42, 0.42]) { ctx.moveTo(x, 0); ctx.lineTo(0, -0.42); } ctx.moveTo(0, 0.1); ctx.lineTo(0, -0.42); });
      disc(ctx, trim, 0, -0.44, 0.065);
    }, -0.5);
  } },
  // Rocket ready to fly
  { half: 0.5, draw: (ctx, kit, own) => {
    const trim = bright(kit, Math.floor(own[1] * 7));
    for (const side of [-1, 1]) {
      line(ctx, kit.metalDark, 0.05, () => { ctx.moveTo(side * 0.16, -0.42); ctx.lineTo(side * 0.42, 0); ctx.moveTo(side * 0.16, -0.22); ctx.lineTo(side * 0.34, -0.13); });
      disc(ctx, kit.metalDark, side * 0.42, 0, 0.09, 0.03);
    }
    poly(ctx, kit.metalDark, [[-0.12, -0.3], [0.12, -0.3], [0.18, -0.12], [-0.18, -0.12]]);
    const body = () => { ctx.moveTo(0, -1.85); ctx.bezierCurveTo(0.32, -1.45, 0.34, -0.8, 0.22, -0.28); ctx.lineTo(-0.22, -0.28); ctx.bezierCurveTo(-0.34, -0.8, -0.32, -1.45, 0, -1.85); };
    for (const side of [-1, 1]) shape(ctx, side < 0 ? trim : lerpColor(trim, kit.dark, 0.3), () => { ctx.moveTo(side * 0.24, -0.78); ctx.quadraticCurveTo(side * 0.5, -0.6, side * 0.46, -0.22); ctx.lineTo(side * 0.2, -0.36); });
    shape(ctx, kit.hull, body);
    ctx.save();
    ctx.beginPath();
    body();
    ctx.clip();
    box(ctx, kit.hullShade, 0.07, -2, 0.4, 2);
    box(ctx, trim, -0.5, -2, 1, 0.52);
    box(ctx, lerpColor(trim, kit.dark, 0.3), 0.07, -2, 0.4, 0.52);
    box(ctx, trim, -0.5, -0.52, 1, 0.08);
    ctx.restore();
    disc(ctx, kit.metalDark, 0, -1.12, 0.145);
    disc(ctx, kit.lamp, 0, -1.12, 0.105);
    disc(ctx, kit.metalDark, 0, -0.75, 0.095);
    disc(ctx, kit.lamp, 0, -0.75, 0.065);
  } },
  // Sun panels
  { half: 0.95, draw: (ctx, kit) => {
    for (const x of [-0.52, 0.44]) {
      line(ctx, kit.metalDark, 0.05, () => { ctx.moveTo(x, 0); ctx.lineTo(x, -0.42); ctx.moveTo(x - 0.16, 0.01); ctx.lineTo(x + 0.16, 0.01); });
      const corner = (u: number, v: number): Dot => [x - 0.36 + u * 0.72 + v * 0.16, -0.2 - v * 0.5];
      poly(ctx, kit.pale, [corner(-0.05, -0.07), corner(1.05, -0.07), corner(1.05, 1.07), corner(-0.05, 1.07)]);
      for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) {
        const [a, b] = [i / 4 + 0.025, j / 3 + 0.03];
        poly(ctx, (i + j) % 3 === 0 ? kit.water : kit.night, [corner(a, b), corner(a + 0.2, b), corner(a + 0.2, b + 0.27), corner(a, b + 0.27)]);
      }
    }
  } },
  // Watch tower
  { half: 0.5, draw: (ctx, kit, own) => {
    const trim = bright(kit, Math.floor(own[1] * 7));
    poly(ctx, kit.hull, [[-0.13, -1.1], [0.13, -1.1], [0.2, 0], [-0.2, 0]]);
    poly(ctx, kit.hullShade, [[0.02, -1.1], [0.13, -1.1], [0.2, 0], [0.03, 0]]);
    for (const y of [-0.3, -0.62]) box(ctx, trim, -0.18 + y * -0.05, y - 0.04, 0.36 + y * 0.1, 0.08);
    poly(ctx, kit.metalDark, [[-0.36, -1.42], [0.36, -1.42], [0.24, -1.06], [-0.24, -1.06]]);
    poly(ctx, kit.lamp, [[-0.32, -1.4], [0.32, -1.4], [0.25, -1.16], [-0.25, -1.16]]);
    line(ctx, kit.metalDark, 0.03, () => { for (const x of [-0.11, 0.11]) { ctx.moveTo(x * 1.2, -1.42); ctx.lineTo(x, -1.14); } });
    box(ctx, kit.hull, -0.44, -1.52, 0.88, 0.12, 0.05);
    line(ctx, kit.metal, 0.03, () => { ctx.moveTo(0, -1.5); ctx.lineTo(0, -1.98); ctx.moveTo(-0.13, -1.74); ctx.lineTo(0.13, -1.74); ctx.moveTo(-0.08, -1.86); ctx.lineTo(0.08, -1.86); });
    disc(ctx, trim, 0, -2, 0.055);
  } },
  // Round tanks
  { half: 0.75, draw: (ctx, kit, own) => {
    const tone = Math.floor(own[1] * 7);
    for (const [i, [x, r]] of [[-0.4, 0.3], [0.32, 0.36]].entries()) {
      line(ctx, kit.metalDark, 0.045, () => { for (const side of [-0.7, 0, 0.7]) { ctx.moveTo(x + side * r, -r - 0.05); ctx.lineTo(x + side * r * 1.1, 0); } });
      disc(ctx, kit.hull, x, -r - 0.12, r);
      shape(ctx, kit.hullShade, () => { ctx.arc(x, -r - 0.12, r, -Math.PI * 0.35, Math.PI * 0.75); ctx.quadraticCurveTo(x + r * 0.55, -r * 0.8, x + r * 0.454, -r - 0.12 - r * 0.89); });
      line(ctx, bright(kit, tone + i), 0.07, () => ctx.ellipse(x, -r - 0.12, r * 0.98, r * 0.2, 0, 0.05, Math.PI - 0.05), 'butt');
      disc(ctx, withAlpha(kit.pale, 0.9), x - r * 0.4, -r * 1.45 - 0.12, r * 0.13);
    }
    line(ctx, kit.metal, 0.05, () => { ctx.moveTo(-0.4, -0.72); ctx.quadraticCurveTo(-0.36, -0.95, -0.1, -0.92); ctx.lineTo(0.3, -0.92); });
  } },
];

/** Vehicles, 1.6 wide, driving to the right. */
const VEHICLES: Thing[] = [
  // Cabin on six wheels
  (ctx, kit, own) => {
    const trim = bright(kit, Math.floor(own[3] * 7));
    line(ctx, kit.metal, 0.03, () => { ctx.moveTo(-0.5, -0.7); ctx.lineTo(-0.58, -1.08); });
    disc(ctx, trim, -0.58, -1.1, 0.045);
    shape(ctx, kit.hull, () => { ctx.moveTo(-0.68, -0.24); ctx.lineTo(-0.68, -0.62); ctx.quadraticCurveTo(-0.67, -0.74, -0.52, -0.74); ctx.lineTo(0.26, -0.74); ctx.quadraticCurveTo(0.6, -0.7, 0.7, -0.3); ctx.lineTo(0.68, -0.24); });
    box(ctx, kit.hullShade, -0.68, -0.36, 1.36, 0.14);
    box(ctx, trim, -0.68, -0.44, 1.3, 0.075);
    shape(ctx, kit.night, () => { ctx.moveTo(0.1, -0.67); ctx.lineTo(0.25, -0.67); ctx.quadraticCurveTo(0.46, -0.63, 0.54, -0.47); ctx.lineTo(0.1, -0.47); });
    shape(ctx, kit.lamp, () => { ctx.moveTo(0.12, -0.64); ctx.lineTo(0.22, -0.64); ctx.lineTo(0.16, -0.5); ctx.lineTo(0.12, -0.5); });
    for (const x of [-0.5, -0.2]) box(ctx, kit.lamp, x, -0.65, 0.2, 0.15, 0.04);
    disc(ctx, kit.lamp, 0.68, -0.32, 0.05);
    for (const x of [-0.5, 0.02, 0.52]) wheel(ctx, kit, x, -0.17, 0.18);
  },
  // Open buggy with a driver
  (ctx, kit, own) => {
    const trim = bright(kit, Math.floor(own[3] * 7));
    line(ctx, kit.metal, 0.03, () => { ctx.moveTo(-0.55, -0.32); ctx.lineTo(-0.6, -0.92); });
    shape(ctx, trim, () => { ctx.moveTo(-0.6, -0.95); ctx.quadraticCurveTo(-0.75, -1.02, -0.92, -0.93); ctx.lineTo(-0.92, -0.72); ctx.quadraticCurveTo(-0.75, -0.8, -0.59, -0.72); });
    line(ctx, kit.metal, 0.06, () => { ctx.moveTo(-0.62, -0.3); ctx.lineTo(0.66, -0.3); });
    box(ctx, trim, -0.3, -0.4, 0.34, 0.08, 0.03);
    box(ctx, trim, -0.33, -0.7, 0.08, 0.36, 0.03);
    placed(ctx, -0.12, -0.18, 0.8, () => drawAstronaut(ctx, kit, 'sit', trim));
    line(ctx, kit.metalDark, 0.04, () => { ctx.moveTo(0.34, -0.3); ctx.lineTo(0.18, -0.56); });
    box(ctx, kit.metalDark, 0.36, -0.42, 0.34, 0.14, 0.05);
    disc(ctx, kit.lamp, 0.7, -0.36, 0.05);
    for (const x of [-0.5, 0.5]) wheel(ctx, kit, x, -0.18, 0.2);
  },
  // Digger with a scoop
  (ctx, kit, own) => {
    const trim = bright(kit, Math.floor(own[3] * 7));
    line(ctx, trim, 0.085, () => { ctx.moveTo(0.05, -0.55); ctx.lineTo(0.5, -0.88); ctx.lineTo(0.76, -0.4); });
    shape(ctx, kit.metalDark, () => { ctx.moveTo(0.62, -0.42); ctx.lineTo(0.92, -0.4); ctx.quadraticCurveTo(0.92, -0.14, 0.62, -0.18); });
    box(ctx, trim, -0.62, -0.66, 0.62, 0.36, 0.05);
    box(ctx, lerpColor(trim, kit.dark, 0.3), -0.62, -0.4, 0.62, 0.1);
    box(ctx, kit.hull, -0.24, -0.92, 0.4, 0.6, 0.06);
    box(ctx, kit.lamp, -0.18, -0.86, 0.28, 0.24, 0.03);
    box(ctx, kit.metalDark, -0.7, -0.28, 1.0, 0.28, 0.14);
    for (const x of [-0.56, -0.32, -0.08, 0.16]) disc(ctx, kit.metal, x, -0.14, 0.085);
  },
];

function wheel(ctx: Ctx, kit: Kit, x: number, y: number, r: number) {
  disc(ctx, kit.dark, x, y, r);
  disc(ctx, kit.metal, x, y, r * 0.62);
  line(ctx, kit.dark, r * 0.12, () => { for (let i = 0; i < 3; i++) { const a = (i / 3) * Math.PI + x; ctx.moveTo(x - Math.cos(a) * r * 0.6, y - Math.sin(a) * r * 0.6); ctx.lineTo(x + Math.cos(a) * r * 0.6, y + Math.sin(a) * r * 0.6); } });
  disc(ctx, kit.pale, x, y, r * 0.18);
}

/** Small scenes of people, two units wide. */
const SCENES: Thing[] = [
  // Flag
  (ctx, kit, own) => {
    const trim = bright(kit, Math.floor(own[4] * 7));
    line(ctx, kit.metal, 0.035, () => { ctx.moveTo(0.02, 0); ctx.lineTo(0.02, -1.25); });
    const flag = (color: string, top: number, low: number) => shape(ctx, color, () => {
      ctx.moveTo(0.03, top);
      ctx.bezierCurveTo(0.25, top - 0.08, 0.4, top + 0.08, 0.66, top);
      ctx.lineTo(0.66, low);
      ctx.bezierCurveTo(0.4, low + 0.08, 0.25, low - 0.08, 0.03, low);
    });
    flag(trim, -1.23, -0.8);
    flag(kit.pale, -1.09, -0.94);
    disc(ctx, bright(kit, Math.floor(own[4] * 7) + 2), 0.34, -1.02, 0.11);
    placed(ctx, -0.28, 0, 1, () => drawAstronaut(ctx, kit, 'plant', trim));
  },
  // Ball game in low gravity
  (ctx, kit, own) => {
    const tone = Math.floor(own[4] * 7);
    placed(ctx, -0.72, 0, 1, () => drawAstronaut(ctx, kit, 'throw', bright(kit, tone)));
    placed(ctx, 0.74, 0, 1, () => drawAstronaut(ctx, kit, 'catch', bright(kit, tone + 2)), 0, -1);
    for (let i = 1; i < 7; i++) {
      const t = i / 8;
      disc(ctx, withAlpha(kit.pale, 0.7), mix(-0.34, 0.32, t), -0.9 - Math.sin(t * Math.PI) * 0.42, 0.018);
    }
    disc(ctx, bright(kit, tone + 1), 0.2, -1.14, 0.12);
    shape(ctx, kit.pale, () => ctx.ellipse(0.2, -1.14, 0.045, 0.12, 0.5, 0, TAU));
  },
  // Hop with a trail
  (ctx, kit, own) => {
    for (let i = 0; i < 7; i++) {
      const t = i / 9;
      disc(ctx, withAlpha(kit.pale, 0.75), mix(-1.0, 0.7, t), -Math.sin(t * Math.PI) * 0.75 + 0.02, 0.022);
    }
    placed(ctx, 0.25, -0.48, 1, () => drawAstronaut(ctx, kit, 'hop', bright(kit, Math.floor(own[4] * 7))));
  },
  // Walk with the dog
  (ctx, kit, own) => {
    const trim = bright(kit, Math.floor(own[4] * 7));
    line(ctx, trim, 0.02, () => { ctx.moveTo(-0.05, -0.46); ctx.quadraticCurveTo(0.24, -0.2, 0.46, -0.36); });
    placed(ctx, -0.35, 0, 1, () => drawAstronaut(ctx, kit, 'walk', trim));
    placed(ctx, 0.5, 0.02, 1, () => drawMoonDog(ctx, kit, trim));
  },
  // Rock samples
  (ctx, kit, own) => {
    const tone = Math.floor(own[4] * 7);
    drawAstronaut(ctx, kit, 'carry', bright(kit, tone));
    poly(ctx, bright(kit, tone + 1), [[0.24, -0.4], [0.3, -0.56], [0.44, -0.58], [0.52, -0.44], [0.44, -0.33], [0.28, -0.33]]);
    poly(ctx, kit.pale, [[0.3, -0.56], [0.44, -0.58], [0.38, -0.46]]);
    box(ctx, kit.metalDark, 0.62, -0.26, 0.4, 0.27, 0.03);
    box(ctx, kit.metal, 0.62, -0.26, 0.4, 0.06, 0.02);
    for (const [x, i] of [[0.7, 2], [0.82, 3], [0.94, 4]]) disc(ctx, bright(kit, tone + i), x, -0.28, 0.06);
  },
  // Hello
  (ctx, kit, own) => {
    const tone = Math.floor(own[4] * 7);
    placed(ctx, -0.26, 0, 1, () => drawAstronaut(ctx, kit, 'wave', bright(kit, tone)), 0, -1);
    placed(ctx, 0.28, 0.03, 0.82, () => drawAstronaut(ctx, kit, 'wave', bright(kit, tone + 3)));
  },
];

// scheme-mode: semantic — the darkest colour is space, the palest the sunlit hulls, everything else trims and gardens
export const moonBaseDomes: PatternGenerator = {
  name: 'moon-base-domes',
  displayName: 'Moon Base Domes',
  description:
    'A small town on the moon: glowing glass domes with gardens, beds and a pool inside, tunnels, rovers, rockets, dishes and astronauts who hop, plant flags and play ball under a huge planet. Space, lunar colony, retro future.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const domeSize = getParam(options, paramDefs, 'domeSize');
    const buildings = getParam(options, paramDefs, 'buildings');
    const astronauts = getParam(options, paramDefs, 'astronauts');
    // Softened, so that the finest setting still shows people and not specks.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.7;
    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const unit = short / granularity;
    const whole = forkRand(rand);
    const place = forkPlaces(rand);
    const scene = rolls(whole, 16);

    // ── Colours ──
    const light = (color: string) => contrastRatio(color, '#000000');
    const byLight = [bg, ...fgColors].sort((p, q) => light(q) - light(p));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = byLight.filter((color) => color !== pale && color !== ink);
    const colors = found.length > 0 ? found : [0.3, 0.5, 0.7].map((t) => lerpColor(ink, pale, t));
    const cool = nearestHue(colors, 220);
    const space = ink;
    const dust = found.length > 0 ? lerpColor(lerpColor(pale, ink, 0.33), cool, 0.24) : lerpColor(pale, ink, 0.56);
    const lit = lerpColor(dust, pale, 0.55);
    const shade = lerpColor(ink, dust, 0.12);
    const lamp = lerpColor(nearestHue(colors, 44), pale, 0.18);
    const warmth = hasWarmth(colors);
    const strong = colors.filter((color) => contrastRatio(color, pale) >= 1.4);
    const leaf = nearestHue(colors, 135);
    const kitAt = (far: number, px: number): Kit => {
      const haze = (color: string) => lerpColor(color, dust, far * 0.3);
      return {
        hull: haze(pale),
        hullShade: haze(lerpColor(pale, ink, 0.32)),
        metal: haze(lerpColor(pale, ink, 0.52)),
        metalDark: haze(lerpColor(ink, pale, 0.22)),
        dark: haze(lerpColor(ink, pale, 0.06)),
        pale: haze(pale),
        lamp: haze(lamp),
        glow: haze(lerpColor(lamp, pale, 0.72)),
        night: haze(lerpColor(ink, cool, 0.18)),
        leaf: haze(lerpColor(leaf, pale, 0.12)),
        leafDark: haze(lerpColor(leaf, ink, 0.32)),
        water: haze(lerpColor(nearestHue(colors, 200), pale, 0.25)),
        wood: haze(warmth ? lerpColor(nearestHue(colors, 24), ink, 0.35) : lerpColor(ink, pale, 0.4)),
        skin: warmth ? '#c98d63' : lerpColor(pale, ink, 0.2),
        brights: (strong.length > 0 ? strong : [lerpColor(pale, ink, 0.5)]).map(haze),
        px,
      };
    };

    // ── Sky ──
    const horizon = height * mix(0.35, 0.41, scene[0]);
    ctx.fillStyle = space;
    ctx.fillRect(0, 0, width, horizon + 2);
    const planetR = short * mix(0.28, 0.36, scene[1]);
    const planetX = width * (scene[2] < 0.5 ? mix(0.16, 0.36, scene[3]) : mix(0.64, 0.84, scene[3]));
    const planetY = horizon * mix(0.42, 0.62, scene[4]);
    const stars = tossLayout(whole, {
      width,
      height,
      granularity: granularity ** 0.5,
      gap: 0.03,
      tiers: [{ radius: 0.011, jitter: 0.5, fill: 0.12 }, { radius: 0.0032, jitter: 0.5, fill: 0.1 }],
      accept: (x, y) => y < horizon && Math.hypot(x - planetX, y - planetY) > planetR * 1.1,
    });
    shape(ctx, lerpColor(space, pale, 0.85), () => {
      for (const { x, y, r, tier } of stars) {
        ctx.moveTo(x + r, y);
        if (tier === 1) ctx.arc(x, y, Math.max(0.7, r), 0, TAU);
        else for (let i = 1; i <= 8; i++) ctx.lineTo(x + Math.cos((i / 8) * TAU) * (i % 2 ? r * 0.3 : r), y + Math.sin((i / 8) * TAU) * (i % 2 ? r * 0.3 : r));
      }
    });
    drawPlanet(ctx, { x: planetX, y: planetY, r: planetR, kind: Math.floor(scene[5] * 3), own: scene.slice(6), colors, pale, ink, space, leaf, cool });

    // ── Ground: far ridge, plain, craters ──
    const ridge = short * 0.075;
    for (let i = Math.floor(-width / ridge / 4) - 1; i * ridge * 2 < width + ridge * 3; i++) {
      const [a, b, c] = rolls(place(0, i), 3);
      const [x, tall, half] = [(i + a) * ridge * 2, ridge * mix(0.4, 1.3, b), ridge * mix(1.6, 2.6, c)];
      poly(ctx, lerpColor(dust, ink, 0.62), [[x - half, horizon + 2], [x, horizon - tall], [x + half * 0.4, horizon - tall * 0.62], [x + half, horizon + 2]]);
      poly(ctx, lerpColor(lit, ink, 0.12), [[x - half, horizon + 2], [x, horizon - tall], [x - half * 0.08, horizon - tall * 0.5], [x + half * 0.12, horizon - tall * 0.24], [x - half * 0.1, horizon + 2]]);
    }
    ctx.fillStyle = dust;
    ctx.fillRect(0, horizon, width, height - horizon);
    ctx.fillStyle = lit;
    ctx.fillRect(0, horizon, width, Math.max(1, short * 0.004));
    const front = height * 0.93;
    const nearOf = (y: number) => clamp01((y - horizon) / (front - horizon));
    const sizeAt = (y: number) => mix(0.3, 1, nearOf(y));

    // Low swells of dust, lit from the left
    for (let i = 0; i < 5; i++) {
      const own = rolls(place(1, i), 4);
      const y = mix(horizon, height, (i + own[0]) / 5);
      const s = sizeAt(y) * short;
      const x = width * own[1];
      const [w, h] = [s * mix(0.5, 0.9, own[2]), s * 0.05];
      disc(ctx, lerpColor(dust, lit, 0.4), x, y, w, h);
      disc(ctx, dust, x + w * 0.12, y + h * 0.42, w * 1.04, h);
    }
    const crater = (x: number, y: number, r: number) => {
      disc(ctx, lit, x - r * 0.03, y, r * 1.16, r * 0.4);
      disc(ctx, lerpColor(dust, ink, 0.28), x + r * 0.09, y + r * 0.035, r * 1.1, r * 0.37);
      disc(ctx, lerpColor(dust, lit, 0.35), x, y, r, r * 0.31);
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(x, y, r, r * 0.31, 0, 0, TAU);
      ctx.clip();
      disc(ctx, shade, x - r * 0.42, y - r * 0.06, r, r * 0.36);
      ctx.restore();
    };

    // ── Rows from the front to the horizon ──
    const rows: { y: number; index: number }[] = [];
    for (let y = front, index = 0; y > horizon + unit * 0.045; index++) {
      rows.push({ y, index });
      y -= (0.1 + 0.2 * nearOf(y)) * unit;
    }
    rows.reverse();
    // Craters first, so nothing stands under a rim
    for (const { y, index } of rows) {
      const s = sizeAt(y) * unit;
      const pitch = s * 0.42;
      const reach = Math.ceil(width / 2 / pitch) + 1;
      for (let i = -reach; i <= reach; i++) {
        const [a, b, c, d] = rolls(place(2, index, i), 4);
        const r = s * (d < 0.25 ? mix(0.07, 0.12, c) : mix(0.014, 0.04, c));
        if (r > 1) crater(width / 2 + (i + a) * pitch, y - s * mix(-0.1, 0.13, b), r);
      }
    }

    const slotShift = Math.floor(scene[14] * 60);
    const insideShift = Math.floor(scene[15] * INSIDES.length);
    for (const { y, index } of rows) {
      const s = sizeAt(y) * unit;
      const far = 1 - nearOf(y);
      const pitch = 0.39 * s;
      const reach = Math.ceil(width / 2 / pitch) + 2;
      const [slide] = rolls(place(3, index), 1);
      const kit = kitAt(far, 1);
      const items: { x: number; y: number; scale: number; draw: Thing; own: readonly number[]; solid?: Thing }[] = [];
      const tunnels: { from: number; to: number; tone: number }[] = [];
      for (let i = -reach; i <= reach; i++) {
        const own = rolls(place(4, index, i), 14);
        const number = i + index * 2 + slotShift;
        const x = width / 2 + (i + slide - 0.5 + (own[5] - 0.5) * 0.12) * pitch;
        const kind = modulo(number, 3);
        if (kind === 0) {
          // A dome in every third place, large and small in turn
          const group = Math.floor(number / 3);
          const r = s * domeSize * (modulo(group, 2) === 0 ? 0.225 : 0.155) * mix(0.95, 1.06, own[6]);
          const inside = INSIDES[modulo(group * 3 + index * 2 + insideShift, INSIDES.length)];
          items.push({
            x, y, scale: r, own,
            draw: (c, k, o) => drawDome(c, k, o, inside, false),
            solid: (c, k, o) => drawDome(c, k, o, inside, true),
          });
          if (own[7] < 0.35 + buildings * 0.6) tunnels.push({ from: x, to: x + pitch * mix(0.86, 1.0, own[5]), tone: own[8] });
        } else if (kind === 1) {
          const group = Math.floor(number / 3);
          const building = BUILDINGS[modulo(group * 5 + index * 3 + slotShift, BUILDINGS.length)];
          if (own[9] < buildings) items.push({ x, y: y - s * 0.012, scale: s * mix(0.125, 0.14, own[6]) * (building.half < 0.6 ? 1.15 : 0.95), own, draw: building.draw });
          else items.push({ x, y: y + s * 0.02, scale: s * 0.135, own, draw: pick(VEHICLES, own[10]) });
          if (own[11] < astronauts * 0.75) items.push({ x: x + pitch * 0.36 * (own[12] < 0.5 ? -1 : 1), y: y + s * 0.055, scale: s * 0.115, own, draw: SCENES[own[13] < 0.5 ? 0 : 4] });
        } else {
          const group = Math.floor(number / 3);
          const turn = modulo(group + index, 5);
          if (turn < 2 && own[9] < 0.4 + buildings * 0.6) items.push({ x, y, scale: s * 0.14, own, draw: VEHICLES[modulo(group * 2 + index, VEHICLES.length)] });
          else if (own[11] < 0.25 + astronauts * 0.8) items.push({ x, y: y + s * mix(-0.02, 0.04, own[8]), scale: s * 0.13, own, draw: SCENES[modulo(group * 2 + index, SCENES.length)] });
          if (own[12] < astronauts * 0.55) items.push({ x: x + pitch * 0.45, y: y + s * 0.075, scale: s * 0.115, own, draw: SCENES[own[13] < 0.4 ? 2 : own[13] < 0.7 ? 3 : 5] });
        }
      }
      items.sort((p, q) => p.y - q.y);

      const tube = (from: number, to: number, tone: string | null) => {
        const [w, h] = [to - from, s * 0.055];
        if (tone === null) return box(ctx, shade, from, y - s * 0.02, w + h * 1.2, h * 0.7);
        box(ctx, kit.hull, from, y - h - s * 0.012, w, h, h * 0.4);
        box(ctx, kit.hullShade, from, y - h * 0.5 - s * 0.012, w, h * 0.5);
        const ribs = Math.max(2, Math.round(w / (s * 0.05)));
        for (let k = 1; k < ribs; k++) {
          const rx = from + (w * k) / ribs;
          box(ctx, tone, rx - s * 0.005, y - h * 1.12 - s * 0.012, s * 0.01, h * 1.18, s * 0.003);
          if (k % 2 && s > 160) disc(ctx, kit.lamp, rx + w / ribs / 2, y - h * 0.58 - s * 0.012, h * 0.16);
        }
      };
      for (const { from, to } of tunnels) tube(from, to, null);
      for (const item of items) {
        ctx.save();
        ctx.translate(item.x, item.y);
        // Sun low on the left: every height falls to the right and a little forward
        ctx.transform(1, 0, -1.25, -0.24, 0, 0);
        ctx.scale(item.scale, item.scale);
        (item.solid ?? item.draw)(ctx, flatKit(shade, 1 / item.scale), item.own);
        ctx.restore();
      }
      for (const { from, to, tone } of tunnels) tube(from, to, pick(kit.brights, tone));
      for (const item of items) placed(ctx, item.x, item.y, item.scale, () => item.draw(ctx, { ...kit, px: 1 / item.scale }, item.own));
    }
    ctx.restore();
  },
};

interface PlanetLook {
  x: number;
  y: number;
  r: number;
  kind: number;
  own: readonly number[];
  colors: readonly string[];
  pale: string;
  ink: string;
  space: string;
  leaf: string;
  cool: string;
}

/** The big planet: with land and clouds, with bands, or with a ring. */
function drawPlanet(ctx: Ctx, { x, y, r, kind, own, colors, pale, ink, space, leaf, cool }: PlanetLook) {
  const main = kind === 0 ? cool : pick(colors, own[0]);
  const second = kind === 0 ? leaf : contrastingColor(main, [pick(colors, own[1]), ...colors, pale], 1.25);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(mix(-0.45, 0.45, own[2]));
  const ring = (from: number, to: number) => {
    for (const [size, width, color] of [[1.62, 0.13, lerpColor(second, pale, 0.3)], [1.42, 0.1, second], [1.8, 0.04, lerpColor(second, ink, 0.3)]] as const) {
      line(ctx, color, width * r, () => ctx.ellipse(0, 0, size * r, size * r * 0.28, 0, from, to), 'butt');
    }
  };
  disc(ctx, lerpColor(space, main, 0.22), 0, 0, r * 1.07);
  if (kind === 2) ring(Math.PI, TAU);
  disc(ctx, main, 0, 0, r);
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, TAU);
  ctx.clip();
  if (kind === 0) {
    const land = (cx: number, cy: number, s: number, turn: number) => placed(ctx, cx * r, cy * r, s * r, () => shape(ctx, second, () => {
      ctx.moveTo(-0.5, -0.1);
      ctx.bezierCurveTo(-0.5, -0.5, 0, -0.6, 0.2, -0.42);
      ctx.bezierCurveTo(0.6, -0.4, 0.62, -0.1, 0.4, 0.02);
      ctx.bezierCurveTo(0.2, 0.1, 0.34, 0.3, 0.14, 0.52);
      ctx.bezierCurveTo(0, 0.7, -0.12, 0.4, -0.12, 0.22);
      ctx.bezierCurveTo(-0.14, 0.05, -0.44, 0.16, -0.5, -0.1);
    }), turn);
    land(-0.35, -0.2, 0.85, own[3] * 2);
    land(0.5, 0.35, 0.7, own[4] * 4);
    land(0.1, -0.85, 0.5, own[5] * 5);
    land(-0.5, 0.75, 0.45, own[6] * 5);
    shape(ctx, withAlpha(pale, 0.85), () => {
      for (const [cx, cy, w] of [[-0.8, -0.42, 0.7], [-0.62, -0.32, 0.42], [-0.05, -0.08, 0.85], [0.2, 0.03, 0.5], [-0.62, 0.3, 0.62], [-0.3, 0.39, 0.5], [0.12, 0.62, 0.6], [-0.1, -0.7, 0.62], [0.2, -0.61, 0.4]]) {
        ctx.moveTo(cx * r, cy * r);
        ctx.bezierCurveTo((cx + w * 0.3) * r, (cy - 0.13) * r, (cx + w * 0.7) * r, (cy - 0.07) * r, (cx + w) * r, (cy + 0.02) * r);
        ctx.bezierCurveTo((cx + w * 0.7) * r, (cy + 0.01) * r, (cx + w * 0.35) * r, (cy + 0.02) * r, cx * r, cy * r);
      }
    });
  } else {
    const tones = [second, lerpColor(main, pale, 0.4), lerpColor(main, ink, 0.3), lerpColor(second, pale, 0.35)];
    for (let i = 0; i < 7; i++) {
      const top = -1 + i * 0.3 + own[3 + (i % 5)] * 0.08;
      const thick = 0.07 + own[4 + (i % 4)] * 0.12;
      shape(ctx, tones[i % 4], () => {
        ctx.moveTo(-r, top * r);
        ctx.bezierCurveTo(-r * 0.4, (top + 0.13) * r, r * 0.3, (top + 0.05) * r, r, (top + 0.02) * r);
        ctx.lineTo(r, (top + thick) * r);
        ctx.bezierCurveTo(r * 0.3, (top + thick + 0.12) * r, -r * 0.4, (top + thick + 0.1) * r, -r, (top + thick) * r);
      });
    }
    disc(ctx, lerpColor(second, pale, 0.5), 0.3 * r, 0.34 * r, 0.2 * r, 0.1 * r);
    disc(ctx, second, 0.3 * r, 0.34 * r, 0.12 * r, 0.055 * r);
  }
  ctx.restore();
  if (kind === 2) ring(0, Math.PI);
  ctx.restore();
  // Night side, in the same light as the ground
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, r * 1.004, 0, TAU);
  ctx.clip();
  shape(ctx, withAlpha(space, 0.62), () => {
    ctx.arc(x, y, r * 1.02, -Math.PI * 0.42, Math.PI * 0.55);
    ctx.quadraticCurveTo(x + r * 0.72, y + r * 0.3, x + r * 0.24, y - r);
  });
  ctx.restore();
}
