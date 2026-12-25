import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bucketSize', label: 'Bucket Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'variety', label: 'Variety (few kinds to many)', min: 0.2, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'customers', label: 'Customers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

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
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86', '#6d4430'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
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
      ctx.lineWidth = Math.max(rim, Math.min(1.2, 0.3 + pixel * 0.04) / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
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
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 70 ? 6 : 3);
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
interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  /** Trousers, or a skirt whose hem swings */
  skirt: boolean;
  /** Which hair, 0 to 6 */
  style: number;
}

// ── Flower heads from above, one unit in radius ─────────

/** A round of petals in one path */
function petals(pen: Pen, color: string, n: number, inner: number, outer: number, fat: number, { turn = 0, point = 0.5, rim = pen.rim }: { turn?: number; /** 0 blunt, 1 pointed */ point?: number; rim?: number } = {}) {
  pen.form(color, (c) => {
    for (let i = 0; i < n; i++) {
      const a = turn + (i * TAU) / n;
      const wide = (fat * Math.PI) / n;
      const belly = mix(outer * 0.92, mix(inner, outer, 0.5), point);
      c.moveTo(...polar(inner, a));
      c.bezierCurveTo(...polar(mix(inner, belly, 0.6), a - wide), ...polar(belly * mix(1.12, 1, point), a - wide * 0.9), ...polar(outer, a));
      c.bezierCurveTo(...polar(belly * mix(1.12, 1, point), a + wide * 0.9), ...polar(mix(inner, belly, 0.6), a + wide), ...polar(inner, a));
      c.closePath();
    }
  }, pen.pixel < 13 ? 0 : rim);
}
const speckle = (pen: Pen, color: string, n: number, r: number, size: number) => pen.pixel > 9 && pen.form(color, (c) => {
  for (let i = 0; i < n; i++) {
    const [x, y] = polar(r * Math.sqrt((i + 0.5) / n), i * 2.4);
    c.moveTo(x + size, y);
    c.arc(x, y, size, 0, TAU);
  }
}, 0);

interface Bloom {
  /** Main colour, a second one, and the greens */
  tone: string;
  other: string;
  leaf: string;
  stem: string;
}
type Head = (pen: Pen, bloom: Bloom, i: number) => void;

