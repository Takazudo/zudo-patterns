import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken, lerpColor, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

// Modulation audit (pgen#2185/pgen#2190): all sliders modulatable (expose-all).
// Profiles via heuristic — spacing → stepped (int; A-type granularity LABEL but
// no `granularity` flag, so NOT the 'granularity' profile), rosetteSize/jitter → smooth.
const paramDefs: ParamDef[] = [
  // Pattern Granularity Refactor (pgen#2113, A): this backing slider IS the granularity
  // control (relabelled). It stays seed-randomized — no granularity flag. The former
  // `spacing / zoom` now reads `spacing` directly.
  { key: 'spacing', label: 'Spacing (Granularity)', type: 'slider', min: 18, max: 80, step: 1, defaultValue: 40 },
  { key: 'rosetteSize', label: 'Rosette Size', type: 'slider', min: 0.4, max: 1, step: 0.05, defaultValue: 0.7 },
  { key: 'jitter', label: 'Jitter', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.4 },
  // Exposed hidden constants (pgen#2459, hardcoded-const → seedRandomize:false so default preserves current look):
  // Ground tint mix toward darkened fg — default 0.2 preserves current look (leopard-rosette.ts:42)
  { key: 'groundTintMix', label: 'Ground Tint Mix', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.2, advanced: true },
  // Arc blob darkness: darken(fg, amount) — default 0.45 preserves current look (leopard-rosette.ts:51)
  { key: 'arcDarkness', label: 'Arc Darkness', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.45, advanced: true },
  // Rosette ring radius factor relative to spacing — default 0.42 preserves current look (leopard-rosette.ts:58)
  { key: 'ringRadiusFactor', label: 'Ring Radius Factor', type: 'slider', min: 0.2, max: 0.6, step: 0.02, defaultValue: 0.42, advanced: true },
  // Ring break probability: blobs skipped when rand() < threshold — default 0.18 (leopard-rosette.ts:74)
  { key: 'breakProbability', label: 'Ring Break Probability', type: 'slider', min: 0, max: 0.5, step: 0.02, defaultValue: 0.18, advanced: true },
];

/**
 * Leopard Rosette — Poisson-disk-distributed centers, each surrounded by a
 * broken ring of 3–6 dark arc blobs over a tan-toned ground, with positional
 * and per-blob jitter so no two rosettes match.
 */
// scheme-mode: semantic — tan ground from fg pool; rosette arcs are darkened fg
export const leopardRosette: PatternGenerator = {
  name: 'leopard-rosette',
  displayName: 'Leopard Rosette',
  description: 'Broken dark arc-blob rosettes scattered over a tan coat ground',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const spacing = getParam(options, paramDefs, 'spacing');
    const rosetteSize = getParam(options, paramDefs, 'rosetteSize');
    const jitter = getParam(options, paramDefs, 'jitter');
    const groundTintMix = getParam(options, paramDefs, 'groundTintMix');
    const arcDarkness = getParam(options, paramDefs, 'arcDarkness');
    const ringRadiusFactor = getParam(options, paramDefs, 'ringRadiusFactor');
    const breakProbability = getParam(options, paramDefs, 'breakProbability');

    // Tan ground: warm light variant of the first fg, painted over bg.
    const groundBase = fgColors[0];
    const ground = lerpColor(groundBase, darken(groundBase, 0.8), groundTintMix);
    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);

    // Poisson-ish spacing via jittered grid sampling (cheap, bounded, even).
    const r = Math.max(12, spacing);

    // Center the rosette lattice so granularity scales symmetrically from the
    // canvas center (centeredGridOrigin returns zero offset at granularity=1 — identity-at-1).
    const { ox, oy } = centeredGridOrigin(width, height, r);

    const cols = Math.max(1, Math.ceil(width / r) + 1);
    const rows = Math.max(1, Math.ceil(height / r) + 1);

    const arcColorBase = darken(fgColors[1 % fgColors.length], arcDarkness);

    for (let gy = -1; gy < rows; gy++) {
      for (let gx = -1; gx < cols; gx++) {
        const cx = gx * r + ox + (rand() - 0.5) * r * jitter;
        const cy = gy * r + oy + (rand() - 0.5) * r * jitter;

        const radius = (r * ringRadiusFactor) * rosetteSize;
        const blobCount = 3 + Math.floor(rand() * 4); // 3–6 arc blobs
        const startAngle = rand() * Math.PI * 2;
        // Inner warm core slightly lighter than ground.
        const core = lerpColor(ground, fgColors[0], 0.35);

        ctx.fillStyle = withAlpha(core, 0.5);
        ctx.beginPath();
        ctx.arc(cx, cy, radius * 0.5, 0, Math.PI * 2);
        ctx.fill();

        for (let b = 0; b < blobCount; b++) {
          // Broken ring: random gaps by skipping blobs (draw rand first).
          const skip = rand();
          const wobble = (rand() - 0.5) * 0.6;
          const blobR = radius * (0.28 + rand() * 0.18);
          if (skip < breakProbability) continue;
          const a = startAngle + (b / blobCount) * Math.PI * 2 + wobble;
          const bx = cx + Math.cos(a) * radius;
          const by = cy + Math.sin(a) * radius;
          ctx.fillStyle = withAlpha(arcColorBase, 0.85);
          ctx.beginPath();
          ctx.ellipse(bx, by, blobR, blobR * 0.7, a, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
