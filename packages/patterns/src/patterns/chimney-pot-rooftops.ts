import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'roofSize', label: 'Roof Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'chimneys', label: 'Chimneys and Smoke', min: 0.25, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'evening', label: 'Evening', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type P = readonly [number, number];

const CELL_X = 0.47;
const CELL_Y = 0.262;

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: P, b: P, t: number): P => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const plus = (a: P, b: P, k = 1): P => [a[0] + b[0] * k, a[1] + b[1] * k];
const range = (from: number, to: number, steps: number) => Array.from({ length: steps + 1 }, (_, i) => mix(from, to, i / steps));

interface Colors {
  bg: string;
  light: string;
  ink: string;
  dark: boolean;
  roofs: string[];
  walls: string[];
  brick: string;
  clay: string[];
  smoke: string;
  smokeShade: string;
  glow: string;
  glass: string;
  metal: string;
  cloths: string[];
  skins: string[];
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

function trace(ctx: Ctx, points: readonly P[]) {
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
}

function line(ctx: Ctx, color: string, width: number, points: readonly P[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  trace(ctx, points);
  ctx.stroke();
}

function fill(ctx: Ctx, color: string, points: readonly P[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx, points);
  ctx.closePath();
  ctx.fill();
}

/** A shape with a gap in the background colour around it. */
function piece(ctx: Ctx, colors: Colors, color: string, points: readonly P[], gap: number) {
  line(ctx, colors.bg, gap * 2, [...points, points[0], points[1]]);
  fill(ctx, color, points);
}

// ── Tiles: `u` runs along the ridge, `v` down the slope ─────────────────────

const TILES = ['beaver', 'slate', 'pantile', 'diamond', 'seam', 'pointed', 'lozenge', 'zigzag'] as const;
type Tile = (typeof TILES)[number];

function drawTiles(ctx: Ctx, kind: Tile, outline: readonly P[], ridge: P, u: P, v: P, color: string, other: string, rand: Rand, colors: Colors, px: number) {
  const [longU, longV] = [Math.hypot(...u), Math.hypot(...v)];
  const spots = rolls(rand, 24);
  const [w0, h0] = { beaver: [0.034, 0.03], slate: [0.042, 0.03], pantile: [0.03, 0.05], diamond: [0.044, 0.05], seam: [0.045, 0.2], pointed: [0.034, 0.032], lozenge: [0.03, 0.027], zigzag: [0.03, 0.027] }[kind];
  // Tiles of a few pixels would only make noise.
  const grow = Math.max(1, (px * 7) / w0);
  const [w, h] = [w0 * grow, h0 * grow];
  const edge = lerpColor(color, contrastRatio(color, colors.ink) > 1.9 ? colors.ink : colors.light, 0.34);
  const shine = lerpColor(color, colors.light, 0.2);
  const thin = Math.max(0.0032, px * 0.75);
  ctx.save();
  ctx.beginPath();
  trace(ctx, outline);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.clip();
  ctx.transform(u[0] / longU, u[1] / longU, v[0] / longV, v[1] / longV, ridge[0], ridge[1]);
  const [from, to] = [-Math.ceil(0.5 / w), Math.ceil((longU + 0.5) / w)];
  const rowsOf = Math.ceil(longV / h) + 1;
  const tileAt = (i: number, j: number): P => [(i + (j & 1) * 0.5) * w, j * h];
  if (kind === 'lozenge' || kind === 'zigzag') {
    // Glazed tiles laid in a figure
    ctx.fillStyle = other;
    ctx.beginPath();
    for (let j = 0; j < rowsOf; j++) {
      for (let i = from; i < to; i++) {
        const [x, y] = tileAt(i, j);
        const k = 2 * i + (j & 1);
        const wrap = (n: number) => ((n % 12) + 12) % 12;
        const lit = kind === 'zigzag' ? Math.abs(wrap(k) - 6) + (j % 6) === 6 || Math.abs(wrap(k) - 6) + (j % 6) === 5 : wrap(k + j) === 0 || wrap(k - j) === 0;
        if (lit) ctx.rect(x, y, w, h);
      }
    }
    ctx.fill();
  } else if (kind !== 'seam') {
    // A few tiles are newer, older or mossy.
    spots.forEach((roll, i) => {
      const [x, y] = tileAt(from + Math.floor(roll * (to - from)), Math.floor(((roll * 37) % 1) * rowsOf));
      ctx.fillStyle = i % 3 ? shine : lerpColor(color, colors.ink, 0.16);
      ctx.fillRect(x, y, w, h);
    });
  }
  ctx.strokeStyle = edge;
  ctx.lineWidth = thin;
  ctx.lineCap = 'butt';
  ctx.beginPath();
  if (kind === 'seam') {
    for (let i = from; i < to; i++) trace(ctx, [[i * w, 0], [i * w, longV + 0.1]]);
    for (let i = from; i < to; i++) trace(ctx, [[i * w, h * (0.3 + (((i * 7) % 5) + 5) % 5 * 0.16)], [(i + 1) * w, h * (0.3 + (((i * 7) % 5) + 5) % 5 * 0.16)]]);
  } else if (kind === 'diamond') {
    const span = Math.ceil(longV / h) * w;
    for (let i = from - Math.ceil(span / w); i < to + Math.ceil(span / w); i++) {
      trace(ctx, [[i * w, 0], [i * w + span, (span / w) * h]]);
      trace(ctx, [[i * w, 0], [i * w - span, (span / w) * h]]);
    }
  } else {
    for (let j = 0; j < rowsOf; j++) {
      for (let i = from; i < to; i++) {
        const [x, y] = tileAt(i, j);
        if (kind === 'beaver') {
          ctx.moveTo(x + w, y + h * 0.5);
          ctx.ellipse(x + w / 2, y + h * 0.5, w / 2, h * 0.55, 0, 0, Math.PI);
          trace(ctx, [[x, y + h * 0.5], [x, y]]);
        } else if (kind === 'pointed') trace(ctx, [[x, y], [x, y + h * 0.55], [x + w / 2, y + h * 1.05], [x + w, y + h * 0.55]]);
        else if (kind === 'pantile') {
          const left = i * w;
          ctx.moveTo(left, y + h);
          ctx.quadraticCurveTo(left + w * 0.35, y + h * 0.72, left + w * 0.68, y + h * 0.98);
          ctx.quadraticCurveTo(left + w * 0.86, y + h * 1.1, left + w, y + h);
          trace(ctx, [[left, y], [left, y + h]]);
        } else trace(ctx, [[x, y], [x, y + h], [x + w, y + h]]);
      }
    }
  }
  ctx.stroke();
  if (kind === 'pantile' || kind === 'seam') {
    ctx.strokeStyle = shine;
    ctx.lineWidth = Math.max(w * 0.2, px * 0.8);
    ctx.beginPath();
    for (let i = from; i < to; i++) trace(ctx, [[(i + 0.34) * w, 0], [(i + 0.34) * w, longV + 0.1]]);
    ctx.stroke();
  }
  ctx.restore();
}

/** Round caps along the ridge. */
function drawRidge(ctx: Ctx, a: P, b: P, color: string, colors: Colors, px: number) {
  ctx.lineCap = 'round';
  line(ctx, colors.bg, 0.026, [a, b]);
  line(ctx, color, 0.0165, [a, b]);
  if (px > 0.005) return;
  const n = Math.max(2, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.036));
  for (let i = 0; i <= n; i++) disc(ctx, lerpColor(color, colors.light, 0.22), ...between(a, b, i / n), 0.0052, 0.0088);
}

// ── Windows with somebody behind them ───────────────────────────────────────

/** What a lit window shows, inside a pane that reaches from -1 to 1 in both directions. */
function drawLodger(ctx: Ctx, roll: number, ink: string, colors: Colors) {
  const kind = Math.floor(roll * 6);
  const cloth = lerpColor(pick(colors.cloths, (roll * 6) % 1), ink, 0.45);
  ctx.lineCap = 'round';
  const bust = (x: number) => {
    disc(ctx, ink, x, 0.0, 0.27, 0.3);
    fill(ctx, cloth, [[x - 0.5, 1.1], [x - 0.42, 0.52], [x - 0.16, 0.34], [x + 0.16, 0.34], [x + 0.42, 0.52], [x + 0.5, 1.1]]);
  };
  if (kind === 0) {
    // Reading
    bust(-0.16);
    fill(ctx, colors.light, [[0.02, 0.62], [0.4, 0.5], [0.8, 0.62], [0.8, 1.0], [0.4, 0.9], [0.02, 1.0]]);
    line(ctx, ink, 0.06, [[0.4, 0.5], [0.4, 0.9]]);
  } else if (kind === 1) {
    // A cat on the sill
    disc(ctx, ink, 0.1, 0.62, 0.32, 0.42);
    disc(ctx, ink, 0.1, 0.1, 0.24, 0.22);
    fill(ctx, ink, [[-0.12, 0.04], [-0.1, -0.28], [0.08, -0.08]]);
    fill(ctx, ink, [[0.12, -0.08], [0.3, -0.28], [0.32, 0.04]]);
    line(ctx, ink, 0.12, [[0.38, 0.9], [0.66, 0.7], [0.6, 0.4]]);
  } else if (kind === 2) {
    // Playing the violin
    bust(0);
    line(ctx, contrastingColor(colors.glow, [colors.brick, ink], 1.6), 0.24, [[0.12, 0.42], [0.42, 0.34]]);
    line(ctx, ink, 0.07, [[0.42, 0.34], [0.86, 0.2]]);
    line(ctx, ink, 0.05, [[0.02, -0.2], [0.62, 0.86]]);
  } else if (kind === 3) {
    // A plant and a lamp
    fill(ctx, ink, [[-0.62, 0.62], [-0.16, 0.62], [-0.24, 1.1], [-0.54, 1.1]]);
    for (const [x, y] of [[-0.78, -0.02], [-0.4, -0.3], [-0.02, 0.0]]) line(ctx, cloth, 0.15, [[-0.4, 0.62], [x, y]]);
    fill(ctx, cloth, [[0.28, 0.02], [0.72, 0.02], [0.88, 0.42], [0.12, 0.42]]);
    line(ctx, ink, 0.08, [[0.5, 0.42], [0.5, 1.1]]);
  } else if (kind === 4) {
    // Looking at the stars
    bust(-0.3);
    line(ctx, ink, 0.17, [[-0.02, 0.1], [0.72, -0.38]]);
    line(ctx, ink, 0.07, [[0.3, -0.1], [0.12, 1.1]]);
    line(ctx, ink, 0.07, [[0.3, -0.1], [0.56, 1.1]]);
  } else {
    // Waving
    bust(-0.1);
    line(ctx, cloth, 0.2, [[0.26, 0.62], [0.6, 0.3], [0.54, -0.2]]);
    disc(ctx, ink, 0.54, -0.28, 0.12);
  }
}

/** A window with its frame, (x, y) is the middle. */
function drawWindow(ctx: Ctx, x: number, y: number, w: number, h: number, shape: 'square' | 'arch' | 'round', lit: boolean, roll: number, colors: Colors, px: number) {
  const frame = contrastingColor(lit ? colors.glow : colors.glass, [colors.light, colors.bg, colors.ink], 1.3);
  const thin = Math.max(0.0055, px);
  const path = (grow: number) => {
    ctx.beginPath();
    if (shape === 'round') ctx.arc(x, y, w / 2 + grow, 0, TAU);
    else if (shape === 'arch') {
      ctx.moveTo(x - w / 2 - grow, y + h / 2 + grow);
      ctx.lineTo(x - w / 2 - grow, y - h / 2 + w / 2);
      ctx.arc(x, y - h / 2 + w / 2, w / 2 + grow, Math.PI, TAU);
      ctx.lineTo(x + w / 2 + grow, y + h / 2 + grow);
      ctx.closePath();
    } else ctx.rect(x - w / 2 - grow, y - h / 2 - grow, w + grow * 2, h + grow * 2);
  };
  path(thin * 1.3);
  ctx.fillStyle = frame;
  ctx.fill();
  path(0);
  ctx.fillStyle = lit ? colors.glow : colors.glass;
  ctx.fill();
  ctx.save();
  path(0);
  ctx.clip();
  if (lit) {
    disc(ctx, withAlpha(colors.light, 0.45), x + w * 0.12, y - h * 0.2, w * 0.34);
    ctx.save();
    ctx.translate(x, y + h * 0.04);
    ctx.scale(w / 2, h / 2);
    drawLodger(ctx, roll, colors.ink, colors);
    ctx.restore();
  } else fill(ctx, lerpColor(colors.glass, colors.light, 0.24), [[x - w * 0.1, y - h], [x + w * 0.2, y - h], [x - w * 0.3, y + h], [x - w * 0.6, y + h]]);
  if (!lit || roll > 0.7) line(ctx, frame, thin * 0.7, [[x, y - h], [x, y + h]]);
  line(ctx, frame, thin * 0.7, [[x - w, y - h * 0.16], [x + w, y - h * 0.16]]);
  ctx.restore();
}

// ── On the roofs ────────────────────────────────────────────────────────────

type Limb = readonly [number, number, number, number];

/** A sweep with a round brush, 1 is the body height and the feet stand at (0, 0). */
function drawSweep(ctx: Ctx, rand: Rand, colors: Colors, px: number) {
  const [skin, scarf] = rolls(rand, 2);
  const { bg, ink, light } = colors;
  const face = pick(colors.skins, skin);
  const suit = contrastingColor(bg, [ink, light], 1.8);
  const cloth = contrastingColor(suit, [pick(colors.cloths, scarf), ...colors.cloths, light], 1.6);
  const [hip, neck, head]: [P, P, P] = [[0, -0.45], [0.05, -0.78], [0.09, -0.94]];
  const limbs: [string, number, P[]][] = [];
  const arm = ([ex, ey, hx, hy]: Limb) => limbs.push([suit, 0.11, [between(neck, hip, 0.1), [ex, ey], [hx, hy]]], [face, 0.09, [[hx, hy], [hx, hy - 0.01]]]);
  const leg = ([kx, ky, fx, fy]: Limb) => limbs.push([suit, 0.135, [hip, [kx, ky], [fx, fy]]], [suit, 0.1, [[fx, fy - 0.02], [fx + 0.08, fy - 0.02]]]);
  leg([-0.12, -0.24, -0.2, 0]);
  leg([0.16, -0.3, 0.16, -0.06]);
  limbs.push([suit, 0.21, [between(neck, hip, 0.15), hip]]);
  // The brush: a long bendy rod with a star of bristles
  const rod: P[] = [[0.14, -0.3], [0.32, -0.74], [0.42, -1.2]];
  const brush = (color: string, grow: number) => {
    line(ctx, color, 0.024 + grow, rod);
    for (let i = 0; i < 13; i++) line(ctx, color, 0.018 + grow, [[0.43, -1.26], [0.43 + Math.cos((i / 13) * TAU) * 0.17, -1.26 + Math.sin((i / 13) * TAU) * 0.17]]);
  };
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const gap = Math.max(0.05, px * 1.2);
  brush(bg, gap);
  arm([0.26, -0.58, 0.29, -0.68]);
  arm([0.12, -0.52, 0.2, -0.46]);
  for (const [, width, points] of limbs) line(ctx, bg, width + gap, points);
  disc(ctx, bg, head[0], head[1] - 0.03, 0.12 + gap / 2);
  brush(suit, 0);
  for (const [color, width, points] of limbs) line(ctx, color, width, points);
  // A coil of rope over the shoulder, a scarf and buttons
  ctx.strokeStyle = cloth;
  ctx.lineWidth = 0.035;
  ctx.beginPath();
  ctx.ellipse(-0.03, -0.56, 0.12, 0.18, 0.5, 0, TAU);
  ctx.stroke();
  line(ctx, cloth, 0.075, [[neck[0] - 0.06, neck[1]], [neck[0] + 0.05, neck[1] + 0.01], [neck[0] - 0.22, neck[1] + 0.02]]);
  disc(ctx, face, ...head, 0.1);
  fill(ctx, suit, [[head[0] - 0.13, head[1] - 0.045], [head[0] + 0.18, head[1] - 0.03], [head[0] + 0.1, head[1] - 0.075], [head[0] + 0.07, head[1] - 0.13], [head[0] - 0.09, head[1] - 0.13]]);
  if (px < 0.045) {
    const dot = contrastingColor(face, [ink, light], 2.5);
    disc(ctx, dot, head[0] + 0.05, head[1] + 0.01, 0.014);
    ctx.strokeStyle = dot;
    ctx.lineWidth = 0.013;
    ctx.beginPath();
    ctx.arc(head[0] + 0.045, head[1] + 0.035, 0.03, 0.2, 1.8);
    ctx.stroke();
  }
}

function drawCat(ctx: Ctx, rand: Rand, colors: Colors, px: number) {
  const [walk, tone, tail] = rolls(rand, 3);
  const { bg, ink, light } = colors;
  const fur = contrastingColor(bg, [pick([ink, ink, ...colors.cloths], tone), ink, light], 1.8);
  const trim = contrastingColor(fur, [light, ink], 1.5);
  const gap = Math.max(0.07, px * 1.2);
  const [parts, head]: [[number, P[]][], P] =
    walk < 0.6
      ? [[[0.1, [[-0.3, -0.32], [-0.38, -0.04]]], [0.1, [[-0.22, -0.3], [-0.16, -0.04]]], [0.1, [[0.2, -0.32], [0.14, -0.04]]], [0.1, [[0.27, -0.32], [0.38, -0.05]]], [0.25, [[-0.24, -0.4], [0.24, -0.42]]], [0.16, [[0.26, -0.44], [0.38, -0.56]]], [0.08, [[-0.32, -0.44], [-0.5, -0.56], [-0.48 - tail * 0.1, -0.84], [-0.38, -0.92]]]], [0.42, -0.62]]
      : [[[0.34, [[-0.04, -0.2], [0.02, -0.36]]], [0.1, [[0.12, -0.3], [0.14, -0.04]]], [0.09, [[-0.16, -0.08], [-0.4, -0.02], [-0.44, 0.16 + tail * 0.12]]]], [0.08, -0.62]];
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [color, grow] of [[bg, gap], [fur, 0]] as const) {
    for (const [width, points] of parts) line(ctx, color, width + grow, points);
    disc(ctx, color, ...head, 0.15 + grow / 2, 0.13 + grow / 2);
    for (const s of [-1, 1]) {
      const ear: P[] = [[head[0] + s * 0.15, head[1] - 0.02], [head[0] + s * 0.13, head[1] - 0.24], [head[0] + s * 0.02, head[1] - 0.11]];
      if (grow) line(ctx, color, grow, [...ear, ear[0]]);
      fill(ctx, color, ear);
    }
  }
  for (const s of [-1, 1]) disc(ctx, trim, head[0] + s * 0.055, head[1] - 0.01, 0.022, 0.03);
}

