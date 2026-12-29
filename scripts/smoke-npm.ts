/**
 * Checks the npm package the way a user gets it: packs it, installs the
 * tarball in an empty folder, starts the `innli-mcp` binary over stdio and
 * lists its tools. Catches a missing build, a wrong `bin` path or files left
 * out of the package before anything is published.
 *
 *   npm run smoke:npm
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = join(import.meta.dirname, '..');
const dir = mkdtempSync(join(tmpdir(), 'innli-npm-'));
try {
  const tarball = execFileSync('npm', ['pack', '--pack-destination', dir], { cwd: root, encoding: 'utf8' }).trim().split('\n').pop()!;
  execFileSync('npm', ['init', '-y'], { cwd: dir, stdio: 'ignore' });
  execFileSync('npm', ['install', '--no-audit', '--no-fund', join(dir, tarball)], { cwd: dir, stdio: 'inherit' });

  const bin = join(dir, 'node_modules/.bin');
  const counts: number[] = [];
  // Both ways a client starts it; the second is what the MCP registry entry describes.
  for (const [command, args] of [['innli-mcp', []], ['innli-stays', ['mcp']]] as const) {
    const client = new Client({ name: 'smoke-npm', version: '1.0.0' });
    await client.connect(new StdioClientTransport({
      command: join(bin, command),
      args: [...args],
      cwd: dir,
      env: { ...process.env, INNLI_DATA: join(dir, 'data/innli.json') } as Record<string, string>,
    }));
    const { tools } = await client.listTools();
    await client.close();
    if (!tools.length) throw new Error(`${command} started but lists no tools`);
    counts.push(tools.length);
  }
  // Without an address both must explain themselves; a command that says nothing never ran.
  for (const [command, ...args] of [['innli-conformance'], ['innli-stays', 'conformance']]) {
    const r = spawnSync(join(bin, command), args, { cwd: dir, encoding: 'utf8' });
    if (r.status !== 2 || !r.stderr.includes('Usage:')) throw new Error(`${command} ${args.join(' ')} did not run`);
  }
  console.log(`npm package OK: ${tarball}, innli-mcp lists ${counts[0]} tools`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
