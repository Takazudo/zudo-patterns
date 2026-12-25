import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'partSize', label: 'Part Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bumpers', label: 'Bumpers', min: 2, max: 6, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'lights', label: 'Lights', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;

const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function fill(ctx: Ctx, color: string, trace: Trace) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx);
  ctx.fill();
}
function stroke(ctx: Ctx, color: string, width: number, trace: Trace) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  trace(ctx);
  ctx.stroke();
}
const disc = (x: number, y: number, r: number): Trace => (ctx) => {
  if (r <= 0) return;
  ctx.moveTo(x + r, y);
  ctx.arc(x, y, r, 0, TAU);
};
const rect = (x: number, y: number, w: number, h: number, r = 0): Trace => (ctx) => ctx.roundRect(x, y, w, h, r);
const line = (points: readonly Dot[], close = false): Trace => (ctx) => {
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  if (close) ctx.closePath();
};
const star = (x: number, y: number, r: number, turn = 0, points = 5, inner = 0.45): Trace =>
  line(Array.from({ length: points * 2 }, (_, i): Dot => {
    const a = turn - TAU / 4 + (i / (points * 2)) * TAU;
    return [x + Math.cos(a) * r * (i % 2 ? inner : 1), y + Math.sin(a) * r * (i % 2 ? inner : 1)];
  }), true);

/** Points close together on a smooth curve through `points`. */
function smooth(points: readonly Dot[], steps = 10): Dot[] {
  const out: Dot[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [p0, p1, p2, p3] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const at = (n: 0 | 1) => 0.5 * (2 * p1[n] + (p2[n] - p0[n]) * t + (2 * p0[n] - 5 * p1[n] + 4 * p2[n] - p3[n]) * t * t + (3 * p1[n] - p0[n] - 3 * p2[n] + p3[n]) * t * t * t);
      out.push([at(0), at(1)]);
    }
  }
  out.push(points[points.length - 1]);
  return out;
}
/** The same curve, moved sideways. */
const beside = (points: readonly Dot[], by: number): Dot[] =>
  points.map(([x, y], i) => {
    const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(points.length - 1, i + 1)]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [x - ((b[1] - a[1]) / long) * by, y + ((b[0] - a[0]) / long) * by];
  });

// ── One table ───────────────────────────────────────────────────────────────
// Unit of length: the width of the cabinet. The table is TALL high and centred.

const TALL = 1.5;
/** Middle of the play area. The lane for the plunger takes the space at the right. */
const MID = -0.04;
const LANE = 0.365;

interface Table {
  ctx: Ctx;
  field: string;
  ray: string;
  art: string;
  art2: string;
  caps: string[];
  cabinet: string;
  metal: string;
  steel: string;
  hot: string;
  gold: string;
  dark: string;
  pale: string;
  edge: number;
  px: number;
  size: number;
  lights: number;
  fine: boolean;
}

/** A solid part with an outline and a short shadow on the playfield. */
function part({ ctx, dark, edge }: Table, color: string, trace: Trace, lift = 0.01) {
  if (lift > 0) {
    ctx.save();
    ctx.translate(lift, lift * 1.3);
    fill(ctx, withAlpha(dark, 0.3), trace);
    ctx.restore();
  }
  fill(ctx, color, trace);
  stroke(ctx, dark, edge, trace);
}

const fieldShape: Trace = (ctx) => {
  ctx.moveTo(-0.45, 0.69);
  ctx.lineTo(-0.45, -0.3);
  ctx.bezierCurveTo(-0.45, -0.56, -0.24, -0.7, 0, -0.7);
  ctx.bezierCurveTo(0.24, -0.7, 0.45, -0.56, 0.45, -0.3);
  ctx.lineTo(0.45, 0.69);
  ctx.closePath();
};

type Theme = 'comet' | 'cat' | 'planet' | 'star' | 'bolt' | 'moon';
const THEMES: Theme[] = ['comet', 'cat', 'planet', 'star', 'bolt', 'moon'];

