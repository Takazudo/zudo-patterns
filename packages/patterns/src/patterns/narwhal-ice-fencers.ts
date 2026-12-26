import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'narwhalSize', label: 'Narwhal Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'duels', label: 'Duels', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'ice', label: 'Ice', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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

// ── Narwhals. The water line is y = 0, and they look to the right. ─────────

interface Skin {
  back: string;
  belly: string;
  spot: string;
  horn: string;
  line: string;
  /** Scarf of the fencer */
  scarf: string;
  trim: string;
}

type Eye = 'open' | 'shut' | 'wide' | 'smile';
interface Fencer {
  /** From the head down to the tail */
  spine: readonly Dot[];
  /** Direction of the horn, in radians; up is negative */
  horn: number;
  nod?: number;
  eye?: Eye;
  flipper?: Dot;
  /** Drawn along the horn, which starts at 0 and ends at `HORN` */
  onHorn?: (pen: Pen, skin: Skin) => void;
  onHead?: (pen: Pen, skin: Skin) => void;
  small?: boolean;
}

const HORN = 0.86;
const UPRIGHT: readonly Dot[] = [[0, -0.34], [-0.05, -0.1], [-0.1, 0.16], [-0.26, 0.4], [-0.5, 0.5]];
const LEANING: readonly Dot[] = [[-0.06, -0.38], [-0.16, -0.14], [-0.16, 0.14], [-0.24, 0.38], [-0.44, 0.52]];
const LUNGE: readonly Dot[] = [[0.12, -0.27], [-0.12, -0.2], [-0.36, -0.02], [-0.58, 0.22], [-0.68, 0.46]];
const BOWING: readonly Dot[] = [[0.06, -0.25], [-0.08, -0.12], [-0.16, 0.12], [-0.3, 0.36], [-0.54, 0.44]];

function horn(pen: Pen, { horn: color, line }: Skin, small = false) {
  const [w, l] = [0.034, small ? HORN * 0.3 : HORN];
  const shape = (c: Ctx) => {
    c.moveTo(-0.03, -w);
    c.lineTo(l, -0.006);
    c.lineTo(l, 0.006);
    c.lineTo(-0.03, w);
    c.closePath();
  };
  pen.form(color, shape, 0.026, line);
  pen.clip(shape, () => {
    const n = small ? 4 : 11;
    for (let i = 0; i < n; i++) pen.line(line, 0.012, [(i / n) * l, -w], [((i + 0.8) / n) * l, w]);
    pen.line(withAlpha(pen.look.pale, 0.7), 0.012, [0, -w * 0.45], [l, 0]);
  });
}

function narwhal(pen: Pen, skin: Skin, fencer: Fencer, seed: number) {
  const { look } = pen;
  const { back, belly, spot, line } = skin;
  const { spine, eye = 'open', nod = 0, flipper = [0.12, 0.05], onHorn, onHead, small } = fencer;
  const widths = [0.17, 0.2, 0.205, 0.13, 0.05];
  const [tail, before] = [spine[4], spine[3]];
  const way = Math.atan2(tail[1] - before[1], tail[0] - before[0]);
  // Flukes
  pen.at(tail[0], tail[1], 1, (p) => p.form(back, (c) => {
    c.moveTo(-0.03, 0);
    c.bezierCurveTo(0.04, -0.06, 0.02, -0.2, 0.17, -0.22);
    c.bezierCurveTo(0.19, -0.12, 0.17, -0.04, 0.13, 0);
    c.bezierCurveTo(0.17, 0.04, 0.19, 0.12, 0.17, 0.22);
    c.bezierCurveTo(0.02, 0.2, 0.04, 0.06, -0.03, 0);
  }, pen.rim, line), way);
  const body = tube(spine, widths, 7);
  pen.form(back, body, pen.rim, line);
  const spots = sampleLimb(spine, widths, 7);
  pen.clip(body, () => {
    // Pale belly on the side of the front, then spots like drops of ink on the back
    pen.form(belly, tube(spine.map(([x, y], i): Dot => [x + [0.1, 0.13, 0.13, 0.06, 0.02][i], y + [0.12, 0.05, 0.06, 0.09, 0.05][i]]), [0.12, 0.13, 0.12, 0.07, 0.02], 5), 0);
    spots.forEach(([x, y, w], i) => {
      for (let k = 0; k < 5; k++) {
        const a = wrap(Math.sin((i * 5 + k) * 12.9898 + seed) * 43758.5453, 1);
        const b = wrap(Math.sin((i * 5 + k) * 78.233 + seed) * 12543.123, 1);
        const side = -0.95 + k * 0.36 + a * 0.2;
        pen.disc(spot, x + side * w + b * 0.04, y + (a - 0.5) * 0.09, 0.013 + b * 0.017 * (side < 0.2 ? 1.15 : 0.6), 0.011 + b * 0.012, a * 3);
      }
    });
    pen.stroke(withAlpha(look.pale, 0.35), 0.03, (c) => {
      spots.slice(4, 22).forEach(([x, y, w]) => c.lineTo(x - w * 0.72, y - 0.02));
    });
  });
  // The far flipper would hide, so there is one, and it can point
  const root: Dot = [spine[1][0] + 0.02, spine[1][1] + 0.1];
  const tip: Dot = [root[0] + flipper[0], root[1] + flipper[1]];
  pen.limb(back, [root, between(root, tip, 0.55), tip], [0.05, 0.06, 0.028], 0.022);
  // Scarf round the neck
  const [neckX, neckY] = between(spine[0], spine[1], 0.72);
  const slope = Math.atan2(spine[1][1] - spine[0][1], spine[1][0] - spine[0][0]) - Math.PI / 2;
  pen.at(neckX, neckY, 1, (p) => {
    p.form(skin.scarf, (c) => {
      c.moveTo(-0.13, 0.05);
      c.lineTo(-0.36, 0.0);
      c.lineTo(-0.33, 0.06);
      c.lineTo(-0.38, 0.12);
      c.lineTo(-0.12, 0.13);
      c.closePath();
    }, 0.02);
    const wrapUp = (c: Ctx) => {
      c.moveTo(-0.205, -0.02);
      c.quadraticCurveTo(0, 0.1, 0.205, -0.02);
      c.lineTo(0.21, 0.08);
      c.quadraticCurveTo(0, 0.2, -0.21, 0.08);
      c.closePath();
    };
    p.form(skin.scarf, wrapUp, 0.02);
    p.clip(wrapUp, () => {
      for (let i = -3; i < 4; i++) p.line(skin.trim, 0.022, [i * 0.075, -0.05], [i * 0.075 - 0.03, 0.2]);
    });
    for (const k of [0.02, 0.06]) p.line(skin.trim, 0.013, [-0.3, k], [-0.31, k + 0.035]);
  }, slope);
  // Head with a round brow
  pen.at(spine[0][0], spine[0][1], 1, (p) => {
    const skull = (c: Ctx) => traceSmooth(c, [[-0.17, 0.02], [-0.13, -0.15], [0.03, -0.225], [0.17, -0.17], [0.215, -0.03], [0.2, 0.1], [0.08, 0.18], [-0.08, 0.17]]);
    p.form(back, skull, pen.rim, line);
    p.clip(skull, () => {
      p.blob(belly, [[0.3, 0.04], [0.14, 0.03], [0.02, 0.09], [-0.2, 0.12], [-0.1, 0.3], [0.3, 0.3]], 0);
      p.disc(back, 0, 0, 0.12, 0.13);
      for (const [x, y, r] of [[-0.1, -0.1, 0.016], [-0.03, -0.17, 0.018], [0.05, -0.19, 0.012], [-0.13, -0.02, 0.014], [0.1, -0.16, 0.013], [-0.05, -0.1, 0.012]]) p.disc(spot, x, y, r, r * 0.8);
    });
    p.at(0.19, -0.02, 1, (h) => {
      horn(h, skin, small);
      onHorn?.(h, skin);
    }, fencer.horn - nod);
    p.disc(withAlpha(look.single ? line : near(look, 5, 0.6), 0.45), 0.05, 0.07, 0.036, 0.024);
    if (eye === 'open' || eye === 'wide') {
      p.disc(look.ink, 0.075, -0.02, eye === 'wide' ? 0.034 : 0.026, eye === 'wide' ? 0.036 : 0.03);
      p.disc(look.pale, 0.068, -0.032, 0.01);
    } else p.arc(look.ink, 0.017, 0.075, eye === 'smile' ? 0 : -0.02, 0.03, eye === 'smile' ? Math.PI + 0.2 : 0.2, eye === 'smile' ? TAU - 0.2 : Math.PI - 0.2);
    p.stroke(look.ink, 0.013, (c) => {
      c.moveTo(0.2, 0.06);
      c.quadraticCurveTo(0.16, 0.09, 0.11, 0.075);
    });
    onHead?.(p, skin);
  }, nod);
}

