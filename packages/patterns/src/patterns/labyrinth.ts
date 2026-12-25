/**
 * labyrinth — evolving maze corridors (GLSL Animated Patterns epic pgen#2522, pgen#2535)
 *
 * A maze/labyrinth of winding corridors formed by taking a single thresholded
 * band of a slowly-evolving domain-warped fbm field: walls are the pixels where
 * `abs(field - level) < wallWidth`. Because that set is the iso-contour of a
 * smooth field, it reads as connected winding walls/paths. Two-tone (bg vs
 * wall) with a per-region palette accent so the walls carry colour variety.
 *
 * Motion: the modulatable `evolvePhase` param walks a circle in noise-domain
 * space, so the field — and therefore the corridors — slowly rearrange. A
 * sine-LFO `defaultModulations` preset sweeps one full 2π turn over the ~4s
 * loop, giving a seamless loop (integer rate).
 *
 * Contract: gpu + animatable + perfScore(medium) + paramDefs (B-type
 * granularity + modulatable evolvePhase default 0) + CPU generate(). Single
 * pass; NO u_timeSec — the shader reads host-resolved u_evolvePhase. The
 * u_modActive==0.0 GPU branch uses the same hard threshold as generate().
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  createNoise2D,
  fbm,
  hexToRgb,
  paletteAt,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'labyrinth';

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Maze field frequency — how many corridors fit across the short edge.
  // Higher → finer, more tightly packed corridors.
  {
    type: 'slider',
    key: 'scale',
    label: 'Maze Scale',
    min: 1.5,
    max: 10,
    step: 0.5,
    defaultValue: 4,
  },
  // Iso-band half-width — wall thickness. Walls live where
  // abs(field - level) < wallWidth.
  {
    type: 'slider',
    key: 'wallWidth',
    label: 'Wall Width',
    min: 0.01,
    max: 0.12,
    step: 0.005,
    defaultValue: 0.05,
  },
  // Iso level — which contour of the field becomes the corridors.
  {
    type: 'slider',
    key: 'level',
    label: 'Corridor Level',
    min: -0.4,
    max: 0.4,
    step: 0.02,
    defaultValue: 0,
  },
  // Domain-warp strength — twists the field before thresholding so corridors
  // wind rather than running straight.
  {
    type: 'slider',
    key: 'warp',
    label: 'Warp',
    min: 0,
    max: 2,
    step: 0.05,
    defaultValue: 0.9,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Evolution phase: walks a circle in noise-domain space so the corridors
  // rearrange. Host pre-resolves modulation into this value before calling
  // buildUniforms / generate(). The shader contains NO time math — it just
  // reads u_evolvePhase. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'evolvePhase',
    label: 'Evolve Phase',
    min: -6.2832,
    max: 6.2832,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────
  // Per-pattern zoom knob. granularity:true marks the render-path oversample key
  // and remains seed-randomized like ordinary sliders. Default 1 ⇒ baseline output.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Default modulation preset driving the corridor evolution.
 *
 * A sine LFO at rate=1 sweeps evolvePhase over one full 2π turn per loop. The
 * host resolves evolvePhase per frame; the shader/CPU walk a circle of that
 * angle in noise-domain space, so the field returns exactly to its start at the
 * loop boundary (integer rate ⇒ seamless `loopable: true`).
 */
