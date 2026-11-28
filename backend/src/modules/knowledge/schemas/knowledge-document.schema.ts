import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument, Schema as MongooseSchema, Types } from "mongoose";

export type KnowledgeDocumentRecord = HydratedDocument<KnowledgeDocument>;

@Schema({ timestamps: true, collection: "knowledge_documents" })
export class KnowledgeDocument {
  @Prop({ required: true, type: MongooseSchema.Types.ObjectId, index: true })
  restaurantId!: Types.ObjectId;

  @Prop({ required: true, trim: true, maxlength: 160 })
  title!: string;

  @Prop({ required: true, trim: true, maxlength: 20000 })
  content!: string;

  @Prop({ trim: true, maxlength: 255 })
  source?: string;

  @Prop({ type: [String], default: [] })
  tags!: string[];

  @Prop({ required: true, default: true })
  isActive!: boolean;
}

export const KnowledgeDocumentSchema = SchemaFactory.createForClass(KnowledgeDocument);
KnowledgeDocumentSchema.index({
  restaurantId: 1,
  title: "text",
  content: "text",
  tags: "text",
});
KnowledgeDocumentSchema.index({ restaurantId: 1, isActive: 1, updatedAt: -1 });