// ── Things of the fencers ─────────

const ring = (pen: Pen, x: number, color: string, tilt: number, drop: number) => pen.at(x, drop, 1, (p) => {
  const { look } = p;
  for (const [tone, w] of [[look.ink, 0.075], [color, 0.052]] as const) p.stroke(tone, w, (c) => c.ellipse(0, 0, 0.055, 0.125, tilt, 0, TAU));
  for (let i = 0; i < 4; i++) p.stroke(look.pale, 0.052, (c) => c.ellipse(0, 0, 0.055, 0.125, tilt, i * 1.57 + 0.5, i * 1.57 + 0.95));
}, 0);

/** Three rings hang on the horn, with their front half before it */
const rings = (colors: readonly string[]) => (pen: Pen, skin: Skin) => {
  colors.slice(0, 3).forEach((color, i) => ring(pen, 0.2 + i * 0.17, color, 0.16 - i * 0.1, 0.05));
  pen.clip((c) => c.rect(0.1, -0.09, 0.62, 0.11), () => horn(pen, skin));
};
const cork: Fencer['onHorn'] = (pen) => {
  const brown = lerpColor(near(pen.look, 30, 0.55), pen.look.pale, 0.15);
  pen.box(brown, HORN - 0.09, -0.055, 0.13, 0.11, 0.02, 0.022);
  for (const [x, y] of [[-0.05, -0.02], [0, 0.02], [-0.01, -0.03], [-0.06, 0.025]]) pen.disc(deep(pen.look, brown, 0.45), HORN + x, y, 0.009);
};
const topHat: Fencer['onHead'] = (pen, { scarf }) => pen.at(-0.02, -0.19, 1, (p) => {
  const cloth = lerpColor(p.look.ink, scarf, 0.18);
  const edge = p.look.night ? lerpColor(p.look.ink, p.look.pale, 0.5) : p.look.ink;
  p.form(cloth, (c) => c.roundRect(-0.085, -0.2, 0.17, 0.2, 0.012), 0.02, edge);
  p.form(cloth, (c) => c.roundRect(-0.15, -0.03, 0.3, 0.035, 0.015), 0.02, edge);
  p.flat(scarf, -0.08, -0.075, 0.16, 0.04);
}, -0.1);
const knitCap: Fencer['onHead'] = (pen, { scarf, trim }) => pen.at(-0.01, -0.13, 1, (p) => {
  p.form(scarf, (c) => {
    c.moveTo(-0.15, 0);
    c.bezierCurveTo(-0.17, -0.22, 0.17, -0.22, 0.15, 0);
    c.closePath();
  }, 0.02);
  for (const x of [-0.08, 0, 0.08]) p.line(trim, 0.02, [x, -0.13], [x * 1.15, -0.02]);
  p.box(trim, -0.165, -0.03, 0.33, 0.055, 0.02, 0.018);
  p.ball(trim, 0, -0.18, 0.045, undefined, 0, 0.018);
}, -0.12);
const monocle: Fencer['onHead'] = (pen) => {
  const gold = near(pen.look, 45, 0.72);
  pen.arc(gold, 0.018, 0.075, -0.018, 0.05, 0, TAU);
  pen.curve(gold, 0.01, [[0.07, 0.035], [0.04, 0.11], [-0.03, 0.15]]);
};
const gull = (pen: Pen, x: number, y: number, size: number, sits = false, turn = 0) => pen.at(x, y, size, (p) => {
  const { look } = p;
  const grey = lerpColor(look.pale, look.ink, 0.35);
  const edge = lerpColor(look.ink, look.pale, 0.12);
  if (sits) {
    p.poly(look.ink, [[-0.28, -0.24], [-0.5, -0.2], [-0.28, -0.14]], 0);
    p.form(look.pale, (c) => traceSmooth(c, [[-0.34, -0.2], [-0.1, -0.36], [0.06, -0.44], [0.14, -0.58], [0.26, -0.56], [0.29, -0.42], [0.2, -0.16], [0, -0.06], [-0.2, -0.09]]), 0.035, edge);
    p.blob(grey, [[-0.4, -0.22], [-0.12, -0.34], [0.06, -0.28], [-0.04, -0.14]], 0);
    for (const dx of [-0.02, 0.07]) p.line(near(look, 40, 0.65), 0.035, [dx, -0.07], [dx, 0.02]);
    p.poly(near(look, 40, 0.65), [[0.28, -0.52], [0.42, -0.46], [0.28, -0.43]], 0.02);
    p.disc(look.ink, 0.22, -0.49, 0.024);
  } else {
    for (const m of [-1, 1]) p.form(grey, (c) => {
      c.moveTo(0, 0);
      c.bezierCurveTo(m * 0.18, -0.3, m * 0.42, -0.26, m * 0.66, -0.06);
      c.bezierCurveTo(m * 0.4, -0.14, m * 0.2, -0.06, m * 0.05, 0.1);
      c.closePath();
    }, 0.035, edge);
    p.form(look.pale, (c) => c.ellipse(0, 0.03, 0.09, 0.13, 0, 0, TAU), 0.03, edge);
    p.facet(near(look, 40, 0.65), [-0.03, -0.09], [0.03, -0.09], [0, -0.18]);
  }
}, turn);

