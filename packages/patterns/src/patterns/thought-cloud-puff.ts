import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Diameter of one thought cloud (its bounding circle) before granularity.
  { type: 'slider', key: 'cloudSize', label: 'Cloud Size', min: 60, max: 200, step: 4, defaultValue: 110 },
  // Number of scalloped puffs (bumps) around each cloud rim.
  { type: 'slider', key: 'puffs', label: 'Rim Puffs', min: 7, max: 16, step: 1, defaultValue: 11 },
  // How deep the scallop bumps stick out, as a fraction of the body radius.
  { type: 'slider', key: 'bumpDepth', label: 'Bump Depth', min: 0.12, max: 0.34, step: 0.02, defaultValue: 0.22 },
  colorOffsetParam(),
  // Granularity divides the cloud size: higher = smaller, denser thought clouds.
  granularityParam({ label: 'Cloud Density' }),
];

/**
 * Thought Cloud Puff — manga thought balloons drawn as scalloped clouds, each
 * trailed by the classic 3-circle dot-tail pointer that shrinks toward a corner.
 * The cloud body stays an OPEN bg-colored interior with only a colored rim so a
 * photo or text can sit inside; the scallops and dot-tails carry the color.
 */
// scheme-mode: semantic — bg interiors, fg rims + dot-tails
export const thoughtCloudPuff: PatternGenerator = {
  name: 'thought-cloud-puff',
  displayName: 'Thought Cloud Puff',
  description: 'Scalloped thought clouds with the classic trailing 3-dot pointer tail',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    // Cap the cloud to the canvas so at least one rim+tail lands at tiny sizes (64×64 sweep).
    const cloudSize = Math.min(
      getParam(options, paramDefs, 'cloudSize') / granularity,
      Math.min(width, height) * 0.8,
    );
    const puffs = Math.round(getParam(options, paramDefs, 'puffs'));
    const bumpDepth = getParam(options, paramDefs, 'bumpDepth');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));

    // Lay clouds on a jittered grid so they spread without crowding.
    const cell = Math.max(24, cloudSize * 1.35);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const bodyR = cloudSize / 2;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Consume rand() unconditionally for PRNG stability.
        const jx = (rand() - 0.5) * cell * 0.4;
        const jy = (rand() - 0.5) * cell * 0.4;
        const phase = rand() * Math.PI * 2;
        const colorIdx = (Math.floor(rand() * fgColors.length) + colorOffset) % fgColors.length;
        const tailDir = rand() * Math.PI * 2;

        const cx = col * cell + cell / 2 + jx;
        const cy = row * cell + cell / 2 + jy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const color = fgColors[colorIdx];

        // Scalloped cloud rim: connect bump arcs around the body circle.
        ctx.lineWidth = Math.max(1, bodyR * 0.07);
        ctx.lineJoin = 'round';
        const bump = bodyR * bumpDepth;
        ctx.beginPath();
        for (let p = 0; p <= puffs; p++) {
          const a = phase + (p / puffs) * Math.PI * 2;
          const px = cx + Math.cos(a) * bodyR;
          const py = cy + Math.sin(a) * bodyR;
          // Control point pushed outward between rim points makes the puff.
          const am = phase + ((p - 0.5) / puffs) * Math.PI * 2;
          const mx = cx + Math.cos(am) * (bodyR + bump);
          const my = cy + Math.sin(am) * (bodyR + bump);
          if (p === 0) ctx.moveTo(px, py);
          else ctx.quadraticCurveTo(mx, my, px, py);
        }
        ctx.closePath();
        // OPEN interior: fill with bg so photo/text can sit inside, then color rim.
        ctx.fillStyle = bg;
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.stroke();

        // 3-circle dot-tail pointer trailing off toward tailDir, shrinking.
        const tx = Math.cos(tailDir);
        const ty = Math.sin(tailDir);
        for (let d = 0; d < 3; d++) {
          const dist = bodyR + bump + bodyR * (0.28 + d * 0.32);
          const dr = bodyR * (0.16 - d * 0.04);
          if (dr <= 0.4) continue;
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(cx + tx * dist, cy + ty * dist, dr, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
