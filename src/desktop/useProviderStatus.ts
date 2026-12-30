import {useCallback, useEffect, useState} from 'react';
import type {ProviderAvailability} from '../../shared/providers.ts';
import {desktopApi} from './api.ts';

const unknown: ProviderAvailability = {Codex: 'unknown', Claude: 'unknown'};

export function useProviderStatus(): {agents?: ProviderAvailability; checkAgain: () => void} {
  const [agents, setAgents] = useState<ProviderAvailability>();
  const [check, setCheck] = useState(0);
  const checkAgain = useCallback(() => {
    setAgents(undefined);
    setCheck(previous => previous + 1);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    void desktopApi.agents(signal).then(result => {
      if (!signal.aborted) setAgents(result ?? unknown);
    }).catch(() => {
      if (!signal.aborted) setAgents(unknown);
    });
    return () => controller.abort();
  }, [check]);
  return {agents, checkAgain};
}
