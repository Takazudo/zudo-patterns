/**
 * Per-pattern granularity param-key table + oversample compensation map
 * (Pattern Granularity Refactor pgen#2093, deep-review Finding 1).
 *
 * Merged from two previously-separate files (pgen#3601 mechanical cleanup): the
 * granularity PARAM KEY table below (formerly `migrate-composition-zoom-
 * granularity.ts`, kept alive after the migration it was named for —
 * `migrateCompositionZoomGranularity` — was removed in Save-Format
 * Canonicalization S6, pgen#3460) and the oversample-compensation direction map
 * further down. Both describe the render path's `useTranslate` oversample
 * crop and are consumed together by `renderer.ts` / `headless-render-entry.ts`,
 * so they now share one file with one source of truth for the granularity key
 * (`getGranularityParamKey`).
 *
 * ## The oversample path
 * The A-type translate render (`renderer.ts` / `headless-render-entry.ts`,
 * `useTranslate` branch) draws the pattern onto a `scale`× offscreen canvas
 * (usually 3×) and then center-crops `renderW × renderH` at 1:1. For the crop to
 * match a *direct* 1:1 render, every feature must occupy the SAME pixel size on
 * the big canvas as on a direct render — i.e. `scale`× MORE features must fill
 * the `scale`× larger area.
 *
 * ## Why oversample compensation is a DIFFERENT axis from the old zoom fold
 * The (removed) zoom-fold migration chose MUL/DIV per pattern by *zoom
 * semantics* (zoom-in = more detail) — see the per-entry comments on
 * `GRANULARITY_PARAM_KEY_TABLE` below. Oversample compensation depends ONLY on
 * whether a feature's PIXEL size is canvas-relative — a different question.
 * The two genuinely disagree for several patterns ("the marble trap"):
 * marble/flow-field/worley folded MUL/DIV for zoom but need `none` for
 * oversample because their feature size is canvas-invariant; noren and
 * circuit-traces folded DIV but need `mul` because their features are
 * `canvas / count`.
 *
 * ## The rule (verified empirically — feature-scale parity probe over all 99
 * patterns + closed-form feature-size reads; see Finding-1 report)
 *   - `mul`  — feature pixel size is CANVAS-RELATIVE with the param in the
 *              denominator, OR feature density rises with the param
 *              (`feature = max(w,h)/param`, or `count ∝ param`). On a `scale`×
 *              canvas features come out `scale`× too big ⇒ multiply the param by
 *              `scale` to restore 1× feature size. (truchet gridDivisions,
 *              voronoi seed density, penrose radius=max/gran, …)
 *   - `div`  — a CENTERED FIGURE whose size scales with the canvas TIMES the
 *              param (`figure ∝ min/max(w,h) · param`, or `∝ canvas / (span/param)`).
 *              On a `scale`× canvas the figure is `scale`× too big ⇒ divide the
 *              param by `scale`. (spirograph, clifford/de-jong attractors,
 *              parametric-curve "Scale" patterns, apollonian gasket bound.)
 *   - `none` — feature pixel size is canvas-INVARIANT (absolute-pixel cell sizes,
 *              or noise-coordinate scales `coord*noiseScale`): the oversample crop
 *              ALREADY matches the direct render, so DO NOT touch the param.
 *              Applying mul/div here would WRONGLY change the output. (marble,
 *              worley, op-art, halftone dotSpacing, all CA/maze cell sizes, …)
 *
 * ## Compensation base: use the stamped seed-effective params (pgen#3656)
 * Both A- and B-type granularity keys are seed-randomized backing sliders
 * (pgen#3474: every slider seed-randomizes now, `granularity: true` included).
 * The renderer/headless render boundaries stamp params before `generate()` via
 * `getEffectiveParams(seed, defs, createRandom, getStaticParamKeys(defs))` and
 * then layer explicit user params on top. Oversample compensation reads that
 * same stamped/current granularity value as its base, so getParam-only CPU
 * fallbacks and randomizeDefaults patterns share one resolution model. There
 * is no A/B or getParam-only exclusion gate — every `comp !== 'none'` pattern
 * with a real granularity key is compensable. The public value is first bounded
 * by its paramDef, then the effective MUL/DIV value is carried in opaque render
 * context rather than written back into `options.params`. This is what permits
 * MUL above the public maximum and DIV below the public minimum without a
 * second getParam clamp. Use `withOversampleCompensation()` at render boundaries.
 *
 * ## Approximation note
 * B-log patterns (hilbert/dragon/gosper/koch/pinwheel/rep-tile) derive depth via
 * `round(log2(granularity))`; `mul` is the correct DIRECTION and reproduces the
 * old `zoom·scale` detail, but the log rounding makes it approximate, not exact.
 */

import type { ParamDef, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getLogicalParam } from '@takazudo/zudo-patterns-sdk';
import {
  normalizeOversampleScale,
  withPatternRenderContext,
} from '@takazudo/zudo-patterns-sdk';

