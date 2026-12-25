import React from 'react';
import { Body, Notice, SecondaryButton } from '@rythulink/ui';
import { useT } from '@rythulink/i18n';

/**
 * Expired / expiring licence next step (#790). The warning used to say
 * only "renew it", but the app has no field to submit a renewed licence
 * (PATCH cannot change authorisation fields, re-registering 409s), so an
 * owner who renewed returned to the same warning with orders paused and
 * no path forward. This states the honest next step — renew, then contact
 * support with the renewed licence to get it recorded — and offers the
 * existing support screen. No contact details here: SUPPORT config (#4)
 * stays the only source, via /support.
 */
export function LicenceRenewalNotice({ daysLeft, onSupport }: {
  daysLeft: number | null;
  onSupport: () => void;
}) {
  const { t } = useT();
  if (daysLeft === null || daysLeft > 30) return null;
  const expired = daysLeft < 0;
  return (
    <>
      <Notice tone="warn" icon="shield-alert-outline">
        {expired ? t('licenceExpiredRenew') : t('licenceExpiresSoon', { days: daysLeft })}
      </Notice>
      <Body>{expired ? t('licenceRenewalNextStep') : t('licenceRenewalSoonNextStep')}</Body>
      <SecondaryButton label={t('support')} icon="lifebuoy" onPress={onSupport} />
    </>
  );
}
