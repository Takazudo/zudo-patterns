import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, pictureTest, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'seahorseSize', label: 'Seahorse Size', type: 'slider', min: 0.85, max: 1.25, step: 0.01, defaultValue: 1 },
  { key: 'curl', label: 'Curl', type: 'slider', min: 0, max: 1, step: 0.01, defaultValue: 0.75 },
  { key: 'current', label: 'Current', type: 'slider', min: 0, max: 1, step: 0.01, defaultValue: 0.55 },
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
// ── The line of a seahorse: neck, trunk and a tail that is a logarithmic spiral ─────────

const CENTER: Dot = [-0.12, 0.64];
const START = 0.25;
/** Each full turn halves the radius */
const TIGHT = Math.LN2 / TAU;
const TRUNK: readonly Dot[] = [[-0.04, -0.6], [0.08, -0.6], [0.18, -0.46], [0.16, -0.27], [0.08, -0.06], [0.06, 0.17], [0.11, 0.42], [CENTER[0] + START, CENTER[1]]];

interface Breed {
  belly: number;
  spikes: number;
  snout: number;
  coat: 'rings' | 'zebra' | 'tail' | 'warts' | 'spots' | 'saddle' | 'weed' | 'lace';
  crest: 'coronet' | 'crown' | 'mane' | 'horns' | 'leaves' | 'bump';
  fin: number;
}
const BREEDS: readonly Breed[] = [
  { belly: 0.16, spikes: 0.022, snout: 0.27, coat: 'rings', crest: 'coronet', fin: 1 },
  { belly: 0.17, spikes: 0.02, snout: 0.25, coat: 'zebra', crest: 'mane', fin: 1.05 },
  { belly: 0.15, spikes: 0.075, snout: 0.29, coat: 'rings', crest: 'horns', fin: 0.9 },
  { belly: 0.23, spikes: 0.014, snout: 0.22, coat: 'spots', crest: 'bump', fin: 1.15 },
  { belly: 0.13, spikes: 0.012, snout: 0.34, coat: 'weed', crest: 'leaves', fin: 0.7 },
  { belly: 0.16, spikes: 0.02, snout: 0.26, coat: 'tail', crest: 'crown', fin: 1.05 },
  { belly: 0.18, spikes: 0.0, snout: 0.17, coat: 'warts', crest: 'bump', fin: 0.85 },
  { belly: 0.155, spikes: 0.026, snout: 0.28, coat: 'saddle', crest: 'mane', fin: 1.2 },
  { belly: 0.165, spikes: 0.018, snout: 0.24, coat: 'lace', crest: 'coronet', fin: 1.3 },
];

interface Joint {
  x: number;
  y: number;
  /** Half the body's width */
  w: number;
  /** Points to the back */
  nx: number;
  ny: number;
}

function bodyLine(breed: Breed, turns: number, fine: boolean): Joint[] {
  const widths = [0.075, 0.085, 0.1, 0.13, breed.belly, breed.belly * 0.86, 0.085, 0.062];
  const spots = sampleLimb(TRUNK, widths, fine ? 6 : 3);
  const steps = Math.ceil(turns * (fine ? 34 : 18));
  for (let i = 1; i <= steps; i++) {
    const angle = (i / steps) * turns * TAU;
    const r = START * Math.exp(-TIGHT * angle);
    // The very tip ends in a point
    const taper = Math.min(1, (steps - i) / (steps * 0.12) + 0.25);
    spots.push([CENTER[0] + Math.cos(angle) * r, CENTER[1] + Math.sin(angle) * r, (0.062 - 0.012 * Math.min(1, angle / TAU)) * (r / START) ** 0.62 * taper]);
  }
  return spots.map(([x, y, w], i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return { x, y, w, nx: (b[1] - a[1]) / length, ny: -(b[0] - a[0]) / length };
  });
}

function traceBody(joints: readonly Joint[]) {
  return (c: Ctx) => {
    for (const { x, y, w, nx, ny } of joints) c.lineTo(x + nx * w, y + ny * w);
    for (let i = joints.length - 1; i >= 0; i--) {
      const { x, y, w, nx, ny } = joints[i];
      c.lineTo(x - nx * w, y - ny * w);
    }
    c.closePath();
  };
}

interface Skin {
  body: string;
  mark: string;
  soft: string;
  fin: string;
  crown: string;
  cheek: string;
  leaf: string;
}

