import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  darken,
  getParam,
  getStaticParamKeys,
  lighten,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

interface Point {
  x: number;
  y: number;
}

interface Dart {
  left: Point;
  right: Point;
  convergence: Point;
  apex: Point;
}

interface BoundaryMark extends Point {
  /** Direction from the cut edge into the piece, in radians. */
  inwardAngle: number;
}

interface GrainLine {
  from: Point;
  to: Point;
}

interface PieceTemplate {
  trace: (ctx: CanvasRenderingContext2D) => void;
  darts: Dart[];
  grain: GrainLine;
  notches: BoundaryMark[];
  registrations: Point[];
}

interface PiecePlacement {
  templateIndex: number;
  layerRank: number;
  x: number;
  y: number;
  scale: number;
  rotation: number;
  skewX: number;
  skewY: number;
  fillPick: number;
  linePick: number;
  alphaJitter: number;
}

const MAX_PIECES = 12;
const MAX_LAYERS = 5;

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'layerCount', label: 'Tissue Layers', min: 2, max: MAX_LAYERS, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'pieceDensity', label: 'Piece Density', min: 5, max: 10, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'seamSpacing', label: 'Seam Spacing', min: 0.025, max: 0.09, step: 0.005, defaultValue: 0.05 },
  { type: 'slider', key: 'opacity', label: 'Tissue Opacity', min: 0.12, max: 0.34, step: 0.01, defaultValue: 0.2 },
  { type: 'slider', key: 'notches', label: 'Notch Density', min: 1, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'skew', label: 'Piece Skew', min: 0, max: 0.22, step: 0.01, defaultValue: 0.11 },
  granularityParam({ min: 0.6, max: 3 }),
];

export interface SewingOverlaySceneMetrics {
  visiblePieces: number;
  basePieceScale: number;
  spreadX: number;
  spreadY: number;
}

/** Resolve the center-rooted drafting-table scale used by the render path. */
export function getSewingOverlaySceneMetrics(
  width: number,
  height: number,
  pieceDensity: number,
  granularity: number,
): SewingOverlaySceneMetrics {
  const safeGranularity = Math.max(Number.EPSILON, granularity);
  const minDim = Math.min(width, height);
  return {
    // Granularity is scene scale, not an independent piece-count/detail axis.
    // This preserves the former granularity=1 selection and PRNG draw order.
    visiblePieces: Math.min(MAX_PIECES, Math.max(5, Math.round(pieceDensity))),
    basePieceScale: Math.max(24, (minDim * 0.46) / safeGranularity),
    spreadX: (width * 0.28) / safeGranularity,
    spreadY: (height * 0.25) / safeGranularity,
  };
}

/** A shaped front-bodice block with neckline, shoulders, armscyes, waist and hem. */
function traceBodice(ctx: CanvasRenderingContext2D): void {
  ctx.beginPath();
  ctx.moveTo(-0.17, -0.61);
  ctx.quadraticCurveTo(0, -0.48, 0.17, -0.61);
  ctx.lineTo(0.43, -0.49);
  ctx.bezierCurveTo(0.38, -0.39, 0.48, -0.27, 0.4, -0.11);
  ctx.lineTo(0.34, 0.57);
  ctx.quadraticCurveTo(0, 0.63, -0.34, 0.57);
  ctx.lineTo(-0.4, -0.11);
  ctx.bezierCurveTo(-0.48, -0.27, -0.38, -0.39, -0.43, -0.49);
  ctx.closePath();
}

/** A set-in sleeve with a curved cap, tapered underarm seams and shaped cuff. */
function traceSleeve(ctx: CanvasRenderingContext2D): void {
  ctx.beginPath();
  ctx.moveTo(-0.55, -0.22);
  ctx.bezierCurveTo(-0.37, -0.58, 0.37, -0.58, 0.55, -0.22);
  ctx.lineTo(0.37, 0.53);
  ctx.quadraticCurveTo(0, 0.6, -0.37, 0.53);
  ctx.closePath();
}

/** A crescent collar/facing with separately shaped outer and neckline curves. */
function traceCollar(ctx: CanvasRenderingContext2D): void {
  ctx.beginPath();
  ctx.moveTo(-0.56, -0.12);
  ctx.bezierCurveTo(-0.42, -0.52, 0.42, -0.52, 0.56, -0.12);
  ctx.lineTo(0.34, 0.22);
  ctx.bezierCurveTo(0.18, -0.08, -0.18, -0.08, -0.34, 0.22);
  ctx.closePath();
}

