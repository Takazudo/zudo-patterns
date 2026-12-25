/**
 * orb-planet-rings.ts — shaded planets each with a thin drifting elliptical ring
 *
 * GLSL Animated Patterns epic pgen#2637, batch 38 (orbs), sub pgen#2647.
 *
 * A grid of analytically-shaded planets (no raymarch): inside each cell's
 * circle z = sqrt(1 - r^2), N = (x, y, z), Lambert + specular. Around each
 * planet a thin elliptical ring (vertically squashed to read as a tilted disc)
 * is drawn as an annulus in elliptical coordinates, with a bright segment that
 * drifts around the ring driven by the modulatable `orbitPhase`. Shader has NO
 * time math.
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

const PATTERN_NAME = 'orb-planet-rings';

const TWO_PI = Math.PI * 2;

const BASE_CELL = 160;

const LIGHT: [number, number, number] = [
  0.5773502691896258,
  0.5773502691896258,
  0.5773502691896258,
];

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'radius',
    label: 'Planet Radius',
    min: 0.3,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.5,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────
  // Orbit phase (radians) — the angular position of the bright ring segment.
  // Default MUST be 0 (neutral = static output, Convention 2).
  {
    type: 'slider',
    key: 'orbitPhase',
    label: 'Orbit Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ────────────────────────────────────────────────────
  // Promoted ring-geometry constants. seedRandomize:false ⇒ 0 PRNG draws, not
  // varied per seed; NOT modulatable (structural — the bright segment motion is
  // carried by orbitPhase). Defaults (1.5 / 0.18 / 3.0) reproduce the old
  // RING_R / RING_HALF / RING_SQUASH constants.
  //
  // Elliptical radius the ring sits at (in unit-disc space).
  {
    type: 'slider',
    key: 'ringRadius',
    label: 'Ring Radius',
    min: 1.1,
    max: 2.5,
    step: 0.05,
    defaultValue: 1.5,
  },
  // Half-thickness of the ring band.
  {
    type: 'slider',
    key: 'ringWidth',
    label: 'Ring Width',
    min: 0.05,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.18,
  },
  // Vertical squash factor — how tilted the disc reads.
  {
    type: 'slider',
    key: 'ringSquash',
    label: 'Ring Tilt',
    min: 1,
    max: 6,
    step: 0.1,
    defaultValue: 3,
  },
  // ── B-type granularity = planet density ───────────────────────────────────
  granularityParam(),
];

/**
 * A sine LFO at rate=1 sweeps orbitPhase over one full 2π cycle per 4s loop, so
 * the bright ring segment drifts all the way around. Integer rate ⇒ seamless.
 */
const defaultModulations: Record<string, ParamModulation> = {
  orbitPhase: {
    paramKey: 'orbitPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: indexed — planet + ring brightness map across palette[1..7]
export const orbPlanetRings: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Orb Planet Rings',
  description: 'Shaded planets each ringed by a thin drifting elliptical band',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': per-pixel sphere shading + elliptical ring math (atan, length).
  perfScore: {
    reference: { isolated_p75_ms: 6.5, composite_4_p75_ms: 13.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./orb-planet-rings.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const radius = getParam(options, paramDefs, 'radius');
      const orbitPhase = getParam(options, paramDefs, 'orbitPhase');
      const ringRadius = getParam(options, paramDefs, 'ringRadius');
      const ringWidth = getParam(options, paramDefs, 'ringWidth');
      const ringSquash = getParam(options, paramDefs, 'ringSquash');
      return {
        u_cell: BASE_CELL / granularity, // granularity folded here
        u_radius: radius,
        u_orbitPhase: orbitPhase,
        u_ringRadius: ringRadius,
        u_ringWidth: ringWidth,
        u_ringSquash: ringSquash,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = BASE_CELL / granularity;
    const radiusParam = getParam(options, paramDefs, 'radius');
    const orbitPhase = getParam(options, paramDefs, 'orbitPhase');
    const ringRadius = getParam(options, paramDefs, 'ringRadius');
    const ringWidth = getParam(options, paramDefs, 'ringWidth');
    const ringSquash = getParam(options, paramDefs, 'ringSquash');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < 8; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const denom = radiusParam * 0.5;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const cellX = Math.floor(x / cell);
        const cellY = Math.floor(y / cell);
        const localX = (x - cellX * cell) / cell;
        const localY = (y - cellY * cell) / cell;
        const relX = (localX - 0.5) / denom;
        const relY = (localY - 0.5) / denom;
        const r2 = relX * relX + relY * relY;

        let r: number;
        let g: number;
        let b: number;
        let bucket = -1;

        if (r2 <= 1) {
          const z = Math.sqrt(Math.max(0, 1 - r2));
          const diff = Math.max(0, relX * LIGHT[0] + relY * LIGHT[1] + z * LIGHT[2]);
          let hx = LIGHT[0];
          let hy = LIGHT[1];
          let hz = LIGHT[2] + 1;
          const hlen = Math.sqrt(hx * hx + hy * hy + hz * hz);
          hx /= hlen;
          hy /= hlen;
          hz /= hlen;
          const ndoth = Math.max(0, relX * hx + relY * hy + z * hz);
          const spec = Math.pow(ndoth, 32);
          const v = Math.max(0, Math.min(1, 0.15 + 0.85 * diff + 0.5 * spec));
          bucket = 1 + Math.max(0, Math.min(6, Math.floor(v * 7)));
        } else {
          const ex = relX;
          const ey = relY * ringSquash;
          const er = Math.sqrt(ex * ex + ey * ey);
          const band = Math.abs(er - ringRadius);
          if (band <= ringWidth) {
            const ang = Math.atan2(ey, ex);
            const seg = 0.5 + 0.5 * Math.cos(ang - orbitPhase);
            const across = 1 - band / ringWidth;
            const v = Math.max(0, Math.min(1, 0.25 + 0.55 * across + 0.4 * seg));
            bucket = 1 + Math.max(0, Math.min(6, Math.floor(v * 7)));
          }
        }

        if (bucket < 0) {
          [r, g, b] = colors[0];
        } else {
          [r, g, b] = colors[bucket];
        }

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
