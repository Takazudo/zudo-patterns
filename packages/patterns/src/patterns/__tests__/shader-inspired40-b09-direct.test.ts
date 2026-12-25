import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import {
  createRandom,
  resolveModulatedParams,
  type ColorScheme,
  type ParamDef,
  type PatternGenerator,
  type PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { bioluminescentTide } from '../bioluminescent-tide.js';
import {
  cephalopodCellHash,
  cephalopodChromatophoreWave,
  cephalopodPaletteLayoutSeed,
} from '../cephalopod-chromatophore-wave.js';
import { cellularPulse } from '../cellular-pulse.js';
import { combTeeth } from '../comb-teeth.js';
import { coralFanBranches } from '../coral-fan-branches.js';
import { coralPolyp } from '../coral-polyp.js';
import {
  ctenophoreBodyHash,
  ctenophoreCombPulse,
  ctenophorePaletteLayoutSeed,
} from '../ctenophore-comb-pulse.js';
import { hash33 } from '@takazudo/zudo-patterns-sdk/gpu-parity';
import { diatomFrustule } from '../diatom-frustule.js';
import { leopardRosette } from '../leopard-rosette.js';
import { radiolarianSilicaAtlas } from '../radiolarian-silica-atlas.js';
import { shaderInspired40B09 } from '../registry/shader-inspired40-b09.js';
import { siphonophoreBellChain } from '../siphonophore-bell-chain.js';
import { sympodialVine } from '../sympodial-vine.js';

type ParamMap = Record<string, number>;

interface Rendered {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

const CARRIER_LIMIT = 6.2832;
const TWO_PI = Math.PI * 2;

const FULL_SCHEME: ColorScheme = {
  id: 'test:shader-inspired40-b09-full',
  name: 'Pelagic full',
  palette: [
    '#071421',
    '#87d8d2',
    '#5e8fb8',
    '#e4d06c',
    '#e36e8e',
    '#70d0f1',
    '#a98adc',
    '#eff2dc',
  ],
};

const MIN_SCHEME: ColorScheme = {
  id: 'test:shader-inspired40-b09-minimum',
  name: 'Pelagic minimum',
  palette: ['#101820', '#f2c14e'],
};

const PADDED_MIN_SCHEME: ColorScheme = {
  id: 'test:shader-inspired40-b09-padded-minimum',
  name: 'Pelagic padded minimum',
  palette: [
    '#101820',
    '#f2c14e',
    '#f2c14e',
    '#f2c14e',
    '#f2c14e',
    '#f2c14e',
    '#f2c14e',
    '#f2c14e',
  ],
};

const ATLAS_SCHEME: ColorScheme = {
  id: 'test:shader-inspired40-b09-atlas',
  name: 'Silica diagnostic',
  palette: [
    '#020508',
    '#eefcff',
    '#6fe3ef',
    '#d4b8ff',
    '#67a8ff',
    '#8ef0ba',
    '#ffd786',
    '#fff7dd',
  ],
};

const COLONY_SCHEME: ColorScheme = {
  id: 'test:shader-inspired40-b09-colony',
  name: 'Colony diagnostic',
  palette: [
    '#02060a',
    '#ffffff',
    '#5da9b8',
    '#7de3f0',
    '#658ea3',
    '#b1e8dd',
    '#6db6c4',
    '#f1e59d',
  ],
};

const COMB_RESOLVED_FOREGROUNDS = [
  '#173345',
  '#37667f',
  '#468aa3',
  '#ffffff',
  '#ffe45e',
  '#354355',
  '#89a4b8',
] as const;

const AREA_SCHEME: ColorScheme = {
  id: 'test:shader-inspired40-b09-area',
  name: 'Coverage diagnostic',
  palette: [
    '#f4eee2',
    '#dfd5c8',
    '#151515',
    '#151515',
    '#151515',
    '#151515',
    '#151515',
    '#151515',
  ],
};

const PATTERNS = [
  radiolarianSilicaAtlas,
  siphonophoreBellChain,
  ctenophoreCombPulse,
  cephalopodChromatophoreWave,
] as const;

const ANIMATED_PATTERNS = [
  ctenophoreCombPulse,
  cephalopodChromatophoreWave,
] as const;

const DEFAULTS: Record<string, ParamMap> = {
  'radiolarian-silica-atlas': {
    specimenCount: 9,
    poreSides: 7,
    spineDensity: 16,
    shellLayers: 3,
    granularity: 1,
  },
  'siphonophore-bell-chain': {
    chainCount: 4,
    bellSpacing: 0.72,
    bellTaper: 0.6,
    stemWidth: 0.08,
    granularity: 1,
  },
  'ctenophore-comb-pulse': {
    bodyCount: 6,
    combRows: 8,
    flashWidth: 0.12,
    pulsePhase: 0,
    granularity: 1,
  },
  'cephalopod-chromatophore-wave': {
    cellScale: 14,
    waveLength: 0.7,
    expansionRange: 0.65,
    camouflagePhase: 0,
    granularity: 1,
  },
};

const NON_DEFAULTS: Record<string, ParamMap> = {
  'radiolarian-silica-atlas': {
    specimenCount: 14,
    poreSides: 5,
    spineDensity: 24,
    shellLayers: 5,
    granularity: 1.45,
  },
  'siphonophore-bell-chain': {
    chainCount: 7,
    bellSpacing: 0.46,
    bellTaper: 0.86,
    stemWidth: 0.14,
    granularity: 1.45,
  },
  'ctenophore-comb-pulse': {
    bodyCount: 10,
    combRows: 11,
    flashWidth: 0.24,
    pulsePhase: Math.PI * 0.5,
    granularity: 1.45,
  },
  'cephalopod-chromatophore-wave': {
    cellScale: 22,
    waveLength: 1.2,
    expansionRange: 0.25,
    camouflagePhase: Math.PI * 0.5,
    granularity: 1.45,
  },
};

const CONTROL_CHANGES: Record<string, ParamMap> = {
  'radiolarian-silica-atlas': {
    specimenCount: 14,
    poreSides: 4,
    spineDensity: 25,
    shellLayers: 5,
    granularity: 1.75,
  },
  'siphonophore-bell-chain': {
    chainCount: 7,
    bellSpacing: 0.43,
    bellTaper: 0.9,
    stemWidth: 0.16,
    granularity: 1.75,
  },
  'ctenophore-comb-pulse': {
    bodyCount: 11,
    combRows: 12,
    flashWidth: 0.27,
    pulsePhase: Math.PI * 0.5,
    granularity: 1.75,
  },
  'cephalopod-chromatophore-wave': {
    cellScale: 24,
    waveLength: 1.3,
    expansionRange: 0.1,
    camouflagePhase: Math.PI * 0.5,
    granularity: 1.75,
  },
};

function render(
  pattern: PatternGenerator,
  params: ParamMap | undefined = DEFAULTS[pattern.name],
  width = 64,
  height = 64,
  seed = 4984,
  colorScheme: ColorScheme = FULL_SCHEME,
): Rendered {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  pattern.generate(ctx, {
    width,
    height,
    rand: createRandom(seed),
    colorScheme,
    ...(params ? { params: { ...params } } : {}),
  });
  return {
    width,
    height,
    data: ctx.getImageData(0, 0, width, height).data as unknown as Uint8ClampedArray,
  };
}

function renderWithRand(
  pattern: PatternGenerator,
  params: ParamMap,
  colorScheme: ColorScheme,
  rand: () => number,
): Rendered {
  const width = 80;
  const height = 64;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  pattern.generate(ctx, {
    width,
    height,
    rand,
    colorScheme,
    params: { ...params },
  });
  return {
    width,
    height,
    data: ctx.getImageData(0, 0, width, height).data as unknown as Uint8ClampedArray,
  };
}

function shortPaletteRand(): () => number {
  let draw = 0;
  return () => {
    draw++;
    // Five param draws, then the geometry seed. A one-foreground shuffle has
    // no Fisher-Yates draws.
    return draw <= 5 ? 0.5 : 0.314159;
  };
}

function paddedPaletteRand(): () => number {
  let draw = 0;
  return () => {
    draw++;
    if (draw <= 5) return 0.5;
    // Six shuffle draws occupy 6..11. Draw 6 deliberately equals the old
    // no-shuffle geometry seed so this test also rejects dead palette code.
    if (draw === 6) return 0.314159;
    if (draw <= 11) return 0.5;
    return 0.314159;
  };
}

function schemeForResolvedCyclicForegrounds(
  seed: number,
  background: string,
  resolvedForegrounds: readonly string[],
): ColorScheme {
  const rand = createRandom(seed);
  // Both animated B09 patterns declare five sliders, and randomizeDefaults
  // consumes one draw per slider before setupPatternColors performs its live
  // Fisher-Yates shuffle.
  for (let draw = 0; draw < 5; draw++) rand();
  const permutation = Array.from({ length: resolvedForegrounds.length }, (_, index) => index);
  for (let index = permutation.length - 1; index > 0; index--) {
    const swapIndex = Math.floor(rand() * (index + 1));
    [permutation[index], permutation[swapIndex]] = [permutation[swapIndex], permutation[index]];
  }
  const sourceForegrounds = Array.from({ length: resolvedForegrounds.length }, () => background);
  for (let index = 0; index < permutation.length; index++) {
    sourceForegrounds[permutation[index]] = resolvedForegrounds[index];
  }
  return {
    id: 'test:shader-inspired40-b09-comb',
    name: 'Comb chase diagnostic',
    palette: [background, ...sourceForegrounds],
  };
}

function digest(rendered: Rendered): string {
  return createHash('sha256').update(rendered.data).digest('hex');
}

function colorKey(data: Uint8ClampedArray, index: number): number {
  return (data[index] << 16) | (data[index + 1] << 8) | data[index + 2];
}

function uniqueColorCount(rendered: Rendered, stopAt = 48): number {
  const colors = new Set<number>();
  for (let index = 0; index < rendered.data.length; index += 4) {
    colors.add(colorKey(rendered.data, index));
    if (colors.size >= stopAt) break;
  }
  return colors.size;
}

function luminance(data: Uint8ClampedArray, index: number): number {
  return data[index] * 0.299 + data[index + 1] * 0.587 + data[index + 2] * 0.114;
}

function edgeEnergy(rendered: Rendered): number {
  let total = 0;
  for (let y = 1; y < rendered.height; y++) {
    for (let x = 1; x < rendered.width; x++) {
      const index = (y * rendered.width + x) * 4;
      total += Math.abs(luminance(rendered.data, index) - luminance(rendered.data, index - 4));
      total += Math.abs(
        luminance(rendered.data, index)
          - luminance(rendered.data, index - rendered.width * 4),
      );
    }
  }
  return total;
}

function getDef(pattern: PatternGenerator, key: string): ParamDef {
  const def = pattern.paramDefs?.find((candidate) => candidate.key === key);
  expect(def, `${pattern.name}.${key}`).toBeDefined();
  return def!;
}

function gpuOptions(params: ParamMap): PatternOptions {
  return {
    width: 144,
    height: 96,
    rand: createRandom(4984),
    colorScheme: FULL_SCHEME,
    params: { ...params },
  };
}

function stripGlslComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

function cropDigest(
  rendered: Rendered,
  x0: number,
  y0: number,
  cropWidth: number,
  cropHeight: number,
): string {
  const bytes: number[] = [];
  for (let y = y0; y < y0 + cropHeight; y++) {
    const start = (y * rendered.width + x0) * 4;
    bytes.push(...rendered.data.slice(start, start + cropWidth * 4));
  }
  return createHash('sha256').update(Uint8Array.from(bytes)).digest('hex');
}

function brightCentroidY(
  rendered: Rendered,
  x0: number,
  y0: number,
  regionWidth: number,
  regionHeight: number,
  threshold: number,
): { count: number; y: number } {
  let count = 0;
  let yTotal = 0;
  for (let y = y0; y < y0 + regionHeight; y++) {
    for (let x = x0; x < x0 + regionWidth; x++) {
      const index = (y * rendered.width + x) * 4;
      if (luminance(rendered.data, index) >= threshold) {
        count++;
        yTotal += y;
      }
    }
  }
  return { count, y: count === 0 ? 0 : yTotal / count };
}

function changedPixelCount(a: Rendered, b: Rendered): number {
  let count = 0;
  for (let index = 0; index < a.data.length; index += 4) {
    if (
      a.data[index] !== b.data[index]
      || a.data[index + 1] !== b.data[index + 1]
      || a.data[index + 2] !== b.data[index + 2]
    ) count++;
  }
  return count;
}

function materialPixelFraction(a: Rendered, b: Rendered, threshold = 10): number {
  expect(b.width).toBe(a.width);
  expect(b.height).toBe(a.height);
  let count = 0;
  for (let index = 0; index < a.data.length; index += 4) {
    const maximum = Math.max(
      Math.abs(a.data[index] - b.data[index]),
      Math.abs(a.data[index + 1] - b.data[index + 1]),
      Math.abs(a.data[index + 2] - b.data[index + 2]),
    );
    if (maximum >= threshold) count++;
  }
  return count / (a.width * a.height);
}

function darkTileCounts(rendered: Rendered, columns: number, rows: number): number[] {
  const counts = Array.from({ length: columns * rows }, () => 0);
  for (let y = 0; y < rendered.height; y++) {
    const row = Math.min(rows - 1, Math.floor((y / rendered.height) * rows));
    for (let x = 0; x < rendered.width; x++) {
      const column = Math.min(columns - 1, Math.floor((x / rendered.width) * columns));
      const index = (y * rendered.width + x) * 4;
      if (luminance(rendered.data, index) < 100) counts[row * columns + column]++;
    }
  }
  return counts;
}

describe('shader-inspired40-b09 direct contract (#4984)', () => {
  it('exports exactly the four owned patterns in issue order', () => {
    expect(shaderInspired40B09).toEqual(PATTERNS);
    expect(PATTERNS.map((pattern) => pattern.name)).toEqual([
      'radiolarian-silica-atlas',
      'siphonophore-bell-chain',
      'ctenophore-comb-pulse',
      'cephalopod-chromatophore-wave',
    ]);
  });

  it('declares exact indexed/cyclic metadata and inferred kinds', () => {
    expect(PATTERNS.map((pattern) => ({
      name: pattern.name,
      schemeMode: pattern.schemeMode,
      kind: pattern.animatable || pattern.gpu ? 'animated' : 'static',
    }))).toEqual([
      { name: 'radiolarian-silica-atlas', schemeMode: 'indexed', kind: 'static' },
      { name: 'siphonophore-bell-chain', schemeMode: 'indexed', kind: 'static' },
      { name: 'ctenophore-comb-pulse', schemeMode: 'cyclic', kind: 'animated' },
      { name: 'cephalopod-chromatophore-wave', schemeMode: 'cyclic', kind: 'animated' },
    ]);

    expect(radiolarianSilicaAtlas.animatable).toBeUndefined();
    expect(radiolarianSilicaAtlas.gpu).toBeUndefined();
    expect(siphonophoreBellChain.animatable).toBeUndefined();
    expect(siphonophoreBellChain.gpu).toBeUndefined();
    for (const pattern of PATTERNS) {
      expect(pattern.description).toBe(pattern.description.trim());
      expect(pattern.description.length).toBeGreaterThan(80);
    }
  });

  it('freezes every descriptor default and canonical granularity', () => {
    for (const pattern of PATTERNS) {
      const actual = Object.fromEntries(
        (pattern.paramDefs ?? []).map((def) => [def.key, def.defaultValue]),
      );
      expect(actual, pattern.name).toEqual(DEFAULTS[pattern.name]);
      expect(getDef(pattern, 'granularity')).toMatchObject({
        type: 'slider',
        min: 0.2,
        max: 5,
        step: 0.05,
        defaultValue: 1,
        granularity: true,
      });
    }
  });

  it('uses single-physical-cycle sawtooth motion carriers', () => {
    for (const [pattern, carrier] of [
      [ctenophoreCombPulse, 'pulsePhase'],
      [cephalopodChromatophoreWave, 'camouflagePhase'],
    ] as const) {
      expect(getDef(pattern, carrier)).toMatchObject({
        type: 'slider',
        min: -CARRIER_LIMIT,
        max: CARRIER_LIMIT,
        step: 0.001,
        defaultValue: 0,
      });
      expect(pattern.defaultModulations?.[carrier]).toEqual({
        paramKey: carrier,
        enabled: true,
        sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
        depths: [Math.PI],
      });
      expect(pattern.animatable).toEqual({
        defaultDurationMs: 4000,
        defaultFps: 30,
        loopable: true,
      });
      expect(pattern.perfScore).toBeDefined();
    }
  });

  it.each(PATTERNS)('$name is byte-deterministic through its randomized CPU path', (pattern) => {
    expect(digest(render(pattern, undefined, 72, 58, 173))).toBe(
      digest(render(pattern, undefined, 72, 58, 173)),
    );
  });

  it.each(PATTERNS)('$name renders square, wide, and tall frames with full/minimum schemes', (pattern) => {
    for (const [width, height] of [[64, 64], [96, 54], [54, 96]] as const) {
      const full = render(pattern, DEFAULTS[pattern.name], width, height, 191, FULL_SCHEME);
      const minimum = render(pattern, DEFAULTS[pattern.name], width, height, 191, MIN_SCHEME);
      expect(uniqueColorCount(full), `${pattern.name} full ${width}x${height}`).toBeGreaterThan(2);
      expect(uniqueColorCount(minimum), `${pattern.name} minimum ${width}x${height}`).toBeGreaterThan(1);
      expect(full.data.every((value, index) => index % 4 !== 3 || value === 255)).toBe(true);
    }
  });

  it('uses live cyclic shuffling as the parity-safe structural seed', () => {
    for (const fileName of [
      'ctenophore-comb-pulse.ts',
      'cephalopod-chromatophore-wave.ts',
    ]) {
      const source = readFileSync(new URL(`../${fileName}`, import.meta.url), 'utf8');
      const randomized = source.indexOf('options = randomizeDefaults(');
      const setup = source.indexOf('const { bg, fgColors } = setupPatternColors(options);');
      const mapped = source.indexOf(
        'const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);',
      );
      const padded = source.indexOf(
        'while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);',
      );
      const geometrySeed = source.indexOf('const layoutSeed =');
      expect(randomized, fileName).toBeGreaterThan(-1);
      expect(setup, fileName).toBeGreaterThan(randomized);
      expect(mapped, fileName).toBeGreaterThan(setup);
      expect(padded, fileName).toBeGreaterThan(mapped);
      expect(geometrySeed, fileName).toBeGreaterThan(padded);
      expect(source.slice(randomized, setup)).not.toContain('rand()');
      expect(source).not.toContain('const seed = rand();');
      expect(source).not.toContain('paletteAt');
    }
  });

  it('pads a one-color cyclic foreground to the same seven live CPU slots as the GPU', () => {
    for (const pattern of ANIMATED_PATTERNS) {
      const short = renderWithRand(
        pattern,
        DEFAULTS[pattern.name],
        MIN_SCHEME,
        shortPaletteRand(),
      );
      const padded = renderWithRand(
        pattern,
        DEFAULTS[pattern.name],
        PADDED_MIN_SCHEME,
        paddedPaletteRand(),
      );
      expect(digest(short), pattern.name).toBe(digest(padded));
    }
  });

  it.each(PATTERNS)('$name gives its frozen non-default descriptor a visible result', (pattern) => {
    const baseline = render(pattern, DEFAULTS[pattern.name], 96, 72, 211);
    const changed = render(pattern, NON_DEFAULTS[pattern.name], 96, 72, 211);
    expect(digest(changed)).not.toBe(digest(baseline));
    expect(uniqueColorCount(changed)).toBeGreaterThan(2);
  });

  for (const pattern of PATTERNS) {
    for (const [key, value] of Object.entries(CONTROL_CHANGES[pattern.name])) {
      it(`${pattern.name} makes ${key} independently causal`, () => {
        const baseline = render(pattern, DEFAULTS[pattern.name], 112, 84, 229);
        const changed = render(pattern, {
          ...DEFAULTS[pattern.name],
          [key]: value,
        }, 112, 84, 229);
        expect(digest(changed)).not.toBe(digest(baseline));
      });
    }
  }

  it('raises static detail energy and animated lattice density at higher granularity', () => {
    for (const pattern of [radiolarianSilicaAtlas, siphonophoreBellChain]) {
      const sparse = render(
        pattern,
        { ...DEFAULTS[pattern.name], granularity: 0.55 },
        144,
        96,
        251,
        ATLAS_SCHEME,
      );
      const dense = render(
        pattern,
        { ...DEFAULTS[pattern.name], granularity: 1.8 },
        144,
        96,
        251,
        ATLAS_SCHEME,
      );
      expect(edgeEnergy(dense), pattern.name).toBeGreaterThan(edgeEnergy(sparse));
    }

    const sparseComb = ctenophoreCombPulse.gpu!.buildUniforms!(gpuOptions({
      ...DEFAULTS[ctenophoreCombPulse.name],
      granularity: 0.55,
    }));
    const denseComb = ctenophoreCombPulse.gpu!.buildUniforms!(gpuOptions({
      ...DEFAULTS[ctenophoreCombPulse.name],
      granularity: 1.8,
    }));
    expect(sparseComb.u_bodyCount).toBe(Math.round(6 * 0.55 * 0.55));
    expect(denseComb.u_bodyCount).toBe(Math.round(6 * 1.8 * 1.8));

    const sparseCells = cephalopodChromatophoreWave.gpu!.buildUniforms!(gpuOptions({
      ...DEFAULTS[cephalopodChromatophoreWave.name],
      granularity: 0.55,
    }));
    const denseCells = cephalopodChromatophoreWave.gpu!.buildUniforms!(gpuOptions({
      ...DEFAULTS[cephalopodChromatophoreWave.name],
      granularity: 1.8,
    }));
    expect(denseCells.u_cellScale as number).toBeGreaterThan(sparseCells.u_cellScale as number);
    expect((denseCells.u_cellScale as number) / (sparseCells.u_cellScale as number)).toBeCloseTo(
      1.8 / 0.55,
      10,
    );
    expect(sparseCells.u_waveLength).toBe(14 * 0.7);
    expect(denseCells.u_waveLength).toBe(14 * 0.7);
  });

  it('loads lazy shaders with complete finite uniforms, transform coords, and host-only motion', async () => {
    for (const pattern of ANIMATED_PATTERNS) {
      expect(pattern.gpu?.programName).toBe(pattern.name);
      const source = await pattern.gpu!.loadFragSource();
      const code = stripGlslComments(source);
      expect(code).toContain('patternFragCoord()');
      expect(code).toContain('u_modActive == 0.0');
      expect(code).not.toContain('u_timeSec');
      expect(code).not.toMatch(/v_uv\s*\*\s*u_resolution/);

      const declared = [...code.matchAll(/uniform\s+(?:float|vec2)\s+(u_[A-Za-z0-9_]+)\s*;/g)]
        .map((match) => match[1])
        .sort();
      for (const params of [DEFAULTS[pattern.name], NON_DEFAULTS[pattern.name]]) {
        const first = pattern.gpu!.buildUniforms!(gpuOptions(params));
        const second = pattern.gpu!.buildUniforms!(gpuOptions(params));
        expect(first).toEqual(second);
        expect(Object.keys(first).sort()).toEqual(declared);
        expect(Object.values(first).every((value) => {
          const numbers = Array.isArray(value) ? value : [value];
          return numbers.length > 0 && numbers.every(Number.isFinite);
        })).toBe(true);
      }

      const uniformByControl = pattern === ctenophoreCombPulse
        ? {
            bodyCount: 'u_bodyCount',
            combRows: 'u_combRows',
            flashWidth: 'u_flashWidth',
            pulsePhase: 'u_pulsePhase',
            granularity: 'u_bodyCount',
          }
        : {
            cellScale: 'u_cellScale',
            waveLength: 'u_waveLength',
            expansionRange: 'u_expansionRange',
            camouflagePhase: 'u_camouflagePhase',
            granularity: 'u_cellScale',
          };
      const baseline = pattern.gpu!.buildUniforms!(gpuOptions(DEFAULTS[pattern.name]));
      for (const [control, uniform] of Object.entries(uniformByControl)) {
        const changed = pattern.gpu!.buildUniforms!(gpuOptions({
          ...DEFAULTS[pattern.name],
          [control]: CONTROL_CHANGES[pattern.name][control],
        }));
        expect(changed[uniform], `${pattern.name}.${control} GPU influence`).not.toBe(
          baseline[uniform],
        );
      }
    }
  });

  it('moves deterministic CPU fallbacks and closes host/direct full-turn loops exactly', () => {
    for (const [pattern, carrier] of [
      [ctenophoreCombPulse, 'pulsePhase'],
      [cephalopodChromatophoreWave, 'camouflagePhase'],
    ] as const) {
      const defaults = DEFAULTS[pattern.name];
      const args = {
        baseParams: defaults,
        modulations: pattern.defaultModulations,
        paramDefs: pattern.paramDefs,
        center: defaults,
        durationSec: 4,
      };
      const start = resolveModulatedParams({ ...args, timeSec: 0 });
      const moving = resolveModulatedParams({ ...args, timeSec: 1 });
      const end = resolveModulatedParams({ ...args, timeSec: 4 });
      expect(end).toEqual(start);
      expect(digest(render(pattern, start, 96, 68, 277))).toBe(
        digest(render(pattern, end, 96, 68, 277)),
      );
      expect(digest(render(pattern, moving, 96, 68, 277))).not.toBe(
        digest(render(pattern, start, 96, 68, 277)),
      );
      expect(digest(render(pattern, { ...defaults, [carrier]: 0 }, 96, 68, 277))).toBe(
        digest(render(pattern, { ...defaults, [carrier]: TWO_PI }, 96, 68, 277)),
      );
    }
  });

  it('keeps production-resolved quarter phases distinct in both frozen audit states', () => {
    const auditNondefaults: Record<string, ParamMap> = {
      'ctenophore-comb-pulse': {
        bodyCount: 10,
        combRows: 6,
        flashWidth: 0.22,
        pulsePhase: 1.5708,
        granularity: 1.45,
      },
      'cephalopod-chromatophore-wave': {
        cellScale: 21,
        waveLength: 1.1,
        expansionRange: 0.25,
        camouflagePhase: 1.5708,
        granularity: 1.45,
      },
    };
    for (const [pattern, carrier] of [
      [ctenophoreCombPulse, 'pulsePhase'],
      [cephalopodChromatophoreWave, 'camouflagePhase'],
    ] as const) {
      for (const baseParams of [DEFAULTS[pattern.name], auditNondefaults[pattern.name]]) {
        const args = {
          baseParams,
          modulations: pattern.defaultModulations,
          paramDefs: pattern.paramDefs,
          center: baseParams,
          durationSec: 4,
        };
        const quarter = resolveModulatedParams({ ...args, timeSec: 1 });
        const threeQuarter = resolveModulatedParams({ ...args, timeSec: 3 });
        expect(quarter[carrier], `${pattern.name} resolved carrier`).not.toBe(
          threeQuarter[carrier],
        );
        const first = render(pattern, quarter, 128, 72, 4987);
        const second = render(pattern, threeQuarter, 128, 72, 4987);
        expect(digest(first), `${pattern.name} quarter raw frame`).not.toBe(digest(second));
        expect(materialPixelFraction(first, second), `${pattern.name} quarter material`)
          .toBeGreaterThan(0.02);
      }
    }
  });

  it('renders nine complete, visibly diverse radial cages with polygonal pore causality', () => {
    const atlas = render(
      radiolarianSilicaAtlas,
      DEFAULTS[radiolarianSilicaAtlas.name],
      180,
      180,
      307,
      ATLAS_SCHEME,
    );
    const specimenDigests = new Set<string>();
    const occupancies: number[] = [];
    for (let row = 0; row < 3; row++) {
      for (let column = 0; column < 3; column++) {
        specimenDigests.add(cropDigest(atlas, column * 60, row * 60, 60, 60));
        let occupied = 0;
        for (let y = row * 60; y < (row + 1) * 60; y++) {
          for (let x = column * 60; x < (column + 1) * 60; x++) {
            if (luminance(atlas.data, (y * atlas.width + x) * 4) > 20) occupied++;
          }
        }
        occupancies.push(occupied);
      }
    }
    expect(occupancies.every((count) => count > 180)).toBe(true);
    expect(specimenDigests.size).toBeGreaterThanOrEqual(8);
    expect(new Set(occupancies.map((count) => Math.round(count / 30))).size).toBeGreaterThanOrEqual(4);

    const squarePores = render(radiolarianSilicaAtlas, {
      ...DEFAULTS[radiolarianSilicaAtlas.name],
      poreSides: 4,
    }, 120, 120, 307, ATLAS_SCHEME);
    expect(digest(squarePores)).not.toBe(digest(render(
      radiolarianSilicaAtlas,
      DEFAULTS[radiolarianSilicaAtlas.name],
      120,
      120,
      307,
      ATLAS_SCHEME,
    )));
  });

  it('makes the frozen seven-to-six pore-side mutation readable at atlas scale', () => {
    const defaults = DEFAULTS[radiolarianSilicaAtlas.name];
    const heptagonal = render(
      radiolarianSilicaAtlas,
      defaults,
      300,
      300,
      42,
      ATLAS_SCHEME,
    );
    const hexagonal = render(
      radiolarianSilicaAtlas,
      { ...defaults, poreSides: 6 },
      300,
      300,
      42,
      ATLAS_SCHEME,
    );
    expect(materialPixelFraction(heptagonal, hexagonal)).toBeGreaterThan(0.015);
  });

  it('keeps all four siphonophore stems continuous through attached repeated bells', () => {
    const width = 160;
    const height = 120;
    const colony = render(
      siphonophoreBellChain,
      DEFAULTS[siphonophoreBellChain.name],
      width,
      height,
      331,
      COLONY_SCHEME,
    );
    const columnWidth = width / 4;
    for (let chain = 0; chain < 4; chain++) {
      const centerX = (chain + 0.5) * columnWidth;
      let connectedRows = 0;
      for (let y = 0; y < height; y++) {
        let foundStem = false;
        const minX = Math.max(0, Math.floor(centerX - columnWidth * 0.16));
        const maxX = Math.min(width - 1, Math.ceil(centerX + columnWidth * 0.16));
        for (let x = minX; x <= maxX; x++) {
          if (luminance(colony.data, (y * width + x) * 4) > 205) {
            foundStem = true;
            break;
          }
        }
        if (foundStem) connectedRows++;
      }
      expect(connectedRows, `chain ${chain}`).toBeGreaterThan(height * 0.94);
    }
    expect(uniqueColorCount(colony)).toBeGreaterThan(10);
  });

  it('chases narrow flashes downward along fixed comb rows instead of pulsing whole ovals', async () => {
    const defaults = DEFAULTS[ctenophoreCombPulse.name];
    const combScheme = schemeForResolvedCyclicForegrounds(
      353,
      '#02050a',
      COMB_RESOLVED_FOREGROUNDS,
    );
    const earlier = render(
      ctenophoreCombPulse,
      { ...defaults, pulsePhase: 0 },
      144,
      120,
      353,
      combScheme,
    );
    const later = render(
      ctenophoreCombPulse,
      { ...defaults, pulsePhase: Math.PI * 0.5 },
      144,
      120,
      353,
      combScheme,
    );
    const earlyFlash = brightCentroidY(earlier, 0, 0, 48, 60, 175);
    const lateFlash = brightCentroidY(later, 0, 0, 48, 60, 175);
    expect(earlyFlash.count).toBeGreaterThan(12);
    expect(lateFlash.count).toBeGreaterThan(12);
    expect(lateFlash.y).toBeGreaterThan(earlyFlash.y + 4);

    const changed = changedPixelCount(earlier, later);
    expect(changed).toBeGreaterThan(180);
    expect(changed).toBeLessThan(earlier.width * earlier.height * 0.38);

    const code = stripGlslComments(await ctenophoreCombPulse.gpu!.loadFragSource());
    expect(code).toContain('ctcpFlashCenter');
    expect(code).toContain('toothMask');
    expect(code).toContain('curveX');
    expect(code).not.toMatch(/paletteRGB\([^)]*u_pulsePhase/);
  });

  it('keeps ctenophore and chromatophore structural hashes exact across CPU/GLSL', async () => {
    const firstForeground: [number, number, number] = [181, 82, 74];
    const ctenophoreSeed = ctenophorePaletteLayoutSeed(firstForeground);
    const cephalopodSeed = cephalopodPaletteLayoutSeed(firstForeground);
    expect(ctenophoreSeed).toBe(cephalopodSeed);
    expect(ctenophoreSeed).toBeGreaterThanOrEqual(0);
    expect(ctenophoreSeed).toBeLessThan(4096);

    const bodySamples = [
      [0, 1],
      [6, 2],
      [20, 1],
    ] as const;
    for (const [bodyIndex, salt] of bodySamples) {
      expect(Object.is(
        ctenophoreBodyHash(bodyIndex, salt, ctenophoreSeed),
        hash33(bodyIndex, salt, ctenophoreSeed)[0],
      )).toBe(true);
    }

    const cellSamples = [
      [-17, -9, 1],
      [0, 0, 3],
      [18, 11, 6],
    ] as const;
    for (const [cellX, cellY, salt] of cellSamples) {
      expect(Object.is(
        cephalopodCellHash(cellX, cellY, salt, cephalopodSeed),
        hash33(cellX, cellY, cephalopodSeed + salt * 4096)[0],
      )).toBe(true);
    }

    const ctenophoreSource = stripGlslComments(
      await ctenophoreCombPulse.gpu!.loadFragSource(),
    );
    expect(ctenophoreSource).toContain('hash33(vec3(bodyIndex, salt, layoutSeed)).x');
    expect(ctenophoreSource).not.toMatch(/sin\([^;]*43758/);

    const cephalopodSource = stripGlslComments(
      await cephalopodChromatophoreWave.gpu!.loadFragSource(),
    );
    expect(cephalopodSource).toContain(
      'hash33(vec3(cell, layoutSeed + salt * 4096.0)).x',
    );
    expect(cephalopodSource).not.toMatch(/sin\([^;]*43758/);
  });

  it('uses integer-safe ctenophore row division for the 21-body wide audit state', async () => {
    const uniforms = ctenophoreCombPulse.gpu!.buildUniforms!(gpuOptions({
      ...DEFAULTS[ctenophoreCombPulse.name],
      bodyCount: 10,
      granularity: 1.45,
    }));
    expect(uniforms.u_bodyCount).toBe(21);
    const columns = Math.ceil(Math.sqrt(21 * (960 / 540)));
    expect(columns).toBe(7);
    expect(Math.floor((21 + columns - 1) / columns)).toBe(3);

    const source = stripGlslComments(await ctenophoreCombPulse.gpu!.loadFragSource());
    expect(source).toContain('floor((bodyCount + columns - 1.0) / columns)');
    expect(source).not.toContain('ceil(bodyCount / columns)');
  });

  it('changes real chromatophore coverage while keeping every pigment color fixed', async () => {
    const defaults = DEFAULTS[cephalopodChromatophoreWave.name];
    const first = render(
      cephalopodChromatophoreWave,
      { ...defaults, camouflagePhase: 0 },
      128,
      96,
      379,
      AREA_SCHEME,
    );
    const advanced = render(
      cephalopodChromatophoreWave,
      { ...defaults, camouflagePhase: Math.PI * 0.5 },
      128,
      96,
      379,
      AREA_SCHEME,
    );
    expect(changedPixelCount(first, advanced)).toBeGreaterThan(240);
    const firstTiles = darkTileCounts(first, 4, 3);
    const advancedTiles = darkTileCounts(advanced, 4, 3);
    const tileDeltas = firstTiles.map((count, index) => advancedTiles[index] - count);
    expect(Math.max(...tileDeltas.map(Math.abs))).toBeGreaterThan(10);
    expect(tileDeltas.some((delta) => delta > 0)).toBe(true);
    expect(tileDeltas.some((delta) => delta < 0)).toBe(true);

    const collapsedA = render(cephalopodChromatophoreWave, {
      ...defaults,
      expansionRange: 0,
      camouflagePhase: 0,
    }, 112, 80, 379, AREA_SCHEME);
    const collapsedB = render(cephalopodChromatophoreWave, {
      ...defaults,
      expansionRange: 0,
      camouflagePhase: Math.PI,
    }, 112, 80, 379, AREA_SCHEME);
    expect(digest(collapsedB)).toBe(digest(collapsedA));

    const code = stripGlslComments(await cephalopodChromatophoreWave.gpu!.loadFragSource());
    expect(code).toContain('float radius =');
    expect(code).toContain('distanceToCenter');
    expect(code).toContain('float coverage =');
    expect(code).toContain('int pigmentSlot =');
    expect(code).not.toMatch(/pigmentSlot\s*=.*u_camouflagePhase/);
  });

  it('stays byte-distinct from every named live comparator', () => {
    const comparisons: Array<[PatternGenerator, PatternGenerator[]]> = [
      [radiolarianSilicaAtlas, [diatomFrustule, coralPolyp]],
      [siphonophoreBellChain, [coralFanBranches, sympodialVine]],
      [ctenophoreCombPulse, [bioluminescentTide, combTeeth]],
      [cephalopodChromatophoreWave, [cellularPulse, leopardRosette]],
    ];

    for (const [original, comparators] of comparisons) {
      const originalDigest = digest(render(original, DEFAULTS[original.name], 80, 64, 401));
      for (const comparator of comparators) {
        expect(
          originalDigest,
          `${original.name} must not collapse to ${comparator.name}`,
        ).not.toBe(digest(render(comparator, undefined, 80, 64, 401)));
      }
    }
  });
});
