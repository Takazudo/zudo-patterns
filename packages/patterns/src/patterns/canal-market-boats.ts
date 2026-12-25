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
  { type: 'slider', key: 'boatLength', label: 'Boat Length', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cargo', label: 'Cargo', min: 0.5, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'crowding', label: 'Crowding', min: 0.5, max: 1, step: 0.05, defaultValue: 0.9 },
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
  water: string;
  leaf: string;
  leafDark: string;
  leafLight: string;
  red: string;
  gold: string;
  straw: string;
  strawDark: string;
  wood: string;
  woodDark: string;
  woodLight: string;
  clay: string;
  skins: readonly string[];
  brights: readonly string[];
}

const bright = (kit: Kit, index: number) => kit.brights[modulo(Math.floor(index), kit.brights.length)];

/** The palette's blue at another lightness, without going grey. */
function daylight(blue: string, lightness: number): string {
  const { h, s } = rgbToHsl(...hexToRgb(blue));
  return rgbToHex(...hslToRgb(h, s < 8 ? s : 42, lightness));
}

// ── Boats seen from straight above. One unit is half the length; bow at +1. ─

/** Half the width of a boat, in units of half its length. */
const BEAM = 0.2;

function traceHull(ctx: Ctx, grow = 0) {
  const [x, y] = [1 + grow, BEAM + grow];
  ctx.moveTo(-x, 0);
  ctx.bezierCurveTo(-x * 0.86, -y * 0.75, -0.55, -y, 0, -y);
  ctx.bezierCurveTo(0.5, -y, x * 0.82, -y * 0.8, x + grow * 0.5, 0);
  ctx.bezierCurveTo(x * 0.82, y * 0.8, 0.5, y, 0, y);
  ctx.bezierCurveTo(-0.55, y, -x * 0.86, y * 0.75, -x, 0);
  ctx.closePath();
}

type Load = (ctx: Ctx, kit: Kit, from: number, to: number, rand: Rand, tone: number) => void;

/** Lay things side by side in staggered rows between two places along the boat. */
function rowsOf(from: number, to: number, step: number, lanes: number, rand: Rand, draw: (x: number, y: number, own: readonly number[]) => void) {
  const count = Math.max(1, Math.floor((to - from) / step));
  for (let i = 0; i < count; i++) for (let k = 0; k < lanes; k++) {
    const own = rolls(rand, 3);
    const y = lanes === 1 ? 0 : ((k / (lanes - 1)) * 2 - 1) * (lanes === 2 ? 0.079 : 0.1);
    draw(from + (i + 0.5 + (k % 2 ? 0.25 : -0.25) * (lanes > 1 ? 1 : 0)) * step + (own[0] - 0.5) * step * 0.12, y + (own[1] - 0.5) * 0.016, own);
  }
}

