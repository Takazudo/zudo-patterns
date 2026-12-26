import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'birdSize', label: 'Bird Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'plumage', label: 'Plumage (plain to patterned)', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'weather', label: 'Weather (fair to foul)', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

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
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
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
    if (rim > 0) paint(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    paint(color, 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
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

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

// ── Stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Half of the picture, in drawing units */
  halfX: number;
  halfY: number;
  /** Line colour with a little of the palette */
  line: string;
  /** Strong colours at one brightness, for clothes and things */
  paints: string[];
}

/** Moves the origin to the middle of the picture and scales to drawing units. The pattern calls `ctx.restore()`. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): Stage {
  const { width, height } = options;
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
  return {
    pen: new Pen(ctx, look, unit, rim),
    look,
    halfX: width / 2 / unit,
    halfY: height / 2 / unit,
    line: lerpColor(look.ink, colors[0], 0.06),
    paints: colors.map((color) => toned(look, color, look.night ? 0.6 : 0.52)),
  };
}

// ── Cloth ─────────

const CLOTHS = ['stripes', 'bands', 'dots', 'checks', 'zigzag', 'diamonds', 'scales', 'gingham', 'waves', 'flowers', 'stars', 'triangles', 'slant', 'rings', 'plaid', 'leaves', 'bricks', 'hearts'] as const;
type Cloth = (typeof CLOTHS)[number];

/** Fills an area with a woven or printed pattern. Clip first. `s` is the size of one repeat. */
function drawCloth(pen: Pen, kind: Cloth, [base, mark, extra]: readonly [string, string, string], [x0, y0, x1, y1]: Area, size: number) {
  const { ctx, pixel } = pen;
  const s = Math.max(size, 5 / pixel);
  pen.flat(base, x0, y0, x1 - x0, y1 - y0);
  const [i0, i1, j0, j1] = [Math.floor(x0 / s) - 1, Math.ceil(x1 / s) + 1, Math.floor(y0 / s) - 1, Math.ceil(y1 / s) + 1];
  const each = (color: string, draw: (x: number, y: number, i: number, j: number) => void) => {
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) draw(i * s, j * s, i, j);
    ctx.fillStyle = color;
    ctx.fill();
  };
  const dot = (x: number, y: number, r: number) => {
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  };
  const odd = (n: number) => wrap(n, 2) === 1;
  const rows = (color: string, width: number, trace: (y: number) => void) => {
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) trace(j * s);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / pixel);
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    ctx.stroke();
  };
  if (kind === 'stripes') for (let i = i0; i <= i1; i++) {
    pen.flat(mark, i * s, y0, s * 0.5, y1 - y0);
    pen.flat(extra, i * s + s * 0.68, y0, s * 0.12, y1 - y0);
  }
  else if (kind === 'bands') for (let j = j0; j <= j1; j++) pen.flat(odd(j) ? mark : extra, x0, j * s, x1 - x0, s * 0.5);
  else if (kind === 'dots') {
    each(mark, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * 0.27));
  } else if (kind === 'checks') each(mark, (x, y, i, j) => {
    if (odd(i + j)) ctx.rect(x, y, s, s);
  });
  else if (kind === 'zigzag') for (const [color, shift] of [[mark, 0], [extra, 0.5]] as const) rows(color, s * 0.26, (y) => {
    for (let i = 0; i <= (i1 - i0) * 2; i++) ctx[i ? 'lineTo' : 'moveTo']((i0 + i / 2) * s, y + shift * s + (odd(i) ? -s * 0.22 : s * 0.22));
  });
  else if (kind === 'diamonds') {
    for (const [color, r] of [[mark, 0.5], [extra, 0.2]] as const) each(color, (x, y) => {
      ctx.moveTo(x, y - s * r);
      ctx.lineTo(x + s * r, y);
      ctx.lineTo(x, y + s * r);
      ctx.lineTo(x - s * r, y);
      ctx.closePath();
    });
  } else if (kind === 'scales') for (let j = j0; j <= j1 * 2; j++) {
    if (j * s * 0.5 > y1 + s) break;
    ctx.beginPath();
    for (let i = i0; i <= i1; i++) dot(i * s + (odd(j) ? s / 2 : 0), y1 - (j - j0) * s * 0.5 + s * 0.2, s * 0.5);
    ctx.fillStyle = odd(j) ? mark : base;
    ctx.fill();
    ctx.strokeStyle = extra;
    ctx.lineWidth = s * 0.09;
    ctx.stroke();
  }
  else if (kind === 'gingham') {
    for (let i = i0; i <= i1; i++) pen.flat(withAlpha(mark, 0.5), i * s, y0, s * 0.5, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(withAlpha(mark, 0.6), x0, j * s, x1 - x0, s * 0.5);
  } else if (kind === 'waves') for (const [color, shift, w] of [[mark, 0, 0.32], [extra, 0.5, 0.12]] as const) rows(color, s * w, (y) => {
    ctx.moveTo(i0 * s, y + shift * s);
    for (let i = i0; i <= i1; i++) ctx.quadraticCurveTo((i + 0.5) * s, y + shift * s + (odd(i) ? -s * 0.42 : s * 0.42), (i + 1) * s, y + shift * s);
  });
  else if (kind === 'flowers') {
    each(mark, (x, y, _, j) => {
      const cx = x + (odd(j) ? s / 2 : 0);
      for (let k = 0; k < 5; k++) dot(...polar(s * 0.2, (k / 5) * TAU, cx, y), s * 0.15);
    });
    each(extra, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * 0.12));
  } else if (kind === 'stars') each(mark, (x, y, _, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    for (let k = 0; k < 10; k++) {
      const [a, b] = polar(s * (k % 2 ? 0.15 : 0.36), (k / 10) * TAU - Math.PI / 2, cx, y);
      if (k) ctx.lineTo(a, b);
      else ctx.moveTo(a, b);
    }
    ctx.closePath();
  });
  else if (kind === 'triangles') for (const [color, turn] of [[mark, 0], [extra, 1]] as const) each(color, (x, y, i, j) => {
    if (turn && odd(i + j)) return;
    const flip = turn ? 1 : 0;
    ctx.moveTo(x + flip * s * 0.5, y + (flip ? 0 : s));
    ctx.lineTo(x + s * 0.5 + flip * s * 0.5, y + (flip ? s : 0));
    ctx.lineTo(x + s + flip * s * 0.5, y + (flip ? 0 : s));
    ctx.closePath();
  });
  else if (kind === 'slant') {
    ctx.beginPath();
    const drop = y1 - y0;
    for (let x = x0 - drop - s; x < x1 + s; x += s) {
      ctx.moveTo(x, y1);
      ctx.lineTo(x + drop, y0);
      ctx.lineTo(x + drop + s * 0.48, y0);
      ctx.lineTo(x + s * 0.48, y1);
      ctx.closePath();
    }
    ctx.fillStyle = mark;
    ctx.fill();
  } else if (kind === 'rings') for (const [color, r] of [[mark, 0.44], [base, 0.3], [extra, 0.17]] as const) each(color, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * r));
  else if (kind === 'plaid') {
    for (let i = i0; i <= i1; i++) pen.flat(withAlpha(mark, 0.62), i * s, y0, s * 0.42, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(withAlpha(mark, 0.62), x0, j * s, x1 - x0, s * 0.42);
    for (let i = i0; i <= i1; i++) pen.flat(extra, i * s + s * 0.66, y0, s * 0.08, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(extra, x0, j * s + s * 0.66, x1 - x0, s * 0.08);
  } else if (kind === 'leaves') each(mark, (x, y, i, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    const lean = odd(i + j) ? 1 : -1;
    ctx.moveTo(cx - lean * s * 0.32, y + s * 0.32);
    ctx.quadraticCurveTo(cx - lean * s * 0.34, y - s * 0.3, cx + lean * s * 0.32, y - s * 0.32);
    ctx.quadraticCurveTo(cx + lean * s * 0.34, y + s * 0.3, cx - lean * s * 0.32, y + s * 0.32);
  });
  else if (kind === 'bricks') each(mark, (x, y, _, j) => ctx.rect(x + (odd(j) ? s * 0.5 : 0) + s * 0.06, y + s * 0.1, s * 0.88, s * 0.8));
  else each(mark, (x, y, _, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    const r = s * 0.3;
    ctx.moveTo(cx, y + r);
    ctx.bezierCurveTo(cx - r * 1.9, y - r * 0.2, cx - r * 0.9, y - r * 1.5, cx, y - r * 0.45);
    ctx.bezierCurveTo(cx + r * 0.9, y - r * 1.5, cx + r * 1.9, y - r * 0.2, cx, y + r);
  });
}

/** Three colours of one cloth that can be told apart */
function clothColors(look: Look, paints: readonly string[], a: number, b: number, c: number): [string, string, string] {
  const base = pick([...paints, look.pale], a);
  const rest = [...paints.slice(Math.floor(b * paints.length)), ...paints, look.pale, look.ink];
  const mark = distinct(base, rest, 95);
  const third = distinct(mark, [pick([...paints, look.pale], c), look.pale, look.ink, base].filter((color) => color !== base), 80);
  return [base, mark, third];
}

// ── Poses for people ─────────

const starAt = (x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) {
    const [a, b] = polar(i % 2 ? r * inner : r, (i / points) * Math.PI + turn, x, y);
    if (i) c.lineTo(a, b);
    else c.moveTo(a, b);
  }
  c.closePath();
};

