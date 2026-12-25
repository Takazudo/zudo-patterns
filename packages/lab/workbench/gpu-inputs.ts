import {
  createNoise2D,
  createRandom,
  hashString,
  randomizeDefaults,
  getStaticParamKeys,
  shuffleArray,
  type ColorScheme,
  type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import type { Recipe } from './recipe.ts';

// What a pattern's shader gets, as described in packages/sdk/src/glsl/UNIFORMS.md.

export type UniformValue = number | readonly number[];

const PALETTE_SIZE = 8;

export const colorSchemeOf = ({ palette }: Pick<Recipe, 'palette'>): ColorScheme => ({
  id: 'lab:palette',
  name: 'Pattern Lab',
  palette: [...palette],
});

/**
 * The colours of the 8 shader slots. A `cyclic` pattern shuffles its colours
 * with the seed when it draws on the CPU, and its shader expects them in that
 * order. So this makes the same random draws in the same order as `generate()`.
 */
export function paletteSlots(
  pattern: Pick<PatternGenerator, 'paramDefs' | 'schemeMode' | 'cyclicReplay'>,
  recipe: Pick<Recipe, 'seed' | 'palette'>,
): string[] {
  const [background, ...others] = recipe.palette;
  if (pattern.schemeMode !== 'cyclic') {
    return Array.from({ length: PALETTE_SIZE }, (_, i) => recipe.palette[i % recipe.palette.length]);
  }
  const paramDefs = pattern.paramDefs ?? [];
  const rand = createRandom(hashString(recipe.seed));
  const options = { width: 0, height: 0, rand, colorScheme: colorSchemeOf(recipe) };
  randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
  if (pattern.cyclicReplay === 'noise2d') createNoise2D(rand);
  const shuffled = shuffleArray(others, rand);
  return [background, ...Array.from({ length: PALETTE_SIZE - 1 }, (_, i) => shuffled[i % shuffled.length])];
}

const channels = (hex: string) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255);

/** Never exactly 0, which would switch off the noise offset in some shaders. */
const seedUniform = (text: string) => ((hashString(text) ^ 0xdeadbeef) >>> 0) / 2 ** 32;

export function uniformsFor(
  pattern: PatternGenerator,
  recipe: Recipe,
  params: Record<string, number>,
): Record<string, UniformValue> {
  const { width, height, seed, timeSec } = recipe;
  const palette = paletteSlots(pattern, recipe).flatMap(channels);
  return {
    u_resolution: [width, height],
    u_timeSec: timeSec,
    u_seed: seedUniform(seed || pattern.name),
    ...Object.fromEntries(palette.map((value, i) => [`u_palette[${i}]`, value])),
    u_modActive: 0,
    // The lab neither moves, turns, skews nor crops a pattern.
    u_paramTranslate: [0, 0],
    u_paramRotate: [1, 0, 0, 1],
    u_paramSkew: [0, 0],
    u_paramUseTranslate: 0,
    u_paramCenter: [width / 2, height / 2],
    u_paramCrop: [0, 0, 1, 1],
    ...pattern.gpu?.buildUniforms?.({
      width,
      height,
      rand: () => 0,
      colorScheme: colorSchemeOf(recipe),
      params,
      timeSec,
      frameIndex: Math.floor(timeSec * (pattern.animatable?.defaultFps ?? 30) + 1e-9),
    }),
  };
}

/** Its message says everything. The place in the lab's code that threw it is of no use. */
export class ShaderError extends Error {}

/** The log of the shader compiler, followed by the lines it complains about. */
export function describeShaderError(log: string, source: string): string {
  const lines = source.split('\n');
  const numbers = [...log.matchAll(/^(?:ERROR|WARNING): \d+:(\d+)/gm)].map(([, line]) => Number(line));
  const near = new Set(numbers.slice(0, 5).flatMap((line) => [line - 2, line - 1, line, line + 1, line + 2]));
  const excerpt = [...near]
    .filter((line) => line >= 1 && line <= lines.length)
    .sort((a, b) => a - b)
    .map((line) => `${numbers.includes(line) ? '>' : ' '} ${String(line).padStart(4)}  ${lines[line - 1]}`);
  // Chromium ends the log with a zero byte.
  const message = log.replaceAll('\0', '').trim() || 'The graphics driver gave no reason.';
  return ['The shader does not compile.', message, ...(excerpt.length > 0 ? ['', ...excerpt] : [])].join('\n');
}
