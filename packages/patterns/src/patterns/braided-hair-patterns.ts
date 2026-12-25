import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'headSize', label: 'Head Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'braiding', label: 'Braiding', min: 0.3, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'jewellery', label: 'Jewellery', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Motifs shrink more slowly than the control grows, so they stay readable at its
 * far end. The backing scale is folded in here, so the oversample law is `none`.
 */
const zoomOf = (granularity: number, options: PatternOptions) => (granularity > 1 ? granularity ** 0.68 : granularity) * getOversampleScale(options);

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
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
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
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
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
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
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

// ── Braids. Heads are one unit high, the middle of the skull is (0, 0). ─────────

interface Style extends Wearer {
  /** How many braids lie side by side */
  rows: number;
  jewellery: number;
  rand: Rand;
}
interface Wearer {
  skin: string;
  hair: string;
  /** Bead and ribbon colours */
  one: string;
  two: string;
  gold: string;
}

const [RX, RY] = [0.4, 0.47];

/** One braid along a line. `wide` is half the room it has, at the start and at the end; a line of skin stays free on both sides. */
function drawBraid(pen: Pen, hair: string, path: readonly Dot[], wide: number, endWide = wide) {
  const [half, endHalf] = [wide * 0.76, endWide * 0.76];
  const { ctx, look, pixel } = pen;
  const dense = sampleLimb(path, path.map((_, i) => mix(half, endHalf, i / (path.length - 1))), path.length > 14 ? 3 : 8);
  if (half * pixel < 1.9) {
    pen.curve(hair, half * 1.8, path);
    return;
  }
  // Even steps along the line, one crossing of the strands at each
  const spots: { x: number; y: number; w: number; turn: number }[] = [];
  let ahead = 0;
  for (let i = 1; i < dense.length; i++) {
    const [[ax, ay, aw], [bx, by, bw]] = [dense[i - 1], dense[i]];
    const far = Math.hypot(bx - ax, by - ay);
    if (far === 0) continue;
    while (ahead <= far) {
      const t = ahead / far;
      const w = mix(aw, bw, t);
      spots.push({ x: mix(ax, bx, t), y: mix(ay, by, t), w, turn: Math.atan2(by - ay, bx - ax) });
      ahead += w * 1.02;
    }
    ahead -= far;
  }
  const lobes = (more: number, sides: readonly number[]) => {
    ctx.beginPath();
    for (const { x, y, w, turn } of spots) {
      for (const side of sides) {
        const a = turn + side * 0.62;
        const [cx, cy] = [x - Math.sin(turn) * side * w * 0.42, y + Math.cos(turn) * side * w * 0.42];
        ctx.moveTo(cx + Math.cos(a) * (w * 0.92 + more), cy + Math.sin(a) * (w * 0.92 + more));
        ctx.ellipse(cx, cy, w * 0.92 + more, w * 0.56 + more, a, 0, TAU);
      }
    }
    ctx.fill();
  };
  ctx.fillStyle = deep(look, hair, 0.75);
  lobes(Math.max(half * 0.13, 0.5 / pixel), [-1, 1]);
  ctx.fillStyle = hair;
  lobes(0, [-1]);
  ctx.fillStyle = light(look, hair, 0.13);
  lobes(0, [1]);
  const strands = (color: string, width: number, trace: (x: number, y: number, w: number, cos: number, sin: number) => void) =>
    pen.stroke(color, width, () => {
      for (const { x, y, w, turn } of spots) trace(x, y, w, Math.cos(turn), Math.sin(turn));
    });
  strands(deep(look, hair, 0.75), half * 0.17, (x, y, w, cos, sin) => {
    for (const side of [-1, 1]) {
      ctx.moveTo(x + cos * w * 0.62, y + sin * w * 0.62);
      ctx.lineTo(x - cos * w * 0.1 - sin * side * w * 0.98, y - sin * w * 0.1 + cos * side * w * 0.98);
    }
  });
  if (half * pixel > 3.4) {
    strands(light(look, hair, 0.42), half * 0.15, (x, y, w, cos, sin) => {
      const [px, py] = [x + sin * w * 0.5, y - cos * w * 0.5];
      ctx.moveTo(px + cos * w * 0.34, py + sin * w * 0.34);
      ctx.lineTo(px - cos * w * 0.16 + sin * w * 0.24, py - sin * w * 0.16 - cos * w * 0.24);
    });
  }
}

function drawShell(pen: Pen, x: number, y: number, size: number, turn = 0) {
  pen.at(x, y, size, (shell) => {
    shell.ball(shell.look.pale, 0, 0, 0.5, 0.72, 0, 0.12);
    shell.line(deep(shell.look, shell.look.pale, 0.7), 0.13, [0, -0.42], [0, 0.42]);
  }, turn);
}

