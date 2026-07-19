/** Tool: rew_api_measurement_analysis */

import { z } from 'zod';
import { getActiveApiClient } from './api-connect.js';
import { REWApiError } from '../api/rew-api-error.js';
import type { ToolResponse } from '../types/index.js';

export const IRWindowsSchema = z.object({
  leftWindowType: z.string().optional(),
  rightWindowType: z.string().optional(),
  leftWindowWidthms: z.number().nonnegative().optional(),
  rightWindowWidthms: z.number().nonnegative().optional(),
  refTimems: z.number().optional(),
  addFDW: z.boolean().optional(),
  fdwWidthCycles: z.number().positive().optional(),
  fdwWidthOctaves: z.number().positive().optional(),
}).passthrough();

export const ApiMeasurementAnalysisInputSchema = z.object({
  action: z.enum(['group_delay', 'distortion', 'get_ir_windows', 'set_ir_windows', 'generate_rt60', 'get_rt60']),
  measurement_uuid: z.string(),
  ppo: z.number().int().positive().optional(),
  smoothing: z.string().optional(),
  unit: z.string().optional(),
  octave_fraction: z.union([z.literal(1), z.literal(3), z.literal('1/3')]).optional(),
  filter_order: z.number().int().positive().optional(),
  zero_phase_filtered: z.boolean().optional(),
  reverse_filtered: z.boolean().optional(),
  windows: IRWindowsSchema.optional(),
});
export type ApiMeasurementAnalysisInput = z.infer<typeof ApiMeasurementAnalysisInputSchema>;

export async function executeApiMeasurementAnalysis(input: ApiMeasurementAnalysisInput): Promise<ToolResponse<unknown>> {
  try {
    const value = ApiMeasurementAnalysisInputSchema.parse(input);
    const client = getActiveApiClient();
    if (!client) return { status: 'error', error_type: 'connection_error', message: 'Not connected to REW API', suggestion: 'Use rew_api_connect first' };
    let result: unknown;
    switch (value.action) {
      case 'group_delay': result = await client.getGroupDelay(value.measurement_uuid, { ppo: value.ppo, smoothing: value.smoothing }); break;
      case 'distortion': result = await client.getDistortionTable(value.measurement_uuid, { ppo: value.ppo, unit: value.unit }); break;
      case 'get_ir_windows': result = await client.getIRWindows(value.measurement_uuid); break;
      case 'set_ir_windows':
        if (!value.windows) return { status: 'error', error_type: 'validation_error', message: 'windows is required for set_ir_windows' };
        result = { success: await client.setIRWindows(value.measurement_uuid, value.windows) }; break;
      case 'generate_rt60': {
        const command = await client.executeMeasurementCommand(value.measurement_uuid, 'Generate RT60', {
          octaveFrac: value.octave_fraction ?? 3,
          filterOrder: value.filter_order ?? 6,
          zeroPhaseFiltered: value.zero_phase_filtered ?? true,
          reverseFiltered: value.reverse_filtered ?? false,
        });
        result = { command, process_result: await client.awaitCommandResult(command) };
        break;
      }
      case 'get_rt60': result = await client.getRT60(value.measurement_uuid, { octaveFrac: value.octave_fraction }); break;
    }
    return { status: 'success', data: { action: value.action, measurement_uuid: value.measurement_uuid, result } };
  } catch (error) {
    if (error instanceof z.ZodError) return { status: 'error', error_type: 'validation_error', message: error.message };
    return { status: 'error', error_type: error instanceof REWApiError ? error.code.toLowerCase() : 'internal_error', message: error instanceof Error ? error.message : 'Unknown error' };
  }
}
