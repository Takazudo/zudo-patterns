import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    // A-type granularity (Pattern Granularity Refactor pgen#2110): this existing
    // seed-randomized slider IS the granularity control (was the former global
    // `zoom` divisor on `cols`). No granularity flag — A-type keeps randomization.
    key: 'tileCount',
    label: 'Tile Count (Granularity)',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    key: 'nestRings',
    label: 'Nested Rings',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 3,
    // Count of concentric rings drawn per tile — each integer adds a whole ring
    // and re-seeds the nesting layout; structural despite the non-needle key. (pgen#2189)
    modulationProfile: 'structural',
  },
  {
    key: 'complexity',
    label: 'Complexity',
    type: 'slider',
    min: 1,
    max: 12,
    step: 1,
    defaultValue: 6,
    // Drives the superformula symmetry order m (= complexity + floor(rand()*complexity)):
    // each integer rebuilds the lobe count AND rescales the per-tile rand spread,
    // so stepping it re-seeds the shape rather than tweaking it. Structural. (pgen#2189)
    modulationProfile: 'structural',
  },
  // Exposed hidden params (pgen#2461): Gielis exponents n1/n2/n3 (rng-scalar sliders) and color rotation.
  // These are the classic supershape controls and transform expressiveness.
  // seedRandomize:true — each param draws one rand() in randomizeDefaults before the existing m draw.
  { key: 'baseN1', label: 'Exponent N1', type: 'slider', min: 0.3, max: 4.3, step: 0.1, defaultValue: 0.3, advanced: true },
  { key: 'baseN2', label: 'Exponent N2', type: 'slider', min: 0.3, max: 4.3, step: 0.1, defaultValue: 0.3, advanced: true },
  { key: 'baseN3', label: 'Exponent N3', type: 'slider', min: 0.3, max: 4.3, step: 0.1, defaultValue: 0.3, advanced: true },
  colorOffsetParam(),
  // Shape size as fraction of cell half-dimension. Was hardcoded 0.45. seedRandomize:false keeps default.
  { key: 'shapeSize', label: 'Shape Size', type: 'slider', min: 0.2, max: 0.7, step: 0.05, defaultValue: 0.45, advanced: true },
  // Per-tile exponent jitter amplitude around the base exponents. Was hardcoded 0.8.
  { key: 'exponentVariety', label: 'Exponent Variety', type: 'slider', min: 0, max: 2, step: 0.1, defaultValue: 0.8, advanced: true },
];

/**
 * Gielis supershape (superformula):
 *   r(φ) = ( |cos(m·φ/4)/a|^n2 + |sin(m·φ/4)/b|^n3 )^(-1/n1)
 * Each grid cell holds a seeded supershape, drawn as nested concentric
 * scaled copies for a flower/star/tile look.
 */
// scheme-mode: semantic — bg base; nested supershape rings stroked/filled from fg pool
export const superformula: PatternGenerator = {
  name: 'superformula',
  displayName: 'Superformula',
  description: 'Grid of flower-like geometric blooms, each built from nested concentric petal rings',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const tileCountParam = Math.max(1, Math.round(getParam(options, paramDefs, 'tileCount')));
    const nestRings = Math.max(1, Math.round(getParam(options, paramDefs, 'nestRings')));
    const complexity = Math.max(1, Math.round(getParam(options, paramDefs, 'complexity')));

    // Tile Count IS the granularity control: more tiles → smaller shapes.
    const cols = Math.max(1, tileCountParam);
    const rows = cols;
    const cellW = width / cols;
    const cellH = height / rows;
    const shapeSize = getParam(options, paramDefs, 'shapeSize');
    const cellR = Math.min(cellW, cellH) * shapeSize;
    const exponentVariety = getParam(options, paramDefs, 'exponentVariety');
    const globalColorOffset = getParam(options, paramDefs, 'colorOffset');

    const palette = fgColors.length > 0 ? fgColors : ['#ffffff'];

    // Seeded superformula exponents, shared shape "family" per render but
    // perturbed per tile for variety. m is still drawn from rand(); the n1/n2/n3
    // base values come from seedRandomized params (randomizeDefaults drew rand() for them).
    const m = complexity + Math.floor(rand() * complexity);
    const baseN1 = getParam(options, paramDefs, 'baseN1');
    const baseN2 = getParam(options, paramDefs, 'baseN2');
    const baseN3 = getParam(options, paramDefs, 'baseN3');

    const samples = 120;

    function superR(phi: number, n1: number, n2: number, n3: number): number {
      const t1 = Math.pow(Math.abs(Math.cos((m * phi) / 4)), n2);
      const t2 = Math.pow(Math.abs(Math.sin((m * phi) / 4)), n3);
      const denom = Math.pow(t1 + t2, 1 / n1);
      if (!isFinite(denom) || denom === 0) return 0;
      return 1 / denom;
    }

    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const cx = (gx + 0.5) * cellW;
        const cy = (gy + 0.5) * cellH;

        // Per-tile parameter jitter (always consumes the same rand draws).
        const n1 = Math.max(0.2, baseN1 + (rand() * 2 - 1) * exponentVariety);
        const n2 = Math.max(0.2, baseN2 + (rand() * 2 - 1) * exponentVariety);
        const n3 = Math.max(0.2, baseN3 + (rand() * 2 - 1) * exponentVariety);
        const rot = rand() * Math.PI * 2;
        const tileColorOffset = (Math.floor(rand() * palette.length) + globalColorOffset) % palette.length;

        // Find max r over the sample set to normalize this tile to cellR.
        let maxR = 0;
        for (let s = 0; s <= samples; s++) {
          const phi = (s / samples) * Math.PI * 2;
          const r = superR(phi, n1, n2, n3);
          if (r > maxR) maxR = r;
        }
        if (maxR <= 0) maxR = 1;

        // Draw nested rings from outermost to innermost.
        for (let ring = 0; ring < nestRings; ring++) {
          const scale = (cellR * (nestRings - ring)) / nestRings / maxR;
          const color = palette[(tileColorOffset + ring) % palette.length];
          ctx.beginPath();
          for (let s = 0; s <= samples; s++) {
            const phi = (s / samples) * Math.PI * 2;
            const r = superR(phi, n1, n2, n3) * scale;
            const px = cx + r * Math.cos(phi + rot);
            const py = cy + r * Math.sin(phi + rot);
            if (s === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
          // Alternate fill/stroke so nested rings read as concentric outlines.
          if (ring % 2 === 0) {
            ctx.fillStyle = withAlpha(color, 0.85);
            ctx.fill();
          } else {
            ctx.lineWidth = Math.max(1, cellR * 0.06);
            ctx.strokeStyle = color;
            ctx.stroke();
          }
        }
      }
    }

    // Stable extra rand() draw.
    shuffleArray(palette, rand);
  },
};
