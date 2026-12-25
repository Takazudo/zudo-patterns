/**
 * tess-radial-ripple-rings.ts — radial ripple-ring tessellation (animated GLSL twin)
 *
 * Structure Patterns +20 epic pgen#2956, sub pgen#2962 (Tessellations & Tilings +8 animated).
 *
 * A granularity-scaled square grid; each tile is bucketed by its quantized radial
 * distance from the canvas center, forming concentric ring bands across the
 * tessellation. A host-resolved phase (`ripplePhase`) scrolls the rings outward
 * so ripples emanate from the center. Radial → already center-rooted. NO time
 * math in the shader.
 *
 * Modelled on depth-tunnel-round.{ts,frag}.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'tess-radial-ripple-rings';

const PALETTE_SIZE = 8;
const BASE_TILE = 46;

const paramDefs: ParamDef[] = [
  // Motion carrier — outward ring scroll. Default 0 = static.
  {
    type: 'slider',
    key: 'ripplePhase',
    label: 'Ripple Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural: ring band thickness in tiles (smaller = denser rings).
  {
    type: 'slider',
    key: 'ringDensity',
    label: 'Ring Density',
    min: 0.1,
    max: 1.5,
    step: 0.01,
    defaultValue: 0.5,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  ripplePhase: {
    paramKey: 'ripplePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE], // one full ring-band cycle per loop → seamless ripple
  },
};

// scheme-mode: indexed — ring bands cycle through palette[0..7]
export const tessRadialRippleRings: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tess Radial Ripple Rings',
  description: 'Tessellation bucketed into concentric ring bands rippling out from the center',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./tess-radial-ripple-rings.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const ripplePhase = getParam(options, paramDefs, 'ripplePhase');
      const ringDensity = getParam(options, paramDefs, 'ringDensity');
      return {
        u_tileSize: BASE_TILE / granularity,
        u_ripplePhase: ripplePhase,
        u_ringDensity: ringDensity,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const ripplePhase = getParam(options, paramDefs, 'ripplePhase');
    const ringDensity = getParam(options, paramDefs, 'ringDensity');
    const tileSize = BASE_TILE / granularity;

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const cx = width / 2;
    const cy = height / 2;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // Quantize to tile centers so the field reads as discrete tiles, not smooth rings.
      const ty = (Math.floor(y / tileSize) + 0.5) * tileSize;
      for (let x = 0; x < width; x++) {
        const tx = (Math.floor(x / tileSize) + 0.5) * tileSize;

        const dx = tx - cx;
        const dy = ty - cy;
        const rTiles = Math.sqrt(dx * dx + dy * dy) / tileSize;

        const ring = rTiles * ringDensity - ripplePhase;
        const bucketRaw = Math.floor(ring);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr;
        data[idx + 1] = cg;
        data[idx + 2] = cb;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
