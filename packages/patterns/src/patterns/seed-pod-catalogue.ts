import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'podSize', label: 'Pod Size', min: 0.8, max: 1.14, step: 0.02, defaultValue: 1 },
  { type: 'slider', key: 'variety', label: 'Kinds of Pods', min: 6, max: 24, step: 1, defaultValue: 24 },
  { type: 'slider', key: 'opened', label: 'Opened', min: 0.1, max: 0.9, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const mod = (value: number, by: number) => ((value % by) + by) % by;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * The palette colour nearest to a hue. A palette of greys has no hues, so it gives tones instead:
 * rank 0 stands out most from the ground, rank 1 least.
 */
function paintBox(brights: readonly string[], ground: string) {
  const grey = brights.length > 1 && brights.every((color) => rgbToHsl(...hexToRgb(color)).s < 12);
  const ranked = [...brights].sort((a, b) => contrastRatio(b, ground) - contrastRatio(a, ground));
  return (hue: number, rank: number) => (grey ? ranked[Math.round(rank * (ranked.length - 1))] : nearestHue(brights, hue));
}

/** Add a smooth line through the points to the current path. */
function through(ctx: Ctx, points: readonly Dot[], closed = false) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[clamp(i, 0, n - 1)]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly ink: string,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.012,
    /** Draws the whole thing as one shadow in this colour */
    readonly flat?: string,
  ) {}
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, this.ink, this.pixel * size, rim, this.flat));
    ctx.restore();
  }
  form(color: string, trace: (ctx: Ctx) => void, rim = this.rim) {
    const { ctx } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !this.flat) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = 2 * Math.max(rim, 0.6 / this.pixel);
      ctx.strokeStyle = lerpColor(color, this.ink, 0.76);
      ctx.stroke();
    }
    ctx.fillStyle = this.flat ?? color;
    ctx.fill();
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => through(ctx, points, true), rim);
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
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    const { ctx } = this;
    ctx.strokeStyle = this.flat ?? color;
    ctx.lineWidth = Math.max(width, 0.8 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    through(ctx, points);
    ctx.stroke();
  }
  /** A round line with a dark rim */
  limb(color: string, width: number, ...points: Dot[]) {
    this.line(lerpColor(color, this.ink, 0.76), width + 2 * Math.max(this.rim, 0.6 / this.pixel), ...points);
    this.line(color, width, ...points);
  }
  clip(trace: (ctx: Ctx) => void, draw: () => void) {
    const { ctx } = this;
    if (this.flat) return;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

const CELL = 0.185;
const BLOCK = CELL * 4;

/** Four by four cells filled without a gap: x, y, width and height of each place */
const TRAYS: readonly (readonly (readonly [number, number, number, number])[])[] = [
  [[0, 0, 2, 2], [2, 0, 2, 1], [2, 1, 1, 1], [3, 1, 1, 2], [0, 2, 1, 2], [1, 2, 2, 1], [1, 3, 1, 1], [2, 3, 2, 1]],
  [[0, 0, 1, 2], [1, 0, 2, 1], [3, 0, 1, 2], [1, 1, 2, 2], [0, 2, 1, 1], [3, 2, 1, 2], [0, 3, 2, 1], [2, 3, 1, 1]],
  [[0, 0, 1, 1], [1, 0, 2, 2], [3, 0, 1, 1], [0, 1, 1, 2], [3, 1, 1, 2], [1, 2, 2, 2], [0, 3, 1, 1], [3, 3, 1, 1]],
  [[0, 0, 2, 2], [2, 0, 1, 1], [3, 0, 1, 2], [2, 1, 1, 1], [0, 2, 1, 1], [1, 2, 1, 2], [2, 2, 2, 2], [0, 3, 1, 1]],
];

interface Look {
  ink: string;
  pale: string;
  paper: string;
  /** Skins: ripe nut, dry straw, fresh green, dark wood */
  nut: string;
  straw: string;
  green: string;
  wood: string;
  red: string;
  gold: string;
  violet: string;
  /** Light flesh inside */
  flesh: string;
  seed: string;
}

type Trace = (ctx: Ctx) => void;
type Draw = (pen: Pen, look: Look, open: boolean, rand: Rand) => void;

const smooth = (points: readonly Dot[]): Trace => (ctx) => through(ctx, points, true);
const round = (x: number, y: number, rx: number, ry = rx, turn = 0): Trace => (ctx) => {
  ctx.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
};
/** Point `i` of `n` in a ball of evenly spread points, from the middle outwards */
const spread = (i: number, n: number, turn = 0): Dot => {
  const far = Math.sqrt((i + 0.5) / n);
  return [Math.cos(i * 2.39996 + turn) * far, Math.sin(i * 2.39996 + turn) * far];
};
const ring = (n: number, draw: (angle: number, i: number) => void) => {
  for (let i = 0; i < n; i++) draw((i / n) * TAU - Math.PI / 2, i);
};

/** A rounded thing: light from the upper left, a shadow side with fine dots like an engraving */
function solid(pen: Pen, look: Look, color: string, trace: Trace, depth = 0.07, rim?: number) {
  const { ctx } = pen;
  pen.form(color, trace, rim);
  pen.clip(trace, () => {
    for (const [shift, tone] of [[-depth, withAlpha(look.ink, 0.17)], [-depth * 0.45, withAlpha(look.ink, 0.16)], [depth * 0.5, withAlpha(look.pale, 0.42)]] as const) {
      ctx.beginPath();
      ctx.rect(-1.5, -1.5, 3, 3);
      ctx.save();
      ctx.translate(shift, shift);
      trace(ctx);
      ctx.restore();
      ctx.fillStyle = tone;
      ctx.fill('evenodd');
    }
    if (pen.pixel < 70) return;
    ctx.beginPath();
    for (let i = 0; i < 90; i++) {
      const [x, y] = spread(i, 90);
      if (x + y < 0.1) continue;
      const r = 0.0035 + 0.0035 * clamp(x + y - 0.1);
      ctx.moveTo(x * 0.5 + r, y * 0.5);
      ctx.arc(x * 0.5, y * 0.5, r, 0, TAU);
    }
    ctx.fillStyle = withAlpha(look.ink, 0.34);
    ctx.fill();
  });
}

const gloss = (pen: Pen, look: Look, x: number, y: number, long: number, turn: number) => pen.disc(withAlpha(look.pale, 0.72), x, y, long, long * 0.34, turn);
const deep = (look: Look, color: string, by = 0.42) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.4) => lerpColor(color, look.pale, by);

// ── Round pods: inside a circle of radius 0.5 ───────────────────────────────

