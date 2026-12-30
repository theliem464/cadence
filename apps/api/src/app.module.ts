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
import { TwoFactorController } from './modules/auth/twofactor.controller';
import { TwoFactorService } from './modules/auth/twofactor.service';
import { OAuthController } from './modules/auth/oauth.controller';
import { OAuthService } from './modules/auth/oauth.service';
import { MeController } from './modules/users/me.controller';
import { MeService } from './modules/users/me.service';
import { PermissionService } from './modules/rbac/permission.service';
import { FoldersController } from './modules/folders/folders.controller';
import { FoldersService } from './modules/folders/folders.service';
import { NotesController } from './modules/notes/notes.controller';
import { NotesService } from './modules/notes/notes.service';
import { VersionsController } from './modules/notes/versions.controller';
import { VersionsService } from './modules/notes/versions.service';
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
import { InvitesController, SharingController } from './modules/sharing/sharing.controller';
import { PublicShareController } from './modules/sharing/public-share.controller';
import { SharingService } from './modules/sharing/sharing.service';
import { PublicShareService } from './modules/sharing/public-share.service';
import { PublicHeadersInterceptor } from './modules/sharing/public-headers.interceptor';
import {
  AvailabilityController,
  BookingTypesController,
  BookingsController,
} from './modules/booking/booking.controller';
import { PublicBookingController } from './modules/booking/public-booking.controller';
import { BookingService } from './modules/booking/booking.service';
import { CommentsController } from './modules/comments/comments.controller';
import { CommentsService } from './modules/comments/comments.service';
import { NoteLockService } from './modules/notes/note-lock.service';
import { NoteExtrasController } from './modules/notes/note-extras.controller';
import { TemplatesController } from './modules/templates/templates.controller';
import { TemplatesService } from './modules/templates/templates.service';
import { SearchController } from './modules/search/search.controller';
import { SearchService } from './modules/search/search.service';
import { OtpController } from './modules/auth/otp.controller';
import { OtpService } from './modules/auth/otp.service';
import { PushService } from './modules/notifications/push.service';
import { PushSubscriptionsController, WebhooksController } from './modules/notifications/push-webhook.controller';
import { WebhooksService } from './modules/webhooks/webhooks.service';
import { AdminJobsController } from './modules/admin/admin-jobs.controller';
import { AdminJobsService } from './modules/admin/admin-jobs.service';
import { StorageService } from './infra/storage.service';
import { StorageLocalController } from './infra/storage-local.controller';
import { AttachmentsController, AvatarController } from './modules/attachments/attachments.controller';
import { AttachmentsService } from './modules/attachments/attachments.service';
import { LinkPreviewController } from './modules/link-preview/link-preview.controller';
import { LinkPreviewService } from './modules/link-preview/link-preview.service';
import { CollabController } from './modules/collab/collab.controller';
import { CollabService } from './modules/collab/collab.service';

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
    TwoFactorController,
    OAuthController,
    MeController,
    FoldersController,
    NotesController,
    VersionsController,
    TagsController,
    CalendarsController,
    EventsController,
    AdminController,
    NotificationsController,
    NotificationPrefsController,
    SharingController,
    InvitesController,
    PublicShareController,
    AvailabilityController,
    BookingTypesController,
    BookingsController,
    PublicBookingController,
    CommentsController,
    NoteExtrasController,
    TemplatesController,
    SearchController,
    OtpController,
    PushSubscriptionsController,
    WebhooksController,
    AdminJobsController,
    StorageLocalController,
    AttachmentsController,
    AvatarController,
    LinkPreviewController,
    CollabController,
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
    TwoFactorService,
    OAuthService,
    MeService,
    FoldersService,
    NotesService,
    VersionsService,
    TagsService,
    CalendarsService,
    EventsService,
    AdminService,
    NotificationsService,
    SharingService,
    PublicShareService,
    PublicHeadersInterceptor,
    BookingService,
    CommentsService,
    NoteLockService,
    TemplatesService,
    SearchService,
    OtpService,
    PushService,
    WebhooksService,
    AdminJobsService,
    StorageService,
    AttachmentsService,
    LinkPreviewService,
    CollabService,
    { provide: APP_GUARD, useClass: OriginCsrfGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: GlobalRoleGuard },
  ],
})
export class AppModule {}