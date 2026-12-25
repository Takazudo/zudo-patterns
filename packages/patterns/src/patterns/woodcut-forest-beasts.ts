import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { enterVisibleFrame, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cutWidth', label: 'Cut Width', min: 0.75, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'forest', label: 'Forest', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'beasts', label: 'Beasts', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const mod = (value: number, by: number) => ((value % by) + by) % by;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const lightness = (color: string) => contrastRatio(color, '#000000');
/** The same number between 0 and 1 for the same place, for the shaky hand of the cutter */
const grit = (i: number, k: number) => mod(Math.sin(i * 127.1 + k * 311.7) * 43758.5453, 1);

function through(ctx: Ctx, points: readonly Dot[]) {
  const n = points.length;
  ctx.moveTo(...points[0]);
  for (let i = 0; i < n; i++) {
    const [a, b, c, d] = [points[mod(i - 1, n)], points[i], points[(i + 1) % n], points[(i + 2) % n]];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  ctx.closePath();
}

/** Outline of a limb along a path that is `wide[i]` thick at its points */
function strip(path: readonly Dot[], wide: readonly number[]): Dot[] {
  const sides = path.map(([x, y], i): [Dot, Dot] => {
    const [a, b] = [path[Math.max(0, i - 1)], path[Math.min(path.length - 1, i + 1)]];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const by = wide[Math.min(i, wide.length - 1)] / 2 / (Math.hypot(dx, dy) || 1);
    return [[x - dy * by, y + dx * by], [x + dy * by, y - dx * by]];
  });
  return [...sides.map(([left]) => left), ...sides.map(([, right]) => right).reverse()];
}

interface Grain {
  /** Direction of the cuts */
  lie: number;
  /** 0 leaves the wood standing (dark), 1 cuts nearly everything away */
  light: number | ((x: number, y: number) => number);
  /** Turns the cuts from place to place */
  bend?: (x: number, y: number) => number;
  /** Length of a cut in gaps */
  long?: number;
  /** Distance of the cuts, 1 is the usual gouge */
  gauge?: number;
}

/** Prints a block: solid shapes, then tapered cuts with a gouge that is equally wide everywhere. */
class Block {
  constructor(
    readonly ctx: Ctx,
    readonly ink: string,
    readonly paper: string,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    /** Distance between two cuts in pixels */
    readonly gouge: number,
  ) {}
  get gap() {
    return this.gouge / this.pixel;
  }
  at(x: number, y: number, size: number, draw: (block: Block) => void, turn = 0, mirror = false) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Block(ctx, this.ink, this.paper, this.pixel * size, this.gouge));
    ctx.restore();
  }
  fill(color: string, ...shapes: (readonly Dot[])[]) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    for (const shape of shapes) through(this.ctx, shape);
    this.ctx.fill('nonzero');
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    this.ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
    this.ctx.fill();
  }
  /** Solid wood with a cut all around it, so it stands clear of what is behind */
  solid(shapes: readonly (readonly Dot[])[], halo = this.paper, by = 0.8) {
    const { ctx } = this;
    ctx.strokeStyle = halo;
    ctx.lineWidth = this.gap * by;
    ctx.lineJoin = 'round';
    for (const shape of shapes) {
      ctx.beginPath();
      through(ctx, shape);
      ctx.stroke();
    }
    for (const shape of shapes) this.fill(this.ink, shape);
  }
  /** Add one cut that swells and ends in points to the path. */
  cut([x0, y0]: Dot, [x1, y1]: Dot, wide: number, bow = 0) {
    const [dx, dy] = [x1 - x0, y1 - y0];
    const long = Math.hypot(dx, dy) || 1;
    const [nx, ny] = [-dy / long, dx / long];
    // Deeper where the gouge goes in than where it comes out
    const [mx, my] = [x0 + dx * 0.4, y0 + dy * 0.4];
    this.ctx.moveTo(x0, y0);
    this.ctx.quadraticCurveTo(mx + nx * (bow + wide), my + ny * (bow + wide), x1, y1);
    this.ctx.quadraticCurveTo(mx + nx * (bow - wide), my + ny * (bow - wide), x0, y0);
  }
  /** Single cuts in one colour, `wide` in gaps */
  cuts(color: string, wide: number, lines: readonly (readonly [Dot, Dot, number?])[]) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    for (const [from, to, bow = 0] of lines) this.cut(from, to, wide * this.gap, bow);
    this.ctx.fill('nonzero');
  }
  /** Cover a shape with rows of cuts that follow the grain. */
  carve(shape: readonly Dot[] | ((ctx: Ctx) => void), color: string, { lie, light, bend, long = 7, gauge = 1 }: Grain, reach?: readonly [number, number, number, number]) {
    const { ctx } = this;
    const list = typeof shape === 'function' ? [] : shape;
    const [x0, y0, x1, y1] = reach ?? [Math.min(...list.map(([x]) => x)), Math.min(...list.map(([, y]) => y)), Math.max(...list.map(([x]) => x)), Math.max(...list.map(([, y]) => y))];
    const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
    const gap = this.gap * gauge;
    const step = gap * long;
    const [ax, ay] = [Math.cos(lie), Math.sin(lie)];
    const along = (Math.abs(ax) * (x1 - x0) + Math.abs(ay) * (y1 - y0)) / 2 + step;
    const across = (Math.abs(ay) * (x1 - x0) + Math.abs(ax) * (y1 - y0)) / 2 + gap;
    const [rows, columns] = [Math.ceil(across / gap), Math.ceil(along / step)];
    ctx.save();
    ctx.beginPath();
    if (typeof shape === 'function') shape(ctx);
    else through(ctx, shape);
    ctx.clip();
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let row = -rows; row <= rows; row++) for (let column = -columns; column <= columns; column++) {
      const shake = grit(row, column);
      const u = (column + mod(row * 0.38, 1) + (shake - 0.5) * 0.5) * step;
      const v = (row + (grit(column, row + 9) - 0.5) * 0.3) * gap;
      const [x, y] = [cx + ax * u - ay * v, cy + ay * u + ax * v];
      if (x < x0 - step || x > x1 + step || y < y0 - step || y > y1 + step) continue;
      const tone = typeof light === 'number' ? light : light(x, y);
      if (tone < 0.06) continue;
      const turn = lie + (bend ? bend(x, y) : 0);
      const half = step * (0.4 + 0.2 * tone + 0.12 * shake);
      this.cut([x - Math.cos(turn) * half, y - Math.sin(turn) * half], [x + Math.cos(turn) * half, y + Math.sin(turn) * half], gap * (0.12 + 0.82 * tone));
    }
    ctx.fill('nonzero');
    ctx.restore();
  }
}
/**
 * The palette colour nearest to a hue. A palette of greys has no hues, so it gives tones instead:
 * rank 0 stands out most from the ground, rank 1 least.
 */
function paintBox(brights: readonly string[], ground: string) {
  const grey = brights.length > 1 && brights.every((color) => rgbToHsl(...hexToRgb(color)).s < 12);
  const ranked = [...brights].sort((a, b) => contrastRatio(b, ground) - contrastRatio(a, ground));
  return (hue: number, rank: number) => (grey ? ranked[Math.round(rank * (ranked.length - 1))] : nearestHue(brights, hue));
}

/** Lightest and darkest colour, the strong ones between them, and skin that belongs to the palette */
function readPalette(bg: string, fgColors: readonly string[]) {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
  const strong = withoutColor(withoutColor(fgColors, ink), pale);
  const single = new Set([ink, pale, ...strong]).size < 3;
  const brights = single ? (night ? [0.8, 0.42, 0.62] : [0.16, 0.5, 0.32]).map((by) => lerpColor(ink, pale, by)) : [...new Set(strong)];
  const warm = hasWarmth(fgColors) && !single;
  const skins = warm ? ['#8a573a', '#d39a70', '#6b4027', '#efc19a'] : [0.86, 0.56, 0.72].map((by) => lerpColor(ink, pale, by));
  const hairs = warm ? ['#2b1c18', '#4a2a1c', lerpColor(ink, '#5a3a28', 0.4)] : [ink, lerpColor(ink, pale, 0.2)];
  return { pale, ink, night, single, brights, warm, skins, hairs, paint: paintBox(brights, bg) };
}
type PaletteReading = ReturnType<typeof readPalette>;