// ── granularity param-key table ──────────────────────────────────────────────
// Per-pattern granularity param-key table derived from pgen#2095 spec + Wave-3
// paramKey and fold-direction corrections captured in WAVE4-MIGRATION-FLAGS.md.
//
// Each entry used to carry a `fold` direction (`'mul'` / `'div'` / `'btype'`)
// recording how the pattern's slider related to the retired `zoom` knob. No
// code ever read `fold` — the FOLD machinery itself (`migrateCompositionZoom-
// Granularity`, `migrateOgpConfig`, `migratePatternLayer`, `foldZoom`,
// `recomputeSeedValue`, `extractZoom`, the MUL/DIV/BTYPE consts, and the
// `ZoomGranularityMigrationDeps` deps shape) was removed in Save-Format
// Canonicalization S6 (pgen#3460): the producer wave (pgen#2115) retired the global
// `zoom` knob at the source — `state.zoom` is hard-pinned to `1` — so the fold
// was already a runtime no-op on every new save, and legacy D1 rows with
// `zoom != 1` are accepted as stranded (no backfill). The dead `fold` field was
// deleted at the pgen#3601 merge into this file; the per-entry comments below
// still document each pattern's historical zoom relationship.
//
// N/A patterns (solid-color, gradient) are absent — no granularity param.
const GRANULARITY_PARAM_KEY_TABLE: Readonly<Record<string, string>> = {
  // ── A-type: noise/scale (× zoom — larger value = more detail) ─────────────
  // texture: noiseScale = scale*0.003 (old: ×zoom); scale × zoom preserves parity
  texture: 'scale',
  // noiseScale patterns: old noiseScale * zoom was effective → noiseScale × zoom
  'flow-field': 'noiseScale',
  'domain-warp': 'noiseScale',
  topographic: 'noiseScale',
  marble: 'noiseScale',
  'wave-interference': 'frequency',
  // screentone: spacing = width/(lpi*1.25)/zoom → lpi × zoom preserves spacing
  screentone: 'lpi',
  // hanafubuki: baseSize = …*zoom*sizeRange → sizeRange × zoom
  hanafubuki: 'sizeRange',
  // reaction-diffusion: gridW/H = baseGridSize*zoom → gridSize × zoom
  'reaction-diffusion': 'gridSize',
  // pulsing-dot-grid: gridDensity × zoom (more density = finer grid)
  'pulsing-dot-grid': 'gridDensity',
  // low-poly-delaunay: cell = cellSizeParam*zoom → × zoom
  'low-poly-delaunay': 'cellSize',
  'contour-bands': 'noiseScale',
  // voxel-iso-blocks: tw = max/gridDivisions/zoom → gridDivisions × zoom
  'voxel-iso-blocks': 'gridDivisions',

  // ── A-type: param-as-denominator (max(w,h)/param — × zoom) ─────────────────
  // WAVE-FLAGS §1: raw pgen#2095 table listed these as ÷ oldZoom, but the code uses
  // param as a divisor (effective = max(w,h) / param → more param = finer tiles).
  // Fold: newParam = oldParam × oldZoom to preserve the old effective tile size.
  herringbone: 'gridDivisions',
  isometric: 'gridDivisions',
  // chevron rowHeight: effective = max(w,h)/rowHeight → divisor → × zoom
  chevron: 'rowHeight',
  // houndstooth cellSize: effective = max(w,h)/cellSize → divisor → × zoom
  houndstooth: 'cellSize',
  patchwork: 'gridDivisions',
  'celtic-knot': 'gridDivisions',
  'islamic-star': 'gridDivisions',
  // kamon-tile: reclassified B-lin → A-type (pgen#2093 review). cellSize =
  // max(w,h)/gridDivisions (the added granularity slider was removed). Same
  // divisions-count denominator math as islamic-star.
  'kamon-tile': 'gridDivisions',
  // sashiko: cellSizeDivisor = getParam(); cell = max/cellSizeDivisor → × zoom
  sashiko: 'cellSize',
  // zellige: same as sashiko
  zellige: 'cellSize',
  // meander: unitSizeDivisor = getParam(); unit = max/unitSizeDivisor → × zoom
  meander: 'unitSize',
  // truchet family: tileSize = max/gridDivisions → divisions-count → × zoom
  truchet: 'gridDivisions',
  'truchet-quarter-arc': 'gridDivisions',
  'truchet-multiscale': 'gridDivisions',
  // Japanese pattern family: baseCell = max(w,h)/cellSize → × zoom
  asanoha: 'cellSize',
  kikko: 'cellSize',
  shippo: 'cellSize',
  'kolam-sikku': 'cellSize',
  'batik-parang': 'bandWidth',
  kente: 'cellSize',
  bogolan: 'cellSize',
  // scandinavian-knit: baseStitch = max/stitchSize/4 → divisor → × zoom
  'scandinavian-knit': 'stitchSize',
  // aztec-step-fret: baseUnit = max/fretSize/4 → fretSize in denominator → × zoom
  'aztec-step-fret': 'fretSize',

  // ── A-type: param used directly (÷ zoom) ────────────────────────────────────
  // For these patterns the param is the feature size or tile count used directly
  // (NOT as a denominator). Old code divided by zoom at use site. New: no division.
  // Fold: newParam = oldParam ÷ oldZoom.
  // kumiko: divisions used directly as count (divisions / zoom)
  kumiko: 'divisions',
  // worley: pixel cellSize (cellSize/zoom)
  worley: 'cellSize',
  // nami: pixel cellSize (cellSize/zoom)
  nami: 'cellSize',
  // op-art: pixel baseSpacing (baseSpacing/zoom)
  'op-art': 'baseSpacing',
  // tartan: pixel stripe width (baseStripeWidth/zoom)
  tartan: 'baseStripeWidth',
  // noren: effectiveStrips = stripDensity (old: /zoom) → ÷ zoom
  noren: 'stripDensity',
  // CA / maze patterns: pixel cell size
  'elementary-ca': 'cellSize',
  'cyclic-ca': 'cellSize',
  'maze-recursive-backtracker': 'cellSize',
  'maze-eller': 'cellSize',
  'langtons-ant-trail': 'cellSize',
  // recursive-subdivision: pixel minSize
  'recursive-subdivision': 'minSize',
  // superformula: cols = tileCount (old: /zoom) → ÷ zoom
  superformula: 'tileCount',
  // quasicrystal: freq = freqParam * 2π (old: /zoom) → ÷ zoom
  'quasicrystal-interference': 'frequency',
  // leopard-rosette: pixel spacing (spacing/zoom)
  'leopard-rosette': 'spacing',
  // honeycomb-cells: radius = cellSize/2 (old: /zoom) → ÷ zoom
  'honeycomb-cells': 'cellSize',
  // bayer-dither: pixel cellSize
  'bayer-dither': 'cellSize',
  // circuit-traces: gridDivisions in NUMERATOR (divisions = round(gridDivisions/zoom))
  // WAVE-FLAGS §Batch D: OPPOSITE direction to other gridDivisions patterns
  'circuit-traces': 'gridDivisions',

  // ── B-type: new granularity: true slider; identity newGranularity = oldZoom ──
  glass: 'granularity',
  'wood-block': 'granularity',
  penrose: 'granularity',
  voronoi: 'granularity',
  crystal: 'granularity',
  stipple: 'granularity',
  // kamon-tile moved to the A-type section above (pgen#2093 review).
  'concentration-lines': 'granularity',
  'beta-flash': 'granularity',
  kakeami: 'granularity',
  komawari: 'granularity',
  'flow-lines': 'granularity',
  'rain-lines': 'granularity',
  ikat: 'granularity',
  phyllotaxis: 'granularity',
  moire: 'granularity',
  halftone: 'granularity',
  guilloche: 'granularity',
  'flow-particles': 'granularity',
  hamon: 'granularity',
  'ping-pong': 'granularity',
  'bouncy-balls': 'granularity',
  'hilbert-curve': 'granularity',
  'dragon-curve': 'granularity',
  'gosper-curve': 'granularity',
  'koch-snowflake-tiling': 'granularity',
  'pinwheel-tiling': 'granularity',
  'wang-tiles': 'granularity',
  'sierpinski-carpet': 'granularity',
  'apollonian-gasket': 'granularity',
  'circle-packing': 'granularity',
  'rep-tile': 'granularity',
  'fractal-canopy': 'granularity',
  'nested-polygons': 'granularity',
  spirograph: 'granularity',
  harmonograph: 'granularity',
  'maurer-rose': 'granularity',
  'rose-curve': 'granularity',
  'lissajous-weave': 'granularity',
  'clifford-attractor': 'granularity',
  'de-jong-attractor': 'granularity',
  'cracked-earth': 'granularity',
  'giraffe-reticulation': 'granularity',
  argyle: 'granularity',
  'sand-ripples': 'granularity',
  'radial-burst': 'granularity',
  // Static Patterns 20 II (pgen#4193): every source uses the canonical B-type key.
  'astrolabe-rete-plate': 'granularity',
  'nomogram-calibrated-scales': 'granularity',
  'four-bar-coupler-atlas': 'granularity',
  'portolan-rhumb-chart': 'granularity',
  'railway-switchyard-plan': 'granularity',
  'honeycomb-smocking-relief': 'granularity',
  'cuneiform-wedge-impressions': 'granularity',
  'tetrapod-breakwater-scatter': 'granularity',
  'jamming-force-chain-pack': 'granularity',
  'shark-denticle-microtexture': 'granularity',
  'reciprocal-frame-lattice': 'granularity',
  'saffman-taylor-fingering': 'granularity',
  'schlieren-shock-cells': 'granularity',
  'breeze-block-shadow-screen': 'granularity',
  'split-flap-board-mosaic': 'granularity',
  'pentomino-exact-cover': 'granularity',
  'pianola-roll-perforations': 'granularity',
  'semaphore-signal-field': 'granularity',
  'sewing-pattern-tissue-overlay': 'granularity',
  'torn-poster-layers': 'granularity',
  // Static Patterns 20 III (pgen#4215): canonical B-type key for all 20 sources.
  'varve-core-chronology': 'granularity',
  'microplate-assay-array': 'granularity',
  'loom-drawdown-draft': 'granularity',
  'opus-reticulatum-wall': 'granularity',
  'dead-end-pruning-maze': 'granularity',
  'monkey-fist-cutaway': 'granularity',
  'tablet-weaving-cards': 'granularity',
  'involute-gear-construction': 'granularity',
  'weaire-phelan-cell-atlas': 'granularity',
  'feather-barbule-zipper': 'granularity',
  'poggendorff-occlusion-grid': 'granularity',
  'tensegrity-prism-array': 'granularity',
  'talking-drum-lacing': 'granularity',
  'tongkonan-facade-panels': 'granularity',
  'rusticated-arch-masonry': 'granularity',
  'phenakistoscope-slits': 'granularity',
  'bastion-fort-plan': 'granularity',
  'relay-ladder-logic': 'granularity',
  'cone-crack-section': 'granularity',
  'stencil-bridge-letterforms': 'granularity',
  // Shader-Inspired Patterns 40 (pgen#4986): canonical B-type key for all 40.
  'nacre-growth-terraces': 'granularity',
  'retroreflective-bead-sheet': 'granularity',
  'lenticular-palette-flip': 'granularity',
  'microprism-foil-sweep': 'granularity',
  'anodized-interference-bands': 'granularity',
  'chromatic-penumbra-lattice': 'granularity',
  'sea-surface-sunglint': 'granularity',
  'frost-thaw-windows': 'granularity',
  'rayleigh-benard-cell-map': 'granularity',
  'taylor-couette-vortex-section': 'granularity',
  'kelvin-helmholtz-billow-train': 'granularity',
  'lagrangian-dye-fold': 'granularity',
  'hall-effect-current-map': 'granularity',
  'polarization-ellipse-tiles': 'granularity',
  'electrostatic-equipotential-drift': 'granularity',
  'magnetic-domain-wall-creep': 'granularity',
  'marangoni-cell-mosaic': 'granularity',
  'interferometer-fringe-shear': 'granularity',
  'capillary-soak-front': 'granularity',
  'contour-basin-fill-tide': 'granularity',
  'subpixel-moire-screen': 'granularity',
  'thermal-printer-ghost-roll': 'granularity',
  'flip-dot-ripple-wall': 'granularity',
  'e-ink-refresh-front': 'granularity',
  'codec-motion-vector-blocks': 'granularity',
  'stereographic-circle-net': 'granularity',
  'zipper-color-exchange': 'granularity',
  'venetian-slat-depth-wave': 'granularity',
  'clifford-torus-projection': 'granularity',
  'quaternion-julia-slice': 'granularity',
  'mobius-ribbon-conveyor': 'granularity',
  'conformal-square-disk-flow': 'granularity',
  'radiolarian-silica-atlas': 'granularity',
  'siphonophore-bell-chain': 'granularity',
  'ctenophore-comb-pulse': 'granularity',
  'cephalopod-chromatophore-wave': 'granularity',
  'acoustic-metamaterial-cells': 'granularity',
  'photonic-crystal-defect-waveguide': 'granularity',
  'nematic-director-defect-drift': 'granularity',
  'acoustic-levitation-node-drift': 'granularity',
  // Illustrated Patterns 50 (pgen#6847)
  'sumi-brush-sweeps': 'granularity',
  'dry-brush-plaid': 'granularity',
  'ink-splatter-bursts': 'granularity',
  'enso-brush-rings': 'granularity',
  'gouache-dab-foliage': 'granularity',
  'crayon-scribble-blocks': 'granularity',
  'chalkboard-doodles': 'granularity',
  'one-line-faces': 'granularity',
  'pencil-hatch-patches': 'granularity',
  'marker-swipe-overlaps': 'granularity',
  'organic-cutout-fronds': 'granularity',
  'torn-paper-strips': 'granularity',
  'washi-tape-collage': 'granularity',
  'origami-crane-toss': 'granularity',
  'sticker-sheet-peel': 'granularity',
  'wildflower-meadow': 'granularity',
  'ditsy-floral-toss': 'granularity',
  'eucalyptus-garlands': 'granularity',
  'mushroom-forest-floor': 'granularity',
  'poppy-field-layers': 'granularity',
  'swallow-flock-arcs': 'granularity',
  'sardine-school-swirl': 'granularity',
  'napping-cat-loaves': 'granularity',
  'jellyfish-lanterns': 'granularity',
  'moth-specimen-board': 'granularity',
  'citrus-slice-toss': 'granularity',
  'sushi-counter-rows': 'granularity',
  'wrapped-candy-toss': 'granularity',
  'vegetable-crosscuts': 'granularity',
  'coffee-ring-stains': 'granularity',
  'night-window-facade': 'granularity',
  'hillside-rooftop-town': 'granularity',
  'umbrella-crossing': 'granularity',
  'sailboat-regatta': 'granularity',
  'puffy-cloud-stack': 'granularity',
  'stationery-flatlay': 'granularity',
  'postage-stamp-sheet': 'granularity',
  'cassette-mixtape-grid': 'granularity',
  'pixel-creature-parade': 'granularity',
  'jigsaw-puzzle-pieces': 'granularity',
  'giant-letter-crops': 'granularity',
  'punctuation-parade': 'granularity',
  'striped-numeral-lines': 'granularity',
  'modular-alphabet-blocks': 'granularity',
  'asemic-handwriting-lines': 'granularity',
  'corner-blob-bloom': 'granularity',
  'sprig-wreath-frame': 'granularity',
  'oversized-arc-overlap': 'granularity',
  'shape-pile-bottom': 'granularity',
  'grainy-gradient-orbs': 'granularity',

  // Creative Patterns 50 (pgen#6885)
  'palette-knife-impasto': 'granularity',
  'paint-drip-curtain': 'granularity',
  'scratch-art-reveal': 'granularity',
  'wax-resist-wash': 'granularity',
  'spray-stencil-layers': 'granularity',
  'paper-quilling-coils': 'granularity',
  'papel-picado-banners': 'granularity',
  'suminagashi-ink-rings': 'granularity',
  'kirigami-slit-lattice': 'granularity',
  'miura-fold-sheet': 'granularity',
  'octopus-tentacle-weave': 'granularity',
  'dachshund-tangle': 'granularity',
  'flamingo-neck-curves': 'granularity',
  'birds-on-wires': 'granularity',
  'chameleon-camouflage': 'granularity',
  'jewel-beetle-parade': 'granularity',
  'ant-farm-tunnels': 'granularity',
  'constellation-creatures': 'granularity',
  'snow-track-crossings': 'granularity',
  'yokai-night-parade': 'granularity',
  'pivot-irrigation-fields': 'granularity',
  'salt-evaporation-ponds': 'granularity',
  'coral-atoll-islands': 'granularity',
  'city-lights-aerial': 'granularity',
  'treasure-map-isles': 'granularity',
  'sports-court-lines': 'granularity',
  'pool-lane-swimmers': 'granularity',
  'beach-day-overhead': 'granularity',
  'parking-lot-overhead': 'granularity',
  'cutaway-house-rooms': 'granularity',
  'bookshelf-spines': 'granularity',
  'laundry-line-breeze': 'granularity',
  'domino-chain-topple': 'granularity',
  'marble-run-ramps': 'granularity',
  'tangram-figures': 'granularity',
  'roller-coaster-loops': 'granularity',
  'balance-mobile-shapes': 'granularity',
  'xray-luggage-scan': 'granularity',
  'retro-desktop-windows': 'granularity',
  'flowing-music-staves': 'granularity',
  'granny-square-blanket': 'granularity',
  'flip-sequin-swipe': 'granularity',
  'lace-doily-overlap': 'granularity',
  'temari-thread-balls': 'granularity',
  'mizuhiki-cord-knots': 'granularity',
  'supergraphic-stripe-bends': 'granularity',
  'flower-power-daisies': 'granularity',
  'nouveau-whiplash-lilies': 'granularity',
  'psychedelic-poster-swirls': 'granularity',
  'geometric-face-tiles': 'granularity',

  // Creative Patterns 50, round 2 (pgen#6902)
  'bubble-wrap-sheet': 'granularity',
  'inflated-foil-shapes': 'granularity',
  'crumpled-paper-folds': 'granularity',
  'cats-eye-marbles': 'granularity',
  'stained-paper-lanterns': 'granularity',
  'masking-tape-painting': 'granularity',
  'carved-stamp-prints': 'granularity',
  'paint-by-number-partial': 'granularity',
  'double-exposure-portraits': 'granularity',
  'plasticine-garden': 'granularity',
  'penguin-huddle': 'granularity',
  'sleeping-fox-dens': 'granularity',
  'dewdrop-spiderwebs': 'granularity',
  'owl-hollow-trees': 'granularity',
  'bumblebee-garden-flights': 'granularity',
  'cactus-pot-parade': 'granularity',
  'underground-garden-section': 'granularity',
  'tide-pool-treasures': 'granularity',
  'stacked-stone-cairns': 'granularity',
  'firewood-log-stack': 'granularity',
  'hot-air-balloon-drift': 'granularity',
  'paper-plane-loops': 'granularity',
  'kite-festival-tails': 'granularity',
  'lighthouse-beam-coast': 'granularity',
  'cable-car-peaks': 'granularity',
  'suspension-bridge-spans': 'granularity',
  'container-port-stacks': 'granularity',
  'train-window-views': 'granularity',
  'ferris-wheel-lights': 'granularity',
  'bicycle-parade': 'granularity',
  'pasta-shape-toss': 'granularity',
  'ice-cream-parlour': 'granularity',
  'bento-box-compartments': 'granularity',
  'pomegranate-seed-bursts': 'granularity',
  'teacup-stack-towers': 'granularity',
  'nesting-doll-lineup': 'granularity',
  'sewing-button-jar': 'granularity',
  'yarn-ball-knitting': 'granularity',
  'playing-card-fans': 'granularity',
  'vinyl-record-crate': 'granularity',
  'neon-sign-tubes': 'granularity',
  'side-scroller-level': 'granularity',
  'motion-study-frames': 'granularity',
  'exploded-view-parts': 'granularity',
  'theatre-audience-rows': 'granularity',
  'midcentury-boomerangs': 'granularity',
  'delft-picture-tiles': 'granularity',
  'willow-bough-wallpaper': 'granularity',
  'hanabi-festival-night': 'granularity',
  'wagashi-sweets-tray': 'granularity',

  // Creative Patterns 50, round 3 (pgen#6917)
  'rain-on-window-bokeh': 'granularity',
  'thunderstorm-towers': 'granularity',
  'snow-globe-shelf': 'granularity',
  'puddle-reflections': 'granularity',
  'iceberg-undersides': 'granularity',
  'kelp-forest-sunbeams': 'granularity',
  'desert-caravan-dunes': 'granularity',
  'waterfall-gorge-steps': 'granularity',
  'snow-monkey-hot-spring': 'granularity',
  'moonlit-lake-ripples': 'granularity',
  'sneaker-lineup': 'granularity',
  'masquerade-masks': 'granularity',
  'embroidery-hoop-samplers': 'granularity',
  'zipper-reveals': 'granularity',
  'denim-patch-jacket': 'granularity',
  'applique-animal-quilt': 'granularity',
  'folding-fan-scatter': 'granularity',
  'gemstone-necklace-drapes': 'granularity',
  'millefleur-tapestry-hunt': 'granularity',
  'carousel-horses': 'granularity',
  'rocket-blueprint-sheets': 'granularity',
  'laboratory-glassware': 'granularity',
  'planet-cutaways': 'granularity',
  'dinosaur-fossil-dig': 'granularity',
  'clockwork-movements': 'granularity',
  'robot-assembly-line': 'granularity',
  'pinball-playfield': 'granularity',
  'vending-machine-night': 'granularity',
  'voxel-island-dioramas': 'granularity',
  'isometric-room-boxes': 'granularity',
  'cloud-dragon-coils': 'granularity',
  'marginalia-vine-beasts': 'granularity',
  'greek-vase-friezes': 'granularity',
  'fairytale-forest-cutouts': 'granularity',
  'celestial-card-spread': 'granularity',
  'roman-mosaic-sea': 'granularity',
  'leaded-glass-birds': 'granularity',
  'chess-midgame-board': 'granularity',
  'curiosity-cabinet-drawers': 'granularity',
  'lucky-charm-steps': 'granularity',
  'zebra-herd-illusion': 'granularity',
  'bird-to-fish-morph': 'granularity',
  'halftone-eye-closeups': 'granularity',
  'engraved-celestial-chart': 'granularity',
  'ticket-stub-collage': 'granularity',
  'matchbox-label-wall': 'granularity',
  'graffiti-wall-burst': 'granularity',
  'manga-action-panels': 'granularity',
  'hedge-maze-gardens': 'granularity',
  'sailor-knot-board': 'granularity',

  // Creative Patterns 50, round 4 (pgen#6934)
  'romanesco-spiral-heads': 'granularity',
  'leaf-vein-skeletons': 'granularity',
  'frost-fern-panes': 'granularity',
  'nautilus-shell-cutaways': 'granularity',
  'mushroom-gill-undersides': 'granularity',
  'honeycomb-bee-city': 'granularity',
  'soap-foam-rainbows': 'granularity',
  'turing-fish-skins': 'granularity',
  'slot-canyon-walls': 'granularity',
  'deep-sea-lantern-fish': 'granularity',
  'viking-longship-fleet': 'granularity',
  'carved-beast-doors': 'granularity',
  'wax-print-bird-cloth': 'granularity',
  'painted-house-fronts': 'granularity',
  'beaded-collar-rings': 'granularity',
  'shadow-puppet-theatre': 'granularity',
  'festival-elephant-procession': 'granularity',
  'pierced-screen-gardens': 'granularity',
  'painted-dome-looking-up': 'granularity',
  'tiled-stair-risers': 'granularity',
  'impossible-staircase-town': 'granularity',
  'picture-in-picture-frames': 'granularity',
  'jigsaw-picture-partial': 'granularity',
  'origami-animal-folds': 'granularity',
  'harlequin-acrobat-towers': 'granularity',
  'hamster-tunnel-city': 'granularity',
  'plumbing-pipe-maze': 'granularity',
  'pretzel-knot-bakery': 'granularity',
  'headphone-cord-tangle': 'granularity',
  'modular-synth-patchbay': 'granularity',
  'deckchair-canvas-rows': 'granularity',
  'picnic-blanket-spread': 'granularity',
  'terrier-tartan-coats': 'granularity',
  'drum-kit-overhead': 'granularity',
  'ladybird-leaf-walk': 'granularity',
  'surfers-curling-waves': 'granularity',
  'ski-slope-zigzags': 'granularity',
  'victorian-glasshouse-palms': 'granularity',
  'scaffold-building-site': 'granularity',
  'chimney-pot-rooftops': 'granularity',
  'thought-bubble-dreams': 'granularity',
  'animal-speech-chorus': 'granularity',
  'megaphone-shout-bursts': 'granularity',
  'crayon-kid-drawings': 'granularity',
  'sketchbook-bird-studies': 'granularity',
  'pressed-flower-pages': 'granularity',
  'painted-postcard-journeys': 'granularity',
  'paper-doll-wardrobe': 'granularity',
  'love-letter-envelopes': 'granularity',
  'broken-china-mosaic': 'granularity',

  // Creative Patterns 50, round 5 (pgen#6944)
  'carp-streamer-sky': 'granularity',
  'wish-paper-bamboo': 'granularity',
  'pumpkin-lantern-porch': 'granularity',
  'gingerbread-house-street': 'granularity',
  'advent-window-houses': 'granularity',
  'bauble-mirror-tree': 'granularity',
  'painted-egg-baskets': 'granularity',
  'rangoli-powder-courtyard': 'granularity',
  'maypole-ribbon-dance': 'granularity',
  'ice-palace-halls': 'granularity',
  'cheese-counter-holes': 'granularity',
  'waffle-syrup-pools': 'granularity',
  'sandwich-layer-towers': 'granularity',
  'spice-market-cones': 'granularity',
  'chocolate-box-assortment': 'granularity',
  'pizza-table-overhead': 'granularity',
  'honey-dipper-drips': 'granularity',
  'noodle-bowl-swirls': 'granularity',
  'fruit-crate-market': 'granularity',
  'cake-piping-rosettes': 'granularity',
  'pond-life-microscope': 'granularity',
  'butterfly-wing-closeups': 'granularity',
  'bird-egg-collection': 'granularity',
  'tree-ring-stories': 'granularity',
  'feather-study-plates': 'granularity',
  'crystal-cave-explorers': 'granularity',
  'mountain-trail-map': 'granularity',
  'iron-filing-fields': 'granularity',
  'snail-garden-spirals': 'granularity',
  'beehive-to-meadow-map': 'granularity',
  'toy-train-tracks': 'granularity',
  'spring-toy-staircase': 'granularity',
  'rubber-duck-armada': 'granularity',
  'gumball-machine-globes': 'granularity',
  'pick-up-sticks-scatter': 'granularity',
  'brass-band-horns': 'granularity',
  'climbing-wall-holds': 'granularity',
  'skatepark-bowl-lines': 'granularity',
  'juggling-arc-circus': 'granularity',
  'marionette-string-stage': 'granularity',
  'sun-through-blinds': 'granularity',
  'glass-brick-refraction': 'granularity',
  'cellophane-shape-overlaps': 'granularity',
  'concrete-stair-shadows': 'granularity',
  'lace-curtain-window': 'granularity',
  'persian-garden-carpet': 'granularity',
  'painted-truck-panels': 'granularity',
  'carved-gourd-bands': 'granularity',
  'painted-folk-cupboards': 'granularity',
  'monster-roar-balloons': 'granularity',

  // Creative Patterns 50, round 6 (pgen#6962)
  'moon-base-domes': 'granularity',
  'campfire-tent-circles': 'granularity',
  'floating-island-kingdoms': 'granularity',
  'canal-market-boats': 'granularity',
  'airport-apron-overhead': 'granularity',
  'subway-line-creatures': 'granularity',
  'treehouse-village-bridges': 'granularity',
  'volcano-lava-cutaways': 'granularity',
  'escalator-crossing-halls': 'granularity',
  'spiral-stairwell-views': 'granularity',
  'sheep-fence-jumpers': 'granularity',
  'hedgehog-leaf-rolls': 'granularity',
  'sloth-vine-hammocks': 'granularity',
  'dalmatian-spot-mixup': 'granularity',
  'cardboard-box-cats': 'granularity',
  'whale-song-rings': 'granularity',
  'hermit-crab-homes': 'granularity',
  'turtle-garden-shells': 'granularity',
  'starling-shape-clouds': 'granularity',
  'hanging-bat-rafters': 'granularity',
  'fuse-bead-boards': 'granularity',
  'marquetry-wood-inlays': 'granularity',
  'enamel-pin-boards': 'granularity',
  'pop-up-book-spreads': 'granularity',
  'sand-bottle-pictures': 'granularity',
  'photogram-object-shadows': 'granularity',
  'balloon-animal-parade': 'granularity',
  'knitted-jumper-wall': 'granularity',
  'macrame-plant-hangers': 'granularity',
  'blown-glass-shelf': 'granularity',
  'nile-reed-wall-paintings': 'granularity',
  'cave-wall-herds': 'granularity',
  'stepped-temple-serpents': 'granularity',
  'world-tree-interlace': 'granularity',
  'heraldic-shield-hall': 'granularity',
  'caravanserai-courtyards': 'granularity',
  'astrolabe-brass-dials': 'granularity',
  'mola-layered-animals': 'granularity',
  'unrolled-story-scrolls': 'granularity',
  'deco-cinema-fronts': 'granularity',
  'fractal-tree-village': 'granularity',
  'interlocking-dancer-tiles': 'granularity',
  'vase-or-faces-shelf': 'granularity',
  'pavement-chalk-illusions': 'granularity',
  'weather-in-jars': 'granularity',
  'breakfast-machine-chain': 'granularity',
  'patchwork-farm-fields': 'granularity',
  'cafe-chatter-tables': 'granularity',
  'painted-pirogue-beach': 'granularity',
  'ninja-rooftop-chase': 'granularity',

  // Creative Patterns 50, round 7 (pgen#6992)
  'library-ladder-halls': 'granularity',
  'lamp-shop-glow': 'granularity',
  'laundromat-drum-rows': 'granularity',
  'aquarium-tunnel-visitors': 'granularity',
  'capsule-hotel-pods': 'granularity',
  'rice-terrace-mirrors': 'granularity',
  'bamboo-grove-paths': 'granularity',
  'mangrove-root-tangle': 'granularity',
  'mineral-spring-pools': 'granularity',
  'seabird-cliff-colonies': 'granularity',
  'fortune-teller-folds': 'granularity',
  'kaleidoscope-bead-chambers': 'granularity',
  'music-box-discs': 'granularity',
  'folding-screen-cranes': 'granularity',
  'key-and-lock-cabinet': 'granularity',
  'fruit-in-ice-cubes': 'granularity',
  'melted-candle-clusters': 'granularity',
  'paint-box-pans': 'granularity',
  'amber-insect-drops': 'granularity',
  'gargoyle-copper-roofs': 'granularity',
  'pangolin-scale-balls': 'granularity',
  'moth-lamp-orbits': 'granularity',
  'giraffe-neck-weave': 'granularity',
  'crocodile-river-logs': 'granularity',
  'frog-pond-lifecycle': 'granularity',
  'bonsai-tree-shelves': 'granularity',
  'dandelion-seed-travellers': 'granularity',
  'overgrown-column-ruins': 'granularity',
  'pitcher-plant-jungle': 'granularity',
  'seed-pod-catalogue': 'granularity',
  'synchro-swimmer-rosettes': 'granularity',
  'dance-step-footprints': 'granularity',
  'braided-hair-patterns': 'granularity',
  'crowd-hats-overhead': 'granularity',
  'window-cleaner-tower': 'granularity',
  'balloon-creature-talk': 'granularity',
  'telephone-line-gossip': 'granularity',
  'signal-flag-ships': 'granularity',
  'samurai-armour-lacing': 'granularity',
  'tuk-tuk-traffic-jam': 'granularity',
  'hidden-figure-stripes': 'granularity',
  'hidden-animal-dot-plates': 'granularity',
  'crochet-coral-reef': 'granularity',
  'one-path-garden': 'granularity',
  'cobblestone-fan-plaza': 'granularity',
  'riso-overprint-fruit': 'granularity',
  'mosque-lamp-garlands': 'granularity',
  'embroidered-saga-cloth': 'granularity',
  'stacked-chair-towers': 'granularity',
  'pneumatic-tube-post': 'granularity',

  // Creative Patterns 50, round 8 (pgen#7013)
  'tornado-farm-spirals': 'granularity',
  'ice-fishing-aurora': 'granularity',
  'braided-river-delta': 'granularity',
  'tulip-field-windmills': 'granularity',
  'sandflat-tide-ripples': 'granularity',
  'hoodoo-rock-towers': 'granularity',
  'glacier-crevasse-ropes': 'granularity',
  'giant-lily-pad-pond': 'granularity',
  'glowing-bay-kayaks': 'granularity',
  'solar-farm-sheep': 'granularity',
  'pipe-organ-fronts': 'granularity',
  'accordion-bellows-band': 'granularity',
  'bell-tower-ringers': 'granularity',
  'ship-in-bottle-shelf': 'granularity',
  'jacquard-punch-cards': 'granularity',
  'pottery-wheel-studio': 'granularity',
  'radio-mast-waves': 'granularity',
  'spark-coil-laboratory': 'granularity',
  'film-strip-stories': 'granularity',
  'type-case-ornaments': 'granularity',
  'sea-otter-rafts': 'granularity',
  'goose-chevron-journey': 'granularity',
  'beaver-dam-lodge': 'granularity',
  'cow-patch-atlas': 'granularity',
  'interlocking-cat-tiles': 'granularity',
  'sardine-tin-beds': 'granularity',
  'seahorse-seagrass-curls': 'granularity',
  'cricket-orchestra-meadow': 'granularity',
  'snake-knot-garden': 'granularity',
  'tanuki-moon-party': 'granularity',
  'sushi-belt-loops': 'granularity',
  'steamer-basket-towers': 'granularity',
  'chilli-garland-walls': 'granularity',
  'soda-fountain-fizz': 'granularity',
  'scored-bread-loaves': 'granularity',
  'sari-drying-river': 'granularity',
  'paper-boat-gutters': 'granularity',
  'flower-market-buckets': 'granularity',
  'circus-tent-tops': 'granularity',
  'soapbox-race-checkers': 'granularity',
  'castle-wall-secrets': 'granularity',
  'stave-church-roofs': 'granularity',
  'engraved-coffee-trays': 'granularity',
  'adobe-granary-village': 'granularity',
  'museum-statues-at-night': 'granularity',
  'woodcut-forest-beasts': 'granularity',
  'moire-parasol-crowd': 'granularity',
  'waterslide-tower-tangle': 'granularity',
  'steam-shape-teapots': 'granularity',
  'haunted-house-whispers': 'granularity',
  // N/A: solid-color, gradient — no zoom read, no granularity param. Omitted.
};

