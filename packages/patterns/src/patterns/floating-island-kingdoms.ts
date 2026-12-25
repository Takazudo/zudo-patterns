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
import {
  contrastingColor,
  forkPlaces,
  hasWarmth,
  nearestHue,
  tossLayout,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'islandSize', label: 'Island Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bridges', label: 'Bridges', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'clouds', label: 'Clouds', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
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
  wall: string;
  wallShade: string;
  lamp: string;
  grass: string;
  grassLight: string;
  grassDark: string;
  leaf: string;
  leafDark: string;
  soil: string;
  rock: string;
  rockLight: string;
  rockDark: string;
  wood: string;
  water: string;
  foam: string;
  skin: string;
  sky: string;
  brights: readonly string[];
}

const bright = (kit: Kit, index: number) => kit.brights[modulo(Math.floor(index), kit.brights.length)];
const shadeOf = (kit: Kit, color: string, t = 0.28) => lerpColor(color, kit.ink, t);

/** The palette's blue at the lightness of open air, without going grey. */
function daylight(blue: string, lightness: number): string {
  const { h, s } = rgbToHsl(...hexToRgb(blue));
  return rgbToHex(...hslToRgb(h, s < 8 ? s : 48, lightness));
}

// ── Small things. Feet at (x, y). ───────────────────────────────────────────

function fir(ctx: Ctx, kit: Kit, x: number, y: number, tall: number, snow = false) {
  line(ctx, kit.wood, tall * 0.08, () => { ctx.moveTo(x, y); ctx.lineTo(x, y - tall * 0.3); }, 'butt');
  for (let i = 0; i < 3; i++) {
    const [low, w] = [y - tall * (0.14 + i * 0.24), tall * (0.3 - i * 0.065)];
    poly(ctx, kit.leafDark, [[x - w, low], [x + w, low], [x, low - tall * 0.42]]);
    poly(ctx, snow ? kit.pale : kit.leaf, [[x - w, low], [x + w * 0.1, low], [x, low - tall * 0.42]]);
  }
}

function roundTree(ctx: Ctx, kit: Kit, x: number, y: number, tall: number, color = kit.leaf, fruit?: string) {
  line(ctx, kit.wood, tall * 0.09, () => { ctx.moveTo(x, y); ctx.lineTo(x, y - tall * 0.5); });
  const dark = shadeOf(kit, color);
  for (const [dx, dy, r] of [[-0.17, -0.55, 0.2], [0.19, -0.55, 0.2], [0.02, -0.78, 0.24]]) disc(ctx, dark, x + (dx + 0.03) * tall, y + (dy + 0.03) * tall, r * tall);
  for (const [dx, dy, r] of [[-0.19, -0.57, 0.17], [0.14, -0.6, 0.15], [-0.02, -0.81, 0.19]]) disc(ctx, color, x + dx * tall, y + dy * tall, r * tall);
  if (fruit) for (const [dx, dy] of [[-0.22, -0.5], [0.1, -0.6], [-0.08, -0.82], [0.22, -0.5], [0.0, -0.68]]) disc(ctx, fruit, x + dx * tall, y + dy * tall, tall * 0.05);
}

function house(ctx: Ctx, kit: Kit, x: number, y: number, w: number, h: number, roof: string, wall = kit.wall) {
  box(ctx, wall, x, y - h, w, h);
  box(ctx, shadeOf(kit, wall, 0.2), x + w * 0.62, y - h, w * 0.38, h);
  poly(ctx, roof, [[x - w * 0.12, y - h], [x + w * 0.5, y - h - w * 0.62], [x + w * 1.12, y - h]]);
  poly(ctx, shadeOf(kit, roof), [[x + w * 0.5, y - h - w * 0.62], [x + w * 1.12, y - h], [x + w * 0.62, y - h]]);
  box(ctx, kit.ink, x + w * 0.14, y - h * 0.58, w * 0.24, h * 0.58, [w * 0.12, w * 0.12, 0, 0]);
  box(ctx, kit.lamp, x + w * 0.52, y - h * 0.72, w * 0.26, h * 0.3);
  line(ctx, kit.ink, w * 0.03, () => { ctx.moveTo(x + w * 0.65, y - h * 0.72); ctx.lineTo(x + w * 0.65, y - h * 0.42); });
}

function tower(ctx: Ctx, kit: Kit, x: number, y: number, w: number, h: number, roof: string, flag?: string) {
  box(ctx, kit.wall, x - w / 2, y - h, w, h);
  box(ctx, kit.wallShade, x + w * 0.14, y - h, w * 0.36, h);
  box(ctx, kit.wall, x - w * 0.62, y - h - w * 0.12, w * 1.24, w * 0.26);
  box(ctx, kit.wallShade, x + w * 0.14, y - h - w * 0.12, w * 0.48, w * 0.26);
  const top = y - h - w * 0.12;
  poly(ctx, roof, [[x - w * 0.74, top], [x, top - w * 1.55], [x + w * 0.74, top]]);
  poly(ctx, shadeOf(kit, roof), [[x, top - w * 1.55], [x + w * 0.74, top], [x + w * 0.16, top]]);
  box(ctx, kit.ink, x - w * 0.13, y - h * 0.78, w * 0.26, w * 0.44, [w * 0.13, w * 0.13, 0, 0]);
  if (!flag) return;
  line(ctx, kit.ink, w * 0.07, () => { ctx.moveTo(x, top - w * 1.45); ctx.lineTo(x, top - w * 2.2); });
  shape(ctx, flag, () => { ctx.moveTo(x, top - w * 2.2); ctx.quadraticCurveTo(x + w * 0.4, top - w * 2.35, x + w * 0.85, top - w * 2.05); ctx.quadraticCurveTo(x + w * 0.4, top - w * 1.95, x, top - w * 1.8); });
}

function walker(ctx: Ctx, kit: Kit, x: number, y: number, tall: number, tone: number, hat = false) {
  const shirt = contrastingColor(kit.skin, [bright(kit, tone), ...kit.brights, kit.ink], 1.4);
  line(ctx, kit.ink, tall * 0.13, () => { ctx.moveTo(x - tall * 0.04, y - tall * 0.4); ctx.lineTo(x - tall * 0.13, y); ctx.moveTo(x + tall * 0.04, y - tall * 0.4); ctx.lineTo(x + tall * 0.13, y); });
  shape(ctx, shirt, () => { ctx.moveTo(x - tall * 0.12, y - tall * 0.74); ctx.quadraticCurveTo(x, y - tall * 0.82, x + tall * 0.12, y - tall * 0.74); ctx.lineTo(x + tall * 0.17, y - tall * 0.32); ctx.lineTo(x - tall * 0.17, y - tall * 0.32); });
  disc(ctx, kit.skin, x, y - tall * 0.9, tall * 0.13);
  shape(ctx, hat ? bright(kit, tone + 2) : kit.ink, () => ctx.arc(x, y - tall * 0.93, tall * 0.145, Math.PI, TAU));
  if (hat) box(ctx, bright(kit, tone + 2), x - tall * 0.24, y - tall * 0.95, tall * 0.48, tall * 0.05, tall * 0.02);
}

function sheep(ctx: Ctx, kit: Kit, x: number, y: number, s: number, face = 1) {
  placed(ctx, x, y, s, () => {
    for (const leg of [-0.3, -0.12, 0.18, 0.34]) line(ctx, kit.ink, 0.09, () => { ctx.moveTo(leg, -0.24); ctx.lineTo(leg, 0); });
    for (const [dx, dy, r] of [[-0.34, -0.44, 0.26], [0.3, -0.44, 0.26], [0, -0.58, 0.3], [0, -0.34, 0.28]]) disc(ctx, kit.pale, dx, dy, r);
    disc(ctx, kit.ink, 0.62, -0.56, 0.19, 0.13, 0.5);
  }, 0, face);
}