interface Look extends PaletteReading {
  /** Line around trees and hills. With one colour only the beasts keep the brightest one. */
  edge: string;
  /** Colours that show where the wood is cut away */
  fur: Record<'red' | 'gold' | 'blue' | 'green' | 'grey', string>;
}

// ── Beasts. One unit high, feet on y = 0, facing right. ─────────────────────

interface Part extends Grain {
  shape: readonly Dot[];
  color?: string;
  /** Lies in front of the parts before it */
  over?: boolean;
}
type Beast = (block: Block, look: Look) => void;

/** Light on top and dark below, as under the moon */
const moonlit = (top: number, bottom: number, high = 0.85, low = 0.1) => (_: number, y: number) => mix(high, low, clamp((y - top) / (bottom - top)));

function print(block: Block, color: string, parts: readonly Part[]) {
  block.solid(parts.map(({ shape }) => shape));
  for (const { shape, over, color: own = color, ...grain } of parts) {
    if (over) block.solid([shape], own, 0.55);
    block.carve(shape, own, grain);
  }
}

function eye(block: Block, look: Look, x: number, y: number, r: number, color = look.fur.gold) {
  const size = Math.max(r, block.gap * 0.42);
  block.disc(look.ink, x, y, size * 1.5);
  block.disc(color, x, y, size);
  block.disc(look.ink, x + size * 0.2, y, size * 0.42);
}

const bear: Beast = (block, look) => {
  const far = 0.16;
  print(block, look.fur.red, [
    { shape: strip([[0.44, -0.5], [0.5, -0.24], [0.52, -0.04], [0.62, -0.02]], [0.26, 0.19, 0.17, 0.07]), lie: 1.4, light: far },
    { shape: strip([[-0.3, -0.42], [-0.26, -0.22], [-0.3, -0.04], [-0.18, -0.02]], [0.28, 0.2, 0.17, 0.07]), lie: 1.5, light: far },
    { shape: [[-0.8, -0.42], [-0.74, -0.74], [-0.46, -0.88], [-0.1, -0.86], [0.2, -0.98], [0.44, -0.9], [0.6, -0.66], [0.52, -0.42], [0.26, -0.3], [-0.2, -0.26], [-0.6, -0.26]], lie: 0.12, bend: (x, y) => 0.5 * (x + 0.1) + (y + 0.6) * 0.9 * Math.sign(x + 0.1), light: moonlit(-0.92, -0.3, 0.92, 0.08), long: 5 },
    { shape: strip([[-0.6, -0.5], [-0.62, -0.24], [-0.66, -0.05], [-0.52, -0.02]], [0.42, 0.26, 0.2, 0.08]), lie: 1.5, light: (x, y) => 0.5 - (x + 0.6) * 0.9 + y * 0.2, over: true, long: 5 },
    { shape: strip([[0.26, -0.56], [0.26, -0.28], [0.22, -0.05], [0.36, -0.02]], [0.36, 0.25, 0.2, 0.08]), lie: 1.6, light: (x, y) => 0.5 - (x - 0.24) * 1.2 + y * 0.2, over: true, long: 5 },
    { shape: [[0.42, -0.92], [0.45, -1.04], [0.55, -1.06], [0.62, -0.98], [0.76, -0.9], [0.86, -0.78], [1.03, -0.72], [1.06, -0.62], [0.96, -0.55], [0.78, -0.53], [0.56, -0.55], [0.42, -0.68]], lie: 0.35, light: moonlit(-1.02, -0.56, 0.95, 0.15), over: true, long: 4 },
  ]);
  block.disc(look.ink, 0.52, -0.99, 0.035);
  block.fill(look.ink, [[1.0, -0.73], [1.07, -0.7], [1.06, -0.63], [1.0, -0.64]]);
  block.cuts(look.ink, 0.5, [[[1.02, -0.6], [0.84, -0.58], 0.012]]);
  eye(block, look, 0.77, -0.81, 0.022);
  for (const x of [-0.6, 0.27]) block.cuts(look.pale, 0.35, [0, 1, 2].map((i) => [[x + i * 0.045, -0.045], [x + 0.03 + i * 0.045, -0.005]] as const));
};

const howler: Beast = (block, look) => {
  print(block, look.fur.blue, [
    { shape: strip([[-0.34, -0.06], [-0.58, -0.05], [-0.8, -0.14], [-0.92, -0.3]], [0.12, 0.2, 0.17, 0.03]), lie: 0.2, bend: (x) => (x < -0.7 ? 0.7 : 0), light: moonlit(-0.3, 0.02, 0.9, 0.2), long: 5 },
    { shape: strip([[0.02, -0.4], [0.1, -0.18], [0.09, -0.03], [0.2, -0.015]], [0.17, 0.12, 0.1, 0.05]), lie: 1.5, light: 0.18 },
    { shape: [[-0.46, -0.06], [-0.46, -0.26], [-0.32, -0.46], [-0.16, -0.62], [-0.08, -0.78], [0.08, -0.84], [0.22, -0.72], [0.24, -0.52], [0.18, -0.34], [0.12, -0.12], [-0.1, -0.02]], lie: -0.95, bend: (x, y) => (x - y * 0.4) * 0.5, light: (x, y) => 0.9 - (x + 0.35) * 0.9 - (y + 0.8) * 0.45, long: 5 },
    { shape: strip([[0.13, -0.5], [0.19, -0.24], [0.17, -0.04], [0.28, -0.015]], [0.2, 0.12, 0.1, 0.05]), lie: 1.5, light: 0.66, over: true, long: 5 },
    { shape: [[-0.42, 0], [-0.46, -0.18], [-0.36, -0.36], [-0.14, -0.34], [0.0, -0.18], [-0.04, -0.06], [0.1, -0.035], [0.12, 0]], lie: -0.8, bend: (x) => (x + 0.2) * 1.6, light: moonlit(-0.38, -0.02, 0.95, 0.15), over: true, long: 5 },
    { shape: [[0.02, -0.74], [-0.03, -0.86], [-0.12, -1.0], [0.02, -0.96], [0.12, -1.0], [0.24, -1.12], [0.35, -1.23], [0.4, -1.19], [0.33, -1.06], [0.28, -0.99], [0.4, -1.04], [0.4, -1.0], [0.28, -0.86], [0.2, -0.72], [0.1, -0.66]], lie: -0.85, light: (x, y) => 0.95 - (x + y + 0.95) * 1.5, over: true, long: 4 },
  ]);
  block.cuts(look.ink, 0.45, [[[0.08, -0.95], [0.16, -0.99], 0.012]]);
  block.fill(look.ink, [[0.35, -1.23], [0.41, -1.22], [0.4, -1.17]]);
  // The song
  block.cuts(look.pale, 0.42, [[[0.5, -1.1], [0.52, -1.24], 0.02], [[0.6, -1.08], [0.63, -1.3], 0.035], [[0.7, -1.06], [0.74, -1.36], 0.05]]);
};

