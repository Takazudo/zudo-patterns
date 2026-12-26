import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.8, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'patternPlay', label: 'Pattern Play', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'night', label: 'Night', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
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

// ── Colours ─────────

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

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette's colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

/** The first colour that is easy to tell from `base`, by hue or by brightness */
function distinct(base: string, candidates: readonly string[], far = 105): string {
  const [r, g, b] = hexToRgb(base);
  const distance = (color: string) => {
    const [r2, g2, b2] = hexToRgb(color);
    return Math.hypot(r - r2, g - g2, b - b2);
  };
  return candidates.find((color) => distance(color) >= far) ?? contrastingColor(base, candidates);
}

// ── Drawing ─────────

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
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string | CanvasGradient, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: (ctx: Ctx) => void) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  /** Ornament inside an outline */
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

// ── The stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Strong colours, or tones when the palette has one colour only */
  colors: string[];
  halfX: number;
  halfY: number;
}

/** Fills the ground and puts the origin into the middle. The pattern calls `ctx.restore()` at its end. */
function openStage(ctx: Ctx, options: PatternOptions, granularity: number, share: number, smallest: number, rim: number): Stage {
  const { bg, fgColors } = setupPatternRender(ctx, options);
  const look = lookOf(bg, fgColors);
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), look, colors: look.brights, halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

/** Light around a lamp, in clear steps */
function halo(pen: Pen, color: string, x: number, y: number, r: number, strength = 0.2, steps = 3) {
  for (let k = 0; k < steps; k++) pen.disc(withAlpha(color, strength), x, y, r * (1 - k / (steps + 0.6)));
}

// ── One outline between two animals ─────────

/** Height of a tile whose width is one */
const TALL = 1.2;
/**
 * The right side of an owl, from the tip of its ear down to its tail. The mouse on
 * the right has the same line as its left side, and by mirroring all sides are this one.
 */
const SIDE: readonly Dot[] = [[0.6, -0.02], [0.485, 0.1], [0.43, 0.24], [0.47, 0.4], [0.575, 0.58], [0.6, 0.76], [0.52, 0.98], [0.4, TALL - 0.02]];
/** The crown of an owl is the seat of the mouse above it. */
const CROWN: readonly Dot[] = [[-0.6, -0.02], [-0.42, 0.075], [-0.2, 0.09], [0, 0.095], [0.2, 0.09], [0.42, 0.075], [0.6, -0.02]];
/** The tail of an owl fits between the ears of the mouse below it. */
const TAIL: readonly Dot[] = [[0.4, TALL - 0.02], [0.33, TALL - 0.105], [0.22, TALL - 0.07], [0.155, TALL + 0.05], [0, TALL + 0.13], [-0.155, TALL + 0.05], [-0.22, TALL - 0.07], [-0.33, TALL - 0.105], [-0.4, TALL - 0.02]];

const moved = (points: readonly Dot[], x: number, y: number): Dot[] => points.map(([px, py]) => [px + x, py + y]);
const mirrored = (points: readonly Dot[]): Dot[] => points.map(([x, y]) => [-x, y]);
/** Four smooth edges with corners between them */
function traceEdges(c: Ctx, edges: readonly (readonly Dot[])[]) {
  c.moveTo(...edges[0][0]);
  for (const points of edges) for (let i = 0; i < points.length - 1; i++) {
    const at = (k: number) => points[Math.max(0, Math.min(points.length - 1, k))];
    const [a, b, d, e] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    c.bezierCurveTo(b[0] + (d[0] - a[0]) / 6, b[1] + (d[1] - a[1]) / 6, d[0] - (e[0] - b[0]) / 6, d[1] - (e[1] - b[1]) / 6, d[0], d[1]);
  }
  c.closePath();
}
const back = (points: readonly Dot[]) => [...points].reverse();
const owlShape = (c: Ctx) => traceEdges(c, [CROWN, SIDE, TAIL, back(mirrored(SIDE))]);
const mouseShape = (c: Ctx) => traceEdges(c, [back(moved(TAIL, 0, -TALL)), back(mirrored(moved(SIDE, -1, 0))).reverse(), back(moved(CROWN, 0, TALL)), back(moved(SIDE, -1, 0))]);

