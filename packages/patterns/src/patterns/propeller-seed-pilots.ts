import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'seedSize', label: 'Seed Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spin', label: 'Spin', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'pilots', label: 'Pilots', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** The outline of a limb as a path, for fills and for ornament inside it */
function tube(points: readonly Dot[], widths: readonly number[], steps = 8): (ctx: Ctx) => void {
  const spots = sampleLimb(points, widths, steps);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  return (ctx) => {
    spots.forEach(([x, y, w], i) => {
      const spot: Dot = [x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w];
      if (i) ctx.lineTo(...spot);
      else ctx.moveTo(...spot);
    });
    ctx.arc(spots[last][0], spots[last][1], spots[last][2], heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
    for (let i = last; i >= 0; i--) ctx.lineTo(spots[i][0] - Math.sin(heading[i]) * spots[i][2], spots[i][1] + Math.cos(heading[i]) * spots[i][2]);
    ctx.arc(spots[0][0], spots[0][1], spots[0][2], heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
    ctx.closePath();
  };
}

interface Air {
  look: Look;
  line: string;
  red: string;
  yellow: string;
  green: string;
  blue: string;
  brown: string;
  wood: string;
}

// ── Seeds ─────────

/** One wing, from the nut at the origin to the right */
function wing(pen: Pen, tone: string, tip: string, veins: boolean, rim = 0.026) {
  const outline = (c: Ctx) => traceSmooth(c, [[0.04, -0.03], [0.22, -0.07], [0.48, -0.09], [0.7, -0.06], [0.79, 0.03], [0.68, 0.125], [0.48, 0.13], [0.24, 0.05], [0.05, 0.03]]);
  pen.form(tone, outline, rim);
  pen.clip(outline, () => {
    pen.disc(tip, 0.8, 0.05, 0.27, 0.24);
    const vein = deep(pen.look, tone, 0.42);
    if (veins) for (let i = 0; i < 8; i++) {
      const x = 0.1 + i * 0.075;
      pen.stroke(vein, 0.017, (c) => {
        c.moveTo(x, -0.05 - i * 0.004);
        c.quadraticCurveTo(x + 0.12, -0.03, x + 0.15 + i * 0.012, 0.18);
      });
    }
    pen.curve(vein, 0.05, [[0.02, -0.015], [0.22, -0.062], [0.48, -0.08], [0.7, -0.052]]);
  });
}

const pair = (pen: Pen, turn: number, tone: string, tip: string, veins: boolean, rim?: number) => {
  for (const half of [0, Math.PI]) pen.at(0, 0, 1, (p) => wing(p, tone, tip, veins, rim), turn + half);
};

function leaf(pen: Pen, color: string, turn: number, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    p.line(deep(p.look, color, 0.45), 0.05, [0, 0.42], [0, 0.72]);
    const half: Dot[] = [[0, -0.62], [0.13, -0.36], [0.26, -0.42], [0.24, -0.14], [0.58, -0.3], [0.53, -0.12], [0.66, -0.03], [0.36, 0.17], [0.42, 0.33], [0.06, 0.32], [0, 0.44]];
    p.poly(color, [...half, ...half.slice(1, -1).reverse().map(([hx, hy]): Dot => [-hx, hy])], 0.05);
    const vein = deep(p.look, color, 0.36);
    p.line(vein, 0.032, [0, 0.42], [0, -0.42]);
    for (const s of [-1, 1]) {
      p.line(vein, 0.026, [0, 0.3], [s * 0.42, -0.12]);
      p.line(vein, 0.026, [0, 0.33], [s * 0.26, 0.22]);
    }
  }, turn);
}

// ── Crews. They sit at the origin; what lies below y = 0.05 hides in the nut ─────────

function eyes(p: Pen, air: Air, x: number, y: number, gap: number, size: number, shut = false) {
  for (const s of [-1, 1]) {
    if (shut) p.arc(air.line, size * 0.5, x + s * gap, y, size * 0.8, 0.2, Math.PI - 0.2);
    else {
      p.ball(air.look.pale, x + s * gap, y, size * 1.25, size * 1.35, 0, 0.014);
      p.disc(air.line, x + s * gap + size * 0.25, y + size * 0.1, size * 0.68, size * 0.78);
    }
  }
}