function puffs(ctx: Ctx, color: string, list: readonly (readonly [number, number, number])[]) {
  shape(ctx, color, () => { for (const [x, y, r] of list) { ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, TAU); } });
}

// ── Stories: what stands on an island. Ground at y = 0, x from -0.75 to 0.75 ─

type Story = (ctx: Ctx, kit: Kit, tone: number) => void;

const castle: Story = (ctx, kit, tone) => {
  const roof = bright(kit, tone);
  roundTree(ctx, kit, -0.72, 0.03, 0.3);
  fir(ctx, kit, 0.74, 0.02, 0.36);
  tower(ctx, kit, -0.2, -0.05, 0.17, 0.62, roof, bright(kit, tone + 1));
  tower(ctx, kit, 0.2, -0.05, 0.15, 0.5, roof);
  box(ctx, kit.wall, -0.42, -0.34, 0.86, 0.36);
  box(ctx, kit.wallShade, 0.1, -0.34, 0.34, 0.36);
  for (let i = 0; i < 7; i++) box(ctx, i > 3 ? kit.wallShade : kit.wall, -0.42 + i * 0.13, -0.4, 0.075, 0.08);
  tower(ctx, kit, -0.46, 0.02, 0.18, 0.42, roof);
  tower(ctx, kit, 0.47, 0.02, 0.18, 0.46, roof, bright(kit, tone + 1));
  box(ctx, kit.ink, -0.1, -0.24, 0.2, 0.27, [0.1, 0.1, 0, 0]);
  line(ctx, kit.lamp, 0.012, () => { for (const x of [-0.05, 0, 0.05]) { ctx.moveTo(x, -0.2); ctx.lineTo(x, 0.02); } ctx.moveTo(-0.09, -0.09); ctx.lineTo(0.09, -0.09); });
  for (const x of [-0.26, 0.24]) box(ctx, kit.lamp, x - 0.025, -0.24, 0.05, 0.09, [0.025, 0.025, 0, 0]);
  walker(ctx, kit, 0.2, 0.08, 0.15, tone + 2);
};

const windmill: Story = (ctx, kit, tone) => {
  for (let i = 0; i < 5; i++) shape(ctx, i % 2 ? kit.lamp : lerpColor(kit.lamp, kit.wood, 0.3), () => { ctx.moveTo(0.08 + i * 0.14, 0.08); ctx.quadraticCurveTo(0.12 + i * 0.13, -0.05, 0.1 + i * 0.12, -0.08); ctx.lineTo(0.2 + i * 0.12, -0.08); ctx.quadraticCurveTo(0.24 + i * 0.13, -0.04, 0.22 + i * 0.14, 0.08); });
  poly(ctx, kit.wall, [[-0.4, 0.03], [-0.32, -0.56], [-0.04, -0.56], [0.04, 0.03]]);
  poly(ctx, kit.wallShade, [[-0.12, -0.56], [-0.04, -0.56], [0.04, 0.03], [-0.12, 0.03]]);
  shape(ctx, bright(kit, tone), () => { ctx.moveTo(-0.36, -0.55); ctx.quadraticCurveTo(-0.32, -0.76, -0.18, -0.8); ctx.quadraticCurveTo(-0.04, -0.76, 0, -0.55); });
  box(ctx, kit.ink, -0.26, -0.18, 0.13, 0.21, [0.065, 0.065, 0, 0]);
  box(ctx, kit.lamp, -0.24, -0.42, 0.1, 0.11, 0.05);
  for (let i = 0; i < 4; i++) placed(ctx, -0.19, -0.6, 1, () => {
    line(ctx, kit.wood, 0.022, () => { ctx.moveTo(0, 0); ctx.lineTo(0, -0.46); });
    box(ctx, kit.pale, 0.012, -0.45, 0.11, 0.34);
    line(ctx, kit.wood, 0.01, () => { for (let k = 0; k < 5; k++) { ctx.moveTo(0, -0.45 + k * 0.085); ctx.lineTo(0.12, -0.45 + k * 0.085); } ctx.moveTo(0.122, -0.45); ctx.lineTo(0.122, -0.11); });
  }, i * (Math.PI / 2) + 0.4);
  disc(ctx, bright(kit, tone + 1), -0.19, -0.6, 0.045);
  house(ctx, kit, 0.36, -0.06, 0.2, 0.14, bright(kit, tone + 2));
  walker(ctx, kit, -0.56, 0.05, 0.17, tone + 1, true);
  sheep(ctx, kit, 0.66, 0.08, 0.13, -1);
};

const village: Story = (ctx, kit, tone) => {
  fir(ctx, kit, -0.7, 0, 0.42);
  house(ctx, kit, -0.6, -0.02, 0.24, 0.24, bright(kit, tone));
  house(ctx, kit, 0.36, -0.03, 0.25, 0.27, bright(kit, tone + 1));
  house(ctx, kit, -0.28, -0.07, 0.21, 0.36, bright(kit, tone + 2));
  tower(ctx, kit, 0.12, -0.08, 0.15, 0.46, bright(kit, tone));
  disc(ctx, kit.lamp, 0.12, -0.36, 0.045);
  roundTree(ctx, kit, 0.72, 0.03, 0.34);
  puffs(ctx, withAlpha(kit.pale, 0.85), [[-0.42, -0.5, 0.035], [-0.38, -0.59, 0.05], [-0.42, -0.7, 0.06]]);
  walker(ctx, kit, -0.34, 0.09, 0.15, tone + 3);
};

const greatTree: Story = (ctx, kit, tone) => {
  shape(ctx, kit.wood, () => { ctx.moveTo(-0.3, 0.08); ctx.quadraticCurveTo(-0.1, 0, -0.1, -0.4); ctx.lineTo(0.14, -0.4); ctx.quadraticCurveTo(0.12, -0.02, 0.32, 0.08); ctx.quadraticCurveTo(0, 0.02, -0.3, 0.08); });
  line(ctx, kit.wood, 0.07, () => { ctx.moveTo(0.02, -0.3); ctx.quadraticCurveTo(0.3, -0.42, 0.46, -0.6); ctx.moveTo(0, -0.34); ctx.quadraticCurveTo(-0.3, -0.42, -0.44, -0.58); });
  for (const [x, y, r] of [[-0.42, -0.66, 0.24], [0.44, -0.66, 0.25], [0, -0.92, 0.3], [-0.2, -0.76, 0.26], [0.24, -0.78, 0.26]]) disc(ctx, kit.leafDark, x + 0.02, y + 0.03, r);
  for (const [x, y, r] of [[-0.46, -0.7, 0.19], [0.38, -0.72, 0.18], [-0.04, -0.97, 0.24], [-0.22, -0.82, 0.18]]) disc(ctx, kit.leaf, x, y, r);
  for (const [x, y] of [[-0.5, -0.6], [-0.3, -0.86], [0.1, -1.0], [0.34, -0.86], [0.52, -0.62], [-0.08, -0.74], [0.24, -0.64]]) disc(ctx, bright(kit, tone + 1), x, y, 0.034);
  house(ctx, kit, -0.1, -0.44, 0.22, 0.17, bright(kit, tone + 2));
  box(ctx, kit.wood, -0.2, -0.45, 0.42, 0.04);
  line(ctx, kit.ink, 0.012, () => { ctx.moveTo(0.4, -0.56); ctx.lineTo(0.38, -0.08); ctx.moveTo(0.52, -0.56); ctx.lineTo(0.5, -0.08); });
  box(ctx, kit.wood, 0.35, -0.09, 0.18, 0.03);
  walker(ctx, kit, 0.44, -0.04, 0.18, tone + 3);
  line(ctx, kit.lamp, 0.014, () => { ctx.moveTo(-0.13, -0.42); ctx.lineTo(-0.17, 0.05); ctx.moveTo(-0.05, -0.42); ctx.lineTo(-0.08, 0.05); for (let i = 0; i < 6; i++) { ctx.moveTo(-0.135 - i * 0.006, -0.36 + i * 0.075); ctx.lineTo(-0.055 - i * 0.005, -0.36 + i * 0.075); } });
};

