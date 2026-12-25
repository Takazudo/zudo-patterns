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
import {
  codecMotionVectorBlocks,
  resolveCodecMotionVector,
} from '../codec-motion-vector-blocks.js';
import {
  inverseStereographicPoint,
  stereographicCircleNet,
} from '../stereographic-circle-net.js';
import {
  resolveZipperSeamProfile,
  resolveZipperGeometry,
  resolveZipperTravel,
  zipperColorExchange,
} from '../zipper-color-exchange.js';
import {
  resolveVenetianSlatPose,
  resolveVenetianSlatPitch,
  venetianSlatDepthWave,
} from '../venetian-slat-depth-wave.js';
import { shaderInspired40B07 } from '../registry/shader-inspired40-b07.js';
import { glitchFlickerBlocks } from '../glitch-flicker-blocks.js';
import { bitShiftRegister } from '../bit-shift-register.js';
import { apollonianRings } from '../apollonian-rings.js';
import { orbLattice } from '../orb-lattice.js';
import { chevronZipSlide } from '../chevron-zip-slide.js';
import { featherBarbuleZipper } from '../feather-barbule-zipper.js';
import { curvedSlatWall } from '../curved-slat-wall.js';
import { parallaxCurtain } from '../parallax-curtain.js';

type ParamMap = Record<string, number>;

const CARRIER_LIMIT = 6.2832;
const EXACT_CARRIER_LIMIT = Math.PI * 2;

const FULL_SCHEME: ColorScheme = {
  id: 'test:shader-inspired40-b07-full',
  name: 'Shader Inspired 40 b07 Full',
  palette: [
    '#111827',
    '#f2b84b',
    '#3fc4bd',
    '#df647b',
    '#7d78d7',
    '#9fcb68',
    '#4e91d8',
    '#f2ecbe',
  ],
};

const MIN_SCHEME: ColorScheme = {
  id: 'test:shader-inspired40-b07-minimum',
  name: 'Shader Inspired 40 b07 Minimum',
  palette: ['#142033', '#f0d58a'],
};

const PATTERNS = [
  codecMotionVectorBlocks,
  stereographicCircleNet,
  zipperColorExchange,
  venetianSlatDepthWave,
] as const;

const DEFAULTS: Record<string, ParamMap> = {
  'codec-motion-vector-blocks': {
    blockScale: 12,
    vectorDensity: 0.45,
    displacement: 0.7,
    residueStrength: 0.65,
    granularity: 1,
  },
  'stereographic-circle-net': {
    circleDensity: 14,
    poleOffset: 0.35,
    projectionStrength: 0.85,
    lineWidth: 1.4,
    granularity: 1,
  },
  'zipper-color-exchange': {
    toothScale: 16,
    seamWidth: 0.18,
    closureSharpness: 0.8,
    zipPhase: 0,
    granularity: 1,
  },
  'venetian-slat-depth-wave': {
    slatHeight: 22,
    depth: 0.75,
    backShade: 0.55,
    tiltPhase: 0,
    granularity: 1,
  },
};

const NON_DEFAULTS: Record<string, ParamMap> = {
  'codec-motion-vector-blocks': {
    blockScale: 8,
    vectorDensity: 0.9,
    displacement: 1.2,
    residueStrength: 0.2,
    granularity: 1.55,
  },
  'stereographic-circle-net': {
    circleDensity: 22,
    poleOffset: -0.35,
    projectionStrength: 0.3,
    lineWidth: 2.8,
    granularity: 1.55,
  },
  'zipper-color-exchange': {
    toothScale: 24,
    seamWidth: 0.31,
    closureSharpness: 0.35,
    zipPhase: 1.5708,
    granularity: 1.45,
  },
  'venetian-slat-depth-wave': {
    slatHeight: 34,
    depth: 1.15,
    backShade: 0.25,
    tiltPhase: 2.2,
    granularity: 1.55,
  },
};

