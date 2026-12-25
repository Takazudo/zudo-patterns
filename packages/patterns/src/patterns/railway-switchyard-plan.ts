import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  getStaticParamKeys,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'trackCount',
    label: 'Track Count',
    type: 'slider',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 6,
  },
  {
    key: 'turnoutDensity',
    label: 'Turnout Density',
    type: 'slider',
    min: 0.2,
    max: 1,
    step: 0.05,
    defaultValue: 0.65,
  },
  {
    key: 'sleeperPitch',
    label: 'Sleeper Pitch',
    type: 'slider',
    min: 0.65,
    max: 2.2,
    step: 0.05,
    defaultValue: 1,
  },
  {
    key: 'curvature',
    label: 'Turnout Curvature',
    type: 'slider',
    min: 0.35,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.85,
  },
  {
    key: 'lineWeight',
    label: 'Line Weight',
    type: 'slider',
    min: 0.6,
    max: 2.2,
    step: 0.1,
    defaultValue: 1,
  },
  granularityParam({ min: 0.5, max: 3, step: 0.1 }),
];

export interface SwitchyardPoint {
  x: number;
  y: number;
}

export type SwitchyardRouteKind = 'main' | 'ladder' | 'siding' | 'crossover';

export interface SwitchyardRoute {
  kind: SwitchyardRouteKind;
  points: SwitchyardPoint[];
  sleeperPhase: number;
}

export interface SwitchyardTurnout {
  point: SwitchyardPoint;
  frog: SwitchyardPoint;
}

export interface SwitchyardBuffer {
  point: SwitchyardPoint;
  tangent: SwitchyardPoint;
}

export interface SwitchyardControls {
  trackCount: number;
  turnoutDensity: number;
  sleeperPitch: number;
  curvature: number;
  lineWeight: number;
  granularity: number;
}

export interface SwitchyardPlan {
  routes: SwitchyardRoute[];
  turnouts: SwitchyardTurnout[];
  buffers: SwitchyardBuffer[];
  gauge: number;
  trackYs: number[];
}

export interface SwitchyardSceneMetrics {
  sceneWidth: number;
  sceneHeight: number;
  minDim: number;
  xLeft: number;
  xRight: number;
  usableWidth: number;
  usableHeight: number;
}

export interface RailPair {
  left: SwitchyardPoint[];
  right: SwitchyardPoint[];
}

const MAX_TRACKS = 9;
const MAX_EXTRA_CROSSOVERS = MAX_TRACKS - 1;
const CURVE_STEPS = 24;
const MAX_SLEEPERS_PER_ROUTE = 180;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Resolve the centered logical yard frame at homogeneous 1/granularity scale. */
export function getSwitchyardSceneMetrics(
  width: number,
  height: number,
  granularity: number,
): SwitchyardSceneMetrics {
  // The renderer's MUL compensation may pass `base * scale` above the UI max.
  const safeGranularity = Number.isFinite(granularity) && granularity > 0 ? granularity : 1;
  const sceneWidth = width / safeGranularity;
  const sceneHeight = height / safeGranularity;
  const minDim = Math.min(sceneWidth, sceneHeight);
  const sceneLeft = width / 2 - sceneWidth / 2;
  const marginX = Math.max(5, sceneWidth * 0.055);
  const marginY = Math.max(5, sceneHeight * 0.09);
  return {
    sceneWidth,
    sceneHeight,
    minDim,
    xLeft: sceneLeft + marginX,
    xRight: sceneLeft + sceneWidth - marginX,
    usableWidth: Math.max(1, sceneWidth - marginX * 2),
    usableHeight: Math.max(1, sceneHeight - marginY * 2),
  };
}

function cubicPoint(
  p0: SwitchyardPoint,
  p1: SwitchyardPoint,
  p2: SwitchyardPoint,
  p3: SwitchyardPoint,
  t: number,
): SwitchyardPoint {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return {
    x: p0.x * a + p1.x * b + p2.x * c + p3.x * d,
    y: p0.y * a + p1.y * b + p2.y * c + p3.y * d,
  };
}

