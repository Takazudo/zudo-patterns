import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'snailSize', label: 'Snail Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'levels', label: 'Levels', min: 1, max: 3, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'parade', label: 'Parade', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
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

// ── Cloth, tiles and other ornament ─────────

type Print = 'plain' | 'stripes' | 'bars' | 'checks' | 'dots' | 'zigzag' | 'diamonds' | 'waves' | 'scales' | 'stars' | 'flowers' | 'tartan' | 'crosses' | 'rings';

const starTrace = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) {
    const [px, py] = polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y);
    if (i) c.lineTo(px, py);
    else c.moveTo(px, py);
  }
  c.closePath();
};

const heartTrace = (c: Ctx, x: number, y: number, r: number) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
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

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── A snail creeps to the right on y = 0. Its shell has the radius SHELL around HUB. ─────────

const SHELL = 0.44;
const HUB: Dot = [-0.1, -0.5];

interface Suit {
  shell: string;
  mark: string;
  third: string;
  skin: string;
  kind: number;
}

/** The line that every shell has: from the mouth of the shell to its middle */
const spiral = (turns: number, steps: number): Dot[] => Array.from({ length: steps + 1 }, (_, i): Dot => {
  const t = i / steps;
  return polar(SHELL * (1 - t) ** 1.12 * 0.97, 0.75 - t * turns * TAU);
});

const KINDS = 12;

/** What is painted on a shell, around (0, 0) */
function shellArt(pen: Pen, { shell, mark, third, kind }: Suit) {
  const { look } = pen;
  const area: Area = [-SHELL, -SHELL, SHELL, SHELL];
  const wedges = (count: number, bend: number, from: number, to: number, color: string) => pen.form(color, (c) => {
    for (let i = 0; i < count; i += 2) {
      const [a, b] = [(i / count) * TAU, ((i + 1) / count) * TAU];
      const p = polar(to, a + bend);
      c.moveTo(...polar(from, a));
      c.quadraticCurveTo(...polar((from + to) / 2, a + bend * 0.25), ...p);
      c.lineTo(...polar(to, b + bend));
      c.quadraticCurveTo(...polar((from + to) / 2, b + bend * 0.25), ...polar(from, b));
      c.closePath();
    }
  }, 0);
  if (kind === 0) wedges(14, 1.1, 0, SHELL * 1.02, mark); // A sweet
  else if (kind === 1) { // Beads that get smaller
    for (let i = 0; i < 15; i++) {
      const t = i / 17;
      const [x, y] = polar(SHELL * (1 - t) ** 1.12 * 0.8, 0.5 - t * 2.3 * TAU);
      pen.disc(i % 2 ? mark : third, x, y, 0.066 * (1 - t) + 0.008);
    }
  } else if (kind === 2) for (const [k, r] of [0.36, 0.25, 0.14].entries()) pen.disc(k % 2 ? shell : k ? third : mark, 0, 0, r);
  else if (kind === 3) { // A street
    pen.disc(near(look, 205, 0.78), 0, 0, SHELL);
    for (let i = 0; i < 9; i++) pen.at(0, 0, 1, (p) => {
      const wall = [mark, look.pale, third, shell][i % 4];
      p.box(wall, -0.07, -0.33, 0.14, 0.13, 0, 0.007);
      p.poly(i % 2 ? near(look, 12, 0.46) : deep(look, mark, 0.4), [[-0.09, -0.33], [0, -0.42], [0.09, -0.33]], 0.007);
      p.flat(near(look, 46, 0.84), -0.045, -0.305, 0.035, 0.04);
      p.flat(look.ink, 0.012, -0.28, 0.036, 0.08);
    }, (i / 9) * TAU);
    pen.disc(near(look, 130, 0.5), 0, 0, 0.21);
  } else if (kind === 4) { // Fields in rings
    wedges(16, 0, 0.29, SHELL * 1.02, mark);
    pen.disc(shell, 0, 0, 0.29);
    pen.at(0, 0, 1, () => wedges(12, 0, 0.15, 0.29, third), 0.26);
    pen.disc(mark, 0, 0, 0.15);
  } else if (kind === 5) for (let i = 0; i < 9; i++) pen.form(i % 2 ? third : mark, (c) => heartTrace(c, ...(i < 7 ? polar(0.31, (i / 7) * TAU) : polar(0.09, i * 3)), 0.085), 0);
  else if (kind === 6) { // Petals
    for (let i = 0; i < 10; i++) pen.disc(i % 2 ? mark : third, ...polar(0.27, (i / 10) * TAU), 0.17, 0.075, (i / 10) * TAU);
    pen.disc(look.pale, 0, 0, 0.12);
  } else printArea(pen, pick(['zigzag', 'scales', 'stars', 'checks', 'flowers'] as const, (kind - 6.5) / 5), area, mark, 0.17, third);
}

