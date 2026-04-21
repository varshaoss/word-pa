import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({ name: "calculator", version: "0.1.0" });

const numberPair = { a: z.number(), b: z.number() };

server.registerTool(
  "add",
  { description: "Return a + b.", inputSchema: numberPair },
  async ({ a, b }) => ({ content: [{ type: "text", text: String(a + b) }] })
);

server.registerTool(
  "subtract",
  { description: "Return a - b.", inputSchema: numberPair },
  async ({ a, b }) => ({ content: [{ type: "text", text: String(a - b) }] })
);

server.registerTool(
  "multiply",
  { description: "Return a * b.", inputSchema: numberPair },
  async ({ a, b }) => ({ content: [{ type: "text", text: String(a * b) }] })
);

server.registerTool(
  "divide",
  { description: "Return a / b. Errors if b is 0.", inputSchema: numberPair },
  async ({ a, b }) => {
    if (b === 0) {
      return { content: [{ type: "text", text: "Error: division by zero" }], isError: true };
    }
    return { content: [{ type: "text", text: String(a / b) }] };
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