const walker: Beast = (block, look) => {
  print(block, look.fur.grey, [
    { shape: strip([[-0.5, -0.6], [-0.7, -0.5], [-0.86, -0.3], [-0.98, -0.2]], [0.1, 0.17, 0.15, 0.02]), lie: 0.75, light: 0.6, long: 5 },
    { shape: strip([[0.3, -0.46], [0.42, -0.28], [0.5, -0.12], [0.6, -0.1]], [0.17, 0.1, 0.075, 0.05]), lie: 1.2, light: 0.15 },
    { shape: strip([[-0.4, -0.5], [-0.3, -0.28], [-0.36, -0.1], [-0.3, -0.03], [-0.22, -0.015]], [0.2, 0.12, 0.08, 0.07, 0.04]), lie: 1.4, light: 0.15 },
    { shape: [[-0.64, -0.48], [-0.6, -0.68], [-0.3, -0.72], [0.06, -0.72], [0.34, -0.82], [0.5, -0.66], [0.42, -0.42], [0.12, -0.34], [-0.2, -0.4], [-0.5, -0.36]], lie: 0.02, bend: (x, y) => x * 0.35 + (y + 0.6) * 0.8, light: moonlit(-0.78, -0.38, 0.92, 0.08), long: 6 },
    { shape: strip([[-0.5, -0.54], [-0.54, -0.32], [-0.68, -0.14], [-0.66, -0.03], [-0.56, -0.015]], [0.28, 0.15, 0.08, 0.08, 0.04]), lie: 1.6, light: 0.62, over: true, long: 5 },
    { shape: strip([[0.24, -0.56], [0.2, -0.28], [0.14, -0.08], [0.24, -0.015]], [0.24, 0.12, 0.08, 0.05]), lie: 1.6, light: 0.62, over: true, long: 5 },
    { shape: [[0.34, -0.82], [0.4, -0.96], [0.43, -1.06], [0.52, -0.96], [0.62, -0.92], [0.76, -0.8], [0.96, -0.72], [0.97, -0.65], [0.84, -0.6], [0.66, -0.58], [0.46, -0.56]], lie: 0.42, light: moonlit(-1, -0.58, 0.95, 0.2), over: true, long: 4 },
  ]);
  block.fill(look.ink, [[0.93, -0.735], [0.985, -0.71], [0.96, -0.67]]);
  block.cuts(look.ink, 0.4, [[[0.95, -0.645], [0.74, -0.64], 0.01]]);
  eye(block, look, 0.64, -0.8, 0.02);
};

const elk: Beast = (block, look) => {
  const horn = look.fur.gold;
  print(block, look.fur.red, [
    { shape: [[0.42, -1.04], [0.3, -1.12], [0.1, -1.12], [-0.02, -1.24], [0.08, -1.2], [0.04, -1.36], [0.14, -1.24], [0.16, -1.4], [0.22, -1.25], [0.28, -1.38], [0.31, -1.22], [0.4, -1.12]], lie: 0.4, light: 0.3, color: horn },
    { shape: strip([[0.24, -0.44], [0.32, -0.24], [0.32, -0.04], [0.38, -0.01]], [0.15, 0.07, 0.055, 0.05]), lie: 1.5, light: 0.12 },
    { shape: strip([[-0.34, -0.5], [-0.28, -0.28], [-0.32, -0.04], [-0.26, -0.01]], [0.2, 0.08, 0.055, 0.05]), lie: 1.5, light: 0.12 },
    { shape: [[-0.6, -0.52], [-0.58, -0.76], [-0.34, -0.86], [0, -0.86], [0.18, -0.98], [0.34, -0.94], [0.42, -0.7], [0.34, -0.46], [0.08, -0.38], [-0.24, -0.42], [-0.48, -0.42]], lie: 0.05, bend: (x, y) => x * 0.4 + (y + 0.7) * 0.7, light: moonlit(-0.92, -0.42, 0.9, 0.06), long: 6 },
    { shape: strip([[-0.48, -0.62], [-0.5, -0.36], [-0.6, -0.2], [-0.56, -0.04], [-0.49, -0.01]], [0.26, 0.12, 0.075, 0.06, 0.05]), lie: 1.6, light: 0.6, over: true, long: 5 },
    { shape: strip([[0.2, -0.6], [0.17, -0.28], [0.15, -0.04], [0.22, -0.01]], [0.24, 0.085, 0.06, 0.05]), lie: 1.6, light: 0.6, over: true, long: 5 },
    { shape: [[0.22, -0.94], [0.36, -1.08], [0.44, -1.1], [0.5, -1.06], [0.64, -0.98], [0.78, -0.82], [0.82, -0.7], [0.74, -0.65], [0.64, -0.72], [0.54, -0.82], [0.5, -0.66], [0.44, -0.6], [0.36, -0.7]], lie: 0.7, light: moonlit(-1.06, -0.66, 0.92, 0.12), over: true, long: 4 },
    { shape: [[0.42, -1.06], [0.52, -1.1], [0.62, -1.2], [0.6, -1.32], [0.68, -1.24], [0.72, -1.4], [0.76, -1.25], [0.86, -1.38], [0.86, -1.22], [0.96, -1.28], [0.88, -1.12], [0.72, -1.08], [0.54, -1.03]], lie: -0.5, light: 0.75, color: horn, over: true, long: 4 },
  ]);
  block.fill(look.ink, [[0.4, -1.07], [0.28, -1.09], [0.24, -1.03], [0.36, -1.01]]);
  eye(block, look, 0.56, -0.98, 0.018);
  block.disc(look.ink, 0.77, -0.76, 0.014);
};

const fox: Beast = (block, look) => {
  const { red } = look.fur;
  print(block, red, [
    { shape: strip([[-0.42, -0.5], [-0.72, -0.4], [-1.0, -0.42], [-1.24, -0.6]], [0.12, 0.28, 0.3, 0.03]), lie: 0.1, bend: (x) => (x < -0.95 ? 0.7 : 0), light: (x) => (x < -1.02 ? 1 : 0.7), long: 5 },
    { shape: strip([[0.3, -0.36], [0.46, -0.26], [0.42, -0.12], [0.5, -0.08]], [0.14, 0.09, 0.07, 0.06]), lie: 1.2, light: 0.1 },
    { shape: strip([[-0.34, -0.4], [-0.2, -0.22], [-0.28, -0.04], [-0.18, -0.015]], [0.18, 0.1, 0.07, 0.05]), lie: 1.4, light: 0.1 },
    { shape: [[-0.54, -0.42], [-0.46, -0.6], [-0.16, -0.62], [0.16, -0.62], [0.38, -0.74], [0.5, -0.56], [0.4, -0.34], [0.1, -0.28], [-0.2, -0.32], [-0.44, -0.28]], lie: 0.03, bend: (x, y) => x * 0.3 + (y + 0.5) * 0.9, light: moonlit(-0.72, -0.3, 1, 0.16), long: 6 },
    { shape: strip([[-0.4, -0.46], [-0.42, -0.26], [-0.54, -0.1], [-0.42, -0.02]], [0.24, 0.13, 0.08, 0.05]), lie: 1.7, light: 0.6, over: true, long: 5 },
    { shape: strip([[0.24, -0.48], [0.2, -0.22], [0.14, -0.05], [0.24, -0.015]], [0.19, 0.1, 0.075, 0.05]), lie: 1.6, light: 0.6, over: true, long: 5 },
    { shape: [[0.32, -0.74], [0.32, -0.98], [0.46, -0.88], [0.54, -0.88], [0.64, -1.02], [0.68, -0.82], [0.8, -0.68], [0.98, -0.6], [0.98, -0.55], [0.8, -0.5], [0.56, -0.5], [0.4, -0.58]], lie: 0.45, light: (x, y) => (y > -0.62 ? 1 : 0.72), over: true, long: 4 },
  ]);
  block.fill(look.pale, [[0.5, -0.56], [0.72, -0.62], [0.9, -0.575], [0.78, -0.515], [0.58, -0.515]]);
  block.disc(look.ink, 0.975, -0.585, 0.026);
  eye(block, look, 0.68, -0.71, 0.019);
};