const poppy: Draw = (pen, look, open) => {
  const skin = lerpColor(look.green, look.straw, 0.52);
  if (open) {
    // Cut across: walls reach in from the skin and carry the seeds
    solid(pen, look, skin, round(0, 0, 0.45), 0.05);
    pen.disc(look.flesh, 0, 0, 0.38);
    ring(11, (a) => {
      const [c, s] = [Math.cos(a), Math.sin(a)];
      pen.line(deep(look, skin, 0.2), 0.03, [c * 0.39, s * 0.39], [c * 0.17, s * 0.17]);
      for (let k = 0; k < 7; k++) for (const side of [-1, 1]) {
        const far = 0.18 + k * 0.028;
        pen.disc(look.seed, c * far - s * side * 0.031, s * far + c * side * 0.031, 0.0125);
      }
    });
    return;
  }
  pen.limb(skin, 0.05, [0, 0.24], [0.02, 0.38], [-0.02, 0.5]);
  pen.ball(skin, 0, 0.27, 0.07, 0.03);
  solid(pen, look, skin, smooth([[0, -0.2], [0.2, -0.15], [0.27, 0.02], [0.17, 0.2], [0.05, 0.27], [-0.05, 0.27], [-0.17, 0.2], [-0.27, 0.02], [-0.2, -0.15]]));
  for (const k of [-0.62, -0.22, 0.22, 0.62]) pen.line(deep(look, skin, 0.3), 0.009, [k * 0.28, -0.16], [k * 0.4, 0.02], [k * 0.16, 0.24]);
  pen.form(light(look, look.straw, 0.2), (c) => {
    for (let i = 0; i <= 26; i++) {
      const a = (i / 26) * TAU;
      const r = i % 2 ? 0.25 : 0.31;
      c.lineTo(Math.cos(a) * r, -0.25 + Math.sin(a) * r * 0.34);
    }
  });
  ring(13, (a) => pen.line(deep(look, look.straw, 0.5), 0.014, [Math.cos(a) * 0.04, -0.25 + Math.sin(a) * 0.014], [Math.cos(a) * 0.25, -0.25 + Math.sin(a) * 0.082]));
};

const chestnut: Draw = (pen, look, open) => {
  const burr = lerpColor(look.green, look.gold, 0.34);
  const spikes = (r: number, long: number, n: number) => ring(n, (a, i) => {
    const far = r + long * (0.72 + 0.28 * Math.sin(i * 2.7));
    const turn = a + 0.22 * Math.sin(i * 1.9);
    pen.line(i % 2 ? deep(look, burr, 0.5) : burr, 0.014, [Math.cos(a) * r * 0.9, Math.sin(a) * r * 0.9], [Math.cos(turn) * far, Math.sin(turn) * far]);
  });
  spikes(0.36, 0.14, 74);
  if (!open) {
    solid(pen, look, burr, round(0, 0, 0.37));
    for (let i = 0; i < 54; i++) {
      const [x, y] = spread(i, 54);
      const [px, py] = [x * 0.34, y * 0.34];
      for (const turn of [-0.5, 0.4]) pen.line(i % 3 ? deep(look, burr, 0.45) : light(look, burr), 0.011, [px, py], [px + Math.cos(Math.atan2(y, x) + turn) * 0.075, py + Math.sin(Math.atan2(y, x) + turn) * 0.075]);
    }
    return;
  }
  solid(pen, look, burr, round(0, 0, 0.38), 0.04);
  pen.blob(look.flesh, [[-0.3, -0.04], [-0.14, -0.27], [0.12, -0.28], [0.31, -0.06], [0.25, 0.2], [0, 0.31], [-0.25, 0.2]]);
  for (const side of [-1, 1]) {
    solid(pen, look, look.nut, smooth([[side * 0.02, -0.2], [side * 0.16, -0.15], [side * 0.255, 0.03], [side * 0.19, 0.19], [side * 0.03, 0.21]]), 0.045);
    pen.blob(light(look, look.straw), [[side * 0.03, 0.14], [side * 0.13, 0.12], [side * 0.18, 0.17], [side * 0.1, 0.205], [side * 0.035, 0.205]], 0.008);
    gloss(pen, look, side * 0.13, -0.06, 0.05, side > 0 ? 0.9 : 2.2);
  }
};

const lotus: Draw = (pen, look, open) => {
  const skin = lerpColor(look.green, look.nut, 0.45);
  const bed = light(look, skin, 0.36);
  if (!open) {
    solid(pen, look, skin, (c) => {
      for (let i = 0; i <= 80; i++) c.lineTo(Math.cos((i / 80) * TAU) * (0.455 + 0.02 * Math.cos((i / 80) * TAU * 13)), Math.sin((i / 80) * TAU) * (0.455 + 0.02 * Math.cos((i / 80) * TAU * 13)));
    }, 0.05);
    pen.ball(bed, 0, 0, 0.4, 0.4, 0, 0.008);
    for (let i = 0; i < 15; i++) {
      const [x, y] = spread(i, 15, 0.6);
      pen.ball(deep(look, skin, 0.62), x * 0.34, y * 0.34, 0.058);
      pen.ball(look.nut, x * 0.34 + 0.006, y * 0.34 + 0.008, 0.04, 0.043, 0, 0.007);
      gloss(pen, look, x * 0.34 - 0.007, y * 0.34 - 0.008, 0.014, -0.7);
    }
    return;
  }
  // The funnel cut lengthwise, with a seed asleep in every shaft
  pen.limb(skin, 0.07, [0, 0.24], [0.03, 0.4], [-0.01, 0.5]);
  solid(pen, look, skin, smooth([[-0.44, -0.22], [-0.3, -0.31], [0, -0.34], [0.3, -0.31], [0.44, -0.22], [0.34, 0.04], [0.12, 0.27], [-0.12, 0.27], [-0.34, 0.04]]), 0.05);
  pen.blob(look.flesh, [[-0.37, -0.17], [0, -0.21], [0.37, -0.17], [0.28, 0.04], [0.09, 0.22], [-0.09, 0.22], [-0.28, 0.04]], 0.01);
  for (const k of [-2, -1, 0, 1, 2]) {
    const [x, top] = [k * 0.135, -0.2 + Math.abs(k) * 0.008];
    pen.poly(deep(look, skin, 0.55), [[x - 0.045, top], [x + 0.045, top], [x * 0.9 + 0.032, top + 0.2 - Math.abs(k) * 0.03], [x * 0.9 - 0.032, top + 0.2 - Math.abs(k) * 0.03]], 0.008);
    pen.ball(look.nut, x * 0.95, top + 0.08, 0.036, 0.052, 0, 0.007);
    pen.line(light(look, skin, 0.1), 0.011, [x * 0.9, top + 0.21 - Math.abs(k) * 0.03], [x * 0.5, 0.1], [0, 0.23]);
  }
  for (let i = -4; i <= 4; i++) pen.ball(look.nut, i * 0.088, -0.27 - 0.02 * Math.cos(i * 0.4), 0.022, 0.012, 0, 0.007);
};

const anise: Draw = (pen, look, open, rand) => {
  const lengths = rolls(rand, 8);
  ring(8, (a, i) => {
    pen.at(0, 0, 1, (p) => {
      const long = 0.4 + lengths[i] * 0.08;
      solid(p, look, i % 2 ? look.nut : lerpColor(look.nut, look.red, 0.2), smooth([[0.03, 0], [0.13, -0.07], [long * 0.72, -0.082], [long + 0.02, -0.014], [long * 0.72, 0.075], [0.13, 0.06]]), 0.03);
      if (open) {
        p.blob(look.flesh, [[0.09, 0], [0.2, -0.05], [long * 0.8, -0.046], [long * 0.95, 0], [long * 0.8, 0.042], [0.2, 0.046]], 0.008);
        p.ball(lerpColor(look.nut, look.ink, 0.35), 0.245, 0, 0.07, 0.036, 0, 0.007);
        gloss(p, look, 0.225, -0.012, 0.024, 0);
      } else {
        p.line(deep(look, look.nut, 0.6), 0.014, [0.08, 0], [long * 0.6, -0.008], [long * 0.95, 0]);
        for (const t of [0.4, 0.6]) p.line(deep(look, look.nut, 0.35), 0.008, [long * t, -0.02], [long * (t + 0.08), -0.055]);
      }
    }, a);
  });
  pen.ball(deep(look, look.nut, 0.3), 0, 0, 0.045);
};

