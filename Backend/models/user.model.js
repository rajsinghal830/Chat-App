import mongoose from "mongoose";

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const PASSWORD_MIN_LENGTH = 8;
// bcrypt only uses the first 72 bytes; reject longer inputs instead of truncating silently.
export const PASSWORD_MAX_BYTES = 72;

const userSchema = new mongoose.Schema(
  {
    fullname: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 80,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 254,
    },
    password: {
      type: String,
      required: true,
      select: false,
    },
    lastSeenAt: {
      type: Date,
      default: null,
    },
    showLastSeen: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete ret.password;
        delete ret.__v;
        return ret;
      },
    },
  }
);


export function toPublicUser(user) {
  if (!user) return null;
  return {
    _id: String(user._id),
    fullname: user.fullname,
    email: user.email,
  };
}

function isoOrNull(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// Adds privacy-aware presence metadata for lists and profiles. A user who
// disabled last-seen visibility never exposes the timestamp to other users.
export function toPublicProfile(user, { includeHiddenLastSeen = false } = {}) {
  if (!user) return null;
  const showLastSeen = user.showLastSeen !== false;
  return {
    ...toPublicUser(user),
    showLastSeen,
    lastSeenAt:
      showLastSeen || includeHiddenLastSeen
        ? isoOrNull(user.lastSeenAt)
        : null,
  };
}

const User = mongoose.model("User", userSchema);
export default User;
