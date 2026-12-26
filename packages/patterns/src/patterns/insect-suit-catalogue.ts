import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'insectSize', label: 'Insect Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tailoring', label: 'Tailoring', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'plates', label: 'Plates', min: 4, max: 14, step: 1, defaultValue: 14 },
  granularityParam({ min: 0.75 }),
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

// ── Cloth ─────────

type Cloth = 'bands' | 'bars' | 'dots' | 'checks' | 'diamonds' | 'waves' | 'scales' | 'stars' | 'zigzag' | 'flowers' | 'fur' | 'plain';

/** A piece of patterned cloth in the shape of `trace` */
function cloth(p: Pen, kind: Cloth, base: string, figure: string, trace: (c: Ctx) => void, [x0, y0, x1, y1]: Area, step = 0.09) {
  p.form(base, trace);
  if (kind === 'plain') return;
  p.clip(trace, () => {
    const [cols, rows] = [Math.ceil((x1 - x0) / step), Math.ceil((y1 - y0) / step)];
    if (kind === 'bands') for (let j = 0; j < rows; j += 2) p.flat(figure, x0, y0 + j * step, x1 - x0, step);
    else if (kind === 'bars') for (let i = 0; i < cols; i += 2) p.flat(figure, x0 + i * step, y0, step * 0.8, y1 - y0);
    else if (kind === 'waves' || kind === 'zigzag') for (let j = 0; j <= rows; j++) {
      const points = Array.from({ length: cols * 2 + 2 }, (_, i): Dot => [x0 + (i * step) / 2, y0 + (j + (i % 2 ? 0.3 : -0.1)) * step * 1.1]);
      if (kind === 'waves') p.curve(figure, step * 0.32, points);
      else p.line(figure, step * 0.34, ...points);
    } else for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
      const [x, y] = [x0 + (i + (kind === 'checks' ? 0 : (j % 2) * 0.5)) * step, y0 + j * step];
      if (kind === 'checks') {
        if ((i + j) % 2) p.flat(figure, x, y, step * 1.02, step * 1.02);
      } else if (kind === 'dots') p.disc(figure, x, y, step * 0.29);
      else if (kind === 'diamonds') p.facet(figure, [x - step * 0.36, y], [x, y - step * 0.5], [x + step * 0.36, y], [x, y + step * 0.5]);
      else if (kind === 'scales') p.arc(figure, step * 0.16, x, y, step * 0.46, 0, Math.PI);
      else if (kind === 'fur') p.line(figure, step * 0.2, [x - step * 0.18, y - step * 0.3], [x, y + step * 0.3], [x + step * 0.2, y - step * 0.2]);
      else if (kind === 'stars') p.stroke(figure, step * 0.17, (c) => {
        for (const a of [0, Math.PI / 3, (Math.PI * 2) / 3]) {
          c.moveTo(...polar(step * 0.36, a, x, y));
          c.lineTo(...polar(-step * 0.36, a, x, y));
        }
      });
      else {
        for (let k = 0; k < 4; k++) p.disc(figure, ...polar(step * 0.22, (k / 4) * TAU, x, y), step * 0.17);
      }
    }
  });
}

/** Where to fold and where to cut */
function dotted(p: Pen, color: string, w: number, points: readonly Dot[], smooth = false) {
  p.ctx.save();
  p.ctx.setLineDash([w * 1.7, w * 1.9]);
  p.ctx.lineCap = 'butt';
  p.stroke(color, w, (c) => {
    if (smooth) traceSmooth(c, points, false);
    else points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
  });
  p.ctx.restore();
}

function arrow(p: Pen, color: string, points: readonly Dot[], w = 0.022) {
  p.curve(color, w, points);
  const [a, b] = [points[points.length - 2], points[points.length - 1]];
  const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
  p.facet(color, polar(w * 2.6, angle, ...b), polar(w * 2.4, angle + 2.2, ...b), polar(w * 2.4, angle - 2.2, ...b));
}

// ── The insects from above. The middle of the breast is at (0, 0). ─────────

interface Bug {
  skin: string;
  leg: string;
  /** Head: place, size */
  head: readonly [number, number];
  /** Breast: half the width and height */
  chest: readonly [number, number];
  /** Back: place, half the width and height */
  back: readonly [number, number, number];
  cloth: Cloth;
  base: string;
  figure: string;
  wings?: 'shells' | 'bee' | 'dragon' | 'butterfly' | 'moth' | 'fly';
  wing?: string;
  feelers: 'thin' | 'clubs' | 'combs' | 'long' | 'antlers' | 'none';
  /** Length of the legs */
  reach: number;
  shoes?: string;
  extra?: (p: Pen) => void;
}

/** Feet of the six legs, from the front to the back, on one side */
const feet = (reach: number, side: number): Dot[] => [[side * reach * 0.86, -reach * 0.62], [side * reach, 0.03], [side * reach * 0.86, reach * 0.78]];

