import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  hslToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHex,
  rgbToHsl,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'glassSize', label: 'Glass Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tubing', label: 'Tubing', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'liquid', label: 'Liquid', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** Everything one vessel needs. It stands on `y = 0`, and up is negative. */
interface Lab {
  ctx: Ctx;
  px: number;
  line: string;
  /** Width of the glass outline. */
  edge: number;
  glass: string;
  shine: string;
  metal: string;
  steel: string;
  cork: string;
  flame: string;
  spark: string;
  leaf: string;
  a: string;
  b: string;
  /** How full the vessels are, 0 to 1. */
  level: number;
  roll: readonly number[];
}

// ── Pens ────────────────────────────────────────────────────────────────────

const polygon = (...points: readonly Dot[]): Trace => (ctx) => {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
};

function fill(ctx: Ctx, color: string, trace: Trace) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx);
  ctx.fill();
}

function stroke(ctx: Ctx, color: string, width: number, trace: Trace, cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.beginPath();
  trace(ctx);
  ctx.stroke();
}

const line = (...points: readonly Dot[]): Trace => (ctx) => points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
const rect = (x: number, y: number, w: number, h: number, r: number | number[] = 0): Trace => (ctx) => ctx.roundRect(x, y, w, h, r);
const disc = (x: number, y: number, r: number): Trace => (ctx) => {
  ctx.moveTo(x + r, y);
  ctx.arc(x, y, r, 0, TAU);
};

interface Filling {
  /** Height of the surface. It stays level, however the glass is turned. */
  y: number;
  bottom: number;
  color: string;
  /** A second liquid that floats on top, up to this height. */
  top?: { y: number; color: string };
  bubbles?: { x: number; width: number; count: number };
}

function vessel(lab: Lab, trace: Trace, filling: Filling | null, shine?: Trace) {
  const { ctx, edge } = lab;
  fill(ctx, lab.glass, trace);
  if (filling) {
    const { y, bottom, color, top, bubbles } = filling;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    ctx.fillStyle = color;
    ctx.fillRect(-2, y, 4, bottom - y);
    ctx.fillStyle = lerpColor(color, lab.shine, 0.42);
    ctx.fillRect(-2, y, 4, edge * 1.5);
    if (top) {
      ctx.fillStyle = top.color;
      ctx.fillRect(-2, top.y, 4, y - top.y);
      ctx.fillStyle = lerpColor(top.color, lab.shine, 0.42);
      ctx.fillRect(-2, top.y, 4, edge * 1.5);
    }
    if (bubbles) {
      const high = bottom - y;
      for (let i = 0; i < bubbles.count; i++) {
        const [u, v, r] = [0.62, 0.36, 0.83].map((k, n) => (lab.roll[n] * 7 + i * k + n * 0.31) % 1);
        fill(ctx, lerpColor(color, lab.shine, i % 3 ? 0.4 : 0.7), disc(bubbles.x + (u - 0.5) * bubbles.width, y + high * (0.12 + v * 0.8), Math.max(0.0045 + r * 0.01, lab.px * 0.9)));
      }
    }
    ctx.restore();
  }
  if (shine) stroke(ctx, lab.shine, edge * 1.7, shine);
  stroke(ctx, lab.line, edge, trace);
}

function stopper({ ctx, cork, line: ink, edge }: Lab, x: number, y: number, w: number) {
  const trace = polygon([x - w * 0.62, y - 0.026], [x + w * 0.62, y - 0.026], [x + w * 0.48, y + 0.014], [x - w * 0.48, y + 0.014]);
  fill(ctx, cork, trace);
  stroke(ctx, ink, edge * 0.8, trace);
}

function burner(lab: Lab, x: number, high: number) {
  const { ctx, metal, steel, flame, spark, line: ink, edge } = lab;
  const top = -high * 0.5;
  fill(ctx, flame, (c) => {
    c.moveTo(x - 0.024, top);
    c.bezierCurveTo(x - 0.05, top - high * 0.22, x - 0.012, top - high * 0.3, x, top - high * 0.56);
    c.bezierCurveTo(x + 0.012, top - high * 0.3, x + 0.05, top - high * 0.22, x + 0.024, top);
  });
  fill(ctx, spark, (c) => {
    c.moveTo(x - 0.013, top);
    c.bezierCurveTo(x - 0.024, top - high * 0.12, x - 0.004, top - high * 0.16, x, top - high * 0.3);
    c.bezierCurveTo(x + 0.004, top - high * 0.16, x + 0.024, top - high * 0.12, x + 0.013, top);
  });
  fill(ctx, metal, rect(x - 0.014, top, 0.028, high * 0.5));
  fill(ctx, steel, rect(x - 0.021, top + high * 0.2, 0.042, 0.018, 0.004));
  fill(ctx, metal, polygon([x - 0.052, 0], [x - 0.03, -0.022], [x + 0.03, -0.022], [x + 0.052, 0]));
  stroke(ctx, ink, edge * 0.7, line([x - 0.018, top], [x + 0.018, top]));
}

function tripod({ ctx, steel }: Lab, x: number, w: number, high: number) {
  stroke(ctx, steel, 0.012, (c) => {
    c.moveTo(x - w * 0.42, -high);
    c.lineTo(x - w * 0.56, 0);
    c.moveTo(x + w * 0.42, -high);
    c.lineTo(x + w * 0.56, 0);
  });
  stroke(ctx, steel, 0.014, line([x - w * 0.56, -high], [x + w * 0.56, -high]));
}

/** A foot, a rod and clamps that reach from the rod to the glass. */
function stand({ ctx, steel, metal, a }: Lab, x: number, high: number, clamps: readonly (readonly [number, number])[]) {
  stroke(ctx, steel, 0.0125, line([x, 0], [x, -high]));
  fill(ctx, metal, rect(x - 0.075, -0.018, 0.15, 0.018, [0.008, 0.008, 0, 0]));
  fill(ctx, steel, disc(x, -high, 0.011));
  for (const [y, to] of clamps) {
    stroke(ctx, steel, 0.0095, line([x, y], [to, y]), 'butt');
    fill(ctx, a, rect(x - 0.013, y - 0.013, 0.026, 0.026, 0.005));
  }
}

