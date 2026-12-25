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
import {
  contrastingColor,
  forkPlaces,
  forkRand,
  hasWarmth,
  nearestHue,
  tossLayout,
  traceClosedPath,
  type Rand,
  type TossItem,
  type TossTier,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'snowSize', label: 'Snow Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wardrobe', label: 'Wardrobe', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'thaw', label: 'Thaw', min: 0.1, max: 1, step: 0.05, defaultValue: 0.35 },
  granularityParam({ min: 0.7 }),
];

type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const TAU = Math.PI * 2;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const glow = (color: string) => contrastRatio(color, '#000000');

/** The same hue at another lightness. Greys stay grey. */
function relight(color: string, lightness: number, most = 62): string {
  const { h, s } = rgbToHsl(...hexToRgb(color));
  return rgbToHex(...hslToRgb(h, Math.min(s, most), lightness));
}

function rect(ctx: Ctx, color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  if (r === 0) ctx.rect(x, y, w, h);
  else ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

/** Outline of an ellipse, or a part of it. */
function hoop(ctx: Ctx, color: string, width: number, x: number, y: number, rx: number, ry = rx, from = 0, to = TAU) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, from, to);
  ctx.stroke();
}

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.stroke();
}

/** Smooth open path through all points. */
function traceCurve(ctx: Ctx, points: readonly Dot[], join = false) {
  const last = points.length - 1;
  if (join) ctx.lineTo(points[0][0], points[0][1]);
  else ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 0; i < last; i++) {
    const [before, from, to, after] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(last, i + 2)]];
    ctx.bezierCurveTo(from[0] + (to[0] - before[0]) / 6, from[1] + (to[1] - before[1]) / 6, to[0] - (after[0] - from[0]) / 6, to[1] - (after[1] - from[1]) / 6, to[0], to[1]);
  }
}

function curve(ctx: Ctx, color: string, width: number, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  traceCurve(ctx, points);
  ctx.stroke();
}

function traceShape(ctx: Ctx, points: readonly Dot[]) {
  traceClosedPath(ctx, points.map(([x, y]) => ({ x, y })));
}

/** Closed smooth shape through all points. */
function shape(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  traceShape(ctx, points);
  ctx.fill();
}

/** Draw something of its own size at a spot. */
function place(ctx: Ctx, x: number, y: number, size: number, draw: () => void, turn = 0, mirror = 1) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size * mirror, size);
  draw();
  ctx.restore();
}

/** Paint only inside the shape that `trace` draws. */
function within(ctx: Ctx, trace: () => void, draw: () => void) {
  ctx.save();
  ctx.beginPath();
  trace();
  ctx.clip();
  draw();
  ctx.restore();
}

/**
 * A tossed layout for things that reach far out of their circle: it also returns
 * what stands up to `pad` units outside the picture. The large motif closest to
 * the middle of the picture moves to `focus`, so every picture has a main one.
 */
function wideToss(rand: Rand, view: { width: number; height: number; unit: number; pad: number; focus: Dot }, tiers: readonly TossTier[], gap = 0.01): TossItem[] {
  const { width, height, unit, focus } = view;
  const pad = view.pad + tiers[0].radius * 2;
  const [w, h] = [width + 2 * pad * unit, height + 2 * pad * unit];
  const items = tossLayout(rand, { width: w, height: h, granularity: Math.min(w, h) / unit, tiers, gap });
  const far = ({ x, y }: TossItem) => Math.hypot(x - w / 2, y - h / 2);
  const main = items.filter((item) => item.tier === 0).reduce<TossItem | undefined>((best, item) => (best && far(best) <= far(item) ? best : item), undefined);
  const [dx, dy] = main ? [width / 2 + focus[0] * unit - main.x, height / 2 + focus[1] * unit - main.y] : [-pad * unit, -pad * unit];
  return items.map((item) => ({ ...item, x: item.x + dx, y: item.y + dy }));
}

interface Tones {
  bg: string;
  /** Foregrounds that can be told apart from the background. */
  pool: string[];
  /** More than two usable foregrounds. */
  rich: boolean;
  night: boolean;
  ink: string;
  pale: string;
  /** Colours for clothes and things: with one foreground, its tints. */
  brights: string[];
  skins: string[];
  hairs: string[];
  /** The palette's colour closest to a hue. */
  hue: (degrees: number) => string;
}

function toneSet(bg: string, fgColors: readonly string[]): Tones {
  const visible = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.3);
  const pool = visible.length > 0 ? visible : [contrastingColor(bg, [...fgColors, '#808080'], 1.5)];
  const palest = [bg, ...pool].reduce((best, color) => (glow(color) > glow(best) ? color : best));
  const darkest = [bg, ...pool].reduce((best, color) => (glow(color) < glow(best) ? color : best));
  const rich = pool.length > 2;
  const ink = lerpColor(darkest, '#000000', 0.2);
  const pale = lerpColor(palest, '#ffffff', 0.35);
  const natural = rich && hasWarmth([bg, ...fgColors]);
  return {
    bg,
    pool,
    rich,
    night: glow(bg) < 4.6,
    ink,
    pale,
    brights: rich ? pool : [pool[0], lerpColor(bg, pool[0], 0.55), pale],
    skins: natural
      ? ([[27, 66, 80], [25, 58, 68], [22, 48, 50], [18, 42, 34]] as const).map(([h, s, l]) => rgbToHex(...hslToRgb(h, s, l)))
      : rich
        ? [0.08, 0.26, 0.46, 0.66].map((share) => lerpColor(palest, darkest, share))
        : [pale, lerpColor(pale, ink, 0.8)],
    hairs: natural ? [ink, lerpColor(ink, nearestHue(pool, 25), 0.38), lerpColor(nearestHue(pool, 32), ink, 0.12), lerpColor(pale, ink, 0.25)] : [ink, lerpColor(ink, pale, 0.22)],
    hue: (degrees) => (rich ? nearestHue(pool, degrees) : pool[0]),
  };
}

interface Look {
  skin: string;
  hair: string;
  top: string;
  low: string;
  shoe: string;
  ink: string;
  /** 0 to 1: haircut, skirt or trousers. */
  style: number;
}

/** Clothes that stand out from the backdrop, and skin that stands out from the clothes. */
function dress(tones: Tones, backdrop: string, rand: Rand): Look {
  const [skinRoll, hairRoll, topRoll, lowRoll, style] = [rand(), rand(), rand(), rand(), rand()];
  const { brights, pale, ink, skins, hairs } = tones;
  const top = contrastingColor(backdrop, [pick(brights, topRoll), pick(brights, (topRoll + 0.37) % 1), pale, ink], 1.6);
  const first = Math.floor(skinRoll * skins.length);
  const order = skins.map((_, i) => skins[(first + i) % skins.length]);
  const apart = order.filter((skin) => contrastRatio(skin, top) >= 1.4);
  const skin = contrastingColor(backdrop, apart.length > 0 ? apart : order, 1.3);
  return {
    skin,
    hair: contrastingColor(skin, [pick(hairs, hairRoll), ink, pale], 1.5),
    top,
    low: contrastingColor(top, [pick(brights, lowRoll), ink, pale], 1.4),
    shoe: contrastingColor(backdrop, [ink, pale], 1.5),
    ink,
    style,
  };
}

/** Joints of a figure that is 1 tall, faces right and stands on y = 0. */
interface Pose {
  hip: Dot;
  neck: Dot;
  /** Elbow and hand; the arm behind the body first. */
  arms: readonly (readonly [Dot, Dot])[];
  /** Knee and foot; the leg behind first. */
  legs: readonly (readonly [Dot, Dot])[];
  /** Turn of the head, forwards positive. */
  nod?: number;
}

interface Extras {
  asleep?: boolean;
  /** Bobble hat, brimmed hat, headscarf or hood. */
  hat?: 'bobble' | 'brim' | 'cap' | 'wrap';
  hatColor?: string;
  scarf?: string;
}

function drawHead(ctx: Ctx, look: Look, { asleep, hat, hatColor = look.top }: Extras) {
  const { skin, hair, ink, style } = look;
  if (style > 0.55 && style < 0.78) rect(ctx, hair, -0.115, -0.07, 0.13, 0.2, 0.06);
  disc(ctx, skin, 0, 0, 0.088, 0.097);
  disc(ctx, skin, 0.086, 0.018, 0.02, 0.017);
  ctx.fillStyle = hair;
  ctx.beginPath();
  ctx.moveTo(0.082, -0.05);
  ctx.bezierCurveTo(0.09, -0.15, -0.06, -0.155, -0.1, -0.075);
  ctx.bezierCurveTo(-0.13, -0.01, -0.105, 0.06, -0.07, 0.07);
  ctx.bezierCurveTo(-0.045, 0.05, -0.05, 0.01, -0.035, -0.015);
  ctx.bezierCurveTo(-0.01, -0.035, 0.05, -0.03, 0.082, -0.05);
  ctx.fill();
  if (style > 0.84 && !hat) disc(ctx, hair, -0.06, -0.125, 0.045);
  const trim = lerpColor(hatColor, ink, 0.28);
  if (hat === 'bobble') {
    ctx.fillStyle = hatColor;
    ctx.beginPath();
    ctx.moveTo(-0.108, -0.035);
    ctx.bezierCurveTo(-0.12, -0.2, 0.09, -0.2, 0.094, -0.045);
    ctx.closePath();
    ctx.fill();
    line(ctx, trim, 0.04, [[-0.1, -0.042], [0.088, -0.05]]);
    disc(ctx, trim, -0.015, -0.178, 0.038);
  } else if (hat === 'brim') {
    disc(ctx, hatColor, 0, -0.06, 0.175, 0.035, -0.04);
    rect(ctx, hatColor, -0.085, -0.165, 0.165, 0.11, [0.06, 0.06, 0, 0]);
    line(ctx, trim, 0.026, [[-0.082, -0.078], [0.078, -0.082]], 'butt');
  } else if (hat === 'cap') {
    ctx.fillStyle = hatColor;
    ctx.beginPath();
    ctx.moveTo(-0.105, -0.03);
    ctx.bezierCurveTo(-0.115, -0.17, 0.088, -0.17, 0.09, -0.05);
    ctx.closePath();
    ctx.fill();
    line(ctx, trim, 0.026, [[0.02, -0.045], [0.15, -0.035]]);
  } else if (hat === 'wrap') {
    shape(ctx, hatColor, [[0.075, -0.07], [0.02, -0.125], [-0.09, -0.1], [-0.125, 0], [-0.13, 0.12], [-0.03, 0.12], [-0.02, 0.06], [-0.035, -0.02], [0.02, -0.055]]);
  }
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.beginPath();
  if (asleep) {
    ctx.lineWidth = 0.012;
    ctx.arc(0.045, 0, 0.018, 0.15 * Math.PI, 0.85 * Math.PI);
    ctx.stroke();
  } else {
    ctx.ellipse(0.045, 0.004, 0.011, 0.015, 0, 0, TAU);
    ctx.fill();
  }
}