const pomegranate: Draw = (pen, look, open) => {
  pen.poly(lerpColor(look.red, look.gold, 0.3), [[-0.1, -0.32], [-0.13, -0.48], [-0.055, -0.41], [0, -0.5], [0.055, -0.41], [0.13, -0.48], [0.1, -0.32]]);
  solid(pen, look, look.red, smooth([[0, -0.36], [0.24, -0.31], [0.4, -0.06], [0.33, 0.25], [0, 0.41], [-0.33, 0.25], [-0.4, -0.06], [-0.24, -0.31]]));
  if (!open) {
    for (const k of [-0.5, 0.1, 0.66]) pen.line(deep(look, look.red, 0.25), 0.01, [k * 0.2, -0.33], [k * 0.56, 0], [k * 0.3, 0.36]);
    gloss(pen, look, -0.2, -0.13, 0.07, -0.9);
    return;
  }
  pen.ball(look.flesh, 0, 0.03, 0.335, 0.32, 0, 0.009);
  ring(6, (a) => {
    pen.at(0, 0.03, 1, (p) => {
      p.blob(lerpColor(look.flesh, look.gold, 0.35), [[0.05, 0], [0.17, -0.1], [0.29, -0.085], [0.3, 0.085], [0.17, 0.1]], 0.007);
      for (const [x, y] of [[0.085, 0], [0.135, -0.036], [0.14, 0.034], [0.19, 0], [0.2, -0.063], [0.2, 0.062], [0.25, -0.03], [0.25, 0.034], [0.265, -0.078], [0.265, 0.08]]) {
        p.ball(look.red, x, y, 0.027, 0.023, 0, 0.007);
        p.disc(light(look, look.red, 0.6), x - 0.007, y - 0.007, 0.008);
      }
    }, a + 0.3);
  });
};

const walnut: Draw = (pen, look, open) => {
  const shell = lerpColor(look.straw, look.nut, 0.34);
  const wrinkle = deep(look, shell, 0.4);
  solid(pen, look, shell, smooth([[0, -0.46], [0.27, -0.34], [0.39, 0], [0.27, 0.33], [0, 0.44], [-0.27, 0.33], [-0.39, 0], [-0.27, -0.34]]), open ? 0.04 : 0.07);
  if (!open) {
    pen.line(wrinkle, 0.022, [0, -0.45], [0.05, -0.2], [0.03, 0.14], [0, 0.43]);
    for (const side of [-1, 1]) for (const [x, y, l] of [[0.1, -0.3, 0.11], [0.13, -0.12, 0.17], [0.11, 0.04, 0.12], [0.12, 0.2, 0.14], [0.26, -0.02, 0.09], [0.25, 0.14, 0.07]]) pen.line(wrinkle, 0.013, [side * x, y], [side * (x + l * 0.4), y - 0.035], [side * (x + l * 0.7), y + 0.03], [side * (x + l), y]);
    return;
  }
  pen.ball(deep(look, shell, 0.55), 0, 0, 0.32, 0.385, 0, 0.008);
  const kernel = lerpColor(look.flesh, look.straw, 0.55);
  for (const side of [-1, 1]) {
    solid(pen, look, kernel, smooth([[side * 0.035, -0.3], [side * 0.17, -0.32], [side * 0.27, -0.16], [side * 0.22, -0.02], [side * 0.28, 0.13], [side * 0.19, 0.3], [side * 0.04, 0.32], [side * 0.06, 0]]), 0.03);
    for (const [x, y] of [[0.1, -0.24], [0.12, -0.1], [0.1, 0.06], [0.11, 0.22]]) pen.line(deep(look, kernel, 0.45), 0.016, [side * x, y], [side * (x + 0.05), y - 0.05], [side * (x + 0.07), y + 0.02], [side * (x + 0.13), y - 0.02]);
  }
  pen.line(look.nut, 0.02, [0, -0.36], [0.012, 0], [0, 0.37]);
};

const cone: Draw = (pen, look, open) => {
  const scale = lerpColor(look.nut, look.straw, 0.3);
  if (open) {
    solid(pen, look, deep(look, scale, 0.25), smooth([[0, -0.49], [0.18, -0.3], [0.31, 0.05], [0.26, 0.34], [0, 0.45], [-0.26, 0.34], [-0.31, 0.05], [-0.18, -0.3]]), 0.04);
    for (let k = 0; k < 9; k++) {
      const y = -0.36 + k * 0.09;
      const w = 0.33 * Math.sin(Math.PI * mix(0.2, 0.82, k / 8));
      for (const side of [-1, 1]) {
        pen.blob(scale, [[side * 0.03, y + 0.05], [side * w * 0.6, y - 0.012], [side * (w + 0.05), y - 0.055], [side * (w + 0.03), y + 0.012], [side * w * 0.6, y + 0.04]], 0.008);
        pen.ball(look.flesh, side * w * 0.42, y - 0.004, 0.032, 0.016, side * -0.35, 0.007);
      }
    }
    pen.blob(light(look, look.straw), [[0, -0.42], [0.035, 0], [0.03, 0.4], [-0.03, 0.4], [-0.035, 0]], 0.008);
    return;
  }
  pen.limb(look.wood, 0.05, [0, 0.4], [0.02, 0.5]);
  const rows = 9;
  for (let k = 0; k < rows; k++) {
    const t = k / (rows - 1);
    const y = 0.36 - t * 0.74;
    const w = 0.34 * Math.sin(Math.PI * mix(0.24, 0.93, t)) ** 0.8;
    const n = Math.max(2, Math.round(w / 0.066));
    for (let i = 0; i < n; i++) {
      const u = n === 1 ? 0 : (i / (n - 1)) * 2 - 1;
      const x = u * w * 0.88 + (k % 2 ? 0.016 : -0.016);
      const s = 0.082 * mix(1, 0.62, t);
      const top = y - Math.sqrt(1 - u * u * 0.8) * 0.02;
      pen.blob(lerpColor(scale, look.ink, 0.12 + 0.16 * clamp(u * 0.7 + 0.2)), [[x - s, top + 0.005], [x - s * 0.5, top - s * 0.85], [x + s * 0.5, top - s * 0.85], [x + s, top + 0.005], [x, top + s * 0.75]]);
      pen.blob(light(look, scale, 0.36), [[x - s * 0.34, top + s * 0.08], [x, top - s * 0.2], [x + s * 0.34, top + s * 0.08], [x, top + s * 0.38]], 0.006);
    }
  }
  pen.ball(scale, 0, -0.41, 0.045, 0.05);
};

const lantern: Draw = (pen, look, open) => {
  const paperSkin = lerpColor(look.red, look.gold, 0.42);
  pen.limb(look.green, 0.03, [0.01, -0.34], [0.04, -0.44], [-0.05, -0.49]);
  const shape = smooth([[0, -0.36], [0.24, -0.3], [0.37, -0.04], [0.23, 0.24], [0, 0.48], [-0.23, 0.24], [-0.37, -0.04], [-0.24, -0.3]]);
  solid(pen, look, paperSkin, shape);
  const vein = deep(look, paperSkin, 0.32);
  const ribAt = (k: number, t: number): Dot => [k * 0.37 * Math.sin(Math.PI * mix(0.1, 0.98, t) ** 0.86), -0.35 + t * 0.81];
  pen.clip(shape, () => {
    for (const k of [-0.75, -0.32, 0.12, 0.58]) {
      pen.line(vein, 0.016, ribAt(k, 0), ribAt(k, 0.3), ribAt(k, 0.65), ribAt(k, 1));
      for (let i = 1; i < 7; i++) pen.line(vein, 0.007, ribAt(k, i / 8), ribAt(k + 0.2, i / 8 + 0.05), ribAt(k + 0.43, i / 8 - 0.02));
    }
  });
  if (!open) return;
  // Half of the paper torn away; the fruit sits inside
  pen.blob(light(look, paperSkin, 0.62), [[0.06, -0.24], [0.21, -0.14], [0.25, 0.05], [0.1, 0.25], [-0.05, 0.32], [-0.2, 0.14], [-0.23, -0.04], [-0.12, -0.2]], 0.011);
  solid(pen, look, lerpColor(look.red, look.gold, 0.22), round(0.01, 0.04, 0.165), 0.045);
  gloss(pen, look, -0.05, -0.02, 0.045, -0.8);
  pen.line(look.green, 0.018, [0.01, -0.12], [0.01, -0.24]);
};

