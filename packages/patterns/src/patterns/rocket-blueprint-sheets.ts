import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'craftSize', label: 'Craft Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'detail', label: 'Detail', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'sheetGrid', label: 'Sheet Grid', min: 0.2, max: 1, step: 0.05, defaultValue: 0.55 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** One sheet's pens and colours. Lengths are in the craft's own unit. */
interface Draft {
  ctx: Ctx;
  heavy: number;
  thin: number;
  /** Distance between hatching lines. */
  hatch: number;
  line: string;
  soft: string;
  paper: string;
  /** Outer skin that is not cut open. */
  skin: string;
  /** Hollow space inside a cut. */
  hollow: string;
  a: string;
  b: string;
  c: string;
  glass: string;
  detail: number;
}

// ── Traces ──────────────────────────────────────────────────────────────────

const polygon = (...points: readonly Dot[]): Trace => (ctx) => {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
};
const strokeOf = (...points: readonly Dot[]): Trace => (ctx) => points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
const circle = (x: number, y: number, r: number): Trace => (ctx) => {
  ctx.moveTo(x + r, y);
  ctx.arc(x, y, r, 0, TAU);
};
const box = (x: number, y: number, w: number, h: number, r: number | number[] = 0): Trace => (ctx) => ctx.roundRect(x, y, w, h, r);
const all = (...traces: readonly Trace[]): Trace => (ctx) => traces.forEach((trace) => trace(ctx));

// ── Pens ────────────────────────────────────────────────────────────────────

function part(d: Draft, trace: Trace, fill?: string, weight: 'heavy' | 'thin' | 'none' = 'heavy') {
  const { ctx } = d;
  ctx.beginPath();
  trace(ctx);
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (weight === 'none') return;
  ctx.strokeStyle = d.line;
  ctx.lineWidth = d[weight];
  ctx.stroke();
}

function pen(d: Draft, trace: Trace, weight: 'heavy' | 'thin' = 'thin', color = d.line) {
  const { ctx } = d;
  ctx.strokeStyle = color;
  ctx.lineWidth = d[weight];
  ctx.beginPath();
  trace(ctx);
  ctx.stroke();
}

function within(d: Draft, trace: Trace, draw: () => void, rule: CanvasFillRule = 'nonzero') {
  const { ctx } = d;
  ctx.save();
  ctx.beginPath();
  trace(ctx);
  ctx.clip(rule);
  draw();
  ctx.restore();
}

/** A cut face: solid material filled with slanted lines. */
function cut(d: Draft, trace: Trace, [x0, y0, x1, y1]: readonly [number, number, number, number], rule: CanvasFillRule = 'nonzero', lean = 1) {
  const { ctx } = d;
  within(
    d,
    trace,
    () => {
      ctx.fillStyle = d.paper;
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      pen(d, (c) => {
        const tall = y1 - y0;
        for (let x = x0 - tall; x < x1; x += d.hatch) {
          c.moveTo(x, lean > 0 ? y1 : y0);
          c.lineTo(x + tall, lean > 0 ? y0 : y1);
        }
      });
    },
    rule,
  );
  pen(d, trace, 'heavy');
}

function axis(d: Draft, from: Dot, to: Dot) {
  const { ctx } = d;
  const long = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const dash = Math.max(long / 16, d.thin * 9);
  ctx.setLineDash([dash, dash * 0.22, dash * 0.12, dash * 0.22]);
  ctx.lineCap = 'butt';
  pen(d, strokeOf(from, to), 'thin', d.c);
  ctx.setLineDash([]);
  ctx.lineCap = 'round';
}

/** A dimension line with arrowheads, `off` away from the two points it measures. */
function measure(d: Draft, from: Dot, to: Dot, off: number, gap = 0.012) {
  const { ctx } = d;
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const long = Math.hypot(dx, dy) || 1;
  const [ux, uy] = [dx / long, dy / long];
  const [nx, ny] = [-uy, ux];
  const way = Math.sign(off);
  const shift = ([x, y]: Dot, by: number): Dot => [x + nx * by, y + ny * by];
  const [p, q] = [shift(from, off), shift(to, off)];
  pen(d, all(strokeOf(shift(from, gap * way), shift(from, off + 0.014 * way)), strokeOf(shift(to, gap * way), shift(to, off + 0.014 * way)), strokeOf(p, q)), 'thin', d.soft);
  const [size, wide] = [Math.min(d.thin * 9, long * 0.3), d.thin * 2.6];
  ctx.fillStyle = d.line;
  ctx.beginPath();
  for (const [[x, y], s] of [[p, 1], [q, -1]] as const) {
    ctx.moveTo(x, y);
    ctx.lineTo(x + ux * size * s + nx * wide, y + uy * size * s + ny * wide);
    ctx.lineTo(x + ux * size * s - nx * wide, y + uy * size * s - ny * wide);
    ctx.closePath();
  }
  ctx.fill();
}

/** A pointer with a dot on the part and a ringed marker at its end. */
function pointer(d: Draft, from: Dot, to: Dot, color: string) {
  pen(d, strokeOf(from, to), 'thin', d.soft);
  part(d, circle(from[0], from[1], d.thin * 2.2), d.line, 'none');
  part(d, circle(to[0], to[1], d.heavy * 3), color, 'thin');
}

// ── Large craft: `x` runs from the tail to the nose ─────────────────────────

interface Craft {
  /** Room it takes, dimension lines included. */
  size: Dot;
  draw: (d: Draft, roll: readonly number[]) => void;
}

function bell(d: Draft, x: number, y: number, size: number, sliced: boolean) {
  const outer: Trace = (ctx) => {
    ctx.moveTo(x, y - size * 0.3);
    ctx.quadraticCurveTo(x - size * 0.45, y - size * 0.34, x - size * 1.25, y - size * 0.72);
    ctx.lineTo(x - size * 1.25, y + size * 0.72);
    ctx.quadraticCurveTo(x - size * 0.45, y + size * 0.34, x, y + size * 0.3);
    ctx.closePath();
  };
  part(d, outer, sliced ? d.hollow : d.b);
  if (sliced) {
    const flame = polygon([x - size * 0.2, y], [x - size * 1.25, y - size * 0.4], [x - size * 1.25, y + size * 0.4]);
    part(d, flame, d.a, 'none');
  } else {
    pen(d, all(strokeOf([x - size * 0.5, y - size * 0.4], [x - size * 0.5, y + size * 0.4]), strokeOf([x - size * 0.88, y - size * 0.54], [x - size * 0.88, y + size * 0.54])));
  }
}

/** Two halves of one body of revolution: skin above the axis, cut open below it. */
function halfSection(d: Draft, hull: Trace, inner: Trace, reach: readonly [number, number, number], draw: { skin: () => void; inside: () => void }) {
  const [x0, x1, r] = reach;
  within(d, hull, () => {
    part(d, box(x0, -r, x1 - x0, r), d.skin, 'none');
    part(d, box(x0, 0, x1 - x0, r), d.hollow, 'none');
    within(d, box(x0, -r, x1 - x0, r), draw.skin);
    within(d, box(x0, 0, x1 - x0, r), draw.inside);
  });
  within(d, box(x0, 0, x1 - x0, r + d.heavy), () => cut(d, all(hull, inner), [x0, 0, x1, r], 'evenodd'));
  pen(d, hull, 'heavy');
  pen(d, strokeOf([x0, 0], [x1, 0]), 'heavy');
}

function tank(d: Draft, x0: number, x1: number, r: number, color: string) {
  const dome = Math.min(r, (x1 - x0) * 0.4) * 0.8;
  const trace: Trace = (ctx) => {
    ctx.moveTo(x0 + dome, -r);
    ctx.lineTo(x1 - dome, -r);
    ctx.ellipse(x1 - dome, 0, dome, r, 0, -Math.PI / 2, Math.PI / 2);
    ctx.lineTo(x0 + dome, r);
    ctx.ellipse(x0 + dome, 0, dome, r, 0, Math.PI / 2, Math.PI * 1.5);
    ctx.closePath();
  };
  part(d, trace, color);
  const ribs = d.detail > 0.45 ? 4 : 2;
  pen(d, all(...Array.from({ length: ribs }, (_, i) => mix(x0 + dome, x1 - dome, (i + 0.5) / ribs)).map((x) => strokeOf([x, r * 0.68], [x, r]))));
}

