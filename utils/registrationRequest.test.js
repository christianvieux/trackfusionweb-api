import { formatRegistrationError, registerSchema } from "./registrationRequest.js";

const details = { email: "Listener@Example.com", password: "password123" };

test("normalizes the registration email and accepts the legacy code field", () => {
  const request = { ...details, username: "listener", otp_code: "123456" };
  const { error, value } = registerSchema.validate(request);
  expect(error).toBeUndefined();
  expect(value).toEqual({ ...request, email: "listener@example.com" });
});

test.each([
  ["a@b", "Username cannot contain special characters like @, !, #. Only letters, numbers, hyphens and underscores are allowed."],
  ["a--b", "Username cannot contain consecutive hyphens or underscores"],
  ["1ab", "Username must start with a letter"],
  ["ab-", "Username must end with a letter or number"],
  ["ab", "Username must be at least 3 characters long"],
])("keeps the registration message for %s", (username, message) => {
  const { error } = registerSchema.validate({ ...details, username });
  expect(formatRegistrationError(error)).toBe(message);
});
