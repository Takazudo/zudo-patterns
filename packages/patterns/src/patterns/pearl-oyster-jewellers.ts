import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'oysterSize', label: 'Oyster Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pearlTones', label: 'Pearl Tones', min: 1, max: 6, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'customers', label: 'Customers', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Paint = string | CanvasGradient;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** The item at any place of an endless row, also before its start */
const ring = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];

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

// ── Goods ─────────

function pearl(pen: Pen, color: string, x: number, y: number, r: number) {
  pen.ball(color, x, y, r);
  if (pen.pixel * r < 5) return;
  pen.arc(lerpColor(color, pen.look.ink, 0.16), r * 0.16, x, y, r * 0.78, 0.2, 1.7);
  pen.disc(lerpColor(color, '#ffffff', 0.75), x - r * 0.32, y - r * 0.36, r * 0.26, r * 0.18, -0.6);
}

function ringOf(pen: Pen, gold: string, stone: string, x: number, y: number, r: number) {
  pen.arc(gold, r * 0.3, x, y, r, 0, TAU);
  pearl(pen, stone, x, y - r * 1.25, r * 0.62);
}

/** A sweet in its paper, or what is left of it */
function sweet(pen: Pen, a: string, b: string, x: number, y: number, r: number) {
  for (const s of [-1, 1]) pen.poly(b, [[x + s * r * 0.8, y], [x + s * r * 1.9, y - r * 0.7], [x + s * r * 1.9, y + r * 0.7]]);
  const round = (c: Ctx) => c.arc(x, y, r, 0, TAU);
  pen.form(a, round);
  pen.clip(round, () => {
    for (let i = 0; i < 3; i++) pen.at(x, y, 1, (p) => p.facet(b, [0, 0], polar(r * 1.4, 0), polar(r * 1.4, TAU / 6)), (i / 3) * TAU + 0.3);
  });
}

const eyes = (pen: Pen, x: number, y: number, gap: number, r: number, shut = false) => {
  for (const s of [-1, 1]) {
    if (shut) pen.arc(pen.look.ink, r * 0.45, x + s * gap, y - r * 0.4, r, 0.1 * Math.PI, 0.9 * Math.PI);
    else {
      pen.ball(pen.look.pale, x + s * gap, y, r * 1.5);
      pen.disc(pen.look.ink, x + s * gap + r * 0.2, y + r * 0.1, r * 0.85);
    }
  }
};

const mouth = (pen: Pen, x: number, y: number, r: number, open = false) => (open ? pen.ball(pen.look.ink, x, y + r * 0.4, r * 0.7, r * 0.9) : pen.arc(pen.look.ink, r * 0.36, x, y - r * 0.4, r, 0.15 * Math.PI, 0.85 * Math.PI));

// ── The shop. Hinge at (0, 0), about 1.5 wide; the upper half opens upwards. ─────────

interface Shop {
  shell: string;
  rib: string;
  /** Mother of pearl, from the rim inwards */
  inside: readonly string[];
  flesh: string;
}

const scallop = (w: number, h: number, waves: number, deepness: number): Dot[] => Array.from({ length: waves * 4 + 1 }, (_, i) => {
  const angle = Math.PI + (i / (waves * 4)) * Math.PI;
  const r = 1 + deepness * Math.cos(i * (Math.PI / 2));
  return [Math.cos(angle) * w * r, Math.sin(angle) * h * r];
});

/** The lid, seen from inside, with its bands */
function lid(pen: Pen, { shell, rib, inside }: Shop, high: number) {
  const outer = scallop(0.84, high, 9, 0.035);
  pen.poly(shell, [...outer, [0.5, 0.12], [-0.5, 0.12]]);
  for (let i = 1; i < 9; i++) {
    const [x, y] = polar(1, Math.PI + (i / 9) * Math.PI);
    pen.line(rib, 0.034, [x * 0.75, y * high * 0.88], [x * 0.83, y * high * 0.99]);
  }
  inside.forEach((color, i) => {
    const t = 0.87 - i * 0.17;
    pen.form(color, (c) => {
      c.ellipse(0, 0.02, 0.84 * t, high * t, 0, Math.PI, TAU);
      c.lineTo(0.5 * t, 0.1);
      c.lineTo(-0.5 * t, 0.1);
      c.closePath();
    }, i ? 0 : undefined);
  });
}

