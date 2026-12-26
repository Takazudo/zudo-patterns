import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bandWidth', label: 'Band Width', min: 0.4, max: 0.7, step: 0.02, defaultValue: 0.56 },
  { type: 'slider', key: 'turnShare', label: 'Turn Share', min: 0.1, max: 0.9, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'rollers', label: 'Rollers', min: 0.08, max: 0.36, step: 0.01, defaultValue: 0.24 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Paint = string | CanvasGradient;
type Trace = (ctx: Ctx) => void;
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
  form(color: Paint, trace: Trace, rim = this.rim, edge?: string) {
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
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number, edge?: string) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim, edge);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
      edge,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim, edge);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number, edge?: string) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim, edge);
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
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim, edge?: string) {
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
    if (rim > 0) paint(edge ?? deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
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
  stroke(color: string, width: number, trace: Trace) {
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
  clip(trace: Trace, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}
type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';
// ── Tones ─────────

/** The colours a scene is painted with: palette colours near a hue, or steps of the single one */
function huesOf(look: Look) {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const tone = (hue: number, level: number, mono: number) => (single ? by(mono) : near(look, hue, level));
  const white = lerpColor(pale, '#ffffff', single ? 0 : 0.45);
  const brown = single ? by(0.32) : lerpColor(near(look, 24, 0.36), ink, 0.12);
  return {
    white,
    line: lerpColor(ink, tone(20, 0.2, 0.1), 0.25),
    red: tone(4, 0.5, 0.42),
    orange: single ? by(0.66) : lerpColor(near(look, 8, 0.54), near(look, 46, 0.72), 0.5),
    gold: tone(44, 0.7, 0.78),
    green: tone(152, 0.42, 0.36),
    leaf: tone(130, 0.54, 0.54),
    blue: tone(212, 0.4, 0.28),
    sky: lerpColor(tone(205, 0.72, 0.84), white, single ? 0 : 0.2),
    plum: tone(310, 0.42, 0.48),
    rose: tone(352, 0.7, 0.72),
    brown,
    sand: lerpColor(tone(38, 0.8, 0.88), white, single ? 0 : 0.3),
    grey: by(0.56),
    dark: lerpColor(ink, brown, 0.22),
  };
}
type Hues = ReturnType<typeof huesOf>;
const brightsOf = ({ red, gold, blue, green, plum, orange }: Hues) => [red, gold, blue, green, plum, orange];
/** Bold cloth: fills the area and is cut off by a clip around it */
function weave(pen: Pen, kind: number, [mark, extra]: readonly [string, string], [x0, y0, x1, y1]: readonly [number, number, number, number], step: number) {
  const { ctx } = pen;
  const size = Math.max(step, 7.5 / pen.pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / size) + 1, Math.ceil((y1 - y0) / size) + 1];
  const grid = (color: string, draw: (x: number, y: number, i: number, j: number) => void) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) draw(x0 + (i + (j % 2) * 0.5) * size, y0 + j * size, i, j);
    ctx.fill();
  };
  const dot = (x: number, y: number, r: number) => {
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  };
  if (kind === 0) for (let j = 0; j < rows; j++) pen.flat(j % 2 ? mark : extra, x0, y0 + j * size, x1 - x0, size * 0.5);
  else if (kind === 1) {
    grid(mark, (x, y) => dot(x, y, size * 0.27));
    grid(extra, (x, y) => dot(x, y, size * 0.11));
  } else if (kind === 2) {
    for (let i = 0; i < cols; i++) pen.flat(mark, x0 + i * size, y0, size * 0.42, y1 - y0);
    for (let i = 0; i < cols; i++) pen.flat(extra, x0 + (i + 0.62) * size, y0, size * 0.14, y1 - y0);
  } else if (kind === 3) for (const [k, color] of [mark, extra].entries()) pen.stroke(color, size * 0.24, (c) => {
    for (let j = k * 0.5; j < rows; j++) for (let i = 0; i <= cols * 2; i++) {
      const [x, y] = [x0 + (i * size) / 2, y0 + (j + (i % 2) * 0.4) * size];
      if (i) c.lineTo(x, y);
      else c.moveTo(x, y);
    }
  });
  else if (kind === 4) {
    const rhomb = (r: number) => (x: number, y: number) => {
      ctx.moveTo(x, y - r);
      ctx.lineTo(x + r, y);
      ctx.lineTo(x, y + r);
      ctx.lineTo(x - r, y);
    };
    grid(mark, rhomb(size * 0.48));
    grid(extra, rhomb(size * 0.2));
  } else if (kind === 5) {
    grid(mark, (x, y, _, j) => j % 2 === 0 && ctx.rect(x, y, size * 0.5, size * 0.5));
    grid(mark, (x, y, _, j) => j % 2 === 1 && ctx.rect(x, y - size * 0.5, size * 0.5, size * 0.5));
    grid(extra, (x, y, i, j) => (i + j) % 2 === 0 && dot(x + size * 0.25, y + size * 0.75, size * 0.1));
  } else {
    grid(mark, (x, y) => {
      for (let n = 0; n < 5; n++) dot(...polar(size * 0.2, n * 1.257, x, y), size * 0.13);
    });
    grid(extra, (x, y) => dot(x, y, size * 0.11));
  }
}
// ── The streets ─────────
// The paths live on a grid of one unit. Every row flows to one side and every column up or down, by
// turns, like one-way streets. So each piece of a path knows which one comes next, and the first
// roller ahead of it gives the paint.