/** A heron on its nest of sticks, with two hungry chicks. */
function drawNest(ctx: Ctx, rand: Rand, colors: Colors, px: number) {
  const { bg, ink, light } = colors;
  const stick = contrastingColor(bg, [lerpColor(colors.brick, ink, 0.45), ink, light], 1.6);
  const feather = contrastingColor(bg, [lerpColor(light, ink, colors.dark ? 0.2 : 0.42), light, ink], 1.4);
  const pale = contrastingColor(feather, [light, ink], 1.3);
  const beak = contrastingColor(bg, [nearestHue(colors.cloths, 38), ...colors.cloths], 1.4);
  const gap = Math.max(0.05, px * 1.2);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const neck = () => {
    ctx.beginPath();
    ctx.moveTo(0.14, -0.72);
    ctx.bezierCurveTo(0.42, -0.86, 0.06, -1.04, 0.22, -1.2);
  };
  const body: P[] = [[0.2, -0.78], [0.12, -0.52], [-0.12, -0.44], [-0.44, -0.4], [-0.22, -0.62], [0.02, -0.8]];
  for (const [color, grow] of [[bg, gap], [feather, 0]] as const) {
    for (const x of [-0.02, 0.07]) line(ctx, grow ? color : beak, 0.026 + grow, [[x, -0.46], [x + 0.02, -0.18]]);
    ctx.strokeStyle = color;
    ctx.lineWidth = 0.085 + grow;
    neck();
    ctx.stroke();
    if (grow) line(ctx, color, grow, [...body, body[0]]);
    fill(ctx, color, body);
    disc(ctx, color, 0.24, -1.22, 0.075 + grow / 2, 0.062 + grow / 2);
    fill(ctx, grow ? color : beak, [[0.28, -1.26 - grow / 2], [0.64 + grow / 2, -1.17], [0.28, -1.18 + grow / 2]]);
  }
  line(ctx, pale, 0.05, [[0.1, -0.62], [-0.14, -0.52]]);
  line(ctx, ink, 0.03, [[0.24, -1.27], [0.04, -1.24]]);
  disc(ctx, ink, 0.26, -1.23, 0.013);
  for (const s of [-1, 1]) {
    disc(ctx, bg, s * 0.24, -0.28, 0.095);
    disc(ctx, pale, s * 0.24, -0.28, 0.07);
    fill(ctx, beak, [[s * 0.24 - 0.04, -0.33], [s * 0.24 + 0.04, -0.33], [s * 0.24 + s * 0.05, -0.48]]);
    disc(ctx, ink, s * 0.24, -0.28, 0.012);
  }
  // Sticks laid across each other
  const twigs = range(0, 1, 15).map((t): P[] => {
    const [a, b, c] = rolls(rand, 3);
    const x = (t - 0.5) * 0.8;
    return [[x - 0.2 - a * 0.1, -0.16 + b * 0.17], [x + 0.2 + c * 0.1, -0.2 + a * 0.19]];
  });
  fill(ctx, bg, [[-0.52, -0.22], [0.52, -0.22], [0.34, 0.06], [-0.34, 0.06]]);
  fill(ctx, lerpColor(stick, ink, 0.35), [[-0.46, -0.18], [0.46, -0.18], [0.3, 0.03], [-0.3, 0.03]]);
  twigs.forEach((twig, i) => line(ctx, i % 3 ? stick : lerpColor(stick, light, 0.35), 0.032, twig));
}