const cotton: Draw = (pen, look, open) => {
  if (!open) {
    const skin = look.green;
    pen.limb(skin, 0.045, [0, 0.3], [0.03, 0.42], [0, 0.5]);
    solid(pen, look, skin, smooth([[0, -0.46], [0.09, -0.32], [0.26, -0.08], [0.24, 0.18], [0, 0.32], [-0.24, 0.18], [-0.26, -0.08], [-0.09, -0.32]]));
    pen.line(deep(look, skin, 0.4), 0.014, [0, -0.44], [0.05, -0.1], [0.02, 0.2]);
    for (const [side, turn] of [[-1, 0], [1, 0], [0.12, 1]]) pen.poly(lerpColor(skin, look.gold, 0.24), turn ? [[-0.12, 0.33], [-0.1, 0.12], [-0.04, 0.18], [0.02, 0.02], [0.07, 0.17], [0.14, 0.1], [0.14, 0.33]] : [[0, 0.35], [side * 0.18, 0.31], [side * 0.36, 0.06], [side * 0.27, 0.08], [side * 0.29, -0.08], [side * 0.18, 0.06], [side * 0.08, 0.02]]);
    return;
  }
  ring(5, (a) => pen.at(0, 0.02, 1, (p) => solid(p, look, look.wood, smooth([[0, -0.05], [0.24, -0.11], [0.47, -0.02], [0.25, 0.1], [0, 0.06]]), 0.03), a + 0.63));
  const wool = lerpColor(look.pale, look.straw, 0.08);
  ring(5, (a, k) => {
    const [cx, cy] = [Math.cos(a) * 0.19, Math.sin(a) * 0.19];
    const puffs: Trace = (c) => {
      for (let i = 0; i < 8; i++) {
        const [x, y] = spread(i, 8, k);
        c.moveTo(cx + x * 0.09 + 0.085, cy + y * 0.09);
        c.arc(cx + x * 0.09, cy + y * 0.09, 0.085, 0, TAU);
      }
    };
    pen.form(wool, puffs);
    pen.clip(puffs, () => {
      pen.disc(withAlpha(look.ink, 0.1), cx + 0.07, cy + 0.09, 0.13, 0.08, 0.6);
      for (let i = 0; i < 4; i++) {
        const [x, y] = spread(i, 4, k * 2);
        pen.line(deep(look, wool, 0.24), 0.009, [cx + x * 0.1 - 0.04, cy + y * 0.1], [cx + x * 0.1, cy + y * 0.1 - 0.03], [cx + x * 0.1 + 0.045, cy + y * 0.1 + 0.006]);
      }
    });
  });
};

const thornApple: Draw = (pen, look, open) => {
  const skin = lerpColor(look.green, look.straw, 0.3);
  const spine = (x: number, y: number, a: number, long: number) => pen.poly(light(look, skin, 0.24), [[x - Math.sin(a) * 0.024, y + Math.cos(a) * 0.024], [x + Math.cos(a) * long, y + Math.sin(a) * long], [x + Math.sin(a) * 0.024, y - Math.cos(a) * 0.024]], 0.008);
  if (!open) {
    pen.limb(skin, 0.05, [0, 0.32], [0.02, 0.5]);
    ring(18, (a) => spine(Math.cos(a) * 0.29, Math.sin(a) * 0.33, a, 0.14));
    solid(pen, look, skin, round(0, 0, 0.32, 0.36));
    for (let i = 0; i < 26; i++) {
      const [x, y] = spread(i, 26);
      spine(x * 0.27, y * 0.31, Math.atan2(y, x), 0.085);
    }
    return;
  }
  ring(4, (a) => {
    pen.at(0, 0, 1, (p) => {
      for (const [x, y, t] of [[0.24, -0.13, -0.9], [0.36, -0.11, -0.6], [0.44, 0, 0], [0.36, 0.11, 0.6], [0.24, 0.13, 0.9]]) p.poly(light(look, skin, 0.24), [[x - 0.02, y - 0.015], [x + Math.cos(t) * 0.07, y + Math.sin(t) * 0.1], [x + 0.02, y + 0.015]], 0.008);
      solid(p, look, skin, smooth([[0.02, -0.08], [0.24, -0.16], [0.44, 0], [0.24, 0.16], [0.02, 0.08]]), 0.03);
      p.blob(look.flesh, [[0.04, -0.06], [0.24, -0.115], [0.38, 0], [0.24, 0.115], [0.04, 0.06]], 0.008);
    }, a + Math.PI / 4);
  });
  for (let i = 0; i < 42; i++) {
    const [x, y] = spread(i, 42);
    pen.ball(i % 4 ? look.seed : look.nut, x * 0.22, y * 0.22, 0.026, 0.02, i, 0.007);
  }
};

const acorns: Draw = (pen, look, open) => {
  pen.limb(look.wood, 0.03, [-0.42, -0.36], [-0.1, -0.4], [0.2, -0.36], [0.42, -0.42]);
  const one = (x: number, y: number, size: number, turn: number, cut: boolean) =>
    pen.at(x, y, size, (p) => {
      p.limb(look.wood, 0.05, [0, -0.28], [0.01, -0.44]);
      solid(p, look, lerpColor(look.straw, look.nut, 0.62), smooth([[-0.23, -0.12], [0, -0.2], [0.23, -0.12], [0.24, 0.12], [0.12, 0.34], [0, 0.44], [-0.12, 0.34], [-0.24, 0.12]]), 0.06);
      if (cut) {
        p.blob(look.flesh, [[-0.16, -0.04], [0, -0.08], [0.16, -0.04], [0.17, 0.12], [0.08, 0.29], [0, 0.35], [-0.08, 0.29], [-0.17, 0.12]], 0.011);
        p.line(deep(look, look.flesh, 0.35), 0.014, [0, -0.06], [0.012, 0.14], [0, 0.32]);
      } else gloss(p, look, -0.1, 0.06, 0.08, 1.3);
      const cup = smooth([[-0.28, -0.08], [-0.26, -0.24], [0, -0.33], [0.26, -0.24], [0.28, -0.08], [0, -0.03]]);
      solid(p, look, look.wood, cup, 0.04);
      p.clip(cup, () => {
        for (let k = 0; k < 4; k++) for (let i = -4; i <= 4; i++) p.ball(light(look, look.wood, 0.24), (i + (k % 2 ? 0.5 : 0)) * 0.075, -0.27 + k * 0.066, 0.036, 0.03, 0, 0.008);
      });
    }, turn);
  one(-0.18, 0.02, 0.8, 0.2, false);
  one(0.2, 0.08, 0.72, -0.24, open);
};

