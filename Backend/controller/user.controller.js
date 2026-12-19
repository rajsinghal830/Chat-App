import bcrypt from "bcryptjs";
import User, {
  EMAIL_PATTERN,
  PASSWORD_MAX_BYTES,
  PASSWORD_MIN_LENGTH,
  toPublicProfile,
  toPublicUser,
} from "../models/user.model.js";
import Session from "../models/session.model.js";
import { getConfig } from "../config/env.js";
import { createSession, revokeSession, verifySessionToken } from "../lib/session.js";
import {
  clearSessionCookie,
  setCsrfCookie,
  setSessionCookie,
} from "../lib/cookies.js";
import {
  asyncHandler,
  badRequest,
  conflict,
  unauthorized,
} from "../lib/errors.js";
import {
  escapeRegex,
  isPlainObject,
  isValidObjectId,
  normalizeEmail,
  parseBoundedInt,
  readString,
} from "../lib/validate.js";
import { disconnectSession } from "../lib/realtime.js";

const BCRYPT_ROUNDS = 10;
const INVALID_CREDENTIALS_MESSAGE = "Invalid email or password";
let dummyPasswordHash = null;

function getDummyPasswordHash() {
  if (!dummyPasswordHash) {
    dummyPasswordHash = bcrypt.hashSync("timing-equalization-placeholder", BCRYPT_ROUNDS);
  }
  return dummyPasswordHash;
}

function validateSignupInput(body) {
  if (!isPlainObject(body)) {
    throw badRequest("INVALID_BODY", "Request body must be a JSON object");
  }

  const fullname = readString(body.fullname);
  if (typeof fullname !== "string") {
    throw badRequest("INVALID_FULLNAME", "Full name is required");
  }
  const trimmedName = fullname.trim();
  if (trimmedName.length < 1 || trimmedName.length > 80) {
    throw badRequest("INVALID_FULLNAME", "Full name must be between 1 and 80 characters");
  }

  const rawEmail = readString(body.email);
  if (typeof rawEmail !== "string" || rawEmail.length > 254) {
    throw badRequest("INVALID_EMAIL", "A valid email address is required");
  }
  const email = normalizeEmail(rawEmail);
  if (!EMAIL_PATTERN.test(email)) {
    throw badRequest("INVALID_EMAIL", "A valid email address is required");
  }

  const password = readString(body.password);
  const confirmPassword = readString(body.confirmPassword);
  if (typeof password !== "string" || typeof confirmPassword !== "string") {
    throw badRequest("INVALID_PASSWORD", "Password is required");
  }
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw badRequest("INVALID_PASSWORD", `Password must be at least ${PASSWORD_MIN_LENGTH} characters`);
  }
  if (Buffer.byteLength(password, "utf8") > PASSWORD_MAX_BYTES) {
    throw badRequest("INVALID_PASSWORD", `Password must be at most ${PASSWORD_MAX_BYTES} bytes`);
  }
  if (password !== confirmPassword) {
    throw badRequest("PASSWORD_MISMATCH", "Passwords do not match");
  }

  return { fullname: trimmedName, email, password };
}

function validateLoginInput(body) {
  if (!isPlainObject(body)) {
    throw badRequest("INVALID_BODY", "Request body must be a JSON object");
  }
  const rawEmail = readString(body.email);
  const password = readString(body.password);
  if (typeof rawEmail !== "string" || typeof password !== "string") {
    throw badRequest("INVALID_CREDENTIALS_FORMAT", "Email and password must be strings");
  }
  const email = normalizeEmail(rawEmail);
  if (email.length === 0 || email.length > 254 || !EMAIL_PATTERN.test(email)) {
    throw badRequest("INVALID_EMAIL", "A valid email address is required");
  }
  if (password.length === 0 || Buffer.byteLength(password, "utf8") > PASSWORD_MAX_BYTES) {
    throw badRequest("INVALID_PASSWORD", "Password is invalid");
  }
  return { email, password };
}

async function findUserByNormalizedEmail(email) {
  let user = await User.findOne({ email }).select("+password");
  if (user) return user;

  // Preserve login for legacy records that were saved before email normalization.
  user = await User.findOne({ email: new RegExp(`^${escapeRegex(email)}$`, "i") }).select("+password");
  if (user && user.email !== email) {
    try {
      await User.updateOne({ _id: user._id }, { $set: { email } });
      user.email = email;
    } catch {
      // A concurrent signup may own the normalized address; authentication still works.
    }
  }
  return user;
}