function drawAerial(ctx: Ctx, rand: Rand, colors: Colors, px: number) {
  const [kind, tall, turn] = rolls(rand, 3);
  const { metal, bg } = colors;
  const thin = Math.max(0.0052, px * 0.9);
  const high = 0.12 + tall * 0.07;
  const strokes: P[][] = [[[0, 0.01], [0, -high]]];
  const s = turn < 0.5 ? -1 : 1;
  if (kind < 0.55) {
    strokes.push([[-0.055 * s, -high + 0.012], [0.075 * s, -high - 0.006]]);
    for (let i = 0; i < 6; i++) {
      const [x, y] = between([-0.05 * s, -high + 0.012], [0.07 * s, -high - 0.004], i / 5);
      strokes.push([[x - 0.004, y - 0.026 + i * 0.0026], [x + 0.004, y + 0.026 - i * 0.0026]]);
    }
  } else if (kind < 0.8) {
    for (const [y, w] of [[-high, 0.05], [-high * 0.82, 0.036], [-high * 0.64, 0.024]]) strokes.push([[-w, y + 0.008], [0, y], [w, y + 0.008]]);
  }
  ctx.lineCap = 'round';
  for (const [color, grow] of [[bg, 0.01], [metal, 0]] as const) for (const part of strokes) line(ctx, color, thin + grow, part);
  if (kind >= 0.8) {
    // A dish
    disc(ctx, bg, 0.012 * s, -high, 0.047, 0.043, 0.4 * s);
    disc(ctx, contrastingColor(bg, [lerpColor(metal, colors.light, 0.4), metal], 1.3), 0.012 * s, -high, 0.04, 0.036, 0.4 * s);
    line(ctx, metal, thin, [[0.012 * s, -high], [0.062 * s, -high - 0.02]]);
  }
}

