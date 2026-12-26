import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ballSize', label: 'Ball Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'rolling', label: 'Rolling (open to round)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'desert', label: 'Desert (cactus and stones)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const nth = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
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
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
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
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span, 0, 1);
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

// ── Armadillos ─────────
// One unit is the diameter of a round one. Everybody stands on y = 0 and looks to the right.

interface Coat {
  /** Shields on the shoulders and the hips */
  shield: string;
  /** What is painted on them */
  mark: string;
  bands: readonly [string, string];
  skin: string;
  line: string;
  /** Pattern of the shields, 0 to 4 */
  kind: number;
}

type Eyes = 'open' | 'shut' | 'love' | 'dizzy';

interface Pose {
  /** 0 walks, 1 is a ball */
  curl: number;
  /** Turn of a ball */
  spin?: number;
  eyes?: Eyes;
  /** Lies on its back */
  flipped?: boolean;
  /** On the head: origin on the brow, looking right */
  wear?: (pen: Pen) => void;
}

interface Shell {
  r: number;
  /** Half of the angle that the shell covers */
  half: number;
  depth: number;
  /** Height of its centre above the ground */
  up: number;
}

function shellOf(curl: number): Shell {
  const half = mix(1.22, 2.95, curl);
  const r = (2.75 - curl * 0.02) / (2 * half) * mix(0.86, 1.07, curl);
  const ends = -Math.cos(half) * r + mix(0.2, 0.02, curl);
  return { r, half, depth: mix(0.5, 0.9, curl), up: mix(ends, r, clamp((curl - 0.5) * 2, 0, 1)) };
}

/** A place on the shell: `u` from the head (0) to the tail (1), `v` from the rim inwards */
const onShell = ({ r, half, depth }: Shell, u: number, v: number): Dot => polar(r * (1 - v * depth), -Math.PI / 2 + half * (1 - 2 * u));

/** A piece of armour between two places along the shell */
function traceBand(c: Ctx, shell: Shell, from: number, to: number, inner = 1, bulge = 0) {
  const { r, half, depth } = shell;
  const [a, b] = [-Math.PI / 2 + half * (1 - 2 * from), -Math.PI / 2 + half * (1 - 2 * to)];
  const core = r * (1 - inner * depth);
  // The seams bend more and more towards the middle of a ball
  const swirl = clamp((half - 1.3) / 1.6, 0, 1) * 0.62;
  c.arc(0, 0, r * (1 + bulge), a, b, true);
  c.quadraticCurveTo(...polar(mix(r, core, 0.45), b - swirl), ...polar(core, b));
  c.arc(0, 0, core, b, a);
  c.quadraticCurveTo(...polar(mix(r, core, 0.45), a - swirl), ...polar(r * (1 + bulge), a));
  c.closePath();
}

function shieldMarks(pen: Pen, shell: Shell, { mark, kind }: Coat, from: number, to: number, hip: boolean) {
  if (pen.pixel < 40) return;
  const at = (s: number, v: number) => onShell(shell, mix(from, to, s), v);
  const size = shell.r * 0.075;
  if (kind === 0) for (const [s, v] of [[0.2, 0.16], [0.5, 0.16], [0.8, 0.16], [0.35, 0.36], [0.66, 0.36], [0.5, 0.56]]) pen.disc(mark, ...at(s, v), size * (1.15 - v * 0.6));
  else if (kind === 1) for (const v of [0.15, 0.34, 0.53]) pen.curve(mark, size * 0.85, [0.08, 0.29, 0.5, 0.71, 0.92].map((s, i) => at(s, v + (i % 2 ? 0.05 : -0.05))));
  else if (kind === 2) for (const [s, v] of [[0.26, 0.2], [0.74, 0.2], [0.5, 0.42]]) {
    pen.facet(mark, at(s - 0.17, v), at(s, v - 0.12), at(s + 0.17, v), at(s, v + 0.12));
    pen.disc(pen.look.ink, ...at(s, v), size * 0.4);
  } else if (kind === 3) for (const v of [0.13, 0.33, 0.53]) for (const s of [0.18, 0.5, 0.82]) pen.arc(mark, size * 0.75, ...at(s, v), size, 0.15 * Math.PI, 0.85 * Math.PI);
  else for (let i = 0; i < 4; i++) pen.curve(mark, size * 0.9, [at(0.14 + i * 0.24, 0.08), at(0.14 + i * 0.24 + (hip ? 0.06 : -0.06), 0.3), at(0.14 + i * 0.24, 0.56)]);
}

