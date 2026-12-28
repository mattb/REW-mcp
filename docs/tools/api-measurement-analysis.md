# rew_api_measurement_analysis

Use a live `measurement_uuid` from `rew_api_list_measurements`. Each call returns the action, UUID and `result`.

| Action | Options and result |
|---|---|
| `group_delay` | Optional `ppo` and `smoothing` (e.g. `"1/12"`). Returns `frequencies_hz` and `group_delay_ms`. |
| `distortion` | Optional `ppo` and `unit` (e.g. `"dBr"`). Match `columnHeaders` to each row in `data`. Missing trailing values appear as `null`. |
| `get_ir_windows` | Read current impulse response windows. |
| `set_ir_windows` | Supply only the `windows` fields to change. Returns settings read back from REW. |
| `generate_rt60` | Generate and read decay bands. Defaults to filter order 6, zero-phase filtering on and reverse filtering off. Override with `filter_order`, `zero_phase_filtered` and `reverse_filtered`. |
| `get_rt60` | Read already generated bands. Unavailable metrics are null. |

Both RT60 actions accept `octave_fraction` of 1 (octave) or 3 (third octave, default). Generation temporarily enables REW blocking mode. If completion is unconfirmed, check REW before retrying.

```json
{
  "action": "generate_rt60",
  "measurement_uuid": "c90e0345-39cd-4a31-b514-934cf8528ebb",
  "octave_fraction": 3
}
```