const LOADS: readonly Load[] = [
  // Striped melons, one cut open
  (ctx, kit, from, to, rand) => rowsOf(from, to, 0.15, 2, rand, (x, y, own) => {
    if (own[2] < 0.2) {
      disc(ctx, kit.leafDark, x, y, 0.072);
      disc(ctx, kit.pale, x, y, 0.063);
      disc(ctx, kit.red, x, y, 0.054);
      for (let i = 0; i < 6; i++) disc(ctx, kit.ink, x + Math.cos(i) * 0.032, y + Math.sin(i) * 0.032, 0.0065);
      return;
    }
    placed(ctx, x, y, 1, () => {
      disc(ctx, kit.leaf, 0, 0, 0.078, 0.062);
      line(ctx, kit.leafDark, 0.013, () => { for (const bend of [-0.042, -0.014, 0.014, 0.042]) { ctx.moveTo(-0.07, bend * 0.4); ctx.quadraticCurveTo(0, bend * 1.7, 0.07, bend * 0.4); } });
      disc(ctx, withAlpha(kit.pale, 0.5), -0.026, -0.03, 0.017, 0.009, -0.3);
    }, (own[0] - 0.5) * 2.4);
  }),
  // Bunches of flowers
  (ctx, kit, from, to, rand, tone) => rowsOf(from, to, 0.19, 2, rand, (x, y, own) => {
    disc(ctx, kit.leafDark, x, y, 0.09, 0.078);
    for (let i = 0; i < 7; i++) {
      const [a, d] = [(i / 6) * TAU + own[0], i === 6 ? 0 : 0.054];
      const [fx, fy] = [x + Math.cos(a) * d, y + Math.sin(a) * d];
      const color = bright(kit, tone + Math.floor(own[2] * 5));
      shape(ctx, color, () => { for (let p = 0; p < 5; p++) { const [px, py] = [fx + Math.cos((p / 5) * TAU) * 0.017, fy + Math.sin((p / 5) * TAU) * 0.017]; ctx.moveTo(px + 0.015, py); ctx.arc(px, py, 0.015, 0, TAU); } });
      disc(ctx, contrastingColor(color, [kit.gold, kit.pale, kit.ink], 1.3), fx, fy, 0.01);
    }
  }),
  // Clay pots with dark mouths
  (ctx, kit, from, to, rand, tone) => rowsOf(from, to, 0.15, 2, rand, (x, y, own) => {
    const r = mix(0.058, 0.074, own[2]);
    const glaze = own[2] < 0.35 ? bright(kit, tone) : kit.clay;
    disc(ctx, glaze, x, y, r);
    disc(ctx, withAlpha(kit.pale, 0.35), x - r * 0.3, y - r * 0.35, r * 0.6);
    disc(ctx, glaze, x + r * 0.04, y + r * 0.04, r * 0.76);
    line(ctx, contrastingColor(glaze, [kit.pale, kit.ink], 1.4), 0.008, () => ctx.arc(x, y, r * 0.76, 0, TAU));
    disc(ctx, kit.ink, x, y, r * 0.5);
  }),
  // Stacks of straw hats
  (ctx, kit, from, to, rand, tone) => rowsOf(from, to, 0.2, 2, rand, (x, y, own) => {
    const straw = own[2] < 0.7 ? kit.straw : lerpColor(kit.straw, kit.pale, 0.5);
    disc(ctx, kit.strawDark, x + 0.012, y + 0.012, 0.094);
    disc(ctx, straw, x, y, 0.092);
    line(ctx, kit.strawDark, 0.006, () => { for (const r of [0.074, 0.058]) { ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, TAU); } });
    line(ctx, bright(kit, tone + own[0] * 5), 0.017, () => ctx.arc(x, y, 0.043, 0, TAU));
    disc(ctx, lerpColor(straw, kit.pale, 0.3), x, y, 0.034);
  }),
  // Soup kitchen: a big pot, bowls and a stove
  (ctx, kit, from, to, rand, tone) => {
    const middle = from + Math.min(0.22, (to - from) * 0.3);
    disc(ctx, kit.ink, middle, 0, 0.14);
    disc(ctx, lerpColor(kit.ink, kit.pale, 0.55), middle, 0, 0.128);
    disc(ctx, lerpColor(kit.gold, kit.red, 0.4), middle, 0, 0.108);
    for (let i = 0; i < 9; i++) { const own = rolls(rand, 3); disc(ctx, [kit.leaf, kit.pale, kit.red][i % 3], middle + Math.cos(own[0] * TAU) * 0.075 * own[1] ** 0.5, Math.sin(own[0] * TAU) * 0.075 * own[1] ** 0.5, 0.014); }
    line(ctx, kit.woodLight, 0.016, () => { ctx.moveTo(middle + 0.02, 0.02); ctx.lineTo(middle + 0.13, 0.13); });
    rowsOf(middle + 0.17, to, 0.12, 2, rand, (x, y, own) => {
      disc(ctx, own[2] < 0.5 ? kit.pale : bright(kit, tone), x, y, 0.052);
      disc(ctx, lerpColor(kit.gold, kit.red, 0.35), x, y, 0.039);
      line(ctx, kit.pale, 0.007, () => { ctx.arc(x - 0.005, y, 0.018, 0, 4); ctx.moveTo(x + 0.02, y + 0.012); ctx.arc(x, y + 0.004, 0.024, 0.6, 3); });
      disc(ctx, kit.leaf, x + 0.012, y - 0.012, 0.009);
    });
  },
  // Folded cloth
  (ctx, kit, from, to, rand, tone) => rowsOf(from, to, 0.135, 2, rand, (x, y, own) => {
    const color = bright(kit, tone + own[2] * 6);
    const mark = contrastingColor(color, [bright(kit, tone + 2), kit.pale, kit.ink], 1.35);
    placed(ctx, x, y, 1, () => {
      box(ctx, lerpColor(color, kit.ink, 0.35), -0.055, -0.044, 0.118, 0.1, 0.01);
      box(ctx, color, -0.06, -0.052, 0.118, 0.1, 0.01);
      if (own[1] < 0.4) for (const dx of [-0.04, -0.008, 0.024]) box(ctx, mark, dx, -0.052, 0.014, 0.1);
      else if (own[1] < 0.7) for (const dx of [-0.034, 0.0, 0.034]) for (const dy of [-0.028, 0.0, 0.028]) disc(ctx, mark, dx, dy, 0.0085);
      else { box(ctx, mark, -0.06, -0.012, 0.118, 0.02); box(ctx, mark, -0.012, -0.052, 0.022, 0.1); }
      line(ctx, withAlpha(kit.ink, 0.3), 0.006, () => { ctx.moveTo(-0.06, 0.0); ctx.lineTo(0.058, 0.0); });
    }, (own[0] - 0.5) * 0.16);
  }),
  // Bananas
  (ctx, kit, from, to, rand) => rowsOf(from, to, 0.17, 2, rand, (x, y, own) => placed(ctx, x, y, 1, () => {
    for (let i = 0; i < 5; i++) {
      const a = -0.75 + i * 0.34;
      line(ctx, i % 2 ? kit.gold : lerpColor(kit.gold, kit.ink, 0.12), 0.03, () => { ctx.moveTo(-0.05, 0); ctx.quadraticCurveTo(0.02, Math.sin(a) * 0.075, 0.062, Math.sin(a) * 0.064); });
      disc(ctx, kit.ink, 0.068, Math.sin(a) * 0.063, 0.008);
    }
    disc(ctx, kit.leafDark, -0.055, 0, 0.019);
  }, own[0] * 3 - 1.5)),
  // Oranges in a heap
  (ctx, kit, from, to, rand) => {
    const fruit = lerpColor(kit.gold, kit.red, 0.42);
    for (const [lanes, r, tint] of [[3, 0.052, 0.2], [2, 0.05, 0]] as const) rowsOf(from + (lanes === 2 ? 0.05 : 0), to - (lanes === 2 ? 0.05 : 0), 0.1, lanes, rand, (x, y, own) => {
      const py = lanes === 2 ? y * 0.5 : y;
      disc(ctx, lerpColor(fruit, kit.ink, tint + 0.12), x + 0.006, py + 0.006, r);
      disc(ctx, lerpColor(fruit, kit.ink, tint), x, py, r * 0.94);
      disc(ctx, withAlpha(kit.pale, 0.55), x - 0.014, py - 0.016, 0.011);
      if (own[2] < 0.35) disc(ctx, kit.leaf, x + 0.016, py + 0.008, 0.02, 0.009, own[0] * 6);
    });
  },
  // Fish on banana leaves
  (ctx, kit, from, to, rand, tone) => {
    box(ctx, kit.leafDark, from - 0.02, -0.16, to - from + 0.04, 0.32, 0.03);
    line(ctx, kit.leaf, 0.01, () => { for (let x = from; x < to; x += 0.045) { ctx.moveTo(x, 0); ctx.lineTo(x + 0.04, -0.16); ctx.moveTo(x, 0); ctx.lineTo(x + 0.04, 0.16); } });
    rowsOf(from, to, 0.11, 2, rand, (x, y, own) => placed(ctx, x, y * 0.78, 1, () => {
      const color = own[2] < 0.6 ? lerpColor(kit.pale, kit.water, 0.42) : bright(kit, tone);
      shape(ctx, color, () => { ctx.moveTo(-0.085, 0); ctx.quadraticCurveTo(-0.02, -0.05, 0.05, -0.006); ctx.lineTo(0.088, -0.033); ctx.lineTo(0.08, 0.033); ctx.lineTo(0.05, 0.006); ctx.quadraticCurveTo(-0.02, 0.05, -0.085, 0); });
      line(ctx, kit.pale, 0.007, () => { ctx.moveTo(-0.04, 0.014); ctx.quadraticCurveTo(0, 0.026, 0.035, 0.008); });
      disc(ctx, kit.ink, -0.058, -0.009, 0.0075);
    }, (y > 0 ? 1 : -1) * Math.PI / 2 + (own[0] - 0.5) * 0.3));
  },
  // Spices and peppers in round baskets
  (ctx, kit, from, to, rand, tone) => rowsOf(from, to, 0.175, 2, rand, (x, y, own) => {
    disc(ctx, kit.strawDark, x, y, 0.084);
    line(ctx, kit.straw, 0.013, () => ctx.arc(x, y, 0.074, 0, TAU));
    const color = [kit.red, kit.gold, kit.leaf, bright(kit, tone)][Math.floor(own[2] * 4)];
    if (own[1] < 0.5) {
      disc(ctx, lerpColor(color, kit.ink, 0.22), x, y, 0.062);
      disc(ctx, color, x - 0.008, y - 0.008, 0.045);
      disc(ctx, lerpColor(color, kit.pale, 0.35), x - 0.014, y - 0.014, 0.022);
    } else {
      disc(ctx, lerpColor(color, kit.ink, 0.5), x, y, 0.062);
      line(ctx, color, 0.018, () => { for (let i = 0; i < 7; i++) { const a = i * 0.9 + own[0] * 3; ctx.moveTo(x + Math.cos(a) * 0.045, y + Math.sin(a) * 0.045); ctx.quadraticCurveTo(x + Math.cos(a + 1) * 0.02, y + Math.sin(a + 1) * 0.02, x - Math.cos(a) * 0.028, y - Math.sin(a) * 0.028); } });
    }
  }),
  // Coconuts, some open with a straw
  (ctx, kit, from, to, rand, tone) => rowsOf(from, to, 0.118, 2, rand, (x, y, own) => {
    disc(ctx, kit.ink, x, y, 0.066);
    disc(ctx, lerpColor(kit.wood, kit.woodLight, 0.35), x, y, 0.06);
    if (own[2] < 0.45) {
      disc(ctx, kit.pale, x, y, 0.049);
      disc(ctx, lerpColor(kit.pale, kit.water, 0.4), x, y, 0.033);
      line(ctx, bright(kit, tone), 0.011, () => { ctx.moveTo(x, y); ctx.lineTo(x + 0.05, y - 0.05); });
    } else line(ctx, kit.woodDark, 0.009, () => { for (const a of [0.4, 1.4, 2.4, 3.6, 5]) { ctx.moveTo(x + Math.cos(a) * 0.02, y + Math.sin(a) * 0.02); ctx.lineTo(x + Math.cos(a + 0.25) * 0.05, y + Math.sin(a + 0.25) * 0.05); } });
  }),
  // Cabbages
  (ctx, kit, from, to, rand) => rowsOf(from, to, 0.17, 2, rand, (x, y, own) => {
    for (const [r, color] of [[0.08, kit.leafDark], [0.062, kit.leaf], [0.042, kit.leafLight], [0.022, kit.pale]] as const) shape(ctx, color, () => {
      for (let i = 0; i < 6; i++) { const a = (i / 6) * TAU + own[0] * 3 + r * 20; ctx.moveTo(x + Math.cos(a) * r * 0.5 + r * 0.55, y + Math.sin(a) * r * 0.5); ctx.arc(x + Math.cos(a) * r * 0.5, y + Math.sin(a) * r * 0.5, r * 0.55, 0, TAU); }
    });
  }),
  // Small painted parasols
  (ctx, kit, from, to, rand, tone) => rowsOf(from, to, 0.2, 2, rand, (x, y, own) => parasol(ctx, kit, x, y, 0.095, tone + Math.floor(own[2] * 6), own[0] * 3)),
  // Round loaves and buns
  (ctx, kit, from, to, rand) => {
    box(ctx, kit.pale, from - 0.02, -0.15, to - from + 0.04, 0.3, 0.02);
    rowsOf(from, to, 0.105, 3, rand, (x, y, own) => {
      const crust = lerpColor(kit.gold, kit.wood, 0.25 + own[2] * 0.4);
      disc(ctx, lerpColor(crust, kit.ink, 0.25), x + 0.004, y * 0.92 + 0.005, 0.046, 0.04);
      disc(ctx, crust, x, y * 0.92, 0.044, 0.037);
      line(ctx, lerpColor(crust, kit.pale, 0.6), 0.008, () => { ctx.moveTo(x - 0.022, y * 0.92 - 0.012); ctx.lineTo(x + 0.02, y * 0.92 + 0.012); ctx.moveTo(x - 0.022, y * 0.92 + 0.012); ctx.lineTo(x + 0.02, y * 0.92 - 0.012); });
    });
  },
  // A flock of ducks on the way to market
  (ctx, kit, from, to, rand) => {
    box(ctx, kit.straw, from - 0.02, -0.15, to - from + 0.04, 0.3, 0.03);
    line(ctx, kit.strawDark, 0.007, () => { for (let x = from; x < to; x += 0.05) for (const y of [-0.11, -0.03, 0.06, 0.12]) { ctx.moveTo(x, y); ctx.lineTo(x + 0.03, y + 0.012); } });
    rowsOf(from, to, 0.16, 2, rand, (x, y, own) => placed(ctx, x, y * 0.8, 0.1, () => duck(ctx, kit, own[2] < 0.6 ? kit.pale : kit.gold), (own[0] - 0.5) * 2.4));
  },
  // Pineapples
  (ctx, kit, from, to, rand) => rowsOf(from, to, 0.13, 2, rand, (x, y, own) => placed(ctx, x, y, 1, () => {
    for (let i = 0; i < 5; i++) line(ctx, i % 2 ? kit.leaf : kit.leafDark, 0.018, () => { ctx.moveTo(0.035, 0); ctx.lineTo(0.095, (i - 2) * 0.022); });
    disc(ctx, lerpColor(kit.gold, kit.wood, 0.2), -0.015, 0, 0.062, 0.045);
    line(ctx, lerpColor(kit.gold, kit.ink, 0.45), 0.006, () => { for (let i = -2; i <= 2; i++) { ctx.moveTo(-0.045 + i * 0.022, -0.035); ctx.lineTo(0.0 + i * 0.022, 0.035); ctx.moveTo(0.0 + i * 0.022, -0.035); ctx.lineTo(-0.045 + i * 0.022, 0.035); } });
  }, (own[0] - 0.5) * 0.7 + (y > 0 ? 0.5 : -0.5))),
];

