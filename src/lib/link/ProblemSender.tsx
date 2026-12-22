/** 网页（服务器模式）：记下来的错隔一会儿报给服务器一次（SPEC §27.6）。桌面版由 LinkProvider 报。 */
import { useEffect } from "react";
import { useServer } from "@/lib/server/ServerStore";
import { sendProblems } from "./problems";

export function ProblemSender() {
  const server = useServer();
  const api = server?.me ? server.api : null;
  useEffect(() => {
    if (!api) return;
    const go = () => void sendProblems(async (list) => (await api.sendProblems(list)).ok);
    const soon = window.setTimeout(go, 5000);
    const timer = window.setInterval(go, 60_000);
    return () => {
      window.clearTimeout(soon);
      window.clearInterval(timer);
    };
  }, [api]);
  return null;
}
