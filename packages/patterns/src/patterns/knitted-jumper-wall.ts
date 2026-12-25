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
import { contrastingColor, forkPlaces, nearestHue, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'jumperSize', label: 'Jumper Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stitch', label: 'Stitch Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'motifs', label: 'Knitted Pictures (some to all)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const wrap = (n: number, length: number) => ((n % length) + length) % length;
const luminance = (color: string) => contrastRatio(color, '#000000');

// ── Colours ─────────────────────────────────────────────────────────────────

/** k black, w white, r red, o orange, y yellow, g green, e deep green, b blue, s sky, p pink, v violet, n brown. */
type Role = 'k' | 'w' | 'r' | 'o' | 'y' | 'g' | 'e' | 'b' | 's' | 'p' | 'v' | 'n';

/** Wished hue, and how deep the colour is when a palette has only tints to offer. */
const ROLES: readonly [Role, number, number][] = [
  ['r', 4, 0.6],
  ['y', 46, 0.18],
  ['g', 140, 0.5],
  ['b', 215, 0.74],
  ['o', 28, 0.36],
  ['p', 335, 0.28],
  ['v', 280, 0.62],
  ['s', 195, 0.22],
  ['e', 150, 0.8],
  ['n', 24, 0.76],
];

function far(a: string, b: string): number {
  const [p, q] = [hexToRgb(a), hexToRgb(b)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

/** Degrees between a colour and a hue; a grey is far from all of them. */
function hueGap(color: string, hue: number): number {
  const { h, s } = rgbToHsl(...hexToRgb(color));
  return s < 15 ? 180 : Math.min(Math.abs(h - hue), 360 - Math.abs(h - hue));
}

/** The same hue at the lightness of a pastel, without going grey. */
function paler(color: string): string {
  const { h, s, l } = rgbToHsl(...hexToRgb(color));
  return rgbToHex(...hslToRgb(h, s, Math.max(l, 74)));
}

function wools(all: readonly string[], light: string, dark: string): Record<Role, string> {
  // A blue black counts as black, not as the palette's blue.
  const chroma = (color: string) => Math.max(...hexToRgb(color)) - Math.min(...hexToRgb(color));
  const strongest = Math.max(...all.map(chroma));
  const vivid = all.filter((color) => chroma(color) >= Math.max(28, strongest * 0.3));
  const pool = vivid.length > 0 ? vivid : all;
  const colors: Partial<Record<Role, string>> = { k: lerpColor(dark, light, 0.05), w: lerpColor(light, dark, 0.03) };
  let unused = pool;
  for (const [role, hue, depth] of ROLES) {
    const [any, own] = [nearestHue(pool, hue), nearestHue(unused, hue)];
    const near = hueGap(own, hue) < 45 ? own : any;
    const others = unused.filter((color) => color !== near);
    unused = others.length > 0 ? others : pool;
    let color = lerpColor(near, lerpColor(light, dark, depth), hueGap(near, hue) < 45 ? 0 : 0.65);
    // Orange may be mixed from red and yellow.
    if (role === 'o' && hueGap(own, hue) >= 45 && colors.r && colors.y) color = lerpColor(colors.r, colors.y, 0.5);
    if (role === 'n' || role === 'e') color = lerpColor(color, dark, 0.45);
    if (role === 's' || role === 'p') color = paler(color);
    const taken = Object.values(colors);
    for (let i = 0; i < 4 && taken.some((other) => far(other, color) < 42); i++) {
      color = lerpColor(color, depth < 0.5 ? light : dark, 0.22);
    }
    colors[role] = color;
  }
  return colors as Record<Role, string>;
}

// ── Charts: one letter is one stitch in that colour ─────────────────────────

/** Mirror the left half, whose last column is the middle. */
const mirror = (half: readonly string[]) => half.map((row) => row + [...row.slice(0, -1)].reverse().join(''));

interface Picture {
  chart: readonly string[];
  /** Wool colours that suit the picture. */
  grounds: string;
}
const PICTURES: readonly Picture[] = [
  // Reindeer
  { chart: mirror(['n..n.n...', 'n..n.n...', 'nnnn.n...', '...nnn...', '.....nn..', '......nnn', '.nn..nnnn', '..nnnnnnn', '....nkknn', '....nkknn', '....nnnnn', '....nnwww', '.....wwrr', '.....wwrr', '......www']), grounds: 'gswpy' },
  // Fox
  { chart: mirror(['oo.......', 'oko......', 'okko..ooo', 'ooooooooo', 'ooooooooo', 'oookkoooo', 'wwokkoooo', 'wwwoooooo', '.wwwwoooo', '..wwwwooo', '....wwwok', '......wkk', '.......ww']), grounds: 'bgvse' },
  // Robot
  { chart: mirror(['........r', '........s', '...ssssss', '...syysss', '...syysss', '...ssssss', '...sskkkk', '...ssssss', '.......ss', '.vvvvvvvv', '.v.vvyyvv', '.v.vvvvvv', '.s.vvrrrr', '...vvvvvv', '....vv...', '....kk...', '...kkk...']), grounds: 'ybowg' },
  // Cat
  { chart: mirror(['...k.....', '...kk....', '...kkk.kk', '...kkkkkk', '...kyykkk', '...kyykkk', '...kkkkkp', '...kkkkww', '....kkkkk', '...kkkkkk', '..kkkkkkw', '..kkkkkww', '..kkkkkww', '..kkkkkkw', '..kkwkkkk']), grounds: 'poswy' },
  // Snowman
  { chart: mirror(['.....kkkk', '.....kkkk', '.....rrrr', '...kkkkkk', '....wwwww', '....wwkww', '....wwwwo', '....wwwww', '...rrrrrr', 'n.wwwwwww', '.nwwwwwwk', '..nwwwwww', '..wwwwwwk', '..wwwwwww', '...wwwwww']), grounds: 'bgsve' },
  // Mushroom
  { chart: mirror(['.....rrrr', '...rrrrrr', '..rrwwrrr', '.rrrwwrrw', '.rrrrrrrw', 'rrwwrrrrr', 'rrwwrrwwr', 'rrrrrrwwr', '.wwwwwwww', '.....wwww', '.....wwww', '....wwwww', '..g.wwwww', '.ggggwwww']), grounds: 'sbyeo' },
  // Heart
  { chart: mirror(['..rrrr...', '.rrrrrr..', 'rrrrrrrr.', 'rrrrrrrrr', 'rrrrrrrrr', 'rrrrrrrrr', 'rrrrrrrrr', '.rrrrrrrr', '..rrrrrrr', '...rrrrrr', '....rrrrr', '.....rrrr', '......rrr', '.......rr', '........r']), grounds: 'wpsyk' },
  // Tree with candles
  { chart: mirror(['........y', '.......yy', '........g', '.......gg', '......ggg', '.....grgg', '......ggg', '.....gggy', '....ggggg', '...grgggg', '.....gggg', '....ggggr', '...ggyggg', '..ggggggg', '.......nn', '.......nn']), grounds: 'rwpos' },
  // Penguin
  { chart: mirror(['......kkk', '.....kkkk', '....kkkkk', '....kwwkk', '....kwkwk', '....kwwwo', '....kkwoo', '...rrrrrr', '..kkwwwww', '.kkkwwwww', '.kkkwwwww', '.k.kwwwww', '...kwwwww', '...kkwwww', '....ooo..']), grounds: 'syopg' },
  // Rocket
  { chart: mirror(['........w', '.......ww', '......www', '......www', '......wss', '......wss', '......www', '......www', '.....rwww', '....rrwww', '....rrwwr', '....r.www', '......rrr', '.......oo', '.......oy', '........y']), grounds: 'bvkge' },
  // Cactus
  { chart: mirror(['.......pp', '......ggg', '......gwg', '..g...ggg', '.ggg..gwg', '.gwg..ggg', '.ggggggwg', '..ggggggg', '......gwg', '......ggg', '....ooooo', '....ooooo', '.....oyoy', '.....oooo', '......ooo']), grounds: 'wypsv' },
  // Whale
  { chart: ['....s.s..........', '.....s...........', '.....s.......b.b.', '..bbbbbbb....bbb.', '.bbbbbbbbbb...b..', 'bbkbbbbbbbbbbbb..', 'bbbbbbbbbbbbbb...', 'bwwwwbbbbbbbb....', '.wwwwwwbbbbb.....', '..wwwwwwwbb......', '.................', 'ss.sss.sss.sss.ss', '..s...s...s...s..'], grounds: 'yorwp' },
  // Duck on the water
  { chart: ['....yyyy.........', '...yyyyyy........', '...ykyyyy........', 'ooyyyyyyy........', '.ooyyyyyy.......y', '....yyyyy.....yyy', '...yyyyyyyyyyyyyy', '..yyyyyyyyyyyyyy.', '.yyyyyoooooyyyy..', '.yyyyyyoooyyyyy..', '.yyyyyyyyyyyyy...', '..yyyyyyyyyyy....', '.................', 'ww.www.www.www.ww', '..w...w...w...w..'], grounds: 'bevrg' },
];

const BANDS: readonly (readonly string[])[] = [
  ['..a...', '.aaa..', 'aabaa.', '.aaa..', '..a...'],
  ['.a..', 'aaa.', '.a..'],
  ['a...', '.a.a', '..a.'],
  ['.a.a..', 'aaaaa.', 'aaaaa.', '.aaa..', '..a...'],
  ['..a...', '.aaa..', '..a...', '.aaa..', 'aaaaa.', '..b...'],
  ['a.', '.a'],
  ['a..a..a.', '.a.a.a..', '..aba...', 'aabbbaa.', '..aba...', '.a.a.a..', 'a..a..a.'],
  ['aaaa', 'b.b.', 'aaaa'],
];

interface Yarn {
  base: string;
  a: string;
  b: string;
  c: string;
  trim: string;
}
/** Colour of a stitch, counted from the left and from the top. */
type Chart = (col: number, row: number, cols: number, rows: number) => string;

const bandAt = (band: readonly string[], col: number, row: number, yarn: Yarn, first: string, second: string): string => {
  const letter = band[row][wrap(col, band[row].length)];
  return letter === 'a' ? first : letter === 'b' ? second : yarn.base;
};

type Design = (yarn: Yarn, wool: Record<Role, string>, picks: readonly number[]) => Chart;
const DESIGNS: readonly { chart: Design; cables?: boolean }[] = [
  // Bands from top to bottom
  {
    chart: (yarn, _, [first]) => {
      const start = Math.floor(first * BANDS.length);
      const rows: { band: readonly string[]; row: number; swap: boolean }[] = [];
      for (let i = 0; i < 5; i++) {
        const band = BANDS[(start + i * 3) % BANDS.length];
        band.forEach((_row, row) => rows.push({ band, row, swap: i % 2 > 0 }));
        rows.push({ band: ['.'], row: 0, swap: false }, { band: [i % 2 ? 'a' : 'b'], row: 0, swap: false }, { band: ['.'], row: 0, swap: false });
      }
      return (col, row, cols) => {
        const { band, row: at, swap } = rows[row % rows.length];
        return bandAt(band, col - Math.floor(cols / 2) + 2, at, yarn, swap ? yarn.b : yarn.a, swap ? yarn.a : yarn.b);
      };
    },
  },
  // Cables
  { chart: (yarn) => () => yarn.base, cables: true },
  // Round yoke
  {
    chart: (yarn, _, [first]) => {
      const [one, two] = [BANDS[Math.floor(first * 7)], BANDS[Math.floor(first * 7 + 3) % 7]];
      return (col, row, cols) => {
        const x = col - (cols - 1) / 2;
        const from = Math.round(Math.hypot(x * 0.82, row + 1.5) - cols * 0.2);
        const round = Math.round((Math.atan2(x, row + 3) * cols) / 2.2);
        if (from < 0) return yarn.trim;
        if (from < 1) return yarn.a;
        if (from < 1 + one.length) return bandAt(one, round, from - 1, { ...yarn, base: yarn.trim }, yarn.b, yarn.a);
        if (from === 2 + one.length) return yarn.a;
        if (from > 3 + one.length && from < 4 + one.length + two.length) return bandAt(two, round, from - 4 - one.length, yarn, yarn.trim, yarn.b);
        return from === 6 + one.length + two.length && col % 3 === 0 ? yarn.a : yarn.base;
      };
    },
  },
  // Sunset over the sea
  {
    chart: (_, wool) => (col, row, cols, rows) => {
      const [x, y] = [col - (cols - 1) / 2, row / rows];
      if (y > 0.62) {
        const glow = Math.abs(x) < cols * 0.17 * (1 - (y - 0.62) * 1.2) && row % 2 === 0;
        return glow ? wool.y : (row + Math.floor((col + (row % 4) * 2) / 4)) % 4 === 0 ? wool.s : wool.b;
      }
      if (Math.hypot(x, (row - rows * 0.62) * 0.86) < cols * 0.25) return wool.y;
      return [wool.v, wool.v, wool.r, wool.r, wool.o, wool.p][Math.min(5, Math.floor((y / 0.62) * 6))];
    },
  },
  // Stripes
  {
    chart: (yarn, _, [first]) => {
      const run = first < 0.5 ? [yarn.base, yarn.base, yarn.base, yarn.a, yarn.a, yarn.a] : [yarn.base, yarn.base, yarn.a, yarn.a, yarn.b, yarn.b, yarn.c, yarn.c];
      return (_col, row) => run[row % run.length];
    },
  },
  // Diamonds with a thin check
  {
    chart: (yarn) => (col, row, cols) => {
      const [w, h] = [Math.max(5, Math.round(cols / 6)), Math.max(6, Math.round(cols / 5))];
      const x = col - Math.floor(cols / 2);
      const [dx, dy] = [Math.abs(wrap(x + w, w * 2) - w) / w, Math.abs(wrap(row, h * 2) - h) / h];
      const line = Math.abs(dx + dy - 1) < 0.5 / w;
      if (line) return yarn.c;
      return dx + dy < 1 ? (Math.floor((x + w) / (w * 2)) % 2 === 0 ? yarn.a : yarn.b) : yarn.base;
    },
  },
  // Mountains at night
  {
    chart: (_, wool) => (col, row, cols, rows) => {
      const y = row / rows;
      const peak = (shift: number, wide: number) => Math.abs(wrap(col + shift, wide) - wide / 2) / (wide / 2);
      const [far, near] = [0.3 + peak(3, cols * 0.55) * 0.3, 0.48 + peak(cols * 0.4, cols * 0.72) * 0.34];
      if (y > 0.86) return (col + row) % 4 ? wool.e : wool.g;
      if (y > near) return y < near + 0.09 + (col % 3) * 0.02 ? wool.w : wool.v;
      if (y > far) return y < far + 0.05 ? wool.w : wool.s;
      if (Math.hypot(col - cols * 0.72, (row - rows * 0.16) * 0.86) < cols * 0.1) return wool.y;
      return (col * 7 + row * 5) % 23 === 0 ? wool.w : wool.b;
    },
  },
  // Zigzag stripes
  {
    chart: (yarn) => (col, row) => [yarn.base, yarn.base, yarn.a, yarn.a, yarn.base, yarn.b, yarn.b, yarn.c][wrap(row + Math.abs((col % 10) - 5), 8)],
  },
  // Little hearts all over
  {
    chart: (yarn) => (col, row) => {
      const band = BANDS[3];
      const [line, at] = [Math.floor(row / 7), row % 7];
      return at < 5 ? bandAt(band, (col + (line % 2) * 4) % 8 < 5 ? (col + (line % 2) * 4) % 8 : 5, at, yarn, line % 2 ? yarn.b : yarn.a, yarn.b) : yarn.base;
    },
  },
  // Blocks of colour
  {
    chart: (yarn) => (col, row, cols, rows) => {
      const [left, top] = [col < cols / 2, row < rows * 0.5];
      const block = left ? (top ? yarn.base : yarn.a) : top ? yarn.b : yarn.c;
      return row % 7 === 3 && col % 6 === 2 ? yarn.trim : block;
    },
  },
  // Cables and a second colour
  { chart: (yarn) => (_col, row, _cols, rows) => (row > rows * 0.72 ? yarn.a : yarn.base), cables: true },
  // Spots
  {
    chart: (yarn) => (col, row) => {
      const line = Math.floor(row / 6);
      const x = (col + (line % 2) * 4) % 8;
      const inside = Math.hypot(x - 2, ((row % 6) - 2) * 0.86) < 1.9;
      return inside ? [yarn.a, yarn.b, yarn.c][wrap(line + Math.floor((col + (line % 2) * 4) / 8), 3)] : yarn.base;
    },
  },
];

// ── Knitting ────────────────────────────────────────────────────────────────

interface Wall {
  ctx: Ctx;
  wool: Record<Role, string>;
  light: string;
  dark: string;
  bg: string;
  wood: string;
  shade: string;
  night: boolean;
  /** Screen pixels per unit of a jumper. */
  px: number;
}

/** Place of a point of a flat piece, across and down, each from 0 to 1. */
type Place = (u: number, v: number) => Dot;

/** Colour every stitch of a piece, then draw the yarn. */
function knit(wall: Wall, place: Place, cols: number, rows: number, chart: (col: number, row: number) => string) {
  const { ctx, light, dark, px } = wall;
  const [p, q] = [place(0, 0.5), place(1, 0.5)];
  const stitch = (Math.hypot(q[0] - p[0], q[1] - p[1]) / cols) * px;
  const plain = stitch < 2.6;
  const edge = Array.from({ length: rows + 1 }, (_, r) => Array.from({ length: cols + 1 }, (_, c) => place(c / cols, r / rows)));
  const dip = Array.from({ length: rows + 1 }, (_, r) => Array.from({ length: cols }, (_, c) => place((c + 0.5) / cols, Math.min(1, (r + 0.62) / rows))));
  const runs = new Map<string, [number, number, number][]>();
  for (let r = 0; r < rows; r++) {
    let from = 0;
    let color = chart(0, r);
    for (let c = 1; c <= cols; c++) {
      const next = c < cols ? chart(c, r) : '';
      if (next === color) continue;
      const list = runs.get(color) ?? [];
      list.push([r, from, c]);
      runs.set(color, list);
      [from, color] = [c, next];
    }
  }
  for (const [color, list] of runs) {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const [r, from, to] of list) {
      ctx.moveTo(...edge[r][from]);
      for (let c = from; c < to; c++) {
        if (!plain) ctx.lineTo(...dip[r][c]);
        if (!plain || c === to - 1) ctx.lineTo(...edge[r][c + 1]);
      }
      ctx.lineTo(...edge[r + 1][to]);
      for (let c = to - 1; c >= from; c--) {
        if (!plain) ctx.lineTo(...dip[r + 1][c]);
        if (!plain || c === from) ctx.lineTo(...edge[r + 1][c]);
      }
    }
    ctx.fill();
  }
  if (plain) return;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = withAlpha(dark, 0.26);
  ctx.lineWidth = Math.max(0.55, stitch * 0.11) / px;
  ctx.beginPath();
  for (let r = 0; r < rows; r++) {
    ctx.moveTo(...edge[r][0]);
    for (let c = 0; c < cols; c++) {
      ctx.lineTo(...dip[r][c]);
      ctx.lineTo(...edge[r][c + 1]);
    }
  }
  for (let c = 1; c < cols; c++) {
    ctx.moveTo(...edge[0][c]);
    for (let r = 4; r < rows + 4; r += 4) ctx.lineTo(...edge[Math.min(rows, r)][c]);
  }
  ctx.stroke();
  if (stitch < 5) return;
  ctx.strokeStyle = withAlpha(light, 0.24);
  ctx.lineWidth = (stitch * 0.17) / px;
  ctx.beginPath();
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols; c++) {
      const [e0, e1, m0, m1] = [edge[r], edge[r + 1], dip[r][c], dip[r + 1][c]];
      const [mx, my] = [(m0[0] + m1[0]) / 2, (m0[1] + m1[1]) / 2];
      for (const side of [c, c + 1]) {
        const [x, y] = [(e0[side][0] + e1[side][0]) / 2, (e0[side][1] + e1[side][1]) / 2];
        ctx.moveTo(mix(x, mx, 0.3), mix(y, my, 0.3));
        ctx.lineTo(mix(x, mx, 0.72), mix(y, my, 0.72));
      }
    }
  }
  ctx.stroke();
}

