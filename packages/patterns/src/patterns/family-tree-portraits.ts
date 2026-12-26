import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'treeSize', label: 'Tree Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'generations', label: 'Generations', min: 3, max: 5, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'family', label: 'Family', min: 0.45, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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

interface Kit {
  look: Look;
  line: string;
  bark: string;
  wood: string;
  gold: string;
  red: string;
  pink: string;
  glass: string;
  fox: string;
  brown: string;
  grey: string;
  cream: string;
  dark: string;
  green: string;
  cloths: readonly string[];
}

// ── The relatives. A picture reaches from -1 to 1 in height. ─────────

/** What one portrait gets: its own clothes and two more colours */
interface Taste {
  coat: string;
  trim: string;
  hat: string;
}
interface Relative {
  /** Half width of the picture: wide for couples */
  wide?: number;
  draw: (p: Pen, kit: Kit, taste: Taste) => void;
  /** What does not stay inside the frame */
  over?: (p: Pen, kit: Kit, taste: Taste) => void;
}

type Neck = 'bow' | 'tie' | 'pearls' | 'ruff' | 'shawl' | 'medals' | 'buttons' | 'scarf';
function bust(p: Pen, kit: Kit, { coat, trim, hat }: Taste, neck: Neck, broad = 0.72) {
  const { look, gold } = kit;
  p.form(coat, (c) => {
    c.moveTo(-broad - 0.12, 1.3);
    c.bezierCurveTo(-broad - 0.06, 0.62, -broad * 0.7, 0.52, -0.2, 0.42);
    c.lineTo(0.2, 0.42);
    c.bezierCurveTo(broad * 0.7, 0.52, broad + 0.06, 0.62, broad + 0.12, 1.3);
    c.closePath();
  });
  if (neck === 'bow' || neck === 'tie' || neck === 'buttons' || neck === 'medals') p.poly(look.pale, [[-0.2, 0.42], [0.2, 0.42], [0, 0.94]]);
  if (neck === 'bow') {
    for (const s of [-1, 1]) p.poly(trim, [[0, 0.52], [s * 0.26, 0.4], [s * 0.26, 0.68]]);
    p.ball(trim, 0, 0.53, 0.06);
  } else if (neck === 'tie') p.poly(trim, [[-0.07, 0.46], [0.07, 0.46], [0.04, 0.58], [0.12, 1.1], [-0.12, 1.1], [-0.04, 0.58]]);
  else if (neck === 'pearls') for (let i = 0; i < 9; i++) p.ball(look.pale, ...polar(0.42, Math.PI * (0.1 + i * 0.1), 0, 0.42), 0.065, undefined, 0, 0.03);
  else if (neck === 'ruff') {
    for (let i = 0; i < 11; i++) p.ball(look.pale, -0.5 + i * 0.1, 0.52 - Math.abs(i - 5) * 0.012, 0.09, 0.13);
  } else if (neck === 'shawl') {
    p.blob(trim, [[-0.8, 0.72], [-0.3, 0.42], [0.3, 0.42], [0.8, 0.72], [0.86, 1.2], [0.1, 0.94], [-0.1, 0.94], [-0.86, 1.2]]);
    p.ball(gold, 0, 0.86, 0.1, 0.12);
    for (const s of [-1, 1]) for (const k of [0, 1, 2]) p.disc(hat, s * (0.3 + k * 0.18), 0.66 + k * 0.1, 0.045);
  } else if (neck === 'medals') {
    for (const s of [-1, 1]) p.ball(gold, s * broad * 0.92, 0.66, 0.2, 0.1, s * 0.4);
    for (const [k, x] of [0.3, 0.5].entries()) {
      p.flat(k ? trim : hat, x - 0.06, 0.72, 0.12, 0.13);
      p.ball(gold, x, 0.9, 0.07);
    }
  } else if (neck === 'buttons') for (const y of [0.72, 0.9]) p.ball(gold, 0.2 + y * 0.06, y + 0.06, 0.045);
  else if (neck === 'scarf') {
    p.limb(trim, [[-0.36, 0.5], [0, 0.6], [0.36, 0.5]], [0.12, 0.14, 0.12]);
    p.limb(trim, [[0.22, 0.6], [0.3, 1.06]], [0.1, 0.12]);
    for (const x of [-0.2, 0.04]) p.line(hat, 0.07, [x, 0.46], [x + 0.03, 0.7]);
  }
}

const dots = (p: Pen, color: string, x: number, y: number, r = 0.055) => {
  for (const s of [-1, 1]) p.disc(color, s * x, y, r, r * 1.2);
};
const lids = (p: Pen, color: string, x: number, y: number, r = 0.1) => {
  for (const s of [-1, 1]) p.arc(color, 0.045, s * x, y, r, 0.12 * Math.PI, 0.88 * Math.PI);
};
const smile = (p: Pen, color: string, y: number, r: number, x = 0) => p.arc(color, 0.045, x, y, r, 0.18 * Math.PI, 0.82 * Math.PI);
const blush = (p: Pen, kit: Kit, x: number, y: number) => {
  for (const s of [-1, 1]) p.disc(withAlpha(kit.pink, 0.6), s * x, y, 0.09, 0.065);
};
const specs = (p: Pen, color: string, x: number, y: number, r: number, glass: string) => {
  for (const s of [-1, 1]) {
    p.disc(glass, s * x, y, r);
    p.arc(color, 0.05, s * x, y, r, 0, TAU);
  }
  p.line(color, 0.045, [-x + r, y], [x - r, y]);
};

function fox(p: Pen, kit: Kit, x: number, y: number, size: number) {
  p.at(x, y, size, (q) => {
    const line = deep(kit.look, kit.fox, 0.78);
    for (const s of [-1, 1]) {
      q.poly(kit.fox, [[s * 0.5, -0.1], [s * 0.52, -0.72], [s * 0.1, -0.36]]);
      q.facet(kit.dark, [s * 0.46, -0.44], [s * 0.5, -0.68], [s * 0.32, -0.52]);
    }
    const head = (c: Ctx) => traceSmooth(c, [[0, 0.46], [-0.3, 0.2], [-0.56, 0.06], [-0.44, -0.26], [0, -0.4], [0.44, -0.26], [0.56, 0.06], [0.3, 0.2]]);
    q.form(kit.fox, head);
    q.clip(head, () => {
      for (const s of [-1, 1]) q.disc(kit.look.pale, s * 0.4, 0.26, 0.3, 0.24, s * -0.3);
    });
    q.disc(line, 0, 0.4, 0.09, 0.07);
    lids(q, line, 0.22, -0.04);
  });
}
function hedgehog(p: Pen, kit: Kit, x: number, y: number, size: number) {
  p.at(x, y, size, (q) => {
    const line = deep(kit.look, kit.brown, 0.75);
    q.form(deep(kit.look, kit.brown, 0.4), (c) => {
      for (let i = 0; i <= 26; i++) c.lineTo(...polar(i % 2 ? 0.52 : 0.68, Math.PI * 0.9 + (i / 26) * Math.PI * 1.2, 0, 0));
      c.closePath();
    });
    q.blob(kit.cream, [[0, 0.44], [-0.36, 0.26], [-0.38, -0.08], [-0.14, -0.2], [0, -0.12], [0.14, -0.2], [0.38, -0.08], [0.36, 0.26]]);
    q.disc(line, 0, 0.14, 0.09, 0.07);
    dots(q, line, 0.18, -0.0);
    smile(q, line, 0.2, 0.09);
    blush(q, kit, 0.27, 0.16);
  });
}
function rabbit(p: Pen, kit: Kit, fur: string, x: number, y: number, size: number, ears: 'up' | 'bent') {
  p.at(x, y, size, (q) => {
    const line = deep(kit.look, fur, 0.78);
    for (const s of [-1, 1]) {
      const way: Dot[] = ears === 'up' ? [[s * 0.2, -0.3], [s * 0.26, -0.7], [s * 0.3, -1.0]] : [[s * 0.18, -0.3], [s * 0.24, -0.74], [s * 0.6, -0.86], [s * 0.92, -0.62]];
      q.limb(fur, way, [0.1, 0.14, 0.13, 0.08]);
      q.limb(kit.pink, way.slice(ears === 'up' ? 0 : 1), [0.04, 0.06, 0.05], 0);
    }
    q.ball(fur, 0, 0, 0.44, 0.42);
    q.disc(kit.look.pale, -0.1, 0.18, 0.13, 0.11);
    q.disc(kit.look.pale, 0.1, 0.18, 0.13, 0.11);
    q.box(kit.look.pale, -0.06, 0.24, 0.12, 0.13, 0.02, 0.025);
    q.facet(kit.pink, [-0.06, 0.06], [0.06, 0.06], [0, 0.14]);
    dots(q, line, 0.2, -0.04);
    blush(q, kit, 0.29, 0.12);
  });
}
function topHat(p: Pen, tone: string, band: string, x: number, y: number, size: number, tall = 0.4) {
  p.at(x, y, size, (q) => {
    q.box(tone, -0.26, -tall, 0.52, tall, [0.05, 0.05, 0, 0]);
    q.flat(band, -0.25, -0.13, 0.5, 0.1);
    q.ball(tone, 0, 0, 0.44, 0.075);
  });
}