function drawEye(pen: Pen, coat: Coat, x: number, y: number, eyes: Eyes) {
  const { look } = pen;
  if (eyes === 'shut') pen.arc(coat.line, 0.02, x, y - 0.012, 0.03, 0.1 * Math.PI, 0.9 * Math.PI);
  else if (eyes === 'dizzy') pen.curve(coat.line, 0.012, [[x, y], [x + 0.014, y - 0.012], [x - 0.004, y - 0.026], [x - 0.026, y - 0.004], [x - 0.008, y + 0.026], [x + 0.032, y + 0.012]]);
  else {
    pen.disc(look.pale, x, y, 0.042);
    pen.disc(look.ink, x + 0.012, y + 0.004, 0.024);
    pen.disc(look.pale, x + 0.018, y - 0.006, 0.008);
  }
}

/** The head points to the right from its neck at the origin */
function drawHead(pen: Pen, coat: Coat, eyes: Eyes, wear?: (pen: Pen) => void) {
  const { skin, shield, line } = coat;
  const { look } = pen;
  pen.blob(deep(look, skin, 0.18), [[0.05, -0.1], [-0.02, -0.26], [0.05, -0.33], [0.12, -0.24], [0.13, -0.1]]);
  pen.blob(skin, [[-0.08, -0.13], [0.12, -0.15], [0.3, -0.07], [0.45, 0.01], [0.47, 0.06], [0.4, 0.085], [0.2, 0.11], [-0.06, 0.13]]);
  pen.blob(shield, [[-0.02, -0.16], [0.13, -0.17], [0.28, -0.09], [0.2, -0.07], [0.02, -0.07]]);
  pen.blob(skin, [[0.12, -0.12], [0.08, -0.29], [0.17, -0.35], [0.23, -0.26], [0.2, -0.13]]);
  pen.disc(line, 0.46, 0.035, 0.034, 0.03);
  drawEye(pen, coat, 0.21, -0.01, eyes);
  pen.disc(near(look, 6, 0.6), 0.14, 0.055, 0.035, 0.024);
  pen.curve(line, 0.014, [[0.42, 0.07], [0.33, 0.08], [0.27, 0.05]]);
  if (wear) pen.at(0.16, -0.13, 1, wear);
}

function paw(pen: Pen, coat: Coat, x: number, y: number, from: Dot, tone: string) {
  pen.limb(tone, [from, [x, y - 0.03]], [0.08, 0.055]);
  for (const k of [0, 1, 2]) pen.line(coat.line, 0.022, [x + 0.01 + k * 0.034, y - 0.035], [x + 0.032 + k * 0.034, y]);
}

