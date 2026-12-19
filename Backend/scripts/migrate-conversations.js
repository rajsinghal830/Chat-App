import mongoose from "mongoose";
import { pathToFileURL } from "node:url";
import { canonicalPair } from "../models/conversation.model.js";
import { isValidObjectId } from "../lib/validate.js";

const CHECKPOINT_ID = "conversations_v1";

function toObjectId(value) {
  const text = String(value);
  if (!isValidObjectId(text)) return null;
  return new mongoose.Types.ObjectId(text);
}

function compareIds(a, b) {
  return String(a._id).localeCompare(String(b._id));
}

function emptyStats() {
  return {
    pairsProcessed: 0,
    conversationsCanonicalized: 0,
    duplicateConversationsRemoved: 0,
    legacyReferencesSeen: 0,
    duplicateReferencesDropped: 0,
    referencesLinked: 0,
    orphanMessagesLinked: 0,
    messagesNormalized: 0,
    skippedConversations: 0,
  };
}

async function ensureConversationForPair(conversations, members, pairKey) {
  let conversation = await conversations.findOne({ pairKey });
  if (conversation) return conversation;

  const now = new Date();
  try {
    await conversations.updateOne(
      { pairKey },
      {
        $setOnInsert: {
          members: members.map((id) => new mongoose.Types.ObjectId(id)),
          pairKey,
          lastMessageAt: null,
          createdAt: now,
          updatedAt: now,
        },
      },
      { upsert: true }
    );
  } catch (error) {
    if (error?.code !== 11000) throw error;
  }
  conversation = await conversations.findOne({ pairKey });
  return conversation;
}

async function processPair({ conversations, messages, a, b, dryRun, stats, seenPairs }) {
  const pair = canonicalPair(a, b);

  if (dryRun) {
    if (seenPairs.has(pair.pairKey)) return;
    seenPairs.add(pair.pairKey);
    stats.pairsProcessed += 1;
  }

  const aObjectId = new mongoose.Types.ObjectId(a);
  const bObjectId = new mongoose.Types.ObjectId(b);
  const related = await conversations
    .find({
      $or: [
        { pairKey: pair.pairKey },
        { members: { $all: [aObjectId, bObjectId], $size: 2 } },
      ],
    })
    .toArray();

  if (related.length === 0) return null;

  const canonical = related.find((doc) => doc.pairKey === pair.pairKey) || [...related].sort(compareIds)[0];
  const duplicates = related.filter((doc) => String(doc._id) !== String(canonical._id));

  const refs = new Set();
  let seenRefs = 0;
  for (const doc of related) {
    for (const ref of doc.messages || []) {
      seenRefs += 1;
      const text = String(ref);
      if (isValidObjectId(text)) refs.add(text);
    }
  }

  const latest = await messages
    .find({
      $or: [
        { senderId: aObjectId, receiverId: bObjectId },
        { senderId: bObjectId, receiverId: aObjectId },
      ],
    })
    .sort({ createdAt: -1, _id: -1 })
    .limit(1)
    .next();

  const needsCanonicalization =
    String(canonical.pairKey || "") !== pair.pairKey ||
    canonical.members?.length !== 2 ||
    String(canonical.members?.[0]) !== pair.members[0] ||
    String(canonical.members?.[1]) !== pair.members[1] ||
    Array.isArray(canonical.messages) ||
    (latest?.createdAt && String(canonical.lastMessageAt || "") !== String(latest.createdAt));

  if (needsCanonicalization) stats.conversationsCanonicalized += 1;
  if (duplicates.length > 0) stats.duplicateConversationsRemoved += duplicates.length;
  stats.legacyReferencesSeen += seenRefs;
  stats.duplicateReferencesDropped += Math.max(0, seenRefs - refs.size);

  if (dryRun) return;

  await conversations.updateOne(
    { _id: canonical._id },
    {
      $set: {
        members: pair.members.map((id) => new mongoose.Types.ObjectId(id)),
        pairKey: pair.pairKey,
        lastMessageAt: latest?.createdAt ?? canonical.lastMessageAt ?? null,
      },
      $unset: { messages: "" },
    }
  );

  if (refs.size > 0) {
    const result = await messages.updateMany(
      { _id: { $in: [...refs].map((id) => new mongoose.Types.ObjectId(id)) } },
      { $set: { conversationId: canonical._id } }
    );
    stats.referencesLinked += result.modifiedCount || 0;
  }

  if (duplicates.length > 0) {
    await conversations.deleteMany({ _id: { $in: duplicates.map((doc) => doc._id) } });
  }
}

/**
 * Backfills conversationId for messages that are not referenced by any
 * conversation or that were never linked. Orphan messages are attached to the
 * canonical conversation for their sender/receiver pair.
 */
