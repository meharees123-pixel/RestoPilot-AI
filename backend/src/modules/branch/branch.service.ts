import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { AuthenticatedRequest } from "../auth/auth.guard";
import { UserRole } from "../auth/user.schema";
import { Branch, BranchDocument, BranchStatus } from "./schemas/branch.schema";
import { CreateBranchDto, UpdateBranchHoursDto } from "./branch.dto";

@Injectable()
export class BranchService {
  constructor(@InjectModel(Branch.name) private readonly branches: Model<BranchDocument>) {}

  listActiveForRestaurant(restaurantId: string): Promise<BranchDocument[]> {
    return this.branches.find({
      restaurantId: new Types.ObjectId(restaurantId),
      status: BranchStatus.ACTIVE,
    }).sort({ name: 1 }).exec();
  }

  async list(user: AuthenticatedRequest["user"]): Promise<BranchDocument[]> {
    const filter: Record<string, unknown> = { restaurantId: new Types.ObjectId(user.restaurantId!) };
    if (user.role === UserRole.BRANCH_MANAGER) {
      filter._id = { $in: user.branchIds.map((id) => new Types.ObjectId(id)) };
    }
    return this.branches.find(filter).sort({ name: 1 }).exec();
  }

  async create(user: AuthenticatedRequest["user"], dto: CreateBranchDto): Promise<BranchDocument> {
    if (user.role === UserRole.BRANCH_MANAGER) {
      throw new ForbiddenException("Branch managers cannot create branches");
    }
    if ((dto.latitude === undefined) !== (dto.longitude === undefined)) {
      throw new BadRequestException("latitude and longitude must be provided together");
    }
    this.validateOperatingHours(dto.openingHours);

    const branch = new this.branches({
      ...dto,
      restaurantId: new Types.ObjectId(user.restaurantId!),
      ...(dto.latitude !== undefined && dto.longitude !== undefined
        ? { location: { type: "Point", coordinates: [dto.longitude, dto.latitude] } }
        : {}),
    });
    try {
      return await branch.save();
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === 11000) {
        throw new ConflictException("Branch name already exists in this restaurant");
      }
      throw error;
    }
  }

  async updateStatus(
    user: AuthenticatedRequest["user"],
    id: string,
    status: BranchStatus,
  ): Promise<BranchDocument> {
    const filter: Record<string, unknown> = {
      _id: new Types.ObjectId(id),
      restaurantId: new Types.ObjectId(user.restaurantId!),
    };
    if (user.role === UserRole.BRANCH_MANAGER) {
      filter._id = { $in: user.branchIds.map((branchId) => new Types.ObjectId(branchId)) };
    }

    const branch = await this.branches.findOneAndUpdate(filter, { $set: { status } }, { new: true });
    if (!branch) throw new NotFoundException("Branch was not found");
    return branch;
  }

  async updateHours(
    user: AuthenticatedRequest["user"],
    id: string,
    dto: UpdateBranchHoursDto,
  ): Promise<BranchDocument> {
    if (user.role === UserRole.BRANCH_MANAGER) {
      throw new ForbiddenException("Branch managers cannot update operating hours");
    }
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException("Invalid branch id");
    this.validateOperatingHours(dto.openingHours);
    const branch = await this.branches.findOneAndUpdate(
      {
        _id: new Types.ObjectId(id),
        restaurantId: new Types.ObjectId(user.restaurantId!),
      },
      { $set: { openingHours: dto.openingHours } },
      { new: true, runValidators: true },
    ).exec();
    if (!branch) throw new NotFoundException("Branch was not found");
    return branch;
  }

  private validateOperatingHours(
    hours: UpdateBranchHoursDto["openingHours"] | CreateBranchDto["openingHours"],
  ): void {
    if (!hours) return;
    const days = new Set(hours.map((item) => item.day));
    if (days.size !== hours.length) throw new BadRequestException("Each weekday can only appear once");
    if (hours.some((item) => !item.isClosed && (!item.opensAt || !item.closesAt))) {
      throw new BadRequestException("Open days require both opening and closing times");
    }
  }
}
