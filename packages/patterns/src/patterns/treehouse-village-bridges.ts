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
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, pictureTest, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'trunkSize', label: 'Trunk Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'houses', label: 'Houses', min: 0.5, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'bridges', label: 'Bridges', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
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
  bark: string;
  barkDark: string;
  barkLight: string;
  plank: string;
  plankDark: string;
  rope: string;
  leaf: string;
  leafDark: string;
  leafLight: string;
  lamp: string;
  glow: string;
  coat: string;
  skins: readonly string[];
  brights: readonly string[];
}

const bright = (kit: Kit, index: number) => kit.brights[modulo(Math.floor(index), kit.brights.length)];

/** Colours of one house */
interface Paint {
  wall: string;
  roof: string;
  trim: string;
  door: string;
}

// ── Windows and doors ───────────────────────────────────────────────────────

function pane(ctx: Ctx, kit: Kit, x: number, y: number, r: number, kind: number) {
  const trace = (s: number) => {
    if (kind === 0) ctx.ellipse(x, y, s, s, 0, 0, TAU);
    else if (kind === 1) ctx.roundRect(x - s * 0.8, y - s, s * 1.6, s * 2, [s * 0.8, s * 0.8, 0, 0]);
    else ctx.roundRect(x - s * 0.85, y - s * 0.95, s * 1.7, s * 1.9, s * 0.1);
  };
  shape(ctx, kit.plankDark, () => trace(r + 0.065));
  shape(ctx, kit.glow, () => trace(r));
  line(ctx, kit.plankDark, 0.05, () => { ctx.moveTo(x, y - r); ctx.lineTo(x, y + r); ctx.moveTo(x - r * 0.85, y); ctx.lineTo(x + r * 0.85, y); }, 'butt');
}

function door(ctx: Ctx, kit: Kit, x: number, w: number, h: number, color: string) {
  const r = w / 2;
  box(ctx, kit.plankDark, x - r - 0.06, -h - 0.06, w + 0.12, h + 0.06, [r + 0.06, r + 0.06, 0, 0]);
  box(ctx, color, x - r, -h, w, h, [r, r, 0, 0]);
  line(ctx, withAlpha(kit.ink, 0.25), 0.03, () => { for (const t of [-0.33, 0.33]) { ctx.moveTo(x + r * t, -h + r * 0.35); ctx.lineTo(x + r * t, 0); } }, 'butt');
  disc(ctx, kit.lamp, x + r * 0.6, -h * 0.45, 0.045);
}

function chimney(ctx: Ctx, kit: Kit, x: number, y: number, h: number) {
  box(ctx, kit.barkLight, x - 0.11, y - h, 0.22, h);
  box(ctx, kit.barkDark, x - 0.16, y - h - 0.07, 0.32, 0.1, 0.02);
  for (const [dx, dy, r] of [[0.06, 0.24, 0.1], [0.2, 0.44, 0.14], [0.16, 0.7, 0.11]]) disc(ctx, withAlpha(kit.pale, 0.62), x + dx, y - h - dy, r);
}

/** Rows of shingles inside a roof outline. */
function shingles(ctx: Ctx, kit: Kit, trace: () => void, color: string, top: number, bottom: number, left: number, right: number) {
  shape(ctx, color, trace);
  ctx.save();
  ctx.beginPath();
  trace();
  ctx.clip();
  const step = 0.21;
  line(ctx, withAlpha(kit.ink, 0.26), 0.035, () => {
    for (let row = 0, y = top; y < bottom; row++, y += step * 0.82) for (let x = left + (row % 2) * step * 0.5; x < right; x += step) { ctx.moveTo(x + step, y); ctx.arc(x + step / 2, y, step / 2, 0, Math.PI); }
  }, 'butt');
  ctx.restore();
}

// ── Houses. They stand on y = 0, are about 2 wide and up to 2.5 high. ───────

type House = (ctx: Ctx, kit: Kit, paint: Paint) => void;

