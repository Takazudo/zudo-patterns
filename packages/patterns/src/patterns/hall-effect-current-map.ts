import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  paletteAt,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

type Rgb = [number, number, number];

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'contactCount',
    label: 'Contact Count',
    min: 4,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'fieldStrength',
    label: 'Magnetic Field Strength',
    min: 0.2,
    max: 2.2,
    step: 0.05,
    defaultValue: 1.3,
  },
  {
    type: 'slider',
    key: 'streamlineCount',
    label: 'Streamline Count',
    min: 8,
    max: 40,
    step: 1,
    defaultValue: 22,
  },
  {
    type: 'slider',
    key: 'hallBias',
    label: 'Hall Bias',
    min: -1,
    max: 1,
    step: 0.05,
    defaultValue: 0.7,
  },
  granularityParam({ label: 'Current Granularity' }),
];

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/**
 * Hall Effect Current Map — a single bounded Hall bar rather than a circuit
 * floorplan. A transverse, indexed potential ramp fills the conductor while
 * current trajectories bow coherently under the signed Lorentz deflection.
 * Six default contacts have distinct physical jobs: two current terminals and
 * four opposed transverse probes.
 */
// scheme-mode: indexed — voltage bands, contacts, and traces address palette slots directly
export const hallEffectCurrentMap: PatternGenerator = {
  name: 'hall-effect-current-map',
  schemeMode: 'indexed',
  displayName: 'Hall Effect Current Map',
  description:
    'A bounded Hall conductor with bowed current streamlines, opposed voltage probes, and a transverse indexed potential ramp revealing the signed Hall offset.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const contactCount = Math.max(
      4,
      Math.min(10, Math.round(getParam(options, paramDefs, 'contactCount'))),
    );
    const fieldStrength = getParam(options, paramDefs, 'fieldStrength');
    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const offsetX = (width - logicalWidth) * 0.5;
    const offsetY = (height - logicalHeight) * 0.5;
    const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
    const streamlineCount = Math.max(
      2,
      Math.min(
        200,
        Math.round(
          getParam(options, paramDefs, 'streamlineCount')
            * granularity,
        ),
      ),
    );
    const hallBias = getParam(options, paramDefs, 'hallBias');
    const minDim = Math.max(1, Math.min(logicalWidth, logicalHeight));

    const colors = Array.from(
      { length: PALETTE_SIZE },
      (_, index) => hexToRgb(paletteAt(colorScheme, index)) as Rgb,
    );
    const left = offsetX + logicalWidth * 0.115;
    const right = offsetX + logicalWidth * 0.885;
    const top = offsetY + logicalHeight * 0.185;
    const bottom = offsetY + logicalHeight * 0.815;
    const conductorWidth = Math.max(1, right - left);
    const conductorHeight = Math.max(1, bottom - top);

    // Paint the transverse Hall voltage as seven hard indexed levels. The
    // longitudinal shear is small: it exposes the signed offset without
    // changing the fact that voltage is predominantly transverse.
    const image = ctx.createImageData(width, height);
    const data = image.data;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let bucket = 0;
        if (x >= left && x <= right && y >= top && y <= bottom) {
          const transverse = (y - top) / conductorHeight;
          const longitudinal = (x - left) / conductorWidth - 0.5;
          const hallVoltage = clamp01(
            0.5
              + (transverse - 0.5) * hallBias * fieldStrength
              + longitudinal * hallBias * 0.11,
          );
          bucket = 1 + Math.min(6, Math.floor(hallVoltage * 7));
        }

        const [r, g, b] = colors[bucket];
        const index = (y * width + x) * 4;
        data[index] = r;
        data[index + 1] = g;
        data[index + 2] = b;
        data[index + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);

    // A single outline keeps the bar a physical specimen, not a collection of
    // PCB nodes. All streamlines enter and leave the two current terminals.
    ctx.strokeStyle = paletteAt(colorScheme, 0);
    ctx.lineWidth = Math.max(1, minDim * 0.012);
    ctx.strokeRect(left, top, conductorWidth, conductorHeight);

    const traceWidth = Math.max(0.65, minDim * 0.006);
    const bow = hallBias * fieldStrength * conductorHeight * 0.075;
    ctx.strokeStyle = paletteAt(colorScheme, 0);
    ctx.lineWidth = traceWidth;
    ctx.lineCap = 'round';
    for (let line = 0; line < streamlineCount; line++) {
      const lane = (line + 0.5) / streamlineCount;
      // Deflection tapers near the bar edges, preventing artificial crossings
      // while retaining a measurable bow through the center lanes.
      const laneEnvelope = Math.sin(Math.PI * lane);
      ctx.beginPath();
      for (let sample = 0; sample <= 72; sample++) {
        const t = sample / 72;
        const x = left + conductorWidth * t;
        const y = top
          + conductorHeight * lane
          + bow * laneEnvelope * Math.sin(Math.PI * t);
        if (sample === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    const terminalWidth = Math.max(2, logicalWidth * 0.055);
    const terminalHeight = conductorHeight * 0.34;
    const terminalY = (top + bottom - terminalHeight) * 0.5;
    ctx.fillStyle = paletteAt(colorScheme, 7);
    ctx.fillRect(left - terminalWidth, terminalY, terminalWidth, terminalHeight);
    ctx.fillStyle = paletteAt(colorScheme, 1);
    ctx.fillRect(right, terminalY, terminalWidth, terminalHeight);

    // The remaining contacts are transverse Hall probes, split across the top
    // and bottom edges. Their opposed placement makes the measured voltage
    // axis unambiguous even for non-default contact counts.
    const probeCount = contactCount - 2;
    const topCount = Math.ceil(probeCount / 2);
    const bottomCount = Math.floor(probeCount / 2);
    const probeWidth = Math.max(2, conductorWidth * 0.07);
    const probeHeight = Math.max(2, minDim * 0.065);
    const drawProbeRow = (count: number, y: number, colorIndex: number): void => {
      ctx.fillStyle = paletteAt(colorScheme, colorIndex);
      for (let probe = 0; probe < count; probe++) {
        const t = (probe + 1) / (count + 1);
        const x = left + conductorWidth * t - probeWidth * 0.5;
        ctx.fillRect(x, y, probeWidth, probeHeight);
        ctx.strokeRect(x, y, probeWidth, probeHeight);
      }
    };
    drawProbeRow(topCount, top - probeHeight, 7);
    drawProbeRow(bottomCount, bottom, 1);
  },
};