function drawBug(p: Pen, bug: Bug) {
  const { look } = p;
  const { skin, leg, head: [hy, hr], chest: [cw, ch], back: [by, bw, bh], base, figure, reach } = bug;
  for (const side of [-1, 1]) for (const [k, foot] of feet(reach, side).entries()) {
    const root: Dot = [side * cw * 0.6, (k - 1) * ch * 0.55];
    const knee: Dot = [side * reach * 0.62, foot[1] * 0.5 + (k === 2 ? -0.0 : -0.07)];
    p.limb(leg, [root, knee, foot], [0.026, 0.022, 0.015]);
    if (bug.shoes) p.ball(bug.shoes, foot[0] + side * 0.018, foot[1], 0.042, 0.03, side * (k - 1) * 0.5);
  }
  const wing = bug.wing ?? look.pale;
  if (bug.wings === 'dragon') for (const side of [-1, 1]) for (const [y, a] of [[-0.03, -0.2], [0.06, 0.22]]) {
    const shape = (c: Ctx) => {
      c.moveTo(0, y);
      c.bezierCurveTo(...polar(0.2, side > 0 ? a - 0.35 : Math.PI - a + 0.35, 0, y), ...polar(0.46, side > 0 ? a - 0.2 : Math.PI - a + 0.2, 0, y), ...polar(0.46, side > 0 ? a : Math.PI - a, 0, y));
      c.bezierCurveTo(...polar(0.44, side > 0 ? a + 0.22 : Math.PI - a - 0.22, 0, y), ...polar(0.2, side > 0 ? a + 0.2 : Math.PI - a - 0.2, 0, y), 0, y);
    };
    p.form(wing, shape);
    p.clip(shape, () => {
      for (let k = 1; k < 6; k++) p.line(lerpColor(wing, look.ink, 0.3), 0.012, polar(k * 0.09, (side > 0 ? a : Math.PI - a) - 0.4, 0, y), polar(k * 0.09, (side > 0 ? a : Math.PI - a) + 0.4, 0, y));
    });
    p.ball(figure, ...polar(0.42, side > 0 ? a - 0.04 : Math.PI - a + 0.04, 0, y), 0.024, 0.016, 0, 0.006);
  }
  if (bug.wings === 'butterfly' || bug.wings === 'moth') for (const side of [-1, 1]) {
    const low = (c: Ctx) => traceSmooth(c, [[side * 0.03, 0.04], [side * 0.28, 0.06], [side * 0.34, 0.26], [side * 0.2, 0.38], [side * 0.06, 0.24]]);
    const high = (c: Ctx) => traceSmooth(c, bug.wings === 'moth' ? [[side * 0.03, -0.08], [side * 0.36, -0.2], [side * 0.44, -0.08], [side * 0.3, 0.12], [side * 0.05, 0.08]] : [[side * 0.03, -0.05], [side * 0.2, -0.33], [side * 0.42, -0.32], [side * 0.41, -0.06], [side * 0.2, 0.07]]);
    const box: Area = side > 0 ? [0, -0.36, 0.48, 0.42] : [-0.48, -0.36, 0, 0.42];
    cloth(p, bug.cloth, wing, figure, low, box, 0.085);
    cloth(p, bug.cloth, base, figure, high, box, 0.085);
    const [ex, ey] = bug.wings === 'moth' ? [0.31, -0.06] : [0.3, -0.18];
    p.ball(look.pale, side * ex, ey, 0.062);
    p.disc(look.ink, side * ex, ey, 0.03);
  }
  if (bug.wings === 'bee' || bug.wings === 'fly') for (const side of [-1, 1]) for (const [a, long] of [[0.15, 0.36], [0.62, 0.28]]) {
    const angle = side > 0 ? a : Math.PI - a;
    p.ball(wing, ...polar(long * 0.56, angle, 0, 0.0), long * 0.5, long * 0.23, angle);
    p.line(lerpColor(wing, look.ink, 0.3), 0.011, polar(0.08, angle), polar(long * 0.9, angle));
  }
  const back = (c: Ctx) => c.ellipse(0, by, bw, bh, 0, 0, TAU);
  cloth(p, bug.wings === 'butterfly' || bug.wings === 'moth' ? 'bands' : bug.cloth, bug.wings === 'butterfly' || bug.wings === 'moth' ? skin : base, figure, back, [-bw, by - bh, bw, by + bh], bug.wings === 'shells' ? 0.1 : 0.075);
  if (bug.wings === 'shells') p.line(look.ink, 0.016, [0, by - bh], [0, by + bh]);
  p.ball(skin, 0, 0, cw, ch);
  // Head with a friendly face
  if (bug.feelers !== 'none') for (const side of [-1, 1]) {
    const tip: Dot = bug.feelers === 'long' ? [side * 0.3, hy - 0.34] : bug.feelers === 'antlers' ? [side * 0.1, hy - hr - 0.2] : [side * (hr + 0.08), hy - hr - 0.12];
    if (bug.feelers === 'antlers') {
      p.limb(leg, [[side * hr * 0.6, hy - hr * 0.6], [side * (hr + 0.08), hy - hr - 0.08], [side * 0.04, hy - hr - 0.2]], [0.036, 0.034, 0.012]);
      p.limb(leg, [[side * (hr + 0.06), hy - hr - 0.08], [side * 0.05, hy - hr - 0.08]], [0.022, 0.01]);
    } else {
      p.curve(leg, 0.017, [[side * hr * 0.5, hy - hr * 0.8], [side * (hr * 0.7 + 0.01), (hy - hr + tip[1]) / 2], tip]);
      if (bug.feelers === 'clubs') p.ball(figure, ...tip, 0.028);
      if (bug.feelers === 'combs') for (let k = 0; k < 4; k++) {
        const [x, y] = between([side * hr * 0.6, hy - hr], tip, 0.3 + k * 0.22);
        p.line(leg, 0.013, [x - 0.03, y - 0.012], [x + 0.03, y + 0.012]);
      }
    }
  }
  p.ball(skin, 0, hy, hr, hr * 0.92);
  for (const side of [-1, 1]) {
    p.ball(look.pale, side * hr * 0.52, hy - hr * 0.12, hr * 0.34, hr * 0.38, 0, 0.007);
    p.disc(look.ink, side * hr * 0.46, hy - hr * 0.06, hr * 0.17, hr * 0.2);
  }
  p.arc(distinct(skin, [look.ink, look.pale], 90), 0.013, 0, hy + hr * 0.22, hr * 0.34, 0.2 * Math.PI, 0.8 * Math.PI);
  bug.extra?.(p);
}

