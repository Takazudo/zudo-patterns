import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'campSize', label: 'Camp Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'fires', label: 'Fires', min: 0.4, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'forest', label: 'Forest', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85 },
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
  night: string;
  ground: string;
  leaf: string;
  leafDark: string;
  leafLit: string;
  trunk: string;
  lamp: string;
  flame: string;
  ember: string;
  wood: string;
  woodDark: string;
  stone: string;
  skins: readonly string[];
  hairs: readonly string[];
  brights: readonly string[];
}

const bright = (kit: Kit, index: number) => kit.brights[modulo(Math.floor(index), kit.brights.length)];

// ── Shadow figures: one colour, feet at y = 0, about one unit tall ──────────

type Figure = (ctx: Ctx, color: string) => void;

const wavingFigure: Figure = (ctx, color) => {
  disc(ctx, color, 0, -0.86, 0.135);
  shape(ctx, color, () => { ctx.moveTo(-0.13, -0.7); ctx.quadraticCurveTo(0, -0.77, 0.13, -0.7); ctx.lineTo(0.17, -0.28); ctx.lineTo(-0.17, -0.28); });
  line(ctx, color, 0.085, () => { ctx.moveTo(-0.11, -0.65); ctx.lineTo(-0.3, -0.76); ctx.lineTo(-0.38, -0.98); ctx.moveTo(0.11, -0.65); ctx.lineTo(0.3, -0.74); ctx.lineTo(0.35, -0.97); });
  line(ctx, color, 0.12, () => { ctx.moveTo(-0.08, -0.32); ctx.lineTo(-0.12, 0); ctx.moveTo(0.08, -0.32); ctx.lineTo(0.12, 0); });
  line(ctx, color, 0.03, () => { for (const [x, y] of [[-0.38, -0.98], [0.35, -0.97]]) for (const a of [-0.5, 0, 0.5]) { ctx.moveTo(x, y); ctx.lineTo(x + Math.sin(a) * 0.1, y - Math.cos(a) * 0.1); } });
};

const guitarFigure: Figure = (ctx, color) => {
  disc(ctx, color, -0.02, -0.86, 0.13);
  shape(ctx, color, () => { ctx.ellipse(-0.02, -0.93, 0.25, 0.045, 0, 0, TAU); ctx.roundRect(-0.13, -1.05, 0.22, 0.12, 0.04); });
  shape(ctx, color, () => { ctx.moveTo(-0.14, -0.7); ctx.quadraticCurveTo(0, -0.77, 0.13, -0.7); ctx.lineTo(0.2, -0.12); ctx.lineTo(-0.22, -0.12); });
  disc(ctx, color, -0.12, -0.36, 0.18, 0.15);
  disc(ctx, color, 0.09, -0.42, 0.13, 0.11);
  line(ctx, color, 0.055, () => { ctx.moveTo(0.1, -0.42); ctx.lineTo(0.52, -0.62); });
  box(ctx, color, 0.48, -0.68, 0.1, 0.1, 0.02);
  line(ctx, color, 0.08, () => { ctx.moveTo(0.12, -0.64); ctx.lineTo(0.27, -0.46); ctx.lineTo(0.35, -0.55); });
  line(ctx, color, 0.13, () => { ctx.moveTo(-0.12, -0.14); ctx.lineTo(0.22, -0.18); ctx.lineTo(0.24, 0); });
};

const dogFigure: Figure = (ctx, color) => {
  shape(ctx, color, () => {
    ctx.moveTo(-0.26, 0);
    ctx.bezierCurveTo(-0.34, -0.34, -0.06, -0.42, 0.0, -0.66);
    ctx.lineTo(0.2, -0.6);
    ctx.bezierCurveTo(0.24, -0.4, 0.2, -0.2, 0.22, 0);
  });
  line(ctx, color, 0.06, () => { ctx.moveTo(-0.24, -0.05); ctx.quadraticCurveTo(-0.5, -0.05, -0.46, -0.32); });
  shape(ctx, color, () => {
    ctx.moveTo(-0.04, -0.6);
    ctx.bezierCurveTo(-0.08, -0.86, 0.08, -0.92, 0.16, -0.88);
    ctx.lineTo(0.42, -1.0);
    ctx.quadraticCurveTo(0.46, -0.9, 0.36, -0.82);
    ctx.lineTo(0.22, -0.68);
    ctx.lineTo(0.18, -0.56);
  });
  shape(ctx, color, () => { ctx.moveTo(0.04, -0.86); ctx.quadraticCurveTo(-0.2, -0.86, -0.2, -0.64); ctx.quadraticCurveTo(-0.06, -0.64, 0.06, -0.76); });
};

const readingFigure: Figure = (ctx, color) => {
  disc(ctx, color, -0.1, -0.6, 0.13);
  shape(ctx, color, () => { ctx.moveTo(-0.24, -0.44); ctx.quadraticCurveTo(-0.12, -0.52, 0.0, -0.44); ctx.lineTo(0.06, -0.02); ctx.lineTo(-0.32, -0.02); });
  line(ctx, color, 0.07, () => { ctx.moveTo(0, -0.38); ctx.lineTo(0.14, -0.27); ctx.lineTo(0.24, -0.36); });
  line(ctx, color, 0.1, () => { ctx.moveTo(-0.14, -0.06); ctx.lineTo(0.22, -0.18); ctx.lineTo(0.34, -0.02); });
  poly(ctx, color, [[0.14, -0.5], [0.3, -0.42], [0.42, -0.52], [0.42, -0.34], [0.29, -0.25], [0.14, -0.32]]);
};

const bearFigure: Figure = (ctx, color) => {
  for (const side of [-1, 1]) {
    disc(ctx, color, side * 0.15, -0.74, 0.085);
    disc(ctx, color, side * 0.17, -0.08, 0.12, 0.1);
    line(ctx, color, 0.12, () => { ctx.moveTo(side * 0.14, -0.38); ctx.lineTo(side * 0.32, -0.5); });
  }
  disc(ctx, color, 0, -0.6, 0.2, 0.17);
  disc(ctx, color, 0, -0.25, 0.22, 0.24);
};

const catFigure: Figure = (ctx, color) => {
  disc(ctx, color, 0, -0.18, 0.17, 0.2);
  disc(ctx, color, 0.02, -0.45, 0.13, 0.11);
  poly(ctx, color, [[-0.1, -0.48], [-0.09, -0.66], [0.01, -0.54]]);
  poly(ctx, color, [[0.14, -0.48], [0.13, -0.66], [0.03, -0.54]]);
  line(ctx, color, 0.05, () => { ctx.moveTo(0.12, -0.04); ctx.quadraticCurveTo(0.42, -0.02, 0.34, -0.34); });
};

