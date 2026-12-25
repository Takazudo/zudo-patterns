import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { forkRand, type Point, type Rand, tossLayout } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lineWeight', label: 'Line Weight', min: 0.85, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'detail', label: 'Scratched Detail', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'bandAngle', label: 'Colour Band Angle', min: 0, max: 175, step: 5, defaultValue: 25 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

/**
 * A wooden stick on coated card. Every mark is a hole in the coating, so it is
 * filled with the colour bands that lie underneath.
 */
class Stick {
  constructor(
    private readonly ctx: Ctx,
    private readonly rand: Rand,
    private readonly bands: CanvasGradient | string,
    private readonly coating: string,
    /** Stroke width in the motif's units. */
    readonly weight: number,
    readonly detail: number,
    /** How much thicker than planned the lines are, to stay visible in a small motif. 1 or more. */
    readonly crowd: number,
  ) {}

  /** How many of `lines` side by side still have room between them. */
  room(lines: number): number {
    return Math.max(1, Math.round(lines / this.crowd));
  }

  random(): number {
    return this.rand();
  }

  /** One scratch along a polyline: it presses in fast and thins out at the end. */
  line(points: readonly Point[], scale = 1): void {
    if (points.length < 2) return;
    const { ctx } = this;
    const half = (this.weight * scale) / 2;
    const [a, b, c] = [this.rand() * TAU, this.rand() * TAU, 0.75 + this.rand() * 0.2];
    const last = points.length - 1;
    const side = (sign: 1 | -1, i: number) => {
      const p = points[i];
      const from = points[Math.max(0, i - 1)];
      const to = points[Math.min(last, i + 1)];
      const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
      const t = i / last;
      const press = Math.min(1, 0.55 + t * 4) * (t > c ? 1 - ((t - c) / (1 - c)) * 0.65 : 1);
      const w = half * press * (1 + 0.1 * Math.sin(i * 0.9 + (sign > 0 ? a : b)) + 0.05 * Math.sin(i * 2.3 + b));
      return [p.x - ((to.y - from.y) / length) * w * sign, p.y + ((to.x - from.x) / length) * w * sign] as const;
    };
    ctx.beginPath();
    for (let i = 0; i <= last; i++) {
      const [x, y] = side(1, i);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    for (let i = last; i >= 0; i--) ctx.lineTo(...side(-1, i));
    ctx.closePath();
    ctx.fillStyle = this.bands;
    ctx.fill();
  }

  /** A long scratch without a start or an end. Draws no numbers. */
  even(points: readonly Point[]): void {
    const { ctx } = this;
    ctx.beginPath();
    points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.strokeStyle = this.bands;
    ctx.lineWidth = this.weight;
    ctx.stroke();
  }

  straight(x0: number, y0: number, x1: number, y1: number, scale = 1): void {
    const length = Math.hypot(x1 - x0, y1 - y0);
    if (length === 0) return;
    const steps = Math.max(3, Math.min(12, Math.ceil(length / 0.12)));
    const bow = (this.rand() - 0.5) * 0.05 * length;
    const nx = -(y1 - y0) / length;
    const ny = (x1 - x0) / length;
    this.line(
      Array.from({ length: steps + 1 }, (_, i) => {
        const t = i / steps;
        const off = Math.sin(t * Math.PI) * bow;
        return { x: x0 + (x1 - x0) * t + nx * off, y: y0 + (y1 - y0) * t + ny * off };
      }),
      scale,
    );
  }

  arc(x: number, y: number, r: number, from: number, to: number, scale = 1, ry = r): void {
    const steps = Math.max(8, Math.min(56, Math.ceil(Math.abs(to - from) * 8)));
    const [phase, wobble] = [this.rand() * TAU, 0.02 + this.rand() * 0.02];
    this.line(
      Array.from({ length: steps + 1 }, (_, i) => {
        const angle = from + ((to - from) * i) / steps;
        const k = 1 + wobble * Math.sin(angle * 2 + phase);
        return { x: x + Math.cos(angle) * r * k, y: y + Math.sin(angle) * ry * k };
      }),
      scale,
    );
  }

  /** Outline a closed shape given as corner points, one scratch per side. */
  sides(corners: readonly (readonly [number, number])[], scale = 1): void {
    corners.forEach(([x, y], i) => {
      const [nx, ny] = corners[(i + 1) % corners.length];
      this.straight(x, y, nx, ny, scale);
    });
  }

  /** Take most of the coating off inside a shape with close parallel strokes. */
  clear(trace: () => void, box: readonly [number, number, number, number], angle: number, spacing = 1.45, scale = 1.05): void {
    const { ctx } = this;
    const seed = forkRand(this.rand);
    ctx.save();
    ctx.beginPath();
    trace();
    ctx.clip();
    const [x0, y0, x1, y1] = box;
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const reach = Math.hypot(x1 - x0, y1 - y0) / 2;
    const gap = this.weight * Math.max(1.2, spacing * (1 + (0.7 - this.detail) * 1.3) - (this.crowd - 1) * 0.4);
    const count = Math.min(90, Math.ceil(reach / gap));
    const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
    const stick = new Stick(ctx, seed, this.bands, this.coating, this.weight, this.detail, this.crowd);
    for (let i = -count; i <= count; i++) {
      const off = (i + (seed() - 0.5) * 0.35) * gap;
      stick.straight(cx - dx * reach - dy * off, cy - dy * reach + dx * off, cx + dx * reach - dy * off, cy + dy * reach + dx * off, scale);
    }
    ctx.restore();
  }

  /** Leave the coating on inside a shape, for things that stand in front. */
  cover(trace: () => void): void {
    this.ctx.beginPath();
    trace();
    this.ctx.fillStyle = this.coating;
    this.ctx.fill();
  }
}

// Motifs fill a circle of radius 1 around (0, 0).

function drawSun(ctx: Ctx, stick: Stick): void {
  const turn = stick.random() * TAU;
  const rays = 11 + Math.floor(stick.random() * 4);
  const spiral = 0.42 / (stick.weight * 1.5);
  const steps = Math.ceil(spiral * 34);
  stick.line(
    Array.from({ length: steps + 1 }, (_, i) => {
      const t = i / steps;
      const angle = turn + t * spiral * TAU;
      return { x: Math.cos(angle) * 0.42 * t, y: Math.sin(angle) * 0.42 * t };
    }),
    1.1,
  );
  stick.arc(0, 0, 0.5, turn, turn + TAU * 1.04, 1.2);
  for (let i = 0; i < rays; i++) {
    const angle = turn + (i / rays) * TAU;
    const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
    if (i % 2 === 0) {
      const half = 0.95 / rays;
      const [ax, ay, bx, by] = [Math.cos(angle - half * 2.3), Math.sin(angle - half * 2.3), Math.cos(angle + half * 2.3), Math.sin(angle + half * 2.3)];
      stick.clear(
        () => {
          ctx.moveTo(ax * 0.58, ay * 0.58);
          ctx.lineTo(dx, dy);
          ctx.lineTo(bx * 0.58, by * 0.58);
          ctx.closePath();
        },
        [Math.min(ax * 0.58, dx, bx * 0.58), Math.min(ay * 0.58, dy, by * 0.58), Math.max(ax * 0.58, dx, bx * 0.58), Math.max(ay * 0.58, dy, by * 0.58)],
        angle,
        1.3,
      );
    } else {
      stick.straight(dx * 0.62, dy * 0.62, dx * 0.86, dy * 0.86, 1.3);
    }
  }
}

function drawBloom(ctx: Ctx, stick: Stick, x: number, y: number, r: number, solid: boolean): void {
  const petals = 6 + Math.floor(stick.random() * 3);
  const turn = stick.random() * TAU;
  const lines = stick.room(Math.round(1 + stick.detail * 3));
  for (let i = 0; i < petals; i++) {
    const angle = turn + (i / petals) * TAU;
    const wide = (Math.PI / petals) * 0.86;
    const point = (t: number, side: number): Point => {
      const spread = side * wide * Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.88)) ** 0.65;
      const reach = r * (0.32 + 0.68 * t);
      return { x: x + Math.cos(angle + spread) * reach, y: y + Math.sin(angle + spread) * reach };
    };
    const rim = [...Array.from({ length: 9 }, (_, k) => point(k / 8, -1)), ...Array.from({ length: 9 }, (_, k) => point(1 - k / 8, 1))];
    if (solid && i % 2 === 0) {
      const box = [Math.min(...rim.map((p) => p.x)), Math.min(...rim.map((p) => p.y)), Math.max(...rim.map((p) => p.x)), Math.max(...rim.map((p) => p.y))] as const;
      stick.clear(() => rim.forEach((p, k) => (k ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))), box, angle, 1.35);
    } else {
      stick.line([...rim, rim[0]]);
      for (let k = 0; k < lines; k++) {
        const side = lines === 1 ? 0 : ((k / (lines - 1)) * 2 - 1) * 0.5;
        const end = 0.82 - Math.abs(side) * 0.3 - stick.random() * 0.12;
        stick.line([point(0.06, side), point(end / 2, side), point(end, side)], 0.8);
      }
    }
  }
  stick.arc(x, y, r * 0.24, 0, TAU * 1.05);
  for (let i = 0; i < 5; i++) {
    const angle = turn + i * 2.4;
    const reach = r * 0.055 * Math.sqrt(i) * 1.3;
    stick.straight(x + Math.cos(angle) * reach, y + Math.sin(angle) * reach, x + Math.cos(angle) * reach + r * 0.05, y + Math.sin(angle) * reach + r * 0.05, 1.2);
  }
}