/** Rings seen along the axis. */
function crossCut(d: Draft, x: number, y: number, r: number, kind: number) {
  axis(d, [x - r * 1.35, y], [x + r * 1.35, y]);
  axis(d, [x, y - r * 1.35], [x, y + r * 1.35]);
  cut(d, all(circle(x, y, r), circle(x, y, r * 0.86)), [x - r, y - r, x + r, y + r], 'evenodd');
  part(d, circle(x, y, r * 0.86), d.hollow);
  if (kind === 0) {
    for (let i = 0; i < 5; i++) {
      const [ex, ey] = i === 0 ? [x, y] : [x + Math.cos((i / 4) * TAU + TAU / 8) * r * 0.52, y + Math.sin((i / 4) * TAU + TAU / 8) * r * 0.52];
      part(d, circle(ex, ey, r * 0.25), d.b);
      part(d, circle(ex, ey, r * 0.11), d.a, 'thin');
    }
  } else if (kind === 1) {
    part(d, circle(x, y, r * 0.7), d.a);
    part(d, circle(x, y, r * 0.18), d.paper);
    pen(d, all(...Array.from({ length: 8 }, (_, i) => (i / 8) * TAU).map((t) => strokeOf([x + Math.cos(t) * r * 0.7, y + Math.sin(t) * r * 0.7], [x + Math.cos(t) * r * 0.86, y + Math.sin(t) * r * 0.86]))));
  } else {
    part(d, polygon(...Array.from({ length: 6 }, (_, i): Dot => [x + Math.cos((i / 6) * TAU) * r * 0.6, y + Math.sin((i / 6) * TAU) * r * 0.6])), d.b);
    part(d, circle(x, y, r * 0.28), d.a);
    for (const s of [-1, 1]) part(d, box(x + s * r * 0.7 - r * 0.07, y - r * 0.3, r * 0.14, r * 0.6), d.glass, 'thin');
  }
}

const stagedRocket: Craft = {
  size: [1.2, 0.72],
  draw(d, roll) {
    const { ctx } = d;
    const [R, r2, head] = [0.098, 0.074, 0.098];
    const s1 = 0.44 + roll[0] * 0.06;
    const [s2, s3] = [s1 + 0.055, 0.735];
    const boosters = roll[1] < 0.62;
    ctx.save();
    ctx.translate(-0.47, -0.1);
    axis(d, [-0.13, 0], [1.05, 0]);
    const hullOf = (t: number): Trace => (c) => {
      c.moveTo(0, -R + t);
      c.lineTo(s1, -R + t);
      c.lineTo(s2, -r2 + t);
      c.lineTo(s3, -r2 + t);
      c.lineTo(s3 + 0.03, -head + t);
      c.lineTo(0.85, -head + t);
      c.bezierCurveTo(0.93, -head * 0.92 + t, 0.98, -0.03, 1 - t, 0);
      c.bezierCurveTo(0.98, 0.03, 0.93, head * 0.92 - t, 0.85, head - t);
      c.lineTo(s3 + 0.03, head - t);
      c.lineTo(s3, r2 - t);
      c.lineTo(s2, r2 - t);
      c.lineTo(s1, R - t);
      c.lineTo(0, R - t);
      c.closePath();
    };
    for (const s of [-1, 1]) part(d, polygon([0.12, s * R], [0.02, s * R], [-0.055, s * (R + 0.075)], [0, s * (R + 0.078)]), d.c);
    for (const y of [-0.058, 0.058, 0]) bell(d, 0, y, 0.052, y > 0);
    halfSection(d, hullOf(0), hullOf(0.012), [-0.01, 1.01, 0.12], {
      skin: () => {
        part(d, box(0.05, -0.2, 0.05, 0.4), d.c, 'thin');
        part(d, box(s1 - 0.09, -0.2, 0.09, 0.4), d.a, 'thin');
        part(d, box(s2, -0.2, 0.03, 0.4), d.b, 'thin');
        part(d, box(s3 - 0.05, -0.2, 0.05, 0.4), d.c, 'thin');
        part(d, box(0.93, -0.2, 0.1, 0.4), d.a, 'thin');
        const seams = d.detail > 0.4 ? [0.16, 0.24, 0.32, 0.56, 0.62, 0.8, 0.86] : [0.24, 0.6, 0.82];
        pen(d, all(...seams.map((x) => strokeOf([x, -0.2], [x, 0]))));
        for (const x of [0.81, 0.86]) part(d, circle(x, -0.05, 0.014), d.glass, 'thin');
        if (d.detail > 0.6) for (const x of [0.14, 0.22, 0.3]) part(d, box(x, -0.055, 0.035, 0.02, 0.004), d.paper, 'thin');
      },
      inside: () => {
        part(d, box(0.02, 0, 0.93, 0.012), d.c, 'thin');
        tank(d, 0.045, s1 * 0.5, R - 0.024, d.a);
        tank(d, s1 * 0.53, s1 - 0.02, R - 0.024, d.b);
        bell(d, s1 + 0.055, 0.026, 0.034, true);
        tank(d, s2 + 0.02, mix(s2, s3, 0.5), r2 - 0.02, d.a);
        tank(d, mix(s2, s3, 0.53), s3 - 0.015, r2 - 0.02, d.b);
        // The satellite that rides under the nose cone.
        part(d, box(0.79, -0.04, 0.065, 0.08), d.glass);
        part(d, box(0.795, 0.045, 0.055, 0.028), d.c, 'thin');
        part(d, polygon([0.77, -0.05], [0.79, -0.035], [0.79, 0.035], [0.77, 0.05]), d.a, 'thin');
        part(d, circle(0.885, 0, 0.026), d.b, 'thin');
      },
    });
    if (boosters) {
      for (const s of [-1, 1]) {
        const y = s * (R + 0.043);
        const hull: Trace = (c) => {
          c.moveTo(0.02, y - 0.034);
          c.lineTo(0.33, y - 0.034);
          c.quadraticCurveTo(0.4, y - 0.03, 0.42, y + s * -0.026);
          c.quadraticCurveTo(0.4, y + 0.034, 0.33, y + 0.034);
          c.lineTo(0.02, y + 0.034);
          c.closePath();
        };
        bell(d, 0.02, y, 0.034, s > 0);
        part(d, hull, s > 0 ? d.hollow : d.b);
        if (s > 0) {
          cut(d, all(hull, box(0.035, y - 0.02, 0.285, 0.04, 0.012)), [0, y - 0.05, 0.43, y + 0.05], 'evenodd');
          part(d, box(0.05, y - 0.011, 0.255, 0.022, 0.011), d.a);
        } else {
          within(d, hull, () => part(d, box(0.07, y - 0.05, 0.035, 0.1), d.c, 'thin'));
          pen(d, all(...[0.17, 0.25, 0.33].map((x) => strokeOf([x, y - 0.034], [x, y + 0.034]))));
        }
        for (const x of [0.08, 0.3]) part(d, box(x, s * (R + 0.004) - 0.005, 0.014, 0.01), d.line, 'none');
      }
    }
    const low = R + (boosters ? 0.088 : 0.02);
    measure(d, [0, -low], [1, -low], -0.052);
    if (d.detail > 0.35) {
      measure(d, [0, low], [s1, low], 0.04);
      measure(d, [s1, low], [s3, low], 0.04);
      measure(d, [s3, low], [1, low], 0.04);
    }
    measure(d, [1.0, -head], [1.0, head], -0.05, 0.02);
    // Cuts across the axis, below the place each one is taken from.
    const deep = 0.335;
    [0.1, s1 * 0.75, 0.83].forEach((x, i) => {
      if (d.detail > 0.3) {
        ctx.setLineDash([0.012, 0.008]);
        pen(d, strokeOf([x, low + 0.055], [x, deep - 0.1]), 'thin', d.soft);
        ctx.setLineDash([]);
      }
      crossCut(d, x + (i - 1) * 0.03, deep, 0.082, i);
    });
    if (d.detail > 0.5) {
      pointer(d, [0.86, -0.07], [0.79, -0.155], d.a);
      pointer(d, [s1 * 0.55, -0.05], [s1 * 0.55 + 0.07, -0.155], d.b);
    }
    ctx.restore();
  },
};

