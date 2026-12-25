import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'leafSize', label: 'Leaf Size', min: 0.75, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'papers', label: 'Papers (few to many)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'starriness', label: 'Starriness', min: 0.25, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
/** Distances between two stems and between two joints of a stem, as shares of the short side. */
const COLUMN = 0.74;
const JOINT = 0.34;
/** Distance between two rivers of stars, measured across them. */
const RIVERS = 1.5;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (t: number) => Math.max(0, Math.min(1, t));

interface Paint {
  ink: string;
  pale: string;
  gold: string;
  /** Strong paper colours. */
  papers: string[];
  string: string;
  shadow: string;
  /** Thin edge that keeps a paper apart from leaves and papers of its own colour. */
  rim: string;
  /** Pixels in one unit. */
  px: number;
}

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

function disc(ctx: Ctx, x: number, y: number, rx: number, ry: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
  ctx.fill();
}

// ── Bamboo ──────────────────────────────────────────────────────────────────

/** Half of a pointed leaf along +x with length 1, on one side of its rib. */
function halfLeaf(ctx: Ctx, side: 1 | -1, bend: number) {
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(0.12, side * 0.125 + bend * 0.02, 0.5, side * 0.125 + bend * 0.3, 1, bend);
  ctx.quadraticCurveTo(0.5, bend * 0.22, 0, 0);
}

function drawFan(ctx: Ctx, x: number, y: number, heading: number, size: number, colors: readonly string[], rand: Rand, split: boolean) {
  const [count, tone] = rolls(rand, 2);
  const leaves = 3 + Math.floor(count * 3);
  const order = Array.from({ length: leaves }, (_, i) => i).sort((a, b) => Math.abs(b - (leaves - 1) / 2) - Math.abs(a - (leaves - 1) / 2));
  for (const i of order) {
    const [turn, long, bend, shade] = rolls(rand, 4);
    const angle = heading + (i / (leaves - 1) - 0.5) * 1.75 + (turn - 0.5) * 0.24;
    const length = size * (1.08 - Math.abs(i / (leaves - 1) - 0.5) * 0.7) * (0.84 + long * 0.3);
    const color = colors[Math.floor((tone + shade * 0.7) * colors.length) % colors.length];
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.scale(length, length);
    const curve = (bend - 0.3) * 0.22 * (Math.cos(angle) < 0 ? -1 : 1);
    ctx.fillStyle = color;
    ctx.beginPath();
    halfLeaf(ctx, 1, curve);
    halfLeaf(ctx, -1, curve);
    ctx.fill();
    if (split) {
      ctx.fillStyle = withAlpha(colors[0], 0.55);
      ctx.beginPath();
      halfLeaf(ctx, Math.cos(angle) < 0 ? -1 : 1, curve);
      ctx.fill();
    }
    ctx.restore();
  }
}

/** A stem that never ends: joints at whole numbers of `JOINT`. */
interface Stem {
  x: number;
  shift: number;
  lean: number;
  phase: number;
  width: number;
}

const stemX = (stem: Stem, y: number) => stem.x + stem.lean * y + 0.035 * Math.sin(y * 1.7 + stem.phase);

function drawStem(ctx: Ctx, stem: Stem, from: number, to: number, color: string, paint: Paint) {
  const { ink, pale, px } = paint;
  const [dark, light] = [lerpColor(color, ink, 0.42), lerpColor(color, pale, 0.5)];
  for (let n = from; n <= to; n++) {
    const [top, low] = [(n + stem.shift) * JOINT, (n + 1 + stem.shift) * JOINT];
    const w = stem.width;
    const [x0, x1] = [stemX(stem, top), stemX(stem, low)];
    const side = (s: number): Dot[] => Array.from({ length: 7 }, (_, i) => {
      const t = i / 6;
      const swell = 1 + 0.2 * Math.abs(t - 0.5) ** 3 * 8;
      return [lerp(x0, x1, t) + s * w * 0.5 * swell, lerp(top + 0.004, low - 0.004, t)];
    });
    fillShape(ctx, color, [...side(-1), ...side(1).reverse()]);
    if (px > 90) {
      fillShape(ctx, dark, [...side(0.36), ...side(1).reverse()]);
      line(ctx, light, w * 0.13, side(-0.5).slice(1, 6));
    }
    line(ctx, dark, Math.max(0.006, 1.2 / px), [[x1 - w * 0.62, low - 0.003], [x1 + w * 0.62, low - 0.003]]);
    line(ctx, light, Math.max(0.004, 0.9 / px), [[x1 - w * 0.56, low + 0.005], [x1 + w * 0.5, low + 0.005]]);
  }
}