function drawLeaf(ctx: Ctx, stick: Stick, x: number, y: number, angle: number, length: number): void {
  const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
  const place = (t: number, side: number): Point => {
    const w = side * length * 0.24 * Math.sin(Math.PI * t) ** 0.8;
    return { x: x + dx * length * t - dy * w, y: y + dy * length * t + dx * w };
  };
  const edge = (side: number) => Array.from({ length: 8 }, (_, i) => place(i / 7, side));
  const half = edge(-1);
  stick.clear(
    () => [...half, place(0.5, 0)].forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))),
    [Math.min(x, x + dx * length) - length * 0.25, Math.min(y, y + dy * length) - length * 0.25, Math.max(x, x + dx * length) + length * 0.25, Math.max(y, y + dy * length) + length * 0.25],
    angle + 0.7,
    1.4,
  );
  stick.line(edge(1));
  stick.line([place(0, 0), place(0.5, 0), place(1, 0)]);
}

function drawFlower(ctx: Ctx, stick: Stick): void {
  const sway = (stick.random() - 0.5) * 0.4;
  const stem = Array.from({ length: 9 }, (_, i) => {
    const t = i / 8;
    return { x: sway * (1 - t) ** 2 * 0.8, y: 1 - t * 1.05 };
  });
  stick.line(stem, 1.3);
  drawLeaf(ctx, stick, stem[2].x, stem[2].y, -0.45, 0.6);
  drawLeaf(ctx, stick, stem[3].x, stem[3].y, Math.PI + 0.5, 0.52);
  drawBloom(ctx, stick, 0, -0.36, 0.62, true);
}

