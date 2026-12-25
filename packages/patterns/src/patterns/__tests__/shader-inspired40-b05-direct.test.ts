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
import { bathymetricTints } from '../bathymetric-tints.js';
import {
  capillarySoakFront,
  resolveCapillaryFeatherStipple,
  resolveCapillaryFiberSalt,
  resolveCapillarySoakAmount,
} from '../capillary-soak-front.js';
import {
  contourBasinFillTide,
  resolveContourBasinSalt,
  resolveContourTideAmount,
} from '../contour-basin-fill-tide.js';
import { contourFillBands } from '../contour-fill-bands.js';
import { diffractionGrating } from '../diffraction-grating.js';
import { interferometerFringeShear } from '../interferometer-fringe-shear.js';
import { marangoniCellMosaic } from '../marangoni-cell-mosaic.js';
import { moireDotInterference } from '../moire-dot-interference.js';
import { organicFoamBubbles } from '../organic-foam-bubbles.js';
import { paperFiber } from '../paper-fiber.js';
import { shaderInspired40B05 } from '../registry/shader-inspired40-b05.js';
import { voronoiCells } from '../voronoi-cells.js';
import { watercolorBleed } from '../watercolor-bleed.js';

type ParamMap = Record<string, number>;

const CARRIER_LIMIT = Math.PI * 2;
const CONTOUR_BASIN_SOURCE = readFileSync(
  new URL('../contour-basin-fill-tide.ts', import.meta.url),
  'utf8',
);

const FULL_SCHEME: ColorScheme = {
  id: 'test:shader-inspired40-b05-full',
  name: 'Shader Inspired 40 b05 Full',
  palette: [
    '#ebe6d8',
    '#253342',
    '#376c78',
    '#5e8d68',
    '#b09952',
    '#b96854',
    '#744d75',
    '#171d28',
  ],
};

const MIN_SCHEME: ColorScheme = {
  id: 'test:shader-inspired40-b05-minimum',
  name: 'Shader Inspired 40 b05 Minimum',
  palette: ['#e8e2d5', '#304050'],
};

const WET_SCHEME: ColorScheme = {
  id: 'test:shader-inspired40-b05-wet',
  name: 'Shader Inspired 40 b05 Wet',
  palette: [
    '#f4f0e8',
    '#334654',
    '#496775',
    '#3d5968',
    '#526878',
    '#405565',
    '#5c7180',
    '#263844',
  ],
};

const AUDIT_REPRESENTATIVE_SCHEME: ColorScheme = {
  id: 'audit:shader-inspired40-b05-representative',
  name: 'Shader Inspired 40 b05 representative audit palette',
  palette: [
    '#2d2d2d',
    '#b5524a',
    '#5ea85e',
    '#c8a64e',
    '#737d8e',
    '#a87a96',
    '#5a8a8e',
    '#d5d5d5',
  ],
};

const AUDIT_TWO_FOREGROUND_SCHEME: ColorScheme = {
  id: 'audit:shader-inspired40-b05-two-foreground',
  name: 'Shader Inspired 40 b05 two-foreground audit palette',
  palette: ['#172033', '#f0bb58', '#55c7d8'],
};

const CAPILLARY_AUDIT_NONDEFAULTS: ParamMap = {
  fiberScale: 11.5,
  wickBranching: 0.3,
  rimWidth: 0.23,
  soakPhase: 1.5708,
  granularity: 1.45,
};

const TERRAIN_SCHEME: ColorScheme = {
  id: 'test:shader-inspired40-b05-terrain',
  name: 'Shader Inspired 40 b05 Terrain',
  palette: [
    '#f4efe4',
    '#263b52',
    '#31516b',
    '#3a635e',
    '#485a78',
    '#54476d',
    '#3f5868',
    '#233342',
  ],
};

const PATTERNS = [
  marangoniCellMosaic,
  interferometerFringeShear,
  capillarySoakFront,
  contourBasinFillTide,
] as const;

const DEFAULTS: Record<string, ParamMap> = {
  'marangoni-cell-mosaic': {
    cellScale: 10,
    centerHeat: 0.8,
    rimStrength: 0.65,
    circulation: 0.75,
    granularity: 1,
  },
  'interferometer-fringe-shear': {
    fringeSpacing: 16,
    inclusionCount: 5,
    shearStrength: 0.9,
    forkWidth: 0.2,
    granularity: 1,
  },
  'capillary-soak-front': {
    fiberScale: 7,
    wickBranching: 0.8,
    rimWidth: 0.12,
    soakPhase: 0,
    granularity: 1,
  },
  'contour-basin-fill-tide': {
    basinScale: 6,
    contourLevels: 12,
    tideRange: 0.8,
    tidePhase: 0,
    granularity: 1,
  },
};

