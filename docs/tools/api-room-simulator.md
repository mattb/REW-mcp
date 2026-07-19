# rew_api_room_simulator

Read and update REW Room Simulator state, sources, and calculated responses. Actions are `get_state`, `update_state`, `list_sources`, `get_source`, `update_source`, and `get_response`.

State and source updates are partial: omitted fields are not changed.

```json
{"action":"get_response","mic_position":"Main"}
```
