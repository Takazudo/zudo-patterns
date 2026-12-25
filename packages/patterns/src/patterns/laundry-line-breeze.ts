import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lineCount', label: 'Lines', min: 2, max: 4, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'breeze', label: 'Breeze', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'garmentMix', label: 'Garment Mix (linen to clothes)', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Kind = 'sheet' | 'towel' | 'cloth' | 'tee' | 'shirt' | 'trousers' | 'dress' | 'skirt' | 'socks' | 'shorts' | 'romper';

/** Width and length of each piece, as shares of the space between two lines. */
const SIZE: Record<Kind, readonly [number, number]> = {
  sheet: [1.15, 0.74],
  towel: [0.42, 0.62],
  cloth: [0.32, 0.34],
  tee: [0.66, 0.6],
  shirt: [0.64, 0.72],
  trousers: [0.4, 0.82],
  dress: [0.56, 0.8],
  skirt: [0.52, 0.5],
  socks: [0.34, 0.36],
  shorts: [0.42, 0.36],
  romper: [0.4, 0.46],
};
const LINEN: readonly Kind[] = ['sheet', 'towel', 'sheet', 'cloth', 'towel'];
const CLOTHES: readonly Kind[] = ['tee', 'socks', 'dress', 'trousers', 'shirt', 'socks', 'shorts', 'skirt', 'tee', 'romper', 'dress', 'trousers'];

interface Colors {
  bg: string;
  ink: string;
  pool: string[];
}

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];

/**
 * A piece of cloth pinned to the line. Shapes and prints are given in flat
 * coordinates (`u` across from the middle, `v` down from the line) and bent by
 * the wind on the way to the canvas.
 */
class Cloth {
  private readonly bendX: number[] = [];
  private readonly bendY: number[] = [];

  constructor(
    readonly ctx: Ctx,
    readonly w: number,
    readonly h: number,
    /** Height of the line at `u`, relative to its height in the middle. */
    private readonly line: (u: number) => number,
    private readonly wind: { side: number; force: number; phase: number; light: number },
    private readonly pegs: readonly number[],
  ) {
    const steps = 16;
    let x = 0;
    let y = 0;
    const { force, phase, light } = wind;
    for (let i = 0; i <= steps; i++) {
      this.bendX.push(x);
      this.bendY.push(y);
      const f = (i + 0.5) / steps;
      const angle = force * light * (0.34 + 0.62 * f + 0.12 * f * f) + force * 0.24 * Math.sin(phase + f * 5);
      x += (Math.sin(angle) * h) / steps;
      y += (Math.cos(angle) * h) / steps;
    }
  }

  point(u: number, v: number): [number, number] {
    const { side, force, phase } = this.wind;
    const f = v / this.h;
    const at = Math.max(0, Math.min(15.999, f * 16));
    const i = Math.floor(at);
    const t = f * 16 - i;
    const bx = this.bendX[i] + (this.bendX[i + 1] - this.bendX[i]) * t;
    const by = this.bendY[i] + (this.bendY[i + 1] - this.bendY[i]) * t;
    const lee = (u * side) / this.w;
    const billow = Math.sin((u / this.h) * 6 * side - f * 3.2 + phase);
    let top = this.line(u);
    // The edge hangs a little between two pegs.
    for (let p = 0; p + 1 < this.pegs.length; p++) {
      const [a, b] = [this.pegs[p], this.pegs[p + 1]];
      if (u > a && u < b) top += Math.sin(((u - a) / (b - a)) * Math.PI) * Math.min(0.02, (b - a) * 0.08) * (1 - f);
    }
    return [
      u + side * bx + side * f * billow * force * this.h * 0.03,
      top + by + f * billow * (0.35 + force * 0.65) * this.h * 0.055 - f * f * lee * force * this.h * 0.16,
    ];
  }

