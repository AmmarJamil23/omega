---
"@omega/cli": patch
---

Fixed: usage events from short commands now reach PostHog. At exit the CLI waited at most 500 ms for the network, which is shorter than a cold HTTPS connection on many networks, so every send was cut off and the offline queue only grew. Now the CLI writes its events to the offline queue and a short-lived background process sends them, so the command you ran never waits on the network. At most one such process runs at a time, and none starts while telemetry is off. Events also no longer record your IP address or location: each one reports `0.0.0.0` and skips PostHog's location lookup.
