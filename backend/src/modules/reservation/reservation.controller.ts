import { Body, Controller, Get, Param, Patch, Post, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { ParseObjectIdPipe } from "../../common/parse-object-id.pipe";
import { Roles } from "../../common/roles.decorator";
import { RolesGuard } from "../../common/roles.guard";
import { TenantContextGuard } from "../../common/tenant-context.guard";
import { AuthenticatedRequest, JwtAuthGuard } from "../auth/auth.guard";
import { UserRole } from "../auth/user.schema";
import { CreateReservationDto, UpdateReservationStatusDto } from "./reservation.dto";
import { ReservationService } from "./reservation.service";

@ApiTags("Reservations")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, TenantContextGuard, RolesGuard)
@Controller("reservations")
@Roles(UserRole.RESTAURANT_OWNER, UserRole.RESTAURANT_MANAGER, UserRole.BRANCH_MANAGER)
export class ReservationController {
  constructor(private readonly reservations: ReservationService) {}

  @Get()
  list(@Req() request: AuthenticatedRequest) {
    return this.reservations.list(request.user);
  }

  @Post()
  create(@Req() request: AuthenticatedRequest, @Body() dto: CreateReservationDto) {
    const allowedBranchIds =
      request.user.role === UserRole.BRANCH_MANAGER ? request.user.branchIds : undefined;
    return this.reservations.create(request.user.restaurantId!, dto, allowedBranchIds);
  }

  @Patch(":id/status")
  updateStatus(
    @Req() request: AuthenticatedRequest,
    @Param("id", ParseObjectIdPipe) id: string,
    @Body() dto: UpdateReservationStatusDto,
  ) {
    return this.reservations.updateStatus(request.user, id, dto.status);
  }
}
