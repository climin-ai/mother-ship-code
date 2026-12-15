import { z } from 'zod';
import { permissionModeSchema, sessionModeSchema } from './workspace.schema.js';
import { reasoningEffortSchema } from './provider.schema.js';

/**
 * Streaming chat contract (docs/API.md §3.5).
 *
 * Messages arrive as the `UIMessage[]` that `@ai-sdk/react` holds. Each entry has
 * a string `id`, a `role` and typed `parts`. `.strict()` is deliberate: a legacy
 * `{ role, content }` message must be rejected with 400 rather than silently
 * coerced.
 */
export const uiMessagePartSchema = z.union([
  z.object({ type: z.literal('text'), text: z.string() }).passthrough(),
  z.object({ type: z.string() }).passthrough(),
]);

export const uiMessageSchema = z
  .object({
    id: z.string().min(1),
    role: z.enum(['system', 'user', 'assistant']),
    parts: z.array(uiMessagePartSchema),
  })
  .strict();

export type ValidatedUIMessage = z.infer<typeof uiMessageSchema>;

export const chatRequestSchema = z
  .object({
    session_id: z.string().min(1),
    workspace_id: z.string().min(1),
    provider_id: z.string().min(1).optional(),
    model_id: z.string().trim().min(1).optional(),
    mode: sessionModeSchema.optional(),
    reasoning_effort: reasoningEffortSchema.optional(),
    permission_mode: permissionModeSchema.optional(),
    context_chips: z.array(z.string()).optional(),
    messages: z.array(uiMessageSchema).min(1),
  })
  .strict();

export type ChatRequest = z.infer<typeof chatRequestSchema>;

export const approvalRequestSchema = z
  .object({
    approval_id: z.string().min(1),
    decision: z.enum(['approve', 'reject']),
  })
  .strict();

export type ApprovalRequest = z.infer<typeof approvalRequestSchema>;
