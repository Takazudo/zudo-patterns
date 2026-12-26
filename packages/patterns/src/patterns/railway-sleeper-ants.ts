import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'trackSize', label: 'Track Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'traffic', label: 'Traffic on the Rails', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'ants', label: 'Ants', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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

/** A form filled with cloth */
function clothForm(pen: Pen, trace: (ctx: Ctx) => void, kind: Cloth, colors: readonly [string, string, string], area: Area, size: number, rim = pen.rim, edge?: string) {
  pen.form(colors[0], trace, rim, edge);
  if (pen.pixel * size > 1.6) pen.clip(trace, () => drawCloth(pen, kind, colors, area, size));
}

// ── Rails and sleepers, along the x axis ─────────

interface Ways {
  wood: string;
  edge: string;
  grain: string;
  steel: string;
  shine: string;
  shade: string;
}

const PITCH = 0.34;

function sleepers(pen: Pen, { wood, edge, grain, shade }: Ways, from: number, to: number, half: number, lift: Dot, skip?: (i: number) => boolean) {
  const { ctx, pixel } = pen;
  const list: number[] = [];
  for (let i = Math.floor(from / PITCH); i * PITCH < to; i++) if (!skip?.(i)) list.push(i);
  const boxes = (color: string, dx: number, dy: number, grow: number) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const i of list) ctx.roundRect(i * PITCH - 0.095 + dx - grow, -half + dy - grow, 0.19 + grow * 2, half * 2 + grow * 2, 0.02);
    ctx.fill();
  };
  const thin = Math.max(0.011, 0.6 / pixel);
  boxes(shade, lift[0] * 1.9, lift[1] * 1.9, 0);
  boxes(edge, lift[0], lift[1], thin);
  boxes(edge, 0, 0, thin);
  boxes(wood, 0, 0, 0);
  if (pixel < 44) return;
  pen.stroke(grain, 0.012, (c) => {
    for (const i of list) for (const k of [0, 1]) {
      const x = i * PITCH - 0.045 + k * 0.085;
      const y = wrap(i * 0.37 + k * 0.5, 1) * half - half * 0.8;
      c.moveTo(x, y);
      c.lineTo(x, y + half * 0.7);
    }
  });
}

function rails(pen: Pen, { steel, shine, shade, edge }: Ways, from: number, to: number, gauge: number, lift: Dot) {
  for (const s of [-1, 1]) {
    pen.flat(shade, from, s * gauge - 0.03 + lift[1] * 1.4, to - from, 0.08);
    pen.flat(edge, from, s * gauge - 0.055, to - from, 0.11);
    pen.flat(steel, from, s * gauge - 0.04, to - from, 0.08);
    pen.flat(shine, from, s * gauge - 0.026, to - from, 0.026);
  }
}

// ── Ants. One unit long, on y = 0, looking to the right. ─────────

type Load = 'leaf' | 'crumb' | 'berry' | 'petal' | 'flag' | 'stick' | 'cake' | 'umbrella' | 'case' | 'seed' | 'cheese' | 'none';
const LOADS: readonly Load[] = ['leaf', 'crumb', 'berry', 'petal', 'stick', 'cake', 'seed', 'umbrella', 'case', 'cheese', 'leaf', 'none'];

interface Ant {
  body: string;
  load: Load;
  color: string;
  mark: string;
  hat: 'none' | 'cap' | 'bow' | 'scarf' | 'top';
  step: number;
}

