import Joi from "joi";

export const registerSchema = Joi.object({
  email: Joi.string()
    .trim()
    .lowercase()
    .email()
    .required()
    .messages({
      'string.empty': 'Email is required',
      'string.email': 'Please enter a valid email address',
      'any.required': 'Email is required'
    }),
  username: Joi.string()
    .min(3)
    .max(20)
    .pattern(/^[a-zA-Z]/, 'start')
    .pattern(/^[a-zA-Z0-9-_]+$/, 'content')
    .pattern(/[a-zA-Z0-9]$/, 'end')
    .pattern(/^(?!.*[-_]{2})/, 'consecutive')
    .required()
    .messages({
      'string.empty': 'Username is required',
      'string.min': 'Username must be at least 3 characters long',
      'string.max': 'Username cannot exceed 20 characters',
      'string.pattern.start': 'Username must start with a letter',
      'string.pattern.content': 'Username can only contain letters, numbers, hyphens and underscores',
      'string.pattern.end': 'Username must end with a letter or number',
      'string.pattern.consecutive': 'Username cannot contain consecutive special characters',
      'any.required': 'Username is required'
    }),
  password: Joi.string()
    .min(8)
    .required()
    .messages({
      'string.empty': 'Password is required',
      'string.min': 'Password must be at least 8 characters long',
      'any.required': 'Password is required'
    }),
  otp_code: Joi.string()
    .length(6)
    .pattern(/^[0-9]+$/)
    .optional()
    .messages({
      'string.empty': 'Verification code is required',
      'string.length': 'Verification code must be 6 digits',
      'string.pattern.base': 'Verification code must contain only numbers',
      'any.required': 'Verification code is required'
    }),
  registration_grant: Joi.string().min(32).max(256).optional(),
});

export function formatRegistrationError(error) {
  const { path, context, message } = error.details[0];
  const value = context?.value;
  if (path[0] !== "username" || typeof value !== "string") return message;

  if (/[@!#]/.test(value)) {
    return "Username cannot contain special characters like @, !, #. Only letters, numbers, hyphens and underscores are allowed.";
  }
  if (/[-_]{2,}/.test(value)) {
    return "Username cannot contain consecutive hyphens or underscores";
  }
  if (!/^[a-zA-Z]/.test(value)) {
    return "Username must start with a letter";
  }
  if (!/[a-zA-Z0-9]$/.test(value)) {
    return "Username must end with a letter or number";
  }
  return message;
}
