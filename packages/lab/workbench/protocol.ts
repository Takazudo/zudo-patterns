import type { AnimatableMeta, ParamDef } from '@takazudo/zudo-patterns-sdk';

/** What the workbench server and its page send each other. */

/** What a pattern's file says about itself. */
export interface PatternMeta {
  displayName: string;
  description: string;
  paramDefs: readonly ParamDef[];
  animatable?: AnimatableMeta;
  gpu: boolean;
}

export interface PatternInfo extends PatternMeta {
  slug: string;
  /** Relative to the repository root. */
  sourcePath: string;
  registered: boolean;
  /** Why the file could not be loaded. */
  error?: string;
}

/** What the generated data files of the series say about a registered pattern. */
export interface LibraryEntry {
  createdDate?: string | null;
  updatedDate?: string | null;
  slug: string;
  displayName: string;
  /** Display name of its family. Empty when the data files do not know the pattern yet. */
  family: string;
  animated: boolean;
}

export interface Catalog {
  /** The patterns changed on this branch, or the ones named on the command line. */
  patterns: PatternInfo[];
  /** Every registered pattern, by slug. */
  library: LibraryEntry[];
  /** Display names of all families, in the order of the series. */
  families: string[];
  /** Why some patterns are missing from the list. */
  listError?: string;
}

export interface SourceText {
  path: string;
  content: string;
}
