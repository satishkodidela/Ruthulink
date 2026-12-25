import { useRef, useState } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useT } from '@rythulink/i18n';
import { syncAction } from './lib';
import { useDelivery } from './store';
import { enableTripAlerts } from './alerts';

export interface OnlineChangeDeps {
  setOnline: (online: boolean) => void;
  /** Ask to ring for new trips; only called when going online. */
  enableAlerts: () => Promise<unknown>;
  /** Save to the server; resolves 'error' when the server refused. */
  save: (online: boolean) => Promise<'ok' | 'queued' | 'error' | string>;
}

/**
 * One online/offline change (#253), shared by Home and Profile so both
 * behave the same: switch at once, ask for trip alerts when going online,
 * and put the switch back if the server refuses. Resolves true on success.
 */
export async function applyOnlineChange(online: boolean, deps: OnlineChangeDeps): Promise<boolean> {
  deps.setOnline(online);
  if (online) void deps.enableAlerts();
  const result = await deps.save(online);
  if (result === 'error') {
    deps.setOnline(!online);
    return false;
  }
  return true;
}

/**
 * Keep the saved driver profile in step with the switch. Profile and Home
 * read that saved copy when they open; left old, it put the switch back and
 * showed an online driver as offline.
 */
export function rememberOnline(client: QueryClient, online: boolean): void {
  const key = ['driver-profile'];
  if (client.getQueryData(key) === undefined) return;
  void client.cancelQueries({ queryKey: key }); // a read that began before the tap holds the old value
  client.setQueryData(key, (old: { isOnline: boolean } | undefined) => (old ? { ...old, isOnline: online } : old));
}

/** Online switch state for a screen: current value, change handler, error text. */
export function useOnlineToggle() {
  const { t } = useT();
  const client = useQueryClient();
  const isOnline = useDelivery((s) => s.isOnline);
  const setOnline = useDelivery((s) => s.setOnline);
  const [error, setError] = useState('');
  const saving = useRef(false);
  const change = (online: boolean) => {
    if (saving.current) return; // the switch is busy while its own save runs
    saving.current = true;
    setError('');
    void applyOnlineChange(online, {
      setOnline: (value) => { rememberOnline(client, value); setOnline(value); },
      enableAlerts: enableTripAlerts,
      save: async (value) => {
        const result = await syncAction('/drivers/me', 'PATCH', { is_online: value });
        if (result === 'ok') void client.invalidateQueries({ queryKey: ['driver-profile'] });
        return result;
      },
    }).then((ok) => {
      saving.current = false;
      if (!ok) setError(t('errorGeneric'));
    });
  };
  return { isOnline, change, error };
}
