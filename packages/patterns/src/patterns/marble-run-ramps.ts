import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, type Point, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'rampLength', label: 'Ramp Length', min: 0.75, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'partMix', label: 'Special Parts', min: 0.4, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'marbles', label: 'Marbles', min: 0.5, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Ramp = 'plain' | 'bumps' | 'steps' | 'loop';
type Turn = 'drop' | 'bell' | 'funnel' | 'wheel';

/** Everything in a lane is measured in marbles-and-ramps units; a lane has its own scale. */
const TRACK = 0.042;
const MARBLE = 0.041;
/** Height a marble loses on each kind of ramp, and in the turn after it. */
const RAMP_DROP: Record<Ramp, number> = { plain: 0.1, bumps: 0.12, steps: 0.16, loop: 0.3 };
const TURN_DROP: Record<Turn, number> = { drop: 0.135, bell: 0.15, funnel: 0.225, wheel: 0.375 };
/** How far the next ramp reaches out to catch the marble. */
const CATCH: Record<Turn, number> = { drop: 0.125, bell: 0.125, funnel: 0.13, wheel: 0.14 };
const WHEEL = 0.128;

/** Speed marks behind a marble: where they start across its width, and how long they are. */
const ROLL_STREAKS = [[-0.7, 0.05], [-0.1, 0.075]] as const;
const DROP_STREAKS = [[-0.62, 0.045], [0, 0.075], [0.62, 0.045]] as const;

interface Level {
  y: number;
  /** 1 rolls to the right, -1 to the left. */
  dir: 1 | -1;
  ramp: Ramp;
  turn: Turn;
  /** The turn that delivers marbles to this ramp. */
  from: Turn;
  random: () => Rand;
}

interface Colors {
  bg: string;
  ink: string;
  strut: string;
  pool: string[];
}

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];

/** The line a marble follows, always written as if it rolled to the right. */
function rampPath(ramp: Ramp, from: number, to: number): Point[] {
  const drop = RAMP_DROP[ramp];
  const points: Point[] = [];
  // A curled-up end catches the marble.
  for (let i = 0; i <= 8; i++) {
    const angle = Math.PI - (i / 8) * (Math.PI / 2 - 0.12);
    points.push({ x: from + 0.055 + Math.cos(angle) * 0.055, y: -0.055 + Math.sin(angle) * 0.055 });
  }
  const start = points[points.length - 1];
  const run = to - start.x;
  if (ramp === 'plain') {
    for (let i = 1; i <= 20; i++) {
      const t = i / 20;
      points.push({ x: start.x + run * t, y: start.y + (drop - start.y) * (t * 0.75 + 0.25 * (1 - (1 - t) ** 2)) });
    }
  } else if (ramp === 'bumps') {
    const waves = Math.max(2, Math.round(run / 0.17));
    for (let i = 1; i <= waves * 14; i++) {
      const t = i / (waves * 14);
      points.push({ x: start.x + run * t, y: start.y + (drop - start.y) * t - (1 - Math.cos(t * waves * TAU)) * 0.017 });
    }
  } else if (ramp === 'steps') {
    const steps = Math.max(3, Math.round(run / 0.1));
    for (let i = 0; i < steps; i++) {
      const x = start.x + (run * (i + 1)) / steps;
      const y = start.y + ((drop - start.y) * i) / (steps - 1);
      points.push({ x, y });
      if (i < steps - 1) points.push({ x, y: start.y + ((drop - start.y) * (i + 1)) / (steps - 1) });
    }
  } else {
    const r = drop * 0.4;
    const enter = start.x + run * 0.5;
    const base = drop - 0.012;
    for (let i = 1; i <= 16; i++) {
      const t = i / 16;
      points.push({ x: start.x + (enter - start.x) * t, y: start.y + (base - start.y) * (1 - Math.cos(t * Math.PI)) * 0.5 });
    }
    for (let i = 1; i <= 40; i++) {
      const t = i / 40;
      const angle = t * TAU;
      points.push({ x: enter + Math.sin(angle) * r * (0.96 - 0.12 * Math.cos(angle)) + t * 0.075, y: base - (1 - Math.cos(angle)) * r });
    }
    const exit = points[points.length - 1];
    for (let i = 1; i <= 8; i++) points.push({ x: exit.x + ((to - exit.x) * i) / 8, y: base + (0.012 * i) / 8 });
  }
  return points;
}

