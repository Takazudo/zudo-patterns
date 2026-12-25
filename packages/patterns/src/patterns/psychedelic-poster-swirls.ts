import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  randomizeDefaults,
  rgbToHsl,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, nearestHue, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bandWidth', label: 'Band Width', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'swell', label: 'Swell', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'islands', label: 'Islands', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
const KINDS = ['drop', 'eye', 'flower'] as const;
type Kind = (typeof KINDS)[number];

/** Mean height of a stream, in units. */
const STREAM = 0.48;

/** Rounding where the echoes of two outlines meet, in units. */
const SOFT = 0.022;

interface Island {
  kind: Kind;
  x: number;
  y: number;
  r: number;
  cos: number;
  sin: number;
  angle: number;
  petals: number;
  rolls: readonly number[];
}

/** Distance from the outline of an island, in units; negative inside. */
function islandDistance({ kind, x: cx, y: cy, r, cos, sin, petals }: Island, x: number, y: number): number {
  const dx = (x - cx) * cos + (y - cy) * sin;
  const dy = (y - cy) * cos - (x - cx) * sin;
  if (kind === 'flower') {
    const d = Math.hypot(dx, dy);
    // The petals fade out of the echoes with the distance.
    const scallop = 0.15 / (1 + Math.max(0, d / r - 1) * 1.5);
    return d - r * (0.86 + scallop * Math.cos(Math.atan2(dy, dx) * petals));
  }
  if (kind === 'eye') {
    // A lens: the shared part of two circles.
    const half = r * 0.56;
    const big = (r * r + half * half) / (2 * half);
    const off = big - half;
    const ax = Math.abs(dx);
    const ay = Math.abs(dy);
    return (ax - r) * off > ay * r ? Math.hypot(ax - r, ay) : Math.hypot(ax, ay + off) - big;
  }
  // A drop: a large and a tiny circle joined by their tangents.
  const [round, tip, long] = [r * 0.62, r * 0.05, r * 1.25];
  const px = Math.abs(dx);
  const py = r * 0.42 - dy;
  const b = (round - tip) / long;
  const a = Math.sqrt(1 - b * b);
  const k = a * py - b * px;
  if (k < 0) return Math.hypot(px, py) - round;
  if (k > a * long) return Math.hypot(px, py - long) - tip;
  return px * a + py * b - round;
}

/** Outline of the same island for drawing, scaled about its heart. */
function traceIsland(ctx: Ctx, { kind, r, petals }: Island, scale: number): void {
  ctx.beginPath();
  if (kind === 'flower') {
    for (let i = 0; i <= 120; i++) {
      const a = (i / 120) * TAU;
      const d = r * scale * (0.86 + 0.15 * Math.cos(a * petals));
      ctx.lineTo(Math.cos(a) * d, Math.sin(a) * d);
    }
  } else if (kind === 'eye') {
    const half = r * 0.56;
    const big = (r * r + half * half) / (2 * half);
    const off = big - half;
    const open = Math.asin(r / big);
    ctx.scale(scale, scale);
    ctx.arc(0, off, big, -Math.PI / 2 - open, -Math.PI / 2 + open);
    ctx.arc(0, -off, big, Math.PI / 2 - open, Math.PI / 2 + open);
    ctx.scale(1 / scale, 1 / scale);
  } else {
    const [round, tip, long] = [r * 0.62 * scale, r * 0.05 * scale, r * 1.25 * scale];
    const lean = Math.asin((round - tip) / long);
    ctx.arc(0, r * 0.42, round, -lean, Math.PI + lean);
    ctx.arc(0, r * 0.42 - long, tip, Math.PI + lean, TAU - lean);
  }
  ctx.closePath();
}

