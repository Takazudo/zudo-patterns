import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { balloonPopinStagger } from '../balloon-popin-stagger.js';
import { chatterBounce } from '../chatter-bounce.js';
import { captionSlideShimmer } from '../caption-slide-shimmer.js';
import { comicBalloonPopGrid } from '../comic-balloon-pop-grid.js';

// Fukidashi batch #7 — 4 ANIMATED pop / bounce balloon patterns (pgen#3233).
export const extendFukidashi07: PatternGenerator[] = [
  balloonPopinStagger,
  chatterBounce,
  captionSlideShimmer,
  comicBalloonPopGrid,
];