function drawHouse(ctx: Ctx, stick: Stick): void {
  const flip = stick.random() < 0.5 ? -1 : 1;
  ctx.save();
  ctx.scale(flip, 1);
  // Tree beside the house
  stick.straight(0.72, 0.62, 0.72, 0.12, 1.3);
  stick.clear(() => ctx.ellipse(0.72, -0.08, 0.2, 0.34, 0, 0, TAU), [0.5, -0.44, 0.94, 0.28], 1.1, 1.4);
  // Smoke
  const smoke = Array.from({ length: 22 }, (_, i) => {
    const t = i / 21;
    return { x: 0.14 + t * 0.34 + Math.sin(t * 13) * 0.07, y: -0.78 - t * 0.2 + Math.cos(t * 13) * 0.07 };
  });
  stick.line(smoke, 0.9);
  stick.sides([[0.06, -0.42], [0.06, -0.72], [0.2, -0.72], [0.2, -0.34]]);
  // Wall
  const wall = () => ctx.rect(-0.62, -0.06, 0.98, 0.68);
  stick.cover(wall);
  stick.sides([[-0.62, -0.06], [-0.62, 0.62], [0.36, 0.62], [0.36, -0.06]], 1.1);
  // Roof
  const roof = () => {
    ctx.moveTo(-0.76, -0.04);
    ctx.lineTo(-0.13, -0.66);
    ctx.lineTo(0.5, -0.04);
    ctx.closePath();
  };
  stick.cover(roof);
  stick.clear(roof, [-0.76, -0.66, 0.5, -0.04], -0.78, 1.45);
  // Door and windows
  stick.sides([[-0.24, 0.62], [-0.24, 0.24], [-0.02, 0.24], [-0.02, 0.62]]);
  stick.clear(() => ctx.rect(-0.24, 0.24, 0.22, 0.38), [-0.24, 0.24, -0.02, 0.62], Math.PI / 2, 1.5);
  for (const x of [-0.51, 0.08]) {
    stick.sides([[x, 0.1], [x + 0.18, 0.1], [x + 0.18, 0.32], [x, 0.32]], 0.9);
    if (stick.crowd > 1.25) continue;
    stick.straight(x + 0.09, 0.1, x + 0.09, 0.32, 0.8);
    stick.straight(x, 0.21, x + 0.18, 0.21, 0.8);
  }
  // Grass and path
  stick.straight(-0.92, 0.66, 0.95, 0.66, 1.2);
  const blades = stick.room(Math.round(6 + stick.detail * 14));
  for (let i = 0; i < blades; i++) {
    const x = -0.86 + ((i + stick.random() * 0.58) / blades) * 1.72;
    stick.straight(x, 0.74, x + (stick.random() - 0.5) * 0.12, 0.84 + stick.random() * 0.1, 0.8);
  }
  ctx.restore();
}