// ── The tiling. Birds and clouds take turns on a grid, and a bird owns the four lines around it,
// so a cloud is exactly what its four neighbours leave. A cell is one unit with the origin in its middle. ─────────

/** A cubic curve: start, two controls, end */
type Bend = readonly [Dot, Dot, Dot, Dot];
type Edge = readonly Bend[];
interface Outline {
  top: Edge;
  right: Edge;
  bottom: Edge;
  left: Edge;
}

const back = (edge: Edge): Edge => edge.map(([a, b, c, d]): Bend => [d, c, b, a]).reverse();
const mapEdge = (edge: Edge, to: (dot: Dot) => Dot): Edge => edge.map(([a, b, c, d]): Bend => [to(a), to(b), to(c), to(d)]);
const straight = (a: Dot, b: Dot): Bend => [a, between(a, b, 0.33), between(a, b, 0.67), b];

/** It flies to the upper right: beak, one wing tip, tail and the other wing tip are the corners of the cell. */
const BIRD: Outline = (() => {
  const wingFront: Edge = [
    [[0.29, -0.09], [0.29, 0.04], [0.37, 0.11], [0.47, 0.1]],
    [[0.47, 0.1], [0.42, 0.24], [0.44, 0.41], [0.5, 0.5]],
  ];
  const wingBack: Edge = [
    [[0.5, 0.5], [0.43, 0.44], [0.3, 0.43], [0.21, 0.51]],
    [[0.21, 0.51], [0.2, 0.39], [0.09, 0.33], [-0.03, 0.36]],
    [[-0.03, 0.36], [-0.1, 0.38], [-0.17, 0.43], [-0.2, 0.52]],
    [[-0.2, 0.52], [-0.29, 0.44], [-0.41, 0.44], [-0.5, 0.5]],
  ];
  // The other half of the bird, across its long axis
  const over = ([x, y]: Dot): Dot => [-y, -x];
  return {
    top: [
      ...back(mapEdge(wingFront, over)),
      [[0.09, -0.29], [0.05, -0.43], [0.13, -0.53], [0.26, -0.525]],
      [[0.26, -0.525], [0.33, -0.52], [0.37, -0.49], [0.39, -0.45]],
      straight([0.39, -0.45], [0.5, -0.5]),
    ],
    right: [straight([0.5, -0.5], [0.445, -0.36]), [[0.445, -0.36], [0.47, -0.26], [0.4, -0.12], [0.29, -0.09]], ...wingFront],
    bottom: wingBack,
    left: back(mapEdge(wingBack, over)),
  };
})();

