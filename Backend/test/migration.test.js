import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { createTestContext } from "./helpers.js";
import { runConversationMigration, verifyConversationMigration } from "../scripts/migrate-conversations.js";

let ctx;
let conversations;
let messages;
let checkpoints;

const ids = {
  u1: new mongoose.Types.ObjectId("650000000000000000000001"),
  u2: new mongoose.Types.ObjectId("650000000000000000000002"),
  u3: new mongoose.Types.ObjectId("650000000000000000000003"),
  u4: new mongoose.Types.ObjectId("650000000000000000000004"),
  m1: new mongoose.Types.ObjectId("660000000000000000000001"),
  m2: new mongoose.Types.ObjectId("660000000000000000000002"),
  m3: new mongoose.Types.ObjectId("660000000000000000000003"),
  m4: new mongoose.Types.ObjectId("660000000000000000000004"),
  m5: new mongoose.Types.ObjectId("660000000000000000000005"),
  c1: new mongoose.Types.ObjectId("640000000000000000000001"),
  c2: new mongoose.Types.ObjectId("640000000000000000000002"),
  c3: new mongoose.Types.ObjectId("640000000000000000000003"),
};

function at(minute) {
  return new Date(Date.UTC(2026, 0, 1, 0, minute, 0));
}

function legacyMessage(id, senderId, receiverId, text, minute) {
  return {
    _id: id,
    senderId,
    receiverId,
    message: text,
    createdAt: at(minute),
    updatedAt: at(minute),
  };
}

before(async () => {
  ctx = await createTestContext();
  conversations = mongoose.connection.collection("conversations");
  messages = mongoose.connection.collection("messages");
  checkpoints = mongoose.connection.collection("migration_checkpoints");

  await messages.insertMany([
    legacyMessage(ids.m1, ids.u1, ids.u2, "legacy m1", 1),
    legacyMessage(ids.m2, ids.u2, ids.u1, "legacy m2", 2),
    legacyMessage(ids.m3, ids.u1, ids.u2, "legacy m3", 3),
    legacyMessage(ids.m4, ids.u2, ids.u1, "orphan m4", 4),
    legacyMessage(ids.m5, ids.u3, ids.u4, "legacy m5", 5),
  ]);

  // Two legacy conversation docs for the same pair with a duplicated reference (m1, m2),
  // plus a separate pair. None of them have pairKey or message back-references.
  await conversations.insertMany([
    { _id: ids.c1, members: [ids.u1, ids.u2], messages: [ids.m1, ids.m2, ids.m1], createdAt: at(0), updatedAt: at(0) },
    { _id: ids.c2, members: [ids.u2, ids.u1], messages: [ids.m2, ids.m3], createdAt: at(0), updatedAt: at(0) },
    { _id: ids.c3, members: [ids.u3, ids.u4], messages: [ids.m5], createdAt: at(0), updatedAt: at(0) },
  ]);
}, { timeout: 180000 });

after(async () => {
  await ctx.close();
});

test("dry-run reports duplicates and legacy records without modifying any data", async () => {
  const result = await runConversationMigration({
    connection: mongoose.connection,
    dryRun: true,
    batchSize: 1,
  });

  assert.equal(result.dryRun, true);
  assert.equal(result.verification, null);
  assert.equal(result.stats.pairsProcessed, 2);
  assert.equal(result.stats.duplicateConversationsRemoved, 1);
  assert.equal(result.stats.legacyReferencesSeen, 6);
  assert.equal(result.stats.duplicateReferencesDropped, 2);
  assert.equal(result.stats.orphanMessagesLinked, 5);

  // Nothing was written.
  assert.equal(await conversations.countDocuments({}), 3);
  const c1 = await conversations.findOne({ _id: ids.c1 });
  assert.deepEqual(c1.messages.map(String), [String(ids.m1), String(ids.m2), String(ids.m1)]);
  assert.equal(c1.pairKey, undefined);
  assert.equal(await messages.countDocuments({ conversationId: { $exists: true } }), 0);
  assert.equal(await checkpoints.countDocuments({}), 0);
});

