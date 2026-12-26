import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'waveSize', label: 'Wave Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'kettleKinds', label: 'Kettle Kinds', min: 1, max: 9, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'surfers', label: 'Surfers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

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
  limb(color: string | CanvasGradient, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string | CanvasGradient, more: number) => {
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
    if (rim > 0) paint(typeof color === 'string' ? deep(look, color, 0.72) : look.ink, Math.max(rim, 1.2 / pixel) / 2);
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

// ── Animals ─────────

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}/** How bright a colour is between ink (0) and pale (1) */

/** The numbers 0 to `count` in a mixed order, so that neighbours in a row never repeat */
function deckOf(rand: Rand, count: number): number[] {
  const own = rolls(rand, count);
  return Array.from({ length: count }, (_, i) => i).sort((a, b) => own[a] - own[b]);
}
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

/** Like `near`, but clear instead of milky: the hue keeps its strength when it gets lighter */
function vivid(look: Look, hue: number, level: number, most = 54): string {
  if (look.single) return toned(look, look.brights[0], level);
  const { h, s } = rgbToHsl(...hexToRgb(nearestHue(look.brights, hue)));
  return rgbToHex(...hslToRgb(h, Math.min(s, most), 8 + level * 86));
}

// ── Ornament ─────────

type Print = 'plain' | 'stripes' | 'bars' | 'checks' | 'dots' | 'zigzag' | 'diamonds' | 'waves' | 'scales' | 'stars' | 'flowers' | 'tartan' | 'crosses' | 'rings';

const starTrace = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) {
    const [px, py] = polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y);
    if (i) c.lineTo(px, py);
    else c.moveTo(px, py);
  }
  c.closePath();
};

/** Fills an area with ornament in one colour. Clip it first. The parts never get finer than some pixels. */
function printArea(pen: Pen, print: Print, [x0, y0, x1, y1]: Area, color: string, size: number, second = color) {
  if (print === 'plain') return;
  const { ctx, pixel } = pen;
  const g = Math.max(size, 6 / pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / g) + 1, Math.ceil((y1 - y0) / g) + 1];
  if (cols * rows > 6000) return;
  const each = (draw: (x: number, y: number, i: number, j: number) => void, fill = color) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) draw(x0 + (i + 0.5) * g, y0 + (j + 0.5) * g, i, j);
    ctx.fill();
  };
  const lines = (width: number, trace: (x: number, y: number, i: number) => void, upright: boolean, tone = color) => pen.stroke(tone, width, () => {
    for (let i = 0; i < (upright ? cols : rows); i++) trace(x0 + (i + 0.5) * g, y0 + (i + 0.5) * g, i);
  });
  if (print === 'stripes') for (let i = 0; i < cols; i++) pen.flat(i % 2 ? second : color, x0 + (i + 0.25) * g, y0, g * 0.5, y1 - y0);
  else if (print === 'bars') for (let j = 0; j < rows; j++) pen.flat(j % 2 ? second : color, x0, y0 + (j + 0.25) * g, x1 - x0, g * 0.5);
  else if (print === 'checks') each((x, y, i, j) => { if ((i + j) % 2) ctx.rect(x - g / 2, y - g / 2, g, g); });
  else if (print === 'dots') each((x, y, i, j) => {
    const cx = x + (j % 2 ? g / 2 : 0);
    ctx.moveTo(cx + g * 0.26, y);
    ctx.arc(cx, y, g * 0.26, 0, TAU);
  });
  else if (print === 'zigzag' || print === 'waves') lines(g * 0.3, (_, y) => {
    ctx.moveTo(x0, y);
    for (let k = 1; k <= cols * 2; k++) {
      const [x, up] = [x0 + (k * g) / 2, k % 2 ? -g * 0.42 : 0];
      if (print === 'zigzag') ctx.lineTo(x, y + up);
      else ctx.quadraticCurveTo(x - g / 4, y + (k % 2 ? -g * 0.34 : g * 0.34), x, y);
    }
  }, false);
  else if (print === 'diamonds') each((x, y, _, j) => {
    const cx = x + (j % 2 ? g / 2 : 0);
    ctx.moveTo(cx, y - g * 0.5);
    ctx.lineTo(cx + g * 0.34, y);
    ctx.lineTo(cx, y + g * 0.5);
    ctx.lineTo(cx - g * 0.34, y);
    ctx.closePath();
  });
  else if (print === 'scales') pen.stroke(color, g * 0.14, () => {
    for (let j = 0; j < rows * 2; j++) for (let i = 0; i <= cols; i++) {
      const [cx, cy] = [x0 + (i + (j % 2) * 0.5) * g, y0 + (j * g) / 2];
      ctx.moveTo(cx + g / 2, cy);
      ctx.arc(cx, cy, g / 2, 0, Math.PI);
    }
  });
  else if (print === 'stars') each((x, y, _, j) => starTrace(ctx, x + (j % 2 ? g / 2 : 0), y, g * 0.42));
  else if (print === 'rings') pen.stroke(color, g * 0.15, () => {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const [cx, cy] = [x0 + (i + 0.5 + (j % 2) * 0.5) * g, y0 + (j + 0.5) * g];
      ctx.moveTo(cx + g * 0.3, cy);
      ctx.arc(cx, cy, g * 0.3, 0, TAU);
    }
  });
  else if (print === 'flowers') {
    each((x, y, _, j) => {
      const cx = x + (j % 2 ? g / 2 : 0);
      for (let k = 0; k < 5; k++) {
        const [px, py] = polar(g * 0.22, (k / 5) * TAU, cx, y);
        ctx.moveTo(px + g * 0.15, py);
        ctx.arc(px, py, g * 0.15, 0, TAU);
      }
    });
    each((x, y, _, j) => {
      const cx = x + (j % 2 ? g / 2 : 0);
      ctx.moveTo(cx + g * 0.11, y);
      ctx.arc(cx, y, g * 0.11, 0, TAU);
    }, second === color ? pen.look.pale : second);
  } else if (print === 'tartan') {
    for (let i = 0; i < cols; i++) pen.flat(withAlpha(color, 0.55), x0 + (i + 0.2) * g, y0, g * 0.42, y1 - y0);
    for (let j = 0; j < rows; j++) pen.flat(withAlpha(color, 0.55), x0, y0 + (j + 0.2) * g, x1 - x0, g * 0.42);
  } else if (print === 'crosses') pen.stroke(color, g * 0.16, () => {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const [cx, cy, r] = [x0 + (i + 0.5 + (j % 2) * 0.5) * g, y0 + (j + 0.5) * g, g * 0.22];
      ctx.moveTo(cx - r, cy - r);
      ctx.lineTo(cx + r, cy + r);
      ctx.moveTo(cx + r, cy - r);
      ctx.lineTo(cx - r, cy + r);
    }
  });
}