const HOUSES: readonly House[] = [
  // Round barrel
  (ctx, kit, p) => {
    chimney(ctx, kit, 0.55, -1.6, 0.42);
    disc(ctx, kit.plankDark, 0, -0.96, 1.04);
    disc(ctx, p.wall, 0, -0.96, 0.95);
    line(ctx, withAlpha(kit.ink, 0.18), 0.03, () => { for (const y of [-1.62, -1.29, -0.96, -0.63, -0.3]) { const w = Math.sqrt(Math.max(0, 0.9 - (y + 0.96) ** 2)); ctx.moveTo(-w, y); ctx.lineTo(w, y); } }, 'butt');
    line(ctx, p.trim, 0.09, () => ctx.arc(0, -0.96, 0.99, 0, TAU));
    door(ctx, kit, -0.32, 0.56, 0.95, p.door);
    pane(ctx, kit, 0.4, -0.86, 0.25, 0);
    pane(ctx, kit, 0, -1.52, 0.18, 0);
  },
  // Crooked house with a bent hat
  (ctx, kit, p) => {
    poly(ctx, p.wall, [[-0.74, 0], [-0.9, -1.15], [0.62, -1.25], [0.8, 0]]);
    line(ctx, kit.plankDark, 0.07, () => { ctx.moveTo(-0.9, -1.15); ctx.lineTo(-0.74, 0); ctx.moveTo(0.62, -1.25); ctx.lineTo(0.8, 0); ctx.moveTo(-0.82, -0.6); ctx.lineTo(0.7, -0.66); }, 'butt');
    shingles(ctx, kit, () => { ctx.moveTo(-1.16, -1.04); ctx.quadraticCurveTo(-0.5, -1.5, -0.32, -2.1); ctx.quadraticCurveTo(-0.16, -2.6, 0.5, -2.5); ctx.quadraticCurveTo(0.14, -2.3, 0.22, -1.96); ctx.quadraticCurveTo(0.4, -1.45, 0.98, -1.16); ctx.quadraticCurveTo(-0.1, -1.36, -1.16, -1.04); }, p.roof, -2.6, -1, -1.2, 1);
    disc(ctx, kit.lamp, 0.52, -2.44, 0.09);
    door(ctx, kit, 0.34, 0.46, 0.78, p.door);
    ctx.save(); ctx.translate(-0.36, -0.62); ctx.rotate(-0.1); pane(ctx, kit, 0, 0, 0.25, 2); ctx.restore();
    pane(ctx, kit, 0.0, -1.66, 0.15, 0);
  },
  // Mushroom
  (ctx, kit, p) => {
    shape(ctx, kit.pale, () => { ctx.moveTo(-0.62, 0); ctx.quadraticCurveTo(-0.42, -0.7, -0.5, -1.3); ctx.lineTo(0.5, -1.3); ctx.quadraticCurveTo(0.42, -0.7, 0.62, 0); });
    shape(ctx, withAlpha(kit.ink, 0.14), () => { ctx.moveTo(0.2, 0); ctx.quadraticCurveTo(0.26, -0.7, 0.24, -1.3); ctx.lineTo(0.5, -1.3); ctx.quadraticCurveTo(0.42, -0.7, 0.62, 0); });
    shape(ctx, withAlpha(kit.ink, 0.3), () => ctx.ellipse(0, -1.12, 0.92, 0.16, 0, 0, TAU));
    const cap = () => { ctx.moveTo(-1.16, -1.1); ctx.bezierCurveTo(-1.1, -2.65, 1.1, -2.65, 1.16, -1.1); ctx.quadraticCurveTo(0, -1.42, -1.16, -1.1); };
    shape(ctx, p.roof, cap);
    ctx.save(); ctx.beginPath(); cap(); ctx.clip();
    for (const [x, y, r] of [[-0.66, -1.5, 0.2], [0.02, -1.98, 0.24], [0.7, -1.56, 0.18], [-0.24, -1.44, 0.1], [0.4, -1.4, 0.09], [-0.5, -2.02, 0.1]]) disc(ctx, kit.pale, x, y, r, r * 0.86);
    ctx.restore();
    door(ctx, kit, -0.14, 0.44, 0.74, p.door);
    pane(ctx, kit, 0.3, -0.8, 0.13, 0);
  },
  // Acorn
  (ctx, kit, p) => {
    shape(ctx, p.wall, () => { ctx.moveTo(-0.86, -1.25); ctx.bezierCurveTo(-0.92, -0.5, -0.55, 0, 0, 0); ctx.bezierCurveTo(0.55, 0, 0.92, -0.5, 0.86, -1.25); });
    shape(ctx, withAlpha(kit.ink, 0.13), () => { ctx.moveTo(0.42, -1.25); ctx.quadraticCurveTo(0.46, -0.4, 0.1, 0); ctx.bezierCurveTo(0.6, -0.04, 0.92, -0.5, 0.86, -1.25); });
    line(ctx, kit.barkDark, 0.14, () => { ctx.moveTo(0, -2.0); ctx.quadraticCurveTo(0.02, -2.3, 0.2, -2.42); });
    shingles(ctx, kit, () => { ctx.moveTo(-1.02, -1.2); ctx.bezierCurveTo(-1.02, -2.3, 1.02, -2.3, 1.02, -1.2); ctx.quadraticCurveTo(0, -0.98, -1.02, -1.2); }, p.roof, -2.1, -1, -1.1, 1.1);
    door(ctx, kit, 0.05, 0.42, 0.74, p.door);
    pane(ctx, kit, -0.44, -0.74, 0.16, 0);
    pane(ctx, kit, 0.5, -0.8, 0.14, 0);
  },
  // Upturned boat
  (ctx, kit, p) => {
    box(ctx, p.wall, -0.86, -0.92, 1.72, 0.92);
    line(ctx, withAlpha(kit.ink, 0.2), 0.03, () => { for (const x of [-0.6, -0.3, 0, 0.3, 0.6]) { ctx.moveTo(x, -0.9); ctx.lineTo(x, 0); } }, 'butt');
    const hull = () => { ctx.moveTo(-1.28, -0.8); ctx.bezierCurveTo(-1.0, -1.9, -0.4, -2.05, 0.2, -2.0); ctx.bezierCurveTo(0.8, -1.94, 1.1, -1.4, 1.22, -0.8); };
    shape(ctx, p.roof, hull);
    ctx.save(); ctx.beginPath(); hull(); ctx.clip();
    line(ctx, kit.pale, 0.12, () => { ctx.moveTo(-1.4, -1.0); ctx.lineTo(1.4, -1.0); });
    line(ctx, withAlpha(kit.ink, 0.25), 0.03, () => { for (const k of [0.35, 0.62, 0.86]) { ctx.moveTo(-1.28 * k - 0.1, -2.2); ctx.quadraticCurveTo(-1.28 * k * 1.3, -1.4, -1.28 * k, -0.8); ctx.moveTo(1.22 * k, -2.2); ctx.quadraticCurveTo(1.22 * k * 1.25, -1.4, 1.22 * k, -0.8); } });
    ctx.restore();
    line(ctx, kit.plankDark, 0.09, () => { ctx.moveTo(-1.3, -0.8); ctx.lineTo(1.25, -0.8); });
    line(ctx, kit.plankDark, 0.07, () => { ctx.moveTo(-0.9, -1.72); ctx.quadraticCurveTo(-1.2, -2.0, -1.12, -2.3); });
    pane(ctx, kit, -0.4, -1.42, 0.19, 0);
    pane(ctx, kit, 0.4, -1.42, 0.19, 0);
    door(ctx, kit, 0.36, 0.44, 0.7, p.door);
    pane(ctx, kit, -0.36, -0.42, 0.19, 2);
  },
  // Straw beehive
  (ctx, kit, p) => {
    const tiers: readonly (readonly [number, number])[] = [[0.92, -0.24], [0.98, -0.62], [0.9, -1.0], [0.74, -1.36], [0.52, -1.68], [0.28, -1.94]];
    tiers.forEach(([w, y], i) => { box(ctx, i % 2 ? p.roof : lerpColor(p.roof, kit.pale, 0.25), -w, y - 0.22, w * 2, 0.46, 0.2); });
    line(ctx, withAlpha(kit.ink, 0.2), 0.03, () => tiers.forEach(([w, y]) => { for (let x = -w + 0.18; x < w - 0.1; x += 0.2) { ctx.moveTo(x, y - 0.14); ctx.lineTo(x + 0.07, y + 0.12); } }));
    disc(ctx, p.trim, 0, -2.2, 0.1);
    door(ctx, kit, -0.02, 0.52, 0.82, p.door);
    pane(ctx, kit, 0, -1.4, 0.19, 0);
    pane(ctx, kit, 0.62, -0.62, 0.14, 0);
    pane(ctx, kit, -0.62, -0.62, 0.14, 0);
  },
  // Log cabin with a balcony
  (ctx, kit, p) => {
    chimney(ctx, kit, -0.58, -1.5, 0.62);
    for (let i = 0; i < 6; i++) { box(ctx, i % 2 ? p.wall : lerpColor(p.wall, kit.ink, 0.1), -0.86, -0.22 - i * 0.21, 1.72, 0.22, 0.1); for (const x of [-0.92, 0.92]) disc(ctx, kit.plankDark, x, -0.11 - i * 0.21, 0.1); }
    poly(ctx, p.wall, [[-0.86, -1.2], [0, -2.05], [0.86, -1.2]]);
    for (const side of [-1, 1]) poly(ctx, p.roof, [[0, -2.36], [0, -2.06], [side * 1.14, -0.98], [side * 1.28, -1.14]]);
    line(ctx, withAlpha(kit.ink, 0.22), 0.03, () => { for (const side of [-1, 1]) for (let k = 1; k < 6; k++) { ctx.moveTo(side * k * 0.2, -2.36 + k * 0.2); ctx.lineTo(side * k * 0.19, -2.06 + k * 0.19); } });
    pane(ctx, kit, 0, -1.5, 0.2, 1);
    door(ctx, kit, 0.4, 0.46, 0.84, p.door);
    pane(ctx, kit, -0.38, -0.62, 0.23, 2);
    box(ctx, p.trim, -0.66, -0.36, 0.56, 0.1, 0.03);
    for (let i = 0; i < 4; i++) disc(ctx, bright(kit, i * 2), -0.58 + i * 0.14, -0.4, 0.06);
  },
  // Star watcher's dome
  (ctx, kit, p) => {
    box(ctx, p.wall, -0.76, -1.2, 1.52, 1.2);
    box(ctx, withAlpha(kit.ink, 0.13), 0.3, -1.2, 0.46, 1.2);
    box(ctx, p.trim, -0.86, -1.3, 1.72, 0.16, 0.04);
    shape(ctx, p.roof, () => { ctx.arc(0, -1.3, 0.8, Math.PI, 0); });
    poly(ctx, kit.ink, [[0.02, -2.1], [0.3, -2.04], [0.38, -1.3], [0.02, -1.3]]);
    placed(ctx, 0.2, -1.62, 1, () => { box(ctx, kit.lamp, -0.2, -0.13, 0.9, 0.26, 0.04); box(ctx, p.trim, 0.6, -0.17, 0.2, 0.34, 0.04); box(ctx, kit.plankDark, -0.34, -0.08, 0.16, 0.16, 0.03); }, -0.7);
    line(ctx, withAlpha(kit.pale, 0.5), 0.05, () => ctx.arc(0, -1.3, 0.62, Math.PI * 1.08, Math.PI * 1.42));
    door(ctx, kit, -0.02, 0.46, 0.8, p.door);
    pane(ctx, kit, -0.52, -0.7, 0.14, 1);
    pane(ctx, kit, 0.5, -0.7, 0.14, 1);
  },
  // Windmill
  (ctx, kit, p) => {
    poly(ctx, p.wall, [[-0.72, 0], [-0.46, -1.56], [0.46, -1.56], [0.72, 0]]);
    poly(ctx, withAlpha(kit.ink, 0.13), [[0.24, 0], [0.16, -1.56], [0.46, -1.56], [0.72, 0]]);
    shape(ctx, p.roof, () => { ctx.moveTo(-0.6, -1.5); ctx.quadraticCurveTo(-0.4, -2.2, 0, -2.3); ctx.quadraticCurveTo(0.4, -2.2, 0.6, -1.5); });
    door(ctx, kit, 0.02, 0.46, 0.76, p.door);
    pane(ctx, kit, -0.02, -1.1, 0.15, 0);
    placed(ctx, 0, -1.66, 1, () => { for (let k = 0; k < 4; k++) placed(ctx, 0, 0, 1, () => { line(ctx, kit.plankDark, 0.06, () => { ctx.moveTo(0, 0); ctx.lineTo(0, -1.06); }); box(ctx, kit.pale, 0.03, -1.04, 0.26, 0.78); line(ctx, kit.plankDark, 0.03, () => { for (const y of [-0.9, -0.7, -0.5, -0.3]) { ctx.moveTo(0, y); ctx.lineTo(0.29, y); } ctx.moveTo(0.29, -1.04); ctx.lineTo(0.29, -0.26); }); }, (k * TAU) / 4 + 0.5); disc(ctx, p.trim, 0, 0, 0.1); });
  },
  // Teapot
  (ctx, kit, p) => {
    line(ctx, p.roof, 0.19, () => { ctx.moveTo(-0.78, -1.5); ctx.bezierCurveTo(-1.5, -1.62, -1.4, -0.4, -0.72, -0.5); });
    shape(ctx, p.roof, () => { ctx.moveTo(0.7, -0.62); ctx.quadraticCurveTo(1.1, -0.7, 1.16, -1.5); ctx.lineTo(1.4, -1.56); ctx.quadraticCurveTo(1.4, -0.4, 0.6, -0.2); });
    for (const [x, y, r] of [[1.32, -1.78, 0.08], [1.24, -2.0, 0.11], [1.34, -2.26, 0.13]]) disc(ctx, withAlpha(kit.pale, 0.62), x, y, r);
    disc(ctx, p.roof, 0, -0.9, 0.98, 0.9);
    ctx.save(); ctx.beginPath(); ctx.ellipse(0, -0.9, 0.98, 0.9, 0, 0, TAU); ctx.clip();
    for (let i = 0; i < 9; i++) disc(ctx, kit.pale, -0.96 + i * 0.24, -1.42 + Math.abs(i - 4) * 0.02, 0.085);
    line(ctx, kit.pale, 0.06, () => { ctx.moveTo(-1, -1.24); ctx.quadraticCurveTo(0, -1.2, 1, -1.24); });
    ctx.restore();
    disc(ctx, p.trim, 0, -1.7, 0.56, 0.15);
    shape(ctx, p.trim, () => { ctx.moveTo(-0.5, -1.72); ctx.quadraticCurveTo(0, -2.2, 0.5, -1.72); });
    disc(ctx, kit.lamp, 0, -2.06, 0.12);
    box(ctx, kit.plankDark, -0.6, -0.1, 1.2, 0.1, 0.04);
    door(ctx, kit, -0.22, 0.46, 0.8, p.door);
    pane(ctx, kit, 0.4, -0.72, 0.2, 0);
  },
  // Round tent with stripes
  (ctx, kit, p) => {
    box(ctx, p.wall, -0.96, -0.9, 1.92, 0.9, 0.06);
    for (let i = 0; i < 6; i++) poly(ctx, i % 2 ? p.trim : p.wall, [[-0.96 + i * 0.32, -0.9], [-0.96 + (i + 1) * 0.32, -0.9], [-0.96 + (i + 1) * 0.32, 0], [-0.96 + i * 0.32, 0]]);
    const roof: Dot[] = [[-1.16, -0.86], [0, -2.0], [1.16, -0.86]];
    poly(ctx, p.roof, roof);
    for (const [a, b] of [[-0.72, -0.3], [0.1, 0.5]]) poly(ctx, kit.pale, [[0, -2.0], [a * 1.16, -0.86], [b * 1.16, -0.86]]);
    for (let i = 0; i < 9; i++) shape(ctx, i % 2 ? kit.pale : p.roof, () => ctx.arc(-1.03 + i * 0.2575, -0.87, 0.13, 0, Math.PI));
    line(ctx, kit.plankDark, 0.05, () => { ctx.moveTo(0, -2.0); ctx.lineTo(0, -2.5); });
    poly(ctx, p.trim, [[0, -2.5], [0.46, -2.36], [0, -2.22]]);
    door(ctx, kit, 0, 0.5, 0.74, p.door);
  },
  // Pumpkin
  (ctx, kit, p) => {
    for (const [x, w] of [[-0.62, 0.5], [0.62, 0.5], [-0.34, 0.52], [0.34, 0.52], [0, 0.48]]) { disc(ctx, x > 0 ? lerpColor(p.roof, kit.ink, 0.1) : p.roof, x, -0.84, w, 0.84); line(ctx, withAlpha(kit.ink, 0.22), 0.035, () => ctx.ellipse(x, -0.84, w, 0.83, 0, 0, TAU)); }
    line(ctx, kit.leafDark, 0.2, () => { ctx.moveTo(0, -1.62); ctx.quadraticCurveTo(0.02, -1.96, 0.24, -2.08); });
    shape(ctx, kit.leaf, () => { ctx.moveTo(0.02, -1.66); ctx.quadraticCurveTo(-0.4, -2.12, -0.86, -1.78); ctx.quadraticCurveTo(-0.4, -1.6, 0.02, -1.66); });
    door(ctx, kit, 0, 0.5, 0.8, p.door);
    pane(ctx, kit, -0.52, -0.98, 0.17, 1);
    pane(ctx, kit, 0.52, -0.98, 0.17, 1);
  },
  // Clock tower with two floors
  (ctx, kit, p) => {
    box(ctx, p.wall, -0.58, -1.7, 1.16, 1.7);
    box(ctx, withAlpha(kit.ink, 0.13), 0.22, -1.7, 0.36, 1.7);
    box(ctx, p.trim, -0.7, -0.98, 1.4, 0.12, 0.03);
    shingles(ctx, kit, () => { ctx.moveTo(-0.82, -1.62); ctx.quadraticCurveTo(-0.2, -1.95, 0, -2.6); ctx.quadraticCurveTo(0.2, -1.95, 0.82, -1.62); }, p.roof, -2.6, -1.6, -0.9, 0.9);
    disc(ctx, kit.plankDark, 0, -1.36, 0.29);
    disc(ctx, kit.pale, 0, -1.36, 0.23);
    line(ctx, kit.ink, 0.045, () => { ctx.moveTo(0, -1.52); ctx.lineTo(0, -1.36); ctx.lineTo(0.11, -1.3); });
    door(ctx, kit, -0.18, 0.44, 0.76, p.door);
    pane(ctx, kit, 0.3, -0.5, 0.14, 1);
  },
];

