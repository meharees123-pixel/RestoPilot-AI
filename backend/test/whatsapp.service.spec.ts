import { BadRequestException, ForbiddenException, Logger } from "@nestjs/common";
import { HttpService } from "@nestjs/axios";
import { Types } from "mongoose";
import { createHmac } from "node:crypto";
import { of, throwError } from "rxjs";
import { AgentOrchestratorService } from "../src/modules/agent/agent-orchestrator.service";
import { ConversationService } from "../src/modules/conversation/services/conversation.service";
import { TenantService } from "../src/modules/tenant/tenant.service";
import { WhatsappConfigService } from "../src/modules/whatsapp/config/whatsapp.config";
import { WhatsappWebhookDto } from "../src/modules/whatsapp/dto/whatsapp-webhook.dto";
import { WhatsappService } from "../src/modules/whatsapp/services/whatsapp.service";

describe("WhatsappService", () => {
  const restaurantId = new Types.ObjectId();
  const conversationId = new Types.ObjectId();
  const incomingMessage = {
    from: "97455112233",
    id: "wamid.test-message-id",
    timestamp: "1764261977",
    type: "text",
    text: { body: "MENU" },
  };

  function webhook(message: unknown = incomingMessage): WhatsappWebhookDto {
    return {
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: "123456789" },
                messages: [message],
              },
            },
          ],
        },
      ],
    };
  }

  function setup(overrides?: {
    duplicate?: boolean;
    claimed?: boolean;
    post?: jest.Mock;
    debugLogging?: boolean;
    isProduction?: boolean;
  }) {
    const conversations = {
      recordInbound: jest.fn().mockResolvedValue({
        conversation: { _id: conversationId },
        message: { messageId: incomingMessage.id },
        duplicate: overrides?.duplicate ?? false,
      }),
      claimInboundForProcessing: jest.fn().mockResolvedValue(
        overrides?.claimed ?? !overrides?.duplicate,
      ),
      recordOutbound: jest.fn().mockResolvedValue({ messageId: "restopilot-outbound-id" }),
      markOutbound: jest.fn().mockResolvedValue(undefined),
      markInboundProcessed: jest.fn().mockResolvedValue(undefined),
      markInboundForRetry: jest.fn().mockResolvedValue(undefined),
    };
    const agent = {
      processCustomerMessage: jest.fn().mockResolvedValue("Today's menu"),
    };
    const tenants = {
      findActiveByPhoneNumberId: jest.fn().mockResolvedValue({
        _id: restaurantId,
      }),
    };
    const http = {
      post: overrides?.post ?? jest.fn().mockReturnValue(
        of({ status: 200, data: { messages: [{ id: "wamid.outbound-id" }] } }),
      ),
    };
    const config = {
      token: "test-access-token",
      phoneNumberId: "123456789",
      verifyToken: "test-verify-token",
      debugLogging: overrides?.debugLogging ?? false,
      signatureBypassEnabled: false,
      debugModeEnabled: false,
      isProduction: overrides?.isProduction ?? false,
    };

    return {
      conversations,
      agent,
      tenants,
      http,
      service: new WhatsappService(
        conversations as unknown as ConversationService,
        agent as unknown as AgentOrchestratorService,
        tenants as unknown as TenantService,
        http as unknown as HttpService,
        config as WhatsappConfigService,
      ),
    };
  }

  it("verifies Meta webhook challenge and rejects an incorrect token", () => {
    const { service } = setup();
    expect(service.verifyWebhook("subscribe", "challenge-123", "test-verify-token")).toBe(
      "challenge-123",
    );
    expect(() => service.verifyWebhook("subscribe", "challenge-123", "wrong-token")).toThrow(
      ForbiddenException,
    );
    expect(service.getDiagnostics()).toEqual({
      webhookConfigured: true,
      accessTokenLoaded: true,
      verifyTokenLoaded: true,
      phoneNumberIdLoaded: true,
      appSecretConfigured: false,
      debugModeEnabled: false,
      signatureBypassEnabled: false,
      rawBodyConfigured: true,
    });
    expect(service.extractMessages(webhook())[0].phoneNumberId).toBe("123456789");
  });

  it("verifies Meta's request signature against the raw request body", () => {
    const appSecret = "whatsapp-app-secret";
    const rawBody = Buffer.from('{"object":"whatsapp_business_account"}');
    const signature = `sha256=${createHmac("sha256", appSecret).update(rawBody).digest("hex")}`;
    const { service } = setup();
    const signedService = new WhatsappService(
      {} as ConversationService,
      {} as AgentOrchestratorService,
      {} as TenantService,
      {} as HttpService,
      {
        token: "test-access-token",
        phoneNumberId: "123456789",
        verifyToken: "test-verify-token",
        appSecret,
      } as WhatsappConfigService,
    );

    expect(() => signedService.verifyRequestSignature(rawBody, signature)).not.toThrow();
    expect(() => signedService.verifyRequestSignature(rawBody, "sha256=invalid")).toThrow(
      "Invalid WhatsApp webhook signature",
    );
    expect(() => service.verifyRequestSignature(rawBody, undefined)).not.toThrow();

    const bypassService = new WhatsappService(
      {} as ConversationService,
      {} as AgentOrchestratorService,
      {} as TenantService,
      {} as HttpService,
      {
        token: "test-access-token",
        phoneNumberId: "123456789",
        verifyToken: "test-verify-token",
        signatureBypassEnabled: true,
      } as WhatsappConfigService,
    );
    expect(() => bypassService.verifyRequestSignature(undefined, undefined)).not.toThrow();
  });

  it("resolves the tenant, persists inbound and outbound, then sends through that tenant's number", async () => {
    const { conversations, agent, tenants, http, service } = setup();

    await service.processIncomingWebhook(webhook());

    expect(tenants.findActiveByPhoneNumberId).toHaveBeenCalledWith("123456789");
    expect(conversations.recordInbound).toHaveBeenCalledWith(
      expect.objectContaining({
        restaurantId: restaurantId.toString(),
        customerPhone: incomingMessage.from,
        direction: "inbound",
        type: "text",
        text: "MENU",
        messageId: incomingMessage.id,
        metadata: expect.objectContaining({ processingStatus: "received" }),
      }),
    );
    expect(agent.processCustomerMessage).toHaveBeenCalledWith(
      restaurantId.toString(),
      incomingMessage.from,
      "MENU",
    );
    expect(conversations.recordOutbound).toHaveBeenCalledWith(
      restaurantId.toString(),
      incomingMessage.from,
      conversationId,
      "Today's menu",
      "123456789",
    );
    expect(http.post).toHaveBeenCalledWith(
      "https://graph.facebook.com/v23.0/123456789/messages",
      {
        messaging_product: "whatsapp",
        to: incomingMessage.from,
        type: "text",
        text: { body: "Today's menu" },
      },
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer test-access-token" }),
      }),
    );
    expect(conversations.recordOutbound.mock.invocationCallOrder[0]).toBeLessThan(
      http.post.mock.invocationCallOrder[0],
    );
    expect(conversations.markOutbound).toHaveBeenCalledWith(
      restaurantId.toString(),
      "restopilot-outbound-id",
      "sent",
      "wamid.outbound-id",
    );
    expect(conversations.markInboundProcessed).toHaveBeenCalledWith(
      restaurantId.toString(),
      incomingMessage.id,
    );
  });

  it("does not process or reply to a duplicate webhook message", async () => {
    const { conversations, agent, http, service } = setup({ duplicate: true });

    await service.processIncomingWebhook(webhook());

    expect(agent.processCustomerMessage).not.toHaveBeenCalled();
    expect(conversations.recordOutbound).not.toHaveBeenCalled();
    expect(http.post).not.toHaveBeenCalled();
  });

  it("does not persist or process messages for an unmapped tenant number", async () => {
    const { conversations, tenants, http, service } = setup();
    tenants.findActiveByPhoneNumberId.mockResolvedValue(null);

    await service.processIncomingWebhook(webhook());

    expect(conversations.recordInbound).not.toHaveBeenCalled();
    expect(http.post).not.toHaveBeenCalled();
  });

  it("allows a claimed message with retry state to resume processing", async () => {
    const { conversations, agent, http, service } = setup({
      duplicate: true,
      claimed: true,
    });

    await service.processIncomingWebhook(webhook());

    expect(agent.processCustomerMessage).toHaveBeenCalled();
    expect(http.post).toHaveBeenCalled();
    expect(conversations.markInboundProcessed).toHaveBeenCalled();
  });

  it("records Meta send failures without causing webhook retries", async () => {
    const post = jest.fn().mockReturnValue(
      throwError(() => new Error("Meta API unavailable")),
    );
    const { conversations, service } = setup({ post });

    await expect(service.processIncomingWebhook(webhook())).resolves.toBeUndefined();
    expect(conversations.markOutbound).toHaveBeenCalledWith(
      restaurantId.toString(),
      "restopilot-outbound-id",
      "failed",
    );
    expect(conversations.markInboundProcessed).toHaveBeenCalledWith(
      restaurantId.toString(),
      incomingMessage.id,
    );
  });

  it("logs Meta's sanitized error code for outbound failures", async () => {
    const metaError = {
      message: "Request failed with status code 400",
      response: {
        status: 400,
        statusText: "Bad Request",
        headers: { "x-fb-trace-id": "trace-id", authorization: "must-not-be-logged" },
        data: {
          error: {
            type: "OAuthException",
            code: 131030,
            error_subcode: 2494102,
            fbtrace_id: "trace-id",
            message: "Recipient is not allowed",
            error_user_title: "Test recipient",
            error_user_msg: "Add the recipient to the allowed list.",
          },
        },
      },
    };
    const post = jest.fn().mockReturnValue(throwError(() => metaError));
    const logger = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const { service } = setup({ post, debugLogging: true });

    try {
      await service.processIncomingWebhook(webhook());
      const entries = logger.mock.calls.map(([entry]) => String(entry)).join("\n");
      expect(entries).toContain('"code":131030');
      expect(entries).toContain('"fbtrace_id":"trace-id"');
      expect(entries).toContain('"error_user_title":"Test recipient"');
      expect(entries).toContain('"error_user_msg":"Add the recipient to the allowed list."');
      expect(entries).toContain('"statusText":"Bad Request"');
      expect(entries).not.toContain("must-not-be-logged");
      expect(entries).not.toContain("test-access-token");
    } finally {
      logger.mockRestore();
    }
  });

  it("logs the full outbound request and Meta response only in non-production debug mode", async () => {
    const metaResponse = {
      messaging_product: "whatsapp",
      contacts: [{ input: incomingMessage.from, wa_id: incomingMessage.from }],
      messages: [{ id: "wamid.outbound-id" }],
    };
    const post = jest.fn().mockReturnValue(of({
      status: 200,
      statusText: "OK",
      headers: { "content-type": "application/json", authorization: "must-not-be-logged" },
      data: metaResponse,
    }));
    const log = jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    const { service } = setup({ post, debugLogging: true });

    try {
      await service.processIncomingWebhook(webhook());
      const entries = log.mock.calls
        .map(([entry]) => String(entry))
        .filter((entry) => entry.includes('"label":"WHATSAPP OUTGOING'));
      const request = entries.map((entry) => JSON.parse(entry) as Record<string, unknown>)
        .find((entry) => entry.label === "WHATSAPP OUTGOING REQUEST");
      const response = entries.map((entry) => JSON.parse(entry) as Record<string, unknown>)
        .find((entry) => entry.label === "WHATSAPP OUTGOING RESPONSE");

      expect(request).toEqual(expect.objectContaining({
        url: "https://graph.facebook.com/v23.0/123456789/messages",
        phoneNumberId: "123456789",
        recipientNumber: incomingMessage.from,
        aiResponsePreview: "Today's menu",
        payload: {
          messaging_product: "whatsapp",
          to: incomingMessage.from,
          type: "text",
          text: { body: "Today's menu" },
        },
      }));
      expect(response).toEqual(expect.objectContaining({
        status: 200,
        statusText: "OK",
        responseBody: metaResponse,
      }));
      expect(entries.join("\n")).not.toContain("must-not-be-logged");
      expect(entries.join("\n")).not.toContain("test-access-token");
    } finally {
      log.mockRestore();
    }
  });

  it("redacts recipient and message content from production outgoing diagnostics", async () => {
    const post = jest.fn().mockReturnValue(of({
      status: 200,
      statusText: "OK",
      headers: {},
      data: { messaging_product: "whatsapp", messages: [{ id: "wamid.outbound-id" }] },
    }));
    const log = jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    const { service } = setup({ post, debugLogging: true, isProduction: true });

    try {
      await service.processIncomingWebhook(webhook());
      const request = log.mock.calls
        .map(([entry]) => String(entry))
        .map((entry) => JSON.parse(entry) as Record<string, unknown>)
        .find((entry) => entry.label === "WHATSAPP OUTGOING REQUEST");

      expect(request?.recipientNumber).toBe("***2233");
      expect(request?.aiResponsePreview).toBe("[redacted]");
      expect(JSON.stringify(request)).not.toContain(incomingMessage.from);
      expect(JSON.stringify(request)).not.toContain("Today's menu");
    } finally {
      log.mockRestore();
    }
  });

  it("rejects an invalid recipient or empty body before calling Meta", async () => {
    const { service, http } = setup();

    await expect(service.sendTextMessage("not-a-number", "Hi")).rejects.toThrow(
      "recipient must contain 5–20 digits only",
    );
    await expect(service.sendTextMessage("97455112233", "  ")).rejects.toThrow(
      "text.body must not be empty",
    );
    expect(http.post).not.toHaveBeenCalled();
  });

  it("persists media metadata for future audio handling and rejects malformed messages", () => {
    const { service } = setup();
    const audio = service.extractMessages(webhook({
      ...incomingMessage,
      type: "audio",
      audio: { id: "media-123", mime_type: "audio/ogg" },
    }))[0];
    expect(audio.messageType).toBe("audio");
    expect(audio.metadata).toEqual({
      type: "audio",
      audio: { id: "media-123", mime_type: "audio/ogg" },
    });
    expect(() => service.extractMessages(webhook({ id: "missing-from" }))).toThrow(
      BadRequestException,
    );
  });

  it("accepts status-only notifications", () => {
    const { service } = setup();
    const statusPayload: WhatsappWebhookDto = {
      object: "whatsapp_business_account",
      entry: [{ changes: [{ field: "messages", value: { statuses: [] } }] }],
    };
    expect(service.extractMessages(statusPayload)).toEqual([]);
  });
});
