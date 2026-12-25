import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  getStaticParamKeys,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'laneCount',
    label: 'Musical Lanes',
    min: 8,
    max: 24,
    step: 1,
    defaultValue: 15,
  },
  {
    type: 'slider',
    key: 'phraseDensity',
    label: 'Phrase Density',
    min: 0.25,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.62,
  },
  {
    type: 'slider',
    key: 'slotLength',
    label: 'Note Duration',
    min: 0.45,
    max: 1.7,
    step: 0.05,
    defaultValue: 0.9,
  },
  {
    type: 'slider',
    key: 'chordRate',
    label: 'Chord Rate',
    min: 0,
    max: 0.75,
    step: 0.05,
    defaultValue: 0.34,
  },
  {
    type: 'slider',
    key: 'marginWidth',
    label: 'Feed Margin Width',
    min: 0.08,
    max: 0.22,
    step: 0.01,
    defaultValue: 0.14,
  },
  granularityParam(),
];

interface MotifNote {
  lane: number;
  duration: number;
  accent: number;
}

interface RollEvent {
  lane: number;
  start: number;
  duration: number;
  colorIndex: number;
}

export interface PianolaRollSceneMetrics {
  horizontalFeed: boolean;
  feedSpan: number;
  crossSpan: number;
  paperWidth: number;
  paperHeight: number;
  paperTop: number;
  paperBottom: number;
  edgeRadius: number;
  feedPitch: number;
  measureCount: number;
}

