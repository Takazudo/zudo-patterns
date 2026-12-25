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
  blobPoints,
  contrastingColor,
  enterVisibleFrame,
  forkPlaces,
  hasWarmth,
  nearestHue,
  traceClosedPath,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'volcanoSize', label: 'Volcano Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'activity', label: 'Activity', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'layers', label: 'Rock Layers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.75 },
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

interface Volcano {
  x: number;
  /** Height, half width and half crater */
  h: number;
  w: number;
  crater: number;
  own: number[];
  /** Magma chamber */
  chamber: { x: number; y: number; rx: number; ry: number };
  awake: boolean;
  /** Which side of the mountain is cut away: 1 right, -1 left */
  cut: number;
}

/** Slope of a volcano: 1 at the crater's edge, 0 at the foot, hollow in between. */
const slope = (t: number) => { const rest = 1 - clamp01(t); return rest ** 1.75 * 0.86 + rest * 0.14; };

/** A line that gets thinner towards its end. */
function taper(ctx: Ctx, color: string, points: readonly Dot[], from: number, to: number) {
  const sides = points.map(([x, y], i) => {
    const [ax, ay] = points[Math.max(0, i - 1)];
    const [bx, by] = points[Math.min(points.length - 1, i + 1)];
    const long = Math.hypot(bx - ax, by - ay) || 1;
    const r = mix(from, to, i / (points.length - 1)) / 2;
    return [x, y, (-(by - ay) / long) * r, ((bx - ax) / long) * r];
  });
  shape(ctx, color, () => {
    for (const [x, y, nx, ny] of sides) ctx.lineTo(x + nx, y + ny);
    for (const [x, y, nx, ny] of [...sides].reverse()) ctx.lineTo(x - nx, y - ny);
    ctx.closePath();
  });
}

function through(ctx: Ctx, points: readonly Dot[]) {
  ctx.moveTo(...points[0]);
  for (let i = 1; i < points.length - 1; i++) ctx.quadraticCurveTo(...points[i], (points[i][0] + points[i + 1][0]) / 2, (points[i][1] + points[i + 1][1]) / 2);
  ctx.lineTo(...points[points.length - 1]);
}

// ── Finds in the rock, about 2 wide ─────────────────────────────────────────

interface Stone { ink: string; pale: string; bone: string; hollow: string; glass: string; glassLight: string; glassDark: string; }
type Find = (ctx: Ctx, stone: Stone, own: readonly number[]) => void;

function crystal(ctx: Ctx, stone: Stone, x: number, y: number, angle: number, long: number, wide: number) {
  placed(ctx, x, y, 1, () => {
    poly(ctx, stone.glass, [[0, -wide], [long * 0.74, -wide], [long, 0], [long * 0.74, wide], [0, wide]]);
    poly(ctx, stone.glassLight, [[0, -wide], [long * 0.74, -wide], [long, 0], [long * 0.6, -wide * 0.2], [0, -wide * 0.2]]);
    poly(ctx, stone.glassDark, [[0, wide], [long * 0.74, wide], [long, 0], [long * 0.6, wide * 0.4], [0, wide * 0.4]]);
  }, angle);
}

const FINDS: readonly Find[] = [
  // Geode with crystals that point inwards
  (ctx, stone, own) => {
    disc(ctx, stone.bone, 0, 0, 1.12, 0.92, own[0]);
    disc(ctx, stone.glassDark, 0, 0, 1.0, 0.8, own[0]);
    disc(ctx, stone.hollow, 0, 0, 0.88, 0.68, own[0]);
    for (let i = 0; i < 13; i++) { const a = (i / 13) * TAU + own[1]; crystal(ctx, stone, Math.cos(a) * 0.9, Math.sin(a) * 0.72, a + Math.PI + (own[i % 5] - 0.5) * 0.4, 0.34 + own[(i + 2) % 6] * 0.36, 0.11); }
  },
  // Ammonite
  (ctx, stone, own) => {
    disc(ctx, stone.bone, 0, 0, 0.94, 0.86);
    shape(ctx, stone.bone, () => { ctx.moveTo(0.2, -0.84); ctx.quadraticCurveTo(1.2, -1.1, 1.16, -0.1); ctx.lineTo(0.8, 0.1); });
    line(ctx, stone.hollow, 0.09, () => { for (let k = 0; k <= 46; k++) { const a = k * 0.32 + own[0]; const r = 0.09 + k * 0.0168; ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r * 0.93); } });
    line(ctx, stone.hollow, 0.05, () => { for (let k = 20; k < 46; k++) { const a = k * 0.32 + own[0]; const r = 0.09 + k * 0.0168; ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r * 0.93); ctx.lineTo(Math.cos(a + 0.12) * (r - 0.26), Math.sin(a + 0.12) * (r - 0.26) * 0.93); } });
  },
  // Bunch of crystals in a crack
  (ctx, stone, own) => {
    shape(ctx, stone.hollow, () => ctx.ellipse(0, 0.32, 1.1, 0.5, 0, 0, TAU));
    for (const [i, [x, a, l]] of [[-0.6, -2.3, 0.8], [0.6, -0.8, 0.86], [-0.3, -1.95, 1.2], [0.34, -1.2, 1.15], [0, -1.57, 1.5]].entries()) crystal(ctx, stone, x, 0.5, a + (own[i] - 0.5) * 0.2, l, 0.17);
  },
  // Fish
  (ctx, stone) => {
    line(ctx, stone.bone, 0.1, () => { ctx.moveTo(-0.72, 0); ctx.quadraticCurveTo(0, -0.12, 0.6, 0); });
    line(ctx, stone.bone, 0.065, () => { for (let k = 0; k < 7; k++) { const x = -0.5 + k * 0.15; const l = 0.16 + Math.sin((k + 1) * 0.44) * 0.28; ctx.moveTo(x, -0.05); ctx.lineTo(x - 0.12, -l); ctx.moveTo(x, -0.05); ctx.lineTo(x - 0.12, l); } });
    poly(ctx, stone.bone, [[-0.68, 0], [-1.1, -0.42], [-0.98, 0], [-1.1, 0.42]]);
    shape(ctx, stone.bone, () => { ctx.moveTo(0.5, -0.36); ctx.quadraticCurveTo(1.05, -0.24, 1.14, 0.06); ctx.lineTo(0.8, 0.1); ctx.lineTo(1.0, 0.24); ctx.quadraticCurveTo(0.76, 0.38, 0.5, 0.34); });
    disc(ctx, stone.hollow, 0.76, -0.08, 0.09);
  },
  // Fern
  (ctx, stone) => {
    line(ctx, stone.bone, 0.06, () => { ctx.moveTo(-0.9, 0.7); ctx.quadraticCurveTo(0, 0.2, 0.9, -0.66); });
    shape(ctx, stone.bone, () => { for (let k = 0; k < 10; k++) { const t = 0.08 + k * 0.09; const [x, y] = [-0.9 + t * 1.8, 0.7 - t * 0.8 - t * t * 0.56]; const l = 0.5 * Math.sin(Math.PI * mix(0.36, 0.96, t)); for (const s of [-1, 1]) { const a = -0.62 + s * 1.05; ctx.moveTo(x, y); ctx.quadraticCurveTo(x + Math.cos(a) * l * 0.5 - 0.06, y + Math.sin(a) * l * 0.5 - 0.06, x + Math.cos(a) * l, y + Math.sin(a) * l); ctx.quadraticCurveTo(x + Math.cos(a) * l * 0.5 + 0.06, y + Math.sin(a) * l * 0.5 + 0.06, x, y); } } });
  },
  // Trilobite
  (ctx, stone) => {
    shape(ctx, stone.bone, () => { ctx.moveTo(1.0, 0); ctx.bezierCurveTo(0.96, -0.62, 0.4, -0.72, 0.1, -0.6); ctx.quadraticCurveTo(-0.7, -0.44, -1.04, 0); ctx.quadraticCurveTo(-0.7, 0.44, 0.1, 0.6); ctx.bezierCurveTo(0.4, 0.72, 0.96, 0.62, 1.0, 0); });
    line(ctx, stone.hollow, 0.055, () => { for (let k = 0; k < 7; k++) { const x = 0.3 - k * 0.18; const h = 0.56 - k * 0.07; ctx.moveTo(x, -h); ctx.quadraticCurveTo(x - 0.1, 0, x, h); } ctx.moveTo(0.34, -0.16); ctx.lineTo(-0.9, -0.04); ctx.moveTo(0.34, 0.16); ctx.lineTo(-0.9, 0.04); });
    for (const s of [-1, 1]) disc(ctx, stone.hollow, 0.62, s * 0.3, 0.1);
  },
];