/** The same bird with a broad bill */
const DUCK: Outline = {
  ...BIRD,
  top: [...BIRD.top.slice(0, -1), [[0.39, -0.45], [0.42, -0.54], [0.49, -0.58], [0.5, -0.5]]],
  right: [[[0.5, -0.5], [0.58, -0.49], [0.55, -0.39], [0.445, -0.36]], ...BIRD.right.slice(1)],
};

const flipX = ([x, y]: Dot): Dot => [-x, y];
const mirrored = ({ top, right, bottom, left }: Outline): Outline => ({ top: back(mapEdge(top, flipX)), right: back(mapEdge(left, flipX)), bottom: back(mapEdge(bottom, flipX)), left: back(mapEdge(right, flipX)) });

const traceEdges = (edges: readonly Edge[]) => (c: Ctx) => {
  c.moveTo(...edges[0][0][0]);
  for (const edge of edges) for (const [, b, d, e] of edge) c.bezierCurveTo(b[0], b[1], d[0], d[1], e[0], e[1]);
  c.closePath();
};

// ── Birds ─────────

type Kind = 'plain' | 'sleepy' | 'duck' | 'crest' | 'glad';
interface Bird {
  kind: Kind;
  body: string;
  head: string;
  wing: Cloth;
  wings: [string, string, string];
  chest: Cloth;
  chests: [string, string, string];
  beak: string;
  /** Patterns are drawn on this bird */
  dressed: boolean;
}