const rose: Head = (pen, { tone }, i) => {
  const { look } = pen;
  pen.blob(deep(look, tone, 0.2), Array.from({ length: 10 }, (_, k): Dot => polar(k % 2 ? 1 : 0.88, (k * TAU) / 10)));
  pen.disc(tone, 0, 0, 0.74);
  pen.stroke(deep(look, tone, 0.5), 0.085, (c) => {
    // Petals wind into the bud
    for (let k = 0; k < 7; k++) {
      const [r, a] = [0.78 - k * 0.105, k * 2.0 + i];
      c.moveTo(...polar(r, a));
      c.arc(0, 0, r, a, a + 1.75);
    }
  });
  pen.arc(light(look, tone, 0.45), 0.09, 0, 0, 0.86, 3.4 + i, 4.5 + i);
};
const sunflower: Head = (pen, { tone }, i) => {
  const { look } = pen;
  petals(pen, deep(look, tone, 0.18), 15, 0.4, 1, 1.25, { turn: 0.2 + i, point: 0.7 });
  petals(pen, tone, 15, 0.4, 0.93, 1.1, { turn: i, point: 0.7 });
  pen.ball(near(look, 26, look.night ? 0.4 : 0.26), 0, 0, 0.5);
  if (pen.pixel > 13) speckle(pen, near(look, 40, 0.62), 34, 0.44, 0.03);
  pen.disc(near(look, 90, 0.44), 0, 0, 0.15);
};
const lily: Head = (pen, { tone }, i) => {
  const { look } = pen;
  petals(pen, deep(look, tone, 0.12), 3, 0, 1.08, 1.0, { turn: 1.047 + i, point: 0.8 });
  petals(pen, tone, 3, 0, 1.08, 1.15, { turn: i, point: 0.8 });
  pen.stroke(deep(look, tone, 0.35), 0.05, (c) => {
    for (let k = 0; k < 6; k++) {
      c.moveTo(...polar(0.2, k * 1.047 + i));
      c.lineTo(...polar(0.82, k * 1.047 + i));
    }
  });
  pen.form(deep(look, tone, 0.45), (c) => {
    for (let k = 0; k < 12; k++) {
      const [x, y] = polar(0.36 + (k % 2) * 0.16, k * 0.5236 + i + 0.1);
      c.moveTo(x + 0.035, y);
      c.arc(x, y, 0.035, 0, TAU);
    }
  }, 0);
  for (let k = 0; k < 6; k++) pen.line(near(look, 95, 0.6), 0.045, [0, 0], polar(0.36, k * 1.047 + i + 0.5));
  for (let k = 0; k < 6; k++) pen.disc(near(look, 20, 0.44), ...polar(0.4, k * 1.047 + i + 0.5), 0.1, 0.055, k * 1.047 + i + 2.07);
};
const thistle: Head = (pen, { tone }, i) => {
  const { look } = pen;
  petals(pen, deep(look, tone, 0.35), 22, 0.2, 1.02, 0.9, { turn: i, point: 1 });
  petals(pen, tone, 18, 0.1, 0.78, 1.1, { turn: i + 0.1, point: 1, rim: 0.03 });
  petals(pen, light(look, tone, 0.4), 11, 0, 0.46, 1.1, { turn: i, point: 1, rim: 0.03 });
};
const tulip: Head = (pen, { tone, other }, i) => {
  const { look } = pen;
  petals(pen, deep(look, tone, 0.22), 3, 0.1, 0.92, 2.2, { turn: i, point: 0.3 });
  petals(pen, tone, 3, 0.1, 0.78, 2.1, { turn: i + 1.047, point: 0.3 });
  pen.stroke(light(look, tone, 0.45), 0.07, (c) => {
    for (let k = 0; k < 3; k++) {
      c.moveTo(...polar(0.4, k * 2.094 + i + 1.047));
      c.lineTo(...polar(0.66, k * 2.094 + i + 1.047));
    }
  });
  pen.disc(deep(look, other, 0.4), 0, 0, 0.2);
  pen.disc(near(look, 60, 0.8), 0, 0, 0.09);
};
const daisy: Head = (pen, { tone }, i) => {
  petals(pen, tone, 12, 0.2, 1, 1.0, { turn: i, point: 0.35 });
  pen.ball(near(pen.look, 48, 0.76), 0, 0, 0.32);
  pen.disc(near(pen.look, 36, 0.62), 0.05, 0.06, 0.18);
};
const hydrangea: Head = (pen, { tone, other }, i) => {
  const { look } = pen;
  pen.ball(deep(look, tone, 0.35), 0, 0, 0.98);
  const blend = lerpColor(tone, other, 0.4);
  for (const [k, color] of [tone, light(look, tone, 0.35), blend].entries()) pen.form(color, (c) => {
    for (let j = k; j < 26; j += 3) {
      const [x, y] = polar(0.9 * Math.sqrt((j + 0.4) / 26), j * 2.4 + i);
      for (let q = 0; q < 4; q++) {
        const [px, py] = polar(0.095, q * 1.571 + j, x, y);
        c.moveTo(px + 0.085, py);
        c.arc(px, py, 0.085, 0, TAU);
      }
    }
  }, 0);
  if (pen.pixel > 18) speckle(pen, look.pale, 26, 0.9, 0.03);
};
const carnation: Head = (pen, { tone }, i) => {
  const { look } = pen;
  for (const [k, r] of [1, 0.74, 0.46].entries()) pen.poly(k === 1 ? light(look, tone, 0.18) : k ? light(look, tone, 0.36) : tone, Array.from({ length: 34 }, (_, j): Dot => polar(r * (j % 2 ? 1 : 0.84) * (1 + Math.sin(j * 0.92 + i + k) * 0.05), (j * TAU) / 34 + k)), k ? 0.05 : undefined);
  pen.arc(deep(look, tone, 0.4), 0.06, 0.02, 0, 0.2, 0.4 + i, 3.6 + i);
};
const gerbera: Head = (pen, { tone, other }, i) => {
  const { look } = pen;
  petals(pen, tone, 20, 0.24, 1, 0.98, { turn: i, point: 0.25 });
  petals(pen, light(look, tone, 0.3), 14, 0.2, 0.66, 0.9, { turn: i + 0.1, point: 0.4, rim: 0.03 });
  pen.ball(deep(look, other, 0.35), 0, 0, 0.3);
  pen.stroke(near(look, 48, 0.8), 0.07, (c) => c.arc(0, 0, 0.2, 0, TAU));
};
const pompon: Head = (pen, { tone }, i) => {
  const { look } = pen;
  for (const [k, r] of [1, 0.8, 0.58, 0.36].entries()) petals(pen, k % 2 ? light(look, tone, 0.22) : deep(look, tone, 0.06), 17 - k * 3, 0, r, 1.15, { turn: i + k * 0.5, point: 0.1, rim: 0.04 });
};
const anemone: Head = (pen, { tone }, i) => {
  const { look } = pen;
  petals(pen, tone, 7, 0.05, 1, 1.35, { turn: i, point: 0.05 });
  pen.disc(look.pale, 0, 0, 0.44);
  pen.form(look.ink, (c) => {
    for (let k = 0; k < 16; k++) {
      const [x, y] = polar(0.35, k * 0.393);
      c.moveTo(x + 0.035, y);
      c.arc(x, y, 0.035, 0, TAU);
    }
    c.moveTo(0.19, 0);
    c.arc(0, 0, 0.19, 0, TAU);
  }, 0);
};
const poppy: Head = (pen, { tone }, i) => {
  const { look } = pen;
  petals(pen, tone, 4, 0, 1, 1.9, { turn: i, point: 0.05 });
  pen.stroke(deep(look, tone, 0.35), 0.045, (c) => {
    for (let k = 0; k < 12; k++) {
      c.moveTo(...polar(0.5, k * 0.5236 + i));
      c.lineTo(...polar(0.84, k * 0.5236 + i + 0.05));
    }
  });
  petals(pen, look.ink, 4, 0, 0.42, 1.2, { turn: i, point: 0.3, rim: 0 });
  pen.ball(near(look, 100, 0.6), 0, 0, 0.16, 0.16, 0, 0.03);
};
const protea: Head = (pen, { tone, other }, i) => {
  const { look } = pen;
  petals(pen, deep(look, tone, 0.25), 12, 0.2, 1, 1.3, { turn: i, point: 0.85 });
  petals(pen, tone, 11, 0.2, 0.8, 1.3, { turn: i + 0.2, point: 0.85 });
  pen.ball(light(look, other, 0.65), 0, 0, 0.42);
  petals(pen, deep(look, other, 0.12), 13, 0, 0.38, 0.8, { turn: i, point: 1, rim: 0 });
};

