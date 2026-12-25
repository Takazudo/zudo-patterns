import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getOversampleScale,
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
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'streamerSize', label: 'Streamer Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wind', label: 'Wind (light to strong)', min: 0.25, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'families', label: 'Families (few to many)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (t: number) => Math.max(0, Math.min(1, t));

/** A palette colour at another lightness. It stays fresh where a mix with the paper would go grey. */
function atLightness(color: string, lightness: number, saturation: number): string {
  const { h, s } = rgbToHsl(...hexToRgb(color));
  return rgbToHex(...hslToRgb(h, s < 8 ? s : Math.min(s, saturation), lightness));
}

interface Paint {
  bg: string;
  ink: string;
  pale: string;
  sky: string;
  night: boolean;
  gold: string;
  leaf: string;
  blossom: string;
  water: string;
  roofs: string[];
  /** Strong cloth colours that stand out from the sky. */
  cloth: string[];
  timber: string;
}

// ── Shapes ──────────────────────────────────────────────────────────────────

function trace(ctx: Ctx, points: readonly Dot[]) {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
}

function fillShape(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx, points);
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace(ctx, points);
  ctx.stroke();
}

function disc(ctx: Ctx, x: number, y: number, rx: number, ry: number, color: string, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

// ── Cloth in the wind ───────────────────────────────────────────────────────

const STEPS = 40;

/** Places on a tube of cloth: `u` runs from the mouth to the tail tips, `v` from back (-1) to belly (1). */
type Cloth = (u: number, v: number) => Dot;

/** Half the height of the cloth along its length. */
function girth(u: number): number {
  const keys: Dot[] = [[0, 0.112], [0.24, 0.142], [0.52, 0.118], [0.8, 0.07], [0.88, 0.092], [1, 0.165]];
  for (let i = 1; i < keys.length; i++) {
    const [to, high] = keys[i];
    if (u > to) continue;
    const [from, low] = keys[i - 1];
    const t = (u - from) / (to - from);
    return lerp(low, high, t * t * (3 - 2 * t));
  }
  return keys[keys.length - 1][1];
}

/** A length of cloth that leaves the pole and waves. Light wind lets it hang. */
function windCloth(droop: number, sway: number, phase: number): Cloth {
  const [xs, ys, angles]: number[][] = [[0], [0], []];
  const angleAt = (t: number) =>
    droop * (0.7 + 0.45 * t) + sway * (0.3 + 0.8 * t) * Math.sin((t * 1.15 - phase) * TAU);
  for (let i = 0; i <= STEPS; i++) {
    angles.push(angleAt(i / STEPS));
    if (i === STEPS) break;
    const middle = angleAt((i + 0.5) / STEPS);
    xs.push(xs[i] + Math.cos(middle) / STEPS);
    ys.push(ys[i] + Math.sin(middle) / STEPS);
  }
  return (u, v) => {
    const at = clamp01(u) * STEPS;
    const i = Math.min(STEPS - 1, Math.floor(at));
    const t = at - i;
    const angle = lerp(angles[i], angles[i + 1], t);
    const h = v * girth(u);
    return [lerp(xs[i], xs[i + 1], t) - Math.sin(angle) * h, lerp(ys[i], ys[i + 1], t) + Math.cos(angle) * h];
  };
}

interface Carp {
  body: string;
  /** Lighter or darker cloth of the belly and the scale rims. */
  trim: string;
  deep: string;
  fin: string;
  ring: string;
  eye: string;
  pupil: string;
  style: number;
}

const along = (cloth: Cloth, from: number, to: number, v: number | ((u: number) => number), steps = 24): Dot[] =>
  Array.from({ length: steps + 1 }, (_, i) => {
    const u = lerp(from, to, i / steps);
    return cloth(u, typeof v === 'number' ? v : v(u));
  });

/** One streamer. Its length is 1; `px` is that length in pixels, which sets how much detail is worth drawing. */
function drawCarp(ctx: Ctx, cloth: Cloth, look: Carp, px: number) {
  const { body, trim, deep, fin, ring, eye, pupil, style } = look;
  const fine = px > 120;
  const hair = Math.max(0.0055, 1 / px);
  const outline: Dot[] = [
    ...along(cloth, 0, 0.97, -1, 30),
    cloth(1, -0.93),
    cloth(0.985, -0.6),
    cloth(0.925, -0.12),
    cloth(0.91, 0),
    cloth(0.925, 0.12),
    cloth(0.985, 0.6),
    cloth(1, 0.93),
    ...along(cloth, 0.97, 0, 1, 30),
  ];

  // Loose fins of the back and the belly.
  const flap = (from: number, to: number, side: 1 | -1, height: number) => {
    const edge = Array.from({ length: 13 }, (_, i) => {
      const t = i / 12;
      const rise = Math.sin(Math.min(1, t * 1.25) * Math.PI * 0.5) * (1 - 0.35 * t);
      return cloth(lerp(from, to + 0.045, t), side * (0.95 + height * rise * (1 + 0.08 * Math.sin(t * 26))));
    });
    fillShape(ctx, fin, [...edge, cloth(to, side * 0.9), cloth(from, side * 0.9)]);
    if (!fine) return;
    ctx.strokeStyle = deep;
    ctx.lineWidth = hair;
    ctx.beginPath();
    for (let i = 2; i < 12; i += 2) trace(ctx, [cloth(lerp(from, to, (i - 1.4) / 12), side * 0.95), edge[i]]);
    ctx.stroke();
  };
  flap(0.27, 0.56, -1, 0.5);
  flap(0.33, 0.42, 1, 0.55);
  flap(0.6, 0.67, 1, 0.6);

  fillShape(ctx, body, outline);
  ctx.save();
  ctx.beginPath();
  trace(ctx, outline);
  ctx.closePath();
  ctx.clip();

  // Scales overlap towards the tail, so the ones near the head go on last.
  const [first, last] = [0.3, 0.83];
  const rows = fine ? 9 : 6;
  const across = px > 70 ? 3 : 2;
  const pitch = (last - first) / rows;
  for (let row = rows; row >= 0; row--) {
    const u = first + (row - 0.3) * pitch;
    const shift = row % 2 === 0 ? 0 : 1 / across;
    for (let k = -1; k <= across; k++) {
      const v = -1 + shift + (k * 2 + 1) / across;
      const reach = (scale: number): Dot[] =>
        Array.from({ length: 9 }, (_, i) => {
          const a = -Math.PI / 2 + (i / 8) * Math.PI;
          return cloth(u + pitch * (0.2 + 1.15 * scale) * Math.cos(a), v + (1.02 / across) * scale * Math.sin(a));
        });
      const tint = style === 1 ? lerpColor(body, trim, 0.62 * (row / rows)) : v > 0.55 ? lerpColor(body, trim, 0.42) : body;
      fillShape(ctx, trim, reach(1));
      fillShape(ctx, tint, reach(0.84));
      if (!fine) continue;
      if (style === 0) fillShape(ctx, lerpColor(tint, deep, 0.42), reach(0.42));
      else if (style === 2) {
        const [x, y] = cloth(u + pitch * 0.62, v);
        disc(ctx, x, y, 0.011, 0.011, trim);
      } else line(ctx, lerpColor(tint, deep, 0.5), hair * 1.2, reach(0.52));
    }
  }

  // Tail with rays.
  fillShape(ctx, fin, [...along(cloth, 0.835, 1, -1.2, 8), ...along(cloth, 1, 0.835, 1.2, 8), cloth(0.86, 0)]);
  ctx.strokeStyle = deep;
  ctx.lineWidth = hair * 1.3;
  ctx.beginPath();
  for (const v of fine ? [-0.78, -0.52, -0.27, 0, 0.27, 0.52, 0.78] : [-0.5, 0, 0.5]) trace(ctx, [cloth(0.85, v * 0.7), cloth(0.93, v * 0.92), cloth(1, v * 1.05)]);
  ctx.stroke();
  line(ctx, trim, 0.012, Array.from({ length: 9 }, (_, i) => cloth(0.838 + 0.018 * Math.cos((i / 8 - 0.5) * Math.PI), i / 4 - 1)));

  // Head with a gill cover.
  const cheek = (from: number) => Array.from({ length: 13 }, (_, i): Dot => {
    const v = (i / 12) * 2.2 - 1.1;
    return cloth(from + 0.075 * Math.cos((v * Math.PI) / 2.2), v);
  });
  fillShape(ctx, trim, [...cheek(0.232), cloth(0, 1.1), cloth(0, -1.1)]);
  fillShape(ctx, style === 1 ? deep : lerpColor(body, deep, 0.35), [...cheek(0.212), cloth(0, 1.1), cloth(0, -1.1)]);
  line(ctx, trim, hair * 1.8, cheek(0.165).slice(2, 11));

  // Side fin, printed on the cloth.
  const side = Array.from({ length: 15 }, (_, i) => {
    const t = i / 14;
    const a = lerp(-0.24, 0.62, t);
    const reach = 0.165 * (1 + 0.07 * Math.cos(t * TAU * 3.5));
    return cloth(0.3 + Math.cos(a) * reach, 0.24 + Math.sin(a) * reach * 6.4);
  });
  fillShape(ctx, trim, [cloth(0.27, 0.12), ...side, cloth(0.27, 0.5)]);
  ctx.save();
  ctx.beginPath();
  trace(ctx, [cloth(0.282, 0.19), ...side.map(([x, y]): Dot => {
    const [cx, cy] = cloth(0.3, 0.3);
    return [lerp(cx, x, 0.9), lerp(cy, y, 0.9)];
  }), cloth(0.282, 0.46)]);
  ctx.closePath();
  ctx.fillStyle = fin;
  ctx.fill();
  ctx.restore();
  if (fine) {
    ctx.strokeStyle = deep;
    ctx.lineWidth = hair;
    ctx.beginPath();
    for (let i = 2; i < 14; i += 2) {
      const [x, y] = side[i];
      const [cx, cy] = cloth(0.3, 0.3);
      trace(ctx, [[lerp(cx, x, 0.25), lerp(cy, y, 0.25)], [lerp(cx, x, 0.84), lerp(cy, y, 0.84)]]);
    }
    ctx.stroke();
  }

  // Folds: the cloth turns away from the light below and in the hollows of a wave.
  ctx.fillStyle = withAlpha(deep, 0.2);
  ctx.beginPath();
  trace(ctx, [...along(cloth, 0, 1, (u) => 0.52 + 0.14 * Math.sin(u * 13), 24), ...along(cloth, 1, 0, 1.3, 12)]);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = withAlpha(trim, 0.24);
  ctx.beginPath();
  trace(ctx, [...along(cloth, 0.02, 0.84, -0.86, 20), ...along(cloth, 0.84, 0.02, (u) => -0.66 + 0.07 * Math.sin(u * 17), 20)]);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  line(ctx, deep, hair * 1.2, [...outline, outline[0]]);

  const [ex, ey] = cloth(0.112, -0.26);
  disc(ctx, ex, ey, 0.066, 0.066, deep);
  disc(ctx, ex, ey, 0.058, 0.058, eye);
  disc(ctx, ex, ey, 0.043, 0.043, ring);
  disc(ctx, ex + 0.002, ey, 0.032, 0.032, pupil);
  disc(ctx, ex - 0.012, ey - 0.013, 0.0095, 0.0095, eye);

  // Open mouth, held by a hoop.
  const [mx, my] = cloth(0, 0);
  const [tx, ty] = cloth(0, -1);
  const turn = Math.atan2(my - ty, mx - tx) - Math.PI / 2;
  const h = Math.hypot(mx - tx, my - ty);
  disc(ctx, mx, my, h * 0.4, h * 1.05, deep, turn);
  ctx.strokeStyle = ring;
  ctx.lineWidth = 0.022;
  ctx.beginPath();
  ctx.ellipse(mx, my, h * 0.4, h * 1.05, turn, 0, TAU);
  ctx.stroke();
}

/** The many-coloured tube with loose ends that flies above the carp. */
function drawPennant(ctx: Ctx, droop: number, sway: number, phase: number, colors: readonly string[], ring: string, dark: string) {
  const h = 0.095;
  const bands = 5;
  for (let k = bands - 1; k >= 0; k--) {
    const v = (k + 0.5) / bands - 0.5;
    const cloth = windCloth(droop + v * 0.16, sway * 1.25, phase + k * 0.09);
    const width = (u: number) => (h / bands) * (1.12 + 0.55 * u);
    const [top, low]: Dot[][] = [[], []];
    for (let i = 0; i <= 22; i++) {
      const u = i / 22;
      const [x, y] = cloth(u, 0);
      const spread = v * h * 2 * (1 + u * 0.75);
      top.push([x, y + spread - width(u)]);
      low.unshift([x, y + spread + width(u)]);
    }
    fillShape(ctx, colors[k % colors.length], [...top, cloth(0.95, 0).map((c, i) => (i ? c + v * h * 3.4 : c)) as unknown as Dot, ...low]);
    line(ctx, withAlpha(dark, 0.35), 0.006, low);
  }
  const angle = droop * 0.7;
  ctx.save();
  ctx.rotate(angle);
  fillShape(ctx, colors[1 % colors.length], [[0, -h * 1.05], [0.15, -h * 1.02], [0.15, h * 1.02], [0, h * 1.05]]);
  for (const v of [-0.55, 0, 0.55]) disc(ctx, 0.08, v * h, 0.017, 0.017, ring);
  disc(ctx, 0, 0, h * 0.4, h * 1.08, dark);
  ctx.strokeStyle = ring;
  ctx.lineWidth = 0.02;
  ctx.beginPath();
  ctx.ellipse(0, 0, h * 0.4, h * 1.08, 0, 0, TAU);
  ctx.stroke();
  ctx.restore();
}

/** Spinning wheel of arrow feathers with a gilded ball on top. */
function drawWheel(ctx: Ctx, r: number, turn: number, vane: string, second: string, gold: string, dark: string) {
  disc(ctx, 0, -r * 1.3, r * 0.27, r * 0.3, dark);
  disc(ctx, 0, -r * 1.3, r * 0.22, r * 0.25, gold);
  for (let i = 0; i < 8; i++) {
    ctx.save();
    ctx.rotate(turn + (i / 8) * TAU);
    line(ctx, dark, r * 0.07, [[0, 0], [r * 0.9, 0]], 'butt');
    const color = i % 2 ? vane : second;
    fillShape(ctx, color, [[r * 0.42, 0], [r * 0.56, -r * 0.17], [r, -r * 0.17], [r * 0.88, 0], [r, r * 0.17], [r * 0.56, r * 0.17]]);
    ctx.restore();
  }
  disc(ctx, 0, 0, r * 0.23, r * 0.23, dark);
  disc(ctx, 0, 0, r * 0.15, r * 0.15, gold);
}

// ── Ground ──────────────────────────────────────────────────────────────────

/** Tiled roof seen from the front. Its eaves are 1 wide and rest at y = 0. */
function drawRoof(ctx: Ctx, tile: string, paint: Paint, px: number, roll: number) {
  const { ink, pale, timber, gold } = paint;
  const dark = lerpColor(tile, ink, 0.5);
  const light = lerpColor(tile, pale, 0.4);
  const h = 0.27 + roll * 0.09;
  const top = 0.27 + roll * 0.05;
  const wall = lerpColor(pale, tile, 0.12);

  ctx.fillStyle = wall;
  ctx.fillRect(-0.42, -0.02, 0.84, 0.5);
  ctx.fillStyle = withAlpha(ink, 0.24);
  ctx.fillRect(-0.42, -0.02, 0.84, 0.045);
  ctx.fillStyle = timber;
  for (const x of [-0.42, -0.15, 0.13, 0.4]) ctx.fillRect(x, -0.02, 0.022, 0.5);
  ctx.fillRect(-0.42, 0.055, 0.84, 0.016);
  for (const [x, w] of [[-0.36, 0.17], [0.18, 0.18]]) {
    ctx.fillStyle = paint.night ? gold : lerpColor(pale, gold, 0.35);
    ctx.fillRect(x, 0.09, w, 0.2);
    ctx.fillStyle = timber;
    for (let i = 0; i <= 3; i++) ctx.fillRect(x + (i * w) / 3 - 0.004, 0.09, 0.008, 0.2);
    for (let i = 0; i <= 2; i++) ctx.fillRect(x, 0.09 + i * 0.1 - 0.004, w, 0.008);
  }

  /** A line down the slope, from the ridge to the eaves, that flattens out at the bottom. */
  const fall = (at: number, to = 1): Dot[] =>
    Array.from({ length: 9 }, (_, i) => {
      const t = (i / 8) * to;
      return [at * lerp(top, 0.5, t ** 1.35), -h * (1 - t) ** 1.18 - 0.025 * Math.abs(at) ** 4 * t ** 5];
    });
  fillShape(ctx, tile, [...fall(-1), ...fall(1).reverse()]);
  const columns = Math.max(4, Math.min(11, Math.round(px / 17)));
  for (let i = -columns; i <= columns; i++) {
    line(ctx, dark, 0.017, fall(i / columns), 'butt');
    if (px > 150) line(ctx, light, 0.006, fall(i / columns - 0.012), 'butt');
  }
  if (px > 90) {
    ctx.strokeStyle = withAlpha(dark, 0.75);
    ctx.lineWidth = 0.007;
    ctx.beginPath();
    for (const t of [0.24, 0.44, 0.62, 0.8]) trace(ctx, Array.from({ length: 15 }, (_, i): Dot => {
      const at = i / 7 - 1;
      return [at * lerp(top, 0.5, t ** 1.35), -h * (1 - t) ** 1.18 - 0.025 * Math.abs(at) ** 4 * t ** 5];
    }));
    ctx.stroke();
  }
  // Round end tiles along the eaves, then the ridge with its end ornaments.
  const eave = (at: number): Dot => [at * 0.5, -0.025 * at ** 4];
  line(ctx, dark, 0.03, Array.from({ length: 13 }, (_, i) => eave(i / 6 - 1)));
  for (let i = -columns; i <= columns; i++) {
    const [x, y] = eave(i / columns);
    disc(ctx, x, y + 0.004, 0.0165, 0.0165, light);
  }
  line(ctx, dark, 0.05, [[-top - 0.02, -h - 0.005], [top + 0.02, -h - 0.005]], 'butt');
  line(ctx, light, 0.009, [[-top, -h - 0.012], [top, -h - 0.012]], 'butt');
  line(ctx, tile, 0.026, [[-top - 0.012, -h - 0.037], [top + 0.012, -h - 0.037]]);
  for (const s of [-1, 1]) {
    fillShape(ctx, dark, [[s * (top - 0.02), -h + 0.03], [s * (top + 0.045), -h + 0.02], [s * (top + 0.07), -h - 0.07], [s * (top + 0.02), -h - 0.05], [s * (top - 0.02), -h - 0.045]]);
  }
}

function drawTree(ctx: Ctx, color: string, paint: Paint, kind: number, fine: boolean) {
  const { ink, pale, timber } = paint;
  const shade = lerpColor(color, ink, 0.2);
  line(ctx, timber, 0.07, [[0, 0], [0.015, -0.4]]);
  line(ctx, timber, 0.04, [[0.01, -0.22], [0.16, -0.46]]);
  const crown = kind < 0.6
    ? [[-0.24, -0.46, 0.2], [0.25, -0.48, 0.21], [0, -0.62, 0.27], [-0.12, -0.8, 0.17], [0.15, -0.78, 0.18]]
    : [[0, -0.42, 0.2], [0.01, -0.62, 0.175], [0, -0.8, 0.13], [0, -0.94, 0.08]];
  for (const [x, y, r] of crown) disc(ctx, x, y + 0.02, r, r * 0.92, shade);
  for (const [x, y, r] of crown) disc(ctx, x - 0.015, y - 0.015, r * 0.88, r * 0.8, color);
  if (!fine) return;
  const spark = lerpColor(color, pale, 0.45);
  for (const [i, [x, y, r]] of crown.entries()) for (const [dx, dy] of [[-0.4, -0.35], [0.1, -0.5], [0.35, 0.05], [-0.15, 0.2]]) disc(ctx, x + dx * r, y + dy * r, 0.02, 0.02, i % 2 ? spark : pale);
}

// scheme-mode: semantic — bg tints for the sky, the nearest greens, blues and reds for hills, water and cloth
export const carpStreamerSky: PatternGenerator = {
  name: 'carp-streamer-sky',
  displayName: 'Carp Streamer Sky',
  description:
    'Families of carp-shaped cloth streamers swim in the spring wind on tall poles with spinning wheels, above tiled roofs, a river and soft hills. Koinobori, children\'s day, Japanese festival, May.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const streamerSize = getParam(options, paramDefs, 'streamerSize');
    const wind = getParam(options, paramDefs, 'wind');
    const families = getParam(options, paramDefs, 'families');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const place = forkPlaces(rand);
    const oversample = getOversampleScale(options);

    // ── Colours
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.35);
    const pool = visible.length > 0 ? visible : fgColors;
    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const blue = nearestHue(pool, 210);
    const sky = night ? lerpColor(bg, blue, 0.13) : atLightness(blue, 82, 52);
    const strong = pool.filter((color) => contrastRatio(color, sky) >= (night ? 2.6 : 1.9));
    const cloth = strong.length > 0 ? strong : pool;
    const chief = cloth.reduce((best, color) => (contrastRatio(color, sky) > contrastRatio(best, sky) ? color : best));
    const mother = nearestHue(withoutColor(cloth, chief), 8);
    const gold = nearestHue(pool, 44);
    const paint: Paint = {
      bg,
      ink,
      pale,
      sky,
      night,
      gold,
      leaf: nearestHue(pool, 130),
      blossom: nearestHue(pool, 345),
      water: night ? lerpColor(bg, blue, 0.4) : atLightness(blue, 58, 44),
      roofs: [lerpColor(blue, ink, 0.25), lerpColor(ink, blue, 0.35), lerpColor(nearestHue(pool, 15), ink, 0.22)],
      cloth,
      timber: lerpColor(nearestHue(pool, 25), ink, 0.5),
    };
    const hillTint = nearestHue(pool, 120);

    const { width, height } = enterVisibleFrame(ctx, options);
    const [marginX, marginY] = [((oversample - 1) * width) / 2, ((oversample - 1) * height) / 2];
    const [left, right, floor] = [-marginX, width + marginX, height + marginY];
    const unit = Math.min(width, height) / granularity;
    const heading = whole() < 0.5 ? 1 : -1;
    const calm = clamp01((1 - wind) / 0.75);
    const droop = lerp(-0.05, 0.86, calm ** 1.2);
    const sway = lerp(0.46, 0.2, calm);

    // ── Sky
    const horizon = Math.min(height * (0.17 + 0.4 / granularity), 1.3 * unit + height * 0.05);
    const air = ctx.createLinearGradient(0, 0, 0, horizon * 1.1);
    air.addColorStop(0, night ? lerpColor(bg, blue, 0.08) : atLightness(blue, 72, 50));
    air.addColorStop(1, night ? lerpColor(bg, blue, 0.3) : lerpColor(sky, pale, 0.75));
    ctx.fillStyle = air;
    ctx.fillRect(left, -marginY, right - left, floor + marginY);
    const sunX = width * (0.2 + whole() * 0.6);
    const sunY = horizon * (0.26 + whole() * 0.2);
    const sunR = unit * (0.13 + whole() * 0.04);
    const shine = gold === blue ? lerpColor(sky, pale, night ? 0.7 : 0.9) : lerpColor(sky, gold, night ? 0.9 : 0.75);
    disc(ctx, sunX, sunY, sunR * 1.75, sunR * 1.75, withAlpha(shine, 0.14));
    disc(ctx, sunX, sunY, sunR * 1.35, sunR * 1.35, withAlpha(shine, 0.2));
    disc(ctx, sunX, sunY, sunR, sunR, shine);
    // Streaked clouds with round ends, longer in a strong wind.
    const cloud = night ? lerpColor(sky, pale, 0.2) : lerpColor(sky, pale, 0.85);
    const cloudPitch = unit * 0.85;
    for (let i = Math.floor(left / cloudPitch) - 1; i * cloudPitch < right + cloudPitch; i++) {
      const own = place(1, i);
      const [dx, dy, long, step] = rolls(own, 4);
      const [x, y] = [(i + dx) * cloudPitch, horizon * (0.08 + dy * 0.62)];
      const bar = unit * 0.034;
      ctx.fillStyle = cloud;
      for (const [k, part] of [1, 0.66, 0.42].entries()) {
        const w = unit * (0.3 + long * 0.3) * part * (0.7 + wind * 0.5);
        ctx.beginPath();
        ctx.roundRect(x + (step - 0.5) * k * unit * 0.24 - w / 2, y + (k - 1) * bar * 0.96, w, bar, bar / 2);
        ctx.fill();
      }
    }

    // ── Far hills
    const hillLine = (seed: number, base: number, high: number, wave: number) => {
      const own = place(2, seed);
      const [a, b] = [own() * TAU, own() * TAU];
      return (x: number) => base - high * (0.5 + 0.34 * Math.sin((x / unit) * wave + a) + 0.16 * Math.sin((x / unit) * wave * 2.3 + b));
    };
    const fillHill = (crest: (x: number) => number, color: string) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(left, floor);
      const slice = Math.max(3, unit * 0.025);
      for (let x = left; x < right + slice; x += slice) ctx.lineTo(x, crest(x));
      ctx.lineTo(right, floor);
      ctx.fill();
    };
    fillHill(hillLine(0, horizon * 1.02, unit * 0.28, 2.1), lerpColor(sky, blue, night ? 0.26 : 0.34));
    fillHill(hillLine(1, horizon * 1.04, unit * 0.17, 3.4), lerpColor(sky, lerpColor(blue, hillTint, 0.6), night ? 0.34 : 0.42));

    // ── Rows of land, planned from the front, painted from the back
    interface Row {
      index: number;
      y: number;
      near: number;
      scale: number;
      river: boolean;
    }
    const front = height * 0.985;
    const crowded = clamp01((granularity - 1.2) / 1.3);
    const rows: Row[] = [];
    for (let y = front, index = 0; y > horizon && index < 60; index++) {
      const near = clamp01((y - horizon) / Math.max(1, front - horizon));
      const scale = unit * lerp(lerp(0.4, 0.68, crowded), 1, near);
      rows.push({ index, y, near, scale, river: index % 3 === 1 });
      y -= scale * (index % 3 === 0 ? 0.22 : index % 3 === 1 ? 0.25 : 0.4) * (1 + crowded * 0.75);
    }
    rows.reverse();

    const drawFamily = (x: number, base: number, scale: number, own: Rand, room: number) => {
      const [tallRoll, count, spin, phase, mix, sizeRoll] = rolls(own, 6);
      const tall = scale * (0.8 + tallRoll * 0.12);
      const top = base - tall;
      const pole = Math.max(1.6, scale * 0.0125);
      const dark = lerpColor(ink, sky, night ? 0.5 : 0);
      const poleColor = contrastingColor(sky, [lerpColor(gold, ink, 0.35), pale, ink], 1.7);
      line(ctx, poleColor, pole, [[x, base], [x, top]], 'butt');
      line(ctx, withAlpha(dark, 0.45), pole * 0.34, [[x + pole * 0.3, base], [x + pole * 0.3, top]], 'butt');
      const members = 3 + Math.floor(count * 2.4);
      const longest = streamerSize * scale * (0.52 + sizeRoll * 0.08);
      const father = mix < 0.55 ? chief : cloth[Math.floor(sizeRoll * cloth.length)];
      const lengths = Array.from({ length: members }, (_, i) => longest * 0.79 ** i);
      let y = top + scale * 0.085;
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(heading, 1);
      const flagLength = longest * 0.62;
      line(ctx, dark, Math.max(0.7, flagLength * 0.008), [[0, 0], [flagLength * 0.11, -flagLength * 0.07]]);
      line(ctx, dark, Math.max(0.7, flagLength * 0.008), [[0, 0], [flagLength * 0.11, flagLength * 0.09]]);
      ctx.translate(flagLength * 0.11, 0);
      ctx.scale(flagLength, flagLength);
      const bright = [mother, gold, ...cloth, pale];
      drawPennant(ctx, droop, sway, phase, Array.from({ length: 5 }, (_, i) => bright[(i + Math.floor(mix * bright.length)) % bright.length]), gold, dark);
      ctx.restore();
      y += longest * (0.3 + droop * 0.02);

      const rest = withoutColor(withoutColor(cloth, chief), mother);
      for (const [i, length] of lengths.entries()) {
        const [styleRoll, wave, lift, colorRoll] = rolls(own, 4);
        const half = length * 0.15;
        if (i > 0) y += half * 1.15;
        if (y + half > base - scale * room) break;
        const body = i === 0 ? father : i === 1 && father !== mother ? mother : rest[(i + Math.floor(mix * rest.length) + Math.floor(colorRoll * 2)) % rest.length];
        const trim = contrastingColor(body, [pale, bg, ink], 1.7);
        const deep = contrastRatio(body, ink) >= 1.5 ? lerpColor(body, ink, 0.7) : lerpColor(body, pale, 0.24);
        const accents = [gold, ...withoutColor(cloth, body)];
        const look: Carp = {
          body,
          trim,
          deep,
          fin: contrastingColor(body, i === 0 ? [mother, gold, trim] : [accents[Math.floor(colorRoll * accents.length)], trim], 1.3),
          ring: contrastingColor(deep, [gold, trim], 1.6),
          eye: pale,
          pupil: contrastingColor(pale, [ink, body], 3),
          style: Math.floor(styleRoll * 3),
        };
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(heading * length, length);
        const hang = droop + (lift - 0.5) * 0.14;
        const start = Math.sin(hang * 0.7) * 0.05;
        const cord = Math.max(0.006, 0.8 / length);
        line(ctx, dark, cord, [[0, -0.02], [0.115, start - 0.1]]);
        line(ctx, dark, cord, [[0, -0.02], [0.115, start + 0.1]]);
        ctx.translate(0.12, start);
        drawCarp(ctx, windCloth(hang, sway * (1 + i * 0.1), phase + wave * 0.35 + i * 0.13), look, length);
        ctx.restore();
        y += half * 1.15 + longest * 0.035;
      }
      ctx.save();
      ctx.translate(x, top);
      drawWheel(ctx, scale * 0.052, spin * TAU, mother, contrastingColor(sky, [pale, gold], 1.4), gold, dark);
      ctx.restore();
    };

    for (const row of rows) {
      const { index, y: base, near, scale, river } = row;
      const own = place(3, index);
      const crest = hillLine(10 + index, base, scale * (river ? 0.03 : 0.075), river ? 1.4 : 1.9);
      const tone = lerp(night ? 0.3 : 0, night ? 0.5 : 1, near);
      const grass = night ? lerpColor(bg, hillTint, tone) : atLightness(hillTint, lerp(76, 58, tone), 33);
      const ground = lerpColor(grass, index % 2 ? gold : hillTint, 0.14);
      if (river) {
        // Bank, water, light on the waves.
        fillHill((x) => crest(x) - scale * 0.012, lerpColor(ground, ink, 0.3));
        fillHill(crest, paint.water);
        const pitch = scale * 0.16;
        const [light, shade] = [lerpColor(paint.water, pale, 0.6), lerpColor(paint.water, ink, 0.22)];
        for (let i = Math.floor(left / pitch) - 1; i * pitch < right + pitch; i++) {
          const wave = place(4, index, i);
          const [dx, long, deep] = rolls(wave, 3);
          for (let k = 0; k < 3; k++) {
            const [x, w] = [(i + ((dx + k * 0.37) % 1)) * pitch, scale * (0.035 + long * 0.05)];
            const y = crest(x) + scale * (0.035 + k * 0.05 + deep * 0.02);
            ctx.strokeStyle = (i + k) % 3 === 0 ? shade : light;
            ctx.lineWidth = Math.max(1, scale * 0.007);
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(x - w, y);
            ctx.quadraticCurveTo(x - w * 0.5, y - w * 0.32, x, y);
            ctx.quadraticCurveTo(x + w * 0.5, y + w * 0.32, x + w, y);
            ctx.stroke();
          }
        }
        // One red bridge now and then.
        const span = scale * 1.9;
        for (let i = Math.floor(left / span) - 1; i * span < right + span; i++) {
          const [there, dx] = rolls(place(5, index, i), 2);
          if (there > 0.55) continue;
          const [x, w, h] = [(i + 0.2 + dx * 0.6) * span, scale * 0.2, scale * 0.085];
          const y = crest(x) + scale * 0.075;
          const wood = lerpColor(nearestHue(cloth, 8), ink, 0.08);
          const arch = (lift: number): Dot[] => Array.from({ length: 13 }, (_, k) => [x + (k / 6 - 1) * w, y - lift - h * Math.cos(((k / 6 - 1) * Math.PI) / 2)]);
          for (const k of [2, 4, 8, 10]) line(ctx, lerpColor(wood, ink, 0.4), scale * 0.012, [arch(0)[k], [arch(0)[k][0], y + scale * 0.02]], 'butt');
          line(ctx, wood, scale * 0.022, arch(0), 'butt');
          for (let k = 0; k < 13; k += 2) line(ctx, wood, scale * 0.009, [arch(0)[k], arch(scale * 0.05)[k]], 'butt');
          line(ctx, wood, scale * 0.011, arch(scale * 0.05));
        }
        continue;
      }
      fillHill(crest, ground);
      // Soft furrows of tea bushes.
      ctx.strokeStyle = withAlpha(lerpColor(ground, ink, 0.5), 0.28);
      ctx.lineWidth = Math.max(1, scale * 0.012);
      for (const k of [0.07, 0.15, 0.25]) {
        ctx.beginPath();
        for (let x = left; x < right + scale * 0.06; x += scale * 0.06) ctx.lineTo(x, crest(x) + scale * k);
        ctx.stroke();
      }

      // Poles stand between the houses. More families stand closer together.
      const pitch = scale * (lerp(1.6, 0.7, clamp01((families - 0.3) / 0.7)) + crowded * 0.12) * (0.72 + streamerSize * 0.28);
      const slide = own();
      const homes: { x: number; own: Rand }[] = [];
      const first = Math.floor((left - scale) / pitch) - 1;
      for (let i = first; i * pitch < right + scale; i++) {
        const spot = place(6, index, i);
        homes.push({ x: (i + slide + (spot() - 0.5) * 0.22) * pitch, own: spot });
      }
      const pitchTree = scale * 0.2;
      for (let i = Math.floor(left / pitchTree) - 1; i * pitchTree < right + pitchTree; i++) {
        const [there, dx, size, kind, tone2] = rolls(place(7, index, i), 5);
        if (there > 0.62) continue;
        const x = (i + dx) * pitchTree;
        const r = scale * (0.15 + size * 0.09);
        const leaf = tone2 < 0.42 ? paint.blossom : tone2 < 0.8 ? paint.leaf : gold;
        ctx.save();
        ctx.translate(x, crest(x) + scale * 0.02);
        ctx.scale(r, r);
        drawTree(ctx, lerpColor(ground, contrastingColor(ground, [leaf, paint.blossom, ink], 1.15), night ? 0.62 : 0.78), paint, kind, r > 60);
        ctx.restore();
      }
      const shown = homes.filter(({ x }) => x > left - scale * 0.9 && x < right + scale * 0.9);
      for (const home of shown) drawFamily(home.x, crest(home.x) + scale * 0.03, scale, home.own, index === 0 ? 0.24 : 0.12);
      for (const home of shown) {
        const [dx, size, roll, tile, second] = rolls(home.own, 5);
        for (const k of [0, 1]) {
          if (k === 1 && second > 0.6) continue;
          const w = scale * (index === 0 ? 0.42 : 0.32) * (0.8 + size * 0.4) * (k ? 0.72 : 1);
          const x = home.x + (dx - 0.5) * scale * 0.2 + (k ? (second < 0.3 ? 1 : -1) * scale * 0.33 : 0);
          ctx.save();
          ctx.translate(x, crest(x) - w * (index === 0 ? 0.13 : 0.2));
          ctx.beginPath();
          ctx.rect(-w, -w, w * 2, w * (index === 0 ? 3 : 1.24));
          ctx.clip();
          ctx.scale(w, w);
          drawRoof(ctx, paint.roofs[(Math.floor(tile * 3) + k) % 3], paint, w, roll);
          ctx.restore();
        }
      }
    }

    // ── Swallows
    const flock = unit * 0.62;
    for (let i = Math.floor(left / flock) - 1; i * flock < right + flock; i++) {
      const [there, dx, dy, tilt, size] = rolls(place(8, i), 5);
      if (there > 0.55) continue;
      const s = unit * (0.028 + size * 0.018);
      ctx.save();
      ctx.translate((i + dx) * flock, horizon * (0.06 + dy * 0.9));
      ctx.scale(heading * s, s);
      ctx.rotate((tilt - 0.5) * 1.1);
      ctx.fillStyle = contrastingColor(sky, [ink, pale], 3);
      ctx.beginPath();
      ctx.moveTo(0.9, -0.02);
      ctx.quadraticCurveTo(0.45, -0.24, 0.14, -0.16);
      ctx.quadraticCurveTo(-0.2, -0.95, -0.95, -1.1);
      ctx.quadraticCurveTo(-0.42, -0.6, -0.3, -0.06);
      ctx.lineTo(-1.35, -0.2);
      ctx.lineTo(-0.62, 0.06);
      ctx.lineTo(-1.3, 0.32);
      ctx.quadraticCurveTo(-0.5, 0.26, -0.18, 0.14);
      ctx.quadraticCurveTo(0, 0.75, -0.42, 1.12);
      ctx.quadraticCurveTo(0.42, 0.78, 0.36, 0.14);
      ctx.quadraticCurveTo(0.6, 0.12, 0.9, -0.02);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  },
};