/** Creatures ride where the top of the shell is broad enough */
const SEATS: readonly (readonly [number, number])[] = [[0, 0.45], [-0.86, 0.33], [0.78, 0.3]];

interface March {
  suit: (path: number) => Suit;
  levels: number;
  parade: number;
  roll: (path: number) => number;
  /** What the one on the very top holds */
  chief: string;
}

function snail(pen: Pen, march: March, level: number, path: number, bare = false) {
  const { look, pixel } = pen;
  const suit = march.suit(path);
  const { skin, shell } = suit;
  // Riders first: they stand behind the edge of the shell
  if (!bare && level < march.levels) for (const [i, [angle, seat]] of SEATS.entries()) {
    // Fewer levels leave more room for each rider
    const size = seat * (1 + (3 - march.levels) * 0.13);
    if (i > 0 && (level > 1 || march.roll(path * 4 + i) > march.parade)) continue;
    if (pixel * size < 15) continue;
    const [x, y] = polar(SHELL * 0.985, angle - Math.PI / 2, HUB[0], HUB[1]);
    pen.at(x, y, size, (p) => snail(p, march, level + 1, path * 4 + i + 1), angle * 0.92, false, 0.02 + level * 0.006);
  }
  const bottom = lerpColor(skin, look.pale, 0.35);
  // The body
  pen.form(skin, (c) => {
    c.moveTo(-0.86, 0);
    c.quadraticCurveTo(-0.62, -0.14, -0.34, -0.2);
    c.lineTo(0.2, -0.24);
    c.bezierCurveTo(0.4, -0.26, 0.38, -0.5, 0.42, -0.62);
    c.bezierCurveTo(0.46, -0.8, 0.74, -0.8, 0.78, -0.6);
    c.bezierCurveTo(0.82, -0.36, 0.62, -0.28, 0.66, -0.1);
    c.quadraticCurveTo(0.7, 0, 0.58, 0);
    c.closePath();
  });
  if (bare) pen.blob(skin, [[-0.6, -0.08], [-0.36, -0.28], [0.02, -0.34], [0.36, -0.28], [0.3, -0.06], [-0.3, -0.03]], 0);
  if (pixel > 30) {
    pen.poly(bottom, [[-0.72, -0.04], [0.62, -0.04], [0.58, 0], [-0.8, 0]], 0);
    if (pixel > 60) for (let i = 0; i < 5; i++) pen.disc(deep(look, skin, 0.16), i < 3 ? 0.44 + i * 0.07 : 0.44 + (i - 3) * 0.1, i < 3 ? -0.2 : -0.3, 0.018);
  }
  // Eyes on stalks
  const happy = march.roll(path * 5 + 3) < 0.4;
  for (const [x, y, dx] of [[0.52, -0.7, -0.03], [0.68, -0.68, 0.1]]) {
    pen.limb(skin, [[x, y + 0.04], [x + dx, y - 0.27]], [0.036, 0.028]);
    pen.ball(look.pale, x + dx, y - 0.31, 0.078);
    pen.disc(look.ink, x + dx + 0.026, y - 0.305, 0.042);
  }
  if (happy && pixel > 24) pen.form(look.ink, (c) => { c.moveTo(0.58, -0.56); c.quadraticCurveTo(0.67, -0.55, 0.74, -0.59); c.quadraticCurveTo(0.7, -0.43, 0.58, -0.56); }, 0);
  else pen.arc(look.ink, 0.024, 0.665, -0.6, 0.075, 0.12 * Math.PI, 0.8 * Math.PI);
  if (pixel > 30) pen.disc(near(look, 5, 0.62), 0.52, -0.545, 0.045, 0.034);
  if (bare) {
    pen.disc(near(look, 5, 0.62), 0.52, -0.545, 0.06, 0.044);
    return;
  }
  // The shell
  pen.at(HUB[0], HUB[1], 1, (p) => {
    p.ball(shell, 0, 0, SHELL);
    p.clip((c) => c.arc(0, 0, SHELL - 0.004, 0, TAU), () => {
      shellArt(p, suit);
      p.stroke(withAlpha(look.ink, 0.16), 0.13, (c) => c.arc(-0.05, -0.05, SHELL + 0.035, -0.2, Math.PI * 0.75));
    });
    const line = distinct(shell, [deep(look, shell, 0.72), look.pale], 80);
    p.curve(line, Math.max(0.026, 1.9 / pixel), spiral(pixel > 60 ? 2.35 : 1.6, pixel > 60 ? 26 : 13));
    p.arc(withAlpha(look.pale, 0.75), 0.035, 0, 0, SHELL * 0.8, Math.PI * 1.12, Math.PI * 1.36);
    p.arc(lerpColor(look.ink, shell, 0.12), Math.max(0.018, 1.6 / pixel), 0, 0, SHELL, 0, TAU);
  });
  // The smallest gives the orders
  if (level >= march.levels) {
    pen.limb(near(look, 30, 0.4), [[0.36, -0.2], [0.26, -1.36]], [0.03, 0.026]);
    pen.poly(march.chief, [[0.27, -1.36], [-0.34, -1.22], [0.3, -0.98]], 0.02);
  }
}

