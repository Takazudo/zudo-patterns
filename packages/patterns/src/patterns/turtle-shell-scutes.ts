import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, createNoise2D, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    // Carapace scute size in pixels (base hex circumradius). Granularity scales it.
    key: 'scuteSize',
    label: 'Scute Size',
    type: 'slider',
    min: 24,
    max: 120,
    step: 2,
    defaultValue: 56,
  },
  {
    // Width of the dark sulcus (groove) drawn between adjacent scutes.
    key: 'grooveWidth',
    label: 'Groove Width',
    type: 'slider',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 3,
  },
  {
    // Irregularity of each scute polygon — higher = more organic, hand-grown look.
    key: 'jitter',
    label: 'Edge Jitter',
    type: 'slider',
    min: 0,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.18,
  },
  {
    // Concentric growth-ring rings etched into the face of each scute.
    key: 'growthRings',
    label: 'Growth Rings',
    type: 'slider',
    min: 0,
    max: 5,
    step: 1,
    defaultValue: 2,
  },
];

/**
 * Turtle Shell Scutes — a tortoise/turtle carapace built from a hex lattice of
 * irregular polygonal scutes. Each scute is a noise-perturbed hexagon separated
 * by dark sulci (grooves), tinted across the palette and etched with faint
 * concentric growth rings, evoking a reptile's bony shell plates.
 */
// scheme-mode: semantic — bg + scute faces / grooves / rings from fg pool
export const turtleShellScutes: PatternGenerator = {
  name: 'turtle-shell-scutes',
  displayName: 'Turtle Shell Scutes',
  description:
    'Tortoise carapace of irregular hexagonal scute plates, ringed with growth lines and divided by dark grooves',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const scuteSize = getParam(options, paramDefs, 'scuteSize') / granularity;
    const grooveWidth = getParam(options, paramDefs, 'grooveWidth');
    const jitter = getParam(options, paramDefs, 'jitter');
    const growthRings = Math.round(getParam(options, paramDefs, 'growthRings'));

    const noise = createNoise2D(rand);

    // Pointy-top hex lattice spacing.
    const r = Math.max(6, scuteSize);
    const hSpacing = r * Math.sqrt(3);
    const vSpacing = r * 1.5;
    const { ox, oy } = centeredGridOrigin(width, height, Math.min(hSpacing, vSpacing));

    const cols = Math.ceil(width / hSpacing) + 4;
    const rows = Math.ceil(height / vSpacing) + 4;

    ctx.lineJoin = 'round';

    for (let row = -2; row < rows; row++) {
      const rowOffset = (row & 1) === 0 ? 0 : hSpacing / 2;
      for (let col = -2; col < cols; col++) {
        const cx = col * hSpacing + rowOffset + ox;
        const cy = row * vSpacing + oy;

        // Skip scutes wholly outside the canvas.
        if (cx < -r * 2 || cx > width + r * 2 || cy < -r * 2 || cy > height + r * 2) continue;

        // Per-scute color + tone from noise (consume nothing extra from rand here).
        const tone = noise(cx * 0.01, cy * 0.01);
        const colorIdx = Math.floor((tone * 0.5 + 0.5) * fgColors.length);
        const faceBase = fgColors[((colorIdx % fgColors.length) + fgColors.length) % fgColors.length];
        // darken(hex, factor) MULTIPLIES rgb by factor, so a symmetric tone shift
        // needs factor = 1 + tone*0.18 (tone<0 → 0.82..1), not -tone*0.18 (→ near-black).
        const face = tone > 0 ? lighten(faceBase, tone * 0.18) : darken(faceBase, 1 + tone * 0.18);

        // Build the irregular hexagon (pointy-top: first vertex at angle -90°).
        const pts: [number, number][] = [];
        for (let k = 0; k < 6; k++) {
          const ang = (Math.PI / 3) * k - Math.PI / 2;
          const wob = 1 + noise(cx * 0.05 + k * 1.7, cy * 0.05 - k * 1.3) * jitter;
          pts.push([cx + Math.cos(ang) * r * wob, cy + Math.sin(ang) * r * wob]);
        }

        // Groove: stroke a dark, slightly larger outline behind the face.
        ctx.fillStyle = darken(face, 0.55);
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let k = 1; k < 6; k++) ctx.lineTo(pts[k][0], pts[k][1]);
        ctx.closePath();
        ctx.fill();

        // Face: shrunk toward the centroid by the groove width.
        const shrink = Math.max(0, 1 - grooveWidth / r);
        ctx.fillStyle = face;
        ctx.beginPath();
        ctx.moveTo(cx + (pts[0][0] - cx) * shrink, cy + (pts[0][1] - cy) * shrink);
        for (let k = 1; k < 6; k++) {
          ctx.lineTo(cx + (pts[k][0] - cx) * shrink, cy + (pts[k][1] - cy) * shrink);
        }
        ctx.closePath();
        ctx.fill();

        // Etch concentric growth rings into the scute face.
        if (growthRings > 0) {
          ctx.strokeStyle = darken(face, 0.3);
          ctx.lineWidth = Math.max(0.5, grooveWidth * 0.4);
          for (let ring = 1; ring <= growthRings; ring++) {
            const rs = shrink * (ring / (growthRings + 1));
            ctx.beginPath();
            ctx.moveTo(cx + (pts[0][0] - cx) * rs, cy + (pts[0][1] - cy) * rs);
            for (let k = 1; k < 6; k++) {
              ctx.lineTo(cx + (pts[k][0] - cx) * rs, cy + (pts[k][1] - cy) * rs);
            }
            ctx.closePath();
            ctx.stroke();
          }
        }
      }
    }
  },
};
