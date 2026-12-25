import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'batSize', label: 'Bat Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'foldedWings', label: 'Folded Wings (open to wrapped)', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'attic', label: 'Attic (empty to full)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

/** Add a smooth line through the points to the current path. */
function through(ctx: Ctx, points: readonly Dot[], closed = false) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** A pen for things drawn about their own origin. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly ink: string,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.018,
  ) {}
  /** A filled shape with a dark rim of its own colour. */
  form(color: string, trace: (ctx: Ctx) => void, rim = this.rim) {
    const { ctx } = this;
    ctx.beginPath();
    trace(ctx);
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2 * Math.max(rim, 0.7 / this.pixel);
    ctx.strokeStyle = lerpColor(color, this.ink, 0.74);
    ctx.stroke();
    ctx.fillStyle = color;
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
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, trace: (ctx: Ctx) => void) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    trace(this.ctx);
    this.ctx.fill();
  }
  patch(color: string, points: readonly Dot[]) {
    this.flat(color, (ctx) => through(ctx, points, true));
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.flat(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU));
  }
  line(color: string, width: number, ...points: Dot[]) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    through(ctx, points);
    ctx.stroke();
  }
  /** A round line with a dark rim: legs, arms, tails. */
  limb(color: string, width: number, ...points: Dot[]) {
    this.line(lerpColor(color, this.ink, 0.74), width + 2 * Math.max(this.rim, 0.7 / this.pixel), ...points);
    this.line(color, width, ...points);
  }
}

const mod = (value: number, by: number) => ((value % by) + by) % by;

interface Look {
  ink: string;
  pale: string;
  gold: string;
  rose: string;
  wall: string;
  wood: string;
  glow: string;
  brights: string[];
}

// ── Bats: feet at (0, 0), hanging down, head at y = 1. About 1.3 long. ──────

type Kin = 'fox' | 'leaf' | 'eared';
type Mood = 'asleep' | 'awake' | 'yawn' | 'peek';

interface Bat {
  kin: Kin;
  fur: string;
  skin: string;
  mood: Mood;
  tilt: number;
  hat: number;
  knit: string;
  trim: string;
  socks: boolean;
}

