import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'robotSize', label: 'Robot Size', min: 0.75, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stages', label: 'Stages of Building', min: 3, max: 7, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'belts', label: 'Belts', min: 1, max: 3, step: 1, defaultValue: 2 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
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
  ctx.moveTo(x + r, y);
  ctx.arc(x, y, r, 0, TAU);
};
const rect = (x: number, y: number, w: number, h: number, r = 0): Trace => (ctx) => ctx.roundRect(x, y, w, h, r);
const line = (...points: Dot[]): Trace => (ctx) => points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
const all = (...traces: Trace[]): Trace => (ctx) => traces.forEach((trace) => trace(ctx));
/** Closed shape with rounded corners. */
const soft = (r: number, ...points: Dot[]): Trace => (ctx) => {
  const last = points[points.length - 1];
  ctx.moveTo((last[0] + points[0][0]) / 2, (last[1] + points[0][1]) / 2);
  points.forEach(([x, y], i) => {
    const next = points[(i + 1) % points.length];
    ctx.arcTo(x, y, (x + next[0]) / 2, (y + next[1]) / 2, r);
  });
  ctx.closePath();
};

// ── The kit ─────────────────────────────────────────────────────────────────
// Unit of length: the height of a finished robot. It stands on y = 0.

const HIP = -0.3;
const SHOULDER = -0.585;
const NECK = -0.66;

interface Kit {
  ctx: Ctx;
  main: string;
  second: string;
  accent: string;
  metal: string;
  steel: string;
  rubber: string;
  glass: string;
  lamp: string;
  hot: string;
  card: string;
  dark: string;
  pale: string;
  /** Width of an outline. */
  edge: number;
  /** One pixel. */
  px: number;
  /** Small parts are worth drawing. */
  fine: boolean;
}

/** A solid part: flat colour, a shaded far edge and an outline. */
function part(k: Kit, color: string, trace: Trace, depth = 0.028) {
  const { ctx, dark, edge, fine } = k;
  fill(ctx, color, trace);
  if (fine && depth > 0) {
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    ctx.fillStyle = lerpColor(color, dark, 0.24);
    ctx.beginPath();
    ctx.rect(-3, -3, 6, 6);
    ctx.translate(-depth, -depth * 0.6);
    trace(ctx);
    ctx.fill('evenodd');
    ctx.restore();
  }
  stroke(ctx, dark, edge, trace);
}
const wire = (k: Kit, color: string, width: number, trace: Trace) => {
  stroke(k.ctx, k.dark, width + k.edge * 1.7, trace);
  stroke(k.ctx, color, width, trace);
};
/** A flexible hose with ribs. */
function hose(k: Kit, color: string, width: number, trace: Trace) {
  wire(k, color, width, trace);
  if (!k.fine) return;
  k.ctx.save();
  k.ctx.lineCap = 'butt';
  k.ctx.setLineDash([Math.max(0.01, k.px), 0.02]);
  stroke(k.ctx, lerpColor(color, k.dark, 0.5), width, trace);
  k.ctx.restore();
}

function gear({ ctx, dark, edge }: Kit, x: number, y: number, r: number, color: string, turn: number) {
  const teeth = 9;
  const trace: Trace = (c) => {
    for (let i = 0; i < teeth; i++) {
      const a = turn + (i / teeth) * TAU;
      for (const [t, d] of [[-0.2, 0.76], [-0.13, 1], [0.13, 1], [0.2, 0.76]]) c.lineTo(x + Math.cos(a + t) * r * d, y + Math.sin(a + t) * r * d);
    }
    c.closePath();
  };
  fill(ctx, color, trace);
  stroke(ctx, dark, edge * 0.7, trace);
  fill(ctx, dark, disc(x, y, r * 0.28));
}

type LegKind = 'boots' | 'tread' | 'wheel' | 'springs' | 'skirt' | 'spider';
const LEGS: LegKind[] = ['boots', 'tread', 'wheel', 'springs', 'skirt', 'spider'];

function drawLegs(k: Kit, kind: LegKind) {
  const { ctx, main, second, accent, metal, steel, rubber, dark, edge, fine } = k;
  if (kind === 'boots') {
    for (const s of [-1, 1]) {
      const x = s * 0.105;
      part(k, metal, rect(x - 0.032, HIP, 0.064, 0.14), 0.015);
      part(k, second, rect(x - 0.05, -0.16, 0.1, 0.12, 0.02));
      part(k, accent, disc(x, -0.168, 0.04), 0.012);
      part(k, main, (c) => {
        c.moveTo(x - 0.085, 0);
        c.lineTo(x - 0.085, -0.03);
        c.quadraticCurveTo(x - 0.08, -0.095, x, -0.095);
        c.quadraticCurveTo(x + 0.08, -0.095, x + 0.085, -0.03);
        c.lineTo(x + 0.085, 0);
        c.closePath();
      });
    }
  } else if (kind === 'tread') {
    hose(k, metal, 0.12, line([0, HIP], [0, -0.17]));
    fill(ctx, dark, rect(-0.285, -0.205, 0.57, 0.205, 0.1));
    ctx.save();
    ctx.lineCap = 'butt';
    ctx.setLineDash([0.032, 0.02]);
    stroke(ctx, rubber, 0.034, rect(-0.268, -0.187, 0.536, 0.17, 0.085));
    ctx.restore();
    part(k, main, rect(-0.243, -0.162, 0.486, 0.12, 0.06), 0.02);
    for (const x of [-0.17, -0.057, 0.057, 0.17]) {
      part(k, metal, disc(x, -0.102, 0.041), 0.012);
      fill(ctx, dark, disc(x, -0.102, 0.013));
    }
  } else if (kind === 'wheel') {
    fill(ctx, dark, disc(0, -0.135, 0.139));
    fill(ctx, rubber, disc(0, -0.135, 0.128));
    part(k, second, disc(0, -0.135, 0.088), 0.02);
    if (fine) stroke(ctx, dark, edge, all(...Array.from({ length: 8 }, (_, i) => line([Math.cos(i * 0.785) * 0.04, -0.135 + Math.sin(i * 0.785) * 0.04], [Math.cos(i * 0.785) * 0.088, -0.135 + Math.sin(i * 0.785) * 0.088]))));
    part(k, metal, soft(0.02, [-0.11, HIP - 0.01], [0.11, HIP - 0.01], [0.04, -0.09], [-0.04, -0.09]));
    part(k, accent, disc(0, -0.135, 0.032), 0.01);
  } else if (kind === 'springs') {
    for (const s of [-1, 1]) {
      const x = s * 0.115;
      const coil = line(...Array.from({ length: 10 }, (_, i): Dot => [x + (i % 2 ? 0.042 : -0.042), mix(HIP + 0.01, -0.065, i / 9)]));
      wire(k, steel, 0.02, coil);
      part(k, main, rect(x - 0.092, -0.062, 0.184, 0.062, 0.028), 0.018);
    }
  } else if (kind === 'skirt') {
    for (const x of [-0.17, 0, 0.17]) part(k, metal, disc(x, -0.043, 0.043), 0.012);
    part(k, main, (c) => {
      c.moveTo(-0.13, HIP);
      c.quadraticCurveTo(-0.15, -0.16, -0.26, -0.065);
      c.lineTo(0.26, -0.065);
      c.quadraticCurveTo(0.15, -0.16, 0.13, HIP);
      c.closePath();
    });
    stroke(ctx, second, 0.03, (c) => {
      c.moveTo(-0.19, -0.115);
      c.lineTo(0.19, -0.115);
    });
  } else {
    for (const [reach, high] of [[0.31, -0.33], [0.17, -0.24]]) {
      for (const s of [-1, 1]) {
        wire(k, metal, 0.034, line([s * 0.07, HIP + 0.02], [s * reach * 0.82, high], [s * reach, -0.03]));
        fill(ctx, dark, disc(s * reach, -0.026, 0.03));
        part(k, accent, disc(s * reach * 0.82, high, 0.03), 0);
      }
    }
    part(k, main, (c) => {
      c.arc(0, HIP, 0.13, 0, Math.PI);
      c.closePath();
    });
  }
  part(k, steel, rect(-0.125, HIP - 0.022, 0.25, 0.044, 0.015), 0.012);
}

