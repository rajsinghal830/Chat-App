import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import {
  authHeaders,
  createTestContext,
  extractCookies,
  cookieHeaderFrom,
} from "./helpers.js";

let ctx;

before(async () => {
  ctx = await createTestContext();
}, { timeout: 180000 });

after(async () => {
  await ctx.close();
});

test("signup creates a user with hashed password and sets secure cookie attributes", async () => {
  const email = `Signup-${Date.now()}@Example.com`;
  const response = await request(ctx.baseUrl).post("/api/user/signup").send({
    fullname: "  Alice Example  ",
    email: `  ${email}  `,
    password: "password123",
    confirmPassword: "password123",
  });

  assert.equal(response.status, 201);
  assert.equal(response.body.message, "User created successfully");
  assert.equal(response.body.user.email, email.toLowerCase());
  assert.equal(response.body.user.fullname, "Alice Example");
  assert.deepEqual(Object.keys(response.body.user).sort(), ["_id", "email", "fullname"]);
  assert.equal(JSON.stringify(response.body).includes("password"), false);

  const setCookies = response.headers["set-cookie"] || [];
  const sessionCookie = setCookies.find((value) => value.startsWith("chatapp_session="));
  const csrfCookie = setCookies.find((value) => value.startsWith("csrf_token="));
  assert.ok(sessionCookie, "session cookie is set");
  assert.ok(csrfCookie, "csrf cookie is set");
  assert.match(sessionCookie, /HttpOnly/i);
  assert.match(sessionCookie, /SameSite=Strict/i);
  assert.match(sessionCookie, /Path=\//i);
  assert.match(sessionCookie, /Max-Age=604800/i);
  assert.doesNotMatch(sessionCookie, /Secure/i); // test env is not production HTTPS
  assert.doesNotMatch(csrfCookie, /HttpOnly/i);

  const stored = await ctx.User.findOne({ email: email.toLowerCase() }).select("+password");
  assert.ok(stored);
  assert.notEqual(stored.password, "password123");
  assert.match(stored.password, /^\$2[aby]\$/);
});

test("signup rejects duplicate emails case-insensitively and handles concurrent races", async () => {
  const email = `race-${Date.now()}@example.com`;
  const payload = { fullname: "Race User", email, password: "password123", confirmPassword: "password123" };

  const duplicateFirst = await request(ctx.baseUrl).post("/api/user/signup").send(payload);
  assert.equal(duplicateFirst.status, 201);

  const duplicate = await request(ctx.baseUrl)
    .post("/api/user/signup")
    .send({ ...payload, email: `  ${email.toUpperCase()} ` });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.code, "EMAIL_TAKEN");
  assert.equal(duplicate.body.error, "User already registered");

  const concurrentEmail = `concurrent-${Date.now()}@example.com`;
  const results = await Promise.all(
    Array.from({ length: 5 }, (_, index) =>
      request(ctx.baseUrl).post("/api/user/signup").send({
        fullname: `Concurrent ${index}`,
        email: concurrentEmail,
        password: "password123",
        confirmPassword: "password123",
      })
    )
  );
  const statuses = results.map((result) => result.status).sort();
  assert.deepEqual(statuses, [201, 409, 409, 409, 409]);
  const count = await ctx.User.countDocuments({ email: concurrentEmail });
  assert.equal(count, 1);
});

test("signup validates types, password limits, and bounded bodies", async () => {
  const valid = { fullname: "Valid", email: `valid-${Date.now()}@example.com`, password: "password123", confirmPassword: "password123" };

  const cases = [
    [{ ...valid, fullname: 123 }, 400],
    [{ ...valid, fullname: "   " }, 400],
    [{ ...valid, email: 42 }, 400],
    [{ ...valid, email: "not-an-email" }, 400],
    [{ ...valid, password: 12345678, confirmPassword: 12345678 }, 400],
    [{ ...valid, password: "short", confirmPassword: "short" }, 400],
    [{ ...valid, password: "password123", confirmPassword: "different123" }, 400],
    [{ ...valid, password: "😀".repeat(19), confirmPassword: "😀".repeat(19) }, 400], // 76 bytes > 72
    [{ ...valid, email: `${"a".repeat(250)}@example.com` }, 400],
    [[], 400],
  ];

  for (const [payload, expectedStatus] of cases) {
    const response = await request(ctx.baseUrl).post("/api/user/signup").send(payload);
    assert.equal(response.status, expectedStatus, `payload: ${JSON.stringify(payload).slice(0, 80)}`);
    assert.equal(typeof response.body.error, "string");
    assert.equal(typeof response.body.code, "string");
  }

  const malformed = await request(ctx.baseUrl)
    .post("/api/user/signup")
    .set("Content-Type", "application/json")
    .send('{"email":');
  assert.equal(malformed.status, 400);
  assert.equal(malformed.body.code, "INVALID_JSON");

  const oversized = await request(ctx.baseUrl)
    .post("/api/user/signup")
    .send({ ...valid, fullname: "x".repeat(20_000) });
  assert.equal(oversized.status, 413);
  assert.equal(oversized.body.code, "PAYLOAD_TOO_LARGE");
});