/** The large picture painted on the playfield. Its middle is the origin. */
function drawArt(t: Table, theme: Theme, roll: readonly number[]) {
  const { ctx, art, art2, hot, gold, dark, pale, edge, fine } = t;
  const thick = edge * 1.6;
  const shape = (color: string, trace: Trace) => {
    fill(ctx, color, trace);
    stroke(ctx, dark, thick, trace);
  };
  if (theme === 'comet') {
    // Bands of the tail sweep up over the whole field
    const tail = (color: string, wide: number, bend: number) =>
      shape(color, (c) => {
        c.moveTo(-wide * 0.9, 0.05);
        c.bezierCurveTo(-0.18 - wide + bend, -0.24, -0.12 + bend, -0.52, 0.2 + bend, -0.9);
        c.lineTo(0.2 + bend + wide * 3.2, -0.9);
        c.bezierCurveTo(0.12 + bend, -0.5, 0.02 + wide, -0.26, wide * 0.9, 0.05);
        c.closePath();
      });
    tail(art2, 0.155, 0);
    tail(art, 0.105, 0.03);
    tail(pale, 0.052, 0.07);
    shape(gold, star(0, 0.06, 0.2, -0.25, 8, 0.66));
    shape(pale, disc(0, 0.06, 0.098));
    shape(hot, star(0, 0.06, 0.082, -0.2));
  } else if (theme === 'cat') {
    for (const s of [-1, 1]) {
      shape(art, line([[s * 0.2, -0.245], [s * 0.205, 0], [s * 0.03, -0.13]], true));
      fill(ctx, hot, line([[s * 0.17, -0.18], [s * 0.172, -0.08], [s * 0.095, -0.13]], true));
    }
    shape(art, (c) => c.ellipse(0, 0.03, 0.215, 0.18, 0, 0, TAU));
    if (fine) for (const s of [-1, 0, 1]) stroke(ctx, dark, thick * 1.3, line([[s * 0.036, -0.142 + Math.abs(s) * 0.007], [s * 0.028, -0.09]]));
    for (const s of [-1, 1]) {
      shape(gold, (c) => c.ellipse(s * 0.09, 0, 0.056, 0.047, s * 0.25, 0, TAU));
      fill(ctx, dark, (c) => c.ellipse(s * 0.085, 0, 0.016, 0.041, 0, 0, TAU));
      fill(ctx, pale, disc(s * 0.085 + 0.018, -0.02, 0.011));
      stroke(ctx, dark, thick, line([[s * 0.11, 0.085], [s * 0.27, 0.06]]));
      stroke(ctx, dark, thick, line([[s * 0.11, 0.105], [s * 0.27, 0.12]]));
    }
    shape(pale, (c) => {
      c.ellipse(-0.032, 0.105, 0.046, 0.036, 0, 0, TAU);
      c.moveTo(0.078, 0.105);
      c.ellipse(0.032, 0.105, 0.046, 0.036, 0, 0, TAU);
    });
    fill(ctx, hot, line([[-0.028, 0.06], [0.028, 0.06], [0, 0.093]], true));
  } else if (theme === 'planet') {
    const ring = (from: number, to: number) => {
      stroke(ctx, dark, 0.07 + thick * 2, (c) => c.ellipse(0, 0.02, 0.265, 0.07, -0.35, from, to));
      stroke(ctx, gold, 0.07, (c) => c.ellipse(0, 0.02, 0.265, 0.07, -0.35, from, to));
      stroke(ctx, hot, 0.02, (c) => c.ellipse(0, 0.02, 0.265, 0.07, -0.35, from, to));
    };
    ctx.lineCap = 'butt';
    ring(Math.PI, TAU);
    shape(art, disc(0, 0.02, 0.172));
    ctx.save();
    ctx.beginPath();
    disc(0, 0.02, 0.172 - thick / 2)(ctx);
    ctx.clip();
    for (const [y, high, color] of [[-0.1, 0.05, art2], [0.0, 0.035, pale], [0.1, 0.06, art2]] as const) {
      stroke(ctx, color, high, (c) => {
        c.moveTo(-0.2, y + 0.06);
        c.quadraticCurveTo(0, y + 0.05, 0.2, y - 0.06);
      });
    }
    ctx.restore();
    ring(0, Math.PI);
    ctx.lineCap = 'round';
  } else if (theme === 'star') {
    shape(art2, star(0, 0.03, 0.285, 0, 5, 0.52));
    shape(art, star(0, 0.03, 0.222, 0, 5, 0.52));
    shape(pale, star(0, 0.03, 0.155, 0, 5, 0.52));
    shape(hot, star(0, 0.03, 0.09, 0, 5, 0.52));
  } else if (theme === 'bolt') {
    shape(art2, star(0, 0.03, 0.24, 0.2, 12, 0.72));
    shape(art, disc(0, 0.03, 0.152));
    shape(gold, line([[0.05, -0.24], [-0.115, 0.06], [-0.015, 0.06], [-0.06, 0.3], [0.125, -0.03], [0.02, -0.03], [0.11, -0.24]], true));
  } else {
    shape(art2, disc(0, 0.02, 0.21));
    shape(gold, (c) => {
      c.arc(0, 0.02, 0.185, 0.72, TAU - 0.95);
      c.bezierCurveTo(-0.02, -0.12, -0.03, 0.05, 0.139, 0.142);
      c.closePath();
    });
    stroke(ctx, dark, thick * 1.2, (c) => c.arc(-0.085, 0.0, 0.032, 0.3, Math.PI - 0.3));
    fill(ctx, hot, disc(-0.105, 0.075, 0.02));
    for (const [x, y, r] of [[0.08, -0.05, 0.05], [0.125, 0.055, 0.03], [0.03, 0.06, 0.022]]) fill(ctx, pale, star(x, y, r, roll[4]));
  }
}

