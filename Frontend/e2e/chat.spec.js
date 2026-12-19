import { test, expect } from "@playwright/test";

const PASSWORD = "correct-horse-battery-staple-42";

const ALICE = { fullname: "Alice Tester", email: "alice.tester@example.com" };
const BOB = { fullname: "Bob Tester", email: "bob.tester@example.com" };
const CARA = { fullname: "Cara Tester", email: "cara.tester@example.com" };

const MSG_AB = "Hello Bob, this is Alice.";
const MSG_BA = "Hi Alice, Bob here.";
const MSG_CA = "Private note for Alice from Cara.";

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function usersList(page) {
  return page.getByRole("list", { name: "Users" });
}

function userButton(page, fullname) {
  return usersList(page)
    .getByRole("button", { name: new RegExp(escapeRegex(fullname)) });
}

function thread(page, fullname) {
  return page.getByRole("log", { name: `Messages with ${fullname}` });
}

function composer(page) {
  return page.getByLabel("Message", { exact: true });
}

async function signup(page, user) {
  await page.goto("/signup");
  await page.getByLabel("Full name").fill(user.fullname);
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Confirm password").fill(PASSWORD);
  await page.getByRole("button", { name: "Signup", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Chats" })).toBeVisible();
}

async function openConversation(page, user) {
  await userButton(page, user.fullname).click();
  await expect(page.getByRole("heading", { level: 1, name: user.fullname })).toBeVisible();
  await expect(thread(page, user.fullname)).toBeVisible();
}

async function sendMessage(page, text) {
  const input = composer(page);
  await input.fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(input).toHaveValue("");
}

test("three isolated users: unread indicator, thread isolation, reconnect/refresh dedupe, and multi-tab presence", async ({
  browser,
}) => {
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  const contextC = await browser.newContext();

  try {
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    const pageC = await contextC.newPage();

    // 1. Sign up three users through the UI; every browser context is isolated.
    await signup(pageA, ALICE);
    await signup(pageB, BOB);
    await signup(pageC, CARA);

    // Reloading proves the HttpOnly-cookie session is restored via /me, and
    // refreshes each user list now that all three accounts exist.
    const expectations = [
      [pageA, [BOB.fullname, CARA.fullname]],
      [pageB, [ALICE.fullname, CARA.fullname]],
      [pageC, [ALICE.fullname, BOB.fullname]],
    ];
    for (const [page, names] of expectations) {
      await page.reload();
      await expect(page.getByRole("heading", { level: 1, name: "Chats" })).toBeVisible();
      for (const name of names) {
        await expect(userButton(page, name)).toBeVisible();
      }
    }

    // No auth material is kept in web storage or readable cookies.
    for (const page of [pageA, pageB, pageC]) {
      const storage = await page.evaluate(() => ({
        local: Object.keys(localStorage),
        session: Object.keys(sessionStorage),
        cookie: document.cookie,
      }));
      expect(storage.local).toEqual([]);
      expect(storage.session).toEqual([]);
      expect(storage.cookie).not.toContain("chatapp_session");
    }

    // 2. A chats with B.
    await openConversation(pageA, BOB);
    await sendMessage(pageA, MSG_AB);
    const logA = thread(pageA, BOB.fullname);
    await expect(logA.getByText(MSG_AB, { exact: true })).toHaveCount(1);
    // Presence for the new conversation is learned once the first message exists.
    await expect(
      pageA.locator("header").filter({ hasText: BOB.fullname }).getByText("Online", { exact: true })
    ).toBeVisible();

    // B has an unread indicator for A, opens the chat, and sees exactly one copy.
    await expect(
      userButton(pageB, ALICE.fullname).getByLabel("1 unread message from Alice Tester")
    ).toBeVisible();
    await openConversation(pageB, ALICE);
    await expect(
      userButton(pageB, ALICE.fullname).getByLabel(/unread .* from Alice Tester/)
    ).toHaveCount(0);
    const logB = thread(pageB, ALICE.fullname);
    await expect(logB.getByText(MSG_AB, { exact: true })).toHaveCount(1);

    // B replies; A receives it live in the B thread, exactly once.
    await sendMessage(pageB, MSG_BA);
    await expect(logB.getByText(MSG_BA, { exact: true })).toHaveCount(1);
    await expect(logA.getByText(MSG_BA, { exact: true })).toHaveCount(1);

    // C, while A is still viewing B's thread, sends A a private message.
    await openConversation(pageC, ALICE);
    await sendMessage(pageC, MSG_CA);
    await expect(
      thread(pageC, ALICE.fullname).getByText(MSG_CA, { exact: true })
    ).toHaveCount(1);

    // A sees an unread badge for C, but C's content never appears in B's thread.
    await expect(
      userButton(pageA, CARA.fullname).getByLabel("1 unread message from Cara Tester")
    ).toBeVisible();
    await expect(logA.getByText(MSG_CA)).toHaveCount(0);
    await expect(pageA.getByText(MSG_CA)).toHaveCount(0);
    await expect(logA.getByText(MSG_AB, { exact: true })).toHaveCount(1);
    await expect(logA.getByText(MSG_BA, { exact: true })).toHaveCount(1);

    // 3. A opens C's conversation: the message is there once and the badge clears.
    await openConversation(pageA, CARA);
    const logAC = thread(pageA, CARA.fullname);
    await expect(logAC.getByText(MSG_CA, { exact: true })).toHaveCount(1);
    await expect(logAC.getByText(MSG_AB)).toHaveCount(0);
    await expect(logAC.getByText(MSG_BA)).toHaveCount(0);
    await expect(
      userButton(pageA, CARA.fullname).getByLabel(/unread .* from Cara Tester/)
    ).toHaveCount(0);

    // 4. Reconnect: go offline, come back online, and wait for the reconnect
    // refresh of the active conversation; the message must still appear once.
    await contextA.setOffline(true);
    await expect(
      pageA.getByText("You are offline. Your draft is kept; sending resumes when you reconnect.")
    ).toBeVisible({ timeout: 20_000 });
    const refreshOnReconnect = pageA.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        /\/api\/message\/get\//.test(new URL(response.url()).pathname),
      { timeout: 20_000 }
    );
    await contextA.setOffline(false);
    await refreshOnReconnect;
    await expect(pageA.getByText(/You are offline/)).toHaveCount(0, { timeout: 20_000 });
    await expect(logAC.getByText(MSG_CA, { exact: true })).toHaveCount(1);
    await pageA.waitForTimeout(300);
    await expect(logAC.getByText(MSG_CA, { exact: true })).toHaveCount(1);

    // 5. Refresh: reload A, reopen C, and confirm exactly one persisted copy.
    await pageA.reload();
    await expect(pageA.getByRole("heading", { level: 1, name: "Chats" })).toBeVisible();
    await openConversation(pageA, CARA);
    await expect(
      pageA.getByRole("log", { name: `Messages with ${CARA.fullname}` })
        .getByText(MSG_CA, { exact: true })
    ).toHaveCount(1);
    await pageA.waitForTimeout(300);
    await expect(
      pageA.getByRole("log", { name: `Messages with ${CARA.fullname}` })
        .getByText(MSG_CA, { exact: true })
    ).toHaveCount(1);

    // 6. Presence with two tabs of B open. A sees B online; closing one tab
    // keeps B online, closing the last tab marks B offline.
    await openConversation(pageA, BOB);
    const logAB = thread(pageA, BOB.fullname);
    await expect(logAB.getByText(MSG_AB, { exact: true })).toHaveCount(1);
    await expect(logAB.getByText(MSG_BA, { exact: true })).toHaveCount(1);
    const bHeader = pageA.locator("header").filter({ hasText: BOB.fullname });
    await expect(bHeader.getByText("Online", { exact: true })).toBeVisible();

    // B opens a second tab in the same browser context (shared session cookies).
    const pageB2 = await contextB.newPage();
    await pageB2.goto("/");
    await expect(pageB2.getByRole("heading", { level: 1, name: "Chats" })).toBeVisible();
    // Opening A in the second tab proves that tab's socket connected and
    // received presence before we close it.
    await openConversation(pageB2, ALICE);
    await expect(
      pageB2.locator("header").filter({ hasText: ALICE.fullname }).getByText("Online", { exact: true })
    ).toBeVisible();
    await expect(bHeader.getByText("Online", { exact: true })).toBeVisible();

    // Closing one of B's two tabs must not mark B offline.
    await pageB2.close();
    await pageA.waitForTimeout(800);
    await expect(bHeader.getByText("Online", { exact: true })).toBeVisible();
    // C has no conversation with B, so C must never be told that B is online.
    await expect(userButton(pageC, BOB.fullname).getByLabel("Offline", { exact: true })).toBeVisible();

    // Closing the last tab marks B offline for A.
    await pageB.close();
    await expect(bHeader.getByText("Offline", { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(
      userButton(pageA, BOB.fullname).getByLabel("Offline", { exact: true })
    ).toBeVisible();

    // A can still use the app after B went offline; the thread is intact.
    await expect(logAB.getByText(MSG_AB, { exact: true })).toHaveCount(1);
    await expect(logAB.getByText(MSG_BA, { exact: true })).toHaveCount(1);
  } finally {
    await contextA.close();
    await contextB.close();
    await contextC.close();
  }
});