// ── Ornaments: they hang from (0, 0) on a string ────────────────────────────

type Ornament = (ctx: Ctx, color: string, second: string, paint: Paint, rand: Rand) => void;

const wishPaper: Ornament = (ctx, color, second, paint, rand) => {
  const { ink, pale, px, shadow } = paint;
  const [turnRoll, swing, long, blank, border] = rolls(rand, 5);
  const [w, h] = [0.082, 0.235 + long * 0.045];
  // Most papers face us; the wind turns some of them edge-on.
  const turn = (turnRoll - 0.5) * 2;
  const face = Math.max(0.09, Math.cos(turn ** 3 * 1.5));
  const far = Math.sin(turn ** 3 * 1.5) * 0.03;
  const drop = 0.03;
  ctx.save();
  ctx.rotate((swing - 0.5) * 0.24);
  line(ctx, paint.string, Math.max(0.0035, 0.8 / px), [[0, 0], [0.002, drop + 0.012]]);
  const half = (w / 2) * face;
  /** Place on the paper: `u` across from -1 to 1, `v` down from 0 to 1. */
  const at = (u: number, v: number): Dot => [
    u * half + 0.012 * Math.sin(v * 2.6 + swing * 6) * v,
    drop + v * h + u * far * (v - 0.35) + (1 - face) * 0.006 * Math.sin(v * 5),
  ];
  const edge = (u: number, a: number, b: number): Dot[] => Array.from({ length: 9 }, (_, i) => at(u, lerp(a, b, i / 8)));
  const sheet = [...edge(-1, 0, 1), ...edge(1, 1, 0)];
  if (px > 130) {
    ctx.save();
    ctx.translate(0.011, 0.013);
    fillShape(ctx, shadow, sheet);
    ctx.restore();
  }
  fillShape(ctx, turn < -0.55 ? lerpColor(color, pale, 0.4) : color, sheet);
  line(ctx, paint.rim, Math.max(0.004, 1 / px), [...sheet, sheet[0]]);
  if (face < 0.45) {
    line(ctx, lerpColor(color, ink, 0.35), Math.max(0.004, 1 / px), edge(turn > 0 ? 1 : -1, 0, 1));
  }
  const mark = contrastingColor(color, [ink, pale], 3);
  const [hx, hy] = at(0, 0.055);
  disc(ctx, hx, hy, 0.0085 * Math.max(0.5, face), 0.0085, second);
  disc(ctx, hx, hy, 0.004, 0.004, mark);
  if (px > 130 && face > 0.4) {
    if (border < 0.55) line(ctx, second, 0.0045, [...edge(-0.8, 0.13, 0.96), ...edge(0.8, 0.96, 0.13), at(-0.8, 0.13)]);
    // Two or three columns of quick brush writing.
    const columns = blank < 0.35 ? 3 : 2;
    for (let c = 0; c < columns; c++) {
      const u = (c - (columns - 1) / 2) * (columns === 3 ? -0.5 : -0.62);
      const [end, wave] = rolls(rand, 2);
      const strokes = Math.floor((0.62 + end * 0.3) * (c === columns - 1 ? 7 : 11));
      ctx.strokeStyle = mark;
      ctx.lineWidth = 0.0056;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i < strokes; i++) {
        const v = 0.2 + i * 0.066;
        const s = 0.13 + 0.09 * Math.sin(i * 2.4 + wave * 9);
        const [a, b, d] = [at(u - s, v), at(u + s, v + 0.018), at(u - s * 0.3, v + 0.045)];
        ctx.moveTo(a[0], a[1]);
        ctx.quadraticCurveTo(b[0], b[1], d[0], d[1]);
      }
      ctx.stroke();
    }
  } else if (face > 0.5) {
    for (const u of [-0.4, 0.4]) line(ctx, mark, Math.max(0.006, 0.9 / px), edge(u, 0.24, u < 0 ? 0.68 : 0.84));
  }
  ctx.restore();
};