const RELATIVES: readonly Relative[] = [
  { draw: (p, kit, taste) => { // Grandmother owl
    const { look, brown, gold, line } = kit;
    bust(p, kit, taste, 'shawl');
    p.ball(kit.grey, 0.0, -0.72, 0.2, 0.17);
    p.line(gold, 0.05, [-0.34, -0.86], [0.34, -0.62]);
    for (const s of [-1, 1]) p.poly(deep(look, brown, 0.2), [[s * 0.56, -0.2], [s * 0.62, -0.74], [s * 0.2, -0.5]]);
    p.ball(brown, 0, -0.04, 0.6, 0.54);
    for (const s of [-1, 1]) p.disc(light(look, brown, 0.62), s * 0.25, -0.1, 0.28, 0.3);
    specs(p, gold, 0.24, -0.1, 0.2, light(look, kit.glass, 0.3));
    dots(p, line, 0.22, -0.08, 0.075);
    p.poly(gold, [[-0.09, 0.04], [0.09, 0.04], [0, 0.26]]);
    for (const [x, y] of [[-0.2, 0.3], [0, 0.38], [0.2, 0.3]]) p.arc(light(look, brown, 0.4), 0.04, x, y, 0.07, 0, Math.PI);
  } },
  { draw: (p, kit, taste) => { // The cousin who is a potato
    const { look, line } = kit;
    const skin = lerpColor(kit.cream, kit.brown, 0.42);
    p.blob(skin, [[0.04, -0.68], [-0.38, -0.5], [-0.5, 0.0], [-0.42, 0.56], [0, 0.86], [0.42, 0.62], [0.54, 0.1], [0.42, -0.44]]);
    for (const [x, y, r] of [[-0.3, -0.36, 0.05], [0.34, -0.16, 0.04], [0.3, 0.5, 0.05], [-0.28, 0.3, 0.04], [0.06, -0.5, 0.035]]) p.disc(deep(look, skin, 0.35), x, y, r, r * 0.7);
    p.limb(kit.green, [[0.12, -0.64], [0.2, -0.86]], [0.035, 0.02]);
    p.blob(kit.green, [[0.2, -0.84], [0.36, -0.96], [0.42, -0.8]]);
    dots(p, line, 0.17, -0.12, 0.06);
    smile(p, line, 0.02, 0.15);
    blush(p, kit, 0.32, 0.04);
    for (const s of [-1, 1]) p.poly(taste.trim, [[0, 0.4], [s * 0.3, 0.26], [s * 0.3, 0.56]]);
    p.ball(taste.trim, 0, 0.41, 0.07);
  } },
  { wide: 1.3, draw: (p, kit, taste) => { // The fox has married a hedgehog
    p.at(-0.5, 0.06, 0.94, (q) => bust(q, kit, { ...taste, coat: kit.dark }, 'bow', 0.5));
    p.at(0.52, 0.2, 0.9, (q) => bust(q, kit, { coat: kit.look.pale, trim: taste.trim, hat: taste.hat }, 'pearls', 0.46));
    p.form(withAlpha(kit.look.pale, 0.75), (c) => traceSmooth(c, [[0.5, -0.62], [0.06, -0.3], [0.0, 0.7], [0.24, 0.9], [0.86, 0.9], [1.12, 0.66], [0.98, -0.3]]), 0.03, deep(kit.look, kit.look.pale, 0.3));
    fox(p, kit, -0.5, -0.02, 0.86);
    topHat(p, kit.dark, taste.trim, -0.5, -0.36, 0.9);
    hedgehog(p, kit, 0.5, 0.12, 0.8);
    for (const [k, x] of [-0.2, 0, 0.2].entries()) p.ball(k % 2 ? kit.pink : taste.trim, 0.5 + x, -0.38 - (k % 2) * 0.05, 0.1);
  } },
  { wide: 1.16, draw: (p, kit, taste) => { // Twins
    for (const s of [-1, 1]) {
      p.at(s * 0.46, 0.14, 0.86, (q) => bust(q, kit, taste, 'scarf', 0.46));
      rabbit(p, kit, kit.cream, s * 0.46, 0.12, 0.82, 'up');
    }
  } },
  { draw: (p, kit, taste) => { // Uncle bear
    const { look, brown, dark } = kit;
    const line = deep(look, brown, 0.78);
    bust(p, kit, taste, 'buttons', 0.84);
    for (const s of [-1, 1]) {
      p.ball(brown, s * 0.44, -0.42, 0.17);
      p.disc(light(look, brown, 0.4), s * 0.44, -0.42, 0.09);
    }
    p.ball(brown, 0, -0.06, 0.56, 0.5);
    p.disc(light(look, brown, 0.45), 0, 0.12, 0.26, 0.2);
    p.disc(line, 0, 0.03, 0.09, 0.065);
    dots(p, line, 0.24, -0.14);
    for (const s of [-1, 1]) p.blob(dark, [[0, 0.13], [s * 0.2, 0.1], [s * 0.42, 0.02], [s * 0.46, 0.14], [s * 0.26, 0.26], [s * 0.06, 0.24]], 0.02);
    p.ball(taste.hat, 0, -0.5, 0.52, 0.09);
    p.form(taste.hat, (c) => {
      c.moveTo(-0.32, -0.52);
      c.bezierCurveTo(-0.32, -0.92, 0.32, -0.92, 0.32, -0.52);
      c.closePath();
    });
    p.flat(taste.trim, -0.32, -0.62, 0.64, 0.08);
  } },
  { // Too tall for the picture
    draw: (p, kit, taste) => bust(p, kit, taste, 'tie', 0.6),
    over: (p, kit, taste) => {
      const { look, gold } = kit;
      const skin = lerpColor(gold, look.pale, 0.35);
      const spot = lerpColor(kit.brown, gold, 0.2);
      const line = deep(look, spot, 0.7);
      p.limb(skin, [[0, 0.5], [0.02, -0.6], [0.06, -1.36]], [0.19, 0.16, 0.14]);
      for (const [x, y] of [[-0.06, 0.3], [0.09, 0.08], [-0.05, -0.14], [0.1, -0.36], [-0.03, -0.6], [0.11, -0.82], [0, -1.04]]) p.disc(spot, x, y, 0.07, 0.085, x * 3);
      p.poly(taste.trim, [[-0.09, 0.44], [0.09, 0.44], [0.14, 0.9], [-0.14, 0.9]]);
      p.limb(taste.hat, [[-0.18, 0.42], [0, 0.48], [0.18, 0.42]], [0.07, 0.075, 0.07]);
      for (const s of [-1, 1]) {
        p.limb(skin, [[0.06 + s * 0.12, -1.6], [0.06 + s * 0.14, -1.8]], [0.03, 0.03]);
        p.ball(spot, 0.06 + s * 0.14, -1.82, 0.05);
        p.ball(skin, 0.06 + s * 0.33, -1.52, 0.14, 0.07, s * 0.4);
      }
      p.blob(skin, [[0.06, -1.7], [-0.16, -1.56], [-0.12, -1.28], [-0.14, -1.08], [0.06, -1.0], [0.26, -1.08], [0.24, -1.28], [0.28, -1.56]]);
      p.disc(light(look, skin, 0.5), 0.06, -1.13, 0.17, 0.1);
      for (const s of [-1, 1]) {
        p.disc(line, 0.06 + s * 0.06, -1.16, 0.02);
        p.arc(line, 0.045, 0.06 + s * 0.13, -1.42, 0.07, 0.1 * Math.PI, 0.9 * Math.PI);
      }
      p.arc(line, 0.035, 0.06, -1.14, 0.09, 0.2 * Math.PI, 0.8 * Math.PI);
    },
  },
  { draw: (p, kit, taste) => { // A very small aunt who paid for a large picture
    const { grey, pink } = kit;
    p.box(taste.coat, -0.4, 0.72, 0.8, 0.4, 0.08);
    p.at(0, 0.62, 0.5, (q) => {
      bust(q, kit, { ...taste, coat: taste.trim }, 'pearls', 0.3);
      const line = deep(kit.look, grey, 0.8);
      for (const s of [-1, 1]) {
        q.ball(grey, s * 0.4, -0.34, 0.26);
        q.disc(pink, s * 0.4, -0.34, 0.15);
      }
      q.blob(grey, [[0, 0.44], [-0.34, 0.1], [-0.3, -0.26], [0, -0.38], [0.3, -0.26], [0.34, 0.1]]);
      q.disc(pink, 0, 0.36, 0.08);
      dots(q, line, 0.15, -0.0, 0.06);
      q.ball(taste.hat, 0, -0.42, 0.5, 0.1);
      q.form(taste.hat, (c) => c.arc(0, -0.44, 0.24, Math.PI, TAU));
      q.limb(kit.gold, [[0.1, -0.6], [0.3, -0.86], [0.56, -0.8]], [0.04, 0.09, 0.02]);
    });
  } },
  { draw: (p, kit, taste) => { // Aunt cat with pearls
    const { look, pink } = kit;
    const fur = kit.grey;
    const line = deep(look, fur, 0.8);
    bust(p, kit, taste, 'pearls');
    for (const s of [-1, 1]) {
      p.poly(fur, [[s * 0.5, -0.16], [s * 0.5, -0.72], [s * 0.12, -0.42]]);
      p.facet(pink, [s * 0.44, -0.36], [s * 0.45, -0.6], [s * 0.26, -0.44]);
    }
    p.ball(fur, 0, -0.04, 0.54, 0.44);
    for (const x of [-0.12, 0, 0.12]) p.line(deep(look, fur, 0.4), 0.06, [x, -0.45], [x * 0.8, -0.28]);
    lids(p, line, 0.23, -0.08);
    for (const s of [-1, 1]) for (const [a, b] of [[0.12, 0.08], [0.2, 0.24]]) p.line(line, 0.025, [s * 0.3, a], [s * 0.68, b]);
    p.disc(look.pale, -0.09, 0.17, 0.12, 0.09);
    p.disc(look.pale, 0.09, 0.17, 0.12, 0.09);
    p.facet(pink, [-0.06, 0.06], [0.06, 0.06], [0, 0.13]);
    p.disc(kit.red, 0, 0.24, 0.06, 0.035);
    // Hat, a little to one side
    p.ball(taste.hat, 0.1, -0.5, 0.4, 0.09, 0.16);
    p.blob(taste.hat, [[-0.12, -0.56], [-0.06, -0.78], [0.2, -0.76], [0.32, -0.5]]);
    p.limb(taste.trim, [[0.2, -0.62], [0.4, -0.86], [0.66, -0.78]], [0.03, 0.08, 0.02]);
  } },
  { // The smile did not fit
    draw: (p, kit, taste) => bust(p, kit, taste, 'bow', 0.66),
    over: (p, kit) => {
      const { look, green } = kit;
      const line = deep(look, green, 0.8);
      p.limb(green, [[-0.12, 0.44], [-0.16, 0.0]], [0.26, 0.24]);
      p.blob(green, [[-0.42, -0.2], [-0.2, -0.42], [0.2, -0.24], [1.02, -0.16], [1.26, 0.0], [1.14, 0.14], [0.2, 0.22], [-0.3, 0.2]]);
      for (const x of [-0.26, -0.02]) {
        p.ball(green, x, -0.36, 0.13);
        p.arc(line, 0.045, x, -0.38, 0.07, 0.1 * Math.PI, 0.9 * Math.PI);
      }
      p.curve(line, 0.04, [[-0.2, 0.06], [0.2, 0.1], [0.7, 0.0], [1.18, 0.04]]);
      for (let i = 0; i < 8; i++) p.poly(look.pale, [[0.12 + i * 0.13, 0.075 - Math.min(0.06, i * 0.02)], [0.21 + i * 0.13, 0.07 - Math.min(0.06, i * 0.02)], [0.165 + i * 0.13, 0.16 - Math.min(0.06, i * 0.02)]], 0.02);
      p.disc(line, 1.14, -0.09, 0.03);
      for (const [x, y] of [[0.3, -0.12], [0.52, -0.1], [-0.3, 0.02]]) p.disc(deep(look, green, 0.3), x, y, 0.045);
      blush(p, kit, 0.0, 0.0);
    },
  },
  { draw: (p, kit, taste) => { // Goose in a bonnet
    const { look, gold, line } = kit;
    bust(p, kit, taste, 'shawl', 0.62);
    p.limb(look.pale, [[0.02, 0.56], [-0.08, 0.16], [0, -0.2]], [0.17, 0.13, 0.14]);
    p.ball(taste.hat, 0.12, -0.36, 0.44, 0.46);
    p.ball(look.pale, -0.04, -0.3, 0.27, 0.27);
    p.blob(gold, [[-0.26, -0.32], [-0.66, -0.2], [-0.64, -0.12], [-0.24, -0.14]]);
    p.disc(line, -0.12, -0.36, 0.05, 0.06);
    p.stroke(taste.trim, 0.09, (c) => c.arc(0.06, -0.34, 0.34, -1.9, 1.7));
    for (const s of [-1, 1]) p.poly(taste.trim, [[0.02, 0.04], [0.02 + s * 0.24, -0.06], [0.02 + s * 0.22, 0.2]]);
  } },
  { draw: (p, kit, taste) => { // Sheep, not ready yet
    const { look, dark, pink } = kit;
    const wool = lerpColor(look.pale, dark, 0.06);
    const skin = lerpColor(kit.dark, kit.cream, 0.45);
    bust(p, kit, taste, 'ruff');
    for (const s of [-1, 1]) p.ball(skin, s * 0.56, -0.02, 0.2, 0.1, s * 0.5);
    p.form(wool, (c) => {
      for (let i = 0; i < 10; i++) {
        const [x, y] = polar(0.44, (i / 10) * TAU, 0, -0.2);
        c.moveTo(x + 0.2, y);
        c.arc(x, y, 0.2, 0, TAU);
      }
    });
    p.disc(wool, 0, -0.2, 0.46);
    p.ball(skin, 0, 0.06, 0.33, 0.38);
    lids(p, deep(look, skin, 0.7), 0.15, 0.0, 0.08);
    for (const s of [-1, 1]) p.disc(deep(look, skin, 0.6), s * 0.06, 0.24, 0.025);
    smile(p, deep(look, skin, 0.7), 0.27, 0.08);
    for (const [x, y] of [[-0.42, -0.5], [0, -0.68], [0.42, -0.5], [-0.2, -0.36], [0.2, -0.36]]) {
      p.box(pink, x - 0.16, y - 0.08, 0.32, 0.16, 0.07);
      for (const k of [-0.07, 0, 0.07]) p.line(deep(look, pink, 0.4), 0.02, [x + k, y - 0.07], [x + k, y + 0.07]);
    }
  } },
  { draw: (p, kit, taste) => { // The badger was in the navy
    const { look, dark, gold } = kit;
    bust(p, kit, { ...taste, coat: deep(look, taste.coat, 0.4) }, 'medals', 0.78);
    for (const s of [-1, 1]) p.ball(dark, s * 0.42, -0.32, 0.13);
    const head = (c: Ctx) => traceSmooth(c, [[0, 0.5], [-0.28, 0.28], [-0.5, 0.0], [-0.4, -0.34], [0, -0.48], [0.4, -0.34], [0.5, 0.0], [0.28, 0.28]]);
    p.form(look.pale, head);
    p.clip(head, () => {
      for (const s of [-1, 1]) p.limb(dark, [[s * 0.36, -0.6], [s * 0.26, -0.1], [s * 0.1, 0.42]], [0.15, 0.13, 0.07], 0);
    });
    p.disc(look.ink, 0, 0.42, 0.11, 0.08);
    const eye = light(look, dark, 0.9);
    p.disc(eye, -0.25, -0.06, 0.05);
    p.disc(kit.glass, 0.25, -0.06, 0.15);
    p.arc(gold, 0.05, 0.25, -0.06, 0.15, 0, TAU);
    p.disc(look.ink, 0.25, -0.06, 0.05);
    p.curve(gold, 0.03, [[0.38, 0.02], [0.5, 0.3], [0.44, 0.6]]);
    // Cap
    p.box(taste.hat, -0.4, -0.64, 0.8, 0.22, 0.05);
    p.blob(taste.hat, [[-0.4, -0.6], [-0.56, -0.8], [0, -0.92], [0.56, -0.8], [0.4, -0.6]]);
    p.form(look.ink, (c) => c.ellipse(0, -0.42, 0.42, 0.1, 0, 0, Math.PI));
    p.ball(gold, 0, -0.62, 0.08);
  } },
  { draw: (p, kit, taste) => { // Frog, the elegant one
    const { look, green, line } = kit;
    bust(p, kit, taste, 'tie', 0.7);
    for (const s of [-1, 1]) p.ball(green, s * 0.32, -0.4, 0.2);
    p.ball(green, 0, -0.02, 0.64, 0.42);
    p.disc(light(look, green, 0.5), 0, 0.24, 0.42, 0.13);
    for (const s of [-1, 1]) {
      p.disc(kit.gold, s * 0.32, -0.42, 0.12);
      p.form(line, (c) => c.ellipse(s * 0.32, -0.42, 0.1, 0.04, 0, 0, TAU), 0);
      p.disc(line, s * 0.07, -0.08, 0.025);
    }
    p.arc(line, 0.05, 0, -0.32, 0.56, 0.24 * Math.PI, 0.76 * Math.PI);
    blush(p, kit, 0.46, 0.04);
  } },
  { draw: (p, kit, taste) => { // The pig sings
    const { look, pink } = kit;
    const line = deep(look, pink, 0.75);
    bust(p, kit, taste, 'pearls', 0.86);
    for (const s of [-1, 1]) p.poly(pink, [[s * 0.2, -0.42], [s * 0.6, -0.66], [s * 0.54, -0.2]]);
    p.ball(pink, 0, -0.02, 0.58, 0.5);
    p.disc(line, 0, 0.3, 0.15, 0.13);
    p.disc(kit.red, 0, 0.37, 0.09, 0.05);
    p.ball(light(look, pink, 0.3), 0, 0.06, 0.2, 0.14);
    for (const s of [-1, 1]) p.disc(line, s * 0.07, 0.06, 0.035, 0.055);
    lids(p, line, 0.28, -0.14);
    p.blob(taste.hat, [[-0.5, -0.46], [-0.3, -0.78], [0.24, -0.8], [0.5, -0.46], [0, -0.38]]);
    for (const [k, x] of [-0.2, 0.02, 0.24].entries()) p.ball([taste.trim, look.pale, kit.gold][k], x, -0.58, 0.1);
  } },
  { draw: (p, kit, taste) => { // The ears had to bend
    bust(p, kit, taste, 'ruff', 0.64);
    rabbit(p, kit, kit.brown, 0, 0.02, 1.04, 'bent');
  } },
  { draw: (p, kit, taste) => { // Mole with dark glasses
    const { look, dark, pink } = kit;
    const fur = lerpColor(dark, kit.grey, 0.4);
    bust(p, kit, taste, 'scarf', 0.74);
    p.blob(fur, [[0, 0.5], [-0.46, 0.36], [-0.56, -0.1], [-0.3, -0.52], [0.3, -0.52], [0.56, -0.1], [0.46, 0.36]]);
    p.disc(light(look, fur, 0.35), 0, 0.2, 0.26, 0.2);
    p.ball(pink, 0, 0.1, 0.13, 0.11);
    specs(p, kit.gold, 0.23, -0.12, 0.17, deep(look, kit.red, 0.45));
    for (const s of [-1, 1]) p.line(withAlpha(look.pale, 0.8), 0.035, [s * 0.23 - 0.07, -0.1], [s * 0.23 + 0.02, -0.2]);
    smile(p, deep(look, fur, 0.7), 0.24, 0.09);
    p.blob(taste.hat, [[-0.42, -0.42], [-0.4, -0.66], [0, -0.78], [0.4, -0.66], [0.42, -0.42], [0, -0.5]]);
    p.ball(taste.trim, 0, -0.76, 0.08);
  } },
  { draw: (p, kit, taste) => { // Related by water
    const { look, glass, line } = kit;
    bust(p, kit, taste, 'bow', 0.74);
    p.form(light(look, glass, 0.25), (c) => c.arc(0, -0.12, 0.56, -1.05, Math.PI + 1.05));
    p.form(glass, (c) => {
      c.moveTo(-0.54, -0.24);
      c.quadraticCurveTo(-0.27, -0.16, 0, -0.24);
      c.quadraticCurveTo(0.27, -0.32, 0.54, -0.24);
      c.arc(0, -0.12, 0.55, -0.2, Math.PI + 0.2);
      c.closePath();
    }, 0);
    const scale = kit.red;
    p.poly(scale, [[-0.26, 0.0], [-0.46, -0.16], [-0.44, 0.16]]);
    p.blob(scale, [[0.34, 0.02], [0.06, -0.2], [-0.28, 0.0], [0.06, 0.22]]);
    p.disc(line, 0.18, -0.03, 0.04);
    for (const x of [0.02, -0.1]) p.arc(light(look, scale, 0.5), 0.035, x, 0.01, 0.07, -1.2, 1.2);
    for (const [x, y, r] of [[0.38, -0.08, 0.04], [0.32, -0.2, 0.03]]) p.arc(look.pale, 0.02, x, y, r, 0, TAU);
    p.ball(taste.hat, 0, -0.64, 0.42, 0.08);
    p.form(taste.hat, (c) => c.arc(0, -0.66, 0.28, Math.PI, TAU));
    p.arc(withAlpha(look.pale, 0.8), 0.05, 0, -0.12, 0.44, 2.6, 3.5);
  } },
  { draw: (p, kit, taste) => { // Uncle invisible
    const { dark, gold, look } = kit;
    bust(p, kit, taste, 'tie', 0.76);
    topHat(p, taste.hat, taste.trim, 0, -0.38, 1.1, 0.42);
    specs(p, gold, 0.2, -0.1, 0.15, withAlpha(look.pale, 0.5));
    for (const s of [-1, 1]) p.blob(dark, [[0, 0.2], [s * 0.16, 0.14], [s * 0.38, 0.12], [s * 0.42, 0.0], [s * 0.46, 0.2], [s * 0.22, 0.32]], 0.02);
  } },
  { // The raccoon helps itself
    draw: (p, kit, taste) => {
      const { grey, dark, look } = kit;
      const line = deep(look, grey, 0.85);
      bust(p, kit, taste, 'buttons', 0.66);
      for (const s of [-1, 1]) {
        p.ball(grey, s * 0.38, -0.44, 0.16);
        p.disc(line, s * 0.38, -0.42, 0.08);
      }
      const head = (c: Ctx) => traceSmooth(c, [[0, 0.44], [-0.3, 0.26], [-0.62, 0.06], [-0.42, -0.36], [0, -0.46], [0.42, -0.36], [0.62, 0.06], [0.3, 0.26]]);
      p.form(grey, head);
      p.clip(head, () => {
        for (const s of [-1, 1]) p.disc(dark, s * 0.32, 0.0, 0.27, 0.15, s * 0.4);
        p.disc(look.pale, 0, 0.26, 0.2, 0.17);
        for (const s of [-1, 1]) p.limb(look.pale, [[s * 0.06, -0.22], [s * 0.4, -0.22]], [0.05, 0.04], 0);
      });
      for (const s of [-1, 1]) p.disc(kit.gold, s * 0.24, -0.02, 0.05);
      p.disc(line, 0, 0.18, 0.08, 0.06);
      smile(p, line, 0.26, 0.07, 0.03);
    },
    over: (p, kit, taste) => {
      const { red, green, dark } = kit;
      p.limb(taste.coat, [[0.4, 0.84], [0.8, 0.74], [1.02, 0.42]], [0.16, 0.14, 0.12]);
      p.ball(dark, 1.06, 0.32, 0.13);
      p.ball(red, 1.12, 0.12, 0.17, 0.16);
      p.limb(kit.wood, [[1.12, -0.02], [1.16, -0.12]], [0.02, 0.02]);
      p.blob(green, [[1.16, -0.06], [1.3, -0.16], [1.32, -0.02]]);
    },
  },
  { draw: (p, kit, taste) => { // Not hatched yet
    const { look, line } = kit;
    p.blob(taste.trim, [[-0.6, 0.6], [0, 0.44], [0.6, 0.6], [0.7, 1.1], [-0.7, 1.1]]);
    p.form(look.pale, (c) => {
      c.moveTo(0, -0.62);
      c.bezierCurveTo(0.44, -0.6, 0.62, 0.72, 0, 0.74);
      c.bezierCurveTo(-0.62, 0.72, -0.44, -0.6, 0, -0.62);
    });
    for (const [x, y] of [[-0.18, 0.4], [0.2, 0.52], [0.04, 0.6]]) p.disc(taste.hat, x, y, 0.06);
    p.disc(line, -0.1, 0.02, 0.045);
    p.disc(line, 0.14, 0.02, 0.045);
    p.line(line, 0.035, [-0.36, 0.2], [-0.2, 0.14], [-0.1, 0.24], [0.04, 0.14], [0.16, 0.24], [0.34, 0.16]);
    p.form(taste.coat, (c) => {
      c.moveTo(-0.34, -0.18);
      c.bezierCurveTo(-0.34, -0.86, 0.34, -0.86, 0.34, -0.18);
      c.quadraticCurveTo(0, -0.36, -0.34, -0.18);
    });
    p.ball(taste.hat, 0, -0.68, 0.11);
  } },
];

