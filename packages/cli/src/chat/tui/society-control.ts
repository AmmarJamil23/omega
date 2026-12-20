/**
 * The TUI's narrow society-control surface. The live controller attaches this to the same
 * in-process control handle that emits canonical `agent.control` stream events.
 */
export interface TuiSocietyControl {
  readonly pause: (taskId: string) => void;
  readonly resume: (taskId: string) => void;
  readonly stop: (taskId: string) => void;
  readonly hold: () => void;
  readonly release: () => void;
  readonly steer: (taskId: string, note: string) => void | Promise<unknown>;
  readonly approve?: (taskId: string) => void;
  readonly reject?: (taskId: string) => void;
}

/** Narrow an optional controller extension without coupling the shared TUI contract to core. */
export function tuiSocietyControlOf(controller: unknown): TuiSocietyControl | undefined {
  if (typeof controller !== "object" || controller === null) return undefined;
  const candidate = controller as Partial<TuiSocietyControl>;
  return typeof candidate.pause === "function" &&
    typeof candidate.resume === "function" &&
    typeof candidate.stop === "function" &&
    typeof candidate.hold === "function" &&
    typeof candidate.release === "function" &&
    typeof candidate.steer === "function"
    ? (controller as TuiSocietyControl)
    : undefined;
}
