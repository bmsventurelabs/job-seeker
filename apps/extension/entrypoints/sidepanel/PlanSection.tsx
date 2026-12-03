// The plan, in Settings: the free plan's limits and today's use, with the upgrade to Unlimited through PayFast; or the
// unlimited plan's renewal, and cancelling it. Payment happens on PayFast's pages, in a tab of its own.
import { type Billing, FREE_LIMITS, UNLIMITED_PRICE_ZAR } from '@job-crawler/contracts';
import { useEffect, useRef, useState } from 'react';
import { ask } from '@/lib/ask';
import { shortDay } from '@/lib/tracker';

interface PlanSectionProps {
  billing: Billing;
  onBilling(billing: Billing): void;
  /** Reached from an Upgrade link: scrolled to and lit up once. */
  spotlight?: boolean;
  /** Asks the api again: after paying, the plan changes once PayFast has told it. */
  reload(): void;
  onSignedOut(): void;
}

export function PlanSection({ billing, onBilling, spotlight = false, reload, onSignedOut }: PlanSectionProps) {
  const [step, setStep] = useState<'idle' | 'opening' | 'paying' | 'asking' | 'cancelling'>('idle');
  const [error, setError] = useState('');
  const section = useRef<HTMLElement>(null);

  // The light-up is a one-off animation in the stylesheet, from the moment the section appears.
  useEffect(() => {
    if (spotlight) section.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [spotlight]);
  const spot = { ref: section, 'data-spotlight': spotlight || undefined };

  async function upgrade() {
    setStep('opening');
    setError('');
    const reply = await ask('billing.checkout');
    if (reply.ok) setStep('paying');
    else if (reply.code === 'signed_out') onSignedOut();
    else {
      setStep('idle');
      setError(reply.message);
    }
  }

  async function cancel() {
    setStep('cancelling');
    setError('');
    const reply = await ask('billing.cancel');
    if (reply.ok) {
      setStep('idle');
      onBilling(reply.data);
    } else if (reply.code === 'signed_out') onSignedOut();
    else {
      setStep('asking');
      setError(reply.message);
    }
  }

  if (billing.plan === 'unlimited') {
    const until = billing.paidUntil && shortDay(billing.paidUntil);
    return (
      <section className="panel settings" aria-labelledby="plan-title" {...spot}>
        <h3 id="plan-title">Plan</h3>
        <p className="plan-name">Unlimited · R{UNLIMITED_PRICE_ZAR} a month</p>
        <p className="muted small">
          {billing.cancelled
            ? `Cancelled. Unlimited until ${until}, then the free plan.`
            : `Renews on ${until}. As many profiles, autofills, cover letters and searches as you need.`}
        </p>
        {error && <p role="status">{error}</p>}
        {!billing.cancelled &&
          (step === 'asking' || step === 'cancelling' ? (
            <div className="confirm-delete" role="alert">
              <p>No more payments are taken. You keep Unlimited until {until}.</p>
              <div className="row">
                <button className="secondary account-button" onClick={() => setStep('idle')}>
                  Keep Unlimited
                </button>
                <button className="danger account-button" disabled={step === 'cancelling'} onClick={cancel}>
                  {step === 'cancelling' ? 'Cancelling…' : 'Cancel subscription'}
                </button>
              </div>
            </div>
          ) : (
            <button className="secondary account-button" onClick={() => setStep('asking')}>
              Cancel subscription
            </button>
          ))}
      </section>
    );
  }

  const { today } = billing;
  return (
    <section className="panel settings" aria-labelledby="plan-title" {...spot}>
      <h3 id="plan-title">Plan</h3>
      <p className="plan-name">Free</p>
      <p className="muted small">
        {FREE_LIMITS.profiles} profile, jobs ranked once a day, {FREE_LIMITS.autofillsPerDay} autofills and{' '}
        {FREE_LIMITS.coverLettersPerDay} cover letters a day.
      </p>
      <p className="muted small">
        Today: {Math.min(today.autofills, FREE_LIMITS.autofillsPerDay)} of {FREE_LIMITS.autofillsPerDay} autofills,{' '}
        {Math.min(today.coverLetters, FREE_LIMITS.coverLettersPerDay)} of {FREE_LIMITS.coverLettersPerDay} cover
        letters.
      </p>
      {error && <p role="status">{error}</p>}
      {step === 'paying' ? (
        <div className="confirm-delete" role="status">
          <p>Finish paying on PayFast, in the new tab. Your plan changes here once PayFast confirms it.</p>
          <button className="secondary account-button" onClick={reload}>
            Check again
          </button>
        </div>
      ) : (
        <button className="primary" disabled={step === 'opening'} onClick={upgrade}>
          {step === 'opening' ? 'Opening PayFast…' : `Upgrade to Unlimited · R${UNLIMITED_PRICE_ZAR} a month`}
        </button>
      )}
    </section>
  );
}
