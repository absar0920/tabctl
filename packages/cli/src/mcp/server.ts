import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { TABCTL_VERSION, toToolDefinitions } from '@tabctl/protocol';
import { McpToolExecutor, type ToolExecutorOptions } from './tools.js';

/** Instructions sent to MCP clients: the minimum an agent needs to drive the browser well. */
export const MCP_INSTRUCTIONS = `tabctl drives a real browser through an extension that only controls tabs inside its agent tab group.
Typical loop: tab_open (or tab_navigate) -> page_map (lists elements with refs like e1k3f, e2k3f: e<n> + a tag of the page) -> el_click / el_fill / input_press using those refs -> page_map again after the page changes (refs expire on navigation).
Read content with page_text or page_markdown; capture with capture_screenshot. Use batch to run several steps in one call (steps: [{method: "tab_navigate", params: {...}}, {method: "page_map"}]).
If a tool fails with E_NO_BROWSER, ask the user to run \`tabctl launch\` or load the extension.`;

/** Runs the MCP stdio server until stdin closes. */
export async function runMcpServer(options: ToolExecutorOptions): Promise<void> {
  const tools = toToolDefinitions('mcp');
  const executor = new McpToolExecutor(options);
  const server = new Server(
    { name: 'tabctl', version: TABCTL_VERSION },
    { capabilities: { tools: { listChanged: false } }, instructions: MCP_INSTRUCTIONS },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: tools as never }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) =>
    executor.execute(request.params.name, request.params.arguments, extra.signal),
  );
  const transport = new StdioServerTransport();
  const closed = new Promise<void>((resolve) => {
    transport.onclose = resolve;
    process.stdin.once('end', resolve);
  });
  await server.connect(transport);
  await closed;
  await server.close();
}
