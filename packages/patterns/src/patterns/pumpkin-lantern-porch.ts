import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pumpkinSize', label: 'Pumpkin Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'faces', label: 'Carved Faces (some to all)', min: 0.35, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'glow', label: 'Glow', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
/** Height of one step and distance between two large pumpkins, as shares of the short side. */
const STEP = 0.54;
const PITCH = 0.62;
const TREAD = 0.15;
/** Thickness of a tread's front edge and the shadow line under it. */
const EDGE = 0.032;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;

const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const wrap = (i: number, n: number) => ((i % n) + n) % n;

interface Paint {
  ink: string;
  pale: string;
  /** The dark wood behind everything. */
  dusk: string;
  tread: string;
  lip: string;
  fire: string;
  ember: string;
  leaf: string;
  straw: string;
  skins: string[];
  brights: string[];
  black: string;
  eye: string;
  glow: number;
  /** Pixels in one unit. */
  px: number;
}

function poly(ctx: Ctx, points: readonly Dot[]) {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
}

function fillShape(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  poly(ctx, points);
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.stroke();
}

function disc(ctx: Ctx, x: number, y: number, rx: number, ry: number, color: string, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

function halo(ctx: Ctx, x: number, y: number, rx: number, ry: number, color: string, strength: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(rx, ry);
  const light = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  light.addColorStop(0, withAlpha(color, strength));
  light.addColorStop(0.45, withAlpha(color, strength * 0.42));
  light.addColorStop(1, withAlpha(color, 0));
  ctx.fillStyle = light;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();
}

// ── Carved faces: holes in a face that spans -1 to 1 both ways ──────────────

interface Hole {
  x: number;
  y: number;
  trace: Trace;
}

type Eye = (side: 1 | -1) => Trace;

const triangleEye: Trace = (c) => poly(c, [[0, -0.27], [0.25, 0.17], [-0.25, 0.17]]);

const EYES = {
  triangle: () => triangleEye,
  angry: (s) => (c) => poly(c, [[s * 0.28, -0.24], [s * -0.27, 0.06], [s * -0.1, 0.2], [s * 0.22, 0.14]]),
  round: () => (c) => c.ellipse(0, 0, 0.2, 0.24, 0, 0, TAU),
  happy: () => (c) => {
    c.moveTo(-0.27, 0.12);
    c.quadraticCurveTo(0, -0.46, 0.27, 0.12);
    c.quadraticCurveTo(0, -0.14, -0.27, 0.12);
    c.closePath();
  },
  sleepy: () => (c) => {
    c.moveTo(-0.27, -0.03);
    c.lineTo(0.27, -0.03);
    c.quadraticCurveTo(0.2, 0.24, 0, 0.24);
    c.quadraticCurveTo(-0.2, 0.24, -0.27, -0.03);
    c.closePath();
  },
  star: () => (c) => poly(c, Array.from({ length: 10 }, (_, i): Dot => {
    const a = -Math.PI / 2 + (i / 10) * TAU;
    const d = i % 2 ? 0.13 : 0.3;
    return [Math.cos(a) * d, Math.sin(a) * d];
  })),
  diamond: () => (c) => poly(c, [[0, -0.3], [0.17, 0], [0, 0.3], [-0.17, 0]]),
  cross: () => (c) => poly(c, Array.from({ length: 12 }, (_, i): Dot => {
    const a = Math.PI / 4 + (Math.floor(i / 3) / 4) * TAU;
    const [along, side] = [[0.09, -0.075], [0.3, -0.075], [0.3, 0.075]][i % 3];
    return [Math.cos(a) * along - Math.sin(a) * side, Math.sin(a) * along + Math.cos(a) * side];
  })),
  heart: () => (c) => {
    c.moveTo(0, 0.26);
    c.bezierCurveTo(-0.44, -0.04, -0.22, -0.36, 0, -0.13);
    c.bezierCurveTo(0.22, -0.36, 0.44, -0.04, 0, 0.26);
    c.closePath();
  },
  tall: () => (c) => c.ellipse(0, -0.02, 0.12, 0.32, 0, 0, TAU),
  cat: (s) => (c) => {
    c.moveTo(s * -0.26, 0.12);
    c.quadraticCurveTo(s * -0.06, -0.24, s * 0.3, -0.18);
    c.quadraticCurveTo(s * 0.12, 0.2, s * -0.26, 0.12);
    c.closePath();
  },
  square: () => (c) => poly(c, [[-0.19, -0.2], [0.2, -0.17], [0.18, 0.2], [-0.2, 0.17]]),
  wonky: (s) => (c) => c.ellipse(0, s > 0 ? -0.05 : 0.02, s > 0 ? 0.27 : 0.14, s > 0 ? 0.29 : 0.16, 0, 0, TAU),
  wink: (s) => (s > 0 ? (c) => poly(c, [[-0.26, -0.06], [0.24, -0.14], [0.26, -0.02], [-0.24, 0.07]]) : triangleEye),
} satisfies Record<string, Eye>;

/** A mouth between two bent edges, with teeth left standing. */
function mouth(half: number, y: number, top: number, low: number, upper: readonly number[] = [], lower: readonly number[] = [], tooth = 0.13): Trace {
  const bite = (x: number, teeth: readonly number[]) => (teeth.some((at) => Math.abs(x - at) < 0.085) ? 1 : 0);
  return (c) => {
    const [above, below]: Dot[][] = [[], []];
    const steps = 54;
    for (let i = 0; i <= steps; i++) {
      const x = ((i / steps) * 2 - 1) * half;
      const t = 1 - (x / half) ** 2;
      const [a, b] = [y + top * t, y + low * t];
      const room = (b - a) * 0.62;
      above.push([x, a + bite(x, upper) * Math.min(tooth, room)]);
      below.unshift([x, b - bite(x, lower) * Math.min(tooth, room)]);
    }
    poly(c, [...above, ...below]);
  };
}

const zigzag = (half: number, y: number, bend: number, teeth: number): Trace => (c) => {
  const edge = (shift: number, height: number): Dot[] => Array.from({ length: teeth * 2 + 1 }, (_, i) => {
    const x = ((i / (teeth * 2)) * 2 - 1) * half;
    const end = i === 0 || i === teeth * 2;
    return [x, y + bend * (1 - (x / half) ** 2) + (end ? 0 : shift) + (i % 2 ? height : -height) * (end ? 0 : 1)];
  });
  poly(c, [...edge(-0.08, 0.075), ...edge(0.1, 0.075).reverse()]);
};

const MOUTHS: Record<string, Trace> = {
  grin: mouth(0.78, 0.18, 0.2, 0.56, [-0.32, 0.26], [0.02]),
  toothy: mouth(0.86, 0.2, 0.12, 0.54, [-0.45, -0.1, 0.25, 0.55], [-0.28, 0.08, 0.42]),
  zigzag: zigzag(0.8, 0.34, 0.2, 5),
  ooh: (c) => c.ellipse(0, 0.46, 0.2, 0.26, 0, 0, TAU),
  stitched: (c) => {
    poly(c, [[-0.74, 0.36], [0.74, 0.36], [0.72, 0.46], [-0.72, 0.46]]);
    for (const x of [-0.52, -0.26, 0, 0.26, 0.52]) poly(c, [[x - 0.045, 0.25], [x + 0.045, 0.25], [x + 0.045, 0.57], [x - 0.045, 0.57]]);
  },
  smirk: (c) => {
    c.moveTo(-0.55, 0.5);
    c.quadraticCurveTo(0.2, 0.6, 0.74, 0.08);
    c.quadraticCurveTo(0.5, 0.78, -0.12, 0.74);
    c.quadraticCurveTo(-0.45, 0.7, -0.55, 0.5);
    c.closePath();
  },
  gloomy: mouth(0.62, 0.68, -0.36, -0.08, [], [-0.2, 0.2]),
  wave: (c) => {
    const edge = (dy: number): Dot[] => Array.from({ length: 25 }, (_, i) => {
      const x = (i / 24) * 1.5 - 0.75;
      return [x, 0.42 + 0.1 * Math.sin(x * 8.6) + dy * Math.sqrt(1 - (x / 0.76) ** 2)];
    });
    poly(c, [...edge(-0.09), ...edge(0.09).reverse()]);
  },
  laugh: mouth(0.7, 0.14, 0.02, 0.64, [0], [], 0.17),
  buck: mouth(0.6, 0.26, 0.1, 0.42, [-0.09, 0.09], [], 0.16),
  whistle: (c) => c.ellipse(0.14, 0.44, 0.13, 0.12, 0, 0, TAU),
  cat: (c) => {
    c.moveTo(-0.5, 0.26);
    c.quadraticCurveTo(-0.26, 0.6, 0, 0.32);
    c.quadraticCurveTo(0.26, 0.6, 0.5, 0.26);
    c.quadraticCurveTo(0.34, 0.82, 0, 0.5);
    c.quadraticCurveTo(-0.34, 0.82, -0.5, 0.26);
    c.closePath();
  },
  wide: mouth(0.92, 0.06, 0.34, 0.6, [-0.5, 0.5], [-0.16, 0.16]),
  crescent: mouth(0.84, 0.1, 0.4, 0.64),
  bars: mouth(0.7, 0.42, -0.12, 0.2, [-0.42, 0, 0.42], [-0.21, 0.21], 0.1),
};

const NOSES: Record<string, Trace> = {
  triangle: (c) => poly(c, [[0, -0.12], [0.11, 0.09], [-0.11, 0.09]]),
  down: (c) => poly(c, [[0, 0.11], [0.12, -0.07], [-0.12, -0.07]]),
  dots: (c) => {
    c.ellipse(-0.075, 0.02, 0.042, 0.055, 0, 0, TAU);
    c.closePath();
    c.moveTo(0.117, 0.02);
    c.ellipse(0.075, 0.02, 0.042, 0.055, 0, 0, TAU);
  },
  round: (c) => c.ellipse(0, 0.02, 0.08, 0.07, 0, 0, TAU),
};

const FACES: readonly [keyof typeof EYES, string, string][] = [
  ['triangle', 'triangle', 'grin'], ['angry', 'down', 'toothy'], ['round', '', 'ooh'], ['happy', 'round', 'laugh'],
  ['sleepy', 'round', 'wave'], ['star', 'triangle', 'crescent'], ['diamond', 'down', 'zigzag'], ['cross', '', 'stitched'],
  ['heart', 'round', 'buck'], ['tall', 'dots', 'gloomy'], ['cat', 'down', 'cat'], ['square', 'triangle', 'bars'],
  ['wonky', 'round', 'whistle'], ['wink', 'triangle', 'smirk'], ['angry', 'triangle', 'zigzag'], ['round', 'triangle', 'wide'],
  ['tall', 'round', 'laugh'], ['cat', '', 'crescent'],
];

const faceHoles = ([eye, nose, lips]: (typeof FACES)[number]): Hole[] => [
  ...([-1, 1] as const).map((side) => ({ x: side * 0.44, y: -0.36, trace: EYES[eye](side) })),
  ...(nose ? [{ x: 0, y: -0.02, trace: NOSES[nose] }] : []),
  { x: 0, y: 0, trace: MOUTHS[lips] },
];

// ── Pumpkins ────────────────────────────────────────────────────────────────

interface Build {
  /** Height for a width of 2. */
  h: number;
  ribs: number;
  warts: boolean;
}

const BUILDS: readonly Build[] = [
  { h: 1.62, ribs: 7, warts: false },
  { h: 2.05, ribs: 6, warts: false },
  { h: 1.2, ribs: 9, warts: false },
  { h: 1.56, ribs: 7, warts: true },
  { h: 1.78, ribs: 5, warts: false },
];

/** One pumpkin that stands on (0, 0) and is 2 wide. */
function drawPumpkin(ctx: Ctx, build: Build, skin: string, face: (typeof FACES)[number] | null, paint: Paint, rand: Rand, r: number) {
  const { ink, pale, fire, ember, glow, px } = paint;
  const { h, ribs, warts } = build;
  const [stemLean, stemLong, curl, flicker] = rolls(rand, 4);
  const dark = lerpColor(skin, ink, 0.5);
  const cy = -h / 2;
  const fine = r * px > 26;
  const hair = Math.max(0.016, 0.8 / (r * px));

  // Ribs from the sides to the middle.
  const order = Array.from({ length: ribs }, (_, i) => (i / (ribs - 1)) * 2 - 1).sort((a, b) => Math.abs(b) - Math.abs(a));
  const lobe = (at: number) => {
    const turn = at * 1.22;
    return { x: Math.sin(turn) * 0.69, rx: 0.19 + 0.16 * Math.cos(turn) + 0.35 / ribs, ry: (h / 2) * (0.9 + 0.1 * Math.cos(turn)), light: Math.cos(turn) };
  };
  if (glow > 0) for (const at of [-1, 1]) {
    // Neighbours light the sides.
    const { x, rx, ry } = lobe(at);
    disc(ctx, x + at * 0.022, cy, rx, ry * 0.99, lerpColor(skin, ember, 0.75));
  }
  for (const at of order) {
    const { x, rx, ry, light } = lobe(at);
    disc(ctx, x, cy, rx, ry, dark);
    disc(ctx, x - at * 0.012, cy, rx - 0.03, ry - 0.022, lerpColor(dark, skin, 0.22 + 0.78 * light));
    if (fine) disc(ctx, x - 0.02 - at * 0.05, cy - ry * 0.42, rx * 0.34, ry * 0.36, withAlpha(lerpColor(skin, pale, 0.55), 0.3 * light));
  }
  // The underside falls into shadow.
  ctx.save();
  ctx.beginPath();
  for (const at of order) {
    const { x, rx, ry } = lobe(at);
    ctx.moveTo(x + rx, cy);
    ctx.ellipse(x, cy, rx, ry, 0, 0, TAU);
  }
  ctx.clip();
  disc(ctx, 0, cy + h * 0.68, 1.4, h * 0.3, withAlpha(ink, 0.24));
  if (warts) {
    for (let i = 0; i < 26; i++) {
      const [a, b, size] = rolls(rand, 3);
      const [x, y, s] = [(a * 2 - 1) * 0.92, cy + (b - 0.5) * h * 0.9, 0.025 + size * 0.045];
      if (face && Math.abs(x) < 0.76 && Math.abs(y - cy) < h * 0.36) continue;
      disc(ctx, x + 0.012, y + 0.014, s, s * 0.85, dark);
      disc(ctx, x, y, s * 0.86, s * 0.72, lerpColor(skin, pale, 0.3));
    }
  }
  ctx.restore();

  // Stem, and sometimes a curly tendril.
  const top = -h * 0.965;
  const bend = (stemLean - 0.5) * 0.7;
  const tall = 0.2 + stemLong * 0.16;
  const stem = lerpColor(paint.leaf, ink, 0.25);
  disc(ctx, 0, top + 0.055, 0.25, 0.075, dark);
  if (curl < 0.5 && fine) {
    const s = bend > 0 ? -1 : 1;
    ctx.strokeStyle = paint.leaf;
    ctx.lineWidth = 0.035;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, top);
    ctx.bezierCurveTo(s * 0.2, top - 0.3, s * 0.5, top - 0.02, s * 0.42, top - 0.17);
    ctx.bezierCurveTo(s * 0.36, top - 0.27, s * 0.62, top - 0.3, s * 0.66, top - 0.13);
    ctx.stroke();
  }
  ctx.fillStyle = stem;
  ctx.beginPath();
  ctx.moveTo(-0.17, top + 0.07);
  ctx.quadraticCurveTo(-0.06, top - tall * 0.3, bend - 0.1, top - tall);
  ctx.lineTo(bend + 0.09, top - tall - 0.04);
  ctx.quadraticCurveTo(0.1, top - tall * 0.3, 0.19, top + 0.07);
  ctx.quadraticCurveTo(0, top + 0.12, -0.17, top + 0.07);
  ctx.fill();
  disc(ctx, bend - 0.004, top - tall - 0.02, 0.095, 0.045, lerpColor(stem, pale, 0.35), -0.2);
  if (fine) line(ctx, lerpColor(stem, pale, 0.3), hair, [[-0.05, top + 0.05], [bend * 0.4 - 0.02, top - tall * 0.5], [bend - 0.03, top - tall + 0.02]]);

  if (!face) return;
  const [fw, fh] = [0.72, h * 0.35];
  ctx.save();
  ctx.translate(0, cy + h * 0.03);
  ctx.scale(fw, fh);
  halo(ctx, 0, 0.05, 1.5, 1.5, ember, 0.26 * glow);
  const holes = faceHoles(face);
  const wall = lerpColor(lerpColor(skin, ember, 0.35), ink, 0.26);
  for (const { x, y, trace } of holes) {
    ctx.save();
    ctx.translate(x, y);
    // Cut edge, thick inner wall, then the bright room behind it.
    ctx.beginPath();
    trace(ctx);
    ctx.strokeStyle = lerpColor(skin, ink, 0.68);
    ctx.lineWidth = 0.08;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.fillStyle = wall;
    ctx.fill();
    ctx.clip();
    ctx.translate(-x * 0.17, x === 0 && y === 0 ? -0.075 : 0.085);
    ctx.beginPath();
    trace(ctx);
    ctx.fillStyle = lerpColor(ember, fire, 0.4 + 0.6 * glow);
    ctx.fill();
    ctx.clip();
    halo(ctx, -x, 0.3 - y, 1.2, 1.15, lerpColor(fire, pale, 0.8), 1);
    if (fine) {
      // Candle flame inside.
      ctx.fillStyle = lerpColor(fire, pale, 0.85);
      ctx.beginPath();
      ctx.moveTo(-x - 0.1, 0.62 - y);
      ctx.quadraticCurveTo(-x - 0.16, 0.34 - y, -x + (flicker - 0.5) * 0.12, 0.04 - y);
      ctx.quadraticCurveTo(-x + 0.17, 0.34 - y, -x + 0.1, 0.62 - y);
      ctx.fill();
    }
    ctx.restore();
  }
  ctx.restore();
}