test("login returns the same generic 401 for unknown email and wrong password", async () => {
  const email = `login-${Date.now()}@example.com`;
  await request(ctx.baseUrl).post("/api/user/signup").send({
    fullname: "Login User",
    email,
    password: "password123",
    confirmPassword: "password123",
  });

  const wrongPassword = await request(ctx.baseUrl)
    .post("/api/user/login")
    .send({ email, password: "wrong-password" });
  const unknownEmail = await request(ctx.baseUrl)
    .post("/api/user/login")
    .send({ email: `missing-${Date.now()}@example.com`, password: "password123" });

  assert.equal(wrongPassword.status, 401);
  assert.equal(unknownEmail.status, 401);
  assert.equal(wrongPassword.body.error, "Invalid email or password");
  assert.equal(unknownEmail.body.error, "Invalid email or password");
  assert.equal(wrongPassword.body.code, "UNAUTHORIZED");
  assert.equal(unknownEmail.body.code, "UNAUTHORIZED");

  const normalized = await request(ctx.baseUrl)
    .post("/api/user/login")
    .send({ email: `  ${email.toUpperCase()}  `, password: "password123" });
  assert.equal(normalized.status, 200);
  assert.equal(normalized.body.user.email, email);

  const malformed = await request(ctx.baseUrl)
    .post("/api/user/login")
    .send({ email: ["a@b.com"], password: null });
  assert.equal(malformed.status, 400);
});

test("legacy uppercase email records can still log in and are normalized", async () => {
  const email = `legacy-${Date.now()}@example.com`;
  const upperEmail = email.toUpperCase();
  await ctx.User.create({
    fullname: "Legacy User",
    email: upperEmail,
    password: await (await import("bcryptjs")).default.hash("password123", 4),
  });
  // Simulate a legacy document stored before lowercase normalization.
  await ctx.User.collection.updateOne({ email: upperEmail.toLowerCase() }, { $set: { email: upperEmail } });

  const response = await request(ctx.baseUrl).post("/api/user/login").send({ email, password: "password123" });
  assert.equal(response.status, 200);
  assert.equal(response.body.user.email, email);
  const stored = await ctx.User.findById(response.body.user._id).lean();
  assert.equal(stored.email, email);
});

test("session cookies can be restored with /me; invalid, expired, and revoked sessions return 401", async () => {
  const signup = await ctx.signup({ email: `me-${Date.now()}@example.com` });
  assert.equal(signup.response.status, 201);

  const me = await request(ctx.baseUrl).get("/api/user/me").set("Cookie", signup.cookieHeader);
  assert.equal(me.status, 200);
  assert.deepEqual(me.body.user, signup.user);

  const anonymous = await request(ctx.baseUrl).get("/api/user/me");
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.body.code, "UNAUTHORIZED");

  const forged = await request(ctx.baseUrl)
    .get("/api/user/me")
    .set("Cookie", "chatapp_session=not-a-real-token");
  assert.equal(forged.status, 401);

  const { default: jwt } = await import("jsonwebtoken");
  const expiredToken = jwt.sign({ sub: signup.user._id, sid: "missing-session" }, ctx.config.jwtSecret, {
    algorithm: "HS256",
    expiresIn: -10,
  });
  const expired = await request(ctx.baseUrl)
    .get("/api/user/me")
    .set("Cookie", `chatapp_session=${expiredToken}`);
  assert.equal(expired.status, 401);

  // Expire the server-side session even though the JWT is still valid.
  await ctx.Session.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
  const serverExpired = await request(ctx.baseUrl)
    .get("/api/user/me")
    .set("Cookie", signup.cookieHeader);
  assert.equal(serverExpired.status, 401);
});