function drawAnt(pen: Pen, { body, load, color, mark, hat, step }: Ant) {
  const { look, pixel } = pen;
  const far = deep(look, body, 0.3);
  const face = distinct(body, [look.pale, look.ink], 110);
  const legs = (paint: string, shift: number) => {
    for (const [i, x] of [-0.12, 0, 0.12].entries()) {
      const swing = Math.sin(step * TAU + i * 2.1 + shift) * 0.06;
      pen.line(paint, 0.034, [x, -0.2], [x + (i - 1) * 0.12 + swing * 0.5, -0.24], [x + (i - 1) * 0.2 + swing, 0]);
    }
  };
  legs(far, 2);
  const onBack = (draw: (p: Pen) => void, turn = 0) => pen.at(-0.03, -0.32, 1, draw, turn);
  if (load === 'leaf') onBack((p) => {
    p.blob(color, [[-0.5, 0.06], [-0.46, -0.3], [-0.1, -0.56], [0.34, -0.5], [0.62, -0.22], [0.2, 0.0]]);
    p.curve(mark, 0.03, [[-0.5, 0.06], [-0.06, -0.2], [0.6, -0.22]]);
    for (const k of [-0.24, 0.02, 0.26]) {
      p.line(mark, 0.02, [k, -0.1 - (k + 0.24) * 0.2], [k + 0.05, -0.42]);
    }
  });
  else if (load === 'crumb') onBack((p) => {
    p.blob(color, [[-0.26, 0], [-0.3, -0.26], [-0.08, -0.4], [0.2, -0.36], [0.3, -0.12], [0.2, 0.02]]);
    for (const [x, y] of [[-0.12, -0.2], [0.08, -0.26], [0.12, -0.1]]) p.disc(mark, x, y, 0.035);
  });
  else if (load === 'berry') onBack((p) => {
    p.ball(color, 0, -0.24, 0.27);
    p.disc(light(look, color, 0.5), -0.09, -0.34, 0.06, 0.04, -0.5);
    p.poly(near(look, 130, 0.46), [[0, -0.44], [-0.12, -0.56], [0, -0.52], [0.12, -0.56]]);
  });
  else if (load === 'petal') onBack((p) => {
    for (let i = 0; i < 6; i++) p.ball(color, ...polar(0.17, (i / 6) * TAU, 0, -0.26), 0.115);
    p.ball(mark, 0, -0.26, 0.1);
  });
  else if (load === 'stick') onBack((p) => {
    p.limb(color, [[-0.72, -0.06], [0.72, -0.12]], [0.05, 0.045]);
    p.limb(color, [[0.3, -0.1], [0.46, -0.3]], [0.03, 0.022]);
    p.blob(near(look, 130, 0.52), [[0.46, -0.28], [0.4, -0.44], [0.54, -0.5], [0.58, -0.34]]);
  });
  else if (load === 'cake') onBack((p) => {
    p.poly(color, [[-0.32, 0], [-0.32, -0.32], [0.34, -0.22], [0.34, 0]]);
    p.limb(look.pale, [[-0.32, -0.34], [0, -0.3], [0.34, -0.24]], [0.05, 0.05, 0.05]);
    p.line(mark, 0.05, [-0.3, -0.14], [0.32, -0.1]);
    p.ball(near(look, 356, 0.48), -0.14, -0.44, 0.075);
  });
  else if (load === 'seed') onBack((p) => {
    p.line(mark, 0.03, [0, -0.02], [0.1, -0.5]);
    for (let i = 0; i < 7; i++) {
      const [x, y] = polar(0.27, -Math.PI * (0.08 + i * 0.14), 0.1, -0.5);
      p.line(face, 0.02, [0.1, -0.5], [x, y]);
      p.disc(face, x, y, 0.038);
    }
    p.ball(color, 0.0, -0.04, 0.07, 0.12, 0.2);
  });
  else if (load === 'umbrella') onBack((p) => {
    p.line(look.ink, 0.035, [0.1, 0.04], [0.1, -0.5]);
    const roof = (c: Ctx) => {
      c.moveTo(-0.32, -0.36);
      c.bezierCurveTo(-0.24, -0.82, 0.44, -0.82, 0.52, -0.36);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.415 - i * 0.21, -0.44, 0.31 - i * 0.21, -0.36);
      c.closePath();
    };
    clothForm(p, roof, 'stripes', [color, mark, mark], [-0.4, -0.85, 0.6, -0.3], 0.21, 0.035);
  });
  else if (load === 'case') onBack((p) => {
    p.box(color, -0.28, -0.34, 0.54, 0.34, 0.04);
    p.arc(look.ink, 0.035, -0.01, -0.35, 0.08, Math.PI, TAU);
    for (const x of [-0.16, 0.12]) p.flat(mark, x, -0.33, 0.05, 0.32);
  });
  else if (load === 'cheese') onBack((p) => {
    p.poly(near(look, 46, 0.78), [[-0.36, 0], [0.38, 0], [0.38, -0.2], [-0.36, -0.36]]);
    for (const [x, y, r] of [[-0.18, -0.16, 0.06], [0.1, -0.1, 0.05], [0.24, -0.16, 0.035]]) p.disc(near(look, 36, 0.58), x, y, r);
  });
  // Body, waist, and a very large head
  pen.ball(body, -0.32, -0.26, 0.22, 0.17, -0.2);
  if (pixel > 40) for (const x of [-0.38, -0.27]) pen.arc(light(look, body, 0.35), 0.024, x - 0.06, -0.26, 0.12, -0.8, 0.8);
  pen.ball(body, -0.02, -0.24, 0.12, 0.1);
  legs(body, 0);
  if (load !== 'none') pen.line(body, 0.034, [0.04, -0.26], [0.14, -0.36], [0.1, -0.46]);
  for (const [x, y] of [[0.42, -0.92], [0.66, -0.84]]) {
    pen.curve(look.night ? body : far, 0.028, [[0.34, -0.56], [x - 0.08, y + 0.08], [x + 0.04, y]]);
    pen.disc(look.night ? body : far, x + 0.04, y, 0.04);
  }
  pen.ball(body, 0.31, -0.42, 0.235, 0.22);
  for (const x of [0.33, 0.45]) pen.disc(face, x, -0.45, 0.034, 0.05);
  pen.arc(face, 0.026, 0.4, -0.38, 0.07, 0.3, 2.6);
  pen.disc(withAlpha(near(look, 4, 0.56), 0.7), 0.22, -0.36, 0.04, 0.03);
  if (hat === 'cap') {
    pen.form(color, (c) => {
      c.moveTo(0.1, -0.52);
      c.bezierCurveTo(0.12, -0.76, 0.46, -0.76, 0.5, -0.52);
      c.closePath();
    });
    pen.line(deep(look, color, 0.5), 0.045, [0.42, -0.53], [0.62, -0.5]);
  } else if (hat === 'bow') for (const s of [-1, 1]) pen.poly(color, [[0.24, -0.62], [0.24 + s * 0.14, -0.72], [0.24 + s * 0.14, -0.54]]);
  else if (hat === 'scarf') {
    pen.limb(color, [[0.12, -0.3], [0.24, -0.22], [0.36, -0.22]], [0.05, 0.05, 0.05]);
    pen.limb(color, [[0.12, -0.28], [-0.08, -0.34], [-0.2, -0.44]], [0.045, 0.045, 0.03]);
  } else if (hat === 'top') {
    pen.box(look.ink, 0.17, -0.86, 0.24, 0.26, 0.01);
    pen.box(look.ink, 0.08, -0.63, 0.42, 0.05, 0.02);
    pen.flat(color, 0.17, -0.7, 0.24, 0.06);
  }
  if (load === 'flag') {
    pen.line(near(look, 34, 0.7), 0.045, [0.16, -0.2], [0.02, -1.14]);
    pen.poly(near(look, 2, 0.5), [[0.02, -1.14], [-0.2, -1.2], [-0.52, -1.06], [-0.5, -0.8], [-0.2, -0.88], [0.05, -0.8]]);
  }
}