function armadillo(pen: Pen, coat: Coat, { curl, spin = 0, eyes = 'open', flipped = false, wear }: Pose) {
  const { look } = pen;
  const { shield, bands, skin, line } = coat;
  const shell = shellOf(curl);
  const { r, half, depth, up } = shell;
  const far = deep(look, skin, 0.24);
  pen.at(0, flipped ? -r * 0.99 : -up, 1, (p) => {
    const ends = [onShell(shell, 0, 0.55), onShell(shell, 1, 0.55)];
    const heading = Math.atan2(Math.cos(-Math.PI / 2 + half), -Math.sin(-Math.PI / 2 + half)) - (1 - curl) * 0.95;
    const round = curl > 0.93;
    if (!round) {
      // Tail
      const back = Math.PI - (Math.atan2(Math.cos(-Math.PI / 2 + half), -Math.sin(-Math.PI / 2 + half)) - (1 - curl) * 0.7);
      const [tx, ty] = ends[1];
      const tail = [polar(0, 0, tx, ty), polar(0.18, back, tx, ty), polar(0.34, back + 0.25, tx, ty), polar(0.48, back + 0.6, tx, ty)];
      p.limb(bands[0], tail, [0.085, 0.06, 0.04, 0.014]);
      for (const [a, b, t, w] of [[0, 1, 0.6, 0.07], [1, 2, 0.2, 0.055], [1, 2, 0.8, 0.043], [2, 3, 0.4, 0.03]]) p.line(line, 0.018, polar(w, back + 1.7, ...between(tail[a], tail[b], t)), polar(w, back - 1.4, ...between(tail[a], tail[b], t)));
      // Belly and legs
      if (curl < 0.55) {
        const [x0, y0] = ends[0];
        const [x1, y1] = ends[1];
        const ground = flipped ? 0 : up;
        const low = Math.max(y0, y1) - 0.02;
        const stand = (x: number, tone: string, step: number) => {
          if (flipped) p.at(x, low - 0.04, 1, (q) => q.limb(tone, [[0, 0], [step * 1.6, 0.2], [step * 2.6 + 0.02, 0.28]], [0.075, 0.055, 0.03]));
          else paw(p, coat, x + step, ground, [x, low - 0.1], tone);
        };
        stand(x0 * 0.62 + 0.07, far, 0.05);
        stand(x1 * 0.62 + 0.07, far, -0.05);
        p.blob(lerpColor(skin, look.pale, 0.35), [[x0 * 1.02, y0 - 0.06], [x0 * 0.6, low + 0.07], [0, low + 0.1 + curl * 0.06], [x1 * 0.6, low + 0.07], [x1 * 1.02, y1 - 0.06], [0, -r * 0.6]]);
        stand(x0 * 0.62 - 0.06, skin, -0.04);
        stand(x1 * 0.62 - 0.06, skin, 0.05);
      } else {
        p.disc(lerpColor(skin, line, 0.16), 0, r * 0.02, r * 0.72);
        for (const [x, y, turn] of [[0.12, 0.2, 0.9], [-0.1, 0.22, 2]]) p.limb(skin, [[x * r, y * r], polar(r * 0.62, turn)], [0.075, 0.05]);
      }
      p.at(ends[0][0], ends[0][1], 1, (q) => drawHead(q, coat, eyes, wear), heading);
    } else {
      p.ctx.rotate(spin);
      p.ball(line, 0, 0, r * 0.99, undefined, 0, 0);
      // Head and tail lock into each other
      for (const [side, from, to] of [[1, 0, 0.3], [-1, 0.02, 0.26]]) {
        p.form(side > 0 ? shield : bands[0], (c) => {
          c.arc(0, 0, r * 0.98, Math.PI / 2 - side * from, Math.PI / 2 - side * to, side > 0);
          c.lineTo(0, -r * 0.02);
          c.closePath();
        });
        for (const k of [0.36, 0.56, 0.76]) p.line(side > 0 ? coat.mark : bands[1], r * 0.05, polar(r * k, Math.PI / 2 - side * 0.07), polar(r * k, Math.PI / 2 - side * (to - 0.08)));
      }
    }
    // The armour
    const pieces: readonly [number, number][] = [[0, 0.29], [0.29, 0.37], [0.37, 0.45], [0.45, 0.53], [0.53, 0.61], [0.61, 0.69], [0.69, 1]];
    [...pieces].reverse().forEach(([from, to], i) => {
      const body = i === 0 || i === 6;
      const tone = body ? shield : bands[i % 2];
      const cover = (c: Ctx) => traceBand(c, shell, from + (body && from === 0 ? 0.004 : 0), to, 1, body ? 0 : 0.03);
      p.form(tone, cover);
      if (body) p.clip(cover, () => shieldMarks(p, shell, coat, from, to, i === 0));
    });
    // A soft light along the top and a dark lower side of the round ones
    p.arc(withAlpha(look.pale, 0.4), r * 0.05, 0, 0, r * 0.93, round ? -2.2 - spin : -2.1, round ? -1.2 - spin : -1.2);
    if (round) p.clip((c) => c.arc(0, 0, r * 1.02, 0, TAU), () => {
      p.ctx.rotate(-spin);
      p.form(withAlpha(look.ink, 0.2), (c) => {
        c.arc(0, 0, r * 1.2, 0, TAU);
        c.arc(-r * 0.16, -r * 0.2, r * 1.06, 0, TAU, true);
      }, 0);
    });
    if (depth > 0 && !round && curl > 0.55) p.disc(line, 0, 0, r * 0.05);
  }, 0, false);
}

// ── Desert things ─────────

interface Kit {
  look: Look;
  coat: (index: number) => Coat;
  cactus: string;
  bloom: string;
  stone: string;
  wood: string;
  ball: string;
  sand: string;
  shade: string;
  dust: string;
  red: string;
  /** How far everybody has curled up, 0 to 1 */
  rolling: number;
}

