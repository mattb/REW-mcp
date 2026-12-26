import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { encodeREWFloatArray } from '../api/base64-decoder.js';
import { executeApiConnect } from './api-connect.js';
import { executeApiAlignment } from './api-alignment.js';

const server = setupServer();
const url = 'http://127.0.0.1:4735';
const tool = url + '/alignment-tool/';
const selection = { measurement_a_uuid: 'a', measurement_b_uuid: 'b' };
let blocking = false;
let order = ['a', 'b'];
const settings = new Map<string, unknown>();

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

beforeEach(async () => {
  settings.clear();
  settings.set('delay-b', 1.25);
  settings.set('frequency', 80);
  blocking = false;
  order = ['a', 'b'];
  server.use(
    http.get(url + '/version', () => HttpResponse.json({ message: '5.40 API 0.9.5' })),
    http.get(url + '/doc.json', () => HttpResponse.json({ swagger: '2.0', paths: {
      '/alignment-tool/uuid-a': { get: {} }, '/alignment-tool/uuid-b': { get: {} }
    } })),
    http.get(url + '/measurements', () => HttpResponse.json({ 2: { uuid: order[0] }, 4: { uuid: order[1] } })),
    http.get(url + '/application/blocking', () => HttpResponse.json(blocking)),
    http.post(url + '/application/blocking', async ({ request }) => {
      blocking = await request.json() === true;
      return HttpResponse.json({});
    }),
    http.get(tool + 'commands', () => HttpResponse.json(['Align phase slopes'])),
    http.get(tool + 'aligned-frequency-response', () =>
      HttpResponse.json({ startFreq: 40, ppo: 1, magnitude: encodeREWFloatArray([70, 72]) })),
    http.get(tool + 'filtered-impulse-response-a', () =>
      HttpResponse.json({ data: encodeREWFloatArray([0, 1]), sampleRate: 48000 })),
    http.get(tool + 'filtered-impulse-response-b', () =>
      HttpResponse.json({ message: 'There is no filtered impulse response' })),
    http.get(tool + 'result', () => HttpResponse.json({ processName: 'Earlier command', message: 'Completed' })),
    http.get(tool + 'uuid-a', () => HttpResponse.json('a')),
    http.get(tool + 'uuid-b', () => HttpResponse.json('b')),
    http.get(tool + ':key', ({ params }) => HttpResponse.json(settings.get(String(params.key)) ?? 0)),
    http.post(tool + ':key', async ({ params, request }) => {
      settings.set(String(params.key), await request.json());
      return HttpResponse.json({});
    })
  );
  expect((await executeApiConnect({})).status).toBe('success');
});

describe('rew_api_alignment', () => {
  it('resolves both current indices after reordering and sends scalar settings', async () => {
    const configuration = { ...selection, mode: 'Phase', gain_a_db: 0, gain_b_db: -1,
      delay_b_ms: 2, invert_a: false, invert_b: true, max_positive_delay_ms: 10, max_negative_delay_ms: -5 };
    expect((await executeApiAlignment({ action: 'configure', configuration })).status).toBe('success');
    expect(Object.fromEntries(settings)).toMatchObject({ 'index-a': 2, 'index-b': 4, mode: 'Phase', 'gain-a': 0,
      'gain-b': -1, 'invert-a': false, 'invert-b': true, 'delay-b': 2, 'max-positive-delay': 10, 'max-negative-delay': -5 });
    order.reverse();
    await executeApiAlignment({ action: 'configure', configuration: selection });
    const status = await executeApiAlignment({ action: 'status' });
    expect(status.data?.configuration).toMatchObject({ 'index-a': 4, 'index-b': 2, frequency: 80 });
  });

  it('rejects missing measurements before changing any settings', async () => {
    const result = await executeApiAlignment({ action: 'configure', configuration: { ...selection, measurement_b_uuid: 'missing' } });
    expect(result.status).toBe('error');
    expect(settings.has('index-a')).toBe(false);
  });

  it('uses the blocking command result and decodes the sum and available impulses', async () => {
    server.use(http.post(tool + 'command', async ({ request }) => {
      expect(blocking).toBe(true);
      expect(await request.json()).toEqual({ command: 'Align phase slopes', frequency: 80 });
      return HttpResponse.json({ message: JSON.stringify({ processName: 'Align phase slopes ID 1', message: 'Completed' }) });
    }));
    const result = await executeApiAlignment({ action: 'align', configuration: { ...selection, frequency_hz: 80 } });
    expect(result.data).toMatchObject({ delay_b_ms: 1.25, process_result: { processName: 'Align phase slopes ID 1' },
      aligned_frequency_response: { frequencies_hz: [40, 80], spl_db: [70, 72] },
      filtered_impulse_responses: { a: { samples: [0, 1], peak_index: 1 }, b: undefined } });
    expect(blocking).toBe(false);
    expect((await executeApiAlignment({ action: 'get_result' })).data?.process_result)
      .toEqual({ processName: 'Earlier command', message: 'Completed' });
  });

  it('rejects stale or absent process results', async () => {
    server.use(
      http.post(tool + 'command', () => HttpResponse.json({ processName: 'Generate RT60', message: 'Completed' })),
      http.get(tool + 'result', () => HttpResponse.json({ processName: '', message: 'There is no process' }))
    );
    expect((await executeApiAlignment({ action: 'align', configuration: selection })).status).toBe('error');
    expect((await executeApiAlignment({ action: 'get_result' })).status).toBe('error');
  });

  it('restores blocking mode and rejects pending commands despite an earlier result', async () => {
    server.use(http.post(tool + 'command', () => HttpResponse.json({ message: 'In progress' }, { status: 202 })));
    expect((await executeApiAlignment({ action: 'align', configuration: selection })).status).toBe('error');
    expect(blocking).toBe(false);
  });
});