/** A braid that hangs down, with beads at its end */
function drawHanging(pen: Pen, style: Style, from: Dot, to: Dot, half: number, sway: number) {
  const { hair, one, two, gold, jewellery, rand } = style;
  const [kind, count, there, cuff] = rolls(rand, 4);
  const end: Dot = [to[0] + sway, to[1]];
  drawBraid(pen, hair, [from, [mix(from[0], end[0], 0.45) - sway * 0.4, mix(from[1], end[1], 0.4)], end], half, half * 0.85);
  if (there < jewellery) {
    const beads = 2 + Math.floor(count * 3);
    const turn = Math.atan2(end[1] - from[1], end[0] - from[0]) - Math.PI / 2;
    for (let i = 0; i < beads; i++) {
      const [x, y] = [end[0] - Math.sin(turn) * i * half * 2, end[1] + half + Math.cos(turn) * i * half * 2];
      if (kind < 0.25 && i === beads - 1) drawShell(pen, x, y + half * 0.4, half * 3, turn);
      else pen.ball([one, two, gold][(i + Math.floor(kind * 3)) % 3], x, y, half * 1.25, half * 1.05, turn, 0.011);
    }
  } else pen.limb(hair, [end, [end[0], end[1] + half * 2.4]], [half * 0.7, half * 0.2], 0.011);
  if (cuff < jewellery * 0.6) {
    const t = 0.35 + cuff * 0.4;
    pen.ball(gold, mix(from[0], end[0], t) - sway * 0.3, mix(from[1], end[1], t), half * 1.35, half * 0.6, 0, 0.011);
  }
}

/** A braid wound up into a knot */
function drawCoil(pen: Pen, hair: string, x: number, y: number, r: number, half: number, turn = 0) {
  pen.disc(deep(pen.look, hair, 0.7), x, y, r);
  const turns = Math.max(1.4, (r - half) / (half * 2.05));
  const n = Math.ceil(turns * 9);
  drawBraid(pen, hair, Array.from({ length: n + 1 }, (_, i): Dot => {
    const t = i / n;
    return [x + Math.cos(turn - t * turns * TAU) * mix(r - half * 0.8, half * 0.3, t), y + Math.sin(turn - t * turns * TAU) * mix(r - half * 0.8, half * 0.3, t)];
  }), half * 1.3);
}

function drawRibbon(pen: Pen, color: string, x: number, y: number, size: number, turn = 0) {
  pen.at(x, y, size, (bow) => {
    const dark = deep(bow.look, color, 0.3);
    for (const side of [-1, 1]) {
      bow.form(dark, (c) => {
        c.moveTo(0, 0);
        c.quadraticCurveTo(side * 0.5, 0.5, side * 0.45, 1.1);
        c.lineTo(side * 0.78, 0.92);
        c.quadraticCurveTo(side * 0.8, 0.4, 0, 0);
      });
      bow.form(color, (c) => {
        c.moveTo(0, 0);
        c.bezierCurveTo(side * 0.4, -0.75, side * 1.1, -0.6, side * 0.95, 0);
        c.bezierCurveTo(side * 0.95, 0.45, side * 0.4, 0.4, 0, 0);
      });
      bow.curve(dark, 0.07, [[side * 0.12, -0.02], [side * 0.4, -0.12], [side * 0.62, -0.05]]);
    }
    bow.ball(color, 0, 0, 0.2, 0.24);
  }, turn, false, 0.012 / size);
}

// ── Hair seen from behind. Each parting is a clean line of skin between two braids. ─────────

/** The edge of the skull at `x`, above the middle */
const crownAt = (x: number) => -RY * Math.sqrt(Math.max(0, 1 - (x / RX) ** 2));

type Hair = (pen: Pen, style: Style) => void;

/** Lines from the forehead to the nape; `path` bends them */
const lanes = (n: number, bend: (x: number, t: number, i: number) => number): Dot[][] =>
  Array.from({ length: n }, (_, i) => {
    const u = ((i + 0.5) / n) * 2 - 1;
    const x = u * RX * 0.97;
    const [top, foot] = [crownAt(x) + 0.03, 0.4 - 0.16 * u * u];
    return Array.from({ length: 9 }, (_, k): Dot => {
      const t = k / 8;
      return [bend(x * (1 - 0.2 * t * t), t, i), mix(top, foot, t)];
    });
  });