const handShadowFigure: Figure = (ctx, color) => {
  readingFigure(ctx, color);
  // A rabbit made with two hands
  disc(ctx, color, 0.46, -0.72, 0.1, 0.085);
  line(ctx, color, 0.05, () => { ctx.moveTo(0.42, -0.78); ctx.lineTo(0.36, -1.0); ctx.moveTo(0.48, -0.78); ctx.lineTo(0.5, -1.02); });
};

const GIANTS: readonly Figure[] = [wavingFigure, guitarFigure, dogFigure];
const SLEEPERS: readonly Figure[] = [readingFigure, bearFigure, catFigure, handShadowFigure, wavingFigure];

// ── Tents, about two units wide, base at y = 0 ──────────────────────────────

interface Cloth {
  main: string;
  mark: string;
  glow: string;
  edge: string;
  line: string;
  /** Pattern of the cloth, 0 to 3 */
  print: number;
  figure: Figure;
}

/** Fill the current outline with lit cloth, its print and the shadow of who is inside. */
function litCloth(ctx: Ctx, cloth: Cloth, outline: () => void, w: number, h: number, figureAt: Dot, figureSize: number) {
  const light = ctx.createRadialGradient(figureAt[0], -h * 0.3, 0, figureAt[0], -h * 0.35, Math.max(w, h) * 0.95);
  light.addColorStop(0, cloth.glow);
  light.addColorStop(0.4, lerpColor(cloth.glow, cloth.main, 0.5));
  light.addColorStop(1, cloth.edge);
  shape(ctx, light, outline);
  ctx.save();
  ctx.beginPath();
  outline();
  ctx.clip();
  const mark = withAlpha(cloth.mark, 0.62);
  if (cloth.print === 0) for (let i = -4; i <= 4; i++) box(ctx, mark, i * 0.3 - 0.05, -h * 1.1, 0.1, h * 1.2);
  if (cloth.print === 1) for (const y of [0.24, 0.62]) line(ctx, mark, 0.06, () => { for (let i = -7; i <= 7; i++) ctx.lineTo(i * 0.17, -h * y - (i % 2 ? 0.12 : 0)); });
  if (cloth.print === 2) for (let i = -5; i <= 5; i++) for (let j = 0; j < 5; j++) disc(ctx, mark, i * 0.28 + (j % 2) * 0.14, -0.1 - j * 0.24, 0.042);
  if (cloth.print === 3) for (const y of [0.16, 0.5, 0.84]) box(ctx, mark, -w, -h * y - 0.05, w * 2, 0.09);
  placed(ctx, figureAt[0], figureAt[1], figureSize, () => cloth.figure(ctx, withAlpha(cloth.line, 0.7)));
  ctx.restore();
}

type Tent = (ctx: Ctx, cloth: Cloth, kit: Kit) => void;

const TENTS: readonly Tent[] = [
  // Ridge tent seen from the corner
  (ctx, cloth, kit) => {
    line(ctx, kit.stone, 0.022, () => { ctx.moveTo(-0.3, -1.08); ctx.lineTo(-1.22, 0.06); ctx.moveTo(0.68, -0.98); ctx.lineTo(1.36, -0.08); });
    poly(ctx, cloth.edge, [[-0.3, -1.08], [0.68, -0.98], [1.12, -0.1], [0.34, 0.04]]);
    ctx.save();
    ctx.beginPath();
    for (const [x, y] of [[-0.3, -1.08], [0.68, -0.98], [1.12, -0.1], [0.34, 0.04]]) ctx.lineTo(x, y);
    ctx.clip();
    line(ctx, withAlpha(cloth.mark, 0.6), 0.07, () => { for (let i = 0; i < 4; i++) { ctx.moveTo(-0.1 + i * 0.26, -1.1); ctx.lineTo(0.52 + i * 0.24, 0.1); } }, 'butt');
    ctx.restore();
    litCloth(ctx, cloth, () => { ctx.moveTo(-0.3, -1.08); ctx.quadraticCurveTo(-0.02, -0.5, 0.34, 0.04); ctx.lineTo(-0.94, 0.04); ctx.quadraticCurveTo(-0.58, -0.5, -0.3, -1.08); }, 1, 1.1, [-0.3, 0.02], 0.86);
    line(ctx, cloth.line, 0.03, () => { ctx.moveTo(-0.3, -1.12); ctx.lineTo(0.7, -1.02); ctx.moveTo(-0.3, -1.08); ctx.lineTo(-0.3, -0.86); });
    shape(ctx, cloth.mark, () => { ctx.moveTo(0.34, 0.04); ctx.quadraticCurveTo(0.16, -0.24, 0.02, -0.5); ctx.quadraticCurveTo(0.02, -0.18, 0.1, 0.04); });
  },
  // Dome tent with crossing poles
  (ctx, cloth, kit) => {
    const outline = () => { ctx.moveTo(-0.95, 0.03); ctx.bezierCurveTo(-0.86, -1.12, 0.86, -1.12, 0.95, 0.03); };
    line(ctx, kit.stone, 0.022, () => { ctx.moveTo(-0.7, -0.6); ctx.lineTo(-1.2, 0.04); ctx.moveTo(0.7, -0.6); ctx.lineTo(1.2, 0.04); });
    litCloth(ctx, cloth, outline, 1, 0.85, [-0.14, 0.02], 0.84);
    line(ctx, cloth.line, 0.032, () => { ctx.moveTo(-0.95, 0.03); ctx.quadraticCurveTo(-0.2, -1.3, 0.58, 0.03); ctx.moveTo(0.95, 0.03); ctx.quadraticCurveTo(0.3, -1.3, -0.62, 0.03); });
    shape(ctx, cloth.mark, () => { ctx.moveTo(0.95, 0.03); ctx.bezierCurveTo(0.9, -0.5, 0.72, -0.72, 0.42, -0.8); ctx.quadraticCurveTo(0.68, -0.4, 0.62, 0.03); });
  },
  // Tipi with painted bands
  (ctx, cloth, kit) => {
    line(ctx, kit.wood, 0.04, () => { for (const [x, dx] of [[-0.1, -0.22], [0, 0.04], [0.09, 0.26]]) { ctx.moveTo(x, -1.32); ctx.lineTo(x + dx, -1.66); } });
    litCloth(ctx, { ...cloth, print: 1 }, () => { ctx.moveTo(-0.09, -1.42); ctx.lineTo(0.09, -1.42); ctx.lineTo(0.76, 0.02); ctx.quadraticCurveTo(0, 0.12, -0.76, 0.02); }, 0.9, 1.4, [-0.05, 0.03], 0.88);
    shape(ctx, cloth.mark, () => { ctx.moveTo(-0.09, -1.42); ctx.lineTo(0.09, -1.42); ctx.lineTo(0.2, -1.18); ctx.lineTo(-0.2, -1.18); });
    line(ctx, cloth.line, 0.028, () => { ctx.moveTo(0.18, -1.1); ctx.quadraticCurveTo(0.36, -0.5, 0.42, 0.06); });
    line(ctx, cloth.line, 0.022, () => { for (let i = 0; i < 4; i++) { ctx.moveTo(0.14 + i * 0.05, -0.98 + i * 0.16); ctx.lineTo(0.26 + i * 0.05, -1.0 + i * 0.16); } });
  },
  // Round bell tent with a pennant
  (ctx, cloth, kit) => {
    line(ctx, kit.stone, 0.022, () => { for (const side of [-1, 1]) { ctx.moveTo(side * 0.9, -0.42); ctx.lineTo(side * 1.3, 0.04); } });
    line(ctx, kit.wood, 0.035, () => { ctx.moveTo(0, -1.1); ctx.lineTo(0, -1.52); });
    poly(ctx, cloth.mark, [[0.01, -1.52], [0.36, -1.42], [0.01, -1.3]]);
    litCloth(ctx, cloth, () => { ctx.moveTo(-0.86, -0.42); ctx.lineTo(0.86, -0.42); ctx.lineTo(0.86, 0); ctx.quadraticCurveTo(0, 0.14, -0.86, 0); }, 1, 0.9, [-0.3, 0.05], 0.7);
    shape(ctx, lerpColor(cloth.main, cloth.glow, 0.3), () => { ctx.moveTo(0, -1.2); ctx.quadraticCurveTo(0.26, -0.72, 0.98, -0.42); ctx.lineTo(-0.98, -0.42); ctx.quadraticCurveTo(-0.26, -0.72, 0, -1.2); });
    for (const [a, b] of [[-0.98, -0.6], [-0.22, 0.2], [0.58, 0.98]]) shape(ctx, cloth.mark, () => { ctx.moveTo(0, -1.2); ctx.quadraticCurveTo(a * 0.3, -0.72, a, -0.42); ctx.lineTo(b, -0.42); ctx.quadraticCurveTo(b * 0.3, -0.72, 0, -1.2); });
    for (let i = 0; i < 7; i++) disc(ctx, i % 2 ? cloth.main : cloth.mark, -0.84 + i * 0.28, -0.41, 0.14, 0.085);
    shape(ctx, cloth.glow, () => { ctx.moveTo(0.34, 0.06); ctx.lineTo(0.2, -0.32); ctx.quadraticCurveTo(0.34, -0.42, 0.48, -0.32); ctx.lineTo(0.62, 0.04); });
  },
  // Small camping trailer
  (ctx, cloth, kit) => {
    line(ctx, kit.stone, 0.05, () => { ctx.moveTo(0.8, -0.16); ctx.lineTo(1.16, -0.12); ctx.lineTo(1.16, 0.02); });
    box(ctx, cloth.main, -0.86, -1.05, 1.72, 0.92, [0.42, 0.36, 0.1, 0.16]);
    box(ctx, cloth.mark, -0.86, -0.48, 1.72, 0.35, [0, 0, 0.1, 0.16]);
    line(ctx, cloth.line, 0.025, () => { ctx.moveTo(-0.86, -0.48); ctx.lineTo(0.86, -0.48); });
    box(ctx, cloth.line, -0.66, -0.88, 0.6, 0.34, 0.08);
    box(ctx, cloth.glow, -0.63, -0.85, 0.54, 0.28, 0.06);
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(-0.63, -0.85, 0.54, 0.28, 0.06);
    ctx.clip();
    placed(ctx, -0.38, -0.4, 0.62, () => cloth.figure(ctx, withAlpha(cloth.line, 0.75)));
    ctx.restore();
    box(ctx, cloth.line, 0.16, -0.86, 0.4, 0.74, 0.06);
    box(ctx, cloth.glow, 0.19, -0.83, 0.34, 0.68, 0.05);
    disc(ctx, kit.ink, -0.3, -0.1, 0.17);
    disc(ctx, kit.stone, -0.3, -0.1, 0.09);
    for (let i = 0; i < 5; i++) shape(ctx, i % 2 ? kit.pale : cloth.mark, () => { ctx.moveTo(-0.72 + i * 0.146, -0.98); ctx.lineTo(-0.574 + i * 0.146, -0.98); ctx.lineTo(-0.56 + i * 0.16, -0.8); ctx.quadraticCurveTo(-0.65 + i * 0.16, -0.74, -0.74 + i * 0.16, -0.8); });
  },
];