// ── Company ─────────────────────────────────────────────────────────────────

/** Everything here stands on (0, 0). `lit` is the side the nearest lantern is on. */
type Figure = (ctx: Ctx, paint: Paint, rand: Rand, lit: 1 | -1) => void;

/** Draw a dark figure with a warm rim on its lit side. */
function rimmed(ctx: Ctx, paint: Paint, lit: number, body: (color: string, main: boolean) => void) {
  ctx.save();
  ctx.translate(lit * 0.0055, -0.003);
  body(lerpColor(paint.black, paint.ember, 0.35 + 0.6 * paint.glow), false);
  ctx.restore();
  body(paint.black, true);
}

const cat: Figure = (ctx, paint, rand, lit) => {
  const [pose, look, size] = rolls(rand, 3);
  const s = 0.94 + size * 0.2;
  ctx.save();
  ctx.scale(lit * s, s);
  rimmed(ctx, paint, 1, (color, main) => {
    ctx.fillStyle = color;
    const head = (x: number, y: number) => {
      ctx.beginPath();
      ctx.ellipse(x, y, 0.053, 0.045, 0, 0, TAU);
      poly(ctx, [[x - 0.051, y - 0.008], [x - 0.049, y - 0.078], [x - 0.008, y - 0.038]]);
      poly(ctx, [[x + 0.051, y - 0.008], [x + 0.049, y - 0.078], [x + 0.008, y - 0.038]]);
      ctx.fill();
      if (!main) return;
      for (const e of [-0.02, 0.022]) {
        disc(ctx, x + e, y - 0.002, 0.0125, 0.0135, paint.eye);
        disc(ctx, x + e + (look - 0.4) * 0.006, y - 0.002, 0.0038, 0.0115, paint.black);
      }
      fillShape(ctx, paint.ember, [[x - 0.005, y + 0.013], [x + 0.007, y + 0.013], [x + 0.001, y + 0.02]]);
      ctx.fillStyle = color;
    };
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';
    ctx.lineWidth = 0.027;
    ctx.beginPath();
    if (pose < 0.55) {
      ctx.moveTo(-0.05, -0.02);
      ctx.bezierCurveTo(-0.17, 0, -0.16, -0.14, -0.105, -0.17);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-0.078, 0);
      ctx.bezierCurveTo(-0.11, -0.08, -0.06, -0.15, -0.012, -0.21);
      ctx.lineTo(0.052, -0.21);
      ctx.bezierCurveTo(0.055, -0.13, 0.06, -0.08, 0.062, 0);
      ctx.closePath();
      ctx.fill();
      head(0.024, -0.225);
    } else {
      // Arched back, tail straight up.
      ctx.moveTo(-0.115, -0.13);
      ctx.bezierCurveTo(-0.155, -0.18, -0.12, -0.27, -0.15, -0.31);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-0.13, 0);
      ctx.bezierCurveTo(-0.14, -0.08, -0.15, -0.14, -0.09, -0.175);
      ctx.bezierCurveTo(-0.03, -0.23, 0.05, -0.2, 0.1, -0.15);
      ctx.lineTo(0.098, 0);
      ctx.lineTo(0.068, 0);
      ctx.lineTo(0.06, -0.085);
      ctx.quadraticCurveTo(-0.01, -0.13, -0.078, -0.08);
      ctx.lineTo(-0.098, 0);
      ctx.closePath();
      ctx.fill();
      head(0.125, -0.17);
    }
  });
  ctx.restore();
};

