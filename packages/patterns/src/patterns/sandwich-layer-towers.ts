import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHsl,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'layerHeight', label: 'Layer Height (thin to thick)', min: 0.8, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'fillings', label: 'Fillings between the Bread', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'climbers', label: 'Climbers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;

type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (c: Ctx) => void;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

function fill(ctx: Ctx, color: string, trace: Trace) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx);
  ctx.fill();
}
function stroke(ctx: Ctx, color: string, width: number, trace: Trace) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  trace(ctx);
  ctx.stroke();
}
const oval = (x: number, y: number, rx: number, ry = rx, turn = 0): Trace => (c) => {
  c.moveTo(x + rx * Math.cos(turn), y + rx * Math.sin(turn));
  c.ellipse(x, y, rx, ry, turn, 0, TAU);
};
const slab = (x: number, y: number, w: number, h: number, r: number): Trace => (c) => c.roundRect(x, y, w, h, r);
/** Segments with 2, 4 or 6 numbers: a line, a quadratic or a cubic curve. */
const path = (start: Dot, ...segments: readonly (readonly number[])[]): Trace => (c) => {
  c.moveTo(...start);
  for (const s of segments) {
    if (s.length === 6) c.bezierCurveTo(s[0], s[1], s[2], s[3], s[4], s[5]);
    else if (s.length === 4) c.quadraticCurveTo(s[0], s[1], s[2], s[3]);
    else c.lineTo(s[0], s[1]);
  }
};
const closed = (...args: Parameters<typeof path>): Trace => (c) => {
  path(...args)(c);
  c.closePath();
};
function at(ctx: Ctx, x: number, y: number, turn: number, size: number, draw: () => void, flip = 1) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size * flip, size);
  draw();
  ctx.restore();
}
function within(ctx: Ctx, trace: Trace, draw: () => void) {
  ctx.save();
  ctx.beginPath();
  trace(ctx);
  ctx.clip();
  draw();
  ctx.restore();
}

// ── Colour ──────────────────────────────────────────────────────────────────

/** Lightest, darkest and the hues between. With one hue or none, `role` answers with a tone instead. */
function readPalette(bg: string, fgColors: readonly string[]) {
  const all = [bg, ...fgColors];
  const depth = (color: string) => contrastRatio(color, '#000000');
  const dark = all.reduce((best, color) => (depth(color) < depth(best) ? color : best));
  const light = all.reduce((best, color) => (depth(color) > depth(best) ? color : best));
  const hues = withoutColor(withoutColor(all, dark), light);
  const strong = hues.map((color) => hexToRgb(color)).filter((rgb) => Math.max(...rgb) - Math.min(...rgb) >= 40).map((rgb) => rgbToHsl(...rgb).h);
  const single = strong.length === 0 || strong.every((h) => Math.abs(((h - strong[0] + 540) % 360) - 180) < 28);
  const night = depth(bg) < 4.5;
  /** Colour nearest to a hue, or the tone from 0 (lightest) to 1 (darkest) */
  const role = (hue: number, tone: number) => (single ? lerpColor(light, dark, night ? tone * 0.86 : tone) : nearestHue(hues, hue));
  const pit = lerpColor(dark, '#000000', 0.25);
  /** Shade of a colour. Black keeps a hue rich; a single hue goes to its own dark end. */
  const deep = (color: string, share: number) => (single ? lerpColor(color, pit, Math.min(1, share * 1.15)) : lerpColor(color, '#000000', share));
  const white = lerpColor(light, '#ffffff', 0.45);
  const pale = (color: string, share: number) => lerpColor(color, white, share);
  return { dark, light, hues, single, night, role, deep, pale, white, shadow: lerpColor(dark, '#000000', 0.5) };
}
type Palette = ReturnType<typeof readPalette>;

interface Colors extends Palette {
  crust: string;
  crumb: string;
  rye: string;
  green: string;
  leaf: string;
  red: string;
  gold: string;
  pink: string;
  violet: string;
  orange: string;
  brown: string;
  brights: string[];
  skins: string[];
}

// ── One layer, seen on the cut side ─────────────────────────────────────────

interface Layer {
  /** Point of the layer: k runs from -1 (left) to 1 (right), v from 0 (below) to 1 (above) */
  at: (k: number, v: number) => Dot;
  tall: number;
  half: number;
  px: number;
  rand: Rand;
}
type Filling = (ctx: Ctx, l: Layer, c: Colors) => void;

const edge = (l: Layer, from: number, to: number, v: number, steps = 14): Dot[] => Array.from({ length: steps + 1 }, (_, i) => l.at(mix(from, to, i / steps), v));

/** A slab with soft ends */
function band(l: Layer, from = -1, to = 1, low = 0, high = 1, bulge = 0.03): Trace {
  const round = Math.min(0.06, (to - from) * 0.12);
  return (c) => {
    const up = edge(l, from + round, to - round, high);
    const down = edge(l, to - round, from + round, low);
    c.moveTo(...up[0]);
    up.forEach((dot) => c.lineTo(...dot));
    c.bezierCurveTo(...l.at(to + bulge, high), ...l.at(to + bulge, low), ...down[0]);
    down.forEach((dot) => c.lineTo(...dot));
    c.bezierCurveTo(...l.at(from - bulge, low), ...l.at(from - bulge, high), ...up[0]);
    c.closePath();
  };
}
const line = (l: Layer, from: number, to: number, v: number): Trace => (c) => edge(l, from, to, v).forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));

const bread = (dark: boolean): Filling => (ctx, l, c) => {
  const [crust, crumb] = dark ? [c.deep(c.rye, 0.34), c.rye] : [c.crust, c.crumb];
  fill(ctx, c.deep(crust, 0.16), band(l, -1, 1, 0, 1, 0.05));
  fill(ctx, crust, band(l, -1, 1, 0.12, 1, 0.05));
  fill(ctx, crumb, band(l, -0.945, 0.945, 0.16, 0.86, 0.03));
  if (l.tall < l.px * 9) return;
  const spots = rolls(l.rand, 48);
  within(ctx, band(l, -0.93, 0.93, 0.2, 0.82, 0.02), () => {
    for (let i = 0; i < 16; i++) {
      const [x, y] = l.at(spots[i] * 1.8 - 0.9, 0.24 + spots[i + 16] * 0.54);
      const s = l.tall * (0.03 + spots[i + 32] * 0.06);
      fill(ctx, dark ? (i % 3 ? c.pale(crumb, 0.62) : c.deep(crumb, 0.42)) : c.deep(crumb, 0.15), oval(x, y, s * 1.7, s, spots[i] * 2 - 1));
    }
  });
  stroke(ctx, c.pale(crust, 0.4), Math.max(l.tall * 0.035, l.px * 0.7), line(l, -0.8, -0.2, 0.94));
};