function cactus(pen: Pen, kit: Kit, size: number, kind: number) {
  const { cactus: color, look, bloom } = kit;
  const rib = light(look, color, 0.3);
  pen.at(0, 0, size, (p) => {
    p.disc(kit.shade, 0.12, 0, 0.42, 0.07);
    if (kind === 0) {
      for (const [side, y, top] of [[-1, -0.42, -0.86], [1, -0.56, -1.05]]) p.limb(color, [[0, y + 0.06], [side * 0.26, y], [side * 0.32, y - 0.16], [side * 0.31, top]], [0.1, 0.1, 0.1, 0.095]);
      p.limb(color, [[0, 0], [0, -0.7], [0, -1.24]], [0.16, 0.17, 0.14]);
      for (const x of [-0.06, 0.06]) p.line(rib, 0.024, [x, -0.1], [x, -1.2]);
      for (const [x, a, b] of [[-0.31, -0.54, -0.84], [0.31, -0.68, -1.02]]) p.line(rib, 0.022, [x, a], [x, b]);
      p.ball(bloom, 0, -1.38, 0.07);
    } else if (kind === 1) {
      p.ball(color, 0, -0.24, 0.32, 0.27);
      for (const x of [-0.18, 0, 0.18]) p.curve(rib, 0.024, [[x * 0.4, -0.47], [x * 1.1, -0.26], [x * 0.7, -0.03]]);
      for (const x of [-0.08, 0.06]) p.ball(bloom, x, -0.52, 0.06);
    } else {
      for (const [x, y, rx, turn] of [[0, -0.3, 0.2, 0], [-0.24, -0.68, 0.17, -0.5], [0.2, -0.74, 0.18, 0.4], [0.02, -1.02, 0.13, -0.1]]) {
        p.ball(color, x, y, rx, rx * 1.4, turn);
        for (const [dx, dy] of [[-0.06, -0.08], [0.06, -0.02], [-0.03, 0.09]]) p.disc(rib, x + dx, y + dy, 0.016);
      }
      p.ball(bloom, -0.33, -0.92, 0.06);
    }
  });
}

function stones(pen: Pen, kit: Kit, size: number) {
  pen.at(0, 0, size, (p) => {
    p.disc(kit.shade, 0.1, 0.01, 0.46, 0.07);
    p.blob(kit.stone, [[-0.36, 0], [-0.34, -0.2], [-0.12, -0.34], [0.12, -0.26], [0.2, 0], [-0.1, 0.04]]);
    p.blob(light(kit.look, kit.stone, 0.25), [[0.08, 0.02], [0.1, -0.13], [0.26, -0.2], [0.42, -0.1], [0.42, 0.02], [0.24, 0.05]]);
    p.line(light(kit.look, kit.stone, 0.4), 0.03, [-0.22, -0.2], [-0.1, -0.25]);
  });
}

const heart = (pen: Pen, color: string, x: number, y: number, size: number) => pen.form(color, (c) => {
  c.moveTo(x, y + size);
  c.bezierCurveTo(x - size * 1.7, y - size * 0.1, x - size * 0.8, y - size * 1.3, x, y - size * 0.4);
  c.bezierCurveTo(x + size * 0.8, y - size * 1.3, x + size * 1.7, y - size * 0.1, x, y + size);
});

const shadow = (pen: Pen, kit: Kit, x: number, w: number) => pen.disc(kit.shade, x + 0.08, 0, w, w * 0.16);

/** Clouds of sand behind something that has just arrived */
function dust(pen: Pen, kit: Kit, x: number, size = 1) {
  for (const [dx, dy, r] of [[0, -0.06, 0.1], [-0.15, -0.05, 0.075], [-0.07, -0.16, 0.065], [-0.27, -0.03, 0.045]]) pen.ball(kit.dust, x + dx * size, dy * size, r * size, undefined, 0, 0.014);
}

/** `track` is the width of the trail behind this scene, or 0. */
interface Scene {
  track: number;
  draw: (pen: Pen, kit: Kit, roll: (index: number) => number, id: number) => void;
}

/** Round, or still a little open when there is not much rolling today */
const ballOf = ({ rolling }: Kit, id: number, spin: number): Pose => ((id * 0.618034) % 1 < 0.1 + rolling * 1.1 ? { curl: 1, spin: spin * TAU + id } : { curl: 0.5 + rolling * 0.3 });