  moveTo(u: number, v: number) {
    this.ctx.moveTo(...this.point(u, v));
    this.at = [u, v];
  }
  lineTo(u: number, v: number) {
    const [u0, v0] = this.at;
    const steps = Math.max(2, Math.min(14, Math.ceil((Math.hypot(u - u0, v - v0) / this.h) * 12)));
    for (let i = 1; i <= steps; i++) this.ctx.lineTo(...this.point(u0 + ((u - u0) * i) / steps, v0 + ((v - v0) * i) / steps));
    this.at = [u, v];
  }
  curveTo(cu: number, cv: number, u: number, v: number) {
    const [u0, v0] = this.at;
    for (let i = 1; i <= 8; i++) {
      const t = i / 8;
      const s = 1 - t;
      this.ctx.lineTo(...this.point(s * s * u0 + 2 * s * t * cu + t * t * u, s * s * v0 + 2 * s * t * cv + t * t * v));
    }
    this.at = [u, v];
  }
  private at: [number, number] = [0, 0];
}

/** Outline of each piece, traced as one or two closed shapes. */
function traceOutline(c: Cloth, kind: Kind) {
  const { ctx, w, h } = c;
  const x = w / 2;
  ctx.beginPath();
  if (kind === 'sheet' || kind === 'towel' || kind === 'cloth') {
    c.moveTo(-x, 0);
    c.lineTo(x, 0);
    c.lineTo(x, h);
    c.lineTo(-x, h);
  } else if (kind === 'tee') {
    c.moveTo(-x * 0.32, 0);
    c.curveTo(0, h * 0.2, x * 0.32, 0);
    c.lineTo(x * 0.56, h * 0.03);
    c.lineTo(x, h * 0.32);
    c.lineTo(x * 0.8, h * 0.47);
    c.lineTo(x * 0.58, h * 0.34);
    c.lineTo(x * 0.6, h);
    c.lineTo(-x * 0.6, h);
    c.lineTo(-x * 0.58, h * 0.34);
    c.lineTo(-x * 0.8, h * 0.47);
    c.lineTo(-x, h * 0.32);
    c.lineTo(-x * 0.56, h * 0.03);
  } else if (kind === 'shirt') {
    c.moveTo(-x * 0.26, 0);
    c.lineTo(x * 0.26, 0);
    c.lineTo(x * 0.58, h * 0.05);
    c.curveTo(x * 0.8, h * 0.2, x * 0.98, h * 0.78);
    c.lineTo(x * 0.74, h * 0.84);
    c.curveTo(x * 0.66, h * 0.5, x * 0.54, h * 0.32);
    c.lineTo(x * 0.58, h * 0.95);
    c.curveTo(x * 0.3, h * 1.04, 0, h * 0.98);
    c.curveTo(-x * 0.3, h * 1.04, -x * 0.58, h * 0.95);
    c.lineTo(-x * 0.54, h * 0.32);
    c.curveTo(-x * 0.66, h * 0.5, -x * 0.74, h * 0.84);
    c.lineTo(-x * 0.98, h * 0.78);
    c.curveTo(-x * 0.8, h * 0.2, -x * 0.58, h * 0.05);
  } else if (kind === 'trousers') {
    c.moveTo(-x * 0.78, 0);
    c.lineTo(x * 0.78, 0);
    c.curveTo(x * 0.98, h * 0.3, x * 0.96, h);
    c.lineTo(x * 0.24, h);
    c.lineTo(x * 0.03, h * 0.34);
    c.lineTo(-x * 0.24, h);
    c.lineTo(-x * 0.96, h);
    c.curveTo(-x * 0.98, h * 0.3, -x * 0.78, 0);
  } else if (kind === 'dress') {
    c.moveTo(-x * 0.44, 0);
    c.lineTo(-x * 0.27, 0);
    c.curveTo(-x * 0.2, h * 0.17, 0, h * 0.17);
    c.curveTo(x * 0.2, h * 0.17, x * 0.27, 0);
    c.lineTo(x * 0.44, 0);
    c.curveTo(x * 0.4, h * 0.14, x * 0.54, h * 0.2);
    c.lineTo(x * 0.4, h * 0.42);
    c.curveTo(x * 0.72, h * 0.66, x, h * 0.96);
    c.curveTo(x * 0.5, h * 1.04, 0, h);
    c.curveTo(-x * 0.5, h * 1.04, -x, h * 0.96);
    c.curveTo(-x * 0.72, h * 0.66, -x * 0.4, h * 0.42);
    c.lineTo(-x * 0.54, h * 0.2);
    c.curveTo(-x * 0.4, h * 0.14, -x * 0.44, 0);
  } else if (kind === 'skirt') {
    c.moveTo(-x * 0.56, 0);
    c.lineTo(x * 0.56, 0);
    c.lineTo(x, h * 0.97);
    c.curveTo(0, h * 1.06, -x, h * 0.97);
  } else if (kind === 'shorts') {
    c.moveTo(-x * 0.86, 0);
    c.lineTo(x * 0.86, 0);
    c.lineTo(x, h * 0.95);
    c.lineTo(x * 0.14, h);
    c.lineTo(0, h * 0.62);
    c.lineTo(-x * 0.14, h);
    c.lineTo(-x, h * 0.95);
  } else if (kind === 'romper') {
    c.moveTo(-x * 0.36, 0);
    c.curveTo(0, h * 0.24, x * 0.36, 0);
    c.lineTo(x * 0.58, h * 0.03);
    c.lineTo(x, h * 0.34);
    c.lineTo(x * 0.76, h * 0.5);
    c.lineTo(x * 0.6, h * 0.38);
    c.lineTo(x * 0.64, h * 0.74);
    c.curveTo(x * 0.26, h * 0.78, x * 0.24, h);
    c.lineTo(-x * 0.24, h);
    c.curveTo(-x * 0.26, h * 0.78, -x * 0.64, h * 0.74);
    c.lineTo(-x * 0.6, h * 0.38);
    c.lineTo(-x * 0.76, h * 0.5);
    c.lineTo(-x, h * 0.34);
    c.lineTo(-x * 0.58, h * 0.03);
  }
  ctx.closePath();
}