/** A lamp under the playfield: a dark lens, or a lit one with light around it. */
function drawLamp(t: Table, x: number, y: number, r: number, color: string, lit: boolean, shape?: Trace) {
  const { ctx, dark, pale, field, edge, px, lights } = t;
  if (r < px * 1.3) return;
  const body = shape ?? disc(x, y, r);
  if (lit) fill(ctx, withAlpha(pale, 0.16 + lights * 0.24), disc(x, y, r * (1.5 + lights * 0.55)));
  fill(ctx, lit ? lerpColor(color, pale, 0.45) : lerpColor(color, field, 0.45), body);
  stroke(ctx, dark, edge, body);
  if (lit && !shape && r > px * 3) fill(ctx, pale, disc(x - r * 0.18, y - r * 0.2, r * 0.42));
}

function drawBumper(t: Table, x: number, y: number, r: number, cap: string, face: number, lit: boolean) {
  const { ctx, dark, pale, metal, gold, hot, edge, px, lights } = t;
  if (lit) {
    fill(ctx, withAlpha(pale, 0.14 + lights * 0.16), disc(x, y, r * 1.62));
    if (r > px * 7) stroke(ctx, lerpColor(gold, pale, 0.35), Math.max(edge, r * 0.07), (c) => {
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * TAU;
        c.moveTo(x + Math.cos(a) * r * 1.2, y + Math.sin(a) * r * 1.2);
        c.lineTo(x + Math.cos(a) * r * (i % 2 ? 1.36 : 1.5), y + Math.sin(a) * r * (i % 2 ? 1.36 : 1.5));
      }
    });
  }
  fill(ctx, withAlpha(dark, 0.32), disc(x + r * 0.13, y + r * 0.2, r * 1.06));
  fill(ctx, dark, disc(x, y, r * 1.06));
  fill(ctx, metal, disc(x, y, r));
  stroke(ctx, lerpColor(metal, dark, 0.45), Math.max(edge * 0.8, r * 0.05), disc(x, y, r * 0.9));
  fill(ctx, dark, disc(x, y, r * 0.8));
  fill(ctx, cap, disc(x, y, r * 0.75));
  const inner = contrastingColor(cap, [pale, dark], 1.6);
  if (face < 0.3) {
    fill(ctx, inner, star(x, y, r * 0.6, 0, 5, 0.46));
    fill(ctx, cap, disc(x, y, r * 0.14));
  } else if (face < 0.55) {
    fill(ctx, inner, disc(x, y, r * 0.54));
    fill(ctx, hot === cap ? gold : hot, disc(x, y, r * 0.36));
    fill(ctx, inner, disc(x, y, r * 0.16));
  } else if (face < 0.8) {
    fill(ctx, inner, (c) => {
      for (let i = 0; i < 8; i++) {
        c.moveTo(x, y);
        c.arc(x, y, r * 0.75, (i / 8) * TAU, ((i + 0.5) / 8) * TAU);
        c.closePath();
      }
    });
    fill(ctx, dark, disc(x, y, r * 0.32));
    fill(ctx, gold === cap ? hot : gold, disc(x, y, r * 0.26));
  } else {
    fill(ctx, inner, (c) => {
      for (let i = 0; i < 6; i++) disc(x + Math.cos((i / 6) * TAU) * r * 0.4, y + Math.sin((i / 6) * TAU) * r * 0.4, r * 0.2)(c);
    });
    fill(ctx, gold === cap ? hot : gold, disc(x, y, r * 0.25));
  }
  if (r > px * 8) stroke(ctx, withAlpha(pale, 0.85), r * 0.09, (c) => c.arc(x, y, r * 0.64, Math.PI + 0.25, Math.PI + 1.15));
}