function figure(ctx: Ctx, look: Look, pose: Pose, extras: Extras = {}) {
  const { hip, neck, arms, legs, nod = 0 } = pose;
  const { skin, top, low, shoe, style } = look;
  const skirt = style > 0.5 && style < 0.9;
  const shoulder: Dot = [neck[0], neck[1] + 0.055];
  const arm = ([elbow, hand]: readonly [Dot, Dot], color: string) => {
    line(ctx, skin, 0.046, [between(elbow, hand, 0.4), hand]);
    line(ctx, color, 0.066, [shoulder, elbow, between(elbow, hand, 0.5)]);
  };
  if (arms.length > 1) arm(arms[0], lerpColor(top, look.ink, 0.22));
  for (const [i, [knee, foot]] of legs.entries()) {
    const tone = i === 0 && legs.length > 1 ? lerpColor(low, look.ink, 0.18) : low;
    line(ctx, skirt ? skin : tone, skirt ? 0.052 : 0.082, [hip, knee, [foot[0], foot[1] - 0.045]]);
    line(ctx, shoe, 0.05, [[foot[0], foot[1] - 0.025], [foot[0] + 0.055, foot[1] - 0.025]]);
  }
  line(ctx, skin, 0.055, [neck, [neck[0] + 0.012, neck[1] - 0.06]]);
  const [dx, dy] = [neck[0] - hip[0], neck[1] - hip[1]];
  const long = Math.hypot(dx, dy) || 1;
  const [nx, ny] = [-dy / long, dx / long];
  ctx.fillStyle = top;
  ctx.strokeStyle = top;
  ctx.lineWidth = 0.05;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const [at, half] of [[shoulder, 0.07], [hip, 0.055], [hip, -0.055], [shoulder, -0.07]] as const) ctx.lineTo(at[0] + nx * half, at[1] + ny * half);
  ctx.closePath();
  ctx.stroke();
  ctx.fill();
  if (skirt) {
    const middle = between(legs[0][0], legs[legs.length - 1][0], 0.5);
    const [sx, sy] = [middle[0] - hip[0], middle[1] - hip[1]];
    const s = Math.hypot(sx, sy) || 1;
    const [px, py] = [-sy / s, sx / s];
    const wide = 0.12 + Math.abs(legs[0][0][0] - legs[legs.length - 1][0][0]) * 0.5;
    const end: Dot = [hip[0] + sx * 1.12, hip[1] + sy * 1.12];
    poly(ctx, low, [[hip[0] + px * 0.082 - (sx / s) * 0.04, hip[1] + py * 0.082 - (sy / s) * 0.04], [end[0] + px * wide, end[1] + py * wide], [end[0] - px * wide, end[1] - py * wide], [hip[0] - px * 0.082 - (sx / s) * 0.04, hip[1] - py * 0.082 - (sy / s) * 0.04]]);
  }
  ctx.save();
  ctx.translate(neck[0] + 0.012, neck[1] - 0.045);
  ctx.rotate(nod);
  ctx.translate(0.008, -0.085);
  drawHead(ctx, look, extras);
  ctx.restore();
  if (extras.scarf) {
    line(ctx, extras.scarf, 0.06, [[neck[0] - 0.045, neck[1] - 0.005], [neck[0] + 0.05, neck[1] + 0.005]]);
    line(ctx, extras.scarf, 0.05, [[neck[0] - 0.03, neck[1]], [neck[0] - 0.13, neck[1] + 0.09]]);
  }
  arm(arms[arms.length - 1], top);
}

const WALK: Pose = { hip: [0, -0.46], neck: [0.04, -0.77], arms: [[[-0.07, -0.6], [-0.12, -0.47]], [[0.14, -0.6], [0.24, -0.52]]], legs: [[[-0.04, -0.23], [-0.17, -0.01]], [[0.09, -0.25], [0.13, 0]]] };
const POINT: Pose = { hip: [0, -0.46], neck: [0.02, -0.77], arms: [[[-0.12, -0.62], [-0.06, -0.48]], [[0.17, -0.74], [0.32, -0.82]]], legs: [[[-0.05, -0.23], [-0.09, 0]], [[0.06, -0.23], [0.08, 0]]], nod: -0.1 };
const CHEER: Pose = { hip: [0, -0.46], neck: [0, -0.78], arms: [[[-0.16, -0.84], [-0.2, -1.0]], [[0.17, -0.84], [0.22, -1.0]]], legs: [[[-0.07, -0.23], [-0.11, 0]], [[0.07, -0.23], [0.1, 0]]], nod: -0.12 };
const STOOP: Pose = { hip: [-0.08, -0.48], neck: [0.2, -0.6], arms: [[[0.24, -0.42], [0.36, -0.34]], [[0.3, -0.42], [0.42, -0.3]]], legs: [[[-0.1, -0.25], [-0.12, 0]], [[-0.02, -0.25], [0.04, 0]]], nod: 0.4 };

interface Paint extends Tones {
  field: string;
  snow: string;
  shade: string;
  lit: string;
  under: string;
  coal: string;
  carrot: string;
  wood: string;
  grass: string;
  water: string;
  metal: string;
  blush: string;
}

/** x, y, half width and half height of a lump of packed snow. */
type Lump = readonly [number, number, number, number];

/** Snow pressed by hand: a rough edge, soft shade, dents and the marks of fingers. */
function lump(ctx: Ctx, { snow, shade, lit, wood }: Paint, [x, y, rx, ry]: Lump, rough: Rand) {
  const bumps = rolls(rough, 22);
  const marks = rolls(rough, 14);
  const edge = (share: number, dx = 0, dy = 0): Dot[] => bumps.map((bump, i) => {
    const a = (i / bumps.length) * TAU;
    const r = share * (0.965 + bump * 0.075);
    return [x + dx * rx + Math.cos(a) * rx * r, y + dy * ry + Math.sin(a) * ry * r];
  });
  const m = Math.min(rx, ry);
  within(ctx, () => traceShape(ctx, edge(1)), () => {
    ctx.fillStyle = shade;
    ctx.fillRect(x - rx * 1.2, y - ry * 1.2, rx * 2.4, ry * 2.4);
    shape(ctx, lerpColor(shade, snow, 0.55), edge(0.98, -0.1, -0.12));
    shape(ctx, snow, edge(0.92, -0.17, -0.2));
    shape(ctx, lit, edge(0.4, -0.34, -0.4));
    for (let k = 0; k < 4; k++) {
      const a = marks[k * 2] * TAU;
      const far = 0.3 + marks[k * 2 + 1] * 0.5;
      const [dx, dy] = [x + Math.cos(a) * rx * far, y + Math.sin(a) * ry * far];
      disc(ctx, lit, dx + m * 0.02, dy + m * 0.035, m * 0.1, m * 0.065);
      disc(ctx, lerpColor(shade, snow, 0.3), dx, dy, m * 0.095, m * 0.055);
    }
    // Four fingers slid along here
    const [fx, fy, turn] = [x + (marks[8] - 0.5) * rx, y + (marks[9] * 0.6 + 0.1) * ry, (marks[10] - 0.5) * 1.6];
    for (let k = 0; k < 4; k++) line(ctx, lerpColor(shade, snow, 0.42), m * 0.05, [[fx + k * m * 0.1 * Math.cos(turn), fy + k * m * 0.1 * Math.sin(turn)], [fx + k * m * 0.1 * Math.cos(turn) - m * 0.24 * Math.sin(turn), fy + k * m * 0.1 * Math.sin(turn) + m * 0.24 * Math.cos(turn)]]);
    const [bx, by] = [x + (marks[11] - 0.5) * rx * 1.3, y + (marks[12] - 0.3) * ry];
    line(ctx, wood, m * 0.03, [[bx, by], [bx + m * 0.12, by - m * 0.05]]);
  });
}

// ── Hats: the head is 1 wide, its top at (0, 0) ─────────────────────────────

type Wear = (ctx: Ctx, paint: Paint, main: string, trim: string) => void;

const bucket: Wear = (ctx, { ink, coal }, main, trim) => {
  hoop(ctx, coal, 0.035, 0, 0.1, 0.44, 0.2, 0.12 * Math.PI, 0.88 * Math.PI);
  poly(ctx, main, [[-0.46, 0.14], [-0.33, -0.56], [0.33, -0.56], [0.46, 0.14]]);
  poly(ctx, lerpColor(main, ink, 0.22), [[0.2, 0.14], [0.14, -0.56], [0.33, -0.56], [0.46, 0.14]]);
  line(ctx, trim, 0.06, [[-0.4, -0.18], [0.4, -0.18]], 'butt');
  disc(ctx, lerpColor(main, ink, 0.3), 0, -0.56, 0.33, 0.07);
  line(ctx, trim, 0.07, [[-0.47, 0.13], [0.47, 0.13]]);
};
const saucepan: Wear = (ctx, { metal, ink, pale }, main) => {
  line(ctx, ink, 0.1, [[0.42, -0.08], [1.05, -0.26]]);
  rect(ctx, metal, -0.46, -0.42, 0.92, 0.56, [0.12, 0.12, 0, 0]);
  rect(ctx, lerpColor(metal, ink, 0.25), 0.2, -0.42, 0.26, 0.56, [0, 0.12, 0, 0]);
  line(ctx, lerpColor(metal, pale, 0.7), 0.05, [[-0.32, -0.3], [-0.32, 0.02]]);
  line(ctx, main, 0.07, [[-0.5, 0.13], [0.5, 0.13]]);
};
const topHat: Wear = (ctx, { ink }, main, trim) => {
  disc(ctx, main, 0, 0.06, 0.68, 0.13);
  poly(ctx, main, [[-0.4, 0.06], [-0.44, -0.78], [0.44, -0.78], [0.4, 0.06]]);
  disc(ctx, lerpColor(main, ink, 0.3), 0, -0.78, 0.44, 0.08);
  poly(ctx, trim, [[-0.402, 0.02], [-0.41, -0.18], [0.41, -0.18], [0.402, 0.02]]);
  curve(ctx, trim, 0.06, [[0.28, -0.14], [0.42, -0.5], [0.62, -0.72]]);
};
const bobble: Wear = (ctx, { ink }, main, trim) => {
  ctx.fillStyle = main;
  ctx.beginPath();
  ctx.moveTo(-0.52, 0.16);
  ctx.bezierCurveTo(-0.5, -0.7, 0.5, -0.7, 0.52, 0.16);
  ctx.fill();
  for (const x of [-0.22, 0.22]) curve(ctx, lerpColor(main, ink, 0.2), 0.04, [[x * 1.5, 0.1], [x * 1.3, -0.2], [x * 0.5, -0.44]]);
  curve(ctx, trim, 0.12, [[-0.43, -0.16], [0, -0.22], [0.43, -0.16]], 'butt');
  line(ctx, trim, 0.2, [[-0.44, 0.13], [0.44, 0.13]]);
  for (let x = -0.36; x < 0.42; x += 0.144) line(ctx, main, 0.03, [[x, 0.06], [x, 0.2]]);
  disc(ctx, trim, 0, -0.56, 0.17);
  for (let k = 0; k < 7; k++) line(ctx, trim, 0.05, [[0, -0.56], [Math.cos(k * 0.9) * 0.2, -0.56 + Math.sin(k * 0.9) * 0.2]]);
};
const colander: Wear = (ctx, { metal, ink }, main) => {
  for (const s of [-1, 1]) hoop(ctx, main, 0.06, s * 0.54, 0.02, 0.1, 0.07);
  ctx.fillStyle = metal;
  ctx.beginPath();
  ctx.moveTo(-0.52, 0.1);
  ctx.bezierCurveTo(-0.5, -0.68, 0.5, -0.68, 0.52, 0.1);
  ctx.fill();
  for (const [y, n] of [[-0.02, 7], [-0.17, 6], [-0.31, 4]]) for (let k = 0; k < n; k++) disc(ctx, ink, (k - (n - 1) / 2) * 0.13, y, 0.032);
  line(ctx, lerpColor(metal, ink, 0.3), 0.07, [[-0.53, 0.1], [0.53, 0.1]]);
};
const flowerPot: Wear = (ctx, { carrot, ink, grass, wood }, main) => {
  const clay = lerpColor(carrot, wood, 0.45);
  for (const [x, lean] of [[-0.14, -0.16], [0.04, 0.02], [0.18, 0.2]]) {
    curve(ctx, grass, 0.05, [[x, -0.5], [x + lean * 0.4, -0.72], [x + lean, -0.92]]);
    shape(ctx, main, [[x + lean - 0.09, -1.08], [x + lean, -0.98], [x + lean + 0.09, -1.08], [x + lean + 0.07, -0.88], [x + lean - 0.07, -0.88]]);
  }
  poly(ctx, clay, [[-0.32, 0.12], [-0.42, -0.42], [0.42, -0.42], [0.32, 0.12]]);
  rect(ctx, lerpColor(clay, ink, 0.2), -0.47, -0.54, 0.94, 0.17, 0.03);
};
const straw: Wear = (ctx, { carrot, pale, ink }, main) => {
  const tone = lerpColor(carrot, pale, 0.5);
  disc(ctx, lerpColor(tone, ink, 0.2), 0, 0.09, 0.82, 0.18);
  disc(ctx, tone, 0, 0.05, 0.82, 0.17);
  ctx.fillStyle = tone;
  ctx.beginPath();
  ctx.moveTo(-0.42, 0.04);
  ctx.bezierCurveTo(-0.4, -0.5, 0.4, -0.5, 0.42, 0.04);
  ctx.fill();
  curve(ctx, main, 0.12, [[-0.4, -0.04], [0, 0.04], [0.4, -0.04]], 'butt');
  for (let k = 0; k < 9; k++) line(ctx, tone, 0.03, [[-0.7 + k * 0.175, 0.08], [-0.76 + k * 0.19, 0.27]]);
};
const earMuffs: Wear = (ctx, { ink }, main, trim) => {
  hoop(ctx, trim, 0.09, 0, 0.45, 0.52, 0.55, 1.05 * Math.PI, 1.95 * Math.PI);
  for (const s of [-1, 1]) {
    disc(ctx, main, s * 0.54, 0.42, 0.16, 0.2);
    disc(ctx, lerpColor(main, ink, 0.18), s * 0.57, 0.44, 0.09, 0.12);
  }
};
const teaPot: Wear = (ctx, { ink, pale }, main, trim) => {
  line(ctx, main, 0.13, [[0.34, -0.12], [0.6, -0.3], [0.66, -0.44]]);
  hoop(ctx, main, 0.09, -0.46, -0.24, 0.2, 0.2);
  disc(ctx, main, 0, -0.2, 0.46, 0.34);
  disc(ctx, lerpColor(main, pale, 0.45), -0.18, -0.32, 0.1, 0.07);
  curve(ctx, trim, 0.07, [[-0.44, -0.18], [0, -0.1], [0.44, -0.18]], 'butt');
  disc(ctx, lerpColor(main, ink, 0.2), 0, -0.5, 0.2, 0.06);
  disc(ctx, trim, 0, -0.58, 0.07);
};
const roadCone: Wear = (ctx, { carrot, pale, ink }) => {
  rect(ctx, lerpColor(carrot, ink, 0.25), -0.56, 0.02, 1.12, 0.13, 0.04);
  poly(ctx, carrot, [[-0.4, 0.04], [-0.07, -0.95], [0.07, -0.95], [0.4, 0.04]]);
  for (const [y0, y1] of [[-0.22, -0.4], [-0.56, -0.72]]) {
    const w = (y: number) => mix(0.4, 0.07, (0.04 - y) / 0.99);
    poly(ctx, pale, [[-w(y0), y0], [-w(y1), y1], [w(y1), y1], [w(y0), y0]]);
  }
};
const nest: Wear = (ctx, { wood, ink, pale }, main) => {
  for (const x of [-0.16, 0.02, 0.18]) disc(ctx, lerpColor(pale, main, 0.35), x, -0.2, 0.11, 0.14);
  shape(ctx, wood, [[-0.52, -0.16], [0.52, -0.16], [0.4, 0.12], [0, 0.2], [-0.4, 0.12]]);
  for (let k = 0; k < 11; k++) line(ctx, k % 2 ? ink : lerpColor(wood, pale, 0.35), 0.035, [[-0.55 + k * 0.09, -0.12 + (k % 3) * 0.07], [-0.3 + k * 0.08, 0.02 - (k % 4) * 0.06]]);
};
const HATS: readonly Wear[] = [bucket, saucepan, bobble, topHat, colander, flowerPot, straw, earMuffs, teaPot, roadCone, nest];

