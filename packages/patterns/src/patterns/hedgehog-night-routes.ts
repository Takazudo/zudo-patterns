import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gardenScale', label: 'Garden Scale', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'routes', label: 'Routes', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'hedgehogs', label: 'Hedgehogs and Neighbours', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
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
}

/** A hedgehog looking to the right, about 1.3 units long, on y = 0 */
function hedgehog(pen: Pen, spikes: string, face: string, scarf: string, mood: 'walk' | 'happy' | 'ball' = 'walk') {
  const { look } = pen;
  const tip = light(look, spikes, 0.45);
  const crown = (r: number, x: number, y: number, squash: number, from: number, to: number) => pen.form(spikes, (c) => {
    const n = 17;
    for (let i = 0; i <= n * 2; i++) {
      const a = from + (i / (n * 2)) * (to - from);
      const q = i % 2 ? r * 1.17 : r;
      c.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q * squash);
    }
    c.closePath();
  });
  if (mood === 'ball') {
    crown(0.42, 0, -0.38, 0.92, 0, TAU);
    for (let i = 0; i < 14; i++) pen.line(tip, 0.045, polar(0.12 + (i % 3) * 0.1, i * 2.4, 0, -0.38), polar(0.22 + (i % 3) * 0.1, i * 2.4, 0, -0.38));
    pen.ball(face, 0.22, -0.2, 0.17, 0.13);
    pen.disc(look.ink, 0.38, -0.2, 0.055);
    pen.arc(look.ink, 0.035, 0.2, -0.23, 0.045, 0.1, Math.PI - 0.1);
    return;
  }
  for (const x of [-0.3, -0.12, 0.16, 0.34]) pen.ball(deep(look, face, 0.25), x, -0.03, 0.08, 0.055);
  pen.blob(face, [[0.1, -0.44], [0.42, -0.42], [0.66, -0.24], [0.86, -0.2], [0.84, -0.1], [0.5, -0.05], [-0.4, -0.05], [-0.46, -0.16]]);
  crown(0.5, -0.06, -0.14, 1.05, Math.PI * 0.98, TAU + 0.02);
  for (let i = 0; i < 15; i++) {
    const a = Math.PI * (1.08 + (i % 5) * 0.2);
    const q = 0.16 + Math.floor(i / 5) * 0.12 + (i % 2) * 0.03;
    pen.line(tip, 0.045, polar(q, a, -0.06, -0.14), polar(q + 0.09, a, -0.06, -0.14));
  }
  pen.ball(face, 0.38, -0.42, 0.09, 0.1);
  pen.disc(look.ink, 0.87, -0.17, 0.065);
  if (mood === 'happy') pen.arc(look.ink, 0.04, 0.6, -0.22, 0.05, Math.PI + 0.1, TAU - 0.1);
  else pen.disc(look.ink, 0.6, -0.25, 0.045);
  pen.disc(lerpColor(face, look.single ? look.ink : near(look, 5, 0.55), 0.4), 0.52, -0.14, 0.06, 0.04);
  pen.limb(scarf, [[0.32, -0.36], [0.42, -0.2], [0.38, -0.06]], [0.05, 0.055, 0.05]);
}

/** A cat from above, half asleep */
function nightCat(pen: Pen, fur: string, mark: string) {
  const { look } = pen;
  const line = distinct(fur, [look.ink, look.pale], 80);
  pen.limb(fur, [[-0.42, -0.12], [-0.62, -0.02], [-0.5, 0.1], [-0.2, 0.08]], [0.07, 0.07, 0.065, 0.055]);
  pen.blob(fur, [[-0.5, 0], [-0.46, -0.32], [-0.1, -0.44], [0.26, -0.3], [0.34, 0], [0, 0.07]]);
  for (const k of [0, 1, 2]) pen.curve(mark, 0.05, [[-0.32 + k * 0.15, -0.38], [-0.26 + k * 0.15, -0.28], [-0.28 + k * 0.15, -0.18]]);
  for (const s of [-1, 1]) pen.poly(fur, [[0.3 + s * 0.05, -0.4], [0.3 + s * 0.22, -0.58], [0.3 + s * 0.23, -0.28]]);
  pen.ball(fur, 0.3, -0.24, 0.25, 0.21);
  for (const s of [-1, 1]) {
    pen.ball(near(look, 52, 0.8), 0.31 + s * 0.1, -0.26, 0.06, 0.045, 0, 0.02);
    pen.disc(look.ink, 0.31 + s * 0.1, -0.26, 0.017, 0.042);
  }
  pen.disc(near(look, 6, 0.6), 0.31, -0.17, 0.032, 0.022);
  pen.arc(line, 0.02, 0.31, -0.165, 0.055, 0.5, 2.6);
}