/** Inside of the outline; the pen is clipped. It flies to the upper right. */
function fillBird(pen: Pen, { kind, body, head, wing, wings, chest, chests, beak, dressed }: Bird, line: string) {
  const { look, pixel } = pen;
  pen.flat(body, -0.65, -0.65, 1.3, 1.3);
  // From here the long axis of the bird is the x axis, the head to the right
  pen.at(0, 0, 1, (p) => {
    if (dressed) drawCloth(p, chest, chests, [-0.8, -0.17, 0.8, 0.17], 0.105);
    for (const s of [-1, 1]) {
      const half = (c: Ctx) => {
        c.moveTo(-0.42, s * 0.8);
        c.lineTo(-0.33, s * 0.17);
        c.bezierCurveTo(-0.2, s * 0.06, 0.12, s * 0.05, 0.25, s * 0.14);
        c.lineTo(0.36, s * 0.8);
        c.closePath();
      };
      p.form(wings[0], half, 0.02, line);
      p.clip(half, () => {
        if (dressed) drawCloth(p, wing, wings, [-0.45, s > 0 ? 0 : -0.8, 0.4, s > 0 ? 0.8 : 0], 0.13);
        // A light band along the wing, and the long feathers below it
        p.limb(chests[1], [[-0.32, s * 0.3], [-0.08, s * 0.34], [0.3, s * 0.32]], [0.026, 0.026, 0.026], 0.012);
        if (pixel > 60) for (const x of [-0.24, -0.12, 0, 0.12]) p.line(withAlpha(line, 0.65), 0.013, [x, s * 0.37], [x * 0.7 + 0.03, s * 0.64]);
      });
    }
    // Tail
    const tail = (c: Ctx) => {
      c.moveTo(-0.33, -0.3);
      c.quadraticCurveTo(-0.27, 0, -0.33, 0.3);
      c.lineTo(-0.9, 0.3);
      c.lineTo(-0.9, -0.3);
      c.closePath();
    };
    p.form(wings[1], tail, 0.02, line);
    p.clip(tail, () => {
      for (const y of [-0.12, 0, 0.12]) p.line(wings[2], 0.045, [-0.36, y * 0.5], [-0.75, y]);
    });
  }, -Math.PI / 4);
  // Head: seen from the side, whatever the wings do
  pen.ball(head, 0.265, -0.315, 0.232, 0.232, 0, 0.02);
  pen.form(beak, (c) => {
    if (kind === 'duck') {
      c.moveTo(0.36, -0.52);
      c.quadraticCurveTo(0.44, -0.42, 0.42, -0.32);
      c.lineTo(0.66, -0.3);
      c.lineTo(0.66, -0.68);
    } else {
      c.moveTo(0.37, -0.48);
      c.lineTo(0.435, -0.33);
      c.lineTo(0.56, -0.38);
      c.lineTo(0.56, -0.56);
    }
    c.closePath();
  }, 0.02, line);
  pen.line(line, 0.014, [0.41, -0.41], kind === 'duck' ? [0.52, -0.46] : [0.47, -0.47]);
  const face = distinct(head, [look.ink, look.pale], 95);
  if (kind === 'sleepy') pen.arc(face, 0.022, 0.29, -0.36, 0.045, 0.1, Math.PI - 0.1);
  else if (kind === 'glad') pen.arc(face, 0.022, 0.29, -0.335, 0.045, Math.PI + 0.1, TAU - 0.1);
  else pen.disc(face, 0.29, -0.35, 0.032, 0.044);
  pen.disc(withAlpha(near(look, 4, 0.56), 0.6), 0.23, -0.25, 0.042, 0.032);
  if (kind === 'crest') for (const [x, y] of [[0.1, -0.44], [0.15, -0.5], [0.22, -0.52]]) pen.limb(wings[1], [[0.2, -0.38], [x, y]], [0.012, 0.03], 0.012);
  if (kind === 'sleepy') {
    // A cap for the night, within its own lines
    pen.poly(wings[1], [[0.08, -0.36], [0.16, -0.62], [0.4, -0.6], [0.34, -0.45]], 0.018);
    pen.limb(chests[1], [[0.06, -0.35], [0.2, -0.43], [0.36, -0.46]], [0.022, 0.024, 0.022], 0.014);
  }
  if (kind === 'duck') pen.limb(look.pale, [[0.06, -0.22], [0.2, -0.16], [0.3, -0.04]], [0.02, 0.026, 0.02], 0.014);
}

