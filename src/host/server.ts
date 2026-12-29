import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { runToolSafely } from '../mcp/server.ts';
import { VERSION } from '../version.ts';
import { HOST_INSTRUCTIONS, HOST_TOOLS, hostToolsFor, runHostTool, type HostToolContext } from './tools.ts';

/** The MCP server for the owner's own agents: one accommodation, only the tools this assistant may use. */
export function createHostMcpServer(ctx: HostToolContext): McpServer {
  const server = new McpServer({ name: 'innli-host', title: `INNLI – ${ctx.property.name}`, version: VERSION }, { instructions: HOST_INSTRUCTIONS });
  for (const name of hostToolsFor(ctx.assistant.access)) {
    server.registerTool(name, HOST_TOOLS[name] as never, ((args: unknown) => runToolSafely(() => runHostTool(ctx, name, args ?? {}))) as never);
  }
  server.registerPrompt(
    'morning_round',
    { title: 'Morning round', description: 'What needs attention today, in order of urgency' },
    () => ({
      messages: [{ role: 'user' as const, content: { type: 'text' as const, text: 'Give me my morning round for the accommodation. Call host_briefing, then tell me in a few short lines: who arrives and leaves today, which rooms to clean first, and what needs a decision from me, most urgent first. Go through the decisions one by one. Prepare a change only for what I ask, show me its summary, and wait for my yes.' } }],
    }),
  );
  return server;
}

/** OpenAPI 3.1 description of the same tools, for agents without MCP. */
export function hostOpenApi(publicUrl: string) {
  const paths: Record<string, unknown> = {};
  for (const [name, def] of Object.entries(HOST_TOOLS)) {
    paths[`/api/host/v1/tools/${name}`] = {
      post: {
        operationId: name,
        summary: def.title,
        description: def.description,
        requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(z.object(def.inputSchema as z.ZodRawShape), { io: 'input', unrepresentable: 'any' }) } } },
        responses: { '200': { description: 'Result', content: { 'application/json': { schema: { type: 'object' } } } }, '400': { description: 'Error: { error, code, retryable, hint, nextTools }; other codes use 401, 403, 404, 409 or 429' } },
      },
    };
  }
  return {
    openapi: '3.1.0',
    info: { title: 'INNLI host API', version: VERSION, description: 'For the AI agents of the owner. Same tools as the MCP endpoint (/host/mcp). A change is first prepared, then confirmed or approved: nothing happens before that.' },
    servers: [{ url: publicUrl }],
    components: { securitySchemes: { assistantKey: { type: 'http', scheme: 'bearer', description: 'Assistant key from the dashboard, or an OAuth token' } } },
    security: [{ assistantKey: [] }],
    paths,
  };
}