function sampleCubic(
  p0: SwitchyardPoint,
  p1: SwitchyardPoint,
  p2: SwitchyardPoint,
  p3: SwitchyardPoint,
): SwitchyardPoint[] {
  return Array.from(
    { length: CURVE_STEPS + 1 },
    (_, i) => cubicPoint(p0, p1, p2, p3, i / CURVE_STEPS),
  );
}

/**
 * Offset a complete route centerline into two continuously separated rails.
 * Averaged adjacent tangents prevent the pair from pinching to one line at a
 * sampled curve join. Exported for focused paired-rail assertions.
 */
export function offsetRailPair(points: SwitchyardPoint[], gauge: number): RailPair {
  const left: SwitchyardPoint[] = [];
  const right: SwitchyardPoint[] = [];
  const halfGauge = gauge / 2;
  for (let i = 0; i < points.length; i++) {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const length = Math.hypot(dx, dy) || 1;
    const nx = -dy / length;
    const ny = dx / length;
    left.push({ x: points[i].x + nx * halfGauge, y: points[i].y + ny * halfGauge });
    right.push({ x: points[i].x - nx * halfGauge, y: points[i].y - ny * halfGauge });
  }
  return { left, right };
}

function routeTangent(points: SwitchyardPoint[], atEnd: boolean): SwitchyardPoint {
  const a = atEnd ? points[points.length - 2] : points[0];
  const b = atEnd ? points[points.length - 1] : points[1];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy) || 1;
  return { x: dx / length, y: dy / length };
}

/**
 * Construct a bounded railway yard rather than a general graph: one main line,
 * one rising ladder lead, horizontal sidings branching from that ladder, then a
 * capped number of systematic adjacent-track crossovers.
 */