// ── Frames ─────────

type Shape = 'oval' | 'round' | 'square';
interface Hanging {
  shape: Shape;
  /** 0 smooth, 1 beads, 2 carved corners, 3 bow */
  style: number;
  tone: string;
  inner: string;
  taste: Taste;
  /** Number of the relative, or -1 for the one who is not talked about */
  who: number;
}
function frame(pen: Pen, kit: Kit, x: number, y: number, size: number, turn: number, { shape, style, tone, inner, taste, who }: Hanging) {
  const { look, gold, line } = kit;
  const relative = who >= 0 ? RELATIVES[who] : null;
  const wide = relative?.wide ?? (shape === 'oval' ? 0.8 : shape === 'round' ? 0.98 : 0.82);
  const tall = shape === 'round' && !relative?.wide ? 0.98 : relative?.wide ? 0.92 : 1;
  pen.at(x, y, size, (p) => {
    const outline = (more: number) => (c: Ctx) => {
      if (shape === 'square') c.roundRect(-wide - more, -tall - more, (wide + more) * 2, (tall + more) * 2, 0.05 + more * 0.3);
      else c.ellipse(0, 0, wide + more, tall + more, 0, 0, TAU);
    };
    p.ctx.save();
    p.ctx.translate(0.07, 0.1);
    p.form(withAlpha(look.ink, look.night ? 0.4 : 0.22), outline(0.22), 0);
    p.ctx.restore();
    // String and nail
    p.line(line, 0.03, [-wide * 0.5, -tall * 0.86], [0, -tall - 0.44], [wide * 0.5, -tall * 0.86]);
    p.ball(gold, 0, -tall - 0.44, 0.06);
    if (!relative) {
      // Turned to the wall
      const back = light(look, kit.wood, 0.3);
      p.form(kit.wood, outline(0.22));
      p.form(back, outline(0.02));
      p.line(kit.wood, 0.14, [0, -tall - 0.04], [0, tall + 0.04]);
      p.line(kit.wood, 0.14, [-wide - 0.02, 0.1], [wide + 0.02, 0.1]);
      for (const [dx, dy] of [[-0.8, 0.5], [0.8, 0.5], [-0.8, -0.5], [0.8, -0.5]]) p.disc(line, dx * wide * (shape === 'square' ? 1.1 : 0.95), dy * tall, 0.035);
      p.curve(line, 0.03, [[-wide * 0.72, -0.46], [0, -0.3], [wide * 0.72, -0.46]]);
      // A plaster keeps it closed
      p.at(wide * 0.4, 0.52, 1, (q) => q.box(kit.pink, -0.2, -0.07, 0.4, 0.14, 0.07), -0.5);
      return;
    }
    if (style === 3 || style === 2) {
      // Carved leaves on top and below
      for (const s of [-1, 1]) for (const top of [-1, 1]) p.blob(tone, [[0, top * (tall + 0.18)], [s * 0.16, top * (tall + 0.4)], [s * 0.42, top * (tall + 0.24)], [s * 0.3, top * (tall + 0.08)]]);
    }
    p.form(tone, outline(0.22));
    p.stroke(light(look, tone, 0.42), 0.045, outline(0.155));
    if (style === 1) {
      const count = 26;
      for (let i = 0; i < count; i++) {
        const a = (i / count) * TAU;
        const [bx, by] = shape === 'square' ? squareRing(i / count, wide + 0.12, tall + 0.12) : [Math.cos(a) * (wide + 0.115), Math.sin(a) * (tall + 0.115)];
        p.disc(deep(look, tone, 0.35), bx, by, 0.045);
      }
    } else if (shape === 'square') for (const sx of [-1, 1]) for (const sy of [-1, 1]) p.ball(gold === tone ? kit.red : gold, sx * (wide + 0.11), sy * (tall + 0.11), 0.13);
    p.form(inner, outline(0));
    p.clip(outline(0), () => {
      p.disc(light(look, inner, 0.3), 0, -0.2, wide * 0.78, 0.86);
      relative.draw(p, kit, taste);
    });
    p.stroke(deep(look, tone, 0.6), 0.04, outline(0));
    relative.over?.(p, kit, taste);
    p.clip(outline(-0.03), () => {
      p.facet(withAlpha(look.pale, 0.2), [-wide, -0.2], [-wide, -0.62], [-wide * 0.1, -tall], [wide * 0.3, -tall]);
    });
    if (style === 3) {
      for (const s of [-1, 1]) p.blob(taste.trim, [[0, -tall - 0.2], [s * 0.34, -tall - 0.42], [s * 0.4, -tall - 0.08]]);
      p.ball(taste.trim, 0, -tall - 0.2, 0.09);
    }
  }, turn, false, 0.05);
}
function squareRing(t: number, w: number, h: number): Dot {
  const all = (w + h) * 4;
  let d = t * all;
  if (d < w * 2) return [-w + d, -h];
  d -= w * 2;
  if (d < h * 2) return [w, -h + d];
  d -= h * 2;
  if (d < w * 2) return [w - d, h];
  return [-w, h - (d - w * 2)];
}

