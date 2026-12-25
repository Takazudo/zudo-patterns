// =============================================================================
//   same-komon-pulse — Same-komon (鮫小紋) shark-skin fine dots, shimmering (animated)
//   Batch D: Geometric Wagara (pgen#3031)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_shimmer (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   arced dot field, same hard floor() bucketing, no mix() in the static branch.

// Shimmer phase shifting the lit arc row (host-resolved). Neutral 0 = static.
uniform float u_shimmer;
// Dot spacing in px (cellSize / granularity folded host-side).
uniform float u_spacing;
// Dot radius as a fraction of the cell.
uniform float u_dotSize;

void main() {
  vec2 fragCoord = patternFragCoord();

  float sp = max(u_spacing, 1.0);
  // Arc center above the canvas so rows fan downward like shark skin.
  float cx = u_resolution.x * 0.5;
  float cy = -u_resolution.y * 0.6;
  float dx = fragCoord.x - cx;
  float dy = fragCoord.y - cy;
  float radius = sqrt(dx * dx + dy * dy);

  float rowF = radius / sp;
  float row = floor(rowF);
  float ang = atan(dy, dx);
  float along = (ang * radius) / sp;
  float col = floor(along);
  float lr = rowF - row - 0.5;
  float lc = along - col - 0.5;
  float d = sqrt(lr * lr + lc * lc);

  float armCount = float(PALETTE_SIZE - 1);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    if (d > u_dotSize) {
      rgb = paletteRGB(0);
    } else {
      float shift = floor(u_shimmer * armCount);
      float armRaw = row + shift;
      int bucket = int(mod(mod(armRaw, armCount) + armCount, armCount)) + 1;
      bucket = clamp(bucket, 1, PALETTE_SIZE - 1);
      rgb = paletteRGB(bucket);
    }
  } else {
    // Animated branch — smooth mix between adjacent arc-row palette buckets.
    if (d > u_dotSize) {
      rgb = paletteRGB(0);
    } else {
      float shifted = row + u_shimmer * armCount;
      float baseF = floor(shifted);
      int i0 = int(mod(mod(baseF, armCount) + armCount, armCount)) + 1;
      int i1 = int(mod(mod(baseF + 1.0, armCount) + armCount, armCount)) + 1;
      i0 = clamp(i0, 1, PALETTE_SIZE - 1);
      i1 = clamp(i1, 1, PALETTE_SIZE - 1);
      rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(shifted));
    }
  }

  outColor = vec4(rgb, 1.0);
}
