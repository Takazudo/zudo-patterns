import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  darken,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TAU = Math.PI * 2;

/**
 * These caps are the whole workload envelope. The contour is analytic: there
 * is no convergence test whose duration can depend on a lucky seed.
 */
const MAX_CORES = 3;
const MAX_PRIMARY_FINGERS = 8;
const MAX_BRANCH_DEPTH = 3;
const MAX_TOTAL_LOBES = MAX_PRIMARY_FINGERS * (2 ** (MAX_BRANCH_DEPTH + 1) - 1);
const MAX_CONTOUR_SAMPLES = 480;
const MAX_STRATA = 10;
const RANDOM_POOL_SIZE = 2048;
const ROUGHNESS_HARMONICS = 6;

interface FingerLobe {
  angle: number;
  width: number;
  amplitude: number;
  depth: number;
  activation: number;
}

interface Point {
  x: number;
  y: number;
}

interface ChannelFinger {
  start: Point;
  control1: Point;
  control2: Point;
  end: Point;
  width: number;
  depth: number;
}

interface ContourOptions {
  cx: number;
  cy: number;
  outerRadius: number;
  level: number;
  lobes: readonly FingerLobe[];
  roughness: number;
  roughPhases: readonly number[];
  roughWeights: readonly number[];
  sampleCount: number;
}

const paramDefs: ParamDef[] = [
  {
    key: 'coreCount',
    label: 'Injection Cores',
    type: 'slider',
    min: 1,
    max: MAX_CORES,
    step: 1,
    defaultValue: 1,
  },
  {
    key: 'fingerCount',
    label: 'Primary Fingers',
    type: 'slider',
    min: 4,
    max: MAX_PRIMARY_FINGERS,
    step: 1,
    defaultValue: 6,
  },
  {
    key: 'branchDepth',
    label: 'Tip Split Depth',
    type: 'slider',
    min: 1,
    max: MAX_BRANCH_DEPTH,
    step: 1,
    defaultValue: 2,
  },
  {
    key: 'tipWidth',
    label: 'Finger Tip Width',
    type: 'slider',
    min: 0.35,
    max: 0.85,
    step: 0.05,
    defaultValue: 0.6,
  },
  {
    key: 'roughness',
    label: 'Interface Roughness',
    type: 'slider',
    min: 0,
    max: 0.35,
    step: 0.01,
    defaultValue: 0.12,
  },
  granularityParam({ label: 'Interface Granularity' }),
];

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function wrapAngle(angle: number): number {
  let wrapped = angle % TAU;
  if (wrapped <= -Math.PI) wrapped += TAU;
  if (wrapped > Math.PI) wrapped -= TAU;
  return wrapped;
}