// ── The household ─────────

/** Squirrel with a feather duster. Feet on y = 0, one unit tall, works to the right. */
function squirrel(pen: Pen, kit: Kit, x: number, y: number, size: number, apron: string, mirror = false, duster = true) {
  const { look, fox: fur, cream, gold } = kit;
  const line = deep(look, fur, 0.8);
  pen.at(x, y, size, (p) => {
    p.limb(deep(look, fur, 0.16), [[-0.16, -0.12], [-0.46, -0.22], [-0.52, -0.62], [-0.3, -0.92], [-0.5, -1.06]], [0.09, 0.17, 0.2, 0.17, 0.09]);
    for (const s of [0, 1]) p.ball(fur, -0.06 + s * 0.18, -0.04, 0.12, 0.05);
    p.blob(fur, [[-0.02, -0.68], [-0.22, -0.4], [-0.2, -0.1], [0.06, -0.04], [0.24, -0.14], [0.22, -0.42], [0.14, -0.66]]);
    p.blob(apron, [[0.1, -0.56], [0.0, -0.3], [0.02, -0.1], [0.24, -0.12], [0.24, -0.4]]);
    p.line(apron, 0.035, [0.02, -0.38], [-0.21, -0.34]);
    if (duster) {
      p.line(kit.wood, 0.04, [0.3, -0.56], [0.58, -0.78]);
      for (const [dx, dy] of [[0.62, -0.92], [0.74, -0.84], [0.72, -0.7], [0.66, -0.8]]) p.ball(look.pale, dx, dy, 0.1);
    }
    p.limb(fur, [[0.08, -0.52], [0.2, -0.46], [0.36, -0.58]], [0.055, 0.045, 0.045]);
    for (const dx of [-0.08, 0.1]) p.poly(fur, [[dx - 0.05, -0.92], [dx, -1.14], [dx + 0.08, -0.93]]);
    p.blob(fur, [[-0.18, -0.84], [0.0, -1.0], [0.2, -0.9], [0.34, -0.72], [0.18, -0.62], [-0.1, -0.64]]);
    p.disc(cream, 0.2, -0.69, 0.1, 0.06);
    p.disc(line, 0.33, -0.74, 0.035);
    p.arc(line, 0.03, 0.12, -0.82, 0.05, 1.1 * Math.PI, 1.9 * Math.PI);
    p.limb(gold, [[-0.18, -0.9], [0.0, -1.0], [0.18, -0.94]], [0.03, 0.04, 0.03]);
  }, 0, mirror, 0.035);
}

