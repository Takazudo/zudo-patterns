import type { ParamDef, PatternOptions, SelectParamDef, SliderParamDef } from './types.js';

/**
 * Seed-randomize-all model (pgen#3468). Whether a slider participates in
 * seed-randomization when no explicit `keysToRandomize` list is provided.
 *
 * Randomize-seed varies EVERY slider by default — including `granularity: true`
 * sliders (pgen#3474). The per-param UI "FIX" toggle is the user's pin (folded into
 * `options.params`, honored downstream). The legacy per-param `seedRandomize:
 * false` opt-out and the historical `granularity: true` zero-draw exclusion are
 * BOTH ignored for randomization — hidden dev-level exclusions contradict the
 * "seed changes everything" mental model and left users unable to see which
 * params were secretly held out.
 *
 * NOTE: `granularity: true` still MATTERS — it marks the per-pattern zoom knob
 * used by the render-path oversample compensation (`getGranularityParamKey`).
 * This predicate changes only its RANDOMIZATION behavior, not that identity.
 * Byte-stability BETWEEN builds is intentionally dropped (dev phase); within a
 * build the same seed still renders identically.
 */
export function sliderIsRandomized(_slider: SliderParamDef): boolean {
  return true;
}

/**
 * Seed-randomize-all model (pgen#3468). Whether a select param participates in
 * seed-randomization when no explicit `keysToRandomize` list is provided.
 *
 * Selects now seed-randomize by DEFAULT, like sliders — the legacy opt-in
 * (`seedRandomize: true`) and the `seedRandomize: false` opt-out are both
 * ignored. FIX pins a select exactly as it pins a slider (via `options.params`).
 */
export function selectIsRandomized(_select: SelectParamDef): boolean {
  return true;
}

/**
 * pgen#2057 drift-center discriminator (Modulation Tweak epic pgen#2726).
 *
 * Identifies the legacy drift/motion-COORDINATE sliders introduced by the
 * unify migrators (e.g. `noiseOffsetX/Y`, `turbOffsetX/Y`, `scrollOffset`,
 * `layerRotation`, `layerTranslation`, `pulsePhase`): a symmetric signed OFFSET
 * centered at the origin — `defaultValue === 0` with a symmetric range
 * (`min === -max`, `max > 0`). These must center their modulation on `0`
 * (their `defaultValue`), NOT on a seed-random value, or the default LFO drift
 * preset would oscillate around a random point in noise space and break pgen#2057
 * drift parity.
 *
 * This discriminator identifies motion-offset sliders by their symmetric
 * signed range and origin defaultValue. An ordinary seed-randomized slider (e.g. Ring Size,
 * `lineSpacing`) must keep centering on its seed-effective value. Empirically
 * (verified against the registry) every slider bound by a pattern's
 * `defaultModulations` matches this symmetric-offset signature, and no other
 * slider that this captures regresses (the few non-preset offset sliders it
 * also matches — e.g. `centerOffsetX/Y` — already centered on 0 before this
 * change, so the behavior is unchanged for them).
 *
 * NOTE: this is deliberately NOT `modulationProfile`-based. A param's profile
 * (smooth/stepped/structural/granularity) describes HOW it quantizes when
 * driven, not whether its center is an origin-anchored offset.
 */
export function isMotionOffsetSlider(d: SliderParamDef): boolean {
  return d.defaultValue === 0 && d.max > 0 && d.min === -d.max;
}

/**
 * Build the `keysToRandomize` list for `getEffectiveParams` that captures the
 * "static" (seed-randomized, non-motion-offset) params. Used by the viewer's
 * `displayParams` and modulation-center derivation to:
 *  - Include all seed-randomized ordinary sliders (for the static center).
 *  - Include seed-randomized selects (so displayParams mirrors generate()).
 *  - Exclude legacy drift/motion-OFFSET sliders (they center on their 0
 *    defaultValue, not a seed-random offset — pgen#2057 drift parity). This carve-
 *    out is keyed off the symmetric-offset signature (`isMotionOffsetSlider`).
 *
 * Single source of truth: extracted so tab-content.tsx and modulation-center.ts
 * do not independently re-implement the same rule. (pgen#2441)
 */
