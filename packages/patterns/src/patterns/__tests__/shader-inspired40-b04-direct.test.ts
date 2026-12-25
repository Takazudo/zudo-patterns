import { createHash } from 'node:crypto';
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
import { chipDieMap } from '../chip-die-map.js';
import { contourHeatmap } from '../contour-heatmap.js';
import { coreMemoryPlane } from '../core-memory-plane.js';
import { domainWarpField } from '../domain-warp-field.js';
import {
  electrostaticEquipotentialDrift,
  resolveElectrostaticLayoutSalt,
  resolveEquipotentialGuideAmount,
  resolveEquipotentialGuideGain,
} from '../electrostatic-equipotential-drift.js';
import { fieldLines } from '../field-lines.js';
import { hallEffectCurrentMap } from '../hall-effect-current-map.js';
import { lissajousPhaseDrift } from '../lissajous-phase-drift.js';
import {
  magneticDomainWallCreep,
  resolveMagneticDrive,
  resolveMagneticField,
  resolveMagneticLayoutSalt,
} from '../magnetic-domain-wall-creep.js';
import { polarimetricStressField } from '../polarimetric-stress-field.js';
import { polarizationEllipseTiles } from '../polarization-ellipse-tiles.js';
import { shaderInspired40B04 } from '../registry/shader-inspired40-b04.js';

const CARRIER_LIMIT = 6.2832;
const TWO_PI = Math.PI * 2;
const EXACT_CARRIER_LIMIT = TWO_PI;

const FULL_SCHEME: ColorScheme = {
  id: 'builtin:shader-inspired40-b04-full',
  name: 'Shader Inspired 40 b04 Full',
  palette: [
    '#101722',
    '#31506f',
    '#2d7b82',
    '#56a36c',
    '#c5ba50',
    '#de8249',
    '#b95268',
    '#f4e8c1',
  ],
};

const TWO_FOREGROUND_SCHEME: ColorScheme = {
  id: 'builtin:shader-inspired40-b04-two-foregrounds',
  name: 'Shader Inspired 40 b04 Two Foregrounds',
  palette: ['#101722', '#f0b64d', '#4bc1ca'],
};

const ONE_FOREGROUND_SCHEME: ColorScheme = {
  id: 'builtin:shader-inspired40-b04-one-foreground',
  name: 'Shader Inspired 40 b04 One Foreground',
  palette: ['#101722', '#efd58b'],
};

const PATTERNS = [
  hallEffectCurrentMap,
  polarizationEllipseTiles,
  electrostaticEquipotentialDrift,
  magneticDomainWallCreep,
] as const;

const FROZEN_PARAMS: Record<string, Record<string, number>> = {
  'hall-effect-current-map': {
    contactCount: 6,
    fieldStrength: 1.3,
    streamlineCount: 22,
    hallBias: 0.7,
    granularity: 1,
  },
  'polarization-ellipse-tiles': {
    tileScale: 9,
    eccentricityRange: 0.75,
    angleTwist: 1.2,
    strokeWidth: 1.5,
    granularity: 1,
  },
  'electrostatic-equipotential-drift': {
    chargeCount: 5,
    contourLevels: 14,
    chargeOrbit: 0.55,
    orbitPhase: 0,
    granularity: 1,
  },
  'magnetic-domain-wall-creep': {
    domainScale: 12,
    wallRoughness: 0.7,
    fieldBias: 0.6,
    fieldPhase: 0,
    granularity: 1,
  },
};

const POLARIZATION_AUDIT_NONDEFAULT = {
  tileScale: 15,
  eccentricityRange: 0.25,
  angleTwist: 0.6,
  strokeWidth: 3.1,
  granularity: 1.45,
} as const;

const ELECTROSTATIC_AUDIT_NONDEFAULT = {
  chargeCount: 4,
  contourLevels: 20,
  chargeOrbit: 0.25,
  orbitPhase: 1.5708,
  granularity: 1.45,
} as const;

const MAGNETIC_AUDIT_NONDEFAULT = {
  domainScale: 19,
  wallRoughness: 0.35,
  fieldBias: 0.25,
  fieldPhase: 1.5708,
  granularity: 1.45,
} as const;

