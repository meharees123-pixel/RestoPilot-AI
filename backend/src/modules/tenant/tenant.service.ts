import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { Restaurant, RestaurantDocument, RestaurantStatus } from "./schemas/restaurant.schema";

@Injectable()
export class TenantService {
  constructor(
    @InjectModel(Restaurant.name)
    private readonly restaurants: Model<RestaurantDocument>,
  ) {}

  findActiveByPhoneNumberId(phoneNumberId: string): Promise<RestaurantDocument | null> {
    return this.restaurants.findOne({
      phoneNumberId,
      status: RestaurantStatus.ACTIVE,
    }).exec();
  }

  findActiveById(restaurantId: string): Promise<RestaurantDocument | null> {
    if (!Types.ObjectId.isValid(restaurantId)) return Promise.resolve(null);
    return this.restaurants.findOne({
      _id: new Types.ObjectId(restaurantId),
      status: RestaurantStatus.ACTIVE,
    }).exec();
  }
}
