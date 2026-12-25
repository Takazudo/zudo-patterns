import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { cephalopodChromatophoreWave } from '../cephalopod-chromatophore-wave.js';
import { ctenophoreCombPulse } from '../ctenophore-comb-pulse.js';
import { radiolarianSilicaAtlas } from '../radiolarian-silica-atlas.js';
import { siphonophoreBellChain } from '../siphonophore-bell-chain.js';

/** Microscopic and pelagic-life originals for Shader-Inspired Patterns 40, issue pgen#4984. */
export const shaderInspired40B09: PatternGenerator[] = [
  radiolarianSilicaAtlas,
  siphonophoreBellChain,
  ctenophoreCombPulse,
  cephalopodChromatophoreWave,
];
