import Joi from "joi";
import { uploadReferenceSchema } from "./trackUploadRequest.js";

export const analyzeAudioSchema = Joi.object({
  trackUrl: uploadReferenceSchema,
  bpmRange: Joi.string().valid("50-100", "75-150", "100-200").default("50-100"),
}).unknown(false);
