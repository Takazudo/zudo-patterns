uniform float u_bands;

void main() {
  float band = floor(patternFragCoord().x / u_resolution.x * u_bands - u_timeSec);
  outColor = vec4(paletteRGB(1 + int(mod(band, 3.0))), 1.0);
}