const cabinRocket: Craft = {
  size: [1.2, 0.74],
  draw(d, roll) {
    const { ctx } = d;
    const R = 0.15;
    ctx.save();
    ctx.translate(-0.46, -0.1);
    axis(d, [-0.1, 0], [1.05, 0]);
    const hullOf = (t: number): Trace => (c) => {
      c.moveTo(0.02 + t, -0.07 + t * 0.6);
      c.bezierCurveTo(0.2, -R * 1.18 + t, 0.62, -R * 1.18 + t, 0.98 - t * 1.6, 0);
      c.bezierCurveTo(0.62, R * 1.18 - t, 0.2, R * 1.18 - t, 0.02 + t, 0.07 - t * 0.6);
      c.closePath();
    };
    for (const s of [-1, 1]) {
      part(d, (c) => {
        c.moveTo(0.3, s * 0.115);
        c.bezierCurveTo(0.2, s * 0.24, 0.1, s * 0.25, -0.06, s * 0.25);
        c.bezierCurveTo(0.02, s * 0.2, 0.03, s * 0.12, 0.07, s * 0.08);
        c.closePath();
      }, s < 0 ? d.a : d.b);
    }
    bell(d, 0.03, 0, 0.09, false);
    halfSection(d, hullOf(0), hullOf(0.016), [0, 1, 0.16], {
      skin: () => {
        part(d, box(0.8, -0.2, 0.25, 0.4), d.a, 'thin');
        part(d, box(0.12, -0.2, 0.045, 0.4), d.c, 'thin');
        part(d, box(0.69, -0.2, 0.03, 0.4), d.c, 'thin');
        pen(d, all(...(d.detail > 0.4 ? [0.24, 0.34, 0.46, 0.58] : [0.36, 0.58]).map((x) => strokeOf([x, -0.2], [x, 0]))));
        for (const x of [0.3, 0.42, 0.54]) {
          part(d, circle(x, -0.06, 0.032), d.c);
          part(d, circle(x, -0.06, 0.022), d.glass, 'thin');
        }
      },
      inside: () => {
        tank(d, 0.08, 0.3, 0.1, d.a);
        // Decks with a ladder, seats and a table.
        for (const x of [0.32, 0.46, 0.6, 0.74]) part(d, box(x, 0, 0.011, 0.2), d.line, 'none');
        pen(d, all(strokeOf([0.33, 0.018], [0.74, 0.018]), strokeOf([0.33, 0.034], [0.74, 0.034]), ...Array.from({ length: d.detail > 0.5 ? 24 : 12 }, (_, i) => 0.34 + (i / (d.detail > 0.5 ? 24 : 12)) * 0.4).map((x) => strokeOf([x, 0.018], [x, 0.034]))));
        part(d, box(0.35, 0.06, 0.07, 0.07, 0.008), d.b);
        part(d, circle(0.385, 0.095, 0.02), d.c, 'thin');
        part(d, box(0.49, 0.055, 0.026, 0.06, 0.006), d.a);
        part(d, box(0.49, 0.055, 0.08, 0.022, 0.006), d.a);
        part(d, box(0.635, 0.05, 0.022, 0.05, 0.006), d.c);
        part(d, box(0.635, 0.05, 0.07, 0.02, 0.006), d.c);
        part(d, polygon([0.76, 0.02], [0.85, 0.02], [0.76, 0.075]), d.glass);
      },
    });
    measure(d, [-0.06, 0.16], [0.98, 0.16], 0.06, 0.1);
    if (d.detail > 0.35) measure(d, [-0.06, -0.25], [-0.06, 0.25], 0.05);
    const deep = 0.36;
    [0.2, 0.46, 0.74].forEach((x, i) => {
      const r = [0.085, 0.092, 0.07][i];
      if (d.detail > 0.3) {
        ctx.setLineDash([0.012, 0.008]);
        pen(d, strokeOf([x, 0.24], [x, deep - r * 1.3]), 'thin', d.soft);
        ctx.setLineDash([]);
      }
      crossCut(d, x + (i - 1) * 0.02, deep, r, (i + Math.floor(roll[0] * 2)) % 3);
    });
    if (d.detail > 0.5) {
      pointer(d, [0.88, -0.03], [0.95, -0.14], d.a);
      pointer(d, [0.42, -0.06], [0.52, -0.205], d.c);
    }
    ctx.restore();
  },
};

const spaceplane: Craft = {
  size: [1.2, 0.72],
  draw(d) {
    const { ctx } = d;
    // Side view
    ctx.save();
    ctx.translate(-0.46, -0.17);
    axis(d, [-0.1, 0.0], [1.04, 0.0]);
    const side: Trace = (c) => {
      c.moveTo(0.06, -0.075);
      c.lineTo(0.7, -0.075);
      c.bezierCurveTo(0.78, -0.105, 0.82, -0.1, 0.87, -0.05);
      c.bezierCurveTo(0.95, -0.03, 0.98, 0, 0.975, 0.02);
      c.bezierCurveTo(0.96, 0.05, 0.9, 0.062, 0.82, 0.066);
      c.lineTo(0.05, 0.066);
      c.closePath();
    };
    bell(d, 0.06, -0.04, 0.042, false);
    bell(d, 0.06, 0.03, 0.042, false);
    part(d, polygon([0.04, -0.07], [0.02, -0.225], [0.1, -0.225], [0.24, -0.072]), d.a);
    pen(d, strokeOf([0.075, -0.075], [0.058, -0.225]));
    part(d, side, d.skin);
    within(d, side, () => part(d, box(0, 0.036, 1, 0.05), d.b, 'thin'));
    // The open bay with a telescope inside.
    const bay = box(0.27, -0.062, 0.38, 0.09);
    cut(d, all(bay, box(0.283, -0.05, 0.354, 0.066)), [0.25, -0.08, 0.67, 0.04], 'evenodd');
    part(d, box(0.283, -0.05, 0.354, 0.066), d.hollow);
    part(d, box(0.32, -0.04, 0.2, 0.046, 0.006), d.a);
    part(d, box(0.52, -0.034, 0.05, 0.034), d.c);
    part(d, circle(0.59, -0.017, 0.016), d.glass, 'thin');
    pen(d, all(...[0.36, 0.4, 0.44, 0.48].map((x) => strokeOf([x, -0.04], [x, 0.006]))));
    part(d, polygon([0.78, -0.082], [0.82, -0.082], [0.855, -0.05], [0.79, -0.05]), d.glass);
    part(d, polygon([0.08, 0.058], [0.52, 0.058], [0.56, 0.07], [0.06, 0.078]), d.c);
    pen(d, side, 'heavy');
    measure(d, [0.02, 0.07], [0.975, 0.07], 0.05);
    measure(d, [0.975, -0.225], [0.975, 0.066], -0.055);
    ctx.restore();
    // View from above
    ctx.save();
    ctx.translate(-0.46, 0.17);
    const half = (s: number): Trace => (c) => {
      c.moveTo(0.05, 0);
      c.lineTo(0.05, s * 0.075);
      c.lineTo(0.03, s * 0.17);
      c.lineTo(0.13, s * 0.175);
      c.lineTo(0.36, s * 0.085);
      c.bezierCurveTo(0.5, s * 0.06, 0.62, s * 0.06, 0.72, s * 0.058);
      c.bezierCurveTo(0.86, s * 0.055, 0.96, s * 0.03, 0.975, 0);
      c.closePath();
    };
    for (const s of [-1, 1]) bell(d, 0.05, s * 0.034, 0.04, false);
    for (const s of [-1, 1]) {
      part(d, half(s), s < 0 ? d.skin : d.b, 'none');
      part(d, polygon([0.03, s * 0.17], [0.13, s * 0.175], [0.2, s * 0.148], [0.06, s * 0.13]), d.a, 'thin');
      pen(d, all(strokeOf([0.05, s * 0.056], [0.7, s * 0.056]), strokeOf([0.1, s * 0.06], [0.1, s * 0.13])));
    }
    cut(d, all(box(0.27, -0.05, 0.38, 0.1), box(0.284, -0.037, 0.352, 0.074)), [0.27, -0.05, 0.65, 0.05], 'evenodd');
    part(d, box(0.284, -0.037, 0.352, 0.074), d.hollow);
    part(d, box(0.32, -0.024, 0.2, 0.048, 0.006), d.a);
    part(d, circle(0.58, 0, 0.02), d.glass);
    part(d, polygon([0.79, -0.028], [0.85, -0.02], [0.85, 0.02], [0.79, 0.028]), d.glass);
    part(d, box(0.02, -0.007, 0.21, 0.014), d.c);
    for (const s of [-1, 1]) pen(d, half(s), 'heavy');
    axis(d, [-0.06, 0], [1.04, 0]);
    measure(d, [0.03, -0.17], [0.03, 0.17], 0.07);
    if (d.detail > 0.35) measure(d, [0.36, 0.09], [0.975, 0.09], 0.05);
    ctx.restore();
    if (d.detail > 0.5) {
      pointer(d, [-0.05, -0.19], [0.02, -0.31], d.a);
      pointer(d, [0.35, -0.24], [0.43, -0.32], d.glass);
    }
  },
};