// ── People by the fire. Sitting, about 0.75 units tall. ─────────────────────

interface Look {
  skin: string;
  hair: string;
  shirt: string;
  trousers: string;
  hat: string;
  /** Warm edge on the side of the fire */
  rim: string;
  eye: string;
}

type Prop = 'stick' | 'guitar' | 'cup' | 'book';
const PROPS: readonly Prop[] = ['stick', 'guitar', 'cup', 'stick', 'book'];

function drawGuitar(ctx: Ctx, kit: Kit, color: string) {
  disc(ctx, kit.ink, -0.1, 0, 0.2, 0.165);
  disc(ctx, color, -0.1, 0, 0.18, 0.145);
  disc(ctx, color, 0.08, 0, 0.14, 0.115);
  disc(ctx, kit.ink, 0.02, 0, 0.05);
  line(ctx, kit.woodDark, 0.05, () => { ctx.moveTo(0.16, 0); ctx.lineTo(0.5, 0); });
  box(ctx, kit.ink, 0.48, -0.045, 0.1, 0.09, 0.02);
  line(ctx, kit.pale, 0.012, () => { ctx.moveTo(-0.16, -0.012); ctx.lineTo(0.5, -0.012); ctx.moveTo(-0.16, 0.012); ctx.lineTo(0.5, 0.012); });
}