// ── The clothes, opened up and laid flat ─────────

/** A coat with six sleeves. The neck is at the top. */
function sixSleeves(p: Pen, kind: Cloth, base: string, figure: string, trim: string, marks: string, long = 0.3) {
  const angles = [-0.5, 0.06, 0.62];
  for (const side of [-1, 1]) for (const [k, a] of angles.entries()) {
    const root: Dot = [side * 0.1, -0.13 + k * 0.13];
    const angle = side > 0 ? a : Math.PI - a;
    const [n, tip] = [angle + Math.PI / 2, polar(long, angle, ...root)];
    const [r0, r1, t0, t1] = [polar(0.068, n, ...root), polar(-0.068, n, ...root), polar(0.05, n, ...tip), polar(-0.05, n, ...tip)];
    const [x0, x1] = [Math.min(root[0], tip[0]) - 0.08, Math.max(root[0], tip[0]) + 0.08];
    const [y0, y1] = [Math.min(root[1], tip[1]) - 0.09, Math.max(root[1], tip[1]) + 0.09];
    cloth(p, kind, base, figure, (c) => {
      c.moveTo(...r0);
      c.lineTo(...t0);
      c.lineTo(...t1);
      c.lineTo(...r1);
      c.closePath();
    }, [x0, y0, x1, y1], 0.075);
    const inner = polar(long * 0.84, angle, ...root);
    p.poly(trim, [polar(0.054, n, ...inner), t0, t1, polar(-0.054, n, ...inner)]);
  }
  const body = (c: Ctx) => {
    c.moveTo(-0.07, -0.24);
    c.quadraticCurveTo(0, -0.17, 0.07, -0.24);
    c.lineTo(0.15, -0.18);
    c.quadraticCurveTo(0.12, 0.06, 0.2, 0.33);
    c.quadraticCurveTo(0, 0.4, -0.2, 0.33);
    c.quadraticCurveTo(-0.12, 0.06, -0.15, -0.18);
    c.closePath();
  };
  cloth(p, kind, base, figure, body, [-0.22, -0.26, 0.22, 0.4], 0.075);
  dotted(p, marks, 0.02, [[0, -0.2], [0, 0.36]]);
  for (const side of [-1, 1]) p.poly(trim, [[side * 0.075, -0.25], [side * 0.012, -0.17], [side * 0.07, -0.09], [side * 0.14, -0.19]]);
  for (let k = 0; k < 4; k++) p.ball(trim, 0.045, -0.06 + k * 0.1, 0.021);
}

/** Trousers with six legs */
function sixTrousers(p: Pen, kind: Cloth, base: string, figure: string, trim: string, marks: string) {
  for (let k = 0; k < 6; k++) {
    const x = (k - 2.5) * 0.115;
    const lean = (k - 2.5) * 0.034;
    const [a, b] = [x - 0.052, x + 0.052];
    cloth(p, kind, base, figure, (c) => {
      c.moveTo(a, -0.1);
      c.lineTo(b, -0.1);
      c.lineTo(b + lean + 0.006, 0.3);
      c.lineTo(a + lean - 0.006, 0.3);
      c.closePath();
    }, [x - 0.2, -0.12, x + 0.2, 0.32], 0.07);
    p.poly(trim, [[a + lean - 0.012, 0.27], [b + lean + 0.012, 0.27], [b + lean + 0.012, 0.32], [a + lean - 0.012, 0.32]]);
  }
  cloth(p, kind, base, figure, (c) => c.rect(-0.345, -0.18, 0.69, 0.1), [-0.36, -0.2, 0.36, -0.08], 0.07);
  p.box(trim, -0.36, -0.235, 0.72, 0.065, 0.01);
  p.ball(marks, 0, -0.2, 0.022);
  for (const side of [-1, 1]) p.curve(trim, 0.03, [[side * 0.2, -0.2], [side * 0.1, -0.36], [side * -0.12, -0.42]]);
}

