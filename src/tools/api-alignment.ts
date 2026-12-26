/** Tool: rew_api_alignment */
import { z } from 'zod';
import { getActiveApiClient } from './api-connect.js';
import type { REWApiClient } from '../api/rew-client.js';
import { REWApiError } from '../api/rew-api-error.js';
import type { ToolResponse } from '../types/index.js';

const configuration = z.object({
  mode: z.string().min(1).optional(),
  frequency_hz: z.number().finite().positive().optional().describe('Frequency for the align action only'),
  measurement_a_uuid: z.string().min(1).optional(),
  measurement_b_uuid: z.string().min(1).optional(),
  gain_a_db: z.number().finite().optional(),
  gain_b_db: z.number().finite().optional(),
  delay_b_ms: z.number().finite().optional(),
  invert_a: z.boolean().optional(),
  invert_b: z.boolean().optional(),
  max_positive_delay_ms: z.number().finite().optional(),
  max_negative_delay_ms: z.number().finite().optional()
}).strict();

export const ApiAlignmentInputSchema = z.object({
  action: z.enum(['status', 'list_options', 'configure', 'align', 'get_result']),
  configuration: configuration.optional(),
  command: z.string().min(1).optional()
});
export type ApiAlignmentInput = z.infer<typeof ApiAlignmentInputSchema>;

const settings = {
  mode: 'mode', measurement_a_uuid: 'index-a', measurement_b_uuid: 'index-b',
  gain_a_db: 'gain-a', gain_b_db: 'gain-b', delay_b_ms: 'delay-b',
  invert_a: 'invert-a', invert_b: 'invert-b',
  max_positive_delay_ms: 'max-positive-delay', max_negative_delay_ms: 'max-negative-delay'
} as const;

async function configure(
  client: REWApiClient, values: z.infer<typeof configuration>
): Promise<Record<string, string | number | boolean>> {
  const measurements = values.measurement_a_uuid || values.measurement_b_uuid
    ? await client.listMeasurements() : [];
  const applied: Record<string, string | number | boolean> = {};
  for (const key of Object.keys(settings) as Array<keyof typeof settings>) {
    const value = values[key];
    if (value === undefined) continue;
    if (key === 'measurement_a_uuid' || key === 'measurement_b_uuid') {
      const index = measurements.find(item => item.uuid === value)?.index;
      if (!index || !Number.isInteger(index) || index < 1) throw new Error(`Missing measurement index for ${value}`);
      applied[settings[key]] = index;
    } else {
      applied[settings[key]] = value;
    }
  }
  for (const [name, value] of Object.entries(applied)) await client.setAlignmentValue(name, value);
  for (const channel of ['a', 'b'] as const) {
    const uuid = values[`measurement_${channel}_uuid`];
    const path = `uuid-${channel}`;
    if (uuid && client.supportsPath(`/alignment-tool/${path}`) && await client.getAlignmentValue(path) !== uuid) {
      throw new Error('REW selection changed. Check measurement order and retry.');
    }
  }
  return applied;
}

export async function executeApiAlignment(input: ApiAlignmentInput): Promise<ToolResponse<Record<string, unknown>>> {
  try {
    const { action, configuration: values = {}, command = 'Align phase slopes' } = ApiAlignmentInputSchema.parse(input);
    const client = getActiveApiClient();
    if (!client) return { status: 'error', error_type: 'connection_error', message: 'Connect with rew_api_connect first.' };
    if (action === 'list_options') {
      const commands = await client.getAlignmentCommands();
      const modes = await client.getAlignmentValue('modes');
      return { status: 'success', data: { action, commands, modes } };
    }
    if (action === 'status') {
      const names = [...Object.values(settings), 'frequency'];
      const entries = await Promise.all(names.map(async name => [name, await client.getAlignmentValue(name)]));
      return { status: 'success', data: { action, configuration: Object.fromEntries(entries) } };
    }
    if (action === 'configure') {
      if (values.frequency_hz !== undefined) {
        return { status: 'error', error_type: 'validation_error', message: 'Pass frequency_hz with align.' };
      }
      return { status: 'success', data: { action, applied: await configure(client, values) } };
    }

    let applied;
    let processResult;
    if (action === 'align') {
      if (!(await client.getAlignmentCommands()).includes(command)) {
        return { status: 'error', error_type: 'validation_error', message: 'Choose a command from list_options.' };
      }
      applied = await configure(client, values);
      processResult = await client.executeAlignmentCommand({ command, frequency: values.frequency_hz });
    } else {
      processResult = await client.getAlignmentResult();
    }
    const delay = await client.getAlignmentValue('delay-b');
    if (!Number.isFinite(delay)) throw new Error('Invalid REW alignment delay.');
    const response = await client.getAlignmentFrequencyResponse();
    const [a, b] = await Promise.all([
      client.getAlignmentFilteredImpulseResponse('a'), client.getAlignmentFilteredImpulseResponse('b')
    ]);
    return { status: 'success', data: {
      action, applied, delay_b_ms: delay, aligned_frequency_response: response,
      process_result: processResult, filtered_impulse_responses: { a, b }
    } };
  } catch (error) {
    if (error instanceof z.ZodError) return { status: 'error', error_type: 'validation_error', message: error.message };
    return { status: 'error', error_type: error instanceof REWApiError ? error.code.toLowerCase() : 'internal_error',
      message: error instanceof Error ? error.message : 'Unknown alignment error',
      suggestion: input.action === 'align' || input.action === 'configure'
        ? 'Settings may have changed. Check status before retrying.' : undefined };
  }
}