function drawVane(ctx: Ctx, wind: number, colors: Colors, px: number) {
  const { metal, bg } = colors;
  const gold = contrastingColor(bg, [nearestHue(colors.cloths, 45), metal], 1.4);
  const thin = Math.max(0.006, px);
  const rooster = () => {
    ctx.beginPath();
    ctx.moveTo(0.64, -0.7);
    ctx.quadraticCurveTo(0.52, -0.9, 0.38, -0.8);
    ctx.bezierCurveTo(0.24, -0.66, 0.26, -0.44, 0.02, -0.4);
    ctx.bezierCurveTo(-0.16, -0.42, -0.12, -0.86, -0.4, -1);
    ctx.bezierCurveTo(-0.72, -1.1, -0.94, -0.76, -0.84, -0.46);
    ctx.quadraticCurveTo(-0.72, -0.66, -0.6, -0.56);
    ctx.bezierCurveTo(-0.62, -0.16, -0.34, 0.04, 0, 0.06);
    ctx.bezierCurveTo(0.34, 0.06, 0.56, -0.18, 0.52, -0.56);
    ctx.lineTo(0.76, -0.62);
    ctx.closePath();
  };
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [color, grow] of [[bg, 0.012], [metal, 0]] as const) {
    line(ctx, color, thin + grow, [[0, 0.01], [0, -0.112]]);
    line(ctx, color, thin * 0.8 + grow, [[-0.045, -0.062], [0.045, -0.062]]);
  }
  for (const s of [-1, 1]) disc(ctx, gold, s * 0.045, -0.062, 0.007);
  ctx.save();
  ctx.translate(0, -0.108);
  ctx.scale(-wind * 0.074, 0.074);
  const comb = contrastingColor(bg, [nearestHue(colors.cloths, 5), gold], 1.3);
  for (const [color, crest, grow] of [[bg, bg, 0.08], [gold, comb, 0]] as const) {
    for (const [x, y] of [[0.36, -0.88], [0.47, -0.94], [0.57, -0.88]]) disc(ctx, crest, x, y, 0.08 + grow);
    disc(ctx, crest, 0.58, -0.5, 0.06 + grow, 0.09 + grow);
    rooster();
    ctx.fillStyle = color;
    ctx.fill();
    if (grow) {
      ctx.strokeStyle = color;
      ctx.lineWidth = grow * 2;
      ctx.stroke();
    }
  }
  ctx.restore();
}

/** Washing on a line between two poles at `a` and `b`. */
function drawWashing(ctx: Ctx, a: P, b: P, rand: Rand, wind: number, colors: Colors, px: number) {
  const { bg, metal, light } = colors;
  const high = 0.125;
  const thin = Math.max(0.0055, px);
  ctx.lineCap = 'round';
  const [p, q]: [P, P] = [plus(a, [0, -high]), plus(b, [0, -high])];
  for (const [color, grow] of [[bg, 0.011], [metal, 0]] as const) for (const [foot, tip] of [[a, p], [b, q]]) line(ctx, color, thin + grow, [foot, plus(tip, [0, -0.012])]);
  const sag = (t: number): P => plus(between(p, q, t), [0, Math.sin(t * Math.PI) * 0.022]);
  line(ctx, metal, Math.max(0.003, px * 0.7), range(0, 1, 12).map(sag));
  const n = Math.max(3, Math.floor((Math.abs(b[0] - a[0]) - 0.02) / 0.052));
  for (let i = 0; i < n; i++) {
    const [kind, tone, second] = rolls(rand, 3);
    const [x, y] = sag((i + 0.55) / n);
    const color = contrastingColor(bg, [pick([light, ...colors.cloths], tone), ...colors.cloths], 1.15);
    const trim = contrastingColor(color, [pick([light, ...colors.cloths], second), light, colors.ink], 1.4);
    const sway = wind * 0.012;
    const put = (points: P[]) => points.map(([u, v]): P => [x + u + sway * (v / 0.06), y + v]);
    const shape: P[] =
      kind < 0.3
        ? [[-0.013, 0], [0.013, 0], [0.027, 0.014], [0.019, 0.025], [0.014, 0.02], [0.015, 0.058], [-0.015, 0.058], [-0.014, 0.02], [-0.019, 0.025], [-0.027, 0.014]]
        : kind < 0.52
          ? [[-0.015, 0], [0.015, 0], [0.018, 0.07], [0.005, 0.07], [0, 0.026], [-0.005, 0.07], [-0.018, 0.07]]
          : kind < 0.8
            ? [[-0.021, 0], [0.021, 0], [0.021, 0.054], [-0.021, 0.054]]
            : [[-0.007, 0], [0.006, 0], [0.006, 0.026], [0.018, 0.034], [0.014, 0.043], [-0.007, 0.037]];
    piece(ctx, colors, color, put(shape), 0.005);
    if (kind >= 0.52 && kind < 0.8) for (const v of [0.012, 0.024, 0.04]) line(ctx, trim, 0.004, put([[-0.021, v], [0.021, v]]));
    else if (kind < 0.3) line(ctx, trim, 0.0045, put([[-0.014, 0.032], [0.014, 0.032]]));
  }
}

