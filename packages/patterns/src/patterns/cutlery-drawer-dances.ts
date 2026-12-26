import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cutlerySize', label: 'Cutlery Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dancing', label: 'Dancing', min: 0, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'drawer', label: 'Drawer Walls', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Things shrink more slowly than the granularity grows and hardly below `smallest`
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

type Metal = readonly [shade: string, middle: string, shine: string];

interface Kit {
  look: Look;
  velvet: string;
  lace: string;
  wood: string;
  honey: string;
  silver: Metal;
  gold: Metal;
  copper: Metal;
  any: (k: number) => string;
  /** 0 = all of them stand straight, 1 = the ball */
  dancing: number;
}

interface Tool {
  metal: Metal;
  widths: readonly number[];
  /** Colour of a handle that is not metal */
  grip?: string;
  /** Drawn at the neck, upwards */
  head: (pen: Pen, metal: Metal, kit: Kit) => void;
}

interface Step {
  /** From the end of the handle to the neck */
  spine: readonly Dot[];
  turn?: number;
  feet?: readonly Dot[];
  knees?: readonly number[];
  hands?: readonly Dot[];
  bends?: readonly number[];
  shoe?: string;
  lift?: number;
}

/** A band along a smooth line, between two shares of its half width */
function ribbon(pen: Pen, color: string, points: readonly Dot[], widths: readonly number[], from: number, to: number) {
  const spots = sampleLimb(points, widths, 6);
  const side = (share: number) => spots.map(([x, y, w], i): Dot => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    return [x - Math.sin(turn) * w * share, y + Math.cos(turn) * w * share];
  });
  pen.facet(color, ...side(from), ...side(to).reverse());
}

/** A thin arm or leg. bend moves the elbow to one side. */
function thin(pen: Pen, color: string, a: Dot, b: Dot, bend: number, width = 0.013) {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const middle: Dot = [(a[0] + b[0]) / 2 - dy * bend, (a[1] + b[1]) / 2 + dx * bend];
  pen.limb(color, [a, middle, b], [width, width, width]);
}

/** One piece of cutlery that dances */
function dance(pen: Pen, kit: Kit, tool: Tool, step: Step, x = 0, y = 0, size = 1, mirror = false) {
  const { dancing, look } = kit;
  const { metal, widths, grip } = tool;
  pen.at(x, y - (step.lift ?? 0) * dancing, size, (p) => {
    const start = step.spine[0];
    const spine = step.spine.map(([sx, sy]): Dot => [start[0] + (sx - start[0]) * mix(0.12, 1, dancing), sy]);
    const neck = spine[spine.length - 1];
    const before = spine[spine.length - 2];
    const shoulder = between(before, neck, spine.length > 2 ? 0.72 : 0.86);
    (step.feet ?? []).forEach((foot, i) => {
      const hip: Dot = [start[0] + (i ? 0.016 : -0.016), start[1]];
      thin(p, metal[1], hip, foot, step.knees?.[i] ?? 0);
      p.blob(step.shoe ?? kit.any(3), [[foot[0] - 0.03, foot[1] - 0.012], [foot[0] + 0.012, foot[1] - 0.034], [foot[0] + 0.066, foot[1] - 0.004], [foot[0] + 0.05, foot[1] + 0.016], [foot[0] - 0.03, foot[1] + 0.016]]);
    });
    const hands = step.hands ?? [];
    if (hands[0]) thin(p, metal[1], shoulder, hands[0], step.bends?.[0] ?? 0.2);
    p.limb(grip ?? metal[1], spine, widths);
    ribbon(p, grip ? deep(look, grip, 0.24) : metal[0], spine, widths, 0.3, 0.98);
    ribbon(p, grip ? light(look, grip, 0.34) : metal[2], spine, widths, -0.72, -0.34);
    if (grip) for (const t of [0.2, 0.75]) p.disc(metal[2], ...between(spine[0], spine[1], t), 0.013);
    else p.disc(metal[0], start[0], start[1] - 0.012, widths[0] * 0.42, widths[0] * 0.5);
    p.at(neck[0], neck[1], 1, (q) => tool.head(q, metal, kit), Math.atan2(neck[0] - before[0], before[1] - neck[1]) + (step.turn ?? 0) * dancing);
    if (hands[1]) thin(p, metal[1], shoulder, hands[1], step.bends?.[1] ?? -0.2);
    for (const hand of hands) p.ball(metal[2], hand[0], hand[1], 0.021, 0.021, 0, 0.01);
  }, 0, mirror, pen.rim / size);
}

// ── What lies in the drawer ───────────────────────

const forkHead = (tines: number, half: number) => (pen: Pen, [shade, middle, shine]: Metal) => {
  const gap = 0.02;
  const w = (half * 2 - gap * (tines - 1)) / tines;
  pen.form(middle, (c) => {
    c.moveTo(-0.02, 0.03);
    c.bezierCurveTo(-0.02, -0.07, -half, -0.05, -half, -0.16);
    for (let i = 0; i < tines; i++) {
      const x = -half + i * (w + gap);
      c.lineTo(x, -0.34);
      c.quadraticCurveTo(x + w / 2, -0.4, x + w, -0.34);
      c.lineTo(x + w, -0.19);
      if (i < tines - 1) c.quadraticCurveTo(x + w + gap / 2, -0.165, x + w + gap, -0.19);
    }
    c.lineTo(half, -0.16);
    c.bezierCurveTo(half, -0.05, 0.02, -0.07, 0.02, 0.03);
    c.closePath();
  });
  for (let i = 0; i < tines; i++) pen.flat(shine, -half + i * (w + gap) + w * 0.18, -0.345, w * 0.28, 0.17, 0.005);
  pen.poly(shade, [[half - 0.008, -0.17], [half - 0.02, -0.1], [0.022, -0.035], [0.012, -0.075], [half * 0.5, -0.12]], 0);
  pen.poly(shine, [[-half + 0.012, -0.16], [-half + 0.03, -0.1], [-0.03, -0.055], [-half * 0.5, -0.12]], 0);
};

