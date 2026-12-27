import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'penguinSize', label: 'Penguin Size', min: 0.8, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'checkDesigns', label: 'Check Designs', min: 2, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'choirRows', label: 'Rows of the Choir', min: 1, max: 4, step: 1, defaultValue: 3 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

// ── Scene ─────────

/** Named tones made from the palette. With a single colour they differ by brightness only. */
function tonesOf(look: Look) {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const tone = (hue: number, level: number, alone: number) => (single ? by(alone) : near(look, hue, level));
  return {
    by,
    tone,
    line: lerpColor(ink, near(look, 20, 0.2), 0.3),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    cream: lerpColor(pale, tone(40, 0.86, 0.9), 0.4),
    red: tone(6, 0.46, 0.42),
    gold: tone(44, 0.68, 0.8),
    blue: tone(212, 0.36, 0.26),
    sky: tone(200, 0.68, 0.72),
    green: tone(156, 0.44, 0.5),
    violet: tone(300, 0.42, 0.36),
    orange: tone(20, 0.6, 0.64),
    brown: tone(22, 0.32, 0.3),
    grey: lerpColor(ink, pale, 0.55),
  };
}

/** Moves the origin to the middle of the picture. The pattern restores the canvas at the end. */
function stageOf(ctx: Ctx, { width, height }: PatternOptions, look: Look, unit: number, rim: number) {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── Checks ─────────

interface Cloth {
  base: string;
  a: string;
  b: string;
  design: number;
}
/** Twelve kinds of checks, over a field of one by one around the origin */
function checked(pen: Pen, { base, a, b, design }: Cloth) {
  const { look } = pen;
  const across = (color: string, at: number, wide: number) => pen.flat(color, at - wide / 2, -0.6, wide, 1.2);
  const along = (color: string, at: number, wide: number) => pen.flat(color, -0.6, at - wide / 2, 1.2, wide);
  const board = (step: number, draw: (x: number, y: number, odd: boolean) => void) => {
    const n = Math.ceil(0.55 / step);
    for (let i = -n; i <= n; i++) for (let k = -n; k <= n; k++) draw(k * step, i * step, (i + k) % 2 !== 0);
  };
  pen.flat(base, -0.6, -0.6, 1.2, 1.2);
  if (design === 0) board(0.17, (x, y, odd) => odd && pen.flat(a, x - 0.085, y - 0.085, 0.172, 0.172));
  else if (design === 1) {
    // Gingham, darker where two bands cross
    for (let i = -3; i <= 3; i++) across(withAlpha(a, 0.55), i * 0.2, 0.1);
    for (let i = -3; i <= 3; i++) along(withAlpha(a, 0.55), i * 0.2, 0.1);
  } else if (design === 2) {
    for (let i = -2; i <= 2; i++) {
      across(withAlpha(a, 0.6), i * 0.32, 0.15);
      along(withAlpha(a, 0.6), i * 0.32, 0.15);
    }
    for (let i = -3; i <= 2; i++) {
      across(b, i * 0.32 + 0.16, 0.035);
      along(b, i * 0.32 + 0.16, 0.035);
    }
  } else if (design === 3) {
    board(0.22, (x, y, odd) => odd && pen.facet(a, [x, y - 0.24], [x + 0.13, y], [x, y + 0.24], [x - 0.13, y]));
    for (let i = -4; i <= 4; i++) for (const s of [-1, 1]) pen.line(b, 0.018, [i * 0.22 - 0.4 * s, -0.68], [i * 0.22 + 0.4 * s, 0.68]);
  } else if (design === 4) {
    for (let i = -3; i <= 3; i++) {
      across(a, i * 0.19, 0.03);
      along(a, i * 0.19, 0.03);
    }
  } else if (design === 5) board(0.22, (x, y, odd) => {
    // Squares cut in two
    pen.facet(odd ? a : b, [x - 0.11, y - 0.11], [x + 0.11, y - 0.11], [x - 0.11, y + 0.11]);
  });
  else if (design === 6) {
    for (const x of [-0.2, 0.2]) {
      across(a, x, 0.2);
      across(b, x, 0.04);
    }
    for (const y of [-0.24, 0.2]) {
      along(withAlpha(a, 0.6), y, 0.2);
      along(b, y, 0.04);
    }
  } else if (design === 7) board(0.2, (x, y, odd) => {
    pen.flat(odd ? a : b, x - 0.075, y - 0.075, 0.15, 0.15);
  });
  else if (design === 8) board(0.26, (x, y, odd) => {
    pen.facet(odd ? a : b, [x, y - 0.13], [x + 0.13, y], [x, y + 0.13], [x - 0.13, y]);
    pen.disc(base, x, y, 0.045);
  });
  else if (design === 9) board(0.21, (x, y, odd) => {
    // Basket weave
    for (const k of [-0.06, 0, 0.06]) if (odd) pen.flat(a, x - 0.1, y + k - 0.018, 0.2, 0.036);
    else pen.flat(b, x + k - 0.018, y - 0.1, 0.036, 0.2);
  });
  else if (design === 10) board(0.3, (x, y, odd) => {
    pen.flat(odd ? a : b, x - 0.15, y - 0.15, 0.302, 0.302);
    pen.flat(odd ? b : a, x - 0.065, y - 0.065, 0.13, 0.13);
  });
  else for (let i = -3; i <= 3; i++) {
    along(i % 2 ? a : b, i * 0.17, 0.05);
    across(deep(look, base, 0.24), i * 0.17, 0.05);
  }
}

// ── Penguins ─────────

interface Singer {
  back: string;
  belly: string;
  beak: string;
  cloth: Cloth;
  bow: string;
  button: string;
}
type Part = 'sheet' | 'sing' | 'solo' | 'button' | 'shut' | 'conduct';

const BELLY: readonly Dot[] = [[0, -0.7], [0.2, -0.62], [0.33, -0.36], [0.27, -0.09], [0, -0.03], [-0.27, -0.09], [-0.33, -0.36], [-0.2, -0.62]];

/** One unit high, stands on y = 0 and sings to us */
function penguin(pen: Pen, { back, belly, beak, cloth, bow, button }: Singer, part: Part, lean: number, paper: string, note: string) {
  const { look, pixel } = pen;
  for (const s of [-1, 1]) pen.blob(beak, [[s * 0.05, -0.05], [s * 0.2, -0.06], [s * 0.27, 0.015], [s * 0.15, 0.03], [s * 0.03, 0.015]]);
  const wing = (s: number, tip: Dot) => pen.limb(back, [[s * 0.3, -0.56], [mix(s * 0.44, tip[0], 0.4), mix(-0.42, tip[1], 0.4)], tip], [0.075, 0.08, 0.035]);
  // Wings that lie behind the body
  if (part === 'solo') for (const s of [-1, 1]) wing(s, [s * 0.52, -0.74]);
  else if (part === 'conduct') {
    wing(-1, [-0.5, -0.8]);
    wing(1, [0.54, -0.62]);
  } else if (part !== 'sheet') for (const s of [-1, 1]) wing(s, [s * 0.47, -0.22]);
  pen.blob(back, [[0, -0.74], [0.27, -0.66], [0.4, -0.36], [0.33, -0.07], [0, -0.005], [-0.33, -0.07], [-0.4, -0.36], [-0.27, -0.66]]);
  const front = (c: Ctx) => traceSmooth(c, BELLY);
  pen.form(belly, front);
  // The waistcoat, with a deep opening and two points below
  const coat = (c: Ctx) => {
    c.moveTo(-0.22, -0.68);
    c.quadraticCurveTo(-0.12, -0.5, 0, -0.42);
    c.quadraticCurveTo(0.12, -0.5, 0.22, -0.68);
    c.lineTo(0.42, -0.6);
    c.lineTo(0.42, -0.12);
    c.lineTo(0.13, -0.045);
    c.lineTo(0, -0.14);
    c.lineTo(-0.13, -0.045);
    c.lineTo(-0.42, -0.12);
    c.lineTo(-0.42, -0.6);
    c.closePath();
  };
  pen.clip(front, () => {
    pen.clip(coat, () => pen.at(0, -0.36, 0.72, (p) => checked(p, cloth)));
    pen.stroke(deep(look, cloth.base, 0.72), 0.018, coat);
    pen.line(deep(look, cloth.base, 0.72), 0.014, [0, -0.42], [0, -0.14]);
  });
  const buttons = part === 'button' ? [-0.37, -0.305, -0.24, -0.175, -0.11] : [-0.36, -0.275, -0.19];
  if (pixel > 26) for (const [i, y] of buttons.entries()) pen.ball(button, i === 4 ? 0.045 : 0.035, y, part === 'button' ? 0.026 : 0.022, undefined, 0, 0.01);
  // Head
  pen.at(0, -0.84, 0.225, (p) => {
    const open = part !== 'shut';
    p.ball(back, 0, 0, 1, 0.95);
    p.form(belly, (c) => {
      c.moveTo(0, -0.22);
      c.bezierCurveTo(0.24, -0.8, 0.86, -0.56, 0.78, 0.08);
      c.bezierCurveTo(0.72, 0.66, 0.36, 0.82, 0, 0.82);
      c.bezierCurveTo(-0.36, 0.82, -0.72, 0.66, -0.78, 0.08);
      c.bezierCurveTo(-0.86, -0.56, -0.24, -0.8, 0, -0.22);
    }, 0);
    const mark = distinct(belly, [look.ink, look.pale], 100);
    for (const s of [-1, 1]) {
      if (part === 'sheet' || part === 'sing') p.disc(mark, s * 0.4, -0.12, 0.1, 0.13);
      else p.arc(mark, 0.1, s * 0.4, -0.04, 0.15, Math.PI, TAU);
      p.disc(look.single ? lerpColor(belly, mark, 0.2) : near(look, 5, 0.66), s * 0.55, 0.2, 0.13, 0.1);
    }
    if (open) {
      const wide = part === 'solo' || part === 'button' ? 0.36 : 0.27;
      p.form(deep(look, look.single ? beak : near(look, 5, 0.4), 0.3), (c) => c.ellipse(0, 0.3, wide * 0.86, wide, 0, 0, TAU), 0);
      p.disc(look.single ? light(look, beak, 0.3) : near(look, 5, 0.6), 0, 0.3 + wide * 0.55, wide * 0.5, wide * 0.32);
      p.poly(beak, [[-wide, 0.2], [0, -0.16], [wide, 0.2], [0, 0.14]]);
      p.form(beak, (c) => {
        c.moveTo(-wide, 0.34);
        c.quadraticCurveTo(0, 0.3 + wide * 2.5, wide, 0.34);
        c.quadraticCurveTo(0, 0.3 + wide * 1.5, -wide, 0.34);
      });
    } else p.poly(beak, [[-0.26, 0.18], [0, 0], [0.26, 0.18], [0, 0.42]]);
  }, lean, false, 0.08);
  // Bow tie
  for (const s of [-1, 1]) pen.poly(bow, [[0, -0.585], [s * 0.13, -0.65], [s * 0.13, -0.52]]);
  pen.ball(bow, 0, -0.585, 0.032);
  if (part === 'sheet') {
    pen.at(0, -0.3, 1, (p) => {
      p.poly(paper, [[-0.24, -0.12], [0, -0.08], [0.24, -0.12], [0.24, 0.12], [0, 0.16], [-0.24, 0.12]]);
      p.line(note, 0.014, [0, -0.08], [0, 0.16]);
      if (pixel > 40) for (const s of [-1, 1]) for (const y of [-0.05, 0.01, 0.07]) p.line(lerpColor(paper, note, 0.5), 0.013, [s * 0.05, y + 0.002], [s * 0.2, y - 0.024]);
    });
    for (const s of [-1, 1]) wing(s, [s * 0.23, -0.24]);
  }
  if (part === 'conduct') pen.line(distinct(belly, [note, back], 60), 0.022, [0.54, -0.62], [0.72, -0.86]);
}

/** A grey chick in one long striped sock, half a unit high */
function chick(pen: Pen, down: string, sock: string, band: string, beak: string) {
  const { look } = pen;
  for (const s of [-1, 1]) pen.ball(beak, s * 0.08, 0, 0.07, 0.03);
  const shape: Dot[] = [[-0.17, -0.36], [0.17, -0.36], [0.21, -0.16], [0.14, -0.015], [-0.14, -0.015], [-0.21, -0.16]];
  for (const s of [-1, 1]) pen.limb(down, [[s * 0.16, -0.26], [s * 0.3, -0.36]], [0.05, 0.03]);
  pen.blob(sock, shape);
  pen.clip((c) => traceSmooth(c, shape), () => {
    for (const y of [-0.24, -0.13, -0.02]) pen.flat(band, -0.3, y - 0.025, 0.6, 0.05);
  });
  // The rest of it hangs to the side
  pen.limb(sock, [[0.16, -0.1], [0.3, -0.03], [0.42, -0.03]], [0.06, 0.055, 0.05]);
  pen.ball(band, 0.44, -0.03, 0.05);
  pen.ball(down, 0, -0.42, 0.175, 0.16);
  const face = lerpColor(down, look.pale, 0.6);
  for (const s of [-1, 1]) {
    pen.disc(face, s * 0.065, -0.41, 0.075, 0.09);
    pen.disc(distinct(face, [look.ink, look.pale], 100), s * 0.065, -0.425, 0.022, 0.028);
  }
  pen.ball(beak, 0, -0.365, 0.045, 0.05);
  pen.disc(deep(look, beak, 0.6), 0, -0.36, 0.024, 0.028);
  pen.limb(sock, [[-0.15, -0.345], [0, -0.31], [0.15, -0.345]], [0.026, 0.026, 0.026]);
}

// scheme-mode: semantic — bg tints ice and sky, foregrounds for waistcoats and bow ties
export const waistcoatPenguinChoir: PatternGenerator = {
  name: 'waistcoat-penguin-choir',
  displayName: 'Waistcoat Penguin Choir',
  description:
    'The penguins have been told that black and white is enough, and each has bought a checked waistcoat. One is a tablecloth, one has a button too many and is the soloist, and a chick wears a sock.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const penguinSize = getParam(options, paramDefs, 'penguinSize');
    const designs = Math.round(getParam(options, paramDefs, 'checkDesigns'));
    const choirRows = Math.round(getParam(options, paramDefs, 'choirRows'));

    const look = lookOf(bg, fgColors);
    const { single, night, ink } = look;
    const t = tonesOf(look);
    const { white, by } = t;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.29, 74);
    const [slideX, slideY, firstStory, firstCloth, firstDesign] = rolls(forkRand(rand), 5);
    const birdAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.015);
    const across = 0.86;
    const step = 0.72;
    // After the rows of one choir comes a calm gap with the sky
    const group = choirRows * step + 0.62;
    const [offX, offY] = [slideX * across, slideY * group];
    const [x0, wide] = [-halfX - 0.1, halfX * 2 + 0.2];

    const icy = t.tone(200, 0.8, 0.8);
    const sky = night ? lerpColor(bg, t.tone(215, 0.26, 0.3), 0.6) : lerpColor(lerpColor(bg, icy, 0.6), white, 0.1);
    const ices = night
      ? [lerpColor(bg, t.tone(205, 0.5, 0.56), 0.72), lerpColor(bg, t.tone(200, 0.62, 0.68), 0.76)]
      : [lerpColor(white, icy, 0.42), lerpColor(white, icy, 0.8)];
    const back = lerpColor(ink, t.tone(215, 0.2, 0.1), 0.35);
    const belly = white;
    const beak = single ? by(0.72) : t.tone(32, 0.62, 0.72);
    const paint = single ? [by(0.3), by(0.94), by(0.6), by(0.14)] : [t.red, t.gold, t.green, t.blue, t.violet, t.sky, t.orange, t.cream];

    ctx.fillStyle = sky;
    ctx.fillRect(x0, -halfY - 0.1, wide, halfY * 2 + 0.2);
    for (let band = Math.floor((-halfY - offY) / group) - 1; band * group + offY < halfY + 0.2; band++) {
      const top = band * group + offY;
      // Snow in the gap, and hills of ice far away
      const hill = lerpColor(sky, ices[1], 0.5);
      const many = Math.ceil(halfX / 0.8) + 2;
      for (let i = -many; i <= many; i++) {
        const x = i * 0.8 + wrap(offX, 0.8);
        const high = [0.34, 0.2, 0.28, 0.16][wrap(i, 4)];
        pen.facet(hill, [x - 0.5, top + 0.62], [x - 0.2, top + 0.6 - high * 0.8], [x + 0.02, top + 0.6 - high], [x + 0.24, top + 0.62 - high * 0.5], [x + 0.5, top + 0.62]);
        for (const [dx, dy] of [[0.1, 0.12], [0.42, 0.2], [0.66, 0.06]]) pen.disc(white, x + dx, top + dy, 0.022);
      }
      for (let k = 0; k < choirRows; k++) {
        const y = top + 0.62 + k * step;
        // A step of ice: its top is pale, its front has long cracks
        pen.box(ices[1], x0, y - 0.05, wide, step + 0.1, 0);
        pen.flat(ices[0], x0, y - 0.05, wide, 0.24);
        const cracks = Math.ceil(halfX / 0.62) + 1;
        for (let i = -cracks; i <= cracks; i++) {
          const x = i * 0.62 + wrap(k, 2) * 0.3 + wrap(offX, 0.62);
          pen.line(lerpColor(ices[1], ices[0], 0.6), 0.022, [x, y + 0.26], [x - 0.05, y + 0.4]);
        }
      }
      for (let k = 0; k < choirRows; k++) {
        const y = top + 0.62 + k * step + 0.09;
        const shift = offX + wrap(k + band, 2) * across * 0.5;
        for (let col = Math.floor((-halfX - shift) / across) - 1; col * across + shift - 0.6 < halfX; col++) {
          const x = col * across + shift;
          if (y - 1.2 > halfY || y < -halfY - 0.1) continue;
          const own = rolls(birdAt(band, k, col), 6);
          const place = col * 2 + k * 5 + band * 3 + Math.floor(firstCloth * 12);
          const story = wrap(col + k * 3 + band * 5 + Math.floor(firstStory * 11), 11);
          const cloths = (n: number) => paint[wrap(place + n, paint.length)];
          const base = distinct(belly, [cloths(0), cloths(1), ...paint, ink], 85);
          const a = distinct(base, [cloths(3), white, ...paint, ink], 105);
          const b = distinct(base, [cloths(5), ...paint, white, ink], 85);
          const cloth: Cloth = { base, a, b, design: wrap(wrap(place, designs) + Math.floor(firstDesign * 12), 12) };
          const singer: Singer = {
            back,
            belly,
            beak,
            cloth,
            bow: distinct(belly, [cloths(2), cloths(3), ...paint, ink], 95),
            button: distinct(base, [t.gold, white, ink], 80),
          };
          const size = 0.94 * penguinSize * (0.94 + own[0] * 0.1);
          const lean = (own[1] - 0.5) * 0.36;
          const note = lerpColor(ink, t.blue, 0.4);
          pen.disc(withAlpha(ink, 0.18), x, y + 0.01, size * 0.36, 0.035);
          if (story === 4) {
            // A tablecloth, with its lace and with the cup still on it
            const red = distinct(belly, [t.red, ink], 90);
            pen.at(x, y, size, (p) => {
              penguin(p, { ...singer, cloth: { base: white, a: red, b: red, design: 1 } }, 'sing', lean, white, note);
              const sheet = (c: Ctx) => {
                c.moveTo(-0.27, -0.66);
                c.quadraticCurveTo(0, -0.5, 0.27, -0.66);
                c.quadraticCurveTo(0.42, -0.4, 0.46, -0.1);
                for (let i = 0; i < 6; i++) c.quadraticCurveTo(0.46 - (i + 0.5) * 0.153, 0.02, 0.46 - (i + 1) * 0.153, -0.1);
                c.quadraticCurveTo(-0.42, -0.4, -0.27, -0.66);
                c.closePath();
              };
              p.form(white, sheet);
              p.clip(sheet, () => {
                for (let i = -4; i <= 4; i++) {
                  p.flat(withAlpha(red, 0.62), i * 0.15 - 0.0375, -0.7, 0.075, 0.8);
                  p.flat(withAlpha(red, 0.62), -0.5, -0.36 + i * 0.15 - 0.0375, 1, 0.075);
                }
              });
              // The cup lies on the head
              p.at(0.03, -1.04, 1, (q) => {
                q.ball(white, 0, 0, 0.14, 0.03);
                q.form(distinct(sky, [t.sky, t.gold, ink], 70), (c) => {
                  c.moveTo(-0.08, -0.13);
                  c.quadraticCurveTo(-0.07, -0.01, 0, -0.01);
                  c.quadraticCurveTo(0.07, -0.01, 0.08, -0.13);
                  c.closePath();
                });
                q.arc(distinct(sky, [t.sky, t.gold, ink], 70), 0.022, 0.09, -0.08, 0.035, -1.6, 1.6);
              }, 0.12);
            });
            continue;
          }
          if (story === 7) {
            // The soloist
            pen.at(x, y, size * 1.08, (p) => {
              penguin(p, singer, 'button', lean * 0.5, white, note);
              const ring = distinct(back, [white, t.gold], 60);
              for (const s of [-1, 1]) for (const k of [0, 1]) p.arc(ring, 0.024, s * 0.23, -0.86, 0.09 + k * 0.08, s > 0 ? -0.75 : Math.PI - 0.55, s > 0 ? 0.55 : Math.PI + 0.75);
            });
            continue;
          }
          if (story === 1) {
            const down = lerpColor(back, white, 0.5);
            const sock = distinct(ices[0], [cloths(1), t.red, ink], 90);
            pen.at(x - 0.02, y + 0.03, 1.12 * penguinSize, (p) => chick(p, down, sock, distinct(sock, [white, ink], 80), beak), 0, own[2] < 0.5);
            continue;
          }
          const part: Part = story === 9 ? 'conduct' : own[3] < 0.36 ? 'sheet' : own[3] < 0.5 ? 'solo' : own[3] < 0.62 ? 'shut' : 'sing';
          pen.at(x, y, size, (p) => penguin(p, singer, part, lean, white, note));
        }
      }
    }
    ctx.restore();
  },
};
