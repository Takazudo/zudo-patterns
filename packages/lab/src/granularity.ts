import type { ParamDef } from '@takazudo/zudo-patterns-sdk';

export function isGranularityParam(def: ParamDef): boolean {
  return def.type === 'slider' && (def.granularity === true || /\bgranularity\b/i.test(def.label));
}