/** Heads laid out like seeds, the middle one on top */
const heaped = (head: Head, n: number, size: number, spread = 0.86) => (pen: Pen, bloom: Bloom, own: readonly number[]) => {
  for (let i = n - 1; i >= 0; i--) {
    const [x, y] = n < 5 ? polar(n === 1 ? 0 : spread * 0.62, (i * TAU) / n + own[0] * 6) : polar(spread * Math.sqrt((i + 0.25) / n), i * 2.4 + own[0] * 6);
    const by = 0.86 + own[(i % 6) + 1] * 0.26;
    // Small heads have no outlines, so a dark edge keeps them apart
    if (pen.pixel * size < 13) pen.disc(deep(pen.look, bloom.tone, 0.55), x, y, size * by * 1.04);
    pen.at(x, y, size * by, (p) => head(p, i % 4 === 3 ? { ...bloom, tone: light(p.look, bloom.tone, 0.22) } : bloom, i * 1.7), 0, false, 0.05);
  }
};
/** Sprigs that lean out over the edge on all sides */
const fanned = (n: number, sprig: (pen: Pen, bloom: Bloom, i: number) => void, layers = 2) => (pen: Pen, bloom: Bloom, own: readonly number[]) => {
  for (let layer = 0; layer < layers; layer++) {
    const count = Math.round(n * (1 - layer * 0.4));
    for (let i = 0; i < count; i++) pen.at(0, 0, 1 - layer * 0.36, (p) => sprig(p, bloom, i + layer * 3), (i * TAU) / count + own[0] * 6 + layer * 0.3 + (own[i % 7] - 0.5) * 0.12);
  }
};
const lavender = (pen: Pen, { tone, stem }: Bloom, i: number) => {
  const { look } = pen;
  pen.line(stem, 0.03, [0, 0], [0.7, 0]);
  for (let k = 0; k < 6; k++) for (const s of [-1, 1]) pen.ball(k % 2 ? tone : light(look, tone, 0.3), 0.62 + k * 0.105, s * 0.045, 0.075, 0.048, s * 0.5, 0.014);
  pen.ball(light(look, tone, i % 2 ? 0.45 : 0.2), 1.25, 0, 0.055, 0.04, 0, 0.014);
};
const gladiolus = (pen: Pen, { tone, leaf }: Bloom, i: number) => {
  const { look } = pen;
  pen.poly(leaf, [[0.1, 0.02], [0.7, 0.22], [1.15, 0.3], [0.62, 0.1]], 0.014);
  for (let k = 5; k >= 0; k--) {
    const [x, r] = [0.36 + k * 0.17, 0.16 - k * 0.017];
    pen.at(x, (k % 2 ? 1 : -1) * 0.035, r, (p) => {
      petals(p, k % 2 ? tone : light(look, tone, 0.25), 5, 0, 1, 1.5, { turn: k + i, point: 0.3, rim: 0.09 });
      p.disc(light(look, near(look, 55, 0.8), 0.3), 0, 0, 0.28);
    });
  }
};
const blossomBranch = (pen: Pen, { tone, other }: Bloom, i: number) => {
  const { look } = pen;
  const bark = near(look, 22, look.night ? 0.5 : 0.32);
  const bend = (i % 2 ? 1 : -1) * 0.1;
  pen.limb(bark, [[0, 0], [0.5, bend], [0.95, -bend * 0.4], [1.42, bend * 0.6]], [0.04, 0.034, 0.024, 0.012], 0.016);
  pen.limb(bark, [[0.62, bend * 0.7], [0.86, bend * 2.4]], [0.024, 0.012], 0.016);
  for (const [k, [x, y]] of ([[0.52, bend * 0.4], [0.78, bend * 0.1], [0.98, -bend * 0.9], [1.2, bend * 0.8], [0.9, bend * 2.5], [1.42, bend * 0.5], [0.66, -bend * 0.8]] as const).entries()) pen.at(x, y, k % 3 === 2 ? 0.075 : 0.115, (p) => {
    petals(p, k % 2 ? tone : light(look, tone, 0.4), 5, 0, 1, 1.3, { turn: k + i, point: 0.1, rim: 0.1 });
    p.disc(other, 0, 0, 0.24);
  });
};
const eucalyptus = (pen: Pen, { leaf, tone }: Bloom, i: number) => {
  const { look } = pen;
  pen.curve(lerpColor(leaf, tone, 0.5), 0.03, [[0, 0], [0.6, i % 2 ? 0.06 : -0.06], [1.3, 0]]);
  for (let k = 0; k < 6; k++) for (const s of [-1, 1]) {
    const x = 0.4 + k * 0.17;
    pen.ball(k % 2 ? light(look, leaf, 0.3) : light(look, leaf, 0.48), x, s * (0.115 - k * 0.009), 0.115 - k * 0.011, 0.092 - k * 0.009, s * 0.5, 0.016);
  }
  pen.ball(light(look, leaf, 0.5), 1.38, 0, 0.05, 0.04, 0, 0.016);
};
/** Baby's breath: a cloud of points */
const cloud = (pen: Pen, { tone, stem }: Bloom, own: readonly number[]) => {
  const { look } = pen;
  pen.stroke(stem, 0.02, (c) => {
    for (let i = 0; i < 20; i++) {
      c.moveTo(0, 0);
      c.lineTo(...polar(0.98, i * 0.314));
    }
  });
  for (const [k, color] of [deep(look, tone, 0.2), tone, look.pale].entries()) pen.form(color, (c) => {
    for (let i = k; i < 96; i += 3) {
      const [x, y] = polar(1.16 * Math.sqrt((i + 0.5) / 96), i * 2.4 + own[0] * 6);
      const r = 0.05 + ((i * 7) % 5) * 0.007;
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, TAU);
    }
  }, k ? 0.012 : 0.02);
};

interface Kind {
  fill: (pen: Pen, bloom: Bloom, own: readonly number[]) => void;
  /** Hues it comes in; -1 is the palest colour */
  hues: readonly number[];
  level: number;
  other: number;
  /** One head for bunches, where the kind has round heads */
  head: Head;
}
const kind = (fill: Kind['fill'], head: Head, hues: readonly number[], level: number, other = 50): Kind => ({ fill, head, hues, level, other });
const KINDS: readonly Kind[] = [
  kind(heaped(rose, 9, 0.38), rose, [352, 48, -1, 12], 0.56),
  kind(heaped(sunflower, 3, 0.68, 0.92), sunflower, [50, 42], 0.78),
  kind(fanned(15, lavender), thistle, [280, 250], 0.56),
  kind(heaped(tulip, 12, 0.32, 0.92), tulip, [8, 50, 300, 340], 0.62),
  kind(heaped(hydrangea, 3, 0.66, 0.9), hydrangea, [215, 330, 280], 0.62, 300),
  kind(heaped(lily, 5, 0.6, 0.82), lily, [-1, 340, 48], 0.78),
  kind(heaped(thistle, 10, 0.34, 0.92), thistle, [265, 215], 0.5),
  kind(heaped(gerbera, 6, 0.48, 0.86), gerbera, [10, 340, 52], 0.64, 10),
  kind(fanned(8, blossomBranch), anemone, [345, -1], 0.78, 350),
  kind(heaped(daisy, 17, 0.27, 0.98), daisy, [-1], 0.95),
  kind(heaped(carnation, 9, 0.38, 0.9), carnation, [345, 5, -1], 0.6),
  kind(fanned(9, eucalyptus), daisy, [150], 0.5),
  kind(heaped(pompon, 7, 0.44, 0.88), pompon, [46, 310, 6], 0.68),
  kind(heaped(anemone, 8, 0.4, 0.9), anemone, [250, 355, -1], 0.54),
  kind(fanned(8, gladiolus), tulip, [12, 325, 48], 0.62),
  kind(heaped(poppy, 6, 0.48, 0.88), poppy, [8, 48], 0.54),
  kind(heaped(protea, 4, 0.56, 0.95), protea, [345, 15], 0.66, 45),
  kind(cloud, daisy, [-1, 335], 0.86),
];

