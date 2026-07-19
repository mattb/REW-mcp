/** Tool: rew_api_alignment */

import { z } from 'zod';
import { getActiveApiClient } from './api-connect.js';
import { REWApiError } from '../api/rew-api-error.js';
import type { ToolResponse } from '../types/index.js';

const AlignmentValuesSchema = z.object({
  mode: z.string().optional(),
  frequency_hz: z.number().positive().optional(),
  measurement_a_uuid: z.string().optional(),
  measurement_b_uuid: z.string().optional(),
  gain_a_db: z.number().optional(),
  gain_b_db: z.number().optional(),
  delay_b_ms: z.number().optional(),
  invert_a: z.boolean().optional(),
  invert_b: z.boolean().optional(),
  max_positive_delay_ms: z.number().optional(),
  max_negative_delay_ms: z.number().optional(),
});

export const ApiAlignmentInputSchema = z.object({
  action: z.enum(['status', 'list_options', 'configure', 'align', 'get_result']),
  configuration: AlignmentValuesSchema.optional(),
  command: z.string().optional(),
});
export type ApiAlignmentInput = z.infer<typeof ApiAlignmentInputSchema>;

async function applyConfiguration(
  configuration: z.infer<typeof AlignmentValuesSchema>
): Promise<Record<string, unknown>> {
  const client = getActiveApiClient()!;
  const applied: Record<string, unknown> = {};
  const measurements = await client.listMeasurements();
  const resolveIndex = (uuid: string): number => {
    const index = measurements.findIndex(measurement => measurement.uuid === uuid);
    if (index < 0) throw new Error(`Measurement UUID not found: ${uuid}`);
    return index + 1;
  };
  const values: Array<[string, unknown]> = [
    ['mode', configuration.mode],
    ['index-a', configuration.measurement_a_uuid ? resolveIndex(configuration.measurement_a_uuid) : undefined],
    ['index-b', configuration.measurement_b_uuid ? resolveIndex(configuration.measurement_b_uuid) : undefined],
    ['gain-a', configuration.gain_a_db],
    ['gain-b', configuration.gain_b_db],
    ['delay-b', configuration.delay_b_ms],
    ['invert-a', configuration.invert_a],
    ['invert-b', configuration.invert_b],
    ['max-positive-delay', configuration.max_positive_delay_ms],
    ['max-negative-delay', configuration.max_negative_delay_ms],
  ];
  for (const [name, value] of values) {
    if (value === undefined) continue;
    if (!await client.setAlignmentValue(name, value)) throw new Error(`Failed to set alignment ${name}`);
    applied[name] = value;
  }
  return applied;
}

export async function executeApiAlignment(input: ApiAlignmentInput): Promise<ToolResponse<unknown>> {
  try {
    const validated = ApiAlignmentInputSchema.parse(input);
    const client = getActiveApiClient();
    if (!client) return { status: 'error', error_type: 'connection_error', message: 'Not connected to REW API', suggestion: 'Use rew_api_connect first' };

    if (validated.action === 'list_options') {
      const [commands, modes] = await Promise.all([client.getAlignmentCommands(), client.getAlignmentModes()]);
      return { status: 'success', data: { action: validated.action, commands, modes } };
    }
    if (validated.action === 'configure') {
      const applied = await applyConfiguration(validated.configuration ?? {});
      return { status: 'success', data: { action: validated.action, applied } };
    }
    if (validated.action === 'status') {
      const names = ['mode', 'frequency', 'index-a', 'index-b', 'gain-a', 'gain-b', 'delay-b', 'invert-a', 'invert-b', 'max-positive-delay', 'max-negative-delay'];
      const values = await Promise.all(names.map(name => client.getAlignmentValue(name)));
      return { status: 'success', data: { action: validated.action, configuration: Object.fromEntries(names.map((name, index) => [name, values[index]])) } };
    }
    if (validated.action === 'align') {
      const applied = await applyConfiguration(validated.configuration ?? {});
      const commands = await client.getAlignmentCommands();
      const command = validated.command ?? commands.find(value => /align/i.test(value));
      if (!command) return { status: 'error', error_type: 'validation_error', message: 'No alignment command was supplied or advertised by REW', suggestion: 'Use list_options and pass one of the returned commands' };
      const commandResult = await client.executeAlignmentCommand(command, {
        frequencyHz: validated.configuration?.frequency_hz,
      });
      if (!commandResult.success) throw new Error(`Alignment command failed with HTTP ${commandResult.status}`);
      const result = await client.waitForAlignmentResult();
      const [delayB, response, filteredA, filteredB] = await Promise.all([
        client.getAlignmentValue('delay-b'),
        client.getAlignmentFrequencyResponse(),
        client.getAlignmentFilteredImpulseResponse('a').catch(() => undefined),
        client.getAlignmentFilteredImpulseResponse('b').catch(() => undefined),
      ]);
      return { status: 'success', data: { action: validated.action, command, applied, delay_b_ms: delayB, aligned_frequency_response: response, process_result: result, filtered_impulse_responses: { a: filteredA, b: filteredB } } };
    }
    const [delayB, response, result, filteredA, filteredB] = await Promise.all([
      client.getAlignmentValue('delay-b'),
      client.getAlignmentFrequencyResponse(),
      client.getAlignmentResult(),
      client.getAlignmentFilteredImpulseResponse('a').catch(() => undefined),
      client.getAlignmentFilteredImpulseResponse('b').catch(() => undefined),
    ]);
    return { status: 'success', data: { action: validated.action, delay_b_ms: delayB, aligned_frequency_response: response, process_result: result, filtered_impulse_responses: { a: filteredA, b: filteredB } } };
  } catch (error) {
    if (error instanceof z.ZodError) return { status: 'error', error_type: 'validation_error', message: error.message };
    return { status: 'error', error_type: error instanceof REWApiError ? error.code.toLowerCase() : 'internal_error', message: error instanceof Error ? error.message : 'Unknown error' };
  }
}