/** Flying glasses pushed up on the forehead or worn */
function goggles(p: Pen, air: Air, x: number, y: number, size: number) {
  p.line(air.brown, size * 0.55, [x - size * 2.5, y + size * 0.1], [x + size * 2.5, y + size * 0.1]);
  for (const s of [-1, 1]) {
    p.ball(lerpColor(air.look.pale, air.blue, 0.3), x + s * size * 1.08, y, size, size, 0, 0.018);
    p.line(air.look.pale, size * 0.3, [x + s * size * 1.08 - size * 0.4, y + size * 0.1], [x + s * size * 1.08 + size * 0.1, y - size * 0.4]);
  }
}

const feelers = (p: Pen, color: string, x: number, y: number, h: number) => {
  for (const s of [-1, 1]) {
    p.curve(color, 0.018, [[x + s * 0.03, y], [x + s * 0.06, y - h * 0.6], [x + s * 0.11, y - h]]);
    p.disc(color, x + s * 0.11, y - h, 0.022);
  }
};

function beetle(p: Pen, air: Air, coat: string, spots: 'dots' | 'bars') {
  const { look, line } = air;
  const dark = lerpColor(look.ink, look.pale, 0.16);
  feelers(p, dark, 0, -0.38, 0.13);
  const shell = (c: Ctx) => c.ellipse(0, -0.06, 0.17, 0.2, 0, 0, TAU);
  p.form(coat, shell, 0.022);
  p.clip(shell, () => {
    if (spots === 'bars') for (const y of [-0.16, -0.05, 0.06]) p.line(dark, 0.045, [-0.2, y], [0.2, y]);
    else for (const [x, y] of [[-0.09, -0.12], [0.09, -0.12], [-0.1, 0.02], [0.1, 0.02]]) p.disc(dark, x, y, 0.035);
    p.line(dark, 0.02, [0, -0.3], [0, 0.2]);
  });
  p.ball(lerpColor(coat, look.pale, 0.72), 0, -0.29, 0.13, 0.115, 0, 0.022);
  eyes(p, air, 0, -0.29, 0.045, 0.024);
  p.arc(line, 0.014, 0, -0.262, 0.04, 0.3, Math.PI - 0.3);
}

const scarfTail = (p: Pen, color: string, x: number, y: number) => {
  p.limb(color, [[x + 0.1, y], [x - 0.1, y]], [0.03, 0.03], 0.018);
  p.limb(color, [[x - 0.1, y], [x - 0.22, y - 0.06], [x - 0.32, y + 0.01]], [0.028, 0.03, 0.036], 0.018);
};