/** The lower half in front, a bowl with ridges */
function bowl(pen: Pen, { shell, rib, flesh }: Shop) {
  const edge = scallop(0.86, 0.46, 9, 0.03).map(([x, y]): Dot => [x, -y]);
  pen.poly(shell, edge);
  pen.clip((c) => {
    edge.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    c.closePath();
  }, () => {
    for (let i = 0; i < 5; i++) pen.arc(rib, 0.05, 0, -0.62, 0.62 + i * 0.12, 0.05 * Math.PI, 0.95 * Math.PI);
  });
  pen.limb(flesh, [[-0.76, 0.02], [-0.38, 0.06], [0, 0.03], [0.38, 0.06], [0.76, 0.02]], [0.055, 0.075, 0.07, 0.075, 0.055]);
}

interface Counter {
  pen: Pen;
  shop: Shop;
  tone: (n: number) => string;
  jewel: (n: number) => string;
  gold: string;
}

/** The oyster looks out over the counter */
function keeper(pen: Pen, x: number, shut = false, open = false) {
  eyes(pen, x, -0.03, 0.09, 0.042, shut);
  mouth(pen, x, 0.075, 0.04, open);
}

const cushion = (pen: Pen, color: string, x: number, y: number, w: number) => pen.blob(color, [[x - w, y - 0.05], [x, y - 0.02], [x + w, y - 0.05], [x + w * 0.9, y + 0.09], [x, y + 0.07], [x - w * 0.9, y + 0.09]]);

const seahorse = (pen: Pen, color: string, trim: string, held?: (pen: Pen) => void) => {
  pen.limb(color, [[0.02, -0.44], [0.12, -0.2], [0.02, 0.02], [-0.1, 0.12], [-0.02, 0.2], [0.05, 0.13]], [0.1, 0.13, 0.085, 0.055, 0.04, 0.025]);
  pen.poly(trim, [[-0.1, -0.3], [-0.26, -0.22], [-0.08, -0.12]]);
  for (let i = 0; i < 3; i++) pen.line(trim, 0.028, [0.06, -0.26 + i * 0.09], [0.21, -0.24 + i * 0.09]);
  for (const [x, y] of [[-0.1, -0.68], [0.0, -0.74], [0.09, -0.7]]) pen.poly(trim, [[x - 0.05, y + 0.08], [x, y - 0.06], [x + 0.05, y + 0.08]]);
  pen.ball(color, 0.02, -0.56, 0.135, 0.125);
  pen.limb(color, [[0.1, -0.54], [0.31, -0.48]], [0.06, 0.05]);
  pen.ball(pen.look.pale, 0.06, -0.59, 0.045);
  pen.disc(pen.look.ink, 0.07, -0.59, 0.026);
  if (held) pen.at(0.32, -0.26, 1, held);
};

const crab = (pen: Pen, color: string, up: readonly [number, number], mood: 'smile' | 'open' | 'closed', on?: (pen: Pen) => void) => {
  for (const s of [-1, 1]) for (const [x, y] of [[0.4, 0.02], [0.36, 0.1], [0.28, 0.14]]) pen.limb(color, [[s * 0.16, -0.06], [s * (x - 0.08), -0.08], [s * x, y]], [0.035, 0.03, 0.015]);
  for (const s of [-1, 1]) {
    const y = s < 0 ? up[0] : up[1];
    pen.limb(color, [[s * 0.2, -0.16], [s * 0.38, -0.2], [s * 0.36, y]], [0.05, 0.045, 0.05]);
    pen.form(color, (c) => {
      c.arc(s * 0.36, y - 0.08, 0.12, -Math.PI / 2 + 0.36, Math.PI * 1.5 - 0.36);
      c.lineTo(s * 0.36, y - 0.08);
      c.closePath();
    });
    if (s > 0 && on) pen.at(0.36, y - 0.02, 1, on);
  }
  for (const s of [-1, 1]) pen.line(color, 0.035, [s * 0.08, -0.26], [s * 0.09, -0.36]);
  pen.blob(color, [[-0.28, -0.14], [-0.17, -0.28], [0.17, -0.28], [0.28, -0.14], [0.16, 0.02], [-0.16, 0.02]]);
  eyes(pen, 0, -0.38, 0.09, 0.036, mood === 'closed');
  mouth(pen, 0, -0.12, 0.05, mood === 'open');
};

