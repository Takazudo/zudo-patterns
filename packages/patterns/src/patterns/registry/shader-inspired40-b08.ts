import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { cliffordTorusProjection } from '../clifford-torus-projection.js';
import { conformalSquareDiskFlow } from '../conformal-square-disk-flow.js';
import { mobiusRibbonConveyor } from '../mobius-ribbon-conveyor.js';
import { quaternionJuliaSlice } from '../quaternion-julia-slice.js';

/** Higher-dimensional mathematical originals for Shader-Inspired Patterns 40, issue pgen#4983. */
export const shaderInspired40B08: PatternGenerator[] = [
  cliffordTorusProjection,
  quaternionJuliaSlice,
  mobiusRibbonConveyor,
  conformalSquareDiskFlow,
];
