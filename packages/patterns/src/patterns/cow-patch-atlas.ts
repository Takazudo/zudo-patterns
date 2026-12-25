import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha, createRandom } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, pictureTest, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cowSize', label: 'Cow Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'mapDetail', label: 'Map Detail', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'herd', label: 'Herd', min: 0.4, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (x: number, y: number, r: number, angle: number): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Motifs shrink more slowly than the control grows, so they stay readable at its
 * far end. The backing scale is folded in here, so the oversample law is `none`.
 */
const zoomOf = (granularity: number, options: PatternOptions) => (granularity > 1 ? granularity ** 0.68 : granularity) * getOversampleScale(options);

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.25);
  const single = strong.every((color) => color === ink || color === pale);
  return {
    bg,
    ink,
    pale,
    brights: single ? [0.62, 0.34, 0.8].map((by) => lerpColor(ink, pale, by)) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
  };
}
const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp01(Math.log(lightness(color) / lightness(ink)) / span);
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}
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
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.1 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
    ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), 0);
  }
  /** Many small discs of one colour */
  dots(color: string, r: number, spots: readonly Dot[]) {
    this.form(
      color,
      (ctx) => {
        for (const [x, y] of spots) {
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
      },
      0,
    );
  }
  facet(color: string, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 70 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (more: number) => {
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
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = deep(look, color, 0.72);
      trace(Math.max(rim, 1.1 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
  }
  /** Many short lines of one colour */
  lines(color: string, width: number, list: readonly (readonly [Dot, Dot])[]) {
    this.stroke(color, width, (ctx) => {
      for (const [from, to] of list) {
        ctx.moveTo(...from);
        ctx.lineTo(...to);
      }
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
    ctx.strokeStyle = this.flatColor ?? color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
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

// ── The hide of one cow is the map of one country ─────────

interface Hide {
  sea: string;
  wave: string;
  land: string;
  land2: string;
  coast: string;
  wood: string;
  rock: string;
  mark: string;
  roof: string;
  nose: string;
  horn: string;
  hoof: string;
  /** Moves lands, towns and ships */
  seed: () => Rand;
  detail: number;
}

/** A coast: round, with bays and capes */
function coastline(rand: Rand, x: number, y: number, r: number): Dot[] {
  const [a, b, c, d, wide] = rolls(rand, 5);
  return Array.from({ length: 34 }, (_, i) => {
    const t = (i / 34) * TAU;
    const reach = r * (1 + 0.2 * Math.sin(2 * t + a * TAU) + 0.17 * Math.sin(3 * t + b * TAU) + 0.1 * Math.sin(5 * t + c * TAU) + 0.06 * Math.sin(9 * t + d * TAU));
    return [x + Math.cos(t) * reach * (1 + wide * 0.35), y + Math.sin(t) * reach];
  });
}

function drawShip(pen: Pen, hull: string, sail: string) {
  pen.poly(sail, [[0.02, -1], [0.7, -0.25], [0.02, -0.25]], 0.1);
  pen.poly(sail, [[-0.1, -0.85], [-0.1, -0.25], [-0.6, -0.25]], 0.1);
  pen.poly(hull, [[-0.85, -0.15], [0.85, -0.15], [0.55, 0.3], [-0.6, 0.3]], 0.1);
}

function drawCompass(pen: Pen, dark: string, bright: string) {
  pen.arc(dark, 0.07, 0, 0, 0.62, 0, TAU);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    const long = i % 2 ? 0.52 : 1;
    pen.facet(dark, [0, 0], polar(0, 0, 0.2, a - 0.4), polar(0, 0, long, a));
    pen.facet(bright, [0, 0], polar(0, 0, 0.2, a + 0.4), polar(0, 0, long, a));
  }
}

/** Fills the shape with sea, coasts and land. The map is wrapped over a round flank with half axes `a` and `b`. */
function drawMap(pen: Pen, hide: Hide, trace: (ctx: Ctx) => void, a: number, b: number, small = false) {
  const { look, pixel } = pen;
  const rand = hide.seed();
  const wrap = ([x, y]: Dot): Dot => {
    const r = Math.hypot(x / a, y / b);
    const f = r < 0.001 ? 1 : Math.sin(Math.min(r, Math.PI / 2)) / r;
    return [x * f, y * f];
  };
  const squeeze = ([x, y]: Dot) => Math.max(0.45, Math.cos(Math.min(1.35, Math.hypot(x / a, y / b))));
  const [sideRoll, slope, x1, y1, x2, y2] = rolls(rand, 6);
  const side = sideRoll < 0.5 ? 1 : -1;
  const lands: { x: number; y: number; r: number }[] = [
    { x: side * a * (0.42 + x1 * 0.25), y: b * (y1 - 0.62) * 0.8, r: b * 0.72 },
    { x: -side * a * (0.62 + x2 * 0.35), y: b * (y2 - 0.3) * 0.9, r: b * 0.52 },
    { x: -side * a * 0.12, y: b * (slope < 0.5 ? 0.98 : -1.02), r: b * 0.34 },
    { x: side * a * (0.95 + x2 * 0.2), y: b * 0.85, r: b * 0.3 },
  ].slice(0, small ? 2 : 4);
  const isles = Array.from({ length: 6 }, () => {
    const [dx, dy, r] = rolls(rand, 3);
    return { x: (dx * 2 - 1) * a * 1.1, y: (dy * 2 - 1) * b * 1.0, r: b * (0.05 + r * 0.09) };
  }).filter((isle) => lands.every((land) => Math.hypot((isle.x - land.x) / 1.2, isle.y - land.y) > land.r + isle.r + b * 0.06));
  const coasts = [...lands, ...isles].map(({ x, y, r }) => coastline(rand, x, y, r).map(wrap));
  pen.form(hide.sea, trace, undefined, deep(look, hide.coast, 0.4));
  pen.clip(trace, () => {
    // Meridians and parallels follow the roundness of the flank
    if (pixel > 90) {
      const net = lerpColor(hide.sea, hide.wave, 0.4);
      for (let i = -3; i <= 3; i++) {
        pen.curve(net, 0.004, [-1.5, -0.75, 0, 0.75, 1.5].map((v) => wrap([i * a * 0.4, v * b])));
        if (Math.abs(i) < 3) pen.curve(net, 0.004, [-1.5, -0.8, 0, 0.8, 1.5].map((v) => wrap([v * a, i * b * 0.52])));
      }
    }
    const all = (c: Ctx) => {
      for (const coast of coasts) traceSmooth(c, coast);
    };
    const step = b * 0.062;
    for (const k of [3, 2, 1]) {
      if (step * pixel < 1.6 && k > 1) continue;
      pen.stroke(lerpColor(hide.sea, hide.wave, 1 - k * 0.2), step * 2 * k + b * 0.055, all);
      pen.stroke(hide.sea, step * 2 * k + b * 0.012, all);
    }
    coasts.forEach((coast, i) => pen.form(i % 2 ? hide.land2 : hide.land, (c) => traceSmooth(c, coast), b * 0.055, hide.coast));

    // Hills, woods, rivers and towns, drawn at the size the round flank leaves them
    coasts.slice(0, lands.length).forEach((coast, i) => {
      const land = lands[i];
      const color = i % 2 ? hide.land2 : hide.land;
      pen.clip((c) => traceSmooth(c, coast), () => {
        const [turn, r1, r2] = rolls(rand, 3);
        const river: Dot[] = [0, 0.4, 0.75, 1.3].map((t, k) => wrap([land.x + Math.cos(turn * TAU + k * 0.25) * land.r * t, land.y + Math.sin(turn * TAU + k * 0.25) * land.r * t]));
        pen.curve(hide.wave, b * 0.045, river);
        pen.curve(light(look, color, 0.4), b * 0.03, [-1.2, -0.5, 0.2, 1.2].map((t, k) => wrap([land.x + t * land.r * 0.9, land.y + (r1 - 0.5 + (k % 2) * 0.35) * land.r])));
        const count = Math.round((small ? 5 : 13) * hide.detail * (i === 0 ? 1.4 : i === 1 ? 1 : 0.5));
        const spots = Array.from({ length: 19 }, () => {
          const [t, d, kind] = rolls(rand, 3);
          const at: Dot = [land.x + Math.cos(t * TAU) * Math.sqrt(d) * land.r * 0.95, land.y + Math.sin(t * TAU) * Math.sqrt(d) * land.r * 0.8];
          return { at, kind };
        }).slice(0, count).sort((p, q) => p.at[1] - q.at[1]);
        for (const { at, kind } of spots) {
          const [x, y] = wrap(at);
          const s = b * 0.15 * squeeze(at);
          if (s * pixel < 2.2) continue;
          const zone = Math.sin(at[0] * 9 + r2 * 9) + kind - 0.5;
          if (zone > 0.45) {
            pen.poly(hide.rock, [[x - s, y + s * 0.5], [x - s * 0.1, y - s], [x + s, y + s * 0.5]], s * 0.2);
            pen.facet(light(look, hide.rock, 0.65), [x - s * 0.42, y - s * 0.48], [x - s * 0.1, y - s], [x + s * 0.32, y - s * 0.46], [x, y - s * 0.25]);
          } else if (zone > -0.55) {
            pen.line(hide.coast, s * 0.2, [x, y + s * 0.6], [x, y]);
            pen.ball(hide.wood, x, y - s * 0.2, s * 0.48, s * 0.55, 0, s * 0.18);
          } else {
            pen.box(light(look, hide.land, 0.8), x - s * 0.5, y - s * 0.1, s, s * 0.6, 0, s * 0.18);
            pen.facet(hide.roof, [x - s * 0.72, y - s * 0.05], [x, y - s * 0.75], [x + s * 0.72, y - s * 0.05]);
          }
        }
      });
    });
    if (small) return;

    // Sea routes from land to land, ships and a compass rose
    const [r1, r2, r3, r4, r5] = rolls(rand, 5);
    const [from, to] = [lands[0], lands[1]];
    const pathAt = (t: number, sag: number): Dot => [mix(from.x, to.x, t), mix(from.y, to.y, t) + Math.sin(t * Math.PI) * sag];
    for (const [k, sag] of [b * (0.4 + r1 * 0.4), -b * (0.4 + r2 * 0.4)].entries()) {
      if (k > 0 && hide.detail < 0.5) continue;
      const dashes: [Dot, Dot][] = [];
      for (let t = 0.02; t < 1; t += 0.055) {
        const p = pathAt(t, sag);
        if (lands.some(({ x, y, r }) => Math.hypot((p[0] - x) / 1.15, p[1] - y) < r * 1.05)) continue;
        dashes.push([wrap(p), wrap(pathAt(t + 0.028, sag))]);
      }
      pen.lines(hide.mark, b * 0.032, dashes);
      const spot = pathAt(0.5 + (r3 - 0.5) * 0.1, sag);
      const [x, y] = wrap(spot);
      if (b * pixel * 0.13 > 2.5) pen.at(x, y, b * 0.17 * squeeze(spot), (ship) => drawShip(ship, hide.mark, look.pale === hide.sea ? hide.roof : light(look, hide.sea, 0.8)), 0, r4 < 0.5);
    }
    const rose: Dot = [-side * a * (0.28 + r5 * 0.1), -b * 0.42];
    if (hide.detail > 0.3 && b * pixel > 26) pen.at(...wrap(rose), b * 0.19 * squeeze(rose), (compass) => drawCompass(compass, hide.coast, hide.mark), -0.2);
  });
  // Soft shade below, so the flank stays round
  pen.clip(trace, () => {
    pen.ctx.lineWidth = b * 0.42;
    pen.ctx.strokeStyle = withAlpha(deep(look, hide.coast, 0.3), 0.13);
    pen.ctx.save();
    pen.ctx.translate(-b * 0.06, -b * 0.16);
    pen.ctx.beginPath();
    trace(pen.ctx);
    pen.ctx.stroke();
    pen.ctx.restore();
  });
}

// ── The cow around it. The body is one unit long, its middle at (0, 0), the head to the right. ─────────

const FLANK: readonly Dot[] = [[-0.47, -0.17], [-0.36, -0.29], [-0.1, -0.265], [0.16, -0.285], [0.38, -0.275], [0.49, -0.13], [0.48, 0.09], [0.36, 0.235], [0.1, 0.285], [-0.18, 0.275], [-0.4, 0.21], [-0.5, 0.04]];

function drawLeg(pen: Pen, hide: Hide, hip: Dot, knee: Dot, foot: Dot, far = false) {
  const skin = far ? deep(pen.look, hide.sea, 0.2) : hide.sea;
  pen.limb(skin, [hip, knee, foot], [0.085, 0.05, 0.043]);
  if (!far) pen.limb(hide.land, [between(knee, foot, 0.05), between(knee, foot, 0.45)], [0.052, 0.047], 0);
  const a = Math.atan2(foot[1] - knee[1], foot[0] - knee[0]);
  pen.at(foot[0], foot[1], 1, (hoof) => hoof.poly(hide.hoof, [[-0.01, -0.047], [0.035, -0.055], [0.04, 0.055], [-0.01, 0.047]]), a);
}

function drawTail(pen: Pen, hide: Hide, points: readonly Dot[]) {
  pen.limb(hide.sea, points, [0.026, 0.019, 0.016, 0.014]);
  const [p, q] = [points[points.length - 2], points[points.length - 1]];
  pen.at(q[0], q[1], 1, (tuft) => tuft.blob(hide.coast, [[-0.03, -0.012], [0.04, -0.045], [0.13, 0], [0.04, 0.045], [-0.03, 0.012]]), Math.atan2(q[1] - p[1], q[0] - p[0]));
}

function drawUdder(pen: Pen, hide: Hide, x: number, y: number) {
  for (const dx of [-0.05, 0.03]) pen.limb(hide.nose, [[x + dx, y + 0.06], [x + dx, y + 0.115]], [0.018, 0.016]);
  pen.ball(hide.nose, x, y, 0.105, 0.08);
}

type Mood = 'awake' | 'asleep' | 'happy';

function drawEye(pen: Pen, x: number, y: number, mood: Mood, on: string) {
  const { look } = pen;
  const line = contrastingColor(on, [look.ink, look.pale], 2);
  if (mood !== 'awake') {
    if (mood === 'asleep') pen.arc(line, 0.014, x, y - 0.012, 0.027, 0.1 * Math.PI, 0.9 * Math.PI);
    else pen.arc(line, 0.014, x, y + 0.014, 0.027, 1.1 * Math.PI, 1.9 * Math.PI);
    return;
  }
  pen.disc(look.pale, x, y, 0.032, 0.036);
  pen.stroke(line, 0.008, (c) => c.ellipse(x, y, 0.032, 0.036, 0, 0, TAU));
  pen.disc(look.ink, x + 0.004, y + 0.003, 0.02, 0.025);
  pen.disc(look.pale, x - 0.002, y - 0.008, 0.007);
}

function drawEar(pen: Pen, hide: Hide, x: number, y: number, turn: number, color: string) {
  pen.at(x, y, 1, (ear) => {
    ear.blob(color, [[0, -0.02], [0.06, -0.05], [0.135, -0.012], [0.07, 0.035], [0, 0.025]]);
    ear.blob(hide.nose, [[0.03, -0.006], [0.07, -0.026], [0.11, -0.008], [0.065, 0.016]], 0);
  }, turn);
}

function drawFlower(pen: Pen, stem: string, petal: string, x: number, y: number, r: number) {
  pen.curve(stem, 0.012, [[0, 0], [x * 0.5, y * 0.5 + 0.015], [x, y]]);
  pen.dots(petal, r * 0.42, Array.from({ length: 6 }, (_, i) => polar(x, y, r * 0.62, i * 1.047)));
  pen.disc(pen.look.ink, x, y, r * 0.32);
}

/** From the side, looking right */
function drawSideHead(pen: Pen, hide: Hide, x: number, y: number, turn: number, mood: Mood, snack?: string) {
  const { look } = pen;
  pen.at(x, y, 1, (head) => {
    head.limb(hide.horn, [[-0.03, -0.12], [0.0, -0.185], [0.05, -0.215]], [0.024, 0.017, 0.006]);
    const skull: Dot[] = [[-0.12, -0.08], [-0.03, -0.14], [0.07, -0.1], [0.17, -0.01], [0.21, 0.07], [0.15, 0.135], [0.04, 0.125], [-0.07, 0.11], [-0.13, 0.03]];
    head.blob(hide.sea, skull);
    head.clip((c) => traceSmooth(c, skull), () => head.blob(hide.land, [[-0.16, -0.16], [0.03, -0.16], [0.09, -0.07], [0.06, 0.02], [0.0, 0.01], [-0.05, 0.07], [-0.16, 0.08]], 0.02));
    drawEar(head, hide, -0.075, -0.085, Math.PI + 0.25, hide.land);
    if (snack) head.at(0.2, 0.115, 1, (stem) => drawFlower(stem, hide.wood, snack, 0.09, -0.05, 0.045));
    head.blob(hide.nose, [[0.12, 0.0], [0.19, -0.005], [0.235, 0.055], [0.215, 0.13], [0.14, 0.15], [0.09, 0.105]]);
    head.disc(deep(look, hide.nose, 0.6), 0.198, 0.045, 0.014, 0.018);
    head.curve(deep(look, hide.nose, 0.6), 0.01, [[0.22, 0.105], [0.17, 0.115], [0.125, 0.1]]);
    drawEye(head, 0.035, -0.035, mood, hide.land);
  }, turn);
}

/** From the front */
function drawFrontHead(pen: Pen, hide: Hide, x: number, y: number, turn: number, mood: Mood, snack?: string) {
  const { look } = pen;
  pen.at(x, y, 1, (head) => {
    for (const side of [-1, 1]) {
      head.limb(hide.horn, [[side * 0.06, -0.13], [side * 0.12, -0.17], [side * 0.115, -0.235]], [0.026, 0.019, 0.006]);
      drawEar(head, hide, side * 0.1, -0.08, side < 0 ? Math.PI - 0.2 : 0.2, side < 0 ? hide.land : hide.sea);
    }
    const skull: Dot[] = [[0, -0.155], [0.085, -0.14], [0.125, -0.05], [0.1, 0.05], [0.105, 0.13], [0, 0.18], [-0.105, 0.13], [-0.1, 0.05], [-0.125, -0.05], [-0.085, -0.14]];
    head.blob(hide.sea, skull);
    head.clip((c) => traceSmooth(c, skull), () => {
      head.blob(hide.land, [[-0.17, -0.18], [-0.04, -0.18], [-0.015, -0.08], [-0.03, 0.02], [-0.09, 0.05], [-0.16, 0.0]], 0.02);
      head.blob(hide.land2, [[0.08, -0.19], [0.16, -0.12], [0.12, -0.09], [0.07, -0.12]], 0.018);
    });
    if (snack) head.at(0.06, 0.15, 1, (stem) => drawFlower(stem, hide.wood, snack, 0.12, -0.03, 0.045));
    head.ball(hide.nose, 0, 0.13, 0.122, 0.082);
    for (const side of [-1, 1]) {
      head.disc(deep(look, hide.nose, 0.6), side * 0.05, 0.11, 0.015, 0.02, side * 0.3);
      drawEye(head, side * 0.062, -0.03, mood, side < 0 ? hide.land : hide.sea);
    }
    head.curve(deep(look, hide.nose, 0.6), 0.01, [[-0.04, 0.165], [0, 0.178], [0.04, 0.165]]);
  }, turn);
}

const flank = (c: Ctx) => traceSmooth(c, FLANK);
const drawFlank = (pen: Pen, hide: Hide) => drawMap(pen, hide, flank, 0.53, 0.32);

/** A bell on a strap */
function drawBell(pen: Pen, hide: Hide, x: number, y: number, gold: string, turn = 0) {
  pen.at(x, y, 1, (bell) => {
    bell.poly(gold, [[-0.03, -0.035], [0.03, -0.035], [0.05, 0.04], [-0.05, 0.04]]);
    bell.disc(hide.coast, 0, 0.052, 0.016);
  }, turn);
}

type Pose = (pen: Pen, hide: Hide, extras: { gold: string; petal: string; post: string }) => void;

/** Feet stand at y = 0.56 */
const stand: Pose = (pen, hide, { gold }) => {
  drawTail(pen, hide, [[-0.45, -0.2], [-0.58, -0.12], [-0.57, 0.1], [-0.6, 0.22]]);
  drawLeg(pen, hide, [-0.24, 0.16], [-0.26, 0.38], [-0.26, 0.54], true);
  drawLeg(pen, hide, [0.27, 0.16], [0.25, 0.38], [0.25, 0.54], true);
  drawUdder(pen, hide, -0.19, 0.29);
  drawLeg(pen, hide, [-0.37, 0.1], [-0.39, 0.37], [-0.38, 0.56]);
  drawLeg(pen, hide, [0.37, 0.14], [0.38, 0.38], [0.38, 0.56]);
  pen.limb(hide.sea, [[0.36, -0.12], [0.5, -0.24]], [0.16, 0.11]);
  drawFlank(pen, hide);
  pen.curve(hide.mark, 0.035, [[0.42, -0.31], [0.5, -0.17], [0.46, -0.07]]);
  drawBell(pen, hide, 0.48, -0.03, gold);
  drawFrontHead(pen, hide, 0.55, -0.32, 0.08, 'awake');
};

const graze: Pose = (pen, hide, { petal }) => {
  drawTail(pen, hide, [[-0.45, -0.2], [-0.6, -0.26], [-0.68, -0.12], [-0.8, -0.16]]);
  drawLeg(pen, hide, [-0.26, 0.16], [-0.2, 0.38], [-0.25, 0.54], true);
  drawLeg(pen, hide, [0.25, 0.16], [0.2, 0.38], [0.2, 0.54], true);
  drawUdder(pen, hide, -0.2, 0.29);
  drawLeg(pen, hide, [-0.37, 0.1], [-0.42, 0.36], [-0.4, 0.56]);
  drawLeg(pen, hide, [0.34, 0.14], [0.36, 0.38], [0.33, 0.56]);
  pen.limb(hide.sea, [[0.38, -0.08], [0.54, 0.08], [0.6, 0.27]], [0.17, 0.13, 0.095]);
  drawFlank(pen, hide);
  drawSideHead(pen, hide, 0.65, 0.35, 0.85, 'awake', petal);
};

const walk: Pose = (pen, hide, { gold }) => {
  drawTail(pen, hide, [[-0.45, -0.2], [-0.6, -0.12], [-0.6, 0.06], [-0.7, 0.16]]);
  drawLeg(pen, hide, [-0.26, 0.16], [-0.12, 0.36], [-0.16, 0.54], true);
  drawLeg(pen, hide, [0.27, 0.16], [0.14, 0.38], [0.04, 0.52], true);
  drawUdder(pen, hide, -0.18, 0.29);
  drawLeg(pen, hide, [-0.37, 0.1], [-0.46, 0.34], [-0.56, 0.52]);
  drawLeg(pen, hide, [0.37, 0.14], [0.5, 0.33], [0.47, 0.54]);
  pen.limb(hide.sea, [[0.36, -0.12], [0.54, -0.28]], [0.17, 0.105]);
  drawFlank(pen, hide);
  pen.curve(hide.mark, 0.035, [[0.4, -0.31], [0.52, -0.2], [0.53, -0.1]]);
  drawBell(pen, hide, 0.54, -0.05, gold, 0.2);
  drawSideHead(pen, hide, 0.62, -0.34, 0.05, 'happy');
};

const lie: Pose = (pen, hide, { petal }) => {
  pen.at(0, 0.28, 1, (cow) => {
    drawTail(cow, hide, [[-0.45, -0.12], [-0.62, 0.02], [-0.58, 0.2], [-0.72, 0.24]]);
    cow.limb(hide.sea, [[0.36, -0.1], [0.5, -0.27]], [0.16, 0.11]);
    drawFlank(cow, hide);
    cow.limb(hide.sea, [[0.3, 0.17], [0.5, 0.22], [0.36, 0.26]], [0.07, 0.05, 0.042]);
    cow.limb(hide.sea, [[-0.34, 0.15], [-0.12, 0.2], [-0.32, 0.26]], [0.075, 0.055, 0.045]);
    cow.poly(hide.hoof, [[-0.33, 0.215], [-0.41, 0.225], [-0.41, 0.3], [-0.32, 0.305]]);
    cow.poly(hide.hoof, [[0.36, 0.22], [0.28, 0.23], [0.28, 0.3], [0.36, 0.3]]);
    drawFrontHead(cow, hide, 0.54, -0.33, -0.08, 'happy', petal);
  });
};

const sleep: Pose = (pen, hide) => {
  pen.at(0, 0.28, 1, (cow) => {
    drawTail(cow, hide, [[-0.45, -0.1], [-0.64, 0.05], [-0.5, 0.24], [-0.3, 0.27]]);
    cow.limb(hide.sea, [[0.36, -0.02], [0.54, 0.05]], [0.17, 0.12]);
    drawFlank(cow, hide);
    cow.limb(hide.sea, [[-0.34, 0.15], [-0.12, 0.2], [-0.32, 0.26]], [0.075, 0.055, 0.045]);
    cow.poly(hide.hoof, [[-0.33, 0.215], [-0.41, 0.225], [-0.41, 0.3], [-0.32, 0.305]]);
    drawSideHead(cow, hide, 0.6, 0.12, 0.35, 'asleep');
  });
};

const lookBack: Pose = (pen, hide, { gold }) => {
  drawTail(pen, hide, [[-0.45, -0.2], [-0.6, -0.3], [-0.55, -0.46], [-0.66, -0.52]]);
  drawLeg(pen, hide, [-0.24, 0.16], [-0.22, 0.38], [-0.25, 0.54], true);
  drawLeg(pen, hide, [0.25, 0.16], [0.24, 0.38], [0.22, 0.54], true);
  drawUdder(pen, hide, -0.19, 0.29);
  drawLeg(pen, hide, [-0.37, 0.1], [-0.4, 0.37], [-0.4, 0.56]);
  drawLeg(pen, hide, [0.37, 0.14], [0.4, 0.38], [0.38, 0.56]);
  drawFlank(pen, hide);
  pen.limb(hide.sea, [[0.38, -0.08], [0.5, -0.24], [0.36, -0.36]], [0.16, 0.12, 0.1]);
  pen.curve(hide.mark, 0.035, [[0.42, -0.36], [0.5, -0.27], [0.6, -0.27]]);
  drawBell(pen, hide, 0.5, -0.19, gold);
  drawSideHead(pen, hide, 0.24, -0.42, -0.1, 'awake');
};

const leap: Pose = (pen, hide, { gold }) => {
  pen.at(0, -0.02, 1, (cow) => {
    drawTail(cow, hide, [[-0.45, -0.2], [-0.62, -0.3], [-0.56, -0.44], [-0.7, -0.5]]);
    drawLeg(cow, hide, [-0.3, 0.14], [-0.5, 0.22], [-0.64, 0.36], true);
    drawLeg(cow, hide, [0.3, 0.14], [0.48, 0.24], [0.42, 0.4], true);
    drawUdder(cow, hide, -0.16, 0.29);
    drawLeg(cow, hide, [-0.36, 0.1], [-0.5, 0.3], [-0.6, 0.5]);
    drawLeg(cow, hide, [0.38, 0.12], [0.58, 0.14], [0.64, 0.3]);
    cow.limb(hide.sea, [[0.36, -0.12], [0.53, -0.28]], [0.17, 0.105]);
    drawFlank(cow, hide);
    cow.curve(hide.mark, 0.035, [[0.4, -0.31], [0.52, -0.2], [0.53, -0.1]]);
    drawBell(cow, hide, 0.58, -0.08, gold, -0.5);
    drawSideHead(cow, hide, 0.6, -0.36, -0.15, 'happy');
  }, -0.24);
};

const sit: Pose = (pen, hide, { petal }) => {
  drawTail(pen, hide, [[-0.36, 0.36], [-0.56, 0.42], [-0.62, 0.52], [-0.76, 0.5]]);
  drawLeg(pen, hide, [0.18, 0.14], [0.27, 0.34], [0.26, 0.54], true);
  pen.at(-0.06, 0.12, 0.94, (cow) => {
    drawUdder(cow, hide, -0.22, 0.27);
    drawFlank(cow, hide);
  }, -0.88);
  drawLeg(pen, hide, [0.1, 0.12], [0.16, 0.36], [0.13, 0.56]);
  pen.limb(hide.sea, [[-0.3, 0.36], [-0.02, 0.4], [0.06, 0.53]], [0.12, 0.08, 0.05]);
  pen.poly(hide.hoof, [[0.03, 0.49], [0.13, 0.5], [0.13, 0.575], [0.02, 0.575]]);
  drawFrontHead(pen, hide, 0.24, -0.36, 0.12, 'awake', petal);
};

const scratch: Pose = (pen, hide, { post }) => {
  // The signpost gives way a little
  pen.at(-0.55, 0.56, 1, (pole) => {
    pole.limb(post, [[0, 0], [0, -1.02]], [0.035, 0.035]);
    pole.poly(light(pen.look, post, 0.35), [[-0.2, -0.98], [0.12, -0.98], [0.2, -0.91], [0.12, -0.84], [-0.2, -0.84]]);
    pole.poly(light(pen.look, post, 0.35), [[0.14, -0.8], [-0.14, -0.8], [-0.21, -0.74], [-0.14, -0.68], [0.14, -0.68]]);
    pole.lines(hide.mark, 0.02, [[[-0.13, -0.91], [0.06, -0.91]], [[-0.1, -0.74], [0.08, -0.74]]]);
  }, -0.14);
  drawTail(pen, hide, [[-0.45, -0.2], [-0.5, 0.0], [-0.42, 0.18], [-0.46, 0.3]]);
  drawLeg(pen, hide, [-0.24, 0.16], [-0.16, 0.38], [-0.2, 0.54], true);
  drawLeg(pen, hide, [0.27, 0.16], [0.32, 0.38], [0.3, 0.54], true);
  drawUdder(pen, hide, -0.15, 0.29);
  drawLeg(pen, hide, [-0.36, 0.1], [-0.3, 0.37], [-0.34, 0.56]);
  drawLeg(pen, hide, [0.37, 0.14], [0.45, 0.36], [0.46, 0.55]);
  pen.limb(hide.sea, [[0.36, -0.12], [0.52, -0.26]], [0.17, 0.105]);
  drawFlank(pen, hide);
  drawSideHead(pen, hide, 0.6, -0.32, -0.35, 'happy');
  for (const [k, r] of [0.1, 0.16].entries()) pen.arc(hide.coast, 0.016, -0.52, -0.3 - k * 0.02, r, 1.15 * Math.PI, 1.45 * Math.PI);
};

const behind: Pose = (pen, hide) => {
  drawLeg(pen, hide, [-0.2, 0.2], [-0.21, 0.4], [-0.22, 0.56]);
  drawLeg(pen, hide, [0.2, 0.2], [0.21, 0.4], [0.22, 0.56]);
  drawUdder(pen, hide, 0, 0.32);
  drawFrontHead(pen, hide, 0.3, -0.36, 0.25, 'awake');
  const rump: Dot[] = [[0, -0.36], [0.2, -0.33], [0.34, -0.14], [0.36, 0.1], [0.26, 0.29], [0, 0.31], [-0.26, 0.29], [-0.36, 0.1], [-0.34, -0.14], [-0.2, -0.33]];
  drawMap(pen, hide, (c) => traceSmooth(c, rump), 0.39, 0.36);
  drawTail(pen, hide, [[0, -0.32], [0.03, -0.1], [-0.04, 0.12], [0.02, 0.28]]);
};

const front: Pose = (pen, hide, { gold, petal }) => {
  drawTail(pen, hide, [[-0.25, -0.2], [-0.42, -0.24], [-0.44, -0.4], [-0.54, -0.44]]);
  drawLeg(pen, hide, [-0.19, 0.2], [-0.19, 0.4], [-0.2, 0.56]);
  drawLeg(pen, hide, [0.19, 0.2], [0.19, 0.4], [0.2, 0.56]);
  const chest: Dot[] = [[0, -0.34], [0.19, -0.31], [0.33, -0.12], [0.34, 0.1], [0.22, 0.29], [0, 0.33], [-0.22, 0.29], [-0.34, 0.1], [-0.33, -0.12], [-0.19, -0.31]];
  drawMap(pen, hide, (c) => traceSmooth(c, chest), 0.37, 0.37);
  pen.curve(hide.mark, 0.035, [[-0.15, -0.1], [0, 0.03], [0.15, -0.1]]);
  drawBell(pen, hide, 0, 0.07, gold);
  drawFrontHead(pen, hide, 0, -0.24, 0, 'awake', petal);
};

/** Down on its front knees, ready to play */
const bow: Pose = (pen, hide, { gold }) => {
  drawTail(pen, hide, [[-0.4, -0.3], [-0.56, -0.44], [-0.48, -0.56], [-0.62, -0.64]]);
  drawLeg(pen, hide, [-0.24, 0.1], [-0.2, 0.34], [-0.24, 0.54], true);
  pen.limb(deep(pen.look, hide.sea, 0.2), [[0.3, 0.3], [0.32, 0.5], [0.5, 0.52]], [0.08, 0.05, 0.043]);
  drawUdder(pen, hide, -0.2, 0.2);
  drawLeg(pen, hide, [-0.36, 0.02], [-0.4, 0.32], [-0.38, 0.56]);
  pen.limb(hide.sea, [[0.36, 0.14], [0.56, 0.06]], [0.16, 0.11]);
  pen.at(0, 0.04, 1, (cow) => drawFlank(cow, hide), 0.34);
  pen.limb(hide.sea, [[0.36, 0.3], [0.42, 0.5], [0.62, 0.53]], [0.08, 0.052, 0.045]);
  pen.poly(hide.hoof, [[0.6, 0.48], [0.68, 0.485], [0.69, 0.575], [0.6, 0.575]]);
  drawBell(pen, hide, 0.62, 0.25, gold, -0.2);
  drawFrontHead(pen, hide, 0.62, 0.02, 0.18, 'happy');
};

const POSES: readonly Pose[] = [stand, graze, lookBack, lie, leap, front, walk, sit, sleep, scratch, behind, bow];

// ── The surveyor, one unit tall, feet at (0, 0) ─────────

function drawSurveyor(pen: Pen, cloth: { coat: string; trousers: string; hat: string; bag: string }, skin: string, hair: string, paper: string, gold: string, wood: string) {
  const { look } = pen;
  for (const dx of [-0.2, 0.0, 0.2]) pen.limb(wood, [[0.52, -0.56], [0.52 + dx, 0.02]], [0.018, 0.013]);
  pen.box(gold, 0.44, -0.68, 0.17, 0.12, 0.02);
  pen.limb(deep(look, gold, 0.45), [[0.4, -0.64], [0.68, -0.6]], [0.032, 0.042]);
  pen.disc(look.pale, 0.525, -0.62, 0.028);
  for (const [dx, w] of [[-0.06, 0], [0.07, 0]]) {
    pen.limb(cloth.trousers, [[dx, -0.42], [dx + w, -0.2], [dx, -0.05]], [0.062, 0.05, 0.045]);
    pen.box(look.ink, dx - 0.05, -0.055, 0.14, 0.055, [0.03, 0.03, 0.01, 0.01]);
  }
  pen.box(cloth.bag, -0.23, -0.5, 0.14, 0.15, 0.03);
  pen.blob(cloth.coat, [[-0.09, -0.76], [0.09, -0.76], [0.13, -0.6], [0.14, -0.36], [0, -0.33], [-0.14, -0.36], [-0.13, -0.6]]);
  pen.line(cloth.bag, 0.022, [0.08, -0.72], [-0.13, -0.46]);
  pen.disc(gold, 0.02, -0.5, 0.012);
  pen.disc(gold, 0.02, -0.42, 0.012);
  pen.limb(skin, [[0, -0.75], [0, -0.82]], [0.035, 0.035], 0);
  pen.ball(skin, 0.01, -0.875, 0.09, 0.095);
  pen.blob(hair, [[-0.085, -0.93], [-0.02, -0.95], [-0.045, -0.86], [-0.06, -0.78], [-0.1, -0.82]], 0);
  pen.disc(look.ink, 0.045, -0.875, 0.012);
  pen.arc(look.ink, 0.01, 0.045, -0.845, 0.025, 0.2, 1.9);
  pen.limb(cloth.hat, [[-0.16, -0.935], [0.17, -0.945]], [0.018, 0.018]);
  pen.blob(cloth.hat, [[-0.09, -0.945], [-0.075, -1.04], [0.0, -1.055], [0.08, -1.04], [0.1, -0.945]]);
  pen.line(gold, 0.02, [-0.08, -0.955], [0.09, -0.96]);
  // Notebook and pencil
  pen.box(paper, 0.13, -0.68, 0.15, 0.18, 0.012);
  pen.lines(cloth.trousers, 0.012, [[[0.16, -0.63], [0.25, -0.63]], [[0.16, -0.59], [0.23, -0.59]], [[0.16, -0.55], [0.25, -0.55]]]);
  pen.limb(cloth.coat, [[-0.1, -0.7], [-0.13, -0.55], [0.12, -0.5]], [0.05, 0.043, 0.036]);
  pen.ball(skin, 0.15, -0.5, 0.032);
  pen.limb(cloth.coat, [[0.1, -0.7], [0.19, -0.6], [0.245, -0.655]], [0.048, 0.042, 0.034]);
  pen.ball(skin, 0.245, -0.67, 0.03);
  pen.line(gold, 0.018, [0.27, -0.72], [0.22, -0.6]);
}

// scheme-mode: the meadow takes the greenest colour, every cow another pair of the rest as land colours
export const cowPatchAtlas: PatternGenerator = {
  name: 'cow-patch-atlas',
  displayName: 'Cow Patch Atlas',
  description:
    'Cows whose patches are maps: coastlines, islands, tiny mountains, woods, sea routes, ships and compass roses run over their round sides, while they graze, leap, roll and nap on a green meadow and a surveyor takes notes.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const cowSize = getParam(options, paramDefs, 'cowSize');
    const mapDetail = getParam(options, paramDefs, 'mapDetail');
    const herd = getParam(options, paramDefs, 'herd');

    const look = lookOf(bg, fgColors);
    const { night, single } = look;
    const unit = Math.min(width, height) / granularity;
    const inPicture = pictureTest(options, { unit });
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const green = single ? look.brights[0] : nearestHue(look.brights, 125);
    const meadow = toned(look, green, single ? (night ? 0.34 : 0.7) : night ? 0.34 : 0.62);
    const blade = deep(look, meadow, 0.26);
    const fresh = light(look, meadow, 0.2);
    const gold = near(look, 46, 0.74);
    const pink = near(look, 8, single ? 0.66 : 0.72);
    const wood = single ? look.brights[1] : toned(look, lerpColor(nearestHue(look.brights, 38), nearestHue(look.brights, 14), 0.4), 0.42);
    const lands = withoutColor(look.brights, green);
    const blue = single ? look.brights[0] : nearestHue(look.brights, 205);

    const landRand = forkPlaces(rand);
    const heroRand = forkRand(rand);
    const [heroX, heroY] = rolls(heroRand, 2);

    ctx.fillStyle = meadow;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.006);

    // ── The meadow: soft folds, tufts and flowers
    const fold = 0.3;
    for (let j = -Math.ceil(halfY / fold) - 1; j <= Math.ceil(halfY / fold) + 1; j++) {
      const [a, b, c] = rolls(landRand(0, j), 3);
      const at = (x: number) => (j + (c - 0.5) * 0.4) * fold + Math.sin(x * 1.7 + a * TAU) * 0.07 + Math.sin(x * 3.9 + b * TAU) * 0.02;
      const steps = Math.ceil(halfX / 0.1) + 1;
      pen.form(withAlpha(j % 2 ? fresh : blade, 0.22), (path) => {
        for (let i = -steps; i <= steps; i++) path.lineTo(i * 0.1, at(i * 0.1));
        for (let i = steps; i >= -steps; i--) path.lineTo(i * 0.1, at(i * 0.1) + fold * (0.45 + 0.2 * Math.sin(i * 0.17 + b * TAU)));
        path.closePath();
      }, 0);
    }
    const tuft = 0.115;
    for (let j = -Math.ceil(halfY / tuft) - 1; j <= Math.ceil(halfY / tuft) + 1; j++) {
      for (let i = -Math.ceil(halfX / tuft) - 1; i <= Math.ceil(halfX / tuft) + 1; i++) {
        const [dx, dy, kind, lean, tone] = rolls(landRand(1, i, j), 5);
        const [x, y] = [(i + dx) * tuft, (j + dy) * tuft];
        if (kind < 0.5) pen.stroke(tone < 0.4 ? fresh : blade, 0.0065, (c) => {
          for (const k of [-1, 0, 1]) {
            c.moveTo(x + k * 0.006, y);
            c.quadraticCurveTo(x + k * 0.01, y - 0.018, x + k * 0.017 + (lean - 0.5) * 0.02, y - 0.03 - (k === 0 ? 0.012 : 0));
          }
        });
        else if (kind < 0.62 && unit > 150) {
          const petal = tone < 0.45 ? look.pale : pick(lands, (tone - 0.45) / 0.55);
          pen.line(blade, 0.005, [x, y], [x, y - 0.022]);
          pen.dots(petal, 0.0065, Array.from({ length: 5 }, (_, k) => polar(x, y - 0.028, 0.0088, k * 1.257 + lean)));
          pen.disc(petal === gold ? look.ink : gold, x, y - 0.028, 0.0055);
        }
      }
    }

    // ── The herd
    const hero = { x: width / 2 + (heroX - 0.5) * 0.5 * unit, y: height / 2 + (heroY - 0.5) * 0.16 * unit, r: 0.34 * cowSize * unit };
    const guide = { x: hero.x + (heroX < 0.5 ? 1 : -1) * (hero.r + 0.15 * unit), y: hero.y + 0.1 * unit, r: 0.14 * unit };
    const tossed = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.004,
      accept: (x, y, r) => Math.hypot(x - hero.x, y - hero.y) > (hero.r + r) * 0.95 && Math.hypot(x - guide.x, y - guide.y) > guide.r + r,
      tiers: [
        { radius: 0.31 * cowSize, jitter: 0.08 },
        { radius: 0.225 * cowSize, jitter: 0.1 },
        { radius: 0.14 * cowSize, jitter: 0.12 },
        { radius: 0.055, jitter: 0.25, fill: 0.62 },
      ],
    });
    interface Thing {
      x: number;
      y: number;
      foot: number;
      reach: number;
      draw: () => void;
    }
    const things: Thing[] = [];
    const hidesOf = (index: number, seedRoll: number, tint: number): Hide => {
      const main = lands[index % lands.length];
      const second = lands[(index + 1) % lands.length];
      // Pale seas for most cows, and now and then a dark one with bright lands
      const dark = tint > 0.8;
      const sea = dark ? toned(look, blue, single ? 0.2 : 0.24) : lerpColor(look.pale, tint < 0.3 ? toned(look, blue, 0.85) : tint < 0.5 ? toned(look, gold, 0.9) : look.pale, 0.3);
      const level = single ? [0.36, 0.52] : dark ? [0.72, 0.8] : [0.56, 0.66];
      const land = toned(look, main, level[0]);
      return {
        sea,
        wave: dark ? light(look, sea, 0.5) : toned(look, blue, 0.6),
        land,
        land2: toned(look, second, level[1]),
        coast: deep(look, land, dark ? 0.75 : 0.6),
        wood: deep(look, toned(look, green, 0.4), 0.1),
        rock: toned(look, lerpColor(blue, wood, 0.5), 0.48),
        mark: distinct(sea, [near(look, 6, dark ? 0.7 : 0.46), look.ink, look.pale]),
        roof: near(look, 6, 0.44),
        nose: pink,
        horn: lerpColor(gold, look.pale, 0.55),
        hoof: deep(look, wood, 0.6),
        seed: () => createRandom(Math.floor(seedRoll * 4294967296)),
        detail: mapDetail,
      };
    };
    const startPose = Math.floor(heroX * 997) % POSES.length;
    for (const { x: px, y: py, r: pr, tier, rand: own } of [{ ...hero, tier: 0, rand: heroRand }, ...tossed]) {
      const [x, y, r] = [(px - width / 2) / unit, (py - height / 2) / unit, pr / unit];
      const [poseRoll, colorRoll, seedRoll, tint, mirrorRoll, there, petalRoll] = rolls(own, 7);
      if (!inPicture(x, y, r * 1.15)) continue;
      const petal = pick(lands, petalRoll);
      // Neighbours are far apart in this count, so they differ in pose and colour
      const step = Math.abs(Math.round(x / 0.5) * 7 + Math.round(y / 0.45) * 3 + tier);
      if (tier === 3) {
        things.push({ x, y, foot: y + r * 0.8, reach: r, draw: () => pen.at(x, y, r, (spot) => {
          if (poseRoll < 0.12) {
            // A milk churn
            const metal = lerpColor(toned(look, blue, 0.72), look.pale, 0.3);
            spot.blob(metal, [[-0.42, 0.8], [-0.44, 0.0], [-0.2, -0.36], [0.2, -0.36], [0.44, 0.0], [0.42, 0.8]], 0.12);
            spot.box(metal, -0.3, -0.62, 0.6, 0.24, 0.08, 0.12);
            spot.line(light(look, metal, 0.6), 0.1, [-0.2, 0.1], [-0.2, 0.6]);
          } else if (poseRoll < 0.2) {
            // Earth from a mole, who looks out
            const soil = deep(look, wood, 0.3);
            spot.blob(soil, [[-0.95, 0.75], [-0.6, 0.2], [-0.2, 0.0], [0.25, 0.02], [0.65, 0.25], [0.95, 0.75], [0, 0.85]], 0.1);
            spot.blob(toned(look, blue, 0.26), [[-0.32, 0.25], [-0.26, -0.3], [0.05, -0.5], [0.34, -0.25], [0.36, 0.25]], 0.1);
            spot.disc(pink, 0.2, -0.3, 0.12);
            spot.disc(look.pale, -0.02, -0.22, 0.06);
            spot.dots(light(look, soil, 0.25), 0.07, [[-0.6, 0.5], [0.1, 0.45], [0.6, 0.55], [-0.2, 0.65]]);
          } else if (poseRoll < 0.5) {
            // A butterfly
            const wing = petal;
            for (const side of [-1, 1]) {
              spot.blob(wing, [[0, 0], [side * 0.3, -0.6], [side * 0.85, -0.55], [side * 0.6, 0.0]], 0.1);
              spot.blob(light(look, wing, 0.3), [[0, 0.05], [side * 0.6, 0.05], [side * 0.55, 0.5], [side * 0.2, 0.45]], 0.1);
            }
            spot.limb(look.ink, [[0, -0.32], [0, 0.4]], [0.07, 0.05], 0);
          } else for (let k = 0; k < 3; k++) {
            const [dx, dy] = polar(0, 0.2, 0.55, k * 2.1 + colorRoll);
            spot.line(blade, 0.1, [dx * 0.4, 0.8], [dx, dy - 0.2]);
            spot.dots(k === 1 ? look.pale : petal, 0.19, Array.from({ length: 6 }, (_, i) => polar(dx, dy - 0.3, 0.27, i * 1.047)));
            spot.disc(k !== 1 && petal === gold ? look.ink : gold, dx, dy - 0.3, 0.14);
          }
        }, poseRoll >= 0.2 && poseRoll < 0.5 ? colorRoll - 0.5 : 0) });
        continue;
      }
      if (tier > 0 && there > herd + 0.12) continue;
      const pose = tier === 0 || poseRoll < 0.6 ? POSES[(startPose + step * 5) % POSES.length] : pick(POSES, poseRoll);
      const hide = hidesOf(Math.floor(colorRoll * lands.length * 7) + step, seedRoll, tint);
      const size = r * 1.56;
      const low = pose === leap ? 0.62 : 0.56;
      things.push({ x, y, foot: y + size * low, reach: size, draw: () => {
        pen.disc(withAlpha(deep(look, blade, 0.5), 0.36), x, y + size * (low - 0.005), size * (pose === front || pose === behind ? 0.36 : 0.56), size * 0.065);
        pen.at(x, y, size, (cow) => pose(cow, hide, { gold, petal, post: wood }), 0, mirrorRoll < 0.5, 0.017);
      } });
    }

    // ── The surveyor beside the largest cow
    const warm = hasWarmth(fgColors) && !single;
    const tones = [0.95, 0.66, 0.8].map((by) => lerpColor(look.ink, look.pale, by));
    const [who, coatRoll] = rolls(heroRand, 2);
    const skin = pick(warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86'] : tones, who);
    const coat = distinct(skin, [pick(lands, coatRoll), ...lands, look.ink]);
    const trousers = distinct(coat, [toned(look, blue, 0.3), look.ink, look.pale]);
    const [gx, gy] = [(guide.x - width / 2) / unit, (guide.y - height / 2) / unit];
    things.push({ x: gx, y: gy, foot: gy + 0.13, reach: 0.2, draw: () => {
      pen.disc(withAlpha(deep(look, blade, 0.5), 0.36), gx, gy + 0.13, 0.13, 0.02);
      pen.at(gx, gy + 0.13, 0.27, (person) => drawSurveyor(person, { coat, trousers, hat: distinct(meadow, [gold, look.pale, look.ink]), bag: wood }, skin, deep(look, wood, 0.5), look.pale, gold, wood), 0, heroX < 0.5, 0.022);
    } });

    things.sort((a, b) => a.foot - b.foot);
    for (const { x, y, reach, draw } of things) if (inPicture(x, y, reach)) draw();
    ctx.restore();
  },
};