function drawPot(ctx: Ctx, x: number, y: number, kind: number, tone: string, colors: Colors): number {
  const [w, h] = kind < 0.3 ? [0.012, 0.04] : kind < 0.6 ? [0.0145, 0.03] : kind < 0.85 ? [0.0115, 0.052] : [0.014, 0.036];
  piece(ctx, colors, tone, [[x - w * 1.15, y], [x + w * 1.15, y], [x + w * 0.82, y - h], [x - w * 0.82, y - h]], 0.005);
  const shade = lerpColor(tone, colors.ink, 0.25);
  if (kind < 0.3) fill(ctx, shade, [[x - w * 1.2, y - h], [x + w * 1.2, y - h], [x + w * 1.2, y - h + 0.008], [x - w * 1.2, y - h + 0.008]]);
  else if (kind < 0.6) for (const s of [-1, 0, 1]) fill(ctx, tone, [[x + s * w * 0.62 - 0.0035, y - h + 0.002], [x + s * w * 0.62 + 0.0035, y - h + 0.002], [x + s * w * 0.78, y - h - 0.011]]);
  else if (kind < 0.85) for (const t of [0.3, 0.52, 0.74]) line(ctx, shade, 0.004, [[x - w * 0.8, y - h * t], [x + w * 0.8, y - h * t]]);
  else {
    // A cowl against the wind
    line(ctx, shade, 0.004, [[x, y - h], [x, y - h - 0.012]]);
    fill(ctx, shade, [[x - w * 1.5, y - h - 0.01], [x + w * 1.5, y - h - 0.01], [x, y - h - 0.026]]);
  }
  return y - h;
}

function drawSmoke(ctx: Ctx, x: number, y: number, rolled: readonly number[], wind: number, amount: number, colors: Colors, px: number) {
  const [long, curl, fat, phase] = rolled;
  const reach = (0.2 + long * 0.2) * (0.6 + amount * 0.5);
  const puffs: { x: number; y: number; r: number }[] = [];
  for (let t = 0; t <= 1; ) {
    const swell = (0.65 + fat * 0.35) * (0.8 + 0.2 * Math.sin(puffs.length * 2.1 + phase * 9));
    const r = 0.0075 + 0.036 * Math.sin(Math.min(1, t * 1.05 + 0.02) * Math.PI) ** 0.8 * swell * Math.min(1, 0.45 + t);
    puffs.push({
      x: x + wind * (reach * 1.15 * t ** 1.45 + Math.sin(t * 7 + phase * 6) * 0.012 * t),
      y: y - 0.004 - reach * 0.72 * t ** 0.8 + Math.sin(t * 9 + curl * 6) * 0.014 * t,
      r,
    });
    t += Math.max(0.03, (r * 0.72) / reach);
  }
  for (const puff of puffs) disc(ctx, colors.smokeShade, puff.x - wind * 0.003, puff.y + 0.0075, puff.r + 0.003);
  for (const puff of puffs) disc(ctx, colors.smoke, puff.x, puff.y, puff.r);
  if (px > 0.006) return;
  for (const [i, puff] of puffs.entries()) {
    if (puff.r < 0.02 || i % 3) continue;
    ctx.strokeStyle = colors.smokeShade;
    ctx.lineWidth = Math.max(0.0035, px * 0.8);
    ctx.beginPath();
    ctx.arc(puff.x, puff.y, puff.r * 0.62, wind > 0 ? -0.2 : Math.PI - 1.7, wind > 0 ? 1.7 : Math.PI + 0.2);
    ctx.stroke();
  }
}

interface Scene {
  colors: Colors;
  px: number;
  wind: number;
  /** Where the far side of every house lies, seen from the near side. */
  depth: P;
  chimneys: number;
  evening: number;
}

/** A brick stack that stands at (x, y), with pots, or a nest on top. */
function drawChimney(ctx: Ctx, x: number, y: number, nest: boolean, rand: Rand, scene: Scene) {
  const { colors, px, wind, depth, chimneys } = scene;
  const [wide, tall, tone] = rolls(rand, 3);
  const pots = nest ? 2 : 1 + Math.floor(wide * (1.6 + chimneys * 1.8));
  const w = 0.026 + pots * 0.0165;
  const h = nest ? 0.14 : 0.095 + tall * 0.055;
  const side = Math.sign(depth[0]);
  const [dx, dy] = [side * 0.03, -0.014];
  const brick = lerpColor(colors.brick, colors.ink, tone * 0.16);
  const top = y - h;
  const near = side * w;
  // The far side first, then the near side with its courses
  piece(ctx, colors, lerpColor(brick, colors.ink, 0.28), [[x + near, y + 0.012], [x + near + dx, y + dy], [x + near + dx, top + dy], [x + near, top]], 0.007);
  piece(ctx, colors, brick, [[x - w, y + 0.03], [x + w, y + 0.03], [x + w, top], [x - w, top]], 0.007);
  if (px < 0.0055) {
    ctx.strokeStyle = lerpColor(brick, contrastingColor(brick, [colors.light, colors.ink], 1.5), 0.42);
    ctx.lineWidth = Math.max(0.0024, px * 0.65);
    ctx.lineCap = 'butt';
    ctx.beginPath();
    const course = 0.0125;
    for (let j = 1; top + j * course < y + 0.028; j++) {
      const yy = top + j * course;
      trace(ctx, [[x - w, yy], [x + w, yy]]);
      for (let k = -w + (j % 2 ? 0.012 : 0.024); k < w; k += 0.024) trace(ctx, [[x + k, yy], [x + k, Math.min(y + 0.03, yy + course)]]);
    }
    ctx.stroke();
  }
  const cap = lerpColor(brick, colors.light, 0.3);
  piece(ctx, colors, cap, [[x - w - 0.008, top + 0.004], [x + w + 0.008, top + 0.004], [x + w + 0.008 + dx * 0.9, top + dy], [x + w + 0.008 + dx * 0.9, top + dy - 0.01], [x - w - 0.008 + (side < 0 ? dx * 0.9 : 0), top + dy - 0.004], [x - w - 0.008 + (side < 0 ? dx * 0.9 : 0), top - 0.008]], 0.005);
  const smokes = range(0, 1, 4).map(() => rolls(rand, 6));
  if (nest) {
    ctx.save();
    ctx.translate(x + dx * 0.4, top - 0.008);
    ctx.scale(-wind * 0.125, 0.125);
    drawNest(ctx, forkRand(rand), colors, px / 0.125);
    ctx.restore();
    return;
  }
  const spots = Array.from({ length: pots }, (_, i) => x + dx * 0.4 + ((i + 0.5) / pots - 0.5) * 2 * w * 0.94);
  const mouths = spots.map((sx, i) => drawPot(ctx, sx, top - 0.006, smokes[i][0], pick(colors.clay, smokes[i][1]), colors));
  spots.forEach((sx, i) => {
    if (i < 2 && (i ? smokes[1][5] < chimneys * 0.3 : smokes[0][5] < 0.15 + chimneys * 0.55)) drawSmoke(ctx, sx, mouths[i], smokes[i].slice(1, 5), wind, chimneys, colors, px);
  });
}

