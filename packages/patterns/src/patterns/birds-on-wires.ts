import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, tossLayout, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'wireCount', label: 'Wires per Line', min: 3, max: 6, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'birdSize', label: 'Bird Size', min: 0.8, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crowding', label: 'Crowding', min: 0.4, max: 0.9, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** All sizes are shares of the canvas's short side. */
const SPAN = 1.62;
const WIRE_GAP = 0.094;
const LINE_GAP = 0.33;
const SLOT = 0.148;
type Ctx = CanvasRenderingContext2D;
type Shape = 'sparrow' | 'pigeon' | 'wagtail';
type Pose = 'side' | 'front' | 'asleep' | 'back' | 'hanging' | 'flying';

interface Feathers {
  body: string;
  belly: string;
  wing: string;
  beak: string;
  line: string;
  gap: string;
}

function cutOut(ctx: Ctx, fill: string, gap: string, width: number) {
  ctx.lineJoin = 'round';
  ctx.strokeStyle = gap;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.fillStyle = fill;
  ctx.fill();
}

function drawEye(ctx: Ctx, look: Feathers, x: number, y: number, closed: boolean, on: string) {
  const color = contrastingColor(on, [look.line, look.gap, look.belly], 2.2);
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = 0.09;
  ctx.lineCap = 'round';
  ctx.beginPath();
  if (closed) {
    ctx.arc(x, y - 0.08, 0.15, 0.12 * Math.PI, 0.88 * Math.PI);
    ctx.stroke();
  } else {
    ctx.arc(x, y, 0.125, 0, TAU);
    ctx.fill();
  }
}