const crow: Figure = (ctx, paint, rand, lit) => {
  const [caw, size] = rolls(rand, 2);
  const s = 0.84 + size * 0.2;
  ctx.save();
  ctx.scale(lit * s, s);
  line(ctx, paint.black, 0.008, [[-0.005, -0.06], [0.004, 0]]);
  line(ctx, paint.black, 0.008, [[0.02, -0.06], [0.03, 0]]);
  rimmed(ctx, paint, 1, (color, main) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(-0.165, -0.03);
    ctx.bezierCurveTo(-0.1, -0.12, -0.03, -0.18, 0.025, -0.185);
    ctx.bezierCurveTo(0.04, -0.235, 0.1, -0.235, 0.112, -0.19);
    ctx.bezierCurveTo(0.12, -0.11, 0.075, -0.04, 0.005, -0.045);
    ctx.bezierCurveTo(-0.05, -0.05, -0.09, -0.04, -0.165, -0.03);
    ctx.fill();
    const open = caw < 0.45 ? 0.016 : 0.003;
    fillShape(ctx, main ? lerpColor(paint.black, paint.pale, 0.3) : color, [[0.105, -0.208], [0.175, -0.19 - open], [0.108, -0.186]]);
    fillShape(ctx, main ? lerpColor(paint.black, paint.pale, 0.18) : color, [[0.108, -0.188], [0.165, -0.182 + open], [0.106, -0.172]]);
    if (!main) return;
    disc(ctx, 0.079, -0.199, 0.0105, 0.0105, paint.eye);
    disc(ctx, 0.081, -0.199, 0.005, 0.005, paint.black);
    for (const k of [0, 1, 2]) line(ctx, lerpColor(paint.black, paint.pale, 0.24), 0.005, [[0.02 - k * 0.012, -0.12 + k * 0.022], [-0.05 - k * 0.012, -0.085 + k * 0.014], [-0.115 - k * 0.008, -0.045 + k * 0.004]]);
  });
  ctx.restore();
};

