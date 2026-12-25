import {
  createRandom,
  getEffectiveParams,
  getStaticParamKeys,
  hashString,
  type ParamDef,
} from '@takazudo/zudo-patterns-sdk';
import type { PatternInfo } from './protocol.ts';

/** Everything needed to draw one picture again. */
export interface Recipe {
  schemaVersion: 1;
  pattern: string;
  seed: string;
  width: number;
  height: number;
  /** Background first. */
  palette: string[];
  /** Pinned values only. The seed decides every other control. */
  params: Record<string, number>;
  timeSec: number;
}

export const MIN_SIDE = 32;
export const MAX_SIDE = 2048;
export const MAX_COLORS = 8;

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function accepts(def: ParamDef, value: number): boolean {
  switch (def.type) {
    case 'slider':
      return value >= def.min && value <= def.max;
    case 'select':
      return def.options.some((option) => option.value === value);
    case 'toggle':
      return value === 0 || value === 1;
  }
}

/** Validate a recipe from a file or from browser storage. Throws with a readable reason. */
export function parseRecipe(value: unknown, info?: Pick<PatternInfo, 'slug' | 'paramDefs'>): Recipe {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('A recipe is a JSON object.');
  const recipe = value as Partial<Record<keyof Recipe, unknown>>;
  const { pattern, seed, width, height, palette, params, timeSec } = recipe;
  if (recipe.schemaVersion !== 1) throw new Error('Unknown recipe version.');
  if (typeof pattern !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(pattern)) throw new Error('Not a pattern slug.');
  if (info && pattern !== info.slug) throw new Error(`This recipe is for "${pattern}".`);
  if (typeof seed !== 'string' || seed.length > 512) throw new Error('The seed must be text of at most 512 characters.');
  const isSide = (side: unknown): side is number =>
    Number.isInteger(side) && (side as number) >= MIN_SIDE && (side as number) <= MAX_SIDE;
  if (!isSide(width) || !isSide(height)) throw new Error(`Width and height must be ${MIN_SIDE} to ${MAX_SIDE}.`);
  if (
    !Array.isArray(palette) ||
    palette.length < 2 ||
    palette.length > MAX_COLORS ||
    !palette.every((color) => typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color))
  )
    throw new Error(`A palette needs 2 to ${MAX_COLORS} colours written as #rrggbb.`);
  if (!params || typeof params !== 'object' || Array.isArray(params)) throw new Error('params must be an object.');
  const entries = Object.entries(params);
  for (const [key, pinned] of entries) {
    const def = info?.paramDefs.find((candidate) => candidate.key === key);
    if (info && !def) throw new Error(`Unknown control: ${key}`);
    if (!isFiniteNumber(pinned) || (def && !accepts(def, pinned))) throw new Error(`Value out of range: ${key}`);
  }
  if (!isFiniteNumber(timeSec) || timeSec < 0) throw new Error('timeSec must be zero or more.');
  return {
    schemaVersion: 1,
    pattern,
    seed,
    width,
    height,
    palette: [...palette],
    params: Object.fromEntries(entries),
    timeSec,
  };
}

/** Drop the pins that a pattern no longer accepts, for example after a control was renamed. */
export function fitRecipe(recipe: Recipe, paramDefs: readonly ParamDef[]): { recipe: Recipe; dropped: string[] } {
  const fits = ([key, value]: [string, number]) => paramDefs.some((def) => def.key === key && accepts(def, value));
  const pins = Object.entries(recipe.params);
  return {
    recipe: { ...structuredClone(recipe), params: Object.fromEntries(pins.filter(fits)) },
    dropped: pins.filter((pin) => !fits(pin)).map(([key]) => key),
  };
}

/** A seed can land a rounding error beyond a slider's end, which a pin may not. */
export function pinnableValue(def: ParamDef, value: number): number {
  return def.type === 'slider' ? Math.min(def.max, Math.max(def.min, value)) : value;
}

/** The value of every control: pins first, then what the seed gives. */
export function effectiveParams(paramDefs: readonly ParamDef[], recipe: Recipe): Record<string, number> {
  const defs = [...paramDefs];
  return {
    ...getEffectiveParams(hashString(recipe.seed), defs, createRandom, getStaticParamKeys(defs)),
    ...recipe.params,
  };
}

/** Same recipe, same key, whatever order the pins were set in. */
export function recipeKey(recipe: Recipe): string {
  return JSON.stringify({ ...recipe, params: Object.entries(recipe.params).sort(([a], [b]) => (a < b ? -1 : 1)) });
}