function drawScallops(ctx: Ctx, stick: Stick): void {
  const rings = stick.detail < 0.5 || stick.crowd > 1.25 ? 2 : 3;
  for (const [y, count] of [[-0.42, 2], [0.02, 3], [0.46, 2]] as const) {
    for (let i = 0; i < count; i++) {
      const x = (i - (count - 1) / 2) * 0.62;
      const r = 0.31;
      stick.cover(() => {
        ctx.moveTo(x - r, y + 0.34);
        ctx.lineTo(x - r, y);
        ctx.arc(x, y, r, Math.PI, 0);
        ctx.lineTo(x + r, y + 0.34);
        ctx.closePath();
      });
      for (let k = 0; k < rings; k++) stick.arc(x, y, r * (1 - (k / rings) * 0.86), Math.PI * 0.94, TAU + Math.PI * 0.06, k === 0 ? 1.4 : 0.9);
    }
  }
}

type Curve = readonly (readonly [number, number])[];
/** The back of a breaking wave, and the hollow under its crest. Both end in the falling tip. */
const WAVE_BACK: Curve = [[-1, 0.4], [-0.62, 0.32], [-0.28, 0.02], [-0.02, -0.42], [0.34, -0.7], [0.72, -0.6], [0.9, -0.26], [0.76, 0.04]];
const WAVE_HOLLOW: Curve = [[0.78, 0.4], [0.42, 0.34], [0.22, 0.16], [0.18, -0.08], [0.32, -0.27], [0.52, -0.28], [0.66, -0.16], [0.75, 0.03]];

function drawWaves(ctx: Ctx, stick: Stick): void {
  ctx.save();
  ctx.scale(stick.random() < 0.5 ? -1 : 1, 1);
  const lines = Math.max(4, stick.room(Math.round(5 + stick.detail * 5)));
  for (let k = 0; k < lines; k++) {
    const t = k / (lines - 1);
    const corners = WAVE_BACK.map(([x, y], i) => ({ x: x + (WAVE_HOLLOW[i][0] - x) * t, y: y + (WAVE_HOLLOW[i][1] - y) * t }));
    const edge = k === 0 || k === lines - 1;
    // Inner lines stop at different places, so the crest does not clog.
    stick.line(smooth(corners, edge ? 1 : 0.62 + ((k * 5) % 3) * 0.1), edge ? 1.5 : 1);
  }
  for (const [x, y, size] of [[0.98, 0.08, 0.05], [0.88, 0.22, 0.035], [1.0, -0.5, 0.045], [0.62, -0.84, 0.04]]) {
    stick.arc(x * 0.96, y, size, 0, TAU * 1.1, 1.1);
  }
  for (let row = 0; row < 3; row++) {
    const phase = stick.random() * TAU;
    const half = 0.94 - row * 0.14;
    stick.line(
      Array.from({ length: 31 }, (_, i) => {
        const t = i / 30;
        return { x: -half + 2 * half * t, y: 0.52 + row * 0.13 + Math.sin(t * 17 + phase) * 0.035 };
      }),
      row === 0 ? 1.4 : 1,
    );
  }
  ctx.restore();
}

