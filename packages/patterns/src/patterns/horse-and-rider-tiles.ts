import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'coats', label: 'Coats (how much pattern)', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'direction', label: 'Direction (tilt of the rows)', min: -20, max: 20, step: 1, defaultValue: 0 },
  granularityParam({ min: 0.75 }),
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

/** A pen in the middle of the picture, and half the size of the picture in its units */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

/** Height of one row; the next one is the same outline, mirrored */
const ROW = 0.7;
/** Shift of the mirrored row */
const GLIDE = 0.115;

/** The upper edge of a tile, from one gap behind the tail to the next: rump, rider, neck, ears, nose, throat. Up is negative. */
const TOP: readonly Dot[] = [
  [-0.035, 0.1], [0.0, 0.03], [0.05, -0.045], [0.13, -0.085], [0.22, -0.075], [0.275, -0.085], [0.292, -0.17], [0.288, -0.27], [0.312, -0.345], [0.345, -0.372], [0.322, -0.43], [0.332, -0.5], [0.385, -0.545], [0.44, -0.52],
  [0.462, -0.46], [0.452, -0.4], [0.438, -0.365], [0.47, -0.32], [0.5, -0.235], [0.548, -0.195], [0.56, -0.15], [0.525, -0.105], [0.56, -0.115], [0.615, -0.235], [0.665, -0.335], [0.692, -0.42], [0.722, -0.352], [0.785, -0.29],
  [0.845, -0.215], [0.897, -0.15], [0.893, -0.09], [0.84, -0.082], [0.79, -0.115], [0.768, -0.06], [0.79, 0.0], [0.86, 0.02], [0.92, 0.055], [0.965, 0.1],
];
/** Between two horses of a row: the tail of the right one and the raised foreleg of the left one */
const SIDE: readonly Dot[] = [[-0.035, 0.1], [-0.052, 0.19], [-0.02, 0.27], [-0.045, 0.36], [-0.1, 0.43], [-0.055, 0.5]];

/** A round line through all points */
function rounded(points: readonly Dot[], steps: number): Dot[] {
  const at = (i: number) => points[Math.max(0, Math.min(points.length - 1, i))];
  const out: Dot[] = [];
  for (let i = 0; i < points.length - 1; i++) for (let k = 0; k < steps; k++) {
    const t = k / steps;
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const curve = (n: 0 | 1) => 0.5 * (2 * b[n] + (c[n] - a[n]) * t + (2 * a[n] - 5 * b[n] + 4 * c[n] - d[n]) * t * t + (3 * b[n] - a[n] - 3 * c[n] + d[n]) * t ** 3);
    out.push([curve(0), curve(1)]);
  }
  out.push(points[points.length - 1]);
  return out;
}

/** One closed outline that fills the plane when it is repeated, and mirrored in every other row */
function tileOutline(steps: number): Dot[] {
  const top = rounded(TOP, steps);
  const under = top.map(([x, y]): Dot => [GLIDE - x, y + ROW]);
  // The side ends where the edge below is met
  const goal: Dot = [GLIDE - 0.13, ROW - 0.085];
  const side = rounded([...SIDE, goal], steps);
  const near2 = (goalX: number) => under.reduce((best, p, i) => (Math.hypot(p[0] - goalX, p[1] - goal[1]) < Math.hypot(under[best][0] - goalX, under[best][1] - goal[1]) ? i : best), 0);
  const cut = near2(goal[0]);
  // The lower edge runs from right to left; one period of it lies below this tile
  const lower = [...under.slice(cut).map(([x, y]): Dot => [x + 1, y]), ...under.slice(1, cut + 1)];
  return [...top, ...side.slice(1).map(([x, y]): Dot => [x + 1, y]), ...lower, ...[...side].reverse().slice(1)];
}

type Rider = 'ride' | 'sleep' | 'greet' | 'wrong' | 'turned' | 'lost' | 'proud';
const RIDERS: readonly Rider[] = ['ride', 'turned', 'greet', 'proud', 'sleep', 'ride', 'lost', 'wrong'];