// ── Around the neck: half the neck's width is 1, its middle (0, 0) ──────────

const stripedScarf: Wear = (ctx, _, main, trim) => {
  curve(ctx, main, 0.4, [[-0.95, -0.02], [0, 0.16], [0.95, -0.02]]);
  for (const [i, x] of [-0.7, -0.24, 0.24, 0.7].entries()) line(ctx, trim, 0.13, [[x - 0.03, (i % 3 ? 0.13 : 0.05) - 0.18], [x + 0.03, (i % 3 ? 0.13 : 0.05) + 0.2]], 'butt');
  const tail: Dot[] = [[0.42, 0.12], [0.62, 0.62], [0.5, 1.25]];
  curve(ctx, main, 0.4, tail, 'butt');
  for (const y of [0.55, 0.85, 1.12]) line(ctx, trim, 0.11, [[0.38, y], [0.78, y - 0.03]], 'butt');
  for (const x of [0.36, 0.5, 0.64]) line(ctx, main, 0.06, [[x, 1.22], [x - 0.02, 1.4]]);
};
const bowTie: Wear = (ctx, { ink }, main, trim) => {
  for (const s of [-1, 1]) shape(ctx, main, [[s * 0.08, 0.14], [s * 0.7, -0.24], [s * 0.78, 0.16], [s * 0.7, 0.54]]);
  for (const [x, y] of [[-0.5, 0], [-0.42, 0.28], [0.5, 0], [0.42, 0.28]]) disc(ctx, trim, x, y, 0.07);
  disc(ctx, lerpColor(main, ink, 0.25), 0, 0.15, 0.17, 0.2);
};
const longTie: Wear = (ctx, { ink }, main, trim) => {
  curve(ctx, lerpColor(main, ink, 0.2), 0.14, [[-0.9, -0.05], [0, 0.14], [0.9, -0.05]]);
  poly(ctx, main, [[-0.16, 0.2], [0.16, 0.2], [0.3, 1.3], [0, 1.66], [-0.3, 1.3]]);
  for (const y of [0.55, 0.95, 1.35]) line(ctx, trim, 0.12, [[-0.16 - y * 0.08, y - 0.06], [0.16 + y * 0.08, y + 0.06]], 'butt');
  poly(ctx, lerpColor(main, ink, 0.2), [[-0.2, 0.02], [0.2, 0.02], [0.13, 0.28], [-0.13, 0.28]]);
};
const nutChain: Wear = (ctx, { wood, ink, carrot }, main) => {
  for (let k = 0; k <= 8; k++) {
    const t = (k / 8) * 2 - 1;
    disc(ctx, k % 3 === 1 ? main : k % 3 ? wood : lerpColor(carrot, ink, 0.1), t * 0.92, 0.46 - t * t * 0.45, 0.13, 0.15);
  }
};
const feather: Wear = (ctx, _, main, trim) => {
  for (let k = 0; k <= 16; k++) {
    const t = (k / 16) * 2 - 1;
    const [x, y] = [t * 1.0, 0.3 - t * t * 0.4];
    for (const a of [-0.6, 0.3, 1.2]) line(ctx, k % 2 ? main : trim, 0.11, [[x, y], [x + Math.cos(a * 1.6 + k) * 0.17, y + 0.12 + Math.sin(a + k) * 0.13]]);
  }
};
const NECKS: readonly Wear[] = [stripedScarf, bowTie, stripedScarf, longTie, nutChain, feather];

// ── On the belly: a lump is 2 wide and 2 high around (0, 0) ─────────────────

const buttons: Wear = (ctx, { coal }) => {
  for (const [x, y] of [[0.04, -0.62], [-0.02, -0.12], [0.03, 0.38]]) disc(ctx, coal, x, y, 0.11, 0.1);
};
const waistCoat: Wear = (ctx, { ink, pale }, main, trim) => {
  for (const s of [-1, 1]) shape(ctx, s < 0 ? main : lerpColor(main, ink, 0.14), [[s * 0.1, -0.5], [s * 0.42, -0.98], [s * 0.86, -0.72], [s * 1.0, 0], [s * 0.88, 0.56], [s * 0.34, 0.68], [s * 0.07, 0.4]]);
  for (const y of [-0.28, 0.02, 0.32]) disc(ctx, trim, 0.02, y, 0.08);
  line(ctx, trim, 0.05, [[-0.72, 0.12], [-0.4, 0.16]]);
  curve(ctx, pale, 0.04, [[-0.4, 0.16], [-0.2, 0.3], [0.02, 0.1]]);
};
const apron: Wear = (ctx, { ink }, main, trim) => {
  curve(ctx, trim, 0.1, [[-1, -0.1], [0, 0.02], [1, -0.1]], 'butt');
  shape(ctx, main, [[-0.36, -0.78], [0.36, -0.78], [0.42, -0.1], [0.68, 0.1], [0.62, 0.92], [0, 1.0], [-0.62, 0.92], [-0.68, 0.1], [-0.42, -0.1]]);
  rect(ctx, trim, -0.32, 0.16, 0.64, 0.4, [0, 0, 0.12, 0.12]);
  line(ctx, lerpColor(trim, ink, 0.3), 0.04, [[0, 0.18], [0, 0.54]], 'butt');
};
const tutu: Wear = (ctx, { ink }, main, trim) => {
  for (const [k, tone] of [lerpColor(main, ink, 0.2), main].entries()) {
    const edge: Dot[] = [[-0.86, 0]];
    for (let q = 0; q <= 8; q++) edge.push([-1.34 + q * 0.335, (q % 2 ? 0.58 : 0.42) - k * 0.16 + (1 - Math.abs(q - 4) / 4) * 0.18]);
    edge.push([0.86, 0]);
    shape(ctx, tone, edge);
  }
  curve(ctx, trim, 0.16, [[-0.92, 0], [0, 0.14], [0.92, 0]], 'butt');
};
const lights: Wear = (ctx, { ink, carrot, brights, pale }, main) => {
  for (const [y0, sag] of [[-0.5, 0.36], [0.1, 0.34]]) {
    curve(ctx, ink, 0.045, [[-0.95, y0], [0, y0 + sag], [0.95, y0 + 0.12]]);
    for (let k = 0; k < 6; k++) {
      const t = (k + 0.5) / 3 - 1;
      disc(ctx, [main, carrot, pick(brights, 0.5), pale][k % 4], t * 0.9, y0 + sag * (1 - t * t) + 0.13 + t * 0.05, 0.1, 0.13);
    }
  }
};
const poncho: Wear = (ctx, _, main, trim) => {
  shape(ctx, main, [[-0.5, -0.96], [0.5, -0.96], [1.12, -0.1], [0.98, 0.3], [0, 0.72], [-0.98, 0.3], [-1.12, -0.1]]);
  curve(ctx, trim, 0.13, [[-0.96, -0.14], [0, 0.26], [0.96, -0.14]], 'butt');
  for (let k = 0; k <= 8; k++) {
    const t = k / 4 - 1;
    line(ctx, trim, 0.05, [[t * 0.94, 0.32 + (1 - Math.abs(t)) * 0.36], [t * 0.94, 0.48 + (1 - Math.abs(t)) * 0.38]]);
  }
};
const BODIES: readonly Wear[] = [buttons, waistCoat, apron, tutu, lights, poncho, buttons];

// ── In the hand at (0, 0). 1 is the height of a grown-up snow person. ───────

