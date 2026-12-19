import mongoose from "mongoose";

export async function connectDatabase(config, { monitorCommands = false } = {}) {
  // Fail fast instead of buffering queries when MongoDB is unavailable so the
  // API can return a distinct 503 and /readyz reflects the real state.
  mongoose.set("bufferCommands", false);
  mongoose.set("strictQuery", true);

  await mongoose.connect(config.mongoUri, {
    serverSelectionTimeoutMS: config.mongodbServerSelectionTimeoutMs,
    maxPoolSize: config.mongodbMaxPoolSize,
    minPoolSize: config.mongodbMinPoolSize,
    maxConnecting: config.mongodbMaxConnecting,
    // Command monitoring is only enabled by the isolated benchmark server.
    ...(monitorCommands ? { monitorCommands: true } : {}),
    // Keep write acknowledgement at the MongoDB driver default (w: majority on
    // replica sets, w: 1 on standalone) so durability is not weakened.
  });
  return mongoose.connection;
}

export async function disconnectDatabase() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}