function bloomOf(look: Look, { hues, level, other }: Kind, roll: number): Bloom {
  const hue = pick(hues, roll);
  const lift = look.night ? 0.08 : 0;
  /** Flowers keep most of the palette's own strength */
  const petal = (h: number, by: number) => (look.single ? near(look, h, by + lift) : lerpColor(nearestHue(look.brights, h), near(look, h, by + lift), 0.3));
  const green = near(look, 128, look.night ? 0.5 : 0.42);
  return { tone: hue < 0 ? lerpColor(look.pale, near(look, 45, 0.85), 0.12) : petal(hue, level), other: petal(other, 0.5), leaf: green, stem: light(look, green, 0.2) };
}

// ── Buckets and crates ─────────

function bucket(pen: Pen, color: string, what: Kind, bloom: Bloom, own: readonly number[]) {
  const { look } = pen;
  pen.disc(withAlpha(look.ink, look.night ? 0.42 : 0.32), 0.12, 0.16, 1.12);
  // Handle, lying on the rim
  pen.stroke(deep(look, color, 0.55), 0.06, (c) => c.arc(0, 0, 1.08, 0.5 + own[7] * 3, 1.9 + own[7] * 3));
  pen.ball(color, 0, 0, 0.98);
  pen.stroke(light(look, color, 0.6), 0.055, (c) => c.arc(0, 0, 0.92, 3.3, 5.0));
  pen.disc(deep(look, bloom.leaf, 0.55), 0, 0, 0.84);
  for (let i = 0; i < 11; i++) pen.at(0, 0, 1, (p) => {
    p.blob(i % 2 ? bloom.leaf : deep(look, bloom.leaf, 0.22), [[0.3, 0], [0.72, -0.15], [1.06 + (i % 3) * 0.06, 0], [0.72, 0.15]], 0.02);
    p.line(light(look, bloom.leaf, 0.35), 0.018, [0.55, 0], [0.98, 0]);
  }, (i * TAU) / 11 + own[8] * 3);
  what.fill(pen, bloom, own);
}

/** A cone of paper with flowers looking out at the top, its tip at the origin */
function bunch(pen: Pen, look: Look, what: Kind, bloom: Bloom, paper: string, band: string) {
  for (const s of [-1, 0, 1]) pen.poly(bloom.leaf, [[s * 0.3, -0.7], [s * 0.5 - 0.1, -1.28], [s * 0.42 + 0.12, -0.8]], 0.03);
  for (const [x, y, r] of [[-0.32, -0.98, 0.25], [0.32, -0.98, 0.25], [0, -1.16, 0.27], [-0.14, -0.84, 0.23], [0.18, -0.8, 0.22]]) pen.at(x, y, r, (p) => what.head(p, bloom, x * 9), 0, false, 0.08);
  pen.poly(paper, [[0, 0.1], [-0.5, -0.86], [-0.22, -0.72], [0.04, -0.62], [0.26, -0.72], [0.5, -0.86]]);
  pen.facet(deep(look, paper, 0.16), [0, 0.1], [0.04, -0.62], [0.26, -0.72], [0.5, -0.86]);
  for (const t of [0.35, 0.6]) pen.line(withAlpha(band, 0.8), 0.04, [-0.5 * t, 0.1 - 0.96 * t], [0.5 * t, 0.1 - 0.96 * t]);
  pen.line(band, 0.07, [-0.11, -0.1], [0.11, -0.1]);
}

/** Bunches lie side by side in a crate */
function crate(pen: Pen, wood: string, wide: number, kinds: readonly { what: Kind; bloom: Bloom }[], paper: string, own: readonly number[]) {
  const { look } = pen;
  pen.flat(withAlpha(look.ink, look.night ? 0.42 : 0.32), -wide + 0.1, -0.84, wide * 2, 1.84, 0.06);
  pen.box(wood, -wide, -0.92, wide * 2, 1.84, 0.05);
  pen.flat(deep(look, wood, 0.55), -wide + 0.09, -0.83, wide * 2 - 0.18, 1.66, 0.03);
  if (own[9] < 0.5) {
    const n = Math.round(wide / 0.4);
    for (let i = 0; i < n; i++) pen.at(((i + 0.5) / n - 0.5) * (wide * 2 - 0.24), 0.66, 1.02, (p) => bunch(p, look, kinds[i % kinds.length].what, kinds[i % kinds.length].bloom, i % 2 ? paper : look.pale, pick(look.brights, own[i % 6])), (own[i % 7] - 0.5) * 0.2);
  } else {
    // Small pots in rows
    const cols = Math.round(wide / 0.32);
    for (let row = 0; row < 3; row++) for (let col = 0; col < cols; col++) {
      const { what, bloom } = kinds[(row + (own[8] < 0.5 ? 0 : col)) % kinds.length];
      pen.at(((col + 0.5) / cols - 0.5) * (wide * 2 - 0.2), (row - 1) * 0.54, 0.25, (p) => {
        p.ball(near(look, 18, 0.5), 0, 0, 0.98, 0.98, 0, 0.09);
        for (let k = 0; k < 6; k++) p.at(0, 0, 1, (q) => q.blob(bloom.leaf, [[0.1, 0], [0.7, -0.24], [1.12, 0], [0.7, 0.24]], 0.06), k * 1.047 + col);
        p.at(0, 0, 0.74, (q) => what.head(q, bloom, row + col), 0, false, 0.08);
      });
    }
  }
  pen.stroke(light(look, wood, 0.35), 0.035, (c) => {
    c.moveTo(-wide + 0.05, -0.87);
    c.lineTo(wide - 0.05, -0.87);
  });
  for (const x of [-wide + 0.05, wide - 0.05]) for (const y of [-0.87, 0.87]) pen.disc(deep(look, wood, 0.6), x, y, 0.028);
}

// ── People from above, shoulders one unit wide; they look up ─────────