/** Two halves of a cape */
function wingCape(p: Pen, kind: Cloth, base: string, figure: string, trim: string, marks: string) {
  for (const side of [-1, 1]) {
    cloth(p, kind, base, figure, (c) => {
      c.moveTo(side * 0.03, -0.26);
      c.bezierCurveTo(side * 0.36, -0.3, side * 0.44, 0.12, side * 0.16, 0.34);
      c.quadraticCurveTo(side * 0.05, 0.1, side * 0.03, -0.26);
    }, side > 0 ? [0, -0.32, 0.42, 0.38] : [-0.42, -0.32, 0, 0.38], 0.11);
    dotted(p, marks, 0.018, [[side * 0.13, -0.22], [side * 0.2, 0.0], [side * 0.15, 0.24]], true);
    p.curve(trim, 0.03, [[side * 0.04, -0.26], [side * 0.1, -0.33], [side * 0.04, -0.4]]);
  }
  p.ball(trim, 0, -0.27, 0.04);
}

/** A wide gown for wings */
function wingGown(p: Pen, kind: Cloth, base: string, figure: string, trim: string, marks: string) {
  // On a hanger
  p.curve(p.look.ink, 0.02, [[0, -0.3], [0, -0.36], [0.045, -0.39], [0.03, -0.43], [-0.015, -0.42]]);
  cloth(p, kind, base, figure, (c) => {
    c.moveTo(-0.06, -0.28);
    c.lineTo(0.06, -0.28);
    c.quadraticCurveTo(0.24, -0.26, 0.42, -0.14);
    c.lineTo(0.36, 0.02);
    c.quadraticCurveTo(0.22, -0.02, 0.14, 0.0);
    c.quadraticCurveTo(0.16, 0.14, 0.3, 0.3);
    for (let k = 0; k < 6; k++) c.quadraticCurveTo(0.25 - k * 0.1, 0.38, 0.2 - k * 0.1, 0.31);
    c.quadraticCurveTo(-0.16, 0.14, -0.14, 0.0);
    c.quadraticCurveTo(-0.22, -0.02, -0.36, 0.02);
    c.lineTo(-0.42, -0.14);
    c.quadraticCurveTo(-0.24, -0.26, -0.06, -0.28);
  }, [-0.44, -0.3, 0.44, 0.4], 0.095);
  p.limb(trim, [[-0.14, 0.0], [0, 0.02], [0.14, 0.0]], [0.028, 0.028, 0.028]);
  p.limb(trim, [[-0.075, -0.27], [0, -0.23], [0.075, -0.27]], [0.026, 0.03, 0.026]);
  for (const side of [-1, 1]) dotted(p, marks, 0.018, [[side * 0.08, 0.04], [side * 0.16, 0.3]]);
}

/** Six boots in a row, and stockings */
function sixBoots(p: Pen, base: string, trim: string, figure: string) {
  for (let k = 0; k < 6; k++) {
    const [x, y] = [-0.26 + (k % 3) * 0.24, k < 3 ? -0.08 : 0.25];
    cloth(p, 'bands', trim, figure, (c) => c.rect(x - 0.036, y - 0.24, 0.072, 0.16), [x - 0.05, y - 0.25, x + 0.05, y - 0.06], 0.045);
    p.form(base, (c) => {
      c.moveTo(x - 0.05, y - 0.13);
      c.lineTo(x + 0.05, y - 0.13);
      c.lineTo(x + 0.05, y - 0.045);
      c.quadraticCurveTo(x + 0.13, y - 0.04, x + 0.12, y);
      c.lineTo(x - 0.05, y);
      c.closePath();
    });
    p.flat(p.look.ink, x - 0.052, y - 0.008, 0.176, 0.02, 0.006);
  }
}