/** A flared skirt panel with shaped waist and gently bowed side seams. */
function traceSkirt(ctx: CanvasRenderingContext2D): void {
  ctx.beginPath();
  ctx.moveTo(-0.25, -0.6);
  ctx.quadraticCurveTo(0, -0.54, 0.25, -0.6);
  ctx.bezierCurveTo(0.31, -0.18, 0.41, 0.22, 0.53, 0.61);
  ctx.quadraticCurveTo(0, 0.69, -0.53, 0.61);
  ctx.bezierCurveTo(-0.41, 0.22, -0.31, -0.18, -0.25, -0.6);
  ctx.closePath();
}

const TEMPLATES: PieceTemplate[] = [
  {
    trace: traceBodice,
    darts: [
      {
        left: { x: -0.1, y: 0.57 },
        right: { x: 0.08, y: 0.58 },
        convergence: { x: -0.01, y: 0.11 },
        apex: { x: -0.01, y: 0.04 },
      },
    ],
    grain: { from: { x: 0.17, y: -0.3 }, to: { x: 0.17, y: 0.37 } },
    notches: [
      { x: -0.4, y: -0.12, inwardAngle: 0 },
      { x: 0.4, y: -0.12, inwardAngle: Math.PI },
      { x: -0.36, y: 0.34, inwardAngle: 0 },
      { x: 0.36, y: 0.34, inwardAngle: Math.PI },
      { x: 0, y: 0.6, inwardAngle: -Math.PI / 2 },
    ],
    registrations: [{ x: -0.19, y: -0.27 }, { x: 0.19, y: -0.27 }, { x: 0, y: 0.43 }],
  },
  {
    trace: traceSleeve,
    darts: [
      {
        left: { x: -0.11, y: 0.56 },
        right: { x: 0.1, y: 0.57 },
        convergence: { x: 0, y: 0.24 },
        apex: { x: 0, y: 0.17 },
      },
    ],
    grain: { from: { x: 0, y: -0.23 }, to: { x: 0, y: 0.38 } },
    notches: [
      { x: -0.43, y: -0.38, inwardAngle: 0.55 },
      { x: 0.43, y: -0.38, inwardAngle: Math.PI - 0.55 },
      { x: -0.45, y: 0.18, inwardAngle: 0 },
      { x: 0.45, y: 0.18, inwardAngle: Math.PI },
      { x: 0, y: -0.48, inwardAngle: Math.PI / 2 },
    ],
    registrations: [{ x: -0.19, y: -0.1 }, { x: 0.19, y: -0.1 }, { x: 0, y: 0.43 }],
  },
  {
    trace: traceCollar,
    darts: [
      {
        left: { x: -0.11, y: 0.03 },
        right: { x: 0.08, y: 0.03 },
        convergence: { x: -0.01, y: -0.21 },
        apex: { x: -0.01, y: -0.27 },
      },
    ],
    grain: { from: { x: -0.34, y: -0.17 }, to: { x: 0.34, y: -0.17 } },
    notches: [
      { x: -0.5, y: -0.22, inwardAngle: 0.65 },
      { x: 0.5, y: -0.22, inwardAngle: Math.PI - 0.65 },
      { x: -0.3, y: 0.14, inwardAngle: -0.75 },
      { x: 0.3, y: 0.14, inwardAngle: Math.PI + 0.75 },
      { x: 0, y: -0.41, inwardAngle: Math.PI / 2 },
    ],
    registrations: [{ x: -0.23, y: -0.24 }, { x: 0.23, y: -0.24 }, { x: 0, y: -0.1 }],
  },
  {
    trace: traceSkirt,
    darts: [
      {
        left: { x: -0.1, y: -0.57 },
        right: { x: 0.1, y: -0.57 },
        convergence: { x: 0, y: -0.17 },
        apex: { x: 0, y: -0.1 },
      },
    ],
    grain: { from: { x: 0.18, y: -0.32 }, to: { x: 0.18, y: 0.42 } },
    notches: [
      { x: -0.31, y: -0.18, inwardAngle: 0.05 },
      { x: 0.31, y: -0.18, inwardAngle: Math.PI - 0.05 },
      { x: -0.44, y: 0.31, inwardAngle: 0.12 },
      { x: 0.44, y: 0.31, inwardAngle: Math.PI - 0.12 },
      { x: 0, y: 0.65, inwardAngle: -Math.PI / 2 },
    ],
    registrations: [{ x: -0.2, y: 0.08 }, { x: 0.2, y: 0.08 }, { x: 0, y: 0.48 }],
  },
];

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  tip: Point,
  toward: Point,
  size: number,
): void {
  const angle = Math.atan2(toward.y - tip.y, toward.x - tip.x);
  ctx.moveTo(tip.x, tip.y);
  ctx.lineTo(tip.x + Math.cos(angle + 0.48) * size, tip.y + Math.sin(angle + 0.48) * size);
  ctx.moveTo(tip.x, tip.y);
  ctx.lineTo(tip.x + Math.cos(angle - 0.48) * size, tip.y + Math.sin(angle - 0.48) * size);
}