const SCENES: readonly Scene[] = [
  // A big one at full speed
  { track: 0.42, draw: (pen, kit, roll, id) => {
    shadow(pen, kit, 0, 0.56);
    dust(pen, kit, -0.6, 1.3);
    pen.at(0, 0, 1.2, (p) => armadillo(p, kit.coat(id), ballOf(kit, id, roll(0))));
  } },
  // Skittles with cactus
  { track: 0.34, draw: (pen, kit, roll, id) => {
    for (const [x, y, turn] of [[0.98, -0.2, 0.1], [0.72, -0.1, -0.24], [1.2, -0.06, 0.34], [0.5, 0, -0.62], [0.9, 0.06, 0.08], [1.36, 0.1, 0.8]]) pen.at(x, y, 0.5, (p) => {
      p.disc(kit.shade, 0.1, 0, 0.26, 0.06);
      p.limb(kit.cactus, [[0, -0.12], [0, -0.42], [0, -0.7]], [0.15, 0.17, 0.12]);
      for (const k of [-0.07, 0.05]) p.line(light(kit.look, kit.cactus, 0.3), 0.03, [k, -0.14], [k * 0.8, -0.7]);
      p.limb(kit.red, [[-0.14, -0.55], [0.13, -0.55]], [0.035]);
      p.ball(kit.bloom, 0, -0.86, 0.07);
    }, turn, false, 0.05);
    shadow(pen, kit, 0, 0.46);
    dust(pen, kit, -0.46);
    armadillo(pen, kit.coat(id), ballOf(kit, id, roll(0)));
  } },
  // In love with a tennis ball
  { track: 0, draw: (pen, kit, roll, id) => {
    const { look, ball } = kit;
    shadow(pen, kit, -0.1, 0.72);
    armadillo(pen, kit.coat(id), { curl: 0.12 + kit.rolling * 0.24, eyes: 'love' });
    pen.at(1.3, 0, 1, (p) => {
      shadow(p, kit, 0, 0.27);
      p.ball(ball, 0, -0.25, 0.25);
      for (const side of [-1, 1]) p.arc(look.pale, 0.034, side * 0.3, -0.25, 0.2, side > 0 ? Math.PI * 0.72 : -Math.PI * 0.28, side > 0 ? Math.PI * 1.28 : Math.PI * 0.28);
    }, 0, false);
    for (const [x, y, size] of [[0.98, -0.62, 0.1], [1.2, -0.86, 0.07], [0.82, -0.92, 0.055]]) heart(pen, kit.red, x, y - roll(1) * 0.06, size);
  } },
  // Halfway: only the eyes look out
  { track: 0.3, draw: (pen, kit, roll, id) => {
    shadow(pen, kit, 0, 0.48);
    armadillo(pen, kit.coat(id), { curl: 0.56 + kit.rolling * 0.24 });
    pen.at(0.92, 0.05, 0.56, (p) => {
      shadow(p, kit, 0, 0.46);
      armadillo(p, kit.coat(id + 1), kit.rolling > roll(1) ? ballOf(kit, id, roll(0)) : { curl: 0.3 });
    }, 0, false, 0.036);
  } },
  // The track for beginners: flags, a cushion, and a lizard on a high chair who counts
  { track: 0.2, draw: (pen, kit, roll, id) => {
    const { look, red, wood } = kit;
    for (const [i, x] of [-0.86, -0.42, 0.02].entries()) {
      pen.line(wood, 0.026, [x, -0.02], [x, -0.44]);
      pen.poly(i % 2 ? kit.ball : red, [[x, -0.44], [x + 0.2, -0.37], [x, -0.29]]);
    }
    pen.at(0.98, -0.06, 1, (p) => {
      for (const x of [-0.17, 0.17]) p.line(wood, 0.036, [x, 0.02], [x * 0.6, -0.84]);
      for (const y of [-0.18, -0.38, -0.58]) p.line(wood, 0.026, [-0.15 - y * 0.05, y], [0.15 + y * 0.05, y]);
      p.box(wood, -0.18, -0.86, 0.36, 0.05, 0.02);
      lizard(p, kit, 0, -0.86);
    });
    for (const [x, y, size, k] of [[-0.62, 0.05, 0.52, 0], [-0.06, 0.08, 0.5, 1]]) pen.at(x, y, size, (p) => {
      shadow(p, kit, 0, 0.44);
      armadillo(p, kit.coat(id + k + 1), k ? { curl: 0.2 + kit.rolling * 0.3, wear: (q) => {
        q.form(red, (c) => {
          c.moveTo(-0.17, 0.04);
          c.bezierCurveTo(-0.16, -0.18, 0.14, -0.18, 0.14, 0.06);
          c.closePath();
        });
        q.line(look.pale, 0.04, [-0.08, -0.06], [0.06, -0.05]);
      } } : ballOf(kit, id, roll(0)));
    }, 0, false, 0.04);
    pen.at(0.52, 0.06, 1, (p) => {
      p.blob(kit.bloom, [[-0.2, 0], [-0.22, -0.2], [0, -0.17], [0.2, -0.22], [0.2, 0], [0, 0.03]]);
      p.disc(deep(look, kit.bloom, 0.3), 0, -0.09, 0.022);
    });
  } },
  // Somebody has rolled too much
  { track: 0.34, draw: (pen, kit, roll, id) => {
    shadow(pen, kit, 0, 0.62);
    pen.at(0, 0, 1, (p) => {
      p.ctx.translate(0, -0.62);
      p.ctx.rotate(Math.PI + 0.14);
      p.ctx.translate(0, 0.62);
      armadillo(p, kit.coat(id), { curl: 0.18 + kit.rolling * 0.2, eyes: 'dizzy', flipped: true });
    }, 0, true);
    for (let i = 0; i < 5; i++) {
      const [x, y] = polar(1, (i / 5) * TAU + roll(0) * 3);
      pen.ball(i % 2 ? kit.bloom : kit.ball, -0.62 + x * 0.3, -0.5 + y * 0.1, 0.035, undefined, 0, 0.012);
    }
  } },
  // One pushes, one is pushed
  { track: 0.4, draw: (pen, kit, roll, id) => {
    shadow(pen, kit, 0.5, 0.5);
    shadow(pen, kit, -0.6, 0.6);
    pen.at(0.56, 0, 1.08, (p) => armadillo(p, kit.coat(id + 1), ballOf(kit, id + 1, roll(0))));
    pen.at(-0.62, 0, 0.94, (p) => armadillo(p, kit.coat(id), { curl: 0.04 + kit.rolling * 0.12, eyes: 'shut' }));
  } },
  // A pile with a bird on top
  { track: 0, draw: (pen, kit, roll, id) => {
    shadow(pen, kit, 0, 0.95);
    for (const [k, x, y, size] of [[0, -0.46, 0, 0.9], [1, 0.46, 0, 0.92], [2, 0.02, -0.76, 0.84]]) pen.at(x, y, size, (p) => armadillo(p, kit.coat(id + k), kit.rolling < 0.25 && k === 2 ? { curl: 0.55 } : ballOf(kit, id + k * 2, roll(k))));
    pen.at(0.04, -1.56, 0.8, (p) => {
      const color = kit.red;
      for (const x of [-0.04, 0.05]) p.line(p.look.ink, 0.024, [x, -0.05], [x, 0.02]);
      p.blob(color, [[-0.34, -0.2], [-0.12, -0.24], [0.02, -0.38], [0.16, -0.36], [0.2, -0.22], [0.1, -0.06], [-0.08, -0.05]]);
      p.poly(kit.ball, [[0.17, -0.34], [0.32, -0.28], [0.18, -0.24]]);
      p.disc(p.look.ink, 0.1, -0.3, 0.02);
      p.curve(deep(p.look, color, 0.4), 0.02, [[-0.14, -0.18], [-0.02, -0.12], [0.06, -0.2]]);
    });
  } },
  // Not today
  { track: 0, draw: (pen, kit, roll, id) => {
    shadow(pen, kit, 0, 0.8);
    pen.at(0, 0, 1.1, (p) => armadillo(p, kit.coat(id), { curl: roll(2) * 0.1, eyes: roll(1) < 0.5 ? 'open' : 'shut', wear: (q) => {
      // Goggles pushed up
      q.line(kit.look.ink, 0.04, [-0.1, 0.02], [0.14, 0.02]);
      q.ball(kit.ball, 0.05, -0.01, 0.07, 0.055, 0.2);
      q.disc(lerpColor(kit.ball, kit.look.ink, 0.45), 0.05, -0.01, 0.045, 0.034, 0.2);
    } }));
  } },
];