const BACKS: readonly Hair[] = [
  // Straight rows that fall down the back
  (pen, style) => {
    const paths = lanes(style.rows, (x) => x);
    const half = (RX * 0.9) / style.rows;
    paths.forEach((path, i) => {
      const end = path[8];
      drawHanging(pen, style, [end[0], end[1] - 0.03], [end[0] * 1.35, 0.86 + (i % 2) * 0.07], half * 0.82, (i / (paths.length - 1) - 0.5) * 0.06);
    });
    for (const path of paths) drawBraid(pen, style.hair, path, half);
  },
  // Curves that sweep over to a knot at one side
  (pen, style) => {
    const n = style.rows + 1;
    for (let i = 0; i < n; i++) {
      const a = mix(-2.35, 0.9, i / (n - 1));
      const start: Dot = [Math.cos(a) * RX * 0.94, Math.sin(a) * RY * 0.95];
      const t = i / (n - 1);
      drawBraid(pen, style.hair, [start, [mix(-0.12, 0.12, t), mix(-0.2, 0.34, t)], [-0.24, mix(0.08, 0.3, t)], [-0.34, 0.24]], 0.68 / n, 0.24 / n);
    }
    drawCoil(pen, style.hair, -0.38, 0.27, 0.15, 0.036);
    if (style.jewellery > 0.3) drawRibbon(pen, style.one, -0.3, 0.13, 0.11, -0.5);
  },
  // A star inside a star
  (pen, style) => {
    const rings = Math.max(3, Math.round(style.rows * 0.55));
    pen.clip((c) => c.ellipse(0, 0, RX, RY, 0, 0, TAU), () => {
      const step = 0.62 / rings;
      for (let k = rings; k >= 1; k--) {
        const r = k * step;
        const points = Array.from({ length: 11 }, (_, i): Dot => [Math.sin((i * TAU) / 10) * r * (i % 2 ? 0.62 : 1), -0.03 - Math.cos((i * TAU) / 10) * r * (i % 2 ? 0.62 : 1)]);
        for (let i = 0; i < 10; i++) drawBraid(pen, style.hair, [points[i], points[i + 1]], step * 0.34);
      }
    });
    drawShell(pen, 0, -0.03, 0.1);
    for (const x of [-0.24, -0.12, 0, 0.12, 0.24]) drawHanging(pen, style, [x, 0.38 - Math.abs(x) * 0.3], [x * 1.3, 0.82], 0.034, x * 0.1);
  },
  // One braid that winds around the whole head
  (pen, style) => {
    const half = 0.46 / (style.rows * 0.95 + 2);
    const turns = 0.47 / (half * 2.12);
    const n = Math.ceil(turns * 14);
    pen.clip((c) => c.ellipse(0, 0, RX + 0.02, RY + 0.02, 0, 0, TAU), () => {
      drawBraid(pen, style.hair, Array.from({ length: n + 1 }, (_, i): Dot => {
        const t = i / n;
        const a = 1.9 - t * turns * TAU;
        return [Math.cos(a) * mix(RX * 0.95, 0.02, t), Math.sin(a) * mix(RY * 0.96, 0.02, t)];
      }), half);
    });
    pen.ball(style.gold, 0, 0, half * 0.9, half * 0.9, 0, 0.012);
    drawHanging(pen, style, [-0.12, 0.42], [-0.2, 0.95], half * 0.95, -0.03);
  },
  // A thick braid worn as a crown
  (pen, style) => {
    const paths = lanes(style.rows, (x, t) => x * (1 - 0.25 * (1 - t)));
    for (const path of paths) drawBraid(pen, style.hair, path, (RX * 0.88) / style.rows);
    drawBraid(pen, style.hair, [[-0.44, 0.06], [-0.35, -0.13], [-0.18, -0.24], [0, -0.275], [0.18, -0.24], [0.35, -0.13], [0.44, 0.06]], 0.085);
    if (style.jewellery > 0.25) for (const x of [-0.27, -0.09, 0.09, 0.27]) drawShell(pen, x, -0.27 + Math.abs(x) ** 2 * 1.1, 0.085, x * 1.4);
  },
  // Two knots, one for each side of a middle parting
  (pen, style) => {
    const n = Math.max(3, Math.round(style.rows * 0.62));
    for (const side of [-1, 1]) {
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n;
        const start: Dot = [side * mix(0.02, 0.385, t), mix(0.41, 0.08, t * t)];
        drawBraid(pen, style.hair, [start, [side * mix(0.02, 0.4, t), mix(0.08, -0.08, t)], [side * mix(0.09, 0.34, t), -0.28]], 0.2 / n, 0.15 / n);
      }
      drawCoil(pen, style.hair, side * 0.25, -0.37, 0.19, 0.042, side > 0 ? 0 : Math.PI);
      if (style.jewellery > 0.45) pen.ball(style.gold, side * 0.25, -0.37, 0.035, 0.035, 0, 0.011);
    }
  },
  // Zigzag partings
  (pen, style) => {
    const n = Math.max(4, style.rows - 1);
    const spare = (RX * 0.84) / n;
    const paths = Array.from({ length: n }, (_, i) => {
      const u = ((i + 0.5) / n) * 2 - 1;
      const [top, foot] = [crownAt(u * RX * 0.86) + 0.02, 0.37 - 0.14 * u * u];
      return Array.from({ length: 6 }, (_, k): Dot => [u * RX * (0.88 - 0.1 * (k / 5) ** 2) + (k % 2 ? 0.045 : -0.045), mix(top, foot, k / 5)]);
    });
    paths.forEach((path, i) => {
      const end = path[5];
      drawHanging(pen, style, [end[0], end[1] - 0.02], [end[0] * 1.35, 0.8 + (i % 2) * 0.08], spare * 0.8, 0);
    });
    for (const path of paths) for (let k = 0; k < 5; k++) drawBraid(pen, style.hair, [path[k], path[k + 1]], spare);
    if (style.jewellery > 0.5) for (let i = 1; i < n; i += 2) pen.ball(style.one, ...between(paths[i][2], paths[i - 1][2], 0.5), 0.02, 0.02, 0, 0.01);
  },
  // All rows climb to a fountain of braids on top
  (pen, style) => {
    const n = style.rows + 3;
    for (let i = 0; i < n; i++) {
      const a = mix(-0.35, Math.PI + 0.35, i / (n - 1));
      const start: Dot = [Math.cos(a) * RX * 0.92, Math.sin(a) * RY * 0.86 + 0.02];
      drawBraid(pen, style.hair, [start, [start[0] * 0.72, start[1] * 0.35 - 0.12], [start[0] * 0.2, -0.36]], 0.8 / n, 0.24 / n);
    }
    for (let i = 0; i < 9; i++) {
      const u = i / 4 - 1;
      const reach = [0.62, 0.55, 0.42, 0.24, 0.07][Math.round(Math.abs(u) * 4) === 0 ? 4 : 4 - Math.round(Math.abs(u) * 4)];
      const x = Math.sign(u) * reach;
      drawBraid(pen, style.hair, [[u * 0.05, -0.46], [x * 0.7, -0.68 + Math.abs(u) * 0.06], [x, -0.36], [x * 1.04, 0.1 + (i % 2) * 0.08]], 0.034, 0.026);
      if (style.jewellery > 0.3) pen.ball(i % 2 ? style.one : style.two, x * 1.04, 0.15 + (i % 2) * 0.08, 0.036, 0.034, 0, 0.011);
    }
    drawBraid(pen, style.hair, [[-0.12, -0.44], [0, -0.48], [0.12, -0.44]], 0.05);
    drawRibbon(pen, style.one, 0, -0.4, 0.13);
  },
  // Small knots, each on its own patch
  (pen, style) => {
    const n = Math.max(3, Math.round(style.rows * 0.5));
    const cell = (RX * 2) / n;
    for (let row = 0; row * cell * 0.88 < RY * 2; row++) {
      for (let i = 0; i <= n; i++) {
        const [x, y] = [-RX + (i + (row % 2 ? 0 : 0.5)) * cell, -RY + (row + 0.5) * cell * 0.88];
        if ((x / (RX * 0.96)) ** 2 + (y / (RY * 0.96)) ** 2 > 0.98) continue;
        const patch = Array.from({ length: 6 }, (_, k): Dot => [x + Math.cos((k + 0.5) * 1.0472) * cell * 0.535, y + Math.sin((k + 0.5) * 1.0472) * cell * 0.535]);
        pen.poly(style.hair, patch, 0);
        drawCoil(pen, style.hair, x, y - cell * 0.05, cell * 0.37, cell * 0.095, i + row);
        if (style.jewellery > 0.35 && (i + row * 2) % 3 === 0) pen.ball(style.gold, x, y - cell * 0.05, cell * 0.09, cell * 0.09, 0, 0.01);
      }
    }
  },
  // A feather: ribs on both sides of one middle braid
  (pen, style) => {
    const n = style.rows;
    for (const side of [-1, 1]) {
      for (let i = 0; i < n; i++) {
        const t = i / (n - 1);
        const y = mix(-0.4, 0.3, t);
        const edge: Dot = [side * RX * Math.sqrt(Math.max(0.03, 1 - ((y + 0.17) / RY) ** 2)) * 0.95, y + 0.17];
        drawBraid(pen, style.hair, [[side * 0.03, y - 0.05], [edge[0] * 0.55, y + 0.02], edge], 0.33 / n);
      }
    }
    drawBraid(pen, style.hair, [[0, -0.45], [0, 0], [0, 0.42]], 0.055);
    drawHanging(pen, style, [0, 0.4], [0, 0.98], 0.055, 0.02);
    if (style.jewellery > 0.4) for (const y of [-0.3, -0.1, 0.1, 0.3]) pen.ball(style.gold, 0, y, 0.06, 0.02, 0, 0.011);
  },
];