/** One sock of a pair around `u0`, toe towards `toe`. */
function traceSock(c: Cloth, u0: number, toe: number) {
  const { ctx, w, h } = c;
  const s = w * 0.2;
  ctx.beginPath();
  c.moveTo(u0 - s, 0);
  c.lineTo(u0 + s, 0);
  c.lineTo(u0 + s * (toe > 0 ? 0.9 : 1), h * 0.56);
  if (toe > 0) {
    c.curveTo(u0 + s * 1.4, h * 0.7, u0 + s * 2.3, h * 0.76);
    c.curveTo(u0 + s * 3, h * 0.92, u0 + s * 1.9, h);
    c.curveTo(u0 + s * 0.6, h * 1.02, u0 - s * 0.5, h * 0.88);
    c.curveTo(u0 - s * 1.2, h * 0.78, u0 - s * 0.95, h * 0.6);
  } else {
    c.curveTo(u0 + s * 1.2, h * 0.78, u0 + s * 0.5, h * 0.88);
    c.curveTo(u0 - s * 0.6, h * 1.02, u0 - s * 1.9, h);
    c.curveTo(u0 - s * 3, h * 0.92, u0 - s * 2.3, h * 0.76);
    c.curveTo(u0 - s * 1.4, h * 0.7, u0 - s * 0.9, h * 0.56);
  }
  ctx.closePath();
}

