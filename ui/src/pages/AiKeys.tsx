import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, KeyRound, Plus } from "lucide-react";
import type { AiManagedConnectionSummary, CompanyAiKeyRef } from "@paperclipai/shared";
import { aiConnectionsApi, aiKeysApi } from "@/api/ai-connections";
import { agentsApi } from "@/api/agents";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/EmptyState";
import { AiProviderSetup } from "@/components/ai-connections/AiProviderSetup";
import { AI_PROVIDERS } from "@/components/ai-connections/model";
import { useCompany } from "@/context/CompanyContext";
import { useBreadcrumbs } from "@/context/BreadcrumbContext";
import { queryKeys } from "@/lib/queryKeys";
import { Link } from "@/lib/router";
import { mapBulkAgents, agentConnection, agentDefaultModel, bulkAgentHarness } from "@/lib/bulk-agent-settings";
import { planMainKey, sharedKeyBinding } from "@/lib/apply-main-ai-key";

const FAILURE_WORDS: Record<string, string> = {
  authentication: "the provider rejected the key",
  permission: "the key isn't allowed to use this model",
  quota_exhausted: "the key is out of credit or over its limit",
  rate_limit: "the provider is limiting requests",
};

const refValue = (ref: CompanyAiKeyRef | null) => (ref ? `${ref.connectionId}:${ref.grantId}` : "");
// Keys added through a provider URL (DeepSeek, Kimi…) only borrow OpenAI's or Anthropic's API format; their name says the provider.
const keyLabel = (key: AiManagedConnectionSummary) => key.routing ? key.name : `${key.name} · ${AI_PROVIDERS[key.provider]?.name ?? key.provider}`;
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { hour: "numeric", minute: "2-digit", day: "numeric", month: "short" });

export function AiKeys() {
  const { selectedCompanyId: companyId } = useCompany();
  const { setBreadcrumbs } = useBreadcrumbs();
  useEffect(() => { setBreadcrumbs([{ label: "AI keys" }]); }, [setBreadcrumbs]);
  if (!companyId) return <EmptyState message="Select an organization to manage its AI keys." />;
  return <AiKeysPage key={companyId} companyId={companyId} />;
}