// ── Hair seen from the side, the face to the right ─────────

/** From the forehead over the crown to the nape, and close above the ear */
const OVER: readonly Dot[] = [[0.3, -0.33], [0.16, -0.43], [-0.03, -0.465], [-0.23, -0.4], [-0.37, -0.23], [-0.41, -0.02], [-0.36, 0.2]];
const UNDER: readonly Dot[] = [[0.17, -0.09], [0.1, -0.11], [0.02, -0.11], [-0.06, -0.09], [-0.12, -0.03], [-0.16, 0.06], [-0.18, 0.24]];
const loft = (t: number): Dot[] => OVER.map((point, i) => between(point, UNDER[i], t));

const SIDES: readonly Hair[] = [
  // Rows that run back over the ear and fall behind the shoulder
  (pen, style) => {
    const n = Math.max(4, style.rows - 1);
    for (let i = 0; i < n; i++) {
      const end = loft((i + 0.4) / n)[6];
      drawHanging(pen, style, [end[0], end[1] - 0.03], [end[0] - 0.09 + i * 0.012, 0.92 - i * 0.025], 0.17 / n + 0.008, -0.03);
    }
    for (let i = 0; i < n; i++) drawBraid(pen, style.hair, loft((i + 0.4) / n), 0.175 / n);
  },
  // Everything goes up into a high knot
  (pen, style) => {
    const n = style.rows + 1;
    const rim: Dot[] = [[0.31, -0.32], [0.24, -0.2], [0.17, -0.1], [0.05, -0.08], [-0.08, -0.03], [-0.16, 0.1], [-0.22, 0.26], [-0.34, 0.2], [-0.41, 0.0], [-0.4, -0.18]];
    for (let i = 0; i < n; i++) {
      const at = (i / (n - 1)) * (rim.length - 1.001);
      const start = between(rim[Math.floor(at)], rim[Math.floor(at) + 1], at % 1);
      drawBraid(pen, style.hair, [start, [mix(start[0], -0.13, 0.45) + 0.02, mix(start[1], -0.42, 0.5) - 0.02], [-0.14, -0.4]], 0.6 / n, 0.18 / n);
    }
    drawCoil(pen, style.hair, -0.17, -0.55, 0.2, 0.046, 1);
    drawBraid(pen, style.hair, [[-0.3, -0.38], [-0.14, -0.4], [0.02, -0.44]], 0.036);
    if (style.jewellery > 0.3) for (const [x, y] of [[-0.26, -0.39], [-0.14, -0.405], [-0.02, -0.43]]) drawShell(pen, x, y, 0.07, 0.1);
  },
  // A raised braid along the middle, side rows that climb to it
  (pen, style) => {
    const n = style.rows + 1;
    for (let i = 0; i < n; i++) {
      const at = (i / (n - 1)) * 5.4 + 0.3;
      const [low, high] = [between(UNDER[Math.floor(at)], UNDER[Math.floor(at) + 1], at % 1), between(OVER[Math.floor(at)], OVER[Math.floor(at) + 1], at % 1)];
      drawBraid(pen, style.hair, [low, [mix(low[0], high[0], 0.5) - 0.05, mix(low[1], high[1], 0.5) + 0.01], [high[0], high[1]]], 0.34 / n, 0.46 / n);
    }
    drawBraid(pen, style.hair, OVER.map(([x, y]): Dot => [x * 1.05, y * 1.07]), 0.082);
    drawHanging(pen, style, [-0.37, 0.18], [-0.5, 0.86], 0.07, -0.04);
  },
  // Rings around the ear
  (pen, style) => {
    const n = Math.max(3, Math.round(style.rows * 0.62));
    const rings = Array.from({ length: n }, (_, i) => mix(0.17, 0.47, (i + 0.5) / n));
    pen.clip((c) => {
      traceSmooth(c, [...OVER.map(([x, y]): Dot => [x * 1.06, y * 1.05]), [-0.22, 0.3], [-0.12, 0.2], [-0.1, 0.02], [0.02, -0.06], [0.17, -0.07], [0.25, -0.2]]);
    }, () => {
      pen.disc(style.hair, -0.1, -0.2, 0.05, 0.02);
      for (const r of rings) {
        drawBraid(pen, style.hair, Array.from({ length: 13 }, (_, i): Dot => {
          const a = 2.4 + (i / 12) * 4.1;
          return [-0.03 + Math.cos(a) * r * 0.98, 0.03 + Math.sin(a) * r * 1.08];
        }), (0.3 / n) * 0.46);
      }
    });
    for (let i = 0; i < 5; i++) drawHanging(pen, style, [-0.36 + i * 0.045, 0.2 + i * 0.02], [-0.44 + i * 0.05, 0.84 + (i % 2) * 0.06], 0.031, -0.03);
  },
];

