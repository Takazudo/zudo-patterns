import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  paletteAt,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const SQRT_THREE_OVER_TWO = Math.sqrt(3) * 0.5;
const MAX_LATTICE_DENSITY = 180;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'latticePitch',
    label: 'Lattice Pitch',
    min: 6,
    max: 28,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'guideWidth',
    label: 'Missing-Row Guide Width',
    min: 1,
    max: 5,
    step: 0.25,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'defectRadius',
    label: 'Defect Cavity Radius',
    min: 0.6,
    max: 3,
    step: 0.1,
    defaultValue: 1.6,
  },
  {
    type: 'slider',
    key: 'edgeGlow',
    label: 'Guide Edge Glow',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.7,
  },
  granularityParam({ label: 'Crystal Density' }),
];

export interface PhotonicLatticeMetrics {
  readonly pitch: number;
  readonly rowPitch: number;
  readonly columns: number;
  readonly rows: number;
}

export type PhotonicSiteKind = 'periodic-hole' | 'guide-omission' | 'defect-omission';

export interface PhotonicSiteClassification {
  readonly kind: PhotonicSiteKind;
  readonly inGuide: boolean;
  readonly inDefect: boolean;
  readonly distanceToDefect: number;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

/** Resolve a centered triangular hole lattice; granularity increases site count. */
export function resolvePhotonicLattice(
  width: number,
  height: number,
  latticePitch: number,
  granularity: number,
): PhotonicLatticeMetrics {
  const shortEdge = Math.max(1, Math.min(width, height));
  const density = clamp(latticePitch * granularity, 3, MAX_LATTICE_DENSITY);
  const pitch = shortEdge / density;
  const rowPitch = pitch * SQRT_THREE_OVER_TWO;
  return {
    pitch,
    rowPitch,
    // Bound short-edge density, not aspect coverage. Wide exports still need
    // periodic holes all the way to both horizontal edges.
    columns: Math.ceil(width / pitch) + 8,
    rows: Math.ceil(height / rowPitch) + 8,
  };
}

/**
 * Classify one ideal lattice site in pitch units. The horizontal guide is a
 * literal removed row band. A circular cluster centered just above that band
 * is removed separately, producing a localized side-coupled defect cavity.
 */
export function classifyPhotonicLatticeSite(
  columnCoordinate: number,
  rowCoordinate: number,
  guideWidth: number,
  defectRadius: number,
): PhotonicSiteClassification {
  const halfGuide = Math.max(0.5, guideWidth * 0.5);
  const defectCenterX = 0.8;
  const defectCenterY = halfGuide + Math.max(0.75, defectRadius * 0.55);
  const distanceToDefect = Math.hypot(
    columnCoordinate - defectCenterX,
    rowCoordinate - defectCenterY,
  );
  const inGuide = Math.abs(rowCoordinate) < halfGuide;
  const inDefect = distanceToDefect < Math.max(0.25, defectRadius);
  return {
    kind: inGuide
      ? 'guide-omission'
      : inDefect
        ? 'defect-omission'
        : 'periodic-hole',
    inGuide,
    inDefect,
    distanceToDefect,
  };
}

/**
 * Photonic Crystal Defect Waveguide — holes occupy a periodic triangular
 * lattice except for a missing horizontal row band. A second compact omission
 * bulges from one guide edge and is ringed as a coupled defect cavity; neither
 * feature is drawn as a circuit trace laid over a generic dot grid.
 */
// scheme-mode: indexed — slab, holes, guide edges, and cavity rings use fixed slots
export const photonicCrystalDefectWaveguide: PatternGenerator = {
  name: 'photonic-crystal-defect-waveguide',
  schemeMode: 'indexed',
  displayName: 'Photonic Crystal Defect Waveguide',
  description:
    'A triangular photonic-hole lattice opens into a missing-row waveguide and a localized side-coupled defect cavity, with indexed glow confined to their physical edges.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const latticePitch = getParam(options, paramDefs, 'latticePitch');
    const guideWidth = getParam(options, paramDefs, 'guideWidth');
    const defectRadius = getParam(options, paramDefs, 'defectRadius');
    const edgeGlow = getParam(options, paramDefs, 'edgeGlow');
    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const offsetX = (width - logicalWidth) * 0.5;
    const offsetY = (height - logicalHeight) * 0.5;
    const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
    const lattice = resolvePhotonicLattice(
      logicalWidth,
      logicalHeight,
      latticePitch,
      granularity,
    );

    const centerX = offsetX + logicalWidth * 0.5;
    const centerY = offsetY + logicalHeight * 0.5;
    const halfGuidePx = Math.max(0.5, guideWidth * 0.5) * lattice.pitch;
    const defectCenterX = centerX + 0.8 * lattice.pitch;
    const defectCenterY = centerY
      + (Math.max(0.5, guideWidth * 0.5) + Math.max(0.75, defectRadius * 0.55))
        * lattice.pitch;
    const defectRadiusPx = defectRadius * lattice.pitch;

    // The foreground slab is intentional: holes reveal palette slot zero,
    // making the missing row read as continuous material rather than dots.
    ctx.fillStyle = paletteAt(colorScheme, 1);
    ctx.fillRect(0, 0, width, height);

    const startRow = -Math.ceil(lattice.rows * 0.5);
    const endRow = Math.ceil(lattice.rows * 0.5);
    const startColumn = -Math.ceil(lattice.columns * 0.5);
    const endColumn = Math.ceil(lattice.columns * 0.5);
    const holeRadius = Math.max(0.12, lattice.pitch * 0.245);
    for (let row = startRow; row <= endRow; row++) {
      const rowCoordinate = row * SQRT_THREE_OVER_TWO;
      const logicalY = logicalHeight * 0.5 + rowCoordinate * lattice.pitch;
      const y = offsetY + logicalY;
      const offset = (Math.abs(row) % 2) * 0.5;
      for (let column = startColumn; column <= endColumn; column++) {
        const columnCoordinate = column + offset;
        const logicalX = logicalWidth * 0.5 + columnCoordinate * lattice.pitch;
        const x = offsetX + logicalX;
        if (
          logicalX < -lattice.pitch || logicalX > logicalWidth + lattice.pitch
          || logicalY < -lattice.pitch || logicalY > logicalHeight + lattice.pitch
        ) continue;
        const site = classifyPhotonicLatticeSite(
          columnCoordinate,
          rowCoordinate,
          guideWidth,
          defectRadius,
        );
        if (site.kind !== 'periodic-hole') continue;

        ctx.fillStyle = paletteAt(colorScheme, 0);
        ctx.beginPath();
        ctx.arc(x, y, holeRadius, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.36;
        ctx.strokeStyle = paletteAt(colorScheme, 3 + ((column - row) % 3 + 3) % 3);
        ctx.lineWidth = Math.max(0.35, lattice.pitch * 0.055);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }

    // Layered strokes make emission cling to the two missing-row boundaries.
    // edgeGlow changes both falloff and core strength, never the guide topology.
    for (const direction of [-1, 1] as const) {
      const edgeY = centerY + direction * halfGuidePx;
      if (edgeGlow > 0) {
        ctx.strokeStyle = withAlpha(paletteAt(colorScheme, 2), 0.08 + edgeGlow * 0.2);
        ctx.lineWidth = Math.max(1, lattice.pitch * (0.18 + edgeGlow * 0.42));
        ctx.beginPath();
        ctx.moveTo(offsetX, edgeY);
        ctx.lineTo(offsetX + logicalWidth, edgeY);
        ctx.stroke();
      }
      ctx.strokeStyle = withAlpha(paletteAt(colorScheme, 7), 0.28 + edgeGlow * 0.64);
      ctx.lineWidth = Math.max(0.55, lattice.pitch * (0.055 + edgeGlow * 0.065));
      ctx.beginPath();
      ctx.moveTo(offsetX, edgeY);
      ctx.lineTo(offsetX + logicalWidth, edgeY);
      ctx.stroke();
    }

    if (edgeGlow > 0) {
      ctx.strokeStyle = withAlpha(paletteAt(colorScheme, 4), 0.08 + edgeGlow * 0.2);
      ctx.lineWidth = Math.max(1, lattice.pitch * (0.2 + edgeGlow * 0.48));
      ctx.beginPath();
      ctx.arc(defectCenterX, defectCenterY, defectRadiusPx, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.strokeStyle = withAlpha(paletteAt(colorScheme, 6), 0.35 + edgeGlow * 0.6);
    ctx.lineWidth = Math.max(0.65, lattice.pitch * (0.07 + edgeGlow * 0.07));
    ctx.beginPath();
    ctx.arc(defectCenterX, defectCenterY, defectRadiusPx, 0, Math.PI * 2);
    ctx.stroke();

    // Two small coupler marks locate the cavity relative to the otherwise
    // unmarked guide, while staying perpendicular to propagation (not traces).
    ctx.fillStyle = paletteAt(colorScheme, 7);
    ctx.globalAlpha = 0.75 + edgeGlow * 0.25;
    ctx.beginPath();
    ctx.arc(defectCenterX, centerY + halfGuidePx, Math.max(0.65, holeRadius * 0.42), 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(defectCenterX, defectCenterY, Math.max(0.7, holeRadius * 0.55), 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  },
};
