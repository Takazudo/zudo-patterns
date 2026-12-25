#!/usr/bin/env node
/**
 * Animated-pattern lint — enforces the GLSL animated-pattern contract.
 *
 * Defined in: docs/animated-pattern-contract.md
 *
 * ## Rules implemented
 *
 *   zoom-must-be-honoured
 *     Every animatable pattern must honor zoom in both its CPU generate() and
 *     its GPU buildUniforms() (if present). The S9 / flow-particles bug (pgen#1300)
 *     was exactly this: buildUniforms() ignored zoom, so the slider had no effect.
 *
 *     Post-pgen#2095 (Pattern Granularity Refactor) there is no `options.zoom` field
 *     anymore — zoom is honored via a per-pattern GRANULARITY control instead.
 *     A paramDef is recognised as a granularity control in TWO ways:
 *
 *       (1) Inline flat paramDef literal carrying `granularity: true` (B-type)
 *           OR whose `label` contains "Granularity" (A-type, e.g.
 *           'Frequency (Granularity)'). Its declared `key` (frequency,
 *           noiseScale, cellSize, gridDensity, …) is the granularity key.
 *
 *       (2) A `granularityParam(...)` helper call (packages/sdk/src/setup.ts).
 *           The helper returns the canonical SliderParamDef { key: 'granularity',
 *           label: 'Granularity', granularity: true, … }. A bare granularityParam()
 *           — or one whose overrides literal (e.g. { modulatable: true } or
 *           { label: 'Scale' }) omits `key` — declares the canonical key
 *           'granularity'. A `key: '…'` override inside the overrides literal
 *           renames it, so that key is used instead. This is the dominant
 *           convention across the generators package (100+ call sites); the
 *           lint MUST recognise it or it false-flags every helper-declared
 *           pattern (pgen#2348 / pgen#2361).
 *
 *     So a body "honors zoom" if it references `options.zoom` (legacy, kept for
 *     back-compat) OR any granularity-control key as a word. NOTE: this proves
 *     the convention marker is present AND a granularity key is referenced in
 *     the render fn — it does NOT prove the value is actually folded into the
 *     render math (static analysis can't).
 *
 *   no-silent-slider-bypass
 *     Warn when a paramDef-declared param is read inside an Object.hasOwn()
 *     guard without a LINT-ALLOW escape hatch. This is the pulsing-dot-grid
 *     smell: the slider's declared defaultValue is bypassed by a hash-derived
 *     constant unless the user has explicitly touched the slider.
 *
 *   frameIndex-or-timeSec-required
 *     Animatable patterns must reference frameIndex or timeSec for motion
 *     (not advance rand() for motion). Source-level check only.
 *
 *     Post-pgen#2055 (Param-Modulation unification) some patterns drive motion via
 *     a modulatable playhead param the host resolves via resolveModulatedParams()
 *     BEFORE generate() runs, so the pattern SOURCE never names frameIndex/timeSec.
 *     There is no uniform marker distinguishing a motion-carrier param from any
 *     other modulatable param, so these patterns are allowlisted (HOST_RESOLVED_MOTION:
 *     noren, bouncy-balls, ping-pong) until an owner-standardized convention lands
 *     (pgen#2227 / pgen#2240).
 *
 * ## Escape hatches
 *
 *   // LINT-ALLOW: no-silent-slider-bypass <reason>
 *     Placed on the same line as the Object.hasOwn() call, suppresses the
 *     no-silent-slider-bypass warning for that specific occurrence.
 *
 * ## Usage
 *
 *   node scripts/lint-animated-patterns.mjs
 *   # exit 0 = clean; exit 1 = violations
 */

import { readFileSync, readdirSync, existsSync } from 'fs';
import { join, basename } from 'path';
import { fileURLToPath } from 'url';
import { dirname } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const PATTERNS_DIR = join(__dirname, '..', 'packages', 'patterns', 'src', 'patterns');

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Read a file as a string. Returns null if the file does not exist. */
function readFile(path) {
  if (!existsSync(path)) return null;
  return readFileSync(path, 'utf8');
}

