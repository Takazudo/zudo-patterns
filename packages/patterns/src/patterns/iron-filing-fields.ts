import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'magnetSize', label: 'Magnet Size', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'filings', label: 'Iron Filings', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'objects', label: 'Nails and Keys', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const span = (from: number, to: number, count: number) => Array.from({ length: count }, (_, i) => mix(from, to, (i + 0.5) / count));

function trace(ctx: Ctx, points: readonly Dot[]) {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
}

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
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

function disc(ctx: Ctx, color: string, x: number, y: number, r: number) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

// ── Magnets ─────────────────────────────────────────────────────────────────

/** A spot from which the field comes out (`q` above 0) or into which it goes (`q` below 0). */
interface Pole {
  x: number;
  y: number;
  q: number;
}

/** A magnet in its own space, inside a circle of radius 1. */
interface MagnetKind {
  poles: readonly Pole[];
  outline: (ctx: Ctx) => void;
  /** Fills the second colour, clipped to the outline. */
  second: (ctx: Ctx) => void;
  covers: (x: number, y: number) => boolean;
  /** Where the plus and minus signs stand. */
  signs: readonly { x: number; y: number; plus: boolean; size: number }[];
}

const strip = (x: number, ys: readonly number[], q: number): Pole[] => ys.map((y) => ({ x, y, q: q / ys.length }));
const rim = (r: number, from: number, to: number, count: number, q: number): Pole[] =>
  span(from, to, count).map((a) => ({ x: Math.cos(a) * r, y: Math.sin(a) * r, q: q / count }));

const bar = (long: number, half: number, corner: number): MagnetKind => ({
  poles: [...strip(long * 0.93, span(-half, half, 4), 1), ...strip(-long * 0.93, span(-half, half, 4), -1)],
  outline: (ctx) => ctx.roundRect(-long, -half, long * 2, half * 2, corner),
  second: (ctx) => ctx.rect(-long, -half, long, half * 2),
  covers: (x, y) => Math.abs(x) < long && Math.abs(y) < half,
  signs: [
    { x: long * 0.62, y: 0, plus: true, size: half * 0.62 },
    { x: -long * 0.62, y: 0, plus: false, size: half * 0.62 },
  ],
});

const horseshoe = (outer: number, inner: number, square: boolean): MagnetKind => {
  const top = -0.92 + outer;
  const foot = 0.86;
  const middle = (outer + inner) / 2;
  return {
    poles: [
      ...span(inner, outer, 4).map((x) => ({ x, y: foot * 0.96, q: 0.27 })),
      ...span(inner, outer, 4).map((x) => ({ x: -x, y: foot * 0.96, q: -0.27 })),
    ],
    outline: (ctx) => {
      ctx.moveTo(-outer, foot);
      if (square) {
        const cut = outer * 0.34;
        trace(ctx, [[-outer, foot], [-outer, top - outer + cut], [-outer + cut, top - outer], [outer - cut, top - outer], [outer, top - outer + cut], [outer, foot], [inner, foot], [inner, top - inner * 0.7], [-inner, top - inner * 0.7], [-inner, foot]]);
      } else {
        ctx.lineTo(-outer, top);
        ctx.arc(0, top, outer, Math.PI, TAU);
        ctx.lineTo(outer, foot);
        ctx.lineTo(inner, foot);
        ctx.lineTo(inner, top);
        ctx.arc(0, top, inner, TAU, Math.PI, true);
        ctx.lineTo(-inner, foot);
      }
      ctx.closePath();
    },
    second: (ctx) => ctx.rect(-1, -1, 1, 2),
    covers: (x, y) => {
      if (y > foot || y < top - outer) return false;
      if (y > top) return Math.abs(x) < outer && Math.abs(x) > inner;
      if (square) return Math.abs(x) < outer && (Math.abs(x) > inner || y < top - inner * 0.7);
      const d = Math.hypot(x, y - top);
      return d < outer && d > inner;
    },
    signs: [
      { x: middle, y: foot * 0.66, plus: true, size: (outer - inner) * 0.3 },
      { x: -middle, y: foot * 0.66, plus: false, size: (outer - inner) * 0.3 },
    ],
  };
};

