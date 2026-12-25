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

const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'specimenCount',
    label: 'Specimen Count',
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'poreSides',
    label: 'Pore Sides',
    min: 4,
    max: 10,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'spineDensity',
    label: 'Spine Density',
    min: 6,
    max: 28,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'shellLayers',
    label: 'Shell Layers',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  granularityParam({ label: 'Atlas Granularity' }),
];

function radialFactor(angle: number, variant: number, phase: number): number {
  if (variant === 0) {
    return 0.96 + 0.055 * Math.sin(angle * 6 + phase);
  }
  if (variant === 1) {
    return 0.9 + 0.12 * Math.cos(angle * 4 + phase)
      + 0.025 * Math.sin(angle * 9 - phase);
  }
  return 0.87 + 0.13 * Math.sin(angle * 3 + phase)
    + 0.045 * Math.cos(angle * 8 - phase * 0.7);
}

function traceRadialPolygon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  vertices: number,
  rotation: number,
  variant: number,
  phase: number,
): void {
  ctx.beginPath();
  for (let index = 0; index < vertices; index++) {
    const angle = rotation + (index / vertices) * TWO_PI;
    const shapedRadius = radius * radialFactor(angle, variant, phase);
    const x = cx + Math.cos(angle) * shapedRadius;
    const y = cy + Math.sin(angle) * shapedRadius;
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function traceRegularPolygon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  sides: number,
  rotation: number,
): void {
  ctx.beginPath();
  for (let index = 0; index < sides; index++) {
    const angle = rotation + (index / sides) * TWO_PI;
    const x = cx + Math.cos(angle) * radius;
    const y = cy + Math.sin(angle) * radius;
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

/**
 * Radiolarian Silica Atlas — a specimen plate rather than one repeated
 * medallion. Every cell contains a complete radial cage, but three guaranteed
 * silhouette families, seeded rotations, unequal spines, nested shells, and
 * polygonal cut-through pores keep the nine organisms taxonomically varied.
 */
// scheme-mode: indexed — substrate, silica, inner cage, spine, and nucleus use fixed slots
export const radiolarianSilicaAtlas: PatternGenerator = {
  name: 'radiolarian-silica-atlas',
  schemeMode: 'indexed',
  displayName: 'Radiolarian Silica Atlas',
  description:
    'Nine varied radial microfossil specimens spread across an atlas plate, each built from nested silica cages, polygonal pores, and unequal needle-fine spines.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const logicalOffsetX = (width - logicalWidth) * 0.5;
    const logicalOffsetY = (height - logicalHeight) * 0.5;
    const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
    // The descriptor is a total two-dimensional specimen count, so canonical
    // count-based scaling is g². Resolve it from logical granularity so a larger
    // backing canvas retains the same finite specimen tuple/draw sequence.
    const specimenCount = Math.max(
      1,
      Math.round(
        getParam(options, paramDefs, 'specimenCount')
          * granularity
          * granularity,
      ),
    );
    const poreSides = Math.max(3, Math.round(getParam(options, paramDefs, 'poreSides')));
    const spineDensity = Math.max(4, Math.round(getParam(options, paramDefs, 'spineDensity')));
    const shellLayers = Math.max(1, Math.round(getParam(options, paramDefs, 'shellLayers')));

    const background = paletteAt(colorScheme, 0);
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const aspect = logicalWidth / Math.max(1, logicalHeight);
    const columns = Math.max(1, Math.ceil(Math.sqrt(specimenCount * aspect)));
    const rows = Math.max(1, Math.ceil(specimenCount / columns));
    const cellWidth = logicalWidth / columns;
    const cellHeight = logicalHeight / rows;
    const baseRadius = Math.max(1.4, Math.min(cellWidth, cellHeight) * 0.31);

    for (let specimen = 0; specimen < specimenCount; specimen++) {
      const column = specimen % columns;
      const row = Math.floor(specimen / columns);
      // Each specimen consumes the same six draws, independent of clipping.
      const rotation = rand() * TWO_PI;
      const phase = rand() * TWO_PI;
      const scale = 0.84 + rand() * 0.14;
      const offsetX = (rand() - 0.5) * cellWidth * 0.08;
      const offsetY = (rand() - 0.5) * cellHeight * 0.08;
      const variantShift = Math.floor(rand() * 3);
      const variant = (specimen + variantShift) % 3;
      const cx = logicalOffsetX + (column + 0.5) * cellWidth + offsetX;
      const cy = logicalOffsetY + (row + 0.5) * cellHeight + offsetY;
      const radius = baseRadius * scale;
      const silhouetteVertices = Math.max(8, spineDensity);
      const silica = paletteAt(colorScheme, 1 + (specimen % 3));
      const innerCage = paletteAt(colorScheme, 4 + (variant % 2));
      const spineColor = paletteAt(colorScheme, 6);
      const nucleus = paletteAt(colorScheme, 7);

      // Fine spines sit behind the cage. Every family has a different, fixed
      // length rhythm, so the atlas cannot collapse to cloned sunbursts.
      ctx.strokeStyle = withAlpha(spineColor, 0.82);
      ctx.lineWidth = Math.max(0.32, radius * 0.024);
      for (let spine = 0; spine < spineDensity; spine++) {
        const angle = rotation + (spine / spineDensity) * TWO_PI;
        const shellRadius = radius * radialFactor(angle, variant, phase);
        const rhythm = variant === 0
          ? (spine % 2 === 0 ? 0.38 : 0.22)
          : variant === 1
            ? (spine % 4 === 0 ? 0.7 : 0.2)
            : 0.24 + 0.34 * (0.5 + 0.5 * Math.sin(spine * 2.31 + phase));
        const startRadius = shellRadius * 0.82;
        const endRadius = shellRadius * (1.08 + rhythm);
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(angle) * startRadius, cy + Math.sin(angle) * startRadius);
        ctx.lineTo(cx + Math.cos(angle) * endRadius, cy + Math.sin(angle) * endRadius);
        ctx.stroke();
      }

      // A faint continuous silica membrane unifies the shell before the pore
      // windows are cut back to the substrate color.
      traceRadialPolygon(
        ctx,
        cx,
        cy,
        radius,
        silhouetteVertices,
        rotation,
        variant,
        phase,
      );
      ctx.fillStyle = withAlpha(silica, 0.24);
      ctx.fill();
      ctx.strokeStyle = silica;
      ctx.lineWidth = Math.max(0.45, radius * 0.045);
      ctx.stroke();

      // Concentric shells and radial rails make a true cage. Layer count is
      // literal: changing it adds/removes whole nested load-bearing shells.
      for (let layer = 1; layer <= shellLayers; layer++) {
        const layerRadius = radius * (0.22 + (layer / shellLayers) * 0.72);
        traceRadialPolygon(
          ctx,
          cx,
          cy,
          layerRadius,
          silhouetteVertices,
          rotation + layer * 0.045,
          variant,
          phase,
        );
        ctx.strokeStyle = withAlpha(layer % 2 === 0 ? innerCage : silica, 0.9);
        ctx.lineWidth = Math.max(0.32, radius * (0.025 + layer * 0.003));
        ctx.stroke();
      }

      // Rails leave the primary pore at its vertices, so poreSides is
      // countable at atlas scale instead of affecting only tiny cut-outs.
      // Dense spine settings add whole vertex-aligned rail fans rather than
      // breaking that pore-to-cage relationship.
      const railFans = Math.max(1, Math.round(spineDensity / (poreSides * 2)));
      const railCount = poreSides * railFans;
      ctx.strokeStyle = withAlpha(innerCage, 0.66);
      ctx.lineWidth = Math.max(0.28, radius * 0.018);
      for (let rail = 0; rail < railCount; rail++) {
        const angle = rotation + (rail / railCount) * TWO_PI;
        const outer = radius * 0.91 * radialFactor(angle, variant, phase);
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(angle) * radius * 0.14, cy + Math.sin(angle) * radius * 0.14);
        ctx.lineTo(cx + Math.cos(angle) * outer, cy + Math.sin(angle) * outer);
        ctx.stroke();
      }

      // Polygonal pore windows are distributed across each annular shell band.
      // Filling them with substrate makes them actual openings, not dot decals.
      for (let band = 1; band <= shellLayers; band++) {
        const bandRadius = radius * (0.18 + (band / (shellLayers + 1)) * 0.64);
        const poreCount = Math.max(5, Math.round(spineDensity * (0.34 + band * 0.09)));
        const poreRadius = Math.max(0.52, radius * (0.055 + band * 0.007));
        for (let pore = 0; pore < poreCount; pore++) {
          const angle = rotation
            + ((pore + (band % 2) * 0.5) / poreCount) * TWO_PI;
          const px = cx + Math.cos(angle) * bandRadius;
          const py = cy + Math.sin(angle) * bandRadius;
          traceRegularPolygon(
            ctx,
            px,
            py,
            poreRadius,
            poreSides,
            angle + phase * 0.13,
          );
          ctx.fillStyle = background;
          ctx.fill();
          ctx.strokeStyle = withAlpha(innerCage, 0.74);
          ctx.lineWidth = Math.max(0.24, radius * 0.012);
          ctx.stroke();
        }
      }

      // One large vertex-aligned primary pore makes the selected pore family
      // readable at native scale. A compact nucleus remains suspended inside
      // the opening, preserving the polyhedral specimen identity.
      traceRegularPolygon(
        ctx,
        cx,
        cy,
        radius * (0.19 + variant * 0.012),
        poreSides,
        rotation,
      );
      ctx.fillStyle = background;
      ctx.fill();
      ctx.strokeStyle = withAlpha(innerCage, 0.94);
      ctx.lineWidth = Math.max(0.4, radius * 0.022);
      ctx.stroke();

      traceRegularPolygon(
        ctx,
        cx,
        cy,
        radius * (0.052 + variant * 0.006),
        Math.max(3, poreSides - 3),
        rotation + phase * 0.05,
      );
      ctx.fillStyle = withAlpha(nucleus, 0.88);
      ctx.fill();
      ctx.strokeStyle = silica;
      ctx.lineWidth = Math.max(0.3, radius * 0.02);
      ctx.stroke();
    }
  },
};
