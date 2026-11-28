import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { CreateKnowledgeDocumentDto, UpdateKnowledgeDocumentDto } from "./knowledge.dto";
import {
  KnowledgeDocument,
  KnowledgeDocumentRecord,
} from "./schemas/knowledge-document.schema";

export interface KnowledgeExcerpt {
  title: string;
  source?: string;
  excerpt: string;
}

@Injectable()
export class KnowledgeService {
  constructor(
    @InjectModel(KnowledgeDocument.name)
    private readonly documents: Model<KnowledgeDocumentRecord>,
  ) {}

  async create(
    restaurantId: string,
    dto: CreateKnowledgeDocumentDto,
  ): Promise<KnowledgeDocumentRecord> {
    const tenantId = this.toTenantId(restaurantId);
    const title = dto.title.trim();
    const content = dto.content.trim();
    if (!title || !content) {
      throw new BadRequestException("Knowledge title and content cannot be empty");
    }
    return this.documents.create({
      restaurantId: tenantId,
      title,
      content,
      source: dto.source?.trim(),
      tags: dto.tags?.map((tag) => tag.trim()).filter(Boolean) ?? [],
    });
  }

  list(restaurantId: string): Promise<KnowledgeDocumentRecord[]> {
    return this.documents.find({
      restaurantId: this.toTenantId(restaurantId),
    }).sort({ updatedAt: -1 }).limit(100).exec();
  }

  async update(
    restaurantId: string,
    id: string,
    dto: UpdateKnowledgeDocumentDto,
  ): Promise<KnowledgeDocumentRecord> {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException("Invalid knowledge document id");
    const update: Record<string, unknown> = {};
    if (dto.title !== undefined) {
      const title = dto.title.trim();
      if (!title) throw new BadRequestException("Knowledge title cannot be empty");
      update.title = title;
    }
    if (dto.content !== undefined) {
      const content = dto.content.trim();
      if (!content) throw new BadRequestException("Knowledge content cannot be empty");
      update.content = content;
    }
    if (dto.source !== undefined) update.source = dto.source.trim();
    if (dto.tags !== undefined) update.tags = dto.tags.map((tag) => tag.trim()).filter(Boolean);
    if (dto.isActive !== undefined) update.isActive = dto.isActive;
    if (Object.keys(update).length === 0) {
      throw new BadRequestException("At least one knowledge field must be provided");
    }

    const document = await this.documents.findOneAndUpdate(
      { _id: new Types.ObjectId(id), restaurantId: this.toTenantId(restaurantId) },
      { $set: update },
      { new: true, runValidators: true },
    ).exec();
    if (!document) throw new NotFoundException("Knowledge document was not found");
    return document;
  }

  async remove(restaurantId: string, id: string): Promise<void> {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException("Invalid knowledge document id");
    const result = await this.documents.deleteOne({
      _id: new Types.ObjectId(id),
      restaurantId: this.toTenantId(restaurantId),
    }).exec();
    if (result.deletedCount !== 1) throw new NotFoundException("Knowledge document was not found");
  }

  async search(restaurantId: string, query: string): Promise<KnowledgeExcerpt[]> {
    const normalizedQuery = query.trim().slice(0, 500);
    if (!normalizedQuery) return [];
    const results = await this.documents.find(
      {
        restaurantId: this.toTenantId(restaurantId),
        isActive: true,
        $text: { $search: normalizedQuery },
      },
      { score: { $meta: "textScore" } },
    ).sort({ score: { $meta: "textScore" } }).limit(5).exec();

    return results.map((document) => ({
      title: document.title,
      source: document.source,
      excerpt: document.content.slice(0, 1600),
    }));
  }

  private toTenantId(restaurantId: string): Types.ObjectId {
    if (!Types.ObjectId.isValid(restaurantId)) {
      throw new BadRequestException("Invalid restaurantId");
    }
    return new Types.ObjectId(restaurantId);
  }
}
