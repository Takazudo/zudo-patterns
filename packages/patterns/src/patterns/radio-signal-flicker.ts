/**
 * radio-signal-flicker — electronic balloons flickering / scan-line shift (animated).
 *
 * Fukidashi family, animated batch #8 (wobble emotion). Issue pgen#3234 / epic pgen#3226.
 *
 * A lattice of boxy "electronic / radio" balloons, each an OPEN rounded-rect
 * outline with horizontal scan-lines across the interior — like a comic radio
 * or robot-voice balloon. Two motions convey the electronic feel: the outline
 * FLICKERS (its bright color hard-switches between two palette indices on a
 * per-cell-phased gate), and the scan-lines SHIFT vertically (a scrolling
 * raster). Both are driven by the host-resolved `flickerPhase` param; the
 * shader and generate() contain NO time math.
 *
 * CPU/GPU parity: seed-INDEPENDENT field, every intermediate run through
 * Math.fround, hard discrete thresholds (no mix() in the static branch). At
 * flickerPhase=0 (neutral) generate() matches the GPU u_modActive==0.0 branch.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';
import { hash21 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'radio-signal-flicker';
// 1 / (2π) — scan-line scroll + flicker-gate constant. MUST match the .frag.
const INV_TWO_PI = 0.159154943;

const paramDefs: ParamDef[] = [
  // Balloon lattice density — cells across the shorter screen axis.
  {
    type: 'slider',
    key: 'cellScale',
    label: 'Balloon Density',
    min: 2,
    max: 12,
    step: 0.5,
    defaultValue: 5,
  },
  // Box half-extent as a fraction of the cell (footprint of the rect balloon).
  {
    type: 'slider',
    key: 'boxScale',
    label: 'Balloon Size',
    min: 0.2,
    max: 0.42,
    step: 0.01,
    defaultValue: 0.34,
  },
  // Outline half-width as a fraction of the cell (interior kept open).
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Outline Width',
    min: 0.008,
    max: 0.05,
    step: 0.004,
    defaultValue: 0.022,
  },
  // Number of horizontal scan-lines across the interior.
  {
    type: 'slider',
    key: 'scanLines',
    label: 'Scan Lines',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 7,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────
  // Flicker phase in radians. Host pre-resolves modulation here. NO time math
  // in the shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'flickerPhase',
    label: 'Flicker Phase',
    min: -6.28318530717958647692,
    max: 6.28318530717958647692,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────
  granularityParam({ label: 'Balloon Density' }),
];

/**
 * Sawtooth LFO at rate=4 sweeps flickerPhase across four full cycles per 4s
 * loop, producing a fast electronic flicker + a steadily scrolling scan-line
 * raster. The integer rate keeps the loop seamless (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  flickerPhase: {
    paramKey: 'flickerPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 4, phase: 0 }],
    depths: [6.28318530717958647692], // one full 2π phase cycle
  },
};

const fr = Math.fround;

/** GLSL step(edge, x): returns 1.0 when x >= edge, else 0.0. */
function step(edge: number, x: number): number {
  return x >= edge ? 1.0 : 0.0;
}

/**
 * Signed distance to a centered box of half-extents (bx, by). Mirrors the GLSL
 * boxSDF() float-for-float. Positive outside, ~0 on the edge, negative inside.
 */
function boxSDF(px: number, py: number, bx: number, by: number): number {
  const dx = fr(Math.abs(px) - bx);
  const dy = fr(Math.abs(py) - by);
  const ox = fr(Math.max(dx, 0));
  const oy = fr(Math.max(dy, 0));
  const outside = fr(Math.sqrt(fr(fr(ox * ox) + fr(oy * oy))));
  const inside = fr(Math.min(fr(Math.max(dx, dy)), 0));
  return fr(outside + inside);
}

