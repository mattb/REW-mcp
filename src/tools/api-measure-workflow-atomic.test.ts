import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { executeApiConnect } from './api-connect.js';
import { executeApiMeasureWorkflow } from './api-measure-workflow.js';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe('atomic measurement workflow', () => {
  it('persists generic condition metadata and restores changed REW settings', async () => {
    let measurements: Array<Record<string, unknown>> = [];
    const posts: Array<{ path: string; body: unknown }> = [];
    server.use(
      http.get('http://127.0.0.1:4735/doc.json', () => HttpResponse.json({ info: { version: 'test' }, paths: {} })),
      http.get('http://127.0.0.1:4735/application', () => HttpResponse.json({ proFeatures: true })),
      http.get('http://127.0.0.1:4735/measurements', () => HttpResponse.json(measurements)),
      http.get('http://127.0.0.1:4735/application/blocking', () => HttpResponse.json(false)),
      http.get('http://127.0.0.1:4735/measure/level', () => HttpResponse.json({ level: -12, unit: 'dBFS' })),
      http.get('http://127.0.0.1:4735/measure/sweep/configuration', () => HttpResponse.json({ startFrequency: 10, endFrequency: 22000, length: '256k' })),
      http.get('http://127.0.0.1:4735/measure/notes', () => HttpResponse.json('original notes')),
      http.get('http://127.0.0.1:4735/audio/java/output-channel', () => HttpResponse.json('R')),
      http.get('http://127.0.0.1:4735/audio/java/output-channels', () => HttpResponse.json(['L', 'R', 'L+R'])),
      http.get('http://127.0.0.1:4735/audio/status', () => HttpResponse.json({ enabled: true, ready: true })),
      http.get('http://127.0.0.1:4735/audio/input-cal', () => HttpResponse.json({ calDataAllInputs: { calFilePath: '/tmp/mic.cal' } })),
      http.get('http://127.0.0.1:4735/measure/protection-options', () => HttpResponse.json({ clippingAbort: true, splLimitAbort: true })),
      http.get('http://127.0.0.1:4735/input-levels/last-levels', () => HttpResponse.json({ unit: 'dBFS', rms: [-50], peak: [-20], timeSpanSeconds: 1 })),
      http.post('http://127.0.0.1:4735/input-levels/command', () => new HttpResponse(null, { status: 200 })),
      http.post('http://127.0.0.1:4735/measure/command', async ({ request }) => {
        const body = await request.json() as { command?: string };
        if (body.command === 'SPL' || body.command === 'Measure') measurements = [{ uuid: 'new-uuid', title: 'atomic' }];
        return HttpResponse.json({ message: 'complete' });
      }),
      http.put('http://127.0.0.1:4735/measurements/new-uuid', async ({ request }) => {
        const body = await request.json() as { notes?: string };
        expect(body.notes).toContain('rew-mcp: {"run_id":"run-1","condition_id":"condition-a"');
        return new HttpResponse(null, { status: 200 });
      }),
      http.get('http://127.0.0.1:4735/measure/commands', () => HttpResponse.json(['SPL', 'Cancel'])),
      http.all('http://127.0.0.1:4735/:path*', async ({ request, params }) => {
        posts.push({ path: String(params.path), body: await request.json() });
        return new HttpResponse(null, { status: 200 });
      })
    );

    expect((await executeApiConnect({})).status).toBe('success');
    const result = await executeApiMeasureWorkflow({
      action: 'measure_atomic',
      measurement: {
        name: 'Atomic fixture',
        level_dbfs: -30,
        start_freq_hz: 20,
        end_freq_hz: 20000,
        output_channel: 'left',
        metadata: { run_id: 'run-1', condition_id: 'condition-a', variables: { position: 1 } },
      },
    });
    expect(result.status).toBe('success');
    expect(result.data?.atomic_measurement?.measurement_uuid).toBe('new-uuid');
    expect(result.data?.atomic_measurement?.restoration).toEqual({ notes: true, output_channel: true, sweep: true, level: true, blocking: true });
    expect(posts.some(post => (post.body as { channel?: string })?.channel === 'R')).toBe(true);
    expect(posts.some(post => (post.body as { value?: number })?.value === -12)).toBe(true);
  });

  it.each(['measurement rejection', 'metadata update failure', 'polling timeout'] as const)(
    'restores every changed setting after %s',
    async failure => {
      let measurementStarted = false;
      const restored: Record<string, unknown> = {};
      server.use(
        http.get('http://127.0.0.1:4735/doc.json', () => HttpResponse.json({ info: { version: 'test' }, paths: {} })),
        http.get('http://127.0.0.1:4735/application', () => new HttpResponse(null, { status: 404 })),
        http.get('http://127.0.0.1:4735/application/errors', () => HttpResponse.json([])),
        http.get('http://127.0.0.1:4735/application/warnings', () => HttpResponse.json([])),
        http.get('http://127.0.0.1:4735/application/blocking', () => HttpResponse.json(false)),
        http.get('http://127.0.0.1:4735/measurements', () => HttpResponse.json(measurementStarted ? [{ uuid: 'failed-run', title: 'Failed run' }] : [])),
        http.get('http://127.0.0.1:4735/measure/level', () => HttpResponse.json({ value: -12, unit: 'dBFS' })),
        http.get('http://127.0.0.1:4735/measure/sweep/configuration', () => HttpResponse.json({ startFrequency: 10, endFrequency: 22000, length: '256k' })),
        http.get('http://127.0.0.1:4735/measure/notes', () => HttpResponse.json('original notes')),
        http.get('http://127.0.0.1:4735/audio/java/output-channel', () => HttpResponse.json({ channel: 'R' })),
        http.get('http://127.0.0.1:4735/audio/java/output-channels', () => HttpResponse.json(['L', 'R'])),
        http.get('http://127.0.0.1:4735/audio/status', () => HttpResponse.json({ enabled: true, ready: true })),
        http.get('http://127.0.0.1:4735/audio/input-cal', () => HttpResponse.json({ calDataAllInputs: { calFilePath: '/tmp/mic.cal' } })),
        http.get('http://127.0.0.1:4735/measure/protection-options', () => HttpResponse.json({ clippingAbort: true, splLimitAbort: true })),
        http.get('http://127.0.0.1:4735/input-levels/last-levels', () => HttpResponse.json({ unit: 'dBFS', rms: [-50], peak: [-20], timeSpanSeconds: 1 })),
        http.post('http://127.0.0.1:4735/input-levels/command', () => new HttpResponse(null, { status: 200 })),
        http.get('http://127.0.0.1:4735/measure/commands', () => HttpResponse.json(['SPL', 'Cancel'])),
        http.post('http://127.0.0.1:4735/measure/command', () => {
          if (failure === 'measurement rejection') return new HttpResponse(null, { status: 500 });
          if (failure === 'metadata update failure') measurementStarted = true;
          return new HttpResponse(null, { status: failure === 'polling timeout' ? 202 : 200 });
        }),
        http.get('http://127.0.0.1:4735/measurements/process-result', () => new HttpResponse(null, { status: 202 })),
        http.put('http://127.0.0.1:4735/measurements/failed-run', () => new HttpResponse(null, { status: 500 })),
        http.post('http://127.0.0.1:4735/application/blocking', async ({ request }) => {
          restored.blocking = await request.json();
          return new HttpResponse(null, { status: 200 });
        }),
        http.post('http://127.0.0.1:4735/measure/level', async ({ request }) => {
          restored.level = await request.json();
          return new HttpResponse(null, { status: 200 });
        }),
        http.put('http://127.0.0.1:4735/measure/sweep/configuration', async ({ request }) => {
          restored.sweep = await request.json();
          return new HttpResponse(null, { status: 200 });
        }),
        http.post('http://127.0.0.1:4735/audio/java/output-channel', async ({ request }) => {
          restored.channel = await request.json();
          return new HttpResponse(null, { status: 200 });
        }),
        http.post('http://127.0.0.1:4735/measure/notes', async ({ request }) => {
          restored.notes = await request.json();
          return new HttpResponse(null, { status: 200 });
        }),
      );
      expect((await executeApiConnect({ timeout_ms: 1000 })).status).toBe('success');
      const result = await executeApiMeasureWorkflow({
        action: 'measure_atomic',
        measurement: { metadata: { run_id: 'failure-run', condition_id: failure } },
      });
      expect(result.status).toBe('error');
      expect(result.data?.atomic_measurement?.restoration).toEqual({ notes: true, output_channel: true, sweep: true, level: true, blocking: true });
      expect(restored).toMatchObject({
        blocking: false,
        level: { value: -12, unit: 'dBFS' },
        sweep: { startFrequency: 10, endFrequency: 22000, length: '256k' },
        channel: { channel: 'R' },
        notes: 'original notes',
      });
    },
    5000,
  );
});