/** The face the right way up, with its middle at (0, 0) */
function drawFace(pen: Pen, look: Look, bat: Bat) {
  const { kin, fur, skin, mood, hat, knit, trim } = bat;
  const { ink, pale } = look;
  const inner = lerpColor(look.rose, pale, 0.4);
  for (const s of [-1, 1]) {
    if (kin === 'eared') {
      pen.blob(skin, [[s * 0.04, -0.14], [s * 0.1, -0.46], [s * 0.28, -0.72], [s * 0.42, -0.62], [s * 0.4, -0.3], [s * 0.24, -0.02]]);
      pen.patch(inner, [[s * 0.13, -0.2], [s * 0.18, -0.46], [s * 0.29, -0.62], [s * 0.34, -0.42], [s * 0.26, -0.14]]);
      for (const k of [0.3, 0.42, 0.54]) pen.line(lerpColor(inner, ink, 0.25), 0.014, [s * (0.12 + k * 0.1), -k], [s * (0.24 + k * 0.14), -k + 0.03]);
    } else if (kin === 'fox') {
      pen.blob(skin, [[s * 0.08, -0.16], [s * 0.16, -0.34], [s * 0.27, -0.44], [s * 0.31, -0.28], [s * 0.26, -0.04]]);
      pen.patch(inner, [[s * 0.15, -0.19], [s * 0.2, -0.31], [s * 0.26, -0.36], [s * 0.25, -0.16]]);
    } else {
      pen.blob(skin, [[s * 0.08, -0.12], [s * 0.18, -0.38], [s * 0.38, -0.46], [s * 0.46, -0.26], [s * 0.26, 0.02]]);
      pen.patch(inner, [[s * 0.17, -0.18], [s * 0.24, -0.32], [s * 0.36, -0.36], [s * 0.36, -0.22], [s * 0.25, -0.08]]);
    }
  }
  const skull: Dot[] = kin === 'fox' ? [[0, -0.24], [0.2, -0.18], [0.27, 0], [0.17, 0.16], [0.08, 0.28], [-0.08, 0.28], [-0.17, 0.16], [-0.27, 0], [-0.2, -0.18]] : [[0, -0.23], [0.2, -0.17], [0.28, 0.02], [0.2, 0.19], [0, 0.25], [-0.2, 0.19], [-0.28, 0.02], [-0.2, -0.17]];
  pen.blob(fur, skull);
  const light = lerpColor(fur, pale, 0.42);
  if (kin === 'fox') {
    for (const s of [-1, 1]) pen.disc(light, s * 0.12, 0.0, 0.1, 0.12, s * 0.3);
    pen.ball(light, 0, 0.16, 0.115, 0.13, 0, 0.01);
    pen.disc(ink, 0, 0.2, 0.05, 0.038);
  } else if (kin === 'leaf') {
    pen.disc(light, 0, 0.1, 0.17, 0.12);
    pen.blob(lerpColor(look.rose, skin, 0.35), [[0, -0.14], [0.055, -0.02], [0.1, 0.06], [0.05, 0.13], [-0.05, 0.13], [-0.1, 0.06], [-0.055, -0.02]], 0.01);
    pen.line(lerpColor(look.rose, ink, 0.6), 0.016, [0, -0.08], [0, 0.04]);
    for (const s of [-1, 1]) pen.disc(ink, s * 0.03, 0.085, 0.014, 0.02);
  } else {
    pen.disc(light, 0, 0.11, 0.15, 0.1);
    pen.disc(lerpColor(look.rose, pale, 0.2), 0, 0.07, 0.05, 0.036);
  }
  const line = contrastingColor(fur, [ink, pale], 2.4);
  const [ex, ey, er] = kin === 'fox' ? [0.12, -0.02, 0.07] : kin === 'leaf' ? [0.155, -0.01, 0.05] : [0.14, 0.0, 0.058];
  for (const s of [-1, 1]) {
    if (mood === 'asleep' || (mood === 'peek' && s > 0) || mood === 'yawn') {
      pen.line(line, 0.022, [s * ex - er, ey], [s * ex, ey + (mood === 'yawn' ? -0.03 : 0.035)], [s * ex + er, ey]);
      continue;
    }
    pen.disc(pale, s * ex, ey, er * 1.22);
    pen.disc(ink, s * ex, ey + 0.004, er * 0.92);
    pen.disc(pale, s * ex + er * 0.3, ey - er * 0.36, er * 0.3);
  }
  const mouth = kin === 'fox' ? 0.27 : 0.165;
  if (mood === 'yawn') {
    pen.ball(lerpColor(ink, look.rose, 0.3), 0, mouth + 0.01, 0.065, 0.06, 0, 0.008);
    for (const s of [-1, 1]) pen.flat(pale, (c) => {
      c.moveTo(s * 0.045, mouth - 0.035);
      c.lineTo(s * 0.03, mouth + 0.015);
      c.lineTo(s * 0.012, mouth - 0.045);
    });
  } else if (kin !== 'fox') {
    pen.line(lerpColor(ink, light, 0.1), 0.016, [-0.07, mouth - 0.01], [-0.035, mouth + 0.018], [0, mouth], [0.035, mouth + 0.018], [0.07, mouth - 0.01]);
    pen.flat(pale, (c) => {
      c.moveTo(0.03, mouth + 0.012);
      c.lineTo(0.045, mouth + 0.05);
      c.lineTo(0.06, mouth + 0.002);
    });
  }
  if (hat < 0.62) {
    // Knitted hat, tied on
    const wide = kin === 'eared' ? 0.17 : 0.21;
    pen.blob(knit, [[-wide, -0.15], [-wide * 0.95, -0.32], [0, -0.44], [wide * 0.95, -0.32], [wide, -0.15], [0, -0.2]]);
    for (const k of [-0.6, -0.2, 0.2, 0.6]) pen.line(lerpColor(knit, ink, 0.24), 0.014, [k * wide, -0.2], [k * wide * 0.75, -0.38]);
    if (hat < 0.34) pen.line(trim, 0.05, [-wide * 0.9, -0.28], [-wide * 0.45, -0.32], [0, -0.28], [wide * 0.45, -0.32], [wide * 0.9, -0.28]);
    pen.form(trim, (c) => c.roundRect(-wide - 0.03, -0.215, wide * 2 + 0.06, 0.085, 0.04), 0.012);
    pen.ball(trim, 0, -0.47, 0.07, 0.07, 0, 0.012);
  } else if (hat < 0.72) {
    // Sleeping mask
    pen.line(ink, 0.03, [-0.27, -0.03], [0, -0.05], [0.27, -0.03]);
    pen.blob(knit, [[-0.22, -0.07], [0, -0.1], [0.22, -0.07], [0.2, 0.07], [0.06, 0.03], [-0.06, 0.03], [-0.2, 0.07]], 0.01);
    for (const s of [-1, 1]) pen.line(contrastingColor(knit, [pale, ink], 2), 0.016, [s * 0.11 - 0.045, -0.02], [s * 0.11, 0.02], [s * 0.11 + 0.045, -0.02]);
  }
}

/** One wing folded across the body. The skin hangs between the thin fingers and ends in a zigzag. */
function foldedWing(pen: Pen, look: Look, skin: string, s: number, front: boolean) {
  const wrist: Dot = [s * -0.3, 0.86];
  const tips: Dot[] = [[0, 0.05], [s * 0.15, 0.25], [s * 0.2, 0.47], [s * 0.2, 0.69], [s * 0.1, 0.89]];
  const notches: Dot[] = [[s * 0.02, 0.18], [s * 0.05, 0.38], [s * 0.07, 0.59], [s * 0.05, 0.78]];
  const zigzag: Dot[] = tips.flatMap((tip, i) => (i < 4 ? [tip, notches[i]] : [tip]));
  const outside: Dot[] = [[s * -0.36, 0.72], [s * -0.37, 0.5], [s * -0.28, 0.26], [s * -0.1, 0.07]];
  const trace = (c: Ctx) => {
    c.moveTo(...wrist);
    c.bezierCurveTo(s * -0.4, 0.74, s * -0.42, 0.42, s * -0.28, 0.26);
    c.quadraticCurveTo(s * -0.16, 0.12, 0, 0.05);
    for (const point of zigzag) c.lineTo(...point);
    c.quadraticCurveTo(s * -0.1, 0.95, ...wrist);
    c.closePath();
  };
  const base = front ? skin : lerpColor(skin, look.ink, 0.2);
  pen.form(base, trace);
  // Light catches every second fold
  tips.slice(0, 4).forEach((tip, i) => {
    if (i % 2) return;
    pen.flat(lerpColor(base, look.pale, 0.2), (c) => {
      c.moveTo(...wrist);
      c.lineTo(...tip);
      c.lineTo(...notches[i]);
      c.closePath();
    });
  });
  pen.flat(lerpColor(base, look.ink, 0.13), (c) => {
    c.moveTo(...wrist);
    c.lineTo(...notches[1]);
    c.lineTo(...tips[2]);
    c.closePath();
  });
  const bone = lerpColor(base, look.pale, 0.42);
  for (const tip of tips.slice(1, 4)) pen.line(bone, 0.018, wrist, [mix(wrist[0], tip[0], 0.5) - s * 0.03, mix(wrist[1], tip[1], 0.5)], tip);
  pen.line(bone, 0.022, wrist, ...outside.slice(0, 3));
  pen.line(lerpColor(look.pale, skin, 0.1), 0.034, [s * -0.3, 0.86], [s * -0.35, 0.93], [s * -0.32, 0.98]);
}