const octopus = (pen: Pen, color: string, spot: string, ends: readonly Dot[], shut = false) => {
  ends.forEach(([x, y], i) => pen.limb(color, [[(i - (ends.length - 1) / 2) * 0.1, -0.12], [x * 0.7, Math.max(0, y) * 0.5 + 0.0], [x, y]], [0.075, 0.06, 0.035]));
  pen.blob(color, [[0, -0.62], [0.22, -0.48], [0.2, -0.2], [0.14, -0.06], [-0.14, -0.06], [-0.2, -0.2], [-0.22, -0.48]]);
  for (const [x, y, r] of [[-0.1, -0.5, 0.034], [0.04, -0.54, 0.026], [0.13, -0.44, 0.03]]) pen.disc(spot, x, y, r);
  eyes(pen, 0, -0.27, 0.085, 0.036, shut);
  mouth(pen, 0, -0.16, 0.04);
};

const fish = (pen: Pen, color: string, trim: string, mood: 'smile' | 'open' = 'smile') => {
  pen.blob(trim, [[-0.24, 0], [-0.44, -0.18], [-0.39, 0], [-0.44, 0.18]]);
  pen.blob(trim, [[-0.14, -0.14], [0.0, -0.32], [0.16, -0.14]]);
  const body = (c: Ctx) => c.ellipse(0, 0, 0.3, 0.21, 0, 0, TAU);
  pen.form(color, body);
  pen.clip(body, () => {
    for (const x of [-0.18, -0.04]) pen.flat(trim, x, -0.3, 0.06, 0.6);
  });
  pen.ball(pen.look.pale, 0.16, -0.05, 0.056);
  pen.disc(pen.look.ink, 0.175, -0.05, 0.032);
  mouth(pen, 0.21, 0.075, 0.034, mood === 'open');
};

