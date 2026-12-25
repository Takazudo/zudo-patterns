import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

export interface ConeCrackImpact {
  x: number;
  contactRadius: number;
  coneDepth: number;
  coneHalfWidth: number;
  ringRadii: number[];
}

export interface ConeCrackDiagram {
  dividerY: number;
  planCenterY: number;
  sectionSurfaceY: number;
  impacts: ConeCrackImpact[];
}

export function buildConeCrackDiagram(
  width: number,
  height: number,
  impactCount: number,
  coneAngleDegrees: number,
  penetrationDepth: number,
  secondaryRings: number,
  sectionRatio: number,
): ConeCrackDiagram {
  const impacts = Math.max(1, Math.min(5, Math.round(impactCount)));
  const angle = Math.max(14, Math.min(55, coneAngleDegrees)) * Math.PI / 180;
  const ratio = Math.max(0.36, Math.min(0.68, sectionRatio));
  const dividerY = height * (1 - ratio);
  const planCenterY = dividerY * 0.52;
  const sectionSurfaceY = dividerY + height * 0.08;
  const availableDepth = Math.max(4, height - sectionSurfaceY - height * 0.05);
  const coneDepth = availableDepth * Math.max(0.32, Math.min(0.96, penetrationDepth));
  const spacing = width / impacts;
  const contactRadius = Math.min(spacing * 0.16, dividerY * 0.18);
  const rings = Math.max(0, Math.min(4, Math.round(secondaryRings)));
  return {
    dividerY,
    planCenterY,
    sectionSurfaceY,
    impacts: Array.from({ length: impacts }, (_, index) => {
      const radius = contactRadius * (0.88 + (index % 3) * 0.07);
      return {
        x: spacing * (index + 0.5),
        contactRadius: radius,
        coneDepth,
        coneHalfWidth: radius + coneDepth * Math.tan(angle),
        ringRadii: Array.from({ length: rings }, (_, ring) => radius * (1.65 + ring * 0.72)),
      };
    }),
  };
}

const paramDefs: ParamDef[] = [
  granularityParam(),
  { type: 'slider', key: 'impactCount', label: 'Impact Count', min: 1, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'coneAngle', label: 'Cone Angle', min: 14, max: 55, step: 1, defaultValue: 32 },
  { type: 'slider', key: 'penetrationDepth', label: 'Penetration Depth', min: 0.32, max: 0.96, step: 0.04, defaultValue: 0.62 },
  { type: 'slider', key: 'secondaryRings', label: 'Secondary Rings', min: 0, max: 4, step: 1, defaultValue: 2 },
  { type: 'slider', key: 'sectionRatio', label: 'Section Ratio', min: 0.36, max: 0.68, step: 0.02, defaultValue: 0.5 },
];

// scheme-mode: semantic — linked plan scars, section cones, and material strata use the foreground pool
export const coneCrackSection: PatternGenerator = {
  name: 'cone-crack-section',
  displayName: 'Cone Crack Section',
  description: 'Linked plan and cross-section diagrams align Hertzian contact rings with the same radii at the mouths of penetrating cone fractures.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const impactCount = getParam(options, paramDefs, 'impactCount');
    const coneAngle = getParam(options, paramDefs, 'coneAngle');
    const penetrationDepth = getParam(options, paramDefs, 'penetrationDepth');
    const secondaryRings = getParam(options, paramDefs, 'secondaryRings');
    const sectionRatio = getParam(options, paramDefs, 'sectionRatio');
    const sceneWidth = width / granularity;
    const sceneHeight = height / granularity;
    const sceneX = (width - sceneWidth) / 2;
    const sceneY = (height - sceneHeight) / 2;
    const diagram = buildConeCrackDiagram(sceneWidth, sceneHeight, impactCount, coneAngle, penetrationDepth, secondaryRings, sectionRatio);
    const lineWidth = Math.max(0.8, Math.min(sceneWidth, sceneHeight) * 0.006);

    ctx.fillStyle = withAlpha(fgColors[0], 0.13);
    ctx.fillRect(sceneX, sceneY + diagram.sectionSurfaceY, sceneWidth, sceneHeight - diagram.sectionSurfaceY);
    ctx.strokeStyle = fgColors[0];
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    ctx.moveTo(sceneX, sceneY + diagram.dividerY);
    ctx.lineTo(sceneX + sceneWidth, sceneY + diagram.dividerY);
    ctx.moveTo(sceneX, sceneY + diagram.sectionSurfaceY);
    ctx.lineTo(sceneX + sceneWidth, sceneY + diagram.sectionSurfaceY);
    ctx.stroke();

    for (let index = 0; index < diagram.impacts.length; index += 1) {
      const impact = diagram.impacts[index];
      const x = sceneX + impact.x;
      const planY = sceneY + diagram.planCenterY;
      const surfaceY = sceneY + diagram.sectionSurfaceY;
      const color = fgColors[index % fgColors.length];
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      ctx.arc(x, planY, impact.contactRadius, 0, Math.PI * 2);
      ctx.stroke();
      for (const ring of impact.ringRadii) {
        ctx.strokeStyle = withAlpha(color, 0.48);
        ctx.beginPath();
        ctx.arc(x, planY, ring, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, planY, Math.max(1.2, impact.contactRadius * 0.18), 0, Math.PI * 2);
      ctx.fill();

      ctx.setLineDash([lineWidth * 2.2, lineWidth * 2.2]);
      ctx.strokeStyle = withAlpha(color, 0.35);
      ctx.beginPath();
      ctx.moveTo(x, planY + impact.contactRadius);
      ctx.lineTo(x, surfaceY);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth * 1.15;
      ctx.beginPath();
      ctx.arc(x, surfaceY, impact.contactRadius, Math.PI, 0);
      ctx.moveTo(x - impact.contactRadius, surfaceY);
      ctx.quadraticCurveTo(
        x - impact.coneHalfWidth * 0.68,
        surfaceY + impact.coneDepth * 0.52,
        x - impact.coneHalfWidth,
        surfaceY + impact.coneDepth,
      );
      ctx.moveTo(x + impact.contactRadius, surfaceY);
      ctx.quadraticCurveTo(
        x + impact.coneHalfWidth * 0.68,
        surfaceY + impact.coneDepth * 0.52,
        x + impact.coneHalfWidth,
        surfaceY + impact.coneDepth,
      );
      ctx.stroke();

      for (let ring = 0; ring < impact.ringRadii.length; ring += 1) {
        const depth = surfaceY + impact.coneDepth * ((ring + 1) / (impact.ringRadii.length + 1));
        const half = impact.contactRadius + (impact.coneHalfWidth - impact.contactRadius) * ((ring + 1) / (impact.ringRadii.length + 1));
        ctx.strokeStyle = withAlpha(fgColors[(index + ring + 1) % fgColors.length], 0.4);
        ctx.beginPath();
        ctx.ellipse(x, depth, half, impact.coneDepth * 0.035, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

  },
};