test("apply canonicalizes pairs, preserves all unique history, links orphans, and verifies", async () => {
  const result = await runConversationMigration({
    connection: mongoose.connection,
    dryRun: false,
    batchSize: 1,
  });

  assert.equal(result.dryRun, false);
  assert.equal(result.verification.ok, true, JSON.stringify(result.verification));
  assert.deepEqual(result.verification.checks, {
    conversationsMissingPairKey: 0,
    invalidConversationMembers: 0,
    duplicatePairKeyGroups: 0,
    messagesMissingConversationId: 0,
    legacyMessageArraysRemaining: 0,
    messagesPointingToMissingConversation: 0,
  });
  assert.deepEqual(result.verification.totals, { conversations: 2, messages: 5 });
  assert.equal(result.stats.referencesLinked, 4);
  assert.equal(result.stats.orphanMessagesLinked, 1);

  const pairOneKey = [ids.u1, ids.u2].map(String).sort().join(":");
  const pairOneDocs = await conversations.find({ members: { $all: [ids.u1, ids.u2], $size: 2 } }).toArray();
  assert.equal(pairOneDocs.length, 1);
  const canonical = pairOneDocs[0];
  assert.equal(String(canonical._id), String(ids.c1));
  assert.equal(canonical.pairKey, pairOneKey);
  assert.deepEqual(canonical.members.map(String), [String(ids.u1), String(ids.u2)]);
  assert.equal(canonical.messages, undefined);
  assert.equal(canonical.lastMessageAt.getTime(), at(4).getTime());
  assert.equal(await conversations.countDocuments({ _id: ids.c2 }), 0);

  const pairTwoKey = [ids.u3, ids.u4].map(String).sort().join(":");
  const pairTwo = await conversations.findOne({ pairKey: pairTwoKey });
  assert.ok(pairTwo);
  assert.equal(String(pairTwo._id), String(ids.c3));
  assert.equal(pairTwo.lastMessageAt.getTime(), at(5).getTime());
  assert.equal(pairTwo.messages, undefined);

  // All five messages are preserved with original ids/content and linked to their canonical conversation.
  const stored = await messages.find({}).sort({ createdAt: 1 }).toArray();
  assert.equal(stored.length, 5);
  assert.deepEqual(
    stored.map((message) => [String(message._id), message.message]),
    [
      [String(ids.m1), "legacy m1"],
      [String(ids.m2), "legacy m2"],
      [String(ids.m3), "legacy m3"],
      [String(ids.m4), "orphan m4"],
      [String(ids.m5), "legacy m5"],
    ]
  );
  for (const message of stored) {
    assert.ok(message.conversationId, `${message.message} has a conversationId`);
    assert.equal(message.clientMessageId, null);
    assert.equal(message.readAt, null);
  }
  assert.equal(String(stored.find((m) => String(m._id) === String(ids.m4)).conversationId), String(canonical._id));
  assert.equal(String(stored.find((m) => String(m._id) === String(ids.m5)).conversationId), String(pairTwo._id));

  const checkpoint = await checkpoints.findOne({ _id: "conversations_v1" });
  assert.ok(checkpoint.completedAt);
  assert.equal(checkpoint.verificationOk, true);
  assert.equal(checkpoint.lastConversationId, null);
});

test("migration is idempotent when run again", async () => {
  const result = await runConversationMigration({
    connection: mongoose.connection,
    dryRun: false,
    batchSize: 2,
  });
  assert.equal(result.verification.ok, true);
  assert.deepEqual(result.verification.totals, { conversations: 2, messages: 5 });
  assert.equal(result.stats.duplicateConversationsRemoved, 0);
  assert.equal(result.stats.orphanMessagesLinked, 0);
  assert.equal(await messages.countDocuments({}), 5);
  assert.equal(await conversations.countDocuments({}), 2);
});

test("an interrupted run resumes from its checkpoint and a rerun completes verification", async () => {
  const u5 = new mongoose.Types.ObjectId("650000000000000000000005");
  const u6 = new mongoose.Types.ObjectId("650000000000000000000006");
  const u7 = new mongoose.Types.ObjectId("650000000000000000000007");
  const u8 = new mongoose.Types.ObjectId("650000000000000000000008");
  const m6 = new mongoose.Types.ObjectId("660000000000000000000006");
  const m7 = new mongoose.Types.ObjectId("660000000000000000000007");
  const c4 = new mongoose.Types.ObjectId("640000000000000000000004");
  const c5 = new mongoose.Types.ObjectId("640000000000000000000005");

  await messages.insertMany([
    legacyMessage(m6, u5, u6, "resume m6", 6),
    legacyMessage(m7, u7, u8, "resume m7", 7),
  ]);
  await conversations.insertMany([
    { _id: c4, members: [u5, u6], messages: [m6], createdAt: at(0), updatedAt: at(0) },
    { _id: c5, members: [u7, u8], messages: [m7], createdAt: at(0), updatedAt: at(0) },
  ]);

  // Simulate a checkpoint saved after c4 was processed before the process stopped.
  await checkpoints.insertOne({
    _id: "resume-checkpoint",
    lastConversationId: String(c4),
    lastMessageId: null,
  });

  const partial = await runConversationMigration({
    connection: mongoose.connection,
    dryRun: false,
    batchSize: 1,
    checkpointId: "resume-checkpoint",
  });
  // c4 was skipped by the checkpoint, so legacy state remains and verification reports it.
  assert.equal(partial.verification.ok, false);
  assert.equal(partial.verification.checks.conversationsMissingPairKey, 1);
  assert.equal(partial.verification.checks.legacyMessageArraysRemaining, 1);
  const stillLegacy = await conversations.findOne({ _id: c4 });
  assert.deepEqual(stillLegacy.messages.map(String), [String(m6)]);
  const migratedC5 = await conversations.findOne({ pairKey: [u7, u8].map(String).sort().join(":") });
  assert.ok(migratedC5);
  assert.equal(migratedC5.messages, undefined);

  // Re-running picks up the remaining legacy conversation and finishes cleanly.
  const complete = await runConversationMigration({
    connection: mongoose.connection,
    dryRun: false,
    batchSize: 1,
    checkpointId: "resume-checkpoint",
  });
  assert.equal(complete.verification.ok, true, JSON.stringify(complete.verification));
  assert.equal(await conversations.countDocuments({ _id: c4 }), 0);
  assert.equal(await messages.countDocuments({}), 7);
  const finalVerify = await verifyConversationMigration(mongoose.connection);
  assert.equal(finalVerify.ok, true);
});

test("migration requires an explicit URI when no connection is supplied", async () => {
  await assert.rejects(() => runConversationMigration({ dryRun: true }), /MONGODB_URI is required/);
});
