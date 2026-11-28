import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import { HttpService } from "@nestjs/axios";
import { ConfigService } from "@nestjs/config";
import { firstValueFrom } from "rxjs";
import { ResponsesFunctionTool, ResponsesInputItem } from "./agent.types";

export interface OpenAIResponse {
  output?: unknown[];
}

@Injectable()
export class OpenAIResponsesService {
  private readonly logger = new Logger(OpenAIResponsesService.name);

  constructor(
    private readonly http: HttpService,
    private readonly config: ConfigService,
  ) {}

  async createResponse(
    instructions: string,
    input: ResponsesInputItem[],
    tools: ResponsesFunctionTool[],
    toolChoice: "auto" | "none" = "auto",
  ): Promise<OpenAIResponse> {
    const apiKey = this.config.get<string>("OPENAI_API_KEY");
    if (!apiKey) {
      this.logger.error("OPENAI_API_KEY is not configured");
      throw new ServiceUnavailableException("The restaurant assistant is not configured");
    }

    const model = this.config.get<string>("OPENAI_MODEL") || "gpt-5";
    try {
      const response = await firstValueFrom(this.http.post<OpenAIResponse>(
        "https://api.openai.com/v1/responses",
        {
          model,
          instructions,
          input,
          tools,
          tool_choice: toolChoice,
          max_output_tokens: 800,
          store: false,
        },
        {
          timeout: 30000,
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
        },
      ));
      return response.data;
    } catch (error) {
      const status = this.readHttpStatus(error);
      this.logger.error(`OpenAI Responses API request failed${status ? ` (${status})` : ""}`);
      throw new ServiceUnavailableException("The restaurant assistant is temporarily unavailable");
    }
  }

  private readHttpStatus(error: unknown): number | undefined {
    if (typeof error !== "object" || error === null || !("response" in error)) return undefined;
    const response = error.response;
    if (typeof response !== "object" || response === null || !("status" in response)) {
      return undefined;
    }
    return typeof response.status === "number" ? response.status : undefined;
  }
}
