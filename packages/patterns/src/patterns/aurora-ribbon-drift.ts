/**
 * aurora-ribbon-drift.ts — animated GLSL pattern: a drifting aurora ribbon
 *
 * Foundations family, animated. A single broad horizontal ribbon of aurora
 * light, its vertical centre-line warped by fbm and drifting sideways, with a
 * soft glow above and below. Distinct from `aurora` (many vertical curtains):
 * this is one wide ribbon snaking across a dark sky. Motion comes from a
 * host-resolved `driftPhase`; NO time math in the shader.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, hexToRgb, paletteAt, createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'aurora-ribbon-drift';
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Vertical thickness of the ribbon glow (in canvas heights).
  {
    type: 'slider',
    key: 'thickness',
    label: 'Ribbon Thickness',
    min: 0.05,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.18,
  },
  // How far fbm warps the ribbon centre-line vertically.
  {
    type: 'slider',
    key: 'waviness',
    label: 'Waviness',
    min: 0,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.16,
  },
  // Horizontal fbm frequency (ripples along the ribbon) before granularity.
  {
    type: 'slider',
    key: 'rippleScale',
    label: 'Ripple Scale',
    min: 0.5,
    max: 6,
    step: 0.1,
    defaultValue: 2.5,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Sideways drift in radians. Host pre-resolves modulation; NO time math in the
  // shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -TWO_PI,
    max: TWO_PI,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1, depth=2π drifts the ribbon sideways through one full
 * cycle per 4s loop, snaking it back to the start at the loop boundary.
 */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

const RIBBON_INDICES = [5, 6, 3, 4];

// scheme-mode: semantic — dark-sky bg (palette[0]) + ribbon glow from fg pool
export const auroraRibbonDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Aurora Ribbon Drift',
  description: 'A single broad aurora ribbon snaking across a dark sky, drifting sideways',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': multi-octave fbm sampled per pixel + glow compositing.
  perfScore: {
    reference: { isolated_p75_ms: 4.5, composite_4_p75_ms: 9.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./aurora-ribbon-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const thickness = getParam(options, paramDefs, 'thickness');
      const waviness = getParam(options, paramDefs, 'waviness');
      const rippleScale = getParam(options, paramDefs, 'rippleScale');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');

      return {
        u_thickness: thickness,
        u_waviness: waviness,
        u_rippleScale: rippleScale * granularity, // granularity folded into fbm
        u_driftPhase: driftPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const thickness = getParam(options, paramDefs, 'thickness');
    const waviness = getParam(options, paramDefs, 'waviness');
    const rippleScale = getParam(options, paramDefs, 'rippleScale') * granularity;
    const driftPhase = getParam(options, paramDefs, 'driftPhase');

    const noise = createNoise2D(rand);

    const [bgR, bgG, bgB] = hexToRgb(paletteAt(colorScheme, 0));
    const ribbonColors: [number, number, number][] = RIBBON_INDICES.map((i) =>
      hexToRgb(paletteAt(colorScheme, i)),
    );
    const nRibbon = ribbonColors.length;

    const drift = Math.sin(driftPhase) * 0.5;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = y / Math.max(1, height - 1); // 0 top, 1 bottom
      for (let x = 0; x < width; x++) {
        const u = x / Math.max(1, width - 1);

        // fbm-warped ribbon centre-line, drifting sideways.
        const warp = fbm(noise, u * rippleScale + drift, driftPhase * 0.15, 5) * waviness;
        const centre = 0.5 + warp;
        const dist = Math.abs(v - centre);

        // Soft glow falloff away from the centre-line.
        const glow = Math.max(0, 1 - dist / thickness);
        const intensity = Math.max(0, Math.min(1, glow * glow));

        // Ribbon colour cycles along its length (by u + drift).
        const bandRaw = Math.floor((u * rippleScale + drift) % nRibbon);
        const bucket = ((bandRaw % nRibbon) + nRibbon) % nRibbon;

        const [cr, cg, cb] = ribbonColors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = Math.round(bgR + (cr - bgR) * intensity);
        data[idx + 1] = Math.round(bgG + (cg - bgG) * intensity);
        data[idx + 2] = Math.round(bgB + (cb - bgB) * intensity);
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
