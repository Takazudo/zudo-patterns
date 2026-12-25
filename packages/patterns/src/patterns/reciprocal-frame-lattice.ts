import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  darken,
  getParam,
  getStaticParamKeys,
  lighten,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TAU = Math.PI * 2;
const MAX_CYCLES = 280;

const paramDefs: ParamDef[] = [
  {
    key: 'cycleSize',
    label: 'Cycle Size',
    type: 'slider',
    min: 3,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    key: 'beamCount',
    label: 'Beam Cycle Count',
    type: 'slider',
    min: 6,
    max: 84,
    step: 1,
    defaultValue: 30,
  },
  {
    key: 'beamWidth',
    label: 'Beam Width',
    type: 'slider',
    min: 2,
    max: 18,
    step: 0.5,
    defaultValue: 7,
  },
  {
    key: 'chirality',
    label: 'Chirality',
    type: 'select',
    options: [
      { value: 1, label: 'Clockwise' },
      { value: -1, label: 'Counterclockwise' },
    ],
    defaultValue: 1,
  },
  {
    key: 'overlapDepth',
    label: 'Overlap Depth',
    type: 'slider',
    min: 0.08,
    max: 0.48,
    step: 0.01,
    defaultValue: 0.27,
  },
  granularityParam({ label: 'Cycle Granularity' }),
];

export interface ReciprocalPoint {
  x: number;
  y: number;
}

export interface ReciprocalBeamGeometry {
  index: number;
  start: ReciprocalPoint;
  end: ReciprocalPoint;
  underJoint: ReciprocalPoint;
  overJoint: ReciprocalPoint;
  overNeighbor: number;
}

/**
 * Resolve the granularity consumed by reciprocal-frame layout.
 *
 * Direct renders remain UI-bounded through getParam(). During a DIV-compensated
 * oversample render, getParam() may intentionally return a trusted value below
 * the slider minimum; do not reapply that public bound here.
 */
export function resolveReciprocalGranularity(options: PatternOptions): number {
  return getParam(options, paramDefs, 'granularity');
}

/**
 * Build one regular reciprocal frame. Every beam is under at one end and over
 * exactly one neighbor at the other; reversing chirality reverses that cycle.
 * The extension is tangential, keeping members short while making the support
 * contacts overlap beyond the polygonal void.
 */
export function buildReciprocalCycleGeometry(
  cx: number,
  cy: number,
  radius: number,
  requestedCycleSize: number,
  chirality: number,
  overlapDepth: number,
  rotation = 0,
): ReciprocalBeamGeometry[] {
  const cycleSize = Math.max(3, Math.min(6, Math.round(requestedCycleSize)));
  const hand = chirality < 0 ? -1 : 1;
  const vertices: ReciprocalPoint[] = [];
  for (let i = 0; i < cycleSize; i++) {
    const angle = rotation + i * TAU / cycleSize;
    vertices.push({ x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius });
  }

  const beams: ReciprocalBeamGeometry[] = [];
  for (let i = 0; i < cycleSize; i++) {
    const next = (i + 1) % cycleSize;
    const a = vertices[i];
    const b = vertices[next];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const sideLength = Math.max(1e-7, Math.hypot(dx, dy));
    const ux = dx / sideLength;
    const uy = dy / sideLength;
    const extension = sideLength * Math.max(0, Math.min(0.6, overlapDepth)) * 0.34;
    const start = { x: a.x - ux * extension, y: a.y - uy * extension };
    const end = { x: b.x + ux * extension, y: b.y + uy * extension };
    const clockwiseOver = hand > 0;
    beams.push({
      index: i,
      start,
      end,
      underJoint: clockwiseOver ? a : b,
      overJoint: clockwiseOver ? b : a,
      overNeighbor: clockwiseOver ? next : (i - 1 + cycleSize) % cycleSize,
    });
  }
  return beams;
}

interface CycleSeed {
  x: number;
  y: number;
  rotation: number;
  colorOffset: number;
  visible: boolean;
}