/** Loose wires where the next part will sit. */
function drawWires(k: Kit, y: number, roll: number) {
  const { ctx, accent, second, hot, dark } = k;
  [hot, accent, second].forEach((color, i) => {
    const x = (i - 1) * 0.055;
    const lean = (i - 1) * 0.07 + (roll - 0.5) * 0.08;
    wire(k, color, 0.016, (c) => {
      c.moveTo(x, y);
      c.bezierCurveTo(x - lean, y - 0.05, x + lean * 1.6, y - 0.07, x + lean, y - 0.13 - (i % 2) * 0.03);
    });
    fill(ctx, dark, disc(x + lean, y - 0.135 - (i % 2) * 0.03, 0.016));
  });
}

type BodyKind = 'box' | 'barrel' | 'wedge' | 'ball' | 'tank';
const BODIES: BodyKind[] = ['box', 'barrel', 'wedge', 'ball', 'tank'];
const BODY_SHAPES: Record<BodyKind, Trace> = {
  box: rect(-0.2, -0.665, 0.4, 0.365, 0.05),
  barrel: (c) => {
    c.moveTo(-0.15, -0.665);
    c.quadraticCurveTo(-0.27, -0.48, -0.15, -0.3);
    c.lineTo(0.15, -0.3);
    c.quadraticCurveTo(0.27, -0.48, 0.15, -0.665);
    c.closePath();
  },
  wedge: soft(0.045, [0.245, -0.665], [0.145, -0.3], [-0.145, -0.3], [-0.245, -0.665]),
  ball: (c) => c.ellipse(0, -0.483, 0.222, 0.19, 0, 0, TAU),
  tank: rect(-0.235, -0.655, 0.47, 0.33, 0.13),
};

function drawBody(k: Kit, kind: BodyKind, front: number, open: boolean) {
  const { ctx, main, second, accent, metal, steel, lamp, hot, pale, dark, edge, fine } = k;
  if (kind === 'ball' || kind === 'tank') part(k, metal, rect(-0.09, -0.335, 0.18, 0.045));
  part(k, main, BODY_SHAPES[kind], 0.036);
  if (kind === 'barrel') {
    stroke(ctx, dark, edge, all(
      (c) => {
        c.moveTo(-0.186, -0.6);
        c.quadraticCurveTo(0, -0.575, 0.186, -0.6);
      },
      (c) => {
        c.moveTo(-0.186, -0.365);
        c.quadraticCurveTo(0, -0.34, 0.186, -0.365);
      },
    ));
  }
  if (fine && (kind === 'box' || kind === 'wedge')) {
    for (const x of [-1, 1]) for (const y of [-0.635, -0.328]) fill(ctx, lerpColor(main, dark, 0.5), disc(x * (kind === 'wedge' ? 0.21 + (y + 0.635) * -0.3 : 0.172), y, 0.011));
  }
  if (open) {
    fill(ctx, dark, rect(-0.125, -0.605, 0.25, 0.235, 0.03));
    gear(k, -0.045, -0.515, 0.064, accent, 0.2);
    gear(k, 0.055, -0.455, 0.05, metal, 0.5);
    ctx.lineWidth = 0.014;
    for (const [color, x] of [[hot, 0.02], [second, 0.055], [lamp, 0.09]] as const) {
      stroke(ctx, color, Math.max(0.013, k.px), (c) => {
        c.moveTo(x, -0.6);
        c.bezierCurveTo(x + 0.02, -0.55, x - 0.03, -0.53, x + 0.01, -0.5);
      });
    }
    part(k, lerpColor(main, pale, 0.25), soft(0.02, [-0.125, -0.605], [-0.125, -0.37], [-0.235, -0.345], [-0.235, -0.585]), 0.015);
    return;
  }
  if (front < 0.2) {
    part(k, pale, disc(-0.055, -0.515, 0.068), 0);
    stroke(ctx, hot, Math.max(0.016, k.px * 1.2), line([-0.055, -0.515], [-0.015, -0.555]));
    fill(ctx, dark, disc(-0.055, -0.515, 0.015));
    [hot, lamp, second].forEach((color, i) => part(k, color, disc(0.085, -0.565 + i * 0.056, 0.02), 0));
    part(k, metal, rect(-0.12, -0.41, 0.24, 0.036, 0.01), 0);
  } else if (front < 0.4) {
    part(k, second, rect(-0.13, -0.59, 0.26, 0.21, 0.03), 0);
    for (let i = 0; i < 4; i++) fill(ctx, dark, rect(-0.095, -0.557 + i * 0.045, 0.19, 0.02, 0.01));
  } else if (front < 0.58) {
    // Round window with a gear behind it
    part(k, steel, disc(0, -0.485, 0.118), 0.02);
    fill(ctx, dark, disc(0, -0.485, 0.092));
    gear(k, -0.012, -0.478, 0.066, lamp, 0.3);
  } else if (front < 0.78) {
    // A heart lamp
    part(k, pale, disc(0, -0.485, 0.112), 0);
    fill(ctx, hot, (c) => {
      c.moveTo(0, -0.41);
      c.bezierCurveTo(-0.12, -0.49, -0.07, -0.575, 0, -0.52);
      c.bezierCurveTo(0.07, -0.575, 0.12, -0.49, 0, -0.41);
    });
  } else {
    // Level bars on a small display
    part(k, dark, rect(-0.135, -0.59, 0.27, 0.2, 0.03), 0);
    [0.07, 0.14, 0.1, 0.16, 0.05].forEach((high, i) => fill(ctx, i % 2 ? lamp : hot, rect(-0.112 + i * 0.048, -0.408 - high, 0.032, high, 0.006)));
  }
}