const lettuce: Filling = (ctx, l, c) => {
  const spots = rolls(l.rand, 40);
  const frill = (color: string, count: number, top: number, low: number, far: number, seed: number) => {
    fill(ctx, color, (p) => {
      const up = edge(l, -far, far, top);
      p.moveTo(...up[0]);
      up.forEach((dot) => p.lineTo(...dot));
      for (let i = 0; i < count; i++) {
        const [a, b] = [far - (i / count) * 2 * far, far - ((i + 1) / count) * 2 * far];
        const drop = low - 0.75 * spots[(i + seed) % 40];
        p.bezierCurveTo(...l.at(a + 0.05, drop), ...l.at(b - 0.05, drop), ...l.at(b, low + 0.5));
      }
      p.closePath();
    });
  };
  frill(c.deep(c.leaf, 0.26), 8, 0.9, -0.35, 1.09, 0);
  frill(c.leaf, 10, 1, 0.0, 1.12, 11);
  if (l.tall < l.px * 5) return;
  frill(c.pale(c.leaf, 0.36), 9, 1, 0.42, 1.06, 23);
  stroke(ctx, c.pale(c.leaf, 0.6), Math.max(l.tall * 0.05, l.px * 0.7), (p) => {
    for (let i = 0; i < 9; i++) {
      const k = -0.92 + i * 0.23;
      p.moveTo(...l.at(k, 0.96));
      p.quadraticCurveTo(...l.at(k + 0.03, 0.5), ...l.at(k + 0.07 * (spots[i] - 0.5), 0.1));
    }
  });
};

/** Thin slice that hangs over the edge: a corner, or long melted tongues */
const cheese = (melted: boolean): Filling => (ctx, l, c) => {
  const spots = rolls(l.rand, 14);
  const color = melted ? c.orange : c.gold;
  const hang = (): Trace => (p) => {
    const up = edge(l, -1.05, 1.05, 1);
    p.moveTo(...up[0]);
    up.forEach((dot) => p.lineTo(...dot));
    p.lineTo(...l.at(1.05, 0));
    if (melted) {
      const n = 5;
      for (let i = 0; i < n; i++) {
        const [a, b] = [1.02 - (i / n) * 2.04, 1.02 - ((i + 1) / n) * 2.04];
        const [m, w, drop] = [mix(a, b, 0.35 + spots[i] * 0.3), 0.055 + spots[i + 5] * 0.05, -1.2 - spots[i + 9] * 3];
        p.bezierCurveTo(...l.at(mix(a, m, 0.6), 0), ...l.at(m + w, 0), ...l.at(m + w, drop * 0.6));
        p.bezierCurveTo(...l.at(m + w, drop * 1.15), ...l.at(m - w, drop * 1.15), ...l.at(m - w, drop * 0.6));
        p.bezierCurveTo(...l.at(m - w, 0), ...l.at(mix(b, m, 0.6), 0), ...l.at(b, 0));
      }
    } else {
      const m = (spots[0] - 0.5) * 0.7;
      p.lineTo(...l.at(m + 0.62, 0));
      p.quadraticCurveTo(...l.at(m + 0.03, -3.2), ...l.at(m, -3.2));
      p.quadraticCurveTo(...l.at(m - 0.03, -3.2), ...l.at(m - 0.62, 0));
    }
    p.lineTo(...l.at(-1.05, 0));
    p.closePath();
  };
  ctx.save();
  ctx.translate(0, l.tall * 0.4);
  fill(ctx, withAlpha(c.shadow, 0.22), hang());
  ctx.restore();
  fill(ctx, color, hang());
  if (l.tall < l.px * 2.5) return;
  if (!melted) {
    const m = (spots[0] - 0.5) * 0.7;
    for (const [k, v, s] of [[m - 0.06, -1.3, 0.62], [m + 0.2, -0.5, 0.4], [m - 0.26, -0.35, 0.34]]) {
      const [x, y] = l.at(k, v);
      fill(ctx, c.deep(color, 0.3), oval(x, y, l.tall * s, l.tall * s * 0.8));
      fill(ctx, c.deep(color, 0.14), oval(x + l.tall * s * 0.18, y + l.tall * s * 0.2, l.tall * s * 0.76, l.tall * s * 0.58));
    }
  }
  stroke(ctx, c.pale(color, 0.55), Math.max(l.tall * 0.16, l.px * 0.7), line(l, -0.98, 0.98, 0.8));
};

const tomato: Filling = (ctx, l, c) => {
  const spots = rolls(l.rand, 6);
  const cuts = [-1.03, -0.36 + (spots[0] - 0.5) * 0.24, 0.32 + (spots[1] - 0.5) * 0.24, 1.03];
  for (let i = 0; i < 3; i++) {
    const [a, b] = [cuts[i] + 0.012, cuts[i + 1] - 0.012];
    fill(ctx, c.red, band(l, a, b, 0, 1, 0.04));
    if (l.tall < l.px * 5) continue;
    fill(ctx, c.pale(c.red, 0.2), band(l, a + 0.045, b - 0.045, 0.16, 0.84, 0.03));
    for (let k = 0; k < 3; k++) {
      const m = mix(a, b, 0.22 + k * 0.28);
      const [x, y] = l.at(m, 0.5);
      fill(ctx, c.pale(c.orange, 0.42), oval(x, y, l.half * 0.068, l.tall * 0.24));
      for (const d of [-0.026, 0.026]) fill(ctx, c.pale(c.gold, 0.4), oval(...l.at(m + d, 0.44 + d * 4), l.half * 0.013, l.tall * 0.1));
    }
    stroke(ctx, c.pale(c.red, 0.6), Math.max(l.tall * 0.06, l.px * 0.7), line(l, a + 0.06, a + 0.24, 0.9));
  }
};

const egg: Filling = (ctx, l, c) => {
  const spots = rolls(l.rand, 8);
  const n = 4;
  for (let i = 0; i < n; i++) {
    const m = -0.76 + i * 0.507 + (spots[i] - 0.5) * 0.08;
    const [x, y] = l.at(m, 0.52);
    const [rx, ry] = [l.half * 0.27, l.tall * 0.62];
    fill(ctx, c.deep(c.white, 0.18), oval(x, y + l.tall * 0.05, rx, ry));
    fill(ctx, c.white, oval(x, y - l.tall * 0.03, rx * 0.97, ry * 0.93));
    fill(ctx, c.deep(c.gold, 0.1), oval(x, y, rx * 0.56, ry * 0.62));
    fill(ctx, c.pale(c.gold, 0.18), oval(x - rx * 0.05, y - ry * 0.07, rx * 0.46, ry * 0.46));
    if (spots[i + 4] < 0.4) fill(ctx, c.pale(c.gold, 0.08), (p) => {
      // Soft yolk that runs
      const w = l.half * 0.045;
      const drop = l.tall * (1 + spots[i] * 0.9);
      p.roundRect(x + rx * 0.1 - w, y, w * 2, drop, w);
    });
  }
};

