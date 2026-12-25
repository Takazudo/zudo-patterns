// Per-test timeouts below are sized >=10x each test's healthy CI duration on the
// 2-vCPU runner (floor 30s, never lowered below a prior value), for observed
// runner CPU starvation (pgen#5825) — see run 35617652484, job 106401584420.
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
  acousticLevitationNodeDrift,
  captureLevitationParticle,
  resolveLevitationGeometry,
  resolveLevitationParticleHash,
} from '../acoustic-levitation-node-drift.js';
import {
  acousticMetamaterialCells,
  buildLabyrinthResonatorPath,
  resolveAcousticPathStrokeWidth,
  resolveAcousticCellGrid,
} from '../acoustic-metamaterial-cells.js';
import { blinkingNodeGrid } from '../blinking-node-grid.js';
import { chladniPlate } from '../chladni-plate.js';
import { circuitBoardTiles } from '../circuit-board-tiles.js';
import { crystalLattice } from '../crystal-lattice.js';
import { fingerprintRidgeDislocations } from '../fingerprint-ridge-dislocations.js';
import { hexGridNetwork } from '../hex-grid-network.js';
import { labyrinth } from '../labyrinth.js';
import {
  nematicDefectLobeStrength,
  nematicDirectorDefectDrift,
  nematicHalfDefectDirectorAngle,
  resolveNematicDefectPair,
  resolveNematicDirectorSpacing,
} from '../nematic-director-defect-drift.js';
import {
  classifyPhotonicLatticeSite,
  photonicCrystalDefectWaveguide,
  resolvePhotonicLattice,
} from '../photonic-crystal-defect-waveguide.js';
import { shaderInspired40B10 } from '../registry/shader-inspired40-b10.js';
import { vectorFieldQuiver } from '../vector-field-quiver.js';

type ParamMap = Record<string, number>;

const TWO_PI = Math.PI * 2;
const CARRIER_LIMIT = 6.2832;

const FULL_SCHEME: ColorScheme = {
  id: 'test:engineered-wave-media',
  name: 'Engineered wave media',
  palette: [
    '#101724',
    '#e9e5d5',
    '#52b7d9',
    '#e29145',
    '#7bd49b',
    '#b782dc',
    '#eb6175',
    '#f2cd58',
  ],
};

const MIN_SCHEME: ColorScheme = {
  id: 'test:engineered-wave-media-minimum',
  name: 'Engineered wave media minimum',
  palette: ['#131927', '#e9dbb8'],
};

const PATTERNS = [
  acousticMetamaterialCells,
  photonicCrystalDefectWaveguide,
  nematicDirectorDefectDrift,
  acousticLevitationNodeDrift,
] as const;

const ANIMATED_PATTERNS = [
  nematicDirectorDefectDrift,
  acousticLevitationNodeDrift,
] as const;

const DEFAULTS: Record<string, ParamMap> = {
  'acoustic-metamaterial-cells': {
    cellScale: 7,
    neckLength: 0.65,
    cavityTurns: 4,
    variation: 0.45,
    granularity: 1,
  },
  'photonic-crystal-defect-waveguide': {
    latticePitch: 14,
    guideWidth: 2,
    defectRadius: 1.6,
    edgeGlow: 0.7,
    granularity: 1,
  },
  'nematic-director-defect-drift': {
    directorSpacing: 10,
    defectSeparation: 0.45,
    coreRadius: 0.08,
    defectPhase: 0,
    granularity: 1,
  },
  'acoustic-levitation-node-drift': {
    nodeSpacing: 8,
    particleDensity: 0.8,
    trapStrength: 0.9,
    nodePhase: 0,
    granularity: 1,
  },
};

const CONTROL_CHANGES: Record<string, ParamMap> = {
  'acoustic-metamaterial-cells': {
    cellScale: 11,
    neckLength: 0.25,
    cavityTurns: 6,
    variation: 0.9,
    granularity: 1.65,
  },
  'photonic-crystal-defect-waveguide': {
    latticePitch: 21,
    guideWidth: 3.5,
    defectRadius: 2.5,
    edgeGlow: 0.1,
    granularity: 1.65,
  },
  'nematic-director-defect-drift': {
    directorSpacing: 16,
    defectSeparation: 0.68,
    coreRadius: 0.135,
    defectPhase: Math.PI * 0.5,
    granularity: 1.65,
  },
  'acoustic-levitation-node-drift': {
    nodeSpacing: 13,
    particleDensity: 0.25,
    trapStrength: 0.15,
    nodePhase: Math.PI * 0.5,
    granularity: 1.65,
  },
};

