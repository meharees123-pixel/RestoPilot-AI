import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { AuthenticatedRequest } from "../auth/auth.guard";
import { UserRole } from "../auth/user.schema";
import { Branch, BranchDocument, BranchStatus } from "../branch/schemas/branch.schema";
import { CreateReservationDto } from "./reservation.dto";
import { Reservation, ReservationDocument, ReservationStatus } from "./reservation.schema";

const transitions: Record<ReservationStatus, ReservationStatus[]> = {
  [ReservationStatus.PENDING]: [ReservationStatus.CONFIRMED, ReservationStatus.CANCELLED],
  [ReservationStatus.CONFIRMED]: [ReservationStatus.CANCELLED, ReservationStatus.COMPLETED],
  [ReservationStatus.CANCELLED]: [],
  [ReservationStatus.COMPLETED]: [],
};

@Injectable()
export class ReservationService {
  constructor(
    @InjectModel(Reservation.name) private readonly reservations: Model<ReservationDocument>,
    @InjectModel(Branch.name) private readonly branches: Model<BranchDocument>,
  ) {}

  async list(user: AuthenticatedRequest["user"]): Promise<ReservationDocument[]> {
    const filter: Record<string, unknown> = {
      restaurantId: new Types.ObjectId(user.restaurantId!),
    };
    if (user.role === UserRole.BRANCH_MANAGER) {
      filter.branchId = { $in: user.branchIds.map((id) => new Types.ObjectId(id)) };
    }
    return this.reservations.find(filter).sort({ date: 1, time: 1 }).limit(200).exec();
  }

