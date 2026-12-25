/**
 * pgen#5718 — halftone sub-pixel dense regime: one coverage rule, two lanes.
 *
 * ## What broke
 *
 * The mac-gpu-b seeded-parity fixture resolves to a 1.0309px dot spacing and a
 * 0.4845px max radius, so every dot is narrower than one backing pixel. At that
 * size arc coverage depends on the rasterizer: measured on this fixture,
 * node-canvas/Cairo deposits a dot's true area coverage while Chromium/Skia
 * deposits far less ink and almost no edge energy (foreground coverage 0.011 vs
 * 0.179, edge density 0.0019 vs 0.042). halftone.frag had been hand-calibrated
 * against a captured GPU readback with a fixed +/-0.25px support and a 1.3x
 * DENSE_ENERGY_GAIN, which reproduced neither rasterizer and drove the fixture
 * to a 3.755 coverage ratio and a 7.789 edge-density ratio — identically at DPR
 * 1 and DPR 2, which is what ruled DPR scaling out as the cause.
 *
 * ## The contract this locks
 *
 * At or below `DENSE_DOT_SPACING_PX` both lanes stop drawing/approximating dots
 * and evaluate the SAME closed-form `dotPixelCoverage()` over the lattice. The
 * CPU and shader each sample only the nearest lattice node per channel.
 * Neither reads a derivative, so the coverage rule is independent of DPR;
 * driver precision and actual frame cost remain browser-test concerns.
 *
 * These tests own the CPU half plus the shared rule's mathematical properties.
 * The GPU half's text contract is asserted in halftone-unify.test.ts, and the
 * end-to-end CPU/GPU ratio is the seeded-parity visual-regression suite's job.
 */
import { describe, it, expect, vi } from 'vitest';
import { createCanvas } from 'canvas';
import {
  COLOR_SCHEMES,
  capSchemeTo8,
  createRandom,
  hashString,
  type PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { halftone, dotPixelCoverage, DENSE_DOT_SPACING_PX } from '../halftone.js';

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

const SIZE = 400;

/**
 * The seeded-parity harness limits the scheme to slots 0..2 before capturing,
 * so the rendered lanes only ever see these three colors.
 */
const SCHEME = capSchemeTo8({
  ...COLOR_SCHEMES.find((scheme) => scheme.name === 'Default')!,
  palette: ['#2d2d2d', '#b5524a', '#5ea85e'],
});
const BACKGROUND: readonly [number, number, number] = [0x2d, 0x2d, 0x2d];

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

/** Literal mac-gpu-a resolved params — the non-dense control. */
const MAC_GPU_A = {
  dotSpacing: 16,
  channelCount: 2,
  noiseOctaves: 2,
  pulseAmplitude: 0.45,
  pulseSpatialFreq: 0.01,
  pulsePhase: 0,
  granularity: 2.35,
  dotRadiusFrac: 0.46,
  inkOpacity: 0.6,
} as const;

/** Colour distance at which seeded-parity counts a pixel as foreground. */
const COLOR_TOLERANCE = 42;
/** Sobel magnitude at which seeded-parity counts a pixel as an edge. */
const EDGE_THRESHOLD = 22;

function renderCpu(
  slug: string,
  params: Readonly<Record<string, number>>,
  size: number = SIZE,
): Uint8ClampedArray {
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d');
  halftone.generate(ctx as unknown as CanvasRenderingContext2D, {
    width: size,
    height: size,
    rand: createRandom(hashString(slug)),
    colorScheme: SCHEME,
    frameIndex: 0,
    timeSec: 0,
    params,
  } as unknown as PatternOptions);
  return new Uint8ClampedArray(ctx.getImageData(0, 0, size, size).data);
}

/**
 * Foreground coverage and edge density, computed exactly as
 * `measureFrameStructure` in seeded-parity-contract.ts does, so the numbers
 * below are directly comparable to the ratios that suite asserts.
 */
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

function resolvedSpacing(params: Readonly<Record<string, number>>): number {
  return halftone.gpu!.buildUniforms!({
    width: SIZE,
    height: SIZE,
    rand: () => 0,
    colorScheme: SCHEME,
    params,
  } as unknown as PatternOptions).u_dotSpacing as number;
}

const SHADER_CODE = (await halftone.gpu!.loadFragSource())
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/\/\/[^\n]*/g, ' ');

