import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { executeApiConnect } from './api-connect.js';
import { executeApiRoomSimulator } from './api-room-simulator.js';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe('rew_api_room_simulator', () => {
  it('updates only explicitly supplied state fields', async () => {
    const paths: string[] = [];
    server.use(
      http.get('http://127.0.0.1:4735/doc.json', () => HttpResponse.json({ info: { version: 'test' } })),
      http.get('http://127.0.0.1:4735/application', () => HttpResponse.json({ proFeatures: true })),
      http.get('http://127.0.0.1:4735/application/blocking', () => HttpResponse.json(false)),
      http.get('http://127.0.0.1:4735/measurements', () => HttpResponse.json([])),
      http.post('http://127.0.0.1:4735/roomsim/:setting', ({ params }) => {
        paths.push(String(params.setting));
        return new HttpResponse(null, { status: 200 });
      })
    );
    await executeApiConnect({});
    const result = await executeApiRoomSimulator({ action: 'update_state', state: { room_is_sealed: true }, mic_position: 'Main' });
    expect(result.status).toBe('success');
    expect(paths).toEqual(['room-is-sealed']);
  });
});
