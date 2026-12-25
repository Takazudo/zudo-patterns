import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Base radial band width in px (before granularity fold).
  { type: 'slider', key: 'bandWidth', label: 'Band Width', min: 4, max: 28, step: 1, defaultValue: 11 },
  // Phase shift applied to the band cycle as a function of angle — the op-art drift.
  { type: 'slider', key: 'angularShift', label: 'Angular Shift', min: 0, max: 6, step: 0.25, defaultValue: 2.5 },
  // Number of angular sectors that step the phase.
  { type: 'slider', key: 'sectors', label: 'Sectors', min: 2, max: 24, step: 1, defaultValue: 8 },
];

/**
 * Op-art concentric shift — concentric bands whose phase is offset per angular
 * sector, so the rings appear to spiral and pulse in a Bridget-Riley op-art
 * manner depending on the viewing position.
 */
// scheme-mode: minimal-2
export const opArtConcentricShift: PatternGenerator = {
  name: 'op-art-concentric-shift',
  displayName: 'Op-Art Concentric Shift',
  description: 'Concentric bands phase-shifted per angular sector for an op-art pulse',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandWidth = getParam(options, paramDefs, 'bandWidth') / granularity;
    const angularShift = getParam(options, paramDefs, 'angularShift');
    const sectors = Math.max(2, Math.round(getParam(options, paramDefs, 'sectors')));

    const aIdx = Math.floor(rand() * fgColors.length);
    const bIdx = (aIdx + 1 + Math.floor(rand() * (fgColors.length - 1))) % fgColors.length;
    const colA = fgColors[aIdx];
    const colB = fgColors[bIdx];

    const cx = width / 2;
    const cy = height / 2;
    const data = ctx.createImageData(width, height);
    const px = data.data;
    const rgbA = [parseInt(colA.slice(1, 3), 16), parseInt(colA.slice(3, 5), 16), parseInt(colA.slice(5, 7), 16)];
    const rgbB = [parseInt(colB.slice(1, 3), 16), parseInt(colB.slice(3, 5), 16), parseInt(colB.slice(5, 7), 16)];

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const d = Math.hypot(dx, dy);
        // Quantize angle into sectors and step the radial phase per sector.
        const ang = Math.atan2(dy, dx) + Math.PI;
        const sector = Math.floor((ang / (Math.PI * 2)) * sectors);
        const shifted = d + sector * angularShift;
        const useA = Math.floor(shifted / bandWidth) % 2 === 0;
        const rgb = useA ? rgbA : rgbB;
        const i = (y * width + x) * 4;
        px[i] = rgb[0];
        px[i + 1] = rgb[1];
        px[i + 2] = rgb[2];
        px[i + 3] = 255;
      }
    }
    ctx.putImageData(data, 0, 0);
  },
};