const nigella: Draw = (pen, look, open) => {
  const skin = lerpColor(look.straw, look.violet, 0.24);
  if (open) {
    ring(5, (a) => pen.at(0, 0, 1, (p) => {
      solid(p, look, skin, smooth([[0, -0.02], [0.17, -0.2], [0.37, -0.17], [0.45, 0], [0.37, 0.17], [0.17, 0.2], [0, 0.02]]), 0.04);
      p.blob(look.flesh, [[0.08, 0], [0.2, -0.12], [0.34, -0.1], [0.39, 0], [0.34, 0.1], [0.2, 0.12]], 0.008);
      for (const [x, y] of [[0.16, 0], [0.22, -0.055], [0.22, 0.055], [0.28, 0], [0.31, -0.06], [0.31, 0.06], [0.35, 0]]) p.ball(look.seed, x, y, 0.024, 0.018, x * 40, 0.005);
    }, a));
    pen.ball(light(look, skin, 0.2), 0, 0, 0.05, 0.05, 0, 0.008);
    return;
  }
  for (let i = -3; i <= 3; i++) if (i) pen.line(look.green, 0.015, [0, 0.3], [i * 0.08, 0.24], [i * 0.14, 0.06], [i * 0.135, -0.1 - (i % 2) * 0.06]);
  pen.limb(look.green, 0.036, [0, 0.28], [0.02, 0.5]);
  for (const k of [-1, -0.5, 0, 0.5, 1]) pen.limb(skin, 0.024, [k * 0.13, -0.2], [k * 0.2, -0.36], [k * 0.38, -0.46 + Math.abs(k) * 0.05]);
  const shape = smooth([[0, -0.26], [0.2, -0.21], [0.3, 0.02], [0.2, 0.25], [0, 0.32], [-0.2, 0.25], [-0.3, 0.02], [-0.2, -0.21]]);
  solid(pen, look, skin, shape);
  pen.clip(shape, () => {
    for (const k of [-0.72, -0.26, 0.26, 0.72]) pen.line(look.violet, 0.03, [k * 0.16, -0.26], [k * 0.38, 0.02], [k * 0.14, 0.32]);
  });
};

const sweetGum: Draw = (pen, look, open) => {
  const skin = lerpColor(look.nut, look.wood, 0.4);
  pen.limb(look.wood, 0.03, [0, -0.32], [0.05, -0.5]);
  ring(20, (a, i) => pen.poly(skin, [[Math.cos(a - 0.11) * 0.33, Math.sin(a - 0.11) * 0.33], [Math.cos(a + 0.05) * (0.45 + 0.02 * (i % 3)), Math.sin(a + 0.05) * (0.45 + 0.02 * (i % 3))], [Math.cos(a + 0.11) * 0.33, Math.sin(a + 0.11) * 0.33]]));
  solid(pen, look, skin, round(0, 0, 0.355));
  for (let i = 0; i < 17; i++) {
    const [x, y] = spread(i, 17);
    const [px, py] = [x * 0.29, y * 0.29];
    const a = Math.atan2(y, x);
    pen.ball(deep(look, skin, 0.7), px, py, open ? 0.05 : 0.036, 0.03, a, 0.008);
    for (const side of [-1, 1]) pen.poly(light(look, skin, 0.3), [[px - Math.sin(a) * side * 0.034, py + Math.cos(a) * side * 0.034], [px + Math.cos(a) * 0.075 - Math.sin(a) * side * 0.02, py + Math.sin(a) * 0.075 + Math.cos(a) * side * 0.02], [px + Math.cos(a) * 0.02, py + Math.sin(a) * 0.02]], 0.007);
    if (open) pen.ball(look.flesh, px, py, 0.022, 0.012, a, 0.005);
  }
};

const gumNuts: Draw = (pen, look, open) => {
  const skin = lerpColor(look.green, look.nut, 0.55);
  pen.limb(look.wood, 0.034, [0, -0.48], [0.01, -0.3], [0, -0.16]);
  for (const [x, y, turn, size] of [[-0.24, 0.02, 0.5, 0.86], [0.25, 0, -0.5, 0.86], [0, 0.16, 0, 1]]) {
    pen.at(x, y, size, (p) => {
      p.limb(look.wood, 0.034, [0, -0.2], [-turn * 0.16, -0.32]);
      solid(p, look, skin, smooth([[-0.1, -0.21], [0.1, -0.21], [0.19, -0.02], [0.17, 0.15], [0.2, 0.23], [0, 0.26], [-0.2, 0.23], [-0.17, 0.15], [-0.19, -0.02]]), 0.045);
      for (const k of [-0.55, 0, 0.55]) p.line(deep(look, skin, 0.35), 0.011, [k * 0.14, -0.18], [k * 0.26, 0.02], [k * 0.24, 0.17]);
      if (open) {
        p.ball(light(look, skin, 0.25), 0, 0.235, 0.2, 0.082);
        p.disc(deep(look, skin, 0.72), 0, 0.237, 0.15, 0.056);
        ring(5, (a) => p.poly(look.flesh, [[Math.cos(a - 0.4) * 0.15, 0.237 + Math.sin(a - 0.4) * 0.056], [Math.cos(a) * 0.03, 0.237 + Math.sin(a) * 0.012], [Math.cos(a + 0.4) * 0.15, 0.237 + Math.sin(a + 0.4) * 0.056]], 0.007));
      } else solid(p, look, lerpColor(look.red, look.straw, 0.35), smooth([[-0.2, 0.21], [0, 0.17], [0.2, 0.21], [0.11, 0.31], [0, 0.42], [-0.11, 0.31]]), 0.03);
    }, turn);
  }
};

const hazelnut: Draw = (pen, look, open) => {
  const husk = lerpColor(look.green, look.gold, 0.2);
  const shell = lerpColor(look.nut, look.gold, 0.3);
  const frill = (p: Pen, front: boolean) => p.poly(front ? husk : deep(look, husk, 0.3), front
    ? [[-0.27, -0.2], [-0.31, 0.03], [-0.22, -0.02], [-0.18, 0.13], [-0.1, 0.02], [0, 0.17], [0.09, 0.02], [0.18, 0.12], [0.22, -0.03], [0.31, 0.02], [0.27, -0.2], [0, -0.32]]
    : [[-0.26, -0.16], [-0.35, 0.16], [-0.2, 0.08], [-0.1, 0.22], [0.1, 0.22], [0.2, 0.08], [0.35, 0.16], [0.26, -0.16]]);
  if (!open) {
    pen.limb(look.wood, 0.03, [0, -0.48], [0, -0.3]);
    for (const [x, y, turn, size] of [[-0.18, -0.03, 0.35, 0.9], [0.19, 0.03, -0.3, 0.95]]) {
      pen.at(x, y, size, (p) => {
        frill(p, false);
        solid(p, look, shell, smooth([[-0.22, -0.08], [0, -0.16], [0.22, -0.08], [0.23, 0.14], [0.09, 0.32], [0, 0.37], [-0.09, 0.32], [-0.23, 0.14]]), 0.05);
        for (const k of [-0.5, 0, 0.5]) p.line(deep(look, shell, 0.28), 0.011, [k * 0.3, 0], [k * 0.34, 0.16], [k * 0.08, 0.34]);
        frill(p, true);
      }, turn);
    }
    return;
  }
  for (const [x, y, turn, full] of [[-0.21, -0.1, -0.24, 1], [0.21, 0.1, 0.2, 0]]) {
    pen.at(x, y, 1, (p) => {
      solid(p, look, shell, smooth([[0, -0.33], [0.19, -0.2], [0.23, 0.05], [0.1, 0.27], [0, 0.33], [-0.1, 0.27], [-0.23, 0.05], [-0.19, -0.2]]), 0.03);
      p.ball(deep(look, shell, 0.55), 0, 0, 0.165, 0.235, 0, 0.008);
      if (full) {
        solid(p, look, lerpColor(look.flesh, look.nut, 0.24), round(0, 0.01, 0.135, 0.17), 0.04);
        for (const k of [-0.5, 0.1, 0.6]) p.line(deep(look, look.nut, 0.1), 0.009, [k * 0.1, -0.14], [k * 0.18, 0.02], [k * 0.08, 0.16]);
      }
    }, turn);
  }
};

