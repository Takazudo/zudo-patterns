// =============================================================================
//   kingyo-dart — Japanese goldfish (kingyo 金魚) bowl with a darting turn
//   (animated)
//   Cultural Patterns — japanese-manga Batch C: Birds, Fish & Insects (pgen#3030)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_dart (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   goldfish field, same hard floor() bucketing, no mix() in the static branch.

// Darting-turn phase: rotates each goldfish's heading (host-resolved).
uniform float u_dart;
// Goldfish cell size in px (cellSize / granularity folded host-side).
uniform float u_cellSize;
// Body roundness (goldfish are plumper than koi).
uniform float u_round;
// Tail fan size.
uniform float u_tail;

const float KG_TWO_PI = 6.28318530717958647692;

float kgHash(vec2 c) {
  return fract(sin(dot(c, vec2(73.9, 201.7)) + u_seed * 47.0) * 51234.77);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float cs = max(u_cellSize, 1.0);
  vec2 g = fragCoord / cs;
  vec2 cell = floor(g);
  vec2 f = fract(g) - 0.5;

  float h = kgHash(cell);

  // Dart-turn: each goldfish darts by turning its heading. The host-resolved
  // u_dart plus a per-cell offset rotates the local frame; oscillation makes the
  // fish flick back and forth as it turns.
  float ang = sin((u_dart + h) * KG_TWO_PI) * 1.2 + h * KG_TWO_PI;
  float ca = cos(ang);
  float sa = sin(ang);
  vec2 r = vec2(f.x * ca - f.y * sa, f.x * sa + f.y * ca);

  // Plump rounded body (egg-shaped, fatter at head +x).
  float bodyR = length(vec2(r.x * u_round, r.y * 1.4));
  float inBody = step(bodyR, 0.2);
  // Big flowing fan tail trailing behind (−x).
  float tailX = -r.x - 0.16;
  float inTail = step(abs(r.y), abs(tailX) * 1.6 + 0.02) * step(tailX, u_tail) * step(0.0, tailX);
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