/** Points on a smooth curve through `corners`, up to the share `end` of its length. */
function smooth(corners: readonly Point[], end = 1): Point[] {
  const spans = corners.length - 1;
  const steps = Math.ceil(spans * 7 * end);
  return Array.from({ length: steps + 1 }, (_, i) => {
    const at = Math.min(spans - 1e-6, (i / steps) * end * spans);
    const k = Math.floor(at);
    const t = at - k;
    const [p0, p1, p2, p3] = [corners[Math.max(0, k - 1)], corners[k], corners[k + 1], corners[Math.min(spans, k + 2)]];
    const spline = (a: number, b: number, c: number, d: number) =>
      0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);
    return { x: spline(p0.x, p1.x, p2.x, p3.x), y: spline(p0.y, p1.y, p2.y, p3.y) };
  });
}

function drawMoon(ctx: Ctx, stick: Stick): void {
  ctx.save();
  ctx.rotate((stick.random() - 0.5) * 0.9);
  const crescent = () => {
    ctx.arc(0, 0, 0.88, -1.15, 1.15, true);
    ctx.quadraticCurveTo(-0.34, 0, Math.cos(-1.15) * 0.88, Math.sin(-1.15) * 0.88);
    ctx.closePath();
  };
  stick.clear(crescent, [-0.9, -0.9, 0.5, 0.9], 0.8, 1.4);
  stick.arc(0, 0, 0.88, -1.15, 1.15 - TAU, 1.1);
  star(stick, 0.44, 0.02, 0.24);
  ctx.restore();
}

function star(stick: Stick, x: number, y: number, r: number): void {
  const turn = stick.random() * TAU;
  for (let i = 0; i < 4; i++) {
    const angle = turn + (i / 4) * Math.PI;
    const reach = i % 2 ? r * 0.7 : r;
    stick.straight(x - Math.cos(angle) * reach, y - Math.sin(angle) * reach, x + Math.cos(angle) * reach, y + Math.sin(angle) * reach, 1.1);
  }
}

function drawFish(ctx: Ctx, stick: Stick): void {
  ctx.save();
  ctx.rotate((stick.random() - 0.5) * 0.7);
  ctx.scale(stick.random() < 0.5 ? -1 : 1, 1);
  const body = () => {
    ctx.moveTo(-0.92, 0);
    ctx.quadraticCurveTo(-0.2, -0.78, 0.5, 0);
    ctx.quadraticCurveTo(-0.2, 0.78, -0.92, 0);
    ctx.closePath();
  };
  const curve = (points: readonly [number, number][]) =>
    stick.line(
      Array.from({ length: 13 }, (_, i) => {
        const t = i / 12;
        const [a, b, c] = points;
        return { x: (1 - t) ** 2 * a[0] + 2 * t * (1 - t) * b[0] + t * t * c[0], y: (1 - t) ** 2 * a[1] + 2 * t * (1 - t) * b[1] + t * t * c[1] };
      }),
      1.1,
    );
  ctx.save();
  ctx.beginPath();
  body();
  ctx.clip();
  const scales = stick.room(Math.round(3 + stick.detail * 3));
  for (let i = 0; i < scales; i++) stick.arc(-0.42 + i * (0.9 / scales), 0, 0.4, -1.2, 1.2, 0.9);
  ctx.restore();
  curve([[-0.92, 0], [-0.2, -0.78], [0.5, 0]]);
  curve([[-0.92, 0], [-0.2, 0.78], [0.5, 0]]);
  stick.arc(-0.56, -0.08, 0.07, 0, TAU * 1.05);
  stick.clear(
    () => {
      ctx.moveTo(0.46, 0);
      ctx.lineTo(0.95, -0.42);
      ctx.lineTo(0.8, 0);
      ctx.lineTo(0.95, 0.42);
      ctx.closePath();
    },
    [0.46, -0.42, 0.95, 0.42],
    0.1,
    1.4,
  );
  ctx.restore();
}

function drawTree(ctx: Ctx, stick: Stick): void {
  stick.straight(0, 0.95, 0, -0.1, 1.5);
  const crown = [[0, -0.42, 0.46], [-0.36, -0.02, 0.36], [0.36, -0.02, 0.36]] as const;
  const trace = () => crown.forEach(([x, y, r]) => {
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  });
  stick.cover(trace);
  stick.clear(trace, [-0.72, -0.9, 0.72, 0.36], 0.9 + stick.random(), 1.8 - stick.detail * 0.4);
  stick.straight(0, 0.9, 0, 0.3, 1.5);
}