// ── Clouds ─────────

const SKY = ['fair', 'sun', 'rainbow', 'wind', 'rain', 'snow', 'storm', 'night', 'fog'] as const;
type Sky = (typeof SKY)[number];
type CloudMood = 'smile' | 'laugh' | 'sleep' | 'grumpy' | 'open' | 'puff' | 'cry';

function cloudFace(pen: Pen, mood: CloudMood, color: string, cheek: string) {
  for (const s of [-1, 1]) {
    const x = s * 0.1;
    if (mood === 'laugh') pen.arc(color, 0.022, x, -0.01, 0.036, Math.PI + 0.1, TAU - 0.1);
    else if (mood === 'sleep') pen.arc(color, 0.022, x, -0.04, 0.036, 0.1, Math.PI - 0.1);
    else pen.disc(color, x, -0.03, 0.023, 0.034);
    if (mood === 'grumpy') pen.line(color, 0.022, [x + s * 0.045, -0.1], [x - s * 0.03, -0.075]);
    if (mood === 'cry') pen.arc(color, 0.016, x, -0.09, 0.034, Math.PI + 0.5, TAU - 0.5);
    pen.disc(cheek, s * 0.175, 0.035, 0.036, 0.026);
  }
  if (mood === 'laugh') pen.form(color, (c) => {
    c.moveTo(-0.055, 0.04);
    c.quadraticCurveTo(0, 0.06, 0.055, 0.04);
    c.quadraticCurveTo(0, 0.14, -0.055, 0.04);
  }, 0);
  else if (mood === 'grumpy' || mood === 'cry') pen.arc(color, 0.02, 0, 0.1, 0.045, Math.PI + 0.4, TAU - 0.4);
  else if (mood === 'open') pen.disc(color, 0, 0.065, 0.024, 0.032);
  else if (mood === 'puff') pen.ball(color, 0.0, 0.06, 0.017, 0.017, 0, 0);
  else pen.arc(color, 0.02, 0, 0.02, 0.05, 0.35, Math.PI - 0.35);
}

