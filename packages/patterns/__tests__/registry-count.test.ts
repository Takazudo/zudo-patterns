/**
 * Wave-3 confirmation (pgen#2090): assert the registry has grown to 101 patterns
 * (51 baseline + 50 new from Wave-2 batches) and that every slug is unique.
 * W7 GLSL animated patterns (pgen#2556): +28 new GPU-animated patterns → ≥ 233.
 * 3D / Dimensional animated pack (pgen#2637): +50 new GLSL patterns → ≥ 283.
 * Parallax 3D static pack (pgen#2900): +50 new static fake-3D Canvas2D patterns → ≥ 333.
 * Generative Patterns +20 (pgen#2957): +80 across the 4 Generative families
 * (48 static + 32 animated, batches basic-161..168) → ≥ 1264.
 * Pattern Extend 2 (pgen#3086): +70 static patterns (2 per family × 35 families,
 * batches registry/extend-<family>-01) → registry now 2304, floor raised to 2304.
 * (The pre-extend-2 floor of 1264 had drifted well below the live count; this
 * confirm step re-tightens the floor to the actual total.)
 * Fukidashi family (pgen#3226): new 36th family + 40 patterns (20 static + 20
 * animated CPU↔GPU twins, batches registry/extend-fukidashi-02..10) → 2344.
 * Static Patterns 30 (pgen#3732): +30 static patterns across six high-headroom
 * families, batch registry/extend-static-expansion-30 → 2374.
 * Kirakira Static 30 (pgen#3735): +30 static sparkle / photo-overlay patterns,
 * batch registry/extend-kirakira-static-30 → 2404.
 * Static Patterns 20 (pgen#4170): +20 static patterns across 20 distinct
 * families, batches registry/extend-static20-a1..d2 → 2424.
 * Static Patterns 20 II (pgen#4193): +20 static patterns across 20 distinct
 * families, batches registry/extend-static20-v2-a1..d2 → 2444.
 * Static Patterns 20 III (pgen#4215): +20 static patterns → 2464.
 * Shader-Inspired Patterns 40 (pgen#4986): +20 static and +20 animated GPU → 2504.
 * Illustrated Patterns 50 (pgen#6847): two new families + 50 static patterns,
 * batches registry/illustrated50-b01..b10 → 2554.
 * Creative Patterns 50 (pgen#6885): 50 static patterns, no new family,
 * batches registry/creative50-b01..b10 → 2604.
 * Creative Patterns 50, round 2 (pgen#6902): 50 static patterns, no new family,
 * batches registry/creative50r2-b01..b10 → 2654.
 * Creative Patterns 50, round 3 (pgen#6917): 50 static patterns, no new family,
 * batches registry/creative50r3-b01..b10 → 2704.
 * Creative Patterns 50, round 4 (pgen#6934): 50 static patterns, no new family,
 * batches registry/creative50r4-b01..b10 → 2754.
 * Creative Patterns 50, round 5 (pgen#6944): 50 static patterns, no new family,
 * batches registry/creative50r5-b01..b10 → 2804.
 * Creative Patterns 50, round 6 (pgen#6962): 50 static patterns, no new family,
 * batches registry/creative50r6-b01..b10 → 2854.
 * Creative Patterns 50, round 7 (pgen#6992): 50 static patterns, no new family,
 * batches registry/creative50r7-b01..b10 → 2904.
 * Creative Patterns 50, round 8 (pgen#7013): 50 static patterns, no new family,
 * batches registry/creative50r8-b01..b10 → 2954.
 * Creative patterns, set 9: 50 static patterns, no new family,
 * batches registry/creative50r9-b01..b10 → 3004.
 */

import { describe, it, expect } from 'vitest';
import { patternRegistry } from '../src/patterns/index.js';

describe('patternRegistry — Wave-3 count + uniqueness (#2090)', () => {
  it('has at least 3004 registered patterns (2954 prior + 50 creative patterns, set 9)', () => {
    expect(patternRegistry.length).toBeGreaterThanOrEqual(3004);
  });

  it('has no duplicate name slugs across the full registry', () => {
    const names = patternRegistry.map((p) => p.name);
    const uniqueNames = new Set(names);
    expect(uniqueNames.size).toBe(names.length);
  });
});