const round = (outer: number, inner: number, parts: number): MagnetKind => ({
  poles: Array.from({ length: parts }, (_, i) => {
    const a = (i / parts) * TAU;
    const half = Math.PI / parts;
    return rim(outer * 0.93, a - half * 0.72, a + half * 0.72, parts === 2 ? 7 : 3, (i % 2 === 0 ? 1 : -1) * (parts === 2 ? 1 : 0.42));
  }).flat(),
  outline: (ctx) => {
    ctx.moveTo(outer, 0);
    ctx.arc(0, 0, outer, 0, TAU);
    if (inner === 0) return;
    ctx.moveTo(inner, 0);
    ctx.arc(0, 0, inner, 0, TAU, true);
  },
  second: (ctx) => {
    for (let i = 1; i < parts; i += 2) {
      const a = (i / parts) * TAU;
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, 1, a - Math.PI / parts, a + Math.PI / parts);
      ctx.closePath();
    }
  },
  covers: (x, y) => {
    const d = Math.hypot(x, y);
    return d < outer && d > inner;
  },
  signs: Array.from({ length: parts }, (_, i) => {
    const a = (i / parts) * TAU;
    const d = parts === 2 && inner === 0 ? outer * 0.52 : (outer + inner) / 2 + (inner === 0 ? outer * 0.16 : 0);
    return { x: Math.cos(a) * d, y: Math.sin(a) * d, plus: i % 2 === 0, size: parts === 2 ? (outer - inner) * (inner === 0 ? 0.2 : 0.28) : 0.12 };
  }),
});

/** A round magnet that shows one pole in the middle and the other all around it. */
const button: MagnetKind = {
  poles: [{ x: 0, y: 0, q: 0.5 }, ...rim(0.24, 0, TAU, 5, 0.6), ...rim(0.66, 0, TAU, 14, -1.1)],
  outline: (ctx) => ctx.arc(0, 0, 0.72, 0, TAU),
  second: (ctx) => {
    ctx.arc(0, 0, 1, 0, TAU);
    ctx.moveTo(0.42, 0);
    ctx.arc(0, 0, 0.42, 0, TAU, true);
  },
  covers: (x, y) => Math.hypot(x, y) < 0.72,
  signs: [{ x: 0, y: 0, plus: true, size: 0.19 }],
};

const SHOE = horseshoe(0.75, 0.29, false);
const MAGNETS: readonly MagnetKind[] = [bar(0.95, 0.33, 0.05), SHOE, round(0.7, 0, 2), round(0.88, 0.42, 6), bar(0.95, 0.25, 0.25), horseshoe(0.74, 0.3, true), round(0.8, 0.36, 2), button];

interface Magnet {
  x: number;
  y: number;
  r: number;
  turn: number;
  kind: MagnetKind;
  colors: readonly [string, string];
}

type ThingKind = 'nail' | 'screw' | 'key' | 'clip' | 'nut' | 'pin' | 'compass';

interface Thing {
  x: number;
  y: number;
  r: number;
  turn: number;
  kind: ThingKind;
  accent: string;
  colors: readonly [string, string];
}

const place = ({ x, y, r, turn }: { x: number; y: number; r: number; turn: number }, a: number, b: number): Dot => [
  x + (a * Math.cos(turn) - b * Math.sin(turn)) * r,
  y + (a * Math.sin(turn) + b * Math.cos(turn)) * r,
];

// ── Field ───────────────────────────────────────────────────────────────────

/** Things whose poles take part in the field: magnets, and iron that a magnet has magnetised. */
interface Source {
  x: number;
  y: number;
  /** Beyond this distance the poles cancel out. */
  reach: number;
  /** Rounds off the peak at a pole. */
  soft: number;
  poles: readonly Pole[];
}

const sourceOf = (at: { x: number; y: number; r: number; turn: number }, poles: readonly Pole[], strength = 1): Source => ({
  x: at.x,
  y: at.y,
  reach: Math.min(1.1, at.r * 4.6),
  soft: (at.r * 0.09) ** 2,
  poles: poles.map(({ x, y, q }) => {
    const [wx, wy] = place(at, x, y);
    return { x: wx, y: wy, q: q * at.r * at.r * strength };
  }),
});

function addField(source: Source, x: number, y: number, out: Float32Array, at: number) {
  const [cx, cy] = [x - source.x, y - source.y];
  const near = 1 - (cx * cx + cy * cy) / (source.reach * source.reach);
  if (near <= 0) return;
  let bx = 0;
  let by = 0;
  for (const pole of source.poles) {
    const dx = x - pole.x;
    const dy = y - pole.y;
    const d2 = dx * dx + dy * dy + source.soft;
    const k = pole.q / (d2 * Math.sqrt(d2));
    bx += dx * k;
    by += dy * k;
  }
  const fade = Math.min(1, near * 2.5);
  out[at] += bx * fade;
  out[at + 1] += by * fade;
}

