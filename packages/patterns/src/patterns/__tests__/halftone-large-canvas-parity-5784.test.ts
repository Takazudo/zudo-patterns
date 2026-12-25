/**
 * pgen#5784 / pgen#5892 — halftone large-canvas CPU/GPU parity: no density cap.
 *
 * ## What broke
 *
 * `generate()` used to run its seed-resolved `dotSpacing` through
 * `resolveCanvas2dDensity`, which re-spaced the CPU lattice to a flat 10px
 * once `width * height >= 512 * 512` — an AREA gate, so a rectangle such as
 * 1024x300 (area 307,200) tripped it even though neither side reaches 512px.
 * `gpu.buildUniforms` never had this cap, so any canvas at or above that area
 * with a seed-resolved spacing under 10px rendered a coarser CPU lattice than
 * the GPU lattice for the identical params.
 *
 * ## The contract this locks
 *
 * `resolveHalftoneLattice()` is the single source of `dotSpacing`,
 * `maxDotRadius` and `noiseScale` for both `generate()` and
 * `gpu.buildUniforms`. It is a pure function of `dotSpacing`, `granularity`
 * and `dotRadiusFrac` — independent of canvas width/height — so the two
 * lanes can never resolve a different lattice, on any canvas size or aspect
 * ratio, from the same params.
 */
import { describe, it, expect } from 'vitest';
import { createCanvas } from 'canvas';
import {
  COLOR_SCHEMES,
  capSchemeTo8,
  createRandom,
  hashString,
  type PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { halftone, resolveHalftoneLattice } from '../halftone.js';

class StubPath2D {
  moveTo() {}
  lineTo() {}
  bezierCurveTo() {}
  quadraticCurveTo() {}
  closePath() {}
}
if (typeof (globalThis as { Path2D?: unknown }).Path2D === 'undefined') {
  (globalThis as { Path2D?: unknown }).Path2D = StubPath2D;
}

const SCHEME = capSchemeTo8({
  ...COLOR_SCHEMES.find((scheme) => scheme.name === 'Default')!,
  palette: ['#2d2d2d', '#b5524a', '#5ea85e'],
});
const BACKGROUND: readonly [number, number, number] = [0x2d, 0x2d, 0x2d];
const COLOR_TOLERANCE = 42;
const EDGE_THRESHOLD = 22;

/** Literal mac-gpu-b resolved params (seeded-parity-contract.ts MAC_PARAMS). */
const MAC_GPU_B = {
  dotSpacing: 5,
  channelCount: 3,
  noiseOctaves: 3,
  pulseAmplitude: 0.35,
  pulseSpatialFreq: 0.025,
  pulsePhase: 0,
  granularity: 4.85,
  dotRadiusFrac: 0.47,
  inkOpacity: 0.85,
} as const;

/** Canvas sizes the old area-based cap (`width*height >= 512*512`) covered,
 * including a rectangle where only the AREA crosses the gate — 1024x300 is
 * 307,200px^2 although its 300px side never reaches 512. */
const SIZES: [number, number][] = [
  [600, 600],
  [1280, 720],
  [1024, 300],
];

/** Param cases the shared helper must resolve identically for CPU and GPU. */
const PARAM_CASES: Record<string, Readonly<Record<string, number>>> = {
  'mac-gpu-b (~1.03px, dense)': MAC_GPU_B,
  // Same params, granularity reset to 1: dotSpacing resolves to a plain 5px,
  // above DENSE_DOT_SPACING_PX, so this exercises the ordinary arc band.
  '5px arc band': { ...MAC_GPU_B, granularity: 1 },
  // dotSpacing/granularity = 6/5 = 1.2px exactly.
  '~1.2px': { ...MAC_GPU_B, dotSpacing: 6, granularity: 5 },
};

function latticeOptions(
  params: Readonly<Record<string, number>>,
  width: number,
  height: number,
): PatternOptions {
  return {
    width,
    height,
    rand: createRandom(hashString('halftone-large-canvas-parity-5784')),
    colorScheme: SCHEME,
    params,
  } as unknown as PatternOptions;
}

describe('halftone large-canvas CPU/GPU lattice parity (#5784, #5892)', () => {
  for (const [width, height] of SIZES) {
    for (const [caseName, params] of Object.entries(PARAM_CASES)) {
      it(`resolves the same dotSpacing/noiseScale as the GPU lane at ${width}x${height}, ${caseName}`, () => {
        const options = latticeOptions(params, width, height);
        const cpu = resolveHalftoneLattice(options);
        const gpu = halftone.gpu!.buildUniforms!(options);
        expect(cpu.dotSpacing).toBe(gpu.u_dotSpacing);
        expect(cpu.noiseScale).toBe(gpu.u_noiseScale);
      });
    }
  }

  it('no longer varies the resolved lattice with canvas width/height', () => {
    // Same params, three very different canvases (including one the old area
    // gate would have re-spaced): all three must resolve identically.
    const results = SIZES.map(([width, height]) =>
      resolveHalftoneLattice(latticeOptions(MAC_GPU_B, width, height)),
    );
    for (const result of results.slice(1)) {
      expect(result).toEqual(results[0]);
    }
  });
});

function renderCpu(
  params: Readonly<Record<string, number>>,
  width: number,
  height: number,
): { data: Uint8ClampedArray; width: number; height: number } {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  halftone.generate(ctx as unknown as CanvasRenderingContext2D, {
    width,
    height,
    rand: createRandom(hashString('halftone-large-canvas-parity-5784')),
    colorScheme: SCHEME,
    frameIndex: 0,
    timeSec: 0,
    params,
  } as unknown as PatternOptions);
  return { data: new Uint8ClampedArray(ctx.getImageData(0, 0, width, height).data), width, height };
}

/** Centered `size`x`size` crop, so both renders are compared over the same
 * amount of lattice periods rather than over their (differently sized)
 * whole canvases. */
function centerCrop(
  frame: { data: Uint8ClampedArray; width: number; height: number },
  size: number,
): Uint8ClampedArray {
  const startX = Math.floor((frame.width - size) / 2);
  const startY = Math.floor((frame.height - size) / 2);
  const out = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const srcI = ((startY + y) * frame.width + (startX + x)) * 4;
      const dstI = (y * size + x) * 4;
      out[dstI] = frame.data[srcI]!;
      out[dstI + 1] = frame.data[srcI + 1]!;
      out[dstI + 2] = frame.data[srcI + 2]!;
      out[dstI + 3] = frame.data[srcI + 3]!;
    }
  }
  return out;
}

