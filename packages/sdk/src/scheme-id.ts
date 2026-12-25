/**
 * Scheme identity helpers.
 *
 * Every color scheme — built-in or user-authored — carries a stable id of the
 * form `builtin:<slug>` or `user:<uuid>`. This module is the single source of
 * truth for parsing, validating, and constructing those ids.
 */

/** Branded scheme id. Format: `builtin:<slug>` or `user:<uuid>`. */
export type SchemeId = string;

/**
 * Validation pattern for any scheme id. Slug after the prefix is restricted to
 * lowercase alphanumerics and dashes — keeps urls/db keys clean and matches
 * the output of {@link normalizeBuiltinName}.
 */
export const SCHEME_ID_PATTERN = /^(builtin|user):[a-z0-9-]+$/;

/** Returns true when the id starts with the `builtin:` prefix. */
export function isBuiltinSchemeId(id: string): boolean {
  return typeof id === 'string' && id.startsWith('builtin:');
}

/** Returns true when the id starts with the `user:` prefix. */
export function isUserSchemeId(id: string): boolean {
  return typeof id === 'string' && id.startsWith('user:');
}

/**
 * Normalize a built-in display name to a kebab-case slug.
 *
 * Steps:
 *   1. Lowercase
 *   2. Collapse runs of whitespace/underscore to a single dash
 *   3. Strip any character that is not [a-z0-9-]
 *   4. Collapse runs of dashes and trim leading/trailing dashes
 *
 * Examples:
 *   "Dracula"            -> "dracula"
 *   "Mod 1"              -> "mod-1"
 *   "Catppuccin Mocha"   -> "catppuccin-mocha"
 *   "TokyoNight Storm"   -> "tokyonight-storm"
 */
export function normalizeBuiltinName(displayName: string): string {
  return displayName
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Build a built-in scheme id from a display name. */
export function makeBuiltinSchemeId(displayName: string): SchemeId {
  return `builtin:${normalizeBuiltinName(displayName)}`;
}

/** Build a user scheme id from a uuid. The uuid is lowercased so the result matches SCHEME_ID_PATTERN ([a-z0-9-]). */
export function makeUserSchemeId(uuid: string): SchemeId {
  return `user:${uuid.toLowerCase()}`;
}
