import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, paintBlend, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'drawingSize', label: 'Drawing Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crayonPress', label: 'Crayon Pressure', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'papers', label: 'Papers (plain sheets to all kinds)', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Width of a sheet of paper, as a share of the canvas's short side. */
const SHEET = 0.6;
type Ctx = CanvasRenderingContext2D;
type Spot = readonly [number, number];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** "1 2 3 4" to two spots */
const spots = (text: string): Spot[] => {
  const n = text.trim().split(/\s+/).map(Number);
  return Array.from({ length: n.length / 2 }, (_, i) => [n[i * 2], n[i * 2 + 1]] as const);
};

/** One wax crayon held by an unsteady hand. Draws in sheet units: a sheet is 100 wide. */
class Crayon {
  constructor(
    readonly ctx: Ctx,
    readonly random: Rand,
    /** Pixels per sheet unit */
    private readonly pixels: number,
    private readonly press: number,
    private readonly sheet: string,
  ) {}

  private wobble(points: Spot[], amount: number): Spot[] {
    const [a, b, c, d] = [this.random() * TAU, this.random() * TAU, this.random() * 0.12 + 0.12, this.random() * 0.2 + 0.3];
    let far = 0;
    return points.map(([x, y], i) => {
      if (i > 0) far += Math.hypot(x - points[i - 1][0], y - points[i - 1][1]);
      return [x + (Math.sin(far * c + a) + Math.sin(far * d + b) * 0.4) * amount, y + (Math.sin(far * c * 1.17 + b) + Math.sin(far * d * 0.9 + a) * 0.4) * amount] as const;
    });
  }

