/** Tool: rew_api_room_simulator */

import { z } from 'zod';
import { getActiveApiClient } from './api-connect.js';
import { REWApiError } from '../api/rew-api-error.js';
import type { ToolResponse } from '../types/index.js';

const RoomStateSchema = z.object({
  room_size: z.unknown().optional(),
  room_is_sealed: z.boolean().optional(),
  absorptions: z.unknown().optional(),
  mic_position_offsets: z.unknown().optional(),
  options: z.unknown().optional(),
}).strict();

export const ApiRoomSimulatorInputSchema = z.object({
  action: z.enum(['get_state', 'update_state', 'list_sources', 'get_source', 'update_source', 'get_response']),
  state: RoomStateSchema.optional(),
  source: z.string().optional(),
  position: z.unknown().optional(),
  configuration: z.unknown().optional(),
  mic_position: z.string().default('Main'),
});
export type ApiRoomSimulatorInput = z.infer<typeof ApiRoomSimulatorInputSchema>;

const statePaths = {
  room_size: 'room-size',
  room_is_sealed: 'room-is-sealed',
  absorptions: 'absorptions',
  mic_position_offsets: 'mic-posn-offsets',
  options: 'options',
} as const;

export async function executeApiRoomSimulator(input: ApiRoomSimulatorInput): Promise<ToolResponse<unknown>> {
  try {
    const value = ApiRoomSimulatorInputSchema.parse(input);
    const client = getActiveApiClient();
    if (!client) return { status: 'error', error_type: 'connection_error', message: 'Not connected to REW API', suggestion: 'Use rew_api_connect first' };
    if (value.action === 'get_state') {
      const keys = Object.keys(statePaths) as Array<keyof typeof statePaths>;
      const values = await Promise.all(keys.map(key => client.getRoomSimulatorValue(statePaths[key])));
      return { status: 'success', data: { action: value.action, state: Object.fromEntries(keys.map((key, index) => [key, values[index]])) } };
    }
    if (value.action === 'update_state') {
      if (!value.state) return { status: 'error', error_type: 'validation_error', message: 'state is required for update_state' };
      const entries = Object.entries(value.state) as Array<[keyof typeof statePaths, unknown]>;
      for (const [key, setting] of entries) {
        const partial = key !== 'room_is_sealed';
        if (!await client.setRoomSimulatorValue(statePaths[key], setting, partial)) throw new Error(`Failed to update room simulator ${key}`);
      }
      return { status: 'success', data: { action: value.action, updated: Object.keys(value.state) } };
    }
    if (value.action === 'list_sources') {
      const [source_names, sources] = await Promise.all([client.getRoomSimulatorValue('source-names'), client.getRoomSimulatorValue('sources')]);
      return { status: 'success', data: { action: value.action, source_names, sources } };
    }
    if (value.action === 'get_source') {
      if (!value.source) return { status: 'error', error_type: 'validation_error', message: 'source is required for get_source' };
      const source = encodeURIComponent(value.source);
      const [position, configuration] = await Promise.all([client.getRoomSimulatorValue(`${source}/position`), client.getRoomSimulatorValue(`${source}/configuration`)]);
      return { status: 'success', data: { action: value.action, source: value.source, position, configuration } };
    }
    if (value.action === 'update_source') {
      if (!value.source || (value.position === undefined && value.configuration === undefined)) return { status: 'error', error_type: 'validation_error', message: 'source and position and/or configuration are required for update_source' };
      const source = encodeURIComponent(value.source);
      if (value.position !== undefined && !await client.setRoomSimulatorValue(`${source}/position`, value.position, true)) throw new Error('Failed to update source position');
      if (value.configuration !== undefined && !await client.setRoomSimulatorValue(`${source}/configuration`, value.configuration, true)) throw new Error('Failed to update source configuration');
      return { status: 'success', data: { action: value.action, source: value.source } };
    }
    return { status: 'success', data: { action: value.action, source: value.source, mic_position: value.mic_position, response: await client.getRoomSimulatorResponse(value.source, value.mic_position) } };
  } catch (error) {
    if (error instanceof z.ZodError) return { status: 'error', error_type: 'validation_error', message: error.message };
    return { status: 'error', error_type: error instanceof REWApiError ? error.code.toLowerCase() : 'internal_error', message: error instanceof Error ? error.message : 'Unknown error' };
  }
}
