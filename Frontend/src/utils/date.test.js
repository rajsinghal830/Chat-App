import { describe, expect, it } from "vitest";
import { dateKey, dateLabel } from "./date";

describe("date helpers", () => {
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const earlier = new Date(today);
  earlier.setDate(today.getDate() - 10);

  it("formats today, yesterday, and older dates for date separators", () => {
    expect(dateLabel(today)).toBe("Today");
    expect(dateLabel(yesterday)).toBe("Yesterday");
    const older = dateLabel(earlier);
    expect(older).not.toBe("Today");
    expect(older).not.toBe("Yesterday");
    expect(older.length).toBeGreaterThan(0);
  });

  it("produces stable day keys and handles invalid dates", () => {
    expect(dateKey(today)).toBe(dateKey(new Date(today.getTime())));
    expect(dateKey(yesterday)).not.toBe(dateKey(today));
    expect(dateKey("not-a-date")).toBe("unknown");
    expect(dateLabel("not-a-date")).toBe("");
  });
});
