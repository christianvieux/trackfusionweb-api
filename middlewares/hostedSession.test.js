import express from "express";
import session from "express-session";
import cookieParser from "cookie-parser";
import { once } from "node:events";

const mockGetUserInfo = jest.fn();
const mockGetUserById = jest.fn();

jest.mock("../services/userService.js", () => ({
  getUserInfo: (...args) => mockGetUserInfo(...args),
  getUserById: (...args) => mockGetUserById(...args),
}));
jest.mock("../utils/passwordUtils.js", () => ({
  comparePassword: jest.fn().mockResolvedValue(true),
}));
jest.mock("../services/dbService.js", () => ({}));
jest.mock("../services/emailService.js", () => ({}));

const originalEnvironment = process.env;
afterEach(() => {
  process.env = originalEnvironment;
});

test.each([
  { prefix: "", sessionName: "sessionId", tokenName: "token" },
  { prefix: "/app", sessionName: "__Host-sessionId", tokenName: "__Host-token" },
])("logs in, reads the session, authenticates and logs out at '$prefix'", async ({
  prefix, sessionName, tokenName,
}) => {
  const secure = Boolean(prefix);
  jest.resetModules();
  process.env = {
    ...originalEnvironment,
    NODE_ENV: "test",
    SESSION_SECRET: "fixture-session-secret",
    JWT_SECRET: "fixture-jwt-secret",
    SESSION_COOKIE_NAME: sessionName,
    JWT_COOKIE_NAME: tokenName,
    COOKIE_SECURE: String(secure),
    COOKIE_SAME_SITE: "lax",
  };
  delete process.env.COOKIE_DOMAIN;
  const { default: sessionConfig } = await import("./sessionConfig.js");
  const { default: authRoutes } = await import("../routes/authRoutes.js");
  const { authenticateToken } = await import("./authMiddleware.js");
  const user = { id: 42, username: "listener", email: "listener@example.com" };
  mockGetUserInfo.mockResolvedValue({ ...user, password_hash: "fixture-hash" });
  mockGetUserById.mockResolvedValue({ ...user, password_hash: "fixture-hash" });

  const app = express();
  app.set("trust proxy", "loopback");
  app.use(cookieParser(), session(sessionConfig), express.json());
  app.use(prefix + "/auth", authRoutes);
  app.get(prefix + "/protected", authenticateToken, (req, res) => res.json(req.user));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const request = (path, { cookie, body, method } = {}) =>
    fetch(`http://127.0.0.1:${server.address().port}${prefix}${path}`, {
      method,
      headers: {
        ...(secure && { "X-Forwarded-Proto": "https" }),
        ...(cookie && { Cookie: cookie }),
        ...(body && { "Content-Type": "application/json" }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });

  try {
    const login = await request("/auth/login", {
      method: "POST",
      body: { email: user.email, password: "fixture-password" },
    });
    expect(login.status).toBe(200);
    expect((await login.json()).user).toEqual(user);
    const issued = login.headers.getSetCookie();
    expect(issued).toHaveLength(2);
    const sessionCookie = issued.find((cookie) => cookie.startsWith(sessionName + "=")).split(";")[0];
    const tokenCookie = issued.find((cookie) => cookie.startsWith(tokenName + "=")).split(";")[0];
    for (const cookie of issued) {
      expect(cookie).toMatch(/; Path=\//);
      expect(cookie).toMatch(/; HttpOnly/);
      expect(cookie).toMatch(/; SameSite=Lax/);
      expect(/; Secure/.test(cookie)).toBe(secure);
      expect(cookie).not.toMatch(/; Domain=/i);
    }

    const sessionResponse = await request("/auth/session", { cookie: sessionCookie });
    expect(await sessionResponse.json()).toEqual({ user });
    for (const cookie of [sessionCookie, tokenCookie]) {
      const protectedResponse = await request("/protected", { cookie });
      expect(protectedResponse.status).toBe(200);
      expect(await protectedResponse.json()).toEqual(user);
    }
    const unauthenticated = await request("/protected");
    expect(unauthenticated.status).toBe(401);
    await unauthenticated.json();

    const relogin = await request("/auth/login", {
      method: "POST",
      cookie: sessionCookie,
      body: { email: user.email, password: "fixture-password" },
    });
    const replacement = relogin.headers.getSetCookie()
      .find(cookie => cookie.startsWith(sessionName + "=")).split(";")[0];
    expect(replacement).not.toBe(sessionCookie);
    expect((await relogin.json()).user).toEqual(user);
    const previous = await request("/auth/session", { cookie: sessionCookie });
    expect(await previous.json()).toEqual({ user: null });

    const logout = await request("/auth/logout", {
      method: "POST",
      cookie: replacement + "; " + tokenCookie,
    });
    expect(logout.status).toBe(200);
    await logout.json();
    const cleared = logout.headers.getSetCookie();
    expect(cleared).toHaveLength(2);
    expect(cleared).toEqual(expect.arrayContaining([
      expect.stringMatching(new RegExp(`^${sessionName}=;`)),
      expect.stringMatching(new RegExp(`^${tokenName}=;`)),
    ]));
    for (const cookie of cleared) {
      expect(cookie).toMatch(/; Expires=Thu, 01 Jan 1970/);
      expect(cookie).toMatch(/; Path=\//);
      expect(cookie).toMatch(/; HttpOnly/);
      expect(cookie).toMatch(/; SameSite=Lax/);
      expect(/; Secure/.test(cookie)).toBe(secure);
      expect(cookie).not.toMatch(/; Domain=/i);
    }
    const afterLogout = await request("/auth/session", { cookie: replacement });
    expect(await afterLogout.json()).toEqual({ user: null });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