// ── Faces, necks, shoulders ─────────

function drawProfile(pen: Pen, { skin }: Wearer, mouth: string) {
  const { look } = pen;
  pen.form(skin, (c) => {
    c.moveTo(-0.25, 0.86);
    c.quadraticCurveTo(-0.22, 0.5, -0.28, 0.28);
    c.bezierCurveTo(-0.56, 0.0, -0.44, -0.47, -0.03, -0.465);
    c.bezierCurveTo(0.22, -0.46, 0.35, -0.32, 0.36, -0.13);
    c.quadraticCurveTo(0.345, -0.07, 0.37, -0.02);
    c.quadraticCurveTo(0.41, 0.05, 0.455, 0.1);
    c.quadraticCurveTo(0.465, 0.15, 0.395, 0.155);
    c.quadraticCurveTo(0.45, 0.17, 0.44, 0.205);
    c.quadraticCurveTo(0.425, 0.225, 0.395, 0.226);
    c.quadraticCurveTo(0.44, 0.235, 0.43, 0.27);
    c.quadraticCurveTo(0.41, 0.3, 0.385, 0.305);
    c.quadraticCurveTo(0.42, 0.36, 0.375, 0.405);
    c.quadraticCurveTo(0.31, 0.445, 0.13, 0.41);
    c.quadraticCurveTo(0.09, 0.56, 0.17, 0.86);
    c.closePath();
  });
  pen.form(mouth, (c) => {
    c.moveTo(0.34, 0.225);
    c.quadraticCurveTo(0.39, 0.18, 0.435, 0.2);
    c.quadraticCurveTo(0.425, 0.225, 0.395, 0.226);
    c.quadraticCurveTo(0.435, 0.24, 0.428, 0.268);
    c.quadraticCurveTo(0.385, 0.275, 0.34, 0.225);
  }, 0);
  pen.curve(look.ink, 0.014, [[0.33, 0.224], [0.37, 0.228], [0.41, 0.224]]);
  pen.curve(look.ink, 0.02, [[0.215, -0.005], [0.265, 0.018], [0.325, -0.008]]);
  for (const x of [0.285, 0.31, 0.33]) pen.line(look.ink, 0.011, [x - 0.01, 0.01], [x + 0.022, 0.034]);
  pen.curve(look.ink, 0.02, [[0.2, -0.1], [0.265, -0.135], [0.335, -0.115]]);
  pen.curve(deep(look, skin, 0.4), 0.013, [[0.375, 0.12], [0.385, 0.14], [0.41, 0.135]]);
  pen.disc(withAlpha(mouth, 0.35), 0.2, 0.13, 0.065, 0.045);
}