const SCENES: readonly ((counter: Counter) => void)[] = [
  // The crab tries a ring on. It fits, now it has to come off again
  ({ pen, shop, tone, jewel, gold }) => {
    lid(pen, shop, 0.8);
    for (const [i, x, y] of [[0, -0.34, -0.36], [1, 0, -0.48], [2, 0.34, -0.36]]) ringOf(pen, gold, jewel(i), x, y, 0.075);
    pearl(pen, jewel(3), -0.24, -0.13, 0.14);
    bowl(pen, shop);
    keeper(pen, 0.22);
    pen.at(1.12, 0.36, 1.06, (p) => crab(p, tone(0), [-0.42, -0.24], 'open', (q) => ringOf(q, gold, jewel(4), 0, 0.02, 0.09)), 0, true);
  },
  // Strawberry. The label says something else
  ({ pen, shop, tone, jewel }) => {
    lid(pen, shop, 0.86);
    cushion(pen, tone(2), 0, -0.14, 0.32);
    sweet(pen, near(pen.look, 356, 0.6), pen.look.pale, 0, -0.32, 0.17);
    for (const x of [-0.44, 0.44]) pearl(pen, jewel(x > 0 ? 1 : 2), x, -0.16, 0.12);
    bowl(pen, shop);
    keeper(pen, 0, true);
    pen.at(1.14, -0.2, 1.1, (p) => fish(p, tone(0), tone(1), 'open'), 0, true);
    pen.disc(tone(0), 1.0, -0.6, 0.02);
  },
  // A sea horse asks. The other one has known since Tuesday
  ({ pen, shop, tone, jewel, gold }) => {
    lid(pen, shop, 0.74);
    for (let i = 0; i < 7; i++) pearl(pen, jewel(1), Math.cos(Math.PI * (0.1 + i * 0.133)) * 0.36, -0.5 + Math.sin(Math.PI * (0.1 + i * 0.133)) * 0.26, 0.06);
    bowl(pen, shop);
    keeper(pen, 0, true);
    pen.at(-1.16, 0.18, 1.1, (p) => seahorse(p, tone(0), tone(1), (q) => {
      q.box(tone(3), -0.09, -0.02, 0.18, 0.09, 0.02);
      ringOf(q, gold, jewel(0), 0, -0.07, 0.05);
    }));
    pen.at(1.16, 0.18, 1.1, (p) => seahorse(p, tone(2), tone(3)), 0, true);
    pen.form(near(pen.look, 356, 0.58), (c) => {
      c.moveTo(1.12, -0.74);
      c.bezierCurveTo(0.9, -0.94, 1.06, -1.04, 1.12, -0.92);
      c.bezierCurveTo(1.18, -1.04, 1.34, -0.94, 1.12, -0.74);
    });
  },
  // The thief. The shop has simply shut
  ({ pen, shop, tone, jewel }) => {
    pen.limb(tone(0), [[0.3, 0.06], [0.72, 0.0], [0.98, -0.02]], [0.075, 0.08, 0.09]);
    pearl(pen, jewel(0), 0.6, 0.34, 0.1);
    const outer = scallop(0.86, 0.42, 9, 0.035);
    pen.at(0, 0.02, 1, (p) => {
      p.poly(shop.shell, [...outer, [0.8, 0.05], [-0.8, 0.05]]);
      p.clip((c) => {
        outer.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
        c.closePath();
      }, () => {
        for (let i = 0; i < 5; i++) p.arc(shop.rib, 0.05, 0, 0.66, 0.66 + i * 0.115, 1.05 * Math.PI, 1.95 * Math.PI);
      });
      bowl(p, shop);
      keeper(p, -0.34);
    });
    pen.at(1.2, 0.34, 1.06, (p) => {
      octopus(p, tone(0), tone(1), [[-0.42, 0.06], [-0.2, 0.12], [0.2, 0.12], [0.42, 0.04], [0.4, -0.3]]);
      // A mask, for the business
      p.box(p.look.ink, -0.2, -0.34, 0.4, 0.14, 0.06);
      eyes(p, 0, -0.27, 0.085, 0.034);
    });
  },
  // Which one goes with eight arms? All of them
  ({ pen, shop, tone, jewel }) => {
    lid(pen, shop, 0.84);
    pearl(pen, jewel(2), 0, -0.26, 0.24);
    for (const x of [-0.42, 0.42]) pearl(pen, jewel(x > 0 ? 3 : 0), x, -0.12, 0.1);
    bowl(pen, shop);
    keeper(pen, 0);
    pen.at(-1.18, 0.3, 1.1, (p) => {
      octopus(p, tone(0), tone(1), [[-0.42, -0.34], [-0.4, 0.04], [-0.16, 0.14], [0.16, 0.14], [0.4, 0.02], [0.42, -0.36]], true);
      for (const [i, x, y] of [[0, -0.42, -0.36], [1, -0.4, 0.02], [2, 0.41, 0.0], [3, 0.42, -0.38]]) pearl(p, jewel(i), x, y, 0.066);
      for (let i = 0; i < 5; i++) pearl(p, jewel(4), -0.13 + i * 0.065, -0.09 + Math.sin((i / 4) * Math.PI) * 0.05, 0.038);
    });
  },
  // Repairs while you wait
  ({ pen, shop, tone, jewel, gold }) => {
    lid(pen, shop, 0.8);
    pen.line(gold, 0.03, [-0.42, -0.2], [-0.42, -0.5], [0.42, -0.5], [0.42, -0.2]);
    for (let i = 0; i < 5; i++) {
      const x = -0.32 + i * 0.16;
      pen.line(gold, 0.018, [x, -0.5], [x, -0.38 + (i % 2) * 0.08]);
      pearl(pen, jewel(i), x, -0.32 + (i % 2) * 0.08, 0.066);
    }
    pearl(pen, jewel(5), 0.1, -0.08, 0.09);
    bowl(pen, shop);
    keeper(pen, -0.2, true);
    // A snail looks through a glass for an hour
    pen.at(1.12, 0.4, 1.06, (p) => {
      p.limb(tone(1), [[0.36, -0.02], [0.0, -0.03], [-0.24, -0.08], [-0.32, -0.3]], [0.05, 0.075, 0.08, 0.075]);
      p.ball(tone(0), 0.08, -0.26, 0.24);
      p.curve(light(p.look, tone(0), 0.5), 0.05, [[0.29, -0.2], [0.08, -0.07], [-0.08, -0.26], [0.08, -0.4], [0.18, -0.26], [0.08, -0.22]]);
      p.disc(p.look.ink, -0.35, -0.33, 0.024);
      p.arc(gold, 0.035, -0.52, -0.36, 0.11, 0, TAU);
      p.disc(withAlpha('#ffffff', 0.4), -0.52, -0.36, 0.1);
      p.line(gold, 0.035, [-0.46, -0.26], [-0.36, -0.12]);
      for (const x of [-0.36, -0.27]) p.line(tone(1), 0.03, [x, -0.38], [x + 0.01, -0.5]);
    });
  },
];

