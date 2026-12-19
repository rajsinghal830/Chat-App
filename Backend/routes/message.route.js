import express from "express";
import {
  deleteMessage,
  editMessage,
  getConversations,
  getMessage,
  getUnreadCounts,
  markRead,
  searchMessages,
  sendMessage,
} from "../controller/message.controller.js";
import secureRoute from "../middleware/secureRoute.js";
import { messageRateLimiter } from "../middleware/rateLimit.js";

export default function createMessageRouter(config) {
  const router = express.Router();
  const sendLimiter = messageRateLimiter(config);

  router.use(secureRoute);
  router.post("/send/:id", sendLimiter, sendMessage);
  router.get("/get/:id", getMessage);
  router.get("/conversations", getConversations);
  router.get("/search", searchMessages);
  router.patch("/:id", sendLimiter, editMessage);
  router.delete("/:id", sendLimiter, deleteMessage);
  router.post("/read/:id", markRead);
  router.get("/unread", getUnreadCounts);

  return router;
}
