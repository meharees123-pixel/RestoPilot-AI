import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { Restaurant, RestaurantSchema } from "./schemas/restaurant.schema";
import { TenantService } from "./tenant.service";

@Module({
  imports: [MongooseModule.forFeature([{ name: Restaurant.name, schema: RestaurantSchema }])],
  providers: [TenantService],
  exports: [MongooseModule, TenantService],
})
export class TenantModule {}