const NON_DEFAULTS: Record<string, ParamMap> = {
  'marangoni-cell-mosaic': {
    cellScale: 7,
    centerHeat: 0.25,
    rimStrength: 0.2,
    circulation: 0.15,
    granularity: 1.45,
  },
  'interferometer-fringe-shear': {
    fringeSpacing: 23,
    inclusionCount: 2,
    shearStrength: 0.35,
    forkWidth: 0.36,
    granularity: 1.45,
  },
  'capillary-soak-front': {
    fiberScale: 11,
    wickBranching: 0.25,
    rimWidth: 0.25,
    soakPhase: 1.3,
    granularity: 1.45,
  },
  'contour-basin-fill-tide': {
    basinScale: 9,
    contourLevels: 18,
    tideRange: 0.35,
    tidePhase: 1.2,
    granularity: 1.45,
  },
};

const CONTROL_CHANGES: Record<string, ParamMap> = {
  'marangoni-cell-mosaic': {
    cellScale: 5,
    centerHeat: 0,
    rimStrength: 0,
    circulation: 0,
    granularity: 1.75,
  },
  'interferometer-fringe-shear': {
    fringeSpacing: 27,
    inclusionCount: 1,
    shearStrength: 0,
    forkWidth: 0.42,
    granularity: 1.75,
  },
  'capillary-soak-front': {
    fiberScale: 12,
    wickBranching: 0,
    rimWidth: 0.28,
    soakPhase: Math.PI * 0.72,
    granularity: 1.75,
  },
  'contour-basin-fill-tide': {
    basinScale: 10,
    contourLevels: 20,
    tideRange: 0,
    tidePhase: Math.PI * 0.72,
    granularity: 1.75,
  },
};

