import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { enterVisibleFrame, forkPlaces, forkRand, nearestHue, withoutColor, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'layersDeep', label: 'Paper Layers', min: 4, max: 8, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'treeTwist', label: 'Tree Twist', min: 0.3, max: 1.4, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'characters', label: 'Characters (few to many)', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** Width of one story: wolf, child on the bridge, fox. Shares of the canvas's short side. */
const STORY = 2.1;

/**
 * One sheet of paper. It records outlines like a canvas path and is filled in
 * one go, so its shadow and its rim follow the outline of the whole sheet.
 */
class Sheet {
  private parts: { points: number[]; hole: boolean }[] = [];
  private points: number[] = [];
  private hole = false;
  private x = 0;
  private y = 0;
  private frame = [1, 0, 0, 1, 0, 0];

  within(x: number, y: number, sx: number, sy: number, turn: number, draw: () => void) {
    const [a, b, c, d, e, f] = this.frame;
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    this.frame = [
      (a * cos + c * sin) * sx, (b * cos + d * sin) * sx,
      (c * cos - a * sin) * sy, (d * cos - b * sin) * sy,
      a * x + c * y + e, b * x + d * y + f,
    ];
    draw();
    this.closePath();
    this.frame = [a, b, c, d, e, f];
  }

  /** Cut a hole. It has to lie inside a single shape. */
  cut(draw: () => void) {
    this.closePath();
    this.hole = true;
    draw();
    this.closePath();
    this.hole = false;
  }

  private add(x: number, y: number) {
    const [a, b, c, d, e, f] = this.frame;
    this.points.push(a * x + c * y + e, b * x + d * y + f);
    [this.x, this.y] = [x, y];
  }
  moveTo(x: number, y: number) {
    this.closePath();
    this.add(x, y);
  }
  lineTo(x: number, y: number) {
    this.add(x, y);
  }
  quadraticCurveTo(cx: number, cy: number, x: number, y: number) {
    const { x: x0, y: y0 } = this;
    for (let i = 1; i <= 7; i++) {
      const t = i / 7;
      const u = 1 - t;
      this.add(u * u * x0 + 2 * u * t * cx + t * t * x, u * u * y0 + 2 * u * t * cy + t * t * y);
    }
  }
  bezierCurveTo(ax: number, ay: number, bx: number, by: number, x: number, y: number) {
    const { x: x0, y: y0 } = this;
    for (let i = 1; i <= 9; i++) {
      const t = i / 9;
      const u = 1 - t;
      this.add(
        u * u * u * x0 + 3 * u * u * t * ax + 3 * u * t * t * bx + t * t * t * x,
        u * u * u * y0 + 3 * u * u * t * ay + 3 * u * t * t * by + t * t * t * y,
      );
    }
  }
  oval(x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.closePath();
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    for (let i = 0; i < 18; i++) {
      const [px, py] = [Math.cos((i / 18) * TAU) * rx, Math.sin((i / 18) * TAU) * ry];
      this.add(x + px * cos - py * sin, y + px * sin + py * cos);
    }
    this.closePath();
  }
  polygon(...corners: [number, number][]) {
    this.closePath();
    for (const [x, y] of corners) this.add(x, y);
    this.closePath();
  }
  /** Band through `path` with a width at every point. */
  ribbon(path: readonly Point[], width: (t: number) => number) {
    this.closePath();
    const last = path.length - 1;
    const edge = (i: number, side: number) => {
      const [a, b] = [path[Math.max(0, i - 1)], path[Math.min(last, i + 1)]];
      const long = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const w = (width(i / last) / 2) * side;
      this.add(path[i].x - ((b.y - a.y) / long) * w, path[i].y + ((b.x - a.x) / long) * w);
    };
    for (let i = 0; i <= last; i++) edge(i, 1);
    for (let i = last; i >= 0; i--) edge(i, -1);
    this.closePath();
  }
  /** Limb with round ends that is thicker at its root. */
  limb(ax: number, ay: number, bx: number, by: number, wa: number, wb: number) {
    this.closePath();
    const turn = Math.atan2(by - ay, bx - ax);
    for (let i = 0; i <= 6; i++) {
      const a = turn + Math.PI / 2 + (i / 6) * Math.PI;
      this.add(ax + Math.cos(a) * wa, ay + Math.sin(a) * wa);
    }
    for (let i = 0; i <= 6; i++) {
      const a = turn - Math.PI / 2 + (i / 6) * Math.PI;
      this.add(bx + Math.cos(a) * wb, by + Math.sin(a) * wb);
    }
    this.closePath();
  }
  closePath() {
    if (this.points.length >= 6) this.parts.push({ points: this.points, hole: this.hole });
    this.points = [];
  }
  /** All shapes wind one way and all holes the other, so overlapping shapes join. */
  fill(ctx: CanvasRenderingContext2D, color: string, dx = 0, dy = 0) {
    this.closePath();
    ctx.beginPath();
    for (const { points, hole } of this.parts) {
      let area = 0;
      for (let i = 0; i < points.length; i += 2) {
        const j = (i + 2) % points.length;
        area += points[i] * points[j + 1] - points[j] * points[i + 1];
      }
      const forward = area > 0 !== hole;
      for (let i = 0; i < points.length; i += 2) {
        const j = forward ? i : points.length - 2 - i;
        if (i === 0) ctx.moveTo(points[j] + dx, points[j + 1] + dy);
        else ctx.lineTo(points[j] + dx, points[j + 1] + dy);
      }
      ctx.closePath();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
}

// ── Characters. Feet at (0, 0), about 1 tall, looking right. ────────────────

function cutWolf(p: Sheet, stride: number) {
  const step = (stride - 0.5) * 0.16;
  p.ribbon([{ x: -0.46, y: -0.62 }, { x: -0.66, y: -0.6 }, { x: -0.82, y: -0.46 }, { x: -0.92, y: -0.28 }, { x: -1.04, y: -0.18 }], (t) => 0.1 + Math.sin(Math.min(1, t * 1.1) * Math.PI * 0.9) * 0.15 - t * 0.08);
  p.moveTo(-0.54, -0.52);
  p.bezierCurveTo(-0.6, -0.66, -0.48, -0.74, -0.36, -0.73);
  p.bezierCurveTo(-0.16, -0.72, 0.0, -0.68, 0.14, -0.76);
  p.lineTo(0.17, -0.84);
  p.lineTo(0.25, -0.83);
  p.lineTo(0.29, -0.93);
  p.lineTo(0.36, -0.92);
  p.lineTo(0.4, -1.01);
  p.lineTo(0.47, -1.02);
  p.lineTo(0.46, -1.2);
  p.lineTo(0.56, -1.08);
  p.lineTo(0.6, -1.2);
  p.lineTo(0.65, -1.05);
  p.bezierCurveTo(0.74, -1.02, 0.82, -0.94, 0.98, -0.9);
  p.quadraticCurveTo(1.03, -0.87, 0.99, -0.83);
  p.lineTo(0.8, -0.81);
  p.lineTo(0.92, -0.755);
  p.quadraticCurveTo(0.8, -0.72, 0.68, -0.75);
  p.lineTo(0.64, -0.68);
  p.lineTo(0.59, -0.69);
  p.lineTo(0.56, -0.58);
  p.lineTo(0.51, -0.59);
  p.lineTo(0.46, -0.45);
  p.bezierCurveTo(0.28, -0.36, 0.04, -0.42, -0.16, -0.48);
  p.bezierCurveTo(-0.3, -0.44, -0.46, -0.42, -0.54, -0.52);
  for (const [root, dx, near] of [[0.34, step, true], [0.24, -step, false]] as const) {
    p.limb(root, -0.52, root + 0.03 + dx, -0.26, 0.12, 0.05);
    p.limb(root + 0.03 + dx, -0.26, root + dx * 1.7, -0.04, 0.05, 0.034);
    p.limb(root + dx * 1.7, -0.035, root + 0.09 + dx * 1.7, -0.025, 0.034, 0.026);
    if (near) p.limb(root - 0.02, -0.6, root + 0.02, -0.44, 0.14, 0.1);
  }
  for (const [root, dx] of [[-0.38, -step], [-0.44, step * 1.2 + 0.03]]) {
    p.limb(root, -0.56, root + 0.05 + dx, -0.34, 0.15, 0.06);
    p.limb(root + 0.05 + dx, -0.33, root - 0.09 + dx * 1.4, -0.19, 0.055, 0.036);
    p.limb(root - 0.09 + dx * 1.4, -0.19, root - 0.04 + dx * 1.6, -0.03, 0.036, 0.03);
    p.limb(root - 0.04 + dx * 1.6, -0.03, root + 0.05 + dx * 1.6, -0.025, 0.032, 0.026);
  }
  p.cut(() => p.polygon([0.66, -0.985], [0.745, -0.94], [0.69, -0.945]));
}

/** Child in a hooded cape. The lantern hangs at LANTERN; its light is painted later. */
const LANTERN = { x: 0.5, y: -0.46 };

function cutChild(p: Sheet, stride: number) {
  const step = 0.05 + stride * 0.05;
  for (const dx of [-step, step]) {
    p.limb(dx * 0.4 - 0.03, -0.26, dx - 0.02, -0.06, 0.055, 0.04);
    p.limb(dx - 0.02, -0.045, dx + 0.08, -0.035, 0.045, 0.034);
  }
  // Cape with a scalloped hem
  p.moveTo(-0.1, -0.72);
  p.bezierCurveTo(-0.2, -0.56, -0.24, -0.34, -0.36, -0.2);
  p.quadraticCurveTo(-0.28, -0.2, -0.24, -0.15);
  p.quadraticCurveTo(-0.16, -0.2, -0.1, -0.15);
  p.quadraticCurveTo(-0.02, -0.19, 0.04, -0.15);
  p.quadraticCurveTo(0.1, -0.19, 0.19, -0.18);
  p.bezierCurveTo(0.17, -0.38, 0.16, -0.56, 0.12, -0.7);
  p.closePath();
  // Pointed hood, face in profile
  p.moveTo(-0.27, -1.06);
  p.bezierCurveTo(-0.16, -1.1, -0.04, -1.1, 0.04, -1.05);
  p.bezierCurveTo(0.1, -1.01, 0.12, -0.96, 0.11, -0.93);
  p.lineTo(0.135, -0.9);
  p.lineTo(0.185, -0.862);
  p.lineTo(0.145, -0.845);
  p.lineTo(0.155, -0.815);
  p.lineTo(0.14, -0.8);
  p.quadraticCurveTo(0.14, -0.765, 0.08, -0.765);
  p.lineTo(0.13, -0.68);
  p.lineTo(-0.13, -0.68);
  p.bezierCurveTo(-0.17, -0.76, -0.19, -0.9, -0.17, -0.96);
  p.quadraticCurveTo(-0.2, -1.02, -0.27, -1.06);
  p.closePath();
  // Raised arm, lantern frame
  p.limb(0.04, -0.6, 0.27, -0.56, 0.06, 0.04);
  p.limb(0.27, -0.56, 0.48, -0.66, 0.036, 0.026);
  const { x, y } = LANTERN;
  p.ribbon([{ x: x - 0.045, y: y - 0.1 }, { x: x - 0.02, y: y - 0.2 }, { x: x + 0.02, y: y - 0.2 }, { x: x + 0.045, y: y - 0.1 }], () => 0.016);
  p.polygon([x - 0.085, y - 0.08], [x - 0.04, y - 0.135], [x + 0.04, y - 0.135], [x + 0.085, y - 0.08]);
  p.polygon([x - 0.075, y + 0.1], [x + 0.075, y + 0.1], [x + 0.075, y + 0.135], [x - 0.075, y + 0.135]);
  for (const dx of [-0.066, 0, 0.066]) p.polygon([x + dx - 0.009, y - 0.09], [x + dx + 0.009, y - 0.09], [x + dx + 0.009, y + 0.11], [x + dx - 0.009, y + 0.11]);
}

function cutFox(p: Sheet) {
  // Bushy tail with a cut tip
  const tail = [{ x: -0.2, y: -0.12 }, { x: -0.5, y: -0.04 }, { x: -0.72, y: -0.2 }, { x: -0.72, y: -0.46 }, { x: -0.6, y: -0.66 }, { x: -0.56, y: -0.8 }];
  const smooth: Point[] = [];
  for (let i = 0; i < tail.length - 1; i++) {
    const [a, b, c, d] = [tail[Math.max(0, i - 1)], tail[i], tail[i + 1], tail[Math.min(tail.length - 1, i + 2)]];
    for (let k = 0; k < 5; k++) {
      const t = k / 5;
      const mix = (q: number, r: number, s: number, u: number) => 0.5 * (2 * r + (s - q) * t + (2 * q - 5 * r + 4 * s - u) * t * t + (3 * r - q - 3 * s + u) * t * t * t);
      smooth.push({ x: mix(a.x, b.x, c.x, d.x), y: mix(a.y, b.y, c.y, d.y) });
    }
  }
  smooth.push(tail[tail.length - 1]);
  p.ribbon(smooth, (t) => 0.08 + 0.24 * Math.sin(Math.min(1, t) ** 1.2 * Math.PI) * (1 - t * 0.2) - t * 0.06);
  p.cut(() => p.polygon([-0.79, -0.5], [-0.72, -0.545], [-0.68, -0.51], [-0.62, -0.555], [-0.565, -0.52], [-0.565, -0.5], [-0.62, -0.53], [-0.68, -0.485], [-0.72, -0.52]));
  // Sitting body
  p.moveTo(0.08, -0.74);
  p.bezierCurveTo(-0.1, -0.62, -0.28, -0.34, -0.26, -0.08);
  p.quadraticCurveTo(-0.24, 0.0, -0.14, 0.0);
  p.lineTo(0.12, 0.0);
  p.bezierCurveTo(0.2, -0.1, 0.24, -0.4, 0.28, -0.62);
  p.closePath();
  p.limb(0.2, -0.42, 0.22, -0.05, 0.07, 0.035);
  p.limb(0.21, -0.035, 0.31, -0.028, 0.038, 0.028);
  p.limb(0.1, -0.3, 0.13, -0.04, 0.07, 0.035);
  p.limb(0.13, -0.035, 0.2, -0.028, 0.036, 0.026);
  // Head
  p.moveTo(0.02, -0.76);
  p.bezierCurveTo(0.0, -0.86, 0.06, -0.94, 0.12, -0.97);
  p.lineTo(0.08, -1.18);
  p.lineTo(0.24, -1.03);
  p.lineTo(0.3, -1.17);
  p.lineTo(0.36, -0.98);
  p.bezierCurveTo(0.42, -0.94, 0.5, -0.86, 0.62, -0.82);
  p.quadraticCurveTo(0.65, -0.79, 0.61, -0.77);
  p.bezierCurveTo(0.5, -0.72, 0.4, -0.7, 0.34, -0.64);
  p.bezierCurveTo(0.26, -0.56, 0.08, -0.6, 0.02, -0.76);
  p.closePath();
  p.cut(() => p.polygon([0.36, -0.88], [0.44, -0.84], [0.38, -0.845]));
}

function cutStag(p: Sheet) {
  p.moveTo(-0.44, -0.6);
  p.bezierCurveTo(-0.3, -0.7, 0.0, -0.62, 0.16, -0.68);
  p.bezierCurveTo(0.24, -0.76, 0.28, -0.88, 0.34, -0.96);
  p.bezierCurveTo(0.4, -1.0, 0.5, -0.96, 0.62, -0.86);
  p.quadraticCurveTo(0.62, -0.8, 0.56, -0.8);
  p.lineTo(0.44, -0.82);
  p.bezierCurveTo(0.42, -0.68, 0.38, -0.54, 0.28, -0.44);
  p.bezierCurveTo(0.1, -0.38, -0.14, -0.4, -0.3, -0.42);
  p.bezierCurveTo(-0.44, -0.4, -0.52, -0.5, -0.44, -0.6);
  p.limb(-0.46, -0.6, -0.54, -0.5, 0.03, 0.016);
  p.polygon([0.34, -0.95], [0.2, -0.98], [0.32, -0.9]);
  for (const [x, dx] of [[0.24, 0.02], [0.18, -0.06], [-0.34, -0.04], [-0.38, 0.06]]) {
    p.limb(x, -0.48, x + dx * 0.5, -0.26, 0.055, 0.024);
    p.limb(x + dx * 0.5, -0.26, x + dx, -0.01, 0.022, 0.016);
  }
  for (const side of [0, 1]) {
    const lean = side * 0.08;
    p.ribbon([{ x: 0.38, y: -0.96 }, { x: 0.3 + lean, y: -1.1 }, { x: 0.22 + lean * 1.5, y: -1.28 }, { x: 0.3 + lean * 2, y: -1.46 }], (t) => 0.036 - t * 0.022);
    p.ribbon([{ x: 0.31 + lean, y: -1.08 }, { x: 0.42 + lean, y: -1.14 }, { x: 0.46 + lean, y: -1.24 }], (t) => 0.028 - t * 0.018);
    p.ribbon([{ x: 0.24 + lean * 1.4, y: -1.24 }, { x: 0.12 + lean, y: -1.3 }, { x: 0.08 + lean, y: -1.4 }], (t) => 0.026 - t * 0.016);
  }
}

function cutOwl(p: Sheet) {
  p.moveTo(-0.3, -0.98);
  p.quadraticCurveTo(-0.2, -0.86, 0, -0.86);
  p.quadraticCurveTo(0.2, -0.86, 0.3, -0.98);
  p.bezierCurveTo(0.42, -0.72, 0.42, -0.24, 0.12, -0.02);
  p.lineTo(0.06, 0.2);
  p.lineTo(-0.06, 0.2);
  p.lineTo(-0.12, -0.02);
  p.bezierCurveTo(-0.42, -0.24, -0.42, -0.72, -0.3, -0.98);
  p.closePath();
  p.cut(() => p.polygon([-0.035, -0.54], [0.035, -0.54], [0, -0.45]));
  for (const [x, y] of [[-0.12, -0.34], [0, -0.34], [0.12, -0.34], [-0.06, -0.24], [0.06, -0.24]]) {
    p.cut(() => {
      p.moveTo(x - 0.04, y);
      p.quadraticCurveTo(x, y + 0.05, x + 0.04, y);
      p.quadraticCurveTo(x, y + 0.02, x - 0.04, y);
    });
  }
}

interface Glow {
  x: number;
  y: number;
  r: number;
  kind: 'lantern' | 'window' | 'eye';
}

/** Castle on (0, 0), 1 tall. Lit windows are returned as glows. */
function cutCastle(p: Sheet, random: Rand): Glow[] {
  const glows: Glow[] = [];
  const tower = (x: number, half: number, top: number, roof: number) => {
    p.polygon([x - half, 0.1], [x - half, -top], [x + half, -top], [x + half, 0.1]);
    p.polygon([x - half * 1.28, -top - 0.03], [x - half * 1.28, -top + 0.02], [x + half * 1.28, -top + 0.02], [x + half * 1.28, -top - 0.03]);
    p.moveTo(x - half * 1.4, -top - 0.02);
    p.quadraticCurveTo(x - half * 0.3, -top - roof * 0.5, x, -top - roof);
    p.quadraticCurveTo(x + half * 0.3, -top - roof * 0.5, x + half * 1.4, -top - 0.02);
    p.closePath();
    p.limb(x, -top - roof, x, -top - roof - 0.06, 0.007, 0.006);
    p.polygon([x, -top - roof - 0.065], [x + 0.08, -top - roof - 0.045], [x, -top - roof - 0.022]);
    glows.push({ x, y: -top + 0.09, r: half * 0.32, kind: 'window' });
  };
  const wall = (from: number, to: number, top: number) => {
    p.polygon([from, 0.1], [from, -top], [to, -top], [to, 0.1]);
    const teeth = Math.round((to - from) / 0.055);
    const w = (to - from) / teeth;
    for (let i = 0; i < teeth; i++) {
      const x = from + (i + 0.5) * w;
      p.polygon([x - w * 0.3, -top + 0.01], [x - w * 0.3, -top - 0.035], [x + w * 0.3, -top - 0.035], [x + w * 0.3, -top + 0.01]);
    }
  };
  const tall = random() * 0.1;
  wall(-0.42, 0.42, 0.26);
  wall(-0.2, 0.22, 0.42);
  tower(-0.42, 0.075, 0.36, 0.2);
  tower(0.43, 0.085, 0.42 + tall * 0.5, 0.22);
  tower(-0.17, 0.065, 0.56 + tall, 0.22);
  tower(0.2, 0.06, 0.5, 0.2);
  tower(0.02, 0.085, 0.68 - tall * 0.4, 0.3);
  for (const x of [-0.28, 0.3]) glows.push({ x, y: -0.14, r: 0.022, kind: 'window' });
  glows.push({ x: 0.02, y: -0.06, r: 0.045, kind: 'window' });
  return glows;
}

// ── Trees ───────────────────────────────────────────────────────────────────

interface TreePlan {
  x: number;
  y: number;
  height: number;
  twist: number;
  /** Smallest branch width in pixels that is still cut. */
  finest: number;
  leafy: number;
  /** Side of a bare bough where an owl can sit, 0 for none. */
  perch: number;
}

/** A crooked tree in one piece. Returns the place on its bare bough. */
function cutTree(p: Sheet, plan: TreePlan, random: Rand): Point {
  const { x, y, height, twist, finest, leafy, perch } = plan;
  const [lean, phase, period, thick, knot] = Array.from({ length: 5 }, random);
  const steps = 26;
  const trunk: Point[] = [];
  const angles: number[] = [];
  let [px, py] = [x, y + height * 0.03];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const angle = -Math.PI / 2 + (lean - 0.5) * 0.3 + Math.sin(t * (4.2 + period * 3) + phase * TAU) * 0.42 * twist * Math.min(1, t * 2.4 + 0.15);
    angles.push(angle);
    trunk.push({ x: px, y: py });
    px += (Math.cos(angle) * height) / steps;
    py += (Math.sin(angle) * height) / steps;
  }
  const wide = height * (0.085 + thick * 0.03);
  const widthAt = (t: number) => wide * (0.92 * (1 - t) ** 0.8 + 0.1 + 1.0 * Math.exp(-t * 17));
  p.ribbon(trunk, widthAt);
  // Roots
  for (const side of [-1, 1]) {
    p.ribbon([{ x: x + side * wide * 0.3, y: y - height * 0.035 }, { x: x + side * wide * 1.0, y: y - height * 0.002 }, { x: x + side * wide * 2.0, y: y + height * 0.028 }], (t) => wide * (0.7 - t * 0.5));
  }
  if (wide > finest * 9) {
    const i = Math.round(steps * (0.22 + knot * 0.12));
    const [cx, cy, w] = [trunk[i].x, trunk[i].y, widthAt(i / steps)];
    p.cut(() => p.oval(cx, cy, w * 0.17, w * 0.3, angles[i] + Math.PI / 2));
    for (const [k, side] of [[0.09, -0.26], [0.13, 0.22], [0.42, 0.24], [0.52, -0.2], [0.6, 0.12]]) {
      const j = Math.round(k * steps);
      const slit = widthAt(k);
      p.cut(() =>
        p.ribbon(
          [-1, -0.5, 0, 0.5, 1].map((s) => {
            const at = trunk[Math.max(0, Math.min(steps, j + Math.round(s * 2)))];
            return { x: at.x + Math.cos(angles[j] + Math.PI / 2) * side * slit, y: at.y + Math.sin(angles[j] + Math.PI / 2) * side * slit };
          }),
          (t) => Math.sin(t * Math.PI) * slit * 0.1,
        ),
      );
    }
  }

  const fork = Math.round(steps * 0.4);
  const seat = { x: trunk[fork].x + perch * height * 0.21, y: trunk[fork].y - height * 0.075 };
  const bough = (from: Point, heading: number, long: number, wide0: number, curl: number, depth: number, own: Rand) => {
    if (wide0 < finest) return;
    const path: Point[] = [];
    const turns: number[] = [];
    const count = depth === 0 ? 20 : 14;
    let [bx, by, angle] = [from.x, from.y, heading];
    for (let i = 0; i <= count; i++) {
      const t = i / count;
      path.push({ x: bx, y: by });
      turns.push(angle);
      // The tip winds up: the more twist, the tighter
      angle += curl * (0.05 + 0.06 * twist + (t > 0.55 ? (t - 0.55) * 1.25 * twist : 0)) * (20 / count) - curl * 0.04;
      const stride = (long / count) * (1 - 0.35 * t);
      bx += Math.cos(angle) * stride;
      by += Math.sin(angle) * stride;
    }
    p.ribbon(path, (t) => Math.max(finest * 0.8, wide0 * (1 - t) ** 0.75 + wide0 * 0.1));
    const picks = Array.from({ length: 8 }, own);
    if (depth < 2) {
      for (const [k, at] of [0.26, 0.48, 0.68].entries()) {
        const i = Math.round(at * count);
        const side = k % 2 ? 1 : -1;
        bough(path[i], turns[i] + side * (0.6 + picks[k] * 0.4), long * (0.5 - at * 0.2) * (0.8 + picks[k + 3] * 0.4), wide0 * (1 - at) * 0.62, side * -1 * Math.sign(curl || 1) * (picks[k] < 0.3 ? -1 : 1), depth + 1, forkRand(own));
      }
    }
    const leaf = height * 0.034;
    if (leafy > 0 && leaf > finest * 3) {
      for (let k = 0; k < 7; k++) {
        const roll = own();
        if (roll > leafy) continue;
        const i = Math.round((0.3 + k * 0.1) * count);
        const a = turns[i] + (k % 2 ? 1 : -1) * (0.7 + roll * 0.5);
        const [lx, ly] = [path[i].x, path[i].y];
        if (perch !== 0 && Math.hypot(lx - seat.x, ly - seat.y + height * 0.05) < height * 0.12) continue;
        p.within(lx, ly, leaf, leaf, a, () => {
          p.moveTo(-0.1, 0.06);
          p.quadraticCurveTo(0.45, 0.5, 1.25, 0);
          p.quadraticCurveTo(0.45, -0.5, -0.1, -0.06);
        });
      }
    }
  };
  const first = random() < 0.5 ? 1 : -1;
  for (let k = 0; k < 6; k++) {
    const own = forkRand(random);
    const [at, open, long] = [own(), own(), own()];
    const t = 0.36 + k * 0.105 + at * 0.04;
    const i = Math.min(steps, Math.round(t * steps));
    const side = k % 2 ? first : -first;
    // The boughs next to the owl's own are left out, so its outline stays clear
    if (perch !== 0 && side === perch && k < 2) continue;
    bough(trunk[i], angles[i] + side * (0.85 + open * 0.35), height * (0.42 - k * 0.035) * (0.8 + long * 0.4), widthAt(t) * 0.62, side * -0.9, 0, own);
  }
  if (perch !== 0) {
    const from = trunk[fork];
    const reach = perch * height;
    p.ribbon(
      [from, { x: from.x + reach * 0.07, y: from.y - height * 0.045 }, { x: from.x + reach * 0.14, y: from.y - height * 0.068 }, seat, { x: from.x + reach * 0.27, y: seat.y - height * 0.012 }, { x: from.x + reach * 0.31, y: seat.y - height * 0.045 }],
      (t) => wide * (0.5 - t * 0.42),
    );
    p.ribbon([{ x: from.x + reach * 0.13, y: from.y - height * 0.06 }, { x: from.x + reach * 0.17, y: from.y - height * 0.03 }, { x: from.x + reach * 0.2, y: from.y + height * 0.01 }], (t) => wide * (0.22 - t * 0.17));
  }
  return seat;
}

function cutFir(p: Sheet, x: number, y: number, height: number, random: Rand, finest: number) {
  const [wide, lean] = [0.2 + random() * 0.07, (random() - 0.5) * 0.06];
  const tiers = height > finest * 40 ? 6 : 4;
  p.polygon([x - height * 0.025, y + height * 0.04], [x - height * 0.018, y - height * 0.3], [x + height * 0.018, y - height * 0.3], [x + height * 0.025, y + height * 0.04]);
  p.moveTo(x + lean * height, y - height);
  for (let i = 1; i <= tiers; i++) {
    const t = i / tiers;
    const [w, down] = [height * wide * t ** 0.9, y - height * (1 - t * 0.9)];
    p.quadraticCurveTo(x + w * 0.4 + lean * height * (1 - t), down - height * 0.06, x + w, down);
    if (i < tiers) p.lineTo(x + w * 0.42, down - height * 0.022);
  }
  p.quadraticCurveTo(x, y - height * 0.06, x - height * wide, y - height * 0.1);
  for (let i = tiers; i >= 1; i--) {
    const t = (i - 1) / tiers;
    const [w, down] = [height * wide * t ** 0.9, y - height * (1 - t * 0.9)];
    if (i === 1) p.quadraticCurveTo(x - height * wide * 0.1, y - height * 0.92, x + lean * height, y - height);
    else {
      p.quadraticCurveTo(x - w * 0.55 + lean * height * (1 - t), down - height * 0.01, x - w * 0.42, down - height * 0.022);
      p.lineTo(x - w, down);
    }
  }
  p.closePath();
}

/** Small scenes that stand in the clearings of the deep forest, with half their width. */
type SceneKind = 'bridge' | 'castle' | 'wolf' | 'stag';
const SCENES: readonly (readonly [SceneKind, number])[] = [['bridge', 0.5], ['wolf', 0.52], ['castle', 0.4], ['bridge', 0.5], ['stag', 0.4]];
interface Scene {
  kind: SceneKind;
  row: number;
  x: number;
  /** Half the width of the clearing. */
  half: number;
  id: number;
}

// scheme-mode: semantic — sheets run from a pale tint of one foreground to the darkest colour, the yellowest one is the light
export const fairytaleForestCutouts: PatternGenerator = {
  name: 'fairytale-forest-cutouts',
  displayName: 'Fairytale Forest Cutouts',
  description:
    'Layers of cut paper lit from behind: crooked trees, a wolf, a child with a lantern on a bridge, a fox, an owl and a far castle in front of a huge moon. Storybook, shadow theatre, silhouette.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const layersDeep = getParam(options, paramDefs, 'layersDeep');
    const treeTwist = getParam(options, paramDefs, 'treeTwist');
    const characters = getParam(options, paramDefs, 'characters');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const place = forkPlaces(rand);
    const oversample = getOversampleScale(options);

    const tones = [bg, ...fgColors].sort((a, b) => contrastRatio(a, '#ffffff') - contrastRatio(b, '#ffffff'));
    const [light, dark] = [tones[0], tones[tones.length - 1]];
    const night = bg === dark;
    const colored = withoutColor(withoutColor(fgColors, dark), light);
    // The moon keeps the yellow for itself
    const gold = nearestHue(colored, 46);
    const papers = withoutColor(colored, gold);
    // A paper as dark as the front trees would swallow the wolf and the child
    const paper = (color: string, t: number) => (contrastRatio(color, dark) < 1.4 ? lerpColor(dark, light, t) : color);
    const tint = paper(papers[Math.floor(whole() * papers.length)], 0.5);
    const second = withoutColor(papers, tint);
    const tint2 = paper(second[Math.floor(whole() * second.length)], 0.36);
    const moon = gold === dark ? light : lerpColor(light, gold, contrastRatio(gold, dark) > 4 ? 0.3 : 0.12);
    const sky = lerpColor(lerpColor(light, tint, 0.62), dark, night ? 0.34 : 0.06);
    const flame = contrastRatio(gold, dark) > 3 ? lerpColor(gold, light, 0.25) : light;
    /** 0 is the farthest sheet, 1 the nearest. */
    const paperOf = (near: number) => {
      const hue = lerpColor(tint, tint2, Math.min(1, near * 1.3));
      if (near < 0.5) return lerpColor(lerpColor(sky, light, 0.12), lerpColor(hue, dark, 0.32), 0.2 + near * 1.5);
      return lerpColor(lerpColor(hue, dark, 0.28), dark, near === 1 ? 1 : Math.min(0.62, (near - 0.5) * 1.7));
    };

    const { width, height } = enterVisibleFrame(ctx, options);
    const marginX = ((oversample - 1) * width) / 2;
    const marginY = ((oversample - 1) * height) / 2;
    const short = Math.min(width, height);
    const unit = short / granularity;
    const [left, right] = [-marginX, width + marginX];
    const finest = 0.75;

    // ── Moon behind stacked rings of light
    const moonX = width * (0.5 + (whole() - 0.5) * 0.24);
    // With small motifs the forest climbs higher, so the sky does not take over
    const rise = Math.max(0, Math.min(1, (granularity - 1) / 2));
    /** 0 is one stage with a few actors, 1 a deep forest with many small scenes. */
    const deep = Math.max(0, Math.min(1, (granularity - 1.5) / 0.7));
    const moonY = height * (0.36 - rise * 0.08 - deep * 0.07);
    const moonR = short * (0.205 + whole() * 0.03) * (1 - deep * (0.26 + 0.05 * Math.max(0, granularity - 2.2)));
    ctx.fillStyle = sky;
    ctx.fillRect(left, -marginY, right - left, height + marginY * 2);
    for (let i = 5; i >= 0; i--) {
      const r = moonR * (1 + i * 0.42 + i * i * 0.05);
      ctx.beginPath();
      if (i === 0) ctx.arc(moonX, moonY, r, 0, TAU);
      else {
        // Rings are cut by hand too
        const wave = whole() * TAU;
        for (let k = 0; k < 72; k++) {
          const a = (k / 72) * TAU;
          const d = r * (1 + 0.018 * Math.sin(a * 5 + wave) + 0.01 * Math.sin(a * 11 + wave * 2));
          ctx.lineTo(moonX + Math.cos(a) * d, moonY + Math.sin(a) * d);
        }
        ctx.closePath();
      }
      ctx.fillStyle = i === 0 ? moon : lerpColor(moon, sky, 0.3 + i * 0.12);
      ctx.fill();
    }
    ctx.fillStyle = lerpColor(moon, sky, 0.14);
    ctx.beginPath();
    for (const [x, y, r] of [[-0.4, -0.3, 0.17], [0.3, -0.48, 0.1], [0.44, 0.1, 0.2], [-0.16, 0.3, 0.12]]) {
      ctx.moveTo(moonX + (x + r) * moonR, moonY + y * moonR);
      ctx.arc(moonX + x * moonR, moonY + y * moonR, r * moonR, 0, TAU);
    }
    ctx.fill();

    const castleSide = whole() < 0.5 ? -1 : 1;
    const owlSide = whole() < 0.5 ? 0 : 1;

    // ── Sheets, planned from the front row up to the horizon
    const crest = height * (0.5 - rise * 0.13 - deep * 0.09);
    const front = height * 0.955;
    const nearOf = (y: number) => Math.max(0, Math.min(1, (y - crest) / (front - crest)));
    const rows: number[] = [];
    const gap = (0.62 / (layersDeep - 1)) * (1 + Math.min(2.6, Math.max(0, granularity - 1) * 0.85));
    const step = (near: number) => lerp((0.45 + 0.95 * near) * gap, ((0.72 + 0.5 * near) * 1.15) / (layersDeep - 1), deep);
    for (let y = front; y > crest - 0.02 * unit; y -= step(nearOf(y)) * unit) rows.push(y);
    const last = rows.length - 1;
    const scaleAt = (y: number) => unit * (0.42 + 0.14 * rise + (0.58 - 0.14 * rise) * nearOf(y));

    // ── Clearings of the deep forest: every third sheet holds a line of scenes
    const scenes: Scene[] = [];
    if (deep > 0) {
      const offset = place(10)();
      for (let row = 1, line = 0; row < last; row += 3, line++) {
        const s = scaleAt(rows[row]);
        const pitch = 2.48 * s;
        const start = moonX + (line % 2) * 0.5 * pitch;
        for (let i = Math.floor((left - start) / pitch) - 1; start + i * pitch <= right + pitch; i++) {
          const random = place(11, line, i);
          const turn = i * 2 + line * 3 + Math.floor(offset * 5);
          if ((wrapIndex(turn, 7) + 0.5) / 7 > characters + 0.12) continue;
          // The nearest line stands between the front trees, too narrow for the wolf
          const cast = line === 0 ? SCENES.filter(([kind]) => kind !== 'wolf') : SCENES;
          const [kind, half] = cast[line === 0 && i === 0 ? 0 : wrapIndex(turn, cast.length)];
          scenes.push({ kind, row, x: start + i * pitch + (random() - 0.5) * (line === 0 ? 0.12 : 0.9) * s, half: half * s, id: i });
        }
      }
    }
    /** How tall a tree may grow without hiding a scene behind it. */
    const headroom = (row: number, x: number, reach: number) => {
      let room = Infinity;
      for (const scene of scenes) {
        if (scene.row <= row || Math.abs(x - scene.x) > scene.half + reach) continue;
        room = Math.min(room, rows[row] - rows[scene.row]);
      }
      return room;
    };

    const [sr, sg, sb] = hexToRgb(dark);
    const layShadow = (sheet: Sheet, near: number) => {
      const s = unit * (0.4 + near * 0.6);
      sheet.fill(ctx, `rgba(${sr},${sg},${sb},0.1)`, s * 0.016, s * 0.02);
      sheet.fill(ctx, `rgba(${sr},${sg},${sb},0.14)`, s * 0.009, s * 0.011);
      sheet.fill(ctx, `rgba(${sr},${sg},${sb},0.18)`, s * 0.004, s * 0.005);
    };

    // ── Paper clouds in the sky, in front of the rings
    const cloudBase = crest - 0.3 * unit;
    for (let row = 0; cloudBase - row * 0.25 * unit > -marginY - 0.1 * unit; row++) {
      const shift = place(8, row)();
      const pitch = 1.15 * unit;
      const sheet = new Sheet();
      for (let i = Math.floor(left / pitch - shift) - 1; (i + shift) * pitch <= right + pitch; i++) {
        const random = place(9, row, i);
        const [chance, dx, dy, size, side] = Array.from({ length: 5 }, random);
        if (chance > 0.72) continue;
        const [x, y, c] = [(i + shift + (dx - 0.5) * 0.4) * pitch, cloudBase - (row + dy * 0.7) * 0.25 * unit, (0.085 + size * 0.055) * unit];
        if (c < moonR * 0.5 && Math.hypot(x - moonX, y - moonY) < moonR + c * 1.6) continue;
        const flip = side < 0.5 ? 1 : -1;
        sheet.within(x, y, c * flip, c, 0, () => {
          sheet.moveTo(-1.9, 0);
          sheet.quadraticCurveTo(-1.6, -0.36, -1.1, -0.3);
          sheet.bezierCurveTo(-1.05, -0.86, -0.3, -0.92, -0.12, -0.5);
          sheet.bezierCurveTo(0.1, -0.74, 0.62, -0.66, 0.66, -0.26);
          sheet.quadraticCurveTo(1.1, -0.4, 1.3, -0.12);
          sheet.quadraticCurveTo(1.7, -0.14, 2.1, 0);
          sheet.quadraticCurveTo(1.0, 0.16, 0.2, 0.1);
          sheet.quadraticCurveTo(-0.8, 0.18, -1.9, 0);
          sheet.closePath();
        });
      }
      layShadow(sheet, 0.1);
      sheet.fill(ctx, lerpColor(sky, moon, row % 2 ? 0.5 : 0.32));
    }

    const shine = (glows: readonly (Glow & { near: number })[]) => {
      for (const { x, y, r, kind } of glows) {
        if (kind === 'lantern') {
          const [fr, fg, fb] = hexToRgb(flame);
          for (const [grow, alpha] of [[7, 0.1], [4.8, 0.14], [3, 0.2]]) {
            ctx.fillStyle = `rgba(${fr},${fg},${fb},${alpha})`;
            ctx.beginPath();
            ctx.arc(x, y, r * grow, 0, TAU);
            ctx.fill();
          }
        }
        ctx.fillStyle = flame;
        ctx.beginPath();
        if (kind === 'window') {
          ctx.moveTo(x - r, y + r * 1.8);
          ctx.lineTo(x - r, y - r * 0.4);
          ctx.arc(x, y - r * 0.4, r, Math.PI, 0);
          ctx.lineTo(x + r, y + r * 1.8);
          ctx.closePath();
        } else if (kind === 'eye') ctx.arc(x, y, r, 0, TAU);
        else ctx.rect(x - r, y - r * 1.25, r * 2, r * 2.6);
        ctx.fill();
        if (kind !== 'eye') continue;
        ctx.fillStyle = dark;
        ctx.beginPath();
        ctx.arc(x, y, r * 0.42, 0, TAU);
        ctx.fill();
      }
    };

    const depthOf = (row: number) => (row === 0 ? 1 : (0.86 * (last - row)) / Math.max(1, last - 1));
    const paperAt = (row: number) => {
      const plain = paperOf(depthOf(row));
      if (deep === 0 || row === 0 || row === last) return plain;
      // Many sheets make small steps in tone, so each group of three starts lighter and ends darker
      const place3 = row % 3;
      return place3 === 1 ? lerpColor(plain, dark, 0.2 * deep) : place3 === 2 ? lerpColor(plain, moon, 0.2 * deep) : plain;
    };

    for (let row = last; row >= 0; row--) {
      const base = rows[row];
      const near = depthOf(row);
      const s = scaleAt(base);
      const own = place(0, row);
      const [waveA, waveB, slide] = [own() * TAU, own() * TAU, own()];
      const story = deep === 0 && row % 3 === 1 && row < last;
      const here = scenes.filter((scene) => scene.row === row);
      const sheet = new Sheet();
      const glows: Glow[] = [];
      const lanterns: Glow[] = [];
      const storyWidth = STORY * s;
      // The story next to the middle has its bridge below the moon
      const storyShift = row === 1 ? moonX + (slide - 0.5) * 0.16 * s : slide * storyWidth + width / 2;
      const swell = (row === 0 ? 0.018 : 0.03) * s;
      /** Distance to the nearest bridge, in shares of the row's scale. */
      const toBridge = (x: number) => {
        if (story) return Math.abs((x - storyShift) / storyWidth - Math.round((x - storyShift) / storyWidth)) * STORY;
        return Math.min(...here.map((scene) => (scene.kind === 'bridge' ? Math.abs(x - scene.x) / s : Infinity)));
      };
      const roll = (x: number) => base + Math.sin((x / s) * 2.3 + waveA) * swell + Math.sin((x / s) * 5.1 + waveB) * swell * 0.35;
      const ground = (x: number) => {
        // A stream has cut a gully under every bridge
        const u = toBridge(x);
        return u < 0.2 ? roll(x) + (0.5 + 0.5 * Math.cos((u / 0.2) * Math.PI)) ** 0.6 * 0.24 * s : roll(x);
      };
      sheet.moveTo(left - s, height + marginY + s);
      const slice = Math.max(1.5, 0.016 * s);
      for (let i = Math.floor(left / slice) - 2; i * slice <= right + slice * 2; i++) sheet.lineTo(i * slice, ground(i * slice));
      sheet.lineTo(right + s, height + marginY + s);
      sheet.closePath();

      /** Slots across the row, numbered from the middle of the picture. */
      const across = (pitch: number, shift: number, draw: (x: number, i: number) => void, reach = pitch) => {
        for (let i = Math.floor((left - shift - reach) / pitch); i * pitch + shift <= right + reach; i++) draw(i * pitch + shift, i);
      };

      const castle = (x: number, size: number, random: Rand) => {
        sheet.moveTo(x - size * 1.5, base + s * 0.12);
        sheet.bezierCurveTo(x - size * 0.8, base - size * 0.02, x - size * 0.6, base - size * 0.2, x - size * 0.5, base - size * 0.2);
        sheet.lineTo(x + size * 0.54, base - size * 0.2);
        sheet.bezierCurveTo(x + size * 0.7, base - size * 0.18, x + size * 0.9, base, x + size * 1.6, base + s * 0.12);
        sheet.closePath();
        sheet.within(x, base - size * 0.17, size, size, 0, () => {
          for (const glow of cutCastle(sheet, random)) glows.push({ ...glow, x: x + glow.x * size, y: base - size * 0.17 + glow.y * size, r: glow.r * size });
        });
      };
      const actor = (x: number, size: number, cut: () => void) => sheet.within(x, ground(x) + 0.004 * s, size, Math.abs(size), 0, cut);
      const child = (x: number, y: number, stride: number) => {
        const size = 0.235 * s;
        sheet.within(x, y, size, size, 0, () => cutChild(sheet, stride));
        lanterns.push({ x: x + LANTERN.x * size, y: y + LANTERN.y * size, r: 0.052 * size, kind: 'lantern' });
      };
      const bridge = (x: number, stride: number) => {
        // Humpback bridge with a railing
        const [a, b] = [x - 0.27 * s, x + 0.27 * s];
        const hump = 0.085 * s;
        const deck = (t: number) => ({ x: a + (b - a) * t, y: roll(a) + (roll(b) - roll(a)) * t - Math.sin(t * Math.PI) * hump });
        const arc = Array.from({ length: 19 }, (_, k) => deck(k / 18));
        sheet.ribbon(arc, () => 0.034 * s);
        sheet.ribbon(arc.map(({ x: px, y: py }) => ({ x: px, y: py - 0.085 * s })), () => 0.013 * s);
        for (let k = 1; k < 18; k += 2) {
          const post = deck(k / 18);
          sheet.limb(post.x, post.y, post.x, post.y - 0.085 * s, 0.0055 * s, 0.0055 * s);
        }
        for (const t of [0, 1]) {
          const post = deck(t);
          sheet.limb(post.x, post.y + 0.04 * s, post.x, post.y - 0.115 * s, 0.014 * s, 0.012 * s);
          sheet.oval(post.x, post.y - 0.13 * s, 0.018 * s);
        }
        // Stone arch below the deck
        sheet.ribbon(Array.from({ length: 15 }, (_, k) => {
          const t = k / 14;
          return { x: a + (b - a) * (0.06 + 0.88 * t), y: roll(a) + (roll(b) - roll(a)) * t + 0.075 * s - Math.sin(t * Math.PI) * 0.13 * s };
        }), () => 0.03 * s);
        const top = deck(0.46);
        child(top.x, top.y - 0.014 * s, stride);
      };

      if (row === last) {
        // Castle hill
        const pitch = Math.max(2.4 * s, width * 0.9);
        const castleX = moonX + castleSide * Math.max(0.27 * s, moonR * 0.75);
        across(pitch, castleX, (x, i) => {
          const random = place(1, i);
          castle(x, 0.58 * s * (0.95 + random() * 0.2), random);
        }, 1.6 * s);
        across((0.17 - 0.06 * deep) * s, slide * s, (x, i) => {
          const random = place(2, i);
          const away = Math.abs((x - castleX) / pitch - Math.round((x - castleX) / pitch)) * pitch;
          const tall = (0.17 + random() * 0.13 + (i % 3 ? 0 : 0.12 * deep)) * s;
          if (away > 0.62 * s) cutFir(sheet, x, ground(x) + 0.01 * s, tall, random, finest);
        });
      } else if (row === 0) {
        // The nearest trees leave the picture at the top and frame the scene
        const pitch = 1.24 * s;
        across(pitch, moonX - pitch * (0.5 + (slide - 0.5) * 0.16), (x, i) => {
          const random = place(3, i);
          const tall = (1.16 + random() * 0.2) * (1 - rise * 0.3) * s;
          const [chance, coin] = [random(), random()];
          // One of the two trees beside the moon always has the owl
          const middle = i === 0 || i === 1;
          const hasOwl = middle ? i === owlSide : chance < characters * 0.6;
          const perch = middle ? (i === 0 ? 1 : -1) : coin < 0.5 ? 1 : -1;
          const seat = cutTree(sheet, { x, y: ground(x), height: tall, twist: treeTwist, finest, leafy: 0.75, perch: hasOwl ? perch : 0 }, random);
          if (hasOwl) {
            const size = 0.13 * s;
            for (const side of [-1, 1]) glows.push({ x: seat.x + side * 0.145 * size, y: seat.y - 0.66 * size, r: 0.115 * size, kind: 'eye' });
            sheet.within(seat.x, seat.y, size, size, 0, () => cutOwl(sheet));
          }
        }, 1.1 * s);
        if (deep > 0) {
          across(0.24 * s, slide * 0.24 * s, (x, i) => {
            const random = place(13, i);
            const [dx, size] = [random(), random()];
            const at = x + (dx - 0.5) * 0.14 * s;
            const wish = ((i % 2 ? 0.2 : 0.36) + size * 0.14) * s;
            const tall = Math.min(wish, headroom(0, at, wish * 0.2));
            if (tall > 0.12 * s) cutFir(sheet, at, ground(at) + 0.012 * s, tall, random, finest);
          }, s * 0.5);
        }
      } else if (deep > 0) {
        // Trees of three sizes shoulder to shoulder, low ones in front of a clearing
        const pitch = 0.2 * s;
        across(pitch, slide * pitch, (x, i) => {
          const random = place(4, row, i);
          const [dx, kind, size] = Array.from({ length: 3 }, random);
          const at = x + (dx - 0.5) * pitch * 0.8;
          if (here.some((scene) => Math.abs(at - scene.x) < scene.half)) return;
          const [least, more] = ([[0.74, 0.16], [0.26, 0.1], [0.46, 0.12], [0.3, 0.1], [0.52, 0.14]] as const)[wrapIndex(i + row * 2, 5)];
          const wish = (least + size * more) * s;
          const tall = Math.min(wish, headroom(row, at, wish * 0.2));
          if (tall < 0.14 * s) return;
          if (kind < 0.5 || tall < 0.3 * s) cutFir(sheet, at, ground(at) + 0.012 * s, tall, random, finest);
          else cutTree(sheet, { x: at, y: ground(at), height: tall, twist: treeTwist, finest, leafy: kind < 0.76 ? 0.75 : 0, perch: 0 }, random);
        }, s * 0.5);
      } else if (!story || row > 1) {
        const pitch = 0.36 * s;
        across(pitch, slide * pitch, (x, i) => {
          const random = place(4, row, i);
          const [chance, dx, kind, size] = Array.from({ length: 4 }, random);
          const at = x + (dx - 0.5) * pitch * 0.7;
          if (toBridge(at) < 0.86) return;
          if (chance > 0.82) return;
          if (kind < 0.45) cutFir(sheet, at, ground(at) + 0.012 * s, (0.34 + size * 0.22) * s, random, finest);
          else cutTree(sheet, { x: at, y: ground(at), height: (0.42 + size * 0.24) * s, twist: treeTwist, finest, leafy: 0, perch: 0 }, random);
        }, s * 0.5);
        if (!story) {
          across(1.7 * s, slide * 5 * s, (x, i) => {
            const random = place(5, row, i);
            const [chance, flip] = [random(), random()];
            if (chance > characters * 0.9) return;
            const size = 0.2 * s;
            sheet.within(x, ground(x) + 0.004 * s, flip < 0.5 ? size : -size, size, 0, () => cutStag(sheet));
          }, s * 0.3);
        }
      }

      if (story) {
        across(storyWidth, storyShift, (x, i) => {
          const random = place(6, row, i);
          const [wolf, fox, stride, stride2, home] = Array.from({ length: 5 }, random);
          bridge(x, stride);
          if (wolf < characters || (row === 1 && i === 0)) {
            const [wx, size] = [x - 0.53 * s, 0.235 * s];
            sheet.within(wx, ground(wx) + 0.005 * s, size, size, 0, () => cutWolf(sheet, stride2));
          }
          if (fox < characters) {
            const [fx, size] = [x + (0.38 + home * 0.08) * s, 0.17 * s];
            sheet.within(fx, ground(fx) + 0.004 * s, -size, size, 0, () => cutFox(sheet));
          }
        }, s * 1.1);
      }

      for (const { kind, x, id } of here) {
        const random = place(12, row, id);
        const [stride, stride2, side] = [random(), random(), random() < 0.5 ? -1 : 1];
        if (kind === 'bridge') {
          bridge(x, stride);
          actor(x + 0.4 * s, -0.17 * s, () => cutFox(sheet));
        } else if (kind === 'castle') castle(x, 0.5 * s, random);
        else if (kind === 'wolf') {
          actor(x - 0.26 * s, 0.25 * s, () => cutWolf(sheet, stride));
          child(x + 0.24 * s, ground(x + 0.24 * s) + 0.004 * s, stride2);
        } else {
          actor(x - side * 0.14 * s, side * 0.26 * s, () => cutStag(sheet));
          actor(x + side * 0.24 * s, -side * 0.17 * s, () => cutFox(sheet));
        }
      }

      // Grass, ferns and toadstools along the edge of the near sheets
      if (row < 3) {
        const pitch = 0.075 * s;
        across(pitch, 0, (x, i) => {
          const random = place(7, row, i);
          const [kind, size, dx] = [random(), random(), random()];
          const at = x + dx * pitch;
          if (toBridge(at) < 0.3) return;
          const y = ground(at) + 0.006 * s;
          const tall = (0.035 + size * 0.045) * s * (row === 0 ? 1.4 : 0.8);
          if (tall < 3) return;
          if (kind < 0.14 && row === 0) {
            sheet.limb(at, y, at + tall * 0.05, y - tall * 0.8, tall * 0.12, tall * 0.09);
            sheet.moveTo(at - tall * 0.5, y - tall * 0.72);
            sheet.bezierCurveTo(at - tall * 0.4, y - tall * 1.4, at + tall * 0.5, y - tall * 1.4, at + tall * 0.6, y - tall * 0.72);
            sheet.quadraticCurveTo(at, y - tall * 0.86, at - tall * 0.5, y - tall * 0.72);
            sheet.closePath();
          } else {
            for (let k = 0; k < 4; k++) {
              const lean = (k - 1.5) * 0.34 + (random() - 0.5) * 0.2;
              const long = tall * (0.7 + random() * 0.6);
              sheet.moveTo(at + k * tall * 0.1 - tall * 0.05, y);
              sheet.quadraticCurveTo(at + lean * long * 0.3, y - long * 0.7, at + lean * long, y - long);
              sheet.quadraticCurveTo(at + lean * long * 0.3 + tall * 0.12, y - long * 0.5, at + k * tall * 0.1 + tall * 0.07, y);
              sheet.closePath();
            }
          }
        });
      }

      // Light falls through the clearings from behind, in stacked rings like those of the moon
      for (const { x, half, id } of here) {
        const own = place(14, row, id);
        const [wave, grow] = [own() * TAU, 0.88 + own() * 0.26];
        [[1.2, 0.56, 0.2], [0.98, 0.45, 0.4], [0.74, 0.34, 0.62]].forEach(([wide, tall, share], ring) => {
          ctx.beginPath();
          for (let k = 0; k < 40; k++) {
            const a = (k / 40) * TAU;
            const d = 1 + 0.03 * Math.sin(a * 4 + wave + ring) + 0.018 * Math.sin(a * 9 + wave * 2);
            ctx.lineTo(x + Math.cos(a) * half * wide * grow * d, base - 0.1 * s + Math.sin(a) * tall * s * grow * d);
          }
          ctx.closePath();
          ctx.fillStyle = lerpColor(paperAt(row + 1), moon, share * deep);
          ctx.fill();
        });
      }

      const paper = paperAt(row);
      layShadow(sheet, near);
      sheet.fill(ctx, lerpColor(paper, moon, 0.5), 0, -Math.max(0.7, 0.0028 * s));
      sheet.fill(ctx, paper);
      shine([...glows, ...lanterns].map((glow) => ({ ...glow, near })));
    }
    ctx.restore();
  },
};