/** The field on a lattice of the endless plane, read in between by blending. */
function makeField(sources: readonly Source[], magnets: readonly Magnet[], things: readonly Thing[], halfW: number, halfH: number, cell: number) {
  const cols = Math.ceil(halfW / cell) + 2;
  const rows = Math.ceil(halfH / cell) + 2;
  const wide = cols * 2 + 1;
  const tall = rows * 2 + 1;
  const values = new Float32Array(wide * tall * 2);
  const covered = new Uint8Array(wide * tall);
  const each = (x: number, y: number, r: number, visit: (wx: number, wy: number, index: number) => void) => {
    const [i0, i1] = [Math.max(-cols, Math.ceil((x - r) / cell)), Math.min(cols, Math.floor((x + r) / cell))];
    const [j0, j1] = [Math.max(-rows, Math.ceil((y - r) / cell)), Math.min(rows, Math.floor((y + r) / cell))];
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) visit(i * cell, j * cell, (j + rows) * wide + i + cols);
  };
  for (const source of sources) each(source.x, source.y, source.reach, (x, y, index) => addField(source, x, y, values, index * 2));
  for (const { x, y, r, turn, kind } of magnets) {
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    each(x, y, r, (wx, wy, index) => {
      const [dx, dy] = [(wx - x) / r, (wy - y) / r];
      if (kind.covers(dx * cos + dy * sin, dy * cos - dx * sin)) covered[index] = 1;
    });
  }
  for (const { x, y, r, turn, kind } of things) {
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    each(x, y, r * 1.1, (wx, wy, index) => {
      const along = Math.abs((wx - x) * cos + (wy - y) * sin);
      const off = Math.abs((wy - y) * cos - (wx - x) * sin);
      if (kind === 'compass' || kind === 'nut' ? Math.hypot(wx - x, wy - y) < r : along < r && off < r * 0.3) covered[index] = 1;
    });
  }
  const result = { x: 0, y: 0, strength: 0, covered: false };
  return (x: number, y: number) => {
    const gx = Math.max(0, Math.min(wide - 1.001, x / cell + cols));
    const gy = Math.max(0, Math.min(tall - 1.001, y / cell + rows));
    const [i, j] = [Math.floor(gx), Math.floor(gy)];
    const [u, v] = [gx - i, gy - j];
    const a = (j * wide + i) * 2;
    const b = a + wide * 2;
    result.x = (values[a] * (1 - u) + values[a + 2] * u) * (1 - v) + (values[b] * (1 - u) + values[b + 2] * u) * v;
    result.y = (values[a + 1] * (1 - u) + values[a + 3] * u) * (1 - v) + (values[b + 1] * (1 - u) + values[b + 3] * u) * v;
    result.strength = Math.sqrt(result.x * result.x + result.y * result.y);
    result.covered = covered[(Math.round(gy) * wide + Math.round(gx))] === 1;
    return result;
  };
}

type Field = ReturnType<typeof makeField>;

/** Follows the field from a spot, forward or backward. */
function follow(field: Field, x: number, y: number, step: number, steps: number, stopAtMagnet = false): Dot[] {
  const points: Dot[] = [[x, y]];
  let out = false;
  for (let i = 0; i < steps; i++) {
    let b = field(x, y);
    if (b.strength < 1e-6) break;
    const mx = x + (b.x / b.strength) * step * 0.5;
    const my = y + (b.y / b.strength) * step * 0.5;
    b = field(mx, my);
    if (b.strength < 1e-6) break;
    x += (b.x / b.strength) * step;
    y += (b.y / b.strength) * step;
    if (stopAtMagnet) {
      if (b.covered && out) break;
      out ||= !b.covered;
    }
    points.push([x, y]);
  }
  return points;
}

// ── Iron things and a compass ───────────────────────────────────────────────

interface Metal {
  light: string;
  body: string;
  dark: string;
  hole: string;
}


