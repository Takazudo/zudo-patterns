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
  hasWarmth,
  nearestHue,
  pictureTest,
  tossLayout,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stairwellSize', label: 'Stairwell Size', min: 0.8, max: 1.12, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'turns', label: 'Turns', min: 2, max: 5, step: 0.5, defaultValue: 3 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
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
  gold: string;
  deep: string;
  wood: string;
  leaf: string;
  water: string;
  light: string;
  skins: readonly string[];
  brights: readonly string[];
}

const bright = (kit: Kit, index: number) => kit.brights[modulo(Math.floor(index), kit.brights.length)];

// ── People from above, about 1 wide, walking to the right ───────────────────

interface Look { skin: string; coat: string; hair: string; extra: string; kind: number; }

function walker(ctx: Ctx, kit: Kit, { skin, coat, hair, extra, kind }: Look) {
  disc(ctx, kit.ink, 0.3, -0.13, 0.13, 0.07);
  disc(ctx, kit.ink, -0.24, 0.13, 0.13, 0.07);
  line(ctx, coat, 0.15, () => { ctx.moveTo(0, -0.34); ctx.quadraticCurveTo(0.16, -0.42, 0.24, -0.3); ctx.moveTo(0, 0.34); ctx.quadraticCurveTo(-0.14, 0.44, -0.22, 0.36); });
  disc(ctx, skin, 0.26, -0.28, 0.07);
  disc(ctx, coat, 0, 0, 0.22, 0.42);
  disc(ctx, withAlpha(kit.ink, 0.16), -0.05, 0.1, 0.15, 0.3);
  if (kind === 1) { disc(ctx, extra, 0, 0, 0.36); disc(ctx, lerpColor(extra, kit.pale, 0.35), 0, 0, 0.2); line(ctx, kit.ink, 0.045, () => ctx.arc(0, 0, 0.2, 0, TAU)); return; }
  if (kind === 2) {
    const cover = extra === kit.pale ? kit.water : extra;
    for (let k = 0; k < 8; k++) { const a = (k / 8) * TAU; shape(ctx, k % 2 ? kit.pale : cover, () => { ctx.moveTo(0.05, 0); ctx.lineTo(0.05 + Math.cos(a) * 0.62, Math.sin(a) * 0.62); ctx.lineTo(0.05 + Math.cos(a + TAU / 8) * 0.62, Math.sin(a + TAU / 8) * 0.62); }); }
    disc(ctx, kit.ink, 0.05, 0, 0.06);
    return;
  }
  disc(ctx, skin, 0.07, 0, 0.16, 0.15);
  disc(ctx, hair, 0, 0, 0.18, 0.185);
  if (kind === 0) disc(ctx, hair, -0.17, 0, 0.09);
  if (kind === 3) { box(ctx, extra, -0.42, -0.2, 0.24, 0.4, 0.08); line(ctx, withAlpha(kit.ink, 0.35), 0.035, () => { ctx.moveTo(-0.3, -0.18); ctx.lineTo(-0.3, 0.18); }); }
  if (kind === 4) { box(ctx, kit.wood, -0.18, 0.36, 0.5, 0.17, 0.05); line(ctx, kit.gold, 0.035, () => { ctx.moveTo(-0.05, 0.36); ctx.lineTo(-0.05, 0.53); ctx.moveTo(0.18, 0.36); ctx.lineTo(0.18, 0.53); }, 'butt'); }
  if (kind === 5) { disc(ctx, extra, 0.38, 0, 0.19); for (let k = 0; k < 5; k++) disc(ctx, bright(kit, k), 0.38 + Math.cos(k * 1.26) * 0.1, Math.sin(k * 1.26) * 0.1, 0.055); }
}

// ── What waits at the bottom, inside a circle of radius 1 ───────────────────

type Surprise = (ctx: Ctx, kit: Kit, tone: number) => void;

