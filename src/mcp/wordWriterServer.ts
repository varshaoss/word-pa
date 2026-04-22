/**
 * MCP Server that exposes the `create_document` tool.
 *
 * Run as a standalone process — the MCP client spawns it via stdio transport.
 *   bun run src/mcp/wordWriterServer.ts
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { createDocument } from "../wordWriter.js";

const server = new McpServer({
  name: "word-writer",
  version: "1.0.0",
});

// Expose the same create_document capability that wordWriterAgent.ts hardcodes,
// but now as a proper MCP tool any MCP-compatible host can discover and call.
server.tool(
  "create_document",
  "Creates a formatted Word (.docx) document from structured content and saves it to the user's Documents folder.",
  {
    filename: z.string().describe("The filename for the document, e.g. 'proposal.docx'"),
    title: z.string().describe("The main title of the document"),
    sections: z
      .array(
        z.object({
          heading: z.string().describe("Section heading"),
          content: z.string().describe("Section body text"),
        }),
      )
      .describe("The sections of the document"),
  },
  async ({ filename, title, sections }) => {
    const filePath = await createDocument({ filename, title, sections });
    return {
      content: [{ type: "text" as const, text: `Document created successfully at: ${filePath}` }],
    };
  },
);

// Start listening on stdio
const transport = new StdioServerTransport();
await server.connect(transport);