function strokeBeam(
  ctx: CanvasRenderingContext2D,
  beam: ReciprocalBeamGeometry,
  color: string,
  bg: string,
  beamWidth: number,
  overlapDepth: number,
  highlight: boolean,
): void {
  const dx = beam.end.x - beam.start.x;
  const dy = beam.end.y - beam.start.y;
  const length = Math.max(1e-7, Math.hypot(dx, dy));
  const nx = -dy / length;
  const ny = dx / length;
  const shadowOffset = beamWidth * (0.08 + overlapDepth * 0.18);

  ctx.lineCap = 'round';
  ctx.strokeStyle = darken(bg, 0.58);
  ctx.lineWidth = beamWidth * (1.18 + overlapDepth * 0.18);
  ctx.beginPath();
  ctx.moveTo(beam.start.x + nx * shadowOffset, beam.start.y + ny * shadowOffset);
  ctx.lineTo(beam.end.x + nx * shadowOffset, beam.end.y + ny * shadowOffset);
  ctx.stroke();

  const gradient = ctx.createLinearGradient(beam.start.x, beam.start.y, beam.end.x, beam.end.y);
  gradient.addColorStop(0, darken(color, 0.68));
  gradient.addColorStop(0.34, color);
  gradient.addColorStop(1, lighten(color, 0.18));
  ctx.strokeStyle = gradient;
  ctx.lineWidth = beamWidth;
  ctx.beginPath();
  ctx.moveTo(beam.start.x, beam.start.y);
  ctx.lineTo(beam.end.x, beam.end.y);
  ctx.stroke();

  if (highlight) {
    ctx.strokeStyle = lighten(color, 0.52);
    ctx.lineWidth = Math.max(0.35, beamWidth * 0.13);
    ctx.beginPath();
    ctx.moveTo(beam.start.x - nx * beamWidth * 0.18, beam.start.y - ny * beamWidth * 0.18);
    ctx.lineTo(beam.end.x - nx * beamWidth * 0.18, beam.end.y - ny * beamWidth * 0.18);
    ctx.stroke();
  }
}

/**
 * Reciprocal Frame Lattice — repeated local chiral cycles of short beams. Each
 * joint is repainted under-then-over inside a small mask, so the cyclic support
 * order remains legible even though no global painter order can express it.
 */
