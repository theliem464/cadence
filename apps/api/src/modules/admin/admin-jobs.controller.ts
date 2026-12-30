import { Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentUser, GlobalRoles, RequestContext, type RequestMeta } from '../../common/decorators';
import { toActorMeta, type Actor } from '../../common/actor';
import { AdminJobsService } from './admin-jobs.service';

@ApiTags('admin')
@GlobalRoles('ADMIN')
@Controller('admin/jobs')
export class AdminJobsController {
  constructor(private readonly jobs: AdminJobsService) {}

  @Get()
  overview() {
    return this.jobs.overview();
  }

  @Post(':queue/:jobId/retry')
  @HttpCode(200)
  retry(@CurrentUser() user: Actor, @Param('queue') queue: string, @Param('jobId') jobId: string, @RequestContext() meta: RequestMeta) {
    return this.jobs.retry(queue, jobId, { id: user.id, role: user.role }, toActorMeta(meta));
  }
}
