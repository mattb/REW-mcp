import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { REWApiClient } from './rew-client.js';
import { encodeREWFloatArray } from './base64-decoder.js';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe('high-value REW API client coverage', () => {
  it('decodes group delay magnitudes in seconds and reconstructs the axis', async () => {
    server.use(http.get('http://127.0.0.1:4735/measurements/m1/group-delay', () =>
      HttpResponse.json({ startFreq: 20, ppo: 1, magnitudes: encodeREWFloatArray([0.001, 0.002]) })
    ));
    const result = await new REWApiClient().getGroupDelay('m1');
    expect(result.frequencies_hz).toEqual([20, 40]);
    expect(result.group_delay_ms[0]).toBeCloseTo(1);
    expect(result.group_delay_ms[1]).toBeCloseTo(2);
  });

  it('posts keyed parameters for individual measurement commands', async () => {
    server.use(http.post('http://127.0.0.1:4735/measurements/m1/command', async ({ request }) => {
      expect(await request.json()).toEqual({ command: 'Smooth', parameters: { smoothing: '1/3' } });
      return HttpResponse.json({ message: 'done' });
    }));
    expect((await new REWApiClient().executeMeasurementCommand('m1', 'Smooth', { smoothing: '1/3' })).success).toBe(true);
  });

  it('uses the documented processing payload and polls accepted work', async () => {
    let polls = 0;
    server.use(
      http.post('http://127.0.0.1:4735/measurements/process-measurements', async ({ request }) => {
        expect(await request.json()).toEqual({ processName: 'Arithmetic', measurementUUIDs: ['a', 'b'], parameters: { function: 'A * B' } });
        return new HttpResponse(null, { status: 202 });
      }),
      http.get('http://127.0.0.1:4735/measurements/process-result', () => {
        polls += 1;
        return polls === 1 ? new HttpResponse(null, { status: 202 }) : HttpResponse.json({ processName: 'Arithmetic', results: {} });
      })
    );
    const client = new REWApiClient();
    expect((await client.processMeasurements(['a', 'b'], 'Arithmetic', { function: 'A * B' })).status).toBe(202);
    expect(await client.waitForProcessResult({ pollIntervalMs: 1 })).toMatchObject({ processName: 'Arithmetic' });
  });

  it('keeps polling when REW returns a pending result with HTTP 200', async () => {
    let polls = 0;
    server.use(http.get('http://127.0.0.1:4735/measurements/process-result', () => {
      polls += 1;
      return HttpResponse.json(polls === 1
        ? { processName: 'Generate RT60 ID 24', message: 'Result not yet available' }
        : { processName: 'Generate RT60 ID 24', message: 'Completed' });
    }));

    await expect(new REWApiClient().waitForProcessResult({ pollIntervalMs: 1 })).resolves.toMatchObject({ message: 'Completed' });
    expect(polls).toBe(2);
  });

  it('handles immediate, busy, timeout, and cancelled command completion', async () => {
    let cancels = 0;
    server.use(
      http.get('http://127.0.0.1:4735/measurements/process-result', () => new HttpResponse(null, { status: 202 })),
      http.get('http://127.0.0.1:4735/application/errors', () => HttpResponse.json([{ message: 'REW is busy' }])),
      http.get('http://127.0.0.1:4735/application/warnings', () => HttpResponse.json([])),
      http.post('http://127.0.0.1:4735/measure/command', () => {
        cancels += 1;
        return HttpResponse.json({ message: 'cancelled' });
      }),
    );
    const client = new REWApiClient();
    await expect(client.awaitCommandResult({ success: true, status: 200, data: { complete: true } })).resolves.toEqual({ complete: true });
    await expect(client.awaitCommandResult({ success: false, status: 409 })).rejects.toThrow('REW is busy');
    await expect(client.awaitCommandResult({ success: true, status: 202 }, { timeoutMs: 5, pollIntervalMs: 1 })).rejects.toThrow('Timed out');
    const controller = new AbortController();
    controller.abort();
    await expect(client.awaitCommandResult({ success: true, status: 202 }, { signal: controller.signal })).rejects.toThrow('cancelled');
    expect(cancels).toBe(2);
  });

  it('waits for a new measurement UUID instead of polling process results', async () => {
    let polls = 0;
    server.use(http.get('http://127.0.0.1:4735/measurements', () => {
      polls += 1;
      return HttpResponse.json(polls < 2
        ? { 1: { uuid: 'existing', title: 'Existing' } }
        : { 1: { uuid: 'existing', title: 'Existing' }, 2: { uuid: 'created', title: 'Created' } });
    }));

    const created = await new REWApiClient().waitForNewMeasurement(['existing'], { pollIntervalMs: 1 });

    expect(created).toMatchObject({ uuid: 'created', name: 'Created' });
    expect(polls).toBe(2);
  });

  it('encodes frequency response imports using REW Base64 fields', async () => {
    server.use(http.post('http://127.0.0.1:4735/import/frequency-response-data', async ({ request }) => {
      const body = await request.json() as Record<string, unknown>;
      expect(body).toMatchObject({ identifier: 'fixture', isImpedance: false, startFreq: 20, ppo: 1 });
      expect(body.magnitude).toBe(encodeREWFloatArray([70, 71]));
      return HttpResponse.json({ identifier: 'fixture' });
    }));
    expect((await new REWApiClient().importFrequencyResponseData({ identifier: 'fixture', frequencies: [20, 40], magnitudes: [70, 71] })).success).toBe(true);
  });

  it('accepts asynchronous inline frequency response imports', async () => {
    server.use(http.post('http://127.0.0.1:4735/import/frequency-response-data', async ({ request }) => {
      expect((await request.json() as { ppo: number }).ppo).toBe(24);
      return new HttpResponse(null, { status: 202 });
    }));
    const frequencies = Array.from({ length: 4 }, (_, index) => 20 * 2 ** (index / 24));
    expect((await new REWApiClient().importFrequencyResponseData({
      identifier: 'fixture', frequencies, magnitudes: [70, 71, 72, 73],
    })).success).toBe(true);
  });

  it('encodes impulse response imports using the documented data field', async () => {
    server.use(http.post('http://127.0.0.1:4735/import/impulse-response-data', async ({ request }) => {
      expect(await request.json()).toEqual({
        identifier: 'impulse-fixture', startTime: -0.001, sampleRate: 48000,
        splOffset: 0, applyCal: false, data: encodeREWFloatArray([0, 1, -1]),
      });
      return HttpResponse.json({ identifier: 'impulse-fixture' });
    }));
    expect((await new REWApiClient().importImpulseResponseData({
      identifier: 'impulse-fixture', startTime: -0.001, sampleRate: 48000, samples: [0, 1, -1],
    })).success).toBe(true);
  });

  it('uses each documented EQ defaults endpoint', async () => {
    const paths = [
      'default-equaliser', 'default-target-settings', 'default-target-level',
      'default-room-curve-settings', 'house-curve', 'match-target-settings',
    ];
    const written = new Set<string>();
    server.use(...paths.flatMap(path => [
      http.get(`http://127.0.0.1:4735/eq/${path}`, () => HttpResponse.json(path)),
      http.post(`http://127.0.0.1:4735/eq/${path}`, ({ request }) => {
        written.add(new URL(request.url).pathname);
        return new HttpResponse(null, { status: 200 });
      }),
    ]));
    const client = new REWApiClient();
    expect(await client.getEQDefaults()).toMatchObject({ house_curve: 'house-curve' });
    expect(await client.setEQDefaults({
      equaliser: 'a', target_settings: 'b', target_level: 75,
      room_curve_settings: 'c', house_curve: 'd', match_target_settings: 'e',
    })).toBe(true);
    expect(written).toEqual(new Set(paths.map(path => `/eq/${path}`)));
  });

  it('uses official predicted response and match target endpoints', async () => {
    server.use(
      http.get('http://127.0.0.1:4735/measurements/m1/eq/frequency-response', () => HttpResponse.json({ startFreq: 20, ppo: 1, magnitude: encodeREWFloatArray([70]) })),
      http.post('http://127.0.0.1:4735/measurements/m1/eq/command', async ({ request }) => {
        expect(await request.json()).toEqual({ command: 'Match target' });
        return new HttpResponse(null, { status: 202 });
      })
    );
    const client = new REWApiClient();
    expect((await client.getEQPredictedResponse('m1')).spl_db).toEqual([70]);
    expect((await client.matchTarget('m1')).success).toBe(true);
  });

  it('decodes alignment and Room Simulator frequency responses', async () => {
    server.use(
      http.get('http://127.0.0.1:4735/alignment-tool/aligned-frequency-response', () => HttpResponse.json({ startFreq: 10, freqStep: 10, magnitude: encodeREWFloatArray([1, 2]) })),
      http.get('http://127.0.0.1:4735/roomsim/frequency-response', ({ request }) => {
        expect(new URL(request.url).searchParams.get('micposition')).toBe('Main');
        return HttpResponse.json({ startFreq: 20, ppo: 1, magnitude: encodeREWFloatArray([3, 4]) });
      })
    );
    const client = new REWApiClient();
    expect((await client.getAlignmentFrequencyResponse()).frequencies_hz).toEqual([10, 20]);
    expect((await client.getRoomSimulatorResponse()).spl_db).toEqual([3, 4]);
  });

  it('posts alignment frequency and polls its dedicated result', async () => {
    let polls = 0;
    server.use(
      http.post('http://127.0.0.1:4735/alignment-tool/command', async ({ request }) => {
        expect(await request.json()).toEqual({ command: 'Align phase slopes', frequency: 80 });
        return new HttpResponse(null, { status: 202 });
      }),
      http.get('http://127.0.0.1:4735/alignment-tool/result', () => {
        polls += 1;
        return HttpResponse.json(polls === 1
          ? { processName: '', message: 'There is no process' }
          : { processName: 'Align phase slopes ID 1', message: 'Completed' });
      })
    );
    const client = new REWApiClient();
    expect((await client.executeAlignmentCommand('Align phase slopes', { frequencyHz: 80 })).success).toBe(true);
    expect(await client.waitForAlignmentResult({ pollIntervalMs: 1 })).toMatchObject({ message: 'Completed' });
  });

  it('decodes Alignment Tool filtered impulse responses', async () => {
    server.use(http.get('http://127.0.0.1:4735/alignment-tool/filtered-impulse-response-a', () =>
      HttpResponse.json({ startTime: -0.001, sampleRate: 1000, data: encodeREWFloatArray([0.25, -1, 0.5]) })
    ));
    const result = await new REWApiClient().getAlignmentFilteredImpulseResponse('a');
    expect(result.samples).toEqual([0.25, -1, 0.5]);
    expect(result.peak_index).toBe(1);
    expect(result.start_time_s).toBe(-0.001);
  });
});
