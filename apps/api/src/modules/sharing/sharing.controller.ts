import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  addMemberSchema,
  createShareLinkSchema,
  inviteParamsSchema,
  inviteTokenParamsSchema,
  memberParamsSchema,
  mentionableQuerySchema,
  paginationShape,
  resourceParamsSchema,
  shareLinkParamsSchema,
  transferOwnershipSchema,
  updateMemberSchema,
  updateShareLinkSchema,
  type AddMemberInput,
  type CreateShareLinkInput,
  type ResourcePathType,
  type TransferOwnershipInput,
  type UpdateMemberInput,
  type UpdateShareLinkInput,
} from '@cadence/shared';
import { CurrentUser, Public, RequestContext, type RequestMeta } from '../../common/decorators';
import { toActorMeta, type Actor } from '../../common/actor';
import { ZodBody, ZodParam, ZodQuery } from '../../common/zod.pipe';
import { SharingService } from './sharing.service';

const paginationQuerySchema = z.object({ ...paginationShape }).strict();
const ResourceParams = () => Param(new ZodParam(resourceParamsSchema));
const MemberParams = () => Param(new ZodParam(memberParamsSchema));
const ShareLinkParams = () => Param(new ZodParam(shareLinkParamsSchema));
const InviteParams = () => Param(new ZodParam(inviteParamsSchema));
const InviteTokenParams = () => Param(new ZodParam(inviteTokenParamsSchema));

@ApiTags('sharing')
@Controller()
export class SharingController {
  constructor(private readonly sharing: SharingService) {}

  // ---------- members ----------
  @Get('resources/:type/:id/members')
  listMembers(
    @CurrentUser() user: Actor,
    @ResourceParams() params: { type: ResourcePathType; id: string },
    @Query(new ZodQuery(paginationQuerySchema)) query: { cursor?: string; limit: number },
  ) {
    return this.sharing.listMembers(user, params.type, params.id, query);
  }

  @Post('resources/:type/:id/members')
  addMember(
    @CurrentUser() user: Actor,
    @ResourceParams() params: { type: ResourcePathType; id: string },
    @Body(new ZodBody(addMemberSchema)) body: AddMemberInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.sharing.addMember(user, params.type, params.id, body, toActorMeta(meta));
  }

  @Patch('resources/:type/:id/members/:memberId')
  updateMember(
    @CurrentUser() user: Actor,
    @MemberParams() params: { type: ResourcePathType; id: string; memberId: string },
    @Body(new ZodBody(updateMemberSchema)) body: UpdateMemberInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.sharing.updateMember(user, params.type, params.id, params.memberId, body, toActorMeta(meta));
  }

  @Delete('resources/:type/:id/members/:memberId')
  removeMember(
    @CurrentUser() user: Actor,
    @MemberParams() params: { type: ResourcePathType; id: string; memberId: string },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.sharing.removeMember(user, params.type, params.id, params.memberId, toActorMeta(meta));
  }

  @Get('resources/:type/:id/mentionable-users')
  mentionableUsers(
    @CurrentUser() user: Actor,
    @ResourceParams() params: { type: ResourcePathType; id: string },
    @Query(new ZodQuery(mentionableQuerySchema)) query: z.infer<typeof mentionableQuerySchema>,
  ) {
    return this.sharing.mentionableUsers(user, params.type, params.id, query);
  }

  @Post('resources/:type/:id/transfer-ownership')
  @HttpCode(200)
  transferOwnership(
    @CurrentUser() user: Actor,
    @ResourceParams() params: { type: ResourcePathType; id: string },
    @Body(new ZodBody(transferOwnershipSchema)) body: TransferOwnershipInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.sharing.transferOwnership(user, params.type, params.id, body, toActorMeta(meta));
  }

  @Get('resources/:type/:id/activity')
  activity(
    @CurrentUser() user: Actor,
    @ResourceParams() params: { type: ResourcePathType; id: string },
    @Query(new ZodQuery(paginationQuerySchema)) query: { cursor?: string; limit: number },
  ) {
    return this.sharing.activity(user, params.type, params.id, query);
  }

  @Get('me/shared-with-me')
  sharedWithMe(@CurrentUser() user: Actor, @Query(new ZodQuery(paginationQuerySchema)) query: { cursor?: string; limit: number }) {
    return this.sharing.sharedWithMe(user, query);
  }

  // ---------- share links ----------
  @Get('resources/:type/:id/share-links')
  listShareLinks(@CurrentUser() user: Actor, @ResourceParams() params: { type: ResourcePathType; id: string }) {
    return this.sharing.listShareLinks(user, params.type, params.id);
  }

  @Post('resources/:type/:id/share-links')
  createShareLink(
    @CurrentUser() user: Actor,
    @ResourceParams() params: { type: ResourcePathType; id: string },
    @Body(new ZodBody(createShareLinkSchema)) body: CreateShareLinkInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.sharing.createShareLink(user, params.type, params.id, body, toActorMeta(meta));
  }

  @Patch('share-links/:id')
  updateShareLink(
    @CurrentUser() user: Actor,
    @ShareLinkParams() params: { id: string },
    @Body(new ZodBody(updateShareLinkSchema)) body: UpdateShareLinkInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.sharing.updateShareLink(user, params.id, body, toActorMeta(meta));
  }

  @Delete('share-links/:id')
  revokeShareLink(@CurrentUser() user: Actor, @ShareLinkParams() params: { id: string }, @RequestContext() meta: RequestMeta) {
    return this.sharing.revokeShareLink(user, params.id, toActorMeta(meta));
  }

  @Post('share-links/:id/reveal')
  @HttpCode(200)
  revealShareLink(@CurrentUser() user: Actor, @ShareLinkParams() params: { id: string }, @RequestContext() meta: RequestMeta) {
    return this.sharing.revealShareLink(user, params.id, toActorMeta(meta));
  }

  // ---------- invites management ----------
  @Get('resources/:type/:id/invites')
  listInvites(@CurrentUser() user: Actor, @ResourceParams() params: { type: ResourcePathType; id: string }) {
    return this.sharing.listInvites(user, params.type, params.id);
  }

  @Post('invites/:id/resend')
  @HttpCode(200)
  resendInvite(@CurrentUser() user: Actor, @InviteParams() params: { id: string }, @RequestContext() meta: RequestMeta) {
    return this.sharing.resendInvite(user, params.id, toActorMeta(meta));
  }

  @Delete('invites/:id')
  revokeInvite(@CurrentUser() user: Actor, @InviteParams() params: { id: string }, @RequestContext() meta: RequestMeta) {
    return this.sharing.revokeInvite(user, params.id, toActorMeta(meta));
  }
}

@ApiTags('sharing')
@Controller('invites')
export class InvitesController {
  constructor(private readonly sharing: SharingService) {}

  @Public()
  @Get(':token')
  preview(@InviteTokenParams() params: { token: string }) {
    return this.sharing.getInvitePreview(params.token);
  }

  @Post(':token/accept')
  @HttpCode(200)
  accept(@CurrentUser() user: Actor, @InviteTokenParams() params: { token: string }, @RequestContext() meta: RequestMeta) {
    return this.sharing.acceptInvite(user, params.token, toActorMeta(meta));
  }
}