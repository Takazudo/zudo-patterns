import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  darken,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { centeredGridOrigin, granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const MAX_PAIRS = 2_400;

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'anchorSpacing', label: 'Anchor Spacing', min: 30, max: 82, step: 1, defaultValue: 52 },
  { type: 'slider', key: 'contraction', label: 'Contraction', min: 0.18, max: 0.68, step: 0.01, defaultValue: 0.42 },
  { type: 'slider', key: 'puckerDepth', label: 'Pucker Depth', min: 0.2, max: 1, step: 0.02, defaultValue: 0.68 },
  { type: 'slider', key: 'ridgeBow', label: 'Ridge Bow', min: 0.08, max: 0.46, step: 0.01, defaultValue: 0.25 },
  { type: 'slider', key: 'lightAngle', label: 'Light Angle', min: 0, max: 360, step: 1, defaultValue: 315 },
  granularityParam({ min: 0.5, max: 3, step: 0.05 }),
];

export interface SmockingPoint {
  x: number;
  y: number;
}

export interface SmockingPair {
  id: string;
  row: number;
  column: number;
  anchors: [SmockingPoint, SmockingPoint];
  nodes: [SmockingPoint, SmockingPoint];
  pinch: SmockingPoint;
}

export interface SmockingRidge {
  fromPair: string;
  toPair: string;
  from: SmockingPoint;
  control1: SmockingPoint;
  control2: SmockingPoint;
  to: SmockingPoint;
}

export interface SmockingTopology {
  spacing: number;
  rowStep: number;
  pairs: SmockingPair[];
  ridges: SmockingRidge[];
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}

/**
 * Build the actual smocking graph: staggered anchor pairs contract toward a
 * shared stitch midpoint, and the contracted nodes connect continuously to the
 * two neighboring pairs in the next row. Exported for the focused topology
 * assertions in this batch's direct-import smoke test.
 */
export function buildSmockingTopology(
  width: number,
  height: number,
  requestedSpacing: number,
  contraction: number,
  ridgeBow: number,
): SmockingTopology {
  let spacing = Math.max(8, Math.abs(requestedSpacing));
  const safeWidth = Math.max(1, width);
  const safeHeight = Math.max(1, height);

  // The count cap is independent of viewport size. Increase pitch rather than
  // letting an enormous canvas or tiny requested spacing create unbounded work.
  for (let guard = 0; guard < 8; guard++) {
    const rowStep = spacing * 0.78;
    const estimate = (Math.ceil(safeWidth / (2 * spacing)) + 6) * (Math.ceil(safeHeight / rowStep) + 6);
    if (estimate <= MAX_PAIRS) break;
    spacing *= Math.sqrt(estimate / MAX_PAIRS) * 1.03;
  }

  const rowStep = spacing * 0.78;
  const pairPitch = spacing * 2;
  const { ox } = centeredGridOrigin(safeWidth, safeHeight, pairPitch);
  const { oy } = centeredGridOrigin(safeWidth, safeHeight, rowStep);
  const rowStart = -3;
  const rowEnd = Math.min(rowStart + MAX_PAIRS, Math.ceil(safeHeight / rowStep) + 3);
  const colStart = -3;
  const colEnd = Math.ceil(safeWidth / pairPitch) + 3;
  const contracted = clamp(contraction, 0, 0.9);
  const nodeOffset = spacing * 0.5 * (1 - contracted);
  const pairMap = new Map<string, SmockingPair>();
  const pairs: SmockingPair[] = [];

  for (let row = rowStart; row <= rowEnd && pairs.length < MAX_PAIRS; row++) {
    const stagger = (Math.abs(row) & 1) === 1 ? spacing : 0;
    for (let column = colStart; column <= colEnd && pairs.length < MAX_PAIRS; column++) {
      const x = column * pairPitch + stagger + ox;
      const y = row * rowStep + oy;
      const id = `${row}:${column}`;
      const pair: SmockingPair = {
        id,
        row,
        column,
        anchors: [
          { x: x - spacing * 0.5, y },
          { x: x + spacing * 0.5, y },
        ],
        nodes: [
          { x: x - nodeOffset, y },
          { x: x + nodeOffset, y },
        ],
        pinch: { x, y },
      };
      pairs.push(pair);
      pairMap.set(id, pair);
    }
  }

  const ridges: SmockingRidge[] = [];
  // The control bends a diagonal cloth ridge; it must not curl so far that a
  // connection closes into a scallop/pillow outline. Keep the cubic bow below
  // half the contracted anchor spacing even at the control's maximum.
  const bow = clamp(ridgeBow, 0, 0.65) * spacing * 0.38;
  for (const pair of pairs) {
    // Stagger alternates by one anchor spacing. These column relationships
    // connect each pair to its two nearest pairs below without crossing.
    const odd = (Math.abs(pair.row) & 1) === 1;
    const belowLeft = pairMap.get(`${pair.row + 1}:${odd ? pair.column : pair.column - 1}`);
    const belowRight = pairMap.get(`${pair.row + 1}:${odd ? pair.column + 1 : pair.column}`);
    const connections = [
      belowLeft === undefined ? null : { target: belowLeft, fromNode: pair.nodes[0], toNode: belowLeft.nodes[0], sign: -1 },
      belowRight === undefined ? null : { target: belowRight, fromNode: pair.nodes[1], toNode: belowRight.nodes[1], sign: 1 },
    ] as const;

    for (const connection of connections) {
      if (connection === null) continue;
      const { target, fromNode, toNode, sign } = connection;
      const dx = toNode.x - fromNode.x;
      const dy = toNode.y - fromNode.y;
      const length = Math.max(1e-6, Math.hypot(dx, dy));
      const px = (-dy / length) * bow * sign;
      const py = (dx / length) * bow * sign;
      ridges.push({
        fromPair: pair.id,
        toPair: target.id,
        from: fromNode,
        control1: { x: fromNode.x + dx * 0.32 + px, y: fromNode.y + dy * 0.32 + py },
        control2: { x: fromNode.x + dx * 0.68 + px, y: fromNode.y + dy * 0.68 + py },
        to: toNode,
      });
    }
  }

  return { spacing, rowStep, pairs, ridges };
}

