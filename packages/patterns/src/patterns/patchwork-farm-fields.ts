import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import {
  forkPlaces,
  hasWarmth,
  nearestHue,
  pictureTest,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fieldSize', label: 'Field Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crops', label: 'Crops', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'traffic', label: 'Traffic', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mod = (value: number, by: number) => ((value % by) + by) % by;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const lightness = (color: string) => contrastRatio(color, '#000000');

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
  /** Natural skin tones fit the palette */
  warm: boolean;
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = new Set(fgColors).size === 1 || strong.length === 0;
  const warm = hasWarmth(fgColors) && !single;
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.5, 0.2, 0.68]) : strong,
    single,
    night: contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000'),
    warm,
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Adds a smooth line through the points, closed or open. */
function traceSmooth(ctx: Ctx, points: readonly Dot[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.03,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const point of points) ctx.lineTo(...point);
    ctx.stroke();
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    traceSmooth(ctx, points, closed);
    ctx.stroke();
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(x, y, r, from, to);
    ctx.stroke();
  }
  clip(trace: (ctx: Ctx) => void, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

// ── Tones: palette colours with a set brightness, so that crops stay apart without their hue ───────

interface Tones {
  look: Look;
  ink: string;
  pale: string;
  /** Any colour with a brightness between ink (0) and pale (1) */
  toned: (color: string, level: number) => string;
  green: string;
  gold: string;
  red: string;
  blue: string;
  violet: string;
  soil: string;
}

function tonesOf(look: Look): Tones {
  const { ink, pale, brights, single, night, warm } = look;
  const span = Math.log(lightness(pale) / lightness(ink));
  const toned = (color: string, wanted: number) => {
    if (span < 0.05) return color;
    const level = night ? wanted * 0.92 : wanted;
    const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
    return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
  };
  const near = (hue: number) => (single ? brights[0] : nearestHue(brights, hue));
  const red = near(10);
  return { look, ink, pale, toned, red, green: near(135), gold: near(46), blue: near(212), violet: near(290), soil: warm ? '#9b6743' : red };
}

// ── Fields: patches of a warped grid, so that neighbours share their crooked edges ───────

/** How a block of 3 x 3 cells is shared out: column, row, columns, rows */
const PLANS: readonly (readonly (readonly [number, number, number, number])[])[] = [
  [[0, 0, 2, 1], [2, 0, 1, 2], [0, 1, 1, 2], [1, 1, 1, 1], [1, 2, 2, 1]],
  [[0, 0, 1, 2], [1, 0, 2, 1], [1, 1, 1, 1], [2, 1, 1, 2], [0, 2, 2, 1]],
  [[0, 0, 2, 2], [2, 0, 1, 1], [2, 1, 1, 2], [0, 2, 1, 1], [1, 2, 1, 1]],
  [[0, 0, 1, 1], [1, 0, 2, 2], [0, 1, 1, 2], [1, 2, 2, 1]],
  [[0, 0, 2, 1], [2, 0, 1, 1], [0, 1, 1, 2], [1, 1, 2, 2]],
  [[0, 0, 1, 3], [1, 0, 2, 1], [1, 1, 1, 1], [2, 1, 1, 1], [1, 2, 2, 1]],
];

interface Field {
  /** `along` follows the rows, `across` counts them; both run from 0 to 1 */
  at: (along: number, across: number) => Dot;
  long: number;
  deep: number;
  edge: Dot[];
  rand: Rand;
  roll: number[];
}

class Farmer {
  constructor(
    readonly pen: Pen,
    readonly tones: Tones,
    readonly traffic: number,
    /** Things that stand up are drawn later, from back to front. */
    readonly stand: (y: number, draw: () => void) => void,
  ) {}
  /** One stroke for many lines */
  lines(color: string, width: number, all: readonly (readonly Dot[])[], cap: CanvasLineCap = 'round', dash?: number[]) {
    const { ctx, pixel } = this.pen;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / pixel);
    ctx.lineCap = cap;
    ctx.lineJoin = 'round';
    if (dash) ctx.setLineDash(dash);
    ctx.beginPath();
    for (const points of all) points.forEach((dot, i) => (i ? ctx.lineTo(...dot) : ctx.moveTo(...dot)));
    ctx.stroke();
    if (dash) ctx.setLineDash([]);
  }
  dots(color: string, r: number, all: readonly Dot[]) {
    const { ctx } = this.pen;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const [x, y] of all) {
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.fill();
  }
  /** Rows of a field, with room at both ends where the plough turns */
  rows(field: Field, wanted: number, { turn = 0.034, from = 0, to = 1 } = {}): Dot[][] {
    const pitch = Math.max(wanted, 3.2 / this.pen.pixel);
    const count = Math.max(2, Math.round((field.deep * (to - from)) / pitch));
    const end = Math.min(0.2, turn / field.long);
    const steps = Math.max(3, Math.round(field.long / 0.06));
    return Array.from({ length: count }, (_, i) => Array.from({ length: steps + 1 }, (_s, k) => field.at(mix(end, 1 - end, k / steps), mix(from, to, (i + 0.5) / count))));
  }
  /** Rows along both ends, across the others */
  ends(field: Field, wanted: number, turn = 0.034): Dot[][] {
    const pitch = Math.max(wanted, 3.2 / this.pen.pixel);
    const count = Math.max(1, Math.floor(turn / pitch));
    return [0, 1].flatMap((side) => Array.from({ length: count }, (_, i) => {
      const a = ((i + 0.5) * pitch) / field.long;
      return Array.from({ length: 9 }, (_s, k) => field.at(side ? 1 - a : a, mix(0.02, 0.98, k / 8)));
    }));
  }
  /** Places in rows; even rows are shifted by half a step */
  grid(field: Field, wanted: number, margin = 0.02, shift = 0.5): Dot[] {
    const pitch = Math.max(wanted, 4 / this.pen.pixel);
    const [n, m] = [Math.max(1, Math.round((field.long - margin * 2) / pitch)), Math.max(1, Math.round((field.deep - margin * 2) / pitch))];
    return Array.from({ length: m }, (_, j) => Array.from({ length: n }, (_s, i) => {
      const a = (i + 0.5 + (j % 2 ? shift / 2 : -shift / 2)) / n;
      return field.at(mix(margin / field.long, 1 - margin / field.long, a), mix(margin / field.deep, 1 - margin / field.deep, (j + 0.5) / m));
    })).flat();
  }
  shadow(x: number, y: number, r: number, long = 1) {
    const { ctx, look } = this.pen;
    ctx.fillStyle = withAlpha(look.ink, look.night ? 0.45 : 0.3);
    ctx.beginPath();
    ctx.ellipse(x + r * 0.6 * long, y + r * 0.42 * long, r * (1 + 0.2 * long), r * 0.92, 0.6, 0, TAU);
    ctx.fill();
  }
  tree(x: number, y: number, r: number, color: string, fruit?: string, spin = 0) {
    this.shadow(x, y, r);
    const { pen } = this;
    const { toned } = this.tones;
    pen.disc(toned(color, 0.24), x, y, r);
    const lumps = r * pen.pixel > 7 ? 6 : 0;
    for (let i = 0; i < lumps; i++) pen.disc(toned(color, 0.24), x + Math.cos(i * 1.047 + spin) * r * 0.62, y + Math.sin(i * 1.047 + spin) * r * 0.62, r * 0.5);
    pen.disc(toned(color, 0.4), x - r * 0.16, y - r * 0.18, r * 0.74);
    if (lumps) for (let i = 0; i < 4; i++) pen.disc(toned(color, 0.54), x - r * 0.24 + Math.cos(i * 1.57 + spin) * r * 0.3, y - r * 0.26 + Math.sin(i * 1.57 + spin) * r * 0.3, r * 0.21);
    if (fruit && r * pen.pixel > 5) for (let i = 0; i < 6; i++) pen.disc(fruit, x + Math.cos(i * 2.4 + spin) * r * (0.25 + i * 0.09), y + Math.sin(i * 2.4 + spin) * r * (0.25 + i * 0.09), r * 0.13);
  }
}