/** Ribbed band along a line. */
function rib({ ctx, light, dark, px }: Wall, points: readonly Dot[], wide: number, color: string, pitch: number) {
  const trace = () => {
    ctx.beginPath();
    points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  };
  ctx.save();
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  ctx.lineWidth = wide;
  trace();
  ctx.stroke();
  const step = Math.max(pitch, 2.4 / px);
  ctx.strokeStyle = withAlpha(dark, 0.3);
  ctx.setLineDash([step * 0.34, step * 0.66]);
  trace();
  ctx.stroke();
  if (step * px > 5) {
    ctx.strokeStyle = withAlpha(light, 0.26);
    ctx.setLineDash([step * 0.26, step * 0.74]);
    ctx.lineDashOffset = -step * 0.5;
    trace();
    ctx.stroke();
  }
  ctx.restore();
}

/** Smooth line through some points as evenly spread samples. */
function smooth(points: readonly Dot[], count: number): Dot[] {
  const spans = points.length - 1;
  return Array.from({ length: count + 1 }, (_, i): Dot => {
    const at = Math.min(spans - 1e-6, (i / count) * spans);
    const k = Math.floor(at);
    const t = at - k;
    const [p0, p1, p2, p3] = [points[Math.max(0, k - 1)], points[k], points[k + 1], points[Math.min(spans, k + 2)]];
    const on = (n: 0 | 1) => 0.5 * (2 * p1[n] + (p2[n] - p0[n]) * t + (2 * p0[n] - 5 * p1[n] + 4 * p2[n] - p3[n]) * t * t + (3 * p1[n] - p0[n] - 3 * p2[n] + p3[n]) * t ** 3);
    return [on(0), on(1)];
  });
}
/** A strip of knitting along a line. */
function strip(points: readonly Dot[], wide: (v: number) => number): Place {
  const count = (points.length - 1) * 12;
  const line = smooth(points, count);
  return (u, v) => {
    const at = Math.max(0, Math.min(count - 1e-6, v * count));
    const k = Math.floor(at);
    const [a, b] = [line[k], line[k + 1]];
    const [before, after] = [line[Math.max(0, k - 1)], line[Math.min(count, k + 2)]];
    const t = at - k;
    const angle = Math.atan2(after[1] - before[1], after[0] - before[0]);
    const off = (0.5 - u) * wide(v);
    return [mix(a[0], b[0], t) - Math.sin(angle) * off, mix(a[1], b[1], t) + Math.cos(angle) * off];
  };
}
function tracePiece(ctx: Ctx, place: Place, steps = 14) {
  for (let i = 0; i <= steps; i++) ctx.lineTo(...place(i / steps, 0));
  for (let i = 1; i <= steps; i++) ctx.lineTo(...place(1, i / steps));
  for (let i = steps - 1; i >= 0; i--) ctx.lineTo(...place(i / steps, 1));
  for (let i = steps - 1; i > 0; i--) ctx.lineTo(...place(0, i / steps));
  ctx.closePath();
}