// ── Who lives here ──────────────────────────────────────────────────────────

/** Feet at (0, 0), head near (0, -1). Poses: 0 walks, 1 waves, 2 sits with dangling legs. */
function child(ctx: Ctx, kit: Kit, own: readonly number[], pose: number) {
  const skin = pick(kit.skins, own[0]);
  const wear = (first: number) => contrastingColor(skin, [0, 1, 2, 3, 4].map((k) => bright(kit, own[1] * 13 + first + k)).concat(kit.ink, kit.pale), 1.5);
  const [shirt, legs] = [wear(0), wear(3)];
  const hip = pose === 2 ? 0 : -0.36;
  if (pose === 2) line(ctx, legs, 0.13, () => { for (const x of [-0.06, 0.1]) { ctx.moveTo(x, -0.04); ctx.lineTo(x + 0.14, 0.02); ctx.lineTo(x + 0.13, 0.32); } });
  else line(ctx, legs, 0.12, () => { ctx.moveTo(-0.06, hip); ctx.lineTo(pose === 0 ? -0.2 : -0.09, -0.03); ctx.moveTo(0.06, hip); ctx.lineTo(pose === 0 ? 0.19 : 0.09, -0.03); });
  line(ctx, skin, 0.09, () => { ctx.moveTo(-0.12, hip - 0.3); ctx.lineTo(...(pose === 1 ? [-0.4, hip - 0.62] : [-0.3, hip - 0.1]) as [number, number]); ctx.moveTo(0.12, hip - 0.3); ctx.lineTo(0.32, hip - (pose === 0 ? 0.24 : 0.02)); });
  shape(ctx, shirt, () => { ctx.moveTo(-0.13, hip - 0.38); ctx.lineTo(0.13, hip - 0.38); ctx.lineTo(own[2] < 0.5 ? 0.24 : 0.15, hip + 0.05); ctx.lineTo(own[2] < 0.5 ? -0.24 : -0.15, hip + 0.05); });
  disc(ctx, skin, 0.01, hip - 0.54, 0.17);
  shape(ctx, own[3] < 0.35 ? kit.barkDark : own[3] < 0.7 ? kit.ink : bright(kit, own[1] * 13 + 5), () => { ctx.arc(0, hip - 0.57, 0.19, Math.PI * 0.86, Math.PI * 2.0); });
  if (own[2] < 0.5) disc(ctx, own[3] < 0.35 ? kit.barkDark : kit.ink, -0.2, hip - 0.5, 0.08, 0.12);
}