function drawSockets(k: Kit) {
  for (const s of [-1, 1]) {
    part(k, k.metal, disc(s * 0.215, SHOULDER, 0.047), 0);
    fill(k.ctx, k.dark, disc(s * 0.215, SHOULDER, 0.022));
  }
}

type ArmKind = 'tube' | 'hose' | 'plate';
const ARMS: ArmKind[] = ['tube', 'hose', 'plate'];
type HandKind = 'claw' | 'mitten' | 'magnet';
const HANDS: HandKind[] = ['claw', 'mitten', 'magnet'];

/** An arm from the shoulder over the elbow to the wrist, with a hand that points on. */
function drawArm(k: Kit, kind: ArmKind, hand: HandKind, [a, b, c]: readonly [Dot, Dot, Dot]) {
  const { ctx, second, main, accent, metal, hot, pale, dark, edge } = k;
  const turn = Math.atan2(c[1] - b[1], c[0] - b[0]);
  if (kind === 'hose') {
    hose(k, metal, 0.052, (x) => {
      x.moveTo(a[0], a[1]);
      x.quadraticCurveTo(b[0], b[1], c[0], c[1]);
    });
  } else {
    wire(k, kind === 'plate' ? metal : second, 0.05, line(a, b, c));
    if (kind === 'plate') {
      wire(k, main, 0.078, line([mix(a[0], b[0], 0.3), mix(a[1], b[1], 0.3)], [mix(a[0], b[0], 0.62), mix(a[1], b[1], 0.62)]));
      wire(k, main, 0.086, line([mix(b[0], c[0], 0.42), mix(b[1], c[1], 0.42)], [mix(b[0], c[0], 0.75), mix(b[1], c[1], 0.75)]));
    }
    part(k, metal, disc(b[0], b[1], 0.034), 0);
  }
  part(k, accent, disc(a[0], a[1], 0.05), 0.012);
  ctx.save();
  ctx.translate(c[0], c[1]);
  ctx.rotate(turn);
  if (hand === 'claw') {
    part(k, metal, rect(-0.02, -0.035, 0.045, 0.07, 0.01), 0);
    wire(k, accent, 0.028, (x) => x.arc(0.082, 0, 0.056, 0.75, TAU - 0.75));
  } else if (hand === 'mitten') {
    part(k, accent, (x) => {
      x.moveTo(-0.01, -0.03);
      x.bezierCurveTo(0.02, -0.075, 0.12, -0.07, 0.125, -0.005);
      x.bezierCurveTo(0.12, 0.05, 0.03, 0.055, -0.01, 0.03);
      x.closePath();
    }, 0);
    wire(k, accent, 0.024, line([0.035, 0.035], [0.075, 0.075]));
  } else {
    const horseshoe: Trace = (x) => {
      x.moveTo(0.1, -0.06);
      x.lineTo(0.05, -0.06);
      x.arc(0.05, 0, 0.06, -TAU / 4, TAU / 4, true);
      x.lineTo(0.1, 0.06);
    };
    ctx.lineCap = 'butt';
    wire(k, hot, 0.034, horseshoe);
    for (const s of [-1, 1]) {
      fill(ctx, dark, rect(0.1, s * 0.06 - 0.017 - edge * 0.85, 0.036, 0.034 + edge * 1.7));
      fill(ctx, pale, rect(0.1, s * 0.06 - 0.017, 0.036 - edge * 0.85, 0.034));
    }
  }
  ctx.restore();
}

type HeadKind = 'box' | 'dome' | 'screen' | 'bucket' | 'ball' | 'cat' | 'bulb';
const HEADS: HeadKind[] = ['box', 'dome', 'screen', 'bucket', 'ball', 'cat', 'bulb'];

/** One eye: awake with a pupil, or asleep under a lid. */
function drawEye(k: Kit, x: number, y: number, r: number, awake: boolean, lid: string) {
  const { ctx, pale, dark, edge } = k;
  part(k, awake ? pale : lid, disc(x, y, r), 0);
  if (awake) {
    fill(ctx, dark, disc(x + r * 0.14, y, r * 0.52));
    fill(ctx, pale, disc(x + r * 0.32, y - r * 0.24, r * 0.2));
  } else {
    stroke(ctx, dark, Math.max(edge, r * 0.2), (c) => c.arc(x, y - r * 0.2, r * 0.62, 0.35, Math.PI - 0.35));
  }
}
const smile = (x: number, y: number, r: number): Trace => (ctx) => ctx.arc(x, y - r * 0.6, r, 0.5, Math.PI - 0.5);

