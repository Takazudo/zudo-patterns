import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'treeCount', label: 'Tree Count', min: 2, max: 10, step: 1, defaultValue: 5 },
  // 'maxDepth' key has no structural substring, but it is the branch recursion
  // depth that rebuilds the whole canopy per value → structural (pgen#2185/pgen#2189).
  { type: 'slider', key: 'maxDepth', label: 'Branch Depth', min: 4, max: 10, step: 1, defaultValue: 8, modulationProfile: 'structural' },
  { type: 'slider', key: 'branchAngle', label: 'Branch Angle', min: 12, max: 55, step: 1, defaultValue: 28 },
  { type: 'slider', key: 'lengthDecay', label: 'Length Decay', min: 0.55, max: 0.82, step: 0.01, defaultValue: 0.72 },
  { type: 'slider', key: 'angleJitter', label: 'Angle Jitter', min: 0, max: 0.5, step: 0.05, defaultValue: 0.15 },
  // Pattern Granularity Refactor (pgen#2108): per-pattern granularity (former global
  // "zoom"). granularity:true → skipped before rand() (zero PRNG draws, never
  // seed-randomized); default 1 reproduces the pre-refactor zoom=1 render.
  granularityParam(),
  // Trunk length as fraction of canvas height. Default 0.32 preserves the
  // current hardcoded value; seedRandomize:false keeps default look unchanged.
  { type: 'slider', key: 'trunkHeight', label: 'Trunk Height', min: 0.1, max: 0.6, step: 0.01, defaultValue: 0.32, advanced: true },
  // Tip lightening: branches lighten toward canopy tips by t * amount.
  // Default 0.35 preserves the current hardcoded value.
  { type: 'slider', key: 'tipLighten', label: 'Tip Lighten', min: 0, max: 0.8, step: 0.05, defaultValue: 0.35, advanced: true },
  // Stroke width taper rate per depth level. Default 0.7 preserves the
  // current hardcoded value (maxDepth - depth) * 0.7.
  { type: 'slider', key: 'widthTaper', label: 'Width Taper', min: 0.2, max: 1.5, step: 0.05, defaultValue: 0.7, advanced: true },
];

/**
 * Recursive binary branching trees (fractal canopy). Each tree starts as a
 * trunk on the baseline and splits into two child branches per level, with the
 * branch angle and length decaying per level; stroke width tapers with depth.
 * Several trees are tiled along the bottom edge.
 */
// scheme-mode: semantic — bg sky + branch colors from fg pool, lightened toward the canopy tips
export const fractalCanopy: PatternGenerator = {
  name: 'fractal-canopy',
  displayName: 'Fractal Canopy',
  description: 'Bare branching trees where every limb forks into two ever-shorter twigs, growing a delicate winter-canopy silhouette',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const treeCount = getParam(options, paramDefs, 'treeCount');
    const maxDepth = getParam(options, paramDefs, 'maxDepth');
    const branchAngle = (getParam(options, paramDefs, 'branchAngle') * Math.PI) / 180;
    const lengthDecay = getParam(options, paramDefs, 'lengthDecay');
    const angleJitter = getParam(options, paramDefs, 'angleJitter');
    const granularity = getParam(options, paramDefs, 'granularity');
    const trunkHeight = getParam(options, paramDefs, 'trunkHeight');
    const tipLighten = getParam(options, paramDefs, 'tipLighten');
    const widthTaper = getParam(options, paramDefs, 'widthTaper');

    const shuffled = shuffleArray(fgColors, rand);

    // Granularity scales tree count up (smaller trees, more of them).
    const effectiveTrees = Math.max(1, Math.round(treeCount * granularity));
    const slotWidth = width / effectiveTrees;
    // Trunk length relative to canvas height, divided by granularity so trees shrink as it rises.
    const baseTrunk = (height * trunkHeight) / granularity;

    for (let i = 0; i < effectiveTrees; i++) {
      const cx = slotWidth * (i + 0.5);
      const trunkLen = baseTrunk * (0.8 + rand() * 0.4);
      const startAngle = -Math.PI / 2 + (rand() * 2 - 1) * 0.1;
      const color = shuffled[i % shuffled.length];
      drawBranch(
        ctx,
        cx,
        height,
        startAngle,
        trunkLen,
        0,
        maxDepth,
        branchAngle,
        lengthDecay,
        angleJitter,
        color,
        rand,
        tipLighten,
        widthTaper,
      );
    }
  },
};

function drawBranch(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  length: number,
  depth: number,
  maxDepth: number,
  branchAngle: number,
  lengthDecay: number,
  angleJitter: number,
  color: string,
  rand: () => number,
  tipLighten: number,
  widthTaper: number,
): void {
  // Stop at the depth cap or when branches become sub-pixel (guarantees termination at 64x64).
  if (depth >= maxDepth || length < 0.8) {
    // Still consume rand draws symmetrically? No — only branches that recurse draw jitter.
    return;
  }

  const x2 = x + Math.cos(angle) * length;
  const y2 = y + Math.sin(angle) * length;

  const t = depth / maxDepth;
  ctx.strokeStyle = lighten(color, t * tipLighten);
  ctx.lineWidth = Math.max(0.5, (maxDepth - depth) * widthTaper);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  const jitterL = (rand() * 2 - 1) * angleJitter * branchAngle;
  const jitterR = (rand() * 2 - 1) * angleJitter * branchAngle;
  const nextLen = length * lengthDecay;

  drawBranch(ctx, x2, y2, angle - branchAngle + jitterL, nextLen, depth + 1, maxDepth, branchAngle, lengthDecay, angleJitter, color, rand, tipLighten, widthTaper);
  drawBranch(ctx, x2, y2, angle + branchAngle + jitterR, nextLen, depth + 1, maxDepth, branchAngle, lengthDecay, angleJitter, color, rand, tipLighten, widthTaper);
}