const lighthouse: Story = (ctx, kit, tone) => {
  poly(ctx, withAlpha(kit.lamp, 0.35), [[0.0, -0.84], [0.95, -1.12], [0.95, -0.66]]);
  poly(ctx, withAlpha(kit.lamp, 0.35), [[0.0, -0.84], [-0.95, -0.72], [-0.95, -1.02]]);
  poly(ctx, kit.pale, [[-0.16, 0.03], [-0.1, -0.76], [0.1, -0.76], [0.16, 0.03]]);
  for (let i = 0; i < 3; i++) { const [a, b] = [-0.66 + i * 0.25, -0.54 + i * 0.25]; const w = (y: number) => 0.1 + ((y + 0.76) / 0.79) * 0.06; poly(ctx, bright(kit, tone), [[-w(a), a], [w(a), a], [w(b), b], [-w(b), b]]); }
  poly(ctx, withAlpha(kit.ink, 0.22), [[0.03, -0.76], [0.1, -0.76], [0.16, 0.03], [0.05, 0.03]]);
  box(ctx, kit.ink, -0.14, -0.78, 0.28, 0.04);
  box(ctx, kit.lamp, -0.075, -0.9, 0.15, 0.13);
  shape(ctx, bright(kit, tone), () => { ctx.moveTo(-0.11, -0.89); ctx.quadraticCurveTo(0, -1.08, 0.11, -0.89); });
  house(ctx, kit, 0.24, 0.02, 0.28, 0.2, bright(kit, tone + 1));
  fir(ctx, kit, 0.7, 0.03, 0.32);
  // A rowing boat hangs at the edge
  shape(ctx, bright(kit, tone + 2), () => { ctx.moveTo(-0.66, -0.06); ctx.lineTo(-0.28, -0.06); ctx.quadraticCurveTo(-0.32, 0.07, -0.47, 0.07); ctx.quadraticCurveTo(-0.62, 0.07, -0.66, -0.06); });
  walker(ctx, kit, -0.48, -0.0, 0.17, tone + 3);
};

const dragon: Story = (ctx, kit, tone) => {
  const [coat, belly] = [bright(kit, tone), contrastingColor(bright(kit, tone), [kit.lamp, kit.pale], 1.2)];
  const dark = shadeOf(kit, coat);
  tower(ctx, kit, 0.02, -0.04, 0.2, 0.52, bright(kit, tone + 1), bright(kit, tone + 2));
  // Gold under the dragon
  for (let i = 0; i < 15; i++) disc(ctx, i % 3 ? kit.lamp : lerpColor(kit.lamp, kit.wood, 0.35), -0.6 + i * 0.088, 0.07 - (i % 3) * 0.025, 0.05, 0.026);
  shape(ctx, dark, () => { ctx.moveTo(0.18, -0.3); ctx.quadraticCurveTo(0.36, -0.72, 0.72, -0.66); ctx.quadraticCurveTo(0.6, -0.56, 0.62, -0.46); ctx.quadraticCurveTo(0.5, -0.46, 0.48, -0.34); ctx.quadraticCurveTo(0.36, -0.36, 0.34, -0.2); });
  line(ctx, coat, 0.17, () => { ctx.moveTo(0.5, 0.0); ctx.bezierCurveTo(0.56, -0.36, 0.0, -0.3, -0.12, -0.12); ctx.quadraticCurveTo(-0.2, 0.0, -0.42, -0.02); });
  line(ctx, coat, 0.075, () => { ctx.moveTo(0.52, 0.0); ctx.quadraticCurveTo(0.2, 0.14, -0.14, 0.07); });
  poly(ctx, dark, [[-0.1, 0.0], [-0.3, 0.05], [-0.14, 0.14]]);
  line(ctx, belly, 0.03, () => { ctx.moveTo(0.44, 0.02); ctx.bezierCurveTo(0.46, -0.2, 0.1, -0.2, 0.0, -0.06); });
  for (let i = 0; i < 6; i++) { const t = i / 5; const [x, y] = [mix(0.5, -0.08, t), -0.17 - Math.sin(t * 2.4 + 0.2) * 0.17]; poly(ctx, belly, [[x - 0.04, y + 0.03], [x + 0.04, y + 0.03], [x + 0.03, y - 0.07]]); }
  shape(ctx, coat, () => { ctx.moveTo(-0.32, -0.12); ctx.quadraticCurveTo(-0.5, -0.17, -0.66, -0.04); ctx.quadraticCurveTo(-0.74, 0.04, -0.62, 0.06); ctx.lineTo(-0.34, 0.06); });
  line(ctx, belly, 0.03, () => { ctx.moveTo(-0.38, -0.11); ctx.lineTo(-0.3, -0.24); ctx.moveTo(-0.44, -0.12); ctx.lineTo(-0.4, -0.25); });
  line(ctx, contrastingColor(coat, [kit.ink, kit.pale], 2), 0.017, () => { ctx.arc(-0.5, -0.06, 0.035, 0.2, Math.PI - 0.2); ctx.moveTo(-0.69, 0.02); ctx.lineTo(-0.52, 0.03); });
  puffs(ctx, withAlpha(kit.pale, 0.8), [[-0.74, -0.06, 0.025], [-0.79, -0.13, 0.035], [-0.78, -0.23, 0.05]]);
};

const dock: Story = (ctx, kit, tone) => {
  line(ctx, kit.wood, 0.035, () => { ctx.moveTo(0.32, 0.03); ctx.lineTo(0.38, -0.58); ctx.moveTo(0.58, 0.03); ctx.lineTo(0.52, -0.58); for (let i = 0; i < 4; i++) { ctx.moveTo(0.33 + i * 0.012, -0.08 - i * 0.13); ctx.lineTo(0.56 - i * 0.01, -0.19 - i * 0.13); } });
  box(ctx, kit.wood, 0.2, -0.62, 0.48, 0.05);
  placed(ctx, -0.16, -0.64, 0.62, () => airship(ctx, kit, tone));
  line(ctx, kit.ink, 0.01, () => { ctx.moveTo(0.22, -0.6); ctx.quadraticCurveTo(0.1, -0.46, -0.02, -0.44); });
  walker(ctx, kit, 0.44, -0.62, 0.17, tone + 2, true);
  house(ctx, kit, -0.62, 0.0, 0.26, 0.2, bright(kit, tone + 3));
  for (const [x, y, i] of [[-0.18, 0.05, 1], [-0.05, 0.05, 2], [-0.12, -0.06, 4]]) { box(ctx, bright(kit, tone + i), x, y - 0.11, 0.12, 0.11, 0.01); box(ctx, shadeOf(kit, bright(kit, tone + i)), x + 0.05, y - 0.11, 0.022, 0.11); }
  walker(ctx, kit, 0.14, 0.07, 0.17, tone + 1);
};

