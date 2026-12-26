import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, hasWarmth, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lineSpacing', label: 'Line Spacing', min: 0, max: 1, step: 0.05, defaultValue: 0.4 },
  { type: 'slider', key: 'travellers', label: 'Travellers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'sun', label: 'Sun', min: 0.6, max: 1.4, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const span = (count: number) => Array.from({ length: count }, (_, i) => i);
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per grown person, who is `share` of the picture's short side high. People
 * shrink more slowly than the granularity grows and hardly below `smallest` pixels.
 * The backing scale is taken out here, so the oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.72, smallest));
}

/** Colours of one figure, picked against the field it stands in */
interface Tones {
  coat: string;
  low: string;
  trim: string;
  skin: string;
  hair: string;
  /** For lines and shoes */
  ink: string;
  line: string;
  /** The field on the other side of the line, and what shows on it */
  under: string;
  underInk: string;
}

class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly t: Tones,
    readonly pixel: number,
  ) {}
  shape(color: string, points: readonly Dot[]) {
    const { ctx } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const [i, [x, y]] of points.entries()) if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
    ctx.fill();
  }
  /** Smooth closed shape */
  soft(color: string, points: readonly Dot[]) {
    const { ctx } = this;
    const n = points.length;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (const i of span(n)) {
      const [a, b, c, d] = [-1, 0, 1, 2].map((k) => points[wrapIndex(i + k, n)]);
      ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
    }
    ctx.fill();
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx) {
    const { ctx } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
    ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number) {
    this.ctx.fillStyle = color;
    this.ctx.fillRect(x, y, w, h);
  }
  line(color: string, points: readonly Dot[], width: number, cap: CanvasLineCap = 'round') {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 1 / this.pixel);
    ctx.lineCap = cap;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const [x, y] of points) ctx.lineTo(x, y);
    ctx.stroke();
  }
  ring(color: string, x: number, y: number, r: number, width: number, from = 0, to = TAU) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 1 / this.pixel);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(x, y, r, from, to);
    ctx.stroke();
  }
}

interface Pose {
  /** Shoulder and hip. The head follows the back. */
  neck?: Dot;
  hip?: Dot;
  feet?: readonly [Dot, Dot];
  hands: readonly [Dot, Dot];
  hat?: 'bowler' | 'cloche' | 'cap' | 'brim' | 'bun' | 'bob';
  wear?: 'coat' | 'suit' | 'skirt';
  /** Which way the knees go, 1 is forward */
  knee?: number;
  nod?: number;
  size?: number;
}

/** Where a limb bends so that both of its parts keep their length */
function bend(from: Dot, to: Dot, part: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const long = Math.hypot(dx, dy) || 0.001;
  const out = Math.sqrt(Math.max(0, part * part - (long * long) / 4)) * side;
  return [(from[0] + to[0]) / 2 - (dy / long) * out, (from[1] + to[1]) / 2 + (dx / long) * out];
}

