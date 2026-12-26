# rew_api_room_simulator

Inspect or edit the active REW Room Simulator model. Use `rew_api_connect` first or supply `connection` on the call.

| Action | Inputs and results |
| --- | --- |
| `get_state` | Returns `state` with room dimensions, sealed flag, absorptions, head position, microphone offsets, options and active sources. |
| `update_state` | Supply any subset of `room_size`, `room_is_sealed`, `absorptions`, `head_position`, `mic_position_offsets`, `options` and `sources` in `state`. A supplied `sources` object replaces the active list. |
| `list_sources` | Returns recognized `source_names` and active `sources`. |
| `get_source` | Supply a `source` name to read its `position` and `configuration`. |
| `update_source` | Supply `source` with a partial `position`, `configuration`, or both. |
| `get_response` | Supply `source` for one simulated response or omit it for the sum. `mic_position` defaults to `Main`. Returns `response.frequencies_hz`, `response.spl_db` and optional `response.phase_degrees`. |

Distances default to metres. For a different unit, include `unit` inside the relevant position or dimensions object. Read the current settings before changing them. Updates take effect in REW one section at a time. If a later section fails, the error lists the earlier sections already applied.

```json
{"action":"update_state","state":{"room_size":{"width":4.2},"absorptions":{"floor":0.15}}}
```

```json
{"action":"update_source","source":"Left","position":{"fromLeft":0.8},"configuration":{"gaindB":-2}}
```

```json
{"action":"get_response","mic_position":"Main"}
```