function drawFlipper(t: Table, x: number, y: number, side: number, angle: number, color: string) {
  const { ctx, pale, dark, size, metal, edge } = t;
  const [big, small, long] = [0.034 * size, 0.018 * size, 0.138];
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(-side, 1);
  ctx.rotate(angle);
  const full: Trace = (c) => {
    c.arc(0, 0, big, Math.PI / 2 + 0.11, (Math.PI * 3) / 2 - 0.11);
    c.arc(long, 0, small, -Math.PI / 2 - 0.11, Math.PI / 2 + 0.11);
    c.closePath();
  };
  part(t, color, full, 0.012);
  fill(ctx, pale, (c) => {
    c.moveTo(0.03, -big * 0.32);
    c.lineTo(long * 0.92, -small * 0.35);
    c.lineTo(long * 0.92, small * 0.35);
    c.lineTo(0.03, big * 0.32);
    c.closePath();
  });
  fill(ctx, dark, disc(0, 0, big * 0.52));
  fill(ctx, metal, disc(0, 0, big * 0.52 - edge));
  ctx.restore();
}

/** Metal rail: a light line with a dark one around it. */
function rail({ ctx, metal, dark, edge, px }: Table, points: readonly Dot[], width = 0.014) {
  const w = Math.max(width, px * 1.4);
  stroke(ctx, dark, w + edge * 1.7, line(points));
  stroke(ctx, metal, w, line(points));
}

function drawBall(t: Table, x: number, y: number, r: number) {
  const { ctx, metal, steel, pale, dark } = t;
  fill(ctx, withAlpha(dark, 0.35), disc(x + r * 0.3, y + r * 0.45, r));
  fill(ctx, dark, disc(x, y, r * 1.14));
  fill(ctx, steel, disc(x, y, r));
  fill(ctx, metal, disc(x - r * 0.12, y - r * 0.14, r * 0.8));
  fill(ctx, pale, disc(x - r * 0.3, y - r * 0.34, r * 0.36));
}

/** Where bumpers stand, about their common middle, for each count. */
const CLUSTERS: Record<number, Dot[]> = {
  2: [[-0.13, 0.03], [0.13, -0.03]],
  3: [[-0.13, -0.07], [0.13, -0.07], [0, 0.1]],
  4: [[0, -0.125], [-0.15, 0], [0.15, 0], [0, 0.125]],
  5: [[-0.14, -0.1], [0.14, -0.1], [0, 0], [-0.14, 0.1], [0.14, 0.1]],
  6: [[-0.075, -0.13], [0.075, -0.13], [-0.16, 0], [0.16, 0], [-0.075, 0.13], [0.075, 0.13]],
};
const CLUSTER_SIZE: Record<number, number> = { 2: 0.092, 3: 0.084, 4: 0.076, 5: 0.066, 6: 0.06 };

