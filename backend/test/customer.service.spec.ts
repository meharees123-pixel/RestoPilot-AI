import { Model, Types } from "mongoose";
import { AuthenticatedRequest } from "../src/modules/auth/auth.guard";
import { UserRole } from "../src/modules/auth/user.schema";
import { CustomerDocument } from "../src/modules/customer/customer.schema";
import { CustomerService } from "../src/modules/customer/customer.service";
import { OrderDocument } from "../src/modules/order/order.schema";

describe("CustomerService", () => {
  it("limits branch managers to customers with orders at assigned branches", async () => {
    const restaurantId = new Types.ObjectId();
    const assignedBranchId = new Types.ObjectId();
    const customerId = new Types.ObjectId();
    const distinct = jest.fn().mockResolvedValue([customerId]);
    const limit = jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue([]) });
    const sort = jest.fn().mockReturnValue({ limit });
    const find = jest.fn().mockReturnValue({ sort });
    const service = new CustomerService(
      { find } as unknown as Model<CustomerDocument>,
      { distinct } as unknown as Model<OrderDocument>,
    );
    const user = {
      role: UserRole.BRANCH_MANAGER,
      restaurantId: restaurantId.toString(),
      branchIds: [assignedBranchId.toString()],
    } as AuthenticatedRequest["user"];

    await service.list(user);

    expect(distinct).toHaveBeenCalledWith("customerId", {
      restaurantId,
      branchId: { $in: [assignedBranchId] },
    });
    expect(find).toHaveBeenCalledWith({
      restaurantId,
      _id: { $in: [customerId] },
    });
  });

  it("saves an explicitly requested preference inside the verified tenant and phone scope", async () => {
    const restaurantId = new Types.ObjectId();
    const findOneExec = jest.fn().mockResolvedValue(null);
    const findOne = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({ exec: findOneExec }),
    });
    const findOneAndUpdate = jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue({ preferences: ["Prefers mild spice"] }),
    });
    const service = new CustomerService(
      { findOne, findOneAndUpdate } as unknown as Model<CustomerDocument>,
      {} as Model<OrderDocument>,
    );

    await expect(service.addWhatsappPreference(
      restaurantId.toString(),
      "97455112233",
      " Prefers mild spice ",
    )).resolves.toEqual(["Prefers mild spice"]);

    expect(findOne).toHaveBeenCalledWith({
      restaurantId,
      whatsappNumber: "97455112233",
    });
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      { restaurantId, whatsappNumber: "97455112233" },
      expect.objectContaining({
        $setOnInsert: { restaurantId, whatsappNumber: "97455112233" },
        $addToSet: { preferences: "Prefers mild spice" },
      }),
      expect.objectContaining({ upsert: true, runValidators: true }),
    );
  });

  it("rejects sensitive preference data", async () => {
    const findOne = jest.fn();
    const service = new CustomerService(
      { findOne } as unknown as Model<CustomerDocument>,
      {} as Model<OrderDocument>,
    );

    await expect(service.addWhatsappPreference(
      new Types.ObjectId().toString(),
      "97455112233",
      "Remember my medical condition",
    )).rejects.toThrow("Sensitive personal information");
    expect(findOne).not.toHaveBeenCalled();
  });
});
