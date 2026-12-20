import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Query, UseGuards } from "@nestjs/common";
import { CurrentUser, AuthenticatedUser } from "../auth/current-user.decorator";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { Roles } from "../auth/roles.decorator";
import { RolesGuard } from "../auth/roles.guard";
import { PlatformFeeListQuery, PublishPlatformFeeDto, ResetPlatformFeeDto } from "./platform-fees.dto";
import { PlatformFeesService } from "./platform-fees.service";

@Controller("admin/platform-fees")
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles("ADMIN")
export class PlatformFeesController {
  constructor(private readonly fees: PlatformFeesService) {}

  @Get("venues") list(@Query() query: PlatformFeeListQuery) { return this.fees.list(query); }
  @Get("venues/:venueId/history") history(@Param("venueId", ParseUUIDPipe) venueId: string) { return this.fees.history(venueId); }
  @Get("venues/:venueId/preview") preview(@Param("venueId", ParseUUIDPipe) venueId: string) { return this.fees.preview(venueId); }
  @Post("venues/:venueId") publish(@Param("venueId", ParseUUIDPipe) venueId: string, @Body() dto: PublishPlatformFeeDto, @CurrentUser() user: AuthenticatedUser) { return this.fees.publish(venueId, dto, user.id); }
  @Delete("venues/:venueId/current") reset(@Param("venueId", ParseUUIDPipe) venueId: string, @Body() dto: ResetPlatformFeeDto, @CurrentUser() user: AuthenticatedUser) { return this.fees.reset(venueId, dto, user.id); }
}