async function backfillMessages({ conversations, messages, batchSize, dryRun, stats, saveCheckpoint, checkpoint }) {
  if (dryRun) {
    stats.orphanMessagesLinked = await messages.countDocuments({
      $or: [{ conversationId: { $exists: false } }, { conversationId: null }],
    });
    return;
  }

  let lastMessageId = checkpoint.lastMessageId ? toObjectId(checkpoint.lastMessageId) : null;

  while (true) {
    const filter = {
      $or: [{ conversationId: { $exists: false } }, { conversationId: null }],
    };
    if (lastMessageId) filter._id = { $gt: lastMessageId };

    const batch = await messages.find(filter).sort({ _id: 1 }).limit(batchSize).toArray();
    if (batch.length === 0) break;

    const groups = new Map();
    for (const message of batch) {
      const sender = String(message.senderId || "");
      const receiver = String(message.receiverId || "");
      if (!isValidObjectId(sender) || !isValidObjectId(receiver) || sender === receiver) {
        continue;
      }
      const pair = canonicalPair(sender, receiver);
      let group = groups.get(pair.pairKey);
      if (!group) {
        group = { members: pair.members, pairKey: pair.pairKey, ids: [] };
        groups.set(pair.pairKey, group);
      }
      group.ids.push(message._id);
    }

    for (const group of groups.values()) {
      const conversation = await ensureConversationForPair(conversations, group.members, group.pairKey);
      if (!conversation) continue;
      const result = await messages.updateMany(
        { _id: { $in: group.ids } },
        { $set: { conversationId: conversation._id } }
      );
      stats.orphanMessagesLinked += result.modifiedCount || 0;
    }

    lastMessageId = batch[batch.length - 1]._id;
    checkpoint.lastMessageId = String(lastMessageId);
    await saveCheckpoint(checkpoint);
  }

  const clientIdResult = await messages.updateMany(
    { clientMessageId: { $exists: false } },
    { $set: { clientMessageId: null } }
  );
  const readAtResult = await messages.updateMany(
    { readAt: { $exists: false } },
    { $set: { readAt: null } }
  );
  stats.messagesNormalized += (clientIdResult.modifiedCount || 0) + (readAtResult.modifiedCount || 0);

  const latestByConversation = await messages
    .aggregate([
      { $match: { conversationId: { $ne: null } } },
      { $group: { _id: "$conversationId", lastMessageAt: { $max: "$createdAt" } } },
    ])
    .toArray();

  if (latestByConversation.length > 0) {
    await conversations.bulkWrite(
      latestByConversation.map((row) => ({
        updateOne: {
          filter: { _id: row._id },
          update: { $set: { lastMessageAt: row.lastMessageAt } },
        },
      })),
      { ordered: false }
    );
  }
}

export async function verifyConversationMigration(conn) {
  const conversations = conn.collection("conversations");
  const messages = conn.collection("messages");

  const [
    conversationsMissingPairKey,
    invalidConversationMembers,
    duplicatePairKeyGroups,
    messagesMissingConversationId,
    legacyMessageArraysRemaining,
    missingConversationRefs,
    totalConversations,
    totalMessages,
  ] = await Promise.all([
    conversations.countDocuments({
      $or: [{ pairKey: { $exists: false } }, { pairKey: null }, { pairKey: "" }],
    }),
    conversations.countDocuments({
      $expr: { $ne: [{ $size: { $ifNull: ["$members", []] } }, 2] },
    }),
    conversations
      .aggregate([
        { $match: { pairKey: { $type: "string" } } },
        { $group: { _id: "$pairKey", count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } },
      ])
      .toArray(),
    messages.countDocuments({
      $or: [{ conversationId: { $exists: false } }, { conversationId: null }],
    }),
    conversations.countDocuments({ "messages.0": { $exists: true } }),
    messages
      .aggregate([
        { $match: { conversationId: { $ne: null } } },
        { $group: { _id: "$conversationId" } },
        {
          $lookup: {
            from: "conversations",
            localField: "_id",
            foreignField: "_id",
            as: "conversation",
          },
        },
        { $match: { conversation: { $size: 0 } } },
        { $count: "count" },
      ])
      .toArray(),
    conversations.countDocuments({}),
    messages.countDocuments({}),
  ]);

  const checks = {
    conversationsMissingPairKey,
    invalidConversationMembers,
    duplicatePairKeyGroups: duplicatePairKeyGroups.length,
    messagesMissingConversationId,
    legacyMessageArraysRemaining,
    messagesPointingToMissingConversation: missingConversationRefs[0]?.count || 0,
  };

  return {
    ok: Object.values(checks).every((value) => value === 0),
    checks,
    totals: { conversations: totalConversations, messages: totalMessages },
  };
}