// ── Others on the way ─────────

function chamomile(pen: Pen, x: number, y: number, size: number, heads: number) {
  const { look } = pen;
  const green = near(look, 125, 0.46);
  pen.at(x, y, size, (p) => {
    for (let i = 0; i < heads; i++) {
      const [hx, hy] = [[0, -0.8], [-0.36, -0.56], [0.36, -0.5]][i];
      p.curve(look.night ? green : deep(look, green, 0.2), 0.05, [[hx * 0.2, 0], [hx * 0.4, hy * 0.5], [hx, hy]]);
      p.line(green, 0.05, [hx * 0.34, hy * 0.4], [hx * 0.34 + 0.16, hy * 0.5]);
      for (let k = 0; k < 9; k++) {
        const [a, b] = polar(0.18, (k / 9) * TAU, hx, hy);
        p.ball(look.pale, a, b * 1 + (hy - b) * 0.24, 0.085, 0.055, (k / 9) * TAU, 0.028);
      }
      p.ball(near(look, 46, 0.76), hx, hy - 0.02, 0.105, 0.09);
    }
  }, 0, false, 0.035);
}

function snailExpress(pen: Pen, body: string, shell: string, spiral: string, lamp: string) {
  const { look } = pen;
  pen.disc(withAlpha(look.ink, 0.22), 0, 0.02, 1.0, 0.1);
  for (const [i, x] of [-1.0, -1.24, -1.52].entries()) pen.disc(light(look, body, 0.7), x, -0.04 + i * 0.01, 0.1 + i * 0.03, 0.035);
  pen.blob(body, [[-0.96, -0.02], [-0.4, -0.16], [0.4, -0.2], [0.56, -0.5], [0.76, -0.66], [0.98, -0.56], [0.96, -0.3], [0.8, -0.04], [0.2, 0.02]]);
  for (const [x, dx] of [[0.76, -0.06], [0.9, 0.1]]) {
    pen.line(deep(look, body, 0.7), 0.075, [x, -0.6], [x + dx, -0.92]);
    pen.line(body, 0.042, [x, -0.6], [x + dx, -0.92]);
    pen.ball(body, x + dx, -0.94, 0.055);
    pen.disc(look.ink, x + dx + 0.015, -0.94, 0.025);
  }
  pen.arc(look.ink, 0.026, 0.84, -0.42, 0.08, 0.2, 2.2);
  pen.ball(shell, -0.12, -0.52, 0.5, 0.46);
  pen.stroke(spiral, 0.085, (c) => {
    for (let i = 0; i <= 36; i++) c.lineTo(...polar(0.4 * (1 - i / 42), 0.5 + i * 0.34, -0.12, -0.52));
  });
  // A lamp in front and a chimney, because it is the express
  pen.ball(lamp, 0.98, -0.2, 0.085);
  pen.facet(withAlpha(lamp, 0.35), [1.04, -0.24], [1.6, -0.46], [1.6, 0.06], [1.04, -0.14]);
  pen.box(look.ink, -0.3, -1.14, 0.16, 0.22, 0.02);
  for (const [x, y, r] of [[-0.28, -1.24, 0.07], [-0.44, -1.34, 0.09], [-0.66, -1.38, 0.11]]) pen.ball(light(look, look.pale, 0.3), x, y, r, r, 0, 0.024);
}