interface Rendered {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

function render(
  pattern: PatternGenerator,
  params: ParamMap | undefined = DEFAULTS[pattern.name],
  width = 72,
  height = 56,
  seed = 4985,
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
    data: Uint8Array.from(ctx.getImageData(0, 0, width, height).data),
  };
}

function digest(rendered: Rendered): string {
  return createHash('sha256').update(rendered.data).digest('hex');
}

function renderCenterCrop(
  pattern: PatternGenerator,
  size: 400 | 1200,
  granularity: number,
): Rendered {
  const cropSize = 400;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  pattern.generate(ctx, {
    width: size,
    height: size,
    rand: createRandom(4985),
    colorScheme: FULL_SCHEME,
    params: { ...DEFAULTS[pattern.name], granularity },
  });
  const offset = (size - cropSize) / 2;
  return {
    width: cropSize,
    height: cropSize,
    data: Uint8Array.from(ctx.getImageData(offset, offset, cropSize, cropSize).data),
  };
}

function luminanceAt(rendered: Rendered, x: number, y: number): number {
  const index = (y * rendered.width + x) * 4;
  return rendered.data[index] * 0.299
    + rendered.data[index + 1] * 0.587
    + rendered.data[index + 2] * 0.114;
}

function gradientDensity(rendered: Rendered): number {
  let total = 0;
  let samples = 0;
  for (let y = 0; y < rendered.height; y++) {
    for (let x = 0; x < rendered.width; x++) {
      const current = luminanceAt(rendered, x, y);
      if (x + 1 < rendered.width) {
        total += Math.abs(current - luminanceAt(rendered, x + 1, y));
        samples++;
      }
      if (y + 1 < rendered.height) {
        total += Math.abs(current - luminanceAt(rendered, x, y + 1));
        samples++;
      }
    }
  }
  return total / Math.max(1, samples);
}

function lagContrast(rendered: Rendered, lag: number): number {
  let total = 0;
  let samples = 0;
  for (let y = 0; y < rendered.height; y++) {
    for (let x = 0; x < rendered.width; x++) {
      const current = luminanceAt(rendered, x, y);
      if (x + lag < rendered.width) {
        total += Math.abs(current - luminanceAt(rendered, x + lag, y));
        samples++;
      }
      if (y + lag < rendered.height) {
        total += Math.abs(current - luminanceAt(rendered, x, y + lag));
        samples++;
      }
    }
  }
  return total / Math.max(1, samples);
}

function uniqueRgbCount(rendered: Rendered, stopAt = 64): number {
  const colors = new Set<number>();
  for (let index = 0; index < rendered.data.length; index += 4) {
    colors.add(
      (rendered.data[index] << 16)
        | (rendered.data[index + 1] << 8)
        | rendered.data[index + 2],
    );
    if (colors.size >= stopAt) break;
  }
  return colors.size;
}