function duck(ctx: Ctx, kit: Kit, coat: string) {
  shape(ctx, coat, () => { ctx.moveTo(-0.85, 0); ctx.bezierCurveTo(-0.5, -0.5, 0.35, -0.5, 0.45, 0); ctx.bezierCurveTo(0.35, 0.5, -0.5, 0.5, -0.85, 0); });
  line(ctx, lerpColor(coat, kit.ink, 0.25), 0.07, () => { ctx.moveTo(0.1, -0.24); ctx.quadraticCurveTo(-0.3, -0.26, -0.6, -0.06); ctx.moveTo(0.1, 0.24); ctx.quadraticCurveTo(-0.3, 0.26, -0.6, 0.06); });
  poly(ctx, kit.red, [[0.8, -0.12], [1.08, -0.07], [1.08, 0.07], [0.8, 0.12]]);
  disc(ctx, coat, 0.62, 0, 0.26);
  for (const side of [-1, 1]) disc(ctx, kit.ink, 0.72, side * 0.15, 0.045);
}

function parasol(ctx: Ctx, kit: Kit, x: number, y: number, r: number, tone: number, turn: number) {
  const main = bright(kit, tone);
  const other = contrastingColor(main, [tone % 2 ? kit.pale : bright(kit, tone + 3), kit.pale, lerpColor(main, kit.ink, 0.38)], 1.35);
  const ribs = 10;
  placed(ctx, x, y, r, () => {
    for (let i = 0; i < ribs; i++) {
      const [a, b] = [(i / ribs) * TAU, ((i + 1) / ribs) * TAU];
      shape(ctx, i % 2 ? other : main, () => { ctx.moveTo(0, 0); ctx.lineTo(Math.cos(a), Math.sin(a)); ctx.quadraticCurveTo(Math.cos((a + b) / 2) * 0.96, Math.sin((a + b) / 2) * 0.96, Math.cos(b), Math.sin(b)); });
    }
    line(ctx, contrastingColor(main, [kit.ink, kit.pale], 1.6), 0.035, () => ctx.arc(0, 0, 0.62, 0, TAU));
    line(ctx, withAlpha(kit.ink, 0.35), 0.02, () => { for (let i = 0; i < ribs; i++) { const a = (i / ribs) * TAU; ctx.moveTo(0, 0); ctx.lineTo(Math.cos(a) * 0.98, Math.sin(a) * 0.98); } });
  }, turn);
  // The far half lies in shade
  shape(ctx, withAlpha(kit.ink, 0.16), () => ctx.arc(x, y, r * 0.98, -Math.PI * 0.2, Math.PI * 0.8));
  disc(ctx, kit.ink, x, y, r * 0.09);
  disc(ctx, kit.gold, x, y, r * 0.055);
}