/** Things lie along their own x axis and fit in a circle of radius 1. */
function drawThing(ctx: Ctx, kind: Exclude<ThingKind, 'compass'>, metal: Metal, accent: string, thin: number) {
  if (kind === 'nail') {
    poly(ctx, metal.body, [[-0.86, -0.085], [0.72, -0.085], [1, 0], [0.72, 0.085], [-0.86, 0.085]]);
    poly(ctx, metal.dark, [[-0.86, 0.025], [0.8, 0.03], [1, 0], [0.72, 0.085], [-0.86, 0.085]]);
    line(ctx, metal.light, 0.045, [[-0.8, -0.045], [0.68, -0.045]], 'butt');
    poly(ctx, metal.body, [[-1, -0.24], [-0.88, -0.24], [-0.84, -0.085], [-0.84, 0.085], [-0.88, 0.24], [-1, 0.24]]);
    poly(ctx, metal.light, [[-1, -0.24], [-0.94, -0.24], [-0.94, 0.24], [-1, 0.24]]);
  } else if (kind === 'screw') {
    poly(ctx, metal.body, [[-0.62, -0.13], [0.6, -0.12], [1, 0], [0.6, 0.12], [-0.62, 0.13]]);
    ctx.beginPath();
    for (let i = 0; i < 9; i++) {
      const x = -0.42 + i * 0.13;
      const h = 0.21 * (i > 6 ? 0.75 : 1);
      ctx.moveTo(x, -h);
      ctx.lineTo(x + 0.09, h);
    }
    ctx.lineCap = 'round';
    ctx.lineWidth = 0.075;
    ctx.strokeStyle = metal.dark;
    ctx.stroke();
    ctx.lineWidth = 0.03;
    ctx.strokeStyle = metal.light;
    ctx.translate(-0.035, 0);
    ctx.stroke();
    ctx.translate(0.035, 0);
    poly(ctx, metal.body, [[-1, -0.3], [-0.9, -0.34], [-0.58, -0.13], [-0.58, 0.13], [-0.9, 0.34], [-1, 0.3]]);
    poly(ctx, metal.light, [[-1, -0.3], [-0.9, -0.34], [-0.58, -0.13], [-0.58, -0.05], [-1, -0.12]]);
    poly(ctx, metal.hole, [[-1.02, -0.06], [-0.9, -0.06], [-0.9, 0.06], [-1.02, 0.06]]);
  } else if (kind === 'key') {
    ctx.fillStyle = metal.body;
    ctx.beginPath();
    ctx.arc(-0.62, 0, 0.38, 0, TAU);
    ctx.moveTo(-0.42, 0);
    ctx.arc(-0.62, 0, 0.2, 0, TAU, true);
    ctx.rect(-0.27, -0.08, 1.24, 0.16);
    ctx.rect(0.56, 0.06, 0.12, 0.26);
    ctx.rect(0.76, 0.06, 0.16, 0.32);
    ctx.fill();
    line(ctx, metal.light, 0.05, [[-0.2, -0.045], [0.93, -0.045]], 'butt');
    ctx.strokeStyle = metal.light;
    ctx.beginPath();
    ctx.arc(-0.62, 0, 0.32, Math.PI * 0.95, Math.PI * 1.7);
    ctx.stroke();
    line(ctx, metal.dark, 0.05, [[-0.2, 0.055], [0.56, 0.055]], 'butt');
    line(ctx, metal.dark, 0.05, [[-0.24, -0.12], [-0.24, 0.12]], 'butt');
  } else if (kind === 'clip') {
    for (const [color, w] of [[metal.dark, 0.15], [accent, 0.1]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(w, thin);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-0.35, 0.12);
      ctx.lineTo(0.52, 0.12);
      ctx.arc(0.52, -0.03, 0.15, Math.PI / 2, -Math.PI / 2, true);
      ctx.lineTo(-0.62, -0.18);
      ctx.arc(-0.62, 0.05, 0.23, -Math.PI / 2, Math.PI / 2, true);
      ctx.lineTo(0.62, 0.28);
      ctx.arc(0.62, -0.02, 0.3, Math.PI / 2, -Math.PI / 2, true);
      ctx.lineTo(-0.2, -0.32);
      ctx.stroke();
    }
  } else if (kind === 'nut') {
    const six = (r: number): Dot[] => Array.from({ length: 6 }, (_, i) => [Math.cos((i / 6) * TAU) * r, Math.sin((i / 6) * TAU) * r]);
    poly(ctx, metal.dark, six(0.72));
    poly(ctx, metal.body, six(0.62));
    poly(ctx, metal.light, [...six(0.62).slice(3, 6), ...six(0.44).slice(3, 6).reverse()]);
    disc(ctx, metal.dark, 0, 0, 0.36);
    disc(ctx, metal.hole, 0, 0, 0.29);
  } else {
    line(ctx, metal.dark, 0.1, [[-0.7, 0.01], [0.96, 0.01]]);
    line(ctx, metal.light, 0.04, [[-0.7, -0.01], [0.92, -0.01]]);
    disc(ctx, accent, -0.76, 0, 0.23);
    disc(ctx, lerpColor(accent, '#ffffff', 0.6), -0.83, -0.07, 0.07);
  }
}

function drawCompass(ctx: Ctx, needle: number, metal: Metal, face: string, marks: string, colors: readonly [string, string]) {
  disc(ctx, metal.dark, 0, 0, 1);
  disc(ctx, metal.body, -0.02, -0.02, 0.95);
  ctx.strokeStyle = metal.light;
  ctx.lineWidth = 0.05;
  ctx.beginPath();
  ctx.arc(0, 0, 0.89, Math.PI * 0.85, Math.PI * 1.65);
  ctx.stroke();
  disc(ctx, marks, 0, 0, 0.8);
  disc(ctx, face, 0, 0, 0.75);
  ctx.strokeStyle = marks;
  ctx.lineCap = 'butt';
  for (const [count, from, w] of [[4, 0.5, 0.08], [24, 0.62, 0.03]]) {
    ctx.lineWidth = w;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const a = (i / count) * TAU;
      ctx.moveTo(Math.cos(a) * from, Math.sin(a) * from);
      ctx.lineTo(Math.cos(a) * 0.71, Math.sin(a) * 0.71);
    }
    ctx.stroke();
  }
  ctx.save();
  ctx.rotate(needle);
  poly(ctx, withAlpha(marks, 0.25), [[0.64, 0.07], [0.02, 0.22], [-0.6, 0.07], [0.02, -0.08]]);
  poly(ctx, colors[0], [[0.64, 0], [0, 0.15], [0, -0.15]]);
  poly(ctx, colors[1], [[-0.64, 0], [0, 0.15], [0, -0.15]]);
  poly(ctx, withAlpha('#ffffff', 0.35), [[0.64, 0], [0, -0.15], [-0.64, 0]]);
  ctx.restore();
  disc(ctx, metal.dark, 0, 0, 0.09);
  disc(ctx, metal.light, -0.02, -0.02, 0.05);
}

