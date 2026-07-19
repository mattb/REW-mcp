import { describe, expect, it } from 'vitest';
import { buildFrequencyAxis, decodeFrequencySeries, encodeREWFloatArray } from './float-array.js';

describe('REW float arrays', () => {
  it('encodes the official big-endian validation vector', () => {
    expect(encodeREWFloatArray([0.125, 0.25, 0.375, 0.5])).toBe('PgAAAD6AAAA+wAAAPwAAAA==');
  });

  it('builds logarithmic and linear frequency axes', () => {
    expect(buildFrequencyAxis(20, 3, 1)).toEqual([20, 40, 80]);
    expect(buildFrequencyAxis(10, 3, undefined, 5)).toEqual([10, 15, 20]);
  });

  it('decodes a frequency series without an undocumented frequency array', () => {
    const decoded = decodeFrequencySeries({
      startFreq: 20,
      ppo: 1,
      magnitudes: encodeREWFloatArray([1, 2, 3]),
      phases: encodeREWFloatArray([0, 10, 20]),
    });
    expect(decoded).toEqual({
      frequencies_hz: [20, 40, 80],
      magnitudes: [1, 2, 3],
      phases: [0, 10, 20],
    });
  });
});
