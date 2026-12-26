import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dumplingSize', label: 'Dumpling Size', min: 0.85, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pleats', label: 'Pleats', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'helpers', label: 'Helpers', min: 0.55, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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

interface Kit {
  look: Look;
  ink: string;
  table: string;
  flour: string;
  bamboo: string;
  wood: string;
  green: string;
  red: string;
  gold: string;
  pink: string;
  steel: string;
  doughs: readonly string[];
  sleeves: readonly string[];
  skins: readonly string[];
  furs: readonly string[];
  /** Folds along the edge of one dumpling */
  folds: number;
}

// ── Dumplings. One unit wide, they lie on y = 0.12 ─────────

const [ARC_X, ARC_Y] = [0.5, 0.44];
const onArc = (a: number, r: number): Dot => [-Math.cos(a) * ARC_X * r, -Math.sin(a) * ARC_Y * r];
/** A half moon with a folded edge */
function halfMoon(p: Pen, kit: Kit, x: number, y: number, size: number, dough: string, turn = 0, face?: (q: Pen) => void) {
  const { look, folds } = kit;
  p.at(x, y, size, (q) => {
    const shade = deep(look, dough, 0.2);
    const n = folds;
    // The edge
    q.form(light(look, dough, 0.3), (c) => {
      c.moveTo(-0.5, 0.04);
      for (let i = 0; i < n; i++) {
        const [a, b] = [(i / n) * Math.PI, ((i + 1) / n) * Math.PI];
        c.lineTo(...onArc(a, 1));
        c.quadraticCurveTo(...onArc(mix(a, b, 0.4), 1.17), ...onArc(b, 1.01));
      }
      c.lineTo(0.5, 0.04);
      c.closePath();
    });
    // The belly
    q.form(dough, (c) => {
      c.moveTo(-0.47, 0);
      c.bezierCurveTo(-0.44, -0.46, 0.44, -0.46, 0.47, 0);
      c.bezierCurveTo(0.42, 0.16, -0.42, 0.16, -0.47, 0);
      c.closePath();
    });
    q.blob(shade, [[-0.45, 0.01], [-0.2, 0.06], [0.1, 0.055], [0.36, -0.03], [0.46, -0.02], [0.3, 0.1], [0, 0.125], [-0.3, 0.1]], 0);
    // Folds run from the edge into the belly
    q.ctx.fillStyle = shade;
    q.ctx.beginPath();
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI;
      if (i === 0 || i === n) continue;
      const lean = 0.4 / n;
      q.ctx.moveTo(...onArc(a - 0.02, 1.02));
      q.ctx.quadraticCurveTo(...onArc(a + lean * 1.6, 0.88), ...onArc(a + lean * 2.4, 0.6));
      q.ctx.quadraticCurveTo(...onArc(a + lean * 0.4, 0.82), ...onArc(a - 0.09, 1.0));
      q.ctx.closePath();
    }
    q.ctx.fill();
    q.disc(light(look, dough, 0.6), -0.18, -0.13, 0.1, 0.045, -0.4);
    face?.(q);
  }, turn, false, 0.03);
}
/** A round purse, gathered on top */
function purse(p: Pen, kit: Kit, x: number, y: number, size: number, dough: string, turn = 0, face?: (q: Pen) => void) {
  const { look, folds } = kit;
  p.at(x, y, size, (q) => {
    const shade = deep(look, dough, 0.2);
    q.form(dough, (c) => {
      c.moveTo(-0.08, -0.42);
      c.bezierCurveTo(-0.2, -0.32, -0.46, -0.26, -0.44, -0.04);
      c.bezierCurveTo(-0.42, 0.16, 0.42, 0.16, 0.44, -0.04);
      c.bezierCurveTo(0.46, -0.26, 0.2, -0.32, 0.08, -0.42);
      c.closePath();
    });
    q.blob(shade, [[-0.42, 0.0], [-0.1, 0.06], [0.2, 0.03], [0.42, -0.12], [0.42, 0.02], [0.24, 0.1], [0, 0.12], [-0.26, 0.1]], 0);
    const n = Math.round(folds * 0.75);
    q.ctx.fillStyle = shade;
    q.ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const u = ((i + 0.5) / n) * 2 - 1;
      const [bx, by] = [u * 0.4, -0.1 - (1 - u * u) * 0.08];
      q.ctx.moveTo(u * 0.07 - 0.008, -0.4);
      q.ctx.quadraticCurveTo(u * 0.26 + 0.02, -0.3, bx, by);
      q.ctx.quadraticCurveTo(u * 0.26 - 0.045, -0.3, u * 0.07 + 0.012, -0.4);
      q.ctx.closePath();
    }
    q.ctx.fill();
    q.form(light(look, dough, 0.3), (c) => {
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * TAU;
        const [px, py] = [Math.cos(a) * 0.11, -0.45 + Math.sin(a) * 0.05];
        const b = ((i + 1) / 7) * TAU;
        if (i === 0) c.moveTo(px, py);
        c.quadraticCurveTo(Math.cos((a + b) / 2) * 0.17, -0.45 + Math.sin((a + b) / 2) * 0.09, Math.cos(b) * 0.11, -0.45 + Math.sin(b) * 0.05);
      }
      c.closePath();
    });
    q.arc(shade, 0.022, 0, -0.45, 0.045, 0.4, 4.6);
    q.disc(light(look, dough, 0.6), -0.2, -0.12, 0.09, 0.04, -0.4);
    face?.(q);
  }, turn, false, 0.03);
}

