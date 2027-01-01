// sessionConfig.js
import { resolveCookieNames } from "../utils/cookieNames.js";
import { sessionCookieOptions } from "../utils/cookieOptions.js";

export default {
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  name: resolveCookieNames().session,
  cookie: sessionCookieOptions,
};
