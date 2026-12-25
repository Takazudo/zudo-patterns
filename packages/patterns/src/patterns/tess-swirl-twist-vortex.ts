/**
 * tess-swirl-twist-vortex.ts — swirling vortex tessellation (animated GLSL twin)
 *
 * Structure Patterns +20 epic pgen#2956, sub pgen#2962 (Tessellations & Tilings +8 animated).
 *
 * A granularity-scaled square grid; each tile is bucketed by a swirl coordinate
 * (angle about the canvas center plus a radius-dependent twist), so the palette
 * spirals into a vortex. A host-resolved phase (`twistPhase`) rotates the whole
 * spiral. Radial about center. NO time math in the shader.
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

const PATTERN_NAME = 'tess-swirl-twist-vortex';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
const BASE_TILE = 46;

const paramDefs: ParamDef[] = [
  // Motion carrier — swirl rotation in turns. Default 0 = static.
  {
    type: 'slider',
    key: 'twistPhase',
    label: 'Twist Phase',
    min: -4,
    max: 4,
    step: 0.001,
    defaultValue: 0,
  },
  // Structural: how much radius twists the angular bands (spiral tightness).
  {
    type: 'slider',
    key: 'twistAmount',
    label: 'Twist Amount',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0.35,
  },
  // Structural: number of angular arms around the vortex.
  {
    type: 'slider',
    key: 'arms',
    label: 'Arms',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  twistPhase: {
    paramKey: 'twistPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full rotation per loop → seamless swirl
  },
};

// scheme-mode: indexed — vortex arms cycle through palette[0..7]
export const tessSwirlTwistVortex: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tess Swirl Twist Vortex',
  description: 'Tessellation whose palette spirals into a rotating vortex about the center',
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
    loadFragSource: () => import('./tess-swirl-twist-vortex.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const twistPhase = getParam(options, paramDefs, 'twistPhase');
      const twistAmount = getParam(options, paramDefs, 'twistAmount');
      const arms = getParam(options, paramDefs, 'arms');
      return {
        u_tileSize: BASE_TILE / granularity,
        u_twistPhase: twistPhase,
        u_twistAmount: twistAmount,
        u_arms: arms,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const twistPhase = getParam(options, paramDefs, 'twistPhase');
    const twistAmount = getParam(options, paramDefs, 'twistAmount');
    const arms = getParam(options, paramDefs, 'arms');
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
      const ty = (Math.floor(y / tileSize) + 0.5) * tileSize;
      for (let x = 0; x < width; x++) {
        const tx = (Math.floor(x / tileSize) + 0.5) * tileSize;

        const dx = tx - cx;
        const dy = ty - cy;
        const angle = Math.atan2(dy, dx);
        const rTiles = Math.sqrt(dx * dx + dy * dy) / tileSize;

        // Swirl: angular fraction twisted by radius, plus rotation phase.
        const a01 = angle / TWO_PI + 0.5;
        const swirl = (a01 + rTiles * twistAmount + twistPhase) * arms;
        const bucketRaw = Math.floor(swirl);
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