export function buildSwitchyardPlan(
  width: number,
  height: number,
  rand: () => number,
  controls: SwitchyardControls,
): SwitchyardPlan {
  // Fill the complete fixed pool before any control-dependent route count.
  const randomPool = Array.from({ length: 64 }, () => rand());
  const trackCount = clamp(Math.round(controls.trackCount), 3, MAX_TRACKS);
  const density = clamp(controls.turnoutDensity, 0.2, 1);
  const curvature = clamp(controls.curvature, 0.35, 1.5);
  const {
    minDim,
    xLeft,
    xRight,
    usableWidth,
    usableHeight,
  } = getSwitchyardSceneMetrics(width, height, controls.granularity);
  const preferredSpacing = minDim * (0.078 + 0.006 * Math.min(trackCount, 6));
  const spacing = Math.max(3.8, Math.min(usableHeight / Math.max(1, trackCount - 1), preferredSpacing));
  const span = spacing * (trackCount - 1);
  const topY = height / 2 - span / 2;
  const mainY = height / 2 + span / 2;
  const trackYs = Array.from({ length: trackCount }, (_, i) => mainY - i * spacing);
  const ladderStartX = xLeft + usableWidth * (0.07 + (randomPool[0] - 0.5) * 0.012);
  const ladderSpan = usableWidth * (0.29 - density * 0.09);
  const gauge = Math.max(
    2,
    Math.min(spacing * 0.38, minDim * 0.014),
  );

  const routes: SwitchyardRoute[] = [];
  const turnouts: SwitchyardTurnout[] = [];
  const buffers: SwitchyardBuffer[] = [];
  let phaseIndex = 0;
  const addRoute = (kind: SwitchyardRouteKind, points: SwitchyardPoint[]): void => {
    routes.push({ kind, points, sleeperPhase: randomPool[phaseIndex % randomPool.length] });
    phaseIndex++;
  };

  // Main paired route, kept continuous through the whole yard.
  addRoute('main', [{ x: xLeft, y: mainY }, { x: xRight, y: mainY }]);

  // Cubic ladder lead. Its y controls are exact thirds, so t=i/(N-1)
  // intersects each intended track lane deterministically.
  const l0 = { x: ladderStartX, y: mainY };
  const l1 = {
    x: ladderStartX + ladderSpan * (0.23 + curvature * 0.045),
    y: mainY - span / 3,
  };
  const l2 = {
    x: ladderStartX + ladderSpan * (0.7 - curvature * 0.025),
    y: mainY - (span * 2) / 3,
  };
  const l3 = { x: ladderStartX + ladderSpan, y: topY };
  const ladder = sampleCubic(l0, l1, l2, l3);
  addRoute('ladder', ladder);
  turnouts.push({ point: l0, frog: ladder[4] });

  // Each siding begins along the paired ladder before curving to horizontal.
  // This is a turnout ladder, not arbitrary point-to-point graph wiring.
  for (let i = 1; i < trackCount; i++) {
    const t = i / (trackCount - 1);
    const start = cubicPoint(l0, l1, l2, l3, t);
    const tAhead = Math.min(1, t + 0.025);
    const ahead = cubicPoint(l0, l1, l2, l3, tAhead);
    const tangentLength = Math.hypot(ahead.x - start.x, ahead.y - start.y) || 1;
    const tx = (ahead.x - start.x) / tangentLength;
    const ty = (ahead.y - start.y) / tangentLength;
    const run = Math.min(
      usableWidth * 0.17,
      Math.max(spacing * (1.35 + curvature * 0.55), usableWidth * 0.085),
    );
    const endCurve = {
      x: Math.min(xRight - usableWidth * 0.26, start.x + run),
      y: trackYs[i],
    };
    const c1 = {
      x: start.x + tx * run * 0.27,
      y: start.y + ty * run * 0.27,
    };
    const c2 = {
      x: endCurve.x - run * (0.36 + curvature * 0.06),
      y: endCurve.y,
    };
    const curve = sampleCubic(start, c1, c2, endCurve);
    const stagger = randomPool[16 + i] * usableWidth * 0.035;
    const terminal = {
      x: Math.max(endCurve.x + 4, xRight - stagger),
      y: trackYs[i],
    };
    const points = [...curve, terminal];
    addRoute('siding', points);
    turnouts.push({ point: start, frog: curve[5] });
    buffers.push({ point: terminal, tangent: routeTangent(points, true) });
  }

  // A bounded set of orderly adjacent-track crossovers makes turnout density a
  // real structural control while retaining the legible yard-plan grammar.
  const crossoverCount = Math.min(
    MAX_EXTRA_CROSSOVERS,
    Math.floor((trackCount - 1) * density),
  );
  for (let i = 0; i < crossoverCount; i++) {
    const lowerIndex = i % (trackCount - 1);
    const x0 = xLeft + usableWidth * (0.51 + (i / Math.max(1, crossoverCount)) * 0.29);
    const run = Math.min(usableWidth * 0.105, spacing * (1.6 + curvature * 0.75));
    const x1 = Math.min(xRight - usableWidth * 0.055, x0 + run);
    const p0 = { x: x0, y: trackYs[lowerIndex] };
    const p3 = { x: x1, y: trackYs[lowerIndex + 1] };
    const bow = clamp(0.28 + curvature * 0.12, 0.3, 0.48);
    const p1 = { x: x0 + run * bow, y: p0.y };
    const p2 = { x: x1 - run * bow, y: p3.y };
    const crossover = sampleCubic(p0, p1, p2, p3);
    addRoute('crossover', crossover);
    turnouts.push({ point: p0, frog: crossover[5] });
    turnouts.push({ point: p3, frog: crossover[crossover.length - 6] });
  }

  return { routes, turnouts, buffers, gauge, trackYs };
}

