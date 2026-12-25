import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'blobCount',
    label: 'Blob Count',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'cells',
    label: 'Field Resolution',
    min: 16,
    max: 64,
    step: 1,
    defaultValue: 36,
  },
  {
    type: 'slider',
    key: 'falloff',
    label: 'Blob Softness',
    min: 0.5,
    max: 3,
    step: 0.05,
    defaultValue: 1.4,
  },
  // Granularity scales the field sampling resolution (smoothness).
  granularityParam({ label: 'Field Granularity' }),
];

/**
 * Mesh-gradient blobs — several soft colored blobs of light placed at random
 * anchor points, their influence blended smoothly across the field (a
 * weighted color mesh). The modern "mesh gradient" background look.
 */
// scheme-mode: semantic — N fg blob colors blended over a fg base
export const meshBlobFoundationWash: PatternGenerator = {
  name: 'mesh-blob-foundation-wash',
  displayName: 'Mesh Blob Foundation Wash',
  description: 'Soft colored blobs blended into a smooth mesh gradient',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const blobCount = Math.max(2, Math.round(getParam(options, paramDefs, 'blobCount')));
    const baseCells = Math.max(8, Math.round(getParam(options, paramDefs, 'cells')));
    const falloff = getParam(options, paramDefs, 'falloff');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Base color underneath the mesh; consume rand() unconditionally.
    const baseIdx = Math.floor(rand() * fgColors.length);
    const baseColor = fgColors[baseIdx % fgColors.length];

    // Build blob anchors with positions and colors. Each blob consumes a
    // fixed set of rand() draws so the sequence is stable.
    type Blob = { x: number; y: number; r: number; color: string };
    const blobs: Blob[] = [];
    for (let i = 0; i < blobCount; i++) {
      const bx = rand();
      const by = rand();
      const br = 0.25 + rand() * 0.4;
      const colorIdx = Math.floor(rand() * fgColors.length);
      blobs.push({
        x: bx * width,
        y: by * height,
        r: br * Math.min(width, height),
        color: fgColors[(colorIdx + 1) % fgColors.length],
      });
    }

    // Field resolution scaled by granularity.
    const cells = Math.max(8, Math.round(baseCells * granularity));
    const cw = width / cells;
    const ch = height / cells;
    const maxDist = Math.hypot(width, height);

    for (let cy = 0; cy < cells; cy++) {
      for (let cx = 0; cx < cells; cx++) {
        const px = (cx + 0.5) * cw;
        const py = (cy + 0.5) * ch;
        // Accumulate inverse-distance-weighted blend toward each blob.
        let color = baseColor;
        for (const b of blobs) {
          const d = Math.hypot(px - b.x, py - b.y) / maxDist;
          const norm = Math.min(1, d / (b.r / maxDist));
          const w = Math.pow(1 - norm, falloff);
          if (w > 0) color = lerpColor(color, b.color, w);
        }
        ctx.fillStyle = color;
        ctx.fillRect(
          Math.floor(cx * cw),
          Math.floor(cy * ch),
          Math.ceil(cw) + 1,
          Math.ceil(ch) + 1,
        );
      }
    }
  },
};