interface Rendered {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

interface EllipseSample {
  readonly radiusX: number;
  readonly radiusY: number;
  readonly rotation: number;
  readonly lineWidth: number;
}

function render(
  pattern: PatternGenerator,
  params: Record<string, number> | null | undefined = FROZEN_PARAMS[pattern.name],
  width = 64,
  height = 64,
  seed = 4979,
  colorScheme = FULL_SCHEME,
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

function materialDelta(left: Rendered, right: Rendered): {
  materialFraction: number;
  meanAbsoluteRgb: number;
} {
  expect(right.width).toBe(left.width);
  expect(right.height).toBe(left.height);
  let material = 0;
  let absolute = 0;
  const pixels = left.width * left.height;
  for (let index = 0; index < left.data.length; index += 4) {
    const red = Math.abs(left.data[index] - right.data[index]);
    const green = Math.abs(left.data[index + 1] - right.data[index + 1]);
    const blue = Math.abs(left.data[index + 2] - right.data[index + 2]);
    if (Math.max(red, green, blue) >= 8) material++;
    absolute += red + green + blue;
  }
  return {
    materialFraction: material / pixels,
    meanAbsoluteRgb: absolute / (pixels * 3),
  };
}

function polarizationEllipseSamples(
  params: Record<string, number>,
  width = 600,
  height = 600,
  seed = 42,
): EllipseSample[] {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const samples: EllipseSample[] = [];
  const ellipse = ctx.ellipse.bind(ctx);
  ctx.ellipse = ((
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void => {
    samples.push({ radiusX, radiusY, rotation, lineWidth: ctx.lineWidth });
    ellipse(x, y, radiusX, radiusY, rotation, startAngle, endAngle, counterclockwise);
  }) as typeof ctx.ellipse;
  polarizationEllipseTiles.generate(ctx as unknown as CanvasRenderingContext2D, {
    width,
    height,
    rand: createRandom(seed),
    colorScheme: FULL_SCHEME,
    params: { ...params },
  });
  return samples;
}

function centerCrop(rendered: Rendered, cropSize: number): Rendered {
  const offsetX = Math.floor((rendered.width - cropSize) / 2);
  const offsetY = Math.floor((rendered.height - cropSize) / 2);
  const data = new Uint8ClampedArray(cropSize * cropSize * 4);
  for (let y = 0; y < cropSize; y++) {
    const sourceStart = ((offsetY + y) * rendered.width + offsetX) * 4;
    const targetStart = y * cropSize * 4;
    data.set(
      rendered.data.subarray(sourceStart, sourceStart + cropSize * 4),
      targetStart,
    );
  }
  return { width: cropSize, height: cropSize, data };
}

function colorKey(data: Uint8ClampedArray, index: number): string {
  return `${data[index]},${data[index + 1]},${data[index + 2]},${data[index + 3]}`;
}

function pixelColor(rendered: Rendered, x: number, y: number): string {
  const xx = Math.max(0, Math.min(rendered.width - 1, Math.round(x)));
  const yy = Math.max(0, Math.min(rendered.height - 1, Math.round(y)));
  return colorKey(rendered.data, (yy * rendered.width + xx) * 4);
}

function uniqueColors(rendered: Rendered): Set<string> {
  const colors = new Set<string>();
  for (let index = 0; index < rendered.data.length; index += 4) {
    colors.add(colorKey(rendered.data, index));
  }
  return colors;
}

function colorComponentCount(rendered: Rendered, target: string): number {
  const matches = new Uint8Array(rendered.width * rendered.height);
  for (let y = 0; y < rendered.height; y++) {
    for (let x = 0; x < rendered.width; x++) {
      if (pixelColor(rendered, x, y) === target) matches[y * rendered.width + x] = 1;
    }
  }

  let components = 0;
  const stack: number[] = [];
  for (let start = 0; start < matches.length; start++) {
    if (matches[start] === 0) continue;
    components++;
    matches[start] = 0;
    stack.push(start);
    while (stack.length > 0) {
      const index = stack.pop()!;
      const x = index % rendered.width;
      const y = Math.floor(index / rendered.width);
      const neighbors = [
        x > 0 ? index - 1 : -1,
        x + 1 < rendered.width ? index + 1 : -1,
        y > 0 ? index - rendered.width : -1,
        y + 1 < rendered.height ? index + rendered.width : -1,
      ];
      for (const neighbor of neighbors) {
        if (neighbor >= 0 && matches[neighbor] !== 0) {
          matches[neighbor] = 0;
          stack.push(neighbor);
        }
      }
    }
  }
  return components;
}

function rgbKey(hex: string): string {
  const value = hex.slice(1);
  const r = Number.parseInt(value.slice(0, 2), 16);
  const g = Number.parseInt(value.slice(2, 4), 16);
  const b = Number.parseInt(value.slice(4, 6), 16);
  return `${r},${g},${b},255`;
}

function edgeEnergy(rendered: Rendered): number {
  const luminance = (x: number, y: number): number => {
    const index = (y * rendered.width + x) * 4;
    return rendered.data[index] * 0.299
      + rendered.data[index + 1] * 0.587
      + rendered.data[index + 2] * 0.114;
  };
  let energy = 0;
  for (let y = 1; y < rendered.height; y++) {
    for (let x = 1; x < rendered.width; x++) {
      const current = luminance(x, y);
      energy += Math.abs(current - luminance(x - 1, y));
      energy += Math.abs(current - luminance(x, y - 1));
    }
  }
  return energy;
}

function relativeStructureError(reference: Rendered, candidate: Rendered, lag: number): number {
  if (reference.width !== candidate.width || reference.height !== candidate.height) {
    throw new Error('relativeStructureError requires equal-sized images');
  }
  let error = 0;
  let referenceStructure = 0;
  const accumulate = (
    referenceFirst: number,
    referenceSecond: number,
    candidateFirst: number,
    candidateSecond: number,
  ): void => {
    for (let channel = 0; channel < 3; channel++) {
      const referenceDelta = Math.abs(
        reference.data[referenceFirst + channel] - reference.data[referenceSecond + channel],
      );
      const candidateDelta = Math.abs(
        candidate.data[candidateFirst + channel] - candidate.data[candidateSecond + channel],
      );
      error += Math.abs(candidateDelta - referenceDelta);
      referenceStructure += referenceDelta;
    }
  };

  for (let y = 0; y < reference.height; y++) {
    for (let x = 0; x < reference.width; x++) {
      const index = (y * reference.width + x) * 4;
      if (x + lag < reference.width) {
        accumulate(index, index + lag * 4, index, index + lag * 4);
      }
      if (y + lag < reference.height) {
        accumulate(
          index,
          index + lag * reference.width * 4,
          index,
          index + lag * candidate.width * 4,
        );
      }
    }
  }
  return error / Math.max(1, referenceStructure);
}

function verticalTransitionCount(rendered: Rendered, x: number): number {
  const xx = Math.max(0, Math.min(rendered.width - 1, Math.round(x)));
  let transitions = 0;
  let previous = pixelColor(rendered, xx, 0);
  for (let y = 1; y < rendered.height; y++) {
    const current = pixelColor(rendered, xx, y);
    if (current !== previous) transitions++;
    previous = current;
  }
  return transitions;
}

function transitionBounds(rendered: Rendered): { width: number; height: number } {
  let minX = rendered.width;
  let maxX = -1;
  let minY = rendered.height;
  let maxY = -1;
  for (let y = 1; y < rendered.height - 1; y++) {
    for (let x = 1; x < rendered.width - 1; x++) {
      const current = pixelColor(rendered, x, y);
      if (current === pixelColor(rendered, x - 1, y)
        && current === pixelColor(rendered, x + 1, y)
        && current === pixelColor(rendered, x, y - 1)
        && current === pixelColor(rendered, x, y + 1)) continue;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  return {
    width: maxX >= minX ? maxX - minX + 1 : 0,
    height: maxY >= minY ? maxY - minY + 1 : 0,
  };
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
  baseOverrides: Record<string, number> = {},
  width = 88,
  height = 68,
): void {
  const baselineParams = { ...FROZEN_PARAMS[pattern.name], ...baseOverrides };
  const changedParams = { ...baselineParams, [key]: changedValue };
  expect(
    digest(render(pattern, changedParams, width, height, 131)),
    `${pattern.name}.${key}`,
  ).not.toBe(digest(render(pattern, baselineParams, width, height, 131)));
}

function stripGlslComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

function gpuOptions(pattern: PatternGenerator, params = FROZEN_PARAMS[pattern.name]): PatternOptions {
  return {
    width: 128,
    height: 80,
    rand: createRandom(4979),
    colorScheme: FULL_SCHEME,
    params,
  };
}

function allUniformValuesAreFinite(uniforms: Record<string, number | number[]>): boolean {
  return Object.values(uniforms).every((value) =>
    Array.isArray(value) ? value.length > 0 && value.every(Number.isFinite) : Number.isFinite(value),
  );
}

function wallMeanXs(rendered: Rendered): number[] {
  const wallColor = rgbKey(FULL_SCHEME.palette[7]);
  const means: number[] = [];
  for (let y = 0; y < rendered.height; y++) {
    const xs: number[] = [];
    for (let x = 0; x < rendered.width; x++) {
      if (pixelColor(rendered, x, y) === wallColor) xs.push(x);
    }
    if (xs.length > 0) means.push(xs.reduce((sum, x) => sum + x, 0) / xs.length);
  }
  return means;
}

describe('shader-inspired40-b04 direct contract (#4979)', () => {
  it('exports exactly the four owned patterns in issue order and declares exact kinds/schemes', () => {
    expect(shaderInspired40B04).toEqual(PATTERNS);
    expect(PATTERNS.map((pattern) => pattern.name)).toEqual([
      'hall-effect-current-map',
      'polarization-ellipse-tiles',
      'electrostatic-equipotential-drift',
      'magnetic-domain-wall-creep',
    ]);

    expect(PATTERNS.map((pattern) => ({
      name: pattern.name,
      kind: pattern.animatable || pattern.gpu ? 'animated' : 'static',
      schemeMode: pattern.schemeMode,
    }))).toEqual([
      { name: 'hall-effect-current-map', kind: 'static', schemeMode: 'indexed' },
      { name: 'polarization-ellipse-tiles', kind: 'static', schemeMode: 'cyclic' },
      { name: 'electrostatic-equipotential-drift', kind: 'animated', schemeMode: 'indexed' },
      { name: 'magnetic-domain-wall-creep', kind: 'animated', schemeMode: 'indexed' },
    ]);

    for (const pattern of [electrostaticEquipotentialDrift, magneticDomainWallCreep]) {
      expect(pattern.animatable).toEqual({
        defaultDurationMs: 4000,
        defaultFps: 30,
        loopable: true,
      });
      expect(pattern.gpu?.programName).toBe(pattern.name);
      expect(pattern.perfScore?.tier).toBe('low');
    }
  });

  it('freezes every descriptor default and the canonical density control', () => {
    for (const pattern of PATTERNS) {
      const actual = Object.fromEntries(
        (pattern.paramDefs ?? []).map((def) => [def.key, def.defaultValue]),
      );
      expect(actual, pattern.name).toEqual(FROZEN_PARAMS[pattern.name]);
      expect(getDef(pattern, 'granularity')).toMatchObject({
        type: 'slider',
        min: 0.2,
        max: 5,
        step: 0.05,
        defaultValue: 1,
        granularity: true,
      });
      expect(pattern.description).toBe(pattern.description.trim());
      expect(pattern.description.length).toBeGreaterThan(60);
    }
  });

  it('uses exact motion domains, waveforms, and requested modulation depths', () => {
    for (const [pattern, phaseKey, carrierLimit] of [
      [electrostaticEquipotentialDrift, 'orbitPhase', EXACT_CARRIER_LIMIT],
      [magneticDomainWallCreep, 'fieldPhase', CARRIER_LIMIT],
    ] as const) {
      expect(getDef(pattern, phaseKey)).toMatchObject({
        type: 'slider',
        min: -carrierLimit,
        max: carrierLimit,
        step: 0.001,
        defaultValue: 0,
      });
    }

    expect(electrostaticEquipotentialDrift.defaultModulations?.orbitPhase).toEqual({
      paramKey: 'orbitPhase',
      enabled: true,
      sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
      depths: [Math.PI],
    });
    expect(magneticDomainWallCreep.defaultModulations?.fieldPhase).toEqual({
      paramKey: 'fieldPhase',
      enabled: true,
      sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
      depths: [Math.PI],
    });
  });

  it('renders deterministic CPU output at 64x64 and wide aspect, including randomized direct paths', () => {
    for (const pattern of PATTERNS) {
      expect(typeof pattern.generate).toBe('function');
      for (const [width, height] of [[64, 64], [144, 64]] as const) {
        const first = render(pattern, FROZEN_PARAMS[pattern.name], width, height, 71);
        const second = render(pattern, FROZEN_PARAMS[pattern.name], width, height, 71);
        expect(digest(first), `${pattern.name} ${width}x${height}`).toBe(digest(second));
        expect(uniqueColors(first).size, `${pattern.name} ${width}x${height}`).toBeGreaterThan(1);
      }
      expect(digest(render(pattern, null, 72, 58, 83))).toBe(
        digest(render(pattern, null, 72, 58, 83)),
      );
    }
  });

  it('remains legible with representative, two-foreground, and one-foreground palettes', () => {
    for (const pattern of PATTERNS) {
      for (const scheme of [FULL_SCHEME, TWO_FOREGROUND_SCHEME, ONE_FOREGROUND_SCHEME]) {
        const rendered = render(pattern, FROZEN_PARAMS[pattern.name], 72, 64, 97, scheme);
        expect(uniqueColors(rendered).size, `${pattern.name}: ${scheme.name}`).toBeGreaterThan(1);
      }
    }
  });

  it('makes every frozen structural and motion control causally visible', () => {
    expectCausal(hallEffectCurrentMap, 'contactCount', 9);
    expectCausal(hallEffectCurrentMap, 'fieldStrength', 0.35);
    expectCausal(hallEffectCurrentMap, 'streamlineCount', 10);
    expectCausal(hallEffectCurrentMap, 'hallBias', -0.65);

    expectCausal(polarizationEllipseTiles, 'tileScale', POLARIZATION_AUDIT_NONDEFAULT.tileScale);
    expectCausal(
      polarizationEllipseTiles,
      'eccentricityRange',
      POLARIZATION_AUDIT_NONDEFAULT.eccentricityRange,
    );
    expectCausal(
      polarizationEllipseTiles,
      'angleTwist',
      POLARIZATION_AUDIT_NONDEFAULT.angleTwist,
    );
    expectCausal(
      polarizationEllipseTiles,
      'strokeWidth',
      POLARIZATION_AUDIT_NONDEFAULT.strokeWidth,
      {},
      600,
      600,
    );

    expectCausal(
      electrostaticEquipotentialDrift,
      'chargeCount',
      ELECTROSTATIC_AUDIT_NONDEFAULT.chargeCount,
    );
    expectCausal(
      electrostaticEquipotentialDrift,
      'contourLevels',
      ELECTROSTATIC_AUDIT_NONDEFAULT.contourLevels,
    );
    expectCausal(
      electrostaticEquipotentialDrift,
      'chargeOrbit',
      ELECTROSTATIC_AUDIT_NONDEFAULT.chargeOrbit,
    );
    expectCausal(
      electrostaticEquipotentialDrift,
      'orbitPhase',
      ELECTROSTATIC_AUDIT_NONDEFAULT.orbitPhase,
    );

    expectCausal(magneticDomainWallCreep, 'domainScale', 19);
    expectCausal(magneticDomainWallCreep, 'wallRoughness', 0.1);
    expectCausal(magneticDomainWallCreep, 'fieldBias', 0.15, { fieldPhase: Math.PI });
    expectCausal(magneticDomainWallCreep, 'fieldPhase', Math.PI);
  });

  it('uses higher granularity as higher canvas-relative density in all four concepts', () => {
    const hallSparse = render(hallEffectCurrentMap, {
      ...FROZEN_PARAMS[hallEffectCurrentMap.name],
      granularity: 0.55,
    }, 128, 88, 109);
    const hallDense = render(hallEffectCurrentMap, {
      ...FROZEN_PARAMS[hallEffectCurrentMap.name],
      granularity: 1.8,
    }, 128, 88, 109);
    expect(verticalTransitionCount(hallDense, 64)).toBeGreaterThan(
      verticalTransitionCount(hallSparse, 64),
    );

    const polarizationSparse = render(polarizationEllipseTiles, {
      ...FROZEN_PARAMS[polarizationEllipseTiles.name],
      granularity: 0.55,
    }, 128, 88, 109);
    const polarizationDense = render(polarizationEllipseTiles, {
      ...FROZEN_PARAMS[polarizationEllipseTiles.name],
      granularity: 1.8,
    }, 128, 88, 109);
    expect(edgeEnergy(polarizationDense)).toBeGreaterThan(edgeEnergy(polarizationSparse));

    const electroSparse = electrostaticEquipotentialDrift.gpu!.buildUniforms!(gpuOptions(
      electrostaticEquipotentialDrift,
      { ...FROZEN_PARAMS[electrostaticEquipotentialDrift.name], granularity: 0.55 },
    ));
    const electroDense = electrostaticEquipotentialDrift.gpu!.buildUniforms!(gpuOptions(
      electrostaticEquipotentialDrift,
      { ...FROZEN_PARAMS[electrostaticEquipotentialDrift.name], granularity: 1.8 },
    ));
    expect(electroDense.u_domainScale as number).toBeGreaterThan(
      electroSparse.u_domainScale as number,
    );
    expect(
      (electroDense.u_domainScale as number) / (electroSparse.u_domainScale as number),
    ).toBeCloseTo(1.8 / 0.55, 10);
    expect(electroDense.u_contourLevels).toBe(electroSparse.u_contourLevels);

    const magneticSparse = magneticDomainWallCreep.gpu!.buildUniforms!(gpuOptions(
      magneticDomainWallCreep,
      { ...FROZEN_PARAMS[magneticDomainWallCreep.name], granularity: 0.55 },
    ));
    const magneticDense = magneticDomainWallCreep.gpu!.buildUniforms!(gpuOptions(
      magneticDomainWallCreep,
      { ...FROZEN_PARAMS[magneticDomainWallCreep.name], granularity: 1.8 },
    ));
    expect(magneticDense.u_domainScale as number).toBeGreaterThan(
      magneticSparse.u_domainScale as number,
    );
    expect(
      (magneticDense.u_domainScale as number) / (magneticSparse.u_domainScale as number),
    ).toBeCloseTo(1.8 / 0.55, 10);
  });

  it('preserves the exact MUL-scaled electrostatic center crop beneath its outer guide', () => {
    const base = FROZEN_PARAMS[electrostaticEquipotentialDrift.name];
    const direct = render(electrostaticEquipotentialDrift, base, 400, 400, 211);
    const mul = centerCrop(render(electrostaticEquipotentialDrift, {
      ...base,
      granularity: 3,
    }, 1200, 1200, 211), 400);
    const none = centerCrop(render(electrostaticEquipotentialDrift, {
      ...base,
      granularity: 1,
    }, 1200, 1200, 211), 400);
    const div = centerCrop(render(electrostaticEquipotentialDrift, {
      ...base,
      granularity: 1 / 3,
    }, 1200, 1200, 211), 400);

    const mulError = relativeStructureError(direct, mul, 8);
    const noneError = relativeStructureError(direct, none, 8);
    const divError = relativeStructureError(direct, div, 8);

    expect(digest(mul), '400@g=1 must equal centered 400 of 1200@g=3').toBe(
      digest(direct),
    );
    expect(mulError).toBe(0);
    expect(mulError + 0.1).toBeLessThan(noneError);
    expect(mulError + 0.1).toBeLessThan(divError);
  });

  it('retains useful g3 equipotential families for default and exact audit nondefault states', () => {
    expect(resolveEquipotentialGuideAmount(1, 600)).toBe(0);
    expect(resolveEquipotentialGuideAmount(3, 600)).toBe(1);
    expect(resolveEquipotentialGuideAmount(3, 1_200)).toBe(0);
    expect(resolveEquipotentialGuideGain(3, 5)).toBe(3);
    expect(resolveEquipotentialGuideGain(3, 4)).toBe(9);

    for (const params of [
      { ...FROZEN_PARAMS[electrostaticEquipotentialDrift.name], granularity: 3 },
      { ...ELECTROSTATIC_AUDIT_NONDEFAULT, granularity: 3 },
    ]) {
      const square = render(electrostaticEquipotentialDrift, params, 600, 600, 42);
      const wide = render(electrostaticEquipotentialDrift, params, 960, 540, 42);
      const squareBounds = transitionBounds(square);
      const wideBounds = transitionBounds(wide);
      expect(squareBounds.width).toBeGreaterThan(350);
      expect(squareBounds.height).toBeGreaterThan(320);
      expect(wideBounds.width).toBeGreaterThan(310);
      expect(wideBounds.height).toBeGreaterThan(290);
    }
  });

  it('keeps the Hall bar bounded, transverse, contacted, and coherently bowed', () => {
    const rendered = render(hallEffectCurrentMap, FROZEN_PARAMS[hallEffectCurrentMap.name], 120, 80, 127);
    expect(pixelColor(rendered, 60, 17)).not.toBe(pixelColor(rendered, 60, 63));
    expect(pixelColor(rendered, 9, 40)).toBe(rgbKey(FULL_SCHEME.palette[7]));
    expect(pixelColor(rendered, 111, 40)).toBe(rgbKey(FULL_SCHEME.palette[1]));

    const unbiased = render(hallEffectCurrentMap, {
      ...FROZEN_PARAMS[hallEffectCurrentMap.name],
      hallBias: 0,
    }, 120, 80, 127);
    expect(digest(rendered)).not.toBe(digest(unbiased));
  });

  it('encodes one smooth polarization field rather than identical oval wallpaper', () => {
    const coherent = render(
      polarizationEllipseTiles,
      FROZEN_PARAMS[polarizationEllipseTiles.name],
      112,
      80,
      137,
    );
    const identicalCircles = render(polarizationEllipseTiles, {
      ...FROZEN_PARAMS[polarizationEllipseTiles.name],
      eccentricityRange: 0,
      angleTwist: 0,
    }, 112, 80, 137);
    expect(digest(coherent)).not.toBe(digest(identicalCircles));
    expect(edgeEnergy(coherent)).toBeGreaterThan(0);
  });

  it('keeps the exact audit nondefault visibly eccentric, oriented, and stroke-safe', () => {
    for (const params of [
      FROZEN_PARAMS[polarizationEllipseTiles.name],
      POLARIZATION_AUDIT_NONDEFAULT,
      { ...POLARIZATION_AUDIT_NONDEFAULT, granularity: 3 },
    ]) {
      const samples = polarizationEllipseSamples(params);
      const axisRatios = samples.map(({ radiusX, radiusY }) => radiusY / radiusX);
      const orientationBins = new Set(samples.map(({ rotation }) => {
        const halfTurn = ((rotation % Math.PI) + Math.PI) % Math.PI;
        return Math.round(halfTurn * 20);
      }));

      expect(samples.length).toBeGreaterThan(100);
      expect(Math.max(...axisRatios) - Math.min(...axisRatios)).toBeGreaterThan(0.15);
      expect(Math.min(...axisRatios)).toBeLessThan(0.8);
      expect(orientationBins.size).toBeGreaterThan(12);
      expect(Math.max(...samples.map(({ lineWidth, radiusX }) => lineWidth / radiusX)))
        .toBeLessThanOrEqual(0.2000000001);
    }

    const defaultRender = render(
      polarizationEllipseTiles,
      FROZEN_PARAMS[polarizationEllipseTiles.name],
      112,
      80,
      137,
    );
    const nondefaultRender = render(
      polarizationEllipseTiles,
      POLARIZATION_AUDIT_NONDEFAULT,
      112,
      80,
      137,
    );
    expect(digest(nondefaultRender)).not.toBe(digest(defaultRender));
  });

  it('derives electrostatic contours and null landmarks from the moving signed-charge field', async () => {
    const source = stripGlslComments(await electrostaticEquipotentialDrift.gpu!.loadFragSource());
    expect(source).toContain('potential += charge.z * inverseDistance');
    expect(source).toContain('electricField += charge.z * delta');
    expect(source).toContain('bool nullPoint = fieldMagnitude');
    expect(source).toContain('guidePotential');
    expect(source).toContain('u_guideGranularity * u_guideGranularity');
    expect(source).not.toMatch(/\b(?:fbm|noise2d|simplexNoise2D)\s*\(/);

    const rendered = render(
      electrostaticEquipotentialDrift,
      FROZEN_PARAMS[electrostaticEquipotentialDrift.name],
      112,
      80,
      149,
    );
    expect(uniqueColors(rendered).has(rgbKey(FULL_SCHEME.palette[0]))).toBe(true);
    expect(uniqueColors(rendered).size).toBeGreaterThanOrEqual(6);
    // Palette slot 7 is exclusive to positive charge discs and field nulls.
    // Five alternating charges contribute three connected positive discs, so
    // any additional component proves that at least one null landmark renders.
    expect(colorComponentCount(rendered, rgbKey(FULL_SCHEME.palette[7]))).toBeGreaterThan(3);
  });

  it('keeps one connected rough magnetic wall and moves it through fixed seeded domains', () => {
    const still = render(
      magneticDomainWallCreep,
      FROZEN_PARAMS[magneticDomainWallCreep.name],
      112,
      80,
      157,
    );
    const moved = render(magneticDomainWallCreep, {
      ...FROZEN_PARAMS[magneticDomainWallCreep.name],
      fieldPhase: Math.PI,
    }, 112, 80, 157);
    const stillWall = wallMeanXs(still);
    const movedWall = wallMeanXs(moved);
    expect(stillWall).toHaveLength(still.height);
    expect(movedWall).toHaveLength(moved.height);
    expect(Math.max(...stillWall) - Math.min(...stillWall)).toBeGreaterThan(3);
    const mean = (values: number[]): number =>
      values.reduce((sum, value) => sum + value, 0) / values.length;
    expect(Math.abs(mean(movedWall) - mean(stillWall))).toBeGreaterThan(3);

    // The field only advances the central wall: fixed far-domain strips retain
    // byte identity, ruling out arbitrary cell flicker.
    for (let y = 0; y < still.height; y++) {
      for (const x of [2, 3, still.width - 4, still.width - 3]) {
        expect(pixelColor(moved, x, y), `${x},${y}`).toBe(pixelColor(still, x, y));
      }
    }
  });

  it('loads both shaders lazily and satisfies transform, host-motion, gate, and finite-uniform contracts', async () => {
    for (const [pattern, phaseKey, phaseUniform] of [
      [electrostaticEquipotentialDrift, 'orbitPhase', 'u_orbitPhase'],
      [magneticDomainWallCreep, 'fieldPhase', 'u_fieldPhase'],
    ] as const) {
      const source = await pattern.gpu!.loadFragSource();
      const code = stripGlslComments(source);
      expect(code).toContain('patternFragCoord()');
      expect(code).toContain('u_modActive == 0.0');
      expect(code).not.toContain('u_timeSec');
      expect(code).not.toMatch(/v_uv\s*\*\s*u_resolution/);
      expect(code).toContain(`uniform float ${phaseUniform};`);
      if (pattern === electrostaticEquipotentialDrift) {
        expect(code).toContain('fract(u_orbitPhase / EED_TWO_PI)');
      }

      const declared = [...code.matchAll(/uniform\s+float\s+(u_[A-Za-z0-9_]+)\s*;/g)]
        .map((match) => match[1])
        .sort();
      const first = pattern.gpu!.buildUniforms!(gpuOptions(pattern));
      const second = pattern.gpu!.buildUniforms!(gpuOptions(pattern));
      expect(first).toEqual(second);
      expect(Object.keys(first).sort()).toEqual(declared);
      expect(allUniformValuesAreFinite(first)).toBe(true);
      expect(first[phaseUniform]).toBe(FROZEN_PARAMS[pattern.name][phaseKey]);

      const controlCases: ReadonlyArray<readonly [
        control: string,
        uniform: string,
        changedValue: number,
      ]> = pattern === electrostaticEquipotentialDrift
        ? [
            ['chargeCount', 'u_chargeCount', 7],
            ['contourLevels', 'u_contourLevels', 8],
            ['chargeOrbit', 'u_chargeOrbit', 0.1],
            ['orbitPhase', 'u_orbitPhase', 1.7],
            ['granularity', 'u_domainScale', 1.8],
          ]
        : [
            ['domainScale', 'u_domainScale', 19],
            ['wallRoughness', 'u_wallRoughness', 0.1],
            ['fieldBias', 'u_fieldBias', 0.15],
            ['fieldPhase', 'u_fieldPhase', Math.PI],
            ['granularity', 'u_domainScale', 1.8],
          ];
      for (const [control, uniform, changedValue] of controlCases) {
        const changed = pattern.gpu!.buildUniforms!(gpuOptions(pattern, {
          ...FROZEN_PARAMS[pattern.name],
          [control]: changedValue,
        }));
        expect(changed[uniform], `${pattern.name}.${control} GPU influence`).not.toBe(
          first[uniform],
        );
        expect(allUniformValuesAreFinite(changed)).toBe(true);
      }
    }
  });

  it('shares deterministic electrostatic and magnetic layout salts without a hidden CPU PRNG seed', () => {
    const cases = [
      {
        pattern: electrostaticEquipotentialDrift,
        params: FROZEN_PARAMS[electrostaticEquipotentialDrift.name],
        resolveSalt: resolveElectrostaticLayoutSalt,
        structuralChanges: { chargeCount: 6, chargeOrbit: 0.35 },
        nonStructuralChanges: { contourLevels: 20, orbitPhase: 1.75, granularity: 3 },
      },
      {
        pattern: magneticDomainWallCreep,
        params: FROZEN_PARAMS[magneticDomainWallCreep.name],
        resolveSalt: resolveMagneticLayoutSalt,
        structuralChanges: { domainScale: 19, wallRoughness: 0.35 },
        nonStructuralChanges: { fieldBias: 0.2, fieldPhase: 1.75, granularity: 3 },
      },
    ] as const;

    for (const {
      pattern,
      params,
      resolveSalt,
      structuralChanges,
      nonStructuralChanges,
    } of cases) {
      const optionsFor = (changed: Record<string, number>, rand: () => number): PatternOptions => ({
        ...gpuOptions(pattern, changed),
        rand,
      });
      const zeroStubOptions = optionsFor(params, () => 0);
      const throwingOptions = optionsFor(params, () => {
        throw new Error('buildUniforms must not consume rand');
      });
      const uniforms = pattern.gpu!.buildUniforms!(throwingOptions);
      expect(uniforms).toEqual(pattern.gpu!.buildUniforms!(zeroStubOptions));
      expect(uniforms.u_seedSalt).toBe(resolveSalt(throwingOptions));

      const baselineSalt = resolveSalt(zeroStubOptions);
      for (const [key, value] of Object.entries(structuralChanges)) {
        expect(
          resolveSalt(optionsFor({ ...params, [key]: value }, () => 0.9375)),
          `${pattern.name}.${key} must select a deterministic layout`,
        ).not.toBe(baselineSalt);
      }
      for (const [key, value] of Object.entries(nonStructuralChanges)) {
        expect(
          resolveSalt(optionsFor({ ...params, [key]: value }, () => 0.9375)),
          `${pattern.name}.${key} must not re-seed layout`,
        ).toBe(baselineSalt);
      }

      const frameHashes = [7, 42, 4979].map((seed) =>
        digest(render(pattern, params, 112, 80, seed)),
      );
      expect(new Set(frameHashes).size, `${pattern.name} hidden CPU seed`).toBe(1);
      expect(digest(render(pattern, null, 112, 80, 7))).not.toBe(
        digest(render(pattern, null, 112, 80, 42)),
      );
    }
  });

  it('uses the shared hash topology at patternFragCoord pixel centers', async () => {
    const cases = [
      [electrostaticEquipotentialDrift, 'hash21(vec2(index + u_seedSalt, salt - u_seedSalt))'],
      [magneticDomainWallCreep, 'hash21(vec2(cell.x + offset, cell.y - offset))'],
    ] as const;

    for (const [pattern, sharedHash] of cases) {
      const source = stripGlslComments(await pattern.gpu!.loadFragSource());
      expect(source).toContain(sharedHash);
      expect(source).not.toMatch(/\bu_seed\b/);
      expect(source).toContain(pattern === electrostaticEquipotentialDrift
        ? 'vec2 p = (fragCoord - u_resolution * 0.5)'
        : 'vec2 p = (logicalFragCoord - logicalResolution * 0.5)');
      expect(source).not.toContain('fragCoord + vec2(0.5)');
    }
  });

  it('moves both CPU fallbacks and closes the declared four-second host loops exactly', () => {
    for (const pattern of [electrostaticEquipotentialDrift, magneticDomainWallCreep]) {
      const base = FROZEN_PARAMS[pattern.name];
      const args = {
        baseParams: base,
        modulations: pattern.defaultModulations,
        paramDefs: pattern.paramDefs,
        center: base,
        durationSec: 4,
      };
      const start = resolveModulatedParams({ ...args, timeSec: 0 });
      const middle = resolveModulatedParams({ ...args, timeSec: 1 });
      const end = resolveModulatedParams({ ...args, timeSec: 4 });
      expect(end, pattern.name).toEqual(start);
      const startRender = render(pattern, start, 96, 72, 173);
      expect(digest(render(pattern, end, 96, 72, 173)), `${pattern.name} closure`).toBe(
        digest(startRender),
      );
      expect(digest(render(pattern, middle, 96, 72, 173)), `${pattern.name} movement`).not.toBe(
        digest(startRender),
      );
    }

    for (const [pattern, phaseKey, carrierLimit] of [
      [electrostaticEquipotentialDrift, 'orbitPhase', EXACT_CARRIER_LIMIT],
      [magneticDomainWallCreep, 'fieldPhase', CARRIER_LIMIT],
    ] as const) {
      const base = FROZEN_PARAMS[pattern.name];
      const low = render(pattern, { ...base, [phaseKey]: -carrierLimit }, 88, 68, 181);
      const high = render(pattern, { ...base, [phaseKey]: carrierLimit }, 88, 68, 181);
      expect(digest(high), `${pattern.name} carrier endpoint closure`).toBe(digest(low));
    }
  });

  it('advances the electrostatic sawtooth through one physical orbit without duplicate quarters', () => {
    const base = FROZEN_PARAMS[electrostaticEquipotentialDrift.name];
    const args = {
      baseParams: base,
      modulations: electrostaticEquipotentialDrift.defaultModulations,
      paramDefs: electrostaticEquipotentialDrift.paramDefs,
      center: base,
      durationSec: 4,
    };
    const quarter = resolveModulatedParams({ ...args, timeSec: 1 });
    const threeQuarter = resolveModulatedParams({ ...args, timeSec: 3 });

    // The depth-PI bipolar sawtooth spans one period-2PI carrier domain.
    expect(quarter.orbitPhase).toBeCloseTo(-Math.PI / 2, 12);
    expect(threeQuarter.orbitPhase).toBeCloseTo(Math.PI / 2, 12);
    expect(digest(render(electrostaticEquipotentialDrift, quarter, 96, 72, 173)))
      .not.toBe(digest(render(electrostaticEquipotentialDrift, threeQuarter, 96, 72, 173)));
  });

  it('keeps the exact nondefault magnetic wall moving across all five production-resolver phases', async () => {
    const params = MAGNETIC_AUDIT_NONDEFAULT;
    const args = {
      baseParams: params,
      modulations: magneticDomainWallCreep.defaultModulations,
      paramDefs: magneticDomainWallCreep.paramDefs,
      center: params,
      durationSec: 4,
    };
    const frames = [0, 0.25, 0.5, 0.75, 1].map((phase) => {
      const resolved = resolveModulatedParams({ ...args, timeSec: phase * 4 });
      return { phase, resolved, rendered: render(magneticDomainWallCreep, resolved, 960, 540, 42) };
    });

    expect(digest(frames[0].rendered)).toBe(digest(frames[2].rendered));
    expect(digest(frames[0].rendered)).toBe(digest(frames[4].rendered));
    expect(digest(frames[1].rendered)).not.toBe(digest(frames[3].rendered));
    for (let index = 0; index < frames.length - 1; index++) {
      const metrics = materialDelta(frames[index].rendered, frames[index + 1].rendered);
      expect(metrics.materialFraction, `${frames[index].phase}->${frames[index + 1].phase}`)
        .toBeGreaterThan(0.02);
      expect(metrics.meanAbsoluteRgb, `${frames[index].phase}->${frames[index + 1].phase}`)
        .toBeGreaterThan(0.5);
    }

    expect(resolveMagneticField(0)).toBeCloseTo(0, 12);
    expect(resolveMagneticField(Math.PI)).toBeCloseTo(1, 9);
    expect(resolveMagneticField(-Math.PI)).toBeCloseTo(-1, 9);
    expect(resolveMagneticField(-CARRIER_LIMIT)).toBe(resolveMagneticField(CARRIER_LIMIT));
    expect(resolveMagneticDrive(0.6, Math.PI)).toBeCloseTo(0.6, 9);
    expect(resolveMagneticDrive(params.fieldBias, params.fieldPhase)).not.toBeCloseTo(
      resolveMagneticDrive(params.fieldBias, params.fieldPhase + Math.PI),
      3,
    );

    const source = stripGlslComments(await magneticDomainWallCreep.gpu!.loadFragSource());
    expect(source).toContain('mdwFieldDrive(u_fieldBias, u_fieldPhase)');
    expect(source).toContain('MDW_CARRIER_WARP * carrierSine * carrierCosine * carrierCosine');
  });

  it('is structurally distinct from every named live comparator', () => {
    const comparisons: Array<[PatternGenerator, PatternGenerator[]]> = [
      [hallEffectCurrentMap, [fieldLines, chipDieMap]],
      [polarizationEllipseTiles, [polarimetricStressField, lissajousPhaseDrift]],
      [electrostaticEquipotentialDrift, [fieldLines, contourHeatmap]],
      [magneticDomainWallCreep, [domainWarpField, coreMemoryPlane]],
    ];

    for (const [original, comparators] of comparisons) {
      const originalDigest = digest(render(original, FROZEN_PARAMS[original.name], 80, 64, 191));
      for (const comparator of comparators) {
        expect(
          originalDigest,
          `${original.name} must not collapse to ${comparator.name}`,
        ).not.toBe(digest(render(comparator, null, 80, 64, 191)));
      }
    }
  });
});