/** A person who looks along the x axis and stands on y = 0, one unit tall */
function person(p: Pen, { neck = [0, -0.79], hip = [0, -0.46], feet = [[-0.13, 0], [0.13, 0]], hands, hat = 'bowler', wear = 'suit', knee = 1, nod = 0 }: Pose) {
  const { t } = p;
  const arm = (hand: Dot, front: boolean) => {
    const from: Dot = [neck[0] + (front ? 0.02 : -0.03), neck[1] + 0.05];
    const joint = bend(from, hand, 0.165, 1);
    p.line(front ? t.coat : lerpColor(t.coat, t.ink, 0.35), [from, joint, hand], 0.062);
    p.disc(t.skin, hand[0], hand[1], 0.032);
    p.line(t.skin, [hand, [hand[0] + 0.025, hand[1] - 0.035]], 0.018);
  };
  arm(hands[0], false);
  for (const i of [0, 1]) {
    const foot = feet[i];
    const ankle: Dot = [foot[0], foot[1] - 0.035];
    const from: Dot = [hip[0] + (i ? 0.02 : -0.02), hip[1]];
    const joint = bend(from, ankle, 0.225, -knee);
    if (wear === 'suit') p.line(i ? t.low : lerpColor(t.low, t.ink, 0.35), [from, joint, ankle], 0.076);
    else p.line(t.skin, [from, joint, ankle], 0.05);
    p.shape(t.ink, [[foot[0] - 0.04, foot[1]], [foot[0] - 0.035, foot[1] - 0.045], [foot[0] + 0.03, foot[1] - 0.045], [foot[0] + 0.1, foot[1] - 0.012], [foot[0] + 0.1, foot[1]]]);
  }
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const long = Math.hypot(ux, uy) || 1;
  const at = (down: number, side: number): Dot => [neck[0] + ux * down - (uy / long) * -side, neck[1] + uy * down - (ux / long) * side];
  const hem = wear === 'coat' ? 1.75 : 1.2;
  if (wear === 'skirt') {
    p.shape(t.low, [at(0.7, -0.07), at(0.7, 0.07), [hip[0] + 0.17, hip[1] + 0.24], [hip[0] - 0.17, hip[1] + 0.24]]);
    p.shape(t.coat, [at(0, -0.075), at(0, 0.07), at(0.2, 0.09), at(0.95, 0.075), at(0.95, -0.08), at(0.2, -0.095)]);
  } else {
    const [a, b] = wear === 'coat' ? [[hip[0] - 0.15, hip[1] + (hem - 1) * 0.33] as Dot, [hip[0] + 0.14, hip[1] + (hem - 1) * 0.33] as Dot] : [at(hem, -0.09), at(hem, 0.085)];
    p.shape(t.coat, [at(0, -0.075), at(0, 0.07), at(0.2, 0.095), at(0.85, 0.07), b, a, at(0.85, -0.075), at(0.2, -0.1)]);
  }
  // One stripe of the second colour: a scarf or a belt
  if (wear === 'coat') p.line(t.trim, [at(0.8, -0.08), at(0.8, 0.075)], 0.04, 'butt');
  p.line(t.trim, [at(-0.02, -0.045), at(-0.02, 0.06)], 0.05);
  const lean = Math.atan2(ux, uy) * -0.6 + nod;
  p.ctx.save();
  p.ctx.translate(neck[0] + Math.sin(lean) * 0.12, neck[1] - Math.cos(lean) * 0.12);
  p.ctx.rotate(lean);
  p.ctx.scale(0.078, 0.078);
  const h = new Pen(p.ctx, t, p.pixel * 0.078);
  h.box(t.skin, -0.42, 0.4, 0.8, 0.9);
  h.soft(t.skin, [[-0.9, -0.1], [-0.6, -0.85], [0.2, -1.0], [0.74, -0.6], [0.84, -0.12], [1.12, 0.2], [0.82, 0.34], [0.78, 0.7], [0.3, 1.0], [-0.5, 0.7]]);
  h.soft(t.hair, hat === 'bob' ? [[0.6, -0.7], [-0.1, -0.4], [-0.1, 0.7], [-0.9, 0.9], [-1.2, 0], [-0.8, -1.0], [0.2, -1.2]] : [[0.5, -0.72], [-0.1, -0.5], [-0.24, 0.3], [-0.8, 0.5], [-1.04, -0.3], [-0.6, -1.0], [0.2, -1.16]]);
  if (h.pixel > 5.5) h.line(t.ink, [[0.4, -0.05], [0.66, -0.05]], 0.15);
  if (hat === 'bun') h.disc(t.hair, -0.9, -0.95, 0.42);
  if (hat === 'bowler') {
    h.soft(t.ink, [[-0.82, -0.5], [-0.72, -1.3], [0, -1.58], [0.66, -1.3], [0.8, -0.5]]);
    h.line(t.ink, [[-1.15, -0.52], [1.2, -0.52]], 0.24);
    h.line(t.trim, [[-0.76, -0.78], [0.74, -0.78]], 0.24, 'butt');
  } else if (hat === 'cloche') h.soft(t.trim, [[-1.1, 0.2], [-0.95, -0.9], [0, -1.3], [0.7, -0.9], [0.95, -0.35], [0, -0.4]]);
  else if (hat === 'cap') {
    h.soft(t.trim, [[-0.95, -0.45], [-0.8, -1.15], [0.2, -1.25], [0.8, -0.7], [0.7, -0.5]]);
    h.line(t.trim, [[0.4, -0.55], [1.25, -0.45]], 0.2);
  } else if (hat === 'brim') {
    h.soft(t.low, [[-0.7, -0.6], [-0.5, -1.35], [0.4, -1.35], [0.7, -0.6]]);
    h.line(t.low, [[-1.6, -0.45], [0, -0.62], [1.6, -0.5]], 0.24);
  }
  p.ctx.restore();
  arm(hands[1], true);
}