test("logout requires CSRF and a trusted origin, revokes the server session, and clears cookies", async () => {
  const signup = await ctx.signup({ email: `logout-${Date.now()}@example.com` });
  const headers = authHeaders(signup);

  const withoutCsrf = await request(ctx.baseUrl).post("/api/user/logout").set("Cookie", signup.cookieHeader);
  assert.equal(withoutCsrf.status, 403);
  assert.equal(withoutCsrf.body.code, "CSRF_INVALID");
  const stillValid = await request(ctx.baseUrl)
    .get("/api/user/me")
    .set("Cookie", signup.cookieHeader);
  assert.equal(stillValid.status, 200);

  const badOrigin = await request(ctx.baseUrl)
    .post("/api/user/logout")
    .set(headers)
    .set("Origin", "https://evil.example");
  assert.equal(badOrigin.status, 403);
  assert.equal(badOrigin.body.code, "ORIGIN_NOT_ALLOWED");

  const logout = await request(ctx.baseUrl)
    .post("/api/user/logout")
    .set(headers)
    .set("Origin", ctx.config.origins[0]);
  assert.equal(logout.status, 200);
  assert.equal(logout.body.message, "User logged out successfully");

  const cleared = logout.headers["set-cookie"] || [];
  const clearedSession = cleared.find((value) => value.startsWith("chatapp_session="));
  const clearedCsrf = cleared.find((value) => value.startsWith("csrf_token="));
  assert.ok(clearedSession);
  assert.ok(clearedCsrf);
  assert.match(clearedSession, /chatapp_session=;/);
  assert.match(clearedSession, /HttpOnly/i);
  assert.match(clearedSession, /SameSite=Strict/i);
  assert.match(clearedSession, /Path=\//i);
  assert.match(clearedSession, /Expires=Thu, 01 Jan 1970/i);

  const afterLogout = await request(ctx.baseUrl)
    .get("/api/user/me")
    .set("Cookie", signup.cookieHeader);
  assert.equal(afterLogout.status, 401);

  const stored = await ctx.Session.findOne({ user: signup.user._id }).lean();
  assert.ok(stored.revokedAt, "session is marked revoked in the database");
});

test("logout only revokes the current session; other sessions stay valid", async () => {
  const email = `multi-${Date.now()}@example.com`;
  const first = await ctx.signup({ email });
  const second = await ctx.login(email, "password123");
  assert.equal(second.response.status, 200);

  await request(ctx.baseUrl).post("/api/user/logout").set(authHeaders(first));
  const firstMe = await request(ctx.baseUrl).get("/api/user/me").set("Cookie", first.cookieHeader);
  const secondMe = await request(ctx.baseUrl).get("/api/user/me").set("Cookie", second.cookieHeader);
  assert.equal(firstMe.status, 401);
  assert.equal(secondMe.status, 200);
});

test("allUsers returns only public fields, supports search and cursor pagination", async () => {
  const suffix = `${Date.now()}`;
  const viewer = await ctx.signup({ fullname: "Viewer", email: `viewer-${suffix}@example.com` });
  const first = await ctx.signup({ fullname: "Zeta Searchable", email: `alpha-${suffix}@example.com` });
  const second = await ctx.signup({ fullname: "Beta Person", email: `zeta-${suffix}@example.com` });
  const third = await ctx.signup({ fullname: "Gamma Other", email: `gamma-${suffix}@example.com` });

  const headers = authHeaders(viewer);
  const pageOne = await request(ctx.baseUrl).get("/api/user/allusers?limit=2").set(headers);
  assert.equal(pageOne.status, 200);
  assert.equal(pageOne.body.users.length, 2);
  assert.equal(pageOne.body.hasMore, true);
  assert.equal(typeof pageOne.body.nextCursor, "string");
  for (const user of pageOne.body.users) {
    assert.deepEqual(Object.keys(user).sort(), ["_id", "email", "fullname"]);
    assert.notEqual(user._id, viewer.user._id);
  }

  const pageTwo = await request(ctx.baseUrl)
    .get(`/api/user/allusers?limit=2&cursor=${pageOne.body.nextCursor}`)
    .set(headers);
  assert.equal(pageTwo.status, 200);
  const pageOneIds = new Set(pageOne.body.users.map((user) => user._id));
  for (const user of pageTwo.body.users) {
    assert.equal(pageOneIds.has(user._id), false, "pages do not overlap");
  }

  const searchName = await request(ctx.baseUrl)
    .get(`/api/user/allusers?search=${encodeURIComponent("searchable")}`)
    .set(headers);
  assert.equal(searchName.status, 200);
  assert.deepEqual(searchName.body.users.map((user) => user._id), [first.user._id]);

  const searchEmail = await request(ctx.baseUrl)
    .get(`/api/user/allusers?search=${encodeURIComponent(`zeta-${suffix}`)}`)
    .set(headers);
  assert.equal(searchEmail.status, 200);
  assert.deepEqual(searchEmail.body.users.map((user) => user._id), [second.user._id]);

  const regexInjection = await request(ctx.baseUrl)
    .get(`/api/user/allusers?search=${encodeURIComponent(".*")}`)
    .set(headers);
  assert.equal(regexInjection.status, 200);
  assert.equal(regexInjection.body.users.length, 0);

  const invalidCursor = await request(ctx.baseUrl).get("/api/user/allusers?cursor=bad").set(headers);
  assert.equal(invalidCursor.status, 400);
  assert.equal(invalidCursor.body.code, "INVALID_CURSOR");

  const arraySearch = await request(ctx.baseUrl).get("/api/user/allusers?search=a&search=b").set(headers);
  assert.equal(arraySearch.status, 400);

  const anonymous = await request(ctx.baseUrl).get("/api/user/allusers");
  assert.equal(anonymous.status, 401);

  assert.ok(third.user._id);
});

test("CSRF token can be refreshed and matches the readable cookie", async () => {
  const signup = await ctx.signup({ email: `csrf-${Date.now()}@example.com` });
  const response = await request(ctx.baseUrl).get("/api/user/csrf").set("Cookie", signup.cookieHeader);
  assert.equal(response.status, 200);
  const cookies = extractCookies(response);
  assert.equal(cookies.csrf_token, response.body.csrfToken);
  assert.ok(response.body.csrfToken.length >= 32);
  const combined = cookieHeaderFrom({ ...signup.cookies, ...cookies });
  const me = await request(ctx.baseUrl).get("/api/user/me").set("Cookie", combined);
  assert.equal(me.status, 200);
});
