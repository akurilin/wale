import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { buildDocumentCapabilities } from "@/lib/assistant/document-tools";
import { buildMemoryCapabilities } from "@/lib/assistant/memory";

// An explicit allowlist keeps future sidebar capabilities private by default.
const TOOL_NAMES = [
  "list_articles",
  "search_articles",
  "create_article",
  "rename_article",
  "delete_article",
  "restore_article",
  "read_document",
  "edit_document",
  "read_comments",
  "read_feedback",
  "add_comment",
  "reply_to_comment",
  "resolve_comment",
  "delete_comment",
  "read_checklist",
  "add_checklist_tasks",
  "update_checklist_task",
  "delete_checklist_task",
  "read_hugo_metadata",
  "update_hugo_metadata",
  "read_memory",
] as const;
const DESTRUCTIVE = new Set<string>([
  "edit_document",
  "delete_article",
  "delete_comment",
  "delete_checklist_task",
]);

export const mcpHandler = createMcpHandler(
  async ({ requestInfo }) => {
    const documents = buildDocumentCapabilities({ surface: "mcp" });
    const memory = await buildMemoryCapabilities("mcp");
    const tools = { ...documents.tools, ...memory.tools };
    const server = new McpServer(
      { name: "wale", version: "1.0.0" },
      {
        instructions: [...documents.instructions, ...memory.instructions].join("\n\n"),
      },
    );
    for (const name of TOOL_NAMES) {
      const { description, inputSchema, execute } = tools[name];
      if (!(inputSchema instanceof z.ZodObject) || typeof description !== "string" || !execute)
        throw new Error(`Missing tool definition: ${name}`);
      server.registerTool(
        name,
        {
          description,
          inputSchema,
          annotations: {
            openWorldHint: false,
            readOnlyHint: /^(read|list|search)_/.test(name),
            destructiveHint: DESTRUCTIVE.has(name),
          },
        },
        async (input, ctx) => {
          try {
            // The SDK validates this particular tool's complete schema before dispatch.
            const result = await execute(input as never, {
              toolCallId: String(ctx.mcpReq.id),
              messages: [],
              abortSignal: requestInfo?.signal,
              context: {},
            });
            return {
              content: [{ type: "text", text: JSON.stringify(result) }],
              ...(result &&
                typeof result === "object" &&
                !Array.isArray(result) && {
                  structuredContent: result as Record<string, unknown>,
                  isError: "ok" in result && result.ok === false,
                }),
            };
          } catch (err) {
            console.error(`MCP tool ${name} failed`, err);
            return {
              isError: true,
              content: [{ type: "text", text: "Wale could not complete this tool call." }],
            };
          }
        },
      );
    }
    return server;
  },
  { legacy: "stateless" },
);
