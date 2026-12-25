import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { speechBalloonScatter } from '../speech-balloon-scatter.js';
import { dialogueTileGrid } from '../dialogue-tile-grid.js';
import { inkBalloonDouble } from '../ink-balloon-double.js';
import { comicChatterChain } from '../comic-chatter-chain.js';
import { captionBoxFrames } from '../caption-box-frames.js';

/**
 * Fukidashi batch #2 — static core dialogue balloons (pgen#3228).
 * Outlined speech/dialogue/caption containers with open negative-space interiors
 * (photo behind + text on top), distinct from the filled bubbles family.
 */
export const extendFukidashi02: PatternGenerator[] = [
  speechBalloonScatter,
  dialogueTileGrid,
  inkBalloonDouble,
  comicChatterChain,
  captionBoxFrames,
];