/** A tailor: a beetle that stands upright. The feet are on (0, 0). */
function tailor(p: Pen, shell: string, dots: string, gold: string, task: number) {
  const { look } = p;
  for (const side of [-1, 1]) p.limb(look.ink, [[side * 0.05, -0.1], [side * 0.07, -0.01], [side * 0.11, -0.005]], [0.018, 0.016, 0.014]);
  p.limb(look.ink, [[-0.1, -0.24], [-0.19, -0.18], [-0.13, -0.12]], [0.017, 0.015, 0.012]);
  p.form(shell, (c) => {
    c.moveTo(0, -0.34);
    c.bezierCurveTo(0.17, -0.34, 0.17, -0.06, 0, -0.05);
    c.bezierCurveTo(-0.17, -0.06, -0.17, -0.34, 0, -0.34);
  });
  p.disc(look.pale, 0.02, -0.2, 0.066, 0.11);
  for (const [x, y] of [[-0.09, -0.26], [-0.1, -0.16], [0.105, -0.25], [0.1, -0.15]]) p.disc(dots, x, y, 0.017);
  // The tape hangs around the neck
  p.curve(look.ink, 0.045, [[-0.05, -0.13], [-0.06, -0.3], [0.05, -0.31], [0.06, -0.1]]);
  p.curve(gold, 0.028, [[-0.05, -0.13], [-0.06, -0.3], [0.05, -0.31], [0.06, -0.1]]);
  p.ball(lerpColor(look.ink, look.pale, 0.2), 0, -0.4, 0.085, 0.078);
  for (const side of [-1, 1]) {
    p.curve(look.ink, 0.014, [[side * 0.04, -0.46], [side * 0.07, -0.53], [side * 0.12, -0.54]]);
    p.ball(look.pale, side * 0.036, -0.41, 0.03, 0.032, 0, 0.006);
    p.disc(look.ink, side * 0.036 + 0.008, -0.405, 0.014);
  }
  const hand: Dot = [0.22, -0.3];
  p.limb(look.ink, [[0.1, -0.24], [0.17, -0.22], hand], [0.017, 0.015, 0.013]);
  if (task === 0) {
    // Scissors
    for (const side of [-1, 1]) {
      p.line(look.ink, 0.03, hand, [hand[0] + 0.13, hand[1] - 0.05 + side * 0.035]);
      p.line(look.pale, 0.014, hand, [hand[0] + 0.13, hand[1] - 0.05 + side * 0.035]);
      p.arc(gold, 0.014, hand[0] - 0.03, hand[1] + side * 0.028, 0.024, 0, TAU);
    }
  } else if (task === 1) {
    // Pins on a cushion
    p.ball(gold, hand[0] + 0.03, hand[1] - 0.02, 0.05, 0.034);
    for (const dx of [-0.02, 0.01, 0.045]) {
      p.line(look.ink, 0.009, [hand[0] + 0.02 + dx, hand[1] - 0.04], [hand[0] + 0.015 + dx * 1.5, hand[1] - 0.1]);
      p.disc(dots, hand[0] + 0.015 + dx * 1.5, hand[1] - 0.105, 0.014);
    }
  } else {
    // A long tape
    const tape: Dot[] = [hand, [hand[0] + 0.1, hand[1] - 0.08], [hand[0] + 0.2, hand[1] + 0.02], [hand[0] + 0.32, hand[1] - 0.06]];
    p.curve(look.ink, 0.05, tape);
    p.curve(gold, 0.032, tape);
    for (let k = 1; k < 7; k++) {
      const [x, y] = between(tape[Math.floor(k / 2.4)], tape[Math.floor(k / 2.4) + 1], (k / 2.4) % 1);
      p.line(look.ink, 0.008, [x, y - 0.012], [x, y + 0.01]);
    }
  }
}

