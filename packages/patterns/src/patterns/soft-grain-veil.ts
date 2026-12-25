import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Strength of the per-cell brightness jitter — higher = grainier film texture.
  { type: 'slider', key: 'grain', label: 'Grain', min: 0.02, max: 0.25, step: 0.01, defaultValue: 0.08 },
  // Subtle gradient lean across the field that the grain rides on top of.
  { type: 'slider', key: 'tilt', label: 'Tilt', min: 0, max: 0.3, step: 0.02, defaultValue: 0.1, advanced: true },
  // Granularity sets the grain cell size — higher = coarser, chunkier grain.
  granularityParam({ label: 'Grain Size' }),
];

/**
 * Soft Grain Veil — a flat base overlaid with a fine field of brightness-jittered
 * cells, like the speckle of photographic film grain, riding a faint directional
 * tint. A textured-but-calm neutral backdrop.
 */
// scheme-mode: minimal-2 — flat bg base with grain modulated toward one fg tint
export const softGrainVeil: PatternGenerator = {
  name: 'soft-grain-veil',
  displayName: 'Soft Grain Veil',
  description: 'Flat base overlaid with a fine field of brightness-jittered film-grain cells riding a faint tint',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const grain = getParam(options, paramDefs, 'grain');
    const tilt = getParam(options, paramDefs, 'tilt');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity sets the grain cell edge — bigger granularity = coarser grain.
    const cell = Math.max(1, Math.round(2 * granularity));
    const cols = Math.ceil(width / cell);
    const rows = Math.ceil(height / cell);

    // Seeded tint color the grain shifts toward (consume rand() unconditionally).
    const tintIdx = Math.floor(rand() * fgColors.length);
    const [baseR, baseG, baseB] = hexToRgb(bg);
    const [tintR, tintG, tintB] = hexToRgb(fgColors[tintIdx % fgColors.length]);
    const tiltDir = rand() < 0.5 ? -1 : 1;

    for (let ry = 0; ry < rows; ry++) {
      for (let rx = 0; rx < cols; rx++) {
        // Per-cell jitter plus a gentle directional tilt across the field.
        const j = (rand() - 0.5) * 2 * grain;
        const lean = tiltDir * tilt * (rx / cols - 0.5);
        const m = 1 + j + lean;
        // Mix base toward tint slightly so grain carries palette warmth/coolness.
        const mix = Math.min(0.25, Math.abs(j) * 1.5);
        const r = Math.max(0, Math.min(255, (baseR * (1 - mix) + tintR * mix) * m));
        const g = Math.max(0, Math.min(255, (baseG * (1 - mix) + tintG * mix) * m));
        const b = Math.max(0, Math.min(255, (baseB * (1 - mix) + tintB * mix) * m));
        ctx.fillStyle = `rgb(${r | 0}, ${g | 0}, ${b | 0})`;
        ctx.fillRect(rx * cell, ry * cell, cell, cell);
      }
    }
  },
};