const HOLDS: readonly Wear[] = [
  (ctx, { wood, carrot, ink }) => {
    line(ctx, wood, 0.028, [[0.03, -0.42], [-0.02, 0.36]]);
    poly(ctx, lerpColor(carrot, wood, 0.4), [[-0.03, 0.2], [0.03, 0.2], [0.09, 0.44], [-0.12, 0.44]]);
    line(ctx, ink, 0.018, [[-0.05, 0.24], [0.045, 0.24]]);
  },
  (ctx, { wood, metal }, main) => {
    line(ctx, wood, 0.028, [[0, -0.3], [0, 0.26]]);
    line(ctx, main, 0.03, [[-0.05, -0.31], [0.05, -0.31]]);
    shape(ctx, metal, [[-0.09, 0.2], [0.09, 0.2], [0.085, 0.36], [0, 0.42], [-0.085, 0.36]]);
  },
  (ctx, { ink, carrot, pale }) => {
    line(ctx, ink, 0.012, [[0, 0], [0, 0.07]]);
    disc(ctx, withAlpha(carrot, 0.28), 0, 0.15, 0.15);
    rect(ctx, ink, -0.05, 0.06, 0.1, 0.025, 0.01);
    rect(ctx, pale, -0.045, 0.085, 0.09, 0.13, 0.01);
    disc(ctx, carrot, 0, 0.16, 0.022, 0.036);
    rect(ctx, ink, -0.055, 0.21, 0.11, 0.025, 0.01);
  },
  (ctx, { ink }, main, trim) => {
    line(ctx, ink, 0.018, [[0, 0.1], [0, -0.36]]);
    for (let k = 0; k < 6; k++) {
      ctx.fillStyle = k % 2 ? trim : main;
      ctx.beginPath();
      ctx.moveTo(0, -0.56);
      ctx.quadraticCurveTo(mix(-0.36, 0.36, k / 6), -0.5, mix(-0.3, 0.3, k / 6), -0.33);
      ctx.quadraticCurveTo(mix(-0.3, 0.3, (k + 0.5) / 6), -0.37, mix(-0.3, 0.3, (k + 1) / 6), -0.33);
      ctx.quadraticCurveTo(mix(-0.36, 0.36, (k + 1) / 6), -0.5, 0, -0.56);
      ctx.fill();
    }
    line(ctx, ink, 0.014, [[0, -0.55], [0, -0.6]]);
  },
  (ctx, { ink }, main, trim) => {
    hoop(ctx, lerpColor(main, ink, 0.3), 0.018, 0, 0.06, 0.05, 0.07);
    rect(ctx, main, -0.09, 0.09, 0.18, 0.13, 0.03);
    rect(ctx, trim, -0.09, 0.12, 0.18, 0.025);
    disc(ctx, trim, 0, 0.145, 0.018);
  },
  (ctx, { pale, carrot, wood }, main) => {
    poly(ctx, lerpColor(carrot, wood, 0.35), [[-0.05, -0.03], [0.05, -0.03], [0, 0.12]]);
    disc(ctx, main, -0.025, -0.06, 0.05);
    disc(ctx, pale, 0.03, -0.07, 0.048);
    disc(ctx, lerpColor(main, pale, 0.5), 0, -0.125, 0.045);
  },
  (ctx, { pale }, main, trim) => {
    rect(ctx, main, -0.05, -0.07, 0.1, 0.11, [0, 0, 0.03, 0.03]);
    hoop(ctx, main, 0.02, 0.06, -0.015, 0.026, 0.03);
    rect(ctx, trim, -0.05, -0.04, 0.1, 0.025);
    for (const x of [-0.02, 0.025]) curve(ctx, withAlpha(pale, 0.85), 0.012, [[x, -0.1], [x + 0.02, -0.14], [x - 0.005, -0.18], [x + 0.015, -0.22]]);
  },
];

/** Eyes, nose, mouth and cheeks on a head around (0, 0) that is 2 wide. */
function face(ctx: Ctx, paint: Paint, kit: readonly number[], glasses: boolean) {
  const { coal, carrot, wood, ink, blush, brights } = paint;
  const [eyeRoll, noseRoll, mouthRoll, size, side] = kit;
  const s = side < 0.5 ? -1 : 1;
  const [ex, ey] = [0.32, -0.2];
  for (const k of [-1, 1]) disc(ctx, withAlpha(blush, 0.55), k * 0.58 + s * 0.05, 0.2, 0.17, 0.12);
  if (glasses) {
    const lens = contrastingColor(paint.snow, [pick(brights, eyeRoll), ink], 1.8);
    for (const k of [-1, 1]) {
      disc(ctx, ink, k * ex + s * 0.08, ey, 0.25, 0.22);
      disc(ctx, lens, k * ex + s * 0.08, ey, 0.19, 0.16);
      line(ctx, lerpColor(lens, paint.pale, 0.6), 0.05, [[k * ex + s * 0.08 - 0.08, ey + 0.05], [k * ex + s * 0.08 + 0.03, ey - 0.07]]);
    }
    line(ctx, ink, 0.07, [[s * 0.08 - 0.08, ey], [s * 0.08 + 0.08, ey]]);
  } else for (const k of [-1, 1]) {
    if (eyeRoll < 0.55) disc(ctx, coal, k * ex + s * 0.08, ey, 0.1, k > 0 ? 0.13 : 0.11);
    else if (eyeRoll < 0.8) {
      const button = pick(brights, eyeRoll * 7 % 1);
      disc(ctx, contrastingColor(paint.snow, [button, ink], 1.9), k * ex + s * 0.08, ey, 0.13);
      for (const d of [-0.04, 0.04]) disc(ctx, paint.snow, k * ex + s * 0.08 + d, ey, 0.024);
    } else hoop(ctx, coal, 0.08, k * ex + s * 0.08, ey + 0.05, 0.12, 0.12, 1.1 * Math.PI, 1.9 * Math.PI);
  }
  // Mouth: coal, a bent twig, or an open one
  if (mouthRoll < 0.55) for (let k = -2; k <= 2; k++) disc(ctx, coal, k * 0.17 + s * 0.08, 0.52 - k * k * 0.045, 0.06);
  else if (mouthRoll < 0.8) curve(ctx, wood, 0.08, [[-0.38 + s * 0.08, 0.34], [s * 0.08, 0.54], [0.4 + s * 0.08, 0.3]]);
  else {
    disc(ctx, coal, s * 0.08, 0.46, 0.19, 0.16);
    disc(ctx, blush, s * 0.08, 0.54, 0.11, 0.07);
  }
  const long = 0.5 + size * 0.55;
  if (noseRoll < 0.68) {
    poly(ctx, carrot, [[s * 0.02, -0.08], [s * (0.1 + long), 0.12 + size * 0.1], [s * 0.02, 0.16]]);
    disc(ctx, carrot, s * 0.03, 0.04, 0.09, 0.122);
    for (const t of [0.3, 0.55]) line(ctx, lerpColor(carrot, ink, 0.3), 0.03, [[s * (0.05 + long * t), 0.0 + t * 0.12], [s * (0.05 + long * t), 0.08 + t * 0.06]]);
  } else if (noseRoll < 0.84) {
    shape(ctx, lerpColor(carrot, paint.snow, 0.5), [[s * -0.06, -0.12], [s * 0.2, -0.14], [s * long * 0.7, 0.08], [s * long, 0.2], [s * long * 0.6, 0.22], [s * 0.1, 0.2]]);
    for (const t of [0.3, 0.52]) line(ctx, lerpColor(carrot, ink, 0.2), 0.03, [[s * long * t, -0.04 + t * 0.12], [s * long * t, 0.06 + t * 0.12]]);
  } else {
    disc(ctx, wood, s * 0.1, 0.06, 0.2, 0.16);
    for (const [x, y] of [[0, 0], [0.12, 0.05], [0.05, 0.13], [0.2, 0.0]]) disc(ctx, lerpColor(wood, ink, 0.35), s * x + s * 0.03, y, 0.04);
  }
}

/** A branch for an arm, with three twigs for fingers or a mitten. */
function branch(ctx: Ctx, { wood }: Paint, from: Dot, to: Dot, thick: number, mitten: string | undefined) {
  const middle: Dot = [mix(from[0], to[0], 0.5), mix(from[1], to[1], 0.5) + thick * 0.8];
  curve(ctx, wood, thick, [from, middle, to]);
  const a = Math.atan2(to[1] - middle[1], to[0] - middle[0]);
  if (mitten) {
    disc(ctx, mitten, to[0], to[1], thick * 1.9, thick * 1.6, a);
    disc(ctx, mitten, to[0] + Math.sin(a) * thick * 1.7, to[1] - Math.cos(a) * thick * 1.7, thick * 0.8);
  } else for (const da of [-0.7, 0, 0.6]) line(ctx, wood, thick * 0.6, [to, [to[0] + Math.cos(a + da) * thick * 3, to[1] + Math.sin(a + da) * thick * 3]]);
}

function boots(ctx: Ctx, { ink }: Paint, color: string, x: number, gap: number, s: number, up = false) {
  for (const k of [-1, 1]) place(ctx, x + k * gap, 0, s, () => {
    rect(ctx, color, -0.4, -0.9, 0.8, 0.8, [0.2, 0.2, 0, 0]);
    rect(ctx, color, k < 0 ? -0.9 : -0.4, -0.5, 1.3, 0.5, 0.22);
    rect(ctx, lerpColor(color, ink, 0.45), k < 0 ? -0.9 : -0.4, -0.12, 1.3, 0.14, 0.05);
  }, up ? Math.PI : 0);
}

/** What somebody decided about a snow person. */
interface Kit {
  hat?: Wear;
  neck?: Wear;
  belly?: Wear;
  holds: (Wear | undefined)[];
  colors: string[];
  mittens?: string;
  boots?: string;
  glasses: boolean;
  face: number[];
  /** 0 to 1: how far it has melted. */
  soft: number;
  rand: Rand;
}

type Build = (ctx: Ctx, paint: Paint, kit: Kit) => void;

/** Snow people of stacked lumps: which one is the head, which the belly. */
const stacked = (lumps: readonly Lump[], options: { belly?: number; arms?: readonly [Dot, Dot]; lean?: number } = {}): Build => (ctx, paint, kit) => {
  const { belly = Math.max(0, lumps.length - 2), arms = [[-0.44, -0.72], [0.44, -0.66]], lean = 0 } = options;
  const tilt = lean + (kit.soft - 0.3) * 0.12;
  const sag = 1 - kit.soft * 0.12;
  const real = lumps.map(([x, y, rx, ry], i): Lump => [x - y * y * tilt, y * sag, rx * (1 + kit.soft * (i === 0 ? 0.22 : 0.05)), ry * sag]);
  const head = real[real.length - 1];
  const body = real[belly];
  if (kit.boots) boots(ctx, paint, kit.boots, real[0][0], real[0][2] * 0.5, 0.085);
  const shoulder = real[lumps.length > 2 ? lumps.length - 2 : 0];
  const hands = arms.map(([x, y], side): Dot => [shoulder[0] + (side ? 1 : -1) * Math.abs(x), y * sag + kit.soft * 0.1]);
  for (const [i, part] of real.entries()) lump(ctx, paint, i === 0 && !kit.boots ? part : part, kit.rand);
  if (kit.belly) place(ctx, body[0], body[1], 1, () => {
    ctx.scale(body[2], body[3]);
    kit.belly?.(ctx, paint, kit.colors[0], kit.colors[1]);
  });
  const neck = lumps.length > 1 ? [head[0], head[1] + head[3] * 0.9, Math.min(head[2], shoulder[2]) * 0.86] : [head[0], head[1] - head[3] * 0.05, head[2] * 0.96];
  if (kit.neck) place(ctx, neck[0], neck[1], neck[2], () => kit.neck?.(ctx, paint, kit.colors[2], kit.colors[3]));
  const eyes: Lump = lumps.length > 1 ? head : [head[0], head[1] - head[3] * 0.42, head[2] * 0.72, head[2] * 0.72];
  place(ctx, eyes[0], eyes[1], eyes[2], () => face(ctx, paint, kit.face, kit.glasses));
  if (kit.hat) place(ctx, head[0], head[1] - head[3] * (kit.hat === earMuffs ? 0.95 : 0.74), (lumps.length > 1 ? head[2] : head[2] * 0.86) * 1.75, () => kit.hat?.(ctx, paint, kit.colors[4], kit.colors[5]), (kit.face[3] - 0.5) * 0.3);
  for (const [side, hand] of hands.entries()) {
    const from: Dot = [shoulder[0] + (side ? 0.82 : -0.82) * shoulder[2], shoulder[1] - shoulder[3] * 0.12];
    const item = kit.holds[side];
    if (item) place(ctx, hand[0], hand[1], 1, () => item(ctx, paint, kit.colors[side + 1], kit.colors[side + 3]), 0, side ? 1 : -1);
    branch(ctx, paint, from, hand, 0.024, kit.mittens);
  }
};