interface Tint {
  base: string;
  /** The second colour, for the pattern */
  mark: string;
  belly: string;
  accent: string;
  line: string;
}

/** Fills the plane below `top` with one of eight ornaments */
function ornament(pen: Pen, kind: number, color: string, other: string, top: number) {
  const rows = (step: number, draw: (x: number, y: number, i: number, j: number) => void) => {
    for (let j = 0; top + j * step < TALL + 0.2; j++) for (let i = -5; i <= 5; i++) draw((i + (j % 2) * 0.5) * step, top + j * step, i, j);
  };
  if (kind === 0) rows(0.17, (x, y) => {
    pen.arc(color, 0.028, x, y, 0.085, 0, Math.PI);
    pen.disc(other, x, y + 0.02, 0.022);
  });
  else if (kind === 1) for (let j = 0; j < 9; j++) pen.flat(j % 2 ? color : other, -0.7, top + j * 0.105, 1.4, 0.055);
  else if (kind === 2) rows(0.15, (x, y, i) => pen.disc(i % 2 ? color : other, x, y, 0.042));
  else if (kind === 3) rows(0.18, (x, y) => pen.facet(color, [x, y - 0.085], [x + 0.06, y], [x, y + 0.085], [x - 0.06, y]));
  else if (kind === 4) for (let j = 0; j < 7; j++) pen.line(j % 2 ? other : color, 0.036, ...Array.from({ length: 15 }, (_, i): Dot => [-0.7 + i * 0.1, top + j * 0.13 + (i % 2) * 0.07]));
  else if (kind === 5) rows(0.21, (x, y, i, j) => {
    for (let k = 0; k < 5; k++) pen.disc((i + j) % 2 ? color : other, ...polar(0.043, k * 1.257 + 0.3, x, y), 0.028);
    pen.disc((i + j) % 2 ? other : color, x, y, 0.02);
  });
  else if (kind === 6) {
    for (let i = -6; i <= 6; i++) pen.flat(color, i * 0.13 - 0.022, top - 0.05, 0.044, 1.2);
    for (let j = 0; j < 7; j++) pen.flat(withAlpha(other, 0.75), -0.7, top + 0.03 + j * 0.13, 1.4, 0.04);
  } else rows(0.2, (x, y, i, j) => pen.form((i + j) % 2 ? color : other, (c) => {
    for (let k = 0; k < 10; k++) c.lineTo(...polar(k % 2 ? 0.032 : 0.072, (k * Math.PI) / 5 - Math.PI / 2, x, y));
    c.closePath();
  }, 0));
}

function eyes(pen: Pen, white: string, iris: string, line: string, y: number, gap: number, r: number, open: boolean, gaze: Dot) {
  for (const side of [-1, 1]) {
    const x = side * gap;
    if (!open) {
      pen.arc(line, 0.028, x, y - r * 0.2, r * 0.72, 0.25, Math.PI - 0.25);
      for (const k of [-0.5, 0, 0.5]) pen.line(line, 0.018, polar(r * 0.8, Math.PI / 2 + k, x, y - r * 0.2), polar(r * 1.12, Math.PI / 2 + k, x, y - r * 0.2));
      continue;
    }
    pen.ball(iris, x, y, r, r, 0, 0.018);
    pen.disc(line, x + gaze[0] * r * 0.3, y + gaze[1] * r * 0.3, r * 0.58);
    pen.disc(white, x + gaze[0] * r * 0.3 + r * 0.2, y + gaze[1] * r * 0.3 - r * 0.24, r * 0.2);
  }
}