const pagoda: Story = (ctx, kit, tone) => {
  const roof = bright(kit, tone);
  for (let i = 0; i < 3; i++) {
    const [y, w] = [-0.02 - i * 0.25, 0.4 - i * 0.075];
    box(ctx, kit.wall, 0.2 - w / 2, y - 0.17, w, 0.18);
    box(ctx, kit.lamp, 0.2 - w * 0.3, y - 0.13, w * 0.6, 0.12);
    line(ctx, kit.ink, 0.016, () => { for (let k = -2; k <= 2; k++) { ctx.moveTo(0.2 + k * w * 0.15, y - 0.13); ctx.lineTo(0.2 + k * w * 0.15, y - 0.01); } });
    shape(ctx, roof, () => { const [t, e] = [y - 0.16, w * 0.86]; ctx.moveTo(0.2 - e, t - 0.03); ctx.quadraticCurveTo(0.2 - w * 0.5, t, 0.2 - w * 0.32, t - 0.12); ctx.lineTo(0.2 + w * 0.32, t - 0.12); ctx.quadraticCurveTo(0.2 + w * 0.5, t, 0.2 + e, t - 0.03); ctx.quadraticCurveTo(0.2 + w * 0.6, t + 0.045, 0.2, t + 0.03); ctx.quadraticCurveTo(0.2 - w * 0.6, t + 0.045, 0.2 - e, t - 0.03); });
  }
  line(ctx, kit.lamp, 0.025, () => { ctx.moveTo(0.2, -0.78); ctx.lineTo(0.2, -0.98); });
  disc(ctx, kit.lamp, 0.2, -0.88, 0.035);
  roundTree(ctx, kit, -0.52, 0, 0.56, lerpColor(bright(kit, tone + 1), kit.pale, 0.35));
  for (const [x, y] of [[-0.3, -0.1], [-0.2, -0.24], [-0.36, 0.05], [-0.66, 0.08]]) disc(ctx, lerpColor(bright(kit, tone + 1), kit.pale, 0.35), x, y, 0.018, 0.012);
  disc(ctx, kit.water, -0.16, 0.08, 0.2, 0.04);
  line(ctx, bright(kit, tone + 2), 0.032, () => { ctx.moveTo(-0.34, 0.09); ctx.quadraticCurveTo(-0.16, -0.08, 0.02, 0.09); });
  walker(ctx, kit, -0.16, 0.0, 0.16, tone + 3);
  fir(ctx, kit, 0.66, 0.03, 0.3);
};

const wheelFair: Story = (ctx, kit, tone) => {
  const [cx, cy, r] = [0.16, -0.5, 0.4];
  line(ctx, kit.wood, 0.034, () => { ctx.moveTo(cx - 0.22, 0.04); ctx.lineTo(cx, cy); ctx.lineTo(cx + 0.22, 0.04); });
  line(ctx, kit.wall, 0.022, () => { ctx.arc(cx, cy, r, 0, TAU); ctx.moveTo(cx + r * 0.72, cy); ctx.arc(cx, cy, r * 0.72, 0, TAU); for (let i = 0; i < 5; i++) { const a = (i / 5) * Math.PI; ctx.moveTo(cx - Math.cos(a) * r, cy - Math.sin(a) * r); ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r); } });
  for (let i = 0; i < 10; i++) { const a = (i / 10) * TAU; const [x, y] = [cx + Math.cos(a) * r, cy + Math.sin(a) * r]; shape(ctx, bright(kit, tone + i), () => ctx.roundRect(x - 0.05, y, 0.1, 0.075, [0.01, 0.01, 0.045, 0.045])); line(ctx, kit.ink, 0.01, () => { ctx.moveTo(x - 0.045, y); ctx.lineTo(x, y - 0.04); ctx.lineTo(x + 0.045, y); }); }
  disc(ctx, kit.lamp, cx, cy, 0.05);
  // Striped booth
  box(ctx, kit.wood, -0.66, -0.14, 0.34, 0.18);
  for (let i = 0; i < 5; i++) shape(ctx, i % 2 ? kit.pale : bright(kit, tone + 1), () => { ctx.moveTo(-0.49, -0.42); ctx.lineTo(-0.72 + i * 0.092, -0.18); ctx.quadraticCurveTo(-0.674 + i * 0.092, -0.12, -0.628 + i * 0.092, -0.18); });
  walker(ctx, kit, -0.2, 0.07, 0.17, tone);
  walker(ctx, kit, 0.6, 0.06, 0.15, tone + 2);
};

const farm: Story = (ctx, kit, tone) => {
  for (let row = 0; row < 3; row++) {
    line(ctx, kit.soil, 0.05, () => { ctx.moveTo(-0.1 - row * 0.05, 0.0 + row * 0.045); ctx.lineTo(0.66 + row * 0.03, 0.0 + row * 0.045); });
    for (let i = 0; i < 6; i++) { const [x, y] = [-0.04 + i * 0.13 - row * 0.04, -0.03 + row * 0.045]; disc(ctx, row === 1 ? kit.leaf : bright(kit, tone + row), x, y, 0.042, 0.034); disc(ctx, kit.leafDark, x, y - 0.035, 0.014, 0.02); }
  }
  // Barn with a round roof
  const wall = bright(kit, tone + 1);
  shape(ctx, wall, () => { ctx.moveTo(-0.66, 0.02); ctx.lineTo(-0.66, -0.26); ctx.quadraticCurveTo(-0.64, -0.5, -0.44, -0.54); ctx.quadraticCurveTo(-0.24, -0.5, -0.22, -0.26); ctx.lineTo(-0.22, 0.02); });
  line(ctx, kit.pale, 0.03, () => { ctx.moveTo(-0.69, -0.25); ctx.quadraticCurveTo(-0.66, -0.52, -0.44, -0.56); ctx.quadraticCurveTo(-0.22, -0.52, -0.19, -0.25); });
  box(ctx, kit.pale, -0.55, -0.22, 0.22, 0.24);
  box(ctx, shadeOf(kit, wall, 0.35), -0.53, -0.2, 0.18, 0.22);
  line(ctx, kit.pale, 0.018, () => { ctx.moveTo(-0.53, -0.2); ctx.lineTo(-0.35, 0.02); ctx.moveTo(-0.35, -0.2); ctx.lineTo(-0.53, 0.02); });
  box(ctx, kit.lamp, -0.49, -0.42, 0.1, 0.1, [0.05, 0.05, 0, 0]);
  // Scarecrow
  line(ctx, kit.wood, 0.026, () => { ctx.moveTo(0.26, 0.0); ctx.lineTo(0.26, -0.36); ctx.moveTo(0.1, -0.28); ctx.lineTo(0.42, -0.28); });
  poly(ctx, bright(kit, tone + 3), [[0.16, -0.32], [0.36, -0.32], [0.38, -0.12], [0.14, -0.12]]);
  disc(ctx, kit.lamp, 0.26, -0.4, 0.06);
  poly(ctx, kit.wood, [[0.14, -0.43], [0.38, -0.43], [0.27, -0.58]]);
  roundTree(ctx, kit, 0.68, -0.03, 0.42, kit.leaf, bright(kit, tone + 2));
  walker(ctx, kit, -0.12, 0.1, 0.17, tone + 2, true);
};

const snowPeak: Story = (ctx, kit, tone) => {
  poly(ctx, kit.rock, [[-0.62, 0.02], [-0.12, -0.94], [0.08, -0.62], [0.24, -0.76], [0.66, 0.02]]);
  poly(ctx, kit.rockDark, [[-0.12, -0.94], [0.08, -0.62], [0.24, -0.76], [0.66, 0.02], [0.02, 0.02], [0.1, -0.3], [-0.06, -0.5]]);
  poly(ctx, kit.pale, [[-0.12, -0.94], [-0.32, -0.55], [-0.22, -0.6], [-0.18, -0.46], [-0.08, -0.6], [0.0, -0.5], [0.08, -0.62]]);
  poly(ctx, kit.pale, [[0.24, -0.76], [0.13, -0.66], [0.2, -0.6], [0.27, -0.52], [0.34, -0.58]]);
  disc(ctx, kit.pale, -0.05, 0.05, 0.72, 0.07);
  fir(ctx, kit, -0.6, 0.02, 0.42, true);
  fir(ctx, kit, -0.42, 0.06, 0.32, true);
  fir(ctx, kit, 0.7, 0.03, 0.36, true);
  house(ctx, kit, 0.2, 0.05, 0.26, 0.18, kit.pale, bright(kit, tone));
  puffs(ctx, withAlpha(kit.pale, 0.85), [[0.42, -0.36, 0.03], [0.46, -0.45, 0.045]]);
  walker(ctx, kit, -0.14, 0.08, 0.17, tone + 1);
};

