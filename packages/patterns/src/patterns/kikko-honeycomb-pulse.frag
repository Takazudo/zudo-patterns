// =============================================================================
//   kikko-honeycomb-pulse — Japanese tortoise-shell (kikkō) hexagon bands with
//   a radial pulse (animated)
//   Cultural Patterns +20, Wave 5 — japanese-manga batch-178 (pgen#2991)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_pulse (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same hex
//   distance metric, same hard floor() bucketing, no mix() in the static branch.

// Radial pulse phase added to the ring coordinate (host-resolved).
uniform float u_pulse;
// Hex cell size in px (cellSize / granularity folded host-side).
uniform float u_hexSize;
// Number of concentric color rings per hex.
uniform float u_ringCount;
// Pulse brightness amplitude (0 = flat).
uniform float u_pulseAmp;

// Hexagonal distance metric (flat-top hex). Mirrors hexDist() in the .ts.
float hexDist(vec2 p) {
  p = abs(p);
  return max(p.x, p.x * 0.5 + p.y * 0.8660254);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float hs = max(u_hexSize, 1.0);
  // Axial-ish hex lattice: snap to nearest hex center on an offset grid.
  float row = floor(fragCoord.y / (hs * 0.8660254));
  float xoff = fragCoord.x + mod(row, 2.0) * hs * 0.5;
  float col = floor(xoff / hs);
  vec2 center = vec2((col + 0.5) * hs, (row + 0.5) * hs * 0.8660254);
  center.x -= mod(row, 2.0) * hs * 0.5;
  vec2 p = (fragCoord - center) / hs;

  float d = hexDist(p);
  // Concentric rings inside the hex, pulsing outward.
  float ring = floor(d * u_ringCount * 2.0 + u_pulse);
  float bandRaw = (col + row) + ring;
  float bucketF = floor(bandRaw);

  float wave = 0.5 + 0.5 * sin(d * 6.2831853 - u_pulse * 1.5);
  float bright = 1.0 - u_pulseAmp + u_pulseAmp * wave;

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(bandRaw));
  }

  outColor = vec4(rgb * bright, 1.0);
}