function owl(ctx: Ctx, kit: Kit, tone: number) {
  const coat = bright(kit, tone);
  poly(ctx, coat, [[-0.3, -0.98], [-0.1, -0.86], [0.1, -0.86], [0.3, -0.98], [0.3, -0.6], [-0.3, -0.6]]);
  disc(ctx, coat, 0, -0.42, 0.34, 0.46);
  disc(ctx, kit.pale, 0, -0.28, 0.19, 0.27);
  for (const x of [-0.14, 0.14]) { disc(ctx, kit.pale, x, -0.68, 0.14); disc(ctx, kit.ink, x, -0.68, 0.06); }
  poly(ctx, kit.lamp, [[-0.06, -0.6], [0.06, -0.6], [0, -0.48]]);
}

/** Climbs upwards, belly to the right. */
function squirrel(ctx: Ctx, kit: Kit) {
  shape(ctx, kit.coat, () => { ctx.moveTo(0.04, 0.3); ctx.bezierCurveTo(-0.7, 0.75, -0.95, 0.2, -0.62, -0.3); ctx.bezierCurveTo(-0.5, -0.5, -0.24, -0.34, -0.36, -0.14); ctx.bezierCurveTo(-0.5, 0.14, -0.2, 0.2, 0.0, 0.02); });
  disc(ctx, kit.coat, 0.06, -0.02, 0.2, 0.38, 0.12);
  disc(ctx, kit.coat, 0.12, -0.46, 0.18, 0.16);
  poly(ctx, kit.coat, [[0, -0.52], [0.02, -0.76], [0.14, -0.58]]);
  disc(ctx, kit.pale, 0.15, 0.02, 0.09, 0.24, 0.12);
  disc(ctx, kit.ink, 0.17, -0.5, 0.03);
  line(ctx, kit.coat, 0.08, () => { ctx.moveTo(0.14, -0.2); ctx.lineTo(0.36, -0.32); ctx.moveTo(0.12, 0.24); ctx.lineTo(0.34, 0.16); });
}

function sleepyCat(ctx: Ctx, kit: Kit, tone: number) {
  const coat = bright(kit, tone);
  disc(ctx, coat, 0, -0.2, 0.46, 0.21);
  line(ctx, coat, 0.11, () => { ctx.moveTo(-0.4, -0.16); ctx.quadraticCurveTo(-0.62, 0.1, -0.5, 0.42); });
  disc(ctx, coat, 0.36, -0.34, 0.2);
  for (const x of [0.24, 0.46]) poly(ctx, coat, [[x - 0.09, -0.44], [x, -0.66], [x + 0.08, -0.44]]);
  line(ctx, kit.ink, 0.03, () => { ctx.moveTo(0.26, -0.34); ctx.lineTo(0.33, -0.32); ctx.moveTo(0.4, -0.32); ctx.lineTo(0.47, -0.34); });
}