/** The place and heading at a share of the path's length. */
function along(points: readonly Point[], share: number) {
  const lengths = [0];
  for (let i = 1; i < points.length; i++) lengths.push(lengths[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  const target = share * lengths[lengths.length - 1];
  let i = 1;
  while (i < points.length - 1 && lengths[i] < target) i++;
  const [a, b] = [points[i - 1], points[i]];
  const span = lengths[i] - lengths[i - 1] || 1;
  const t = (target - lengths[i - 1]) / span;
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, tx: (b.x - a.x) / span, ty: (b.y - a.y) / span };
}

function trace(ctx: Ctx, points: readonly Point[], from = 0, to = points.length - 1) {
  ctx.beginPath();
  for (let i = from; i <= to; i++) ctx.lineTo(points[i].x, points[i].y);
}

function strokeTrack(ctx: Ctx, points: readonly Point[], ramp: Ramp, color: string, trim: string, gap: string, striped: boolean) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const pass = (from: number, to: number) => {
    trace(ctx, points, from, to);
    ctx.strokeStyle = gap;
    ctx.lineWidth = TRACK * 1.55;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = TRACK;
    ctx.stroke();
    ctx.strokeStyle = trim;
    ctx.lineWidth = TRACK * 0.24;
    if (striped) ctx.setLineDash([TRACK * 0.05, TRACK * 0.8]);
    trace(ctx, points, from, to);
    ctx.stroke();
    ctx.setLineDash([]);
  };
  if (ramp === 'loop') {
    // The way out passes in front of the way in.
    pass(0, 30);
    pass(28, points.length - 1);
  } else {
    pass(0, points.length - 1);
  }
}

function drawMarble(ctx: Ctx, x: number, y: number, r: number, color: string, swirl: string, gap: string, roll: number) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.strokeStyle = gap;
  ctx.lineWidth = r * 0.34;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.save();
  ctx.translate(x, y);
  ctx.save();
  ctx.rotate(roll * TAU);
  ctx.fillStyle = swirl;
  ctx.beginPath();
  ctx.moveTo(-r * 0.75, r * 0.1);
  ctx.bezierCurveTo(-r * 0.2, -r * 0.75, r * 0.25, r * 0.5, r * 0.78, -r * 0.12);
  ctx.bezierCurveTo(r * 0.35, r * 0.95, -r * 0.25, -r * 0.1, -r * 0.75, r * 0.1);
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = gap;
  ctx.beginPath();
  ctx.ellipse(-r * 0.38, -r * 0.42, r * 0.2, r * 0.13, -0.7, 0, TAU);
  ctx.fill();
  ctx.restore();
}

/** A wheel of cups that turns outwards. `riders` are drawn into cups on the way down. */
function drawWheel(ctx: Ctx, turn: number, color: string, cups: string, lip: string, gap: string, riders: (cup: number, x: number, y: number) => void) {
  const count = 8;
  ctx.lineCap = 'round';
  for (const [ring, tone] of [[0.034, gap], [0.018, color]] as const) {
    ctx.strokeStyle = tone;
    ctx.lineWidth = ring;
    ctx.beginPath();
    ctx.arc(0, 0, WHEEL * 0.66, 0, TAU);
    for (let i = 0; i < count; i++) {
      const angle = ((i + turn) / count) * TAU;
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(angle) * WHEEL * 0.66, Math.sin(angle) * WHEEL * 0.66);
    }
    ctx.stroke();
  }
  for (let i = 0; i < count; i++) {
    const angle = ((i + turn) / count) * TAU;
    riders(i, Math.cos(angle) * WHEEL * 0.92 + Math.sin(angle) * WHEEL * 0.24, Math.sin(angle) * WHEEL * 0.92 - Math.cos(angle) * WHEEL * 0.24);
    ctx.save();
    ctx.rotate(angle);
    ctx.translate(WHEEL * 0.92, 0);
    ctx.beginPath();
    ctx.moveTo(-WHEEL * 0.27, -WHEEL * 0.2);
    ctx.lineTo(WHEEL * 0.27, -WHEEL * 0.2);
    ctx.bezierCurveTo(WHEEL * 0.27, WHEEL * 0.32, -WHEEL * 0.27, WHEEL * 0.32, -WHEEL * 0.27, -WHEEL * 0.2);
    ctx.closePath();
    ctx.strokeStyle = gap;
    ctx.lineWidth = 0.014;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.fillStyle = cups;
    ctx.fill();
    ctx.strokeStyle = lip;
    ctx.lineWidth = 0.01;
    ctx.beginPath();
    ctx.moveTo(-WHEEL * 0.22, -WHEEL * 0.1);
    ctx.lineTo(WHEEL * 0.22, -WHEEL * 0.1);
    ctx.stroke();
    ctx.restore();
  }
  ctx.fillStyle = cups;
  ctx.beginPath();
  ctx.arc(0, 0, WHEEL * 0.25, 0, TAU);
  ctx.strokeStyle = gap;
  ctx.lineWidth = 0.014;
  ctx.stroke();
  ctx.fill();
  ctx.fillStyle = gap;
  ctx.beginPath();
  ctx.arc(0, 0, WHEEL * 0.1, 0, TAU);
  ctx.fill();
}