const SURPRISES: readonly Surprise[] = [
  // Sleeping cat on a round rug
  (ctx, kit, tone) => {
    disc(ctx, bright(kit, tone), 0, 0, 0.94);
    line(ctx, kit.pale, 0.07, () => ctx.arc(0, 0, 0.8, 0, TAU));
    const coat = contrastingColor(bright(kit, tone), [kit.pale, kit.ink], 1.8);
    line(ctx, coat, 0.44, () => ctx.arc(0, 0.02, 0.33, 0.5, 5.3));
    disc(ctx, coat, 0.04, 0.02, 0.16);
    line(ctx, withAlpha(coat === kit.pale ? kit.ink : kit.pale, 0.35), 0.03, () => ctx.arc(0.08, 0.06, 0.17, 0.9, 3.4));
    line(ctx, coat, 0.16, () => ctx.arc(0, 0.02, 0.56, 0.1, 1.9));
    disc(ctx, coat, 0.26, -0.24, 0.25, 0.23);
    for (const [x, y] of [[0.14, -0.46], [0.46, -0.36]]) poly(ctx, coat, [[x - 0.09, y + 0.09], [x + 0.02, y - 0.14], [x + 0.11, y + 0.08]]);
    const fur = lerpColor(coat, coat === kit.pale ? kit.ink : kit.pale, 0.4);
    line(ctx, fur, 0.05, () => { for (const a of [1.2, 1.8, 2.4, 3.0, 3.6]) { ctx.moveTo(Math.cos(a) * 0.44, 0.02 + Math.sin(a) * 0.44); ctx.lineTo(Math.cos(a) * 0.27, 0.02 + Math.sin(a) * 0.27); } });
    line(ctx, fur, 0.035, () => { ctx.moveTo(0.16, -0.24); ctx.quadraticCurveTo(0.2, -0.19, 0.24, -0.23); ctx.moveTo(0.33, -0.2); ctx.quadraticCurveTo(0.37, -0.15, 0.41, -0.19); });
  },
  // Grand piano and its player
  (ctx, kit, tone) => {
    disc(ctx, lerpColor(kit.pale, bright(kit, tone), 0.3), 0, 0, 0.96);
    placed(ctx, 0.04, -0.06, 1, () => {
      const body = () => { ctx.moveTo(-0.52, 0.32); ctx.lineTo(-0.52, -0.62); ctx.bezierCurveTo(-0.5, -0.92, 0.02, -0.9, 0.06, -0.56); ctx.bezierCurveTo(0.08, -0.2, 0.52, -0.3, 0.52, 0.06); ctx.lineTo(0.52, 0.32); ctx.closePath(); };
      shape(ctx, kit.ink, body);
      ctx.save(); ctx.scale(0.86, 0.86); ctx.translate(0, -0.03); shape(ctx, kit.gold, body); ctx.restore();
      line(ctx, withAlpha(kit.ink, 0.5), 0.018, () => { for (let k = 0; k < 9; k++) { const x = -0.38 + k * 0.095; ctx.moveTo(x, 0.12); ctx.lineTo(x - 0.03, k < 5 ? -0.64 + k * 0.03 : -0.18); } });
      poly(ctx, kit.ink, [[-0.5, 0.12], [0.5, 0.12], [0.5, 0.2], [-0.5, 0.2]]);
      box(ctx, kit.pale, -0.46, 0.2, 0.92, 0.17);
      line(ctx, kit.ink, 0.034, () => { for (let k = 0; k < 13; k++) if (k % 7 !== 2 && k % 7 !== 6) { ctx.moveTo(-0.4 + k * 0.066, 0.2); ctx.lineTo(-0.4 + k * 0.066, 0.29); } }, 'butt');
    });
    box(ctx, bright(kit, tone + 2), -0.2, 0.5, 0.48, 0.2, 0.05);
    placed(ctx, 0.04, 0.55, 0.62, () => walker(ctx, kit, { skin: kit.skins[0], coat: bright(kit, tone + 1), hair: kit.ink, extra: kit.pale, kind: 0 }), -Math.PI / 2);
  },
  // Pond with fish and lilies
  (ctx, kit, tone) => {
    disc(ctx, lerpColor(kit.pale, kit.ink, 0.3), 0, 0, 0.98);
    disc(ctx, kit.water, 0, 0, 0.88);
    line(ctx, lerpColor(kit.water, kit.pale, 0.4), 0.035, () => { for (const [x, y, r] of [[0.3, 0.34, 0.2], [0.3, 0.34, 0.34], [-0.4, -0.3, 0.16]]) { ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, TAU); } });
    for (const [x, y, a, c] of [[-0.24, 0.3, 0.5, 0], [0.2, -0.36, 2.6, 1], [0.42, 0.26, -1.3, 2]]) placed(ctx, x, y, 0.32, () => { const color = c === 1 ? kit.pale : c === 2 ? kit.gold : bright(kit, tone); shape(ctx, color, () => { ctx.moveTo(0.8, 0); ctx.bezierCurveTo(0.5, -0.36, -0.2, -0.3, -0.5, 0); ctx.bezierCurveTo(-0.2, 0.3, 0.5, 0.36, 0.8, 0); }); poly(ctx, color, [[-0.4, 0], [-0.95, -0.32], [-0.78, 0], [-0.95, 0.32]]); disc(ctx, c === 1 ? bright(kit, tone) : kit.pale, 0.16, 0, 0.2, 0.16); }, a);
    for (const [x, y, r] of [[-0.5, -0.1, 0.2], [0.04, 0.62, 0.17], [0.58, -0.22, 0.18], [-0.22, -0.6, 0.15]]) { shape(ctx, kit.leaf, () => { ctx.moveTo(x, y); ctx.arc(x, y, r, 0.4, TAU - 0.1); }); }
    for (let k = 0; k < 7; k++) disc(ctx, kit.pale, -0.5 + Math.cos(k * 0.9) * 0.07, -0.1 + Math.sin(k * 0.9) * 0.07, 0.05);
    disc(ctx, kit.gold, -0.5, -0.1, 0.045);
  },
  // Compass rose
  (ctx, kit, tone) => {
    disc(ctx, bright(kit, tone), 0, 0, 0.94);
    disc(ctx, kit.pale, 0, 0, 0.8);
    for (let k = 0; k < 8; k++) { const [a, r] = [(k / 8) * TAU, k % 2 ? 0.5 : 0.76]; for (const s of [-1, 1]) poly(ctx, s > 0 ? bright(kit, tone + (k % 2 ? 2 : 1)) : kit.ink, [[0, 0], [Math.cos(a + (s * TAU) / 16) * 0.2, Math.sin(a + (s * TAU) / 16) * 0.2], [Math.cos(a) * r, Math.sin(a) * r]]); }
    disc(ctx, kit.gold, 0, 0, 0.1);
  },
  // Fountain
  (ctx, kit, tone) => {
    disc(ctx, lerpColor(kit.pale, kit.ink, 0.22), 0, 0, 0.92);
    disc(ctx, kit.water, 0, 0, 0.78);
    line(ctx, lerpColor(kit.water, kit.pale, 0.55), 0.04, () => { for (const r of [0.66, 0.5]) { ctx.moveTo(r, 0); ctx.arc(0, 0, r, 0, TAU); } });
    disc(ctx, lerpColor(kit.pale, kit.ink, 0.14), 0, 0, 0.32);
    disc(ctx, kit.water, 0, 0, 0.25);
    line(ctx, kit.pale, 0.05, () => { for (let k = 0; k < 10; k++) { const a = (k / 10) * TAU; ctx.moveTo(Math.cos(a) * 0.1, Math.sin(a) * 0.1); ctx.lineTo(Math.cos(a) * 0.56, Math.sin(a) * 0.56); } });
    for (let k = 0; k < 10; k++) disc(ctx, kit.pale, Math.cos((k / 10) * TAU) * 0.6, Math.sin((k / 10) * TAU) * 0.6, 0.05);
    disc(ctx, bright(kit, tone), 0, 0, 0.11);
  },
  // Tea for two
  (ctx, kit, tone) => {
    for (let i = -3; i < 3; i++) for (let j = -3; j < 3; j++) if (Math.hypot(i + 0.5, j + 0.5) < 3.2) box(ctx, (i + j) % 2 ? kit.pale : lerpColor(kit.pale, bright(kit, tone + 1), 0.5), i * 0.3, j * 0.3, 0.301, 0.301);
    for (const s of [-1, 1]) placed(ctx, s * 0.62, 0, 0.72, () => walker(ctx, kit, { skin: kit.skins[s > 0 ? 1 : 0], coat: bright(kit, tone + 2 + s), hair: s > 0 ? kit.ink : kit.wood, extra: kit.gold, kind: 6 }), s > 0 ? Math.PI : 0);
    disc(ctx, bright(kit, tone), 0, 0, 0.38);
    disc(ctx, kit.pale, 0, 0, 0.32);
    for (const [x, y, r] of [[-0.17, 0.05, 0.085], [0.17, -0.05, 0.085]]) { disc(ctx, bright(kit, tone + 1), x, y, r); disc(ctx, kit.wood, x, y, r * 0.6); }
    disc(ctx, bright(kit, tone + 3), 0, 0.16, 0.1);
    disc(ctx, kit.gold, 0.02, -0.17, 0.075);
  },
  // Little tree
  (ctx, kit, tone) => {
    disc(ctx, lerpColor(kit.wood, kit.pale, 0.35), 0, 0, 0.94);
    disc(ctx, lerpColor(kit.wood, kit.ink, 0.3), 0, 0, 0.8);
    for (let k = 0; k < 13; k++) disc(ctx, lerpColor(kit.leaf, kit.ink, 0.28), Math.cos(k * 2.4) * 0.17 * Math.sqrt(k), Math.sin(k * 2.4) * 0.17 * Math.sqrt(k), 0.25);
    for (let k = 0; k < 12; k++) disc(ctx, k % 2 ? kit.leaf : lerpColor(kit.leaf, kit.pale, 0.26), Math.cos(k * 2.4 + 0.6) * 0.16 * Math.sqrt(k) - 0.05, Math.sin(k * 2.4 + 0.6) * 0.16 * Math.sqrt(k) - 0.05, 0.16);
    for (let k = 0; k < 8; k++) disc(ctx, bright(kit, tone), Math.cos(k * 2.1) * 0.2 * Math.sqrt(k + 0.5), Math.sin(k * 2.1) * 0.2 * Math.sqrt(k + 0.5), 0.065);
  },
  // Someone looks up and waves
  (ctx, kit, tone) => {
    disc(ctx, bright(kit, tone), 0, 0, 0.94);
    for (let k = 0; k < 12; k++) poly(ctx, k % 2 ? kit.pale : lerpColor(bright(kit, tone), kit.pale, 0.25), [[0, 0], [Math.cos((k / 12) * TAU) * 0.82, Math.sin((k / 12) * TAU) * 0.82], [Math.cos(((k + 1) / 12) * TAU) * 0.82, Math.sin(((k + 1) / 12) * TAU) * 0.82]]);
    const coat = bright(kit, tone + 2);
    line(ctx, coat, 0.2, () => { ctx.moveTo(-0.16, 0.18); ctx.lineTo(-0.48, -0.2); ctx.moveTo(0.16, 0.18); ctx.lineTo(0.46, 0.3); });
    disc(ctx, kit.skins[1], -0.5, -0.24, 0.1);
    disc(ctx, kit.skins[1], 0.5, 0.32, 0.1);
    disc(ctx, coat, 0, 0.26, 0.32, 0.26);
    disc(ctx, kit.ink, 0, -0.06, 0.29);
    disc(ctx, kit.skins[1], 0, 0.0, 0.235);
    for (const x of [-0.09, 0.09]) disc(ctx, kit.ink, x, -0.03, 0.03);
    line(ctx, kit.ink, 0.035, () => ctx.arc(0, 0.03, 0.1, 0.3, Math.PI - 0.3));
  },
];

