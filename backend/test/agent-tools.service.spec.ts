import { AgentToolsService } from "../src/modules/agent/agent-tools.service";
import { BranchService } from "../src/modules/branch/branch.service";
import { ConversationService } from "../src/modules/conversation/services/conversation.service";
import { CustomerService } from "../src/modules/customer/customer.service";
import { KnowledgeService } from "../src/modules/knowledge/knowledge.service";
import { MenuService } from "../src/modules/menu/menu.service";
import { OrderService } from "../src/modules/order/order.service";
import { ReservationService } from "../src/modules/reservation/reservation.service";
import { TenantService } from "../src/modules/tenant/tenant.service";

describe("AgentToolsService", () => {
  function setup() {
    const menus = { getPublicMenu: jest.fn().mockResolvedValue([]) };
    const customers = {
      findByWhatsappNumber: jest.fn().mockResolvedValue(null),
      addWhatsappPreference: jest.fn().mockResolvedValue(["Prefers mild spice"]),
    };
    const service = new AgentToolsService(
      menus as unknown as MenuService,
      {} as BranchService,
      customers as unknown as CustomerService,
      {} as ReservationService,
      {} as OrderService,
      {} as ConversationService,
      {} as TenantService,
      {} as KnowledgeService,
    );
    return { service, menus, customers };
  }

  it("defines strict tools without tenant or customer identifiers", () => {
    const { service } = setup();
    const menuTool = service.getTools().find((tool) => tool.name === "get_menu");

    expect(menuTool?.strict).toBe(true);
    expect(menuTool?.parameters).toEqual({
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false,
    });
  });

  it("uses only the trusted tenant and phone for menu and preference services", async () => {
    const { service, menus, customers } = setup();
    const context = {
      restaurantId: "trusted-restaurant",
      customerPhone: "97455112233",
      customerMessage: "Please remember that I prefer mild spice.",
    };

    await service.execute("get_menu", {}, context);
    await service.execute("remember_customer_preference", {
      preference: "Prefers mild spice",
    }, context);

    expect(menus.getPublicMenu).toHaveBeenCalledWith("trusted-restaurant");
    expect(customers.addWhatsappPreference).toHaveBeenCalledWith(
      "trusted-restaurant",
      "97455112233",
      "Prefers mild spice",
    );
  });

  it("refuses preference storage unless the customer explicitly asks", async () => {
    const { service, customers } = setup();

    await expect(service.execute("remember_customer_preference", {
      preference: "Prefers mild spice",
    }, {
      restaurantId: "trusted-restaurant",
      customerPhone: "97455112233",
      customerMessage: "I like mild spice.",
    })).resolves.toEqual({
      error: "Ask the customer to explicitly request saving this preference first.",
    });
    expect(customers.addWhatsappPreference).not.toHaveBeenCalled();
  });

  it("rejects model-supplied tenant identifiers", async () => {
    const { service, menus } = setup();

    await expect(service.execute("get_menu", {
      restaurantId: "attacker-controlled",
    }, {
      restaurantId: "trusted-restaurant",
      customerPhone: "97455112233",
      customerMessage: "Show me the menu",
    })).resolves.toEqual({ error: "Tool arguments contain unsupported fields." });
    expect(menus.getPublicMenu).not.toHaveBeenCalled();
  });
});
