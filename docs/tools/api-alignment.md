# rew_api_alignment

Use `list_options` to discover REW commands and modes. Read `status` for the current mode, frequency, one-based measurement indices, gains, inversion, B delay and delay limits.

```json
{
  "connection": {},
  "action": "align",
  "command": "Align phase slopes",
  "configuration": {
    "measurement_a_uuid": "first-REW-UUID",
    "measurement_b_uuid": "second-REW-UUID",
    "mode": "Phase",
    "frequency_hz": 80
  }
}
```

Use source UUIDs from `rew_api_list_measurements`. REW indices are resolved on each call. The default command is `Align phase slopes`. The frequency is a command argument, available only with `align`.

`configure` changes only the supplied settings. Other fields include `gain_a_db`, `gain_b_db`, `delay_b_ms`, `invert_a`, `invert_b`, `max_positive_delay_ms` and `max_negative_delay_ms`. Both actions update the shared Alignment Tool. Inspect `status` after an interrupted update. Some commands such as `Aligned sum` can create a new REW measurement.

`align` uses temporary blocking mode and returns the command result, B delay in milliseconds, predicted frequency response and available filtered impulse responses. `get_result` reads the last alignment result with the current settings.
