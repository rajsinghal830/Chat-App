import { test, expect } from "@playwright/test";

const PASSWORD = "correct-horse-battery-staple-42";

function unique(prefix) {
  return `${prefix}.${Date.now()}.${Math.floor(Math.random() * 1e6)}`;
}

function usersList(page) {
  return page.getByRole("list", { name: "Users" });
}

function userButton(page, fullname) {
  const escaped = fullname.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return usersList(page).getByRole("button", { name: new RegExp(escaped) });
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

async function readCsrf(context) {
  const cookie = (await context.cookies()).find((item) => item.name === "csrf_token");
  return cookie ? cookie.value : null;
}

test("typing, read receipts, replies, edit, delete, search, theme, profile, and authorization", async ({
  browser,
}) => {
  const suffix = unique("feat");
  const ALICE = { fullname: "Feature Alice", email: `alice.${suffix}@example.com` };
  const BOB = { fullname: "Feature Bob", email: `bob.${suffix}@example.com` };

  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  try {
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    await signup(pageA, ALICE);
    await signup(pageB, BOB);

    // Reload so each directory includes the other account.
    await pageA.reload();
    await pageB.reload();
    await expect(userButton(pageA, BOB.fullname)).toBeVisible();
    await expect(userButton(pageB, ALICE.fullname)).toBeVisible();

    await openConversation(pageA, BOB);
    await openConversation(pageB, ALICE);
    const logA = thread(pageA, BOB.fullname);
    const logB = thread(pageB, ALICE.fullname);

    // Send and check delivery/read status progression on A's own bubble.
    await sendMessage(pageA, "Hello feature test");
    await expect(logA.getByText("Hello feature test", { exact: true })).toHaveCount(1);
    const ownBubble = logA
      .locator("div.group")
      .filter({ hasText: "Hello feature test" })
      .first();
    await expect(ownBubble.getByLabel(/Message status: (Sent|Delivered|Read)/)).toBeVisible();
    await expect(logB.getByText("Hello feature test", { exact: true })).toBeVisible();
    await expect(logA.getByLabel("Message status: Read")).toBeVisible({ timeout: 15_000 });

    // Typing indicator appears for the peer and clears when the draft empties.
    const inputA = composer(pageA);
    await inputA.fill("typing something");
    await expect(logB.getByText(`${ALICE.fullname} is typing…`)).toBeVisible();
    await inputA.fill("");
    await expect(logB.getByText(`${ALICE.fullname} is typing…`)).toHaveCount(0);

    // Reply: B replies to A's message; both see the quoted snapshot.
    const aliceBubbleForB = logB
      .locator("div.group")
      .filter({ hasText: "Hello feature test" })
      .first();
    await aliceBubbleForB.hover();
    await aliceBubbleForB.getByRole("button", { name: "Reply to message" }).click();
    await expect(pageB.getByText("Replying to message")).toBeVisible();
    await sendMessage(pageB, "A reply from Bob");
    await expect(logB.getByText("A reply from Bob", { exact: true })).toHaveCount(1);
    await expect(logA.getByText("A reply from Bob", { exact: true })).toHaveCount(1);
    await expect(logB.getByText("Hello feature test", { exact: true })).toHaveCount(2);

    // Edit: A edits its own message; the edited marker reaches both clients.
    await ownBubble.hover();
    await ownBubble.getByRole("button", { name: "Edit message" }).click();
    await logA.getByLabel("Edit message").fill("Hello edited");
    await logA.getByRole("button", { name: "Save" }).click();
    await expect(logA.getByText("Hello edited", { exact: true })).toHaveCount(1);
    await expect(logA.getByText("· edited")).toBeVisible();
    await expect(logB.getByText("Hello edited", { exact: true })).toHaveCount(1);

    // Delete for everyone: A's own message becomes a tombstone for both.
    pageA.once("dialog", (dialog) => dialog.accept());
    const editedBubble = logA
      .locator("div.group")
      .filter({ has: pageA.getByText("Hello edited", { exact: true }) })
      .first();
    await editedBubble.hover();
    await editedBubble.getByRole("button", { name: "Delete message for everyone" }).click();
    await expect(logA.getByText("This message was deleted")).toBeVisible();
    await expect(logB.getByText("This message was deleted")).toBeVisible();

    // Delete for me: a message deleted by B stays visible for A.
    await sendMessage(pageA, "Delete me only");
    await expect(logB.getByText("Delete me only", { exact: true })).toBeVisible();
    const deleteOnlyForB = logB
      .locator("div.group")
      .filter({ hasText: "Delete me only" })
      .first();
    await deleteOnlyForB.hover();
    await deleteOnlyForB.getByRole("button", { name: "Delete message for me" }).click();
    await expect(logB.getByText("Delete me only", { exact: true })).toHaveCount(0);
    await expect(logA.getByText("Delete me only", { exact: true })).toHaveCount(1);

    // Sidebar conversation preview reflects the latest activity.
    const recent = pageA.getByRole("list", { name: "Recent conversations" });
    await expect(
      recent.getByRole("button", { name: new RegExp(`Open conversation with ${BOB.fullname}`) })
    ).toBeVisible();
    await expect(recent.getByText("You: Delete me only")).toBeVisible();

    // Message search finds the remaining message.
    await pageA.getByRole("button", { name: "Search messages" }).click();
    await pageA
      .getByPlaceholder(`Search messages with ${BOB.fullname}`)
      .fill("Delete me only");
    const results = pageA.getByRole("list", { name: "Message search results" });
    await expect(results.getByText("Delete me only", { exact: true })).toBeVisible();
    await pageA.getByRole("search").getByRole("button", { name: "Close message search" }).click();

    // Server-side authorization: the receiver cannot edit or delete-for-everyone
    // the sender's message.
    await sendMessage(pageA, "Server protected");
    const protectedBubble = logA
      .locator("div.group")
      .filter({ hasText: "Server protected" })
      .first();
    await expect(protectedBubble).toBeVisible();
    const protectedId = await pageA.evaluate(async (bobId) => {
      const res = await fetch(`/api/message/get/${bobId}`);
      const data = await res.json();
      const found = data.messages.find((item) => item.message === "Server protected");
      return found ? found._id : null;
    }, await pageB.evaluate(async () => (await fetch("/api/user/me")).json()).then((d) => d.user._id));
    expect(typeof protectedId).toBe("string");
    const csrfB = await readCsrf(contextB);
    expect(csrfB).toBeTruthy();
    const tamper = await pageB.evaluate(
      async ({ id, token }) => {
        const headers = { "Content-Type": "application/json", "x-csrf-token": token };
        const edit = await fetch(`/api/message/${id}`, {
          method: "PATCH",
          headers,
          body: JSON.stringify({ message: "hijacked" }),
        });
        const remove = await fetch(`/api/message/${id}?scope=everyone`, {
          method: "DELETE",
          headers,
        });
        return {
          editStatus: edit.status,
          editBody: await edit.json(),
          deleteStatus: remove.status,
          deleteBody: await remove.json(),
        };
      },
      { id: protectedId, token: csrfB }
    );
    expect(tamper.editStatus).toBe(403);
    expect(tamper.editBody.code).toBe("NOT_MESSAGE_OWNER");
    expect(tamper.deleteStatus).toBe(403);
    expect(tamper.deleteBody.code).toBe("NOT_MESSAGE_OWNER");
    await expect(logA.getByText("Server protected", { exact: true })).toHaveCount(1);

    // Theme toggle switches to light.
    await pageA.getByRole("button", { name: "Switch to light theme" }).click();
    await expect(pageA.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(pageA.locator("html")).toHaveClass(/theme-light/);

    // Profile settings: update name/privacy; chat state must stay intact.
    await pageA.getByRole("button", { name: "Open profile settings" }).click();
    const dialog = pageA.getByRole("dialog", { name: "Profile settings" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel("Full name")).toHaveValue(ALICE.fullname);
    await dialog.getByLabel("Full name").fill("Feature Alice Updated");
    await dialog.getByLabel("Show when I was last seen").uncheck();
    await dialog.getByRole("button", { name: "Save profile" }).click();
    await expect(pageA.getByText("Profile updated.")).toBeVisible();
    await expect(pageA.getByRole("heading", { level: 1, name: BOB.fullname })).toBeVisible();
    await dialog.getByRole("button", { name: "Close profile settings" }).click();
    await expect(dialog).toHaveCount(0);

    // Reload keeps the theme preference and the updated profile.
    await pageA.reload();
    await expect(pageA.getByRole("heading", { level: 1, name: "Chats" })).toBeVisible();
    await expect(pageA.locator("html")).toHaveAttribute("data-theme", "light");
    await pageA.getByRole("button", { name: "Open profile settings" }).click();
    await expect(
      pageA.getByRole("dialog", { name: "Profile settings" }).getByLabel("Full name")
    ).toHaveValue("Feature Alice Updated");
  } finally {
    await contextA.close();
    await contextB.close();
  }
});

test("mobile layout, back navigation, missed-message recovery, and outsider authorization", async ({
  browser,
}) => {
  const suffix = unique("mob");
  const ALICE = { fullname: "Mobile Alice", email: `malice.${suffix}@example.com` };
  const BOB = { fullname: "Mobile Bob", email: `mbob.${suffix}@example.com` };
  const CARA = { fullname: "Mobile Cara", email: `mcara.${suffix}@example.com` };

  const contextA = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const contextC = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    const pageC = await contextC.newPage();
    await signup(pageA, ALICE);
    await signup(pageB, BOB);
    await signup(pageC, CARA);
    await pageA.reload();
    await pageB.reload();
    await pageC.reload();
    await expect(userButton(pageA, BOB.fullname)).toBeVisible();
    await expect(userButton(pageC, ALICE.fullname)).toBeVisible();

    // Mobile: opening a conversation replaces the list; back returns to it.
    await openConversation(pageA, BOB);
    await expect(pageA.getByRole("button", { name: "Back to conversations" })).toBeVisible();
    await pageA.getByRole("button", { name: "Back to conversations" }).click();
    await expect(pageA.getByRole("heading", { level: 1, name: "Chats" })).toBeVisible();

    // Bob goes offline; Alice sends a message Bob misses; Bob reconnects and
    // receives it.
    await openConversation(pageA, BOB);
    await openConversation(pageB, ALICE);
    const logA = thread(pageA, BOB.fullname);
    const logB = thread(pageB, ALICE.fullname);
    const offlineBanner = "You are offline. Your draft is kept; sending resumes when you reconnect.";
    await contextB.setOffline(true);
    await expect(pageB.getByText(offlineBanner)).toBeVisible({ timeout: 20_000 });
    await sendMessage(pageA, "Missed while offline");
    await contextB.setOffline(false);
    await expect(logB.getByText("Missed while offline", { exact: true })).toBeVisible({
      timeout: 25_000,
    });
    await expect(pageB.getByText(offlineBanner)).toHaveCount(0, { timeout: 20_000 });
    await expect(logA.getByText("Missed while offline", { exact: true })).toHaveCount(1);

    // Capture the missed message id through Alice's thread endpoint.
    const meB = await pageB.evaluate(async () => (await fetch("/api/user/me")).json());
    const messageId = await pageA.evaluate(async (bobId) => {
      const res = await fetch(`/api/message/get/${bobId}`);
      const data = await res.json();
      const found = data.messages.find((item) => item.message === "Missed while offline");
      return found ? found._id : null;
    }, meB.user._id);
    expect(typeof messageId).toBe("string");

    // Cara (not a participant) cannot edit or delete the message.
    const csrfC = await readCsrf(contextC);
    expect(csrfC).toBeTruthy();
    const tamper = await pageC.evaluate(
      async ({ id, token }) => {
        const headers = { "Content-Type": "application/json", "x-csrf-token": token };
        const edit = await fetch(`/api/message/${id}`, {
          method: "PATCH",
          headers,
          body: JSON.stringify({ message: "hijacked" }),
        });
        const remove = await fetch(`/api/message/${id}?scope=everyone`, {
          method: "DELETE",
          headers,
        });
        return { editStatus: edit.status, deleteStatus: remove.status };
      },
      { id: messageId, token: csrfC }
    );
    expect(tamper.editStatus).toBe(403);
    expect(tamper.deleteStatus).toBe(404);
    await expect(logA.getByText("Missed while offline", { exact: true })).toHaveCount(1);
    await expect(logB.getByText("Missed while offline", { exact: true })).toHaveCount(1);
  } finally {
    await contextA.close();
    await contextB.close();
    await contextC.close();
  }
});
