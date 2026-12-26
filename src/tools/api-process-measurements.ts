/** Tool: rew_api_process_measurements */

import { z } from 'zod';
import { REWApiError } from '../api/rew-api-error.js';
import type { ToolResponse } from '../types/index.js';
import { getActiveApiClient } from './api-connect.js';

export const ApiProcessMeasurementsInputSchema = z.object({
  action: z.enum(['list_commands', 'list_arithmetic_functions', 'execute', 'get_result']),
  measurement_uuids: z.array(z.string().uuid()).min(1).optional()
    .describe('Ordered REW measurement UUIDs for execute'),
  process_name: z.string().trim().min(1).optional().describe('Exact command from list_commands'),
  parameters: z.record(z.string().min(1), z.union([z.string(), z.number().finite(), z.boolean()])).optional()
    .describe('Named process parameters, e.g. {"function":"A + B"} for Arithmetic')
});

type Input = z.infer<typeof ApiProcessMeasurementsInputSchema>;
const ProcessResultSchema = z.object({
  processName: z.string(),
  message: z.string(),
  results: z.record(z.unknown()).optional()
}).passthrough();

// A blocking POST returns its own ProcessResult as JSON inside APIResponse.message.
// The global process-result endpoint can still contain the previous operation.
function completedResult(data: unknown, command: string): z.infer<typeof ProcessResultSchema> {
  const envelope = z.object({ message: z.string() }).safeParse(data);
  let body = data;
  if (envelope.success && envelope.data.message.trimStart().startsWith('{')) {
    try {
      body = JSON.parse(envelope.data.message);
    } catch {
      throw new REWApiError('Malformed REW process result', 'INVALID_RESPONSE', 200);
    }
  }
  const parsed = ProcessResultSchema.safeParse(body);
  if (!parsed.success || parsed.data.processName.replace(/ ID \d+$/, '') !== command ||
      !/^Completed\b/i.test(parsed.data.message)) {
    throw new REWApiError(`Unconfirmed ${command} result: ${parsed.success ? parsed.data.message : 'check REW before retrying'}`,
      'INVALID_RESPONSE', 200);
  }
  return parsed.data;
}

export async function executeApiProcessMeasurements(
  input: Input, signal?: AbortSignal
): Promise<ToolResponse<Record<string, unknown>>> {
  try {
    const { action, measurement_uuids, process_name, parameters } = ApiProcessMeasurementsInputSchema.parse(input);
    const client = getActiveApiClient();
    if (!client) {
      return { status: 'error', error_type: 'connection_error', message: 'Use rew_api_connect first.' };
    }
    switch (action) {
      case 'list_commands':
        return { status: 'success', data: { action, commands: await client.getProcessCommands() } };
      case 'list_arithmetic_functions':
        return { status: 'success', data: { action, functions: await client.getArithmeticFunctions() } };
      case 'get_result': {
        const parsed = ProcessResultSchema.safeParse(await client.getProcessResult());
        if (!parsed.success) throw new REWApiError('Invalid global process result', 'INVALID_RESPONSE', 200);
        return { status: 'success', data: { action, scope: 'global', result: parsed.data } };
      }
      case 'execute': {
        if (!measurement_uuids || !process_name) {
          return { status: 'error', error_type: 'validation_error', message: 'Specify process_name and measurement_uuids.' };
        }
        const before = new Set((await client.listMeasurements()).map(m => m.uuid));
        if (measurement_uuids.some(id => !before.has(id))) {
          return { status: 'error', error_type: 'validation_error', message: 'Unknown REW measurement UUID.' };
        }
        signal?.throwIfAborted();
        const previous = ProcessResultSchema.safeParse(await client.getProcessResult());
        const response = await client.withBlockingMode(() =>
          client.processMeasurements(measurement_uuids, process_name, parameters, signal));
        if (!response.success) {
          return { status: 'error', error_type: 'pending', message: 'REW accepted the process. Check REW before retrying.' };
        }
        const result = completedResult(response.data, process_name);
        if (previous.success && previous.data.processName === result.processName && / ID \d+$/.test(result.processName)) {
          throw new REWApiError('REW returned the previous process ID. Check REW before retrying.', 'INVALID_RESPONSE', 200);
        }
        const ids = new Set<string>();
        for (const entry of Object.values(result.results ?? {})) {
          const parsed = z.object({ UUID: z.string().uuid() }).safeParse(entry);
          if (parsed.success) ids.add(parsed.data.UUID);
        }
        const created = [...ids].filter(id => !before.has(id));
        const modified = [...ids].filter(id => before.has(id));
        const after = new Set((await client.listMeasurements()).map(m => m.uuid));
        if ((process_name === 'Arithmetic' && created.length !== 1) ||
            modified.some(id => !measurement_uuids.includes(id)) || [...ids].some(id => !after.has(id))) {
          throw new REWApiError('Could not verify the process result UUIDs. Check REW before retrying.', 'INVALID_RESPONSE', 200);
        }
        return { status: 'success', data: {
          action, process_name, result,
          created_measurement_uuids: created,
          modified_measurement_uuids: modified
        } };
      }
    }
  } catch (error) {
    const error_type = signal?.aborted ? 'cancelled' : error instanceof z.ZodError ? 'validation_error'
      : error instanceof REWApiError ? error.code.toLowerCase() : 'internal_error';
    return { status: 'error', error_type, message: error instanceof Error ? error.message : 'Processing failed' };
  }
}