// ── Hands. The wrist is at (0, 0), the fingers point up, the thumb is on the left ─────────

interface Grip {
  /** How far the fingers bend towards the thumb */
  curl?: number;
  /** How far they stand apart */
  fan?: number;
  /** 1 = as long as they are */
  long?: number;
  nails?: boolean;
  thumb?: readonly Dot[] | null;
}
const THUMB: readonly Dot[] = [[-0.07, -0.07], [-0.145, -0.13], [-0.165, -0.215]];
function hand(p: Pen, kit: Kit, skin: string, { curl = 0, fan = 0.12, long = 1, nails = true, thumb = THUMB }: Grip = {}) {
  const { look } = kit;
  const nail = light(look, skin, 0.5);
  const back = deep(look, skin, 0.12);
  const fingers = [[-0.072, 0.15], [-0.024, 0.175], [0.025, 0.165], [0.071, 0.13]] as const;
  fingers.forEach(([x, reach], i) => {
    const a = (i - 1.5) * fan;
    const l = reach * long;
    const joint: Dot = [x + Math.sin(a) * l * 0.55 - curl * 0.02, -0.18 - Math.cos(a) * l * 0.55];
    const tip: Dot = [x + Math.sin(a) * l - curl * 0.085, -0.18 - Math.cos(a) * l * (1 - curl * 0.35)];
    p.limb(i % 2 ? skin : lerpColor(skin, back, 0.4), [[x, -0.15], joint, tip], [0.027, 0.0255, 0.022]);
    if (nails) p.disc(nail, tip[0], tip[1] - 0.006, 0.0125, 0.016, a - curl * 0.5);
  });
  p.blob(skin, [[-0.07, 0.03], [-0.096, -0.09], [-0.098, -0.18], [0, -0.21], [0.098, -0.175], [0.094, -0.08], [0.066, 0.03]]);
  for (const x of [-0.048, 0.0, 0.048]) p.line(back, 0.012, [x, -0.19], [x, -0.16]);
  if (thumb) thumbOf(p, kit, skin, thumb, nails);
}
function thumbOf(p: Pen, kit: Kit, skin: string, line: readonly Dot[] = THUMB, nail = true) {
  p.limb(skin, line, line.map((_, i) => 0.034 - i * 0.0035));
  // No edge between the ball of the thumb and the hand
  p.disc(skin, line[0][0] + 0.02, line[0][1] + 0.005, 0.034, 0.045);
  const [a, b] = [line[line.length - 2], line[line.length - 1]];
  if (nail) p.disc(light(kit.look, skin, 0.5), b[0], b[1] - 0.004, 0.014, 0.018, Math.atan2(b[0] - a[0], a[1] - b[1]));
}
interface Arm {
  skin: string;
  cloth: string;
  trim: string;
  pattern: number;
  size: number;
}
/** Sleeve from below the picture to the wrist, and the way the hand looks from there */
function sleeve(p: Pen, kit: Kit, { skin, cloth, trim, pattern, size }: Arm, from: Dot, wrist: Dot) {
  const turn = Math.atan2(wrist[0] - from[0], from[1] - wrist[1]);
  const long = Math.hypot(wrist[0] - from[0], wrist[1] - from[1]);
  p.at(from[0], from[1], 1, (q) => {
    const w = 0.105 * size;
    q.limb(skin, [[0, -long * 0.6], [0, -long]], [0.066 * size, 0.058 * size]);
    const end = -long + 0.1 * size;
    const shape = (c: Ctx) => {
      c.moveTo(-w * 1.25, 0.1);
      c.quadraticCurveTo(-w * 1.1, end * 0.5, -w, end);
      c.lineTo(w, end);
      c.quadraticCurveTo(w * 1.1, end * 0.5, w * 1.25, 0.1);
      c.closePath();
    };
    q.form(cloth, shape);
    q.clip(shape, () => {
      if (pattern === 0) for (let y = 0.06; y > end; y -= 0.06) q.line(trim, 0.02, [-w * 1.3, y], [w * 1.3, y]);
      else if (pattern === 1) for (let k = 0; k < 24; k++) q.disc(trim, -w + ((k % 4) + ((k >> 2) % 2) * 0.5) * w * 0.62, 0.06 - (k >> 2) * 0.075, 0.017);
      else if (pattern === 2) for (const x of [-0.7, -0.1, 0.5]) q.line(trim, 0.018, [x * w * 1.1, 0.1], [x * w, end]);
      else if (pattern === 3) for (let k = 0; k < 9; k++) {
        const [fx, fy] = [(k % 2 ? 0.45 : -0.4) * w, 0.05 - k * 0.055];
        for (let j = 0; j < 5; j++) q.disc(trim, ...polar(0.016, j * 1.257, fx, fy), 0.0125);
        q.disc(kit.gold, fx, fy, 0.009);
      }
    });
    q.box(pattern === 4 ? kit.look.pale : trim, -w * 1.08, end - 0.02, w * 2.16, 0.055, 0.02);
  }, turn);
  return turn;
}

