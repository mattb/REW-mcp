# rew_api_process_measurements

Run REW processing operations on measurements identified by UUID. Available process and arithmetic names are discovered from REW rather than hard-coded.

Actions are `list_commands`, `list_arithmetic_functions`, `execute`, and `get_result`. Accepted asynchronous work is polled when `wait` is true.

```json
{"action":"execute","measurement_uuids":["measurement-a","measurement-b"],"process_name":"Arithmetic","parameters":{"function":"A * B"}}
```