const sleepingCat: Story = (ctx, kit, tone) => {
  const coat = bright(kit, tone);
  const dark = shadeOf(kit, coat, 0.3);
  shape(ctx, coat, () => { ctx.moveTo(-0.46, 0.05); ctx.bezierCurveTo(-0.46, -0.5, 0.0, -0.62, 0.3, -0.5); ctx.bezierCurveTo(0.66, -0.36, 0.72, -0.08, 0.6, 0.05); });
  line(ctx, dark, 0.05, () => { for (let i = 0; i < 4; i++) { ctx.moveTo(0.02 + i * 0.14, -0.53 + i * i * 0.022); ctx.quadraticCurveTo(0.08 + i * 0.14, -0.42 + i * i * 0.02, 0.04 + i * 0.14, -0.34 + i * 0.03); } });
  line(ctx, coat, 0.13, () => { ctx.moveTo(0.58, -0.04); ctx.quadraticCurveTo(0.3, 0.12, -0.08, 0.05); });
  line(ctx, dark, 0.13, () => { ctx.moveTo(-0.02, 0.055); ctx.lineTo(-0.1, 0.045); });
  poly(ctx, coat, [[-0.62, -0.2], [-0.6, -0.44], [-0.42, -0.31]]);
  poly(ctx, coat, [[-0.2, -0.24], [-0.2, -0.46], [-0.38, -0.32]]);
  disc(ctx, coat, -0.42, -0.14, 0.25, 0.2);
  line(ctx, contrastingColor(coat, [kit.ink, kit.pale], 2), 0.02, () => { ctx.arc(-0.53, -0.16, 0.045, 0.1, Math.PI - 0.1); ctx.moveTo(-0.285, -0.16); ctx.arc(-0.33, -0.16, 0.045, 0.1, Math.PI - 0.1); ctx.moveTo(-0.47, -0.06); ctx.quadraticCurveTo(-0.45, -0.03, -0.43, -0.06); ctx.quadraticCurveTo(-0.41, -0.03, -0.39, -0.06); });
  // Its people live on its back
  house(ctx, kit, 0.02, -0.52, 0.18, 0.13, bright(kit, tone + 1));
  fir(ctx, kit, 0.32, -0.46, 0.26);
  line(ctx, kit.lamp, 0.016, () => { ctx.moveTo(0.21, -0.5); ctx.lineTo(0.2, 0.05); ctx.moveTo(0.29, -0.48); ctx.lineTo(0.28, 0.05); for (let i = 0; i < 6; i++) { ctx.moveTo(0.21, -0.42 + i * 0.08); ctx.lineTo(0.285, -0.42 + i * 0.08); } });
  walker(ctx, kit, 0.7, 0.07, 0.17, tone + 2);
};

const ruins: Story = (ctx, kit, tone) => {
  poly(ctx, kit.wallShade, [[-0.62, 0.05], [0.56, 0.05], [0.48, -0.03], [-0.54, -0.03]]);
  poly(ctx, kit.wall, [[-0.54, -0.03], [0.48, -0.03], [0.42, -0.09], [-0.48, -0.09]]);
  for (const [x, tall] of [[-0.42, 0.52], [-0.2, 0.52], [0.02, 0.52], [0.24, 0.3], [0.38, 0.52]]) {
    box(ctx, kit.wall, x - 0.045, -0.09 - tall, 0.09, tall);
    box(ctx, kit.wallShade, x + 0.012, -0.09 - tall, 0.033, tall);
    if (tall > 0.4) box(ctx, kit.wall, x - 0.07, -0.09 - tall, 0.14, 0.05);
  }
  box(ctx, kit.wall, -0.52, -0.69, 0.62, 0.08);
  poly(ctx, kit.wall, [[-0.56, -0.69], [-0.2, -0.88], [0.1, -0.72], [0.12, -0.69]]);
  disc(ctx, bright(kit, tone), -0.2, -0.76, 0.045);
  line(ctx, kit.leaf, 0.026, () => { ctx.moveTo(-0.44, -0.66); ctx.quadraticCurveTo(-0.5, -0.4, -0.42, -0.16); ctx.moveTo(0.38, -0.6); ctx.quadraticCurveTo(0.44, -0.4, 0.36, -0.22); });
  for (const [x, y] of [[-0.48, -0.5], [-0.43, -0.34], [0.43, -0.46], [0.38, -0.32]]) disc(ctx, bright(kit, tone + 1), x, y, 0.024);
  roundTree(ctx, kit, 0.66, 0.02, 0.5, kit.leaf);
  walker(ctx, kit, 0.12, 0.09, 0.17, tone + 2, true);
  sheep(ctx, kit, -0.68, 0.06, 0.12);
};

const STORIES: readonly Story[] = [castle, windmill, village, greatTree, lighthouse, dragon, dock, pagoda, wheelFair, farm, snowPeak, sleepingCat, ruins];

// ── Things that fly ─────────────────────────────────────────────────────────

/** Two units wide, centred on the hull, flying to the right. */
function airship(ctx: Ctx, kit: Kit, tone: number) {
  const main = bright(kit, tone);
  const hull = () => { ctx.moveTo(-0.95, 0); ctx.bezierCurveTo(-0.7, -0.5, 0.6, -0.56, 0.98, 0); ctx.bezierCurveTo(0.6, 0.5, -0.7, 0.46, -0.95, 0); };
  poly(ctx, bright(kit, tone + 1), [[-0.7, -0.12], [-1.06, -0.42], [-1.1, 0.0], [-1.02, 0.4], [-0.7, 0.12]]);
  line(ctx, kit.ink, 0.018, () => { for (const x of [-0.3, 0, 0.3]) { ctx.moveTo(x, 0.36); ctx.lineTo(x * 0.8, 0.58); } });
  shape(ctx, main, hull);
  ctx.save();
  ctx.beginPath();
  hull();
  ctx.clip();
  shape(ctx, kit.pale, () => { ctx.moveTo(-0.95, 0); ctx.bezierCurveTo(-0.6, -0.27, 0.5, -0.3, 0.98, 0); ctx.bezierCurveTo(0.5, 0.0, -0.6, 0.0, -0.95, 0); });
  shape(ctx, withAlpha(kit.ink, 0.22), () => { ctx.moveTo(-1, 0.02); ctx.bezierCurveTo(-0.6, 0.24, 0.6, 0.26, 1, 0); ctx.lineTo(1, 0.6); ctx.lineTo(-1, 0.6); });
  ctx.restore();
  line(ctx, shadeOf(kit, main), 0.02, () => { for (const x of [-0.4, 0.05, 0.5]) { ctx.moveTo(x, -0.4); ctx.quadraticCurveTo(x + 0.1, 0, x, 0.36); } });
  shape(ctx, kit.wood, () => ctx.roundRect(-0.38, 0.54, 0.76, 0.2, [0.03, 0.03, 0.12, 0.12]));
  for (const x of [-0.26, -0.06, 0.14]) box(ctx, kit.lamp, x, 0.58, 0.13, 0.08, 0.02);
  line(ctx, kit.ink, 0.03, () => { ctx.moveTo(-0.38, 0.62); ctx.lineTo(-0.5, 0.62); ctx.moveTo(-0.5, 0.48); ctx.lineTo(-0.5, 0.76); });
}