/** The bowl shows the whole ball upside down. */
const spoonHead = (rx: number, ry: number) => (pen: Pen, metal: Metal, kit: Kit) => {
  const [shade, middle, shine] = metal;
  const { velvet, lace, wood } = kit;
  const shape = (s: number) => (c: Ctx) => traceSmooth(c, [[0, 0.02 * s - ry * (1 - s)], [-rx * 0.72 * s, -ry + ry * 0.44 * s], [-rx * s, -ry - ry * 0.18 * s], [-rx * 0.66 * s, -ry - ry * 0.84 * s], [0, -ry - ry * 1.04 * s], [rx * 0.66 * s, -ry - ry * 0.84 * s], [rx * s, -ry - ry * 0.18 * s], [rx * 0.72 * s, -ry + ry * 0.44 * s]]);
  pen.form(middle, shape(1));
  pen.clip(shape(0.8), () => {
    pen.flat(velvet, -rx, -ry * 2.2, rx * 2, ry * 2.4);
    pen.disc(lace, 0, -ry * 1.98, rx * 1.1, ry * 0.5);
    pen.disc(wood, 0, -ry * 0.12, rx * 1.2, ry * 0.26);
    // Somebody dances there, too
    pen.limb(shine, [[-rx * 0.12, -ry * 1.6], [rx * 0.04, -ry * 1.2], [rx * 0.02, -ry * 0.9]], [rx * 0.07, rx * 0.05, rx * 0.05], 0);
    for (const dx of [-0.13, 0.02, 0.17]) pen.line(shine, rx * 0.1, [rx * 0.03, -ry * 0.94], [rx * dx, -ry * 0.78], [rx * dx, -ry * 0.55]);
    pen.line(shine, rx * 0.06, [-rx * 0.36, -ry * 1.24], [rx * 0.02, -ry * 1.08], [rx * 0.4, -ry * 1.26]);
  });
  pen.stroke(shade, 0.012, shape(0.8));
  pen.curve(shine, 0.02, [[-rx * 0.62, -ry * 0.72], [-rx * 0.72, -ry * 1.2], [-rx * 0.5, -ry * 1.66]]);
};

const knifeHead = (pen: Pen, [shade, middle, shine]: Metal) => {
  const blade: readonly Dot[] = [[-0.036, 0.02], [-0.046, -0.04], [-0.05, -0.34], [-0.02, -0.45], [0.03, -0.41], [0.056, -0.3], [0.052, -0.05], [0.034, 0.02]];
  pen.poly(middle, blade);
  pen.facet(shine, [-0.04, -0.05], [-0.044, -0.34], [-0.02, -0.435], [-0.008, -0.34], [-0.012, -0.05]);
  pen.facet(shade, [0.024, -0.05], [0.028, -0.31], [0.02, -0.4], [0.05, -0.3], [0.046, -0.05]);
  pen.box(shade, -0.042, -0.022, 0.084, 0.034, 0.006);
};

const sliceHead = (pen: Pen, [shade, middle, shine]: Metal, { velvet }: Kit) => {
  pen.poly(middle, [[-0.02, 0.02], [-0.03, -0.05], [-0.13, -0.1], [-0.1, -0.24], [0, -0.42], [0.1, -0.24], [0.13, -0.1], [0.03, -0.05], [0.02, 0.02]]);
  pen.facet(shine, [-0.112, -0.11], [-0.085, -0.235], [0, -0.39], [-0.03, -0.24], [-0.06, -0.1]);
  pen.facet(shade, [0.112, -0.11], [0.085, -0.235], [0, -0.39], [0.075, -0.2], [0.08, -0.1]);
  for (const [x, y, r] of [[0, -0.29, 0.02], [-0.032, -0.22, 0.017], [0.032, -0.22, 0.017], [-0.054, -0.145, 0.016], [0, -0.155, 0.022], [0.054, -0.145, 0.016]]) pen.disc(velvet, x, y, r);
};

const ladleHead = (pen: Pen, [shade, middle, shine]: Metal) => {
  pen.form(middle, (c) => {
    c.moveTo(-0.2, -0.22);
    c.bezierCurveTo(-0.2, 0.06, 0.2, 0.06, 0.2, -0.22);
    c.ellipse(0, -0.22, 0.2, 0.09, 0, 0, Math.PI, true);
    c.closePath();
  });
  pen.poly(shade, [[0.18, -0.16], [0.1, -0.05], [0, -0.012], [0.05, -0.08], [0.1, -0.14]], 0);
  pen.curve(shine, 0.026, [[-0.155, -0.12], [-0.12, -0.065], [-0.07, -0.035]]);
  pen.ball(shade, 0, -0.22, 0.2, 0.09);
  pen.clip((c) => c.ellipse(0, -0.22, 0.185, 0.077, 0, 0, TAU), () => pen.disc(middle, 0.03, -0.18, 0.17, 0.07));
  pen.curve(shine, 0.016, [[-0.13, -0.265], [0, -0.297], [0.13, -0.265]]);
};

const slotHead = (pen: Pen, [shade, middle, shine]: Metal, { velvet }: Kit) => {
  pen.ball(middle, 0, -0.17, 0.14, 0.185);
  pen.clip((c) => c.ellipse(0, -0.17, 0.14, 0.185, 0, 0, TAU), () => {
    pen.facet(shade, [0.05, 0.1], [0.12, -0.4], [0.3, -0.4], [0.3, 0.1]);
    pen.facet(shine, [-0.2, 0.1], [-0.2, -0.4], [-0.1, -0.4], [-0.12, 0.1]);
  });
  pen.stroke(deep(pen.look, middle, 0.72), pen.rim, (c) => c.ellipse(0, -0.17, 0.14, 0.185, 0, 0, TAU));
  for (const [x, h] of [[-0.075, 0.13], [-0.025, 0.2], [0.025, 0.2], [0.075, 0.13]]) pen.flat(velvet, x - 0.013, -0.17 - h / 2, 0.026, h, 0.013);
};

const sieveHead = (pen: Pen, [shade, middle, shine]: Metal, { look }: Kit) => {
  pen.box(middle, -0.03, -0.37, 0.06, 0.06, 0.012);
  pen.ball(lerpColor(shine, look.pale, 0.4), 0, -0.18, 0.15);
  pen.clip((c) => c.arc(0, -0.18, 0.15, 0, TAU), () => {
    for (let i = -5; i <= 5; i++) {
      pen.line(shade, 0.009, [i * 0.032, -0.36], [i * 0.032, 0]);
      pen.line(shade, 0.009, [-0.16, -0.18 + i * 0.032], [0.16, -0.18 + i * 0.032]);
    }
    pen.disc(withAlpha(near(look, 30, 0.3), 0.55), 0.03, -0.09, 0.13, 0.07);
  });
  pen.arc(middle, 0.032, 0, -0.18, 0.15, 0, TAU);
  pen.arc(shine, 0.012, 0, -0.18, 0.152, Math.PI * 0.9, Math.PI * 1.5);
};