const rounds = (kind: 'cucumber' | 'pickle' | 'salami' | 'olive' | 'onion' | 'avocado' | 'radish'): Filling => (ctx, l, c) => {
  const [n, size] = { cucumber: [6, 0.21], pickle: [5, 0.23], salami: [5, 0.27], olive: [8, 0.115], onion: [6, 0.21], avocado: [5, 0.24], radish: [7, 0.16] }[kind] as [number, number];
  const spots = rolls(l.rand, n * 3);
  const [outer, inner] = {
    cucumber: [c.deep(c.green, 0.24), c.pale(c.leaf, 0.72)],
    pickle: [c.deep(c.leaf, 0.42), lerpColor(c.leaf, c.gold, 0.35)],
    salami: [c.deep(c.red, 0.4), c.deep(c.red, 0.16)],
    olive: [c.deep(c.dark, 0.05), lerpColor(c.green, c.dark, 0.45)],
    onion: [c.violet, c.pale(c.violet, 0.8)],
    avocado: [c.deep(c.green, 0.4), c.pale(c.leaf, 0.42)],
    radish: [lerpColor(c.red, c.violet, 0.4), c.white],
  }[kind];
  const far = 1.05 - size * 0.8;
  for (let i = 0; i < n; i++) {
    const m = mix(-far, far, i / (n - 1)) + (spots[i] - 0.5) * 0.05;
    const [x, y] = l.at(m, 0.5 + (spots[i + n] - 0.5) * 0.2);
    const [rx, ry] = [l.half * size, l.tall * 0.62];
    const turn = (spots[i + n * 2] - 0.5) * 0.22;
    fill(ctx, withAlpha(c.shadow, 0.24), oval(x + rx * 0.06, y + ry * 0.22, rx, ry, turn));
    fill(ctx, outer, oval(x, y, rx, ry, turn));
    fill(ctx, inner, oval(x, y - ry * 0.05, rx * (kind === 'avocado' ? 0.9 : 0.87), ry * (kind === 'salami' ? 0.86 : 0.74), turn));
    if (l.tall < l.px * 6) continue;
    if (kind === 'cucumber' || kind === 'pickle') {
      for (let k = -2; k <= 2; k++) fill(ctx, c.deep(inner, 0.2), oval(x + k * rx * 0.24, y + (k % 2) * ry * 0.12, rx * 0.075, ry * 0.12));
      stroke(ctx, c.pale(inner, 0.6), l.px * 0.8, oval(x, y - ry * 0.05, rx * 0.64, ry * 0.46, turn));
    } else if (kind === 'salami') {
      for (let k = 0; k < 7; k++) fill(ctx, c.pale(c.red, 0.74), oval(x + Math.cos(k * 2.4 + i) * rx * (0.25 + 0.08 * k), y + Math.sin(k * 2.4 + i) * ry * (0.2 + 0.07 * k), rx * 0.085, ry * 0.12));
    } else if (kind === 'olive') {
      fill(ctx, c.red, oval(x, y - ry * 0.05, rx * 0.42, ry * 0.36));
    } else if (kind === 'onion') {
      stroke(ctx, c.violet, Math.max(l.tall * 0.07, l.px * 0.8), oval(x, y - ry * 0.03, rx * 0.6, ry * 0.48, turn));
      fill(ctx, c.deep(inner, 0.12), oval(x, y, rx * 0.34, ry * 0.26, turn));
    } else if (kind === 'avocado') {
      fill(ctx, c.pale(c.gold, 0.5), oval(x + rx * 0.06, y + ry * 0.1, rx * 0.62, ry * 0.42, turn));
    }
  }
};

const ham: Filling = (ctx, l, c) => {
  const spots = rolls(l.rand, 12);
  for (let j = 0; j < 3; j++) {
    const [low, high] = [j / 3 - 0.06, (j + 1) / 3 + 0.1];
    const [a, b] = [-1.04 + (j % 2 ? 0.02 : 0.16 * spots[j]), 1.04 - (j % 2 ? 0.16 * spots[j + 3] : 0.02)];
    fill(ctx, c.deep(c.pink, 0.26), band(l, a, b, low, high, 0.07));
    fill(ctx, j % 2 ? c.pink : c.pale(c.pink, 0.22), band(l, a + 0.01, b - 0.01, low + 0.1, high, 0.06));
    if (l.tall > l.px * 6) stroke(ctx, c.pale(c.pink, 0.72), Math.max(l.tall * 0.05, l.px * 0.7), line(l, a + 0.03, b - 0.03, high - 0.07));
  }
  // The lowest slice hangs over in broad waves
  const hem = (color: string, low: number, shift: number) =>
    fill(ctx, color, (p) => {
      p.moveTo(...l.at(-1.02, 0.34));
      edge(l, -1.02, 1.02, 0.34).forEach((dot) => p.lineTo(...dot));
      for (let i = 0; i < 4; i++) {
        const [a, b] = [1.02 - i * 0.51, 1.02 - (i + 1) * 0.51];
        const drop = low - 0.3 * spots[i + shift];
        p.bezierCurveTo(...l.at(a - 0.1, drop), ...l.at(b + 0.1, drop), ...l.at(b, 0.06));
      }
      p.closePath();
    });
  hem(c.deep(c.pink, 0.22), -0.42, 4);
  hem(c.pale(c.pink, 0.1), -0.2, 4);
};

const bacon: Filling = (ctx, l, c) => {
  const [phase] = rolls(l.rand, 1);
  const wave = (v: number, k: number) => v + 0.34 * Math.sin(k * 11 + phase * TAU);
  const strip = (low: number, high: number): Trace => (p) => {
    for (let i = 0; i <= 40; i++) p.lineTo(...l.at(-1.08 + i * 0.054, wave(high, -1.08 + i * 0.054)));
    for (let i = 40; i >= 0; i--) p.lineTo(...l.at(-1.08 + i * 0.054, wave(low, -1.08 + i * 0.054)));
    p.closePath();
  };
  const meat = lerpColor(c.red, c.brown, 0.42);
  fill(ctx, c.deep(meat, 0.24), strip(-0.1, 0.96));
  fill(ctx, meat, strip(0.06, 0.96));
  fill(ctx, c.pale(c.pink, 0.62), strip(0.62, 0.8));
  fill(ctx, c.pale(c.pink, 0.42), strip(0.26, 0.4));
};

const sauce = (tone: 'white' | 'gold' | 'red'): Filling => (ctx, l, c) => {
  const color = tone === 'white' ? c.pale(c.crumb, 0.5) : tone === 'gold' ? c.gold : c.red;
  const spots = rolls(l.rand, 10);
  fill(ctx, color, band(l, -1.0, 1.0, -0.1, 1, 0.03));
  for (let i = 0; i < 4; i++) {
    const [x, y] = l.at(-0.75 + i * 0.5 + (spots[i] - 0.5) * 0.3, 0.6);
    const w = l.half * (0.035 + spots[i + 4] * 0.03);
    const long = l.tall * (1.2 + spots[(i + 7) % 10] * 2.6);
    fill(ctx, color, slab(x - w, y, w * 2, long, w));
    fill(ctx, c.pale(color, 0.62), oval(x - w * 0.3, y + long - w * 1.2, w * 0.24, w * 0.5));
  }
};