/** The youngest still lives in a nest */
function nest(pen: Pen, kit: Kit, x: number, y: number, size: number, hood: string) {
  const { look, gold, brown, line } = kit;
  const straw = lerpColor(brown, gold, 0.4);
  pen.at(x, y, size, (p) => {
    p.ball(deep(look, straw, 0.4), 0, 0.2, 0.86, 0.26);
    p.ball(gold, 0, -0.06, 0.44, 0.46);
    p.form(hood, (c) => {
      c.moveTo(-0.46, 0.0);
      c.bezierCurveTo(-0.5, -0.76, 0.5, -0.76, 0.46, 0.0);
      c.quadraticCurveTo(0.3, -0.3, 0, -0.3);
      c.quadraticCurveTo(-0.3, -0.3, -0.46, 0.0);
    });
    for (let i = 0; i < 5; i++) p.disc(look.pale, ...polar(0.42, Math.PI * (1.12 + i * 0.19), 0, 0), 0.05);
    lids(p, line, 0.17, -0.1, 0.07);
    p.poly(kit.red, [[-0.1, 0.02], [0.1, 0.02], [0, 0.15]]);
    p.form(straw, (c) => {
      c.moveTo(-0.92, 0.12);
      c.quadraticCurveTo(0, 0.42, 0.92, 0.12);
      c.bezierCurveTo(0.8, 0.86, -0.8, 0.86, -0.92, 0.12);
    });
    for (const [a, b, d, e] of [[-0.7, 0.3, 0.1, 0.5], [-0.3, 0.6, 0.66, 0.3], [-0.76, 0.46, -0.2, 0.36], [0.1, 0.36, 0.8, 0.2], [-0.94, 0.16, -1.08, 0.02], [0.9, 0.2, 1.1, 0.1]]) p.line(deep(look, straw, 0.4), 0.035, [a, b], [d, e]);
  }, 0, false, 0.045);
}