type Crop = (farmer: Farmer, field: Field) => void;

/** Seen from above, one unit long, driving to the right */
function drawTractor(pen: Pen, tones: Tones, color: string, tool: 'plough' | 'trailer' | 'none') {
  const { toned, ink, pale, gold, soil } = tones;
  const tyre = toned(ink, 0.06);
  if (tool === 'plough') {
    pen.line(tyre, 0.05, [-0.45, 0], [-0.72, 0]);
    pen.line(toned(gold, 0.55), 0.07, [-0.78, -0.42], [-0.66, 0.42]);
    for (const y of [-0.34, -0.11, 0.12, 0.35]) pen.facet(toned(pale, 0.8), [-0.68, y - 0.08], [-0.88, y], [-0.68, y + 0.08]);
  } else if (tool === 'trailer') {
    pen.line(tyre, 0.05, [-0.45, 0], [-0.62, 0]);
    for (const y of [-0.32, 0.32]) pen.box(tyre, -1.3, y - 0.06, 0.3, 0.12, 0.04, 0);
    pen.box(toned(soil, 0.35), -1.6, -0.29, 1.02, 0.58, 0.04, 0.04);
    for (const [x, y] of [[-1.38, -0.12], [-1.12, -0.13], [-0.85, -0.1], [-1.4, 0.13], [-1.1, 0.12], [-0.82, 0.13]]) pen.ball(toned(gold, 0.76), x, y, 0.13, 0.12, 0, 0.03);
  }
  for (const [x, y, w, h] of [[-0.4, -0.37, 0.42, 0.15], [-0.4, 0.22, 0.42, 0.15], [0.26, -0.29, 0.24, 0.11], [0.26, 0.18, 0.24, 0.11]]) pen.box(tyre, x, y, w, h, 0.05, 0);
  pen.box(color, 0.0, -0.13, 0.52, 0.26, 0.05, 0.035);
  pen.flat(deep(tones.look, color, 0.35), 0.1, -0.03, 0.36, 0.06, 0.02);
  pen.box(color, -0.36, -0.2, 0.42, 0.4, 0.06, 0.035);
  pen.flat(toned(pale, 0.95), -0.28, -0.13, 0.25, 0.26, 0.04);
}

function drawVan(pen: Pen, tones: Tones, color: string) {
  const { toned, ink, pale, blue } = tones;
  for (const [x, y] of [[-0.3, -0.27], [0.24, -0.27], [-0.3, 0.27], [0.24, 0.27]]) pen.box(toned(ink, 0.06), x - 0.09, y - 0.05, 0.18, 0.1, 0.03, 0);
  pen.box(color, -0.5, -0.25, 1, 0.5, 0.1, 0.035);
  pen.flat(light(tones.look, color, 0.45), -0.42, -0.18, 0.5, 0.36, 0.05);
  pen.flat(toned(blue, 0.25), 0.16, -0.19, 0.13, 0.38, 0.04);
  for (const y of [-0.17, 0.17]) pen.disc(toned(pale, 1), 0.46, y, 0.05);
}

function drawCow(pen: Pen, coat: string, patch: string, pink: string) {
  const { ink } = pen.look;
  for (const x of [-0.3, -0.18, 0.18, 0.3]) pen.line(coat === ink ? patch : deep(pen.look, coat, 0.35), 0.08, [x, -0.2], [x, 0]);
  pen.box(coat, -0.42, -0.56, 0.82, 0.4, 0.13, 0.045);
  pen.disc(patch, -0.18, -0.42, 0.14, 0.12);
  pen.disc(patch, 0.16, -0.32, 0.12, 0.1);
  pen.ball(coat, 0.5, -0.58, 0.14, 0.13, 0.3, 0.045);
  pen.disc(pink, 0.6, -0.53, 0.07, 0.06);
  pen.line(patch, 0.06, [0.38, -0.7], [0.32, -0.74]);
}

function drawSheep(pen: Pen, wool: string, face: string) {
  for (const x of [-0.2, 0.18]) pen.line(face, 0.09, [x, -0.2], [x, 0]);
  const lumps: Dot[] = [[-0.28, -0.36], [-0.1, -0.5], [0.14, -0.5], [0.3, -0.36], [0.12, -0.24], [-0.14, -0.24]];
  for (const [x, y] of lumps) pen.disc(deep(pen.look, wool, 0.6), x, y, 0.215);
  for (const [x, y] of lumps) pen.disc(wool, x, y, 0.18);
  pen.disc(wool, 0, -0.38, 0.22);
  pen.disc(face, 0.42, -0.46, 0.13, 0.11, 0.3);
}

