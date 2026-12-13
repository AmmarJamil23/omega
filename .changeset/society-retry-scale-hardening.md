---
"@omega/core": minor
---

Changed: Added built-in 429 transport retry configuration (`OmegaChatCompletionsModelOptions.retry`), durable society dispatch option (`SocietyDispatchPlaneInput.durable`), and optional stream telemetry details (`bytesReceived`, `eventsReceived`, `cause`) on `ModelStreamInterruptedError`.

Upgrade: `ModelStreamInterruptedError`'s constructor now accepts an optional fifth `details` parameter (`{ cause?: unknown; eventsReceived?: number; bytesReceived?: number }`). Existing 4-argument callers continue to work without changes; subclasses or wrappers forwarding constructor arguments should accept and forward the optional fifth `details` parameter.