/** Leaves at the end of a twig */
function cluster(pen: Pen, x: number, y: number, size: number, tones: readonly string[], turn: number, rim = true) {
  const { ctx, look } = pen;
  for (const layer of [0, 1]) {
    ctx.beginPath();
    for (let i = layer; i < 7; i += 2) {
      const a = turn + (i - 3) * 0.72;
      const long = size * (1 - Math.abs(i - 3) * 0.09);
      const [tx, ty] = polar(long, a, x, y);
      const [mx, my] = polar(long * 0.5, a, x, y);
      const [sx, sy] = [-Math.sin(a) * long * 0.36, Math.cos(a) * long * 0.36];
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(mx + sx, my + sy, tx, ty);
      ctx.quadraticCurveTo(mx - sx, my - sy, x, y);
    }
    ctx.strokeStyle = deep(look, tones[layer], 0.6);
    ctx.lineWidth = Math.max(size * 0.09, 1 / pen.pixel);
    ctx.lineJoin = 'round';
    if (rim) ctx.stroke();
    ctx.fillStyle = tones[layer];
    ctx.fill();
  }
}

/** The next portrait is painted. The model sits very still. */
function studio(pen: Pen, kit: Kit, x: number, y: number, size: number, who: number, taste: Taste) {
  const { look, wood, brown, cream, gold } = kit;
  pen.at(x, y, size, (p) => {
    // Easel
    for (const [a, b] of [[-0.02, -0.26], [0.1, 0.34], [0.04, 0.06]]) p.line(deep(look, wood, 0.3), 0.045, [a, -1.0], [b, 0]);
    p.box(look.pale, -0.24, -0.92, 0.56, 0.62, 0.02);
    p.clip((c) => c.rect(-0.24, -0.92, 0.56, 0.62), () => p.at(0.04, -0.6, 0.27, (q) => RELATIVES[who].draw(q, kit, taste)));
    p.box(wood, -0.3, -0.32, 0.68, 0.05);
    // The hedgehog paints
    p.form(deep(look, brown, 0.35), (c) => {
      for (let i = 0; i <= 22; i++) c.lineTo(...polar(i % 2 ? 0.25 : 0.32, Math.PI * 0.2 + (i / 22) * Math.PI * 1.45, -0.72, -0.34));
      c.closePath();
    });
    p.blob(brown, [[-0.56, -0.5], [-0.82, -0.4], [-0.86, -0.08], [-0.52, -0.04], [-0.46, -0.24]]);
    p.blob(taste.coat, [[-0.6, -0.4], [-0.72, -0.2], [-0.7, -0.03], [-0.48, -0.03], [-0.46, -0.24]]);
    p.blob(cream, [[-0.72, -0.62], [-0.5, -0.66], [-0.28, -0.46], [-0.5, -0.38], [-0.7, -0.42]]);
    p.disc(deep(look, brown, 0.7), -0.29, -0.47, 0.035);
    p.arc(deep(look, brown, 0.7), 0.025, -0.5, -0.53, 0.04, 0.2, 2.9);
    p.blob(kit.red, [[-0.84, -0.66], [-0.66, -0.84], [-0.44, -0.72], [-0.46, -0.62]]);
    p.limb(brown, [[-0.56, -0.34], [-0.4, -0.3], [-0.3, -0.42]], [0.05, 0.04, 0.04]);
    p.line(gold, 0.03, [-0.32, -0.4], [-0.2, -0.56]);
    // Stool, and the relative on it
    for (const s of [-1, 1]) p.line(wood, 0.05, [0.94 + s * 0.12, -0.3], [0.94 + s * 0.2, 0]);
    p.box(wood, 0.72, -0.34, 0.44, 0.06, 0.02);
    p.at(0.94, -0.72, 0.36, (q) => {
      q.clip((c) => c.rect(-1.4, -2, 2.8, 3.05), () => RELATIVES[who].draw(q, kit, taste));
      if (who !== 1) q.box(taste.coat, -0.84, 0.92, 1.68, 0.16, 0.06);
    });
  }, 0, false, 0.03);
}

/** He carries the last frame, and he will be here soon */
function tortoise(pen: Pen, kit: Kit, x: number, y: number, size: number, tone: string, mirror: boolean) {
  const { look, green, gold } = kit;
  const line = deep(look, green, 0.8);
  pen.at(x, y, size, (p) => {
    for (const lx of [-0.34, -0.1, 0.2, 0.4]) p.limb(green, [[lx, -0.14], [lx + 0.03, -0.02]], [0.08, 0.07]);
    p.limb(green, [[0.44, -0.26], [0.66, -0.4], [0.74, -0.54]], [0.09, 0.08, 0.1]);
    p.ball(green, 0.78, -0.58, 0.15, 0.12);
    p.arc(line, 0.03, 0.82, -0.6, 0.05, 0.2, 2.9);
    p.arc(line, 0.025, 0.86, -0.56, 0.06, 0.4, 1.6);
    p.form(tone, (c) => {
      c.moveTo(-0.56, -0.14);
      c.bezierCurveTo(-0.54, -0.68, 0.52, -0.68, 0.54, -0.14);
      c.closePath();
    });
    for (const [a, b] of [[-0.26, 0.13], [0.0, 0.15], [0.26, 0.13]]) p.ball(light(look, tone, 0.3), a, -0.32, b * 0.8, b);
    p.box(tone, -0.6, -0.18, 1.18, 0.07, 0.03);
    // The frame lies on top and is still empty
    p.at(-0.02, -0.78, 1, (q) => {
      q.form(gold, (c) => {
        c.ellipse(0, 0, 0.42, 0.34, 0, 0, TAU);
        c.moveTo(0.29, 0);
        c.ellipse(0, 0, 0.29, 0.22, 0, TAU, 0, true);
      });
      q.arc(light(look, gold, 0.5), 0.03, 0, 0, 0.35, 3.6, 5.4);
    }, 0.12);
    p.curve(kit.line, 0.025, [[-0.4, -0.66], [-0.3, -0.4], [-0.1, -0.2]]);
    p.curve(kit.line, 0.025, [[0.36, -0.62], [0.3, -0.4], [0.2, -0.2]]);
  }, 0, mirror, 0.03);
}

// ── The tree: every branch divides in two, half as far apart and seven tenths as thick ─────────

