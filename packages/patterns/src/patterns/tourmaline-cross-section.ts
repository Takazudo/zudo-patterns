import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'crystalCount',
    label: 'Crystal Count',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'zones',
    label: 'Color Zones',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'sides',
    label: 'Prism Sides',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'rimDarkness',
    label: 'Zone Rim',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.45,
  },
  granularityParam(),
];

/**
 * Tourmaline Cross-Section — sliced gemstone prisms with concentric colour zoning.
 *
 * A tourmaline crystal cut across its long axis reveals a rounded-triangular
 * (trigonal) prism with sharply banded concentric colour zones — the classic
 * "watermelon" pink-core / green-rind look. Each scattered crystal is drawn as
 * nested, slightly-rotated regular polygons stepping inward, each zone a distinct
 * palette colour with a darkened separating rim, capped by a glassy highlight.
 */
// scheme-mode: semantic — bg + concentric polygon zones from fg pool
export const tourmalineCrossSection: PatternGenerator = {
  name: 'tourmaline-cross-section',
  displayName: 'Tourmaline Cross-Section',
  description:
    'Sliced gem prisms with concentric watermelon-style colour zoning — rounded-triangular crystals nest distinct banded zones inward, each ringed by a darkened rim and topped with a glassy facet highlight.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCount = getParam(options, paramDefs, 'crystalCount');
    const zones = getParam(options, paramDefs, 'zones');
    const sides = getParam(options, paramDefs, 'sides');
    const rimDarkness = getParam(options, paramDefs, 'rimDarkness');

    // Count-based granularity: more, smaller crystals as granularity rises.
    const crystalCount = Math.max(2, Math.floor(baseCount * granularity * granularity));
    const minDim = Math.min(width, height);
    const baseRadius = (minDim / 2.6) / granularity;

    // Helper: trace a regular polygon path (caller fills/strokes).
    const polyPath = (cx: number, cy: number, r: number, rot: number) => {
      ctx.beginPath();
      for (let s = 0; s < sides; s++) {
        const a = rot + (s / sides) * Math.PI * 2;
        const px = cx + Math.cos(a) * r;
        const py = cy + Math.sin(a) * r;
        if (s === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    };

    // Build crystal records first (rand() consumed unconditionally), then draw
    // back-to-front by radius so larger slices sit behind smaller ones.
    type Crystal = { x: number; y: number; radius: number; rot: number; colorBase: number };
    const crystals: Crystal[] = [];
    for (let i = 0; i < crystalCount; i++) {
      const x = rand() * width;
      const y = rand() * height;
      const radius = baseRadius * (0.5 + rand() * 0.85);
      const rot = rand() * Math.PI * 2;
      const colorBase = Math.floor(rand() * fgColors.length);
      crystals.push({ x, y, radius, rot, colorBase });
    }
    crystals.sort((a, b) => b.radius - a.radius);

    for (const cr of crystals) {
      const { x, y, radius, rot, colorBase } = cr;
      // Draw zones outermost → innermost (painter's algorithm within a crystal).
      for (let z = 0; z < zones; z++) {
        const t = 1 - z / zones; // 1 at outer rim, shrinking inward
        const r = radius * t;
        if (r < 0.6) break;
        const zoneColor = fgColors[(colorBase + z) % fgColors.length];

        polyPath(x, y, r, rot);
        ctx.fillStyle = withAlpha(zoneColor, 0.92);
        ctx.fill();

        // Darkened rim separating this zone from the next inner one.
        polyPath(x, y, r, rot);
        ctx.lineWidth = Math.max(0.5, radius * 0.02);
        ctx.strokeStyle = withAlpha(darken(zoneColor, rimDarkness), 0.7);
        ctx.stroke();
      }

      // Glassy facet highlight: a small bright polygon offset toward one edge.
      const hlColor = fgColors[(colorBase + zones) % fgColors.length];
      polyPath(x - radius * 0.12, y - radius * 0.12, radius * 0.18, rot);
      ctx.fillStyle = withAlpha(hlColor, 0.45);
      ctx.fill();
    }

    // Faint cool sheen unifying the polished slab.
    ctx.fillStyle = withAlpha(darken(bg, 0.1), 0.05);
    ctx.fillRect(0, 0, width, height);
  },
};
