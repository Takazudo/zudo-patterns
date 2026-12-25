/**
 * tube-braid.ts — animated three-strand braid rope (animated GLSL pattern)
 *
 * GLSL Animated Patterns epic pgen#2637, batch 36 sub pgen#2645.
 *
 * Horizontal bands each carry a three-strand braid: three sinusoidal tube
 * centerlines phase-offset by 2π/3 weave across the band, and each strand's
 * depth (cos of its phase) decides over/under at crossings. A pixel's distance
 * to the front-most strand within radius drives a round cylinder shade
 * (sqrt(1-(d/r)^2)). A host-resolved `flowPhase` flows a highlight band along
 * the rope. The shader contains NO time math — flowPhase is host-resolved.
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
import { granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'tube-braid';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
const STRAND_PHASE = TWO_PI / 3;

// Tube radius as a fraction of band half-height.
const TUBE_RADIUS_FRAC = 0.42;
// flowPhase sweep depth for one seamless loop.
const FLOW_PERIOD = TWO_PI;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tubeRadius',
    label: 'Tube Radius',
    min: 0.6,
    max: 1.4,
    step: 0.02,
    defaultValue: 1,
  },
  // ── Structural sliders ────────────────────────────────────────────────────
  // All seedRandomize:false (0 PRNG draws; these twins don't call
  // randomizeDefaults) and not modulatable (structural geometry).
  //
  // Base braid-band count across the short edge (before granularity). Default
  // 4 ≡ old BASE_BANDS. Folded with granularity into u_bands.
  {
    type: 'slider',
    key: 'bands',
    label: 'Band Count',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 4,
  },
  // Strand swing amplitude as a fraction of band half-height. Default 0.6 ≡ old
  // SWING. Controls how far the three strands swing across the band.
  {
    type: 'slider',
    key: 'swing',
    label: 'Strand Swing',
    min: 0.2,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.6,
  },
  // Braid wavelength as a fraction of band height (how stretched the weave is).
  // Default 1.0 ≡ old BRAID_WAVELEN. Larger = more stretched-out braid.
  {
    type: 'slider',
    key: 'braidWavelen',
    label: 'Braid Wavelength',
    min: 0.4,
    max: 3,
    step: 0.05,
    defaultValue: 1,
  },
  {
    type: 'slider',
    key: 'flowPhase',
    label: 'Flow Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 sweeps flowPhase one full highlight period per 4s loop;
 * integer rate + one-period depth means the seam is invisible.
 */
const defaultModulations: Record<string, ParamModulation> = {
  flowPhase: {
    paramKey: 'flowPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [FLOW_PERIOD],
  },
};

/**
 * Resolve braid color/shade at band-local coords. gxw is the braid phase
 * coordinate (radians); ly is the band-local y in [-1, 1] (band center 0).
 */
function braidShade(
  gxw: number,
  ly: number,
  bandIdx: number,
  radius: number,
  flowPhase: number,
  swing: number,
  colors: [number, number, number][],
  bg: [number, number, number],
): [number, number, number] {
  let bestDepth = -2;
  let bestShade = 0;
  let bestStrand = -1;
  for (let k = 0; k < 3; k++) {
    const ph = gxw + k * STRAND_PHASE;
    const yc = swing * Math.sin(ph);
    const depth = Math.cos(ph); // front-most when largest
    const d = Math.abs(ly - yc);
    const t = d / radius;
    if (t < 1) {
      const shade = Math.sqrt(1 - t * t);
      // Front-most strand wins where strands overlap.
      if (depth > bestDepth) {
        bestDepth = depth;
        bestShade = shade;
        bestStrand = k;
      }
    }
  }
  if (bestStrand < 0) return bg;

  const ci = 1 + ((((bandIdx * 3 + bestStrand) % 7) + 7) % 7);
  const base = colors[ci];
  // Highlight flows along the rope (phase coordinate gxw) and brightens the
  // front-most strands; static = flowPhase 0.
  const depthLight = 0.5 + 0.5 * bestDepth; // front strands lighter
  const hi = 0.5 + 0.5 * Math.cos(gxw - flowPhase);
  const lit = bestShade * (0.4 + 0.35 * depthLight + 0.25 * hi);
  return [
    Math.round(base[0] * lit),
    Math.round(base[1] * lit),
    Math.round(base[2] * lit),
  ];
}

// scheme-mode: semantic — bg fills the field, fg pool shades the braid strands
export const tubeBraid: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tube Braid',
  description:
    'Three-strand braided rope of round 3D tubes swapping depth as they weave, with a flowing highlight',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': 3-strand loop with sin/cos/sqrt per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 6.5, composite_4_p75_ms: 13.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./tube-braid.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const bands = getParam(options, paramDefs, 'bands');
      const tubeRadius = getParam(options, paramDefs, 'tubeRadius');
      const flowPhase = getParam(options, paramDefs, 'flowPhase');
      const swing = getParam(options, paramDefs, 'swing');
      const braidWavelen = getParam(options, paramDefs, 'braidWavelen');
      // u_baseBands is the PRE-granularity band count; the shader needs it to
      // anchor the granularity zoom about the canvas center (see the .frag's
      // "Granularity Root Point" block). Uploaded with the SAME Math.fround order
      // as centeredCoord() so the u_modActive==0.0 static branch byte-matches
      // generate(). At granularity=1, u_bands === u_baseBands and the recenter
      // term vanishes (identity-at-1).
      return {
        u_bands: Math.fround(bands * granularity), // bands + granularity folded here
        u_baseBands: bands, // pre-granularity count, for center anchor
        u_tubeRadius: TUBE_RADIUS_FRAC * tubeRadius,
        u_flowPhase: flowPhase,
        u_swing: swing,
        u_braidWavelen: braidWavelen,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseBands = getParam(options, paramDefs, 'bands');
    const radius = TUBE_RADIUS_FRAC * getParam(options, paramDefs, 'tubeRadius');
    const flowPhase = getParam(options, paramDefs, 'flowPhase');
    const swing = getParam(options, paramDefs, 'swing');
    const braidWavelen = getParam(options, paramDefs, 'braidWavelen');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    // The braid lattice coordinate (in band-spacing units) is anchored about the
    // canvas CENTER so the granularity knob scales the braid symmetrically
    // instead of growing it out of the top-left corner. centeredCoord folds the
    // (g−1)-shaped recenter in the SAME float32 order as the .frag GPU idiom; at
    // granularity=1 it reduces to (px/minDim)*bands exactly. minDim is the short
    // edge — the axis the pattern normalises by. pos.y indexes the band; pos.x
    // drives the braid phase coordinate gxw.
    const minDim = Math.min(width, height);
    const fr = Math.fround;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const { wx, wy } = centeredCoord(
          x,
          y,
          width,
          height,
          minDim,
          baseBands,
          granularity,
        );
        const bandIdx = Math.floor(wy);
        const ly = fr(fr(wy - fr(bandIdx + 0.5)) * 2.0); // [-1, 1]
        const gxw = fr(fr(wx / braidWavelen) * TWO_PI);
        const [r, g, b] = braidShade(
          gxw,
          ly,
          bandIdx,
          radius,
          flowPhase,
          swing,
          colors,
          bg,
        );
        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