/** Cloth print over the whole piece, bent like the cloth. Call while clipped. */
function drawPrint(c: Cloth, print: number, color: string, second: string, size: number) {
  const { ctx, w, h } = c;
  const x = w / 2;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = 'butt';
  const across = (v: number) => {
    c.moveTo(-x * 1.15, v);
    c.lineTo(x * 1.15, v);
  };
  const down = (u: number) => {
    c.moveTo(u, -h * 0.05);
    c.lineTo(u, h * 1.1);
  };
  const spots = (step: number, draw: (u: number, v: number) => void) => {
    for (let row = 0; row * step < h * 1.1; row++) {
      for (let u = -x + (row % 2 ? 0 : step / 2); u < x * 1.1; u += step) draw(u, (row + 0.4) * step);
    }
  };
  if (print === 1) {
    // Stripes across.
    ctx.lineWidth = size * 0.055;
    ctx.beginPath();
    for (let v = size * 0.09; v < h * 1.08; v += size * 0.12) across(v);
    ctx.stroke();
  } else if (print === 2) {
    // Stripes down, wide and narrow.
    ctx.beginPath();
    ctx.lineWidth = size * 0.07;
    const step = size * 0.17;
    for (let u = -Math.ceil(x / step) * step; u <= x * 1.1; u += step) down(u);
    ctx.stroke();
    ctx.beginPath();
    ctx.strokeStyle = second;
    ctx.lineWidth = size * 0.016;
    for (let u = -Math.ceil(x / step) * step + step / 2; u <= x * 1.1; u += step) down(u);
    ctx.stroke();
  } else if (print === 3) {
    // Dots.
    ctx.beginPath();
    spots(size * 0.13, (u, v) => {
      const [px, py] = c.point(u, v);
      ctx.moveTo(px + size * 0.026, py);
      ctx.arc(px, py, size * 0.026, 0, TAU);
    });
    ctx.fill();
  } else if (print === 4) {
    // Checks: see-through bands that cross.
    ctx.globalAlpha = 0.6;
    ctx.lineWidth = size * 0.075;
    const step = size * 0.15;
    ctx.beginPath();
    for (let v = step * 0.6; v < h * 1.1; v += step) across(v);
    ctx.stroke();
    ctx.beginPath();
    for (let u = -Math.ceil(x / step) * step; u <= x * 1.1; u += step) down(u);
    ctx.stroke();
    ctx.globalAlpha = 1;
  } else if (print === 5) {
    // Small flowers.
    spots(size * 0.2, (u, v) => {
      const [px, py] = c.point(u, v);
      const r = size * 0.03;
      ctx.fillStyle = color;
      ctx.beginPath();
      for (let i = 0; i < 5; i++) {
        const angle = (i / 5) * TAU + u * 30;
        const [ox, oy] = [px + Math.cos(angle) * r, py + Math.sin(angle) * r];
        ctx.moveTo(ox + r * 0.75, oy);
        ctx.arc(ox, oy, r * 0.75, 0, TAU);
      }
      ctx.fill();
      ctx.fillStyle = second;
      ctx.beginPath();
      ctx.arc(px, py, r * 0.6, 0, TAU);
      ctx.fill();
    });
  } else if (print === 6) {
    // One broad band and thin lines near the hem.
    ctx.lineWidth = size * 0.11;
    ctx.beginPath();
    across(h * 0.8);
    ctx.stroke();
    ctx.lineWidth = size * 0.02;
    ctx.beginPath();
    across(h * 0.8 - size * 0.1);
    across(h * 0.8 + size * 0.1);
    ctx.stroke();
  } else if (print === 7) {
    // Zigzags.
    ctx.lineWidth = size * 0.028;
    ctx.lineJoin = 'miter';
    ctx.beginPath();
    for (let v = size * 0.1; v < h * 1.05; v += size * 0.15) {
      const step = size * 0.06;
      for (let i = 0, u = -x * 1.1; u < x * 1.1; i++, u += step) {
        const [px, py] = c.point(u, v + (i % 2) * size * 0.05);
        if (i) ctx.lineTo(px, py);
        else ctx.moveTo(px, py);
      }
    }
    ctx.stroke();
  }
}

/** Soft folds running from the pegs to the hem. Call while clipped. */
function drawFolds(c: Cloth, random: Rand, shade: string, pegs: readonly number[]) {
  const { ctx, w, h } = c;
  ctx.fillStyle = shade;
  const count = Math.max(2, Math.round((w / h) * 2.6));
  for (let i = 0; i < count; i++) {
    const [shift, reach, wide] = [random(), random(), random()];
    const u = -w * 0.42 + ((i + 0.2 + shift * 0.6) / count) * w * 0.88;
    const peg = pegs.reduce((best, at) => (Math.abs(at - u) < Math.abs(best - u) ? at : best), pegs[0] ?? 0);
    const from = i % 2 ? 0.02 : 0.4 - reach * 0.25;
    const spread = w * (0.035 + wide * 0.03) + 0.004;
    const start = peg + (u - peg) * (from + 0.15);
    ctx.beginPath();
    c.moveTo(start, h * from);
    c.curveTo(u - spread * 0.2, h * 0.5, u - spread, h * 1.08);
    c.lineTo(u + spread, h * 1.08);
    c.curveTo(u + spread * 0.7, h * 0.55, start, h * from);
    ctx.closePath();
    ctx.fill();
  }
}

