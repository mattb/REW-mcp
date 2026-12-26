/** Tool: rew_api_measurement_analysis */

import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { getActiveApiClient } from './api-connect.js';
import { REWApiError } from '../api/rew-api-error.js';
import type { ToolResponse } from '../types/index.js';

const IRWindowsSchema = z.object({
  leftWindowType: z.string(),
  rightWindowType: z.string(),
  leftWindowWidthms: z.number().nonnegative(),
  rightWindowWidthms: z.number().nonnegative(),
  refTimems: z.number(),
  addFDW: z.boolean(),
  fdwWidthCycles: z.number().nonnegative(),
  fdwWidthOctaves: z.number().nonnegative(),
  addMTW: z.boolean(),
  mtwTimesms: z.array(z.number())
}).partial().passthrough();

export const ApiMeasurementAnalysisInputSchema = z.object({
  action: z.enum(['group_delay', 'distortion', 'get_ir_windows', 'set_ir_windows', 'generate_rt60', 'get_rt60']),
  measurement_uuid: z.string().uuid(),
  ppo: z.number().int().positive().optional().describe('Points per octave for group delay or distortion'),
  smoothing: z.string().min(1).optional().describe('Group delay smoothing, e.g. 1/12'),
  unit: z.string().min(1).optional().describe('Distortion unit, e.g. dBr'),
  octave_fraction: z.union([z.literal(1), z.literal(3), z.literal('1/3')]).optional(),
  filter_order: z.number().int().positive().optional(),
  zero_phase_filtered: z.boolean().optional(),
  reverse_filtered: z.boolean().optional(),
  windows: IRWindowsSchema.optional().describe('Only the IR window fields to change')
});

export type ApiMeasurementAnalysisInput = z.infer<typeof ApiMeasurementAnalysisInputSchema>;

interface ApiMeasurementAnalysisResult {
  action: ApiMeasurementAnalysisInput['action'];
  measurement_uuid: string;
  result: unknown;
}

export async function executeApiMeasurementAnalysis(input: ApiMeasurementAnalysisInput): Promise<ToolResponse<ApiMeasurementAnalysisResult>> {
  try {
    const value = ApiMeasurementAnalysisInputSchema.parse(input);
    const { action, measurement_uuid, windows } = value;
    const client = getActiveApiClient();
    if (!client) {
      return { status: 'error', error_type: 'connection_error', message: 'Not connected to REW API. Use rew_api_connect first.' };
    }
    let result: unknown;
    switch (action) {
      case 'group_delay':
        result = await client.getGroupDelay(measurement_uuid, value);
        break;
      case 'distortion':
        result = await client.getDistortionTable(measurement_uuid, value);
        break;
      case 'get_ir_windows':
      case 'set_ir_windows': {
        if (action === 'set_ir_windows') {
          if (!windows || !Object.keys(windows).length) {
            return { status: 'error', error_type: 'validation_error', message: 'Specify at least one window field.' };
          }
          await client.updateIRWindows(measurement_uuid, windows);
        }
        const readback = IRWindowsSchema.safeParse(await client.getIRWindows(measurement_uuid));
        if (!readback.success || !Object.keys(readback.data).some(key => key in IRWindowsSchema.shape)) {
          throw new REWApiError('Invalid IR windows', 'INVALID_RESPONSE', 200);
        }
        if (action === 'set_ir_windows' && windows) {
          const mismatch = Object.keys(windows).find(key => !isDeepStrictEqual(windows[key], readback.data[key]));
          if (mismatch) throw new REWApiError(`REW did not confirm ${mismatch}. Check IR windows.`, 'INVALID_RESPONSE', 200);
        }
        result = readback.data;
        break;
      }
      case 'generate_rt60':
      case 'get_rt60': {
        const octaveFrac = value.octave_fraction === 1 ? 1 : 3;
        if (action === 'generate_rt60') {
          await client.generateRT60(measurement_uuid, {
            octaveFrac: String(octaveFrac),
            filterOrder: String(value.filter_order ?? 6),
            zeroPhaseFiltered: String(value.zero_phase_filtered ?? true),
            reverseFiltered: String(value.reverse_filtered ?? false)
          });
        }
        const bands = await client.getRT60(measurement_uuid, { octaveFrac });
        if (!bands.frequencies_hz.some(f => f > 0)) {
          throw new REWApiError('No RT60 bands available', 'INVALID_RESPONSE', 200);
        }
        result = bands;
        break;
      }
    }
    return { status: 'success', data: { action, measurement_uuid, result } };
  } catch (error) {
    if (error instanceof z.ZodError) {
      return { status: 'error', error_type: 'validation_error', message: error.message };
    }
    return {
      status: 'error',
      error_type: error instanceof REWApiError ? error.code.toLowerCase() : 'internal_error',
      message: error instanceof Error ? error.message : 'Unknown error'
    };
  }
}