/** Head at the bottom, boots in the air. */
const upsideDown: Build = (ctx, paint, kit) => {
  for (const [side, x] of [-0.13, 0.15].entries()) {
    line(ctx, paint.wood, 0.028, [[x * 0.6, -0.86], [x * 1.1, -1.04]]);
    place(ctx, x * 1.1, -1.03, 1, () => boots(ctx, paint, kit.boots ?? kit.colors[0], 0, 0, 0.075), Math.PI + (side ? 0.3 : -0.3));
  }
  for (const s of [-1, 1]) branch(ctx, paint, [s * 0.14, -0.4], [s * 0.34, -0.03], 0.026, kit.mittens);
  lump(ctx, paint, [0.01, -0.74, 0.25, 0.22], kit.rand);
  if (kit.belly) place(ctx, 0.01, -0.74, 1, () => {
    ctx.scale(0.25, 0.22);
    kit.belly?.(ctx, paint, kit.colors[0], kit.colors[1]);
  }, Math.PI);
  lump(ctx, paint, [0, -0.42, 0.18, 0.15], kit.rand);
  lump(ctx, paint, [0, -0.17, 0.155, 0.15], kit.rand);
  if (kit.neck) place(ctx, 0, -0.29, 0.13, () => kit.neck?.(ctx, paint, kit.colors[2], kit.colors[3]), Math.PI);
  place(ctx, 0, -0.17, 0.155, () => face(ctx, paint, kit.face, kit.glasses), Math.PI);
  if (kit.hat) place(ctx, 0.42, -0.02, 0.24, () => kit.hat?.(ctx, paint, kit.colors[4], kit.colors[5]), Math.PI - 0.2);
};

/** Sits, begs and has mittens for ears. */
const snowDog: Build = (ctx, paint, kit) => {
  const { wood, coal, blush, snow, shade } = paint;
  curve(ctx, wood, 0.03, [[-0.26, -0.14], [-0.42, -0.26], [-0.44, -0.44]]);
  for (const a of [-0.5, 0.2, 0.7]) line(ctx, wood, 0.018, [[-0.44, -0.42], [-0.44 + Math.sin(a) * 0.09, -0.42 - Math.cos(a) * 0.09]]);
  lump(ctx, paint, [-0.05, -0.22, 0.27, 0.23], kit.rand);
  lump(ctx, paint, [0.08, -0.38, 0.17, 0.2], kit.rand);
  for (const x of [0.02, 0.18]) lump(ctx, paint, [x, -0.1, 0.055, 0.13], kit.rand);
  for (const x of [0.05, 0.22]) lump(ctx, paint, [x, -0.03, 0.075, 0.045], kit.rand);
  lump(ctx, paint, [0.13, -0.68, 0.19, 0.17], kit.rand);
  for (const s of [-1, 1]) place(ctx, 0.12 + s * 0.17, -0.78, 1, () => {
    shape(ctx, kit.colors[0], [[-0.05, -0.02], [0.05, -0.02], [0.075, 0.14], [0.02, 0.22], [-0.05, 0.16]]);
    line(ctx, kit.colors[1], 0.04, [[-0.045, 0], [0.045, 0]]);
  }, s * -0.35);
  lump(ctx, paint, [0.2, -0.61, 0.11, 0.08], kit.rand);
  disc(ctx, coal, 0.24, -0.655, 0.036, 0.028);
  for (const x of [0.08, 0.2]) disc(ctx, coal, x, -0.745, 0.02, 0.024);
  curve(ctx, coal, 0.014, [[0.12, -0.59], [0.18, -0.56], [0.24, -0.6]]);
  shape(ctx, blush, [[0.16, -0.565], [0.23, -0.57], [0.225, -0.48], [0.18, -0.47]]);
  place(ctx, 0.1, -0.52, 0.15, () => (kit.neck ?? stripedScarf)(ctx, paint, kit.colors[2], kit.colors[3]));
  disc(ctx, lerpColor(shade, snow, 0.4), -0.14, -0.26, 0.06, 0.03);
};

/** Curled up on its tail, whiskers of straw. */
const snowCat: Build = (ctx, paint, kit) => {
  const { wood, coal, blush, carrot } = paint;
  curve(ctx, paint.shade, 0.13, [[0.2, -0.12], [0.42, -0.1], [0.46, -0.32], [0.34, -0.42]]);
  curve(ctx, paint.snow, 0.1, [[0.2, -0.13], [0.41, -0.11], [0.45, -0.32], [0.34, -0.43]]);
  lump(ctx, paint, [0, -0.27, 0.25, 0.28], kit.rand);
  for (const x of [-0.09, 0.09]) lump(ctx, paint, [x, -0.05, 0.08, 0.06], kit.rand);
  for (const s of [-1, 1]) poly(ctx, paint.snow, [[s * 0.05, -0.8], [s * 0.18, -0.95], [s * 0.21, -0.72]]);
  for (const s of [-1, 1]) poly(ctx, blush, [[s * 0.1, -0.8], [s * 0.165, -0.88], [s * 0.18, -0.77]]);
  lump(ctx, paint, [0, -0.67, 0.22, 0.18], kit.rand);
  for (const s of [-1, 1]) {
    disc(ctx, coal, s * 0.085, -0.7, 0.024, 0.032);
    for (const a of [-0.2, 0, 0.2]) line(ctx, wood, 0.01, [[s * 0.08, -0.62], [s * 0.3, -0.63 + a * 0.35]]);
  }
  poly(ctx, carrot, [[-0.03, -0.655], [0.03, -0.655], [0, -0.62]]);
  for (const s of [-1, 1]) curve(ctx, coal, 0.013, [[0, -0.62], [s * 0.03, -0.585], [s * 0.065, -0.6]]);
  place(ctx, 0, -0.5, 0.17, () => (kit.neck ?? bowTie)(ctx, paint, kit.colors[2], kit.colors[3]));
};

/** It enjoys the sun a little too much. */
const melting: Build = (ctx, paint, kit) => {
  const { snow, shade, lit, water } = paint;
  disc(ctx, water, 0.02, 0.01, 0.62, 0.13);
  disc(ctx, lerpColor(water, lit, 0.4), -0.2, -0.01, 0.24, 0.035);
  const slump: Dot[] = [[-0.5, 0], [-0.4, -0.14], [-0.28, -0.2], [-0.24, -0.42], [-0.1, -0.6], [0.12, -0.62], [0.26, -0.46], [0.28, -0.26], [0.42, -0.16], [0.54, 0.0], [0.2, 0.06], [-0.2, 0.06]];
  shape(ctx, shade, slump);
  within(ctx, () => traceShape(ctx, slump), () => {
    shape(ctx, snow, slump.map(([x, y]): Dot => [x * 0.94 - 0.05, y - 0.05]));
    for (const [x, y, h] of [[-0.3, -0.12, 0.1], [-0.12, -0.2, 0.14], [0.1, -0.16, 0.12], [0.3, -0.14, 0.1]]) {
      line(ctx, lerpColor(shade, snow, 0.35), 0.04, [[x, y], [x + 0.01, y + h]]);
      disc(ctx, lit, x - 0.015, y + h, 0.02);
    }
  });
  place(ctx, 0.06, -0.3, 1, () => {
    ctx.scale(0.22, 0.18);
    buttons(ctx, paint, '', '');
  });
  for (const s of [-1, 1]) branch(ctx, paint, [s * 0.2, -0.32], [s * 0.5, -0.12], 0.024, kit.mittens);
  if (kit.neck) place(ctx, 0.02, -0.5, 0.17, () => kit.neck?.(ctx, paint, kit.colors[2], kit.colors[3]), 0.12);
  lump(ctx, paint, [0.03, -0.66, 0.2, 0.15], kit.rand);
  place(ctx, 0.03, -0.66, 0.185, () => face(ctx, paint, [0.9, kit.face[1], 0.3, kit.face[3], kit.face[4]], kit.glasses), 0.1);
  place(ctx, 0.05, -0.77, 0.34, () => (kit.hat ?? straw)(ctx, paint, kit.colors[4], kit.colors[5]), 0.22);
  for (const [x, y] of [[-0.18, -0.5], [0.26, -0.56], [0.2, -0.34]]) shape(ctx, water, [[x, y - 0.045], [x + 0.022, y], [x, y + 0.022], [x - 0.022, y]]);
};

/** Two that have leant on each other since Tuesday. */
const leaningPair: Build = (ctx, paint, kit) => {
  const small: Kit = { ...kit, holds: [undefined, undefined], face: kit.face.map((roll) => (roll + 0.37) % 1), colors: [...kit.colors.slice(2), ...kit.colors.slice(0, 2)], hat: kit.hat && HATS[(HATS.indexOf(kit.hat) + 4) % HATS.length], belly: kit.belly && BODIES[(BODIES.indexOf(kit.belly) + 2) % BODIES.length], neck: kit.neck && NECKS[(NECKS.indexOf(kit.neck) + 1) % NECKS.length] };
  place(ctx, -0.21, 0, 0.86, () => stacked([[0, -0.2, 0.24, 0.21], [0.01, -0.53, 0.18, 0.17], [0, -0.8, 0.145, 0.14]], { arms: [[-0.34, -0.42], [0.12, -0.46]] })(ctx, paint, { ...kit, holds: [kit.holds[0], undefined], face: [...kit.face.slice(0, 4), 0.9] }), 0.1);
  place(ctx, 0.23, 0, 0.72, () => stacked([[0, -0.22, 0.27, 0.23], [0, -0.58, 0.2, 0.18], [0.0, -0.86, 0.15, 0.145]], { arms: [[-0.1, -0.5], [0.36, -0.8]] })(ctx, paint, { ...small, face: [...small.face.slice(0, 4), 0.1] }), -0.12);
};