/** Collars, buttons, pockets and hems. Call while clipped. */
function drawTailoring(c: Cloth, kind: Kind, line: string, accent: string, size: number, random: Rand) {
  const { ctx, w, h } = c;
  const x = w / 2;
  const motif = random();
  const button = (u: number, v: number, color = line) => {
    const [px, py] = c.point(u, v);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(px, py, size * 0.014, 0, TAU);
    ctx.fill();
  };
  const stroke = (color: string, width: number, trace: () => void) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace();
    ctx.stroke();
  };
  const thin = size * 0.014;
  if (kind === 'tee' || kind === 'romper') {
    stroke(accent, size * 0.055, () => {
      c.moveTo(-x * 0.36, 0);
      c.curveTo(0, h * (kind === 'tee' ? 0.21 : 0.25), x * 0.36, 0);
    });
    for (const s of [-1, 1]) {
      stroke(accent, size * 0.05, () => {
        c.moveTo(s * x * 1.02, h * (kind === 'tee' ? 0.31 : 0.33));
        c.lineTo(s * x * (kind === 'tee' ? 0.8 : 0.76), h * (kind === 'tee' ? 0.475 : 0.51));
      });
      stroke(line, thin, () => {
        c.moveTo(s * x * 0.56, h * 0.05);
        c.lineTo(s * x * 0.57, h * 0.33);
      });
    }
    if (kind === 'romper') for (const u of [-0.12, 0, 0.12]) button(u * w, h * 0.93);
  } else if (kind === 'shirt') {
    stroke(line, thin, () => {
      c.moveTo(0, h * 0.1);
      c.lineTo(0, h);
      for (const s of [-1, 1]) {
        c.moveTo(s * x * 0.56, h * 0.06);
        c.lineTo(s * x * 0.545, h * 0.34);
      }
    });
    ctx.fillStyle = accent;
    for (const s of [-1, 1]) {
      ctx.beginPath();
      c.moveTo(s * x * 0.27, -h * 0.01);
      c.lineTo(0, h * 0.1);
      c.lineTo(s * x * 0.2, h * 0.17);
      c.lineTo(s * x * 0.36, h * 0.03);
      ctx.closePath();
      ctx.fill();
      stroke(accent, size * 0.05, () => {
        c.moveTo(s * x * 0.99, h * 0.76);
        c.lineTo(s * x * 0.72, h * 0.82);
      });
    }
    for (let i = 0; i < 4; i++) button(x * 0.07, h * (0.27 + i * 0.18));
    stroke(line, thin, () => {
      c.moveTo(x * 0.18, h * 0.36);
      c.lineTo(x * 0.42, h * 0.36);
      c.lineTo(x * 0.42, h * 0.5);
      c.lineTo(x * 0.3, h * 0.54);
      c.lineTo(x * 0.18, h * 0.5);
      c.lineTo(x * 0.18, h * 0.36);
    });
  } else if (kind === 'trousers' || kind === 'shorts') {
    const long = kind === 'trousers';
    stroke(accent, h * (long ? 0.09 : 0.2), () => {
      c.moveTo(-x, 0);
      c.lineTo(x, 0);
    });
    stroke(line, thin, () => {
      c.moveTo(0, h * (long ? 0.05 : 0.12));
      c.lineTo(x * 0.02, h * (long ? 0.33 : 0.62));
      for (const s of [-1, 1]) {
        c.moveTo(s * x * 0.45, h * (long ? 0.06 : 0.12));
        c.curveTo(s * x * 0.5, h * (long ? 0.17 : 0.34), s * x * 0.9, h * (long ? 0.19 : 0.38));
        if (long) {
          c.moveTo(s * x * 0.6, h * 0.24);
          c.lineTo(s * x * 0.6, h);
        }
      }
    });
    if (long && motif < 0.5) {
      stroke(accent, h * 0.09, () => {
        c.moveTo(-x, h * 0.98);
        c.lineTo(x, h * 0.98);
      });
    }
  } else if (kind === 'dress') {
    stroke(accent, h * 0.065, () => {
      c.moveTo(-x * 0.5, h * 0.42);
      c.lineTo(x * 0.5, h * 0.42);
    });
    stroke(accent, h * 0.05, () => {
      c.moveTo(-x * 1.02, h * 0.95);
      c.curveTo(0, h * 1.03, x * 1.02, h * 0.95);
    });
    stroke(line, thin, () => {
      for (const s of [-0.5, 0, 0.5]) {
        c.moveTo(s * x * 0.5, h * 0.48);
        c.lineTo(s * x * 0.9, h * 0.72);
      }
    });
  } else if (kind === 'skirt') {
    stroke(accent, h * 0.18, () => {
      c.moveTo(-x, 0);
      c.lineTo(x, 0);
    });
    stroke(line, thin, () => {
      for (let i = -3; i <= 3; i++) {
        c.moveTo((i / 4) * x * 0.58, h * 0.12);
        c.lineTo((i / 4) * x * 1.04, h * 1.02);
      }
    });
  } else {
    stroke(accent, size * 0.03, () => {
      c.moveTo(-x, h * 0.985);
      c.lineTo(x, h * 0.985);
    });
  }
}