// scheme-mode: semantic — bg decides which way is light, foregrounds for coats, blankets and hats
export const horseAndRiderTiles: PatternGenerator = {
  name: 'horse-and-rider-tiles',
  displayName: 'Horse and Rider Tiles',
  description:
    'Riders to the left and riders to the right fill the plane without a gap, all with one outline: one horse turns its head to us, one rider lost the hat, one sleeps in the saddle, two greet, and one sits the wrong way round.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const coats = getParam(options, paramDefs, 'coats');
    const direction = getParam(options, paramDefs, 'direction');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, brights, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity') / tileSize, 0.6, 74);
    const [slideX, slideY, first, firstCoat] = rolls(forkRand(rand), 4);
    const tileAt = forkPlaces(rand);
    const { pen } = openStage(ctx, options, look, unit, 0.011);
    const angle = (direction * Math.PI) / 180;
    ctx.rotate(angle);
    const inside = pictureTest(options, { unit, angle });
    const reach = Math.hypot(options.width, options.height) / 2 / unit;

    const outline = tileOutline(unit > 160 ? 6 : 3);
    const trace = (c: Ctx) => {
      for (const [i, [x, y]] of outline.entries()) if (i) c.lineTo(x, y); else c.moveTo(x, y);
      c.closePath();
    };
    const lights = single ? [lerpColor(ink, pale, 0.96), lerpColor(ink, pale, 0.86)] : [lerpColor(pale, brights[0], 0.06), ...brights.map((color) => lerpColor(toned(look, color, 0.84), pale, 0.4))];
    const darks = single ? [lerpColor(ink, brights[0], 0.45), lerpColor(ink, brights[0], 0.6)] : brights.map((color) => toned(look, color, night ? 0.3 : 0.34));
    const strong = single ? [lerpColor(ink, pale, 0.5), lerpColor(ink, pale, 0.68)] : brights.map((color) => toned(look, color, 0.56));

    pen.flat(darks[0], -reach, -reach, reach * 2, reach * 2);
    const [offX, offY] = [slideX - 0.5, (slideY - 0.5) * ROW - 0.1];
    const rows = Math.ceil(reach / ROW) + 1;
    for (let row = -rows; row <= rows; row++) {
      const mirrored = wrap(row, 2) === 1;
      const y = offY + row * ROW;
      for (let col = -Math.ceil(reach) - 2; col <= Math.ceil(reach) + 2; col++) {
        const x = offX + (mirrored ? GLIDE + col : col);
        const middle: Dot = [x + (mirrored ? -0.45 : 0.45), y + 0.05];
        if (!inside(middle[0], middle[1], 0.85)) continue;
        const own = tileAt(row, col);
        const [coatRoll, blanketRoll, hatRoll, skinRoll, spotRoll, wearRoll] = rolls(own, 6);
        const band = Math.floor(row / 2);
        const pool = mirrored ? darks : lights;
        const horse = pool[wrap(col + band * 2 + Math.floor(coatRoll * 2 + firstCoat * 7), pool.length)];
        const line = distinct(horse, mirrored ? [pale, ink] : [ink, pale], 120);
        const soft = lerpColor(horse, line, mirrored ? 0.22 : 0.16);
        const bold = distinct(horse, [strong[wrap(col * 2 + band + Math.floor(blanketRoll * 2), strong.length)], ...strong, line], 95);
        const second = distinct(bold, [strong[wrap(col * 2 + band + 3, strong.length)], mirrored ? pale : ink, pale, ink], 95);
        const jacket = distinct(horse, [strong[wrap(col + band * 3 + Math.floor(wearRoll * 3), strong.length)], ...strong, line], 95);
        const skin = distinct(horse, [pick(look.skins, skinRoll), ...look.skins, mirrored ? pale : ink], 40);
        const kind = RIDERS[wrap(col * 3 + band * 5 + (mirrored ? 4 : 0) + Math.floor(first * RIDERS.length), RIDERS.length)];
        pen.at(x, y, 1, (p) => {
          p.form(horse, trace, 0);
          p.clip(trace, () => {
            // Coat of the horse
            const coat = Math.floor(spotRoll * 7);
            if (spotRoll * 7 - coat < coats) {
              if (coat === 0) for (const [a, b, r] of [[0.12, 0.02, 0.05], [0.24, 0.05, 0.035], [0.08, 0.13, 0.03], [0.68, -0.1, 0.045], [0.62, 0.04, 0.035], [0.74, 0.04, 0.025], [0.2, 0.17, 0.028]] as const) p.disc(soft, a, b, r, r * 0.8, a);
              if (coat === 1) for (let k = 0; k < 9; k++) p.limb(soft, [[-0.05 + k * 0.095, -0.3], [-0.02 + k * 0.095, 0], [-0.06 + k * 0.095, 0.3]], [0.006, 0.017, 0.006], 0);
              if (coat === 2) for (let k = 0; k < 24; k++) p.disc(soft, 0.02 + (k % 8) * 0.1 + (Math.floor(k / 8) % 2) * 0.05, -0.06 + Math.floor(k / 8) * 0.1, 0.017);
              if (coat === 3) {
                p.blob(soft, [[-0.05, -0.1], [0.14, -0.12], [0.2, 0.04], [0.1, 0.14], [-0.03, 0.1]], 0);
                p.blob(soft, [[0.6, -0.1], [0.74, -0.1], [0.8, 0.04], [0.66, 0.12]], 0);
              }
              if (coat === 4) for (let k = 0; k < 7; k++) p.arc(soft, 0.012, 0.08 + (k % 4) * 0.2, 0.0 + (k % 2) * 0.07, 0.035, 0.2, 5);
              if (coat === 5) for (let k = 0; k < 12; k++) p.facet(soft, [0.03 + (k % 6) * 0.13, 0.0 + Math.floor(k / 6) * 0.11], [0.06 + (k % 6) * 0.13, -0.04 + Math.floor(k / 6) * 0.11], [0.09 + (k % 6) * 0.13, 0.0 + Math.floor(k / 6) * 0.11], [0.06 + (k % 6) * 0.13, 0.04 + Math.floor(k / 6) * 0.11]);
              if (coat === 6) for (const [a, b] of [[0.03, 0.42], [0.88, 0.12], [0.13, 0.46]] as const) p.disc(soft, a, b, 0.1, 0.13);
            }
            // Mane and tail
            const mane = bold;
            p.poly(mane, [[0.545, -0.09], [0.6, -0.26], [0.655, -0.36], [0.69, -0.36], [0.665, -0.24], [0.635, -0.13], [0.6, -0.05]], 0);
            for (let k = 0; k < 5; k++) p.line(line, 0.007, [0.57 + k * 0.022, -0.15 - k * 0.045], [0.62 + k * 0.014, -0.12 - k * 0.045]);
            p.limb(mane, [[0.02, 0.005], [-0.015, 0.1], [-0.01, 0.2], [-0.02, 0.28]], [0.018, 0.034, 0.045, 0.02], 0);
            for (const q of [-0.012, 0.012]) p.curve(line, 0.006, [[0.01 + q, 0.05], [-0.012 + q, 0.14], [-0.008 + q, 0.24]]);
            // Blanket with one of eight designs
            const blanket = Math.floor(blanketRoll * 8);
            const area: Dot[] = [[0.215, -0.12], [0.57, -0.14], [0.585, 0.02], [0.55, 0.085], [0.25, 0.085], [0.2, 0.03]];
            const cover = (c: Ctx) => {
              for (const [i, [a, b]] of area.entries()) if (i) c.lineTo(a, b); else c.moveTo(a, b);
              c.closePath();
            };
            p.form(bold, cover, 0.008);
            p.clip(cover, () => {
              if (blanket === 0) for (let k = 0; k < 6; k++) p.flat(second, 0.2 + k * 0.07, -0.2, 0.032, 0.4);
              if (blanket === 1) for (let k = 0; k < 8; k++) p.facet(second, [0.2 + k * 0.055, 0.09], [0.228 + k * 0.055, 0.02], [0.255 + k * 0.055, 0.09]);
              if (blanket === 2) for (let k = 0; k < 14; k++) p.disc(second, 0.24 + (k % 7) * 0.052, -0.02 + Math.floor(k / 7) * 0.055, 0.014);
              if (blanket === 3) for (let k = 0; k < 16; k++) if ((k + Math.floor(k / 8)) % 2) p.flat(second, 0.2 + (k % 8) * 0.05, -0.02 + Math.floor(k / 8) * 0.05, 0.05, 0.05);
              if (blanket === 4) p.curve(second, 0.022, Array.from({ length: 10 }, (_, k): Dot => [0.18 + k * 0.045, k % 2 ? 0.0 : 0.05]));
              if (blanket === 5) for (const b of [-0.02, 0.035]) p.line(second, 0.022, [0.1, b], [0.7, b]);
              if (blanket === 6) for (let k = 0; k < 4; k++) {
                const [a, b] = [0.25 + k * 0.095, 0.03];
                for (let n = 0; n < 6; n++) p.disc(second, ...polar(0.02, (n / 6) * TAU, a, b), 0.011);
              }
              if (blanket === 7) for (let k = 0; k < 5; k++) p.facet(second, [0.24 + k * 0.075, 0.03], [0.27 + k * 0.075, -0.01], [0.3 + k * 0.075, 0.03], [0.27 + k * 0.075, 0.07]);
              p.line(second, 0.014, [0.25, 0.077], [0.55, 0.077]);
            });
            // The far legs are a little darker, all four have hooves
            p.blob(soft, [[-0.2, 0.44], [-0.04, 0.36], [0.07, 0.38], [0.1, 0.47], [0.075, 0.58], [0.06, 0.72], [0, 0.78], [-0.2, 0.76]], 0);
            p.curve(line, 0.01, [[0.235, 0.11], [0.255, 0.2], [0.21, 0.3], [0.135, 0.38], [0.092, 0.5], [0.062, 0.68]]);
            p.blob(soft, [[0.45, 0.27], [0.555, 0.2], [0.665, 0.2], [0.68, 0.3], [0.6, 0.72], [0.52, 0.6]], 0);
            p.curve(line, 0.01, [[0.445, 0.275], [0.5, 0.215], [0.57, 0.19], [0.665, 0.2]]);
            p.curve(line, 0.01, [[0.655, 0.0], [0.625, 0.07], [0.64, 0.14], [0.68, 0.17]]);
            p.curve(line, 0.009, [[0.845, 0.27], [0.88, 0.245], [0.93, 0.25]]);
            for (const [a, b] of [[[0.05, 0.71], [0.33, 0.68]], [[-0.08, 0.565], [0.07, 0.6]], [[0.55, 0.52], [0.63, 0.52]], [[0.8, 0.55], [1.02, 0.545]]] as const) {
              const low: Dot[] = [[b[0], b[1] + 0.2], [a[0], a[1] + 0.2]];
              p.facet(line, a, b, ...low);
              p.line(horse, 0.007, [a[0], a[1] + 0.013], [b[0], b[1] + 0.013]);
            }

            // The rider: leg over the blanket, body, arm, head
            const body: Dot[] = [[0.25, -0.05], [0.25, -0.34], [0.36, -0.38], [0.48, -0.36], [0.58, -0.22], [0.58, -0.12], [0.5, -0.12], [0.45, -0.05]];
            p.poly(jacket, body, 0);
            const wear = Math.floor(wearRoll * 5);
            const trim = distinct(jacket, [second, pale, ink], 95);
            if (wear === 0) for (let k = 0; k < 5; k++) p.line(trim, 0.014, [0.24, -0.31 + k * 0.055], [0.47, -0.31 + k * 0.055]);
            if (wear === 1) for (let k = 0; k < 9; k++) p.disc(trim, 0.32 + (k % 3) * 0.05, -0.31 + Math.floor(k / 3) * 0.065, 0.01);
            if (wear === 2) p.line(trim, 0.03, [0.28, -0.13], [0.46, -0.34]);
            if (wear === 3) for (let k = 0; k < 3; k++) p.disc(trim, 0.43 - k * 0.004, -0.31 + k * 0.06, 0.012);
            p.limb(second, [[0.35, -0.09], [0.47, -0.05], [0.47, 0.07], [0.46, 0.12]], [0.05, 0.043, 0.03, 0.026], 0.008);
            p.limb(line, [[0.455, 0.125], [0.51, 0.135]], [0.024, 0.017], 0);
            const back = kind === 'wrong';
            // Arm and hand
            const hand: Dot = kind === 'greet' ? [0.535, -0.195] : [0.53, -0.165];
            p.limb(jacket, [[0.375, -0.29], [0.41, -0.19], [0.485, -0.18]], [0.03, 0.026, 0.02], 0.008);
            p.disc(skin, hand[0], hand[1], 0.026);
            // Head: the outline gives its shape, here come the face and the hat
            p.facet(skin, [0.29, -0.6], [0.5, -0.6], [0.5, -0.38], [0.29, -0.38]);
            const s = back ? -1 : 1;
            const hx = 0.392;
            const hair = distinct(skin, [pick(look.hairs, hatRoll), ink, pale], 60);
            p.facet(hair, [hx - s * 0.16, -0.62], [hx - s * 0.012, -0.62], [hx - s * 0.02, -0.44], [hx - s * 0.05, -0.375], [hx - s * 0.16, -0.36]);
            if (kind === 'lost') for (let k = 0; k < 4; k++) p.line(hair, 0.012, [hx - 0.04 + k * 0.022, -0.51], [hx - 0.03 + k * 0.026, -0.56]);
            else {
              const color = distinct(horse, [bold, second, line], 80);
              const style = Math.floor(hatRoll * 5);
              p.facet(color, [0.28, -0.6], [0.5, -0.6], [0.5, -0.478], [0.28, -0.478]);
              if (style === 0) p.line(trim, 0.018, [0.28, -0.488], [0.5, -0.488]);
              if (style === 1) for (let k = 0; k < 4; k++) p.disc(trim, 0.34 + k * 0.034, -0.5, 0.01);
              if (style === 2) p.facet(trim, [0.36, -0.6], [0.41, -0.6], [0.41, -0.478], [0.36, -0.478]);
              if (style === 3) p.line(trim, 0.012, [0.3, -0.47], [0.44, -0.55]);
              p.line(line, 0.009, [0.28, -0.476], [0.5, -0.476]);
            }
            const dark = distinct(skin, [ink, pale], 95);
            if (kind === 'sleep') p.arc(dark, 0.009, hx + 0.028, -0.452, 0.014, 0.2, Math.PI - 0.2);
            else p.disc(dark, hx + s * 0.03, -0.447, 0.009, 0.012);
            if (kind === 'greet') p.disc(dark, hx + 0.045, -0.408, 0.014, 0.012);
            else p.curve(dark, 0.008, [[hx + s * 0.055, -0.41], [hx + s * 0.038, -0.4], [hx + s * 0.02, -0.41]]);
            p.disc(lerpColor(skin, single ? line : near(look, 8, 0.5), 0.35), hx + s * 0.008, -0.42, 0.012);

            // Head of the horse with bridle
            if (kind === 'turned') {
              // It looks at us
              for (const q of [0.725, 0.795]) {
                p.disc(pale, q, -0.225, 0.019, 0.023);
                p.disc(ink, q + 0.002, -0.22, 0.01, 0.013);
              }
              p.disc(soft, 0.84, -0.13, 0.05, 0.036, 0.5);
              for (const [a, b] of [[0.825, -0.14], [0.862, -0.125]]) p.disc(line, a, b, 0.007);
              p.curve(line, 0.008, [[0.8, -0.108], [0.83, -0.1], [0.865, -0.1]]);
            } else {
              p.disc(mirrored && !single ? pale : line, 0.765, -0.235, 0.016, 0.018);
              if (mirrored && !single) p.disc(ink, 0.768, -0.233, 0.009);
              p.disc(line, 0.872, -0.145, 0.008, 0.011);
              p.curve(line, 0.008, [[0.885, -0.108], [0.855, -0.112], [0.83, -0.128]]);
              p.arc(line, 0.007, 0.742, -0.165, 0.04, -0.4, 1.5);
            }
            p.line(line, 0.007, [0.688, -0.33], [0.7, -0.385]);
            p.line(bold, 0.015, [0.835, -0.24], [0.81, -0.08]);
            p.line(bold, 0.013, [0.73, -0.36], [0.715, -0.14]);
            p.curve(bold, 0.011, [[0.815, -0.135], [0.7, -0.09], [0.6, -0.12], [hand[0], hand[1]]]);
            // Where the parts meet
            p.curve(line, 0.009, [[0.28, -0.09], [0.36, -0.065], [0.42, -0.02]]);
          });
          p.stroke(ink, 0.013, trace);
        }, 0, mirrored);
        if (kind === 'lost') {
          // The hat lies in the next row
          const color = strong[wrap(col, strong.length)];
          pen.at(x + (mirrored ? -0.2 : 0.2), y + 0.3, 0.09, (p) => {
            p.limb(color, [[-0.8, 0.2], [0.8, 0.2]], [0.13, 0.13], 0.12);
            p.box(color, -0.45, -0.5, 0.9, 0.66, 0.2, 0.12);
            p.flat(distinct(color, [pale, ink], 90), -0.4, -0.08, 0.8, 0.18);
          }, mirrored ? 0.35 : -0.35);
        }
      }
    }
    ctx.restore();
  },
};