// ── What they do. A place is about 1.1 wide. The middle of the work is (0, −0.48), arms come from below ─────────

interface Place {
  p: Pen;
  kit: Kit;
  arm: Arm;
  dough: string;
  n: number;
}
/** Both hands of one person, turned to the middle. `hold` lies between fingers and thumbs */
function pair({ p, kit, arm }: Place, wrists: readonly [Dot, Dot], turns: readonly [number, number], grips: readonly [Grip, Grip], hold?: () => void, thumbs = true) {
  const { size, skin } = arm;
  const froms: readonly [Dot, Dot] = [[wrists[0][0] - 0.1, 0.22], [wrists[1][0] + 0.1, 0.22]];
  const at = (side: 0 | 1, draw: (q: Pen) => void) => p.at(...wrists[side], size, draw, turns[side], side === 0);
  for (const side of [0, 1] as const) {
    sleeve(p, kit, arm, froms[side], wrists[side]);
    at(side, (q) => hand(q, kit, skin, { ...grips[side], thumb: hold && thumbs ? null : grips[side].thumb }));
  }
  hold?.();
  if (hold && thumbs) for (const side of [0, 1] as const) at(side, (q) => thumbOf(q, kit, skin, grips[side].thumb ?? THUMB, grips[side].nails ?? true));
}
const wrapper = (p: Pen, kit: Kit, dough: string, x: number, y: number, r: number, filling = true) => {
  p.ball(light(kit.look, dough, 0.25), x, y, r, r * 0.94);
  p.arc(deep(kit.look, dough, 0.16), 0.014, x, y, r * 0.82, 0.3, 2.4);
  if (!filling) return;
  const meat = near(kit.look, 14, 0.58);
  p.blob(meat, [[x - r * 0.4, y + 0.01], [x - r * 0.2, y - r * 0.32], [x + r * 0.24, y - r * 0.3], [x + r * 0.42, y + 0.02], [x + r * 0.1, y + r * 0.26], [x - r * 0.26, y + r * 0.22]]);
  for (let k = 0; k < 7; k++) p.disc(k % 3 ? kit.green : kit.gold, x + Math.cos(k * 2.4) * r * 0.22, y + Math.sin(k * 2.4) * r * 0.16, 0.013, 0.009, k);
};
const hedgehogFace = (kit: Kit, dough: string) => (q: Pen) => {
  const { ink, look } = kit;
  // Spines cut with scissors
  for (let row = 0; row < 4; row++) for (let k = 0; k < 7; k++) {
    const [x, y] = [-0.38 + k * 0.095 + (row % 2) * 0.045, -0.33 + row * 0.095 + Math.abs(k - 3) * 0.018];
    q.poly(light(look, dough, 0.45), [[x - 0.03, y + 0.03], [x - 0.035, y - 0.07], [x + 0.036, y + 0.02]], 0.014);
  }
  q.blob(light(look, dough, 0.35), [[0.2, -0.24], [0.42, -0.16], [0.62, 0.0], [0.4, 0.09], [0.2, 0.06]]);
  q.ball(ink, 0.61, -0.005, 0.035);
  q.disc(ink, 0.38, -0.08, 0.03);
  q.disc(look.pale, 0.39, -0.09, 0.01);
  q.arc(ink, 0.016, 0.46, 0.0, 0.05, 0.4, 2.2);
  q.disc(kit.pink, 0.33, -0.01, 0.04, 0.028);
};
const uncleFace = (kit: Kit) => (q: Pen) => {
  const { ink } = kit;
  q.disc(kit.pink, -0.26, -0.03, 0.055, 0.04);
  q.disc(kit.pink, 0.26, -0.03, 0.055, 0.04);
  for (const s of [-1, 1]) {
    q.limb(ink, [[s * 0.06, -0.225], [s * 0.14, -0.26], [s * 0.23, -0.225]], [0.014, 0.024, 0.01], 0);
    q.ball(light(kit.look, kit.steel, 0.5), s * 0.135, -0.125, 0.085, 0.075, 0, 0);
    q.arc(ink, 0.024, s * 0.135, -0.125, 0.085, 0, TAU);
    q.arc(ink, 0.022, s * 0.135, -0.11, 0.035, Math.PI * 1.1, Math.PI * 1.9);
    q.limb(ink, [[0, -0.01], [s * 0.1, 0.01], [s * 0.21, -0.035]], [0.035, 0.034, 0.008], 0);
  }
  q.line(ink, 0.02, [-0.05, -0.13], [0.05, -0.13]);
  q.ball(kit.pink, 0, -0.06, 0.045, 0.036);
  q.arc(ink, 0.02, 0, 0.02, 0.05, 0.3, 2.8);
};