// ── The duels. Both fencers stand about x = 0. ─────────

interface Duel {
  a: Fencer;
  b: Fencer;
  /** Distance from the middle */
  gap?: number;
  before?: (pen: Pen, a: Skin, b: Skin) => void;
  behind?: (pen: Pen, a: Skin, b: Skin) => void;
  sizes?: readonly [number, number];
}

const clink = (x: number, y: number) => (pen: Pen) => {
  const gold = pen.look.night ? near(pen.look, 48, 0.85) : near(pen.look, 40, 0.6);
  for (let i = 0; i < 8; i++) pen.line(gold, 0.022, polar(0.075, (i / 8) * TAU + 0.2, x, y), polar(i % 2 ? 0.12 : 0.155, (i / 8) * TAU + 0.2, x, y));
};

const DUELS: readonly Duel[] = [
  { a: { spine: UPRIGHT, horn: -0.72, eye: 'open' }, b: { spine: UPRIGHT, horn: -0.72, eye: 'smile', onHead: monocle }, gap: 0.56, before: clink(0, -0.72) },
  { // After you. No, after you.
    a: { spine: BOWING, horn: -1.05, nod: 0.36, eye: 'shut', flipper: [0.16, -0.12] },
    b: { spine: BOWING, horn: -1.05, nod: 0.36, eye: 'shut', flipper: [0.16, -0.12], onHead: topHat },
    gap: 0.44,
  },
  { a: { spine: LUNGE, horn: -0.3, eye: 'wide' }, b: { spine: LEANING, horn: -1.02, nod: -0.16, eye: 'wide' }, gap: 0.6, before: clink(0.17, -0.5) },
  { // Three rings, and the thrower is delighted
    a: { spine: UPRIGHT, horn: -0.86, eye: 'smile', onHorn: (pen, skin) => rings([skin.trim, near(pen.look, 5, 0.52), near(pen.look, 48, 0.76)])(pen, skin) },
    b: { spine: LEANING, horn: -1.2, eye: 'smile', flipper: [0.17, -0.12] },
    gap: 0.58,
    before: (pen) => pen.at(0.18, -0.42, 1, (p) => ring(p, 0, near(p.look, 200, 0.55), 0.7, 0)),
  },
  { a: { spine: UPRIGHT, horn: -0.5, eye: 'open', onHorn: cork }, b: { spine: UPRIGHT, horn: -0.95, nod: -0.05, eye: 'open' }, gap: 0.55 },
  { // Knits, and the other one waits. He has the cap already.
    a: {
      spine: UPRIGHT,
      horn: -0.42,
      eye: 'shut',
      flipper: [0.2, -0.12],
      onHorn: (pen, skin) => {
        const wool = skin.trim === pen.look.pale ? skin.scarf : skin.trim;
        for (let i = 0; i < 9; i++) pen.stroke(wool, 0.036, (c) => c.ellipse(0.3 + i * 0.04, 0, 0.018, 0.05, 0.2, 0, TAU));
      },
    },
    b: { spine: LEANING, horn: -1.16, eye: 'open', onHead: knitCap },
    gap: 0.6,
    before: (pen, a) => {
      const wool = a.trim === pen.look.pale ? a.scarf : a.trim;
      const other = distinct(wool, [pen.look.pale, pen.look.ink], 80);
      const cloth = (c: Ctx) => {
        c.moveTo(-0.17, -0.52);
        c.lineTo(0.12, -0.63);
        c.bezierCurveTo(0.1, -0.4, 0.22, -0.2, 0.14, 0.02);
        c.lineTo(-0.16, 0.05);
        c.bezierCurveTo(-0.08, -0.2, -0.2, -0.36, -0.17, -0.52);
        c.closePath();
      };
      pen.form(wool, cloth, 0.022);
      pen.clip(cloth, () => {
        for (let j = 0; j < 8; j++) {
          if (j % 3 === 1) pen.line(other, 0.05, [-0.3, -0.5 + j * 0.075], [0.3, -0.62 + j * 0.085]);
          for (let i = 0; i < 7; i++) pen.line(withAlpha(pen.look.ink, 0.35), 0.01, [-0.2 + i * 0.06, -0.52 + j * 0.075 - i * 0.015], [-0.17 + i * 0.06, -0.49 + j * 0.075 - i * 0.015], [-0.14 + i * 0.06, -0.53 + j * 0.075 - i * 0.015]);
        }
      });
      pen.line(pen.look.ink, 0.034, [-0.3, -0.24], [0.12, -0.6]);
      pen.line(near(pen.look, 45, 0.76), 0.02, [-0.3, -0.24], [0.12, -0.6]);
    },
  },
  { // A break with tea
    a: { spine: LEANING, horn: -1.12, eye: 'smile', flipper: [0.17, -0.1] },
    b: { spine: LEANING, horn: -1.12, eye: 'shut', flipper: [0.17, -0.1], onHead: monocle },
    gap: 0.66,
    before: (pen, a, b) => {
      const { look } = pen;
      pen.form(look.pale, (c) => c.ellipse(0, 0.0, 0.3, 0.075, 0, 0, TAU), 0.022, lerpColor(look.ink, look.pale, 0.2));
      const pot = near(look, 5, 0.5);
      pen.arc(pot, 0.03, 0.1, -0.13, 0.055, -1.5, 1.5);
      pen.limb(pot, [[-0.08, -0.1], [-0.15, -0.13], [-0.17, -0.2]], [0.026, 0.02, 0.014], 0.018);
      pen.blob(pot, [[-0.1, -0.12], [-0.05, -0.21], [0.05, -0.21], [0.1, -0.12], [0.07, -0.02], [-0.07, -0.02]], 0.02);
      pen.disc(look.pale, 0, -0.12, 0.032);
      pen.ball(pot, 0, -0.23, 0.022, undefined, 0, 0.016);
      for (const [x, color] of [[-0.27, a.scarf], [0.27, b.scarf]] as const) {
        pen.form(color, (c) => {
          c.moveTo(x - 0.05, -0.12);
          c.lineTo(x + 0.05, -0.12);
          c.quadraticCurveTo(x + 0.04, -0.03, x, -0.03);
          c.quadraticCurveTo(x - 0.04, -0.03, x - 0.05, -0.12);
        }, 0.018);
        for (const k of [0, 1]) pen.curve(withAlpha(look.pale, 0.9), 0.013, [[x - 0.015 + k * 0.03, -0.15], [x - 0.03 + k * 0.03, -0.2], [x - 0.01 + k * 0.03, -0.25]]);
      }
    },
  },
  { // Nobody dares to move
    a: { spine: UPRIGHT, horn: -0.6, eye: 'wide' }, b: { spine: UPRIGHT, horn: -0.6, eye: 'wide' }, gap: 0.55, before: (pen) => gull(pen, -0.01, -0.67, 0.62, true) },
  { // First lesson
    a: { spine: UPRIGHT, horn: -0.34, eye: 'smile' }, b: { spine: UPRIGHT, horn: -0.5, eye: 'wide', small: true, onHead: knitCap }, sizes: [1.06, 0.66], gap: 0.52,
    before: (pen) => {
      const wood = near(pen.look, 28, 0.4);
      pen.limb(wood, [[0.36, -0.3], [0.2, -0.46], [0.06, -0.66]], [0.016, 0.014, 0.008], 0.018);
      pen.limb(wood, [[0.18, -0.49], [0.2, -0.58]], [0.01, 0.006], 0.016);
    },
  },
  { // It gets late
    a: { spine: UPRIGHT, horn: -0.68, eye: 'open', onHorn: (pen) => {
      // Hangs straight down whatever the horn does
      pen.at(HORN * 0.94, 0.01, 1, (p) => {
        const glow = near(p.look, 48, 0.85);
        p.disc(withAlpha(glow, 0.28), 0, 0.16, 0.2);
        p.line(p.look.ink, 0.014, [0, 0], [0, 0.07]);
        p.box(glow, -0.05, 0.09, 0.1, 0.13, 0.02, 0.022);
        p.box(near(p.look, 5, 0.45), -0.06, 0.07, 0.12, 0.03, 0.008, 0.016);
        p.box(near(p.look, 5, 0.45), -0.06, 0.21, 0.12, 0.025, 0.008, 0.016);
      }, 0.68);
    } },
    b: { spine: LUNGE, horn: -0.5, eye: 'shut' }, gap: 0.6 },
];