/** Foreground coverage and edge density over a square RGBA buffer — same
 * metric `measureFrameStructure` in seeded-parity-contract.ts uses. */
function measure(data: Uint8ClampedArray): { coverage: number; edgeDensity: number } {
  const side = Math.round(Math.sqrt(data.length / 4));
  const pixels = side * side;
  const luma = new Float64Array(pixels);
  let foreground = 0;
  for (let p = 0; p < pixels; p++) {
    const i = p * 4;
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    luma[p] = 0.299 * r + 0.587 * g + 0.114 * b;
    if (Math.hypot(r - BACKGROUND[0], g - BACKGROUND[1], b - BACKGROUND[2]) > COLOR_TOLERANCE) {
      foreground += 1;
    }
  }
  let edges = 0;
  const at = (x: number, y: number): number => luma[y * side + x]!;
  for (let y = 1; y < side - 1; y++) {
    for (let x = 1; x < side - 1; x++) {
      const gx = (at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1))
        - (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1));
      const gy = (at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1))
        - (at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1));
      if (Math.hypot(gx, gy) / 4 >= EDGE_THRESHOLD) edges += 1;
    }
  }
  return { coverage: foreground / pixels, edgeDensity: edges / pixels };
}

describe('halftone rectangular render-level parity at 1024x300 (#5784)', () => {
  it('keeps the 5px arc-band lattice on 1024x300, matching a below-gate render', () => {
    // 5px case: mac-gpu-b params with granularity reset to 1, so dotSpacing
    // resolves to a plain 5px (above DENSE_DOT_SPACING_PX — the arc path).
    const fivePx = { ...MAC_GPU_B, granularity: 1 };
    // 1024x300 = 307,200px^2, above the old 512*512 area gate although its
    // 300px side never reaches 512. 800x300 = 240,000px^2 stays below it.
    // Same height on both isolates the rectangular-gate behavior the old cap
    // mishandled, rather than an unrelated size difference.
    const above = renderCpu(fivePx, 1024, 300);
    const below = renderCpu(fivePx, 800, 300);
    const cropSize = 256;
    const aboveMeasure = measure(centerCrop(above, cropSize));
    const belowMeasure = measure(centerCrop(below, cropSize));
    // Structural edge-density band: with the cap removed both canvases share
    // the SAME 5px lattice, so a centered crop of each should carry
    // comparable edge density. Before this fix, 1024x300 was re-spaced to
    // 10px while 800x300 kept 5px, which pushed this ratio well outside a
    // 2x band.
    expect(aboveMeasure.edgeDensity).toBeGreaterThan(belowMeasure.edgeDensity * 0.5);
    expect(aboveMeasure.edgeDensity).toBeLessThan(belowMeasure.edgeDensity * 2);
  });
});