/** An outline with ornament inside */
function printed(pen: Pen, base: string, trace: (c: Ctx) => void, area: Area, print: Print, color: string, size: number, second = color) {
  pen.form(base, trace);
  pen.clip(trace, () => printArea(pen, print, area, color, size, second));
}

/** A place on a smooth line, `t` from 0 to 1 */
function placeOn(points: readonly Dot[], t: number): Dot {
  const spots = sampleLimb(points, [0], 14);
  const at = Math.max(0, Math.min(spots.length - 1.001, t * (spots.length - 1)));
  const [a, b] = [spots[Math.floor(at)], spots[Math.floor(at) + 1]];
  return [mix(a[0], b[0], at % 1), mix(a[1], b[1], at % 1)];
}

// ── Small animals ─────────

interface Plumage {
  body: string;
  wing: string;
  beak: string;
  belly?: string;
}

/** A bird about one long that stands on y = 0 and looks to the right */
function bird(pen: Pen, { body, wing, beak, belly }: Plumage, how: 'stand' | 'fly' | 'sit' = 'stand', mood: 'open' | 'shut' = 'open') {
  const { look } = pen;
  if (how === 'stand') for (const x of [-0.04, 0.1]) pen.line(deep(look, beak, 0.3), 0.045, [x, -0.2], [x + 0.02, 0], [x + 0.12, 0]);
  const low = how === 'sit' ? 0.14 : 0;
  pen.at(0, low, 1, (p) => {
    if (how === 'fly') p.blob(deep(look, wing, 0.2), [[-0.06, -0.52], [-0.02, -1.02], [0.16, -1.2], [0.2, -0.86], [0.16, -0.5]]);
    p.blob(wing, [[-0.3, -0.42], [-0.72, -0.44], [-0.76, -0.28], [-0.3, -0.24]]);
    const trace = (c: Ctx) => traceSmooth(c, [[-0.42, -0.34], [-0.2, -0.56], [0.1, -0.64], [0.24, -0.86], [0.46, -0.84], [0.54, -0.66], [0.42, -0.36], [0.14, -0.14], [-0.2, -0.16]]);
    p.form(body, trace);
    if (belly) p.clip(trace, () => p.disc(belly, 0.3, -0.24, 0.34, 0.24));
    p.poly(beak, [[0.5, -0.8], [0.8, -0.68], [0.5, -0.6]]);
    if (how === 'fly') p.blob(wing, [[-0.12, -0.42], [-0.42, -0.94], [-0.36, -1.2], [-0.06, -0.94], [0.14, -0.5]]);
    else p.blob(wing, [[-0.52, -0.36], [-0.2, -0.52], [0.1, -0.48], [0.08, -0.28], [-0.16, -0.22]]);
    const dark = distinct(body, [look.ink, look.pale], 95);
    if (mood === 'shut') p.arc(dark, 0.04, 0.37, -0.76, 0.06, 0.1, Math.PI - 0.1);
    else p.disc(dark, 0.37, -0.73, 0.045, 0.055);
  });
}

