let ioInstance = null;

export function setIo(io) {
  ioInstance = io;
}

export function getIo() {
  return ioInstance;
}

export function userRoom(userId) {
  return `user:${String(userId)}`;
}

export function sessionRoom(sessionId) {
  return `session:${String(sessionId)}`;
}

export function emitToUser(userId, event, payload) {
  if (!ioInstance) return;
  ioInstance.to(userRoom(userId)).emit(event, payload);
}

export function disconnectSession(sessionId, reason = "session_revoked") {
  if (!ioInstance) return;
  const room = sessionRoom(sessionId);
  ioInstance.to(room).emit("sessionRevoked", { reason });
  ioInstance.in(room).disconnectSockets(true);
}