const flask = (x: number, y: number, r: number, neck: number, top: number): Trace => (ctx) => {
  const angle = Math.asin(Math.min(0.9, neck / r));
  ctx.moveTo(x - neck * 1.28, top);
  ctx.lineTo(x - neck, top + 0.012);
  ctx.lineTo(x - neck, y - Math.cos(angle) * r);
  ctx.arc(x, y, r, -Math.PI / 2 - angle, -Math.PI / 2 + angle, true);
  ctx.lineTo(x + neck, top + 0.012);
  ctx.lineTo(x + neck * 1.28, top);
  ctx.closePath();
};

const cone = (x: number, w: number, h: number, neck: number, top: number): Trace => (ctx) => {
  const r = 0.03;
  ctx.moveTo(x - neck * 1.3, top);
  ctx.lineTo(x - neck, top + 0.012);
  ctx.lineTo(x - neck, -h);
  ctx.lineTo(x - w / 2 + r * 0.5, -r * 1.2);
  ctx.quadraticCurveTo(x - w / 2 - 0.005, 0, x - w / 2 + r, 0);
  ctx.lineTo(x + w / 2 - r, 0);
  ctx.quadraticCurveTo(x + w / 2 + 0.005, 0, x + w / 2 - r * 0.5, -r * 1.2);
  ctx.lineTo(x + neck, -h);
  ctx.lineTo(x + neck, top + 0.012);
  ctx.lineTo(x + neck * 1.3, top);
  ctx.closePath();
};

function shifted(trace: Trace, x: number, y: number, turn = 0): Trace {
  return (ctx) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    trace(ctx);
    ctx.restore();
  };
}

const drop = (x: number, y: number, r: number): Trace => (ctx) => {
  ctx.moveTo(x, y - r * 2);
  ctx.bezierCurveTo(x + r * 0.3, y - r, x + r, y - r * 0.5, x + r, y);
  ctx.arc(x, y, r, 0, Math.PI);
  ctx.bezierCurveTo(x - r, y - r * 0.5, x - r * 0.3, y - r, x, y - r * 2);
};

function steam({ ctx, glass, line: ink, edge }: Lab, x: number, y: number, size: number) {
  const tone = lerpColor(glass, ink, 0.22);
  for (const [dx, scale] of [[0, 1], [0.034, 0.7], [-0.03, 0.62]] as const) {
    stroke(ctx, tone, edge * 1.5, (c) => {
      const h = size * scale;
      c.moveTo(x + dx, y);
      c.bezierCurveTo(x + dx + h * 0.32, y - h * 0.3, x + dx - h * 0.32, y - h * 0.6, x + dx + h * 0.05, y - h);
    });
  }
}

// ── Vessels ─────────────────────────────────────────────────────────────────

interface Port {
  at: Dot;
  way: 'up' | 'left' | 'right';
}
interface Vessel {
  width: number;
  into: Port;
  out: Port;
  draw: (lab: Lab) => void;
  /** Drawn over the tubes that enter it. */
  cap?: (lab: Lab) => void;
}

const boiler: Vessel = {
  width: 0.36,
  into: { at: [-0.018, -0.36], way: 'up' },
  out: { at: [0.02, -0.4], way: 'up' },
  draw(lab) {
    const [r, y] = [0.118, -0.275];
    tripod(lab, 0, 0.2, 0.162);
    burner(lab, 0, 0.158);
    const surface = y + r * mix(0.85, -0.55, lab.level);
    vessel(lab, flask(0, y, r, 0.036, -0.455), { y: surface, bottom: y + r, color: lab.a, bubbles: { x: 0, width: 0.17, count: 11 } }, (c) => c.arc(0, y, r * 0.78, Math.PI * 0.93, Math.PI * 1.22));
  },
  cap: (lab) => stopper(lab, 0, -0.455, 0.072),
};

const tower: Vessel = {
  width: 0.27,
  into: { at: [0.02, -0.42], way: 'up' },
  out: { at: [0.065, -0.1], way: 'right' },
  draw(lab) {
    const { ctx, edge } = lab;
    stand(lab, -0.085, 0.5, [[-0.4, -0.03], [-0.15, -0.03]]);
    const [x, w, top, low] = [0.02, 0.084, -0.45, -0.06];
    const body: Trace = (c) => {
      c.moveTo(x - 0.02, top - 0.03);
      c.lineTo(x - 0.02, top);
      c.quadraticCurveTo(x - w / 2, top + 0.006, x - w / 2, top + 0.045);
      c.lineTo(x - w / 2, low - 0.045);
      c.quadraticCurveTo(x - w / 2, low, x - 0.014, low + 0.006);
      c.lineTo(x - 0.01, low + 0.045);
      c.lineTo(x + 0.01, low + 0.045);
      c.lineTo(x + 0.014, low + 0.006);
      c.quadraticCurveTo(x + w / 2, low, x + w / 2, low - 0.045);
      c.lineTo(x + w / 2, top + 0.045);
      c.quadraticCurveTo(x + w / 2, top + 0.006, x + 0.02, top);
      c.lineTo(x + 0.02, top - 0.03);
      c.closePath();
    };
    vessel(lab, body, { y: mix(low, top, lab.level * 0.8), bottom: 0, color: lerpColor(lab.glass, lab.b, 0.4) });
    // The coil: the half at the back first, then the half in front.
    const turns = 6;
    const [from, to, r] = [top + 0.05, low - 0.03, w * 0.32];
    const pitch = (to - from) / turns;
    stroke(ctx, lerpColor(lab.a, lab.line, 0.4), 0.011, (c) => {
      for (let i = 0; i < turns; i++) {
        c.moveTo(x + r, from + (i + 0.5) * pitch);
        c.lineTo(x - r, from + (i + 1) * pitch);
      }
    });
    stroke(ctx, lab.line, 0.0175, (c) => {
      for (let i = 0; i < turns; i++) {
        c.moveTo(x - r, from + i * pitch);
        c.lineTo(x + r, from + (i + 0.5) * pitch);
      }
    });
    stroke(ctx, lab.a, 0.0175 - edge * 1.1, (c) => {
      for (let i = 0; i < turns; i++) {
        c.moveTo(x - r, from + i * pitch);
        c.lineTo(x + r, from + (i + 0.5) * pitch);
      }
    });
    stroke(ctx, lab.line, edge, body);
    fill(ctx, lab.a, drop(x, -0.004, 0.008));
  },
  cap: (lab) => stopper(lab, 0.02, -0.48, 0.05),
};