const station: Craft = {
  size: [1.2, 0.72],
  draw(d, roll) {
    const { ctx } = d;
    axis(d, [-0.58, 0], [0.58, 0]);
    axis(d, [0, -0.33], [0, 0.33]);
    part(d, box(-0.5, -0.012, 1, 0.024), d.skin);
    pen(d, (c) => {
      for (let i = 0; i < 26; i++) {
        c.moveTo(-0.5 + (i / 26) * 1, i % 2 ? -0.012 : 0.012);
        c.lineTo(-0.5 + ((i + 1) / 26) * 1, i % 2 ? 0.012 : -0.012);
      }
    });
    const columns = d.detail > 0.4 ? 6 : 4;
    for (const x of [-0.5, -0.36, 0.36, 0.5]) {
      for (const s of [-1, 1]) {
        const [w, h] = [0.1, 0.23];
        const y = s > 0 ? 0.045 : -0.045 - h;
        part(d, box(x - 0.006, s > 0 ? 0 : -0.05, 0.012, 0.05), d.line, 'none');
        part(d, box(x - w / 2, y, w, h), Math.abs(x) > 0.4 ? d.a : d.b);
        pen(d, all(strokeOf([x, y], [x, y + h]), ...Array.from({ length: columns - 1 }, (_, i) => y + ((i + 1) / columns) * h).map((v) => strokeOf([x - w / 2, v], [x + w / 2, v]))));
      }
    }
    // Modules: one is cut open.
    const module = (x: number, y: number, w: number, h: number, color: string) => {
      const r = Math.min(w, h) * 0.26;
      part(d, box(x - w / 2, y - h / 2, w, h, r), color);
      const along = w > h;
      pen(d, all(...[0.24, 0.76].map((t) => (along ? strokeOf([x - w / 2 + t * w, y - h / 2], [x - w / 2 + t * w, y + h / 2]) : strokeOf([x - w / 2, y - h / 2 + t * h], [x + w / 2, y - h / 2 + t * h])))));
    };
    module(0, -0.24, 0.095, 0.16, d.skin);
    module(0, 0.255, 0.095, 0.15, d.b);
    module(-0.19, 0, 0.17, 0.1, d.skin);
    module(0.19, 0, 0.17, 0.1, d.skin);
    part(d, box(-0.105, -0.022, 0.025, 0.044), d.c);
    part(d, box(0.08, -0.022, 0.025, 0.044), d.c);
    const hull = box(-0.085, -0.16, 0.17, 0.335, 0.05);
    cut(d, all(hull, box(-0.07, -0.145, 0.14, 0.305, 0.04)), [-0.09, -0.17, 0.09, 0.19], 'evenodd');
    part(d, box(-0.07, -0.145, 0.14, 0.305, 0.04), d.hollow);
    within(d, box(-0.07, -0.145, 0.14, 0.305, 0.04), () => {
      for (const y of [-0.05, 0.055]) part(d, box(-0.08, y, 0.16, 0.01), d.line, 'none');
      part(d, box(-0.06, -0.115, 0.03, 0.06, 0.005), d.a);
      part(d, box(0.03, -0.115, 0.03, 0.06, 0.005), d.b);
      part(d, circle(0, 0.005, 0.03), d.c);
      part(d, circle(0, 0.005, 0.014), d.paper, 'thin');
      part(d, box(-0.055, 0.085, 0.11, 0.02, 0.005), d.a);
      part(d, box(-0.055, 0.115, 0.11, 0.02, 0.005), d.glass);
    });
    // A capsule at the dock and a dish.
    part(d, polygon([-0.03, -0.32], [0.03, -0.32], [0.045, -0.352], [-0.045, -0.352]), d.c);
    pen(d, strokeOf([0.19, -0.05], [0.24, -0.12]), 'heavy');
    part(d, (c) => {
      c.ellipse(0.25, -0.13, 0.05, 0.024, -0.8, 0, TAU);
    }, d.a);
    for (const s of [-1, 1]) for (const y of [-0.24, 0.255]) part(d, circle(s * 0.016, y, 0.012), d.glass, 'thin');
    measure(d, [-0.55, 0.275], [0.55, 0.275], 0.055);
    if (d.detail > 0.35) measure(d, [0.55, -0.275], [0.55, -0.045], -0.035);
    if (d.detail > 0.5) {
      pointer(d, [0.045, -0.1], [0.16, -0.2], roll[0] < 0.5 ? d.a : d.b);
      pointer(d, [-0.19, 0.02], [-0.21, 0.15], d.c);
    }
  },
};

const HEROES = [stagedRocket, cabinRocket, spaceplane, station];

// ── Small craft ─────────────────────────────────────────────────────────────

const capsule: Craft = {
  size: [0.96, 0.8],
  draw(d) {
    const { ctx } = d;
    ctx.save();
    ctx.translate(-0.12, 0.03);
    axis(d, [0, -0.42], [0, 0.36]);
    const shell = (t: number): Trace => (c) => {
      c.moveTo(-0.075 + t * 0.4, -0.27 + t);
      c.lineTo(0.075 - t * 0.4, -0.27 + t);
      c.lineTo(0.27 - t * 1.2, 0.17 - t);
      c.quadraticCurveTo(0, 0.2 - t, -0.27 + t * 1.2, 0.17 - t);
      c.closePath();
    };
    part(d, polygon([-0.06, -0.27], [-0.04, -0.33], [0.04, -0.33], [0.06, -0.27]), d.c);
    within(d, shell(0), () => {
      part(d, box(-0.3, -0.3, 0.3, 0.55), d.skin, 'none');
      part(d, box(0, -0.3, 0.3, 0.55), d.hollow, 'none');
      part(d, box(-0.3, 0.02, 0.3, 0.05), d.b, 'thin');
      part(d, box(0, 0.1, 0.3, 0.02), d.line, 'none');
      part(d, polygon([0.03, 0.085], [0.05, -0.02], [0.09, -0.02], [0.08, 0.06], [0.17, 0.06], [0.17, 0.085]), d.a);
      part(d, circle(0.075, -0.05, 0.03), d.glass);
      part(d, box(0.02, -0.2, 0.05, 0.08), d.b, 'thin');
    });
    within(d, box(0, -0.4, 0.4, 0.8), () => cut(d, all(shell(0), shell(0.022)), [0, -0.3, 0.3, 0.2], 'evenodd'));
    part(d, polygon([-0.14, -0.06], [-0.055, -0.06], [-0.055, -0.14], [-0.105, -0.14]), d.glass);
    part(d, (c) => {
      c.moveTo(-0.29, 0.17);
      c.quadraticCurveTo(0, 0.2, 0.29, 0.17);
      c.quadraticCurveTo(0.22, 0.28, 0, 0.285);
      c.quadraticCurveTo(-0.22, 0.28, -0.29, 0.17);
      c.closePath();
    }, d.a);
    pen(d, shell(0), 'heavy');
    pen(d, strokeOf([0, -0.27], [0, 0.185]), 'heavy');
    measure(d, [-0.29, 0.29], [0.29, 0.29], 0.06);
    measure(d, [-0.3, -0.33], [-0.3, 0.285], 0.05);
    ctx.restore();
    crossCut(d, 0.35, -0.2, 0.12, 0);
    if (d.detail > 0.4) crossCut(d, 0.35, 0.16, 0.11, 2);
  },
};