async function issueSession(user, req, res) {
  const config = getConfig();
  const { token } = await createSession(user, config, req);
  setSessionCookie(res, config, token);
  setCsrfCookie(res, config);
}

export const signup = asyncHandler(async (req, res) => {
  const { fullname, email, password } = validateSignupInput(req.body);

  const existing = await User.findOne({ email }).select("_id").lean();
  if (existing) {
    throw conflict("EMAIL_TAKEN", "User already registered");
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  let newUser;
  try {
    newUser = await User.create({ fullname, email, password: passwordHash });
  } catch (error) {
    // Covers the race where two signups pass the existence check at the same time.
    if (error?.code === 11000) {
      throw conflict("EMAIL_TAKEN", "User already registered");
    }
    throw error;
  }

  await issueSession(newUser, req, res);
  res.status(201).json({
    message: "User created successfully",
    user: toPublicUser(newUser),
  });
});

export const login = asyncHandler(async (req, res) => {
  const { email, password } = validateLoginInput(req.body);

  const user = await findUserByNormalizedEmail(email);
  if (!user) {
    // Keep timing similar to a real comparison and never reveal whether the email exists.
    await bcrypt.compare(password, getDummyPasswordHash());
    throw unauthorized(INVALID_CREDENTIALS_MESSAGE);
  }

  const isMatch = await bcrypt.compare(password, user.password);
  if (!isMatch) {
    throw unauthorized(INVALID_CREDENTIALS_MESSAGE);
  }

  await issueSession(user, req, res);
  res.status(200).json({
    message: "User logged in successfully",
    user: toPublicUser(user),
  });
});

export const logout = asyncHandler(async (req, res) => {
  const config = getConfig();
  const token = req.cookies?.[config.cookieName];

  let session = null;
  try {
    session = await verifySessionToken(token, config);
  } catch (error) {
    // Database outage is surfaced as 503; malformed/expired tokens simply clear cookies.
    if (error?.status === 503) throw error;
    session = null;
  }

  if (session) {
    await revokeSession(session.sessionId);
    disconnectSession(session.sessionId);
  }

  clearSessionCookie(res, config);
  res.clearCookie(config.csrfCookieName, {
    sameSite: "strict",
    path: "/",
    httpOnly: false,
    secure: config.isProduction,
  });
  res.status(200).json({ message: "User logged out successfully" });
});

export const me = asyncHandler(async (req, res) => {
  res.status(200).json({ user: req.user });
});

export const getProfile = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id)
    .select("fullname email showLastSeen lastSeenAt")
    .lean();
  res.status(200).json({ user: toPublicProfile(user, { includeHiddenLastSeen: true }) });
});

export const updateProfile = asyncHandler(async (req, res) => {
  if (!isPlainObject(req.body)) {
    throw badRequest("INVALID_BODY", "Request body must be a JSON object");
  }
  const updates = {};

  if (req.body.fullname !== undefined) {
    const rawFullname = readString(req.body.fullname);
    if (typeof rawFullname !== "string") {
      throw badRequest("INVALID_FULLNAME", "Full name must be a string");
    }
    const fullname = rawFullname.trim();
    if (fullname.length < 1 || fullname.length > 80) {
      throw badRequest("INVALID_FULLNAME", "Full name must be between 1 and 80 characters");
    }
    updates.fullname = fullname;
  }

  if (req.body.showLastSeen !== undefined) {
    if (typeof req.body.showLastSeen !== "boolean") {
      throw badRequest("INVALID_SHOW_LAST_SEEN", "showLastSeen must be a boolean");
    }
    updates.showLastSeen = req.body.showLastSeen;
  }

  if (Object.keys(updates).length === 0) {
    throw badRequest("NO_PROFILE_CHANGES", "No supported profile fields were provided");
  }

  const user = await User.findByIdAndUpdate(req.user._id, { $set: updates }, { new: true })
    .select("fullname email showLastSeen lastSeenAt")
    .lean();
  res.status(200).json({ user: toPublicProfile(user, { includeHiddenLastSeen: true }) });
});