function drawFeet(ctx: Ctx, look: Feathers, xs: readonly number[], top: number) {
  ctx.lineCap = 'round';
  for (const [color, width] of [[look.gap, 0.24], [look.beak, 0.11]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    for (const x of xs) {
      ctx.moveTo(x, top);
      ctx.lineTo(x, 1.06);
      ctx.moveTo(x - 0.13, 1.1);
      ctx.lineTo(x + 0.15, 1.1);
    }
    ctx.stroke();
  }
}

/** Silhouettes in side view, looking right. The wire runs along y = 1.1. */
const SIDE: Record<Shape, { body: (ctx: Ctx) => void; tail: (ctx: Ctx) => void; head: [number, number]; beak: number; wing: [number, number, number] }> = {
  sparrow: {
    body: (ctx) => {
      ctx.moveTo(0.98, -0.2);
      ctx.bezierCurveTo(1.12, 0.55, 0.62, 1.02, -0.08, 1.0);
      ctx.bezierCurveTo(-0.72, 0.98, -1.06, 0.6, -0.98, 0.1);
      ctx.bezierCurveTo(-0.9, -0.42, -0.35, -0.58, -0.08, -0.84);
      ctx.bezierCurveTo(0.3, -1.14, 0.88, -0.96, 0.98, -0.2);
    },
    tail: (ctx) => {
      ctx.moveTo(-0.62, 0.2);
      ctx.lineTo(-1.62, 0.72);
      ctx.quadraticCurveTo(-1.74, 0.9, -1.56, 1.02);
      ctx.lineTo(-0.4, 0.86);
    },
    head: [0.52, -0.42],
    beak: 0.95,
    wing: [-0.12, 0.22, 0.42],
  },
  pigeon: {
    body: (ctx) => {
      ctx.moveTo(0.94, -0.95);
      ctx.bezierCurveTo(0.98, -0.62, 0.8, -0.5, 0.86, -0.22);
      ctx.bezierCurveTo(1.12, 0.5, 0.62, 1.0, -0.04, 1.0);
      ctx.bezierCurveTo(-0.6, 1.0, -1.1, 0.86, -1.2, 0.56);
      ctx.bezierCurveTo(-0.9, -0.02, -0.18, -0.2, 0.02, -0.62);
      ctx.bezierCurveTo(0.08, -0.84, 0.1, -1.42, 0.52, -1.42);
      ctx.bezierCurveTo(0.8, -1.42, 0.94, -1.2, 0.94, -0.95);
    },
    tail: (ctx) => {
      ctx.moveTo(-0.8, 0.36);
      ctx.lineTo(-1.85, 0.92);
      ctx.lineTo(-1.72, 1.24);
      ctx.lineTo(-0.4, 0.94);
    },
    head: [0.56, -1.0],
    beak: 0.92,
    wing: [-0.22, 0.32, 0.34],
  },
  wagtail: {
    body: (ctx) => {
      ctx.moveTo(0.94, -0.62);
      ctx.bezierCurveTo(1.0, -0.2, 0.8, 0.2, 0.52, 0.56);
      ctx.bezierCurveTo(0.2, 0.96, -0.36, 1.06, -0.82, 0.86);
      ctx.bezierCurveTo(-0.9, 0.3, -0.42, -0.12, -0.06, -0.58);
      ctx.bezierCurveTo(0.06, -0.96, 0.2, -1.12, 0.48, -1.1);
      ctx.bezierCurveTo(0.76, -1.08, 0.92, -0.9, 0.94, -0.62);
    },
    tail: (ctx) => {
      ctx.moveTo(-0.5, 0.42);
      ctx.lineTo(-1.98, 1.72);
      ctx.quadraticCurveTo(-1.96, 1.96, -1.72, 1.92);
      ctx.lineTo(-0.28, 0.92);
    },
    head: [0.5, -0.68],
    beak: 0.9,
    wing: [-0.2, 0.16, 0.7],
  },
};

function drawSide(ctx: Ctx, look: Feathers, shape: Shape, asleep: boolean, singing: boolean) {
  const { body, tail, head, beak, wing } = SIDE[shape];
  const gap = 0.2;
  ctx.beginPath();
  tail(ctx);
  ctx.closePath();
  cutOut(ctx, look.wing, look.gap, gap);
  drawFeet(ctx, look, shape === 'wagtail' ? [-0.12, 0.18] : [0.02, 0.38], 0.85);
  // Beak
  const [hx, hy] = head;
  ctx.beginPath();
  if (singing) {
    ctx.moveTo(beak - 0.14, hy - 0.18);
    ctx.lineTo(beak + 0.42, hy - 0.3);
    ctx.lineTo(beak + 0.06, hy + 0.06);
    ctx.lineTo(beak + 0.36, hy + 0.3);
    ctx.lineTo(beak - 0.14, hy + 0.24);
  } else {
    ctx.moveTo(beak - 0.16, hy - 0.16);
    ctx.lineTo(beak + 0.44, hy + 0.08);
    ctx.lineTo(beak - 0.16, hy + 0.26);
  }
  ctx.closePath();
  cutOut(ctx, look.beak, look.gap, gap);
  const outline = () => {
    ctx.beginPath();
    body(ctx);
    ctx.closePath();
  };
  outline();
  cutOut(ctx, look.body, look.gap, gap);
  ctx.save();
  outline();
  ctx.clip();
  ctx.fillStyle = look.belly;
  ctx.beginPath();
  if (shape === 'sparrow') ctx.ellipse(0.72, 0.62, 0.92, 0.72, -0.5, 0, TAU);
  else if (shape === 'pigeon') ctx.ellipse(0.62, -0.32, 0.62, 0.2, 0.1, 0, TAU);
  else ctx.ellipse(0.78, 0.34, 0.92, 0.5, -0.95, 0, TAU);
  ctx.fill();
  ctx.restore();
  // Folded wing
  const [wx, wy, lean] = wing;
  ctx.save();
  ctx.translate(wx, wy);
  ctx.rotate(-lean + 0.3);
  ctx.beginPath();
  ctx.moveTo(0.44, -0.1);
  ctx.bezierCurveTo(0.42, 0.34, -0.1, 0.5, -0.98, 0.42);
  ctx.bezierCurveTo(-0.72, -0.1, -0.3, -0.42, 0.08, -0.42);
  ctx.bezierCurveTo(0.3, -0.42, 0.44, -0.3, 0.44, -0.1);
  ctx.closePath();
  cutOut(ctx, look.wing, look.body === look.wing ? look.gap : look.body, 0.14);
  ctx.strokeStyle = contrastingColor(look.wing, [look.belly, look.gap, look.body], 1.4);
  ctx.lineWidth = 0.075;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-0.66, 0.26);
  ctx.quadraticCurveTo(-0.2, 0.22, 0.06, 0.0);
  ctx.moveTo(-0.5, 0.06);
  ctx.quadraticCurveTo(-0.2, 0.02, 0.0, -0.16);
  ctx.stroke();
  ctx.restore();
  drawEye(ctx, look, hx, hy, asleep, look.body);
}