interface Spot {
  row: number;
  col: number;
  /** Comes in along the row, or along the column */
  along: boolean;
}
const rowWay = (row: number) => (wrap(row, 2) ? -1 : 1);
const colWay = (col: number) => (wrap(col, 2) ? -1 : 1);

type Print = 'plain' | 'dots' | 'stripes' | 'waves' | 'checks';

interface Roller {
  color: string;
  print: Print;
  mark: string;
  mood: Mood;
  hat: string | undefined;
  wood: string;
}
/** Rolls to the right; the roll stands across the street, `half` to each side */
function rollerFriend(pen: Pen, hues: Hues, r: Roller, half: number, upright: boolean, flip: boolean) {
  const { white, line, red, grey, gold } = hues;
  const { color } = r;
  // The handle trails behind
  pen.line(line, 0.05, [0.0, half + 0.03], [-0.1, half + 0.03], [-0.16, half - 0.06], [-0.24, 0]);
  pen.line(grey, 0.026, [0.0, half + 0.03], [-0.1, half + 0.03], [-0.16, half - 0.06], [-0.24, 0]);
  pen.limb(r.wood, [[-0.24, 0], [-0.5, 0]], [0.036, 0.05]);
  pen.disc(line, -0.49, 0, 0.012);
  pen.box(color, -0.11, -half - 0.02, 0.22, half * 2 + 0.04, 0.05, 0.026, line);
  pen.flat(lerpColor(color, white, 0.4), 0.04, -half + 0.02, 0.03, half * 2 - 0.04, 0.015);
  for (const s of [-1, 1]) pen.box(grey, -0.08, s * (half + 0.015) - 0.02, 0.16, 0.04, 0.012, 0.014, line);
  // Face, arms and legs stay upright, whichever way it rolls
  const turn = upright ? (flip ? Math.PI : 0) : flip ? Math.PI / 2 : -Math.PI / 2;
  pen.at(0, 0, 1, (p) => {
    const wide = upright ? 0.1 : half;
    const low = upright ? half : 0.1;
    for (const s of [-1, 1]) {
      const x = s * Math.min(0.07, wide * 0.6);
      p.line(line, 0.026, [x, low + 0.02], [x + 0.03, low + 0.1], [x + (s < 0 ? -0.02 : 0.05), low + 0.17]);
      p.box(red, x + (s < 0 ? -0.05 : 0.02), low + 0.15, 0.1, 0.05, 0.02, 0.014, line);
      p.line(line, 0.022, [s * wide, 0.05], [s * (wide + 0.09), -0.03], [s * (wide + 0.12), -0.12]);
      p.disc(white, s * (wide + 0.12), -0.13, 0.026);
    }
    const y = upright ? -half * 0.35 : -0.015;
    for (const s of [-1, 1]) {
      const x = s * 0.046;
      const lid = distinct(color, [line, white], 95);
      if (r.mood === 'shut' || r.mood === 'laugh') p.arc(lid, 0.02, x, y + 0.012, 0.03, Math.PI + 0.1, TAU - 0.1);
      else {
        p.ball(white, x, y, 0.04, 0.044, 0, 0.012, line);
        p.disc(line, x + 0.01, y + 0.004, 0.02);
      }
    }
    const lip = distinct(color, [line, white], 95);
    if (r.mood === 'open') p.disc(lip, 0, y + 0.07, 0.02, 0.026);
    else p.arc(lip, 0.018, 0, y + 0.046, 0.034, 0.25, Math.PI - 0.25);
    if (r.hat) {
      // A painter's hat, folded from paper
      const top = upright ? -half - 0.02 : -0.11;
      p.poly(r.hat, [[-0.12, top + 0.01], [0.12, top + 0.01], [0.06, top - 0.1], [0, top - 0.16], [-0.06, top - 0.1]], 0.018, line);
      p.line(gold, 0.02, [-0.1, top - 0.015], [0.1, top - 0.015]);
    }
  }, turn, upright && flip);
}