function caterpillar(pen: Pen, colors: readonly string[], cap: string) {
  const { look } = pen;
  pen.disc(withAlpha(look.ink, 0.22), 0, 0.02, 1.1, 0.09);
  for (let i = 0; i < 6; i++) {
    const [x, y] = [-0.94 + i * 0.3, -0.22 - Math.sin(i * 1.3) * 0.07];
    for (const s of [-0.07, 0.07]) pen.line(look.night ? look.pale : look.ink, 0.035, [x + s, y + 0.1], [x + s, 0]);
    pen.ball(colors[i % colors.length], x, y, 0.21);
    pen.disc(light(look, colors[i % colors.length], 0.55), x, y - 0.03, 0.075);
  }
  const head = light(look, colors[0], 0.25);
  pen.ball(head, 0.9, -0.36, 0.27);
  for (const x of [0.9, 1.04]) pen.disc(distinct(head, [look.ink, look.pale], 90), x, -0.38, 0.032, 0.048);
  pen.arc(distinct(head, [look.ink, look.pale], 90), 0.026, 0.98, -0.3, 0.07, 0.3, 2.7);
  pen.form(cap, (c) => {
    c.moveTo(0.66, -0.5);
    c.bezierCurveTo(0.66, -0.82, 1.08, -0.82, 1.12, -0.5);
    c.closePath();
  });
  pen.line(deep(look, cap, 0.6), 0.05, [0.98, -0.5], [1.24, -0.46]);
}

