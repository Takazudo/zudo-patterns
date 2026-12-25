// =============================================================================
//   tsuru-glide — Japanese crane (tsuru 鶴) in flight, gliding drift (animated)
//   Cultural Patterns — japanese-manga Batch C: Birds, Fish & Insects (pgen#3030)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_glide (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   crane field, same hard floor() bucketing, no mix() in the static branch.
//
//   DISTINCT FROM chidori-plover-drift: the crane has a long extended neck +
//   trailing legs and broad swept wings (not a compact chevron V).

// Gliding-drift phase: whole flock drifts horizontally (host-resolved).
uniform float u_glide;
// Crane cell size in px (cellSize / granularity folded host-side).
uniform float u_cellSize;
// Wing sweep (how far the wings extend sideways).
uniform float u_span;
// Neck/leg length along the flight axis.
uniform float u_neck;

float tgHash(vec2 c) {
  return fract(sin(dot(c, vec2(91.7, 233.1)) + u_seed * 37.0) * 19273.13);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float cs = max(u_cellSize, 1.0);
  // Glide: drift the whole field horizontally by u_glide cells. Cranes fly in a
  // gentle staggered flock — odd rows are offset half a cell.
  vec2 g = fragCoord / cs;
  float row = floor(g.y);
  g.x += u_glide + mod(row, 2.0) * 0.5;

  vec2 cell = vec2(floor(g.x), row);
  vec2 f = fract(vec2(g.x, g.y)) - 0.5;

  float h = tgHash(cell);

  // Crane silhouette, flying to the right (+x):
  //  - long thin NECK extending forward (+x) and trailing LEGS back (−x)
  float neckLeg = step(abs(f.y), 0.045) * step(abs(f.x), u_neck);
  //  - broad swept WINGS: two angled bars rising away from the body centre.
  float wingUp = step(abs(f.y - (abs(f.x) * 0.6) + 0.02), 0.05) * step(abs(f.x), u_span);
  float wingDn = step(abs(f.y + (abs(f.x) * 0.6) - 0.02), 0.05) * step(abs(f.x), u_span);
  //  - compact BODY blob at the centre.
  float bodyBlob = step(length(vec2(f.x * 1.8, f.y)), 0.12);

  float silhouette = max(max(neckLeg, bodyBlob), max(wingUp, wingDn));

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