function compactLobe(distance: number, width: number): number {
  const u = Math.abs(distance) / Math.max(width, 1e-6);
  if (u >= 1) return 0;
  const shoulder = 1 - u * u;
  // A squared compact-support bump gives a broad base and a rounded tip. It is
  // deliberately not a Gaussian tail: neighbouring primary fingers retain a
  // visible displaced-fluid saddle between them.
  return shoulder * shoulder;
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = Math.max(0, Math.min(1, (value - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Build a breadth-first binary tip tree with a closed-form upper bound. */
function buildFingerTree(
  requestedFingerCount: number,
  requestedBranchDepth: number,
  tipWidth: number,
  randomValues: ArrayLike<number>,
  randomOffset = 0,
): FingerLobe[] {
  const fingerCount = clampInt(requestedFingerCount, 1, MAX_PRIMARY_FINGERS);
  const branchDepth = clampInt(requestedBranchDepth, 0, MAX_BRANCH_DEPTH);
  const widthControl = Math.max(0.35, Math.min(0.85, tipWidth));
  const spacing = TAU / fingerCount;
  let ri = randomOffset;
  const next = (): number => {
    const value = randomValues[ri % randomValues.length] ?? 0.5;
    ri += 1;
    return value;
  };

  const lobes: FingerLobe[] = [];
  let frontier: FingerLobe[] = [];
  const rotation = next() * TAU;

  for (let i = 0; i < fingerCount && lobes.length < MAX_TOTAL_LOBES; i++) {
    const angleJitter = (next() - 0.5) * spacing * 0.48;
    const widthJitter = (next() - 0.5) * spacing * 0.12;
    const reachJitter = (next() - 0.5) * 0.32;
    const root: FingerLobe = {
      angle: rotation + i * spacing + angleJitter,
      width: spacing * (0.32 + widthControl * 0.22) + widthJitter,
      amplitude: 0.39 + reachJitter,
      depth: 0,
      activation: 0,
    };
    lobes.push(root);
    frontier.push(root);
  }

  for (let depth = 1; depth <= branchDepth && lobes.length < MAX_TOTAL_LOBES; depth++) {
    const nextFrontier: FingerLobe[] = [];
    for (const parent of frontier) {
      for (const side of [-1, 1]) {
        // Consume the same three pre-sampled values for every possible child.
        // No rand() call lives in this branch; varying branchDepth cannot shift
        // any later rendering randomness.
        const splitJitter = (next() - 0.5) * parent.width * 0.13;
        const widthJitter = (next() - 0.5) * 0.05;
        const reachJitter = (next() - 0.5) * 0.06;
        if (lobes.length >= MAX_TOTAL_LOBES) break;

        const child: FingerLobe = {
          angle:
            parent.angle +
            side * parent.width * (0.38 + widthControl * 0.08) +
            splitJitter,
          width: parent.width * (0.5 + widthControl * 0.11 + widthJitter),
          amplitude: parent.amplitude * (0.7 + reachJitter),
          depth,
          // Children emerge only in the advancing half of the interface. The
          // hierarchy therefore reads as one finger splitting at its tip, not
          // as unrelated narrow spikes running all the way back to the core.
          activation: 0.62 + (depth / (branchDepth + 1)) * 0.23,
        };
        lobes.push(child);
        nextFrontier.push(child);
      }
    }
    frontier = nextFrontier;
  }

  return lobes;
}

function sampleContour(options: ContourOptions): Point[] {
  const {
    cx,
    cy,
    outerRadius,
    level,
    lobes,
    roughness,
    roughPhases,
    roughWeights,
  } = options;
  const sampleCount = clampInt(options.sampleCount, 48, MAX_CONTOUR_SAMPLES);
  const points: Point[] = [];
  let maxDepth = 0;
  for (const lobe of lobes) maxDepth = Math.max(maxDepth, lobe.depth);

  for (let i = 0; i < sampleCount; i++) {
    const angle = (i / sampleCount) * TAU;
    let lobeRadius = 0;
    for (const lobe of lobes) {
      const activation =
        lobe.depth === 0
          ? 0.1 + smoothstep(0.45, 0.75, level) * 0.9
          : smoothstep(lobe.activation, Math.min(0.98, lobe.activation + 0.23), level);
      // Once a lobe has produced children, its own centre retreats at the
      // advancing levels. This creates a saddle between the two children — the
      // unmistakable split-tip cue — instead of piling every descendant onto a
      // single rounded rosette maximum.
      const splitRetreat =
        lobe.depth < maxDepth
          ? smoothstep(0.48 + lobe.depth * 0.14, 0.76 + lobe.depth * 0.1, level)
          : 0;
      lobeRadius +=
        lobe.amplitude *
        (1 - splitRetreat * 0.58) *
        activation *
        compactLobe(wrapAngle(angle - lobe.angle), lobe.width);
    }

    let rough = 0;
    for (let h = 0; h < ROUGHNESS_HARMONICS; h++) {
      const frequency = h + 3;
      rough +=
        Math.sin(angle * frequency + (roughPhases[h] ?? 0)) *
        (roughWeights[h] ?? 0) /
        frequency;
    }

    // The compact fingers ride on an advancing circular front. Child lobes are
    // additive at the parent tip, producing two broad maxima separated by a
    // real saddle. Roughness stays low-amplitude and cannot turn them dendritic.
    const baseRadius = outerRadius * (0.12 + level * 0.18);
    const fingerReach = outerRadius * level * 1.28 * lobeRadius;
    const roughReach = outerRadius * roughness * (0.025 + level * 0.07) * rough;
    const radius = Math.max(
      outerRadius * 0.11,
      Math.min(outerRadius * 1.05, baseRadius + fingerReach + roughReach),
    );
    points.push({ x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius });
  }

  return points;
}

function traceClosedContour(ctx: CanvasRenderingContext2D, points: readonly Point[]): void {
  if (points.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
  ctx.closePath();
}

function traceChannelFinger(ctx: CanvasRenderingContext2D, finger: ChannelFinger): void {
  ctx.beginPath();
  ctx.moveTo(finger.start.x, finger.start.y);
  ctx.bezierCurveTo(
    finger.control1.x,
    finger.control1.y,
    finger.control2.x,
    finger.control2.y,
    finger.end.x,
    finger.end.y,
  );
}

export interface SaffmanChannelFrame {
  sceneMinDim: number;
  cellLeft: number;
  cellRight: number;
  cellTop: number;
  cellBottom: number;
  cellWidth: number;
  cellHeight: number;
}

/**
 * Center-rooted finite Hele-Shaw chamber. Dividing both scene axes by the MUL
 * granularity keeps a 1200px/g3 translated render congruent with a 400px/g1
 * direct render, apart from the expected center translation.
 */
export function getSaffmanChannelFrame(
  width: number,
  height: number,
  granularity: number,
): SaffmanChannelFrame {
  const safeGranularity = Math.max(0.2, granularity);
  const sceneWidth = Math.max(1, width / safeGranularity);
  const sceneHeight = Math.max(1, height / safeGranularity);
  const sceneMinDim = Math.min(sceneWidth, sceneHeight);
  const sceneLeft = (width - sceneWidth) / 2;
  const sceneTop = (height - sceneHeight) / 2;
  const cellInset = Math.max(4, sceneMinDim * 0.045);
  const cellLeft = sceneLeft + cellInset;
  const cellRight = Math.max(cellLeft, sceneLeft + sceneWidth - cellInset);
  const cellTop = sceneTop + cellInset;
  const cellBottom = Math.max(cellTop, sceneTop + sceneHeight - cellInset);
  return {
    sceneMinDim,
    cellLeft,
    cellRight,
    cellTop,
    cellBottom,
    cellWidth: Math.max(1, cellRight - cellLeft),
    cellHeight: Math.max(1, cellBottom - cellTop),
  };
}

/**
 * Narrow test seam for the issue-owned direct-import smoke test. Keeping the
 * analytic geometry observable lets the cap and finite-point invariants be
 * asserted without registering the pattern or coupling tests to pixels.
 */
export const __saffmanTaylorFingeringTestHooks = {
  limits: {
    maxCores: MAX_CORES,
    maxPrimaryFingers: MAX_PRIMARY_FINGERS,
    maxBranchDepth: MAX_BRANCH_DEPTH,
    maxTotalLobes: MAX_TOTAL_LOBES,
    maxContourSamples: MAX_CONTOUR_SAMPLES,
    maxStrata: MAX_STRATA,
  },
  buildFingerTree,
  sampleContour,
  getChannelFrame: getSaffmanChannelFrame,
};

/**
 * Saffman-Taylor Fingering — stratified displaced-fluid fronts pushed out from
 * injection cores, with broad primary fingers whose advancing tips split into
 * a small, explicitly bounded hierarchy.
 */
// scheme-mode: semantic — displaced-fluid bands use bg plus the shuffled fg pool
export const saffmanTaylorFingering: PatternGenerator = {
  name: 'saffman-taylor-fingering',
  displayName: 'Saffman-Taylor Fingering',
  description:
    'Stratified displaced-fluid fronts swell from injection cores into broad viscous fingers whose rounded tips split through a tightly bounded hierarchy.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const coreCount = clampInt(getParam(options, paramDefs, 'coreCount'), 1, MAX_CORES);
    const fingerCount = clampInt(
      getParam(options, paramDefs, 'fingerCount'),
      1,
      MAX_PRIMARY_FINGERS,
    );
    const branchDepth = clampInt(
      getParam(options, paramDefs, 'branchDepth'),
      0,
      MAX_BRANCH_DEPTH,
    );
    const tipWidth = getParam(options, paramDefs, 'tipWidth');
    const roughness = getParam(options, paramDefs, 'roughness');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Fixed-size pool first: core count, branch depth, clipping and viewport
    // geometry cannot alter the rand() draw order.
    const randomValues = new Float64Array(RANDOM_POOL_SIZE);
    for (let i = 0; i < randomValues.length; i++) randomValues[i] = rand();

    const {
      sceneMinDim,
      cellLeft,
      cellRight,
      cellTop,
      cellBottom,
      cellWidth,
      cellHeight,
    } = getSaffmanChannelFrame(width, height, granularity);
    const frontX = cellLeft + cellWidth * 0.27;
    const baseColor = fgColors[0];
    const partnerColor = fgColors[1 % fgColors.length];
    let randomIndex = 0;
    const nextRandom = (): number => {
      const value = randomValues[randomIndex % randomValues.length] ?? 0.5;
      randomIndex += 1;
      return value;
    };

    const portYs = Array.from({ length: coreCount }, (_unused, core) =>
      cellTop + ((core + 1) / (coreCount + 1)) * cellHeight,
    );
    const rootWidth = Math.max(
      sceneMinDim * 0.025,
      (cellHeight / fingerCount) * (0.58 + tipWidth * 0.42),
    );
    const fingers: ChannelFinger[] = [];
    let frontier: ChannelFinger[] = [];

    for (let finger = 0; finger < fingerCount; finger++) {
      const evenY = cellTop + ((finger + 0.5) / fingerCount) * cellHeight;
      const portY = portYs[finger % coreCount];
      const yJitter = (nextRandom() - 0.5) * rootWidth * (0.35 + roughness * 1.5);
      const startY = clamp(
        evenY * 0.72 + portY * 0.28 + yJitter,
        cellTop + rootWidth,
        cellBottom - rootWidth,
      );
      const reach = cellWidth * (0.27 + nextRandom() * 0.2);
      const endX = Math.min(cellRight - rootWidth * 0.72, frontX + reach);
      const endY = clamp(
        startY + (nextRandom() - 0.5) * rootWidth * (0.7 + roughness * 2.2),
        cellTop + rootWidth * 0.6,
        cellBottom - rootWidth * 0.6,
      );
      const root: ChannelFinger = {
        start: { x: frontX - rootWidth * 0.22, y: startY },
        control1: {
          x: frontX + reach * 0.28,
          y: startY + (nextRandom() - 0.5) * rootWidth * roughness * 2,
        },
        control2: {
          x: frontX + reach * 0.7,
          y: endY + (nextRandom() - 0.5) * rootWidth * roughness * 2,
        },
        end: { x: endX, y: endY },
        width: rootWidth * (0.9 + nextRandom() * 0.18),
        depth: 0,
      };
      fingers.push(root);
      frontier.push(root);
    }

    for (let depth = 1; depth <= branchDepth; depth++) {
      const nextFrontier: ChannelFinger[] = [];
      for (const parent of frontier) {
        for (const side of [-1, 1]) {
          const widthScale = 0.56 + nextRandom() * 0.1;
          const childWidth = Math.max(sceneMinDim * 0.012, parent.width * widthScale);
          const available = cellRight - childWidth * 0.55 - parent.end.x;
          if (available <= childWidth * 0.35) {
            // Consume the same geometry values even when the cell edge clips a
            // branch, preserving a fixed random pool walk across viewports.
            nextRandom();
            nextRandom();
            nextRandom();
            continue;
          }
          const advance = Math.min(
            available,
            cellWidth * (0.09 + nextRandom() * 0.065) * (1 - (depth - 1) * 0.08),
          );
          const split = parent.width * (0.52 + nextRandom() * 0.62);
          const endY = clamp(
            parent.end.y + side * split + (nextRandom() - 0.5) * childWidth * roughness,
            cellTop + childWidth * 0.55,
            cellBottom - childWidth * 0.55,
          );
          const child: ChannelFinger = {
            start: { x: parent.end.x - parent.width * 0.12, y: parent.end.y },
            control1: {
              x: parent.end.x + advance * 0.28,
              y: parent.end.y + side * split * 0.28,
            },
            control2: {
              x: parent.end.x + advance * 0.72,
              y: endY - side * childWidth * 0.18,
            },
            end: { x: parent.end.x + advance, y: endY },
            width: childWidth,
            depth,
          };
          fingers.push(child);
          nextFrontier.push(child);
        }
      }
      frontier = nextFrontier;
    }

    const fluidGradient = ctx.createLinearGradient(cellLeft, 0, cellRight, 0);
    fluidGradient.addColorStop(0, lerpColor(bg, partnerColor, 0.42));
    fluidGradient.addColorStop(0.55, lerpColor(bg, baseColor, 0.72));
    fluidGradient.addColorStop(1, lerpColor(bg, baseColor, 0.9));

    ctx.save();
    ctx.beginPath();
    ctx.rect(cellLeft, cellTop, cellWidth, cellHeight);
    ctx.clip();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Outline every broad path first, then fill the whole set. Overlaps erase
    // internal seams and form one connected low-viscosity body rather than a
    // bundle of decorative tubes.
    for (const finger of fingers) {
      traceChannelFinger(ctx, finger);
      ctx.strokeStyle = darken(baseColor, 0.42);
      ctx.lineWidth = finger.width + Math.max(1, sceneMinDim * 0.008);
      ctx.stroke();
    }
    for (const finger of fingers) {
      traceChannelFinger(ctx, finger);
      ctx.strokeStyle = fluidGradient;
      ctx.lineWidth = finger.width;
      ctx.stroke();
    }

    // The upstream reservoir and its slightly unstable active front unite all
    // roots. Successive faint fronts behind it are time-history evidence, not
    // nested ornamental loops.
    const interfaceSamples = 24;
    const interfacePoints: Point[] = [];
    for (let sample = 0; sample <= interfaceSamples; sample++) {
      const y = cellTop + (sample / interfaceSamples) * cellHeight;
      const wave =
        Math.sin(sample * 1.37 + randomValues[900] * TAU) * cellWidth * (0.006 + roughness * 0.012) +
        (randomValues[920 + sample] - 0.5) * cellWidth * roughness * 0.012;
      interfacePoints.push({ x: frontX + wave, y });
    }
    ctx.beginPath();
    ctx.moveTo(cellLeft, cellTop);
    ctx.lineTo(interfacePoints[0].x, interfacePoints[0].y);
    for (const point of interfacePoints.slice(1)) ctx.lineTo(point.x, point.y);
    ctx.lineTo(cellLeft, cellBottom);
    ctx.closePath();
    ctx.fillStyle = fluidGradient;
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(interfacePoints[0].x, interfacePoints[0].y);
    for (const point of interfacePoints.slice(1)) ctx.lineTo(point.x, point.y);
    ctx.strokeStyle = darken(baseColor, 0.36);
    ctx.lineWidth = Math.max(0.8, sceneMinDim * 0.004);
    ctx.stroke();

    for (let history = 1; history <= 3; history++) {
      ctx.beginPath();
      const offset = cellWidth * (0.035 + history * 0.042);
      for (let sample = 0; sample <= interfaceSamples; sample++) {
        const point = interfacePoints[sample];
        const x = point.x - offset * (0.78 + 0.22 * Math.sin(sample * 0.73 + history));
        if (sample === 0) ctx.moveTo(x, point.y);
        else ctx.lineTo(x, point.y);
      }
      ctx.save();
      ctx.globalAlpha = 0.18 + history * 0.06;
      ctx.strokeStyle = lighten(partnerColor, 0.2);
      ctx.lineWidth = Math.max(0.45, sceneMinDim * 0.0014);
      ctx.stroke();
      ctx.restore();
    }

    // Explicit inlet ports and short feed lines provide an unambiguous cause
    // for the advancing front without adding text or generic arrow symbols.
    const portX = cellLeft + cellWidth * 0.055;
    const portRadius = Math.max(
      2.4,
      Math.min(rootWidth * 0.2, sceneMinDim * 0.026),
    );
    for (const portY of portYs) {
      ctx.beginPath();
      ctx.moveTo(portX + portRadius, portY);
      ctx.lineTo(frontX - cellWidth * 0.035, portY);
      ctx.strokeStyle = darken(partnerColor, 0.5);
      ctx.lineWidth = Math.max(0.7, portRadius * 0.42);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(portX, portY, portRadius, 0, TAU);
      ctx.fillStyle = darken(partnerColor, 0.68);
      ctx.fill();
      ctx.strokeStyle = lighten(baseColor, 0.3);
      ctx.lineWidth = Math.max(0.6, portRadius * 0.18);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(portX, portY, portRadius * 0.35, 0, TAU);
      ctx.fillStyle = lighten(baseColor, 0.42);
      ctx.fill();
    }
    ctx.restore();

    // The bounded chamber and corner fasteners complete the physical cell cue.
    const boltRadius = Math.max(1.2, sceneMinDim * 0.009);
    ctx.save();
    ctx.globalAlpha = 0.42;
    ctx.strokeStyle = darken(fgColors[0], 0.5);
    ctx.lineWidth = Math.max(0.65, sceneMinDim * 0.0018);
    ctx.strokeRect(cellLeft, cellTop, cellWidth, cellHeight);
    for (const [boltX, boltY] of [
      [cellLeft, cellTop],
      [cellRight, cellTop],
      [cellRight, cellBottom],
      [cellLeft, cellBottom],
    ] as const) {
      ctx.beginPath();
      ctx.arc(boltX, boltY, boltRadius, 0, TAU);
      ctx.stroke();
    }
    ctx.restore();
  },
};
