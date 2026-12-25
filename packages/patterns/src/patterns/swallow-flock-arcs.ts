import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  createRandom,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'flockSize', label: 'Flock Size', min: 0.9, max: 1.6, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'arcBend', label: 'Arc Bend', min: 0, max: 1.6, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'birdSize', label: 'Bird Size', min: 0.9, max: 1.5, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 1 }),
];

/** Distance between two flight lines, as a share of the short side. */
const ARC_SPACING = 0.56;
/** Half the length of one full swoop. */
const SWOOP = 1.15;
const TAU = Math.PI * 2;

interface Swallow {
  x: number;
  y: number;
  size: number;
  heading: number;
  /** -1 to 1: which wing is lifted towards the viewer. */
  bank: number;
  sweep: number;
  tail: number;
  fromBelow: boolean;
  far: boolean;
  color: string;
  accent: string;
}

/** Fork-tailed bird seen from above or below, flying towards +x. */
function drawSwallow(ctx: CanvasRenderingContext2D, bird: Swallow, bg: string): void {
  const { size, bank, sweep, tail } = bird;
  ctx.save();
  ctx.translate(bird.x, bird.y);
  ctx.rotate(bird.heading);
  ctx.scale(size, size);

  const wing = (side: 1 | -1) => {
    const lift = side * bank;
    const span = side * (1 + lift * 0.34);
    const tip = -0.3 - sweep * 0.55 + lift * 0.3;
    return { span, tip };
  };
  const right = wing(1);
  const left = wing(-1);

  ctx.beginPath();
  ctx.moveTo(0.74, 0);
  ctx.quadraticCurveTo(0.62, 0.05, 0.56, 0.1);
  ctx.quadraticCurveTo(0.46, 0.17, 0.32, 0.15);
  ctx.bezierCurveTo(0.42, 0.42 * right.span, 0.3, 0.74 * right.span, right.tip, 1.42 * right.span);
  ctx.bezierCurveTo(right.tip + 0.2, 0.95 * right.span, 0.02, 0.62 * right.span, -0.1, 0.17);
  ctx.quadraticCurveTo(-0.3, 0.13, -0.46, 0.09);
  ctx.quadraticCurveTo(-0.8, 0.12 + tail * 0.1, -1.32, 0.16 + tail * 0.36);
  ctx.quadraticCurveTo(-0.92, 0.05 + tail * 0.1, -0.7, 0);
  ctx.quadraticCurveTo(-0.92, -0.05 - tail * 0.1, -1.32, -0.16 - tail * 0.36);
  ctx.quadraticCurveTo(-0.8, -0.12 - tail * 0.1, -0.46, -0.09);
  ctx.quadraticCurveTo(-0.3, -0.13, -0.1, -0.17);
  ctx.bezierCurveTo(0.02, 0.62 * left.span, left.tip + 0.2, 0.95 * left.span, left.tip, 1.42 * left.span);
  ctx.bezierCurveTo(0.3, 0.74 * left.span, 0.42, 0.42 * left.span, 0.32, -0.15);
  ctx.quadraticCurveTo(0.46, -0.17, 0.56, -0.1);
  ctx.quadraticCurveTo(0.62, -0.05, 0.74, 0);
  ctx.closePath();
  ctx.fillStyle = bird.color;
  ctx.fill();

  if (!bird.far) {
    if (bird.fromBelow) {
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.moveTo(0.36, 0);
      ctx.bezierCurveTo(0.3, 0.13, -0.05, 0.13, -0.5, 0.015);
      ctx.lineTo(-0.5, -0.015);
      ctx.bezierCurveTo(-0.05, -0.13, 0.3, -0.13, 0.36, 0);
      ctx.fill();
      ctx.fillStyle = bird.accent;
      ctx.beginPath();
      ctx.ellipse(0.52, 0, 0.1, 0.075, 0, 0, TAU);
      ctx.fill();
    } else {
      ctx.fillStyle = bird.accent;
      ctx.beginPath();
      ctx.ellipse(-0.38, 0, 0.12, 0.075, 0, 0, TAU);
      ctx.fill();
    }
    // Flight feathers: a few cuts that follow each wing.
    ctx.strokeStyle = bg;
    ctx.lineCap = 'round';
    ctx.lineWidth = 0.028;
    ctx.beginPath();
    for (const { span, tip } of [right, left]) {
      for (const [from, reach] of [[0.36, 0.62], [0.5, 0.82], [0.64, 1.02]]) {
        ctx.moveTo(0.2 - from * 0.16, from * span);
        ctx.quadraticCurveTo(0.08 - from * 0.1, (from + reach) * 0.5 * span, tip * 0.72 * from + 0.05, reach * span);
      }
    }
    ctx.stroke();
  }
  ctx.restore();
}