const wideCone: Vessel = {
  width: 0.36,
  into: { at: [-0.02, -0.33], way: 'up' },
  out: { at: [0.022, -0.34], way: 'up' },
  draw(lab) {
    const [w, h, top] = [0.31, 0.27, -0.375];
    const surface = -h * mix(0.16, 0.74, lab.level);
    const shape = cone(0, w, h, 0.038, top);
    vessel(lab, shape, { y: surface * 0.62, bottom: 0, color: lab.a, top: { y: surface, color: lab.b }, bubbles: { x: 0, width: 0.26, count: 9 } }, line([-0.062, -0.205], [-0.103, -0.105]));
    stroke(lab.ctx, lab.line, lab.edge * 0.7, (c) => {
      for (let i = 0; i < 4; i++) {
        c.moveTo(0.068 + i * 0.0165, -0.17 + i * 0.034);
        c.lineTo(0.034 + i * 0.0165, -0.17 + i * 0.034);
      }
    });
  },
  cap: (lab) => stopper(lab, 0, -0.375, 0.074),
};

const slant: Vessel = {
  width: 0.5,
  into: { at: [-0.205, -0.44], way: 'up' },
  out: { at: [0.23, -0.07], way: 'right' },
  draw(lab) {
    const { ctx, edge } = lab;
    stand(lab, -0.03, 0.44, [[-0.3, 0.0]]);
    const turn = 0.6;
    // Inner pipe, then the cooling jacket around it.
    const pipe = shifted(rect(-0.235, -0.012, 0.47, 0.024, 0.01), 0, -0.292, turn);
    stroke(ctx, lab.line, edge * 1.4, pipe);
    fill(ctx, lab.a, pipe);
    const jacket = shifted((c) => {
      c.roundRect(-0.16, -0.045, 0.32, 0.09, 0.03);
    }, 0, -0.292, turn);
    vessel(lab, jacket, { y: -0.292 - 0.12 * (lab.level * 1.6 - 0.7), bottom: 0, color: lerpColor(lab.glass, lab.b, 0.7) }, shifted(line([-0.13, -0.025], [0.02, -0.025]), 0, -0.292, turn));
    stroke(ctx, lab.line, 0.024, shifted(line([-0.15, 0], [0.15, 0]), 0, -0.292, turn), 'butt');
    stroke(ctx, lab.a, 0.024 - edge * 1.6, shifted(line([-0.155, 0], [0.155, 0]), 0, -0.292, turn), 'butt');
    stroke(ctx, lab.line, edge, jacket);
    stroke(ctx, lab.steel, 0.016, shifted(line([0, -0.052], [0, 0.052]), 0, -0.292, turn), 'butt');
    // The beaker that catches the drops.
    const [bx, bw, bh] = [0.185, 0.13, 0.12];
    fill(ctx, lab.a, drop(bx + 0.011, -0.128, 0.009));
    vessel(lab, polygon([bx - bw / 2 - 0.008, -bh], [bx - bw / 2, -bh + 0.012], [bx - bw / 2, 0], [bx + bw / 2, 0], [bx + bw / 2, -bh]), { y: -bh * mix(0.25, 0.75, lab.level), bottom: 0, color: lab.a }, line([bx - 0.044, -0.085], [bx - 0.044, -0.04]));
  },
  cap: (lab) => stopper(lab, -0.2, -0.437, 0.05),
};

const retort: Vessel = {
  width: 0.52,
  into: { at: [-0.13, -0.41], way: 'up' },
  out: { at: [0.215, -0.14], way: 'up' },
  draw(lab) {
    const { ctx } = lab;
    const [x, y, r] = [-0.12, -0.275, 0.108];
    tripod(lab, x, 0.19, 0.17);
    burner(lab, x, 0.162);
    const body: Trace = (c) => {
      c.moveTo(x - 0.022, y - r - 0.03);
      c.lineTo(x - 0.022, y - r + 0.006);
      c.arc(x, y, r, -Math.PI / 2 - 0.2, 0.12, true);
      c.bezierCurveTo(x + r + 0.02, y - 0.04, x + r + 0.08, y - 0.01, 0.2, -0.13);
      c.lineTo(0.226, -0.144);
      c.bezierCurveTo(0.17, -0.31, 0.06, -0.4, x + 0.03, y - r + 0.006);
      c.lineTo(x + 0.022, y - r - 0.03);
      c.closePath();
    };
    vessel(lab, body, { y: y + r * mix(0.8, -0.35, lab.level), bottom: 0, color: lab.a, bubbles: { x, width: 0.15, count: 9 } }, (c) => c.arc(x, y, r * 0.77, Math.PI * 0.92, Math.PI * 1.24));
    fill(ctx, lab.a, drop(0.213, -0.115, 0.008));
    const [fx, fr] = [0.21, 0.066];
    vessel(lab, flask(fx, -fr, fr, 0.026, -0.168), { y: -fr * mix(0.5, 1.3, lab.level), bottom: 0, color: lab.a }, (c) => c.arc(fx, -fr, fr * 0.72, Math.PI * 0.95, Math.PI * 1.25));
  },
  cap: (lab) => stopper(lab, -0.12, -0.413, 0.046),
};