// ── Kettles, pots and cups. They stand on y = 0, look to the right and are about one unit high. ─────────

interface Glaze {
  look: Look;
  body: string;
  mark: string;
  second: string;
  metal: string;
  print: Print;
}

const loop = (pen: Pen, color: string, width: number, points: readonly Dot[], rim: string) => {
  pen.curve(rim, width + 0.045, points);
  pen.curve(color, width, points);
};

type Vessel = (pen: Pen, g: Glaze) => Dot;

/** Every one draws itself and says where its face is */
const VESSELS: readonly Vessel[] = [
  // A round kettle with a high handle
  (p, { look, body, mark, metal, print }) => {
    loop(p, metal, 0.07, [[-0.34, -0.62], [-0.3, -1.06], [0.24, -1.06], [0.28, -0.62]], look.ink);
    p.poly(body, [[0.32, -0.5], [0.66, -0.84], [0.76, -0.76], [0.44, -0.18]]);
    printed(p, body, (c) => {
      c.moveTo(-0.44, 0);
      c.bezierCurveTo(-0.66, -0.5, -0.36, -0.78, 0, -0.78);
      c.bezierCurveTo(0.36, -0.78, 0.66, -0.5, 0.44, 0);
      c.closePath();
    }, [-0.6, -0.26, 0.6, 0], print, mark, 0.2);
    p.box(metal, -0.24, -0.84, 0.48, 0.09, 0.04);
    p.ball(mark, 0, -0.9, 0.07);
    return [0.12, -0.44];
  },
  // A tall coffee pot
  (p, { look, body, mark, metal, print }) => {
    loop(p, metal, 0.08, [[-0.24, -0.86], [-0.58, -0.8], [-0.54, -0.36], [-0.32, -0.26]], look.ink);
    p.limb(body, [[0.22, -0.34], [0.46, -0.5], [0.52, -0.86], [0.66, -0.92]], [0.12, 0.09, 0.06, 0.045]);
    printed(p, body, (c) => {
      c.moveTo(-0.38, 0);
      c.lineTo(-0.23, -0.98);
      c.lineTo(0.23, -0.98);
      c.lineTo(0.38, 0);
      c.closePath();
    }, [-0.4, -0.32, 0.4, 0], print, mark, 0.18);
    p.poly(metal, [[-0.24, -0.98], [0, -1.2], [0.24, -0.98]]);
    p.ball(mark, 0, -1.22, 0.06);
    return [0.05, -0.64];
  },
  // A stout teapot
  (p, { look, body, mark, second, print }) => {
    loop(p, body, 0.08, [[-0.46, -0.58], [-0.86, -0.6], [-0.8, -0.18], [-0.46, -0.16]], look.ink);
    p.limb(body, [[0.44, -0.24], [0.66, -0.36], [0.7, -0.64], [0.86, -0.72]], [0.14, 0.1, 0.07, 0.06]);
    printed(p, body, (c) => c.ellipse(0, -0.36, 0.58, 0.38, 0, 0, TAU), [-0.6, -0.2, 0.6, 0.1], print, mark, 0.2);
    p.form(second, (c) => c.ellipse(0, -0.7, 0.3, 0.1, 0, Math.PI, TAU));
    p.ball(mark, 0, -0.84, 0.07);
    return [0.12, -0.44];
  },
  // A samovar
  (p, { look, body, mark, metal }) => {
    for (const s of [-1, 1]) loop(p, metal, 0.06, [[s * 0.36, -0.8], [s * 0.56, -0.86], [s * 0.54, -0.62], [s * 0.36, -0.64]], look.ink);
    p.box(metal, -0.3, -0.1, 0.6, 0.1, 0.03);
    p.box(mark, -0.16, -0.24, 0.32, 0.16);
    p.blob(body, [[-0.18, -0.2], [-0.4, -0.62], [-0.36, -0.9], [0.36, -0.9], [0.4, -0.62], [0.18, -0.2]]);
    p.box(metal, -0.24, -1.02, 0.48, 0.12, 0.03);
    p.box(mark, -0.12, -1.16, 0.24, 0.14, 0.03);
    p.limb(metal, [[0.24, -0.36], [0.5, -0.36], [0.5, -0.26]], [0.05, 0.05, 0.05]);
    return [0.04, -0.68];
  },
  // A pot with eight flat sides
  (p, { look, body, mark, metal }) => {
    loop(p, mark, 0.09, [[-0.24, -0.84], [-0.58, -0.84], [-0.56, -0.34]], look.ink);
    p.poly(body, [[0.2, -0.98], [0.46, -0.94], [0.24, -0.7]]);
    p.poly(metal, [[-0.4, 0], [-0.24, -0.46], [0.24, -0.46], [0.4, 0]]);
    for (const x of [-0.13, 0.13]) p.line(deep(look, metal, 0.24), 0.03, [x * 1.3, 0], [x, -0.44]);
    p.box(mark, -0.27, -0.52, 0.54, 0.1, 0.02);
    p.poly(body, [[-0.24, -0.52], [-0.33, -0.98], [0.33, -0.98], [0.24, -0.52]]);
    p.poly(metal, [[-0.33, -0.98], [0, -1.14], [0.33, -0.98]]);
    p.ball(mark, 0, -1.16, 0.06);
    return [0.03, -0.76];
  },
  // A cup
  (p, { look, body, mark, second, print }) => {
    loop(p, body, 0.08, [[-0.38, -0.6], [-0.7, -0.58], [-0.62, -0.24], [-0.3, -0.2]], look.ink);
    printed(p, body, (c) => {
      c.moveTo(-0.48, -0.74);
      c.lineTo(0.48, -0.74);
      c.bezierCurveTo(0.46, -0.24, 0.3, 0, 0.16, 0);
      c.lineTo(-0.16, 0);
      c.bezierCurveTo(-0.3, 0, -0.46, -0.24, -0.48, -0.74);
    }, [-0.5, -0.24, 0.5, 0], print, mark, 0.16);
    p.form(second, (c) => c.ellipse(0, -0.74, 0.48, 0.11, 0, 0, TAU));
    return [0.1, -0.46];
  },
  // A mug
  (p, { look, body, mark, second, print }) => {
    loop(p, body, 0.1, [[-0.32, -0.68], [-0.66, -0.64], [-0.64, -0.26], [-0.32, -0.2]], look.ink);
    printed(p, body, (c) => c.roundRect(-0.36, -0.86, 0.72, 0.86, 0.08), [-0.38, -0.28, 0.38, 0], print, mark, 0.18);
    p.form(second, (c) => c.ellipse(0, -0.86, 0.36, 0.09, 0, 0, TAU));
    return [0.06, -0.56];
  },
  // A jug for the milk
  (p, { look, body, mark, second }) => {
    loop(p, body, 0.07, [[-0.26, -0.86], [-0.62, -0.8], [-0.56, -0.36], [-0.36, -0.3]], look.ink);
    p.form(body, (c) => {
      c.moveTo(-0.28, -0.96);
      c.quadraticCurveTo(0.1, -0.86, 0.46, -1.06);
      c.quadraticCurveTo(0.22, -0.72, 0.4, -0.46);
      c.bezierCurveTo(0.54, -0.1, 0.3, 0, 0, 0);
      c.bezierCurveTo(-0.3, 0, -0.56, -0.1, -0.4, -0.46);
      c.quadraticCurveTo(-0.24, -0.72, -0.28, -0.96);
    });
    p.curve(mark, 0.07, [[-0.42, -0.2], [0, -0.13], [0.43, -0.2]]);
    p.disc(second, 0, -0.06, 0.06);
    return [0.04, -0.46];
  },
  // A small iron pot with knobs
  (p, { look, body, mark, metal }) => {
    loop(p, metal, 0.05, [[-0.44, -0.54], [-0.4, -1.0], [0.4, -1.0], [0.44, -0.54]], look.ink);
    p.poly(body, [[0.42, -0.42], [0.7, -0.62], [0.76, -0.52], [0.46, -0.16]]);
    p.form(body, (c) => c.roundRect(-0.54, -0.6, 1.08, 0.6, 0.24));
    for (let i = 0; i < 6; i++) p.disc(mark, -0.4 + i * 0.16, -0.12, 0.04);
    p.form(mark, (c) => c.ellipse(0, -0.6, 0.28, 0.1, 0, Math.PI, TAU));
    p.ball(metal, 0, -0.74, 0.06);
    return [0.1, -0.38];
  },
];