/** A head on the origin, 0.3 high. */
function drawHead(k: Kit, kind: HeadKind, awake: boolean) {
  const { ctx, main, second, accent, metal, steel, glass, lamp, hot, dark, pale, edge, fine } = k;
  const lid = lerpColor(metal, pale, 0.3);
  const mouth = Math.max(0.016, edge);
  const aerial = (x: number, y: number, tx: number, ty: number) => {
    stroke(ctx, dark, Math.max(0.016, edge * 1.2), line([x, y], [tx, ty]));
    part(k, awake ? lamp : hot, disc(tx, ty, 0.026), 0);
  };
  if (kind === 'box') {
    aerial(0, -0.24, 0, -0.325);
    for (const s of [-1, 1]) part(k, metal, rect(s * 0.2 - 0.026, -0.17, 0.052, 0.085, 0.012), 0);
    part(k, main, rect(-0.185, -0.255, 0.37, 0.255, 0.05));
    for (const s of [-1, 1]) drawEye(k, s * 0.082, -0.155, 0.052, awake, lid);
    part(k, dark, rect(-0.085, -0.077, 0.17, 0.042, 0.014), 0);
    if (fine) for (let i = 0; i < 4; i++) fill(ctx, awake ? lamp : metal, rect(-0.072 + i * 0.039, -0.069, 0.026, 0.026, 0.004));
  } else if (kind === 'dome') {
    part(k, glass, (c) => {
      c.moveTo(-0.175, -0.07);
      c.arc(0, -0.09, 0.175, Math.PI, 0);
      c.lineTo(0.175, -0.07);
      c.closePath();
    }, 0.02);
    drawEye(k, 0, -0.145, 0.075, awake, lid);
    stroke(ctx, pale, Math.max(0.015, edge), (c) => c.arc(0, -0.09, 0.145, Math.PI + 0.25, Math.PI + 0.75));
    part(k, main, rect(-0.2, -0.075, 0.4, 0.075, 0.025), 0.015);
    if (fine) for (let i = -2; i <= 2; i++) fill(ctx, i % 2 ? lamp : accent, disc(i * 0.065, -0.037, 0.014));
  } else if (kind === 'screen') {
    aerial(-0.04, -0.25, -0.12, -0.33);
    aerial(0.04, -0.25, 0.12, -0.33);
    part(k, second, rect(-0.21, -0.265, 0.42, 0.265, 0.055));
    part(k, dark, rect(-0.165, -0.225, 0.27, 0.185, 0.045), 0);
    const light = awake ? lamp : metal;
    if (awake) {
      for (const s of [-1, 1]) fill(ctx, light, rect(-0.03 + s * 0.055 - 0.018, -0.182, 0.036, 0.052, 0.018));
      stroke(ctx, light, mouth, smile(-0.03, -0.082, 0.05));
    } else {
      stroke(ctx, light, mouth, all(line([-0.11, -0.15], [-0.065, -0.15]), line([0.005, -0.15], [0.05, -0.15]), line([-0.06, -0.09], [0, -0.09])));
    }
    for (const y of [-0.19, -0.125]) part(k, accent, disc(0.157, y, 0.022), 0);
  } else if (kind === 'bucket') {
    part(k, metal, rect(-0.05, -0.31, 0.1, 0.06, 0.02), 0);
    part(k, main, soft(0.03, [0.145, -0.275], [0.18, 0], [-0.18, 0], [-0.145, -0.275]));
    part(k, dark, rect(-0.185, -0.195, 0.37, 0.09, 0.045), 0);
    if (awake) {
      for (const s of [-1, 1]) fill(ctx, lamp, disc(s * 0.075, -0.15, 0.03));
    } else fill(ctx, metal, rect(-0.1, -0.157, 0.2, 0.014, 0.007));
    stroke(ctx, dark, mouth, awake ? smile(0, -0.042, 0.055) : line([-0.04, -0.05], [0.04, -0.05]));
  } else if (kind === 'ball') {
    stroke(ctx, dark, 0.032, (c) => c.arc(0, -0.145, 0.178, Math.PI + 0.1, -0.1));
    part(k, main, disc(0, -0.143, 0.15), 0.03);
    for (const s of [-1, 1]) part(k, hot, rect(s * 0.168 - 0.03, -0.195, 0.06, 0.105, 0.025), 0);
    drawEye(k, 0, -0.16, 0.08, awake, lid);
    stroke(ctx, dark, mouth, awake ? smile(0, -0.045, 0.05) : line([-0.03, -0.045], [0.03, -0.045]));
  } else if (kind === 'cat') {
    for (const s of [-1, 1]) {
      part(k, main, soft(0.014, [s * 0.18, -0.33], [s * 0.185, -0.15], [s * 0.045, -0.225]), 0);
      fill(ctx, hot, soft(0.008, [s * 0.16, -0.28], [s * 0.16, -0.2], [s * 0.1, -0.225]));
    }
    part(k, main, rect(-0.2, -0.24, 0.4, 0.24, 0.1));
    for (const s of [-1, 1]) {
      drawEye(k, s * 0.09, -0.14, 0.045, awake, lid);
      if (fine) stroke(ctx, dark, edge * 0.8, all(line([s * 0.13, -0.075], [s * 0.25, -0.095]), line([s * 0.13, -0.055], [s * 0.25, -0.045])));
    }
    fill(ctx, dark, soft(0.008, [-0.024, -0.092], [0.024, -0.092], [0, -0.062]));
    stroke(ctx, dark, mouth * 0.8, all((c) => c.arc(-0.022, -0.058, 0.022, 0.2, Math.PI - 0.2), (c) => c.arc(0.022, -0.058, 0.022, 0.2, Math.PI - 0.2)));
  } else {
    // A light bulb
    part(k, awake ? lerpColor(lamp, pale, 0.35) : glass, (c) => {
      c.moveTo(-0.085, -0.065);
      c.bezierCurveTo(-0.1, -0.12, -0.165, -0.13, -0.165, -0.2);
      c.arc(0, -0.2, 0.165, Math.PI, 0);
      c.bezierCurveTo(0.165, -0.13, 0.1, -0.12, 0.085, -0.065);
      c.closePath();
    }, 0.024);
    for (const s of [-1, 1]) fill(ctx, dark, awake ? disc(s * 0.062, -0.2, 0.024) : rect(s * 0.062 - 0.025, -0.206, 0.05, 0.013));
    stroke(ctx, dark, mouth, awake ? smile(0, -0.13, 0.05) : line([-0.02, -0.135], [0.02, -0.135]));
    part(k, steel, rect(-0.1, -0.072, 0.2, 0.072, 0.018), 0.012);
    if (fine) stroke(ctx, dark, edge * 0.8, line([-0.1, -0.036], [0.1, -0.036]));
  }
}

interface Robot {
  legs: LegKind;
  body: BodyKind;
  arms: ArmKind;
  hands: HandKind;
  head: HeadKind;
  front: number;
}
const robotOf = (roll: readonly number[], key: number): Robot => ({
  legs: LEGS[wrapIndex(key * 5 + (roll[0] < 0.4 ? 1 : 0), LEGS.length)],
  body: BODIES[wrapIndex(key * 2 + (roll[1] < 0.4 ? 1 : 0), BODIES.length)],
  arms: pick(ARMS, roll[2]),
  hands: pick(HANDS, roll[3]),
  head: HEADS[wrapIndex(key * 3 + (roll[4] < 0.4 ? 1 : 0), HEADS.length)],
  front: roll[5],
});

type Pose = 'down' | 'wave' | 'reach' | 'hips' | 'front';
const POSES: Record<Pose, readonly [Dot, Dot]> = {
  down: [[0.3, -0.46], [0.275, -0.32]],
  wave: [[0.345, -0.63], [0.35, -0.8]],
  reach: [[0.315, -0.69], [0.225, -0.83]],
  hips: [[0.36, -0.47], [0.25, -0.385]],
  front: [[0.31, -0.45], [0.39, -0.55]],
};
const armPath = (pose: Pose, side: number): [Dot, Dot, Dot] => {
  const [elbow, wrist] = POSES[pose];
  return [[side * 0.22, SHOULDER], [side * elbow[0], elbow[1]], [side * wrist[0], wrist[1]]];
};