const rover: Craft = {
  size: [1, 0.8],
  draw(d) {
    const wheel = (x: number) => {
      part(d, circle(x, 0.2, 0.085), d.b);
      part(d, circle(x, 0.2, 0.05), d.paper);
      pen(d, all(...Array.from({ length: 6 }, (_, i) => (i / 6) * TAU).map((t) => strokeOf([x, 0.2], [x + Math.cos(t) * 0.05, 0.2 + Math.sin(t) * 0.05]))));
      if (d.detail > 0.5) pen(d, all(...Array.from({ length: 14 }, (_, i) => (i / 14) * TAU).map((t) => strokeOf([x + Math.cos(t) * 0.07, 0.2 + Math.sin(t) * 0.07], [x + Math.cos(t) * 0.085, 0.2 + Math.sin(t) * 0.085]))));
    };
    pen(d, all(strokeOf([-0.26, 0.2], [-0.16, 0.08], [0.06, 0.12]), strokeOf([0, 0.2], [0.06, 0.12], [0.26, 0.2])), 'heavy');
    [-0.26, 0, 0.26].forEach(wheel);
    part(d, polygon([-0.28, -0.04], [0.24, -0.04], [0.28, 0.02], [0.22, 0.08], [-0.24, 0.08], [-0.3, 0.02]), d.a);
    part(d, box(-0.2, -0.005, 0.12, 0.05, 0.008), d.paper, 'thin');
    part(d, box(0, -0.005, 0.14, 0.05, 0.008), d.b, 'thin');
    part(d, polygon([-0.38, -0.12], [-0.05, -0.075], [-0.05, -0.05], [-0.38, -0.095]), d.glass);
    pen(d, all(...[-0.3, -0.22, -0.13].map((x) => strokeOf([x, -0.095], [x, -0.07]))));
    pen(d, strokeOf([0.14, -0.04], [0.14, -0.25]), 'heavy');
    part(d, box(0.08, -0.32, 0.15, 0.075, 0.012), d.skin);
    for (const x of [0.12, 0.185]) part(d, circle(x, -0.283, 0.022), d.glass, 'thin');
    pen(d, strokeOf([0.25, 0], [0.36, -0.09], [0.42, 0.04]), 'heavy');
    part(d, polygon([0.39, 0.03], [0.45, 0.03], [0.44, 0.08], [0.4, 0.08]), d.c);
    pen(d, strokeOf([-0.1, -0.06], [-0.05, -0.2]), 'heavy');
    part(d, (c) => {
      c.moveTo(-0.15, -0.24);
      c.quadraticCurveTo(-0.07, -0.15, 0.03, -0.2);
      c.closePath();
    }, d.c);
    pen(d, strokeOf([-0.45, 0.287], [0.45, 0.287]), 'heavy');
    measure(d, [-0.345, 0.29], [0.345, 0.29], 0.05);
    measure(d, [-0.42, -0.12], [-0.42, 0.285], 0.03, 0.02);
    if (d.detail > 0.4) pointer(d, [0.155, -0.3], [0.33, -0.32], d.a);
    if (d.detail > 0.6) pointer(d, [-0.3, -0.1], [-0.36, -0.24], d.b);
  },
};

const probe: Craft = {
  size: [1, 0.8],
  draw(d) {
    axis(d, [-0.48, 0.03], [0.48, 0.03]);
    // A long boom, a drum, and a dish that is cut open.
    pen(d, all(strokeOf([-0.46, 0.03], [-0.1, 0.03]), strokeOf([-0.46, 0.06], [-0.1, 0.06]), ...Array.from({ length: 9 }, (_, i) => -0.46 + i * 0.04).map((x) => strokeOf([x, 0.03], [x + 0.04, 0.06]))), 'thin');
    part(d, box(-0.49, 0.015, 0.05, 0.06, 0.01), d.c);
    pen(d, strokeOf([-0.02, 0.1], [-0.12, 0.3]), 'heavy');
    for (const [i, t] of [0.35, 0.62, 0.9].entries()) {
      const [x, y] = [mix(-0.02, -0.12, t), mix(0.1, 0.3, t)];
      part(d, polygon([x - 0.045, y - 0.03], [x + 0.045, y + 0.01], [x + 0.03, y + 0.05], [x - 0.06, y + 0.01]), i % 2 ? d.a : d.b);
    }
    part(d, box(-0.1, -0.05, 0.19, 0.16, 0.012), d.b);
    part(d, box(-0.075, -0.02, 0.06, 0.1), d.paper, 'thin');
    part(d, box(0.005, -0.02, 0.06, 0.1), d.a, 'thin');
    const dish: Trace = (c) => {
      c.moveTo(0.3, -0.3);
      c.quadraticCurveTo(-0.02, 0.03, 0.3, 0.36);
      c.lineTo(0.285, 0.375);
      c.quadraticCurveTo(-0.09, 0.03, 0.285, -0.315);
      c.closePath();
    };
    part(d, polygon([0.09, -0.02], [0.13, -0.04], [0.13, 0.1], [0.09, 0.08]), d.c);
    part(d, (c) => {
      c.moveTo(0.3, -0.3);
      c.quadraticCurveTo(-0.02, 0.03, 0.3, 0.36);
      c.closePath();
    }, d.skin, 'none');
    cut(d, dish, [0.02, -0.32, 0.32, 0.38]);
    pen(d, all(strokeOf([0.3, -0.3], [0.41, 0.03], [0.3, 0.36]), strokeOf([0.145, 0.03], [0.4, 0.03])), 'thin');
    part(d, polygon([0.38, 0], [0.42, 0.015], [0.42, 0.045], [0.38, 0.06]), d.a);
    pen(d, strokeOf([-0.05, -0.05], [-0.16, -0.27]), 'heavy');
    part(d, box(-0.21, -0.33, 0.09, 0.07, 0.01), d.a);
    part(d, circle(-0.165, -0.295, 0.02), d.glass, 'thin');
    measure(d, [0.3, -0.3], [0.3, 0.36], -0.15, 0.03);
    measure(d, [-0.46, -0.1], [-0.1, -0.1], -0.035);
    if (d.detail > 0.4) crossCut(d, -0.36, -0.27, 0.075, 1);
    if (d.detail > 0.6) pointer(d, [0.17, 0.12], [0.1, 0.32], d.c);
  },
};

const lander: Craft = {
  size: [0.96, 0.82],
  draw(d) {
    axis(d, [0, -0.38], [0, 0.34]);
    for (const s of [-1, 1]) {
      pen(d, all(strokeOf([s * 0.15, 0.05], [s * 0.33, 0.26]), strokeOf([s * 0.14, 0.14], [s * 0.3, 0.225]), strokeOf([s * 0.33, 0.26], [s * 0.33, 0.29])), 'heavy');
      part(d, (c) => {
        c.moveTo(s * 0.33 - 0.055, 0.285);
        c.quadraticCurveTo(s * 0.33, 0.33, s * 0.33 + 0.055, 0.285);
        c.closePath();
      }, d.c);
    }
    part(d, polygon([-0.05, 0.14], [0.05, 0.14], [0.085, 0.25], [-0.085, 0.25]), d.c);
    part(d, polygon([-0.18, 0], [0.18, 0], [0.2, 0.05], [0.18, 0.15], [-0.18, 0.15], [-0.2, 0.05]), d.a);
    pen(d, all(...[-0.09, 0.09].map((x) => strokeOf([x, 0], [x, 0.15]))));
    const cabin = polygon([-0.13, 0], [-0.17, -0.08], [-0.12, -0.21], [0.12, -0.21], [0.17, -0.08], [0.13, 0]);
    part(d, cabin, d.skin);
    within(d, box(0, -0.25, 0.3, 0.25), () => {
      cut(d, all(cabin, polygon([-0.1, -0.012], [-0.145, -0.08], [-0.105, -0.192], [0.105, -0.192], [0.145, -0.08], [0.1, -0.012])), [0, -0.22, 0.2, 0.01], 'evenodd');
      part(d, box(0.02, -0.09, 0.07, 0.075, 0.008), d.b);
      part(d, circle(0.055, -0.14, 0.024), d.a, 'thin');
    });
    pen(d, all(cabin, strokeOf([0, -0.21], [0, 0])), 'heavy');
    part(d, polygon([-0.125, -0.13], [-0.03, -0.13], [-0.055, -0.06], [-0.1, -0.075]), d.glass);
    part(d, box(-0.045, -0.25, 0.09, 0.04, 0.006), d.b);
    pen(d, strokeOf([0.08, -0.21], [0.11, -0.29]), 'heavy');
    part(d, (c) => {
      c.moveTo(0.05, -0.32);
      c.quadraticCurveTo(0.11, -0.25, 0.18, -0.29);
      c.closePath();
    }, d.c);
    pen(d, all(strokeOf([-0.2, 0.06], [-0.27, 0.29]), strokeOf([-0.17, 0.06], [-0.24, 0.29]), ...[0.2, 0.4, 0.6, 0.8].map((t) => strokeOf([mix(-0.2, -0.27, t), mix(0.06, 0.29, t)], [mix(-0.17, -0.24, t), mix(0.06, 0.29, t)]))));
    pen(d, strokeOf([-0.45, 0.315], [0.45, 0.315]), 'heavy');
    measure(d, [-0.385, 0.32], [0.385, 0.32], 0.05);
    measure(d, [0.4, -0.25], [0.4, 0.31], -0.04, 0.02);
    if (d.detail > 0.4) pointer(d, [-0.08, -0.1], [-0.28, -0.22], d.a);
  },
};