interface Fork {
  x: number;
  y: number;
  /** 0 at the trunk */
  depth: number;
  /** Counts the forks of a generation from the left */
  place: number;
  thick: number;
  children: Fork[];
}
interface Plan {
  /** Heights of the generations and the spread of the first two children */
  levels: readonly number[];
  spread: number;
  thick: number;
}
function grow(plan: Plan, wobble: (depth: number, place: number) => readonly number[], x = 0, depth = 0, place = 0): Fork {
  const [dx, dy] = wobble(depth, place);
  const gap = plan.spread / 2 ** depth;
  const zigzag = depth > 1 ? (place % 2 ? 0.024 : -0.024) : 0;
  const fork: Fork = { x: x + (depth ? (dx - 0.5) * gap * 0.2 : 0), y: -plan.levels[depth] + (dy - 0.5) * 0.035 + zigzag, depth, place, thick: plan.thick * Math.SQRT1_2 ** depth, children: [] };
  if (depth + 1 < plan.levels.length) for (const s of [0, 1]) fork.children.push(grow(plan, wobble, x + (s ? gap : -gap), depth + 1, place * 2 + s));
  return fork;
}
const everyFork = (fork: Fork): Fork[] => [fork, ...fork.children.flatMap(everyFork)];

// scheme-mode: semantic — bg tints the sky, foregrounds make leaves, frames and clothes
export const familyTreePortraits: PatternGenerator = {
  name: 'family-tree-portraits',
  displayName: 'Family Tree Portraits',
  description:
    'Family trees with real branches: at every fork hangs a framed relative, an owl grandmother, a cousin who is a potato, a fox who married a hedgehog, twins and one picture turned to the wall, while squirrels dust the glass.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const treeSize = getParam(options, paramDefs, 'treeSize');
    const generations = Math.round(getParam(options, paramDefs, 'generations'));
    const family = getParam(options, paramDefs, 'family');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.82, 200) * treeSize;
    const [slideX, slideY, firstTone, firstFace, firstFrame, firstSky] = rolls(forkRand(rand), 6);
    const treeAt = forkPlaces(rand);
    const faceAt = forkPlaces(rand);
    const leafAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.005);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Colours
    const base = brights[0];
    const hued = (hue: number, level: number) => (single ? toned(look, base, level) : near(look, hue, level));
    const gold = hued(44, 0.74);
    const kit: Kit = {
      look,
      line: lerpColor(ink, base, 0.06),
      bark: hued(22, night ? 0.36 : 0.32),
      wood: hued(24, night ? 0.42 : 0.38),
      gold,
      red: hued(6, 0.5),
      pink: hued(355, 0.72),
      glass: hued(200, 0.74),
      fox: hued(22, 0.58),
      brown: hued(24, 0.44),
      grey: lerpColor(ink, pale, 0.58),
      cream: lerpColor(pale, gold, 0.22),
      dark: lerpColor(ink, pale, night ? 0.26 : 0.16),
      green: hued(120, 0.58),
      cloths: single ? [0.34, 0.7, 0.46, 0.84].map((level) => toned(look, base, level)) : brights.map((color, i) => toned(look, color, [0.44, 0.62, 0.36, 0.54][i % 4])),
    };
    const cloth = (i: number) => kit.cloths[wrap(i, kit.cloths.length)];
    const leaves = single ? [toned(look, base, 0.56), toned(look, base, 0.42)] : [hued(130, 0.5), hued(28, 0.56), hued(90, 0.6), hued(350, 0.5), hued(170, 0.46)];
    const mounts = [gold, kit.wood, kit.red, light(look, gold, 0.6), kit.dark, single ? toned(look, base, 0.5) : hued(200, 0.46)];
    const skies = (single ? [base] : brights).map((color) => (night ? toned(look, lerpColor(bg, color, 0.4), 0.14) : lerpColor(lerpColor(bg, pale, 0.3), color, 0.16)));

    // One row of trees is as high as the picture. Small trees grow between the large ones.
    const [across, down] = [2.12, 1.27];
    const [offX, offY] = [(slideX - 0.5) * 0.5, 0.545 + (slideY - 0.5) * 0.06];
    const steps = Array.from({ length: generations }, (_, i) => 0.86 ** i);
    const whole = steps.slice(1).reduce((a, b) => a + b, 0);
    const big: Plan = { levels: steps.map((_, i) => 0.3 + (0.7 * steps.slice(1, i + 1).reduce((a, b) => a + b, 0)) / whole), spread: 0.52, thick: 0.062 };
    const small: Plan = { levels: [0.26, 0.46], spread: 0.15, thick: 0.026 };

    for (let row = Math.floor((-halfY - offY) / down); row * down + offY - down < halfY; row++) {
      const ground = offY + row * down;
      const top = ground - down;
      if (ground + 0.2 < -halfY) continue;
      const sky = skies[wrap(row + Math.floor(firstSky * skies.length), skies.length)];
      pen.flat(sky, -halfX - 1, top, halfX * 2 + 2, down + 0.1);
      const shift = offX + wrap(row, 2) * across * 0.5;
      const first = Math.floor((-halfX - 1.1 - shift) / across);
      const last = Math.ceil((halfX + 1.1 - shift) / across);

      // Hills far away
      for (const [k, high, tone] of [[0, 0.3, lerpColor(sky, leaves[0], 0.2)], [1, 0.17, lerpColor(sky, leaves[2 % leaves.length], 0.34)]] as const) {
        ctx.fillStyle = tone;
        ctx.beginPath();
        ctx.moveTo(-halfX - 0.1, ground + 0.1);
        for (let i = 0; i <= 40; i++) {
          const x = -halfX - 0.1 + (i / 40) * (halfX * 2 + 0.2);
          const u = x - shift;
          ctx.lineTo(x, ground - high - Math.sin(u * 3 + k * 2 + row) * 0.05 - Math.sin(u * 5.3 + k) * 0.03);
        }
        ctx.lineTo(halfX + 0.1, ground + 0.1);
        ctx.closePath();
        ctx.fill();
      }

      const trees = Array.from({ length: (last - first + 1) * 2 }, (_, k) => first + k / 2).map((i) => {
        const large = Number.isInteger(i);
        const x = shift + i * across;
        const id = Math.round(i * 2);
        const plan = large ? big : small;
        const forks = everyFork(grow(plan, (depth, place) => rolls(treeAt(row, id, depth * 64 + place), 2)));
        const tone = leaves[wrap(id * 2 + row * 3 + Math.floor(firstTone * leaves.length), leaves.length)];
        return { x, id, large, plan, forks, tone, tones: [tone, light(look, tone, 0.24)] as const };
      }).filter(({ x, large }) => Math.abs(x) < halfX + (large ? 1.25 : 0.4));

      // Crowns: one soft mass behind each tree
      for (const { x, large, forks, tone } of trees) {
        const mass = lerpColor(sky, tone, night ? 0.42 : 0.4);
        const spots = forks.filter(({ depth }) => depth > (large ? 0 : -1));
        for (const [grown, color] of [[0.02, lerpColor(mass, sky, 0.5)], [0, mass]] as const) {
          ctx.fillStyle = color;
          ctx.beginPath();
          for (const fork of spots) {
            const r = (large ? 0.185 * 0.92 ** fork.depth + 0.03 : 0.16) + grown;
            for (const [dx, dy] of [[0, 0], [-0.09, -0.04], [0.09, -0.05]]) {
              ctx.moveTo(x + fork.x + dx + r, ground + fork.y + dy);
              ctx.arc(x + fork.x + dx, ground + fork.y + dy, r, 0, TAU);
            }
          }
          ctx.fill();
        }
      }

      // Quiet leaves inside the crowns
      for (const { x, id, large, forks, tone } of trees) {
        const mass = lerpColor(sky, tone, night ? 0.42 : 0.4);
        const quiet = [lerpColor(mass, tone, 0.34), lerpColor(mass, tone, 0.2)];
        const random = leafAt(row, id);
        for (const fork of forks) for (let k = 0; k < (large ? 7 : 5); k++) {
          const [a, far, turn, size] = rolls(random, 4);
          const r = (large ? 0.2 * 0.92 ** fork.depth : 0.15) * Math.sqrt(far);
          const [lx, ly] = [x + fork.x + Math.cos(a * TAU) * r * 1.4, ground + fork.y + Math.sin(a * TAU) * r];
          if ((large && fork.depth === 0) || Math.abs(lx) > halfX + 0.06 || Math.abs(ly) > halfY + 0.06) continue;
          cluster(pen, lx, ly, 0.03 + size * 0.022, quiet, turn * TAU, false);
        }
      }

      // Ground
      const lawn = night ? toned(look, leaves[0], 0.24) : lerpColor(leaves[0], pale, 0.34);
      pen.form(lawn, (c) => {
        c.moveTo(-halfX - 0.1, ground + 0.4);
        for (let i = 0; i <= 48; i++) {
          const x = -halfX - 0.1 + (i / 48) * (halfX * 2 + 0.2);
          c.lineTo(x, ground - 0.02 - Math.sin((x - shift) * 2.96 - 1.57) * 0.016);
        }
        c.lineTo(halfX + 0.1, ground + 0.4);
        c.closePath();
      });

      for (const { x, id, large, plan, forks, tones } of trees) {
        const at = (fork: Fork): Dot => [x + fork.x, ground + fork.y];
        const [root] = forks;
        const thick = plan.thick;
        // Trunk and roots
        for (const s of [-1, 1]) pen.limb(kit.bark, [[x + s * thick * 0.5, ground - thick * 1.4], [x + s * thick * 1.5, ground - 0.004], [x + s * thick * 3.2, ground + 0.02]], [thick * 0.5, thick * 0.32, thick * 0.1]);
        const twigs: [Dot, number, number][] = [];
        const branch = (from: Dot, to: Dot, w0: number, w1: number) => {
          const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
          const mid: Dot = [from[0] + dx * 0.55, from[1] + dy * 0.28];
          pen.limb(kit.bark, [from, mid, to], [w0, mix(w0, w1, 0.6), w1]);
          pen.curve(light(look, kit.bark, 0.2), w1 * 0.24, [between(from, mid, 0.25), between(mid, to, 0.2), between(mid, to, 0.7)]);
        };
        const paint = (fork: Fork) => {
          for (const child of fork.children) {
            branch(at(fork), at(child), fork.thick * 0.72, child.thick * 0.86);
            paint(child);
          }
          // Twigs go on dividing in the same way
          const [fx, fy] = at(fork);
          const ends = fork.children.length === 0;
          const sprout = (px: number, py: number, angle: number, long: number, w: number, more: number) => {
            const [ex, ey] = polar(long, angle, px, py);
            pen.limb(kit.bark, [[px, py], [ex, ey]], [w, w * 0.7]);
            if (more === 0) twigs.push([[ex, ey], angle, long]);
            else for (const s of [-1, 1]) sprout(ex, ey, angle + s * 0.55, long * 0.7, w * 0.7, more - 1);
          };
          if (ends) for (const a of [-2.5, -1.57, -0.64]) sprout(fx, fy, a, 0.07 * (large ? 1 : 1.1), fork.thick * 0.5, 1);
          else if (fork.depth > 0) for (const a of [-1.57, fork.place % 2 ? 0.5 : 2.64]) sprout(fx, fy, a, 0.075, fork.thick * 0.42, 1);
        };
        pen.limb(kit.bark, [[x, ground + 0.01], [x + thick * 0.12, ground + root.y * 0.5], at(root)], [thick * 1.16, thick * 0.92, thick * 0.94]);
        for (const [dx, a, b] of [[-0.5, 0.2, 0.62], [0.05, 0.1, 0.46], [0.5, 0.3, 0.8]]) pen.curve(light(look, kit.bark, 0.2), thick * 0.1, [[x + dx * thick, ground + root.y * a], [x + dx * thick * 0.8, ground + root.y * ((a + b) / 2)], [x + dx * thick, ground + root.y * b]]);
        paint(root);
        for (const [[lx, ly], angle] of twigs) if (Math.abs(lx) < halfX + 0.1 && Math.abs(ly) < halfY + 0.1) cluster(pen, lx, ly, large ? 0.056 : 0.05, tones, angle);

        // A squirrel on a board that hangs from the branch
        if (large) {
          const s = wrap(id / 2 + row, 2) === 1 ? -1 : 1;
          const near2 = forks.find(({ depth, place }) => depth === 1 && place === (s > 0 ? 1 : 0)) ?? root;
          const [bx, by] = [x + near2.x + s * 0.0, ground + near2.y + 0.27];
          for (const d of [-0.1, 0.1]) pen.line(kit.line, 0.005, [bx + d, by - 0.24], [bx + d, by]);
          pen.box(kit.wood, bx - 0.13, by, 0.26, 0.018, 0.004);
          squirrel(pen, kit, bx - s * 0.03, by, 0.13, cloth(id + 2), false, false);
          pen.ball(kit.glass, bx + s * 0.07, by - 0.018, 0.022, 0.02);
        }

        // Portraits, the small ones first
        const count = forks.length;
        for (const [n, fork] of [...forks].reverse().entries()) {
          const [fx, fy] = at(fork);
          const [there, tilt, look1, look2] = rolls(faceAt(row, id, fork.depth * 64 + fork.place), 4);
          const gap = plan.spread / 2 ** fork.depth;
          const size = large ? Math.min(0.118 * 0.9 ** fork.depth, gap * 0.92 + 0.012) : [0.084, 0.076][fork.depth];
          if (Math.abs(fx) > halfX + size * 2 || Math.abs(fy) > halfY + size * 2.4) continue;
          // Everybody is there once before anybody comes a second time
          const serial = (large ? count - 1 - n : 15 + (count - 1 - n)) + wrap(id + row * 5, 40) * 9 + Math.floor(firstFace * RELATIVES.length);
          const elder = fork.depth === 0 && large;
          if (there > family && !elder) {
            cluster(pen, fx, fy, size * 0.8, tones, -1.57);
            continue;
          }
          const kind = 1 + wrap(serial, RELATIVES.length + 1);
          const taste: Taste = { coat: cloth(serial * 3 + 1), trim: distinct(cloth(serial * 3 + 1), [cloth(serial + 2), gold, pale, kit.red], 90), hat: distinct(sky, [cloth(serial * 2 + Math.floor(look1 * 3)), cloth(serial + 1)], 60) };
          if (kind === RELATIVES.length + 1 && !elder) {
            nest(pen, kit, fx, fy, size * 0.92, taste.coat);
            continue;
          }
          const who = elder ? 0 : kind >= RELATIVES.length ? -1 : kind;
          const tone = mounts[wrap(serial * 5 + Math.floor(firstFrame * mounts.length), mounts.length)];
          frame(pen, kit, fx, fy + size * 0.1, size * 0.86, (tilt - 0.5) * 0.16, {
            shape: (['oval', 'square', 'round', 'oval', 'square'] as const)[wrap(serial * 2 + Math.floor(look2 * 2), 5)],
            style: elder ? 3 : wrap(serial * 3 + 1, 4),
            tone,
            inner: distinct(tone, [lerpColor(night ? lerpColor(pale, ink, 0.24) : pale, cloth(serial * 2), 0.3), pale], 60),
            taste,
            who,
          });
        }
      }

      // Those who look after the pictures
      for (const { x, id, large, forks } of trees) if (large) {
        const left = forks.find(({ depth, place }) => depth === 1 && place === 0) ?? forks[0];
        const right = forks.find(({ depth, place }) => depth === 1 && place === 1) ?? forks[0];
        const second = wrap(id / 2 + row, 2) === 1;
        const near1 = second ? right : left;
        const s = second ? -1 : 1;
        // On a ladder
        const [lx, ly] = [x + near1.x + s * 0.17, ground + near1.y + 0.17];
        for (const d of [-0.024, 0.024]) pen.limb(kit.wood, [[lx + d, ly], [lx + s * 0.05 + d * 1.6, ground]], [0.006, 0.007]);
        for (let k = 1; k < 8; k++) pen.line(light(look, kit.wood, 0.3), 0.009, [lx + s * 0.05 * (k / 8) - 0.026 - k * 0.0015, mix(ly, ground, k / 8)], [lx + s * 0.05 * (k / 8) + 0.026 + k * 0.0015, mix(ly, ground, k / 8)]);
        squirrel(pen, kit, lx, ly + 0.012, 0.15, cloth(id + 1), s > 0);
        // On the lawn: a studio on one side, a late arrival on the other
        const sitter = 1 + wrap(id * 2 + row * 3 + Math.floor(firstFace * 9), 4);
        const taste: Taste = { coat: cloth(id + row), trim: gold, hat: cloth(id + 2) };
        studio(pen, kit, x + s * 0.4, ground + 0.012, 0.21, [1, 4, 12, 15][sitter - 1], taste);
        tortoise(pen, kit, x - s * 0.62, ground + 0.02, 0.17, cloth(id + 1), s < 0);
      }
    }
    ctx.restore();
  },
};