type Hair = (pen: Pen, wear: Wear) => void;
const crown = (pen: Pen, hair: string) => {
  pen.ball(hair, 0, 0, 0.29, 0.31);
  pen.arc(light(pen.look, hair, 0.35), 0.035, 0, 0, 0.19, 3.6, 5.2);
};
const nose = (pen: Pen, skin: string) => pen.ball(skin, 0, -0.27, 0.06, 0.07);
const HEADS: readonly Hair[] = [
  (pen, { hair, skin }) => {
    nose(pen, skin);
    crown(pen, hair);
  },
  // A straw hat with a flower
  (pen, { trim }) => {
    const straw = near(pen.look, 45, 0.76);
    pen.ball(straw, 0, 0, 0.5);
    pen.stroke(deep(pen.look, straw, 0.25), 0.02, (c) => {
      for (let i = 0; i < 18; i++) {
        c.moveTo(...polar(0.3, i * 0.349));
        c.lineTo(...polar(0.47, i * 0.349 + 0.12));
      }
    });
    pen.ball(trim, 0, 0, 0.27);
    pen.ball(light(pen.look, straw, 0.25), 0.01, -0.01, 0.22, 0.21, 0, 0.02);
    pen.at(0.24, 0.12, 0.13, (p) => daisy(p, { tone: pen.look.pale, other: trim, leaf: trim, stem: trim }, 0), 0, false, 0.1);
  },
  // A bun
  (pen, { hair, skin, trim }) => {
    nose(pen, skin);
    crown(pen, hair);
    pen.line(trim, 0.05, [-0.24, 0.26], [0.24, 0.12]);
    pen.ball(hair, 0, 0.19, 0.16);
  },
  // Two plaits
  (pen, { hair, skin, trim }) => {
    nose(pen, skin);
    for (const side of [-1, 1]) {
      pen.limb(hair, [[side * 0.22, 0.05], [side * 0.36, 0.18], [side * 0.33, 0.42]], [0.08, 0.09, 0.04]);
      pen.ball(trim, side * 0.26, 0.07, 0.06, 0.06, 0, 0.02);
    }
    crown(pen, hair);
  },
  // Grey hair around a bald crown
  (pen, { skin }) => {
    nose(pen, skin);
    pen.ball(lerpColor(pen.look.ink, pen.look.pale, 0.72), 0, 0.03, 0.29, 0.28);
    pen.disc(skin, 0, -0.05, 0.2, 0.22);
    pen.disc(withAlpha(pen.look.pale, 0.6), -0.06, -0.12, 0.07, 0.04, -0.6);
  },
  // A beret
  (pen, { trim, skin, hair }) => {
    nose(pen, skin);
    pen.ball(hair, 0, 0.05, 0.27, 0.27);
    pen.ball(trim, 0.05, -0.01, 0.34, 0.31, 0.3);
    pen.arc(light(pen.look, trim, 0.45), 0.04, 0.05, -0.01, 0.22, 3.4, 4.8);
    pen.line(deep(pen.look, trim, 0.5), 0.05, [0.05, -0.02], [0.08, -0.08]);
  },
  // A headscarf with dots
  (pen, { trim, skin }) => {
    for (const side of [-1, 1]) pen.poly(trim, [[side * 0.03, 0.2], [side * 0.26, 0.4], [side * 0.08, 0.44]]);
    pen.ball(skin, 0, -0.3, 0.07, 0.08);
    pen.ball(trim, 0, 0, 0.33, 0.31);
    for (const [x, y] of [[-0.14, -0.1], [0.12, -0.14], [0, 0.06], [-0.18, 0.12], [0.18, 0.1]]) pen.disc(light(pen.look, trim, 0.75), x, y, 0.045);
  },
  // Curls
  (pen, { hair, skin }) => {
    nose(pen, skin);
    for (let i = 0; i < 9; i++) pen.ball(hair, ...polar(0.24, i * 0.698), 0.13);
    pen.disc(hair, 0, 0, 0.27);
    pen.arc(light(pen.look, hair, 0.3), 0.04, 0, 0, 0.18, 3.6, 5.0);
  },
];

function drawWalker(pen: Pen, wear: Wear, head: Hair, step: number, carry: 'bunch' | 'bag' | 'both' | 'none', goods: { front?: (pen: Pen) => void; bag: string; full?: (pen: Pen) => void }) {
  const { look } = pen;
  const { top, skin, trim, low, shoe } = wear;
  pen.disc(withAlpha(look.ink, look.night ? 0.4 : 0.28), 0.14, 0.18, 0.58, 0.42);
  const way = step < 0.5 ? 1 : -1;
  // Legs in mid-step
  for (const s of [-1, 1]) {
    const y = s * way * 0.26;
    pen.limb(low, [[s * 0.16, 0], [s * 0.17, y * 0.8]], [0.13, 0.11]);
    pen.ball(shoe, s * 0.17, y - 0.08, 0.1, 0.17);
  }
  const arm = (s: number, elbow: Dot, hand: Dot) => {
    pen.limb(skin, [[s * 0.4, 0.05], elbow, hand], [0.12, 0.1, 0.075]);
    pen.limb(top, [[s * 0.38, 0.08], elbow, between(elbow, hand, 0.45)], [0.16, 0.13, 0.11]);
    pen.ball(skin, hand[0], hand[1], 0.09, 0.085);
  };
  if (carry === 'bag' || carry === 'both') {
    // A basket on the arm
    pen.at(0.72, 0.02, 1, (p) => {
      p.ball(goods.bag, 0, 0, 0.3, 0.38);
      p.disc(deep(look, goods.bag, 0.5), 0, 0, 0.22, 0.3);
      goods.full?.(p);
      p.stroke(deep(look, goods.bag, 0.35), 0.06, (c) => {
        c.moveTo(-0.3, 0);
        c.quadraticCurveTo(0, -0.1, 0.3, 0);
      });
    });
    arm(1, [0.6, 0.2], [0.68, -0.05]);
  } else arm(1, [0.56, -0.24], carry === 'bunch' ? [0.2, -0.44] : [0.5, way * -0.42]);
  if (carry === 'bunch' || carry === 'both') {
    pen.at(-0.12, -0.36, 0.74, (p) => goods.front?.(p), -0.5);
    arm(-1, [-0.58, -0.22], [-0.16, -0.46]);
    if (carry === 'bunch') pen.ball(skin, 0.12, -0.46, 0.09, 0.08);
  } else arm(-1, [-0.58, 0.1], [-0.5, way * 0.42]);
  pen.blob(top, [[-0.5, 0.06], [-0.3, -0.18], [0, -0.22], [0.3, -0.18], [0.5, 0.06], [0.34, 0.26], [0, 0.31], [-0.34, 0.26]]);
  pen.arc(trim, 0.05, 0, 0.0, 0.33, 0.5, 2.64);
  pen.at(0, -0.04, 1.05, (p) => head(p, wear));
}

