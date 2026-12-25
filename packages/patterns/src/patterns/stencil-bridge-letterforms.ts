import type { ParamDef, PatternGenerator, PatternOptions, SelectParamDef } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

type GlyphId = 'A' | 'O' | 'B' | 'P' | '8';

export interface StencilCounter {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

export interface StencilBridge {
  counterIndex: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
}

export interface StencilGlyphTopology {
  id: GlyphId;
  bounds: { left: number; top: number; right: number; bottom: number };
  counters: StencilCounter[];
  bridges: StencilBridge[];
}

const GLYPH_SETS: GlyphId[][] = [
  ['A', 'O', 'B'],
  ['P', '8', 'A'],
  ['O', 'B', '8', 'P'],
];

export function getStencilGlyphTopologies(glyphSet: number, bridgeWidth: number): StencilGlyphTopology[] {
  const ids = GLYPH_SETS[Math.max(0, Math.min(GLYPH_SETS.length - 1, Math.round(glyphSet)))];
  const width = Math.max(0.05, Math.min(0.24, bridgeWidth));
  return ids.map((id) => {
    const counters: StencilCounter[] = id === 'B' || id === '8'
      ? [{ cx: 0, cy: -0.22, rx: 0.18, ry: 0.15 }, { cx: 0, cy: 0.22, rx: 0.18, ry: 0.15 }]
      : id === 'A'
        ? [{ cx: 0, cy: 0.05, rx: 0.13, ry: 0.12 }]
        : id === 'P'
          ? [{ cx: 0.02, cy: -0.22, rx: 0.17, ry: 0.15 }]
          : [{ cx: 0, cy: 0, rx: 0.2, ry: 0.28 }];
    const bridges = counters.map((counter, counterIndex) => ({
      counterIndex,
      x1: counter.cx + counter.rx * 0.55,
      y1: counter.cy,
      x2: 0.56,
      y2: counter.cy,
      width,
    }));
    return { id, bounds: { left: -0.48, top: -0.5, right: 0.48, bottom: 0.5 }, counters, bridges };
  });
}

function glyphPath(ctx: CanvasRenderingContext2D, glyph: StencilGlyphTopology, size: number): void {
  const s = size;
  ctx.beginPath();
  if (glyph.id === 'A') {
    ctx.moveTo(-0.48 * s, 0.5 * s);
    ctx.lineTo(-0.13 * s, -0.5 * s);
    ctx.lineTo(0.13 * s, -0.5 * s);
    ctx.lineTo(0.48 * s, 0.5 * s);
    ctx.lineTo(0.25 * s, 0.5 * s);
    ctx.lineTo(0.16 * s, 0.22 * s);
    ctx.lineTo(-0.16 * s, 0.22 * s);
    ctx.lineTo(-0.25 * s, 0.5 * s);
    ctx.closePath();
  } else if (glyph.id === 'O' || glyph.id === '8') {
    ctx.ellipse(0, 0, 0.46 * s, 0.5 * s, 0, 0, Math.PI * 2);
  } else {
    ctx.moveTo(-0.42 * s, -0.5 * s);
    ctx.lineTo(0.05 * s, -0.5 * s);
    ctx.bezierCurveTo(0.45 * s, -0.5 * s, 0.48 * s, -0.08 * s, 0.12 * s, 0.02 * s);
    if (glyph.id === 'B') ctx.bezierCurveTo(0.5 * s, 0.08 * s, 0.48 * s, 0.5 * s, 0.02 * s, 0.5 * s);
    else {
      ctx.lineTo(-0.14 * s, 0.08 * s);
      ctx.lineTo(-0.14 * s, 0.5 * s);
    }
    ctx.lineTo(-0.42 * s, 0.5 * s);
    ctx.closePath();
  }
  for (const counter of glyph.counters) {
    ctx.moveTo((counter.cx + counter.rx) * s, counter.cy * s);
    ctx.ellipse(counter.cx * s, counter.cy * s, counter.rx * s, counter.ry * s, 0, 0, Math.PI * 2);
  }
}

function cutBridges(
  ctx: CanvasRenderingContext2D,
  glyph: StencilGlyphTopology,
  size: number,
  color: string,
): void {
  ctx.strokeStyle = color;
  ctx.lineCap = 'butt';
  for (const bridge of glyph.bridges) {
    ctx.lineWidth = bridge.width * size;
    ctx.beginPath();
    ctx.moveTo(bridge.x1 * size, bridge.y1 * size);
    ctx.lineTo(bridge.x2 * size, bridge.y2 * size);
    ctx.stroke();
  }
}

const GLYPH_OPTIONS: SelectParamDef['options'] = [
  { value: 0, label: 'A O B' },
  { value: 1, label: 'P 8 A' },
  { value: 2, label: 'O B 8 P' },
];

const paramDefs: ParamDef[] = [
  granularityParam(),
  { type: 'select', key: 'glyphSet', label: 'Glyph Set', options: GLYPH_OPTIONS, defaultValue: 0 },
  { type: 'slider', key: 'bridgeWidth', label: 'Bridge Width', min: 0.05, max: 0.24, step: 0.01, defaultValue: 0.1 },
  { type: 'slider', key: 'plateSpacing', label: 'Plate Spacing', min: 0.62, max: 1.25, step: 0.03, defaultValue: 0.88 },
  { type: 'slider', key: 'oversprayAmount', label: 'Overspray Amount', min: 0, max: 0.42, step: 0.03, defaultValue: 0.12 },
  { type: 'slider', key: 'misregistration', label: 'Misregistration', min: 0, max: 0.16, step: 0.01, defaultValue: 0.035 },
];

// scheme-mode: semantic — stencil plates, vector glyph ink, bridges, and registration pass use the foreground pool
export const stencilBridgeLetterforms: PatternGenerator = {
  name: 'stencil-bridge-letterforms',
  displayName: 'Stencil Bridge Letterforms',
  description: 'Custom vector stencil glyph plates expose every counter through a visible load-bearing bridge, with restrained overspray and registration offset.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const glyphSet = getParam(options, paramDefs, 'glyphSet');
    const bridgeWidth = getParam(options, paramDefs, 'bridgeWidth');
    const plateSpacing = getParam(options, paramDefs, 'plateSpacing');
    const oversprayAmount = getParam(options, paramDefs, 'oversprayAmount');
    const misregistration = getParam(options, paramDefs, 'misregistration');
    const glyphs = getStencilGlyphTopologies(glyphSet, bridgeWidth);
    const sceneWidth = width / granularity;
    const sceneHeight = height / granularity;
    const sceneX = (width - sceneWidth) / 2;
    const sceneY = (height - sceneHeight) / 2;
    const columns = glyphs.length;
    const cellWidth = sceneWidth / columns;
    const glyphSize = Math.min(cellWidth * 0.72, sceneHeight * 0.58) * plateSpacing;
    const plateSize = glyphSize * 1.34;

    for (let index = 0; index < glyphs.length; index += 1) {
      const glyph = glyphs[index];
      const cx = sceneX + (index + 0.5) * cellWidth;
      const cy = sceneY + sceneHeight * 0.5;
      const ink = fgColors[index % fgColors.length];
      const registrationInk = fgColors[(index + 1) % fgColors.length];
      ctx.fillStyle = withAlpha(ink, 0.12);
      ctx.strokeStyle = withAlpha(ink, 0.62);
      ctx.lineWidth = Math.max(0.8, glyphSize * 0.012);
      ctx.fillRect(cx - plateSize / 2, cy - plateSize * 0.55, plateSize, plateSize * 1.1);
      ctx.strokeRect(cx - plateSize / 2, cy - plateSize * 0.55, plateSize, plateSize * 1.1);

      if (misregistration > 0) {
        ctx.save();
        ctx.translate(cx + glyphSize * misregistration, cy - glyphSize * misregistration * 0.55);
        glyphPath(ctx, glyph, glyphSize);
        ctx.fillStyle = withAlpha(registrationInk, 0.28);
        ctx.fill('evenodd');
        cutBridges(ctx, glyph, glyphSize, bg);
        ctx.restore();
      }

      ctx.save();
      ctx.translate(cx, cy);
      glyphPath(ctx, glyph, glyphSize);
      ctx.fillStyle = ink;
      ctx.fill('evenodd');
      cutBridges(ctx, glyph, glyphSize, bg);
      ctx.restore();

      const sprayCount = Math.min(64, Math.round(oversprayAmount * 120));
      ctx.fillStyle = withAlpha(ink, 0.34);
      for (let dot = 0; dot < sprayCount; dot += 1) {
        const angle = rand() * Math.PI * 2;
        const radius = glyphSize * (0.48 + rand() * 0.18);
        const dotRadius = Math.max(0.35, glyphSize * (0.004 + rand() * 0.005));
        ctx.beginPath();
        ctx.arc(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius, dotRadius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