function drawEar(pen: Pen, skin: string, x: number, y: number, size: number) {
  pen.at(x, y, size, (ear) => {
    ear.form(skin, (c) => {
      c.moveTo(0.06, -0.1);
      c.bezierCurveTo(0.0, -0.2, -0.14, -0.15, -0.12, 0);
      c.bezierCurveTo(-0.11, 0.09, -0.03, 0.16, 0.02, 0.15);
      c.bezierCurveTo(0.07, 0.13, 0.04, 0.05, 0.08, 0.0);
      c.closePath();
    }, 0.014 / size);
    ear.curve(deep(ear.look, skin, 0.4), 0.018, [[0.03, -0.08], [-0.06, -0.08], [-0.05, 0.02], [0.0, 0.06]]);
  });
}

function drawEarring(pen: Pen, { one, two, gold }: Wearer, x: number, y: number, kind: number, size: number) {
  pen.at(x, y, size, (ring) => {
    ring.ball(gold, 0, 0, 0.022, 0.022, 0, 0.009);
    if (kind === 0) {
      ring.arc(ring.look.ink, 0.05, 0, 0.115, 0.1, 0, TAU);
      ring.arc(gold, 0.03, 0, 0.115, 0.1, 0, TAU);
      for (const a of [0.6, 1.2, 1.8, 2.5]) ring.ball(one, Math.cos(a) * 0.1, 0.115 + Math.sin(a) * 0.1, 0.024, 0.024, 0, 0.009);
    } else if (kind === 1) {
      ring.ball(one, 0, 0.12, 0.098, 0.098, 0, 0.014);
      ring.ball(gold, 0, 0.12, 0.062, 0.062, 0, 0.01);
      ring.disc(two, 0, 0.12, 0.03);
    } else if (kind === 2) {
      ring.poly(gold, [[0, 0.02], [-0.095, 0.2], [0.095, 0.2]], 0.014);
      ring.facet(one, [0, 0.075], [-0.052, 0.175], [0.052, 0.175]);
      for (const dx of [-0.07, 0, 0.07]) ring.ball(two, dx, 0.235, 0.024, 0.03, 0, 0.009);
    } else {
      ring.ball(two, 0, 0.055, 0.035, 0.035, 0, 0.01);
      ring.form(one, (c) => {
        c.moveTo(-0.028, 0.085);
        c.lineTo(0.028, 0.085);
        c.lineTo(0.055, 0.27);
        c.lineTo(-0.055, 0.27);
        c.closePath();
      }, 0.012);
      for (const dx of [-0.02, 0, 0.02]) ring.line(ring.look.pale, 0.007, [dx * 0.6, 0.11], [dx * 1.5, 0.26]);
    }
  });
}