type Crew = (p: Pen, air: Air, tone: string) => void;
const CREWS: readonly Crew[] = [
  // A mouse, very proud
  (p, air) => {
    const { look, line, red } = air;
    const fur = look.single ? toned(look, look.brights[0], 0.72) : lerpColor(lerpColor(look.ink, look.pale, 0.55), near(look, 28, 0.6), 0.25);
    p.blob(fur, [[0, -0.26], [-0.13, -0.12], [-0.14, 0.08], [0.14, 0.08], [0.13, -0.12]], 0.022);
    for (const s of [-1, 1]) {
      p.ball(fur, s * 0.12, -0.46, 0.085, 0.085, 0, 0.022);
      p.disc(lerpColor(fur, look.single ? look.pale : near(look, 350, 0.7), 0.6), s * 0.12, -0.455, 0.05);
    }
    p.blob(fur, [[0, -0.47], [-0.13, -0.38], [-0.12, -0.27], [0, -0.2], [0.12, -0.27], [0.13, -0.38]], 0.022);
    goggles(p, air, 0, -0.415, 0.046);
    for (const s of [-1, 1]) {
      p.disc(line, s * 0.05, -0.315, 0.018);
      p.line(line, 0.01, [s * 0.05, -0.255], [s * 0.17, -0.28]);
      p.line(line, 0.01, [s * 0.05, -0.245], [s * 0.17, -0.235]);
    }
    p.ball(look.single ? line : near(look, 350, 0.6), 0, -0.262, 0.024, 0.019, 0, 0.012);
    scarfTail(p, red, 0, -0.18);
  },
  (p, air) => {
    beetle(p, air, air.red, 'dots');
    goggles(p, air, 0, -0.37, 0.04);
  },
  // An elegant snail with a hat and a glass
  (p, air, tone) => {
    const { look, line, yellow } = air;
    const skin = look.single ? toned(look, look.brights[0], 0.84) : lerpColor(yellow, look.pale, 0.5);
    const shell = distinct(tone, [air.blue, air.red, look.pale], 80);
    p.limb(skin, [[-0.2, 0.05], [0.06, 0.03], [0.14, -0.14], [0.14, -0.3]], [0.03, 0.06, 0.055, 0.06], 0.022);
    p.ball(shell, -0.06, -0.14, 0.17, 0.17, 0, 0.022);
    p.stroke(deep(look, shell, 0.5), 0.022, (c) => {
      for (let i = 0; i <= 26; i++) c.lineTo(...polar(0.145 - i * 0.0052, i * 0.42 + 0.5, -0.06, -0.14));
    });
    for (const s of [-1, 1]) {
      p.limb(skin, [[0.14 + s * 0.02, -0.32], [0.14 + s * 0.055, -0.44]], [0.017, 0.015], 0.018);
      p.ball(look.pale, 0.14 + s * 0.06, -0.455, 0.034, 0.034, 0, 0.014);
      p.disc(line, 0.14 + s * 0.06 + 0.008, -0.45, 0.017);
    }
    p.arc(line, 0.014, 0.155, -0.3, 0.035, 0.2, Math.PI - 0.5);
    for (let i = 0; i < 5; i++) p.ball(look.pale, 0.085 + i * 0.027, -0.2 + Math.sin((i / 4) * Math.PI) * 0.018, 0.017, 0.017, 0, 0.01);
    p.at(0.08, -0.48, 0.13, (h) => {
      h.box(line, -0.6, -0.9, 1.2, 0.9, 0.08, 0);
      h.box(line, -1.05, -0.08, 2.1, 0.17, 0.08, 0);
      h.flat(air.red, -0.6, -0.34, 1.2, 0.2);
    }, -0.2);
  },
  // Two of them play cards and nobody steers
  (p, air) => {
    const { look, red } = air;
    p.at(-0.15, 0, 0.82, (q) => beetle(q, air, air.green, 'bars'));
    p.at(0.16, 0.01, 0.82, (q) => beetle(q, air, air.yellow, 'dots'));
    for (const [x, turn] of [[-0.07, -0.3], [-0.03, 0], [0.02, 0.3]]) p.at(x, -0.09, 1, (q) => {
      q.box(look.pale, -0.035, -0.055, 0.07, 0.11, 0.012, 0.014);
      q.disc(red, 0, 0, 0.018);
    }, turn);
    for (const [x, turn] of [[0.1, -0.2], [0.15, 0.15]]) p.at(x, -0.06, 1, (q) => {
      q.box(red, -0.035, -0.055, 0.07, 0.11, 0.012, 0.014);
      q.line(look.pale, 0.012, [-0.018, -0.03], [0.018, 0.03]);
    }, turn);
  },
  // An ant has thrown the anchor
  (p, air) => {
    const { look, brown, yellow } = air;
    const coat = look.single ? toned(look, look.brights[0], look.night ? 0.7 : 0.24) : lerpColor(near(look, 12, 0.34), look.pale, look.night ? 0.2 : 0.05);
    p.curve(yellow, 0.024, [[0.12, -0.1], [0.3, 0.02], [0.24, 0.3], [0.3, 0.5]]);
    p.at(0.3, 0.56, 1, (q) => {
      q.limb(look.single ? look.pale : lerpColor(yellow, brown, 0.25), [[0, -0.02], [0, 0.07], [0, 0.13]], [0.075, 0.07, 0.02], 0.02);
      q.form(brown, (c) => {
        c.moveTo(-0.1, 0);
        c.bezierCurveTo(-0.1, -0.12, 0.1, -0.12, 0.1, 0);
        c.quadraticCurveTo(0, 0.03, -0.1, 0);
      }, 0.02);
      for (const x of [-0.05, 0, 0.05]) q.line(deep(look, brown, 0.45), 0.012, [x, -0.07], [x * 1.4, 0]);
    }, 0.12);
    p.ball(coat, -0.02, -0.03, 0.12, 0.14, 0, 0.022);
    p.ball(coat, 0, -0.18, 0.075, 0.07, 0, 0.022);
    feelers(p, coat, 0, -0.38, 0.12);
    p.ball(coat, 0, -0.31, 0.12, 0.1, 0, 0.022);
    eyes(p, air, 0.02, -0.32, 0.045, 0.025);
    p.limb(coat, [[0.05, -0.18], [0.14, -0.2], [0.13, -0.1]], [0.02, 0.018, 0.018], 0.016);
    p.limb(coat, [[-0.05, -0.18], [-0.16, -0.2], [-0.2, -0.3]], [0.02, 0.018, 0.018], 0.016);
  },
  // A caterpillar needs both wings
  (p, air) => {
    const { line, green, yellow, red } = air;
    for (let i = 6; i >= 0; i--) {
      const [x, y] = [-0.38 + i * 0.105, 0.01 - Math.abs(Math.sin(i * 0.95)) * 0.13];
      p.line(line, 0.022, [x, y + 0.04], [x + 0.01, y + 0.105]);
      p.ball(i % 2 ? green : yellow, x, y, 0.082, 0.085, 0, 0.022);
    }
    feelers(p, line, 0.31, -0.33, 0.1);
    p.ball(green, 0.31, -0.23, 0.115, 0.11, 0, 0.022);
    eyes(p, air, 0.33, -0.24, 0.042, 0.024);
    p.arc(line, 0.014, 0.335, -0.2, 0.035, 0.3, Math.PI - 0.3);
    p.form(red, (c) => {
      c.moveTo(0.2, -0.28);
      c.bezierCurveTo(0.2, -0.4, 0.42, -0.4, 0.42, -0.28);
      c.quadraticCurveTo(0.31, -0.31, 0.2, -0.28);
    }, 0.02);
  },
  // A bee who paid for a ticket
  (p, air) => {
    const { look, line, yellow, brown } = air;
    for (const s of [-1, 1]) p.ball(withAlpha(look.pale, 0.86), s * 0.17, -0.2, 0.12, 0.065, s * 0.7, 0.018);
    const belly = (c: Ctx) => c.ellipse(0, -0.05, 0.15, 0.17, 0, 0, TAU);
    p.form(yellow, belly, 0.022);
    p.clip(belly, () => {
      for (const y of [-0.12, -0.01, 0.1]) p.line(line, 0.05, [-0.2, y], [0.2, y]);
    });
    feelers(p, line, 0, -0.36, 0.12);
    p.ball(yellow, 0, -0.28, 0.12, 0.11, 0, 0.022);
    eyes(p, air, 0, -0.28, 0.045, 0.024, true);
    p.arc(line, 0.014, 0, -0.245, 0.04, 0.3, Math.PI - 0.3);
    p.box(brown, 0.12, -0.14, 0.2, 0.15, 0.02, 0.02);
    p.arc(line, 0.02, 0.22, -0.145, 0.04, Math.PI, TAU);
    p.line(light(look, brown, 0.5), 0.018, [0.17, -0.13], [0.17, 0]);
    p.line(light(look, brown, 0.5), 0.018, [0.27, -0.13], [0.27, 0]);
  },
  // The spider has a lever for every leg
  (p, air) => {
    const { look, line, red } = air;
    const coat = look.single ? toned(look, look.brights[0], 0.4) : lerpColor(near(look, 285, 0.42), look.pale, look.night ? 0.25 : 0.12);
    for (const s of [-1, 1]) for (let i = 0; i < 4; i++) {
      const [x, y] = [s * (0.2 + i * 0.05), -0.02 - i * 0.075];
      p.line(line, 0.018, [x, 0.08], [x, y]);
      p.ball(red, x, y, 0.024, 0.024, 0, 0.012);
      p.curve(coat, 0.026, [[s * 0.08, -0.14], [s * (0.13 + i * 0.03), -0.2 - i * 0.06], [x, y - 0.015]]);
    }
    p.ball(coat, 0, -0.14, 0.16, 0.15, 0, 0.022);
    p.line(light(look, coat, 0.6), 0.022, [-0.06, -0.24], [0, -0.21], [0.06, -0.24]);
    for (const [x, y, r] of [[-0.05, -0.15, 0.038], [0.05, -0.15, 0.038], [-0.11, -0.17, 0.018], [0.11, -0.17, 0.018]]) {
      p.ball(look.pale, x, y, r, r, 0, 0.012);
      p.disc(line, x + 0.006, y + 0.004, r * 0.52);
    }
    p.arc(line, 0.014, 0, -0.09, 0.045, 0.2, Math.PI - 0.2);
  },
  // A worm in a pilot's cap
  (p, air) => {
    const { look, line, brown } = air;
    const skin = look.single ? toned(look, look.brights[0], 0.78) : lerpColor(near(look, 350, 0.64), look.pale, 0.25);
    const body = tube([[-0.1, 0.1], [-0.12, -0.08], [0.02, -0.18], [0.04, -0.36]], [0.07, 0.07, 0.07, 0.085], 7);
    p.form(skin, body, 0.022);
    p.clip(body, () => {
      for (const [x, y] of [[-0.12, 0.02], [-0.1, -0.08], [-0.02, -0.16], [0.03, -0.24]]) p.arc(deep(look, skin, 0.25), 0.018, x, y - 0.05, 0.09, 0.3, 2.8);
    });
    p.disc(line, 0.025, -0.36, 0.017);
    p.disc(line, 0.09, -0.36, 0.017);
    p.arc(line, 0.014, 0.06, -0.33, 0.03, 0.2, Math.PI - 0.2);
    p.form(brown, (c) => {
      c.moveTo(-0.06, -0.3);
      c.bezierCurveTo(-0.1, -0.56, 0.17, -0.55, 0.14, -0.4);
      c.quadraticCurveTo(0.04, -0.43, -0.005, -0.39);
      c.lineTo(-0.01, -0.28);
      c.closePath();
    }, 0.02);
    goggles(p, air, 0.055, -0.45, 0.034);
  },
  // Asleep under a petal, on the night line
  (p, air) => {
    const { look, blue } = air;
    beetle(p, air, blue, 'dots');
    const face = lerpColor(blue, look.pale, 0.72);
    p.disc(face, 0, -0.29, 0.11, 0.09);
    eyes(p, air, 0, -0.3, 0.045, 0.026, true);
    p.form(look.single ? look.pale : lerpColor(near(look, 340, 0.68), look.pale, 0.35), (c) => {
      c.moveTo(-0.2, 0.08);
      c.quadraticCurveTo(-0.22, -0.13, 0, -0.17);
      c.quadraticCurveTo(0.22, -0.13, 0.2, 0.08);
      c.closePath();
    }, 0.02);
    p.poly(look.pale, [[-0.13, -0.35], [0.02, -0.55], [0.13, -0.35]], 0.02);
    p.ball(air.red, 0.04, -0.56, 0.032, 0.032, 0, 0.014);
  },
];