function drawFan(pen: Pen, color: string, rays: string, x: number, y: number, turn: number, r: number, spread: number) {
  pen.at(x, y, 1, (fan) => {
    const edge = Array.from({ length: 13 }, (_, i): Dot => polar(0, 0, r * (i % 2 ? 1 : 0.9), (i / 12 - 0.5) * spread));
    fan.form(color, (c) => {
      c.moveTo(-0.02, 0);
      for (const point of edge) c.lineTo(...point);
      c.closePath();
    });
    fan.lines(rays, 0.008, [1, 3, 5, 7, 9, 11].map((i): [Dot, Dot] => [between([0, 0], edge[i], 0.25), between([0, 0], edge[i], 0.9)]));
  }, turn);
}

function drawLeafLimb(pen: Pen, color: string, x: number, y: number, turn: number, s: number) {
  pen.at(x, y, s, (limb) => {
    limb.curve(deep(limb.look, color, 0.3), 0.07, [[0, 0], [0.4, -0.1], [0.75, 0.05]]);
    for (const [lx, ly, a, size] of [[0.32, -0.08, -0.9, 0.42], [0.5, -0.06, 0.8, 0.4], [0.72, 0.03, 0.1, 0.5]]) {
      limb.at(lx, ly, size, (leaf) => leaf.blob(color, [[0, 0], [0.4, -0.26], [1, -0.08], [0.85, 0.12], [0.4, 0.2]], 0.07), a);
    }
  }, turn, false, 0.05);
}

function drawCrest(pen: Pen, breed: Breed, skin: Skin, fine: boolean) {
  const { look } = pen;
  const top: Dot = [0.0, -0.72];
  if (breed.crest === 'crown') {
    pen.poly(skin.crown, [[-0.09, -0.7], [-0.13, -0.9], [-0.055, -0.82], [0, -0.94], [0.055, -0.81], [0.14, -0.87], [0.1, -0.68]]);
    pen.dots(look.pale, 0.016, [[-0.13, -0.91], [0, -0.95], [0.14, -0.88]]);
    if (fine) pen.dots(skin.cheek, 0.014, [[-0.05, -0.745], [0.05, -0.735]]);
  } else if (breed.crest === 'mane') {
    for (let k = 0; k < 6; k++) {
      const [x, y] = [[-0.03, -0.71], [0.05, -0.71], [0.13, -0.68], [0.2, -0.6], [0.245, -0.5], [0.25, -0.38]][k];
      pen.limb(k % 2 ? skin.fin : skin.mark, [[x, y], [x + 0.05 + k * 0.012, y - 0.09 + k * 0.012], [x + 0.13, y - 0.1 + k * 0.03]], [0.026, 0.02, 0.006], 0.012);
    }
  } else if (breed.crest === 'horns') {
    for (const [dx, a] of [[-0.05, -2.0], [0.01, -1.5], [0.075, -1.05]]) {
      const tip = polar(top[0] + dx, top[1] + 0.02, 0.17, a);
      pen.limb(skin.mark, [[top[0] + dx, top[1] + 0.03], tip], [0.03, 0.006], 0.012);
    }
  } else if (breed.crest === 'leaves') {
    for (const [x, y, a, s] of [[-0.02, -0.7, -1.9, 0.2], [0.05, -0.7, -1.1, 0.24], [0.19, -0.6, -0.4, 0.22]]) drawLeafLimb(pen, skin.leaf, x, y, a, s);
  } else if (breed.crest === 'bump') {
    pen.ball(skin.mark, 0.01, -0.73, 0.055, 0.05);
    pen.dots(light(look, skin.mark, 0.5), 0.014, [[0, -0.745]]);
  } else {
    pen.blob(skin.mark, [[-0.055, -0.69], [-0.09, -0.8], [-0.03, -0.79], [0.0, -0.86], [0.035, -0.79], [0.1, -0.79], [0.07, -0.68]]);
  }
}