const bellJar: Vessel = {
  width: 0.34,
  into: { at: [-0.13, -0.075], way: 'left' },
  out: { at: [0, -0.44], way: 'up' },
  draw(lab) {
    const { ctx, leaf, a, b, cork, line: ink, edge } = lab;
    fill(ctx, cork, rect(-0.155, -0.035, 0.31, 0.035, 0.008));
    fill(ctx, lerpColor(cork, ink, 0.35), rect(-0.14, -0.055, 0.28, 0.022, 0.006));
    const jar: Trace = (c) => {
      c.moveTo(-0.125, -0.055);
      c.lineTo(-0.125, -0.3);
      c.bezierCurveTo(-0.125, -0.46, 0.125, -0.46, 0.125, -0.3);
      c.lineTo(0.125, -0.055);
      c.closePath();
    };
    fill(ctx, lab.glass, jar);
    if (lab.roll[3] < 0.55) {
      // A sprout in soil
      fill(ctx, lerpColor(cork, ink, 0.5), (c) => {
        c.moveTo(-0.1, -0.055);
        c.quadraticCurveTo(0, -0.12, 0.1, -0.055);
      });
      stroke(ctx, leaf, 0.0105, (c) => {
        c.moveTo(0, -0.085);
        c.bezierCurveTo(0.02, -0.16, -0.02, -0.22, 0, -0.3);
      });
      for (const [lx, ly, turn, long] of [[0.004, -0.15, -0.5, 0.085], [-0.002, -0.185, -2.6, 0.088], [0.002, -0.235, -0.6, 0.07], [-0.002, -0.262, -2.5, 0.062]]) {
        fill(ctx, turn < -1 ? lerpColor(leaf, ink, 0.22) : leaf, shifted((c) => {
          c.moveTo(0, 0);
          c.quadraticCurveTo(long * 0.5, -long * 0.42, long, 0);
          c.quadraticCurveTo(long * 0.5, long * 0.42, 0, 0);
        }, lx, ly, turn));
      }
      for (let i = 0; i < 6; i++) fill(ctx, a, disc(Math.cos((i / 6) * TAU) * 0.021, -0.322 + Math.sin((i / 6) * TAU) * 0.021, 0.015));
      fill(ctx, b, disc(0, -0.322, 0.013));
    } else {
      // A glowing ball between two coils
      stroke(ctx, lab.steel, 0.012, line([0, -0.055], [0, -0.15]));
      stroke(ctx, a, 0.0105, (c) => {
        for (let i = 0; i < 5; i++) {
          c.moveTo(-0.026, -0.075 - i * 0.015);
          c.lineTo(0.026, -0.082 - i * 0.015);
        }
      });
      fill(ctx, b, disc(0, -0.225, 0.052));
      stroke(ctx, lab.spark, edge * 1.4, (c) => {
        for (let i = 0; i < 7; i++) {
          const t = -Math.PI * 1.15 + (i / 6) * Math.PI * 1.3;
          const [p, q] = [0.062, i % 2 ? 0.086 : 0.102];
          c.moveTo(Math.cos(t) * p, -0.225 + Math.sin(t) * p);
          c.lineTo(Math.cos(t + 0.1) * (p + q) * 0.5, -0.225 + Math.sin(t + 0.1) * (p + q) * 0.5);
          c.lineTo(Math.cos(t - 0.06) * q, -0.225 + Math.sin(t - 0.06) * q);
        }
      });
      fill(ctx, lerpColor(b, lab.shine, 0.6), disc(-0.016, -0.243, 0.014));
    }
    stroke(ctx, lab.shine, edge * 1.8, (c) => {
      c.moveTo(-0.1, -0.15);
      c.lineTo(-0.1, -0.29);
      c.quadraticCurveTo(-0.098, -0.345, -0.068, -0.372);
    });
    stroke(ctx, ink, edge, jar);
    fill(ctx, lab.steel, rect(-0.02, -0.442, 0.04, 0.026, 0.006));
  },
};

const separator: Vessel = {
  width: 0.3,
  into: { at: [0.02, -0.46], way: 'up' },
  out: { at: [0.085, -0.055], way: 'right' },
  draw(lab) {
    const { ctx } = lab;
    stand(lab, -0.1, 0.5, [[-0.37, -0.01]]);
    const x = 0.02;
    const body: Trace = (c) => {
      c.moveTo(x - 0.02, -0.485);
      c.lineTo(x - 0.02, -0.455);
      c.bezierCurveTo(x - 0.1, -0.44, x - 0.115, -0.33, x - 0.012, -0.205);
      c.lineTo(x - 0.012, -0.135);
      c.lineTo(x + 0.012, -0.135);
      c.lineTo(x + 0.012, -0.205);
      c.bezierCurveTo(x + 0.115, -0.33, x + 0.1, -0.44, x + 0.02, -0.455);
      c.lineTo(x + 0.02, -0.485);
      c.closePath();
    };
    const high = mix(-0.3, -0.425, lab.level);
    vessel(lab, body, { y: mix(-0.2, high, 0.55), bottom: 0, color: lab.a, top: { y: high, color: lab.b } }, (c) => c.arc(x + 0.012, -0.37, 0.068, Math.PI * 0.95, Math.PI * 1.25));
    fill(ctx, lab.metal, rect(x - 0.02, -0.19, 0.04, 0.02, 0.005));
    fill(ctx, lab.b, rect(x + 0.018, -0.195, 0.036, 0.03, 0.008));
    fill(ctx, lab.a, drop(x, -0.112, 0.008));
    const [bw, bh] = [0.13, 0.1];
    vessel(lab, polygon([x - bw / 2 - 0.008, -bh], [x - bw / 2, -bh + 0.012], [x - bw / 2, 0], [x + bw / 2, 0], [x + bw / 2, -bh]), { y: -bh * mix(0.3, 0.75, lab.level), bottom: 0, color: lab.a });
  },
  cap: (lab) => stopper(lab, 0.02, -0.485, 0.046),
};

