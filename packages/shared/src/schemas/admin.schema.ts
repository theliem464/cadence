import { z } from 'zod';
import { emailSchema } from './auth.schema';
import { isoDateTimeSchema, paginationShape, uuidSchema } from './common';

export const globalRoleSchema = z.enum(['SUPER_ADMIN', 'ADMIN', 'USER']);
export const userStatusSchema = z.enum(['ACTIVE', 'LOCKED', 'DISABLED', 'PENDING_DELETION']);

export const adminUsersQuerySchema = z
  .object({
    ...paginationShape,
    q: z.string().trim().max(200).optional(),
    status: userStatusSchema.optional(),
    role: globalRoleSchema.optional(),
  })
  .strict();

export const adminCreateUserSchema = z
  .object({
    email: emailSchema,
    displayName: z.string().trim().min(1).max(120),
    role: globalRoleSchema.default('USER'),
  })
  .strict();

export const adminUpdateUserSchema = z
  .object({
    displayName: z.string().trim().min(1).max(120).optional(),
    status: z.enum(['ACTIVE', 'LOCKED', 'DISABLED']).optional(),
  })
  .strict();

export const adminQuotaSchema = z
  .object({ storageQuotaBytes: z.number().int().min(0).max(1_000_000_000_000_000) })
  .strict();

export const adminRoleSchema = z.object({ role: globalRoleSchema }).strict();

export const adminLockSchema = z.object({ reason: z.string().trim().max(500).optional() }).strict();

export const auditLogsQuerySchema = z
  .object({
    ...paginationShape,
    actorId: uuidSchema.optional(),
    action: z.string().trim().max(120).optional(),
    resourceType: z.string().trim().max(40).optional(),
    resourceId: uuidSchema.optional(),
    targetUserId: uuidSchema.optional(),
    from: isoDateTimeSchema.optional(),
    to: isoDateTimeSchema.optional(),
  })
  .strict();

const stringArray = z.array(z.string().trim().min(1).max(120)).max(200);

export const updateSettingsSchema = z
  .object({
    registration_enabled: z.boolean().optional(),
    public_share_links_enabled: z.boolean().optional(),
    trash_retention_days: z.number().int().min(1).max(365).optional(),
    default_storage_quota_bytes: z.number().int().min(0).max(1_000_000_000_000_000).optional(),
    max_file_size_bytes: z.number().int().min(0).max(10_000_000_000).optional(),
    allowed_mime_types: stringArray.optional(),
    embed_domains_allowlist: stringArray.optional(),
    webhook_allowed_hosts: stringArray.optional(),
  })
  .strict();