function balloon(ctx: Ctx, kit: Kit, tone: number) {
  const outline = () => { ctx.moveTo(-0.16, 0.5); ctx.bezierCurveTo(-0.3, 0.2, -0.72, 0.1, -0.66, -0.34); ctx.bezierCurveTo(-0.58, -1.06, 0.58, -1.06, 0.66, -0.34); ctx.bezierCurveTo(0.72, 0.1, 0.3, 0.2, 0.16, 0.5); };
  shape(ctx, bright(kit, tone), outline);
  ctx.save();
  ctx.beginPath();
  outline();
  ctx.clip();
  for (const [x, w] of [[-0.42, 0.1], [0, 0.17], [0.42, 0.1]]) shape(ctx, contrastingColor(bright(kit, tone), [bright(kit, tone + 2), kit.pale], 1.3), () => { ctx.moveTo(0, -0.9); ctx.bezierCurveTo(x * 1.5 - w * 1.4, -0.4, x * 1.2 - w, 0.1, x * 0.25 - w * 0.3, 0.52); ctx.lineTo(x * 0.25 + w * 0.3, 0.52); ctx.bezierCurveTo(x * 1.2 + w, 0.1, x * 1.5 + w * 1.4, -0.4, 0, -0.9); });
  shape(ctx, withAlpha(kit.ink, 0.18), () => ctx.ellipse(0.62, -0.1, 0.4, 0.9, 0.15, 0, TAU));
  ctx.restore();
  line(ctx, kit.ink, 0.022, () => { for (const x of [-0.14, 0.14]) { ctx.moveTo(x, 0.5); ctx.lineTo(x, 0.74); } });
  box(ctx, kit.wood, -0.17, 0.72, 0.34, 0.24, [0.02, 0.02, 0.07, 0.07]);
  disc(ctx, kit.skin, -0.05, 0.63, 0.06);
  disc(ctx, kit.ink, -0.05, 0.595, 0.055, 0.035);
}

function gulls(ctx: Ctx, kit: Kit, own: readonly number[]) {
  line(ctx, contrastingColor(kit.sky, [kit.pale, kit.ink], 1.5), 0.13, () => {
    for (const [x, y, s] of [[-0.5, 0.1, 0.42], [0.3, -0.3, 0.5], [0.5, 0.45, 0.36]]) {
      const lift = 0.3 + own[0] * 0.4;
      ctx.moveTo(x - s, y - s * lift);
      ctx.quadraticCurveTo(x - s * 0.4, y - s * lift * 1.5, x, y);
      ctx.quadraticCurveTo(x + s * 0.4, y - s * lift * 1.5, x + s, y - s * lift);
    }
  });
}

// ── The islands themselves ──────────────────────────────────────────────────

interface Isle {
  own: readonly number[];
  story: Story;
  tone: number;
  falls: boolean;
}

/** Rock that hangs below, ragged and stepped, in light from the left. */
function drawRock(ctx: Ctx, kit: Kit, own: readonly number[]) {
  const steps = 5;
  const tip = mix(-0.16, 0.16, own[0]);
  const deep = mix(0.78, 0.98, own[1]);
  // Roots first: they hang behind and beside the rock
  line(ctx, kit.wood, 0.018, () => {
    for (let i = 0; i < 9; i++) {
      const x = -0.72 + i * 0.18 + (own[2 + i] - 0.5) * 0.1;
      const y = 0.22 + (1 - Math.abs(x)) * deep * 0.42;
      const long = 0.13 + own[3 + i] * 0.2;
      ctx.moveTo(x, y);
      ctx.bezierCurveTo(x + 0.05, y + long * 0.4, x - 0.06, y + long * 0.6, x + (own[4 + i] - 0.5) * 0.12, y + long);
    }
  });
  let above = { left: -0.88, right: 0.88, y: 0.06 };
  for (let k = 0; k < steps; k++) {
    const t = (k + 1) / steps;
    const narrow = (1 - t) ** 0.8;
    const y = mix(0.06, deep, t ** 0.92) + (own[8 + k] - 0.5) * 0.04;
    const middle = tip * t;
    const next = { left: middle - 0.84 * narrow * mix(0.86, 1.08, own[9 + k]), right: middle + 0.84 * narrow * mix(0.86, 1.08, own[12 + k]), y };
    // Every step: a face that falls almost straight, cut into columns
    const cuts = Math.max(2, 6 - k);
    const [topL, topR] = [above.left, above.right];
    const [lowL, lowR] = [mix(topL, next.left, 0.42), mix(topR, next.right, 0.42)];
    for (let c = 0; c < cuts; c++) {
      const [a, b] = [c / cuts, (c + 1) / cuts];
      const sag = (at: number) => (at === 0 || at === 1 ? 0 : (own[modulo(Math.round(at * 97) + k * 5, own.length)] - 0.35) * 0.09);
      const lean = c / Math.max(1, cuts - 1);
      const tone = lean < 0.34 ? kit.rockLight : lean < 0.7 ? kit.rock : kit.rockDark;
      poly(ctx, (c + k) % 2 ? tone : lerpColor(tone, kit.rock, 0.35), [
        [mix(topL, topR, a) - 0.002, above.y - 0.03], [mix(topL, topR, b) + 0.002, above.y - 0.03],
        [mix(lowL, lowR, b) + 0.002, y + sag(b) + 0.02], [mix(lowL, lowR, a) - 0.002, y + sag(a) + 0.02],
      ]);
    }
    line(ctx, withAlpha(kit.ink, 0.2), 0.016, () => { ctx.moveTo(mix(topL, lowL, 0.5) + 0.06, mix(above.y, y, 0.56)); ctx.lineTo(mix(topL, topR, 0.42), mix(above.y, y, 0.5)); });
    above = next;
  }
  // Crystals that grow out of the underside
  if (own[14] < 0.45) for (const [x, y, s, turn] of [[-0.3, 0.42, 0.15, 0.5], [-0.2, 0.5, 0.2, 0.15], [-0.08, 0.46, 0.12, -0.3]]) placed(ctx, x, y, s, () => {
    poly(ctx, bright(kit, own[15] * 7), [[-0.3, 0], [-0.3, 0.7], [0, 1.1], [0.3, 0.7], [0.3, 0]]);
    poly(ctx, lerpColor(bright(kit, own[15] * 7), kit.pale, 0.5), [[-0.3, 0], [-0.3, 0.7], [0, 1.1], [0, 0]]);
  }, turn);
  // Someone lives inside the rock
  else if (own[14] < 0.75) {
    for (const [x, y] of [[0.12, 0.3], [0.3, 0.27]]) { box(ctx, kit.ink, x - 0.05, y - 0.07, 0.1, 0.13, [0.05, 0.05, 0.01, 0.01]); box(ctx, kit.lamp, x - 0.035, y - 0.055, 0.07, 0.105, [0.035, 0.035, 0.01, 0.01]); }
    line(ctx, kit.wood, 0.014, () => { ctx.moveTo(0.36, 0.24); ctx.lineTo(0.36, 0.86); ctx.moveTo(0.43, 0.24); ctx.lineTo(0.43, 0.86); for (let i = 0; i < 8; i++) { ctx.moveTo(0.36, 0.3 + i * 0.07); ctx.lineTo(0.43, 0.3 + i * 0.07); } });
  }
}