function drawHatchPatch(ctx: Ctx, stick: Stick): void {
  ctx.save();
  ctx.rotate(stick.random() * TAU);
  const count = Math.max(3, stick.room(Math.round(4 + stick.detail * 5)));
  const cross = stick.random() < 0.6;
  for (let i = 0; i < count; i++) {
    const t = ((i + 0.5) / count) * 1.5 - 0.75;
    stick.straight(t + stick.random() * 0.08, -0.7 - stick.random() * 0.12, t - stick.random() * 0.08, 0.7 + stick.random() * 0.12);
  }
  for (let i = 0; i < count; i++) {
    const t = ((i + 0.5) / count) * 1.5 - 0.75;
    const [a, b] = [stick.random() * 0.12, stick.random() * 0.12];
    if (cross) stick.straight(-0.7 - a, t, 0.7 + b, t);
  }
  ctx.restore();
}

function drawSpiral(_ctx: Ctx, stick: Stick): void {
  const turn = stick.random() * TAU;
  const turns = (2.4 + stick.detail * 1.6) / stick.crowd;
  stick.line(
    Array.from({ length: 100 }, (_, i) => {
      const t = i / 99;
      const angle = turn + t * turns * TAU;
      return { x: Math.cos(angle) * 0.85 * t, y: Math.sin(angle) * 0.85 * t };
    }),
    1.1,
  );
}

function drawTick(stick: Stick): void {
  const kind = stick.random();
  if (kind < 0.45) star(stick, 0, 0, 0.9);
  else if (kind < 0.75) {
    const angle = stick.random() * TAU;
    for (const off of [-0.45, 0, 0.45]) {
      const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
      stick.straight(-dx * 0.7 - dy * off, -dy * 0.7 + dx * off, dx * 0.7 - dy * off, dy * 0.7 + dx * off, 1.1);
    }
  } else stick.arc(0, 0, 0.55, 0, TAU * 1.05, 1.1);
}

const HEROES = [drawSun, drawFlower, drawHouse, drawWaves];
const SUPPORT = [
  drawMoon,
  drawFish,
  drawTree,
  drawHatchPatch,
  drawSpiral,
  drawScallops,
  drawFlower,
  (ctx: Ctx, stick: Stick) => drawBloom(ctx, stick, 0, 0, 0.9, true),
];

