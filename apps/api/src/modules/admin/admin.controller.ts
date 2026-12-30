import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import {
  adminCreateUserSchema,
  adminLockSchema,
  adminQuotaSchema,
  adminRoleSchema,
  adminUpdateUserSchema,
  adminUsersQuerySchema,
  auditLogsQuerySchema,
  idParamSchema,
  updateSettingsSchema,
} from '@cadence/shared';
import { CurrentUser, GlobalRoles, RequestContext, type RequestMeta } from '../../common/decorators';
import { toActorMeta, type Actor } from '../../common/actor';
import { ZodBody, ZodParam, ZodQuery } from '../../common/zod.pipe';
import { SettingsService } from '../../infra/settings.service';
import { AdminService } from './admin.service';

const ParamId = () => Param(new ZodParam(idParamSchema));

@ApiTags('admin')
@GlobalRoles('ADMIN')
@Controller('admin')
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly settings: SettingsService,
  ) {}

  // ---------- dashboard ----------
  @Get('dashboard')
  dashboard() {
    return this.admin.dashboard();
  }

  // ---------- users ----------
  @Get('users')
  listUsers(@Query(new ZodQuery(adminUsersQuerySchema)) query: z.infer<typeof adminUsersQuerySchema>) {
    return this.admin.listUsers(query);
  }

  @Post('users')
  createUser(
    @CurrentUser() user: Actor,
    @Body(new ZodBody(adminCreateUserSchema)) body: z.infer<typeof adminCreateUserSchema>,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.admin.createUser(user, body, toActorMeta(meta));
  }

  @Get('users/:id')
  getUser(@ParamId() params: { id: string }) {
    return this.admin.getUser(params.id);
  }

  @Patch('users/:id')
  updateUser(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Body(new ZodBody(adminUpdateUserSchema)) body: z.infer<typeof adminUpdateUserSchema>,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.admin.updateUser(user, params.id, body, toActorMeta(meta));
  }

  @Post('users/:id/lock')
  @HttpCode(200)
  lockUser(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Body(new ZodBody(adminLockSchema)) body: { reason?: string },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.admin.lockUser(user, params.id, body.reason, toActorMeta(meta));
  }

  @Post('users/:id/unlock')
  @HttpCode(200)
  unlockUser(@CurrentUser() user: Actor, @ParamId() params: { id: string }, @RequestContext() meta: RequestMeta) {
    return this.admin.unlockUser(user, params.id, toActorMeta(meta));
  }

  @Post('users/:id/password-reset-link')
  @HttpCode(202)
  sendPasswordResetLink(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.admin.sendPasswordResetLink(user, params.id, toActorMeta(meta));
  }

  @Post('users/:id/sessions/revoke-all')
  @HttpCode(200)
  revokeSessions(@CurrentUser() user: Actor, @ParamId() params: { id: string }, @RequestContext() meta: RequestMeta) {
    return this.admin.revokeUserSessions(user, params.id, toActorMeta(meta));
  }

  @Patch('users/:id/quota')
  setQuota(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Body(new ZodBody(adminQuotaSchema)) body: { storageQuotaBytes: number },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.admin.setQuota(user, params.id, body.storageQuotaBytes, toActorMeta(meta));
  }

  @GlobalRoles('SUPER_ADMIN')
  @Patch('users/:id/role')
  setRole(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Body(new ZodBody(adminRoleSchema)) body: { role: 'SUPER_ADMIN' | 'ADMIN' | 'USER' },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.admin.setRole(user, params.id, body.role, toActorMeta(meta));
  }

  // ---------- audit logs ----------
  @Get('audit-logs/export.csv')
  async exportAuditCsv(
    @CurrentUser() user: Actor,
    @Query(new ZodQuery(auditLogsQuerySchema)) query: z.infer<typeof auditLogsQuerySchema>,
    @RequestContext() meta: RequestMeta,
    @Res() res: Response,
  ) {
    const { csv, filename } = await this.admin.exportAuditLogsCsv(query);
    await this.admin.logAuditExport(user, query, toActorMeta(meta));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(csv);
  }

  @Get('audit-logs')
  listAuditLogs(@Query(new ZodQuery(auditLogsQuerySchema)) query: z.infer<typeof auditLogsQuerySchema>) {
    return this.admin.listAuditLogs(query);
  }

  // ---------- settings ----------
  @Get('settings')
  getSettings() {
    return this.settings.getAll();
  }

  @Patch('settings')
  async updateSettings(
    @CurrentUser() user: Actor,
    @Body(new ZodBody(updateSettingsSchema)) body: z.infer<typeof updateSettingsSchema>,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.settings.update(user, body, toActorMeta(meta));
  }
}