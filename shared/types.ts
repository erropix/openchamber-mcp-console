/** Wire shapes shared by the plugin, the service and the pages. */

export type ServerStatus = 'connected' | 'pending' | 'disabled' | 'failed' | 'needs_auth' | 'unknown';

export interface McpServerInfo {
  name: string;
  title?: string;
  status: ServerStatus;
  error?: string;
  integrationID?: string;
  type?: 'local' | 'remote';
  url?: string;
  command?: string[];
  disabled?: boolean;
  codemode?: boolean;
  tools?: number;
}

export interface McpToolInfo {
  server: string;
  name: string;
  id: string;
  description?: string;
  codemode?: boolean;
  /** JSON Schema from the runtime's tool list, when the tool offers one. */
  inputSchema?: unknown;
}

export interface McpCallInfo {
  id: string;
  sessionID: string;
  sessionTitle?: string;
  server: string;
  tool: string;
  toolID: string;
  startedAt: number;
  endedAt?: number;
  status: 'running' | 'completed' | 'error';
  input?: string;
  /** What the tool answered, trimmed for the list. */
  output?: string;
  error?: string;
  /** Panel runs only: through the live OpenCode runtime, or the service's own client. */
  via?: 'opencode' | 'direct';
}

export interface SessionInfo {
  title?: string;
  updatedAt: number;
}

export interface PluginSnapshot {
  v: 1;
  pid: number;
  directory: string;
  projectName?: string;
  startedAt: number;
  updatedAt: number;
  stoppedAt?: number;
  servers: McpServerInfo[];
  tools: McpToolInfo[];
  sessions: Record<string, SessionInfo>;
  calls: McpCallInfo[];
  /** Loopback runner the service posts panel runs to, so they reuse the agent's MCP client. */
  runner?: { port: number; token: string };
}

export interface InventoryServer extends McpServerInfo {
  directory: string;
  toolCount: number;
}

export interface InventoryDirectory {
  directory: string;
  name: string;
  updatedAt: number;
  live: boolean;
}

export interface InventoryResponse {
  directory: string | null;
  servers: InventoryServer[];
  tools: McpToolInfo[];
  directories: InventoryDirectory[];
  instances: number;
  /** True when any runtime on this machine wrote its snapshot recently. */
  live?: boolean;
  dataDir: string;
}

export interface UsageCall extends McpCallInfo {
  directory: string;
}

export interface UsageSession {
  sessionID: string;
  title: string;
  directory: string;
  calls: UsageCall[];
  count: number;
  errorCount: number;
  lastAt: number;
  totalMs: number;
}

export interface UsageTotals {
  calls: number;
  errors: number;
  sessions: number;
  servers: number;
  tools: number;
}

export interface UsageResponse {
  directory: string | null;
  sessions: UsageSession[];
  totals: UsageTotals;
}

export interface ConfigEntry {
  name: string;
  file: string;
  scope: 'project' | 'global';
  type: 'local' | 'remote';
  url?: string;
  command?: string[];
  cwd?: string;
  environment?: Record<string, string>;
  headers?: Record<string, string>;
  disabled?: boolean;
  codemode?: boolean;
  authed?: boolean;
  revision: string;
}

export interface ConfigResponse {
  directory: string | null;
  entries: ConfigEntry[];
  files: string[];
}

export interface ConfigPatch {
  url?: string;
  command?: string[];
  cwd?: string;
  environment?: Record<string, string>;
  headers?: Record<string, string>;
  disabled?: boolean;
  codemode?: boolean;
}

export interface Favorites {
  servers: string[];
  tools: string[];
}