const sprouts: Filling = (ctx, l, c) => {
  const spots = rolls(l.rand, 90);
  fill(ctx, c.deep(c.leaf, 0.3), band(l, -1, 1, 0.05, 0.9, 0.04));
  const n = l.tall < l.px * 8 ? 12 : 26;
  ctx.lineCap = 'round';
  for (let i = 0; i < n; i++) {
    const [a, b, d] = [spots[i] * 2 - 1, spots[i + 30], spots[i + 60]];
    stroke(ctx, i % 3 ? c.pale(c.leaf, 0.66) : c.pale(c.gold, 0.5), Math.max(l.tall * 0.075, l.px), path(l.at(a * 1.02, b), [...l.at(a + 0.1, d * 1.4 - 0.2), ...l.at(a + (d - 0.5) * 0.5, b * 0.8 - 0.1)]));
  }
  for (let i = 0; i < 9; i++) fill(ctx, c.leaf, oval(...l.at(spots[i + 40] * 2.1 - 1.05, spots[i + 50] * 0.9 - 0.1), l.tall * 0.2, l.tall * 0.12, spots[i] * 3));
};

const carrots: Filling = (ctx, l, c) => {
  const spots = rolls(l.rand, 90);
  fill(ctx, c.deep(c.orange, 0.3), band(l, -0.98, 0.98, 0.05, 0.9, 0.03));
  ctx.lineCap = 'round';
  const n = l.tall < l.px * 8 ? 10 : 24;
  for (let i = 0; i < n; i++) {
    const [x, y] = l.at(spots[i] * 1.96 - 0.98, spots[i + 30]);
    const [dx, dy] = [l.half * 0.1, l.tall * (spots[i + 60] - 0.5) * 0.7];
    stroke(ctx, i % 3 ? c.orange : c.pale(c.orange, 0.34), Math.max(l.tall * 0.12, l.px), path([x - dx, y - dy], [x + dx, y + dy]));
  }
};

const patty: Filling = (ctx, l, c) => {
  const spots = rolls(l.rand, 40);
  const color = lerpColor(c.brown, c.red, 0.12);
  fill(ctx, c.deep(color, 0.3), band(l, -1.04, 1.04, -0.04, 1, 0.09));
  fill(ctx, color, band(l, -1.02, 1.02, 0.14, 1, 0.08));
  if (l.tall > l.px * 6) for (let i = 0; i < 18; i++) fill(ctx, i % 2 ? c.deep(color, 0.24) : lerpColor(color, c.gold, 0.32), oval(...l.at(spots[i] * 1.9 - 0.95, 0.2 + spots[i + 20] * 0.66), l.half * 0.04, l.tall * 0.09, spots[i] * 3));
};

/** What goes between the bread: draw, thickness, and whether it is a thin extra */
const FILLINGS: readonly { draw: Filling; tall: number }[] = [
  { draw: lettuce, tall: 0.04 },
  { draw: tomato, tall: 0.048 },
  { draw: cheese(false), tall: 0.017 },
  { draw: ham, tall: 0.05 },
  { draw: rounds('cucumber'), tall: 0.034 },
  { draw: egg, tall: 0.05 },
  { draw: rounds('onion'), tall: 0.032 },
  { draw: cheese(true), tall: 0.018 },
  { draw: rounds('salami'), tall: 0.034 },
  { draw: rounds('avocado'), tall: 0.04 },
  { draw: bacon, tall: 0.034 },
  { draw: carrots, tall: 0.036 },
  { draw: patty, tall: 0.062 },
  { draw: rounds('radish'), tall: 0.03 },
  { draw: sprouts, tall: 0.042 },
  { draw: rounds('olive'), tall: 0.03 },
  { draw: rounds('pickle'), tall: 0.034 },
];
const SAUCES = [sauce('white'), sauce('gold'), sauce('red')];

// ── Climbers, about 1 tall ──────────────────────────────────────────────────

interface Person {
  skin: string;
  top: string;
  legs: string;
  helmet: string;
  pack: string;
  dark: string;
  halo: string;
}
type Part = { limb: readonly Dot[]; wide: number; color: string } | { shape: Trace; color: string };

function paintPerson(ctx: Ctx, parts: readonly Part[], halo: string) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const outline of [true, false]) {
    for (const part of parts) {
      const color = outline ? halo : part.color;
      if ('limb' in part) stroke(ctx, color, part.wide + (outline ? 0.07 : 0), (c) => part.limb.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))));
      else {
        if (outline) stroke(ctx, color, 0.07, part.shape);
        fill(ctx, color, part.shape);
      }
    }
  }
}