/**
 * Strip TypeScript block and line comments from source text.
 * Replaces each comment with whitespace of the SAME LENGTH so character
 * offsets in the stripped string match the original source exactly.
 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length))
    .replace(/\/\/[^\n]*/g, (m) => ' '.repeat(m.length));
}

/**
 * Check whether `src` contains a reference to zoom.
 * Accepts: options.zoom, const { zoom } =, let { zoom } =, destructuring, etc.
 */
function referencesZoom(src) {
  const stripped = stripComments(src);
  return /\boptions\.zoom\b/.test(stripped) ||
    /\{\s*[^}]*\bzoom\b[^}]*\}\s*=\s*options/.test(stripped) ||
    /\bconst\s+zoom\b/.test(stripped) ||
    /\blet\s+zoom\b/.test(stripped) ||
    /\{\s*zoom\b/.test(stripped);
}

/**
 * Extract the granularity-control keys declared in a pattern source.
 *
 * Post-pgen#2095 (Pattern Granularity Refactor) zoom is honored via a per-pattern
 * granularity control rather than a global `options.zoom`. Two declaration
 * styles are recognised (see the header block for the full convention):
 *
 *   (1) Inline flat paramDef literal carrying `granularity: true` (B-type) or a
 *       label containing "Granularity" (A-type) → its `key` is a granularity key.
 *   (2) A `granularityParam(...)` helper call → declares the canonical key
 *       'granularity', unless its overrides literal contains a `key: '…'`
 *       override (then that key is used).
 *
 * paramDef object literals are flat (no nested braces), so a non-nested
 * `{ … }` span captures one whole paramDef (or one helper's overrides literal)
 * even across newlines. Comments are stripped first so a stray "Granularity" in
 * a comment cannot create a key.
 */
function parseGranularityKeys(src) {
  const stripped = stripComments(src);
  const keys = new Set();
  // (1) Inline flat paramDef object literals: { ... key: 'x' ... }. paramDefs
  //     have no nested braces. The overrides literal passed to granularityParam()
  //     also matches here but has no own `key:` field in practice, so it is
  //     skipped by the `if (!keyMatch) continue` guard — style (2) handles it.
  const objectRe = /\{[^{}]*\}/g;
  let m;
  while ((m = objectRe.exec(stripped)) !== null) {
    const obj = m[0];
    const keyMatch = /\bkey:\s*['"]([^'"]+)['"]/.exec(obj);
    if (!keyMatch) continue;
    if (/\bgranularity:\s*true\b/.test(obj) || /Granularity/.test(obj)) keys.add(keyMatch[1]);
  }
  // (2) granularityParam([overrides]) helper calls — the dominant convention.
  //     Canonical key is 'granularity' unless the (flat) overrides literal
  //     supplies a `key: '…'` override. Optional whitespace/newlines tolerated.
  const helperRe = /\bgranularityParam\s*\(\s*(\{[^{}]*\})?\s*\)/g;
  while ((m = helperRe.exec(stripped)) !== null) {
    const overrides = m[1];
    const keyOverride = overrides && /\bkey:\s*['"]([^'"]+)['"]/.exec(overrides);
    keys.add(keyOverride ? keyOverride[1] : 'granularity');
  }
  return keys;
}

/**
 * Check whether a function body honors zoom: either the legacy `options.zoom`
 * reference (kept for back-compat) OR a reference to any granularity-control key
 * (post-pgen#2095 convention) as a word. Comments are stripped before the word test
 * so a granularity key mentioned only in a comment does not count.
 */
