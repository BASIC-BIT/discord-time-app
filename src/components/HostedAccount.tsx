import { useEffect, useRef, useState } from 'react';
import { DEVELOPER_SETTINGS } from '../lib/developerSettings';
import { listen } from '@tauri-apps/api/event';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { cancelHostedSignIn, getHostedAuthStatus, hostedConfigured, openHostedSignInBrowser, restoreHostedSignInWindow, signOutHostedAuth, startHostedSignIn, type HostedAuthStatus } from '../lib/hosted-auth';

interface HostedAccountProps {
  compact?: boolean;
  dismissWhenIdle?: boolean;
  onSignedIn?: () => void;
  onDismiss?: () => void;
}

function useHostedAccount({ onSignedIn, onDismiss, dismissWhenIdle }: HostedAccountProps) {
  const [status, setStatus] = useState<HostedAuthStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [codeCopied, setCodeCopied] = useState(false);
  const onSignedInRef = useRef(onSignedIn);
  onSignedInRef.current = onSignedIn;
  const phaseRef = useRef<string | null>(null);
  const operationRef = useRef(0);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const next = await getHostedAuthStatus();
        if (!active) return;
        setStatus(next);
        if (next.phase === 'signed_in' && phaseRef.current !== null && phaseRef.current !== 'signed_in') onSignedInRef.current?.();
        phaseRef.current = next.phase;
      } catch { if (active) setError('Could not load your account. Please try again.'); }
    };
    void refresh();
    const unlisten = listen('hosted-auth-changed', () => { void refresh(); });
    return () => {
      active = false; operationRef.current += 1;
      void unlisten.then(stop => stop());
      if (phaseRef.current !== 'pending') void restoreHostedSignInWindow().catch(() => console.warn('Could not restore the sign-in window.'));
    };
  }, []);

  const start = async () => {
    const operation = ++operationRef.current;
    setBusy(true); setError(null);
    try {
      const next = await startHostedSignIn();
      if (operation !== operationRef.current) return;
      setStatus(next);
      phaseRef.current = next.phase;
      if (next.phase === 'pending') {
        try { await openHostedSignInBrowser(next); }
        catch { setError('Could not open your browser. Use Open browser below, or visit the address and enter your code.'); }
      }
    } catch (error) { if (operation === operationRef.current) setError(typeof error === 'string' ? error : 'Could not start sign-in. Please try again.'); }
    finally { if (operation === operationRef.current) setBusy(false); }
  };

  const cancel = async () => {
    operationRef.current += 1; setBusy(false); setError(null);
    try { setStatus(await cancelHostedSignIn()); }
    catch { setError('Could not cancel sign-in. Please try again.'); }
  };

  useEffect(() => { setCodeCopied(false); }, [status?.userCode]);

  useEffect(() => {
    if (dismissWhenIdle && !busy && status?.phase === 'signed_out') onDismiss?.();
  }, [dismissWhenIdle, busy, status?.phase, onDismiss]);

  const signOut = async () => {
  setBusy(true); setError(null);
  try { setStatus(await signOutHostedAuth()); phaseRef.current = 'signed_out'; }
  catch { setError('Could not sign out. Please try again.'); }
  finally { setBusy(false); }
  };

  const openBrowser = (pending: HostedAuthStatus) => {
    void openHostedSignInBrowser(pending).catch(() => {
      setError('Could not open your browser. Use the address under “Browser didn’t open?” and enter your code.');
    });
  };

  const copyCode = (code: string) => {
    void writeText(code).then(() => setCodeCopied(true)).catch(() => setError('Could not copy the code.'));
  };

  return { status, busy, error, codeCopied, start, cancel, signOut, openBrowser, copyCode };
}

type AccountState = ReturnType<typeof useHostedAccount>;

function AccountSummary({ signedIn, pending, busy }: { signedIn: boolean; pending: boolean; busy: boolean }) {
  return (
    <div className="account-summary">
      <span className={`account-indicator ${signedIn ? 'connected' : ''}`} aria-hidden="true">{pending || busy ? <span className="account-spinner" /> : signedIn ? '✓' : '↗'}</span>
      <div>
        <div className="account-title">{signedIn ? 'You’re connected' : pending ? 'Finish in your browser' : 'Sign in for smart parsing'}</div>
        <p className="account-description">{signedIn ? 'You’ll stay signed in on this device.' : pending ? 'Approve HammerOverlay there. We’ll continue here automatically.' : 'Use your browser to sign in.'}</p>
        {!pending && <p className="account-description">Smart fallback can send the time expression to our cloud parser and OpenAI if basic parsing fails during warmup or the hosted model’s result fails the app’s built-in time checks.</p>}
      </div>
    </div>
  );
}

