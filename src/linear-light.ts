/**
 * The maths of adding light layers in linear light (planned Floor.lightBlend:
 * "linear"; the WebGL compositor that uses it is not written yet).
 *
 * Pictures are stored sRGB-encoded: a value of 0.5 is not half the light of
 * 1.0 but about a fifth of it. `plus-lighter` adds the encoded values, so two
 * lamps that each give 20 % of full light (encoded ~0.48) sum to ~0.97,
 * nearly white, where the true sum, 40 %, encodes to ~0.67. Rooms with a few
 * lamps burn out. Adding correctly means decoding every picture to linear
 * light, scaling and summing there, and encoding once at the end. This module
 * holds the formulas in plain TypeScript so the node suite can pin them, and
 * the GLSL text a compositor would compile, so the two cannot drift apart.
 */

export type RGB = [number, number, number];

/** sRGB-encoded 0..1 to linear light (IEC 61966-2-1). */
export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Linear light to sRGB-encoded 0..1; above 1 clips to white. */
export function linearToSrgb(c: number): number {
  const v = Math.max(0, Math.min(1, c));
  return v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
}

/** One light layer at one pixel: its encoded colour and the gain the card computed for it. */
export interface LinearPixelLayer {
  rgb: RGB;
  gain: RGB;
}

/** One overlay at one pixel: its cut-out colour and alpha, its own light, and how far it has faded in. */
export interface LinearPixelOverlay {
  rgb: RGB;
  alpha: number;
  layers: LinearPixelLayer[];
  /** 0..1, default 1. */
  fade?: number;
}

function addLayers(acc: RGB, layers: readonly LinearPixelLayer[]): void {
  for (const l of layers) {
    for (let k = 0; k < 3; k++) acc[k] += srgbToLinear(l.rgb[k]) * l.gain[k];
  }
}

/**
 * The composed pixel, sRGB-encoded: base decoded, every layer decoded and
 * scaled by its gain and added, then each overlay (its cut-out plus its own
 * light) laid over by its alpha, all in linear light, encoded once.
 */
export function composeLinearPixel(base: RGB, layers: readonly LinearPixelLayer[], overlays: readonly LinearPixelOverlay[] = []): RGB {
  const acc: RGB = [srgbToLinear(base[0]), srgbToLinear(base[1]), srgbToLinear(base[2])];
  addLayers(acc, layers);
  for (const o of overlays) {
    const ov: RGB = [srgbToLinear(o.rgb[0]), srgbToLinear(o.rgb[1]), srgbToLinear(o.rgb[2])];
    addLayers(ov, o.layers);
    const a = Math.max(0, Math.min(1, o.alpha * (o.fade ?? 1)));
    for (let k = 0; k < 3; k++) acc[k] = acc[k] * (1 - a) + ov[k] * a;
  }
  return [linearToSrgb(acc[0]), linearToSrgb(acc[1]), linearToSrgb(acc[2])];
}

/** What `plus-lighter` gives for the same layers (the default path), for comparison. */
export function composePlusLighterPixel(base: RGB, layers: readonly LinearPixelLayer[]): RGB {
  const out: RGB = [...base];
  for (const l of layers) for (let k = 0; k < 3; k++) out[k] += l.rgb[k] * l.gain[k];
  return [Math.min(1, out[0]), Math.min(1, out[1]), Math.min(1, out[2])];
}

// ---- flicker and pulse ------------------------------------------------------
//
// On the default path these are CSS animations of the layer's opacity
// (floorplan-card.ts, .fp-flicker / .fp-pulse). A canvas has no per-layer
// element to animate, so a compositor multiplies the layer's gain by the
// same curve, evaluated here.

/** The CSS keyframes of .fp-flicker (7 s): [offset 0..1, opacity]. */
const FLICKER_KEYS: readonly [number, number][] = [
  [0, 1], [0.09, 0.72], [0.14, 0.95], [0.31, 0.8], [0.38, 1], [0.52, 0.66],
  [0.57, 0.9], [0.74, 0.78], [0.83, 1], [0.91, 0.85], [1, 1],
];
export const FLICKER_MS = 7000;
/** The CSS keyframes of .fp-pulse (2.4 s, ease-in-out): 1 → 0.3 → 1. */
const PULSE_KEYS: readonly [number, number][] = [[0, 1], [0.5, 0.3], [1, 1]];
export const PULSE_MS = 2400;

/** CSS cubic-bezier(x1, y1, x2, y2) timing at progress x. */
function cubicBezier(x1: number, y1: number, x2: number, y2: number, x: number): number {
  const bx = (t: number) => 3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t;
  const by = (t: number) => 3 * (1 - t) * (1 - t) * t * y1 + 3 * (1 - t) * t * t * y2 + t * t * t;
  // Bisection: monotone in t for the CSS curves, and exact enough in 20 steps.
  let lo = 0, hi = 1;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (bx(mid) < x) lo = mid; else hi = mid;
  }
  return by((lo + hi) / 2);
}

function keyframesAt(keys: readonly [number, number][], p: number, ease: (x: number) => number): number {
  for (let i = 1; i < keys.length; i++) {
    const [o1, v1] = keys[i];
    if (p <= o1) {
      const [o0, v0] = keys[i - 1];
      const t = o1 === o0 ? 1 : (p - o0) / (o1 - o0);
      return v0 + (v1 - v0) * ease(t);
    }
  }
  return keys[keys.length - 1][1];
}

/** The gain multiplier for a flickering or pulsing layer at time `ms`; 1 for a steady one. */
export function motionFactor(p: { flicker?: boolean; pulse?: boolean }, ms: number): number {
  if (p.pulse) {
    const ph = (((ms % PULSE_MS) + PULSE_MS) % PULSE_MS) / PULSE_MS;
    return keyframesAt(PULSE_KEYS, ph, (x) => cubicBezier(0.42, 0, 0.58, 1, x));
  }
  if (p.flicker) {
    const ph = (((ms % FLICKER_MS) + FLICKER_MS) % FLICKER_MS) / FLICKER_MS;
    return keyframesAt(FLICKER_KEYS, ph, (x) => cubicBezier(0.25, 0.1, 0.25, 1, x));
  }
  return 1;
}

// ---- GLSL --------------------------------------------------------------------

/** The sRGB transfer functions in GLSL ES 3.0, the same as srgbToLinear / linearToSrgb. */
export const GLSL_SRGB = `
vec3 srgbToLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}
vec3 linearToSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}
`;