function strokePolyline(ctx: CanvasRenderingContext2D, points: SwitchyardPoint[]): void {
  if (points.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
  ctx.stroke();
}

function pointOnRoute(
  points: SwitchyardPoint[],
  distance: number,
): { point: SwitchyardPoint; tangent: SwitchyardPoint } {
  let remaining = distance;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (remaining <= length || i === points.length - 1) {
      const t = length > 0 ? clamp(remaining / length, 0, 1) : 0;
      return {
        point: { x: a.x + dx * t, y: a.y + dy * t },
        tangent: { x: length > 0 ? dx / length : 1, y: length > 0 ? dy / length : 0 },
      };
    }
    remaining -= length;
  }
  return { point: points[points.length - 1], tangent: routeTangent(points, true) };
}

function routeLength(points: SwitchyardPoint[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  return total;
}

/**
 * A bounded railway switchyard plan whose paired rails remain continuous along
 * curved ladder turnouts and crossovers, with transverse sleepers, switch
 * blades/frogs, long parallel sidings, and terminal buffer stops.
 */
// scheme-mode: semantic — bg plan with sleeper/frog and paired-rail inks from the fg pool
export const railwaySwitchyardPlan: PatternGenerator = {
  name: 'railway-switchyard-plan',
  displayName: 'Railway Switchyard Plan',
  description:
    'A bounded yard drawing of paired rails, sleepers, curved ladder turnouts and frogs, parallel sidings, crossovers, and terminal buffers',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;

    const controls: SwitchyardControls = {
      trackCount: getParam(options, paramDefs, 'trackCount'),
      turnoutDensity: getParam(options, paramDefs, 'turnoutDensity'),
      sleeperPitch: getParam(options, paramDefs, 'sleeperPitch'),
      curvature: getParam(options, paramDefs, 'curvature'),
      lineWeight: getParam(options, paramDefs, 'lineWeight'),
      granularity: getParam(options, paramDefs, 'granularity'),
    };
    const plan = buildSwitchyardPlan(width, height, rand, controls);
    const { minDim } = getSwitchyardSceneMetrics(width, height, controls.granularity);
    const sleeperInk = fgColors[0];
    const railInk = fgColors[1 % fgColors.length];
    const railWidth = Math.max(0.9, (minDim / 340) * controls.lineWeight);
    const sleeperWidth = Math.max(0.5, railWidth * 0.55);
    const pitch = Math.max(
      3,
      plan.gauge * 2.15 * controls.sleeperPitch,
    );

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Sleepers are drawn route-by-route underneath the rails. Counts are capped
    // independently of viewport size and every sleeper crosses the full gauge.
    ctx.strokeStyle = withAlpha(sleeperInk, 0.48);
    ctx.lineWidth = sleeperWidth;
    for (const route of plan.routes) {
      const length = routeLength(route.points);
      const count = Math.min(MAX_SLEEPERS_PER_ROUTE, Math.max(2, Math.floor(length / pitch)));
      for (let i = 0; i < count; i++) {
        const d = ((i + 0.2 + route.sleeperPhase * 0.6) / count) * length;
        const sample = pointOnRoute(route.points, d);
        const nx = -sample.tangent.y;
        const ny = sample.tangent.x;
        const half = plan.gauge * 0.92;
        ctx.beginPath();
        ctx.moveTo(sample.point.x - nx * half, sample.point.y - ny * half);
        ctx.lineTo(sample.point.x + nx * half, sample.point.y + ny * half);
        ctx.stroke();
      }
    }

    // Every route centerline becomes two offset rails. Main/siding weight is
    // slightly stronger than the ladder/crossover pair but geometry stays paired.
    for (const route of plan.routes) {
      const pair = offsetRailPair(route.points, plan.gauge);
      ctx.strokeStyle = railInk;
      ctx.lineWidth = railWidth * (route.kind === 'main' || route.kind === 'siding' ? 1.12 : 0.92);
      strokePolyline(ctx, pair.left);
      strokePolyline(ctx, pair.right);
    }

    // Switch blades taper toward the branch and each frog receives a compact X.
    // A background halo keeps these mechanical marks recognizable over sleepers.
    for (const turnout of plan.turnouts) {
      const dx = turnout.frog.x - turnout.point.x;
      const dy = turnout.frog.y - turnout.point.y;
      const length = Math.hypot(dx, dy) || 1;
      const tx = dx / length;
      const ty = dy / length;
      const nx = -ty;
      const ny = tx;
      const frogSize = Math.max(1.8, plan.gauge * 0.72);

      ctx.beginPath();
      ctx.arc(turnout.frog.x, turnout.frog.y, frogSize * 0.85, 0, Math.PI * 2);
      ctx.fillStyle = bg;
      ctx.fill();

      ctx.strokeStyle = sleeperInk;
      ctx.lineWidth = railWidth * 0.8;
      ctx.beginPath();
      ctx.moveTo(turnout.point.x + nx * plan.gauge * 0.36, turnout.point.y + ny * plan.gauge * 0.36);
      ctx.lineTo(turnout.frog.x + nx * plan.gauge * 0.12, turnout.frog.y + ny * plan.gauge * 0.12);
      ctx.moveTo(turnout.point.x - nx * plan.gauge * 0.36, turnout.point.y - ny * plan.gauge * 0.36);
      ctx.lineTo(turnout.frog.x - nx * plan.gauge * 0.12, turnout.frog.y - ny * plan.gauge * 0.12);
      ctx.stroke();

      // Filled point pin: the compact solid mark distinguishes the switch toe
      // from an arbitrary graph junction and keeps the secondary ink present
      // even when all strokes fall between device pixels.
      ctx.beginPath();
      ctx.arc(turnout.point.x, turnout.point.y, Math.max(1.2, plan.gauge * 0.16), 0, Math.PI * 2);
      ctx.fillStyle = sleeperInk;
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(turnout.frog.x - tx * frogSize - nx * frogSize * 0.55, turnout.frog.y - ty * frogSize - ny * frogSize * 0.55);
      ctx.lineTo(turnout.frog.x + tx * frogSize + nx * frogSize * 0.55, turnout.frog.y + ty * frogSize + ny * frogSize * 0.55);
      ctx.moveTo(turnout.frog.x - tx * frogSize + nx * frogSize * 0.55, turnout.frog.y - ty * frogSize + ny * frogSize * 0.55);
      ctx.lineTo(turnout.frog.x + tx * frogSize - nx * frogSize * 0.55, turnout.frog.y + ty * frogSize - ny * frogSize * 0.55);
      ctx.stroke();
    }

    // Terminal buffer beams and paired stop posts close every siding.
    ctx.strokeStyle = sleeperInk;
    ctx.lineWidth = Math.max(1, railWidth * 1.35);
    for (const buffer of plan.buffers) {
      const nx = -buffer.tangent.y;
      const ny = buffer.tangent.x;
      const half = plan.gauge * 1.15;
      const back = plan.gauge * 0.65;
      ctx.beginPath();
      ctx.moveTo(buffer.point.x - nx * half, buffer.point.y - ny * half);
      ctx.lineTo(buffer.point.x + nx * half, buffer.point.y + ny * half);
      ctx.moveTo(
        buffer.point.x - buffer.tangent.x * back - nx * plan.gauge * 0.5,
        buffer.point.y - buffer.tangent.y * back - ny * plan.gauge * 0.5,
      );
      ctx.lineTo(buffer.point.x - nx * plan.gauge * 0.5, buffer.point.y - ny * plan.gauge * 0.5);
      ctx.moveTo(
        buffer.point.x - buffer.tangent.x * back + nx * plan.gauge * 0.5,
        buffer.point.y - buffer.tangent.y * back + ny * plan.gauge * 0.5,
      );
      ctx.lineTo(buffer.point.x + nx * plan.gauge * 0.5, buffer.point.y + ny * plan.gauge * 0.5);
      ctx.stroke();
    }
  },
};