function AccountActions({ account, compact, onDismiss }: {
  account: AccountState;
  compact: boolean;
  onDismiss?: () => void;
}) {
  const { status, busy, start, cancel, signOut, openBrowser } = account;
  const pending = status?.phase === 'pending';
  const signedIn = status?.phase === 'signed_in';
  return (
    <div className="account-actions">
      {signedIn ? (
        <button type="button" className="secondary-button account-button" disabled={busy} onClick={signOut}>Sign out</button>
      ) : pending ? (
        <>
          <button type="button" className="secondary-button account-button account-button-primary" onClick={() => openBrowser(status)}>
            Open browser<span aria-hidden="true">↗</span>
          </button>
          <button type="button" className="account-link" onClick={() => { void cancel(); }}>Cancel</button>
        </>
      ) : (
        <button type="button" className="secondary-button account-button account-button-primary" disabled={busy || status?.configured === false} onClick={() => { void start(); }}>
          {busy ? 'Opening sign-in…' : 'Sign in with browser'}<span aria-hidden="true">↗</span>
        </button>
      )}
      {busy && !pending && <button type="button" className="account-link" onClick={() => { void cancel(); }}>Cancel</button>}
      {compact && onDismiss && status?.phase === 'signed_out' && !busy && <button type="button" className="account-link" onClick={onDismiss}>Not now</button>}
    </div>
  );
}

function PendingAuthorization({ account }: { account: AccountState }) {
  const { status, codeCopied, copyCode } = account;
  if (status?.phase !== 'pending') return null;
  const code = status.userCode;
  return (
    <>
      {code && <div className="account-device">
        <span className="account-device-label">Check that your browser shows this code</span>
        <div className="account-code-row">
          <code>{code}</code>
          <button type="button" className="account-copy" onClick={() => copyCode(code)}>{codeCopied ? 'Copied' : 'Copy code'}</button>
        </div>
      </div>}
      <p className="account-waiting" role="status">Waiting for browser approval<span className="account-waiting-dots" aria-hidden="true">…</span></p>
    </>
  );
}

function AccountDetails({ account }: { account: AccountState }) {
  const { status, error } = account;
  const pending = status?.phase === 'pending';
  const signedIn = status?.phase === 'signed_in';
  return (
    <>
      {pending && status.verificationUri && <details className="account-recovery" open={Boolean(error)}>
        <summary>Browser didn’t open?</summary>
        <p>Open this address in your browser and enter the code above.</p>
        <span className="account-address">{status.verificationUri}</span>
      </details>}
      {!signedIn && !pending && <p className="account-footnote">Local parsing works without an account.</p>}
      {status?.configured === false && <p className="account-error">Browser sign-in is not configured in this build.</p>}
    </>
  );
}

export function HostedAccount({ compact = false, dismissWhenIdle = false, onSignedIn, onDismiss }: HostedAccountProps) {
  const account = useHostedAccount({ dismissWhenIdle, onSignedIn, onDismiss });
  const { status, busy, error } = account;
  const pending = status?.phase === 'pending';
  const signedIn = status?.phase === 'signed_in';
  // Release builds do not offer sign-in, but someone already signed in can still see it and sign out.
  if (!hostedConfigured || !(DEVELOPER_SETTINGS || signedIn)) return null;
  const message = error ?? status?.error;
  return <section className={compact ? 'account-panel account-panel-compact' : 'setting-group account-panel'} aria-label="Account">
    {!compact && <h3>Account</h3>}
    <div className="account-card">
      <AccountSummary pending={pending} signedIn={signedIn} busy={busy} />
      <PendingAuthorization account={account} />
      {message && <p className="account-error" role="alert">{message}</p>}
      <AccountActions account={account} compact={compact} onDismiss={onDismiss} />
      <AccountDetails account={account} />
    </div>
  </section>;
}
