import { createHash } from 'node:crypto';
import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import {
  createRandom,
  type ColorScheme,
  type ParamDef,
  type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { chladniPlate } from '../chladni-plate.js';
import { curlNoiseEddy } from '../curl-noise-eddy.js';
import { domainWarp } from '../domain-warp.js';
import { honeycombCells } from '../honeycomb-cells.js';
import { kelvinHelmholtzBillowTrain } from '../kelvin-helmholtz-billow-train.js';
import { lagrangianDyeFold } from '../lagrangian-dye-fold.js';
import { marbledInkFoundation } from '../marbled-ink-foundation.js';
import { phaseDiagramRegions } from '../phase-diagram-regions.js';
import { rayleighBenardCellMap } from '../rayleigh-benard-cell-map.js';
import { smokeWispBillow } from '../smoke-wisp-billow.js';
import { taylorCouetteVortexSection } from '../taylor-couette-vortex-section.js';
import { turbulenceSmoke } from '../turbulence-smoke.js';
import { shaderInspired40B03 } from '../registry/shader-inspired40-b03.js';

const TWO_PI = Math.PI * 2;
const CARRIER_LIMIT = TWO_PI;

const FULL_SCHEME: ColorScheme = {
  id: 'builtin:shader-inspired40-b03-full',
  name: 'Shader Inspired 40 b03 Full',
  palette: [
    '#101820',
    '#24415c',
    '#316f73',
    '#459b78',
    '#83b96d',
    '#d1c565',
    '#ef9a5a',
    '#fff4d0',
  ],
};

const MIN_SCHEME: ColorScheme = {
  id: 'builtin:shader-inspired40-b03-min',
  name: 'Shader Inspired 40 b03 Minimum',
  palette: ['#102030', '#f0e0c0'],
};

const AUDIT_REPRESENTATIVE_SCHEME: ColorScheme = {
  id: 'audit:shader-inspired40-b03-representative',
  name: 'Shader Inspired 40 b03 representative audit palette',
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
  id: 'audit:shader-inspired40-b03-two-foreground',
  name: 'Shader Inspired 40 b03 two-foreground audit palette',
  palette: ['#172033', '#f0bb58', '#55c7d8'],
};

const TAYLOR_NONDEFAULT_PARAMS = {
  bandCount: 19,
  vortexAspect: 0.75,
  wallGap: 0.23,
  sectionSkew: -0.2,
  granularity: 1.45,
};

const FROZEN_PARAMS: Record<string, Record<string, number>> = {
  'rayleigh-benard-cell-map': {
    cellScale: 8,
    rollBias: 1,
    boundaryWidth: 0.16,
    relief: 0.75,
    granularity: 1,
  },
  'taylor-couette-vortex-section': {
    bandCount: 12,
    vortexAspect: 0.55,
    wallGap: 0.16,
    sectionSkew: 0.2,
    granularity: 1,
  },
  'kelvin-helmholtz-billow-train': {
    billowScale: 6,
    shearStrength: 1.2,
    curlTightness: 0.8,
    flowPhase: 0,
    granularity: 1,
  },
  'lagrangian-dye-fold': {
    stripeDensity: 28,
    foldStrength: 0.9,
    foldCount: 5,
    foldPhase: 0,
    granularity: 1,
  },
};

interface Rendered {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

function render(
  pattern: PatternGenerator,
  params: Record<string, number> | undefined = FROZEN_PARAMS[pattern.name],
  width = 64,
  height = 64,
  seed = 4978,
  colorScheme = FULL_SCHEME,
): Rendered {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  pattern.generate(ctx, {
    width,
    height,
    rand: createRandom(seed),
    colorScheme,
    params,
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

function colorKey(data: Uint8ClampedArray, index: number): string {
  return `${data[index]},${data[index + 1]},${data[index + 2]},${data[index + 3]}`;
}

function uniqueColors(rendered: Rendered): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < rendered.data.length; i += 4) out.add(colorKey(rendered.data, i));
  return out;
}

function rowColors(rendered: Rendered, y: number): Set<string> {
  const out = new Set<string>();
  const yy = Math.max(0, Math.min(rendered.height - 1, Math.round(y)));
  for (let x = 0; x < rendered.width; x++) {
    out.add(colorKey(rendered.data, (yy * rendered.width + x) * 4));
  }
  return out;
}

function schemeColorKey(colorScheme: ColorScheme, index: number): string {
  const hex = colorScheme.palette[index % colorScheme.palette.length]!.replace('#', '');
  return `${Number.parseInt(hex.slice(0, 2), 16)},${Number.parseInt(hex.slice(2, 4), 16)},${Number.parseInt(hex.slice(4, 6), 16)},255`;
}

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function couetteCellTopology(
  rendered: Rendered,
  params: Record<string, number>,
  colorScheme: ColorScheme,
) {
  const sectionSpan = Math.min(rendered.width, rendered.height * 1.35);
  const gapWidth = sectionSpan * (1 - params.wallGap! * 2);
  const leftWall = rendered.width * 0.5 - gapWidth * 0.5;
  const rightWall = rendered.width * 0.5 + gapWidth * 0.5;
  const wallWidth = Math.max(1, Math.min(rendered.width, rendered.height) * 0.018);
  const innerLeft = Math.ceil(leftWall + wallWidth + 2);
  const innerRight = Math.floor(rightWall - wallWidth - 2);
  const centerX = Math.round((leftWall + rightWall) * 0.5);
  const background = schemeColorKey(colorScheme, 0);

  const bodyRuns: number[] = [];
  const separatrixRuns: number[] = [];
  let runStart = 0;
  let previousIsBody = colorKey(rendered.data, centerX * 4) !== background;
  for (let y = 1; y < rendered.height; y++) {
    const isBody = colorKey(
      rendered.data,
      (y * rendered.width + centerX) * 4,
    ) !== background;
    if (isBody !== previousIsBody) {
      (previousIsBody ? bodyRuns : separatrixRuns).push(y - runStart);
      runStart = y;
      previousIsBody = isBody;
    }
  }
  (previousIsBody ? bodyRuns : separatrixRuns).push(rendered.height - runStart);

  let bodyRows = 0;
  let boundedBodyRows = 0;
  let transitions = 0;
  const rowStep = Math.max(1, Math.floor(rendered.height / 120));
  for (let y = 0; y < rendered.height; y += rowStep) {
    let firstBody = -1;
    let lastBody = -1;
    let previous = colorKey(rendered.data, (y * rendered.width + innerLeft) * 4);
    for (let x = innerLeft + 1; x <= innerRight; x++) {
      const current = colorKey(rendered.data, (y * rendered.width + x) * 4);
      if (current !== previous) transitions++;
      if (current !== background) {
        if (firstBody < 0) firstBody = x;
        lastBody = x;
      }
      previous = current;
    }
    if (firstBody >= 0) {
      bodyRows++;
      if (firstBody > innerLeft + 2 && lastBody < innerRight - 2) boundedBodyRows++;
    }
  }

  const coreColors = new Set([
    schemeColorKey(colorScheme, 1),
    schemeColorKey(colorScheme, 4),
  ]);
  let corePixels = 0;
  let channelPixels = 0;
  for (let y = 0; y < rendered.height; y++) {
    for (let x = innerLeft; x <= innerRight; x++) {
      channelPixels++;
      const current = colorKey(rendered.data, (y * rendered.width + x) * 4);
      if (coreColors.has(current)) corePixels++;
    }
  }

  const medianCellFootprint = median(bodyRuns);
  const medianSeparatrix = median(separatrixRuns);
  return {
    visibleCellCount: bodyRuns.length,
    medianCellFootprint,
    medianSeparatrix,
    densityPerKpx: 1000 / (medianCellFootprint + medianSeparatrix),
    boundedBodyRowFraction: boundedBodyRows / Math.max(1, bodyRows),
    meanHorizontalTransitions: transitions / Math.ceil(rendered.height / rowStep),
    localizedCorePixelFraction: corePixels / channelPixels,
  };
}

function transitionCount(
  rendered: Rendered,
  axis: 'horizontal' | 'vertical',
  positions: number[],
): number {
  let total = 0;
  for (const position of positions) {
    if (axis === 'horizontal') {
      const y = Math.max(0, Math.min(rendered.height - 1, Math.round(position)));
      let previous = colorKey(rendered.data, (y * rendered.width) * 4);
      for (let x = 1; x < rendered.width; x++) {
        const current = colorKey(rendered.data, (y * rendered.width + x) * 4);
        if (current !== previous) total++;
        previous = current;
      }
    } else {
      const x = Math.max(0, Math.min(rendered.width - 1, Math.round(position)));
      let previous = colorKey(rendered.data, x * 4);
      for (let y = 1; y < rendered.height; y++) {
        const current = colorKey(rendered.data, (y * rendered.width + x) * 4);
        if (current !== previous) total++;
        previous = current;
      }
    }
  }
  return total;
}

function kelvinSeparatrixAt(
  fragX: number,
  fragY: number,
  width: number,
  height: number,
  params: Record<string, number>,
): boolean {
  const billowScale = params.billowScale! * params.granularity!;
  const shearStrength = params.shearStrength!;
  const curlTightness = params.curlTightness!;
  const phaseTurns = params.flowPhase! / TWO_PI
    - Math.floor(params.flowPhase! / TWO_PI);
  const minDim = Math.max(1, Math.min(width, height));
  const domainX = ((fragX - width * 0.5) / minDim) * billowScale + phaseTurns;
  const domainY = ((fragY - height * 0.5) / minDim) * billowScale;
  const localX = domainX - Math.floor(domainX) - 0.5;
  const verticalRadius = 0.54 + curlTightness * 0.13;
  const radiusSquared = (localX / 0.5) ** 2 + (domainY / verticalRadius) ** 2;
  const envelope = Math.exp(-radiusSquared * (1.05 + 1.65 * curlTightness));
  const twist = TWO_PI * 0.62 * shearStrength * curlTightness * envelope;
  const sourceY = -localX * Math.sin(twist) + domainY * Math.cos(twist)
    + 0.1 * shearStrength * Math.sin(TWO_PI * domainX)
      * Math.exp(-domainY * domainY * 1.8);
  return Math.abs(sourceY) < 0.038;
}

function getDef(pattern: PatternGenerator, key: string): ParamDef {
  const def = pattern.paramDefs?.find((candidate) => candidate.key === key);
  expect(def, `${pattern.name}.${key}`).toBeDefined();
  return def!;
}

function expectCausal(
  pattern: PatternGenerator,
  key: string,
  changedValue: number,
  width = 80,
  height = 64,
): void {
  const base = FROZEN_PARAMS[pattern.name];
  const changed = { ...base, [key]: changedValue };
  expect(digest(render(pattern, changed, width, height)), `${pattern.name}.${key}`).not.toBe(
    digest(render(pattern, base, width, height)),
  );
}

function allUniformValuesAreFinite(uniforms: Record<string, number | number[]>): boolean {
  return Object.values(uniforms).every((value) =>
    Array.isArray(value) ? value.every(Number.isFinite) : Number.isFinite(value),
  );
}

describe('shader-inspired40-b03 direct contract (#4978)', () => {
  it('exports exactly the four owned patterns in issue order and classifies their kinds/schemes', () => {
    expect(shaderInspired40B03).toEqual([
      rayleighBenardCellMap,
      taylorCouetteVortexSection,
      kelvinHelmholtzBillowTrain,
      lagrangianDyeFold,
    ]);
    expect(shaderInspired40B03.map((pattern) => pattern.name)).toEqual([
      'rayleigh-benard-cell-map',
      'taylor-couette-vortex-section',
      'kelvin-helmholtz-billow-train',
      'lagrangian-dye-fold',
    ]);

    for (const pattern of [rayleighBenardCellMap, taylorCouetteVortexSection]) {
      expect(pattern.animatable).toBeUndefined();
      expect(pattern.gpu).toBeUndefined();
      expect(pattern.schemeMode ?? 'indexed').toBe('indexed');
    }
    for (const pattern of [kelvinHelmholtzBillowTrain, lagrangianDyeFold]) {
      expect(pattern.schemeMode).toBe('cyclic');
      expect(pattern.animatable).toEqual({
        defaultDurationMs: 4000,
        defaultFps: 30,
        loopable: true,
      });
      expect(pattern.gpu?.programName).toBe(pattern.name);
      expect(pattern.perfScore).toBeDefined();
    }
  });

  it('freezes the descriptor defaults, hex select, granularity shape, and phase carriers', () => {
    for (const pattern of shaderInspired40B03) {
      const frozen = FROZEN_PARAMS[pattern.name];
      for (const [key, value] of Object.entries(frozen)) {
        expect(getDef(pattern, key).defaultValue, `${pattern.name}.${key}`).toBe(value);
      }
      const granularity = getDef(pattern, 'granularity');
      expect(granularity).toMatchObject({
        type: 'slider',
        min: 0.2,
        max: 5,
        step: 0.05,
        defaultValue: 1,
        granularity: true,
      });
    }

    expect(getDef(rayleighBenardCellMap, 'rollBias')).toMatchObject({
      type: 'select',
      defaultValue: 1,
      options: [
        { value: 0, label: 'Rolls' },
        { value: 1, label: 'Hex' },
      ],
    });

    for (const [pattern, phaseKey] of [
      [kelvinHelmholtzBillowTrain, 'flowPhase'],
      [lagrangianDyeFold, 'foldPhase'],
    ] as const) {
      expect(getDef(pattern, phaseKey)).toMatchObject({
        type: 'slider',
        min: -CARRIER_LIMIT,
        max: CARRIER_LIMIT,
        step: 0.001,
        defaultValue: 0,
      });
      const modulation = pattern.defaultModulations?.[phaseKey];
      expect(modulation?.paramKey).toBe(phaseKey);
      expect(modulation?.enabled).toBe(true);
      expect(modulation?.sources).toEqual([
        { kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 },
      ]);
      expect(modulation?.depths[0]).toBeCloseTo(Math.PI, 12);
    }
  });

  it('renders deterministic, nonempty CPU fallbacks at 64x64 and wide aspect', () => {
    for (const pattern of shaderInspired40B03) {
      expect(typeof pattern.generate).toBe('function');
      for (const [width, height] of [[64, 64], [144, 64]] as const) {
        const first = render(pattern, FROZEN_PARAMS[pattern.name], width, height, 71);
        const second = render(pattern, FROZEN_PARAMS[pattern.name], width, height, 71);
        expect(digest(first), `${pattern.name} ${width}x${height} deterministic`).toBe(digest(second));
        expect(uniqueColors(first).size, `${pattern.name} ${width}x${height} nonempty`).toBeGreaterThan(1);
      }
    }
  });

  it('samples Kelvin hard buckets at the pixel centers supplied by patternFragCoord', async () => {
    const width = 80;
    const height = 56;
    const params = {
      billowScale: 7.5,
      shearStrength: 1.35,
      curlTightness: 0.75,
      flowPhase: 0.37,
      granularity: 1.2,
    };
    const rendered = render(
      kelvinHelmholtzBillowTrain,
      params,
      width,
      height,
      71,
      MIN_SCHEME,
    );
    const background = schemeColorKey(MIN_SCHEME, 0);
    let centeredMismatches = 0;
    let cornerDisagreements = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const centered = kelvinSeparatrixAt(x + 0.5, y + 0.5, width, height, params);
        const corner = kelvinSeparatrixAt(x, y, width, height, params);
        const actual = colorKey(rendered.data, (y * width + x) * 4) === background;
        if (actual !== centered) centeredMismatches++;
        if (centered !== corner) cornerDisagreements++;
      }
    }
    expect(centeredMismatches).toBe(0);
    expect(cornerDisagreements).toBeGreaterThan(10);

    const source = await kelvinHelmholtzBillowTrain.gpu!.loadFragSource();
    expect(source).toContain('vec2 fragCoord = patternFragCoord();');
    expect(source).toContain('(logicalFragCoord.x - center.x) / minDim');
    expect(source).toContain('(logicalFragCoord.y - center.y) / minDim');
  });

  it('supports the minimum two-color palette without invented colors', () => {
    const allowed = new Set(['16,32,48,255', '240,224,192,255']);
    for (const pattern of shaderInspired40B03) {
      const colors = uniqueColors(
        render(pattern, FROZEN_PARAMS[pattern.name], 64, 64, 89, MIN_SCHEME),
      );
      expect(colors, pattern.name).toEqual(allowed);
    }
  });

  it('makes every frozen structural control causally visible', () => {
    expectCausal(rayleighBenardCellMap, 'cellScale', 4);
    expectCausal(rayleighBenardCellMap, 'rollBias', 0);
    expectCausal(rayleighBenardCellMap, 'boundaryWidth', 0.3);
    expectCausal(rayleighBenardCellMap, 'relief', 0);

    expectCausal(taylorCouetteVortexSection, 'bandCount', 6);
    expectCausal(taylorCouetteVortexSection, 'vortexAspect', 0.3);
    expectCausal(taylorCouetteVortexSection, 'wallGap', 0.26);
    expectCausal(taylorCouetteVortexSection, 'sectionSkew', -0.35);

    expectCausal(kelvinHelmholtzBillowTrain, 'billowScale', 3);
    expectCausal(kelvinHelmholtzBillowTrain, 'shearStrength', 0.35);
    expectCausal(kelvinHelmholtzBillowTrain, 'curlTightness', 0.25);

    expectCausal(lagrangianDyeFold, 'stripeDensity', 16);
    expectCausal(lagrangianDyeFold, 'foldStrength', 0.2);
    expectCausal(lagrangianDyeFold, 'foldCount', 2);
  });

  it('uses higher granularity as higher density / reduced pitch in all four concepts', () => {
    const rayleighLow = render(rayleighBenardCellMap, {
      ...FROZEN_PARAMS['rayleigh-benard-cell-map'], granularity: 0.5,
    }, 128, 80);
    const rayleighHigh = render(rayleighBenardCellMap, {
      ...FROZEN_PARAMS['rayleigh-benard-cell-map'], granularity: 1.8,
    }, 128, 80);
    expect(transitionCount(rayleighHigh, 'horizontal', [20, 40, 60])).toBeGreaterThan(
      transitionCount(rayleighLow, 'horizontal', [20, 40, 60]),
    );

    const taylorLow = render(taylorCouetteVortexSection, {
      ...FROZEN_PARAMS['taylor-couette-vortex-section'], sectionSkew: 0, granularity: 0.5,
    }, 96, 96);
    const taylorHigh = render(taylorCouetteVortexSection, {
      ...FROZEN_PARAMS['taylor-couette-vortex-section'], sectionSkew: 0, granularity: 1.8,
    }, 96, 96);
    expect(transitionCount(taylorHigh, 'vertical', [48])).toBeGreaterThan(
      transitionCount(taylorLow, 'vertical', [48]),
    );

    const billowLow = render(kelvinHelmholtzBillowTrain, {
      ...FROZEN_PARAMS['kelvin-helmholtz-billow-train'], granularity: 0.5,
    }, 144, 80);
    const billowHigh = render(kelvinHelmholtzBillowTrain, {
      ...FROZEN_PARAMS['kelvin-helmholtz-billow-train'], granularity: 1.8,
    }, 144, 80);
    // Sample close to the shared interface. Farther rows legitimately leave
    // the localized billow envelope sooner as density grows.
    expect(transitionCount(billowHigh, 'horizontal', [39, 40, 41])).toBeGreaterThan(
      transitionCount(billowLow, 'horizontal', [39, 40, 41]),
    );

    const dyeLow = render(lagrangianDyeFold, {
      ...FROZEN_PARAMS['lagrangian-dye-fold'], foldStrength: 0, granularity: 0.5,
    }, 80, 96);
    const dyeHigh = render(lagrangianDyeFold, {
      ...FROZEN_PARAMS['lagrangian-dye-fold'], foldStrength: 0, granularity: 1.8,
    }, 80, 96);
    expect(transitionCount(dyeHigh, 'vertical', [20, 40, 60])).toBeGreaterThan(
      transitionCount(dyeLow, 'vertical', [20, 40, 60]),
    );
  });

  it('keeps Couette rolls closed and legible across the exact focused #4987 matrix', () => {
    const states = [
      ['default', FROZEN_PARAMS['taylor-couette-vortex-section']],
      ['nondefault', TAYLOR_NONDEFAULT_PARAMS],
    ] as const;
    const schemes = [
      ['representative', AUDIT_REPRESENTATIVE_SCHEME],
      ['exactlyTwoForeground', AUDIT_TWO_FOREGROUND_SCHEME],
    ] as const;
    const density = new Map<string, number>();
    const coreDetail = new Map<string, number>();
    let cases = 0;

    for (const [width, height] of [[600, 600], [960, 540]] as const) {
      for (const [state, frozen] of states) {
        for (const [paletteKey, colorScheme] of schemes) {
          for (const granularity of [1, 3] as const) {
            const params = { ...frozen, granularity };
            const label = `${width}x${height} ${state} ${paletteKey} g${granularity}`;
            const first = render(
              taylorCouetteVortexSection,
              params,
              width,
              height,
              42,
              colorScheme,
            );
            const second = render(
              taylorCouetteVortexSection,
              params,
              width,
              height,
              42,
              colorScheme,
            );
            const topology = couetteCellTopology(first, params, colorScheme);

            expect(digest(first), `${label} deterministic`).toBe(digest(second));
            expect(uniqueColors(first).size, `${label} palette zones`).toBeGreaterThanOrEqual(3);
            expect(topology.visibleCellCount, `${label} independent rolls`).toBeGreaterThanOrEqual(8);
            expect(topology.medianCellFootprint, `${label} native footprint`).toBeGreaterThanOrEqual(24);
            expect(topology.medianSeparatrix, `${label} visible separatrix`).toBeGreaterThanOrEqual(5);
            expect(topology.boundedBodyRowFraction, `${label} closed wall footprint`).toBeGreaterThan(0.95);
            expect(topology.meanHorizontalTransitions, `${label} nested zones`).toBeGreaterThanOrEqual(5);

            const group = `${width}x${height}|${state}|${paletteKey}`;
            density.set(`${group}|g${granularity}`, topology.densityPerKpx);
            if (paletteKey === 'representative') {
              coreDetail.set(`${group}|g${granularity}`, topology.localizedCorePixelFraction);
            }
            cases++;
          }
        }
      }
    }

    expect(cases).toBe(16);
    for (const group of new Set([...density.keys()].map((key) => key.replace(/\|g[13]$/, '')))) {
      expect(density.get(`${group}|g3`), `${group} granularity density`).toBeGreaterThan(
        density.get(`${group}|g1`)!,
      );
    }
    for (const group of new Set([...coreDetail.keys()].map((key) => key.replace(/\|g[13]$/, '')))) {
      expect(coreDetail.get(`${group}|g3`), `${group} granularity detail`).toBeGreaterThan(
        coreDetail.get(`${group}|g1`)!,
      );
    }
  });

  it('loads both shaders lazily and satisfies transform, host-motion, gate, and finite-uniform contracts', async () => {
    for (const [pattern, phaseKey, uniformKey] of [
      [kelvinHelmholtzBillowTrain, 'flowPhase', 'u_flowPhase'],
      [lagrangianDyeFold, 'foldPhase', 'u_foldPhase'],
    ] as const) {
      expect(pattern.gpu).toBeDefined();
      const source = await pattern.gpu!.loadFragSource();
      expect(source).toContain('patternFragCoord()');
      expect(source).toContain(`uniform float ${uniformKey};`);
      expect(source).not.toContain('u_timeSec');
      expect(source).toContain('u_modActive == 0.0');
      expect(source).toContain(pattern === kelvinHelmholtzBillowTrain
        ? 'fract(u_flowPhase / KH_TWO_PI)'
        : 'fract(u_foldPhase / LDF_TWO_PI)');

      const uniforms = pattern.gpu!.buildUniforms!({
        width: 80,
        height: 64,
        rand: createRandom(3),
        colorScheme: FULL_SCHEME,
        params: FROZEN_PARAMS[pattern.name],
      });
      expect(allUniformValuesAreFinite(uniforms), `${pattern.name} finite uniforms`).toBe(true);
      expect(uniforms[uniformKey]).toBe(FROZEN_PARAMS[pattern.name][phaseKey]);
      expect(uniforms.u_oversampleScale).toBe(1);
      expect(Object.keys(uniforms)).toHaveLength(5);
    }
  });

  it('moves both animated CPU fallbacks and closes exactly at the declared carrier endpoints', () => {
    for (const [pattern, phaseKey] of [
      [kelvinHelmholtzBillowTrain, 'flowPhase'],
      [lagrangianDyeFold, 'foldPhase'],
    ] as const) {
      const base = FROZEN_PARAMS[pattern.name];
      const still = render(pattern, base, 96, 72, 113);
      const moving = render(pattern, { ...base, [phaseKey]: CARRIER_LIMIT * 0.25 }, 96, 72, 113);
      expect(digest(moving), `${pattern.name} motion`).not.toBe(digest(still));

      const loopStart = render(pattern, { ...base, [phaseKey]: -CARRIER_LIMIT }, 96, 72, 113);
      const loopEnd = render(pattern, { ...base, [phaseKey]: CARRIER_LIMIT }, 96, 72, 113);
      expect(digest(loopEnd), `${pattern.name} loop closure`).toBe(digest(loopStart));
    }
  });

  it('keeps the Bénard field volumetric and the Couette section bounded by rotating walls', () => {
    const benard = render(rayleighBenardCellMap, FROZEN_PARAMS['rayleigh-benard-cell-map'], 96, 72, 131);
    const counts = [...uniqueColors(benard)].map((color) => {
      let count = 0;
      for (let i = 0; i < benard.data.length; i += 4) {
        if (colorKey(benard.data, i) === color) count++;
      }
      return count;
    });
    expect(counts.length).toBeGreaterThanOrEqual(6);
    expect(Math.max(...counts) / (benard.width * benard.height)).toBeLessThan(0.72);

    const couette = render(taylorCouetteVortexSection, {
      ...FROZEN_PARAMS['taylor-couette-vortex-section'], sectionSkew: 0,
    }, 100, 80, 131);
    const wallX = Math.round(couette.width * 0.16);
    const wallColors = new Set<string>();
    for (let y = 0; y < couette.height; y++) {
      wallColors.add(colorKey(couette.data, (y * couette.width + wallX) * 4));
    }
    expect(wallColors.size).toBe(2);
    expect(rowColors(couette, couette.height * 0.5).size).toBeGreaterThanOrEqual(5);
  });

  it('rejects stochastic smoke/marble readings in the GPU sources and preserves folded lamellae', async () => {
    const billowSource = await kelvinHelmholtzBillowTrain.gpu!.loadFragSource();
    const dyeSource = await lagrangianDyeFold.gpu!.loadFragSource();
    const stochasticCall = /\b(?:fbm|noise2d|valueNoise|simplexNoise2D)\s*\(/;
    expect(billowSource).not.toMatch(stochasticCall);
    expect(dyeSource).not.toMatch(stochasticCall);
    expect(billowSource).toContain('vortex rotations');
    expect(dyeSource).toContain('determinant one');
    expect(dyeSource).toContain('for (int fold = 0; fold < LDF_MAX_FOLDS; fold++)');

    const folded = render(lagrangianDyeFold, FROZEN_PARAMS['lagrangian-dye-fold'], 112, 72, 149);
    const straight = render(lagrangianDyeFold, {
      ...FROZEN_PARAMS['lagrangian-dye-fold'], foldStrength: 0,
    }, 112, 72, 149);
    const foldedRowMax = Math.max(...Array.from({ length: folded.height }, (_, y) => rowColors(folded, y).size));
    const straightRowMax = Math.max(...Array.from({ length: straight.height }, (_, y) => rowColors(straight, y).size));
    expect(foldedRowMax).toBeGreaterThan(3);
    expect(straightRowMax).toBe(1);
  });

  it('is structurally distinct from every named live comparator', () => {
    const comparisons: Array<[PatternGenerator, PatternGenerator[]]> = [
      [rayleighBenardCellMap, [chladniPlate, honeycombCells]],
      [taylorCouetteVortexSection, [curlNoiseEddy, phaseDiagramRegions]],
      [kelvinHelmholtzBillowTrain, [smokeWispBillow, turbulenceSmoke]],
      [lagrangianDyeFold, [domainWarp, marbledInkFoundation]],
    ];

    for (const [original, comparators] of comparisons) {
      const originalDigest = digest(render(original, FROZEN_PARAMS[original.name], 80, 64, 173));
      for (const comparator of comparators) {
        expect(
          originalDigest,
          `${original.name} must not collapse to ${comparator.name}`,
        ).not.toBe(digest(render(comparator, undefined, 80, 64, 173)));
      }
    }
  });
});
