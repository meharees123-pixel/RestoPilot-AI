import { HttpService } from "@nestjs/axios";
import { ConfigService } from "@nestjs/config";
import { of } from "rxjs";
import { OpenAIResponsesService } from "../src/modules/agent/openai-responses.service";

describe("OpenAIResponsesService", () => {
  it("uses the configured GPT-5 Responses API without provider-side response storage", async () => {
    const config = {
      get: jest.fn((key: string) => key === "OPENAI_API_KEY" ? "test-key" : undefined),
    };
    const http = {
      post: jest.fn().mockReturnValue(of({ data: { output: [] } })),
    };
    const service = new OpenAIResponsesService(
      http as unknown as HttpService,
      config as unknown as ConfigService,
    );

    await service.createResponse("instructions", [{ role: "user", content: "Hi" }], []);

    expect(http.post).toHaveBeenCalledWith(
      "https://api.openai.com/v1/responses",
      expect.objectContaining({
        model: "gpt-5",
        instructions: "instructions",
        store: false,
        max_output_tokens: 800,
      }),
      expect.objectContaining({
        timeout: 30000,
        headers: expect.objectContaining({ Authorization: "Bearer test-key" }),
      }),
    );
  });
});