export async function runConversationMigration({
  uri,
  dryRun = true,
  batchSize = 100,
  checkpointId = CHECKPOINT_ID,
  connection = null,
} = {}) {
  if (!connection && !uri) {
    throw new Error("MONGODB_URI is required");
  }
  const ownsConnection = !connection;
  const conn =
    connection ||
    (await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 5000 }).asPromise());

  const conversations = conn.collection("conversations");
  const messages = conn.collection("messages");
  const checkpoints = conn.collection("migration_checkpoints");

  const stats = emptyStats();

  try {
    let checkpoint = {
      _id: checkpointId,
      lastConversationId: null,
      lastMessageId: null,
    };
    if (!dryRun) {
      const stored = await checkpoints.findOne({ _id: checkpointId });
      if (stored) checkpoint = { ...checkpoint, ...stored };
    }

    const saveCheckpoint = async (state) => {
      if (dryRun) return;
      await checkpoints.updateOne(
        { _id: checkpointId },
        {
          $set: {
            lastConversationId: state.lastConversationId ?? null,
            lastMessageId: state.lastMessageId ?? null,
            updatedAt: new Date(),
          },
        },
        { upsert: true }
      );
    };

    const seenPairs = new Set();
    let lastConversationId = checkpoint.lastConversationId
      ? toObjectId(checkpoint.lastConversationId)
      : null;
    let processedSinceCheckpoint = 0;

    while (true) {
      const filter = lastConversationId ? { _id: { $gt: lastConversationId } } : {};
      const first = await conversations.find(filter).sort({ _id: 1 }).limit(1).next();
      if (!first) break;

      const members = Array.isArray(first.members) ? first.members.map(String) : [];
      const pairDoc = await (async () => {
        if (members.length !== 2 || !members.every(isValidObjectId) || members[0] === members[1]) {
          // Invalid legacy document: skip it but keep the cursor moving.
          stats.skippedConversations += 1;
          return first;
        }
        await processPair({
          conversations,
          messages,
          a: members[0],
          b: members[1],
          dryRun,
          stats,
          seenPairs,
        });

        // Advance past every conversation belonging to this pair, including
        // documents that sort after the current cursor position.
        const pair = canonicalPair(members[0], members[1]);
        const related = await conversations
          .find({
            $or: [
              { pairKey: pair.pairKey },
              {
                members: {
                  $all: [new mongoose.Types.ObjectId(members[0]), new mongoose.Types.ObjectId(members[1])],
                  $size: 2,
                },
              },
            ],
          })
          .project({ _id: 1 })
          .toArray();
        const ids = [first._id, ...related.map((doc) => doc._id)].sort((x, y) =>
          String(x).localeCompare(String(y))
        );
        return { _id: ids[ids.length - 1] };
      })();

      lastConversationId = pairDoc._id;
      checkpoint.lastConversationId = String(lastConversationId);
      processedSinceCheckpoint += 1;
      if (processedSinceCheckpoint >= batchSize) {
        await saveCheckpoint(checkpoint);
        processedSinceCheckpoint = 0;
      }
      if (dryRun) continue;
    }

    if (!dryRun) await saveCheckpoint(checkpoint);

    await backfillMessages({
      conversations,
      messages,
      batchSize,
      dryRun,
      stats,
      saveCheckpoint,
      checkpoint,
    });

    const verification = dryRun ? null : await verifyConversationMigration(conn);

    if (!dryRun) {
      await checkpoints.updateOne(
        { _id: checkpointId },
        {
          $set: {
            lastConversationId: null,
            lastMessageId: null,
            completedAt: new Date(),
            verificationOk: verification.ok,
            updatedAt: new Date(),
          },
        },
        { upsert: true }
      );
    }

    return { dryRun, checkpointId, stats, verification };
  } finally {
    if (ownsConnection) await conn.close();
  }
}

function parseCliArgs(argv) {
  const args = { dryRun: true, batchSize: 100 };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--apply") args.dryRun = false;
    if (arg === "--dry-run") args.dryRun = true;
    if (arg === "--batch-size") {
      const parsed = Number.parseInt(argv[index + 1], 10);
      if (Number.isInteger(parsed) && parsed > 0 && parsed <= 10000) {
        args.batchSize = parsed;
        index += 1;
      }
    }
  }
  return args;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    process.stderr.write("MONGODB_URI must be set explicitly in the environment for migration.\n");
    process.exit(1);
  }
  if (args.dryRun) {
    process.stdout.write("Running in DRY-RUN mode. No data will be modified. Pass --apply to write.\n");
  } else {
    process.stdout.write("Running migration with --apply. Ensure a verified backup exists first.\n");
  }

  const result = await runConversationMigration({
    uri,
    dryRun: args.dryRun,
    batchSize: args.batchSize,
  });

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (!args.dryRun && result.verification && !result.verification.ok) {
    process.exitCode = 1;
  }
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isCli) {
  main().catch((error) => {
    process.stderr.write(`Migration failed: ${error?.name || "Error"}\n`);
    process.exit(1);
  });
}
