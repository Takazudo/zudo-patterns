import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { centeredGridOrigin, granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TWO_PI = Math.PI * 2;
const MAX_TILE_AXIS = 48;

const paramDefs: ParamDef[] = [
  granularityParam(),
  { type: 'slider', key: 'sectionOffset', label: 'Section Offset', min: 0, max: 1, step: 0.01, defaultValue: 0.18 },
  { type: 'slider', key: 'cellScale', label: 'Cell Scale', min: 0.65, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'faceInset', label: 'Face Inset', min: 0.08, max: 0.38, step: 0.01, defaultValue: 0.2 },
  { type: 'select', key: 'classEmphasis', label: 'Cell Class', options: [{ value: 0, label: 'Balanced A/B' }, { value: 1, label: 'A: 12 faces' }, { value: 2, label: 'B: 14 faces' }], defaultValue: 0 },
];

export interface WeairePhelanSite {
  className: 'A' | 'B';
  x: number;
  y: number;
  z: number;
  pentagonalFaces: number;
  hexagonalFaces: number;
}

/**
 * Exact fractional A15 sites dual to the Weaire–Phelan foam. The cubic unit
 * cell contains two 12-faced A cells and six 14-faced B cells.
 */
export const WEAIRE_PHELAN_UNIT_CELL: readonly WeairePhelanSite[] = [
  { className: 'A', x: 0, y: 0, z: 0, pentagonalFaces: 12, hexagonalFaces: 0 },
  { className: 'A', x: 0.5, y: 0.5, z: 0.5, pentagonalFaces: 12, hexagonalFaces: 0 },
  { className: 'B', x: 0.25, y: 0.5, z: 0, pentagonalFaces: 12, hexagonalFaces: 2 },
  { className: 'B', x: 0.75, y: 0.5, z: 0, pentagonalFaces: 12, hexagonalFaces: 2 },
  { className: 'B', x: 0, y: 0.25, z: 0.5, pentagonalFaces: 12, hexagonalFaces: 2 },
  { className: 'B', x: 0, y: 0.75, z: 0.5, pentagonalFaces: 12, hexagonalFaces: 2 },
  { className: 'B', x: 0.5, y: 0, z: 0.25, pentagonalFaces: 12, hexagonalFaces: 2 },
  { className: 'B', x: 0.5, y: 0, z: 0.75, pentagonalFaces: 12, hexagonalFaces: 2 },
];

export interface WeairePhelanSectionSite extends WeairePhelanSite {
  sectionWeight: number;
}

/** Periodic section weights; offset and offset + 1 close the seam exactly. */
export function getWeairePhelanSection(sectionOffset: number): WeairePhelanSectionSite[] {
  const offset = ((sectionOffset % 1) + 1) % 1;
  return WEAIRE_PHELAN_UNIT_CELL.map((site) => {
    const distance = Math.min(Math.abs(offset - site.z), 1 - Math.abs(offset - site.z));
    return { ...site, sectionWeight: 0.68 + 0.32 * Math.cos(distance * TWO_PI) };
  });
}

function polygonPath(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, sides: number, phase = 0): void {
  ctx.beginPath();
  for (let i = 0; i < sides; i++) {
    const angle = phase + (i / sides) * TWO_PI;
    const px = x + Math.cos(angle) * radius;
    const py = y + Math.sin(angle) * radius;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function topologyMarker(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, site: WeairePhelanSite, color: string): void {
  const faces = site.pentagonalFaces + site.hexagonalFaces;
  ctx.strokeStyle = color;
  for (let face = 0; face < faces; face++) {
    const angle = (face / faces) * TWO_PI;
    const hex = site.className === 'B' && (face === 0 || face === Math.floor(faces / 2));
    ctx.lineWidth = Math.max(0.45, radius * (hex ? 0.12 : 0.055));
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(angle) * radius * 0.58, y + Math.sin(angle) * radius * 0.58);
    ctx.lineTo(x + Math.cos(angle) * radius, y + Math.sin(angle) * radius);
    ctx.stroke();
  }
}

// scheme-mode: semantic — fixed A/B topology with palette-derived faces, seams, and markers
export const weairePhelanCellAtlas: PatternGenerator = {
  name: 'weaire-phelan-cell-atlas',
  displayName: 'Weaire–Phelan Cell Atlas',
  description: 'A periodic A15 foam atlas pairing exact 12-faced A sites with 12-pentagon-plus-two-hexagon B sites and section-seam markers.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const sectionOffset = getParam(options, paramDefs, 'sectionOffset');
    const cellScale = getParam(options, paramDefs, 'cellScale');
    const faceInset = getParam(options, paramDefs, 'faceInset');
    const emphasis = getParam(options, paramDefs, 'classEmphasis');
    const sites = getWeairePhelanSection(sectionOffset);
    const minDim = Math.max(1, Math.min(width, height));
    const unit = Math.max(18, (minDim * 0.36 * cellScale) / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, unit);
    const columns = Math.min(MAX_TILE_AXIS, Math.ceil(width / unit) + 4);
    const rows = Math.min(MAX_TILE_AXIS, Math.ceil(height / unit) + 4);
    const colorA = fgColors[0];
    const colorB = fgColors[1 % fgColors.length];
    const seam = fgColors[2 % fgColors.length];

    for (let row = -2; row < rows - 2; row++) {
      for (let column = -2; column < columns - 2; column++) {
        const tileX = column * unit + ox;
        const tileY = row * unit + oy;
        ctx.strokeStyle = withAlpha(seam, 0.34);
        ctx.lineWidth = Math.max(0.45, unit * 0.008);
        ctx.strokeRect(tileX, tileY, unit, unit);
        for (const site of sites) {
          const x = tileX + site.x * unit;
          const y = tileY + site.y * unit;
          const isA = site.className === 'A';
          const selected = emphasis === 0 || emphasis === (isA ? 1 : 2);
          const radius = unit * 0.115 * site.sectionWeight * (selected ? 1.18 : 0.82);
          const sides = isA ? 12 : 14;
          const color = isA ? colorA : colorB;
          polygonPath(ctx, x, y, radius, sides, isA ? Math.PI / 12 : 0);
          ctx.fillStyle = withAlpha(color, selected ? 0.72 : 0.26);
          ctx.fill();
          ctx.strokeStyle = color;
          ctx.lineWidth = Math.max(0.6, unit * (selected ? 0.014 : 0.008));
          ctx.stroke();
          polygonPath(ctx, x, y, radius * (1 - faceInset), sides, isA ? Math.PI / 12 : 0);
          ctx.strokeStyle = withAlpha(seam, 0.75);
          ctx.lineWidth = Math.max(0.4, unit * 0.006);
          ctx.stroke();
          if (selected) topologyMarker(ctx, x, y, radius * 0.88, site, seam);
        }
      }
    }
  },
};
