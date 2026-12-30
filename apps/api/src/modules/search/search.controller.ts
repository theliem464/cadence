import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { searchQuerySchema, type SearchQuery } from '@cadence/shared';
import { CurrentUser } from '../../common/decorators';
import type { Actor } from '../../common/actor';
import { ZodQuery } from '../../common/zod.pipe';
import { SearchService } from './search.service';

@ApiTags('search')
@Controller('search')
export class SearchController {
  constructor(private readonly search: SearchService) {}

  @Get()
  run(@CurrentUser() user: Actor, @Query(new ZodQuery(searchQuerySchema)) query: SearchQuery) {
    return this.search.search(user, query);
  }
}