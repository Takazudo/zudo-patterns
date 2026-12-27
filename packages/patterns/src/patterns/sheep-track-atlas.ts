import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hillSize', label: 'Hill Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'contourBands', label: 'Contour Bands', min: 3, max: 8, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'flocks', label: 'Flocks', min: 0.35, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Paint = string | CanvasGradient;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];

/** Counts through the repeats of a row that can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.floor((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.ceil((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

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
    skins: warm ? ['#f2c6a4', '#8f5c40', '#d9a07a', '#6f4532', '#c98c61', '#f0b994', '#a86f4c'] : tones([0.98, 0.7, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#a85f30', '#d9a24e', '#26211f'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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

/** Points along a smooth line, with a width at each of them. */
function sampleLimb(points: readonly Dot[], widths: readonly number[], steps: number): [number, number, number][] {
  const at = <T,>(list: readonly T[], i: number) => list[Math.max(0, Math.min(list.length - 1, i))];
  const result: [number, number, number][] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [at(points, i - 1), at(points, i), at(points, i + 1), at(points, i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      result.push([spline(0), spline(1), mix(at(widths, i), at(widths, i + 1), t)]);
    }
  }
  const last = points.length - 1;
  result.push([points[last][0], points[last][1], at(widths, last)]);
  return result;
}

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.012,
  ) {}
  /** The same drawing plane moved, turned and scaled. Small things get a slightly thinner rim. */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim / size ** 0.75) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim * 2, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.74) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string, more: number) => {
      ctx.fillStyle = fill;
      ctx.beginPath();
      spots.forEach(([x, y, w], i) => ctx.lineTo(x + Math.sin(heading[i]) * (w + more), y - Math.cos(heading[i]) * (w + more)));
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1 + more, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * (w + more), y + Math.cos(heading[i]) * (w + more));
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0 + more, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
      ctx.fill();
    };
    if (rim > 0) paint(deep(look, color, 0.74), Math.max(rim, 0.6 / pixel));
    paint(color, 0);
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

interface Map {
  look: Look;
  line: string;
  white: string;
  wool: string;
  /** Heights from the valley to the top */
  heights: readonly string[];
  stone: string;
  water: string;
  wood: string;
  red: string;
  gold: string;
  leaf: string;
  paper: string;
}

// ── Sheep and dogs: about one unit long, feet at y = 0, looking to the right ─────────

type Mind = 'walk' | 'graze' | 'sleep' | 'stare' | 'tongue';
function drawSheep(pen: Pen, { look, wool, line, red, gold }: Map, mind: Mind, black: boolean, step: number) {
  const coat = black ? lerpColor(line, look.pale, 0.24) : wool;
  const face = black ? lerpColor(wool, line, 0.12) : lerpColor(line, look.pale, 0.1);
  const mark = distinct(face, [look.ink, look.pale], 90);
  const rest = mind === 'sleep' ? 0.2 : 0;
  if (!rest) for (const [x, dx] of [[-0.26, step], [-0.12, -step], [0.14, step], [0.27, -step]]) pen.line(face, 0.075, [x, -0.3], [x + dx * 0.1, 0]);
  const puffs: Dot[] = [[-0.36, -0.44], [-0.22, -0.62], [0, -0.68], [0.22, -0.62], [0.35, -0.46], [0.26, -0.28], [0.02, -0.24], [-0.24, -0.27]];
  const rim = deep(look, coat, 0.74);
  pen.stroke(rim, pen.rim * 2, (c) => puffs.forEach(([x, y]) => {
    c.moveTo(x + 0.16, y + rest);
    c.arc(x, y + rest, 0.16, 0, TAU);
  }));
  for (const [x, y] of puffs) pen.disc(coat, x, y + rest, 0.165);
  pen.disc(coat, 0, -0.45 + rest, 0.3, 0.24);
  for (const [x, y] of [[-0.18, -0.46], [0.04, -0.54], [0, -0.36]]) pen.arc(lerpColor(coat, line, 0.3), 0.03, x, y + rest, 0.07, 0.3, 2.4);
  const [hx, hy, turn] = mind === 'graze' ? [0.5, -0.12, 0.7] : [0.46, -0.6 + rest, 0];
  pen.at(hx, hy, 1, (h) => {
    for (const s of [-1, 1]) h.ball(face, -0.02 + s * 0.17, -0.06, 0.1, 0.045, s * 0.5);
    h.blob(face, [[-0.13, -0.12], [0.12, -0.12], [0.13, 0.08], [0.06, 0.2], [-0.06, 0.2], [-0.13, 0.08]]);
    for (const x of [-0.09, 0, 0.09]) h.disc(coat, x, -0.14 - (x ? 0 : 0.03), 0.075);
    for (const s of [-1, 1]) {
      if (mind === 'sleep' || mind === 'graze') h.arc(mark, 0.026, s * 0.055, 0, 0.034, 0.1, Math.PI - 0.1);
      else h.disc(mark, s * 0.055, 0, 0.021, 0.03);
    }
    if (mind === 'tongue') h.ball(red, 0.01, 0.17, 0.04, 0.065, 0, 0.008);
    else h.arc(mark, 0.022, 0, 0.09, 0.04, 0.2, Math.PI - 0.2);
    if (mind === 'stare') {
      h.line(red, 0.05, [-0.1, 0.2], [0.1, 0.2]);
      h.ball(gold, 0, 0.26, 0.055, 0.055, 0, 0.01);
    }
  }, turn);
}

