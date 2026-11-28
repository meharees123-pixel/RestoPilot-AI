import { Module } from "@nestjs/common";
import { HttpModule } from "@nestjs/axios";
import { BranchModule } from "../branch/branch.module";
import { ConversationModule } from "../conversation/conversation.module";
import { CustomerModule } from "../customer/customer.module";
import { MenuModule } from "../menu/menu.module";
import { OrderModule } from "../order/order.module";
import { ReservationModule } from "../reservation/reservation.module";
import { TenantModule } from "../tenant/tenant.module";
import { KnowledgeModule } from "../knowledge/knowledge.module";
import { AgentToolsService } from "./agent-tools.service";
import { AgentOrchestratorService } from "./agent-orchestrator.service";
import { OpenAIResponsesService } from "./openai-responses.service";

@Module({
  imports: [
    HttpModule,
    BranchModule,
    ConversationModule,
    CustomerModule,
    MenuModule,
    OrderModule,
    ReservationModule,
    TenantModule,
    KnowledgeModule,
  ],
  providers: [AgentToolsService, AgentOrchestratorService, OpenAIResponsesService],
  exports: [AgentOrchestratorService],
})
export class AgentOrchestratorModule {}