const honesty: Draw = (pen, look, open) => {
  const film = lerpColor(look.paper, look.pale, 0.7);
  const rim = lerpColor(look.straw, look.nut, 0.3);
  const disc = (p: Pen, seeds: boolean) => {
    p.ball(film, 0, 0, 0.29, 0.36, 0, 0.02);
    p.line(rim, 0.02, [0, 0.36], [0, 0.46]);
    p.line(rim, 0.018, [0, -0.36], [0.01, -0.44]);
    p.disc(withAlpha(look.pale, 0.8), -0.1, -0.12, 0.1, 0.17, 0.3);
    if (!seeds) return;
    for (const [x, y] of [[-0.12, -0.14], [0.13, -0.11], [-0.13, 0.07], [0.12, 0.12], [-0.02, 0.23]]) {
      p.line(rim, 0.008, [x > 0 ? 0.28 : -0.28, y - 0.03], [x, y]);
      p.ball(look.nut, x, y, 0.052, 0.046, 0, 0.008);
      p.disc(deep(look, look.nut, 0.3), x + 0.008, y + 0.008, 0.03, 0.026);
    }
  };
  if (open) {
    pen.at(0.17, -0.04, 0.92, (p) => disc(p, false), 0.42);
    pen.at(-0.14, 0.03, 0.96, (p) => disc(p, true), -0.12);
  } else pen.at(0, 0, 1.06, (p) => disc(p, true), 0.12);
};

// ── Long pods: one unit long and at most half as high ───────────────────────

const pea: Draw = (pen, look, open) => {
  const skin = look.green;
  pen.limb(skin, 0.03, [-0.4, -0.02], [-0.5, -0.09]);
  const hull: Dot[] = [[-0.43, 0], [-0.3, -0.1], [0, -0.12], [0.3, -0.09], [0.49, -0.03], [0.32, 0.09], [0, 0.14], [-0.3, 0.1]];
  if (!open) {
    solid(pen, look, skin, smooth(hull), 0.04);
    for (let i = 0; i < 7; i++) pen.disc(light(look, skin, 0.24), -0.28 + i * 0.093, -0.005, 0.034, 0.05);
    pen.line(deep(look, skin, 0.4), 0.012, [-0.42, -0.01], [0, -0.1], [0.47, -0.03]);
  } else {
    pen.blob(deep(look, skin, 0.15), [[-0.43, 0], [-0.3, -0.16], [0, -0.21], [0.3, -0.15], [0.49, -0.03], [0.3, 0.02], [-0.3, 0.04]]);
    solid(pen, look, light(look, skin, 0.3), smooth([[-0.43, 0], [-0.28, -0.1], [0, -0.13], [0.28, -0.09], [0.48, -0.02], [0.3, 0.14], [0, 0.19], [-0.3, 0.14]]), 0.03);
    for (let i = 0; i < 7; i++) {
      const [x, r] = [-0.27 + i * 0.09, 0.056 - Math.abs(i - 3) * 0.006];
      solid(pen, look, light(look, skin, 0.1), round(x, 0.02 + 0.012 * Math.cos(i - 3), r), 0.016);
      gloss(pen, look, x - 0.017, -0.002, 0.015, -0.6);
    }
  }
  for (const [dx, dy] of [[0.05, -0.1], [0.09, 0], [0.04, 0.09]]) pen.poly(light(look, skin, 0.16), [[-0.45, -0.03], [-0.43 + dx * 0.4, dy * 0.8 - 0.01], [-0.41 + dx, dy], [-0.4, 0.02]], 0.009);
};

const drawWing = (pen: Pen, look: Look, tint: string, seeds: boolean) => {
  // From the nut at the origin to the tip on the right
  const wing: Dot[] = [[0.03, -0.045], [0.16, -0.11], [0.34, -0.14], [0.47, -0.06], [0.46, 0.04], [0.32, 0.07], [0.14, 0.03], [0.04, 0.03]];
  pen.blob(tint, wing, 0.01);
  pen.clip(smooth(wing), () => {
    for (let i = 0; i < 9; i++) pen.line(deep(look, tint, 0.3), 0.0065, [0.03, -0.03], [0.1 + i * 0.03, -0.09], [0.16 + i * 0.045, -0.02 + i * 0.006], [0.18 + i * 0.05, 0.09]);
    pen.line(deep(look, tint, 0.45), 0.018, [0.02, -0.04], [0.18, -0.105], [0.36, -0.13], [0.48, -0.05]);
  });
  solid(pen, look, lerpColor(tint, look.nut, 0.6), round(0.015, 0, 0.074, 0.056, 0.2), 0.02);
  if (seeds) pen.ball(look.flesh, 0.018, 0, 0.044, 0.03, 0.2, 0.008);
};

const maple: Draw = (pen, look, open) => {
  const tint = lerpColor(look.straw, look.red, 0.3);
  if (open) {
    pen.at(-0.03, -0.09, 0.94, (p) => drawWing(p, look, tint, true), 0.12, true);
    pen.at(0.02, 0.1, 0.94, (p) => drawWing(p, look, light(look, tint, 0.2), true), 0.05);
    return;
  }
  pen.limb(look.wood, 0.018, [0, -0.02], [0.015, -0.14], [-0.01, -0.23]);
  for (const mirror of [false, true]) pen.at(mirror ? -0.045 : 0.045, 0, 1, (p) => drawWing(p, look, tint, false), 0.24, mirror);
};

const broadBean: Draw = (pen, look, open) => {
  const skin = lerpColor(look.green, look.ink, 0.12);
  pen.limb(look.wood, 0.034, [-0.43, -0.03], [-0.5, -0.07]);
  const hull: Dot[] = [[-0.46, -0.02], [-0.36, -0.15], [-0.18, -0.12], [0, -0.16], [0.2, -0.12], [0.36, -0.13], [0.48, 0.02], [0.36, 0.13], [0.16, 0.16], [0, 0.13], [-0.2, 0.16], [-0.38, 0.12]];
  solid(pen, look, skin, smooth(hull), 0.05);
  if (!open) {
    for (const x of [-0.29, -0.09, 0.1, 0.29]) pen.disc(light(look, skin, 0.22), x, -0.02, 0.07, 0.075);
    pen.line(deep(look, skin, 0.45), 0.012, [-0.43, 0.03], [-0.2, 0.1], [0.1, 0.1], [0.44, 0.04]);
    return;
  }
  pen.blob(look.flesh, [[-0.41, -0.01], [-0.32, -0.1], [0, -0.115], [0.32, -0.085], [0.42, 0.02], [0.32, 0.09], [0, 0.11], [-0.32, 0.09]], 0.01);
  for (const x of [-0.27, -0.09, 0.09, 0.27]) {
    solid(pen, look, light(look, look.green, 0.45), smooth([[x - 0.07, -0.01], [x - 0.03, -0.075], [x + 0.045, -0.065], [x + 0.074, 0.01], [x + 0.03, 0.07], [x - 0.045, 0.06]]), 0.02);
    pen.line(look.seed, 0.014, [x - 0.02, -0.062], [x + 0.03, -0.058]);
  }
};