const boar: Beast = (block, look) => {
  print(block, look.fur.grey, [
    { shape: strip([[-0.62, -0.62], [-0.76, -0.58], [-0.76, -0.44], [-0.84, -0.38]], [0.05, 0.04, 0.04, 0.09]), lie: 1.4, light: 0.3 },
    { shape: strip([[0.36, -0.3], [0.4, -0.16], [0.4, -0.02]], [0.17, 0.1, 0.09]), lie: 1.5, light: 0.12 },
    { shape: strip([[-0.32, -0.3], [-0.26, -0.16], [-0.28, -0.02]], [0.18, 0.1, 0.09]), lie: 1.5, light: 0.12 },
    { shape: [[-0.68, -0.42], [-0.6, -0.72], [-0.3, -0.86], [0.02, -0.98], [0.3, -0.98], [0.52, -0.84], [0.74, -0.62], [0.98, -0.44], [1.02, -0.32], [0.92, -0.26], [0.7, -0.26], [0.44, -0.2], [0, -0.16], [-0.44, -0.2]], lie: 0.3, bend: (x, y) => (x + 0.2) * 0.25 - (y + 0.5) * 0.7, light: moonlit(-0.96, -0.24, 0.85, 0.05), long: 4 },
    { shape: strip([[-0.46, -0.36], [-0.5, -0.16], [-0.52, -0.02]], [0.28, 0.13, 0.1]), lie: 1.6, light: 0.5, over: true, long: 4 },
    { shape: strip([[0.18, -0.36], [0.18, -0.16], [0.18, -0.02]], [0.24, 0.12, 0.1]), lie: 1.6, light: 0.5, over: true, long: 4 },
    { shape: [[0.34, -0.8], [0.3, -1.02], [0.44, -0.94], [0.54, -0.78], [0.46, -0.7]], lie: 1, light: 0.8, over: true, long: 3 },
  ]);
  // Bristles, tusk and snout
  block.cuts(look.fur.grey, 0.5, Array.from({ length: 11 }, (_, i) => {
    const x = -0.5 + i * 0.075;
    const y = -0.76 - 0.21 * Math.sin(clamp((x + 0.55) / 0.9) * 1.7);
    return [[x, y + 0.03], [x - 0.07, y - 0.09]] as const;
  }));
  block.fill(look.pale, [[0.8, -0.32], [0.84, -0.42], [0.8, -0.5], [0.9, -0.42], [0.88, -0.3]]);
  block.disc(look.ink, 0.99, -0.38, 0.034, 0.05, 0.2);
  eye(block, look, 0.62, -0.62, 0.02, look.fur.red);
};

const hare: Beast = (block, look) => {
  print(block, look.fur.gold, [
    { shape: strip([[0.12, -0.62], [0.02, -0.82], [-0.1, -1.0]], [0.06, 0.12, 0.03]), lie: 1.1, light: 0.35 },
    { shape: [[-0.36, -0.06], [-0.36, -0.28], [-0.2, -0.46], [0.04, -0.54], [0.18, -0.4], [0.18, -0.16], [0.24, 0], [-0.22, 0]], lie: -0.6, bend: (x) => x * 1.6, light: moonlit(-0.52, -0.02, 0.95, 0.15), long: 4 },
    { shape: strip([[0.08, -0.34], [0.2, -0.24], [0.28, -0.3]], [0.12, 0.08, 0.06]), lie: 0.4, light: 0.7, over: true, long: 3 },
    { shape: [[-0.3, 0], [-0.3, -0.2], [-0.12, -0.28], [0.04, -0.16], [0.02, -0.06], [0.22, -0.05], [0.24, 0]], lie: -0.5, bend: (x) => x * 2, light: 0.72, over: true, long: 4 },
    { shape: [[0.0, -0.56], [0.06, -0.68], [0.18, -0.72], [0.3, -0.64], [0.36, -0.56], [0.3, -0.48], [0.14, -0.44]], lie: 0.3, light: 0.85, over: true, long: 3 },
    { shape: strip([[0.13, -0.66], [0.12, -0.88], [0.18, -1.08]], [0.07, 0.13, 0.03]), lie: 1.5, light: 0.85, over: true, long: 4 },
  ]);
  block.disc(look.pale, -0.38, -0.12, 0.075);
  block.disc(look.ink, 0.36, -0.57, 0.018);
  eye(block, look, 0.23, -0.61, 0.018, look.pale);
};

const lynx: Beast = (block, look) => {
  print(block, look.fur.gold, [
    { shape: strip([[-0.44, -0.44], [-0.62, -0.5], [-0.72, -0.62]], [0.1, 0.11, 0.09]), lie: 0.6, light: 0.7 },
    { shape: strip([[0.24, -0.3], [0.44, -0.16], [0.56, -0.04], [0.68, -0.03]], [0.16, 0.11, 0.09, 0.07]), lie: 0.7, light: 0.2 },
    { shape: [[-0.56, -0.28], [-0.5, -0.56], [-0.22, -0.62], [0.04, -0.5], [0.3, -0.54], [0.44, -0.36], [0.3, -0.16], [0, -0.14], [-0.3, -0.12]], lie: 0.15, bend: (x, y) => x * 0.4 + (y + 0.4) * 0.8, light: moonlit(-0.62, -0.14, 0.95, 0.2), long: 5 },
    { shape: [[-0.56, -0.02], [-0.56, -0.3], [-0.38, -0.48], [-0.16, -0.34], [-0.18, -0.12], [-0.04, -0.06], [-0.04, 0]], lie: -0.7, bend: (x) => (x + 0.3) * 1.4, light: 0.7, over: true, long: 5 },
    { shape: strip([[0.22, -0.36], [0.24, -0.14], [0.3, -0.04], [0.42, -0.02]], [0.2, 0.12, 0.1, 0.07]), lie: 1.4, light: 0.66, over: true, long: 4 },
    { shape: [[0.24, -0.52], [0.24, -0.72], [0.24, -0.94], [0.38, -0.82], [0.52, -0.84], [0.66, -0.96], [0.68, -0.72], [0.7, -0.52], [0.58, -0.36], [0.46, -0.32], [0.34, -0.38]], lie: 1.2, bend: (x) => (x - 0.46) * -2.2, light: (_, y) => (y > -0.52 ? 1 : 0.7), over: true, long: 3 },
  ]);
  for (const [x, y] of [[-0.42, -0.5], [-0.28, -0.54], [-0.12, -0.5], [-0.34, -0.38], [-0.18, -0.4], [-0.44, -0.26], [-0.3, -0.24], [-0.02, -0.42]]) block.disc(look.ink, x, y, 0.028, 0.02, 0.4);
  block.cuts(look.ink, 0.6, [[[0.25, -0.9], [0.2, -1.06]], [[0.65, -0.92], [0.71, -1.06]]]);
  for (const x of [0.38, 0.55]) eye(block, look, x, -0.63, 0.026, look.fur.green);
  block.fill(look.ink, [[0.43, -0.55], [0.51, -0.55], [0.47, -0.5]]);
  block.cuts(look.ink, 0.35, [[[0.47, -0.5], [0.4, -0.45], 0.01], [[0.47, -0.5], [0.54, -0.45], -0.01]]);
};

const owl: Beast = (block, look) => {
  const color = look.fur.gold;
  print(block, color, [
    { shape: [[-0.3, -0.5], [-0.3, -0.8], [-0.34, -1.02], [-0.16, -0.92], [0.16, -0.92], [0.34, -1.02], [0.3, -0.8], [0.3, -0.5], [0.2, -0.16], [0, -0.04], [-0.2, -0.16]], lie: 1.57, light: (x, y) => (y < -0.6 ? 0.5 : 0.8 - Math.abs(x) * 1.2), long: 3 },
    { shape: [[-0.24, -0.62], [-0.38, -0.44], [-0.34, -0.16], [-0.16, 0.06], [-0.14, -0.28]], lie: 1.25, light: 0.5, over: true, long: 4 },
    { shape: [[0.24, -0.62], [0.38, -0.44], [0.34, -0.16], [0.16, 0.06], [0.14, -0.28]], lie: 1.9, light: 0.3, over: true, long: 4 },
  ]);
  for (const x of [-0.13, 0.13]) {
    block.disc(look.ink, x, -0.74, 0.135);
    block.cuts(look.pale, 0.42, Array.from({ length: 12 }, (_, i) => {
      const [c, s] = [Math.cos((i / 12) * TAU), Math.sin((i / 12) * TAU)];
      return [[x + c * 0.13, -0.74 + s * 0.13], [x + c * 0.075, -0.74 + s * 0.075]] as const;
    }));
    eye(block, look, x, -0.74, 0.062, look.pale);
  }
  block.fill(color, [[-0.035, -0.69], [0.035, -0.69], [0, -0.58]]);
  for (const x of [-0.07, 0.07]) block.cuts(color, 0.6, [[[x - 0.03, -0.05], [x - 0.03, 0.03]], [[x + 0.02, -0.05], [x + 0.02, 0.03]]]);
};