const ALONE: Fencer = { spine: UPRIGHT, horn: -0.98, eye: 'smile', flipper: [0.17, -0.12] };

// ── On the floes ─────────

/** Snow on top, a blue side and what goes on below the water */
function floe(pen: Pen, w: number, h: number, seed: number, snow: string, side: string, line: string) {
  const jag = (i: number) => wrap(Math.sin(i * 12.9 + seed * 7.7) * 4375.5, 1);
  const n = 9;
  const top = Array.from({ length: n }, (_, i): Dot => polar(1, Math.PI + (i / (n - 1)) * Math.PI)).map(([x, y], i): Dot => [x * w * (0.94 + jag(i) * 0.12), y * h * (0.75 + jag(i + 20) * 0.45)]);
  const front = Array.from({ length: 6 }, (_, i): Dot => [w * mix(0.96, -0.96, i / 5) * (0.96 + jag(i + 40) * 0.08), h * (i === 0 || i === 5 ? 0.2 : 0.55 + jag(i + 50) * 0.35)]);
  const thick = 0.13;
  pen.poly(side, [...front, ...front.map(([x, y]): Dot => [x * 0.95, y + thick]).reverse()], pen.rim * 0.8);
  pen.form(snow, (c) => {
    for (const p of [...top, ...front]) c.lineTo(...p);
    c.closePath();
  }, pen.rim * 0.8, line);
  front.slice(1, 5).forEach(([x, y]) => pen.line(lerpColor(side, line, 0.35), 0.012, [x, y + 0.02], [x * 0.96, y + thick]));
  pen.line(lerpColor(snow, side, 0.6), 0.016, [-w * 0.5, -h * 0.1], [-w * 0.2, -h * 0.02], [-w * 0.05, -h * 0.12]);
  pen.line(lerpColor(snow, side, 0.6), 0.016, [w * 0.3, h * 0.2], [w * 0.52, h * 0.12]);
}

interface Crew {
  look: Look;
  brown: string;
  grey: string;
}