const engine: Craft = {
  size: [0.9, 0.86],
  draw(d) {
    axis(d, [0, -0.4], [0, 0.38]);
    const side = (s: number, t: number): Dot[] => Array.from({ length: 15 }, (_, i) => {
      const v = i / 14;
      const r = v < 0.3 ? 0.13 - 0.075 * Math.sin((Math.max(0, v - 0.08) / 0.22) * (Math.PI / 2)) : 0.055 + 0.21 * Math.sin(((v - 0.3) / 0.7) * (Math.PI / 2)) ** 1.1;
      return [s * (r + t), -0.18 + v * 0.48];
    });
    part(d, polygon(...side(-1, 0), ...side(1, 0).reverse()), d.hollow, 'none');
    part(d, (c) => {
      c.moveTo(-0.045, -0.04);
      c.quadraticCurveTo(-0.17, 0.12, -0.2, 0.3);
      c.lineTo(0.2, 0.3);
      c.quadraticCurveTo(0.17, 0.12, 0.045, -0.04);
      c.closePath();
    }, d.a, 'none');
    part(d, (c) => {
      c.moveTo(-0.03, -0.04);
      c.quadraticCurveTo(-0.07, 0.15, 0, 0.27);
      c.quadraticCurveTo(0.07, 0.15, 0.03, -0.04);
      c.closePath();
    }, d.b, 'none');
    for (const s of [-1, 1]) cut(d, polygon(...side(s, 0), ...side(s, 0.024).reverse()), [-0.32, -0.2, 0.32, 0.32], 'nonzero', s);
    part(d, box(-0.16, -0.24, 0.32, 0.06, 0.008), d.b);
    pen(d, all(...Array.from({ length: 7 }, (_, i) => -0.12 + i * 0.04).map((x) => strokeOf([x, -0.18], [x, -0.155]))), 'heavy');
    part(d, box(-0.045, -0.33, 0.09, 0.09, 0.01), d.c);
    pen(d, all((c) => {
      c.moveTo(0.16, -0.21);
      c.bezierCurveTo(0.34, -0.2, 0.34, 0.1, 0.25, 0.12);
    }, (c) => {
      c.moveTo(-0.16, -0.21);
      c.bezierCurveTo(-0.34, -0.2, -0.34, 0.1, -0.25, 0.12);
    }), 'heavy');
    part(d, circle(0.3, -0.1, 0.055), d.a);
    part(d, circle(0.3, -0.1, 0.02), d.paper, 'thin');
    part(d, circle(-0.3, -0.1, 0.045), d.c);
    measure(d, [-0.29, 0.3], [0.29, 0.3], 0.06);
    measure(d, [-0.38, -0.24], [-0.38, 0.3], 0.03, 0.02);
    if (d.detail > 0.4) pointer(d, [0.09, 0.02], [0.37, 0.1], d.c);
  },
};

const suit: Craft = {
  size: [0.84, 1.16],
  draw(d) {
    axis(d, [0, -0.56], [0, 0.5]);
    for (const s of [-1, 1]) {
      part(d, (c) => {
        c.moveTo(s * 0.13, -0.22);
        c.quadraticCurveTo(s * 0.25, -0.22, s * 0.27, -0.08);
        c.lineTo(s * 0.29, 0.06);
        c.lineTo(s * 0.2, 0.08);
        c.lineTo(s * 0.17, -0.06);
        c.closePath();
      }, d.skin);
      part(d, box(s * 0.245 - 0.05, 0.065, 0.1, 0.025), d.a);
      part(d, circle(s * 0.25, 0.13, 0.05), d.b);
      part(d, polygon([s * 0.01, 0.12], [s * 0.16, 0.12], [s * 0.155, 0.38], [s * 0.035, 0.38]), d.skin);
      part(d, box(s > 0 ? 0.035 : -0.16, 0.24, 0.125, 0.035), d.a);
      part(d, box(s > 0 ? 0.025 : -0.185, 0.38, 0.16, 0.08, 0.02), d.b);
    }
    part(d, box(-0.19, -0.27, 0.38, 0.3, 0.04), d.c);
    part(d, box(-0.155, -0.24, 0.31, 0.38, 0.05), d.skin);
    part(d, box(-0.085, -0.13, 0.17, 0.11, 0.012), d.b);
    for (const x of [-0.05, 0, 0.05]) part(d, circle(x, -0.1, 0.014), d.a, 'thin');
    pen(d, strokeOf([-0.06, -0.055], [0.06, -0.055]), 'heavy');
    part(d, box(-0.155, 0.07, 0.31, 0.04), d.a);
    part(d, box(-0.12, -0.265, 0.24, 0.035, 0.01), d.a);
    part(d, circle(0, -0.4, 0.145), d.skin);
    part(d, box(-0.11, -0.47, 0.22, 0.15, 0.07), d.glass);
    pen(d, strokeOf([-0.07, -0.42], [-0.035, -0.45]), 'heavy');
    measure(d, [0.31, -0.545], [0.31, 0.46], -0.05, 0.02);
    measure(d, [-0.185, 0.465], [0.185, 0.465], 0.05);
    if (d.detail > 0.4) pointer(d, [-0.06, -0.37], [-0.27, -0.48], d.c);
    if (d.detail > 0.6) pointer(d, [-0.12, 0.31], [-0.32, 0.3], d.a);
  },
};

const launchPad: Craft = {
  size: [0.86, 1.2],
  draw(d, roll) {
    const { ctx } = d;
    // Lattice tower with arms
    const [x0, x1] = [0.18, 0.3];
    const floors = d.detail > 0.4 ? 9 : 6;
    pen(d, all(strokeOf([x0, 0.44], [x0, -0.42]), strokeOf([x1, 0.44], [x1, -0.42]), strokeOf([x0, -0.42], [x1, -0.42])), 'heavy');
    pen(d, (c) => {
      for (let i = 0; i < floors; i++) {
        const [y0, y1] = [0.44 - (i / floors) * 0.86, 0.44 - ((i + 1) / floors) * 0.86];
        c.moveTo(x0, y1);
        c.lineTo(x1, y1);
        c.moveTo(i % 2 ? x0 : x1, y0);
        c.lineTo(i % 2 ? x1 : x0, y1);
      }
    });
    part(d, polygon([x0 - 0.02, -0.42], [x1 + 0.02, -0.42], [x1 + 0.02, -0.45], [x0 - 0.02, -0.45]), d.a);
    pen(d, strokeOf([0.24, -0.45], [0.24, -0.55]), 'heavy');
    for (const y of [-0.26, -0.02, 0.2]) part(d, box(0.02, y, 0.17, 0.026), d.c);
    ctx.save();
    ctx.translate(-0.08, 0.36);
    axis(d, [0, 0.1], [0, -0.93]);
    ctx.rotate(-Math.PI / 2);
    const hull: Trace = (c) => {
      c.moveTo(0, -0.085);
      c.lineTo(0.38, -0.085);
      c.lineTo(0.42, -0.062);
      c.lineTo(0.62, -0.062);
      c.lineTo(0.65, -0.075);
      c.lineTo(0.7, -0.075);
      c.quadraticCurveTo(0.82, -0.06, 0.88, 0);
      c.quadraticCurveTo(0.82, 0.06, 0.7, 0.075);
      c.lineTo(0.65, 0.075);
      c.lineTo(0.62, 0.062);
      c.lineTo(0.42, 0.062);
      c.lineTo(0.38, 0.085);
      c.lineTo(0, 0.085);
      c.closePath();
    };
    for (const y of [-0.045, 0.045]) bell(d, 0, y, 0.05, false);
    for (const s of [-1, 1]) part(d, polygon([0.14, s * 0.085], [0, s * 0.085], [-0.05, s * 0.165], [0.03, s * 0.165]), d.a);
    part(d, hull, d.skin);
    within(d, hull, () => {
      part(d, box(0.26, -0.1, 0.12, 0.2), d.b, 'thin');
      part(d, box(0.04, -0.1, 0.04, 0.2), d.c, 'thin');
      part(d, box(0.42, -0.1, 0.05, 0.2), d.a, 'thin');
      part(d, box(0.74, -0.1, 0.2, 0.2), d.b, 'thin');
      if (roll[0] < 0.6) {
        part(d, box(0.09, 0, 0.16, 0.1), d.hollow, 'thin');
        tank(d, 0.1, 0.245, 0.068, d.a);
        part(d, box(0.09, -0.1, 0.17, 0.1), d.skin, 'none');
        pen(d, strokeOf([0.09, 0], [0.26, 0]), 'heavy');
      }
    });
    for (const x of [0.52, 0.57]) part(d, circle(x, 0, 0.016), d.glass, 'thin');
    pen(d, hull, 'heavy');
    ctx.restore();
    part(d, polygon([-0.36, 0.44], [0.36, 0.44], [0.4, 0.52], [-0.4, 0.52]), d.b);
    cut(d, polygon([-0.4, 0.52], [0.4, 0.52], [0.4, 0.56], [-0.4, 0.56]), [-0.4, 0.52, 0.4, 0.56]);
    measure(d, [-0.27, -0.52], [-0.27, 0.36], 0.05, 0.02);
    if (d.detail > 0.4) pointer(d, [-0.08, -0.38], [-0.2, -0.47], d.a);
  },
};