const mixer: Vessel = {
  width: 0.34,
  into: { at: [-0.075, -0.35], way: 'up' },
  out: { at: [0.13, -0.1], way: 'right' },
  draw(lab) {
    const { ctx, metal, steel, a, b, line: ink, edge } = lab;
    for (const x of [-0.09, 0.09]) stroke(ctx, steel, 0.016, line([x, -0.06], [x * 1.12, 0]));
    const body: Trace = (c) => {
      c.moveTo(-0.13, -0.33);
      c.lineTo(-0.13, -0.11);
      c.bezierCurveTo(-0.13, -0.03, 0.13, -0.03, 0.13, -0.11);
      c.lineTo(0.13, -0.33);
      c.closePath();
    };
    vessel(lab, body, { y: mix(-0.1, -0.29, lab.level), bottom: 0, color: a, bubbles: { x: 0, width: 0.24, count: 12 } }, line([-0.1, -0.27], [-0.1, -0.15]));
    stroke(ctx, ink, 0.012, line([0, -0.34], [0, -0.1]));
    for (const y of [-0.21, -0.11]) fill(ctx, steel, rect(-0.07, y, 0.14, 0.024, 0.006));
    fill(ctx, metal, rect(-0.145, -0.355, 0.29, 0.032, 0.008));
    for (const x of [-0.115, -0.04, 0.04, 0.115]) fill(ctx, steel, disc(x, -0.339, 0.0075));
    fill(ctx, b, rect(-0.036, -0.445, 0.072, 0.09, 0.012));
    stroke(ctx, lerpColor(b, ink, 0.4), edge * 0.9, (c) => {
      for (const y of [-0.42, -0.4, -0.38]) {
        c.moveTo(-0.022, y);
        c.lineTo(0.022, y);
      }
    });
    stroke(ctx, ink, edge, rect(-0.036, -0.445, 0.072, 0.09, 0.012));
    // A round gauge
    fill(ctx, metal, rect(0.075, -0.385, 0.016, 0.03));
    fill(ctx, ink, disc(0.083, -0.415, 0.04));
    fill(ctx, lab.shine, disc(0.083, -0.415, 0.031));
    const turn = -Math.PI * (0.9 - lab.roll[4] * 0.8);
    stroke(ctx, lab.flame, edge * 1.1, line([0.083, -0.412], [0.083 + Math.cos(turn) * 0.024, -0.412 + Math.sin(turn) * 0.024]));
  },
};

const HEROES: readonly Vessel[] = [boiler, tower, wideCone, slant, bellJar, separator, retort, mixer];

const rack: Vessel = {
  width: 0.34,
  into: { at: [0, -0.13], way: 'up' },
  out: { at: [0, -0.13], way: 'up' },
  draw(lab) {
    const { ctx, cork, line: ink, edge } = lab;
    const back = lerpColor(cork, ink, 0.3);
    fill(ctx, back, rect(-0.15, -0.115, 0.3, 0.022, 0.004));
    const colors = [lab.a, lab.b, lab.flame, lab.b, lab.a];
    for (let i = 0; i < 5; i++) {
      const x = (i - 2) * 0.056;
      const level = mix(0.25, 0.8, (lab.roll[i % 5] * 3 + i * 0.37) % 1) * mix(0.6, 1, lab.level);
      vessel(lab, (c) => {
        c.moveTo(x - 0.022, -0.18);
        c.lineTo(x - 0.018, -0.172);
        c.lineTo(x - 0.018, -0.03);
        c.arc(x, -0.03, 0.018, Math.PI, 0, true);
        c.lineTo(x + 0.018, -0.172);
        c.lineTo(x + 0.022, -0.18);
        c.closePath();
      }, { y: -0.014 - 0.15 * level, bottom: 0, color: colors[i] });
    }
    fill(ctx, cork, rect(-0.16, -0.075, 0.32, 0.026, 0.004));
    fill(ctx, cork, rect(-0.16, -0.016, 0.32, 0.016, 0.004));
    for (const x of [-0.155, 0.137]) fill(ctx, cork, rect(x, -0.12, 0.018, 0.12, 0.004));
    stroke(ctx, lerpColor(cork, ink, 0.4), edge * 0.7, line([-0.15, -0.05], [0.15, -0.05]));
  },
};

const smallFlask: Vessel = {
  width: 0.21,
  into: { at: [0, -0.18], way: 'up' },
  out: { at: [0, -0.18], way: 'up' },
  draw(lab) {
    const r = 0.076;
    stroke(lab.ctx, lab.cork, 0.018, line([-0.045, -0.006], [0.045, -0.006]));
    vessel(lab, flask(0, -r - 0.008, r, 0.024, -0.215), { y: -r - 0.008 + r * mix(0.7, -0.5, lab.level), bottom: 0, color: lab.a, bubbles: { x: 0, width: 0.11, count: 6 } }, (c) => c.arc(0, -r - 0.008, r * 0.72, Math.PI * 0.93, Math.PI * 1.25));
  },
  cap: (lab) => stopper(lab, 0, -0.215, 0.046),
};

const smallCone: Vessel = {
  width: 0.2,
  into: { at: [0, -0.17], way: 'up' },
  out: { at: [0, -0.17], way: 'up' },
  draw(lab) {
    vessel(lab, cone(0, 0.165, 0.145, 0.024, -0.2), { y: -0.145 * mix(0.2, 0.7, lab.level), bottom: 0, color: lab.a, bubbles: { x: 0, width: 0.13, count: 5 } }, line([-0.034, -0.105], [-0.056, -0.055]));
    if (lab.roll[2] < 0.6) steam(lab, 0, -0.215, 0.075);
  },
};

const cylinder: Vessel = {
  width: 0.13,
  into: { at: [0, -0.22], way: 'up' },
  out: { at: [0, -0.22], way: 'up' },
  draw(lab) {
    const { ctx, steel } = lab;
    vessel(lab, polygon([-0.038, -0.255], [-0.028, -0.243], [-0.028, -0.012], [0.028, -0.012], [0.028, -0.25]), { y: -0.24 * mix(0.25, 0.85, lab.level), bottom: 0, color: lab.a });
    stroke(ctx, lab.line, lab.edge * 0.7, (c) => {
      for (let i = 0; i < 8; i++) {
        c.moveTo(0.028, -0.04 - i * 0.024);
        c.lineTo(i % 2 ? 0.012 : 0.003, -0.04 - i * 0.024);
      }
    });
    fill(ctx, steel, rect(-0.05, -0.016, 0.1, 0.016, [0.006, 0.006, 0, 0]));
  },
};