const paperChain: Ornament = (ctx, color, second, paint, rand) => {
  const [count, swing] = rolls(rand, 2);
  const rings = 6 + Math.floor(count * 4);
  const px = Math.max(0.0085, 1.5 / paint.px);
  ctx.save();
  ctx.rotate((swing - 0.5) * 0.2);
  line(ctx, paint.string, Math.max(0.0035, 0.8 / paint.px), [[0, 0], [0, 0.03]]);
  for (const pass of [0, 1]) {
    for (let i = pass; i < rings; i += 2) {
      const [x, y] = [0.006 * Math.sin(i * 0.8 + swing * 6), 0.045 + i * 0.0285];
      const tone = [color, second, paint.pale, paint.gold][i % 4];
      ctx.strokeStyle = tone;
      ctx.lineWidth = px * (pass ? 1.25 : 1);
      ctx.beginPath();
      ctx.ellipse(x, y, pass ? 0.0075 : 0.02, 0.0185, 0, 0, TAU);
      ctx.stroke();
    }
  }
  ctx.restore();
};

const paperNet: Ornament = (ctx, color, _second, paint, rand) => {
  const [swing, long, full] = rolls(rand, 3);
  const rows = 8 + Math.floor(long * 3);
  const columns = paint.px > 130 ? 6 : 4;
  const step = 0.027;
  const reach = (r: number) => 0.014 + (0.034 + full * 0.012) * Math.sin(Math.min(1, (r / rows) * 1.25) * Math.PI * 0.62);
  const knot = (r: number, j: number): Dot => [((j + (r % 2) * 0.5) / columns - 0.5) * 2 * reach(r), 0.045 + r * step + 0.008 * Math.cos(((j + (r % 2) * 0.5) / columns - 0.5) * 3)];
  ctx.save();
  ctx.rotate((swing - 0.5) * 0.2);
  line(ctx, paint.string, Math.max(0.0035, 0.8 / paint.px), [[0, 0], [0, 0.03]]);
  fillShape(ctx, withAlpha(color, 0.22), [...Array.from({ length: rows + 1 }, (_, r): Dot => [-reach(r), 0.045 + r * step]), ...Array.from({ length: rows + 1 }, (_, r): Dot => [reach(rows - r), 0.045 + (rows - r) * step])]);
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(0.0062, 1 / paint.px);
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let r = 0; r < rows; r++) {
    const last = columns - (r % 2);
    for (let j = 0; j <= last; j++) {
      const from = knot(r, j);
      for (const next of r % 2 ? [j, j + 1] : [j - 1, j]) {
        if (next < 0 || next > columns - ((r + 1) % 2)) continue;
        trace(ctx, [from, knot(r + 1, next)]);
      }
    }
  }
  ctx.stroke();
  ctx.beginPath();
  ctx.fillStyle = color;
  ctx.roundRect(-0.02, 0.026, 0.04, 0.02, 0.004);
  const w = reach(rows);
  ctx.roundRect(-w - 0.004, 0.045 + rows * step - 0.002, w * 2 + 0.008, 0.016, 0.004);
  ctx.fill();
  ctx.restore();
};