// scheme-mode: semantic — darkest palette colour is the coating, the others are the bands below it
export const scratchArtReveal: PatternGenerator = {
  name: 'scratch-art-reveal',
  displayName: 'Scratch Art Reveal',
  description:
    'Rainbow scratch art: suns, flowers, houses, waves, fish and hatching scraped with a wooden stick into a dark coating, so bright colour bands show through every line.',
  paramDefs,

  generate(ctx: Ctx, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lineWeight = getParam(options, paramDefs, 'lineWeight');
    const detail = getParam(options, paramDefs, 'detail');
    const bandAngle = (getParam(options, paramDefs, 'bandAngle') * Math.PI) / 180;
    const granularity = getParam(options, paramDefs, 'granularity');
    const setting = forkRand(rand);

    const unit = Math.min(width, height) / granularity;
    // Hairlines blur into the dark coating, so a line keeps a width in pixels and there are fewer of them.
    const planned = unit * 0.0092 * lineWeight;
    const pen = Math.max(planned, 1.35 + 0.5 * lineWeight);
    const crowd = pen / planned;

    const all = [bg, ...fgColors];
    const coating = all.reduce((best, color) => (contrastRatio(color, '#000000') < contrastRatio(best, '#000000') ? color : best));
    /** Thin lines need more contrast than fields do, so deep colours are lifted off the coating. */
    const lift = (color: string) => {
      let lifted = color;
      for (let k = 0.08; k < 0.6 && contrastRatio(lifted, coating) < 3.1 * Math.min(1.4, crowd); k += 0.08) lifted = lerpColor(color, '#ffffff', k);
      return lifted;
    };
    const bright = [...new Set(all)].filter((color) => contrastRatio(color, coating) >= 1.35).map(lift);
    const bands = bright.length > 0 ? bright : [lerpColor(coating, '#ffffff', 0.6)];
    if (bands.length === 1) bands.push(lerpColor(bands[0], coating, 0.3));
    ctx.fillStyle = coating;
    ctx.fillRect(0, 0, width, height);

    const bandWidth = unit * 0.105;
    const count = Math.ceil(Math.hypot(width, height) / 2 / bandWidth) + 1;
    const reach = count * bandWidth;
    const [dx, dy] = [Math.cos(bandAngle + Math.PI / 2), Math.sin(bandAngle + Math.PI / 2)];
    const gradient = (x: number, y: number, rotation: number, r: number) => {
      // Gradients follow the current transform, so undo the motif's own turn and size.
      const local = (px: number, py: number) => {
        const [ox, oy] = [(px - x) / r, (py - y) / r];
        return [ox * Math.cos(-rotation) - oy * Math.sin(-rotation), ox * Math.sin(-rotation) + oy * Math.cos(-rotation)] as const;
      };
      const paint = ctx.createLinearGradient(
        ...local(width / 2 - dx * reach, height / 2 - dy * reach),
        ...local(width / 2 + dx * reach, height / 2 + dy * reach),
      );
      return paint;
    };
    const first = Math.floor(setting() * bands.length);
    const addBands = (paint: CanvasGradient) => {
      for (let i = -count; i < count; i++) {
        const color = bands[(((i + first) % bands.length) + bands.length) % bands.length];
        const at = (i + count) / (2 * count);
        const soft = 0.12 / (2 * count);
        paint.addColorStop(Math.min(1, at + soft), color);
        paint.addColorStop(Math.min(1, at + 1 / (2 * count) - soft), color);
      }
      return paint;
    };

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.225, jitter: 0.1 },
        { radius: 0.115, jitter: 0.18 },
        { radius: 0.032, jitter: 0.3, fill: 0.75 },
      ],
    });
    const order = Math.floor(setting() * HEROES.length);

    // Long sweeps of parallel scratches run behind the motifs and stop short of them.
    const [sweepA, sweepB, sweepC] = [setting() * TAU, setting() * TAU, setting() * TAU];
    const rowGap = 0.56;
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;
    const lines = Math.max(1, Math.round((1 + detail * 8.5) / crowd));
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const sweep = new Stick(ctx, setting, addBands(gradient(width / 2, height / 2, 0, unit)), coating, 0.0068 * lineWeight * crowd, detail, crowd);
    const step = 0.03;
    const from = Math.ceil(reachX / step) + 1;
    for (let row = -Math.ceil(reachY / rowGap) - 1; row <= Math.ceil(reachY / rowGap) + 1; row++) {
      for (let line = 0; line < lines; line++) {
        const points = Array.from({ length: 2 * from + 1 }, (_, i) => {
          const x = (i - from) * step;
          const spread = 0.024 * crowd * (1 + 0.45 * Math.sin(x * 1.9 + row * 2.1 + sweepC));
          return {
            x,
            y:
              (row + 0.5) * rowGap +
              0.13 * Math.sin(x * 2.3 + row * 1.7 + sweepA) +
              0.05 * Math.sin(x * 5.1 + row * 0.9 + sweepB) +
              (line - (lines - 1) / 2) * spread,
          };
        });
        sweep.even(points);
      }
    }
    ctx.restore();
    // Rings and ticks this small would only be specks.
    const shown = items.filter(({ r, tier }) => tier < 2 || r >= 5.5);
    for (const { x, y, r, tier } of shown) {
      ctx.fillStyle = coating;
      ctx.beginPath();
      ctx.arc(x, y, r * (tier === 2 ? 1.25 : 1.04), 0, TAU);
      ctx.fill();
    }
    for (const { x, y, r, tier, rand: random } of shown) {
      const pick = random();
      const rotation = (random() - 0.5) * (tier === 2 ? 2 : 0.28);
      if (tier === 2 && pick > 0.05 + detail * 1.4) continue;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rotation);
      ctx.scale(r, r);
      const weight = pen / r;
      const stick = new Stick(ctx, random, addBands(gradient(x, y, rotation, r)), coating, tier === 2 ? weight * 0.8 : weight, detail, crowd);
      if (tier === 0) HEROES[(Math.floor(pick * HEROES.length) + order) % HEROES.length](ctx, stick);
      else if (tier === 1) SUPPORT[Math.floor(pick * SUPPORT.length)](ctx, stick);
      else drawTick(stick);
      ctx.restore();
    }
  },
};