function owl(pen: Pen, look: Look, tint: Tint, own: readonly number[], play: number, asleep: boolean) {
  const { base, mark, belly, accent, line } = tint;
  pen.form(base, owlShape, 0);
  pen.clip(owlShape, () => {
    const kind = Math.floor(own[0] * 8);
    if (own[1] < play) ornament(pen, kind, mark, lerpColor(base, mark, 0.45), 0.66);
    // The wings close over a pale breast
    const breast = (c: Ctx) => {
      c.moveTo(0, 0.5);
      c.bezierCurveTo(0.42, 0.56, 0.36, 1.04, 0, 1.16);
      c.bezierCurveTo(-0.36, 1.04, -0.42, 0.56, 0, 0.5);
    };
    pen.form(belly, breast, 0.016, line);
    pen.clip(breast, () => {
      const feather = lerpColor(belly, mark, 0.7);
      for (let j = 0; j < 6; j++) for (let i = -3; i <= 3; i++) {
        const [x, y] = [(i + (j % 2) * 0.5) * 0.125, 0.7 + j * 0.085];
        if (own[2] < 0.5) pen.arc(feather, 0.022, x, y, 0.05, 0.1, Math.PI - 0.1);
        else pen.poly(feather, [[x - 0.03, y - 0.02], [x + 0.03, y - 0.02], [x, y + 0.045]], 0);
      }
    });
    for (const side of [-1, 1]) for (const [k, y] of [0.8, 0.92].entries()) pen.curve(line, 0.016, [[side * 0.56, y - 0.02], [side * (0.42 - k * 0.03), y + 0.1], [side * (0.32 - k * 0.04), y + 0.08]]);
    // Tail feathers between the ears of the mouse
    for (const x of [-0.07, 0.07]) pen.line(line, 0.016, [x, TALL - 0.02], [x * 0.7, TALL + 0.12]);
    // The face
    const disc = lerpColor(belly, base, 0.24);
    for (const side of [-1, 1]) pen.disc(disc, side * 0.185, 0.35, 0.225, 0.22);
    pen.form(mark, (c) => {
      c.moveTo(-0.62, -0.04);
      c.quadraticCurveTo(-0.34, 0.13, 0, 0.43);
      c.quadraticCurveTo(0.34, 0.13, 0.62, -0.04);
      c.quadraticCurveTo(0.3, 0.06, 0, 0.21);
      c.quadraticCurveTo(-0.3, 0.06, -0.62, -0.04);
    }, 0.016, line);
  });
  for (const side of [-1, 1]) for (const k of [-1, 0, 1]) pen.ball(accent, side * 0.12 + k * 0.045, TALL - 0.055 - Math.abs(k) * 0.012, 0.027, 0.04, 0, 0.014);
  const gaze: Dot = [own[3] - 0.5, 0.2 + own[4] * 0.6];
  eyes(pen, look.pale, accent, line, 0.35, 0.185, 0.125, !asleep, gaze);
  pen.poly(accent, [[-0.055, 0.4], [0.055, 0.4], [0, 0.53]], 0.018);
  if (own[5] < 0.34) {
    const rim = distinct(belly, [mark, base, line], 90);
    for (const side of [-1, 1]) pen.stroke(rim, 0.034, (c) => own[6] < 0.5 ? c.arc(side * 0.185, 0.35, 0.155, 0, TAU) : c.roundRect(side * 0.185 - 0.15, 0.21, 0.3, 0.27, 0.06));
    pen.line(rim, 0.034, [-0.035, 0.33], [0.035, 0.33]);
  }
  pen.stroke(line, 0.034, owlShape);
}