const flag = (pen: Pen, x: number, y: number, turn: number, color: string, dots: string) => pen.at(x, y, 1, (p) => {
  p.line(p.look.ink, 0.022, [0, 0.08], [0, -0.3]);
  const cloth = (c: Ctx) => {
    c.moveTo(0, -0.3);
    c.quadraticCurveTo(0.12, -0.35, 0.22, -0.29);
    c.lineTo(0.22, -0.13);
    c.quadraticCurveTo(0.12, -0.18, 0, -0.13);
    c.closePath();
  };
  p.form(color, cloth, 0.02);
  p.clip(cloth, () => {
    for (let i = 0; i < 6; i++) p.disc(dots, 0.04 + (i % 3) * 0.07, -0.26 + Math.floor(i / 3) * 0.09, 0.02);
  });
}, turn);

const ONLOOKERS: readonly ((pen: Pen, crew: Crew) => void)[] = [
  (pen, { look, brown }) => { // The walrus is the referee
    const dark = deep(look, brown, 0.22);
    pen.limb(dark, [[0.14, -0.05], [0.32, -0.02], [0.44, -0.08]], [0.09, 0.05, 0.03]);
    pen.blob(brown, [[0, -0.66], [0.16, -0.54], [0.25, -0.26], [0.26, -0.04], [0.1, 0.03], [-0.14, 0.03], [-0.27, -0.04], [-0.24, -0.28], [-0.16, -0.54]]);
    pen.blob(light(look, brown, 0.28), [[0, -0.36], [0.13, -0.24], [0.12, -0.04], [0, 0], [-0.12, -0.04], [-0.13, -0.24]], 0);
    pen.limb(brown, [[-0.16, -0.38], [-0.3, -0.42], [-0.36, -0.55]], [0.06, 0.045, 0.036]);
    pen.limb(brown, [[0.16, -0.38], [0.3, -0.42], [0.36, -0.55]], [0.06, 0.045, 0.036]);
    flag(pen, -0.37, -0.6, -0.35, near(look, 5, 0.5), look.pale);
    flag(pen, 0.37, -0.6, 0.2, near(look, 48, 0.76), look.ink);
    // Bow tie and whistle
    for (const m of [-1, 1]) pen.poly(near(look, 5, 0.5), [[0, -0.35], [m * 0.1, -0.41], [m * 0.1, -0.29]], 0.018);
    pen.ball(brown, 0, -0.62, 0.17, 0.155);
    for (const m of [-1, 1]) {
      pen.form(look.pale, (c) => {
        c.moveTo(m * 0.03, -0.53);
        c.quadraticCurveTo(m * 0.05, -0.4, m * 0.045, -0.33);
        c.quadraticCurveTo(m * 0.09, -0.42, m * 0.085, -0.53);
      }, 0.016, look.ink);
    }
    for (const m of [-1, 1]) {
      pen.ball(light(look, brown, 0.42), m * 0.062, -0.56, 0.074, 0.058, 0, 0.018);
      for (const [x, y] of [[0.04, -0.57], [0.08, -0.58], [0.06, -0.54]]) pen.disc(dark, m * x, y, 0.008);
      pen.disc(look.ink, m * 0.07, -0.665, 0.019, 0.022);
      pen.line(look.ink, 0.016, [m * 0.045, -0.727], [m * 0.1, -0.716]);
    }
    pen.disc(look.ink, 0, -0.605, 0.028, 0.018);
    pen.at(0, -0.76, 1, (p) => {
      p.form(look.ink, (c) => c.ellipse(0, 0.01, 0.12, 0.05, 0, Math.PI, TAU), 0.014, look.night ? lerpColor(look.ink, look.pale, 0.5) : undefined);
      p.box(look.ink, -0.15, 0, 0.3, 0.022, 0.01, 0.01);
    });
  },
  (pen, { look, grey }) => { // The seal hangs up a fish for each point
    const post = near(look, 28, 0.45);
    for (const x of [0.02, 0.62]) pen.line(look.ink, 0.045, [x, 0.02], [x, -0.62]);
    for (const x of [0.02, 0.62]) pen.line(post, 0.027, [x, 0.02], [x, -0.62]);
    [-0.58, -0.3].forEach((y, j) => {
      pen.line(look.ink, 0.013, [0.02, y], [0.62, y]);
      const tone = j ? near(look, 48, 0.72) : near(look, 5, 0.52);
      for (let i = 0; i < (j ? 3 : 4); i++) pen.at(0.1 + i * 0.135, y + 0.02, 1, (p) => {
        p.form(tone, (c) => {
          c.moveTo(0, 0.02);
          c.lineTo(-0.045, -0.02);
          c.lineTo(0.045, -0.02);
          c.lineTo(0, 0.02);
          c.bezierCurveTo(0.07, 0.08, 0.05, 0.17, 0, 0.21);
          c.bezierCurveTo(-0.05, 0.17, -0.07, 0.08, 0, 0.02);
        }, 0.017);
        p.disc(look.ink, 0.012, 0.165, 0.009);
      });
    });
    pen.limb(grey, [[-0.36, 0], [-0.48, -0.03], [-0.56, -0.12]], [0.05, 0.035, 0.03]);
    pen.blob(grey, [[-0.12, -0.52], [-0.02, -0.34], [0, -0.1], [-0.08, 0.02], [-0.34, 0.03], [-0.42, -0.04], [-0.3, -0.18], [-0.24, -0.38]]);
    pen.blob(light(look, grey, 0.5), [[-0.08, -0.36], [-0.02, -0.2], [-0.04, -0.03], [-0.14, 0.0], [-0.14, -0.2]], 0);
    for (const [x, y] of [[-0.26, -0.12], [-0.3, -0.05], [-0.2, -0.22], [-0.19, -0.1], [-0.23, -0.02]]) pen.disc(deep(look, grey, 0.3), x, y, 0.018, 0.014);
    pen.limb(grey, [[-0.08, -0.3], [0.02, -0.36], [0.06, -0.48]], [0.05, 0.036, 0.026]);
    pen.ball(grey, -0.12, -0.56, 0.12, 0.115);
    pen.ball(light(look, grey, 0.45), -0.05, -0.53, 0.055, 0.042, 0, 0.014);
    pen.disc(look.ink, -0.01, -0.55, 0.02, 0.015);
    pen.disc(look.ink, -0.1, -0.59, 0.02, 0.023);
    pen.disc(look.pale, -0.105, -0.6, 0.007);
    pen.arc(look.ink, 0.011, -0.05, -0.53, 0.035, 0.6, 2);
  },
  (pen, { look }) => { // Two young bears with ice cream
    for (const [x, m, s] of [[-0.17, false, 1], [0.2, true, 0.86]] as const) pen.at(x, 0.02, s, (p) => {
      const fur = lerpColor(look.pale, near(look, 45, 0.8), look.single ? 0 : 0.22);
      p.blob(fur, [[0, -0.36], [0.13, -0.24], [0.16, -0.06], [0.06, 0.02], [-0.1, 0.02], [-0.16, -0.08], [-0.12, -0.26]], 0.024);
      for (const k of [-0.09, 0.09]) p.ball(fur, k, 0, 0.06, 0.045, 0, 0.02);
      for (const k of [-1, 1]) p.ball(fur, k * 0.1, -0.5, 0.042, undefined, 0, 0.02);
      p.ball(fur, 0, -0.41, 0.13, 0.12, 0, 0.024);
      p.ball(light(look, fur, 0.6), 0.03, -0.37, 0.06, 0.045, 0, 0);
      p.disc(look.ink, 0.045, -0.39, 0.02, 0.015);
      for (const k of [-0.03, 0.08]) p.disc(look.ink, k, -0.43, 0.013, 0.016);
      p.poly(near(look, 32, 0.62), [[0.12, -0.2], [0.22, -0.2], [0.17, -0.06]], 0.016);
      p.ball(near(look, s === 1 ? 340 : 150, 0.62), 0.17, -0.23, 0.055, undefined, 0, 0.016);
      p.limb(fur, [[0.02, -0.24], [0.1, -0.15], [0.17, -0.13]], [0.04, 0.034, 0.032], 0.022);
    }, 0, m);
  },
  (pen, { look }) => { // Puffins in a row, one looks the other way
    for (let i = 0; i < 4; i++) pen.at(-0.33 + i * 0.22, 0.02, i === 2 ? 0.9 : 1, (p) => {
      const edge = look.night ? lerpColor(look.ink, look.pale, 0.55) : look.ink;
      p.form(look.ink, (c) => traceSmooth(c, [[0, -0.42], [0.09, -0.34], [0.1, -0.14], [0.05, -0.02], [-0.05, -0.02], [-0.1, -0.14], [-0.09, -0.34]]), 0.02, edge);
      p.disc(look.pale, 0.03, -0.15, 0.062, 0.12);
      p.disc(look.pale, 0.03, -0.345, 0.056, 0.05);
      p.poly(near(look, 14, 0.56), [[0.075, -0.39], [0.17, -0.33], [0.075, -0.29]], 0.016);
      p.line(near(look, 48, 0.78), 0.014, [0.1, -0.37], [0.1, -0.31]);
      p.disc(look.ink, 0.035, -0.355, 0.013);
      for (const k of [-0.03, 0.03]) p.line(near(look, 14, 0.56), 0.022, [k, -0.02], [k + 0.02, 0.01]);
    }, 0, i === 2);
  },
  (pen, { look }) => { // A fox with a banner and a scarf
    const fur = lerpColor(look.pale, near(look, 215, 0.7), look.single ? 0.1 : 0.2);
    pen.limb(fur, [[-0.16, -0.06], [-0.34, -0.04], [-0.42, -0.18]], [0.05, 0.085, 0.03]);
    pen.blob(fur, [[0, -0.38], [0.1, -0.26], [0.11, -0.04], [0.02, 0.02], [-0.16, 0.02], [-0.2, -0.1], [-0.1, -0.28]]);
    pen.poly(fur, [[-0.09, -0.52], [-0.1, -0.68], [0, -0.57]], 0.022);
    pen.poly(fur, [[0.04, -0.57], [0.12, -0.67], [0.12, -0.5]], 0.022);
    pen.blob(fur, [[-0.12, -0.46], [0, -0.58], [0.13, -0.48], [0.22, -0.38], [0.08, -0.34], [-0.06, -0.34]], 0.024);
    pen.disc(look.ink, 0.215, -0.385, 0.018);
    pen.disc(look.ink, 0.07, -0.46, 0.016, 0.02);
    pen.limb(near(look, 330, 0.5), [[-0.07, -0.32], [0.03, -0.28], [0.12, -0.32]], [0.04, 0.045, 0.036], 0.018);
    pen.limb(fur, [[0.06, -0.2], [0.16, -0.18], [0.24, -0.24]], [0.036, 0.03, 0.026], 0.022);
    flag(pen, 0.25, -0.26, 0.12, near(look, 200, 0.55), look.pale);
  },
];