// ── Machines around the belt ────────────────────────────────────────────────

/** A claw that hangs from the rail and holds something whose top is on `y`. */
function drawClaw(k: Kit, y: number, rail: number, reach: number) {
  const { ctx, accent, steel, metal, dark, px } = k;
  const top = y - 0.075;
  part(k, steel, rect(-0.1, rail, 0.2, 0.05, 0.015), 0);
  for (const x of [-0.06, 0.06]) part(k, metal, disc(x, rail + 0.004, 0.022), 0);
  stroke(ctx, dark, Math.max(0.026, px * 2), line([0, rail + 0.04], [0, top]));
  for (const s of [-1, 1]) {
    wire(k, accent, 0.032, (c) => {
      c.moveTo(s * 0.03, top + 0.02);
      c.bezierCurveTo(s * reach * 0.9, top - 0.01, s * reach * 1.35, top + 0.09, s * reach, top + 0.19);
    });
  }
  part(k, accent, disc(0, top + 0.012, 0.052), 0.014);
  fill(ctx, dark, disc(0, top + 0.012, 0.018));
}

/** A factory arm on a stand. Returns the angle of its tool. */
function drawFactoryArm(k: Kit, foot: number, tip: Dot): number {
  const { accent, steel, metal, dark, ctx, fine } = k;
  const base: Dot = [foot, -0.2];
  const [long, short] = [0.42, 0.34];
  const [dx, dy] = [tip[0] - base[0], tip[1] - base[1]];
  const far = Math.min(long + short - 0.01, Math.hypot(dx, dy));
  const bend = Math.acos(Math.max(-1, Math.min(1, (long * long + far * far - short * short) / (2 * long * far))));
  const angle = Math.atan2(dy, dx) + (dx < 0 ? 1 : -1) * bend;
  const elbow: Dot = [base[0] + Math.cos(angle) * long, base[1] + Math.sin(angle) * long];
  const turn = Math.atan2(tip[1] - elbow[1], tip[0] - elbow[0]);
  const bone = (from: Dot, a: number, size: number, w0: number, w1: number): Trace => (c) => {
    const [cos, sin] = [Math.cos(a), Math.sin(a)];
    const at = (u: number, v: number) => c.lineTo(from[0] + cos * u - sin * v, from[1] + sin * u + cos * v);
    at(0, -w0);
    at(size, -w1);
    at(size, w1);
    at(0, w0);
    c.closePath();
  };
  part(k, steel, soft(0.02, [foot + 0.05, -0.2], [foot + 0.095, 0], [foot - 0.095, 0], [foot - 0.05, -0.2]), 0.02);
  part(k, accent, bone(base, angle, long, 0.048, 0.034), 0.015);
  part(k, accent, bone(elbow, turn, short * 0.86, 0.036, 0.022), 0.012);
  if (fine) {
    // Warning stripes
    ctx.save();
    ctx.beginPath();
    bone(base, angle, long, 0.048, 0.034)(ctx);
    ctx.clip();
    ctx.translate(base[0], base[1]);
    ctx.rotate(angle);
    for (let i = 0; i < 3; i++) fill(ctx, dark, line([0.15 + i * 0.05, -0.06], [0.175 + i * 0.05, -0.06], [0.145 + i * 0.05, 0.06], [0.12 + i * 0.05, 0.06]));
    ctx.restore();
  }
  for (const [x, y, r] of [[...base, 0.062], [...elbow, 0.048]]) {
    part(k, metal, disc(x, y, r), 0.014);
    fill(ctx, dark, disc(x, y, r * 0.35));
  }
  return turn;
}

function drawSparks(k: Kit, x: number, y: number, r: number, roll: number) {
  const { ctx, lamp, hot, pale, px } = k;
  fill(ctx, lamp, (c) => {
    for (let i = 0; i < 20; i++) {
      const a = roll + (i / 20) * TAU;
      const d = r * (i % 2 ? 0.4 : i % 4 ? 0.8 : 1.15);
      c.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
    }
    c.closePath();
  });
  fill(ctx, pale, disc(x, y, r * 0.34));
  for (let i = 0; i < 7; i++) {
    const a = roll * 3 + i * 0.9;
    const d = r * (1.35 + ((i * 7) % 5) * 0.12);
    fill(ctx, i % 2 ? hot : lamp, disc(x + Math.cos(a) * d, y + Math.sin(a) * d, Math.max(r * 0.09, px * 0.8)));
  }
}

function drawSpray(k: Kit, tip: Dot, turn: number, color: string) {
  const { ctx, steel, px } = k;
  ctx.save();
  ctx.translate(tip[0], tip[1]);
  ctx.rotate(turn);
  fill(ctx, withAlpha(color, 0.4), (c) => {
    c.moveTo(0.03, 0);
    c.lineTo(0.22, -0.1);
    c.quadraticCurveTo(0.26, 0, 0.22, 0.1);
    c.closePath();
  });
  for (let i = 0; i < 9; i++) fill(ctx, color, disc(0.07 + (i % 5) * 0.042, ((i * 37) % 11 - 5) * 0.0035 * (3 + (i % 5) * 1.6), Math.max(0.009, px * 0.7)));
  part(k, steel, soft(0.008, [-0.07, -0.03], [0.035, -0.018], [0.035, 0.018], [-0.07, 0.03]), 0);
  ctx.restore();
}

