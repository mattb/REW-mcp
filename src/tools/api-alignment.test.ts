import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { executeApiConnect } from './api-connect.js';
import { executeApiAlignment } from './api-alignment.js';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe('rew_api_alignment', () => {
  it('resolves stable UUIDs to current one-based indices', async () => {
    const selected: Record<string, unknown> = {};
    server.use(
      http.get('http://127.0.0.1:4735/doc.json', () => HttpResponse.json({ info: { version: 'test' } })),
      http.get('http://127.0.0.1:4735/application', () => HttpResponse.json({ proFeatures: true })),
      http.get('http://127.0.0.1:4735/application/blocking', () => HttpResponse.json(false)),
      http.get('http://127.0.0.1:4735/measurements', () => HttpResponse.json([
        { uuid: 'b', title: 'B' },
        { uuid: 'a', title: 'A' },
      ])),
      http.post('http://127.0.0.1:4735/alignment-tool/:setting', async ({ request, params }) => {
        selected[String(params.setting)] = await request.json();
        return new HttpResponse(null, { status: 200 });
      })
    );
    await executeApiConnect({});
    const result = await executeApiAlignment({ action: 'configure', configuration: { measurement_a_uuid: 'a', measurement_b_uuid: 'b' } });
    expect(result.status).toBe('success');
    expect(selected).toMatchObject({ 'index-a': 2, 'index-b': 1 });
  });
});