/** Inside of the outline; the pen is clipped. */
function fillCloud(pen: Pen, sky: Sky, base: string, shade: string, wind: 1 | -1) {
  const { look } = pen;
  pen.flat(base, -0.8, -0.8, 1.6, 1.6);
  const puffs = (color: string) => {
    for (const [x, y, r] of [[-0.42, 0.34, 0.22], [-0.12, 0.46, 0.25], [0.24, 0.44, 0.24], [0.5, 0.28, 0.2]] as const) pen.disc(color, x, y, r);
  };
  puffs(shade);
  for (const [x, y, r] of [[-0.34, -0.26, 0.13], [0.3, -0.3, 0.12], [-0.06, -0.38, 0.1]] as const) pen.arc(light(look, base, 0.7), 0.024, x, y, r, Math.PI * 1.05, Math.PI * 1.6);
  if (sky === 'sun') {
    const sun = near(look, 44, 0.76);
    pen.form(near(look, 24, 0.62), starAt(0.02, -0.44, 0.32, 14, 0.76), 0);
    pen.ball(sun, 0.02, -0.44, 0.21, 0.21, 0, 0.018);
  } else if (sky === 'rainbow') {
    for (const [i, hue] of [2, 36, 120, 205].entries()) pen.arc(near(look, hue, 0.56), 0.062, 0, 0.62, 0.48 - i * 0.056, Math.PI, TAU);
  } else if (sky === 'wind') {
    for (const [y, w] of [[0.24, 0.3], [0.33, 0.2], [-0.27, 0.24]] as const) pen.stroke(near(look, 205, 0.5), 0.03, (c) => {
      c.moveTo(-wind * w, y);
      c.lineTo(wind * w * 0.7, y);
      c.arc(wind * w * 0.7, y - 0.05, 0.05, Math.PI / 2, wind > 0 ? -Math.PI * 0.8 : Math.PI * 1.8, wind > 0);
    });
  } else if (sky === 'rain') {
    const drop = near(look, 208, 0.48);
    for (const [x, y] of [[-0.36, 0.2], [-0.2, 0.3], [0, 0.22], [0.2, 0.3], [0.36, 0.2], [-0.32, 0.4], [-0.08, 0.42], [0.1, 0.4], [0.34, 0.4], [-0.3, -0.24], [0.3, -0.26], [0, -0.28]]) pen.form(drop, (c) => {
      c.moveTo(x + 0.012, y - 0.07);
      c.quadraticCurveTo(x + 0.048, y + 0.02, x, y + 0.03);
      c.quadraticCurveTo(x - 0.048, y + 0.02, x + 0.012, y - 0.07);
    }, 0.012);
  } else if (sky === 'snow') {
    const flake = distinct(base, [look.pale, look.ink], 90);
    for (const [x, y, r] of [[-0.34, 0.24, 0.07], [-0.08, 0.32, 0.08], [0.2, 0.26, 0.065], [0.38, 0.36, 0.06], [-0.24, 0.44, 0.05], [0.12, 0.44, 0.05], [-0.3, -0.24, 0.06], [0.06, -0.3, 0.07], [0.32, -0.2, 0.05]]) for (let k = 0; k < 3; k++) pen.line(flake, 0.018, polar(r, (k / 3) * Math.PI + 0.3, x, y), polar(-r, (k / 3) * Math.PI + 0.3, x, y));
  } else if (sky === 'storm') {
    const flash = near(look, 46, 0.8);
    for (const [x, y, s] of [[-0.16, 0.13, 1], [0.2, 0.12, 0.84]] as const) pen.poly(flash, [[0.02, 0], [-0.1, 0.18], [-0.02, 0.18], [-0.07, 0.34], [0.1, 0.12], [0.02, 0.12], [0.08, 0]].map(([a, b]): Dot => [x + a * s, y + b * s]), 0.016);
  } else if (sky === 'night') {
    const gold = near(look, 48, 0.82);
    pen.form(gold, (c) => {
      c.arc(0.02, -0.32, 0.13, 0.5, TAU - 0.9);
      c.quadraticCurveTo(0.0, -0.31, 0.02 + Math.cos(0.5) * 0.13, -0.32 + Math.sin(0.5) * 0.13);
    }, 0.016);
    for (const [x, y, r] of [[-0.3, -0.2, 0.05], [0.32, -0.16, 0.045], [-0.26, 0.26, 0.05], [0.04, 0.32, 0.06], [0.3, 0.28, 0.045]]) pen.form(gold, starAt(x, y, r), 0.012);
  } else if (sky === 'fog') {
    for (const [y, x0, x1] of [[0.2, -0.32, 0.18], [0.29, -0.14, 0.36], [0.38, -0.34, 0.1], [-0.24, -0.1, 0.32], [-0.32, -0.24, 0.12]]) pen.line(light(look, base, 0.62), 0.044, [x0, y], [x1, y]);
  }
}