/** Round bird that looks at us, or away from us with its head turned. */
function drawFront(ctx: Ctx, look: Feathers, asleep: boolean, lean: number, turned: boolean) {
  const gap = 0.2;
  ctx.save();
  // Tail, seen below the wire.
  ctx.beginPath();
  ctx.moveTo(-0.24, 0.8);
  ctx.lineTo(-0.3, 1.62);
  ctx.quadraticCurveTo(0, 1.74, 0.3, 1.62);
  ctx.lineTo(0.24, 0.8);
  ctx.closePath();
  cutOut(ctx, look.wing, look.gap, gap);
  drawFeet(ctx, look, [-0.36, 0.36], 0.86);
  ctx.translate(0, 1);
  ctx.rotate(lean);
  ctx.translate(0, -1);
  const outline = () => {
    ctx.beginPath();
    ctx.moveTo(0, -0.98);
    ctx.bezierCurveTo(0.62, -0.98, 0.72, -0.5, 0.84, -0.1);
    ctx.bezierCurveTo(1.18, 0.56, 0.72, 1.0, 0, 1.0);
    ctx.bezierCurveTo(-0.72, 1.0, -1.18, 0.56, -0.84, -0.1);
    ctx.bezierCurveTo(-0.72, -0.5, -0.62, -0.98, 0, -0.98);
    ctx.closePath();
  };
  outline();
  cutOut(ctx, look.body, look.gap, gap);
  ctx.save();
  outline();
  ctx.clip();
  if (turned) {
    // Folded wings meet on the back.
    ctx.fillStyle = look.wing;
    ctx.beginPath();
    for (const side of [-1, 1]) {
      ctx.moveTo(side * 0.06, 1.06);
      ctx.bezierCurveTo(side * 0.1, 0.4, side * 0.5, -0.1, side * 0.86, -0.12);
      ctx.lineTo(side * 1.3, 0.6);
      ctx.lineTo(side * 0.7, 1.1);
      ctx.closePath();
    }
    ctx.fill();
  } else {
    ctx.fillStyle = look.belly;
    ctx.beginPath();
    ctx.ellipse(0, 0.72, 0.62, 0.78, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = look.wing;
    ctx.beginPath();
    for (const side of [-1, 1]) {
      ctx.moveTo(side * 0.82, -0.2);
      ctx.bezierCurveTo(side * 0.5, 0.1, side * 0.56, 0.6, side * 0.78, 0.92);
      ctx.lineTo(side * 1.3, 0.8);
      ctx.lineTo(side * 1.2, -0.2);
      ctx.closePath();
    }
    ctx.fill();
  }
  ctx.restore();
  if (turned) {
    ctx.beginPath();
    ctx.moveTo(0.5, -0.62);
    ctx.lineTo(1.0, -0.4);
    ctx.lineTo(0.56, -0.24);
    ctx.closePath();
    cutOut(ctx, look.beak, look.gap, gap * 0.7);
    ctx.beginPath();
    ctx.arc(0.18, -0.46, 0.46, 0, TAU);
    ctx.fillStyle = look.body;
    ctx.fill();
    drawEye(ctx, look, 0.3, -0.5, asleep, look.body);
  } else {
    drawEye(ctx, look, -0.33, -0.42, asleep, look.body);
    drawEye(ctx, look, 0.33, -0.42, asleep, look.body);
    ctx.fillStyle = look.beak;
    ctx.beginPath();
    ctx.moveTo(-0.17, -0.32);
    ctx.quadraticCurveTo(0, -0.42, 0.17, -0.32);
    ctx.lineTo(0, -0.02);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

/** Leaving the wire with both wings up. */
function drawFlying(ctx: Ctx, look: Feathers) {
  const gap = 0.2;
  const wing = (tipX: number, tipY: number, root: number) => {
    ctx.beginPath();
    ctx.moveTo(root - 0.5, -0.1);
    ctx.bezierCurveTo(root - 0.72, -0.8, tipX - 0.5, tipY + 0.55, tipX, tipY);
    ctx.quadraticCurveTo(tipX + 0.16, tipY + 0.52, tipX + 0.1, tipY + 0.7);
    ctx.quadraticCurveTo(tipX + 0.42, tipY + 0.66, tipX + 0.34, tipY + 1.0);
    ctx.quadraticCurveTo(root + 0.72, -0.72, root + 0.42, 0.02);
    ctx.closePath();
  };
  ctx.rotate(-0.42);
  ctx.beginPath();
  ctx.moveTo(-0.6, 0.12);
  ctx.lineTo(-1.72, 0.16);
  ctx.lineTo(-1.5, 0.42);
  ctx.lineTo(-1.68, 0.66);
  ctx.lineTo(-0.5, 0.5);
  ctx.closePath();
  cutOut(ctx, look.wing, look.gap, gap);
  wing(0.62, -1.72, 0.3);
  cutOut(ctx, look.wing, look.gap, gap);
  ctx.strokeStyle = look.beak;
  ctx.lineWidth = 0.1;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-0.18, 0.66);
  ctx.lineTo(-0.52, 1.0);
  ctx.moveTo(0.1, 0.68);
  ctx.lineTo(-0.2, 1.06);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(0.94, -0.18);
  ctx.lineTo(1.5, 0.06);
  ctx.lineTo(0.94, 0.24);
  ctx.closePath();
  cutOut(ctx, look.beak, look.gap, gap);
  const outline = () => {
    ctx.beginPath();
    ctx.moveTo(1.1, 0);
    ctx.bezierCurveTo(1.1, 0.42, 0.62, 0.76, 0, 0.74);
    ctx.bezierCurveTo(-0.5, 0.72, -0.86, 0.5, -0.98, 0.26);
    ctx.bezierCurveTo(-0.7, -0.12, -0.2, -0.24, 0.24, -0.4);
    ctx.bezierCurveTo(0.66, -0.56, 1.1, -0.42, 1.1, 0);
    ctx.closePath();
  };
  outline();
  cutOut(ctx, look.body, look.gap, gap);
  ctx.save();
  outline();
  ctx.clip();
  ctx.fillStyle = look.belly;
  ctx.beginPath();
  ctx.ellipse(0.4, 0.72, 0.9, 0.42, -0.2, 0, TAU);
  ctx.fill();
  ctx.restore();
  wing(-0.5, -1.62, 0.0);
  cutOut(ctx, look.wing, look.gap, gap * 0.8);
  drawEye(ctx, look, 0.68, -0.08, false, look.body);
}

function drawBird(ctx: Ctx, look: Feathers, pose: Pose, shape: Shape, singing: boolean, lean: number) {
  if (pose === 'flying') {
    ctx.translate(0.1, -0.7);
    drawFlying(ctx, look);
  } else if (pose === 'hanging') {
    ctx.translate(0, 2.2);
    ctx.scale(1, -1);
    drawFront(ctx, look, false, 0, false);
  } else if (pose === 'side') {
    drawSide(ctx, look, shape, false, singing);
  } else {
    drawFront(ctx, look, pose === 'asleep', lean, pose === 'back');
  }
}

/** Tiny silhouette for the line in the distance. */
function drawFarBird(ctx: Ctx, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(0, 0, 1, 0, TAU);
  ctx.moveTo(1.35, -0.75);
  ctx.arc(0.65, -0.75, 0.68, 0, TAU);
  ctx.moveTo(-0.5, 0.1);
  ctx.lineTo(-1.9, 1.2);
  ctx.lineTo(-0.3, 0.95);
  ctx.moveTo(1.2, -1.0);
  ctx.lineTo(1.85, -0.68);
  ctx.lineTo(1.2, -0.45);
  ctx.fill();
}

// scheme-mode: semantic — bg sky, the strongest foreground for wires and poles, all foregrounds for birds
export const birdsOnWires: PatternGenerator = {
  name: 'birds-on-wires',
  displayName: 'Birds on Wires',
  description:
    'Plump little birds gather on sagging overhead wires like notes on a stave: singing, dozing, cuddling in pairs, hanging upside down and taking off beside a wooden pole. Sparrows, city sky.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const wireCount = getParam(options, paramDefs, 'wireCount');
    const birdSize = getParam(options, paramDefs, 'birdSize');
    const crowding = getParam(options, paramDefs, 'crowding');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    const unit = Math.min(width, height) / granularity;
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.4);
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const bright = pool.filter((color) => color !== ink);
    const coats = bright.length > 1 ? bright : pool;
    const beakColor = nearestHue(pool, 36);

    // Big flat clouds give the sky some depth.
    const cloudColor = lerpColor(bg, nearestHue(pool, 210), 0.16);
    const clouds = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.06,
      tiers: [{ radius: 0.3, jitter: 0.25, fill: 0.62 }, { radius: 0.13, jitter: 0.3, fill: 0.4 }],
    });
    ctx.fillStyle = cloudColor;
    for (const { x, y, r, rand: random } of clouds) {
      const lumps = 3 + Math.floor(random() * 2);
      const base = y + r * 0.3;
      ctx.beginPath();
      for (let i = 0; i < lumps; i++) {
        const lump = r * (0.3 + random() * 0.14) * (i === 0 || i === lumps - 1 ? 0.8 : 1.3);
        const at = x + ((i + 0.5) / lumps - 0.5) * r * 1.6;
        ctx.moveTo(at + lump, base - r * 0.1);
        ctx.arc(at, base - r * 0.1, lump, 0, Math.PI, true);
        ctx.closePath();
      }
      ctx.fill();
      ctx.beginPath();
      ctx.roundRect(x - r * 1.1, base - r * 0.2, r * 2.2, r * 0.2, r * 0.1);
      ctx.fill();
    }

    const phase = place(0);
    const shiftX = phase();
    const shiftY = phase();
    const period = LINE_GAP + WIRE_GAP * wireCount;
    const poleX = (k: number) => (k + shiftX - 0.5) * SPAN;
    /** Height at which wire `wire` of line `line` is tied to pole `k`. */
    const tie = (line: number, k: number, wire: number) =>
      (line + shiftY - 0.5) * period + (place(1, line, k)() - 0.5) * 0.12 + (wire - (wireCount - 1) / 2) * WIRE_GAP;
    const wireY = (line: number, wire: number, x: number) => {
      const k = Math.floor(x / SPAN - shiftX + 0.5);
      const u = (x - poleX(k)) / SPAN;
      const sag = 0.075 + place(2, line, k, wire)() * 0.03;
      return tie(line, k, wire) * (1 - u) + tie(line, k + 1, wire) * u + sag * 4 * u * (1 - u);
    };
    /** A thin pair of wires in the distance, in the open space below each line. */
    const farY = (line: number, wire: number, x: number) => {
      const slope = (place(5, line)() - 0.5) * 0.07;
      return (line + shiftY) * period + 0.045 + slope * x + Math.sin(x * 3.1 + line * 2.4) * 0.02 + wire * 0.034;
    };
    /** Slow noise along a line: it picks the wire that a run of birds sits on. */
    const wander = (line: number, kind: number, at: number) => {
      const i = Math.floor(at);
      const t = at - i;
      const ease = t * t * (3 - 2 * t);
      return place(3, line, kind, i)() * (1 - ease) + place(3, line, kind, i + 1)() * ease;
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const firstPole = Math.floor(-reachX / SPAN - shiftX) - 1;
    const lastPole = Math.ceil(reachX / SPAN - shiftX) + 2;
    const firstLine = Math.floor((-reachY - 0.3) / period - shiftY) - 1;
    const lastLine = Math.ceil((reachY + 0.4) / period - shiftY) + 1;

    const thread = lerpColor(ink, bg, 0.55);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let line = firstLine; line <= lastLine; line++) {
      ctx.strokeStyle = thread;
      ctx.lineWidth = 0.0038;
      for (const wire of [0, 1]) {
        ctx.beginPath();
        for (let i = 0; i <= 60; i++) {
          const x = (i / 30 - 1) * (reachX + 0.1);
          ctx.lineTo(x, farY(line, wire, x));
        }
        ctx.stroke();
      }
      const step = 0.052;
      for (let i = Math.floor(-reachX / step) - 1; i <= Math.ceil(reachX / step) + 1; i++) {
        const random = place(6, line, i);
        const [wirePick, colorPick, face] = [random(), random(), random()];
        if (wander(line, 7, i / 4) > 0.2 + crowding * 0.4) continue;
        const wire = wirePick < 0.5 ? 0 : 1;
        ctx.save();
        ctx.translate(i * step, farY(line, wire, i * step) - 0.013);
        ctx.scale(face < 0.5 ? 0.0135 : -0.0135, 0.0135);
        drawFarBird(ctx, lerpColor(coats[Math.floor(colorPick * coats.length)], bg, 0.35));
        ctx.restore();
      }
    }

    // Poles run through the whole picture, like the bar lines of a score.
    const wood = coats.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    for (let k = firstPole; k <= lastPole; k++) {
      const x = poleX(k);
      if (Math.abs(x) > reachX + 0.4) continue;
      ctx.fillStyle = bg;
      ctx.fillRect(x - 0.034, -reachY - 0.1, 0.068, reachY * 2 + 0.2);
      ctx.fillStyle = wood;
      ctx.fillRect(x - 0.025, -reachY - 0.1, 0.05, reachY * 2 + 0.2);
      for (let line = firstLine; line <= lastLine; line++) {
        const top = tie(line, k, 0) - 0.115;
        ctx.beginPath();
        ctx.moveTo(x - 0.15, top + 0.015);
        ctx.lineTo(x, top + 0.1);
        ctx.lineTo(x + 0.15, top + 0.015);
        ctx.strokeStyle = wood;
        ctx.lineWidth = 0.012;
        ctx.lineJoin = 'round';
        ctx.stroke();
        ctx.beginPath();
        ctx.roundRect(x - 0.2, top - 0.015, 0.4, 0.034, 0.006);
        cutOut(ctx, wood, bg, 0.012);
        for (const at of [-0.165, -0.085, 0.085, 0.165]) {
          ctx.beginPath();
          ctx.roundRect(x + at - 0.014, top - 0.058, 0.028, 0.046, 0.01);
          cutOut(ctx, ink, bg, 0.01);
        }
        for (let wire = 0; wire < wireCount; wire++) {
          ctx.beginPath();
          ctx.roundRect(x - 0.036, tie(line, k, wire) - 0.013, 0.072, 0.026, 0.008);
          cutOut(ctx, ink, bg, 0.01);
        }
      }
    }

    ctx.strokeStyle = ink;
    ctx.lineWidth = 0.0068;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let line = firstLine; line <= lastLine; line++) {
      for (let wire = 0; wire < wireCount; wire++) {
        ctx.beginPath();
        for (let k = firstPole; k < lastPole; k++) {
          for (let i = 0; i <= 24; i++) {
            const x = poleX(k) + (Math.min(i, 23.999) / 24) * SPAN;
            if (x < -reachX - 0.1 || x > reachX + 0.1) continue;
            ctx.lineTo(x, wireY(line, wire, x));
          }
        }
        ctx.stroke();
      }
    }

    const slot = SLOT * birdSize;
    const first = Math.floor((-reachX - 0.3) / slot);
    const last = Math.ceil((reachX + 0.3) / slot);
    /** The wire on which one of the two voices of a line has a bird at place `i`, or -1. */
    const seatAt = (line: number, voice: number, i: number): number => {
      const nearPole = Math.abs(wrapToPole(i * slot)) < 0.06 + slot * 0.42;
      const busy = wander(line, voice * 3, i / 2.6) * 0.75 + wander(line, voice * 3 + 1, i * 1.7) * 0.25;
      // One bird in every few places always stays, so no line is ever left empty.
      const regular = (((i + voice * 3 + line * 2) % 6) + 6) % 6 === 0;
      if (nearPole || (!regular && busy > 0.34 + crowding * 0.46)) return -1;
      const own = Math.min(wireCount - 1, Math.floor(wander(line, 2, i / 2.7 + 40) * wireCount));
      if (voice === 0) return own;
      // The other voice keeps a free wire between itself and the first one.
      const free = Array.from({ length: wireCount }, (_, wire) => wire).filter((wire) => Math.abs(wire - own) > 1);
      return free[Math.min(free.length - 1, Math.floor(wander(line, 5, i / 2.7 + 80) * free.length))] ?? -1;
    };
    const wrapToPole = (x: number) => x - poleX(Math.round(x / SPAN - shiftX + 0.5));

    for (let line = firstLine; line <= lastLine; line++) {
      for (let voice = 0; voice < 2; voice++) {
        let pairedWith = first - 2;
        for (let i = first - (first & 1); i <= last; i++) {
          const seat = seatAt(line, voice, i);
          if (seat < 0 || pairedWith === i - 1) continue;
          const random = place(4, line, i, voice);
          const [sizePick, posePick, shapePick, facePick, singPick, pairPick] = Array.from({ length: 6 }, random);
          const paired = (i & 1) === 0 && pairPick < 0.34 && seatAt(line, voice, i + 1) === seat;
          if (paired) pairedWith = i;
          const pose: Pose =
            posePick < 0.5 ? 'side' : posePick < 0.68 ? 'front' : posePick < 0.8 ? 'asleep' : posePick < 0.88 ? 'back' : posePick < 0.945 ? 'hanging' : 'flying';
          const shape: Shape = shapePick < 0.5 ? 'sparrow' : shapePick < 0.75 ? 'pigeon' : 'wagtail';
          const r = 0.06 * birdSize * (paired ? 1 : 0.82 + sizePick * sizePick * 0.45);
          const middle = (i + 0.5) * slot;
          const birds = paired
            ? [{ x: middle - r * 0.86, lean: 0.17, pose: posePick < 0.5 ? 'front' : 'asleep' }, { x: middle + r * 0.86, lean: -0.17, pose: shapePick < 0.5 ? 'front' : 'asleep' }]
            : [{ x: i * slot, lean: 0, pose }];
          for (const bird of birds) {
            const [colorPick, bellyPick, wingPick] = [random(), random(), random()];
            const body = coats[Math.floor(colorPick * coats.length)];
            const others = pool.filter((color) => color !== body);
            const pick = (value: number) => others[Math.floor(value * others.length)] ?? lerpColor(body, bg, 0.5);
            const look: Feathers = {
              body,
              belly: contrastingColor(body, [bellyPick < 0.45 ? lerpColor(body, bg, 0.72) : pick(bellyPick), lerpColor(body, bg, 0.6)], 1.35),
              wing: contrastingColor(body, [pick(wingPick), pick(bellyPick), lerpColor(body, bg, 0.4)], 1.3),
              beak: contrastingColor(bg, [beakColor === body ? pick(singPick) : beakColor, ink], 1.4),
              line: ink,
              gap: bg,
            };
            ctx.save();
            ctx.translate(bird.x, wireY(line, seat, bird.x) - r * 1.1);
            ctx.scale(paired || facePick < 0.5 ? r : -r, r);
            drawBird(ctx, look, bird.pose as Pose, shape, singPick < 0.3, bird.lean);
            ctx.restore();
          }
          if (paired && singPick < 0.6) {
            ctx.save();
            ctx.translate(middle, wireY(line, seat, middle) - r * 3.05);
            ctx.scale(r * 0.42, r * 0.42);
            ctx.beginPath();
            ctx.moveTo(0, 0.9);
            ctx.bezierCurveTo(-1.5, -0.1, -0.9, -1.2, 0, -0.45);
            ctx.bezierCurveTo(0.9, -1.2, 1.5, -0.1, 0, 0.9);
            cutOut(ctx, nearestHue(pool, 355), bg, 0.4);
            ctx.restore();
          }
        }
      }
    }
    ctx.restore();
  },
};