/** Side view, facing right, the fire on the right. */
function drawSideSitter(ctx: Ctx, kit: Kit, look: Look, prop: Prop, hatted: boolean) {
  line(ctx, look.trousers, 0.13, () => { ctx.moveTo(-0.02, -0.2); ctx.lineTo(0.22, -0.23); ctx.lineTo(0.24, -0.03); });
  line(ctx, kit.ink, 0.09, () => { ctx.moveTo(0.24, -0.02); ctx.lineTo(0.33, -0.02); });
  const torso = (color: string, dx: number) => shape(ctx, color, () => {
    ctx.moveTo(-0.13 + dx, -0.14);
    ctx.bezierCurveTo(-0.18 + dx, -0.32, -0.12 + dx, -0.5, 0.0 + dx, -0.52);
    ctx.bezierCurveTo(0.12 + dx, -0.5, 0.13 + dx, -0.3, 0.12 + dx, -0.14);
  });
  torso(look.rim, 0.025);
  torso(look.shirt, 0);
  const head = (color: string, dx: number) => disc(ctx, color, 0.03 + dx, -0.63, 0.12, 0.125);
  head(look.rim, 0.022);
  head(look.skin, 0);
  disc(ctx, look.eye, 0.09, -0.645, 0.014);
  line(ctx, look.eye, 0.014, () => ctx.arc(0.09, -0.6, 0.035, 0.2, 1.5));
  shape(ctx, hatted ? look.hat : look.hair, () => {
    ctx.moveTo(0.11, -0.71);
    ctx.bezierCurveTo(0.08, -0.82, -0.12, -0.82, -0.11, -0.62);
    ctx.quadraticCurveTo(-0.1, -0.54, -0.04, -0.53);
    ctx.quadraticCurveTo(-0.05, -0.66, 0.11, -0.71);
  });
  if (hatted) disc(ctx, kit.pale, -0.03, -0.81, 0.04);
  if (prop === 'guitar') placed(ctx, 0.12, -0.3, 0.72, () => drawGuitar(ctx, kit, kit.wood), -0.3);
  if (prop === 'stick') {
    line(ctx, kit.woodDark, 0.022, () => { ctx.moveTo(0.16, -0.3); ctx.lineTo(0.62, -0.38); });
    line(ctx, kit.pale, 0.075, () => { ctx.moveTo(0.54, -0.37); ctx.lineTo(0.61, -0.38); });
    line(ctx, lerpColor(kit.wood, kit.lamp, 0.4), 0.014, () => { for (const x of [0.54, 0.58, 0.62]) { ctx.moveTo(x, -0.4); ctx.lineTo(x + 0.015, -0.34); } });
  }
  line(ctx, look.shirt, 0.075, () => { ctx.moveTo(-0.01, -0.44); ctx.lineTo(0.05, -0.3); ctx.lineTo(0.15, -0.31); });
  disc(ctx, look.skin, 0.18, -0.31, 0.037);
  if (prop === 'cup') box(ctx, kit.pale, 0.17, -0.38, 0.08, 0.09, 0.015);
  if (prop === 'book') poly(ctx, kit.pale, [[0.14, -0.39], [0.23, -0.35], [0.33, -0.41], [0.33, -0.3], [0.23, -0.24], [0.14, -0.28]]);
}

/** Behind the fire, lit from the front. */
function drawFrontSitter(ctx: Ctx, kit: Kit, look: Look, prop: Prop, hatted: boolean) {
  shape(ctx, look.trousers, () => { ctx.moveTo(-0.27, -0.02); ctx.quadraticCurveTo(-0.3, -0.2, -0.1, -0.2); ctx.lineTo(0.1, -0.2); ctx.quadraticCurveTo(0.3, -0.2, 0.27, -0.02); ctx.quadraticCurveTo(0, 0.05, -0.27, -0.02); });
  shape(ctx, look.shirt, () => { ctx.moveTo(-0.15, -0.12); ctx.bezierCurveTo(-0.19, -0.34, -0.13, -0.5, 0, -0.52); ctx.bezierCurveTo(0.13, -0.5, 0.19, -0.34, 0.15, -0.12); });
  shape(ctx, withAlpha(kit.lamp, 0.35), () => { ctx.moveTo(-0.08, -0.12); ctx.quadraticCurveTo(-0.1, -0.36, 0, -0.42); ctx.quadraticCurveTo(0.1, -0.36, 0.08, -0.12); });
  disc(ctx, look.hair, 0, -0.65, 0.135, 0.14);
  disc(ctx, look.skin, 0, -0.63, 0.115, 0.118);
  shape(ctx, hatted ? look.hat : look.hair, () => { ctx.moveTo(-0.13, -0.65); ctx.bezierCurveTo(-0.14, -0.84, 0.14, -0.84, 0.13, -0.65); ctx.quadraticCurveTo(0, -0.74, -0.13, -0.65); });
  if (hatted) disc(ctx, kit.pale, 0, -0.81, 0.042);
  for (const side of [-1, 1]) disc(ctx, look.eye, side * 0.045, -0.635, 0.014);
  line(ctx, look.eye, 0.014, () => ctx.arc(0, -0.61, 0.04, 0.35, Math.PI - 0.35));
  if (prop === 'guitar') placed(ctx, 0.02, -0.26, 0.76, () => drawGuitar(ctx, kit, kit.wood), -0.28);
  else if (prop === 'book') poly(ctx, kit.pale, [[-0.14, -0.33], [0, -0.28], [0.14, -0.33], [0.14, -0.18], [0, -0.13], [-0.14, -0.18]]);
  else if (prop === 'cup') box(ctx, kit.pale, -0.045, -0.33, 0.09, 0.1, 0.02);
  line(ctx, look.shirt, 0.07, () => { for (const side of [-1, 1]) { ctx.moveTo(side * 0.13, -0.42); ctx.lineTo(side * 0.17, -0.28); ctx.lineTo(side * 0.07, -0.24); } });
  for (const side of [-1, 1]) disc(ctx, look.skin, side * 0.055, -0.24, 0.034);
}

/** In front of the fire, seen from behind, with a glowing edge. */
function drawBackSitter(ctx: Ctx, kit: Kit, look: Look, hatted: boolean, pair: boolean) {
  const body = (color: string, grow: number) => {
    shape(ctx, color, () => { ctx.moveTo(-0.2 - grow, 0); ctx.bezierCurveTo(-0.22 - grow, -0.3, -0.16 - grow, -0.52 - grow, 0, -0.53 - grow); ctx.bezierCurveTo(0.16 + grow, -0.52 - grow, 0.22 + grow, -0.3, 0.2 + grow, 0); });
    disc(ctx, color, 0, -0.64, 0.125 + grow);
  };
  body(look.rim, 0.022);
  body(look.shirt, 0);
  disc(ctx, hatted ? look.hat : look.hair, 0, -0.64, 0.125);
  if (hatted) { disc(ctx, kit.pale, 0, -0.78, 0.042); line(ctx, kit.pale, 0.03, () => ctx.ellipse(0, -0.6, 0.12, 0.05, 0, 0.1, Math.PI - 0.1)); }
  else if (!pair) line(ctx, look.hair, 0.07, () => { ctx.moveTo(0.02, -0.56); ctx.quadraticCurveTo(0.05, -0.42, 0.0, -0.3); });
  line(ctx, withAlpha(look.eye, 0.35), 0.02, () => { ctx.moveTo(-0.12, -0.18); ctx.quadraticCurveTo(0, -0.12, 0.12, -0.18); });
}

function drawLyingDog(ctx: Ctx, kit: Kit, coat: string, rim: string) {
  const body = (color: string, dy: number) => {
    shape(ctx, color, () => { ctx.moveTo(-0.34, 0); ctx.bezierCurveTo(-0.42, -0.26, -0.1, -0.28, 0.1, -0.22); ctx.bezierCurveTo(0.22, -0.2, 0.24, -0.1, 0.24, 0); });
    disc(ctx, color, 0.25, -0.24 + dy, 0.12, 0.105);
    disc(ctx, color, 0.36, -0.2 + dy, 0.075, 0.055);
  };
  ctx.save();
  ctx.translate(0.016, -0.02);
  body(rim, 0);
  ctx.restore();
  body(coat, 0);
  line(ctx, coat, 0.06, () => { ctx.moveTo(-0.3, -0.04); ctx.quadraticCurveTo(-0.52, 0, -0.5, -0.16); ctx.moveTo(0.1, -0.02); ctx.lineTo(0.36, -0.02); });
  shape(ctx, lerpColor(coat, kit.ink, 0.45), () => ctx.ellipse(0.18, -0.24, 0.055, 0.1, 0.3, 0, TAU));
  disc(ctx, kit.ink, 0.425, -0.215, 0.022);
  disc(ctx, kit.ink, 0.29, -0.265, 0.015);
}