function drawPeg(ctx: Ctx, x: number, y: number, size: number, color: string, gap: string, lean: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(lean);
  ctx.beginPath();
  ctx.roundRect(-size * 0.2, -size * 0.55, size * 0.4, size * 1.35, size * 0.12);
  ctx.strokeStyle = gap;
  ctx.lineWidth = size * 0.16;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.fillStyle = gap;
  ctx.fillRect(-size * 0.035, size * 0.12, size * 0.07, size * 0.7);
  ctx.fillRect(-size * 0.2, -size * 0.2, size * 0.4, size * 0.07);
  ctx.restore();
}

function drawBird(ctx: Ctx, x: number, y: number, size: number, side: number, color: string, detail: string, gap: string) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size * side, size);
  ctx.beginPath();
  ctx.moveTo(0.98, -0.72);
  ctx.lineTo(0.7, -0.86);
  ctx.bezierCurveTo(0.6, -1.12, 0.18, -1.12, 0.1, -0.78);
  ctx.bezierCurveTo(-0.1, -0.6, -0.4, -0.5, -0.62, -0.2);
  ctx.lineTo(-1.2, 0.34);
  ctx.lineTo(-0.88, 0.42);
  ctx.lineTo(-0.36, 0.02);
  ctx.bezierCurveTo(0.1, 0.14, 0.62, 0, 0.7, -0.62);
  ctx.closePath();
  ctx.strokeStyle = gap;
  ctx.lineWidth = 0.18;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.fillStyle = detail;
  ctx.beginPath();
  ctx.moveTo(0.2, -0.5);
  ctx.quadraticCurveTo(-0.1, -0.1, -0.66, 0);
  ctx.quadraticCurveTo(-0.4, -0.46, 0.2, -0.5);
  ctx.moveTo(0.52, -0.82);
  ctx.arc(0.45, -0.82, 0.075, 0, TAU);
  ctx.fill();
  ctx.restore();
}