/** Printed cloth, filling the box from (-1, 0.5) to (1, 1.7) */
type Cloth = (pen: Pen, a: string, b: string, c: string) => void;
const CLOTHS: readonly Cloth[] = [
  // Ringed discs
  (pen, a, b, c) => {
    for (let j = 0; j < 5; j++) for (let i = -4; i <= 4; i++) {
      const [x, y] = [(i + (j % 2) * 0.5) * 0.27, 0.62 + j * 0.24];
      for (const [r, color] of [[0.115, a], [0.082, b], [0.046, c]] as const) pen.disc(color, x, y, r);
    }
  },
  // Zigzags
  (pen, a, b, c) => {
    for (let j = 0; j < 8; j++) pen.line([a, b, c][j % 3], 0.052, ...Array.from({ length: 21 }, (_, i): Dot => [-1 + i * 0.1, 0.52 + j * 0.15 + (i % 2) * 0.09]));
  },
  // Leaves on a fan
  (pen, a, b, c) => {
    for (let j = 0; j < 4; j++) for (let i = -3; i <= 3; i++) {
      const [x, y] = [(i + (j % 2) * 0.5) * 0.34, 0.76 + j * 0.27];
      for (const turn of [-0.9, -0.45, 0, 0.45, 0.9]) pen.disc(turn ? a : b, x + Math.sin(turn) * 0.11, y - Math.cos(turn) * 0.11, 0.034, 0.075, turn);
      pen.disc(c, x, y, 0.036);
    }
  },
  // Diamonds in a lattice
  (pen, a, b, c) => {
    for (let j = 0; j < 7; j++) for (let i = -5; i <= 5; i++) {
      const [x, y] = [(i + (j % 2) * 0.5) * 0.22, 0.56 + j * 0.17];
      pen.facet((i + j) % 2 ? a : b, [x - 0.09, y], [x, y - 0.13], [x + 0.09, y], [x, y + 0.13]);
      pen.disc(c, x, y, 0.028);
    }
  },
  // Stripes with dots
  (pen, a, b, c) => {
    for (let i = -6; i <= 6; i++) {
      pen.line(i % 2 ? a : b, i % 2 ? 0.085 : 0.04, [i * 0.15, 0.4], [i * 0.19, 1.8]);
      if (i % 2) for (let j = 0; j < 9; j++) pen.disc(c, i * mix(0.15, 0.19, j / 9), 0.52 + j * 0.14, 0.02);
    }
  },
];

function drawShoulders(pen: Pen, cloth: string, prints: readonly string[], print: number, trim: string, side: boolean) {
  const shape = (c: Ctx) => {
    c.moveTo(-0.98, 1.8);
    c.bezierCurveTo(-1.0, 0.95, -0.78, 0.84, -0.34, 0.7);
    if (side) c.quadraticCurveTo(-0.05, 0.86, 0.26, 0.76);
    else c.quadraticCurveTo(0, 0.8, 0.34, 0.7);
    c.bezierCurveTo(0.78, 0.84, 1.0, 0.95, 0.98, 1.8);
    c.closePath();
  };
  pen.form(cloth, shape, 0.022);
  pen.clip(shape, () => {
    CLOTHS[print](pen, prints[0], prints[1], prints[2]);
    pen.curve(trim, 0.06, side ? [[-0.5, 0.7], [-0.34, 0.7], [-0.04, 0.81], [0.26, 0.76], [0.5, 0.78]] : [[-0.5, 0.7], [-0.34, 0.7], [0, 0.755], [0.34, 0.7], [0.5, 0.7]]);
  });
}