const candles: Figure = (ctx, paint, rand) => {
  const count = 2 + Math.floor(rand() * 2);
  const wax = lerpColor(paint.pale, paint.ember, 0.14);
  for (let i = 0; i < count; i++) {
    const [tall, wide, lean, color] = rolls(rand, 4);
    const [w, h] = [0.038 + wide * 0.014, 0.07 + tall * 0.12];
    const x = (i - (count - 1) / 2) * 0.062;
    const tone = color < 0.4 ? contrastingColor(paint.dusk, [lerpColor(paint.brights[Math.floor(color * 2.5 * paint.brights.length)], paint.pale, 0.25), wax], 2) : wax;
    halo(ctx, x, -h - 0.03, 0.17, 0.17, paint.ember, 0.5 * paint.glow);
    ctx.fillStyle = tone;
    ctx.beginPath();
    ctx.roundRect(x - w / 2, -h, w, h, [w * 0.2, w * 0.2, 0.004, 0.004]);
    ctx.fill();
    ctx.fillStyle = withAlpha(paint.ink, 0.22);
    ctx.fillRect(x + w * 0.2, -h + 0.01, w * 0.3, h - 0.01);
    for (const [dx, long] of [[-0.36, 0.45], [0.05, 0.28], [0.32, 0.6]]) line(ctx, lerpColor(tone, paint.pale, 0.4), w * 0.22, [[x + dx * w, -h + 0.004], [x + dx * w, -h + h * long * 0.7]]);
    disc(ctx, x, -h, w * 0.5, w * 0.16, lerpColor(tone, paint.fire, 0.6));
    line(ctx, paint.ink, 0.005, [[x, -h], [x, -h - 0.014]]);
    const sway = (lean - 0.5) * 0.016;
    for (const [size, tint] of [[1, paint.ember], [0.62, lerpColor(paint.fire, paint.pale, 0.6)]] as const) {
      ctx.fillStyle = tint;
      ctx.beginPath();
      ctx.moveTo(x, -h - 0.008);
      ctx.bezierCurveTo(x - 0.022 * size, -h - 0.02 * size, x - 0.01 * size, -h - 0.04 * size, x + sway, -h - 0.066 * size);
      ctx.bezierCurveTo(x + 0.014 * size, -h - 0.04 * size, x + 0.022 * size, -h - 0.02 * size, x, -h - 0.008);
      ctx.fill();
    }
  }
};

