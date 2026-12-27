import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'figureSize', label: 'Figure Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cutLines', label: 'Cut Lines', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'ovenGlow', label: 'Oven Glow', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Motifs shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels, so they stay readable. The backing scale is taken out here, so the
 * oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  // At least seven tenths of the full size, so that the granularity still works on small pictures
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.7, smallest));
}

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
  skins: string[];
  hairs: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37'] : tones([0.98, 0.72, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
  };
}

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette's colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

type Tone = (hue: number, level: number, plain?: number) => string;

/** Tints by hue and brightness. A palette with few hues takes `plain` as the brightness, so that parts still differ. */
function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

/** One pass of the gouge: from where it goes in to where it runs out, and how far it bends */
type Cut = readonly [Dot, Dot, number?];

const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const span = (count: number) => Array.from({ length: count }, (_, i) => i);

/** The same number between 0 and 1 for the same place, for the hand of the cutter */
const grit = (i: number, k: number) => wrap(Math.sin(i * 127.1 + k * 311.7) * 43758.5453, 1);

/** The two flat colours, the ink and the paper of one print */
interface Inks {
  ink: string;
  paper: string;
  leaf: string;
  warm: string;
  night: boolean;
  /** Width of the bare line around things */
  halo: number;
}

function through(ctx: Ctx, points: readonly Dot[]) {
  const n = points.length;
  ctx.moveTo(...points[0]);
  for (let i = 0; i < n; i++) {
    const [a, b, c, d] = [points[wrap(i - 1, n)], points[i], points[(i + 1) % n], points[(i + 2) % n]];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  ctx.closePath();
}

/** Outline along a path that is `wide[i]` thick at its points */
function strip(path: readonly Dot[], wide: readonly number[]): Dot[] {
  const sides = path.map(([x, y], i): [Dot, Dot] => {
    const [a, b] = [path[Math.max(0, i - 1)], path[Math.min(path.length - 1, i + 1)]];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const by = wide[Math.min(i, wide.length - 1)] / 2 / (Math.hypot(dx, dy) || 1);
    return [[x - dy * by, y + dx * by], [x + dy * by, y - dx * by]];
  });
  return [...sides.map(([left]) => left), ...sides.map(([, right]) => right).reverse()];
}

const oval = (x: number, y: number, rx: number, ry = rx, turn = 0): Dot[] =>
  span(10).map((i) => {
    const [px, py] = polar(1, (i / 10) * TAU);
    return [x + px * rx * Math.cos(turn) - py * ry * Math.sin(turn), y + px * rx * Math.sin(turn) + py * ry * Math.cos(turn)];
  });

/** A lino block: solid shapes with a bare line around them, cuts of a gouge, and flats that sit a little off */
class Lino {
  constructor(
    readonly ctx: Ctx,
    readonly inks: Inks,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    /** How far the flats are off, in the units of the thing */
    readonly off: Dot,
    /** Units of the thing per unit of the garden */
    readonly grow = 1,
  ) {}
  at(x: number, y: number, size: number, draw: (block: Lino) => void, turn = 0, mirror = false) {
    const { ctx, off } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    // The flats are off in one direction for the whole sheet, whatever way a thing is turned
    const [c, s] = [Math.cos(turn), Math.sin(turn)];
    const own: Dot = [((off[0] * c + off[1] * s) / size) * (mirror ? -1 : 1), (off[1] * c - off[0] * s) / size];
    // Small things get a little less bare paper around them
    draw(new Lino(ctx, this.inks, this.pixel * size, own, this.grow / size ** 0.6));
    ctx.restore();
  }
  fill(color: string, ...shapes: (readonly Dot[])[]) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    for (const shape of shapes) through(this.ctx, shape);
    this.ctx.fill('nonzero');
  }
  poly(color: string, ...points: Dot[]) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    for (const point of points) this.ctx.lineTo(...point);
    this.ctx.fill();
  }
  dot(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    this.ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
    this.ctx.fill();
  }
  /** Bare paper around shapes */
  clear(...shapes: (readonly Dot[])[]) {
    const { ctx, inks } = this;
    ctx.strokeStyle = inks.paper;
    ctx.lineWidth = Math.max(inks.halo * this.grow, 2 / this.pixel);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const shape of shapes) through(ctx, shape);
    ctx.stroke();
  }
  /** The flat below a shape */
  under(color: string, shape: readonly Dot[]) {
    this.fill(color, shape.map(([x, y]): Dot => [x + this.off[0], y + this.off[1]]));
  }
  /** Solid ink on a flat */
  mass(flat: string | null, ...shapes: (readonly Dot[])[]) {
    this.clear(...shapes);
    if (flat) for (const shape of shapes) this.under(flat, shape);
    this.fill(this.inks.ink, ...shapes);
  }
  /** Cut free: an ink line around a flat that sits a little off */
  open(flat: string | null, shape: readonly Dot[], line = 0.02) {
    const { ctx, inks } = this;
    this.clear(shape);
    this.fill(inks.paper, shape);
    if (flat) this.under(flat, shape);
    ctx.strokeStyle = inks.ink;
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(line * this.grow, 1.2 / this.pixel);
    ctx.beginPath();
    through(ctx, shape);
    ctx.stroke();
  }
  /** Passes of a gouge: round where it goes in, pointed where it comes out */
  cuts(color: string, wide: number, lines: readonly Cut[]) {
    const { ctx } = this;
    const half = Math.max(wide * 0.68, 0.7 / this.pixel);
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const [[x0, y0], [x1, y1], bow = 0] of lines) {
      const [dx, dy] = [x1 - x0, y1 - y0];
      const long = Math.hypot(dx, dy) || 1;
      const [nx, ny] = [-dy / long, dx / long];
      const [mx, my] = [x0 + dx * 0.5 + nx * bow * 1.33, y0 + dy * 0.5 + ny * bow * 1.33];
      const [sx, sy] = [x0 + nx * bow * 0.4, y0 + ny * bow * 0.4];
      ctx.moveTo(x0, y0);
      ctx.bezierCurveTo(sx + nx * half, sy + ny * half, mx + nx * half, my + ny * half, x1, y1);
      ctx.bezierCurveTo(mx - nx * half, my - ny * half, sx - nx * half, sy - ny * half, x0, y0);
    }
    ctx.fill('nonzero');
  }
  clip(shape: readonly Dot[], draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    through(ctx, shape);
    ctx.clip();
    draw();
    ctx.restore();
  }
  /** Rows of cuts across a shape. `light` 0 leaves the ink, 1 cuts nearly all of it away. */
  comb(shape: readonly Dot[], color: string, lie: number, gap: number, light: (x: number, y: number) => number, bend: (x: number, y: number) => number = () => 0) {
    const [xs, ys] = [shape.map(([x]) => x), shape.map(([, y]) => y)];
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const space = Math.max(gap, 3.4 / this.pixel);
    const step = space * 5;
    const [ax, ay] = [Math.cos(lie), Math.sin(lie)];
    const reach = Math.hypot(x1 - x0, y1 - y0) / 2;
    const [rows, columns] = [Math.ceil(reach / space), Math.ceil(reach / step)];
    const bins: Cut[][] = [[], [], []];
    for (let row = -rows; row <= rows; row++) for (let column = -columns; column <= columns; column++) {
      const [u, v] = [(column + wrap(row * 0.38, 1) + (grit(row, column) - 0.5) * 0.4) * step, (row + (grit(column, row) - 0.5) * 0.24) * space];
      const [x, y] = [(x0 + x1) / 2 + ax * u - ay * v, (y0 + y1) / 2 + ay * u + ax * v];
      if (x < x0 - step || x > x1 + step || y < y0 - step || y > y1 + step) continue;
      const tone = clamp(light(x, y));
      if (tone < 0.1) continue;
      const [cx, cy] = polar(step * (0.3 + tone * 0.2), lie + bend(x, y));
      bins[tone < 0.4 ? 0 : tone < 0.7 ? 1 : 2].push([[x - cx, y - cy], [x + cx, y + cy]]);
    }
    this.clip(shape, () => bins.forEach((lines, i) => this.cuts(color, space * [0.26, 0.44, 0.62][i], lines)));
  }
}