/** Turned out of buckets, like a sand castle. */
const bucketTower: Build = (ctx, paint, kit) => {
  const { snow, shade, lit, ink } = paint;
  if (kit.boots) boots(ctx, paint, kit.boots, 0, 0.15, 0.085);
  const block = (y0: number, y1: number, w0: number, w1: number) => {
    poly(ctx, snow, [[-w0, y0], [-w1, y1], [w1, y1], [w0, y0]]);
    poly(ctx, shade, [[w0 * 0.35, y0], [w1 * 0.4, y1], [w1, y1], [w0, y0]]);
    disc(ctx, lit, 0, y1, w1, w1 * 0.17);
    disc(ctx, shade, 0, y0, w0, w0 * 0.14);
    poly(ctx, snow, [[-w0, y0 - 0.01], [-w0 * 0.98, y0 - 0.04], [w0 * 0.35, y0 - 0.03], [w0 * 0.35, y0 + w0 * 0.12], [-w0 * 0.5, y0 + w0 * 0.1]]);
    for (const x of [-0.7, -0.35, 0]) line(ctx, lerpColor(shade, snow, 0.5), 0.012, [[x * w0, y0 - 0.02], [x * w1, y1 + 0.05]]);
  };
  block(-0.02, -0.38, 0.29, 0.24);
  for (let k = -2; k <= 2; k++) rect(ctx, k < 1 ? snow : shade, k * 0.1 - 0.035, -0.46, 0.07, 0.09);
  block(-0.42, -0.7, 0.21, 0.175);
  if (kit.belly) place(ctx, 0, -0.22, 1, () => {
    ctx.scale(0.29, 0.19);
    kit.belly?.(ctx, paint, kit.colors[0], kit.colors[1]);
  });
  for (const [side, x] of [-0.42, 0.42].entries()) {
    const item = kit.holds[side];
    if (item) place(ctx, x, -0.66, 1, () => item(ctx, paint, kit.colors[side + 1], kit.colors[side + 3]), 0, side ? 1 : -1);
    branch(ctx, paint, [x * 0.42, -0.54], [x, -0.66], 0.024, kit.mittens);
  }
  block(-0.73, -0.98, 0.155, 0.13);
  if (kit.neck) place(ctx, 0, -0.71, 0.17, () => kit.neck?.(ctx, paint, kit.colors[2], kit.colors[3]));
  place(ctx, -0.02, -0.85, 0.13, () => face(ctx, paint, kit.face, kit.glasses));
  if (kit.hat) place(ctx, 0, -0.98, 0.27, () => kit.hat?.(ctx, paint, kit.colors[4], kit.colors[5]));
  else for (const x of [-0.09, 0, 0.09]) rect(ctx, x < 0.05 ? snow : lerpColor(shade, ink, 0.05), x - 0.03, -1.03, 0.06, 0.07);
};

/** Many lumps in a row, each with its own pair of boots. */
const caterpillar: Build = (ctx, paint, kit) => {
  const row: Lump[] = [[0.42, -0.15, 0.13, 0.13], [0.22, -0.21, 0.16, 0.16], [-0.01, -0.18, 0.165, 0.165], [-0.24, -0.23, 0.16, 0.17]];
  for (const [i, [x, y, rx, ry]] of row.entries()) {
    boots(ctx, paint, kit.colors[i % 4], x, 0.06, 0.055);
    lump(ctx, paint, [x, y, rx, ry], kit.rand);
    if (i < 3) curve(ctx, kit.colors[(i + 2) % 6], 0.05, [[x - rx * 0.25, y - ry * 0.92], [x + rx * 0.2, y - ry * 0.1], [x - rx * 0.2, y + ry * 0.85]]);
  }
  lump(ctx, paint, [-0.36, -0.52, 0.19, 0.18], kit.rand);
  for (const s of [-1, 1]) {
    curve(ctx, paint.wood, 0.022, [[-0.36 + s * 0.08, -0.67], [-0.36 + s * 0.12, -0.8], [-0.36 + s * 0.2, -0.86]]);
    disc(ctx, kit.colors[4], -0.36 + s * 0.2, -0.87, 0.035);
  }
  if (kit.neck) place(ctx, -0.33, -0.37, 0.15, () => kit.neck?.(ctx, paint, kit.colors[2], kit.colors[3]));
  place(ctx, -0.36, -0.52, 0.18, () => face(ctx, paint, kit.face, kit.glasses));
};

/** Sits on a log and has crossed its legs. */
const resting: Build = (ctx, paint, kit) => {
  const { wood, ink, pale } = paint;
  rect(ctx, wood, -0.42, -0.2, 0.84, 0.19, 0.09);
  disc(ctx, lerpColor(wood, pale, 0.5), 0.36, -0.105, 0.065, 0.095);
  hoop(ctx, lerpColor(wood, ink, 0.2), 0.012, 0.36, -0.105, 0.035, 0.055);
  lump(ctx, paint, [-0.08, -0.36, 0.23, 0.2], kit.rand);
  lump(ctx, paint, [0.1, -0.2, 0.2, 0.075], kit.rand);
  lump(ctx, paint, [0.15, -0.27, 0.18, 0.07], kit.rand);
  for (const [x, y] of [[0.24, -0.02], [0.38, -0.2]]) place(ctx, x, y, 1, () => boots(ctx, paint, kit.boots ?? kit.colors[1], 0, 0, 0.08), y < -0.1 ? -0.5 : 0);
  lump(ctx, paint, [-0.07, -0.62, 0.17, 0.15], kit.rand);
  if (kit.belly) place(ctx, -0.08, -0.38, 1, () => {
    ctx.scale(0.22, 0.17);
    kit.belly?.(ctx, paint, kit.colors[0], kit.colors[1]);
  });
  const cup = kit.holds[1] ?? HOLDS[6];
  place(ctx, 0.24, -0.6, 1, () => cup(ctx, paint, kit.colors[3], kit.colors[1]));
  branch(ctx, paint, [0.07, -0.62], [0.24, -0.58], 0.024, kit.mittens);
  branch(ctx, paint, [-0.2, -0.64], [-0.38, -0.44], 0.024, kit.mittens);
  lump(ctx, paint, [-0.05, -0.86, 0.145, 0.14], kit.rand);
  if (kit.neck) place(ctx, -0.05, -0.73, 0.14, () => kit.neck?.(ctx, paint, kit.colors[2], kit.colors[3]));
  place(ctx, -0.05, -0.86, 0.145, () => face(ctx, paint, [...kit.face.slice(0, 4), 0.9], kit.glasses));
  if (kit.hat) place(ctx, -0.05, -0.96, 0.25, () => kit.hat?.(ctx, paint, kit.colors[4], kit.colors[5]), -0.08);
};

/** Made by crows: more twigs than snow. */
const crowWork: Build = (ctx, paint, kit) => {
  const { wood, coal, carrot } = paint;
  for (const [x, y, dx, dy] of [[-0.2, -0.2, -0.24, 0.02], [0.22, -0.26, 0.24, -0.1], [-0.12, -0.6, -0.22, -0.16], [0.16, -0.62, 0.24, -0.04], [0.05, -0.76, 0.1, -0.2], [-0.06, -0.8, -0.12, -0.18], [0, -0.82, 0.0, -0.22]]) {
    line(ctx, wood, 0.022, [[x, y], [x + dx, y + dy]]);
    line(ctx, wood, 0.014, [[x + dx * 0.6, y + dy * 0.6], [x + dx * 0.9 + 0.05, y + dy * 0.6 - 0.06]]);
  }
  for (const s of [-1, 1]) curve(ctx, wood, 0.024, [[s * 0.1, -0.08], [s * 0.12, 0.0], [s * 0.22, 0.01]]);
  lump(ctx, paint, [0.02, -0.3, 0.26, 0.25], kit.rand);
  lump(ctx, paint, [0.04, -0.68, 0.17, 0.17], kit.rand);
  for (const s of [-1, 1]) shape(ctx, lerpColor(coal, wood, 0.2), [[s * 0.22 + 0.02, -0.42], [s * 0.42, -0.34], [s * 0.46, -0.14], [s * 0.32, -0.18], [s * 0.24, -0.24]]);
  poly(ctx, carrot, [[-0.05, -0.72], [-0.34, -0.63], [-0.05, -0.6]]);
  line(ctx, lerpColor(carrot, coal, 0.3), 0.012, [[-0.06, -0.655], [-0.28, -0.635]]);
  for (const x of [-0.03, 0.1]) disc(ctx, coal, x, -0.76, 0.03);
  for (let k = 0; k < 4; k++) disc(ctx, pick(kit.colors, k / 4), -0.1 + k * 0.08, -0.4 + Math.abs(k - 1.5) * -0.03, 0.026);
  if (kit.neck) place(ctx, 0.04, -0.53, 0.15, () => kit.neck?.(ctx, paint, kit.colors[2], kit.colors[3]));
};

/** Long neck, twigs for horns, patches of leaves. */
const snowGiraffe: Build = (ctx, paint, kit) => {
  const { wood, coal, carrot } = paint;
  for (const x of [-0.24, -0.1, 0.12, 0.24]) lump(ctx, paint, [x, -0.13, 0.055, 0.15], kit.rand);
  lump(ctx, paint, [0, -0.36, 0.3, 0.17], kit.rand);
  for (const [x, y, r] of [[0.2, -0.52, 0.1], [0.24, -0.66, 0.09], [0.28, -0.8, 0.08], [0.3, -0.93, 0.075]]) lump(ctx, paint, [x, y, r, r * 1.05], kit.rand);
  for (const s of [0, 1]) {
    line(ctx, wood, 0.018, [[0.29 + s * 0.06, -1.1], [0.27 + s * 0.09, -1.2]]);
    disc(ctx, wood, 0.27 + s * 0.09, -1.21, 0.022);
  }
  lump(ctx, paint, [0.37, -1.05, 0.13, 0.085], kit.rand);
  disc(ctx, coal, 0.35, -1.08, 0.018);
  for (const y of [-1.05, -1.02]) disc(ctx, coal, 0.47, y, 0.008);
  curve(ctx, coal, 0.012, [[0.4, -1.0], [0.44, -0.99], [0.48, -1.0]]);
  const leaf = lerpColor(carrot, wood, 0.3);
  for (const [x, y, a] of [[-0.16, -0.4, 0.3], [0.02, -0.42, 1.2], [-0.06, -0.3, 2], [0.14, -0.34, 0.6], [0.22, -0.58, 1], [0.27, -0.76, 0.2]]) disc(ctx, leaf, x, y, 0.05, 0.03, a);
  curve(ctx, wood, 0.016, [[-0.29, -0.4], [-0.38, -0.32], [-0.37, -0.2]]);
  place(ctx, 0.255, -0.72, 0.1, () => (kit.neck ?? stripedScarf)(ctx, paint, kit.colors[2], kit.colors[3]));
};

const BUILDS: readonly Build[] = [
  stacked([[0, -0.25, 0.3, 0.25], [0.02, -0.6, 0.21, 0.18], [-0.01, -0.86, 0.15, 0.145]]),
  upsideDown,
  stacked([[0, -0.37, 0.42, 0.37], [0.04, -0.83, 0.15, 0.145]], { belly: 0, arms: [[-0.56, -0.7], [0.56, -0.62]] }),
  melting,
  stacked([[0, -0.13, 0.17, 0.14], [0.02, -0.34, 0.145, 0.12], [-0.02, -0.53, 0.13, 0.11], [0.02, -0.71, 0.12, 0.105], [-0.01, -0.91, 0.125, 0.12]], { belly: 2, arms: [[-0.34, -0.9], [0.36, -0.5]] }),
  snowDog,
  bucketTower,
  leaningPair,
  crowWork,
  stacked([[0, -0.48, 0.27, 0.49]], { belly: 0, arms: [[-0.42, -0.36], [0.42, -0.7]] }),
  resting,
  snowCat,
  caterpillar,
  snowGiraffe,
  stacked([[0, -0.2, 0.24, 0.2], [0.03, -0.57, 0.3, 0.22], [0.0, -0.88, 0.14, 0.135]], { arms: [[-0.5, -0.86], [0.5, -0.86]], lean: 0.08 }),
];

function crow(ctx: Ctx, color: string, beak: string, eye: string, wing: 'folded' | 'open', carries?: () => void) {
  carries?.();
  if (wing === 'open') shape(ctx, color, [[-0.1, -0.3], [-0.34, -0.86], [-0.16, -0.78], [-0.06, -0.9], [0.06, -0.72], [0.18, -0.34]]);
  poly(ctx, color, [[-0.3, -0.36], [-0.72, -0.3], [-0.66, -0.18], [-0.24, -0.2]]);
  shape(ctx, color, [[-0.4, -0.3], [-0.16, -0.48], [0.14, -0.46], [0.32, -0.28], [0.1, -0.1], [-0.2, -0.12]]);
  disc(ctx, color, 0.3, -0.48, 0.17);
  poly(ctx, beak, [[0.42, -0.55], [0.74, -0.44], [0.42, -0.4]]);
  disc(ctx, eye, 0.35, -0.52, 0.035);
  if (wing === 'folded') for (const x of [-0.04, 0.08]) line(ctx, beak, 0.035, [[x, -0.12], [x, 0], [x + 0.08, 0]]);
}