const gourds: Figure = (ctx, paint, rand) => {
  for (const [x, s] of [[-0.052, 0.95], [0.055, 0.78]]) {
    const [tone, tilt] = rolls(rand, 2);
    const color = paint.skins[Math.floor(tone * paint.skins.length)];
    const stripe = contrastingColor(color, [paint.leaf, paint.pale, paint.ink], 1.4);
    ctx.save();
    ctx.translate(x, 0);
    ctx.scale(s, s);
    ctx.rotate((tilt - 0.5) * 0.4);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(-0.08, 0, -0.07, -0.085, -0.03, -0.1);
    ctx.bezierCurveTo(-0.012, -0.12, -0.03, -0.17, 0.012, -0.185);
    ctx.bezierCurveTo(0.04, -0.17, 0.012, -0.125, 0.03, -0.1);
    ctx.bezierCurveTo(0.07, -0.085, 0.08, 0, 0, 0);
    ctx.fill();
    for (const k of [-0.55, 0, 0.55]) line(ctx, stripe, 0.009, [[k * 0.03, -0.1], [k * 0.095, -0.05], [k * 0.055, -0.008]]);
    line(ctx, paint.leaf, 0.014, [[0.012, -0.182], [0.026, -0.215]]);
    ctx.restore();
  }
};

/** `null` is a small pumpkin. */
const GUESTS: readonly (Figure | null)[] = [cat, candles, null, crow, gourds, null, candles, null, cat, gourds, null];

function drawHay(ctx: Ctx, w: number, h: number, paint: Paint, rand: Rand) {
  const { straw, ink, pale } = paint;
  const [dark, light] = [lerpColor(straw, ink, 0.42), lerpColor(straw, pale, 0.35)];
  ctx.fillStyle = dark;
  ctx.beginPath();
  ctx.roundRect(-w / 2, -h, w, h, 0.018);
  ctx.fill();
  ctx.fillStyle = straw;
  ctx.beginPath();
  ctx.roundRect(-w / 2, -h, w, h * 0.9, 0.018);
  ctx.fill();
  const strands = paint.px > 120 ? 58 : 20;
  for (let i = 0; i < strands; i++) {
    const [a, b, long, tilt, tone] = rolls(rand, 5);
    const [x, y] = [(a - 0.5) * w * 0.94, -h * (0.04 + b * 0.95)];
    const l = 0.03 + long * 0.06;
    line(ctx, tone < 0.5 ? dark : light, 0.0055, [[x - l / 2, y + (tilt - 0.5) * 0.022], [x + l / 2, y - (tilt - 0.5) * 0.022]]);
  }
  for (const s of [-1, 1]) {
    for (let i = 0; i < 5; i++) {
      const [b, long, tilt] = rolls(rand, 3);
      const y = -h * (0.1 + b * 0.8);
      line(ctx, straw, 0.0065, [[(s * w) / 2 - s * 0.01, y], [(s * w) / 2 + s * (0.012 + long * 0.028), y + (tilt - 0.5) * 0.04]]);
    }
    line(ctx, paint.black, 0.009, [[s * w * 0.24, -h - 0.002], [s * w * 0.25, -0.004]], 'butt');
  }
}