function drawFlames(ctx: Ctx, kit: Kit, own: readonly number[]) {
  for (const [i, angle] of [0.5, 2.2, 3.6, 5.2].entries()) line(ctx, i % 2 ? kit.wood : kit.woodDark, 0.12, () => { ctx.moveTo(Math.cos(angle) * 0.42, Math.sin(angle) * 0.15); ctx.lineTo(-Math.cos(angle) * 0.1, -0.12); });
  const flame = (color: string, s: number, sway: number) => shape(ctx, color, () => {
    ctx.moveTo(-0.34 * s, -0.04);
    ctx.bezierCurveTo(-0.46 * s, -0.36 * s, -0.24 * s, -0.5 * s, -0.24 * s + sway, -0.78 * s);
    ctx.bezierCurveTo(-0.1 * s, -0.62 * s, -0.08 * s, -0.7 * s, 0.04 * s + sway, -1.2 * s);
    ctx.bezierCurveTo(0.16 * s, -0.86 * s, 0.16 * s, -0.66 * s, 0.26 * s + sway, -0.72 * s);
    ctx.bezierCurveTo(0.3 * s, -0.44 * s, 0.44 * s, -0.34 * s, 0.32 * s, -0.04);
    ctx.quadraticCurveTo(0, 0.08, -0.34 * s, -0.04);
  });
  const sway = (own[0] - 0.5) * 0.16;
  flame(kit.ember, 1, sway);
  flame(kit.flame, 0.76, sway * 0.7);
  flame(lerpColor(kit.flame, kit.pale, 0.72), 0.44, sway * 0.4);
}

// ── Trees, one unit tall ────────────────────────────────────────────────────

/** Outline of a tree. Kinds: 0 and 1 firs, 2 round crown, 3 tall oval. */
function traceTree(ctx: Ctx, x: number, y: number, s: number, kind: number) {
  if (kind < 2) {
    const wide = kind === 0 ? 0.27 : 0.21;
    const tiers = kind === 0 ? 4 : 5;
    ctx.moveTo(x, y - s);
    for (const side of [1, -1]) {
      for (let k = 0; k < tiers; k++) {
        const i = side === 1 ? k : tiers - 1 - k;
        const [top, low] = [-1 + (i / tiers) * 0.84, -1 + ((i + 1) / tiers) * 0.88];
        const w = wide * (0.34 + (0.66 * (i + 1)) / tiers);
        if (side === 1) {
          ctx.quadraticCurveTo(x + w * 0.42 * s, y + mix(top, low, 0.75) * s, x + w * s, y + low * s);
          ctx.lineTo(x + w * 0.42 * s, y + (low - 0.012) * s);
        } else {
          if (k === 0) ctx.lineTo(x - w * 0.42 * s, y + (low - 0.012) * s);
          else ctx.lineTo(x - w * 0.42 * s, y + (low - 0.012) * s);
          ctx.lineTo(x - w * s, y + low * s);
          ctx.quadraticCurveTo(x - w * 0.42 * s, y + mix(top, low, 0.75) * s, i === 0 ? x : x - wide * (0.34 + (0.66 * i) / tiers) * 0.42 * s, y + (i === 0 ? -1 : top + (i / tiers) * 0.04) * s);
        }
      }
    }
    ctx.closePath();
  } else if (kind === 2) {
    for (const [dx, dy, r] of [[-0.15, -0.5, 0.17], [0.15, -0.52, 0.17], [0, -0.74, 0.2], [0, -0.5, 0.19]]) {
      ctx.moveTo(x + (dx + r) * s, y + dy * s);
      ctx.arc(x + dx * s, y + dy * s, r * s, 0, TAU);
    }
  } else {
    ctx.moveTo(x + 0.17 * s, y - 0.56 * s);
    ctx.ellipse(x, y - 0.56 * s, 0.17 * s, 0.4 * s, 0, 0, TAU);
  }
}

function drawTree(ctx: Ctx, kit: Kit, x: number, y: number, s: number, kind: number, color: string, warm: number) {
  disc(ctx, withAlpha(kit.ink, 0.4), x, y, s * 0.2, s * 0.05);
  box(ctx, kit.trunk, x - s * 0.028, y - s * 0.34, s * 0.056, s * 0.35);
  if (warm !== 0) shape(ctx, kit.leafLit, () => traceTree(ctx, x + warm * s * 0.022, y, s, kind));
  shape(ctx, color, () => traceTree(ctx, x, y, s, kind));
  if (kind < 2) line(ctx, withAlpha(kit.ink, 0.3), s * 0.014, () => { for (const h of [0.72, 0.5, 0.28]) { ctx.moveTo(x - (1 - h) * 0.12 * s, y - (h - 0.03) * s); ctx.quadraticCurveTo(x, y - h * s, x + (1 - h) * 0.12 * s, y - (h - 0.03) * s); } });
  else line(ctx, withAlpha(kit.ink, 0.3), s * 0.014, () => { ctx.moveTo(x, y - s * 0.3); ctx.lineTo(x, y - s * 0.66); ctx.moveTo(x, y - s * 0.42); ctx.lineTo(x + s * 0.07, y - s * 0.54); ctx.moveTo(x, y - s * 0.5); ctx.lineTo(x - s * 0.07, y - s * 0.62); });
}

