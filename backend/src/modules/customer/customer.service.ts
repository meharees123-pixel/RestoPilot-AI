import { BadRequestException, ConflictException, Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { AuthenticatedRequest } from "../auth/auth.guard";
import { UserRole } from "../auth/user.schema";
import { Customer, CustomerDocument } from "./customer.schema";
import { CreateCustomerDto } from "./customer.dto";
import { Order, OrderDocument } from "../order/order.schema";

@Injectable()
export class CustomerService {
  constructor(
    @InjectModel(Customer.name) private readonly customers: Model<CustomerDocument>,
    @InjectModel(Order.name) private readonly orders: Model<OrderDocument>,
  ) {}

  async list(user: AuthenticatedRequest["user"]): Promise<CustomerDocument[]> {
    const restaurantId = new Types.ObjectId(user.restaurantId!);
    const filter: Record<string, unknown> = { restaurantId };
    if (user.role === UserRole.BRANCH_MANAGER) {
      const customerIds = await this.orders.distinct("customerId", {
        restaurantId,
        branchId: { $in: user.branchIds.map((id) => new Types.ObjectId(id)) },
      });
      filter._id = { $in: customerIds };
    }
    return this.customers.find(filter)
      .sort({ lastOrderDate: -1, createdAt: -1 }).limit(100).exec();
  }

  async create(restaurantId: string, dto: CreateCustomerDto): Promise<CustomerDocument> {
    try {
      return await this.customers.create({
        ...dto,
        restaurantId: new Types.ObjectId(restaurantId),
      });
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === 11000) {
        throw new ConflictException("Customer already exists in this restaurant");
      }
      throw error;
    }
  }

  findByWhatsappNumber(
    restaurantId: string,
    whatsappNumber: string,
  ): Promise<CustomerDocument | null> {
    if (!Types.ObjectId.isValid(restaurantId)) return Promise.resolve(null);
    return this.customers.findOne({
      restaurantId: new Types.ObjectId(restaurantId),
      whatsappNumber,
    }).exec();
  }

  async addWhatsappPreference(
    restaurantId: string,
    whatsappNumber: string,
    preference: string,
  ): Promise<string[]> {
    const normalized = preference.trim();
    if (!normalized || normalized.length > 120) {
      throw new BadRequestException("Preference must contain 1–120 characters");
    }
    if (!Types.ObjectId.isValid(restaurantId)) {
      throw new BadRequestException("Invalid restaurantId");
    }
    const filter = { restaurantId: new Types.ObjectId(restaurantId), whatsappNumber };
    if (/\b(allerg(y|ic)|medical|health|religion|politic|ethnic|racial|sexual|disabilit|diagnos|pregnan)\b/i.test(normalized)) {
      throw new BadRequestException("Sensitive personal information cannot be saved as a preference");
    }
    const existing = await this.customers.findOne(filter).select({ preferences: 1 }).exec();
    if (
      existing &&
      existing.preferences.length >= 20 &&
      !existing.preferences.includes(normalized)
    ) {
      throw new BadRequestException("A customer can save up to 20 preferences");
    }
    let customer: CustomerDocument | null;
    try {
      customer = await this.customers.findOneAndUpdate(
        filter,
        {
          $setOnInsert: { restaurantId: filter.restaurantId, whatsappNumber },
          $addToSet: { preferences: normalized },
        },
        { new: true, upsert: true, setDefaultsOnInsert: true, runValidators: true },
      ).exec();
    } catch (error) {
      if (!this.isDuplicateKeyError(error)) throw error;
      customer = await this.customers.findOneAndUpdate(
        filter,
        { $addToSet: { preferences: normalized } },
        { new: true },
      ).exec();
    }
    if (!customer) throw new Error("Customer preference could not be saved");
    return customer.preferences;
  }

  async removeWhatsappPreference(
    restaurantId: string,
    whatsappNumber: string,
    preference: string,
  ): Promise<string[]> {
    if (!Types.ObjectId.isValid(restaurantId)) {
      throw new BadRequestException("Invalid restaurantId");
    }
    const customer = await this.customers.findOneAndUpdate(
      { restaurantId: new Types.ObjectId(restaurantId), whatsappNumber },
      { $pull: { preferences: preference.trim() } },
      { new: true },
    ).exec();
    return customer?.preferences ?? [];
  }

  async clearWhatsappPreferences(
    restaurantId: string,
    whatsappNumber: string,
  ): Promise<void> {
    if (!Types.ObjectId.isValid(restaurantId)) {
      throw new BadRequestException("Invalid restaurantId");
    }
    await this.customers.updateOne(
      { restaurantId: new Types.ObjectId(restaurantId), whatsappNumber },
      { $set: { preferences: [] } },
    ).exec();
  }

  private isDuplicateKeyError(error: unknown): error is { code: number } {
    return typeof error === "object" && error !== null && "code" in error && error.code === 11000;
  }
}
