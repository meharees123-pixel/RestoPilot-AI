import { HttpException, Injectable, Logger } from "@nestjs/common";
import { BranchService } from "../branch/branch.service";
import { CustomerService } from "../customer/customer.service";
import { ConversationService } from "../conversation/services/conversation.service";
import { MenuService } from "../menu/menu.service";
import { OrderService } from "../order/order.service";
import { CreateReservationDto } from "../reservation/reservation.dto";
import { ReservationService } from "../reservation/reservation.service";
import { TenantService } from "../tenant/tenant.service";
import { KnowledgeService } from "../knowledge/knowledge.service";
import { AgentToolContext, ResponsesFunctionTool } from "./agent.types";

const stringParameter = (description: string, maxLength = 256) => ({
  type: "string",
  description,
  minLength: 1,
  maxLength,
});

const functionTool = (
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[],
): ResponsesFunctionTool => ({
  type: "function",
  name,
  description,
  strict: true,
  parameters: {
    type: "object",
    properties,
    required,
    additionalProperties: false,
  },
});

const tools: ResponsesFunctionTool[] = [
  functionTool("get_menu", "Read the restaurant's active menu and prices.", {}, []),
  functionTool("get_opening_hours", "Read active branch names and opening hours.", {}, []),
  functionTool(
    "search_restaurant_knowledge",
    "Search this restaurant's approved FAQ, policies and other knowledge for a factual answer.",
    { query: stringParameter("Short query describing the customer's question.", 500) },
    ["query"],
  ),
  functionTool("get_customer_preferences", "Read preferences saved for this WhatsApp customer.", {}, []),
  functionTool(
    "remember_customer_preference",
    "Save a customer preference only when the customer explicitly asks you to remember or save it.",
    { preference: stringParameter("A short, non-sensitive preference stated by the customer.", 120) },
    ["preference"],
  ),
  functionTool(
    "forget_customer_preference",
    "Remove one saved customer preference when the customer asks you to forget it.",
    { preference: stringParameter("The exact preference to remove.", 120) },
    ["preference"],
  ),
  functionTool(
    "forget_all_customer_preferences",
    "Remove all saved preferences when the customer explicitly asks you to forget all of them.",
    {},
    [],
  ),
  functionTool(
    "get_order_status",
    "Look up an order belonging to the current WhatsApp customer.",
    { order_number: stringParameter("Customer-provided order number.", 40) },
    ["order_number"],
  ),
  functionTool("get_reservations", "List upcoming reservations belonging to the current WhatsApp customer.", {}, []),
  functionTool(
    "create_reservation",
    "Create a pending reservation only after the customer explicitly asks to book and provides the required details.",
    {
      customer_name: stringParameter("Name provided by the customer for the reservation.", 120),
      guests: { type: "integer", minimum: 1, maximum: 20 },
      date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
      time: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" },
    },
    ["customer_name", "guests", "date", "time"],
  ),
  functionTool(
    "cancel_reservation",
    "Cancel an upcoming reservation for the current customer on the specified date.",
    { date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" } },
    ["date"],
  ),
  functionTool("get_contact_details", "Read the restaurant's contact details.", {}, []),
];

class InvalidAgentToolArgumentsError extends Error {}

@Injectable()
export class AgentToolsService {
  private readonly logger = new Logger(AgentToolsService.name);

  constructor(
    private readonly menus: MenuService,
    private readonly branches: BranchService,
    private readonly customers: CustomerService,
    private readonly reservations: ReservationService,
    private readonly orders: OrderService,
    private readonly conversations: ConversationService,
    private readonly tenants: TenantService,
    private readonly knowledge: KnowledgeService,
  ) {}

  getTools(): ResponsesFunctionTool[] {
    return tools;
  }

  async execute(
    name: string,
    rawArguments: unknown,
    context: AgentToolContext,
  ): Promise<unknown> {
    let args: Record<string, unknown>;
    try {
      args = this.objectArguments(rawArguments);
    } catch (error) {
      if (error instanceof InvalidAgentToolArgumentsError) {
        return { error: error.message };
      }
      throw error;
    }
    try {
      switch (name) {
        case "get_menu":
          this.assertKeys(args, []);
          return { menu: await this.menus.getPublicMenu(context.restaurantId) };
        case "get_opening_hours": {
          this.assertKeys(args, []);
          const branches = await this.branches.listActiveForRestaurant(context.restaurantId);
          return {
            branches: branches.map((branch) => ({
              name: branch.name,
              openingHours: branch.openingHours,
            })),
          };
        }
        case "search_restaurant_knowledge": {
          this.assertKeys(args, ["query"]);
          return {
            results: await this.knowledge.search(
              context.restaurantId,
              this.requiredString(args, "query", 500),
            ),
          };
        }
        case "get_customer_preferences": {
          this.assertKeys(args, []);
          const customer = await this.customers.findByWhatsappNumber(
            context.restaurantId,
            context.customerPhone,
          );
          return { preferences: customer?.preferences ?? [] };
        }
        case "remember_customer_preference": {
          this.assertKeys(args, ["preference"]);
          if (!this.isExplicitMemoryRequest(context.customerMessage)) {
            return { error: "Ask the customer to explicitly request saving this preference first." };
          }
          return {
            preferences: await this.customers.addWhatsappPreference(
              context.restaurantId,
              context.customerPhone,
              this.requiredString(args, "preference", 120),
            ),
          };
        }
        case "forget_customer_preference": {
          this.assertKeys(args, ["preference"]);
          if (!this.isExplicitForgetRequest(context.customerMessage)) {
            return { error: "The customer must explicitly request forgetting this preference." };
          }
          return {
            preferences: await this.customers.removeWhatsappPreference(
              context.restaurantId,
              context.customerPhone,
              this.requiredString(args, "preference", 120),
            ),
          };
        }
        case "forget_all_customer_preferences": {
          this.assertKeys(args, []);
          if (!/\b(forget|remove|delete|clear)\b.{0,30}\b(all|every)\b.{0,30}\b(preferences?|memories)\b/i.test(context.customerMessage)) {
            return { error: "The customer must explicitly request forgetting all preferences." };
          }
          await this.customers.clearWhatsappPreferences(context.restaurantId, context.customerPhone);
          return { preferences: [] };
        }
        case "get_order_status": {
          this.assertKeys(args, ["order_number"]);
          const order = await this.orders.findForWhatsappCustomer(
            context.restaurantId,
            context.customerPhone,
            this.requiredString(args, "order_number", 40),
          );
          if (!order) return { error: "No matching order was found for this WhatsApp number." };
          return {
            orderNumber: order.orderNumber,
            status: order.status,
            items: order.items.map((item) => ({ name: item.name, quantity: item.quantity })),
            deliveryType: order.deliveryType,
          };
        }
        case "get_reservations": {
          this.assertKeys(args, []);
          const reservations = await this.reservations.findUpcomingForCustomer(
            context.restaurantId,
            context.customerPhone,
          );
          return {
            reservations: reservations.map((reservation) => ({
              date: reservation.date.toISOString().slice(0, 10),
              time: reservation.time,
              guests: reservation.guests,
              status: reservation.status,
            })),
          };
        }
        case "create_reservation": {
          this.assertKeys(args, ["customer_name", "guests", "date", "time"]);
          if (!this.isExplicitBookingRequest(context.customerMessage)) {
            return { error: "The customer has not explicitly asked to make a reservation." };
          }
          const dto: CreateReservationDto = {
            customerPhone: context.customerPhone,
            customerName: context.customerName ?? this.requiredString(args, "customer_name", 120),
            guests: this.requiredInteger(args, "guests", 1, 20),
            date: this.requiredString(args, "date", 10),
            time: this.requiredString(args, "time", 5),
          };
          const reservation = await this.reservations.create(context.restaurantId, dto);
          await this.conversations.clearReservationWorkflow(
            context.restaurantId,
            context.customerPhone,
          );
          return {
            status: reservation.status,
            date: reservation.date.toISOString().slice(0, 10),
            time: reservation.time,
            guests: reservation.guests,
            customerName: reservation.customerName,
          };
        }
        case "cancel_reservation": {
          this.assertKeys(args, ["date"]);
          const reservation = await this.reservations.cancelForCustomer(
            context.restaurantId,
            context.customerPhone,
            this.requiredString(args, "date", 10),
          );
          if (!reservation) return { error: "No upcoming reservation was found for that date." };
          return {
            status: reservation.status,
            date: reservation.date.toISOString().slice(0, 10),
            time: reservation.time,
          };
        }
        case "get_contact_details": {
          this.assertKeys(args, []);
          const restaurant = await this.tenants.findActiveById(context.restaurantId);
          if (!restaurant) return { error: "Restaurant contact details are unavailable." };
          return {
            name: restaurant.name,
            phone: restaurant.phone,
            email: restaurant.email,
            whatsapp: restaurant.restaurantWhatsappNumber,
          };
        }
        default:
          this.logger.warn(`Ignoring unrecognized agent tool: ${name}`);
          return { error: "Unsupported tool." };
      }
    } catch (error) {
      if (error instanceof InvalidAgentToolArgumentsError) {
        return { error: error.message };
      }
      if (!(error instanceof HttpException)) throw error;
      const response = error.getResponse();
      const message = typeof response === "string"
        ? response
        : typeof response === "object" && response !== null && "message" in response
          ? response.message
          : error.message;
      return {
        error: Array.isArray(message) ? message.join("; ") : String(message),
      };
    }
  }

  private objectArguments(value: unknown): Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new InvalidAgentToolArgumentsError("Tool arguments must be a JSON object.");
    }
    return value as Record<string, unknown>;
  }

  private assertKeys(args: Record<string, unknown>, required: string[]): void {
    const allowed = new Set(required);
    if (Object.keys(args).some((key) => !allowed.has(key))) {
      throw new InvalidAgentToolArgumentsError("Tool arguments contain unsupported fields.");
    }
    if (required.some((key) => !(key in args))) {
      throw new InvalidAgentToolArgumentsError("Tool arguments are missing required fields.");
    }
  }

  private requiredString(
    args: Record<string, unknown>,
    key: string,
    maxLength: number,
  ): string {
    const value = args[key];
    if (typeof value !== "string" || !value.trim() || value.length > maxLength) {
      throw new InvalidAgentToolArgumentsError(`Invalid ${key} tool argument.`);
    }
    return value.trim();
  }

  private requiredInteger(
    args: Record<string, unknown>,
    key: string,
    minimum: number,
    maximum: number,
  ): number {
    const value = args[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < minimum || value > maximum) {
      throw new InvalidAgentToolArgumentsError(`Invalid ${key} tool argument.`);
    }
    return value;
  }

  private isExplicitMemoryRequest(text: string): boolean {
    if (/\b(don't|do not|never|not)\b.{0,24}\b(remember|save|store)\b/i.test(text)) return false;
    return /\b(remember|save|store|keep in mind|don't forget)\b/i.test(text);
  }

  private isExplicitForgetRequest(text: string): boolean {
    if (/\b(don't|do not|never)\b.{0,20}\bforget\b/i.test(text)) return false;
    return /\b(forget|remove|delete|stop remembering)\b/i.test(text);
  }

  private isExplicitBookingRequest(text: string): boolean {
    if (/\b(don't|do not|never|not)\b.{0,30}\b(book|reserve|reservation)\b/i.test(text)) return false;
    return /\b(book|reserve|reservation)\b/i.test(text);
  }
}