/**
 * The per-pattern granularity param key (the slider the retired `zoom` field
 * used to fold into). Single source of truth shared with the
 * oversample-compensation map below so keys are never duplicated.
 * Returns `undefined` for N/A patterns (solid-color, gradient) and unknowns.
 */
export function getGranularityParamKey(patternType: string): string | undefined {
  return GRANULARITY_PARAM_KEY_TABLE[patternType];
}

// ── oversample compensation direction ────────────────────────────────────────

/** Multiply the granularity param by `scale` in the oversample render. */
export const OVERSAMPLE_MUL = 'mul' as const;
/** Divide the granularity param by `scale` in the oversample render. */
export const OVERSAMPLE_DIV = 'div' as const;
/** Leave the granularity param untouched (canvas-invariant feature size). */
export const OVERSAMPLE_NONE = 'none' as const;

export type OversampleCompensation =
  | typeof OVERSAMPLE_MUL
  | typeof OVERSAMPLE_DIV
  | typeof OVERSAMPLE_NONE;

/**
 * Per-pattern compensation direction. Patterns absent from this map default to
 * `none` (no granularity concept, or canvas-invariant). The param KEY is NOT
 * stored here — pull it from `getGranularityParamKey()` so keys have one source.
 */
const OVERSAMPLE_TABLE: Readonly<Record<string, OversampleCompensation>> = {
  // ── DIV: centered figure ∝ canvas · param ───────────────────────────────────
  spirograph: OVERSAMPLE_DIV,
  harmonograph: OVERSAMPLE_DIV,
  'maurer-rose': OVERSAMPLE_DIV,
  'rose-curve': OVERSAMPLE_DIV,
  'lissajous-weave': OVERSAMPLE_DIV,
  'bouncy-balls': OVERSAMPLE_DIV,
  'clifford-attractor': OVERSAMPLE_DIV,
  'de-jong-attractor': OVERSAMPLE_DIV,
  'apollonian-gasket': OVERSAMPLE_DIV,
  // cell = sqrt(canvas area / (beamCount / granularity²)) ∝ canvas · granularity.
  'reciprocal-frame-lattice': OVERSAMPLE_DIV,
  // These centered A1 figures scale the context by granularity while their
  // scene bounds shrink by granularity / sqrt(granularity). The remaining
  // figure extent grows with sqrt(granularity), so DIV is the correct available
  // compensation direction (the sqrt response makes parity approximate).
  'varve-core-chronology': OVERSAMPLE_DIV,
  'microplate-assay-array': OVERSAMPLE_DIV,
  'loom-drawdown-draft': OVERSAMPLE_DIV,

  // ── NONE: canvas-invariant (absolute-pixel feature size, or noise-coord scale)
  // A-type noise/absolute (migrator folds MUL/DIV for zoom — irrelevant here):
  texture: OVERSAMPLE_NONE,
  'flow-field': OVERSAMPLE_NONE,
  'domain-warp': OVERSAMPLE_NONE,
  topographic: OVERSAMPLE_NONE,
  marble: OVERSAMPLE_NONE,
  'contour-bands': OVERSAMPLE_NONE,
  'wave-interference': OVERSAMPLE_NONE,
  worley: OVERSAMPLE_NONE,
  nami: OVERSAMPLE_NONE,
  'op-art': OVERSAMPLE_NONE,
  'low-poly-delaunay': OVERSAMPLE_NONE,
  'leopard-rosette': OVERSAMPLE_NONE,
  'honeycomb-cells': OVERSAMPLE_NONE,
  'bayer-dither': OVERSAMPLE_NONE,
  'elementary-ca': OVERSAMPLE_NONE,
  'cyclic-ca': OVERSAMPLE_NONE,
  'maze-recursive-backtracker': OVERSAMPLE_NONE,
  'maze-eller': OVERSAMPLE_NONE,
  'langtons-ant-trail': OVERSAMPLE_NONE,
  'recursive-subdivision': OVERSAMPLE_NONE,
  // B-type absolute-pixel / non-compensable:
  stipple: OVERSAMPLE_NONE, // dotSpacing in px + noiseScale·gran (noise)
  halftone: OVERSAMPLE_NONE, // dotSpacing in px + noiseScale·gran (noise)
  'ping-pong': OVERSAMPLE_NONE, // ball radii are absolute px
  guilloche: OVERSAMPLE_NONE, // rosette radius is canvas-relative but gran only drives lineWidth/steps — not compensable; don't make it worse
  // Static Patterns 20 II absolute-pixel fields. Their public scale sliders are
  // already canvas-invariant, so an oversample crop must leave them untouched.
  'honeycomb-smocking-relief': OVERSAMPLE_NONE, // spacing = anchorSpacing(px) / granularity
  'cuneiform-wedge-impressions': OVERSAMPLE_NONE, // tabletWidth = 210px · scale / granularity
  'shark-denticle-microtexture': OVERSAMPLE_NONE, // crownWidth = denticleScale(px) · granularity

  // ── MUL: canvas-relative denominator OR density rises with param ─────────────
  // A-type max(w,h)/param tile families:
  truchet: OVERSAMPLE_MUL,
  'truchet-quarter-arc': OVERSAMPLE_MUL,
  'truchet-multiscale': OVERSAMPLE_MUL,
  herringbone: OVERSAMPLE_MUL,
  isometric: OVERSAMPLE_MUL,
  chevron: OVERSAMPLE_MUL,
  houndstooth: OVERSAMPLE_MUL,
  patchwork: OVERSAMPLE_MUL,
  'celtic-knot': OVERSAMPLE_MUL,
  'islamic-star': OVERSAMPLE_MUL,
  sashiko: OVERSAMPLE_MUL,
  zellige: OVERSAMPLE_MUL,
  meander: OVERSAMPLE_MUL,
  asanoha: OVERSAMPLE_MUL,
  kikko: OVERSAMPLE_MUL,
  shippo: OVERSAMPLE_MUL,
  'kolam-sikku': OVERSAMPLE_MUL,
  'batik-parang': OVERSAMPLE_MUL,
  kente: OVERSAMPLE_MUL,
  bogolan: OVERSAMPLE_MUL,
  'scandinavian-knit': OVERSAMPLE_MUL,
  'aztec-step-fret': OVERSAMPLE_MUL,
  'voxel-iso-blocks': OVERSAMPLE_MUL,
  tartan: OVERSAMPLE_MUL, // max(w,h)/baseStripeWidth (migrator DIV — marble trap)
  kumiko: OVERSAMPLE_MUL, // colWidth = size/divisions (migrator DIV — marble trap)
  superformula: OVERSAMPLE_MUL, // cellW = width/tileCount (migrator DIV)
  screentone: OVERSAMPLE_MUL, // spacing = width/(lpi·1.25)
  'quasicrystal-interference': OVERSAMPLE_MUL, // freq in cycles/canvas (migrator DIV)
  'pulsing-dot-grid': OVERSAMPLE_MUL,
  'reaction-diffusion': OVERSAMPLE_MUL,
  hanafubuki: OVERSAMPLE_MUL, // baseSize = (min/800)·sizeRange (canvas-relative)
  noren: OVERSAMPLE_MUL, // pitch = width/stripDensity (migrator DIV — marble trap)
  'circuit-traces': OVERSAMPLE_MUL, // cellW = width/gridDivisions (migrator DIV — named landmine)
  'rain-lines': OVERSAMPLE_MUL, // lineLength ∝ min(w,h)/gran
  // B-type canvas-relative denominator figures / counts:
  glass: OVERSAMPLE_MUL, // baseSize = minDim·0.3/gran
  'wood-block': OVERSAMPLE_MUL, // blockSize = baseBlockSize/gran
  penrose: OVERSAMPLE_MUL, // radius = max(w,h)·0.7/gran (task GUESSED none — proven mul)
  voronoi: OVERSAMPLE_MUL, // numSeeds ∝ gran²
  crystal: OVERSAMPLE_MUL, // numSeeds ∝ gran²
  'cracked-earth': OVERSAMPLE_MUL, // numSeeds ∝ gran²
  'giraffe-reticulation': OVERSAMPLE_MUL, // numSeeds ∝ gran²
  'kamon-tile': OVERSAMPLE_MUL, // A-type: cellSize = max(w,h)/gridDivisions
  'concentration-lines': OVERSAMPLE_MUL, // innerRadius = baseSize/gran
  'beta-flash': OVERSAMPLE_MUL, // innerR = halfMin/gran
  kakeami: OVERSAMPLE_MUL, // lineSpacing/gran + tileSize/gran
  komawari: OVERSAMPLE_MUL, // gutterWidth/gran + borderWidth/gran
  'flow-lines': OVERSAMPLE_MUL, // halfLen = diagonal/gran
  ikat: OVERSAMPLE_MUL, // bandWidth/gran
  phyllotaxis: OVERSAMPLE_MUL, // numDots ∝ gran
  moire: OVERSAMPLE_MUL, // baseSpacing = lineSpacing/gran
  'flow-particles': OVERSAMPLE_MUL, // gridDim ∝ gran
  hamon: OVERSAMPLE_MUL, // ripple speed/spacing ∝ diagonal/gran
  'wang-tiles': OVERSAMPLE_MUL, // tileSize/gran
  'sierpinski-carpet': OVERSAMPLE_MUL, // size = max(w,h)/gran
  'circle-packing': OVERSAMPLE_MUL, // candidates ∝ gran
  'fractal-canopy': OVERSAMPLE_MUL, // treeCount ∝ gran + baseTrunk/gran
  'nested-polygons': OVERSAMPLE_MUL, // cell = baseCell/gran
  argyle: OVERSAMPLE_MUL, // dw = baseSize/gran
  'sand-ripples': OVERSAMPLE_MUL, // numCrests ∝ gran
  'radial-burst': OVERSAMPLE_MUL, // baseRadius = maxReach/gran
  // Static Patterns 20 II canvas-relative fields: multiplying granularity by
  // the oversample scale restores direct-render feature size/density.
  'astrolabe-rete-plate': OVERSAMPLE_MUL,
  'nomogram-calibrated-scales': OVERSAMPLE_MUL,
  'four-bar-coupler-atlas': OVERSAMPLE_MUL,
  'portolan-rhumb-chart': OVERSAMPLE_MUL,
  'railway-switchyard-plan': OVERSAMPLE_MUL,
  'tetrapod-breakwater-scatter': OVERSAMPLE_MUL,
  'jamming-force-chain-pack': OVERSAMPLE_MUL,
  'saffman-taylor-fingering': OVERSAMPLE_MUL,
  'schlieren-shock-cells': OVERSAMPLE_MUL,
  'breeze-block-shadow-screen': OVERSAMPLE_MUL,
  'split-flap-board-mosaic': OVERSAMPLE_MUL,
  'pentomino-exact-cover': OVERSAMPLE_MUL,
  'pianola-roll-perforations': OVERSAMPLE_MUL,
  'semaphore-signal-field': OVERSAMPLE_MUL,
  'sewing-pattern-tissue-overlay': OVERSAMPLE_MUL,
  'torn-poster-layers': OVERSAMPLE_MUL,
  // Static Patterns 20 III canvas-relative denominator/count fields. At
  // 1200 with ×3 compensation each produces the same feature scale as 400@g=1.
  'opus-reticulatum-wall': OVERSAMPLE_MUL,
  'dead-end-pruning-maze': OVERSAMPLE_MUL,
  'monkey-fist-cutaway': OVERSAMPLE_MUL,
  'tablet-weaving-cards': OVERSAMPLE_MUL,
  'involute-gear-construction': OVERSAMPLE_MUL,
  'weaire-phelan-cell-atlas': OVERSAMPLE_MUL,
  'feather-barbule-zipper': OVERSAMPLE_MUL,
  'poggendorff-occlusion-grid': OVERSAMPLE_MUL,
  'tensegrity-prism-array': OVERSAMPLE_MUL,
  'talking-drum-lacing': OVERSAMPLE_MUL,
  'tongkonan-facade-panels': OVERSAMPLE_MUL,
  'rusticated-arch-masonry': OVERSAMPLE_MUL,
  'phenakistoscope-slits': OVERSAMPLE_MUL,
  'bastion-fort-plan': OVERSAMPLE_MUL,
  'relay-ladder-logic': OVERSAMPLE_MUL,
  'cone-crack-section': OVERSAMPLE_MUL,
  'stencil-bridge-letterforms': OVERSAMPLE_MUL,
  // Shader-Inspired Patterns 40 (pgen#4986): the committed 400/1200 crop proof
  // confirms that multiplying granularity restores canvas-relative structure.
  'nacre-growth-terraces': OVERSAMPLE_MUL,
  'retroreflective-bead-sheet': OVERSAMPLE_MUL,
  'lenticular-palette-flip': OVERSAMPLE_MUL,
  'microprism-foil-sweep': OVERSAMPLE_MUL,
  'anodized-interference-bands': OVERSAMPLE_MUL,
  'chromatic-penumbra-lattice': OVERSAMPLE_MUL,
  'sea-surface-sunglint': OVERSAMPLE_MUL,
  'frost-thaw-windows': OVERSAMPLE_MUL,
  'rayleigh-benard-cell-map': OVERSAMPLE_MUL,
  'taylor-couette-vortex-section': OVERSAMPLE_MUL,
  'kelvin-helmholtz-billow-train': OVERSAMPLE_MUL,
  'lagrangian-dye-fold': OVERSAMPLE_MUL,
  'hall-effect-current-map': OVERSAMPLE_MUL,
  'polarization-ellipse-tiles': OVERSAMPLE_MUL,
  'electrostatic-equipotential-drift': OVERSAMPLE_MUL,
  'magnetic-domain-wall-creep': OVERSAMPLE_MUL,
  'marangoni-cell-mosaic': OVERSAMPLE_MUL,
  'interferometer-fringe-shear': OVERSAMPLE_MUL,
  'capillary-soak-front': OVERSAMPLE_MUL,
  'contour-basin-fill-tide': OVERSAMPLE_MUL,
  'subpixel-moire-screen': OVERSAMPLE_MUL,
  'thermal-printer-ghost-roll': OVERSAMPLE_MUL,
  'flip-dot-ripple-wall': OVERSAMPLE_MUL,
  'e-ink-refresh-front': OVERSAMPLE_MUL,
  'codec-motion-vector-blocks': OVERSAMPLE_MUL,
  'stereographic-circle-net': OVERSAMPLE_MUL,
  'zipper-color-exchange': OVERSAMPLE_MUL,
  'venetian-slat-depth-wave': OVERSAMPLE_MUL,
  'clifford-torus-projection': OVERSAMPLE_MUL,
  'quaternion-julia-slice': OVERSAMPLE_MUL,
  'mobius-ribbon-conveyor': OVERSAMPLE_MUL,
  'conformal-square-disk-flow': OVERSAMPLE_MUL,
  'radiolarian-silica-atlas': OVERSAMPLE_MUL,
  'siphonophore-bell-chain': OVERSAMPLE_MUL,
  'ctenophore-comb-pulse': OVERSAMPLE_MUL,
  'cephalopod-chromatophore-wave': OVERSAMPLE_MUL,
  'acoustic-metamaterial-cells': OVERSAMPLE_MUL,
  'photonic-crystal-defect-waveguide': OVERSAMPLE_MUL,
  'nematic-director-defect-drift': OVERSAMPLE_MUL,
  'acoustic-levitation-node-drift': OVERSAMPLE_MUL,
  // Illustrated Patterns 50 (pgen#6847)
  'sumi-brush-sweeps': OVERSAMPLE_MUL,
  'dry-brush-plaid': OVERSAMPLE_MUL,
  'ink-splatter-bursts': OVERSAMPLE_MUL,
  'enso-brush-rings': OVERSAMPLE_MUL,
  'gouache-dab-foliage': OVERSAMPLE_MUL,
  'crayon-scribble-blocks': OVERSAMPLE_MUL,
  'chalkboard-doodles': OVERSAMPLE_MUL,
  'one-line-faces': OVERSAMPLE_MUL,
  'pencil-hatch-patches': OVERSAMPLE_MUL,
  'marker-swipe-overlaps': OVERSAMPLE_MUL,
  'organic-cutout-fronds': OVERSAMPLE_MUL,
  'torn-paper-strips': OVERSAMPLE_MUL,
  'washi-tape-collage': OVERSAMPLE_MUL,
  'origami-crane-toss': OVERSAMPLE_MUL,
  'sticker-sheet-peel': OVERSAMPLE_MUL,
  'wildflower-meadow': OVERSAMPLE_MUL,
  'ditsy-floral-toss': OVERSAMPLE_MUL,
  'eucalyptus-garlands': OVERSAMPLE_MUL,
  'mushroom-forest-floor': OVERSAMPLE_MUL,
  'poppy-field-layers': OVERSAMPLE_MUL,
  'swallow-flock-arcs': OVERSAMPLE_MUL,
  'sardine-school-swirl': OVERSAMPLE_MUL,
  'napping-cat-loaves': OVERSAMPLE_MUL,
  'jellyfish-lanterns': OVERSAMPLE_MUL,
  'moth-specimen-board': OVERSAMPLE_MUL,
  'citrus-slice-toss': OVERSAMPLE_MUL,
  'sushi-counter-rows': OVERSAMPLE_MUL,
  'wrapped-candy-toss': OVERSAMPLE_MUL,
  'vegetable-crosscuts': OVERSAMPLE_MUL,
  'coffee-ring-stains': OVERSAMPLE_MUL,
  'night-window-facade': OVERSAMPLE_MUL,
  'hillside-rooftop-town': OVERSAMPLE_MUL,
  'umbrella-crossing': OVERSAMPLE_MUL,
  'sailboat-regatta': OVERSAMPLE_MUL,
  'puffy-cloud-stack': OVERSAMPLE_MUL,
  'stationery-flatlay': OVERSAMPLE_MUL,
  'postage-stamp-sheet': OVERSAMPLE_MUL,
  'cassette-mixtape-grid': OVERSAMPLE_MUL,
  'pixel-creature-parade': OVERSAMPLE_MUL,
  'jigsaw-puzzle-pieces': OVERSAMPLE_MUL,
  'giant-letter-crops': OVERSAMPLE_MUL,
  'punctuation-parade': OVERSAMPLE_MUL,
  'striped-numeral-lines': OVERSAMPLE_MUL,
  'modular-alphabet-blocks': OVERSAMPLE_MUL,
  'asemic-handwriting-lines': OVERSAMPLE_MUL,
  'corner-blob-bloom': OVERSAMPLE_NONE,
  'sprig-wreath-frame': OVERSAMPLE_NONE,
  'oversized-arc-overlap': OVERSAMPLE_NONE,
  'shape-pile-bottom': OVERSAMPLE_NONE,
  'grainy-gradient-orbs': OVERSAMPLE_NONE,

  // Creative Patterns 50 (pgen#6885)
  'palette-knife-impasto': OVERSAMPLE_MUL,
  'paint-drip-curtain': OVERSAMPLE_NONE,
  'scratch-art-reveal': OVERSAMPLE_MUL,
  'wax-resist-wash': OVERSAMPLE_MUL,
  'spray-stencil-layers': OVERSAMPLE_MUL,
  'paper-quilling-coils': OVERSAMPLE_MUL,
  'papel-picado-banners': OVERSAMPLE_MUL,
  'suminagashi-ink-rings': OVERSAMPLE_MUL,
  'kirigami-slit-lattice': OVERSAMPLE_MUL,
  'miura-fold-sheet': OVERSAMPLE_MUL,
  'octopus-tentacle-weave': OVERSAMPLE_MUL,
  'dachshund-tangle': OVERSAMPLE_MUL,
  'flamingo-neck-curves': OVERSAMPLE_NONE,
  'birds-on-wires': OVERSAMPLE_MUL,
  'chameleon-camouflage': OVERSAMPLE_MUL,
  'jewel-beetle-parade': OVERSAMPLE_MUL,
  'ant-farm-tunnels': OVERSAMPLE_NONE,
  'constellation-creatures': OVERSAMPLE_MUL,
  'snow-track-crossings': OVERSAMPLE_MUL,
  'yokai-night-parade': OVERSAMPLE_NONE,
  'pivot-irrigation-fields': OVERSAMPLE_MUL,
  'salt-evaporation-ponds': OVERSAMPLE_MUL,
  'coral-atoll-islands': OVERSAMPLE_MUL,
  'city-lights-aerial': OVERSAMPLE_MUL,
  'treasure-map-isles': OVERSAMPLE_MUL,
  'sports-court-lines': OVERSAMPLE_MUL,
  'pool-lane-swimmers': OVERSAMPLE_MUL,
  'beach-day-overhead': OVERSAMPLE_MUL,
  'parking-lot-overhead': OVERSAMPLE_MUL,
  'cutaway-house-rooms': OVERSAMPLE_NONE,
  'bookshelf-spines': OVERSAMPLE_MUL,
  'laundry-line-breeze': OVERSAMPLE_MUL,
  'domino-chain-topple': OVERSAMPLE_MUL,
  'marble-run-ramps': OVERSAMPLE_MUL,
  'tangram-figures': OVERSAMPLE_MUL,
  'roller-coaster-loops': OVERSAMPLE_MUL,
  'balance-mobile-shapes': OVERSAMPLE_NONE,
  'xray-luggage-scan': OVERSAMPLE_MUL,
  'retro-desktop-windows': OVERSAMPLE_MUL,
  'flowing-music-staves': OVERSAMPLE_MUL,
  'granny-square-blanket': OVERSAMPLE_MUL,
  'flip-sequin-swipe': OVERSAMPLE_MUL,
  'lace-doily-overlap': OVERSAMPLE_MUL,
  'temari-thread-balls': OVERSAMPLE_MUL,
  'mizuhiki-cord-knots': OVERSAMPLE_MUL,
  'supergraphic-stripe-bends': OVERSAMPLE_NONE,
  'flower-power-daisies': OVERSAMPLE_MUL,
  'nouveau-whiplash-lilies': OVERSAMPLE_MUL,
  'psychedelic-poster-swirls': OVERSAMPLE_MUL,
  'geometric-face-tiles': OVERSAMPLE_MUL,

  // Creative Patterns 50, round 2 (pgen#6902)
  'bubble-wrap-sheet': OVERSAMPLE_MUL,
  'inflated-foil-shapes': OVERSAMPLE_MUL,
  'crumpled-paper-folds': OVERSAMPLE_MUL,
  'cats-eye-marbles': OVERSAMPLE_MUL,
  'stained-paper-lanterns': OVERSAMPLE_NONE,
  'masking-tape-painting': OVERSAMPLE_MUL,
  'carved-stamp-prints': OVERSAMPLE_MUL,
  'paint-by-number-partial': OVERSAMPLE_NONE,
  'double-exposure-portraits': OVERSAMPLE_MUL,
  'plasticine-garden': OVERSAMPLE_MUL,
  'penguin-huddle': OVERSAMPLE_MUL,
  'sleeping-fox-dens': OVERSAMPLE_NONE,
  'dewdrop-spiderwebs': OVERSAMPLE_MUL,
  'owl-hollow-trees': OVERSAMPLE_MUL,
  'bumblebee-garden-flights': OVERSAMPLE_MUL,
  'cactus-pot-parade': OVERSAMPLE_MUL,
  'underground-garden-section': OVERSAMPLE_MUL,
  'tide-pool-treasures': OVERSAMPLE_MUL,
  'stacked-stone-cairns': OVERSAMPLE_MUL,
  'firewood-log-stack': OVERSAMPLE_MUL,
  'hot-air-balloon-drift': OVERSAMPLE_NONE,
  'paper-plane-loops': OVERSAMPLE_MUL,
  'kite-festival-tails': OVERSAMPLE_MUL,
  'lighthouse-beam-coast': OVERSAMPLE_NONE,
  'cable-car-peaks': OVERSAMPLE_NONE,
  'suspension-bridge-spans': OVERSAMPLE_NONE,
  'container-port-stacks': OVERSAMPLE_MUL,
  'train-window-views': OVERSAMPLE_MUL,
  'ferris-wheel-lights': OVERSAMPLE_MUL,
  'bicycle-parade': OVERSAMPLE_MUL,
  'pasta-shape-toss': OVERSAMPLE_MUL,
  'ice-cream-parlour': OVERSAMPLE_MUL,
  'bento-box-compartments': OVERSAMPLE_MUL,
  'pomegranate-seed-bursts': OVERSAMPLE_MUL,
  'teacup-stack-towers': OVERSAMPLE_NONE,
  'nesting-doll-lineup': OVERSAMPLE_MUL,
  'sewing-button-jar': OVERSAMPLE_MUL,
  'yarn-ball-knitting': OVERSAMPLE_MUL,
  'playing-card-fans': OVERSAMPLE_MUL,
  'vinyl-record-crate': OVERSAMPLE_MUL,
  'neon-sign-tubes': OVERSAMPLE_MUL,
  'side-scroller-level': OVERSAMPLE_NONE,
  'motion-study-frames': OVERSAMPLE_MUL,
  'exploded-view-parts': OVERSAMPLE_MUL,
  'theatre-audience-rows': OVERSAMPLE_NONE,
  'midcentury-boomerangs': OVERSAMPLE_MUL,
  'delft-picture-tiles': OVERSAMPLE_MUL,
  'willow-bough-wallpaper': OVERSAMPLE_MUL,
  'hanabi-festival-night': OVERSAMPLE_NONE,
  'wagashi-sweets-tray': OVERSAMPLE_MUL,

  // Creative Patterns 50, round 3 (pgen#6917)
  'rain-on-window-bokeh': OVERSAMPLE_NONE,
  'thunderstorm-towers': OVERSAMPLE_NONE,
  'snow-globe-shelf': OVERSAMPLE_NONE,
  'puddle-reflections': OVERSAMPLE_NONE,
  'iceberg-undersides': OVERSAMPLE_NONE,
  'kelp-forest-sunbeams': OVERSAMPLE_NONE,
  'desert-caravan-dunes': OVERSAMPLE_NONE,
  'waterfall-gorge-steps': OVERSAMPLE_NONE,
  'snow-monkey-hot-spring': OVERSAMPLE_NONE,
  'moonlit-lake-ripples': OVERSAMPLE_NONE,
  'sneaker-lineup': OVERSAMPLE_MUL,
  'masquerade-masks': OVERSAMPLE_MUL,
  'embroidery-hoop-samplers': OVERSAMPLE_MUL,
  'zipper-reveals': OVERSAMPLE_MUL,
  'denim-patch-jacket': OVERSAMPLE_MUL,
  'applique-animal-quilt': OVERSAMPLE_MUL,
  'folding-fan-scatter': OVERSAMPLE_MUL,
  'gemstone-necklace-drapes': OVERSAMPLE_MUL,
  'millefleur-tapestry-hunt': OVERSAMPLE_MUL,
  'carousel-horses': OVERSAMPLE_NONE,
  'rocket-blueprint-sheets': OVERSAMPLE_MUL,
  'laboratory-glassware': OVERSAMPLE_MUL,
  'planet-cutaways': OVERSAMPLE_MUL,
  'dinosaur-fossil-dig': OVERSAMPLE_NONE,
  'clockwork-movements': OVERSAMPLE_MUL,
  'robot-assembly-line': OVERSAMPLE_MUL,
  'pinball-playfield': OVERSAMPLE_MUL,
  'vending-machine-night': OVERSAMPLE_MUL,
  'voxel-island-dioramas': OVERSAMPLE_MUL,
  'isometric-room-boxes': OVERSAMPLE_MUL,
  'cloud-dragon-coils': OVERSAMPLE_MUL,
  'marginalia-vine-beasts': OVERSAMPLE_MUL,
  'greek-vase-friezes': OVERSAMPLE_MUL,
  'fairytale-forest-cutouts': OVERSAMPLE_NONE,
  'celestial-card-spread': OVERSAMPLE_MUL,
  'roman-mosaic-sea': OVERSAMPLE_MUL,
  'leaded-glass-birds': OVERSAMPLE_MUL,
  'chess-midgame-board': OVERSAMPLE_MUL,
  'curiosity-cabinet-drawers': OVERSAMPLE_MUL,
  'lucky-charm-steps': OVERSAMPLE_MUL,
  'zebra-herd-illusion': OVERSAMPLE_MUL,
  'bird-to-fish-morph': OVERSAMPLE_NONE,
  'halftone-eye-closeups': OVERSAMPLE_MUL,
  'engraved-celestial-chart': OVERSAMPLE_MUL,
  'ticket-stub-collage': OVERSAMPLE_MUL,
  'matchbox-label-wall': OVERSAMPLE_MUL,
  'graffiti-wall-burst': OVERSAMPLE_MUL,
  'manga-action-panels': OVERSAMPLE_MUL,
  'hedge-maze-gardens': OVERSAMPLE_MUL,
  'sailor-knot-board': OVERSAMPLE_MUL,

  // Creative Patterns 50, round 4 (pgen#6934)
  'romanesco-spiral-heads': OVERSAMPLE_MUL,
  'leaf-vein-skeletons': OVERSAMPLE_MUL,
  'frost-fern-panes': OVERSAMPLE_NONE,
  'nautilus-shell-cutaways': OVERSAMPLE_MUL,
  'mushroom-gill-undersides': OVERSAMPLE_NONE,
  'honeycomb-bee-city': OVERSAMPLE_MUL,
  'soap-foam-rainbows': OVERSAMPLE_MUL,
  'turing-fish-skins': OVERSAMPLE_NONE,
  'slot-canyon-walls': OVERSAMPLE_NONE,
  'deep-sea-lantern-fish': OVERSAMPLE_NONE,
  'viking-longship-fleet': OVERSAMPLE_NONE,
  'carved-beast-doors': OVERSAMPLE_MUL,
  'wax-print-bird-cloth': OVERSAMPLE_MUL,
  'painted-house-fronts': OVERSAMPLE_NONE,
  'beaded-collar-rings': OVERSAMPLE_MUL,
  'shadow-puppet-theatre': OVERSAMPLE_MUL,
  'festival-elephant-procession': OVERSAMPLE_MUL,
  'pierced-screen-gardens': OVERSAMPLE_MUL,
  'painted-dome-looking-up': OVERSAMPLE_MUL,
  'tiled-stair-risers': OVERSAMPLE_MUL,
  'impossible-staircase-town': OVERSAMPLE_MUL,
  'picture-in-picture-frames': OVERSAMPLE_MUL,
  'jigsaw-picture-partial': OVERSAMPLE_MUL,
  'origami-animal-folds': OVERSAMPLE_MUL,
  'harlequin-acrobat-towers': OVERSAMPLE_MUL,
  'hamster-tunnel-city': OVERSAMPLE_MUL,
  'plumbing-pipe-maze': OVERSAMPLE_MUL,
  'pretzel-knot-bakery': OVERSAMPLE_MUL,
  'headphone-cord-tangle': OVERSAMPLE_MUL,
  'modular-synth-patchbay': OVERSAMPLE_MUL,
  'deckchair-canvas-rows': OVERSAMPLE_MUL,
  'picnic-blanket-spread': OVERSAMPLE_NONE,
  'terrier-tartan-coats': OVERSAMPLE_MUL,
  'drum-kit-overhead': OVERSAMPLE_MUL,
  'ladybird-leaf-walk': OVERSAMPLE_MUL,
  'surfers-curling-waves': OVERSAMPLE_MUL,
  'ski-slope-zigzags': OVERSAMPLE_MUL,
  'victorian-glasshouse-palms': OVERSAMPLE_MUL,
  'scaffold-building-site': OVERSAMPLE_MUL,
  'chimney-pot-rooftops': OVERSAMPLE_MUL,
  'thought-bubble-dreams': OVERSAMPLE_MUL,
  'animal-speech-chorus': OVERSAMPLE_MUL,
  'megaphone-shout-bursts': OVERSAMPLE_MUL,
  'crayon-kid-drawings': OVERSAMPLE_MUL,
  'sketchbook-bird-studies': OVERSAMPLE_MUL,
  'pressed-flower-pages': OVERSAMPLE_MUL,
  'painted-postcard-journeys': OVERSAMPLE_MUL,
  'paper-doll-wardrobe': OVERSAMPLE_MUL,
  'love-letter-envelopes': OVERSAMPLE_MUL,
  'broken-china-mosaic': OVERSAMPLE_MUL,

  // Creative Patterns 50, round 5 (pgen#6944)
  'carp-streamer-sky': OVERSAMPLE_NONE,
  'wish-paper-bamboo': OVERSAMPLE_MUL,
  'pumpkin-lantern-porch': OVERSAMPLE_MUL,
  'gingerbread-house-street': OVERSAMPLE_MUL,
  'advent-window-houses': OVERSAMPLE_MUL,
  'bauble-mirror-tree': OVERSAMPLE_MUL,
  'painted-egg-baskets': OVERSAMPLE_MUL,
  'rangoli-powder-courtyard': OVERSAMPLE_MUL,
  'maypole-ribbon-dance': OVERSAMPLE_MUL,
  'ice-palace-halls': OVERSAMPLE_MUL,
  'cheese-counter-holes': OVERSAMPLE_MUL,
  'waffle-syrup-pools': OVERSAMPLE_MUL,
  'sandwich-layer-towers': OVERSAMPLE_NONE,
  'spice-market-cones': OVERSAMPLE_MUL,
  'chocolate-box-assortment': OVERSAMPLE_MUL,
  'pizza-table-overhead': OVERSAMPLE_MUL,
  'honey-dipper-drips': OVERSAMPLE_MUL,
  'noodle-bowl-swirls': OVERSAMPLE_MUL,
  'fruit-crate-market': OVERSAMPLE_MUL,
  'cake-piping-rosettes': OVERSAMPLE_MUL,
  'pond-life-microscope': OVERSAMPLE_MUL,
  'butterfly-wing-closeups': OVERSAMPLE_MUL,
  'bird-egg-collection': OVERSAMPLE_MUL,
  'tree-ring-stories': OVERSAMPLE_MUL,
  'feather-study-plates': OVERSAMPLE_MUL,
  'crystal-cave-explorers': OVERSAMPLE_NONE,
  'mountain-trail-map': OVERSAMPLE_MUL,
  'iron-filing-fields': OVERSAMPLE_MUL,
  'snail-garden-spirals': OVERSAMPLE_MUL,
  'beehive-to-meadow-map': OVERSAMPLE_MUL,
  'toy-train-tracks': OVERSAMPLE_MUL,
  'spring-toy-staircase': OVERSAMPLE_MUL,
  'rubber-duck-armada': OVERSAMPLE_NONE,
  'gumball-machine-globes': OVERSAMPLE_MUL,
  'pick-up-sticks-scatter': OVERSAMPLE_NONE,
  'brass-band-horns': OVERSAMPLE_MUL,
  'climbing-wall-holds': OVERSAMPLE_NONE,
  'skatepark-bowl-lines': OVERSAMPLE_MUL,
  'juggling-arc-circus': OVERSAMPLE_NONE,
  'marionette-string-stage': OVERSAMPLE_MUL,
  'sun-through-blinds': OVERSAMPLE_NONE,
  'glass-brick-refraction': OVERSAMPLE_NONE,
  'cellophane-shape-overlaps': OVERSAMPLE_MUL,
  'concrete-stair-shadows': OVERSAMPLE_NONE,
  'lace-curtain-window': OVERSAMPLE_NONE,
  'persian-garden-carpet': OVERSAMPLE_NONE,
  'painted-truck-panels': OVERSAMPLE_NONE,
  'carved-gourd-bands': OVERSAMPLE_MUL,
  'painted-folk-cupboards': OVERSAMPLE_NONE,
  'monster-roar-balloons': OVERSAMPLE_MUL,

  // Creative Patterns 50, round 6 (pgen#6962)
  'moon-base-domes': OVERSAMPLE_NONE,
  'campfire-tent-circles': OVERSAMPLE_NONE,
  'floating-island-kingdoms': OVERSAMPLE_MUL,
  'canal-market-boats': OVERSAMPLE_MUL,
  'airport-apron-overhead': OVERSAMPLE_MUL,
  'subway-line-creatures': OVERSAMPLE_MUL,
  'treehouse-village-bridges': OVERSAMPLE_MUL,
  'volcano-lava-cutaways': OVERSAMPLE_NONE,
  'escalator-crossing-halls': OVERSAMPLE_MUL,
  'spiral-stairwell-views': OVERSAMPLE_MUL,
  'sheep-fence-jumpers': OVERSAMPLE_NONE,
  'hedgehog-leaf-rolls': OVERSAMPLE_NONE,
  'sloth-vine-hammocks': OVERSAMPLE_NONE,
  'dalmatian-spot-mixup': OVERSAMPLE_NONE,
  'cardboard-box-cats': OVERSAMPLE_NONE,
  'whale-song-rings': OVERSAMPLE_NONE,
  'hermit-crab-homes': OVERSAMPLE_NONE,
  'turtle-garden-shells': OVERSAMPLE_NONE,
  'starling-shape-clouds': OVERSAMPLE_NONE,
  'hanging-bat-rafters': OVERSAMPLE_NONE,
  'fuse-bead-boards': OVERSAMPLE_MUL,
  'marquetry-wood-inlays': OVERSAMPLE_MUL,
  'enamel-pin-boards': OVERSAMPLE_MUL,
  'pop-up-book-spreads': OVERSAMPLE_MUL,
  'sand-bottle-pictures': OVERSAMPLE_MUL,
  'photogram-object-shadows': OVERSAMPLE_MUL,
  'balloon-animal-parade': OVERSAMPLE_MUL,
  'knitted-jumper-wall': OVERSAMPLE_MUL,
  'macrame-plant-hangers': OVERSAMPLE_MUL,
  'blown-glass-shelf': OVERSAMPLE_MUL,
  'nile-reed-wall-paintings': OVERSAMPLE_MUL,
  'cave-wall-herds': OVERSAMPLE_NONE,
  'stepped-temple-serpents': OVERSAMPLE_NONE,
  'world-tree-interlace': OVERSAMPLE_MUL,
  'heraldic-shield-hall': OVERSAMPLE_MUL,
  'caravanserai-courtyards': OVERSAMPLE_MUL,
  'astrolabe-brass-dials': OVERSAMPLE_MUL,
  'mola-layered-animals': OVERSAMPLE_MUL,
  'unrolled-story-scrolls': OVERSAMPLE_MUL,
  'deco-cinema-fronts': OVERSAMPLE_MUL,
  'fractal-tree-village': OVERSAMPLE_MUL,
  'interlocking-dancer-tiles': OVERSAMPLE_MUL,
  'vase-or-faces-shelf': OVERSAMPLE_MUL,
  'pavement-chalk-illusions': OVERSAMPLE_MUL,
  'weather-in-jars': OVERSAMPLE_MUL,
  'breakfast-machine-chain': OVERSAMPLE_MUL,
  'patchwork-farm-fields': OVERSAMPLE_MUL,
  'cafe-chatter-tables': OVERSAMPLE_MUL,
  'painted-pirogue-beach': OVERSAMPLE_MUL,
  'ninja-rooftop-chase': OVERSAMPLE_NONE,

  // Creative Patterns 50, round 7 (pgen#6992)
  'library-ladder-halls': OVERSAMPLE_MUL,
  'lamp-shop-glow': OVERSAMPLE_MUL,
  'laundromat-drum-rows': OVERSAMPLE_MUL,
  'aquarium-tunnel-visitors': OVERSAMPLE_MUL,
  'capsule-hotel-pods': OVERSAMPLE_MUL,
  'rice-terrace-mirrors': OVERSAMPLE_MUL,
  'bamboo-grove-paths': OVERSAMPLE_MUL,
  'mangrove-root-tangle': OVERSAMPLE_MUL,
  'mineral-spring-pools': OVERSAMPLE_MUL,
  'seabird-cliff-colonies': OVERSAMPLE_MUL,
  'fortune-teller-folds': OVERSAMPLE_MUL,
  'kaleidoscope-bead-chambers': OVERSAMPLE_MUL,
  'music-box-discs': OVERSAMPLE_MUL,
  'folding-screen-cranes': OVERSAMPLE_MUL,
  'key-and-lock-cabinet': OVERSAMPLE_MUL,
  'fruit-in-ice-cubes': OVERSAMPLE_MUL,
  'melted-candle-clusters': OVERSAMPLE_MUL,
  'paint-box-pans': OVERSAMPLE_MUL,
  'amber-insect-drops': OVERSAMPLE_MUL,
  'gargoyle-copper-roofs': OVERSAMPLE_MUL,
  'pangolin-scale-balls': OVERSAMPLE_NONE,
  'moth-lamp-orbits': OVERSAMPLE_NONE,
  'giraffe-neck-weave': OVERSAMPLE_NONE,
  'crocodile-river-logs': OVERSAMPLE_NONE,
  'frog-pond-lifecycle': OVERSAMPLE_NONE,
  'bonsai-tree-shelves': OVERSAMPLE_NONE,
  'dandelion-seed-travellers': OVERSAMPLE_NONE,
  'overgrown-column-ruins': OVERSAMPLE_NONE,
  'pitcher-plant-jungle': OVERSAMPLE_NONE,
  'seed-pod-catalogue': OVERSAMPLE_NONE,
  'synchro-swimmer-rosettes': OVERSAMPLE_NONE,
  'dance-step-footprints': OVERSAMPLE_NONE,
  'braided-hair-patterns': OVERSAMPLE_NONE,
  'crowd-hats-overhead': OVERSAMPLE_NONE,
  'window-cleaner-tower': OVERSAMPLE_NONE,
  'balloon-creature-talk': OVERSAMPLE_NONE,
  'telephone-line-gossip': OVERSAMPLE_NONE,
  'signal-flag-ships': OVERSAMPLE_NONE,
  'samurai-armour-lacing': OVERSAMPLE_NONE,
  'tuk-tuk-traffic-jam': OVERSAMPLE_NONE,
  'hidden-figure-stripes': OVERSAMPLE_MUL,
  'hidden-animal-dot-plates': OVERSAMPLE_MUL,
  'crochet-coral-reef': OVERSAMPLE_MUL,
  'one-path-garden': OVERSAMPLE_NONE,
  'cobblestone-fan-plaza': OVERSAMPLE_MUL,
  'riso-overprint-fruit': OVERSAMPLE_MUL,
  'mosque-lamp-garlands': OVERSAMPLE_NONE,
  'embroidered-saga-cloth': OVERSAMPLE_NONE,
  'stacked-chair-towers': OVERSAMPLE_MUL,
  'pneumatic-tube-post': OVERSAMPLE_MUL,

  // Creative Patterns 50, round 8 (pgen#7013)
  'tornado-farm-spirals': OVERSAMPLE_NONE,
  'ice-fishing-aurora': OVERSAMPLE_NONE,
  'braided-river-delta': OVERSAMPLE_NONE,
  'tulip-field-windmills': OVERSAMPLE_NONE,
  'sandflat-tide-ripples': OVERSAMPLE_MUL,
  'hoodoo-rock-towers': OVERSAMPLE_NONE,
  'glacier-crevasse-ropes': OVERSAMPLE_MUL,
  'giant-lily-pad-pond': OVERSAMPLE_MUL,
  'glowing-bay-kayaks': OVERSAMPLE_NONE,
  'solar-farm-sheep': OVERSAMPLE_NONE,
  'pipe-organ-fronts': OVERSAMPLE_NONE,
  'accordion-bellows-band': OVERSAMPLE_NONE,
  'bell-tower-ringers': OVERSAMPLE_NONE,
  'ship-in-bottle-shelf': OVERSAMPLE_NONE,
  'jacquard-punch-cards': OVERSAMPLE_NONE,
  'pottery-wheel-studio': OVERSAMPLE_NONE,
  'radio-mast-waves': OVERSAMPLE_NONE,
  'spark-coil-laboratory': OVERSAMPLE_NONE,
  'film-strip-stories': OVERSAMPLE_NONE,
  'type-case-ornaments': OVERSAMPLE_NONE,
  'sea-otter-rafts': OVERSAMPLE_NONE,
  'goose-chevron-journey': OVERSAMPLE_NONE,
  'beaver-dam-lodge': OVERSAMPLE_NONE,
  'cow-patch-atlas': OVERSAMPLE_NONE,
  'interlocking-cat-tiles': OVERSAMPLE_NONE,
  'sardine-tin-beds': OVERSAMPLE_NONE,
  'seahorse-seagrass-curls': OVERSAMPLE_NONE,
  'cricket-orchestra-meadow': OVERSAMPLE_NONE,
  'snake-knot-garden': OVERSAMPLE_NONE,
  'tanuki-moon-party': OVERSAMPLE_NONE,
  'sushi-belt-loops': OVERSAMPLE_NONE,
  'steamer-basket-towers': OVERSAMPLE_NONE,
  'chilli-garland-walls': OVERSAMPLE_NONE,
  'soda-fountain-fizz': OVERSAMPLE_NONE,
  'scored-bread-loaves': OVERSAMPLE_NONE,
  'sari-drying-river': OVERSAMPLE_NONE,
  'paper-boat-gutters': OVERSAMPLE_NONE,
  'flower-market-buckets': OVERSAMPLE_NONE,
  'circus-tent-tops': OVERSAMPLE_NONE,
  'soapbox-race-checkers': OVERSAMPLE_NONE,
  'castle-wall-secrets': OVERSAMPLE_MUL,
  'stave-church-roofs': OVERSAMPLE_NONE,
  'engraved-coffee-trays': OVERSAMPLE_MUL,
  'adobe-granary-village': OVERSAMPLE_NONE,
  'museum-statues-at-night': OVERSAMPLE_NONE,
  'woodcut-forest-beasts': OVERSAMPLE_NONE,
  'moire-parasol-crowd': OVERSAMPLE_MUL,
  'waterslide-tower-tangle': OVERSAMPLE_MUL,
  'steam-shape-teapots': OVERSAMPLE_NONE,
  'haunted-house-whispers': OVERSAMPLE_NONE,
  // B-log (mul is correct direction; log2 rounding makes it approximate):
  'hilbert-curve': OVERSAMPLE_MUL,
  'dragon-curve': OVERSAMPLE_MUL,
  'gosper-curve': OVERSAMPLE_MUL,
  'koch-snowflake-tiling': OVERSAMPLE_MUL,
  'pinwheel-tiling': OVERSAMPLE_MUL,
  'rep-tile': OVERSAMPLE_MUL,
};

