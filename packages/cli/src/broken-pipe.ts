/** Streams that should end quietly when their reader disappears. */
export interface ErrorEventStream {
  on(event: "error", listener: (error: NodeJS.ErrnoException) => void): unknown;
}

/**
 * Avoid turning a closed terminal or pipe into an uncaught exception. Other stream errors are
 * deliberately re-thrown so they keep their normal crash and telemetry path.
 */
export function installBrokenPipeHandlers(
  streams: readonly ErrorEventStream[],
  exit: (code: number) => void = (code) => process.exit(code),
): void {
  const handleError = (error: NodeJS.ErrnoException): void => {
    if (error.code !== "EPIPE" && error.code !== "EIO") {
      throw error;
    }
    exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  };

  for (const stream of streams) {
    stream.on("error", handleError);
  }
}
