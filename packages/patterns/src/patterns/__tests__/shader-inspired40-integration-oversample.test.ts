// Per-test timeouts below are sized >=10x each test's healthy CI duration on the
// 2-vCPU runner (floor 30s, never lowered below a prior value), for observed
// runner CPU starvation (pgen#5825) — see run 35617652484, job 106401584420.
import { createHash } from 'node:crypto';
import { createCanvas } from 'canvas';
import { afterEach, describe, expect, it } from 'vitest';
import { createRandom, getPatternKind, resolveModulatedParams, type ColorScheme, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { getGranularityParamKey, getOversampleCompensation, hasExplicitOversampleCompensation, OVERSAMPLE_MUL } from '../../oversample.js';
import { PATTERN_SEARCH_METADATA } from '../../search-metadata.js';
import { patternRegistry } from '../index.js';
import { shaderInspired40B01 } from '../registry/shader-inspired40-b01.js';
import { shaderInspired40B02 } from '../registry/shader-inspired40-b02.js';
import { shaderInspired40B03 } from '../registry/shader-inspired40-b03.js';
import { shaderInspired40B04 } from '../registry/shader-inspired40-b04.js';
import { shaderInspired40B05 } from '../registry/shader-inspired40-b05.js';
import { shaderInspired40B06 } from '../registry/shader-inspired40-b06.js';
import { shaderInspired40B07 } from '../registry/shader-inspired40-b07.js';
import { shaderInspired40B08 } from '../registry/shader-inspired40-b08.js';
import { shaderInspired40B09 } from '../registry/shader-inspired40-b09.js';
import { shaderInspired40B10 } from '../registry/shader-inspired40-b10.js';

afterEach(async () => {
  // Yield a macrotask between synchronous cases so Vitest's worker RPC can read its onTaskUpdate ack (60 s birpc timeout in Vitest 3.x).
  await new Promise<void>((resolve) => setImmediate(resolve));
});

const EXPECTED_SLUGS = [
  'nacre-growth-terraces',
  'retroreflective-bead-sheet',
  'lenticular-palette-flip',
  'microprism-foil-sweep',
  'anodized-interference-bands',
  'chromatic-penumbra-lattice',
  'sea-surface-sunglint',
  'frost-thaw-windows',
  'rayleigh-benard-cell-map',
  'taylor-couette-vortex-section',
  'kelvin-helmholtz-billow-train',
  'lagrangian-dye-fold',
  'hall-effect-current-map',
  'polarization-ellipse-tiles',
  'electrostatic-equipotential-drift',
  'magnetic-domain-wall-creep',
  'marangoni-cell-mosaic',
  'interferometer-fringe-shear',
  'capillary-soak-front',
  'contour-basin-fill-tide',
  'subpixel-moire-screen',
  'thermal-printer-ghost-roll',
  'flip-dot-ripple-wall',
  'e-ink-refresh-front',
  'codec-motion-vector-blocks',
  'stereographic-circle-net',
  'zipper-color-exchange',
  'venetian-slat-depth-wave',
  'clifford-torus-projection',
  'quaternion-julia-slice',
  'mobius-ribbon-conveyor',
  'conformal-square-disk-flow',
  'radiolarian-silica-atlas',
  'siphonophore-bell-chain',
  'ctenophore-comb-pulse',
  'cephalopod-chromatophore-wave',
  'acoustic-metamaterial-cells',
  'photonic-crystal-defect-waveguide',
  'nematic-director-defect-drift',
  'acoustic-levitation-node-drift',
] as const;

const BATCHES = [
  shaderInspired40B01,
  shaderInspired40B02,
  shaderInspired40B03,
  shaderInspired40B04,
  shaderInspired40B05,
  shaderInspired40B06,
  shaderInspired40B07,
  shaderInspired40B08,
  shaderInspired40B09,
  shaderInspired40B10,
] as const;
const NEW_PATTERNS = BATCHES.flat();

const EXPECTED_FAMILIES: Readonly<Record<(typeof EXPECTED_SLUGS)[number], string>> = {
  'nacre-growth-terraces': 'stone-crystal-glass',
  'retroreflective-bead-sheet': 'stone-crystal-glass',
  'lenticular-palette-flip': 'optical-illusions',
  'microprism-foil-sweep': 'stone-crystal-glass',
  'anodized-interference-bands': 'stone-crystal-glass',
  'chromatic-penumbra-lattice': 'optical-illusions',
  'sea-surface-sunglint': 'glow-liquid-cosmic',
  'frost-thaw-windows': 'stone-crystal-glass',
  'rayleigh-benard-cell-map': 'science-diagrams',
  'taylor-couette-vortex-section': 'science-diagrams',
  'kelvin-helmholtz-billow-train': 'noise-flow-marble',
  'lagrangian-dye-fold': 'noise-flow-marble',
  'hall-effect-current-map': 'science-diagrams',
  'polarization-ellipse-tiles': 'science-diagrams',
  'electrostatic-equipotential-drift': 'science-diagrams',
  'magnetic-domain-wall-creep': 'science-diagrams',
  'marangoni-cell-mosaic': 'cells-voronoi-packing',
  'interferometer-fringe-shear': 'optical-illusions',
  'capillary-soak-front': 'print-halftone-dither',
  'contour-basin-fill-tide': 'maps-terrain',
  'subpixel-moire-screen': 'print-halftone-dither',
  'thermal-printer-ghost-roll': 'print-halftone-dither',
  'flip-dot-ripple-wall': 'dots-spots',
  'e-ink-refresh-front': 'print-halftone-dither',
  'codec-motion-vector-blocks': 'art-movements-retro',
  'stereographic-circle-net': 'grids-lattices',
  'zipper-color-exchange': 'zigzag-chevron',
  'venetian-slat-depth-wave': 'stripes-lines',
  'clifford-torus-projection': 'curves-spirographs',
  'quaternion-julia-slice': 'fractals-lsystems',
  'mobius-ribbon-conveyor': 'three-d-dimensional',
  'conformal-square-disk-flow': 'optical-illusions',
  'radiolarian-silica-atlas': 'nature-animal',
  'siphonophore-bell-chain': 'nature-animal',
  'ctenophore-comb-pulse': 'nature-animal',
  'cephalopod-chromatophore-wave': 'nature-animal',
  'acoustic-metamaterial-cells': 'science-diagrams',
  'photonic-crystal-defect-waveguide': 'circuits-networks',
  'nematic-director-defect-drift': 'science-diagrams',
  'acoustic-levitation-node-drift': 'science-diagrams',
};

const EXPECTED_FAMILY_LABELS: Readonly<Record<string, string>> = {
  'art-movements-retro': 'Art Movements & Retro',
  'cells-voronoi-packing': 'Cells, Voronoi & Packing',
  'circuits-networks': 'Circuits & Networks',
  'curves-spirographs': 'Curves & Spirographs',
  'dots-spots': 'Dots & Spots',
  'fractals-lsystems': 'Fractals & L-Systems',
  'glow-liquid-cosmic': 'Glow, Liquid & Cosmic',
  'grids-lattices': 'Grids & Lattices',
  'maps-terrain': 'Maps & Terrain',
  'nature-animal': 'Nature, Botanical & Animal',
  'noise-flow-marble': 'Noise, Flow & Marble',
  'optical-illusions': 'Optical Illusions',
  'print-halftone-dither': 'Print, Halftone & Dither',
  'science-diagrams': 'Science & Diagrams',
  'stone-crystal-glass': 'Stone, Crystal & Glass',
  'stripes-lines': 'Stripes & Lines',
  'three-d-dimensional': '3D & Dimensional',
  'zigzag-chevron': 'Zigzag & Chevron',
};

const EXPECTED_SCHEMES: Readonly<Record<(typeof EXPECTED_SLUGS)[number], 'indexed' | 'cyclic'>> = {
  'nacre-growth-terraces': 'cyclic',
  'retroreflective-bead-sheet': 'indexed',
  'lenticular-palette-flip': 'indexed',
  'microprism-foil-sweep': 'cyclic',
  'anodized-interference-bands': 'cyclic',
  'chromatic-penumbra-lattice': 'indexed',
  'sea-surface-sunglint': 'cyclic',
  'frost-thaw-windows': 'indexed',
  'rayleigh-benard-cell-map': 'indexed',
  'taylor-couette-vortex-section': 'indexed',
  'kelvin-helmholtz-billow-train': 'cyclic',
  'lagrangian-dye-fold': 'cyclic',
  'hall-effect-current-map': 'indexed',
  'polarization-ellipse-tiles': 'cyclic',
  'electrostatic-equipotential-drift': 'indexed',
  'magnetic-domain-wall-creep': 'indexed',
  'marangoni-cell-mosaic': 'indexed',
  'interferometer-fringe-shear': 'indexed',
  'capillary-soak-front': 'indexed',
  'contour-basin-fill-tide': 'cyclic',
  'subpixel-moire-screen': 'indexed',
  'thermal-printer-ghost-roll': 'indexed',
  'flip-dot-ripple-wall': 'indexed',
  'e-ink-refresh-front': 'indexed',
  'codec-motion-vector-blocks': 'indexed',
  'stereographic-circle-net': 'cyclic',
  'zipper-color-exchange': 'indexed',
  'venetian-slat-depth-wave': 'indexed',
  'clifford-torus-projection': 'cyclic',
  'quaternion-julia-slice': 'cyclic',
  'mobius-ribbon-conveyor': 'cyclic',
  'conformal-square-disk-flow': 'indexed',
  'radiolarian-silica-atlas': 'indexed',
  'siphonophore-bell-chain': 'indexed',
  'ctenophore-comb-pulse': 'cyclic',
  'cephalopod-chromatophore-wave': 'cyclic',
  'acoustic-metamaterial-cells': 'indexed',
  'photonic-crystal-defect-waveguide': 'indexed',
  'nematic-director-defect-drift': 'indexed',
  'acoustic-levitation-node-drift': 'indexed',
};

const EXPECTED_CARRIERS = {
  'lenticular-palette-flip': ['viewPhase', 'sine', Math.PI],
  'microprism-foil-sweep': ['lightPhase', 'sawtooth', Math.PI],
  'sea-surface-sunglint': ['wavePhase', 'sawtooth', Math.PI],
  'frost-thaw-windows': ['thawPhase', 'sawtooth', Math.PI, 0.5],
  'kelvin-helmholtz-billow-train': ['flowPhase', 'sawtooth', Math.PI],
  'lagrangian-dye-fold': ['foldPhase', 'sawtooth', Math.PI],
  'electrostatic-equipotential-drift': ['orbitPhase', 'sawtooth', Math.PI],
  'magnetic-domain-wall-creep': ['fieldPhase', 'sine', Math.PI],
  'capillary-soak-front': ['soakPhase', 'sine', Math.PI],
  'contour-basin-fill-tide': ['tidePhase', 'sine', Math.PI],
  'flip-dot-ripple-wall': ['flipPhase', 'sawtooth', Math.PI],
  'e-ink-refresh-front': ['refreshPhase', 'sawtooth', Math.PI],
  'zipper-color-exchange': ['zipPhase', 'sine', Math.PI],
  'venetian-slat-depth-wave': ['tiltPhase', 'sawtooth', Math.PI],
  'mobius-ribbon-conveyor': ['conveyorPhase', 'sawtooth', Math.PI],
  'conformal-square-disk-flow': ['mapPhase', 'sine', Math.PI],
  'ctenophore-comb-pulse': ['pulsePhase', 'sawtooth', Math.PI],
  'cephalopod-chromatophore-wave': ['camouflagePhase', 'sawtooth', Math.PI],
  'nematic-director-defect-drift': ['defectPhase', 'sawtooth', Math.PI],
  'acoustic-levitation-node-drift': ['nodePhase', 'sine', Math.PI],
} as const;

const EXACT_TWO_PI_CARRIERS = new Set<string>([
  'lenticular-palette-flip',
  'kelvin-helmholtz-billow-train',
  'lagrangian-dye-fold',
  'electrostatic-equipotential-drift',
  'capillary-soak-front',
  'contour-basin-fill-tide',
  'venetian-slat-depth-wave',
  'mobius-ribbon-conveyor',
  'conformal-square-disk-flow',
]);

const SAWTOOTH_SEAM_REPAIRS = [
  {
    slug: 'kelvin-helmholtz-billow-train',
    carrier: 'flowPhase',
    frozen: {
      billowScale: 9.5,
      shearStrength: 0.65,
      curlTightness: 0.5,
      flowPhase: 1.5708,
      granularity: 1.45,
    },
  },
  {
    slug: 'lagrangian-dye-fold',
    carrier: 'foldPhase',
    frozen: {
      stripeDensity: 42,
      foldStrength: 0.35,
      foldCount: 3,
      foldPhase: 1.5708,
      granularity: 1.45,
    },
  },
  {
    slug: 'electrostatic-equipotential-drift',
    carrier: 'orbitPhase',
    frozen: {
      chargeCount: 4,
      contourLevels: 20,
      chargeOrbit: 0.25,
      orbitPhase: 1.5708,
      granularity: 1.45,
    },
  },
  {
    slug: 'venetian-slat-depth-wave',
    carrier: 'tiltPhase',
    frozen: {
      slatHeight: 37,
      depth: 0.45,
      backShade: 0.35,
      tiltPhase: 1.5708,
      granularity: 1.45,
    },
  },
  {
    slug: 'mobius-ribbon-conveyor',
    carrier: 'conveyorPhase',
    frozen: {
      ribbonWidth: 0.47,
      twistDepth: 0.45,
      perspective: 0.3,
      conveyorPhase: 1.5708,
      granularity: 1.45,
    },
  },
] as const;

const SINE_CREST_REPAIRS = [
  {
    slug: 'lenticular-palette-flip',
    carrier: 'viewPhase',
    frozen: {
      lensPitch: 23,
      ridgeStrength: 0.4,
      fieldAngle: 135,
      viewPhase: 1.5708,
      granularity: 1.45,
    },
  },
  {
    slug: 'capillary-soak-front',
    carrier: 'soakPhase',
    frozen: {
      fiberScale: 11.5,
      wickBranching: 0.3,
      rimWidth: 0.23,
      soakPhase: 1.5708,
      granularity: 1.45,
    },
  },
  {
    slug: 'contour-basin-fill-tide',
    carrier: 'tidePhase',
    frozen: {
      basinScale: 9.5,
      contourLevels: 19,
      tideRange: 0.25,
      tidePhase: 1.5708,
      granularity: 1.45,
    },
  },
  {
    slug: 'conformal-square-disk-flow',
    carrier: 'mapPhase',
    frozen: {
      gridDensity: 29,
      mappingStrength: 0.25,
      lineWidth: 2.7,
      mapPhase: 1.5708,
      granularity: 1.45,
    },
  },
] as const;

const TEST_SCHEME: ColorScheme = {
  id: 'shader-inspired40-oversample',
  name: 'Shader Inspired 40 Oversample',
  palette: [
    '#f7f3e8', '#16253d', '#dc513f', '#38a89d',
    '#f1bb49', '#754a91', '#9bd35a', '#dc78a6',
  ],
};

type MetricName =
  | 'rgb-gradient-energy'
  | 'luma-transition-density'
  | 'color-transition-density'
  | 'horizontal-transition-density'
  | 'vertical-transition-density'
  | 'lag8-luma-energy';

type Metrics = Record<MetricName, number>;

interface OversampleCase {
  slug: (typeof EXPECTED_SLUGS)[number];
  metric: MetricName;
  tolerance: number;
  minimumWinRatio: number;
}

// Each row freezes the structure signal used for this pattern, the maximum
// direct-vs-crop relative error, and the minimum improvement over both wrong
// compensation candidates. The two deliberately looser tolerances retain
// genuinely material wins for the diffuse capillary and Mobius structures.
const OVERSAMPLE_CASES = [
  { slug: 'nacre-growth-terraces', metric: 'luma-transition-density', tolerance: 0.05, minimumWinRatio: 0.25 },
  { slug: 'retroreflective-bead-sheet', metric: 'horizontal-transition-density', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'lenticular-palette-flip', metric: 'horizontal-transition-density', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'microprism-foil-sweep', metric: 'rgb-gradient-energy', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'anodized-interference-bands', metric: 'horizontal-transition-density', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'chromatic-penumbra-lattice', metric: 'color-transition-density', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'sea-surface-sunglint', metric: 'rgb-gradient-energy', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'frost-thaw-windows', metric: 'horizontal-transition-density', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'rayleigh-benard-cell-map', metric: 'color-transition-density', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'taylor-couette-vortex-section', metric: 'lag8-luma-energy', tolerance: 0.3, minimumWinRatio: 0.4 },
  { slug: 'kelvin-helmholtz-billow-train', metric: 'horizontal-transition-density', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'lagrangian-dye-fold', metric: 'color-transition-density', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'hall-effect-current-map', metric: 'lag8-luma-energy', tolerance: 0.35, minimumWinRatio: 0.4 },
  { slug: 'polarization-ellipse-tiles', metric: 'vertical-transition-density', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'electrostatic-equipotential-drift', metric: 'rgb-gradient-energy', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'magnetic-domain-wall-creep', metric: 'horizontal-transition-density', tolerance: 0.08, minimumWinRatio: 0.5 },
  { slug: 'marangoni-cell-mosaic', metric: 'color-transition-density', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'interferometer-fringe-shear', metric: 'horizontal-transition-density', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'capillary-soak-front', metric: 'lag8-luma-energy', tolerance: 0.75, minimumWinRatio: 0.15 },
  { slug: 'contour-basin-fill-tide', metric: 'color-transition-density', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'subpixel-moire-screen', metric: 'horizontal-transition-density', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'thermal-printer-ghost-roll', metric: 'rgb-gradient-energy', tolerance: 0.1, minimumWinRatio: 0.5 },
  { slug: 'flip-dot-ripple-wall', metric: 'color-transition-density', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'e-ink-refresh-front', metric: 'lag8-luma-energy', tolerance: 0.1, minimumWinRatio: 0.5 },
  { slug: 'codec-motion-vector-blocks', metric: 'horizontal-transition-density', tolerance: 0.18, minimumWinRatio: 0.5 },
  { slug: 'stereographic-circle-net', metric: 'vertical-transition-density', tolerance: 0.06, minimumWinRatio: 0.5 },
  { slug: 'zipper-color-exchange', metric: 'horizontal-transition-density', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'venetian-slat-depth-wave', metric: 'rgb-gradient-energy', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'clifford-torus-projection', metric: 'color-transition-density', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'quaternion-julia-slice', metric: 'color-transition-density', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'mobius-ribbon-conveyor', metric: 'vertical-transition-density', tolerance: 0.65, minimumWinRatio: 0.1 },
  { slug: 'conformal-square-disk-flow', metric: 'color-transition-density', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'radiolarian-silica-atlas', metric: 'color-transition-density', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'siphonophore-bell-chain', metric: 'rgb-gradient-energy', tolerance: 0.02, minimumWinRatio: 0.5 },
  { slug: 'ctenophore-comb-pulse', metric: 'vertical-transition-density', tolerance: 0.2, minimumWinRatio: 0.5 },
  { slug: 'cephalopod-chromatophore-wave', metric: 'rgb-gradient-energy', tolerance: 0.25, minimumWinRatio: 0.5 },
  { slug: 'acoustic-metamaterial-cells', metric: 'rgb-gradient-energy', tolerance: 0.01, minimumWinRatio: 0.5 },
  { slug: 'photonic-crystal-defect-waveguide', metric: 'color-transition-density', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'nematic-director-defect-drift', metric: 'color-transition-density', tolerance: 0.05, minimumWinRatio: 0.5 },
  { slug: 'acoustic-levitation-node-drift', metric: 'vertical-transition-density', tolerance: 0.01, minimumWinRatio: 0.5 },
] as const satisfies readonly OversampleCase[];

function compositeChannel(data: Uint8ClampedArray, offset: number, channel: number): number {
  const alpha = data[offset + 3] / 255;
  return data[offset + channel] * alpha + 255 * (1 - alpha);
}

function luma(red: number, green: number, blue: number): number {
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
}

function measureStructure(data: Uint8ClampedArray, width: number, height: number): Metrics {
  let rgbDelta = 0;
  let lumaTransitions = 0;
  let colorTransitions = 0;
  let horizontalTransitions = 0;
  let verticalTransitions = 0;
  let adjacentPairs = 0;
  let horizontalPairs = 0;
  let verticalPairs = 0;
  let lag8Delta = 0;
  let lag8Pairs = 0;

  const compare = (leftOffset: number, rightOffset: number, direction: 'x' | 'y'): void => {
    const leftRed = compositeChannel(data, leftOffset, 0);
    const leftGreen = compositeChannel(data, leftOffset, 1);
    const leftBlue = compositeChannel(data, leftOffset, 2);
    const rightRed = compositeChannel(data, rightOffset, 0);
    const rightGreen = compositeChannel(data, rightOffset, 1);
    const rightBlue = compositeChannel(data, rightOffset, 2);
    const delta = Math.abs(leftRed - rightRed)
      + Math.abs(leftGreen - rightGreen)
      + Math.abs(leftBlue - rightBlue);
    const lumaDelta = Math.abs(
      luma(leftRed, leftGreen, leftBlue) - luma(rightRed, rightGreen, rightBlue),
    );
    rgbDelta += delta / 765;
    adjacentPairs += 1;
    if (lumaDelta > 18) lumaTransitions += 1;
    if (delta > 72) colorTransitions += 1;
    if (direction === 'x') {
      horizontalPairs += 1;
      if (delta > 72) horizontalTransitions += 1;
    } else {
      verticalPairs += 1;
      if (delta > 72) verticalTransitions += 1;
    }
  };

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      if (x + 1 < width) compare(offset, offset + 4, 'x');
      if (y + 1 < height) compare(offset, offset + width * 4, 'y');
      if (x + 8 < width) {
        const lagOffset = offset + 8 * 4;
        const here = luma(
          compositeChannel(data, offset, 0),
          compositeChannel(data, offset, 1),
          compositeChannel(data, offset, 2),
        );
        const there = luma(
          compositeChannel(data, lagOffset, 0),
          compositeChannel(data, lagOffset, 1),
          compositeChannel(data, lagOffset, 2),
        );
        lag8Delta += Math.abs(here - there) / 255;
        lag8Pairs += 1;
      }
    }
  }

  return {
    'rgb-gradient-energy': rgbDelta / Math.max(1, adjacentPairs),
    'luma-transition-density': lumaTransitions / Math.max(1, adjacentPairs),
    'color-transition-density': colorTransitions / Math.max(1, adjacentPairs),
    'horizontal-transition-density': horizontalTransitions / Math.max(1, horizontalPairs),
    'vertical-transition-density': verticalTransitions / Math.max(1, verticalPairs),
    'lag8-luma-energy': lag8Delta / Math.max(1, lag8Pairs),
  };
}

