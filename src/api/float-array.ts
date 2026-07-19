/** Utilities for REW's big-endian Base64-encoded float arrays. */

import { decodeREWFloatArray } from './base64-decoder.js';
export { encodeREWFloatArray } from './base64-decoder.js';

export interface REWFrequencySeries {
  startFreq?: number;
  ppo?: number;
  freqStep?: number;
  magnitude?: string;
  magnitudes?: string;
  phase?: string;
  phases?: string;
}

export function buildFrequencyAxis(
  startFreq: number,
  pointCount: number,
  ppo?: number,
  freqStep?: number
): number[] {
  if (pointCount <= 0) return [];
  if (ppo && ppo > 0) {
    return Array.from({ length: pointCount }, (_, index) =>
      startFreq * Math.pow(2, index / ppo)
    );
  }
  if (freqStep !== undefined) {
    return Array.from({ length: pointCount }, (_, index) => startFreq + index * freqStep);
  }
  return [];
}

export function decodeFrequencySeries(data: REWFrequencySeries): {
  frequencies_hz: number[];
  magnitudes: number[];
  phases: number[];
} {
  const magnitude = data.magnitude ?? data.magnitudes;
  const phase = data.phase ?? data.phases;
  const magnitudes = magnitude ? decodeREWFloatArray(magnitude) : [];
  const phases = phase ? decodeREWFloatArray(phase) : [];
  return {
    frequencies_hz: buildFrequencyAxis(
      data.startFreq ?? 0,
      magnitudes.length,
      data.ppo,
      data.freqStep
    ),
    magnitudes,
    phases,
  };
}