/** Closed outlines of `field > level`. The field must be below the level all around its border. */
function traceLevel(ctx: Ctx, field: Float32Array, cols: number, rows: number, level: number, place: (col: number, row: number) => readonly [number, number]): void {
  // Each crossed grid edge leads to the next one; edge 2i runs right from node i, edge 2i + 1 runs down.
  const next = new Map<number, number>();
  for (let row = 0; row < rows - 1; row++) {
    for (let col = 0; col < cols - 1; col++) {
      const i = row * cols + col;
      const a = field[i] > level;
      const b = field[i + 1] > level;
      const c = field[i + cols + 1] > level;
      const d = field[i + cols] > level;
      if (a === b && b === c && c === d) continue;
      const top = 2 * i;
      const right = 2 * (i + 1) + 1;
      const bottom = 2 * (i + cols);
      const left = 2 * i + 1;
      // Walk with the high side on the right.
      if (a !== b && b !== c && c !== d) {
        const joined = (field[i] + field[i + 1] + field[i + cols] + field[i + cols + 1]) / 4 > level;
        if (a) {
          next.set(top, joined ? right : left);
          next.set(bottom, joined ? left : right);
        } else {
          next.set(right, joined ? bottom : top);
          next.set(left, joined ? top : bottom);
        }
        continue;
      }
      const edges: [boolean, boolean, number][] = [[a, b, top], [b, c, right], [c, d, bottom], [d, a, left]];
      let from = 0;
      let to = 0;
      for (const [start, end, edge] of edges) {
        if (start && !end) from = edge;
        if (!start && end) to = edge;
      }
      next.set(from, to);
    }
  }
  const at = (edge: number): readonly [number, number] => {
    const i = edge >> 1;
    const down = (edge & 1) === 1;
    const j = down ? i + cols : i + 1;
    const t = (level - field[i]) / (field[j] - field[i]);
    const col = i % cols;
    const row = (i - col) / cols;
    return place(down ? col : col + t, down ? row + t : row);
  };
  for (const start of next.keys()) {
    const loop: (readonly [number, number])[] = [];
    for (let edge: number | undefined = start; edge !== undefined; ) {
      const following: number | undefined = next.get(edge);
      if (following === undefined) break;
      next.delete(edge);
      loop.push(at(edge));
      edge = following;
    }
    if (loop.length < 3) continue;
    const last = loop[loop.length - 1];
    ctx.moveTo((last[0] + loop[0][0]) / 2, (last[1] + loop[0][1]) / 2);
    loop.forEach((p, i) => {
      const q = loop[(i + 1) % loop.length];
      ctx.quadraticCurveTo(p[0], p[1], (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
    });
    ctx.closePath();
  }
}

interface Inks {
  dark: string;
  pale: string;
  bands: readonly string[];
  accents: readonly string[];
}

function drawIsland(ctx: Ctx, island: Island, { dark, pale, accents }: Inks): void {
  const { kind, x, y, r, angle, petals, rolls } = island;
  const accent = (i: number) => accents[(Math.floor(rolls[0] * accents.length) + i) % accents.length];
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  const layer = (scale: number, color: string) => {
    traceIsland(ctx, island, scale);
    ctx.fillStyle = color;
    ctx.fill();
  };
  const disc = (cx: number, cy: number, radius: number, color: string) => {
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TAU);
    ctx.fillStyle = color;
    ctx.fill();
  };
  const inlay = accent(0) === pale ? dark : pale;
  layer(1.004, dark);
  if (kind === 'eye') {
    layer(0.87, pale);
    ctx.save();
    traceIsland(ctx, island, 0.87);
    ctx.clip();
    disc(0, -r * 0.02, r * 0.47, dark);
    disc(0, -r * 0.02, r * 0.41, accent(0));
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * TAU;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r * 0.2, Math.sin(a) * r * 0.2 - r * 0.02);
      ctx.lineTo(Math.cos(a - 0.13) * r * 0.4, Math.sin(a - 0.13) * r * 0.4 - r * 0.02);
      ctx.lineTo(Math.cos(a + 0.13) * r * 0.4, Math.sin(a + 0.13) * r * 0.4 - r * 0.02);
      ctx.closePath();
      ctx.fillStyle = accent(1);
      ctx.fill();
    }
    disc(0, -r * 0.02, r * 0.23, dark);
    disc(r * 0.13, -r * 0.16, r * 0.085, pale);
    ctx.restore();
  } else if (kind === 'drop') {
    layer(0.82, accent(0));
    layer(0.58, inlay);
    layer(0.38, accent(1));
    disc(0, r * 0.42, r * 0.11, dark);
  } else {
    layer(0.88, accent(0));
    for (let i = 0; i < petals; i++) {
      ctx.save();
      ctx.rotate((i / petals) * TAU);
      ctx.beginPath();
      ctx.moveTo(r * 0.3, 0);
      ctx.quadraticCurveTo(r * 0.62, -r * 0.2, r * 0.74, 0);
      ctx.quadraticCurveTo(r * 0.62, r * 0.2, r * 0.3, 0);
      ctx.fillStyle = inlay;
      ctx.fill();
      ctx.restore();
    }
    disc(0, 0, r * 0.35, dark);
    disc(0, 0, r * 0.27, accent(1));
    disc(0, 0, r * 0.13, dark);
  }
  ctx.restore();
}