/** Height of a row and width of one bakery: an oven, a table, and the people around them */
const ROW = 2.05;
const SHOP = 5.4;

/** Light comes out of the knife: a pale form on the black block, with the shade left standing */
function lit(block: Lino, shape: readonly Dot[], lines: readonly Cut[] = [], wide = 0.02) {
  const { ink, paper } = block.inks;
  block.fill(paper, shape);
  if (lines.length) block.clip(shape, () => block.cuts(ink, wide, lines));
}
/** Straight-edged form with slightly round corners */
const box = (x: number, y: number, w: number, h: number): Dot[] => [[x, y], [x + w / 2, y - h * 0.015], [x + w, y], [x + w * 1.005, y + h / 2], [x + w, y + h], [x + w / 2, y + h], [x, y + h], [x - w * 0.005, y + h / 2]];

type Bread = 'round' | 'long' | 'plait' | 'ring' | 'tin';
const BREADS: readonly Bread[] = ['round', 'long', 'plait', 'ring', 'tin'];
/** A loaf on (0, 0), about one wide for the long ones */
function loaf(block: Lino, kind: Bread, warm = false) {
  const { ink, paper, leaf } = block.inks;
  const skin = warm ? leaf : paper;
  if (kind === 'round') {
    const shape = oval(0, -0.22, 0.34, 0.24);
    block.fill(skin, shape);
    block.clip(shape, () => block.cuts(ink, 0.045, [[[-0.2, -0.38], [-0.1, -0.12], 0.06], [[-0.02, -0.44], [0.04, -0.12], 0.05], [[0.16, -0.42], [0.2, -0.14], 0.05], [[-0.34, -0.06], [0.34, -0.03], -0.03]]));
  } else if (kind === 'long') {
    const shape = oval(0, -0.15, 0.52, 0.16);
    block.fill(skin, shape);
    block.clip(shape, () => block.cuts(ink, 0.045, span(5).map((i): Cut => [[-0.38 + i * 0.18, -0.26], [-0.26 + i * 0.18, -0.06], 0.03])));
  } else if (kind === 'plait') {
    for (const i of span(4)) {
      const shape = oval(-0.33 + i * 0.22, -0.16, 0.17, 0.13, i % 2 ? 0.5 : -0.5);
      block.fill(ink, shape.map(([x, y]): Dot => [x * 1.02, y * 1.06]));
      block.fill(skin, shape.map(([x, y]): Dot => [x, y + 0.004]));
      block.cuts(ink, 0.03, [[[-0.42 + i * 0.22, -0.16], [-0.24 + i * 0.22, -0.17], 0.04]]);
    }
  } else if (kind === 'ring') {
    block.dot(skin, 0, -0.26, 0.28, 0.26);
    block.dot(ink, 0, -0.26, 0.11, 0.1);
    block.cuts(ink, 0.035, span(8).map((i): Cut => [polar(0.25, i * 0.785, 0, -0.26), polar(0.14, i * 0.785 + 0.3, 0, -0.26)]));
  } else {
    block.fill(skin, box(-0.33, -0.3, 0.66, 0.3));
    for (const x of [-0.22, 0, 0.22]) block.dot(skin, x, -0.31, 0.135, 0.1);
    block.cuts(ink, 0.04, [[[-0.11, -0.36], [-0.11, -0.1]], [[0.11, -0.36], [0.11, -0.1]], [[-0.3, -0.06], [0.3, -0.05]]]);
  }
}