function drawSeahorse(pen: Pen, breed: Breed, skin: Skin, turns: number, sleepy: boolean, hold?: (pen: Pen) => void) {
  const { look, pixel } = pen;
  const fine = pixel > 110;
  const joints = bodyLine(breed, turns, fine);
  const trunk = fine ? 42 : 21;
  const per = fine ? 3 : 2;
  const ring = Array.from({ length: Math.floor((joints.length - per * 2) / per) }, (_, i) => joints[per + i * per]);
  const weed = breed.coat === 'weed';

  // Back fin, a fan that opens behind the hips
  drawFan(pen, skin.fin, deep(look, skin.fin, 0.4), 0.17, -0.03, 0.12, 0.23 * breed.fin, 1.5);
  if (weed) for (const [i, a, s] of [[8, -0.5, 0.3], [18, 0.1, 0.34], [26, 0.5, 0.3], [34, 0.35, 0.26], [44, 0.2, 0.2], [52, 1.2, 0.16]]) {
    const at = joints[Math.min(joints.length - 1, fine ? i : i >> 1)];
    drawLeafLimb(pen, i % 4 ? skin.leaf : light(look, skin.leaf, 0.25), at.x + at.nx * at.w * 0.8, at.y + at.ny * at.w * 0.8, a, s);
    if (i === 18 || i === 34) drawLeafLimb(pen, skin.leaf, at.x - at.nx * at.w * 0.8, at.y - at.ny * at.w * 0.8, Math.PI - a, s * 0.8);
  }
  if (breed.spikes > 0) {
    pen.form(skin.body, (c) => {
      for (const [k, { x, y, w, nx, ny }] of ring.entries()) {
        if (k < 3) continue;
        const long = breed.spikes * Math.min(1, w / 0.08) * (k % 2 ? 1 : 0.8);
        const half = Math.max(0.006, w * 0.17);
        for (const side of w > 0.05 ? [1, -1] : [1]) {
          const reach = w + long * (side > 0 ? 1 : 0.55);
          c.moveTo(x + nx * w * 0.8 * side - ny * half, y + ny * w * 0.8 * side + nx * half);
          c.lineTo(x + nx * reach * side, y + ny * reach * side);
          c.lineTo(x + nx * w * 0.8 * side + ny * half, y + ny * w * 0.8 * side - nx * half);
        }
      }
    }, 0.012);
  }

  pen.form(skin.body, traceBody(joints));
  pen.clip(traceBody(joints), () => {
    // A lighter front
    pen.form(skin.soft, (c) => {
      const front = joints.slice(Math.round(trunk * 0.2));
      for (const { x, y, w, nx, ny } of front) c.lineTo(x - nx * w * 0.42, y - ny * w * 0.42);
      for (let i = front.length - 1; i >= 0; i--) c.lineTo(front[i].x - front[i].nx * front[i].w * 1.3, front[i].y - front[i].ny * front[i].w * 1.3);
      c.closePath();
    }, 0);
    if (breed.coat === 'zebra' || breed.coat === 'tail' || breed.coat === 'saddle') {
      pen.form(skin.mark, (c) => {
        for (let k = 0; k < ring.length - 1; k++) {
          const wanted = breed.coat === 'zebra' ? k % 2 === 0 : breed.coat === 'tail' ? k > 9 && k % 3 === 0 : k % 6 < 2;
          if (!wanted) continue;
          const [p, q] = [ring[k], ring[k + 1]];
          const deepIn = breed.coat === 'saddle' ? -0.1 : -0.75;
          c.moveTo(p.x + p.nx * p.w * 1.2, p.y + p.ny * p.w * 1.2);
          c.lineTo((p.x + q.x) / 2 + p.nx * p.w * deepIn, (p.y + q.y) / 2 + p.ny * p.w * deepIn);
          c.lineTo(q.x + q.nx * q.w * 1.2, q.y + q.ny * q.w * 1.2);
          c.closePath();
        }
      }, 0);
    }
    if (breed.coat === 'spots' || breed.coat === 'tail') pen.dots(skin.mark, 0.021, ring.slice(1, 14).flatMap(({ x, y, w, nx, ny }, k): Dot[] => (k % 2 ? [[x + nx * w * 0.45, y + ny * w * 0.45]] : [[x + nx * w * 0.75, y + ny * w * 0.75], [x + nx * w * 0.08, y + ny * w * 0.08]])));
    if (breed.coat === 'lace') for (const at of [0.68, 0.3]) pen.curve(skin.mark, 0.012, ring.map(({ x, y, w, nx, ny }, k): Dot => [x + nx * w * (at + (k % 2 ? 0.18 : -0.12)), y + ny * w * (at + (k % 2 ? 0.18 : -0.12))]));
    if (fine || pixel > 60) pen.stroke(withAlpha(deep(look, skin.body, 0.6), 0.6), 0.0085, (c) => {
      for (const { x, y, w, nx, ny } of ring) {
        c.moveTo(x + nx * w, y + ny * w);
        c.quadraticCurveTo(x - ny * w * 0.22, y + nx * w * 0.22, x - nx * w, y - ny * w);
      }
    });
    pen.form(withAlpha(look.pale, 0.2), (c) => {
      const back = joints.slice(2);
      for (const { x, y, w, nx, ny } of back) c.lineTo(x + nx * w * 0.78, y + ny * w * 0.78);
      for (let i = back.length - 1; i >= 0; i--) c.lineTo(back[i].x + back[i].nx * back[i].w * 0.56, back[i].y + back[i].ny * back[i].w * 0.56);
      c.closePath();
    }, 0);
  });
  if (breed.coat === 'warts') for (const [k, { x, y, w, nx, ny }] of ring.entries()) {
    if (k % 2 === 0 && w > 0.03) pen.ball(skin.mark, x + nx * w * 0.8, y + ny * w * 0.8, w * 0.22 + 0.008, w * 0.22 + 0.008, 0, 0.011);
    if (k % 3 === 1 && w > 0.06) pen.ball(skin.mark, x + nx * w * 0.1, y + ny * w * 0.1, w * 0.16 + 0.008, w * 0.16 + 0.008, 0, 0.011);
  }
  hold?.(pen);

  // Head: cheek, snout and a bright eye
  drawCrest(pen, breed, skin, fine);
  const tip = -0.1 - breed.snout;
  pen.limb(skin.body, [[-0.07, -0.57], [-0.16, -0.535], [tip, -0.49]], [0.07, 0.042, 0.034]);
  pen.ball(skin.body, tip - 0.005, -0.488, 0.028, 0.045, 0.2);
  pen.ball(skin.body, -0.02, -0.605, 0.125, 0.108, 0.3);
  pen.limb(skin.body, [[-0.09, -0.565], [-0.17, -0.532], [tip + 0.02, -0.491]], [0.066, 0.039, 0.031], 0);
  pen.disc(skin.body, 0.06, -0.58, 0.09, 0.08);
  if (breed.coat === 'zebra' || breed.coat === 'rings') pen.lines(skin.mark, 0.014, [0.32, 0.5, 0.68].map((t): [Dot, Dot] => [[mix(-0.1, tip, t), -0.575 + t * 0.045], [mix(-0.1, tip, t) + 0.008, -0.5 + t * 0.02]]));
  drawFan(pen, skin.fin, deep(look, skin.fin, 0.4), 0.075, -0.535, 0.5, 0.115, 1.7);
  pen.disc(withAlpha(skin.cheek, 0.6), -0.075, -0.545, 0.03, 0.022);
  if (sleepy) pen.arc(look.ink, 0.016, -0.035, -0.635, 0.036, 0.2, 2.9);
  else {
    pen.ball(look.pale, -0.035, -0.63, 0.043, 0.045, 0, 0.012);
    pen.disc(look.ink, -0.043, -0.628, 0.027, 0.03);
    pen.disc(look.pale, -0.033, -0.64, 0.01);
  }
  pen.arc(look.ink, 0.011, tip + 0.055, -0.505, 0.035, 0.7, 1.9);
}

