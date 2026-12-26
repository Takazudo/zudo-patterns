import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bearPlans', label: 'Bear Coats (how many)', min: 2, max: 6, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'potPlans', label: 'Pot Plans (how many)', min: 2, max: 8, step: 1, defaultValue: 8 },
  granularityParam({ min: 0.8 }),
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
  /** Darker tones that were mixed already: every rim needs one */
  mixed: Map<string, string>;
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
    mixed: new Map(),
  };
}

function deep({ ink, mixed }: Look, color: string, by = 0.3): string {
  const key = `${color}${by}`;
  const known = mixed.get(key);
  if (known) return known;
  const tone = lerpColor(color, ink, by);
  mixed.set(key, tone);
  return tone;
}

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
  /** A form with a darker crescent on the side away from the light */
  solid(color: string, trace: (ctx: Ctx) => void, dx: number, dy: number, dark = deep(this.look, color, 0.2), rim = this.rim) {
    const { ctx } = this;
    this.form(color, trace, rim);
    if (this.pixel * Math.max(Math.abs(dx), Math.abs(dy)) < 1) return;
    this.clip(trace, () => {
      ctx.beginPath();
      ctx.rect(-50, -50, 100, 100);
      ctx.translate(-dx, -dy);
      trace(ctx);
      ctx.fillStyle = dark;
      ctx.fill('evenodd');
    });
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

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

/** The plane around the middle of the picture, in drawing units. The caller ends it with `ctx.restore()`. */
function stageOf(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number, rim: number) {
  const { width, height } = options;
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { unit, pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

/** The scattered order of `count` things, so that neighbours differ */
function orderOf(rand: Rand, count: number): number[] {
  const own = forkRand(rand);
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(own() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

/** A bee that flies to the right, about one unit long */
function drawBee(pen: Pen, yellow: string, dark: string, wing: string, mood: Mood, beat = 0) {
  const { look } = pen;
  for (const [x, turn] of [[-0.02, -0.5], [0.1, -0.05]] as const) pen.at(x, -0.2, 1, (p) => p.ball(wing, 0, -0.24, 0.13, 0.27, 0, 0.02), turn - beat * 0.3);
  const body = (c: Ctx) => traceSmooth(c, [[-0.5, 0.03], [-0.34, -0.17], [-0.05, -0.25], [0.2, -0.2], [0.3, 0], [0.2, 0.2], [-0.05, 0.25], [-0.34, 0.18]]);
  pen.poly(dark, [[-0.44, -0.05], [-0.62, 0.03], [-0.44, 0.09]], 0);
  pen.form(yellow, body, undefined, dark);
  pen.clip(body, () => {
    for (const x of [-0.4, -0.2, 0.0]) pen.curve(dark, 0.085, [[x - 0.03, -0.3], [x + 0.03, 0], [x - 0.03, 0.3]]);
  });
  pen.ball(yellow, 0.29, -0.03, 0.18, 0.18, 0, undefined);
  for (const s of [0, 1]) {
    pen.curve(dark, 0.025, [[0.3 + s * 0.09, -0.19], [0.36 + s * 0.09, -0.3], [0.42 + s * 0.1, -0.31]]);
    pen.disc(dark, 0.43 + s * 0.1, -0.31, 0.03);
    const x = 0.29 + s * 0.11;
    if (mood === 'shut' || mood === 'sleep' || mood === 'laugh') pen.arc(dark, 0.024, x, -0.04, 0.03, mood === 'laugh' ? Math.PI : 0, mood === 'laugh' ? TAU : Math.PI);
    else pen.disc(dark, x, -0.05, 0.023, 0.032);
  }
  if (mood === 'open') pen.disc(dark, 0.35, 0.06, 0.03, 0.035);
  else pen.arc(dark, 0.022, 0.35, 0.02, 0.045, 0.2, Math.PI - 0.2);
  pen.disc(lerpColor(yellow, near(look, 8, 0.5), look.single ? 0.1 : 0.4), 0.23, 0.04, 0.035, 0.025);
}

// ── The tiling ─────────
// Bears stand over bears and pots over pots, one beside the other. SIDE is the flank of a bear from the
// corner at its ear down to the corner at its foot, and at the same time the flank of the pot next to it.
// EARS and LID close the top. The same lines are the bottom of the tile above: the ears come up between
// the feet and the tail of the bear above, and the knob of a lid stands under the hollow foot of a pot.

const STEP = 1.2;
const DOWN = 2.06;
const SIDE: readonly Dot[] = [[0.44, 0], [0.57, 0.18], [0.63, 0.44], [0.55, 0.68], [0.39, 0.84], [0.4, 1.06], [0.55, 1.3], [0.71, 1.52], [0.77, 1.74], [0.66, 1.95], [0.44, DOWN]];
const EARS: readonly Dot[] = [[0, -0.06], [0.14, -0.06], [0.24, -0.17], [0.36, -0.23], [0.47, -0.15], [0.44, 0]];
const LID: readonly Dot[] = [[0, -0.27], [0.09, -0.23], [0.1, -0.13], [0.24, -0.1], [0.5, -0.07], [0.76, 0]];

const lineOf = (knots: readonly Dot[], steps: number): Dot[] => sampleLimb(knots, [0], steps).map(([x, y]): Dot => [x, y]);
const mirrored = (half: readonly Dot[]): Dot[] => [...half, ...half.slice(1, -1).map(([x, y]): Dot => [-x, y]).reverse()];

/** Both outlines from the same three lines. The origin is in the middle between the upper corners. */
function outlines(steps: number): { bear: Dot[]; pot: Dot[] } {
  const [side, ears, lid] = [SIDE, EARS, LID].map((knots) => lineOf(knots, steps));
  const under = (top: readonly Dot[]) => [...top].reverse().map(([x, y]): Dot => [x, y + DOWN]);
  return {
    bear: mirrored([...ears, ...side.slice(1), ...under(ears).slice(1)]),
    pot: mirrored([...lid, ...side.slice(1).map(([x, y]): Dot => [STEP - x, y]), ...under(lid).slice(1)]),
  };
}

const polyOf = (points: readonly Dot[]) => (ctx: Ctx) => {
  points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
  ctx.closePath();
};

interface Honey {
  look: Look;
  line: string;
  white: string;
  honey: string;
  shine: string;
}

type Joke = 'none' | 'asleep' | 'paw' | 'lick';

function bear(pen: Pen, { look, line, white, honey, shine }: Honey, trace: (c: Ctx) => void, fur: string, mark: string, plan: number, mood: Mood, joke: Joke) {
  pen.form(fur, trace, 0);
  const belly = lerpColor(fur, white, 0.5);
  if (pen.pixel < 13) {
    pen.disc(belly, 0, 1.4, 0.3, 0.36);
    pen.disc(belly, 0, 0.55, 0.22, 0.16);
    return;
  }
  const dark = deep(look, fur, 0.3);
  const inner = lerpColor(fur, look.single ? white : near(look, 356, 0.66), 0.55);
  pen.clip(trace, () => {
    pen.stroke(dark, 0.12, trace);
    // Coats
    if (plan === 1) for (const y of [1.12, 1.36, 1.6, 1.84]) pen.curve(mark, 0.09, [[-0.8, y - 0.06], [0, y + 0.05], [0.8, y - 0.06]]);
    else if (plan === 2) for (const [x, y, r] of [[-0.5, 1.4, 0.11], [0.52, 1.5, 0.1], [-0.42, 1.72, 0.08], [0.33, 1.18, 0.07], [-0.3, 1.12, 0.07], [0.4, 0.2, 0.09], [-0.48, 0.34, 0.07]]) pen.disc(mark, x, y, r);
    else if (plan === 3) for (const s of [-1, 1]) pen.disc(mark, s * 0.24, 0.36, 0.19, 0.22, s * 0.3);
    else if (plan === 4) pen.blob(white, [[-0.34, 0.92], [0, 1.18], [0.34, 0.92], [0.12, 0.84], [-0.12, 0.84]], 0);
    else if (plan === 5) pen.flat(mark, -1, 1.02, 2, 0.98);
    for (const s of [-1, 1]) pen.disc(inner, s * 0.35, -0.06, 0.09, 0.1);
  });
  pen.ball(plan === 5 ? lerpColor(mark, white, 0.4) : belly, 0, 1.42, 0.33, 0.38, 0, 0);
  if (plan === 5) for (const y of [1.2, 1.42, 1.64]) pen.disc(line, 0, y, 0.035);
  // Soles
  for (const s of [-1, 1]) {
    pen.ball(fur, s * 0.5, 1.72, 0.2, 0.22, 0, 0.026);
    pen.disc(inner, s * 0.5, 1.77, 0.1, 0.09);
    for (const [x, y] of [[-0.1, 1.62], [0, 1.58], [0.1, 1.62]]) pen.disc(inner, s * 0.5 + x, y, 0.034);
  }
  // Arms. One of them may have business next door.
  const arm = (s: number, to: Dot, by: Dot) => pen.limb(fur, [[s * 0.33, 1.0], by, to], [0.1, 0.1, 0.105], 0.028);
  if (joke === 'lick') {
    arm(-1, [-0.2, 1.3], [-0.42, 1.26]);
    arm(1, [0.16, 0.78], [0.42, 1.12]);
    pen.disc(honey, 0.16, 0.74, 0.085, 0.07);
  } else {
    arm(-1, [-0.17, 1.34], [-0.42, 1.27]);
    if (joke !== 'paw') arm(1, [0.17, 1.34], [0.42, 1.27]);
  }
  // Face
  const muzzle = lerpColor(fur, white, 0.62);
  pen.ball(muzzle, 0, 0.55, 0.25, 0.19, 0, 0);
  const tone = distinct(plan === 3 ? mark : fur, [line, white], 90);
  const nose = distinct(muzzle, [line, white], 90);
  for (const s of [-1, 1]) {
    const x = s * 0.22;
    if (mood === 'sleep') pen.arc(tone, 0.034, x, 0.32, 0.06, 0.1, Math.PI - 0.1);
    else if (mood === 'laugh' || mood === 'shut') pen.arc(tone, 0.034, x, 0.38, 0.06, Math.PI + 0.1, TAU - 0.1);
    else {
      pen.disc(tone, x, 0.35, 0.048, 0.062);
      pen.disc(distinct(tone, [white, line], 90), x + 0.015, 0.325, 0.016);
    }
    pen.disc(inner, s * 0.38, 0.5, 0.07, 0.05);
  }
  pen.disc(nose, 0, 0.47, 0.085, 0.06);
  if (mood === 'open') pen.disc(nose, 0, 0.63, 0.05, 0.055);
  else for (const s of [-1, 1]) pen.arc(nose, 0.028, s * 0.055, 0.56, 0.055, 0.1, Math.PI - 0.1);
  if (joke === 'lick') pen.limb(near(look, 352, 0.6), [[0.05, 0.62], [0.12, 0.7]], [0.045, 0.045], 0.014);
  if (joke === 'asleep') { // The dream was sweet and so is the nose
    pen.blob(honey, [[-0.13, 0.42], [0, 0.36], [0.13, 0.42], [0.14, 0.54], [0.08, 0.6], [0.07, 0.72], [0.03, 0.72], [0.01, 0.58], [-0.1, 0.57]], 0.018);
    pen.disc(shine, -0.05, 0.43, 0.026, 0.018);
  }
}

function pot(pen: Pen, { look, line, white, honey, shine }: Honey, trace: (c: Ctx) => void, glaze: string, mark: string, plan: number, runs: readonly number[]) {
  pen.form(glaze, trace, 0);
  if (pen.pixel >= 13) pen.clip(trace, () => {
    pen.stroke(deep(look, glaze, 0.24), 0.12, trace);
    const wave = (y: number, w: number, tone: string) => pen.line(tone, w, ...Array.from({ length: 11 }, (_, i): Dot => [-1 + i * 0.2, y + (i % 2 ? 0.07 : -0.07)]));
    if (plan === 0) for (const y of [0.62, 0.92, 1.22, 1.5]) pen.flat(mark, -1, y, 2, 0.13);
    else if (plan === 1) for (let j = 0; j < 5; j++) for (let i = -3; i < 4; i++) pen.disc(mark, (i + (j % 2) / 2) * 0.32, 0.6 + j * 0.25, 0.075);
    else if (plan === 2) for (const y of [0.68, 0.94, 1.2, 1.46]) wave(y, 0.09, mark);
    else if (plan === 3) { // A bee on the label
      pen.ball(white, 0, 1.0, 0.38, 0.32, 0, 0.022);
      pen.at(0.02, 1.04, 0.52, (p) => drawBee(p, honey, line, light(look, glaze, 0.7), 'smile'));
    } else if (plan === 4) for (const x of [-0.5, 0, 0.5]) pen.at(x, x ? 0.86 : 1.12, 0.17, (p) => {
      for (let i = 0; i < 5; i++) p.disc(mark, ...polar(0.62, (i / 5) * TAU - 1.57), 0.46);
      p.disc(honey, 0, 0, 0.36);
    });
    else if (plan === 5) { for (let j = 0; j < 5; j++) for (let i = -4; i < 4; i++) if ((i + j) % 2) pen.flat(mark, i * 0.22, 0.6 + j * 0.2, 0.22, 0.2); }
    else if (plan === 6) for (let i = -3; i < 4; i++) pen.curve(mark, 0.1, [[i * 0.26, 0.4], [i * 0.32, 0.9], [i * 0.15, 1.75]]);
    else pen.at(0, 1.05, 0.4, (p) => p.form(mark, (c) => {
      c.moveTo(0, 0.9);
      c.bezierCurveTo(-1.5, -0.1, -0.8, -1.15, 0, -0.45);
      c.bezierCurveTo(0.8, -1.15, 1.5, -0.1, 0, 0.9);
    }, 0.05));
    pen.flat(deep(look, glaze, 0.3), -1, 1.76, 2, 0.07);
    // The lid sits on the honey, and there is always too much of it
    pen.form(honey, (c) => {
      c.moveTo(-1, 0.12);
      c.lineTo(-1, 0.3);
      runs.forEach((run, i) => {
        const x = -0.72 + i * 0.36;
        const low = 0.42 + run * 0.62;
        c.lineTo(x - 0.1, 0.32);
        c.lineTo(x - 0.1, low);
        c.arc(x, low, 0.1, Math.PI, 0, true);
        c.lineTo(x + 0.1, 0.36);
        c.quadraticCurveTo(x + 0.18, 0.26, x + 0.26, 0.36);
      });
      c.lineTo(1, 0.12);
      c.closePath();
    }, 0.022);
    runs.forEach((run, i) => pen.line(shine, 0.035, [-0.76 + i * 0.36, 0.3], [-0.76 + i * 0.36, 0.34 + run * 0.5]));
    pen.box(lerpColor(glaze, white, 0.35), -0.9, -0.02, 1.8, 0.2, 0.05, 0.024);
    pen.ball(lerpColor(glaze, white, 0.35), 0, -0.2, 0.11, 0.09, 0, 0);
  });
  else pen.flat(honey, -0.55, 0.1, 1.1, 0.4, 0.1);
  pen.limb(withAlpha(white, 0.6), [[-0.66, 0.82], [-0.65, 1.02], [-0.55, 1.22]], [0.024, 0.04, 0.02], 0);
}

export const bearAndHoneyTiles: PatternGenerator = {
  name: 'bear-and-honey-tiles',
  displayName: 'Bear and Honey Tiles',
  description:
    'Between two bears there is always exactly one pot, because anything else would mean trouble. One paw is in the pot next door, one bear has fallen asleep with a sweet nose, and a bee has landed on the joint and guards the border.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const bearPlans = Math.round(getParam(options, paramDefs, 'bearPlans'));
    const potPlans = Math.round(getParam(options, paramDefs, 'potPlans'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const { pen, halfX, halfY } = stageOf(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.206 * tileSize, 32 * tileSize, 0.024);
    const [slideX, slideY, firstJoke, firstBear, firstPot] = rolls(forkRand(rand), 5);
    const tileAt = forkPlaces(rand);
    const [coats, pots] = [orderOf(rand, 6), orderOf(rand, 8)];

    const line = lerpColor(ink, near(look, 24, 0.16), 0.2);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
    const honey = single ? toned(look, look.brights[0], 0.9) : near(look, 44, 0.76);
    const things: Honey = { look, line, white, honey, shine: lerpColor(honey, white, 0.65) };
    // Bears are earthy, pots are glazed
    const furs = single
      ? [0.34, 0.5, 0.42, 0.26].map((level) => toned(look, look.brights[0], level))
      : [near(look, 22, 0.42), near(look, 30, 0.58), lerpColor(ink, near(look, 20, 0.4), 0.45), lerpColor(pale, near(look, 34, 0.7), 0.3), near(look, 12, 0.5), lerpColor(ink, pale, 0.5)];
    const glazes = (single ? [0.7, 0.62, 0.78] : [0.56, 0.48]).flatMap((level) => [150, 205, 285, 340, 180].map((hue) => near(look, hue, night ? level + 0.06 : level)));

    const { bear: bearLine, pot: potLine } = outlines(pen.pixel > 90 ? 7 : pen.pixel > 40 ? 4 : 2);
    const [bearTrace, potTrace] = [polyOf(bearLine), polyOf(potLine)];
    const wide = STEP * 2;
    const [offX, offY] = [(slideX - 0.5) * wide, (slideY - 0.5) * DOWN];
    const [col0, col1] = [Math.floor((-halfX - offX) / wide) - 1, Math.ceil((halfX - offX) / wide) + 1];
    const [row0, row1] = [Math.floor((-halfY - offY) / DOWN) - 1, Math.ceil((halfY - offY) / DOWN)];
    const seam = Math.max(0.055, 1.5 / pen.pixel);

    const later: (() => void)[] = [];
    for (let row = row0; row <= row1; row++) for (let col = col0; col <= col1; col++) {
      const own = rolls(tileAt(row, col), 9);
      const [x, y] = [offX + col * wide, offY + row * DOWN];
      const story = wrap(col + row * 3 + Math.floor(firstJoke * 7), 7);
      const joke: Joke = story === 1 ? 'asleep' : story === 3 ? 'paw' : story === 5 ? 'lick' : 'none';
      const fur = furs[wrap(col + row * 2 + Math.floor(firstBear * 6), furs.length)];
      const plan = coats[wrap(col * 2 + row + Math.floor(firstBear * 6), bearPlans)];
      const mark = distinct(fur, plan === 5 ? [glazes[wrap(col + row * 3 + 2, glazes.length)], white, line] : [lerpColor(fur, line, 0.5), lerpColor(fur, white, 0.5), line, white], 60);
      if (Math.abs(x) < halfX + 0.9) pen.at(x, y, 1, (p) => bear(p, things, bearTrace, fur, mark, plan, joke === 'asleep' ? 'sleep' : joke === 'paw' ? 'shut' : joke === 'lick' ? 'laugh' : pick(['smile', 'laugh', 'smile', 'open'] as const, own[0]), joke));
      const glaze = glazes[wrap(col * 2 + row * 3 + Math.floor(firstPot * 10), glazes.length)];
      const pattern = pots[wrap(col + row * 3 + Math.floor(firstPot * 8), potPlans)];
      const px = x + STEP;
      if (Math.abs(px) < halfX + 0.95) pen.at(px, y, 1, (p) => pot(p, things, potTrace, glaze, distinct(glaze, [wrap(col + row, 2) ? white : lerpColor(glaze, white, 0.6), line], 70), pattern, own.slice(1, 6)));
      if (Math.abs(x) > halfX + 2.4) continue;
      if (joke === 'paw') later.push(() => pen.at(x, y, 1, (p) => { // Only a little
        p.limb(fur, [[0.33, 1.0], [0.62, 0.72], [0.84, 0.2]], [0.1, 0.1, 0.11], 0.05);
        p.blob(honey, [[0.7, 0.2], [0.74, 0.03], [0.88, -0.02], [0.99, 0.08], [0.97, 0.26], [0.9, 0.24], [0.88, 0.4], [0.8, 0.4], [0.78, 0.25]], 0.024);
        p.disc(things.shine, 0.82, 0.08, 0.035, 0.025);
      }));
      if (story === 6) later.push(() => pen.at(x + 0.68, y + 0.52, 0.62, (p) => drawBee(p, near(look, 48, 0.8), line, white, 'smile'), -0.12));
    }
    // One bold contour, the same between all of them
    for (let row = row0; row <= row1; row++) for (let col = col0; col <= col1; col++) {
      const [x, y] = [offX + col * wide, offY + row * DOWN];
      for (const [at, trace] of [[x, bearTrace], [x + STEP, potTrace]] as const) if (Math.abs(at) < halfX + 0.95) pen.at(at, y, 1, (p) => p.stroke(line, seam, trace));
    }
    for (const draw of later) draw();
    ctx.restore();
  },
};
