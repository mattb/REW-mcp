import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { getActiveApiClient } from '../tools/api-connect.js';
import { registerTools } from '../tools/index.js';
import { readLevel, withSettings } from '../tools/measurement-run.js';

const enabled = process.env.npm_lifecycle_event === 'test:live' && !process.env.CI &&
  process.env.REW_LIVE_TEST === '1' && process.env.REW_ALLOW_AUDIO === '1';
const port = Number(process.env.REW_PORT ?? 4735);
const base = `http://127.0.0.1:${port}`;

function checkDevice(name: string, pattern?: string): void {
  if (!pattern?.trim() || !name.trim() || /default/i.test(name) || !new RegExp(pattern, 'i').test(name)) {
    throw new Error('Select explicit Java devices matching REW_LIVE_INPUT_PATTERN and REW_LIVE_OUTPUT_PATTERN.');
  }
}

function points(values: number[]): number {
  expect(values.length).toBeGreaterThan(0);
  expect(values.every(Number.isFinite)).toBe(true);
  return values.length;
}

it.skipIf(!enabled)('verifies two microphone sweeps and restores REW', async () => {
  const [transport, peer] = InMemoryTransport.createLinkedPair();
  const server = new Server({ name: 'rew-mcp', version: 'test' }, { capabilities: { tools: {} } });
  const shutdown = registerTools(server);
  const mcp = new Client({ name: 'live', version: 'test' });
  const created = new Set<string>();
  const checks: Record<string, unknown> = {};
  const restored: Record<string, boolean> = {};
  const endpoints: Record<string, number> = {};
  const report = {
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    run_id: randomUUID(), checks, restored, endpoints, passed: false
  };
  const directory = process.env.REW_LIVE_RAW_DIR && join(process.env.REW_LIVE_RAW_DIR, report.run_id);
  if (directory) mkdirSync(directory, { recursive: true, mode: 0o700 });
  let sequence = 0;
  let recordingError: unknown;

  async function call(tool: string, args: Record<string, unknown> = {}) {
    const reply = await mcp.callTool({ name: 'rew_api_' + tool, arguments: args }, undefined, { timeout: 120000 });
    const [{ text }] = z.array(z.object({ text: z.string() })).nonempty().parse(reply.content);
    if (reply.isError) throw new Error(`${tool} failed: ${text}`);
    return JSON.parse(text);
  }

  async function read(path: string) {
    const response = await fetch(base + path, { signal: AbortSignal.timeout(10000) });
    expect(response.ok, path).toBe(true);
    return response.json();
  }

  try {
    const doc = await read('/doc.json');
    checks.api_version = doc.info.version;
    for (const path of ['/measure/notes', '/measure/level', '/measure/sweep/configuration',
      '/measure/protection-options', '/application/blocking', '/audio/java/output-channel',
      '/measurements/selected-uuid', '/roomsim/room-is-sealed']) {
      expect(doc.paths[path]?.post, path).toBeDefined();
    }
    expect(doc.paths['/measurements/{id}']?.delete).toBeDefined();
    // Check every actual method, including cleanup. Never prevent rollback for a missing spec entry.
    const request = globalThis.fetch;
    const undocumented = new Set<string>();
    vi.stubGlobal('fetch', async (url: string, options?: RequestInit) => {
      const path = new URL(url).pathname.replace(/^\/measurements\/[0-9a-f-]{36}(?=\/|$)/i, '/measurements/{id}');
      const method = options?.method ?? 'GET';
      const key = method + ' ' + path;
      if (path !== '/doc.json' && !doc.paths[path]?.[method.toLowerCase()]) undocumented.add(key);
      const response = await request(url, options);
      endpoints[key] = response.status;
      if (directory && new URL(url).origin === base) {
        try {
          const file = String(++sequence).padStart(4, '0') + '-' + path.split('/').pop()!.replace(/[^\w-]/g, '_');
          const raw = Buffer.from(await response.clone().arrayBuffer());
          writeFileSync(join(directory, file + '.body'), raw, { mode: 0o600 });
          writeFileSync(join(directory, file + '.json'), JSON.stringify({
            method, url, status: response.status, headers: Object.fromEntries(response.headers), bytes: raw.length
          }), { mode: 0o600 });
        } catch (error) {
          // Keep returning responses so cleanup can complete even on a full disk.
          recordingError ??= error;
        }
      }
      return response;
    });

    await server.connect(peer);
    await mcp.connect(transport);
    const tools = (await mcp.listTools()).tools.map(tool => tool.name);
    for (const name of ['measurement_analysis', 'alignment', 'process_measurements', 'room_simulator']) {
      expect(tools).toContain('rew_api_' + name);
    }
    const connection = await call('connect', { port, timeout_ms: 60000 });
    checks.rew_version = z.string().min(1).parse(connection.rew_version);
    const client = getActiveApiClient()!;
    const ids = async () => (await client.listMeasurements()).map(m => m.uuid);
    const initial = await ids();
    expect(await read('/measurements/max-measurements')).toBeGreaterThanOrEqual(initial.length + 4);
    const selected = await client.getSelectedMeasurement();
    if (initial.length) expect(initial).toContain(selected);
    const alignment = async () => (await call('alignment', { action: 'status' })).configuration;
    const originalAlignment = await alignment();
    const room = async () => (await call('room_simulator', { action: 'get_state' })).state;
    const originalRoom = await room();

    const settings = async () => ({
      blocking: await client.getBlockingMode(), level: await client.getMeasureLevel(),
      sweep: await client.getSweepConfig(), notes: await client.getMeasureNotes(),
      timing: await client.getTimingReference(), output: await client.getJavaOutputChannel(),
      inputDevice: await client.getJavaInputDevice(), outputDevice: await client.getJavaOutputDevice(),
      calibration: await client.getInputCalibration(), rate: await client.getSampleRate(),
      protection: await client.getMeasureProtectionOptions()
    });
    const before = await settings();
    checkDevice(before.inputDevice, process.env.REW_LIVE_INPUT_PATTERN);
    checkDevice(before.outputDevice, process.env.REW_LIVE_OUTPUT_PATTERN);
    const level = Math.min(-30, readLevel(before.level));
    const protection = z.object({
      clippingAbort: z.boolean(), splLimitAbort: z.boolean(), dBSPLLimit: z.number().positive()
    }).passthrough().parse(before.protection);
    const guarded = { ...protection, clippingAbort: true, splLimitAbort: true,
      dBSPLLimit: Math.min(85, protection.dBSPLLimit) };

    async function preflight(): Promise<void> {
      expect((await client.getAudioStatus()).ready).toBe(true);
      expect(await client.getAudioDriver()).toMatch(/^java$/i);
      checkDevice(await client.getJavaInputDevice(), process.env.REW_LIVE_INPUT_PATTERN);
      checkDevice(await client.getJavaOutputDevice(), process.env.REW_LIVE_OUTPUT_PATTERN);
      expect((await read('/generator/status')).playing).toBe(false);
      expect(await read('/measure/measurement-mode')).toBe('Single');
      expect(await read('/measure/sweep/repetitions')).toBe(1);
      expect(await read('/measure/playback-mode')).toBe('From REW');
      expect(before.rate).toBeGreaterThanOrEqual(40000);
      const cal = await client.getInputCalibration();
      expect(cal?.enabled).not.toBe(false);
      expect(cal?.separateCalFileForEachInput).toBe(false);
      expect(Boolean(cal?.calDataAllInputs?.calFilePath?.trim())).toBe(true);
      const sensitivity = z.number().finite().negative().parse(cal?.calDataAllInputs?.dBFSAt94dBSPL);
      expect(await client.getMeasureProtectionOptions()).toEqual(guarded);
      try {
        expect(await client.startInputLevelMonitoring()).toBe(true);
        await delay(1000);
        const levels = await client.getInputLevels();
        if (!levels || levels.unit !== 'dBFS') throw new Error('Need live dBFS input readings.');
        expect(points(levels.rms_levels)).toBe(points(levels.peak_levels));
        expect(levels.time_span_seconds).toBeGreaterThan(0);
        expect(Math.max(...levels.rms_levels)).toBeGreaterThan(-120);
        const peak = Math.max(...levels.peak_levels);
        const spl = 94 + Math.max(...levels.rms_levels) - sensitivity;
        expect(peak).toBeLessThan(-3);
        expect(spl).toBeLessThan(guarded.dBSPLLimit);
        checks.audio = { input_verified: true, output_verified: true, calibrated: true, sample_rate: before.rate,
          level_dbfs: level, ambient_peak_dbfs: peak, estimated_ambient_spl: spl, limit_db: guarded.dBSPLLimit };
      } finally {
        expect(await client.stopInputLevelMonitoring()).toBe(true);
      }
    }

    async function claim(id: string, previous: string[]): Promise<void> {
      z.string().uuid().parse(id);
      expect(previous).not.toContain(id);
      expect(initial).not.toContain(id);
      expect(created.has(id)).toBe(false);
      expect((await ids()).sort()).toEqual([...previous, id].sort());
      created.add(id);
    }

    const marker = 'live-' + report.run_id;
    let pendingSweep: string | undefined;
    let importing = false;
    const verify = (key: string, actual: unknown, expected: unknown) => {
      restored[key] = isDeepStrictEqual(actual, expected);
      expect(restored[key], key).toBe(true);
    };
    await withSettings(async restore => {
      restore(async () => verify('settings', await settings(), before));
      restore(async () => verify('measurements', await ids(), initial));
      restore(async () => verify('alignment', await alignment(), originalAlignment));
      restore(async () => {
        if (selected && await client.getSelectedMeasurement() !== selected) {
          expect(await client.setSelectedMeasurement(selected)).toBe(true);
        }
        verify('selected', await client.getSelectedMeasurement(), selected);
      });
      restore(async () => {
        await withSettings(async remove => {
          for (const id of created) remove(async () => {
            const response = await fetch(base + '/measurements/' + id, { method: 'DELETE', signal: AbortSignal.timeout(10000) });
            expect(response.ok).toBe(true);
          });
        });
      });
      restore(async () => {
        // Recover only an unambiguous failed sweep or import. Never infer ownership from order.
        if (!pendingSweep && !importing) return;
        const added = (await ids()).filter(id => !initial.includes(id) && !created.has(id));
        if (added.length !== 1) return;
        const id = z.string().uuid().parse(added[0]);
        const m = await client.getMeasurement(id);
        if ((importing && m.name === marker) ||
            (pendingSweep && m.metadata?.notes?.split(/\r?\n/).includes(pendingSweep))) created.add(id);
      });
      restore(async () => {
        if ((await client.getBlockingMode()) !== before.blocking) expect(await client.setBlockingMode(before.blocking)).toBe(true);
      });
      restore(async () => { expect(await client.setMeasureProtectionOptions(protection)).toBe(true); });
      expect(await client.setMeasureProtectionOptions(guarded)).toBe(true);
      restore(async () => {
        if (await client.getMeasureNotes() !== before.notes) expect(await client.setMeasureNotes(before.notes)).toBe(true);
      });

      const sweeps = [];
      for (const repeat of [1, 2]) {
        const previous = await ids();
        const metadata = { run_id: report.run_id, condition_id: 'repeat-' + repeat, variables: { repeat } };
        await preflight();
        if (recordingError) throw recordingError;
        const active = { ...before, protection: guarded };
        expect(isDeepStrictEqual(await settings(), active)).toBe(true);
        expect([...undocumented]).toEqual([]);
        const token = marker + '-' + repeat;
        const result = await withSettings(async revert => {
          revert(async () => { expect(await client.setMeasureNotes(before.notes)).toBe(true); });
          expect(await client.setMeasureNotes(token)).toBe(true);
          expect(await client.getMeasureNotes()).toBe(token);
          pendingSweep = token;
          return call('measure_workflow', { action: 'measure', measurement: {
            output_channel: 'both', level_dbfs: level, start_freq_hz: 20, end_freq_hz: 20000, metadata
          } });
        });
        const [capture] = result.measurements;
        const id = z.string().uuid().parse(capture.uuid);
        const notes = (await client.getMeasurement(id)).metadata?.notes?.split(/\r?\n/);
        expect(notes?.includes(token)).toBe(true);
        await claim(id, previous);
        pendingSweep = undefined;
        if (directory) {
          for (const suffix of ['distortion', 'distortion?ppo=24&unit=dBr', 'ir-windows']) {
            await fetch(base + '/measurements/' + id + '/' + suffix, { signal: AbortSignal.timeout(10000) });
          }
        }
        expect(notes?.includes('rew-mcp: ' + JSON.stringify(metadata))).toBe(true);
        expect(capture.metadata).toEqual(metadata);
        expect(capture.restoration).toBe(true);
        verify('sweep_' + repeat, await settings(), active);
        sweeps.push({ id, frequency_points: points((await client.getFrequencyResponse(id)).spl_db),
          impulse_samples: points((await client.getImpulseResponse(id)).samples) });
      }
      checks.sweeps = sweeps;
      const [a, b] = sweeps.map(s => s.id);
      const analyze = async (action: string, windows?: object) =>
        (await call('measurement_analysis', { action, measurement_uuid: a, windows })).result;
      checks.group_delay_points = points((await analyze('group_delay')).group_delay_ms);
      // Defer a read-only analysis failure until the remaining checks have run.
      let distortionError: unknown;
      try {
        const distortion = await analyze('distortion');
        expect(distortion.columnHeaders.length).toBeGreaterThan(1);
        expect(distortion.data.length).toBeGreaterThan(0);
        expect(distortion.data[0]).toHaveLength(distortion.columnHeaders.length);
        checks.distortion_rows = distortion.data.length;
      } catch (error) {
        distortionError = error;
        checks.distortion_rows = 0;
      }
      const windows = await analyze('get_ir_windows');
      const width = z.number().positive().parse(windows.rightWindowWidthms);
      try {
        const patch = { rightWindowWidthms: width > 250 ? 250 : 300 };
        expect(await analyze('set_ir_windows', patch)).toEqual({ ...windows, ...patch });
      } finally {
        verify('windows', await analyze('set_ir_windows', windows), windows);
      }
      const generated = await analyze('generate_rt60');
      expect(await analyze('get_rt60')).toEqual(generated);
      checks.rt60_bands = points(generated.frequencies_hz);
      expect(generated.t30_seconds.some((v: number) => Number.isFinite(v) && v > 0)).toBe(true);

      // Frequency is read-only. Reuse it, restore selectors first, then channel-specific settings.
      for (const [key, value] of Object.entries(originalAlignment).reverse()) {
        if (key === 'frequency' || (key.startsWith('index-') && !initial.length)) continue;
        restore(async () => {
          const path = base + '/alignment-tool/' + key;
          if ((await read('/alignment-tool/' + key)) !== value) {
            const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(value), signal: AbortSignal.timeout(10000) });
            expect(response.ok).toBe(true);
          }
        });
      }
      const aligned = await call('alignment', { action: 'align', configuration: {
        mode: 'Phase', measurement_a_uuid: a, measurement_b_uuid: b, frequency_hz: originalAlignment.frequency
      } });
      checks.delay_b_ms = z.number().finite().parse(aligned.delay_b_ms);
      checks.aligned_points = points(aligned.aligned_frequency_response.spl_db);

      const previous = await ids();
      const arithmetic = await call('process_measurements', { action: 'execute', measurement_uuids: [a, b],
        process_name: 'Arithmetic', parameters: { function: 'A + B' } });
      expect(arithmetic.created_measurement_uuids).toHaveLength(1);
      const [sum] = arithmetic.created_measurement_uuids;
      await claim(sum, previous);
      checks.sum_uuid = sum;
      expect(arithmetic.result.processName).toMatch(/^Arithmetic/);

      const sealed = z.boolean().parse(originalRoom.room_is_sealed);
      const setSealed = (room_is_sealed: boolean) => call('room_simulator', { action: 'update_state', state: { room_is_sealed } });
      try {
        await setSealed(!sealed);
        expect((await room()).room_is_sealed).toBe(!sealed);
        checks.simulated_points = points((await call('room_simulator', { action: 'get_response' })).response.spl_db);
      } finally {
        await setSealed(sealed);
        verify('room', JSON.stringify(await room()), JSON.stringify(originalRoom));
      }

      const priorImport = await ids();
      importing = true;
      const imported = await client.importFrequencyResponseData({
        identifier: marker, startFreq: 20, ppo: 1, magnitudes: [70, 71, 72, 73]
      });
      // Some REW builds return the previous process's message even in blocking mode.
      const id = await vi.waitFor(async () => {
        const matches = (await client.listMeasurements()).filter(m => !priorImport.includes(m.uuid) && m.name === marker);
        expect(matches).toHaveLength(1);
        return matches[0].uuid;
      }, { timeout: 10000, interval: 250 });
      checks.import_client_confirmed = imported.success && imported.uuid === id;
      expect((await client.getMeasurement(id)).name).toBe(marker);
      await claim(id, priorImport);
      importing = false;
      expect(checks.import_client_confirmed).toBe(true);
      checks.import_points = points((await client.getFrequencyResponse(id)).spl_db);
      if (distortionError) throw distortionError;
    });
    expect([...undocumented]).toEqual([]);
    if (recordingError) throw recordingError;
    report.passed = true;
  } finally {
    vi.unstubAllGlobals();
    const summary = JSON.stringify({ ...report, created_measurement_uuids: [...created] });
    process.stdout.write('\nREW_LIVE_REPORT=' + summary + '\n');
    await shutdown();
    await mcp.close();
    await server.close();
    if (directory) writeFileSync(join(directory, 'report.json'), summary, { mode: 0o600 });
  }
}, 600000);