/** One wing held open to the side `s` */
function openWing(pen: Pen, look: Look, skin: string, s: number, stretch: number) {
  const at = ([x, y]: Dot): Dot => [s * (0.1 + (x - 0.1) * stretch), y];
  const shoulder = at([0.1, 0.78]);
  const wrist = at([0.66, 0.94]);
  const tips = ([[1.14, 0.56], [0.86, 0.2], [0.5, 0.12], [0.1, 0.24]] as Dot[]).map(at);
  const notches = ([[0.86, 0.5], [0.62, 0.34], [0.32, 0.32]] as Dot[]).map(at);
  const elbow = at([0.36, 0.7]);
  pen.form(skin, (c) => {
    c.moveTo(...shoulder);
    c.lineTo(...elbow);
    c.lineTo(...wrist);
    c.quadraticCurveTo(...at([1.0, 0.86]), ...tips[0]);
    tips.slice(1).forEach((tip, i) => {
      c.quadraticCurveTo(...at([notches[i][0] * s, notches[i][1] + 0.06]), ...notches[i]);
      c.lineTo(...tip);
    });
    c.closePath();
  });
  tips.slice(0, 3).forEach((tip, i) => {
    pen.flat(lerpColor(skin, i % 2 ? look.ink : look.pale, i % 2 ? 0.12 : 0.17), (c) => {
      c.moveTo(...wrist);
      c.lineTo(...tip);
      c.lineTo(...notches[i]);
      c.closePath();
    });
  });
  const bone = lerpColor(skin, look.pale, 0.42);
  for (const tip of tips.slice(0, 3)) pen.line(bone, 0.02, wrist, tip);
  pen.line(bone, 0.034, shoulder, elbow);
  pen.line(bone, 0.034, elbow, wrist);
  pen.line(lerpColor(look.pale, skin, 0.1), 0.034, wrist, [wrist[0] + s * 0.02, wrist[1] + 0.09]);
}

/** `left` and `right` tell how far each wing is open; 0 is wrapped. */
function drawBat(pen: Pen, look: Look, bat: Bat, left: number, right: number, hangs = true) {
  const { ctx } = pen;
  const { fur, skin, tilt, socks, knit } = bat;
  if (hangs) {
    for (const s of [-1, 1]) {
      pen.limb(socks ? knit : lerpColor(skin, look.ink, 0.15), socks ? 0.075 : 0.05, [s * 0.07, 0.15], [s * 0.075, 0.0]);
      for (const k of [-0.03, 0, 0.03]) pen.line(lerpColor(look.pale, look.ink, 0.12), 0.024, [s * 0.075 + k, 0.0], [s * 0.075 + k * 1.3, -0.06]);
    }
  }
  if (left > 0) openWing(pen, look, skin, -1, left);
  if (right > 0) openWing(pen, look, skin, 1, right);
  if (left > 0 || right > 0) {
    const fluff: Dot[] = [];
    for (let i = 0; i < 22; i++) {
      const a = (i / 22) * TAU;
      const r = i % 2 ? 1.06 : 0.95;
      fluff.push([Math.cos(a) * 0.2 * r, 0.5 + Math.sin(a) * 0.38 * r]);
    }
    pen.poly(fur, fluff);
    pen.disc(lerpColor(fur, look.pale, 0.36), 0, 0.56, 0.11, 0.24);
  }
  if (left <= 0 || right <= 0) {
    if (right <= 0) foldedWing(pen, look, skin, -1, false);
    if (left <= 0) foldedWing(pen, look, skin, 1, true);
  }
  // Collar of fur, then the head, upside down
  const collar: Dot[] = Array.from({ length: 18 }, (_, i) => {
    const a = (i / 18) * TAU;
    const r = i % 2 ? 1.12 : 0.92;
    return [Math.cos(a) * 0.24 * r, 0.86 + Math.sin(a) * 0.1 * r];
  });
  pen.poly(lerpColor(fur, look.pale, 0.18), collar);
  ctx.save();
  ctx.translate(0, 1.02);
  ctx.rotate(Math.PI + tilt);
  drawFace(pen, look, bat);
  ctx.restore();
}

// ── Things in the attic ─────────────────────────────────────────────────────