const BODY_COLS = 26;
/** Height of a stitch against its breadth. */
const ROW = 0.86;
const HALF = 0.285;

const body =
  (sag: number): Place =>
  (u, v) => {
    const x = u * 2 - 1;
    const shoulder = 0.05 + 0.075 * Math.abs(x) ** 1.3;
    const half = HALF * (1 + 0.05 * Math.sin(v * Math.PI) + 0.03 * v);
    return [x * half + sag * v * 0.02, mix(shoulder, 0.92 + 0.012 * Math.cos(x * 2.6) + 0.004 * Math.sin(x * 7 + sag * 5), v)];
  };

const lerpDots = (a: readonly Dot[], b: readonly Dot[], t: number): Dot[] => a.map(([x, y], i): Dot => [mix(x, b[i][0], t), mix(y, b[i][1], t)]);
const ARM_IN: readonly Dot[] = [[0.17, 0.195], [0.31, 0.3], [0.375, 0.54], [0.36, 0.83]];
const ARM_OUT: readonly Dot[] = [[0.17, 0.195], [0.335, 0.28], [0.445, 0.49], [0.49, 0.77]];
const ARM_UP: readonly Dot[] = [[0.2, 0.2], [0.34, 0.16], [0.43, 0.02], [0.45, -0.18]];

