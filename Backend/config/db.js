import mongoose from "mongoose";

export async function connectDatabase(config) {
  // Fail fast instead of buffering queries when MongoDB is unavailable so the
  // API can return a distinct 503 and /readyz reflects the real state.
  mongoose.set("bufferCommands", false);
  mongoose.set("strictQuery", true);

  await mongoose.connect(config.mongoUri, {
    serverSelectionTimeoutMS: config.mongodbServerSelectionTimeoutMs,
  });
  return mongoose.connection;
}

export async function disconnectDatabase() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}
