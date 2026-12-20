import { useCallback, useEffect, useState } from 'react';
import { SnowfallOverlay } from './components/SnowfallOverlay';
import { UsherCheckInPage } from './pages/UsherCheckInPage';
import { WorkspacePage } from './pages/WorkspacePage';

const SNOW_STORAGE_KEY = 'shaadi-snowfall-enabled';

function loadInitialSnowEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(SNOW_STORAGE_KEY);
    if (raw === '0' || raw === 'false') return false;
  } catch {
    // ignore storage errors
  }
  return true;
}

export function navigateTo(to: string): void {
  if (typeof window === 'undefined') return;
  if (window.location.pathname === to) return;
  window.history.pushState({}, '', to);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

function parseRoute(pathname: string): { kind: 'workspace' } | { kind: 'check-in'; eventId?: string } {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  if (normalized === '/check-in') {
    return { kind: 'check-in' };
  }
  if (normalized.startsWith('/check-in/')) {
    const rawId = normalized.slice('/check-in/'.length);
    return {
      kind: 'check-in',
      eventId: rawId ? decodeURIComponent(rawId) : undefined,
    };
  }
  return { kind: 'workspace' };
}

export default function App() {
  const [pathname, setPathname] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.pathname : '/',
  );
  const [snowEnabled, setSnowEnabled] = useState<boolean>(loadInitialSnowEnabled);

  useEffect(() => {
    const handlePopState = () => {
      setPathname(window.location.pathname);
    };
    const handleStorage = (ev: StorageEvent) => {
      if (ev.key !== SNOW_STORAGE_KEY) return;
      setSnowEnabled(loadInitialSnowEnabled());
    };
    window.addEventListener('popstate', handlePopState);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const handleToggleSnow = useCallback(() => {
    setSnowEnabled((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SNOW_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const handleNavigate = useCallback((to: string) => {
    navigateTo(to);
  }, []);

  const route = parseRoute(pathname);

  return (
    <>
      <SnowfallOverlay enabled={snowEnabled} />
      {route.kind === 'check-in' ? (
        <UsherCheckInPage eventId={route.eventId} onNavigate={handleNavigate} />
      ) : (
        <WorkspacePage
          onNavigate={handleNavigate}
          snowEnabled={snowEnabled}
          onToggleSnow={handleToggleSnow}
        />
      )}
    </>
  );
}