const paperStar: Ornament = (ctx, color, second, paint, rand) => {
  const [size, turn, drop] = rolls(rand, 3);
  const r = 0.05 + size * 0.02;
  const y = 0.05 + drop * 0.05 + r;
  line(ctx, paint.string, Math.max(0.0035, 0.8 / paint.px), [[0, 0], [0, y - r]]);
  ctx.save();
  ctx.translate(0, y);
  ctx.rotate((turn - 0.5) * 0.4);
  const tip = (i: number): Dot => {
    const a = -Math.PI / 2 + (i / 10) * TAU;
    const d = i % 2 ? r * 0.46 : r;
    return [Math.cos(a) * d, Math.sin(a) * d];
  };
  const dark = lerpColor(color, paint.ink, 0.28);
  for (let i = 0; i < 10; i += 2) {
    fillShape(ctx, color, [[0, 0], tip(i + 9), tip(i)]);
    fillShape(ctx, dark, [[0, 0], tip(i), tip(i + 1)]);
  }
  ctx.restore();
  for (const x of [-0.01, 0.01]) line(ctx, second, Math.max(0.006, 1 / paint.px), [[x * 0.6, y + r * 0.5], [x, y + r + 0.03], [x * 1.8, y + r + 0.075]]);
};

const smallLantern: Ornament = (ctx, color, second, paint, rand) => {
  const [size, swing] = rolls(rand, 2);
  const { ink, pale, gold, px } = paint;
  const [rx, ry] = [0.045 + size * 0.012, 0.058 + size * 0.012];
  const y = 0.05 + ry;
  ctx.save();
  ctx.rotate((swing - 0.5) * 0.16);
  line(ctx, paint.string, Math.max(0.0035, 0.8 / px), [[0, 0], [0, y - ry]]);
  disc(ctx, 0, y, rx * 1.7, ry * 1.55, withAlpha(gold, 0.16));
  disc(ctx, 0, y, rx, ry, color);
  disc(ctx, 0, y + ry * 0.12, rx * 0.62, ry * 0.66, lerpColor(color, contrastingColor(color, [gold, pale], 1.2), 0.45));
  ctx.strokeStyle = lerpColor(color, ink, 0.4);
  ctx.lineWidth = Math.max(0.0034, 0.7 / px);
  ctx.beginPath();
  for (const t of px > 130 ? [-0.66, -0.4, -0.13, 0.13, 0.4, 0.66] : [-0.45, 0, 0.45]) {
    const w = rx * Math.sqrt(1 - t * t);
    ctx.moveTo(-w, y + t * ry);
    ctx.quadraticCurveTo(0, y + t * ry + 0.011, w, y + t * ry);
  }
  ctx.stroke();
  ctx.fillStyle = contrastingColor(color, [ink, pale], 1.8);
  ctx.beginPath();
  ctx.roundRect(-rx * 0.46, y - ry * 1.02, rx * 0.92, ry * 0.2, 0.003);
  ctx.roundRect(-rx * 0.46, y + ry * 0.84, rx * 0.92, ry * 0.2, 0.003);
  ctx.fill();
  for (const x of [-0.008, 0, 0.008]) line(ctx, second, Math.max(0.0045, 0.8 / px), [[x * 0.4, y + ry], [x, y + ry + 0.05]]);
  ctx.restore();
};

