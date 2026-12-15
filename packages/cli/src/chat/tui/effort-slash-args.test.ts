import { describe, expect, it } from "vitest";
import {
  effortSlashArgChoices,
  fastSlashArgChoices,
  modelAwareSlashArgChoices,
} from "./effort-slash-args.js";
import { activeSlashArg, filterSlashArgChoices } from "./slash-args.js";
import { statusEffortTag, statusFastTag } from "./components/StatusBar.js";

const opus55 = {
  effort: "high",
  effortLevels: ["low", "medium", "high", "xhigh", "max"],
  fast: {
    label: "fast mode",
    on: false,
    tradeoff: "up to 2.5x faster output at 2x the token price, on its own rate limit",
  },
};

describe("the model-aware /effort and /fast menus", () => {
  it("/effort lists only the model's levels, marks the one in use, then offers the fast row", () => {
    const rows = effortSlashArgChoices(opus55)!;
    expect(rows.map((row) => row.value)).toEqual(["low", "medium", "high", "xhigh", "max", "fast"]);
    expect(rows[2]!.summary).toMatch(/^in use · deeper thinking/);
    expect(rows[5]!.summary).toBe(
      "turn on fast mode · up to 2.5x faster output at 2x the token price, on its own rate limit",
    );
  });

  it("a Claude 4.6 menu has no xhigh and no fast row; a model with no levels has no rows", () => {
    expect(
      effortSlashArgChoices({
        effort: "high",
        effortLevels: ["low", "medium", "high", "max"],
      })!.map((row) => row.value),
    ).toEqual(["low", "medium", "high", "max"]);
    expect(effortSlashArgChoices({ effort: "medium", effortLevels: [] })).toEqual([]);
  });

  it("before the model is known the fixed menus stay", () => {
    expect(modelAwareSlashArgChoices({ effort: "medium" })).toEqual({});
    const typed = activeSlashArg("/effort ")!;
    expect(filterSlashArgChoices(typed).map((row) => row.value)).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
  });

  it("the composer filters the model's own rows by what was typed", () => {
    const typed = activeSlashArg("/effort m")!;
    expect(
      filterSlashArgChoices(typed, modelAwareSlashArgChoices(opus55)).map((row) => row.value),
    ).toEqual(["medium", "max"]);
    const claude46 = modelAwareSlashArgChoices({
      effort: "high",
      effortLevels: ["low", "medium", "high", "max"],
    });
    expect(filterSlashArgChoices(activeSlashArg("/effort x")!, claude46)).toEqual([]);
  });

  it("/fast says what on and off mean on this route", () => {
    expect(fastSlashArgChoices(opus55)!.map((row) => row.summary)[0]).toBe(
      "fast mode · up to 2.5x faster output at 2x the token price, on its own rate limit",
    );
    expect(
      fastSlashArgChoices({ effort: "medium", effortLevels: ["low", "medium", "high"] })![0]!
        .summary,
    ).toBe("no fast tier on this model: lowers effort to low instead");
  });
});

describe("the status line tags", () => {
  it("shows the effort only off the calm default, and only a level the model takes", () => {
    expect(statusEffortTag(opus55)).toBe("high");
    expect(statusEffortTag({ ...opus55, effort: "medium" })).toBeUndefined();
    expect(statusEffortTag({ effort: "high", effortLevels: [] })).toBeUndefined();
    expect(
      statusEffortTag({
        effort: "high",
        effortLevels: ["low", "medium", "high"],
        effortModelDecides: true,
      }),
    ).toBeUndefined();
    expect(statusEffortTag({ effort: "high" })).toBeUndefined();
  });

  it("shows `» fast` in words while the fast tier is on", () => {
    expect(statusFastTag(opus55)).toBeUndefined();
    expect(statusFastTag({ fast: { ...opus55.fast, on: true } })).toBe("» fast");
    expect(statusFastTag({})).toBeUndefined();
  });
});
