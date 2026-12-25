import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { centeredGridOrigin, granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TAU = Math.PI * 2;

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'prismSides',
    label: 'Prism Sides',
    min: 3,
    max: 7,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'twist',
    label: 'Twist',
    min: 15,
    max: 115,
    step: 1,
    defaultValue: 58,
  },
  {
    type: 'slider',
    key: 'perspectiveDepth',
    label: 'Perspective Depth',
    min: 0.15,
    max: 1,
    step: 0.05,
    defaultValue: 0.65,
  },
  {
    type: 'slider',
    key: 'cableSag',
    label: 'Cable Sag',
    min: 0,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.1,
  },
  {
    type: 'slider',
    key: 'arraySpacing',
    label: 'Array Spacing',
    min: 0.7,
    max: 1.6,
    step: 0.05,
    defaultValue: 1,
  },
];

export interface TensegrityPoint {
  x: number;
  y: number;
  depth: number;
}

export interface TensegrityEdge {
  a: number;
  b: number;
  control?: TensegrityPoint;
  depth: number;
}

export interface TensegrityPrismGeometry {
  nodes: TensegrityPoint[];
  struts: TensegrityEdge[];
  cables: TensegrityEdge[];
}

function projectPoint(x: number, y: number, z: number, perspectiveDepth: number): TensegrityPoint {
  const scale = 1 / (1.35 + z * perspectiveDepth * 0.32);
  return {
    x: x * scale,
    y: (y + z * 0.2) * scale,
    depth: z,
  };
}

export function buildTensegrityPrismGeometry(
  requestedSides: number,
  twistDegrees: number,
  perspectiveDepthInput: number,
  cableSagInput: number,
): TensegrityPrismGeometry {
  const sides = Math.max(3, Math.min(7, Math.round(requestedSides)));
  const twist = twistDegrees * Math.PI / 180;
  const perspectiveDepth = Math.max(0.15, Math.min(1, perspectiveDepthInput));
  const cableSag = Math.max(0, Math.min(0.3, cableSagInput));
  const nodes: TensegrityPoint[] = [];
  for (let level = 0; level < 2; level++) {
    const y = level === 0 ? -0.82 : 0.82;
    const angleOffset = level === 0 ? 0 : twist;
    for (let i = 0; i < sides; i++) {
      const angle = -Math.PI / 2 + angleOffset + i * TAU / sides;
      nodes.push(projectPoint(Math.cos(angle), y, Math.sin(angle), perspectiveDepth));
    }
  }

  const edge = (a: number, b: number, withSag: boolean): TensegrityEdge => {
    const from = nodes[a];
    const to = nodes[b];
    const control = withSag
      ? {
        x: (from.x + to.x) / 2,
        y: (from.y + to.y) / 2 + cableSag * (0.42 + Math.abs(to.x - from.x) * 0.28),
        depth: (from.depth + to.depth) / 2,
      }
      : undefined;
    return { a, b, control, depth: (from.depth + to.depth) / 2 };
  };

  const struts: TensegrityEdge[] = [];
  const cables: TensegrityEdge[] = [];
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    struts.push(edge(i, sides + i, false));
    cables.push(edge(i, next, true));
    cables.push(edge(sides + i, sides + next, true));
    cables.push(edge(i, sides + next, true));
  }
  return { nodes, struts, cables };
}

function drawEdge(
  ctx: CanvasRenderingContext2D,
  geometry: TensegrityPrismGeometry,
  edge: TensegrityEdge,
  cx: number,
  cy: number,
  scale: number,
): void {
  const a = geometry.nodes[edge.a];
  const b = geometry.nodes[edge.b];
  ctx.beginPath();
  ctx.moveTo(cx + a.x * scale, cy + a.y * scale);
  if (edge.control) {
    ctx.quadraticCurveTo(
      cx + edge.control.x * scale,
      cy + edge.control.y * scale,
      cx + b.x * scale,
      cy + b.y * scale,
    );
  } else {
    ctx.lineTo(cx + b.x * scale, cy + b.y * scale);
  }
  ctx.stroke();
}

/**
 * Tensegrity prism array — mutually disconnected compression struts float
 * inside one connected cable network, with rear cables dashed before front
 * members are painted.
 */
// scheme-mode: semantic — tension cables, compression struts and endpoint nodes use the foreground pool
export const tensegrityPrismArray: PatternGenerator = {
  name: 'tensegrity-prism-array',
  displayName: 'Tensegrity Prism Array',
  description: 'Perspective tensegrity prisms whose isolated compression struts terminate in one continuous tension-cable network',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const prismSides = getParam(options, paramDefs, 'prismSides');
    const twist = getParam(options, paramDefs, 'twist');
    const perspectiveDepth = getParam(options, paramDefs, 'perspectiveDepth');
    const cableSag = getParam(options, paramDefs, 'cableSag');
    const arraySpacing = getParam(options, paramDefs, 'arraySpacing');
    const geometry = buildTensegrityPrismGeometry(prismSides, twist, perspectiveDepth, cableSag);

    const minDim = Math.min(width, height);
    const cell = Math.max(16, (minDim * 0.34 * arraySpacing) / granularity);
    const rowStep = cell * 0.92;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / rowStep) + 4;
    const { ox } = centeredGridOrigin(width, height, cell);
    const { oy } = centeredGridOrigin(width, height, rowStep);
    const scale = cell * 0.5;
    const orderedCables = [...geometry.cables].sort((a, b) => a.depth - b.depth);
    const orderedStruts = [...geometry.struts].sort((a, b) => a.depth - b.depth);

    for (let row = -2; row < rows; row++) {
      const rowOffset = (row & 1) === 0 ? 0 : cell / 2;
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + rowOffset + ox;
        const cy = row * rowStep + oy;
        const colorRoll = rand();
        const colorOffset = Math.floor(colorRoll * fgColors.length);
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        ctx.lineCap = 'round';
        for (const cable of orderedCables) {
          const rear = cable.depth < 0;
          ctx.globalAlpha = rear ? 0.34 : 0.88;
          ctx.setLineDash(rear ? [cell * 0.035, cell * 0.03] : []);
          ctx.strokeStyle = fgColors[(colorOffset + 1) % fgColors.length];
          ctx.lineWidth = Math.max(0.65, cell * 0.012);
          drawEdge(ctx, geometry, cable, cx, cy, scale);
        }
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;

        for (const strut of orderedStruts) {
          ctx.strokeStyle = fgColors[colorOffset % fgColors.length];
          ctx.lineWidth = Math.max(2, cell * 0.075);
          drawEdge(ctx, geometry, strut, cx, cy, scale);
          ctx.strokeStyle = fgColors[(colorOffset + 1) % fgColors.length];
          ctx.lineWidth = Math.max(0.5, cell * 0.014);
          drawEdge(ctx, geometry, strut, cx, cy, scale);
        }

        for (let i = 0; i < geometry.nodes.length; i++) {
          const node = geometry.nodes[i];
          ctx.fillStyle = fgColors[(colorOffset + i) % fgColors.length];
          ctx.beginPath();
          ctx.arc(cx + node.x * scale, cy + node.y * scale, Math.max(1.2, cell * 0.025), 0, TAU);
          ctx.fill();
        }
      }
    }
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
  },
};
