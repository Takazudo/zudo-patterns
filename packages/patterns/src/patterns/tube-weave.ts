/**
 * tube-weave.ts — animated orthogonal over/under woven tubes (basketweave 3D)
 *
 * GLSL Animated Patterns epic pgen#2637, batch 36 sub pgen#2645.
 *
 * Horizontal and vertical round tubes interlace in a basketweave: at each
 * crossing the over/under choice flips by a checkerboard parity of the tube
 * indices, so the strands appear woven. Each pixel's distance to the nearer
 * relevant tube centerline drives a round cylinder shade (sqrt(1-(d/r)^2)).
 * A host-resolved `flowPhase` flows a highlight band along each tube. The
 * shader contains NO time math — flowPhase is host-resolved per frame.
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

const PATTERN_NAME = 'tube-weave';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

// Tube radius as a fraction of the tube spacing.
const TUBE_RADIUS_FRAC = 0.34;
// flowPhase sweep depth for one seamless loop (one full highlight cycle).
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
  // Base tube-spacing count across the short edge (before granularity). Default
  // 8 ≡ old BASE_TUBES. seedRandomize:false → 0 PRNG draws, not modulatable
  // (structural). Folded with granularity into u_tubes.
  {
    type: 'slider',
    key: 'tubes',
    label: 'Tube Count',
    min: 3,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  // Angular frequency of the flowing highlight along the tube (radians per
  // tube-spacing unit). Default 1.6 ≡ old FLOW_FREQ. Controls the highlight band
  // density. seedRandomize:false, not modulatable (structural texture).
  {
    type: 'slider',
    key: 'flowFreq',
    label: 'Highlight Frequency',
    min: 0.5,
    max: 5,
    step: 0.1,
    defaultValue: 1.6,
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
 * Sawtooth LFO at rate=1 sweeps flowPhase over one full highlight period per 4s
 * loop; integer rate + one-period depth returns to the start value at the seam.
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
 * Resolve woven-tube color/shade at grid coords (gx, gy) in tube-spacing units.
 * Horizontal tubes run along y = integer rows; vertical tubes along x = integer
 * columns. Over/under chosen by checkerboard parity of (col + row).
 */
function weaveShade(
  gx: number,
  gy: number,
  radius: number,
  flowPhase: number,
  flowFreq: number,
  colors: [number, number, number][],
  bg: [number, number, number],
): [number, number, number] {
  // Nearest horizontal tube center row + distance.
  const row = Math.round(gy);
  const dH = Math.abs(gy - row);
  // Nearest vertical tube center col + distance.
  const col = Math.round(gx);
  const dV = Math.abs(gx - col);

  const inH = dH < radius;
  const inV = dV < radius;
  if (!inH && !inV) return bg;

  // Over/under: even parity → horizontal over, odd → vertical over.
  const parity = (((row + col) % 2) + 2) % 2;
  const horizOver = parity === 0;

  // Decide which tube this pixel belongs to.
  let useHoriz: boolean;
  if (inH && inV) {
    useHoriz = horizOver;
  } else {
    useHoriz = inH;
  }

  let d: number, along: number, strand: number;
  if (useHoriz) {
    d = dH;
    along = gx; // arc-length runs along x for horizontal tubes
    strand = row;
  } else {
    d = dV;
    along = gy;
    strand = col;
  }

  const t = d / radius;
  const shade = t < 1 ? Math.sqrt(1 - t * t) : 0;
  if (shade <= 0) return bg;

  const ci = 1 + ((((strand * 2 + (useHoriz ? 0 : 1)) % 7) + 7) % 7);
  const base = colors[ci];
  const hi = 0.5 + 0.5 * Math.cos(along * flowFreq - flowPhase);
  const lit = shade * (0.55 + 0.45 * hi);
  return [
    Math.round(base[0] * lit),
    Math.round(base[1] * lit),
    Math.round(base[2] * lit),
  ];
}

// scheme-mode: semantic — bg fills the field, fg pool shades the woven tubes
export const tubeWeave: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tube Weave',
  description:
    'Orthogonal round pipes woven basketweave-style with over/under depth and a flowing highlight',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': two distance fields + sqrt shading + flow highlight per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 5.5, composite_4_p75_ms: 11.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./tube-weave.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const tubes = getParam(options, paramDefs, 'tubes');
      const tubeRadius = getParam(options, paramDefs, 'tubeRadius');
      const flowPhase = getParam(options, paramDefs, 'flowPhase');
      const flowFreq = getParam(options, paramDefs, 'flowFreq');
      // u_baseTubes is the PRE-granularity tube count; the shader needs it to
      // anchor the granularity zoom about the canvas center (see the .frag's
      // "Granularity Root Point" block). Uploaded with the SAME Math.fround order
      // as centeredCoord() so the u_modActive==0.0 static branch byte-matches
      // generate(). At granularity=1, u_tubes === u_baseTubes and the recenter
      // term vanishes (identity-at-1).
      return {
        u_tubes: Math.fround(tubes * granularity), // tubes + granularity folded here
        u_baseTubes: tubes, // pre-granularity count, for center anchor
        u_tubeRadius: TUBE_RADIUS_FRAC * tubeRadius,
        u_flowPhase: flowPhase,
        u_flowFreq: flowFreq,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseTubes = getParam(options, paramDefs, 'tubes');
    const radius = TUBE_RADIUS_FRAC * getParam(options, paramDefs, 'tubeRadius');
    const flowPhase = getParam(options, paramDefs, 'flowPhase');
    const flowFreq = getParam(options, paramDefs, 'flowFreq');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    // The tube grid coordinate (in spacing units) is anchored about the canvas
    // CENTER so the granularity knob scales the weave symmetrically instead of
    // growing it out of the top-left corner. centeredCoord folds the (g−1)-shaped
    // recenter in the SAME float32 order as the .frag GPU idiom; at granularity=1
    // it reduces to (x/minDim)*tubes exactly. minDim is the short edge — the axis
    // the pattern normalises by.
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
          baseTubes,
          granularity,
        );
        const [r, g, b] = weaveShade(gx, gy, radius, flowPhase, flowFreq, colors, bg);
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
