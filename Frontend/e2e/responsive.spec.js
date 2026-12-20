import { test, expect } from "@playwright/test";

const PASSWORD = "correct-horse-battery-staple-42";
const LONG_NAME = "Alexandria Bartholomew-Montgomery IV";
const PEER_NAME = "Priya Sharma-Subramanian";
const LONG_MSG =
  "Confirming responsive layout and wrapping for a very long unbroken token: https://example.com/deployments/2026-12-20/production-release-verification-artifact-id-1234567890";

const MOBILE_WIDTHS = [320, 360, 375, 390, 414, 430];

function parseRgb(color) {
  const match = String(color).match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function relativeLuminance([r, g, b]) {
  const norm = [r, g, b].map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * norm[0] + 0.7152 * norm[1] + 0.0722 * norm[2];
}

function contrastRatio(fg, bg) {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

async function signup(page, fullname, email) {
  await page.goto("/signup");
  await page.getByLabel("Full name").fill(fullname);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Confirm password").fill(PASSWORD);
  await page.getByRole("button", { name: "Signup", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Chats" })).toBeVisible();
}

test("mobile widths fit controls and unread badges without clipping, and light mode Messages heading meets WCAG AA contrast", async ({
  browser,
}) => {
  const contextA = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const contextB = await browser.newContext({ viewport: { width: 1280, height: 720 } });

  try {
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    const suffix = `${Date.now()}`;
    const emailA = `resp.a.${suffix}@example.com`;
    const emailB = `resp.b.${suffix}@example.com`;

    await signup(pageA, LONG_NAME, emailA);
    await signup(pageB, PEER_NAME, emailB);

    await pageA.reload();
    await expect(pageA.getByRole("heading", { level: 1, name: "Chats" })).toBeVisible();

    // B sends an unread message with a long unbroken token so A shows an unread badge.
    await pageB
      .getByRole("list", { name: "Users" })
      .getByRole("button", { name: new RegExp(LONG_NAME) })
      .click();
    await pageB.getByLabel("Message", { exact: true }).fill(LONG_MSG);
    await pageB.getByRole("button", { name: "Send message" }).click();
    await expect(
      pageB.getByRole("log", { name: `Messages with ${LONG_NAME}` }).getByText(LONG_MSG)
    ).toBeVisible();

    const unreadBadge = pageA
      .getByRole("list", { name: "Users" })
      .getByLabel(new RegExp(`1 unread message from ${PEER_NAME}`));
    await expect(unreadBadge).toBeVisible();

    // Verify zero horizontal clipping across all mobile widths (320-430px).
    for (const width of MOBILE_WIDTHS) {
      await pageA.setViewportSize({ width, height: 844 });
      const overflow = await pageA.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      );
      expect(overflow, `horizontal overflow at ${width}px`).toBeLessThanOrEqual(0);

      for (const locator of [
        pageA.getByRole("button", { name: "Switch to light theme" }),
        pageA.getByRole("button", { name: "Open profile settings" }),
        unreadBadge,
      ]) {
        const box = await locator.boundingBox();
        expect(box, `element visible at ${width}px`).not.toBeNull();
        expect(box.x, `left bound at ${width}px`).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, `right bound at ${width}px`).toBeLessThanOrEqual(width + 0.5);
      }
    }

    // Verify tablet layout (820x1180) and active long-message chat fit cleanly.
    await pageA.setViewportSize({ width: 820, height: 1180 });
    await pageA
      .getByRole("list", { name: "Users" })
      .getByRole("button", { name: new RegExp(PEER_NAME) })
      .click();
    await expect(
      pageA.getByRole("log", { name: `Messages with ${PEER_NAME}` }).getByText(LONG_MSG)
    ).toBeVisible();
    const tabletOverflow = await pageA.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(tabletOverflow).toBeLessThanOrEqual(0);

    // Switch to light mode and confirm the "Messages" heading achieves >= 4.5:1 contrast.
    await pageA.getByRole("button", { name: "Switch to light theme" }).click();
    const messagesHeading = pageA.getByRole("heading", { level: 2, name: "Messages" });
    await expect(messagesHeading).toBeVisible();
    const colors = await messagesHeading.evaluate((el) => {
      const style = getComputedStyle(el);
      return { color: style.color, backgroundColor: style.backgroundColor };
    });
    const fg = parseRgb(colors.color);
    const bg = parseRgb(colors.backgroundColor);
    expect(fg).not.toBeNull();
    expect(bg).not.toBeNull();
    expect(contrastRatio(fg, bg), `Messages heading contrast (${colors.color} on ${colors.backgroundColor})`).toBeGreaterThanOrEqual(4.5);

    // Verify Escape closes the Profile settings dialog.
    await pageA.getByRole("button", { name: "Open profile settings" }).click();
    await expect(pageA.getByRole("dialog")).toBeVisible();
    await pageA.keyboard.press("Escape");
    await expect(pageA.getByRole("dialog")).toHaveCount(0);
  } finally {
    await contextA.close();
    await contextB.close();
  }
});