interface Person { skin: string; hair: string; shirt: string; hat: string; band: string; }

/** Somebody from above, looking to the right. One unit is a shoulder's width. */
function drawPerson(ctx: Ctx, kit: Kit, who: Person, hat: number, hands: readonly Dot[]) {
  line(ctx, who.shirt, 0.24, () => { hands.forEach(([x, y], i) => { const side = i === 0 ? -1 : 1; ctx.moveTo(0, side * 0.36); ctx.lineTo(x * 0.6, mix(side * 0.42, y, 0.6)); }); });
  line(ctx, who.skin, 0.17, () => { hands.forEach(([x, y], i) => { const side = i === 0 ? -1 : 1; ctx.moveTo(x * 0.6, mix(side * 0.42, y, 0.6)); ctx.lineTo(x, y); }); });
  disc(ctx, who.shirt, 0, 0, 0.28, 0.52);
  if (hat < 0.45) {
    // Cone of woven palm
    disc(ctx, withAlpha(kit.ink, 0.3), 0.07, 0.07, 0.5);
    disc(ctx, kit.straw, 0.02, 0, 0.5);
    shape(ctx, lerpColor(kit.straw, kit.ink, 0.16), () => { ctx.moveTo(0.02, 0); ctx.arc(0.02, 0, 0.5, -0.5, 1.9); });
    line(ctx, kit.strawDark, 0.022, () => { for (let i = 0; i < 12; i++) { const a = (i / 12) * TAU; ctx.moveTo(0.02, 0); ctx.lineTo(0.02 + Math.cos(a) * 0.48, Math.sin(a) * 0.48); } ctx.moveTo(0.36, 0); ctx.arc(0.02, 0, 0.34, 0, TAU); });
    disc(ctx, kit.strawDark, 0.02, 0, 0.05);
  } else if (hat < 0.72) {
    disc(ctx, withAlpha(kit.ink, 0.3), 0.07, 0.07, 0.42);
    disc(ctx, who.hat, 0.03, 0, 0.42);
    line(ctx, who.band, 0.08, () => ctx.arc(0.02, 0, 0.24, 0, TAU));
    disc(ctx, lerpColor(who.hat, kit.pale, 0.25), 0.01, 0, 0.19);
  } else {
    disc(ctx, who.skin, 0.08, 0, 0.23);
    disc(ctx, who.hair, 0, 0, 0.25);
    disc(ctx, who.hair, -0.2, 0, 0.13);
    disc(ctx, who.band, -0.12, 0, 0.07, 0.11);
  }
}

