import * as z from 'zod';

export const EvalResultSchema = z.object({
  runner: z.string(),
  model: z.string(),
  caseId: z.string(),
  text: z.string(),
  category: z.string().optional(),
  required: z.boolean().optional(),
  passed: z.boolean(),
  status: z.string().optional(),
  mismatch: z.string().optional(),
  error: z.string().optional(),
}).passthrough();

export const EvalReportSchema = z.object({
  referenceInstant: z.string(),
  timeZone: z.string(),
  results: z.array(EvalResultSchema),
}).passthrough();
