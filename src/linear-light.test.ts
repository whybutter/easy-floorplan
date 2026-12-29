import { describe, expect, it } from "vitest";
import { composeLinearPixel, composePlusLighterPixel, linearToSrgb, motionFactor, PULSE_MS, FLICKER_MS, srgbToLinear } from "./linear-light";

type RGB = [number, number, number];

describe("sRGB transfer", () => {
  it("decodes and encodes the standard curve", () => {
    expect(srgbToLinear(0)).toBe(0);
    expect(srgbToLinear(1)).toBeCloseTo(1, 10);
    expect(srgbToLinear(0.5)).toBeCloseTo(0.214, 3);
    expect(linearToSrgb(0.2)).toBeCloseTo(0.4845, 3);
    expect(linearToSrgb(0.4)).toBeCloseTo(0.6653, 3);
  });
  it("round-trips and clips", () => {
    for (const v of [0, 0.001, 0.03, 0.2, 0.5, 0.77, 1]) expect(linearToSrgb(srgbToLinear(v))).toBeCloseTo(v, 9);
    expect(linearToSrgb(3)).toBeCloseTo(1, 10);
    expect(linearToSrgb(-1)).toBe(0);
  });
});

describe("composeLinearPixel", () => {
  const l20 = linearToSrgb(0.2);
  it("adds two 20 % lamps to 40 %, where plus-lighter nearly burns out", () => {
    const layers = [{ rgb: [l20, l20, l20] as RGB, gain: [1, 1, 1] as RGB }, { rgb: [l20, l20, l20] as RGB, gain: [1, 1, 1] as RGB }];
    expect(composeLinearPixel([0, 0, 0], layers)[0]).toBeCloseTo(0.665, 3);
    expect(composePlusLighterPixel([0, 0, 0], layers)[0]).toBeCloseTo(0.969, 3);
  });
  it("scales each layer by its gain per channel in linear light", () => {
    const out = composeLinearPixel([0, 0, 0], [{ rgb: [1, 1, 1], gain: [0.5, 0, 0.25] }]);
    expect(out[0]).toBeCloseTo(linearToSrgb(0.5), 6);
    expect(out[1]).toBe(0);
    expect(out[2]).toBeCloseTo(linearToSrgb(0.25), 6);
  });
  it("lays an overlay over by its alpha and fade, lit by its own layers", () => {
    const base: RGB = [0.2, 0.2, 0.2];
    const ov = { rgb: [0.4, 0.4, 0.4] as RGB, alpha: 1, layers: [{ rgb: [0.3, 0.3, 0.3] as RGB, gain: [2, 2, 2] as RGB }] };
    const lit = srgbToLinear(0.4) + 2 * srgbToLinear(0.3);
    expect(composeLinearPixel(base, [], [ov])[0]).toBeCloseTo(linearToSrgb(lit), 6);
    expect(composeLinearPixel(base, [], [{ ...ov, alpha: 0 }])[0]).toBeCloseTo(0.2, 6);
    expect(composeLinearPixel(base, [], [{ ...ov, fade: 0.5 }])[0]).toBeCloseTo(linearToSrgb(0.5 * srgbToLinear(0.2) + 0.5 * lit), 6);
  });
});

describe("motionFactor", () => {
  it("is 1 for a steady layer", () => {
    expect(motionFactor({}, 1234)).toBe(1);
  });
  it("pulses 1 → 0.3 → 1 every 2.4 s", () => {
    expect(motionFactor({ pulse: true }, 0)).toBeCloseTo(1);
    expect(motionFactor({ pulse: true }, PULSE_MS / 2)).toBeCloseTo(0.3);
    expect(motionFactor({ pulse: true }, PULSE_MS / 4)).toBeCloseTo(0.65, 2);
  });
  it("flickers between 0.66 and 1 on the CSS keyframes, pulse winning", () => {
    expect(motionFactor({ flicker: true }, 0.52 * FLICKER_MS)).toBeCloseTo(0.66);
    for (let t = 0; t < FLICKER_MS; t += 97) {
      const f = motionFactor({ flicker: true }, t);
      expect(f).toBeGreaterThanOrEqual(0.66 - 1e-9);
      expect(f).toBeLessThanOrEqual(1 + 1e-9);
    }
    expect(motionFactor({ flicker: true, pulse: true }, PULSE_MS / 2)).toBeCloseTo(0.3);
  });
});