// scheme-mode: semantic — bg tints the clouds, foregrounds are the birds
export const birdAndCloudTiles: PatternGenerator = {
  name: 'bird-and-cloud-tiles',
  displayName: 'Bird and Cloud Tiles',
  description:
    'Birds and clouds fit into each other without a gap: beaks push the clouds along, one bird wears a cloud as a hat, the rain cloud has a duck beside it, one bird sleeps while flying, and nobody wants to leave the sky.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const birdSize = getParam(options, paramDefs, 'birdSize');
    const plumage = getParam(options, paramDefs, 'plumage');
    const weather = getParam(options, paramDefs, 'weather');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 58) * birdSize;
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.02);
    const [slideX, slideY, flock, hueRoll, clothRoll, first] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const wide = 1.12;
    const [offX, offY] = [(slideX - 0.5) * 2, (slideY - 0.5) * 2];
    ctx.scale(wide, 1);

    const mod = (n: number, m: number) => wrap(n, m);
    const isBird = (i: number, j: number) => mod(i + j, 2) === 0;
    // The whole flock one way, or every second row or column the other way
    const facesLeft = (i: number, j: number) => (flock < 0.3 ? false : flock < 0.75 ? mod(j, 2) === 1 : mod(Math.floor((i + j) / 2), 2) === 1);
    /** Counts birds or clouds along the rows, so that neighbours differ */
    const serialOf = (i: number, j: number) => Math.floor((i + mod(j, 2)) / 2) + j * 3 + Math.floor(first * 40);
    const skyAt = (i: number, j: number): Sky => {
      const [roll] = rolls(placeAt(i, j, 3), 1);
      const n = serialOf(i, j);
      const fair: readonly Sky[] = ['fair', 'sun', 'rainbow', 'night'];
      const foul: readonly Sky[] = ['rain', 'wind', 'snow', 'storm', 'rain', 'fog'];
      return roll < weather ? foul[mod(n, foul.length)] : fair[mod(n, fair.length)];
    };
    const rainy = (i: number, j: number) => skyAt(i, j) === 'rain';
    const kindOf = (i: number, j: number): Kind => {
      if (rainy(facesLeft(i, j) ? i - 1 : i + 1, j)) return 'duck';
      return (['plain', 'glad', 'crest', 'plain', 'sleepy', 'glad', 'crest'] as const)[mod(serialOf(i, j), 7)];
    };
    const outlineOf = (i: number, j: number): Outline => {
      const shape = kindOf(i, j) === 'duck' ? DUCK : BIRD;
      return facesLeft(i, j) ? mirrored(shape) : shape;
    };
    const edgesOf = ({ top, right, bottom, left }: Outline) => [top, right, bottom, left];

    const cells: [number, number][] = [];
    for (let j = Math.floor(-halfY - offY - 0.7); j + offY < halfY + 0.7; j++) for (let i = Math.floor(-halfX / wide - offX - 0.7); i + offX < halfX / wide + 0.7; i++) cells.push([i, j]);

    for (const [i, j] of cells) if (!isBird(i, j)) {
      const move = (edge: Edge, dx: number, dy: number) => mapEdge(edge, ([x, y]) => [x + dx, y + dy]);
      const outline = [back(move(outlineOf(i, j - 1).bottom, 0, -1)), back(move(outlineOf(i + 1, j).left, 1, 0)), back(move(outlineOf(i, j + 1).top, 0, 1)), back(move(outlineOf(i - 1, j).right, -1, 0))];
      const sky = skyAt(i, j);
      const n = serialOf(i, j);
      const [moodRoll, tone] = rolls(placeAt(i, j, 4), 2);
      const paper = night ? lerpColor(ink, pale, 0.84) : light(look, bg, 0.5);
      const blue = near(look, 205, 0.7);
      const base = sky === 'storm' ? lerpColor(paper, lerpColor(ink, near(look, 220, 0.3), 0.6), 0.5) : sky === 'rain' ? lerpColor(paper, blue, 0.5) : sky === 'night' ? lerpColor(near(look, 230, 0.26), ink, 0.3) : sky === 'snow' ? lerpColor(paper, near(look, 220, 0.5), 0.52) : sky === 'fog' ? lerpColor(paper, ink, 0.24) : lerpColor(paper, blue, 0.08 + tone * 0.1);
      const shade = deep(look, base, sky === 'night' ? 0.3 : 0.1);
      const moods: Record<Sky, readonly CloudMood[]> = { fair: ['smile', 'open', 'laugh'], sun: ['laugh', 'smile'], rainbow: ['laugh', 'smile'], wind: ['puff'], rain: ['cry', 'grumpy', 'smile'], snow: ['smile', 'open'], storm: ['grumpy'], night: ['sleep'], fog: ['sleep', 'open'] };
      pen.at(i + offX, j + offY, 1, (at) => {
        const trace = traceEdges(outline);
        at.form(base, trace, 0);
        at.clip(trace, () => {
          fillCloud(at, sky, base, shade, mod(n, 2) ? 1 : -1);
          at.at(0, 0, 1.12, (p) => cloudFace(p, pick(moods[sky], moodRoll), distinct(base, [ink, pale], 95), withAlpha(near(look, 4, 0.58), 0.6)));
        });
      });
    }
    for (const [i, j] of cells) if (isBird(i, j)) {
      const n = serialOf(i, j);
      const [a, b, c, dress] = rolls(placeAt(i, j, 5), 4);
      const kind = kindOf(i, j);
      const hues = paints.map((_, k) => paints[mod(k + n + Math.floor(hueRoll * 7), paints.length)]);
      const body = hues[0];
      const wings = clothColors(look, hues, a, b, c);
      const main = distinct(body, [hues[1 % hues.length], wings[0], wings[1], pale, ink], 70);
      const mark = distinct(main, [pick([pale, ...hues], a), pale, ink, body], 95);
      const extra = distinct(mark, [pick([...hues, pale], b), body, ink, pale].filter((color) => color !== main), 75);
      const cloths: readonly Cloth[] = ['scales', 'stripes', 'dots', 'zigzag', 'checks', 'diamonds', 'bands', 'leaves', 'waves', 'triangles', 'hearts', 'rings'];
      const bird: Bird = {
        kind,
        body,
        head: kind === 'duck' ? near(look, 130, 0.46) : distinct(body, [light(look, body, 0.5), hues[2 % hues.length]], 40),
        wing: cloths[mod(n + Math.floor(clothRoll * 12), 12)],
        wings: [main, mark, extra],
        chest: cloths[mod(n * 5 + 3, 12)],
        chests: [body, light(look, body, 0.6), deep(look, body, 0.3)],
        beak: distinct(body, [near(look, 36, 0.7), near(look, 20, 0.56), pale], 60),
        dressed: dress < plumage,
      };
      pen.at(i + offX, j + offY, 1, (at) => {
        // Drawn to the right and turned over with its outline
        const own = kind === 'duck' ? DUCK : BIRD;
        const trace = traceEdges(edgesOf(own));
        at.form(body, trace, 0);
        at.clip(trace, () => fillBird(at, bird, line));
      }, 0, facesLeft(i, j));
    }
    // Every line between two neighbours belongs to a bird
    ctx.beginPath();
    for (const [i, j] of cells) if (isBird(i, j)) traceEdges(edgesOf(outlineOf(i, j)).map((edge) => mapEdge(edge, ([x, y]): Dot => [x + i + offX, y + j + offY])))(ctx);
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(0.034, 1.4 / unit);
    ctx.strokeStyle = night ? ink : line;
    ctx.stroke();
    ctx.restore();
  },
};