interface Baker {
  hands: readonly [Dot, Dot];
  /** Leans forward, in radians */
  lean?: number;
  mood?: 'smile' | 'sleep' | 'open';
  style: number;
}
/** A stout baker in profile to the right, light from the right. Stands on (0, 0), about 1.4 tall. */
function baker(block: Lino, { hands, lean = 0, mood = 'smile', style }: Baker, cuts: number, tools?: (block: Lino) => void) {
  const { ink, paper, leaf } = block.inks;
  const rows = Math.round(mix(3, 7, cuts));
  // Trousers stay black, with a cut along the lit side; the shoes are cut free
  for (const s of [-1, 1]) {
    block.fill(ink, strip([[s * 0.09 - 0.02, -0.42], [s * 0.12, -0.2], [s * 0.13, -0.05]], [0.2, 0.17, 0.13]));
    block.cuts(paper, 0.032, [[[s * 0.1 + 0.075, -0.32], [s * 0.13 + 0.06, -0.07]], ...(cuts > 0.5 ? [[[s * 0.1 + 0.02, -0.3], [s * 0.13 + 0.0, -0.1]] as Cut] : [])]);
    lit(block, [[s * 0.13 - 0.08, -0.05], [s * 0.13 + 0.03, -0.09], [s * 0.13 + 0.16, -0.04], [s * 0.13 + 0.16, 0], [s * 0.13 - 0.08, 0]]);
  }
  block.at(0, -0.4, 1, (b) => {
    // Far arm
    const far: Dot = [0.06, -0.46];
    const near: Dot = [-0.05, -0.45];
    const arm = (from: Dot, to: Dot, shade: boolean) => {
      const joint: Dot = [(from[0] + to[0]) / 2 - 0.02, Math.max(from[1], to[1]) * 0.5 + Math.min(from[1], to[1]) * 0.5 + (to[1] > -0.7 ? 0.1 : 0.0)];
      const path = [from, joint, to];
      b.fill(ink, strip(path, [0.23, 0.2, 0.15]));
      const sleeve = strip(path, [0.17, 0.145, 0.1]);
      lit(b, sleeve, shade ? span(rows + 2).map((i): Cut => {
        const [x, y] = i < rows / 2 ? between(from, joint, (i / rows) * 2) : between(joint, to, (i / rows) * 2 - 1);
        return [[x - 0.09, y + 0.07], [x + 0.01, y + 0.0]];
      }) : [], 0.022);
      b.dot(ink, ...to, 0.085);
      b.dot(paper, ...to, 0.06);
    };
    arm(far, hands[0], false);
    // Jacket and apron
    const body: Dot[] = [[-0.08, -0.6], [0.12, -0.58], [0.24, -0.38], [0.29, -0.1], [0.24, 0.1], [0, 0.14], [-0.24, 0.1], [-0.27, -0.12], [-0.22, -0.42]];
    b.fill(ink, body.map(([x, y]): Dot => [x * 1.13, (y + 0.22) * 1.07 - 0.22]));
    lit(b, body, span(rows + 1).map((i): Cut => {
      const y = -0.5 + (i / rows) * 0.6;
      return [[-0.34, y - 0.02], [-0.06 - 0.06 * grit(i, style), y + 0.05], -0.02];
    }), 0.05);
    // Apron: a warm piece that takes the light of the fire
    if (style % 3 === 0) {
      const apron: Dot[] = [[-0.02, -0.4], [0.2, -0.38], [0.265, -0.1], [0.22, 0.09], [0.02, 0.12], [-0.06, -0.12]];
      b.fill(leaf, apron);
      b.cuts(ink, 0.022, [[[0.06, -0.12], [0.21, -0.13], 0.03]]);
    } else if (style % 3 === 1) for (const y of [-0.4, -0.26, -0.12]) b.dot(ink, 0.15, y, 0.022);
    else b.cuts(ink, 0.03, span(3).map((i): Cut => [[0.02 + i * 0.08, -0.3], [0.05 + i * 0.085, 0.06], 0.01]));
    b.cuts(ink, 0.035, [[[-0.26, -0.1], [0.28, -0.12], -0.04]]);
    // Head: face to the light, the back of the head black
    b.at(0.05, -0.78, 1, (h) => {
      h.dot(ink, 0, 0, 0.25, 0.25);
      lit(h, [[-0.06, -0.2], [0.1, -0.2], [0.19, -0.08], [0.21, 0.02], [0.17, 0.15], [0.02, 0.2], [-0.1, 0.12], [-0.05, 0]], [[[-0.12, 0.1], [0.02, 0.16]], [[-0.1, 0.04], [0.0, 0.09]]], 0.03);
      h.dot(ink, 0.245, 0.03, 0.085, 0.07);
      h.dot(paper, 0.235, 0.025, 0.06, 0.05);
      if (mood === 'sleep') h.cuts(ink, 0.024, [[[0.05, 0.0], [0.16, -0.01], 0.03]]);
      else h.dot(ink, 0.11, 0.0, 0.026, 0.038);
      if (style % 4 === 0) {
        h.fill(ink, [[0.24, 0.07], [0.16, 0.07], [0.04, 0.12], [-0.03, 0.09], [0.04, 0.17], [0.15, 0.14], [0.25, 0.14]]);
      } else if (style % 4 === 1) h.fill(ink, [[0.2, 0.1], [0.05, 0.09], [-0.1, 0.02], [-0.08, 0.2], [0.05, 0.29], [0.18, 0.24]]);
      else h.cuts(ink, 0.026, [[[0.05, 0.1], [0.19, 0.09], 0.035]]);
      if (mood === 'open') h.dot(ink, 0.15, 0.11, 0.03, 0.035);
      // The hat: tall, flat, or a scarf with a knot
      h.at(0, -0.05, 1, (h) => {
      if (style % 5 === 4) {
        h.fill(ink, [[-0.24, -0.04], [-0.12, -0.27], [0.12, -0.26], [0.22, -0.1]]);
        h.fill(leaf, [[-0.2, -0.06], [-0.1, -0.23], [0.1, -0.23], [0.19, -0.11]]);
        for (const [x, y] of [[-0.1, -0.13], [0.0, -0.18], [0.1, -0.15]]) h.dot(ink, x, y, 0.018);
        h.fill(leaf, [[-0.2, -0.06], [-0.34, -0.02], [-0.32, 0.08], [-0.22, 0.02]]);
      } else {
        const tall = style % 5 === 2 ? 0.2 : 0.34;
        const hat: Dot[] = [[-0.2, -0.13], [-0.22, -0.13 - tall * 0.5], [-0.31, -0.13 - tall * 0.85], [-0.12, -0.16 - tall * 1.15], [0.1, -0.18 - tall * 1.12], [0.29, -0.13 - tall * 0.8], [0.21, -0.13 - tall * 0.45], [0.2, -0.13]];
        h.fill(ink, hat.map(([x, y]): Dot => [x * 1.14, (y + 0.3) * 1.12 - 0.3]));
        lit(h, hat, [...span(4).map((i): Cut => [[-0.17 + i * 0.09, -0.14], [-0.22 + i * 0.13, -0.13 - tall * 0.8], 0.01]), [[-0.3, -0.26], [-0.12, -0.24], 0.0] as Cut], 0.028);
        h.cuts(ink, 0.03, [[[-0.21, -0.16], [0.21, -0.17], 0.02]]);
      }
      });
    }, -lean * 0.5);
    tools?.(b);
    arm(near, hands[1], true);
  }, lean);
}

