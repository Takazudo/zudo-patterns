/**
 * relief-cobble.ts — cobblestone bumps as a shaded heightfield, sweeping light.
 *
 * GLSL Animated Patterns epic pgen#2522 / batch 33 (relief heightfields), sub pgen#2642.
 *
 * The plane is tiled into cells; each cell holds one rounded mound (a smooth
 * radial bump) whose center is jittered per-cell and whose radius varies per
 * cell, giving an irregular cobblestone pack. A central-difference normal is
 * shaded — but here the MOTION is the light: the modulatable `lightAngle` param
 * sweeps the light direction around the surface, so the stones appear lit from a
 * rotating sun while the relief itself holds still. The shader contains NO time
 * math; lightAngle is host-resolved per frame.
 *
 * Per-cell jitter uses a portable sin-based hash written identically in CPU and
 * GLSL (NOT the lib hash21, whose bit-level form has no cheap CPU twin), so the
 * static branch byte-matches between backends.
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

const PATTERN_NAME = 'relief-cobble';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Azimuth of the sweeping light (radians). Default MUST be 0 (neutral).
  // Animating this rotates the sun; the heightfield itself is static.
  {
    type: 'slider',
    key: 'lightAngle',
    label: 'Light Angle',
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
  // Cobble cell count across the short edge — controls cobble density. Default 8
  // ≡ old BASE_CELLS. Folded with granularity (u_cells = cobbleCells * g).
  {
    type: 'slider',
    key: 'cobbleCells',
    label: 'Cobble Density',
    min: 3,
    max: 24,
    step: 0.5,
    defaultValue: 8,
  },
  // Mound peak height — controls the relief depth of each stone. Default 0.7 ≡
  // old MOUND_AMP. Deeper mounds shade more dramatically under the sweeping sun.
  {
    type: 'slider',
    key: 'moundAmp',
    label: 'Mound Height',
    min: 0.1,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.7,
  },
  // Specular highlight strength on the mound crests. Default 0.3 ≡ old const.
  {
    type: 'slider',
    key: 'specStrength',
    label: 'Specular Strength',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.3,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Default modulation preset — ~4s seamless loop.
 *
 * A sine LFO at rate=1 sweeps lightAngle over [-2π, +2π] (depth 2π) per loop.
 * The light azimuth is consumed via cos()/sin(), 2π-periodic, so the lighting
 * returns to its start at the loop boundary (seamless). Sine sweeps the sun
 * smoothly back and forth across the cobbles.
 */
const defaultModulations: Record<string, ParamModulation> = {
  lightAngle: {
    paramKey: 'lightAngle',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared heightfield + shading math (mirrors relief-cobble.frag term-for-term)
// ─────────────────────────────────────────────────────────────────────────────

// Portable 2D→1D hash (identical in CPU + GLSL) for per-cell jitter.
function hash21(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

/**
 * Cobble height at lattice coord p (cell units). For the cell containing p, the
 * mound center is jittered within the cell and the radius varies per cell; the
 * mound is a smooth cosine bump that falls to 0 at its radius. Neighbouring
 * mounds do not overlap-test (single-cell lookup) — cheap and visually dense.
 */
function heightAt(px: number, py: number, moundAmp: number): number {
  const cellX = Math.floor(px);
  const cellY = Math.floor(py);
  const jx = hash21(cellX, cellY);
  const jy = hash21(cellX + 37.0, cellY - 17.0);
  const rad = 0.34 + 0.12 * hash21(cellX - 5.0, cellY + 9.0);
  // Mound center in cell-local coords, kept away from the seam.
  const cx = 0.5 + (jx - 0.5) * 0.4;
  const cy = 0.5 + (jy - 0.5) * 0.4;
  const lx = px - cellX - cx;
  const ly = py - cellY - cy;
  const d = Math.sqrt(lx * lx + ly * ly);
  if (d >= rad) return 0;
  const k = d / rad; // 0 center → 1 edge
  return moundAmp * 0.5 * (1 + Math.cos(Math.PI * k));
}

const EPS = 0.01;

// scheme-mode: indexed — mound height selects palette bucket; light sweeps shade.
export const reliefCobble: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Relief Cobble',
  description:
    'Jittered cobblestone mounds as a shaded heightfield — a sweeping light',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': per-cell hash jitter + 5 height samples + normalize per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 5.5, composite_4_p75_ms: 11.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./relief-cobble.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const lightAngle = getParam(options, paramDefs, 'lightAngle');
      const cobbleCells = getParam(options, paramDefs, 'cobbleCells');
      const moundAmp = getParam(options, paramDefs, 'moundAmp');
      const specStrength = getParam(options, paramDefs, 'specStrength');
      return {
        u_cells: cobbleCells * granularity, // cobbleCells + granularity folded here
        u_lightAngle: lightAngle, // already-resolved phase
        u_moundAmp: moundAmp,
        u_specStrength: specStrength,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cobbleCells = getParam(options, paramDefs, 'cobbleCells');
    const cells = cobbleCells * granularity;
    const lightAngle = getParam(options, paramDefs, 'lightAngle');
    const moundAmp = getParam(options, paramDefs, 'moundAmp');
    const specStrength = getParam(options, paramDefs, 'specStrength');

    // Sweeping light direction from the azimuth, with a fixed elevation.
    const elevZ = 0.6;
    const horiz = Math.sqrt(1 - elevZ * elevZ);
    const LX = Math.cos(lightAngle) * horiz;
    const LY = Math.sin(lightAngle) * horiz;
    const LZ = elevZ;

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

        const hL = heightAt(px - EPS, py, moundAmp);
        const hR = heightAt(px + EPS, py, moundAmp);
        const hD = heightAt(px, py - EPS, moundAmp);
        const hU = heightAt(px, py + EPS, moundAmp);
        let nX = hL - hR;
        let nY = hD - hU;
        let nZ = 2 * EPS;
        const len = Math.sqrt(nX * nX + nY * nY + nZ * nZ) || 1;
        nX /= len;
        nY /= len;
        nZ /= len;
        const diff = Math.max(0, nX * LX + nY * LY + nZ * LZ);
        const spec = Math.pow(Math.max(0, nZ), 16) * specStrength;
        const lit = Math.min(1, 0.15 + diff + spec); // small ambient floor

        const h = heightAt(px, py, moundAmp);
        const t = Math.min(1, Math.max(0, h / moundAmp));
        // Seams (h≈0) take the dark base color; mound tops climb the palette.
        const bucket =
          t < 0.02
            ? 0
            : Math.min(PALETTE_SIZE - 1, 1 + Math.floor(t * (PALETTE_SIZE - 1)));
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
