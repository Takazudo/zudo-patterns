import type { PatternInfo } from './protocol.ts';
import { fitRecipe, parseRecipe, type Recipe } from './recipe.ts';

export interface Fixture {
  id: string;
  recipe: Recipe;
  /** Small PNG as a data URL. */
  thumbnail: string;
}

interface Saved {
  /** Patterns opened by name, on top of the changed ones. */
  opened: string[];
  fixtures: Fixture[];
  recipes: Record<string, Recipe>;
}

const KEY = 'pattern-lab-workspace';
const MAX_FIXTURES = 48;

/**
 * What the page remembers in this browser. Every write starts from what is
 * stored now, so two tabs do not erase each other's work.
 */
export class Workspace {
  private state: Saved;
  private changedRecipes: Record<string, Recipe> = {};
  private readonly storage: Pick<Storage, 'getItem' | 'setItem'>;

  constructor(storage: Pick<Storage, 'getItem' | 'setItem'>) {
    this.storage = storage;
    this.state = this.read();
  }

  get opened(): readonly string[] {
    return this.state.opened;
  }

  get fixtures(): readonly Fixture[] {
    return this.state.fixtures;
  }

  /** The last inputs used for a pattern, without pins that no longer fit. */
  recipeFor({ slug, paramDefs }: Pick<PatternInfo, 'slug' | 'paramDefs'>): Recipe | null {
    const known = this.changedRecipes[slug] ?? this.state.recipes[slug];
    return known ? fitRecipe(known, paramDefs).recipe : null;
  }

  /** Kept in memory until `save()`, because it changes with every slider step. */
  setRecipe(recipe: Recipe): void {
    this.changedRecipes[recipe.pattern] = structuredClone(recipe);
  }

  // Each of these returns false when the browser refused to store the change.

  save(): boolean {
    return this.write((saved) => saved);
  }

  addFixture(fixture: Fixture): boolean {
    return this.write((saved) => {
      if (saved.fixtures.length >= MAX_FIXTURES)
        throw new Error(`There are already ${MAX_FIXTURES} fixtures. Delete one first.`);
      return { ...saved, fixtures: [fixture, ...saved.fixtures] };
    });
  }

  removeFixture(id: string): boolean {
    return this.write((saved) => ({ ...saved, fixtures: saved.fixtures.filter((fixture) => fixture.id !== id) }));
  }

  open(slug: string): boolean {
    return this.write((saved) => ({ ...saved, opened: [...new Set([...saved.opened, slug])] }));
  }

  forget(slug: string): boolean {
    return this.write((saved) => ({ ...saved, opened: saved.opened.filter((name) => name !== slug) }));
  }

  private write(change: (saved: Saved) => Saved): boolean {
    const saved = this.read();
    const next = change({ ...saved, recipes: { ...saved.recipes, ...this.changedRecipes } });
    try {
      this.storage.setItem(KEY, JSON.stringify(next));
    } catch {
      return false;
    }
    this.state = next;
    this.changedRecipes = {};
    return true;
  }

  /** Never throws. Damaged entries are dropped. */
  private read(): Saved {
    let value: Record<string, unknown> = {};
    try {
      value = (JSON.parse(this.storage.getItem(KEY) ?? '{}') ?? {}) as Record<string, unknown>;
    } catch {
      // Blocked or damaged storage: start empty.
    }
    const list = (entry: unknown): unknown[] => (Array.isArray(entry) ? entry : []);
    return {
      opened: list(value.opened).filter((slug) => typeof slug === 'string'),
      fixtures: list(value.fixtures).flatMap(readFixture),
      recipes: Object.fromEntries(
        Object.entries((value.recipes ?? {}) as Record<string, unknown>).flatMap(([slug, recipe]) => {
          const parsed = readRecipe(recipe);
          return parsed ? [[slug, parsed]] : [];
        }),
      ),
    };
  }
}

function readRecipe(value: unknown): Recipe | null {
  try {
    return parseRecipe(value);
  } catch {
    return null;
  }
}

function readFixture(value: unknown): Fixture[] {
  const { id, recipe, thumbnail } = (value ?? {}) as Record<string, unknown>;
  const parsed = readRecipe(recipe);
  if (!parsed || typeof id !== 'string') return [];
  if (typeof thumbnail !== 'string' || !thumbnail.startsWith('data:image/png;base64,')) return [];
  return [{ id, recipe: parsed, thumbnail }];
}
