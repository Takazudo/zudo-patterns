import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'hexRadius',
    label: 'Hex Radius',
    min: 5,
    max: 16,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'pulseCycles',
    label: 'Pulse Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * hex-mosaic-pulse — a honeycomb mosaic of hexagonal tiles whose brightness
 * pulses in concentric rings radiating from the center, so a glowing ripple
 * expands outward through the hex lattice and loops.
 *
 * Motion: a tile's brightness is a cosine of (its ring distance from center −
 * loopPhase); the bright band moves outward each cycle. Hex centers are fixed —
 * only the lighting ripples. rand is unused here (fully deterministic geometry).
 */
// scheme-mode: indexed — hexagons keep palette colors; a brightness ripple expands
export const hexMosaicPulse: PatternGenerator = {
  name: 'hex-mosaic-pulse',
  displayName: 'Hex Mosaic Pulse',
  description: 'A honeycomb mosaic where hexagon brightness pulses in concentric rings, sending a glowing ripple expanding outward from the center each loop',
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
    const hexRadius = getParam(options, paramDefs, 'hexRadius');
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    const R = Math.max(4, Math.round(hexRadius / granularity));
    const hexW = Math.sqrt(3) * R;
    const hexV = 1.5 * R;

    const phase = loopPhase(options.timeSec, 4, pulseCycles);

    const cx = width / 2;
    const cy = height / 2;
    const maxDist = Math.hypot(width / 2, height / 2);
    // Ring band wavelength: a few rings across the canvas radius.
    const k = (2 * Math.PI * 2.5) / Math.max(1, maxDist);

    const drawHex = (x: number, y: number, color: string): void => {
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 180) * (60 * i - 30);
        const hx = x + R * Math.cos(a);
        const hy = y + R * Math.sin(a);
        if (i === 0) ctx.moveTo(hx, hy);
        else ctx.lineTo(hx, hy);
      }
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    };

    const rows = Math.ceil(height / hexV) + 4;
    const cols = Math.ceil(width / hexW) + 4;
    for (let r = -2; r < rows; r++) {
      const y = r * hexV;
      const rowShift = r % 2 === 0 ? 0 : hexW / 2;
      for (let c = -2; c < cols; c++) {
        const x = c * hexW + rowShift;
        const dist = Math.hypot(x - cx, y - cy);
        const base = palette[((r * 7 + c) % palette.length + palette.length) % palette.length];
        const b = Math.cos(dist * k - phase); // -1..1, ring expands as phase grows
        const color = b >= 0 ? lighten(base, b * 0.55) : darken(base, -b * 0.4);
        drawHex(x, y, color);
      }
    }
  },
};
