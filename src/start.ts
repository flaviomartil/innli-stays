#!/usr/bin/env node
/**
 * What `npx innli-stays` starts:
 *
 *   npx innli-stays                      the installation: dashboard, pages, MCP over HTTP
 *   npx innli-stays mcp                  the MCP server over stdio, for a local MCP client
 *   npx innli-stays conformance <url>    read-only checks of any installation
 */
const [command, ...rest] = process.argv.slice(2);
if (command === 'mcp') await import('./mcp/stdio.ts');
else if (command === 'conformance') await (await import('./conformance.ts')).main(rest);
else if (command === undefined || command === 'start') await import('./main.ts');
else {
  console.error(`Unknown command: ${command}\nUse: innli-stays [start | mcp | conformance <address>]`);
  process.exit(2);
}
export {};