/** Resolve the center-rooted music-roll dimensions used by the render path. */
export function getPianolaRollSceneMetrics(
  width: number,
  height: number,
  granularity: number,
): PianolaRollSceneMetrics {
  const safeGranularity = Math.max(Number.EPSILON, granularity);
  const horizontalFeed = width > height * 1.18;
  // MUL oversampling scales the viewport and granularity together. Expressing
  // the whole physical roll in viewport/granularity units keeps its sheet,
  // perforations, curls and offsets invariant in the translated render.
  const sceneWidth = width / safeGranularity;
  const sceneHeight = height / safeGranularity;
  const feedSpan = horizontalFeed ? sceneWidth : sceneHeight;
  const crossSpan = horizontalFeed ? sceneHeight : sceneWidth;
  const paperWidth = Math.max(22, Math.min(crossSpan * 0.9, crossSpan * 0.76));
  const endInset = Math.max(2, Math.min(feedSpan * 0.035, paperWidth * 0.12));
  const paperTop = -feedSpan / 2 + endInset;
  const paperBottom = feedSpan / 2 - endInset;
  const edgeRadius = Math.max(2, Math.min(paperWidth * 0.055, 16));
  const aspectMeasures = 4 + Math.round((feedSpan / Math.max(1, crossSpan)) * 2.2);

  return {
    horizontalFeed,
    feedSpan,
    crossSpan,
    paperWidth,
    paperHeight: paperBottom - paperTop,
    paperTop,
    paperBottom,
    edgeRadius,
    feedPitch: Math.max(5, Math.min(paperWidth * 0.085, 15)),
    // Granularity is the scene scale. Keeping the phrase topology fixed also
    // preserves the former granularity=1 draw order and motif resolution.
    measureCount: Math.max(4, Math.min(10, Math.round(aspectMeasures))),
  };
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, Math.abs(width) / 2, Math.abs(height) / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/**
 * Pianola Roll Perforations — phrase-structured apertures in a continuous music roll.
 *
 * Two repeating eight-step motifs generate the melodic starts. Alternate measures
 * transpose those motifs, while a bounded share of starts expands into aligned
 * two- or three-note chords. The feed holes, leader gaps, and curled paper edges
 * are separate from the musical lanes so the result reads as encoded paper rather
 * than a generic matrix of marks.
 */
// scheme-mode: semantic — palette paper and relief surround background-colored note and feed apertures
export const pianolaRollPerforations: PatternGenerator = {
  name: 'pianola-roll-perforations',
  displayName: 'Pianola Roll Perforations',
  description:
    'A continuous mechanical-music roll with feed margins, repeated phrase motifs, aligned chord perforations, and note slots whose lengths encode duration.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const laneCount = Math.max(
      8,
      Math.min(24, Math.round(getParam(options, paramDefs, 'laneCount'))),
    );
    const phraseDensity = getParam(options, paramDefs, 'phraseDensity');
    const slotLength = getParam(options, paramDefs, 'slotLength');
    const chordRate = getParam(options, paramDefs, 'chordRate');
    const marginWidth = getParam(options, paramDefs, 'marginWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const {
      horizontalFeed,
      paperWidth,
      paperHeight,
      paperTop,
      paperBottom,
      edgeRadius,
      feedPitch,
      measureCount,
    } = getPianolaRollSceneMetrics(width, height, granularity);
    const paperLeft = -paperWidth / 2;
    const paperRight = paperWidth / 2;

    const paperColor = fgColors[0];
    const reliefColor = fgColors[1 % fgColors.length];
    const phraseColor = fgColors[2 % fgColors.length];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    if (horizontalFeed) ctx.rotate(-Math.PI / 2);

    // A slim offset silhouette makes the strip read as one physical sheet.
    roundedRectPath(
      ctx,
      paperLeft + edgeRadius * 0.28,
      paperTop + edgeRadius * 0.36,
      paperWidth,
      paperHeight,
      edgeRadius,
    );
    ctx.fillStyle = reliefColor;
    ctx.fill();

    roundedRectPath(ctx, paperLeft, paperTop, paperWidth, paperHeight, edgeRadius);
    ctx.fillStyle = paperColor;
    ctx.fill();
    ctx.strokeStyle = reliefColor;
    ctx.lineWidth = Math.max(0.8, paperWidth * 0.012);
    ctx.stroke();

    const margin = Math.max(4, paperWidth * marginWidth);
    const feedBand = Math.max(2, margin * 0.58);
    const laneLeft = paperLeft + margin;
    const laneRight = paperRight - margin;
    const laneSpan = Math.max(8, laneRight - laneLeft);
    const laneStep = laneSpan / laneCount;

    // Feed rails stay continuous and visually separate from note lanes.
    ctx.strokeStyle = reliefColor;
    ctx.lineWidth = Math.max(0.65, paperWidth * 0.006);
    ctx.beginPath();
    ctx.moveTo(paperLeft + margin * 0.78, paperTop + edgeRadius);
    ctx.lineTo(paperLeft + margin * 0.78, paperBottom - edgeRadius);
    ctx.moveTo(paperRight - margin * 0.78, paperTop + edgeRadius);
    ctx.lineTo(paperRight - margin * 0.78, paperBottom - edgeRadius);
    ctx.stroke();

    const feedHoleCount = Math.min(
      96,
      Math.max(5, Math.floor((paperHeight - edgeRadius * 2) / feedPitch)),
    );
    const feedStart = -(feedHoleCount - 1) * feedPitch / 2;
    const feedHoleW = Math.max(1.8, feedBand * 0.46);
    const feedHoleH = Math.max(2.4, Math.min(feedPitch * 0.48, feedHoleW * 1.55));
    ctx.fillStyle = bg;
    for (let index = 0; index < feedHoleCount; index++) {
      const y = feedStart + index * feedPitch;
      const leftX = paperLeft + margin * 0.39;
      const rightX = paperRight - margin * 0.39;
      roundedRectPath(
        ctx,
        leftX - feedHoleW / 2,
        y - feedHoleH / 2,
        feedHoleW,
        feedHoleH,
        feedHoleW / 2,
      );
      ctx.fill();
      roundedRectPath(
        ctx,
        rightX - feedHoleW / 2,
        y - feedHoleH / 2,
        feedHoleW,
        feedHoleH,
        feedHoleW / 2,
      );
      ctx.fill();
    }

    // Two compact motifs are created once and then visibly repeated measure-to-measure.
    const motifs: MotifNote[][] = [[], []];
    for (let motifIndex = 0; motifIndex < 2; motifIndex++) {
      for (let step = 0; step < 8; step++) {
        const laneDraw = rand();
        const durationDraw = rand();
        const accentDraw = rand();
        motifs[motifIndex].push({
          lane: Math.floor(laneDraw * laneCount),
          duration: 1 + Math.floor(durationDraw * 3),
          accent: accentDraw,
        });
      }
    }

    const leaderGap = Math.max(
      edgeRadius * 1.2,
      Math.min(paperHeight * 0.095, paperWidth * 0.28),
    );
    const phraseGapCount = Math.floor((measureCount - 1) / 2);
    const phraseGap = Math.max(3, paperWidth * 0.055);
    const musicSpan = Math.max(12, paperHeight - leaderGap * 2 - phraseGapCount * phraseGap);
    const measureSpan = musicSpan / measureCount;
    const events: RollEvent[] = [];

    for (let measure = 0; measure < measureCount; measure++) {
      const transposeDraw = rand();
      const motifChoiceDraw = rand();
      const measureColorDraw = rand();
      const transpose = Math.floor(transposeDraw * 5) - 2;
      const motif = motifs[(measure + Math.floor(motifChoiceDraw * 2)) % 2];
      const phraseGapsBefore = Math.floor(measure / 2);
      const measureTop = paperTop + leaderGap + measure * measureSpan + phraseGapsBefore * phraseGap;

      for (let step = 0; step < 8; step++) {
        const occupancyDraw = rand();
        const laneNudgeDraw = rand();
        const durationNudgeDraw = rand();
        const chordDraw = rand();
        const chordSizeDraw = rand();
        const chordDirectionDraw = rand();
        const colorDraw = rand();
        const note = motif[step];
        const intentionalAccent = note.accent < phraseDensity * 0.72 || step === 0 || step === 4;
        const occupied = intentionalAccent || occupancyDraw < phraseDensity * 0.48;
        const laneNudge = Math.floor(laneNudgeDraw * 3) - 1;
        const primaryLane = ((note.lane + transpose + laneNudge) % laneCount + laneCount) % laneCount;
        const durationUnits = Math.max(
          1,
          Math.min(4, note.duration + (durationNudgeDraw > 0.78 ? 1 : 0)),
        );
        const start = measureTop + (step + 0.13) * (measureSpan / 8);
        const rawDuration = Math.min(
          measureSpan * 0.62,
          Math.max(2.2, durationUnits * measureSpan / 14 * slotLength),
        );
        const duration = Math.max(
          1,
          Math.min(rawDuration, paperBottom - edgeRadius * 0.8 - start),
        );
        const colorIndex = (
          Math.floor((measureColorDraw + colorDraw) * fgColors.length) % fgColors.length
        );

        if (occupied && events.length < 240) {
          events.push({ lane: primaryLane, start, duration, colorIndex });
        }

        const chordNotes = chordDraw < chordRate ? 1 + Math.floor(chordSizeDraw * 2) : 0;
        const chordDirection = chordDirectionDraw < 0.5 ? -1 : 1;
        for (let chord = 1; chord <= 2; chord++) {
          const chordLane = Math.max(
            0,
            Math.min(laneCount - 1, primaryLane + chordDirection * chord * 2),
          );
          if (occupied && chord <= chordNotes && chordLane !== primaryLane && events.length < 240) {
            events.push({ lane: chordLane, start, duration, colorIndex: colorIndex + chord });
          }
        }
      }
    }

    const noteWidth = Math.max(1.35, Math.min(laneStep * 0.62, paperWidth * 0.022));
    for (const event of events) {
      const x = laneLeft + (event.lane + 0.5) * laneStep;
      // A restrained second-palette rim makes long slots legible without turning
      // the roll into multicolored bars; the aperture itself remains background.
      ctx.fillStyle = fgColors[event.colorIndex % fgColors.length];
      roundedRectPath(
        ctx,
        x - noteWidth * 0.66,
        event.start - noteWidth * 0.16,
        noteWidth * 1.32,
        event.duration + noteWidth * 0.32,
        noteWidth * 0.6,
      );
      ctx.fill();
      ctx.fillStyle = bg;
      roundedRectPath(
        ctx,
        x - noteWidth / 2,
        event.start,
        noteWidth,
        event.duration,
        noteWidth * 0.48,
      );
      ctx.fill();
    }

    // Phrase separators occupy only the feed margins, never the musical lanes.
    ctx.strokeStyle = phraseColor;
    ctx.lineWidth = Math.max(0.65, paperWidth * 0.005);
    for (let phrase = 1; phrase <= phraseGapCount; phrase++) {
      const precedingMeasures = phrase * 2;
      const y = paperTop + leaderGap + precedingMeasures * measureSpan + (phrase - 0.5) * phraseGap;
      ctx.beginPath();
      ctx.moveTo(paperLeft + margin * 0.17, y);
      ctx.lineTo(paperLeft + margin * 0.72, y);
      ctx.moveTo(paperRight - margin * 0.72, y);
      ctx.lineTo(paperRight - margin * 0.17, y);
      ctx.stroke();
    }

    // Leading/trailing curl cues use shallow arcs attached to the physical sheet.
    ctx.strokeStyle = reliefColor;
    ctx.lineWidth = Math.max(0.8, paperWidth * 0.01);
    ctx.beginPath();
    ctx.moveTo(paperLeft + edgeRadius, paperTop + edgeRadius * 0.35);
    ctx.bezierCurveTo(
      paperLeft + paperWidth * 0.3,
      paperTop - edgeRadius * 0.25,
      paperRight - paperWidth * 0.3,
      paperTop + edgeRadius * 0.9,
      paperRight - edgeRadius,
      paperTop + edgeRadius * 0.25,
    );
    ctx.moveTo(paperLeft + edgeRadius, paperBottom - edgeRadius * 0.2);
    ctx.bezierCurveTo(
      paperLeft + paperWidth * 0.32,
      paperBottom - edgeRadius,
      paperRight - paperWidth * 0.28,
      paperBottom + edgeRadius * 0.2,
      paperRight - edgeRadius,
      paperBottom - edgeRadius * 0.35,
    );
    ctx.stroke();

    ctx.restore();
  },
};