function ladybird(pen: Pen, red: string, bag: string) {
  const { look } = pen;
  const dark = look.night ? lerpColor(look.ink, look.pale, 0.2) : look.ink;
  for (const x of [-0.2, 0, 0.2]) pen.line(look.night ? lerpColor(look.ink, look.pale, 0.5) : look.ink, 0.04, [x, -0.12], [x + 0.05, 0]);
  pen.ball(dark, 0.36, -0.24, 0.17, 0.18);
  pen.form(red, (c) => {
    c.moveTo(-0.42, -0.08);
    c.bezierCurveTo(-0.44, -0.6, 0.32, -0.64, 0.36, -0.08);
    c.closePath();
  });
  for (const [x, y, r] of [[-0.2, -0.22, 0.07], [0.02, -0.36, 0.075], [0.16, -0.18, 0.06], [-0.06, -0.14, 0.05]]) pen.disc(dark, x, y, r);
  for (const x of [0.38, 0.46]) pen.disc(look.pale, x, -0.27, 0.026, 0.036);
  pen.box(bag, 0.5, -0.2, 0.26, 0.2, 0.03);
  pen.arc(dark, 0.03, 0.63, -0.2, 0.05, Math.PI, TAU);
}

function signal(pen: Pen, red: string) {
  const { look } = pen;
  for (let i = 0; i < 6; i++) pen.box(i % 2 ? red : look.pale, -0.045, -0.2 - i * 0.16, 0.09, 0.16, 0, 0.018);
  pen.ball(look.pale, 0, -1.24, 0.24);
  pen.ball(red, 0, -1.24, 0.17, 0.17, 0, 0);
  pen.disc(look.pale, 0, -1.24, 0.08);
}