/** The oven: a black dome, bright mouth, and cuts that run away from the fire */
function oven(block: Lino, glow: number, cuts: number, roll: number) {
  const { ink, paper, leaf, warm } = block.inks;
  const dome: Dot[] = [[-0.95, 0], [-0.94, -0.7], [-0.62, -1.22], [0, -1.4], [0.62, -1.22], [0.94, -0.7], [0.95, 0], [0, 0.02]];
  block.fill(paper, dome.map(([x, y]): Dot => [x * 1.035, y * 1.03]));
  block.fill(ink, dome);
  // Bricks as cuts that lie around the mouth
  const rays: Cut[] = [];
  const count = Math.round(mix(13, 25, cuts));
  for (const ring of [0, 1, 2]) for (const i of span(count)) {
    const a = Math.PI * (1.02 + ((i + (ring % 2) * 0.5) / count) * 0.97);
    const r = 0.62 + ring * 0.14;
    if (r + 0.1 > 0.96) continue;
    rays.push([[Math.cos(a) * r * 0.97, -0.38 + Math.sin(a) * r], [Math.cos(a) * (r + 0.115) * 0.97, -0.38 + Math.sin(a) * (r + 0.115)]]);
  }
  const near = Math.ceil(rays.length * Math.min(1, glow));
  block.cuts(leaf, 0.042, rays.slice(0, near));
  block.cuts(paper, 0.03, rays.slice(near));
  const mouth: Dot[] = [[-0.5, -0.24], [-0.5, -0.5], [-0.3, -0.8], [0, -0.88], [0.3, -0.8], [0.5, -0.5], [0.5, -0.24], [0, -0.23]];
  block.fill(paper, mouth.map(([x, y]): Dot => [x * 1.1, (y + 0.5) * 1.12 - 0.5]));
  block.fill(leaf, mouth);
  block.clip(mouth, () => {
    // Flames leave black between them
    block.fill(warm, [[-0.42, -0.2], [-0.36, -0.5], [-0.26, -0.4], [-0.16, -0.72], [-0.02, -0.46], [0.08, -0.66], [0.2, -0.42], [0.32, -0.56], [0.42, -0.2]]);
    block.fill(paper, [[-0.28, -0.2], [-0.2, -0.42], [-0.1, -0.33], [0.02, -0.5], [0.12, -0.32], [0.22, -0.38], [0.3, -0.2]]);
    block.at(-0.2 + roll * 0.36, -0.21, 0.5, (b) => {
      b.fill(ink, oval(0, -0.15, 0.6, 0.23));
      loaf(b, 'long', true);
    });
  });
  block.fill(paper, box(-0.66, -0.25, 1.32, 0.09));
  // Wood below
  for (const i of span(4)) {
    const x = -0.42 + i * 0.28;
    block.dot(paper, x, -0.075, 0.1, 0.066);
    block.dot(ink, x, -0.075, 0.05, 0.032);
  }
}