export function getStaticParamKeys(paramDefs: ParamDef[]): string[] {
  return paramDefs
    .filter((d) => {
      if (d.type === 'slider') return sliderIsRandomized(d as SliderParamDef) && !isMotionOffsetSlider(d as SliderParamDef);
      if (d.type === 'select') return selectIsRandomized(d as SelectParamDef);
      return false;
    })
    .map((d) => d.key);
}

/**
 * Generate random values for slider/select params when the user hasn't
 * explicitly set them. This adds seed-based diversity so each seed produces
 * visually distinct output.
 *
 * ## PRNG draw contract (unified with `getEffectiveParams`)
 *
 * Always iterates ALL `paramDefs` in order, consuming one draw for EVERY
 * seed-randomized def regardless of whether its key lands in the result:
 *   - slider → 1 draw (every slider seed-randomizes now, incl. granularity; pgen#3474).
 *   - select → 1 draw (all selects seed-randomize now, pgen#3468).
 *   - toggle → ZERO draws.
 *
 * `keysToRandomize` controls ONLY what lands in the result, NEVER what draws:
 *   - When omitted, every seed-randomized def writes its drawn value.
 *   - When provided, only keys in the list write their drawn value; every other
 *     seed-randomized def STILL consumes its draw (keeping the PRNG stream
 *     stable) but resolves to `defaultValue` (i.e. the key is simply not written
 *     into `params`, so downstream `getParam` falls back to the default).
 *
 * The draw is consumed BEFORE the "user already set this param" check, so
 * toggling a param on/off never desyncs the stream.
 *
 * This makes `randomizeDefaults` and `getEffectiveParams` symmetric BY
 * CONSTRUCTION: same `paramDefs`, same draw predicate, same draw order, same
 * `keysToRandomize` semantics → identical resolved values from the same seed
 * on the CPU `generate()` path and the viewer `displayParams` / GPU
 * `buildUniforms` path. (pgen#2441 added select randomization + the
 * `seedRandomize:false` flag; the prng-parity unification removed the former
 * explicit-list draw-skew that diverged the two paths.)
 */
export function randomizeDefaults(
  options: PatternOptions,
  paramDefs: ParamDef[],
  rand: () => number,
  keysToRandomize?: string[],
): PatternOptions {
  let modified = false;
  const newParams: Record<string, number> = { ...options.params };
  const randomizeSet = keysToRandomize ? new Set(keysToRandomize) : null;

  for (const def of paramDefs) {
    if (def.type === 'slider') {
      const slider = def as SliderParamDef;
      // Every slider seed-randomizes now (pgen#3474) — this guard is a no-op for
      // sliders, kept for structural symmetry with the select/toggle branches.
      if (!sliderIsRandomized(slider)) continue;
      // Consume one draw for PRNG stability (drawn for ALL seed-randomized
      // sliders, even when the key is not in keysToRandomize).
      const randomValue = rand();
      // When a key list is provided and this slider is NOT in it, leave it at
      // defaultValue (don't write) — but the draw above was still consumed.
      if (randomizeSet && !randomizeSet.has(def.key)) continue;
      // Skip write if user explicitly set this param (draw already consumed).
      if (options.params != null && Object.hasOwn(options.params, def.key)) continue;
      const raw = slider.min + randomValue * (slider.max - slider.min);
      const steps = Math.round((raw - slider.min) / slider.step);
      newParams[def.key] = slider.min + steps * slider.step;
      modified = true;
    } else if (def.type === 'select') {
      const select = def as SelectParamDef;
      // Non-randomized selects → zero draws.
      if (!selectIsRandomized(select)) continue;
      // Consume one draw for PRNG stability.
      const randomValue = rand();
      if (randomizeSet && !randomizeSet.has(def.key)) continue;
      if (options.params != null && Object.hasOwn(options.params, def.key)) continue;
      // Clamp guards a caller-supplied PRNG whose range is inclusive of 1
      // (our createRandom is [0,1), but createRandFn/rand are injectable).
      const idx = Math.min(Math.floor(randomValue * select.options.length), select.options.length - 1);
      newParams[def.key] = select.options[idx].value;
      modified = true;
    }
    // Toggles: zero draws.
  }

  return modified ? { ...options, params: newParams } : options;
}

