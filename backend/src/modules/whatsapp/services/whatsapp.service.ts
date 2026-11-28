import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { HttpService } from "@nestjs/axios";
import { firstValueFrom } from "rxjs";
import { createHmac, timingSafeEqual } from "node:crypto";
import { AgentOrchestratorService } from "../../agent/agent-orchestrator.service";
import { ConversationService } from "../../conversation/services/conversation.service";
import { ConversationMessageType, MessageDirection } from "../../conversation/schemas/message.schema";
import { TenantService } from "../../tenant/tenant.service";
import {
  ExtractedWhatsappMessage,
  WhatsappDebugTestDto,
  WhatsappWebhookDto,
} from "../dto/whatsapp-webhook.dto";
import { WhatsappConfigService } from "../config/whatsapp.config";

const META_API_VERSION = "v23.0";

interface WhatsAppTextPayload {
  messaging_product: "whatsapp";
  to: string;
  type: "text";
  text: { body: string };
}

interface MetaHttpResponse {
  status: number;
  statusText: string;
  headers: unknown;
  data: unknown;
}

@Injectable()
export class WhatsappService {
  private readonly logger = new Logger(WhatsappService.name);

  constructor(
    private readonly conversations: ConversationService,
    private readonly agent: AgentOrchestratorService,
    private readonly tenants: TenantService,
    private readonly http: HttpService,
    private readonly config: WhatsappConfigService,
  ) {}

  logVerificationQuery(query: Record<string, string>): void {
    const safeQuery = { ...query };
    if (safeQuery["hub.verify_token"]) {
      const maskedToken = this.maskToken(safeQuery["hub.verify_token"]);
      if (maskedToken) {
        safeQuery["hub.verify_token"] = maskedToken;
      }
    }
    this.log("whatsapp.webhook.verification_request", {
      label: "[VERIFICATION REQUEST]",
      receivedQuery: safeQuery,
      mode: query["hub.mode"] ?? null,
      verifyToken: this.maskToken(query["hub.verify_token"]),
      challenge: query["hub.challenge"] ?? null,
    });
  }

  verifyWebhook(mode: string | undefined, challenge: string | undefined, verifyToken: string | undefined): string {
    const verifyTokenMatches = this.tokensMatch(verifyToken, this.config.verifyToken);
    this.log("whatsapp.webhook.verification_check", {
      mode: mode ?? null,
      verifyTokenProvided: Boolean(verifyToken),
      verifyTokenMatches,
      challenge: challenge ?? null,
    });
    if (
      mode !== "subscribe" ||
      typeof challenge !== "string" ||
      challenge.length === 0 ||
      !verifyTokenMatches
    ) {
      this.log("whatsapp.webhook.verification_failed", {
        mode: mode ?? null,
        verifyTokenMatches,
      });
      throw new ForbiddenException("WhatsApp webhook verification failed");
    }

    this.log("whatsapp.webhook.verified", {});
    return challenge;
  }

