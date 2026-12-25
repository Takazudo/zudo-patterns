import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { electrostaticEquipotentialDrift } from '../electrostatic-equipotential-drift.js';
import { hallEffectCurrentMap } from '../hall-effect-current-map.js';
import { magneticDomainWallCreep } from '../magnetic-domain-wall-creep.js';
import { polarizationEllipseTiles } from '../polarization-ellipse-tiles.js';

/** Field-physics originals for Shader-Inspired Patterns 40, issue pgen#4979. */
export const shaderInspired40B04: PatternGenerator[] = [
  hallEffectCurrentMap,
  polarizationEllipseTiles,
  electrostaticEquipotentialDrift,
  magneticDomainWallCreep,
];