function drawTable(t: Table, theme: Theme, bumpers: number, roll: readonly number[], lampRand: Rand) {
  const { ctx, field, ray, caps, cabinet, metal, steel, hot, gold, dark, pale, edge, px, size, lights, fine } = t;
  const mirror = roll[0] < 0.5 ? -1 : 1;
  const wide = roll[1] < 0.5;
  /** Turn a place at the left of the play area over to the other side. */
  const flip = (points: readonly Dot[]): Dot[] => points.map(([x, y]) => [MID + (x - MID) * mirror, y]);
  const lampRolls = rolls(lampRand, 60);
  let used = 0;
  const lamp = (x: number, y: number, r: number, color: string, shape?: Trace) => drawLamp(t, x, y, r * Math.sqrt(size), color, lampRolls[used++ % 60] < lights, shape);

  // ── Cabinet ──
  fill(ctx, withAlpha(dark, 0.3), rect(-0.48, -TALL / 2 + 0.03, 1, TALL, 0.05));
  part(t, cabinet, rect(-0.5, -TALL / 2, 1, TALL, 0.045), 0);
  for (const s of [-1, 1]) {
    ctx.fillStyle = metal;
    ctx.fillRect(s * 0.474 - 0.011, -TALL / 2 + 0.03, 0.022, TALL - 0.06);
  }
  if (fine) {
    // Corner plates beside the arch
    for (const s of [-1, 1]) {
      const corner = contrastingColor(cabinet, [gold, hot, pale], 1.6);
      fill(ctx, corner, star(s * 0.385, -0.64, 0.045, s * 0.3));
      fill(ctx, corner, disc(s * 0.29, -0.703, 0.014));
      fill(ctx, corner, disc(s * 0.428, -0.53, 0.014));
    }
  }

  // ── Painted field ──
  ctx.save();
  ctx.beginPath();
  fieldShape(ctx);
  ctx.clip();
  ctx.fillStyle = field;
  ctx.fillRect(-0.5, -0.75, 1, 1.5);
  const [ax, ay] = [MID, 0.12];
  const rays = 11;
  fill(ctx, ray, (c) => {
    for (let i = 0; i < rays; i++) {
      const [a, b] = [((i + roll[2]) / rays) * TAU, ((i + roll[2] + 0.5) / rays) * TAU];
      c.moveTo(ax, ay);
      c.lineTo(ax + Math.cos(a) * 1.4, ay + Math.sin(a) * 1.4);
      c.lineTo(ax + Math.cos(b) * 1.4, ay + Math.sin(b) * 1.4);
      c.closePath();
    }
  });
  if (fine) {
    for (let i = 0; i < 12; i++) {
      const [x, y] = [mix(-0.42, 0.34, (i * 0.618 + roll[3]) % 1), mix(-0.62, 0.56, ((i + 0.5) / 12 + roll[4] * 0.05) % 1)];
      if (Math.hypot(x - ax, y - ay) > 0.26) fill(ctx, i % 3 ? withAlpha(pale, 0.55) : gold, star(x, y, 0.014 + (i % 4) * 0.007, i, i % 2 ? 4 : 5, i % 2 ? 0.3 : 0.45));
    }
  }
  ctx.save();
  ctx.translate(ax, ay);
  if (theme === 'comet') ctx.scale(-mirror, 1);
  drawArt(t, theme, roll);
  ctx.restore();
  // Apron under the flippers
  part(t, cabinet, line([[-0.47, 0.565], [MID - 0.09, 0.645], [MID - 0.09, 0.72], [-0.47, 0.72]], true), 0);
  part(t, cabinet, line([[LANE, 0.565], [MID + 0.09, 0.645], [MID + 0.09, 0.72], [LANE, 0.72]], true), 0);
  // Lane for the plunger
  ctx.fillStyle = lerpColor(field, dark, 0.45);
  ctx.fillRect(LANE, -0.3, 0.1, 1);
  ctx.restore();
  if (fine) {
    for (const [x, y] of [[-0.31, 0.65], [0.24, 0.65]]) fill(ctx, contrastingColor(cabinet, [gold, hot, pale], 1.6), star(x, y, 0.024));
  }

  // ── Orbit: the ball runs from the plunger around the arch ──
  const orbit = smooth([[LANE, 0.68], [LANE, 0.3], [LANE, -0.1], [LANE, -0.28], [0.315, -0.45], [0.2, -0.565], [0.09, -0.6]], 8);
  stroke(ctx, dark, 0.024 + edge * 1.6, fieldShape);
  stroke(ctx, metal, 0.024, fieldShape);
  if (fine) {
    // Bulbs along the arch
    for (let i = 0; i <= 12; i++) {
      const a = Math.PI + (i / 12) * Math.PI;
      const [x, y] = [Math.cos(a) * 0.452, -0.31 + Math.sin(a) * 0.392 * (1 + 0.055 * Math.abs(Math.sin(2 * a)))];
      lamp(x, y, 0.0135, gold);
    }
  }
  rail(t, orbit, 0.014);

  // ── Plunger ──
  const down = 0.5 + roll[5] * 0.06;
  part(t, steel, rect(0.392, down + 0.035, 0.028, 0.69 - down), 0);
  stroke(ctx, metal, Math.max(0.011, px), line(Array.from({ length: 9 }, (_, i): Dot => [0.406 + (i % 2 ? 0.02 : -0.02), mix(down + 0.045, 0.66, i / 8)])));
  part(t, hot, rect(0.378, down, 0.056, 0.034, 0.01), 0);
  if (roll[6] < 0.6) drawBall(t, 0.406, down - 0.032, 0.026 * Math.sqrt(size));

  // ── Lamps on the field ──
  const show = 0.35 + lights * 0.65;
  const arc = Math.round(9 * show);
  for (let i = 0; i < arc; i++) {
    const a = mix(0.5, Math.PI - 0.5, arc > 1 ? i / (arc - 1) : 0.5);
    lamp(ax + Math.cos(a) * 0.265, ay + 0.02 + Math.sin(a) * 0.235, 0.019, caps[i % caps.length]);
  }
  for (let i = 0; i < 3; i++) lamp(MID, 0.43 + i * 0.052, 0.017 - i * 0.002, i % 2 ? gold : hot);

  // ── Side guides, slingshots and flippers ──
  for (const s of [-1, 1]) {
    const at = (points: readonly Dot[]): Dot[] => points.map(([x, y]) => [MID + (x - MID) * -s, y]);
    rail(t, smooth(at([[-0.365, 0.2], [-0.365, 0.33], [-0.355, 0.4], [-0.3, 0.45], [-0.215, 0.498]]), 8), 0.015);
    const kicker = at([[-0.295, 0.19], [-0.295, 0.34], [-0.165, 0.425]]);
    ctx.lineJoin = 'round';
    const sling: Trace = line(kicker, true);
    ctx.save();
    ctx.translate(0.01, 0.013);
    stroke(ctx, withAlpha(dark, 0.3), 0.05 * size, sling);
    ctx.restore();
    stroke(ctx, dark, 0.05 * size, sling);
    stroke(ctx, pale, 0.05 * size - edge * 2, sling);
    fill(ctx, caps[s < 0 ? 0 : 1 % caps.length], sling);
    stroke(ctx, dark, edge, sling);
    const middle: Dot = [(kicker[0][0] + kicker[1][0] + kicker[2][0]) / 3, (kicker[0][1] + kicker[1][1] + kicker[2][1]) / 3 + 0.008];
    lamp(middle[0], middle[1], 0.02, gold);
    for (const [x, y] of kicker) {
      fill(ctx, dark, disc(x, y, 0.014 * size));
      fill(ctx, hot, disc(x, y, 0.014 * size - edge * 0.8));
    }
    const up = s < 0 ? roll[7] < 0.35 : roll[7] > 0.75;
    drawFlipper(t, MID - s * -0.172, 0.502, s, up ? -0.42 : 0.46, hot);
    lamp(MID + s * 0.366, 0.3, 0.016, gold);
  }

  // ── Bumpers ──
  const [bx, by] = [MID, wide ? -0.235 : -0.25];
  const spots = CLUSTERS[bumpers].map(([x, y]): Dot => [bx + x * mirror * (wide ? 0.94 : 1), by + y]);
  const r = CLUSTER_SIZE[bumpers] * size;

  // Lanes at the top, with a lamp in each
  for (let i = 0; i < 4; i++) {
    const x = MID - 0.02 + (i - 1.5) * 0.088;
    part(t, caps[i % caps.length], rect(x - 0.011, -0.585, 0.022, 0.085, 0.011), 0.007);
    if (i < 3) lamp(x + 0.044, -0.535, 0.017, gold);
  }

  // ── Ball and its trail, from a flipper over the bumpers ──
  const order = [...spots.keys()].sort((a, b) => ((a * 7 + Math.floor(roll[8] * 9)) % 5) - ((b * 7 + Math.floor(roll[8] * 9)) % 5) || a - b).slice(0, 3);
  const route: Dot[] = [[MID + 0.06 * mirror, 0.5], ...order.map((n) => spots[n]), [MID - 0.2 * mirror, 0.02]];
  const path: Dot[] = route.map((point, i) => {
    if (i === 0 || i === route.length - 1) return point;
    const toward = (to: Dot) => {
      const long = Math.hypot(to[0] - point[0], to[1] - point[1]) || 1;
      return [(to[0] - point[0]) / long, (to[1] - point[1]) / long];
    };
    const [p, q] = [toward(route[i - 1]), toward(route[i + 1])];
    const [dx, dy] = [p[0] + q[0], p[1] + q[1]];
    const long = Math.hypot(dx, dy) || 1;
    return [point[0] + (dx / long) * r * 1.3, point[1] + (dy / long) * r * 1.3];
  });
  const drawTrail = () => {
    // The ball as it was a moment ago, again and again, fainter with time
    const ball = 0.03 * Math.sqrt(size);
    const legs = path.slice(1).map((to, i) => Math.hypot(to[0] - path[i][0], to[1] - path[i][1]));
    const total = legs.reduce((sum, long) => sum + long, 0);
    const count = Math.round(total / (ball * 1.25));
    for (let i = 1; i < count; i++) {
      let far = (i / count) * total;
      let leg = 0;
      while (leg < legs.length - 1 && far > legs[leg]) far -= legs[leg++];
      const t = Math.min(1, far / legs[leg]);
      const age = i / count;
      fill(ctx, withAlpha(pale, mix(0.25, 0.85, age)), disc(mix(path[leg][0], path[leg + 1][0], t), mix(path[leg][1], path[leg + 1][1], t), Math.max(px * 0.7, ball * mix(0.28, 0.9, age))));
    }
  };

  spots.forEach(([x, y], i) => drawBumper(t, x, y, r, caps[i % caps.length], (roll[9] + i * 0.29) % 1, lampRolls[(i * 7 + 3) % 60] < 0.15 + lights * 0.75));

  // ── Drop targets ──
  const bank: Dot[] = wide ? [] : flip([[0.32, -0.16], [0.32, -0.095], [0.32, -0.03], [0.32, 0.035], [0.32, 0.1]]);
  bank.forEach(([x, y], i) => {
    const fallen = (i + Math.floor(roll[10] * 5)) % 4 === 0;
    part(t, dark, rect(x - 0.012, y - 0.028, 0.03, 0.056), 0);
    if (!fallen) part(t, caps[(i + 1) % caps.length], rect(x - 0.024 * size, y - 0.025, 0.028 * size, 0.05, 0.006), 0.006);
    lamp(x - 0.062 * mirror, y, 0.012, gold, line([[x - 0.082 * mirror, y - 0.014], [x - 0.05 * mirror, y], [x - 0.082 * mirror, y + 0.014]], true));
  });

  // ── Ramp ──
  const ramp = smooth(flip(wide
    ? [[0.185, 0.15], [0.245, 0.0], [0.285, -0.17], [0.24, -0.35], [0.1, -0.445], [-0.1, -0.455], [-0.29, -0.38], [-0.375, -0.22], [-0.402, 0], [-0.405, 0.15], [-0.405, 0.27]]
    : [[-0.2, 0.13], [-0.262, 0.0], [-0.288, -0.15], [-0.288, -0.33], [-0.315, -0.395], [-0.36, -0.4], [-0.396, -0.35], [-0.402, -0.2], [-0.405, 0], [-0.405, 0.27]]), 9);
  const half = 0.036 * mix(1, size, 0.5);
  const [left, right] = [beside(ramp, -half), beside(ramp, half)];
  ctx.save();
  ctx.translate(0.014, 0.02);
  stroke(ctx, withAlpha(dark, 0.26), half * 2, line(ramp));
  ctx.restore();
  const plastic = lerpColor(caps[1 % caps.length], pale, 0.55);
  ctx.lineCap = 'butt';
  stroke(ctx, withAlpha(plastic, 0.82), half * 2, line(ramp));
  if (half > px * 3) {
    const chevrons = Math.floor(ramp.length / 7);
    for (let i = 0; i < chevrons; i++) {
      const n = 4 + i * 7;
      if (n >= ramp.length - 2) break;
      const [[x, y], next] = [ramp[n], ramp[n + 1]];
      const a = Math.atan2(next[1] - y, next[0] - x);
      const at = (u: number, v: number): Dot => [x + Math.cos(a) * u - Math.sin(a) * v, y + Math.sin(a) * u + Math.cos(a) * v];
      const lit = lampRolls[(i * 5 + 1) % 60] < lights;
      stroke(ctx, lit ? hot : lerpColor(plastic, dark, 0.4), Math.max(0.011, px * 1.1), line([at(-0.011, -half * 0.5), at(0.013, 0), at(-0.011, half * 0.5)]));
    }
  }
  ctx.lineCap = 'round';
  rail(t, left, 0.01);
  rail(t, right, 0.01);
  // Its entrance, with lit arrows before it
  const [door, after] = [ramp[0], ramp[3]];
  const lead = Math.atan2(after[1] - door[1], after[0] - door[0]);
  const from = (u: number, v: number): Dot => [door[0] + Math.cos(lead) * u - Math.sin(lead) * v, door[1] + Math.sin(lead) * u + Math.cos(lead) * v];
  part(t, metal, line([from(0.016, -half * 1.1), from(-0.028, -half * 1.5), from(-0.028, half * 1.5), from(0.016, half * 1.1)], true), 0.005);
  for (let i = 0; i < 3; i++) {
    const u = -0.075 - i * 0.05;
    const [x, y] = from(u, 0);
    lamp(x, y, 0.02, caps[i % caps.length], line([from(u - 0.017, -0.024), from(u + 0.02, 0), from(u - 0.017, 0.024)], true));
  }

  drawTrail();
  drawBall(t, ...path[path.length - 1] as [number, number], 0.03 * Math.sqrt(size));
  if (fine) {
    for (const [x, y] of path.slice(1, -1)) {
      fill(ctx, dark, star(x, y, 0.034 + edge, 0.4, 7, 0.5));
      fill(ctx, gold, star(x, y, 0.034, 0.4, 7, 0.5));
    }
  }
}