function drawPencil(ctx: Ctx, long: number, color: string, { ink, pale, shade }: { ink: string; pale: string; shade: string }) {
  const h = 0.026;
  const fill = (tone: string, ...points: Dot[]) => {
    ctx.fillStyle = tone;
    ctx.beginPath();
    polygon(...points)(ctx);
    ctx.fill();
  };
  const [x0, x1] = [-long / 2, long / 2];
  fill(shade, [x0, 0.006], [x1 - 0.05, 0.006], [x1, h / 2 + 0.012], [x1 - 0.05, h + 0.01], [x0, h + 0.01]);
  fill(lerpColor(pale, ink, 0.12), [x1 - 0.055, 0], [x1, h / 2], [x1 - 0.055, h]);
  fill(ink, [x1 - 0.017, h * 0.34], [x1, h / 2], [x1 - 0.017, h * 0.66]);
  fill(lerpColor(color, pale, 0.35), [x0 + 0.045, 0], [x1 - 0.055, 0], [x1 - 0.045, h * 0.17], [x1 - 0.055, h * 0.34], [x0 + 0.045, h * 0.34]);
  fill(color, [x0 + 0.045, h * 0.33], [x1 - 0.055, h * 0.33], [x1 - 0.045, h * 0.5], [x1 - 0.055, h * 0.68], [x0 + 0.045, h * 0.68]);
  fill(lerpColor(color, ink, 0.35), [x0 + 0.045, h * 0.67], [x1 - 0.055, h * 0.67], [x1 - 0.045, h * 0.83], [x1 - 0.055, h], [x0 + 0.045, h]);
  fill(lerpColor(pale, ink, 0.35), [x0 + 0.022, 0], [x0 + 0.046, 0], [x0 + 0.046, h], [x0 + 0.022, h]);
  fill(lerpColor(color, pale, 0.6), [x0, 0.003], [x0 + 0.022, 0], [x0 + 0.022, h], [x0, h - 0.003]);
}

const WIDE = [capsule, rover, probe, lander, engine];
const TALL = [launchPad, suit];

// ── Sheets ──────────────────────────────────────────────────────────────────

type Kind = 'hero' | 'pair' | 'tall';
const ORDER: readonly Kind[] = ['hero', 'pair', 'tall', 'pair'];
const WIDTHS: Record<Kind, number> = { hero: 1.16, pair: 0.56, tall: 0.5 };
const ROW = 0.79;