function materialPixelFraction(left: Rendered, right: Rendered, threshold = 10): number {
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

function getDef(pattern: PatternGenerator, key: string): ParamDef {
  const def = pattern.paramDefs?.find((candidate) => candidate.key === key);
  expect(def, `${pattern.name}.${key}`).toBeDefined();
  return def!;
}

function gpuOptions(params: ParamMap): PatternOptions {
  return {
    width: 120,
    height: 80,
    rand: createRandom(4985),
    colorScheme: FULL_SCHEME,
    params: { ...params },
  };
}

function stripGlslComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

function countCircularPeaks(samples: readonly number[], threshold: number): number {
  let peaks = 0;
  for (let index = 0; index < samples.length; index++) {
    const before = samples[(index + samples.length - 1) % samples.length];
    const current = samples[index];
    const after = samples[(index + 1) % samples.length];
    if (current >= threshold && current > before && current >= after) peaks++;
  }
  return peaks;
}

describe('shader-inspired40-b10 direct contract (#4985)', () => {
  it('exports exactly the four owned concepts in issue order', () => {
    expect(shaderInspired40B10).toEqual(PATTERNS);
    expect(PATTERNS.map((pattern) => pattern.name)).toEqual([
      'acoustic-metamaterial-cells',
      'photonic-crystal-defect-waveguide',
      'nematic-director-defect-drift',
      'acoustic-levitation-node-drift',
    ]);
  });

  it('declares indexed schemes and the requested static/animated kinds', () => {
    expect(PATTERNS.map((pattern) => ({
      name: pattern.name,
      kind: pattern.animatable || pattern.gpu ? 'animated' : 'static',
      schemeMode: pattern.schemeMode,
    }))).toEqual([
      { name: 'acoustic-metamaterial-cells', kind: 'static', schemeMode: 'indexed' },
      { name: 'photonic-crystal-defect-waveguide', kind: 'static', schemeMode: 'indexed' },
      { name: 'nematic-director-defect-drift', kind: 'animated', schemeMode: 'indexed' },
      { name: 'acoustic-levitation-node-drift', kind: 'animated', schemeMode: 'indexed' },
    ]);
    expect(acousticMetamaterialCells.animatable).toBeUndefined();
    expect(acousticMetamaterialCells.gpu).toBeUndefined();
    expect(photonicCrystalDefectWaveguide.animatable).toBeUndefined();
    expect(photonicCrystalDefectWaveguide.gpu).toBeUndefined();
  });

  it('freezes every original descriptor and canonical granularity', () => {
    for (const pattern of PATTERNS) {
      expect(Object.fromEntries(
        (pattern.paramDefs ?? []).map((def) => [def.key, def.defaultValue]),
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

  it('uses canonical host carriers, requested waveforms, and exact depths', () => {
    expect(getDef(nematicDirectorDefectDrift, 'defectPhase')).toMatchObject({
      type: 'slider', min: -CARRIER_LIMIT, max: CARRIER_LIMIT, step: 0.001, defaultValue: 0,
    });
    expect(nematicDirectorDefectDrift.defaultModulations?.defectPhase).toEqual({
      paramKey: 'defectPhase',
      enabled: true,
      sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
      depths: [Math.PI],
    });
    expect(getDef(acousticLevitationNodeDrift, 'nodePhase')).toMatchObject({
      type: 'slider', min: -CARRIER_LIMIT, max: CARRIER_LIMIT, step: 0.001, defaultValue: 0,
    });
    expect(acousticLevitationNodeDrift.defaultModulations?.nodePhase).toEqual({
      paramKey: 'nodePhase',
      enabled: true,
      sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
      depths: [Math.PI],
    });
    for (const pattern of ANIMATED_PATTERNS) {
      expect(pattern.animatable).toEqual({
        defaultDurationMs: 4000,
        defaultFps: 30,
        loopable: true,
      });
      expect(pattern.perfScore).toBeDefined();
    }
  });

  it.each(PATTERNS)('$name repeats through randomized and explicit CPU paths', (pattern) => {
    expect(digest(render(pattern, undefined, 64, 52, 191))).toBe(
      digest(render(pattern, undefined, 64, 52, 191)),
    );
    expect(digest(render(pattern, DEFAULTS[pattern.name], 64, 52, 211))).toBe(
      digest(render(pattern, DEFAULTS[pattern.name], 64, 52, 211)),
    );
  });

  it.each(PATTERNS)('$name renders opaque nonempty 64x64 and wide frames with minimum palettes', (pattern) => {
    for (const [width, height] of [[64, 64], [96, 48]] as const) {
      const full = render(pattern, DEFAULTS[pattern.name], width, height, 227, FULL_SCHEME);
      const minimum = render(pattern, DEFAULTS[pattern.name], width, height, 227, MIN_SCHEME);
      expect(uniqueRgbCount(full), `${pattern.name} full ${width}x${height}`).toBeGreaterThan(1);
      expect(uniqueRgbCount(minimum), `${pattern.name} min ${width}x${height}`).toBeGreaterThan(1);
      expect(full.data.every((value, index) => index % 4 !== 3 || value === 255)).toBe(true);
      expect(minimum.data.every((value, index) => index % 4 !== 3 || value === 255)).toBe(true);
    }
  });

  for (const pattern of PATTERNS) {
    for (const [key, value] of Object.entries(CONTROL_CHANGES[pattern.name])) {
      it(`${pattern.name} makes ${key} independently causal`, () => {
        const baseline = render(pattern, DEFAULTS[pattern.name], 78, 58, 241);
        const changed = render(pattern, {
          ...DEFAULTS[pattern.name],
          [key]: value,
        }, 78, 58, 241);
        expect(digest(changed)).not.toBe(digest(baseline));
      });
    }
  }

  it('builds a continuous neck feeding an orthogonal multi-turn resonator cavity', () => {
    const short = buildLabyrinthResonatorPath(2, -3, 71, 0.25, 3, 0.45);
    const long = buildLabyrinthResonatorPath(2, -3, 71, 0.85, 3, 0.45);
    const manyTurns = buildLabyrinthResonatorPath(2, -3, 71, 0.25, 6, 0.45);
    expect(short.points[0]).toEqual({ x: 0, y: -0.5 });
    expect(long.throatLength).toBeGreaterThan(short.throatLength);
    expect(manyTurns.turnCount).toBe(6);
    expect(manyTurns.points.length).toBeGreaterThan(short.points.length);
    expect(resolveAcousticPathStrokeWidth(80, 6)).toBeLessThan(
      resolveAcousticPathStrokeWidth(80, 4),
    );
    for (let index = 1; index < manyTurns.points.length; index++) {
      const previous = manyTurns.points[index - 1];
      const current = manyTurns.points[index];
      expect(
        Math.abs(previous.x - current.x) < 1e-12
          || Math.abs(previous.y - current.y) < 1e-12,
      ).toBe(true);
    }
  });

  it('makes the frozen four-to-six cavity-turn mutation materially legible', () => {
    const defaults = DEFAULTS[acousticMetamaterialCells.name];
    const fourTurns = render(acousticMetamaterialCells, defaults, 280, 280, 42, FULL_SCHEME);
    const sixTurns = render(
      acousticMetamaterialCells,
      { ...defaults, cavityTurns: 6 },
      280,
      280,
      42,
      FULL_SCHEME,
    );
    expect(materialPixelFraction(fourTurns, sixTurns)).toBeGreaterThan(0.04);
  });

  it('removes a row guide and a separate localized photonic defect from a periodic lattice', () => {
    expect(classifyPhotonicLatticeSite(-4, 0, 2, 1.6).kind).toBe('guide-omission');
    const defectCenterY = 1 + Math.max(0.75, 1.6 * 0.55);
    const defect = classifyPhotonicLatticeSite(0.8, defectCenterY, 2, 1.6);
    expect(defect).toMatchObject({ kind: 'defect-omission', inGuide: false, inDefect: true });
    expect(classifyPhotonicLatticeSite(-5, 4, 2, 1.6).kind).toBe('periodic-hole');

    const count = (guideWidth: number, defectRadius: number, kind: string): number => {
      let total = 0;
      for (let row = -8; row <= 8; row++) {
        for (let column = -8; column <= 8; column++) {
          if (classifyPhotonicLatticeSite(column, row * Math.sqrt(3) * 0.5, guideWidth, defectRadius).kind === kind) total++;
        }
      }
      return total;
    };
    expect(count(3.5, 1.6, 'guide-omission')).toBeGreaterThan(count(1, 1.6, 'guide-omission'));
    expect(count(2, 2.5, 'defect-omission')).toBeGreaterThan(count(2, 0.8, 'defect-omission'));
  });

  it('has signed half-turn topology with one-arm comet and three-arm trefoil singularities', () => {
    expect(nematicHalfDefectDirectorAngle(1, TWO_PI)
      - nematicHalfDefectDirectorAngle(1, 0)).toBeCloseTo(Math.PI, 12);
    expect(nematicHalfDefectDirectorAngle(-1, TWO_PI)
      - nematicHalfDefectDirectorAngle(-1, 0)).toBeCloseTo(-Math.PI, 12);

    const sampleCount = 720;
    const plus = Array.from(
      { length: sampleCount },
      (_, index) => nematicDefectLobeStrength(1, index / sampleCount * TWO_PI),
    );
    const minus = Array.from(
      { length: sampleCount },
      (_, index) => nematicDefectLobeStrength(-1, index / sampleCount * TWO_PI),
    );
    expect(countCircularPeaks(plus, 0.99)).toBe(1);
    expect(countCircularPeaks(minus, 0.99)).toBe(3);

    const pair = resolveNematicDefectPair(0, 0.45);
    expect(Math.hypot(pair.plus.x - pair.minus.x, pair.plus.y - pair.minus.y))
      .toBeCloseTo(0.45, 12);
    expect(resolveNematicDefectPair(TWO_PI, 0.45)).toEqual(pair);
  });

  it('captures particles onto nodes and confines motion to a bounded nodal bob', () => {
    const freePoints = [1.1, 3.7, 7.4, 11.2, 15.6];
    const weak = freePoints.map((x, index) => captureLevitationParticle(
      x, index * 3, 8, 0.7, 0.1, index,
    ));
    const strong = freePoints.map((x, index) => captureLevitationParticle(
      x, index * 3, 8, 0.7, 0.9, index,
    ));
    expect(strong.reduce((sum, particle) => sum + particle.trappedDistance, 0))
      .toBeLessThan(weak.reduce((sum, particle) => sum + particle.trappedDistance, 0));
    for (let index = 0; index < freePoints.length; index++) {
      expect(strong[index].trappedDistance).toBeCloseTo(
        strong[index].freeDistance * 0.1,
        12,
      );
    }
    expect(captureLevitationParticle(3.7, 4, 8, 0.7, 1, 2).trappedDistance)
      .toBeCloseTo(0, 12);
    expect(captureLevitationParticle(3.7, 4, 8, TWO_PI, 0.9, 2)).toEqual(
      captureLevitationParticle(3.7, 4, 8, 0, 0.9, 2),
    );
    const justBeforeZero = captureLevitationParticle(3.7, 4, 8, -1e-6, 0.9, 2);
    const justAfterZero = captureLevitationParticle(3.7, 4, 8, 1e-6, 0.9, 2);
    expect(Math.hypot(
      justBeforeZero.x - justAfterZero.x,
      justBeforeZero.y - justAfterZero.y,
    )).toBeLessThan(1e-4);
  });

  it('raises cell, hole, director, node, and particle density with granularity', () => {
    const acousticLow = resolveAcousticCellGrid(120, 80, 7, 0.55);
    const acousticHigh = resolveAcousticCellGrid(120, 80, 7, 1.8);
    expect(acousticHigh.pitch).toBeLessThan(acousticLow.pitch);
    expect(acousticHigh.columns).toBeGreaterThan(acousticLow.columns);
    const acousticWide = resolveAcousticCellGrid(1200, 630, 14, 5);
    expect((acousticWide.columns - 4) * acousticWide.pitch).toBeGreaterThanOrEqual(1200);

    const photonicLow = resolvePhotonicLattice(120, 80, 14, 0.55);
    const photonicHigh = resolvePhotonicLattice(120, 80, 14, 1.8);
    expect(photonicHigh.pitch).toBeLessThan(photonicLow.pitch);
    expect(photonicHigh.rows).toBeGreaterThan(photonicLow.rows);
    const photonicWide = resolvePhotonicLattice(1200, 630, 28, 5);
    expect((photonicWide.columns - 8) * photonicWide.pitch).toBeGreaterThanOrEqual(1200);

    expect(resolveNematicDirectorSpacing(120, 80, 10, 1.8))
      .toBeLessThan(resolveNematicDirectorSpacing(120, 80, 10, 0.55));
    const levitationLow = resolveLevitationGeometry(120, 80, 8, 0.8, 0.55);
    const levitationHigh = resolveLevitationGeometry(120, 80, 8, 0.8, 1.8);
    expect(levitationHigh.nodePitch).toBeLessThan(levitationLow.nodePitch);
    expect(levitationHigh.particlePitch).toBeLessThan(levitationLow.particlePitch);
  });

  it('passes resolved levitation pitches to GLSL without large-canvas plateaus', async () => {
    const defaults = DEFAULTS[acousticLevitationNodeDrift.name];
    const cases = [
      { width: 120, height: 80, granularity: 1 },
      { width: 1200, height: 800, granularity: 1 },
      { width: 1200, height: 800, granularity: 0.2 },
      { width: 1200, height: 800, granularity: 5 },
    ] as const;
    const resolved = cases.map(({ width, height, granularity }) => {
      const geometry = resolveLevitationGeometry(
        width,
        height,
        defaults.nodeSpacing,
        defaults.particleDensity,
        granularity,
      );
      const uniforms = acousticLevitationNodeDrift.gpu!.buildUniforms!({
        ...gpuOptions({ ...defaults, granularity }),
        width,
        height,
      });
      expect(uniforms.u_nodePitch).toBeCloseTo(geometry.nodePitch, 12);
      expect(uniforms.u_particlePitch).toBeCloseTo(geometry.particlePitch, 12);
      return uniforms;
    });

    expect(resolved[1].u_nodePitch as number).toBeGreaterThan(80);
    expect(resolved[1].u_particlePitch as number).toBeGreaterThan(36);
    expect(resolved[2].u_nodePitch as number).toBeGreaterThan(resolved[1].u_nodePitch as number);
    expect(resolved[2].u_particlePitch as number)
      .toBeGreaterThan(resolved[1].u_particlePitch as number);
    expect(resolved[3].u_nodePitch as number).toBeLessThan(resolved[1].u_nodePitch as number);
    expect(resolved[3].u_particlePitch as number)
      .toBeLessThan(resolved[1].u_particlePitch as number);

    const source = stripGlslComments(await acousticLevitationNodeDrift.gpu!.loadFragSource());
    expect(source).toMatch(/float\s+nodePitch\s*=\s*u_nodePitch\s*;/);
    expect(source).toMatch(/float\s+particlePitch\s*=\s*u_particlePitch\s*;/);
    expect(source).not.toMatch(/clamp\s*\(\s*u_(?:node|particle)Pitch\b/);
  });

  it('pins one float32-safe levitation particle topology across CPU and GLSL', async () => {
    const salts = [0x13579b, 0x2468ac, 0x55aa33] as const;
    expect([
      [0, 0],
      [-7, 11],
      [23, -19],
      [257, 131],
    ].map(([column, row]) => salts.map((salt) => (
      resolveLevitationParticleHash(column, row, salt)
    )))).toEqual([
      [0.7041366100311279, 0.5325656533241272, 0.49630504846572876],
      [0.1700207144021988, 0.12111155688762665, 0.981712281703949],
      [0.6671319007873535, 0.867678701877594, 0.47530409693717957],
      [0.3635213077068329, 0.9950420260429382, 0.40659770369529724],
    ]);

    const topology: string[] = [];
    for (let row = -32; row <= 32; row++) {
      for (let column = -48; column <= 48; column++) {
        const existence = resolveLevitationParticleHash(column, row, salts[0]);
        if (existence >= 0.8) continue;
        topology.push([
          column,
          row,
          existence,
          resolveLevitationParticleHash(column, row, salts[1]),
          resolveLevitationParticleHash(column, row, salts[2]),
        ].join(','));
      }
    }
    expect(topology).toHaveLength(5043);
    expect(createHash('sha256').update(`${topology.join('\n')}\n`).digest('hex')).toBe(
      '1a91d132698ee0303238f06b4e374216114e4b1ca0d63f758c8064e35b4d52a6',
    );

    const source = stripGlslComments(await acousticLevitationNodeDrift.gpu!.loadFragSource());
    expect(source).toContain('return hash21(vec2(cell.x + salt, cell.y - salt));');
    expect(source).toContain('alndHash(cell, 1267611.0)');
    expect(source).toContain('alndHash(cell, 2386092.0)');
    expect(source).toContain('alndHash(cell, 5614131.0)');
    expect(source).not.toMatch(/fract\s*\(\s*vec3\s*\(\s*cell\.xyx/);
  });

  it.each(ANIMATED_PATTERNS)(
    '$name makes MUL materially beat NONE and DIV in the exact 400/1200 center crop',
    (pattern) => {
      const directUniforms = pattern.gpu!.buildUniforms!({
        ...gpuOptions({ ...DEFAULTS[pattern.name], granularity: 1 }),
        width: 400,
        height: 400,
      });
      const mulUniforms = pattern.gpu!.buildUniforms!({
        ...gpuOptions({ ...DEFAULTS[pattern.name], granularity: 3 }),
        width: 1200,
        height: 1200,
      });
      if (pattern === nematicDirectorDefectDrift) {
        expect(mulUniforms.u_directorSpacing).toBeCloseTo(
          directUniforms.u_directorSpacing as number,
          12,
        );
        for (const key of ['u_defectSeparation', 'u_coreRadius', 'u_defectSpatialScale']) {
          expect((mulUniforms[key] as number) * 1200, key).toBeCloseTo(
            (directUniforms[key] as number) * 400,
            12,
          );
        }
      } else {
        for (const key of ['u_nodePitch', 'u_particlePitch', 'u_chamberHalfWidth']) {
          expect(mulUniforms[key], key).toBeCloseTo(directUniforms[key] as number, 12);
        }
      }

      const direct = renderCenterCrop(pattern, 400, 1);
      const mul = renderCenterCrop(pattern, 1200, 3);
      const none = renderCenterCrop(pattern, 1200, 1);
      const div = renderCenterCrop(pattern, 1200, 1 / 3);
      const metrics = [
        ['gradient', gradientDensity],
        ['lag8', (rendered: Rendered) => lagContrast(rendered, 8)],
      ] as const;

      for (const [metricName, metric] of metrics) {
        const expected = metric(direct);
        const relativeError = (candidate: Rendered): number => (
          Math.abs(metric(candidate) - expected) / Math.max(1e-9, expected)
        );
        const mulError = relativeError(mul);
        const noneError = relativeError(none);
        const divError = relativeError(div);
        expect(mulError, `${pattern.name} ${metricName} MUL`).toBeLessThan(0.08);
        expect(mulError, `${pattern.name} ${metricName} vs NONE`)
          .toBeLessThan(noneError * 0.5);
        expect(mulError, `${pattern.name} ${metricName} vs DIV`)
          .toBeLessThan(divError * 0.5);
      }
    },
    33_000,
  );

  it('keeps each mechanism visually distinct from both named comparators', () => {
    const cases: Array<[PatternGenerator, PatternGenerator, PatternGenerator]> = [
      [acousticMetamaterialCells, labyrinth, circuitBoardTiles],
      [photonicCrystalDefectWaveguide, crystalLattice, hexGridNetwork],
      [nematicDirectorDefectDrift, vectorFieldQuiver, fingerprintRidgeDislocations],
      [acousticLevitationNodeDrift, chladniPlate, blinkingNodeGrid],
    ];
    for (const [pattern, firstComparator, secondComparator] of cases) {
      const subject = digest(render(pattern, DEFAULTS[pattern.name], 76, 58, 263));
      expect(subject).not.toBe(digest(render(firstComparator, undefined, 76, 58, 263)));
      expect(subject).not.toBe(digest(render(secondComparator, undefined, 76, 58, 263)));
    }
  });

  it('loads host-only lazy shaders with complete finite causal uniforms', async () => {
    const routes: Array<[PatternGenerator, Record<string, string>]> = [
      [nematicDirectorDefectDrift, {
        directorSpacing: 'u_directorSpacing',
        defectSeparation: 'u_defectSeparation',
        coreRadius: 'u_coreRadius',
        defectPhase: 'u_defectPhase',
        granularity: 'u_directorSpacing',
      }],
      [acousticLevitationNodeDrift, {
        nodeSpacing: 'u_nodePitch',
        particleDensity: 'u_particleDensity',
        trapStrength: 'u_trapStrength',
        nodePhase: 'u_nodePhase',
        granularity: 'u_particlePitch',
      }],
    ];

    for (const [pattern, controlRoutes] of routes) {
      expect(pattern.gpu?.programName).toBe(pattern.name);
      const source = await pattern.gpu!.loadFragSource();
      const code = stripGlslComments(source);
      expect(code).toContain('patternFragCoord()');
      expect(code).toContain('u_modActive == 0.0');
      expect(code).not.toContain('u_timeSec');
      expect(code).not.toMatch(/v_uv\s*\*\s*u_resolution/);
      const declared = [...code.matchAll(/uniform\s+float\s+(u_[A-Za-z0-9_]+)\s*;/g)]
        .map((match) => match[1])
        .sort();
      const baseline = pattern.gpu!.buildUniforms!(gpuOptions(DEFAULTS[pattern.name]));
      expect(Object.keys(baseline).sort()).toEqual(declared);
      expect(Object.values(baseline).every((value) => {
        const numbers = Array.isArray(value) ? value : [value];
        return numbers.length > 0 && numbers.every(Number.isFinite);
      })).toBe(true);
      expect(pattern.gpu!.buildUniforms!(gpuOptions(DEFAULTS[pattern.name]))).toEqual(baseline);

      for (const [control, uniform] of Object.entries(controlRoutes)) {
        const changed = pattern.gpu!.buildUniforms!(gpuOptions({
          ...DEFAULTS[pattern.name],
          [control]: CONTROL_CHANGES[pattern.name][control],
        }));
        expect(changed[uniform], `${pattern.name}.${control}`).not.toBe(baseline[uniform]);
      }
    }

    const nematicSource = stripGlslComments(await nematicDirectorDefectDrift.gpu!.loadFragSource());
    expect(nematicSource).toContain('0.5 * plusAngle - 0.5 * minusAngle');
    // `centroid` is an ES 3.00 interpolation qualifier, not a legal local
    // identifier. Pin the hardware-safe replacement found by the C2 audit.
    expect(nematicSource).toContain('vec2 pairCenter =');
    expect(nematicSource).not.toMatch(/\bvec2\s+centroid\b/);
    const levitationSource = stripGlslComments(await acousticLevitationNodeDrift.gpu!.loadFragSource());
    expect(levitationSource).toContain('mix(freePoint.x, nodeX, trapStrength)');
  });

  it('moves both CPU fallbacks and closes host and direct phase loops exactly', () => {
    for (const [pattern, phaseKey] of [
      [nematicDirectorDefectDrift, 'defectPhase'],
      [acousticLevitationNodeDrift, 'nodePhase'],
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
      expect(end[phaseKey]).toBe(start[phaseKey]);
      expect(digest(render(pattern, start, 80, 60, 281))).toBe(
        digest(render(pattern, end, 80, 60, 281)),
      );
      expect(digest(render(pattern, moving, 80, 60, 281))).not.toBe(
        digest(render(pattern, start, 80, 60, 281)),
      );
      expect(digest(render(pattern, { ...defaults, [phaseKey]: 0 }, 80, 60, 281))).toBe(
        digest(render(pattern, { ...defaults, [phaseKey]: TWO_PI }, 80, 60, 281)),
      );
    }
  });

  it('keeps production-resolved nematic quarter phases distinct in both frozen audit states', () => {
    const auditStates: ParamMap[] = [
      DEFAULTS[nematicDirectorDefectDrift.name],
      {
        directorSpacing: 18,
        defectSeparation: 0.59,
        coreRadius: 0.125,
        defectPhase: 1.5708,
        granularity: 1.45,
      },
    ];
    for (const baseParams of auditStates) {
      const args = {
        baseParams,
        modulations: nematicDirectorDefectDrift.defaultModulations,
        paramDefs: nematicDirectorDefectDrift.paramDefs,
        center: baseParams,
        durationSec: 4,
      };
      const quarter = resolveModulatedParams({ ...args, timeSec: 1 });
      const threeQuarter = resolveModulatedParams({ ...args, timeSec: 3 });
      expect(quarter.defectPhase).not.toBe(threeQuarter.defectPhase);
      const first = render(nematicDirectorDefectDrift, quarter, 128, 72, 4987);
      const second = render(nematicDirectorDefectDrift, threeQuarter, 128, 72, 4987);
      expect(digest(first)).not.toBe(digest(second));
      expect(materialPixelFraction(first, second)).toBeGreaterThan(0.02);
    }
  });
});
