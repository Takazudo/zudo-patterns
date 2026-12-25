import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import {
  createRandom,
  resolveModulatedParams,
  type ColorScheme,
  type PatternGenerator,
  type PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import {
  lenticularPaletteFlip,
  resolveLenticularViewResponse,
} from '../lenticular-palette-flip.js';
import { microprismFoilSweep } from '../microprism-foil-sweep.js';
import { nacreGrowthTerraces } from '../nacre-growth-terraces.js';
import { retroreflectiveBeadSheet } from '../retroreflective-bead-sheet.js';
import { shaderInspired40B01 } from '../registry/shader-inspired40-b01.js';

type ParamMap = Record<string, number>;

const REPRESENTATIVE_SCHEME: ColorScheme = {
  id: 'test:optical-materials',
  name: 'Optical materials',
  palette: [
    '#151824',
    '#f4d7dd',
    '#67d7d0',
    '#ef9f5a',
    '#7568c9',
    '#a9d36e',
    '#4f8edb',
    '#f6f1b5',
  ],
};

const TWO_FOREGROUND_SCHEME: ColorScheme = {
  id: 'test:two-foreground',
  name: 'Two foregrounds',
  palette: ['#172033', '#f0bb58', '#55c7d8'],
};

const ONE_FOREGROUND_SCHEME: ColorScheme = {
  id: 'test:one-foreground',
  name: 'One foreground',
  palette: ['#172033', '#f1d98b'],
};

const PATTERNS = [
  nacreGrowthTerraces,
  retroreflectiveBeadSheet,
  lenticularPaletteFlip,
  microprismFoilSweep,
] as const;

const DEFAULTS: Record<string, ParamMap> = {
  'nacre-growth-terraces': {
    terraceCount: 18,
    waviness: 0.75,
    edgeWidth: 0.12,
    iridescence: 0.9,
    granularity: 1,
  },
  'retroreflective-bead-sheet': {
    beadScale: 0.65,
    hotspotOffset: 0.35,
    packingJitter: 0.2,
    rimWidth: 0.16,
    granularity: 1,
  },
  'lenticular-palette-flip': {
    lensPitch: 14,
    ridgeStrength: 0.85,
    fieldAngle: 30,
    viewPhase: 0,
    granularity: 1,
  },
  'microprism-foil-sweep': {
    prismScale: 18,
    facetDepth: 0.8,
    highlightWidth: 0.12,
    lightPhase: 0,
    granularity: 1,
  },
};

const NON_DEFAULTS: Record<string, ParamMap> = {
  'nacre-growth-terraces': {
    terraceCount: 27,
    waviness: 0.3,
    edgeWidth: 0.24,
    iridescence: 0.35,
    granularity: 1.45,
  },
  'retroreflective-bead-sheet': {
    beadScale: 0.88,
    hotspotOffset: 0.08,
    packingJitter: 0.38,
    rimWidth: 0.28,
    granularity: 1.45,
  },
  'lenticular-palette-flip': {
    lensPitch: 22,
    ridgeStrength: 0.3,
    fieldAngle: 74,
    viewPhase: Math.PI,
    granularity: 1.45,
  },
  'microprism-foil-sweep': {
    prismScale: 27,
    facetDepth: 0.3,
    highlightWidth: 0.27,
    lightPhase: 1.7,
    granularity: 1.45,
  },
};

const CONTROL_CHANGES: Record<string, Record<string, number>> = {
  'nacre-growth-terraces': {
    terraceCount: 29,
    waviness: 0.2,
    edgeWidth: 0.26,
    iridescence: 0.25,
    granularity: 1.7,
  },
  'retroreflective-bead-sheet': {
    beadScale: 0.92,
    hotspotOffset: 0.02,
    packingJitter: 0.39,
    rimWidth: 0.29,
    granularity: 1.7,
  },
  'lenticular-palette-flip': {
    lensPitch: 24,
    ridgeStrength: 0.25,
    fieldAngle: 82,
    viewPhase: Math.PI,
    granularity: 1.7,
  },
  'microprism-foil-sweep': {
    prismScale: 31,
    facetDepth: 0.25,
    highlightWidth: 0.29,
    lightPhase: 2.1,
    granularity: 1.7,
  },
};

function render(
  pattern: PatternGenerator,
  width: number,
  height: number,
  params: ParamMap | undefined = DEFAULTS[pattern.name],
  colorScheme: ColorScheme = REPRESENTATIVE_SCHEME,
  seed = 4976,
): Uint8Array {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  pattern.generate(ctx, {
    width,
    height,
    rand: createRandom(seed),
    colorScheme,
    ...(params ? { params: { ...params } } : {}),
  });
  return Uint8Array.from(ctx.getImageData(0, 0, width, height).data);
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && Buffer.from(a).equals(Buffer.from(b));
}

function pixelDelta(a: Uint8Array, b: Uint8Array): {
  changedFraction: number;
  materialFraction: number;
  meanAbsoluteRgb: number;
} {
  expect(a.length).toBe(b.length);
  let changedPixels = 0;
  let materialPixels = 0;
  let absoluteRgb = 0;
  const pixelCount = a.length / 4;
  for (let index = 0; index < a.length; index += 4) {
    const red = Math.abs(a[index] - b[index]);
    const green = Math.abs(a[index + 1] - b[index + 1]);
    const blue = Math.abs(a[index + 2] - b[index + 2]);
    const maximum = Math.max(red, green, blue);
    if (maximum > 0) changedPixels++;
    if (maximum >= 8) materialPixels++;
    absoluteRgb += red + green + blue;
  }
  return {
    changedFraction: changedPixels / pixelCount,
    materialFraction: materialPixels / pixelCount,
    meanAbsoluteRgb: absoluteRgb / (pixelCount * 3),
  };
}

function uniqueRgbCount(buffer: Uint8Array, stopAt = 24): number {
  const colors = new Set<number>();
  for (let index = 0; index < buffer.length; index += 4) {
    colors.add((buffer[index] << 16) | (buffer[index + 1] << 8) | buffer[index + 2]);
    if (colors.size >= stopAt) break;
  }
  return colors.size;
}

function edgeEnergy(buffer: Uint8Array, width: number, height: number): number {
  const luminanceAt = (x: number, y: number): number => {
    const index = (y * width + x) * 4;
    return buffer[index] * 0.299 + buffer[index + 1] * 0.587 + buffer[index + 2] * 0.114;
  };
  let energy = 0;
  for (let y = 1; y < height; y++) {
    for (let x = 1; x < width; x++) {
      const current = luminanceAt(x, y);
      energy += Math.abs(current - luminanceAt(x - 1, y));
      energy += Math.abs(current - luminanceAt(x, y - 1));
    }
  }
  return energy;
}

function findSlider(pattern: PatternGenerator, key: string) {
  const def = (pattern.paramDefs ?? []).find((candidate) => candidate.key === key);
  expect(def, `${pattern.name}: missing ${key}`).toBeDefined();
  expect(def?.type, `${pattern.name}: ${key} must be a slider`).toBe('slider');
  if (!def || def.type !== 'slider') throw new Error(`${pattern.name}: ${key} is not a slider`);
  return def;
}

function stripGlslComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

function gpuOptions(params: ParamMap): PatternOptions {
  return {
    width: 400,
    height: 240,
    rand: createRandom(4976),
    colorScheme: REPRESENTATIVE_SCHEME,
    params,
  };
}

describe('shader-inspired40-b01 direct pattern contract', () => {
  it('exports the exact four-pattern registry batch in issue order', () => {
    expect(shaderInspired40B01).toEqual(PATTERNS);
    expect(PATTERNS.map((pattern) => pattern.name)).toEqual([
      'nacre-growth-terraces',
      'retroreflective-bead-sheet',
      'lenticular-palette-flip',
      'microprism-foil-sweep',
    ]);
  });

  it('declares exact metadata, inferred kind, and scheme modes', () => {
    expect(PATTERNS.map((pattern) => ({
      name: pattern.name,
      kind: pattern.animatable || pattern.gpu ? 'animated' : 'static',
      schemeMode: pattern.schemeMode,
    }))).toEqual([
      { name: 'nacre-growth-terraces', kind: 'static', schemeMode: 'cyclic' },
      { name: 'retroreflective-bead-sheet', kind: 'static', schemeMode: 'indexed' },
      { name: 'lenticular-palette-flip', kind: 'animated', schemeMode: 'indexed' },
      { name: 'microprism-foil-sweep', kind: 'animated', schemeMode: 'cyclic' },
    ]);

    const descriptions = PATTERNS.map((pattern) => pattern.description);
    expect(new Set(descriptions).size).toBe(PATTERNS.length);
    for (const description of descriptions) {
      expect(description).toBe(description.trim());
      expect(description.length).toBeGreaterThan(40);
    }
  });

  it('freezes descriptor defaults and canonical granularity', () => {
    for (const pattern of PATTERNS) {
      const actual = Object.fromEntries(
        (pattern.paramDefs ?? []).map((def) => [def.key, def.defaultValue]),
      );
      expect(actual, pattern.name).toEqual(DEFAULTS[pattern.name]);
      expect(findSlider(pattern, 'granularity')).toMatchObject({
        min: 0.2,
        max: 5,
        step: 0.05,
        defaultValue: 1,
        granularity: true,
      });
    }
  });

  it('uses the canonical motion domains and requested modulation waveforms/depths', () => {
    const view = findSlider(lenticularPaletteFlip, 'viewPhase');
    const light = findSlider(microprismFoilSweep, 'lightPhase');
    expect(view).toMatchObject({
      min: -Math.PI * 2,
      max: Math.PI * 2,
      step: 0.001,
      defaultValue: 0,
    });
    expect(light).toMatchObject({
      min: -6.2832,
      max: 6.2832,
      step: 0.001,
      defaultValue: 0,
    });

    expect(lenticularPaletteFlip.defaultModulations?.viewPhase).toEqual({
      paramKey: 'viewPhase',
      enabled: true,
      sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
      depths: [Math.PI],
    });
    expect(microprismFoilSweep.defaultModulations?.lightPhase).toEqual({
      paramKey: 'lightPhase',
      enabled: true,
      sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
      depths: [Math.PI],
    });
  });

  it('maps the lenticular carrier through the shared bounded anchored warp', async () => {
    for (const [phase, expected] of [
      [-Math.PI * 2, 0],
      [-Math.PI, -1],
      [0, 0],
      [Math.PI, 1],
      [Math.PI * 2, 0],
    ] as const) {
      expect(resolveLenticularViewResponse(phase), `${phase} anchor`).toBeCloseTo(expected, 12);
    }
    for (let sample = -200; sample <= 200; sample++) {
      expect(Math.abs(resolveLenticularViewResponse(sample * Math.PI / 100))).toBeLessThanOrEqual(1);
    }

    const source = stripGlslComments(await lenticularPaletteFlip.gpu!.loadFragSource());
    expect(source).toContain('LPF_CARRIER_LIMIT = LPF_TWO_PI');
    expect(source).toContain(
      'LPF_CARRIER_WARP * carrierSine * carrierCosine * carrierCosine',
    );
    expect(source).toContain('float view = lpfViewResponse(u_viewPhase);');
    expect(source).not.toMatch(/float\s+view\s*=\s*clamp\s*\(/);
  });

  it.each(PATTERNS)('$name is byte-deterministic through its randomized direct CPU path', (pattern) => {
    const first = render(pattern, 72, 58, undefined);
    const second = render(pattern, 72, 58, undefined);
    expect(equalBytes(first, second)).toBe(true);
  });

  it.each(PATTERNS)('$name renders nonempty square and wide defaults', (pattern) => {
    for (const [width, height] of [[64, 64], [96, 54]] as const) {
      const buffer = render(pattern, width, height);
      expect(buffer.some((value, index) => index % 4 !== 3 && value !== 0), `${width}x${height}`).toBe(true);
      expect(uniqueRgbCount(buffer), `${width}x${height}`).toBeGreaterThan(1);
    }
  });

  it.each(PATTERNS)('$name remains optical with representative, two-foreground, and one-foreground palettes', (pattern) => {
    for (const scheme of [REPRESENTATIVE_SCHEME, TWO_FOREGROUND_SCHEME, ONE_FOREGROUND_SCHEME]) {
      const buffer = render(pattern, 64, 64, DEFAULTS[pattern.name], scheme);
      // Lighting/terrace relief must remain legible even when hue authority
      // collapses to one foreground color.
      expect(uniqueRgbCount(buffer), scheme.name).toBeGreaterThan(2);
    }
  });

  it.each(PATTERNS)('$name has visibly causal frozen non-defaults', (pattern) => {
    const baseline = render(pattern, 88, 68, DEFAULTS[pattern.name]);
    const changed = render(pattern, 88, 68, NON_DEFAULTS[pattern.name]);
    expect(equalBytes(baseline, changed)).toBe(false);
    expect(uniqueRgbCount(changed)).toBeGreaterThan(2);
  });

  for (const pattern of PATTERNS) {
    for (const [key, value] of Object.entries(CONTROL_CHANGES[pattern.name])) {
      it(`${pattern.name} makes ${key} independently causal`, () => {
        const baselineParams = DEFAULTS[pattern.name];
        const baseline = render(pattern, 92, 70, baselineParams);
        const changed = render(pattern, 92, 70, { ...baselineParams, [key]: value });
        expect(equalBytes(baseline, changed)).toBe(false);
      });
    }
  }

  it.each([nacreGrowthTerraces, retroreflectiveBeadSheet])(
    '$name raises measured spatial edge energy at higher granularity',
    (pattern) => {
      const defaults = DEFAULTS[pattern.name];
      const width = 128;
      const height = 96;
      const sparse = render(pattern, width, height, { ...defaults, granularity: 0.65 });
      const dense = render(pattern, width, height, { ...defaults, granularity: 1.8 });
      expect(edgeEnergy(dense, width, height), pattern.name).toBeGreaterThan(
        edgeEnergy(sparse, width, height),
      );
    },
  );

  it.each([lenticularPaletteFlip, microprismFoilSweep])(
    '$name reduces its canvas-relative GPU pitch as granularity rises',
    (pattern) => {
      const defaults = DEFAULTS[pattern.name];
      const sparse = pattern.gpu!.buildUniforms!(gpuOptions({ ...defaults, granularity: 0.65 }));
      const dense = pattern.gpu!.buildUniforms!(gpuOptions({ ...defaults, granularity: 1.8 }));
      const pitchKey = pattern === lenticularPaletteFlip ? 'u_lensPitch' : 'u_prismPitch';
      expect(dense[pitchKey] as number).toBeLessThan(sparse[pitchKey] as number);
      expect((dense[pitchKey] as number) / (sparse[pitchKey] as number)).toBeCloseTo(0.65 / 1.8, 10);
    },
  );

  it.each([lenticularPaletteFlip, microprismFoilSweep])(
    '$name supplies a deterministic Canvas2D fallback and live frame change',
    (pattern) => {
      expect(typeof pattern.generate).toBe('function');
      const carrier = pattern === lenticularPaletteFlip ? 'viewPhase' : 'lightPhase';
      const first = render(pattern, 96, 64, { ...DEFAULTS[pattern.name], [carrier]: 0 });
      const moved = render(pattern, 96, 64, {
        ...DEFAULTS[pattern.name],
        [carrier]: pattern === lenticularPaletteFlip ? Math.PI : 1.6,
      });
      expect(equalBytes(first, moved)).toBe(false);
      expect(equalBytes(first, render(pattern, 96, 64, { ...DEFAULTS[pattern.name], [carrier]: 0 }))).toBe(true);
    },
  );

  it.each([lenticularPaletteFlip, microprismFoilSweep])(
    '$name closes its host-resolved four-second loop exactly',
    (pattern) => {
      const defaults = DEFAULTS[pattern.name];
      const args = {
        baseParams: defaults,
        modulations: pattern.defaultModulations,
        paramDefs: pattern.paramDefs,
        center: defaults,
        durationSec: 4,
      };
      const start = resolveModulatedParams({ ...args, timeSec: 0 });
      const middle = resolveModulatedParams({ ...args, timeSec: 1 });
      const end = resolveModulatedParams({ ...args, timeSec: 4 });
      expect(end).toEqual(start);
      expect(equalBytes(render(pattern, 96, 64, start), render(pattern, 96, 64, end))).toBe(true);
      expect(equalBytes(render(pattern, 96, 64, start), render(pattern, 96, 64, middle))).toBe(false);
      expect(pattern.animatable).toEqual({ defaultDurationMs: 4000, defaultFps: 30, loopable: true });
    },
  );

  it.each([
    {
      pattern: lenticularPaletteFlip,
      frozenNondefault: {
        lensPitch: 23,
        ridgeStrength: 0.4,
        fieldAngle: 135,
        viewPhase: 1.5708,
        granularity: 1.45,
      } as ParamMap,
    },
    {
      pattern: microprismFoilSweep,
      frozenNondefault: {
        prismScale: 29,
        facetDepth: 0.5,
        highlightWidth: 0.24,
        lightPhase: 1.5708,
        granularity: 1.45,
      } as ParamMap,
    },
  ])('$pattern.name changes materially at every sampled quarter-loop step', ({
    pattern,
    frozenNondefault,
  }) => {
    for (const baseParams of [DEFAULTS[pattern.name], frozenNondefault]) {
      const args = {
        baseParams,
        modulations: pattern.defaultModulations,
        paramDefs: pattern.paramDefs,
        center: baseParams,
        durationSec: 4,
      };
      const frames = [0, 1, 2, 3, 4].map((timeSec) => render(
        pattern,
        160,
        90,
        resolveModulatedParams({ ...args, timeSec }),
      ));

      expect(equalBytes(frames[0], frames[4]), 'four-second seam').toBe(true);
      for (let index = 0; index < frames.length - 1; index++) {
        const delta = pixelDelta(frames[index], frames[index + 1]);
        expect(delta.materialFraction, `step ${index}/4 material pixels`).toBeGreaterThan(0.02);
        expect(delta.meanAbsoluteRgb, `step ${index}/4 RGB delta`).toBeGreaterThan(0.5);
      }
      expect(equalBytes(frames[1], frames[3]), 'quarter/three-quarter symmetry').toBe(false);
    }
  });

  it('makes retroreflective hotspot and packing controls visibly causal at frozen audit values', () => {
    const width = 600;
    const height = 600;
    const defaults = DEFAULTS[retroreflectiveBeadSheet.name];
    const baseline = render(retroreflectiveBeadSheet, width, height, defaults, REPRESENTATIVE_SCHEME, 42);
    for (const [key, value] of [
      ['hotspotOffset', 0.15],
      ['packingJitter', 0.1],
    ] as const) {
      const changed = render(
        retroreflectiveBeadSheet,
        width,
        height,
        { ...defaults, [key]: value },
        REPRESENTATIVE_SCHEME,
        42,
      );
      const delta = pixelDelta(baseline, changed);
      expect(delta.materialFraction, `${key}: material pixels`).toBeGreaterThan(0.05);
      expect(delta.meanAbsoluteRgb, `${key}: RGB delta`).toBeGreaterThan(1);
    }
  });

  it('wraps the microprism sawtooth carrier at one full light revolution', () => {
    const atZero = render(microprismFoilSweep, 96, 64, {
      ...DEFAULTS[microprismFoilSweep.name],
      lightPhase: 0,
    });
    const atTau = render(microprismFoilSweep, 96, 64, {
      ...DEFAULTS[microprismFoilSweep.name],
      lightPhase: Math.PI * 2,
    });
    expect(equalBytes(atZero, atTau)).toBe(true);
  });

  it('resolves the microprism bipolar sawtooth to one physical revolution', () => {
    const defaults = DEFAULTS[microprismFoilSweep.name];
    const resolved = [0, 1, 2, 3, 4].map((timeSec) => resolveModulatedParams({
      baseParams: defaults,
      modulations: microprismFoilSweep.defaultModulations,
      paramDefs: microprismFoilSweep.paramDefs,
      center: defaults,
      timeSec,
      durationSec: 4,
    }));
    expect(resolved.map((frame) => frame.lightPhase)).toEqual([
      -Math.PI,
      -Math.PI / 2,
      0,
      Math.PI / 2,
      -Math.PI,
    ]);
    const frames = resolved.map((params) => render(microprismFoilSweep, 96, 64, params));
    expect(equalBytes(frames[0], frames[4])).toBe(true);
    expect(equalBytes(frames[1], frames[3])).toBe(false);
    for (let index = 0; index < frames.length - 1; index++) {
      expect(equalBytes(frames[index], frames[index + 1])).toBe(false);
    }
  });

  it.each([lenticularPaletteFlip, microprismFoilSweep])(
    '$name honors lazy shader, uniform, transform, and host-motion contracts',
    async (pattern) => {
      expect(pattern.gpu?.programName).toBe(pattern.name);
      expect(pattern.perfScore?.tier).toBe('low');
      const source = await pattern.gpu!.loadFragSource();
      const code = stripGlslComments(source);
      expect(code).toContain('patternFragCoord()');
      expect(code).toContain('u_modActive == 0.0');
      expect(code).not.toContain('u_timeSec');
      expect(code).not.toMatch(/v_uv\s*\*\s*u_resolution/);

      const declared = [...code.matchAll(/uniform\s+float\s+(u_[A-Za-z0-9_]+)\s*;/g)]
        .map((match) => match[1])
        .sort();
      for (const params of [DEFAULTS[pattern.name], NON_DEFAULTS[pattern.name]]) {
        const first = pattern.gpu!.buildUniforms!(gpuOptions(params));
        const second = pattern.gpu!.buildUniforms!(gpuOptions(params));
        expect(first).toEqual(second);
        expect(Object.keys(first).sort()).toEqual(declared);
        for (const value of Object.values(first)) {
          const numbers = Array.isArray(value) ? value : [value];
          expect(numbers.length).toBeGreaterThan(0);
          expect(numbers.every((number) => Number.isFinite(number))).toBe(true);
        }
      }

      const uniformByControl = pattern === lenticularPaletteFlip
        ? {
            lensPitch: 'u_lensPitch',
            ridgeStrength: 'u_ridgeStrength',
            fieldAngle: 'u_fieldAngle',
            viewPhase: 'u_viewPhase',
            granularity: 'u_lensPitch',
          }
        : {
            prismScale: 'u_prismPitch',
            facetDepth: 'u_facetDepth',
            highlightWidth: 'u_highlightWidth',
            lightPhase: 'u_lightPhase',
            granularity: 'u_prismPitch',
          };
      const baselineUniforms = pattern.gpu!.buildUniforms!(gpuOptions(DEFAULTS[pattern.name]));
      for (const [control, uniform] of Object.entries(uniformByControl)) {
        const changedUniforms = pattern.gpu!.buildUniforms!(gpuOptions({
          ...DEFAULTS[pattern.name],
          [control]: CONTROL_CHANGES[pattern.name][control],
        }));
        expect(changedUniforms[uniform], `${pattern.name}: ${control} GPU influence`).not.toBe(
          baselineUniforms[uniform],
        );
      }
    },
  );

  it('keeps the animated mechanisms structural rather than time-driven crossfades or sparkles', async () => {
    const lensShader = stripGlslComments(await lenticularPaletteFlip.gpu!.loadFragSource());
    expect(lensShader).toContain('cylinderNormal');
    expect(lensShader).toContain('showFieldA');
    expect(lensShader).not.toMatch(/mix\s*\(\s*paletteRGB\([^)]*\)\s*,\s*paletteRGB/);

    const prismShader = stripGlslComments(await microprismFoilSweep.gpu!.loadFragSource());
    expect(prismShader).toContain('normalDotLight');
    expect(prismShader).toContain('facetElevation');
    expect(prismShader).toContain('weights');
    expect(prismShader).not.toContain('hash21');
    expect(prismShader).not.toContain('noise2d');
  });
});