function drawHat(ctx: Ctx, color: string, band: string, paint: Paint) {
  const dark = lerpColor(color, paint.ink, 0.45);
  disc(ctx, 0, 0, 0.62, 0.13, dark);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(-0.33, -0.03);
  ctx.quadraticCurveTo(-0.13, -0.45, -0.05, -0.72);
  ctx.quadraticCurveTo(0.05, -0.95, 0.4, -0.82);
  ctx.quadraticCurveTo(0.2, -0.72, 0.19, -0.55);
  ctx.quadraticCurveTo(0.22, -0.3, 0.34, -0.03);
  ctx.quadraticCurveTo(0, 0.09, -0.33, -0.03);
  ctx.fill();
  ctx.fillStyle = band;
  ctx.beginPath();
  ctx.moveTo(-0.33, -0.03);
  ctx.lineTo(-0.27, -0.16);
  ctx.quadraticCurveTo(0, -0.06, 0.28, -0.16);
  ctx.lineTo(0.34, -0.03);
  ctx.quadraticCurveTo(0, 0.09, -0.33, -0.03);
  ctx.fill();
  ctx.strokeStyle = contrastingColor(band, [paint.pale, paint.ink], 2);
  ctx.lineWidth = 0.035;
  ctx.strokeRect(-0.07, -0.105, 0.14, 0.115);
}

function drawBat(ctx: Ctx, color: string, eye: string, flap: number) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const s of [-1, 1]) {
    const lift = (flap - 0.5) * 0.5;
    ctx.moveTo(0, -0.1);
    ctx.quadraticCurveTo(s * 0.35, -0.42 - lift, s * 1, -0.3 - lift);
    ctx.quadraticCurveTo(s * 0.86, -0.05 - lift * 0.5, s * 0.88, 0.16);
    ctx.quadraticCurveTo(s * 0.68, -0.02, s * 0.55, 0.2);
    ctx.quadraticCurveTo(s * 0.4, 0.02, s * 0.2, 0.24);
    ctx.lineTo(0, 0.18);
    ctx.closePath();
  }
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(0, 0.03, 0.14, 0.23, 0, 0, TAU);
  poly(ctx, [[-0.12, -0.08], [-0.13, -0.32], [-0.01, -0.17]]);
  poly(ctx, [[0.12, -0.08], [0.13, -0.32], [0.01, -0.17]]);
  ctx.fill();
  for (const s of [-1, 1]) disc(ctx, s * 0.055, -0.07, 0.028, 0.034, eye);
}

/** A web in the corner under a step. It opens to the right and down. */
function drawWeb(ctx: Ctx, color: string, width: number) {
  const threads = [0, 0.32, 0.62, 0.94, 1.27, Math.PI / 2];
  const reach = [1, 0.92, 1.02, 0.9, 0.98, 0.86];
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.beginPath();
  threads.forEach((a, i) => {
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(a) * reach[i], Math.sin(a) * reach[i]);
  });
  for (const d of [0.24, 0.42, 0.6, 0.78]) {
    for (let i = 0; i < threads.length; i++) {
      const [x, y] = [Math.cos(threads[i]) * reach[i] * d, Math.sin(threads[i]) * reach[i] * d];
      if (i === 0) ctx.moveTo(x, y);
      else {
        const middle = (threads[i] + threads[i - 1]) / 2;
        ctx.quadraticCurveTo(Math.cos(middle) * d * 0.8, Math.sin(middle) * d * 0.8, x, y);
      }
    }
  }
  ctx.stroke();
}

function drawLeaf(ctx: Ctx, color: string, vein: string, kind: number) {
  ctx.fillStyle = color;
  ctx.beginPath();
  if (kind < 0.55) {
    // Maple
    const tips: Dot[] = [[0, -1], [0.2, -0.45], [0.75, -0.62], [0.5, -0.12], [0.95, 0.2], [0.35, 0.25], [0.4, 0.62], [0, 0.42]];
    poly(ctx, [...tips, ...tips.slice(1, -1).reverse().map(([x, y]): Dot => [-x, y])]);
  } else {
    ctx.moveTo(0, -1);
    ctx.bezierCurveTo(0.75, -0.5, 0.6, 0.4, 0, 0.6);
    ctx.bezierCurveTo(-0.6, 0.4, -0.75, -0.5, 0, -1);
  }
  ctx.fill();
  line(ctx, vein, 0.09, [[0, -0.7], [0, 0.95]]);
}