// scheme-mode: semantic — palette[0] base, palette[1..7] electronic outlines.
export const radioSignalFlicker: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Radio Signal Flicker',
  description:
    'A field of boxy electronic radio balloons with open interiors and horizontal scan-lines, their outlines flickering between colors while the scan-lines scroll — a robot-voice transmission.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel box SDF + a couple trig/fract, no loops, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: 2.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./radio-signal-flicker.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellScale = getParam(options, paramDefs, 'cellScale');
      const boxScale = getParam(options, paramDefs, 'boxScale');
      const lineWidth = getParam(options, paramDefs, 'lineWidth');
      const scanLines = getParam(options, paramDefs, 'scanLines');
      const flickerPhase = getParam(options, paramDefs, 'flickerPhase');

      return {
        u_cellScale: cellScale * granularity, // granularity folded here
        u_baseCellScale: cellScale, // pre-granularity, for center anchor
        u_boxScale: boxScale,
        u_lineWidth: lineWidth,
        u_scanLines: scanLines,
        u_flickerPhase: flickerPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // ── Granularity ────────────────────────────────────────────────────────
    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCellScale = getParam(options, paramDefs, 'cellScale');
    const boxScale = getParam(options, paramDefs, 'boxScale');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const scanLines = getParam(options, paramDefs, 'scanLines');

    // Motion param: default 0 → static output (matches GPU u_modActive==0.0).
    const flickerPhase = getParam(options, paramDefs, 'flickerPhase');

    const paletteSize = 8;
    const colors: [number, number, number][] = [];
    for (let i = 0; i < paletteSize; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [br0, bg0, bb0] = colors[0];

    const minDim = Math.min(width, height);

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
          baseCellScale,
          granularity,
        );

        const cellIdX = Math.floor(wx);
        const cellIdY = Math.floor(wy);

        // Per-cell random in [0,1) — bit-exact hash21 twin.
        const cellHash = hash21(cellIdX, cellIdY);

        const localX = fr(fr(wx - cellIdX) - fr(0.5));
        const localY = fr(fr(wy - cellIdY) - fr(0.5));

        // Rounded-rect electronic balloon SDF + its outline band.
        const sdf = boxSDF(localX, localY, boxScale, fr(boxScale * 0.7));
        const halfWidth = fr(lineWidth);
        const onOutline = Math.abs(sdf) < halfWidth;

        // Interior scan-lines: horizontal stripes that SHIFT vertically with
        // the phase. Hard 50%-duty threshold keeps it byte-stable.
        const insideBox = sdf < fr(-halfWidth);
        const scanArg = fr(fr(localY * scanLines) + fr(flickerPhase * INV_TWO_PI)); // /2π → 1 line per cycle
        const scanFrac = fr(scanArg - Math.floor(scanArg));
        const onScan = step(fr(0.5), scanFrac) > 0.5;

        // Per-cell flicker gate: a hard 50%-duty toggle of the bright color
        // between two palette indices. Trig-free — at flickerPhase=0 the gate
        // is just (cellHash >= 0.5), so the static frame is byte-trivially
        // parity-safe (no sin() near-zero-crossing flips). The phase advances
        // the gate twice per 2π so the flicker reads as fast/electronic.
        const gateArg = fr(cellHash + fr(fr(flickerPhase * 2) * INV_TWO_PI));
        const gateFrac = fr(gateArg - Math.floor(gateArg));
        const lit = gateFrac < fr(0.5);

        // Two bright candidates per cell (palette[1..7]); flicker swaps them.
        let idxA = Math.floor(fr(cellHash * 7)) + 1;
        if (idxA < 1) idxA = 1;
        if (idxA > paletteSize - 1) idxA = paletteSize - 1;
        let idxB = idxA + 1;
        if (idxB > paletteSize - 1) idxB = 1;
        const brightIdx = lit ? idxA : idxB;

        let r = br0;
        let g = bg0;
        let b = bb0;
        if (onOutline || (insideBox && onScan)) {
          [r, g, b] = colors[brightIdx];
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
