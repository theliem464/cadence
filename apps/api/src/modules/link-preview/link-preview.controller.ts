import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { linkPreviewSchema, type LinkPreviewInput } from '@cadence/shared';
import { ZodBody } from '../../common/zod.pipe';
import { LinkPreviewService } from './link-preview.service';

@ApiTags('link-preview')
@Controller('link-preview')
export class LinkPreviewController {
  constructor(private readonly previews: LinkPreviewService) {}

  @Post()
  @HttpCode(200)
  preview(@Body(new ZodBody(linkPreviewSchema)) body: LinkPreviewInput) {
    return this.previews.preview(body.url);
  }
}