// ── What a tail can hold on to ─────────

type Holder = 'ribbon' | 'coral' | 'kelp' | 'rope';

/** All holders run from below, through the middle of the spiral, and away with the current. */
function drawHolder(pen: Pen, kind: Holder, path: readonly Dot[], color: string, second: string, curl: number, side: number) {
  const { look } = pen;
  const base = sampleLimb(path, [0.034, 0.034, 0.032, 0.026, 0.018], 7);
  if (kind === 'coral') {
    for (const [i, a, s] of [[12, -1.0, 0.3], [18, -2.1, 0.28], [23, -0.8, 0.26], [26, -2.3, 0.2]]) {
      const [x, y] = base[Math.min(base.length - 1, i)];
      pen.limb(color, [[x, y], polar(x, y, s * 0.6, a), polar(x, y, s, a - 0.4 * Math.sign(a + 1.5))], [0.03, 0.024, 0.026]);
    }
    pen.limb(color, path, [0.045, 0.04, 0.036, 0.03, 0.028]);
    pen.dots(second, 0.011, base.filter((_, i) => i % 2 === 0).map(([x, y], i): Dot => [x + (i % 2 ? 0.014 : -0.014), y]));
    return;
  }
  if (kind === 'rope') {
    pen.limb(color, path, [0.034, 0.034, 0.034, 0.034, 0.034]);
    pen.lines(deep(look, color, 0.45), 0.012, base.filter((_, i) => i % 2 === 0).map(([x, y]): [Dot, Dot] => [[x - 0.026, y + 0.016], [x + 0.026, y - 0.016]]));
    return;
  }
  // Ribbon weeds end in a curl of their own
  const [x1, y1] = path[path.length - 1];
  const [x0, y0] = path[path.length - 2];
  const heading = Math.atan2(y1 - y0, x1 - x0);
  const r0 = 0.15;
  const [cx, cy] = polar(x1, y1, r0, heading + (side * Math.PI) / 2);
  const turns = 0.5 + curl * 1.5;
  const tip: [number, number, number][] = Array.from({ length: Math.ceil(turns * 18) }, (_, i) => {
    const angle = (i / 18) * TAU;
    const r = r0 * Math.exp(-TIGHT * 1.15 * angle);
    return [...polar(cx, cy, r, heading - (side * Math.PI) / 2 + side * angle), 0.018 * (r / r0) ** 0.6];
  });
  const spots = [...base, ...tip];
  if (kind === 'kelp') for (let i = 5; i < base.length; i += 5) {
    const s = i % 2 ? 1 : -1;
    const [x, y] = base[i];
    pen.at(x, y, 0.26, (leaf) => {
      leaf.blob(color, [[0, 0], [0.35, -0.16], [0.8, -0.1], [1.05, 0.08], [0.7, 0.14], [0.3, 0.12]], 0.06);
      leaf.ball(second, 0.08, 0, 0.1, 0.1, 0, 0.05);
      leaf.line(deep(look, color, 0.3), 0.035, [0.2, 0], [0.85, 0.02]);
    }, s > 0 ? -0.5 : Math.PI + 0.5, s < 0);
  }
  const edge = (more: number) => (c: Ctx) => {
    const normal = (i: number): Dot => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [(b[1] - a[1]) / length, -(b[0] - a[0]) / length];
    };
    spots.forEach(([x, y, w], i) => c.lineTo(x + normal(i)[0] * w * more, y + normal(i)[1] * w * more));
    for (let i = spots.length - 1; i >= 0; i--) c.lineTo(spots[i][0] - normal(i)[0] * spots[i][2] * more, spots[i][1] - normal(i)[1] * spots[i][2] * more);
    c.closePath();
  };
  pen.form(color, edge(1));
  pen.form(light(look, color, 0.3), edge(0.35), 0);
}

