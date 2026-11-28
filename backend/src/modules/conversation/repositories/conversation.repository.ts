import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import {
  Conversation,
  ConversationDocument,
  ReservationDraft,
  ReservationWorkflowStep,
} from "../schemas/conversation.schema";

@Injectable()
export class ConversationRepository {
  constructor(
    @InjectModel(Conversation.name)
    private readonly conversations: Model<ConversationDocument>,
  ) {}

  async findOrCreate(
    restaurantId: string,
    customerPhone: string,
    customerName?: string,
  ): Promise<ConversationDocument> {
    const filter = {
      restaurantId: new Types.ObjectId(restaurantId),
      customerPhone,
    };
    const update: Record<string, unknown> = {
      $setOnInsert: { ...filter, lastMessageAt: new Date() },
    };
    if (customerName) update.$set = { customerName };

    try {
      const conversation = await this.conversations.findOneAndUpdate(filter, update, {
        new: true,
        upsert: true,
        setDefaultsOnInsert: true,
      }).exec();
      if (!conversation) throw new Error("Unable to create conversation");
      return conversation;
    } catch (error) {
      if (!this.isDuplicateKeyError(error)) throw error;
      const existing = await this.conversations.findOne(filter).exec();
      if (!existing) throw error;
      return existing;
    }
  }

  findOne(restaurantId: string, customerPhone: string): Promise<ConversationDocument | null> {
    return this.conversations.findOne({
      restaurantId: new Types.ObjectId(restaurantId),
      customerPhone,
    }).exec();
  }

  async updateLastMessageAt(
    restaurantId: string,
    conversationId: Types.ObjectId,
    at: Date,
  ): Promise<void> {
    const result = await this.conversations.updateOne(
      { _id: conversationId, restaurantId: new Types.ObjectId(restaurantId) },
      { $max: { lastMessageAt: at } },
    ).exec();
    if (result.matchedCount !== 1) throw new Error("Conversation was not found");
  }

  async updateReservationWorkflow(
    restaurantId: string,
    customerPhone: string,
    step: ReservationWorkflowStep,
    draft: ReservationDraft,
  ): Promise<void> {
    const result = await this.conversations.updateOne(
      { restaurantId: new Types.ObjectId(restaurantId), customerPhone },
      { $set: { reservationStep: step, reservationDraft: draft } },
    ).exec();
    if (result.matchedCount !== 1) throw new Error("Conversation was not found");
  }

  async clearReservationWorkflow(restaurantId: string, customerPhone: string): Promise<void> {
    await this.conversations.updateOne(
      { restaurantId: new Types.ObjectId(restaurantId), customerPhone },
      { $unset: { reservationStep: 1, reservationDraft: 1 } },
    ).exec();
  }

  private isDuplicateKeyError(error: unknown): error is { code: number } {
    return typeof error === "object" && error !== null && "code" in error && error.code === 11000;
  }
}