function drawIsle(ctx: Ctx, kit: Kit, { own, story, tone, falls }: Isle) {
  drawRock(ctx, kit, own);
  // Soil and grass, seen a little from above
  shape(ctx, kit.soil, () => { ctx.moveTo(-0.92, 0.02); ctx.bezierCurveTo(-0.84, 0.3, 0.84, 0.3, 0.92, 0.02); });
  const drips = 13;
  shape(ctx, kit.grassDark, () => {
    ctx.moveTo(-0.95, 0.02);
    for (let i = 0; i < drips; i++) {
      const [a, b] = [-0.95 + (i / drips) * 1.9, -0.95 + ((i + 1) / drips) * 1.9];
      const rim = (x: number) => 0.02 + Math.sqrt(Math.max(0, 1 - (x / 0.95) ** 2)) * 0.15;
      const long = 0.05 + own[modulo(i * 3, own.length)] * 0.08;
      ctx.bezierCurveTo(a, rim(a) + long, b, rim(b) + long, b, rim(b));
    }
    ctx.bezierCurveTo(0.8, -0.13, -0.8, -0.13, -0.95, 0.02);
  });
  disc(ctx, kit.grass, 0, 0.02, 0.94, 0.135);
  disc(ctx, kit.grassLight, -0.1, 0.005, 0.7, 0.085);
  line(ctx, kit.grassDark, 0.014, () => { for (let i = 0; i < 9; i++) { const x = -0.76 + i * 0.19 + own[i] * 0.06; const y = 0.05 + own[i + 2] * 0.05; ctx.moveTo(x - 0.02, y - 0.04); ctx.lineTo(x, y); ctx.lineTo(x + 0.025, y - 0.045); } });
  if (falls) {
    const x = own[6] < 0.5 ? -0.42 : 0.4;
    disc(ctx, kit.water, x, 0.085, 0.22, 0.045);
    const fade = ctx.createLinearGradient(0, 0.1, 0, 1.12);
    fade.addColorStop(0, kit.water);
    fade.addColorStop(0.55, lerpColor(kit.water, kit.foam, 0.45));
    fade.addColorStop(1, withAlpha(kit.foam, 0));
    shape(ctx, fade, () => { ctx.moveTo(x - 0.13, 0.1); ctx.quadraticCurveTo(x - 0.12, 0.16, x - 0.12, 0.3); ctx.lineTo(x - 0.17, 1.12); ctx.lineTo(x + 0.19, 1.12); ctx.lineTo(x + 0.12, 0.3); ctx.quadraticCurveTo(x + 0.12, 0.16, x + 0.13, 0.1); });
    line(ctx, withAlpha(kit.foam, 0.85), 0.022, () => { for (const [dx, from, to] of [[-0.075, 0.16, 0.5], [0.0, 0.2, 0.74], [0.07, 0.15, 0.42], [-0.04, 0.6, 0.84], [0.09, 0.56, 0.86]]) { ctx.moveTo(x + dx, from); ctx.lineTo(x + dx * 1.25, to); } });
    puffs(ctx, withAlpha(kit.foam, 0.6), [[x - 0.2, 1.02, 0.1], [x - 0.06, 1.06, 0.13], [x + 0.12, 1.04, 0.12], [x + 0.25, 1.0, 0.08]]);
    puffs(ctx, withAlpha(kit.foam, 0.8), [[x - 0.1, 1.12, 0.1], [x + 0.06, 1.13, 0.11]]);
  }
  story(ctx, kit, tone);
}

/** Flat-bottomed cloud, two units wide. */
function cloudPath(ctx: Ctx, own: readonly number[]) {
  ctx.moveTo(-1, 0.1);
  ctx.quadraticCurveTo(-1.02, -0.12, -0.74, -0.13);
  ctx.quadraticCurveTo(-0.68, -0.34 - own[0] * 0.12, -0.42, -0.3);
  ctx.quadraticCurveTo(-0.3, -0.56 - own[1] * 0.14, 0.02, -0.5);
  ctx.quadraticCurveTo(0.26, -0.56, 0.34, -0.32);
  ctx.quadraticCurveTo(0.6, -0.42 + own[2] * 0.1, 0.68, -0.14);
  ctx.quadraticCurveTo(1.0, -0.14, 1, 0.1);
  ctx.quadraticCurveTo(0.6, 0.15, 0, 0.13);
  ctx.quadraticCurveTo(-0.6, 0.16, -1, 0.1);
  ctx.closePath();
}

