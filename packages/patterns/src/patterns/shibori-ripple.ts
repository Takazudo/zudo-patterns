/**
 * shibori-ripple.ts — Japanese tie-dye ripple (shibori 絞り) with concentric
 * ripple motion (animated GLSL pattern).
 *
 * Batch F: Sky, Water & Snow — japanese-manga (pgen#3033).
 *
 * Shibori (絞り) is the bound-resist tie-dye craft: cloth pinched and bound at
 * knot points blooms into concentric CRINKLED rings radiating from each knot.
 * Here a fixed lattice of knot centres each emits concentric rings; the ring
 * radius is crinkled by an angular cosine so the rings crimp irregularly (the
 * hand-bound look). A host-resolved `ripple` phase shifts the ring bands
 * radially so the dye blooms breathe in and out. NO time math in the shader;
 * ripple is host-resolved per frame; default 0 = static.
 *
 * Distinct from water/wave twins: rings radiate from MULTIPLE bound knot points
 * and the ring edges are CRINKLED (crimped tie-dye), not smooth concentric
 * water ripples, crests, or stripes.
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

const PATTERN_NAME = 'shibori-ripple';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'ripple',
    label: 'Ripple',
    min: -4,
    max: 4,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ──
  {
    type: 'slider',
    key: 'knotSpacing',
    label: 'Knot Spacing',
    min: 80,
    max: 400,
    step: 1,
    defaultValue: 200,
  },
  {
    type: 'slider',
    key: 'ringWidth',
    label: 'Ring Width',
    min: 8,
    max: 60,
    step: 1,
    defaultValue: 22,
  },
  {
    type: 'slider',
    key: 'crinkle',
    label: 'Crinkle',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.45,
  },
  {
    type: 'slider',
    key: 'crimps',
    label: 'Crimp Count',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 7,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 oscillates `ripple` through one full cycle per 4s loop, so
 * the concentric dye rings breathe radially in and out. Integer rate → seamless
 * loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  ripple: {
    paramKey: 'ripple',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — concentric rings cycle through palette[0..7]
export const shiboriRipple: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Shibori Ripple',
  description: 'Crinkled concentric tie-dye rings blooming from bound knot points',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel polar math + a couple of cos()/floor() ops, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: 1.8 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./shibori-ripple.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const ripple = getParam(options, paramDefs, 'ripple');
      const knotSpacing = getParam(options, paramDefs, 'knotSpacing');
      const ringWidth = getParam(options, paramDefs, 'ringWidth');
      const crinkle = getParam(options, paramDefs, 'crinkle');
      const crimps = getParam(options, paramDefs, 'crimps');
      return {
        u_ripple: ripple,
        u_knotSpacing: knotSpacing / granularity,
        u_ringWidth: ringWidth / granularity,
        u_crinkle: crinkle,
        u_crimps: crimps,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const knotSpacing = getParam(options, paramDefs, 'knotSpacing') / granularity;
    const ringWidth = getParam(options, paramDefs, 'ringWidth') / granularity;
    const ripple = getParam(options, paramDefs, 'ripple');
    const crinkle = getParam(options, paramDefs, 'crinkle');
    const crimps = getParam(options, paramDefs, 'crimps');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const ks = Math.max(knotSpacing, 1);
    const rw = Math.max(ringWidth, 1);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // Knot lattice cell + local offset to the cell-centre knot.
      const knotY = (Math.floor(y / ks) + 0.5) * ks;
      for (let x = 0; x < width; x++) {
        const knotX = (Math.floor(x / ks) + 0.5) * ks;
        const dx = x - knotX;
        const dy = y - knotY;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const ang = Math.atan2(dy, dx);

        // Crinkled radius: the ring distance is perturbed by an angular cosine so
        // the rings crimp irregularly (the hand-bound tie-dye look).
        const crinkleR = dist + crinkle * rw * Math.cos(crimps * ang);
        // Ring band index, shifted radially by the ripple phase (breathing bloom).
        const bucketRaw = Math.floor(crinkleR / rw + ripple);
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