// ── A crowd of boats on an endless plane ────────────────────────────────────

interface Hull { x: number; y: number; angle: number; half: number; reach: number; own: number[]; rand: Rand; }

/** Shortest way from a point to the line inside a hull. */
function toHull({ x, y, half }: Hull, cos: number, sin: number, px: number, py: number): number {
  const [dx, dy] = [px - x, py - y];
  const along = Math.max(-half, Math.min(half, dx * cos + dy * sin));
  return Math.hypot(dx - along * cos, dy - along * sin);
}

/** Space between a hull and a new one of the given place, course and size. Below 0 they overlap. */
function spaceBetween(a: Hull, x: number, y: number, angle: number, half: number, reach: number): number {
  const [ca, sa, cb, sb] = [Math.cos(a.angle), Math.sin(a.angle), Math.cos(angle), Math.sin(angle)];
  const both = a.reach + reach;
  if (half === 0) return toHull(a, ca, sa, x, y) - both;
  // Two lines that cross have no space at all
  const turn = ca * sb - sa * cb;
  if (Math.abs(turn) > 1e-6) {
    const [dx, dy] = [x - a.x, y - a.y];
    if (Math.abs((dx * sb - dy * cb) / turn) <= a.half && Math.abs((dx * sa - dy * ca) / turn) <= half) return -both;
  }
  const b = { x, y, half } as Hull;
  return Math.min(
    toHull(a, ca, sa, x - cb * half, y - sb * half),
    toHull(a, ca, sa, x + cb * half, y + sb * half),
    toHull(b, cb, sb, a.x - ca * a.half, a.y - sa * a.half),
    toHull(b, cb, sb, a.x + ca * a.half, a.y + sa * a.half),
  ) - both;
}

interface CrowdTier { half: number; reach: number; cell: number; rounds: number; tries: number; keep: number; margin: number; }

/**
 * Fill the plane with boats that lie against each other. Cells three apart
 * never touch, so nine classes of cells are filled one after the other and the
 * same place gets the same boat on every canvas.
 */
