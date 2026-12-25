import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, pictureTest, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'planeSize', label: 'Plane Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'traffic', label: 'Traffic', min: 0.4, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'markings', label: 'Markings', min: 0.4, max: 1, step: 0.05, defaultValue: 0.8 },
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

interface Kit {
  ink: string;
  pale: string;
  hull: string;
  hullShade: string;
  wing: string;
  wingEdge: string;
  metal: string;
  metalDark: string;
  glass: string;
  gold: string;
  red: string;
  skin: string;
  wood: string;
  brights: readonly string[];
}

const bright = (kit: Kit, index: number) => kit.brights[modulo(Math.floor(index), kit.brights.length)];
/** Every colour alike: the same drawing becomes its own shadow. */
const flatKit = (color: string): Kit => ({
  ink: color, pale: color, hull: color, hullShade: color, wing: color, wingEdge: color, metal: color, metalDark: color,
  glass: color, gold: color, red: color, skin: color, wood: color, brights: [color],
});

// ── Planes from above. Nose at +1, tail at -1. ──────────────────────────────

interface Livery {
  /** Colour of tail and engines */
  tail: string;
  /** Second colour */
  mark: string;
  hull: string;
  design: number;
}

type Plane = (ctx: Ctx, kit: Kit, paint: Livery) => void;

/** The same polygon on both sides of the hull. */
function pair(ctx: Ctx, color: string, points: readonly Dot[], round = 0.02) {
  for (const side of [-1, 1]) {
    const trace = () => { points.forEach(([x, y]) => ctx.lineTo(x, y * side)); ctx.closePath(); };
    shape(ctx, color, trace);
    line(ctx, color, round, trace);
  }
}

function pairLines(ctx: Ctx, color: string, width: number, pieces: readonly (readonly [Dot, Dot])[]) {
  line(ctx, color, width, () => { for (const side of [-1, 1]) for (const [[ax, ay], [bx, by]] of pieces) { ctx.moveTo(ax, ay * side); ctx.lineTo(bx, by * side); } }, 'butt');
}

function engines(ctx: Ctx, kit: Kit, color: string, spots: readonly Dot[], long: number, wide: number) {
  for (const side of [-1, 1]) for (const [x, y] of spots) {
    box(ctx, color, x - long, y * side - wide, long * 2, wide * 2, [wide * 0.6, wide, wide, wide * 0.6]);
    box(ctx, kit.metalDark, x + long * 0.78, y * side - wide * 0.86, long * 0.24, wide * 1.72, wide * 0.3);
    box(ctx, withAlpha(kit.ink, 0.2), x - long, y * side + wide * 0.2, long * 1.7, wide * 0.8, wide * 0.4);
  }
}

/** Body tube with cockpit glass, painted tail and a shaded far side. */
function hullOf(ctx: Ctx, kit: Kit, paint: Livery, half: number, nose = 1) {
  const trace = () => {
    ctx.moveTo(nose, 0);
    ctx.bezierCurveTo(nose - 0.02, -half * 0.72, nose - 0.14, -half, nose - 0.3, -half);
    ctx.lineTo(-0.52, -half);
    ctx.bezierCurveTo(-0.76, -half * 0.96, -0.9, -half * 0.5, -1.0, -half * 0.16);
    ctx.lineTo(-1.0, half * 0.16);
    ctx.bezierCurveTo(-0.9, half * 0.5, -0.76, half * 0.96, -0.52, half);
    ctx.lineTo(nose - 0.3, half);
    ctx.bezierCurveTo(nose - 0.14, half, nose - 0.02, half * 0.72, nose, 0);
  };
  shape(ctx, paint.hull, trace);
  ctx.save();
  ctx.beginPath();
  trace();
  ctx.clip();
  poly(ctx, paint.tail, [[-1.1, -0.3], [-0.62, -0.3], [-0.46, 0], [-0.62, 0.3], [-1.1, 0.3]]);
  if (paint.design === 0) for (const x of [-0.42, -0.34]) poly(ctx, paint.mark, [[x - 0.13, -0.3], [x - 0.09, -0.3], [x + 0.05, 0], [x - 0.09, 0.3], [x - 0.13, 0.3], [x + 0.01, 0]]);
  if (paint.design === 1) box(ctx, paint.mark, -0.5, -half * 0.26, 1.5, half * 0.52);
  if (paint.design === 2) for (let i = 0; i < 6; i++) disc(ctx, paint.mark, -0.42 + i * 0.12, 0, half * mix(0.62, 0.3, i / 5));
  if (paint.design === 3) for (let i = 0; i < 4; i++) box(ctx, paint.mark, -0.46 + i * 0.09, -0.3, 0.04, 0.6);
  box(ctx, withAlpha(kit.ink, 0.17), -1.1, half * 0.42, 2.2, half);
  box(ctx, withAlpha(kit.pale, 0.5), -0.5, -half * 0.62, nose + 0.12, half * 0.2, half * 0.1);
  ctx.restore();
  // Cockpit
  shape(ctx, kit.glass, () => {
    ctx.moveTo(nose - 0.1, -half * 0.62);
    ctx.quadraticCurveTo(nose - 0.05, 0, nose - 0.1, half * 0.62);
    ctx.lineTo(nose - 0.16, half * 0.72);
    ctx.quadraticCurveTo(nose - 0.12, 0, nose - 0.16, -half * 0.72);
  });
  // Fin, which is only a blade from above
  box(ctx, paint.mark, -0.98, -0.014, 0.4, 0.028, 0.014);
}