/** Open cardboard box. `inside` draws what looks out of it. */
function drawCarton(k: Kit, wide: number, high: number, sign: number, inside?: () => void) {
  const { ctx, card, dark, pale, hot, edge } = k;
  const deep = lerpColor(card, dark, 0.45);
  fill(ctx, deep, rect(-wide / 2, -high - 0.05, wide, 0.08));
  stroke(ctx, dark, edge, rect(-wide / 2, -high - 0.05, wide, 0.08));
  inside?.();
  part(k, card, rect(-wide / 2, -high, wide, high, 0.008), 0.03);
  for (const s of [-1, 1]) part(k, lerpColor(card, pale, 0.28), soft(0.008, [(s * wide) / 2, -high], [s * (wide / 2 + 0.1), -high + 0.07], [s * (wide / 2 + 0.07), -high + 0.12], [(s * wide) / 2, -high + 0.055]), 0);
  fill(ctx, lerpColor(card, pale, 0.45), rect(-0.03, -high + edge / 2, 0.06, high * 0.35));
  // A picture sign: this side up, a gear, or a heart
  const [x, y, r] = [wide * 0.24, -high * 0.36, Math.min(0.065, high * 0.24)];
  if (sign < 0.4) {
    for (const s of [-0.55, 0.55]) stroke(ctx, dark, Math.max(0.014, edge), line([x + s * r, y + r], [x + s * r, y - r], [x + s * r - r * 0.4, y - r * 0.45], [x + s * r, y - r], [x + s * r + r * 0.4, y - r * 0.45]));
  } else if (sign < 0.7) gear(k, x, y, r, dark, 0);
  else {
    fill(ctx, hot, (c) => {
      c.moveTo(x, y + r);
      c.bezierCurveTo(x - r * 1.6, y - r * 0.1, x - r * 0.9, y - r * 1.2, x, y - r * 0.45);
      c.bezierCurveTo(x + r * 0.9, y - r * 1.2, x + r * 1.6, y - r * 0.1, x, y + r);
    });
  }
}

// ── Stages on the belt ──────────────────────────────────────────────────────

type Stage = 'legs' | 'body' | 'arms' | 'head' | 'paint' | 'done' | 'packed';
const LINES: Record<number, Stage[]> = {
  3: ['legs', 'head', 'done'],
  4: ['legs', 'arms', 'head', 'done'],
  5: ['legs', 'body', 'arms', 'head', 'done'],
  6: ['legs', 'body', 'arms', 'head', 'paint', 'done'],
  7: ['legs', 'body', 'arms', 'head', 'paint', 'done', 'packed'],
};

function drawStage(k: Kit, robot: Robot, stage: Stage, rail: number, roll: readonly number[]) {
  const { ctx, metal, steel, pale, dark, lamp, edge } = k;
  const { legs, body, arms, hands, head, front } = robot;
  const headAt = (x: number, y: number, awake: boolean, tilt = 0) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(tilt);
    drawHead(k, head, awake);
    ctx.restore();
  };
  const neck = () => hose(k, metal, 0.095, line([0, NECK + 0.01], [0, NECK - 0.035]));
  const side = roll[6] < 0.5 ? -1 : 1;

  if (stage === 'legs') {
    drawLegs(k, legs);
    drawWires(k, HIP - 0.02, roll[7]);
    const lift = -0.24;
    ctx.save();
    ctx.translate(0, lift);
    drawBody(k, body, front, false);
    drawSockets(k);
    ctx.restore();
    drawClaw(k, NECK + lift, rail, 0.21);
    return;
  }
  if (stage === 'packed') {
    drawCarton(k, 0.56, 0.36, roll[8], () => {
      headAt(0, -0.44, true, side * 0.08);
      if (roll[9] < 0.7) drawArm(k, arms, hands, [[side * 0.2, -0.38], [side * 0.31, -0.55], [side * 0.27, -0.7]]);
    });
    return;
  }
  drawLegs(k, legs);
  if (stage === 'body') {
    drawBody(k, body, front, true);
    drawSockets(k);
    neck();
    drawWires(k, NECK - 0.035, roll[7]);
    const tip: Dot = [0.235, -0.44];
    const turn = drawFactoryArm(k, 0.4, tip);
    wire(k, steel, 0.018, line([tip[0] - Math.cos(turn) * 0.07, tip[1] - Math.sin(turn) * 0.07], tip));
    drawSparks(k, tip[0] - 0.01, tip[1] + 0.005, 0.095, roll[7]);
  } else if (stage === 'arms') {
    drawArm(k, arms, hands, armPath('down', -1));
    drawBody(k, body, front, true);
    drawSockets(k);
    part(k, k.accent, disc(-0.22, SHOULDER, 0.05), 0.012);
    neck();
    drawWires(k, NECK - 0.035, roll[7]);
    // The second arm comes in
    drawArm(k, arms, hands, [[0.33, -0.63], [0.43, -0.53], [0.4, -0.38]]);
    drawClaw({ ...k, ctx: shiftedContext(ctx, 0.36) }, -0.64, rail, 0.075);
    ctx.restore();
  } else if (stage === 'head') {
    for (const s of [-1, 1]) drawArm(k, arms, hands, armPath('reach', s));
    drawBody(k, body, front, false);
    for (const s of [-1, 1]) part(k, k.accent, disc(s * 0.22, SHOULDER, 0.05), 0.012);
    neck();
    headAt(0, -0.86, false, side * 0.06);
    drawClaw(k, -0.86 - 0.24, rail, 0.225);
  } else if (stage === 'paint') {
    // Bare metal below an uneven edge of fresh paint
    const bare = { ...k, main: lerpColor(metal, pale, 0.35), second: metal };
    const paintAll = (kit: Kit) => {
      for (const s of [-1, 1]) drawArm(kit, arms, hands, armPath('down', s));
      drawBody(kit, body, front, false);
      hose(kit, metal, 0.095, line([0, NECK + 0.01], [0, NECK - 0.035]));
      ctx.save();
      ctx.translate(0, NECK - 0.03);
      drawHead(kit, head, false);
      ctx.restore();
    };
    drawLegs(bare, legs);
    paintAll(bare);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(-0.6, -1.4);
    ctx.lineTo(0.6, -1.4);
    for (let i = 0; i <= 12; i++) ctx.lineTo(0.6 - i * 0.1, -0.5 + (i % 2 ? 0.05 : -0.03) + Math.sin(i * 1.7 + roll[7] * 6) * 0.04);
    ctx.closePath();
    ctx.clip();
    paintAll(k);
    ctx.restore();
    const tip: Dot = [0.42, -0.74];
    drawFactoryArm(k, 0.52, tip);
    drawSpray(k, tip, Math.PI - 0.22, k.main);
  } else {
    drawArm(k, arms, hands, armPath(roll[9] < 0.5 ? 'hips' : 'front', -side));
    drawBody(k, body, front, false);
    neck();
    headAt(0, NECK - 0.03, true, side * -0.07);
    drawArm(k, arms, hands, armPath('wave', side));
    // It is alive: short rays around the raised hand
    const [x, y] = [side * 0.355, -0.86];
    stroke(ctx, contrastRatio(lamp, k.pale) < 1.3 ? dark : lamp, Math.max(0.016, edge), all(...[-0.9, -0.3, 0.3, 0.9].map((a) => line([x + Math.sin(a) * 0.13, y - Math.cos(a) * 0.13], [x + Math.sin(a) * 0.185, y - Math.cos(a) * 0.185]))));
  }
}