const beaker: Vessel = {
  width: 0.2,
  into: { at: [0.03, -0.1], way: 'up' },
  out: { at: [0.03, -0.1], way: 'up' },
  draw(lab) {
    const { ctx } = lab;
    const [w, h] = [0.15, 0.155];
    vessel(lab, (c) => {
      c.moveTo(-w / 2 - 0.012, -h);
      c.lineTo(-w / 2, -h + 0.016);
      c.lineTo(-w / 2, -0.014);
      c.quadraticCurveTo(-w / 2, 0, -w / 2 + 0.014, 0);
      c.lineTo(w / 2 - 0.014, 0);
      c.quadraticCurveTo(w / 2, 0, w / 2, -0.014);
      c.lineTo(w / 2, -h);
      c.closePath();
    }, { y: -h * mix(0.25, 0.75, lab.level), bottom: 0, color: lab.a, bubbles: { x: 0, width: 0.13, count: 5 } }, line([-0.052, -0.11], [-0.052, -0.05]));
    stroke(ctx, lab.steel, 0.008, line([0.06, -0.215], [-0.018, -0.03]));
  },
};

const lens: Vessel = {
  width: 0.24,
  into: { at: [0.045, -0.07], way: 'up' },
  out: { at: [0.045, -0.07], way: 'up' },
  draw(lab) {
    // Microscope
    const { ctx, metal, steel, a, b, line: ink } = lab;
    fill(ctx, metal, rect(-0.075, -0.026, 0.17, 0.026, [0.012, 0.012, 0, 0]));
    stroke(ctx, metal, 0.026, (c) => {
      c.moveTo(-0.03, -0.02);
      c.bezierCurveTo(-0.115, -0.07, -0.1, -0.17, -0.03, -0.185);
    });
    fill(ctx, steel, rect(-0.045, -0.076, 0.11, 0.014, 0.003));
    fill(ctx, b, rect(0.005, -0.084, 0.04, 0.008));
    fill(ctx, a, shifted(rect(-0.022, -0.105, 0.044, 0.105, 0.007), 0.017, -0.115, -0.32));
    fill(ctx, steel, shifted(rect(-0.0125, 0, 0.025, 0.026, 0.004), 0.017, -0.115, -0.32));
    fill(ctx, ink, shifted(rect(-0.016, -0.14, 0.032, 0.035, 0.005), 0.017, -0.115, -0.32));
    fill(ctx, b, disc(-0.052, -0.165, 0.018));
  },
};

const lamp: Vessel = {
  width: 0.19,
  into: { at: [0, -0.26], way: 'up' },
  out: { at: [0, -0.26], way: 'up' },
  draw(lab) {
    // Spirit lamp under a small dish
    const { ctx, flame, spark, steel, line: ink } = lab;
    stroke(ctx, steel, 0.01, (c) => {
      c.moveTo(-0.066, -0.19);
      c.lineTo(-0.08, 0);
      c.moveTo(0.066, -0.19);
      c.lineTo(0.08, 0);
      c.moveTo(-0.084, -0.19);
      c.lineTo(0.084, -0.19);
    });
    vessel(lab, (c) => {
      c.moveTo(-0.062, -0.24);
      c.bezierCurveTo(-0.06, -0.185, 0.06, -0.185, 0.062, -0.24);
      c.closePath();
    }, { y: -0.225, bottom: 0, color: lab.b });
    fill(ctx, flame, drop(0, -0.116, 0.021));
    fill(ctx, spark, drop(0, -0.108, 0.01));
    vessel(lab, (c) => {
      c.moveTo(-0.018, -0.082);
      c.bezierCurveTo(-0.075, -0.06, -0.07, 0, -0.045, 0);
      c.lineTo(0.045, 0);
      c.bezierCurveTo(0.07, 0, 0.075, -0.06, 0.018, -0.082);
      c.closePath();
    }, { y: -0.045, bottom: 0, color: lab.a });
    fill(ctx, ink, rect(-0.018, -0.095, 0.036, 0.016, 0.004));
  },
};

const SMALL: readonly Vessel[] = [rack, smallFlask, cylinder, smallCone, lens, beaker, lamp];

// ── Rows of the bench ───────────────────────────────────────────────────────

const HERO_ROW = 0.615;
const SMALL_ROW = 0.345;
const PERIOD = HERO_ROW + SMALL_ROW;

interface Spot {
  vessel: Vessel;
  x: number;
  roll: number[];
  key: number;
}