// ── Outlines of the wells: distance from the middle in a direction ──────────

const polygon = (sides: number) => (a: number) => Math.cos(Math.PI / sides) / Math.cos(modulo(a, TAU / sides) - Math.PI / sides);
const FORMS: readonly ((a: number) => number)[] = [
  () => 1,
  // Oval
  (a) => 0.74 / Math.hypot(0.74 * Math.cos(a), Math.sin(a)) * 1.01,
  // Square with round corners
  (a) => 0.82 * (Math.abs(Math.cos(a)) ** 7 + Math.abs(Math.sin(a)) ** 7) ** (-1 / 7),
  // The shell gets its form from its own way of shrinking
  () => 1,
  // Eight corners
  (a) => polygon(8)(a) * 1.02,
  // Four leaves
  (a) => 0.9 + 0.1 * Math.cos(4 * a),
];
const SHELL = 3;

// scheme-mode: semantic — a dark mix is the depth, the lightest colour is stone and the glow below, the others are carpets, tiles and clothes
export const spiralStairwellViews: PatternGenerator = {
  name: 'spiral-stairwell-views',
  displayName: 'Spiral Stairwell Views',
  description:
    'Looking straight down into spiral stairwells: round, oval, square and shell-shaped, with ornate railings, carpets and patterned steps, people on their way down, and a cat, a piano or a pond far below. Architecture, vertigo.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stairwellSize = getParam(options, paramDefs, 'stairwellSize');
    const turns = getParam(options, paramDefs, 'turns');
    const visitors = getParam(options, paramDefs, 'visitors');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.min(width, height) / granularity;
    const place = forkPlaces(rand);
    const scene = rolls(place(90), 8);
    const inPicture = pictureTest({ width, height }, { unit });
    const px = 1 / unit;

    // ── Colours ──
    const light = (color: string) => contrastRatio(color, '#000000');
    const byLight = [bg, ...fgColors].sort((p, q) => light(q) - light(p));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = byLight.filter((color) => color !== pale && color !== ink);
    const plain = found.length === 0;
    const colors = plain ? [0.3, 0.52, 0.74].map((t) => lerpColor(ink, pale, t)) : found;
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const warmth = hasWarmth(colors);
    const blue = nearestHue(colors, 215);
    const deep = lerpColor(ink, blue, plain ? 0 : 0.14);
    const ground = night ? lerpColor(ink, blue, 0.3) : lerpColor(pale, plain ? ink : blue, 0.12);
    const apart = (a: string, b: string) => Math.hypot(...hexToRgb(a).map((part, i) => part - hexToRgb(b)[i]));
    const strong = colors.filter((color) => apart(color, ground) > 80);
    const gold = plain ? lerpColor(ink, pale, 0.86) : nearestHue(colors, 44);
    const kit: Kit = {
      ink,
      pale,
      gold,
      deep,
      wood: warmth ? lerpColor(nearestHue(colors, 26), ink, 0.5) : lerpColor(pale, ink, 0.6),
      leaf: nearestHue(colors, 130),
      water: plain ? lerpColor(ink, pale, 0.45) : blue,
      light: lerpColor(gold, pale, 0.55),
      skins: warmth ? ['#e0ac84', '#a86f48', '#f0c8a4', '#7a4a30'] : [lerpColor(pale, ink, 0.1), lerpColor(pale, ink, 0.32)],
      brights: strong.length > 0 ? strong : [lerpColor(ink, pale, 0.5)],
    };
    const lookOf = (own: readonly number[]): Look => {
      const skin = pick(kit.skins, own[0]);
      const coat = contrastingColor(skin, [0, 1, 2, 3].map((k) => bright(kit, own[1] * 11 + k)).concat(ink, pale), 1.45);
      return { skin, coat, hair: own[2] < 0.55 ? ink : own[2] < 0.8 ? kit.wood : gold, extra: contrastingColor(coat, [bright(kit, own[3] * 9), bright(kit, own[3] * 9 + 1), pale], 1.3), kind: Math.floor(own[4] * 6.99) };
    };

    // ── Floor between the wells ──
    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const tile = 0.075;
    const second = lerpColor(ground, night ? pale : ink, night ? 0.09 : 0.1);
    const third = lerpColor(ground, bright(kit, scene[0] * 9), 0.45);
    const layIn = Math.floor(scene[1] * 3);
    for (let j = Math.floor(-halfH / tile) - 1; j * tile < halfH + tile; j++) for (let i = Math.floor(-halfW / tile) - 1; i * tile < halfW + tile; i++) {
      const [x, y] = [i * tile, j * tile];
      if (layIn === 0) { if (modulo(i + j, 2) === 0) box(ctx, second, x, y, tile, tile); if (modulo(i, 2) === 0 && modulo(j, 2) === 0) poly(ctx, third, [[x, y - 0.012], [x + 0.012, y], [x, y + 0.012], [x - 0.012, y]]); }
      else if (layIn === 1) { poly(ctx, modulo(j, 2) ? second : ground, modulo(i, 2) ? [[x, y], [x + tile, y + tile * 0.5], [x + tile, y + tile * 1.5], [x, y + tile]] : [[x, y + tile * 0.5], [x + tile, y], [x + tile, y + tile], [x, y + tile * 1.5]]); }
      else { if (modulo(i + j, 2) === 0) poly(ctx, second, [[x + tile / 2, y], [x + tile, y + tile / 2], [x + tile / 2, y + tile], [x, y + tile / 2]]); if (modulo(i, 3) === 0 && modulo(j, 3) === 0) disc(ctx, third, x, y, 0.009); }
    }

    // ── One well, drawn from the bottom up. R is its radius on our floor. ──
    const drawWell = (x: number, y: number, R: number, tier: number, own: readonly number[], deal: number, seat: ReturnType<typeof forkPlaces>) => {
      const formIndex = [0, 3, 2, 1, 4, 5][modulo(deal, 6)];
      const form = FORMS[formIndex];
      const shell = formIndex === SHELL;
      const design = modulo(deal * 5 + Math.floor(own[0] * 2), 8);
      const rail = modulo(deal + Math.floor(own[1] * 2), 5);
      const way = own[2] < 0.5 ? 1 : -1;
      const start = own[3] * TAU;
      const tone = Math.floor(own[4] * 9) + deal;
      const [main, carpet] = [bright(kit, tone), contrastingColor(bright(kit, tone), [bright(kit, tone + 2), bright(kit, tone + 1), pale, ink], 1.4)];
      const stone = night ? lerpColor(pale, ink, 0.12) : pale;
      const wallColor = lerpColor(bright(kit, tone + 3), stone, 0.35);
      const count = tier === 0 ? turns : tier === 1 ? Math.max(2, turns - 0.5) : 2;
      const around = tier === 0 ? 24 : tier === 1 ? 20 : 12;
      const inner = shell ? 0.6 : 0.65;
      const lowest = shell ? 0.3 : 0.4;
      const size = (tau: number) => (shell ? lowest ** (Math.max(-0.3, tau) / count) : 1 / (1 + ((1 / lowest - 1) / count) * Math.max(-0.3, tau)));
      const shift = R * (shell ? 0.36 : 0.2);
      const lean = own[5] * TAU;
      const at = (a: number, r: number, tau: number): [number, number] => {
        const s = size(tau);
        const reach = R * r * s * form(a);
        return [x + Math.cos(lean) * shift * (1 - s) + Math.cos(a) * reach, y + Math.sin(lean) * shift * (1 - s) + Math.sin(a) * reach];
      };
      const shade = (color: string, tau: number) => lerpColor(color, deep, clamp01(0.06 + (1 - size(tau)) * 0.86) * 0.86);
      const whole = Math.round(count * around);
      const turn = (j: number) => start + (way * TAU * j) / around;
      const fine = R * unit > 46;
      const PARTS = R * unit > 90 ? 80 : fine ? 32 : 16;
      const ringPath = (r: number, tau: number) => { for (let k = 0; k < PARTS * 2; k++) { const p = at((k / (PARTS * 2)) * TAU, r, tau); if (k === 0) ctx.moveTo(...p); else ctx.lineTo(...p); } ctx.closePath(); };
      /** On the shell the opening itself is a spiral. */
      const opening = (grow: number) => { if (!shell) { ringPath(1 + grow, 0); return; } for (let k = 0; k <= PARTS * 2; k++) { const p = at(start + (way * TAU * k) / (PARTS * 2), 1 + grow, k / (PARTS * 2)); if (k === 0) ctx.moveTo(...p); else ctx.lineTo(...p); } ctx.closePath(); };

      // Rim in the floor
      shape(ctx, withAlpha(ink, 0.2), () => { ctx.save(); ctx.translate(R * 0.02, R * 0.03); opening(0.15); ctx.restore(); });
      shape(ctx, stone, () => opening(0.135));
      shape(ctx, main, () => opening(0.11));
      if (fine) {
        const marks = around * 2;
        for (let k = 0; k < marks; k++) {
          const a = start + (way * TAU * (k + 0.5)) / marks;
          const tau = shell ? (k + 0.5) / marks : 0;
          const [mx, my] = at(a, 1.068, tau);
          if (rail % 2) disc(ctx, stone, mx, my, R * 0.017);
          else placed(ctx, mx, my, R * 0.024, () => poly(ctx, stone, [[-1, 0], [0, -1], [1, 0], [0, 1]]), a);
        }
      }
      shape(ctx, stone, () => opening(0.03));

      // Wall: darker the farther down, with lit windows
      shape(ctx, shade(wallColor, 0.1), () => opening(0));
      const rings = fine ? 8 : 4;
      if (!shell) for (let k = 1; k <= rings; k++) { const tau = (k / rings) * count; shape(ctx, shade(wallColor, tau + 0.15), () => ringPath(1, tau)); if (fine) line(ctx, withAlpha(ink, 0.25), R * 0.006, () => ringPath(1, tau)); }
      if (fine && !shell) for (let k = 0; k < 9; k++) { const a = start + way * TAU * (0.42 + k * 0.062); const [t0, t1] = [0.1, 0.3]; const w = 0.055; shape(ctx, kit.light, () => { ctx.moveTo(...at(a - w, 1, t1)); ctx.lineTo(...at(a + w, 1, t1)); ctx.lineTo(...at(a + w, 1, t0)); ctx.lineTo(...at(a, 1, t0 - 0.05)); ctx.lineTo(...at(a - w, 1, t0)); }); }

      // The floor far below, in a pool of light
      const [bx, by] = at(0, 0, count);
      const low = R * size(count);
      shape(ctx, shade(stone, count * 0.7), () => ringPath(1, count));
      for (const [r, t] of [[0.92, 0.3], [0.78, 0.6]] as const) shape(ctx, lerpColor(shade(stone, count * 0.7), kit.light, t), () => ringPath(r, count));
      const pool = low * inner * 0.86;
      placed(ctx, bx, by, pool, () => { disc(ctx, kit.light, 0, 0, 1.22); SURPRISES[modulo(deal * 3 + Math.floor(own[6] * 2), SURPRISES.length)](ctx, kit, tone + 1); }, own[7] * TAU);

      // Steps, the deepest first
      const guests: { step: number; look: Look; r: number; up: boolean }[] = [];
      for (let k = 0; k < Math.ceil(count * 3.4); k++) {
        const roll = rolls(seat(30, k), 8);
        if (roll[5] < visitors * (tier === 2 ? 0.3 : 0.72)) guests.push({ step: Math.floor((k + roll[6] * 0.7) * (around / 3.4)), look: lookOf(roll), r: mix(inner + 0.11, 0.86, roll[7]), up: k % 2 === 0 });
      }
      const lift = 0.25;
      // Its posts lean outwards, because we look down from above. It is drawn two steps late, so no tread covers it.
      const railing = (j: number) => {
        const tau = j / around;
        const [a, b] = [turn(j), turn(j + 1)];
        const mid = (a + b) / 2;
        const railColor = shade(rail % 2 ? gold : night ? pale : ink, tau * 0.7);
        const thin = Math.max(R * 0.0085 * size(tau), px * 0.55);
        if (fine || j % 2 === 0) line(ctx, railColor, thin, () => {
          const [foot, head] = [at(mid, inner, tau), at(mid, inner, tau - lift)];
          ctx.moveTo(...foot);
          ctx.lineTo(...head);
          if (!fine) return;
          const [fa, ha, fb, hb] = [at(a, inner, tau), at(a, inner, tau - lift), at(b, inner, tau), at(b, inner, tau - lift)];
          if (rail === 1) { ctx.moveTo(...fa); ctx.quadraticCurveTo(...ha, ...at(mid, inner, tau - lift * 0.5)); ctx.quadraticCurveTo(...fb, ...hb); }
          else if (rail === 2) { ctx.moveTo(...fa); ctx.lineTo(...hb); ctx.moveTo(...ha); ctx.lineTo(...fb); }
          else if (rail === 3) { const [cx, cy] = at(b, inner, tau - lift * 0.5); const r = Math.hypot(hb[0] - fb[0], hb[1] - fb[1]) * 0.42; ctx.moveTo(cx + r, cy); ctx.arc(cx, cy, r, 0, TAU); }
          else if (rail === 4) { ctx.moveTo(...fa); ctx.quadraticCurveTo(...at(mid, inner, tau - lift * 1.1), ...fb); }
          else { ctx.moveTo(...fb); ctx.lineTo(...hb); }
        });
        const ha = at(turn(j - 0.1), inner, tau - lift - 0.1 / around);
        const hb = at(b, inner, tau + 1 / around - lift);
        line(ctx, shade(rail % 2 ? lerpColor(gold, pale, 0.25) : main, tau * 0.6), Math.max(R * 0.021 * size(tau), px), () => { ctx.moveTo(...ha); ctx.lineTo(...hb); });
      };
      for (let j = whole - 1; j >= 0; j--) {
        const tau = j / around;
        const [a, b] = [turn(j), turn(j + 1)];
        const mid = (a + b) / 2;
        const sector = (r0: number, r1: number, t0 = 0, t1 = 1) => { const [p, q] = [mix(a, b, t0), mix(a, b, t1)]; ctx.moveTo(...at(p, r0, tau)); ctx.lineTo(...at(p, r1, tau)); ctx.lineTo(...at((p + q) / 2, r1, tau)); ctx.lineTo(...at(q, r1, tau)); ctx.lineTo(...at(q, r0, tau)); ctx.lineTo(...at((p + q) / 2, r0, tau)); ctx.closePath(); };
        // What the turn above throws onto the one below
        shape(ctx, withAlpha(deep, 0.3), () => sector(inner * 0.86, inner));
        const odd = j % 2 === 0;
        const base = design === 1 ? (odd ? stone : ink) : design === 4 ? bright(kit, tone + j) : design === 0 || design === 6 ? kit.wood : design === 3 ? lerpColor(ink, pale, 0.28) : odd ? stone : lerpColor(stone, ink, 0.12);
        shape(ctx, shade(base, tau), () => sector(inner, 1));
        if (R * unit > 15) {
          const c = (color: string) => shade(color, tau);
          if (design === 0) { shape(ctx, c(lerpColor(kit.wood, pale, 0.2)), () => { sector(inner, inner + 0.06); sector(0.94, 1); }); shape(ctx, c(main), () => sector(inner + 0.09, 0.91)); shape(ctx, c(carpet), () => { sector(inner + 0.115, inner + 0.135); sector(0.865, 0.885); }); }
          if (design === 1) shape(ctx, c(odd ? ink : stone), () => { sector(inner + 0.04, inner + 0.07); sector(0.93, 0.96); });
          if (design === 2) for (let k = 0; k < 4; k++) shape(ctx, c([main, carpet, gold, main][(k + (odd ? 0 : 2)) % 4]), () => { const [r0, r1] = [mix(inner + 0.03, 0.97, k / 4), mix(inner + 0.03, 0.97, (k + 1) / 4)]; ctx.moveTo(...at(mid, r0, tau)); ctx.lineTo(...at(b, (r0 + r1) / 2, tau)); ctx.lineTo(...at(mid, r1, tau)); ctx.lineTo(...at(a, (r0 + r1) / 2, tau)); ctx.closePath(); });
          if (design === 3) line(ctx, c(gold), Math.max(R * 0.006, px * 0.6), () => { for (let k = 0; k < 4; k++) { const [r0, r1] = [mix(inner + 0.02, 0.98, k / 4), mix(inner + 0.02, 0.98, (k + 1) / 4)]; ctx.moveTo(...at(a, r0, tau)); ctx.lineTo(...at(b, r1, tau)); ctx.moveTo(...at(a, r1, tau)); ctx.lineTo(...at(b, r0, tau)); } });
          if (design === 4) shape(ctx, c(stone), () => { sector(inner + 0.05, inner + 0.075); sector(0.92, 0.945); });
          if (design === 5) { shape(ctx, c(main), () => { ctx.moveTo(...at(a, inner + 0.06, tau)); ctx.lineTo(...at(mid, 0.93, tau)); ctx.lineTo(...at(b, inner + 0.06, tau)); ctx.closePath(); }); shape(ctx, c(carpet), () => { ctx.moveTo(...at(a, inner + 0.06, tau)); ctx.lineTo(...at(mid, 0.78, tau)); ctx.lineTo(...at(b, inner + 0.06, tau)); ctx.closePath(); }); }
          if (design === 6) { shape(ctx, c(main), () => sector(inner + 0.1, 0.9)); shape(ctx, c(odd ? gold : stone), () => { const r = (inner + 1) / 2; ctx.moveTo(...at(mid, r - 0.075, tau)); ctx.lineTo(...at(mix(a, b, 0.82), r, tau)); ctx.lineTo(...at(mid, r + 0.075, tau)); ctx.lineTo(...at(mix(a, b, 0.18), r, tau)); ctx.closePath(); }); }
          if (design === 7) for (const [k, r] of [inner + 0.07, (inner + 1) / 2, 0.93].entries()) { const [dx, dy] = at(mix(a, b, k === 1 ? 0.68 : 0.34), r, tau); disc(ctx, c(k === 1 ? carpet : main), dx, dy, R * 0.026 * size(tau)); }
        }
        // Edge of the step and the shadow on the next one down
        shape(ctx, withAlpha(deep, 0.34), () => sector(inner, 1, 0, 0.16));
        line(ctx, shade(lerpColor(stone, base, 0.3), tau), Math.max(R * 0.007 * size(tau), px * 0.6), () => { ctx.moveTo(...at(b, inner, tau)); ctx.lineTo(...at(b, 1, tau)); }, 'butt');
        // Side of the flight
        shape(ctx, shade(rail % 2 ? gold : main, tau), () => sector(inner - 0.03, inner + 0.012, -0.04, 1.04));
        for (const guest of guests) {
          if (guest.step !== j) continue;
          const [gx, gy] = at(mid, guest.r, tau);
          const [hx, hy] = at(mid + way * 0.05 * (guest.up ? -1 : 1), guest.r, tau);
          const tall = Math.min(0.058, R * 0.42) * size(tau);
          disc(ctx, withAlpha(deep, 0.4), gx + tall * 0.12, gy + tall * 0.16, tall * 0.44);
          placed(ctx, gx, gy, tall, () => walker(ctx, kit, guest.look), Math.atan2(hy - gy, hx - gx));
        }
        if (j + 2 < whole) railing(j + 2);
      }
      for (let j = Math.min(1, whole - 1); j >= 0; j--) railing(j);

      // Railing around the opening, with a gap where the stairs begin
      const gap = tier === 2 ? 0.1 : 0.075;
      const run = Array.from({ length: PARTS * 2 + 1 }, (_, k) => gap + (k / (PARTS * 2)) * (1 - gap));
      const line2 = (r: number) => run.forEach((t, k) => { const p = at(start + way * TAU * t, r, shell ? t : 0); if (k === 0) ctx.moveTo(...p); else ctx.lineTo(...p); });
      line(ctx, withAlpha(ink, 0.3), R * 0.03, () => { ctx.save(); ctx.translate(R * 0.012, R * 0.018); line2(1.012); ctx.restore(); });
      line(ctx, rail % 2 ? gold : main, Math.max(R * 0.03, px), () => line2(1.012));
      if (fine) line(ctx, lerpColor(rail % 2 ? gold : main, pale, 0.45), R * 0.008, () => line2(1.018));
      for (const t of [gap, 1]) { const [kx, ky] = at(start + way * TAU * t, 1.012, shell ? t : 0); disc(ctx, ink, kx, ky, R * 0.036); disc(ctx, gold, kx, ky, R * 0.025); }
    };

    const layout = tossLayout(place(1), {
      width,
      height,
      granularity,
      gap: 0.03,
      tiers: [{ radius: 0.32, jitter: 0.05 }, { radius: 0.192, jitter: 0.1 }, { radius: 0.083, jitter: 0.2, fill: 0.85 }],
    });

    // People, plants and benches on the floor, where no well is
    const taken = layout.map(({ x, y, r }) => [(x - width / 2) / unit, (y - height / 2) / unit, r / unit] as const);
    const step = 0.105;
    for (let j = Math.floor(-halfH / step) - 1; j * step < halfH + step; j++) for (let i = Math.floor(-halfW / step) - 1; i * step < halfW + step; i++) {
      const own = rolls(place(3, i, j), 12);
      const [x, y] = [(i + own[0]) * step, (j + own[1]) * step];
      if (own[2] > 0.25 + visitors * 0.6 || !inPicture(x, y, 0.06)) continue;
      if (taken.some(([tx, ty, tr]) => (tx - x) ** 2 + (ty - y) ** 2 < (tr + 0.03) ** 2)) continue;
      if (own[3] < 0.24) { disc(ctx, withAlpha(ink, 0.2), x + 0.004, y + 0.006, 0.024); disc(ctx, bright(kit, own[4] * 9), x, y, 0.02); for (let k = 0; k < 8; k++) { const a = k * 0.785 + own[5] * 3; disc(ctx, k % 2 ? kit.leaf : lerpColor(kit.leaf, pale, 0.25), x + Math.cos(a) * 0.017, y + Math.sin(a) * 0.017, 0.015, 0.007, a); } continue; }
      disc(ctx, withAlpha(ink, 0.24), x + 0.006, y + 0.008, 0.024);
      placed(ctx, x, y, 0.058, () => walker(ctx, kit, lookOf(own.slice(4))), own[9] * TAU);
    }

    for (const item of layout) {
      const [x, y] = [(item.x - width / 2) / unit, (item.y - height / 2) / unit];
      const own = rolls(item.rand, 10);
      const cell = [0.62, 0.4, 0.2][item.tier];
      const deal = modulo(Math.round(x / cell) * 5 + Math.round(y / cell) * 2 + item.tier * 3 + Math.floor(scene[2] * 40), 40);
      const seat = forkPlaces(item.rand);
      if (inPicture(x, y, item.r / unit * 1.1)) drawWell(x, y, (item.r / unit / 1.2) * stairwellSize, item.tier, own, deal, seat);
    }
    ctx.restore();
  },
};