const suitcase = (p: Pen, x: number, y: number, w = 0.24, h = 0.17) => {
  p.line(p.t.ink, [[x - 0.045, y + 0.05], [x, y], [x + 0.045, y + 0.05]], 0.022);
  p.box(p.t.trim, x - w / 2, y + 0.045, w, h);
  p.box(p.t.ink, x - w / 2 + 0.03, y + 0.045, 0.025, h);
  p.box(p.t.ink, x + w / 2 - 0.055, y + 0.045, 0.025, h);
};
const umbrella = (p: Pen, x: number, y: number, r: number, color: string) => {
  p.line(p.t.ink, [[x, y], [x, y - r * 0.9]], 0.02);
  p.ctx.fillStyle = color;
  p.ctx.beginPath();
  p.ctx.arc(x, y - r * 0.5, r, Math.PI, TAU);
  for (const k of [0, 1, 2]) p.ctx.quadraticCurveTo(x + r - (r * 2 * (k + 0.5)) / 3, y - r * 0.68, x + r - (r * 2 * (k + 1)) / 3, y - r * 0.5);
  p.ctx.fill();
};
const wheel = (p: Pen, x: number, r: number) => {
  p.ring(p.t.ink, x, -r, r - 0.012, 0.028);
  for (const k of span(4)) p.line(p.t.ink, [[x + Math.cos((k * Math.PI) / 4) * r * 0.9, -r + Math.sin((k * Math.PI) / 4) * r * 0.9], [x - Math.cos((k * Math.PI) / 4) * r * 0.9, -r - Math.sin((k * Math.PI) / 4) * r * 0.9]], 0.008);
};