/**
 * Compensation direction for a pattern's granularity param in the oversample
 * (`useTranslate`) render path. Defaults to `none` for unknown / N/A patterns.
 */
export function getOversampleCompensation(patternType: string): OversampleCompensation {
  return OVERSAMPLE_TABLE[patternType] ?? OVERSAMPLE_NONE;
}

/** Whether a pattern has an explicit entry rather than using the NONE fallback. */
export function hasExplicitOversampleCompensation(patternType: string): boolean {
  return Object.prototype.hasOwnProperty.call(OVERSAMPLE_TABLE, patternType);
}

/**
 * Build PatternOptions for one expanded backing-canvas render.
 *
 * Public params remain the caller's uncompensated raw map. The bounded logical
 * value is read through getLogicalParam() before compensation; a finite
 * effective value for the pattern's exact granularity key is then attached
 * through core's private symbol context, where getParam() can consume it
 * without re-clamping. The backing scale is carried for every expanded render,
 * including NONE patterns and stale/unknown table entries, so generators can
 * make scale-aware safety decisions independently of the compensation law.
 *
 * Invalid scales fall back to 1. Stale keys and non-finite arithmetic safely
 * produce no effective override.
 */
export function withOversampleCompensation(
  options: PatternOptions,
  paramDefs: ParamDef[],
  patternType: string,
  oversampleScale: number = 1,
): PatternOptions {
  const scale = normalizeOversampleScale(oversampleScale);
  const key = getGranularityParamKey(patternType);
  const compensation = getOversampleCompensation(patternType);
  const overrides: Record<string, number> = Object.create(null) as Record<string, number>;

  if (key && compensation !== OVERSAMPLE_NONE && paramDefs.some((def) => def.key === key)) {
    // Crucial ordering: bound untrusted/public input through the paramDef first,
    // then apply the renderer's trusted scale. getParam intentionally does not
    // clamp this effective value a second time.
    const base = getLogicalParam(options, paramDefs, key);
    const effective = compensation === OVERSAMPLE_MUL
      ? base * scale
      : base / scale;
    if (Number.isFinite(effective)) overrides[key] = effective;
  }

  return withPatternRenderContext(options, scale, overrides);
}
