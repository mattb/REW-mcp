/** Tool: rew_api_process_measurements */

import { z } from 'zod';
import { getActiveApiClient } from './api-connect.js';
import { REWApiError } from '../api/rew-api-error.js';
import type { ToolResponse } from '../types/index.js';

const ScalarSchema = z.union([z.string(), z.number(), z.boolean()]);
export const ApiProcessMeasurementsInputSchema = z.object({
  action: z.enum(['list_commands', 'list_arithmetic_functions', 'execute', 'get_result']),
  measurement_uuids: z.array(z.string()).min(1).optional(),
  process_name: z.string().optional(),
  parameters: z.record(ScalarSchema).optional(),
  wait: z.boolean().default(true),
  timeout_ms: z.number().int().positive().max(120000).default(30000),
});
export type ApiProcessMeasurementsInput = z.infer<typeof ApiProcessMeasurementsInputSchema>;

export async function executeApiProcessMeasurements(input: ApiProcessMeasurementsInput): Promise<ToolResponse<unknown>> {
  try {
    const value = ApiProcessMeasurementsInputSchema.parse(input);
    const client = getActiveApiClient();
    if (!client) return { status: 'error', error_type: 'connection_error', message: 'Not connected to REW API', suggestion: 'Use rew_api_connect first' };
    if (value.action === 'list_commands') return { status: 'success', data: { action: value.action, commands: await client.getProcessCommands() } };
    if (value.action === 'list_arithmetic_functions') return { status: 'success', data: { action: value.action, functions: await client.getArithmeticFunctions() } };
    if (value.action === 'get_result') return { status: 'success', data: { action: value.action, result: await client.getProcessResult() } };
    if (!value.process_name || !value.measurement_uuids) {
      return { status: 'error', error_type: 'validation_error', message: 'process_name and measurement_uuids are required for execute' };
    }
    const before = new Set((await client.listMeasurements()).map(measurement => measurement.uuid));
    const command = await client.processMeasurements(value.measurement_uuids, value.process_name, value.parameters);
    if (!command.success) throw new Error(`Process failed with HTTP ${command.status}`);
    const result = value.wait
      ? await client.awaitCommandResult(command, { timeoutMs: value.timeout_ms })
      : command.data;
    const created_measurement_uuids = (await client.listMeasurements())
      .map(measurement => measurement.uuid)
      .filter(uuid => !before.has(uuid));
    return { status: 'success', data: { action: value.action, process_name: value.process_name, http_status: command.status, result, created_measurement_uuids } };
  } catch (error) {
    if (error instanceof z.ZodError) return { status: 'error', error_type: 'validation_error', message: error.message };
    return { status: 'error', error_type: error instanceof REWApiError ? error.code.toLowerCase() : 'internal_error', message: error instanceof Error ? error.message : 'Unknown error' };
  }
}