function dog(pen: Pen, coat: string, collar: string) {
  const { look } = pen;
  pen.disc(withAlpha(look.ink, 0.28), 0.12, 0.2, 0.5, 0.9);
  pen.limb(coat, [[0, 0.6], [0.1, 0.95], [0.34, 1.05]], [0.12, 0.09, 0.05]);
  for (const [x, y] of [[-0.3, -0.1], [0.32, 0.0], [-0.32, 0.5], [0.3, 0.42]]) pen.ball(coat, x, y - 0.08, 0.1, 0.17);
  pen.blob(coat, [[-0.33, 0.5], [-0.28, -0.1], [0, -0.3], [0.28, -0.1], [0.33, 0.5], [0, 0.75]]);
  pen.disc(deep(look, coat, 0.35), 0.06, 0.34, 0.18, 0.22);
  pen.line(collar, 0.14, [-0.24, -0.24], [0.24, -0.24]);
  pen.ball(coat, 0, -0.52, 0.33, 0.32);
  for (const side of [-1, 1]) pen.blob(deep(look, coat, 0.35), [[side * 0.22, -0.68], [side * 0.46, -0.6], [side * 0.46, -0.3], [side * 0.3, -0.4]]);
  pen.ball(light(look, coat, 0.3), 0, -0.82, 0.18, 0.18);
  pen.disc(look.ink, 0, -0.94, 0.09, 0.07);
}

function bumblebee(pen: Pen) {
  const { look } = pen;
  const gold = near(look, 48, 0.78);
  const wing = withAlpha(look.pale, 0.86);
  for (const s of [-1, 1]) {
    pen.at(s * 0.2, -0.16, 1, (p) => p.form(wing, (c) => c.ellipse(s * 0.42, -0.06, 0.48, 0.25, s * -0.45, 0, TAU), 0.05, look.ink));
    pen.at(s * 0.2, 0.1, 1, (p) => p.form(wing, (c) => c.ellipse(s * 0.3, 0.12, 0.34, 0.18, s * 0.5, 0, TAU), 0.05, look.ink));
  }
  const body = (c: Ctx) => c.ellipse(0, 0.12, 0.42, 0.6, 0, 0, TAU);
  pen.form(gold, body);
  pen.clip(body, () => {
    for (const y of [-0.06, 0.32]) pen.flat(look.ink, -0.6, y, 1.2, 0.19);
    pen.flat(look.pale, -0.6, 0.6, 1.2, 0.3);
  });
  pen.ball(lerpColor(look.ink, look.pale, 0.14), 0, -0.5, 0.27, 0.23, 0, 0.03);
  for (const s of [-1, 1]) {
    pen.ball(look.pale, s * 0.13, -0.58, 0.085, 0.09, 0, 0.02);
    pen.disc(look.ink, s * 0.1, -0.6, 0.04);
    pen.curve(look.ink, 0.04, [[s * 0.08, -0.7], [s * 0.16, -0.88], [s * 0.3, -0.92]]);
  }
}

// ── Stall slots ─────────

type SlotKind = 'bucket' | 'crate' | 'seller' | 'scales';
/** Along one row of a stall, with half its width in bucket radii */
const ROW: readonly [SlotKind, number][] = [
  ['bucket', 1.12], ['bucket', 1.28], ['bucket', 1.06], ['crate', 1.7], ['bucket', 1.22], ['bucket', 1.1], ['seller', 1.5], ['bucket', 1.3], ['bucket', 1.08], ['bucket', 1.2], ['scales', 1.05], ['bucket', 1.16], ['crate', 1.35], ['bucket', 1.26], ['bucket', 1.08],
];