/** The ladybird on the ground, with two leaves as signals; feet on y = 0, half a unit tall */
function marshal(p: Pen, air: Air) {
  const { look, line, yellow } = air;
  for (const s of [-1, 1]) {
    p.line(line, 0.026, [s * 0.05, -0.08], [s * 0.06, 0], [s * 0.1, 0]);
    p.limb(line, [[s * 0.1, -0.26], [s * 0.24, -0.3], [s * 0.28, -0.46]], [0.016, 0.015, 0.014], 0);
    p.blob(yellow, [[s * 0.28, -0.44], [s * 0.2, -0.58], [s * 0.3, -0.76], [s * 0.4, -0.58]], 0.022);
    p.line(deep(look, yellow, 0.4), 0.014, [s * 0.28, -0.46], [s * 0.3, -0.7]);
  }
  p.at(0, -0.18, 1, (q) => beetle(q, air, air.red, 'dots'));
  p.at(0, -0.57, 1, (q) => q.box(yellow, -0.1, -0.02, 0.2, 0.05, 0.02, 0.016));
}

// scheme-mode: semantic — autumn hues are chosen for the wings, green for the ground
export const propellerSeedPilots: PatternGenerator = {
  name: 'propeller-seed-pilots',
  displayName: 'Propeller Seed Pilots',
  description:
    'Maple seeds are small propeller planes: beetles, a mouse and an elegant snail turn down through the autumn air in them, one crew plays cards, one uses an acorn as an anchor, and on the ground a ladybird waves them in with two leaves, by the light of tiny lamps.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const seedSize = getParam(options, paramDefs, 'seedSize');
    const spin = getParam(options, paramDefs, 'spin');
    const pilots = getParam(options, paramDefs, 'pilots');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.24, 54);
    const [slideX, first, step, firstTone, slideGround] = rolls(forkRand(rand), 5);
    const planeAt = forkPlaces(rand);
    const airAt = forkPlaces(rand);
    const treeAt = forkPlaces(rand);
    const groundAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.024);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    // Branches and ground sit on the edges of the part that stays visible
    const edge = halfY / getOversampleScale(options);
    const reach = halfX + 0.2;

    const hue = (angle: number, level: number) => (single ? toned(look, brights[0], level) : near(look, angle, level));
    const air: Air = {
      look,
      line: lerpColor(ink, single ? brights[0] : near(look, 20, 0.3), 0.1),
      red: hue(6, single ? 0.34 : 0.48),
      yellow: hue(46, 0.76),
      green: hue(130, 0.5),
      blue: hue(215, single ? 0.44 : 0.5),
      brown: hue(24, 0.38),
      wood: hue(24, night ? 0.4 : 0.42),
    };
    const sky = night ? lerpColor(bg, air.blue, 0.12) : lerpColor(bg, single ? pale : near(look, 40, 0.8), 0.22);
    pen.flat(sky, -reach, -halfY - 0.1, reach * 2, halfY * 2 + 0.2);
    // Broad bands of evening light
    const glow = night ? hue(280, 0.34) : hue(24, 0.72);
    for (let k = 0; k < 4; k++) pen.form(lerpColor(sky, glow, 0.1 + k * 0.1), (c) => {
      const y = edge - 2.5 + k * 0.56;
      c.moveTo(-reach, halfY + 0.2);
      for (let x = Math.floor(-reach / 0.3) * 0.3; x <= reach + 0.3; x += 0.3) c.lineTo(x, y + Math.sin(x * 0.7 + k * 1.9 + slideX * 6) * 0.16);
      c.lineTo(reach, halfY + 0.2);
      c.closePath();
    }, 0);

    // Far away: seeds without a crew, single leaves
    const autumn = single ? [0.5, 0.7, 0.36].map((level) => toned(look, brights[0], level)) : [near(look, 8, 0.52), near(look, 28, 0.6), near(look, 46, 0.74), near(look, 340, 0.44)];
    const far = (color: string) => lerpColor(color, lerpColor(sky, glow, 0.2), 0.66);
    for (let row = Math.floor(-halfY / 0.62) - 1; row * 0.62 < halfY; row++) for (let col = Math.floor(-reach / 0.8) - 1; col * 0.8 < reach; col++) {
      const [there, jx, jy, turn, tint, kind] = rolls(airAt(row, col), 6);
      if (there > 0.3) continue;
      const [x, y, color] = [(col + jx) * 0.8, (row + jy) * 0.62, far(pick(autumn, tint))];
      if (kind < 0.55) pen.at(x, y, 0.36, (p) => {
        pair(p, turn * TAU, color, light(look, color, 0.2), false);
        p.ball(deep(look, color, 0.2), 0, 0, 0.1, 0.08, 0, 0.03);
      }, 0, false, 0.012);
      else leaf(pen, color, turn * TAU, x, y, 0.22 + tint * 0.08);
    }

    // The planes
    const space = edge * 2 - 1.75;
    const lines = Math.max(1, Math.round(space / 0.96));
    const across = 1.56;
    const stride = pick([1, 3, 7, 9], step);
    for (let row = 0; row < lines; row++) for (let col = Math.floor((-halfX - slideX * across) / across) - 1; col * across < halfX + across; col++) {
      const [jx, jy, turn, tint, crewed, side, lean, extra] = rolls(planeAt(row, col), 8);
      const x = (col + slideX + wrap(row, 2) * 0.5 + (jx - 0.5) * 0.16) * across;
      const y = -edge + 0.94 + (row + 0.5) * (space / lines) + (jy - 0.5) * 0.24 + (wrap(col, 2) - 0.5) * 0.2;
      if (Math.abs(x) > halfX + 1) continue;
      const tones = single ? [0.56, 0.78, 0.4, 0.88].map((level) => toned(look, brights[0], level)) : [near(look, 30, 0.66), near(look, 8, 0.6), near(look, 90, 0.66), near(look, 46, 0.78), near(look, 345, 0.62), near(look, 170, 0.62)];
      const tone = lerpColor(tones[wrap(col + row * 3 + Math.floor(firstTone * tones.length), tones.length)], pale, 0.12);
      const tip = tint < 0.5 ? deep(look, tone, 0.2) : light(look, tone, 0.4);
      const angle = (turn - 0.5) * 1.5 + (side < 0.5 ? 0 : 0.35);
      const crew = CREWS[wrap((col + row * 3) * stride + Math.floor(first * CREWS.length), CREWS.length)];
      pen.at(x, y, 1.02 * seedSize, (p) => {
        // Where the wings were a moment ago
        const ghosts = spin > 0.84 ? 2 : spin > 0.15 ? 1 : 0;
        for (let k = ghosts; k > 0; k--) {
          const faint = lerpColor(tone, lerpColor(sky, glow, 0.24), 0.36 + k * 0.2);
          pair(p, angle + (k === 1 ? Math.PI / 2 : Math.PI / 4) * (side < 0.5 ? 1 : -1), faint, faint, k === 1, 0);
        }
        pair(p, angle, tone, tip, true);
        const marks = night ? light(look, tone, 0.5) : lerpColor(pale, tone, 0.1);
        if (spin > 0.12) for (const half of [0, Math.PI]) for (const k of [0, 1]) p.arc(marks, 0.03, 0, 0, 0.8 + k * 0.07, angle + half + 0.42 + k * 0.12, angle + half + 0.42 + spin * (0.75 - k * 0.3));
        // The nut is the cockpit, and it stays upright
        const nut = lerpColor(hue(80, 0.46), air.brown, 0.4 + extra * 0.3);
        p.at(0, 0, 1, (q) => {
          q.ball(deep(look, nut, 0.5), 0, -0.02, 0.24, 0.13, 0, 0.022);
          if (crewed < pilots) crew(q, air, tone);
          const front = (c: Ctx) => {
            c.moveTo(-0.27, -0.03);
            c.bezierCurveTo(-0.27, 0.28, 0.27, 0.28, 0.27, -0.03);
            c.quadraticCurveTo(0.14, 0.05, 0, 0.03);
            c.quadraticCurveTo(-0.14, 0.05, -0.27, -0.03);
          };
          q.form(nut, front, 0.024);
          q.clip(front, () => {
            q.disc(light(look, nut, 0.4), -0.13, 0.03, 0.09, 0.05, 0.4);
            for (const s of [-1, 0, 1]) q.curve(deep(look, nut, 0.36), 0.016, [[s * 0.13, 0.03], [s * 0.1, 0.12], [s * 0.04, 0.22]]);
          });
          q.ball(air.yellow, 0, 0.105, 0.04, 0.04, 0, 0.016);
        }, (lean - 0.5) * 0.36, side < 0.5);
      });
    }

    // The tree they came from
    pen.stroke(deep(look, air.wood, 0.66), 0.19, (c) => {
      for (let x = Math.floor(-reach / 0.3) * 0.3; x <= reach + 0.3; x += 0.3) c.lineTo(x, -edge + 0.13 + Math.sin(x * 0.9 + slideX * 5) * 0.07);
    });
    pen.stroke(air.wood, 0.145, (c) => {
      for (let x = Math.floor(-reach / 0.3) * 0.3; x <= reach + 0.3; x += 0.3) c.lineTo(x, -edge + 0.13 + Math.sin(x * 0.9 + slideX * 5) * 0.07);
    });
    if (edge < halfY) pen.flat(air.wood, -reach, -halfY - 0.1, reach * 2, halfY - edge + 0.1);
    for (let i = Math.floor(-reach / 0.34) - 1; i * 0.34 < reach + 0.4; i++) {
      const [jx, drop, turn, tint, size, seed] = rolls(treeAt(i), 6);
      const x = (i + jx * 0.7) * 0.34;
      const y = -edge + 0.12 + drop * 0.34;
      const color = pick(autumn, tint);
      if (seed < 0.24) {
        // Ready to go
        pen.line(air.wood, 0.03, [x, -edge + 0.12], [x, y + 0.24]);
        pen.at(x, y + 0.28, 0.5, (p) => {
          for (const s of [-1, 1]) p.at(0, 0, 1, (q) => wing(q, air.green, light(look, air.green, 0.3), true), 1.05, s < 0, 0.03);
          p.ball(deep(look, air.green, 0.2), 0, 0.01, 0.1, 0.08, 0, 0.03);
        });
      }
      pen.line(air.wood, 0.034, [x - 0.06, -edge + 0.12], [x, y]);
      leaf(pen, color, Math.PI + (turn - 0.5) * 1.5, x, y + 0.08, 0.34 + size * 0.14);
    }

    // The landing place
    const floor = edge - 0.42;
    const moss = night ? toned(look, air.green, 0.36) : air.green;
    const hill = (color: string, lift: number, wave: number) => pen.form(color, (c) => {
      c.moveTo(-reach - 0.2, halfY + 0.4);
      for (let x = Math.floor(-reach / 0.2) * 0.2 - 0.2; x <= reach + 0.4; x += 0.2) c.lineTo(x, floor - lift + Math.sin(x * wave + slideGround * 9) * 0.06);
      c.lineTo(reach + 0.2, halfY + 0.4);
      c.closePath();
    }, 0.024);
    hill(lerpColor(moss, lerpColor(sky, glow, 0.4), 0.34), 0.16, 1.1);
    hill(moss, 0, 0.7);
    const strip = lerpColor(hue(40, 0.7), sky, night ? 0.45 : 0.3);
    pen.form(strip, (c) => {
      for (let x = Math.floor(-reach / 0.2) * 0.2 - 0.2; x <= reach + 0.4; x += 0.2) c.lineTo(x, floor + 0.15 + Math.sin(x * 0.7 + slideGround * 9) * 0.03);
      c.lineTo(reach + 0.4, halfY + 0.4);
      c.lineTo(-reach - 0.4, halfY + 0.4);
      c.closePath();
    }, 0.02);
    for (let i = Math.floor(-reach / 0.42) - 1; i * 0.42 < reach; i++) pen.line(pale, 0.05, [i * 0.42, floor + 0.3], [i * 0.42 + 0.2, floor + 0.3]);
    for (let i = Math.floor(-reach / 0.17) - 1; i * 0.17 < reach; i++) {
      const [jx, tall, lean] = rolls(groundAt(i, 1), 3);
      const x = (i + jx) * 0.17;
      pen.limb(lerpColor(moss, tall < 0.5 ? ink : pale, 0.16), [[x, floor + 0.13], [x + (lean - 0.5) * 0.06, floor], [x + (lean - 0.5) * 0.2, floor - 0.08 - tall * 0.12]], [0.022, 0.016, 0.004], 0.01);
    }
    const base = floor + 0.17;
    for (let i = Math.floor(-reach / 0.52) - 1; i * 0.52 < reach + 0.5; i++) {
      // Every ninth place belongs to the ladybird, the others to lamps, toadstools and passengers
      const spot = wrap(i, 9);
      const x = (i + slideGround) * 0.52;
      const [size, kind] = rolls(groundAt(i, 2), 2);
      if (spot === 0) pen.at(x, base + 0.06, 1.12, (p) => {
        p.disc(withAlpha(ink, 0.22), 0, 0.01, 0.24, 0.04);
        marshal(p, air);
      });
      else if (spot === 5) pen.at(x, base, 0.9 + size * 0.2, (p) => {
        // The tower
        p.limb(pale, [[0, 0], [0.01, -0.42]], [0.13, 0.09]);
        p.form(deep(look, air.brown, 0.2), (c) => c.roundRect(-0.045, -0.14, 0.09, 0.14, [0.045, 0.045, 0, 0]), 0.018);
        for (const s of [-1, 1]) p.ball(air.yellow, s * 0.045, -0.27, 0.03, 0.035, 0, 0.018);
        p.form(air.red, (c) => {
          c.moveTo(-0.32, -0.38);
          c.bezierCurveTo(-0.3, -0.74, 0.3, -0.74, 0.32, -0.38);
          c.quadraticCurveTo(0, -0.3, -0.32, -0.38);
        });
        for (const [dx, dy, r] of [[-0.18, -0.46, 0.045], [0, -0.55, 0.055], [0.17, -0.46, 0.042]]) p.disc(pale, dx, dy, r);
        p.line(air.line, 0.022, [0.02, -0.64], [0.02, -0.92]);
        for (let k = 0; k < 4; k++) p.poly(k % 2 ? pale : air.blue, [[0.03 + k * 0.085, -0.91 + k * 0.02], [0.115 + k * 0.085, -0.89 + k * 0.02], [0.115 + k * 0.085, -0.8 - k * 0.004], [0.03 + k * 0.085, -0.785 - k * 0.004]], 0.016);
      });
      else {
        pen.disc(withAlpha(air.yellow, night ? 0.28 : 0.36), x, base - 0.27, 0.17);
        pen.curve(air.line, 0.026, [[x - 0.05, base + 0.02], [x - 0.05, base - 0.26], [x - 0.01, base - 0.36], [x + 0.03, base - 0.32]]);
        pen.form(air.yellow, (c) => {
          c.moveTo(x - 0.04, base - 0.33);
          c.quadraticCurveTo(x + 0.03, base - 0.38, x + 0.08, base - 0.31);
          c.lineTo(x + 0.09, base - 0.2);
          c.lineTo(x + 0.03, base - 0.225);
          c.lineTo(x - 0.05, base - 0.2);
          c.closePath();
        }, 0.018);
        if (kind < 0.5) pen.at(x + 0.24, base + 0.05, 0.62, (p) => {
          // Waiting with a suitcase
          for (const s of [-1, 1]) p.line(air.line, 0.03, [s * 0.05, -0.08], [s * 0.06, 0], [s * 0.1, 0]);
          p.at(0, -0.17, 1, (q) => beetle(q, air, kind < 0.25 ? air.green : air.blue, kind < 0.25 ? 'bars' : 'dots'));
          p.box(air.brown, 0.17, -0.17, 0.22, 0.17, 0.02, 0.024);
          p.arc(air.line, 0.024, 0.28, -0.18, 0.045, Math.PI, TAU);
        });
      }
    }
    ctx.restore();
  },
};
