import { ForbiddenException } from "@nestjs/common";
import { Model, Types } from "mongoose";
import { BranchDocument } from "../src/modules/branch/schemas/branch.schema";
import { ReservationService } from "../src/modules/reservation/reservation.service";
import { ReservationDocument } from "../src/modules/reservation/reservation.schema";

describe("ReservationService", () => {
  const restaurantId = new Types.ObjectId();
  const branchId = new Types.ObjectId();

  function setup() {
    const branch = { _id: branchId };
    const branchQuery = {
      sort: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(branch),
    };
    const branches = { findOne: jest.fn().mockReturnValue(branchQuery) };
    const reservations = { create: jest.fn().mockResolvedValue({ status: "pending" }) };
    return {
      branches,
      reservations,
      service: new ReservationService(
        reservations as unknown as Model<ReservationDocument>,
        branches as unknown as Model<BranchDocument>,
      ),
    };
  }

  it("creates a reservation using an active branch from the same tenant", async () => {
    const { branches, reservations, service } = setup();
    const dto = {
      customerPhone: "97455112233",
      customerName: "Guest Name",
      guests: 2,
      date: "2099-12-01",
      time: "19:30",
    };

    await service.create(restaurantId.toString(), dto);

    expect(branches.findOne).toHaveBeenCalledWith({
      restaurantId,
      status: "active",
    });
    expect(reservations.create).toHaveBeenCalledWith(expect.objectContaining({
      restaurantId,
      branchId,
      customerPhone: dto.customerPhone,
      status: "pending",
    }));
  });

  it("rejects a branch manager attempting to book outside assigned branches", async () => {
    const { branches, service } = setup();
    const otherBranchId = new Types.ObjectId().toString();

    await expect(service.create(restaurantId.toString(), {
      branchId: otherBranchId,
      customerPhone: "97455112233",
      customerName: "Guest Name",
      guests: 2,
      date: "2099-12-01",
      time: "19:30",
    }, [branchId.toString()])).rejects.toBeInstanceOf(ForbiddenException);
    expect(branches.findOne).not.toHaveBeenCalled();
  });
});
