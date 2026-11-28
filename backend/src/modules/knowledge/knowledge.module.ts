import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { AuthModule } from "../auth/auth.module";
import { RolesGuard } from "../../common/roles.guard";
import { TenantContextGuard } from "../../common/tenant-context.guard";
import { KnowledgeController } from "./knowledge.controller";
import { KnowledgeService } from "./knowledge.service";
import { KnowledgeDocument, KnowledgeDocumentSchema } from "./schemas/knowledge-document.schema";

@Module({
  imports: [
    AuthModule,
    MongooseModule.forFeature([
      { name: KnowledgeDocument.name, schema: KnowledgeDocumentSchema },
    ]),
  ],
  controllers: [KnowledgeController],
  providers: [KnowledgeService, RolesGuard, TenantContextGuard],
  exports: [KnowledgeService],
})
export class KnowledgeModule {}