// ── Small company ─────────

function drawShrimp(pen: Pen, color: string, pale: string) {
  const { look } = pen;
  const back: Dot[] = [[0.62, -0.12], [0.36, -0.34], [0.0, -0.36], [-0.32, -0.16], [-0.44, 0.16], [-0.3, 0.42]];
  pen.stroke(deep(look, color, 0.4), 0.04, (c) => {
    c.moveTo(0.62, -0.16);
    c.quadraticCurveTo(0.95, -0.7, 0.4, -0.95);
    c.moveTo(0.64, -0.12);
    c.quadraticCurveTo(1.15, -0.4, 1.0, -0.9);
  });
  pen.lines(deep(look, color, 0.2), 0.045, [0.34, 0.2, 0.06, -0.08].map((x): [Dot, Dot] => [[x, -0.22], [x - 0.06 + (x - 0.1) * 0.4, 0.14]]));
  for (const a of [1.9, 1.4, 0.9]) pen.at(-0.29, 0.4, 1, (fan) => fan.blob(pale, [[0, -0.05], [0.24, -0.09], [0.32, 0], [0.24, 0.09], [0, 0.05]], 0.05), a);
  pen.limb(color, back, [0.1, 0.19, 0.2, 0.16, 0.12, 0.07], 0.06);
  pen.lines(deep(look, color, 0.45), 0.035, [[[0.18, -0.53], [0.14, -0.2]], [[-0.04, -0.54], [-0.02, -0.18]], [[-0.24, -0.4], [-0.12, -0.1]], [[-0.43, -0.16], [-0.24, 0.0]], [[-0.55, 0.1], [-0.32, 0.16]]]);
  pen.disc(look.ink, 0.5, -0.24, 0.055);
}

function drawShell(pen: Pen, color: string, pale: string) {
  pen.form(color, (c) => {
    for (let k = 0; k <= 10; k++) c.lineTo(...polar(0, 0.4, k % 2 ? 0.98 : 0.86, Math.PI * (1.12 + (k / 10) * 0.76)));
    c.lineTo(0.16, 0.5);
    c.lineTo(-0.16, 0.5);
    c.closePath();
  }, 0.07);
  pen.lines(pale, 0.06, [1, 3, 5, 7, 9].map((k): [Dot, Dot] => [polar(0, 0.4, 0.22, Math.PI * (1.12 + (k / 10) * 0.76)), polar(0, 0.4, 0.8, Math.PI * (1.12 + (k / 10) * 0.76))]));
}

function drawStarfish(pen: Pen, color: string, pale: string) {
  pen.blob(color, Array.from({ length: 10 }, (_, k): Dot => polar(0, 0, k % 2 ? 0.36 : 0.86, k * 0.628 - 1.57)), 0.07);
  pen.dots(pale, 0.065, Array.from({ length: 5 }, (_, k) => polar(0, 0, 0.42, k * 1.257 - 1.57)));
  pen.dots(pen.look.ink, 0.05, [[-0.11, -0.05], [0.11, -0.05]]);
  pen.arc(pen.look.ink, 0.045, 0, 0.02, 0.1, 0.4, 2.74);
}