const WIDE = 2.92;
const HIGH = 1.78;

// scheme-mode: semantic — bg tints the deep water, foregrounds shells, customers and corals, pearls and nacre stay pale
export const pearlOysterJewellers: PatternGenerator = {
  name: 'pearl-oyster-jewellers',
  displayName: 'Pearl Oyster Jewellers',
  description:
    'Each oyster runs a jewellery shop and lets nobody look for long: a crab tries a ring on his claw, one pearl is a boiled sweet, a sea horse proposes, and a thief is caught because the shop simply shuts.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const oysterSize = getParam(options, paramDefs, 'oysterSize');
    const pearlTones = getParam(options, paramDefs, 'pearlTones');
    const customers = getParam(options, paramDefs, 'customers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.246, 60);
    const [slideX, slideY, first, stride, hue, tide] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const reefAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0105);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const water = single ? by(night ? 0.14 : 0.3) : lerpColor(near(look, 205, night ? 0.24 : 0.34), bg, night ? 0.2 : 0.06);
    const current = lerpColor(water, pale, 0.08);
    const sand = single ? by(night ? 0.4 : 0.56) : lerpColor(near(look, 38, 0.6), water, 0.3);
    const colors = Array.from({ length: Math.max(5, brights.length) }, (_, i) => toned(look, ring(brights, i + Math.floor(hue * brights.length)), single ? [0.62, 0.8, 0.7][i % 3] : [0.58, 0.68, 0.5][i % 3]));
    const white = lerpColor(pale, '#ffffff', 0.45);
    // Six tones of pearl, each of them quiet
    const PEARLS = single ? [by(1), by(0.8), by(0.16), by(0.9), by(0.5), by(0.7)] : [white, lerpColor(near(look, 350, 0.76), white, 0.4), lerpColor(ink, near(look, 280, 0.4), 0.4), lerpColor(near(look, 44, 0.8), white, 0.25), lerpColor(near(look, 170, 0.7), white, 0.3), lerpColor(near(look, 270, 0.7), white, 0.35)];
    const gold = single ? by(0.92) : near(look, 44, 0.7);
    const hop = pick([2, 3], stride);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    pen.flat(water, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    // Broad currents behind everything
    for (const row of repeats(offY, HIGH, halfY, HIGH)) for (const i of [0, 1, 2]) pen.curve(current, 0.13, repeats(offX, 0.6, halfX, 1.2).map((n): Dot => [offX + n * 0.6, offY + row * HIGH - 0.5 - i * 0.42 + Math.sin(n * 0.8 + row + i * 1.7 + tide * TAU) * 0.09]));
    for (const row of repeats(offY, HIGH, halfY, HIGH)) {
      const floor = offY + row * HIGH;
      if (floor - HIGH - 0.4 > halfY || floor + 0.7 < -halfY) continue;
      // The bank of sand and stones on which the shops stand
      const bank = (x: number) => floor + 0.3 + 0.07 * Math.sin((x - offX) * 1.3 + row * 2);
      const edge = repeats(offX, 0.35, halfX, 0.7).map((n): Dot => [offX + n * 0.35, bank(offX + n * 0.35)]);
      pen.form(sand, (c) => {
        edge.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
        for (const [x, y] of [...edge].reverse()) c.lineTo(x, y + 0.3 + 0.05 * Math.sin((x - offX) * 2.1 + row));
        c.closePath();
      });
      const shift = offX + wrapIndex(row, 2) * WIDE * 0.5;
      const cells = repeats(shift, WIDE, halfX, WIDE);
      for (const col of cells) {
        const [a, b, c, d] = rolls(reefAt(row, col), 4);
        // Corals between the shops
        const x = shift + (col + 0.5) * WIDE + (a - 0.5) * 0.2;
        const y = bank(x) + 0.1;
        const coral = distinct(water, [ring(colors, col + row), ring(colors, col + row + 1), pale], 70);
        const other = distinct(water, [ring(colors, col + row + 2), ring(colors, col + row + 3), pale], 70);
        for (const [tx, ty] of [[-0.3, -0.52], [-0.12, -0.78], [0.1, -0.66], [0.28, -0.46]]) {
          pen.limb(coral, [[0 + x, y], [x + tx * 0.6, y + ty * 0.5], [x + tx, y + ty * (0.86 + b * 0.24)]], [0.07, 0.055, 0.045]);
        }
        for (const [sx, r] of [[-0.42, 0.13], [0.4, 0.17]]) pen.ball(c < 0.5 ? other : lerpColor(sand, ink, 0.24), x + sx, y - 0.02, r, r * 0.8);
        // The next ones are waiting already
        if (d < customers) pen.at(x + 0.04, y - 1.02 - b * 0.1, 0.72, (p) => fish(p, other, coral, a < 0.5 ? 'open' : 'smile'), (b - 0.5) * 0.3, c < 0.5);
        else for (let i = 0; i < 3; i++) pen.arc(pale, 0.02, x + 0.1 + (i % 2) * 0.1, y - 1.0 - i * 0.17, 0.035 + i * 0.012, 0, TAU);
      }
      for (const n of repeats(offX, 0.41, halfX, 0.41)) {
        const x = offX + n * 0.41;
        pen.disc(lerpColor(sand, n % 2 ? pale : ink, 0.3), x, bank(x) + 0.14 + wrapIndex(n * 3, 4) * 0.05, 0.05, 0.03);
      }
      for (const col of cells) {
        const x = shift + col * WIDE;
        if (Math.abs(x) > halfX + 1.7) continue;
        const [here, flip, tint, , paint] = rolls(placeAt(row, col), 5);
        const own = Math.floor(tint * 5);
        const shell = distinct(water, [ring(colors, own + 4), ring(colors, own + 3), pale], 70);
        const tone = (n: number) => distinct(water, [ring(colors, own + n), ring(colors, own + n + 1), pale], 70);
        const nacre = [white, lerpColor(white, ring(colors, own + 1), 0.26), lerpColor(white, near(look, 280, 0.6), 0.34), lerpColor(white, near(look, 190, 0.5), 0.5)];
        const shop: Shop = { shell, rib: deep(look, shell, 0.26), inside: single ? [by(1), by(0.88), by(0.76), by(0.62)] : nacre, flesh: single ? by(0.86) : lerpColor(near(look, 14, 0.7), pale, 0.4) };
        const what = wrapIndex(col + row * hop + Math.floor(first * SCENES.length), SCENES.length);
        const jewel = (n: number) => PEARLS[wrapIndex(n + Math.floor(paint * 6), 6) % pearlTones];
        const centre = [0.4, 0.36, 0, 0.4, -0.4, 0.4][what];
        const mirrored = flip < 0.5;
        pen.at(x + (mirrored ? centre : -centre), floor - 0.03, oysterSize, (p) => {
          if (here < customers) SCENES[what]({ pen: p, shop, tone, jewel, gold });
          else {
            // Closed for lunch
            p.at(0, 0, 0.94, (q) => {
              lid(q, shop, 0.5);
              pearl(q, jewel(0), 0, -0.12, 0.17);
              bowl(q, shop);
              keeper(q, 0, true);
            });
          }
        }, 0, mirrored);
      }
    }
    ctx.restore();
  },
};