function drawDormer(ctx: Ctx, at: P, size: number, rolled: readonly number[], roof: string, wall: string, lit: boolean, scene: Scene) {
  const { colors, px, depth } = scene;
  const [shape, lodger] = rolled;
  const [w, h] = [0.05 * size, 0.085 * size];
  const [x, y] = at;
  const reach: P = [depth[0] * 0.42, depth[1] * 0.42];
  const cheek = Math.sign(depth[0]) * w;
  piece(ctx, colors, lerpColor(wall, colors.ink, 0.22), [[x + cheek, y], plus([x + cheek, y - h], reach, 0.9), [x + cheek, y - h]], 0.006);
  piece(ctx, colors, wall, [[x - w, y], [x + w, y], [x + w, y - h], [x - w, y - h]], 0.006);
  const lid = lerpColor(roof, colors.light, 0.12);
  const over = w * 1.24;
  if (shape < 0.45) {
    // Gable
    const tip: P = [x, y - h - w * 1.05];
    const low: P = [x + Math.sign(depth[0]) * over, y - h + 0.004];
    piece(ctx, colors, wall, [[x - w, y - h + 0.002], [x + w, y - h + 0.002], tip], 0.005);
    piece(ctx, colors, lid, [tip, plus(tip, reach), plus(low, reach, 0.7), low], 0.006);
    ctx.lineCap = 'round';
    line(ctx, colors.bg, 0.024, [[x - over, y - h + 0.006], tip, [x + over, y - h + 0.006]]);
    line(ctx, roof, 0.014, [[x - over, y - h + 0.006], tip, [x + over, y - h + 0.006]]);
  } else if (shape < 0.75) {
    // Flat lid that leans back
    piece(ctx, colors, lid, [[x - over, y - h], [x + over, y - h], plus([x + over * 0.94, y - h], [reach[0], -0.034 * size]), plus([x - over * 0.94, y - h], [reach[0], -0.034 * size])], 0.006);
    line(ctx, roof, 0.011, [[x - over, y - h], [x + over, y - h]]);
  } else {
    // Round hood
    for (const [color, grow] of [[colors.bg, 0.008], [lid, 0]] as const) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.ellipse(x + reach[0] * 0.4, y - h, over + Math.abs(reach[0]) * 0.4 + grow, w * 0.9 + grow, 0, Math.PI, TAU);
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = roof;
    ctx.lineWidth = 0.0135;
    ctx.beginPath();
    ctx.ellipse(x, y - h, over, w * 0.82, 0, Math.PI, TAU);
    ctx.stroke();
  }
  drawWindow(ctx, x, y - h * 0.48, w * 1.3, h * 0.78, shape >= 0.75 ? 'arch' : 'square', lit, lodger, colors, px);
}

type Extra = 'cat' | 'sweep' | 'aerial' | 'birds' | 'vane' | 'washing' | 'nest';

function drawExtra(ctx: Ctx, kind: Extra, x: number, y: number, rand: Rand, scene: Scene) {
  const { colors, px, wind } = scene;
  const put = (size: number, draw: () => void, flip = 1) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size * flip, size);
    draw();
    ctx.restore();
  };
  const flip = rand() < 0.5 ? -1 : 1;
  if (kind === 'cat') put(0.092, () => drawCat(ctx, rand, colors, px / 0.092), flip);
  else if (kind === 'sweep') put(0.15, () => drawSweep(ctx, rand, colors, px / 0.15), flip);
  else if (kind === 'aerial') put(1, () => drawAerial(ctx, rand, colors, px));
  else if (kind === 'vane') put(1, () => drawVane(ctx, wind, colors, px));
  else if (kind === 'birds') {
    const n = 2 + Math.floor(rand() * 3);
    const feather = contrastingColor(colors.bg, [colors.metal, colors.ink], 1.5);
    for (let i = 0; i < n; i++) {
      const [turn, gap] = rolls(rand, 2);
      const s = turn < 0.5 ? -1 : 1;
      const bx = x + (i - n / 2) * 0.034 + gap * 0.01;
      for (const [color, grow] of [[colors.bg, 0.005], [feather, 0]] as const) {
        disc(ctx, color, bx, y - 0.017, 0.013 + grow, 0.0095 + grow, -0.5 * s);
        disc(ctx, color, bx + s * 0.009, y - 0.03, 0.0066 + grow);
        fill(ctx, color, [[bx - s * 0.004, y - 0.022 - grow], [bx - s * (0.03 + grow), y - 0.004 + grow], [bx, y - 0.008 + grow]]);
      }
      fill(ctx, nearestHue(colors.cloths, 35), [[bx + s * 0.014, y - 0.033], [bx + s * 0.024, y - 0.029], [bx + s * 0.014, y - 0.027]]);
    }
  }
}

/** Dealt out in this order, so that the same thing never stands on two neighbouring roofs. */
const EXTRAS: Extra[] = ['cat', 'sweep', 'aerial', 'washing', 'nest', 'birds', 'cat', 'washing', 'sweep', 'aerial', 'vane'];

interface House {
  x: number;
  y: number;
  rolls: number[];
  rand: Rand;
  extra: Extra;
}