const WORK: readonly ((place: Place) => void)[] = [
  (place) => { // Folds the edge
    const { p, kit, dough } = place;
    pair(place, [[-0.31, -0.2], [0.31, -0.2]], [0.5, -0.5], [{ curl: 0.6 }, { curl: 0.6 }], () => halfMoon(p, kit, 0, -0.38, 0.56, dough));
  },
  (place) => { // Rolls the dough
    const { p, kit, dough } = place;
    p.ball(light(kit.look, dough, 0.2), 0, -0.52, 0.36, 0.25);
    p.arc(deep(kit.look, dough, 0.16), 0.014, 0, -0.5, 0.29, 0.5, 2.6);
    for (const s of [-1, 1]) p.limb(kit.red, [[s * 0.3, -0.42], [s * 0.47, -0.42]], [0.026, 0.032]);
    p.box(kit.wood, -0.32, -0.485, 0.64, 0.13, 0.05);
    p.flat(light(kit.look, kit.wood, 0.35), -0.29, -0.468, 0.58, 0.028, 0.012);
    pair(place, [[-0.28, -0.16], [0.28, -0.16]], [0.12, -0.12], [{ curl: 0.25, long: 0.72, fan: 0.05 }, { curl: 0.25, long: 0.72, fan: 0.05 }]);
  },
  (place) => { // A spoon of filling
    const { p, kit, dough, n } = place;
    const { size, skin } = place.arm;
    sleeve(p, kit, place.arm, [-0.44, 0.22], [-0.3, -0.18]);
    p.at(-0.3, -0.18, size, (q) => hand(q, kit, skin, { fan: 0.2, nails: false, thumb: null }), 0.5, true);
    wrapper(p, kit, dough, -0.12, -0.45, 0.205);
    p.at(-0.3, -0.18, size, (q) => thumbOf(q, kit, skin, [[-0.07, -0.07], [-0.15, -0.1], [-0.2, -0.17]]), 0.5, true);
    // Spoon
    p.line(kit.ink, 0.034, [0.36, -0.33], [0.07, -0.6]);
    p.line(kit.steel, 0.02, [0.36, -0.33], [0.07, -0.6]);
    p.ball(kit.steel, 0.035, -0.63, 0.07, 0.05, 0.75);
    p.disc(near(kit.look, 14, 0.58), 0.03, -0.64, 0.045, 0.03, 0.75);
    sleeve(p, kit, place.arm, [0.44, 0.22], [0.36, -0.14]);
    p.at(0.36, -0.14, size, (q) => hand(q, kit, skin, { curl: 1, long: 0.7, fan: 0.02, thumb: [[-0.07, -0.07], [-0.13, -0.15], [-0.09, -0.24]] }), -0.3 - (n % 2) * 0.05);
  },
  (place) => { // Gathers a purse
    const { p, kit, dough } = place;
    const thumb: readonly Dot[] = [[-0.07, -0.07], [-0.13, -0.17], [-0.12, -0.27]];
    pair(place, [[-0.3, -0.24], [0.3, -0.24]], [0.4, -0.4], [{ curl: 0.9, long: 0.85, thumb }, { curl: 0.9, long: 0.85, thumb }], () => purse(p, kit, 0, -0.38, 0.66, dough));
  },
  (place) => { // Faster than the eye
    const { p, kit, dough, arm } = place;
    const ghosts: readonly (readonly [number, number, number])[] = [[-0.42, -0.5, 0.1], [-0.36, -0.34, 0.75], [0.42, -0.5, -0.1], [0.36, -0.34, -0.75]];
    for (const [x, y, turn] of ghosts) {
      p.ctx.globalAlpha = 0.5;
      p.at(x, y, arm.size * 0.96, (q) => hand(q, kit, light(kit.look, arm.skin, 0.2), { curl: 0.4, fan: 0.2 }), turn, x < 0);
      p.ctx.globalAlpha = 1;
    }
    for (const s of [-1, 1]) for (const r of [0.47, 0.55, 0.63]) p.arc(withAlpha(kit.flour, 0.8), 0.016, 0, -0.42, r, s > 0 ? -0.75 : Math.PI - 0.1, s > 0 ? 0.1 : Math.PI + 0.75);
    for (const [k, [x, y]] of ([[-0.3, -0.84], [-0.02, -0.92], [0.27, -0.85]] as const).entries()) halfMoon(p, kit, x, y + 0.04, 0.25, dough, (k - 1) * 0.35);
    pair(place, [[-0.27, -0.2], [0.27, -0.2]], [0.5, -0.5], [{ curl: 0.6 }, { curl: 0.6 }], () => halfMoon(p, kit, 0, -0.36, 0.48, dough));
  },
  (place) => { // A child and a hedgehog
    const { p, kit, dough } = place;
    const small = { ...place, arm: { ...place.arm, size: place.arm.size * 0.8, pattern: 0 } };
    halfMoon(p, kit, -0.04, -0.46, 0.56, dough, 0, hedgehogFace(kit, dough));
    pair(small, [[-0.3, -0.2], [0.27, -0.17]], [0.24, -0.34], [{ fan: 0.26 }, { fan: 0.26 }]);
    p.ctx.fillStyle = kit.flour;
    p.ctx.beginPath();
    for (let k = 0; k < 12; k++) {
      const [x, y] = polar(0.36 + (k % 3) * 0.05, k * 0.62 + 2.9, 0, -0.5);
      p.ctx.moveTo(x + 0.02, y);
      p.ctx.arc(x, y, 0.012 + (k % 3) * 0.006, 0, TAU);
    }
    p.ctx.fill();
  },
  (place) => { // Looks like the uncle
    const { p, kit, dough } = place;
    pair(place, [[-0.36, -0.24], [0.36, -0.24]], [0.42, -0.42], [{ curl: 0.5, thumb: [[-0.07, -0.07], [-0.14, -0.1], [-0.19, -0.16]] }, { curl: 0.5, thumb: [[-0.07, -0.07], [-0.14, -0.1], [-0.19, -0.16]] }], () => halfMoon(p, kit, 0, -0.44, 0.68, dough, 0, uncleFace(kit)));
    for (const a of [-2.5, -2.0, -1.57, -1.14, -0.64]) p.line(kit.gold, 0.02, polar(0.42, a, 0, -0.42), polar(0.48, a, 0, -0.42));
  },
  (place) => { // It snows flour
    const { p, kit, dough } = place;
    p.ball(light(kit.look, dough, 0.15), -0.06, -0.38, 0.24, 0.17);
    p.arc(deep(kit.look, dough, 0.18), 0.018, -0.02, -0.4, 0.13, 0.4, 2.2);
    p.disc(withAlpha(kit.flour, 0.75), -0.04, -0.47, 0.17, 0.07);
    sleeve(p, kit, place.arm, [-0.44, 0.22], [-0.32, -0.14]);
    p.at(-0.32, -0.14, place.arm.size, (q) => hand(q, kit, place.arm.skin, { curl: 0.3, fan: 0.1 }), 0.5, true);
    sleeve(p, kit, place.arm, [0.5, 0.22], [0.36, -0.44]);
    p.at(0.36, -0.44, place.arm.size, (q) => hand(q, kit, place.arm.skin, { curl: 1, long: 0.85, fan: 0.06, thumb: [[-0.07, -0.07], [-0.15, -0.14], [-0.15, -0.24]] }), -0.75);
    p.ctx.fillStyle = kit.flour;
    p.ctx.beginPath();
    for (let k = 0; k < 34; k++) {
      const [x, y] = [0.06 + Math.sin(k * 2.4) * (0.05 + (k / 34) * 0.2) - 0.04, -0.66 + (k / 34) * 0.24];
      p.ctx.moveTo(x + 0.02, y);
      p.ctx.arc(x, y, 0.008 + (k % 4) * 0.004, 0, TAU);
    }
    p.ctx.fill();
  },
  (place) => { // Chops herbs
    const { p, kit } = place;
    p.box(light(kit.look, kit.wood, 0.3), -0.42, -0.72, 0.84, 0.36, 0.05);
    p.line(deep(kit.look, kit.wood, 0.1), 0.012, [-0.36, -0.62], [0.36, -0.62]);
    for (const [k, y] of [-0.6, -0.545, -0.49, -0.435].entries()) {
      p.line(deep(kit.look, kit.green, 0.35), 0.046, [-0.38, y], [0.0, y + (k % 2) * 0.012]);
      p.line(k % 2 ? kit.green : light(kit.look, kit.green, 0.3), 0.032, [-0.38, y], [0.0, y + (k % 2) * 0.012]);
      p.line(kit.look.pale, 0.032, [-0.4, y], [-0.33, y]);
    }
    for (let k = 0; k < 12; k++) p.ball(k % 3 ? kit.green : light(kit.look, kit.green, 0.4), 0.16 + (k % 4) * 0.065, -0.61 + ((k * 5) % 7) * 0.027, 0.02, 0.018, 0, 0.01);
    sleeve(p, kit, place.arm, [-0.46, 0.22], [-0.26, -0.2]);
    p.at(-0.26, -0.2, place.arm.size, (q) => hand(q, kit, place.arm.skin, { curl: 0.9, long: 0.7, fan: 0.04 }), 0.3, true);
    // A broad knife
    p.poly(kit.steel, [[0.055, -0.7], [0.115, -0.7], [0.115, -0.36], [0.055, -0.36]]);
    p.flat(light(kit.look, kit.steel, 0.5), 0.065, -0.69, 0.016, 0.32);
    p.limb(kit.wood, [[0.09, -0.35], [0.12, -0.19]], [0.026, 0.03]);
    sleeve(p, kit, place.arm, [0.42, 0.22], [0.2, -0.1]);
    p.at(0.2, -0.1, place.arm.size, (q) => hand(q, kit, place.arm.skin, { curl: 1, long: 0.55, fan: 0.03, thumb: [[-0.07, -0.07], [-0.13, -0.13], [-0.1, -0.21]] }), -0.25);
  },
  ({ p, kit, dough, n }) => { // The cat has helped
    const fur = kit.furs[wrap(n, kit.furs.length)];
    const { look, ink, pink } = kit;
    p.at(0, -0.02, 0.92, (q) => {
      q.blob(fur, [[-0.3, 0.3], [-0.3, -0.1], [-0.16, -0.36], [0.16, -0.36], [0.3, -0.1], [0.3, 0.3]]);
      for (const s of [-1, 1]) {
        q.poly(fur, [[s * 0.1, -0.68], [s * 0.27, -0.9], [s * 0.31, -0.55]]);
        q.facet(pink, [s * 0.17, -0.71], [s * 0.25, -0.82], [s * 0.27, -0.63]);
      }
      q.ball(fur, 0, -0.5, 0.32, 0.27);
      for (const dx of [-0.07, 0, 0.07]) q.line(deep(look, fur, 0.35), 0.026, [dx, -0.75], [dx * 0.8, -0.67]);
      // Flour on the nose
      q.blob(kit.flour, [[-0.13, -0.42], [-0.08, -0.53], [0.02, -0.56], [0.1, -0.5], [0.15, -0.41], [0.07, -0.34], [-0.07, -0.33]], 0);
      for (const [x, y] of [[-0.22, -0.4], [0.21, -0.58], [0.24, -0.38]]) q.disc(kit.flour, x, y, 0.022);
      q.poly(pink, [[-0.035, -0.475], [0.035, -0.475], [0, -0.435]], 0.012);
      for (const s of [-1, 1]) {
        q.arc(ink, 0.018, s * 0.035, -0.425, 0.035, 0.2, 2.9);
        q.ball(look.pale, s * 0.13, -0.55, 0.055, 0.05, 0, 0.014);
        q.disc(ink, s * 0.13 + 0.012, -0.545, 0.02, 0.04);
        for (const dy of [0, 0.045]) q.line(ink, 0.009, [s * 0.17, -0.42 + dy], [s * 0.36, -0.45 + dy * 1.9]);
      }
      // One paw on the loot
      halfMoon(q, kit, 0.36, -0.1, 0.4, dough, 0.12);
      q.limb(fur, [[0.1, 0.1], [0.2, -0.04], [0.32, -0.1]], [0.08, 0.075, 0.07]);
      for (const x of [0.32, 0.36]) q.line(ink, 0.012, [x, -0.09], [x + 0.03, -0.12]);
      q.limb(fur, [[-0.12, 0.2], [-0.2, 0.04], [-0.2, -0.08]], [0.08, 0.07, 0.07]);
    });
    // Paw prints
    for (const [x, y] of [[-0.42, -0.62], [-0.48, -0.42]]) {
      p.disc(kit.flour, x, y, 0.032, 0.026);
      for (const dx of [-0.03, 0, 0.03]) p.disc(kit.flour, x + dx, y - 0.038 + Math.abs(dx) * 0.4, 0.011);
    }
  },
];