const milkweed: Draw = (pen, look, open) => {
  const skin = lerpColor(look.green, look.straw, 0.42);
  pen.limb(skin, 0.034, [-0.42, 0.02], [-0.5, 0.06]);
  const hull = smooth([[-0.45, 0.02], [-0.3, -0.13], [-0.06, -0.18], [0.2, -0.1], [0.49, -0.02], [0.22, 0.12], [-0.06, 0.18], [-0.3, 0.14]]);
  solid(pen, look, skin, hull, 0.05);
  if (!open) {
    for (let i = 0; i < 15; i++) {
      const [x, y] = [-0.33 + ((i * 0.618) % 1) * 0.6, -0.1 + ((i * 0.382) % 1) * 0.2];
      pen.poly(light(look, skin, 0.3), [[x - 0.018, y + 0.015], [x + 0.012, y - 0.03], [x + 0.022, y + 0.012]], 0.007);
    }
    return;
  }
  pen.blob(look.flesh, [[-0.38, 0.01], [-0.22, -0.09], [0, -0.115], [0.2, -0.05], [0.36, -0.01], [0.18, 0.06], [-0.05, 0.11], [-0.24, 0.09]], 0.01);
  // Silk that wants to leave
  for (let i = 0; i < 15; i++) pen.line(look.pale, 0.011, [0.08 + (i % 5) * 0.03, -0.03 + (i % 3) * 0.02], [0.22 + (i % 4) * 0.03, -0.1 + i * 0.007], [0.34 + (i % 3) * 0.05, -0.21 + i * 0.014]);
  for (let k = 5; k >= 0; k--) for (const y of [-0.045, 0.005, 0.05]) {
    const x = -0.28 + k * 0.066 + (y === 0.005 ? 0.03 : 0);
    pen.ball(look.nut, x, y * (1 - Math.abs(k - 2) * 0.08), 0.048, 0.03, 0.1, 0.008);
  }
};

const cacao: Draw = (pen, look, open) => {
  const skin = lerpColor(look.red, look.gold, 0.34);
  pen.limb(look.wood, 0.05, [-0.42, 0], [-0.5, -0.03]);
  const hull = smooth([[-0.44, 0], [-0.36, -0.13], [-0.1, -0.19], [0.2, -0.16], [0.4, -0.06], [0.49, 0.01], [0.38, 0.08], [0.18, 0.17], [-0.1, 0.2], [-0.36, 0.14]]);
  solid(pen, look, skin, hull, 0.05);
  if (!open) {
    for (const k of [-0.7, -0.35, 0, 0.35, 0.7]) pen.line(deep(look, skin, 0.36), 0.015, [-0.41, k * 0.09], [-0.1, k * 0.19], [0.2, k * 0.16], [0.46, k * 0.02]);
    return;
  }
  pen.blob(light(look, look.gold, 0.45), [[-0.39, 0], [-0.3, -0.115], [-0.08, -0.15], [0.18, -0.125], [0.42, 0.005], [0.18, 0.13], [-0.08, 0.155], [-0.3, 0.12]], 0.009);
  for (const y of [-0.062, 0.064]) for (let i = 0; i < 6; i++) {
    const [x, s] = [-0.27 + i * 0.105, 1 - Math.max(0, i - 3) * 0.16];
    solid(pen, look, look.flesh, round(x, y * (s * 0.98), 0.056 * s, 0.05 * s, y < 0 ? -0.5 : 0.5), 0.014);
    pen.disc(lerpColor(look.nut, look.flesh, 0.35), x, y * s * 0.98, 0.03 * s, 0.022 * s, y < 0 ? -0.5 : 0.5);
  }
};

const ashKeys: Draw = (pen, look, open) => {
  const tint = lerpColor(look.straw, look.green, 0.35);
  pen.limb(look.wood, 0.026, [-0.5, -0.12], [-0.2, -0.17], [0.16, -0.16], [0.42, -0.2]);
  [[-0.38, 0.5], [-0.2, 0.2], [-0.03, -0.05], [0.14, -0.2], [0.3, -0.5], [0.4, -0.85]].forEach(([x, turn], i) => {
    pen.at(x, -0.15, 1, (p) => {
      p.line(look.wood, 0.012, [0, 0], [0, 0.06]);
      const key: Dot[] = [[0, 0.05], [0.036, 0.11], [0.046, 0.24], [0.022, 0.355], [0, 0.34], [-0.022, 0.355], [-0.046, 0.24], [-0.036, 0.11]];
      p.blob(i % 2 ? tint : light(look, tint, 0.24), key, 0.01);
      for (const k of [-0.02, 0, 0.02]) p.line(deep(look, tint, 0.34), 0.006, [k * 0.5, 0.2], [k, 0.32]);
      p.blob(lerpColor(tint, look.nut, 0.5), [[0, 0.06], [0.021, 0.12], [0.012, 0.19], [-0.012, 0.19], [-0.021, 0.12]], 0.007);
      if (open && i % 2) p.ball(look.flesh, 0, 0.125, 0.011, 0.036, 0, 0.006);
    }, turn);
  });
};

const peanut: Draw = (pen, look, open) => {
  const shell = lerpColor(look.straw, look.gold, 0.2);
  const hull = smooth([[-0.46, 0], [-0.36, -0.17], [-0.17, -0.17], [0, -0.1], [0.18, -0.18], [0.37, -0.17], [0.47, 0.01], [0.36, 0.17], [0.17, 0.17], [0, 0.11], [-0.17, 0.18], [-0.36, 0.16]]);
  solid(pen, look, shell, hull, 0.05);
  if (!open) {
    pen.clip(hull, () => {
      for (const k of [-0.66, -0.22, 0.22, 0.66]) pen.line(deep(look, shell, 0.32), 0.011, [-0.45, k * 0.05], [-0.24, k * 0.18], [0, k * 0.11], [0.25, k * 0.18], [0.46, k * 0.05]);
      for (let i = 0; i < 12; i++) pen.line(deep(look, shell, 0.32), 0.009, [-0.4 + i * 0.073, -0.17], [-0.385 + i * 0.073, 0], [-0.4 + i * 0.073, 0.17]);
    });
    return;
  }
  pen.blob(look.flesh, [[-0.41, 0], [-0.32, -0.125], [-0.17, -0.125], [0, -0.065], [0.17, -0.13], [0.33, -0.125], [0.42, 0.01], [0.32, 0.125], [0.16, 0.125], [0, 0.07], [-0.16, 0.13], [-0.32, 0.12]], 0.01);
  for (const x of [-0.235, 0.235]) {
    solid(pen, look, lerpColor(look.red, look.nut, 0.5), round(x, 0, 0.125, 0.092, x * 0.5), 0.03);
    for (const k of [-0.4, 0.2]) pen.line(deep(look, look.nut, 0.25), 0.007, [x - 0.1, k * 0.08], [x, k * 0.13], [x + 0.1, k * 0.08]);
    gloss(pen, look, x - 0.04, -0.035, 0.03, -0.2);
  }
};