// scheme-mode: background tints the wall, discs, cloth and beads take turns through the palette, hair stays near its darkest colour
export const braidedHairPatterns: PatternGenerator = {
  name: 'braided-hair-patterns',
  displayName: 'Braided Hair Patterns',
  description:
    'African braided hairstyles from behind and in profile: cornrows in straight, curved, zigzag, spiral and star partings, braided crowns, knots and ribbons with beads, cowrie shells and gold cuffs, worn with printed cloth and big earrings.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const headSize = getParam(options, paramDefs, 'headSize');
    const braiding = getParam(options, paramDefs, 'braiding');
    const jewellery = getParam(options, paramDefs, 'jewellery');

    const look = lookOf(bg, fgColors);
    const warm = hasWarmth(fgColors) && !look.single;
    const tone = (by: number) => lerpColor(look.ink, look.pale, by);
    const skins = warm ? ['#8a573a', '#6d4430', '#a9704a', '#7b4a32', '#c08a60', '#5b3826'] : look.single ? [tone(0.56), tone(0.7)] : [tone(0.42), tone(0.55), tone(0.34)];
    const hairs = warm ? ['#33292a', '#432e24', '#2c2935'] : [tone(0.07), tone(0.13)];
    const gold = near(look, 45, 0.76);

    const plan = forkRand(rand);
    const headAt = forkPlaces(rand);
    const [backShift, sideShift, colorShift] = rolls(plan, 3);
    const unit = Math.min(width, height) / granularity;
    const inPicture = pictureTest(options, { unit });
    const [across, down, head] = [0.435 * headSize, 0.5 * headSize, 0.28 * headSize];
    const cols = Math.ceil(width / unit / 2 / across) + 2;
    const rows = Math.ceil(height / unit / 2 / down) + 2;
    const mod = (value: number, by: number) => ((value % by) + by) % by;

    ctx.fillStyle = look.night ? lerpColor(bg, look.pale, 0.06) : lerpColor(bg, look.ink, look.single ? 0.72 : 0.05);
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.015);

    for (let row = -rows; row <= rows; row++) {
      const places = Array.from({ length: cols * 2 + 1 }, (_, i) => i - cols).map((col) => {
        const own = headAt(row, col);
        const [dx, dy] = rolls(own, 2);
        return { col, own, x: (col + (mod(row, 2) ? 0.5 : 0) + (dx - 0.5) * 0.1) * across, y: (row + (dy - 0.5) * 0.06 - 0.52) * down };
      }).filter(({ x, y }) => inPicture(x, y + head * 0.4, head * 1.4));
      const colorOf = (col: number) => look.brights[mod(col + row * 2 + Math.floor(colorShift * 7), look.brights.length)];
      for (const { col, x, y } of places) {
        // A disc behind every head keeps dark hair clear of a dark wall.
        const disc = look.single ? tone(mod(col + row, 2) ? 0.98 : 0.8) : toned(look, colorOf(col), look.night ? 0.62 : 0.74);
        pen.at(x, y, head, (body) => {
          body.disc(disc, 0, 0.02, 0.82);
          const rays = lerpColor(disc, look.pale, 0.3);
          for (let i = 0; i < 28; i++) body.line(rays, 0.018, [Math.cos((i * TAU) / 28) * 0.62, 0.02 + Math.sin((i * TAU) / 28) * 0.62], [Math.cos((i * TAU) / 28) * 0.74, 0.02 + Math.sin((i * TAU) / 28) * 0.74]);
        });
      }
      for (const { col, own, x, y } of places) {
        const [skinRoll, hairRoll, one, two, three, printRoll, earRoll, flip, neckRoll] = rolls(own, 9);
        const styleRand = forkRand(own);
        const others = withoutColor(look.brights, colorOf(col));
        const cloth = look.single ? tone(mod(col, 2) ? 0.2 : 0.42) : pick(others, one);
        const first = contrastingColor(cloth, [pick(withoutColor(others, cloth), two), look.pale, look.ink], 1.6);
        const second = contrastingColor(cloth, [look.pale, pick(others, three), look.ink], 1.6);
        const skin = pick(skins, skinRoll);
        // A few wear coloured yarn in their braids.
        const hair = hairRoll > 0.84 && !look.single ? lerpColor(hairs[0], pick(others, three), 0.42) : pick(hairs, hairRoll / 0.84);
        const wearer: Wearer = {
          skin,
          hair,
          one: contrastingColor(hair, [pick(others, two), ...others, look.pale], 2.2),
          two: contrastingColor(hair, [look.pale, gold], 2.2),
          gold: contrastingColor(hair, [gold, look.pale], 2.2),
        };
        const style: Style = { ...wearer, rows: Math.round(4.5 + braiding * 6), jewellery, rand: styleRand };
        // Every third head turns to the side, and styles follow each other so that neighbours differ.
        const turned = mod(col * 2 + row * 3 + Math.floor(sideShift * 5), 5) < 2;
        const order = mod(col * 3 + row * 7 + Math.floor(backShift * 10), BACKS.length);
        const loud = 0.75 + jewellery * 0.45;
        pen.at(x, y, head, (body) => {
          const beads = (cy: number, wide: number, lift: number) => {
            const n = 11;
            for (let i = 0; i < n; i++) {
              const t = (i / (n - 1)) * 2 - 1;
              body.ball(i % 3 === 1 ? wearer.two : i % 3 === 2 ? wearer.gold : wearer.one, t * wide, cy - lift * t * t, 0.028, 0.028, 0, 0.01);
            }
          };
          if (turned) {
            drawProfile(body, wearer, warm ? '#a8483f' : deep(look, skin, 0.35));
            for (let k = 0; k < 1 + Math.round(jewellery * neckRoll * 3); k++) beads(0.6 + k * 0.062, 0.2 + k * 0.01, -0.03);
            drawShoulders(body, cloth, [first, second, look.single ? tone(0.6) : wearer.gold], Math.floor(printRoll * CLOTHS.length), second, true);
            pen.ctx.save();
            SIDES[mod(order + row, SIDES.length)](body, style);
            pen.ctx.restore();
            drawEar(body, skin, -0.01, 0.06, 0.82);
            if (earRoll < 0.35 + jewellery) drawEarring(body, wearer, -0.0, 0.18, Math.floor(earRoll * 23) % 4, 1.25 * loud);
            return;
          }
          body.form(skin, (c) => {
            c.moveTo(-0.17, 0.3);
            c.quadraticCurveTo(-0.16, 0.6, -0.4, 0.76);
            c.lineTo(0.4, 0.76);
            c.quadraticCurveTo(0.16, 0.6, 0.17, 0.3);
            c.closePath();
          });
          for (let k = 0; k < 1 + Math.round(jewellery * neckRoll * 3); k++) beads(0.55 + k * 0.062, 0.165 + k * 0.03, 0.03);
          drawShoulders(body, cloth, [first, second, look.single ? tone(0.6) : wearer.gold], Math.floor(printRoll * CLOTHS.length), second, false);
          for (const side of [-1, 1]) {
            body.at(side * 0.4, 0.08, 1, (ear) => drawEar(ear, skin, 0, 0, 0.62), 0, side > 0);
            if (earRoll < 0.35 + jewellery) drawEarring(body, wearer, side * 0.43, 0.17, Math.floor(earRoll * 23) % 4, 1.15 * loud);
          }
          body.ball(skin, 0, 0, RX, RY, 0, 0.02);
          BACKS[order](body, style);
        }, 0, turned && flip < 0.5);
      }
    }
    ctx.restore();
  },
};
