/**
 * rangoli-spoke-wheel.ts — radial rangoli spoke wheel whose color spokes spin
 * (animated GLSL pattern).
 *
 * indian-sea family, batch basic-184 (pgen#2997).
 *
 * Rangoli is the South-Asian floor art of radial symmetric motifs. Here the
 * canvas is carved into angular spokes around the center; each spoke is colored
 * by its angular index, and a modulatable `spinPhase` shifts the spoke→palette
 * mapping so the colored spokes appear to rotate around the wheel. The shader
 * contains NO time math — `spinPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'rangoli-spoke-wheel';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

// Base spoke count around the wheel. Folded by granularity (busier = more
// spokes). Spoke gap / hub radius / color rate are structural sliders below.
const BASE_SPOKES = 12;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ───────────────────────────────────────────────────────
  // Angular spin phase added to the spoke→palette mapping. Host pre-resolves it
  // (resolveModulatedParams runs before buildUniforms/generate). NO time math in
  // the shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'spinPhase',
    label: 'Spin Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ─────────────
  // Spoke gap as a fraction of the angular cell — larger = thinner spokes.
  {
    type: 'slider',
    key: 'spokeGap',
    label: 'Spoke Gap',
    min: 0,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.25,
  },
  // Hub radius (in short-edge units) — the empty center disc of the rangoli.
  {
    type: 'slider',
    key: 'hubRadius',
    label: 'Hub Radius',
    min: 0,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.06,
  },
  // Palette bands per spoke — how fast color cycles around the wheel.
  {
    type: 'slider',
    key: 'colorRate',
    label: 'Color Rate',
    min: 0.2,
    max: 3,
    step: 0.05,
    defaultValue: 1,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps spinPhase by one full spoke period per 4s loop,
 * so the colored spokes rotate continuously around the wheel and wrap
 * seamlessly. Integer rate guarantees the LFO returns to its start value at loop
 * end.
 */
const defaultModulations: Record<string, ParamModulation> = {
  spinPhase: {
    paramKey: 'spinPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — wheel spokes cycle through palette[0..7]
export const rangoliSpokeWheel: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Rangoli Spoke Wheel',
  description: 'Radial rangoli wheel spinning color spokes around the center — minimal GPU cost',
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
    loadFragSource: () => import('./rangoli-spoke-wheel.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const spinPhase = getParam(options, paramDefs, 'spinPhase');
      const spokeGap = getParam(options, paramDefs, 'spokeGap');
      const hubRadius = getParam(options, paramDefs, 'hubRadius');
      const colorRate = getParam(options, paramDefs, 'colorRate');

      return {
        u_spokes: BASE_SPOKES * granularity,
        u_spinPhase: spinPhase,
        u_spokeGap: spokeGap,
        u_hubRadius: hubRadius,
        u_colorRate: colorRate,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const spokes = BASE_SPOKES * granularity;
    const spinPhase = getParam(options, paramDefs, 'spinPhase');
    const spokeGap = getParam(options, paramDefs, 'spokeGap');
    const hubRadius = getParam(options, paramDefs, 'hubRadius');
    const colorRate = getParam(options, paramDefs, 'colorRate');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [br, bg, bb] = colors[0];

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;

        const radius = Math.sqrt(px * px + py * py);
        const angle = Math.atan2(py, px);

        // Angular spoke cell index + fractional position within the cell.
        const ang01 = angle / TWO_PI + 0.5;
        const spokeF = ang01 * spokes;
        const spokeIdx = Math.floor(spokeF);
        const spokeFrac = spokeF - spokeIdx;

        const idx = (y * width + x) * 4;
        // Outside the hub disc AND inside the spoke body (not the gap).
        if (radius > hubRadius && spokeFrac >= spokeGap * 0.5 && spokeFrac <= 1 - spokeGap * 0.5) {
          const bandRaw = Math.floor(spokeIdx * colorRate + spinPhase);
          const bucket = ((bandRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
          const [cr, cg, cb] = colors[bucket];
          data[idx] = cr;
          data[idx + 1] = cg;
          data[idx + 2] = cb;
        } else {
          data[idx] = br;
          data[idx + 1] = bg;
          data[idx + 2] = bb;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