type Hang = 'hanger' | 'line' | 'peg';

interface Jumper {
  yarn: Yarn;
  chart: Chart;
  /** The sleeves, if they differ from the front. */
  sleeve?: Chart;
  cables: boolean;
  cols: number;
  hang: Hang;
  /** Arms pegged to the line. */
  up: boolean;
  /** One sleeve that somebody forgot to end; it leads this far to the right. */
  long: number;
}

function braid(wall: Wall, place: Place, u: number, reach: number, wide: number, twists: number, color: string) {
  const { ctx, light, dark, px } = wall;
  const steps = 7;
  const strand = (k: number, side: number) => {
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const v = 0.02 + ((k + t) / twists) * 0.96;
      ctx.lineTo(...place(u + side * reach * Math.cos(t * Math.PI), v));
    }
  };
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let k = 0; k < twists; k++) {
    for (const side of k % 2 ? [-1, 1] : [1, -1]) {
      strand(k, side);
      ctx.strokeStyle = lerpColor(color, dark, 0.42);
      ctx.lineWidth = wide * 0.86;
      ctx.stroke();
      ctx.strokeStyle = lerpColor(color, light, 0.2);
      ctx.lineWidth = wide * 0.6;
      ctx.stroke();
      if (wide * px > 8) {
        ctx.strokeStyle = withAlpha(lerpColor(color, dark, 0.5), 0.5);
        ctx.lineWidth = wide * 0.07;
        ctx.stroke();
      }
    }
  }
}

function drawNeedles({ ctx, light, dark, wool, wood }: Wall, x: number, y: number, long: number, turns: readonly number[]) {
  turns.forEach((turn, i) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    ctx.strokeStyle = lerpColor(wood, dark, 0.35);
    ctx.lineCap = 'round';
    ctx.lineWidth = 0.022;
    ctx.beginPath();
    ctx.moveTo(0, 0.03);
    ctx.lineTo(0, -long);
    ctx.stroke();
    ctx.strokeStyle = lerpColor(wood, light, 0.4);
    ctx.lineWidth = 0.012;
    ctx.stroke();
    ctx.fillStyle = i ? wool.r : wool.b;
    ctx.beginPath();
    ctx.arc(0, -long, 0.022, 0, TAU);
    ctx.fill();
    ctx.restore();
  });
}

function drawBall({ ctx, light, dark, px }: Wall, x: number, y: number, r: number, color: string, turn: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, TAU);
  ctx.fill();
  ctx.clip();
  ctx.lineWidth = Math.max(r * 0.05, 0.6 / px);
  for (const [tone, shift] of [[withAlpha(dark, 0.36), 0], [withAlpha(light, 0.34), 0.08]] as const) {
    ctx.strokeStyle = tone;
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      const at = r * (-0.9 + i * 0.24 + shift);
      ctx.moveTo(-r, at);
      ctx.quadraticCurveTo(0, at - r * 0.45, r, at + r * 0.1);
    }
    for (let i = 0; i < 5; i++) {
      const at = r * (-0.55 + i * 0.26 + shift);
      ctx.moveTo(at, r * 1.05);
      ctx.quadraticCurveTo(at + r * 0.55, r * 0.45, at + r * 0.35, r * 0.02);
    }
    ctx.stroke();
  }
  ctx.rotate(-turn);
  ctx.fillStyle = withAlpha(dark, 0.18);
  ctx.beginPath();
  ctx.arc(0, 0, r * 1.02, 0, TAU);
  ctx.arc(-r * 0.25, -r * 0.25, r * 0.98, 0, TAU, true);
  ctx.fill();
  ctx.restore();
}

/** Clothes peg over the line at the origin. */
function drawPeg({ ctx, light, dark, wood }: Wall, x: number, y: number) {
  ctx.fillStyle = lerpColor(wood, light, 0.3);
  ctx.strokeStyle = lerpColor(wood, dark, 0.45);
  ctx.lineWidth = 0.007;
  ctx.beginPath();
  ctx.roundRect(x - 0.022, y - 0.055, 0.044, 0.115, 0.01);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x, y + 0.06);
  ctx.lineTo(x, y + 0.005);
  ctx.moveTo(x - 0.022, y - 0.012);
  ctx.lineTo(x + 0.022, y - 0.012);
  ctx.stroke();
}