const badger: Beast = (block, look) => {
  print(block, look.fur.grey, [
    { shape: strip([[-0.7, -0.4], [-0.86, -0.3], [-0.94, -0.18]], [0.12, 0.12, 0.03]), lie: 0.9, light: 0.8 },
    { shape: [[-0.76, -0.2], [-0.7, -0.52], [-0.4, -0.72], [0.02, -0.74], [0.36, -0.6], [0.5, -0.36], [0.42, -0.12], [0, -0.06], [-0.5, -0.06]], lie: 0.05, bend: (x, y) => x * 0.5 + (y + 0.4) * 0.6, light: moonlit(-0.74, -0.14, 0.9, 0.1), long: 5 },
    ...[-0.5, 0.2].map((x): Part => ({ shape: strip([[x, -0.24], [x, -0.08], [x + 0.12, -0.02]], [0.2, 0.15, 0.06]), lie: 1.5, light: 0.12, over: true })),
  ]);
  const face: Dot[] = [[0.3, -0.3], [0.34, -0.56], [0.48, -0.66], [0.7, -0.52], [0.98, -0.3], [0.96, -0.22], [0.7, -0.16], [0.44, -0.16]];
  block.solid([face], look.pale, 0.7);
  block.fill(look.pale, [[0.4, -0.6], [0.52, -0.62], [0.96, -0.3], [0.9, -0.28], [0.6, -0.46]]);
  block.fill(look.pale, [[0.36, -0.3], [0.5, -0.36], [0.84, -0.24], [0.7, -0.19], [0.46, -0.19]]);
  block.disc(look.ink, 0.965, -0.27, 0.036);
  block.disc(look.pale, 0.42, -0.62, 0.05);
  eye(block, look, 0.66, -0.4, 0.02, look.pale);
};

const hedgehog: Beast = (block, look) => {
  const { gold } = look.fur;
  block.solid([[[-0.72, -0.1], [-0.66, -0.56], [-0.24, -0.86], [0.24, -0.76], [0.48, -0.44], [0.86, -0.18], [0.84, -0.08], [0.4, -0.02], [-0.5, 0]]]);
  const spikes: (readonly [Dot, Dot])[] = [];
  for (let ring = 0; ring < 4; ring++) for (let i = 0; i <= 11; i++) {
    const a = Math.PI * (0.98 + ((i + (ring % 2) / 2) / 11) * 0.9);
    const [near, far] = [0.24 + ring * 0.15, 0.46 + ring * 0.17];
    spikes.push([[-0.06 + Math.cos(a) * near, -0.06 + Math.sin(a) * near], [-0.1 + Math.cos(a - 0.08) * far * 0.98, -0.06 + Math.sin(a - 0.08) * far]]);
  }
  block.cuts(gold, 0.5, spikes);
  block.fill(gold, [[0.38, -0.36], [0.52, -0.38], [0.84, -0.17], [0.72, -0.09], [0.42, -0.08]]);
  block.disc(look.ink, 0.85, -0.15, 0.05);
  eye(block, look, 0.58, -0.25, 0.024, look.pale);
};

const squirrel: Beast = (block, look) => {
  print(block, look.fur.red, [
    { shape: strip([[-0.12, -0.06], [-0.4, -0.12], [-0.52, -0.42], [-0.4, -0.74], [-0.56, -0.94]], [0.1, 0.26, 0.34, 0.32, 0.05]), lie: -1.5, bend: (x, y) => (y < -0.7 ? -0.8 : 0.1), light: 0.8, long: 5 },
    { shape: [[-0.24, -0.02], [-0.22, -0.26], [-0.06, -0.46], [0.1, -0.52], [0.2, -0.36], [0.16, -0.1], [0.24, 0]], lie: -0.9, light: (x) => 0.75 - x * 2, long: 4 },
    { shape: strip([[0.08, -0.38], [0.24, -0.34], [0.3, -0.44]], [0.1, 0.07, 0.05]), lie: 0.2, light: 0.6, over: true, long: 3 },
    { shape: [[0.0, -0.56], [0.02, -0.7], [0.03, -0.84], [0.12, -0.75], [0.24, -0.7], [0.34, -0.6], [0.28, -0.5], [0.12, -0.46]], lie: 0.4, light: 0.8, over: true, long: 3 },
  ]);
  block.disc(look.fur.gold, 0.33, -0.48, 0.055, 0.07);
  eye(block, look, 0.2, -0.61, 0.022, look.pale);
};

const raven: Beast = (block, look) => {
  print(block, look.fur.blue, [
    { shape: [[-0.86, 0.06], [-0.6, -0.2], [-0.3, -0.48], [0.04, -0.66], [0.16, -0.82], [0.34, -0.86], [0.48, -0.76], [0.74, -0.68], [0.5, -0.63], [0.44, -0.44], [0.24, -0.16], [-0.1, -0.06], [-0.5, 0.0]], lie: -0.6, light: (x, y) => 0.45 - (y + 0.5) * 0.5, long: 5 },
    { shape: [[-0.66, -0.04], [-0.34, -0.36], [0.02, -0.54], [0.2, -0.4], [0.06, -0.18], [-0.24, -0.08]], lie: -0.55, light: 0.5, over: true, long: 6 },
  ]);
  block.cuts(look.fur.gold, 0.4, [[[0.04, -0.08], [0.06, 0.04]], [[0.14, -0.1], [0.16, 0.04]], [[0.5, -0.7], [0.72, -0.68]]]);
  eye(block, look, 0.36, -0.75, 0.03, look.pale);
};

const bat: Beast = (block, look) => {
  const wing = (s: number): Dot[] => [[0, -0.04], [0.24 * s, -0.3], [0.62 * s, -0.36], [1 * s, -0.1], [0.78 * s, -0.12], [0.64 * s, 0.1], [0.46 * s, 0], [0.3 * s, 0.16], [0.14 * s, 0.06]];
  print(block, look.fur.blue, [
    { shape: wing(-1), lie: 0.5, light: 0.4, long: 6 },
    { shape: wing(1), lie: -0.5, light: 0.4, long: 6 },
    { shape: [[-0.1, -0.16], [-0.12, -0.34], [-0.03, -0.24], [0.03, -0.24], [0.12, -0.34], [0.1, -0.16], [0.08, 0.14], [0, 0.22], [-0.08, 0.14]], lie: 1.5, light: 0.3, over: true, long: 3 },
  ]);
  for (const x of [-0.045, 0.045]) eye(block, look, x, -0.14, 0.02);
};

const toad: Beast = (block, look) => {
  print(block, look.fur.green, [
    { shape: [[-0.7, -0.1], [-0.6, -0.44], [-0.2, -0.7], [0.16, -0.8], [0.42, -0.9], [0.58, -0.74], [0.78, -0.56], [0.74, -0.34], [0.46, -0.16], [0.3, 0], [-0.5, 0]], lie: 0.3, light: moonlit(-0.85, -0.1, 0.8, 0.1), long: 3 },
    { shape: [[-0.7, 0], [-0.68, -0.26], [-0.36, -0.42], [-0.06, -0.2], [-0.2, -0.06], [0.06, 0]], lie: -0.4, light: 0.6, over: true, long: 3 },
    { shape: strip([[0.26, -0.3], [0.34, -0.12], [0.56, -0.02]], [0.18, 0.12, 0.08]), lie: 1.1, light: 0.55, over: true, long: 3 },
  ]);
  for (const [x, y] of [[-0.3, -0.52], [-0.08, -0.6], [0.06, -0.44], [-0.44, -0.4]]) block.disc(look.ink, x, y, 0.035);
  eye(block, look, 0.42, -0.76, 0.06);
  block.cuts(look.ink, 0.5, [[[0.76, -0.5], [0.4, -0.44], 0.03]]);
};