/** One house; its near eaves are centred on (0, 0). */
function drawHouse(ctx: Ctx, house: House, size: number, scene: Scene) {
  const { colors, px, chimneys, evening } = scene;
  const [kind, wide, steep, tone, tile, wallTone, second, deep] = house.rolls;
  const { rand, extra } = house;
  const side = Math.sign(scene.depth[0]);
  const depth: P = [scene.depth[0] * (0.8 + deep * 0.5) * size, scene.depth[1] * (0.8 + deep * 0.5) * size];
  const roof = pick(colors.roofs, tone);
  const other = contrastingColor(roof, [pick(colors.roofs, second), ...colors.roofs, colors.light], 1.35);
  const wall = pick(colors.walls, wallTone);
  const laid = pick(TILES, tile);
  const gap = 0.008;
  const lamp = () => rand() < 0.1 + evening * 0.62;
  const tiles = (outline: P[], ridge: P, u: P, v: P, color: string, swap: string) => {
    line(ctx, colors.bg, gap * 2, [...outline, outline[0], outline[1]]);
    drawTiles(ctx, laid, outline, ridge, u, v, color, swap, forkRand(rand), colors, px);
  };
  const shade = lerpColor(wall, colors.ink, 0.2);
  const eaves = (a: P, b: P) => {
    ctx.lineCap = 'round';
    line(ctx, colors.bg, 0.021, [a, b]);
    line(ctx, lerpColor(roof, colors.ink, 0.45), 0.0105, [a, b]);
  };
  const wallWindows = (from: number, to: number, y: number) => {
    const n = Math.max(1, Math.round((to - from) / 0.13));
    for (let i = 0; i < n; i++) {
      const [there, lodger] = rolls(rand, 2);
      const lit = lamp();
      if (there < 0.85) drawWindow(ctx, mix(from, to, (i + 0.5) / n), y, 0.05, 0.075, 'square', lit, lodger, colors, px);
    }
  };

  if (kind < 0.6) {
    // The long side with its eaves faces us; the gable end shows at the side.
    const half = (0.21 + wide * 0.09) * size;
    const high = (0.12 + steep * 0.15) * size;
    const up: P = [depth[0] * 0.5, depth[1] * 0.5 - high];
    const [l, r]: [P, P] = [[-half, 0], [half, 0]];
    const [rl, rr] = [plus(l, up), plus(r, up)];
    const end = side < 0 ? l : r;
    const back = plus(end, depth);
    piece(ctx, colors, shade, [end, side < 0 ? rl : rr, back, plus(back, [0, 0.6]), plus(end, [0, 0.6])], gap);
    drawWindow(ctx, end[0] + depth[0] * 0.5, end[1] + depth[1] * 0.5 - high * 0.3, 0.034, 0.034, 'round', lamp(), rand(), colors, px);
    piece(ctx, colors, wall, [l, r, [half, 0.6], [-half, 0.6]], gap);
    ctx.fillStyle = withAlpha(colors.ink, 0.16);
    ctx.fillRect(-half, 0, half * 2, 0.022);
    wallWindows(-half + 0.02, half - 0.02, 0.075);
    const over = 0.014;
    const outline: P[] = [plus(rl, [-over, 0]), plus(rr, [over, 0]), plus(r, [over, 0.008]), plus(l, [-over, 0.008])];
    tiles(outline, rl, [half * 2, 0], [-up[0], -up[1]], roof, other);
    eaves(plus(l, [-over, 0.009]), plus(r, [over, 0.009]));
    const chimneyFirst = rolls(rand, 3);
    const nest = extra === 'nest';
    const stacks = nest ? 1 : chimneyFirst[0] < chimneys * 1.05 ? (chimneyFirst[1] < chimneys * 0.4 ? 2 : 1) : 0;
    const spots = stacks === 2 ? [0.14, 0.86] : [chimneyFirst[2] < 0.5 ? 0.2 : 0.8];
    const [dormers, slide] = rolls(rand, 2);
    // Dormers and skylights sit in the slope below the ridge.
    const slope = (u: number, v: number): P => plus(between(rl, rr, u), up, -v);
    const n = high > 0.13 * size && dormers < 0.72 ? (half > 0.24 * size && dormers < 0.4 ? 2 : 1) : 0;
    for (let i = 0; i < n; i++) {
      const own = rolls(rand, 2);
      drawDormer(ctx, slope(n === 2 ? 0.28 + i * 0.44 : 0.36 + slide * 0.28, 0.82), size * 1.14, own, other, colors.walls[0], lamp(), scene);
    }
    if (!n) {
      const lit = lamp();
      for (const u of [0.3 + slide * 0.12, 0.62]) {
        const corners: P[] = [slope(u - 0.07, 0.36), slope(u + 0.07, 0.36), slope(u + 0.07, 0.7), slope(u - 0.07, 0.7)];
        piece(ctx, colors, colors.metal, corners, 0.004);
        fill(ctx, lit ? colors.glow : colors.glass, [slope(u - 0.055, 0.4), slope(u + 0.055, 0.4), slope(u + 0.055, 0.66), slope(u - 0.055, 0.66)]);
        fill(ctx, withAlpha(colors.light, 0.35), [slope(u - 0.02, 0.4), slope(u + 0.02, 0.4), slope(u - 0.015, 0.66), slope(u - 0.055, 0.66)]);
      }
    }
    drawRidge(ctx, plus(rl, [-over, 0]), plus(rr, [over, 0]), lerpColor(roof, colors.ink, 0.22), colors, px);
    const free = stacks === 2 ? [0.32, 0.68] : spots[0] < 0.5 && stacks ? [0.36, 0.95] : stacks ? [0.05, 0.64] : [0.08, 0.92];
    const stream = forkRand(rand);
    if (extra === 'washing') drawWashing(ctx, between(rl, rr, free[0]), between(rl, rr, free[1]), stream, scene.wind, colors, px);
    else drawExtra(ctx, extra, ...between(rl, rr, mix(free[0], free[1], 0.3 + stream() * 0.4)), stream, scene);
    for (let i = 0; i < 2; i++) {
      const own = forkRand(rand);
      if (i < stacks) drawChimney(ctx, ...between(rl, rr, spots[i]), nest, own, scene);
    }
  } else if (kind < 0.9) {
    // The gable faces us, and the ridge runs away from us.
    const half = (0.13 + wide * 0.06) * size;
    const high = (0.17 + steep * 0.13) * size;
    const tip: P = [0, -high];
    const away: P = [depth[0] * 1.35, depth[1] * 1.35];
    const low: P = [side * half * 1.1, 0.012];
    piece(ctx, colors, shade, [[side * half, 0], plus([side * half, 0], away), plus([side * half, 0.6], away), [side * half, 0.6]], gap);
    tiles([tip, plus(tip, away), plus(low, away), low], tip, away, [low[0] - tip[0], low[1] - tip[1]], roof, other);
    drawRidge(ctx, tip, plus(tip, away), lerpColor(roof, colors.ink, 0.22), colors, px);
    const nest = extra === 'nest';
    const stack = rand();
    const own = forkRand(rand);
    const stream = forkRand(rand);
    if (nest || stack < chimneys * 0.8) drawChimney(ctx, ...plus(plus(tip, away, 0.62), [side * half * 0.16, 0.02]), nest, own, scene);
    piece(ctx, colors, wall, [tip, [half, 0], [half, 0.6], [-half, 0.6], [-half, 0]], gap);
    // Timber in the gable, or plain plaster
    const beam = lerpColor(roof, colors.ink, 0.4);
    if (second < 0.45) {
      ctx.lineCap = 'butt';
      line(ctx, beam, 0.0105, [[-half, 0.004], [half, 0.004]]);
      for (const t of [-0.62, 0.62]) line(ctx, beam, 0.0085, [[t * half, 0], [t * half, -high * (1 - Math.abs(t))]]);
      for (const s of [-1, 1]) line(ctx, beam, 0.0085, [[s * half * 0.62, 0], [s * half * 0.28, -high * 0.36]]);
    }
    const lit = lamp();
    const y = -high * 0.3;
    drawWindow(ctx, 0, y, 0.062 * size, 0.082 * size, second < 0.6 ? 'arch' : 'square', lit, rand(), colors, px);
    wallWindows(-half + 0.01, half - 0.01, 0.075);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const barge: P[] = [[-half * 1.1, 0.012], tip, [half * 1.1, 0.012]];
    line(ctx, colors.bg, 0.034, barge);
    line(ctx, lerpColor(roof, colors.ink, 0.22), 0.0205, barge);
    line(ctx, lerpColor(roof, colors.light, 0.35), Math.max(0.004, px * 0.7), barge);
    if (extra !== 'washing' && extra !== 'sweep' && extra !== 'birds') drawExtra(ctx, extra, 0, -high - 0.006, stream, scene);
  } else {
    // A round tower with a pointed hat
    const half = (0.085 + wide * 0.035) * size;
    const high = (0.25 + steep * 0.13) * size;
    piece(ctx, colors, wall, [[-half, 0], [half, 0], [half, 0.6], [-half, 0.6]], gap);
    ctx.fillStyle = withAlpha(colors.ink, 0.16);
    ctx.fillRect(side > 0 ? half * 0.4 : -half, 0, half * 0.6, 0.6);
    const lit = lamp();
    drawWindow(ctx, 0, 0.075, 0.05, 0.085, 'arch', lit, rand(), colors, px);
    const brim = range(-1, 1, 14).map((t): P => [t * half * 1.32, 0.008 + 0.022 * Math.sqrt(Math.max(0, 1 - t * t))]);
    const hat: P[] = [[0, -high], ...[...brim].reverse()];
    line(ctx, colors.bg, gap * 2, [...hat, hat[0], hat[1]]);
    drawTiles(ctx, laid === 'seam' || laid === 'pantile' ? 'beaver' : laid, hat, [-half * 1.4, -high], [half * 2.8, 0], [0, high + 0.04], roof, other, forkRand(rand), colors, px);
    ctx.fillStyle = withAlpha(colors.ink, 0.14);
    ctx.beginPath();
    trace(ctx, [[0, -high], [side * half * 1.32, 0.008], ...brim.filter(([x]) => x * side > half * 0.25).sort((a, b) => (b[0] - a[0]) * side), [side * half * 0.3, 0.028]]);
    ctx.fill();
    drawExtra(ctx, 'vane', 0, -high + 0.004, forkRand(rand), scene);
  }
}

