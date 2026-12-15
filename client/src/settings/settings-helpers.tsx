import { useCallback, useState } from "react";
import { store } from "../store.ts";
import type { CoveredSettingKey, CoveredUiKey } from "./all-settings.ts";

/** Each setting is the same config_set call the agent makes: both write .swf/settings.json through one store. */
export const setSetting = (key: CoveredSettingKey, value: unknown) => store.rpc("config_set", { domain: "settings", key, value });
export const setUi = (key: CoveredUiKey, value: unknown) => store.rpc("config_set", { domain: "ui", key, value });

export function useRpcError() {
  const [error, setError] = useState("");
  const run = useCallback(async (promise: Promise<unknown>) => {
    try {
      setError("");
      await promise;
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  return { error, run };
}
export const Err = ({ text }: { text: string }) => (text ? <div className="err">{text}</div> : null);