// scheme-mode: semantic — darkest and palest colour for the islands, opposite hues paired for the bands
export const psychedelicPosterSwirls: PatternGenerator = {
  name: 'psychedelic-poster-swirls',
  displayName: 'Psychedelic Poster Swirls',
  description:
    'Late 1960s psychedelic poster art: thick wobbling bands in vibrating colour pairs that bulge and pinch around drops, staring eyes and flowers, echo their outlines and melt into each other.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const bandWidth = getParam(options, paramDefs, 'bandWidth');
    const swell = getParam(options, paramDefs, 'swell');
    const pitch = 0.62 / getParam(options, paramDefs, 'islands');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const unit = Math.min(width, height) / granularity;
    const places = forkPlaces(rand);
    const onWhite = (color: string) => contrastRatio(color, '#ffffff');
    const everything = [...new Set([bg, ...fgColors])];
    const dark = everything.reduce((best, color) => (onWhite(color) > onWhite(best) ? color : best));
    const pale = everything.reduce((best, color) => (onWhite(color) < onWhite(best) ? color : best));
    const vivid = withoutColor(withoutColor([...new Set(fgColors)], dark), pale);

    // One pair of opposite hues per colour, without repeats.
    const pairs = new Map<string, readonly [string, string]>();
    for (const one of vivid) {
      const rest = vivid.filter((color) => color !== one);
      // Bands of equal lightness turn grey in a small picture.
      const distinct = rest.filter((color) => contrastRatio(color, one) >= 1.4);
      const others = distinct.length > 0 ? distinct : rest;
      const two = others.length > 0 ? nearestHue(others, rgbToHsl(...hexToRgb(one)).h + 180) : one === dark ? pale : dark;
      pairs.set([one, two].sort().join(), one === dark ? [two, one] : [one, two]);
    }
    const pairList = [...pairs.values()];
    const plain = pairList.some((pair) => pair.includes(dark));

    const whole = places(0, 0, 9);
    const [tiltRoll, turnRoll, shiftX, shiftY, firstPair] = Array.from({ length: 5 }, whole);
    const tilt = (turnRoll < 0.5 ? 1 : -1) * (0.14 + tiltRoll * 0.42);
    const streamInks = (n: number): Inks => {
      const pair = pairList[(((n + Math.floor(firstPair * pairList.length)) % pairList.length) + pairList.length) % pairList.length];
      const rest = vivid.filter((color) => !pair.includes(color));
      const bands = plain || places(n, 1)() < 0.5 ? pair : [pair[1], pair[0]];
      return { dark, pale, bands, accents: rest.length > 0 ? rest : [plain ? pale : pair[0]] };
    };

    const step = Math.max(3 / unit, 0.0125);
    const reach = Math.hypot(width, height) / 2 / unit + Math.max(pitch, STREAM);
    const wave = 0.02 + 0.09 * swell;
    const river = 0.026 * bandWidth;
    // An odd count ends the echoes on the colour that is not the outline of the islands.
    const bandCount = plain ? 2 * Math.round((5 / bandWidth - 1) / 2) + 1 : Math.round(5 / bandWidth);

    /** Centre line of the river below stream `n`. */
    const riverLine = (n: number) => {
      const random = places(n, 7);
      const [a, b] = [random() * TAU, random() * TAU];
      const sign = n % 2 === 0 ? 1 : -1;
      return (x: number) =>
        (n + 0.5) * STREAM +
        sign * wave * Math.cos((x / pitch) * TAU) +
        0.025 * swell * Math.sin((x / pitch) * 2.1 + a) +
        0.012 * swell * Math.sin((x / pitch) * 9 + b);
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.rotate(tilt);
    ctx.translate((shiftX - 0.5) * pitch, (shiftY - 0.5) * STREAM);
    ctx.fillStyle = dark;
    ctx.fillRect(-reach, -reach, reach * 2, reach * 2);

    const streams = Math.ceil(reach / STREAM) + 1;
    const halfCols = Math.ceil((reach + 0.1) / step);
    const cols = halfCols * 2 + 1;
    for (let n = -streams; n <= streams; n++) {
      const inks = streamInks(n);
      const above = riverLine(n - 1);
      const below = riverLine(n);
      const islands: Island[] = [];
      const count = Math.ceil(reach / pitch) + 1;
      const offset = n % 2 === 0 ? 0 : 0.5;
      const firstKind = Math.floor(places(n, 3)() * 3);
      for (let i = -count; i <= count; i++) {
        const rolls = Array.from({ length: 5 }, places(n, i, 2));
        const kind: Kind = KINDS[(((i + firstKind) % 3) + 3) % 3];
        const x = (i + offset) * pitch;
        const y = (above(x) + below(x)) / 2;
        const r = (rolls[1] < 0.25 ? 0.095 : rolls[1] < 0.6 ? 0.13 : 0.17) * (kind === 'eye' ? 1.15 : 1);
        const angle = kind === 'eye' ? (rolls[2] - 0.5) * 0.5 : kind === 'drop' ? (rolls[2] < 0.5 ? 1 : -1) * (0.9 + rolls[3] * 0.9) : rolls[2] * TAU;
        islands.push({ kind, x, y, r, angle, cos: Math.cos(angle), sin: Math.sin(angle), petals: 5 + Math.floor(rolls[4] * 3), rolls });
      }

      const firstRow = Math.floor(((n - 0.5) * STREAM - wave - 0.06) / step);
      const lastRow = Math.ceil(((n + 0.5) * STREAM + wave + 0.06) / step);
      const rows = lastRow - firstRow + 1;
      const field = new Float32Array(cols * rows).fill(-1);
      for (let col = 1; col < cols - 1; col++) {
        const x = (col - halfCols) * step;
        const [top, bottom] = [above(x), below(x)];
        const topLean = Math.hypot(1, (above(x + 0.01) - above(x - 0.01)) / 0.02);
        const bottomLean = Math.hypot(1, (below(x + 0.01) - below(x - 0.01)) / 0.02);
        const near = islands.filter((island) => Math.abs(island.x - x) < pitch * 1.2);
        for (let row = 1; row < rows - 1; row++) {
          const y = (row + firstRow) * step;
          const [down, up] = [(y - top) / topLean, (bottom - y) / bottomLean];
          // Zero on the edge of the river and falling on from there, so the edge stays smooth.
          const shore = -Math.log(Math.exp(-down / SOFT) + Math.exp(-up / SOFT)) * SOFT - river;
          let sum = 0;
          for (const island of near) sum += Math.exp(-islandDistance(island, x, y) / SOFT);
          const coast = Math.max(0, -Math.log(sum) * SOFT);
          field[row * cols + col] = shore / (Math.max(0, shore) + coast + 1e-6);
        }
      }
      const place = (col: number, row: number) => [(col - halfCols) * step, (row + firstRow) * step] as const;
      for (let k = 0; k < bandCount; k++) {
        ctx.beginPath();
        traceLevel(ctx, field, cols, rows, k / bandCount, place);
        ctx.fillStyle = inks.bands[k % inks.bands.length];
        ctx.fill('evenodd');
      }
      for (const island of islands) drawIsland(ctx, island, inks);
    }
    ctx.restore();
  },
};