// scheme-mode: semantic — snow and fields are mixed from the palette
export const snowFolkGathering: PatternGenerator = {
  name: 'snow-folk-gathering',
  displayName: 'Snow Folk Gathering',
  description:
    'A winter field full of snow people that somebody built with great care: thin, round, upside down or half melted, in buckets, scarves and saucepan hats, with a snow dog, children who roll the next ball and crows at work.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;
    const snowSize = getParam(options, paramDefs, 'snowSize');
    const wardrobe = getParam(options, paramDefs, 'wardrobe');
    const thaw = getParam(options, paramDefs, 'thaw');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand);
    const layoutRand = forkRand(rand);
    const deckRand = forkRand(rand);
    const groundAt = forkPlaces(rand);

    const short = Math.min(width, height);
    const unit = short / Math.min(granularity, short / 72);
    const cy = height / 2;
    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue, brights } = tones;
    const one = pool[0];
    const tint = (share: number) => lerpColor(bg, one, share);
    const field = rich ? relight(hue(212), night ? 27 : 69, night ? 45 : 48) : night ? tint(0.1) : lerpColor(one, bg, 0.16);
    const snow = rich ? lerpColor(pale, '#ffffff', 0.3) : night ? lerpColor(one, pale, 0.4) : lerpColor(bg, pale, 0.6);
    const paint: Paint = {
      ...tones,
      field,
      snow,
      shade: rich ? lerpColor(snow, relight(hue(222), 52, 50), night ? 0.44 : 0.4) : lerpColor(snow, field, 0.38),
      lit: lerpColor(snow, '#ffffff', 0.7),
      under: lerpColor(field, ink, night ? 0.35 : 0.24),
      coal: ink,
      carrot: rich ? relight(hue(26), 54, 92) : night ? tint(0.45) : lerpColor(one, bg, 0.12),
      wood: rich ? relight(hue(22), night ? 30 : 27, 42) : night ? tint(0.3) : lerpColor(one, ink, 0.2),
      grass: rich ? relight(hue(105), night ? 38 : 42, 48) : night ? tint(0.36) : lerpColor(one, ink, 0.12),
      water: rich ? relight(hue(202), night ? 44 : 55, 62) : night ? tint(0.24) : lerpColor(one, bg, 0.34),
      metal: rich ? lerpColor(lerpColor(pale, ink, 0.4), hue(215), 0.15) : night ? tint(0.55) : lerpColor(bg, one, 0.6),
      blush: rich ? relight(hue(355), 66, 72) : lerpColor(snow, field, 0.4),
    };
    const { under, wood, carrot, grass, water } = paint;
    const ridge = lerpColor(field, snow, night ? 0.24 : 0.5);

    ctx.fillStyle = field;
    ctx.fillRect(0, 0, width, height);

    /** The field lies back a little, so rows stand closer than they would from above. */
    const lie = 0.88;
    const items = wideToss(layoutRand, { width, height: height / lie, unit, pad: 0.35, focus: [(plan() - 0.5) * 0.4, 0.02 + (plan() - 0.5) * 0.08] }, [
      { radius: 0.205, jitter: 0.12 },
      { radius: 0.108, jitter: 0.2, fill: 0.95 },
      { radius: 0.05, jitter: 0.3, fill: 0.9 },
    ], 0.012).map((item) => ({ ...item, y: cy + (item.y - height / lie / 2) * lie }));

    // ── Ground: drifts, sparkle, and grass where the snow is gone
    const cell = 0.17 * unit;
    for (let j = Math.floor(-cy / cell) - 1; j <= cy / cell + 1; j++) for (let i = Math.floor(-width / 2 / cell) - 1; i <= width / 2 / cell + 1; i++) {
      const [dx, dy, kind, size, more] = rolls(groundAt(i, j), 5);
      const [x, y] = [width / 2 + (i + dx) * cell, cy + (j + dy) * cell];
      const s = unit * mix(0.05, 0.11, size);
      if (kind < thaw * 0.42) {
        shape(ctx, lerpColor(field, under, 0.8), [[-1.2, 0.05], [-0.6, -0.36], [0.2, -0.28], [1.1, -0.34], [1.3, 0.12], [0.4, 0.36], [-0.6, 0.3]].map(([a, b]): Dot => [x + a * s, y + b * s]));
        shape(ctx, grass, [[-1.05, 0.08], [-0.55, -0.26], [0.2, -0.18], [1.0, -0.24], [1.15, 0.12], [0.36, 0.3], [-0.55, 0.26]].map(([a, b]): Dot => [x + a * s, y + b * s]));
        for (let k = 0; k < 5; k++) line(ctx, lerpColor(grass, pale, 0.3), Math.max(0.8, s * 0.05), [[x + (k * 0.4 - 0.8) * s, y + ((k * 0.37) % 0.3) * s], [x + (k * 0.4 - 0.72 + more * 0.1) * s, y + (((k * 0.37) % 0.3) - 0.3) * s]]);
        for (const q of [-0.45, 0.3]) if (more > 0.35) {
          line(ctx, lerpColor(grass, ink, 0.25), Math.max(0.8, s * 0.045), [[x + q * s, y + 0.12 * s], [x + q * s, y - 0.32 * s]]);
          shape(ctx, contrastingColor(grass, [pick(brights, more), snow], 1.5), [[x + (q - 0.12) * s, y - 0.5 * s], [x + q * s, y - 0.4 * s], [x + (q + 0.12) * s, y - 0.5 * s], [x + (q + 0.1) * s, y - 0.24 * s], [x + (q - 0.1) * s, y - 0.24 * s]]);
        }
      } else if (kind > 0.6) {
        curve(ctx, ridge, Math.max(1, s * 0.09), [[x - s, y + s * 0.1], [x - s * 0.4, y - s * 0.14], [x + s * 0.3, y + s * 0.02], [x + s, y - s * 0.16]]);
        curve(ctx, lerpColor(field, under, 0.55), Math.max(1, s * 0.06), [[x - s * 0.85, y + s * 0.24], [x - s * 0.3, y + s * 0.02], [x + s * 0.35, y + s * 0.16], [x + s * 0.8, y + s * 0.04]]);
      } else if (kind > 0.5) for (const [a, b] of [[0, 0], [0.5, -0.3], [-0.4, 0.35]]) for (const t of [0, 1.05, 2.1]) line(ctx, ridge, Math.max(0.7, s * 0.045), [[x + a * s - Math.cos(t) * s * 0.12, y + b * s - Math.sin(t) * s * 0.12], [x + a * s + Math.cos(t) * s * 0.12, y + b * s + Math.sin(t) * s * 0.12]]);
    }

    // ── Decks, so that neighbours differ
    const deal = (count: number) => {
      const order = Array.from({ length: count }, (_, i) => i);
      const cards = rolls(deckRand, count);
      for (let i = count - 1; i > 0; i--) {
        const k = Math.floor(cards[i] * (i + 1));
        [order[i], order[k]] = [order[k], order[i]];
      }
      return order;
    };
    const [builds, hats, necks, bellies, holds, scenes] = [deal(BUILDS.length), deal(HATS.length), deal(NECKS.length), deal(BODIES.length), deal(HOLDS.length), deal(7)];
    const center = (item: TossItem) => Math.hypot(item.x - width / 2, item.y - cy);
    const rank = (tier: number) => items.filter((item) => item.tier === tier).sort((a, b) => center(a) - center(b));
    const things: { y: number; draw: () => void }[] = [];
    const wear = (backdrop: string, roll: number) => contrastingColor(backdrop, [pick(brights, roll), pick(brights, (roll + 0.39) % 1), pick(brights, (roll + 0.71) % 1), ink], 1.7);

    /** The band that a rolled ball leaves: its wall of snow on both sides, the bare ground between. */
    const track = (points: readonly Dot[], wide: number) => {
      curve(ctx, ridge, wide * 1.3, points);
      curve(ctx, lerpColor(field, under, 0.6), wide, points);
      const dense = 14;
      for (let k = 1; k < dense; k++) {
        const t = (k / dense) * (points.length - 1);
        const [a, b] = [points[Math.floor(t)], points[Math.min(points.length - 1, Math.floor(t) + 1)]];
        const [x, y] = between(a, b, t % 1);
        const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const [nx, ny] = [-(b[1] - a[1]) / long, (b[0] - a[0]) / long];
        line(ctx, lerpColor(field, under, 0.3), Math.max(1, wide * 0.1), [[x + nx * wide * 0.32, y + ny * wide * 0.32], [x - nx * wide * 0.3, y - ny * wide * 0.3]]);
      }
    };

    // ── The snow folk
    const kitOf = (own: Rand, n: number, backdrop: string): Kit => {
      const [hatRoll, neckRoll, bellyRoll, holdRoll, otherRoll, mittenRoll, bootRoll, glassRoll] = rolls(own, 8);
      const colorRolls = rolls(own, 6);
      const faces = rolls(own, 5);
      const [soft, mitten, boot] = rolls(own, 3);
      const has = (roll: number, share: number) => roll < share * wardrobe;
      const colors = colorRolls.map((roll, i) => (i % 2 ? contrastingColor(wear(snow, colorRolls[i - 1]), [pick([...brights, snow], roll), snow, ink], 1.5) : wear(snow, roll)));
      return {
        hat: has(hatRoll, 1.08) ? HATS[hats[n % HATS.length]] : undefined,
        neck: has(neckRoll, 0.98) ? NECKS[necks[n % NECKS.length]] : undefined,
        belly: has(bellyRoll, 1.02) ? BODIES[bellies[n % BODIES.length]] : undefined,
        holds: [has(otherRoll, 0.4) ? HOLDS[holds[(n + 3) % HOLDS.length]] : undefined, has(holdRoll, 0.85) ? HOLDS[holds[n % HOLDS.length]] : undefined],
        colors,
        mittens: has(mittenRoll, 0.55) ? contrastingColor(backdrop, [pick(brights, mitten), snow], 1.5) : undefined,
        boots: has(bootRoll, 0.5) ? contrastingColor(backdrop, [pick(brights, boot), ink, snow], 1.4) : undefined,
        glasses: has(glassRoll, 0.24),
        face: faces,
        soft: clamp(thaw * (0.35 + soft * 0.75), 0, 1),
        rand: forkRand(own),
      };
    };
    const folk = (x: number, y: number, h: number, build: Build, kit: Kit, mirror: number) => things.push({ y, draw: () => {
      place(ctx, x, y, h, () => {
        shape(ctx, under, [[-0.34, 0.02], [0.05, -0.07], [0.5, -0.05], [0.86, 0.01], [0.6, 0.09], [0.1, 0.1], [-0.3, 0.07]]);
        if (kit.soft > 0.3) disc(ctx, water, 0.02, 0.025, 0.3 + kit.soft * 0.26, 0.05 + kit.soft * 0.045);
        // Snow that was scraped together at the foot
        for (const [dx, r] of [[-0.3, 0.05], [-0.2, 0.035], [0.27, 0.045], [0.36, 0.03]]) disc(ctx, lerpColor(snow, paint.shade, 0.25), dx, 0.0, r, r * 0.6);
      });
      place(ctx, x, y, h, () => build(ctx, paint, kit), 0, mirror);
    } });
    const heroes = rank(0);
    for (const [n, item] of heroes.entries()) {
      const own = item.rand;
      const [mirrorRoll, sizeRoll, trackRoll, bend] = rolls(own, 4);
      const kit = kitOf(own, n, field);
      const y = item.y + item.r * 0.8;
      const mirror = mirrorRoll < 0.3 ? -1 : 1;
      const h = item.r * 1.62 * (0.94 + sizeRoll * 0.12) * snowSize;
      const side = trackRoll < 0.5 ? -1 : 1;
      if (inReach(item, width, height, unit * 0.9)) {
        const w = unit * 0.052;
        track([[item.x, y - unit * 0.015], [item.x + side * unit * 0.2, y + unit * 0.035], [item.x + side * unit * 0.38, y - unit * (0.1 + bend * 0.08)], [item.x + side * unit * (0.62 + bend * 0.1), y - unit * (0.02 + bend * 0.12)]], w);
      }
      folk(item.x, y, h, BUILDS[builds[n % builds.length]], kit, mirror);
    }

    // ── Children, crows, small snow folk
    const kids = (own: Rand) => dress(tones, field, own);
    const helper = (x: number, y: number, h: number, look: Look, pose: Pose, mirror: number, own: Rand) => place(ctx, x, y, h, () => {
      disc(ctx, under, 0.1, 0.0, 0.3, 0.05);
      figure(ctx, look, pose, { hat: 'bobble', hatColor: contrastingColor(look.top, [pick(brights, own()), ink, pale], 1.4), scarf: contrastingColor(look.top, [pick(brights, own()), pale, ink], 1.4) });
    }, 0, mirror);
    const black = contrastingColor(field, [ink, lerpColor(ink, pale, 0.75)], 1.7);
    for (const [n, item] of rank(1).entries()) {
      const own = item.rand;
      const [a, b, mirrorRoll] = rolls(own, 3);
      const mirror = mirrorRoll < 0.5 ? -1 : 1;
      const look = kids(own);
      const other = kids(own);
      const more = forkRand(own);
      const { x, r } = item;
      const y = item.y + r * 0.75;
      if (!inReach(item, width, height, unit * 0.45)) continue;
      const scene = scenes[n % scenes.length];
      if (scene === 0 || scene === 1) {
        // Rolls the next ball, which has become bigger than planned
        const ballR = r * mix(0.42, 0.62, a) * mix(0.8, 1.1, snowSize - 0.4);
        track([[x + mirror * r * 0.4, y - ballR * 0.1], [x - mirror * r * 0.7, y + r * 0.05], [x - mirror * r * 1.5, y - r * (0.4 + b * 0.3)], [x - mirror * r * 2.4, y - r * 0.2]], ballR * 1.25);
        things.push({ y, draw: () => {
          disc(ctx, under, x + mirror * r * 0.45 + r * 0.12, y, ballR * 1.15, ballR * 0.25);
          lump(ctx, paint, [x + mirror * r * 0.45, y - ballR * 0.9, ballR, ballR], more);
          helper(x - mirror * r * 0.34, y + r * 0.04, r * 1.35, look, { ...STOOP, arms: [[[0.3, -0.62], [0.44, -0.6]], [[0.32, -0.52], [0.46, -0.46]]], hip: [-0.12, -0.46], neck: [0.14, -0.68] }, mirror, more);
        } });
      } else if (scene === 2) {
        // Two of them give a small one its nose
        const kit = kitOf(more, n + 5, field);
        folk(x, y, r * 1.35 * snowSize, BUILDS[0], { ...kit, holds: [undefined, undefined], boots: undefined }, 1);
        things.push({ y: y + 1, draw: () => {
          helper(x - r * 0.78, y + r * 0.06, r * 1.15, look, POINT, 1, more);
          place(ctx, x - r * 0.41, y - r * 0.9, r * 0.3, () => poly(ctx, carrot, [[0, -0.16], [0.7, 0], [0, 0.16]]));
          helper(x + r * 0.8, y + r * 0.03, r * 1.1, other, CHEER, -1, more);
        } });
      } else if (scene === 3) {
        // Crows build their own
        const kit = kitOf(more, n + 2, field);
        folk(x, y, r * 1.4 * snowSize, crowWork, { ...kit, holds: [undefined, undefined] }, mirror);
        things.push({ y: y + 1, draw: () => {
          place(ctx, x + r * 0.72, y + r * 0.05, r * 0.5, () => crow(ctx, black, carrot, snow, 'folded', () => line(ctx, wood, 0.05, [[0.5, -0.62], [0.82, -0.3]])), 0, -1);
          place(ctx, x - r * 0.62, y - r * 0.92, r * 0.5, () => crow(ctx, black, carrot, snow, 'open', () => disc(ctx, paint.coal, 0.76, -0.42, 0.08)), -0.1);
        } });
      } else if (scene === 4) {
        // A sledge with everything a snow person needs
        const pull = contrastingColor(field, [pick(brights, a), ink], 1.6);
        things.push({ y, draw: () => {
          disc(ctx, under, x, y, r * 0.8, r * 0.1);
          place(ctx, x - mirror * r * 0.35, y, r * 0.95, () => {
            for (const dx of [-0.38, 0.3]) line(ctx, wood, 0.05, [[dx, -0.03], [dx, -0.2]]);
            curve(ctx, pull, 0.06, [[-0.55, -0.01], [0.4, -0.01], [0.6, -0.1], [0.62, -0.26]]);
            line(ctx, wood, 0.08, [[-0.5, -0.22], [0.5, -0.22]], 'butt');
            poly(ctx, pull, [[-0.42, -0.26], [-0.48, -0.56], [-0.04, -0.56], [-0.1, -0.26]]);
            for (const [dx, dy] of [[-0.36, -0.58], [-0.24, -0.62], [-0.14, -0.57], [-0.28, -0.7]]) disc(ctx, paint.coal, dx, dy, 0.08);
            for (const [k, dx] of [0.06, 0.18, 0.3].entries()) {
              poly(ctx, carrot, [[dx, -0.28], [dx + 0.12, -0.28], [dx + 0.1 + k * 0.03, -0.66]]);
              line(ctx, grass, 0.03, [[dx + 0.06, -0.28], [dx + 0.02, -0.2]]);
            }
            line(ctx, ink, 0.025, [[0.62, -0.24], [1.05, -0.52]]);
          }, 0, mirror);
          helper(x + mirror * r * 0.72, y + r * 0.02, r * 1.25, look, { ...WALK, arms: [[[-0.1, -0.6], [-0.2, -0.46]], [[0.12, -0.58], [0.2, -0.44]]] }, mirror, more);
        } });
      } else if (scene === 5) {
        // A wall of snow, and somebody who throws
        things.push({ y, draw: () => {
          disc(ctx, under, x + r * 0.15, y, r * 0.95, r * 0.12);
          helper(x - r * 0.2, y - r * 0.12, r * 1.25, look, { ...CHEER, arms: [[[-0.16, -0.84], [-0.26, -0.98]], [[0.16, -0.68], [0.3, -0.62]]] }, 1, more);
          lump(ctx, paint, [x - r * 0.2 - r * 1.25 * 0.27, y - r * 0.12 - r * 1.25 * 1.02, r * 0.11, r * 0.11], more);
          for (const [row, count] of [[0, 4], [1, 3]]) for (let k = 0; k < count; k++) lump(ctx, paint, [x + (k - (count - 1) / 2) * r * 0.42, y - r * (0.14 + row * 0.25), r * 0.24, r * 0.15], more);
          for (const [dx, dy] of [[0.72, 0], [0.88, 0], [0.8, -0.12]]) lump(ctx, paint, [x + dx * r, y + (dy - 0.06) * r + r * 0.1, r * 0.09, r * 0.09], more);
        } });
      } else {
        const kit = kitOf(more, n + 7, field);
        folk(x, y, r * 1.55 * snowSize, BUILDS[builds[(n + 7) % builds.length]], kit, mirror);
      }
    }
    if (unit * 0.05 > 6) for (const item of rank(2)) {
      const own = item.rand;
      const [kind, a, b] = rolls(own, 3);
      const more = forkRand(own);
      const { x, r } = item;
      const y = item.y + r * 0.7;
      const mirror = a < 0.5 ? -1 : 1;
      if (!inReach(item, width, height, unit * 0.12)) continue;
      things.push({ y, draw: () => {
        if (kind < 0.26) place(ctx, x, y, r * 1.6, () => crow(ctx, black, carrot, snow, b < 0.4 ? 'open' : 'folded', b > 0.7 ? () => poly(ctx, carrot, [[0.5, -0.56], [0.62, -0.3], [0.86, -0.36]]) : undefined), 0, mirror);
        else if (kind < 0.46) {
          // A small fir with a load of snow
          disc(ctx, under, x + r * 0.2, y, r * 0.7, r * 0.14);
          rect(ctx, wood, x - r * 0.08, y - r * 0.3, r * 0.16, r * 0.3);
          const green = rich ? relight(hue(150), night ? 26 : 30, 42) : night ? tint(0.34) : lerpColor(one, ink, 0.3);
          for (const [k, w] of [0.7, 0.56, 0.4].entries()) {
            poly(ctx, green, [[x - w * r, y - r * (0.22 + k * 0.42)], [x, y - r * (0.95 + k * 0.4)], [x + w * r, y - r * (0.22 + k * 0.42)]]);
            shape(ctx, snow, [[x - w * r * 0.55, y - r * (0.5 + k * 0.42)], [x, y - r * (0.98 + k * 0.4)], [x + w * r * 0.5, y - r * (0.52 + k * 0.42)], [x + w * r * 0.1, y - r * (0.5 + k * 0.42)], [x - w * r * 0.2, y - r * (0.62 + k * 0.42)]]);
          }
        } else if (kind < 0.62) {
          // Balls that were too small
          for (const [dx, dy, s] of [[-0.42, 0, 0.34], [0.2, 0.06, 0.42], [-0.08, -0.46, 0.3]]) lump(ctx, paint, [x + dx * r, y + (dy - s * 0.8) * r, s * r, s * r], more);
        } else if (kind < 0.62 + thaw * 0.24) {
          // All that is left of one
          disc(ctx, water, x, y - r * 0.1, r * 0.95, r * 0.34);
          disc(ctx, lerpColor(water, pale, 0.4), x - r * 0.3, y - r * 0.18, r * 0.36, r * 0.09);
          lump(ctx, paint, [x + r * 0.1, y - r * 0.22, r * 0.4, r * 0.2], more);
          place(ctx, x + r * 0.05, y - r * 0.36, r * 0.75, () => HATS[hats[Math.floor(b * HATS.length)]](ctx, paint, wear(field, a), snow), -0.2);
          poly(ctx, carrot, [[x - r * 0.6, y - r * 0.1], [x - r * 0.2, y + r * 0.04], [x - r * 0.56, y + r * 0.06]]);
          for (const dx of [0.42, 0.56, 0.68]) disc(ctx, ink, x + dx * r, y - r * (0.1 - (dx % 0.1)), r * 0.06);
        } else if (kind < 0.86) {
          const kit = kitOf(more, Math.floor(b * 60), field);
          place(ctx, x, y, r * 1.75 * snowSize, () => {
            disc(ctx, under, 0.08, 0.01, 0.36, 0.06);
            stacked([[0, -0.3, 0.36, 0.3], [0.02, -0.76, 0.24, 0.23]], { belly: 0, arms: [[-0.52, -0.6], [0.52, -0.5]] })(ctx, paint, { ...kit, holds: [undefined, undefined], belly: buttons, glasses: false });
          }, 0, mirror);
        } else {
          // Footprints that lead nowhere
          for (let k = 0; k < 6; k++) disc(ctx, under, x + (k - 2.5) * r * 0.38, y - r * 0.4 + (k % 2 ? 0.14 : -0.1) * r - k * r * 0.06, r * 0.1, r * 0.06, -0.2);
        }
      } });
    }
    things.sort((a, b) => a.y - b.y);
    for (const { draw } of things) draw();
  },
};

/** Whether a tossed thing with some room around it can be seen. */
function inReach({ x, y }: TossItem, width: number, height: number, room: number) {
  return x > -room && x < width + room && y > -room && y < height + room;
}
