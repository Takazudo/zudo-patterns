import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'waveCycles',
    label: 'Wave Cycles',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'ringSpacing',
    label: 'Ring Spacing',
    min: 0.4,
    max: 2.5,
    step: 0.1,
    defaultValue: 1.2,
  },
  {
    type: 'slider',
    key: 'pulseDepth',
    label: 'Pulse Depth',
    min: 0.2,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam(),
];

/**
 * diamond-lattice-pulse-wave — a regular diamond (rhombus) lattice in which a
 * concentric wave of swelling and shrinking ripples outward from the canvas
 * centre. Each diamond's scale is driven by sin(phase − distance·spacing), so
 * rings of large and small diamonds travel out from the middle like a pond
 * ripple. Unlike `pulsing-diamond-grid` (one synchronized pulse) the swell here
 * is radial and traveling.
 *
 * Motion: phase advances whole turns over the 4s loop → t=0 ≡ t=4s (seamless).
 * No phase bias is needed: the traveling ring means t=0 and t=2 are spatially
 * distinct (the wave front sits at different radii), so the half-loop frames
 * never coincide.
 */
// scheme-mode: indexed — concentric diamond rings cycle through fgColors by distance ring index
export const diamondLatticePulseWave: PatternGenerator = {
  name: 'diamond-lattice-pulse-wave',
  displayName: 'Diamond Lattice Pulse Wave',
  description: 'A diamond lattice with rings of swelling and shrinking rhombuses rippling outward from the centre like a pond wave',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const waveCycles = Math.round(getParam(options, paramDefs, 'waveCycles'));
    const ringSpacing = getParam(options, paramDefs, 'ringSpacing');
    const pulseDepth = getParam(options, paramDefs, 'pulseDepth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, waveCycles);

    // Diamond half-diagonals (regular rhombus); granularity shrinks/grows the cell.
    const cell = Math.max(8, Math.min(width, height) / (8 * granularity));
    const hw = cell;
    const hh = cell;
    const stepX = hw;
    const stepY = hh;

    // Anchor the lattice about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, stepX);
    const { oy } = centeredGridOrigin(width, height, stepY);

    const cols = Math.ceil(width / stepX) + 4;
    const rows = Math.ceil(height / stepY) + 4;

    const cx = width / 2;
    const cy = height / 2;
    const diag = Math.hypot(width, height) / 2;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        // Half-drop diamond lattice: odd rows shift half a cell so diamonds tessellate.
        const px = c * stepX + ox + (((r & 1) === 0) ? 0 : stepX / 2);
        const py = r * stepY + oy;
        if (px < -hw * 2 || px > width + hw * 2 || py < -hh * 2 || py > height + hh * 2) continue;

        // Normalised distance from centre drives the traveling radial wave.
        const dist = Math.hypot(px - cx, py - cy) / diag;
        const ring = Math.round(dist / 0.12);
        const swell = Math.sin(phase - dist * Math.PI * 4 * ringSpacing);
        const scale = 1 + swell * pulseDepth;
        const sw = hw * scale;
        const sh = hh * scale;

        ctx.fillStyle = palette[((ring % palette.length) + palette.length) % palette.length];
        ctx.beginPath();
        ctx.moveTo(px, py - sh);
        ctx.lineTo(px + sw, py);
        ctx.lineTo(px, py + sh);
        ctx.lineTo(px - sw, py);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
