import { Types } from "mongoose";
import { ConversationService } from "../src/modules/conversation/services/conversation.service";
import { ConversationRepository } from "../src/modules/conversation/repositories/conversation.repository";
import { MessageRepository } from "../src/modules/conversation/repositories/message.repository";
import { ConversationMessageType, MessageDirection } from "../src/modules/conversation/schemas/message.schema";

describe("ConversationService", () => {
  const conversationId = new Types.ObjectId();
  const input = {
    restaurantId: new Types.ObjectId().toString(),
    customerPhone: "97455112233",
    direction: MessageDirection.INBOUND,
    type: ConversationMessageType.TEXT,
    text: "MENU",
    messageId: "wamid.unique-id",
    metadata: {},
    createdAt: new Date("2026-11-28T10:00:00.000Z"),
  } as const;

  it("persists one inbound message per provider message ID", async () => {
    const conversations = {
      findOrCreate: jest.fn().mockResolvedValue({ _id: conversationId }),
      updateLastMessageAt: jest.fn().mockResolvedValue(undefined),
    };
    const messages = {
      create: jest.fn().mockResolvedValue({ messageId: input.messageId }),
      findByMessageId: jest.fn(),
    };
    const service = new ConversationService(
      conversations as unknown as ConversationRepository,
      messages as unknown as MessageRepository,
    );

    const result = await service.recordInbound(input);

    expect(result.message).toEqual({ messageId: input.messageId });
    expect(result.duplicate).toBe(false);
    expect(messages.create).toHaveBeenCalledWith(expect.objectContaining({
      restaurantId: expect.any(Types.ObjectId),
      conversationId,
      messageId: input.messageId,
    }));
    expect(conversations.updateLastMessageAt).toHaveBeenCalledWith(
      input.restaurantId,
      conversationId,
      input.createdAt,
    );
  });

  it("does not touch or process a duplicate message", async () => {
    const conversations = {
      findOrCreate: jest.fn().mockResolvedValue({ _id: conversationId }),
      updateLastMessageAt: jest.fn().mockResolvedValue(undefined),
    };
    const messages = {
      create: jest.fn().mockResolvedValue(null),
      findByMessageId: jest.fn().mockResolvedValue({ messageId: input.messageId }),
    };
    const service = new ConversationService(
      conversations as unknown as ConversationRepository,
      messages as unknown as MessageRepository,
    );

    const result = await service.recordInbound(input);

    expect(result.message).toEqual({ messageId: input.messageId });
    expect(result.duplicate).toBe(true);
    expect(conversations.updateLastMessageAt).not.toHaveBeenCalled();
  });

  it("returns recent messages in chronological order with a bounded limit", async () => {
    const recent = [{ createdAt: new Date("2026-11-28T10:02:00.000Z") }, { createdAt: new Date("2026-11-28T10:01:00.000Z") }];
    const conversations = {
      findOne: jest.fn().mockResolvedValue({ _id: conversationId }),
    };
    const messages = {
      listRecentTextForConversation: jest.fn().mockResolvedValue(recent),
    };
    const service = new ConversationService(
      conversations as unknown as ConversationRepository,
      messages as unknown as MessageRepository,
    );

    await expect(service.listRecentTextMessages(
      input.restaurantId,
      input.customerPhone,
      100,
    )).resolves.toEqual([...recent].reverse());
    expect(messages.listRecentTextForConversation).toHaveBeenCalledWith(
      input.restaurantId,
      conversationId,
      20,
    );
  });
});