// scheme-mode: semantic — bg as the desk, sheets in the blue and other deep foregrounds, crafts in the rest
export const rocketBlueprintSheets: PatternGenerator = {
  name: 'rocket-blueprint-sheets',
  displayName: 'Rocket Blueprint Sheets',
  description:
    'Overlapping blueprint sheets with technical drawings of spacecraft: rockets cut open to show their tanks, a space plane, a station, capsule, rover and probe, with hatching, centre lines and dimension arrows. Space, engineering.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const craftSize = getParam(options, paramDefs, 'craftSize');
    const detail = getParam(options, paramDefs, 'detail');
    const sheetGrid = getParam(options, paramDefs, 'sheetGrid');
    const granularity = getParam(options, paramDefs, 'granularity');
    const scene = rolls(forkRand(rand), 6);
    const place = forkPlaces(rand);

    // ── Colours ──
    const glow = (color: string) => contrastRatio(color, '#000000');
    const seen = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = seen.length > 0 ? seen : [contrastingColor(bg, [...fgColors, '#808080'], 1.5)];
    const sorted = [bg, ...pool].sort((p, q) => glow(p) - glow(q));
    const pale = lerpColor(sorted[sorted.length - 1], '#ffffff', 0.25);
    let ink = lerpColor(sorted[0], '#000000', 0.15);
    for (let i = 0; i < 8 && contrastRatio(ink, pale) < 8; i++) ink = lerpColor(ink, '#000000', 0.25);
    const rich = pool.length > 2;
    /** Deep enough for pale lines to stand out on it. */
    const deepen = (color: string, ratio: number) => {
      let deep = color;
      for (let i = 0; i < 12 && contrastRatio(deep, pale) < ratio; i++) deep = lerpColor(deep, ink, 0.16);
      return deep;
    };
    const blue = deepen(nearestHue(pool, 212), 6);
    const others = withoutColor(pool, nearestHue(pool, 212)).map((color) => deepen(color, 5));
    const papers = rich
      ? { hero: [blue, blue, blue, pick(others, scene[3])], small: [blue, lerpColor(blue, ink, 0.35), pale, pick(others, scene[3]), pick(others, scene[4]), pale] }
      : { hero: [blue], small: [blue, pale, lerpColor(blue, pale, 0.2)] };
    const accents = rich ? pool : [pool[0], lerpColor(pool[0], pale, 0.45), lerpColor(pool[0], ink, 0.3)];

    const unit = Math.min(width, height) / granularity;
    const px = 1 / unit;
    const angle = (scene[0] - 0.5) * 0.17;
    const visible = pictureTest({ width, height }, { unit, angle });
    const lod = Math.min(1, unit / 420);
    const sharp = detail * mix(0.55, 1, lod);
    const reach = Math.hypot(width, height) / 2 / unit;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(angle);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const drawSheet = (w: number, h: number, craft: Craft, paper: string, roll: readonly number[], hero: boolean) => {
      const dark = contrastRatio(paper, pale) > contrastRatio(paper, ink);
      const line = dark ? pale : rich ? blue : ink;
      const [lift, sink] = dark ? [lerpColor(paper, pale, 0.07), lerpColor(paper, ink, 0.12)] : [paper, lerpColor(paper, ink, 0.055)];
      const sheet = box(-w / 2, -h / 2, w, h);
      ctx.fillStyle = lerpColor(bg, ink, glow(bg) > 4 ? 0.2 : 0.6);
      ctx.beginPath();
      ctx.rect(-w / 2 + 0.008, -h / 2 + 0.012, w, h);
      ctx.fill();
      ctx.fillStyle = paper;
      ctx.fillRect(-w / 2, -h / 2, w, h);
      ctx.save();
      ctx.beginPath();
      sheet(ctx);
      ctx.clip();
      // Folds: every second panel catches the light.
      const across = Math.max(2, Math.round(w / 0.3));
      const down = h > 0.5 ? 2 : 1;
      for (let i = 0; i < across; i++) {
        for (let j = 0; j < down; j++) {
          ctx.fillStyle = (i + j) % 2 ? sink : lift;
          ctx.fillRect(-w / 2 + (i / across) * w, -h / 2 + (j / down) * h, w / across + px * 0.5, h / down + px * 0.5);
        }
      }
      const step = 0.03;
      const lines = (every: number, color: string, thick: number) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = thick;
        ctx.beginPath();
        for (let x = -Math.floor(w / 2 / every) * every; x < w / 2; x += every) {
          ctx.moveTo(x, -h / 2);
          ctx.lineTo(x, h / 2);
        }
        for (let y = -Math.floor(h / 2 / every) * every; y < h / 2; y += every) {
          ctx.moveTo(-w / 2, y);
          ctx.lineTo(w / 2, y);
        }
        ctx.stroke();
      };
      if (step * unit > 9) lines(step, lerpColor(paper, line, 0.02 + sheetGrid * 0.24), Math.max(0.0012, px * 0.6));
      lines(step * 5, lerpColor(paper, line, 0.04 + sheetGrid * 0.48), Math.max(0.0018, px * 0.7));
      ctx.restore();

      const frame = 0.024;
      ctx.strokeStyle = lerpColor(paper, line, 0.75);
      ctx.lineWidth = Math.max(0.0026, px * 0.8);
      ctx.strokeRect(-w / 2 + frame, -h / 2 + frame, w - frame * 2, h - frame * 2);

      const clear = pool.filter((color) => contrastRatio(color, paper) >= 1.5 && contrastRatio(color, line) >= 1.3);
      const usable = clear.length > 2 ? clear : pool.map((color) => lerpColor(color, line, 0.4));
      const tints = rich ? usable : dark ? [lerpColor(paper, pale, 0.72), lerpColor(paper, pale, 0.48), lerpColor(paper, pale, 0.28)] : [lerpColor(paper, line, 0.62), lerpColor(paper, line, 0.4), lerpColor(paper, line, 0.2)];
      const mine = tints;
      const a = pick(mine, roll[1]);
      const b = pick(withoutColor(mine, a), roll[2]);
      const c = pick(withoutColor(withoutColor(mine, a), b), roll[3]);

      // The title block has rules and a mark, but no words.
      const block = hero ? { w: 0.2, h: 0.1 } : { w: 0.12, h: 0.055 };
      const [bx, by] = [w / 2 - frame - block.w, h / 2 - frame - block.h];
      ctx.fillStyle = lerpColor(paper, line, 0.16);
      ctx.fillRect(bx, by, block.w, block.h);
      ctx.beginPath();
      ctx.rect(bx, by, block.w, block.h);
      const split = bx + block.h;
      ctx.moveTo(split, by);
      ctx.lineTo(split, by + block.h);
      for (const t of hero ? [0.33, 0.66] : [0.5]) {
        ctx.moveTo(split, by + block.h * t);
        ctx.lineTo(bx + block.w, by + block.h * t);
      }
      ctx.stroke();
      ctx.fillStyle = a;
      ctx.beginPath();
      ctx.arc(bx + block.h / 2, by + block.h / 2, block.h * 0.3, 0, TAU);
      ctx.fill();
      ctx.fillStyle = line;
      ctx.beginPath();
      ctx.moveTo(bx + block.h * 0.5, by + block.h * 0.26);
      ctx.lineTo(bx + block.h * 0.66, by + block.h * 0.68);
      ctx.lineTo(bx + block.h * 0.34, by + block.h * 0.68);
      ctx.fill();

      const [roomX, roomY] = [w - frame * 2 - 0.02, h - frame * 2 - 0.02];
      const scale = Math.min(roomX / craft.size[0], roomY / craft.size[1]) * craftSize;
      ctx.save();
      if (roll[4] < 0.5 && !hero) ctx.scale(-1, 1);
      ctx.beginPath();
      ctx.rect(-w / 2 + frame, -h / 2 + frame, w - frame * 2, h - frame * 2);
      ctx.clip();
      ctx.translate(0, hero ? 0 : -0.008);
      ctx.scale(scale, scale);
      craft.draw(
        {
          ctx,
          heavy: Math.max(hero ? 0.0052 : 0.0044, px * 1.25) / scale,
          thin: Math.max(0.0019, px * 0.65) / scale,
          hatch: Math.max(mix(0.022, 0.0105, detail), px * 3.6) / scale,
          line,
          soft: lerpColor(paper, line, 0.7),
          paper: dark ? lerpColor(paper, ink, 0.25) : paper,
          skin: lerpColor(paper, line, dark ? 0.24 : 0.13),
          hollow: dark ? lerpColor(paper, ink, 0.45) : lerpColor(paper, line, 0.24),
          a,
          b,
          c,
          glass: rich ? lerpColor(nearestHue(mine, 195), pale, 0.5) : lerpColor(paper, line, dark ? 0.85 : 0.1),
          detail: sharp,
        },
        roll.slice(5),
      );
      ctx.restore();

      // Tape on two corners
      const tape = lerpColor(c, pale, 0.25);
      for (const [sx, sy] of [[-1, -1], [1, -1]]) {
        ctx.save();
        ctx.translate((sx * w) / 2, (sy * h) / 2);
        ctx.rotate((sx * sy * Math.PI) / 4 + (roll[6] - 0.5) * 0.3);
        ctx.fillStyle = tape;
        ctx.fillRect(-0.034, -0.012, 0.068, 0.024);
        ctx.restore();
      }
    };

    // ── The desk: endless rows of sheets, the largest one over the middle ──
    const period = ORDER.reduce((sum, kind) => sum + WIDTHS[kind], 0);
    const first = Math.floor(scene[1] * HEROES.length);
    const small = Math.floor(scene[2] * 60);
    const mirror = scene[5] < 0.5 ? -1 : 1;
    for (const layer of ['pair', 'tall', 'hero'] as const) {
      for (let row = -Math.ceil(reach / ROW) - 1; row <= Math.ceil(reach / ROW) + 1; row++) {
        const shift = place(1, row)();
        const turn = row * 2;
        const from = (index: number) => {
          const cycle = Math.floor(index / 4);
          let x = cycle * period;
          for (let i = 0; i < wrapIndex(index, 4); i++) x += WIDTHS[ORDER[i]];
          return x;
        };
        const start = -from(turn) - WIDTHS.hero / 2 + (row === 0 ? (shift - 0.5) * 0.12 : (shift - 0.5) * 0.5);
        const limit = Math.ceil(((reach + 2) / period) * 4) + 2;
        for (let index = turn - limit; index <= turn + limit; index++) {
          const kind = ORDER[wrapIndex(index, 4)];
          if (kind !== layer) continue;
          const x = mirror * (start + from(index) + WIDTHS[kind] / 2);
          const y = row * ROW + (row === 0 ? (scene[4] - 0.5) * 0.05 : 0);
          if (!visible(x, y, WIDTHS[kind] * 0.75)) continue;
          const cycle = Math.floor(index / 4);
          const draw = (dy: number, h: number, craft: Craft, key: number) => {
            const own = rolls(place(2, row, index, key), 12);
            ctx.save();
            ctx.translate(x + (own[9] - 0.5) * 0.03, y + dy + (own[10] - 0.5) * 0.025);
            ctx.rotate((own[11] - 0.5) * (kind === 'hero' ? 0.045 : 0.09));
            const w = WIDTHS[kind] + 0.035;
            drawSheet(w, h, craft, pick(kind === 'hero' ? papers.hero : papers.small, own[0]), own, kind === 'hero');
            ctx.restore();
          };
          if (kind === 'hero') draw(0, 0.72, HEROES[wrapIndex(first + cycle + row * 3, HEROES.length)], 0);
          else if (kind === 'tall') draw(0, 0.75, TALL[wrapIndex(small + cycle + row, TALL.length)], 0);
          else {
            const slot = cycle * 4 + (wrapIndex(index, 4) === 1 ? 0 : 2) + row * 3 + small;
            const share = 0.4 + (place(3, row, index)() - 0.5) * 0.04;
            draw(-ROW / 2 + share / 2, share + 0.02, WIDE[wrapIndex(slot, WIDE.length)], 1);
            draw(share / 2, ROW - share + 0.01, WIDE[wrapIndex(slot + 1, WIDE.length)], 2);
          }
        }
      }
    }
    // Pencils left on the drawings.
    for (let row = -Math.ceil(reach / ROW) - 1; row <= Math.ceil(reach / ROW) + 1; row++) {
      for (let i = -Math.ceil(reach / 1.3) - 1; i <= Math.ceil(reach / 1.3) + 1; i++) {
        const [dx, dy, turn, tone, long, there] = rolls(place(4, row, i), 6);
        const x = (i + 0.5 + (dx - 0.5) * 0.35) * 1.3;
        const y = (row + 0.5) * ROW + (dy - 0.5) * 0.1;
        if (there > 0.75 || !visible(x, y, 0.25)) continue;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate((turn - 0.5) * 1.1 + (turn < 0.5 ? Math.PI : 0));
        drawPencil(ctx, mix(0.3, 0.42, long), pick(accents, tone), { ink, pale, shade: lerpColor(bg, ink, 0.45) });
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
