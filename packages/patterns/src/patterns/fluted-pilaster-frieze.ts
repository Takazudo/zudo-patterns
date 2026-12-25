import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'shaftWidth',
    label: 'Shaft Width',
    type: 'slider',
    min: 14,
    max: 64,
    step: 1,
    defaultValue: 30,
  },
  {
    // Number of concave flutes carved into each column shaft.
    key: 'fluteCount',
    label: 'Flutes per Shaft',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    // Width of the raised fillet ridge separating adjacent shafts.
    key: 'filletWidth',
    label: 'Fillet Width',
    type: 'slider',
    min: 0,
    max: 8,
    step: 1,
    defaultValue: 3,
  },
  {
    // Depth of the modelled light→shadow gradient across each flute.
    key: 'reliefDepth',
    label: 'Relief Depth',
    type: 'slider',
    min: 0,
    max: 0.85,
    step: 0.05,
    defaultValue: 0.55,
  },
  granularityParam(),
];

/**
 * Fluted Pilaster Frieze — a colonnade of vertical column shafts, each carved
 * with parallel concave flutes shaded light-to-shadow to fake the rounded
 * channel, separated by raised fillet ridges. Classical Doric/Ionic shaft
 * fluting rendered as a seamless vertical-stripe relief.
 */
// scheme-mode: semantic — bg + shaft/flute colors from fg pool
export const flutedPilasterFrieze: PatternGenerator = {
  name: 'fluted-pilaster-frieze',
  displayName: 'Fluted Pilaster Frieze',
  description:
    'Colonnade of vertical column shafts carved with concave flutes, each shaded light-to-shadow to model the rounded channel and parted by raised fillet ridges — classical pilaster fluting.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const fluteCount = Math.max(2, Math.round(getParam(options, paramDefs, 'fluteCount')));
    const filletWidth = getParam(options, paramDefs, 'filletWidth');
    const reliefDepth = getParam(options, paramDefs, 'reliefDepth');
    const shaftWidth = Math.max(8, getParam(options, paramDefs, 'shaftWidth') / granularity);

    // Per-seed color picks (consumed unconditionally for PRNG stability).
    const shaftPick = Math.floor(rand() * fgColors.length);
    const ridgePick = Math.floor(rand() * fgColors.length);
    const shaftColor = fgColors[shaftPick % fgColors.length];
    const ridgeColor = fgColors[(ridgePick + 1) % fgColors.length];
    // Highlight/shadow endpoints model the carved channel (toward white / black).
    const highlight = lerpColor(shaftColor, '#ffffff', reliefDepth);
    const shadow = lerpColor(shaftColor, '#000000', reliefDepth);

    const fluteWidth = shaftWidth / fluteCount;
    // Sub-slice each flute so the concave gradient reads smoothly.
    const slices = Math.max(3, Math.ceil(fluteWidth / 2));

    const cols = Math.ceil(width / shaftWidth) + 4;
    // Anchor the shaft phase about the canvas center (granularity root point).
    const { ox } = centeredGridOrigin(width, height, shaftWidth);

    for (let col = -2; col < cols; col++) {
      const shaftX = col * shaftWidth + ox;
      if (shaftX > width + shaftWidth || shaftX < -shaftWidth) continue;

      for (let f = 0; f < fluteCount; f++) {
        const fluteX = shaftX + f * fluteWidth;
        for (let s = 0; s < slices; s++) {
          // u runs 0..1 across the flute; concave channel is bright at the
          // edges, deepest shadow at the trough — a raised-cosine profile.
          const u = (s + 0.5) / slices;
          const curve = Math.sin(u * Math.PI); // 0 at edges, 1 at center
          const color = lerpColor(highlight, shadow, curve);
          ctx.fillStyle = color;
          const x0 = fluteX + (s / slices) * fluteWidth;
          const sliceW = fluteWidth / slices + 1;
          ctx.fillRect(x0, -2, sliceW, height + 4);
        }
      }

      // Raised fillet ridge between this shaft and the next.
      if (filletWidth > 0) {
        ctx.fillStyle = ridgeColor;
        ctx.fillRect(shaftX + shaftWidth - filletWidth / 2, -2, filletWidth, height + 4);
      }
    }
  },
};