/** A very small umpire with a flag */
function lizard(pen: Pen, kit: Kit, x: number, y: number) {
  const color = kit.cactus;
  pen.at(x, y, 1, (p) => {
    p.limb(color, [[-0.04, -0.03], [-0.2, 0.02], [-0.27, 0.16], [-0.2, 0.26]], [0.045, 0.034, 0.022, 0.01]);
    p.limb(color, [[-0.02, -0.03], [0.1, -0.05], [0.13, 0.06]], [0.03, 0.026, 0.02]);
    p.limb(color, [[-0.02, -0.03], [0, -0.14], [0.03, -0.24]], [0.06, 0.055, 0.035]);
    p.limb(color, [[0, -0.17], [-0.12, -0.2], [-0.17, -0.32]], [0.02, 0.018, 0.014]);
    p.line(kit.wood, 0.016, [-0.17, -0.26], [-0.18, -0.52]);
    p.poly(kit.red, [[-0.18, -0.52], [-0.02, -0.47], [-0.18, -0.4]]);
    p.blob(color, [[-0.04, -0.3], [0.05, -0.34], [0.18, -0.28], [0.17, -0.22], [0.04, -0.2], [-0.04, -0.24]]);
    p.disc(kit.look.pale, 0.06, -0.295, 0.024);
    p.disc(kit.look.ink, 0.066, -0.293, 0.013);
    p.limb(p.look.pale, [[-0.05, -0.325], [0.04, -0.365], [0.15, -0.335]], [0.018]);
  });
}