function drawBubbles(pen: Pen, spots: readonly (readonly [number, number, number])[]) {
  for (const [x, y, r] of spots) {
    pen.arc(withAlpha(pen.look.pale, 0.85), r * 0.18, x, y, r, 0, TAU);
    pen.disc(withAlpha(pen.look.pale, 0.2), x, y, r * 0.9);
    pen.arc(pen.look.pale, r * 0.2, x, y, r * 0.6, 3.5, 4.6);
  }
}

// scheme-mode: tonal — the sea is one blue or green of the palette in close steps, the seahorses take the strong colours
export const seahorseSeagrassCurls: PatternGenerator = {
  name: 'seahorse-seagrass-curls',
  displayName: 'Seahorse Seagrass Curls',
  description:
    'Nine kinds of seahorses, ringed, striped, thorny, spotted and one dressed as seaweed, hold on with tails that are true spirals. Seagrass bends in the same current and ends in curls, among shrimps, shells, bubbles and babies.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const seahorseSize = getParam(options, paramDefs, 'seahorseSize');
    const curl = getParam(options, paramDefs, 'curl');
    const current = getParam(options, paramDefs, 'current');

    const look = lookOf(bg, fgColors);
    const { night, single, brights } = look;
    const unit = Math.min(width, height) / granularity;
    const inPicture = pictureTest(options, { unit });
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const place = forkPlaces(rand);
    const heroRand = forkRand(rand);
    const [flowRoll, heroX, heroY, breedRoll, colorTurn, pairRoll, waterRoll] = rolls(heroRand, 7);
    const flow = flowRoll < 0.5 ? -1 : 1;

    const blue = single ? brights[0] : nearestHue(brights, waterRoll < 0.6 ? 205 : 170);
    const green = single ? brights[0] : nearestHue(brights, 140);
    const water = toned(look, blue, night ? 0.2 : single ? 0.86 : 0.76);
    const weedTones = [0, 1, 2].map((k) => lerpColor(water, toned(look, k === 1 ? lerpColor(green, blue, 0.5) : green, night ? 0.44 : 0.46), 0.42 + k * 0.15));

    // ── Water and dunes, one behind the other, with grass that all bends one way
    ctx.fillStyle = water;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.006);
    const row = 0.3;
    const gap = 0.085;
    const rows = Math.ceil(halfY / row) + 3;
    const columns = Math.ceil((halfX + 0.6) / gap);
    for (let j = -rows; j <= rows; j++) {
      const [a, b] = rolls(place(0, j), 2);
      const ground = (x: number) => (j + 0.5) * row + Math.sin(x * 2.6 + a * TAU) * 0.055 + Math.sin(x * 5.7 + b * TAU) * 0.016;
      const tone = (((j % 3) + 3) % 3) / 2;
      for (let i = -columns; i <= columns; i++) {
        const [dx, tall, lean, tint, wide] = rolls(place(1, i, j), 5);
        const x0 = (i + dx) * gap;
        const y0 = ground(x0) + 0.03;
        const h = 0.2 + tall * 0.26;
        const bend = flow * (current * 0.85 + (lean - 0.5) * 0.12);
        const spots: [number, number, number][] = [];
        const w = 0.009 + wide * 0.007;
        for (let k = 0; k <= 9; k++) {
          const t = k / 9;
          spots.push([x0 + bend * h * t ** 1.7, y0 - h * t * (1 - 0.22 * current * t), w * (1 - t * 0.35)]);
        }
        const [px, py] = spots[8];
        const [qx, qy] = spots[9];
        const heading = Math.atan2(qy - py, qx - px);
        const r0 = h * 0.16;
        const [cx, cy] = polar(qx, qy, r0, heading + (flow * Math.PI) / 2);
        const turns = 0.25 + curl * 1.35;
        const steps = Math.ceil(turns * (unit > 260 ? 22 : 12));
        for (let k = 1; k <= steps; k++) {
          const angle = (k / steps) * turns * TAU;
          spots.push([...polar(cx, cy, r0 * Math.exp(-TIGHT * 1.2 * angle), heading - (flow * Math.PI) / 2 + flow * angle), w * 0.62 * Math.exp(-TIGHT * 0.8 * angle)]);
        }
        pen.form(pick(weedTones, tint), (c) => {
          const side = (k: number, s: number) => {
            const [p, q] = [spots[Math.max(0, k - 1)], spots[Math.min(spots.length - 1, k + 1)]];
            const length = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
            c.lineTo(spots[k][0] + (s * (q[1] - p[1]) * spots[k][2]) / length, spots[k][1] - (s * (q[0] - p[0]) * spots[k][2]) / length);
          };
          for (let k = 0; k < spots.length; k++) side(k, 1);
          for (let k = spots.length - 1; k >= 0; k--) side(k, -1);
          c.closePath();
        }, 0);
      }
      pen.form(lerpColor(water, night ? weedTones[0] : light(look, water, 0.55), 0.18 + tone * 0.34), (c) => {
        for (let x = -halfX - 0.1; x <= halfX + 0.1; x += 0.05) c.lineTo(x, ground(x));
        c.lineTo(halfX + 0.1, (j + 1.6) * row + 0.1);
        c.lineTo(-halfX - 0.1, (j + 1.6) * row + 0.1);
        c.closePath();
      }, 0);
    }

    // ── Seahorses
    const levels = single ? (night ? [0.8, 0.56, 0.95] : [0.34, 0.14, 0.5]) : night ? [0.66, 0.74, 0.58] : [0.52, 0.44, 0.6];
    const coats = withoutColor(brights, blue);
    const skinOf = (index: number, breed: Breed): Skin => {
      const list = coats.length ? coats : brights;
      const weed = breed.coat === 'weed';
      const main = weed ? lerpColor(green, near(look, 60, 0.6), 0.35) : list[index % list.length];
      const other = weed ? green : brights[(index * 2 + 1) % brights.length];
      const body = toned(look, main, levels[index % 3]);
      return {
        body,
        mark: distinct(body, [toned(look, other, night ? 0.36 : 0.26), toned(look, other, 0.9), look.ink, look.pale], 90),
        soft: lerpColor(body, look.pale, night ? 0.5 : 0.62),
        fin: distinct(body, [toned(look, other, 0.8), toned(look, near(look, 46, 0.76), 0.8), look.pale], 70),
        crown: distinct(water, [near(look, 46, 0.74), look.pale, look.ink], 60),
        cheek: near(look, 5, 0.58),
        leaf: toned(look, lerpColor(green, near(look, 80, 0.6), 0.3), night ? 0.66 : 0.42),
      };
    };
    const hero = { x: width / 2 + (heroX - 0.5) * 0.5 * unit, y: height / 2 + (heroY - 0.5) * 0.1 * unit, r: 0.37 * seahorseSize * unit };
    const tossed = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.0,
      accept: (x, y, r) => Math.hypot(x - hero.x, y - hero.y) > (hero.r + r) * 0.97,
      tiers: [
        { radius: 0.32 * seahorseSize, jitter: 0.08 },
        { radius: 0.235 * seahorseSize, jitter: 0.1 },
        { radius: 0.175 * seahorseSize, jitter: 0.12 },
        { radius: 0.125 * seahorseSize, jitter: 0.14 },
        { radius: 0.05, jitter: 0.25, fill: 0.7 },
      ],
    });
    const holders: readonly Holder[] = ['ribbon', 'kelp', 'coral', 'ribbon', 'rope'];
    const drawOne = (x: number, y: number, size: number, index: number, breedAt: number, mirror: boolean, own: Rand) => {
      const [holdRoll, tintRoll, wobble, sleepRoll] = rolls(own, 4);
      const breed = BREEDS[breedAt % BREEDS.length];
      const skin = skinOf(index, breed);
      const holder = pick(holders, holdRoll);
      const color = holder === 'coral' ? distinct(skin.body, [near(look, 12, night ? 0.62 : 0.5), look.pale, near(look, 46, 0.7)], 80) : holder === 'rope' ? toned(look, near(look, 40, 0.7), 0.76) : toned(look, tintRoll < 0.5 ? green : lerpColor(green, blue, 0.4), night ? 0.58 : 0.4);
      const second = light(look, color, 0.45);
      const tuft = toned(look, green, night ? 0.5 : 0.36);
      // In the seahorse's own plane the current may come from either side
      const side = mirror ? -flow : flow;
      const push = side * (0.12 + current * 0.62);
      const path: Dot[] = [[CENTER[0] - side * 0.05, 1.06], CENTER, [CENTER[0] + push * 0.25, 0.1], [CENTER[0] + push * 0.72, -0.4], [CENTER[0] + push * 1.35, -0.84 + current * 0.16]];
      const turns = 1.05 + curl * 1.55;
      const tilt = (wobble - 0.5) * 0.16 + flow * current * 0.1;
      pen.at(x, y - size * 0.06, size, (spot) => {
        drawHolder(spot, holder, path, color, second, curl, side);
        // A tuft at its foot
        const [fx, fy] = path[0];
        for (const [k, a] of [-0.5, 0.95, -0.95, 0.5, 0.1].entries()) {
          const h = 0.24 - Math.abs(a) * 0.07;
          spot.limb(k % 2 ? weedTones[2] : tuft, [[fx + a * 0.09, fy + 0.06], [fx + a * 0.16 + side * current * 0.03, fy + 0.06 - h * 0.6], [fx + a * 0.26 + side * current * 0.13, fy + 0.06 - h]], [0.026, 0.024, 0.004], 0.013);
        }
        drawSeahorse(spot, breed, skin, turns, sleepRoll < 0.16, (over) => {
          // Where the tail passes behind, the stem is drawn once more over it
          for (let k = 0; k < turns - 0.75; k++) {
            const r = START * Math.exp(-TIGHT * TAU * (k + 0.75));
            const half = 0.055 * (r / 0.15) ** 0.7;
            const on = CENTER[0] + push * 0.25 * (r / 0.54);
            over.clip((c) => c.rect(on - 0.09, CENTER[1] - r - half, 0.18, half * 2), () => drawHolder(over, holder, path, color, second, curl, side));
          }
        });
        if (breed.belly > 0.2) for (const [k, [bx, by]] of ([[-0.34, 0.06], [-0.47, -0.12], [-0.42, 0.24]] as Dot[]).entries()) {
          // A father sends out the young from his pouch
          spot.at(bx, by, 0.12 - k * 0.01, (baby) => drawSeahorse(baby, BREEDS[0], skin, 1.4, false), (k - 1) * 0.4, false, 0.03);
        }
        drawBubbles(spot, [[-0.44 - wobble * 0.04, -0.66, 0.035], [-0.5, -0.78, 0.022], [-0.44, -0.87, 0.028]]);
      }, tilt, mirror, 0.016);
    };

    interface Thing {
      y: number;
      draw: () => void;
    }
    const things: Thing[] = [];
    const first = Math.floor(breedRoll * BREEDS.length);
    const color0 = Math.floor(colorTurn * brights.length);
    for (const { x: px, y: py, r: pr, tier, rand: own } of [{ ...hero, tier: 0, rand: heroRand }, ...tossed]) {
      const [x, y, r] = [(px - width / 2) / unit, (py - height / 2) / unit, pr / unit];
      const [kindRoll, tint, mirrorRoll, turn, dx, dy] = rolls(own, 6);
      if (!inPicture(x, y, r * 1.35)) continue;
      const upstream = flow > 0;
      if (tier === 4) {
        const color = toned(look, pick(coats, tint), night ? 0.66 : 0.54);
        const pale = light(look, color, 0.6);
        things.push({ y: y - 9, draw: () => {
          if (kindRoll < 0.34) pen.at(x, y, r * 1.15, (baby) => drawSeahorse(baby, BREEDS[Math.floor(tint * 97) % 4], skinOf(Math.floor(tint * 31), BREEDS[0]), 1.3 + curl * 0.6, false), (turn - 0.5) * 0.7, mirrorRoll < 0.5, 0.03);
          else if (kindRoll < 0.56) pen.at(x, y, r, (item) => drawShrimp(item, color, pale), (turn - 0.5) * 0.8, mirrorRoll < 0.5, 0.06);
          else if (kindRoll < 0.68) pen.at(x, y, r * 0.8, (item) => drawShell(item, color, pale), (turn - 0.5) * 0.9, false, 0.07);
          else if (kindRoll < 0.8) pen.at(x, y, r * 0.95, (item) => drawStarfish(item, color, pale), turn * TAU, false, 0.07);
          else pen.at(x, y, r, (item) => drawBubbles(item, [[-0.2, 0.4, 0.36], [0.34 + dx * 0.2, -0.05, 0.22], [0.0, -0.5 - dy * 0.2, 0.28]]));
        } });
        continue;
      }
      // Neighbours are far apart in this count, so they differ in kind and colour
      const step = Math.abs(Math.round(x / 0.42) * 5 + Math.round(y / 0.4) * 2 + tier);
      const size = r * (tier === 0 ? 1.03 : 1.1);
      const facing = mirrorRoll < 0.78 ? !upstream : upstream;
      if (tier === 0 && kindRoll < (pairRoll < 0.6 && pr === hero.r ? 1 : 0.25)) {
        // A couple, face to face. The stem that bends towards the other one passes behind it.
        const small = size * 0.88;
        for (const s of [-1, 1]) things.push({ y: y + small + s * flow * 0.02, draw: () => drawOne(x + s * small * 0.5, y + s * 0.012, small, color0 + step + (s > 0 ? 1 : 0), first + step + (s > 0 ? 3 : 0), s < 0, own) });
      } else things.push({ y: y + size, draw: () => drawOne(x, y, size, color0 + step, first + step, facing, own) });
    }
    things.sort((a, b) => a.y - b.y);
    for (const { draw } of things) draw();
    ctx.restore();
  },
};