const GARDENS = ['bowl', 'aunt', 'lamp', 'pond', 'snail', 'bed', 'circle', 'laundry', 'house', 'greens'] as const;
const ACROSS = 1.34;
const DOWN = 1.04;

// scheme-mode: semantic — lawns toned dark from the palette, foregrounds for routes, roofs and flowers
export const hedgehogNightRoutes: PatternGenerator = {
  name: 'hedgehog-night-routes',
  displayName: 'Hedgehog Night Routes',
  description:
    'What the hedgehogs do at night, drawn as a map of the gardens: one dotted way goes three times round the bowl of the cat, one visits an aunt, holes in the hedges are the main road, there is a meeting under the lamp, one path ends at a snail, and one is a circle for fun.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const gardenScale = getParam(options, paramDefs, 'gardenScale');
    const routes = getParam(options, paramDefs, 'routes');
    const hedgehogs = getParam(options, paramDefs, 'hedgehogs');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.42, 142) * gardenScale;
    const seed = rolls(forkRand(rand), 9);
    const placeAt = forkPlaces(rand);
    const holeAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.01);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(seed[0] - 0.5) * ACROSS, (seed[1] - 0.5) * DOWN];
    const white = lerpColor(pale, '#ffffff', 0.4);
    const paints = single ? [0.66, 0.9, 0.5].map((level) => toned(look, brights[0], level)) : brights.map((color) => toned(look, color, 0.62));
    const vivid = single ? [0.96, 0.7].map((level) => toned(look, brights[0], level)) : brights.map((color) => toned(look, color, 0.76));
    const grass = single ? brights[0] : near(look, 145, 0.4);
    const blue = near(look, 220, 0.3);
    // Darker on dark palettes, dusk on light ones
    const lawns = [0.34, 0.4, 0.3].map((level) => lerpColor(toned(look, grass, level - (night ? 0.06 : 0)), toned(look, blue, level - 0.06), 0.34));
    const hedge = lerpColor(toned(look, grass, night ? 0.16 : 0.2), toned(look, blue, 0.14), 0.3);
    const leaf = lerpColor(hedge, lawns[1], 0.55);
    const lamp = single ? toned(look, brights[0], 0.95) : near(look, 48, 0.86);
    const path = lerpColor(lawns[1], pale, 0.42);
    const wood = single ? toned(look, brights[0], 0.56) : lerpColor(near(look, 28, 0.5), lawns[0], 0.15);
    const water = single ? toned(look, brights[0], 0.55) : lerpColor(near(look, 205, 0.6), lawns[0], 0.1);
    const spikes = single ? toned(look, brights[0], 0.3) : lerpColor(near(look, 24, 0.3), ink, 0.15);
    const muzzle = single ? toned(look, brights[0], 0.92) : near(look, 32, 0.84);
    const gardenShift = Math.floor(seed[2] * GARDENS.length);
    const [order, stride] = [pick([1, 3, 7, 9], seed[3]), pick([2, 3, 4, 6, 7], seed[4])];
    const tint = Math.floor(seed[5] * paints.length);

    const gate = (row: number, col: number, side: 0 | 1) => rolls(holeAt(row, col, side), 2)[0];
    /** Corner of a garden */
    const corner = (row: number, col: number): Dot => [offX + col * ACROSS, offY + row * DOWN];
    /** The hole in the hedge on the left, and in the one above */
    const westHole = (row: number, col: number): Dot => [corner(row, col)[0], corner(row, col)[1] + DOWN * (0.36 + gate(row, col, 0) * 0.32)];
    const northHole = (row: number, col: number): Dot => [corner(row, col)[0] + ACROSS * (0.3 + gate(row, col, 1) * 0.4), corner(row, col)[1]];
    const rows = [Math.floor((-halfY - offY) / DOWN) - 1, Math.ceil((halfY - offY) / DOWN) + 1] as const;
    const cols = [Math.floor((-halfX - offX) / ACROSS) - 1, Math.ceil((halfX - offX) / ACROSS) + 1] as const;
    const each = (draw: (row: number, col: number, x: number, y: number, own: number[], kind: (typeof GARDENS)[number]) => void) => {
      for (let row = rows[0]; row <= rows[1]; row++) for (let col = cols[0]; col <= cols[1]; col++) {
        const [x, y] = corner(row, col);
        if (x > halfX + 0.4 || x + ACROSS + 0.4 < -halfX || y > halfY + 0.5 || y + DOWN + 0.4 < -halfY) continue;
        draw(row, col, x, y, rolls(placeAt(row, col), 22), GARDENS[wrap(col * order + row * stride + gardenShift, GARDENS.length)]);
      }
    };

    // ── Lawns with mown stripes, beds, pools, sheds
    each((row, col, x, y, own, kind) => {
      const lawn = lawns[wrap(col + row * 2, 3)];
      pen.flat(lawn, x - 0.01, y - 0.01, ACROSS + 0.02, DOWN + 0.02);
      const flat = own[0] < 0.5;
      const mown = lerpColor(lawn, pale, 0.06);
      for (let k = 0; k < 5; k++) if (flat) pen.flat(mown, x + ((k * 2) / 10) * ACROSS, y, ACROSS / 10, DOWN);
      else pen.flat(mown, x, y + ((k * 2) / 10) * DOWN, ACROSS, DOWN / 10);
      const flowers = (cx: number, cy: number, w: number, h: number, n: number) => {
        pen.box(lerpColor(wood, ink, 0.45), cx - w / 2, cy - h / 2, w, h, 0.05);
        for (let k = 0; k < n; k++) {
          const [fx, fy] = [cx - w / 2 + 0.05 + ((k + 0.5) / n) * (w - 0.1), cy + (k % 2 ? 0.25 : -0.25) * h];
          pen.disc(leaf, fx, fy, 0.045, 0.035);
          for (let j = 0; j < 5; j++) pen.disc(vivid[wrap(k + col + tint, vivid.length)], ...polar(0.022, j * 1.257, fx, fy), 0.015);
          pen.disc(lamp, fx, fy, 0.011);
        }
      };
      if (kind === 'house' || kind === 'aunt') {
        // A roof from above with lit windows that throw light on the lawn
        const [w, h] = kind === 'house' ? [0.62, 0.42] : [0.34, 0.27];
        const [hx, hy] = [x + ACROSS * 0.5 - w / 2, y + 0.12];
        const roof = paints[wrap(col + row + tint, paints.length)];
        for (const k of kind === 'house' ? [0.2, 0.68] : [0.5]) pen.facet(withAlpha(lamp, 0.36), [hx + w * k - 0.06, hy + h], [hx + w * k + 0.06, hy + h], [hx + w * k + 0.15, hy + h + 0.26], [hx + w * k - 0.15, hy + h + 0.26]);
        pen.flat(withAlpha(ink, 0.4), hx + 0.03, hy + 0.04, w, h, 0.01);
        const half = hy + h * 0.44;
        pen.poly(deep(look, roof, 0.16), [[hx, hy], [hx + w, hy], [hx + w - h * 0.4, half], [hx + h * 0.4, half]]);
        pen.poly(roof, [[hx, hy + h], [hx + w, hy + h], [hx + w - h * 0.4, half], [hx + h * 0.4, half]]);
        pen.poly(deep(look, roof, 0.36), [[hx, hy], [hx, hy + h], [hx + h * 0.4, half]]);
        pen.poly(deep(look, roof, 0.3), [[hx + w, hy], [hx + w, hy + h], [hx + w - h * 0.4, half]]);
        for (const k of [1, 2, 3]) pen.line(deep(look, roof, 0.3), 0.009, [hx + h * 0.4 * (1 - k / 4), half + (h - (half - hy)) * (k / 4)], [hx + w - h * 0.4 * (1 - k / 4), half + (h - (half - hy)) * (k / 4)]);
        for (const k of kind === 'house' ? [0.2, 0.68] : [0.5]) pen.box(lamp, hx + w * k - 0.055, hy + h * 0.68, 0.11, 0.085, 0.01);
        pen.box(lerpColor(wood, ink, 0.2), hx + w * 0.74, hy + h * 0.16, 0.07, 0.07);
      } else if (kind === 'pond') {
        const pond: Dot[] = Array.from({ length: 8 }, (_, k) => polar(1, k * 0.785, 0, 0)).map(([a, b], k) => [x + ACROSS * 0.5 + a * (0.36 + own[2 + k] * 0.08), y + 0.36 + b * (0.2 + own[3 + k] * 0.05)]);
        pen.blob(path, pond.map(([a, b]): Dot => [x + ACROSS * 0.5 + (a - x - ACROSS * 0.5) * 1.12, y + 0.36 + (b - y - 0.36) * 1.18]), 0.006);
        pen.blob(water, pond);
        for (const k of [0, 1]) pen.arc(light(look, water, 0.4), 0.01, x + ACROSS * 0.55, y + 0.36, 0.06 + k * 0.05, 0.3, 2.4);
        pen.disc(withAlpha(white, 0.9), x + ACROSS * 0.36, y + 0.3, 0.05);
        for (const [dx, dy] of [[0.18, -0.06], [0.22, 0.07], [-0.12, 0.1]]) {
          pen.ball(light(look, grass, 0.25), x + ACROSS * 0.5 + dx, y + 0.36 + dy, 0.06, 0.042);
          pen.disc(vivid[wrap(col, vivid.length)], x + ACROSS * 0.5 + dx, y + 0.35 + dy, 0.022);
        }
      } else if (kind === 'bed' || kind === 'greens') for (const k of [0, 1, 2]) {
        if (kind === 'bed') flowers(x + ACROSS * 0.5, y + 0.16 + k * 0.16, 0.86 - k * 0.12, 0.11, 8 - k);
        else {
          pen.box(lerpColor(wood, ink, 0.45), x + 0.2, y + 0.11 + k * 0.17, 0.94, 0.12, 0.02);
          for (let j = 0; j < 7; j++) {
            const [cx, cy] = [x + 0.27 + j * 0.133, y + 0.17 + k * 0.17];
            const tone = k === 1 ? near(look, 24, 0.6) : light(look, grass, 0.3);
            pen.ball(tone, cx, cy, 0.05, 0.046, 0, 0.008);
            if (k === 1) pen.disc(light(look, grass, 0.3), cx, cy - 0.03, 0.018);
            else pen.arc(deep(look, tone, 0.35), 0.009, cx, cy, 0.024, j, j + 4);
          }
        }
      } else if (kind === 'laundry') {
        const [ax, bx, ly] = [x + 0.2, x + ACROSS - 0.2, y + 0.28];
        for (const px of [ax, bx]) pen.ball(wood, px, ly, 0.03);
        pen.line(white, 0.011, [ax, ly], [bx, ly]);
        for (let k = 0; k < 5; k++) {
          const cloth = [white, ...vivid][wrap(k + col, vivid.length + 1)];
          pen.poly(cloth, [[ax + 0.08 + k * 0.165, ly - 0.02], [ax + 0.2 + k * 0.165, ly - 0.02], [ax + 0.215 + k * 0.165, ly + 0.15], [ax + 0.09 + k * 0.165, ly + 0.15]]);
          if (k % 2) for (const j of [0, 1]) pen.line(paints[wrap(k + col + 1, paints.length)], 0.018, [ax + 0.1 + k * 0.165, ly + 0.03 + j * 0.06], [ax + 0.2 + k * 0.165, ly + 0.03 + j * 0.06]);
        }
      } else if (kind === 'lamp') {
        for (const [r, a] of [[0.46, 0.2], [0.35, 0.26], [0.23, 0.36]] as const) pen.disc(withAlpha(lamp, a), x + ACROSS * 0.5, y + 0.45, r, r * 0.86);
        pen.box(wood, x + 0.16, y + 0.12, 0.3, 0.09, 0.02);
        pen.line(deep(look, wood, 0.4), 0.01, [x + 0.18, y + 0.165], [x + 0.44, y + 0.165]);
      } else flowers(x + ACROSS * 0.5, y + 0.15, 0.7, 0.12, 6);
      // Bushes in a corner
      for (const k of [0, 1]) if (own[12 + k] < 0.6) {
        const [bx, by] = [x + (k ? ACROSS - 0.17 : 0.17), y + DOWN - 0.17];
        pen.disc(withAlpha(ink, 0.3), bx + 0.02, by + 0.03, 0.1, 0.09);
        for (let j = 0; j < 6; j++) pen.ball(leaf, ...polar(0.055, j * 1.047, bx, by), 0.048, 0.048, 0, 0.007);
        pen.ball(light(look, leaf, 0.16), bx, by, 0.05, 0.05, 0, 0);
      }
    });

    // ── Hedges with holes, the main road of the night
    const wideHole = 0.12;
    const row = (a: Dot, b: Dot) => {
      const far = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const n = Math.max(1, Math.round(far / 0.075));
      pen.limb(withAlpha(ink, 0.3), [[a[0] + 0.02, a[1] + 0.035], [b[0] + 0.02, b[1] + 0.035]], [0.055, 0.055], 0);
      pen.limb(hedge, [a, b], [0.052, 0.052], 0.012);
      for (let i = 0; i <= n; i++) {
        const [px, py] = between(a, b, i / n);
        pen.disc(i % 2 ? leaf : lerpColor(leaf, pale, 0.12), px + (i % 2 ? 0.014 : -0.014), py + (i % 3 ? -0.016 : 0.012), 0.034, 0.028);
      }
    };
    each((r, c, x, y) => {
      const west = westHole(r, c);
      const north = northHole(r, c);
      row([x, y], [x, west[1] - wideHole]);
      row([x, west[1] + wideHole], [x, y + DOWN]);
      row([x, y], [north[0] - wideHole, y]);
      row([north[0] + wideHole, y], [x + ACROSS, y]);
    });

    // ── The routes, first the ones to the south and then the ones to the east
    const dotted = (points: readonly Dot[], color: string) => {
      const long: number[] = [0];
      const fineLine = sampleLimb(points, [0], 9);
      for (let i = 1; i < fineLine.length; i++) long.push(long[i - 1] + Math.hypot(fineLine[i][0] - fineLine[i - 1][0], fineLine[i][1] - fineLine[i - 1][1]));
      const total = long[long.length - 1];
      const n = Math.max(2, Math.round(total / 0.056));
      const spots: Dot[] = [];
      for (let k = 0, i = 1; k < n; k++) {
        const want = (k / n) * total;
        while (i < long.length - 1 && long[i] < want) i++;
        spots.push(between([fineLine[i - 1][0], fineLine[i - 1][1]], [fineLine[i][0], fineLine[i][1]], (want - long[i - 1]) / Math.max(1e-6, long[i] - long[i - 1])));
      }
      for (const [tone, r2] of [[lerpColor(hedge, ink, 0.4), 0.026], [color, 0.018]] as const) {
        ctx.fillStyle = tone;
        ctx.beginPath();
        for (const [px, py] of spots) {
          ctx.moveTo(px + r2, py);
          ctx.arc(px, py, r2, 0, TAU);
        }
        ctx.fill();
      }
    };
    const shown = vivid.filter((color) => contrastRatio(color, lawns[1]) > 1.7);
    const inks = shown.length > 0 ? [...shown, white] : [white, lamp];
    const eastInk = (r: number) => inks[wrap(r * 2 + tint, inks.length)];
    const southInk = (c: number) => inks[wrap(c * 2 + tint + 1, inks.length)];
    const middle = (x: number, y: number): Dot => [x + ACROSS * 0.5, y + 0.72];
    each((r, c, x, y, own, kind) => {
      if (own[14] > routes) return;
      const [a, b] = [northHole(r, c), northHole(r + 1, c)];
      const edge = kind === 'pond' || kind === 'house' ? 0.12 : 0.2;
      const side = own[15] < 0.5 ? edge : ACROSS - edge;
      dotted([a, [a[0], a[1] + 0.09], [x + side, y + 0.36], [x + side, y + 0.62], [b[0], b[1] - 0.1], b], southInk(c));
    });
    each((r, c, x, y, own, kind) => {
      if (own[16] > routes + 0.08) return;
      const [a, b] = [westHole(r, c), westHole(r, c + 1)];
      const [mx, my] = middle(x, y);
      const start: Dot[] = [a, [a[0] + 0.12, a[1]]];
      const end: Dot[] = [[b[0] - 0.12, b[1]], b];
      const turn = (times: number, rx: number, ry: number, grow = 0): Dot[] => Array.from({ length: times * 8 + 1 }, (_, i): Dot => {
        const q = 1 + (i / 8) * grow;
        return [mx - Math.cos((i / 8) * TAU) * rx * q, my + Math.sin((i / 8) * TAU) * ry * q];
      });
      if (kind === 'bowl') dotted([...start, ...turn(3, 0.14, 0.1, 0.27), ...end], eastInk(r));
      else if (kind === 'circle') dotted([...start, ...turn(1, 0.27, 0.19), [mx + 0.1, my + 0.23], ...end], eastInk(r));
      else if (kind === 'snail') {
        dotted([...start, [mx - 0.25, my + 0.06], [mx - 0.02, my + 0.02]], eastInk(r));
        dotted([[mx + 0.2, my - 0.04], ...end], eastInk(r));
      } else dotted([...start, [mx - 0.26, my - 0.05], [mx, my + 0.1], [mx + 0.26, my - 0.04], ...end], eastInk(r));
    });

    // ── Who is on the way
    each((r, c, x, y, own, kind) => {
      const [mx, my] = middle(x, y);
      const hog = (hx: number, hy: number, size: number, mirror: boolean, k: number, mood: 'walk' | 'happy' | 'ball' = 'walk') => pen.at(hx, hy, size, (p) => {
        p.disc(withAlpha(ink, 0.35), 0.06, 0, 0.62, 0.1);
        hedgehog(p, spikes, muzzle, inks[wrap(k + r + c, inks.length)], mood);
      }, 0, mirror, 0.045);
      const lively = own[17] < hedgehogs;
      const S = 0.25;
      if (kind === 'bowl') {
        pen.ball(paints[wrap(c + tint, paints.length)], mx, my + 0.02, 0.09, 0.055);
        pen.ball(white, mx, my, 0.066, 0.034);
        if (lively) pen.at(x + ACROSS * 0.72, y + 0.44, 0.3, (p) => nightCat(p, lerpColor(ink, pale, 0.2), lerpColor(ink, pale, 0.4)), 0, true, 0.045);
        hog(mx - 0.24, my + 0.11, S, false, 0, 'happy');
      } else if (kind === 'aunt') {
        hog(mx - 0.18, my + 0.08, S, false, 0, 'happy');
        hog(mx + 0.2, my + 0.08, S * 1.1, true, 1, 'happy');
        // A cake for the visit
        pen.box(white, mx - 0.035, my + 0.03, 0.08, 0.05, 0.01);
        pen.ball(near(look, 4, 0.55), mx + 0.005, my + 0.02, 0.015);
      } else if (kind === 'lamp') {
        for (const [k, [dx, dy, flip]] of ([[-0.3, -0.18, 0], [0.32, -0.16, 1], [-0.24, 0.06, 0], [0.25, 0.08, 1]] as const).entries()) if (k < 2 || lively) hog(mx + dx, my + dy, S * 0.92, flip === 1, k, k % 2 ? 'happy' : 'walk');
        pen.limb(lerpColor(ink, pale, 0.25), [[mx, my - 0.02], [mx, my - 0.42]], [0.014, 0.012]);
        pen.ball(lerpColor(ink, pale, 0.25), mx, my - 0.02, 0.05, 0.025);
        pen.ball(lamp, mx, my - 0.46, 0.062);
        pen.poly(lerpColor(ink, pale, 0.25), [[mx - 0.08, my - 0.49], [mx, my - 0.56], [mx + 0.08, my - 0.49]]);
      } else if (kind === 'snail') {
        pen.at(mx + 0.1, my + 0.06, 0.17, (p) => {
          p.blob(muzzle, [[-0.5, 0], [-0.3, -0.14], [0.3, -0.12], [0.42, -0.42], [0.6, -0.4], [0.6, -0.1], [0.4, 0.02]]);
          p.ball(vivid[wrap(c, vivid.length)], -0.05, -0.32, 0.32);
          p.curve(ink, 0.05, Array.from({ length: 17 }, (_, i) => polar(0.03 + i * 0.015, i * 0.7, -0.05, -0.32)));
          for (const k of [0.46, 0.58]) p.line(muzzle, 0.05, [k, -0.4], [k + 0.06, -0.62]);
        }, 0, true, 0.06);
        hog(mx - 0.2, my + 0.09, S, false, 0, 'happy');
      } else if (kind === 'pond') {
        if (lively) for (const [dx, dy, flip] of [[0.42, 0.02, true], [-0.4, 0.12, false]] as const) pen.at(x + ACROSS * 0.5 + dx, y + 0.42 + dy, 0.12, (p) => {
          // Frogs
          const green = light(look, grass, 0.35);
          for (const s of [-1, 1]) p.limb(green, [[s * 0.3, -0.1], [s * 0.6, -0.3], [s * 0.55, 0]], [0.13, 0.11, 0.08]);
          p.ball(green, 0, -0.28, 0.42, 0.32);
          for (const s of [-1, 1]) {
            p.ball(green, s * 0.22, -0.58, 0.15);
            p.disc(ink, s * 0.22, -0.6, 0.07);
          }
          p.arc(ink, 0.05, 0, -0.36, 0.2, 0.3, 2.84);
        }, 0, flip, 0.08);
        hog(mx, my + 0.13, S, own[18] < 0.5, 0);
      } else if (kind === 'circle') {
        hog(mx - 0.02, my + 0.25, S, false, 0, 'happy');
        if (lively) hog(mx + 0.02, my + 0.05, S * 0.8, false, 1, 'ball');
      } else if (kind === 'laundry') {
        hog(mx - 0.05, my + 0.13, S, own[18] < 0.5, 0);
        if (lively) pen.at(mx - 0.32, y + 0.62, 0.26, (p) => nightCat(p, white, near(look, 28, 0.6)), 0, false, 0.05);
      } else if (kind === 'bed') {
        hog(mx + 0.05, my + 0.13, S, own[18] < 0.5, 0);
        if (lively) for (const k of [0, 1, 2]) hog(mx + (own[18] < 0.5 ? 0.3 : -0.2) + (own[18] < 0.5 ? 0.13 : -0.13) * k, my + 0.12, S * 0.46, own[18] < 0.5, k + 1);
      } else {
        hog(mx - 0.1, my + 0.12, S, own[18] < 0.5, 0);
        if (lively) hog(mx + 0.32, my + 0.02, S * 0.85, true, 2, own[19] < 0.4 ? 'ball' : 'happy');
      }
      // Somebody looks through the hole
      if (own[20] < hedgehogs * 0.4) {
        const [hx, hy] = westHole(r, c);
        hog(hx, hy + 0.06, S * 0.9, own[21] < 0.5, 3);
      }
    });
    ctx.restore();
  },
};