// ── Between the places ─────────

const THINGS: readonly ((p: Pen, kit: Kit) => void)[] = [
  (p, kit) => { // Bowl of filling with a spoon
    p.ball(kit.sleeves[0], 0, 0, 0.17, 0.15);
    p.disc(light(kit.look, kit.sleeves[0], 0.5), 0, -0.01, 0.145, 0.125);
    p.disc(near(kit.look, 14, 0.56), 0, 0, 0.12, 0.1);
    for (let k = 0; k < 13; k++) p.disc(k % 3 ? kit.green : kit.gold, ...polar(0.03 + (k % 4) * 0.02, k * 2.4), 0.013, 0.008, k);
  },
  (p, kit) => { // Bunch of herbs
    for (let k = -2; k <= 2; k++) {
      p.curve(kit.green, 0.018, [[0, 0.16], [k * 0.02, 0.02], [k * 0.06, -0.12]]);
      for (const [dx, dy] of [[0, -0.15], [-0.03, -0.1], [0.03, -0.09]]) p.ball(k % 2 ? kit.green : light(kit.look, kit.green, 0.25), k * 0.06 + dx, dy, 0.035, 0.028, k, 0.01);
    }
    p.line(kit.red, 0.028, [-0.025, 0.06], [0.025, 0.06]);
  },
  (p, kit) => { // Sauce and sticks
    p.ball(kit.look.pale, 0, 0, 0.13, 0.115);
    p.disc(lerpColor(kit.ink, kit.red, 0.35), 0, 0.005, 0.095, 0.08);
    p.disc(kit.gold, -0.03, -0.02, 0.02, 0.012);
    for (const dy of [0, 0.045]) {
      p.line(deep(kit.look, kit.red, 0.5), 0.034, [-0.17, 0.15 + dy], [0.18, 0.1 + dy]);
      p.line(kit.red, 0.022, [-0.17, 0.15 + dy], [0.18, 0.1 + dy]);
    }
  },
  (p, kit) => { // Ginger and garlic
    p.blob(light(kit.look, kit.bamboo, 0.15), [[-0.16, 0.05], [-0.1, -0.05], [-0.03, -0.12], [0.02, -0.04], [0.1, -0.08], [0.13, 0.02], [0.02, 0.09]]);
    for (const x of [-0.08, 0.0, 0.06]) p.arc(deep(kit.look, kit.bamboo, 0.2), 0.01, x, 0.0, 0.03, 0.6, 2.4);
    p.blob(kit.look.pale, [[0.12, 0.0], [0.19, 0.1], [0.12, 0.17], [0.05, 0.1]]);
    p.line(deep(kit.look, kit.look.pale, 0.3), 0.01, [0.12, 0.02], [0.12, 0.15]);
  },
  (p, kit) => { // Bag of flour
    p.blob(light(kit.look, kit.sleeves[1 % kit.sleeves.length], 0.6), [[-0.12, 0.16], [-0.14, -0.05], [-0.1, -0.15], [0.1, -0.15], [0.14, -0.05], [0.12, 0.16]]);
    p.disc(kit.flour, 0, -0.14, 0.09, 0.035);
    for (const s of [-1, 0, 1]) p.line(kit.bamboo, 0.014, [0, 0.12], [s * 0.05, -0.02]);
    for (const [x, y] of [[-0.05, 0.0], [0.05, 0.0], [0, -0.05], [-0.03, 0.04], [0.03, 0.04]]) p.disc(kit.gold, x, y, 0.017, 0.024, x * 5);
  },
];