// scheme-mode: semantic
export const insectSuitCatalogue: PatternGenerator = {
  name: 'insect-suit-catalogue',
  displayName: 'Insect Suit Catalogue',
  description:
    'A catalogue of insects and what they wear. The beetle in armour comes in three sizes, the bee takes stripes again, the earwig brings its trousers back, the stick insect models an invisible suit, and dotted lines show where the six arms go.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const insectSize = getParam(options, paramDefs, 'insectSize');
    const tailoring = getParam(options, paramDefs, 'tailoring');
    const plates = Math.round(getParam(options, paramDefs, 'plates'));
    const { pen, look, halfX, halfY } = openStage(ctx, options, getParam(options, paramDefs, 'granularity'), 0.43, 122, 0.0105);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, first, firstPaper] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);

    const [wide, high] = [1.5, 1.06];
    const [offX, offY] = [(slideX - 0.5) * wide, (slideY - 0.5) * high * 0.5];
    const grey = (level: number) => lerpColor(ink, pale, level);
    const tone = (at: number, level: number, flat: number) => (single ? grey(flat) : near(look, at, level));
    const red = tone(8, 0.52, 0.4);
    const gold = tone(44, 0.74, 0.84);
    const blue = tone(212, 0.44, 0.34);
    const green = tone(130, 0.46, 0.5);
    const pink = tone(338, 0.7, 0.76);
    const brown = single ? grey(0.3) : lerpColor(near(look, 26, 0.42), ink, 0.25);
    const wall = single ? grey(night ? 0.12 : 0.66) : night ? lerpColor(ink, blue, 0.2) : lerpColor(toned(look, near(look, 175, 0.5), 0.5), pale, 0.1);
    const papers = [44, 200, 340, 120].map((at, k) => (single ? grey(night ? 0.24 + k * 0.03 : 0.98 - k * 0.03) : night ? lerpColor(toned(look, near(look, at, 0.5), 0.3), ink, 0.2) : lerpColor(pale, near(look, at, 0.74), 0.14 + (k % 2) * 0.1)));
    /** Black legs would get lost on dark paper */
    const dark = night ? grey(0.6) : ink;
    const marks = single ? (night ? pale : ink) : night ? gold : red;

    type Plate = (p: Pen) => void;
    const show = (p: Pen, bug: Bug, x: number, y: number, size: number, turn = 0) => p.at(x, y, size * insectSize, (q) => drawBug(q, bug), turn, false, 0.0105 / size);
    const lay = (p: Pen, x: number, y: number, size: number, draw: (q: Pen) => void, turn = 0) => p.at(x, y, size, draw, turn, false, 0.0105 / size);
    /** Dotted lines from the feet of an insect to the sleeves of its coat */
    const lead = (p: Pen, x: number, y: number, size: number, reach: number, tx: number, ty: number) => {
      for (const [k, [fx, fy]] of feet(reach, 1).entries()) dotted(p, marks, 0.017, [[x + fx * size * insectSize + 0.02, y + fy * size * insectSize], [tx, ty + (k - 1) * 0.17]]);
    };
    const pair = (bug: Bug, garment: (q: Pen) => void, lines = true, size = 0.9, wear = 0.8): Plate => (p) => {
      if (lines) lead(p, -0.35, -0.01, size, bug.reach, 0.36 - wear * 0.4, -0.04);
      show(p, bug, -0.35, -0.01, size);
      lay(p, 0.34, -0.03, wear, garment);
    };

    const armour: Bug = { skin: brown, leg: dark, head: [-0.2, 0.085], chest: [0.13, 0.1], back: [0.2, 0.17, 0.2], cloth: 'scales', base: blue, figure: lerpColor(blue, pale, 0.5), wings: 'shells', feelers: 'antlers', reach: 0.29, extra: (p) => {
      p.form(lerpColor(blue, pale, 0.3), (c) => {
        c.moveTo(-0.14, 0.03);
        c.quadraticCurveTo(-0.15, -0.1, 0, -0.1);
        c.quadraticCurveTo(0.15, -0.1, 0.14, 0.03);
        c.quadraticCurveTo(0, 0.09, -0.14, 0.03);
      });
      for (const x of [-0.08, 0, 0.08]) p.disc(gold, x, -0.02, 0.018);
    } };
    const bee: Bug = { skin: brown, leg: dark, head: [-0.2, 0.1], chest: [0.12, 0.11], back: [0.22, 0.14, 0.21], cloth: 'bands', base: gold, figure: ink, wings: 'bee', wing: lerpColor(pale, blue, 0.2), feelers: 'clubs', reach: 0.31 };
    const earwig: Bug = { skin: brown, leg: brown, head: [-0.22, 0.085], chest: [0.095, 0.11], back: [0.18, 0.09, 0.2], cloth: 'bands', base: red, figure: lerpColor(red, ink, 0.4), feelers: 'thin', reach: 0.28, extra: (p) => {
      for (const side of [-1, 1]) p.limb(ink, [[side * 0.04, 0.35], [side * 0.12, 0.42], [side * 0.03, 0.51]], [0.022, 0.02, 0.01]);
    } };
    const lady: Bug = { skin: lerpColor(ink, pale, 0.14), leg: dark, head: [-0.17, 0.09], chest: [0.13, 0.09], back: [0.14, 0.23, 0.22], cloth: 'dots', base: red, figure: ink, wings: 'shells', feelers: 'clubs', reach: 0.33 };
    const butterfly: Bug = { skin: brown, leg: dark, head: [-0.17, 0.08], chest: [0.055, 0.1], back: [0.18, 0.05, 0.16], cloth: 'diamonds', base: pink, figure: gold, wings: 'butterfly', wing: blue, feelers: 'clubs', reach: 0.24 };
    const moth: Bug = { skin: lerpColor(pale, brown, 0.3), leg: brown, head: [-0.18, 0.085], chest: [0.09, 0.11], back: [0.18, 0.07, 0.17], cloth: 'zigzag', base: lerpColor(brown, pale, 0.44), figure: brown, wings: 'moth', wing: lerpColor(brown, pale, 0.66), feelers: 'combs', reach: 0.26 };
    const dragon: Bug = { skin: green, leg: dark, head: [-0.19, 0.095], chest: [0.08, 0.11], back: [0.32, 0.045, 0.26], cloth: 'bands', base: green, figure: blue, wings: 'dragon', wing: lerpColor(pale, blue, 0.24), feelers: 'none', reach: 0.24 };
    const hopper: Bug = { skin: green, leg: lerpColor(green, ink, 0.3), head: [-0.2, 0.09], chest: [0.09, 0.12], back: [0.22, 0.085, 0.23], cloth: 'bars', base: lerpColor(green, pale, 0.3), figure: green, wings: 'shells', feelers: 'long', reach: 0.34, shoes: red };
    const ant: Bug = { skin: red, leg: lerpColor(red, ink, 0.4), head: [-0.2, 0.11], chest: [0.07, 0.1], back: [0.24, 0.13, 0.15], cloth: 'plain', base: red, figure: ink, feelers: 'thin', reach: 0.32 };
    const fly: Bug = { skin: lerpColor(blue, ink, 0.4), leg: dark, head: [-0.18, 0.11], chest: [0.12, 0.11], back: [0.18, 0.12, 0.15], cloth: 'stars', base: lerpColor(blue, ink, 0.2), figure: gold, wings: 'fly', wing: lerpColor(pale, pink, 0.2), feelers: 'none', reach: 0.3, extra: (p) => {
      // Dark glasses
      for (const side of [-1, 1]) p.ball(red, side * 0.06, -0.2, 0.056, 0.05);
      p.line(ink, 0.018, [-0.02, -0.2], [0.02, -0.2]);
      for (const side of [-1, 1]) p.line(pale, 0.012, [side * 0.06 - 0.02, -0.2], [side * 0.06 + 0.005, -0.225]);
    } };
    const strider: Bug = { skin: lerpColor(blue, pale, 0.2), leg: dark, head: [-0.18, 0.075], chest: [0.06, 0.12], back: [0.17, 0.055, 0.17], cloth: 'waves', base: blue, figure: pale, feelers: 'thin', reach: 0.42, shoes: red };
    const longhorn: Bug = { skin: lerpColor(ink, pale, night ? 0.3 : 0.06), leg: dark, head: [-0.18, 0.08], chest: [0.1, 0.09], back: [0.18, 0.13, 0.23], cloth: 'flowers', base: pale, figure: red, wings: 'shells', feelers: 'long', reach: 0.31 };

    const shown: readonly Plate[] = [
      // Armour in three sizes
      (p) => {
        for (const [x, y, size] of [[-0.5, 0.15, 0.44], [-0.15, 0.07, 0.66], [0.33, -0.01, 0.9]] as const) {
          show(p, armour, x, y, size);
          const w = size * 0.3;
          p.line(marks, 0.016, [x - w, 0.41], [x + w, 0.41]);
          for (const side of [-1, 1]) p.line(marks, 0.016, [x + side * w, 0.385], [x + side * w, 0.435]);
        }
      },
      pair(bee, (q) => sixSleeves(q, 'bands', gold, ink, pale, marks)),
      (p) => {
        // The trousers go back
        show(p, earwig, -0.38, -0.04, 0.86, -0.12);
        lay(p, 0.26, 0.04, 0.88, (q) => sixTrousers(q, 'checks', green, lerpColor(green, pale, 0.5), gold, marks));
        arrow(p, marks, [[0.0, -0.36], [-0.12, -0.4], [-0.22, -0.34]]);
      },
      (p) => {
        // The suit is there, but nobody sees it
        const stick = single ? grey(night ? 0.7 : 0.36) : lerpColor(green, brown, 0.45);
        p.at(-0.02, 0.0, insectSize, (q) => {
          for (const [x, side, dx] of [[-0.24, -1, -0.16], [-0.24, 1, -0.16], [0.02, -1, 0.02], [0.02, 1, 0.02], [0.22, -1, 0.2], [0.22, 1, 0.2]] as const) q.limb(stick, [[x, 0], [x + dx * 0.6, side * 0.15], [x + dx, side * 0.33]], [0.02, 0.017, 0.014]);
          q.limb(stick, [[-0.36, 0.0], [0, 0.01], [0.52, -0.02]], [0.036, 0.038, 0.016]);
          for (const x of [-0.18, -0.02, 0.14, 0.3]) q.line(lerpColor(stick, ink, 0.4), 0.014, [x, -0.03], [x + 0.012, 0.035]);
          for (const side of [-1, 1]) q.curve(ink, 0.014, [[-0.42, side * 0.03], [-0.5, side * 0.1], [-0.58, side * 0.1]]);
          q.ball(stick, -0.4, 0, 0.08, 0.07);
          for (const side of [-1, 1]) {
            q.ball(pale, -0.42 + side * 0.026, -0.018, 0.025, 0.028, 0, 0.006);
            q.disc(ink, -0.425 + side * 0.026, -0.014, 0.012);
          }
          q.arc(ink, 0.011, -0.42, 0.012, 0.028, 0.2 * Math.PI, 0.8 * Math.PI);
          const line = (points: readonly Dot[]) => dotted(q, marks, 0.02, points);
          line([[-0.3, -0.09], [-0.36, -0.33], [-0.46, -0.31], [-0.4, -0.09]]);
          line([[-0.3, 0.09], [-0.36, 0.33], [-0.46, 0.31], [-0.4, 0.09]]);
          for (const side of [-1, 1]) {
            line([[-0.3, side * 0.09], [-0.04, side * 0.11], [-0.03, side * 0.35], [0.09, side * 0.35], [0.08, side * 0.11], [0.24, side * 0.1], [0.36, side * 0.34], [0.46, side * 0.3], [0.36, side * 0.08], [0.56, side * 0.06]]);
          }
          line([[0.56, -0.06], [0.56, 0.06]]);
          for (const x of [-0.2, 0.02, 0.24, 0.42]) {
            q.arc(marks, 0.012, x, 0.0, 0.022, 0, TAU);
          }
        });
      },
      pair(lady, (q) => wingCape(q, 'dots', red, ink, gold, pale), false, 0.9, 0.84),
      pair(butterfly, (q) => wingGown(q, 'diamonds', pink, gold, blue, marks), false, 0.76, 0.72),
      pair(dragon, (q) => sixSleeves(q, 'waves', lerpColor(blue, pale, 0.3), pale, green, marks), true, 0.7),
      pair(hopper, (q) => sixSleeves(q, 'bars', green, lerpColor(green, pale, 0.4), red, marks), true, 0.84),
      pair(moth, (q) => wingGown(q, 'fur', lerpColor(brown, pale, 0.5), brown, pale, marks), false, 0.76, 0.72),
      pair(strider, (q) => sixBoots(q, red, pale, blue), true, 0.68, 0.9),
      pair(ant, (q) => sixSleeves(q, 'checks', pale, red, ink, marks, 0.19), true, 0.9, 0.92),
      pair(fly, (q) => sixSleeves(q, 'stars', lerpColor(blue, ink, 0.3), gold, pink, marks)),
      (p) => {
        // A long pullover, still on the needles
        const tint = [red, gold, green, pink, blue];
        for (let k = 9; k >= 0; k--) {
          const [x, y] = [-0.46 + k * 0.098, 0.1 - Math.abs(Math.sin(k * 0.62)) * 0.16];
          for (const dx of [-0.02, 0.03]) p.limb(ink, [[x + dx, y + 0.06], [x + dx, y + 0.15]], [0.014, 0.013]);
          for (const dx of [-0.02, 0.03]) p.ball(red, x + dx - 0.008, y + 0.155, 0.024, 0.017);
          cloth(p, (['bands', 'dots', 'zigzag', 'checks', 'flowers'] as const)[k % 5], tint[k % 5], distinct(tint[k % 5], [pale, ink], 80), (c) => c.ellipse(x, y, 0.082, 0.098, 0, 0, TAU), [x - 0.09, y - 0.1, x + 0.09, y + 0.1], 0.06);
        }
        const [hx, hy] = [-0.5, 0.06];
        for (const side of [-1, 1]) p.curve(ink, 0.015, [[hx + side * 0.04, hy - 0.08], [hx + side * 0.07, hy - 0.17], [hx + side * 0.12, hy - 0.18]]);
        p.ball(green, hx, hy, 0.105, 0.1);
        for (const side of [-1, 1]) {
          p.ball(pale, hx + side * 0.045, hy - 0.015, 0.03, 0.034, 0, 0.006);
          p.disc(ink, hx + side * 0.045 - 0.006, hy - 0.01, 0.015);
        }
        p.arc(ink, 0.013, hx, hy + 0.022, 0.034, 0.2 * Math.PI, 0.8 * Math.PI);
        dotted(p, marks, 0.02, [[-0.4, 0.33], [-0.2, 0.36], [0.2, 0.36], [0.48, 0.33]], true);
        for (const side of [-1, 1]) {
          p.line(ink, 0.036, [0.42 - side * 0.13, -0.06], [0.42 + side * 0.13, -0.38]);
          p.line(gold, 0.02, [0.42 - side * 0.13, -0.06], [0.42 + side * 0.13, -0.38]);
          p.ball(red, 0.42 + side * 0.135, -0.39, 0.03);
        }
        p.ball(pink, 0.0, -0.3, 0.09);
        for (const k of [0, 1, 2]) p.arc(lerpColor(pink, ink, 0.4), 0.012, 0.03 - k * 0.02, -0.3 + k * 0.012, 0.055, 0.6 + k * 0.5, 2.6 + k * 0.5);
        p.curve(pink, 0.02, [[0.08, -0.28], [0.2, -0.22], [0.3, -0.3], [0.38, -0.2]]);
      },
      pair(longhorn, (q) => wingCape(q, 'flowers', pale, red, ink, marks), false, 0.9, 0.84),
    ];

    pen.flat(wall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let row = Math.floor((-halfY - offY) / high) - 1; row <= Math.ceil((halfY - offY) / high) + 1; row++) {
      const shift = offX + wrap(row, 2) * wide * 0.5;
      const cy = offY + row * high;
      if (cy - high > halfY || cy + high < -halfY) continue;
      for (let col = Math.floor((-halfX - shift) / wide) - 1; col <= Math.ceil((halfX - shift) / wide) + 1; col++) {
        const own = rolls(cellAt(row, col), 8);
        const paper = papers[wrap(col + row * 2 + Math.floor(firstPaper * 4), 4)];
        pen.at(shift + col * wide, cy, 1, (p) => {
          const [w, h] = [wide / 2 - 0.035, high / 2 - 0.035];
          p.box(brown, -w, -h, w * 2, h * 2, 0.015);
          p.box(paper, -w + 0.035, -h + 0.035, w * 2 - 0.07, h * 2 - 0.07, 0.008);
          const frame = lerpColor(paper, night ? pale : ink, 0.42);
          p.stroke(frame, 0.01, (c) => c.rect(-w + 0.06, -h + 0.06, w * 2 - 0.12, h * 2 - 0.12));
          shown[wrap(col + row * 5 + Math.floor(first * plates), plates)](p);
          // Buttons to match, on a small card
          if (own[0] < tailoring * 0.7) for (let k = 0; k < 3; k++) {
            const x = -w + 0.13 + k * 0.085;
            p.ball([gold, red, blue][wrap(k + col, 3)], x, -h + 0.13, 0.031);
            for (const dx of [-0.009, 0.009]) p.disc(ink, x + dx, -h + 0.13, 0.006);
          }
          if (own[1] < tailoring) {
            const right = own[2] < 0.5;
            p.at(right ? w - 0.13 : 0.13 - w, h - 0.065, 0.46, (q) => tailor(q, [red, blue, green][wrap(col + row, 3)], [ink, gold, pale][wrap(col + row, 3)], gold, wrap(col + row * 2, 3)), 0, right, 0.022);
          }
        });
      }
    }
    ctx.restore();
  },
};