/** A house in front view with its long roof: walls stand on (0, 0) */
function drawBarn(pen: Pen, wall: string, roof: string, trim: string, dark: string, silo?: string) {
  if (silo) {
    pen.box(silo, 0.62, -0.95, 0.3, 0.95, 0.02, 0.03);
    pen.form(roof, (ctx) => ctx.ellipse(0.77, -0.95, 0.16, 0.14, 0, Math.PI, TAU), 0.03);
    for (const y of [-0.7, -0.45, -0.2]) pen.line(deep(pen.look, silo, 0.3), 0.02, [0.63, y], [0.91, y]);
  }
  pen.poly(deep(pen.look, wall, 0.25), [[0.0, -0.44], [0.62, -0.44], [0.62, 0], [0.0, 0]], 0.03);
  for (const x of [0.2, 0.42]) pen.flat(trim, x, -0.3, 0.1, 0.13);
  pen.poly(roof, [[-0.26, -0.86], [0.42, -0.86], [0.7, -0.4], [0.02, -0.4]], 0.03);
  for (const t of [0.33, 0.66]) pen.line(deep(pen.look, roof, 0.25), 0.02, [mix(-0.26, 0.02, t), mix(-0.86, -0.4, t)], [mix(0.42, 0.7, t), mix(-0.86, -0.4, t)]);
  pen.poly(wall, [[-0.54, 0], [-0.54, -0.42], [-0.44, -0.68], [-0.26, -0.84], [-0.08, -0.68], [0.02, -0.42], [0.02, 0]], 0.03);
  pen.line(roof, 0.07, [-0.58, -0.4], [-0.46, -0.7], [-0.26, -0.87], [-0.06, -0.7], [0.06, -0.4]);
  pen.flat(trim, -0.41, -0.34, 0.3, 0.34);
  pen.flat(dark, -0.375, -0.305, 0.23, 0.305);
  for (const [a, b] of [[[-0.375, -0.305], [-0.145, 0]], [[-0.145, -0.305], [-0.375, 0]]] as [Dot, Dot][]) pen.line(trim, 0.025, a, b);
  pen.disc(trim, -0.26, -0.55, 0.075);
  pen.disc(dark, -0.26, -0.55, 0.045);
}

