import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { ConversationRepository } from "./repositories/conversation.repository";
import { MessageRepository } from "./repositories/message.repository";
import { Conversation, ConversationSchema } from "./schemas/conversation.schema";
import { ConversationMessage, ConversationMessageSchema } from "./schemas/message.schema";
import { ConversationService } from "./services/conversation.service";

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Conversation.name, schema: ConversationSchema },
      { name: ConversationMessage.name, schema: ConversationMessageSchema },
    ]),
  ],
  providers: [ConversationService, ConversationRepository, MessageRepository],
  exports: [ConversationService],
})
export class ConversationModule {}