/** A lamp on a cord, 1 long */
function drawLamp(pen: Pen, look: Look, shade: string, kind: number) {
  const { ink, glow } = look;
  pen.line(lerpColor(ink, look.wood, 0.2), 0.035, [0, 0], [0, 0.5]);
  if (kind < 0.5) {
    pen.ball(glow, 0, 0.86, 0.13);
    pen.blob(shade, [[-0.1, 0.5], [0.1, 0.5], [0.22, 0.66], [0.42, 0.84], [0, 0.88], [-0.42, 0.84], [-0.22, 0.66]]);
    pen.line(lerpColor(shade, look.pale, 0.45), 0.035, [-0.12, 0.58], [-0.26, 0.76]);
  } else {
    pen.form(lerpColor(glow, look.pale, 0.2), (c) => c.roundRect(-0.2, 0.62, 0.4, 0.4, 0.1));
    pen.disc(look.gold, 0, 0.86, 0.07, 0.11);
    pen.poly(shade, [[-0.28, 0.64], [-0.1, 0.46], [0.1, 0.46], [0.28, 0.64]]);
    pen.form(shade, (c) => c.roundRect(-0.26, 0.98, 0.52, 0.1, 0.03));
    for (const x of [-0.19, 0.19]) pen.line(shade, 0.035, [x, 0.64], [x, 0.98]);
  }
}

/** Washing on a line from (0, 0) to (1, 0) */
function drawLaundry(pen: Pen, look: Look, colors: readonly string[], kinds: readonly number[]) {
  const rope = lerpColor(look.pale, look.wood, 0.3);
  const drop = (x: number) => 0.62 * x * (1 - x) + 0.02;
  pen.line(lerpColor(rope, look.ink, 0.5), 0.022, ...[0, 0.17, 0.33, 0.5, 0.67, 0.83, 1].map((x): Dot => [x, drop(x)]));
  [0.2, 0.5, 0.8].forEach((x, i) => {
    const [y, color] = [drop(x), colors[i]];
    const other = lerpColor(color, look.pale, 0.55);
    if (kinds[i] < 0.45) {
      // Jumper with a zigzag, wide sleeves for wings
      pen.poly(color, [[x - 0.08, y], [x + 0.08, y], [x + 0.17, y + 0.14], [x + 0.12, y + 0.19], [x + 0.085, y + 0.13], [x + 0.085, y + 0.28], [x - 0.085, y + 0.28], [x - 0.085, y + 0.13], [x - 0.12, y + 0.19], [x - 0.17, y + 0.14]], 0.008);
      pen.flat(other, (c) => {
        for (let k = 0; k <= 6; k++) c.lineTo(x - 0.085 + (k / 6) * 0.17, y + (k % 2 ? 0.13 : 0.17));
        for (let k = 6; k >= 0; k--) c.lineTo(x - 0.085 + (k / 6) * 0.17, y + (k % 2 ? 0.165 : 0.205));
      });
    } else if (kinds[i] < 0.75) {
      for (const s of [-0.06, 0.06]) {
        pen.blob(color, [[x + s - 0.035, y], [x + s + 0.035, y], [x + s + 0.035, y + 0.14], [x + s + 0.085, y + 0.19], [x + s + 0.05, y + 0.24], [x + s - 0.03, y + 0.2]], 0.008);
        pen.line(other, 0.022, [x + s - 0.03, y + 0.05], [x + s + 0.03, y + 0.05]);
      }
    } else {
      // Scarf over the line
      for (const [dx, long] of [[-0.045, 0.27], [0.045, 0.2]]) {
        pen.form(color, (c) => c.rect(x + dx - 0.04, y - 0.005, 0.08, long), 0.008);
        for (const down of [long - 0.035, long - 0.075]) pen.line(other, 0.02, [x + dx - 0.03, y + down], [x + dx + 0.03, y + down]);
        for (const k of [-0.026, 0, 0.026]) pen.line(color, 0.014, [x + dx + k, y + long], [x + dx + k, y + long + 0.025]);
      }
    }
    for (const s of [-0.05, 0.05]) pen.line(look.wood, 0.02, [x + s, y - 0.025], [x + s, y + 0.02]);
  });
}

/** A small bed on ropes, 1 wide, with a sleeper */
function drawBed(pen: Pen, look: Look, bat: Bat, cover: string, patch: string) {
  const { ctx } = pen;
  const wood = lerpColor(look.wood, look.pale, 0.18);
  const rope = lerpColor(look.pale, look.wood, 0.35);
  for (const s of [-1, 1]) for (const k of [-0.05, 0.05]) pen.line(lerpColor(rope, look.ink, 0.3), 0.022, [s * 0.4, 0], [s * 0.47 + k, 0.5]);
  pen.form(wood, (c) => c.roundRect(-0.56, 0.36, 0.09, 0.42, 0.03));
  pen.form(look.pale, (c) => c.roundRect(-0.47, 0.52, 0.94, 0.14, 0.05));
  pen.blob(look.pale, [[-0.46, 0.5], [-0.36, 0.38], [-0.16, 0.4], [-0.12, 0.52], [-0.3, 0.57]]);
  ctx.save();
  ctx.translate(-0.25, 0.37);
  ctx.rotate(-0.35);
  ctx.scale(0.5, 0.5);
  drawFace(new Pen(ctx, look.ink, pen.pixel * 0.5, 0.026), look, { ...bat, mood: 'asleep' });
  ctx.restore();
  pen.blob(cover, [[-0.14, 0.42], [0.04, 0.32], [0.3, 0.36], [0.5, 0.46], [0.52, 0.74], [0.18, 0.7], [-0.12, 0.74]]);
  for (const [x, y] of [[0.0, 0.46], [0.18, 0.55], [0.36, 0.47], [0.02, 0.63], [0.36, 0.64]]) pen.poly(patch, [[x - 0.055, y], [x, y - 0.05], [x + 0.055, y], [x, y + 0.05]], 0);
  pen.form(wood, (c) => c.roundRect(-0.56, 0.7, 1.12, 0.1, 0.03));
  pen.form(wood, (c) => c.roundRect(0.48, 0.46, 0.08, 0.32, 0.03));
}