/** Seen from behind, on the face of the sandwich; the rope runs straight up from the belt. */
const climbing = (p: Person, reach: number): Part[] => [
  { limb: [[-0.08, 0.1], [-0.24, 0.2 - reach * 0.08], [-0.18, 0.44 - reach * 0.12]], wide: 0.12, color: p.legs },
  { limb: [[0.08, 0.1], [0.27, 0.12 + reach * 0.06], [0.2, 0.4 + reach * 0.06]], wide: 0.12, color: p.legs },
  { limb: [[-0.21, 0.44 - reach * 0.12], [-0.12, 0.46 - reach * 0.12]], wide: 0.09, color: p.dark },
  { limb: [[0.17, 0.42 + reach * 0.06], [0.26, 0.42 + reach * 0.06]], wide: 0.09, color: p.dark },
  { limb: [[-0.12, -0.2], [-0.29, -0.32], [-0.23, -0.54 - reach * 0.08]], wide: 0.095, color: p.top },
  { limb: [[0.12, -0.2], [0.3, -0.24], [0.28, -0.46 + reach * 0.06]], wide: 0.095, color: p.top },
  { shape: oval(-0.23, -0.58 - reach * 0.08, 0.055), color: p.skin },
  { shape: oval(0.28, -0.5 + reach * 0.06, 0.055), color: p.skin },
  { shape: slab(-0.16, -0.26, 0.32, 0.42, 0.1), color: p.top },
  { shape: slab(-0.115, -0.21, 0.23, 0.27, 0.07), color: p.pack },
  { limb: [[-0.14, 0.11], [0.14, 0.11]], wide: 0.05, color: p.dark },
  { shape: oval(0, -0.37, 0.11, 0.12), color: p.skin },
  { shape: closed([-0.15, -0.38], [-0.16, -0.6, 0.16, -0.6, 0.15, -0.38], [0, -0.33, -0.15, -0.38]), color: p.helmet },
];
/** Side view, feet against the wall on the right, hands on the rope */
const abseiling = (p: Person): Part[] => [
  { limb: [[-0.12, 0.08], [0.12, -0.04], [0.36, 0.06]], wide: 0.12, color: lerpColor(p.legs, p.dark, 0.3) },
  { limb: [[0.37, 0.02], [0.37, 0.12]], wide: 0.09, color: p.dark },
  { limb: [[-0.14, 0.1], [0.1, 0.16], [0.36, 0.3]], wide: 0.12, color: p.legs },
  { limb: [[0.37, 0.26], [0.37, 0.36]], wide: 0.09, color: p.dark },
  { limb: [[-0.24, -0.22], [-0.1, -0.1], [0.0, -0.36]], wide: 0.09, color: lerpColor(p.top, p.dark, 0.25) },
  { shape: closed([-0.36, -0.28], [-0.4, -0.02, -0.28, 0.16, -0.14, 0.18], [0.0, 0.16, -0.02, 0.02, -0.06, -0.06], [-0.1, -0.24, -0.16, -0.34, -0.24, -0.34], [-0.32, -0.36, -0.36, -0.28]), color: p.top },
  { shape: slab(-0.48, -0.26, 0.16, 0.3, 0.07), color: p.pack },
  { limb: [[-0.24, -0.2], [-0.3, 0.02], [-0.06, 0.06]], wide: 0.09, color: p.top },
  { shape: oval(-0.04, 0.06, 0.05), color: p.skin },
  { shape: oval(0.0, -0.4, 0.05), color: p.skin },
  { shape: oval(-0.2, -0.46, 0.12, 0.13), color: p.skin },
  { shape: closed([-0.35, -0.44], [-0.38, -0.68, -0.08, -0.7, -0.06, -0.5], [-0.2, -0.48, -0.35, -0.44]), color: p.helmet },
];
/** On the summit with one arm up */
const cheering = (p: Person): Part[] => [
  { limb: [[-0.06, -0.38], [-0.1, -0.05]], wide: 0.13, color: p.legs },
  { limb: [[0.06, -0.38], [0.12, -0.05]], wide: 0.13, color: p.legs },
  { limb: [[-0.11, -0.03], [-0.04, -0.03]], wide: 0.09, color: p.dark },
  { limb: [[0.12, -0.03], [0.2, -0.03]], wide: 0.09, color: p.dark },
  { limb: [[-0.12, -0.7], [-0.26, -0.86], [-0.2, -1.04]], wide: 0.09, color: p.top },
  { limb: [[0.12, -0.7], [0.28, -0.62], [0.36, -0.76]], wide: 0.09, color: p.top },
  { shape: slab(-0.15, -0.78, 0.3, 0.44, 0.1), color: p.top },
  { limb: [[-0.13, -0.38], [0.13, -0.38]], wide: 0.05, color: p.dark },
  { shape: oval(-0.2, -1.08, 0.055), color: p.skin },
  { shape: oval(0.37, -0.8, 0.055), color: p.skin },
  { shape: oval(0, -0.92, 0.12, 0.13), color: p.skin },
  { shape: oval(0.05, -0.92, 0.016, 0.022), color: p.dark },
  { shape: oval(-0.05, -0.92, 0.016, 0.022), color: p.dark },
  { shape: closed([-0.16, -0.94], [-0.18, -1.16, 0.18, -1.16, 0.16, -0.94], [0, -1.0, -0.16, -0.94]), color: p.helmet },
];
/** Hanging below a pulley with both hands, legs in front */
const gliding = (p: Person): Part[] => [
  { limb: [[-0.04, 0.4], [0.16, 0.5], [0.34, 0.42]], wide: 0.12, color: lerpColor(p.legs, p.dark, 0.25) },
  { limb: [[-0.06, 0.42], [0.1, 0.58], [0.3, 0.6]], wide: 0.12, color: p.legs },
  { limb: [[0.35, 0.36], [0.38, 0.46]], wide: 0.09, color: p.dark },
  { limb: [[0.31, 0.54], [0.34, 0.64]], wide: 0.09, color: p.dark },
  { limb: [[-0.06, 0.18], [-0.12, 0.0], [-0.02, -0.12]], wide: 0.09, color: p.top },
  { shape: slab(-0.17, 0.1, 0.27, 0.38, 0.1), color: p.top },
  { limb: [[0.03, 0.18], [0.1, 0.02], [0.04, -0.12]], wide: 0.09, color: p.top },
  { shape: oval(0.01, -0.13, 0.055), color: p.skin },
  { shape: oval(0.02, 0.0, 0.115, 0.125), color: p.skin },
  { shape: oval(0.09, 0.0, 0.016, 0.022), color: p.dark },
  { shape: closed([-0.13, 0.0], [-0.16, -0.22, 0.17, -0.22, 0.16, -0.03], [0.02, -0.06, -0.13, 0.0]), color: p.helmet },
];

