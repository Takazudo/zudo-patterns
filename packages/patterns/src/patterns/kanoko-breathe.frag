// =============================================================================
//   kanoko-breathe — Kanoko (鹿の子) fawn-spot tie-dye, breathing dots (animated)
//   Batch D: Geometric Wagara (pgen#3031)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_breathe (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   ringed-dot field, same hard radius thresholds, no mix() in the static branch.

// Breathing phase swelling the rings (host-resolved). Neutral 0 = static.
uniform float u_breathe;
// Cell size in px (cellSize / granularity folded host-side).
uniform float u_cell;
// Base ring radius as a fraction of the cell.
uniform float u_ring;

void main() {
  vec2 fragCoord = patternFragCoord();

  float cell = max(u_cell, 1.0);
  float lx = mod(mod(fragCoord.x, cell) + cell, cell) / cell - 0.5;
  float ly = mod(mod(fragCoord.y, cell) + cell, cell) / cell - 0.5;
  float d = sqrt(lx * lx + ly * ly);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard radius thresholds, must match CPU generate() exactly.
    float scale = 1.0 + u_breathe * 0.35;
    float ringR = u_ring * scale;
    float coreR = u_ring * 0.45 * scale;
    if (d < coreR) {
      rgb = paletteRGB(2);
    } else if (d < ringR) {
      rgb = paletteRGB(1);
    } else {
      rgb = paletteRGB(0);
    }
  } else {
    // Animated branch — soft-edged rings for a smoother breathing look.
    float scale = 1.0 + u_breathe * 0.35;
    float ringR = u_ring * scale;
    float coreR = u_ring * 0.45 * scale;
    float aa = cell > 0.0 ? (1.5 / cell) : 0.0;
    float coreM = 1.0 - smoothstep(coreR - aa, coreR + aa, d);
    float ringM = 1.0 - smoothstep(ringR - aa, ringR + aa, d);
    vec3 base = mix(paletteRGB(0), paletteRGB(1), ringM);
    rgb = mix(base, paletteRGB(2), coreM);
  }

  outColor = vec4(rgb, 1.0);
}