// scheme-mode: semantic — the darkest colours are the night forest, warm ones the fires, all others tents and jackets
export const campfireTentCircles: PatternGenerator = {
  name: 'campfire-tent-circles',
  displayName: 'Campfire Tent Circles',
  description:
    'Night camps in a dark forest: glowing tents with shadow figures inside, friends around the campfire with guitars, bread on sticks and a dog, rising sparks and huge friendly shadows on the trees. Camping, summer night, outdoor.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const campSize = getParam(options, paramDefs, 'campSize');
    const fires = getParam(options, paramDefs, 'fires');
    const forest = getParam(options, paramDefs, 'forest');
    // Softened, so that the finest setting still shows people by a fire.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.75;
    const unit = Math.min(width, height) / getOversampleScale(options) / granularity;
    const place = forkPlaces(rand);
    const whole = forkRand(rand);
    const [shift, tone, slide] = [Math.floor(whole() * 60), Math.floor(whole() * 7), whole()];

    // ── Colours ──
    const light = (color: string) => contrastRatio(color, '#000000');
    const byLight = [bg, ...fgColors].sort((p, q) => light(q) - light(p));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = byLight.filter((color) => color !== pale && color !== ink);
    const colors = found.length > 0 ? found : [0.35, 0.55, 0.75].map((t) => lerpColor(ink, pale, t));
    const warmth = hasWarmth(colors);
    const [red, green] = [nearestHue(colors, 12), nearestHue(colors, 135)];
    // Without a warm colour the fires are the palest thing in the wood.
    const amber = found.length === 0 ? lerpColor(ink, pale, 0.9) : warmth ? nearestHue(colors, 44) : lerpColor(nearestHue(colors, 44), pale, 0.72);
    const ground = lerpColor(ink, green, 0.2);
    const strong = colors.filter((color) => contrastRatio(color, ground) >= 1.5);
    const wood = warmth ? lerpColor(nearestHue(colors, 26), ink, 0.42) : lerpColor(ink, pale, 0.42);
    const kit: Kit = {
      ink,
      pale,
      ground,
      night: lerpColor(ink, green, 0.08),
      leaf: lerpColor(ink, green, 0.46),
      leafDark: lerpColor(ink, green, 0.3),
      leafLit: lerpColor(lerpColor(green, amber, 0.5), ink, 0.12),
      trunk: lerpColor(ink, wood, 0.4),
      lamp: lerpColor(amber, pale, 0.3),
      flame: lerpColor(amber, pale, 0.12),
      ember: contrastingColor(amber, [red, lerpColor(amber, ink, 0.35)], 1.2),
      wood,
      woodDark: lerpColor(wood, ink, 0.35),
      stone: lerpColor(pale, ink, 0.5),
      skins: warmth ? ['#f0c4a0', '#d29a70', '#a56b47', '#7c4c33'] : [lerpColor(pale, ink, 0.1), lerpColor(pale, ink, 0.25)],
      hairs: warmth ? [ink, lerpColor(ink, wood, 0.6), lerpColor(amber, ink, 0.3)] : [ink, lerpColor(ink, pale, 0.25)],
      brights: strong.length > 0 ? strong : [lerpColor(ink, pale, 0.6)],
    };
    const treeTones = [kit.leaf, kit.leafDark, lerpColor(kit.leaf, nearestHue(colors, 200), 0.25), lerpColor(ink, green, 0.38)];

    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);

    // ── Where the camps are: staggered rows, each nudged a little ──
    const [stepX, stepY] = [1.0, 0.6];
    interface Camp { x: number; y: number; rx: number; ry: number; big: boolean; number: number; own: number[]; rand: Rand; }
    const camps: Camp[] = [];
    const [reachX, reachY] = [Math.ceil(width / 2 / unit / stepX) + 2, Math.ceil(height / 2 / unit / stepY) + 2];
    for (let j = -reachY; j <= reachY; j++) {
      for (let i = -reachX; i <= reachX; i++) {
        const base = place(0, j, i);
        const own = rolls(base, 24);
        const x = (i + slide - 0.5 + (modulo(j, 2) - 0.5) * 0.5 + (own[0] - 0.5) * 0.14) * stepX;
        const y = (j + 0.12 + (own[1] - 0.5) * 0.12) * stepY;
        const r = 0.34 * campSize * mix(0.92, 1.05, own[2]);
        camps.push({ x, y, rx: r, ry: r * 0.5, big: true, number: i + j * 3 + shift, own, rand: base });
        // Between two large camps, a quiet one with a single tent
        const small = 0.13 * campSize * mix(0.92, 1.05, own[3]);
        camps.push({ x: x + stepX * 0.5, y: y - 0.02 + (own[4] - 0.5) * 0.06, rx: small, ry: small * 0.5, big: false, number: i * 2 + j + shift, own: rolls(place(1, j, i), 24), rand: base });
      }
    }
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const seen = camps.filter(({ x, y, rx }) => Math.abs(x) < halfX + rx * 1.6 && Math.abs(y) < halfY + rx * 1.6);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    // Forest floor: tufts, stones, mushrooms
    const floor = 0.085;
    for (let j = Math.floor(-halfY / floor) - 1; j <= halfY / floor + 1; j++) {
      for (let i = Math.floor(-halfX / floor) - 1; i <= halfX / floor + 1; i++) {
        const own = rolls(place(2, j, i), 4);
        const [x, y] = [(i + own[0]) * floor, (j + own[1]) * floor];
        if (own[2] < 0.5) line(ctx, kit.leafDark, 0.005, () => { for (const d of [-1, 0, 1]) { ctx.moveTo(x + d * 0.005, y); ctx.lineTo(x + d * 0.013, y - 0.02 + Math.abs(d) * 0.005); } });
        else if (own[2] < 0.58) {
          line(ctx, kit.stone, 0.008, () => { ctx.moveTo(x, y); ctx.lineTo(x, y - 0.014); });
          shape(ctx, bright(kit, own[3] * 7), () => ctx.arc(x, y - 0.013, 0.013, Math.PI, TAU));
        } else if (own[2] < 0.66) disc(ctx, lerpColor(ground, kit.stone, 0.4), x, y, 0.014, 0.008);
      }
    }

    // Pools of light, in steps
    for (const [grow, amount] of [[1.32, 0.1], [1.14, 0.24], [0.94, 0.42], [0.62, 0.64], [0.34, 0.86]]) {
      const color = lerpColor(ground, lerpColor(kit.lamp, amber, 0.35), amount * mix(0.72, 1, fires));
      for (const { x, y, rx, ry, big } of seen) disc(ctx, color, x, y, rx * grow * (big ? 1 : 0.9), ry * grow * (big ? 1 : 0.9));
    }

    interface Item { y: number; draw: () => void; }
    const items: Item[] = [];
    const lookOf = (own: readonly number[], at: number): Look => {
      const skin = pick(kit.skins, own[at]);
      const shirt = contrastingColor(skin, [bright(kit, own[at + 1] * 7), ...kit.brights, ink], 1.5);
      return {
        skin,
        hair: contrastingColor(skin, [pick(kit.hairs, own[at + 2]), ink, pale], 1.6),
        shirt,
        trousers: contrastingColor(shirt, [lerpColor(nearestHue(colors, 220), ink, 0.45), ink, pale], 1.3),
        hat: contrastingColor(skin, [bright(kit, own[at + 3] * 7 + 2), shirt], 1.35),
        rim: lerpColor(kit.lamp, pale, 0.2),
        eye: contrastingColor(skin, [ink, pale], 2),
      };
    };

    for (const camp of seen) {
      const { x, y, rx, ry, big, number, own } = camp;
      const s = rx / 0.34;
      if (big) {
        // Lit wall of trees behind the camp, with the giants on it
        const wall: { x: number; y: number; s: number; kind: number }[] = [];
        const roll = rolls(place(3, number, Math.round(y * 50)), 44);
        for (let k = 0; k < 13; k++) {
          const angle = Math.PI * (1.03 + (k / 12) * 0.94) + (roll[k] - 0.5) * 0.06;
          wall.push({ x: x + Math.cos(angle) * rx * 1.12, y: y + Math.sin(angle) * ry * 1.02, s: s * mix(0.23, 0.3, roll[k + 13]) * (0.78 + 0.28 * Math.abs(Math.sin(angle))), kind: Math.floor(roll[k + 26] * 4) });
        }
        // A second line of trees closes the gaps, so the giants stay whole
        for (let k = 0; k < 9; k++) wall.push({ x: x + (k - 4) * rx * 0.235, y: y - ry * mix(1.12, 1.0, Math.abs(k - 4) / 4), s: s * mix(0.27, 0.32, roll[k + 3]) * (1 - Math.abs(k - 4) * 0.045), kind: 2 + (k % 2) });
        wall.sort((p, q) => p.y - q.y);
        items.push({ y: y - ry * 0.98, draw: () => {
          for (const tree of wall) {
            const near = 1 - Math.abs(tree.x - x) / rx / 1.12;
            const color = lerpColor(kit.leaf, kit.leafLit, 0.42 + near * 0.4);
            drawTree(ctx, kit, tree.x, tree.y, tree.s, tree.kind, color, tree.x < x ? 1 : -1);
          }
          ctx.save();
          ctx.beginPath();
          for (const tree of wall) traceTree(ctx, tree.x, tree.y, tree.s, tree.kind);
          ctx.clip();
          for (const k of [0, 1, 2]) {
            const tall = s * mix(0.25, 0.28, roll[40 + (k % 3)]);
            placed(ctx, x + (k - 1) * rx * 0.62 + (roll[k + 36] - 0.5) * 0.04, y - ry * 0.98 + 0.01, tall, () => GIANTS[modulo(number + k, 3)](ctx, withAlpha(lerpColor(ink, green, 0.12), 0.86)), 0, k === 2 ? -1 : 1);
          }
          ctx.restore();
        } });
      }

      const clothOf = (at: number): Cloth => {
        const main = bright(kit, number + tone + at);
        return {
          main,
          mark: contrastingColor(main, [bright(kit, number + tone + at + 2), bright(kit, number + at + 1), pale, ink], 1.3),
          glow: lerpColor(kit.lamp, pale, 0.45),
          edge: lerpColor(main, ink, 0.3),
          line: lerpColor(ink, main, 0.15),
          print: modulo(number + at * 2, 5),
          figure: SLEEPERS[modulo(number + at * 3, SLEEPERS.length)],
        };
      };
      // Long shadow on the ground, away from the fire
      const shadow = (px: number, py: number, w: number, long: number) => {
        const [dx, dy] = [px - x, (py - y) * 2];
        const far = Math.hypot(dx, dy) || 1;
        const [ex, ey] = [px + (dx / far) * long, py + (dy / far) * long * 0.5];
        shape(ctx, withAlpha(ink, 0.5), () => {
          const [nx, ny] = [(-dy / far) * w, (dx / far) * w * 0.5];
          ctx.moveTo(px + nx * 0.7, py + ny * 0.7);
          ctx.lineTo(ex + nx, ey + ny);
          ctx.quadraticCurveTo(ex + (dx / far) * w, ey + (dy / far) * w * 0.5, ex - nx, ey - ny);
          ctx.lineTo(px - nx * 0.7, py - ny * 0.7);
        });
      };

      if (!big) {
        const tentS = rx * 0.7;
        items.push({ y: y + ry * 0.1, draw: () => placed(ctx, x - rx * 0.12, y + ry * 0.1, tentS, () => TENTS[modulo(number, 4)](ctx, clothOf(0), kit), 0, own[0] < 0.5 ? 1 : -1) });
        items.push({ y: y + ry * 0.9, draw: () => {
          const [lx, ly] = [x + rx * 0.62, y + ry * 0.55];
          if (own[1] < fires) {
            placed(ctx, lx, ly, rx * 0.3, () => drawFlames(ctx, kit, own));
          } else {
            box(ctx, ink, lx - 0.012, ly - 0.036, 0.024, 0.036, 0.004);
            box(ctx, kit.lamp, lx - 0.008, ly - 0.03, 0.016, 0.022, 0.003);
          }
          placed(ctx, x + rx * 0.02, y + ry * 0.92, rx * 0.72, () => (own[2] < 0.5 ? drawLyingDog(ctx, kit, wood, kit.lamp) : drawSideSitter(ctx, kit, lookOf(own, 6), pick(PROPS, own[3]), own[4] < 0.5)));
        } });
        continue;
      }

      const fireS = s * mix(0.075, 0.118, fires) * mix(0.92, 1.08, own[5]);
      // Tents behind and beside the fire
      const tents: [number, number, number][] = [[-0.62, -0.42, 0.105], [0.6, -0.46, 0.108], [own[6] < 0.5 ? -0.02 : 0.05, -0.8, 0.088]];
      tents.forEach(([tx, ty, ts], k) => {
        const [px, py, size] = [x + tx * rx, y + ty * ry, s * ts * mix(0.94, 1.08, own[7 + k])];
        const kind = modulo(number * 2 + k * 2 + tone, TENTS.length);
        items.push({ y: py, draw: () => {
          shadow(px, py, size * 0.7, size * 0.9);
          placed(ctx, px, py, size, () => TENTS[kind](ctx, clothOf(k + 1), kit), 0, tx < 0 ? 1 : -1);
        } });
      });

      // String lights from tent to tent
      items.push({ y: y - ry * 0.2, draw: () => {
        const [ax, bx, top] = [x - rx * 0.6, x + rx * 0.58, y - ry * 0.44 - s * 0.13];
        line(ctx, withAlpha(ink, 0.8), 0.003, () => { ctx.moveTo(ax, top); ctx.quadraticCurveTo(x, top + s * 0.06, bx, top); });
        for (let k = 1; k < 12; k++) {
          const t = k / 12;
          disc(ctx, k % 3 === 0 ? bright(kit, k + number) : kit.lamp, mix(ax, bx, t), top + s * 0.12 * t * (1 - t), s * 0.0058);
        }
      } });

      // Friends round the fire
      const size = s * 0.122;
      const seats: [number, 'side' | 'front' | 'back', number][] = [[Math.PI * 1.02, 'side', 1], [Math.PI * 1.36, 'front', 1], [Math.PI * 1.66, 'front', 1], [Math.PI * 1.98, 'side', -1], [Math.PI * 0.27, 'back', 1], [Math.PI * 0.72, 'back', 1]];
      const absent = Math.floor(own[10] * 6);
      const dogAt = modulo(absent + 2 + Math.floor(own[11] * 3), 6);
      const guitarist = modulo(absent + 1, 4);
      seats.forEach(([angle, view, face], k) => {
        if (k === absent && own[12] < 0.55) return;
        const [px, py] = [x + Math.cos(angle) * rx * 0.47, y + Math.sin(angle) * ry * 0.56 + (view === 'back' ? ry * 0.14 : 0)];
        const people = rolls(place(4, number, k, Math.round(y * 50)), 6);
        const look = lookOf(people, 0);
        items.push({ y: py, draw: () => {
          shadow(px, py, size * 0.2, size * 0.95);
          if (k === dogAt && view !== 'front') return placed(ctx, px, py, size * 1.05, () => drawLyingDog(ctx, kit, people[1] < 0.5 ? wood : lerpColor(pale, wood, 0.2), look.rim), 0, face);
          // Log to sit on
          if (view === 'side') placed(ctx, px, py, size, () => { box(ctx, kit.woodDark, -0.26, -0.15, 0.36, 0.17, 0.08); disc(ctx, kit.wood, 0.08, -0.065, 0.05, 0.08); }, 0, face);
          if (view === 'back') placed(ctx, px, py, size, () => { box(ctx, kit.woodDark, -0.34, -0.06, 0.68, 0.13, 0.06); disc(ctx, kit.wood, 0.33, 0.005, 0.04, 0.062); });
          const prop = k === guitarist ? 'guitar' : pick(PROPS, people[4]);
          placed(ctx, px, py - (view === 'back' ? size * 0.03 : 0), size, () => {
            if (view === 'side') drawSideSitter(ctx, kit, look, prop, people[5] < 0.4);
            else if (view === 'front') drawFrontSitter(ctx, kit, look, prop, people[5] < 0.4);
            else drawBackSitter(ctx, kit, look, people[5] < 0.45, k === 5);
          }, 0, view === 'back' ? 1 : face);
        } });
      });

      // Fire with its ring of stones, kettle and sparks
      items.push({ y: y + ry * 0.02, draw: () => {
        for (let k = 0; k < 11; k++) {
          const angle = (k / 11) * TAU + 0.2;
          disc(ctx, k % 2 ? kit.stone : lerpColor(kit.stone, ink, 0.3), x + Math.cos(angle) * fireS * 0.68, y + Math.sin(angle) * fireS * 0.27, fireS * 0.13, fireS * 0.09);
        }
        placed(ctx, x, y + fireS * 0.06, fireS, () => drawFlames(ctx, kit, own));
        if (own[13] < 0.5) {
          line(ctx, kit.woodDark, 0.0055, () => { for (const side of [-0.95, 0.15, 0.95]) { ctx.moveTo(x, y - fireS * 1.78); ctx.lineTo(x + side * fireS, y + fireS * (side === 0.15 ? 0.3 : 0.14)); } });
          line(ctx, ink, 0.004, () => { ctx.moveTo(x, y - fireS * 1.76); ctx.lineTo(x, y - fireS * 1.36); });
          shape(ctx, kit.stone, () => ctx.roundRect(x - fireS * 0.24, y - fireS * 1.36, fireS * 0.48, fireS * 0.36, fireS * 0.12));
          line(ctx, kit.stone, fireS * 0.07, () => { ctx.moveTo(x + fireS * 0.22, y - fireS * 1.12); ctx.lineTo(x + fireS * 0.38, y - fireS * 1.32); });
        }
      } });
      items.push({ y: y + ry * 1.0, draw: () => {
        const halo = ctx.createRadialGradient(x, y - fireS * 0.4, 0, x, y - fireS * 0.4, rx * 0.95);
        halo.addColorStop(0, withAlpha(kit.lamp, 0.34 * fires + 0.1));
        halo.addColorStop(0.45, withAlpha(kit.lamp, 0.1));
        halo.addColorStop(1, withAlpha(kit.lamp, 0));
        disc(ctx, halo, x, y - fireS * 0.4, rx * 0.95);
        const sparks = rolls(place(5, number, Math.round(y * 50)), 60);
        for (let k = 0; k < 20; k++) {
          if (sparks[k] > 0.35 + fires * 0.65) continue;
          const t = (k + sparks[k + 20]) / 20;
          const px = x + Math.sin(t * 5 + own[14] * 6) * 0.03 * t * 2 + (sparks[k + 40] - 0.5) * 0.09 * (0.4 + t);
          disc(ctx, k % 3 === 0 ? kit.ember : kit.flame, px, y - fireS * 1.1 - t * 0.27 * s, mix(0.0052, 0.0022, t));
        }
      } });
    }

    // ── The forest between the camps ──
    const step = 0.105;
    for (let j = Math.floor(-halfY / step) - 1; j <= (halfY + 0.32) / step + 1; j++) {
      for (let i = Math.floor(-halfX / step) - 2; i <= halfX / step + 2; i++) {
        const own = rolls(place(6, j, i), 8);
        const [tx, ty] = [(i + (modulo(j, 2) - 0.5) * 0.5 + (own[0] - 0.5) * 0.7) * step, (j + (own[1] - 0.5) * 0.7) * step];
        if (own[2] > 0.1 + forest * 0.9) continue;
        let tall = mix(0.17, 0.27, own[3]);
        let warm = 0;
        let blocked = false;
        let glow = 0;
        for (const { x, y, rx, ry, big } of seen) {
          const [dx, dy] = [(tx - x) / rx, (ty - y) / ry];
          const far = Math.hypot(dx, dy);
          if (far < (big ? 1.16 : 1.25)) blocked = true;
          // Nothing tall in front of a camp
          const below = ty - (y + ry * (big ? 0.86 : 1));
          if (below > 0 && Math.abs(dx) < 1.02) tall = Math.min(tall, below * 0.95 + (Math.abs(dx) > 0.8 ? 0.08 : 0));
          if (far < 1.9 && Math.abs(dx) > 0.35) { warm = dx > 0 ? -1 : 1; glow = Math.max(glow, 1.9 - far); }
        }
        if (blocked || tall < 0.055) continue;
        const color = lerpColor(treeTones[Math.floor(own[4] * treeTones.length)], kit.leafLit, glow * 0.12);
        const kind = tall < 0.12 ? 2 : Math.floor(own[5] * 4);
        items.push({ y: ty, draw: () => {
          drawTree(ctx, kit, tx, ty, tall, kind, color, warm);
          // Someone is awake
          if (own[6] < 0.07 && tall > 0.18) for (const side of [-1, 1]) {
            disc(ctx, kit.lamp, tx + side * 0.0095, ty - tall * 0.5, 0.0078);
            disc(ctx, ink, tx + side * 0.0095, ty - tall * 0.5, 0.0035);
          }
        } });
        if (own[7] < 0.12) items.push({ y: ty + 0.3, draw: () => { disc(ctx, withAlpha(kit.lamp, 0.25), tx + 0.04, ty - 0.02, 0.012); disc(ctx, kit.lamp, tx + 0.04, ty - 0.02, 0.0042); } });
      }
    }
    items.sort((p, q) => p.y - q.y);
    for (const { draw } of items) draw();
    ctx.restore();
  },
};