// scheme-mode: semantic — bg as the wall, foregrounds as liquids, darkest or palest colour as glass outline
export const laboratoryGlassware: PatternGenerator = {
  name: 'laboratory-glassware',
  displayName: 'Laboratory Glassware',
  description:
    'A chemistry experiment that runs from bench to bench: round flasks on burners, a retort, coils, condensers, bell jars and test tube racks joined by glass tubes, with bright liquids, bubbles, flames and steam. Science, lab.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const glassSize = getParam(options, paramDefs, 'glassSize');
    const tubing = getParam(options, paramDefs, 'tubing');
    const liquid = getParam(options, paramDefs, 'liquid');
    const granularity = getParam(options, paramDefs, 'granularity');
    const scene = rolls(forkRand(rand), 8);
    const place = forkPlaces(rand);

    // ── Colours ──
    const glow = (color: string) => contrastRatio(color, '#000000');
    const seen = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = seen.length > 0 ? seen : [contrastingColor(bg, [...fgColors, '#808080'], 1.5)];
    const strongest = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const night = glow(bg) < glow(strongest);
    let ink = strongest;
    for (let i = 0; i < 8 && contrastRatio(ink, bg) < 4.5; i++) ink = lerpColor(ink, night ? '#ffffff' : '#000000', 0.2);
    const rich = pool.length > 2;
    const bright = withoutColor(pool, strongest);
    const liquids = rich ? bright : [lerpColor(bg, ink, 0.78), lerpColor(bg, ink, 0.34), lerpColor(bg, ink, 0.55)];
    const [dark, light] = night ? [bg, ink] : [ink, bg];
    const warm = nearestHue(bright, 30);
    const wood = rich ? lerpColor(warm, dark, night ? 0.45 : 0.3) : lerpColor(bg, ink, 0.5);
    const blue = nearestHue(bright, 200);
    const cool = rgbToHsl(...hexToRgb(blue));
    const wall = lerpColor(bg, ink, night ? 0.055 : 0.045);

    const unit = Math.min(width, height) / granularity;
    const px = 1 / unit;
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const edge = Math.max(0.0068, px * 1.15);
    const base: Omit<Lab, 'a' | 'b' | 'roll'> = {
      ctx,
      px,
      line: ink,
      edge,
      glass: rich && !night && cool.s > 20 ? lerpColor(bg, rgbToHex(...hslToRgb(cool.h, 46, 78)), 0.62) : lerpColor(bg, rich ? blue : ink, night ? 0.2 : 0.13),
      shine: lerpColor(light, '#ffffff', 0.4),
      metal: lerpColor(ink, bg, 0.18),
      steel: lerpColor(ink, bg, 0.46),
      cork: wood,
      flame: rich ? nearestHue(bright, 18) : lerpColor(bg, ink, 0.7),
      spark: rich ? lerpColor(nearestHue(bright, 48), light, 0.25) : lerpColor(bg, ink, 0.25),
      leaf: rich ? nearestHue(bright, 130) : lerpColor(bg, ink, 0.8),
      level: liquid,
    };

    // The same order of vessels all along, with another start in every row.
    const shuffled = <T,>(items: readonly T[], key: number): T[] => items.map((item, i) => [place(9, key, i)(), item] as const).sort((p, q) => p[0] - q[0]).map(([, item]) => item);
    const orders = { hero: shuffled(HEROES, 0), small: shuffled(SMALL, 1) };
    const spotsOf = (row: number, type: 'hero' | 'small'): Spot[] => {
      const order = orders[type];
      const gap = type === 'hero' ? 0.012 : 0.02;
      const stretch = type === 'hero' ? glassSize : Math.min(glassSize, 1.08);
      const cycle = order.reduce((sum, { width: w }) => sum + (w + gap) * stretch, 0);
      const turn = wrapIndex(row * 3, order.length);
      const lead = (scene[type === 'hero' ? 0 : 1] - 0.5) * 0.3 + (place(1, row, type === 'hero' ? 0 : 1)() - 0.5) * 0.3 * (row === 0 ? 0.3 : 1);
      const spots: Spot[] = [];
      for (let c = Math.floor((-halfW - 0.8 - lead) / cycle); c <= Math.ceil((halfW + 0.8 - lead) / cycle); c++) {
        let x = c * cycle + lead;
        for (let i = 0; i < order.length; i++) {
          const item = order[(i + turn) % order.length];
          const w = (item.width + gap) * stretch;
          const key = c * order.length + i;
          if (x + w > -halfW - 0.75 && x < halfW + 0.75) spots.push({ vessel: item, x: x + w / 2, key, roll: rolls(place(type === 'hero' ? 2 : 3, row, key), 10) });
          x += w;
        }
      }
      return spots;
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';

    const tube = (points: readonly Dot[], color: string, thick = mix(0.013, 0.0245, (tubing - 0.2) / 0.8)) => {
      const w = Math.max(thick, px * 3.4);
      const trace: Trace = (c) => {
        c.moveTo(points[0][0], points[0][1]);
        for (let i = 1; i < points.length - 1; i++) {
          const [x, y] = points[i];
          const near = Math.min(Math.hypot(x - points[i - 1][0], y - points[i - 1][1]), Math.hypot(x - points[i + 1][0], y - points[i + 1][1]));
          c.arcTo(x, y, points[i + 1][0], points[i + 1][1], Math.min(0.034, near * 0.5));
        }
        c.lineTo(points[points.length - 1][0], points[points.length - 1][1]);
      };
      stroke(ctx, ink, w, trace, 'butt');
      stroke(ctx, color, w - edge * 1.7, trace, 'butt');
    };
    const loops = (x0: number, x1: number, y: number, count: number, r: number, color: string) => {
      const w = Math.max(0.018, px * 3.2);
      const steps = count * 24;
      const at = (i: number): Dot => {
        const turn = (i / steps) * count * TAU;
        return [mix(x0, x1, i / steps) + Math.sin(turn) * r, y - r + Math.cos(turn) * r];
      };
      for (let k = 0; k < count; k++) {
        const trace: Trace = (c) => {
          for (let i = k * 24; i <= (k + 1) * 24; i++) c.lineTo(...at(i));
        };
        stroke(ctx, ink, w, trace, 'butt');
        stroke(ctx, color, w - edge * 1.6, trace, 'round');
      }
    };

    const labOf = (roll: readonly number[], key: number): Lab => {
      const a = liquids[wrapIndex(key * 2 + Math.floor(scene[2] * 9) + (roll[5] < 0.5 ? 1 : 0), liquids.length)];
      return { ...base, a, b: pick(withoutColor(liquids, a), roll[6]), level: Math.max(0.12, Math.min(1, liquid * mix(0.72, 1.18, roll[7]))), roll };
    };

    const first = 0.13 + (scene[3] - 0.5) * 0.03;
    for (let row = Math.floor((-halfH - first) / PERIOD) - 1; row <= Math.ceil((halfH - first) / PERIOD) + 1; row++) {
      const bench = row * PERIOD + first;
      const shelf = bench + SMALL_ROW;
      if (shelf < -halfH - 0.1 || bench - HERO_ROW > halfH) continue;

      // Wall: a wide pale band behind the large vessels, with round windows of tint.
      ctx.fillStyle = wall;
      ctx.fillRect(-halfW - 0.1, bench, halfW * 2 + 0.2, SMALL_ROW);
      for (let i = Math.floor((-halfW - 0.4) / 0.8); i <= Math.ceil((halfW + 0.4) / 0.8); i++) {
        const [dx, dy, r] = rolls(place(4, row, i), 3);
        fill(ctx, wall, disc((i + dx * 0.5) * 0.8, bench - 0.28 - dy * 0.08, 0.17 + r * 0.09));
      }

      for (const [y, high] of [[bench, 0.024], [shelf, 0.02]]) {
        ctx.fillStyle = wood;
        ctx.fillRect(-halfW - 0.1, y, halfW * 2 + 0.2, high);
        ctx.fillStyle = lerpColor(wood, dark, 0.35);
        ctx.fillRect(-halfW - 0.1, y + high * 0.68, halfW * 2 + 0.2, high * 0.32);
      }

      const heroes = spotsOf(row, 'hero');
      const smalls = spotsOf(row, 'small');
      const small = Math.min(glassSize, 1.08);
      const inside = (x: number, reach: number) => Math.abs(x) < halfW + reach;
      const portOf = ({ x, vessel: item }: Spot, side: 'into' | 'out', y: number, size: number) => {
        const { at, way } = item[side];
        return { x: x + at[0] * size, y: y + at[1] * size, way };
      };

      // Pipes that run down between the vessels, into the shelf below and the next bench.
      const topOf = (index: number) => {
        const [from, to] = [portOf(heroes[index], 'out', bench, glassSize), portOf(heroes[index + 1], 'into', bench, glassSize)];
        const high = [from, to].map(({ y, way }) => (way === 'up' ? y : bench - 0.4 * glassSize));
        return Math.max(bench - HERO_ROW + 0.09, Math.min(...high) - 0.075 - heroes[index].roll[8] * 0.03);
      };
      const joints: { x: number; y: number; color: string }[] = [];
      heroes.slice(0, -1).forEach((spot, i) => {
        const [drops, , , , , , , , , nudge] = spot.roll;
        if (drops > tubing * 0.75) return;
        const next = heroes[i + 1];
        const x = (spot.x + (spot.vessel.width * glassSize) / 2 + next.x - (next.vessel.width * glassSize) / 2) / 2;
        if (!inside(x, 0.5)) return;
        const color = labOf(spot.roll, spot.key).a;
        const goal = smalls.filter(({ vessel: item }) => item !== lens).reduce((best, item) => (Math.abs(item.x - x) < Math.abs(best.x - x) ? item : best));
        const end = portOf(goal, 'into', shelf, small);
        const y = topOf(i);
        const turn = bench + 0.055 + nudge * 0.012;
        tube(Math.abs(end.x - x) < 0.012 ? [[x, y], [x, end.y]] : [[x, y], [x, turn], [end.x, turn], [end.x, end.y]], color);
        joints.push({ x, y, color });
        fill(ctx, base.metal, rect(x - 0.02, bench - 0.012, 0.04, 0.046, 0.006));
      });

      // Vessels, then the tubes that join them, then their stoppers.
      const each = (spots: readonly Spot[], y: number, size: number, draw: (lab: Lab, item: Vessel) => void) => {
        for (const { x, vessel: item, roll, key } of spots) {
          if (!inside(x, item.width)) continue;
          ctx.save();
          ctx.translate(x, y);
          ctx.scale(size, size);
          draw(labOf(roll, key), item);
          ctx.restore();
        }
      };
      each(heroes, bench, glassSize, (lab, item) => item.draw(lab));
      heroes.slice(0, -1).forEach((spot, i) => {
        const next = heroes[i + 1];
        if (!inside(spot.x, 0.6) && !inside(next.x, 0.6)) return;
        const from = portOf(spot, 'out', bench, glassSize);
        const to = portOf(next, 'into', bench, glassSize);
        const top = topOf(i);
        const color = labOf(spot.roll, spot.key).a;
        const points: Dot[] = [[from.x, from.y]];
        const [left, right] = [from.way === 'up' ? from.x : from.x + 0.032, to.way === 'up' ? to.x : to.x - 0.03];
        if (from.way !== 'up') points.push([left, from.y]);
        points.push([left, top], [right, top]);
        if (to.way !== 'up') points.push([right, to.y]);
        points.push([to.x, to.y]);
        tube(points, color);
        // Loops, a bulb or a tap on the level stretch.
        const room = right - left - 0.08;
        const style = spot.roll[9];
        const middle = (left + right) / 2;
        const more = spot.roll[4] < tubing;
        if (more && room > 0.09 && style < 0.55) loops(middle - Math.min(room, 0.17) / 2, middle + Math.min(room, 0.17) / 2, top, room > 0.14 ? 4 : 3, 0.027, color);
        else if (more && room > 0.05) {
          const trace: Trace = (c) => c.ellipse(middle, top, 0.042, 0.027, 0, 0, TAU);
          fill(ctx, color, trace);
          stroke(ctx, ink, edge, trace);
          stroke(ctx, base.shine, edge * 1.2, line([middle - 0.02, top - 0.008], [middle - 0.004, top - 0.012]));
        }
        if (spot.roll[2] < tubing * 0.8 && Math.abs(from.y - top) > 0.12) {
          fill(ctx, base.metal, rect(left - 0.018, mix(top, from.y, 0.55) - 0.012, 0.036, 0.024, 0.004));
          fill(ctx, base.flame, rect(left - 0.032, mix(top, from.y, 0.55) - 0.005, 0.064, 0.01, 0.004));
        }
      });
      for (const { x, y } of joints) fill(ctx, base.metal, disc(x, y, 0.017));
      each(heroes, bench, glassSize, (lab, item) => item.cap?.(lab));
      each(smalls, shelf, small, (lab, item) => {
        item.draw(lab);
        item.cap?.(lab);
      });
    }
    ctx.restore();
  },
};