function renderMetric(
  pattern: PatternGenerator,
  size: number,
  granularity: number,
  metric: MetricName,
): number {
  const cropSize = 400;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d');
  const params = Object.fromEntries(
    (pattern.paramDefs ?? []).map((def) => [def.key, def.defaultValue]),
  );
  params.granularity = granularity;

  try {
    pattern.generate(ctx as unknown as CanvasRenderingContext2D, {
      width: size,
      height: size,
      rand: createRandom(4986),
      colorScheme: TEST_SCHEME,
      params,
    });
    const offset = (size - cropSize) / 2;
    const pixels = ctx.getImageData(offset, offset, cropSize, cropSize).data;
    return measureStructure(pixels, cropSize, cropSize)[metric];
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function relativeError(candidate: number, reference: number): number {
  return Math.abs(candidate - reference) / Math.max(Math.abs(reference), 1e-6);
}

function renderHostMotionFrame(
  pattern: PatternGenerator,
  params: Record<string, number>,
): Uint8ClampedArray {
  const width = 960;
  const height = 540;
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  pattern.generate(context as unknown as CanvasRenderingContext2D, {
    width,
    height,
    rand: createRandom(42),
    colorScheme: TEST_SCHEME,
    params,
  });
  return context.getImageData(0, 0, width, height).data;
}

function materialMotionMetrics(left: Uint8ClampedArray, right: Uint8ClampedArray): {
  materialFraction: number;
  meanAbsoluteRgb: number;
} {
  let material = 0;
  let absolute = 0;
  const pixels = left.length / 4;
  for (let index = 0; index < left.length; index += 4) {
    const red = Math.abs(left[index] - right[index]);
    const green = Math.abs(left[index + 1] - right[index + 1]);
    const blue = Math.abs(left[index + 2] - right[index + 2]);
    if (Math.max(red, green, blue) >= 8) material++;
    absolute += red + green + blue;
  }
  return {
    materialFraction: material / pixels,
    meanAbsoluteRgb: absolute / (pixels * 3),
  };
}

function hostFrameDigest(frame: Uint8ClampedArray): string {
  return createHash('sha256').update(frame).digest('hex');
}

describe('Shader-Inspired Patterns 40 integration (#4986)', () => {
  it('registers the literal 40-slug union in exact batch order, exactly once', () => {
    const exportedSlugs = NEW_PATTERNS.map((pattern) => pattern.name);
    expect(EXPECTED_SLUGS).toHaveLength(40);
    expect(new Set(EXPECTED_SLUGS).size).toBe(40);
    expect(BATCHES).toHaveLength(10);
    expect(BATCHES.every((batch) => batch.length === 4)).toBe(true);
    expect(exportedSlugs).toEqual(EXPECTED_SLUGS);

    const registrySlugs = patternRegistry.map((pattern) => pattern.name);
    expect(new Set(registrySlugs).size).toBe(registrySlugs.length);
    for (const pattern of NEW_PATTERNS) {
      const matches = patternRegistry.filter((candidate) => candidate.name === pattern.name);
      expect(matches, pattern.name).toHaveLength(1);
      expect(matches[0], `${pattern.name} registry identity`).toBe(pattern);
    }
  });

  it('pins exact registry, static, animated, and GPU totals', () => {
    expect(patternRegistry).toHaveLength(3004);
    expect(patternRegistry.filter((pattern) => getPatternKind(pattern) === 'static')).toHaveLength(1970);
    expect(patternRegistry.filter((pattern) => getPatternKind(pattern) === 'animated')).toHaveLength(1034);
    expect(patternRegistry.filter((pattern) => pattern.gpu != null)).toHaveLength(564);
    expect(NEW_PATTERNS.filter((pattern) => getPatternKind(pattern) === 'static')).toHaveLength(20);
    expect(NEW_PATTERNS.filter((pattern) => getPatternKind(pattern) === 'animated')).toHaveLength(20);
    expect(NEW_PATTERNS.filter((pattern) => pattern.gpu != null)).toHaveLength(20);
  });

  it('preserves unique nonempty catalog text, exact families, schemes, and kinds', () => {
    expect(new Set(NEW_PATTERNS.map((pattern) => pattern.displayName)).size).toBe(40);
    expect(new Set(NEW_PATTERNS.map((pattern) => pattern.description)).size).toBe(40);
    const metadataById = new Map(PATTERN_SEARCH_METADATA.map((entry) => [entry.id, entry]));

    NEW_PATTERNS.forEach((pattern, index) => {
      const expectedFamily = EXPECTED_FAMILIES[pattern.name as (typeof EXPECTED_SLUGS)[number]];
      expect(pattern.displayName.trim().length, `${pattern.name} displayName`).toBeGreaterThan(0);
      expect(pattern.description.trim().length, `${pattern.name} description`).toBeGreaterThan(0);
      expect(metadataById.get(pattern.name), `${pattern.name} generated catalog metadata`).toMatchObject(
        {
          displayName: pattern.displayName,
          family: EXPECTED_FAMILY_LABELS[expectedFamily],
        },
      );
      expect(pattern.schemeMode ?? 'indexed', `${pattern.name} scheme`).toBe(
        EXPECTED_SCHEMES[pattern.name as (typeof EXPECTED_SLUGS)[number]],
      );
      expect(getPatternKind(pattern), `${pattern.name} kind`).toBe(index % 4 < 2 ? 'static' : 'animated');
    });
  });

  it('preserves all 20 frozen host-motion carrier descriptors', () => {
    expect(Object.keys(EXPECTED_CARRIERS)).toHaveLength(20);
    for (const [slug, [carrier, waveform, depth, lfoPhase = 0]] of Object.entries(EXPECTED_CARRIERS)) {
      const pattern = patternRegistry.find((candidate) => candidate.name === slug)!;
      const def = pattern.paramDefs?.find((candidate) => candidate.key === carrier);
      const carrierLimit = EXACT_TWO_PI_CARRIERS.has(slug) ? Math.PI * 2 : 6.2832;
      expect(def, `${slug}.${carrier}`).toMatchObject({
        type: 'slider',
        min: -carrierLimit,
        max: carrierLimit,
        step: 0.001,
        defaultValue: 0,
      });
      expect(pattern.defaultModulations?.[carrier], `${slug}.${carrier} modulation`).toEqual({
        paramKey: carrier,
        enabled: true,
        sources: [{ kind: 'lfo', waveform, rate: 1, phase: lfoPhase }],
        depths: [depth],
      });
      expect(pattern.animatable, `${slug} animation metadata`).toEqual({
        defaultDurationMs: 4000,
        defaultFps: 30,
        loopable: true,
      });
    }
  });

  it('keeps all five repaired sawtooth carriers moving through the late loop and hashes the seam exactly', () => {
    const lateTaus = [0.874, 0.9, 0.99] as const;

    for (const row of SAWTOOTH_SEAM_REPAIRS) {
      const pattern = NEW_PATTERNS.find((candidate) => candidate.name === row.slug)!;
      const defaults = Object.fromEntries(
        (pattern.paramDefs ?? []).map((definition) => [definition.key, definition.defaultValue]),
      ) as Record<string, number>;

      const states: ReadonlyArray<readonly [string, Record<string, number>]> = [
        ['default', defaults],
        ['frozen', { ...row.frozen }],
      ];
      for (const [state, params] of states) {
        const resolveAt = (tau: number): Record<string, number> => resolveModulatedParams({
          baseParams: params,
          modulations: pattern.defaultModulations,
          paramDefs: pattern.paramDefs,
          center: params,
          timeSec: tau * 4,
          durationSec: 4,
        });
        const taus = [0, ...lateTaus, 1] as const;
        const resolved = taus.map(resolveAt);
        const lateValues = resolved.slice(1, 4).map((frame) => frame[row.carrier]);

        expect(resolved[4][row.carrier], `${row.slug} ${state} wrapped carrier`).toBe(
          resolved[0][row.carrier],
        );
        expect(lateValues[0], `${row.slug} ${state} .874->.9 carrier`).toBeLessThan(
          lateValues[1],
        );
        expect(lateValues[1], `${row.slug} ${state} .9->.99 carrier`).toBeLessThan(
          lateValues[2],
        );
        expect(lateValues.every((value) => value > -Math.PI * 2 && value < Math.PI * 2),
          `${row.slug} ${state} unclamped late carrier`).toBe(true);

        const hashes = resolved.map((frame) => hostFrameDigest(renderHostMotionFrame(pattern, frame)));
        expect(hashes[4], `${row.slug} ${state} exact render seam`).toBe(hashes[0]);
        expect(new Set(hashes.slice(1, 4)).size, `${row.slug} ${state} late render plateau`)
          .toBe(3);
        expect(hashes[3], `${row.slug} ${state} .99->seam jump`).not.toBe(hashes[4]);

        const negativeRail = { ...params, [row.carrier]: -Math.PI * 2 };
        const positiveRail = { ...params, [row.carrier]: Math.PI * 2 };
        expect(
          hostFrameDigest(renderHostMotionFrame(pattern, positiveRail)),
          `${row.slug} ${state} manual rail identity`,
        ).toBe(hostFrameDigest(renderHostMotionFrame(pattern, negativeRail)));

        // The resolver never emits the upper sawtooth limit at tau=1 because
        // tau wraps to zero. Render both mathematical sides directly so a
        // half-cycle physical mapping cannot hide behind host-time equality.
        const center = params[row.carrier];
        const lowerSawLimit = { ...params, [row.carrier]: center - Math.PI };
        const upperSawLimit = { ...params, [row.carrier]: center + Math.PI };
        expect(
          hostFrameDigest(renderHostMotionFrame(pattern, upperSawLimit)),
          `${row.slug} ${state} limiting sawtooth sides`,
        ).toBe(hostFrameDigest(renderHostMotionFrame(pattern, lowerSawLimit)));
      }
    }
  }, 30_000);

  it('keeps all four repaired sine carriers moving through both sides of the crest', async () => {
    const taus = [0, 0.15, 0.2, 0.25, 0.3, 0.35, 0.5, 0.75, 1] as const;

    for (const row of SINE_CREST_REPAIRS) {
      const pattern = NEW_PATTERNS.find((candidate) => candidate.name === row.slug)!;
      const defaults = Object.fromEntries(
        (pattern.paramDefs ?? []).map((definition) => [definition.key, definition.defaultValue]),
      ) as Record<string, number>;
      const states: ReadonlyArray<readonly [string, Record<string, number>]> = [
        ['default', defaults],
        ['frozen', { ...row.frozen }],
      ];

      for (const [state, params] of states) {
        const resolved = taus.map((tau) => resolveModulatedParams({
          baseParams: params,
          modulations: pattern.defaultModulations,
          paramDefs: pattern.paramDefs,
          center: params,
          timeSec: tau * 4,
          durationSec: 4,
        }));
        const frames: Uint8ClampedArray[] = [];
        for (const frame of resolved) {
          frames.push(renderHostMotionFrame(pattern, frame));
          // Large production-size CPU frames must yield so Vitest's worker RPC
          // can report progress while this evidence-heavy matrix is running.
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
        const hashes = frames.map(hostFrameDigest);

        expect(resolved[3][row.carrier], `${row.slug} ${state} upper raw extremum`)
          .toBeCloseTo(params[row.carrier] + Math.PI, 12);
        expect(resolved[7][row.carrier], `${row.slug} ${state} lower raw extremum`)
          .toBeCloseTo(params[row.carrier] - Math.PI, 12);
        expect(hashes[0], `${row.slug} ${state} midpoint return`).toBe(hashes[6]);
        expect(hashes[0], `${row.slug} ${state} exact seam`).toBe(hashes[8]);
        expect(hashes[1], `${row.slug} ${state} .15/.35 retrace`).toBe(hashes[5]);
        expect(hashes[2], `${row.slug} ${state} .20/.30 retrace`).toBe(hashes[4]);
        expect(new Set(hashes.slice(1, 4)).size, `${row.slug} ${state} rising crest hashes`)
          .toBe(3);
        expect(hashes[3], `${row.slug} ${state} signed extrema`).not.toBe(hashes[7]);

        for (let index = 1; index < 5; index++) {
          const metrics = materialMotionMetrics(frames[index], frames[index + 1]);
          expect(metrics.materialFraction, `${row.slug} ${state} crest ${index}`)
            .toBeGreaterThan(0);
          expect(metrics.meanAbsoluteRgb, `${row.slug} ${state} crest ${index}`)
            .toBeGreaterThan(0);
        }
      }
    }
  }, 170_000);

  it('keeps both offset-centered sine repairs materially moving across exact host phases', () => {
    const cases = [
      {
        slug: 'magnetic-domain-wall-creep',
        params: {
          domainScale: 19,
          wallRoughness: 0.35,
          fieldBias: 0.25,
          fieldPhase: 1.5708,
          granularity: 1.45,
        },
      },
      {
        slug: 'zipper-color-exchange',
        params: {
          toothScale: 24,
          seamWidth: 0.31,
          closureSharpness: 0.35,
          zipPhase: 1.5708,
          granularity: 1.45,
        },
      },
    ] as const;

    for (const row of cases) {
      const pattern = NEW_PATTERNS.find((candidate) => candidate.name === row.slug)!;
      const frames = [0, 0.25, 0.5, 0.75, 1].map((phase) => {
        const resolved = resolveModulatedParams({
          baseParams: row.params,
          modulations: pattern.defaultModulations,
          paramDefs: pattern.paramDefs,
          center: row.params,
          timeSec: phase * 4,
          durationSec: 4,
        });
        return renderHostMotionFrame(pattern, resolved);
      });

      expect(Buffer.from(frames[0]).equals(Buffer.from(frames[2])), `${row.slug} sine return`)
        .toBe(true);
      expect(Buffer.from(frames[0]).equals(Buffer.from(frames[4])), `${row.slug} seam`)
        .toBe(true);
      expect(Buffer.from(frames[1]).equals(Buffer.from(frames[3])), `${row.slug} extrema`)
        .toBe(false);
      for (let index = 0; index < frames.length - 1; index++) {
        const metrics = materialMotionMetrics(frames[index], frames[index + 1]);
        expect(metrics.materialFraction, `${row.slug} adjacent ${index}`).toBeGreaterThan(0.02);
        expect(metrics.meanAbsoluteRgb, `${row.slug} adjacent ${index}`).toBeGreaterThan(0.5);
      }
    }
  }, 30_000);

  it('assigns the explicit granularity key and MUL law to the exact union', () => {
    expect(OVERSAMPLE_CASES.map(({ slug }) => slug)).toEqual(EXPECTED_SLUGS);
    for (const slug of EXPECTED_SLUGS) {
      expect(getGranularityParamKey(slug), `${slug} key`).toBe('granularity');
      expect(hasExplicitOversampleCompensation(slug), `${slug} explicit law`).toBe(true);
      expect(getOversampleCompensation(slug), `${slug} law`).toBe(OVERSAMPLE_MUL);
    }
  });

  it.each(OVERSAMPLE_CASES)(
    '$slug preserves $metric under MUL and materially rejects NONE and DIV',
    ({ slug, metric, tolerance, minimumWinRatio }) => {
      const pattern = NEW_PATTERNS.find((candidate) => candidate.name === slug)!;
      const direct = renderMetric(pattern, 400, 1, metric);
      const mul = renderMetric(pattern, 1200, 3, metric);
      const none = renderMetric(pattern, 1200, 1, metric);
      const div = renderMetric(pattern, 1200, 1 / 3, metric);
      const mulError = relativeError(mul, direct);
      const noneError = relativeError(none, direct);
      const divError = relativeError(div, direct);
      const retainedErrorRatio = 1 - minimumWinRatio;

      expect(tolerance, `${slug} tolerance`).toBeGreaterThan(0);
      expect(minimumWinRatio, `${slug} material-win ratio`).toBeGreaterThan(0);
      expect(minimumWinRatio, `${slug} material-win ratio`).toBeLessThan(1);
      expect(mulError, `${slug} MUL relative error`).toBeLessThanOrEqual(tolerance);
      expect(mulError, `${slug} MUL must beat NONE by ${minimumWinRatio * 100}%`).toBeLessThanOrEqual(
        noneError * retainedErrorRatio,
      );
      expect(mulError, `${slug} MUL must beat DIV by ${minimumWinRatio * 100}%`).toBeLessThanOrEqual(
        divError * retainedErrorRatio,
      );
    },
    120_000,
  );
});
