import { describe, expect, it } from "vitest";
import { formatLastSeen, formatMessageTime, getDisplayName, getInitials } from "./user";

describe("user formatting helpers", () => {
  it("derives display names and initials safely", () => {
    expect(getDisplayName(null)).toBe("Unknown user");
    expect(getDisplayName({ fullname: "  ", email: "a@example.com" })).toBe("a@example.com");
    expect(getDisplayName({ fullname: "Alice Tester" })).toBe("Alice Tester");
    expect(getInitials({ fullname: "Alice Tester" })).toBe("AT");
    expect(getInitials({ fullname: "Prince" })).toBe("PR");
    expect(getInitials({})).toBe("UU");
  });

  it("formats last seen as relative/readable text and handles privacy nulls", () => {
    expect(formatLastSeen(null)).toBe("");
    expect(formatLastSeen("not-a-date")).toBe("");
    expect(formatLastSeen(new Date(Date.now() - 10_000).toISOString())).toBe("last seen just now");
    expect(formatLastSeen(new Date(Date.now() - 5 * 60_000).toISOString())).toBe("last seen 5m ago");
    const earlierToday = new Date();
    earlierToday.setHours(0, 0, 0, 0);
    if (Date.now() - earlierToday.getTime() > 60_000) {
      expect(formatLastSeen(earlierToday.toISOString())).toMatch(/^last seen today at /);
    }
    const old = new Date(Date.now() - 1000 * 60 * 60 * 24 * 5).toISOString();
    expect(formatLastSeen(old)).toMatch(/^last seen /);
  });

  it("formats message times and ignores invalid input", () => {
    expect(formatMessageTime("not-a-date")).toBe("");
    expect(formatMessageTime("2026-01-01T10:00:00.000Z")).not.toBe("");
  });
});