function traceRidge(
  ctx: CanvasRenderingContext2D,
  ridge: SmockingRidge,
  offsetX: number,
  offsetY: number,
): void {
  ctx.moveTo(ridge.from.x + offsetX, ridge.from.y + offsetY);
  ctx.bezierCurveTo(
    ridge.control1.x + offsetX,
    ridge.control1.y + offsetY,
    ridge.control2.x + offsetX,
    ridge.control2.y + offsetY,
    ridge.to.x + offsetX,
    ridge.to.y + offsetY,
  );
}

/**
 * Honeycomb smocking rendered as one gathered cloth sheet. The topology is a
 * continuous graph of contracted stitch pairs; bowed inter-row ridges and
 * pinched seams carry one coherent highlight/shadow direction across it.
 */
// scheme-mode: semantic — bg cloth ground + palette-derived ridges, stitch valleys and light-facing lips
export const honeycombSmockingRelief: PatternGenerator = {
  name: 'honeycomb-smocking-relief',
  displayName: 'Honeycomb Smocking Relief',
  description: 'Gathered cloth formed by staggered stitch pairs that contract into pinches and bend continuous highlighted ridges into honeycomb diamonds',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const anchorSpacing = getParam(options, paramDefs, 'anchorSpacing');
    const contraction = getParam(options, paramDefs, 'contraction');
    const puckerDepth = getParam(options, paramDefs, 'puckerDepth');
    const ridgeBow = getParam(options, paramDefs, 'ridgeBow');
    const lightAngle = (getParam(options, paramDefs, 'lightAngle') * Math.PI) / 180;
    const granularity = getParam(options, paramDefs, 'granularity');

    const spacing = anchorSpacing / Math.max(0.2, granularity);
    const topology = buildSmockingTopology(
      width,
      height,
      spacing,
      contraction,
      ridgeBow * (0.72 + puckerDepth * 0.28),
    );
    const base = fgColors[0] ?? bg;
    const accent = fgColors[1] ?? base;
    const cloth = lerpColor(bg, base, 0.22);
    const ridgeBase = lerpColor(cloth, base, 0.72);
    const shadow = darken(lerpColor(base, accent, 0.28), 0.42);
    const highlight = lighten(lerpColor(base, accent, 0.18), 0.5);
    const stitch = darken(lerpColor(base, accent, 0.55), 0.3);
    const lip = lighten(lerpColor(cloth, accent, 0.42), 0.42);

    // A single field fill makes the relief read as gathered material, never as
    // separate padded cells floating on the background.
    ctx.fillStyle = cloth;
    ctx.fillRect(0, 0, width, height);

    const lx = Math.cos(lightAngle);
    const ly = Math.sin(lightAngle);
    const depthOffset = Math.max(0.7, topology.spacing * (0.025 + puckerDepth * 0.055));
    const ridgeWidth = Math.max(1.1, topology.spacing * (0.075 + puckerDepth * 0.055));

    // Cast/recess edge, always away from the selected light.
    ctx.strokeStyle = shadow;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = ridgeWidth * 1.32;
    ctx.beginPath();
    for (const ridge of topology.ridges) traceRidge(ctx, ridge, -lx * depthOffset, -ly * depthOffset);
    ctx.stroke();

    // Continuous body of every gathered ridge.
    ctx.strokeStyle = ridgeBase;
    ctx.lineWidth = ridgeWidth;
    ctx.beginPath();
    for (const ridge of topology.ridges) traceRidge(ctx, ridge, 0, 0);
    ctx.stroke();

    // Light-facing crown follows the same graph, so its direction agrees at
    // every pucker instead of outlining cells indiscriminately.
    ctx.strokeStyle = highlight;
    ctx.lineWidth = Math.max(0.55, ridgeWidth * 0.28);
    ctx.beginPath();
    for (const ridge of topology.ridges) traceRidge(ctx, ridge, lx * depthOffset * 0.5, ly * depthOffset * 0.5);
    ctx.stroke();

    // The contracted horizontal seams visibly preserve the alternating anchor
    // construction. They are short pinched valleys, not closed pillow borders.
    for (const pair of topology.pairs) {
      const half = Math.max(1, (pair.nodes[1].x - pair.nodes[0].x) * 0.5);
      if (pair.pinch.x + half < -topology.spacing || pair.pinch.x - half > width + topology.spacing) continue;
      if (pair.pinch.y < -topology.rowStep || pair.pinch.y > height + topology.rowStep) continue;

      ctx.strokeStyle = stitch;
      ctx.lineWidth = Math.max(0.8, ridgeWidth * 0.34);
      ctx.beginPath();
      ctx.moveTo(pair.nodes[0].x - lx * depthOffset * 0.4, pair.nodes[0].y - ly * depthOffset * 0.4);
      ctx.quadraticCurveTo(
        pair.pinch.x - lx * depthOffset,
        pair.pinch.y - ly * depthOffset,
        pair.nodes[1].x - lx * depthOffset * 0.4,
        pair.nodes[1].y - ly * depthOffset * 0.4,
      );
      ctx.stroke();

      ctx.strokeStyle = lip;
      ctx.lineWidth = Math.max(0.45, ridgeWidth * 0.16);
      ctx.beginPath();
      ctx.moveTo(pair.nodes[0].x + lx * depthOffset * 0.45, pair.nodes[0].y + ly * depthOffset * 0.45);
      ctx.quadraticCurveTo(
        pair.pinch.x + lx * depthOffset * 0.7,
        pair.pinch.y + ly * depthOffset * 0.7,
        pair.nodes[1].x + lx * depthOffset * 0.45,
        pair.nodes[1].y + ly * depthOffset * 0.45,
      );
      ctx.stroke();

      // Faint draw-in creases expose where the original staggered anchors were
      // pulled toward the contracted nodes. This textile construction cue is
      // especially important at fine granularity, where ridges alone could be
      // mistaken for a plain over-under net.
      ctx.globalAlpha = 0.44;
      ctx.strokeStyle = stitch;
      ctx.lineWidth = Math.max(0.38, ridgeWidth * 0.11);
      ctx.beginPath();
      for (let side = 0; side < 2; side++) {
        ctx.moveTo(pair.anchors[side].x - lx * depthOffset * 0.28, pair.anchors[side].y - ly * depthOffset * 0.28);
        ctx.lineTo(pair.nodes[side].x - lx * depthOffset * 0.28, pair.nodes[side].y - ly * depthOffset * 0.28);
      }
      ctx.stroke();
      ctx.strokeStyle = lip;
      ctx.lineWidth = Math.max(0.3, ridgeWidth * 0.07);
      ctx.beginPath();
      for (let side = 0; side < 2; side++) {
        ctx.moveTo(pair.anchors[side].x + lx * depthOffset * 0.2, pair.anchors[side].y + ly * depthOffset * 0.2);
        ctx.lineTo(pair.nodes[side].x + lx * depthOffset * 0.2, pair.nodes[side].y + ly * depthOffset * 0.2);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  },
};
