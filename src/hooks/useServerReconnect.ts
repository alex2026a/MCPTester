/**
 * 页面级重连 hook（v0.8.9）
 *
 * - 订阅单例控制器条目（单飞/pending 共享）；
 * - 动作 settled 后失效当前 Provider 的 ["servers"] 与 ["capabilities", serverId]；
 * - 手动失败/成功通过 toast 提示。
 */

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { reconnectController, useReconnectEntry } from "../stores/reconnect";
import { translate } from "../i18n";
import { toast } from "../stores/toast";
import type { ReconnectEntry } from "../lib/reconnectController";

export function useServerReconnect(serverId?: string) {
  const queryClient = useQueryClient();
  const entry = useReconnectEntry(serverId);
  const invalidateLocal = useCallback(() => {
    if (!serverId) return;
    void queryClient.invalidateQueries({ queryKey: ["servers"] });
    void queryClient.invalidateQueries({
      queryKey: ["capabilities", serverId],
    });
  }, [queryClient, serverId]);

  const run = useCallback(
    async (mode: "connect" | "reconnect") => {
      if (!serverId) return;
      try {
        if (mode === "connect") {
          await reconnectController.connectNow(serverId);
          toast.success(translate("reconnect.connected"));
        } else {
          await reconnectController.reconnectNow(serverId);
          toast.success(translate("reconnect.success"));
        }
      } catch (error) {
        toast.fromError(
          error,
          translate(
            mode === "connect"
              ? "servers.statusActions.connectFailed"
              : "servers.statusActions.reconnectFailed",
          ),
        );
      } finally {
        invalidateLocal();
      }
    },
    [invalidateLocal, serverId],
  );

  return {
    entry: entry as ReconnectEntry,
    pending: entry.pending,
    connect: () => run("connect"),
    reconnect: () => run("reconnect"),
  };
}
