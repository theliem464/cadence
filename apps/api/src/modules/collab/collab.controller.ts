import { Controller, HttpCode, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { idParamSchema } from '@cadence/shared';
import { CurrentUser } from '../../common/decorators';
import type { Actor } from '../../common/actor';
import { ZodParam } from '../../common/zod.pipe';
import { CollabService } from './collab.service';

@ApiTags('collab')
@Controller('notes')
export class CollabController {
  constructor(private readonly collab: CollabService) {}

  @Post(':id/collab-token')
  @HttpCode(200)
  collabToken(@CurrentUser() user: Actor, @Param(new ZodParam(idParamSchema)) params: { id: string }) {
    return this.collab.createTicket(user, params.id);
  }
}