function honorsZoom(body, granularityKeys, src = null) {
  if (referencesZoomDirectly(body, granularityKeys)) return true;
  if (src === null) return false;
  // One level of same-file helper delegation (pgen#5892: halftone's generate() and
  // buildUniforms() both resolve granularity through resolveHalftoneLattice()).
  const stripped = stripComments(body);
  const callRe = /\b([A-Za-z_$][\w$]*)\s*\(/g;
  const seen = new Set();
  let m;
  while ((m = callRe.exec(stripped)) !== null) {
    const name = m[1];
    if (seen.has(name)) continue;
    seen.add(name);
    const helperBody = extractNamedFunctionBody(src, name);
    if (helperBody !== null && referencesZoomDirectly(helperBody, granularityKeys)) return true;
  }
  return false;
}

/**
 * Body of a same-file `function name(...)` declaration. Unlike
 * extractFunctionBody, skips the parameter list and a `: { … }` return-type
 * literal so the brace-balanced span is the real body.
 */
function extractNamedFunctionBody(src, name) {
  const stripped = stripComments(src);
  const m = new RegExp(`\\bfunction\\s+${name}\\s*\\(`).exec(stripped);
  if (!m) return null;
  const skipBalanced = (i, open, close) => {
    let depth = 0;
    for (; i < stripped.length; i++) {
      if (stripped[i] === open) depth++;
      else if (stripped[i] === close && --depth === 0) return i + 1;
    }
    return -1;
  };
  let i = skipBalanced(m.index + m[0].length - 1, '(', ')');
  if (i === -1) return null;
  while (/\s/.test(stripped[i] ?? '')) i++;
  if (stripped[i] === ':') {
    i++;
    while (/\s/.test(stripped[i] ?? '')) i++;
    if (stripped[i] === '{') i = skipBalanced(i, '{', '}');
    if (i === -1) return null;
  }
  const start = stripped.indexOf('{', i);
  if (start === -1) return null;
  const end = skipBalanced(start, '{', '}');
  return end === -1 ? null : src.slice(start, end);
}

function referencesZoomDirectly(body, granularityKeys) {
  if (referencesZoom(body)) return true;
  const stripped = stripComments(body);
  for (const key of granularityKeys) {
    const re = new RegExp('\\b' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b');
    if (re.test(stripped)) return true;
  }
  return false;
}

/**
 * Check whether a source region references frameIndex or timeSec (for motion).
 */
function referencesTimeOrFrame(src) {
  const stripped = stripComments(src);
  return /\bframeIndex\b/.test(stripped) || /\btimeSec\b/.test(stripped);
}

// Post-pgen#2055 motion unification: these patterns drive motion via a modulatable
// playhead param (swayPhase / simPhase / playhead) that the host resolves via
// resolveModulatedParams() BEFORE generate() runs, so the pattern SOURCE never
// names frameIndex/timeSec. There is no uniform marker distinguishing a motion-
// carrier param from any other modulatable param, so robust detection needs an
// owner-standardized convention (not yet defined — see pgen#2227 / pgen#2240). Allowlisted
// until that convention lands.
//
// The pgen#2521-origin patterns below use the same host-resolved model: a modulatable
// `phase` param + a sawtooth-LFO defaultModulations preset, with no time math in
// the shader (unlike the pgen#2522/pgen#2558 patterns, whose frag boilerplate happens to
// name u_timeSec in a comment). They carry no frameIndex/timeSec token, so they
// belong here rather than gaming the regex with a dead comment.
const HOST_RESOLVED_MOTION = new Set([
  'noren',
  'bouncy-balls',
  'ping-pong',
  'barber-shimmer',
  'electric',
  'gradient-mesh',
  'liquid-swirl',
  'lissajous-grid',
  'moire-spin',
  'nebula',
  'rotating-squares',
  'scanline-glitch',
  'triangle-weave',
  'watercolor-bleed',
  'wave-grid',
  // pgen#2944 checks-plaids host-resolved-phase animated twins (basic-145). Each
  // drives motion via a modulatable phase param (slide / swap / phase / march /
  // breathe / sweep / fade) + an LFO defaultModulations preset, with no time
  // math in the .frag. Allowlisted here rather than carrying a dead u_timeSec
  // comment to game the regex (per the header note above).
  'check-glide-shift',
  'check-swap-flash',
  'check-ripple-warp',
  'check-diagonal-crawl',
  'check-scale-breathe',
  'check-gleam-shimmer',
  'gingham-fade-weave',
  'tartan-glide-shift',
  // pgen#2934 triangles-diamonds host-resolved-phase animated twins (basic-146). Each
  // drives motion via a modulatable phase param + an LFO defaultModulations preset.
  'triangle-glide-shift',
  'diamond-scale-breathe',
  'triangle-flip-flash',
  'diamond-ripple-warp',
  'triangle-march-crawl',
  'diamond-gleam-shimmer',
  'rhombus-sweep-fade',
  'triangle-color-swap',
  // pgen#2934 zigzag-chevron host-resolved-phase animated twins (basic-147). Each
  // drives motion via a modulatable phase param + an LFO defaultModulations preset.
  'chevron-glide-march',
  'zigzag-wave-warp',
  'chevron-flip-flash',
  'zigzag-scroll-crawl',
  'chevron-scale-breathe',
  'zigzag-gleam-shimmer',
  'chevron-sweep-fade',
  'zigzag-color-swap',
  // pgen#2934 waves-scallops host-resolved-phase animated twins (basic-148). Each
  // drives motion via a modulatable phase param + an LFO defaultModulations preset.
  'wave-scroll-drift',
  'scallop-scale-breathe',
  'wave-ripple-warp',
  'scallop-glide-march',
  'wave-gleam-shimmer',
  'scallop-swell-pulse',
  'wave-sweep-fade',
  'scallop-color-swap',
  // pgen#2934 circles-rings host-resolved-phase animated twins (basic-149). Each
  // drives motion via a modulatable phase param + an LFO defaultModulations preset.
  'ring-ripple-pulse-glow',
  'circle-scale-breathe',
  'ring-rotate-glide',
  'circle-gleam-shimmer',
  'ring-expand-march',
  'circle-swap-flash',
  'ring-sweep-fade',
  'circle-color-swap',
  // pgen#2934 crosses-stars-icons host-resolved-phase animated twins (basic-150). Each
  // drives motion via a modulatable phase param (twinkle / breathe / glide / gleam /
  // march / flash / sweep / swap) + an LFO defaultModulations preset, with no time
  // math in the .frag.
  'star-twinkle-pulse',
  'cross-scale-breathe',
  'star-spin-glide',
  'cross-gleam-shimmer',
  'star-burst-march',
  'cross-swap-flash',
  'star-sweep-fade',
  'cross-color-swap',
  // basic-162 fractals-lsystems host-resolved-phase animated twins (epic pgen#2957, pgen#2973)
  'dragon-fold-shimmer',
  'fractal-branch-glint',
  'h-tree-radial-throb',
  'koch-edge-bloom',
  'lsystem-fern-furl',
  'pythagoras-canopy-breathe',
  'recursive-square-spiral-drift',
  'sierpinski-spin-cascade',
  // basic-164 curves-spirographs host-resolved-phase animated twins (epic pgen#2957, pgen#2975)
  'guilloche-shimmer',
  'harmonograph-damped-sway',
  'lissajous-phase-drift-moire',
  'logarithmic-spiral-pulse',
  'maurer-rose-morph',
  'rose-curve-petal-cycle',
  'sine-interference-moire-drift',
  'spirograph-trace-on',
  // pgen#2957 / basic-166 cells-voronoi-packing host-resolved-phase animated twins
  'cellular-membrane-breathe',
  'circle-pack-jitter-bloom',
  'cracked-cell-glow-cycle',
  'delaunay-edge-flow',
  'foam-bubble-shimmer',
  'organic-cell-ripple',
  'voronoi-cell-pulse',
  'worley-noise-drift',
  // basic-168 Noise/Flow/Marble animated twins (epic pgen#2957, sub pgen#2979). Same
  // host-resolved model: a modulatable phase param (driftPhase / warpPhase /
  // marchPhase / swirlPhase / eddyPhase / pulsePhase / scrollPhase / billowPhase)
  // + an LFO defaultModulations preset, with NO time math in the shader (motion is
  // host-resolved per frame). They carry no frameIndex/timeSec token by design.
  'domain-warp-flow',
  'fbm-field-drift',
  'flow-field-streamline-march',
  'marble-vein-undulate',
  'curl-noise-eddy',
  'ridged-multifractal-pulse',
  'contour-band-scroll',
  'smoke-wisp-billow',
  // epic pgen#2960 Wave 6 — host-resolved-phase animated patterns (batches 190/192/194/198/200)
  'bauhaus-shape-shuffle',
  'memphis-bounce-blocks',
  'deco-fan-sweep',
  'destijl-block-slide',
  'popart-dot-pulse',
  'retro-sunray-spin',
  'constructivist-rotate',
  'vaporwave-drift',
  'orbital-electron-spin',
  'contour-line-morph',
  'vector-field-flow',
  'waveform-scroll',
  'oscilloscope-trace',
  'lattice-vibration',
  'signal-pulse',
  'isobar-sweep',
  'contour-morph-drift',
  'tide-bathymetry-pulse',
  'river-flow-channels',
  'terrain-elevation-breathe',
  'hillshade-light-sweep',
  'isoline-ripple',
  'glacier-creep-flow',
  'sediment-band-scroll',
  'marble-vein-drift',
  'crystal-grow-facets',
  'geode-shimmer-rings',
  'stained-glass-light-shift',
  'agate-band-drift',
  'prism-refraction-sweep',
  'quartz-sparkle',
  'terrazzo-settle',
  'halftone-dot-throb',
  'cmyk-channel-drift',
  'risograph-shimmer',
  'dither-flow',
  'screen-angle-rotate',
  'error-diffusion-crawl',
  'duotone-sweep',
  'newsprint-flicker',
  // basic-170 nature-animal host-resolved-phase animated twins (epic pgen#2958).
  // Each drives motion via a modulatable phase param resolved host-side before
  // generate()/buildUniforms run; the .frag carries NO u_timeSec (clean, not a
  // dead comment), so they belong on the allowlist per the note above.
  'frond-sway-breeze',
  'petal-bloom-unfurl',
  'vine-tendril-creep',
  'coral-polyp-breathe',
  'petal-drift-current',
  'cell-membrane-pulse',
  'butterfly-wing-flutter',
  'leopard-coat-shimmer',
  // basic-172 optical-illusions animated CPU↔GPU twins (epic pgen#2958, host-resolved phase)
  'hypnotic-spin-disc',
  'cafe-wall-shear',
  'vortex-swirl-twist',
  'breathing-moire-wave',
  'scintillating-throb',
  'pinna-illusion-drift',
  'rotating-square-shimmer',
  'enigma-rotation',
  // batch basic-176 — glow-liquid-cosmic +8 (epic pgen#2958): same host-resolved-phase
  // model — motion comes from a modulatable phase param + sawtooth-LFO defaultModulations
  // preset; no frameIndex/timeSec token in source or .frag by design.
  'plasma-flow-river',
  'nebula-veil-drift',
  'aurora-borealis-waves',
  'comet-shower-trails',
  'liquid-chrome-ripple',
  'solar-flare-corona',
  'cosmic-dust-vortex',
  'bioluminescent-tide',
  // epic pgen#2934 salvage — host-resolved-phase animated patterns (batches 217–226)
  'gradient-drift-sweep',
  'aurora-wash-flow',
  'vignette-breath-pulse',
  'hue-drift-wash',
  'glow-pulse-bloom',
  'bokeh-drift-field',
  'light-leak-sweep',
  'temperature-shift-wash',
  'marching-stripe-band',
  'barberpole-helix-spin',
  'pinstripe-width-breathe',
  'pinstripe-slide-shift',
  'gradient-stripe-pan',
  'stripe-tick-scroll',
  'stripe-wave-warp',
  'stripe-hue-cycle',
  'polka-pulse-grid',
  'dot-throb-lattice',
  'scatter-drift-field',
  'ripple-dot-grid',
  'blink-dot-array',
  'dot-wave-sweep',
  'growing-spot-bloom',
  'orbiting-dot-rings',
  'grid-pulse-bloom',
  'lattice-shimmer-drift',
  'mesh-wave-ripple',
  'scrolling-grid-march',
  'windowpane-breathe',
  'node-blink-grid',
  'warping-lattice-flow',
  'grid-sweep-band',
  'plaid-warp-shift',
  'gingham-fade-pulse-cycle',
  'check-diagonal-sweep-glide',
  'weave-thread-shimmer-cross',
  'check-color-cycle-march',
  'tartan-band-slide-drift',
  'check-grid-pulse-breathe',
  'warp-weave-bias-drift',
  'triangle-flip-shimmer',
  'harlequin-shimmer-drift',
  'diamond-pulse-bloom',
  'triangle-wave-sweep',
  'rotating-triangle-pinwheel',
  'diamond-grid-drift',
  'tessellation-morph-flow',
  'kite-shimmer-fan',
  'chevron-march-advance',
  'zigzag-scroll-drift',
  'chevron-sweep-beam',
  'flame-stitch-drift',
  'peak-pulse-bloom',
  'zigzag-wave-ripple',
  'sliding-sawtooth-bands',
  'chevron-color-cycle',
  'roller-wave-tide-scroll',
  'scallop-fan-shimmer-pulse',
  'fish-scale-drift-glint',
  'undertow-swell-heave',
  'clamshell-fan-pulse',
  'ric-rac-zigzag-wave',
  'breaker-crest-scroll',
  'tiered-swell-roll-drift',
  'ripple-ring-pulse-relay',
  'bullseye-throb-pulse',
  'expanding-ring-emit',
  'ring-rotation-spokes',
  'halo-throb-glow',
  'concentric-sweep-arc',
  'orbit-drift-satellites',
  'ring-shimmer-twinkle',
  'twinkling-star-field',
  'cross-pulse-grid',
  'sparkle-drift-veil',
  'star-spin-orbit',
  'plus-grid-blink',
  'snowflake-shimmer-fall',
  'asterisk-spin-burst',
  'icon-throb-pulse',
  // Fukidashi animated batch #6
  'speech-balloon-breathe',
  'dialogue-grid-pulse',
  'ink-balloon-throb',
  'thought-cloud-swell',
  // Fukidashi animated batch #7
  'balloon-popin-stagger',
  'chatter-bounce',
  'caption-slide-shimmer',
  'comic-balloon-pop-grid',
  // Fukidashi animated batch #8
  'shout-burst-throb',
  'anger-spike-jitter',
  'weak-voice-wobble',
  'radio-signal-flicker',
  // Fukidashi animated batch #9
  'dream-cloud-float',
  'thought-puff-rise',
  'mellow-cloud-sway',
  'radiant-rays-rotate',
  // Fukidashi animated batch #10
  'sparkle-twinkle',
  'sweatdrop-drip',
  'impact-star-flash',
  'flash-ring-pulse',
  // Shader-Inspired Patterns 40 (pgen#4986): all twenty GPU twins use an explicit
  // host-resolved carrier and deliberately contain no frameIndex/timeSec math.
  'lenticular-palette-flip',
  'microprism-foil-sweep',
  'sea-surface-sunglint',
  'frost-thaw-windows',
  'kelvin-helmholtz-billow-train',
  'lagrangian-dye-fold',
  'electrostatic-equipotential-drift',
  'magnetic-domain-wall-creep',
  'capillary-soak-front',
  'contour-basin-fill-tide',
  'flip-dot-ripple-wall',
  'e-ink-refresh-front',
  'zipper-color-exchange',
  'venetian-slat-depth-wave',
  'mobius-ribbon-conveyor',
  'conformal-square-disk-flow',
  'ctenophore-comb-pulse',
  'cephalopod-chromatophore-wave',
  'nematic-director-defect-drift',
  'acoustic-levitation-node-drift',
]);

/**
 * Extract the body of a named function/method from the source.
 * Searches in the comment-stripped version to avoid matching inside JSDoc,
 * then maps the position back to the original source for extraction.
 * Uses brace counting starting from the first `{` after the function signature.
 * Returns null if the function is not found.
 */
function extractFunctionBody(src, fnPattern) {
  const stripped = stripComments(src);
  const match = stripped.search(fnPattern);
  if (match === -1) return null;
  // Find the opening brace after the match in the original source
  // (stripped and src have the same length since we replace with spaces)
  let start = src.indexOf('{', match);
  if (start === -1) return null;
  let depth = 1;
  let i = start + 1;
  while (i < src.length && depth > 0) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') depth--;
    i++;
  }
  return src.slice(start, i);
}

/**
 * Find Object.hasOwn() calls that guard a getParam() read.
 * Returns an array of { param, line, hasLintAllow } objects.
 */
function findHasOwnGuards(src) {
  const lines = src.split('\n');
  const results = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const hasOwnMatch = /Object\.hasOwn\s*\(\s*\w+\s*,\s*['"](\w+)['"]\s*\)/.exec(line);
    if (hasOwnMatch) {
      const param = hasOwnMatch[1];
      const hasLintAllow = /LINT-ALLOW:\s*no-silent-slider-bypass/.test(line);
      results.push({ param, line: i + 1, hasLintAllow });
    }
  }
  return results;
}

// ── Main logic ────────────────────────────────────────────────────────────────

const allFiles = readdirSync(PATTERNS_DIR).filter(
  (f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'index.ts' && !f.includes('frag-raw'),
);

// Only lint animatable patterns (those declaring animatable: or gpu:).
const animatableFiles = allFiles.filter((f) => {
  const src = readFile(join(PATTERNS_DIR, f));
  if (!src) return false;
  return /\banimatable\s*:/.test(src) || /\bgpu\s*:/.test(src);
});

const violations = [];  // { pattern, rule, details }
const warnings = [];    // { pattern, rule, details }

for (const file of animatableFiles) {
  const filePath = join(PATTERNS_DIR, file);
  const src = readFile(filePath);
  const patternName = basename(file, '.ts');

  const hasGpu = /\bgpu\s*:/.test(src);
  const hasAnimatable = /\banimatable\s*:/.test(src);

  // ── Rule: zoom-must-be-honoured ─────────────────────────────────────────

  // Post-pgen#2095: zoom is honored via a per-pattern granularity control. Collect
  // the granularity-control keys for this file once, then check that the render
  // fns reference one of them (or the legacy options.zoom).
  const granularityKeys = parseGranularityKeys(src);

  // CPU generate() body
  const generateBody = extractFunctionBody(src, /\bgenerate\s*\(/);
  if (generateBody !== null) {
    if (!honorsZoom(generateBody, granularityKeys, src)) {
      violations.push({
        pattern: patternName,
        file: `packages/patterns/src/patterns/${file}`,
        rule: 'zoom-must-be-honoured',
        details: 'CPU generate() does not honor zoom (no options.zoom and no granularity-control key reference)',
      });
    }
  } else if (hasAnimatable || hasGpu) {
    violations.push({
      pattern: patternName,
      file: `packages/patterns/src/patterns/${file}`,
      rule: 'zoom-must-be-honoured',
      details: 'could not extract generate() body — pattern missing required CPU fallback?',
    });
  }

  // GPU buildUniforms() body (only if the pattern has a gpu module)
  if (hasGpu) {
    const buildUniformsBody = extractFunctionBody(src, /\bbuildUniforms\s*\(/);
    if (buildUniformsBody !== null) {
      if (!honorsZoom(buildUniformsBody, granularityKeys, src)) {
        violations.push({
          pattern: patternName,
          file: `packages/patterns/src/patterns/${file}`,
          rule: 'zoom-must-be-honoured',
          details: 'gpu.buildUniforms() does not honor zoom (no options.zoom and no granularity-control key reference)',
        });
      }
    }
    // Note: buildUniforms is optional in GpuPatternModule — not an error if absent.
  }

  // ── Rule: frameIndex-or-timeSec-required ───────────────────────────────

  // Post-pgen#2055: host-resolved-motion patterns name their playhead param, not
  // frameIndex/timeSec, so the source-level check can't see motion. Allowlisted.
  if ((hasAnimatable || hasGpu) && !HOST_RESOLVED_MOTION.has(patternName)) {
    // Check the whole file — motion handling may be spread across helpers.
    if (!referencesTimeOrFrame(src)) {
      // Check the companion .frag file too.
      const fragPath = join(PATTERNS_DIR, `${patternName}.frag`);
      const fragSrc = readFile(fragPath);
      const fragRefersToTime = fragSrc && (/\bu_timeSec\b/.test(fragSrc) || /\bframeIndex\b/.test(fragSrc));
      if (!fragRefersToTime) {
        violations.push({
          pattern: patternName,
          file: `packages/patterns/src/patterns/${file}`,
          rule: 'frameIndex-or-timeSec-required',
          details: 'animatable pattern does not reference frameIndex or timeSec in source or .frag — all motion must use these fields, not rand()',
        });
      }
    }
  }

  // ── Rule: no-silent-slider-bypass (warning) ────────────────────────────

  if (hasGpu) {
    const guards = findHasOwnGuards(src);
    for (const { param, line, hasLintAllow } of guards) {
      if (!hasLintAllow) {
        warnings.push({
          pattern: patternName,
          file: `packages/patterns/src/patterns/${file}`,
          rule: 'no-silent-slider-bypass',
          details: `gpu.buildUniforms() reads "${param}" only inside Object.hasOwn() guard (line ${line}); slider's declared defaultValue may be bypassed by a hash-derived constant. Add // LINT-ALLOW: no-silent-slider-bypass <reason> to suppress if intentional.`,
        });
      }
    }
  }
}

// ── Report ────────────────────────────────────────────────────────────────────

const totalScanned = animatableFiles.length;
const totalViolations = violations.length;
const totalWarnings = warnings.length;

if (totalViolations === 0 && totalWarnings === 0) {
  console.log(`animated-pattern-lint: scanned ${totalScanned} patterns, 0 violations, 0 warnings`);
  process.exit(0);
}

if (totalViolations > 0) {
  console.error(`animated-pattern-lint: ${totalViolations} violation${totalViolations === 1 ? '' : 's'}${totalWarnings > 0 ? `, ${totalWarnings} warning${totalWarnings === 1 ? '' : 's'}` : ''}`);
} else {
  console.warn(`animated-pattern-lint: 0 violations, ${totalWarnings} warning${totalWarnings === 1 ? '' : 's'}`);
}

// Group by pattern for readable output
const byPattern = {};
for (const v of violations) {
  const key = v.pattern;
  if (!byPattern[key]) byPattern[key] = { file: v.file, errors: [], warnings: [] };
  byPattern[key].errors.push(`    [${v.rule}] ${v.details}`);
}
for (const w of warnings) {
  const key = w.pattern;
  if (!byPattern[key]) byPattern[key] = { file: w.file, errors: [], warnings: [] };
  byPattern[key].warnings.push(`    [${w.rule}] ${w.details}`);
}

for (const [pattern, { file, errors, warnings: patternWarnings }] of Object.entries(byPattern)) {
  const allEntries = [
    ...(errors ?? []),
    ...(patternWarnings ?? []),
  ];
  console.error(`\n  ${pattern} (${file}):`);
  for (const entry of allEntries) {
    console.error(entry);
  }
}

if (totalViolations > 0) {
  process.exit(1);
} else {
  // Warnings only — exit 0 but we already printed them.
  process.exit(0);
}
