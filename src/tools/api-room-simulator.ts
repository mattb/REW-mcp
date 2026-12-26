/** Tool: rew_api_room_simulator */

import { z } from 'zod';
import { REWApiError } from '../api/rew-api-error.js';
import { RoomPositionSchema, SourceConfigurationSchema } from '../api/schemas.js';
import type { ToolResponse } from '../types/index.js';
import { getActiveApiClient } from './api-connect.js';

const distance = z.number().finite();
const unit = z.string().min(1);
const coefficient = z.number().min(0).max(1);
const position = RoomPositionSchema.partial().strict();
const state = z.object({
  room_size: z.object({ unit, length: distance, width: distance, height: distance }).partial().strict(),
  room_is_sealed: z.boolean(),
  absorptions: z.object({
    front: coefficient, back: coefficient, left: coefficient, right: coefficient,
    ceiling: coefficient, floor: coefficient
  }).partial().strict(),
  head_position: position,
  mic_position_offsets: z.object({
    unit, inFront: distance, behind: distance, left: distance, right: distance, above: distance, below: distance
  }).partial().strict(),
  options: z.object({
    showAnechoicResponses: z.boolean(), timeAlignSpeakersAndSubs: z.boolean(),
    alignSubsIndividually: z.boolean(), useCrossoverFilter: z.boolean(), crossoverFrequencyHz: z.number().int(),
    subsHaveSameDelay: z.boolean(), subsDelayms: z.number().int()
  }).partial().strict(),
  sources: z.object({ sources: z.array(z.string().min(1)) }).strict()
}).partial().strict();

const statePaths = {
  room_size: 'room-size',
  room_is_sealed: 'room-is-sealed',
  absorptions: 'absorptions',
  head_position: 'head-position',
  mic_position_offsets: 'mic-posn-offsets',
  options: 'options',
  sources: 'sources'
} satisfies Record<keyof z.infer<typeof state>, string>;

export const ApiRoomSimulatorInputSchema = z.object({
  action: z.enum(['get_state', 'update_state', 'list_sources', 'get_source', 'update_source', 'get_response']),
  state: state.optional(),
  source: z.string().min(1).refine(name => name !== '.' && name !== '..').optional(),
  position: position.optional(),
  configuration: SourceConfigurationSchema.partial().strict().optional(),
  mic_position: z.string().min(1).default('Main')
});
export type ApiRoomSimulatorInput = z.input<typeof ApiRoomSimulatorInputSchema>;

export async function executeApiRoomSimulator(input: ApiRoomSimulatorInput): Promise<ToolResponse<Record<string, unknown>>> {
  const updated: string[] = [];
  try {
    const { action, state, source, position, configuration, mic_position } = ApiRoomSimulatorInputSchema.parse(input);
    const patches = action === 'update_state' ? Object.values(state ?? {}) : [position, configuration];
    if (patches.some(value => value && typeof value === 'object' && !Object.keys(value).some(key => key !== 'unit'))) {
      return { status: 'error', error_type: 'validation_error', message: 'Specify a change in each supplied section' };
    }
    const client = getActiveApiClient();
    if (!client) {
      return { status: 'error', error_type: 'connection_error', message: 'Not connected to REW API', suggestion: 'Use rew_api_connect first' };
    }

    switch (action) {
      case 'get_state': {
        const values: Record<string, unknown> = {};
        for (const [key, path] of Object.entries(statePaths)) {
          values[key] = await client.getRoomSimulatorValue(path);
        }
        return { status: 'success', data: { action, state: values } };
      }
      case 'update_state': {
        if (!state || !Object.keys(state).length) {
          return { status: 'error', error_type: 'validation_error', message: 'Specify at least one state setting' };
        }
        for (const key of Object.keys(state) as Array<keyof typeof statePaths>) {
          await client.setRoomSimulatorValue(statePaths[key], state[key]);
          updated.push(key);
        }
        return { status: 'success', data: { action, updated } };
      }
      case 'list_sources': {
        const source_names = await client.getRoomSimulatorValue('source-names');
        const sources = await client.getRoomSimulatorValue('sources');
        return { status: 'success', data: { action, source_names, sources } };
      }
      case 'get_source':
      case 'update_source': {
        if (!source) return { status: 'error', error_type: 'validation_error', message: 'Specify a source name' };
        const name = encodeURIComponent(source);
        if (action === 'get_source') {
          const currentPosition = await client.getRoomSimulatorValue(`${name}/position`);
          const currentConfig = await client.getRoomSimulatorValue(`${name}/configuration`);
          return { status: 'success', data: { action, source, position: currentPosition, configuration: currentConfig } };
        }
        if (!position && !configuration) {
          return { status: 'error', error_type: 'validation_error', message: 'Specify position or configuration' };
        }
        for (const [key, value] of Object.entries({ position, configuration })) {
          if (!value) continue;
          await client.setRoomSimulatorValue(`${name}/${key}`, value);
          updated.push(key);
        }
        return { status: 'success', data: { action, source, updated } };
      }
      case 'get_response': {
        const response = await client.getRoomSimulatorResponse(source, mic_position);
        return { status: 'success', data: { action, source, mic_position, response } };
      }
    }
  } catch (error) {
    if (error instanceof z.ZodError) return { status: 'error', error_type: 'validation_error', message: error.message };
    const message = error instanceof Error ? error.message : 'Room simulator request failed';
    return {
      status: 'error',
      error_type: error instanceof REWApiError ? error.code.toLowerCase() : 'internal_error',
      message: updated.length ? `${message}. Already updated: ${updated.join(', ')}` : message
    };
  }
}