const dipperHead = (pen: Pen, [shade, middle, shine]: Metal, { honey }: Kit) => {
  pen.limb(shade, [[0, 0.02], [0, -0.3]], [0.03, 0.03]);
  const discs = [0.06, 0.094, 0.11, 0.112, 0.096, 0.066];
  for (const [i, w] of discs.entries()) {
    pen.box(i > 2 ? honey : middle, -w, -0.07 - i * 0.05, w * 2, 0.032, 0.016);
    pen.flat(i > 2 ? lerpColor(honey, pen.look.pale, 0.6) : shine, -w * 0.7, -0.064 - i * 0.05, w * 0.6, 0.009, 0.004);
  }
  pen.limb(honey, [[-0.07, -0.22], [-0.074, -0.14], [-0.07, -0.08]], [0.018, 0.014, 0.019], 0);
  pen.limb(honey, [[0.06, -0.23], [0.064, -0.15]], [0.02, 0.022], 0);
  pen.blob(honey, [[-0.064, -0.35], [0, -0.41], [0.064, -0.35], [0.09, -0.29], [0, -0.27], [-0.09, -0.29]]);
};

const peelerHead = (pen: Pen, [, middle, shine]: Metal) => {
  pen.limb(middle, [[0, 0.02], [-0.1, -0.08], [-0.13, -0.25]], [0.024, 0.022, 0.02]);
  pen.limb(middle, [[0, 0.02], [0.1, -0.08], [0.13, -0.25]], [0.024, 0.022, 0.02]);
  pen.box(shine, -0.13, -0.265, 0.26, 0.05, 0.012);
  pen.flat(pen.look.ink, -0.1, -0.245, 0.2, 0.011, 0.005);
};

const cupHead = (r: number) => (pen: Pen, [shade, middle, shine]: Metal) => {
  pen.ball(middle, 0, -r * 0.92, r);
  pen.ball(shade, 0, -r * 0.92, r * 0.74, r * 0.74, 0, 0);
  pen.disc(middle, r * 0.1, -r * 0.8, r * 0.56);
  pen.arc(shine, r * 0.14, 0, -r * 0.92, r * 0.86, Math.PI * 0.95, Math.PI * 1.6);
};

const GRIPS = { fork: [0.046, 0.034, 0.018], spoon: [0.044, 0.03, 0.017], knife: [0.042, 0.044, 0.036], slim: [0.036, 0.026, 0.016] };

const cube = (pen: Pen, look: Look, x: number, y: number, s: number, turn = 0) => pen.at(x, y, s, (p) => {
  p.poly(look.pale, [[-0.5, -0.76], [0.28, -0.76], [0.5, -1], [-0.24, -1]]);
  p.box(lerpColor(look.pale, look.ink, 0.1), -0.5, -0.76, 0.78, 0.76, 0.03);
  p.poly(lerpColor(look.pale, look.ink, 0.26), [[0.28, -0.76], [0.5, -1], [0.5, -0.24], [0.28, 0]]);
  for (const [a, b] of [[-0.3, -0.5], [0.02, -0.24], [-0.16, -0.16], [0.1, -0.58]]) p.disc(lerpColor(look.pale, look.ink, 0.26), a, b, 0.035);
}, turn, false, pen.rim / s);

/** Marks of a turn, on the floor */
const swirl = (pen: Pen, kit: Kit, x: number, w: number) => {
  const color = lerpColor(kit.lace, kit.look.ink, 0.42);
  pen.stroke(color, 0.013, (c) => c.ellipse(x, 0.02, w, w * 0.24, 0, 0.12 * Math.PI, 0.8 * Math.PI));
  pen.stroke(color, 0.013, (c) => c.ellipse(x, 0.02, w * 1.22, w * 0.31, 0, 0.2 * Math.PI, 0.56 * Math.PI));
};

type Act = { wide: number; shadows: readonly (readonly [x: number, w: number])[]; draw: (pen: Pen, kit: Kit) => void };