function mouse(pen: Pen, look: Look, tint: Tint, own: readonly number[], play: number, asleep: boolean, lamp: string | null) {
  const { base, mark, belly, accent, line } = tint;
  pen.form(base, mouseShape, 0);
  pen.clip(mouseShape, () => {
    for (const side of [-1, 1]) {
      pen.ball(accent, side * 0.36, 0.09, 0.145, 0.15, side * 0.3, 0.016);
      pen.disc(lerpColor(accent, base, 0.4), side * 0.345, 0.11, 0.08, 0.09, side * 0.3);
    }
    // A pullover, and the seat below it
    const knit = (c: Ctx) => {
      c.moveTo(-0.7, 0.66);
      c.quadraticCurveTo(0, 0.84, 0.7, 0.66);
      c.lineTo(0.7, 1.12);
      c.quadraticCurveTo(0, 1.2, -0.7, 1.12);
      c.closePath();
    };
    const wool = lerpColor(mark, base, 0.12);
    pen.form(wool, knit, 0.016, line);
    if (own[1] < play) pen.clip(knit, () => ornament(pen, Math.floor(own[0] * 8), belly, accent, 0.76));
    pen.curve(lerpColor(wool, line, 0.35), 0.03, [[-0.42, 0.72], [0, 0.79], [0.42, 0.72]]);
    // Light muzzle
    pen.blob(belly, [[0, 0.42], [0.19, 0.47], [0.22, 0.6], [0.1, 0.69], [-0.1, 0.69], [-0.22, 0.6], [-0.19, 0.47]], 0);
    for (const side of [-1, 1]) {
      pen.disc(accent, side * 0.29, 0.53, 0.065, 0.045);
      for (const k of [-0.03, 0.05]) pen.line(line, 0.013, [side * 0.18, 0.56 + k * 0.5], [side * 0.37, 0.55 + k * 1.7]);
    }
    // The tail comes round to the front
    pen.curve(line, 0.082, [[0.62, 1.1], [0.36, 1.19], [0.12, 1.16], [0.1, 1.07]]);
    pen.curve(accent, 0.05, [[0.62, 1.1], [0.36, 1.19], [0.12, 1.16], [0.1, 1.07]]);
    for (const side of [-1, 1]) pen.ball(base, side * 0.3 - 0.02, TALL + 0.015, 0.12, 0.05, 0, 0.018);
  });
  const gaze: Dot = [own[3] - 0.5, -0.5 + own[4] * 0.4];
  eyes(pen, look.pale, line, line, 0.38, 0.155, 0.066, !asleep, gaze);
  pen.ball(near(look, 0, look.single ? 0.4 : 0.52), 0, 0.515, 0.05, 0.038, 0, 0.014);
  for (const side of [-1, 1]) pen.arc(line, 0.018, side * 0.04, 0.565, 0.04, 0.15, Math.PI - 0.15);
  const paw = (x: number, y: number) => pen.ball(base, x, y, 0.055, 0.05, 0, 0.018);
  if (lamp) {
    const [x, y] = [-0.02, 0.95];
    halo(pen, lamp, x, y, 0.32, 0.22);
    pen.arc(line, 0.022, x, y - 0.13, 0.06, Math.PI, TAU);
    pen.poly(mark, [[x - 0.1, y - 0.09], [x, y - 0.16], [x + 0.1, y - 0.09]], 0.018);
    pen.box(lamp, x - 0.075, y - 0.09, 0.15, 0.16, 0.015, 0.018);
    pen.disc(look.pale, x, y, 0.034, 0.05);
    pen.box(mark, x - 0.095, y + 0.07, 0.19, 0.04, 0.012, 0.018);
    paw(x - 0.11, y - 0.12);
    paw(x + 0.11, y - 0.12);
  } else {
    const thing = Math.floor(own[7] * 4);
    const [x, y] = [0, 0.93];
    if (thing === 0) {
      const cheese = look.single ? belly : near(look, 48, 0.76);
      pen.poly(cheese, [[x - 0.15, y + 0.06], [x + 0.14, y - 0.09], [x + 0.16, y + 0.06]], 0.02);
      for (const [dx, dy, r] of [[0.03, 0.02, 0.022], [0.1, -0.02, 0.018], [-0.06, 0.035, 0.014]]) pen.disc(lerpColor(cheese, line, 0.4), x + dx, y + dy, r);
    } else if (thing === 1) {
      pen.poly(belly, [[x, y - 0.06], [x + 0.17, y - 0.1], [x + 0.17, y + 0.06], [x, y + 0.1], [x - 0.17, y + 0.06], [x - 0.17, y - 0.1]], 0.02);
      pen.line(line, 0.016, [x, y - 0.06], [x, y + 0.1]);
      for (const k of [-0.04, 0.01]) for (const side of [-1, 1]) pen.line(lerpColor(belly, line, 0.5), 0.014, [x + side * 0.05, y + k], [x + side * 0.13, y + k - 0.018]);
    } else if (thing === 2) {
      for (let k = 0; k < 6; k++) pen.disc(accent, ...polar(0.055, k * 1.047, x, y - 0.06), 0.034);
      pen.disc(belly, x, y - 0.06, 0.032);
      pen.line(line, 0.02, [x, y], [x, y + 0.12]);
    }
    paw(x - 0.13, y + 0.02);
    paw(x + 0.13, y + 0.02);
  }
  pen.stroke(line, 0.034, mouseShape);
}