// scheme-mode: semantic — bg tints sky and snow, foregrounds for scarves, sun and water
export const narwhalIceFencers: PatternGenerator = {
  name: 'narwhal-ice-fencers',
  displayName: 'Narwhal Fencing Club',
  description:
    'Narwhals fence very politely between white ice floes, half above and half below the water: horns cross in pairs, one has caught three rings, one has a cork on the point, one knits, a walrus is the referee and a seal keeps the score with fish.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const narwhalSize = getParam(options, paramDefs, 'narwhalSize');
    const duels = getParam(options, paramDefs, 'duels');
    const ice = getParam(options, paramDefs, 'ice');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.305, 56);
    const [slideX, slideY, firstDuel, firstGuest, step, sunAt, firstHue] = rolls(forkRand(rand), 7);
    const duelAt = forkPlaces(rand);
    const iceAt = forkPlaces(rand);
    const seaAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const reach = halfX + 0.1;

    const blue = single ? look.brights[0] : near(look, 205, 0.42);
    const deepSea = night ? toned(look, lerpColor(blue, ink, 0.3), 0.2) : lerpColor(toned(look, blue, 0.26), ink, 0.12);
    const surface = night ? toned(look, blue, 0.36) : toned(look, blue, 0.4);
    const snow = lerpColor(pale, bg, night ? 0 : 0.2);
    const iceSide = lerpColor(single ? lerpColor(pale, ink, 0.32) : near(look, 200, 0.7), pale, 0.35);
    const line = lerpColor(ink, blue, 0.12);
    const warm = single ? look.brights[0] : near(look, 18, 0.6);
    const sun = single ? pale : near(look, 40, 0.78);
    const bright = single ? [toned(look, look.brights[0], 0.45), pale, toned(look, look.brights[0], 0.7)] : look.brights.map((color) => toned(look, color, Math.max(0.42, Math.min(0.74, night ? 0.6 : 0.5))));
    const crew: Crew = { look, brown: single ? look.brights[1] : lerpColor(near(look, 16, 0.42), near(look, 32, 0.5), 0.45), grey: lerpColor(single ? look.brights[0] : near(look, 215, 0.52), pale, 0.3) };
    const horns = lerpColor(pale, single ? pale : near(look, 45, 0.82), 0.4);

    const [across, down] = [2.62, 2.06];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.2 - 0.5];
    const stride = pick([1, 3, 7, 9], step);
    const shelves: (() => void)[] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const sea = offY + row * down;
      const [top, bottom] = [sea - 1.2, sea + down - 1.2];
      if (top > halfY + 0.4 || bottom < -halfY - 0.4) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const mood = wrap(row, 2);
      // Sky with a low sun: flat rings of light
      const high = night ? toned(look, lerpColor(bg, mood ? blue : near(look, 280, 0.4), 0.45), 0.2) : lerpColor(bg, mood ? warm : near(look, 200, 0.6), single ? 0.18 : 0.3);
      const low = night ? toned(look, lerpColor(bg, warm, 0.6), 0.36) : lerpColor(bg, mood ? sun : warm, single ? 0.06 : 0.42);
      pen.flat(high, -reach, top - 0.02, reach * 2, 1.4);
      const sunX = (wrap(sunAt + row * 0.43, 1) - 0.5) * 3.6;
      pen.clip((c) => c.rect(-reach, top, reach * 2, sea - top), () => {
        [1.9, 1.35, 0.86].forEach((r, i) => pen.disc(lerpColor(high, low, 0.34 + i * 0.3), sunX, sea - 0.2, r * 1.5, r));
        pen.disc(sun, sunX, sea - 0.3, 0.34);
        // Far ice
        for (let i = Math.floor(-reach / 0.8) - 1; i * 0.8 < reach + 0.8; i++) {
          const [there, size, jx, lean] = rolls(iceAt(row, i, 7), 4);
          if (there > 0.3 + ice * 0.7) continue;
          const [x, h, w] = [(i + jx) * 0.8, 0.16 + size * 0.26, 0.26 + size * 0.24];
          const far = lerpColor(snow, low, 0.42);
          const peak: Dot = [x + (lean - 0.5) * w, sea - 0.13 - h];
          pen.facet(far, [x - w, sea - 0.1], [x - w * 0.5, sea - 0.1 - h * 0.55], peak, [x + w * 0.55, sea - 0.1 - h * 0.62], [x + w, sea - 0.1]);
          pen.facet(lerpColor(far, blue, 0.26), peak, [x + w * 0.55, sea - 0.1 - h * 0.62], [x + w, sea - 0.1], [x + w * 0.1, sea - 0.1]);
        }
      });
      // The surface up to the horizon
      pen.flat(surface, -reach, sea - 0.13, reach * 2, 0.3);
      for (let i = 0; i < 9; i++) pen.flat(lerpColor(sun, surface, 0.15), sunX - (0.34 - i * 0.012) * (i % 2 ? 0.75 : 1), sea - 0.125 + i * 0.017, (0.68 - i * 0.024) * (i % 2 ? 0.75 : 1), 0.008);
      const deepTop = (c: Ctx) => {
        c.moveTo(-reach, bottom + 0.5);
        const stepX = 0.3;
        const from = Math.floor(-reach / stepX) - 1;
        c.lineTo(from * stepX, sea);
        for (let i = from; i * stepX < reach; i++) c.quadraticCurveTo((i + 0.5) * stepX, sea + (i % 2 ? 0.035 : -0.03), (i + 1) * stepX, sea);
        c.lineTo(reach + 1, bottom + 0.5);
        c.closePath();
      };
      pen.form(deepSea, deepTop, 0);
      pen.clip(deepTop, () => {
        for (let k = 0; k < 3; k++) pen.stroke(lerpColor(deepSea, surface, 0.32 - k * 0.09), 0.16 - k * 0.03, (c) => {
          for (let x = Math.floor(-reach / 0.2) * 0.2; x <= reach + 0.2; x += 0.2) c.lineTo(x, sea + 0.17 + k * 0.23 + Math.sin(x * 1.7 + k * 2 + row) * 0.045);
        });
      });

      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const place = (col: number) => shift + col * across;
      // Onlookers on floes between the pairs, a little further away
      for (let col = from; col <= to; col++) {
        const [size, seed, turn] = rolls(iceAt(row, col, 1), 3);
        const x = place(col) + across / 2;
        const guest = ONLOOKERS[wrap(col + row * 3 + Math.floor(firstGuest * ONLOOKERS.length), ONLOOKERS.length)];
        pen.at(x, sea - 0.02, 1, (p) => {
          floe(p, 0.42 + ice * 0.24 + size * 0.05, 0.13, seed * 9, snow, iceSide, line);
          p.at(0, 0.02, 0.88, (q) => guest(q, crew), 0, turn < 0.5);
        });
      }
      // The fencers
      for (let col = from; col <= to; col++) {
        const [there, seedA, seedB, swap] = rolls(duelAt(row, col), 4);
        const x = place(col);
        const serial = col + row * 3;
        const duel = DUELS[wrap(serial * stride + Math.floor(firstDuel * DUELS.length), DUELS.length)];
        const skinOf = (k: number): Skin => {
          const tint = single ? look.brights[0] : near(look, pick([210, 185, 265, 215], wrap(serial * 0.37 + k * 0.29, 1)), 0.56);
          const back = lerpColor(tint, pale, night ? 0.18 : 0.26);
          const scarf = bright[wrap(serial * 2 + k + Math.floor(firstHue * 7), bright.length)];
          const own = distinct(back, [scarf, ...bright, ink], 90);
          return { back, belly: lerpColor(back, pale, 0.68), spot: lerpColor(back, ink, 0.55), horn: horns, line, scarf: own, trim: distinct(own, [pale, sun, ink], 100) };
        };
        const [a, b] = [skinOf(0), skinOf(1)];
        const { gap = 0.55, sizes = [1, 1] } = duel;
        pen.at(x, sea, narwhalSize, (p) => {
          if (wrap(serial, 3) !== 0 && there > duels) {
            p.at(-0.1, 0, 1, (q) => narwhal(q, a, ALONE, seedA * 40));
            return;
          }
          duel.behind?.(p, a, b);
          p.at(-gap, 0, sizes[0], (q) => narwhal(q, a, duel.a, seedA * 40));
          p.at(gap, 0, sizes[1], (q) => narwhal(q, b, duel.b, seedB * 40), 0, true);
          duel.before?.(p, a, b);
        }, 0, swap < 0.5);
      }
      // Water lies over everything below the line
      pen.clip(deepTop, () => {
        pen.flat(withAlpha(deepSea, 0.42), -reach, sea - 0.1, reach * 2, down);
        for (let i = Math.floor(-reach / 0.34) - 1; i * 0.34 < reach; i++) {
          const [there, jx, jy, size, kind] = rolls(seaAt(row, i), 5);
          const [x, y] = [(i + jx) * 0.34, sea + 0.12 + jy * 0.62];
          if (kind < 0.62) for (let k = 0; k < 3; k++) {
            if (there < 0.8) pen.ball(withAlpha(lerpColor(surface, pale, 0.45), 0.5), x + Math.sin(k * 2.2 + size * 6) * 0.03, y - k * 0.09, 0.02 + size * 0.022 - k * 0.004, undefined, 0, 0);
          } else if (there < 0.75) {
            const tone = single ? lerpColor(blue, pale, 0.5) : lerpColor(near(look, pick([40, 12, 330], size), 0.62), deepSea, 0.12);
            pen.at(x, y + 0.12, 0.8 + size * 0.4, (p) => {
              p.form(tone, (c) => {
                c.moveTo(0.1, 0);
                c.quadraticCurveTo(0.02, -0.07, -0.06, 0);
                c.lineTo(-0.11, -0.04);
                c.lineTo(-0.11, 0.04);
                c.lineTo(-0.06, 0);
                c.quadraticCurveTo(0.02, 0.07, 0.1, 0);
              }, 0);
              p.disc(ink, 0.06, -0.01, 0.01);
            }, 0, jx < 0.5);
          }
        }
      });
      // Foam where the bodies come out
      pen.stroke(lerpColor(surface, pale, 0.75), 0.022, (c) => {
        const from2 = Math.floor(-reach / 0.3) - 1;
        c.moveTo(from2 * 0.3, sea);
        for (let i = from2; i * 0.3 < reach; i++) c.quadraticCurveTo((i + 0.5) * 0.3, sea + (i % 2 ? 0.035 : -0.03), (i + 1) * 0.3, sea);
      });
      for (let col = from; col <= to; col++) for (const m of [-1, 1]) for (const k of [0, 1]) pen.stroke(lerpColor(surface, pale, 0.85), 0.018, (c) => c.ellipse(place(col) + m * 0.62 * narwhalSize, sea + 0.035 + k * 0.045, (0.28 - k * 0.07) * narwhalSize, 0.03, 0, 0.2, Math.PI - 0.2));
      // Gulls
      for (let i = Math.floor(-reach / 1.7) - 1; i * 1.7 < reach + 1; i++) {
        const [jx, jy, there, tilt] = rolls(seaAt(row, i, 3), 4);
        if (there < 0.62) gull(pen, (i + jx) * 1.7, top + 0.16 + jy * 0.22, 0.32 + tilt * 0.12, false, (tilt - 0.5) * 0.5);
      }
      // Thick snow closes the row; its lower side hangs down as ice
      const stepX = 0.36;
      const first = Math.floor(-reach / stepX) - 1;
      const crest = Array.from({ length: Math.ceil(reach / stepX) - first + 2 }, (_, k): Dot => {
        const [lift, jx] = rolls(iceAt(row, first + k, 9), 2);
        return [(first + k + jx * 0.6) * stepX, bottom - 0.15 - lift * 0.24 * (0.3 + ice)];
      });
      const shelf = (c: Ctx) => {
        c.moveTo(-reach - 1, bottom + 0.1);
        for (const [x, y] of crest) c.lineTo(x, y);
        c.lineTo(reach + 1, bottom + 0.1);
        const stepB = 0.13;
        for (let i = Math.ceil(reach / stepB) + 1; i * stepB > -reach - 0.2; i--) {
          const [drop] = rolls(iceAt(row, i, 11), 1);
          c.lineTo(i * stepB, bottom + 0.01);
          c.lineTo((i - 0.5) * stepB, bottom + 0.03 + drop ** 2 * 0.2 * (0.4 + ice));
        }
        c.closePath();
      };
      shelves.push(() => {
      pen.form(snow, shelf, 0.022, line);
      pen.clip(shelf, () => {
        crest.forEach(([x, y], i) => {
          const next = crest[i + 1];
          if (next && next[1] > y) pen.facet(lerpColor(snow, iceSide, 0.5), [x, y], next, [next[0] - 0.05, bottom], [x + 0.1, bottom - 0.02]);
        });
        pen.flat(iceSide, -reach, bottom - 0.04, reach * 2, 0.4);
      });
      for (let i = Math.floor(-reach / 0.5) - 1; i * 0.5 < reach; i++) {
        const [jx, len] = rolls(iceAt(row, i, 13), 2);
        pen.line(lerpColor(snow, iceSide, 0.7), 0.016, [(i + jx) * 0.5, bottom - 0.1], [(i + jx) * 0.5 + 0.1 + len * 0.14, bottom - 0.115]);
      }
      });
    }
    // Snow and icicles hang over the row below
    for (const draw of shelves) draw();
    ctx.restore();
  },
};