// scheme-mode: semantic — dark wood from the darkest colours, the nearest orange and gold for pumpkins and light
export const pumpkinLanternPorch: PatternGenerator = {
  name: 'pumpkin-lantern-porch',
  displayName: 'Pumpkin Lantern Porch',
  description:
    'Carved pumpkins on porch steps and hay bales, each with its own grin and lit from inside, with candles, bats, crows, autumn leaves, spider webs and a black cat. Halloween, jack-o\'-lantern, October night.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pumpkinSize = getParam(options, paramDefs, 'pumpkinSize');
    const faces = getParam(options, paramDefs, 'faces');
    const glow = getParam(options, paramDefs, 'glow');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    // ── Colours
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = visible.length > 0 ? visible : fgColors;
    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const colors = withoutColor(pool, ink);
    const plum = nearestHue(colors, 285);
    const dusk = night ? lerpColor(ink, plum, 0.2) : lerpColor(ink, plum, colors[0] === ink ? 0 : 0.3);
    const orange = nearestHue(colors, 18);
    const gold = nearestHue(colors, 46);
    const warm = lerpColor(orange, gold, 0.3);
    const flesh = contrastRatio(warm, dusk) >= 2.1 && contrastRatio(warm, pale) >= 1.25 ? lerpColor(warm, ink, 0.06) : lerpColor(dusk, pale, 0.4);
    const own = (color: string) => (contrastRatio(color, dusk) >= 2.1 && contrastRatio(color, pale) >= 1.12 ? color : lerpColor(dusk, color === ink ? pale : lerpColor(color, pale, 0.5), 0.5));
    const paint: Paint = {
      ink,
      pale,
      dusk,
      tread: lerpColor(dusk, lerpColor(orange, pale, 0.35), 0.3),
      lip: lerpColor(dusk, lerpColor(orange, pale, 0.35), 0.46),
      fire: contrastRatio(gold, dusk) >= 2.4 ? lerpColor(gold, pale, 0.45) : pale,
      ember: contrastRatio(gold, dusk) >= 1.8 ? lerpColor(gold, orange, 0.2) : lerpColor(dusk, pale, 0.75),
      leaf: own(nearestHue(colors, 125)),
      straw: lerpColor(own(gold), flesh, 0.12),
      skins: [flesh, own(orange), flesh, lerpColor(own(gold), flesh, 0.35), lerpColor(pale, flesh, 0.2), flesh, own(nearestHue(withoutColor(colors, orange), 130))],
      brights: colors,
      black: lerpColor(dusk, night ? bg : '#000000', night ? 0.75 : 0.62),
      eye: lerpColor(contrastRatio(gold, dusk) >= 2 ? gold : pale, pale, 0.25),
      glow,
      px: Math.min(width, height) / granularity,
    };
    const unit = paint.px;
    const tiny = unit < 150;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [liftRoll, deckRoll] = rolls(place(0), 2);
    const lift = (liftRoll - 0.5) * 0.24 + 0.27;
    const deck = Math.floor(deckRoll * FACES.length);
    const rowOf = (y: number) => (y - lift) / STEP;

    for (let row = Math.floor(rowOf(-halfY)); row <= Math.ceil(rowOf(halfY + 0.55)); row++) {
      const base = lift + row * STEP;
      const [shift, boards] = rolls(place(1, row), 2);

      // ── The riser behind this step, then its tread
      const back = base - TREAD * 0.5;
      const under = back - STEP + TREAD + EDGE;
      const wall = lerpColor(dusk, plum, wrap(row, 2) * 0.1);
      ctx.fillStyle = wall;
      ctx.fillRect(-halfX - 0.1, under, halfX * 2 + 0.2, back - under + 0.01);
      const seam = lerpColor(wall, paint.black, 0.6);
      const plank = 0.21;
      const seams: Dot[] = [];
      for (let i = Math.floor(-halfX / plank) - 1; i * plank < halfX + plank; i++) seams.push([(i + boards) * plank, 0]);
      for (const [x] of seams) line(ctx, seam, Math.max(0.006, 1 / unit), [[x, under], [x, back]], 'butt');
      ctx.fillStyle = withAlpha(paint.black, 0.55);
      ctx.fillRect(-halfX - 0.1, under, halfX * 2 + 0.2, 0.034);
      ctx.fillStyle = paint.tread;
      ctx.fillRect(-halfX - 0.1, back, halfX * 2 + 0.2, TREAD);
      for (const k of [0.36, 0.7]) line(ctx, lerpColor(paint.tread, dusk, 0.5), Math.max(0.004, 0.8 / unit), [[-halfX - 0.1, back + TREAD * k], [halfX + 0.1, back + TREAD * k]], 'butt');
      ctx.fillStyle = paint.lip;
      ctx.fillRect(-halfX - 0.1, back + TREAD, halfX * 2 + 0.2, 0.02);
      ctx.fillStyle = paint.black;
      ctx.fillRect(-halfX - 0.1, back + TREAD + 0.02, halfX * 2 + 0.2, 0.012);

      // ── Who stands where
      interface Seat {
        i: number;
        x: number;
        r: number;
        lifted: number;
        carved: boolean;
        face: (typeof FACES)[number];
        build: Build;
        skin: string;
        hat: boolean;
        own: Rand;
        tone: number;
      }
      const seats: Seat[] = [];
      for (let i = Math.floor(-halfX / PITCH - shift) - 2; i <= Math.ceil(halfX / PITCH - shift) + 1; i++) {
        const stream = place(2, row, i);
        const [dx, size, shape, skin, carve, hay, hat, tone] = rolls(stream, 8);
        const build = BUILDS[Math.floor(shape * BUILDS.length)];
        const r = pumpkinSize * (0.165 + size * 0.06) * (build.h > 1.9 ? 0.86 : build.h < 1.3 ? 1.12 : 1);
        const lifted = hay < 0.34 && r * build.h < 0.36 ? 0.1 + hay * 0.12 : 0;
        seats.push({
          i,
          x: (i + shift + (dx - 0.5) * 0.18) * PITCH,
          r,
          lifted,
          carved: carve < faces || (carve > 0.97 && wrap(i, 3) === 0),
          // Neighbours are far apart in the deck, so no face comes twice in view.
          face: FACES[wrap(deck + i * 5 + row * 7, FACES.length)],
          build,
          skin: paint.skins[Math.floor(skin * paint.skins.length)],
          hat: hat < 0.16,
          own: stream,
          tone,
        });
      }
      const shown = ({ x }: { x: number }, margin: number) => Math.abs(x) < halfX + margin;

      // ── Light on the wood
      for (const seat of seats) {
        if (!seat.carved || !shown(seat, 0.6)) continue;
        const y = base - seat.lifted - seat.r * 0.8;
        halo(ctx, seat.x, y, 0.44, 0.4, paint.ember, 0.62 * glow);
        ctx.save();
        ctx.beginPath();
        ctx.rect(-halfX - 0.1, back, halfX * 2 + 0.2, TREAD + 0.02);
        ctx.clip();
        halo(ctx, seat.x, base + 0.025, 0.44, 0.14, paint.fire, 0.8 * glow);
        ctx.restore();
      }

      // ── Webs and bats on the riser
      for (const seat of seats) {
        const [web, side, bat, by, flap, size] = rolls(place(3, row, seat.i), 6);
        const x = seat.x + PITCH / 2;
        const top = under;
        if (web < 0.42 && shown({ x }, 0.3)) {
          const post = seams.reduce((best, [at]) => (Math.abs(at - x) < Math.abs(best - x) ? at : best), x + 9);
          ctx.save();
          ctx.translate(post, top);
          const s = 0.15 + size * 0.05;
          ctx.scale(side < 0.5 ? s : -s, s);
          drawWeb(ctx, withAlpha(lerpColor(dusk, pale, 0.75), 0.85), Math.max(0.022, 0.9 / (unit * s)));
          ctx.restore();
        } else if (bat < 0.8 && shown({ x }, 0.2)) {
          ctx.save();
          ctx.translate(x + (side - 0.5) * 0.2, top + 0.06 + by * 0.07);
          ctx.rotate((flap - 0.5) * 0.5);
          const s = 0.07 + size * 0.035;
          ctx.scale(s, s);
          drawBat(ctx, paint.black, paint.eye, flap);
          ctx.restore();
        }
      }

      // ── Hay, pumpkins and company
      for (const seat of seats) {
        if (seat.lifted > 0 && shown(seat, 0.4)) {
          ctx.save();
          ctx.translate(seat.x, base - 0.02);
          drawHay(ctx, Math.max(0.36, seat.r * 2.05), seat.lifted + 0.02, paint, place(4, row, seat.i));
          ctx.restore();
        }
      }
      for (const seat of seats) {
        if (!shown(seat, 0.35)) continue;
        const { x, r, build, lifted } = seat;
        ctx.save();
        ctx.translate(x, base - lifted - (lifted ? 0.012 : 0));
        disc(ctx, 0, -0.004, r * 0.95, r * 0.12, withAlpha(paint.black, 0.55));
        ctx.scale(r, r);
        drawPumpkin(ctx, build, seat.skin, seat.carved ? seat.face : null, paint, seat.own, r);
        if (seat.hat) {
          ctx.translate(0.05, -build.h * 0.93);
          ctx.rotate((seat.tone - 0.5) * 0.4);
          ctx.scale(1.02, 1.02);
          const cloth = contrastingColor(paint.dusk, [plum, ...paint.brights, pale], 1.5);
          drawHat(ctx, cloth, contrastingColor(cloth, [gold, pale, ink], 1.5), paint);
        }
        ctx.restore();
      }
      for (const [k, seat] of seats.entries()) {
        const next = seats[k + 1];
        if (!next) break;
        const stream = place(5, row, seat.i);
        const [kind, size, tone, dx, shape] = rolls(stream, 5);
        const [from, to] = [seat.x + seat.r * 0.9, next.x - next.r * 0.9];
        const x = (from + to) / 2 + (dx - 0.5) * 0.04;
        if (!shown({ x }, 0.25)) continue;
        const lit = (seat.carved === next.carved ? dx < 0.5 : seat.carved) ? -1 : 1;
        ctx.save();
        ctx.translate(x, base + 0.034);
        const fit = Math.min(1.12, 0.72 + Math.max(0, to - from) * 1.5);
        ctx.scale(fit, fit);
        const guest = GUESTS[wrap(seat.i * 4 + row * 5 + Math.floor(kind * 2), GUESTS.length)];
        if (guest) guest(ctx, paint, stream, lit);
        else {
          const r = 0.075 + size * 0.025;
          ctx.scale(r, r);
          drawPumpkin(ctx, BUILDS[Math.floor(shape * BUILDS.length)], paint.skins[Math.floor(tone * paint.skins.length)], size < 0.6 ? FACES[wrap(deck + seat.i * 5 + row * 7 + 9, FACES.length)] : null, paint, stream, r);
        }
        ctx.restore();
      }

      // ── Leaves on the tread
      if (tiny) continue;
      const pitch = 0.15;
      for (let i = Math.floor(-halfX / pitch) - 1; i * pitch < halfX + pitch; i++) {
        const [there, dx, dy, turn, tone, kind, size] = rolls(place(6, row, i), 7);
        if (there > 0.62) continue;
        ctx.save();
        ctx.translate((i + dx) * pitch, base + 0.022 + dy * 0.048);
        ctx.scale(1, 0.62);
        ctx.rotate(turn * TAU);
        const s = 0.02 + size * 0.014;
        ctx.scale(s, s);
        const color = [flesh, own(orange), own(gold), own(nearestHue(colors, 0))][Math.floor(tone * 4)];
        drawLeaf(ctx, color, lerpColor(color, ink, 0.45), kind);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
