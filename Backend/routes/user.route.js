import express from "express";
import {
  allUsers,
  changePassword,
  csrfToken,
  getProfile,
  login,
  logout,
  me,
  signup,
  updateProfile,
} from "../controller/user.controller.js";
import secureRoute from "../middleware/secureRoute.js";
import { authRateLimiter } from "../middleware/rateLimit.js";

export default function createUserRouter(config) {
  const router = express.Router();
  const authLimiter = authRateLimiter(config);

  router.get("/csrf", csrfToken);
  router.post("/signup", authLimiter, signup);
  router.post("/login", authLimiter, login);
  router.post("/logout", logout);
  router.get("/me", secureRoute, me);
  router.get("/profile", secureRoute, getProfile);
  router.patch("/profile", secureRoute, updateProfile);
  router.post("/change-password", secureRoute, changePassword);
  router.get("/allusers", secureRoute, allUsers);

  return router;
}