// scheme-mode: semantic — darkest and palest colour are ink and paper, one warm foreground is the fire
export const linoNightBakers: PatternGenerator = {
  name: 'lino-night-bakers',
  displayName: 'Lino Night Bakers',
  description:
    'Night in the bakery, cut in black lino: all light comes out of the knife. Flour is what was taken away, the grain of the loaf runs with the smoke, and a mouse was too small to cut and stayed a dot.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const figureSize = getParam(options, paramDefs, 'figureSize');
    const cutLines = getParam(options, paramDefs, 'cutLines');
    const glow = getParam(options, paramDefs, 'ovenGlow');

    const look = lookOf(bg, fgColors);
    const { single } = look;
    const tone = toneOf(look);
    const ink = lerpColor(lerpColor(look.ink, '#000000', 0.35), tone(20, 0.05, 0.03), 0.4);
    const paper = lerpColor(look.pale, '#ffffff', single ? 0 : 0.35);
    const inks: Inks = { ink, paper, leaf: single ? lerpColor(ink, paper, 0.58) : tone(18, 0.6, 0.6), warm: single ? lerpColor(ink, paper, 0.78) : tone(42, 0.74, 0.8), night: look.night, halo: 0.03 };
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.193 * figureSize, 48);
    const [slideX, slideY, turnBread, turnStyle, turnTask] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const [hx, hy] = [width / 2 / unit, height / 2 / unit];

    ctx.save();
    ctx.fillStyle = ink;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const block = new Lino(ctx, inks, unit, [0, 0]);

    const [offX, offY] = [(slideX - 0.5) * SHOP, (slideY - 0.5) * ROW * 0.9];
    const rows = repeats(offY, ROW, hy, 1.4);
    for (const row of rows) {
      const floor = offY + row * ROW + 0.8;
      const shift = offX + wrap(row, 2) * SHOP * 0.5;
      const shops = repeats(shift, SHOP, hx, SHOP * 0.62);
      // Floor boards: long cuts
      block.poly(paper, [-hx, floor], [hx, floor], [hx, floor + 0.05], [-hx, floor + 0.05]);
      const boards: Cut[] = [];
      for (const i of repeats(0, 0.7, hx, 1)) for (const k of [0, 1]) {
        const x = i * 0.7 + k * 0.35 + grit(i, row) * 0.2;
        boards.push([[x, floor + 0.12 + k * 0.07], [x + 0.34 + grit(row, i) * 0.2, floor + 0.12 + k * 0.07]]);
      }
      block.cuts(paper, 0.026, boards);

      for (const shop of shops) {
        const x0 = shift + shop * SHOP;
        const own = rolls(placeAt(row, shop), 6);
        const id = shop * 2 + row * 3;
        // Light of the fire on the wall, and the smoke that runs along the ceiling
        const rays: Cut[] = [];
        const many = Math.round(mix(14, 30, cutLines));
        for (const i of span(many)) {
          const a = Math.PI * (1.03 + (i / (many - 1)) * 0.94);
          const r = 1.42 + grit(i, id) * 0.12;
          const far = r + (0.2 + glow * 0.62) * (0.6 + 0.4 * grit(id, i));
          const [sx, sy] = [Math.cos(a), Math.sin(a) * 0.82];
          if (floor - 0.4 + sy * far < floor - 1.72) continue;
          rays.push([[x0 + sx * r, floor - 0.38 + sy * r], [x0 + sx * far, floor - 0.38 + sy * far]]);
        }
        block.cuts(inks.leaf, 0.036, rays);
        const smoke: Cut[] = [];
        const lines = Math.round(mix(2, 5, cutLines));
        for (const k of span(lines)) for (const i of span(11)) {
          const wave = (t: number): Dot => [x0 + 0.1 + t * 0.5, floor - 1.62 - k * 0.075 + Math.sin(t * 0.72 + k * 0.25 + own[0] * 6) * 0.06];
          smoke.push([wave(i + k * 0.4), wave(i + 0.82 + k * 0.4), 0.012]);
        }
        block.cuts(paper, 0.036, smoke);

      }
      for (const shop of shops) {
        const x0 = shift + shop * SHOP;
        const own = rolls(placeAt(row, shop), 6);
        const id = shop * 2 + row * 3;
        const style = wrap(id * 3 + Math.floor(turnStyle * 20), 60);
        const bread = (k: number) => BREADS[wrap(id + k + Math.floor(turnBread * 5), 5)];

        // Shelf with loaves over the table
        const table = x0 + SHOP / 2;
        block.poly(paper, [table - 0.82, floor - 1.18], [table + 0.82, floor - 1.18], [table + 0.82, floor - 1.12], [table - 0.82, floor - 1.12]);
        for (const i of span(3)) block.at(table - 0.54 + i * 0.54, floor - 1.18, 0.46, (b) => loaf(b, bread(i), (i + id) % 3 === 0));

        block.at(x0, floor, 1, (b) => oven(b, glow, cutLines, own[1]));

        // The table with dough and flour: what was taken away
        block.at(table, floor, 1, (b) => {
          b.fill(paper, box(-0.76, -0.56, 1.52, 0.1));
          for (const s of [-1, 1]) {
            b.fill(paper, strip([[s * 0.62, -0.46], [s * 0.66, 0]], [0.1, 0.08]));
            b.cuts(ink, 0.03, [[[s * 0.62, -0.42], [s * 0.65, -0.05]]]);
          }
          b.cuts(paper, 0.03, span(Math.round(mix(3, 7, cutLines))).map((i): Cut => [[-0.46, -0.38 + i * 0.05], [0.46 - 0.1 * (i % 2), -0.38 + i * 0.05]]));
          b.at(0, -0.56, 0.62, (l) => loaf(l, bread(3), own[2] < 0.5));
          for (const i of span(14)) b.dot(paper, -0.5 + grit(i, id) * 1.0, -0.72 - grit(id, i) * 0.3, 0.012 + grit(i, i) * 0.016);
          // The mouse
          b.dot(paper, 0.28, -0.032, 0.036, 0.03);
          b.cuts(paper, 0.014, [[[0.25, -0.02], [0.13, -0.03], 0.02]]);
        });

        const tasks: readonly ((b: Lino, st: number) => void)[] = [
          // Pushes a loaf into the oven on a long peel
          (b, st) => baker(b, { hands: [[0.42, -0.28], [0.2, -0.24]], lean: 0.08, style: st }, cutLines, (t) => {
            t.fill(paper, strip([[-0.28, -0.2], [0.72, -0.31]], [0.045, 0.045]));
            t.fill(paper, oval(0.86, -0.32, 0.2, 0.05, -0.1));
            t.at(0.86, -0.34, 0.42, (l) => loaf(l, bread(1), true));
          }),
          // Carries a tray on the head
          (b, st) => baker(b, { hands: [[0.32, -0.92], [-0.2, -0.95]], style: st % 5 === 4 ? st : st + 4 - (st % 5), mood: 'open' }, cutLines, (t) => {
            t.fill(ink, oval(0.04, -1.13, 0.6, 0.06));
            t.fill(paper, oval(0.04, -1.13, 0.55, 0.035));
            for (const i of span(3)) t.at(-0.28 + i * 0.32, -1.14, 0.4, (l) => loaf(l, bread(i + 1), i === 1));
          }),
          // Hugs a loaf as long as himself
          (b, st) => baker(b, { hands: [[0.3, -0.46], [0.24, -0.16]], style: st }, cutLines, (t) => t.at(0.26, -0.3, 1.15, (l) => {
            l.fill(ink, oval(0, 0, 0.56, 0.21));
            l.at(0, 0.15, 1, (m) => loaf(m, 'long', st % 2 === 0));
          }, -1.15)),
          // Sleeps on the flour sack
          (b, st) => {
            b.fill(paper, [[-0.44, 0], [-0.46, -0.3], [-0.3, -0.52], [0.0, -0.46], [0.3, -0.52], [0.44, -0.28], [0.42, 0]]);
            b.cuts(ink, 0.04, [[[-0.36, -0.1], [-0.28, -0.4], 0.03], [[-0.2, -0.05], [-0.16, -0.34], 0.02], [[0.3, -0.08], [0.26, -0.36], -0.02]]);
            b.at(-0.04, -0.12, 0.96, (c) => baker(c, { hands: [[0.16, -0.18], [0.12, -0.12]], lean: 0.1, mood: 'sleep', style: st }, cutLines));
            for (const i of span(3)) b.dot(paper, 0.42 + i * 0.09, -1.02 - i * 0.12, 0.03 + i * 0.012);
          },
          // Throws the dough
          (b, st) => baker(b, { hands: [[0.34, -0.72], [0.02, -0.78]], style: st, mood: 'open' }, cutLines, (t) => {
            t.fill(ink, oval(0.24, -1.12, 0.4, 0.15, -0.16));
            lit(t, oval(0.24, -1.12, 0.36, 0.12, -0.16), [[[-0.05, -1.05], [0.3, -1.06], 0.03], [[0.02, -1.12], [0.44, -1.18], 0.02]], 0.026);
            t.cuts(paper, 0.026, [[[-0.16, -1.24], [0.0, -1.32], -0.03], [[0.6, -1.02], [0.52, -0.9], -0.02]]);
          }),
          // A basket for the morning
          (b, st) => baker(b, { hands: [[0.34, -0.2], [0.18, -0.16]], style: st }, cutLines, (t) => {
            for (const [x, turn] of [[0.2, -1.3], [0.34, -1.5], [0.46, -1.8]]) t.at(x, -0.2, 0.62, (l) => l.at(0.4, 0.15, 1, (m) => {
              m.fill(ink, oval(0, -0.15, 0.56, 0.2));
              loaf(m, 'long', turn < -1.6);
            }), turn);
            const basket: Dot[] = [[0.02, -0.26], [0.32, -0.24], [0.62, -0.27], [0.54, 0.08], [0.32, 0.1], [0.1, 0.08]];
            t.fill(ink, basket.map(([x, y]): Dot => [(x - 0.32) * 1.12 + 0.32, (y + 0.08) * 1.14 - 0.08]));
            lit(t, basket, span(8).map((i): Cut => [[0.02 + i * 0.08, -0.26], [0.12 + i * 0.06, 0.08]]), 0.024);
            t.cuts(ink, 0.03, [[[0.04, -0.15], [0.6, -0.16]], [[0.08, -0.04], [0.56, -0.05]]]);
          }),
        ];
        const turn = Math.floor(turnTask * 6);
        // Both sides of the oven and of the table are at work, all faces to the light
        block.at(x0 - 1.42, floor, 1, (b) => tasks[wrap(id + turn, 2) ? 0 : 1 + wrap(id + turn, 5)](b, style));
        block.at(x0 + 1.42, floor, 1, (b) => tasks[wrap(id + turn, 2) ? 1 + wrap(id + turn + 2, 5) : 0](b, style + 1), 0, true);
        block.at(table - 0.72, floor, 0.98, (b) => tasks[1 + wrap(id + turn + 1 + Math.floor(own[3] * 2), 5)](b, style + 2), 0);
        block.at(table + 0.76, floor, 0.98, (b) => tasks[1 + wrap(id + turn + 3 + Math.floor(own[4] * 2), 5)](b, style + 3), 0, true);
      }
    }
    ctx.restore();
  },
};