// scheme-mode: semantic — bg for the stones, foregrounds for sleepers, ants and loads
export const railwaySleeperAnts: PatternGenerator = {
  name: 'railway-sleeper-ants',
  displayName: 'Railway Sleeper Ants',
  description:
    'Ants cross a railway in long files: a leaf has to be over before the train comes, one has a red flag, the express is a snail, one of the sleepers is really asleep, and a chamomile grows where it wants to.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const trackSize = getParam(options, paramDefs, 'trackSize');
    const traffic = getParam(options, paramDefs, 'traffic');
    const ants = getParam(options, paramDefs, 'ants');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 54);
    const { pen, halfX, halfY, paints } = openStage(ctx, options, look, unit, 0.016);
    const [slideX, slideY, lean, first, second, hueRoll] = rolls(forkRand(rand), 6);
    const stoneAt = forkPlaces(rand);
    const antAt = forkPlaces(rand);
    const wayAt = forkPlaces(rand);
    // Everything is drawn on a plane that is turned a little
    const tilt = (lean < 0.5 ? -1 : 1) * (0.13 + wrap(lean * 2, 1) * 0.1);
    const [halfU, halfV] = [halfX * Math.cos(tilt) + halfY * Math.abs(Math.sin(tilt)), halfY * Math.cos(tilt) + halfX * Math.abs(Math.sin(tilt))];
    const spacing = 1.02 + 0.76 * trackSize;
    const [offU, offV] = [(slideX - 0.5) * 2, (slideY - 0.5) * spacing];
    const half = 0.5 * trackSize;
    const gauge = 0.3 * trackSize;
    const wood = near(look, 26, night ? 0.46 : 0.5);
    const ground = night ? toned(look, bg, 0.07) : lerpColor(bg, near(look, 34, 0.7), 0.16);
    const ways: Ways = {
      wood,
      edge: deep(look, wood, 0.72),
      grain: deep(look, wood, 0.3),
      steel: lerpColor(ink, pale, 0.52),
      shine: lerpColor(ink, pale, 0.86),
      shade: withAlpha(ink, night ? 0.5 : 0.24),
    };
    pen.flat(ground, -halfX, -halfY, halfX * 2, halfY * 2);
    ctx.rotate(tilt);

    // Stones of the track bed, in bands under the rails
    const bed = night ? toned(look, bg, 0.2) : lerpColor(bg, ink, 0.2);
    const rows: number[] = [];
    for (let row = Math.floor((-halfV - offV - 0.8) / spacing); row * spacing + offV < halfV + 1.2; row++) rows.push(row);
    const steep: { u: number; turn: number; id: number }[] = [];
    const far = halfU + halfV * 0.8 + 0.8;
    for (let k = Math.floor((-far - offU) / 4.4); k * 4.4 + offU < far; k++) steep.push({ u: k * 4.4 + offU, turn: wrap(k, 2) ? 1.12 : Math.PI - 1.02, id: k });
    const reach = halfV / Math.sin(1.0) + 0.6;
    const bedOf = (p: Pen, from: number, to: number) => p.flat(bed, from, -half - 0.1, to - from, half * 2 + 0.22);
    for (const { u, turn } of steep) pen.at(u, 0, 1, (p) => bedOf(p, -reach, reach), turn);
    for (const row of rows) pen.at(0, row * spacing + offV, 1, (p) => bedOf(p, -halfU, halfU));
    const pebbles = [lerpColor(bed, ink, 0.3), lerpColor(bed, pale, 0.42), lerpColor(bed, wood, 0.5)];
    const grit = Math.max(0.15, 7 / unit);
    const spots: [number, number, number, number][] = [];
    for (let j = Math.floor((-halfV - offV) / grit); j * grit + offV < halfV + grit; j++) for (let i = Math.floor((-halfU - offU) / grit); i * grit + offU < halfU + grit; i++) {
      const [px, py, size, tone] = rolls(stoneAt(i, j), 4);
      spots.push([(i + px) * grit + offU, (j + py) * grit + offV, (0.12 + size * 0.2) * grit, Math.floor(tone * 3)]);
    }
    for (const [k, color] of pebbles.entries()) {
      ctx.fillStyle = color;
      ctx.beginPath();
      for (const [x, y, r, tone] of spots) if (tone === k) {
        ctx.moveTo(x + r, y);
        ctx.ellipse(x, y, r, r * 0.74, 0, 0, TAU);
      }
      ctx.fill();
    }

    interface Event { u: number; row: number; kind: number; serial: number }
    const events: Event[] = [];
    const step = 2.3;
    for (const row of rows) {
      const shift = offU + wrap(row, 2) * step * 0.5;
      for (let col = Math.floor((-halfU - shift - 1.4) / step); col * step + shift < halfU + 1.6; col++) {
        const [move, stay] = rolls(wayAt(row, col), 2);
        const serial = col + row * 3;
        if (stay <= traffic) events.push({ u: col * step + shift + (move - 0.5) * 0.4, row, kind: wrap(serial + Math.floor(first * 8), 8), serial });
      }
    }
    // One of the sleepers is really asleep
    const naps = events.filter(({ kind }) => kind === 1).map(({ u, row }) => ({ row, i: Math.round(u / PITCH) }));

    const lift: Dot = [0, 0.055];
    for (const { u, turn } of steep) pen.at(u, 0, 1, (p) => sleepers(p, ways, -reach, reach, half, [Math.sin(turn) * 0.05, Math.cos(turn) * 0.05]), turn);
    for (const row of rows) pen.at(0, row * spacing + offV, 1, (p) => sleepers(p, ways, -halfU, halfU, half, lift, (i) => naps.some((nap) => nap.row === row && nap.i === i)));
    for (const { u, turn } of steep) pen.at(u, 0, 1, (p) => rails(p, ways, -reach, reach, gauge, [0, Math.cos(turn) * 0.05]), turn);
    for (const row of rows) pen.at(0, row * spacing + offV, 1, (p) => rails(p, ways, -halfU, halfU, gauge, lift));

    const huesAt = (n: number) => paints.map((_, i) => paints[wrap(i + n + Math.floor(hueRoll * 7), paints.length)]);
    const bodies = night ? [near(look, 10, 0.6), lerpColor(ink, pale, 0.6), near(look, 36, 0.62)] : [deep(look, near(look, 14, 0.3), 0.25), lerpColor(ink, pale, 0.08), deep(look, near(look, 26, 0.36), 0.1)];
    const loadColor = (load: Load, hues: readonly string[]): [string, string] => {
      const color = load === 'leaf' ? near(look, 130, 0.52) : load === 'crumb' || load === 'cake' || load === 'seed' ? near(look, 34, 0.68) : load === 'stick' ? near(look, 28, 0.44) : load === 'petal' ? light(look, hues[0], 0.25) : hues[0];
      return [color, distinct(color, [load === 'leaf' ? light(look, color, 0.5) : hues[1 % hues.length], pale, ink], 80)];
    };
    const antOf = (seat: readonly number[], n: number, load: Load): Ant => {
      const hues = huesAt(n);
      const [color, mark] = loadColor(load, hues);
      return { body: pick(bodies, seat[0]), load, color, mark, hat: seat[1] < 0.18 ? 'cap' : seat[1] < 0.32 ? 'bow' : seat[1] < 0.48 ? 'scarf' : seat[1] < 0.56 ? 'top' : 'none', step: seat[2] };
    };
    const shadow = (p: Pen, x: number, y: number, rx: number) => p.disc(withAlpha(ink, night ? 0.4 : 0.24), x, y, rx, rx * 0.16);

    for (const row of rows) {
      const middle = row * spacing + offV;
      // What is on the rails of this line
      for (const { u, row: own, kind, serial } of events) if (own === row) pen.at(u, middle, 1, (at) => {
        const hues = huesAt(serial);
        const mirror = wrap(row, 2) === 1;
        const seat = rolls(antAt(row, serial, 90), 3);
        const place = (x: number, y: number, size: number, draw: (p: Pen) => void, flip = mirror) => at.at(x, y, size, draw, 0, flip, 0.03);
        if (kind === 0) place(0, gauge + 0.04, 0.84, (p) => snailExpress(p, light(look, near(look, 36, 0.74), 0.2), hues[0], distinct(hues[0], [pale, ink], 90), near(look, 48, 0.84)));
        else if (kind === 1) {
          // Its bed has moved half a step, and it has a blanket and a cap
          const x = Math.round(u / PITCH) * PITCH - u;
          place(x, 0, 1, (p) => {
            p.box(ways.edge, -0.2, -half - 0.02, 0.4, half * 2 + 0.1, 0.05, 0);
            p.box(light(look, wood, 0.32), -0.18, -half, 0.36, half * 2 + 0.03, 0.05);
            clothForm(p, (c) => c.roundRect(-0.27, -half + 0.4, 0.54, half * 2 - 0.44, 0.04), 'gingham', [pale, hues[0], hues[0]], [-0.3, -half, 0.3, half], 0.14, 0.02);
            const face = distinct(wood, [ink, pale], 90);
            for (const s of [-1, 1]) {
              p.arc(face, 0.022, s * 0.08, -half + 0.2, 0.04, 0.1, Math.PI - 0.1);
              p.disc(withAlpha(near(look, 4, 0.56), 0.6), s * 0.12, -half + 0.28, 0.03, 0.024);
            }
            p.disc(face, 0, -half + 0.31, 0.02, 0.026);
            p.poly(hues[1 % hues.length], [[-0.2, -half + 0.08], [0.2, -half + 0.08], [0.32, -half - 0.24]], 0.02);
            p.box(pale, -0.22, -half + 0.03, 0.44, 0.08, 0.03, 0.02);
            p.ball(pale, 0.32, -half - 0.26, 0.06, 0.06, 0, 0.02);
            for (const [k, r] of [0.03, 0.045, 0.06].entries()) p.arc(night ? pale : ink, 0.016, -0.26 - k * 0.11, -half - 0.02 - k * 0.12, r, 0, TAU);
          }, false);
        } else if (kind === 2) {
          chamomile(at, -0.05, 0.16, 0.86, 3);
          chamomile(at, 0.42, 0.3, 0.5, 2);
          chamomile(at, -0.5, 0.26, 0.42, 1);
        } else if (kind === 3) place(0, gauge + 0.04, 0.78, (p) => caterpillar(p, [near(look, 120, 0.58), hues[0]], hues[1 % hues.length]));
        else if (kind === 4) {
          // A great leaf needs many legs, and it has to be quick
          for (const x of [-0.42, 0, 0.42]) {
            shadow(at, x, 0.3, 0.2);
            place(x, 0.3, 0.46, (p) => drawAnt(p, { ...antOf(seat, serial, 'none'), hat: 'none', step: x }));
          }
          place(0, 0.0, 1, (p) => {
            const green = near(look, 125, 0.54);
            p.blob(green, [[-0.86, 0.08], [-0.7, -0.24], [-0.2, -0.42], [0.4, -0.36], [0.94, -0.06], [0.5, 0.1], [-0.2, 0.16]], 0.024);
            p.curve(light(look, green, 0.55), 0.026, [[-1.0, 0.12], [-0.2, -0.12], [0.9, -0.06]]);
            for (const k of [-0.5, -0.16, 0.18, 0.5]) for (const s of [-1, 1]) p.line(light(look, green, 0.55), 0.016, [k, -0.08], [k + 0.16, -0.08 + s * 0.17]);
          });
        } else if (kind === 5) {
          place(-0.3, half + 0.02, 0.62, (p) => signal(p, near(look, 2, 0.5)), false);
          shadow(at, 0.3, 0.26, 0.26);
          place(0.3, 0.26, 0.62, (p) => drawAnt(p, { ...antOf(seat, serial, 'flag'), hat: 'cap' }));
        } else if (kind === 6) {
          shadow(at, 0, 0.24, 0.34);
          place(0, 0.24, 0.84, (p) => ladybird(p, near(look, 4, 0.5), hues[1 % hues.length]));
        } else {
          // Two of them balance on the rail
          for (const [i, x] of [-0.34, 0.34].entries()) place(x, -gauge, 0.5, (p) => drawAnt(p, { ...antOf(seat, serial + i, i ? 'umbrella' : 'none'), step: i * 0.4 }));
        }
      });
      // The file between this line and the next
      const way = middle + spacing / 2 + 0.2;
      const onward = wrap(row, 2) === 0;
      for (let i = Math.floor((-halfU - offU) / 0.56) - 1; i * 0.56 + offU < halfU + 0.5; i++) {
        const seat = rolls(antAt(row, i, 1), 5);
        const x = i * 0.56 + offU + (seat[4] - 0.5) * 0.08;
        const grass = rolls(stoneAt(row, i, 7), 2);
        if (grass[0] < 0.16) chamomile(pen, x + 0.2, way - 0.36, 0.34, 1 + Math.floor(grass[1] * 3));
        if (seat[3] > ants) continue;
        const load = LOADS[wrap(i * 5 + row * 3 + Math.floor(second * 12), LOADS.length)];
        shadow(pen, x, way + 0.01, 0.24);
        pen.at(x, way, 0.6, (p) => drawAnt(p, antOf(seat, i + row, load)), 0, !onward, 0.034);
      }
    }
    ctx.restore();
  },
};