/** Boxes, books, jars on top of a beam, standing at (0, 0), about 1 high */
function drawStuff(pen: Pen, look: Look, kind: number, a: string, b: string) {
  if (kind < 0.24) {
    [[0.62, 0.17, a], [0.54, 0.15, b], [0.58, 0.16, lerpColor(look.wood, look.pale, 0.4)], [0.44, 0.14, a]].reduce((y, [w, h, color], i) => {
      pen.form(color as string, (c) => c.roundRect(-(w as number) / 2 + (i % 2) * 0.05, y - (h as number), w as number, h as number, 0.03));
      pen.line(look.pale, 0.03, [-(w as number) / 2 + 0.1 + (i % 2) * 0.05, y - (h as number) / 2], [-(w as number) / 2 + 0.2, y - (h as number) / 2]);
      return y - (h as number);
    }, 0);
  } else if (kind < 0.46) {
    // Suitcase
    pen.line(lerpColor(look.ink, look.wood, 0.3), 0.07, [-0.14, -0.62], [-0.1, -0.76], [0.1, -0.76], [0.14, -0.62]);
    pen.form(a, (c) => c.roundRect(-0.52, -0.62, 1.04, 0.62, 0.09));
    for (const x of [-0.3, 0.3]) pen.line(lerpColor(a, look.ink, 0.35), 0.06, [x, -0.58], [x, -0.04]);
    pen.ball(b, 0.04, -0.3, 0.12, 0.09, 0.3, 0.01);
  } else if (kind < 0.66) {
    // Candle in a jar
    pen.disc(lerpColor(look.wall, look.glow, 0.4), 0, -0.34, 0.5);
    pen.form(lerpColor(look.pale, look.wall, 0.35), (c) => c.roundRect(-0.21, -0.52, 0.42, 0.52, 0.07));
    pen.form(look.pale, (c) => c.rect(-0.09, -0.26, 0.18, 0.24), 0.01);
    pen.blob(look.gold, [[0, -0.5], [0.06, -0.36], [0, -0.28], [-0.06, -0.36]], 0.01);
  } else if (kind < 0.84) {
    // Box with a scarf
    pen.form(lerpColor(look.wood, look.gold, 0.35), (c) => c.rect(-0.44, -0.5, 0.88, 0.5));
    pen.blob(a, [[-0.34, -0.48], [-0.16, -0.66], [0.14, -0.6], [0.32, -0.48], [0.3, -0.1], [0.14, -0.12], [0.12, -0.46]]);
    for (const y of [-0.34, -0.22]) pen.line(b, 0.05, [0.15, y], [0.29, y]);
  } else {
    // Old clock
    pen.form(lerpColor(look.wood, look.ink, 0.15), (c) => {
      c.moveTo(-0.32, 0);
      c.lineTo(-0.3, -0.62);
      c.quadraticCurveTo(0, -1.0, 0.3, -0.62);
      c.lineTo(0.32, 0);
      c.closePath();
    });
    pen.ball(look.pale, 0, -0.48, 0.2);
    pen.line(look.ink, 0.035, [0, -0.6], [0, -0.48], [0.09, -0.42]);
  }
}

