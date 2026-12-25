/**
 * tide-bathymetry-pulse.ts — pulsing concentric depth zones (animated GLSL pattern)
 *
 * Maps & Terrain family, batch basic-194 (epic pgen#2960).
 *
 * Renders sea-floor bathymetry as concentric depth contours radiating from the
 * canvas center, banded into discrete depth zones (floor → palette bucket). A
 * modulatable phase param (`tidePhase`) shifts the depth offset so the zone
 * boundaries breathe in and out like a tide rising and falling. The shader
 * contains NO time math: `tidePhase` is host-resolved per frame.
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

const PATTERN_NAME = 'tide-bathymetry-pulse';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tidePhase',
    label: 'Tide Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Number of concentric depth zones per unit radius.
  {
    type: 'slider',
    key: 'depthZones',
    label: 'Depth Zones',
    min: 2,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  // Radial-ripple amplitude — wobbles the otherwise-circular zone rings.
  {
    type: 'slider',
    key: 'rippleAmp',
    label: 'Ripple Amount',
    min: 0,
    max: 1,
    step: 0.02,
    defaultValue: 0.25,
  },
  // Angular wobble frequency of the ripple term.
  {
    type: 'slider',
    key: 'rippleFreq',
    label: 'Ripple Frequency',
    min: 1,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  tidePhase: {
    paramKey: 'tidePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1], // sine in/out → tide rises and falls, seamless at loop end
  },
};

// scheme-mode: indexed — depth zones cycle through palette[0..7]
export const tideBathymetryPulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tide Bathymetry Pulse',
  description: 'Concentric sea-floor depth zones pulsing like a rising and falling tide',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one sqrt + atan + sin + floor per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./tide-bathymetry-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const tidePhase = getParam(options, paramDefs, 'tidePhase');
      const depthZones = getParam(options, paramDefs, 'depthZones');
      const rippleAmp = getParam(options, paramDefs, 'rippleAmp');
      const rippleFreq = getParam(options, paramDefs, 'rippleFreq');

      return {
        u_depthZones: depthZones * granularity, // depthZones + granularity folded
        u_tidePhase: tidePhase,
        u_rippleAmp: rippleAmp,
        u_rippleFreq: rippleFreq,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const depthZones = getParam(options, paramDefs, 'depthZones');
    const zones = depthZones * granularity;

    const tidePhase = getParam(options, paramDefs, 'tidePhase');
    const rippleAmp = getParam(options, paramDefs, 'rippleAmp');
    const rippleFreq = getParam(options, paramDefs, 'rippleFreq');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;

        const r = Math.sqrt(px * px + py * py);
        const angle = Math.atan2(py, px);

        // Ripple wobbles the radius so depth rings are not perfect circles.
        const ripple = rippleAmp * Math.sin(angle * rippleFreq);
        const depth = (r + ripple) * zones + tidePhase;

        const band = Math.floor(depth);
        const bucket = ((band % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
