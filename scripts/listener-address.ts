// Whether the user's public address leads to an Inbots listener. The listener answers a GET on an agent's address with
// 405 before it looks at any event, so nothing is queued. It can't tell whose listener answered.
export async function reachesListener(url: string, agentId: string, timeoutMs = 5000): Promise<boolean> {
  try {
    const address = `${url.replace(/\/+$/, "")}/hooks/${encodeURIComponent(agentId)}`;
    const { status, headers } = await fetch(address, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
    return status === 405 && headers.get("allow") === "POST";
  } catch {
    return false;
  }
}