// scheme-mode: semantic — wood from the warmest colours, wings, knitwear and washing from all of them, wall from the background
export const hangingBatRafters: PatternGenerator = {
  name: 'hanging-bat-rafters',
  displayName: 'Hanging Bat Rafters',
  description:
    'Bats hang from the beams of an old attic, wrapped in wings with zigzag edges, in knitted hats and socks, with small beds, lamps and washing. Some fly out through a round window. Fox-faced, leaf-nosed and long-eared. Halloween, cosy, night.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const batSize = getParam(options, paramDefs, 'batSize');
    const foldedWings = getParam(options, paramDefs, 'foldedWings');
    const attic = getParam(options, paramDefs, 'attic');
    // Bats shrink more slowly than the slider grows, so their faces stay readable. An oversampled canvas keeps their size.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.68 * getOversampleScale(options);
    const unit = Math.min(width, height) / granularity;
    const place = forkPlaces(rand);

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const strong = withoutColor(withoutColor(fgColors, ink), pale);
    const single = new Set([ink, pale, ...strong]).size < 3;
    const brights = single ? [0.3, 0.48, 0.66].map((by) => lerpColor(ink, pale, by)) : strong;
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const gold = nearestHue(brights, 42);
    const rose = nearestHue(withoutColor(brights, gold), 8);
    const blue = nearestHue(brights, 230);
    const timber = lerpColor(gold, rose, single ? 0 : 0.38);
    const wall = night ? lerpColor(ink, lerpColor(blue, rose, 0.3), 0.18) : lerpColor(pale, timber, single ? 0.16 : 0.26);
    const wood = night ? lerpColor(timber, ink, 0.5) : lerpColor(timber, ink, single ? 0.1 : 0.34);
    const look: Look = { ink, pale, gold, rose, wall, wood, glow: lerpColor(gold, pale, 0.55), brights };
    const seen = (color: string, by = 1.7) => (contrastRatio(color, wall) < by ? lerpColor(color, night ? pale : ink, 0.34) : color);

    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const boxed = (x: number, y: number, size: number, turn: number, flip: boolean, draw: (pen: Pen) => void, rim?: number) => {
      ctx.save();
      ctx.translate(x, y);
      if (flip) ctx.scale(-1, 1);
      ctx.rotate(turn);
      ctx.scale(size, size);
      draw(new Pen(ctx, ink, size * unit, rim));
      ctx.restore();
    };

    const [shiftX, shiftY, firstKin, firstSkin, firstCell] = rolls(place(0), 5);
    const floor = 0.57;
    const cell = 1.12;
    const beamHigh = 0.066;
    const rowsFrom = Math.floor(-halfH / floor - shiftY) - 1;
    const rowsTo = Math.ceil(halfH / floor - shiftY);
    const colsFrom = Math.floor(-halfW / cell - shiftX) - 2;
    const colsTo = Math.ceil(halfW / cell - shiftX) + 1;

    // ── Boards of the back wall
    const board = 0.135;
    const seam = lerpColor(wall, night ? '#000000' : wood, night ? 0.35 : 0.3);
    for (let i = Math.floor(-halfW / board) - 1; i * board < halfW + board; i++) {
      const [a, b, c] = rolls(place(1, i), 3);
      ctx.fillStyle = lerpColor(wall, a < 0.5 ? wood : pale, 0.03 + b * 0.07);
      ctx.fillRect(i * board, -halfH, board, 2 * halfH);
      ctx.fillStyle = seam;
      ctx.fillRect(i * board - 0.002, -halfH, Math.max(0.004, 0.9 / unit), 2 * halfH);
      for (let k = Math.floor(-halfH / 0.8); k * 0.8 < halfH; k++) {
        const y = (k + c) * 0.8;
        ctx.beginPath();
        ctx.ellipse((i + 0.3 + b * 0.4) * board, y, 0.011, 0.019, 0, 0, TAU);
        ctx.fill();
      }
    }

    const beamY = (row: number) => (row + shiftY) * floor;
    const grainOf = (color: string) => lerpColor(color, ink, 0.24);
    // ── Braces between the beams run as one big zigzag
    const brace = 0.56;
    const strut = night ? lerpColor(wood, wall, 0.38) : lerpColor(wood, wall, 0.5);
    for (let row = rowsFrom; row <= rowsTo; row++) {
      const y = beamY(row);
      for (let i = Math.floor(-halfW / brace) - 2; i * brace < halfW + brace; i++) {
        const x = (i + shiftX + (mod(row, 2) ? 0.5 : 0)) * brace;
        const down = mod(i, 2) === 0;
        const [y0, y1] = down ? [y + 0.02, y + floor] : [y + floor, y + 0.02];
        ctx.lineCap = 'butt';
        for (const [tone, wide] of [[lerpColor(strut, ink, 0.4), 0.05], [strut, 0.041]] as const) {
          ctx.strokeStyle = tone;
          ctx.lineWidth = wide;
          ctx.beginPath();
          ctx.moveTo(x, y0);
          ctx.lineTo(x + brace, y1);
          ctx.stroke();
        }
        const web = rolls(place(2, i, row), 3);
        if (!down && web[0] < attic * 0.5) {
          // A web in the corner under the beam
          ctx.strokeStyle = lerpColor(wall, night ? pale : ink, 0.42);
          ctx.lineWidth = Math.max(0.0024, 0.8 / unit);
          const at = (angle: number, r: number): Dot => [x + brace + Math.cos(angle) * r, y + beamHigh / 2 + Math.sin(angle) * r];
          const angles = [0.0, 0.36, 0.72, 1.08, 1.44].map((k) => k + 0.06);
          ctx.beginPath();
          for (const angle of angles) {
            ctx.moveTo(...at(0, 0));
            ctx.lineTo(...at(angle, 0.13));
          }
          for (const r of [0.04, 0.075, 0.112]) {
            ctx.moveTo(...at(angles[0], r));
            for (let k = 1; k < angles.length; k++) ctx.quadraticCurveTo(...at((angles[k - 1] + angles[k]) / 2, r * 0.8), ...at(angles[k], r));
          }
          ctx.stroke();
        }
      }
    }

    // ── Plan each stretch of beam: a group of bats beside one thing of the attic
    interface Stretch {
      x: number;
      y: number;
      row: number;
      col: number;
      own: number[];
      feature: 'window' | 'lamp' | 'laundry' | 'bed' | 'none';
      side: boolean;
    }
    const stretches: Stretch[] = [];
    const features = ['window', 'laundry', 'lamp', 'bed', 'lamp', 'laundry', 'bed'] as const;
    for (let row = rowsFrom; row <= rowsTo; row++) {
      for (let col = colsFrom; col <= colsTo; col++) {
        const own = rolls(place(3, col, row), 12);
        const kind = features[mod(col * 2 + row * 3 + Math.floor(firstCell * 7), 7)];
        stretches.push({ x: (col + shiftX + (mod(row, 2) ? 0.42 : 0) + (own[0] - 0.5) * 0.1) * cell, y: beamY(row), row, col, own, feature: kind === 'window' || own[1] < attic ? kind : 'none', side: own[2] < 0.5 });
      }
    }
    const spotOf = ({ x, side }: Stretch) => x + (side ? 0.21 : cell - 0.21);

    // Round windows are part of the wall
    const evening = night ? lerpColor(blue, ink, 0.45) : lerpColor(blue, ink, 0.25);
    for (const stretch of stretches.filter(({ feature }) => feature === 'window')) {
      const [cx, cy] = [spotOf(stretch), stretch.y + 0.31];
      if (Math.abs(cx) > halfW + 0.3 || Math.abs(cy) > halfH + 0.3) continue;
      boxed(cx, cy, 0.185, 0, stretch.own[3] < 0.5, (pen) => {
        pen.ball(lerpColor(wood, pale, 0.12), 0, 0, 1.12, 1.12, 0, 0.03);
        pen.disc(evening, 0, 0, 0.94);
        pen.ctx.save();
        pen.ctx.beginPath();
        pen.ctx.arc(0, 0, 0.94, 0, TAU);
        pen.ctx.clip();
        pen.disc(lerpColor(evening, look.glow, 0.25), 0.34, -0.3, 0.56);
        pen.disc(look.glow, 0.34, -0.3, 0.38);
        for (const [x, y, r] of [[-0.5, -0.46, 0.05], [-0.16, -0.68, 0.035], [-0.68, 0.06, 0.035], [0.62, 0.3, 0.04], [-0.2, 0.0, 0.03]]) pen.disc(look.glow, x, y, r);
        pen.patch(lerpColor(evening, ink, 0.5), [[-1.1, 0.62], [-0.5, 0.46], [0.1, 0.64], [0.7, 0.48], [1.1, 0.66], [1, 1.2], [-1, 1.2]]);
        // Bats far out in the evening
        for (const [x, y, r] of [[-0.42, -0.14, 0.17], [0.0, 0.26, 0.13], [-0.1, -0.4, 0.1]]) pen.flat(lerpColor(ink, evening, 0.1), (c) => {
          for (const [px, py] of [[0, -0.3], [0.2, -0.1], [0.6, -0.6], [1.2, -0.1], [0.9, 0.0], [0.7, 0.3], [0.45, 0.08], [0.2, 0.36], [0, 0.2], [-0.2, 0.36], [-0.45, 0.08], [-0.7, 0.3], [-0.9, 0.0], [-1.2, -0.1], [-0.6, -0.6], [-0.2, -0.1]]) c.lineTo(x + px * r, y + py * r);
          c.closePath();
        });
        pen.ctx.restore();
        const frame = lerpColor(wood, pale, 0.12);
        pen.line(lerpColor(frame, ink, 0.55), 0.13, [0, -0.96], [0, 0.96]);
        pen.line(lerpColor(frame, ink, 0.55), 0.13, [-0.96, 0], [0.96, 0]);
        pen.line(frame, 0.08, [0, -0.98], [0, 0.98]);
        pen.line(frame, 0.08, [-0.98, 0], [0.98, 0]);
      });
    }

    // ── Rows from the top down: beam, then what hangs from it
    const furs = [lerpColor(timber, ink, 0.42), lerpColor(gold, pale, 0.3), lerpColor(ink, pale, 0.5), lerpColor(rose, gold, 0.45), lerpColor(ink, blue, 0.25), lerpColor(pale, timber, 0.3), lerpColor(timber, pale, 0.25)].map((c) => seen(c));
    const wingTones = (single ? [0.2, 0.36, 0.56, 0.74].map((by) => lerpColor(ink, pale, by)) : brights.map((c) => lerpColor(c, ink, night ? 0.14 : 0.2))).map((c) => seen(c, 1.9));
    const kins: readonly Kin[] = ['fox', 'eared', 'leaf'];
    const makeBat = (looks: number[], count: number): Bat => {
      const skin = wingTones[mod(Math.floor(firstSkin * wingTones.length) + count * 2 + Math.floor(looks[0] * 1.5), wingTones.length)];
      const others = furs.filter((c) => contrastRatio(c, skin) > 1.25);
      const knits = brights.filter((c) => contrastRatio(c, skin) > 1.2);
      const knit = pick(knits.length ? knits : brights, looks[2]);
      return {
        kin: kins[mod(Math.floor(firstKin * 3) + count, 3)],
        fur: pick(others.length ? others : furs, looks[1]),
        skin,
        mood: (['asleep', 'awake', 'asleep', 'peek', 'awake', 'yawn'] as const)[Math.min(5, Math.floor(looks[3] * 6))],
        tilt: (looks[4] - 0.5) * 0.5,
        hat: looks[5],
        knit,
        trim: contrastRatio(knit, pale) > 1.5 ? lerpColor(pale, knit, 0.08) : lerpColor(ink, knit, 0.2),
        socks: looks[6] < 0.35,
      };
    };

    for (let row = rowsFrom; row <= rowsTo; row++) {
      const y = beamY(row);
      const under = y + beamHigh / 2;
      const over = y - beamHigh / 2;
      const here = stretches.filter((stretch) => stretch.row === row);

      // Things on top of the beam
      for (const { x, col, own } of here) {
        for (let k = 0; k < 3; k++) {
          const looks = rolls(place(4, col, row, k), 5);
          if (looks[0] > attic * 0.62) continue;
          boxed(x + (k + 0.2 + looks[1] * 0.6) * (cell / 3), over, mix(0.095, 0.12, looks[2]), 0, own[4] < 0.5, (pen) => drawStuff(pen, look, looks[3], seen(pick(brights, looks[4])), lerpColor(pick(brights, looks[2]), pale, 0.4)), 0.035);
        }
      }

      // Lamps glow behind the bats
      for (const stretch of here.filter(({ feature }) => feature === 'lamp')) {
        const [cx, cy] = [spotOf(stretch), under + 0.225];
        for (const [r, by] of [[0.25, 0.16], [0.17, 0.32]]) {
          ctx.fillStyle = lerpColor(wall, look.glow, by * (night ? 1 : 1.5));
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, TAU);
          ctx.fill();
        }
      }

      // The beam with grain, knots and an iron strap
      ctx.fillStyle = lerpColor(wood, ink, 0.62);
      ctx.fillRect(-halfW, over - 0.005, 2 * halfW, beamHigh + 0.012);
      ctx.fillStyle = wood;
      ctx.fillRect(-halfW, over, 2 * halfW, beamHigh);
      ctx.fillStyle = lerpColor(wood, pale, 0.22);
      ctx.fillRect(-halfW, over, 2 * halfW, beamHigh * 0.16);
      ctx.fillStyle = lerpColor(wood, ink, 0.2);
      ctx.fillRect(-halfW, under - beamHigh * 0.2, 2 * halfW, beamHigh * 0.2);
      ctx.strokeStyle = grainOf(wood);
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(0.003, 0.8 / unit);
      const plank = 0.31;
      for (let i = Math.floor(-halfW / plank) - 1; i * plank < halfW; i++) {
        const [a, b, c] = rolls(place(5, i, row), 3);
        const [gx, gy] = [(i + a * 0.5) * plank, y - 0.012 + b * 0.018];
        ctx.beginPath();
        ctx.moveTo(gx, gy);
        ctx.quadraticCurveTo(gx + plank * 0.25, gy + (c - 0.5) * 0.018, gx + plank * (0.4 + c * 0.3), gy);
        if (c < 0.4) {
          ctx.moveTo(gx + 0.016, gy + 0.004);
          ctx.ellipse(gx, gy + 0.004, 0.016, 0.009, 0, 0, TAU);
        }
        ctx.stroke();
      }

      for (const stretch of here) {
        const { x, col, own, feature, side } = stretch;
        if (x > halfW + 0.3 || x + cell < -halfW - 0.3) continue;
        const spot = spotOf(stretch);
        const tones = [own[5], own[6], own[7]].map((roll) => seen(pick(brights, roll), 1.35));
        if (feature === 'laundry') boxed(spot - 0.24, under - 0.004, 0.48, 0, false, (pen) => drawLaundry(pen, look, tones, own.slice(8, 11)), 0.012);
        if (feature === 'lamp') boxed(spot, under, 0.27, (own[8] - 0.5) * 0.16, false, (pen) => drawLamp(pen, look, tones[0], own[9]), 0.024);
        if (feature === 'bed') boxed(spot, under, 0.4, (own[8] - 0.5) * 0.08, own[9] < 0.5, (pen) => drawBed(pen, look, makeBat(rolls(place(6, col, row), 7), col + row * 2), tones[1], lerpColor(tones[1], pale, 0.55)), 0.014);

        // The group: close together, big and small, some with their wings open
        const bare = feature === 'none';
        const from = x + (side && !bare ? 0.45 : 0.03);
        const until = x + cell - (side || bare ? 0.03 : 0.45);
        const plan = Array.from({ length: 8 }, (_, k) => {
          const looks = rolls(place(7, col, row, k), 12);
          const wrapped = looks[7] < 0.15 + foldedWings * 0.85;
          const size = (k % 2 ? mix(0.17, 0.27, looks[8]) : mix(0.27, 0.31, looks[8])) * (0.35 + 0.65 * batSize);
          return { looks, wrapped, size, room: size * (wrapped ? 0.72 : 1.42), k };
        });
        // As many as fit on this stretch
        const guests: typeof plan = [];
        let used = 0;
        for (const guest of plan) {
          if (used + guest.room > until - from + 0.05) continue;
          guests.push(guest);
          used += guest.room;
        }
        let at = from + (until - from - used) * own[11];
        for (const { looks, wrapped, size, room, k } of guests) {
          const bx = at + room / 2;
          at += room;
          const reach = mix(0.62, 0.72, looks[9]);
          const one = looks[10] < 0.4;
          const [left, right] = wrapped ? [0, 0] : one ? (looks[9] < 0.5 ? [reach + 0.12, 0] : [0, reach + 0.12]) : [reach, reach];
          boxed(bx, under - 0.004, size * batSize ** 0.35, (looks[11] - 0.5) * 0.16, false, (pen) => drawBat(pen, look, makeBat(looks, col * 5 + row * 7 + k), left, right), 0.02);
        }

        // Someone flies in or out of the window
        if (feature === 'window') {
          const looks = rolls(place(8, col, row), 8);
          boxed(spot + (side ? 0.07 : -0.07), y + 0.375, 0.21 * batSize, Math.PI + (side ? 0.3 : -0.3), false, (pen) => drawBat(pen, look, { ...makeBat(looks, col * 5 + row * 7 + 6), mood: 'awake', tilt: side ? -0.2 : 0.2 }, 0.86, 0.86, false), 0.024);
        }
      }
    }
    ctx.restore();
  },
};