/** Beasts on the ground, with their height and how much room they take */
const GROUND: readonly { beast: Beast; size: number }[] = [
  { beast: bear, size: 0.29 },
  { beast: howler, size: 0.27 },
  { beast: elk, size: 0.33 },
  { beast: fox, size: 0.2 },
  { beast: boar, size: 0.22 },
  { beast: walker, size: 0.25 },
  { beast: lynx, size: 0.23 },
];
const SMALL: readonly { beast: Beast; size: number }[] = [
  { beast: hare, size: 0.13 },
  { beast: badger, size: 0.13 },
  { beast: hedgehog, size: 0.075 },
  { beast: toad, size: 0.065 },
];

// ── The forest ──────────────────────────────────────────────────────────────

/** Somebody small in a hooded cloak, one unit high, with the lantern at (0.42, -0.5) */
function drawWanderer(block: Block, look: Look) {
  const { red, gold } = look.fur;
  print(block, red, [
    { shape: strip([[-0.08, -0.14], [-0.1, -0.02], [0.02, -0.01]], [0.1, 0.09, 0.06]), lie: 1.5, light: 0.1 },
    { shape: strip([[0.1, -0.14], [0.12, -0.02], [0.24, -0.01]], [0.1, 0.09, 0.06]), lie: 1.5, light: 0.1 },
    { shape: [[-0.3, -0.12], [-0.22, -0.44], [-0.12, -0.68], [-0.13, -0.86], [0.0, -1.0], [0.14, -0.94], [0.2, -0.8], [0.18, -0.66], [0.2, -0.4], [0.26, -0.12], [0, -0.07]], lie: 1.5, bend: (x) => x * -0.9, light: (x, y) => 0.35 + (x + 0.2) * 1.5 + (y < -0.7 ? 0.2 : 0), long: 6 },
    { shape: strip([[0.08, -0.62], [0.22, -0.6], [0.4, -0.64]], [0.15, 0.13, 0.06]), lie: 0.1, light: 0.8, over: true, long: 4 },
  ]);
  block.fill(look.warm ? look.skins[1] : look.pale, [[0.07, -0.88], [0.17, -0.86], [0.21, -0.78], [0.16, -0.7], [0.06, -0.72]]);
  block.disc(look.ink, 0.145, -0.79, Math.max(0.013, block.gap * 0.18));
  block.cuts(look.ink, 0.3, [[[0.13, -0.735], [0.19, -0.745], 0.008]]);
  block.cuts(look.pale, 0.3, [[[0.41, -0.66], [0.41, -0.56]]]);
  block.fill(look.ink, [[0.35, -0.58], [0.47, -0.58], [0.49, -0.4], [0.33, -0.4]]);
  block.fill(gold, [[0.37, -0.55], [0.45, -0.55], [0.465, -0.43], [0.355, -0.43]]);
  block.disc(look.pale, 0.41, -0.48, 0.028, 0.045);
}

/** Old trunk from the ground at y = 0 up to `tall`, with boughs. The light comes from the side `lit`. */
function drawTrunk(block: Block, look: Look, tall: number, wide: number, lit: number, own: Rand, guests: boolean) {
  const [sway, hole, birchy, ...bough] = rolls(own, 14);
  const birch = birchy < 0.3;
  const lean = (y: number) => 0.05 * (sway - 0.5) * Math.sin(y * 3 + sway * 9);
  const steps = 7;
  const spine = Array.from({ length: steps + 1 }, (_, i): Dot => [lean((-tall * i) / steps), (-tall * i) / steps]);
  const girth = spine.map((_, i) => wide * (i === 0 ? 1.9 : i === 1 ? 1.06 : i === steps ? 0.16 : i === steps - 1 ? 0.55 : 1 - i * 0.05));
  const trunk = strip([[spine[0][0], 0.03], ...spine.slice(1)], girth);
  const arms = Array.from({ length: 4 }, (_, i) => {
    const y = -tall * (0.42 + i * 0.15 + bough[i] * 0.08);
    const side = (i % 2 ? 1 : -1) * (sway < 0.5 ? 1 : -1);
    const long = 0.13 + bough[i + 4] * 0.12;
    return { y, side, long, shape: strip([[lean(y), y + 0.03], [side * long * 0.5, y - 0.02], [side * long, y - 0.07 - bough[i] * 0.05]], [wide * 0.42, wide * 0.24, wide * 0.05]) };
  });
  block.solid(arms.map(({ shape }) => shape), look.edge, 0.7);
  const bark = birch ? (look.single ? lerpColor(look.ink, look.pale, 0.64) : look.pale) : look.single ? lerpColor(look.ink, look.pale, 0.46) : lerpColor(look.fur.red, look.fur.gold, 0.45);
  const across = (x: number, y: number) => ((x - lean(y)) / wide) * 2 * lit;
  for (const { shape, side } of arms) block.carve(shape, bark, { lie: -0.25 * side, light: 0.55, long: 6 });
  block.solid([trunk], look.edge, 0.7);
  if (birch) {
    block.carve(trunk, bark, { lie: 1.5708, light: (x, y) => clamp(0.72 + across(x, y) * 0.75), long: 16, gauge: 1.1 });
    const marks = Array.from({ length: Math.ceil(tall / 0.045) }, (_, i): [Dot, Dot, number] => {
      const y = -0.05 - i * 0.045;
      const from = lean(y) + wide * (grit(i, sway * 50) * 0.8 - 0.5);
      return [[from, y], [from + wide * (0.2 + grit(i, 3) * 0.3), y - 0.004], 0.005];
    });
    block.cuts(look.ink, 0.75, marks);
  } else block.carve(trunk, bark, { lie: 1.5708, bend: (x, y) => 0.22 * Math.sin(y * 21 + x * 30 + sway * 6), light: (x, y) => clamp(0.42 + across(x, y) * 0.62), long: 11 });
  // Hollow with somebody at home
  if (wide > 0.075 && hole < 0.6) {
    const y = -tall * (0.3 + hole * 0.3);
    const x = lean(y);
    const r = wide * 0.3;
    for (const k of [1.5, 1.22]) {
      block.disc(look.ink, x, y, r * k, r * k * 1.35);
      block.disc(bark, x, y, r * (k - 0.07), r * (k - 0.07) * 1.35);
    }
    block.disc(look.ink, x, y, r, r * 1.35);
    if (guests) for (const s of [-1, 1]) eye(block, look, x + s * r * 0.4, y, r * 0.2);
  }
  return arms.map(({ y, side, long }) => ({ x: side * long * 0.62, y: y - 0.035, side }));
}

/** Spruce of one unit, with the snowless boughs of summer */
function drawSpruce(block: Block, look: Look, light: number, lit: number, roll: number) {
  const tiers = 5 + Math.floor(roll * 2);
  const { green } = look.fur;
  block.solid([strip([[0, 0.02], [0, -0.2]], [0.09, 0.06])]);
  for (let i = 0; i < tiers; i++) {
    const [top, foot] = [-0.24 - ((i + 1.4) / tiers) * 0.74, -0.13 - (i / tiers) * 0.72];
    const w = 0.3 * (1 - i / (tiers + 0.6));
    const shape: Dot[] = [[0, Math.max(top - 0.04, -1.05)], [w * 0.42, mix(top, foot, 0.5)], [w, foot + 0.03], [w * 0.55, foot - 0.012], [w * 0.3, foot + 0.04], [0, foot + 0.01], [-w * 0.3, foot + 0.04], [-w * 0.55, foot - 0.012], [-w, foot + 0.03], [-w * 0.42, mix(top, foot, 0.5)]];
    block.solid([shape], i ? green : look.edge, 0.6);
    block.carve(shape, green, { lie: 1.5708, bend: (x) => -x * 3.4, light: (x, y) => clamp(light * (0.75 + (x / w) * lit * 0.6) * mix(0.5, 1.2, clamp((y - top) / (foot - top)))), long: 5 });
  }
}

