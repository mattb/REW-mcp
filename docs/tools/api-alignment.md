# rew_api_alignment

Configure and run REW's Alignment Tool using stable measurement UUIDs. UUIDs are resolved to current one-based REW indices immediately before configuration.

Actions are `status`, `list_options`, `configure`, `align`, and `get_result`. Results include the calculated delay for measurement B, the decoded aligned frequency response, and filtered impulse responses when REW provides them. The alignment frequency is reported by `status`; REW API 0.9.5 exposes it as read-only.

```json
{"action":"align","configuration":{"measurement_a_uuid":"first-uuid","measurement_b_uuid":"second-uuid"}}
```
