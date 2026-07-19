import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { REWApiClient } from '../api/rew-client.js';

const liveEnabled = process.env.REW_LIVE_TEST === '1' && process.env.REW_ALLOW_AUDIO === '1';
const host = process.env.REW_HOST ?? '127.0.0.1';
const port = Number(process.env.REW_PORT ?? 4735);
const levelDbfs = Number(process.env.REW_LIVE_LEVEL_DBFS ?? -30);
const expectedInputPattern = process.env.REW_LIVE_INPUT_PATTERN;

describe.skipIf(!liveEnabled)('live REW API acceptance', () => {
  it('validates high-value features using two real microphone sweeps', async () => {
    const client = new REWApiClient({ host, port, timeout: 60000 });
    const report: Record<string, unknown> = {
      commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      started_at: new Date().toISOString(),
      created_measurement_uuids: [],
    };
    const created = new Set<string>();
    const doc = await fetch(`http://${host}:${port}/doc.json`).then(response => response.json()) as { info?: { version?: string }; paths?: Record<string, unknown> };
    report.api_version = doc.info?.version;
    const requiredPaths = [
      '/measurements/{id}/group-delay', '/measurements/{id}/distortion',
      '/measurements/{id}/ir-windows', '/measurements/process-measurements',
      '/alignment-tool/aligned-frequency-response', '/roomsim/frequency-response',
      '/import/frequency-response-data',
    ];
    for (const path of requiredPaths) expect(doc.paths).toHaveProperty(path);
    expect((await client.connect()).connected).toBe(true);
    report.rew_version = await client.getVersion();

    const [audio, input, output, inputCal, sampleRate, protection] = await Promise.all([
      client.getAudioStatus(), client.getJavaInputDevice(), client.getJavaOutputDevice(),
      client.getInputCalibration(), client.getSampleRate(), client.getMeasureProtectionOptions(),
    ]);
    expect(audio.ready).toBe(true);
    expect(input).toBeTruthy();
    expect(output).toBeTruthy();
    expect(inputCal?.calDataAllInputs?.calFilePath ?? inputCal?.calibration_file).toBeTruthy();
    expect(expectedInputPattern, 'REW_LIVE_INPUT_PATTERN must identify the intended measurement input').toBeTruthy();
    expect(`${input} ${inputCal?.currentInputSelection ?? ''}`).toMatch(new RegExp(expectedInputPattern!, 'i'));

    const initial = {
      blocking: await client.getBlockingMode(),
      level: await client.getMeasureLevel(),
      sweep: await client.getSweepConfig(),
      notes: await client.getMeasureNotes(),
      outputChannel: await client.getJavaOutputChannel(),
      protection,
      timingReference: await client.getTimingReference(),
    };

    try {
      const testProtection = {
        ...(protection as Record<string, unknown>),
        clippingAbort: true,
        splLimitAbort: true,
        dBSPLLimit: 85,
      };
      expect(await client.setMeasureProtectionOptions(testProtection)).toBe(true);
      const activeProtection = await client.getMeasureProtectionOptions() as { clippingAbort?: boolean; splLimitAbort?: boolean; dBSPLLimit?: number };
      expect(activeProtection.clippingAbort).toBe(true);
      expect(activeProtection.splLimitAbort).toBe(true);
      expect(activeProtection.dBSPLLimit).toBe(85);
      report.audio = {
        ready: audio.ready,
        input_configured: !!input,
        output_configured: !!output,
        sample_rate: sampleRate,
        microphone_calibrated: true,
        clipping_protection: true,
        spl_limit_protection: true,
        spl_limit_db: 85,
        timing_reference: initial.timingReference,
      };

      await client.startInputLevelMonitoring();
      const levels = await client.getInputLevels('dBFS');
      await client.stopInputLevelMonitoring();
      expect(levels).not.toBeNull();
      expect(Math.max(...(levels?.peak_levels ?? [-Infinity]))).toBeLessThan(-1);
      report.preflight_levels = levels;

      for (let index = 0; index < 2; index += 1) {
        const before = new Set((await client.listMeasurements()).map(item => item.uuid));
        await client.setBlockingMode(true);
        await client.setMeasureLevel(levelDbfs, 'dBFS');
        await client.setSweepConfig({ startFreq: 20, endFreq: 20000 });
        const notes = `rew-mcp: ${JSON.stringify({ run_id: 'live-acceptance', condition_id: `repeat-${index + 1}`, variables: { repeat: index + 1 } })}`;
        await client.setMeasureNotes(notes);
        const commands = await client.getMeasureCommands();
        const measured = await client.executeMeasureCommand(commands.includes('SPL') ? 'SPL' : 'Measure');
        expect(measured.success).toBe(true);
        const createdMeasurement = await client.waitForNewMeasurement(before, { timeoutMs: 60000 });
        const uuid = createdMeasurement.uuid;
        created.add(uuid);
        await client.updateMeasurement(uuid, { notes });
        const measurement = await client.getMeasurement(uuid);
        expect(measurement.uuid).toBe(uuid);
        expect(measurement.notes).toContain(notes);
        expect((await client.getFrequencyResponse(uuid!)).spl_db.length).toBeGreaterThan(0);
        expect((await client.getImpulseResponse(uuid!)).samples.length).toBeGreaterThan(0);
      }

      const [a, b] = [...created];
      expect((await client.getGroupDelay(a)).group_delay_ms.length).toBeGreaterThan(0);
      expect(await client.getDistortionTable(a)).toBeTruthy();
      const windows = await client.getIRWindows(a);
      expect(windows).toBeTruthy();
      const rt60 = await client.executeMeasurementCommand(a, 'Generate RT60', { octaveFrac: 3, filterOrder: 6, zeroPhaseFiltered: true, reverseFiltered: false });
      expect(rt60.success).toBe(true);
      await client.awaitCommandResult(rt60, { timeoutMs: 60000 });
      expect((await client.getRT60(a, { octaveFrac: 3 })).frequencies_hz.length).toBeGreaterThan(0);

      await client.setAlignmentValue('index-a', 1 + (await client.listMeasurements()).findIndex(item => item.uuid === a));
      await client.setAlignmentValue('index-b', 1 + (await client.listMeasurements()).findIndex(item => item.uuid === b));
      const alignmentCommand = (await client.getAlignmentCommands()).find(command => /align/i.test(command));
      expect(alignmentCommand).toBeTruthy();
      expect((await client.executeAlignmentCommand(alignmentCommand!, { frequencyHz: 80 })).success).toBe(true);
      expect(await client.waitForAlignmentResult()).toBeTruthy();
      expect(Number.isFinite(Number(await client.getAlignmentValue('delay-b')))).toBe(true);
      expect((await client.getAlignmentFrequencyResponse()).spl_db.length).toBeGreaterThan(0);

      const beforeProcess = new Set((await client.listMeasurements()).map(item => item.uuid));
      const process = await client.processMeasurements([a, b], 'Arithmetic', { function: 'A * B' });
      expect(process.success).toBe(true);
      await client.awaitCommandResult(process, { timeoutMs: 60000 });
      for (const item of await client.listMeasurements()) if (!beforeProcess.has(item.uuid)) created.add(item.uuid);

      const roomSealed = await client.getRoomSimulatorValue('room-is-sealed');
      try {
        await client.setRoomSimulatorValue('room-is-sealed', !Boolean(roomSealed));
        expect((await client.getRoomSimulatorResponse()).spl_db.length).toBeGreaterThan(0);
      } finally {
        await client.setRoomSimulatorValue('room-is-sealed', roomSealed);
      }
      expect(await client.getRoomSimulatorValue('room-is-sealed')).toEqual(roomSealed);

      const beforeImport = new Set((await client.listMeasurements()).map(item => item.uuid));
      expect((await client.importFrequencyResponseData({ identifier: 'rew-mcp-live-import', frequencies: [20, 40, 80], magnitudes: [70, 70, 70] })).success).toBe(true);
      created.add((await client.waitForNewMeasurement(beforeImport)).uuid);
      report.features = { sweeps: 2, analysis: true, alignment: true, processing: true, room_simulator: true, import: true };
    } finally {
      await client.setMeasureNotes(initial.notes);
      await client.setJavaOutputChannel(initial.outputChannel);
      await client.setSweepConfig(initial.sweep);
      await client.setMeasureLevel(initial.level.level, initial.level.unit);
      await client.setTimingReference(initial.timingReference);
      await client.setMeasureProtectionOptions(initial.protection);
      await client.setBlockingMode(initial.blocking);
      for (const uuid of created) await client.deleteMeasurement(uuid);
    }

    expect(await client.getMeasureNotes()).toBe(initial.notes);
    expect(await client.getJavaOutputChannel()).toBe(initial.outputChannel);
    expect(await client.getSweepConfig()).toEqual(initial.sweep);
    expect(await client.getMeasureLevel()).toEqual(initial.level);
    expect(await client.getTimingReference()).toEqual(initial.timingReference);
    expect(await client.getMeasureProtectionOptions()).toEqual(initial.protection);
    expect(await client.getBlockingMode()).toBe(initial.blocking);
    report.created_measurement_uuids = [...created];
    report.restored = true;
    report.completed_at = new Date().toISOString();
    process.stdout.write(`\nREW_LIVE_REPORT=${JSON.stringify(report)}\n`);
  }, 300000);
});
