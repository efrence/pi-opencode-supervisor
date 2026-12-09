# OpenCode ACP capability probe

Generated: 2026-12-09T00:30:35.222Z

- **initialize**: passed — OpenCode advertised the generated pi-supervised agent and model/effort catalogs (573ms)
- **config-validation**: passed — OpenCode accepted an advertised model value and rejected an unadvertised one (601ms)
- **concurrent-prompt**: passed — OpenCode rejected a concurrent session/prompt while one was active (884ms)
- **steering**: passed — advertised _session/steering returned promptRequired while idle and injected during a running turn (901ms)
- **session-lifecycle**: passed — session/list and session/resume accepted the live session and session/close succeeded (566ms)
- **permission-approve**: passed — once approval allowed exactly the requested file write and the effect was independently verified (3945ms)
- **permission-reject**: passed — rejecting the offered permission prevented the file write (5264ms)
