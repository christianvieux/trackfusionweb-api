import { forgotPassword, resetPassword } from "./authController.js";
import { queryToDatabase, withTransaction } from "../services/dbService.js";
import { sendPasswordChangedEmail, sendPasswordResetEmail } from "../services/emailService.js";

jest.mock("../services/dbService.js", () => ({
  queryToDatabase: jest.fn(),
  withTransaction: jest.fn(),
}));
jest.mock("../services/emailService.js", () => ({
  sendPasswordChangedEmail: jest.fn(),
  sendPasswordResetEmail: jest.fn(),
}));
jest.mock("../utils/passwordUtils.js", () => ({
  hashPassword: jest.fn().mockResolvedValue("new-hash"),
}));

const environment = process.env;
const email = "listener@example.com";
const genericResponse = {
  message: "If an account exists for that email, a reset link has been sent",
};
const query = jest.fn();
const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

beforeEach(() => {
  jest.clearAllMocks();
  process.env = {
    ...environment,
    NODE_ENV: "production",
    EMAIL_DELIVERY_ENABLED: "true",
    EXPOSE_RESET_TOKEN_IN_DEVELOPMENT: "true",
  };
  queryToDatabase.mockResolvedValue({ rows: [{ id: 7, email }] });
  withTransaction.mockImplementation(callback => callback(query));
});

afterEach(() => {
  process.env = environment;
});

test.each([
  { cooldown_active: true, request_count: 1 },
  { cooldown_active: false, request_count: 5 },
])("a limited request leaves the previous link intact (%j)", async limits => {
  query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [limits] });
  await forgotPassword({ body: { email } }, res);

  expect(query).toHaveBeenCalledTimes(2);
  expect(sendPasswordResetEmail).not.toHaveBeenCalled();
  expect(res.status).toHaveBeenCalledWith(200);
  expect(res.json).toHaveBeenCalledWith(genericResponse);
});

test("a failed email revokes only the link that could not be delivered", async () => {
  query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({
    rows: [{ cooldown_active: false, request_count: 0 }],
  });
  sendPasswordResetEmail.mockRejectedValueOnce(new Error("delivery failed"));
  await forgotPassword({ body: { email } }, res);

  const [, insertValues] = query.mock.calls.at(-1);
  const [, tokenHash] = insertValues;
  expect(queryToDatabase).toHaveBeenLastCalledWith(
    expect.stringContaining("SET used = TRUE WHERE token_hash = $1"),
    [tokenHash],
  );
  expect(res.json).toHaveBeenCalledWith(genericResponse);
});

test("returns a token without email only when explicitly enabled in development", async () => {
  process.env.EMAIL_DELIVERY_ENABLED = "false";
  await forgotPassword({ body: { email } }, res);
  expect(queryToDatabase).not.toHaveBeenCalled();
  expect(res.json).toHaveBeenCalledWith(genericResponse);

  process.env.NODE_ENV = "development";
  query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({
    rows: [{ cooldown_active: false, request_count: 0 }],
  });
  await forgotPassword({ body: { email } }, res);
  expect(res.json).toHaveBeenLastCalledWith({
    ...genericResponse,
    resetToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
  });
  expect(sendPasswordResetEmail).not.toHaveBeenCalled();
});

test("a failed confirmation email does not undo a completed password reset", async () => {
  query.mockResolvedValueOnce({ rows: [{ user_id: 7, email }] });
  sendPasswordChangedEmail.mockRejectedValueOnce(new Error("delivery failed"));
  await resetPassword({ params: { token: "test-token" }, body: { password: "password123" } }, res);

  expect(query).toHaveBeenCalledWith(expect.stringContaining("FOR UPDATE OF reset_token"), expect.any(Array));
  expect(query).toHaveBeenCalledWith(expect.stringContaining("UPDATE users"), ["new-hash", 7]);
  expect(query).toHaveBeenCalledWith(expect.stringContaining("SET used = TRUE"), [7]);
  expect(sendPasswordChangedEmail).toHaveBeenCalledWith(email);
  expect(res.status).toHaveBeenCalledWith(200);
});