// scheme-mode: semantic — roofs and washing take all colours, bricks the warmest, lit windows the most golden
export const chimneyPotRooftops: PatternGenerator = {
  name: 'chimney-pot-rooftops',
  displayName: 'Chimney Pot Rooftops',
  description:
    'A sea of steep tiled roofs at dusk with brick chimneys, clay pots and drifting smoke, lit attic windows with people inside, aerials, washing lines, a cat on the ridge, a chimney sweep and a heron on its nest. Old town, houses.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const roofSize = getParam(options, paramDefs, 'roofSize');
    const chimneys = getParam(options, paramDefs, 'chimneys');
    const evening = getParam(options, paramDefs, 'evening');
    const granularity = getParam(options, paramDefs, 'granularity');

    const place = forkPlaces(rand);
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const light = byLight[0];
    const ink = byLight[byLight.length - 1];
    const dark = contrastRatio(bg, '#000000') < 4.5;
    const single = fgColors.every((color) => color === fgColors[0]);
    const strong = single ? fgColors : withoutColor(fgColors, dark ? light : ink);
    // The later it gets, the more everything sinks into the colour of the night.
    const night = dark ? bg : single ? fgColors[0] : lerpColor(ink, nearestHue(strong, 225), 0.35);
    const dusk = (color: string, k = 1) => lerpColor(color, night, evening * (dark ? 0.44 : 0.34) * k);
    const haze = lerpColor(bg, nearestHue(strong, 225), 0.4);
    const warm = nearestHue(strong, 14);
    const gold = nearestHue(strong, 46);
    const slate = lerpColor(ink, light, dark ? 0.45 : 0.3);
    const colors: Colors = {
      bg,
      light,
      ink: dark ? lerpColor(bg, '#000000', 0.35) : ink,
      dark,
      roofs: single ? [0.16, 0.36, 0.55].map((k) => dusk(lerpColor(fgColors[0], dark ? bg : light, k), 0.7)) : [...strong, slate, warm].map((color) => dusk(dark ? lerpColor(color, bg, 0.16) : lerpColor(color, light, 0.1))),
      walls: [light, ...(single ? [fgColors[0]] : [warm, gold, nearestHue(strong, 210)])].map((color, i) => dusk(dark ? lerpColor(bg, color, i ? 0.4 : 0.5) : lerpColor(light, color, single ? 0.2 : 0.26), 0.8)),
      brick: dusk(single ? lerpColor(fgColors[0], dark ? bg : light, 0.28) : lerpColor(warm, dark ? bg : light, dark ? 0.24 : 0.1), 0.7),
      clay: single ? [fgColors[0], lerpColor(fgColors[0], light, 0.4)] : [lerpColor(warm, light, 0.24), lerpColor(gold, light, 0.2), lerpColor(warm, ink, 0.2)],
      smoke: dark ? lerpColor(haze, light, 0.6 - evening * 0.12) : lerpColor(light, night, evening * 0.1),
      smokeShade: dark ? lerpColor(haze, light, 0.3) : lerpColor(light, night, 0.22 + evening * 0.14),
      glow: single ? (dark ? fgColors[0] : light) : lerpColor(gold, light, 0.34),
      glass: dark ? lerpColor(bg, nearestHue(strong, 215), 0.3) : single ? fgColors[0] : lerpColor(lerpColor(nearestHue(strong, 215), ink, 0.3), light, 0.16),
      metal: dark ? lerpColor(light, bg, 0.18) : single ? fgColors[0] : ink,
      cloths: strong,
      skins: hasWarmth(fgColors) ? ['#f0c39c', '#d99a6c', '#a9683f', '#7a4527'] : [lerpColor(light, strong[0], 0.2), lerpColor(light, ink, 0.35), lerpColor(light, strong[0], 0.45)],
    };

    const unit = Math.min(width, height) / granularity;
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;
    const px = 1 / unit;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const [shiftX, shiftY, wind, view, start] = rolls(place(0), 5);
    const first = Math.floor(start * EXTRAS.length);
    const scene: Scene = { colors, px, wind: wind < 0.5 ? -1 : 1, depth: [view < 0.5 ? -0.17 : 0.17, -0.085], chimneys, evening };
    const [cellX, cellY] = [CELL_X * roofSize, CELL_Y * roofSize];
    for (let row = Math.floor((-reachY - 0.6 * roofSize) / cellY) - 1; (row - 1) * cellY < reachY + 0.62 * roofSize + 0.3; row++) {
      const houses: House[] = [];
      for (let col = Math.floor((-reachX - 0.6 * roofSize) / cellX) - 2; (col - 1) * cellX < reachX + 0.6 * roofSize; col++) {
        const own = place(1, row, col);
        const [jx, jy] = rolls(own, 2);
        houses.push({
          x: (col + shiftX + (row & 1) * 0.5 + (jx - 0.5) * 0.3) * cellX,
          y: (row + shiftY + (jy - 0.5) * 0.36) * cellY,
          rolls: rolls(own, 8),
          rand: forkRand(own),
          extra: EXTRAS[(((col * 3 + row * 4 + first) % EXTRAS.length) + EXTRAS.length) % EXTRAS.length],
        });
      }
      houses.sort((a, b) => a.y - b.y);
      for (const house of houses) {
        if (Math.abs(house.x) > reachX + 0.62 * roofSize + 0.2 || house.y < -reachY - 0.62 || house.y > reachY + 0.62 * roofSize + 0.35) continue;
        ctx.save();
        ctx.translate(house.x, house.y);
        drawHouse(ctx, house, roofSize, scene);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