// scheme-mode: semantic
export const armadilloBallRollers: PatternGenerator = {
  name: 'armadillo-ball-rollers',
  displayName: 'Armadillo Ball Rollers',
  description: 'Armadillos in bold striped armour roll up and roll down the dunes: skittles with cactus, a track for beginners, one in love with a tennis ball, one who is dizzy, and a lizard as a very small umpire',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ballSize = getParam(options, paramDefs, 'ballSize');
    const rolling = getParam(options, paramDefs, 'rolling');
    const desert = getParam(options, paramDefs, 'desert');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.225 * ballSize ** 0.4, 44);
    const [slideX, slideY, firstScene, strideRoll, firstCoat, phase] = rolls(forkRand(rand), 6);
    const sceneAt = forkPlaces(rand);
    const plantAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.022);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const level = (day: number, dark: number) => (night ? dark : day);

    // ── Colours
    const sandHue = near(look, 38, level(0.82, 0.34));
    const sand = night ? toned(look, lerpColor(bg, near(look, 268, 0.4), 0.55), 0.21) : lerpColor(bg, sandHue, single ? 0.4 : 0.5);
    const tones = [sand, night ? light(look, sand, 0.08) : deep(look, sand, 0.05), night ? deep(look, sand, 0.2) : light(look, sand, 0.4)];
    const strong = (single ? [0.3, 0.5, 0.16] : [...brights]).map((color) => (typeof color === 'number' ? toned(look, brights[0], level(color, color + 0.36)) : color));
    const skins = [lerpColor(near(look, 20, 0.72), pale, 0.3), lerpColor(near(look, 30, 0.6), pale, 0.1), lerpColor(near(look, 350, 0.72), pale, 0.35)];
    const kit: Kit = {
      look,
      coat: (index) => {
        const base = nth(strong, index);
        const shield = toned(look, base, level(0.36, 0.5));
        const second = nth(strong, index + 1 + (Math.floor(index / 3) % 2));
        return {
          shield,
          mark: toned(look, second, level(0.82, 0.86)),
          bands: [distinct(shield, [toned(look, pale, 0.96)], 60), distinct(shield, [toned(look, second, level(0.5, 0.6)), toned(look, base, 0.7), ink], 70)],
          skin: nth(skins, index),
          line: deep(look, shield, 0.8),
          kind: wrapIndex(index * 2 + Math.floor(firstCoat * 5), 5),
        };
      },
      cactus: near(look, 145, level(0.44, 0.52)),
      bloom: near(look, 340, level(0.64, 0.7)),
      stone: toned(look, lerpColor(near(look, 280, 0.5), sandHue, 0.45), level(0.62, 0.44)),
      wood: near(look, 26, level(0.36, 0.56)),
      ball: near(look, 62, level(0.76, 0.84)),
      sand,
      shade: withAlpha(ink, night ? 0.34 : 0.16),
      dust: light(look, sand, night ? 0.25 : 0.7),
      red: near(look, 6, level(0.5, 0.6)),
      rolling,
    };

    // ── Dunes from back to front, each with its crest, a shaded side, trails and scenes
    const [across, down] = [2.75, 1.72];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const crest = (row: number, x: number) => offY + row * down + Math.sin(x * 0.62 + row * 2.4 + phase * TAU) * 0.3 + Math.sin(x * 1.3 + row * 1.7) * 0.07;
    const stride = pick([1, 2, 4, 5, 7], strideRoll);
    const first = Math.floor((-halfY - offY) / down) - 1;
    const last = Math.ceil((halfY - offY) / down) + 1;
    pen.flat(tones[wrapIndex(first, 3)], -halfX, -halfY, halfX * 2, halfY * 2);
    for (let row = first; row <= last; row++) {
      const tone = tones[wrapIndex(row, 3)];
      const line: Dot[] = [];
      for (let x = (Math.floor(-halfX / 0.5) - 1) * 0.5; x < halfX + 0.5; x += 0.25) line.push([x, crest(row, x)]);
      const [x0, x1] = [line[0][0], line[line.length - 1][0]];
      pen.form(tone, (c) => {
        traceSmooth(c, line, false);
        c.lineTo(x1, halfY + 1);
        c.lineTo(x0, halfY + 1);
        c.closePath();
      }, 0.02, deep(look, tone, night ? 0.6 : 0.34));
      // Wind has made the far side steep, and long ripples on the near side
      const sharp = (x: number) => 0.16 + 0.26 * Math.max(0, Math.sin(x * 0.62 + row * 2.4 + phase * TAU + 0.9));
      pen.form(night ? withAlpha(ink, 0.3) : lerpColor(tone, near(look, 20, 0.6), single ? 0.2 : 0.24), (c) => {
        traceSmooth(c, line, false);
        [...line].reverse().forEach(([x, y]) => c.lineTo(x, y + sharp(x) - 0.12));
        c.closePath();
      }, 0);
      for (const [k, d] of [0.72, 0.98, 1.24, 1.5].entries()) pen.curve(night ? light(look, tone, 0.1) : lerpColor(tone, near(look, 26, 0.6), 0.22), 0.018, line.filter((_, i) => i % 2 === 0).map(([x, y]): Dot => [x, mix(y, offY + row * down, 0.5) + d + Math.sin(x * 2.2 + k * 1.4) * 0.05]));

      const from = Math.floor((-halfX - offX) / across) - 1;
      const to = Math.ceil((halfX - offX) / across) + 1;
      const spots: { x: number; y: number; col: number; scene: Scene; mirror: boolean; id: number; roll: (index: number) => number }[] = [];
      for (let col = from; col <= to; col++) {
        const own = rolls(sceneAt(row, col), 8);
        const x = offX + (col + wrapIndex(row, 2) * 0.5 + (own[0] - 0.5) * 0.2) * across;
        const scene = nth(SCENES, (col * 2 + row * 5) * stride + Math.floor(firstScene * SCENES.length));
        spots.push({ x, y: crest(row, x) + 0.78 + own[1] * 0.2, col, scene, mirror: own[2] < 0.4, id: col * 3 + row * 2 + Math.floor(firstCoat * 12), roll: (index) => own[3 + index] });
      }
      // Trails: they come over the crest in a long curve
      const trail = night ? deep(look, tone, 0.34) : lerpColor(tone, near(look, 20, 0.45), 0.44);
      for (const { x, y, scene, mirror, roll } of spots) {
        if (scene.track === 0 || Math.abs(x) > halfX + 3.4) continue;
        const way = mirror ? 1 : -1;
        const long = 2.3 + roll(4) * 0.7;
        const top = x + way * long;
        const spine: Dot[] = [[x, y], [x + way * 0.6, y - 0.02], [x + way * 1.1, y - 0.2], [x + way * (long - 0.36), mix(y, crest(row, top), 0.5) + 0.06], [top, crest(row, top) + 0.04]];
        const half = scene.track * 0.5;
        const spots2 = sampleLimb(spine, [half, half, half * 0.82, half * 0.6, half * 0.3], 9);
        pen.limb(trail, spine, [half, half, half * 0.82, half * 0.6, half * 0.3], 0);
        if (unit > 60) spots2.forEach(([px, py, w], i) => {
          if (i < 3 || i >= spots2.length - 1) return;
          const [nx, ny] = [spots2[i + 1][0] - px, spots2[i + 1][1] - py];
          const n = Math.hypot(nx, ny) || 1;
          pen.line(tone, 0.034, [px - (ny / n) * w * 0.7, py + (nx / n) * w * 0.7], [px - nx * 0.4, py - ny * 0.4], [px + (ny / n) * w * 0.7, py - (nx / n) * w * 0.7]);
        });
      }
      // Plants and stones between the scenes, close to the crest
      for (let col = from; col <= to; col++) {
        const own = rolls(plantAt(row, col), 8);
        const spot = (k: number, jitter: number) => offX + (col + k + (jitter - 0.5) * 0.12) * across;
        const [a, b, c] = [spot(0.27, own[0]), spot(0.75, own[5]), spot(0.36, own[7])];
        if (own[1] < desert) pen.at(a, crest(row, a) + 0.28, 1, (p) => cactus(p, kit, 0.56 + own[2] * 0.34, Math.floor(own[3] * 3)));
        if (own[4] < desert * 0.9) pen.at(b, crest(row, b) + 0.4, 1, (p) => stones(p, kit, 0.5 + own[6] * 0.35), 0, own[7] < 0.5);
        if (own[6] < desert * 0.7) pen.at(c, crest(row, c) + 0.5, 1, (p) => cactus(p, kit, 0.4, 1));
      }
      for (const { x, y, scene, mirror, id, roll } of spots) {
        if (Math.abs(x) > halfX + 1.8 || Math.abs(y) > halfY + 2) continue;
        pen.at(x, y, 0.92 * ballSize ** 0.6, (p) => scene.draw(p, kit, roll, id), 0, mirror);
      }
    }
    ctx.restore();
  },
};