// scheme-mode: semantic — bg sky, bread and fillings by hue, cloths, jars and climbers' clothes from all fgColors
export const sandwichLayerTowers: PatternGenerator = {
  name: 'sandwich-layer-towers',
  displayName: 'Sandwich Layer Towers',
  description:
    'Sky-high club sandwiches cut open: toast, rye, ruffled lettuce, melting cheese, tomato, egg, cucumber, ham and bacon in leaning stripes, held by olive picks, while tiny climbers scale them with ropes. Playful food illustration.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const layerHeight = getParam(options, paramDefs, 'layerHeight');
    const fillings = getParam(options, paramDefs, 'fillings');
    const climbers = getParam(options, paramDefs, 'climbers');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    const palette = readPalette(bg, fgColors);
    const { light, dark, role, deep, pale, single, night, white, shadow } = palette;
    const [gold, red] = [role(44, 0.24), role(4, 0.66)];
    const brown = single ? lerpColor(light, dark, 0.7) : deep(lerpColor(red, gold, 0.42), 0.5);
    const green = role(135, 0.6);
    const colors: Colors = {
      ...palette,
      crust: single ? lerpColor(light, dark, 0.5) : lerpColor(gold, brown, 0.42),
      crumb: single ? lerpColor(light, dark, 0.05) : pale(gold, 0.72),
      rye: single ? lerpColor(light, dark, 0.8) : lerpColor(brown, gold, 0.12),
      green,
      leaf: single ? lerpColor(light, dark, 0.44) : lerpColor(green, gold, 0.3),
      red,
      gold,
      pink: single ? lerpColor(light, dark, 0.3) : pale(red, 0.36),
      violet: role(300, 0.74),
      orange: single ? lerpColor(light, dark, 0.34) : lerpColor(gold, red, 0.38),
      brown,
      brights: single ? [0.85, 0.6, 0.42].map((t) => lerpColor(light, dark, t)) : withoutColor([role(4, 0), role(212, 0), role(140, 0), role(300, 0), role(44, 0)], bg),
      skins: hasWarmth(fgColors) ? ['#f0c39c', '#d99a6c', '#a9683f', '#7a4527'] : [pale(light, 0.1), lerpColor(light, dark, 0.35), lerpColor(light, dark, 0.6)],
    };

    const { width, height } = enterVisibleFrame(ctx, options);
    const unit = Math.min(width, height) / granularity;
    const px = 1 / unit;
    const [wide, tall] = [width / unit, height / unit];
    const rows = Math.max(1, Math.round(tall / 1.22));
    const rowTall = tall / rows;
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';

    const drawCloud = (x: number, y: number, s: number, color: string) => {
      fill(ctx, color, (p) => {
        p.roundRect(x - s, y - s * 0.13, s * 2, s * 0.26, s * 0.13);
        for (const [dx, dy, r] of [[-0.42, -0.14, 0.27], [0.06, -0.26, 0.38], [0.5, -0.1, 0.23]]) {
          p.moveTo(x + dx * s + r * s, y + dy * s);
          p.arc(x + dx * s, y + dy * s, r * s, 0, TAU);
        }
      });
    };

    const dress = (own: Rand, behind: string): Person => {
      const [a, b, d, e, f] = rolls(own, 5);
      const skin = pick(colors.skins, a);
      const top = contrastingColor(skin, [pick(colors.brights, b), white, dark], 1.6);
      return {
        skin,
        top,
        legs: contrastingColor(skin, [contrastingColor(top, [pick(colors.brights, d), dark, white], 1.3), dark, white], 1.6),
        helmet: contrastingColor(skin, [contrastingColor(top, [pick(colors.brights, e), gold, white], 1.25), dark], 1.4),
        pack: contrastingColor(top, [pick(colors.brights, f), white, dark], 1.4),
        dark: lerpColor(dark, '#000000', 0.2),
        halo: behind,
      };
    };
    const person = (x: number, y: number, size: number, own: Rand, pose: (p: Person) => Part[], flip = 1) =>
      at(ctx, x, y, 0, size, () => paintPerson(ctx, pose(dress(own, white)), white), flip);
    const rope = (points: Trace, color: string) => {
      ctx.lineCap = 'round';
      stroke(ctx, withAlpha(deep(dark, 0.2), 0.55), Math.max(0.009, px * 1.7), points);
      stroke(ctx, color, Math.max(0.005, px), points);
    };

    /** Jars, bottles and vegetables between the plates, about 0.1 to 0.2 tall */
    const condiment = (x: number, y: number, own: Rand) => {
      const [kind, tone, a, b] = rolls(own, 4);
      const color = pick(colors.brights, tone);
      fill(ctx, withAlpha(shadow, 0.3), oval(x + 0.012, y + 0.004, 0.066, 0.011));
      const gleam = (gx: number, gy: number, long: number) => fill(ctx, withAlpha(white, 0.62), slab(gx, gy, 0.0085, long, 0.004));
      if (kind < 0.3) {
        // Jar of gherkins under a cloth lid
        fill(ctx, lerpColor(bg, green, 0.34), slab(x - 0.056, y - 0.148, 0.112, 0.148, 0.02));
        fill(ctx, lerpColor(colors.leaf, dark, 0.2), slab(x - 0.049, y - 0.118, 0.098, 0.111, 0.016));
        for (let i = 0; i < 4; i++) {
          fill(ctx, deep(colors.leaf, 0.12), slab(x - 0.042 + i * 0.0215, y - 0.108 + (i % 2) * 0.008, 0.019, 0.09, 0.0095));
          fill(ctx, pale(colors.leaf, 0.3), slab(x - 0.038 + i * 0.0215, y - 0.1 + (i % 2) * 0.008, 0.005, 0.066, 0.002));
        }
        gleam(x - 0.05, y - 0.128, 0.1);
        fill(ctx, color, closed([x - 0.058, y - 0.142], [x - 0.052, y - 0.184, x + 0.052, y - 0.184, x + 0.058, y - 0.142], [x + 0.074, y - 0.122], [x, y - 0.136, x - 0.074, y - 0.122]));
        stroke(ctx, white, Math.max(0.005, px), path([x - 0.056, y - 0.144], [x, y - 0.136, x + 0.056, y - 0.144]));
      } else if (kind < 0.55) {
        // Squeeze bottle
        const body = a < 0.5 ? red : gold;
        fill(ctx, body, closed([x - 0.047, y], [x - 0.052, y - 0.09, x - 0.047, y - 0.142, x - 0.022, y - 0.152], [x + 0.022, y - 0.152], [x + 0.047, y - 0.142, x + 0.052, y - 0.09, x + 0.047, y]));
        fill(ctx, deep(body, 0.18), closed([x + 0.02, y], [x + 0.03, y - 0.09, x + 0.026, y - 0.142, x + 0.01, y - 0.152], [x + 0.022, y - 0.152], [x + 0.047, y - 0.142, x + 0.052, y - 0.09, x + 0.047, y]));
        fill(ctx, contrastingColor(body, [white, dark], 1.5), slab(x - 0.026, y - 0.166, 0.052, 0.02, 0.006));
        fill(ctx, contrastingColor(body, [white, dark], 1.5), closed([x - 0.014, y - 0.164], [x - 0.004, y - 0.206], [x + 0.004, y - 0.206], [x + 0.014, y - 0.164]));
        fill(ctx, contrastingColor(body, [white, dark], 1.5), oval(x - 0.006, y - 0.072, 0.024, 0.027));
        gleam(x - 0.04, y - 0.12, 0.07);
      } else if (kind < 0.8) {
        // Cherry tomatoes
        for (const [dx, dy, r] of [[-0.036, -0.03, 0.033], [0.037, -0.028, 0.031], [0.002, -0.074 + b * 0.004, 0.031]]) {
          fill(ctx, deep(red, 0.24), oval(x + dx, y + dy, r));
          fill(ctx, red, oval(x + dx - 0.003, y + dy - 0.003, r * 0.86));
          fill(ctx, white, oval(x + dx - r * 0.36, y + dy - r * 0.42, r * 0.2, r * 0.12, -0.6));
          for (let i = 0; i < 5; i++) fill(ctx, green, oval(x + dx + Math.cos(i * 1.26 + b * 5) * r * 0.32, y + dy - r * 0.62 + Math.sin(i * 1.26 + b * 5) * r * 0.16, r * 0.3, r * 0.11, i * 1.26 + b * 5));
        }
      } else {
        // Pepper mill
        const wood = colors.brown;
        fill(ctx, wood, closed([x - 0.042, y], [x - 0.036, y - 0.05, x - 0.016, y - 0.06, x - 0.024, y - 0.112], [x + 0.024, y - 0.112], [x + 0.016, y - 0.06, x + 0.036, y - 0.05, x + 0.042, y]));
        fill(ctx, lerpColor(wood, gold, 0.32), closed([x - 0.034, y - 0.004], [x - 0.03, y - 0.05, x - 0.01, y - 0.06, x - 0.018, y - 0.11], [x - 0.004, y - 0.11], [x + 0.0, y - 0.06, x - 0.014, y - 0.05, x - 0.016, y - 0.004]));
        fill(ctx, wood, oval(x, y - 0.142, 0.032, 0.03));
        fill(ctx, white, slab(x - 0.026, y - 0.117, 0.052, 0.009, 0.004));
        fill(ctx, gold, oval(x, y - 0.178, 0.009));
      }
    };

    for (let row = 0; row < rows; row++) {
      const top = row * rowTall;
      const floor = top + rowTall - 0.105;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, top, wide, rowTall);
      ctx.clip();

      // ── Sky with clouds: the towers are mountains
      const sky = ctx.createLinearGradient(0, top, 0, floor);
      const [weather] = rolls(place(7), 1);
      const air = role([208, 350, 208, 140, 300][Math.floor(weather * 5)], 0.42);
      const high = night ? lerpColor(bg, air, 0.26) : lerpColor(bg, pale(air, single ? 0.2 : 0.42), 0.62);
      sky.addColorStop(0, high);
      sky.addColorStop(1, night ? lerpColor(bg, air, 0.07) : lerpColor(bg, gold, 0.1));
      ctx.fillStyle = sky;
      ctx.fillRect(0, top, wide, rowTall);
      const cloud = night ? lerpColor(high, light, 0.13) : lerpColor(bg, white, 0.85);
      for (let i = 0; i * 0.44 < wide + 0.4; i++) {
        const [x, y, s] = rolls(place(1, row, i), 3);
        drawCloud((i + x) * 0.44, top + (0.08 + y * 0.72) * rowTall, 0.1 + s * 0.11, cloud);
      }

      // ── Table
      const cloth = pick(colors.brights, place(2, row)());
      const check = contrastingColor(cloth, [white, dark], 1.7);
      fill(ctx, cloth, (p) => p.rect(0, floor - 0.012, wide, 0.2));
      const step = 0.052;
      for (let i = 0; i * step < wide; i++) {
        for (let j = 0; j < 3; j++) {
          const x = i * step;
          if ((i + j) % 2 === 0) fill(ctx, withAlpha(check, 0.9), (p) => p.rect(x, floor + 0.004 + j * 0.036, step, 0.036));
        }
      }
      fill(ctx, deep(cloth, 0.25), (p) => p.rect(0, floor - 0.012, wide, 0.016));

      // ── Towers
      const gap = 0.55;
      const count = Math.max(1, Math.round(wide / gap));
      const spacing = wide / count;
      const [slide] = rolls(place(3, row), 1);
      for (let i = -1; i <= count; i++) {
        const own = place(8, row, i);
        const [jx, there] = rolls(own, 2);
        if (there < 0.86 && 0.12 > px * 8) condiment((i + 1 + (jx - 0.5) * 0.2 + (slide - 0.5) * 0.4) * spacing, floor + 0.012, own);
      }
      const towers: { x: (y: number) => number; top: number; half: number; rand: Rand }[] = [];
      for (let i = -1; i <= count; i++) {
        const own = place(4, row, i);
        const [jx, heightRoll, lean, sway, turn, widthRoll, start, capRoll, stickRoll, dish] = rolls(own, 10);
        const middle = (i + 0.5 + (jx - 0.5) * 0.24 + (slide - 0.5) * 0.4) * spacing;
        const half = 0.176 + widthRoll * 0.036;
        // One tower in four goes on beyond the picture
        const peak = top + (heightRoll < 0.24 ? -0.12 : 0.13 + (heightRoll - 0.24) * 0.42) * rowTall;
        const base = floor + 0.028;
        const reach = base - peak;
        const x = (y: number) => {
          const t = (base - y) / reach;
          return middle + reach * ((lean - 0.5) * 0.1 * t + 0.026 * (0.5 + sway) * (Math.sin(t * 5.2 + turn * 5) - Math.sin(turn * 5)) * Math.min(1, t * 3));
        };
        // Plate
        const glaze = pick(colors.brights, dish);
        const plateColor = contrastingColor(cloth, [white, dark], 1.4);
        fill(ctx, withAlpha(shadow, 0.32), oval(middle + 0.02, base + 0.018, half * 1.5, 0.022));
        fill(ctx, deep(plateColor, 0.2), oval(middle, base + 0.006, half * 1.42, 0.024));
        fill(ctx, plateColor, oval(middle, base, half * 1.42, 0.021));
        stroke(ctx, glaze, Math.max(0.005, px), oval(middle, base, half * 1.32, 0.017));

        // Pile up from below: what hangs over covers the layer under it.
        let y = base - 0.004;
        let sagBelow = 0;
        let since = 0;
        let turnOf = Math.floor(start * FILLINGS.length);
        const stack = forkRand(own);
        const variety = Math.max(5, Math.round(FILLINGS.length * (0.35 + fillings * 0.65)));
        const between = fillings * 6 - 0.3;
        const lay = (draw: Filling, thick: number, spread: number, stiff: number) => {
          const [grow, sagRoll] = rolls(stack, 2);
          const thickness = thick * layerHeight * (0.9 + grow * 0.24);
          const sag = (0.004 + sagRoll * 0.012) * stiff;
          const wideHalf = half * spread;
          const from = y;
          const low = sagBelow;
          const layer: Layer = {
            at: (k, v) => {
              const yy = from - thickness * v + mix(low, sag, Math.max(0, Math.min(1, v))) * k * k;
              return [x(from - thickness * v) + k * wideHalf, yy];
            },
            tall: thickness,
            half: wideHalf,
            px,
            rand: forkRand(stack),
          };
          draw(ctx, layer, colors);
          y -= thickness * 0.94;
          sagBelow = sag;
        };
        lay(bread(turn < 0.3), 0.062, 1, 0.3);
        for (let guard = 0; guard < 80 && y > peak + 0.06; guard++) {
          const [choice, extra] = rolls(stack, 2);
          if (since >= Math.floor(between + choice)) {
            lay(bread(extra < 0.34), 0.058, 1, 0.5);
            since = 0;
            continue;
          }
          turnOf += 1 + Math.floor(choice * 2.4);
          const next = FILLINGS[turnOf % variety];
          lay(next.draw, next.tall, 1 + (extra - 0.5) * 0.06, 1);
          since++;
          if (extra > 0.84) lay(pick(SAUCES, choice), 0.013, 0.98, 1);
        }

        // ── Lid, toothpick and olives
        const lidY = y;
        const cx = x(lidY);
        if (capRoll < 0.5) {
          const lid: Trace = closed([cx - half * 1.03, lidY + 0.004], [cx - half * 1.1, lidY - 0.13, cx + half * 1.1, lidY - 0.13, cx + half * 1.03, lidY + 0.004], [cx + half * 0.9, lidY + 0.022, cx - half * 0.9, lidY + 0.022, cx - half * 1.03, lidY + 0.004]);
          fill(ctx, deep(colors.crust, 0.2), lid);
          within(ctx, lid, () => fill(ctx, colors.crust, oval(cx - 0.015, lidY - 0.06, half * 1.02, 0.07)));
          within(ctx, lid, () => fill(ctx, pale(colors.crust, 0.24), oval(cx - half * 0.32, lidY - 0.078, half * 0.42, 0.018, -0.1)));
          const seeds = rolls(own, 24);
          for (let k = 0; k < 12; k++) {
            const a = seeds[k] * 1.6 - 0.8;
            fill(ctx, colors.crumb, oval(cx + a * half, lidY - (0.03 + 0.055 * (1 - a * a)) * (0.4 + seeds[k + 12] * 0.6), 0.0085, 0.0048, a));
          }
        } else lay(bread(capRoll > 0.82), 0.064, 1, 0.35);
        const headY = capRoll < 0.5 ? lidY - 0.088 : y;
        const stick = cx + (stickRoll - 0.5) * 0.07;
        ctx.lineCap = 'round';
        stroke(ctx, deep(colors.crumb, 0.3), Math.max(0.0085, px), path([stick, headY + 0.012], [stick + 0.004, headY - 0.13]));
        if (stickRoll < 0.55) {
          for (const [k, tone] of [[0, green], [1, stickRoll < 0.3 ? red : green]] as const) {
            const oy = headY - 0.036 - k * 0.045;
            fill(ctx, deep(tone, 0.26), oval(stick, oy, 0.028, 0.023));
            fill(ctx, tone, oval(stick - 0.003, oy - 0.003, 0.0235, 0.0185));
            fill(ctx, k && tone === red ? pale(red, 0.7) : red, oval(stick + 0.015, oy, 0.0075, 0.009));
            fill(ctx, white, oval(stick - 0.01, oy - 0.009, 0.006, 0.0035, -0.5));
          }
        } else {
          // Paper frill
          const frill = pick(colors.brights, stickRoll * 7 % 1);
          for (let k = 0; k < 9; k++) stroke(ctx, k % 2 ? white : frill, Math.max(0.007, px), path([stick + 0.003, headY - 0.075], [stick + (k - 4) * 0.004, headY - 0.13, stick + (k - 4) * 0.0105, headY - 0.142 + Math.abs(k - 4) * 0.008]));
        }
        towers.push({ x, top: headY, half, rand: own });
      }

      // ── Climbers
      const size = 0.098;
      const show = size > px * 8;
      const cords = [gold, red, white];
      towers.forEach((tower, i) => {
        const [there, kind, side, where, wave, second] = rolls(tower.rand, 6);
        if (!show) return;
        const cord = cords[i % 3 < 0 ? 0 : (i + 3) % 3];
        const summit = Math.max(tower.top, top - 0.05);
        const flip = side < 0.5 ? 1 : -1;
        if (there < climbers * 1.1) {
          const y = mix(summit + 0.22, floor - 0.16, 0.12 + where * 0.62);
          const wallX = tower.x(y) - flip * tower.half * 1.07;
          rope((p) => {
            p.moveTo(tower.x(summit) - flip * tower.half * 0.5, summit);
            p.quadraticCurveTo(tower.x(summit) - flip * tower.half * 1.2, summit + 0.01, wallX - flip * size * 0.42, y - size * 0.4);
            p.quadraticCurveTo(wallX - flip * size * 0.5, y + 0.05, wallX - flip * size * (0.6 + wave * 0.3), y + 0.17 + wave * 0.07);
          }, cord);
          person(wallX - flip * size * 0.38, y, size, forkRand(tower.rand), abseiling, flip);
        }
        if (kind < climbers * 0.95) {
          const y = mix(summit + 0.2, floor - 0.14, 0.86 - where * 0.62);
          const px2 = tower.x(y) + (second - 0.5) * tower.half * 0.9;
          rope((p) => {
            p.moveTo(tower.x(summit), summit);
            p.quadraticCurveTo(tower.x((summit + y) / 2) + (wave - 0.5) * 0.05, (summit + y) / 2, px2, y);
            p.bezierCurveTo(px2 + 0.02, y + 0.07, px2 - 0.03, y + 0.1, px2 + 0.01, y + 0.16);
          }, cord);
          person(px2, y, size * 1.04, forkRand(tower.rand), (p) => climbing(p, wave), side < 0.5 ? 1 : -1);
        }
        if (second < climbers * 0.7 && tower.top > top + 0.12) {
          const fx = tower.x(tower.top) - flip * tower.half * 0.52;
          const fy = tower.top + (wave < 0 ? 0 : 0.024);
          const flagColor = contrastingColor(high, [cords[i % 2 ? 1 : 0], dark], 1.6);
          stroke(ctx, white, Math.max(0.01, px * 1.6), path([fx - 0.02, fy - size * 0.75], [fx - 0.02, fy - size * 1.65]));
          fill(ctx, flagColor, closed([fx - 0.02, fy - size * 1.68], [fx + 0.012, fy - size * 1.74, fx + 0.03, fy - size * 1.6, fx + 0.062, fy - size * 1.64], [fx + 0.058, fy - size * 1.22], [fx + 0.03, fy - size * 1.18, fx + 0.012, fy - size * 1.32, fx - 0.02, fy - size * 1.24]));
          person(fx, fy, size, forkRand(tower.rand), cheering);
        }
      });
      // A line between two towers and somebody gliding along it
      for (let i = 0; i + 1 < towers.length; i++) {
        const [there, where, slope] = rolls(place(5, row, i), 3);
        if (!show || there > climbers * 0.62) continue;
        const [a, b] = [towers[i], towers[i + 1]];
        const from = Math.max(a.top, b.top, top) + 0.06 + slope * 0.1;
        const [ay, by] = slope < 0.5 ? [from, from + 0.12] : [from + 0.12, from];
        const [ax, bx] = [a.x(ay) + a.half * 0.96, b.x(by) - b.half * 0.96];
        if (bx - ax < 0.1) continue;
        const sagTo = (t: number): Dot => [mix(ax, bx, t), mix(ay, by, t) + Math.sin(t * Math.PI) * 0.035];
        rope((p) => Array.from({ length: 13 }, (_, k) => sagTo(k / 12)).forEach(([x, y], k) => (k ? p.lineTo(x, y) : p.moveTo(x, y))), white);
        const [gx, gy] = sagTo(0.4 + where * 0.2);
        fill(ctx, dark, oval(gx, gy, 0.011));
        person(gx, gy + size * 0.13, size, place(6, row, i), gliding, slope < 0.5 ? 1 : -1);
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
