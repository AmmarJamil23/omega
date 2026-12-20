import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SocietyLaunchCard } from "./SocietyEntryView.js";

const data = {
  goal: "Review the release",
  teams: [{ name: "review", members: 4 }],
  members: 4,
  concurrency: 2,
  placement: "local",
  wallClockSeconds: 180,
  approvalPolicy: "ask before writes",
} as const;

describe("SocietyLaunchCard", () => {
  it("shows the complete preflight and refuses an unbounded run", () => {
    const html = renderToStaticMarkup(<SocietyLaunchCard data={data} />);

    expect(html).toContain("Review the release");
    expect(html).toContain("review (4)");
    expect(html).toContain("local");
    expect(html).toContain("ask before writes");
    expect(html).toContain("Required — add a spend cap before starting");
    expect(html).toContain("disabled");
  });

  it("requires an explicit large-swarm confirmation and enables the action only with a cap", () => {
    const pending = renderToStaticMarkup(
      <SocietyLaunchCard data={{ ...data, members: 33, spendCap: { kind: "usd", amount: 2 } }} />,
    );
    const confirmed = renderToStaticMarkup(
      <SocietyLaunchCard
        data={{ ...data, members: 33, spendCap: { kind: "usd", amount: 2 } }}
        confirmationText="CONFIRM"
      />,
    );

    expect(pending).toContain("more than 32 members");
    expect(pending).toContain("Confirm large swarm");
    expect(pending).toContain("$2.00");
    expect(pending).toContain("disabled");
    expect(confirmed).not.toContain("disabled");
  });
});
