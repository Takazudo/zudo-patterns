// =============================================================================
//   suhama-tide — Japanese sandbar shoreline (suhama 州浜) with tide motion
//   (animated)
//   Batch F: Sky, Water & Snow — japanese-manga (pgen#3033)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_tide (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   shore-lobe field, same hard floor() bucketing, no mix() in the static branch.
//
//   Rounded interlocking shore lobes: each horizontal band has a |cos| bulge
//   edge; alternate bands offset their lobes by half a period so they dovetail.

// Tide swell phase added to the lobe depth (host-resolved).
uniform float u_tide;
// Shore band height in px (bandHeight / granularity folded host-side).
uniform float u_bandHeight;
// Lobe period width in px (lobeWidth / granularity folded host-side).
uniform float u_lobeWidth;
// Base lobe depth (fraction of a band the rounded lobe reaches into).
uniform float u_lobeDepth;

const float ST_PI = 3.14159265358979323846;

void main() {
  vec2 fragCoord = patternFragCoord();

  float bh = max(u_bandHeight, 1.0);
  float lw = max(u_lobeWidth, 1.0);

  float rowBand = fragCoord.y / bh;
  float bandIdx = floor(rowBand);
  float frac = rowBand - bandIdx;

  // Alternate bands offset their lobes by half a period so the rounded lobes
  // interlock (dovetail) vertically.
  float phase = (mod(bandIdx, 2.0) == 0.0) ? 0.0 : 0.5;
  float u = fragCoord.x / lw + phase;

  // Rounded lobe edge: |cos| bulge along x. Tide swells the bulge so the shore
  // advances/recedes.
  float bulge = abs(cos(u * ST_PI));
  float edge = u_lobeDepth * bulge * (1.0 + u_tide * 0.5);

  // Rows below `edge` belong to the lobe (next band's color), giving the
  // rounded interlocking silhouette.
  float lobed = (frac < edge) ? (bandIdx + 1.0) : bandIdx;
  float bucketF = lobed;

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — soft edge: blend across the lobe boundary by the
    // signed distance of frac to edge, smoothing the dovetail as the tide moves.
    float d = clamp((edge - frac) / max(u_lobeDepth, 0.001) * 0.5 + 0.5, 0.0, 1.0);
    int i0 = int(mod(bandIdx, float(PALETTE_SIZE)));
    int i1 = int(mod(bandIdx + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), d);
  }

  outColor = vec4(rgb, 1.0);
}