function lantern(ctx: Ctx, kit: Kit, x: number, y: number, s: number) {
  disc(ctx, withAlpha(kit.lamp, 0.2), x, y + s, s * 2.6);
  disc(ctx, withAlpha(kit.lamp, 0.24), x, y + s, s * 1.7);
  line(ctx, kit.barkDark, s * 0.2, () => { ctx.moveTo(x, y - s * 0.6); ctx.lineTo(x, y); });
  box(ctx, kit.glow, x - s * 0.5, y, s, s * 1.4, s * 0.3);
  box(ctx, kit.barkDark, x - s * 0.62, y - s * 0.12, s * 1.24, s * 0.3, s * 0.1);
  box(ctx, kit.barkDark, x - s * 0.62, y + s * 1.26, s * 1.24, s * 0.26, s * 0.1);
}

function leafShape(ctx: Ctx, x: number, y: number, long: number, wide: number, angle: number) {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const at = (u: number, v: number): [number, number] => [x + cos * u - sin * v, y + sin * u + cos * v];
  ctx.moveTo(x, y);
  ctx.quadraticCurveTo(...at(long * 0.4, wide), ...at(long, 0));
  ctx.quadraticCurveTo(...at(long * 0.4, -wide), x, y);
}

/** A round cloud of leaves: dark behind, light on the upper left. */
function crown(ctx: Ctx, kit: Kit, x: number, y: number, r: number, own: readonly number[]) {
  const puffs = own.map((roll, i) => { const a = i * 2.399 + own[0] * 6; const d = r * 0.62 * Math.sqrt((i + 0.4) / own.length); return [x + Math.cos(a) * d * 1.3, y + Math.sin(a) * d * 0.8, r * mix(0.42, 0.62, roll)] as const; });
  const edge = (color: string, dx: number, dy: number, k: number) => {
    shape(ctx, color, () => puffs.forEach(([px, py, pr]) => { ctx.moveTo(px + dx + pr * k, py + dy); ctx.arc(px + dx, py + dy, pr * k, 0, TAU); }));
    shape(ctx, color, () => puffs.forEach(([px, py, pr], i) => { for (let j = 0; j < 5; j++) { const a = i * 1.7 + (j / 5) * TAU; leafShape(ctx, px + dx + Math.cos(a) * pr * k * 0.86, py + dy + Math.sin(a) * pr * k * 0.86, r * 0.24, r * 0.09, a + 0.5); } }));
  };
  edge(kit.leafDark, 0, 0, 1);
  edge(kit.leaf, -r * 0.05, -r * 0.07, 0.78);
  shape(ctx, kit.leafLight, () => puffs.forEach(([px, py, pr], i) => { for (let j = 0; j < 4; j++) { const a = i * 2.1 + j * 1.9; leafShape(ctx, px + Math.cos(a) * pr * 0.4 - r * 0.08, py + Math.sin(a) * pr * 0.36 - r * 0.12, r * 0.17, r * 0.06, -0.6 + Math.sin(a) * 0.6); } }));
}

// ── Layout, in units of the canvas's short side ─────────────────────────────

/** Distance between trees and between floors */
const TREE = 0.6;
const FLOOR = 0.58;
/** Half a platform */
const DECK = 0.158;
const HOUSE = 0.112;

