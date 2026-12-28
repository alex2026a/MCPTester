/**
 * 全局连接同步宿主（v0.8.9）
 *
 * - 查询共享的 ["servers"] / ["settings"]；
 * - 用当前 Provider 的 useQueryClient() 注册失效器给控制器；
 * - settings 未成功时 fail-closed（autoEnabled=false），成功后按设置值同步。
 * - 自动调度在阶段 3 由控制器 sync 执行；本组件阶段 1 先完成清理/失效注册。
 */

import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getSettings } from "../api/settings";
import { listServers } from "../api/servers";
import {
  reconnectController,
  setReconnectInvalidate,
} from "../stores/reconnect";

export function ConnectionAutoReconnect() {
  const client = useQueryClient();
  const servers = useQuery({ queryKey: ["servers"], queryFn: listServers });
  const settings = useQuery({ queryKey: ["settings"], queryFn: getSettings });

  useEffect(() => {
    setReconnectInvalidate((serverId) => {
      void client.invalidateQueries({ queryKey: ["servers"] });
      void client.invalidateQueries({
        queryKey: ["capabilities", serverId],
      });
    });
    return () => setReconnectInvalidate(null);
  }, [client]);

  useEffect(() => {
    if (!settings.isSuccess) {
      reconnectController.setAutoEnabled(false);
      return;
    }
    reconnectController.setAutoEnabled(settings.data.auto_reconnect);
    if (servers.data) {
      reconnectController.sync(servers.data);
    }
  }, [settings.isSuccess, settings.data, servers.data]);

  return null;
}