const CROPS: Record<string, Crop> = {
  plough(farmer, field) {
    const { tones: { toned, soil, gold, red, pale }, pen } = farmer;
    const done = 0.32 + field.roll[0] * 0.4;
    pen.poly(toned(soil, 0.36), field.edge, 0);
    // What is not ploughed yet
    const stubble = [...Array.from({ length: 9 }, (_, i) => field.at(i / 8, done)), ...Array.from({ length: 9 }, (_, i) => field.at(1 - i / 8, 1))];
    pen.poly(toned(gold, 0.7), stubble, 0);
    farmer.lines(toned(gold, 0.56), 0.005, farmer.rows(field, 0.017, { from: done, turn: 0.012 }), 'butt', [0.012, 0.007]);
    const rows = farmer.rows(field, 0.0195, { to: done });
    farmer.lines(toned(soil, 0.2), 0.0105, [...rows, ...farmer.ends(field, 0.0195)]);
    farmer.lines(toned(soil, 0.5), 0.003, rows.map((row) => row.map(([x, y]): Dot => [x - 0.003, y - 0.0045])));
    const spot = 0.3 + field.roll[1] * 0.45;
    const [a, b] = [field.at(spot, done), field.at(spot + 0.03, done)];
    if (field.roll[2] > farmer.traffic * 0.95) return;
    const way = Math.atan2(b[1] - a[1], b[0] - a[0]);
    farmer.stand(a[1], () => {
      pen.at(...a, 0.078, (tractor) => {
        tractor.disc(withAlpha(pen.look.ink, 0.3), 0.08, 0.14, 0.62, 0.36);
        drawTractor(tractor, farmer.tones, toned(red, 0.44), 'plough');
      }, way);
      // Gulls follow the plough
      for (let i = 0; i < 6; i++) {
        const [u, v, r] = rolls(field.rand, 3);
        const [x, y] = [a[0] - Math.cos(way) * (0.1 + u * 0.1) - Math.sin(way) * (v - 0.5) * 0.09, a[1] - Math.sin(way) * (0.1 + u * 0.1) + Math.cos(way) * (v - 0.5) * 0.09];
        const s = 0.009 + r * 0.005;
        pen.line(toned(pale, 1), 0.0042, [x - s, y - s * 0.5], [x - s * 0.3, y - s * 0.7], [x, y], [x + s * 0.3, y - s * 0.7], [x + s, y - s * 0.5]);
      }
    });
  },
  wheat(farmer, field) {
    const { tones: { toned, gold, green, ink }, pen } = farmer;
    const done = field.roll[2] < farmer.traffic * 0.7 ? 0.28 + field.roll[0] * 0.3 : 0;
    pen.poly(toned(gold, 0.74), field.edge, 0);
    farmer.lines(toned(gold, 0.62), 0.0048, [...farmer.rows(field, 0.0125, { from: done }), ...farmer.ends(field, 0.0125)]);
    farmer.lines(toned(gold, 0.88), 0.003, farmer.rows(field, 0.025, { from: done }), 'butt', [0.03, 0.018]);
    const tracks = farmer.rows(field, 0.085, { from: done });
    farmer.lines(toned(gold, 0.46), 0.0035, tracks.flatMap((row) => [row.map(([x, y]): Dot => [x - 0.004, y - 0.005]), row.map(([x, y]): Dot => [x + 0.004, y + 0.005])]), 'butt');
    if (!done) return;
    // A harvester cuts the first swaths
    pen.poly(toned(gold, 0.9), [...Array.from({ length: 9 }, (_, i) => field.at(i / 8, 0)), ...Array.from({ length: 9 }, (_, i) => field.at(1 - i / 8, done))], 0);
    farmer.lines(toned(gold, 0.76), 0.009, farmer.rows(field, 0.034, { to: done }), 'butt', [0.02, 0.008]);
    const spot = 0.3 + field.roll[1] * 0.45;
    const [a, b] = [field.at(spot, done), field.at(spot + 0.03, done)];
    farmer.stand(a[1], () => {
      pen.at(...a, 0.088, (cutter) => {
        cutter.disc(withAlpha(ink, 0.3), 0.06, 0.14, 0.6, 0.38);
        cutter.box(toned(ink, 0.06), -0.42, -0.34, 0.2, 0.68, 0.04, 0);
        cutter.box(toned(ink, 0.06), 0.06, -0.38, 0.26, 0.76, 0.05, 0);
        cutter.box(toned(green, 0.42), -0.52, -0.25, 0.86, 0.5, 0.06, 0.035);
        cutter.flat(toned(gold, 0.82), -0.42, -0.16, 0.42, 0.32, 0.05);
        cutter.flat(toned(ink, 0.2), 0.1, -0.18, 0.16, 0.36, 0.03);
        cutter.box(toned(gold, 0.6), 0.42, -0.52, 0.18, 1.04, 0.03, 0.035);
        for (let y = -0.44; y < 0.5; y += 0.16) cutter.line(toned(ink, 0.15), 0.04, [0.45, y], [0.57, y]);
      }, Math.atan2(b[1] - a[1], b[0] - a[0]));
    });
  },
  lavender(farmer, field) {
    const { tones: { toned, violet, green }, pen } = farmer;
    pen.poly(toned(violet, 0.66), field.edge, 0);
    const rows = farmer.rows(field, 0.031, { turn: 0.026 });
    farmer.lines(toned(violet, 0.24), 0.0195, rows.map((row) => row.map(([x, y]): Dot => [x + 0.004, y + 0.005])));
    farmer.lines(toned(green, 0.4), 0.0165, rows);
    farmer.lines(toned(violet, 0.42), 0.0165, rows, 'round', [0.0005, 0.0125]);
    farmer.lines(toned(violet, 0.62), 0.006, rows.map((row) => row.map(([x, y]): Dot => [x - 0.003, y - 0.004])), 'round', [0.0005, 0.0125]);
  },
  cabbage(farmer, field) {
    const { tones: { toned, soil, green }, pen } = farmer;
    pen.poly(toned(soil, 0.46), field.edge, 0);
    farmer.lines(toned(soil, 0.34), 0.008, farmer.rows(field, 0.0335));
    const heads = farmer.grid(field, 0.0335, 0.026, 0);
    farmer.dots(toned(green, 0.34), 0.0145, heads);
    farmer.dots(toned(green, 0.58), 0.0105, heads.map(([x, y]): Dot => [x - 0.001, y - 0.0015]));
    if (pen.pixel > 350) farmer.dots(toned(green, 0.8), 0.005, heads.map(([x, y]): Dot => [x - 0.002, y - 0.0025]));
  },
  vines(farmer, field) {
    const { tones: { toned, gold, green, soil, ink }, pen } = farmer;
    pen.poly(toned(gold, 0.82), field.edge, 0);
    const rows = farmer.rows(field, 0.041, { turn: 0.03 });
    farmer.lines(withAlpha(ink, 0.26), 0.0165, rows.map((row) => row.map(([x, y]): Dot => [x + 0.008, y + 0.009])), 'round', [0.026, 0.016]);
    farmer.lines(toned(soil, 0.3), 0.0035, rows);
    farmer.lines(toned(green, 0.32), 0.0155, rows, 'round', [0.026, 0.016]);
    farmer.lines(toned(green, 0.52), 0.006, rows.map((row) => row.map(([x, y]): Dot => [x - 0.002, y - 0.003])), 'round', [0.018, 0.024]);
  },
  orchard(farmer, field) {
    const { tones: { toned, green, red, gold, violet }, pen } = farmer;
    pen.poly(toned(green, 0.66), field.edge, 0);
    farmer.lines(toned(green, 0.74), 0.018, farmer.rows(field, 0.072, { turn: 0.01 }), 'butt');
    const kind = Math.floor(field.roll[1] * 3);
    const [crown, fruit] = [[green, toned(red, 0.5)], [green, toned(gold, 0.86)], [violet, toned(violet, 0.9)]][kind];
    farmer.grid(field, 0.072, 0.03).forEach(([x, y], i) => farmer.tree(x, y, 0.0245 + mod(i * 0.37, 1) * 0.004, crown, fruit, i));
  },
  hay(farmer, field) {
    const { tones: { toned, green, gold, ink }, pen } = farmer;
    pen.poly(toned(gold, 0.86), field.edge, 0);
    const swaths = farmer.rows(field, 0.034, { turn: 0.004 });
    farmer.lines(toned(green, 0.7), 0.0175, swaths, 'butt');
    farmer.lines(toned(gold, 0.72), 0.003, farmer.rows(field, 0.017, { turn: 0.004 }), 'butt', [0.014, 0.01]);
    for (const [i, [x, y]] of farmer.grid(field, 0.105, 0.03).entries()) {
      const turn = mod(i * 0.77, 1) * 0.8 - 0.4;
      farmer.stand(y, () => {
        pen.at(x, y, 0.042, (bale) => {
          bale.disc(withAlpha(ink, 0.28), 0.24, 0.24, 0.62, 0.34, 0.3);
          bale.box(toned(gold, 0.6), -0.42, -0.4, 0.72, 0.78, 0.1, 0.05);
          for (const side of [-0.2, 0.04]) bale.line(toned(gold, 0.44), 0.035, [side, -0.36], [side, 0.34]);
          bale.ball(toned(gold, 0.82), 0.32, -0.01, 0.2, 0.4, 0, 0.05);
          bale.curve(toned(gold, 0.5), 0.045, [[0.32, -0.02], [0.4, -0.08], [0.33, -0.2], [0.22, -0.02], [0.33, 0.24], [0.43, 0.04]]);
        }, turn);
      });
    }
  },
  sunflowers(farmer, field) {
    const { tones: { toned, green, gold, ink }, pen } = farmer;
    pen.poly(toned(green, 0.38), field.edge, 0);
    farmer.lines(toned(green, 0.24), 0.0075, farmer.rows(field, 0.029));
    const heads = farmer.grid(field, 0.029, 0.018);
    farmer.dots(toned(gold, 0.8), 0.0112, heads);
    if (pen.pixel > 200) farmer.dots(toned(ink, 0.18), 0.0052, heads);
  },
  tulips(farmer, field) {
    const { tones: { toned, green, red, gold, violet, pale }, pen } = farmer;
    pen.poly(toned(green, 0.46), field.edge, 0);
    const rows = farmer.rows(field, 0.0205, { turn: 0.02 });
    const bands = [toned(red, 0.46), toned(gold, 0.84), toned(violet, 0.4), toned(pale, 1), toned(red, 0.68)];
    const wide = 2 + Math.floor(field.roll[0] * 3);
    bands.forEach((color, k) => {
      const mine = rows.filter((_, i) => Math.floor(i / wide) % bands.length === mod(k + Math.floor(field.roll[1] * 5), bands.length));
      farmer.lines(color, 0.0145, mine);
      farmer.lines(withAlpha(pen.look.ink, 0.16), 0.0035, mine.map((row) => row.map(([x, y]): Dot => [x + 0.004, y + 0.0055])), 'butt', [0.005, 0.006]);
    });
  },
  tunnels(farmer, field) {
    const { tones: { toned, green, blue, pale, soil, ink }, pen } = farmer;
    pen.poly(toned(green, 0.56), field.edge, 0);
    const rows = farmer.rows(field, 0.066, { turn: 0.034 });
    const move = (by: number) => rows.map((row) => row.map(([x, y]): Dot => [x + by, y + by * 1.1]));
    farmer.lines(withAlpha(ink, 0.3), 0.042, move(0.011), 'butt');
    farmer.lines(toned(blue, 0.56), 0.045, rows, 'butt');
    farmer.lines(toned(blue, 0.86), 0.034, move(-0.003), 'butt');
    farmer.lines(toned(pale, 1), 0.012, move(-0.009), 'butt');
    farmer.lines(toned(soil, 0.36), 0.045, rows, 'butt', [0.0035, 0.032]);
  },
  corn(farmer, field) {
    const { tones: { toned, green, gold }, pen } = farmer;
    pen.poly(toned(green, 0.26), field.edge, 0);
    const rows = farmer.rows(field, 0.027);
    for (const way of [-1, 1]) {
      const leaves = rows.flatMap((row) => row.slice(1).flatMap(([x, y], i): Dot[][] => {
        const [px, py] = row[i];
        const [dx, dy] = [(x - px) / 4, (y - py) / 4];
        const far = Math.hypot(dx, dy) || 1;
        const [nx, ny] = [(-dy / far) * 0.0115 * way, (dx / far) * 0.0115 * way];
        return [0, 1, 2, 3].map((k): Dot[] => [[px + dx * k, py + dy * k], [px + dx * (k + 0.75) + nx, py + dy * (k + 0.75) + ny]]);
      }));
      farmer.lines(toned(green, way < 0 ? 0.52 : 0.4), 0.0048, leaves);
    }
    farmer.lines(toned(gold, 0.78), 0.0058, rows, 'round', [0.0005, 0.0155]);
  },
  grass(farmer, field) {
    const { tones: { toned, green, gold }, pen } = farmer;
    pen.poly(toned(green, 0.6), field.edge, 0);
    const tufts: Dot[][] = [];
    const flowers: Dot[] = [];
    const area = field.long * field.deep;
    for (let i = 0; i < area * 520; i++) {
      const [a, b, c] = rolls(field.rand, 3);
      const [x, y] = field.at(0.04 + a * 0.92, 0.05 + b * 0.9);
      if (c < 0.6) tufts.push([[x - 0.006, y - 0.007], [x, y], [x + 0.002, y - 0.009]], [[x, y], [x + 0.008, y - 0.006]]);
      else flowers.push([x, y]);
    }
    farmer.lines(toned(green, 0.44), 0.0032, tufts);
    farmer.dots(toned(gold, 0.92), 0.0042, flowers);
    // A trodden path to the water trough
    farmer.lines(toned(green, 0.7), 0.014, [Array.from({ length: 25 }, (_, i) => field.at(i / 24, 0.55 + Math.sin(i * 0.3 + field.roll[0] * 6) * 0.16))]);
  },
  meadow(farmer, field) {
    const { tones: { toned, soil, red, pale, ink }, pen } = farmer;
    CROPS.grass(farmer, field);
    const sheep = field.roll[1] < 0.5;
    const brown = field.roll[2] < 0.35;
    const herd = farmer.grid(field, 0.115, 0.05);
    herd.forEach((_, i) => {
      const [a, b, c] = rolls(field.rand, 3);
      if (c > 0.72) return;
      const [x, y] = field.at(0.1 + a * 0.8, 0.14 + b * 0.74);
      farmer.stand(y, () => {
        pen.disc(withAlpha(ink, 0.25), x + 0.008, y + 0.002, 0.026, 0.008);
        pen.at(x, y, sheep ? 0.04 : 0.056, (animal) => (sheep ? drawSheep(animal, toned(pale, 1), toned(ink, 0.12)) : drawCow(animal, brown ? toned(soil, 0.42) : toned(pale, 1), brown ? toned(pale, 1) : toned(ink, 0.1), toned(red, 0.7))), 0, i % 2 === 0);
      });
    });
  },
  pond(farmer, field) {
    const { tones: { toned, green, blue, pale, gold, soil }, pen } = farmer;
    CROPS.grass(farmer, field);
    const shape = (r: number) => Array.from({ length: 11 }, (_, i): Dot => {
      const a = (i / 11) * TAU;
      const bump = 1 + Math.sin(a * 2 + field.roll[0] * 6) * 0.14 + Math.sin(a * 3 + field.roll[1] * 6) * 0.1;
      return field.at(0.5 + Math.cos(a) * 0.33 * r * bump, 0.5 + Math.sin(a) * 0.32 * r * bump);
    });
    farmer.stand(-Infinity, () => {
      pen.blob(toned(gold, 0.8), shape(1.14), 0);
      pen.blob(toned(blue, 0.4), shape(1), 0);
      pen.blob(toned(blue, 0.54), shape(0.8).map(([x, y]): Dot => [x - 0.006, y - 0.008]), 0);
      const [x, y] = field.at(0.5, 0.5);
      for (const [dx, dy, r] of [[-0.05, -0.02, 0.028], [0.05, 0.03, 0.022]]) for (const by of [1, 0.55]) pen.form('transparent', (ctx) => ctx.ellipse(x + dx, y + dy, r * by, r * by * 0.4, 0, 0, TAU), 0.0035, toned(blue, 0.76));
      const [jx, jy] = shape(1.04).reduce((low, dot) => (dot[1] > low[1] ? dot : low));
      pen.box(toned(soil, 0.5), jx - 0.012, jy - 0.06, 0.024, 0.075, 0.003, 0.004);
      for (let k = 0; k < 4; k++) pen.line(toned(soil, 0.3), 0.003, [jx - 0.011, jy - 0.047 + k * 0.017], [jx + 0.011, jy - 0.047 + k * 0.017]);
      for (let i = 0; i < 4; i++) {
        const [dx, dy] = [-0.045 + i * 0.022, 0.006 + Math.sin(i * 2) * 0.007 - i * 0.004];
        pen.disc(toned(pale, 1), x + dx, y + dy, i ? 0.0062 : 0.0095, i ? 0.0045 : 0.007);
        pen.disc(toned(pale, 1), x + dx - 0.007, y + dy - 0.006, i ? 0.0035 : 0.005);
        pen.facet(toned(gold, 0.7), [x + dx - 0.01, y + dy - 0.008], [x + dx - 0.017, y + dy - 0.005], [x + dx - 0.01, y + dy - 0.004]);
      }
    });
    shape(1.08).forEach(([x, y], i) => {
      if (i % 3 === 0) return;
      farmer.stand(y, () => {
        for (const [dx, h] of [[-0.008, 0.028], [0, 0.036], [0.008, 0.026]]) {
          pen.line(toned(green, 0.3), 0.0045, [x + dx, y], [x + dx * 1.6, y - h]);
          pen.line(toned(soil, 0.3), 0.0065, [x + dx * 1.4, y - h * 0.72], [x + dx * 1.6, y - h]);
        }
      });
    });
  },
  farmyard(farmer, field) {
    const { tones: { toned, green, red, gold, soil, pale, ink, blue }, pen } = farmer;
    pen.poly(toned(green, 0.54), field.edge, 0);
    const inner = Array.from({ length: 12 }, (_, i): Dot => field.at(0.5 + Math.cos((i / 12) * TAU) * 0.44 * (1 + (i % 3) * 0.04), 0.53 + Math.sin((i / 12) * TAU) * 0.4));
    pen.blob(toned(gold, 0.86), inner, 0);
    const size = Math.min(field.long, field.deep);
    const [cx, cy] = field.at(0.5, 0.5);
    const barn = size * 0.44;
    const wall = field.roll[0] < 0.7 ? toned(red, 0.42) : toned(blue, 0.38);
    farmer.stand(cy, () => {
      pen.disc(withAlpha(ink, 0.28), cx + barn * 0.34, cy + barn * 0.02, barn * 0.86, barn * 0.16);
      pen.at(cx - barn * 0.1, cy + barn * 0.05, barn, (house) => drawBarn(house, wall, toned(soil, 0.26), toned(pale, 1), toned(ink, 0.1), toned(pale, 0.86)));
    });
    const [hx, hy] = [cx - size * 0.24, cy + size * 0.32];
    farmer.stand(hy, () => {
      pen.disc(withAlpha(ink, 0.28), hx + barn * 0.2, hy + barn * 0.01, barn * 0.44, barn * 0.09);
      pen.at(hx, hy, barn * 0.58, (house) => drawBarn(house, toned(pale, 0.97), toned(red, 0.54), toned(blue, 0.44), toned(ink, 0.16)), 0, true);
    });
    for (const [dx, dy, r] of [[-0.36, -0.16, 0.085], [-0.24, -0.3, 0.07], [0.38, 0.28, 0.08], [0.4, -0.34, 0.06]]) farmer.stand(cy + dy * size, () => farmer.tree(cx + dx * size, cy + dy * size, r * size, green, undefined, dx * 9));
    farmer.stand(cy + size * 0.3, () => {
      for (let i = 0; i < 6; i++) {
        const [a, b] = rolls(field.rand, 2);
        const [x, y] = [cx + (a - 0.2) * size * 0.4, cy + size * (0.16 + b * 0.16)];
        pen.disc(toned(i % 3 ? pale : red, i % 3 ? 1 : 0.4), x, y, 0.007, 0.0055);
        pen.disc(toned(red, 0.45), x + (i % 2 ? 0.006 : -0.006), y - 0.006, 0.003);
      }
      pen.at(cx + size * 0.17, cy + size * 0.33, 0.075, (tractor) => {
        tractor.disc(withAlpha(ink, 0.3), 0.08, 0.14, 0.62, 0.36);
        drawTractor(tractor, farmer.tones, toned(green, 0.4), field.roll[1] < 0.5 ? 'none' : 'trailer');
      }, -0.5 + field.roll[2]);
    });
  },
};
/** Neighbours in this list differ in colour and in rhythm. */
const ROTATION = ['wheat', 'cabbage', 'lavender', 'hay', 'orchard', 'tulips', 'plough', 'meadow', 'sunflowers', 'vines', 'corn', 'tunnels'] as const;