  async create(
    restaurantId: string,
    dto: CreateReservationDto,
    allowedBranchIds?: string[],
  ): Promise<ReservationDocument> {
    if (!Types.ObjectId.isValid(restaurantId)) {
      throw new BadRequestException("Invalid restaurantId");
    }
    if (!/^\+?\d{5,20}$/.test(dto.customerPhone)) {
      throw new BadRequestException("Invalid customer phone number");
    }
    if (dto.customerName.trim().length < 2 || dto.customerName.trim().length > 120) {
      throw new BadRequestException("Invalid customer name");
    }
    if (!Number.isInteger(dto.guests) || dto.guests < 1 || dto.guests > 20) {
      throw new BadRequestException("Guests must be between 1 and 20");
    }
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(dto.time)) {
      throw new BadRequestException("Invalid reservation time");
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dto.date)) {
      throw new BadRequestException("Reservation date must use YYYY-MM-DD");
    }
    const tenantId = new Types.ObjectId(restaurantId);
    const date = new Date(`${dto.date}T00:00:00.000Z`);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== dto.date) {
      throw new BadRequestException("Invalid reservation date");
    }
    const current = this.qatarDateTime();
    if (dto.date < current.date || (dto.date === current.date && dto.time <= current.time)) {
      throw new BadRequestException("Reservation must be scheduled for a future time");
    }

    const branchFilter: Record<string, unknown> = {
      restaurantId: tenantId,
      status: BranchStatus.ACTIVE,
    };
    if (dto.branchId && !Types.ObjectId.isValid(dto.branchId)) {
      throw new BadRequestException("Invalid branchId");
    }
    if (allowedBranchIds) {
      const allowedIds = allowedBranchIds.filter((id) => Types.ObjectId.isValid(id));
      if (dto.branchId && !allowedIds.includes(dto.branchId)) {
        throw new ForbiddenException("Branch is not assigned to this user");
      }
      branchFilter._id = dto.branchId
        ? new Types.ObjectId(dto.branchId)
        : { $in: allowedIds.map((id) => new Types.ObjectId(id)) };
    }
    if (dto.branchId) {
      branchFilter._id = new Types.ObjectId(dto.branchId);
    }
    const branch = await this.branches.findOne(branchFilter).sort({ name: 1 }).exec();
    if (!branch) {
      throw new NotFoundException("No active branch was found for this restaurant");
    }

    return this.reservations.create({
      restaurantId: tenantId,
      branchId: branch._id,
      customerPhone: dto.customerPhone,
      customerName: dto.customerName.trim(),
      guests: dto.guests,
      date,
      time: dto.time,
      notes: dto.notes,
      status: ReservationStatus.PENDING,
    });
  }

  findUpcomingForCustomer(
    restaurantId: string,
    customerPhone: string,
  ): Promise<ReservationDocument[]> {
    const current = this.qatarDateTime();
    return this.reservations.find({
      restaurantId: new Types.ObjectId(restaurantId),
      customerPhone,
      $or: [
        { date: { $gt: new Date(`${current.date}T00:00:00.000Z`) } },
        { date: new Date(`${current.date}T00:00:00.000Z`), time: { $gte: current.time } },
      ],
      status: { $in: [ReservationStatus.PENDING, ReservationStatus.CONFIRMED] },
    }).sort({ date: 1, time: 1 }).limit(10).exec();
  }

  async cancelForCustomer(
    restaurantId: string,
    customerPhone: string,
    reservationDate?: string,
  ): Promise<ReservationDocument | null> {
    const current = this.qatarDateTime();
    const filter: Record<string, unknown> = {
      restaurantId: new Types.ObjectId(restaurantId),
      customerPhone,
      $or: [
        { date: { $gt: new Date(`${current.date}T00:00:00.000Z`) } },
        { date: new Date(`${current.date}T00:00:00.000Z`), time: { $gte: current.time } },
      ],
      status: { $in: [ReservationStatus.PENDING, ReservationStatus.CONFIRMED] },
    };
    if (reservationDate !== undefined) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(reservationDate)) {
        throw new BadRequestException("Reservation date must use YYYY-MM-DD");
      }
      const date = new Date(`${reservationDate}T00:00:00.000Z`);
      if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== reservationDate) {
        throw new BadRequestException("Invalid reservation date");
      }
      filter.date = date;
    }
    const reservation = await this.reservations.findOneAndUpdate(
      filter,
      { $set: { status: ReservationStatus.CANCELLED } },
      { new: true, sort: { date: 1, time: 1 }, runValidators: true },
    ).exec();
    return reservation;
  }

  async updateStatus(
    user: AuthenticatedRequest["user"],
    id: string,
    nextStatus: ReservationStatus,
  ): Promise<ReservationDocument> {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException("Invalid reservation id");
    const filter: Record<string, unknown> = {
      _id: new Types.ObjectId(id),
      restaurantId: new Types.ObjectId(user.restaurantId!),
    };
    if (user.role === UserRole.BRANCH_MANAGER) {
      filter.branchId = { $in: user.branchIds.map((branchId) => new Types.ObjectId(branchId)) };
    }

    const reservation = await this.reservations.findOne(filter).exec();
    if (!reservation) throw new NotFoundException("Reservation was not found");
    if (!transitions[reservation.status].includes(nextStatus)) {
      throw new ConflictException(
        `Cannot move reservation from ${reservation.status} to ${nextStatus}`,
      );
    }
    const updated = await this.reservations.findOneAndUpdate(
      { ...filter, status: reservation.status },
      { $set: { status: nextStatus } },
      { new: true, runValidators: true },
    ).exec();
    if (!updated) throw new ConflictException("Reservation changed concurrently; reload and retry");
    return updated;
  }

  private qatarDateTime(): { date: string; time: string } {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Qatar",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date());
    const values = new Map(parts.map((part) => [part.type, part.value]));
    const year = values.get("year");
    const month = values.get("month");
    const day = values.get("day");
    const hour = values.get("hour");
    const minute = values.get("minute");
    if (!year || !month || !day || !hour || !minute) {
      throw new Error("Unable to resolve current Qatar date and time");
    }
    return {
      date: `${year}-${month}-${day}`,
      time: `${hour}:${minute}`,
    };
  }
}
