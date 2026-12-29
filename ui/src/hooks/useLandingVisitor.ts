import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { authApi } from "@/api/auth";
import { boardAccessQueryOptions } from "@/api/board-access-query";
import { reconnectDelayFor, retryWhileTransient } from "@/lib/query-client";
import { queryKeys } from "@/lib/queryKeys";

/** How often a waiting visitor's page checks whether an admin has approved the account. */
const WAITLIST_POLL_MS = 20_000;

export type LandingVisitor = "checking" | "signed_out" | "waiting" | "approved";

/**
 * Who is looking at a public page. `hasApp` is false on the separately hosted
 * site: it cannot see the app's session, so everyone there counts as signed
 * out, and the app's sign-in page sends people with a session straight on.
 */
export function useLandingVisitor(hasApp: boolean): LandingVisitor {
  const queryClient = useQueryClient();
  const session = useQuery({
    queryKey: queryKeys.auth.session,
    queryFn: () => authApi.getSession(),
    enabled: hasApp,
    retry: retryWhileTransient,
    retryDelay: reconnectDelayFor,
  });
  const userId = session.data?.user.id ?? null;
  const access = useQuery({
    ...boardAccessQueryOptions(userId, session.data?.boardBootstrap, session.dataUpdatedAt, () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.auth.session });
    }),
    enabled: hasApp && !!userId,
    retry: retryWhileTransient,
    retryDelay: reconnectDelayFor,
  });

  if (!hasApp) return "signed_out";
  if (session.isLoading || (userId && access.isLoading)) return "checking";
  if (!userId || !access.data) return "signed_out";
  return access.data.isInstanceAdmin || access.data.companyIds.length > 0 ? "approved" : "waiting";
}

/** Keeps checking for approval while the visitor is on the waitlist. */
export function useWaitlistPolling(waiting: boolean) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.auth.session });
      void queryClient.invalidateQueries({ queryKey: queryKeys.access.currentBoardAccess });
      void queryClient.invalidateQueries({ queryKey: queryKeys.companies.all });
    }, WAITLIST_POLL_MS);
    return () => clearInterval(timer);
  }, [queryClient, waiting]);
}
