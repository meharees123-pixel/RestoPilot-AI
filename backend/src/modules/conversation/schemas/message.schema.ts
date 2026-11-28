import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument, Schema as MongooseSchema, Types } from "mongoose";

export type ConversationMessageDocument = HydratedDocument<ConversationMessage>;

export enum MessageDirection {
  INBOUND = "inbound",
  OUTBOUND = "outbound",
}

export enum ConversationMessageType {
  TEXT = "text",
  IMAGE = "image",
  AUDIO = "audio",
  DOCUMENT = "document",
  INTERACTIVE = "interactive",
}

@Schema({ timestamps: { createdAt: true, updatedAt: false }, collection: "messages" })
export class ConversationMessage {
  @Prop({ required: true, type: MongooseSchema.Types.ObjectId, index: true })
  conversationId!: Types.ObjectId;

  @Prop({ required: true, type: MongooseSchema.Types.ObjectId, index: true })
  restaurantId!: Types.ObjectId;

  @Prop({ required: true, trim: true, maxlength: 30 })
  customerPhone!: string;

  @Prop({ required: true, enum: MessageDirection })
  direction!: MessageDirection;

  @Prop({ required: true, enum: ConversationMessageType })
  type!: ConversationMessageType;

  @Prop({ trim: true, maxlength: 4096 })
  text?: string;

  @Prop({ required: true, trim: true, maxlength: 256 })
  messageId!: string;

  @Prop({ type: MongooseSchema.Types.Mixed, default: {} })
  metadata!: Record<string, unknown>;
}

export const ConversationMessageSchema = SchemaFactory.createForClass(ConversationMessage);
ConversationMessageSchema.index({ messageId: 1 }, { unique: true });
ConversationMessageSchema.index({ restaurantId: 1, conversationId: 1, createdAt: -1 });