const PLANES: readonly { size: number; draw: Plane; bridge: boolean }[] = [
  // Jumbo with four engines and an upper deck
  { size: 1.2, bridge: true, draw: (ctx, kit, paint) => {
    engines(ctx, kit, paint.tail, [[0.18, 0.34], [-0.04, 0.62]], 0.1, 0.045);
    pair(ctx, kit.wing, [[0.32, 0.08], [-0.3, 0.92], [-0.42, 0.92], [-0.2, 0.08]]);
    pairLines(ctx, kit.wingEdge, 0.018, [[[-0.13, 0.12], [-0.36, 0.86]]]);
    pair(ctx, paint.tail, [[-0.33, 0.92], [-0.29, 0.84], [-0.4, 0.84], [-0.43, 0.92]]);
    pair(ctx, paint.tail, [[-0.74, 0.04], [-0.92, 0.34], [-1.0, 0.34], [-0.92, 0.04]]);
    hullOf(ctx, kit, paint, 0.105);
    shape(ctx, withAlpha(kit.ink, 0.12), () => ctx.ellipse(0.58, 0.014, 0.26, 0.062, 0, 0, TAU));
    shape(ctx, paint.hull, () => ctx.ellipse(0.58, 0, 0.25, 0.052, 0, 0, TAU));
  } },
  // Twin jet
  { size: 1, bridge: true, draw: (ctx, kit, paint) => {
    engines(ctx, kit, paint.tail, [[0.16, 0.34]], 0.11, 0.055);
    pair(ctx, kit.wing, [[0.24, 0.08], [-0.24, 0.9], [-0.35, 0.9], [-0.2, 0.08]]);
    pairLines(ctx, kit.wingEdge, 0.018, [[[-0.12, 0.13], [-0.31, 0.82]]]);
    pair(ctx, paint.tail, [[-0.27, 0.9], [-0.22, 0.8], [-0.33, 0.8], [-0.36, 0.9]]);
    pair(ctx, paint.tail, [[-0.72, 0.04], [-0.9, 0.36], [-0.98, 0.36], [-0.9, 0.04]]);
    hullOf(ctx, kit, paint, 0.1);
  } },
  // Freighter with its nose open
  { size: 1.12, bridge: false, draw: (ctx, kit, paint) => {
    engines(ctx, kit, paint.tail, [[0.22, 0.32], [0.12, 0.6]], 0.1, 0.045);
    pair(ctx, kit.wing, [[0.24, 0.08], [0.0, 0.94], [-0.14, 0.94], [-0.16, 0.08]]);
    pairLines(ctx, kit.wingEdge, 0.018, [[[-0.09, 0.14], [-0.09, 0.88]]]);
    pair(ctx, paint.tail, [[-0.74, 0.04], [-0.84, 0.4], [-0.96, 0.4], [-0.94, 0.04]]);
    hullOf(ctx, kit, paint, 0.125, 0.96);
    // The hold: the nose has swung up and the ramp is down
    poly(ctx, kit.ink, [[0.62, -0.128], [1.02, -0.17], [1.02, 0.17], [0.62, 0.128]]);
    poly(ctx, kit.metal, [[0.72, -0.1], [1.2, -0.1], [1.2, 0.1], [0.72, 0.1]]);
    line(ctx, kit.metalDark, 0.014, () => { for (let i = 0; i < 8; i++) { ctx.moveTo(0.76 + i * 0.058, -0.095); ctx.lineTo(0.76 + i * 0.058, 0.095); } });
    box(ctx, bright(kit, 2), 0.66, -0.07, 0.12, 0.14, 0.01);
    box(ctx, kit.wood, 0.86, -0.06, 0.1, 0.12, 0.01);
    line(ctx, withAlpha(kit.ink, 0.45), 0.012, () => { ctx.moveTo(0.91, -0.06); ctx.lineTo(0.91, 0.06); ctx.moveTo(0.86, 0); ctx.lineTo(0.96, 0); });
    shape(ctx, paint.tail, () => { ctx.moveTo(0.62, -0.125); ctx.bezierCurveTo(0.42, -0.16, 0.36, -0.1, 0.35, 0); ctx.bezierCurveTo(0.36, 0.1, 0.42, 0.16, 0.62, 0.125); });
    shape(ctx, kit.glass, () => ctx.ellipse(0.42, 0, 0.022, 0.06, 0, 0, TAU));
  } },
  // Turboprop with straight wings
  { size: 0.82, bridge: false, draw: (ctx, kit, paint) => {
    pair(ctx, kit.wing, [[0.2, 0.08], [0.12, 0.98], [0.0, 0.98], [-0.06, 0.08]]);
    pairLines(ctx, kit.wingEdge, 0.02, [[[0.0, 0.14], [0.035, 0.9]]]);
    pair(ctx, paint.tail, [[0.13, 0.98], [0.14, 0.86], [0.01, 0.86], [0.0, 0.98]]);
    for (const side of [-1, 1]) {
      box(ctx, paint.tail, -0.12, side * 0.36 - 0.055, 0.46, 0.11, 0.05);
      disc(ctx, withAlpha(kit.pale, 0.4), 0.37, side * 0.36, 0.028, 0.2);
      line(ctx, kit.ink, 0.024, () => { ctx.moveTo(0.37, side * 0.36 - 0.18); ctx.lineTo(0.37, side * 0.36 + 0.18); });
      disc(ctx, kit.gold, 0.38, side * 0.36, 0.034);
    }
    pair(ctx, paint.tail, [[-0.8, 0.03], [-0.86, 0.36], [-0.98, 0.36], [-0.98, 0.03]]);
    hullOf(ctx, kit, paint, 0.1);
  } },
  // Small jet with engines and wide fin at the back
  { size: 0.78, bridge: false, draw: (ctx, kit, paint) => {
    pair(ctx, kit.wing, [[0.1, 0.07], [-0.36, 0.78], [-0.46, 0.78], [-0.28, 0.07]]);
    pairLines(ctx, kit.wingEdge, 0.02, [[[-0.2, 0.12], [-0.42, 0.7]]]);
    engines(ctx, kit, paint.tail, [[-0.5, 0.175]], 0.13, 0.058);
    hullOf(ctx, kit, paint, 0.095);
    pair(ctx, paint.tail, [[-0.84, 0.0], [-1.0, 0.36], [-1.1, 0.36], [-1.06, 0.0]]);
  } },
  // Supersonic delta
  { size: 1.08, bridge: true, draw: (ctx, kit, paint) => {
    pair(ctx, kit.wing, [[0.5, 0.05], [0.12, 0.16], [-0.42, 0.52], [-0.66, 0.54], [-0.66, 0.05]]);
    pair(ctx, paint.tail, [[-0.36, 0.48], [-0.42, 0.52], [-0.66, 0.54], [-0.66, 0.4]]);
    pairLines(ctx, kit.wingEdge, 0.018, [[[-0.56, 0.1], [-0.56, 0.5]], [[0.3, 0.1], [-0.3, 0.4]]]);
    for (const side of [-1, 1]) for (const y of [0.17, 0.27]) box(ctx, kit.metalDark, -0.78, side * y - 0.035, 0.2, 0.07, 0.015);
    hullOf(ctx, kit, paint, 0.072);
  } },
  // Little propeller plane
  { size: 0.5, bridge: false, draw: (ctx, kit, paint) => {
    pair(ctx, paint.tail, [[0.42, 0.05], [0.38, 1.0], [0.1, 1.0], [0.06, 0.05]], 0.05);
    pair(ctx, paint.mark, [[0.39, 0.62], [0.385, 0.78], [0.095, 0.78], [0.09, 0.62]], 0);
    pair(ctx, paint.tail, [[-0.72, 0.03], [-0.76, 0.4], [-0.96, 0.4], [-0.96, 0.03]], 0.05);
    hullOf(ctx, kit, { ...paint, design: 1 }, 0.13, 0.86);
    disc(ctx, withAlpha(kit.pale, 0.4), 0.9, 0, 0.035, 0.32);
    line(ctx, kit.ink, 0.034, () => { ctx.moveTo(0.9, -0.3); ctx.lineTo(0.9, 0.3); });
    disc(ctx, kit.gold, 0.92, 0, 0.05);
  } },
];

