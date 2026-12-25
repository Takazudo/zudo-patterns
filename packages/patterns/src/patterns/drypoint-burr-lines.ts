import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'drypoint-burr-lines';

// scheme-mode: semantic - bg + scratched drypoint lines and soft burr halos from fg pool
export const drypointBurrLines: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Drypoint Burr Lines',
    description:
      'Scratchy intaglio linework with soft burr halos, imitating drypoint marks dragged unevenly through a metal plate.',
  }),
};