/** A ball of paper blossoms with long streamers. */
const streamerBall: Ornament = (ctx, color, second, paint, rand) => {
  const { pale, ink, gold, px } = paint;
  const [swing, long] = rolls(rand, 2);
  const [y, r] = [0.085, 0.052];
  ctx.save();
  ctx.rotate((swing - 0.5) * 0.14);
  line(ctx, paint.string, Math.max(0.0035, 0.8 / px), [[0, 0], [0, y - r]]);
  const tones = [color, second, pale, gold, color];
  for (const k of [0, 4, 1, 3, 2]) {
    const x = (k - 2) * 0.0165;
    const reach = 0.15 + long * 0.05 + (k % 2) * 0.018;
    const wave = (t: number) => x * (1 + t * 0.35) + 0.007 * Math.sin(t * 7 + k * 1.3 + swing * 6);
    const side = (s: number): Dot[] => Array.from({ length: 9 }, (_, i) => [wave(i / 8) + s * 0.0088, y + r * 0.6 + (i / 8) * reach]);
    fillShape(ctx, tones[k], [...side(-1), [wave(1), y + r * 0.6 + reach - 0.012], ...side(1).reverse()]);
  }
  disc(ctx, 0, y, r, r, lerpColor(color, ink, 0.25));
  for (let i = 0; i < 9; i++) {
    const [d, a] = i === 0 ? [0, 0] : [r * 0.68, (i / 8) * TAU];
    const [x, v, s] = [Math.cos(a) * d, y + Math.sin(a) * d, i === 0 ? 0.45 : 0.36];
    ctx.fillStyle = i % 2 ? color : lerpColor(color, pale, 0.35);
    ctx.beginPath();
    for (let p = 0; p < 5; p++) {
      const b = (p / 5) * TAU + a;
      ctx.moveTo(x, v);
      ctx.arc(x + Math.cos(b) * r * s * 0.55, v + Math.sin(b) * r * s * 0.55, r * s * 0.52, 0, TAU);
    }
    ctx.fill();
    disc(ctx, x, v, r * 0.1, r * 0.1, contrastingColor(color, [gold, pale, ink], 1.5));
  }
  ctx.restore();
};

const paperCrane: Ornament = (ctx, color, second, paint, rand) => {
  const [swing, flip, size] = rolls(rand, 3);
  const s = 0.1 + size * 0.025;
  const { ink, pale, px } = paint;
  line(ctx, paint.string, Math.max(0.0035, 0.8 / px), [[0, 0], [0, 0.09]]);
  ctx.save();
  ctx.translate(0, 0.09 + s * 0.35);
  ctx.rotate((swing - 0.5) * 0.3);
  ctx.scale(flip < 0.5 ? s : -s, s);
  const [dark, light] = [lerpColor(color, ink, 0.3), lerpColor(color, pale, 0.4)];
  fillShape(ctx, dark, [[-0.1, 0.05], [0.12, 0.05], [0.42, -0.78]]);
  fillShape(ctx, light, [[-0.2, 0.05], [-0.9, -0.42], [-0.02, 0.32]]);
  fillShape(ctx, color, [[0.1, 0.02], [0.66, -0.5], [0.9, -0.34], [0.68, -0.38], [0.14, 0.3]]);
  fillShape(ctx, color, [[-0.32, 0.02], [0.3, 0.02], [0.02, 0.36]]);
  fillShape(ctx, light, [[-0.18, 0.02], [0.24, 0.05], [-0.3, -0.86]]);
  fillShape(ctx, second, [[-0.18, 0.02], [0.02, 0.03], [-0.3, -0.86]]);
  ctx.restore();
  line(ctx, second, Math.max(0.006, 1 / px), [[0, 0.09 + s * 0.7], [0.004, 0.13 + s]]);
};

const ORNAMENTS: readonly [Ornament, number][] = [
  [wishPaper, 0.6], [paperChain, 0.08], [paperNet, 0.08], [paperStar, 0.08], [smallLantern, 0.07], [streamerBall, 0.05], [paperCrane, 0.04],
];

function sparkle(ctx: Ctx, x: number, y: number, r: number) {
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    const d = i % 2 ? r * 0.3 : r;
    if (i === 0) ctx.moveTo(x + d, y);
    else ctx.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
  }
  ctx.closePath();
}

