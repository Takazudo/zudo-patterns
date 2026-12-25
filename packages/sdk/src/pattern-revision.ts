/**
 * Engine part of every pattern revision id (pgen#6618).
 *
 * A pattern's revision (`<engine>.<hash>` in the public catalogue) hashes the
 * pattern's own generator sources automatically. Shared code outside the
 * generators package — core noise, PRNG, palette and colour resolution,
 * param stamping, the canvas render path — is not hashed, so bump this number
 * in any change that can alter pattern output through that shared code. It
 * changes every pattern's revision at once.
 */
export const PATTERN_ENGINE_REVISION = 1;
