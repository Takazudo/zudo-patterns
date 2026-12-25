// =============================================================================
//   chou-flutter — Japanese butterfly (chou 蝶) scatter with a wing flutter
//   (animated)
//   Cultural Patterns — japanese-manga Batch C: Birds, Fish & Insects (pgen#3030)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_flutter (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   butterfly field, same hard floor() bucketing, no mix() in the static branch.

// Wing-flutter phase: opens/closes the wings (host-resolved).
uniform float u_flutter;
// Butterfly cell size in px (cellSize / granularity folded host-side).
uniform float u_cellSize;
// Wing roundness / size.
uniform float u_wingSize;
// Flutter depth — how much the wings squash on each beat.
uniform float u_beat;

const float CF_TWO_PI = 6.28318530717958647692;

float cfHash(vec2 c) {
  return fract(sin(dot(c, vec2(269.5, 183.3)) + u_seed * 71.0) * 24634.6345);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float cs = max(u_cellSize, 1.0);
  vec2 g = fragCoord / cs;
  vec2 cell = floor(g);
  vec2 f = fract(g) - 0.5;

  float h = cfHash(cell);
  // Flutter: wings open and close → horizontal squash that beats per cell.
  float beat = sin((u_flutter + h) * CF_TWO_PI);
  float squashX = 1.0 + beat * u_beat;

  // Two mirrored wing lobes left/right of a thin body. Each lobe is an ellipse.
  float bodyX = abs(f.x);
  vec2 wp = vec2((bodyX - 0.18) * squashX, f.y * 1.4);
  float wing = length(wp);
  float inWing = step(wing, u_wingSize);
  // Thin vertical body down the centre.
  float inBody = step(bodyX, 0.05) * step(abs(f.y), 0.28);
  float silhouette = max(inWing, inBody);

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