/** The programme of the ball. It is the same in each drawer. */
const ACTS: readonly Act[] = [
  { // The big skirt
    wide: 1.42,
    shadows: [[-0.4, 0.16], [0.26, 0.36]],
    draw: (pen, kit) => {
      const { silver, look } = kit;
      swirl(pen, kit, 0.26, 0.42);
      dance(pen, kit, { metal: kit.gold, widths: GRIPS.spoon, head: spoonHead(0.13, 0.17) }, { spine: [[0, -0.15], [-0.06, -0.38], [0.0, -0.6]], turn: 0.16, feet: [[-0.1, 0], [0.12, -0.02]], knees: [0.1, -0.1], hands: [[-0.2, -0.36], [0.3, -0.92]], bends: [-0.4, 0.14] }, -0.42, 0);
      pen.at(0.26, 0, 1, (p) => {
        const wire = (w: number, color: string, width: number) => p.curve(color, width, [[0.03, -0.56], [w * 0.6, -0.42], [w, -0.18], [w * 0.62, -0.02], [0, 0.012], [-w * 0.62, -0.02], [-w, -0.18], [-w * 0.6, -0.42], [-0.03, -0.56]]);
        p.ctx.fillStyle = withAlpha(look.pale, 0.2);
        p.ctx.beginPath();
        traceSmooth(p.ctx, [[0.03, -0.56], [0.23, -0.42], [0.38, -0.18], [0.24, -0.02], [0, 0.012], [-0.24, -0.02], [-0.38, -0.18], [-0.23, -0.42], [-0.03, -0.56]]);
        p.ctx.fill();
        for (const w of [0.12, 0.25, 0.38]) wire(w, deep(look, silver[1], 0.72), 0.036);
        for (const w of [0.12, 0.25, 0.38]) wire(w, w > 0.3 ? silver[1] : silver[2], 0.021);
        thin(p, silver[1], [0, -0.74], [0.34, -0.66], 0.2);
        p.ball(silver[2], 0.34, -0.66, 0.021, 0.021, 0, 0.01);
        p.limb(kit.any(0), [[0, -0.54], [0, -0.7], [0.02, -0.92]], [0.03, 0.036, 0.05]);
        ribbon(p, light(look, kit.any(0), 0.34), [[0, -0.54], [0, -0.7], [0.02, -0.92]], [0.03, 0.036, 0.05], -0.7, -0.3);
        p.arc(deep(look, silver[1], 0.72), 0.04, 0.025, -1.02, 0.05, 0, TAU);
        p.arc(silver[1], 0.022, 0.025, -1.02, 0.05, 0, TAU);
        for (const y of [-0.56, -0.59]) p.box(silver[1], -0.04, y, 0.08, 0.026, 0.01, 0.009);
        thin(p, silver[1], [0, -0.76], [-0.37, -0.92], 0.12);
        p.ball(silver[2], -0.37, -0.92, 0.021, 0.021, 0, 0.01);
      }, 0.06 * kit.dancing);
    },
  },
  { // Tango
    wide: 1.72,
    shadows: [[-0.36, 0.2], [0.34, 0.34]],
    draw: (pen, kit) => {
      const { look } = kit;
      const [one, two] = [kit.any(1), kit.any(3)];
      dance(pen, kit, { metal: kit.silver, widths: GRIPS.knife, grip: two, head: knifeHead }, { spine: [[0.24, -0.16], [0.34, -0.36], [0.54, -0.46]], turn: 0.34, feet: [[0.22, 0], [0.02, -0.33]], knees: [0, 0.35], hands: [[0.84, -0.18], [0.16, -0.62]], bends: [0.1, 0.3], shoe: one }, 0, 0);
      pen.at(0.86, -0.16, 1, (p) => { // A rose
        p.line(near(look, 130, 0.42), 0.016, [-0.03, -0.03], [0.05, 0.05]);
        p.ball(near(look, 355, 0.52), -0.04, -0.045, 0.045);
        p.arc(near(look, 355, 0.34), 0.011, -0.04, -0.045, 0.022, 0.4, 5);
      });
      dance(pen, kit, { metal: kit.silver, widths: GRIPS.knife, grip: one, head: knifeHead }, { spine: [[-0.24, -0.17], [-0.16, -0.38], [-0.04, -0.58]], turn: 0.1, feet: [[-0.5, -0.0], [-0.08, 0]], knees: [0.06, 0.3], hands: [[0.42, -0.36], [0.16, -0.62]], bends: [-0.14, 0.1], shoe: two }, 0, 0.02);
    },
  },
  { // May I?
    wide: 1.42,
    shadows: [[-0.42, 0.18], [0.4, 0.2]],
    draw: (pen, kit) => {
      const cloth = kit.any(2);
      const { look } = kit;
      dance(pen, kit, { metal: kit.silver, widths: GRIPS.fork, head: forkHead(4, 0.1) }, { spine: [[0, -0.15], [0, -0.42], [0.16, -0.58]], turn: 0.56, feet: [[-0.05, 0], [0.08, 0]], hands: [[-0.14, -0.4], [0.26, -0.24]], bends: [-0.7, -0.24] }, -0.46, 0);
      pen.at(0.42, 0, 1, (p) => {
        for (const [x, y] of [[-0.05, 0], [0.1, -0.02]]) {
          thin(p, kit.copper[1], [0, -0.16], [x, y], 0);
          p.blob(kit.any(4), [[x - 0.03, y - 0.012], [x + 0.012, y - 0.034], [x + 0.066, y - 0.004], [x + 0.05, y + 0.016], [x - 0.03, y + 0.016]]);
        }
        dance(p, kit, { metal: kit.copper, widths: GRIPS.spoon, head: spoonHead(0.13, 0.17) }, { spine: [[0, -0.18], [0.03, -0.38], [-0.02, -0.6]], turn: -0.2 });
        p.poly(cloth, [[-0.035, -0.45], [0.055, -0.45], [0.23, -0.16], [0.13, -0.09], [0.05, -0.12], [-0.04, -0.08], [-0.12, -0.12], [-0.22, -0.17]]);
        for (const [a, b] of [[-0.012, -0.08], [0.02, 0.05], [0.04, 0.14]]) p.line(deep(look, cloth, 0.35), 0.012, [a, -0.42], [b, -0.13]);
        for (const [i, [x, y]] of ([[-0.21, -0.15], [-0.12, -0.115], [-0.04, -0.085], [0.05, -0.115], [0.13, -0.09], [0.22, -0.155]] as const).entries()) p.disc(i % 2 ? look.pale : light(look, cloth, 0.6), x, y - 0.012, 0.022);
        for (const [side, y] of [[-1, -0.24], [1, -0.24]]) {
          thin(p, kit.copper[1], [0.0, -0.53], [side * 0.2, y], side * 0.16);
          p.ball(kit.copper[2], side * 0.2, y, 0.021, 0.021, 0, 0.01);
        }
      });
    },
  },
  { // Nobody asks the tea strainer
    wide: 0.92,
    shadows: [[0.02, 0.28]],
    draw: (pen, kit) => {
      cube(pen, kit.look, -0.12, 0.03, 0.2);
      cube(pen, kit.look, 0.1, 0.035, 0.19);
      cube(pen, kit.look, -0.03, -0.12, 0.17);
      dance(pen, { ...kit, dancing: 1 }, { metal: kit.gold, widths: GRIPS.slim, head: sieveHead }, { spine: [[-0.02, -0.29], [-0.07, -0.42], [0.04, -0.56]], turn: 0.0, feet: [[0.17, 0.0], [0.24, 0.0]], knees: [-0.5, -0.5], hands: [[0.15, -0.55], [-0.14, -0.27]], bends: [-0.6, 0.4], shoe: kit.any(2) }, 0, 0);
      pen.limb(kit.honey, [[0.32, -0.62], [0.32, -0.57]], [0.004, 0.016], 0.008);
    },
  },
  { // Follow the corkscrew
    wide: 2.5,
    shadows: [[-0.92, 0.16], [-0.46, 0.14], [-0.04, 0.12], [0.4, 0.14], [0.92, 0.14]],
    draw: (pen, kit) => {
      const { silver, gold, copper, look } = kit;
      dance(pen, kit, { metal: silver, widths: GRIPS.fork, grip: kit.any(0), head: sliceHead }, { spine: [[0, -0.15], [-0.07, -0.36], [0.02, -0.56]], turn: 0.14, feet: [[-0.13, -0.04], [0.1, 0]], knees: [-0.2, 0.2], hands: [[-0.26, -0.7], [0.23, -0.44]], bends: [-0.2, 0.1] }, -0.94, 0);
      dance(pen, kit, { metal: copper, widths: GRIPS.fork, head: forkHead(3, 0.082) }, { spine: [[0, -0.15], [0.06, -0.36], [-0.01, -0.6]], turn: -0.12, feet: [[-0.06, 0], [0.16, -0.1]], knees: [0.1, -0.3], hands: [[-0.24, -0.4], [0.2, -0.36]], bends: [0.1, 0.1], lift: 0.04 }, -0.47, 0);
      dance(pen, kit, { metal: silver, widths: GRIPS.spoon, head: spoonHead(0.12, 0.15) }, { spine: [[0, -0.15], [-0.07, -0.36], [0.02, -0.58]], turn: 0.12, feet: [[-0.15, -0.08], [0.06, 0]], knees: [-0.3, 0.1], hands: [[-0.33, -0.49], [0.27, -0.49]], bends: [0.1, -0.06] }, -0.03, 0, 0.8);
      dance(pen, kit, { metal: gold, widths: GRIPS.fork, head: forkHead(4, 0.1) }, { spine: [[0, -0.15], [0.07, -0.38], [0.0, -0.62]], turn: -0.1, feet: [[-0.05, 0], [0.17, -0.12]], knees: [0.1, -0.3], hands: [[-0.21, -0.39], [0.26, -0.68]], bends: [0.12, -0.1] }, 0.4, 0);
      pen.at(0.94, -0.05 * kit.dancing, 1, (p) => {
        const wind: Dot[] = [];
        for (let i = 0; i <= 22; i++) wind.push([Math.sin(i * 1.256) * 0.045 * (i > 19 ? 0.4 : 1), -0.36 + i * 0.0165]);
        p.curve(deep(look, silver[1], 0.72), 0.036, wind);
        p.curve(silver[1], 0.02, wind);
        p.form(silver[1], (c) => { c.moveTo(-0.045, -0.62); c.lineTo(-0.1, -0.36); c.quadraticCurveTo(0, -0.31, 0.1, -0.36); c.lineTo(0.045, -0.62); c.closePath(); });
        p.facet(silver[0], [0.02, -0.61], [0.05, -0.35], [0.09, -0.362], [0.04, -0.61]);
        p.facet(silver[2], [-0.034, -0.61], [-0.082, -0.362], [-0.045, -0.35], [-0.012, -0.61]);
        // The two levers are its arms
        for (const [hand, side] of [[[-0.28, -0.68], -1], [[0.3, -0.94], 1]] as const) {
          p.limb(silver[1], [[side * 0.05, -0.58], between([side * 0.05, -0.58], hand, 0.6), hand], [0.034, 0.024, 0.032]);
          p.disc(silver[0], hand[0], hand[1], 0.014);
          p.ball(silver[1], side * 0.055, -0.58, 0.042);
          for (let i = 0; i < 6; i++) p.disc(silver[0], side * 0.055 + Math.cos(i * 1.047) * 0.028, -0.58 + Math.sin(i * 1.047) * 0.028, 0.007);
        }
        p.line(silver[0], 0.034, [0, -0.62], [0, -0.74]);
        p.form(kit.any(2), (c) => { c.ellipse(0, -0.83, 0.115, 0.1, 0, 0, TAU); c.moveTo(0.055, -0.835); c.ellipse(0, -0.835, 0.055, 0.045, 0, TAU, 0, true); });
        p.curve(light(look, kit.any(2), 0.5), 0.016, [[-0.085, -0.81], [-0.08, -0.87], [-0.03, -0.908]]);
      }, 0.08 * kit.dancing);
    },
  },
  { // The honey dipper flies
    wide: 1.12,
    shadows: [[0, 0.3]],
    draw: (pen, kit) => {
      const wooden: Metal = [deep(kit.look, kit.wood, 0.2), light(kit.look, kit.wood, 0.4), light(kit.look, kit.wood, 0.7)];
      dance(pen, kit, { metal: wooden, widths: [0.034, 0.028, 0.026], head: dipperHead }, { spine: [[0, -0.16], [0.06, -0.36], [0.02, -0.58]], turn: -0.16, feet: [[-0.34, -0.2], [0.32, -0.08]], knees: [0.2, -0.16], hands: [[-0.28, -0.76], [0.3, -0.8]], bends: [0.24, -0.24] }, 0, 0, 1, false);
      for (const [x, y, r] of [[-0.24, -0.98, 0.022], [0.2, -1.02, 0.026], [0.34, -0.92, 0.017], [-0.36, -0.88, 0.016]]) pen.ball(kit.honey, x, y, r, r * 1.2, 0, 0.008);
      pen.disc(kit.honey, 0.16, 0.05, 0.075, 0.017);
      pen.disc(lerpColor(kit.honey, kit.look.pale, 0.6), 0.14, 0.046, 0.024, 0.005);
    },
  },
  { // As old as the drawer
    wide: 0.9,
    shadows: [[0, 0.22]],
    draw: (pen, kit) => {
      const { look, gold } = kit;
      const d = kit.dancing;
      const [red, dark] = [kit.any(0), deep(look, kit.any(3), 0.3)];
      swirl(pen, kit, 0, 0.24);
      for (const [x0, x1, color] of [[0.11, -0.04 * d + 0.04, dark], [-0.11, 0.07 * d - 0.05, red]] as const) {
        const stick: Dot[] = [[x0, 0], [mix(x0, x1, 0.5), -0.54], [x1 + (x0 < 0 ? -0.05 : 0.05), -1.08]];
        const widths = [0.013, 0.028, 0.04];
        pen.limb(color, stick, widths);
        ribbon(pen, light(look, color, 0.4), stick, widths, -0.7, -0.3);
        for (const t of [0.72, 0.8, 0.94]) {
          const at = between(stick[1], stick[2], t);
          pen.box(gold[1], at[0] - 0.036, at[1], 0.072, 0.02, 0.004, 0);
        }
      }
      for (const [a, b, bend] of [[[-0.05, -0.68], [0.12, -0.6], 0.3], [[0.05, -0.7], [-0.13, -0.58], -0.3]] as const) {
        thin(pen, gold[1], [a[0], a[1]], [b[0], b[1]], bend);
        pen.ball(gold[2], b[0], b[1], 0.021, 0.021, 0, 0.01);
      }
      pen.at(0.0, -1.24, 1, (p) => {
        p.blob(near(look, 350, 0.56), [[0, 0.05], [-0.06, -0.01], [-0.045, -0.06], [0, -0.035], [0.045, -0.06], [0.06, -0.01]]);
      });
    },
  },
  { // High legs
    wide: 1.66,
    shadows: [[-0.5, 0.18], [0, 0.18], [0.5, 0.18]],
    draw: (pen, kit) => {
      const { look } = kit;
      for (const [a, b, metal] of [[[-0.52, -0.55], [-0.04, -0.5], kit.gold], [[0, -0.55], [0.48, -0.5], kit.silver], [[-0.52, -0.54], [-0.72, -0.4], kit.gold], [[0.52, -0.54], [0.74, -0.42], kit.copper]] as const) thin(pen, metal[1], [a[0], a[1]], [b[0], b[1]], b[0] > a[0] ? 0.14 : -0.2);
      for (const [i, x] of [-0.52, 0, 0.52].entries()) {
        const metal = [kit.gold, kit.silver, kit.copper][i];
        const frill = kit.any(i * 2);
        pen.at(x, 0, 1, (p) => {
          const up: Dot = [0.31 * mix(0.2, 1, kit.dancing), mix(-0.02, -0.36, kit.dancing)];
          for (const [k, foot] of ([[-0.04, 0], up] as Dot[]).entries()) {
            thin(p, metal[1], [k ? 0.02 : -0.02, -0.22], foot, k ? -0.12 : 0, 0.015);
            p.at(foot[0], foot[1], 1, (q) => q.blob(kit.any(1), [[-0.03, -0.012], [0.012, -0.034], [0.066, -0.004], [0.05, 0.016], [-0.03, 0.016]]), k ? -0.8 * kit.dancing : 0);
          }
          p.poly(look.pale, Array.from({ length: 9 }, (_, m): Dot => [-0.2 + m * 0.05, m % 2 ? -0.08 : -0.13]).concat([[0.06, -0.32], [-0.06, -0.32]]));
          p.poly(frill, Array.from({ length: 9 }, (_, m): Dot => [-0.18 + m * 0.045, m % 2 ? -0.13 : -0.175]).concat([[0.05, -0.36], [-0.05, -0.36]]));
          dance(p, kit, { metal, widths: [0.036, 0.03, 0.018], head: forkHead(i === 1 ? 4 : 3, i === 1 ? 0.1 : 0.08) }, { spine: [[0, -0.32], [-0.03, -0.45], [0.0, -0.6]], turn: 0.08 });
        });
      }
    },
  },
  { // On one wheel
    wide: 0.98,
    shadows: [[0, 0.26]],
    draw: (pen, kit) => {
      const { silver } = kit;
      pen.at(0, 0, 1, (p) => {
        dance(p, kit, { metal: silver, widths: [0.026, 0.044, 0.05], grip: kit.any(1), head: (q) => { q.ball(kit.any(1), 0, -0.02, 0.055); q.disc(kit.velvet, 0, -0.03, 0.02); } }, { spine: [[0, -0.4], [-0.05, -0.62], [0.03, -0.88]], hands: [[-0.36, -0.86], [0.34, -0.62]], bends: [0.16, -0.16] });
        p.ball(silver[1], 0, -0.18, 0.18);
        p.arc(silver[2], 0.03, 0, -0.18, 0.15, Math.PI * 0.95, Math.PI * 1.45);
        p.arc(silver[0], 0.03, 0, -0.18, 0.15, Math.PI * 0, Math.PI * 0.45);
        p.poly(silver[0], [[-0.036, -0.42], [0.036, -0.42], [0.026, -0.17], [-0.026, -0.17]]);
        p.ball(kit.gold[1], 0, -0.18, 0.034);
      }, 0.12 * kit.dancing);
      for (const [x, w] of [[-0.3, 0.16], [-0.36, 0.1]]) pen.line(lerpColor(kit.lace, kit.look.ink, 0.42), 0.013, [x - w, 0.0 - (w - 0.1) * 0.8], [x, 0.0 - (w - 0.1) * 0.8]);
    },
  },
  { // The measuring family in a ring
    wide: 1.44,
    shadows: [[-0.44, 0.13], [0.42, 0.13], [-0.18, 0.12], [0.2, 0.12]],
    draw: (pen, kit) => {
      const small = (k: number, r: number): Tool => ({ metal: kit.silver, widths: [0.05, 0.036, 0.024], grip: kit.any(k), head: cupHead(r) });
      dance(pen, kit, small(0, 0.1), { spine: [[0, -0.14], [-0.04, -0.3], [0, -0.46]], feet: [[-0.06, 0], [0.06, 0]], hands: [[-0.2, -0.3], [0.2, -0.3]], bends: [-0.1, 0.1] }, -0.2, -0.1, 0.92);
      dance(pen, kit, small(3, 0.085), { spine: [[0, -0.14], [0.04, -0.28], [0, -0.42]], feet: [[-0.06, 0], [0.06, 0]], hands: [[-0.2, -0.3], [0.24, -0.26]], bends: [-0.1, 0.1] }, 0.18, -0.1, 0.92);
      dance(pen, kit, small(1, 0.135), { spine: [[0, -0.15], [-0.08, -0.36], [-0.05, -0.6]], turn: 0.1, feet: [[-0.1, 0], [0.12, -0.03]], hands: [[0.09, -0.4], [0.2, -0.32]], bends: [-0.2, -0.2] }, -0.48, 0.02);
      dance(pen, kit, small(4, 0.062), { spine: [[0, -0.13], [0.03, -0.24], [0, -0.35]], feet: [[-0.1, -0.05], [0.1, 0]], hands: [[-0.24, -0.27], [0.24, -0.28]], bends: [-0.1, 0.1], lift: 0.07 }, 0.0, 0.07, 1);
      dance(pen, kit, small(2, 0.115), { spine: [[0, -0.15], [0.08, -0.34], [0.05, -0.56]], turn: -0.1, feet: [[-0.12, -0.03], [0.08, 0]], hands: [[-0.09, -0.36], [-0.2, -0.3]], bends: [0.2, 0.2] }, 0.46, 0.02);
    },
  },
  { // On the feet of the ladle
    wide: 1.12,
    shadows: [[-0.04, 0.3]],
    draw: (pen, kit) => {
      dance(pen, kit, { metal: kit.silver, widths: [0.046, 0.032, 0.022], head: ladleHead }, { spine: [[0, -0.15], [-0.08, -0.46], [0.0, -0.76]], turn: 0.3, feet: [[-0.04, 0], [0.22, 0.01]], knees: [0, -0.2], hands: [[0.12, -0.42], [0.42, -0.42]], bends: [-0.2, -0.16], shoe: kit.any(4) }, -0.2, 0);
      dance(pen, kit, { metal: kit.gold, widths: GRIPS.spoon, head: spoonHead(0.14, 0.17) }, { spine: [[0, -0.15], [0.05, -0.34], [-0.01, -0.54]], turn: -0.26, feet: [[-0.12, 0], [0.06, 0]], hands: [[-0.32, -0.6], [0.2, -0.6]], bends: [0.16, -0.16], shoe: kit.any(1) }, 0.1, -0.03, 0.62);
    },
  },
  { // The tongs jump over the sugar
    wide: 1.06,
    shadows: [[0, 0.32]],
    draw: (pen, kit) => {
      const { gold, look } = kit;
      for (const [x, y] of [[-0.12, 0.03], [0.1, 0.04]]) cube(pen, look, x, y, 0.19);
      cube(pen, look, 0.0, -0.11, 0.17, 0.1);
      pen.at(0, -0.2 * kit.dancing, 1, (p) => {
        const s = mix(0.4, 1, kit.dancing);
        const legs: Dot[] = [[-0.36 * s, -0.2], [-0.17 * s, -0.42], [-0.085, -0.66], [0, -0.78], [0.085, -0.66], [0.19 * s, -0.42], [0.38 * s, -0.27]];
        const widths = [0.024, 0.026, 0.034, 0.042, 0.034, 0.026, 0.024];
        p.limb(gold[1], legs, widths);
        ribbon(p, gold[2], legs, widths, -0.7, -0.2);
        ribbon(p, gold[0], legs, widths, 0.4, 0.98);
        for (const [x, y, t] of [[-0.36 * s, -0.2, -0.9], [0.38 * s, -0.27, 1.1]]) p.at(x, y, 1, (q) => {
          for (const k of [-0.035, 0, 0.035]) q.limb(gold[1], [[0, 0], [k, 0.05], [k * 1.3, 0.09]], [0.016, 0.014, 0.007], 0.009);
        }, t);
        for (const side of [-1, 1]) {
          thin(p, gold[1], [side * 0.08, -0.64], [side * 0.3, -0.9], side * -0.2);
          p.ball(gold[2], side * 0.3, -0.9, 0.021, 0.021, 0, 0.01);
        }
        p.poly(kit.any(1), [[0, -0.6], [-0.075, -0.64], [-0.075, -0.55]]);
        p.poly(kit.any(1), [[0, -0.6], [0.075, -0.64], [0.075, -0.55]]);
      }, -0.08 * kit.dancing);
    },
  },
  { // Upside down
    wide: 1.0,
    shadows: [[0, 0.24]],
    draw: (pen, kit) => {
      const d = mix(0.3, 1, kit.dancing);
      pen.at(0, 0.02, 1, (p) => {
        dance(p, { ...kit, dancing: 1 }, { metal: kit.copper, widths: GRIPS.spoon, head: slotHead }, { spine: [[0.04, 0.84], [-0.02, 0.6], [0, 0.35]], feet: [[-0.2 * d, 1.0], [0.24 * d, 0.96]], knees: [-0.2, 0.24], hands: [[-0.2, 0.02], [0.2, 0.02]], bends: [0.34, -0.34] });
      }, Math.PI, true);
      swirl(pen, kit, 0, 0.26);
    },
  },
  { // A ribbon of orange peel
    wide: 1.22,
    shadows: [[-0.1, 0.2]],
    draw: (pen, kit) => {
      const { look } = kit;
      const peel = near(look, 26, look.night ? 0.7 : 0.64);
      dance(pen, kit, { metal: kit.silver, widths: [0.04, 0.044, 0.03], grip: kit.any(4), head: peelerHead }, { spine: [[0, -0.16], [-0.06, -0.38], [0.02, -0.6]], turn: 0.14, feet: [[-0.04, 0], [-0.3, -0.2]], knees: [0, -0.3], hands: [[-0.28, -0.7], [0.27, -0.84]], bends: [0.2, -0.14] }, -0.14, 0);
      const roll: Dot[] = [[0.13, -0.85], [0.28, -1.02], [0.42, -0.86], [0.26, -0.74], [0.3, -0.54], [0.5, -0.56], [0.46, -0.36], [0.26, -0.36], [0.3, -0.16], [0.48, -0.16]];
      const widths = [0.02, 0.036, 0.034, 0.036, 0.034, 0.036, 0.034, 0.036, 0.034, 0.012];
      pen.limb(peel, roll, widths);
      ribbon(pen, light(look, peel, 0.66), roll, widths, 0.1, 0.94);
    },
  },
];

