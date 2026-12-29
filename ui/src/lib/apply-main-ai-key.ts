import { isAiConnectionCompatible, type Agent, type AiConnectionBinding, type AiManagedConnectionSummary } from "@paperclipai/shared";
import { agentConnection, bulkAgentDisabledReason } from "./bulk-agent-settings";

export type MainKeyPlanRow =
  | { agent: Agent; kind: "already" }
  /** model: the model to switch to when the key doesn't offer the employee's current one. */
  | { agent: Agent; kind: "switch"; ownKey: boolean; model?: string }
  | { agent: Agent; kind: "skip"; reason: string };

/** The binding that points an agent at a shared key. */
export function sharedKeyBinding(key: AiManagedConnectionSummary): AiConnectionBinding {
  return { provider: key.provider, method: key.method, mode: "shared", connectionId: key.id, grantId: key.grantId };
}

/**
 * What "Apply main key everywhere" would do to each agent. An agent whose AI
 * engine or model cannot use the key keeps its own; it is listed, never forced.
 */
export function planMainKey(agents: Agent[], main: AiManagedConnectionSummary, cloud = false): MainKeyPlanRow[] {
  return agents.filter(agent => agent.status !== "terminated").map((agent): MainKeyPlanRow => {
    const current = agentConnection(agent);
    if (current?.mode === "shared" && current.connectionId === main.id && current.grantId === main.grantId) return { agent, kind: "already" };
    const disabled = bulkAgentDisabledReason(agent, cloud);
    if (disabled) return { agent, kind: "skip", reason: disabled };
    const config = agent.adapterConfig ?? {};
    if (!isAiConnectionCompatible(main, agent.adapterType, config.model || `${main.provider}/`, config.provider, config.acpxAgent)) {
      return { agent, kind: "skip", reason: "Its AI engine or model can't use this key. Change its engine on its page first." };
    }
    // A custom endpoint offers only its listed models; move off any other model.
    const offered = main.routing?.models?.map(item => item.id) ?? [];
    const currentModel = typeof config.model === "string" ? config.model : "";
    const model = offered.length && !offered.includes(currentModel) ? offered[0] : undefined;
    return { agent, kind: "switch", ownKey: Boolean(current), ...(model ? { model } : {}) };
  });
}