interface Act {
  /** Needs the other side of the line as well */
  through?: boolean;
  wide?: number;
  draw: (p: Pen) => void;
}
const ACTS: Record<string, Act> = {
  walk: { draw: (p) => {
    suitcase(p, -0.17, -0.4);
    person(p, { hands: [[-0.17, -0.42], [0.17, -0.52]], feet: [[-0.19, 0], [0.16, 0]] });
  } },
  /** Hangs up a coat, on the only thing there is */
  coat: { through: true, draw: (p) => {
    const { t } = p;
    person(p, { neck: [0.17, -0.44], hip: [-0.1, -0.26], feet: [[-0.24, 0], [0.02, 0]], hands: [[0.3, -0.12], [0.35, -0.08]], hat: 'bun', nod: 0.5 });
    p.ring(t.underInk, 0.36, 0.0, 0.055, 0.022, -Math.PI, 0.3 * Math.PI);
    p.line(t.underInk, [[0.36, 0.06], [0.36, 0.13], [0.2, 0.2], [0.52, 0.2], [0.36, 0.13]], 0.02);
    p.shape(t.trim, [[0.31, 0.14], [0.41, 0.14], [0.55, 0.21], [0.62, 0.54], [0.54, 0.56], [0.5, 0.4], [0.52, 0.76], [0.2, 0.76], [0.22, 0.4], [0.18, 0.56], [0.1, 0.54], [0.17, 0.21]]);
    p.line(t.under, [[0.36, 0.2], [0.36, 0.76]], 0.016);
    for (const y of [0.34, 0.46, 0.58]) p.disc(t.under, 0.4, y, 0.014);
  } },
  /** Sweeps the horizon. Somebody has to. */
  sweep: { wide: 0.3, draw: (p) => {
    const { t } = p;
    p.line(t.ink, [[-0.02, -0.72], [0.45, -0.08]], 0.026);
    p.shape(t.trim, [[0.36, -0.13], [0.44, -0.19], [0.62, 0], [0.38, 0]]);
    person(p, { hands: [[0.08, -0.58], [0.24, -0.36]], feet: [[-0.15, 0], [0.12, 0]], neck: [0.05, -0.78], hat: 'cap', wear: 'coat', nod: 0.2 });
    for (const [x, y, r] of [[0.73, -0.03, 0.03], [0.8, -0.05, 0.022], [0.78, -0.11, 0.016], [0.87, -0.02, 0.018]]) p.disc(t.coat, x, y, r);
  } },
  /** The dog lies over it, half here and half there */
  dog: { through: true, draw: (p) => {
    const { t } = p;
    // Paws and one ear are already on the other side
    for (const [x, y] of [[-0.34, 0.2], [-0.22, 0.25], [0.22, 0.24], [0.33, 0.19]]) p.line(t.trim, [[x, -0.05], [x + 0.02, y]], 0.085);
    p.line(t.trim, [[-0.46, -0.08], [-0.6, 0.02], [-0.6, 0.16]], 0.04);
    p.soft(t.trim, [[-0.48, 0.02], [-0.44, -0.16], [-0.1, -0.21], [0.3, -0.2], [0.44, -0.08], [0.4, 0.03]]);
    p.soft(t.trim, [[0.3, -0.16], [0.42, -0.32], [0.56, -0.3], [0.64, -0.18], [0.82, -0.12], [0.82, -0.03], [0.6, 0.0], [0.4, 0.0]]);
    p.soft(t.ink, [[0.38, -0.28], [0.48, -0.26], [0.5, 0.0], [0.42, 0.14], [0.34, 0.04]]);
    p.disc(t.ink, 0.83, -0.1, 0.03);
    p.line(t.ink, [[0.56, -0.19], [0.62, -0.18]], 0.016);
  } },
  rain: { draw: (p) => {
    umbrella(p, 0.16, -0.76, 0.34, p.t.trim);
    person(p, { hands: [[-0.14, -0.48], [0.16, -0.74]], feet: [[-0.12, 0], [0.1, 0]], wear: 'coat', hat: 'bob' });
  } },
  /** Late since Tuesday */
  late: { wide: 0.2, draw: (p) => {
    person(p, { neck: [0.13, -0.74], hip: [-0.02, -0.46], hands: [[-0.2, -0.62], [0.42, -0.7]], feet: [[-0.38, -0.2], [0.28, 0]], hat: 'bob' });
    p.line(p.t.trim, [[0.08, -0.78], [-0.1, -0.83], [-0.22, -0.77], [-0.34, -0.84]], 0.045);
    suitcase(p, 0.45, -0.72, 0.22, 0.15);
    p.box(p.t.low, -0.5, -0.5, 0.09, 0.11);
    p.box(p.t.low, -0.66, -0.36, 0.08, 0.1);
  } },
  /** Sits on the edge of the world and reads */
  reader: { through: true, draw: (p) => {
    const { t } = p;
    for (const [x, y] of [[0.2, 0.3], [0.31, 0.24]] as const) {
      p.line(t.low, [[-0.05, -0.05], [x - 0.02, -0.06], [x, y]], 0.08);
      p.shape(t.underInk, [[x - 0.04, y], [x + 0.03, y], [x + 0.11, y + 0.05], [x - 0.04, y + 0.055]]);
    }
    p.ctx.save();
    p.ctx.translate(0, 0.42);
    const { ctx } = p;
    ctx.beginPath();
    ctx.rect(-1, -2, 2, 1.56);
    ctx.clip();
    person(p, { hands: [[0.24, -0.72], [0.26, -0.62]], hat: 'brim', nod: 0.1 });
    ctx.restore();
    p.shape(t.trim, [[0.18, -0.46], [0.3, -0.42], [0.42, -0.5], [0.42, -0.18], [0.3, -0.1], [0.18, -0.14]]);
    p.line(t.ink, [[0.3, -0.42], [0.3, -0.1]], 0.012);
    for (const y of [-0.34, -0.28, -0.22]) p.line(t.ink, [[0.33, y - 0.01], [0.39, y - 0.045]], 0.01);
  } },
  cycle: { wide: 0.35, draw: (p) => {
    const { t } = p;
    wheel(p, -0.32, 0.19);
    wheel(p, 0.36, 0.19);
    p.line(t.trim, [[-0.32, -0.19], [-0.12, -0.46], [0.24, -0.46], [0.02, -0.18], [-0.12, -0.46]], 0.03);
    p.line(t.trim, [[0.36, -0.19], [0.23, -0.52], [0.3, -0.58]], 0.03);
    p.line(t.trim, [[-0.32, -0.19], [0.02, -0.18]], 0.03);
    person(p, { neck: [0.04, -0.86], hip: [-0.13, -0.56], feet: [[-0.04, -0.1], [0.06, -0.24]], hands: [[0.3, -0.6], [0.32, -0.58]], hat: 'bowler' });
  } },
  /** Holds a small hand, and the small hand balances */
  child: { wide: 0.4, draw: (p) => {
    person(p, { hands: [[-0.16, -0.5], [0.24, -0.46]], feet: [[-0.13, 0], [0.1, 0]], wear: 'skirt', hat: 'cloche' });
    p.ctx.save();
    p.ctx.translate(0.5, 0);
    p.ctx.scale(0.6, 0.6);
    const { t } = p;
    person(new Pen(p.ctx, { ...t, coat: t.trim, low: t.ink, trim: t.low }, p.pixel * 0.6), { hands: [[-0.38, -0.78], [0.36, -0.86]], feet: [[-0.02, 0], [0.28, -0.22]], hat: 'bob', nod: -0.1 });
    p.ctx.restore();
  } },
  /** Has checked the time twice in this picture */
  wait: { draw: (p) => {
    p.box(p.t.trim, -0.42, -0.36, 0.26, 0.36);
    p.box(p.t.ink, -0.42, -0.27, 0.26, 0.025);
    p.line(p.t.ink, [[-0.33, -0.36], [-0.33, -0.42], [-0.25, -0.42], [-0.25, -0.36]], 0.02);
    person(p, { hands: [[-0.2, -0.43], [0.2, -0.72]], feet: [[-0.06, 0], [0.09, 0]], wear: 'coat', hat: 'bowler', nod: 0.24 });
    p.ring(p.t.trim, 0.17, -0.69, 0.03, 0.02);
  } },
  cello: { draw: (p) => {
    const { t } = p;
    p.ctx.save();
    p.ctx.translate(-0.17, -0.5);
    p.ctx.rotate(-0.14);
    p.soft(t.trim, [[-0.07, -0.56], [0.05, -0.56], [0.07, -0.3], [0.18, -0.16], [0.13, 0.0], [0.22, 0.2], [0.08, 0.36], [-0.1, 0.36], [-0.24, 0.2], [-0.15, 0.0], [-0.2, -0.16], [-0.09, -0.3]]);
    p.ctx.restore();
    person(p, { neck: [0.1, -0.76], hip: [0.03, -0.46], hands: [[0.24, -0.56], [0.2, -0.62]], feet: [[-0.14, 0], [0.18, 0]], hat: 'bun', nod: 0.1 });
    p.line(t.ink, [[0.05, -0.72], [0.12, -0.55]], 0.026);
  } },
  cane: { wide: 0.2, draw: (p) => {
    const { t } = p;
    p.box(t.trim, -0.5, -0.4, 0.2, 0.32);
    p.line(t.ink, [[-0.16, -0.5], [-0.3, -0.44], [-0.34, -0.06]], 0.022);
    p.disc(t.ink, -0.42, -0.045, 0.045);
    p.line(t.ink, [[0.24, -0.46], [0.27, 0]], 0.024);
    person(p, { neck: [0.12, -0.7], hip: [-0.03, -0.42], hands: [[-0.16, -0.5], [0.24, -0.48]], feet: [[-0.1, 0], [0.08, 0]], hat: 'cloche', wear: 'coat', nod: 0.2 });
  } },
  roll: { wide: 0.2, draw: (p) => {
    const { t } = p;
    p.line(t.ink, [[-0.2, -0.62], [-0.16, -0.3], [0.14, -0.3], [0.22, -0.07], [0.32, -0.06]], 0.03);
    person(p, { neck: [-0.08, -0.66], hip: [-0.1, -0.34], feet: [[0.24, -0.06], [0.28, -0.06]], hands: [[-0.02, -0.38], [0.08, -0.36]], hat: 'cap', knee: 1 });
    wheel(p, -0.08, 0.22);
    p.disc(t.ink, 0.2, -0.05, 0.045);
  } },
};
const OVER = ['walk', 'coat', 'child', 'sweep', 'rain', 'dog', 'wait', 'cycle', 'reader', 'late', 'cello', 'cane', 'roll'] as const;
const BELOW = ['walk', 'rain', 'cycle', 'wait', 'cane', 'late', 'child', 'cello', 'roll', 'sweep'] as const;