// scheme-mode: semantic
export const owlAndMouseTiles: PatternGenerator = {
  name: 'owl-and-mouse-tiles',
  displayName: 'Owl and Mouse Tiles',
  description:
    'Horned owls and round mice fit into each other without a gap: the tail of the owl sits between the ears of a mouse, and the wing is its waist. Some owls wear glasses, some mice carry a lamp, and in one row all eyes are closed.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const patternPlay = getParam(options, paramDefs, 'patternPlay');
    const night = getParam(options, paramDefs, 'night');
    const { pen, look, colors, halfX, halfY } = openStage(ctx, options, getParam(options, paramDefs, 'granularity'), 0.33 * tileSize, 64, 0.02);
    const { ink, pale, single } = look;
    const [slideX, slideY, firstHue, sleepers, step] = rolls(forkRand(rand), 5);
    const tileAt = forkPlaces(rand);

    const line = lerpColor(ink, single ? ink : colors[0], 0.06);
    const [offX, offY] = [(slideX - 0.5) * 2, (slideY - 0.5) * TALL * 2];
    const stride = pick([2, 3, 5], step);
    const blue = single ? ink : near(look, 228, 0.24);
    const glow = single ? pale : lerpColor(near(look, 48, 0.84), pale, 0.3);
    const gold = single ? lerpColor(ink, pale, 0.86) : near(look, 42, 0.72);

    for (let row = Math.floor((-halfY - offY) / TALL) - 1; offY + row * TALL - 0.2 < halfY; row++) {
      const quiet = wrap(row + Math.floor(sleepers * 4), 4) === 0;
      for (let col = Math.floor((-halfX - offX - 0.65)); offX + col - 0.65 < halfX; col++) {
        const own = rolls(tileAt(row, col), 9);
        const isOwl = wrap(row + col, 2) === 0;
        const hue = wrap(Math.floor((col + row) / 2) * stride + Math.floor((col - row) / 2) + Math.floor(firstHue * 11), 5040);
        const color = (k: number) => colors[wrap(hue + k, colors.length)];
        const asleep = quiet || own[8] < night * 0.3;
        pen.at(offX + col, offY + row * TALL, 1, (tile) => {
          if (isOwl) {
            const base = lerpColor(toned(look, color(0), (single ? 0.34 : 0.46) - night * 0.08), blue, night * 0.42);
            owl(tile, look, {
              base,
              mark: distinct(base, [toned(look, color(1), 0.6), toned(look, color(2), 0.7), gold, pale], 85),
              belly: lerpColor(toned(look, color(0), 0.8), pale, 0.45),
              accent: gold,
              line,
            }, own, patternPlay, asleep);
          } else {
            const base = lerpColor(toned(look, color(3), single ? 0.8 : 0.74), pale, 0.22 + own[2] * 0.2);
            mouse(tile, look, {
              base,
              mark: distinct(base, [toned(look, color(1), 0.5), toned(look, color(2), 0.42), ink], 110),
              belly: lerpColor(pale, base, 0.12),
              accent: single ? lerpColor(ink, pale, 0.58) : lerpColor(near(look, 2, 0.62), base, 0.2),
              line,
            }, own, patternPlay, asleep, own[6] < 0.12 + night * 0.62 ? glow : null);
          }
        });
      }
    }
    ctx.restore();
  },
};
