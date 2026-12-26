# rew_api_process_measurements

Use `list_commands` to discover processes supported by your REW version and
`list_arithmetic_functions` to discover arithmetic expressions. Pass source
UUIDs in operand order. Some commands modify the input measurements.

```json
{
  "action": "execute",
  "process_name": "Arithmetic",
  "measurement_uuids": ["7d286163-d588-4328-b975-d6f1848596b6", "1879443f-e14e-4660-bf70-587fece2925b"],
  "parameters": { "function": "A + B" },
  "connection": { "timeout_ms": 30000 }
}
```

Execution temporarily enables blocking mode and returns the completed process
result with created and modified UUIDs reported by REW. Parameters accept
strings, numbers and booleans. If REW only acknowledges the request, or the
client times out or cancels, check the measurement list before retrying.
REW may still finish the operation.

`get_result` reads REW's global process result. It can belong to a previous
command while another process is running.