type Air = 'whistle' | 'glad' | 'shut' | 'scared' | 'bliss';

function vesselFace(pen: Pen, look: Look, [x, y]: Dot, air: Air, size = 1) {
  pen.at(x, y, size, (p) => {
    for (const s of [-1, 1]) {
      if (air === 'shut') p.line(look.ink, 0.045, [s * 0.13 - 0.07, -0.05 + s * 0.03], [s * 0.13 + 0.07, -0.05 - s * 0.03]);
      else if (air === 'bliss') p.arc(look.ink, 0.04, s * 0.13, -0.07, 0.06, 0.1, Math.PI - 0.1);
      else {
        p.ball(look.pale, s * 0.12, -0.05, 0.095, 0.11, 0, 0.018);
        p.disc(look.ink, s * 0.12 + 0.03, -0.04, 0.045, 0.055);
      }
    }
    if (air === 'whistle') p.ball(look.ink, 0.03, 0.12, 0.04, 0.045, 0, 0);
    else if (air === 'scared') p.curve(look.ink, 0.035, [[-0.1, 0.16], [-0.05, 0.11], [0, 0.15], [0.05, 0.11], [0.1, 0.16]]);
    else if (air === 'glad') p.form(look.ink, (c) => c.arc(0, 0.08, 0.09, 0, Math.PI), 0);
    else p.arc(look.ink, 0.035, 0, 0.06, 0.08, 0.2, Math.PI - 0.2);
  });
}

