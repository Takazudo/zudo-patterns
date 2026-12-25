/**
 * tube-knot.ts — animated interlaced Celtic-knot tubes (animated GLSL pattern)
 *
 * GLSL Animated Patterns epic pgen#2637, batch 36 sub pgen#2645.
 *
 * Two diagonal tube families (slope +1 and slope -1) cross to form a Celtic
 * lattice. At each crossing the over/under choice alternates by a checkerboard
 * parity of the crossing cell, so the strands interlace. A pixel's distance to
 * the nearer diagonal centerline (with over/under resolving overlaps) drives a
 * round cylinder shade (sqrt(1-(d/r)^2)). A host-resolved `flowPhase` flows a
 * highlight band along the diagonals. The shader contains NO time math.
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

const PATTERN_NAME = 'tube-knot';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
const SQRT1_2 = Math.SQRT1_2; // 1/√2

// Tube radius as a fraction of the diagonal spacing.
const TUBE_RADIUS_FRAC = 0.34;
// flowPhase sweep depth for one seamless loop.
const FLOW_PERIOD = TWO_PI;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tubeRadius',
    label: 'Tube Radius',
    min: 0.5,
    max: 1.4,
    step: 0.02,
    defaultValue: 1,
  },
  // ── Structural sliders ────────────────────────────────────────────────────
  // seedRandomize:false (0 PRNG draws; no randomizeDefaults), not modulatable.
  //
  // Base diagonal-spacing count across the short edge (before granularity) —
  // the knot's lattice complexity. Default 7 ≡ old BASE_DIAG. Folded with
  // granularity into u_diag.
  {
    type: 'slider',
    key: 'diag',
    label: 'Lattice Density',
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 7,
  },
  // Angular frequency of the flowing highlight along the diagonal. Default 1.4 ≡
  // old FLOW_FREQ. Controls highlight band density.
  {
    type: 'slider',
    key: 'flowFreq',
    label: 'Highlight Frequency',
    min: 0.5,
    max: 5,
    step: 0.1,
    defaultValue: 1.4,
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
 * integer rate + one-period depth keeps the seam invisible.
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
 * Resolve knot color/shade at diagonal coords. u = (gx+gy)/√2 (slope -1 family
 * axis), v = (gx-gy)/√2 (slope +1 family axis). Distances to nearest line in
 * each family; over/under by checkerboard parity of the crossing cell.
 */
function knotShade(
  gx: number,
  gy: number,
  radius: number,
  flowPhase: number,
  flowFreq: number,
  colors: [number, number, number][],
  bg: [number, number, number],
): [number, number, number] {
  // Rotate into diagonal axes.
  const u = (gx + gy) * SQRT1_2; // index axis for slope -1 strands
  const v = (gx - gy) * SQRT1_2; // index axis for slope +1 strands

  const lineU = Math.round(u);
  const dU = Math.abs(u - lineU); // distance to nearest slope(-1) strand
  const lineV = Math.round(v);
  const dV = Math.abs(v - lineV); // distance to nearest slope(+1) strand

  const inU = dU < radius;
  const inV = dV < radius;
  if (!inU && !inV) return bg;

  // Over/under by checkerboard parity of the crossing cell (lineU + lineV).
  const parity = (((lineU + lineV) % 2) + 2) % 2;
  const uOver = parity === 0;

  let useU: boolean;
  if (inU && inV) {
    useU = uOver;
  } else {
    useU = inU;
  }

  let d: number, along: number, strand: number, fam: number;
  if (useU) {
    d = dU;
    along = v; // run along the strand's free axis
    strand = lineU;
    fam = 0;
  } else {
    d = dV;
    along = u;
    strand = lineV;
    fam = 1;
  }

  const t = d / radius;
  const shade = t < 1 ? Math.sqrt(1 - t * t) : 0;
  if (shade <= 0) return bg;

  const ci = 1 + ((((strand * 2 + fam) % 7) + 7) % 7);
  const base = colors[ci];
  const overLight = useU === uOver && inU && inV ? 0.15 : 0.0; // over strands lighter
  const hi = 0.5 + 0.5 * Math.cos(along * flowFreq - flowPhase);
  const lit = shade * (0.55 + 0.45 * hi + overLight);
  return [
    Math.round(Math.min(255, base[0] * lit)),
    Math.round(Math.min(255, base[1] * lit)),
    Math.round(Math.min(255, base[2] * lit)),
  ];
}

// scheme-mode: semantic — bg fills the field, fg pool shades the knot strands
export const tubeKnot: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tube Knot',
  description:
    'Interlaced Celtic-knot lattice of round 3D tubes crossing diagonally over/under, with a flowing highlight',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': two diagonal distance fields + sqrt shading + highlight.
  perfScore: {
    reference: { isolated_p75_ms: 5.5, composite_4_p75_ms: 11.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./tube-knot.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const diag = getParam(options, paramDefs, 'diag');
      const tubeRadius = getParam(options, paramDefs, 'tubeRadius');
      const flowPhase = getParam(options, paramDefs, 'flowPhase');
      const flowFreq = getParam(options, paramDefs, 'flowFreq');
      // u_baseDiag is the PRE-granularity lattice density; the shader needs it to
      // anchor the granularity zoom about the canvas center (see the .frag's
      // "Granularity Root Point" block). Uploaded with the SAME Math.fround order
      // as centeredCoord() so the u_modActive==0.0 static branch byte-matches
      // generate(). At granularity=1, u_diag === u_baseDiag and the recenter term
      // vanishes (identity-at-1).
      return {
        u_diag: Math.fround(diag * granularity), // diag + granularity folded here
        u_baseDiag: diag, // pre-granularity density, for center anchor
        u_tubeRadius: TUBE_RADIUS_FRAC * tubeRadius,
        u_flowPhase: flowPhase,
        u_flowFreq: flowFreq,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseDiag = getParam(options, paramDefs, 'diag');
    const radius = TUBE_RADIUS_FRAC * getParam(options, paramDefs, 'tubeRadius');
    const flowPhase = getParam(options, paramDefs, 'flowPhase');
    const flowFreq = getParam(options, paramDefs, 'flowFreq');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    // The diagonal lattice grid coordinate (in spacing units) is anchored about
    // the canvas CENTER so the granularity knob scales the knot symmetrically
    // instead of growing it out of the top-left corner. centeredCoord folds the
    // (g−1)-shaped recenter in the SAME float32 order as the .frag GPU idiom; at
    // granularity=1 it reduces to (x/minDim)*diag exactly. minDim is the short
    // edge — the axis the pattern normalises by.
    const minDim = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const { wx: gx, wy: gy } = centeredCoord(
          x,
          y,
          width,
          height,
          minDim,
          baseDiag,
          granularity,
        );
        const [r, g, b] = knotShade(gx, gy, radius, flowPhase, flowFreq, colors, bg);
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