function drawFunnel(ctx: Ctx, x: number, y: number, color: string, trim: string, gap: string) {
  ctx.save();
  ctx.translate(x, y);
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(-0.115, 0);
  ctx.bezierCurveTo(-0.1, 0.075, -0.035, 0.07, -0.03, 0.105);
  ctx.lineTo(-0.03, 0.14);
  ctx.lineTo(0.03, 0.14);
  ctx.lineTo(0.03, 0.105);
  ctx.bezierCurveTo(0.035, 0.07, 0.1, 0.075, 0.115, 0);
  ctx.closePath();
  ctx.strokeStyle = gap;
  ctx.lineWidth = 0.02;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.fillStyle = trim;
  for (let i = -3; i <= 3; i += 2) {
    ctx.beginPath();
    ctx.moveTo(i * 0.033 - 0.014, -0.01);
    ctx.lineTo(i * 0.033 + 0.014, -0.01);
    ctx.lineTo(i * 0.009, 0.1);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
  ctx.beginPath();
  ctx.roundRect(-0.13, -0.013, 0.26, 0.024, 0.012);
  ctx.strokeStyle = gap;
  ctx.lineWidth = 0.012;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

function drawBell(ctx: Ctx, x: number, y: number, swing: number, color: string, trim: string, gap: string, ink: string) {
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = ink;
  ctx.lineWidth = 0.01;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(0, -0.018);
  ctx.lineTo(0, 0.01);
  ctx.stroke();
  ctx.rotate(swing);
  ctx.fillStyle = ink;
  ctx.beginPath();
  ctx.arc(-swing * 0.03, 0.092, 0.013, 0, TAU);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-0.058, 0.082);
  ctx.bezierCurveTo(-0.034, 0.06, -0.044, 0.004, 0, 0.002);
  ctx.bezierCurveTo(0.044, 0.004, 0.034, 0.06, 0.058, 0.082);
  ctx.closePath();
  ctx.strokeStyle = gap;
  ctx.lineWidth = 0.016;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = trim;
  ctx.lineWidth = 0.008;
  ctx.beginPath();
  ctx.moveTo(-0.036, 0.06);
  ctx.lineTo(0.036, 0.06);
  ctx.stroke();
  // Ringing.
  ctx.strokeStyle = ink;
  ctx.lineWidth = 0.007;
  ctx.beginPath();
  for (const side of [-1, 1]) {
    for (const reach of [0.076, 0.096]) {
      const mid = side > 0 ? 0 : Math.PI;
      ctx.moveTo(Math.cos(mid - 0.42) * reach, 0.045 + Math.sin(mid - 0.42) * reach);
      ctx.arc(0, 0.045, reach, mid - 0.42, mid + 0.42);
    }
  }
  ctx.stroke();
  ctx.restore();
}

// scheme-mode: semantic — bg gaps and highlights, faded ink for struts, foreground colours for parts and marbles
export const marbleRunRamps: PatternGenerator = {
  name: 'marble-run-ramps',
  displayName: 'Marble Run Ramps',
  description:
    'A toy marble run seen from the side: bright marbles roll down sloping ramps, steps and loops, through funnels and bucket wheels and past ringing bells. Playroom, chain reaction, kids.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const rampLength = getParam(options, paramDefs, 'rampLength');
    const partMix = getParam(options, paramDefs, 'partMix');
    const marbles = getParam(options, paramDefs, 'marbles');
    const granularity = getParam(options, paramDefs, 'granularity');

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const colors: Colors = { bg, ink, strut: lerpColor(bg, ink, 0.2), pool };
    const places = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;

    const laneShape = (lane: number) => {
      const random = places(lane, 0, 0);
      const scale = pick([1.12, 0.78, 0.94], random());
      return { scale, half: (0.21 + random() * 0.07) * rampLength, start: random() };
    };

    const drawLane = (lane: number, x0: number, scale: number, half: number, start: number) => {
      const reach = reachY / scale + 0.45;
      const describe = (i: number) => {
        const random = places(lane, i, 1);
        const [rampRoll, rampKind, turnRoll, turnKind] = [random(), random(), random(), random()];
        const ramp: Ramp = rampRoll < partMix ? pick(['loop', 'steps', 'bumps', 'loop'] as const, rampKind) : 'plain';
        const turn: Turn = turnRoll < partMix ? pick(['wheel', 'funnel', 'bell', 'funnel'] as const, turnKind) : 'drop';
        return { ramp, turn };
      };
      const dirOf = (i: number): 1 | -1 => (((i + (start < 0.5 ? 1 : 0)) % 2) + 2) % 2 ? -1 : 1;
      const levels: Level[] = [];
      const add = (i: number, y: number) => {
        const own = describe(i);
        levels.push({ y, dir: dirOf(i), ...own, from: describe(i - 1).turn, random: () => places(lane, i, 2) });
        return RAMP_DROP[own.ramp] + TURN_DROP[own.turn];
      };
      const y0 = (start - 0.5) * 0.4;
      for (let i = 0, y = y0; y < reach && i < 4000; i++) y += add(i, y);
      for (let i = -1, y = y0; y > -reach - 0.3 && i > -4000; i--) {
        const own = describe(i);
        y -= RAMP_DROP[own.ramp] + TURN_DROP[own.turn];
        add(i, y);
      }
      levels.sort((a, b) => a.y - b.y);

      ctx.save();
      ctx.translate(x0, 0);
      ctx.scale(scale, scale);

      // Two posts and their braces carry the whole lane.
      const post = half * 0.66;
      ctx.fillStyle = lerpColor(bg, pick(pool, start), 0.16);
      ctx.fillRect(-post, -reach - 0.1, post * 2, reach * 2 + 0.2);
      ctx.strokeStyle = colors.strut;
      ctx.lineCap = 'butt';
      ctx.lineWidth = 0.02;
      ctx.beginPath();
      for (const x of [-post, post]) {
        ctx.moveTo(x, -reach - 0.1);
        ctx.lineTo(x, reach + 0.1);
      }
      ctx.stroke();
      ctx.lineWidth = 0.011;
      ctx.beginPath();
      const brace = Math.max(0.24, post * 1.5);
      for (let i = Math.floor((-reach - 0.1) / brace); i * brace < reach + 0.1; i++) {
        const lean = i % 2 ? 1 : -1;
        ctx.moveTo(-post * lean, i * brace);
        ctx.lineTo(post * lean, (i + 1) * brace);
      }
      ctx.stroke();

      const queue: (() => void)[] = [];
      let previous = '';
      for (const level of levels) {
        const random = level.random();
        const [colorRoll, turnColorRoll, stripeRoll, wheelRoll] = [random(), random(), random(), random()];
        const color = pick(pool.length > 1 ? withoutColor(pool, previous) : pool, colorRoll);
        previous = color;
        const others = withoutColor(pool, color);
        const second = pick(others, turnColorRoll);
        const trim = contrastingColor(color, [bg, ...others], 1.8);
        const { dir, ramp, turn, from } = level;
        const world = (x: number, y: number): Point => ({ x: x * dir, y: level.y + y });
        const path = rampPath(ramp, -half - CATCH[from], half);
        const shown = path.map((p) => world(p.x, p.y));
        const endY = RAMP_DROP[ramp];
        const streaks: (() => void)[] = [];

        const marble = (x: number, y: number, tx: number, ty: number, fast: boolean) => {
          const [show, tone, spin] = [random(), random(), random()];
          if (show >= marbles) return;
          const at = world(x, y);
          const ball = pick(others, tone);
          const swirl = contrastingColor(ball, [bg, ...withoutColor(pool, ball)], 1.6);
          queue.push(() => drawMarble(ctx, at.x, at.y, MARBLE, ball, swirl, bg, spin));
          if (!fast) return;
          streaks.push(() => {
            ctx.strokeStyle = ball;
            ctx.lineWidth = 0.0095;
            ctx.lineCap = 'round';
            ctx.beginPath();
            for (const [across, length] of (ty > 0.99 ? DROP_STREAKS : ROLL_STREAKS)) {
              const sx = at.x - (tx * MARBLE * 1.6 + ty * across * MARBLE) * dir;
              const sy = at.y - ty * MARBLE * 1.6 + tx * across * MARBLE;
              ctx.moveTo(sx, sy);
              ctx.lineTo(sx - tx * dir * length, sy - ty * length);
            }
            ctx.stroke();
          });
        };
        const rolling = (share: number) => {
          const p = along(path, share);
          const lift = TRACK / 2 + MARBLE;
          if (ramp === 'steps') marble(p.x, p.y - lift, 0.92, 0.38, false);
          else marble(p.x + p.ty * lift, p.y - p.tx * lift, p.tx, p.ty, ramp !== 'loop' || share < 0.3);
        };

        const fallX = half + MARBLE * 1.55;
        const arm = (y: number, x: number, bend: number) => {
          const [a, b] = [world(post, y + bend), world(x, y)];
          ctx.strokeStyle = colors.strut;
          ctx.lineWidth = 0.016;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        };
        const slots = ramp === 'loop' ? [0.2, 0.5, 0.94] : ramp === 'plain' ? [0.38, 0.74] : [0.32, 0.62, 0.92];
        slots.forEach((slot) => rolling(slot + (random() - 0.5) * 0.1));
        if (turn === 'wheel') {
          const cx = fallX - WHEEL * 0.12;
          const cy = endY + 0.05 + WHEEL * 1.02;
          arm(cy, cx, 0.09);
          const hub = world(cx, cy);
          const rim = contrastingColor(bg, [ink], 1);
          const lip = contrastingColor(second, [bg, color], 1.7);
          ctx.save();
          ctx.translate(hub.x, hub.y);
          ctx.scale(dir, 1);
          const riders = [random(), random(), random()];
          const tones = [random(), random(), random()];
          drawWheel(ctx, wheelRoll - 0.5, rim, second, lip, bg, (cup, x, y) => {
            // Cups 7, 0 and 1 are the ones on their way down.
            const slot = [7, 0, 1].indexOf(cup);
            if (slot < 0 || riders[slot] >= marbles + 0.1) return;
            const ball = pick(withoutColor(pool, second), tones[slot]);
            drawMarble(ctx, x, y, MARBLE * 0.92, ball, contrastingColor(ball, [bg, ...others], 1.6), bg, tones[slot]);
          });
          ctx.restore();
        } else if (turn === 'funnel') {
          marble(fallX, endY + 0.024, 0, 1, true);
          arm(endY + 0.06, fallX, 0.05);
          const at = world(fallX, endY + 0.05);
          const funnelTrim = contrastingColor(second, [bg, color], 1.7);
          queue.push(() => drawFunnel(ctx, at.x, at.y, second, funnelTrim, bg));
        } else if (turn === 'bell') {
          arm(endY - 0.105, fallX + 0.045, 0.05);
          const at = world(fallX + 0.045, endY - 0.075);
          const bellTrim = contrastingColor(second, [bg, ink], 1.8);
          queue.push(() => drawBell(ctx, at.x, at.y, 0.16 * dir, second, bellTrim, bg, ink));
        } else {
          marble(fallX, endY + 0.04, 0, 1, true);
        }
        for (const draw of streaks) draw();
        strokeTrack(ctx, shown, ramp, color, trim, bg, stripeRoll < 0.5);
        // Bolts where the track meets its posts.
        ctx.fillStyle = trim;
        for (const x of [-post, post]) {
          const near = path.reduce((best, p) => (Math.abs(p.x - x) < Math.abs(best.x - x) && p.y > -0.02 ? p : best), path[path.length - 1]);
          const bolt = world(x, near.y);
          if (ramp === 'plain') {
            ctx.beginPath();
            ctx.arc(bolt.x, bolt.y, TRACK * 0.34, 0, TAU);
            ctx.fill();
          }
        }
      }
      for (const draw of queue) draw();
      ctx.restore();
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const side = ({ scale, half }: { scale: number; half: number }) => (half + 0.2) * scale;
    const middle = laneShape(0);
    const x0 = (places(0, 0, 4)() - 0.5) * 0.5;
    drawLane(0, x0, middle.scale, middle.half, middle.start);
    for (const direction of [1, -1]) {
      let x = x0 + direction * side(middle);
      for (let i = 1; Math.abs(x) < reachX + 0.05 && i < 2000; i++) {
        const lane = laneShape(direction * i);
        x += direction * side(lane);
        drawLane(direction * i, x, lane.scale, lane.half, lane.start);
        x += direction * side(lane);
      }
    }
    ctx.restore();
  },
};
