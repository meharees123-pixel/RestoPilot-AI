import { AgentOrchestratorService } from "../src/modules/agent/agent-orchestrator.service";
import { AgentToolsService } from "../src/modules/agent/agent-tools.service";
import { OpenAIResponsesService } from "../src/modules/agent/openai-responses.service";
import { ConversationMessageDocument, MessageDirection } from "../src/modules/conversation/schemas/message.schema";
import { ConversationService } from "../src/modules/conversation/services/conversation.service";
import { CustomerService } from "../src/modules/customer/customer.service";
import { TenantService } from "../src/modules/tenant/tenant.service";

describe("AgentOrchestratorService", () => {
  const inbound = {
    direction: MessageDirection.INBOUND,
    text: "Where is my order FF-00000001?",
  } as ConversationMessageDocument;

  function setup() {
    const conversations = {
      listRecentTextMessages: jest.fn().mockResolvedValue([inbound]),
      getConversation: jest.fn().mockResolvedValue(null),
    };
    const customers = {
      findByWhatsappNumber: jest.fn().mockResolvedValue({
        preferences: ["Prefers mild spice"],
      }),
    };
    const tenants = {
      findActiveById: jest.fn().mockResolvedValue({ name: "Test Restaurant" }),
    };
    const tools = {
      getTools: jest.fn().mockReturnValue([{ type: "function", name: "get_order_status" }]),
      execute: jest.fn().mockResolvedValue({ status: "preparing" }),
    };
    const openai = {
      createResponse: jest.fn()
        .mockResolvedValueOnce({
          output: [{
            type: "function_call",
            name: "get_order_status",
            call_id: "call_1",
            arguments: JSON.stringify({ order_number: "FF-00000001" }),
          }],
        })
        .mockResolvedValueOnce({
          output: [{
            type: "message",
            content: [{ type: "output_text", text: "Your order is being prepared." }],
          }],
        }),
    };
    const service = new AgentOrchestratorService(
      conversations as unknown as ConversationService,
      customers as unknown as CustomerService,
      tenants as unknown as TenantService,
      tools as unknown as AgentToolsService,
      openai as unknown as OpenAIResponsesService,
    );
    return { service, conversations, customers, tenants, tools, openai };
  }

  it("executes a model-requested service tool and returns the final response", async () => {
    const { service, conversations, tools, openai } = setup();

    await expect(service.processCustomerMessage(
      "restaurant-1",
      "97455112233",
      "Where is my order FF-00000001?",
    )).resolves.toBe("Your order is being prepared.");

    expect(conversations.listRecentTextMessages).toHaveBeenCalledWith(
      "restaurant-1",
      "97455112233",
      12,
    );
    expect(tools.execute).toHaveBeenCalledWith(
      "get_order_status",
      { order_number: "FF-00000001" },
      {
        restaurantId: "restaurant-1",
        customerPhone: "97455112233",
        customerMessage: "Where is my order FF-00000001?",
      },
    );
    const secondInput = openai.createResponse.mock.calls[1][1] as Record<string, unknown>[];
    expect(secondInput).toContainEqual(expect.objectContaining({
      type: "function_call_output",
      call_id: "call_1",
      output: JSON.stringify({ status: "preparing" }),
    }));
    expect(openai.createResponse.mock.calls[0][0]).toContain("Prefers mild spice");
  });

  it("does not execute malformed function-call JSON", async () => {
    const { service, tools, openai } = setup();
    openai.createResponse.mockReset()
      .mockResolvedValueOnce({
        output: [{
          type: "function_call",
          name: "get_order_status",
          call_id: "call_bad",
          arguments: "{not json",
        }],
      })
      .mockResolvedValueOnce({
        output: [{
          type: "message",
          content: [{ type: "output_text", text: "Please share your order number." }],
        }],
      });

    await expect(service.processCustomerMessage(
      "restaurant-1",
      "97455112233",
      "Where is my order?",
    )).resolves.toBe("Please share your order number.");

    expect(tools.execute).not.toHaveBeenCalled();
    expect(openai.createResponse.mock.calls[1][1]).toContainEqual(expect.objectContaining({
      type: "function_call_output",
      output: JSON.stringify({ error: "Tool arguments must be valid JSON." }),
    }));
  });

  it("limits the final WhatsApp response to 4096 characters", async () => {
    const { service, openai } = setup();
    openai.createResponse.mockReset().mockResolvedValueOnce({
      output: [{
        type: "message",
        content: [{ type: "output_text", text: "😀".repeat(3000) }],
      }],
    });

    const response = await service.processCustomerMessage(
      "restaurant-1",
      "97455112233",
      "Tell me more.",
    );

    expect(response.length).toBeLessThanOrEqual(4096);
    expect(response.endsWith("… Reply again if you need more information.")).toBe(true);
  });
});
