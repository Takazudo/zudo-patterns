/**
 * relief-quilt.ts — puffy quilted squares as a shaded heightfield (animated)
 *
 * GLSL Animated Patterns epic pgen#2522 / batch 33 (relief heightfields), sub pgen#2642.
 *
 * The plane is tiled into square cells; each cell is a domed "pillow" whose
 * height is a cosine bump peaking at the cell center and falling to a seam at
 * the cell border. A central-difference normal is shaded with a fixed light
 * (Lambert + small specular). The pillows breathe — their dome height pulses
 * with the modulatable `puffPhase` param (the whole quilt inflates/deflates).
 * The shader contains NO time math; puffPhase is host-resolved per frame.
 *
 * Pure trig per cell (no fbm), so CPU generate() and the GPU static branch use
 * identical math.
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

const PATTERN_NAME = 'relief-quilt';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Phase of the pillow breathing. Default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'puffPhase',
    label: 'Puff Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ────────────────────────────────────────────────────
  // Promoted hardcoded visual constants. All seedRandomize:false (0 PRNG draws,
  // value not varied per seed) and NOT modulatable (structural). These twins do
  // not call randomizeDefaults, so the draw count is naturally zero.
  //
  // Number of quilt cells across the short edge. Default 7 ≡ old BASE_CELLS.
  // Folded with granularity into u_cells (u_cells = quiltCells * granularity).
  {
    type: 'slider',
    key: 'quiltCells',
    label: 'Quilt Cells',
    min: 2,
    max: 20,
    step: 0.5,
    defaultValue: 7,
  },
  // Dome amplitude — peak height of a fully-inflated pillow. Default 0.6 ≡ old
  // PUFF_AMP. Drives the dome relief depth (deeper pillows = stronger shading).
  {
    type: 'slider',
    key: 'puffAmp',
    label: 'Puff Amplitude',
    min: 0.1,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.6,
  },
  // Specular highlight strength on the pillow crests. Default 0.35 ≡ old const.
  {
    type: 'slider',
    key: 'specStrength',
    label: 'Specular Strength',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.35,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Default modulation preset — ~4s seamless loop.
 *
 * A sine LFO at rate=1 sweeps puffPhase over [-2π, +2π] (depth 2π) per loop.
 * The pillow amplitude is a cos(puffPhase) factor — 2π-periodic — so the quilt
 * returns to its start inflation at the loop boundary (seamless). Sine gives
 * the gentle inflate/deflate breathing.
 */
const defaultModulations: Record<string, ParamModulation> = {
  puffPhase: {
    paramKey: 'puffPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared heightfield + shading math (mirrors relief-quilt.frag term-for-term)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Pillow height at lattice coord p (in cell units). Each unit cell holds one
 * dome: height = amp * cos(πgx) * cos(πgy) where (gx,gy) ∈ [-0.5,0.5] is the
 * offset from the cell center, so the dome peaks at the center and seams to 0
 * at the cell border. `amp` breathes with puffPhase.
 */
function heightAt(
  px: number,
  py: number,
  phase: number,
  puffAmp: number,
): number {
  const gx = px - Math.floor(px) - 0.5;
  const gy = py - Math.floor(py) - 0.5;
  const amp = puffAmp * (0.65 + 0.35 * Math.cos(phase));
  const dome = Math.cos(Math.PI * gx) * Math.cos(Math.PI * gy);
  return amp * dome;
}

const EPS = 0.012;

// Fixed light direction (normalized) — identical CPU/GPU.
const LX = 0.4,
  LY = 0.55,
  LZ = 0.73;

// scheme-mode: indexed — cell parity + dome height select palette buckets.
export const reliefQuilt: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Relief Quilt',
  description:
    'Puffy quilted pillows as a shaded heightfield — the quilt breathes',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': a handful of cos() height samples per pixel, no fbm/loops.
  perfScore: {
    reference: { isolated_p75_ms: 1.4, composite_4_p75_ms: 2.8 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./relief-quilt.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const puffPhase = getParam(options, paramDefs, 'puffPhase');
      const quiltCells = getParam(options, paramDefs, 'quiltCells');
      const puffAmp = getParam(options, paramDefs, 'puffAmp');
      const specStrength = getParam(options, paramDefs, 'specStrength');
      return {
        u_cells: quiltCells * granularity, // quiltCells + granularity folded here
        u_puffPhase: puffPhase, // already-resolved phase
        u_puffAmp: puffAmp,
        u_specStrength: specStrength,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const quiltCells = getParam(options, paramDefs, 'quiltCells');
    const cells = quiltCells * granularity;
    const puffPhase = getParam(options, paramDefs, 'puffPhase');
    const puffAmp = getParam(options, paramDefs, 'puffAmp');
    const specStrength = getParam(options, paramDefs, 'specStrength');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = ((y - height / 2) / shortEdge) * cells;
      for (let x = 0; x < width; x++) {
        const px = ((x - width / 2) / shortEdge) * cells;

        const hL = heightAt(px - EPS, py, puffPhase, puffAmp);
        const hR = heightAt(px + EPS, py, puffPhase, puffAmp);
        const hD = heightAt(px, py - EPS, puffPhase, puffAmp);
        const hU = heightAt(px, py + EPS, puffPhase, puffAmp);
        let nX = hL - hR;
        let nY = hD - hU;
        let nZ = 2 * EPS;
        const len = Math.sqrt(nX * nX + nY * nY + nZ * nZ) || 1;
        nX /= len;
        nY /= len;
        nZ /= len;
        const diff = Math.max(0, nX * LX + nY * LY + nZ * LZ);
        const spec = Math.pow(Math.max(0, nZ), 22) * specStrength;
        const lit = Math.min(1, diff + spec);

        // Tint by checkerboard cell parity so adjacent pillows alternate hue.
        const cellX = Math.floor(px);
        const cellY = Math.floor(py);
        const parity = ((cellX + cellY) % 2 + 2) % 2;
        const h = heightAt(px, py, puffPhase, puffAmp); // ∈ ~[0, amp]
        const t = Math.min(1, Math.max(0, h / puffAmp));
        const base = parity === 0 ? 1 : 4;
        const bucket = Math.min(
          PALETTE_SIZE - 1,
          base + Math.floor(t * 3),
        );
        const [r, g, b] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = Math.round(r * lit);
        data[idx + 1] = Math.round(g * lit);
        data[idx + 2] = Math.round(b * lit);
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
