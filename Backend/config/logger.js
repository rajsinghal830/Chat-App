const SENSITIVE_KEY_PATTERN =
  /^(password|confirmpassword|token|authorization|cookie|set-cookie|jwt|jwt_token|mongodb_uri|secret|message|messages|users|email|fullname|clientmessageid|csrftoken)$/i;

export function summarizeError(error) {
  if (!error || typeof error !== "object") return undefined;
  return {
    name: error.name || "Error",
    code: error.code,
    status: error.status || error.statusCode,
  };
}

function redactFields(fields = {}) {
  const safe = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      safe[key] = "[redacted]";
    } else if (key === "error" && value && typeof value === "object") {
      safe.error = summarizeError(value);
    } else if (key === "error" && typeof value === "string") {
      // Only our own static error codes/messages are passed as strings.
      safe.error = value.slice(0, 120);
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      safe[key] = redactFields(value);
    } else if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      safe[key] = value;
    }
  }
  return safe;
}

function write(level, event, fields) {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    event,
    ...redactFields(fields),
  };
  const line = JSON.stringify(entry);
  if (level === "error") {
    process.stderr.write(`${line}\n`);
  } else {
    process.stdout.write(`${line}\n`);
  }
}

export const logger = {
  info(event, fields) {
    write("info", event, fields);
  },
  warn(event, fields) {
    write("warn", event, fields);
  },
  error(event, fields) {
    write("error", event, fields);
  },
  debug(event, fields) {
    if (process.env.NODE_ENV !== "production") {
      write("debug", event, fields);
    }
  },
};