const CONTROL_CHANGES: Record<string, ParamMap> = {
  'codec-motion-vector-blocks': {
    blockScale: 7,
    vectorDensity: 0.95,
    displacement: 1.3,
    residueStrength: 0.05,
    granularity: 1.8,
  },
  'stereographic-circle-net': {
    circleDensity: 25,
    poleOffset: -0.5,
    projectionStrength: 0.2,
    lineWidth: 3.4,
    granularity: 1.8,
  },
  'zipper-color-exchange': {
    toothScale: 24,
    seamWidth: 0.31,
    closureSharpness: 0.35,
    zipPhase: 1.5708,
    granularity: 1.45,
  },
  'venetian-slat-depth-wave': {
    slatHeight: 39,
    depth: 1.2,
    backShade: 0.22,
    tiltPhase: 2.6,
    granularity: 1.8,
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
  seed = 4982,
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

function changedFraction(left: Rendered, right: Rendered): number {
  expect(right.width).toBe(left.width);
  expect(right.height).toBe(left.height);
  let changed = 0;
  for (let index = 0; index < left.data.length; index += 4) {
    if (colorKey(left.data, index) !== colorKey(right.data, index)) changed++;
  }
  return changed / (left.width * left.height);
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

function transitionCount(rendered: Rendered): number {
  let transitions = 0;
  for (let y = 0; y < rendered.height; y++) {
    for (let x = 0; x < rendered.width; x++) {
      const index = (y * rendered.width + x) * 4;
      if (x > 0 && colorKey(rendered.data, index) !== colorKey(rendered.data, index - 4)) {
        transitions++;
      }
      if (
        y > 0
        && colorKey(rendered.data, index) !== colorKey(rendered.data, index - rendered.width * 4)
      ) {
        transitions++;
      }
    }
  }
  return transitions;
}

function centerCrop(rendered: Rendered, size: number): Rendered {
  const offsetX = (rendered.width - size) / 2;
  const offsetY = (rendered.height - size) / 2;
  expect(Number.isInteger(offsetX)).toBe(true);
  expect(Number.isInteger(offsetY)).toBe(true);
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    const sourceStart = ((offsetY + y) * rendered.width + offsetX) * 4;
    data.set(rendered.data.subarray(sourceStart, sourceStart + size * 4), y * size * 4);
  }
  return { width: size, height: size, data };
}

function verticalGradientDensity(rendered: Rendered): number {
  let total = 0;
  for (let y = 1; y < rendered.height; y++) {
    for (let x = 0; x < rendered.width; x++) {
      const index = (y * rendered.width + x) * 4;
      const above = index - rendered.width * 4;
      total += Math.abs(rendered.data[index] - rendered.data[above]);
      total += Math.abs(rendered.data[index + 1] - rendered.data[above + 1]);
      total += Math.abs(rendered.data[index + 2] - rendered.data[above + 2]);
    }
  }
  return total / (rendered.width * (rendered.height - 1) * 3 * 255);
}

function colorMaskDigest(rendered: Rendered, hex: string): string {
  const target = Number.parseInt(hex.slice(1), 16);
  const mask = new Uint8Array(rendered.width * rendered.height);
  for (let index = 0; index < mask.length; index++) {
    mask[index] = colorKey(rendered.data, index * 4) === target ? 1 : 0;
  }
  return createHash('sha256').update(mask).digest('hex');
}

function getDef(pattern: PatternGenerator, key: string): ParamDef {
  const definition = pattern.paramDefs?.find((candidate) => candidate.key === key);
  expect(definition, `${pattern.name}.${key}`).toBeDefined();
  return definition!;
}

function gpuOptions(params: ParamMap, width = 120, height = 80): PatternOptions {
  return {
    width,
    height,
    rand: createRandom(4982),
    colorScheme: FULL_SCHEME,
    params: { ...params },
  };
}

function stripGlslComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

describe('shader-inspired40-b07 direct contract (#4982)', () => {
  it('exports exactly the four frozen concepts in issue order', () => {
    expect(shaderInspired40B07).toEqual(PATTERNS);
    expect(PATTERNS.map((pattern) => pattern.name)).toEqual([
      'codec-motion-vector-blocks',
      'stereographic-circle-net',
      'zipper-color-exchange',
      'venetian-slat-depth-wave',
    ]);
  });

  it('declares exact scheme modes and static/animated kinds', () => {
    expect(PATTERNS.map((pattern) => ({
      name: pattern.name,
      schemeMode: pattern.schemeMode,
      kind: pattern.animatable || pattern.gpu ? 'animated' : 'static',
    }))).toEqual([
      { name: 'codec-motion-vector-blocks', schemeMode: 'indexed', kind: 'static' },
      { name: 'stereographic-circle-net', schemeMode: 'cyclic', kind: 'static' },
      { name: 'zipper-color-exchange', schemeMode: 'indexed', kind: 'animated' },
      { name: 'venetian-slat-depth-wave', schemeMode: 'indexed', kind: 'animated' },
    ]);
    expect(codecMotionVectorBlocks.gpu).toBeUndefined();
    expect(stereographicCircleNet.gpu).toBeUndefined();
    expect(new Set(PATTERNS.map((pattern) => pattern.description)).size).toBe(4);
  });

  it('freezes every descriptor default and canonical granularity', () => {
    for (const pattern of PATTERNS) {
      expect(Object.fromEntries(
        (pattern.paramDefs ?? []).map((definition) => [definition.key, definition.defaultValue]),
      ), pattern.name).toEqual(DEFAULTS[pattern.name]);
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

  it('uses canonical neutral motion carriers and the frozen sine/sawtooth recipes', () => {
    for (const [pattern, phaseKey, waveform, depth, carrierLimit] of [
      [zipperColorExchange, 'zipPhase', 'sine', Math.PI, CARRIER_LIMIT],
      [venetianSlatDepthWave, 'tiltPhase', 'sawtooth', Math.PI, EXACT_CARRIER_LIMIT],
    ] as const) {
      expect(getDef(pattern, phaseKey)).toMatchObject({
        type: 'slider',
        min: -carrierLimit,
        max: carrierLimit,
        step: 0.001,
        defaultValue: 0,
      });
      expect(pattern.defaultModulations?.[phaseKey]).toEqual({
        paramKey: phaseKey,
        enabled: true,
        sources: [{ kind: 'lfo', waveform, rate: 1, phase: 0 }],
        depths: [depth],
      });
      expect(pattern.animatable).toEqual({
        defaultDurationMs: 4000,
        defaultFps: 30,
        loopable: true,
      });
      expect(pattern.perfScore?.reference.isolated_p75_ms).toBeGreaterThan(0);
    }
  });

  it.each(PATTERNS)('$name is deterministic through the randomized direct CPU path', (pattern) => {
    expect(digest(render(pattern, undefined, 72, 58, 101))).toBe(
      digest(render(pattern, undefined, 72, 58, 101)),
    );
  });

  it.each(PATTERNS)('$name renders nonempty square/wide frames and a two-color minimum', (pattern) => {
    for (const [width, height] of [[64, 64], [112, 56]] as const) {
      const full = render(pattern, DEFAULTS[pattern.name], width, height, 113, FULL_SCHEME);
      const minimum = render(pattern, DEFAULTS[pattern.name], width, height, 113, MIN_SCHEME);
      expect(uniqueColorCount(full), `${pattern.name} full ${width}x${height}`).toBeGreaterThan(2);
      expect(uniqueColorCount(minimum), `${pattern.name} minimum ${width}x${height}`).toBeGreaterThan(1);
      expect(full.data.every((value, index) => index % 4 !== 3 || value === 255)).toBe(true);
    }
  });

  it.each(PATTERNS)('$name gives its frozen non-default descriptor a visible result', (pattern) => {
    const baseline = render(pattern, DEFAULTS[pattern.name], 88, 68, 127);
    const changed = render(pattern, NON_DEFAULTS[pattern.name], 88, 68, 127);
    expect(digest(changed)).not.toBe(digest(baseline));
    expect(uniqueColorCount(changed)).toBeGreaterThan(2);
  });

  for (const pattern of PATTERNS) {
    for (const [key, value] of Object.entries(CONTROL_CHANGES[pattern.name])) {
      it(`${pattern.name} makes ${key} independently causal`, () => {
        const baseline = render(pattern, DEFAULTS[pattern.name], 92, 70, 139);
        const changed = render(pattern, {
          ...DEFAULTS[pattern.name],
          [key]: value,
        }, 92, 70, 139);
        expect(digest(changed)).not.toBe(digest(baseline));
      });
    }
  }

  it('uses higher granularity as higher static density and smaller animated pitch', () => {
    for (const pattern of [codecMotionVectorBlocks, stereographicCircleNet]) {
      const low = render(pattern, { ...DEFAULTS[pattern.name], granularity: 0.55 }, 128, 88, 151);
      const high = render(pattern, { ...DEFAULTS[pattern.name], granularity: 1.8 }, 128, 88, 151);
      expect(transitionCount(high), pattern.name).toBeGreaterThan(transitionCount(low));
    }

    for (const [pattern, pitchKey] of [
      [zipperColorExchange, 'u_toothPitch'],
      [venetianSlatDepthWave, 'u_slatPitch'],
    ] as const) {
      const low = pattern.gpu!.buildUniforms!(gpuOptions({
        ...DEFAULTS[pattern.name], granularity: 0.55,
      }));
      const high = pattern.gpu!.buildUniforms!(gpuOptions({
        ...DEFAULTS[pattern.name], granularity: 1.8,
      }));
      expect(high[pitchKey] as number).toBeLessThan(low[pitchKey] as number);
      expect((high[pitchKey] as number) / (low[pitchKey] as number)).toBeCloseTo(0.55 / 1.8, 10);
    }
  });

  it('preserves Venetian center-crop structure only under MUL compensation', () => {
    const params = DEFAULTS[venetianSlatDepthWave.name];
    const direct = render(venetianSlatDepthWave, params, 400, 400, 157);
    const cropAt = (granularity: number): Rendered => centerCrop(render(
      venetianSlatDepthWave,
      { ...params, granularity },
      1200,
      1200,
      157,
    ), 400);
    const directGradient = verticalGradientDensity(direct);
    const relativeGradientError = (candidate: Rendered): number =>
      Math.abs(verticalGradientDensity(candidate) - directGradient) / directGradient;
    const mul = cropAt(3);
    const none = cropAt(1);
    const div = cropAt(1 / 3);
    const mulError = relativeGradientError(mul);
    const noneError = relativeGradientError(none);
    const divError = relativeGradientError(div);

    expect(resolveVenetianSlatPitch(1200, 1200, params.slatHeight, 3)).toBe(
      resolveVenetianSlatPitch(400, 400, params.slatHeight, 1),
    );
    expect(digest(mul)).toBe(digest(direct));
    expect(directGradient).toBeGreaterThan(0);
    expect(mulError).toBeLessThan(0.02);
    expect(mulError + 0.25).toBeLessThan(noneError);
    expect(mulError + 0.25).toBeLessThan(divError);
  });

  it('loads complete finite shaders using transformed coords and host-only motion', async () => {
    for (const pattern of [zipperColorExchange, venetianSlatDepthWave]) {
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
    }
  });

  it('maps every animated control to the corresponding finite GPU uniform', () => {
    for (const [pattern, mapping] of [
      [zipperColorExchange, {
        toothScale: 'u_toothPitch',
        seamWidth: 'u_seamWidth',
        closureSharpness: 'u_closureSharpness',
        zipPhase: 'u_zipPhase',
        granularity: 'u_toothPitch',
      }],
      [venetianSlatDepthWave, {
        slatHeight: 'u_slatPitch',
        depth: 'u_depth',
        backShade: 'u_backShade',
        tiltPhase: 'u_tiltPhase',
        granularity: 'u_slatPitch',
      }],
    ] as const) {
      const baseline = pattern.gpu!.buildUniforms!(gpuOptions(DEFAULTS[pattern.name]));
      for (const [control, uniform] of Object.entries(mapping)) {
        const changed = pattern.gpu!.buildUniforms!(gpuOptions({
          ...DEFAULTS[pattern.name],
          [control]: CONTROL_CHANGES[pattern.name][control],
        }));
        expect(changed[uniform], `${pattern.name}.${control}`).not.toBe(baseline[uniform]);
      }
    }
  });

  it('moves both CPU fallbacks and closes host and signed-carrier endpoints exactly', () => {
    for (const [pattern, phaseKey, carrierLimit] of [
      [zipperColorExchange, 'zipPhase', CARRIER_LIMIT],
      [venetianSlatDepthWave, 'tiltPhase', EXACT_CARRIER_LIMIT],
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
      expect(digest(render(pattern, end, 96, 68, 163))).toBe(
        digest(render(pattern, start, 96, 68, 163)),
      );
      expect(digest(render(pattern, moving, 96, 68, 163))).not.toBe(
        digest(render(pattern, start, 96, 68, 163)),
      );

      const negative = render(pattern, { ...defaults, [phaseKey]: -carrierLimit }, 96, 68, 163);
      const positive = render(pattern, { ...defaults, [phaseKey]: carrierLimit }, 96, 68, 163);
      expect(digest(positive), `${pattern.name} signed endpoints`).toBe(digest(negative));
    }
  });

  it('keeps the exact nondefault zipper moving across all five production-resolver phases', async () => {
    const params = NON_DEFAULTS[zipperColorExchange.name];
    const args = {
      baseParams: params,
      modulations: zipperColorExchange.defaultModulations,
      paramDefs: zipperColorExchange.paramDefs,
      center: params,
      durationSec: 4,
    };
    const frames = [0, 0.25, 0.5, 0.75, 1].map((phase) => {
      const resolved = resolveModulatedParams({ ...args, timeSec: phase * 4 });
      return { phase, resolved, rendered: render(zipperColorExchange, resolved, 960, 540, 42) };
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

    expect(resolveZipperTravel(0)).toBeCloseTo(0.5, 12);
    expect(resolveZipperTravel(Math.PI)).toBeCloseTo(1, 9);
    expect(resolveZipperTravel(-Math.PI)).toBeCloseTo(0, 9);
    expect(resolveZipperTravel(-CARRIER_LIMIT)).toBe(resolveZipperTravel(CARRIER_LIMIT));
    expect(resolveZipperTravel(params.zipPhase)).not.toBeCloseTo(
      resolveZipperTravel(params.zipPhase + Math.PI),
      3,
    );

    const source = stripGlslComments(await zipperColorExchange.gpu!.loadFragSource());
    expect(source).toContain('zceCarrierTravel(u_zipPhase)');
    expect(source).toContain('ZCE_CARRIER_WARP * carrierSine * carrierCosine * carrierCosine');
  });

  it('ties codec prediction, residues, and arrows to one deterministic vector field', () => {
    const none = Array.from({ length: 64 }, (_, index) =>
      resolveCodecMotionVector(index % 8, Math.floor(index / 8), 0, 3.7));
    const all = Array.from({ length: 64 }, (_, index) =>
      resolveCodecMotionVector(index % 8, Math.floor(index / 8), 1, 3.7));
    expect(none.every((vector) => !vector.active)).toBe(true);
    expect(all.every((vector) => vector.active)).toBe(true);
    expect(all.every((vector) => Math.hypot(vector.unitX, vector.unitY) > 0.999)).toBe(true);

    const defaults = DEFAULTS[codecMotionVectorBlocks.name];
    const diagnostic = render(codecMotionVectorBlocks, defaults, 112, 80, 179);
    const noVectors = render(codecMotionVectorBlocks, { ...defaults, vectorDensity: 0 }, 112, 80, 179);
    const noDisplacement = render(codecMotionVectorBlocks, { ...defaults, displacement: 0 }, 112, 80, 179);
    const noResidues = render(codecMotionVectorBlocks, { ...defaults, residueStrength: 0 }, 112, 80, 179);
    expect(digest(diagnostic)).not.toBe(digest(noVectors));
    expect(digest(diagnostic)).not.toBe(digest(noDisplacement));
    expect(digest(diagnostic)).not.toBe(digest(noResidues));
  });

  it('keeps each stereographic family on one sphere-plane circle', () => {
    const strength = DEFAULTS[stereographicCircleNet.name].projectionStrength;
    const scale = 0.42 + strength * 1.72;
    const normal = { x: 0.735, y: 0.105, z: 0.67 };
    const level = 0.18;
    const denominator = normal.z + level;
    const centerX = normal.x / denominator;
    const centerY = normal.y / denominator;
    const radiusSquared = centerX * centerX + centerY * centerY
      - (level - normal.z) / denominator;
    for (let index = 0; index < 12; index++) {
      const angle = (index / 12) * Math.PI * 2;
      const planeX = centerX + Math.cos(angle) * Math.sqrt(radiusSquared);
      const planeY = centerY + Math.sin(angle) * Math.sqrt(radiusSquared);
      const sphere = inverseStereographicPoint(planeX / scale, planeY / scale, strength);
      expect(sphere.x * sphere.x + sphere.y * sphere.y + sphere.z * sphere.z).toBeCloseTo(1, 10);
      expect(normal.x * sphere.x + normal.y * sphere.y + normal.z * sphere.z).toBeCloseTo(level, 9);
    }

    const chord = (a: ReturnType<typeof inverseStereographicPoint>, b: ReturnType<typeof inverseStereographicPoint>): number =>
      Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    const poleDerivative = chord(
      inverseStereographicPoint(0, 0, strength),
      inverseStereographicPoint(0.01, 0, strength),
    );
    const farDerivative = chord(
      inverseStereographicPoint(1.4, 0, strength),
      inverseStereographicPoint(1.41, 0, strength),
    );
    // A larger sphere-coordinate derivative per canvas step means equally
    // spaced plane levels land closer together at the finite projected pole.
    expect(poleDerivative).toBeGreaterThan(farDerivative * 3);

    const defaultNet = render(stereographicCircleNet, DEFAULTS[stereographicCircleNet.name], 112, 80, 191);
    const shiftedPole = render(stereographicCircleNet, {
      ...DEFAULTS[stereographicCircleNet.name], poleOffset: -0.35,
    }, 112, 80, 191);
    expect(digest(shiftedPole)).not.toBe(digest(defaultNet));
  });

  it('seed-shuffles the stereographic cyclic foreground without moving its net', () => {
    const params = DEFAULTS[stereographicCircleNet.name];
    const first = render(stereographicCircleNet, params, 112, 80, 223, FULL_SCHEME);
    const second = render(stereographicCircleNet, params, 112, 80, 227, FULL_SCHEME);
    expect(digest(second)).not.toBe(digest(first));
    expect(colorMaskDigest(second, FULL_SCHEME.palette[0])).toBe(
      colorMaskDigest(first, FULL_SCHEME.palette[0]),
    );
  });

  it('closes opposed zipper rows and exchanges both palette regions across the seam', () => {
    const width = 120;
    const height = 80;
    const pitch = Math.min(width, height) / 16;
    const seamY = height * 0.5;
    let openGaps = 0;
    let closedGaps = 0;
    let upperBelow = 0;
    let lowerAbove = 0;
    for (let x = 1; x < width - 1; x++) {
      const open = resolveZipperGeometry(x, seamY, width, height, pitch, 0.18, 0.8, -Math.PI);
      const closed = resolveZipperGeometry(x, seamY, width, height, pitch, 0.18, 0.8, Math.PI);
      if (open.region === 'background') openGaps++;
      if (closed.region === 'background') closedGaps++;
      const below = resolveZipperGeometry(x, seamY + pitch * 0.22, width, height, pitch, 0.18, 0.8, Math.PI);
      const above = resolveZipperGeometry(x, seamY - pitch * 0.22, width, height, pitch, 0.18, 0.8, Math.PI);
      if (below.region === 'upper' || below.region === 'upper-edge') upperBelow++;
      if (above.region === 'lower' || above.region === 'lower-edge') lowerAbove++;
    }
    expect(closedGaps).toBeLessThan(openGaps * 0.2);
    expect(upperBelow).toBeGreaterThan(width * 0.12);
    expect(lowerAbove).toBeGreaterThan(width * 0.12);

    const upperTooth = resolveZipperGeometry(pitch * 0.5, seamY, width, height, pitch, 0.18, 0.8, Math.PI);
    const lowerTooth = resolveZipperGeometry(pitch, seamY, width, height, pitch, 0.18, 0.8, Math.PI);
    expect(upperTooth.region).toMatch(/^upper/);
    expect(lowerTooth.region).toMatch(/^lower/);
  });

  it('makes the exact audit seam width and zip phase materially visible', () => {
    const defaults = DEFAULTS[zipperColorExchange.name];
    const baseline = render(zipperColorExchange, defaults, 600, 600, 42);
    const seamChanged = render(zipperColorExchange, {
      ...defaults,
      seamWidth: NON_DEFAULTS[zipperColorExchange.name].seamWidth,
    }, 600, 600, 42);
    const phaseChanged = render(zipperColorExchange, {
      ...defaults,
      zipPhase: NON_DEFAULTS[zipperColorExchange.name].zipPhase,
    }, 600, 600, 42);

    expect(changedFraction(baseline, seamChanged)).toBeGreaterThan(0.02);
    expect(changedFraction(baseline, phaseChanged)).toBeGreaterThan(0.03);

    const defaultProfile = resolveZipperSeamProfile(defaults.seamWidth);
    const auditProfile = resolveZipperSeamProfile(
      NON_DEFAULTS[zipperColorExchange.name].seamWidth,
    );
    expect(auditProfile.openGapScale).toBeGreaterThan(defaultProfile.openGapScale * 1.5);
    expect(auditProfile.toothDepthScale).toBeGreaterThan(defaultProfile.toothDepthScale);
    expect(auditProfile.edgeWidthScale).toBeGreaterThan(defaultProfile.edgeWidthScale);

    const pitch = 600 / defaults.toothScale;
    const defaultOpen = resolveZipperGeometry(
      300, 300, 600, 600, pitch, defaults.seamWidth,
      defaults.closureSharpness, -Math.PI,
    );
    const auditOpen = resolveZipperGeometry(
      300, 300, 600, 600, pitch,
      NON_DEFAULTS[zipperColorExchange.name].seamWidth,
      defaults.closureSharpness, -Math.PI,
    );
    expect(auditOpen.lowerBoundary - auditOpen.upperBoundary).toBeGreaterThan(
      (defaultOpen.lowerBoundary - defaultOpen.upperBoundary) * 1.5,
    );

    const defaultFront = resolveZipperGeometry(
      300, 300, 600, 600, pitch, defaults.seamWidth,
      defaults.closureSharpness, defaults.zipPhase,
    ).frontX;
    const auditFront = resolveZipperGeometry(
      300, 300, 600, 600, pitch, defaults.seamWidth,
      defaults.closureSharpness, NON_DEFAULTS[zipperColorExchange.name].zipPhase,
    ).frontX;
    expect(auditFront - defaultFront).toBeGreaterThan(600 * 0.3);
  });

  it('projects sequential slats through edge-on with real front/back and depth order', async () => {
    const pitch = 22;
    const poses = Array.from({ length: 14 }, (_, row) =>
      resolveVenetianSlatPose(row, pitch, 0.75, 0));
    expect(poses.some((pose) => pose.frontFacing)).toBe(true);
    expect(poses.some((pose) => !pose.frontFacing)).toBe(true);
    expect(poses.some((pose) => pose.faceHalfHeight < pitch * 0.1)).toBe(true);
    expect(Math.max(...poses.map((pose) => pose.depthOrder))).toBeGreaterThan(0.7);
    expect(Math.min(...poses.map((pose) => pose.depthOrder))).toBeLessThan(-0.7);

    const flat = resolveVenetianSlatPose(2, pitch, 0, 0);
    const deep = resolveVenetianSlatPose(2, pitch, 1.1, 0);
    expect(flat.centerOffset).toBe(0);
    expect(flat.depthOrder).toBe(0);
    expect(Math.abs(deep.centerOffset)).toBeGreaterThan(0);

    const source = stripGlslComments(await venetianSlatDepthWave.gpu!.loadFragSource());
    expect(source).toContain('fract(u_tiltPhase / VSDW_TWO_PI)');
    expect(source).toContain('depthOrder');
    expect(source).toContain('faceHalf');
    expect(source).toContain('cosine >= 0.0');
    expect(source).not.toContain('opacity');
    expect(source).toContain('outColor = vec4(rgb, 1.0)');
  });

  it('keeps zipper closure structural in its shader instead of sliding chevrons', async () => {
    const source = stripGlslComments(await zipperColorExchange.gpu!.loadFragSource());
    expect(source).toContain('upperBoundary');
    expect(source).toContain('lowerBoundary');
    expect(source).toContain('zceSeamProfile');
    expect(source).toContain('upperInside && lowerInside');
    expect(source).not.toContain('chevron');
  });

  it('is byte-distinct from every named comparator at the direct CPU boundary', () => {
    const comparisons: Array<[PatternGenerator, PatternGenerator[]]> = [
      [codecMotionVectorBlocks, [glitchFlickerBlocks, bitShiftRegister]],
      [stereographicCircleNet, [apollonianRings, orbLattice]],
      [zipperColorExchange, [chevronZipSlide, featherBarbuleZipper]],
      [venetianSlatDepthWave, [curvedSlatWall, parallaxCurtain]],
    ];
    for (const [original, comparators] of comparisons) {
      const originalDigest = digest(render(original, DEFAULTS[original.name], 80, 64, 211));
      for (const comparator of comparators) {
        expect(originalDigest, `${original.name} must not collapse to ${comparator.name}`).not.toBe(
          digest(render(comparator, undefined, 80, 64, 211)),
        );
      }
    }
  });
});
