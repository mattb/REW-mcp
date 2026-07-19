import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { encodeREWFloatArray } from '../api/base64-decoder.js';
import { executeApiConnect } from './api-connect.js';
import { executeApiMeasurementAnalysis } from './api-measurement-analysis.js';
import { executeApiProcessMeasurements } from './api-process-measurements.js';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

async function connect(measurements: Array<{ uuid: string; title: string }> = []): Promise<void> {
  server.use(
    http.get('http://127.0.0.1:4735/doc.json', () => HttpResponse.json({ info: { version: 'test' }, paths: {} })),
    http.get('http://127.0.0.1:4735/application', () => new HttpResponse(null, { status: 404 })),
    http.get('http://127.0.0.1:4735/application/blocking', () => HttpResponse.json(false)),
    http.get('http://127.0.0.1:4735/measurements', () => HttpResponse.json(measurements)),
  );
  expect((await executeApiConnect({})).status).toBe('success');
}

describe('high-value consolidated tools', () => {
  it('dispatches every measurement analysis action using documented routes', async () => {
    await connect();
    const commands: unknown[] = [];
    server.use(
      http.get('http://127.0.0.1:4735/measurements/m1/group-delay', () => HttpResponse.json({ startFreq: 20, ppo: 1, magnitudes: encodeREWFloatArray([0.001]) })),
      http.get('http://127.0.0.1:4735/measurements/m1/distortion', () => HttpResponse.json({ columnHeaders: ['Frequency'], data: [[20]] })),
      http.get('http://127.0.0.1:4735/measurements/m1/ir-windows', () => HttpResponse.json({ leftWindowWidthms: 125 })),
      http.put('http://127.0.0.1:4735/measurements/m1/ir-windows', async ({ request }) => {
        expect(await request.json()).toEqual({ leftWindowWidthms: 250 });
        return new HttpResponse(null, { status: 200 });
      }),
      http.post('http://127.0.0.1:4735/measurements/m1/command', async ({ request }) => {
        commands.push(await request.json());
        return HttpResponse.json({ message: 'complete' });
      }),
      http.get('http://127.0.0.1:4735/measurements/m1/rt60', () => HttpResponse.json({ '125': { fc: 125, T20: 0.3, T30: 0.4, EDT: 0.2 } })),
    );
    const inputs = [
      { action: 'group_delay' as const, measurement_uuid: 'm1' },
      { action: 'distortion' as const, measurement_uuid: 'm1' },
      { action: 'get_ir_windows' as const, measurement_uuid: 'm1' },
      { action: 'set_ir_windows' as const, measurement_uuid: 'm1', windows: { leftWindowWidthms: 250 } },
      { action: 'generate_rt60' as const, measurement_uuid: 'm1' },
      { action: 'get_rt60' as const, measurement_uuid: 'm1' },
    ];
    for (const input of inputs) expect((await executeApiMeasurementAnalysis(input)).status).toBe('success');
    expect(commands).toEqual([{ command: 'Generate RT60', parameters: { octaveFrac: 3, filterOrder: 6, zeroPhaseFiltered: true, reverseFiltered: false } }]);
  });

  it('lists and executes dynamic processing commands and reports created UUIDs', async () => {
    const measurements = [{ uuid: 'a', title: 'A' }, { uuid: 'b', title: 'B' }];
    await connect(measurements);
    server.use(
      http.get('http://127.0.0.1:4735/measurements/process-commands', () => HttpResponse.json(['Arithmetic'])),
      http.get('http://127.0.0.1:4735/measurements/arithmetic-functions', () => HttpResponse.json(['A + B'])),
      http.post('http://127.0.0.1:4735/measurements/process-measurements', async ({ request }) => {
        expect(await request.json()).toEqual({ processName: 'Arithmetic', measurementUUIDs: ['a', 'b'], parameters: { function: 'A + B' } });
        measurements.push({ uuid: 'sum', title: 'Sum' });
        return HttpResponse.json({ processName: 'Arithmetic' });
      }),
      http.get('http://127.0.0.1:4735/measurements/process-result', () => HttpResponse.json({ processName: 'Arithmetic' })),
    );
    expect((await executeApiProcessMeasurements({ action: 'list_commands' })).status).toBe('success');
    expect((await executeApiProcessMeasurements({ action: 'list_arithmetic_functions' })).status).toBe('success');
    expect((await executeApiProcessMeasurements({ action: 'get_result' })).status).toBe('success');
    const result = await executeApiProcessMeasurements({ action: 'execute', measurement_uuids: ['a', 'b'], process_name: 'Arithmetic', parameters: { function: 'A + B' } });
    expect(result.status).toBe('success');
    expect(result.data).toMatchObject({ created_measurement_uuids: ['sum'] });
  });
});