/** A jumper with its neck at the origin, one unit high. */
function drawJumper(wall: Wall, { yarn, chart, sleeve = chart, cables, cols, hang, up, long }: Jumper, rand: Rand) {
  const { ctx, light, dark, shade, night, wood, wool, px } = wall;
  const [sagRoll, armL, armR, mendRoll, mendKind, mendTone, mendX] = rolls(rand, 7);
  const torso = body((sagRoll - 0.5) * 2);
  const stitch = (HALF * 2) / cols;
  const rows = Math.round(0.82 / (stitch * ROW));
  const armCols = Math.max(5, Math.round(0.165 / stitch));
  const arms = ([-1, 1] as const).map((side) => {
    const isLong = long > 0 && side > 0;
    let points: Dot[] = up ? ARM_UP.map(([x, y]): Dot => [x, y]) : lerpDots(ARM_IN, ARM_OUT, side < 0 ? armL : armR);
    if (isLong) points = [[0.17, 0.195], [0.34, 0.3], [0.42, 0.6], [0.47, 0.98], [0.72, 1.13], [long * 0.6, 1.03], [long * 0.85, 1.12], [long, 1.02]];
    points = points.map(([x, y]): Dot => [x * side, y]);
    const place = strip(points, (v) => mix(0.185, 0.125, isLong ? Math.min(1, v * 4) : v));
    let length = 0;
    const line = smooth(points, 40);
    for (let i = 1; i < line.length; i++) length += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
    return { side, isLong, points, place: side < 0 ? place : ((u, v) => place(1 - u, v)) as Place, rows: Math.round(length / (stitch * ROW)) };
  });
  // Shadow on the wall
  ctx.fillStyle = withAlpha(shade, night ? 0.4 : 0.2);
  ctx.save();
  ctx.translate(0.022, 0.03);
  for (const piece of [torso, arms[0].place, arms[1].place]) {
    ctx.beginPath();
    tracePiece(ctx, piece, 20);
    ctx.fill();
  }
  ctx.restore();

  const outline = lerpColor(yarn.base, dark, 0.5);
  const rim = Math.max(0.008, 0.7 / px);
  const neck = (side: number, deep: number) => Array.from({ length: 13 }, (_, i): Dot => {
    const angle = (i / 12) * Math.PI;
    return [-Math.cos(angle) * 0.115, 0.052 + side * Math.sin(angle) * deep];
  });
  // Behind the front: back of the neck, hanger
  if (hang === 'hanger') {
    ctx.strokeStyle = lerpColor(light, dark, 0.45);
    ctx.lineWidth = 0.014;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 0.03);
    ctx.lineTo(0, -0.05);
    ctx.bezierCurveTo(0.075, -0.075, 0.06, -0.165, 0, -0.16);
    ctx.quadraticCurveTo(-0.04, -0.158, -0.042, -0.12);
    ctx.stroke();
  }

  // Sleeves
  for (const { side, isLong, points, place, rows: armRows } of arms) {
    const cuff = isLong ? 0 : Math.max(2, Math.round(armRows * 0.11));
    const stripes = isLong ? [yarn.base, yarn.a, yarn.base, yarn.b, yarn.base, yarn.c] : [];
    ctx.fillStyle = yarn.base;
    ctx.beginPath();
    tracePiece(ctx, place, isLong ? 60 : 16);
    ctx.fill();
    const armChart = (col: number, row: number) => {
      if (!isLong || row < rows * 0.5) return sleeve(col + Math.floor((cols - armCols) / 2), row, cols, rows);
      return stripes[Math.floor((row - rows * 0.5) / 6) % stripes.length];
    };
    knit(wall, place, armCols, armRows, armChart);
    if (cables && !isLong) braid(wall, place, 0.5, 0.17, 0.05, 9, yarn.base);
    // Rounded: dark along the inner edge
    ctx.fillStyle = withAlpha(dark, 0.2);
    ctx.beginPath();
    const steps = isLong ? 60 : 16;
    const inner = side < 0 ? 1 : 0;
    for (let i = 0; i <= steps; i++) ctx.lineTo(...place(inner, i / steps));
    for (let i = steps; i >= 0; i--) ctx.lineTo(...place(inner + (side < 0 ? -0.28 : 0.28), i / steps));
    ctx.fill();
    ctx.strokeStyle = outline;
    ctx.lineWidth = rim;
    ctx.beginPath();
    tracePiece(ctx, place, isLong ? 60 : 16);
    ctx.stroke();
    if (cuff > 0) {
      const at = 1 - (0.05 * 0.72) / 0.72;
      rib(wall, [place(0, at), place(0.5, at), place(1, at)], 0.085, yarn.trim, stitch * 1.5);
    } else {
      const end = points[points.length - 1];
      drawNeedles(wall, end[0], end[1] + 0.02, 0.24, [0.75, -0.35]);
      ctx.strokeStyle = yarn.c;
      ctx.lineWidth = 0.011;
      ctx.beginPath();
      ctx.moveTo(end[0], end[1] + 0.05);
      ctx.bezierCurveTo(end[0] + 0.06, end[1] + 0.14, end[0] + 0.1, end[1] - 0.02, end[0] + 0.15, end[1] + 0.09);
      ctx.stroke();
      drawBall(wall, end[0] + 0.19, end[1] + 0.07, 0.075, yarn.c, 0.4);
    }
  }

  // Front
  ctx.fillStyle = yarn.base;
  ctx.beginPath();
  tracePiece(ctx, torso, 18);
  ctx.fill();
  knit(wall, torso, cols, rows, (col, row) => chart(col, row, cols, rows));
  if (cables) {
    for (const u of [0.5, 0.18, 0.82]) braid(wall, torso, u, u === 0.5 ? 0.065 : 0.045, u === 0.5 ? 0.068 : 0.045, u === 0.5 ? 8 : 10, yarn.base);
    ctx.fillStyle = withAlpha(lerpColor(yarn.base, light, 0.5), 0.8);
    ctx.strokeStyle = lerpColor(yarn.base, dark, 0.35);
    ctx.lineWidth = 0.004;
    ctx.beginPath();
    for (const u of [0.335, 0.665]) {
      for (let i = 0; i < 9; i++) {
        const [x, y] = torso(u, 0.1 + i * 0.1);
        ctx.moveTo(x + 0.013, y);
        ctx.arc(x, y, 0.013, 0, TAU);
      }
    }
    ctx.fill();
    ctx.stroke();
  }
  // Soft folds
  ctx.save();
  ctx.beginPath();
  tracePiece(ctx, torso, 18);
  ctx.clip();
  ctx.fillStyle = withAlpha(dark, 0.1);
  for (const [x, top, wide, lean] of [[-0.17, 0.42, 0.034, 0.04], [0.06, 0.5, 0.028, -0.03], [0.21, 0.36, 0.036, -0.05]]) {
    ctx.beginPath();
    ctx.moveTo(x + lean, top);
    ctx.quadraticCurveTo(x - wide * 0.4, 0.75, x - wide, 0.95);
    ctx.lineTo(x + wide, 0.95);
    ctx.quadraticCurveTo(x + wide, 0.75, x + lean, top);
    ctx.fill();
  }
  ctx.fillStyle = withAlpha(light, 0.08);
  for (const [x, top, wide, lean] of [[-0.1, 0.46, 0.026, 0.03], [0.135, 0.44, 0.024, -0.04]]) {
    ctx.beginPath();
    ctx.moveTo(x + lean, top);
    ctx.quadraticCurveTo(x - wide * 0.4, 0.75, x - wide, 0.95);
    ctx.lineTo(x + wide, 0.95);
    ctx.quadraticCurveTo(x + wide, 0.75, x + lean, top);
    ctx.fill();
  }
  // Creases that lead to the armpits
  ctx.fillStyle = withAlpha(dark, 0.16);
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(side * 0.31, 0.3);
    ctx.quadraticCurveTo(side * 0.24, 0.31, side * 0.17, 0.25);
    ctx.quadraticCurveTo(side * 0.23, 0.35, side * 0.31, 0.36);
    ctx.fill();
  }
  ctx.fillStyle = withAlpha(dark, 0.12);
  ctx.fillRect(HALF * 0.8, 0, 0.12, 1);
  ctx.restore();
  // Mending
  if (mendRoll < 0.34) {
    const color = contrastingColor(yarn.base, [wool[pick(['y', 'r', 's', 'w', 'g', 'p'] as Role[], mendTone)], light, dark], 1.7);
    if (mendKind < 0.5) {
      // Patch on an elbow
      const arm = arms[0];
      const [x, y] = arm.place(0.5, 0.52);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(0.15);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.ellipse(0, 0, 0.05, 0.07, 0, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = contrastingColor(color, [dark, light], 2);
      ctx.lineWidth = Math.max(0.007, 0.6 / px);
      ctx.setLineDash([0.018, 0.013]);
      ctx.beginPath();
      ctx.ellipse(0, 0, 0.038, 0.058, 0, 0, TAU);
      ctx.stroke();
      ctx.restore();
    } else {
      // Woven darn
      const [x, y] = torso(mendX < 0.5 ? 0.14 : 0.86, 0.86);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate((mendX - 0.5) * 0.4);
      ctx.strokeStyle = color;
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(0.009, 0.7 / px);
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const at = -0.04 + i * 0.016;
        ctx.moveTo(at, -0.05 - (i % 2) * 0.008);
        ctx.lineTo(at, 0.05 + (i % 3) * 0.005);
        ctx.moveTo(-0.05 - (i % 2) * 0.008, at);
        ctx.lineTo(0.05 + (i % 3) * 0.005, at);
      }
      ctx.stroke();
      ctx.restore();
    }
  }
  ctx.strokeStyle = outline;
  ctx.lineWidth = rim;
  ctx.beginPath();
  tracePiece(ctx, torso, 18);
  ctx.stroke();
  const hem = Array.from({ length: 9 }, (_, i): Dot => {
    const [x, y] = torso(0.025 + (i / 8) * 0.95, 1);
    return [x, y + 0.026];
  });
  rib(wall, hem, 0.09, yarn.trim, stitch * 1.6);

  // Neck
  const hole = [...neck(1, 0.062), ...neck(-1, 0.024).reverse()];
  ctx.fillStyle = lerpColor(yarn.base, dark, 0.62);
  ctx.beginPath();
  for (const [x, y] of hole) ctx.lineTo(x, y);
  ctx.fill();
  if (hang === 'hanger') {
    ctx.strokeStyle = lerpColor(wood, light, 0.12);
    ctx.lineWidth = 0.03;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.moveTo(-0.1, 0.062);
    ctx.quadraticCurveTo(0, 0.02, 0.1, 0.062);
    ctx.stroke();
  } else if (hang === 'peg') {
    ctx.fillStyle = lerpColor(wood, light, 0.25);
    ctx.beginPath();
    ctx.arc(0, 0.02, 0.036, 0, TAU);
    ctx.fill();
    ctx.fillStyle = withAlpha(light, 0.4);
    ctx.beginPath();
    ctx.arc(-0.01, 0.01, 0.014, 0, TAU);
    ctx.fill();
  }
  rib(wall, neck(-1, 0.03), 0.028, lerpColor(yarn.trim, dark, 0.22), stitch * 1.3);
  rib(wall, neck(1, 0.075), 0.046, yarn.trim, stitch * 1.3);
}

