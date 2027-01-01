import Joi from "joi";

export const databaseId = Joi.number().integer().positive().max(2147483647).required();

export const emailRequestSchema = Joi.object({
  email: Joi.string().trim().lowercase().email().required().messages({
    "string.empty": "Email is required",
    "string.email": "Enter a valid email address",
    "any.required": "Email is required",
  }),
});
