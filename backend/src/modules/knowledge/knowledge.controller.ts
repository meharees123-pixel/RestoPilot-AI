import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { ParseObjectIdPipe } from "../../common/parse-object-id.pipe";
import { Roles } from "../../common/roles.decorator";
import { RolesGuard } from "../../common/roles.guard";
import { TenantContextGuard } from "../../common/tenant-context.guard";
import { AuthenticatedRequest, JwtAuthGuard } from "../auth/auth.guard";
import { UserRole } from "../auth/user.schema";
import { CreateKnowledgeDocumentDto, UpdateKnowledgeDocumentDto } from "./knowledge.dto";
import { KnowledgeService } from "./knowledge.service";

@ApiTags("Restaurant Knowledge Base")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, TenantContextGuard, RolesGuard)
@Controller("knowledge-base")
@Roles(UserRole.RESTAURANT_OWNER, UserRole.RESTAURANT_MANAGER)
export class KnowledgeController {
  constructor(private readonly knowledge: KnowledgeService) {}

  @Get()
  list(@Req() request: AuthenticatedRequest) {
    return this.knowledge.list(request.user.restaurantId!);
  }

  @Post()
  create(
    @Req() request: AuthenticatedRequest,
    @Body() dto: CreateKnowledgeDocumentDto,
  ) {
    return this.knowledge.create(request.user.restaurantId!, dto);
  }

  @Patch(":id")
  update(
    @Req() request: AuthenticatedRequest,
    @Param("id", ParseObjectIdPipe) id: string,
    @Body() dto: UpdateKnowledgeDocumentDto,
  ) {
    return this.knowledge.update(request.user.restaurantId!, id, dto);
  }

  @Delete(":id")
  async remove(
    @Req() request: AuthenticatedRequest,
    @Param("id", ParseObjectIdPipe) id: string,
  ): Promise<{ deleted: true }> {
    await this.knowledge.remove(request.user.restaurantId!, id);
    return { deleted: true };
  }
}