// scheme-mode: semantic — bg tinted with the palette's blue is the sky, green the meadows, the rest roofs, sails and balloons
export const floatingIslandKingdoms: PatternGenerator = {
  name: 'floating-island-kingdoms',
  displayName: 'Floating Island Kingdoms',
  description:
    'Little kingdoms on islands that float in the sky: castles, windmills, a sleeping dragon, a pagoda, farms and a great tree, joined by rope bridges, with waterfalls that turn to mist, airships and balloons. Fantasy, fairy tale.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const islandSize = getParam(options, paramDefs, 'islandSize');
    const bridges = getParam(options, paramDefs, 'bridges');
    const clouds = getParam(options, paramDefs, 'clouds');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.min(width, height) / granularity;
    const place = forkPlaces(rand);
    const scene = rolls(place(9), 4);

    // ── Colours ──
    const light = (color: string) => contrastRatio(color, '#000000');
    const byLight = [bg, ...fgColors].sort((p, q) => light(q) - light(p));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = byLight.filter((color) => color !== pale && color !== ink);
    const colors = found.length > 0 ? found : [0.3, 0.5, 0.72].map((t) => lerpColor(ink, pale, t));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const blue = nearestHue(colors, 210);
    const green = nearestHue(colors, 130);
    const warmth = hasWarmth(colors);
    const sky = night ? lerpColor(bg, blue, 0.2) : lerpColor(bg, daylight(blue, 78), 0.86);
    const wood = warmth ? lerpColor(nearestHue(colors, 26), ink, 0.42) : lerpColor(ink, pale, 0.32);
    const strong = colors.filter((color) => contrastRatio(color, pale) >= 1.35 && contrastRatio(color, sky) >= 1.15);
    const grassy = found.length > 0 ? green : lerpColor(ink, pale, 0.5);
    const stone = lerpColor(lerpColor(wood, pale, 0.34), blue, 0.14);
    const kitAt = (far: number): Kit => {
      const haze = (color: string) => lerpColor(color, sky, far);
      return {
        ink: haze(ink),
        pale: haze(pale),
        wall: haze(lerpColor(pale, stone, 0.1)),
        wallShade: haze(lerpColor(pale, ink, 0.26)),
        lamp: haze(lerpColor(nearestHue(colors, 44), pale, 0.25)),
        grass: haze(lerpColor(grassy, pale, 0.18)),
        grassLight: haze(lerpColor(grassy, pale, 0.34)),
        grassDark: haze(lerpColor(grassy, ink, 0.18)),
        leaf: haze(lerpColor(grassy, ink, 0.06)),
        leafDark: haze(lerpColor(grassy, ink, 0.38)),
        soil: haze(lerpColor(wood, ink, 0.12)),
        rock: haze(stone),
        rockLight: haze(lerpColor(stone, pale, 0.34)),
        rockDark: haze(lerpColor(stone, ink, 0.36)),
        wood: haze(wood),
        water: haze(lerpColor(blue, pale, 0.3)),
        foam: haze(lerpColor(pale, '#ffffff', 0.3)),
        skin: haze(warmth ? '#d9a47c' : lerpColor(pale, ink, 0.12)),
        sky,
        brights: (strong.length > 0 ? strong : [lerpColor(ink, pale, 0.4)]).map(haze),
      };
    };
    const [near, far, farther] = [kitAt(0), kitAt(0.52), kitAt(0.74)];
    const cloudColor = night ? lerpColor(sky, lerpColor(blue, pale, 0.6), 0.42) : pale;
    const cloudShade = night ? lerpColor(sky, blue, 0.42) : lerpColor(pale, sky, 0.5);

    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);

    // ── Layouts: far islands, near ones, and what flies in the gaps ──
    const layoutRand = place(1);
    const layout = tossLayout(layoutRand, {
      width,
      height,
      granularity,
      gap: 0.02,
      tiers: [{ radius: 0.27, jitter: 0.08, fill: 0.95 }, { radius: 0.155, jitter: 0.12, fill: 0.9 }, { radius: 0.062, jitter: 0.25, fill: 0.6 }],
    });
    const back = tossLayout(layoutRand, { width, height, granularity, gap: 0.05, tiers: [{ radius: 0.12, jitter: 0.25, fill: 0.7 }] });
    const shiftTone = Math.floor(scene[0] * 7);
    const isleOf = (x: number, y: number, random: Rand, falls: number): Isle => {
      const own = rolls(random, 24);
      // Neighbours go through the stories in turn
      const [column, row] = [Math.floor((x - width / 2) / unit / 0.34), Math.floor((y - height / 2) / unit / 0.34)];
      const story = STORIES[modulo(column * 5 + row + Math.floor(scene[1] * 60), STORIES.length)];
      return { own, story, tone: Math.floor(own[20] * 7) + shiftTone, falls: story === village || own[21] < falls };
    };

    const drawCloud = (x: number, y: number, s: number, color: string, shade: string, own: readonly number[]) => placed(ctx, x, y, s, () => {
      shape(ctx, color, () => cloudPath(ctx, own));
      ctx.save();
      ctx.beginPath();
      cloudPath(ctx, own);
      ctx.clip();
      shape(ctx, shade, () => { ctx.moveTo(-1.1, 0.02); ctx.quadraticCurveTo(-0.5, -0.1, 0, -0.01); ctx.quadraticCurveTo(0.5, 0.06, 1.1, -0.06); ctx.lineTo(1.1, 0.3); ctx.lineTo(-1.1, 0.3); });
      ctx.restore();
    });
    const cloudLayer = (layer: number, step: number, size: number, color: string, shade: string, keep: number) => {
      const [reachX, reachY] = [Math.ceil(width / 2 / unit / step) + 1, Math.ceil(height / 2 / unit / (step * 0.62)) + 1];
      for (let j = -reachY; j <= reachY; j++) for (let i = -reachX; i <= reachX; i++) {
        const own = rolls(place(2, layer, j, i), 8);
        if (own[3] > keep) continue;
        const s = size * mix(0.65, 1.15, own[4]) * unit;
        drawCloud(width / 2 + (i + (modulo(j, 2) - 0.5) * 0.5 + (own[5] - 0.5) * 0.6) * step * unit, height / 2 + (j + (own[6] - 0.5) * 0.6) * step * 0.62 * unit, s, color, shade, own);
      }
    };

    // Stars by night
    if (night) for (let j = -Math.ceil(height / unit / 0.24); j <= Math.ceil(height / unit / 0.24); j++) for (let i = -Math.ceil(width / unit / 0.24); i <= Math.ceil(width / unit / 0.24); i++) {
      const own = rolls(place(3, j, i), 3);
      disc(ctx, lerpColor(sky, pale, 0.7), width / 2 + (i + own[0]) * 0.12 * unit, height / 2 + (j + own[1]) * 0.12 * unit, Math.max(0.7, unit * mix(0.0012, 0.0032, own[2] ** 3)));
    }
    cloudLayer(0, 0.62, 0.24, lerpColor(sky, cloudColor, 0.42), lerpColor(sky, cloudColor, 0.26), 0.35 + clouds * 0.65);
    for (const { x, y, r, rand: random } of back) {
      const isle = isleOf(x + unit * 0.7, y, random, 0.2);
      placed(ctx, x, y, r * (isle.own[22] < 0.5 ? 0.86 : 0.6), () => drawIsle(ctx, isle.own[22] < 0.5 ? far : farther, isle), 0, isle.own[23] < 0.5 ? 1 : -1);
    }
    cloudLayer(1, 0.8, 0.2, lerpColor(sky, cloudColor, 0.68), lerpColor(sky, cloudColor, 0.44), clouds * 0.75);

    // ── Rope bridges, behind the islands that they join ──
    const isles = layout.filter(({ tier }) => tier < 2).map((item) => ({ ...item, r: item.r * islandSize, isle: isleOf(item.x, item.y, item.rand, 0.3) }));
    const groundOf = (r: number) => r * 0.1;
    for (const a of isles) {
      let best: (typeof isles)[number] | undefined;
      let bestGap = Infinity;
      for (const b of isles) {
        const [dx, dy] = [b.x - a.x, b.y - a.y];
        if (dx < (a.r + b.r) * 0.8 || Math.abs(dy) > dx * 0.62) continue;
        const gap = dx - (a.r + b.r) * 0.9 + Math.abs(dy) * 0.6;
        if (gap < bestGap) [best, bestGap] = [b, gap];
      }
      if (!best || bestGap > unit * 0.4 || a.isle.own[19] > bridges) continue;
      const [ax, ay, bx, by] = [a.x + a.r * 0.8, a.y + groundOf(a.r), best.x - best.r * 0.8, best.y + groundOf(best.r)];
      const long = Math.hypot(bx - ax, by - ay);
      const sag = long * 0.16 + unit * 0.012;
      const at = (t: number, lift = 0): Dot => [mix(ax, bx, t), mix(ay, by, t) + sag * 4 * t * (1 - t) - lift];
      const rail = unit * 0.027;
      const planks = Math.max(5, Math.round(long / (unit * 0.017)));
      const rope = (lift: number, w: number, color: string) => line(ctx, color, Math.max(w * unit, 0.8), () => { for (let k = 0; k <= 16; k++) ctx.lineTo(...at(k / 16, lift)); });
      const dark = night ? lerpColor(wood, pale, 0.35) : wood;
      rope(rail * 1.15, 0.0028, dark);
      line(ctx, dark, Math.max(0.0024 * unit, 0.7), () => { for (let k = 0; k <= planks; k += 2) { ctx.moveTo(...at(k / planks, rail)); ctx.lineTo(...at(k / planks)); } });
      if (a.isle.own[18] < 0.7) for (const t of [0.34, 0.55]) { const [px, py] = at(t); walker(ctx, near, px, py, unit * 0.045, a.isle.tone + Math.round(t * 9), t < 0.5); }
      line(ctx, near.wood, Math.max(0.0085 * unit, 1), () => { for (let k = 0; k < planks; k++) { ctx.moveTo(...at((k + 0.14) / planks)); ctx.lineTo(...at((k + 0.86) / planks)); } }, 'butt');
      rope(rail * 0.86, 0.0034, dark);
    }

    for (const { x, y, r, isle } of isles) placed(ctx, x, y, r, () => drawIsle(ctx, near, isle), 0, isle.own[23] < 0.5 ? 1 : -1);

    for (const { x, y, r, tier, rand: random } of layout) {
      if (tier !== 2) continue;
      const own = rolls(random, 4);
      placed(ctx, x, y, r * 0.98, () => {
        if (own[1] < 0.36) airship(ctx, near, Math.floor(own[2] * 7));
        else if (own[1] < 0.68) balloon(ctx, near, Math.floor(own[2] * 7));
        else gulls(ctx, near, own);
      }, 0, own[3] < 0.5 ? 1 : -1);
    }
    cloudLayer(2, 0.86, 0.17, cloudColor, cloudShade, clouds * 0.62 - 0.1);
  },
};