/**
 * Compute the effective (seed-randomized) param values for display in the UI.
 * Creates a throwaway PRNG from the same seed to produce identical values
 * to what randomizeDefaults would compute inside generate().
 *
 * ## PRNG draw contract (unified with `randomizeDefaults`)
 *
 * Always iterates ALL `paramDefs` in order, consuming one draw for each
 * seed-randomized def (every slider — incl. granularity; every select).
 * `seedRandomize` and the granularity zero-draw exclusion are ignored (pgen#3468, pgen#3474).
 *
 * `keysToRandomize` controls ONLY what lands in the result, NEVER what draws:
 * when provided, only those keys take their drawn value — every other param
 * takes its `defaultValue` — but draws are STILL consumed for all
 * seed-randomized defs to keep the PRNG stream stable. This is IDENTICAL to
 * `randomizeDefaults` (same draw predicate, same draw order, same
 * `keysToRandomize` semantics) so the two functions resolve the same value for
 * every param from the same seed.
 *
 * Seed-randomize-all model (pgen#3468, pgen#3474):
 *  - Sliders: one draw each (every slider seed-randomizes, incl. granularity;
 *    `seedRandomize` and the granularity zero-draw exclusion are both ignored).
 *  - Selects: one draw picks an option index (all selects seed-randomize now).
 *  - Toggles: always take `defaultValue`, ZERO draws (unchanged).
 */
export function getEffectiveParams(
  seed: number,
  paramDefs: ParamDef[],
  createRandFn: (seed: number) => () => number,
  keysToRandomize?: string[],
): Record<string, number> {
  const rand = createRandFn(seed);
  const randomizeSet = keysToRandomize ? new Set(keysToRandomize) : null;

  const result: Record<string, number> = {};

  for (const def of paramDefs) {
    if (def.type === 'slider') {
      const slider = def as SliderParamDef;

      // Every slider seed-randomizes now (pgen#3474) — this guard is a no-op for
      // sliders, kept symmetric with the randomizeDefaults twin.
      if (!sliderIsRandomized(slider)) {
        result[def.key] = slider.defaultValue;
        continue;
      }

      // Consume one draw for PRNG stability (symmetric with randomizeDefaults
      // default path — draws for all seed-randomized sliders regardless of
      // whether the value lands in the result).
      const randomValue = rand();

      // When a key list is provided and this slider is NOT in it, take defaultValue.
      if (randomizeSet && !randomizeSet.has(def.key)) {
        result[def.key] = slider.defaultValue;
        continue;
      }

      const raw = slider.min + randomValue * (slider.max - slider.min);
      const steps = Math.round((raw - slider.min) / slider.step);
      result[def.key] = slider.min + steps * slider.step;
    } else if (def.type === 'select') {
      const select = def as SelectParamDef;

      if (!selectIsRandomized(select)) {
        // Non-randomized select: zero draws, always defaultValue.
        result[def.key] = select.defaultValue;
        continue;
      }

      // Randomized select: consume one draw.
      const randomValue = rand();

      // When a key list is provided and this select is NOT in it, take defaultValue.
      if (randomizeSet && !randomizeSet.has(def.key)) {
        result[def.key] = select.defaultValue;
        continue;
      }

      // Clamp guards a caller-supplied PRNG whose range is inclusive of 1
      // (our createRandom is [0,1), but createRandFn/rand are injectable).
      const idx = Math.min(Math.floor(randomValue * select.options.length), select.options.length - 1);
      result[def.key] = select.options[idx].value;
    } else {
      // toggle: always defaultValue, zero draws.
      result[def.key] = def.defaultValue;
    }
  }

  return result;
}