function AiKeysPage({ companyId }: { companyId: string }) {
  const client = useQueryClient();
  const keysQuery = useQuery({ queryKey: ["ai-keys", companyId], queryFn: () => aiKeysApi.get(companyId) });
  const accountsQuery = useQuery({ queryKey: ["ai-connections", companyId], queryFn: () => aiConnectionsApi.list(companyId) });
  const agentsQuery = useQuery({ queryKey: queryKeys.agents.list(companyId), queryFn: () => agentsApi.list(companyId) });
  const sharedKeys = useMemo(() => (accountsQuery.data?.connections ?? []).filter(key => key.ownership === "shared" && key.status !== "revoked"), [accountsQuery.data]);
  const find = (value: string) => sharedKeys.find(key => `${key.id}:${key.grantId}` === value);

  const [main, setMain] = useState<string>();
  const [backup, setBackup] = useState<string>();
  const savedMain = refValue(keysQuery.data?.main ?? null);
  const savedBackup = refValue(keysQuery.data?.backup ?? null);
  const mainValue = main ?? savedMain;
  const backupValue = backup ?? savedBackup;
  const dirty = mainValue !== savedMain || backupValue !== savedBackup;
  const backupWithoutMain = Boolean(backupValue) && !mainValue;
  const [adding, setAdding] = useState(false);
  // A new key fills the first empty slot, so the next step is just Save.
  const keyAdded = (value: string) => {
    setAdding(false);
    if (!mainValue) setMain(value);
    else if (!backupValue && value !== mainValue) setBackup(value);
  };

  const save = useMutation({
    mutationFn: () => {
      const toRef = (value: string) => { const key = find(value); return key ? { connectionId: key.id, grantId: key.grantId } : null; };
      return aiKeysApi.save(companyId, { main: toRef(mainValue), backup: toRef(backupValue) });
    },
    onSuccess: (data) => { client.setQueryData(["ai-keys", companyId], data); setMain(undefined); setBackup(undefined); },
  });
  const retryMain = useMutation({
    mutationFn: () => aiKeysApi.retryMain(companyId),
    onSuccess: (data) => client.setQueryData(["ai-keys", companyId], data),
  });

  const savedMainKey = find(savedMain);
  const plan = useMemo(() => savedMainKey ? planMainKey(agentsQuery.data ?? [], savedMainKey) : [], [agentsQuery.data, savedMainKey]);
  const switching = plan.filter(row => row.kind === "switch");
  const skipped = plan.filter(row => row.kind === "skip");
  const ownKeys = switching.filter(row => row.kind === "switch" && row.ownKey).length;
  const [confirming, setConfirming] = useState(false);
  const [applyResult, setApplyResult] = useState<{ done: number; failed: Array<{ name: string; message: string }> }>();
  const apply = useMutation({
    mutationFn: async () => {
      const binding = sharedKeyBinding(savedMainKey!);
      const results = await mapBulkAgents(switching, row => agentsApi.updateRuntimeSettings(row.agent.id, {
        harness: bulkAgentHarness(row.agent), aiConnection: binding, ...(row.kind === "switch" && row.model ? { model: row.model } : {}),
        expected: { model: agentDefaultModel(row.agent), aiConnection: agentConnection(row.agent) ?? null },
      }, companyId));
      return {
        done: results.filter(result => result.status === "fulfilled").length,
        failed: results.flatMap((result, index) => result.status === "rejected"
          ? [{ name: switching[index]!.agent.name, message: result.reason instanceof Error ? result.reason.message : "Couldn't update this employee." }] : []),
      };
    },
    onSuccess: (result) => { setApplyResult(result); void client.invalidateQueries({ queryKey: queryKeys.agents.list(companyId) }); },
    onSettled: () => setConfirming(false),
  });

  const loadError = keysQuery.error ?? accountsQuery.error ?? agentsQuery.error;
  const canManage = accountsQuery.data?.canManageConnections !== false;
  const failing = keysQuery.data?.mainFailing;

  return <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 p-6">
    <header className="flex flex-col gap-1.5">
      <h1 className="text-xl font-semibold">AI keys</h1>
      <p className="text-sm text-muted-foreground">Pick one main key for your employees and an optional backup. If the main key stops working, employees on it switch to the backup on their next run, and Orqad tries the main key again later.</p>
    </header>

    {loadError && <p role="alert" className="text-sm text-destructive">Couldn't load your AI keys: {loadError instanceof Error ? loadError.message : "try again"}.</p>}

    {failing && <section role="status" className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <p className="flex items-start gap-2 text-sm"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
        <span>The main key stopped working at {when(failing.since)}: {FAILURE_WORDS[failing.category] ?? failing.category}. Employees on it are using the backup key until {when(failing.retryAt)}.</span></p>
      <div><Button size="sm" variant="outline" disabled={!canManage || retryMain.isPending} onClick={() => retryMain.mutate()}>{retryMain.isPending ? "Switching back…" : "I fixed it. Use the main key now"}</Button></div>
      {retryMain.error && <p role="alert" className="text-sm text-destructive">{retryMain.error.message}</p>}
    </section>}

    <section className="flex flex-col gap-4" aria-label="Main and backup keys">
      {sharedKeys.length === 0 && !accountsQuery.isLoading
        ? <EmptyState placement="upper" graphic={<KeyRound className="size-6" aria-hidden />} message="Add an AI key first."
            description="Click Add a key below and pick Claude, OpenAI, Gemini, DeepSeek, Kimi, Qwen or another provider." />
        : <>
          <label className="flex flex-col gap-1.5 text-sm"><span className="font-medium">Main key</span>
            <NativeSelect value={mainValue} disabled={!canManage} onChange={event => { setMain(event.target.value); if (event.target.value === backupValue) setBackup(""); }}>
              <option value="">No main key</option>
              {sharedKeys.map(key => <option key={key.grantId} value={`${key.id}:${key.grantId}`}>{keyLabel(key)}</option>)}
            </NativeSelect></label>
          <label className="flex flex-col gap-1.5 text-sm"><span className="font-medium">Backup key <span className="font-normal text-muted-foreground">(optional)</span></span>
            <NativeSelect value={backupValue} disabled={!canManage} onChange={event => setBackup(event.target.value)}>
              <option value="">No backup</option>
              {sharedKeys.filter(key => `${key.id}:${key.grantId}` !== mainValue).map(key => <option key={key.grantId} value={`${key.id}:${key.grantId}`}>{keyLabel(key)}</option>)}
            </NativeSelect>
            {backupWithoutMain && <span role="alert" className="text-xs text-destructive">Pick a main key too. The backup is only used when the main key stops working.</span>}
            <span className="text-xs text-muted-foreground">A backup from the same provider works best. Employees whose AI engine can't use the backup stay on the main key. Saving allows both keys for every employee.</span></label>
        </>}
      {save.error && <p role="alert" className="text-sm text-destructive">{save.error.message}</p>}
      <div className="flex items-center justify-between gap-3">
        <Button variant="ghost" size="sm" disabled={!canManage} onClick={() => setAdding(true)}><Plus aria-hidden />Add a key</Button>
        <Button disabled={!canManage || !dirty || backupWithoutMain || save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Saving…" : "Save keys"}</Button>
      </div>
      {!canManage && <p className="text-sm text-muted-foreground">Only people who can manage connections can change these keys.</p>}
    </section>

    {savedMainKey && <section className="flex flex-col gap-4" aria-label="Apply main key everywhere">
      <div className="flex flex-col gap-1.5">
        <h2 className="text-base font-semibold">Use the main key everywhere</h2>
        <p className="text-sm text-muted-foreground">Switch every employee to {savedMainKey.name}, including those with their own key. To give one employee a different key later, open the employee and change its AI connection.</p>
      </div>
      <ul className="flex flex-col divide-y divide-border text-sm">
        {plan.map(row => <li key={row.agent.id} className="flex items-center justify-between gap-3 py-2">
          <Link to={`/agents/${row.agent.id}/runtime`} className="truncate hover:underline">{row.agent.name}</Link>
          <span className="shrink-0 text-right text-xs text-muted-foreground">{row.kind === "already" ? "Uses the main key" : row.kind === "switch" ? `${row.ownKey ? "Has its own key. Will switch" : "Will switch"}${row.model ? `, model becomes ${row.model}` : ""}` : row.reason}</span>
        </li>)}
      </ul>
      {applyResult && <p role="status" className="text-sm">{applyResult.done} {applyResult.done === 1 ? "employee now uses" : "employees now use"} the main key.{applyResult.failed.map(f => ` ${f.name}: ${f.message}`).join("")}</p>}
      {apply.error && <p role="alert" className="text-sm text-destructive">{apply.error.message}</p>}
      <div className="flex justify-end"><Button disabled={!canManage || switching.length === 0 || apply.isPending} onClick={() => setConfirming(true)}>
        {switching.length === 0 ? "Everyone who can uses the main key" : `Apply main key to ${switching.length} ${switching.length === 1 ? "employee" : "employees"}`}</Button></div>
    </section>}

    <Dialog open={adding} onOpenChange={setAdding}>
      <DialogContent className="max-h-(--sz-85vh) overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Add an AI key</DialogTitle>
          <DialogDescription>Choose the provider, paste its API key, and save. The key is shared with every employee.</DialogDescription>
        </DialogHeader>
        {adding && <AiProviderSetup companyId={companyId} providerGrid hideProviderHeading submitLabel="Add key"
          onCancel={() => setAdding(false)}
          onComplete={binding => { void accountsQuery.refetch(); keyAdded(`${binding.connectionId}:${binding.grantId}`); }} />}
      </DialogContent>
    </Dialog>

    <AlertDialog open={confirming} onOpenChange={open => { if (!apply.isPending) setConfirming(open); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Use the main key for every employee?</AlertDialogTitle>
          <AlertDialogDescription>
            {switching.length} {switching.length === 1 ? "employee switches" : "employees switch"} to {savedMainKey?.name}{ownKeys > 0 ? `, including ${ownKeys} with their own key` : ""}. {skipped.length > 0 ? `${skipped.length} can't use this key and keep theirs. ` : ""}Work already running finishes on its current key.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={apply.isPending}>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={apply.isPending} onClick={event => { event.preventDefault(); apply.mutate(); }}>{apply.isPending ? "Applying…" : "Apply main key"}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>;
}