// scheme-mode: semantic — bg + all fgColors from palette
export const swallowFlockArcs: PatternGenerator = {
  name: 'swallow-flock-arcs',
  displayName: 'Swallow Flock Arcs',
  description:
    'Fork-tailed swallows bank and glide along shared sweeping arcs, large ones close by and small ones far off. Birds in flight, spring sky, migration.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const flockSize = getParam(options, paramDefs, 'flockSize');
    const arcBend = getParam(options, paramDefs, 'arcBend');
    const birdSize = getParam(options, paramDefs, 'birdSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const unit = Math.min(width, height) / granularity;
    const scene = forkRand(rand);
    const seed = Math.floor(rand() * 4294967296);
    const streamAt = (arc: number, slot: number): Rand =>
      createRandom(seed ^ Math.imul(arc + 4099, 73856093) ^ Math.imul(slot + 8209, 19349663));

    const facing = scene() < 0.5 ? 1 : -1;
    const tilt = (scene() - 0.5) * 0.7;
    const lead = scene() * TAU;
    const lineShift = scene() * ARC_SPACING;
    const depthShift = scene() * TAU;

    const amplitude = 0.27 * arcBend;
    const height01 = (arc: number, t: number) =>
      arc * ARC_SPACING + lineShift + amplitude * Math.cos((t / SWOOP) * Math.PI + lead + arc * 0.55);
    const slope = (arc: number, t: number) =>
      (-amplitude * Math.PI * Math.sin((t / SWOOP) * Math.PI + lead + arc * 0.55)) / SWOOP;
    /** 0 is far away, 1 is close. */
    const nearness = (arc: number, t: number) =>
      0.5 + 0.5 * Math.sin(t * 2.3 * facing + depthShift + arc * 2.4);

    const reach = Math.hypot(width, height) / 2 / unit + 0.35;
    const arcs = Math.ceil((reach + amplitude) / ARC_SPACING) + 1;
    const mainColor = fgColors.reduce((best, color) =>
      contrastingColor(bg, [best, color], 21) === color ? color : best,
    );
    const others = fgColors.filter((color) => color !== mainColor);
    const tints = others.length > 0 ? others : fgColors;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(facing * unit, unit);
    ctx.rotate(tilt);

    // Pale slipstreams: wide where the birds are close, thin where they are far.
    const step = 0.05;
    for (let arc = -arcs; arc <= arcs; arc++) {
      const tint = tints[((arc % tints.length) + tints.length) % tints.length];
      for (const [offset, thick, strength] of [[0, 0.115, 0.13], [0.03, 0.035, 0.28]]) {
        ctx.fillStyle = lerpColor(bg, tint, strength);
        ctx.beginPath();
        for (let t = -reach; t <= reach; t += step) {
          ctx.lineTo(t, height01(arc, t) + offset - thick * (0.12 + nearness(arc, t)));
        }
        for (let t = reach; t >= -reach; t -= step) {
          ctx.lineTo(t, height01(arc, t) + offset + thick * (0.12 + nearness(arc, t)));
        }
        ctx.fill();
      }
    }

    const birds: Swallow[] = [];
    const slotLength = 0.3 / flockSize;
    const slots = Math.ceil(reach / slotLength) + 1;
    const place = (candidate: Swallow, clearance: number) => {
      for (const other of birds) {
        const gap = (candidate.size + other.size) * clearance;
        if (Math.abs(candidate.x - other.x) < gap && Math.hypot(candidate.x - other.x, candidate.y - other.y) < gap) return;
      }
      birds.push(candidate);
    };
    const makeBird = (random: Rand, arc: number, t: number, across: number, size: number): Swallow => {
      const angle = Math.atan(slope(arc, t));
      const curve = Math.cos((t / SWOOP) * Math.PI + lead + arc * 0.55);
      const plain = random() < 0.55;
      const color = plain || others.length === 0 ? mainColor : others[Math.floor(random() * others.length)];
      const accents = fgColors.filter((c) => c !== color);
      const start = Math.floor(random() * Math.max(1, accents.length));
      return {
        x: t - Math.sin(angle) * across,
        y: height01(arc, t) + Math.cos(angle) * across,
        size,
        heading: angle + (random() - 0.5) * 0.5,
        bank: Math.max(-1, Math.min(1, -curve * 0.7 * Math.min(1, arcBend) + (random() - 0.5) * 1.1)),
        sweep: random(),
        tail: random(),
        fromBelow: random() < 0.5,
        far: size < 0.034,
        color,
        accent: contrastingColor(color, [...accents.slice(start), ...accents.slice(0, start), bg]),
      };
    };
    for (let arc = -arcs; arc <= arcs; arc++) {
      for (let slot = -slots; slot <= slots; slot++) {
        const random = streamAt(arc, slot);
        const t = (slot + (random() - 0.5) * 0.5) * slotLength;
        const near = nearness(arc, t);
        const size = birdSize * (0.036 + 0.088 * near * near) * (0.88 + random() * 0.24);
        place(makeBird(random, arc, t, (random() - 0.5) * 0.09, size), 1.02);
      }
    }
    // Distant birds fill the sky beside each line.
    for (let arc = -arcs; arc <= arcs; arc++) {
      for (let slot = -slots; slot <= slots; slot++) {
        const random = streamAt(arc + 2000, slot);
        const t = (slot + random()) * slotLength;
        const side = random() < 0.5 ? -1 : 1;
        const size = birdSize * (0.02 + random() * 0.018);
        place(makeBird(random, arc, t, side * (0.13 + random() * 0.13), size), 1.25);
      }
    }
    birds.sort((a, b) => a.size - b.size);
    for (const bird of birds) drawSwallow(ctx, bird, bg);
    ctx.restore();
  },
};