  verifyRequestSignature(rawBody: Buffer | undefined, signature: string | undefined): void {
    if (this.config.signatureBypassEnabled) {
      this.log("whatsapp.webhook.signature_bypassed", {
        reason: "WHATSAPP_DEBUG_BYPASS_SIGNATURE is enabled",
      });
      return;
    }

    if (!this.config.appSecret) {
      this.log("whatsapp.webhook.signature_skipped", {
        reason: "WHATSAPP_APP_SECRET is not configured",
      });
      return;
    }

    if (!rawBody || !signature || !/^sha256=[a-f\d]{64}$/i.test(signature)) {
      this.log("whatsapp.webhook.signature_failed", {});
      throw new UnauthorizedException("Invalid WhatsApp webhook signature");
    }

    const received = Buffer.from(signature.slice("sha256=".length), "hex");
    const expected = createHmac("sha256", this.config.appSecret).update(rawBody).digest();
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
      this.log("whatsapp.webhook.signature_failed", {});
      throw new UnauthorizedException("Invalid WhatsApp webhook signature");
    }
  }

  async processIncomingWebhook(payload: WhatsappWebhookDto): Promise<void> {
    this.log("whatsapp.webhook.processing_started", {
      label: "PROCESSING WEBHOOK",
      timestamp: new Date().toISOString(),
    });
    const extracted = this.extractMessages(payload);
    const messageIds = extracted.map((message) => message.messageId);
    const phoneNumberIds = [...new Set(
      extracted.map((message) => message.phoneNumberId).filter((value): value is string => Boolean(value)),
    )];
    this.log("whatsapp.webhook.processing", {
      messageCount: extracted.length,
      messageIds,
      phoneNumberIds,
    });

    if (extracted.length === 0) {
      this.log("whatsapp.webhook.received", { label: "[WEBHOOK RECEIVED]", messageCount: 0 });
      this.log("whatsapp.webhook.no_incoming_messages", {});
      return;
    }

    for (const message of extracted) {
      this.log("whatsapp.message.received", {
        label: "[MESSAGE RECEIVED]",
        messageId: message.messageId,
        fromPhone: this.maskPhone(message.fromPhone),
        messageType: message.messageType,
        timestamp: message.timestamp.toISOString(),
        phoneNumberId: message.phoneNumberId,
      });
      if (this.config.debugLogging) {
        this.log("whatsapp.message.body_debug", {
          label: "[MESSAGE BODY]",
          body: message.messageText ?? null,
        });
        this.log("whatsapp.message.text_debug", {
          label: "[MESSAGE TEXT]",
          text: message.messageText ?? null,
        });
        this.log("whatsapp.message.id_debug", {
          label: "[MESSAGE ID]",
          messageId: message.messageId,
        });
        this.log("whatsapp.message.sender_debug", {
          label: "[SENDER PHONE]",
          senderPhone: message.fromPhone,
        });
        this.log("whatsapp.message.phone_number_id_debug", {
          label: "[PHONE NUMBER ID]",
          phoneNumberId: message.phoneNumberId,
        });
      }

      const restaurant = await this.tenants.findActiveByPhoneNumberId(message.phoneNumberId);
      if (!restaurant) {
        this.log("whatsapp.message.unmapped_phone_number", {
          phoneNumberId: message.phoneNumberId,
          messageId: message.messageId,
        }, true);
        continue;
      }

      const restaurantId = restaurant._id.toString();
      const saved = await this.conversations.recordInbound({
        restaurantId,
        customerPhone: message.fromPhone,
        customerName: message.customerName,
        direction: MessageDirection.INBOUND,
        type: message.messageType,
        text: message.messageText,
        messageId: message.messageId,
        metadata: {
          ...message.metadata,
          phoneNumberId: message.phoneNumberId,
          providerTimestamp: message.timestamp.toISOString(),
          processingStatus: "received",
        },
        createdAt: message.timestamp,
      });

      if (!(await this.conversations.claimInboundForProcessing(restaurantId, message.messageId))) {
        this.log("whatsapp.message.duplicate_skipped", { messageId: message.messageId });
        continue;
      }

      this.log("whatsapp.message.stored", {
        label: "[MESSAGE SAVED]",
        messageId: message.messageId,
      });
      if (!message.messageText) {
        await this.conversations.markInboundProcessed(restaurantId, message.messageId);
        continue;
      }

      let reply: string;
      let outbound: Awaited<ReturnType<ConversationService["recordOutbound"]>>;
      try {
        reply = await this.agent.processCustomerMessage(
          restaurantId,
          message.fromPhone,
          message.messageText,
        );
        outbound = await this.conversations.recordOutbound(
          restaurantId,
          message.fromPhone,
          saved.conversation._id,
          reply,
          message.phoneNumberId,
        );
      } catch (error) {
        await this.conversations.markInboundForRetry(restaurantId, message.messageId);
        throw error;
      }

      let providerMessageId: string | undefined;
      try {
        providerMessageId = await this.sendTextMessage(
          message.fromPhone,
          reply,
          message.phoneNumberId,
        );
      } catch (error) {
        await this.conversations.markOutbound(restaurantId, outbound.messageId, "failed");
        await this.conversations.markInboundProcessed(restaurantId, message.messageId);
        this.log("whatsapp.reply.failed", {
          messageId: message.messageId,
          outboundMessageId: outbound.messageId,
          error: this.describeMetaError(error),
        }, true);
        continue;
      }

      await this.conversations.markOutbound(
        restaurantId,
        outbound.messageId,
        "sent",
        providerMessageId,
      );
      await this.conversations.markInboundProcessed(restaurantId, message.messageId);
      this.log("whatsapp.reply.sent", {
        messageId: message.messageId,
        outboundMessageId: outbound.messageId,
      });
    }
  }

  extractMessages(payload: WhatsappWebhookDto): ExtractedWhatsappMessage[] {
    if (
      !this.isRecord(payload) ||
      payload.object !== "whatsapp_business_account" ||
      !Array.isArray(payload.entry) ||
      payload.entry.length === 0
    ) {
      throw new BadRequestException("Invalid WhatsApp webhook payload");
    }

    const messages: ExtractedWhatsappMessage[] = [];
    for (const entry of payload.entry) {
      if (!this.isRecord(entry) || !Array.isArray(entry.changes)) {
        throw new BadRequestException("Invalid WhatsApp webhook entry");
      }

      for (const change of entry.changes) {
        if (!this.isRecord(change) || typeof change.field !== "string" || !this.isRecord(change.value)) {
          throw new BadRequestException("Invalid WhatsApp webhook change");
        }
        if (change.field !== "messages") {
          continue;
        }

        const incoming = change.value.messages;
        if (incoming === undefined) {
          continue;
        }
        if (!Array.isArray(incoming)) {
          throw new BadRequestException("Invalid WhatsApp messages collection");
        }

        const phoneNumberId = this.extractPhoneNumberId(change.value.metadata);
        for (const message of incoming) {
          const extracted = this.extractMessage(message);
          messages.push({
            ...extracted,
            phoneNumberId,
            customerName: this.extractCustomerName(change.value.contacts, extracted.fromPhone),
          });
        }
      }
    }
    return messages;
  }

  async sendTextMessage(
    to: string,
    text: string,
    phoneNumberId = this.config.phoneNumberId,
  ): Promise<string | undefined> {
    if (!phoneNumberId) throw new NotFoundException("WhatsApp phone number is not configured");
    if (!/^\d{1,32}$/.test(phoneNumberId)) {
      throw new BadRequestException("WhatsApp phone number ID must contain digits only");
    }
    const url = `https://graph.facebook.com/${META_API_VERSION}/${encodeURIComponent(
      phoneNumberId,
    )}/messages`;
    const payload: WhatsAppTextPayload = {
      messaging_product: "whatsapp",
      to: to.replace(/^\+/, ""),
      type: "text",
      text: { body: text },
    };
    this.validateWhatsAppPayload(payload);
    this.logOutgoingRequest(url, phoneNumberId, payload);

    let response: MetaHttpResponse;
    try {
      response = await firstValueFrom(this.http.post(
        url,
        payload,
        {
          headers: {
            Authorization: `Bearer ${this.config.token}`,
            "Content-Type": "application/json",
          },
          timeout: 10_000,
        },
      ));
    } catch (error) {
      this.logOutgoingError(url, phoneNumberId, payload, error);
      throw error;
    }

    this.logOutgoingResponse(url, phoneNumberId, payload, response);
    if (
      this.isRecord(response.data) &&
      Array.isArray(response.data.messages) &&
      this.isRecord(response.data.messages[0]) &&
      typeof response.data.messages[0].id === "string"
    ) {
      return response.data.messages[0].id;
    }
    return undefined;
  }

  getDiagnostics(): {
    webhookConfigured: boolean;
    accessTokenLoaded: boolean;
    verifyTokenLoaded: boolean;
    phoneNumberIdLoaded: boolean;
    appSecretConfigured: boolean;
    debugModeEnabled: boolean;
    signatureBypassEnabled: boolean;
    rawBodyConfigured: boolean;
  } {
    const accessTokenLoaded = Boolean(this.config.token);
    const verifyTokenLoaded = Boolean(this.config.verifyToken);
    const phoneNumberIdLoaded = Boolean(this.config.phoneNumberId);
    return {
      webhookConfigured: accessTokenLoaded && verifyTokenLoaded && phoneNumberIdLoaded,
      accessTokenLoaded,
      verifyTokenLoaded,
      phoneNumberIdLoaded,
      appSecretConfigured: Boolean(this.config.appSecret),
      debugModeEnabled: this.config.debugModeEnabled,
      signatureBypassEnabled: this.config.signatureBypassEnabled,
      rawBodyConfigured: true,
    };
  }

  logPostWebhookHit(payload: WhatsappWebhookDto): void {
    this.log("whatsapp.webhook.post_hit", {
      label: "POST WEBHOOK HIT",
      body: this.config.debugLogging ? payload : "[omitted]",
      timestamp: new Date().toISOString(),
    });
  }

  logDebugTest(payload: WhatsappDebugTestDto): { success: true; received: true } {
    if (this.config.isProduction) {
      throw new NotFoundException();
    }
    this.log("whatsapp.webhook.debug_test", {
      label: "[WEBHOOK TEST]",
      message: payload.message,
    });
    return { success: true, received: true };
  }

  logWebhookError(error: unknown, stage: string): void {
    this.log(
      "whatsapp.webhook.error",
      {
        label: "[ERROR]",
        stage,
        error: this.describeHttpError(error),
      },
      true,
    );
  }

  private extractPhoneNumberId(metadata: unknown): string {
    if (
      !this.isRecord(metadata) ||
      typeof metadata.phone_number_id !== "string" ||
      metadata.phone_number_id.length === 0
    ) {
      throw new BadRequestException("WhatsApp phone_number_id is missing");
    }
    return metadata.phone_number_id;
  }

  private extractMessage(
    value: unknown,
  ): Omit<ExtractedWhatsappMessage, "phoneNumberId" | "customerName"> {
    if (
      !this.isRecord(value) ||
      typeof value.id !== "string" ||
      value.id.length === 0 ||
      value.id.length > 256 ||
      typeof value.from !== "string" ||
      !/^\+?\d{5,20}$/.test(value.from) ||
      typeof value.timestamp !== "string" ||
      !/^\d{1,12}$/.test(value.timestamp) ||
      typeof value.type !== "string" ||
      value.type.length === 0 ||
      value.type.length > 32
    ) {
      throw new BadRequestException("Invalid WhatsApp message");
    }

    const seconds = Number(value.timestamp);
    const timestamp = new Date(seconds * 1000);
    if (!Number.isSafeInteger(seconds) || !Number.isFinite(timestamp.getTime())) {
      throw new BadRequestException("Invalid WhatsApp message timestamp");
    }

    let messageText: string | undefined;
    if (value.type === "text") {
      if (!this.isRecord(value.text) || typeof value.text.body !== "string") {
        throw new BadRequestException("Text message is missing its body");
      }
      if (value.text.body.length > 4096) {
        throw new BadRequestException("WhatsApp text message exceeds the supported length");
      }
      messageText = value.text.body;
    } else if (value.type === "interactive" && this.isRecord(value.interactive)) {
      const interactive = value.interactive;
      const reply = this.isRecord(interactive.button_reply)
        ? interactive.button_reply
        : this.isRecord(interactive.list_reply)
          ? interactive.list_reply
          : undefined;
      if (reply && typeof reply.title === "string") messageText = reply.title;
    } else if (value.type === "button" && this.isRecord(value.button)) {
      if (typeof value.button.text === "string") messageText = value.button.text;
    }

    const metadata: Record<string, unknown> = {};
    for (const [key, fieldValue] of Object.entries(value)) {
      if (!["id", "from", "timestamp", "text"].includes(key)) metadata[key] = fieldValue;
    }
    return {
      messageId: value.id,
      fromPhone: value.from,
      timestamp,
      messageType: this.toConversationMessageType(value.type),
      messageText,
      metadata,
    };
  }

  private toConversationMessageType(value: string): ConversationMessageType {
    switch (value) {
      case "text":
        return ConversationMessageType.TEXT;
      case "image":
        return ConversationMessageType.IMAGE;
      case "audio":
        return ConversationMessageType.AUDIO;
      case "document":
        return ConversationMessageType.DOCUMENT;
      case "interactive":
      case "button":
      default:
        return ConversationMessageType.INTERACTIVE;
    }
  }

  private extractCustomerName(contacts: unknown, phone: string): string | undefined {
    if (!Array.isArray(contacts)) return undefined;
    for (const contact of contacts) {
      if (!this.isRecord(contact) || contact.wa_id !== phone || !this.isRecord(contact.profile)) {
        continue;
      }
      const name = contact.profile.name;
      if (typeof name === "string" && name.trim().length > 0) return name.trim().slice(0, 120);
    }
    return undefined;
  }

  private tokensMatch(candidate: string | undefined, expected: string): boolean {
    if (typeof candidate !== "string") {
      return false;
    }
    const candidateBytes = Buffer.from(candidate);
    const expectedBytes = Buffer.from(expected);
    return candidateBytes.length === expectedBytes.length && timingSafeEqual(candidateBytes, expectedBytes);
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  private maskPhone(phone: string): string {
    return `***${phone.slice(-4)}`;
  }

  private maskToken(token: string | undefined): string | null {
    if (!token) {
      return null;
    }
    return `***${token.slice(-4)}`;
  }

  private validateWhatsAppPayload(value: unknown): asserts value is WhatsAppTextPayload {
    if (!this.isRecord(value) || value.messaging_product !== "whatsapp") {
      throw new BadRequestException('WhatsApp payload must include messaging_product "whatsapp"');
    }
    if (typeof value.to !== "string" || !/^\d{5,20}$/.test(value.to)) {
      throw new BadRequestException("WhatsApp payload recipient must contain 5–20 digits only");
    }
    if (value.type !== "text") {
      throw new BadRequestException('WhatsApp payload type must be "text"');
    }
    if (!this.isRecord(value.text) || typeof value.text.body !== "string") {
      throw new BadRequestException("WhatsApp payload must include text.body");
    }
    if (value.text.body.trim().length === 0) {
      throw new BadRequestException("WhatsApp text.body must not be empty");
    }
    if (value.text.body.length > 4096) {
      throw new BadRequestException("WhatsApp text.body must not exceed 4096 characters");
    }
  }

  private logOutgoingRequest(
    url: string,
    phoneNumberId: string,
    payload: WhatsAppTextPayload,
  ): void {
    const detailed = this.includeDetailedDiagnostics();
    this.log("whatsapp.outgoing.request", {
      label: "WHATSAPP OUTGOING REQUEST",
      url,
      phoneNumberId,
      recipientNumber: detailed ? payload.to : this.maskPhone(payload.to),
      aiResponsePreview: detailed
        ? payload.text.body.slice(0, 200)
        : "[redacted]",
      payload: detailed
        ? payload
        : {
          messaging_product: payload.messaging_product,
          to: this.maskPhone(payload.to),
          type: payload.type,
          text: { body: `[redacted; ${payload.text.body.length} characters]` },
        },
    });
  }

  private logOutgoingResponse(
    url: string,
    phoneNumberId: string,
    payload: WhatsAppTextPayload,
    response: MetaHttpResponse,
  ): void {
    const detailed = this.includeDetailedDiagnostics();
    this.log("whatsapp.outgoing.response", {
      label: "WHATSAPP OUTGOING RESPONSE",
      url,
      phoneNumberId,
      recipientNumber: detailed ? payload.to : this.maskPhone(payload.to),
      aiResponsePreview: detailed
        ? payload.text.body.slice(0, 200)
        : "[redacted]",
      status: response.status,
      statusText: response.statusText,
      headers: this.outgoingMetaHeaders(response.headers, detailed),
      responseBody: detailed ? response.data : this.safeMetaResponseBody(response.data),
      metaError: this.metaErrorDetails(response.data),
    });
  }

  private logOutgoingError(
    url: string,
    phoneNumberId: string,
    payload: WhatsAppTextPayload,
    error: unknown,
  ): void {
    const detailed = this.includeDetailedDiagnostics();
    const response = this.isRecord(error) && this.isRecord(error.response)
      ? error.response
      : undefined;
    const responseBody = response?.data;
    this.log("whatsapp.outgoing.error", {
      label: "WHATSAPP OUTGOING ERROR",
      url,
      phoneNumberId,
      recipientNumber: detailed ? payload.to : this.maskPhone(payload.to),
      aiResponsePreview: detailed
        ? payload.text.body.slice(0, 200)
        : "[redacted]",
      transportError: this.isRecord(error) && typeof error.message === "string"
        ? error.message.slice(0, 200)
        : "Unknown Meta API error",
      status: typeof response?.status === "number" ? response.status : undefined,
      statusText: typeof response?.statusText === "string" ? response.statusText : undefined,
      headers: this.outgoingMetaHeaders(response?.headers, detailed),
      responseBody: detailed ? responseBody : this.safeMetaResponseBody(responseBody),
      metaError: this.metaErrorDetails(responseBody),
    }, true);
  }

  private includeDetailedDiagnostics(): boolean {
    return this.config.debugLogging && !this.config.isProduction;
  }

  private safeMetaHeaders(value: unknown): Record<string, string> {
    if (!this.isRecord(value)) return {};
    const allowed = new Set([
      "content-type",
      "date",
      "retry-after",
      "x-fb-request-id",
      "x-fb-rev",
      "x-fb-trace-id",
    ]);
    const headers: Record<string, string> = {};
    for (const [name, headerValue] of Object.entries(value)) {
      if (!allowed.has(name.toLowerCase())) continue;
      if (typeof headerValue === "string" || typeof headerValue === "number") {
        headers[name] = String(headerValue).slice(0, 256);
      }
    }
    return headers;
  }

  private outgoingMetaHeaders(value: unknown, detailed: boolean): Record<string, string> {
    if (!detailed || !this.isRecord(value)) return this.safeMetaHeaders(value);
    const sensitive = new Set([
      "authorization",
      "cookie",
      "proxy-authorization",
      "set-cookie",
      "x-access-token",
    ]);
    const headers: Record<string, string> = {};
    for (const [name, headerValue] of Object.entries(value)) {
      if (sensitive.has(name.toLowerCase())) continue;
      if (typeof headerValue === "string" || typeof headerValue === "number") {
        headers[name] = String(headerValue).slice(0, 256);
      }
    }
    return headers;
  }

  private safeMetaResponseBody(value: unknown): unknown {
    const metaError = this.metaErrorDetails(value);
    if (metaError) return { error: metaError };
    if (!this.isRecord(value)) return "[response body omitted]";
    const safeBody: Record<string, unknown> = {};
    if (typeof value.messaging_product === "string") {
      safeBody.messaging_product = value.messaging_product;
    }
    if (Array.isArray(value.messages)) {
      safeBody.messages = value.messages
        .filter((message): message is Record<string, unknown> => this.isRecord(message))
        .map((message) => ({
          ...(typeof message.id === "string" ? { id: message.id } : {}),
        }));
    }
    return safeBody;
  }

  private metaErrorDetails(value: unknown): Record<string, unknown> | undefined {
    if (!this.isRecord(value) || !this.isRecord(value.error)) return undefined;
    const source = value.error;
    const details: Record<string, unknown> = {};
    for (const field of [
      "code",
      "type",
      "message",
      "error_user_title",
      "error_user_msg",
      "fbtrace_id",
    ]) {
      const fieldValue = source[field];
      if (typeof fieldValue === "number") details[field] = fieldValue;
      if (typeof fieldValue === "string") details[field] = fieldValue.slice(0, 500);
    }
    return details;
  }

  private describeHttpError(error: unknown): string {
    if (this.isRecord(error) && typeof error.message === "string") {
      return error.message.slice(0, 200);
    }
    return "Unknown WhatsApp API error";
  }

  private describeMetaError(error: unknown): Record<string, unknown> {
    const details: Record<string, unknown> = {};
    if (this.isRecord(error)) {
      if (typeof error.message === "string") details.message = error.message.slice(0, 200);
      if (this.isRecord(error.response)) {
        if (typeof error.response.status === "number") {
          details.status = error.response.status;
        }
        if (this.isRecord(error.response.data) && this.isRecord(error.response.data.error)) {
          const providerError = error.response.data.error;
          if (typeof providerError.code === "number" || typeof providerError.code === "string") {
            details.code = providerError.code;
          }
          if (
            typeof providerError.error_subcode === "number" ||
            typeof providerError.error_subcode === "string"
          ) {
            details.subcode = providerError.error_subcode;
          }
          if (typeof providerError.type === "string") details.type = providerError.type;
          if (typeof providerError.fbtrace_id === "string") {
            details.fbtraceId = providerError.fbtrace_id;
          }
          if (typeof providerError.message === "string") {
            details.providerMessage = providerError.message.slice(0, 500);
          }
          if (typeof providerError.error_user_title === "string") {
            details.errorUserTitle = providerError.error_user_title.slice(0, 500);
          }
          if (typeof providerError.error_user_msg === "string") {
            details.errorUserMessage = providerError.error_user_msg.slice(0, 500);
          }
        }
      }
    }
    return Object.keys(details).length > 0 ? details : { message: "Unknown Meta API error" };
  }

  private log(event: string, fields: Record<string, unknown>, isError = false): void {
    const record = JSON.stringify({ event, ...fields });
    if (isError) {
      this.logger.error(record);
      return;
    }
    this.logger.log(record);
  }
}
