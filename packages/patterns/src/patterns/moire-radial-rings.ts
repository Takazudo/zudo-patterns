import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Ring spacing in px (before granularity fold) — drives the base concentric frequency.
  { type: 'slider', key: 'ringSpacing', label: 'Ring Spacing', min: 4, max: 28, step: 1, defaultValue: 10 },
  // Distance between the two superimposed ring centers — the moiré beat source.
  { type: 'slider', key: 'centerOffset', label: 'Center Offset', min: 4, max: 80, step: 1, defaultValue: 28 },
  // Stroke thickness of each ring as a fraction of the spacing.
  { type: 'slider', key: 'ringWeight', label: 'Ring Weight', min: 0.1, max: 0.9, step: 0.05, defaultValue: 0.5 },
];

/**
 * Moiré radial rings — two sets of concentric rings centered a short distance
 * apart. Where the two ring families overlap they beat against each other,
 * producing the classic moiré interference fringes.
 */
// scheme-mode: minimal-2
export const moireRadialRings: PatternGenerator = {
  name: 'moire-radial-rings',
  displayName: 'Moiré Radial Rings',
  description: 'Two offset concentric ring families that beat into moiré fringes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const ringSpacing = getParam(options, paramDefs, 'ringSpacing') / granularity;
    const centerOffset = getParam(options, paramDefs, 'centerOffset');
    const ringWeight = getParam(options, paramDefs, 'ringWeight');

    const inkIdx = Math.floor(rand() * fgColors.length);
    const ink = fgColors[inkIdx];

    // Two centers symmetric about the canvas center → growth stays center-rooted.
    const cx = width / 2;
    const cy = height / 2;
    const ax = cx - centerOffset / 2;
    const ay = cy;
    const bx = cx + centerOffset / 2;
    const by = cy;

    const maxR = Math.hypot(width, height);
    const data = ctx.getImageData(0, 0, width, height);
    const px = data.data;
    const bg = px.slice(0, 4);
    // Parse ink hex once.
    const r = parseInt(ink.slice(1, 3), 16);
    const g = parseInt(ink.slice(3, 5), 16);
    const b = parseInt(ink.slice(5, 7), 16);

    // Band half-width is a fraction of the HALF-cycle: min(p, S-p) tops out at
    // S/2, so scaling by S (not S/2) would make every pixel "in" once
    // ringWeight >= 0.5 and the XOR fringe would vanish (blank canvas).
    const half = (ringSpacing / 2) * ringWeight;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const da = Math.hypot(x - ax, y - ay);
        const db = Math.hypot(x - bx, y - by);
        // Ring membership: within the inked band of each family's spacing cycle.
        const pa = da % ringSpacing;
        const pb = db % ringSpacing;
        const inA = Math.min(pa, ringSpacing - pa) < half;
        const inB = Math.min(pb, ringSpacing - pb) < half;
        // XOR overlap creates the moiré fringe (also bound by maxR to keep field finite).
        if ((inA !== inB) && da < maxR && db < maxR) {
          const i = (y * width + x) * 4;
          px[i] = r;
          px[i + 1] = g;
          px[i + 2] = b;
          px[i + 3] = 255;
        } else {
          const i = (y * width + x) * 4;
          px[i] = bg[0];
          px[i + 1] = bg[1];
          px[i + 2] = bg[2];
          px[i + 3] = bg[3];
        }
      }
    }
    ctx.putImageData(data, 0, 0);
  },
};