function crowdOf(place: (...at: number[]) => Rand, tiers: readonly CrowdTier[], halfX: number, halfY: number, course: (x: number, y: number) => number): Hull[][] {
  const bucketSize = 0.3;
  const buckets = new Map<number, Hull[]>();
  const keyOf = (i: number, j: number) => i * 65536 + j;
  const longest = Math.max(...tiers.map(({ half, reach }) => half + reach));
  return tiers.map((tier, index) => {
    const { half, reach, cell } = tier;
    const size = half + reach;
    const [cols, rows] = [Math.ceil((halfX + tier.margin) / cell), Math.ceil((halfY + tier.margin) / cell)];
    const mine: Hull[] = [];
    for (let round = 0; round < tier.rounds; round++) for (let kind = 0; kind < 9; kind++) {
      const [kx, ky] = [(kind * 4) % 3, Math.floor(((kind * 4) % 9) / 3)];
      for (let j = -rows + modulo(ky + rows, 3); j <= rows; j += 3) for (let i = -cols + modulo(kx + cols, 3); i <= cols; i += 3) {
        const random = place(index, round, j, i);
        const [flip, chance] = [random(), random()];
        if (chance > tier.keep) continue;
        const far = size + longest + cell * 0.71;
        const others: Hull[] = [];
        for (let v = Math.floor((j * cell - far) / bucketSize); v <= Math.floor((j * cell + far) / bucketSize); v++) for (let u = Math.floor((i * cell - far) / bucketSize); u <= Math.floor((i * cell + far) / bucketSize); u++) {
          for (const other of buckets.get(keyOf(u, v)) ?? []) if (Math.hypot(other.x - i * cell, other.y - j * cell) < other.half + other.reach + size + cell * 0.71) others.push(other);
        }
        let found: { x: number; y: number; angle: number; gap: number } | undefined;
        for (let k = 0; k < tier.tries; k++) {
          const [a, b, c] = [random(), random(), random()];
          const [x, y] = [(i + a - 0.5) * cell, (j + b - 0.5) * cell];
          const angle = course(x, y) + (c - 0.5) * 0.6 + (flip < 0.5 ? Math.PI : 0);
          let gap = 0.3;
          for (const other of others) {
            gap = Math.min(gap, spaceBetween(other, x, y, angle, half, reach));
            if (gap < 0) break;
          }
          // Boats look for company: the closest free place wins
          if (gap >= 0 && (!found || gap < found.gap)) found = { x, y, angle, gap };
        }
        if (!found) continue;
        const hull = { x: found.x, y: found.y, angle: found.angle, half, reach, own: rolls(random, 16), rand: random };
        mine.push(hull);
        const key = keyOf(Math.floor(hull.x / bucketSize), Math.floor(hull.y / bucketSize));
        const bucket = buckets.get(key);
        if (bucket) bucket.push(hull);
        else buckets.set(key, [hull]);
      }
    }
    return mine;
  });
}

