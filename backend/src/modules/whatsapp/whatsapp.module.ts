import { HttpModule } from "@nestjs/axios";
import { MiddlewareConsumer, Module, NestModule } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { AgentOrchestratorModule } from "../agent/agent-orchestrator.module";
import { ConversationModule } from "../conversation/conversation.module";
import { TenantModule } from "../tenant/tenant.module";
import { WhatsappConfigService } from "./config/whatsapp.config";
import { WhatsappController } from "./controllers/whatsapp.controller";
import { WhatsappDebugMiddleware } from "./middleware/whatsapp-debug.middleware";
import { WhatsappWebhookExceptionFilter } from "./filters/whatsapp-webhook-exception.filter";
import { WhatsappService } from "./services/whatsapp.service";

@Module({
  imports: [
    ConfigModule,
    HttpModule,
    AgentOrchestratorModule,
    ConversationModule,
    TenantModule,
  ],
  controllers: [WhatsappController],
  providers: [
    WhatsappService,
    WhatsappConfigService,
    WhatsappDebugMiddleware,
    WhatsappWebhookExceptionFilter,
  ],
  exports: [WhatsappService],
})
export class WhatsappModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(WhatsappDebugMiddleware).forRoutes(WhatsappController);
  }
}