// scheme-mode: semantic — bg voids with palette-derived beams, joint shadows, and top-edge highlights
export const reciprocalFrameLattice: PatternGenerator = {
  name: 'reciprocal-frame-lattice',
  displayName: 'Reciprocal Frame Lattice',
  description:
    'Local chiral cycles of short reciprocal beams surround polygonal voids, with joint masks revealing each over-under support handoff',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const cycleSize = Math.max(3, Math.min(6, Math.round(getParam(options, paramDefs, 'cycleSize'))));
    const beamCount = Math.round(getParam(options, paramDefs, 'beamCount'));
    const requestedBeamWidth = getParam(options, paramDefs, 'beamWidth');
    const chirality = getParam(options, paramDefs, 'chirality') < 0 ? -1 : 1;
    const overlapDepth = getParam(options, paramDefs, 'overlapDepth');
    const granularity = resolveReciprocalGranularity(options);

    const effectiveCycles = Math.max(
      3,
      Math.min(MAX_CYCLES, Math.round(beamCount / (granularity * granularity))),
    );
    const area = Math.max(1, width * height);
    let cell = Math.max(4, Math.sqrt(area / effectiveCycles) * 1.08);
    let rowStep = cell * 0.86;
    let cols = Math.ceil(width / cell) + 4;
    let rows = Math.ceil(height / rowStep) + 4;
    const total = cols * rows;
    if (total > MAX_CYCLES) {
      cell *= Math.sqrt(total / MAX_CYCLES) * 1.03;
      rowStep = cell * 0.86;
      cols = Math.ceil(width / cell) + 4;
      rows = Math.ceil(height / rowStep) + 4;
    }
    // Keep a centered three-by-three minimum even for pathological aspect
    // ratios. The product remains independently capped, while the symmetric
    // index ranges below always retain a local cycle at the canvas center.
    const maxGridAxis = Math.floor(MAX_CYCLES / 3);
    cols = Math.max(3, Math.min(maxGridAxis, cols));
    rows = Math.max(3, Math.min(rows, Math.floor(MAX_CYCLES / cols)));

    const radius = cell * 0.36;
    const beamWidth = Math.max(
      0.45,
      Math.min(requestedBeamWidth * Math.sqrt(granularity), radius * 0.34),
    );
    const cycleReach = radius + cell * overlapDepth * 0.12 + beamWidth;
    const seeds: CycleSeed[] = [];

    const firstRow = -Math.floor(rows / 2);
    const firstCol = -Math.floor(cols / 2);
    for (let rowIndex = 0; rowIndex < rows; rowIndex++) {
      const row = firstRow + rowIndex;
      const rowShift = (row & 1) === 0 ? 0 : cell * 0.5;
      for (let colIndex = 0; colIndex < cols; colIndex++) {
        const col = firstCol + colIndex;
        const jitterX = (rand() * 2 - 1) * cell * 0.055;
        const jitterY = (rand() * 2 - 1) * rowStep * 0.055;
        const rotation = (rand() * 2 - 1) * 0.14 - Math.PI / 2;
        const colorOffset = Math.floor(rand() * fgColors.length);
        const x = width / 2 + col * cell + rowShift + jitterX;
        const y = height / 2 + row * rowStep + jitterY;
        seeds.push({
          x,
          y,
          rotation,
          colorOffset,
          visible:
            x + cycleReach >= 0 &&
            x - cycleReach <= width &&
            y + cycleReach >= 0 &&
            y - cycleReach <= height,
        });
      }
    }

    const paletteColor = (index: number): string => {
      const wrapped = ((index % fgColors.length) + fgColors.length) % fgColors.length;
      return fgColors[wrapped];
    };

    for (const seed of seeds) {
      if (!seed.visible) continue;
      const beams = buildReciprocalCycleGeometry(
        seed.x,
        seed.y,
        radius,
        cycleSize,
        chirality,
        overlapDepth,
        seed.rotation,
      );

      // Base pass establishes every short member and keeps the polygonal void
      // open. Local joint passes below override this otherwise linear order.
      for (const beam of beams) {
        strokeBeam(
          ctx,
          beam,
          paletteColor(seed.colorOffset + beam.index),
          bg,
          beamWidth,
          overlapDepth,
          true,
        );
      }

      const jointRadius = beamWidth * (1.02 + overlapDepth * 0.72);
      for (const topBeam of beams) {
        const underBeam = beams[topBeam.overNeighbor];
        ctx.save();
        ctx.beginPath();
        ctx.arc(topBeam.overJoint.x, topBeam.overJoint.y, jointRadius, 0, TAU);
        ctx.clip();

        // Reset the crossing locally, then establish the causal support order:
        // neighboring member first (under), this member second (over).
        ctx.fillStyle = bg;
        ctx.fillRect(
          topBeam.overJoint.x - jointRadius,
          topBeam.overJoint.y - jointRadius,
          jointRadius * 2,
          jointRadius * 2,
        );
        strokeBeam(
          ctx,
          underBeam,
          paletteColor(seed.colorOffset + underBeam.index),
          bg,
          beamWidth,
          overlapDepth,
          false,
        );
        strokeBeam(
          ctx,
          topBeam,
          paletteColor(seed.colorOffset + topBeam.index),
          bg,
          beamWidth,
          overlapDepth,
          true,
        );
        ctx.restore();

        // A short dark bearing mark on the under-member's side of the joint
        // makes the direction visible at thumbnail scale.
        const dx = topBeam.end.x - topBeam.start.x;
        const dy = topBeam.end.y - topBeam.start.y;
        const length = Math.max(1e-7, Math.hypot(dx, dy));
        const ux = dx / length;
        const uy = dy / length;
        const markLength = beamWidth * (0.38 + overlapDepth * 0.5);
        ctx.strokeStyle = darken(paletteColor(seed.colorOffset + topBeam.index), 0.42);
        ctx.lineWidth = Math.max(0.35, beamWidth * 0.12);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(
          topBeam.overJoint.x - ux * markLength,
          topBeam.overJoint.y - uy * markLength,
        );
        ctx.lineTo(
          topBeam.overJoint.x - ux * markLength * 0.18,
          topBeam.overJoint.y - uy * markLength * 0.18,
        );
        ctx.stroke();
      }
    }
  },
};
