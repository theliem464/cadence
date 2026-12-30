import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { cfg } from './config';
import { OriginCsrfGuard } from './common/origin-csrf.guard';
import { JwtAuthGuard } from './common/jwt-auth.guard';
import { GlobalRoleGuard } from './common/global-role.guard';
import { PrismaService } from './infra/prisma.service';
import { RedisService } from './infra/redis.service';
import { RateLimitService } from './infra/rate-limit.service';
import { SettingsService } from './infra/settings.service';
import { AuditService } from './infra/audit.service';
import { MailService } from './infra/mail.service';
import { HealthController } from './infra/health.controller';
import { AuthController } from './modules/auth/auth.controller';
import { AuthService } from './modules/auth/auth.service';
import { SessionService } from './modules/auth/session.service';
import { MeController } from './modules/users/me.controller';
import { MeService } from './modules/users/me.service';
import { PermissionService } from './modules/rbac/permission.service';
import { FoldersController } from './modules/folders/folders.controller';
import { FoldersService } from './modules/folders/folders.service';
import { NotesController } from './modules/notes/notes.controller';
import { NotesService } from './modules/notes/notes.service';
import { TagsController } from './modules/tags/tags.controller';
import { TagsService } from './modules/tags/tags.service';
import { CalendarsController } from './modules/calendars/calendars.controller';
import { CalendarsService } from './modules/calendars/calendars.service';
import { EventsController } from './modules/events/events.controller';
import { EventsService } from './modules/events/events.service';
import { AdminController } from './modules/admin/admin.controller';
import { AdminService } from './modules/admin/admin.service';
import {
  NotificationPrefsController,
  NotificationsController,
} from './modules/notifications/notifications.controller';
import { NotificationsService } from './modules/notifications/notifications.service';
import {
  AvailabilityController,
  BookingTypesController,
  BookingsController,
} from './modules/booking/booking.controller';
import { PublicBookingController } from './modules/booking/public-booking.controller';
import { BookingService } from './modules/booking/booking.service';

@Module({
  imports: [
    JwtModule.register({
      global: true,
      secret: cfg.jwtAccessSecret,
      signOptions: { algorithm: 'HS256' },
    }),
  ],
  controllers: [
    HealthController,
    AuthController,
    MeController,
    FoldersController,
    NotesController,
    TagsController,
    CalendarsController,
    EventsController,
    AdminController,
    NotificationsController,
    NotificationPrefsController,
    AvailabilityController,
    BookingTypesController,
    BookingsController,
    PublicBookingController,
  ],
  providers: [
    PrismaService,
    RedisService,
    RateLimitService,
    SettingsService,
    AuditService,
    MailService,
    PermissionService,
    SessionService,
    AuthService,
    MeService,
    FoldersService,
    NotesService,
    TagsService,
    CalendarsService,
    EventsService,
    AdminService,
    NotificationsService,
    BookingService,
    { provide: APP_GUARD, useClass: OriginCsrfGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: GlobalRoleGuard },
  ],
})
export class AppModule {}