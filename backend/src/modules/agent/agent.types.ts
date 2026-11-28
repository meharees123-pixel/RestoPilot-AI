export interface ResponsesFunctionTool {
  type: "function";
  name: string;
  description: string;
  strict: true;
  parameters: Record<string, unknown>;
}

export type ResponsesInputItem = Record<string, unknown>;

export interface AgentToolContext {
  restaurantId: string;
  customerPhone: string;
  customerMessage: string;
  customerName?: string;
}