// scheme-mode: semantic — bg and foregrounds as wide flat fields, the darkest and the lightest colour for lines and figures
export const horizonLineCommuters: PatternGenerator = {
  name: 'horizon-line-commuters',
  displayName: 'Horizon Line Commuters',
  description:
    'One straight horizon after another and those who use it: small people walk along with their bags, one hangs a coat on the line, one sweeps it, a dog lies over it, some walk below with their heads down, and the red sun has a ticket.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lineSpacing = getParam(options, paramDefs, 'lineSpacing');
    const travellers = getParam(options, paramDefs, 'travellers');
    const sunSize = getParam(options, paramDefs, 'sun');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.155, 38);

    const all = [bg, ...fgColors].filter((color, i, list) => list.indexOf(color) === i).sort((a, b) => lightness(b) - lightness(a));
    let [light, dark] = [all[0], all[all.length - 1]];
    if (contrastRatio(light, dark) < 6) [light, dark] = [lerpColor(light, '#ffffff', 0.75), lerpColor(dark, '#000000', 0.75)];
    const hues = all.filter((color) => contrastRatio(color, light) > 1.25 && contrastRatio(color, dark) > 1.25);
    while (hues.length < 3) hues.push(lerpColor(hues[0] ?? light, hues.length % 2 ? light : dark, hues.length % 2 ? 0.45 : 0.4));
    const redness = (color: string) => {
      const [r, g, b] = hexToRgb(color);
      return r - g * 0.7 - b * 0.7;
    };
    const red = [...hues].sort((a, b) => redness(b) - redness(a))[0];
    const [slideX, slideY, hueRoll, actRoll, sunRoll, ...gaps] = rolls(forkRand(rand), 13);
    const calm = hues.filter((color) => color !== red);
    const hue = (i: number) => calm[wrapIndex(i + Math.floor(hueRoll * calm.length), calm.length)];
    const pale = (color: string, by: number) => lerpColor(color, light, by);
    const late = lightness(bg) < contrastRatio(bg, '#ffffff');
    const FIELDS = late ? [dark, lerpColor(hue(0), dark, 0.45), light, hue(1), dark, pale(hue(2), 0.45), lerpColor(hue(1), dark, 0.55), hue(0)] : [light, hue(0), pale(hue(1), 0.6), dark, light, pale(hue(2), 0.35), light, hue(1)];
    const skins = hasWarmth([bg, ...fgColors]) ? ['#f0c9a8', '#8d5a3b', '#d9a577', '#5f3a28', '#b87b52', '#75472f'] : [0.12, 0.62, 0.3, 0.78, 0.44, 0.7].map((t) => lerpColor(light, dark, t));

    const placeAt = forkPlaces(rand);
    ctx.fillStyle = light;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Uneven distances between the lines, the same eight again and again
    const gapsOf = gaps.map((roll, i) => 2.3 + (i % 3 === 1 ? 0.25 : roll * 0.6 + 0.1) * lineSpacing * 2.4);
    const round = gapsOf.reduce((sum, gap) => sum + gap, 0);
    const yOf = (row: number) => {
      const k = wrapIndex(row, 8);
      return Math.floor(row / 8) * round + gapsOf.slice(0, k).reduce((sum, gap) => sum + gap, 0) + (slideY - 0.5) * 1.6 + 1.2;
    };
    const rows: number[] = [];
    for (let row = Math.floor((-halfY / round) * 8) - 9; yOf(row - 1) < halfY + 1; row++) if (yOf(row) > -halfY - 1.2) rows.push(row);
    const field = (row: number) => FIELDS[wrapIndex(row, 8)];
    const wide = halfX + 2;
    for (const row of rows) {
      const [top, y] = [yOf(row - 1), yOf(row)];
      ctx.fillStyle = field(row);
      ctx.fillRect(-wide, top, wide * 2, y - top + 0.02);
    }

    const tones = (row: number, own: readonly number[], side: number): Tones => {
      const [here, there] = side < 0 ? [field(row), field(row + 1)] : [field(row + 1), field(row)];
      const ink = contrastRatio(here, dark) > contrastRatio(here, light) ? dark : light;
      const seen = (list: readonly string[], least: number) => list.filter((color) => contrastRatio(color, here) >= least);
      const coats = seen([dark, light, red, ...calm], 2.4);
      const coat = coats[Math.floor(own[0] * coats.length)] ?? ink;
      const lows = seen([dark, light, ...calm], 1.9).filter((color) => color !== coat);
      const low = lows[Math.floor(own[1] * lows.length)] ?? lerpColor(ink, here, 0.3);
      const both = [red, ...calm, light, dark].filter((color) => contrastRatio(color, here) >= 1.7 && contrastRatio(color, there) >= 1.5 && color !== coat && color !== low);
      const trim = both[Math.floor(own[2] * Math.min(3, both.length))] ?? (coat === ink ? lerpColor(ink, here, 0.45) : ink);
      const faces = skins.filter((color) => contrastRatio(color, here) >= 1.35);
      const skin = faces[Math.floor(own[3] * faces.length)] ?? lerpColor(ink, here, 0.35);
      const hair = [dark, lerpColor(skin, dark, 0.7), light].find((color) => contrastRatio(color, here) > 1.7 && contrastRatio(color, skin) > 1.6) ?? ink;
      return { coat, low, trim, skin, hair, ink, line: ink, under: there, underInk: contrastRatio(there, dark) > contrastRatio(there, light) ? dark : light };
    };

    // The sun is on the line that runs nearest to the middle, and on every second one from there
    const middle = span(17).map((i) => i - 8).reduce((best, row) => (Math.abs(yOf(row) - 0.4) < Math.abs(yOf(best) - 0.4) ? row : best), 0);
    const SLOT = 1.42;
    const TURN = OVER.length;
    for (const row of rows) {
      const y = yOf(row);
      const line = Math.min(contrastRatio(field(row), dark), contrastRatio(field(row + 1), dark)) >= Math.min(contrastRatio(field(row), light), contrastRatio(field(row + 1), light)) ? dark : light;
      const shift = (slideX - 0.5) * SLOT + wrapIndex(row, 5) * 0.53;
      const slots = span(Math.ceil((halfX * 2) / SLOT) + 6).map((i) => i + Math.floor((-halfX - shift) / SLOT) - 2);
      // A large disc on every line, but never two above each other
      const isSun = wrapIndex(row - middle, 2) === 0;
      const first = Math.round(((sunRoll - 0.5) * 6 + (row - middle) * 5.3 - shift) / SLOT);
      const sunSlot = (k: number) => wrapIndex(k - first, TURN);
      const actOf = (k: number) => OVER[wrapIndex(k + row * 5 + Math.floor(actRoll * TURN), TURN)];
      for (const k of slots) if (sunSlot(k) === 0) {
        const x = shift + k * SLOT;
        const here = isSun ? field(row) : field(row + 1);
        const r = (isSun ? 0.98 : 0.72) * sunSize;
        const color = isSun ? (contrastRatio(red, here) > 1.35 ? red : contrastRatio(here, light) > 1.4 ? light : dark) : contrastRatio(light, here) > 1.3 ? light : hue(0);
        ctx.save();
        ctx.beginPath();
        ctx.rect(x - 3, isSun ? y - 4 : y, 6, 4);
        ctx.clip();
        ctx.fillStyle = color;
        ctx.beginPath();
        // The sun has come up nearly whole, the moon hangs below the line
        ctx.arc(x, y + (isSun ? -r * 0.72 : r * 0.5), r, 0, TAU);
        ctx.fill();
        if (isSun) {
          const face = new Pen(ctx, tones(row, [0, 0, 0, 0], -1), unit);
          const ink = contrastRatio(color, dark) > contrastRatio(color, light) ? dark : light;
          for (const s of [-1, 1]) face.ring(ink, x + s * r * 0.3, y - r * 0.92, r * 0.09, 0.024, 0.15, Math.PI - 0.15);
          face.ring(ink, x, y - r * 0.72, r * 0.12, 0.024, 0.3, Math.PI - 0.3);
          // It has a ticket, and it is valid
          const hand: Dot = [x + r * 1.26, y - r * 0.98];
          face.line(color, [[x + r * 0.9, y - r * 0.7], [x + r * 1.12, y - r * 0.68], hand], 0.07);
          ctx.translate(hand[0] + 0.06, hand[1] - 0.09);
          ctx.rotate(0.24);
          const paper = contrastRatio(light, here) > 1.35 ? light : dark;
          face.box(paper, -0.15, -0.1, 0.34, 0.2);
          face.disc(here, 0.19, 0, 0.034);
          face.disc(here, -0.15, 0, 0.034);
          face.box(color, -0.08, -0.055, 0.17, 0.025);
          face.box(color, -0.08, -0.005, 0.12, 0.025);
        }
        ctx.restore();
      }
      const act = (p: Act, x: number, side: number, own: readonly number[], mirror: boolean) => {
        ctx.save();
        ctx.translate(x, y + side * 0.02);
        ctx.scale(mirror ? -1 : 1, side < 0 ? 1 : -1);
        p.draw(new Pen(ctx, tones(row, own, side), unit));
        ctx.restore();
      };
      const near = (k: number) => Math.min(sunSlot(k), TURN - sunSlot(k));
      const drawLine = () => {
        ctx.fillStyle = line;
        ctx.fillRect(-wide, y - Math.max(0.022, 0.7 / unit), wide * 2, Math.max(0.044, 1.4 / unit));
      };
      drawLine();
      for (const k of slots) {
        const own = rolls(placeAt(row, k), 12);
        const x = shift + k * SLOT;
        const over = ACTS[actOf(k)];
        const shown = own[4] < travellers;
        const room = isSun ? near(k) > sunSize * 0.85 && sunSlot(k) !== 1 : true;
        if (shown && room) act(over, x + (own[5] - 0.5) * 0.2, -1, own, own[6] < 0.4);
        // Below, between those above, unless one of them needs the room
        const crossing = [k, k + 1].some((n) => ACTS[actOf(n)].through);
        const low = ACTS[BELOW[wrapIndex(k * 3 + row * 7, BELOW.length)]];
        const moon = !isSun && near(k) < 1.5;
        if (own[7] < travellers * 0.8 && !crossing && !moon) act(low, x + SLOT * 0.5, 1, own.slice(7), own[8] < 0.6);
      }
    }
    ctx.restore();
  },
};