// scheme-mode: semantic — greens are leaves and mist, a warm dark tone is wood, all others paint houses and clothes
export const treehouseVillageBridges: PatternGenerator = {
  name: 'treehouse-village-bridges',
  displayName: 'Treehouse Village Bridges',
  description:
    'A village high up in old trees: round, crooked, acorn and teapot houses on platforms, rope bridges, ladders, slides, baskets on pulleys and lamps, with children, squirrels and owls. Forest, fairy tale, adventure.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const trunkSize = getParam(options, paramDefs, 'trunkSize');
    const houses = getParam(options, paramDefs, 'houses');
    const bridges = getParam(options, paramDefs, 'bridges');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.min(width, height) / granularity;
    const place = forkPlaces(rand);
    const scene = rolls(place(90), 8);
    const inPicture = pictureTest({ width, height }, { unit });

    // ── Colours ──
    const light = (color: string) => contrastRatio(color, '#000000');
    const byLight = [bg, ...fgColors].sort((p, q) => light(q) - light(p));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = byLight.filter((color) => color !== pale && color !== ink);
    const colors = found.length > 0 ? found : [0.28, 0.5, 0.72].map((t) => lerpColor(ink, pale, t));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const warmth = hasWarmth(colors);
    const green = nearestHue(colors, 125);
    const wood = warmth ? lerpColor(nearestHue(colors, 26), ink, 0.46) : lerpColor(ink, pale, 0.3);
    const fresh = (color: string, lightness: number) => {
      const { h, s } = rgbToHsl(...hexToRgb(color));
      return rgbToHex(...hslToRgb(h, s < 8 ? s : mix(s, 38, 0.6), lightness));
    };
    const mist = night ? lerpColor(fresh(green, 15), ink, 0.35) : lerpColor(fresh(green, 84), pale, 0.35);
    const leafy = night ? lerpColor(green, ink, 0.42) : lerpColor(green, ink, 0.06);
    const apart = (a: string, b: string) => Math.hypot(...hexToRgb(a).map((part, i) => part - hexToRgb(b)[i]));
    const strong = colors.filter((color) => contrastRatio(color, leafy) >= 1.3 || apart(color, leafy) > 95);
    const brights = strong.length > 0 ? strong : [lerpColor(ink, pale, 0.62)];
    const gold = found.length > 0 ? nearestHue(colors, 44) : pale;
    const kitAt = (far: number): Kit => {
      const haze = (color: string) => lerpColor(color, mist, far);
      return {
        ink: haze(ink),
        pale: haze(pale),
        bark: haze(wood),
        barkDark: haze(lerpColor(wood, ink, 0.42)),
        barkLight: haze(lerpColor(wood, pale, 0.2)),
        plank: haze(lerpColor(wood, pale, 0.42)),
        plankDark: haze(lerpColor(wood, ink, 0.3)),
        rope: haze(lerpColor(wood, pale, night ? 0.55 : 0.3)),
        leaf: haze(leafy),
        leafDark: haze(lerpColor(leafy, ink, 0.36)),
        leafLight: haze(lerpColor(leafy, pale, night ? 0.22 : 0.32)),
        lamp: haze(lerpColor(gold, pale, 0.12)),
        glow: haze(lerpColor(gold, pale, 0.42)),
        coat: haze(warmth ? lerpColor(nearestHue(colors, 18), ink, 0.12) : lerpColor(ink, pale, 0.62)),
        skins: (warmth ? ['#e0ac84', '#a86f48', '#f0c8a4', '#7a4a30'] : [lerpColor(pale, ink, 0.12), lerpColor(pale, ink, 0.34)]).map(haze),
        brights: brights.map(haze),
      };
    };
    const kit = kitAt(0);

    ctx.fillStyle = mist;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const px = 1 / unit;
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(scene[0] - 0.5) * TREE, (scene[1] - 0.5) * FLOOR];

    /** A trunk that runs through the whole picture. */
    const trunk = (x: number, half: number, phase: number, color: string) => {
      const step = 0.14;
      const from = Math.floor(-halfH / step) - 1;
      const to = Math.ceil(halfH / step) + 1;
      const at = (y: number, side: number): Dot => [x + Math.sin(y * 1.9 + phase) * 0.018 + side * half * (1 + Math.sin(y * 4.3 + phase * 2.7 + side) * 0.1), y];
      shape(ctx, color, () => {
        for (let k = from; k <= to; k++) { const [ax, ay] = at(k * step, -1); ctx.lineTo(ax, ay); }
        for (let k = to; k >= from; k--) { const [ax, ay] = at(k * step, 1); ctx.lineTo(ax, ay); }
      });
      return at;
    };

    // ── Trees far away: paler the farther they are ──
    for (const [layer, [far, gap, half]] of ([[0.8, 0.27, 0.026], [0.6, 0.41, 0.036]] as const).entries()) {
      const dim = kitAt(far);
      const start = scene[2 + layer] * gap;
      for (let c = Math.floor((-halfW - start) / gap) - 1; c * gap + start < halfW + gap; c++) {
        const own = rolls(place(1, layer, c), 6);
        const x = c * gap + start + (own[0] - 0.5) * gap * 0.5;
        trunk(x, half * mix(0.75, 1.3, own[1]), own[2] * 9, dim.bark);
        const tall = 0.62;
        for (let r = Math.floor((-halfH - own[3] * tall) / tall) - 1; r * tall + own[3] * tall < halfH + tall; r++) {
          const seat = rolls(place(2, layer, c, r), 10);
          const y = r * tall + own[3] * tall + (seat[0] - 0.5) * 0.2;
          if (!inPicture(x, y, 0.25)) continue;
          crown(ctx, { ...dim, leafLight: dim.leaf }, x + (seat[1] - 0.5) * 0.12, y - 0.1, 0.1 + seat[2] * 0.05, seat.slice(3, 8));
          if (layer === 1 && seat[8] < 0.55) placed(ctx, x, y, HOUSE * 0.42, () => {
            box(ctx, dim.barkDark, -1.35, 0, 2.7, 0.14);
            HOUSES[Math.floor(seat[9] * HOUSES.length)](ctx, { ...dim, glow: lerpColor(kit.glow, mist, 0.25) }, { wall: dim.plank, roof: bright(dim, seat[9] * 40), trim: dim.pale, door: dim.barkDark });
          });
        }
      }
    }

    // ── Where the trees and their floors are ──
    const treeX = (c: number) => c * TREE + offX + (place(3, c)() - 0.5) * 0.07;
    const floorY = (c: number, r: number) => r * FLOOR + offY + (modulo(c, 2) ? 0.05 : -0.05) + (place(4, c)() - 0.5) * 0.12 + (place(5, c, r)() - 0.5) * 0.05;
    const [colFrom, colTo] = [Math.floor((-halfW - offX) / TREE) - 1, Math.ceil((halfW - offX) / TREE) + 1];
    const [rowFrom, rowTo] = [Math.floor((-halfH - offY) / FLOOR) - 1, Math.ceil((halfH - offY) / FLOOR) + 1];
    const firstHouse = Math.floor(scene[4] * HOUSES.length);
    const firstTone = Math.floor(scene[5] * 9);

    for (let c = colFrom; c <= colTo; c++) {
      const own = rolls(place(6, c), 3);
      const x = treeX(c);
      const half = 0.046 * trunkSize * mix(0.88, 1.12, own[0]);
      const at = trunk(x, half, own[1] * 9, kit.bark);
      // Shaded side, bark and knots
      const step = 0.14;
      shape(ctx, kit.barkDark, () => {
        const [a, b] = [Math.floor(-halfH / step) - 1, Math.ceil(halfH / step) + 1];
        for (let k = a; k <= b; k++) { const [l] = at(k * step, -1); const [rr, y] = at(k * step, 1); ctx.lineTo(mix(l, rr, 0.72 + Math.sin(k * 1.3) * 0.05), y); }
        for (let k = b; k >= a; k--) ctx.lineTo(...at(k * step, 1));
      });
      line(ctx, kit.barkLight, Math.max(0.0045, px * 0.8), () => {
        for (let k = Math.floor(-halfH / 0.075) - 1; k * 0.075 < halfH + 0.1; k++) {
          const seat = rolls(place(7, c, k), 3);
          const y = k * 0.075;
          const [l] = at(y, -1);
          const [rr] = at(y, 1);
          const bx = mix(l, rr, 0.1 + seat[0] * 0.55);
          ctx.moveTo(bx, y);
          ctx.quadraticCurveTo(bx + 0.006 * (seat[1] - 0.5), y + 0.03, bx + 0.008 * (seat[2] - 0.5), y + 0.035 + seat[1] * 0.04);
        }
      });
    }

    interface Node { x: number; y: number; own: number[]; home: boolean; kind: number; flip: number; c: number; r: number; }
    const nodes = new Map<string, Node>();
    const nodeAt = (c: number, r: number): Node => {
      const key = `${c}/${r}`;
      let node = nodes.get(key);
      if (!node) {
        const own = rolls(place(8, c, r), 22);
        node = { x: treeX(c), y: floorY(c, r), own, home: own[0] < houses, kind: modulo(c * 5 + r + firstHouse, HOUSES.length), flip: own[1] < 0.5 ? 1 : -1, c, r };
        nodes.set(key, node);
      }
      return node;
    };
    const paintOf = ({ c, r, own }: Node): Paint => {
      const n = c * 3 + r * 2 + firstTone;
      const wallBase = own[2] < 0.35 ? kit.plank : lerpColor(bright(kit, n + 1), pale, 0.55);
      const wall = contrastRatio(wallBase, kit.bark) < 1.5 ? lerpColor(wallBase, pale, 0.5) : wallBase;
      const roof = contrastingColor(wall, [bright(kit, n), bright(kit, n + 1), bright(kit, n + 2), ink], 1.3);
      return { wall, roof, trim: contrastingColor(roof, [bright(kit, n + 3), pale, gold], 1.35), door: contrastingColor(wall, [bright(kit, n + 4), bright(kit, n + 2), kit.plankDark], 1.5) };
    };
    const person = (x: number, y: number, tall: number, seat: Rand, pose: number, flip = 1) => { const look = rolls(seat, 4); placed(ctx, x, y, tall, () => child(ctx, kit, look, pose), 0, flip); };

    // Leaves behind the houses
    for (let c = colFrom; c <= colTo; c++) for (let r = rowFrom; r <= rowTo; r++) {
      const { x, y, own } = nodeAt(c, r);
      if (!inPicture(x, y - 0.12, 0.42)) continue;
      const side = own[3] < 0.5 ? -1 : 1;
      crown(ctx, kit, x - side * 0.1, y - 0.17 - own[4] * 0.05, 0.13, rolls(place(9, c, r), 7));
      crown(ctx, kit, x + side * 0.1, y - 0.25 - own[5] * 0.04, 0.12, rolls(place(10, c, r), 7));
    }

    // ── Ways from floor to floor and from tree to tree ──
    const post = (x: number, y: number, tall = 0.05) => box(ctx, kit.plankDark, x - 0.005, y - tall, 0.01, tall + 0.004, 0.003);
    for (let c = colFrom; c <= colTo; c++) for (let r = rowFrom; r <= rowTo; r++) {
      const node = nodeAt(c, r);
      const { x, y, own, flip } = node;
      if (!inPicture(x + 0.25, y + 0.2, 0.75)) continue;
      const seat = place(11, c, r);
      // Ladder to the floor below
      if (own[6] < bridges * 0.8) {
        const below = nodeAt(c, r + 1);
        const lx = -flip * 0.118;
        const [ax, bx, ay, by] = [x + lx, below.x + lx * 1.12, y, below.y];
        const rungs = Math.round((by - ay) / 0.034);
        line(ctx, kit.barkDark, Math.max(0.0075, px), () => { for (const s of [-0.015, 0.015]) { ctx.moveTo(ax + s, ay - 0.045); ctx.lineTo(bx + s, by); } }, 'butt');
        line(ctx, kit.rope, Math.max(0.0055, px), () => { for (let k = 1; k < rungs; k++) { const t = k / rungs; ctx.moveTo(mix(ax, bx, t) - 0.019, mix(ay, by, t)); ctx.lineTo(mix(ax, bx, t) + 0.019, mix(ay, by, t)); } });
        if (own[7] < 0.5) person(mix(ax, bx, 0.36), mix(ay, by, 0.36), 0.062, seat, 1, flip);
      }
      // Basket on a pulley, or a swing
      if (own[8] < 0.72) {
        const bx = x + flip * (DECK - 0.026);
        const drop = 0.12 + own[9] * 0.1;
        line(ctx, kit.rope, Math.max(0.0035, px * 0.8), () => { ctx.moveTo(bx, y); ctx.lineTo(bx, y + drop); ctx.moveTo(bx - 0.02, y + drop + 0.018); ctx.lineTo(bx, y + drop - 0.006); ctx.lineTo(bx + 0.02, y + drop + 0.018); });
        disc(ctx, kit.lamp, bx, y + 0.018, 0.0085);
        if (own[10] < 0.62) {
          for (let k = 0; k < 4; k++) disc(ctx, bright(kit, own[11] * 9 + k), bx - 0.015 + k * 0.01, y + drop + 0.016, 0.0085);
          shape(ctx, kit.plank, () => { ctx.moveTo(bx - 0.025, y + drop + 0.018); ctx.lineTo(bx + 0.025, y + drop + 0.018); ctx.lineTo(bx + 0.018, y + drop + 0.05); ctx.lineTo(bx - 0.018, y + drop + 0.05); });
          line(ctx, kit.plankDark, 0.004, () => { ctx.moveTo(bx - 0.023, y + drop + 0.028); ctx.lineTo(bx + 0.023, y + drop + 0.028); ctx.moveTo(bx - 0.02, y + drop + 0.04); ctx.lineTo(bx + 0.02, y + drop + 0.04); });
        } else { box(ctx, kit.plankDark, bx - 0.026, y + drop + 0.018, 0.052, 0.007, 0.002); person(bx, y + drop + 0.016, 0.062, seat, 2, flip); }
      }
      // To the next tree
      if (own[12] >= bridges) continue;
      const next = nodeAt(c + 1, r);
      const [ax, ay, bx, by] = [x + DECK - 0.004, y, next.x - DECK + 0.004, next.y];
      const steep = Math.abs(by - ay);
      if (steep > 0.135 || own[13] < 0.1) {
        // Slide from the higher to the lower floor
        const [hx, hy, lx, ly] = ay < by ? [ax, ay, bx, by] : [bx, by, ax, ay];
        const hue = bright(kit, own[14] * 9);
        const course = () => { ctx.moveTo(hx, hy - 0.004); ctx.bezierCurveTo(mix(hx, lx, 0.3), hy - 0.004, mix(hx, lx, 0.35), mix(hy, ly, 0.62), mix(hx, lx, 0.62), mix(hy, ly, 0.8)); ctx.quadraticCurveTo(mix(hx, lx, 0.8), ly + 0.016, lx, ly - 0.006); };
        line(ctx, lerpColor(hue, ink, 0.35), 0.03, course, 'butt');
        line(ctx, hue, 0.02, course, 'butt');
        line(ctx, lerpColor(hue, pale, 0.5), 0.004, course, 'butt');
        person(mix(hx, lx, 0.44), mix(hy, ly, 0.66), 0.066, seat, 2, Math.sign(lx - hx));
        continue;
      }
      const sag = 0.036 + own[14] * 0.022;
      const deck = (t: number): Dot => [mix(ax, bx, t), mix(ay, by, t) + Math.sin(t * Math.PI) * sag];
      if (own[13] > 0.84) {
        // Rope with a gondola
        const top = 0.085;
        line(ctx, kit.rope, Math.max(0.0045, px), () => { ctx.moveTo(ax - 0.05, ay - top); ctx.lineTo(bx + 0.05, by - top); });
        const [gx, gy] = [mix(ax, bx, 0.5), mix(ay, by, 0.5) - top];
        disc(ctx, kit.lamp, gx, gy, 0.009);
        person(gx, gy + 0.088, 0.066, seat, 1);
        line(ctx, kit.rope, Math.max(0.0035, px), () => { ctx.moveTo(gx - 0.034, gy + 0.075); ctx.lineTo(gx, gy); ctx.lineTo(gx + 0.034, gy + 0.075); });
        box(ctx, bright(kit, own[15] * 9), gx - 0.038, gy + 0.064, 0.076, 0.046, [0.005, 0.005, 0.02, 0.02]);
        box(ctx, pale, gx - 0.038, gy + 0.072, 0.076, 0.009);
        continue;
      }
      // Rope bridge with planks and walkers
      const steps = 11;
      const rail = 0.05;
      line(ctx, kit.rope, Math.max(0.0028, px * 0.7), () => { for (let k = 0; k <= steps; k++) { const [dx, dy] = deck(k / steps); ctx.moveTo(dx, dy); ctx.lineTo(dx, dy - rail); } });
      const count = 1 + Math.floor(own[16] * 1.99);
      for (let k = 0; k < count; k++) { const t = count === 1 ? 0.5 : 0.3 + k * 0.38; const [dx, dy] = deck(t); person(dx, dy, 0.072, seat, k === 0 ? 0 : 1, own[17] < 0.5 ? 1 : -1); }
      line(ctx, kit.rope, Math.max(0.0055, px), () => { for (let k = 0; k <= 16; k++) { const [dx, dy] = deck(k / 16); if (k === 0) ctx.moveTo(dx, dy - rail); else ctx.lineTo(dx, dy - rail); } });
      for (let k = 0; k <= steps; k++) { const [dx, dy] = deck((k + 0.5) / (steps + 1)); box(ctx, k % 2 ? kit.plank : lerpColor(kit.plank, kit.bark, 0.3), dx - 0.0098, dy - 0.003, 0.0196, 0.014, 0.003); }
      // Bunting or lamps above
      if (own[18] < 0.62) {
        const cord = (t: number): Dot => [mix(ax - 0.02, bx + 0.02, t), mix(ay, by, t) - 0.13 + Math.sin(t * Math.PI) * 0.03];
        line(ctx, kit.rope, Math.max(0.003, px * 0.7), () => { for (let k = 0; k <= 12; k++) ctx.lineTo(...cord(k / 12)); });
        for (let k = 1; k < 8; k++) {
          const [dx, dy] = cord(k / 8);
          if (own[19] < 0.5) poly(ctx, bright(kit, k + own[15] * 9), [[dx - 0.011, dy], [dx + 0.011, dy], [dx, dy + 0.024]]);
          else { disc(ctx, withAlpha(kit.lamp, 0.25), dx, dy + 0.007, 0.016); disc(ctx, kit.glow, dx, dy + 0.007, 0.0075); }
        }
      }
    }

    // ── Platforms and houses ──
    for (let c = colFrom; c <= colTo; c++) for (let r = rowFrom; r <= rowTo; r++) {
      const node = nodeAt(c, r);
      const { x, y, own, flip } = node;
      if (!inPicture(x, y - 0.1, 0.34)) continue;
      const seat = place(12, c, r);
      const spare = rolls(seat, 6);
      line(ctx, kit.plankDark, 0.013, () => { for (const side of [-1, 1]) { ctx.moveTo(x + side * DECK * 0.76, y + 0.006); ctx.lineTo(x + side * 0.03 * trunkSize, y + 0.105); } });
      if (node.home) placed(ctx, x + flip * 0.004, y - 0.003, HOUSE * mix(0.92, 1.1, own[20]), () => HOUSES[node.kind](ctx, kit, paintOf(node)), 0, flip);
      else {
        // An open deck: hammock, telescope or a tea table
        if (spare[0] < 0.4) {
          for (const side of [-1, 1]) box(ctx, kit.plankDark, x + side * 0.12 - 0.006, y - 0.13, 0.012, 0.13);
          person(x + 0.02, y - 0.05, 0.07, seat, 2, flip);
          shape(ctx, bright(kit, own[14] * 9), () => { ctx.moveTo(x - 0.12, y - 0.115); ctx.quadraticCurveTo(x, y + 0.03, x + 0.12, y - 0.115); ctx.quadraticCurveTo(x, y - 0.035, x - 0.12, y - 0.115); });
        } else {
          for (const side of [-1, 1]) box(ctx, kit.plankDark, x + side * 0.125 - 0.006, y - 0.17, 0.012, 0.17);
          poly(ctx, bright(kit, own[14] * 9), [[x - 0.17, y - 0.165], [x - 0.09, y - 0.225], [x + 0.09, y - 0.225], [x + 0.17, y - 0.165]]);
          line(ctx, pale, 0.012, () => { for (let k = 0; k < 9; k++) { ctx.moveTo(x - 0.16 + k * 0.04, y - 0.16); ctx.lineTo(x - 0.16 + k * 0.04, y - 0.152); } });
          box(ctx, kit.plank, x - 0.05, y - 0.045, 0.1, 0.009, 0.003);
          box(ctx, kit.plankDark, x - 0.005, y - 0.04, 0.01, 0.04);
          for (const side of [-1, 1]) person(x + side * 0.085, y - 0.02, 0.075, seat, 2, -side);
          for (const [k, dx] of [-0.025, 0.02].entries()) box(ctx, bright(kit, own[15] * 9 + k), x + dx - 0.008, y - 0.058, 0.016, 0.014, 0.003);
        }
      }
      // Deck and railing
      box(ctx, kit.plank, x - DECK, y - 0.003, DECK * 2, 0.02, 0.004);
      line(ctx, kit.plankDark, Math.max(0.0032, px * 0.7), () => { for (let k = 1; k < 10; k++) { const dx = x - DECK + (k / 10) * DECK * 2; ctx.moveTo(dx, y); ctx.lineTo(dx, y + 0.016); } }, 'butt');
      box(ctx, kit.barkDark, x - DECK, y + 0.014, DECK * 2, 0.006, 0.002);
      for (const side of [-1, 1]) { post(x + side * (DECK - 0.008), y, 0.056); post(x + side * 0.118, y, 0.05); line(ctx, kit.rope, Math.max(0.0045, px), () => { ctx.moveTo(x + side * (DECK - 0.008), y - 0.05); ctx.quadraticCurveTo(x + side * 0.138, y - 0.032, x + side * 0.118, y - 0.046); }); }
      lantern(ctx, kit, x + flip * 0.11, y + 0.026, 0.0135);
      // Somebody at home
      if (spare[1] < 0.45) person(x - flip * 0.128, y - 0.002, 0.082, seat, 1, -flip);
      else if (spare[1] < 0.75) placed(ctx, x + flip * 0.138, y - 0.052, 0.046, () => owl(ctx, kit, own[21] * 9));
      else placed(ctx, x - flip * 0.125, y - 0.002, 0.062, () => sleepyCat(ctx, kit, own[21] * 9), 0, flip);
      if (spare[2] < 0.5) placed(ctx, x + (spare[3] - 0.5) * 0.02 - 0.05 * trunkSize, y + 0.15 + spare[4] * 0.05, 0.05, () => squirrel(ctx, kit));
    }

    // ── Leaves in front of everything, in the free places between the floors ──
    for (let c = colFrom; c <= colTo; c++) for (let r = rowFrom; r <= rowTo; r++) {
      const own = rolls(place(13, c, r), 6);
      if (own[0] > 0.62) continue;
      const [x, y] = [treeX(c) + TREE / 2 + (own[1] - 0.5) * 0.1, (floorY(c, r) + floorY(c + 1, r)) / 2 + FLOOR * 0.44];
      if (!inPicture(x, y, 0.3)) continue;
      const side = own[2] < 0.5 ? -1 : 1;
      const size = mix(0.68, 0.95, own[3]);
      const hue = own[4] < 0.75 ? lerpColor(kit.leafDark, ink, night ? 0.1 : 0.3) : kit.leafDark;
      placed(ctx, x + side * 0.12, y + 0.06, size, () => {
        const stem = (t: number): Dot => [-0.27 * t, -0.13 * Math.sin(t * 1.9)];
        line(ctx, kit.barkDark, 0.008, () => { for (let k = 0; k <= 8; k++) ctx.lineTo(...stem(k / 8)); });
        shape(ctx, hue, () => { for (let k = 0; k < 9; k++) { const [sx, sy] = stem(0.12 + k * 0.11); leafShape(ctx, sx, sy, 0.1 - k * 0.004, 0.034, Math.PI + 0.35 + (k % 2 ? 0.75 : -0.75) + k * 0.03); } });
        line(ctx, withAlpha(kit.leafLight, 0.55), 0.0032, () => { for (let k = 0; k < 9; k++) { const [sx, sy] = stem(0.12 + k * 0.11); const a = Math.PI + 0.35 + (k % 2 ? 0.75 : -0.75) + k * 0.03; ctx.moveTo(sx + Math.cos(a) * 0.012, sy + Math.sin(a) * 0.012); ctx.lineTo(sx + Math.cos(a) * 0.075, sy + Math.sin(a) * 0.075); } });
      }, (own[5] - 0.5) * 0.5, side);
    }
    ctx.restore();
  },
};
