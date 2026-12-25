import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'leaves',
    label: 'Saz Leaves',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  granularityParam(),
];

/**
 * saz-leaf-creep — the long, serrated, curving "saz" leaf of Ottoman court
 * design, repeated as a diagonal vine. Each feathered blade slowly curls and
 * uncurls along its spine, and a sap-bright pulse creeps from base to tip.
 *
 * Motion: spine curvature on `sin(phase)` plus a tip-ward brightness pulse
 * `cos(phase − t·k)`, single cycle, so the bed resets at t=4s (seamless creep).
 */
// scheme-mode: indexed — blade ink from fgColors, vein pulse lerped to accent
export const sazLeafCreep: PatternGenerator = {
  name: 'saz-leaf-creep',
  displayName: 'Saz Leaf Creep',
  description: 'Long serrated Ottoman saz leaves arranged as a diagonal vine, each feathered blade slowly curling and uncurling while a sap-bright pulse creeps from its base out to the tip',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const leaves = Math.round(getParam(options, paramDefs, 'leaves'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const n = Math.max(4, Math.round(leaves * granularity));
    const span = Math.hypot(width, height);
    const step = span / n;
    const bladeLen = step * 1.85;

    const phase = loopPhase(options.timeSec, 4, 1);

    // Tile multiple parallel vine lanes across the canvas. A single diagonal
    // vine leaves ~95% of the canvas blank, so we repeat the lane offset along
    // the perpendicular (+45°) axis until the whole field is populated. The
    // lane spacing is keyed to the blade length so neighbouring lanes overlap
    // into a continuous foliate field rather than thin isolated strips.
    const baseAng = -Math.PI / 4;
    const perpAng = baseAng + Math.PI / 2;
    const perpDx = Math.cos(perpAng);
    const perpDy = Math.sin(perpAng);
    // Diagonal extent the lanes must cover (corner-to-corner along +45°).
    const perpExtent = Math.abs(width * perpDx) + Math.abs(height * perpDy);
    // Cover the canvas with lanes spaced just under a blade-length apart, but
    // CAP the count: bladeLen ~ span/n shrinks as leaves/granularity rise, so
    // an uncapped `perpExtent / laneSpacing` would grow O(n) lanes × O(n)
    // blades-per-lane = O(n²) draws (≈26k fills at max), blowing the low-tier
    // perfScore budget. The cap bounds worst-case work; finer granularity still
    // adds detail by packing more blades ALONG each lane (n+2 per lane).
    // Cover the canvas with lanes spaced just under a blade-length apart, but
    // CAP the count: bladeLen ~ span/n shrinks as leaves/granularity rise, so
    // an uncapped `perpExtent / laneSpacing` would grow O(n) lanes × O(n)
    // blades-per-lane = O(n²) draws (≈26k fills at max), blowing the low-tier
    // perfScore budget. The cap bounds worst-case work; finer granularity still
    // adds detail by packing more blades ALONG each lane (n+2 per lane).
    const MAX_LANES = 24;
    const wantSpacing = bladeLen * 0.62;
    const laneCount = Math.min(
      MAX_LANES,
      Math.max(3, Math.ceil(perpExtent / wantSpacing) + 1),
    );
    // Distribute the (possibly capped) lanes evenly across the full diagonal
    // extent so the canvas stays covered even once the cap clamps the count.
    const laneSpacing = perpExtent / (laneCount - 1);

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const drawBlade = (
      bx: number,
      by: number,
      curl: number,
      ink: string,
      accent: string,
    ): void => {
      const segs = 7;
      // Draw the serrated blade as a tapering ribbon of triangles.
      let px = bx;
      let py = by;
      let ang = baseAng;
      for (let s = 0; s < segs; s++) {
        const u = s / segs;
        ang += curl * 0.18;
        const segLen = (bladeLen / segs) * (1 - u * 0.4);
        const nx = px + Math.cos(ang) * segLen;
        const ny = py + Math.sin(ang) * segLen;
        const halfW = (bladeLen * 0.17) * (1 - u);
        const perp = ang + Math.PI / 2;
        // Brightness pulse creeping toward the tip.
        const lit = 0.5 + 0.5 * Math.cos(phase - u * 4);
        ctx.fillStyle = lerpColor(lerpColor(ink, bg, 0.2), accent, lit * 0.6);
        // Serration: alternate the outer edge in/out.
        const serr = s % 2 === 0 ? 1.4 : 0.8;
        ctx.beginPath();
        ctx.moveTo(px + Math.cos(perp) * halfW, py + Math.sin(perp) * halfW);
        ctx.lineTo(nx + Math.cos(perp) * halfW * serr, ny + Math.sin(perp) * halfW * serr);
        ctx.lineTo(nx - Math.cos(perp) * halfW * 0.5, ny - Math.sin(perp) * halfW * 0.5);
        ctx.lineTo(px - Math.cos(perp) * halfW * 0.5, py - Math.sin(perp) * halfW * 0.5);
        ctx.closePath();
        ctx.fill();
        px = nx;
        py = ny;
      }
      // Central vein.
      ctx.strokeStyle = lerpColor(accent, bg, 0.2);
      ctx.lineWidth = Math.max(1, bladeLen * 0.025);
      ctx.beginPath();
      ctx.moveTo(bx, by);
      let vx = bx;
      let vy = by;
      let va = baseAng;
      for (let s = 0; s < segs; s++) {
        va += curl * 0.18;
        const u = s / segs;
        const segLen = (bladeLen / segs) * (1 - u * 0.4);
        vx += Math.cos(va) * segLen;
        vy += Math.sin(va) * segLen;
        ctx.lineTo(vx, vy);
      }
      ctx.stroke();
    };

    for (let lane = 0; lane < laneCount; lane++) {
      // Centre the lane bundle, then march along the perpendicular axis. A
      // half-lane stagger per lane interleaves blades between neighbouring
      // vines so the field reads as woven foliage, not parallel rails.
      const laneOff = (lane - (laneCount - 1) / 2) * laneSpacing;
      const stagger = (lane % 2) * 0.5;
      const offX = perpDx * laneOff;
      const offY = perpDy * laneOff;
      for (let i = 0; i < n + 2; i++) {
        // March blades along the main diagonal, base off-canvas top-left.
        const t = (i + stagger) / n;
        const bx = -width * 0.2 + t * (width * 1.4) + offX;
        const by = height * 1.1 - t * (height * 1.4) + offY;
        const curl = Math.sin(phase + i * 0.6 + lane * 0.9) * 0.7;
        const ink = palette[(i + lane) % palette.length];
        const accent = palette[(i + lane + 1) % palette.length];
        drawBlade(bx, by, curl, ink, accent);
      }
    }
  },
};
