import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument, Schema as MongooseSchema, Types } from "mongoose";

export type ConversationDocument = HydratedDocument<Conversation>;

export enum ConversationStatus {
  ACTIVE = "active",
  CLOSED = "closed",
}

export enum ReservationWorkflowStep {
  GUESTS = "guests",
  DATE = "date",
  TIME = "time",
  NAME = "name",
}

export interface ReservationDraft {
  guests?: number;
  date?: string;
  time?: string;
  customerName?: string;
}

@Schema({ timestamps: true, collection: "conversations" })
export class Conversation {
  @Prop({ required: true, type: MongooseSchema.Types.ObjectId, index: true })
  restaurantId!: Types.ObjectId;

  @Prop({ required: true, trim: true, maxlength: 30 })
  customerPhone!: string;

  @Prop({ trim: true, maxlength: 120 })
  customerName?: string;

  @Prop({ required: true, enum: ConversationStatus, default: ConversationStatus.ACTIVE })
  status!: ConversationStatus;

  @Prop({ required: true, default: Date.now })
  lastMessageAt!: Date;

  @Prop({ enum: ReservationWorkflowStep })
  reservationStep?: ReservationWorkflowStep;

  @Prop({ type: MongooseSchema.Types.Mixed })
  reservationDraft?: ReservationDraft;
}

export const ConversationSchema = SchemaFactory.createForClass(Conversation);
ConversationSchema.index({ restaurantId: 1, customerPhone: 1 }, { unique: true });
ConversationSchema.index({ restaurantId: 1, lastMessageAt: -1 });