// scheme-mode: semantic — bg sky and gaps, the darkest foreground for lines, all foreground colours for cloth
export const laundryLineBreeze: PatternGenerator = {
  name: 'laundry-line-breeze',
  displayName: 'Laundry Line Breeze',
  description:
    'Washing day: shirts, socks, dresses, trousers and big striped sheets pegged to sagging clotheslines and blown to one side by the same wind. Clothes, household, summer garden.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lineCount = getParam(options, paramDefs, 'lineCount');
    const breeze = getParam(options, paramDefs, 'breeze');
    const garmentMix = getParam(options, paramDefs, 'garmentMix');
    const granularity = getParam(options, paramDefs, 'granularity');

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const colors: Colors = { bg, ink, pool };
    const scene = forkRand(rand);
    const places = forkPlaces(rand);
    const side = scene() < 0.5 ? -1 : 1;
    const unit = Math.min(width, height) / granularity;
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;
    const pitch = 1.04 / lineCount;

    const drawGarment = (random: Rand, kind: Kind, x: number, room: number, line: (x: number) => number, previous: string) => {
      const [baseRoll, turnRoll, printRoll, phase, paleRoll, stretch] = Array.from({ length: 6 }, random);
      const [sw, sh] = SIZE[kind];
      const w = sw * room * (kind === 'sheet' ? 0.9 + stretch * 0.35 : 1);
      const h = sh * room * (0.94 + stretch * 0.1);
      const options = colors.pool.length > 1 ? withoutColor(colors.pool, previous) : colors.pool;
      const pale = previous !== bg && paleRoll < (colors.pool.length > 1 ? 0.12 : 0.45);
      const base = pale ? bg : pick(options, baseRoll);
      const rest = withoutColor([...colors.pool, bg], base);
      const start = Math.floor(turnRoll * rest.length);
      const turned = [...rest.slice(start), ...rest.slice(0, start)];
      const accent = contrastingColor(base, turned, 1.7);
      const second = contrastingColor(base, [...withoutColor(turned, accent), accent], 1.5);
      const seam = contrastingColor(base, [bg, ink], 1.8);
      const pegs =
        kind === 'sheet' ? [-0.47, -0.16, 0.16, 0.47].map((p) => p * w)
        : kind === 'socks' ? [-0.25 * w, 0.25 * w]
        : kind === 'dress' ? [-0.17 * w, 0.17 * w]
        : kind === 'tee' || kind === 'romper' ? [-0.23 * w, 0.23 * w]
        : kind === 'shirt' ? [-0.24 * w, 0.24 * w]
        : [-0.36 * w, 0.36 * w];
      const light = kind === 'trousers' ? 0.62 : kind === 'towel' ? 0.7 : kind === 'sheet' ? 0.78 : kind === 'socks' ? 0.85 : 0.8;
      const y0 = line(x);
      const cloth = new Cloth(ctx, w, h, (u) => line(x + u) - y0, { side, force: breeze, phase: phase * TAU, light }, pegs);
      const printed = kind === 'trousers' ? printRoll < 0.3 : printRoll < 0.8;
      const printPick = 1 + Math.floor(random() * 7);
      // A plain sheet in the sky's own colour would look like a hole.
      const print = printed || (pale && kind === 'sheet') ? printPick : 0;
      const foldShade = colors.pool.length > 1 && base !== bg ? lerpColor(base, contrastRatio(base, '#000000') > 6 ? ink : bg, 0.22) : '';

      ctx.save();
      ctx.translate(x, y0);
      ctx.lineJoin = 'round';
      const shapes = kind === 'socks' ? [-0.25 * w, 0.25 * w].map((u) => () => traceSock(cloth, u, side)) : [() => traceOutline(cloth, kind)];
      for (const trace of shapes) {
        trace();
        ctx.strokeStyle = bg;
        ctx.lineWidth = 0.02;
        ctx.stroke();
        ctx.fillStyle = base;
        ctx.fill();
        ctx.save();
        ctx.clip();
        if (kind === 'socks') {
          const s = w * 0.2;
          const u0 = trace === shapes[0] ? -0.25 * w : 0.25 * w;
          drawPrint(cloth, [1, 1, 3, 7, 0][Math.floor(printRoll * 5)], second, accent, room * 0.72);
          ctx.fillStyle = accent;
          ctx.strokeStyle = accent;
          ctx.lineWidth = h * 0.18;
          ctx.beginPath();
          cloth.moveTo(u0 - s * 1.4, h * 0.04);
          cloth.lineTo(u0 + s * 1.4, h * 0.04);
          ctx.stroke();
          for (const [u, v, r] of [[u0 - side * s * 0.75, h * 0.8, s * 0.85], [u0 + side * s * 2.6, h * 0.9, s * 0.95]] as const) {
            ctx.beginPath();
            ctx.arc(...cloth.point(u, v), r, 0, TAU);
            ctx.fill();
          }
        } else {
          drawPrint(cloth, print, second, accent, room);
          if (foldShade) {
            ctx.globalAlpha = 0.75;
            drawFolds(cloth, forkRand(random), foldShade, pegs);
            ctx.globalAlpha = 1;
          }
          drawTailoring(cloth, kind, seam, accent, room, random);
        }
        ctx.restore();
        if (base === bg || accent === bg || second === bg) {
          trace();
          ctx.strokeStyle = base === bg ? ink : base;
          ctx.lineWidth = 0.007;
          ctx.stroke();
        }
      }
      ctx.restore();
      return { base, pegs: pegs.map((u) => x + u) };
    };

    const drawLine = (row: number, y0: number, room: number) => {
      const own = places(row, 0);
      const [phase, sagRoll, startRoll] = [own(), own(), own()];
      const span = 1.5 + own() * 0.7;
      const post = (i: number) => {
        const random = places(row, i, 1);
        return { x: (i + phase + (random() - 0.5) * 0.25) * span, y: (random() - 0.5) * room * 0.16 };
      };
      const sag = room * (0.16 + sagRoll * 0.1);
      const line = (x: number) => {
        let i = Math.floor(x / span - phase);
        if (post(i).x > x) i--;
        else if (post(i + 1).x <= x) i++;
        const [a, b] = [post(i), post(i + 1)];
        const t = (x - a.x) / (b.x - a.x);
        return y0 + a.y + (b.y - a.y) * t + 4 * sag * t * (1 - t);
      };
      const margin = room * 1.4;
      const pegs: number[] = [];
      const birds: { x: number; random: Rand }[] = [];
      const hang: (() => void)[] = [];
      for (const direction of [1, -1]) {
        let x = (startRoll - 0.5) * room * 0.6 + (direction > 0 ? 0 : -room * 0.05);
        let previous: Kind | '' = '';
        let color = '';
        for (let i = 1; Math.abs(x) < reachX + margin && i < 4000; i++) {
          const random = places(row, direction * i, 2);
          const [mixRoll, kindRoll, gapRoll, birdRoll] = [random(), random(), random(), random()];
          const linen = mixRoll > 0.15 + garmentMix * 0.68;
          let kind = pick(linen ? LINEN : CLOTHES, kindRoll);
          if (kind === previous) kind = linen ? (kind === 'sheet' ? 'towel' : 'sheet') : kind === 'socks' ? 'tee' : 'socks';
          previous = kind;
          const w = SIZE[kind][0] * room * (kind === 'sheet' ? 1.1 : 1);
          const at = x + direction * (w / 2);
          const garment = forkRand(random);
          if (Math.abs(at) < reachX + margin) {
            hang.push(() => {
              const drawn = drawGarment(garment, kind, at, room, line, color);
              color = drawn.base;
              pegs.push(...drawn.pegs);
            });
          }
          const bird = birdRoll < 0.13;
          const gap = room * (bird ? 0.34 : 0.045 + gapRoll * 0.05);
          if (bird) birds.push({ x: x + direction * (w + gap * 0.5), random });
          x += direction * (w + gap);
        }
      }
      for (const draw of hang) draw();
      ctx.lineJoin = 'round';
      ctx.beginPath();
      const steps = Math.ceil((reachX * 2 + 0.2) / 0.03);
      for (let i = 0; i <= steps; i++) ctx.lineTo(-reachX - 0.1 + i * 0.03, line(-reachX - 0.1 + i * 0.03));
      ctx.strokeStyle = bg;
      ctx.lineWidth = 0.019;
      ctx.stroke();
      ctx.strokeStyle = ink;
      ctx.lineWidth = 0.0085;
      ctx.stroke();
      for (const x of pegs) {
        const slope = Math.atan2(line(x + 0.01) - line(x - 0.01), 0.02);
        drawPeg(ctx, x, line(x), room * 0.075, contrastingColor(bg, [ink], 1), bg, slope * 0.6);
      }
      for (const { x, random } of birds) {
        const color = pick(pool, random());
        drawBird(ctx, x, line(x) - room * 0.005, room * 0.105, random() < 0.5 ? -1 : 1, color, contrastingColor(color, [bg, ink], 1.6), bg);
      }
    };

    // Rows of different height, stacked away from the middle one.
    const room = (row: number) => pitch * (row === 0 ? 1.12 : pick([0.82, 1, 1.16], places(row, 0, 3)()));
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const top0 = -room(0) * (0.52 + (scene() - 0.5) * 0.2);
    for (let row = 0, y = top0; y < reachY + 0.1 && row < 400; row++) {
      drawLine(row, y, room(row));
      y += room(row);
    }
    for (let row = -1, y = top0 - room(-1); y > -reachY - room(row) * 1.4 && row > -400; row--) {
      drawLine(row, y, room(row));
      y -= room(row - 1);
    }
    ctx.restore();
  },
};