// scheme-mode: semantic — the warmest colours are magma, a blue is sea and sky, the rock is mixed from the dark and the other colours
export const volcanoLavaCutaways: PatternGenerator = {
  name: 'volcano-lava-cutaways',
  displayName: 'Volcano Lava Cutaways',
  description:
    'Volcanoes cut open like a school poster: glowing magma chambers, pipes and cracks, bent rock layers with crystals and fossils, lava streams, drifting ash clouds with lightning and a village by the sea. Geology, eruption, island.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const volcanoSize = getParam(options, paramDefs, 'volcanoSize');
    const activity = getParam(options, paramDefs, 'activity');
    const layers = getParam(options, paramDefs, 'layers');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { width, height } = enterVisibleFrame(ctx, options);
    const unit = Math.min(width, height) / granularity ** 0.72;
    const px = 1 / unit;
    const place = forkPlaces(rand);
    const scene = rolls(place(90), 10);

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
    const green = nearestHue(colors, 130);
    const clear = (color: string, lightness: number, strength = 46) => {
      const { h, s } = rgbToHsl(...hexToRgb(color));
      return rgbToHex(...hslToRgb(h, s < 8 ? s : mix(s, strength, 0.7), lightness));
    };
    const rock = warmth ? lerpColor(nearestHue(colors, 20), ink, 0.72) : lerpColor(ink, pale, 0.2);
    const lava = plain ? lerpColor(ink, pale, 0.7) : warmth ? nearestHue(colors, 8) : contrastingColor(rock, [colors[0], pale], 2.4);
    const amber = warmth ? lerpColor(nearestHue(colors, 44), pale, 0.1) : lerpColor(lava, pale, 0.5);
    const hot = lerpColor(amber, pale, 0.62);
    const crust = lerpColor(lava, ink, 0.5);
    const sky = night ? lerpColor(ink, blue, 0.2) : plain ? lerpColor(pale, ink, 0.12) : clear(blue, 82);
    const skyLow = night ? lerpColor(ink, warmth ? lerpColor(blue, lava, 0.35) : blue, 0.42) : lerpColor(pale, warmth ? amber : sky, 0.28);
    const sea = plain ? lerpColor(pale, ink, night ? 0.62 : 0.5) : clear(blue, night ? 34 : 48, 52);
    const deepSea = lerpColor(sea, ink, 0.42);
    const grass = plain ? lerpColor(pale, ink, 0.45) : lerpColor(green, ink, night ? 0.35 : 0.08);
    const flank = lerpColor(rock, warmth ? nearestHue(colors, 20) : pale, 0.34);
    const ash = night ? lerpColor(ink, pale, 0.42) : lerpColor(pale, ink, 0.5);
    const brights = colors.filter((color) => contrastRatio(color, sky) > 1.25);
    const tone = (index: number) => (brights.length > 0 ? brights : [ink])[modulo(Math.floor(index), Math.max(1, brights.length))];
    const strata = [0, 1, 2, 3, 4].map((k) => lerpColor(lerpColor(rock, plain ? pale : colors[modulo(k * 2 + Math.floor(scene[0] * 5), colors.length)], [0.12, 0.34, 0.2, 0.42, 0.27][k]), ink, [0.1, 0, 0.22, 0.05, 0.14][k]));
    const gem = colors.filter((color) => contrastRatio(color, rock) > 1.7);

    // ── The land, in units with the sea level at y = 0 ──
    const horizon = Math.min(height * 0.56, unit * 0.95);
    ctx.translate(width / 2, horizon);
    ctx.scale(unit, unit);
    const half = width / 2 / unit;
    const [top, bottom] = [-horizon / unit, (height - horizon) / unit];
    const wind = scene[1] < 0.5 ? -1 : 1;
    const PITCH = 0.83;
    const offset = (scene[2] - 0.5) * PITCH;
    const [first, last] = [Math.floor((-half - offset) / PITCH) - 1, Math.ceil((half - offset) / PITCH) + 1];
    const parity = Math.floor(scene[3] * 2);
    const volcanoes: Volcano[] = [];
    for (let i = first; i <= last; i++) {
      const own = rolls(place(1, i), 16);
      const big = modulo(i + parity, 2) === 0;
      const h = (big ? mix(0.3, 0.36, own[0]) : mix(0.17, 0.23, own[0])) * volcanoSize;
      const w = (big ? mix(0.27, 0.31, own[1]) : mix(0.17, 0.2, own[1])) * mix(1, volcanoSize, 0.7);
      const x = i * PITCH + offset + (own[2] - 0.5) * 0.08;
      const crater = big ? 0.044 : 0.03;
      volcanoes.push({
        x, h, w, crater, own, awake: own[3] < 0.35 + activity * 0.6, cut: own[4] < 0.5 ? 1 : -1,
        chamber: { x: x + (own[5] - 0.5) * 0.08, y: (big ? 0.27 : 0.22) + own[6] * 0.03, rx: big ? mix(0.15, 0.19, own[7]) : mix(0.1, 0.13, own[7]), ry: big ? 0.068 : 0.05 },
      });
    }
    /** The few volcanoes that matter at a place. */
    const around = (x: number) => { const at = Math.round((x - offset) / PITCH) - first; return volcanoes.slice(Math.max(0, at - 2), at + 3); };
    /** The surface: mountains, shores and the ground of the sea between them. */
    const surface = (x: number) => {
      let up = 0;
      for (const v of around(x)) { const d = Math.abs(x - v.x); if (d < v.w) up = Math.max(up, v.h * slope((d - v.crater) / (v.w - v.crater))); }
      if (up > 0) return -up - 0.012;
      const i = volcanoes.findIndex((v) => v.x > x);
      if (i <= 0) return -0.012;
      const [a, b] = [volcanoes[i - 1], volcanoes[i]];
      const [from, to] = [a.x + a.w, b.x - b.w];
      const t = (x - from) / (to - from);
      // The village has its flat ground on one side, the other side is water
      const u = b.own[8] < 0.5 ? t : 1 - t;
      if (u < 0.42) return -0.012;
      const v = (u - 0.42) / 0.58;
      return v < 0.24 ? -0.012 + (v / 0.24) * 0.075 : v > 0.86 ? 0.063 - ((v - 0.86) / 0.14) * 0.075 : 0.063 + Math.sin(((v - 0.24) / 0.62) * Math.PI) * 0.03;
    };
    const STEP = 0.0125;
    const xs: number[] = [];
    for (let k = Math.floor(-half / STEP) - 2; k * STEP < half + STEP * 2; k++) xs.push(k * STEP);
    for (const v of volcanoes) xs.push(v.x - v.crater, v.x + v.crater);
    xs.sort((p, q) => p - q);

    // ── Sky ──
    ctx.fillStyle = sky;
    ctx.fillRect(-half - 1, top - 1, half * 2 + 2, -top + bottom + 2);
    for (let k = 0; k < 4; k++) {
      const y = mix(top * 0.72, 0, k / 4);
      shape(ctx, lerpColor(sky, skyLow, (k + 1) / 4), () => { ctx.moveTo(-half - 1, 0.1); for (let x = -half - 0.2; x <= half + 0.2; x += 0.1) ctx.lineTo(x, y + Math.sin(x * 3.1 + k * 2 + scene[4] * 9) * 0.014 + Math.sin(x * 7.3 + k) * 0.006); ctx.lineTo(half + 1, 0.1); });
    }
    const [sunX, sunY] = [mix(-0.7, 0.7, scene[5]) * half, top * 0.62];
    for (const [r, a] of [[0.12, 0.14], [0.09, 0.2], [0.06, 1]]) disc(ctx, withAlpha(night ? pale : amber, a), sunX, sunY, r);
    if (night) for (let k = 0; k < Math.min(400, 60 * half); k++) { const [a, b, c] = rolls(place(3, k), 3); disc(ctx, withAlpha(pale, 0.75), (a * 2 - 1) * half, mix(top, -0.12, b), Math.max(0.0012 + c * 0.0022, px * 0.6)); }

    // Mountains far out at sea
    for (const [row, [far, size, gap]] of ([[0.76, 0.5, 0.5], [0.58, 0.72, 0.72]] as const).entries()) {
      const color = lerpColor(lerpColor(flank, blue, 0.3), skyLow, far);
      for (let k = Math.floor(-half / gap) - 1; k * gap < half + gap; k++) {
        const own = rolls(place(4, row, k), 6);
        const [x, h, w] = [(k + own[0] * 0.7) * gap, (0.12 + own[1] * 0.1) * size * 1.5, (0.16 + own[2] * 0.08) * size * 1.4];
        if (own[3] < 0.6) for (let p = 0; p < 9; p++) { const t = p / 8; disc(ctx, lerpColor(ash, skyLow, far + 0.12), x + wind * t ** 1.5 * 0.22 * size, -h - (1 - (1 - t) ** 1.6) * 0.13 * size, (0.012 + t * 0.032) * size, (0.012 + t * 0.026) * size); }
        shape(ctx, color, () => { ctx.moveTo(x - w, 0); for (let p = -10; p <= 10; p++) { const d = Math.abs(p / 10); ctx.lineTo(x + (p / 10) * w, -h * slope((d - 0.12) / 0.88)); } ctx.lineTo(x + w, 0); });
        if (own[3] < 0.6) disc(ctx, lerpColor(lava, skyLow, far * 0.7), x, -h, w * 0.1, w * 0.03);
      }
    }
    // The sea behind the islands
    box(ctx, lerpColor(sea, skyLow, 0.36), -half - 1, -0.034, half * 2 + 2, 0.2);
    line(ctx, withAlpha(pale, 0.5), Math.max(0.0022, px * 0.8), () => { for (let k = 0; k < 26 * half; k++) { const [a, b, c] = rolls(place(5, k), 3); const x = (a * 2 - 1) * half; ctx.moveTo(x, -0.03 + b * 0.028); ctx.lineTo(x + 0.012 + c * 0.03, -0.03 + b * 0.028); } });

    // ── Ash clouds: they climb in curls and the wind carries them away ──
    const cloudOf = (v: Volcano) => {
      const reach = mix(0.2, 0.46, activity) * mix(0.75, 1.2, v.own[9]) * (v.h > 0.26 ? 1 : 0.62);
      const up = Math.min(-top - v.h - 0.05, reach * 0.62);
      return (t: number): Dot => [v.x + wind * reach * 1.35 * t ** 1.7, -v.h - up * (1 - (1 - t) ** 1.9)];
    };
    for (const v of volcanoes) {
      if (!v.awake) {
        // A sleeping one only breathes a little steam
        line(ctx, withAlpha(night ? ash : pale, 0.75), 0.011, () => { for (const [k, dx] of [-0.014, 0.012].entries()) { ctx.moveTo(v.x + dx, -v.h - 0.006); ctx.bezierCurveTo(v.x + dx - 0.02, -v.h - 0.03, v.x + dx + wind * 0.03, -v.h - 0.045, v.x + dx + wind * (0.02 + k * 0.012), -v.h - 0.085); } });
        continue;
      }
      const at = cloudOf(v);
      const big = v.h > 0.26 ? 1 : 0.62;
      const count = 26;
      const puffs = Array.from({ length: count }, (_, k) => {
        const own = rolls(place(6, Math.round(v.own[0] * 1e6), k), 4);
        const t = k / (count - 1);
        const [x, y] = at(t);
        const r = (0.017 + t ** 0.75 * 0.066) * big * mix(0.55, 1.32, own[0]) * (t > 0.8 ? mix(1, 0.42, (t - 0.8) / 0.2) : 1);
        const loose = (0.01 + t * 0.075) * big;
        return { x: x + (own[1] - 0.5) * loose, y: y + (own[2] - 0.5) * loose * 1.5, r, t, turn: own[3] * TAU };
      });
      const dark = night ? lerpColor(ash, ink, 0.45) : lerpColor(ash, ink, 0.3);
      for (const [color, dx, dy, k] of [[dark, 0, 0.006, 1.06], [ash, 0, -0.004, 0.94]] as const) shape(ctx, color, () => puffs.forEach(({ x, y, r }) => { ctx.moveTo(x + dx + r * k, y + dy); ctx.ellipse(x + dx, y + dy, r * k * 1.06, r * k * 0.94, 0, 0, TAU); }));
      // Lit from below by the crater, bright on the far end
      const lit = lerpColor(ash, night ? pale : '#ffffff', night ? 0.16 : 0.36);
      puffs.forEach(({ x, y, r, t }) => disc(ctx, t < 0.3 ? lerpColor(lava, ash, 0.25 + t * 2.3) : lit, x - r * 0.12, y - r * (t < 0.3 ? -0.2 : 0.24), r * 0.7, r * 0.56));
      // Curls
      line(ctx, dark, Math.max(0.0045 * big, px * 0.9), () => puffs.forEach(({ x, y, r, t, turn }, k) => {
        if (r < 0.026 * big || k % 3 === 1) return;
        for (let s = 0; s <= 16; s++) { const a = turn + wind * s * 0.42; const d = r * mix(0.76, 0.12, s / 16); const [px2, py] = [x + Math.cos(a) * d, y + Math.sin(a) * d * 0.9]; if (s === 0) ctx.moveTo(px2, py); else ctx.lineTo(px2, py); }
      }));
      // Lightning
      for (let k = 0; k < Math.round(activity * 2.4 * big); k++) {
        const own = rolls(place(7, Math.round(v.own[0] * 1e6), k), 8);
        const [x, y] = at(0.42 + k * 0.24);
        const bolt: Dot[] = [[x, y]];
        for (let s = 1; s <= 4; s++) bolt.push([x + (own[s] - 0.5) * 0.05 * big + wind * s * 0.006, y + s * 0.026 * big]);
        line(ctx, withAlpha(amber, 0.35), 0.013 * big, () => bolt.forEach((dot) => ctx.lineTo(...dot)));
        taper(ctx, night ? pale : hot, bolt, 0.0085 * big, 0.002);
        taper(ctx, night ? pale : hot, [bolt[2], [bolt[2][0] + (own[6] - 0.5) * 0.07, bolt[2][1] + 0.03 * big]], 0.005 * big, 0.001);
      }
    }

    // ── Rock ──
    const shift = volcanoes.map((_, i) => (place(8, i + first)() - 0.5) * 0.07);
    /** Layers rise towards every pipe and break there. */
    const bend = (x: number) => {
      let i = volcanoes.findIndex((v) => v.x > x);
      if (i < 0) i = volcanoes.length - 1;
      let lift = shift[i];
      for (const v of around(x)) lift -= Math.exp(-Math.abs(x - v.x) / 0.1) * 0.055;
      return lift + Math.sin(x * 5.3 + scene[6] * 9) * 0.012 + Math.sin(x * 11.7 + scene[7] * 9) * 0.005;
    };
    const bends = new Map(xs.map((x) => [x, bend(x)]));
    const bendAt = (x: number) => bends.get(x) ?? bend(x);
    const thick = mix(0.17, 0.066, layers);
    const count = Math.ceil((bottom + 0.2) / thick) + 2;
    const surfaces = new Map(xs.map((x) => [x, surface(x)]));
    const groundAt = (x: number) => surfaces.get(x) ?? surface(x);
    /** The rock without its mountains */
    const crustAt = (x: number) => Math.max(groundAt(x), -0.012);
    const depth = (k: number, x: number) => Math.max(crustAt(x) + 0.012, 0.03 + (k + (modulo(k * 7, 5) - 2) * 0.09) * thick + bendAt(x) * clamp01((k + 0.6) * thick * 3.4 + 0.3));

    const outline = (from: number, to: number, y: (x: number) => number) => { for (const x of xs) if (x >= from && x <= to) ctx.lineTo(x, y(x)); };
    shape(ctx, flank, () => { outline(-Infinity, Infinity, groundAt); ctx.lineTo(half + 1, bottom + 1); ctx.lineTo(-half - 1, bottom + 1); });
    for (let k = -1; k < count; k++) {
      const color = strata[modulo(k, strata.length)];
      shape(ctx, color, () => { outline(-Infinity, Infinity, (x) => (k < 0 ? crustAt(x) : depth(k, x))); ctx.lineTo(half + 1, bottom + 1); ctx.lineTo(-half - 1, bottom + 1); });
      if (k >= 0) line(ctx, lerpColor(color, ink, 0.4), Math.max(0.0034, px * 0.8), () => outline(-Infinity, Infinity, (x) => depth(k, x)), 'butt');
    }
    // Grain of each layer, always along the bend
    for (let k = -1; k < count; k++) {
      const mark = lerpColor(strata[modulo(k, strata.length)], modulo(k, 2) ? pale : ink, modulo(k, 2) ? 0.2 : 0.36);
      const kind = modulo(k * 3 + Math.floor(scene[8] * 5), 5);
      const gap = [0.036, 0.05, 0.03, 0.044, 0.026][kind];
      const at = (x: number, t: number) => mix(k < 0 ? crustAt(x) + 0.008 : depth(k, x), depth(k + 1, x), t);
      const rows = Math.max(1, Math.round(thick / 0.034));
      line(ctx, mark, Math.max(0.004, px * 0.9), () => {
        for (let r = 0; r < rows; r++) for (let n = Math.floor(-half / gap); n * gap < half; n++) {
          const own = rolls(place(9, k, r, n), 2);
          const x = (n + (r % 2) * 0.5 + own[0] * 0.3) * gap;
          const t = (r + 0.5) / rows + (own[1] - 0.5) * 0.12;
          const y = at(x, t);
          if (kind === 0) { ctx.moveTo(x, y); ctx.lineTo(x + 0.014, at(x + 0.014, t)); }
          else if (kind === 1) { ctx.moveTo(x, y); ctx.lineTo(x + 0.034, at(x + 0.034, t)); ctx.moveTo(x + 0.008, y); ctx.lineTo(x + 0.008, y + thick / rows * 0.6); }
          else if (kind === 2) { ctx.moveTo(x, y); ctx.lineTo(x + 0.0001, y); }
          else if (kind === 3) { ctx.moveTo(x, y); ctx.quadraticCurveTo(x + 0.009, y - 0.011, x + 0.018, y); ctx.quadraticCurveTo(x + 0.027, y + 0.011, x + 0.036, y); }
          else { ctx.moveTo(x, y + 0.006); ctx.lineTo(x + 0.008, y - 0.006); }
        }
      });
    }

    // ── Magma: chambers under every volcano, more of them farther down ──
    interface Chamber { x: number; y: number; rx: number; ry: number; seed: number; deep: boolean; }
    const chambers: Chamber[] = volcanoes.map((v, i) => ({ ...v.chamber, seed: i + first, deep: false }));
    const DEEP = 0.4;
    for (let row = 1; row * DEEP + 0.2 < bottom + 0.1; row++) for (let i = first; i <= last; i++) {
      const own = rolls(place(10, row, i), 5);
      if (own[4] < 0.8) chambers.push({ x: (i + 0.5 * (row % 2) + (own[0] - 0.5) * 0.3) * PITCH + offset, y: 0.25 + row * DEEP + (own[1] - 0.5) * 0.08, rx: mix(0.1, 0.17, own[2]), ry: mix(0.045, 0.07, own[3]), seed: 100 * row + i, deep: true });
    }
    const chamberPath = ({ x, y, rx, ry, seed }: Chamber, grow: number, k = 1, dy = 0) => traceClosedPath(ctx, blobPoints(place(11, seed), { x, y: y + dy, rx: (rx + grow) * k, ry: (ry + grow) * k, points: 11, irregularity: 0.13 }));
    const pipe = (v: Volcano): Dot[] => {
      const list: Dot[] = [];
      const [from, to] = [v.chamber.y - v.chamber.ry * 0.6, -v.h + 0.014];
      for (let s = 0; s <= 12; s++) { const t = s / 12; list.push([mix(v.chamber.x, v.x, Math.min(1, t * 1.5)) + Math.sin(t * 7 + v.own[10] * 6) * 0.012 * (1 - t), mix(from, to, t)]); }
      return list;
    };
    const veins = chambers.flatMap((c) => {
      const many = c.deep ? 3 : 4;
      return Array.from({ length: many }, (_, k) => {
        const own = rolls(place(12, c.seed, k), 9);
        const side = k % 2 ? 1 : -1;
        const angle = -Math.PI / 2 + side * mix(0.75, 1.75, (k >> 1) / 1.5 + own[0] * 0.3);
        const points: Dot[] = [[c.x + Math.cos(angle) * c.rx * 0.8, c.y + Math.sin(angle) * c.ry * 0.8]];
        const long = mix(0.1, 0.2, own[1]) * (c.deep ? 0.9 : 1);
        for (let s = 1; s <= 5; s++) { const [x, y] = points[s - 1]; const a = angle + (own[1 + s] - 0.5) * 1.3 - side * s * 0.09; points.push([x + Math.cos(a) * long * 0.24, y + Math.sin(a) * long * 0.24]); }
        return { points, fork: own[7], wide: mix(0.012, 0.02, own[8]) };
      });
    });
    // Every deep chamber feeds the nearest one above it
    const feeders = chambers.filter((c) => c.deep).flatMap((c) => {
      const above = chambers.filter(({ y }) => y < c.y - 0.2).map((other) => ({ other, far: Math.hypot(other.x - c.x, (other.y - c.y) * 1.4) })).sort((p, q) => p.far - q.far)[0];
      if (!above || above.far > 0.85) return [];
      const own = rolls(place(21, c.seed), 6);
      return [Array.from({ length: 9 }, (_, k): Dot => { const t = k / 8; return [mix(c.x, above.other.x, t * t * (3 - 2 * t)) + (own[k % 6] - 0.5) * 0.03 * Math.sin(t * Math.PI), mix(c.y - c.ry * 0.5, above.other.y + above.other.ry * 0.5, t)]; })];
    });
    ctx.save();
    ctx.beginPath();
    outline(-Infinity, Infinity, crustAt);
    ctx.lineTo(half + 1, bottom + 1);
    ctx.lineTo(-half - 1, bottom + 1);
    ctx.clip();
    // The glow gets weaker in steps
    for (const [grow, alpha] of [[0.105, 0.11], [0.066, 0.15], [0.036, 0.2], [0.015, 0.3]]) {
      for (const c of chambers) shape(ctx, withAlpha(lava, alpha), () => chamberPath(c, grow));
      for (const v of volcanoes) line(ctx, withAlpha(lava, alpha * 0.6), 0.02 + grow, () => through(ctx, pipe(v)), 'butt');
      if (grow < 0.05) for (const way of feeders) line(ctx, withAlpha(lava, alpha * 0.7), 0.014 + grow, () => through(ctx, way), 'butt');
    }
    ctx.restore();
    /** How close a place is to the magma; below 1 it touches. */
    const heat = (x: number, y: number, r: number) => {
      let near = 9;
      for (const c of chambers) if (Math.abs(c.x - x) < 0.5) near = Math.min(near, Math.hypot((x - c.x) / (c.rx + r), (y - c.y) / (c.ry + r)));
      for (const v of around(x)) near = Math.min(near, Math.abs(x - v.x) / (0.03 + r));
      for (const way of feeders) if (Math.abs(way[4][0] - x) < 0.6) for (const [wx, wy] of way) near = Math.min(near, Math.hypot(x - wx, y - wy) / (0.016 + r));
      return near;
    };

    // Crystals and fossils in the cool places
    const CELL = 0.165;
    for (let row = 0; row * CELL < bottom + CELL; row++) for (let n = Math.floor(-half / CELL) - 1; n * CELL < half + CELL; n++) {
      const own = rolls(place(13, row, n), 12);
      const size = mix(0.028, 0.044, own[0]);
      const [x, y] = [(n + 0.5 * (row % 2) + (own[1] - 0.5) * 0.3) * CELL, 0.135 + row * CELL + (own[2] - 0.5) * 0.04];
      if (heat(x, y, size + 0.022) < 1) continue;
      const kind = modulo(n * 2 + row * 3 + Math.floor(scene[9] * 6), FINDS.length);
      const glass = gem.length > 0 ? gem[modulo(n + row * 2, gem.length)] : pale;
      const under = strata[modulo(row, strata.length)];
      const stone: Stone = { ink, pale, bone: lerpColor(under, pale, night ? 0.6 : 0.68), hollow: lerpColor(under, ink, 0.55), glass, glassLight: lerpColor(glass, pale, 0.45), glassDark: lerpColor(glass, ink, 0.35) };
      placed(ctx, x, y, size, () => FINDS[kind](ctx, stone, own.slice(4)), (own[3] - 0.5) * (kind === 2 ? 0.5 : 1.8), own[4] < 0.5 ? 1 : -1);
    }

    // Cracks with magma in them
    for (const [color, w] of [[crust, 0.021], [lava, 0.012], [amber, 0.005]] as const) for (const way of feeders) line(ctx, color, w, () => through(ctx, way), 'butt');
    for (const [color, extra] of [[crust, 0.009], [lava, 0]] as const) for (const { points, fork, wide } of veins) {
      taper(ctx, color, points, wide + extra, 0.002 + extra * 0.5);
      if (fork < 0.7) { const [x, y] = points[2]; const [nx, ny] = points[3]; taper(ctx, color, [[x, y], [x + (nx - x) * 0.8 - (ny - y) * 0.8, y + (ny - y) * 0.8 + (nx - x) * 0.8], [x + (nx - x) * 1.6 - (ny - y) * 1.1, y + (ny - y) * 1.6 + (nx - x) * 1.1]], wide * 0.6 + extra, 0.002 + extra * 0.5); }
    }

    // ── Mountains: the outer flank on one side, the cut on the other ──
    for (const v of volcanoes) {
      if (v.x < -half - v.w || v.x > half + v.w) continue;
      const rim = (d: number, k = 1): Dot => [v.x + v.cut * d, Math.min(0.02, -(v.h * slope((Math.abs(d) - v.crater) / (v.w * k - v.crater)) * k + 0.012 * k))];
      const span = Array.from({ length: 25 }, (_, k) => k / 24);
      // Outer flank: gullies and bushes
      const back = lerpColor(flank, ink, 0.2);
      for (let k = 0; k < 5; k++) {
        const own = rolls(place(14, Math.round(v.own[0] * 1e6), k), 3);
        const from = 0.12 + k * 0.17;
        poly(ctx, k % 2 ? back : lerpColor(flank, pale, 0.12), span.map((t): Dot => { const d = -mix(v.crater * 0.5 + from * v.w * 0.2, v.w * (from + 0.12), t); const [x, y] = rim(d); return [x + v.cut * Math.sin(t * 6 + own[0] * 6) * 0.004, y * mix(0.98, 0.72 - own[1] * 0.2, t)]; }).concat(span.map((t): Dot => { const d = -mix(v.crater * 0.5 + from * v.w * 0.2, v.w * (from + 0.12), 1 - t); const [x, y] = rim(d); return [x + v.cut * 0.018 * (1 - t), y * mix(0.98, 0.72 - own[1] * 0.2, 1 - t) * 0.86]; })));
      }
      for (let k = 0; k < 11; k++) { const own = rolls(place(15, Math.round(v.own[0] * 1e6), k), 3); const d = -mix(v.w * 0.5, v.w * 0.98, own[0]); const [x, y] = rim(d); const r = 0.007 + own[2] * 0.008; const by = y * mix(0.25, 0.95, own[1]); disc(ctx, lerpColor(grass, ink, 0.35), x, by, r * 1.2, r); disc(ctx, grass, x - r * 0.2, by - r * 0.3, r * 0.85, r * 0.7); }
      // Cut face: shells of old lava and ash
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(v.x - v.cut * v.crater * 0.8, -v.h - 0.02);
      for (let k = 0; k <= 7; k++) ctx.lineTo(v.x - v.cut * (v.crater * (0.9 + k * 0.16) + (k % 2 ? 0.012 : 0)), mix(-v.h, 0.03, k / 7));
      ctx.lineTo(v.x + v.cut * v.w * 1.1, 0.03);
      ctx.lineTo(v.x + v.cut * v.w * 1.1, -v.h - 0.02);
      ctx.clip();
      const shells = Math.round(mix(4, 9, layers));
      const face = [...span.map((t): Dot => rim(mix(0, v.w, t))), [v.x + v.cut * v.w, 0.04], [v.x - v.cut * v.w * 0.6, 0.04], [v.x - v.cut * v.w * 0.6, -v.h - 0.012]] as Dot[];
      poly(ctx, lerpColor(rock, pale, 0.16), face);
      for (let k = 0; k < shells; k++) {
        const keep = 1 - k / shells;
        const points = span.map((t): Dot => { const [x, y] = rim(mix(0, v.w, t)); return [v.x + (x - v.x) * mix(0.34, 1, keep), mix(0.03, y, keep) + 0.007]; });
        poly(ctx, strata[modulo(k * 2 + 1, strata.length)], [...points, [v.x + v.cut * v.w, 0.04], [v.x - v.cut * v.w, 0.04], [v.x - v.cut * v.w, points[0][1]]]);
        line(ctx, withAlpha(k % 2 ? pale : ink, 0.24), Math.max(0.003, px * 0.8), () => points.forEach(([x, y]) => ctx.lineTo(x, y + 0.012)));
      }
      for (const [grow, alpha] of [[0.1, 0.16], [0.06, 0.2], [0.028, 0.3]]) line(ctx, withAlpha(lava, alpha), 0.02 + grow, () => through(ctx, pipe(v)), 'butt');
      ctx.restore();
      // Edge of the cut
      line(ctx, lerpColor(flank, pale, 0.42), Math.max(0.006, px), () => { ctx.moveTo(v.x - v.cut * v.crater * 0.8, -v.h - 0.008); for (let k = 0; k <= 7; k++) ctx.lineTo(v.x - v.cut * (v.crater * (0.9 + k * 0.16) + (k % 2 ? 0.012 : 0)), mix(-v.h, -0.012, k / 7)); });
    }

    // ── Pipes, chambers and what boils in them ──
    for (const v of volcanoes) {
      const way = pipe(v);
      const w = v.h > 0.26 ? 0.03 : 0.022;
      for (const [color, k] of [[crust, 1.5], [lava, 1], [amber, 0.52]] as const) {
        line(ctx, color, w * k, () => through(ctx, way), 'butt');
        // Wider where it leaves the chamber and where it opens
        const [bx, by] = way[0];
        poly(ctx, color, [[bx - w * k * 1.9, by + 0.01], [bx - w * k * 0.5, by - 0.05], [bx + w * k * 0.5, by - 0.05], [bx + w * k * 1.9, by + 0.01]]);
        poly(ctx, color, [[v.x - v.crater * (0.5 + k * 0.32), -v.h - 0.006], [v.x - w * k * 0.5, -v.h + 0.05], [v.x + w * k * 0.5, -v.h + 0.05], [v.x + v.crater * (0.5 + k * 0.32), -v.h - 0.006]]);
      }
      // Side vent through the cut face
      if (v.own[11] < activity && v.h > 0.2) {
        const [sx, sy] = [v.x + v.cut * v.w * 0.46, -v.h * slope((v.w * 0.46 - v.crater) / (v.w - v.crater)) - 0.012];
        const branch: Dot[] = [[v.x, sy * 0.42], [v.x + v.cut * v.w * 0.2, sy * 0.52], [v.x + v.cut * v.w * 0.36, sy * 0.72], [sx, sy]];
        taper(ctx, crust, branch, 0.02, 0.022);
        taper(ctx, lava, branch, 0.011, 0.013);
        poly(ctx, crust, [[sx - 0.026, sy + 0.01], [sx - 0.012, sy - 0.02], [sx + 0.012, sy - 0.02], [sx + 0.026, sy + 0.01]]);
        disc(ctx, amber, sx, sy - 0.02, 0.012, 0.0045);
      }
    }
    for (const c of chambers) {
      if (Math.abs(c.x) > half + 0.3) continue;
      shape(ctx, crust, () => chamberPath(c, 0.009));
      shape(ctx, lava, () => chamberPath(c, 0));
      shape(ctx, lerpColor(lava, amber, 0.55), () => chamberPath(c, 0, 0.82, c.ry * 0.08));
      shape(ctx, amber, () => chamberPath(c, 0, 0.62, c.ry * 0.16));
      shape(ctx, hot, () => chamberPath(c, 0, 0.36, c.ry * 0.26));
      // Slow streams and gas bubbles
      line(ctx, withAlpha(lava, 0.8), Math.max(0.0045, px), () => { for (const s of [-1, 1]) for (let q = 0; q < 2; q++) { const x = c.x + s * c.rx * (0.4 + q * 0.24); for (let a = 0; a <= 12; a++) { const angle = a * 0.42; const r = c.ry * mix(0.3, 0.05, a / 12); const [dx, dy] = [x + Math.cos(angle) * r * s * 1.4, c.y + c.ry * 0.1 + Math.sin(angle) * r]; if (a === 0) ctx.moveTo(dx, dy); else ctx.lineTo(dx, dy); } } });
      for (let k = 0; k < 9; k++) { const own = rolls(place(16, c.seed, k), 3); const a = own[0] * TAU; const d = Math.sqrt(own[1]) * 0.72; disc(ctx, k % 3 ? hot : crust, c.x + Math.cos(a) * d * c.rx, c.y + Math.sin(a) * d * c.ry, 0.003 + own[2] * 0.006); }
    }

    // ── Sea in the gaps, with its cut front ──
    const wet = (color: string, from: number, to: number) => {
      let open = false;
      shape(ctx, color, () => {
        const run: number[] = [];
        const close = () => { if (run.length > 1) { ctx.moveTo(run[0], from); run.forEach((x) => ctx.lineTo(x, Math.min(to, Math.max(from, groundAt(x))))); ctx.lineTo(run[run.length - 1], from); ctx.closePath(); } run.length = 0; };
        for (const x of xs) { open = groundAt(x) > from; if (open) run.push(x); else close(); }
        close();
      });
    };
    wet(sea, 0, 1);
    wet(deepSea, 0.045, 1);
    line(ctx, lerpColor(sea, pale, 0.7), Math.max(0.006, px), () => { let was = false; for (const x of xs) { const now = groundAt(x) > 0; const y = Math.sin(x * 60) * 0.0025; if (now && was) ctx.lineTo(x, y); else if (now) ctx.moveTo(x, y); was = now; } }, 'butt');

    // ── Life on the shore ──
    for (let i = 1; i < volcanoes.length; i++) {
      const [a, b] = [volcanoes[i - 1], volcanoes[i]];
      const [from, to] = [a.x + a.w, b.x - b.w];
      const wide = to - from;
      const own = rolls(place(17, i + first), 24);
      const left = b.own[8] < 0.5;
      const at = (u: number) => (left ? from + wide * u : to - wide * u);
      line(ctx, grass, 0.012, () => { ctx.moveTo(at(-0.12), -0.012); ctx.lineTo(at(0.44), -0.012); });
      // Houses
      const homes = Math.max(2, Math.round((wide * 0.52) / 0.05));
      for (let k = 0; k < homes; k++) {
        const x = at(-0.1 + (k + 0.5) * (0.5 / homes));
        const [w, h] = [0.034 + own[k] * 0.01, 0.026 + own[(k + 5) % 24] * 0.022];
        const y = -0.015;
        const wall = k % 3 === 1 ? lerpColor(tone(k + own[9] * 9 + 2), pale, 0.6) : pale;
        box(ctx, wall, x - w / 2, y - h, w, h);
        box(ctx, withAlpha(ink, 0.16), x + w * 0.16, y - h, w * 0.34, h);
        poly(ctx, tone(k * 2 + own[9] * 9), [[x - w * 0.64, y - h], [x, y - h - 0.02 - own[(k + 8) % 24] * 0.012], [x + w * 0.64, y - h]]);
        box(ctx, amber, x - w * 0.28, y - h * 0.72, w * 0.22, h * 0.34);
        box(ctx, ink, x + w * 0.02, y - h * 0.56, w * 0.24, h * 0.56, [0.004, 0.004, 0, 0]);
      }
      // Palm at the beach and a lighthouse or a jetty
      const beach = at(0.44);
      line(ctx, lerpColor(rock, pale, 0.3), 0.006, () => { ctx.moveTo(beach, -0.012); ctx.quadraticCurveTo(beach + 0.004, -0.04, beach + (left ? 0.014 : -0.014), -0.066); });
      const [hx, hy] = [beach + (left ? 0.014 : -0.014), -0.066];
      line(ctx, grass, 0.008, () => { for (const [dx, dy] of [[-0.034, 0.008], [-0.024, -0.016], [0.004, -0.024], [0.026, -0.012], [0.034, 0.01]]) { ctx.moveTo(hx, hy); ctx.quadraticCurveTo(hx + dx * 0.6, hy + dy - 0.014, hx + dx, hy + dy); } });
      // Boats and fish
      const boats = Math.max(1, Math.round((wide * 0.4) / 0.13));
      for (let k = 0; k < boats; k++) {
        const x = at(0.66 + (k / boats) * 0.3 + own[14 + (k % 5)] * 0.05);
        if (groundAt(x) < 0.03) continue;
        placed(ctx, x, 0, 0.021, () => {
          poly(ctx, tone(k + own[10] * 9 + 1), [[0.1, -0.4], [0.1, -2.6], [1.35, -0.4]]);
          poly(ctx, pale, [[-0.1, -0.4], [-0.1, -2.1], [-1.0, -0.4]]);
          line(ctx, ink, 0.12, () => { ctx.moveTo(0, 0); ctx.lineTo(0, -2.7); });
          shape(ctx, lerpColor(rock, pale, 0.12), () => { ctx.moveTo(-1.5, -0.25); ctx.lineTo(1.6, -0.25); ctx.quadraticCurveTo(1.2, 0.5, 0.8, 0.5); ctx.lineTo(-1.0, 0.5); });
        }, 0, own[11] < 0.5 ? 1 : -1);
      }
      for (let k = 0; k < Math.max(3, Math.round(wide * 14)); k++) {
        const [p, q, s] = rolls(place(18, i + first, k), 3);
        const x = at(0.56 + p * 0.36);
        const floor = groundAt(x);
        if (floor < 0.04) continue;
        const y = mix(0.022, floor - 0.014, q);
        placed(ctx, x, y, 0.0085, () => { disc(ctx, k % 2 ? amber : pale, 0, 0, 1, 0.55); poly(ctx, k % 2 ? amber : pale, [[-0.8, 0], [-1.7, -0.6], [-1.7, 0.6]]); }, 0, s < 0.5 ? 1 : -1);
      }
    }

    // ── Lava on the slopes, and sparks above the craters ──
    for (const v of volcanoes) {
      if (!v.awake) { disc(ctx, crust, v.x, -v.h - 0.01, v.crater * 0.9, 0.007); continue; }
      const streams = 1 + Math.round(activity * 2);
      for (let s = 0; s < streams; s++) {
        const own = rolls(place(19, Math.round(v.own[0] * 1e6), s), 4);
        const long = s === 0 ? mix(0.62, 0.8, own[0]) : mix(0.35, 0.62, own[0]);
        const down = [0.93, 0.62, 0.4][s];
        const way: Dot[] = Array.from({ length: 15 }, (_, k) => {
          const t = (k / 14) * long;
          const d = mix(v.crater * (0.75 - s * 0.45), v.w * mix(0.45, 0.94, down), t);
          const y = -(v.h * slope((d - v.crater) / (v.w - v.crater)) + 0.012) * mix(1, down, t ** 0.7);
          return [v.x - v.cut * (d + Math.sin(t * 9 + own[1] * 6) * 0.007), y + (k === 0 ? 0.004 : 0)];
        });
        const w = mix(0.012, 0.018, own[2]) * (v.h > 0.26 ? 1 : 0.75);
        taper(ctx, crust, way, w * 1.5, w * 2.0);
        taper(ctx, lava, way, w, w * 1.45);
        taper(ctx, amber, way, w * 0.4, w * 0.6);
        const [ex, ey] = way[way.length - 1];
        disc(ctx, crust, ex, ey, w * 1.1, w * 0.72);
        disc(ctx, lava, ex, ey - w * 0.1, w * 0.8, w * 0.5);
      }
      disc(ctx, crust, v.x, -v.h - 0.01, v.crater * 0.98, 0.0095);
      disc(ctx, amber, v.x, -v.h - 0.0105, v.crater * 0.78, 0.006);
      const strong = v.h > 0.26 ? 1 : 0.62;
      const jets = Math.round(mix(7, 26, activity) * strong);
      for (let k = 0; k < jets; k++) {
        const own = rolls(place(20, Math.round(v.own[0] * 1e6), k), 4);
        const [spread, high] = [(own[0] - 0.5) * 0.3 * strong, mix(0.05, 0.13, own[1]) * strong * mix(0.75, 1.15, activity)];
        const t = mix(0.35, 0.96, own[2]);
        const fly = (q: number): Dot => [v.x + spread * q, -v.h - 0.01 - high * 4 * q * (1 - q)];
        const [x, y] = fly(t);
        line(ctx, withAlpha(lava, 0.75), Math.max(0.0032, px * 0.8), () => { for (const q of [t - 0.13, t - 0.06, t]) ctx.lineTo(...fly(q)); });
        disc(ctx, own[3] < 0.5 ? amber : hot, x, y, 0.0035 + own[3] * 0.0035);
      }
      // Fountain in the crater
      for (const [color, k] of [[lava, 1], [amber, 0.62], [hot, 0.32]] as const) shape(ctx, color, () => { const [w, h] = [0.024 * strong * k, 0.062 * strong * mix(0.6, 1.1, activity) * (0.4 + k * 0.6)]; const y = -v.h - 0.01; ctx.moveTo(v.x - w * 0.7, y); ctx.quadraticCurveTo(v.x - w * 0.4, y - h * 0.6, v.x - w * 1.3, y - h * 0.9); ctx.quadraticCurveTo(v.x - w * 0.2, y - h * 0.95, v.x, y - h * 1.25); ctx.quadraticCurveTo(v.x + w * 0.2, y - h * 0.95, v.x + w * 1.3, y - h * 0.86); ctx.quadraticCurveTo(v.x + w * 0.4, y - h * 0.6, v.x + w * 0.7, y); });
    }
    ctx.restore();
  },
};
