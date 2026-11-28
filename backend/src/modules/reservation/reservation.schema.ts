import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument, Schema as MongooseSchema, Types } from "mongoose";

export type ReservationDocument = HydratedDocument<Reservation>;

export enum ReservationStatus {
  PENDING = "pending",
  CONFIRMED = "confirmed",
  CANCELLED = "cancelled",
  COMPLETED = "completed",
}

@Schema({ timestamps: true, collection: "reservations" })
export class Reservation {
  @Prop({ required: true, type: MongooseSchema.Types.ObjectId, index: true })
  restaurantId!: Types.ObjectId;

  @Prop({ required: true, type: MongooseSchema.Types.ObjectId, index: true })
  branchId!: Types.ObjectId;

  @Prop({ required: true, trim: true, maxlength: 30 })
  customerPhone!: string;

  @Prop({ required: true, trim: true, maxlength: 120 })
  customerName!: string;

  @Prop({ required: true, min: 1, max: 20 })
  guests!: number;

  @Prop({ required: true, type: Date })
  date!: Date;

  @Prop({ required: true, match: /^([01]\d|2[0-3]):[0-5]\d$/ })
  time!: string;

  @Prop({ required: true, enum: ReservationStatus, default: ReservationStatus.PENDING })
  status!: ReservationStatus;

  @Prop({ trim: true, maxlength: 1000 })
  notes?: string;
}

export const ReservationSchema = SchemaFactory.createForClass(Reservation);
ReservationSchema.index({ restaurantId: 1, branchId: 1, date: 1, time: 1 });
ReservationSchema.index({ restaurantId: 1, customerPhone: 1, date: 1 });