// ── What grows along the way ─────────

function mushroom(pen: Pen, cap: string, dots: string) {
  const { look } = pen;
  pen.limb(lerpColor(look.pale, near(look, 40, 0.8), 0.3), [[0, 0], [0.01, -0.36]], [0.1, 0.075]);
  pen.form(cap, (c) => { c.moveTo(-0.32, -0.32); c.bezierCurveTo(-0.3, -0.78, 0.3, -0.78, 0.32, -0.32); c.quadraticCurveTo(0, -0.24, -0.32, -0.32); });
  for (const [x, y, r] of [[-0.13, -0.42, 0.05], [0.06, -0.55, 0.055], [0.18, -0.38, 0.042]]) pen.disc(dots, x, y, r);
}

function blade(pen: Pen, color: string, x: number, h: number, lean: number) {
  pen.form(color, (c) => { c.moveTo(x - 0.05, 0.02); c.quadraticCurveTo(x - 0.04 + lean * 0.2, -h * 0.6, x + lean, -h); c.quadraticCurveTo(x + 0.08 + lean * 0.2, -h * 0.5, x + 0.05, 0.02); c.closePath(); });
}

// scheme-mode: semantic — bg tints air and moss, foregrounds for shells, leaves and flags
export const snailInSnailParade: PatternGenerator = {
  name: 'snail-in-snail-parade',
  displayName: 'Snail in Snail Parade',
  description:
    'On the back of a snail the next one rides, and on that one the next: the smallest gives the orders, one has a whole street painted on its shell, a slug feels bare, and a head of lettuce is the finish.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const snailSize = getParam(options, paramDefs, 'snailSize');
    const levels = Math.round(getParam(options, paramDefs, 'levels'));
    const parade = getParam(options, paramDefs, 'parade');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.265, 75);
    const [slideX, slideY, firstKind, firstTone] = rolls(forkRand(rand), 4);
    const snailAt = forkPlaces(rand);
    const riderAt = forkPlaces(rand);
    const plantAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.014);

    const colors = look.brights;
    const across = 1.86;
    const down = 1.56;
    const wide = halfX + 0.1;
    const [offX, offY] = [(slideX - 0.5) * across, 0.62 + (slideY - 0.5) * 0.3];
    const toneAt = (k: number, level: number) => toned(look, colors[wrap(Math.floor(firstTone * colors.length) + k, colors.length)], level);
    const airs = [150, 200, 60].map((hue) => night ? lerpColor(bg, near(look, hue, 0.3), 0.4) : lerpColor(bg, near(look, hue, 0.74), single ? 0.2 : 0.42));
    const moss = near(look, 130, night ? 0.36 : 0.5);
    const leaf = near(look, 135, night ? 0.44 : 0.42);
    const shine = lerpColor(near(look, 195, 0.84), pale, 0.6);
    const red = near(look, 4, 0.48);

    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const base = offY + row * down;
      const shift = offX + wrap(row, 3) * across * 0.37;
      const hill = (x: number) => base + 0.035 * Math.sin(x * 1.1 + row * 2.1);
      const air = airs[wrap(row, 3)];
      const band = (color: string, top: number, height: number) => pen.form(color, (c) => {
        c.moveTo(-wide, hill(-wide) + top);
        for (let x = -wide; x < wide + 0.2; x += 0.2) c.lineTo(x, hill(x) + top);
        c.lineTo(wide + 0.2, base + top + height);
        c.lineTo(-wide, base + top + height);
        c.closePath();
      }, 0);
      pen.flat(air, -wide, base - down + 0.12, wide * 2, down);
      const [c0, c1] = span(halfX, shift, across);
      // Large leaves behind, almost the colour of the air
      for (let col = c0; col <= c1; col++) {
        const [a, b, c] = rolls(plantAt(row, col, 0), 3);
        const pale2 = lerpColor(air, leaf, night ? 0.4 : 0.24);
        for (const [k, roll] of [a, b, c].entries()) {
          const x = shift + (col + (k + roll * 0.6) / 3) * across;
          const [tx, ty] = [x + (roll - 0.5) * 0.7, base - 0.75 - roll * 0.55];
          pen.form(pale2, (q) => { q.moveTo(x, base + 0.05); q.quadraticCurveTo(x - 0.34, base - 0.5, tx, ty); q.quadraticCurveTo(x + 0.4, base - 0.42, x, base + 0.05); }, 0);
          pen.curve(lerpColor(pale2, air, 0.6), 0.022, [[x, base], [mix(x, tx, 0.55) + 0.02, base - 0.45], [tx, ty + 0.1]]);
        }
      }
      band(moss, 0, 0.3);
      band(light(look, moss, 0.22), 0, 0.045);

      for (let col = c0; col <= c1; col++) {
        const [, , , grow, cap] = rolls(snailAt(row, col), 6);
        const serial = row * 5 + col;
        const x0 = shift + (col + 0.5) * across;
        // Beside the road
        const px = x0 - across * 0.5;
        const [p0, p1, p2] = rolls(plantAt(row, col, 1), 3);
        for (const [k, dx] of [-0.1, 0.02, 0.13].entries()) pen.at(px, hill(px), 1, (p) => blade(p, k === 1 ? light(look, leaf, 0.2) : leaf, dx, 0.2 + [p0, p1, p2][k] * 0.24, (k - 1) * 0.12 + (p2 - 0.5) * 0.1));
        if (grow < 0.5) pen.at(px - 0.06, hill(px) + 0.02, 0.62 + p0 * 0.3, (p) => mushroom(p, cap < 0.5 ? red : toneAt(serial, 0.54), pale), (p1 - 0.5) * 0.24);
      }
      for (let col = c0; col <= c1; col++) {
        const [there, size, drop, , , tint] = rolls(snailAt(row, col), 6);
        const serial = row * 5 + col;
        const x0 = shift + (col + 0.5) * across;
        // The shiny trail
        const y = hill(x0);
        pen.stroke(shine, Math.max(0.03, 2 / unit), (c) => {
          c.moveTo(x0 - 1.5, hill(x0 - 1.5) + 0.075);
          for (let i = 1; i <= 8; i++) c.quadraticCurveTo(x0 - 1.5 + (i - 0.5) * 0.14, hill(x0 - 1.5 + i * 0.14) + 0.075 + (i % 2 ? 0.05 : -0.05), x0 - 1.5 + i * 0.14, hill(x0 - 1.5 + i * 0.14) + 0.075);
        });
        const tilt = Math.cos(x0 * 1.1 + row * 2.1) * 0.0385;
        const big = (0.96 + size * 0.1) * snailSize;
        const suit = (path: number): Suit => {
          const [a, b, c] = rolls(riderAt(row, col, path), 3);
          const shell = toneAt(serial * 2 + path * 3 + Math.floor(a * 2), pick([0.48, 0.58, 0.68], b));
          const mark = distinct(shell, [toneAt(serial * 2 + path * 3 + 2, 0.76), pale, toneAt(serial + path + 3, 0.34), ink], 85);
          const third = distinct(shell, [distinct(mark, [toneAt(serial * 2 + path + 4, 0.62), pale, ink], 70), pale, ink], 60);
          const kind = wrap(serial * 5 + path * 3 + Math.floor(firstKind * KINDS), KINDS);
          return { shell, mark, third, kind: path > 0 && kind === 3 ? 0 : kind, skin: lerpColor(near(look, pick([38, 22, 90, 330], c), 0.72), pale, 0.18) };
        };
        const march: March = { suit, levels, parade, chief: toneAt(serial + 1, 0.52), roll: (path) => rolls(riderAt(row, col, path, 7), 1)[0] };
        const other = wrap(serial, 9);
        if (other === 4) { // The slug without a shell, wrapped in a leaf
          pen.at(x0, y, big * 0.9, (p) => {
            snail(p, march, 0, 0, true);
            p.form(leaf, (c) => { c.moveTo(-0.44, -0.1); c.quadraticCurveTo(-0.3, -0.5, 0.06, -0.42); c.quadraticCurveTo(0.36, -0.4, 0.34, -0.12); c.quadraticCurveTo(-0.05, 0.02, -0.44, -0.1); });
            p.curve(light(look, leaf, 0.4), 0.02, [[-0.36, -0.14], [-0.02, -0.27], [0.28, -0.24]]);
            p.at(-0.1, -0.4, 0.33, (q) => snail(q, march, Math.max(1, levels - 1), 2), 0, false, 0.03);
          }, tilt);
        } else if (other === 8) { // The finish
          pen.at(x0, y, big, (p) => {
            for (const s of [-1, 1]) p.limb(near(look, 30, 0.4), [[s * 0.76, 0.02], [s * 0.76, -1.22]], [0.03, 0.026]);
            p.box(pale, -0.8, -1.26, 1.6, 0.24, 0.02);
            p.clip((c) => c.rect(-0.79, -1.25, 1.58, 0.22), () => printArea(p, 'checks', [-0.8, -1.26, 0.8, -1.0], ink, 0.12));
            const green = near(look, 115, 0.58);
            for (const [k, count, r, s] of [[0, 9, 0.42, 0.2], [1, 7, 0.27, 0.19], [2, 5, 0.12, 0.16]] as const) for (let i = 0; i < count; i++) {
              const angle = Math.PI + ((i + 0.5) / count) * Math.PI;
              const [lx, ly] = polar(r, angle, 0, -0.26);
              p.ball(lerpColor(green, pale, k * 0.24 + (i % 2) * 0.08), lx, Math.min(-0.12, ly), s, s * 0.86);
            }
            p.ball(lerpColor(green, pale, 0.62), 0, -0.3, 0.17, 0.15);
            for (const s of [-1, 0, 1]) p.curve(lerpColor(green, pale, 0.8), 0.022, [[0, -0.06], [s * 0.13, -0.2], [s * 0.24, -0.4]]);
            p.at(0, -0.74, 0.3, (q) => snail(q, march, levels, 5), 0, false, 0.03);
          }, tilt);
        } else if (there < parade * 0.45 + 0.6) pen.at(x0, y, big, (p) => snail(p, march, 0, 0), tilt);
        // Dew
        for (const [k, roll] of [drop, tint].entries()) {
          const dx = x0 + (roll - 0.3 + k * 0.4) * 0.9;
          const r = 0.03 + roll * 0.022;
          pen.ball(shine, dx, hill(dx) + 0.17 + k * 0.03, r, r * 0.86);
          pen.disc(pale, dx - r * 0.3, hill(dx) + 0.16 + k * 0.03, r * 0.3);
        }
      }
    }
    ctx.restore();
  },
};
