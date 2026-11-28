import { Model, Types } from "mongoose";
import { KnowledgeDocumentRecord } from "../src/modules/knowledge/schemas/knowledge-document.schema";
import { KnowledgeService } from "../src/modules/knowledge/knowledge.service";

describe("KnowledgeService", () => {
  it("searches only active documents belonging to the requested restaurant", async () => {
    const tenantId = new Types.ObjectId();
    const documents = {
      sort: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([{
        title: "Delivery policy",
        source: "FAQ",
        content: "Delivery is available in Doha.",
      }]),
    };
    const model = {
      find: jest.fn().mockReturnValue(documents),
    };
    const service = new KnowledgeService(
      model as unknown as Model<KnowledgeDocumentRecord>,
    );

    await expect(service.search(tenantId.toString(), "delivery areas")).resolves.toEqual([{
      title: "Delivery policy",
      source: "FAQ",
      excerpt: "Delivery is available in Doha.",
    }]);
    expect(model.find).toHaveBeenCalledWith({
      restaurantId: tenantId,
      isActive: true,
      $text: { $search: "delivery areas" },
    }, { score: { $meta: "textScore" } });
    expect(documents.limit).toHaveBeenCalledWith(5);
  });

  it("does not query MongoDB for an empty search", async () => {
    const model = { find: jest.fn() };
    const service = new KnowledgeService(
      model as unknown as Model<KnowledgeDocumentRecord>,
    );

    await expect(service.search(new Types.ObjectId().toString(), "   ")).resolves.toEqual([]);
    expect(model.find).not.toHaveBeenCalled();
  });
});