/** Moves the origin sideways. The caller restores the context. */
function shiftedContext(ctx: Ctx, x: number): Ctx {
  ctx.save();
  ctx.translate(x, 0);
  return ctx;
}

// ── Belts with parts ────────────────────────────────────────────────────────

const PARTS = ['heads', 'body', 'carton', 'legs', 'helper', 'paint', 'gears', 'arms', 'head'] as const;

function drawParts(k: Kit, robot: Robot, kind: (typeof PARTS)[number], roll: readonly number[]) {
  const { ctx, main, second, accent, metal, steel, hot, edge } = k;
  if (kind === 'heads') {
    drawCarton(k, 0.62, 0.2, roll[8], () => {
      [-0.17, 0.15].forEach((x, i) => {
        ctx.save();
        ctx.translate(x, -0.2 - i * 0.03);
        ctx.rotate((i - 0.5) * 0.4);
        ctx.scale(0.86, 0.86);
        drawHead(i ? { ...k, main: second, second: main } : k, i ? HEADS[wrapIndex(HEADS.indexOf(robot.head) + 2, HEADS.length)] : robot.head, false);
        ctx.restore();
      });
    });
  } else if (kind === 'body') {
    ctx.save();
    ctx.translate(0, -HIP);
    drawBody(k, robot.body, robot.front, roll[9] < 0.4);
    drawSockets(k);
    ctx.restore();
  } else if (kind === 'legs') {
    drawLegs(k, robot.legs);
    drawWires(k, HIP - 0.02, roll[7]);
  } else if (kind === 'head') {
    drawHead(k, robot.head, roll[9] < 0.35);
  } else if (kind === 'carton') {
    drawCarton(k, 0.46, 0.3, roll[8], () => {
      for (const [i, x] of [-0.12, 0.02, 0.13].entries()) {
        const lean = (i - 1) * 0.05 + (roll[9] - 0.5) * 0.06;
        drawArm({ ...k, main: i % 2 ? second : main }, ARMS[wrapIndex(i + ARMS.indexOf(robot.arms), 3)], HANDS[wrapIndex(i + HANDS.indexOf(robot.hands), 3)], [[x, -0.2], [x + lean, -0.36], [x + lean * 2, -0.43 - (i % 2) * 0.06]]);
      }
    });
  } else if (kind === 'arms') {
    // A rack with two arms
    part(k, steel, rect(-0.22, -0.035, 0.44, 0.035, 0.01), 0);
    for (const x of [-0.19, 0.19]) part(k, steel, rect(x - 0.018, -0.4, 0.036, 0.38, 0.01), 0);
    part(k, steel, rect(-0.23, -0.425, 0.46, 0.04, 0.015), 0);
    for (const x of [-0.085, 0.085]) drawArm(k, robot.arms, robot.hands, [[x, -0.375], [x + 0.03, -0.27], [x, -0.17]]);
  } else if (kind === 'paint') {
    [main, second].forEach((color, i) => {
      const x = (i - 0.5) * 0.24;
      part(k, metal, rect(x - 0.1, -0.23 - i * 0.05, 0.2, 0.23 + i * 0.05, 0.015));
      fill(ctx, color, rect(x - 0.1 + edge / 2, -0.17, 0.2 - edge, 0.1));
      part(k, color, (c) => {
        const y = -0.23 - i * 0.05;
        c.moveTo(x - 0.105, y);
        c.lineTo(x + 0.105, y);
        c.lineTo(x + 0.105, y + 0.03);
        c.quadraticCurveTo(x + 0.06, y + 0.035, x + 0.055, y + 0.075);
        c.quadraticCurveTo(x + 0.035, y + 0.1, x + 0.02, y + 0.05);
        c.quadraticCurveTo(x - 0.04, y + 0.02, x - 0.105, y + 0.045);
        c.closePath();
      }, 0);
    });
  } else if (kind === 'gears') {
    gear(k, -0.1, -0.115, 0.125, accent, roll[7]);
    gear(k, 0.12, -0.085, 0.09, metal, roll[8]);
    gear(k, 0.04, -0.27, 0.1, hot, roll[9]);
  } else {
    // A small finished helper
    ctx.scale(0.56, 0.56);
    const small = { ...k, edge: k.edge / 0.56, px: k.px / 0.56 };
    drawLegs(small, robot.legs);
    drawArm(small, robot.arms, robot.hands, armPath('front', -1));
    drawBody(small, robot.body, robot.front, false);
    hose(small, metal, 0.095, line([0, NECK + 0.01], [0, NECK - 0.035]));
    ctx.save();
    ctx.translate(0, NECK - 0.03);
    drawHead(small, robot.head, true);
    ctx.restore();
    drawArm(small, robot.arms, robot.hands, armPath('wave', 1));
  }
}

/** Rows in a picture that is about 1 high. Every second belt carries loose parts. */
const ROWS: Record<number, readonly (readonly [high: number, robots: boolean])[]> = {
  1: [[0.84, true]],
  2: [[0.635, true], [0.365, false]],
  3: [[0.4, true], [0.22, false], [0.38, true]],
};

