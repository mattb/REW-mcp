# rew_api_measurement_analysis

Retrieve or generate analysis data for one REW measurement. Actions are `group_delay`, `distortion`, `get_ir_windows`, `set_ir_windows`, `generate_rt60`, and `get_rt60`.

Group delay is returned in milliseconds after decoding REW's seconds-valued response. Distortion retains REW's column headers and two-dimensional result table. IR window updates are partial.

```json
{"action":"group_delay","measurement_uuid":"measurement-uuid","ppo":96,"smoothing":"1/12"}
```
