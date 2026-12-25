// =============================================================================
//   koi-swim — Japanese carp (koi 鯉) shoal with an undulating swim (animated)
//   Cultural Patterns — japanese-manga Batch C: Birds, Fish & Insects (pgen#3030)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_swim (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   koi field, same hard floor() bucketing, no mix() in the static branch.

// Undulating-swim phase: bends the body side to side (host-resolved).
uniform float u_swim;
// Koi cell size in px (cellSize / granularity folded host-side).
uniform float u_cellSize;
// Body length along the swim axis.
uniform float u_length;
// Undulation amplitude of the body wave.
uniform float u_undulate;

const float KS_TWO_PI = 6.28318530717958647692;

float ksHash(vec2 c) {
  return fract(sin(dot(c, vec2(157.3, 113.5)) + u_seed * 61.0) * 36523.21);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float cs = max(u_cellSize, 1.0);
  vec2 g = fragCoord / cs;
  vec2 cell = floor(g);
  vec2 f = fract(g) - 0.5;

  float h = ksHash(cell);

  // Undulating swim: the body's centreline waves along its length. Tail (−x) and
  // head (+x) sway out of phase, driven by the host-resolved u_swim.
  float wave = sin((f.x * 2.0 + u_swim + h) * KS_TWO_PI);
  // The further toward the tail (−x), the larger the lateral sway.
  float sway = wave * u_undulate * (0.5 - f.x);
  float midline = f.y - sway;

  // Elongated fish body: a tapering lozenge. Width shrinks toward head & tail.
  float taper = 0.16 * (1.0 - abs(f.x) / u_length);
  float inBody = step(abs(midline), max(taper, 0.0)) * step(abs(f.x), u_length);
  // Fan tail at the back (−x).
  float tailX = -f.x - u_length;
  float inTail = step(abs(midline), abs(tailX) * 1.2 + 0.02) * step(tailX, 0.12) * step(0.0, tailX);
  float silhouette = max(inBody, inTail);

  float fgIdx = 1.0 + mod(floor(h * 7.0), 7.0);
  float bandRaw = silhouette * fgIdx;
  float bucketF = floor(bandRaw);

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

  outColor = vec4(rgb, 1.0);
}