// scheme-mode: semantic — the palette's blue over bg is the canal, all other colours are paint, fruit and cloth
export const canalMarketBoats: PatternGenerator = {
  name: 'canal-market-boats',
  displayName: 'Canal Market Boats',
  description:
    'A floating market from straight above: long wooden boats crowd the canal, full of melons, flowers, pots, straw hats, hot soup, fish and folded cloth, with rowers, parasols, ducks and ripples. River, food, travel, Asia.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boatLength = getParam(options, paramDefs, 'boatLength');
    const cargo = getParam(options, paramDefs, 'cargo');
    const crowding = getParam(options, paramDefs, 'crowding');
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
    const colors = found.length > 0 ? found : [0.2, 0.42, 0.62].map((t) => lerpColor(ink, pale, t));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const blue = nearestHue(colors, 205);
    const green = nearestHue(colors, 130);
    const warmth = hasWarmth(colors);
    const water = found.length === 0 ? lerpColor(bg, night ? pale : ink, night ? 0.16 : 0.3) : night ? lerpColor(bg, blue, 0.34) : lerpColor(daylight(blue, 62), pale, 0.1);
    const ripple = night ? lerpColor(water, pale, 0.24) : lerpColor(water, pale, 0.55);
    const deep = lerpColor(water, ink, 0.34);
    const wood = warmth ? lerpColor(nearestHue(colors, 26), ink, 0.34) : lerpColor(ink, pale, 0.38);
    const gold = nearestHue(colors, 46);
    const strong = colors.filter((color) => contrastRatio(color, pale) >= 1.25);
    const straw = lerpColor(warmth ? gold : lerpColor(gold, pale, 0.45), pale, 0.42);
    const kit: Kit = {
      ink,
      pale,
      water,
      leaf: lerpColor(green, pale, 0.08),
      leafDark: lerpColor(green, ink, 0.36),
      leafLight: lerpColor(green, pale, 0.5),
      red: nearestHue(colors, 8),
      gold,
      straw,
      strawDark: lerpColor(straw, wood, 0.6),
      wood,
      woodDark: lerpColor(wood, ink, 0.45),
      woodLight: lerpColor(wood, pale, 0.42),
      clay: lerpColor(nearestHue(colors, 16), wood, 0.4),
      skins: warmth ? ['#e3ad82', '#c48a5e', '#9a6240', '#74482f'] : [lerpColor(pale, ink, 0.12), lerpColor(pale, ink, 0.28)],
      brights: strong.length > 0 ? strong : [lerpColor(pale, ink, 0.5)],
    };

    // ── The crowd ──
    const half = 0.31 * boatLength;
    const beam = 0.31 * BEAM * mix(1, boatLength, 0.5) + 0.004;
    const [lean, p1, p2, p3] = [scene[0] * TAU, scene[1] * TAU, scene[2] * TAU, scene[3] * TAU];
    const course = (x: number, y: number) => lean + 0.95 * Math.sin(x * 1.25 + p1 + 0.9 * Math.sin(y * 1.05 + p2)) + 0.6 * Math.sin(y * 1.5 - x * 0.45 + p3);
    const [boats, coracles, floats] = crowdOf(place, [
      { half: half - beam * 0.9, reach: beam * 0.98, cell: half * 1.06, rounds: 3, tries: 14, keep: 0.3 + crowding * 0.7, margin: 2 },
      { half: 0, reach: 0.068, cell: 0.13, rounds: 1, tries: 9, keep: 0.12 + crowding * 0.68, margin: 0.4 },
      { half: 0, reach: 0.026, cell: 0.075, rounds: 1, tries: 3, keep: 0.75, margin: 0.1 },
    ], width / 2 / unit, height / 2 / unit, course);
    const seenBoats = boats.filter(({ x, y }) => inPicture(x, y, half * 1.25));
    const seenCoracles = coracles.filter(({ x, y }) => inPicture(x, y, 0.13));

    ctx.fillStyle = water;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const px = 1 / unit;

    // Calm glints between the boats
    const glint = 0.11;
    line(ctx, lerpColor(water, ripple, 0.55), Math.max(0.0035, px), () => {
      for (let j = Math.floor(-height / 2 / unit / glint) - 1; j <= height / 2 / unit / glint + 1; j++) for (let i = Math.floor(-width / 2 / unit / glint) - 1; i <= width / 2 / unit / glint + 1; i++) {
        const own = rolls(place(20, j, i), 4);
        if (own[0] > 0.6) continue;
        const [x, y, w] = [(i + own[1]) * glint, (j + own[2]) * glint, mix(0.015, 0.04, own[3])];
        ctx.moveTo(x - w, y);
        ctx.quadraticCurveTo(x - w * 0.5, y - w * 0.3, x, y);
        ctx.quadraticCurveTo(x + w * 0.5, y + w * 0.3, x + w, y);
      }
    });

    // Rings of ripples around the whole crowd
    const outlines = () => {
      for (const { x, y, angle } of seenBoats) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(angle);
        ctx.scale(half, beam / BEAM);
        traceHull(ctx);
        ctx.restore();
      }
      for (const { x, y } of seenCoracles) { ctx.moveTo(x + 0.062, y); ctx.arc(x, y, 0.062, 0, TAU); }
    };
    for (const [wide, color] of [[0.092, ripple], [0.082, water], [0.05, ripple], [0.036, water]] as const) line(ctx, color, wide, outlines);

    // Shadows on the water
    ctx.save();
    ctx.translate(0.011, 0.014);
    shape(ctx, deep, outlines);
    ctx.restore();

    const personOf = (own: readonly number[], at: number): Person => {
      const skin = pick(kit.skins, own[at]);
      const shirt = contrastingColor(skin, [bright(kit, own[at + 1] * 7), ...kit.brights, ink], 1.45);
      const hat = contrastingColor(shirt, [bright(kit, own[at + 2] * 7 + 1), pale], 1.3);
      return { skin, shirt, hat, hair: contrastingColor(skin, [ink, pale], 1.8), band: contrastingColor(hat, [bright(kit, own[at + 2] * 7 + 3), ink, pale], 1.35) };
    };

    const above: (() => void)[] = [];
    for (const boat of seenBoats) {
      const { x, y, angle, own, rand: random } = boat;
      const squash = beam / BEAM / half;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      ctx.scale(half, half);
      const painted = own[2] < 0.6;
      const hull = painted ? bright(kit, own[3] * 7) : own[3] < 0.5 ? kit.wood : lerpColor(kit.wood, kit.woodLight, 0.4);
      const rim = painted ? contrastingColor(hull, [pale, kit.woodLight, ink], 1.35) : contrastingColor(hull, [kit.woodLight, pale], 1.3);
      const trim = contrastingColor(hull, [bright(kit, own[4] * 7), pale, ink], 1.35);
      ctx.save();
      ctx.scale(1, squash);
      shape(ctx, hull, () => traceHull(ctx));
      ctx.save();
      ctx.beginPath();
      traceHull(ctx);
      ctx.clip();
      shape(ctx, withAlpha(ink, 0.25), () => { ctx.moveTo(-1, 0.02); ctx.quadraticCurveTo(0, 0.3, 1, 0.02); ctx.lineTo(1, 0.4); ctx.lineTo(-1, 0.4); });
      // Painted bow with an ornament
      poly(ctx, trim, [[0.66, -0.4], [1.1, -0.4], [1.1, 0.4], [0.66, 0.4], [0.75, 0]]);
      ctx.restore();
      line(ctx, rim, Math.max(0.018, px / half), () => traceHull(ctx, -0.012));
      if (own[5] < 0.5) for (const [dx, dy] of [[0.8, 0], [0.84, -0.035], [0.84, 0.035], [0.88, 0]]) disc(ctx, bright(kit, own[4] * 7 + 2), dx, dy, 0.026);
      else for (const side of [-1, 1]) { disc(ctx, pale, 0.82, side * 0.05, 0.028, 0.02); disc(ctx, ink, 0.826, side * 0.05, 0.012); }
      // The inside, with ribs
      const inside = () => { ctx.moveTo(-0.8, 0); ctx.bezierCurveTo(-0.7, -0.14, -0.4, -0.162, 0, -0.162); ctx.bezierCurveTo(0.35, -0.162, 0.55, -0.15, 0.68, -0.04); ctx.quadraticCurveTo(0.7, 0, 0.68, 0.04); ctx.bezierCurveTo(0.55, 0.15, 0.35, 0.162, 0, 0.162); ctx.bezierCurveTo(-0.4, 0.162, -0.7, 0.14, -0.8, 0); };
      shape(ctx, kit.woodDark, inside);
      ctx.save();
      ctx.beginPath();
      inside();
      ctx.clip();
      line(ctx, kit.wood, 0.014, () => { for (let k = -4; k <= 4; k++) { ctx.moveTo(k * 0.16, -0.2); ctx.lineTo(k * 0.16, 0.2); } ctx.moveTo(-0.8, 0); ctx.lineTo(0.7, 0); });
      const load = Math.floor(own[6] * LOADS.length);
      const to = mix(0.18, 0.63, (cargo - 0.5) / 0.5);
      ctx.scale(1.16, 1.16);
      LOADS[load](ctx, kit, -0.4 / 1.16, to / 1.16, random, Math.floor(own[7] * 7));
      ctx.restore();
      box(ctx, kit.woodLight, -0.47, -0.15, 0.05, 0.3, 0.01);
      ctx.restore();

      // Rower at the stern
      const side = own[8] < 0.5 ? 1 : -1;
      const reachOut = own[9];
      placed(ctx, -0.63, 0, 0.2, () => drawPerson(ctx, kit, personOf(own, 10), own[13], [[0.32, side > 0 ? 0.1 : -0.42], [0.3, side > 0 ? 0.42 : -0.1]]));
      ctx.restore();
      above.push(() => {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(angle);
        ctx.scale(half, half);
        // Paddle, with rings where it dips in
        const [bx, by] = [-0.5 + reachOut * 0.2, side * (BEAM + 0.17)];
        line(ctx, ripple, 0.012, () => { for (const r of [0.07, 0.115]) { ctx.moveTo(bx + r, by); ctx.ellipse(bx, by, r, r * 0.8, 0, 0, TAU); } });
        line(ctx, kit.woodLight, 0.022, () => { ctx.moveTo(-0.585, side * -0.05); ctx.lineTo(bx, by); });
        placed(ctx, bx, by, 1, () => disc(ctx, painted ? trim : kit.woodLight, 0, 0, 0.065, 0.03), Math.atan2(by + side * 0.05, bx + 0.585));
        if (load === 4) line(ctx, withAlpha(pale, 0.75), 0.02, () => { for (const [dx, dy] of [[-0.2, -0.03], [-0.12, 0.05], [-0.26, 0.06]]) { ctx.moveTo(dx, dy); ctx.bezierCurveTo(dx + 0.09, dy - 0.05, dx - 0.03, dy - 0.12, dx + 0.07, dy - 0.19); } });
        if (own[14] < 0.3 && load !== 12) {
          const [ux, r] = [mix(-0.12, 0.18, own[15]), 0.29];
          disc(ctx, withAlpha(ink, 0.3), ux + 0.03, 0.035, r);
          parasol(ctx, kit, ux, 0, r, Math.floor(own[4] * 7) + 1, own[15] * 3);
        } else if (own[14] > 0.62) {
          // A seller or a guest sits by the goods
          const at = to < 0.45 ? to + 0.1 : 0.56;
          if (at < 0.6) placed(ctx, at, 0, 0.19, () => drawPerson(ctx, kit, personOf(own, 7), own[12], [[0.34, -0.3], [0.34, 0.3]]), own[15] < 0.5 ? Math.PI : 0.4);
        }
        ctx.restore();
      });
    }

    // Round basket boats
    for (const { x, y, angle, own, rand: random } of seenCoracles) placed(ctx, x, y, 0.062, () => {
      disc(ctx, kit.strawDark, 0, 0, 1);
      line(ctx, kit.straw, 0.09, () => { for (let k = 0; k < 14; k++) { const a = (k / 14) * TAU; ctx.moveTo(Math.cos(a) * 0.84, Math.sin(a) * 0.84); ctx.lineTo(Math.cos(a + 0.2) * 0.97, Math.sin(a + 0.2) * 0.97); } });
      disc(ctx, kit.woodDark, 0, 0, 0.78);
      if (own[2] < 0.5) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(0, 0, 0.76, 0, TAU);
        ctx.clip();
        ctx.scale(4.6, 4.6);
        pick([LOADS[0], LOADS[1], LOADS[7], LOADS[9], LOADS[10], LOADS[11]], own[3])(ctx, kit, -0.19, 0.19, random, Math.floor(own[4] * 7));
        ctx.restore();
      } else {
        placed(ctx, -0.08, 0, 0.9, () => drawPerson(ctx, kit, personOf(own, 5), own[9], [[0.5, -0.34], [0.5, 0.34]]));
        disc(ctx, bright(kit, own[4] * 7), 0.5, 0, 0.16);
      }
    }, angle);
    for (const draw of above) draw();

    // Ducks, lily pads and petals in the gaps
    for (const { x, y, angle, own } of floats) {
      if (!inPicture(x, y, 0.05)) continue;
      if (own[2] < 0.24) placed(ctx, x, y, 0.025, () => {
        line(ctx, ripple, 0.12, () => { ctx.moveTo(-0.7, -0.5); ctx.lineTo(-1.7, -1.0); ctx.moveTo(-0.7, 0.5); ctx.lineTo(-1.7, 1.0); });
        duck(ctx, kit, own[3] < 0.6 ? pale : kit.gold);
      }, angle);
      else if (own[2] < 0.55) placed(ctx, x, y, 0.023, () => {
        shape(ctx, kit.leaf, () => { ctx.moveTo(0, 0); ctx.arc(0, 0, 1, 0.3, TAU - 0.15); });
        line(ctx, kit.leafDark, 0.09, () => { for (let k = 1; k < 7; k++) { ctx.moveTo(0, 0); ctx.lineTo(Math.cos(k * 0.85) * 0.75, Math.sin(k * 0.85) * 0.75); } });
        if (own[4] < 0.45) for (let k = 0; k < 6; k++) disc(ctx, k % 2 ? pale : lerpColor(kit.red, pale, 0.4), 0.2 + Math.cos(k * 1.05) * 0.26, Math.sin(k * 1.05) * 0.26, 0.26, 0.14, k * 1.05);
      }, angle);
      else for (let k = 0; k < 3; k++) disc(ctx, bright(kit, own[3] * 7), x + (own[4 + k] - 0.5) * 0.045, y + (own[7 + k] - 0.5) * 0.045, 0.0062, 0.0038, own[5 + k] * 6);
    }
    ctx.restore();
  },
};