const linden: Draw = (pen, look, open) => {
  const leaf = lerpColor(look.green, look.straw, 0.5);
  const wing: Dot[] = [[-0.49, -0.12], [-0.3, -0.21], [0, -0.21], [0.3, -0.18], [0.49, -0.1], [0.3, -0.04], [0, -0.04], [-0.3, -0.07]];
  pen.blob(leaf, wing, 0.01);
  pen.clip(smooth(wing), () => {
    pen.line(deep(look, leaf, 0.35), 0.013, [-0.47, -0.12], [0, -0.125], [0.47, -0.1]);
    for (let i = -5; i <= 5; i++) for (const side of [-1, 1]) pen.line(deep(look, leaf, 0.25), 0.0065, [i * 0.085, -0.123], [i * 0.085 + 0.04, -0.123 + side * 0.09]);
  });
  pen.limb(look.wood, 0.014, [-0.02, -0.12], [0.03, 0.01], [0.05, 0.06]);
  for (const [x, y] of [[-0.12, 0.13], [0.07, 0.18], [0.24, 0.1]]) {
    pen.limb(look.wood, 0.012, [0.05, 0.04], [mix(0.05, x, 0.5), mix(0.04, y, 0.5) - 0.02], [x, y]);
    solid(pen, look, lerpColor(look.straw, look.green, 0.2), round(x, y, 0.062), 0.022);
    if (open) {
      pen.ball(look.flesh, x, y, 0.043, 0.043, 0, 0.007);
      pen.ball(look.nut, x + 0.004, y + 0.004, 0.025, 0.021, 0, 0.006);
    }
  }
};

const ROUND: readonly Draw[] = [poppy, chestnut, lotus, anise, pomegranate, walnut, cone, lantern, cotton, thornApple, acorns, nigella, sweetGum, gumNuts, hazelnut, honesty];
const LONG: readonly Draw[] = [pea, maple, cacao, milkweed, broadBean, ashKeys, peanut, linden];
/** They lie so lightly that their shadow stays thin. */
const WINGED: readonly Draw[] = [maple, ashKeys, linden, honesty];

// scheme-mode: semantic — paper from the background, skins, seeds and flesh by hue
export const seedPodCatalogue: PatternGenerator = {
  name: 'seed-pod-catalogue',
  displayName: 'Seed Pod Catalogue',
  description:
    'A careful collection of seed pods, nuts, cones and capsules, whole and cut open: poppy heads, peas, maple wings, chestnuts, lotus, star anise, cacao, walnuts and honesty, with their chambers and fine shading. Botanical, autumn, kernel.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const podSize = getParam(options, paramDefs, 'podSize');
    const variety = getParam(options, paramDefs, 'variety');
    const opened = getParam(options, paramDefs, 'opened');
    // Pods shrink more slowly than the slider grows, so their chambers stay visible. An oversampled canvas keeps their size.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.75 * getOversampleScale(options);
    const place = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;

    const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const strong = withoutColor(withoutColor(fgColors, ink), pale);
    const single = new Set([ink, pale, ...strong]).size < 3;
    const brights = single ? (night ? [0.86, 0.5, 0.68] : [0.2, 0.56, 0.38]).map((by) => lerpColor(ink, pale, by)) : [...new Set(strong)];
    const paint = paintBox(brights, bg);
    const [red, gold, green, violet] = [paint(8, 0.35), paint(44, 0), paint(125, 0.2), paint(290, 0.6)];
    const visibleOn = (color: string) => contrastingColor(bg, [color, lerpColor(color, night ? pale : ink, 0.24), lerpColor(color, night ? pale : ink, 0.45)], 1.5);
    const look: Look = {
      ink,
      pale,
      paper: bg,
      nut: visibleOn(lerpColor(lerpColor(red, gold, 0.42), ink, 0.36)),
      straw: visibleOn(lerpColor(lerpColor(gold, pale, 0.34), ink, 0.12)),
      green: visibleOn(green),
      wood: visibleOn(lerpColor(lerpColor(red, gold, 0.5), ink, 0.5)),
      red: visibleOn(red),
      gold: visibleOn(gold),
      violet: visibleOn(violet),
      flesh: lerpColor(pale, gold, 0.14),
      seed: lerpColor(ink, red, 0.16),
    };
    const start = place(0);
    const [slideX, slideY] = rolls(start, 2);
    // The seed decides the order in which the kinds come; the slider cuts that list short.
    const shuffled = (list: readonly Draw[]) => {
      const keys = rolls(start, list.length);
      return list.map((draw, i) => ({ draw, key: keys[i] })).sort((a, b) => a.key - b.key).map(({ draw }) => draw);
    };
    const longCount = Math.round(variety / 3);
    const rounds = shuffled(ROUND).slice(0, variety - longCount);
    const longs = shuffled(LONG).slice(0, longCount);

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const visible = pictureTest({ width, height }, { unit });
    const pen = new Pen(ctx, ink, unit, 0.0036);
    const shadow = lerpColor(bg, ink, night ? 0.5 : 0.2);
    const thin = lerpColor(bg, ink, night ? 0.3 : 0.11);

    // Fibres and flecks of the paper
    const grain = 0.09;
    for (let i = Math.floor(-halfX / grain) - 1; i * grain < halfX; i++) {
      for (let k = Math.floor(-halfY / grain) - 1; k * grain < halfY; k++) {
        const [u, v, turn, tone] = rolls(place(1, i, k), 4);
        const [x, y] = [(i + u) * grain, (k + v) * grain];
        pen.line(lerpColor(bg, tone < 0.5 ? ink : pale, 0.08), 0.0022, [x, y], [x + Math.cos(turn * 9) * 0.013, y + Math.sin(turn * 9) * 0.013]);
      }
    }

    const cols = Math.ceil(halfX / BLOCK) + 1;
    const rows = Math.ceil(halfY / BLOCK) + 1;
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const [trayRoll, turnRoll, mirrorRoll] = rolls(place(2, row, col), 3);
        const quarter = Math.floor(turnRoll * 4);
        let [roundAt, longAt] = [col * 5 + row * 9, col * 5 + row * 3];
        TRAYS[mod(Math.floor(trayRoll * 2) * 2 + col + row, 4)].forEach(([x, y, w, h], i) => {
          // Turn and mirror the whole tray about its middle
          let [cx, cy, long] = [x + w / 2 - 2, y + h / 2 - 2, w > h ? 0 : h > w ? 1 : 2];
          if (mirrorRoll < 0.5) cx = -cx;
          for (let q = 0; q < quarter; q++) {
            [cx, cy] = [-cy, cx];
            if (long < 2) long = 1 - long;
          }
          const px = (col + slideX) * BLOCK + cx * CELL;
          const py = (row + slideY) * BLOCK + cy * CELL;
          const draw = long === 2 ? rounds[mod(roundAt++, rounds.length)] : longs[mod(longAt++, longs.length)];
          if (!visible(px, py, CELL * 1.3)) return;
          const [cut, tilt, flip, grow] = rolls(place(3, row, col, i), 4);
          const size = CELL * Math.max(w, h) * (long === 2 ? (w > 1 ? 0.93 : 1) : 1.02) * (0.96 + grow * 0.06) * podSize;
          const turn = (tilt - 0.5) * (long === 2 ? 0.4 : 0.22) + (long === 1 ? Math.PI / 2 : 0);
          const mirror = flip < 0.5;
          const rim = 0.0036 / size;
          const winged = WINGED.includes(draw);
          const lift = winged ? 0.004 : 0.0035 + size * 0.022;
          const ghost = new Pen(ctx, ink, unit, 0, winged ? thin : shadow);
          ghost.at(px + lift, py + lift * 1.3, size, (p) => draw(p, look, cut < opened, place(4, row, col, i)), turn, mirror, rim);
          pen.at(px, py, size, (p) => draw(p, look, cut < opened, place(4, row, col, i)), turn, mirror, rim);
        });
      }
    }
    ctx.restore();
  },
};