/** Lies in wait, flat on the ground */
function lyingDog(pen: Pen, { look, line, white, red }: Map) {
  const coat = lerpColor(line, look.pale, 0.06);
  pen.limb(coat, [[-0.42, -0.1], [-0.6, -0.14], [-0.74, -0.3]], [0.05, 0.055, 0.02]);
  pen.blob(coat, [[-0.5, -0.02], [-0.46, -0.26], [-0.1, -0.24], [0.24, -0.34], [0.34, -0.1], [0.3, 0]]);
  pen.limb(white, [[0.16, -0.06], [0.52, -0.03]], [0.05, 0.045]);
  pen.disc(white, 0.26, -0.18, 0.09, 0.13);
  pen.at(0.36, -0.36, 1, (h) => {
    for (const s of [-1, 1]) h.poly(coat, [[s * 0.06, -0.12], [s * 0.2, -0.28], [s * 0.19, -0.02]]);
    h.ball(coat, 0, 0, 0.19, 0.16);
    h.blob(white, [[-0.03, -0.15], [0.03, -0.15], [0.07, 0.04], [0.09, 0.13], [0, 0.18], [-0.09, 0.13], [-0.07, 0.04]], 0);
    for (const s of [-1, 1]) h.disc(white, s * 0.09, -0.03, 0.032, 0.036);
    for (const s of [-1, 1]) h.disc(line, s * 0.09 + 0.008, -0.03, 0.018, 0.026);
    h.disc(line, 0, 0.07, 0.036, 0.028);
    h.ball(red, 0, 0.17, 0.035, 0.05, 0, 0.008);
  });
}

/** A round sign, as on the edge of a map */
function badge(pen: Pen, { paper, line }: Map, draw: (pen: Pen) => void) {
  pen.ball(paper, 0, 0, 1, 1, 0, 0.05);
  pen.stroke(line, 0.06, (c) => c.arc(0, 0, 0.84, 0, TAU));
  draw(pen);
}

function hut(pen: Pen, { look, stone, red, line, gold }: Map, roof: string) {
  pen.poly(lerpColor(stone, look.ink, 0.22), [[0.1, -0.3], [0.44, -0.4], [0.44, -0.12], [0.1, 0.02]]);
  pen.poly(stone, [[-0.34, -0.36], [-0.12, -0.6], [0.1, -0.3], [0.1, 0.02], [-0.34, -0.06]]);
  pen.poly(roof, [[-0.12, -0.64], [0.24, -0.72], [0.52, -0.38], [0.14, -0.27]]);
  pen.line(roof, 0.05, [-0.12, -0.62], [-0.4, -0.33]);
  pen.poly(red, [[-0.2, -0.04], [-0.2, -0.24], [-0.06, -0.21], [-0.06, -0.01]]);
  pen.box(gold, 0.2, -0.24, 0.12, 0.1, 0.01);
  pen.box(line, 0.2, -0.86, 0.09, 0.18, 0.01);
}

