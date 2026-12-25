/**
 * iso-cube-wave-roll.ts — isometric height-field of cube columns rolling on a
 * diagonal sine wave (animated GLSL pattern).
 *
 * 3D & Dimensional family, batch basic-174 (animated CPU↔GPU twin).
 *
 * Each pixel maps to an isometric (2:1) lattice cell. A travelling diagonal sine
 * wave assigns each cell a "height" band; the band index selects a palette colour
 * and a vertical-position shade so the field reads as a grid of extruded cubes
 * rolling toward the viewer. Motion comes from the modulatable `rollPhase` param;
 * the shader contains NO time math — rollPhase is host-resolved per frame.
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

const PATTERN_NAME = 'iso-cube-wave-roll';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Phase added to the travelling diagonal wave. Host pre-resolves modulation
  // into this value before buildUniforms / generate(). Default MUST be 0
  // (neutral = static output). The shader contains NO time math.
  {
    type: 'slider',
    key: 'rollPhase',
    label: 'Roll Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false ⇒ 0 PRNG draws, not modulatable) ──
  // Isometric lattice cell count across the canvas. Folded with granularity.
  {
    type: 'slider',
    key: 'gridDensity',
    label: 'Grid Density',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 9,
  },
  // Spatial frequency of the diagonal height wave (radians per cell).
  {
    type: 'slider',
    key: 'waveFreq',
    label: 'Wave Frequency',
    min: 0.1,
    max: 2,
    step: 0.05,
    defaultValue: 0.6,
  },
  // Vertical-shade contrast across the cube height (0 = flat, higher = deeper).
  {
    type: 'slider',
    key: 'faceShade',
    label: 'Face Shade',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  rollPhase: {
    paramKey: 'rollPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full wave period per 4s loop → seamless diagonal roll
  },
};

// scheme-mode: indexed — height bands cycle through palette[0..7]
export const isoCubeWaveRoll: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Iso Cube Wave Roll',
  description: 'Isometric cube columns rolling on a travelling diagonal sine wave',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of floor()/sin() ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./iso-cube-wave-roll.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const rollPhase = getParam(options, paramDefs, 'rollPhase');
      const gridDensity = getParam(options, paramDefs, 'gridDensity');
      const waveFreq = getParam(options, paramDefs, 'waveFreq');
      const faceShade = getParam(options, paramDefs, 'faceShade');

      // Uniform order matches 'uniform float …' in iso-cube-wave-roll.frag.
      return {
        u_divisions: gridDensity * granularity, // gridDensity + granularity folded
        u_rollPhase: rollPhase,
        u_waveFreq: waveFreq,
        u_faceShade: faceShade,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDensity = getParam(options, paramDefs, 'gridDensity');
    const divisions = gridDensity * granularity;
    const rollPhase = getParam(options, paramDefs, 'rollPhase');
    const waveFreq = getParam(options, paramDefs, 'waveFreq');
    const faceShade = getParam(options, paramDefs, 'faceShade');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const maxDim = Math.max(width, height);
    const cell = maxDim / Math.max(2, divisions);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const cy = (y - height / 2) / cell;
      for (let x = 0; x < width; x++) {
        const cx = (x - width / 2) / cell;

        // Isometric lattice indices (2:1 inverse projection).
        const ic = Math.floor(cx + cy * 2);
        const ir = Math.floor(cy * 2 - cx);

        // Travelling diagonal height wave.
        const wave = 0.5 + 0.5 * Math.sin((ic + ir) * waveFreq + rollPhase);

        // Height band coordinate → hard floor() bucket (matches GPU static branch).
        const band = ic + ir + Math.floor(wave * 4);
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Vertical shade by within-cell fraction so cubes read as extruded.
        const frac = cy - Math.floor(cy);
        const dark = 1 - faceShade * frac;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr * dark;
        data[idx + 1] = cg * dark;
        data[idx + 2] = cb * dark;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
