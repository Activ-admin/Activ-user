import {
  accountingDateForCapture,
  addWorkingDays,
  settlementEligibilityAt,
} from "./financial-time";

describe("financial time rules", () => {
  it("moves captures after the venue cutoff to the next accounting date", () => {
    expect(
      accountingDateForCapture(new Date("2026-12-05T15:29:00Z"), 1260),
    ).toBe("2026-12-05");
    expect(
      accountingDateForCapture(new Date("2026-12-05T15:31:00Z"), 1260),
    ).toBe("2026-12-06");
  });

  it("supports midnight and 24-hour cutoffs", () => {
    expect(accountingDateForCapture(new Date("2026-12-05T18:31:00Z"), 0)).toBe(
      "2026-12-07",
    );
    expect(
      accountingDateForCapture(new Date("2026-12-05T18:31:00Z"), 1439),
    ).toBe("2026-12-06");
  });

  it("handles an overnight 23:00 venue close on both sides of the cutoff", () => {
    expect(
      accountingDateForCapture(new Date("2026-12-05T17:29:00Z"), 1380),
    ).toBe("2026-12-05");
    expect(
      accountingDateForCapture(new Date("2026-12-05T17:31:00Z"), 1380),
    ).toBe("2026-12-06");
  });

  it("skips weekends and banking holidays for T+2", () => {
    const holidays = new Set(["2026-12-08"]);
    expect(addWorkingDays("2026-12-04", 2, holidays)).toBe("2026-12-09");
    expect(
      settlementEligibilityAt(
        new Date("2026-12-04T10:00:00Z"),
        1260,
        2,
        holidays,
      ).toISOString(),
    ).toBe("2026-12-09T15:30:00.000Z");
  });

  it.each([
    ["Monday", "2026-12-07T10:00:00Z", "2026-12-09T15:30:00.000Z"],
    ["Friday", "2026-12-04T10:00:00Z", "2026-12-08T15:30:00.000Z"],
    ["Saturday", "2026-12-05T10:00:00Z", "2026-12-08T15:30:00.000Z"],
    ["Sunday", "2026-12-06T10:00:00Z", "2026-12-08T15:30:00.000Z"],
    ["month end", "2026-01-30T10:00:00Z", "2026-02-03T15:30:00.000Z"],
    ["year end", "2026-12-31T10:00:00Z", "2027-01-04T15:30:00.000Z"],
  ])("calculates T+2 for a %s capture", (_label, captured, expected) => {
    expect(
      settlementEligibilityAt(
        new Date(captured),
        1260,
        2,
        new Set(),
      ).toISOString(),
    ).toBe(expected);
  });

  it("handles consecutive holidays and captures around midnight IST", () => {
    expect(
      addWorkingDays("2026-12-04", 2, new Set(["2026-12-07", "2026-12-08"])),
    ).toBe("2026-12-10");
    expect(
      accountingDateForCapture(new Date("2026-12-05T18:29:00Z"), 1439),
    ).toBe("2026-12-05");
    expect(
      accountingDateForCapture(new Date("2026-12-05T18:31:00Z"), 1439),
    ).toBe("2026-12-06");
  });
});
