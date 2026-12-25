import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

export interface PhenakistoscopePose {
  progress: number;
  bodyLean: number;
  armAngle: number;
  legAngle: number;
  lift: number;
}

export function buildPhenakistoscopePoses(frameCount: number, poseAmplitude: number): PhenakistoscopePose[] {
  const frames = Math.max(4, Math.min(8, Math.round(frameCount)));
  const amplitude = Math.max(0.2, Math.min(1, poseAmplitude));
  return Array.from({ length: frames }, (_, frame) => {
    const progress = frames === 1 ? 0 : frame / (frames - 1);
    return {
      progress,
      bodyLean: (-0.22 + progress * 0.44) * amplitude,
      armAngle: (-0.9 + progress * 1.8) * amplitude,
      legAngle: (-0.72 + progress * 1.44) * amplitude,
      lift: progress * amplitude,
    };
  });
}

const paramDefs: ParamDef[] = [
  granularityParam(),
  { type: 'slider', key: 'frameCount', label: 'Frame Count', min: 4, max: 8, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'slitWidth', label: 'Slit Width', min: 0.018, max: 0.075, step: 0.003, defaultValue: 0.038 },
  { type: 'slider', key: 'poseAmplitude', label: 'Pose Amplitude', min: 0.2, max: 1, step: 0.05, defaultValue: 0.62 },
  { type: 'slider', key: 'discSpacing', label: 'Disc Spacing', min: 0.65, max: 1.25, step: 0.05, defaultValue: 0.88 },
  { type: 'slider', key: 'hubSize', label: 'Hub Size', min: 0.07, max: 0.24, step: 0.01, defaultValue: 0.13 },
];

function drawPose(
  ctx: CanvasRenderingContext2D,
  pose: PhenakistoscopePose,
  x: number,
  y: number,
  size: number,
  color: string,
): void {
  ctx.save();
  ctx.translate(x, y - pose.lift * size * 0.12);
  ctx.rotate(pose.bodyLean);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(1.2, size * 0.11);
  ctx.beginPath();
  ctx.moveTo(0, -size * 0.24);
  ctx.lineTo(0, size * 0.18);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, -size * 0.38, size * 0.11, 0, Math.PI * 2);
  ctx.fill();
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(0, -size * 0.1);
    ctx.lineTo(Math.sin(pose.armAngle * side) * size * 0.28, -size * 0.1 + Math.cos(pose.armAngle) * size * 0.28);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, size * 0.16);
    ctx.lineTo(Math.sin(pose.legAngle * side) * size * 0.3, size * 0.16 + Math.cos(pose.legAngle) * size * 0.3);
    ctx.stroke();
  }
  ctx.restore();
}

// scheme-mode: semantic — disc plates, viewing slits, and sequential silhouettes use the foreground pool
export const phenakistoscopeSlits: PatternGenerator = {
  name: 'phenakistoscope-slits',
  displayName: 'Phenakistoscope Slits',
  description: 'Large viewing discs pair radial slits with explicit sequential figures whose articulated limbs move monotonically from crouch to extension.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const frameCount = getParam(options, paramDefs, 'frameCount');
    const slitWidth = getParam(options, paramDefs, 'slitWidth');
    const poseAmplitude = getParam(options, paramDefs, 'poseAmplitude');
    const discSpacing = getParam(options, paramDefs, 'discSpacing');
    const hubSize = getParam(options, paramDefs, 'hubSize');
    const poses = buildPhenakistoscopePoses(frameCount, poseAmplitude);
    const discCount = width > height * 1.55 && discSpacing < 1.05 ? 2 : 1;
    const sceneWidth = width / granularity;
    const sceneHeight = height / granularity;
    const cellWidth = sceneWidth / discCount;
    const radius = Math.min(cellWidth, sceneHeight) * 0.43 * discSpacing;
    const sceneX = (width - sceneWidth) / 2;
    const cy = height / 2;

    for (let disc = 0; disc < discCount; disc += 1) {
      const cx = sceneX + (disc + 0.5) * cellWidth;
      const plateColor = fgColors[disc % fgColors.length];
      ctx.fillStyle = withAlpha(plateColor, 0.24);
      ctx.strokeStyle = plateColor;
      ctx.lineWidth = Math.max(1, radius * 0.018);
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      for (let frame = 0; frame < poses.length; frame += 1) {
        const angle = -Math.PI / 2 + (frame / poses.length) * Math.PI * 2;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(angle);
        ctx.fillStyle = bg;
        ctx.fillRect(-radius * slitWidth, -radius * 0.98, radius * slitWidth * 2, radius * 0.25);
        ctx.restore();

        const poseRadius = radius * 0.57;
        const px = cx + Math.cos(angle) * poseRadius;
        const py = cy + Math.sin(angle) * poseRadius;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(angle + Math.PI / 2);
        drawPose(ctx, poses[frame], 0, 0, radius * 0.24, fgColors[(frame + disc + 1) % fgColors.length]);
        ctx.restore();
      }

      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.arc(cx, cy, radius * hubSize, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = fgColors[(disc + 2) % fgColors.length];
      ctx.stroke();
    }
  },
};