function drawConstructionMarks(
  ctx: CanvasRenderingContext2D,
  template: PieceTemplate,
  notchCount: number,
  lineWidth: number,
): void {
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Straight grain line with open geometric arrowheads at both ends.
  ctx.beginPath();
  ctx.moveTo(template.grain.from.x, template.grain.from.y);
  ctx.lineTo(template.grain.to.x, template.grain.to.y);
  drawArrowHead(ctx, template.grain.from, template.grain.to, 0.055);
  drawArrowHead(ctx, template.grain.to, template.grain.from, 0.055);
  ctx.stroke();

  // A true dart has paired legs. They stop at a convergence point just shy of
  // the separate apex registration dot, rather than becoming an arbitrary V.
  for (const dart of template.darts) {
    ctx.beginPath();
    ctx.moveTo(dart.left.x, dart.left.y);
    ctx.lineTo(dart.convergence.x, dart.convergence.y);
    ctx.moveTo(dart.right.x, dart.right.y);
    ctx.lineTo(dart.convergence.x, dart.convergence.y);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(dart.apex.x, dart.apex.y, 0.012, 0, Math.PI * 2);
    ctx.fill();
  }

  // Boundary notches are small inward-facing Vs anchored to known seam points.
  const visibleNotches = Math.min(notchCount, template.notches.length);
  for (let i = 0; i < visibleNotches; i++) {
    const mark = template.notches[i];
    const dx = Math.cos(mark.inwardAngle);
    const dy = Math.sin(mark.inwardAngle);
    const tx = -dy;
    const ty = dx;
    ctx.beginPath();
    ctx.moveTo(mark.x + tx * 0.026, mark.y + ty * 0.026);
    ctx.lineTo(mark.x + dx * 0.065, mark.y + dy * 0.065);
    ctx.lineTo(mark.x - tx * 0.026, mark.y - ty * 0.026);
    ctx.stroke();
  }

  // Registration marks combine dots and short crosses. Their count follows the
  // same density control but remains capped by the template's explicit anchors.
  const visibleRegistrations = Math.min(template.registrations.length, Math.max(1, notchCount - 1));
  for (let i = 0; i < visibleRegistrations; i++) {
    const mark = template.registrations[i];
    ctx.beginPath();
    ctx.arc(mark.x, mark.y, 0.015, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(mark.x - 0.027, mark.y);
    ctx.lineTo(mark.x + 0.027, mark.y);
    ctx.moveTo(mark.x, mark.y - 0.027);
    ctx.lineTo(mark.x, mark.y + 0.027);
    ctx.stroke();
  }
}

function drawPiece(
  ctx: CanvasRenderingContext2D,
  placement: PiecePlacement,
  template: PieceTemplate,
  centerX: number,
  centerY: number,
  pieceScale: number,
  skewAmount: number,
  seamSpacing: number,
  opacity: number,
  notchCount: number,
  fillColor: string,
  cutColor: string,
  seamColor: string,
): void {
  ctx.save();
  ctx.translate(centerX, centerY);
  ctx.rotate(placement.rotation);
  ctx.transform(
    1,
    placement.skewY * skewAmount,
    placement.skewX * skewAmount,
    1,
    0,
    0,
  );
  ctx.scale(pieceScale, pieceScale);

  template.trace(ctx);
  ctx.fillStyle = withAlpha(fillColor, opacity * (0.78 + placement.alphaJitter * 0.22));
  ctx.fill();
  ctx.strokeStyle = withAlpha(cutColor, 0.9);
  ctx.lineWidth = Math.max(0.0045, 1.15 / pieceScale);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Construction is clipped to the exact garment piece. The seam double is the
  // same contour under a small center-relative inset, so it tracks neckline,
  // armscye and hem geometry instead of becoming a free nested loop.
  ctx.save();
  template.trace(ctx);
  ctx.clip();

  const seamScale = Math.max(0.76, 1 - seamSpacing * 2.6);
  ctx.save();
  ctx.scale(seamScale, seamScale);
  template.trace(ctx);
  ctx.strokeStyle = withAlpha(seamColor, 0.83);
  ctx.lineWidth = Math.max(0.004, 1 / pieceScale) / seamScale;
  ctx.setLineDash([Math.max(0.018, 5 / pieceScale), Math.max(0.012, 3.2 / pieceScale)]);
  ctx.stroke();
  ctx.restore();

  ctx.setLineDash([]);
  ctx.strokeStyle = withAlpha(cutColor, 0.78);
  ctx.fillStyle = withAlpha(cutColor, 0.82);
  drawConstructionMarks(ctx, template, notchCount, Math.max(0.004, 0.9 / pieceScale));
  ctx.restore();
  ctx.restore();
}

/**
 * Sewing Pattern Tissue Overlay — translucent, transformed garment-drafting
 * pieces whose cut lines, seam doubles and construction notation remain visible
 * through one another.
 */
// scheme-mode: semantic — translucent tissue and every drafting mark derive from bg/fg palette roles
export const sewingPatternTissueOverlay: PatternGenerator = {
  name: 'sewing-pattern-tissue-overlay',
  displayName: 'Sewing Pattern Tissue Overlay',
  description:
    'Overlapping translucent bodice, sleeve, collar and skirt drafting pieces with seam doubles, darts, notches, grain arrows and registration marks',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { fgColors } = setupPatternRender(ctx, options);

    const layerCount = Math.round(getParam(options, paramDefs, 'layerCount'));
    const pieceDensity = Math.round(getParam(options, paramDefs, 'pieceDensity'));
    const seamSpacing = getParam(options, paramDefs, 'seamSpacing');
    const opacity = getParam(options, paramDefs, 'opacity');
    const notchCount = Math.round(getParam(options, paramDefs, 'notches'));
    const skewAmount = getParam(options, paramDefs, 'skew');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Roll the full bounded placement library before any count/layer branch. This
    // keeps the draw stream independent of viewport clipping and public controls.
    const placements: PiecePlacement[] = [];
    for (let i = 0; i < MAX_PIECES; i++) {
      placements.push({
        templateIndex: Math.min(TEMPLATES.length - 1, Math.floor(rand() * TEMPLATES.length)),
        layerRank: rand(),
        x: rand() * 2 - 1,
        y: rand() * 2 - 1,
        scale: 0.76 + rand() * 0.46,
        rotation: (rand() * 2 - 1) * 0.42,
        skewX: rand() * 2 - 1,
        skewY: rand() * 2 - 1,
        fillPick: rand(),
        linePick: rand(),
        alphaJitter: rand(),
      });
    }

    // The complete drafting table scales homogeneously around the canvas
    // center, including piece dimensions and placement offsets.
    const {
      visiblePieces,
      basePieceScale,
      spreadX,
      spreadY,
    } = getSewingOverlaySceneMetrics(width, height, pieceDensity, granularity);
    const visiblePlacements = placements
      .slice(0, visiblePieces)
      .sort((a, b) => a.layerRank - b.layerRank);

    for (let layer = 0; layer < layerCount; layer++) {
      for (let i = 0; i < visiblePieces; i++) {
        const placement = visiblePlacements[i];
        // Round-robin after deterministic rank sorting guarantees every requested
        // layer owns at least one piece (visiblePieces is always >= MAX_LAYERS).
        const placementLayer = i % layerCount;
        if (placementLayer !== layer) continue;

        const fillIndex = Math.floor(placement.fillPick * fgColors.length) % fgColors.length;
        const lineIndex = Math.floor(placement.linePick * fgColors.length) % fgColors.length;
        const fillBase = fgColors[fillIndex];
        const lineBase = fgColors[lineIndex];
        // Derived ink/tissue roles keep seam and cut lines separate even when the
        // active scheme supplies only one foreground color.
        const tissueColor = placement.fillPick < 0.5
          ? lighten(fillBase, 0.34)
          : fillBase;
        const cutColor = darken(lineBase, 0.34);
        const seamColor = lighten(lineBase, 0.42);

        drawPiece(
          ctx,
          placement,
          TEMPLATES[placement.templateIndex],
          width / 2 + placement.x * spreadX,
          height / 2 + placement.y * spreadY,
          basePieceScale * placement.scale,
          skewAmount,
          seamSpacing,
          opacity,
          notchCount,
          tissueColor,
          cutColor,
          seamColor,
        );
      }
    }
  },
};