/** Boards, their upper side at y = 0, 1.9 long */
function board(pen: Pen, look: Look, kind: number, dough: string, sweet: string, metal: string) {
  if (kind === 0) {
    // A butter biscuit with teeth and holes
    pen.form(dough, (c) => {
      c.moveTo(-0.92, 0);
      for (let i = 0; i < 9; i++) c.arc(-0.82 + i * 0.205, 0, 0.1, Math.PI, TAU);
      for (let i = 0; i < 9; i++) c.arc(0.82 - i * 0.205, 0.16, 0.1, 0, Math.PI);
      c.closePath();
    });
    for (let i = 0; i < 6; i++) pen.disc(deep(look, dough, 0.4), -0.6 + i * 0.24, 0.08, 0.035);
  } else if (kind === 1) {
    // A spoon
    pen.limb(metal, [[-1.1, -0.1], [-0.5, 0.06], [0.3, 0.08]], [0.09, 0.05, 0.06]);
    pen.form(metal, (c) => c.ellipse(0.62, 0.06, 0.5, 0.15, -0.06, 0, TAU));
    pen.disc(light(look, metal, 0.5), 0.64, 0.03, 0.34, 0.06, -0.06);
  } else if (kind === 2) {
    // A round biscuit with chips
    pen.form(dough, (c) => c.ellipse(0, 0.09, 0.92, 0.17, 0, 0, TAU));
    for (const [x, y] of [[-0.6, 0.06], [-0.3, 0.16], [0.02, 0.17], [0.34, 0.15], [0.62, 0.08]] as Dot[]) pen.disc(sweet, x, y, 0.075, 0.045);
  } else if (kind === 3) {
    // A wafer with filling
    pen.box(dough, -0.94, -0.04, 1.88, 0.1, 0.02);
    pen.box(sweet, -0.9, 0.05, 1.8, 0.08);
    pen.box(dough, -0.94, 0.12, 1.88, 0.1, 0.02);
  } else {
    // A finger of sponge, dusted
    pen.form(dough, (c) => c.roundRect(-0.96, -0.05, 1.92, 0.26, 0.13));
    for (let i = 0; i < 7; i++) pen.disc(look.pale, -0.72 + i * 0.24, 0.02, 0.06, 0.035);
  }
}