// scheme-mode: semantic — bg as the factory wall, the most golden foreground for machines and lamps, others for robots
export const robotAssemblyLine: PatternGenerator = {
  name: 'robot-assembly-line',
  displayName: 'Robot Assembly Line',
  description:
    'A toy factory where friendly robots are built on conveyor belts: legs first, then a body, arms and a head held by a claw, fresh paint, and at last a robot that waves. Sparks, gears, hoses and boxes of parts. Machines, sci-fi, kids.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const robotSize = getParam(options, paramDefs, 'robotSize');
    const stages = LINES[Math.round(getParam(options, paramDefs, 'stages'))];
    const rows = ROWS[Math.round(getParam(options, paramDefs, 'belts'))];
    const granularity = getParam(options, paramDefs, 'granularity');

    const scene = rolls(rand, 4);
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
    const steelLight = lerpColor(pale, dark, 0.2);
    const bright = pool.filter((color) => contrastRatio(color, dark) >= 2);
    const coats = rich ? (bright.length > 1 ? bright : pool.map((color) => lerpColor(color, pale, 0.3))) : [lerpColor(only, pale, 0.12), lerpColor(only, pale, 0.45), lerpColor(only, pale, 0.7)];
    const gold = rich ? nearestHue(coats, 42) : coats[2];
    const hot = rich ? nearestHue(withoutColor(coats, gold), 5) : coats[0];
    const night = glow(bg) < 4;
    const shades = {
      accent: gold,
      metal: steelLight,
      steel: lerpColor(pale, dark, 0.48),
      rubber: lerpColor(dark, pale, 0.22),
      glass: lerpColor(rich ? nearestHue(coats, 200) : only, pale, 0.68),
      lamp: lerpColor(gold, pale, 0.25),
      hot,
      card: lerpColor(rich ? nearestHue(coats, 32) : coats[1], dark, 0.2),
      dark,
      pale,
    };
    const robotCoats = coats.length > 2 ? withoutColor(coats, gold) : coats;

    const unit = Math.min(width, height) / granularity;
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const tops = rows.map((_, i) => rows.slice(0, i).reduce((sum, [high]) => sum + high, 0));
    const period = rows.reduce((sum, [high]) => sum + high, 0);
    const start = -0.02 - period / 2 + (scene[0] - 0.5) * 0.04;
    for (let level = Math.floor((-halfH - start) / period) - 1; level <= Math.ceil((halfH - start) / period) + 1; level++) {
      rows.forEach(([high, robots], r) => {
        const top = level * period + start + tops[r];
        if (top > halfH || top + high < -halfH) return;
        const own = rolls(place(1, level, r), 6);
        const coat = robotCoats[wrapIndex(level * 3 + r * 2 + Math.floor(scene[1] * 9), robotCoats.length)];
        const frame = high * 0.17;
        const belt = top + high - frame;

        // ── Wall ──
        const wall = lerpColor(bg, coat, night ? 0.13 : 0.12);
        const relief = lerpColor(wall, night ? pale : dark, night ? 0.07 : 0.06);
        ctx.fillStyle = wall;
        ctx.fillRect(-halfW - 0.1, top, halfW * 2 + 0.2, high);
        const pace = high * 1.5;
        for (let i = Math.floor((-halfW - pace) / pace); i <= Math.ceil((halfW + pace) / pace); i++) {
          const roll = rolls(place(2, level, r, i), 4);
          const [x, y] = [(i + roll[0] * 0.5) * pace, mix(top, belt, 0.42)];
          if (roll[1] < 0.55) {
            // A large gear on the wall
            const size = high * mix(0.26, 0.36, roll[2]);
            fill(ctx, relief, (c) => {
              for (let t = 0; t < 12; t++) for (const [o, d] of [[-0.17, 0.8], [-0.1, 1], [0.1, 1], [0.17, 0.8]]) c.lineTo(x + Math.cos((t / 12) * TAU + o) * size * d, y + Math.sin((t / 12) * TAU + o) * size * d);
              c.closePath();
              c.moveTo(x + size * 0.4, y);
              c.arc(x, y, size * 0.4, 0, TAU, true);
            });
          } else {
            // A window of nine panes
            const size = high * 0.17;
            for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) fill(ctx, relief, rect(x + a * size * 1.12 - size / 2, y + b * size * 1.12 - size / 2, size, size, size * 0.1));
          }
        }
        // Rail under the belt above
        const railHigh = high * 0.035;
        ctx.fillStyle = shades.steel;
        ctx.fillRect(-halfW - 0.1, top, halfW * 2 + 0.2, railHigh);
        ctx.fillStyle = dark;
        ctx.fillRect(-halfW - 0.1, top + railHigh, halfW * 2 + 0.2, Math.max(railHigh * 0.3, 0.8 / unit));

        // ── What stands on the belt ──
        const free = belt - top;
        const scale = robots ? (free / 1.36) * robotSize : (free / 0.64) * Math.min(robotSize, 1.02);
        const pitch = robots ? (free / 1.36) * 0.98 : (free / 0.64) * 0.72;
        const shift = own[0];
        const way = own[1] < 0.5 ? 1 : -1;
        const px = 1 / unit / scale;
        const reach = Math.ceil(halfW / pitch) + 2;
        for (let i = -reach; i <= reach; i++) {
          const x = (i + shift) * pitch;
          if (Math.abs(x) > halfW + pitch * 0.75) continue;
          const roll = rolls(place(3, level, r, i), 12);
          const key = i + level * 3 + r * 5 + Math.floor(scene[2] * 20);
          const main = robotCoats[wrapIndex(key * 2 + (roll[10] < 0.5 ? 1 : 0), robotCoats.length)];
          const kit: Kit = {
            ctx,
            ...shades,
            main,
            second: pick(withoutColor(coats, main), roll[11]),
            edge: Math.max(0.0125, px * 1.05),
            px,
            fine: px < 0.012,
          };
          ctx.save();
          ctx.translate(x, belt);
          ctx.scale(scale, scale);
          const robot = robotOf(roll, key);
          if (robots) drawStage(kit, robot, stages[wrapIndex(i * way + Math.floor(own[2] * 7), stages.length)], (top + railHigh - belt) / scale, roll);
          else drawParts(kit, robot, PARTS[wrapIndex(key * 2 + (roll[9] < 0.5 ? 1 : 0), PARTS.length)], roll);
          ctx.restore();
        }

        // ── Belt ──
        const [x0, wide] = [-halfW - 0.1, halfW * 2 + 0.2];
        const bar = (y: number, tall: number, color: string) => {
          ctx.fillStyle = color;
          ctx.fillRect(x0, y, wide, tall);
        };
        bar(belt, frame, lerpColor(coat, dark, 0.45));
        const wheel = frame * 0.24;
        const step = frame * 0.86;
        for (let i = Math.floor(x0 / step); i <= Math.ceil(-x0 / step); i++) {
          fill(ctx, dark, disc(i * step, belt + frame * 0.44, wheel * 1.15));
          fill(ctx, shades.metal, disc(i * step, belt + frame * 0.44, wheel * 0.92));
          fill(ctx, dark, disc(i * step, belt + frame * 0.44, wheel * 0.3));
        }
        bar(belt, frame * 0.2, dark);
        bar(belt + frame * 0.035, frame * 0.1, shades.rubber);
        // Beam with warning stripes
        bar(belt + frame * 0.72, frame * 0.28, gold);
        ctx.beginPath();
        for (let i = Math.floor(x0 / step); i <= Math.ceil(-x0 / step); i++) {
          const [a, b] = [i * step, belt + frame * 0.72];
          ctx.moveTo(a, b + frame * 0.28);
          ctx.lineTo(a + frame * 0.28, b);
          ctx.lineTo(a + frame * 0.28 + step * 0.46, b);
          ctx.lineTo(a + step * 0.46, b + frame * 0.28);
          ctx.closePath();
        }
        ctx.fillStyle = dark;
        ctx.fill();
        bar(belt + frame * 0.7, Math.max(frame * 0.035, 0.8 / unit), dark);
      });
    }
    ctx.restore();
  },
};
