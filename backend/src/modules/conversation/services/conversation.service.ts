import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { Types } from "mongoose";
import {
  ConversationDocument,
  ReservationDraft,
  ReservationWorkflowStep,
} from "../schemas/conversation.schema";
import {
  ConversationMessageDocument,
  ConversationMessageType,
  MessageDirection,
} from "../schemas/message.schema";
import { ConversationRepository } from "../repositories/conversation.repository";
import { MessageRepository } from "../repositories/message.repository";

export interface InboundConversationMessage {
  restaurantId: string;
  customerPhone: string;
  customerName?: string;
  direction: MessageDirection.INBOUND;
  type: ConversationMessageType;
  text?: string;
  messageId: string;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

export interface InboundConversationResult {
  conversation: ConversationDocument;
  message: ConversationMessageDocument;
  duplicate: boolean;
}

@Injectable()
export class ConversationService {
  constructor(
    private readonly conversations: ConversationRepository,
    private readonly messages: MessageRepository,
  ) {}

  async recordInbound(
    input: InboundConversationMessage,
  ): Promise<InboundConversationResult> {
    const conversation = await this.conversations.findOrCreate(
      input.restaurantId,
      input.customerPhone,
      input.customerName,
    );
    const message = await this.messages.create({
      conversationId: conversation._id,
      restaurantId: new Types.ObjectId(input.restaurantId),
      customerPhone: input.customerPhone,
      direction: input.direction,
      type: input.type,
      ...(input.text ? { text: input.text } : {}),
      messageId: input.messageId,
      metadata: input.metadata,
      createdAt: input.createdAt,
    });

    if (!message) {
      const existing = await this.messages.findByMessageId(input.restaurantId, input.messageId);
      if (!existing) throw new Error("Duplicate inbound message could not be loaded");
      return { conversation, message: existing, duplicate: true };
    }
    await this.conversations.updateLastMessageAt(
      input.restaurantId,
      conversation._id,
      input.createdAt,
    );
    return { conversation, message, duplicate: false };
  }

  async claimInboundForProcessing(restaurantId: string, messageId: string): Promise<boolean> {
    const now = new Date();
    const staleBefore = new Date(now.getTime() - 5 * 60 * 1000);
    return (await this.messages.claimInboundForProcessing(
      restaurantId,
      messageId,
      now,
      staleBefore,
    )) !== null;
  }

  markInboundProcessed(restaurantId: string, messageId: string): Promise<void> {
    return this.messages.setInboundProcessingStatus(restaurantId, messageId, "processed");
  }

  markInboundForRetry(restaurantId: string, messageId: string): Promise<void> {
    return this.messages.setInboundProcessingStatus(restaurantId, messageId, "retry");
  }

  async recordOutbound(
    restaurantId: string,
    customerPhone: string,
    conversationId: Types.ObjectId,
    text: string,
    phoneNumberId: string,
  ): Promise<ConversationMessageDocument> {
    if (!text.trim() || text.length > 4096) {
      throw new BadRequestException("Outbound WhatsApp message must contain 1–4096 characters");
    }
    const messageId = `restopilot-${randomUUID()}`;
    const message = await this.messages.create({
      conversationId,
      restaurantId: new Types.ObjectId(restaurantId),
      customerPhone,
      direction: MessageDirection.OUTBOUND,
      type: ConversationMessageType.TEXT,
      text,
      messageId,
      metadata: { deliveryStatus: "queued", phoneNumberId, localMessageId: messageId },
    });
    if (!message) throw new Error("Generated outbound message ID was not unique");
    await this.conversations.updateLastMessageAt(restaurantId, conversationId, new Date());
    return message;
  }

  async markOutbound(
    restaurantId: string,
    messageId: string,
    deliveryStatus: "sent" | "failed",
    providerMessageId?: string,
  ): Promise<void> {
    const existing = await this.messages.findByMessageId(
      restaurantId,
      messageId,
    );
    if (!existing) {
      throw new Error("Outbound message was not found");
    }
    await this.messages.updateMetadata(restaurantId, messageId, {
      ...existing.metadata,
      deliveryStatus,
      ...(providerMessageId ? { providerMessageId } : {}),
    }, providerMessageId);
  }

  getConversation(restaurantId: string, customerPhone: string): Promise<ConversationDocument | null> {
    return this.conversations.findOne(restaurantId, customerPhone);
  }

  async listMessages(
    restaurantId: string,
    conversationId: string,
  ): Promise<ConversationMessageDocument[]> {
    if (!Types.ObjectId.isValid(conversationId)) {
      throw new NotFoundException("Conversation was not found");
    }
    return this.messages.listForConversation(restaurantId, conversationId);
  }

  async listRecentTextMessages(
    restaurantId: string,
    customerPhone: string,
    limit = 12,
  ): Promise<ConversationMessageDocument[]> {
    const conversation = await this.conversations.findOne(restaurantId, customerPhone);
    if (!conversation) return [];
    const boundedLimit = Math.min(Math.max(Math.floor(limit), 1), 20);
    const recent = await this.messages.listRecentTextForConversation(
      restaurantId,
      conversation._id,
      boundedLimit,
    );
    return recent.reverse();
  }

  async startReservationWorkflow(
    restaurantId: string,
    customerPhone: string,
    draft: ReservationDraft,
  ): Promise<void> {
    const conversation = await this.conversations.findOne(restaurantId, customerPhone);
    if (!conversation) throw new NotFoundException("Conversation was not found");
    await this.conversations.updateReservationWorkflow(
      restaurantId,
      customerPhone,
      ReservationWorkflowStep.GUESTS,
      draft,
    );
  }

  async updateReservationWorkflow(
    restaurantId: string,
    customerPhone: string,
    step: ReservationWorkflowStep,
    draft: ReservationDraft,
  ): Promise<void> {
    await this.conversations.updateReservationWorkflow(
      restaurantId,
      customerPhone,
      step,
      draft,
    );
  }

  clearReservationWorkflow(restaurantId: string, customerPhone: string): Promise<void> {
    return this.conversations.clearReservationWorkflow(restaurantId, customerPhone);
  }
}
