import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { AuthModule } from "../auth/auth.module";
import { Branch, BranchSchema } from "../branch/schemas/branch.schema";
import { RolesGuard } from "../../common/roles.guard";
import { TenantContextGuard } from "../../common/tenant-context.guard";
import { ReservationController } from "./reservation.controller";
import { Reservation, ReservationSchema } from "./reservation.schema";
import { ReservationService } from "./reservation.service";

@Module({
  imports: [
    AuthModule,
    MongooseModule.forFeature([
      { name: Reservation.name, schema: ReservationSchema },
      { name: Branch.name, schema: BranchSchema },
    ]),
  ],
  controllers: [ReservationController],
  providers: [ReservationService, RolesGuard, TenantContextGuard],
  exports: [ReservationService],
})
export class ReservationModule {}