describe('halftone dense-regime coverage rule (#5718)', () => {
  it('routes mac-gpu-b into the dense regime and mac-gpu-a out of it', () => {
    expect(resolvedSpacing(MAC_GPU_B)).toBeCloseTo(1.030927835, 6);
    expect(resolvedSpacing(MAC_GPU_B)).toBeLessThanOrEqual(DENSE_DOT_SPACING_PX);
    expect(resolvedSpacing(MAC_GPU_A)).toBeCloseTo(6.808510638, 6);
    expect(resolvedSpacing(MAC_GPU_A)).toBeGreaterThan(DENSE_DOT_SPACING_PX);
  });

  it.each([
    { spacing: 0.6, dense: true },
    { spacing: DENSE_DOT_SPACING_PX, dense: true },
    { spacing: DENSE_DOT_SPACING_PX + 0.00001, dense: false },
  ])('uses the expected CPU raster path at $spacing px', ({ spacing, dense }) => {
    const canvas = createCanvas(32, 32);
    const ctx = canvas.getContext('2d');
    const imagePaint = vi.spyOn(ctx, 'putImageData');
    const arcPaint = vi.spyOn(ctx, 'arc');
    halftone.generate(ctx as unknown as CanvasRenderingContext2D, {
      width: 32,
      height: 32,
      rand: createRandom(hashString('mac-gpu-b')),
      colorScheme: SCHEME,
      params: {
        ...MAC_GPU_B,
        dotSpacing: 3,
        granularity: 3 / spacing,
        dotRadiusFrac: 0.7,
        pulsePhase: 1,
      },
    });
    expect(imagePaint).toHaveBeenCalledTimes(dense ? 1 : 0);
    if (dense) expect(arcPaint).not.toHaveBeenCalled();
    else expect(arcPaint).toHaveBeenCalled();
  });

  it('gives the CPU lane the structure the shader now produces at mac-gpu-b', () => {
    const { coverage, edgeDensity } = measure(renderCpu('mac-gpu-b', MAC_GPU_B));
    // These CPU measurements are the targets for browser parity verification.
    // Captured from the post-fix CPU render; the browser's pre-fix arc output
    // was 0.01108 / 0.00187, i.e. a barely visible smear.
    //
    // These are the NEAREST-CELL numbers. Summing every overlapping cell's dot
    // instead gave 0.17947 / 0.04201, but cost ~3.25 fBm evaluations per channel
    // per fragment, which starved the main thread at a DPR 2 backing. The trade is
    // documented on renderDenseHalftone(); both lanes apply the truncation.
    expect(coverage).toBeCloseTo(0.17570, 4);
    expect(edgeDensity).toBeCloseTo(0.03749, 4);
    // Guards the regression itself rather than the literal: the old Chromium
    // arc render fell an order of magnitude below the shader on both axes.
    expect(coverage).toBeGreaterThan(0.1);
    expect(edgeDensity).toBeGreaterThan(0.02);
  });

  it('leaves the non-dense mac-gpu-a lane on the arc path', () => {
    const { coverage, edgeDensity } = measure(renderCpu('mac-gpu-a', MAC_GPU_A));
    // Deliberately a range, not a literal: above DENSE_DOT_SPACING_PX this lane
    // still goes through ctx.arc(), so the exact numbers belong to whichever
    // rasterizer runs the test (node-canvas here, Skia in the browser). What
    // pgen#5718 must not disturb is that the dots stay large and well separated.
    expect(coverage).toBeGreaterThan(0.2);
    expect(coverage).toBeLessThan(0.3);
    expect(edgeDensity).toBeGreaterThan(0.4);
    expect(edgeDensity).toBeLessThan(0.55);
  });

  it('keeps the coverage kernel itself energy-exact', () => {
    // dotPixelCoverage is still an exact area integral: summed over a unit-pitch
    // grid of sample offsets it recovers PI*r^2. This is a property of the
    // helper, and it is what makes the two lanes' arithmetic trustworthy. What
    // the RENDER does with it is a separate question, covered by the next test.
    for (const radius of [0.12, 0.3, 0.4845, 0.8]) {
      let total = 0;
      const steps = 40;
      for (let j = 0; j < steps; j++) {
        for (let i = 0; i < steps; i++) {
          const dx = (i / steps) - 0.5;
          const dy = (j / steps) - 0.5;
          for (let ny = -3; ny <= 3; ny++) {
            for (let nx = -3; nx <= 3; nx++) {
              total += dotPixelCoverage(Math.hypot(dx + nx, dy + ny), radius);
            }
          }
        }
      }
      expect(total / (steps * steps)).toBeCloseTo(Math.PI * radius * radius, 4);
    }
  });

  it('documents the ink the nearest-cell rule deliberately drops', () => {
    // Sampling only the owning cell truncates each dot's coverage at the cell
    // boundary, so the render does NOT conserve ink — the tail that falls in a
    // neighbouring cell is lost. That is the deliberate cost of getting back to
    // one fBm evaluation per channel per fragment. Pinning the retained
    // fraction here makes the truncation a stated contract instead of a
    // silent approximation, and catches a change to either the kernel or the
    // cell size that would move it.
    const spacing = resolvedSpacing(MAC_GPU_B);
    const radius = spacing * MAC_GPU_B.dotRadiusFrac;
    const steps = 400;
    let retained = 0;
    for (let j = 0; j < steps; j++) {
      for (let i = 0; i < steps; i++) {
        // Sample offsets spanning exactly one cell, centred on the node.
        const dx = ((i + 0.5) / steps - 0.5) * spacing;
        const dy = ((j + 0.5) / steps - 0.5) * spacing;
        retained += dotPixelCoverage(Math.hypot(dx, dy), radius);
      }
    }
    // Mean coverage per sample times the cell's pixel count = ink kept per dot.
    const inkPerDot = (retained / (steps * steps)) * spacing * spacing;
    const exactInk = Math.PI * radius * radius;
    // ~66%: the kernel's support is a disk of radius r + 1/sqrt(PI) = 1.05px
    // (area 3.46px^2) while the cell holding it is only 1.06px^2, so a third of
    // this maximum-radius dot's ink falls outside its own cell and is dropped.
    expect(inkPerDot / exactInk).toBeCloseTo(0.6591, 3);
    // Sanity: truncation only ever loses ink, never invents it.
    expect(inkPerDot).toBeLessThan(exactInk);
  });

  it('is derivative-free and therefore DPR-independent by construction', () => {
    // A pure function of (distance, radius) in backing pixels cannot vary with
    // devicePixelRatio: identical inputs, identical output, no fwidth term.
    expect(dotPixelCoverage(0, 0.4845)).toBeCloseTo(Math.PI * 0.4845 ** 2, 12);
    expect(dotPixelCoverage(2, 0.4845)).toBe(0);
    expect(dotPixelCoverage(0.5, 0)).toBe(0);
    // Monotonically decreasing in distance, and never above a full pixel.
    let previous = Number.POSITIVE_INFINITY;
    for (let dist = 0; dist <= 2; dist += 0.05) {
      const value = dotPixelCoverage(dist, 0.4845);
      expect(value).toBeLessThanOrEqual(1);
      expect(value).toBeLessThanOrEqual(previous + 1e-12);
      previous = value;
    }
  });

  it('keeps the CPU on the seed-resolved sub-pixel lattice at every canvas size (#5892)', () => {
    // The old area-based Canvas2D density cap (width*height >= 512x512) is
    // gone: mac-gpu-b's ~1.031px dotSpacing is a pure function of dotSpacing
    // and granularity, independent of width/height, so an 800x800 canvas must
    // stay on the dense pixel path exactly like a 511x511 canvas does instead
    // of being re-spaced to 10px.
    const small = measure(renderCpu('mac-gpu-b', MAC_GPU_B, 511));
    const large = measure(renderCpu('mac-gpu-b', MAC_GPU_B, 800));
    // Structural edge-density band (not a wall-clock budget): both canvases
    // resolve the SAME sub-pixel lattice, so their edge density should track
    // each other rather than the 10px-vs-sub-pixel gap the old cap produced
    // (which pushed the ratio past 2x).
    expect(large.edgeDensity).toBeGreaterThan(small.edgeDensity * 0.5);
    expect(large.edgeDensity).toBeLessThan(small.edgeDensity * 2);
  });

  it('bounds the dense CPU render below the existing regression budget', () => {
    // A canary for an order-of-magnitude regression, not a precise budget —
    // CI machines vary, so the bound is deliberately loose.
    //
    // Justification for the number: at the mac-gpu-b params the pre-pgen#5718 arc
    // path had to hand Canvas2D ~480k sub-pixel arcs per frame and measured
    // 260-1350 ms locally at 400x400 (it is heavily allocator-bound, hence the
    // spread). Keep the existing 4000ms canary after switching from a splat to
    // nearest-node sampling; this is not a benchmark of relative frame cost.
    const started = performance.now();
    renderCpu('mac-gpu-b', MAC_GPU_B, 511);
    expect(performance.now() - started).toBeLessThan(4000);
  });

  it('keeps the shader dense branch at one lattice node per channel', () => {
    const denseStart = SHADER_CODE.indexOf('if (u_dotSpacing <= DENSE_DOT_SPACING_PX)');
    const denseEnd = SHADER_CODE.indexOf('} else {', denseStart);
    expect(denseStart).toBeGreaterThan(-1);
    expect(denseEnd).toBeGreaterThan(denseStart);
    const denseBranch = SHADER_CODE.slice(denseStart, denseEnd);

    // Count calls in the production branch, so adding a differently named
    // neighbour loop or unrolling extra samples also fails this guard.
    expect(denseBranch).not.toMatch(/\b(for|while|do)\b/);
    expect(denseBranch.match(/\bdotRadiusAtNode\s*\(/g)).toHaveLength(1);
    expect(denseBranch.match(/\bnodeCanvasFor\s*\(/g)).toHaveLength(1);
    expect(denseBranch.match(/\bdotPixelCoverage\s*\(/g)).toHaveLength(1);

    const radiusHelper = SHADER_CODE.slice(
      SHADER_CODE.indexOf('float dotRadiusAtNode('),
      SHADER_CODE.indexOf('void main()'),
    );
    expect(radiusHelper.match(/\bfbmVN\s*\(/g)).toHaveLength(1);
    expect(radiusHelper).not.toMatch(/\b(for|while|do|exp2)\b/);
    const mainPrologue = SHADER_CODE.slice(
      SHADER_CODE.indexOf('void main()'),
      SHADER_CODE.indexOf('for (int ch'),
    );
    expect(mainPrologue.match(/\bexp2\s*\(/g)).toHaveLength(1);
    expect(SHADER_CODE.match(/\bexp2\s*\(/g)).toHaveLength(1);
  });

  it('keeps the dense CPU render deterministic for a seed', () => {
    const first = renderCpu('mac-gpu-b', MAC_GPU_B);
    const second = renderCpu('mac-gpu-b', MAC_GPU_B);
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
  });
});