// scheme-mode: semantic — bg tints the wet stones, hues pick the flowers, greens fill between them
export const flowerMarketBuckets: PatternGenerator = {
  name: 'flower-market-buckets',
  displayName: 'Flower Market Buckets',
  description:
    'A flower market seen from above. Buckets and crates brim with roses, sunflowers, lilies, thistles, lavender, tulips and blossom branches, among sellers, wrapping paper, scales, shoppers with bunches and a bee that has lost count.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bucketSize = getParam(options, paramDefs, 'bucketSize');
    const variety = getParam(options, paramDefs, 'variety');
    const customers = getParam(options, paramDefs, 'customers');
    const granularity = getParam(options, paramDefs, 'granularity');
    const scene = rolls(forkRand(rand), 6);
    const place = forkPlaces(rand);
    const { width, height } = options;

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights, single } = look;
    const paving = single ? lerpColor(bg, night ? pale : ink, night ? 0.12 : 0.26) : night ? lerpColor(bg, pale, 0.12) : lerpColor(lerpColor(pale, ink, 0.24), near(look, 210, 0.6), 0.18);
    const boards = single ? lerpColor(bg, night ? pale : ink, night ? 0.06 : 0.12) : lerpColor(near(look, 30, night ? 0.3 : 0.66), night ? bg : pale, night ? 0.3 : 0.52);
    const wood = near(look, 32, night ? 0.52 : 0.6);

    // The market shrinks more slowly than the control grows and stops at a few pixels.
    const over = getOversampleScale(options);
    const short = Math.min(width, height) / over;
    const unit = Math.max(short / (granularity > 1 ? granularity ** 0.58 : granularity), Math.min(short, 72));
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.0035);

    const r = 0.1 * bucketSize;
    const aisle = 0.27;
    const pace = r * 4.7 + aisle;
    const shift = (scene[0] - 0.5) * pace;
    const phase = scene[1] * TAU;
    const bend = (x: number) => shift + Math.sin(x * 1.5 + phase) * 0.055 + Math.sin(x * 3.3 + phase * 2) * 0.014;
    const lean = (x: number) => Math.atan(Math.cos(x * 1.5 + phase) * 0.082);

    // ── Wet stones
    pen.flat(deep(look, paving, 0.36), -w, -h, w * 2, h * 2);
    const sett = 0.066;
    for (let row = Math.floor((-h - 0.08) / sett) - 1; row * sett < h + 0.08; row++) for (let k = Math.floor(-w / sett) - 1; k * sett < w + sett; k++) {
      const own = rolls(place(1, row, k), 4);
      const x = (k + (row & 1) * 0.5) * sett;
      const y = row * sett + (bend(x) - shift);
      const stone = own[0] < 0.5 ? light(look, paving, own[1] * (night ? 0.12 : 0.3)) : deep(look, paving, own[1] * 0.18);
      pen.form(stone, (c) => c.roundRect(x - sett * 0.46, y - sett * 0.45, sett * 0.92, sett * 0.89, sett * 0.24), 0);
      if (own[2] < 0.34) pen.disc(withAlpha(night ? pale : light(look, near(look, 205, 0.6), 0.6), night ? 0.16 : 0.55), x - sett * 0.1, y - sett * 0.16, sett * 0.24, sett * 0.07, -0.2);
    }

    // ── Which kinds are on sale today
    const order = rolls(forkRand(rand), KINDS.length).map((roll, i) => ({ roll, i })).sort((a, b) => a.roll - b.roll).map(({ i }) => i);
    const kinds = Math.max(3, Math.round(2 + variety * (KINDS.length - 2)));
    const kindAt = (n: number) => KINDS[order[((n % kinds) + kinds) % kinds]];
    const metal = lerpColor(ink, pale, night ? 0.5 : 0.66);
    const wearOf = (own: readonly number[]): Wear => {
      const skin = pick(look.skins, own[0]);
      const top = distinct(skin, [pick(brights, own[1]), pick(brights, own[2]), pale], 80);
      const low = distinct(top, [pick(brights, own[3]), ink, pale], 80);
      return { skin, hair: pick(look.hairs, own[4]), top, low, trim: distinct(top, [pick(brights, own[5]), pale, ink], 80), shoe: deep(look, low, 0.45), skirt: false, style: 0 };
    };

    for (let band = Math.floor((-h - shift) / pace) - 1; band * pace + shift < h + pace; band++) {
      const middle = band * pace;
      // ── Wooden boards under the stall
      const [top, bottom] = [middle - r * 2.38, middle + r * 2.38];
      const plank = 0.115;
      for (let k = Math.floor(-w / plank) - 1; k * plank < w + plank; k++) {
        const own = rolls(place(2, band, k), 3);
        const [x0, x1] = [k * plank, (k + 1) * plank];
        pen.poly(own[0] < 0.5 ? light(look, boards, own[1] * 0.16) : deep(look, boards, own[1] * 0.12), [[x0 + 0.003, bend(x0) + top + own[2] * 0.012], [x1 - 0.003, bend(x1) + top + own[2] * 0.012], [x1 - 0.003, bend(x1) + bottom - own[2] * 0.012], [x0 + 0.003, bend(x0) + bottom - own[2] * 0.012]], 0.004);
      }

      // ── Petals on the path
      for (let k = Math.floor(-w / 0.1) - 1; k * 0.1 < w + 0.1; k++) {
        const own = rolls(place(3, band, k), 8);
        for (const i of [0, 4]) {
          if (own[i] > 0.62) continue;
          const x = (k + own[i + 1]) * 0.1;
          pen.at(x, bend(x) + bottom + 0.01 + own[i + 2] * (aisle - 0.02), 0.0105, (p) => p.blob(i ? near(look, 125, 0.5) : light(look, pick(brights, own[i + 3]), 0.2), [[-1, 0], [0, -0.62], [1, 0], [0, 0.5]], 0.12), own[i + 3] * 9);
        }
      }

      // ── Two rows of buckets, crates and sellers
      interface Place {
        x: number;
        y: number;
        slot: SlotKind;
        half: number;
        n: number;
        own: readonly number[];
      }
      const spots: Place[] = [];
      for (const side of [-1, 1]) {
        const start = rolls(place(4, band, side), 2);
        const from = Math.floor(start[0] * ROW.length);
        const add = (k: number, edge: number, way: 1 | -1) => {
          const [slot, half] = ROW[(((from + k) % ROW.length) + ROW.length) % ROW.length];
          const own = rolls(place(5, band, side, k), 20);
          const x = edge + way * half * r;
          if (Math.abs(x) - half * r < w + 0.1) spots.push({ x, y: bend(x) + middle + side * r * 1.16 + (own[0] - 0.5) * r * 0.12, slot, half, n: k + (side + 1) * 4 + band * 7 + from, own });
          return edge + way * half * r * 2;
        };
        const seam = (start[1] - 0.5) * r * 3;
        for (let k = 0, x = seam; x < w + 0.1; k++) x = add(k, x, 1);
        for (let k = -1, x = seam; x > -w - 0.1; k--) x = add(k, x, -1);
      }
      for (const { x, y, slot, half, n, own } of spots) {
        if (slot !== 'crate') continue;
        const goods = [0, 1].map((i) => {
          const what = kindAt(n + i * 5);
          return { what, bloom: bloomOf(look, what, own[1 + i]) };
        });
        pen.at(x, y, r * 1.02, (p) => crate(p, own[3] < 0.6 ? wood : light(look, pick(brights, own[4]), 0.1), half * 0.95, goods, light(look, pick(brights, own[5]), 0.4), own.slice(6)), lean(x) + (own[16] - 0.5) * 0.08, false, 0.035);
      }
      for (const { x, y, slot, half, n, own } of spots) {
        if (slot !== 'bucket') continue;
        const what = kindAt(n);
        const tin = own[3] < 0.45 ? metal : own[3] < 0.85 ? pick(brights, own[4]) : pale;
        pen.at(x, y, r * (half - 0.17), (p) => bucket(p, tin, what, bloomOf(look, what, own[1]), own.slice(6)), 0, false, 0.028);
      }
      for (const { x, y, slot, half, n, own } of spots) {
        if (slot === 'scales') pen.at(x, y, r, (p) => {
          // Scales with a round dial and a pan of petals
          p.flat(withAlpha(ink, 0.3), -0.7, -0.76, 1.6, 1.8, 0.2);
          const paint = distinct(boards, [pick(brights, own[1]), metal], 80);
          p.box(paint, -0.78, -0.86, 1.56, 1.72, 0.2);
          p.ball(metal, 0, -0.3, 0.68, 0.5);
          p.disc(light(look, metal, 0.5), 0, -0.3, 0.55, 0.38);
          for (let i = 0; i < 9; i++) p.at(...polar(0.3 * Math.sqrt((i + 0.4) / 9), i * 2.4, 0, -0.3), 0.13, (q) => rose(q, bloomOf(look, KINDS[0], own[2]), i), 0, false, 0.08);
          p.ball(pale, 0, 0.5, 0.34, 0.28);
          p.stroke(ink, 0.03, (c) => {
            for (let i = 0; i < 8; i++) {
              c.moveTo(Math.cos(i * 0.785) * 0.28, 0.5 + Math.sin(i * 0.785) * 0.22);
              c.lineTo(Math.cos(i * 0.785) * 0.23, 0.5 + Math.sin(i * 0.785) * 0.18);
            }
          });
          p.line(near(look, 5, 0.5), 0.045, [0, 0.5], polar(0.2, own[5] * TAU, 0, 0.5));
        }, lean(x), false, 0.03);
        else if (slot === 'seller') pen.at(x, y, r, (p) => {
          // A table with paper and ribbon, the seller behind it
          const cloth = light(look, pick(brights, own[1]), 0.35);
          p.flat(withAlpha(ink, 0.3), -half + 0.12, -0.02, half * 2 - 0.1, 1.06, 0.05);
          p.box(cloth, -half + 0.06, -0.12, half * 2 - 0.12, 1.06, 0.05);
          const roll = distinct(cloth, [pick(brights, own[2]), pale], 90);
          p.poly(light(look, roll, 0.35), [[-half + 0.2, 0.1], [-0.2, 0.1], [-0.1, 0.8], [-half + 0.3, 0.8]]);
          p.form(roll, (c) => {
            for (let i = 0; i < 6; i++) for (let j = 0; j < 3; j++) {
              const [px, py] = [-half + 0.4 + i * 0.19, 0.24 + j * 0.2];
              if (px > -0.26) continue;
              c.moveTo(px + 0.045, py);
              c.arc(px, py, 0.045, 0, TAU);
            }
          }, 0);
          p.box(roll, -half + 0.12, 0.0, half * 0.92, 0.18, 0.08);
          for (const [i, [bx, by]] of ([[0.18, 0.68], [0.5, 0.72]] as const).entries()) {
            const color = pick(brights, own[3 + i]);
            p.ball(color, bx, by, 0.15);
            p.disc(deep(look, color, 0.6), bx, by, 0.055);
          }
          const what = kindAt(n + 3);
          p.at(half * 0.62, 0.72, 0.86, (q) => bunch(q, look, what, bloomOf(look, what, own[5]), light(look, pick(brights, own[6]), 0.55), roll), 0.35);
          const wear = wearOf(own.slice(7));
          p.at(-0.1, -0.52, 0.98, (q) => {
            drawWalker(q, wear, HEADS[Math.floor(own[13] * HEADS.length)], own[14], 'none', { bag: wood });
          }, Math.PI + (own[15] - 0.5) * 0.4, false, 0.035);
        }, lean(x) * 0.8, false, 0.03);
      }

      // ── People on the path
      const lane = 0.235;
      for (let k = Math.floor(-w / lane) - 1; k * lane < w + lane; k++) {
        const own = rolls(place(6, band, k), 24);
        if (own[0] > customers * 0.86) continue;
        const way = (k & 1) === 0 ? 1 : -1;
        const x = (k + 0.25 + own[1] * 0.5) * lane;
        const y = bend(x) + bottom + aisle * (0.5 + way * 0.17) + (own[2] - 0.5) * 0.02;
        const turn = way * (Math.PI / 2) + lean(x) + (own[3] - 0.5) * 0.7;
        if (own[4] > 0.93) {
          pen.at(x, y, 0.062, (p) => dog(p, pick([light(look, near(look, 30, 0.6), 0.3), lerpColor(ink, pale, 0.9), near(look, 24, 0.4)], own[5]), pick(brights, own[6])), turn, false, 0.04);
          continue;
        }
        const what = kindAt(Math.floor(own[5] * 40));
        const bloom = bloomOf(look, what, own[6]);
        const wear = wearOf(own.slice(7));
        const child = own[13] < 0.2;
        const carry = own[14] < 0.42 ? 'bunch' : own[14] < 0.68 ? 'both' : own[14] < 0.94 ? 'bag' : 'none';
        pen.at(x, y, child ? 0.088 : 0.12, (p) => drawWalker(p, wear, HEADS[Math.floor(own[15] * HEADS.length)], own[16], carry, {
          bag: own[17] < 0.6 ? near(look, 38, 0.64) : pick(brights, own[18]),
          front: (q) => bunch(q, look, what, bloom, light(look, distinct(wear.top, [pick(brights, own[19]), pale], 60), 0.5), wear.trim),
          full: (q) => {
            for (const [i, [px, py]] of ([[-0.08, -0.14], [0.1, -0.02], [-0.06, 0.12]] as const).entries()) q.at(px, py, 0.13, (f) => kindAt(i + k).head(f, bloomOf(look, kindAt(i + k), own[20]), i), 0, false, 0.08);
          },
        }), turn, false, 0.03);
      }
    }

    // ── Bees that have lost count
    const field = 0.95;
    for (let row = Math.floor(-h / field) - 1; row * field < h + field; row++) for (let k = Math.floor(-w / field) - 1; k * field < w + field; k++) {
      const own = rolls(place(7, row, k), 8);
      const [x, y] = [(k + 0.2 + own[0] * 0.6) * field, (row + 0.2 + own[1] * 0.6) * field];
      const way = own[2] < 0.5 ? 1 : -1;
      const trail: Dot[] = Array.from({ length: 30 }, (_, i): Dot => {
        const t = i / 29;
        return [x - way * (1 - t) * 0.36 + Math.cos(t * 13 + own[3] * 6) * 0.045 - Math.cos(13 + own[3] * 6) * 0.045, y + (1 - t) * (own[4] - 0.5) * 0.3 + Math.sin(t * 13 + own[3] * 6) * 0.05 - Math.sin(13 + own[3] * 6) * 0.05];
      });
      for (const [color, wide] of [[withAlpha(ink, 0.55), 0.0095], [pale, 0.0055]] as const) {
        ctx.setLineDash([0.001, 0.0175]);
        pen.curve(color, wide, trail);
      }
      ctx.setLineDash([]);
      pen.disc(withAlpha(ink, 0.26), x + 0.022, y + 0.03, 0.026, 0.02);
      pen.at(x, y, 0.042, (p) => bumblebee(p), way * (1.2 + own[5] * 0.7), false, 0.06);
    }
    ctx.restore();
  },
};