// scheme-mode: semantic — bg tints the lace and the wood, foregrounds dye velvet and handles
export const cutleryDrawerDances: PatternGenerator = {
  name: 'cutlery-drawer-dances',
  displayName: 'Cutlery Drawer Dances',
  description:
    'At night the cutlery drawer holds a ball: a fork bows to a spoon, two knives dance a tango, the whisk swings its wide skirt and a corkscrew leads the chain. Spoons show the room upside down, and the tea strainer sits alone.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cutlerySize = getParam(options, paramDefs, 'cutlerySize');
    const dancing = getParam(options, paramDefs, 'dancing');
    const drawer = getParam(options, paramDefs, 'drawer');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.345 * cutlerySize, 94);
    const [slideX, slideY, firstHue] = rolls(forkRand(rand), 3);
    const rowAt = forkPlaces(rand);
    const actAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [left, wide] = [-halfX - 0.1, halfX * 2 + 0.2];

    const colors = single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const strong = colors.map((color) => toned(look, color, night ? 0.54 : 0.48));
    const velvets = colors.map((color) => toned(look, color, night ? 0.24 : 0.34));
    const lace = single ? lerpColor(pale, bg, 0.3) : lerpColor(pale, bg, night ? 0.24 : 0.4);
    const wood = single ? lerpColor(ink, pale, night ? 0.42 : 0.56) : lerpColor(near(look, 28, 0.5), near(look, 20, 0.42), 0.4);
    const steel = single ? lerpColor(pale, ink, 0.2) : lerpColor(near(look, 215, 0.7), pale, 0.56);
    const metalOf = (color: string): Metal => [deep(look, color, 0.3), color, lerpColor(color, pale, 0.72)];
    const metals = [steel, single ? lerpColor(pale, ink, 0.34) : near(look, 44, 0.66), single ? lerpColor(pale, ink, 0.46) : near(look, 20, 0.62)].map(metalOf);

    const total = ACTS.reduce((sum, act) => sum + act.wide, 0);
    const [above, floor, front] = [1.24, 0.17, 0.2];
    const down = above + floor + front;
    const from = (row: number, shift: number) => shift * total + row * total * 0.37;
    for (let row = Math.floor(-halfY / down) - 2; (row + slideY - 1) * down < halfY + 0.2; row++) {
      const base = (row + slideY) * down;
      if (base < -halfY - 0.5) continue;
      const [shift, , hue] = rolls(rowAt(row, 0), 3);
      const at0 = wrap(row + Math.floor(firstHue * velvets.length), velvets.length);
      const velvet = velvets[at0];
      const start = from(row, wrap(slideX + shift * 0.1, 1));
      const kit: Kit = {
        look,
        velvet,
        lace,
        wood,
        honey: single ? lerpColor(pale, ink, 0.4) : near(look, 38, 0.6),
        silver: metals[0],
        gold: metals[1],
        copper: metals[2],
        any: (k) => strong[wrap(k + at0 + 1 + Math.floor(hue * 3), strong.length)],
        dancing,
      };
      pen.at(0, base, 1, (p) => {
        // Back wall with quilted velvet, in the shade below the next drawer
        p.flat(velvet, left, -above, wide, above + 0.01);
        const quilt = 0.31;
        const seam = deep(look, velvet, 0.34);
        for (let i = Math.floor(left / quilt) - 5; i * quilt < -left + quilt; i++) {
          p.line(seam, 0.011, [i * quilt, -above], [i * quilt + above, 0]);
          p.line(seam, 0.011, [i * quilt + above, -above], [i * quilt, 0]);
        }
        for (let i = Math.floor(left / quilt) - 1; i * quilt < -left + quilt; i++) for (let j = 1; j < 8; j++) p.disc(light(look, velvet, 0.42), (i + (j % 2) / 2) * quilt, -above + (j * quilt) / 2, 0.014);
        p.flat(withAlpha(ink, night ? 0 : 0.3), left, -above, wide, 0.09);
        if (night) p.flat(deep(look, velvet, 0.5), left, -above, wide, 0.09);
        // A tea egg is the lamp
        const lamp = 3.3;
        for (let i = Math.floor(left / lamp) - 2; i * lamp < -left + lamp; i++) {
          const x = (i + shift + row * 0.37) * lamp;
          p.facet(withAlpha(pale, 0.13), [x - 0.06, -above + 0.16], [x + 0.06, -above + 0.16], [x + 0.72, 0], [x - 0.72, 0]);
          p.line(metals[1][1], 0.013, [x, -above], [x, -above + 0.1]);
          p.ball(metals[1][1], x, -above + 0.16, 0.07);
          for (const [a, b] of [[-0.03, -0.02], [0.0, -0.035], [0.03, -0.02], [-0.035, 0.015], [0, 0.0], [0.035, 0.015], [-0.018, 0.04], [0.018, 0.04]]) p.disc(pale, x + a, -above + 0.16 + b, 0.009);
        }
        // Lace cloth
        p.flat(lace, left, 0, wide, floor + 0.02);
        const hole = lerpColor(lace, velvet, 0.34);
        for (let i = Math.floor(left / 0.24) - 1; i * 0.24 < -left + 0.24; i++) {
          const x = (i + shift) * 0.24;
          for (let k = 0; k < 6; k++) p.disc(hole, x + Math.cos(k * 1.047) * 0.062, 0.09 + Math.sin(k * 1.047) * 0.026, 0.021, 0.01);
          p.disc(hole, x, 0.09, 0.02, 0.009);
          p.disc(hole, x + 0.12, 0.045, 0.017, 0.007);
          p.disc(hole, x + 0.12, 0.13, 0.017, 0.008);
        }
        p.line(lerpColor(lace, ink, 0.35), 0.012, [left, 0], [-left, 0]);

        const places: { x: number; act: Act }[] = [];
        for (let n = Math.floor((left - start) / total) - 1; n * total + start < -left + 1.5; n++) {
          let x = n * total + start;
          for (const [k, act] of ACTS.entries()) {
            const at = x + act.wide / 2;
            const [own] = rolls(actAt(row, n, k), 2);
            if (own < drawer && x > left - 0.4 && x < -left + 0.4) { // A thin wall between two places
              const side = deep(look, wood, 0.26);
              p.poly(side, [[x - 0.05, -0.62], [x + 0.03, -0.54], [x + 0.03, floor], [x - 0.05, 0]]);
              p.poly(light(look, wood, 0.24), [[x - 0.05, -0.62], [x - 0.015, -0.62], [x + 0.065, -0.54], [x + 0.03, -0.54]]);
              p.poly(wood, [[x + 0.03, -0.54], [x + 0.065, -0.54], [x + 0.065, floor], [x + 0.03, floor]]);
            }
            x += act.wide;
            if (at + 1.5 < left || at - 1.5 > -left) continue;
            places.push({ x: at, act });
          }
        }
        for (const { x, act } of places) for (const [a, w] of act.shadows) p.facet(lerpColor(lace, ink, 0.34), ...Array.from({ length: 24 }, (_, k): Dot => [x + a + w * 0.3 + Math.cos((k / 24) * TAU) * w * 1.25, 0.075 + Math.sin((k / 24) * TAU) * (0.02 + w * 0.13)]));
        for (const { x, act } of places) p.at(x, 0.07, 1, (q) => act.draw(q, kit));

        // The front of the drawer. The lace hangs over its edge.
        p.flat(wood, left, floor, wide, front);
        p.flat(light(look, wood, 0.3), left, floor, wide, 0.03);
        for (const [y, w] of [[0.09, 0.008], [0.13, 0.008], [0.165, 0.008]]) p.line(deep(look, wood, 0.22), w, [left, floor + y], [-left, floor + y]);
        p.flat(deep(look, wood, 0.5), left, floor + front - 0.018, wide, 0.024);
        for (let i = Math.floor(left / 0.24) - 1; i * 0.24 < -left + 0.24; i++) {
          const x = (i + shift) * 0.24;
          p.form(lace, (c) => { c.moveTo(x - 0.12, floor - 0.006); c.bezierCurveTo(x - 0.11, floor + 0.13, x + 0.11, floor + 0.13, x + 0.12, floor - 0.006); }, 0.009);
          for (const [a, b] of [[-0.05, 0.03], [0, 0.058], [0.05, 0.03]]) p.disc(hole, x + a, floor + b, 0.014);
        }
        const pull = 2.6;
        for (let i = Math.floor(left / pull) - 2; i * pull < -left + pull; i++) p.at((i + shift * 0.7 + row * 0.43) * pull, floor + 0.15, 1, (q) => {
          q.box(metals[1][0], -0.17, -0.07, 0.34, 0.06, 0.02);
          q.form(metals[1][1], (c) => { c.moveTo(-0.14, -0.05); c.bezierCurveTo(-0.14, 0.08, 0.14, 0.08, 0.14, -0.05); c.closePath(); });
          q.curve(metals[1][2], 0.013, [[-0.1, -0.02], [-0.05, 0.022], [0.02, 0.03]]);
        });
      });
    }
    ctx.restore();
  },
};