/** Small aeroplane from above, one unit long, flying to the right */
function drawPlane(pen: Pen, body: string, wing: string, dark: string, pale: string) {
  pen.box(wing, -0.4, -0.24, 0.13, 0.48, 0.05, 0.03);
  pen.box(wing, -0.02, -0.72, 0.27, 1.44, 0.09, 0.03);
  for (const y of [-0.56, 0.56]) {
    pen.flat(body, -0.02, y - 0.06, 0.27, 0.12);
    pen.flat(deep(pen.look, wing, 0.3), -0.02, y * 0.62 - 0.12, 0.06, 0.24, 0.02);
  }
  pen.form(body, (ctx) => {
    ctx.moveTo(0.5, -0.07);
    ctx.quadraticCurveTo(0.56, 0, 0.5, 0.07);
    ctx.lineTo(0.18, 0.105);
    ctx.lineTo(-0.44, 0.03);
    ctx.lineTo(-0.44, -0.03);
    ctx.lineTo(0.18, -0.105);
    ctx.closePath();
  }, 0.03);
  pen.flat(dark, 0.02, -0.055, 0.14, 0.11, 0.04);
  pen.flat(pale, 0.05, -0.035, 0.05, 0.03, 0.01);
  pen.disc(withAlpha(pale, 0.55), 0.56, 0, 0.025, 0.25);
  pen.line(dark, 0.03, [0.56, -0.23], [0.56, 0.23]);
}