/** Steam that streams back and ends in a curl */
function steam(pen: Pen, color: string, x: number, y: number, size: number, count: number) {
  pen.at(x, y, size, (p) => {
    for (let i = 0; i < count; i++) {
      const [dx, dy, long] = [i * 0.12, 0.1 - i * 0.2, 1 - Math.abs(i - 1) * 0.28];
      p.stroke(color, 0.085, (c) => {
        c.moveTo(dx + 0.1, dy + 0.06);
        c.bezierCurveTo(dx - 0.2 * long, dy - 0.2, dx - 0.42 * long, dy + 0.1, dx - 0.74 * long, dy - 0.04);
        c.bezierCurveTo(dx - 1.02 * long, dy - 0.18, dx - 0.98 * long, dy - 0.4, dx - 0.8 * long, dy - 0.32);
      });
    }
  });
}

/** One wave from the trough at x = -2.4 to the next at 2.4 */
const waveTop = (c: Ctx) => {
  c.moveTo(-2.7, 0.34);
  c.bezierCurveTo(-1.7, 0.3, -1.1, -1.42, 0.18, -1.5);
  c.bezierCurveTo(0.98, -1.54, 1.5, -1.06, 1.36, -0.56);
  c.bezierCurveTo(1.22, -0.94, 0.82, -1.02, 0.62, -0.7);
  c.bezierCurveTo(0.36, -0.24, 0.98, 0.32, 2.7, 0.34);
};
const waveTrace = (c: Ctx) => {
  waveTop(c);
  c.lineTo(2.7, 3);
  c.lineTo(-2.7, 3);
  c.closePath();
};
const crest: readonly Dot[] = [[-0.98, -0.94], [-0.62, -1.24], [-0.2, -1.46], [0.24, -1.54], [0.66, -1.46], [1.02, -1.26], [1.28, -0.98], [1.4, -0.62]];
const FOAM: readonly (readonly [number, number, number])[] = Array.from({ length: 13 }, (_, i) => {
  const [x, y] = placeOn(crest, i / 12);
  return [x, y, 0.1 + 0.13 * Math.sin(((i + 0.6) / 13.2) * Math.PI) + (i % 2) * 0.05];
});