/** The tuft where all roads end */
function tuft(pen: Pen, { leaf, gold, white, look, red }: Map) {
  pen.disc(withAlpha(gold, 0.35), 0, -0.02, 0.5, 0.2);
  for (const [x, h, turn] of [[-0.3, 0.42, -0.5], [0.3, 0.44, 0.5], [-0.17, 0.62, -0.24], [0.17, 0.6, 0.26], [0, 0.76, 0]]) pen.form(x ? lerpColor(leaf, look.pale, Math.abs(x) * 0.7) : leaf, (c) => {
    c.moveTo(x * 0.4 - 0.08, 0);
    c.quadraticCurveTo(x * 0.6 - 0.07, -h * 0.6, x + turn * 0.3, -h);
    c.quadraticCurveTo(x * 0.6 + 0.12, -h * 0.5, x * 0.4 + 0.09, 0);
    c.closePath();
  });
  for (const [x, y, color] of [[-0.24, -0.1, white], [0.26, -0.08, red], [0.05, -0.05, gold]] as const) {
    pen.ball(color, x, y, 0.07);
    pen.disc(gold === color ? white : gold, x, y, 0.028);
  }
}

const WIDE = 2.3;
const HIGH = 1.72;

// scheme-mode: semantic — heights run from the greenest tone to the most violet one, bg tints the paper
export const sheepTrackAtlas: PatternGenerator = {
  name: 'sheep-track-atlas',
  displayName: 'Sheep Track Atlas',
  description:
    'The map of the hills was drawn by the sheep, and all roads lead to the same tuft: a wall is marked as rude, the shepherd is only a symbol, a dog lies in wait, and one path goes round nothing at all for tradition.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hillSize = getParam(options, paramDefs, 'hillSize');
    const contourBands = getParam(options, paramDefs, 'contourBands');
    const flocks = getParam(options, paramDefs, 'flocks');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.31, 66);
    const [slideX, slideY, first, hop, tops] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const sheepAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0062);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];

    const [low, mid, high] = single
      ? [by(night ? 0.2 : 0.78), by(night ? 0.42 : 0.56), by(night ? 0.66 : 0.32)]
      : [near(look, 130, night ? 0.3 : 0.62), lerpColor(near(look, 70, night ? 0.42 : 0.68), near(look, 130, night ? 0.4 : 0.6), 0.45), near(look, tops < 0.65 ? 300 : 20, night ? 0.48 : 0.5)];
    const heights = Array.from({ length: contourBands + 1 }, (_, i) => {
      const t = i / contourBands;
      return t < 0.5 ? lerpColor(low, mid, t * 2) : lerpColor(mid, high, (t - 0.5) * 2);
    });
    const line = lerpColor(ink, near(look, 250, 0.16), single ? 0 : 0.3);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.6);
    const map: Map = {
      look, line, white, heights,
      wool: lerpColor(white, near(look, 44, 0.85), single ? 0 : 0.12),
      stone: single ? by(0.86) : lerpColor(near(look, 30, 0.72), pale, 0.45),
      water: single ? by(night ? 0.06 : 0.94) : near(look, 210, night ? 0.46 : 0.52),
      wood: single ? by(0.4) : near(look, 26, 0.42),
      red: single ? by(0.4) : near(look, 5, 0.5),
      gold: single ? by(0.8) : near(look, 45, 0.76),
      leaf: single ? by(night ? 0.8 : 0.14) : near(look, 130, night ? 0.6 : 0.3),
      paper: lerpColor(pale, bg, night ? 0 : 0.5),
    };
    const dark = lerpColor(low, ink, 0.24);

    pen.flat(low, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // The sheet has been folded
    for (const col of repeats(offX, WIDE, halfX, 1)) pen.line(withAlpha(pale, 0.3), 0.012, [offX + (col + 0.25) * WIDE, -halfY - 0.1], [offX + (col + 0.25) * WIDE, halfY + 0.1]);
    for (const row of repeats(offY, HIGH, halfY, 1)) pen.line(withAlpha(pale, 0.3), 0.012, [-halfX - 0.1, offY + (row + 0.5) * HIGH], [halfX + 0.1, offY + (row + 0.5) * HIGH]);

    const rows = repeats(offY, HIGH, halfY, HIGH);
    const cols = repeats(offX, WIDE, halfX, WIDE);
    const shown = (x: number, y: number, r: number) => Math.abs(x) < halfX + r && Math.abs(y) < halfY + r;
    const hillAt = (row: number, col: number): Dot => {
      const [dx, dy] = rolls(placeAt(row, col), 2);
      return [offX + (col + wrapIndex(row, 2) * 0.5 + (dx - 0.5) * 0.08) * WIDE, offY + (row + (dy - 0.5) * 0.1) * HIGH];
    };
    /** Tufts grow in the valleys, half way between two hills of a row */
    const tuftAt = (row: number, col: number): Dot => {
      const [a, b] = [hillAt(row, col), hillAt(row, col + 1)];
      return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + 0.12];
    };
    const storyOf = (row: number, col: number) => wrapIndex(col + row * (hop < 0.5 ? 2 : 3) + Math.floor(first * 6), 6);

    // Hills, one paper on the other
    for (const row of rows) for (const col of cols) {
      const [x, y] = hillAt(row, col);
      if (!shown(x, y, 1.2)) continue;
      const own = rolls(placeAt(row, col, 1), 6);
      const size = hillSize * (0.9 + own[0] * 0.16);
      for (let k = 1; k <= contourBands; k++) {
        const t = 1 - (k - 1) / contourBands;
        const ringDots = (dx: number, dy: number) => Array.from({ length: 14 }, (_, i): Dot => {
          const a = (i / 14) * TAU;
          const r = (t ** 0.9) * (1 + Math.sin(a * 2 + own[1] * TAU) * 0.1 + Math.sin(a * 3 + own[2] * TAU + k * 0.25) * 0.09 * t) * size;
          return [x + Math.cos(a) * r * 0.84 + (own[3] - 0.5) * (1 - t) * 0.5 + dx, y + Math.sin(a) * r * 0.62 - (1 - t) * 0.12 + dy];
        });
        pen.blob(withAlpha(ink, 0.2), ringDots(0.018, 0.03), 0);
        pen.blob(heights[k], ringDots(0, 0), 0.004);
      }
    }

    // Ponds, walls and huts
    const ponds: Dot[] = [];
    const above: { y: number; draw: () => void }[] = [];
    for (const row of rows) for (const col of cols) {
      const [x, y] = hillAt(row, col);
      if (!shown(x, y, 1.4)) continue;
      const own = rolls(placeAt(row, col, 2), 6);
      const story = storyOf(row, col);
      if (story === 1 || story === 4) {
        const [px, py] = [x + 0.72 * WIDE * 0.5 * (own[0] < 0.5 ? -1 : 1), y + HIGH * 0.36];
        ponds.push([px, py], [px + 0.2, py]);
        const pond: Dot[] = [[-0.3, 0], [-0.14, -0.13], [0.12, -0.1], [0.32, -0.02], [0.2, 0.13], [-0.12, 0.12]].map(([a, b]) => [px + a, py + b]);
        pen.blob(lerpColor(low, pale, 0.4), pond.map(([a, b]): Dot => [px + (a - px) * 1.2, py + (b - py) * 1.3]), 0);
        pen.blob(map.water, pond);
        for (const d of [-0.05, 0.05]) pen.curve(white, 0.014, [[px - 0.12 + d, py + d * 0.7], [px - 0.03 + d, py - 0.02 + d * 0.7], [px + 0.07 + d, py + d * 0.7]]);
      }
      if (story === 2) above.push({ y: y + 0.2, draw: () => {
        // A wall over the hill. It is marked as rude
        const at = (t: number): Dot => [x - 0.78 + t * 1.56, y + 0.24 + Math.sin(t * 3 + 0.4) * -0.2];
        for (let i = 0; i < 17; i++) {
          const [a, b] = at(i / 16);
          pen.box(i % 3 ? map.stone : lerpColor(map.stone, ink, 0.2), a - 0.05, b - 0.08 - (i % 2) * 0.012, 0.1, 0.1, 0.022);
          pen.box(i % 2 ? map.stone : lerpColor(map.stone, ink, 0.2), a - 0.02, b - 0.14 - (i % 2) * 0.012, 0.09, 0.07, 0.02);
        }
        const [a, b] = at(0.5);
        pen.line(map.wood, 0.03, [a, b], [a, b - 0.44]);
        pen.at(a, b - 0.52, 0.18, (p) => badge(p, map, (q) => {
          for (const s of [-1, 1]) q.disc(line, s * 0.3, -0.2, 0.11, 0.15);
          q.line(line, 0.11, [-0.36, 0.22], [0.36, 0.22]);
          q.form(map.red, (c) => {
            c.moveTo(-0.06, 0.24);
            c.lineTo(-0.06, 0.52);
            c.arc(0.12, 0.52, 0.18, Math.PI, 0, true);
            c.lineTo(0.3, 0.24);
          }, 0.03);
        }));
        for (const s of [-1, 1]) pen.at(a + s * 0.32, b + 0.12 - (s > 0 ? 0 : 0.03), 0.34, (p) => drawSheep(p, map, 'tongue', s > 0, 0), 0, s > 0, 0.018);
      } });
      if (story === 5 || story === 3) above.push({ y: y + 0.1, draw: () => pen.at(x + 0.04, y + 0.06, 0.62, (p) => hut(p, map, own[1] < 0.5 ? map.red : map.wood), 0, own[2] < 0.5, 0.012) });
    }

    // Tracks from tuft to tuft, round the feet of the hills
    const track = (points: readonly Dot[]) => {
      ctx.setLineDash([]);
      pen.curve(withAlpha(dark, 0.5), 0.062, points);
      ctx.setLineDash([0.075, 0.06]);
      pen.curve(white, 0.034, points);
      ctx.setLineDash([]);
    };
    const walkers: { y: number; draw: () => void }[] = [];
    /** Everybody keeps some distance, also from ponds */
    const taken: Dot[] = [...ponds];
    const free = (x: number, y: number) => {
      if (taken.some(([a, b]) => Math.hypot(a - x, (b - y) * 1.2) < 0.44)) return false;
      taken.push([x, y]);
      return true;
    };
    const herd = (points: readonly Dot[], own: readonly number[]) => {
      for (const [i, t] of [0.34, 0.52, 0.7].entries()) {
        if (own[i] >= flocks * [0.94, 0.7, 0.5][i]) continue;
        const s = t * (points.length - 1);
        const at = Math.floor(s);
        const [a, b] = [points[at], points[at + 1]];
        const [x, y] = between(a, b, s - at);
        if (!shown(x, y, 2) || !free(x, y) || !shown(x, y, 0.4)) continue;
        const mind = pick<Mind>(['walk', 'walk', 'graze', 'walk', 'sleep', 'stare'], own[i + 3]);
        walkers.push({ y, draw: () => pen.at(x, y + 0.05, 0.34, (p) => drawSheep(p, map, mind, own[i + 6] < 0.16, 0.8), 0, b[0] < a[0] !== own[i + 6] > 0.9, 0.018) });
      }
    };
    for (const row of rows) for (const col of cols) {
      const from = tuftAt(row, col);
      const step = wrapIndex(row, 2);
      const own = rolls(sheepAt(row, col), 30);
      const [lift, bow] = [own[27] - 0.5, own[28] - 0.5];
      // Along the row the path runs below or above the hill
      const next = tuftAt(row, col + 1);
      const hill = hillAt(row, col + 1);
      const side = own[29] < 0.5 ? 1 : -1;
      const along: Dot[] = [from, [mix(from[0], hill[0], 0.45), hill[1] + side * 0.56 * hillSize], [hill[0], hill[1] + side * (0.72 * hillSize + 0.02)], [mix(next[0], hill[0], 0.45), hill[1] + side * 0.56 * hillSize], next];
      const down = tuftAt(row + 1, col + step);
      const across: Dot[] = [from, [mix(from[0], down[0], 0.2) + lift * 0.3, mix(from[1], down[1], 0.34)], [mix(from[0], down[0], 0.8) + bow * 0.3, mix(from[1], down[1], 0.66)], down];
      const back = tuftAt(row + 1, col + step - 1);
      const over: Dot[] = [from, [mix(from[0], back[0], 0.24) + bow * 0.2, mix(from[1], back[1], 0.3)], [mix(from[0], back[0], 0.76) - lift * 0.2, mix(from[1], back[1], 0.7)], back];
      for (const [k, points] of [along, across, over].entries()) {
        track(points);
        herd(points, own.slice(k * 9, k * 9 + 9));
      }
    }
    for (const row of rows) for (const col of cols) {
      const [x, y] = hillAt(row, col);
      if (!shown(x, y, 1)) continue;
      const story = storyOf(row, col);
      if (story !== 0) continue;
      // Round and round, about nothing
      track(Array.from({ length: 13 }, (_, i): Dot => [x + Math.cos((i / 12) * TAU) * 0.44, y - 0.02 + Math.sin((i / 12) * TAU) * 0.27]));
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * TAU + first * 3;
        const [sx, sy] = [x + Math.cos(a) * 0.44, y - 0.02 + Math.sin(a) * 0.27];
        walkers.push({ y: sy, draw: () => pen.at(sx, sy + 0.05, 0.3, (p) => drawSheep(p, map, i === 2 ? 'stare' : 'walk', i === 4, 0.8), 0, Math.sin(a) > 0, 0.018) });
      }
    }
    for (const row of rows) for (const col of cols) {
      const [x, y] = tuftAt(row, col);
      if (shown(x, y, 0.5)) walkers.push({ y: y + 0.02, draw: () => pen.at(x, y + 0.06, 0.4, (p) => tuft(p, map), 0, false, 0.016) });
      const [hx, hy] = hillAt(row, col);
      if (!shown(hx, hy, 1)) continue;
      const story = storyOf(row, col);
      const [turn] = rolls(placeAt(row, col, 4), 1);
      if (story === 1) walkers.push({ y: hy, draw: () => pen.at(hx, hy + 0.1, 0.5, (p) => lyingDog(p, map), 0, turn < 0.5, 0.013) });
      if (story === 4) walkers.push({ y: hy, draw: () => pen.at(hx, hy - 0.05, 0.3, (p) => badge(p, map, (q) => {
        // The shepherd, as the sheep see him
        q.ball(line, -0.06, -0.38, 0.15);
        q.line(line, 0.09, [-0.34, -0.46], [0.22, -0.46]);
        q.poly(line, [[-0.06, -0.24], [0.26, 0.42], [-0.38, 0.42]], 0);
        q.stroke(map.red, 0.09, (c) => {
          c.moveTo(0.4, 0.5);
          c.lineTo(0.4, -0.3);
          c.arc(0.51, -0.3, 0.11, Math.PI, 0.4);
        });
      })) });
      if (story === 3) walkers.push({ y: hy + 0.35, draw: () => pen.at(hx + (turn < 0.5 ? 0.5 : -0.5), hy + 0.36, 0.42, (p) => lyingDog(p, map), 0, turn < 0.5, 0.015) });
    }
    for (const { draw } of [...above, ...walkers].sort((a, b) => a.y - b.y)) draw();
    ctx.restore();
  },
};