// ── Vehicles from above, driving to the right. One unit is about a car. ─────

type Car = (ctx: Ctx, kit: Kit, tone: number) => void;

const bus: Car = (ctx, kit, tone) => {
  box(ctx, bright(kit, tone), -1.3, -0.36, 2.6, 0.72, 0.12);
  box(ctx, kit.glass, 1.08, -0.3, 0.16, 0.6, 0.06);
  box(ctx, kit.pale, -1.14, -0.22, 2.1, 0.44, 0.08);
  for (const x of [-0.8, -0.1, 0.6]) box(ctx, kit.metal, x - 0.16, -0.12, 0.32, 0.24, 0.04);
};
const tanker: Car = (ctx, kit, tone) => {
  box(ctx, bright(kit, tone), 0.62, -0.34, 0.56, 0.68, 0.12);
  box(ctx, kit.glass, 0.92, -0.28, 0.14, 0.56, 0.05);
  box(ctx, kit.metalDark, -1.2, -0.3, 1.8, 0.6, 0.08);
  box(ctx, kit.pale, -1.16, -0.32, 1.7, 0.64, 0.3);
  box(ctx, bright(kit, tone), -0.44, -0.32, 0.26, 0.64);
  box(ctx, withAlpha(kit.ink, 0.15), -1.1, 0.06, 1.6, 0.24, 0.12);
};
const kitchenTruck: Car = (ctx, kit, tone) => {
  box(ctx, kit.metalDark, 0.5, -0.32, 0.6, 0.64, 0.1);
  box(ctx, kit.glass, 0.86, -0.27, 0.12, 0.54, 0.05);
  box(ctx, bright(kit, tone), -1.0, -0.38, 1.6, 0.76, 0.05);
  line(ctx, kit.pale, 0.1, () => { ctx.moveTo(-0.8, -0.26); ctx.lineTo(0.4, 0.26); ctx.moveTo(-0.8, 0.26); ctx.lineTo(0.4, -0.26); });
};
const guideCar: Car = (ctx, kit) => {
  box(ctx, kit.gold, -0.62, -0.32, 1.24, 0.64, 0.18);
  box(ctx, kit.glass, 0.12, -0.25, 0.2, 0.5, 0.06);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 4; j++) box(ctx, (i + j) % 2 ? kit.ink : kit.gold, -0.42 + i * 0.15, -0.28 + j * 0.14, 0.15, 0.14);
};
const stairs: Car = (ctx, kit, tone) => {
  box(ctx, bright(kit, tone), -0.95, -0.3, 0.6, 0.6, 0.1);
  box(ctx, kit.metalDark, -0.4, -0.26, 1.4, 0.52, 0.03);
  for (let i = 0; i < 8; i++) box(ctx, kit.pale, -0.36 + i * 0.165, -0.21, 0.1, 0.42);
};
const tug: Car = (ctx, kit, tone) => {
  box(ctx, bright(kit, tone), -0.46, -0.3, 0.92, 0.6, 0.12);
  box(ctx, kit.ink, -0.28, -0.2, 0.34, 0.4, 0.06);
  disc(ctx, kit.gold, -0.1, 0, 0.1);
};
function bagCart(ctx: Ctx, kit: Kit, tone: number) {
  box(ctx, kit.metalDark, -0.44, -0.3, 0.88, 0.6, 0.05);
  for (const [i, [x, y, w, h]] of [[-0.36, -0.24, 0.32, 0.22], [0.0, -0.24, 0.36, 0.26], [-0.36, 0.02, 0.26, 0.22], [-0.06, 0.06, 0.42, 0.18]].entries()) box(ctx, bright(kit, tone + i * 2), x, y, w, h, 0.05);
}

/** Someone in a vest, facing right, arms held out with glowing sticks. */
function marshal(ctx: Ctx, kit: Kit, pose: number) {
  const arms: Dot[] = pose < 0.5 ? [[0.55, -0.62], [0.55, 0.62]] : [[0.75, -0.3], [0.2, 0.86]];
  line(ctx, kit.gold, 0.2, () => arms.forEach(([x, y]) => { ctx.moveTo(0, Math.sign(y) * 0.24); ctx.lineTo(x * 0.55, y * 0.75); }));
  line(ctx, kit.red, 0.13, () => arms.forEach(([x, y]) => { ctx.moveTo(x * 0.6, y * 0.8); ctx.lineTo(x * 1.5, y * 1.3); }));
  disc(ctx, kit.gold, 0, 0, 0.22, 0.38);
  disc(ctx, kit.skin, 0.03, 0, 0.17);
  disc(ctx, kit.ink, -0.03, 0, 0.17);
  line(ctx, kit.red, 0.08, () => ctx.arc(-0.02, 0, 0.19, -2, 2));
}

