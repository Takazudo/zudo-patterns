import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'depthLayers',
    label: 'Depth Layers',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    // Vertical offset per depth step (px at granularity 1) — controls how far
    // each receding silhouette copy is pushed down, the cliff-face overhang.
    type: 'slider',
    key: 'depthOffset',
    label: 'Depth Offset',
    min: 2,
    max: 30,
    step: 1,
    defaultValue: 12,
  },
  {
    // Per-step darkening of receding copies — far copies fade toward bg.
    type: 'slider',
    key: 'depthFalloff',
    label: 'Depth Falloff',
    min: 0.05,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.22,
  },
  {
    // Roughness of each band's top silhouette ridge.
    type: 'slider',
    key: 'ridgeRoughness',
    label: 'Ridge Roughness',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/**
 * Strata Stack — horizontal geological strata bands. Each band is a stack of
 * offset silhouette copies (a rough ridge profile) receding downward and
 * darkening with depth, so each band reads as a cliff face / rock shelf with
 * overhang. Drawn back-to-front: far/faint copies first, near/bright last.
 */
// scheme-mode: semantic — bg + per-band strata color (depth-shaded copies) from fg pool
export const strataStack: PatternGenerator = {
  name: 'strata-stack',
  displayName: 'Strata Stack',
  description: 'Horizontal rock strata, each band a stack of offset silhouette copies forming a cliff-face depth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const bandCount = Math.max(2, Math.round(getParam(options, paramDefs, 'bandCount')));
    const depthLayers = Math.max(1, Math.round(getParam(options, paramDefs, 'depthLayers')));
    const granularity = getParam(options, paramDefs, 'granularity');
    const depthOffset = getParam(options, paramDefs, 'depthOffset') / granularity;
    const depthFalloff = getParam(options, paramDefs, 'depthFalloff');
    const ridgeRoughness = getParam(options, paramDefs, 'ridgeRoughness');

    const bandHeight = height / bandCount;
    // Ridge sample columns across width — extend +4 so right edge never gaps.
    const ridgeCols = Math.max(4, Math.ceil(width / (bandHeight * 0.6))) + 4;
    const colW = width / (ridgeCols - 4);

    for (let b = -1; b < bandCount; b++) {
      const baseY = b * bandHeight + bandHeight;
      // Pre-roll the ridge profile for this band (unconditional rand consumption).
      const ridge: number[] = [];
      for (let i = 0; i <= ridgeCols; i++) {
        ridge.push((rand() * 2 - 1) * bandHeight * 0.5 * ridgeRoughness);
      }
      const color = fgColors[((b % fgColors.length) + fgColors.length) % fgColors.length];

      // Draw the stack back-to-front: deepest (d = depthLayers-1) first/faintest.
      for (let d = depthLayers - 1; d >= 0; d--) {
        const yShift = d * depthOffset;
        const fade = depthFalloff * d;
        // Far copies fade toward background by blending alpha; near copy solid.
        const copyColor = d === 0 ? color : darken(color, Math.min(0.85, fade));
        ctx.fillStyle = d === 0 ? copyColor : withAlpha(copyColor, Math.max(0.35, 1 - d * 0.12));

        ctx.beginPath();
        ctx.moveTo(-colW * 2, height + bandHeight);
        let x = -colW * 2;
        for (let i = 0; i <= ridgeCols; i++) {
          const ridgeY = baseY + yShift + ridge[i];
          ctx.lineTo(x, ridgeY);
          x += colW;
        }
        ctx.lineTo(width + colW * 2, height + bandHeight);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
