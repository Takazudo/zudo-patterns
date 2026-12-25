import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { balanceMobileShapes } from '../balance-mobile-shapes.js';
import { flowingMusicStaves } from '../flowing-music-staves.js';
import { retroDesktopWindows } from '../retro-desktop-windows.js';
import { rollerCoasterLoops } from '../roller-coaster-loops.js';
import { xrayLuggageScan } from '../xray-luggage-scan.js';

export const creative50B08: PatternGenerator[] = [
  rollerCoasterLoops,
  balanceMobileShapes,
  xrayLuggageScan,
  retroDesktopWindows,
  flowingMusicStaves,
];