// ── Small things between the jumpers, hanging from the origin ───────────────

type Small = { half: number; draw: (wall: Wall, yarn: Yarn, chart: Chart, turn: number) => void };
const stringColor = ({ bg, light, dark }: Wall) => contrastingColor(bg, [lerpColor(bg, dark, 0.55), lerpColor(bg, light, 0.6)], 1.7);
const SMALL: readonly Small[] = [
  // Scarf over the rail
  {
    half: 0.15,
    draw: (wall, yarn, chart) => {
      const { ctx, dark, px } = wall;
      for (const [x, long, deep] of [[0.055, 0.62, 0.3], [-0.055, 0.82, 0]]) {
        const place = strip([[x * 0.7, -0.02], [x, long * 0.5], [x * 1.25, long]], () => 0.125);
        ctx.fillStyle = yarn.base;
        ctx.beginPath();
        tracePiece(ctx, place);
        ctx.fill();
        knit(wall, place, 9, Math.round(long / 0.0125), (col, row) => chart(col + 8, row, 26, 44));
        if (deep) {
          ctx.fillStyle = withAlpha(dark, deep);
          ctx.beginPath();
          tracePiece(ctx, place);
          ctx.fill();
        }
        ctx.strokeStyle = yarn.trim;
        ctx.lineCap = 'round';
        ctx.lineWidth = Math.max(0.012, 0.7 / px);
        ctx.beginPath();
        for (let i = 0; i < 7; i++) {
          const [fx, fy] = place(0.07 + i * 0.143, 1);
          ctx.moveTo(fx, fy - 0.01);
          ctx.lineTo(fx + (i % 2 ? 0.006 : -0.004), fy + 0.065);
        }
        ctx.stroke();
      }
    },
  },
  // Mittens on a string
  {
    half: 0.24,
    draw: (wall, yarn, chart) => {
      const { ctx, dark, px } = wall;
      ctx.strokeStyle = yarn.trim;
      ctx.lineWidth = Math.max(0.012, 0.7 / px);
      ctx.beginPath();
      ctx.moveTo(-0.12, 0.24);
      ctx.quadraticCurveTo(-0.08, 0.02, 0, -0.02);
      ctx.quadraticCurveTo(0.08, 0.02, 0.12, 0.3);
      ctx.stroke();
      for (const [side, y] of [[-1, 0.24], [1, 0.3]]) {
        ctx.save();
        ctx.translate(side * 0.12, y);
        ctx.rotate(-side * 0.1);
        ctx.scale(side, 1);
        const trace = () => {
          ctx.beginPath();
          ctx.moveTo(-0.075, 0);
          ctx.lineTo(0.065, 0);
          ctx.lineTo(0.072, 0.06);
          ctx.bezierCurveTo(0.13, 0.04, 0.16, 0.1, 0.12, 0.15);
          ctx.lineTo(0.078, 0.2);
          ctx.bezierCurveTo(0.07, 0.34, -0.08, 0.34, -0.085, 0.18);
          ctx.closePath();
        };
        trace();
        ctx.fillStyle = yarn.base;
        ctx.fill();
        ctx.save();
        ctx.clip();
        knit(wall, (u, v) => [-0.09 + u * 0.23, v * 0.31], 13, 24, (col, row) => (col < 9 ? chart(col + 8, row + 3, 26, 44) : yarn.base));
        ctx.restore();
        trace();
        ctx.strokeStyle = lerpColor(yarn.base, dark, 0.5);
        ctx.lineWidth = Math.max(0.008, 0.7 / px);
        ctx.stroke();
        rib(wall, [[-0.08, 0.01], [0.07, 0.01]], 0.07, yarn.trim, 0.024);
        ctx.restore();
      }
    },
  },
  // Bobble hat on a peg
  {
    half: 0.2,
    draw: (wall, yarn, chart, turn) => {
      const { ctx, dark, px } = wall;
      ctx.strokeStyle = stringColor(wall);
      ctx.lineWidth = Math.max(0.01, 0.7 / px);
      ctx.beginPath();
      ctx.moveTo(0, -0.02);
      ctx.lineTo(0, 0.12);
      ctx.stroke();
      ctx.save();
      ctx.translate(0, 0.16);
      ctx.rotate((turn - 0.5) * 0.3);
      const trace = () => {
        ctx.beginPath();
        ctx.moveTo(-0.15, 0.24);
        ctx.bezierCurveTo(-0.17, 0.06, -0.08, 0.02, 0, 0.02);
        ctx.bezierCurveTo(0.08, 0.02, 0.17, 0.06, 0.15, 0.24);
        ctx.closePath();
      };
      trace();
      ctx.fillStyle = yarn.base;
      ctx.fill();
      ctx.save();
      ctx.clip();
      knit(wall, (u, v) => [-0.16 + u * 0.32, 0.01 + v * 0.24], 17, 17, (col, row) => chart(col + 4, row, 26, 44));
      ctx.restore();
      trace();
      ctx.strokeStyle = lerpColor(yarn.base, dark, 0.5);
      ctx.lineWidth = Math.max(0.008, 0.7 / px);
      ctx.stroke();
      rib(wall, [[-0.165, 0.25], [0, 0.262], [0.165, 0.25]], 0.075, yarn.trim, 0.026);
      ctx.fillStyle = yarn.a;
      ctx.beginPath();
      for (let i = 0; i < 22; i++) {
        const angle = (i / 22) * TAU;
        const r = i % 2 ? 0.068 : 0.05;
        ctx.lineTo(Math.cos(angle) * r, 0.0 + Math.sin(angle) * r);
      }
      ctx.fill();
      ctx.strokeStyle = withAlpha(dark, 0.3);
      ctx.beginPath();
      for (let i = 0; i < 9; i++) {
        const angle = (i / 9) * TAU + 0.3;
        ctx.moveTo(Math.cos(angle) * 0.015, Math.sin(angle) * 0.015);
        ctx.lineTo(Math.cos(angle) * 0.045, Math.sin(angle) * 0.045);
      }
      ctx.stroke();
      ctx.restore();
    },
  },
  // Wool on a little shelf
  {
    half: 0.31,
    draw: (wall, yarn, _chart, turn) => {
      const { ctx, light, dark, wood, shade } = wall;
      const y = 0.62;
      ctx.fillStyle = withAlpha(shade, 0.2);
      ctx.fillRect(-0.27, y + 0.03, 0.58, 0.05);
      drawNeedles(wall, -0.02, y - 0.12, 0.3, [-0.5, 0.35]);
      const balls: [number, number, number, string][] = [[-0.17, -0.09, 0.09, yarn.a], [0.03, -0.1, 0.1, yarn.base], [0.21, -0.075, 0.075, yarn.b], [-0.07, -0.245, 0.08, yarn.c], [0.12, -0.235, 0.07, yarn.trim]];
      balls.forEach(([x, dy, r, color], i) => drawBall(wall, x, y + dy, r, color, turn * 3 + i * 1.7));
      ctx.strokeStyle = yarn.b;
      ctx.lineWidth = 0.012;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(0.24, y - 0.02);
      ctx.bezierCurveTo(0.31, y + 0.02, 0.23, y + 0.12, 0.27, y + 0.17);
      ctx.bezierCurveTo(0.3, y + 0.23, 0.22, y + 0.24, 0.23, y + 0.19);
      ctx.stroke();
      ctx.fillStyle = wood;
      ctx.fillRect(-0.3, y, 0.6, 0.035);
      ctx.fillStyle = lerpColor(wood, light, 0.3);
      ctx.fillRect(-0.3, y, 0.6, 0.01);
      ctx.fillStyle = lerpColor(wood, dark, 0.3);
      ctx.beginPath();
      for (const x of [-0.2, 0.2]) {
        ctx.moveTo(x - 0.018, y + 0.035);
        ctx.lineTo(x + 0.018, y + 0.035);
        ctx.lineTo(x, y + 0.11);
        ctx.closePath();
      }
      ctx.fill();
    },
  },
];