// scheme-mode: semantic — bg sky, the nearest blue for the star river and green for bamboo, all colours for papers
export const wishPaperBamboo: PatternGenerator = {
  name: 'wish-paper-bamboo',
  displayName: 'Wish Paper Bamboo',
  description:
    'Bamboo branches of the summer star festival, hung with narrow wish papers, paper chains, cut nets, stars, cranes and small lanterns under a river of stars. Tanabata, tanzaku, Milky Way.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const leafSize = getParam(options, paramDefs, 'leafSize');
    const papers = getParam(options, paramDefs, 'papers');
    const starriness = getParam(options, paramDefs, 'starriness');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const look = rolls(place(0), 6);

    // ── Colours
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.35);
    const pool = visible.length > 0 ? visible : fgColors;
    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const blue = nearestHue(withoutColor(pool, ink), 215);
    const green = nearestHue(withoutColor(pool, blue), 135);
    const gold = nearestHue(pool, 46);
    const water = night ? lerpColor(bg, blue, 0.42) : lerpColor(blue, ink, 0.12);
    // With few colours the leaves would vanish in a strong river.
    const deep = contrastRatio(water, green) < 1.35 ? lerpColor(bg, blue, 0.4) : water;
    const unit = Math.min(width, height) / granularity;
    const strong = pool.filter((color) => contrastRatio(color, bg) >= (night ? 2.2 : 1.5) && color !== green);
    const paint: Paint = {
      ink,
      pale,
      gold,
      papers: [...(strong.length > 0 ? strong : pool), contrastingColor(bg, [pale, lerpColor(pool[0], pale, 0.6)], 1.4)],
      string: contrastingColor(bg, [lerpColor(gold, ink, 0.2), ink, pale], 1.6),
      shadow: withAlpha(ink, night ? 0.4 : 0.18),
      rim: lerpColor(bg, pale, 0.5),
      px: unit,
    };
    const small = clamp01((230 - unit) / 110);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const seen = pictureTest({ width, height }, { unit });
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // ── Rivers of stars: across the picture, always one near the middle
    const slope = (look[0] < 0.5 ? -1 : 1) * (0.26 + look[1] * 0.3);
    const [cos, sin] = [Math.cos(slope), Math.sin(slope)];
    const drift = (look[2] - 0.5) * 0.35;
    const bankAt = (river: number, a: number, side: number) =>
      river * RIVERS + drift + 0.06 * Math.sin(a * 2.1 + look[3] * TAU + river * 2) + side * (0.2 + 0.035 * Math.sin(a * 3.3 + side * 1.7 + river));
    const reach = halfX * Math.abs(cos) + halfY * Math.abs(sin) + 0.1;
    const across = halfX * Math.abs(sin) + halfY * Math.abs(cos) + 0.4;
    ctx.save();
    ctx.rotate(slope);
    const bands: [number, string][] = [
      [1.3, lerpColor(bg, deep, 0.25)],
      [1.12, lerpColor(bg, deep, 0.52)],
      [0.94, deep],
      [0.5, lerpColor(deep, night ? blue : ink, 0.22)],
      [0.2, lerpColor(deep, night ? pale : blue, night ? 0.2 : 0.5)],
    ];
    const lastRiver = Math.ceil((across + 0.4) / RIVERS);
    for (let river = -lastRiver; river <= lastRiver; river++) {
      for (const [k, [scale, color]] of bands.entries()) {
        const edge = (side: number): Dot[] => {
          const points: Dot[] = [];
          for (let i = Math.floor(-reach / 0.06); i <= Math.ceil(reach / 0.06); i++) {
            const a = i * 0.06;
            const middle = (bankAt(river, a, 1) + bankAt(river, a, -1)) / 2;
            points.push([a, lerp(middle, bankAt(river, a, side), scale) + 0.02 * Math.sin(a * 5 + k * 2.4 + side)]);
          }
          return points;
        };
        fillShape(ctx, color, [...edge(-1), ...edge(1).reverse()]);
      }
    }
    // Stars belong to cells of the turned plane, dense in a river and rare outside.
    const cell = 0.052 * (1 + small * 0.7);
    const starInk = contrastingColor(deep, [pale, gold, bg], 2.4);
    const skyStar = contrastingColor(bg, [gold, blue, ink], 1.35);
    const inTurned = pictureTest({ width, height }, { unit, angle: slope });
    for (let j = Math.floor(-across / cell); j <= Math.ceil(across / cell); j++) {
      for (let i = Math.floor(-reach / cell); i <= Math.ceil(reach / cell); i++) {
        if (!inTurned(i * cell, j * cell, cell)) continue;
        const own = place(1, i, j);
        const [there, dx, dy, size, kind] = rolls(own, 5);
        const [a, b] = [(i + dx) * cell, (j + dy) * cell];
        const river = Math.round((b - drift) / RIVERS);
        const middle = (bankAt(river, a, 1) + bankAt(river, a, -1)) / 2;
        const from = Math.abs(b - middle) / (bankAt(river, a, 1) - middle);
        const inside = from < 0.94;
        const chance = inside ? (1.08 - from * 0.62) * starriness : 0.09 * starriness + (from < 1.3 ? 0.1 : 0);
        if (there > chance) continue;
        const r = Math.max(0.0032 + size ** 4 * 0.011, 0.7 / unit) * (inside ? 1 : 1.25);
        ctx.fillStyle = inside ? (kind < 0.16 ? contrastingColor(deep, [gold, pale], 1.5) : starInk) : skyStar;
        ctx.beginPath();
        if (size > 0.8 || !inside) sparkle(ctx, a, b, r * 2.5);
        else ctx.arc(a, b, r, 0, TAU);
        ctx.fill();
      }
    }
    // The two stars that meet once a year, one on each bank.
    const pair = 2.6;
    for (let river = -lastRiver; river <= lastRiver; river++) {
      for (let i = Math.floor(-reach / pair) - 1; i * pair <= reach + pair; i++) {
        const own = rolls(place(2, river, i), 2);
        for (const side of [-1, 1]) {
          const a = (i + 0.5 + (own[0] - 0.5) * 0.5) * pair + side * 0.16;
          const b = bankAt(river, a, side) + side * 0.13;
          disc(ctx, a, b, 0.075, 0.075, withAlpha(gold, 0.16));
          disc(ctx, a, b, 0.05, 0.05, withAlpha(gold, 0.24));
          ctx.fillStyle = contrastingColor(bg, [gold, ink, pale], 1.35);
          ctx.beginPath();
          sparkle(ctx, a, b, 0.058);
          ctx.fill();
        }
      }
    }
    ctx.restore();

    // ── Bamboo
    const lean = (look[4] - 0.5) * 0.24;
    const stems = (layer: number, spacing: number, thick: number): { col: number; stem: Stem }[] => {
      const shift = place(3, layer)();
      const wide = halfX + Math.abs(lean) * halfY + 0.75;
      const list: { col: number; stem: Stem }[] = [];
      for (let col = Math.floor(-wide / spacing - shift) - 1; col <= Math.ceil(wide / spacing - shift) + 1; col++) {
        const [dx, dy, phase, size] = rolls(place(4, layer, col), 4);
        list.push({ col, stem: { x: (col + shift + (dx - 0.5) * 0.3) * spacing, shift: dy, lean, phase: phase * TAU, width: thick * (0.8 + size * 0.45) } });
      }
      return list;
    };
    const span = (stem: Stem, extra: number): [number, number] => [Math.floor((-halfY - extra) / JOINT - stem.shift), Math.ceil((halfY + extra) / JOINT - stem.shift)];

    // Far bamboo is a single dim tint.
    const dim = lerpColor(bg, lerpColor(green, blue, 0.35), night ? 0.36 : 0.34);
    if (small < 0.9) {
      for (const { col, stem } of stems(0, COLUMN * 0.62, 0.02)) {
        const [from, to] = span(stem, 0.1);
        for (let n = from; n <= to; n++) {
          const own = place(5, col, n);
          const y = (n + stem.shift) * JOINT;
          line(ctx, dim, stem.width, [[stemX(stem, y + 0.006), y + 0.006], [stemX(stem, y + JOINT - 0.006), y + JOINT - 0.006]], 'butt');
          const [side, long] = rolls(own, 2);
          const s = side < 0.5 ? -1 : 1;
          const x = stemX(stem, y);
          const [tx, ty] = [x + s * (0.1 + long * 0.12), y - 0.05];
          if (!seen(tx, ty, 0.2)) continue;
          line(ctx, dim, 0.006, [[x, y], [tx, ty]]);
          drawFan(ctx, tx, ty, s > 0 ? 0.6 : Math.PI - 0.6, 0.11 * leafSize, [dim], own, false);
        }
      }
    }

    const cane = lerpColor(green, gold === green ? pale : gold, 0.28);
    const leaves = [lerpColor(green, ink, 0.34), green, lerpColor(green, pale, 0.22), lerpColor(green, gold, 0.25), lerpColor(green, ink, 0.14)];
    const near = stems(1, COLUMN, 0.034);
    const twig = lerpColor(cane, ink, 0.35);
    for (const { stem } of near) {
      const [from, to] = span(stem, 0.05);
      drawStem(ctx, stem, from, to, cane, paint);
    }

    // Lower branches first, so what hangs from above stays in front.
    interface Branch {
      y: number;
      x: number;
      side: 1 | -1;
      own: Rand;
      hang: Rand;
    }
    const branches: Branch[] = [];
    for (const { col, stem } of near) {
      const [from, to] = span(stem, 0.55);
      for (let n = from; n <= to; n++) {
        const y = (n + stem.shift) * JOINT;
        const x = stemX(stem, y);
        if (seen(x, y, 0.62)) branches.push({ x, y, side: (n + col) % 2 === 0 ? 1 : -1, own: place(6, col, n), hang: place(7, col, n) });
      }
    }
    branches.sort((a, b) => b.y - a.y);
    const swell = 1 + small * 0.22;
    for (const { x, y, side, own, hang } of branches) {
      const [long, rise, tip] = rolls(own, 3);
      const length = 0.34 + long * 0.13;
      const [p1, p2]: Dot[] = [[x + side * length * 0.42, y - 0.1 - rise * 0.07], [x + side * length, y - 0.03 + tip * 0.07]];
      const at = (t: number): Dot => [
        (1 - t) ** 2 * x + 2 * t * (1 - t) * p1[0] + t * t * p2[0],
        (1 - t) ** 2 * y + 2 * t * (1 - t) * p1[1] + t * t * p2[1],
      ];
      const curve = Array.from({ length: 11 }, (_, i) => at(i / 10));
      line(ctx, twig, Math.max(0.009, 1.2 / unit), curve);
      const size = 0.15 * leafSize * swell;
      for (const [k, t] of (small > 0.6 ? [0.5, 1] : [0.3, 0.55, 0.8, 1]).entries()) {
        const [fx, fy] = at(t);
        const up = k % 2 === 0 && t < 1;
        const heading = up ? -0.62 : 0.5 + (t === 1 ? 0 : 0.35);
        const [ex, ey]: Dot = t === 1 ? [fx, fy] : [fx + side * 0.03, fy + (up ? -0.03 : 0.025)];
        if (t < 1) line(ctx, twig, Math.max(0.005, 1 / unit), [[fx, fy], [ex, ey]]);
        drawFan(ctx, ex, ey, side > 0 ? heading : Math.PI - heading, size * (t === 1 ? 1.1 : 0.88), leaves, own, unit > 110);
      }
      const hooks = [0.93, 0.42, 0.68];
      for (const [k, t] of hooks.entries()) {
        const [there, kind, color, second, jitter] = rolls(hang, 5);
        const inner = place(8, Math.round(x * 512), Math.round(y * 512), k);
        if (k === 0 ? false : there > (papers - 0.2) * (k === 1 ? 1.1 : 0.78) * (1 - small * 0.45)) continue;
        const [hx, hy] = at(t + (jitter - 0.5) * 0.08);
        let roll = kind;
        let ornament = ORNAMENTS[0][0];
        for (const [draw, share] of ORNAMENTS) {
          ornament = draw;
          roll -= share;
          if (roll < 0) break;
        }
        const main = pick(paint.papers, color);
        const other = contrastingColor(main, [pick(withoutColor(paint.papers, main), second), gold, pale, ink], 1.4);
        ctx.save();
        ctx.translate(hx, hy);
        const s = swell * (0.92 + second * 0.22);
        ctx.scale(s, s);
        ornament(ctx, main, other, paint, inner);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