// scheme-mode: crops take their hue from the palette and a set brightness, lanes take the lightest colour
export const patchworkFarmFields: PatternGenerator = {
  name: 'patchwork-farm-fields',
  displayName: 'Patchwork Farm Fields',
  description:
    'Farmland seen from a small aeroplane: crooked fields like patches of a quilt with ploughed furrows, wheat, lavender, tulips, vines, orchards and hay bales, winding lanes, hedges, ponds and barns, with tractors at work and cloud shadows. Countryside, map, aerial.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fieldSize = getParam(options, paramDefs, 'fieldSize');
    const crops = getParam(options, paramDefs, 'crops');
    const traffic = getParam(options, paramDefs, 'traffic');
    const unit = Math.min(width, height) / getParam(options, paramDefs, 'granularity');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const tones = tonesOf(look);
    const { toned, green, gold, red, blue, violet } = tones;
    const place = forkPlaces(rand);
    const [shiftX, shiftY, turnRoll, first, phase1, phase2] = rolls(place(0), 6);
    const visible = pictureTest({ width, height }, { unit });
    const CELL = 0.275 * fieldSize;
    const angle = (turnRoll - 0.5) * 0.9 + (turnRoll < 0.5 ? -0.12 : 0.12);
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];

    // Smooth noise with one value for each crossing of the grid
    const nodes = new Map<string, number[]>();
    const node = (i: number, j: number) => {
      const key = `${i},${j}`;
      let value = nodes.get(key);
      if (!value) nodes.set(key, (value = rolls(place(1, i, j), 2)));
      return value;
    };
    const ease = (t: number) => t * t * (3 - 2 * t);
    /** From grid to ground: every crossing moves a little, and the lines between bend with it. */
    const ground = (gx: number, gy: number): Dot => {
      const [i, j] = [Math.floor(gx), Math.floor(gy)];
      const [u, v] = [ease(gx - i), ease(gy - j)];
      const [a, b, c, d] = [node(i, j), node(i + 1, j), node(i, j + 1), node(i + 1, j + 1)];
      const shift = (k: number) => mix(mix(a[k], b[k], u), mix(c[k], d[k], u), v) - 0.5;
      const x = (gx + shiftX * 3 + shift(0) * 0.46 + Math.sin(gy * 0.8 + phase1 * TAU) * 0.22) * CELL;
      const y = (gy + shiftY * 3 + shift(1) * 0.46 + Math.sin(gx * 0.7 + phase2 * TAU) * 0.22) * CELL;
      return [x * cos - y * sin, x * sin + y * cos];
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.03);
    const standing: { y: number; draw: () => void }[] = [];
    const farmer = new Farmer(pen, tones, traffic, (y, draw) => standing.push({ y, draw }));

    // ── Which blocks can show
    const reach = Math.hypot(width, height) / 2 / unit / CELL + 3;
    const blocks: [number, number][] = [];
    for (let J = Math.floor((-reach - 3) / 3) - 1; J * 3 < reach; J++) {
      for (let I = Math.floor((-reach - 3) / 3) - 1; I * 3 < reach; I++) {
        const [x, y] = ground(I * 3 + 1.5, J * 3 + 1.5);
        if (visible(x, y, CELL * 2.7)) blocks.push([I, J]);
      }
    }

    // ── Fields
    const owner = new Map<string, number>();
    let count = 0;
    for (const [I, J] of blocks) {
      const [planRoll] = rolls(place(2, I, J), 1);
      const plan = PLANS[Math.floor(planRoll * PLANS.length)];
      plan.forEach(([c, r, w, h], k) => {
        const [x0, y0] = [I * 3 + c, J * 3 + r];
        count++;
        for (let i = 0; i < w; i++) for (let j = 0; j < h; j++) owner.set(`${x0 + i},${y0 + j}`, count);
        const middle = ground(x0 + w / 2, y0 + h / 2);
        const fieldRand = place(3, I, J, k);
        const roll = rolls(fieldRand, 5);
        if (!visible(...middle, CELL * Math.hypot(w, h) * 0.75)) return;
        const lying = w === h ? roll[3] < 0.5 : roll[3] < 0.8 === w > h;
        const at = (a: number, b: number) => (lying ? ground(x0 + a * w, y0 + b * h) : ground(x0 + b * w, y0 + a * h));
        const n = 7 * Math.max(w, h);
        const side = (f: (t: number) => Dot) => Array.from({ length: n }, (_, i) => f(i / n));
        const field: Field = {
          at,
          long: (lying ? w : h) * CELL,
          deep: (lying ? h : w) * CELL,
          edge: [...side((t) => at(t, 0)), ...side((t) => at(1, t)), ...side((t) => at(1 - t, 1)), ...side((t) => at(0, 1 - t))],
          rand: fieldRand,
          roll,
        };
        const turn = mod(Math.floor(first * 12) + I + J * 6 + k * 5, ROTATION.length);
        let kind: string = ROTATION[turn];
        if (k === plan.length - 1 && mod(I + J * 2, 3) === 0) kind = 'farmyard';
        else if (w === 1 && h === 1 && roll[4] < 0.3) kind = 'pond';
        else if (roll[4] * 0.999 + 0.0005 > crops && kind !== 'meadow') kind = 'meadow';
        ctx.save();
        ctx.beginPath();
        for (const dot of field.edge) ctx.lineTo(...dot);
        ctx.clip();
        CROPS[kind](farmer, field);
        ctx.restore();
      });
    }

    // ── Hedges, walls and lanes between the fields
    const hedges: { points: Dot[]; roll: number[] }[] = [];
    const verges: Dot[][] = [];
    const lanes: Dot[][] = [];
    const isLane = (upright: boolean, line: number) => (upright ? mod(line, 3) === 0 : mod(line, 3) === 0 && mod(line / 3 + Math.floor(first * 2), 2) === 0);
    for (const [I, J] of blocks) {
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) {
          const [i, j] = [I * 3 + c, J * 3 + r];
          for (const upright of [true, false]) {
            const mine = owner.get(`${i},${j}`);
            const other = owner.get(upright ? `${i - 1},${j}` : `${i},${j - 1}`);
            if (mine === other) continue;
            const points = Array.from({ length: 9 }, (_, k) => (upright ? ground(i, j + k / 8) : ground(i + k / 8, j)));
            if (isLane(upright, upright ? i : j)) {
              lanes.push(points);
              verges.push(points);
              continue;
            }
            verges.push(points);
            const roll = rolls(place(4, i, j, upright ? 1 : 0), 4);
            hedges.push({ points, roll });
          }
        }
      }
    }
    farmer.lines(toned(green, 0.44), 0.02, verges);
    farmer.lines(toned(green, 0.7), 0.0085, verges);
    const laneWide = 0.034;
    farmer.lines(toned(green, 0.36), laneWide + 0.02, lanes);
    farmer.lines(toned(gold, 0.6), laneWide + 0.006, lanes);
    farmer.lines(night ? toned(pale, 0.72) : toned(pale, 0.97), laneWide, lanes);
    farmer.lines(toned(gold, night ? 0.45 : 0.74), 0.0035, lanes, 'butt', [0.022, 0.018]);

    const stone = lerpColor(ink, pale, 0.5);
    const clumps: { x: number; y: number; r: number }[] = [];
    for (const { points, roll } of hedges) {
      if (roll[0] < 0.2) {
        // Dry stone wall
        farmer.lines(withAlpha(ink, 0.28), 0.013, [points.map(([x, y]): Dot => [x + 0.005, y + 0.006])]);
        farmer.lines(toned(stone, 0.34), 0.0135, [points]);
        farmer.lines(toned(stone, 0.72), 0.0095, [points], 'butt', [0.0125, 0.003]);
        farmer.lines(toned(stone, 0.86), 0.004, [points.map(([x, y]): Dot => [x - 0.0015, y - 0.002])], 'butt', [0.0125, 0.003]);
        continue;
      }
      if (roll[0] < 0.32) continue;
      const gap = roll[1] < 0.5 ? Math.floor(roll[2] * 6) + 1 : -1;
      const n = 13;
      for (let k = 0; k <= n; k++) {
        if (k === gap || k === gap + 1) continue;
        const t = (k / n) * 8;
        const [x, y] = between(points[Math.floor(Math.min(7, t))], points[Math.floor(Math.min(7, t)) + 1], t - Math.floor(Math.min(7, t)));
        clumps.push({ x, y, r: 0.0125 + mod(k * 0.618 + roll[3], 1) * 0.0045 });
      }
      if (roll[0] > 0.62) {
        for (const k of roll[3] < 0.5 ? [2, 6] : [1, 4]) {
          const [x, y] = points[k];
          const r = 0.026 + mod(roll[1] * 7 + k * 0.37, 1) * 0.014;
          standing.push({ y, draw: () => farmer.tree(x, y, r, mod(k + Math.floor(roll[2] * 9), 5) === 0 ? gold : green, undefined, roll[1] * 9 + k) });
        }
      }
    }
    for (const [color, by, shift] of [[withAlpha(ink, night ? 0.4 : 0.26), 1.1, 0.0095], [toned(green, 0.22), 1, 0], [toned(green, 0.4), 0.62, -0.003]] as const) {
      ctx.fillStyle = color;
      ctx.beginPath();
      for (const { x, y, r } of clumps) {
        ctx.moveTo(x + shift + r * by, y + shift);
        ctx.arc(x + shift, y + shift, r * by, 0, TAU);
      }
      ctx.fill();
    }

    // ── Lane traffic
    for (const [I, J] of blocks) {
      for (let c = 0; c < 3; c++) {
        const [chance, at, kind, tint, back] = rolls(place(5, I, J, c), 5);
        if (chance > traffic * 0.62) continue;
        const t = J * 3 + c + 0.2 + at * 0.6;
        const [a, b] = [ground(I * 3, t), ground(I * 3, t + 0.05)];
        const way = Math.atan2(b[1] - a[1], b[0] - a[0]) + (back < 0.5 ? Math.PI : 0);
        const x = a[0] - Math.sin(way) * 0.004;
        const y = a[1] + Math.cos(way) * 0.004;
        if (!visible(x, y, 0.15)) continue;
        standing.push({
          y,
          draw: () => pen.at(x, y, kind < 0.45 ? 0.07 : 0.06, (car) => {
            car.disc(withAlpha(ink, 0.3), 0.08, 0.14, 0.6, 0.34);
            const color = toned([red, blue, violet, gold, green][Math.floor(tint * 5)], [0.42, 0.38, 0.4, 0.66, 0.4][Math.floor(tint * 5)]);
            if (kind < 0.45) drawTractor(car, tones, color, kind < 0.3 ? 'trailer' : 'none');
            else drawVan(car, tones, color);
          }, way),
        });
      }
    }
    standing.sort((a, b) => a.y - b.y);
    for (const { draw } of standing) draw();

    // ── Cloud shadows, and what flies above the fields
    const SKY = 1.25;
    const span = Math.hypot(width, height) / 2 / unit / SKY + 1;
    for (let j = Math.floor(-span) - 1; j < span + 1; j++) {
      for (let i = Math.floor(-span) - 1; i < span + 1; i++) {
        const [dx, dy, size, kind, tint, turn] = rolls(place(6, i, j), 6);
        const [x, y] = [(i + shiftX + dx * 0.6) * SKY, (j + shiftY + dy * 0.6) * SKY * 0.8];
        const cloud = (cx: number, cy: number, s: number, color: string) => {
          ctx.fillStyle = color;
          ctx.beginPath();
          for (const [lx, ly, r] of [[-0.42, 0.04, 0.2], [-0.16, -0.08, 0.27], [0.16, -0.04, 0.25], [0.42, 0.05, 0.18], [0.02, 0.1, 0.24]]) {
            ctx.moveTo(cx + (lx + r) * s, cy + ly * s);
            ctx.arc(cx + lx * s, cy + ly * s, r * s, 0, TAU);
          }
          ctx.fill();
        };
        if (visible(x, y, 0.4)) cloud(x, y, 0.4 + size * 0.22, withAlpha(ink, night ? 0.3 : 0.17));
        const [px, py] = [x + 0.55 + (turn - 0.5) * 0.2, y + 0.34];
        if (kind < 0.25 + traffic * 0.6 && visible(px, py, 0.3)) {
          const way = (turn - 0.5) * 2.4 + (tint < 0.5 ? Math.PI : 0);
          pen.at(px + 0.06, py + 0.085, 0.17, (shade) => {
            const dark = withAlpha(ink, 0.3);
            shade.facet(dark, [0.5, -0.07], [0.25, -0.09], [0.25, -0.7], [-0.02, -0.7], [-0.02, -0.08], [-0.27, -0.05], [-0.27, -0.24], [-0.4, -0.24], [-0.4, 0.24], [-0.27, 0.24], [-0.27, 0.05], [-0.02, 0.08], [-0.02, 0.7], [0.25, 0.7], [0.25, 0.09], [0.5, 0.07]);
          }, way);
          pen.at(px, py, 0.2, (plane) => drawPlane(plane, toned(tint < 0.33 ? red : tint < 0.66 ? blue : gold, tint < 0.66 ? 0.42 : 0.7), toned(pale, 0.98), toned(ink, 0.14), pale), way);
        }
      }
    }
    ctx.restore();
  },
};