// scheme-mode: semantic — tea and sea in the waves, foam in the light, pots in the clear colours
export const surfingTeaKettles: PatternGenerator = {
  name: 'surfing-tea-kettles',
  displayName: 'Surfing Tea Kettles',
  description:
    'Kettles ride the waves and whistle when they stand: a cup has fallen in and calls it a bath, a sugar lump should not have come, and the teapot takes the big one with closed eyes.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const waveSize = getParam(options, paramDefs, 'waveSize');
    const kettleKinds = getParam(options, paramDefs, 'kettleKinds');
    const surfers = getParam(options, paramDefs, 'surfers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.142, 29) * waveSize;
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const kinds = deckOf(forkRand(rand), VESSELS.length).filter((k) => k < kettleKinds);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.026);
    const by = (level: number) => toned(look, brights[0], level);
    const hued = (hue: number, day: number, dark: number, most: number) => (single ? by(night ? dark : day) : vivid(look, hue, night ? dark : day, most));

    const waters = [hued(200, 0.56, 0.34, 60), hued(30, 0.62, 0.42, 46), hued(180, 0.7, 0.46, 60), hued(22, 0.5, 0.34, 46)];
    const foam = single ? by(night ? 0.86 : 0.96) : lerpColor(pale, waters[0], 0.05);
    const mist = withAlpha(pale, night ? 0.72 : 0.9);
    const dough = hued(42, 0.74, 0.7, 60);
    const sweet = single ? by(0.3) : near(look, 20, 0.32);
    const metal = lerpColor(near(look, 220, 0.72), pale, 0.4);
    const paints = single ? [by(0.88), by(0.26), by(0.6)] : [near(look, 5, 0.52), near(look, 45, 0.76), pale, near(look, 330, 0.62), near(look, 150, 0.4), near(look, 215, 0.36)];
    const prints: readonly Print[] = ['dots', 'stripes', 'zigzag', 'checks', 'waves', 'diamonds', 'flowers'];

    pen.flat(waters[3], -halfX, -halfY, halfX * 2, halfY * 2);
    const [step, high] = [4.5, 1.84];
    const offY = (slideY - 0.5) * high;
    const [r0, r1] = span(halfY, offY, high, 1);
    const glazeOf = (serial: number, behind: string): Glaze => {
      const body = distinct(behind, [paints[wrap(serial, paints.length)], ...paints], 90);
      const mark = distinct(body, [paints[wrap(serial + 2, paints.length)], pale, ink], 110);
      return { look, body, mark, second: distinct(body, [paints[wrap(serial + 3, paints.length)], pale, ink], 80), metal, print: prints[wrap(serial, prints.length)] };
    };
    const limbs = (p: Pen, color: string, arms: readonly (readonly Dot[])[]) => {
      for (const points of arms) p.curve(color, 0.055, points);
    };
    const rider = (p: Pen, serial: number, behind: string, size: number, air: Air, own: number, steamy: boolean) => {
      const kind = air === 'shut' ? 2 : dealt(kinds, serial);
      if (steamy) {
        p.at(-0.04, -0.2 * size, size, (q) => steam(q, mist, kind === 5 || kind === 6 ? 0.05 : -0.1, kind === 5 ? -0.94 : -1.2, 0.86, 3));
        return;
      }
      const glaze = glazeOf(serial * 5 + kind, behind);
      board(p, look, wrap(serial, 5), dough, sweet, metal);
      p.at(-0.04, -0.2 * size, size, (q) => {
        limbs(q, ink, [[[-0.18, 0], [-0.3, 0.1], [-0.28, 0.2]], [[0.18, 0], [0.32, 0.08], [0.28, 0.2]]]);
        limbs(q, ink, own < 0.5 ? [[[-0.4, -0.4], [-0.72, -0.34], [-0.9, -0.52]]] : [[[-0.4, -0.4], [-0.66, -0.2], [-0.88, -0.24]]]);
        const at = VESSELS[kind](q, glaze);
        limbs(q, ink, own < 0.5 ? [[[0.4, -0.3], [0.7, -0.24], [0.88, -0.4]]] : [[[0.4, -0.3], [0.66, -0.4], [0.84, -0.62]]]);
        vesselFace(q, look, at, air);
      });
    };

    for (let row = r0; row <= r1 + 1; row++) {
      const y = offY + row * high;
      const water = waters[wrap(row, 4)];
      const band = light(look, water, night ? 0.16 : 0.26);
      const dark = deep(look, water, 0.2);
      const offX = (slideX - 0.5) * step - row * 0.12 * step;
      const [c0, c1] = span(halfX, offX, step);
      // Water first, then everybody on it
      for (let col = c1; col >= c0; col--) {
        const serial = col + row * 2 + Math.floor(first * 60);
        const act = wrap(serial, 5);
        const large = act === 2 ? 1.22 : 1;
        pen.at(offX + (col + 0.5) * step, y, 1, (p) => {
          const c = p.ctx;
          c.save();
          c.scale(1, large);
          p.form(water, waveTrace, 0);
          p.stroke(ink, 0.026, waveTop);
          p.clip(waveTrace, () => {
            // The hollow under the curl
            p.form(dark, (k) => {
              k.moveTo(1.36, -0.56);
              k.bezierCurveTo(1.22, -0.94, 0.82, -1.02, 0.62, -0.7);
              k.bezierCurveTo(0.36, -0.24, 0.98, 0.32, 2.7, 0.34);
              k.lineTo(2.0, 0.62);
              k.bezierCurveTo(0.6, 0.6, -0.1, 0.0, 0.26, -0.7);
              k.bezierCurveTo(0.5, -1.22, 1.24, -1.26, 1.36, -0.56);
            }, 0);
            for (const [i, d] of [0.3, 0.62, 0.94].entries()) p.stroke(i === 1 ? foam : band, i === 1 ? 0.06 : 0.12, (k) => {
              k.moveTo(-2.7, 0.4 + d);
              k.bezierCurveTo(-1.5 + d * 0.2, 0.36 + d, -1.0 + d * 0.3, -1.42 + d * 1.1, 0.1, -1.46 + d * 0.86);
              if (i === 0) k.bezierCurveTo(0.7, -1.3, 1.1, -1.12, 1.3, -0.74);
            });
          });
          // Scalloped foam along the crest
          const puff = (grow: number, color: string) => {
            p.form(color, (k) => {
              for (const [px, py, size] of FOAM) {
                const r = size + grow;
                k.moveTo(px + r, py);
                k.arc(px, py, r, 0, TAU);
              }
            }, 0);
          };
          puff(0.026, ink);
          puff(0, foam);
          for (const [i, [px, py, size]] of FOAM.entries()) if (i % 2) p.arc(band, 0.035, px, py, size * 0.55, 0.4, 3.4);
          for (const [dx, dy, r] of [[1.6, -0.86, 0.07], [1.74, -0.5, 0.05], [1.52, -1.16, 0.05], [1.18, -1.62, 0.06]]) p.disc(foam, dx, dy, r);
          c.restore();
        });
      }
      // All the steam lies behind all the faces
      for (const steamy of [true, false]) for (let col = c0; col <= c1; col++) {
        const x = offX + (col + 0.5) * step;
        const own = rolls(cellAt(col, row), 6);
        const serial = col + row * 2 + Math.floor(first * 60);
        const act = wrap(serial, 5);
        // On the back of the wave
        if (own[0] < surfers) {
          if (act === 2) pen.at(x - 0.62, y - 1.5, 1.22, (p) => rider(p, serial, water, 1.16, 'shut', own[1], steamy), -0.34);
          else pen.at(x - 0.58, y - 1.3, 0.88, (p) => rider(p, serial, water, 0.98, own[2] < 0.6 ? 'whistle' : 'glad', own[1], steamy), -0.42);
        }
        // In front of the curl
        if (own[3] >= surfers) continue;
        if (act === 0) pen.at(x + 1.95, y + 0.34, 0.98, (p) => {
          // A cup in its bath
          if (steamy) {
            steam(p, mist, 0.1, -1.1, 0.8, 2);
            return;
          }
          p.clip((c) => c.rect(-2, -3, 4, 2.98), () => p.at(0, 0.14, 1.06, (q) => {
            const at = VESSELS[5](q, glazeOf(serial * 5, water));
            vesselFace(q, look, at, 'bliss', 1.1);
            limbs(q, ink, [[[-0.44, -0.6], [-0.74, -0.8], [-0.5, -1.0]], [[0.44, -0.6], [0.74, -0.8], [0.5, -1.0]]]);
          }, -0.26));
          for (const [dx, r] of [[-0.8, 0.13], [-0.58, 0.17], [-0.3, 0.14], [-0.04, 0.17], [0.24, 0.14], [0.5, 0.17], [0.74, 0.12]]) p.ball(foam, dx, 0, r, r, 0, 0.02);
          p.at(0.98, -0.02, 0.24, (q) => bird(q, { body: dough, wing: deep(look, dough, 0.16), beak: near(look, 10, 0.5), belly: dough }, 'sit'));
        });
        else if (act === 1 && !steamy) pen.at(x + 1.9, y + 0.08, 0.92, (p) => {
          // The sugar lump goes soft
          board(p, look, 1, dough, sweet, metal);
          p.form(pale, (c) => {
            c.moveTo(-0.34, -0.74);
            c.lineTo(0.3, -0.8);
            c.lineTo(0.36, -0.2);
            c.bezierCurveTo(0.4, 0.02, 0.62, -0.06, 0.6, 0.06);
            c.lineTo(-0.58, 0.06);
            c.bezierCurveTo(-0.6, -0.08, -0.4, 0, -0.38, -0.2);
            c.closePath();
          }, 0.03);
          p.poly(light(look, metal, 0.5), [[-0.34, -0.74], [-0.16, -0.94], [0.48, -0.98], [0.3, -0.8]]);
          p.poly(lerpColor(metal, pale, 0.2), [[0.3, -0.8], [0.48, -0.98], [0.54, -0.36], [0.36, -0.2]]);
          vesselFace(p, look, [-0.02, -0.46], 'scared', 1.2);
          for (const [dx, dy] of [[-0.62, -0.56], [0.76, -0.62], [-0.52, -0.92]]) p.disc(foam, dx, dy, 0.05, 0.08);
          limbs(p, ink, [[[-0.36, -0.4], [-0.62, -0.62], [-0.56, -0.86]], [[0.46, -0.44], [0.74, -0.62], [0.68, -0.86]]]);
        }, 0.08);
        else if (act > 1) pen.at(x + 1.84, y + 0.14, 0.88, (p) => rider(p, serial * 3 + 4, water, 0.98, own[4] < 0.5 ? 'glad' : 'whistle', own[5], steamy), 0.1);
      }
    }
    ctx.restore();
  },
};