  /** Wax sticks to the raised paper grain only, so a stroke is a bundle of broken strands. */
  private wax(color: string, points: Spot[], width: number) {
    if (points.length < 2) return;
    const { ctx, random, press } = this;
    // On small sheets the finest grain could not be seen
    const far = this.pixels < 2;
    const strands = Math.max(2, Math.min(9, Math.round((width * this.pixels) / (far ? 1.7 : 1.35))));
    const grain = Math.max((far ? 1.2 : 1) / this.pixels, width * 0.11);
    const last = points.length - 1;
    ctx.save();
    ctx.globalCompositeOperation = paintBlend(color, this.sheet);
    ctx.globalAlpha = 0.5 + press * 0.3;
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let k = 0; k < strands; k++) {
      const side = strands === 1 ? 0 : (k / (strands - 1)) * 2 - 1;
      const thin = 0.4 + side * side * 1.1;
      const line = Math.max((width / strands) * (1.15 + random() * 0.95), 0.85 / this.pixels);
      ctx.lineWidth = line;
      ctx.setLineDash(
        Array.from({ length: 12 }, (_, i) => (i % 2 ? line * 0.9 + grain * random() * random() * 3 * thin * (1.5 - press) : grain * random() * (1.5 + press * 9))),
      );
      ctx.lineDashOffset = random() * grain * 30;
      const [phase, sway, shift] = [random() * TAU, 0.5 + random() * 0.9, (random() - 0.5) * (width / strands)];
      const trim = width * 0.5 * (1 - Math.sqrt(1 - side * side * 0.96)) + random() * width * 0.12;
      ctx.beginPath();
      for (let i = 0; i <= last; i++) {
        const [px, py] = points[Math.max(0, i - 1)];
        const [qx, qy] = points[Math.min(last, i + 1)];
        const long = Math.hypot(qx - px, qy - py) || 1;
        const [ux, uy] = [(qx - px) / long, (qy - py) / long];
        const off = side * width * 0.46 + shift + Math.sin(i * sway + phase) * width * 0.06;
        const along = i === 0 ? trim : i === last ? -trim : 0;
        const [x, y] = [points[i][0] - uy * off + ux * along, points[i][1] + ux * off + uy * along];
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  /** A curve through the listed spots */
  curve(color: string, text: string, width = 2.7, shaky = 0.5) {
    const p = spots(text);
    const points: Spot[] = [];
    for (let i = 0; i < p.length - 1; i++) {
      const [a, b, c, d] = [p[Math.max(0, i - 1)], p[i], p[i + 1], p[Math.min(p.length - 1, i + 2)]];
      const steps = Math.max(3, Math.min(14, Math.ceil(Math.hypot(c[0] - b[0], c[1] - b[1]) / 2.4)));
      for (let s = i === 0 ? 0 : 1; s <= steps; s++) {
        const t = s / steps;
        const at = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
        points.push([at(0), at(1)]);
      }
    }
    this.wax(color, this.wobble(points, shaky), width);
  }

  /** Straight lines that miss their corners a little and run past them */
  lines(color: string, text: string, closed = false, width = 2.7) {
    const p = spots(text);
    for (let i = 0; i < p.length - (closed ? 0 : 1); i++) {
      const [[ax, ay], [bx, by]] = [p[i], p[(i + 1) % p.length]];
      const long = Math.hypot(bx - ax, by - ay) || 1;
      const [before, after, miss] = [this.random() * 1.6, this.random() * 2.6, (this.random() - 0.5) * 1.4];
      const [ux, uy] = [(bx - ax) / long, (by - ay) / long];
      const steps = Math.max(2, Math.ceil(long / 3));
      const points = Array.from({ length: steps + 1 }, (_, s) => {
        const d = mix(-before, long + after, s / steps);
        return [ax + ux * d - uy * miss, ay + uy * d + ux * miss] as const;
      });
      this.wax(color, this.wobble(points, 0.42), width);
    }
  }

  /** A loop that closes past its own start */
  round(color: string, x: number, y: number, rx: number, ry = rx, width = 2.7) {
    const [turn, drift] = [this.random() * TAU, (this.random() - 0.5) * 0.16];
    const count = Math.max(10, Math.min(30, Math.ceil(rx * 1.6)));
    const points = Array.from({ length: count + 1 }, (_, i) => {
      const t = i / count;
      const a = turn + t * TAU * 1.12;
      const k = 1 + drift * (t - 0.5);
      return [x + Math.cos(a) * rx * k, y + Math.sin(a) * ry * k] as const;
    });
    this.wax(color, this.wobble(points, Math.min(0.5, rx * 0.06)), width);
  }

  /** Fill with one long zigzag that leaves paper free and slips over the outline */
  scribble(color: string, shape: string | Spot[], angle = -0.7, gap = 2.6, width = 2.8) {
    const area = typeof shape === 'string' ? spots(shape) : shape;
    const tilt = angle + (this.random() - 0.5) * 0.3;
    const [cos, sin] = [Math.cos(tilt), Math.sin(tilt)];
    const turned = area.map(([x, y]) => [x * cos + y * sin, -x * sin + y * cos] as const);
    const ys = turned.map(([, y]) => y);
    const [top, end] = [Math.min(...ys), Math.max(...ys)];
    const step = Math.max(gap * mix(1.25, 0.85, this.press), 1.6 / this.pixels);
    const points: Spot[] = [];
    let flip = false;
    for (let y = top + step * 0.4; y < end; y += step * (0.75 + this.random() * 0.5)) {
      const cuts: number[] = [];
      for (let i = 0; i < turned.length; i++) {
        const [[ax, ay], [bx, by]] = [turned[i], turned[(i + 1) % turned.length]];
        if (ay > y !== by > y) cuts.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
      }
      if (cuts.length < 2) continue;
      const slip = () => (this.random() - 0.62) * 3;
      const [from, to] = [Math.min(...cuts) - slip(), Math.max(...cuts) + slip()];
      const row = [from, (from + to) / 2, to].map((x, i) => [x * cos - (y + (i - 1) * step * 0.4) * sin, x * sin + (y + (i - 1) * step * 0.4) * cos] as const);
      points.push(...(flip ? row.reverse() : row));
      flip = !flip;
    }
    this.wax(color, points, width);
  }

  ball(color: string, x: number, y: number, rx: number, ry = rx, gap = 2.6) {
    this.scribble(color, Array.from({ length: 14 }, (_, i) => [x + Math.cos((i / 14) * TAU) * rx, y + Math.sin((i / 14) * TAU) * ry] as const), -0.8, gap);
  }

  /** A short press of the crayon */
  dab(color: string, x: number, y: number, size = 1.3) {
    this.curve(color, `${x - size * 0.5} ${y} ${x + size * 0.4} ${y - size * 0.3} ${x + size * 0.2} ${y + size * 0.6} ${x - size * 0.4} ${y + size * 0.2}`, size * 1.5, 0);
  }
}

interface Box {
  /** Outline crayon */
  line: string;
  sun: string;
  grass: string;
  sky: string;
  red: string;
  /** The rest of the box, in a random order */
  any: string[];
}
type Drawing = (c: Crayon, box: Box) => void;

const cornerSun = (c: Crayon, { sun }: Box, side: number) => {
  c.curve(sun, `${side * 28} -40 ${side * 31} -29 ${side * 39} -23 ${side * 50} -22`, 3.2);
  c.ball(sun, side * 45, -35, 12, 10);
  for (const [x, y, u, v] of [[25, -33, 17, -32], [28, -25, 20, -20], [34, -19, 29, -11], [42, -16, 41, -7]]) c.curve(sun, `${side * x} ${y} ${side * u} ${v}`, 2.8);
};
const cloud = (c: Crayon, color: string, x: number, y: number, s = 1) =>
  c.curve(color, [[-10, 3], [-12, -2], [-7, -5], [-3, -8], [3, -7], [6, -4], [11, -3], [11, 2], [6, 4], [0, 3], [-6, 5], [-10, 3]].map(([u, v]) => `${x + u * s} ${y + v * s}`).join(' '), 2.4);
const grassLine = (c: Crayon, { grass }: Box, y = 31) => {
  let text = '';
  for (let x = -46; x <= 46; x += 3) text += `${x} ${y + 3} ${x + 0.8 + c.random()} ${y - 3 - c.random() * 5} `;
  c.curve(grass, text, 2.6, 0.2);
  c.curve(grass, `-47 ${y + 3} -20 ${y + 2} 10 ${y + 4} 47 ${y + 2}`, 3.4);
};
const flower = (c: Crayon, box: Box, x: number, y: number, h: number, color: string) => {
  c.curve(box.grass, `${x} ${y} ${x + 1} ${y - h / 2} ${x} ${y - h}`, 2.2);
  c.curve(box.grass, `${x} ${y - h * 0.3} ${x + 5} ${y - h * 0.55} ${x + 6} ${y - h * 0.35} ${x} ${y - h * 0.25}`, 1.8);
  for (let i = 0; i < 5; i++) c.round(color, x + Math.cos((i / 5) * TAU) * 4, y - h - 3 + Math.sin((i / 5) * TAU) * 4, 2.5, 2.5, 2);
  c.dab(box.sun, x, y - h - 3, 2.2);
};
const star = (c: Crayon, color: string, x: number, y: number, r: number) =>
  c.lines(color, [0, 2, 4, 1, 3].map((i) => `${x + Math.cos((i / 5) * TAU - 1.57) * r} ${y + Math.sin((i / 5) * TAU - 1.57) * r}`).join(' '), true, 2);
const face = (c: Crayon, color: string, x: number, y: number, r: number, smile = 1) => {
  c.dab(color, x - r * 0.36, y - r * 0.18, r * 0.16 + 0.5);
  c.dab(color, x + r * 0.4, y - r * 0.22, r * 0.16 + 0.5);
  c.curve(color, `${x - r * 0.5} ${y + r * 0.28} ${x} ${y + r * (0.28 + 0.34 * smile)} ${x + r * 0.52} ${y + r * 0.22}`, 1.7, 0.2);
};
/** A hand like a small rake */
const hand = (c: Crayon, color: string, x: number, y: number, side: number) => {
  for (const [u, v] of [[4, -3], [5, 0], [4, 3]]) c.curve(color, `${x} ${y} ${x + side * u} ${y + v}`, 1.5, 0.1);
};

const house: Drawing = (c, box) => {
  cornerSun(c, box, -1);
  c.scribble(box.any[0], '-19 -2 18 -4 19 28 -20 29', 1.4, 3.2);
  c.lines(box.line, '-20 -3 19 -5 20 29 -21 30', true);
  c.scribble(box.red, '-28 -3 -2 -27 26 -5', 0.2, 2.3);
  c.lines(box.red, '-28 -3 -2 -28 27 -5', true, 3);
  // The chimney stands square to the roof, not to the ground
  c.lines(box.line, '9 -19 16 -28 22 -22 15 -13', true);
  c.curve(box.any[1], '20 -27 25 -30 24 -35 29 -35 31 -31 27 -30 30 -36 37 -37 40 -33 36 -32', 2.2);
  c.scribble(box.any[1], '-6 11 5 10 5 29 -6 29', 1.2, 2.2);
  c.lines(box.line, '-6 30 -6 11 5 10 6 30');
  c.dab(box.sun, 2.4, 21, 1.6);
  for (const x of [-14, 12]) {
    c.scribble(box.sky, `${x - 4} 2 ${x + 4} 2 ${x + 4} 10 ${x - 4} 10`, 0, 2.6, 2.2);
    c.lines(box.line, `${x - 4} 2 ${x + 4} 2 ${x + 4} 10 ${x - 4} 10`, true, 2);
    c.lines(box.line, `${x} 2 ${x} 10`, false, 1.6);
    c.lines(box.line, `${x - 4} 6 ${x + 4} 6`, false, 1.6);
  }
  grassLine(c, box, 32);
  flower(c, box, 34, 32, 27, box.red);
  flower(c, box, -34, 32, 14, box.any[1]);
};

const sunFace: Drawing = (c, box) => {
  c.ball(box.sun, 0, 1, 17, 17, 2.1);
  c.round(box.sun, 0, 1, 18, 17, 3.2);
  c.round(box.red, 0, 1, 18.6, 18, 1.8);
  for (let i = 0; i < 13; i++) {
    const a = (i / 13) * TAU;
    const [r0, r1] = [23, 30 + c.random() * 7];
    c.curve(i % 2 ? box.red : box.sun, `${Math.cos(a) * r0} ${1 + Math.sin(a) * r0 * 0.95} ${Math.cos(a + 0.04) * r1} ${1 + Math.sin(a + 0.04) * r1 * 0.95}`, 3.4);
  }
  c.dab(box.line, -6, -4, 2.8);
  c.dab(box.line, 6.4, -5, 3);
  c.curve(box.line, '-8 5 -3 10 4 10 9 4', 2.4);
  c.round(box.red, -11.5, 4, 2.4, 2.2, 1.8);
  c.round(box.red, 12, 3, 2.4, 2.2, 1.8);
  cloud(c, box.sky, -38, -26, 0.9);
  cloud(c, box.sky, 38, 26, 0.95);
  c.curve(box.line, '-46 22 -43 18 -40 22 -37 18 -33 21', 2);
  c.curve(box.line, '32 -27 35 -31 38 -27 41 -31 45 -28', 2);
};

const sixLegCat: Drawing = (c, box) => {
  const coat = box.any[0];
  for (const x of [-17, -9, -1, 8, 16, 24]) {
    const lean = (c.random() - 0.5) * 3;
    c.curve(coat, `${x} 12 ${x + lean} 21 ${x + lean - 1} 28 ${x + lean - 5} 29`, 3.2);
  }
  c.ball(coat, 4, 6, 24, 10, 3);
  c.round(box.line, 4, 6, 25, 11);
  c.curve(coat, '28 1 36 -4 34 -14 41 -20 45 -14 40 -11', 3.6);
  c.ball(coat, -27, -9, 13, 11, 3);
  c.round(box.line, -27, -9, 14, 12);
  c.lines(box.line, '-39 -16 -38 -31 -29 -21');
  c.lines(box.line, '-25 -21 -16 -31 -15 -16');
  c.dab(box.line, -32, -11, 2.4);
  c.dab(box.line, -21, -12, 2.4);
  c.lines(box.red, '-28 -7 -25 -7 -26.6 -5', true, 1.6);
  c.curve(box.line, '-32 -3 -29 0 -26.6 -4 -24 0 -20 -3', 1.7, 0.2);
  for (const [y, v] of [[-7, -9], [-5, -4], [-3, 1]]) {
    c.lines(box.line, `-34 ${y} -47 ${v}`, false, 1.4);
    c.lines(box.line, `-19 ${y} -6 ${v}`, false, 1.4);
  }
  for (const x of [-6, 3, 12, 20]) c.curve(box.line, `${x} -4 ${x + 1.4} 1 ${x} 6`, 2.4);
  c.ball(box.red, 36, 24, 6, 6, 2);
  c.curve(box.red, '32 28 24 33 12 31 2 34 -10 32', 1.6);
  cornerSun(c, box, 1);
};

const person = (c: Crayon, box: Box, x: number, ground: number, h: number, cloth: string, hair: string, dress: boolean) => {
  const head = h * 0.2 + 1.6;
  const top = ground - h + head;
  const [neck, hip] = [top + head, ground - h * 0.26];
  const half = h * 0.13 + 1;
  for (const s of [-1, 1]) {
    c.lines(box.line, `${x + s * half * 0.5} ${hip} ${x + s * half * 0.7} ${ground} ${x + s * (half * 0.7 + 3)} ${ground}`, false, 2.2);
    const reach = x + s * (half + h * 0.15);
    c.curve(box.line, `${x + s * half * 0.5} ${neck + 2} ${reach} ${neck + h * 0.12}`, 2.2);
    hand(c, box.line, reach, neck + h * 0.12, s);
  }
  const shape = dress
    ? `${x} ${neck - 1} ${x + half * 1.8} ${hip + 2} ${x - half * 1.8} ${hip + 2}`
    : `${x - half} ${neck} ${x + half} ${neck} ${x + half} ${hip} ${x - half} ${hip}`;
  c.scribble(cloth, shape, 0.3, 2.3);
  c.lines(cloth, shape, true, 2.4);
  c.round(box.line, x, top, head, head * 1.04, 2.2);
  face(c, box.line, x, top, head);
  if (dress) {
    c.curve(hair, `${x - head} ${top + head} ${x - head * 1.25} ${top - head * 0.4} ${x - head * 0.4} ${top - head * 1.15} ${x + head * 0.5} ${top - head * 1.1} ${x + head * 1.25} ${top - head * 0.3} ${x + head} ${top + head * 1.1}`, 3);
  } else for (let i = -2; i <= 2; i++) c.lines(hair, `${x + i * head * 0.36} ${top - head * 0.85} ${x + i * head * 0.5} ${top - head * 1.4}`, false, 2);
};

const family: Drawing = (c, box) => {
  cornerSun(c, box, 1);
  person(c, box, -34, 30, 48, box.any[0], box.line, false);
  person(c, box, -11, 30, 45, box.red, box.any[1], true);
  person(c, box, 11, 30, 29, box.sky, box.line, false);
  person(c, box, 28, 30, 20, box.sun, box.any[0], true);
  // The dog, drawn last where there was room
  c.round(box.line, 42, 25, 4.4, 3, 2);
  c.round(box.line, 38, 19.6, 2.6, 2.4, 1.8);
  c.lines(box.line, '39 28 39 31 45 28 45 31', false, 1.7);
  grassLine(c, box, 33);
};

const rocket: Drawing = (c, box) => {
  c.scribble(box.any[0], '-1 -30 8 -18 10 8 -10 8 -9 -18', 1.3, 2.7);
  c.curve(box.line, '-10 9 -11 -8 -8 -20 0 -32 8 -20 11 -8 10 9');
  c.lines(box.line, '-11 9 11 9');
  c.scribble(box.red, '-8 -18 0 -31 8 -18', 0, 2, 2.6);
  c.scribble(box.red, '-11 -2 -20 13 -10 9', 0.6, 2.2);
  c.lines(box.red, '-11 -3 -20 14 -10 9', true);
  c.scribble(box.red, '11 -2 21 12 10 9', -0.6, 2.2);
  c.lines(box.red, '11 -3 21 13 10 9', true);
  for (const y of [-11, 0]) {
    c.ball(box.sky, 0, y, 3.4, 3.4, 1.8);
    c.round(box.line, 0, y, 4, 4, 2);
  }
  c.dab(box.line, -1.4, -11.6, 0.9);
  c.dab(box.line, 1.6, -11.6, 0.9);
  c.curve(box.sun, '-7 11 -8 22 -4 17 -3 30 0 20 3 32 4 18 8 24 7 11', 3.2);
  c.curve(box.red, '-3 12 -3 20 0 16 3 21 3 12', 2.8);
  star(c, box.sun, -32, -22, 8);
  star(c, box.sun, 30, -24, 6);
  star(c, box.sun, 38, 14, 7);
  star(c, box.any[1], -36, 6, 5);
  c.ball(box.any[1], 33, -4, 7, 6.6, 2.4);
  c.curve(box.line, '21 1 26 3 36 -4 45 -12 44 -14', 2.2);
  c.curve(box.line, '-46 31 -38 27 -30 32 -22 28', 2);
};

const dinosaur: Drawing = (c, box) => {
  const skin = box.grass;
  const body = '-38 -20 -32 -26 -24 -23 -22 -14 -17 0 -4 -6 10 -5 20 2 30 12 45 13 30 20 20 21 20 30 12 30 11 22 -4 22 -5 30 -13 30 -14 20 -22 12 -29 -8 -32 -13 -39 -14 -38 -20';
  c.scribble(skin, '-34 -23 -26 -22 -22 -12 -17 1 -4 -5 10 -4 20 3 28 14 16 21 -12 21 -22 12 -29 -10', -0.9, 2.7);
  c.curve(box.line, body, 2.8, 0.35);
  for (const [x, y, s] of [[-18, -8, 5], [-11, -7, 6], [-2, -9, 7], [7, -9, 7], [16, -5, 6], [24, 2, 5]]) c.lines(box.red, `${x - s * 0.6} ${y + s * 0.8} ${x} ${y - s * 0.7} ${x + s * 0.7} ${y + s}`, false, 2.6);
  c.dab(box.line, -33, -20, 1.9);
  c.curve(box.line, '-39 -16 -35 -15 -32 -17', 1.8);
  for (const [x, y] of [[-6, 6], [4, 10], [12, 5], [-13, 12]]) c.round(box.any[0], x, y, 2.4, 2.2, 2);
  c.curve(box.any[1], '40 32 39 20 42 8 40 -4', 3.4);
  c.curve(box.grass, '40 -4 32 -8 28 -4 40 -5 36 -14 40 -5 46 -13 40 -5 48 -5', 3);
  grassLine(c, box, 33);
  cornerSun(c, box, -1);
};

const rainbow: Drawing = (c, box) => {
  const bands = [box.red, box.sun, box.grass, box.sky, box.any[0]];
  bands.forEach((color, i) => {
    const r = 38 - i * 5;
    c.curve(color, Array.from({ length: 9 }, (_, k) => `${-Math.cos((k / 8) * Math.PI) * r} ${22 - Math.sin((k / 8) * Math.PI) * r * 1.16}`).join(' '), 4.4, 0.7);
  });
  cloud(c, box.sky, -31, 25, 1.15);
  cloud(c, box.sky, 31, 26, 1.15);
  c.curve(box.red, '0 24 -8 15 -7 9 -2 9 0 13 3 9 8 9 8 15 0 24', 2.8);
  c.ball(box.red, 0, 14, 5, 5, 2.4);
  c.curve(box.line, '-44 -27 -41 -31 -38 -27 -35 -31 -31 -28', 2);
  star(c, box.sun, 40, -28, 6);
};

const queen: Drawing = (c, box) => {
  c.scribble(box.any[0], '0 -4 24 29 -23 29', 0.1, 2.8);
  c.lines(box.any[0], '0 -5 24 30 -23 30', true, 3);
  for (const [x, y] of [[-10, 24], [0, 20], [11, 24], [-4, 10], [6, 11]]) c.dab(box.sun, x, y, 2.4);
  for (const s of [-1, 1]) {
    c.curve(box.line, `${s * 3} 1 ${s * 14} -4 ${s * 23} -9`, 2.4);
    hand(c, box.line, s * 23, -9, s);
    c.curve(box.line, `${s * 7} 30 ${s * 7} 34 ${s * 13} 34`, 3);
    c.curve(box.any[1], `${s * 9} -24 ${s * 13} -14 ${s * 11} -5 ${s * 15} 2`, 3.2);
    c.curve(box.any[1], `${s * 7} -25 ${s * 9} -14 ${s * 8} -4`, 3);
  }
  c.round(box.line, 0, -15, 9.4, 9.6);
  face(c, box.line, 0, -15, 9);
  c.round(box.red, -5.6, -12, 1.5, 1.4, 1.5);
  c.round(box.red, 6, -12, 1.5, 1.4, 1.5);
  c.scribble(box.sun, '-9 -25 9 -25 9 -31 -9 -31', 1.2, 2.2);
  c.lines(box.sun, '-9 -24 -11 -36 -5 -30 0 -37 5 -30 11 -36 9 -24', true, 2.8);
  star(c, box.sun, 34, -20, 7);
  c.lines(box.line, '30 -10 25 8', false, 2);
  flower(c, box, -38, 33, 20, box.red);
  flower(c, box, 40, 33, 13, box.sky);
};

const bus: Drawing = (c, box) => {
  c.scribble(box.sun, '-38 -14 34 -15 37 18 -39 18', 0.12, 3);
  c.lines(box.line, '-38 -15 33 -16 38 4 38 19 -39 19', true, 3);
  for (const [i, x] of [-30, -14, 2].entries()) {
    c.lines(box.line, `${x - 6} -10 ${x + 6} -10 ${x + 6} 3 ${x - 6} 3`, true, 2.2);
    c.round(box.line, x, -2.6, 4, 4.4, 1.8);
    face(c, box.line, x, -2.6, 4.4, i === 1 ? -0.4 : 1);
    c.curve([box.red, box.any[0], box.any[1]][i], `${x - 4} -4 ${x - 2} -8 ${x + 2} -8 ${x + 4} -4`, 2.6);
  }
  c.scribble(box.sky, '16 -10 30 -10 33 3 16 3', 0.4, 2.8);
  c.lines(box.line, '15 -11 30 -11 34 4 15 4', true, 2.2);
  c.curve(box.red, '-38 10 0 9 38 11', 3.2);
  for (const x of [-22, 21]) {
    c.ball(box.line, x, 20, 7, 7, 2);
    c.round(box.line, x, 20, 8, 8, 3);
    c.dab(box.sun, x, 20, 2.6);
  }
  c.lines(box.line, '-48 30 48 30', false, 3);
  cloud(c, box.sky, -26, -28, 0.9);
  cornerSun(c, box, 1);
};

const butterfly: Drawing = (c, box) => {
  for (const s of [-1, 1]) {
    c.ball(box.any[0], s * 17, -11, 13, 11, 2.6);
    c.curve(box.line, `${s * 2} -4 ${s * 9} -23 ${s * 25} -26 ${s * 32} -13 ${s * 22} -2 ${s * 2} 1`, 2.8);
    c.ball(box.sun, s * 13, 11, 8, 8, 2.6);
    c.curve(box.line, `${s * 2} 2 ${s * 18} 2 ${s * 23} 13 ${s * 13} 22 ${s * 4} 15 ${s * 2} 8`, 2.8);
    c.ball(box.red, s * 20, -13, 4, 4, 1.9);
    c.round(box.sky, s * 13, 12, 3, 3, 2.2);
    c.curve(box.line, `${s * 1.5} -15 ${s * 5} -27 ${s * 12} -33 ${s * 13} -29`, 2);
  }
  c.ball(box.line, 0, 2, 3.4, 15, 2);
  c.round(box.line, 0, -13, 4.6, 4.6, 2.4);
  c.curve(box.any[1], '-46 -30 -38 -27 -42 -21 -34 -18 -38 -12', 1.8);
  flower(c, box, -37, 35, 15, box.red);
  flower(c, box, 37, 35, 19, box.any[1]);
  flower(c, box, 20, 35, 8, box.sky);
};

const monster: Drawing = (c, box) => {
  const fur = box.any[0];
  const edge = Array.from({ length: 26 }, (_, i) => {
    const a = (i / 26) * TAU;
    const r = i % 2 ? 1.14 : 0.94;
    return `${Math.cos(a) * 21 * r} ${1 + Math.sin(a) * 23 * r}`;
  });
  c.scribble(fur, Array.from({ length: 14 }, (_, i) => [Math.cos((i / 14) * TAU) * 20, 1 + Math.sin((i / 14) * TAU) * 21] as const), 1, 2.4, 3.2);
  c.lines(fur, edge.join(' '), true, 2.8);
  for (const [x, y, r] of [[-9, -9, 5], [2, -13, 6], [12, -7, 4.4]]) {
    c.round(box.line, x, y, r, r, 2.4);
    c.dab(box.line, x + 0.8, y + 0.6, r * 0.5);
  }
  c.curve(box.line, '-13 4 -6 12 6 12 14 3 0 6 -13 4', 2.6);
  c.lines(box.line, '-8 6 -6 11 -3 7 0 12 3 7 6 11 8 6', false, 1.8);
  for (const [s, y] of [[-1, -6], [1, -6], [-1, 8], [1, 8]]) {
    c.curve(fur, `${s * 21} ${y} ${s * 30} ${y - 5} ${s * 36} ${y - 2 - y * 0.6}`, 3.4);
    hand(c, box.line, s * 36, y - 2 - y * 0.6, s);
  }
  c.lines(box.line, '-9 -21 -13 -34 0 -23 3 -35 10 -21 17 -32', false, 2.4);
  c.curve(box.line, '-8 24 -9 32 -16 32', 3.4);
  c.curve(box.line, '8 24 9 32 16 32', 3.4);
  star(c, box.sun, -38, -26, 6);
  star(c, box.red, 39, 24, 6);
};

const seaFish: Drawing = (c, box) => {
  for (const y of [-31, -25]) c.curve(box.sky, Array.from({ length: 17 }, (_, i) => `${-46 + i * 5.8} ${y + (i % 2 ? 3 : -2)}`).join(' '), 2.8);
  c.scribble(box.any[0], '-28 2 -16 -12 4 -13 20 -2 8 13 -14 14', -0.5, 2.9);
  c.curve(box.line, '22 -2 8 -13 -8 -15 -22 -8 -29 2 -20 13 -4 16 12 10 22 -2 37 -15 36 0 40 15 22 -1', 2.8);
  c.round(box.line, -18, -3, 4, 4, 2);
  c.dab(box.line, -18.6, -2.6, 1.8);
  c.curve(box.line, '-27 5 -22 8 -17 6', 2);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3 - (i % 2); j++) c.curve(box.red, `${-7 + i * 8} ${-9 + j * 7 + (i % 2) * 3} ${-3 + i * 8} ${-5 + j * 7 + (i % 2) * 3} ${-7 + i * 8} ${-2 + j * 7 + (i % 2) * 3}`, 2.2);
  for (const [x, y, s] of [[-36, -8, 2], [-39, -15, 3], [-35, -20, 1.7]]) c.round(box.sky, x, y, s, s, 1.7);
  c.curve(box.grass, '-40 34 -44 26 -38 20 -42 12', 3.2);
  c.curve(box.grass, '-33 34 -30 27 -35 22', 3);
  c.curve(box.sun, '-47 33 -20 31 10 34 47 31', 3.6);
  c.round(box.red, 28, 25, 6, 3.6, 2.4);
  c.lines(box.red, '33 25 40 21 40 29', true, 2.2);
  c.dab(box.line, 25, 24.4, 1.2);
};

const appleTree: Drawing = (c, box) => {
  c.scribble(box.any[1], '-14 6 -5 6 -4 31 -16 31', 1.5, 2.3);
  c.lines(box.line, '-14 4 -16 31', false);
  c.lines(box.line, '-4 4 -3 31', false);
  c.ball(box.grass, -10, -13, 22, 16, 2.6);
  c.curve(box.grass, '-32 -4 -37 -13 -29 -18 -27 -29 -16 -28 -8 -35 2 -28 12 -26 13 -16 18 -9 12 -1 4 0 -4 5 -14 2 -22 4 -32 -4', 3.4);
  for (const [x, y] of [[-24, -14], [-13, -22], [-1, -14], [-14, -6], [5, -20], [6, -7]]) {
    c.ball(box.red, x, y, 3, 3, 1.7);
    c.lines(box.line, `${x} ${y - 3} ${x + 1.4} ${y - 6}`, false, 1.4);
  }
  c.lines(box.line, '14 -8 26 14', false, 1.8);
  c.lines(box.line, '19 -10 33 12', false, 1.8);
  c.lines(box.any[0], '23 14 36 11', false, 3);
  person(c, box, 30, 18, 24, box.any[0], box.line, true);
  grassLine(c, box, 33);
  c.curve(box.line, '34 -30 37 -34 40 -30 43 -34 47 -31', 2);
};

const DRAWINGS: Drawing[] = [house, sixLegCat, rocket, family, dinosaur, sunFace, bus, rainbow, monster, queen, seaFish, butterfly, appleTree];

/** A crayon lying on the table, about 100 long, pointing right. */
function drawStick(ctx: Ctx, color: string, line: string, paper: string) {
  const outline = () => {
    ctx.beginPath();
    ctx.moveTo(-50, -8);
    ctx.lineTo(26, -8);
    ctx.lineTo(30, -6);
    ctx.lineTo(48, -2.4);
    ctx.quadraticCurveTo(52, 0, 48, 2.4);
    ctx.lineTo(30, 6);
    ctx.lineTo(26, 8);
    ctx.lineTo(-50, 8);
    ctx.quadraticCurveTo(-53, 0, -50, -8);
    ctx.closePath();
  };
  ctx.save();
  ctx.translate(2, 4);
  outline();
  ctx.fillStyle = withAlpha('#000000', 0.2);
  ctx.fill();
  ctx.restore();
  outline();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.fillStyle = lerpColor(color, paper, 0.42);
  ctx.fillRect(-40, -9, 58, 18);
  ctx.fillStyle = line;
  for (const x of [-37, 12]) ctx.fillRect(x, -9, 3, 18);
  ctx.beginPath();
  ctx.ellipse(-11, 0, 15, 4.6, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = withAlpha('#ffffff', 0.3);
  ctx.fillRect(-54, -5.4, 82, 2.6);
  ctx.fillStyle = withAlpha('#000000', 0.16);
  ctx.fillRect(-54, 3.6, 104, 6);
  ctx.restore();
}

// scheme-mode: semantic — bg for the wall, paper tints of it, the palette as the crayon box
export const crayonKidDrawings: PatternGenerator = {
  name: 'crayon-kid-drawings',
  displayName: 'Crayon Kid Drawings',
  description:
    "Children's drawings in thick wax crayon taped up on a wall: a house, a smiling sun, a cat with six legs, a family, a rocket, a dinosaur, a bus, a monster and a rainbow, scribbled on plain, lined, squared and coloured paper.",
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const drawingSize = getParam(options, paramDefs, 'drawingSize');
    const crayonPress = getParam(options, paramDefs, 'crayonPress');
    const papers = getParam(options, paramDefs, 'papers');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const placeOf = forkPlaces(rand);

    const strongest = fgColors.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const [light, ink] = night ? [strongest, bg] : [bg, strongest];
    const colors = [...new Set(withoutColor(fgColors, strongest).filter((color) => contrastRatio(color, bg) >= 1.25))];
    for (const t of [0.35, 0.6, 0.15]) if (colors.length < 3) colors.push(lerpColor(strongest, bg, t));

    // Wall behind the sheets
    const wall = lerpColor(bg, colors[Math.floor(whole() * colors.length)], night ? 0.16 : 0.3);
    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, width, height);

    // Sheets shrink more slowly once they get small, so the drawings stay readable.
    const size = SHEET * drawingSize * Math.hypot(Math.min(width, height) / granularity, 200) * 0.955;
    const plain = night ? lerpColor(bg, light, 0.07) : lerpColor(bg, '#ffffff', 0.55);
    const boxFor = (sheet: string, random: Rand): Box => {
      const rolls = Array.from({ length: 8 }, random);
      const line = contrastingColor(sheet, [ink, light], 3);
      const seen = colors.filter((color) => contrastRatio(color, sheet) >= 1.5);
      while (seen.length < 3) seen.push(lerpColor(line, sheet, [0, 0.3, 0.5][seen.length]));
      const order = seen.map((color, i) => ({ color, key: rolls[i % 8] + i * 0.001 })).sort((p, q) => p.key - q.key);
      return {
        line,
        sun: nearestHue(seen, 45),
        grass: nearestHue(seen, 135),
        sky: nearestHue(seen, 212),
        red: nearestHue(seen, 6),
        any: order.map(({ color }) => color),
      };
    };

    const [slideX, slideY, first] = [whole(), whole(), Math.floor(whole() * DRAWINGS.length)];
    const visible = pictureTest(options, { unit: size });
    const px = size / 100;

    const drawSheet = (x: number, y: number, kind: number, random: Rand) => {
      const [turn, sort, tint, tapeA, tapeB, grow, fold, mirror] = Array.from({ length: 8 }, random);
      const own = forkRand(random);
      const tone = colors[Math.floor(tint * colors.length)];
      // 0 plain, 1 coloured, 2 lined, 3 squared, 4 the opposite tone
      const kindOfPaper = sort > papers ? 0 : 1 + Math.floor(((sort / Math.max(papers, 0.01)) * 97) % 1 * 3.7);
      const sheet = kindOfPaper === 1 ? lerpColor(plain, tone, night ? 0.24 : 0.3) : kindOfPaper === 4 ? lerpColor(strongest, bg, night ? 0.08 : 0.1) : plain;
      const box = boxFor(sheet, own);
      const [w, h] = [100, 76];
      ctx.save();
      ctx.translate(x * size, y * size);
      ctx.rotate((turn - 0.5) * 0.36);
      ctx.scale(px * mix(0.94, 1.06, grow), px * mix(0.94, 1.06, grow));
      for (const [shift, alpha] of [[2.4, 0.1], [1, 0.16]]) {
        ctx.fillStyle = withAlpha('#000000', night ? alpha * 1.8 : alpha);
        ctx.fillRect(-w / 2 + shift * 0.6, -h / 2 + shift, w, h);
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(-w / 2, -h / 2, w, h);
      ctx.fillStyle = sheet;
      ctx.fill();
      ctx.clip();
      const rule = lerpColor(sheet, box.sky, 0.38);
      ctx.strokeStyle = rule;
      ctx.lineWidth = Math.max(0.45, 0.8 / px);
      ctx.beginPath();
      if (kindOfPaper === 2) {
        for (let v = -30; v < 38; v += 6) {
          ctx.moveTo(-50, v);
          ctx.lineTo(50, v);
        }
        ctx.stroke();
        ctx.strokeStyle = lerpColor(sheet, box.red, 0.5);
        ctx.beginPath();
        ctx.moveTo(-42, -40);
        ctx.lineTo(-42, 40);
      } else if (kindOfPaper === 3) {
        for (let v = -50; v <= 50; v += 6.25) {
          ctx.moveTo(v, -40);
          ctx.lineTo(v, 40);
          ctx.moveTo(-50, v);
          ctx.lineTo(50, v);
        }
      }
      ctx.stroke();
      if (fold < 0.5) {
        // Once folded for a pocket
        ctx.fillStyle = withAlpha(fold < 0.25 ? '#000000' : '#ffffff', night ? 0.1 : 0.05);
        if (fold < 0.25) ctx.fillRect(-50 + fold * 160 + 30, -40, 100, 80);
        else ctx.fillRect(-50, -40 + fold * 60, 100, 80);
      }
      ctx.save();
      if (mirror < 0.5) ctx.scale(-1, 1);
      ctx.scale(0.95, 0.95);
      const crayon = new Crayon(ctx, own, px, crayonPress, sheet);
      DRAWINGS[kind](crayon, box);
      ctx.restore();
      // Paper grain: specks where the wax has skipped
      const specks = Math.min(1500, Math.round((w * h * px * px) / 34));
      const speck = Math.max(1.05 / px, 0.34);
      ctx.fillStyle = withAlpha(sheet, mix(0.75, 0.4, crayonPress));
      ctx.beginPath();
      for (let i = 0; i < specks; i++) ctx.rect((own() - 0.5) * w, (own() - 0.5) * h, speck * (0.6 + own() * 1.3), speck * (0.6 + own()));
      ctx.fill();
      ctx.restore();

      // Tape
      const strips: [number, number, number][] = tapeA < 0.45 ? [[(tapeB - 0.5) * 30, -38, (tapeA - 0.2) * 0.8]] : [[-46, -35, -0.72 + tapeB * 0.2], [46, -35, 0.72 - tapeA * 0.2]];
      const tape = lerpColor(light, tone, 0.45);
      for (const [tx, ty, a] of strips) {
        ctx.save();
        ctx.translate(tx, ty);
        ctx.rotate(a);
        ctx.fillStyle = withAlpha(tape, 0.82);
        ctx.beginPath();
        ctx.moveTo(-11, -3.6);
        ctx.lineTo(11, -3.6);
        for (let i = 0; i < 4; i++) ctx.lineTo(i % 2 ? 11 : 10, -3.6 + (i + 1) * 1.8);
        ctx.lineTo(-11, 3.6);
        for (let i = 0; i < 4; i++) ctx.lineTo(i % 2 ? -11 : -10, 3.6 - (i + 1) * 1.8);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    const step = { x: 0.98, y: 0.745 };
    for (const layer of [0, 1]) {
      const spread = layer === 0 ? 1 : 1.9;
      const rows = Math.ceil(height / size / (step.y * spread) / 2) + 2;
      const cols = Math.ceil(width / size / (step.x * spread) / 2) + 2;
      for (let row = -rows; row <= rows; row++) {
        for (let col = -cols; col <= cols; col++) {
          const random = placeOf(layer, row, col);
          const x = (col + slideX + (Math.abs(row) % 2) * 0.5 + layer * 0.3 + (random() - 0.5) * 0.18) * step.x * spread;
          const y = (row + slideY + layer * 0.5 + (random() - 0.5) * 0.18) * step.y * spread;
          const skip = random();
          if ((layer === 1 && skip > 0.55) || !visible(x, y, 0.72)) continue;
          const kind = (((col * 3 + row * 5 + layer * 6 + first) % DRAWINGS.length) + DRAWINGS.length) % DRAWINGS.length;
          drawSheet(x, y, kind, random);
        }
      }
    }
    // Crayons left lying about
    const rows = Math.ceil(height / size / 0.8 / 2) + 1;
    const cols = Math.ceil(width / size / 0.8 / 2) + 1;
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const [chance, dx, dy, turn, tint, long] = Array.from({ length: 6 }, placeOf(7, row, col));
        const [x, y] = [(col + dx) * 0.8, (row + dy) * 0.8];
        if (chance > 0.42 || !visible(x, y, 0.2)) continue;
        ctx.save();
        ctx.translate(x * size, y * size);
        ctx.rotate(turn * TAU);
        ctx.scale(px * mix(0.24, 0.36, long), px * 0.36);
        const color = colors[Math.floor(tint * colors.length)];
        drawStick(ctx, color, contrastingColor(color, [ink, light], 2), light);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