function passenger(ctx: Ctx, kit: Kit, tone: number) {
  disc(ctx, bright(kit, tone), 0, 0, 0.2, 0.34);
  disc(ctx, kit.ink, 0, 0, 0.16);
  box(ctx, bright(kit, tone + 3), -0.5, 0.12, 0.26, 0.2, 0.04);
}

// ── Layout of the ground, in units of the canvas's short side ───────────────

/** Half the height of a pier roof. */
const PIER = 0.07;
/** Distance from the middle of a pier to the taxiway beside it, and to the runway. */
const TAXI = 0.56;
const RUNWAY = 0.845;
const PERIOD = RUNWAY * 2;
/** Three stands share one stretch of pier. */
const STRETCH = 1.2;

// scheme-mode: semantic — a grey mixed from the palest and darkest colour is the ground, the bright ones are tails and trucks
export const airportApronOverhead: PatternGenerator = {
  name: 'airport-apron-overhead',
  displayName: 'Airport Apron Overhead',
  description:
    'A busy airport from above in evening light: planes of many types at their gates, a freighter with its nose open, curved taxi lines, luggage trains, buses, fuel hoses, marshals and long shadows. Travel, aviation, vehicles.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const planeSize = getParam(options, paramDefs, 'planeSize');
    const traffic = getParam(options, paramDefs, 'traffic');
    const markings = getParam(options, paramDefs, 'markings');
    const busy = clamp01((traffic - 0.4) / 0.6);
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.min(width, height) / granularity;
    const place = forkPlaces(rand);
    const scene = rolls(place(90), 8);
    const turn = mix(-0.32, 0.32, scene[0]);
    const inPicture = pictureTest({ width, height }, { unit, angle: turn });
    const px = 1 / unit;

    // ── Colours ──
    const light = (color: string) => contrastRatio(color, '#000000');
    const byLight = [bg, ...fgColors].sort((p, q) => light(q) - light(p));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = byLight.filter((color) => color !== pale && color !== ink);
    const colors = found.length > 0 ? found : [0.3, 0.52, 0.72].map((t) => lerpColor(ink, pale, t));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const blue = nearestHue(colors, 215);
    const steel = lerpColor(ink, blue, 0.42);
    const apron = night ? lerpColor(lerpColor(ink, blue, 0.28), pale, 0.16) : lerpColor(pale, steel, 0.36);
    const road = night ? lerpColor(ink, apron, 0.42) : lerpColor(pale, steel, 0.6);
    const tarmac = night ? ink : lerpColor(pale, steel, 0.82);
    const green = nearestHue(colors, 130);
    const grass = lerpColor(green, night ? ink : apron, night ? 0.55 : 0.22);
    const warmth = hasWarmth(colors);
    const gold = found.length > 0 ? nearestHue(colors, 46) : pale;
    const strong = colors.filter((color) => contrastRatio(color, pale) >= 1.3);
    const kit: Kit = {
      ink,
      pale,
      hull: pale,
      hullShade: lerpColor(pale, ink, 0.18),
      wing: lerpColor(pale, ink, 0.14),
      wingEdge: lerpColor(pale, ink, 0.36),
      metal: lerpColor(pale, ink, 0.34),
      metalDark: lerpColor(ink, pale, 0.3),
      glass: lerpColor(ink, blue, 0.3),
      gold,
      red: nearestHue(colors, 8),
      skin: warmth ? '#c98d63' : lerpColor(pale, ink, 0.2),
      wood: warmth ? lerpColor(nearestHue(colors, 28), ink, 0.25) : lerpColor(pale, ink, 0.45),
      brights: strong.length > 0 ? strong : [lerpColor(pale, ink, 0.5)],
    };
    const shade = night ? lerpColor(ink, '#000000', 0.25) : lerpColor(apron, ink, 0.62);
    const flat = flatKit(shade);
    const paintLine = contrastingColor(apron, [gold, pale, ink], 1.25);
    const white = lerpColor(pale, apron, 0.12);

    ctx.fillStyle = apron;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(turn);
    ctx.scale(unit, unit);

    // Low sun: everything falls the same way, long and flat
    const sun: Dot = scene[1] < 0.5 ? [0.05, 0.03] : [-0.05, 0.03];
    /** Draw something with its shadow. `tall` stretches the shadow. */
    const standing = (x: number, y: number, scale: number, angle: number, tall: number, draw: (k: Kit) => void) => {
      placed(ctx, x + sun[0] * tall, y + sun[1] * tall, scale, () => draw(flat), angle);
      if (scale < 0.05) placed(ctx, x + sun[0] * tall * 0.5, y + sun[1] * tall * 0.5, scale, () => draw(flat), angle);
      placed(ctx, x, y, scale, () => draw(kit), angle);
    };

    const reach = Math.hypot(width, height) / 2 / unit;
    const [offsetX, offsetY] = [(scene[2] - 0.5) * STRETCH, (scene[3] < 0.5 ? -1 : 1) * mix(0.24, 0.34, modulo(scene[3] * 2, 1))];
    const [bands, stretches] = [Math.ceil(reach / PERIOD) + 1, Math.ceil(reach / STRETCH) + 1];
    const from = -reach - STRETCH;
    const long = (reach + STRETCH) * 2;
    const fine = unit > 170;

    // ── Ground: slabs, taxiways, grass, runways ──
    for (let b = -bands; b <= bands; b++) {
      const middle = b * PERIOD + offsetY;
      line(ctx, withAlpha(ink, 0.1), Math.max(0.0022, px * 0.7), () => {
        for (let k = -5; k <= 5; k++) { ctx.moveTo(from, middle + k * 0.115); ctx.lineTo(from + long, middle + k * 0.115); }
        for (let k = Math.floor(from / 0.115); k * 0.115 < from + long; k++) { ctx.moveTo(k * 0.115, middle - TAXI); ctx.lineTo(k * 0.115, middle + TAXI); }
      }, 'butt');
      for (const side of [-1, 1]) box(ctx, road, from, middle + side * TAXI - 0.062, long, 0.124);
      const runway = middle + RUNWAY;
      box(ctx, grass, from, runway - 0.235, long, 0.47);
      // Links between taxiway and runway, with round corners in the grass
      for (let i = -stretches; i <= stretches; i++) for (const side of [-1, 1]) {
        const own = rolls(place(1, b, i, side), 3);
        const x = (i + own[0] * 0.5) * STRETCH + offsetX;
        const [near, far] = [runway + side * 0.24, runway + side * 0.08];
        shape(ctx, road, () => {
          ctx.moveTo(x - 0.17, near);
          ctx.quadraticCurveTo(x - 0.055, near, x - 0.05 + side * 0.03, mix(near, far, 0.5));
          ctx.quadraticCurveTo(x - 0.05 + side * 0.06, far, x - 0.1 + side * 0.06, far);
          ctx.lineTo(x + 0.18 + side * 0.06, far);
          ctx.quadraticCurveTo(x + 0.06 + side * 0.06, far, x + 0.05 + side * 0.03, mix(near, far, 0.5));
          ctx.quadraticCurveTo(x + 0.055, near, x + 0.17, near);
        });
        line(ctx, paintLine, Math.max(0.0055 * mix(0.7, 1.25, markings), px), () => { ctx.moveTo(x - 0.16, middle + RUNWAY + side * (RUNWAY - TAXI)); ctx.quadraticCurveTo(x, middle + RUNWAY + side * (RUNWAY - TAXI), x + side * 0.03, mix(near, far, 0.5)); ctx.quadraticCurveTo(x + side * 0.06, runway, x + 0.2 + side * 0.06, runway); });
        if (markings > 0.55) line(ctx, white, Math.max(0.006, px), () => { for (const d of [0, 0.014]) { const y = mix(near, far, 0.55) + d * side; ctx.moveTo(x - 0.055 + side * 0.03, y); ctx.lineTo(x + 0.055 + side * 0.03, y); } }, 'butt');
      }
      // Mown stripes
      line(ctx, withAlpha(pale, 0.09), 0.026, () => { for (let k = Math.floor(from / 0.09); k * 0.09 < from + long; k++) for (const side of [-1, 1]) { ctx.moveTo(k * 0.09, runway + side * 0.1); ctx.lineTo(k * 0.09 + 0.05, runway + side * 0.225); } }, 'butt');
      box(ctx, tarmac, from, runway - 0.088, long, 0.176);
      for (const side of [-1, 1]) box(ctx, white, from, runway + side * 0.079 - 0.0025, long, 0.005);
      line(ctx, white, 0.009, () => { for (let k = Math.floor(from / 0.16); k * 0.16 < from + long; k++) { ctx.moveTo(k * 0.16, runway); ctx.lineTo(k * 0.16 + 0.085, runway); } }, 'butt');
      for (let i = -stretches; i <= stretches; i++) {
        const own = rolls(place(2, b, i), 2);
        if (own[0] > 0.45) continue;
        const x = (i + own[1]) * STRETCH + offsetX;
        for (let k = 0; k < 8; k++) box(ctx, white, x, runway - 0.069 + k * 0.0182, 0.12, 0.0105);
        line(ctx, withAlpha(ink, 0.35), 0.009, () => { for (const [dx, dy] of [[0.2, -0.03], [0.24, 0.02], [0.27, -0.022], [0.22, 0.034]]) { ctx.moveTo(x + dx, runway + dy); ctx.lineTo(x + dx + 0.2, runway + dy); } });
      }
    }

    // ── Stands: where each plane is, and the line that leads to it ──
    interface Stand { x: number; y: number; angle: number; side: number; type: number; scale: number; own: number[]; free: boolean; band: number; bend: number; }
    const stands: Stand[] = [];
    const tour = Math.floor(scene[4] * 60);
    for (let b = -bands; b <= bands; b++) for (const side of [-1, 1]) for (let i = -stretches; i <= stretches; i++) {
      const own = rolls(place(3, b, side, i), 6);
      // Big, medium and small stands in changing order
      const widths = [0.46, 0.41, 0.33];
      const order = [[0, 1, 2], [1, 0, 2], [2, 0, 1], [0, 2, 1], [1, 2, 0], [2, 1, 0]][Math.floor(own[0] * 6)];
      let x = (i - 0.5) * STRETCH + offsetX + (side > 0 ? 0.2 : 0);
      for (const [k, slot] of order.entries()) {
        const mine = rolls(place(4, b, side, i, k), 20);
        const number = i * 2 + k + b * 3 + (side > 0 ? 1 : 0) + tour;
        const type = [[0, 2, 5], [1, 3, 1], [4, 6, 4]][slot][modulo(number, 3)];
        const scale = 0.158 * PLANES[type].size * planeSize;
        const middle = b * PERIOD + offsetY;
        const nose = PIER + (PLANES[type].bridge ? 0.062 : 0.085);
        const tilt = (own[1] - 0.5) * 0.3;
        x += widths[slot] / 2;
        stands.push({ x, y: middle + side * (nose + scale * 1.04), angle: (side > 0 ? -Math.PI / 2 : Math.PI / 2) + tilt, side, type, scale, own: mine, free: mine[0] > 0.91, band: b, bend: own[2] < 0.5 ? 1 : -1 });
        x += widths[slot] / 2;
      }
    }
    const seen = stands.filter(({ x, y }) => inPicture(x, y, 0.42));
    const taxiAt = (stand: Stand) => stand.band * PERIOD + offsetY + stand.side * TAXI;
    /** A place on the painted line from the taxiway to a stand: 0 on the taxiway, 1 at the nose. */
    const wayIn = (stand: Stand, t: number): { x: number; y: number; angle: number } => {
      const [cos, sin] = [Math.cos(stand.angle), Math.sin(stand.angle)];
      const [ex, ey] = [stand.x + cos * stand.scale, stand.y + sin * stand.scale];
      const y0 = taxiAt(stand);
      const cross = (y0 - ey) / sin;
      const [cx, cy] = [ex + cos * cross, y0];
      const [ax, ay] = [cx - stand.bend * 0.24, y0];
      const [bx, by] = [cx - (cx - ex) * 0.42, cy - (cy - ey) * 0.42];
      if (t > 0.6) { const q = (t - 0.6) / 0.4; return { x: mix(bx, ex, q), y: mix(by, ey, q), angle: stand.angle }; }
      const q = t / 0.6;
      const [mx, my] = [cx - (cx - ex) * 0.02, cy];
      const [tx, ty] = [2 * (1 - q) * (mx - ax) + 2 * q * (bx - mx), 2 * (1 - q) * (my - ay) + 2 * q * (by - my)];
      return { x: (1 - q) ** 2 * ax + 2 * q * (1 - q) * mx + q * q * bx, y: (1 - q) ** 2 * ay + 2 * q * (1 - q) * my + q * q * by, angle: Math.atan2(ty, tx) };
    };

    // Painted lines
    const stroke = Math.max(0.0055 * mix(0.7, 1.3, markings), px);
    for (let b = -bands; b <= bands; b++) for (const side of [-1, 1]) {
      const y = b * PERIOD + offsetY + side * TAXI;
      box(ctx, paintLine, from, y - stroke / 2, long, stroke);
      line(ctx, white, Math.max(0.003, px * 0.8), () => { for (const d of [-0.056, 0.056]) for (let k = Math.floor(from / 0.05); k * 0.05 < from + long; k++) { ctx.moveTo(k * 0.05, y + d); ctx.lineTo(k * 0.05 + 0.028, y + d); } }, 'butt');
    }
    line(ctx, paintLine, stroke, () => { for (const stand of seen) for (let k = 0; k <= 16; k++) { const { x, y } = wayIn(stand, k / 16); if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); } });
    for (const stand of seen) placed(ctx, stand.x, stand.y, stand.scale, () => {
      const w = PLANES[stand.type].size < 0.6 ? 1.15 : 1.0;
      if (markings > 0.5) line(ctx, kit.red, Math.max(0.018 * markings, px / stand.scale), () => {
        ctx.setLineDash([0.09, 0.06]);
        ctx.moveTo(-0.9, -w * 0.62);
        ctx.lineTo(-0.4, -w * 1.04);
        ctx.lineTo(0.35, -w * 1.04);
        ctx.lineTo(1.05, -0.3);
        ctx.lineTo(1.05, 0.3);
        ctx.lineTo(0.35, w * 1.04);
        ctx.lineTo(-0.4, w * 1.04);
        ctx.lineTo(-0.9, w * 0.62);
      }, 'butt');
      ctx.setLineDash([]);
      line(ctx, paintLine, Math.max(0.03, px / stand.scale), () => { ctx.moveTo(1.0, -0.13); ctx.lineTo(1.0, 0.13); }, 'butt');
      // Hatched corner where nobody may park
      if (markings > 0.65 && fine) line(ctx, white, 0.022, () => { for (let k = 0; k < 6; k++) { const x = 0.55 + k * 0.075; const y = 1.02 - k * 0.12; ctx.moveTo(x, y); ctx.lineTo(x + 0.1, y - 0.02 + 0.16); } }, 'butt');
    }, stand.angle);

    // Edge lights along the taxiways
    if (fine) for (let b = -bands; b <= bands; b++) for (const side of [-1, 1]) for (let k = Math.floor(from / 0.1); k * 0.1 < from + long; k++) {
      const [x, y] = [k * 0.1, b * PERIOD + offsetY + side * (TAXI + 0.068)];
      if (inPicture(x, y, 0.02)) { disc(ctx, withAlpha(gold, 0.35), x, y, 0.0085); disc(ctx, lerpColor(gold, pale, 0.6), x, y, 0.0035); }
    }

    // ── Planes and all who serve them ──
    const liveryOf = (own: readonly number[], at: number): Livery => {
      const tail = bright(kit, own[at] * 7);
      const hull = own[at + 1] < 0.72 ? kit.hull : lerpColor(bright(kit, own[at] * 7 + 3), pale, 0.55);
      return { tail, hull, mark: contrastingColor(tail, [bright(kit, own[at] * 7 + 1 + Math.floor(own[at + 2] * 4)), gold, pale, ink], 1.35), design: Math.floor(own[at + 3] * 4.99) };
    };
    const flatLivery: Livery = { tail: shade, hull: shade, mark: shade, design: 9 };
    const drawPlane = (x: number, y: number, scale: number, angle: number, type: number, livery: Livery, tall: number) => {
      const { draw } = PLANES[type];
      placed(ctx, x + sun[0] * tall, y + sun[1] * tall, scale, () => draw(ctx, flat, flatLivery), angle);
      // The fin stands highest, its shadow is the longest
      const [tx, ty] = [x - Math.cos(angle) * scale * 0.97, y - Math.sin(angle) * scale * 0.97];
      const [hx, hy] = [x - Math.cos(angle) * scale * 0.6, y - Math.sin(angle) * scale * 0.6];
      poly(ctx, shade, [[hx + sun[0] * tall, hy + sun[1] * tall], [tx + sun[0] * tall, ty + sun[1] * tall], [tx + sun[0] * tall * 2.7, ty + sun[1] * tall * 2.7], [mix(tx, hx, 0.35) + sun[0] * tall * 2.7, mix(ty, hy, 0.35) + sun[1] * tall * 2.7]]);
      placed(ctx, x, y, scale, () => draw(ctx, kit, livery), angle);
    };
    const car = 0.03;
    const near = (stand: Stand, along: number, across: number): Dot => [stand.x + (Math.cos(stand.angle) * along - Math.sin(stand.angle) * across) * stand.scale, stand.y + (Math.sin(stand.angle) * along + Math.cos(stand.angle) * across) * stand.scale];

    for (const stand of seen) {
      const { own, angle, scale, type } = stand;
      const tone = Math.floor(own[1] * 7);
      const livery = liveryOf(own, 2);
      const hand = own[6] < 0.5 ? 1 : -1;
      // The free stand waits for a plane that is just turning in
      const spot = stand.free ? wayIn(stand, 0.36) : stand;
      if (!stand.free && own[15] > mix(0.7, 1, busy)) continue;
      if (stand.free) {
        const [mx, my] = near(stand, 0.95, 0);
        standing(mx, my, 0.019, angle + Math.PI, 0.9, (k) => marshal(ctx, k, own[7]));
        const guide = wayIn(stand, 0.78);
        standing(guide.x, guide.y, car * 0.8, guide.angle, 0.3, (k) => guideCar(ctx, k, 0));
        drawPlane(spot.x, spot.y, scale, spot.angle, type, livery, 1);
        continue;
      }
      drawPlane(stand.x, stand.y, scale, angle, type, livery, 1);
      const small = PLANES[type].size < 0.7;
      // Fuel truck behind the wing with its hose
      if (own[8] < traffic && !small) {
        const [fx, fy] = near(stand, -0.62, hand * 0.78);
        const [wx, wy] = near(stand, -0.08, hand * 0.42);
        const [kx, ky] = near(stand, -0.36, hand * 0.36);
        line(ctx, ink, Math.max(0.0042, px), () => { ctx.moveTo(fx, fy); ctx.quadraticCurveTo(kx, ky, wx, wy); });
        disc(ctx, gold, wx, wy, 0.0065);
        standing(fx, fy, car, angle + hand * 0.25, 0.32, (k) => tanker(ctx, k, tone + 2));
      }
      // Luggage train that swings round to the hold
      if (own[9] < traffic * 1.05) {
        const wagons = small ? 2 : 3 + Math.floor(own[10] * 2);
        for (let k = wagons; k >= 0; k--) {
          const t = k * 0.2;
          const [lx, ly] = near(stand, -0.42 - Math.sin(t * 1.5) * 0.36 + (small ? -0.2 : 0), -hand * (0.24 + t * 0.72));
          const heading = angle - hand * (Math.PI / 2) * (-0.25 + Math.min(1, t * 1.1));
          standing(lx, ly, car * 0.72, heading, 0.2, (kk) => (k === 0 ? tug(ctx, kk, tone + 1) : bagCart(ctx, kk, tone + k)));
        }
      }
      // Stairs and a queue, or the meal truck
      if (!PLANES[type].bridge && type !== 2) {
        const [sx, sy] = near(stand, 0.5, hand * 0.38);
        standing(sx, sy, car * 0.86, angle - hand * Math.PI / 2, 0.3, (k) => stairs(ctx, k, tone + 4));
        if (fine) for (let k = 0; k < Math.round(3 + traffic * 5); k++) {
          const [qx, qy] = near(stand, 0.52 + Math.sin(k * 0.7) * 0.05 + k * 0.028, hand * (0.6 + k * 0.105));
          standing(qx, qy, 0.0115, angle - hand * Math.PI / 2, 0.42, (kk) => passenger(ctx, kk, tone + k * 3));
        }
      } else if (own[11] < traffic && type !== 2) {
        const [sx, sy] = near(stand, 0.52, hand * 0.34);
        standing(sx, sy, car * 0.92, angle - hand * Math.PI / 2, 0.38, (k) => kitchenTruck(ctx, k, tone + 5));
      }
      // Freight waits in front of the open nose
      if (type === 2) for (let k = 0; k < 4; k++) {
        const [cx, cy] = near(stand, 0.8 - (k % 2) * 0.17, hand * (0.34 + Math.floor(k / 2) * 0.17));
        standing(cx, cy, 0.02, angle, 0.3, (kk) => { box(ctx, k % 3 ? bright(kk, tone + k) : kk.wood, -0.55, -0.55, 1.1, 1.1, 0.05); line(ctx, withAlpha(kk.ink, 0.4), 0.1, () => { ctx.moveTo(-0.55, 0); ctx.lineTo(0.55, 0); ctx.moveTo(0, -0.55); ctx.lineTo(0, 0.55); }); });
      }
      // Marshal and cones
      if (own[12] < 0.4 + traffic * 0.4) { const [mx, my] = near(stand, 0.98, -hand * 0.42); standing(mx, my, 0.0175, angle + Math.PI, 0.85, (k) => marshal(ctx, k, own[13])); }
      if (fine) for (const [a, c] of [[-0.42, 1.0], [-0.42, -1.0], [-1.1, 0.12], [-1.1, -0.12]]) {
        const [cx, cy] = near(stand, a * (small ? 0.6 : 1), c);
        poly(ctx, shade, [[cx, cy - 0.004], [cx + sun[0] * 0.34, cy + sun[1] * 0.34], [cx, cy + 0.004]]);
        disc(ctx, kit.red, cx, cy, 0.0062);
        disc(ctx, pale, cx, cy, 0.0033);
      }
    }

    // On the taxiways and runways
    for (let b = -bands; b <= bands; b++) for (let i = -stretches * 2; i <= stretches * 2; i++) for (const lane of [-1, 1, 2]) {
      const own = rolls(place(5, b, i, lane), 14);
      if (own[0] > (lane === 2 ? mix(0.12, 0.42, busy) : mix(0.1, 0.62, busy))) continue;
      const [x, y] = [(i + 0.5 + (own[1] - 0.5) * 0.3) * STRETCH * 0.62 + offsetX, b * PERIOD + offsetY + (lane === 2 ? RUNWAY : lane * TAXI)];
      if (!inPicture(x, y, 0.4)) continue;
      const way = lane === 2 ? scene[5] < 0.5 ? 1 : -1 : lane;
      const angle = way > 0 ? 0 : Math.PI;
      const waiting = stands.some((stand) => stand.free && Math.abs(stand.y - y) < 0.6 && Math.abs(stand.x - x) < 0.5);
      if (lane !== 2 && (waiting || own[2] < 0.5)) {
        // Service road traffic
        const which = Math.floor(own[3] * 3);
        standing(x, y + lane * 0.012, car, angle, 0.34, (k) => [bus, guideCar, tanker][which](ctx, k, Math.floor(own[4] * 7)));
        if (which === 0) standing(x - way * 0.105, y + lane * 0.012, car, angle, 0.34, (k) => bus(ctx, k, Math.floor(own[4] * 7)));
      } else {
        const type = lane === 2 ? pick([0, 1, 5], own[5]) : pick([4, 3, 6], own[5]);
        const scale = 0.158 * PLANES[type].size * planeSize * (lane === 2 ? 1 : 0.92);
        drawPlane(x, y, scale, angle, type, liveryOf(own, 6), lane === 2 ? 1.35 : 0.8);
      }
    }

    // ── Piers with their bridges ──
    const roof = night ? lerpColor(ink, pale, 0.42) : lerpColor(pale, steel, 0.1);
    const roofShade = lerpColor(roof, ink, 0.2);
    for (let b = -bands; b <= bands; b++) {
      const y = b * PERIOD + offsetY;
      if (Math.abs(y) > reach + 0.3) continue;
      const pier = () => {
        ctx.rect(from, y - PIER, long, PIER * 2);
        for (let i = -stretches; i <= stretches; i++) { const x = (i - 0.5) * STRETCH + offsetX + 0.1; ctx.moveTo(x + 0.13, y); ctx.arc(x, y, 0.13, 0, TAU); }
      };
      ctx.save();
      ctx.translate(sun[0] * 1.15, sun[1] * 1.15);
      shape(ctx, shade, pier);
      ctx.restore();
      for (const stand of seen) {
        if (stand.band !== b || !PLANES[stand.type].bridge) continue;
        // An empty gate folds its bridge back to the pier
        const hand = stand.own[6] < 0.5 ? 1 : -1;
        const folded = stand.free || stand.own[15] > mix(0.7, 1, busy);
        const [dx, dy] = folded ? near(stand, 1.02, -hand * 0.86) : near(stand, 0.68, -hand * 0.1);
        const [ex, ey] = near(stand, folded ? 1.04 : 0.86, -hand * 0.44);
        const root: Dot = [ex, y + stand.side * PIER * 0.9];
        for (const [color, shift] of [[shade, 0.8], [roofShade, 0]] as const) line(ctx, color, 0.032, () => { ctx.moveTo(root[0] + sun[0] * shift, root[1] + sun[1] * shift); ctx.lineTo(ex + sun[0] * shift, ey + sun[1] * shift); ctx.lineTo(dx + sun[0] * shift, dy + sun[1] * shift); }, 'butt');
        line(ctx, roof, 0.02, () => { ctx.moveTo(...root); ctx.lineTo(ex, ey); ctx.lineTo(dx, dy); }, 'butt');
        disc(ctx, roofShade, ex, ey, 0.023);
        disc(ctx, bright(kit, scene[6] * 7), ex, ey, 0.013);
        line(ctx, kit.metalDark, 0.04, () => { ctx.moveTo(mix(dx, ex, 0.1), mix(dy, ey, 0.1)); ctx.lineTo(mix(dx, ex, 0.2), mix(dy, ey, 0.2)); }, 'butt');
      }
      shape(ctx, roof, pier);
      box(ctx, roofShade, from, y + PIER * 0.52, long, PIER * 0.48);
      // Skylights, vents and gardens on the roof
      box(ctx, kit.glass, from, y - PIER * 0.3, long, PIER * 0.46);
      line(ctx, roof, 0.006, () => { for (let k = Math.floor(from / 0.05); k * 0.05 < from + long; k++) { ctx.moveTo(k * 0.05, y - PIER * 0.34); ctx.lineTo(k * 0.05, y + PIER * 0.2); } }, 'butt');
      const step = 0.11;
      for (let k = Math.floor(from / step); k * step < from + long; k++) {
        const own = rolls(place(6, b, k), 3);
        const [x, at] = [k * step, y - PIER * 0.65];
        if (!inPicture(x, at, 0.1)) continue;
        if (own[0] < 0.4) { box(ctx, kit.metal, x, at - 0.013, 0.034, 0.026, 0.004); disc(ctx, kit.metalDark, x + 0.017, at, 0.008); }
        else if (own[0] < 0.62) box(ctx, lerpColor(blue, ink, 0.35), x, at - 0.013, 0.07, 0.026, 0.003);
      }
      for (let i = -stretches; i <= stretches; i++) {
        const own = rolls(place(7, b, i), 4);
        const x = (i - 0.5) * STRETCH + offsetX + 0.1;
        if (!inPicture(x, y, 0.4)) continue;
        disc(ctx, roofShade, x, y, 0.13);
        disc(ctx, roof, x, y, 0.118);
        if (own[0] < 0.55) {
          // Glass hall with trees inside
          disc(ctx, lerpColor(green, ink, 0.3), x, y, 0.09);
          for (let k = 0; k < 9; k++) disc(ctx, k % 2 ? green : lerpColor(green, pale, 0.25), x + Math.cos(k * 2.4) * 0.02 * Math.sqrt(k) * 1.2, y + Math.sin(k * 2.4) * 0.02 * Math.sqrt(k) * 1.2, 0.02);
          line(ctx, withAlpha(pale, 0.75), 0.005, () => { for (let k = 0; k < 8; k++) { const a = (k / 8) * Math.PI; ctx.moveTo(x - Math.cos(a) * 0.09, y - Math.sin(a) * 0.09); ctx.lineTo(x + Math.cos(a) * 0.09, y + Math.sin(a) * 0.09); } ctx.moveTo(x + 0.055, y); ctx.arc(x, y, 0.055, 0, TAU); ctx.moveTo(x + 0.09, y); ctx.arc(x, y, 0.09, 0, TAU); });
        } else {
          // Control tower: a small round top with a very long shadow
          const [cos, sin] = [sun[0] / Math.hypot(...sun), sun[1] / Math.hypot(...sun)];
          line(ctx, shade, 0.07, () => { ctx.moveTo(x, y); ctx.lineTo(x + cos * 0.27, y + sin * 0.27); }, 'butt');
          disc(ctx, shade, x + cos * 0.28, y + sin * 0.28, 0.062);
          disc(ctx, bright(kit, scene[6] * 7), x, y, 0.072);
          disc(ctx, kit.glass, x, y, 0.06);
          line(ctx, withAlpha(pale, 0.6), 0.004, () => { for (let k = 0; k < 10; k++) { const a = (k / 10) * TAU; ctx.moveTo(x + Math.cos(a) * 0.035, y + Math.sin(a) * 0.035); ctx.lineTo(x + Math.cos(a) * 0.06, y + Math.sin(a) * 0.06); } });
          disc(ctx, roof, x, y, 0.036);
          line(ctx, kit.red, 0.012, () => { ctx.moveTo(x - 0.022, y - 0.01); ctx.lineTo(x + 0.022, y + 0.01); });
        }
      }
    }
    ctx.restore();
  },
};