// scheme-mode: semantic — bg for the floor, foregrounds for the paints
export const paintRollerPaths: PatternGenerator = {
  name: 'paint-roller-paths',
  displayName: 'Paint Roller Paths',
  description:
    'The paint rollers have been let off the lead, and each draws its own street. Where two cross, a third colour appears, one has rolled over the carpet, and a snail follows the fresh paint with delight.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const half = getParam(options, paramDefs, 'bandWidth') / 2;
    const turnShare = getParam(options, paramDefs, 'turnShare');
    const rollers = getParam(options, paramDefs, 'rollers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const hues = huesOf(look);
    const { white, line, red, gold, green, blue, brown, grey, orange, leaf, sand, rose, plum, sky } = hues;
    const brights = brightsOf(hues);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.26, 54);
    const [slideX, slideY, firstPaint] = rolls(forkRand(rand), 3);
    const tileAt = forkPlaces(rand);
    const islandAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [slideX * 2 - 1, slideY * 2 - 1];
    const floor = night ? lerpColor(bg, pale, 0.07) : lerpColor(lerpColor(bg, white, 0.3), single ? pale : sand, 0.4);
    pen.flat(floor, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const paints = (single ? [0.1, 0.4, 0.25, 0.55].map((k) => lerpColor(night ? pale : ink, floor, k)) : [red, gold, blue, green, orange, lerpColor(plum, white, 0.15), lerpColor(sky, blue, 0.35), rose]).map((color) => contrastingColor(floor, [color, lerpColor(color, night ? pale : ink, 0.25), night ? pale : ink], 1.3));

    const known = new Map<string, number[]>();
    const tile = (row: number, col: number) => {
      const key = `${row},${col}`;
      const found = known.get(key);
      if (found) return found;
      const made = rolls(tileAt(row, col), 12);
      known.set(key, made);
      return made;
    };
    const turnsAt = (row: number, col: number) => tile(row, col)[0] < turnShare;
    /** A roller waits where a path comes into a cell */
    const hasRoller = ({ row, col, along }: Spot) => tile(row, col)[along ? 1 : 2] < rollers;
    const follow = ({ row, col, along }: Spot): Spot => {
      const out = turnsAt(row, col) ? !along : along;
      return out ? { row, col: col + rowWay(row), along: true } : { row: row + colWay(col), col, along: false };
    };
    /** Paint of a piece, known from the first roller ahead */
    const paintOf = (start: Spot): Pick<Roller, 'color' | 'print' | 'mark'> => {
      let spot = follow(start);
      for (let i = 0; i < 60 && !hasRoller(spot); i++) spot = follow(spot);
      return paintAt(spot);
    };
    const paintAt = ({ row, col, along }: Spot): Pick<Roller, 'color' | 'print' | 'mark'> => {
      const own = tile(row, col);
      const color = pick(paints, (own[along ? 3 : 4] + firstPaint) % 1);
      return { color, print: pick(['plain', 'dots', 'plain', 'stripes', 'waves', 'plain', 'checks'] as const, own[along ? 5 : 6]), mark: distinct(color, [lerpColor(color, white, 0.6), lerpColor(color, line, 0.4)], 60) };
    };

    const [c0, c1] = [Math.floor(-halfX - offX) - 1, Math.ceil(halfX - offX) + 1];
    const [r0, r1] = [Math.floor(-halfY - offY) - 1, Math.ceil(halfY - offY) + 1];

    // ── The floor between the streets ─────────
    const board = lerpColor(floor, night ? pale : brown, 0.16);
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
      const [x, y] = [col + offX + 0.5, row + offY + 0.5];
      for (const k of [0, 1, 2]) pen.line(board, 0.012, [x - 0.5, y - 0.33 + k * 0.33], [x + 0.5, y - 0.33 + k * 0.33]);
      pen.line(board, 0.012, [x + (wrap(row + col, 2) ? 0.15 : -0.2), y - 0.33], [x + (wrap(row + col, 2) ? 0.15 : -0.2), y]);
      const own = rolls(islandAt(row, col), 3);
      if (own[0] < 0.12) {
        // A carpet, which is no obstacle
        const rug = distinct(floor, [brights[Math.floor(own[1] * 6)], ...brights, ink], 60);
        const mark = distinct(rug, [white, gold, line], 80);
        for (let i = 0; i < 11; i++) for (const s of [-1, 1]) pen.line(mark, 0.018, [x + s * 0.72, y - 0.4 + i * 0.08], [x + s * 0.8, y - 0.4 + i * 0.08]);
        pen.box(rug, x - 0.72, y - 0.43, 1.44, 0.86, 0.02);
        pen.clip((c) => c.rect(x - 0.66, y - 0.37, 1.32, 0.74), () => weave(pen, Math.floor(own[2] * 7), [mark, distinct(rug, [gold, white, line], 60)], [x - 0.66, y - 0.37, x + 0.66, y + 0.37], 0.2));
      }
    }

    // ── Wet paint ─────────
    const marks = (paint: ReturnType<typeof paintOf>, at: (t: number, side: number) => Dot) => {
      const { print, mark } = paint;
      if (print === 'plain' || unit * half < 7) return;
      if (print === 'dots') for (let i = 0; i < 5; i++) for (const s of [-1, 0, 1]) pen.disc(mark, ...at((i + (s ? 0.25 : 0.75)) / 5, s * 0.6 * half), 0.035);
      else if (print === 'stripes') for (const s of [-0.6, 0, 0.6]) pen.stroke(mark, 0.05, (c) => {
        for (let i = 0; i <= 8; i++) c.lineTo(...at(i / 8, s * half));
      });
      else if (print === 'waves') for (const s of [-0.45, 0.45]) pen.stroke(mark, 0.045, (c) => {
        for (let i = 0; i <= 16; i++) c.lineTo(...at(i / 16, (s + Math.sin((i / 16) * TAU * 2) * 0.22) * half));
      });
      else for (let i = 0; i < 6; i++) for (const s of [-1, 0, 1]) if (wrap(i + s, 2)) pen.poly(mark, [at(i / 6, (s - 0.5) * 0.64 * half), at((i + 1) / 6, (s - 0.5) * 0.64 * half), at((i + 1) / 6, (s + 0.5) * 0.64 * half), at(i / 6, (s + 0.5) * 0.64 * half)], 0);
    };
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
      const [x, y] = [col + offX + 0.5, row + offY + 0.5];
      const [wx, wy] = [rowWay(row), colWay(col)];
      const turning = turnsAt(row, col);
      const own = tile(row, col);
      const order = own[7] < 0.5 ? [true, false] : [false, true];
      const laid = order.map((along) => ({ along, paint: paintOf({ row, col, along }) }));
      for (const { along, paint } of laid) {
        /** Along the middle of the piece from 0 to 1, and to the side */
        let at: (t: number, side: number) => Dot;
        if (!turning) at = along ? (t, s) => [x + wx * (t - 0.5), y + s] : (t, s) => [x + s, y + wy * (t - 0.5)];
        else {
          // A quarter around one corner of the cell
          const [px, py] = along ? [x - wx * 0.5, y + wy * 0.5] : [x + wx * 0.5, y - wy * 0.5];
          const a0 = along ? Math.atan2(-wy, 0) : Math.atan2(0, -wx);
          const a1 = along ? Math.atan2(0, wx) : Math.atan2(wy, 0);
          const sweep = wrap(a1 - a0 + Math.PI, TAU) - Math.PI;
          at = (t, s) => polar(0.5 + s, a0 + sweep * t, px, py);
        }
        const steps = turning ? 12 : 1;
        const band: Trace = (c) => {
          for (let i = 0; i <= steps; i++) c.lineTo(...at(i / steps, -half));
          for (let i = steps; i >= 0; i--) c.lineTo(...at(i / steps, half));
          c.closePath();
        };
        pen.form(paint.color, band, 0);
        // The same colour closes the seams between two cells
        pen.stroke(paint.color, 0.02, (c) => {
          for (const t of [0, 1]) {
            c.moveTo(...at(t, -half + 0.012));
            c.lineTo(...at(t, half - 0.012));
          }
        });
        marks(paint, at);
        for (const s of [-1, 1]) pen.stroke(deep(look, paint.color, 0.4), 0.022, (c) => {
          for (let i = 0; i <= steps; i++) c.lineTo(...at(i / steps, s * half));
        });
      }
      if (!turning) {
        // Where two streets cross, the paints mix
        const [a, b] = [laid[0].paint.color, laid[1].paint.color];
        const mixed = a === b ? deep(look, a, 0.22) : deep(look, lerpColor(a, b, 0.5), 0.16);
        pen.box(mixed, x - half, y - half, half * 2, half * 2, 0, 0.022, deep(look, mixed, 0.4));
        for (const k of [-0.5, 0, 0.5]) pen.line(lerpColor(mixed, white, 0.22), 0.02, [x - half * 0.7, y + k * half], [x - half * 0.7 + half * (0.7 + own[8] * 0.5), y + k * half]);
      }
    }

    // ── Everybody else ─────────
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
      const [x, y] = [col + offX + 0.5, row + offY + 0.5];
      const own = tile(row, col);
      const mine = rolls(islandAt(row, col, 1), 5);
      // The islands lie on the corners of the grid
      const [ix, iy] = [x + 0.5, y + 0.5];
      const busy = [true, false].some((along) => hasRoller({ row, col, along }) || hasRoller({ row: row + 1, col, along }) || hasRoller({ row, col: col + 1, along }) || hasRoller({ row: row + 1, col: col + 1, along }));
      if (!busy && half < 0.34) {
        const color = paints[Math.floor(mine[1] * paints.length)];
        if (mine[0] < 0.3) pen.at(ix, iy + 0.1, 1, (p) => {
          // A tin, and it drips
          p.box(grey, -0.12, -0.2, 0.24, 0.2, 0.02);
          p.flat(color, -0.12, -0.14, 0.24, 0.09);
          p.ball(color, 0, -0.2, 0.12, 0.036);
          p.limb(color, [[-0.07, -0.19], [-0.07, -0.1]], [0.02, 0.026], 0);
          p.arc(line, 0.014, 0, -0.18, 0.13, Math.PI, TAU);
        });
        else if (mine[0] < 0.5) pen.at(ix, iy + 0.1, 0.9, (p) => {
          // The snail follows with delight
          p.limb(lerpColor(color, white, 0.5), [[-0.2, 0.0], [0, -0.015], [0.13, -0.02], [0.17, -0.12]], [0.015, 0.035, 0.035, 0.035]);
          p.ball(color, -0.02, -0.11, 0.1);
          p.curve(distinct(color, [white, line], 90), 0.02, Array.from({ length: 10 }, (_, i) => polar(0.012 + i * 0.0065, i * 0.9, -0.02, -0.11)));
          for (const dx of [0.0, 0.05]) {
            p.line(line, 0.014, [0.17, -0.14], [0.17 + dx, -0.22]);
            p.disc(line, 0.17 + dx, -0.225, 0.016);
          }
          p.arc(line, 0.012, 0.185, -0.115, 0.018, 0.1, 2.6);
        }, 0, mine[2] < 0.5);
        else if (mine[0] < 0.68) pen.at(ix, iy, 1, (p) => {
          // A brush that would rather sleep
          p.limb(brown, [[-0.2, 0.05], [0.02, 0.0]], [0.018, 0.03]);
          p.poly(grey, [[0.0, -0.05], [0.08, -0.07], [0.1, 0.03], [0.02, 0.045]]);
          p.blob(color, [[0.08, -0.07], [0.2, -0.09], [0.24, -0.04], [0.2, 0.01], [0.1, 0.03]]);
        }, mine[3] * TAU);
        else if (mine[0] < 0.82) for (const [k, [dx, dy]] of ([[-0.07, 0.07], [0.03, 0.0], [-0.03, -0.1], [0.08, -0.13]] as const).entries()) {
          // Small feet have been here
          pen.disc(color, ix + dx, iy + dy, 0.024, 0.03);
          for (const s of [-1, 0, 1]) pen.disc(color, ix + dx + s * 0.022, iy + dy - 0.045 + Math.abs(s) * 0.008 + k * 0, 0.01);
        }
        else pen.blob(color, [[-0.1, 0], [-0.05, -0.08], [0.04, -0.06], [0.12, -0.02], [0.06, 0.08], [-0.04, 0.06]].map(([a, b]): Dot => [ix + a, iy + b]), 0);
      }
      for (const along of [true, false]) {
        if (!hasRoller({ row, col, along })) continue;
        const paint = paintAt({ row, col, along });
        const [px, py] = along ? [x - rowWay(row) * 0.5, y] : [x, y - colWay(col) * 0.5];
        const turn = along ? (rowWay(row) > 0 ? 0 : Math.PI) : (colWay(col) * Math.PI) / 2;
        const flip = along ? rowWay(row) < 0 : colWay(col) < 0;
        pen.at(px, py, 1, (p) => rollerFriend(p, hues, {
          ...paint,
          mood: pick(['smile', 'laugh', 'open', 'shut', 'smile'] as const, own[along ? 9 : 10]),
          hat: own[11] < 0.6 ? distinct(floor, [white, leaf, line], 50) : undefined,
          wood: distinct(paint.color, [lerpColor(orange, brown, 0.4), gold, line], 70),
        }, half, along, flip), turn);
      }
    }
    ctx.restore();
  },
};
