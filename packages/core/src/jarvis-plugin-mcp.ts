import type { JarvisToolDescriptor, JarvisToolRisk, JsonObject } from "@jarvis/protocol";
import { JarvisToolRegistry } from "./jarvis-tools.js";

export type JarvisMcpRisk = "read" | "local_reversible" | "external_reversible" | "consequential";

export interface JarvisMcpGrant {
  name: string;
  title?: string;
  description?: string;
  risk: JarvisMcpRisk;
  inputSchema: JsonObject;
  outputSchema?: JsonObject;
  enabled?: boolean;
}

export interface JarvisMcpClientLike {
  callTool(name: string, input: Record<string, unknown>, options?: { approvedRisk?: JarvisMcpRisk; requireExactArguments?: boolean }): Promise<unknown>;
}

function slug(value: string): string { return value.toLocaleLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "plugin"; }
function jarvisRisk(risk: JarvisMcpRisk): JarvisToolRisk { return risk === "read" ? "read" : risk === "consequential" ? "external" : "write"; }
function jsonObject(value: unknown): JsonObject { return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {}; }

/**
 * Adapter boundary for external MCP capabilities. The MCP client remains responsible for its own
 * endpoint policy and grants; this adapter only translates explicitly allowlisted tools into the
 * Jarvis registry. An advertised tool without a grant is never visible here.
 */
export class JarvisPluginMcpAdapter {
  readonly pluginId: string;
  private readonly prefix: string;
  private readonly grants: Map<string, JarvisMcpGrant>;

  constructor(pluginId: string, private readonly client: JarvisMcpClientLike, grants: readonly JarvisMcpGrant[]) {
    if (!pluginId.trim()) throw new Error("pluginId é obrigatório");
    this.pluginId = pluginId.trim().slice(0, 100);
    this.prefix = `plugin_${slug(this.pluginId)}`;
    this.grants = new Map();
    for (const grant of grants) {
      if (!/^[A-Za-z0-9_.:-]{1,120}$/.test(grant.name) || this.grants.has(grant.name)) throw new Error(`grant MCP inválido ou duplicado: ${grant.name}`);
      this.grants.set(grant.name, { ...grant });
    }
  }

  descriptors(): JarvisToolDescriptor[] {
    return [...this.grants.values()].filter((grant) => grant.enabled !== false).map((grant) => ({
      id: `${this.prefix}_${slug(grant.name)}`,
      version: "1",
      title: grant.title || grant.name,
      description: grant.description || `Capacidade MCP autorizada pelo plugin ${this.pluginId}.`,
      inputSchema: grant.inputSchema,
      outputSchema: grant.outputSchema || { type: "object" },
      risk: jarvisRisk(grant.risk),
      executor: "mcp",
      requiredCapabilities: [`plugin_${slug(this.pluginId)}`],
      confirmation: grant.risk === "read" ? "never" : "always",
      ownerOnly: true,
      availability: "enabled",
      pluginId: this.pluginId,
      idempotent: false,
      maxInputChars: 64 * 1024,
      maxOutputChars: 64 * 1024,
    }));
  }

  register(registry: JarvisToolRegistry): void { for (const descriptor of this.descriptors()) registry.register(descriptor); }

  riskFor(toolId: string): JarvisMcpRisk | undefined {
    const grant = [...this.grants.values()].find((item) => `${this.prefix}_${slug(item.name)}` === toolId);
    return grant?.enabled === false ? undefined : grant?.risk;
  }

  async execute(toolId: string, input: Record<string, unknown>, options: { approvedRisk?: JarvisMcpRisk } = {}): Promise<{ data: JsonObject; text: string; verified: boolean }> {
    const descriptor = this.descriptors().find((item) => item.id === toolId);
    if (!descriptor) throw new Error("plugin MCP não está allowlisted");
    const grant = [...this.grants.values()].find((item) => `${this.prefix}_${slug(item.name)}` === toolId);
    if (!grant || grant.enabled === false) throw new Error("plugin MCP está desativado");
    if (grant.risk !== "read" && options.approvedRisk !== grant.risk) throw new Error("tool MCP de ação exige confirmação de risco");
    const raw = await this.client.callTool(grant.name, input, { ...(grant.risk !== "read" ? { approvedRisk: grant.risk } : {}), requireExactArguments: true });
    const data = jsonObject(raw);
    return { data, text: JSON.stringify(data).slice(0, descriptor.maxOutputChars || 64 * 1024), verified: true };
  }
}