/** Fern that arches out of the ground at (0, 0) */
function drawFern(block: Block, look: Look, roll: number, color: string) {
  const fronds = 5;
  for (let f = 0; f < fronds; f++) {
    const a = -Math.PI / 2 + (f - (fronds - 1) / 2) * 0.46 + (roll - 0.5) * 0.3;
    const long = 0.9 - Math.abs(f - 2) * 0.1;
    const leaves: [Dot, Dot][] = [];
    let [x, y, turn] = [0, 0, a];
    const steps = 9;
    for (let i = 0; i < steps; i++) {
      const next: Dot = [x + (Math.cos(turn) * long) / steps, y + (Math.sin(turn) * long) / steps];
      leaves.push([[x, y], next]);
      const leaf = 0.2 * Math.sin(((i + 1.4) / (steps + 1)) * Math.PI);
      if (i) for (const s of [-1, 1]) leaves.push([[x, y], [x + Math.cos(turn + s * 1.05) * leaf, y + Math.sin(turn + s * 1.05) * leaf]]);
      [x, y] = next;
      turn += (f - 2) * 0.085 + (f === 2 ? (roll - 0.5) * 0.2 : 0);
    }
    block.cuts(look.ink, 1.7, leaves);
    block.cuts(color, 0.72, leaves);
  }
}

function drawToadstool(block: Block, look: Look) {
  block.solid([strip([[0, 0.02], [0.02, -0.55]], [0.24, 0.17])]);
  block.fill(look.pale, strip([[0, 0], [0.02, -0.5]], [0.15, 0.1]));
  const cap: Dot[] = [[-0.46, -0.46], [-0.34, -0.8], [0, -1], [0.34, -0.8], [0.46, -0.46], [0, -0.4]];
  block.solid([cap]);
  block.carve(cap, look.fur.red, { lie: 0, light: 0.95, long: 5 });
  for (const [x, y, r] of [[-0.18, -0.68, 0.08], [0.12, -0.82, 0.075], [0.24, -0.58, 0.07], [-0.02, -0.55, 0.055]]) block.disc(look.pale, x, y, r);
}

