import { registerAnimatedContractTests } from './animated-contract-harness.js';
import { ANIMATED_CONTRACT_CHUNKS } from './animated-contract-manifest.js';

registerAnimatedContractTests(ANIMATED_CONTRACT_CHUNKS[4].patterns);
