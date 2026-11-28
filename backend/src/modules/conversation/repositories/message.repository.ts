import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import {
  ConversationMessage,
  ConversationMessageDocument,
  MessageDirection,
} from "../schemas/message.schema";

export type NewConversationMessage = Pick<
  ConversationMessage,
  | "conversationId"
  | "restaurantId"
  | "customerPhone"
  | "direction"
  | "type"
  | "messageId"
  | "metadata"
> &
  Partial<Pick<ConversationMessage, "text">> & {
    createdAt?: Date;
  };

@Injectable()
export class MessageRepository {
  constructor(
    @InjectModel(ConversationMessage.name)
    private readonly messages: Model<ConversationMessageDocument>,
  ) {}

  async create(
    message: NewConversationMessage,
  ): Promise<ConversationMessageDocument | null> {
    try {
      return await this.messages.create(message);
    } catch (error) {
      if (this.isDuplicateKeyError(error)) return null;
      throw error;
    }
  }

  listForConversation(
    restaurantId: string,
    conversationId: string,
  ): Promise<ConversationMessageDocument[]> {
    return this.messages.find({
      restaurantId: new Types.ObjectId(restaurantId),
      conversationId: new Types.ObjectId(conversationId),
    }).sort({ createdAt: 1 }).exec();
  }

  listRecentTextForConversation(
    restaurantId: string,
    conversationId: Types.ObjectId,
    limit: number,
  ): Promise<ConversationMessageDocument[]> {
    return this.messages.find({
      restaurantId: new Types.ObjectId(restaurantId),
      conversationId,
      text: { $exists: true, $ne: "" },
      $or: [
        { direction: MessageDirection.INBOUND },
        { direction: MessageDirection.OUTBOUND, "metadata.deliveryStatus": "sent" },
      ],
    }).sort({ createdAt: -1 }).limit(limit).exec();
  }

  findByMessageId(
    restaurantId: string,
    messageId: string,
  ): Promise<ConversationMessageDocument | null> {
    return this.messages.findOne({
      restaurantId: new Types.ObjectId(restaurantId),
      messageId,
    }).exec();
  }

  claimInboundForProcessing(
    restaurantId: string,
    messageId: string,
    now: Date,
    staleBefore: Date,
  ): Promise<ConversationMessageDocument | null> {
    return this.messages.findOneAndUpdate(
      {
        restaurantId: new Types.ObjectId(restaurantId),
        messageId,
        direction: MessageDirection.INBOUND,
        $or: [
          { "metadata.processingStatus": { $in: ["received", "retry"] } },
          {
            "metadata.processingStatus": "processing",
            "metadata.processingStartedAt": { $lt: staleBefore },
          },
        ],
      },
      {
        $set: {
          "metadata.processingStatus": "processing",
          "metadata.processingStartedAt": now,
        },
      },
      { new: true },
    ).exec();
  }

  async setInboundProcessingStatus(
    restaurantId: string,
    messageId: string,
    status: "processed" | "retry",
  ): Promise<void> {
    const result = await this.messages.updateOne(
      {
        restaurantId: new Types.ObjectId(restaurantId),
        messageId,
        direction: MessageDirection.INBOUND,
      },
      {
        $set: {
          "metadata.processingStatus": status,
          "metadata.processingUpdatedAt": new Date(),
        },
      },
    ).exec();
    if (result.matchedCount !== 1) throw new Error("Inbound message was not found");
  }

  async updateMetadata(
    restaurantId: string,
    messageId: string,
    metadata: Record<string, unknown>,
    providerMessageId?: string,
  ): Promise<void> {
    const fields: Record<string, unknown> = { metadata };
    if (providerMessageId) fields.messageId = providerMessageId;
    const result = await this.messages.updateOne(
      { restaurantId: new Types.ObjectId(restaurantId), messageId },
      { $set: fields },
    ).exec();
    if (result.matchedCount !== 1) throw new Error("Message was not found");
  }

  private isDuplicateKeyError(error: unknown): error is { code: number } {
    return typeof error === "object" && error !== null && "code" in error && error.code === 11000;
  }
}