// scheme-mode: semantic — a dark block in the darkest colour, cuts in the lightest, and beasts, leaves and light in the nearest hues
export const woodcutForestBeasts: PatternGenerator = {
  name: 'woodcut-forest-beasts',
  displayName: 'Woodcut Forest Beasts',
  description:
    'A deep moonlit forest cut in wood: carved lines swell and taper along bark, fur, wind and light, with a bear, howling wolves, an elk, foxes, owls and hidden eyes around a small wanderer with a lantern. Woodcut print, engraving, folk tale.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cutWidth = getParam(options, paramDefs, 'cutWidth');
    const forest = getParam(options, paramDefs, 'forest');
    const beasts = getParam(options, paramDefs, 'beasts');
    // Beasts shrink more slowly than the slider grows, so fur and faces stay readable.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.7;
    const place = forkPlaces(rand);
    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const unit = Math.max(short / granularity, 84);

    const reading = readPalette(bg, fgColors);
    // A print needs a dark ink, also with a palette of pastels.
    const palette = { ...reading, ink: contrastRatio(reading.pale, reading.ink) < 3 ? lerpColor(reading.ink, '#000000', 0.62) : reading.ink };
    const { pale, ink, single, paint } = palette;
    const [mirror, moonRoll, slide, skyRoll, deckRoll] = rolls(place(0), 5);
    const tint = (hue: number, rank: number, by: number) => {
      if (single) return lerpColor(ink, pale, by);
      // Fur as dark as the ink would hide the animal
      const color = paint(hue, rank);
      return lerpColor(color, pale, [0.16, 0.28, 0.4, 0.52].find((k) => contrastRatio(lerpColor(color, pale, k), ink) > 2.7) ?? 0.6);
    };
    const look: Look = {
      ...palette,
      edge: single ? lerpColor(ink, pale, 0.6) : pale,
      fur: { red: tint(10, 0.3, 0.86), gold: tint(44, 0, 1), blue: tint(212, 0.8, 0.8), green: tint(130, 0.6, 0.4), grey: single ? lerpColor(ink, pale, 0.92) : lerpColor(pale, paint(212, 0.8), 0.18) },
    };
    const sky = single ? lerpColor(ink, pale, 0.4) : lerpColor(pick([look.fur.blue, look.fur.blue, look.fur.blue, nearestHue(palette.brights, 290)], skyRoll), ink, 0.12);

    ctx.fillStyle = ink;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(mirror < 0.5 ? unit : -unit, unit);
    const gouge = Math.max(3.1, unit * 0.0098) * cutWidth;
    const block = new Block(ctx, ink, pale, unit, gouge);
    const { gap } = block;
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Night air: cuts run in rings around the moon and get thinner with the distance.
    const HORIZON = -halfY + 0.44;
    const moon: Dot = [(moonRoll - 0.5) * Math.min(halfX * 0.9, 1), -halfY + 0.17];
    const disc = 0.105;
    const lit = -Math.sign(moon[0] || 1);
    ctx.fillStyle = sky;
    ctx.beginPath();
    for (let ring = 1; ring * gap * 1.12 < halfX + 1; ring++) {
      const r = disc + 0.012 + ring * gap * 1.12;
      const parts = Math.max(8, Math.round((TAU * r) / (gap * 9)));
      for (let i = 0; i < parts; i++) {
        const a = ((i + grit(ring, i) * 0.5 + ring * 0.38) / parts) * TAU;
        const [x, y] = [moon[0] + Math.cos(a) * r, moon[1] + Math.sin(a) * r];
        if (y > HORIZON + 0.1 || y < -halfY - 0.05 || Math.abs(x) > halfX + 0.05) continue;
        const wind = 0.5 + 0.5 * Math.sin(x * 5 + Math.sin(y * 13 + skyRoll * 9) * 1.6 + r * 9);
        const tone = clamp(1.02 - (r - disc) * 1.25) * mix(0.5, 1, wind);
        if (tone < 0.05) continue;
        const half = ((TAU / parts) * (0.62 + 0.3 * tone)) / 2;
        block.cut([moon[0] + Math.cos(a - half) * r, moon[1] + Math.sin(a - half) * r], [moon[0] + Math.cos(a + half) * r, moon[1] + Math.sin(a + half) * r], gap * 0.98 * tone, -(half * half * r) / 1.6);
      }
    }
    ctx.fill('nonzero');
    block.disc(look.fur.gold, ...moon, disc);
    block.carve((c) => c.arc(...moon, disc, 0, TAU), pale, { lie: 1.1, light: (x) => 0.2 + ((x - moon[0]) / disc) * lit * 0.8 }, [moon[0] - disc, moon[1] - disc, moon[0] + disc, moon[1] + disc]);
    for (let i = 0; i < 3; i++) {
      const [x, y, s] = rolls(place(1, i), 3);
      block.at(mix(-halfX, halfX, (i + x) / 3), -halfY + 0.08 + y * 0.24, 0.07 + s * 0.03, (b) => bat(b, look), (s - 0.5) * 0.6);
    }

    // Hills, one behind the other
    const PITCH = 0.42;
    const CELL = 0.6;
    const hills = Math.max(2, Math.round((halfY * 2 - 0.58) / PITCH) + 1);
    const deck = GROUND.map((entry) => entry);
    const dealer = place(2);
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(dealer() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }

    // Far woods on the horizon
    for (let i = Math.floor(-halfX / 0.085) - 1; i * 0.085 < halfX + 0.085; i++) {
      const [dx, s, roll] = rolls(place(3, i), 3);
      if (s < 0.9 - forest) continue;
      block.at((i + dx * 0.6) * 0.085, HORIZON + 0.05, 0.16 + s * 0.13, (b) => drawSpruce(b, look, 0.3, lit, roll));
    }

    for (let hill = 0; hill < hills; hill++) {
      const last = hill === hills - 1;
      const [phase, swell, shift] = rolls(place(4, hill), 3);
      const base = HORIZON + 0.05 + hill * PITCH;
      const ridge = (x: number) => base + 0.026 * Math.sin(x * 3.1 + phase * TAU) + 0.012 * Math.sin(x * 7.3 + swell * TAU);
      const start = (shift - 0.5) * 0.12;
      const cells: number[] = [];
      for (let i = Math.floor((-halfX - start) / CELL) - 1; start + i * CELL < halfX + CELL; i++) cells.push(i);

      // Wood behind the beasts
      for (let i = Math.floor(-halfX / 0.15) - 1; i * 0.15 < halfX + 0.15; i++) {
        const [dx, s, roll, there] = rolls(place(5, hill, i), 4);
        if (there > forest * 0.86) continue;
        const x = (i + dx * 0.7) * 0.15;
        block.at(x, ridge(x) + 0.03, 0.3 + s * 0.16, (b) => drawSpruce(b, look, hill ? 0.62 : 0.5, lit, roll));
      }

      const land: Dot[] = [[halfX + 0.5, base + PITCH + 0.5], [-halfX - 0.5, base + PITCH + 0.5]];
      for (let x = -halfX - 0.5; x < halfX + 0.56; x += 0.06) land.push([x, ridge(x)]);
      const soil = hill % 2 || single ? look.fur.green : lerpColor(look.fur.gold, look.fur.green, 0.4);
      block.solid([land], look.edge, 0.7);
      block.carve(land, soil, { lie: 0, bend: (x) => 0.0806 * Math.cos(x * 3.1 + phase * TAU) + 0.0876 * Math.cos(x * 7.3 + swell * TAU), light: (x, y) => clamp(0.95 - (y - ridge(x)) * 3.4) * (0.7 + 0.3 * Math.sin(x * 9 + y * 24)), long: 9 }, [-halfX, base - 0.05, halfX, Math.min(halfY, base + 0.34)]);

      const things: { y: number; draw: () => void }[] = [];
      for (const i of cells) {
        const own = place(6, hill, i);
        const [there, kind, dx, dy, face, treeDx, treeWide, treeThere, small, smallDx, smallFace, extra, perch, perchKind, hidden] = rolls(own, 15);
        const middle = start + (i + 0.5) * CELL;
        // Trunks stand between the beasts.
        const tx = start + i * CELL + (treeDx - 0.5) * 0.14;
        if (treeThere < (last ? 0.1 + forest * 0.55 : 0.25 + forest * 0.75)) {
          const ty = ridge(tx) + 0.035;
          things.push({ y: ty, draw: () => {
            block.at(tx, ty, 1, (b) => {
              const perches = drawTrunk(b, look, last && hills < 3 ? 1.5 : 0.62 + treeWide * 0.2, last ? 0.1 + treeWide * 0.05 : 0.06 + treeWide * 0.035, lit, place(7, hill, i), hidden < beasts);
              const spot = perches.filter(({ y }) => ty + y > -halfY + 0.2)[Math.floor(perch * 2)];
              if (spot && perchKind < beasts * 0.92) {
                const guest = mod(i + hill * 3 + Math.floor(deckRoll * 9), 4);
                b.at(spot.x, spot.y, guest % 2 ? 0.11 : 0.15, (p) => [owl, squirrel, owl, raven][guest](p, look), 0, spot.side < 0);
              }
            });
          } });
        }
        const x = middle + (dx - 0.5) * 0.08;
        const y = ridge(x) + 0.05 + dy * 0.05;
        const order = i + hill * 3 + Math.floor(deckRoll * 7);
        if (last ? mod(i, 5) === (deckRoll < 0.5 ? 0 : 4) : hill && mod(i + hill * 2, 6) === 3) {
          // Lantern light: cuts that run away from the flame
          things.push({ y, draw: () => {
            const [lx, ly] = [x - 0.08 + 0.41 * 0.24, y - 0.48 * 0.24];
            const rays: [Dot, Dot][] = [];
            for (let k = 0; k < 44; k++) for (let ring = 0; ring < 4; ring++) {
              const a = ((k + (ring % 2) / 2) / 44) * TAU;
              const [near, far] = [0.034 + ring * 0.044, 0.07 + ring * 0.05 + grit(k, ring) * 0.02];
              rays.push([[lx + Math.cos(a) * near, ly + Math.sin(a) * near], [lx + Math.cos(a) * far, ly + Math.sin(a) * far]]);
            }
            for (let ring = 3; ring >= 0; ring--) block.cuts(ring < 2 ? lerpColor(look.fur.gold, pale, 0.35) : look.fur.gold, (0.62 - ring * 0.1) * clamp(0.045 / gap / 7, 0.55, 1), rays.filter((_, at) => at % 4 === ring));
            block.at(x - 0.08, y, 0.24, (b) => drawWanderer(b, look));
            const friend = SMALL[mod(order, SMALL.length)];
            if (small < beasts) block.at(x + 0.2, y + 0.012, friend.size, (b) => friend.beast(b, look), 0, true);
          } });
          continue;
        }
        if (there < beasts) {
          const { beast, size } = deck[mod(order, deck.length)];
          things.push({ y, draw: () => block.at(x, y, size * (0.94 + kind * 0.12), (b) => beast(b, look), 0, face < 0.5) });
        } else things.push({ y, draw: () => block.at(x, y + 0.02, 0.11, (b) => drawToadstool(b, look)) });
        if (small < beasts * 0.75) {
          const { beast, size } = SMALL[mod(order * 3 + 1, SMALL.length)];
          const sx = middle + (smallFace < 0.5 ? -1 : 1) * (0.19 + smallDx * 0.05);
          const sy = y + 0.07 + extra * 0.02;
          things.push({ y: sy, draw: () => block.at(sx, sy, size, (b) => beast(b, look), 0, smallFace > 0.5) });
        }
      }
      // Undergrowth, sometimes with eyes in it
      for (let i = Math.floor(-halfX / 0.2) - 1; i * 0.2 < halfX + 0.2; i++) {
        const [dx, dy, s, kind, roll] = rolls(place(8, hill, i), 5);
        const x = (i + dx) * 0.2;
        const y = ridge(x) + 0.12 + dy * 0.12;
        if (kind < 0.24 + forest * 0.36) things.push({ y, draw: () => block.at(x, y, 0.1 + s * 0.07, (b) => drawFern(b, look, roll, look.fur.green)) });
        else if (kind < 0.78) things.push({ y, draw: () => block.at(x, y, 0.045 + s * 0.035, (b) => drawToadstool(b, look)) });
        else if (kind > 0.88) things.push({ y, draw: () => {
          const r = 0.055 + s * 0.02;
          const bush: Dot[] = [[-1.4, 0.2], [-1.3, -0.5], [-0.6, -1], [0.1, -0.8], [0.7, -1.05], [1.3, -0.5], [1.4, 0.2]].map(([px, py]): Dot => [x + px * r, y + py * r]);
          block.solid([bush]);
          block.carve(bush, look.fur.green, { lie: 1.2, light: (_, py) => clamp((y - 0.6 * r - py) / r + 0.25), long: 3 });
          if (roll < beasts) for (const side of [-1, 1]) eye(block, look, x + side * r * 0.3, y - r * 0.38, r * 0.13);
        } });
      }
      things.sort((a, b) => a.y - b.y).forEach(({ draw }) => draw());
    }

    // Grain of the plank and spots where the ink did not take
    ctx.strokeStyle = withAlpha(ink, 0.13);
    ctx.lineWidth = gap * 0.22;
    ctx.beginPath();
    for (let y = -halfY; y < halfY; y += gap * 3.3) {
      const wave = (x: number) => y + 0.02 * Math.sin(x * 2.3 + y * 5) + 0.006 * Math.sin(x * 9 + y * 31);
      ctx.moveTo(-halfX, wave(-halfX));
      for (let x = -halfX; x < halfX + 0.05; x += 0.05) ctx.lineTo(x, wave(x));
    }
    ctx.stroke();
    ctx.fillStyle = withAlpha(pale, 0.2);
    const worn = place(9);
    for (let i = Math.ceil(halfX * halfY * 90); i > 0; i--) {
      const [x, y, long] = rolls(worn, 3);
      ctx.fillRect((x * 2 - 1) * halfX, (y * 2 - 1) * halfY, gap * (0.5 + long * 2.4), gap * 0.24);
    }
    ctx.restore();
  },
};