// scheme-mode: semantic — the paper is the background colour, the iron dust the colour that stands out from it most; every magnet wears two strongly different palette colours
export const ironFilingFields: PatternGenerator = {
  name: 'iron-filing-fields',
  displayName: 'Iron Filing Fields',
  description:
    'Magnets of many shapes under a sheet of paper: iron dust stands in tufts at the poles and draws arcs from pole to pole along the true magnetic field, with nails, screws, keys and compasses. Physics, science class.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const magnetSize = getParam(options, paramDefs, 'magnetSize');
    const filings = getParam(options, paramDefs, 'filings');
    const objects = getParam(options, paramDefs, 'objects');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.min(width, height) / granularity;
    const px = 1 / unit;

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const night = contrastRatio(bg, '#000000') < 4;
    const paper = night ? lerpColor(ink, '#000000', 0.1) : lerpColor(bg, pale, 0.5);
    const bright = withoutColor(withoutColor(fgColors, ink), pale);
    const shade = lerpColor(ink, '#000000', 0.5);
    const dust = night ? lerpColor(pale, ink, 0.12) : lerpColor(ink, '#000000', 0.15);
    const visible = (color: string) => contrastingColor(paper, [color, lerpColor(color, dust, 0.3), lerpColor(color, dust, 0.6)], 1.7);
    const pairOf = (roll: number, second: number): readonly [string, string] => {
      const warm = roll < 0.55 ? nearestHue(bright, 5) : pick(bright, (roll - 0.55) / 0.45);
      const one = visible(warm);
      const cool = roll < 0.55 ? nearestHue(bright, 215) : pick(withoutColor(bright, warm), second);
      return [one, contrastingColor(one, [visible(cool), lerpColor(cool, ink, 0.6), lerpColor(cool, pale, 0.6), pale], 1.35)];
    };

    // One great magnet lies near the middle, the others around it.
    const first = forkRand(rand);
    const [mx, my, mr, turnRoll, kindRoll] = rolls(first, 5);
    const hero: Magnet = {
      x: (mx - 0.5) * 0.5,
      y: (my - 0.5) * 0.16,
      r: mix(0.27, 0.31, mr) * magnetSize,
      turn: turnRoll * TAU,
      kind: pick([SHOE, MAGNETS[0], SHOE, MAGNETS[3], MAGNETS[5]], kindRoll),
      colors: pairOf(0, 0),
    };
    // The field at the rim of the picture also comes from magnets beyond it.
    const margin = 1.15;
    const halfW = width / 2 / unit;
    const halfH = height / 2 / unit;
    const wide = { width: width + 2 * margin * unit, height: height + 2 * margin * unit };
    const tossed = tossLayout(rand, {
      ...wide,
      granularity: Math.min(wide.width, wide.height) / unit,
      gap: 0.035,
      tiers: [
        { radius: 0.2 * magnetSize, jitter: 0.18 },
        { radius: 0.11 * magnetSize, jitter: 0.22, fill: 0.85 },
        { radius: 0.07, jitter: 0.12, fill: 0.95 },
      ],
      accept: (cx, cy, cr) => Math.hypot((cx - wide.width / 2) / unit - hero.x, (cy - wide.height / 2) / unit - hero.y) > cr / unit + hero.r * 1.04,
    }).map((item) => ({ x: (item.x - wide.width / 2) / unit, y: (item.y - wide.height / 2) / unit, r: item.r / unit, tier: item.tier, rand: item.rand }));

    const magnets: Magnet[] = [hero];
    const things: Thing[] = [];
    const loose: { x: number; y: number; r: number; looks: number[] }[] = [];
    for (const { x, y, r, tier, rand: own } of tossed) {
      const looks = rolls(own, 6);
      if (tier === 2) loose.push({ x, y, r, looks });
      else {
        const kind = pick(tier === 0 ? [...MAGNETS.slice(0, 7), MAGNETS[1]] : [MAGNETS[7], MAGNETS[0], MAGNETS[2], MAGNETS[1], MAGNETS[4], MAGNETS[7]], looks[0]);
        magnets.push({ x, y, r, turn: looks[1] * TAU, kind, colors: pairOf(looks[2], looks[3]) });
      }
    }
    const sources = magnets.map((magnet) => sourceOf(magnet, magnet.kind.poles));
    const own = new Float32Array(2);
    for (const { x, y, r, looks } of loose) {
      if (looks[0] > objects) continue;
      own.fill(0);
      for (const source of sources) if (Math.abs(source.x - x) < source.reach && Math.abs(source.y - y) < source.reach) addField(source, x, y, own, 0);
      const strength = Math.hypot(own[0], own[1]);
      const kind = pick<ThingKind>(['nail', 'compass', 'screw', 'key', 'clip', 'nail', 'nut', 'pin'], looks[1]);
      // Iron turns along the field. Far from every magnet it lies as it fell.
      const pull = strength > 0.05 ? 1 : 0;
      const turn = pull ? Math.atan2(own[1], own[0]) + (looks[2] - 0.5) * 0.3 : looks[2] * TAU;
      const flip = kind !== 'compass' && looks[3] < 0.5 ? Math.PI : 0;
      const size = kind === 'compass' ? r * 1.1 : kind === 'nut' ? r * 0.75 : r * 1.25;
      things.push({ x, y, r: size, turn: kind === 'compass' ? Math.atan2(own[1], own[0]) : turn + flip, kind, accent: visible(pick(bright, looks[4])), colors: pairOf(0, looks[5]) });
      if (kind !== 'compass') sources.push(sourceOf({ x, y, r: size, turn }, [{ x: 0.9, y: 0, q: 1 }, { x: -0.9, y: 0, q: -1 }], 0.55 * Math.min(1, strength)));
    }
    const field = makeField(sources, magnets, things, halfW + 0.5, halfH + 0.5, Math.max(0.0125, 2.5 * px));
    const seen = (x: number, y: number, r: number) => Math.abs(x) < halfW + r && Math.abs(y) < halfH + r;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    // ── Squared paper ──
    ctx.fillStyle = paper;
    ctx.fillRect(-halfW, -halfH, halfW * 2, halfH * 2);
    const rule = contrastingColor(paper, [nearestHue(bright, 205), dust], 1.3);
    for (const [step, alpha, w] of [[0.05, 0.13, 0.0012], [0.25, 0.26, 0.002]]) {
      if (step * unit < 7) continue;
      ctx.strokeStyle = withAlpha(rule, alpha);
      ctx.lineWidth = Math.max(w, px);
      ctx.beginPath();
      for (let i = Math.floor(-halfW / step); i <= halfW / step; i++) {
        ctx.moveTo(i * step, -halfH);
        ctx.lineTo(i * step, halfH);
      }
      for (let j = Math.floor(-halfH / step); j <= halfH / step; j++) {
        ctx.moveTo(-halfW, j * step);
        ctx.lineTo(halfW, j * step);
      }
      ctx.stroke();
    }

    // ── Magnets, seen through the paper that bulges over them ──
    for (const magnet of magnets) {
      const { x, y, r, turn, kind, colors } = magnet;
      if (!seen(x, y, r * 1.2)) continue;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.scale(r, r);
      ctx.lineJoin = 'round';
      const outline = () => {
        ctx.beginPath();
        kind.outline(ctx);
      };
      outline();
      const thin = px / r;
      for (const [w, alpha] of [[0.3, 0.06], [0.18, 0.08], [0.08, 0.14]]) {
        ctx.strokeStyle = withAlpha(shade, night ? alpha * 2.4 : alpha);
        ctx.lineWidth = w;
        ctx.stroke();
      }
      ctx.fillStyle = colors[0];
      ctx.fill();
      ctx.save();
      ctx.clip();
      ctx.fillStyle = colors[1];
      ctx.beginPath();
      kind.second(ctx);
      ctx.fill();
      // The light comes from the upper left of the picture.
      const [lx, ly] = [Math.cos(-turn - 2.3) * 0.05, Math.sin(-turn - 2.3) * 0.05];
      for (const [dx, dy, color] of [[-lx, -ly, withAlpha('#ffffff', 0.38)], [lx, ly, withAlpha(shade, 0.34)]] as const) {
        ctx.save();
        ctx.translate(dx, dy);
        ctx.strokeStyle = color;
        ctx.lineWidth = 0.1;
        outline();
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
      ctx.strokeStyle = lerpColor(colors[1], shade, 0.55);
      ctx.lineWidth = Math.max(thin, 0.018);
      outline();
      ctx.stroke();
      ctx.restore();
    }

    // ── Iron dust: single grains and hairs that lie along the field ──
    const seed = Math.floor(rand() * 4294967296);
    const noise = (i: number, j: number, k: number) => {
      let h = Math.imul(seed ^ Math.imul(i, 0x27d4eb2d), 0x165667b1) ^ Math.imul(j + 7919 * k, 0x9e3779b1);
      h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
      h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
      return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    };
    const cell = Math.max(0.0098, 3.4 * px);
    const LEVELS = 5;
    const hairs: number[][] = Array.from({ length: LEVELS }, () => []);
    const [cols, rows] = [Math.ceil(halfW / cell) + 2, Math.ceil(halfH / cell) + 2];
    for (let j = -rows; j <= rows; j++) {
      for (let i = -cols; i <= cols; i++) {
        const [a, b, c] = [noise(i, j, 1), noise(i, j, 2), noise(i, j, 3)];
        const x = (i + a) * cell;
        const y = (j + b) * cell;
        const at = field(x, y);
        const strong = clamp01((Math.log(at.strength + 1e-6) + 3.1) / 4.6);
        if (c > (0.04 + 0.96 * strong ** 1.5) * mix(0.36, 0.98, filings) * (at.covered ? 0.05 : 1)) continue;
        const s = noise(i, j, 4);
        const long = Math.max(1.6 * px, mix(0.007, 0.034, strong) * mix(0.6, 1.4, s) * mix(0.85, 1.1, filings));
        const k = (long * 0.5) / (at.strength + 1e-9);
        const [ux, uy] = [at.x * k, at.y * k];
        // Two half steps give the hair the bend of its field line.
        const p = field(x - ux, y - uy);
        const kp = (long * 0.5) / (p.strength + 1e-9);
        const [ax, ay] = [x - p.x * kp, y - p.y * kp];
        const q = field(x + ux, y + uy);
        const kq = (long * 0.5) / (q.strength + 1e-9);
        hairs[Math.min(LEVELS - 1, Math.floor(strong * LEVELS))].push(ax, ay, x, y, x + q.x * kq, y + q.y * kq);
      }
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    hairs.forEach((list, level) => {
      ctx.strokeStyle = withAlpha(dust, mix(0.5, 0.95, level / (LEVELS - 1)));
      ctx.lineWidth = Math.max(0.75 * px, mix(0.0015, 0.0036, level / (LEVELS - 1)));
      ctx.beginPath();
      for (let i = 0; i < list.length; i += 6) {
        ctx.moveTo(list[i], list[i + 1]);
        ctx.quadraticCurveTo(list[i + 2], list[i + 3], list[i + 4], list[i + 5]);
      }
      ctx.stroke();
    });

    // ── Long chains that join the poles ──
    const starts = forkPlaces(rand);
    const chainStep = Math.max(0.012, 5 * px);
    ctx.lineCap = 'butt';
    const chains: Dot[][][] = [[], [], []];
    magnets.forEach(({ x, y, r, kind }, no) => {
      if (!seen(x, y, 0.5)) return;
      const random = starts(Math.round(x * 1000), Math.round(y * 1000));
      const each = Math.max(1, Math.round((mix(14, 48, filings) * Math.min(1, (r * unit) / 60)) / kind.poles.length));
      sources[no].poles.forEach((pole) => {
        for (let i = 0; i < each; i++) {
          const a = random() * TAU;
          const chain = follow(field, pole.x + Math.cos(a) * r * 0.1, pole.y + Math.sin(a) * r * 0.1, Math.sign(pole.q) * chainStep, Math.ceil(Math.min(0.5, r * mix(1.2, 3.6, random())) / chainStep), true);
          const free = chain.findIndex(([cx, cy]) => !field(cx, cy).covered);
          if (free >= 0 && free * chainStep < r * 0.3) chains[i % 3].push(chain.slice(free));
        }
      });
    });
    chains.forEach((list, i) => {
      ctx.setLineDash([[0.022, 0.004, 0.041, 0.006], [0.031, 0.007, 0.014, 0.004], [0.05, 0.005, 0.018, 0.009]][i]);
      ctx.strokeStyle = withAlpha(dust, 0.8);
      ctx.lineWidth = Math.max(0.8 * px, [0.0034, 0.0025, 0.0042][i]);
      ctx.beginPath();
      for (const chain of list) trace(ctx, chain);
      ctx.stroke();
    });
    ctx.setLineDash([]);

    // ── Tufts: thick hairs that stand up at the poles ──
    const glint = night ? '#ffffff' : lerpColor(dust, pale, 0.62);
    const spikes: { path: Dot[]; w: number }[] = [];
    sources.forEach((source, no) => {
      const magnet = no < magnets.length;
      const r = magnet ? magnets[no].r : 0.07;
      if (!seen(source.x, source.y, r * 1.4)) return;
      const random = starts(Math.round(source.x * 1000), Math.round(source.y * 1000), 1);
      const count = Math.max(2, Math.round((magnet ? mix(30, 90, filings) * Math.min(1, (r * unit) / 80) : 14) / source.poles.length));
      for (const pole of source.poles) {
        for (let i = 0; i < count; i++) {
          const [a, b, c, d] = rolls(random, 4);
          const long = r * mix(0.16, 0.42, c) * (magnet ? 1 : 1.1);
          const [sx, sy] = [pole.x + Math.cos(a * TAU) * r * 0.1 * b, pole.y + Math.sin(a * TAU) * r * 0.1 * b];
          const path = follow(field, sx, sy, (Math.sign(pole.q) * long) / 5, 5);
          const [ex, ey] = path[path.length - 1];
          if (!magnet || !field(ex, ey).covered) spikes.push({ path, w: Math.max(1.2 * px, r * mix(0.02, 0.046, d)) });
        }
      }
    });
    const spike = ({ path, w }: { path: Dot[]; w: number }, dx: number, dy: number) => {
      const last = path.length - 1;
      if (last < 1) return;
      const sides = path.map(([x, y], i): Dot => {
        const [ax, ay] = path[Math.max(0, i - 1)];
        const [bx, by] = path[Math.min(last, i + 1)];
        const d = Math.hypot(bx - ax, by - ay) || 1;
        const half = (w / 2) * (1 - (i / last) ** 1.6);
        return [(-(by - ay) / d) * half, ((bx - ax) / d) * half];
      });
      trace(ctx, [...path.map(([x, y], i): Dot => [x + sides[i][0] + dx, y + sides[i][1] + dy]), ...path.map(([x, y], i): Dot => [x - sides[i][0] + dx, y - sides[i][1] + dy]).reverse()]);
      ctx.closePath();
    };
    for (const [color, dx, dy] of [[withAlpha(shade, 0.22), 0.006, 0.01], [dust, 0, 0]] as const) {
      ctx.fillStyle = color;
      for (const item of spikes) {
        ctx.beginPath();
        spike(item, dx, dy);
        ctx.fill();
      }
    }
    ctx.strokeStyle = glint;
    ctx.lineWidth = Math.max(0.6 * px, 0.0014);
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (const { path, w } of spikes) if (w * unit > 2.4) trace(ctx, path.slice(1, 4).map(([x, y]): Dot => [x - w * 0.12, y - w * 0.2]));
    ctx.stroke();

    // ── Plus and minus signs, on top of the dust ──
    for (const { x, y, r, turn, kind, colors } of magnets) {
      if (!seen(x, y, r * 1.2)) continue;
      const thin = px / r;
      const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
      for (const { x: sx, y: sy, plus, size } of kind.signs) {
        const base = plus ? colors[0] : colors[1];
        const mark = contrastingColor(base, [lerpColor(pale, '#ffffff', 0.6), ink], 2);
        const w = Math.max(size * 0.42, 1.4 * thin);
        const rim = size * 0.16;
        ctx.save();
        ctx.translate(x + (sx * cos - sy * sin) * r, y + (sx * sin + sy * cos) * r);
        ctx.scale(r, r);
        for (const [color, wide, long] of [[base, w + rim * 2, size + rim], [mark, w, size]] as const) {
          line(ctx, color, wide, [[-long, 0], [long, 0]], 'butt');
          if (plus) line(ctx, color, wide, [[0, -long], [0, long]], 'butt');
        }
        ctx.restore();
      }
    }

    // ── Nails, screws, keys and compasses ──
    const metalBase = night ? lerpColor(pale, ink, 0.3) : lerpColor(ink, pale, 0.4);
    const metal: Metal = { light: lerpColor(pale, '#ffffff', 0.7), body: metalBase, dark: lerpColor(metalBase, shade, 0.6), hole: paper };
    const brassBase = visible(nearestHue(bright, 44));
    const brass: Metal = { light: lerpColor(brassBase, '#ffffff', 0.6), body: brassBase, dark: lerpColor(brassBase, shade, 0.5), hole: paper };
    for (const { x, y, r, turn, kind, accent, colors } of things) {
      if (!seen(x, y, r * 1.2)) continue;
      ctx.save();
      ctx.translate(x, y);
      disc(ctx, withAlpha(shade, 0.14), r * 0.08, r * 0.14, r * (kind === 'compass' ? 1.08 : kind === 'nut' ? 0.8 : 0));
      if (kind === 'compass') {
        ctx.scale(r, r);
        drawCompass(ctx, turn, brass, lerpColor(pale, '#ffffff', 0.4), ink, colors);
      } else {
        const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
        if (kind !== 'nut') line(ctx, withAlpha(shade, 0.2), r * 0.24, [[-cos * r * 0.85 + r * 0.09, -sin * r * 0.85 + r * 0.16], [cos * r * 0.85 + r * 0.09, sin * r * 0.85 + r * 0.16]]);
        ctx.rotate(turn);
        ctx.scale(r, r);
        drawThing(ctx, kind, metal, accent, (1.2 * px) / r);
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
