/**
 * check-ripple-warp.ts — a checkerboard warped by a concentric ripple that
 * travels outward from the center (animated GLSL pattern). checks-plaids batch
 * (basic-145, pgen#2944).
 *
 * Each pixel's checker-cell coordinate is displaced radially by a sine of its
 * distance from center, so the rigid grid bulges into rings. A sawtooth LFO
 * advances `phase` by one full 2π wave per 4s loop, so the rings travel
 * outward endlessly and seamlessly. NO time math in the shader — `phase` is
 * host-resolved per frame.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'check-ripple-warp';
const PALETTE_SIZE = 8;
const BASE_CELL = 40;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  // Motion carrier — ripple phase in radians. Default 0 (neutral = static).
  {
    type: 'slider',
    key: 'phase',
    label: 'Ripple Phase',
    min: -12.566,
    max: 12.566,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'amp',
    label: 'Ripple Amount',
    min: 0,
    max: 3,
    step: 0.05,
    defaultValue: 1.2,
  },
  {
    type: 'slider',
    key: 'freq',
    label: 'Ripple Frequency',
    min: 0.2,
    max: 2,
    step: 0.05,
    defaultValue: 0.6,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Check Color',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps `phase` through one full 2π wave per 4s loop, so the rings
 * march outward and wrap exactly at the loop boundary.
 */
const defaultModulations: Record<string, ParamModulation> = {
  phase: {
    paramKey: 'phase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [Math.PI * 2],
  },
};

// scheme-mode: minimal-2 — bg + one fg check color, grid warps in rings
export const checkRippleWarp: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Check Ripple Warp',
  description: 'A checkerboard warped by concentric ripples travelling outward from the center',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'medium': a length + sin + divide per pixel (more than a plain check).
  perfScore: {
    reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: 1.8 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./check-ripple-warp.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const phase = getParam(options, paramDefs, 'phase');
      const amp = getParam(options, paramDefs, 'amp');
      const freq = getParam(options, paramDefs, 'freq');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_phase: phase,
        u_amp: amp,
        u_freq: freq,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const phase = getParam(options, paramDefs, 'phase');
    const amp = getParam(options, paramDefs, 'amp');
    const freq = getParam(options, paramDefs, 'freq');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx = Math.min(fgIndex + 1, PALETTE_SIZE - 1);

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const recenter = fr(baseCellScale / cellScale);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpyBase = fr(fr(y - cy) + fr(cy * recenter));
      const rely = fr(fr(y - cy) / cellScale);
      for (let x = 0; x < width; x++) {
        const wpxBase = fr(fr(x - cx) + fr(cx * recenter));
        const relx = fr(fr(x - cx) / cellScale);

        const dist = fr(Math.sqrt(fr(relx * relx + rely * rely)));
        const warp = fr(amp * fr(Math.sin(fr(fr(dist * freq) - phase))));
        const dirx = dist > 0.0001 ? fr(relx / dist) : 0;
        const diry = dist > 0.0001 ? fr(rely / dist) : 0;

        const cellfx = fr(fr(wpxBase / cellScale) + fr(dirx * warp));
        const cellfy = fr(fr(wpyBase / cellScale) + fr(diry * warp));

        const parity = (((Math.floor(cellfx) + Math.floor(cellfy)) % 2) + 2) % 2;
        const idx = parity === 0 ? 0 : litIdx;

        const [r, g, b] = colors[idx];
        const o = (y * width + x) * 4;
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = b;
        data[o + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