// scheme-mode: semantic — bg as the arcade floor, other colours take turns as playfield, art, caps and lamps
export const pinballPlayfield: PatternGenerator = {
  name: 'pinball-playfield',
  displayName: 'Pinball Playfield',
  description:
    'Pinball tables from above: ringed bumpers, a curved ramp, flippers, slingshots, drop targets, rows of lamps and a silver ball that bounces from bumper to bumper over bold art of comets, cats, stars and planets. Arcade, retro game.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const partSize = getParam(options, paramDefs, 'partSize');
    const bumpers = Math.round(getParam(options, paramDefs, 'bumpers'));
    const lights = getParam(options, paramDefs, 'lights');
    const granularity = getParam(options, paramDefs, 'granularity');

    const scene = rolls(rand, 6);
    const place = forkPlaces(rand);

    // ── Colours ──
    const glow = (color: string) => contrastRatio(color, '#000000');
    const seen = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = seen.length > 0 ? seen : [contrastingColor(bg, [...fgColors, '#808080'], 1.5)];
    const sorted = [bg, ...pool].sort((p, q) => glow(p) - glow(q));
    const pale = lerpColor(sorted[sorted.length - 1], '#ffffff', 0.35);
    let dark = lerpColor(sorted[0], '#000000', 0.2);
    for (let i = 0; i < 6 && contrastRatio(dark, pale) < 8; i++) dark = lerpColor(dark, '#000000', 0.25);
    const rich = pool.length > 2;
    const only = pool[0];
    const tones = rich ? pool : [lerpColor(only, dark, 0.35), lerpColor(only, pale, 0.3), lerpColor(only, pale, 0.62)];
    const bright = tones.filter((color) => contrastRatio(color, dark) >= 2);
    const vivid = bright.length > 1 ? bright : tones.map((color) => lerpColor(color, pale, 0.35));
    const gold = rich ? nearestHue(vivid, 45) : tones[2];
    const hot = rich ? nearestHue(withoutColor(vivid, gold), 2) : tones[1];

    const angle = (scene[0] < 0.5 ? -1 : 1) * mix(0.1, 0.24, scene[1]);
    const unit = Math.min(width, height) / granularity;
    const scale = 0.72;
    const [stepX, stepY] = [1.07 * scale, (TALL + 0.09) * scale];
    const inPicture = pictureTest({ width, height }, { unit, angle });
    const reach = Math.hypot(width, height) / 2 / unit;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(angle);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // ── Arcade carpet between the tables ──
    const px = 1 / unit;
    const [midX, midY] = [(scene[2] - 0.5) * 0.16, (scene[3] - 0.5) * 0.12];
    for (let col = Math.floor((-reach - midX) / stepX) - 1; col <= Math.ceil((reach - midX) / stepX) + 1; col++) {
      const lift = midY + wrapIndex(col, 2) * stepY * 0.5 + (wrapIndex(col, 4) > 1 ? 0.06 : 0);
      for (let row = Math.floor((-reach - lift) / stepY) - 1; row <= Math.ceil((reach - lift) / stepY) + 1; row++) {
        const [x, y] = [midX + col * stepX, lift + row * stepY];
        if (!inPicture(x, y, Math.hypot(stepX, stepY) / 2)) continue;
        const roll = rolls(place(1, col, row), 14);
        const key = col * 2 + row * 3 + Math.floor(scene[4] * 12);
        // Fewer lights leave the painted field darker.
        const field = lerpColor(tones[wrapIndex(key, tones.length)], dark, (1 - lights) * 0.42);
        const others = withoutColor(vivid, field).filter((color) => contrastRatio(color, field) >= 1.3);
        const inks = others.length > 1 ? others : [lerpColor(field, pale, 0.6), lerpColor(field, dark, 0.4)];
        const turned = inks.map((_, i) => inks[wrapIndex(i + Math.floor(roll[11] * inks.length), inks.length)]);
        const on = (color: string) => contrastingColor(field, [color, ...turned.filter((other) => other !== hot && other !== gold), pale, dark], 1.35);
        ctx.save();
        ctx.translate(x, y);
        for (let i = 0; i < 5; i++) {
          // Confetti in the aisles
          const [u, v] = [(roll[12] + i * 0.37) % 1, (roll[13] + i * 0.618) % 1];
          fill(ctx, pool[i % pool.length], i % 2 ? disc(stepX / 2, (v - 0.5) * stepY, 0.007) : star((u - 0.5) * stepX, stepY / 2, 0.016, i));
        }
        ctx.scale(scale, scale);
        const small = px / scale;
        drawTable(
          {
            ctx,
            field,
            ray: lerpColor(field, contrastRatio(field, dark) > 4 ? dark : pale, 0.17),
            art: turned[0],
            art2: turned[1 % turned.length],
            caps: turned.slice(0, 4),
            cabinet: lerpColor(tones[wrapIndex(key + 1 + Math.floor(roll[11] * 2), tones.length)], dark, 0.45),
            metal: lerpColor(pale, dark, 0.12),
            steel: lerpColor(pale, dark, 0.45),
            hot: on(hot),
            gold: on(gold),
            dark,
            pale,
            edge: Math.max(0.0065, small * 0.9),
            px: small,
            size: partSize,
            lights,
            fine: small < 0.0065,
          },
          THEMES[wrapIndex(col + row * 2 + Math.floor(scene[5] * THEMES.length) + (roll[10] < 0.3 ? 3 : 0), THEMES.length)],
          bumpers,
          roll,
          place(2, col, row),
        );
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