const PITCH = 0.57;

// scheme-mode: semantic — bg for the wall, all foreground colours and their tints for wool and wood
export const knittedJumperWall: PatternGenerator = {
  name: 'knitted-jumper-wall',
  displayName: 'Knitted Jumper Wall',
  description:
    'Knitted jumpers on hangers and pegs, each with its own picture or band: reindeer, fox, robot, sunset, cables and stripes, with mended elbows, wool balls, scarves and one endless sleeve. Sweater, Fair Isle, winter, knitwear.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const jumperSize = getParam(options, paramDefs, 'jumperSize');
    const stitchSize = getParam(options, paramDefs, 'stitch');
    const motifs = getParam(options, paramDefs, 'motifs');
    const granularity = getParam(options, paramDefs, 'granularity');

    const all = [bg, ...fgColors];
    const light = all.reduce((best, color) => (luminance(color) > luminance(best) ? color : best));
    const deepest = all.reduce((best, color) => (luminance(color) < luminance(best) ? color : best));
    const dark = contrastRatio(light, deepest) < 4 ? lerpColor(deepest, '#000000', 0.68) : deepest;
    const night = contrastRatio(bg, light) > contrastRatio(bg, dark);
    const wool = wools(all, light, dark);
    const shade = lerpColor(dark, '#000000', night ? 0.6 : 0);
    const wood = lerpColor(lerpColor(wool.y, wool.n, 0.68), light, 0.1);
    const plain = Math.min(width, height) / granularity;
    // Tiny jumpers get a little larger, and fewer, so their pictures stay readable.
    const unit = plain * Math.max(1, Math.min(1.45, (230 / plain) ** 0.7));
    const size = 0.46 * jumperSize;
    const pitch = PITCH * mix(1, jumperSize, 0.9);
    const px = unit * size;
    const cols = Math.max(21, Math.min(Math.round(BODY_COLS / stitchSize), Math.floor((px * HALF * 2) / (1.9 * stitchSize))));
    const places = forkPlaces(rand);
    const [startX, startY, startPicture, startDesign, startBase] = rolls(places(0), 5);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const wall: Wall = { ctx, wool, light, dark, bg, wood, shade, night, px };
    const grounds: Role[] = ['r', 'b', 'y', 'g', 'w', 'p', 'v', 'o', 's', 'n', 'e'];
    const apart = (a: string, b: string, ratio: number) => contrastRatio(a, b) >= ratio;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    // Wallpaper
    ctx.fillStyle = lerpColor(bg, night ? light : dark, 0.045);
    const paper = 0.12;
    for (let i = Math.floor(-halfX / paper); i <= halfX / paper; i++) if (i % 2 === 0) ctx.fillRect(i * paper, -halfY, paper, halfY * 2);

    const rows = Math.ceil(halfY / pitch) + 1;
    for (let row = -rows; row <= rows; row++) {
      const rail = (row - 0.62 + startY * 0.35) * pitch;
      if (rail > halfY + 0.1 || rail + pitch < -halfY - 0.15) continue;
      const rowRand = places(2, row);
      const [hangRoll] = rolls(rowRand, 1);
      const hang: Hang = (['hanger', 'line', 'peg'] as const)[wrap(row + Math.floor(startX * 3), 3)];
      const lineAt = (x: number) => rail + 0.012 * Math.sin(x * 2.1 + hangRoll * TAU);
      if (hang === 'line') {
        ctx.strokeStyle = stringColor(wall);
        ctx.lineWidth = Math.max(0.005, 1 / unit);
        ctx.beginPath();
        for (let x = -halfX - 0.05; x <= halfX + 0.05; x += 0.05) ctx.lineTo(x, lineAt(x));
        ctx.stroke();
      } else {
        const thick = hang === 'hanger' ? 0.022 : 0.05;
        const y = hang === 'hanger' ? rail - 0.011 : rail - 0.03;
        ctx.fillStyle = withAlpha(shade, 0.18);
        ctx.fillRect(-halfX, y + thick, halfX * 2, 0.016);
        ctx.fillStyle = wood;
        ctx.fillRect(-halfX, y, halfX * 2, thick);
        ctx.fillStyle = lerpColor(wood, light, 0.35);
        ctx.fillRect(-halfX, y, halfX * 2, thick * 0.28);
        ctx.fillStyle = lerpColor(wood, dark, 0.32);
        ctx.fillRect(-halfX, y + thick * 0.84, halfX * 2, thick * 0.16);
      }

      const start = (startX - 0.5 + (row & 1) * 0.5) * 0.5;
      const items: { middle: number; draw: () => void; last: boolean }[] = [];
      for (const side of [-1, 1]) {
        let x = start;
        for (let i = side > 0 ? 0 : 1; i < 3000 && Math.abs(x) < halfX + 0.9; i++) {
          const slot = side * i;
          const own = places(1, row, slot);
          const [isSmall, smallKind, picture, isLong, tilt, upRoll, pick1, pick2, gap] = rolls(own, 9);
          const small = wrap(slot + row, 3) === 1 && isSmall < 0.75;
          const order = slot + row * 5;
          // Wool
          const chosen = PICTURES[wrap(order * 4 + Math.floor(startPicture * PICTURES.length), PICTURES.length)];
          const design = DESIGNS[wrap(order * 5 + Math.floor(startDesign * DESIGNS.length), DESIGNS.length)];
          const hasPicture = !small && picture < motifs;
          const main = wool[([...chosen.chart.join('')].find((letter) => letter !== '.') ?? 'r') as Role];
          const first = wrap(order * 3 + Math.floor(startBase * grounds.length), grounds.length);
          const turnTo = hasPicture ? ([...chosen.grounds] as Role[]).map((_, k, list) => list[(first + k) % list.length]) : grounds.map((_, k) => grounds[(first + k) % grounds.length]);
          const base = turnTo.map((role) => wool[role]).find((color) => apart(color, bg, 1.16) && (!hasPicture || apart(color, main, 1.7))) ?? contrastingColor(bg, [wool[turnTo[0]], wool.b, light, dark], 1.2);
          const others = grounds.map((_, k) => wool[grounds[(first + 4 + k * 3) % grounds.length]]).filter((color) => color !== base && apart(color, base, 1.6));
          const spare = contrastingColor(base, [light, dark], 2);
          const [a, b, c] = [others[0] ?? spare, others[1] ?? others[0] ?? spare, others[2] ?? spare];
          const yarn: Yarn = { base, a, b, c, trim: pick1 < 0.55 ? a : pick1 < 0.75 ? lerpColor(base, dark, 0.22) : b };
          let chart: Chart = design.chart(yarn, wool, [pick2]);
          let sleeve: Chart | undefined;
          let count = cols;
          if (hasPicture) {
            const { chart: letters } = chosen;
            const band = BANDS[Math.floor(pick2 * BANDS.length)];
            const wide = letters[0].length;
            const paint = new Map<string, string>();
            for (const letter of new Set(letters.join(''))) if (letter !== '.') paint.set(letter, contrastingColor(base, [wool[letter as Role], light, dark], 1.12));
            if (count % 2 === 0) count++;
            const total = count;
            chart = (col, line, _cols, lines) => {
              const [px0, py0] = [Math.floor((total - wide) / 2), Math.round((lines - letters.length) * 0.44)];
              const letter = letters[line - py0]?.[col - px0];
              if (letter && letter !== '.') return paint.get(letter) ?? base;
              const low = line - (lines - band.length - 2);
              const high = line - 2 - Math.max(0, Math.round((lines - 34) / 4));
              if (low >= 0 && low < band.length && line > py0 + letters.length) return bandAt(band, col - Math.floor(total / 2) + 2, low, yarn, a, b);
              if (high >= 0 && high < 2 && line < py0 - 1) return (col + high) % 2 ? a : base;
              return base;
            };
            sleeve = (col, line, _cols, lines) => {
              const at = line - Math.round(lines * 0.5);
              if (at >= 0 && at < band.length) return bandAt(band, col - Math.floor(total / 2) + 2, at, yarn, a, b);
              return at === -2 || at === band.length + 1 ? b : base;
            };
          }
          const pose = hang === 'line' && upRoll < 0.3;
          const reach = small ? SMALL[Math.floor(smallKind * SMALL.length)].half * 2 : pose ? 1.1 : 1.0;
          const w = (reach + mix(0.0, 0.07, gap)) * size;
          const middle = x + (side * w) / 2;
          const long = !small && !pose && isLong < 0.13;
          const lead = long ? 2.35 * size : 0;
          if (middle > -halfX - w - lead && middle < halfX + w) {
            const y = hang === 'line' ? lineAt(middle) : rail;
            const draw = () => {
              ctx.save();
              ctx.translate(middle, y);
              ctx.rotate((tilt - 0.5) * (hang === 'line' ? 0.05 : 0.09));
              ctx.scale(size, size);
              if (small) {
                SMALL[Math.floor(smallKind * SMALL.length)].draw(wall, yarn, sleeve ?? chart, tilt);
                if (hang === 'line' && smallKind >= 0.25 && smallKind < 0.75) drawPeg(wall, 0, 0);
              } else {
                const drop = hang === 'hanger' ? 0.15 : hang === 'peg' ? 0.02 : pose ? 0.2 : -0.045;
                ctx.translate(0, drop);
                drawJumper(wall, { yarn, chart, sleeve, cables: !hasPicture && design.cables === true, cols: count, hang, up: pose, long: long ? 2.05 : 0 }, own);
                if (hang === 'line') for (const at of pose ? [-0.45, 0.45] : [-0.21, 0.21]) drawPeg(wall, at, pose ? -0.19 : 0.075);
              }
              ctx.restore();
            };
            items.push({ middle, draw, last: long });
          }
          x += side * w;
        }
      }
      // The endless sleeve lies over its neighbours
      for (const { draw } of items.filter(({ last }) => !last)) draw();
      for (const { draw } of items.filter(({ last }) => last)) draw();
    }
    ctx.restore();
  },
};