// scheme-mode: semantic — bg tints the dough, foregrounds dye table, sleeves and dough
export const dumplingPleatMakers: PatternGenerator = {
  name: 'dumpling-pleat-makers',
  displayName: 'Dumpling Pleat Makers',
  description:
    'A family makes dumplings: careful hands fold scalloped edges, trays fill in waves, a child shapes a hedgehog, an aunt is faster than the eye, one dumpling looks like the uncle, flour snows and the cat has a white nose.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dumplingSize = getParam(options, paramDefs, 'dumplingSize');
    const pleats = getParam(options, paramDefs, 'pleats');
    const helpers = getParam(options, paramDefs, 'helpers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 74) * dumplingSize;
    const [slideX, slideY, firstTone, firstWork, firstTable] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const trayAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const base = brights[0];
    const hued = (hue: number, level: number) => (single ? toned(look, base, level) : near(look, hue, level));
    const tableHue = [205, 165, 262][Math.floor(firstTable * 3)];
    const table = hued(tableHue, night ? 0.24 : 0.42);
    const kit: Kit = {
      look,
      ink: lerpColor(ink, base, 0.06),
      table,
      flour: night ? light(look, table, 0.86) : lerpColor(pale, '#ffffff', 0.45),
      bamboo: hued(40, 0.66),
      wood: hued(26, 0.52),
      green: hued(130, 0.54),
      red: hued(6, 0.5),
      gold: hued(46, 0.76),
      pink: hued(355, 0.7),
      steel: lerpColor(pale, ink, 0.34),
      doughs: single
        ? [0.94, 0.84, 0.9, 0.78].map((level) => toned(look, base, level))
        : [lerpColor(pale, hued(42, 0.8), 0.24), lerpColor(pale, hued(130, 0.7), 0.42), lerpColor(pale, hued(45, 0.78), 0.55), lerpColor(pale, hued(350, 0.7), 0.42), lerpColor(pale, hued(280, 0.66), 0.4)],
      sleeves: single ? [0.36, 0.6, 0.26, 0.74].map((level) => toned(look, base, level)) : brights.map((color, i) => toned(look, color, [0.5, 0.62, 0.42, 0.56][i % 4])),
      skins: look.skins,
      furs: [hued(28, 0.6), lerpColor(ink, pale, 0.36), hued(40, 0.72)],
      folds: 6 + Math.round(pleats * 9),
    };
    const { doughs, sleeves } = kit;

    // Bands: a table where hands work, then trays full of dumplings
    const [WORK_HIGH, TRAY_HIGH, STEP, TRAY] = [1.0, 0.92, 1.07, 2.32];
    const DOWN = WORK_HIGH + TRAY_HIGH;
    const offY = -0.94 + (slideY - 0.5) * 0.3;
    pen.flat(table, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let row = Math.floor((-halfY - offY) / DOWN) - 1; offY + row * DOWN - 0.1 < halfY; row++) {
      const top = offY + row * DOWN;
      const bottom = top + WORK_HIGH;
      if (bottom + TRAY_HIGH < -halfY - 0.1) continue;
      const offX = (slideX + row * 0.37) * STEP * 10;
      // Boards of the table
      for (let k = 0; k < 6; k++) {
        const y = top + 0.02 + k * 0.32;
        pen.line(deep(look, table, 0.22), 0.012, [-halfX - 0.1, y], [halfX + 0.1, y]);
        for (let i = Math.floor((-halfX - offX) / 1.7) - 1; i * 1.7 + offX < halfX + 1; i++) {
          const x = offX + (i + ((k * 0.37 + row * 0.21) % 1)) * 1.7;
          pen.line(deep(look, table, 0.22), 0.012, [x, y], [x, y + 0.32]);
          pen.curve(light(look, table, 0.12), 0.01, [[x + 0.3, y + 0.13], [x + 0.6, y + 0.17], [x + 1.1, y + 0.12]]);
        }
      }
      const [first, last] = [Math.floor((-halfX - offX) / STEP) - 1, Math.ceil((halfX - offX) / STEP)];
      // Flour everywhere
      for (let i = first; i <= last; i++) {
        const own = rolls(placeAt(row, i, 1), 6);
        const x = offX + (i + 0.5) * STEP;
        pen.blob(withAlpha(kit.flour, night ? 0.14 : 0.24), [[x - 0.44, bottom - 0.52], [x - 0.2, bottom - 0.82], [x + 0.2, bottom - 0.84 + own[0] * 0.1], [x + 0.46, bottom - 0.56], [x + 0.3, bottom - 0.2], [x - 0.3, bottom - 0.18]], 0);
        ctx.fillStyle = withAlpha(kit.flour, 0.85);
        ctx.beginPath();
        for (let k = 0; k < 22; k++) {
          const [fx, fy] = [x + (((k * 0.618 + own[1]) % 1) - 0.5) * STEP, top + 0.06 + ((k + own[2]) / 22) * 0.9];
          const r = 0.006 + ((k * 0.37 + own[3]) % 1) * 0.011;
          ctx.moveTo(fx + r, fy);
          ctx.arc(fx, fy, r, 0, TAU);
        }
        ctx.fill();
      }
      for (let i = first; i <= last + 1; i++) {
        const own = rolls(placeAt(row, i, 2), 3);
        const x = offX + i * STEP + (own[0] - 0.5) * 0.08;
        if (Math.abs(x) > halfX + 0.3) continue;
        pen.at(x, bottom - 0.72 + own[1] * 0.1, 0.94, (p) => THINGS[wrap(i * 2 + row, THINGS.length)](p, kit), (own[2] - 0.5) * 0.4, false, 0.016);
      }
      // Hands
      for (let i = first; i <= last; i++) {
        const own = rolls(placeAt(row, i, 0), 6);
        const x = offX + (i + 0.5) * STEP;
        if (Math.abs(x) > halfX + 0.75 || bottom + 0.2 < -halfY) continue;
        const serial = i + row * 5 + Math.floor(firstWork * 40);
        const skin = kit.skins[wrap(serial * 3 + row, kit.skins.length)];
        const dough = distinct(skin, [0, 1, 2, 3].map((k) => doughs[wrap(serial * 2 + 1 + k, doughs.length)]), 75);
        pen.at(x, bottom, 1, (p) => {
          if (own[0] > helpers) {
            // Nobody there: some dumplings wait for company
            for (const [k, [dx, dy]] of ([[-0.22, -0.52], [0.24, -0.46], [0.0, -0.2]] as const).entries()) (k % 2 ? purse : halfMoon)(p, kit, dx, dy, 0.42, doughs[wrap(serial + k, doughs.length)], (own[k + 1] - 0.5) * 0.7);
            return;
          }
          const cloth = sleeves[wrap(serial, sleeves.length)];
          const arm: Arm = {
            skin,
            cloth: distinct(table, [cloth, sleeves[wrap(serial + 1, sleeves.length)], sleeves[wrap(serial + 2, sleeves.length)]], 70),
            trim: distinct(cloth, [pale, sleeves[wrap(serial + 2, sleeves.length)], kit.gold], 90),
            pattern: wrap(serial, 5),
            size: 0.98 + own[1] * 0.12,
          };
          WORK[wrap(serial * 3, WORK.length)]({ p, kit, arm, dough, n: serial });
        });
      }

      // Trays
      const trayX = offX * 0.6 + row * 0.9;
      for (let i = Math.floor((-halfX - trayX) / TRAY) - 1; i * TRAY + trayX < halfX + 0.1; i++) {
        const x0 = trayX + i * TRAY;
        if (x0 + TRAY < -halfX || bottom - 0.4 > halfY) continue;
        const roll = rolls(trayAt(row, i), 3);
        const [x1, floor] = [x0 + TRAY - 0.09, bottom + TRAY_HIGH - 0.07];
        const serial = i + row * 2 + Math.floor(firstTone * 5);
        const dough = doughs[wrap(serial, doughs.length)];
        const other = doughs[wrap(serial + 2, doughs.length)];
        const make = wrap(serial, 3);
        const wood = wrap(serial, 2) ? kit.bamboo : lerpColor(kit.bamboo, kit.wood, 0.6);
        const wave = (x: number) => Math.sin((x - x0) * 2.72) * 0.045;
        pen.box(deep(look, wood, 0.42), x0, bottom + 0.1, x1 - x0, TRAY_HIGH - 0.14, 0.09);
        for (const r of [0, 1, 2]) {
          const count = r === 1 ? 4 : 5;
          const step = (x1 - x0 - 0.12) / 5;
          for (let k = 0; k < count; k++) {
            const x = x0 + 0.06 + (k + (r === 1 ? 1 : 0.5)) * step;
            if (Math.abs(x) > halfX + 0.4) continue;
            const y = bottom + 0.3 + r * 0.21 + wave(x);
            const tone = make === 1 && (k + r) % 2 ? other : dough;
            (make === 2 || (make === 1 && (k + r) % 2) ? purse : halfMoon)(pen, kit, x, y, step * 1.2, r === 0 ? deep(look, tone, 0.1) : r === 1 ? deep(look, tone, 0.04) : tone, ((k * 0.37 + r * 0.21 + roll[0]) % 1 - 0.5) * 0.16);
          }
        }
        // Woven front
        pen.box(wood, x0 - 0.02, floor - 0.06, x1 - x0 + 0.04, 0.13, 0.045);
        for (let k = 0; k * 0.09 < x1 - x0 - 0.06; k++) pen.line(deep(look, wood, 0.32), 0.012, [x0 + 0.04 + k * 0.09, floor - 0.04], [x0 + 0.085 + k * 0.09, floor + 0.05]);
      }
    }
    ctx.restore();
  },
};