interface Rendered {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

function render(
  pattern: PatternGenerator,
  params: ParamMap | undefined = DEFAULTS[pattern.name],
  width = 64,
  height = 64,
  seed = 4980,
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

function digest(rendered: Rendered): string {
  return createHash('sha256').update(rendered.data).digest('hex');
}

function colorKey(data: Uint8ClampedArray, index: number): number {
  return (data[index] << 16) | (data[index + 1] << 8) | data[index + 2];
}

function uniqueColorCount(rendered: Rendered, stopAt = 32): number {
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

function darkPixelCount(rendered: Rendered, threshold: number): number {
  let count = 0;
  for (let index = 0; index < rendered.data.length; index += 4) {
    if (luminance(rendered.data, index) < threshold) count++;
  }
  return count;
}

function transitionCount(rendered: Rendered, rows: readonly number[]): number {
  let count = 0;
  for (const requestedY of rows) {
    const y = Math.max(0, Math.min(rendered.height - 1, Math.round(requestedY)));
    let previous = colorKey(rendered.data, y * rendered.width * 4);
    for (let x = 1; x < rendered.width; x++) {
      const current = colorKey(rendered.data, (y * rendered.width + x) * 4);
      if (current !== previous) count++;
      previous = current;
    }
  }
  return count;
}

function verticalEdgeEnergy(rendered: Rendered): number {
  let total = 0;
  for (let y = 1; y < rendered.height; y++) {
    for (let x = 0; x < rendered.width; x++) {
      const current = (y * rendered.width + x) * 4;
      const previous = ((y - 1) * rendered.width + x) * 4;
      total += Math.abs(luminance(rendered.data, current) - luminance(rendered.data, previous));
    }
  }
  return total;
}

function mixedDarkRows(rendered: Rendered, threshold: number): number {
  let mixed = 0;
  for (let y = 0; y < rendered.height; y++) {
    let dark = 0;
    for (let x = 0; x < rendered.width; x++) {
      if (luminance(rendered.data, (y * rendered.width + x) * 4) < threshold) dark++;
    }
    if (dark > 0 && dark < rendered.width) mixed++;
  }
  return mixed;
}

function materialPixelFraction(left: Rendered, right: Rendered, threshold = 8): number {
  expect(right.width).toBe(left.width);
  expect(right.height).toBe(left.height);
  let changed = 0;
  for (let index = 0; index < left.data.length; index += 4) {
    const maximum = Math.max(
      Math.abs(left.data[index] - right.data[index]),
      Math.abs(left.data[index + 1] - right.data[index + 1]),
      Math.abs(left.data[index + 2] - right.data[index + 2]),
    );
    if (maximum >= threshold) changed++;
  }
  return changed / (left.width * left.height);
}

function absorptionProfile(rendered: Rendered, colorScheme: ColorScheme) {
  const paperHex = colorScheme.palette[0]!.replace('#', '');
  const paper = [
    Number.parseInt(paperHex.slice(0, 2), 16),
    Number.parseInt(paperHex.slice(2, 4), 16),
    Number.parseInt(paperHex.slice(4, 6), 16),
  ];
  const isWet = (x: number, y: number) => {
    const index = (y * rendered.width + x) * 4;
    return Math.max(
      Math.abs(rendered.data[index] - paper[0]!),
      Math.abs(rendered.data[index + 1] - paper[1]!),
      Math.abs(rendered.data[index + 2] - paper[2]!),
    ) >= 18;
  };
  const bandFraction = (startY: number, endY: number) => {
    let wet = 0;
    let count = 0;
    for (let y = startY; y < endY; y++) {
      for (let x = 0; x < rendered.width; x++) {
        if (isWet(x, y)) wet++;
        count++;
      }
    }
    return wet / count;
  };
  const frontRows: number[] = [];
  for (let x = 0; x < rendered.width; x += Math.max(1, Math.floor(rendered.width / 80))) {
    let front = rendered.height;
    for (let y = 0; y < rendered.height - 6; y++) {
      let sustained = 0;
      for (let offset = 0; offset < 6; offset++) {
        if (isWet(x, y + offset)) sustained++;
      }
      if (sustained >= 4) {
        front = y;
        break;
      }
    }
    frontRows.push(front);
  }
  const sorted = [...frontRows].sort((left, right) => left - right);
  const frontMedian = sorted[Math.floor(sorted.length / 2)] ?? rendered.height;
  const frontMean = frontRows.reduce((sum, value) => sum + value, 0) / frontRows.length;
  const frontStdDev = Math.sqrt(
    frontRows.reduce((sum, value) => sum + (value - frontMean) ** 2, 0) / frontRows.length,
  );
  let mixedRows = 0;
  let wetPixels = 0;
  for (let y = 0; y < rendered.height; y++) {
    let rowWet = 0;
    for (let x = 0; x < rendered.width; x++) {
      if (isWet(x, y)) {
        rowWet++;
        wetPixels++;
      }
    }
    const fraction = rowWet / rendered.width;
    if (fraction > 0.05 && fraction < 0.95) mixedRows++;
  }
  const band = Math.max(2, Math.floor(rendered.height * 0.05));
  return {
    wetFraction: wetPixels / (rendered.width * rendered.height),
    topWetFraction: bandFraction(0, band),
    bottomWetFraction: bandFraction(rendered.height - band, rendered.height),
    frontMedianRatio: frontMedian / rendered.height,
    frontStdDev,
    mixedRows,
  };
}

function getDef(pattern: PatternGenerator, key: string): ParamDef {
  const def = pattern.paramDefs?.find((candidate) => candidate.key === key);
  expect(def, `${pattern.name}.${key}`).toBeDefined();
  return def!;
}

function gpuOptions(params: ParamMap): PatternOptions {
  return {
    width: 120,
    height: 80,
    rand: createRandom(4980),
    colorScheme: FULL_SCHEME,
    params: { ...params },
  };
}

function stripGlslComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

describe('shader-inspired40-b05 direct contract (#4980)', () => {
  it('exports exactly the four owned patterns in issue order', () => {
    expect(shaderInspired40B05).toEqual(PATTERNS);
    expect(PATTERNS.map((pattern) => pattern.name)).toEqual([
      'marangoni-cell-mosaic',
      'interferometer-fringe-shear',
      'capillary-soak-front',
      'contour-basin-fill-tide',
    ]);
  });

  it('declares exact scheme metadata and inferred kinds', () => {
    expect(PATTERNS.map((pattern) => ({
      name: pattern.name,
      schemeMode: pattern.schemeMode,
      kind: pattern.animatable || pattern.gpu ? 'animated' : 'static',
    }))).toEqual([
      { name: 'marangoni-cell-mosaic', schemeMode: 'indexed', kind: 'static' },
      { name: 'interferometer-fringe-shear', schemeMode: 'indexed', kind: 'static' },
      { name: 'capillary-soak-front', schemeMode: 'indexed', kind: 'animated' },
      { name: 'contour-basin-fill-tide', schemeMode: 'cyclic', kind: 'animated' },
    ]);

    expect(marangoniCellMosaic.animatable).toBeUndefined();
    expect(marangoniCellMosaic.gpu).toBeUndefined();
    expect(interferometerFringeShear.animatable).toBeUndefined();
    expect(interferometerFringeShear.gpu).toBeUndefined();
  });

  it('uses the canonical cyclic GPU foreground truncate/pad recipe in the live CPU path', () => {
    expect(CONTOUR_BASIN_SOURCE).toContain(
      'const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);',
    );
    expect(CONTOUR_BASIN_SOURCE).toContain(
      'while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);',
    );
    expect(CONTOUR_BASIN_SOURCE).toContain(
      'const colors = [hexToRgb(bg) as Rgb, ...fg];',
    );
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

  it('uses the canonical sine motion carriers at depth pi', () => {
    for (const [pattern, phaseKey] of [
      [capillarySoakFront, 'soakPhase'],
      [contourBasinFillTide, 'tidePhase'],
    ] as const) {
      expect(getDef(pattern, phaseKey)).toMatchObject({
        type: 'slider',
        min: -CARRIER_LIMIT,
        max: CARRIER_LIMIT,
        step: 0.001,
        defaultValue: 0,
      });
      expect(pattern.defaultModulations?.[phaseKey]).toEqual({
        paramKey: phaseKey,
        enabled: true,
        sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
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

  it('preserves the neutral, extrema, and seam anchors with smooth shared phase warps', async () => {
    for (const [resolveAmount, pattern, helperName, legacyClamp] of [
      [
        resolveCapillarySoakAmount,
        capillarySoakFront,
        'csfSoakAmount',
        'clamp(u_soakPhase / CSF_PI',
      ],
      [
        resolveContourTideAmount,
        contourBasinFillTide,
        'cbftTideAmount',
        'clamp(u_tidePhase / CBFT_PI',
      ],
    ] as const) {
      for (const [phase, expected] of [
        [-CARRIER_LIMIT, 0],
        [-Math.PI, -1],
        [0, 0],
        [Math.PI, 1],
        [CARRIER_LIMIT, 0],
      ] as const) {
        expect(resolveAmount(phase), `${pattern.name} ${phase} anchor`).toBeCloseTo(expected, 12);
      }

      const source = stripGlslComments(await pattern.gpu!.loadFragSource());
      expect(source).toContain(`${helperName}(`);
      expect(source).toContain('CARRIER_WARP * carrierSine * carrierCosine * carrierCosine');
      expect(source).not.toContain(legacyClamp);
    }
  });

  it.each(PATTERNS)('$name is deterministic through the randomized direct CPU path', (pattern) => {
    expect(digest(render(pattern, undefined, 72, 58, 193))).toBe(
      digest(render(pattern, undefined, 72, 58, 193)),
    );
  });

  it.each(PATTERNS)('$name renders nonempty square/wide frames and supports a two-color palette', (pattern) => {
    for (const [width, height] of [[64, 64], [112, 56]] as const) {
      const full = render(pattern, DEFAULTS[pattern.name], width, height, 211, FULL_SCHEME);
      const minimum = render(pattern, DEFAULTS[pattern.name], width, height, 211, MIN_SCHEME);
      expect(uniqueColorCount(full), `${pattern.name} full ${width}x${height}`).toBeGreaterThan(2);
      expect(uniqueColorCount(minimum), `${pattern.name} minimum ${width}x${height}`).toBeGreaterThan(1);
      expect(full.data.every((value, index) => index % 4 !== 3 || value === 255)).toBe(true);
    }
  });

  it.each(PATTERNS)('$name gives its frozen non-default descriptor a visible result', (pattern) => {
    const baseline = render(pattern, DEFAULTS[pattern.name], 88, 68, 227);
    const changed = render(pattern, NON_DEFAULTS[pattern.name], 88, 68, 227);
    expect(digest(changed)).not.toBe(digest(baseline));
    expect(uniqueColorCount(changed)).toBeGreaterThan(2);
  });

  for (const pattern of PATTERNS) {
    for (const [key, value] of Object.entries(CONTROL_CHANGES[pattern.name])) {
      it(`${pattern.name} makes ${key} independently causal`, () => {
        const baseline = render(pattern, DEFAULTS[pattern.name], 84, 64, 241);
        const changed = render(pattern, {
          ...DEFAULTS[pattern.name],
          [key]: value,
        }, 84, 64, 241);
        expect(digest(changed)).not.toBe(digest(baseline));
      });
    }
  }

  it('uses higher granularity as higher static density and larger GPU field scale', () => {
    for (const pattern of [marangoniCellMosaic, interferometerFringeShear]) {
      const low = render(pattern, { ...DEFAULTS[pattern.name], granularity: 0.55 }, 128, 80, 263);
      const high = render(pattern, { ...DEFAULTS[pattern.name], granularity: 1.8 }, 128, 80, 263);
      expect(transitionCount(high, [16, 32, 48, 64]), pattern.name).toBeGreaterThan(
        transitionCount(low, [16, 32, 48, 64]),
      );
    }

    for (const [pattern, uniformKey] of [
      [capillarySoakFront, 'u_fiberScale'],
      [contourBasinFillTide, 'u_basinScale'],
    ] as const) {
      const low = pattern.gpu!.buildUniforms!(gpuOptions({
        ...DEFAULTS[pattern.name], granularity: 0.55,
      }));
      const high = pattern.gpu!.buildUniforms!(gpuOptions({
        ...DEFAULTS[pattern.name], granularity: 1.8,
      }));
      expect(high[uniformKey] as number, pattern.name).toBeGreaterThan(low[uniformKey] as number);
      expect((high[uniformKey] as number) / (low[uniformKey] as number)).toBeCloseTo(1.8 / 0.55, 10);
    }
  });

  it('loads lazy shaders with finite complete uniforms, transform coords, and host-only motion', async () => {
    for (const [pattern, phaseUniform] of [
      [capillarySoakFront, 'u_soakPhase'],
      [contourBasinFillTide, 'u_tidePhase'],
    ] as const) {
      expect(pattern.gpu?.programName).toBe(pattern.name);
      const source = await pattern.gpu!.loadFragSource();
      const code = stripGlslComments(source);
      expect(code).toContain('patternFragCoord()');
      expect(code).toContain('u_modActive == 0.0');
      expect(code).not.toContain('u_timeSec');
      expect(code).not.toMatch(/v_uv\s*\*\s*u_resolution/);
      expect(code).toContain(`uniform float ${phaseUniform};`);

      const declared = [...code.matchAll(/uniform\s+float\s+(u_[A-Za-z0-9_]+)\s*;/g)]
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

      const uniformByControl = pattern === capillarySoakFront
        ? {
            fiberScale: 'u_fiberScale',
            wickBranching: 'u_wickBranching',
            rimWidth: 'u_rimWidth',
            soakPhase: 'u_soakPhase',
            granularity: 'u_granularity',
          }
        : {
            basinScale: 'u_basinScale',
            contourLevels: 'u_contourLevels',
            tideRange: 'u_tideRange',
            tidePhase: 'u_tidePhase',
            granularity: 'u_basinScale',
          };
      const baselineUniforms = pattern.gpu!.buildUniforms!(gpuOptions(DEFAULTS[pattern.name]));
      for (const [control, uniform] of Object.entries(uniformByControl)) {
        const changedUniforms = pattern.gpu!.buildUniforms!(gpuOptions({
          ...DEFAULTS[pattern.name],
          [control]: CONTROL_CHANGES[pattern.name][control],
        }));
        expect(changedUniforms[uniform], `${pattern.name}.${control} GPU influence`).not.toBe(
          baselineUniforms[uniform],
        );
      }
    }
  });

  it('shares Capillary fiber salt without consuming the production GPU PRNG stub', () => {
    const params = CAPILLARY_AUDIT_NONDEFAULTS;
    const zeroStubOptions: PatternOptions = {
      ...gpuOptions(params),
      rand: () => 0,
    };
    const zeroStubUniforms = capillarySoakFront.gpu!.buildUniforms!(zeroStubOptions);

    const throwingOptions: PatternOptions = {
      ...gpuOptions(params),
      rand: () => {
        throw new Error('buildUniforms must not consume rand');
      },
    };
    const throwingUniforms = capillarySoakFront.gpu!.buildUniforms!(throwingOptions);
    expect(throwingUniforms).toEqual(zeroStubUniforms);
    expect(throwingUniforms.u_seedSalt).toBe(resolveCapillaryFiberSalt(throwingOptions));

    const saltFor = (changed: ParamMap): number => resolveCapillaryFiberSalt({
      ...gpuOptions(changed),
      rand: () => 0.9375,
    });
    const salt = saltFor(params);
    expect(saltFor({ ...params, fiberScale: params.fiberScale + 0.5 })).not.toBe(salt);
    expect(saltFor({ ...params, soakPhase: params.soakPhase + 0.75 })).toBe(salt);
    expect(saltFor({ ...params, rimWidth: 0.08 })).toBe(salt);
    expect(saltFor({ ...params, granularity: 3 })).toBe(salt);

    const frameHashes = [7, 42, 4980].map((seed) => digest(render(
      capillarySoakFront,
      params,
      112,
      80,
      seed,
      WET_SCHEME,
    )));
    expect(new Set(frameHashes).size).toBe(1);
  });

  it('shares the feather stipple pixel-center coordinate with patternFragCoord', async () => {
    const cases = [
      [0, 0, 3.25],
      [12, 7, 9.125],
      [159, 143, 21.5],
      [-3, 4, 0.31],
    ] as const;
    for (const [pixelX, pixelY, seedSalt] of cases) {
      const sample = (x: number, y: number): number => {
        const value = Math.sin(x * 109.417 + y * 283.133 + (seedSalt + 11.9) * 91.17)
          * 36107.294681;
        return value - Math.floor(value);
      };
      expect(resolveCapillaryFeatherStipple(pixelX, pixelY, seedSalt)).toBe(
        sample(pixelX + 0.5, pixelY + 0.5),
      );
      expect(resolveCapillaryFeatherStipple(pixelX, pixelY, seedSalt)).not.toBe(
        sample(pixelX, pixelY),
      );
    }

    const source = stripGlslComments(await capillarySoakFront.gpu!.loadFragSource());
    expect(source).toContain(
      'csfHash01(logicalFragCoord.x, logicalFragCoord.y, u_seedSalt + 11.9)',
    );
  });

  it('shares one hashed contour-basin layout without a hidden CPU PRNG seed', async () => {
    const params = DEFAULTS[contourBasinFillTide.name];
    const optionsFor = (changed: ParamMap, rand: () => number): PatternOptions => ({
      ...gpuOptions(changed),
      rand,
    });
    const zeroStubOptions = optionsFor(params, () => 0);
    const throwingOptions = optionsFor(params, () => {
      throw new Error('buildUniforms must not consume rand');
    });
    const uniforms = contourBasinFillTide.gpu!.buildUniforms!(throwingOptions);
    expect(uniforms).toEqual(
      contourBasinFillTide.gpu!.buildUniforms!(zeroStubOptions),
    );
    expect(uniforms.u_seedSalt).toBe(resolveContourBasinSalt(throwingOptions));

    const baselineSalt = resolveContourBasinSalt(zeroStubOptions);
    expect(resolveContourBasinSalt(optionsFor({
      ...params,
      basinScale: params.basinScale + 0.5,
    }, () => 0.9375))).not.toBe(baselineSalt);
    for (const [key, value] of Object.entries({
      contourLevels: 20,
      tideRange: 0.25,
      tidePhase: 1.75,
      granularity: 3,
    })) {
      expect(
        resolveContourBasinSalt(optionsFor({ ...params, [key]: value }, () => 0.9375)),
        `contour-basin-fill-tide.${key} must not re-seed terrain`,
      ).toBe(baselineSalt);
    }

    // With one foreground color the cyclic palette is seed-invariant, so any
    // digest change here can only be a hidden CPU-only basin seed.
    const frameHashes = [7, 42, 4980].map((seed) => digest(render(
      contourBasinFillTide,
      params,
      112,
      80,
      seed,
      MIN_SCHEME,
    )));
    expect(new Set(frameHashes).size).toBe(1);
    expect(digest(render(contourBasinFillTide, undefined, 112, 80, 7))).not.toBe(
      digest(render(contourBasinFillTide, undefined, 112, 80, 42)),
    );

    const source = stripGlslComments(await contourBasinFillTide.gpu!.loadFragSource());
    expect(source).toContain('hash21(vec2(x + u_seedSalt, y - u_seedSalt))');
    expect(source).not.toContain('hash22(');
    expect(source).not.toMatch(/\bu_seed\b/);
  });

  it('moves both deterministic CPU fallbacks and closes the four-second sine loop exactly', () => {
    for (const [pattern, phaseKey] of [
      [capillarySoakFront, 'soakPhase'],
      [contourBasinFillTide, 'tidePhase'],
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
      const crest = resolveModulatedParams({ ...args, timeSec: 1 });
      const end = resolveModulatedParams({ ...args, timeSec: 4 });
      expect(end).toEqual(start);
      expect(digest(render(pattern, start, 96, 68, 281))).toBe(
        digest(render(pattern, end, 96, 68, 281)),
      );
      expect(digest(render(pattern, crest, 96, 68, 281))).not.toBe(
        digest(render(pattern, start, 96, 68, 281)),
      );
    }
  });

  it('advances through a connected lower-reservoir network with a materially wider wet rim', async () => {
    const defaults = DEFAULTS[capillarySoakFront.name];
    const baseline = render(capillarySoakFront, defaults, 112, 80, 307, WET_SCHEME);
    const drained = render(capillarySoakFront, { ...defaults, soakPhase: -Math.PI }, 112, 80, 307, WET_SCHEME);
    const soaked = render(capillarySoakFront, { ...defaults, soakPhase: Math.PI }, 112, 80, 307, WET_SCHEME);
    expect(darkPixelCount(soaked, 105)).toBeGreaterThan(darkPixelCount(drained, 105));

    const narrow = render(capillarySoakFront, { ...defaults, rimWidth: 0.03 }, 112, 80, 307, WET_SCHEME);
    const wide = render(capillarySoakFront, { ...defaults, rimWidth: 0.28 }, 112, 80, 307, WET_SCHEME);
    expect(darkPixelCount(wide, 38)).toBeGreaterThan(darkPixelCount(narrow, 38));
    expect(materialPixelFraction(narrow, wide)).toBeGreaterThan(0.02);

    const frozenPhase = render(capillarySoakFront, {
      ...defaults,
      soakPhase: CAPILLARY_AUDIT_NONDEFAULTS.soakPhase,
    }, 112, 80, 307, WET_SCHEME);
    expect(materialPixelFraction(baseline, frozenPhase)).toBeGreaterThan(0.1);

    const source = stripGlslComments(await capillarySoakFront.gpu!.loadFragSource());
    expect(source).toContain('csfFiberNetworkDistance');
    expect(source).toContain('verticalArrival');
    expect(source).toContain('capillaryAdvance');
    expect(source).toContain('stipple');
    expect(source).toContain('u_seedSalt');
    expect(source).not.toMatch(/outColor\s*=\s*vec4\([^,]+,[^,]+,[^,]+,\s*u_/);
  });

  it('keeps a feathered non-radial absorption front in frame across the focused audit axes', () => {
    const states = [
      ['default', DEFAULTS[capillarySoakFront.name]],
      ['nondefault', CAPILLARY_AUDIT_NONDEFAULTS],
    ] as const;
    const schemes = [AUDIT_REPRESENTATIVE_SCHEME, AUDIT_TWO_FOREGROUND_SCHEME];
    let cases = 0;
    for (const [width, height] of [[160, 160], [256, 144]] as const) {
      for (const [state, frozen] of states) {
        for (const colorScheme of schemes) {
          for (const granularity of [1, 3] as const) {
            const params = { ...frozen, granularity };
            const rendered = render(capillarySoakFront, params, width, height, 42, colorScheme);
            const profile = absorptionProfile(rendered, colorScheme);
            const label = `${width}x${height} ${state} ${colorScheme.id} g${granularity}`;
            expect(profile.topWetFraction, label).toBeLessThan(0.15);
            expect(profile.bottomWetFraction, label).toBeGreaterThan(0.85);
            expect(profile.frontMedianRatio, label).toBeGreaterThan(0.15);
            expect(profile.frontMedianRatio, label).toBeLessThan(0.85);
            expect(profile.frontStdDev, label).toBeGreaterThan(1);
            expect(profile.mixedRows, label).toBeGreaterThan(height * 0.035);
            cases++;
          }
        }
      }
    }
    expect(cases).toBe(16);
  });

  it('makes the five sampled soak phases reach distinct extrema, retrace, and close exactly', () => {
    for (const base of [DEFAULTS[capillarySoakFront.name], CAPILLARY_AUDIT_NONDEFAULTS]) {
      const carriers = [
        base.soakPhase,
        base.soakPhase + Math.PI,
        base.soakPhase,
        base.soakPhase - Math.PI,
        base.soakPhase,
      ];
      const frames = carriers.map((soakPhase) => render(
        capillarySoakFront,
        { ...base, soakPhase },
        160,
        112,
        42,
        WET_SCHEME,
      ));
      const wetFractions = frames.map((frame) => absorptionProfile(frame, WET_SCHEME).wetFraction);
      expect(digest(frames[4]!)).toBe(digest(frames[0]!));
      expect(digest(frames[2]!)).toBe(digest(frames[0]!));
      expect(wetFractions[1]).toBeGreaterThan(wetFractions[3]!);
      expect(wetFractions[0]).toBeGreaterThan(wetFractions[3]!);
      for (let index = 0; index < frames.length - 1; index++) {
        expect(materialPixelFraction(frames[index]!, frames[index + 1]!)).toBeGreaterThan(0.08);
      }
    }
  });

  it('fills seeded elevation basins band by band, crests, and drains reversibly without a y wipe', async () => {
    const defaults = DEFAULTS[contourBasinFillTide.name];
    const drained = render(contourBasinFillTide, { ...defaults, tidePhase: -Math.PI }, 120, 80, 331, TERRAIN_SCHEME);
    const filled = render(contourBasinFillTide, { ...defaults, tidePhase: Math.PI }, 120, 80, 331, TERRAIN_SCHEME);
    expect(darkPixelCount(filled, 150)).toBeGreaterThan(darkPixelCount(drained, 150));
    expect(mixedDarkRows(filled, 150)).toBeGreaterThan(filled.height * 0.35);

    const noRangeLow = render(contourBasinFillTide, {
      ...defaults, tideRange: 0, tidePhase: -Math.PI,
    }, 100, 72, 331, TERRAIN_SCHEME);
    const noRangeHigh = render(contourBasinFillTide, {
      ...defaults, tideRange: 0, tidePhase: Math.PI,
    }, 100, 72, 331, TERRAIN_SCHEME);
    expect(digest(noRangeHigh)).toBe(digest(noRangeLow));

    const args = {
      baseParams: defaults,
      modulations: contourBasinFillTide.defaultModulations,
      paramDefs: contourBasinFillTide.paramDefs,
      center: defaults,
      durationSec: 4,
    };
    const rising = resolveModulatedParams({ ...args, timeSec: 0.5 });
    const falling = resolveModulatedParams({ ...args, timeSec: 1.5 });
    expect(rising).toEqual(falling);
    expect(digest(render(contourBasinFillTide, rising, 100, 72, 349))).toBe(
      digest(render(contourBasinFillTide, falling, 100, 72, 349)),
    );

    const source = stripGlslComments(await contourBasinFillTide.gpu!.loadFragSource());
    expect(source).toContain('cbftBasinSample');
    expect(source).toContain('elevation <= waterLevel');
    expect(source).not.toMatch(/fragCoord\.y\s*[<>]\s*waterLevel/);
  });

  it('keeps thermal circulation cells and phase forks distinct from their forbidden flat proxies', () => {
    const marangoniDefault = render(marangoniCellMosaic, DEFAULTS[marangoniCellMosaic.name], 112, 80, 367);
    const flatCells = render(marangoniCellMosaic, {
      ...DEFAULTS[marangoniCellMosaic.name],
      centerHeat: 0,
      rimStrength: 0,
      circulation: 0,
    }, 112, 80, 367);
    expect(digest(marangoniDefault)).not.toBe(digest(flatCells));
    expect(uniqueColorCount(marangoniDefault)).toBeGreaterThanOrEqual(7);

    const sheared = render(interferometerFringeShear, DEFAULTS[interferometerFringeShear.name], 112, 80, 367);
    const straight = render(interferometerFringeShear, {
      ...DEFAULTS[interferometerFringeShear.name], shearStrength: 0,
    }, 112, 80, 367);
    expect(verticalEdgeEnergy(sheared)).toBeGreaterThan(verticalEdgeEnergy(straight));
    expect(digest(sheared)).not.toBe(digest(straight));
  });

  it('is structurally distinct from both named comparators for every concept', () => {
    const comparisons: Array<[PatternGenerator, PatternGenerator[]]> = [
      [marangoniCellMosaic, [organicFoamBubbles, voronoiCells]],
      [interferometerFringeShear, [diffractionGrating, moireDotInterference]],
      [capillarySoakFront, [paperFiber, watercolorBleed]],
      [contourBasinFillTide, [contourFillBands, bathymetricTints]],
    ];

    for (const [original, comparators] of comparisons) {
      const originalDigest = digest(render(original, DEFAULTS[original.name], 80, 64, 389));
      for (const comparator of comparators) {
        expect(
          originalDigest,
          `${original.name} must not collapse to ${comparator.name}`,
        ).not.toBe(digest(render(comparator, undefined, 80, 64, 389)));
      }
    }
  });
});
