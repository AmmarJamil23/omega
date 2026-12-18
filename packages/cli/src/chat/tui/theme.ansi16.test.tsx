/**
 * rd-R5 — on a 16-colour terminal Ink downsamples hex to the nearest ANSI-16 code, and the neutral
 * palette's greys land on black (30) or white (37): invisible on a dark or a light ground. FORCE_COLOR=1
 * pins Ink/chalk to 16 colours; Ink and React load dynamically so the level is read after it is set.
 */
import { afterEach, describe, expect, it } from "vitest";

const COLD_IMPORT_BUDGET_MS = 60_000;

describe("neutral palette on a 16-colour terminal", () => {
  const prevForceColor = process.env.FORCE_COLOR;
  afterEach(async () => {
    if (prevForceColor === undefined) delete process.env.FORCE_COLOR;
    else process.env.FORCE_COLOR = prevForceColor;
    const { setTuiColorCapability, setAutoThemeBackground } = await import("./theme.js");
    setTuiColorCapability(undefined);
    setAutoThemeBackground(undefined);
  });

  it(
    "`auto` on an unknown background draws muted, dim and border in grey (90), never black or white",
    async () => {
      process.env.FORCE_COLOR = "1";
      const { render } = await import("ink-testing-library");
      const React = await import("react");
      const { Text } = await import("ink");
      const { resolveTuiTheme, setTuiColorCapability, neutralTuiTheme } = await import(
        "./theme.js"
      );

      setTuiColorCapability("ansi16");
      const theme = resolveTuiTheme("auto");
      for (const key of ["muted", "dim", "border"] as const) {
        const frame =
          render(React.createElement(Text, { color: theme[key] }, "x")).lastFrame() ?? "";
        expect(frame, key).toContain("\u001b[90m");
        expect(frame, key).not.toContain("\u001b[30m");
        expect(frame, key).not.toContain("\u001b[37m");
      }
      // The same resolve on a richer terminal keeps the exact neutral tones.
      setTuiColorCapability("truecolor");
      expect(resolveTuiTheme("auto")).toBe(neutralTuiTheme);
    },
    COLD_IMPORT_BUDGET_MS,
  );
});