const defaultModulations: Record<string, ParamModulation> = {
  evolvePhase: {
    paramKey: 'evolvePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI], // one full turn of the domain circle per loop
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared field math (CPU twin of labyrinthField() in labyrinth.frag)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Warped maze field. `offX/offY` is the slowly-evolving domain offset injected
 * by evolvePhase. Mirrors the GLSL labyrinthField(): two-component fbm domain
 * warp, then a 5-octave fbm of the warped point.
 */
function labyrinthField(
  noise: (x: number, y: number) => number,
  px: number,
  py: number,
  offX: number,
  offY: number,
  warp: number,
): number {
  const qx = fbm(noise, px + offX, py + offY, 4);
  const qy = fbm(noise, px + offX + 5.2, py + offY + 1.3, 4);
  return fbm(noise, px + warp * qx + offX, py + warp * qy + offY, 5);
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: semantic — bg field + per-region fg accent on the walls
export const labyrinth: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Labyrinth',
  description:
    'A maze of winding, organic corridors that slowly shift and rearrange themselves over time',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': domain-warp (3× fbm: 4+4+5 octaves) plus a region fbm.
  perfScore: {
    reference: { isolated_p75_ms: 5.0, composite_4_p75_ms: 10.0 },
    tier: 'medium',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./labyrinth.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() here — the dispatcher passes
      // rand:()=>0 which would land every slider at its min. Use getParam().

      // Granularity folded into scale: higher granularity → finer corridors.
      const granularity = getParam(options, paramDefs, 'granularity');
      const scale = getParam(options, paramDefs, 'scale');
      const wallWidth = getParam(options, paramDefs, 'wallWidth');
      const level = getParam(options, paramDefs, 'level');
      const warp = getParam(options, paramDefs, 'warp');

      // Motion param: host already resolved modulation into this value.
      const evolvePhase = getParam(options, paramDefs, 'evolvePhase');

      // Uniform list — same order as the 'uniform float …' decls in the .frag.
      // u_baseCellScale is the PRE-granularity scale; the GPU recentering idiom
      // needs both the folded scale and the baseline to compute the center offset.
      return {
        u_scale: scale * granularity, // granularity folded here
        u_baseCellScale: scale,       // pre-granularity baseline for GPU recentering
        u_wallWidth: wallWidth,
        u_level: level,
        u_warp: warp,
        u_evolvePhase: evolvePhase,
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even when gpu is present. The static output (evolvePhase=0) is the
  // reference the GPU u_modActive==0.0 branch matches (same hard threshold).
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme, rand } = options;

    // Granularity folded into scale — mirrors buildUniforms. The lint rule
    // (zoom-must-be-honoured) scans this body for 'granularity'.
    const granularity = getParam(options, paramDefs, 'granularity');
    const baseScale = getParam(options, paramDefs, 'scale');
    const scale = baseScale * granularity;
    const wallWidth = getParam(options, paramDefs, 'wallWidth');
    const level = getParam(options, paramDefs, 'level');
    const warp = getParam(options, paramDefs, 'warp');

    // Motion param: read straight from params (default 0). When a modulation is
    // active the host pre-pass has already resolved this to the per-frame value.
    // At evolvePhase=0: static frame — the GPU u_modActive==0.0 reference.
    const evolvePhase = getParam(options, paramDefs, 'evolvePhase');

    // Deterministic per-seed simplex noise (same PRNG stream as other patterns).
    const noise = createNoise2D(rand);
    // Seed-derived scalar in [0,1) used to shift the evolving domain offset, so
    // different slugs evolve along different domain paths (mirrors u_seed use).
    const seedShift = rand();

    // Evolving domain offset: walk a circle in domain space so the loop is
    // seamless when evolvePhase sweeps a full 2π turn.
    const offX = Math.cos(evolvePhase) * 1.5 + seedShift * 13.0;
    const offY = Math.sin(evolvePhase) * 1.5 + seedShift * 7.0;

    // Pre-parse palette colors (palette[0] = bg, palette[1..7] = fg accents).
    const paletteSize = 8;
    const colors: [number, number, number][] = [];
    for (let i = 0; i < paletteSize; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];

    const minDim = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Granularity Root Point: center-anchored coordinate so granularity scales
        // about the canvas center rather than the top-left corner. Mirrors the GPU
        // idiom in labyrinth.frag: wp = (uv - c) * u_scale + c * u_baseCellScale.
        const { wx: px, wy: py } = centeredCoord(x, y, width, height, minDim, baseScale, granularity);

        const field = labyrinthField(noise, px, py, offX, offY, warp);
        const band = Math.abs(field - level);

        const idx = (y * width + x) * 4;
        if (band < wallWidth) {
          // Wall: per-region palette accent (coarse fbm of the evolving field).
          const region = fbm(noise, px * 0.5 + offX, py * 0.5 + offY, 3);
          // (region*0.5+0.5)*7 ∈ [0,7]; mod-7 maps the boundary 7→0, then +1
          // gives an fg index in 1..7. Mirrors the GLSL accent formula.
          const accent = ((Math.floor((region * 0.5 + 0.5) * 7) % 7) + 7) % 7 + 1;
          const [r, g, b] = colors[accent];
          data[idx] = r;
          data[idx + 1] = g;
          data[idx + 2] = b;
        } else {
          // Corridor / floor: background.
          data[idx] = bgR;
          data[idx + 1] = bgG;
          data[idx + 2] = bgB;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