export const changePassword = asyncHandler(async (req, res) => {
  if (!isPlainObject(req.body)) {
    throw badRequest("INVALID_BODY", "Request body must be a JSON object");
  }
  const currentPassword = readString(req.body.currentPassword);
  const newPassword = readString(req.body.newPassword);
  const confirmPassword = readString(req.body.confirmPassword);
  if (
    typeof currentPassword !== "string" ||
    typeof newPassword !== "string" ||
    typeof confirmPassword !== "string"
  ) {
    throw badRequest("INVALID_PASSWORD", "Current and new passwords are required");
  }
  if (currentPassword.length === 0 || Buffer.byteLength(currentPassword, "utf8") > PASSWORD_MAX_BYTES) {
    throw badRequest("INVALID_PASSWORD", "Current password is invalid");
  }
  if (newPassword.length < PASSWORD_MIN_LENGTH) {
    throw badRequest("INVALID_PASSWORD", `Password must be at least ${PASSWORD_MIN_LENGTH} characters`);
  }
  if (Buffer.byteLength(newPassword, "utf8") > PASSWORD_MAX_BYTES) {
    throw badRequest("INVALID_PASSWORD", `Password must be at most ${PASSWORD_MAX_BYTES} bytes`);
  }
  if (newPassword !== confirmPassword) {
    throw badRequest("PASSWORD_MISMATCH", "Passwords do not match");
  }

  const user = await User.findById(req.user._id).select("+password");
  if (!user) {
    throw unauthorized("Invalid or expired session");
  }
  const matches = await bcrypt.compare(currentPassword, user.password);
  if (!matches) {
    throw badRequest("CURRENT_PASSWORD_INCORRECT", "Current password is incorrect");
  }

  user.password = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
  await user.save();

  // Keep the current session, revoke every other session and disconnect its tabs.
  const otherSessions = await Session.find({
    user: req.user._id,
    _id: { $ne: req.sessionId },
    revokedAt: null,
  })
    .select("_id")
    .lean();
  if (otherSessions.length > 0) {
    const revokedAt = new Date();
    await Session.updateMany(
      { _id: { $in: otherSessions.map((session) => session._id) }, revokedAt: null },
      { $set: { revokedAt } }
    );
    for (const session of otherSessions) disconnectSession(String(session._id));
  }

  res.status(200).json({
    message: "Password changed successfully",
    revokedSessions: otherSessions.length,
  });
});

export const csrfToken = asyncHandler(async (_req, res) => {
  const config = getConfig();
  const token = setCsrfCookie(res, config);
  res.status(200).json({ csrfToken: token });
});

export const allUsers = asyncHandler(async (req, res) => {
  const config = getConfig();
  const loggedInUserId = req.user._id;

  const rawSearch = req.query.search;
  if (rawSearch !== undefined && typeof rawSearch !== "string") {
    throw badRequest("INVALID_SEARCH", "Search must be a string");
  }
  const search = (rawSearch || "").trim();
  if (search.length > 100) {
    throw badRequest("INVALID_SEARCH", "Search must be at most 100 characters");
  }

  const rawCursor = req.query.cursor;
  if (rawCursor !== undefined && (typeof rawCursor !== "string" || !isValidObjectId(rawCursor))) {
    throw badRequest("INVALID_CURSOR", "Invalid pagination cursor");
  }

  const limit = parseBoundedInt(
    req.query.limit,
    config.userPageSize,
    1,
    config.userMaxPageSize
  );

  const filter = {
    _id: { $ne: loggedInUserId },
  };
  if (rawCursor) {
    filter._id.$gt = rawCursor;
  }
  if (search.length > 0) {
    const pattern = new RegExp(escapeRegex(search), "i");
    filter.$or = [{ fullname: pattern }, { email: pattern }];
  }

  const docs = await User.find(filter)
    .select("fullname email")
    .sort({ _id: 1 })
    .limit(limit + 1)
    .lean();

  const hasMore = docs.length > limit;
  const page = hasMore ? docs.slice(0, limit) : docs;
  const last = page[page.length - 1];

  res.status(200).json({
    users: page.map(toPublicUser),
    nextCursor: hasMore && last ? String(last._id) : null,
    hasMore,
  });
});
