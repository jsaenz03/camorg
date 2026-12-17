'use client';

/**
 * Dashboard route-group layout.
 *
 * Collapsible sidebar (AppSidebar) + a slim top bar inside SidebarInset that
 * holds the mobile sidebar trigger, theme toggle, and account menu.
 *
 * Auth gate: redirects to /login when no session is present. Holds a minimal
 * skeleton while the session is resolving so we never flash protected UI.
 * Also mounts the idle privacy lock (Settings → App → idle timeout), kicks
 * the daily automatic backup, and
 * blocks on a must-change-passcode screen for temporary-passcode accounts
 * (precreated invitations, dev seed) until a new passcode is set.
 */

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { PanelRight } from 'lucide-react';
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar';
import { Separator } from '@/components/ui/separator';
import { Button } from '@/components/ui/button';
import { AppSidebar } from '@/components/app-sidebar';
import { TopNavHeader } from '@/components/layout/top-nav-header';
import { CompanionProvider } from '@/components/companion/companion-provider';
import { CaptureProvider, CaptureHost } from '@/components/capture/capture-provider';
import { ThemeToggle } from '@/components/theme-toggle';
import { UserMenu } from '@/components/user-menu';
import { IdleLockOverlay } from '@/components/idle-lock-overlay';
import { ConfirmShortcut } from '@/components/confirm-shortcut';
import { EscapeBack } from '@/components/escape-back';
import { LicenceBanner } from '@/components/licence/licence-banner';
import { DiskEncryptionBanner } from '@/components/dashboard/disk-encryption-banner';
import { ChangePasscodeForm } from '@/components/settings/change-passcode-form';
import { useAuth } from '@/lib/auth/auth-context';
import { authService } from '@/lib/services/auth-service';
import { backupService } from '@/lib/services/backup-service';
import { maybeAutoCheckUpdate } from '@/lib/services/update-service';
import { toast } from 'sonner';
import { Skeleton } from '@/components/ui/skeleton';

function IdleLockGate() {
  // 5 min fallback while settings load; the real value (0 = off) arrives once.
  const [timeoutMs, setTimeoutMs] = useState(300_000);

  useEffect(() => {
    let cancelled = false;
    authService
      .getSettings()
      .then((s) => {
        if (!cancelled) setTimeoutMs(s.idleLockTimeoutMs);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  return <IdleLockOverlay timeoutMs={timeoutMs} />;
}

/**
 * Automatic backup kick: with a session live, run the daily backup check
 * (off unless a passphrase is saved in the OS credential store) and re-check
 * hourly so a machine left open past midnight still gets backed up.
 */
function AutoBackupKick() {
  useEffect(() => {
    let cancelled = false;
    const run = () => {
      void backupService.maybeAutoBackup().then((status) => {
        if (cancelled) return;
        if (status === 'done') {
          toast.success('Automatic backup created', {
            description: 'Encrypted snapshot saved to the photo storage folder.',
          });
        } else if (status === 'failed') {
          toast.warning('Automatic backup failed', {
            description: 'Back up manually from Settings → Backup & restore.',
          });
        }
      });
    };
    run();
    const timer = setInterval(run, 3_600_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);
  return null;
}

/**
 * Daily signed-update check (specs/006): Windows only, at most one manifest
 * request per day per machine. An available version is offered as a toast —
 * installing always waits for the user's click.
 */
function UpdateCheckKick() {
  useEffect(() => {
    void maybeAutoCheckUpdate();
  }, []);
  return null;
}

/**
 * Blocking gate for accounts still on a temporary passcode (precreated
 * invitations, dev seed): the app chrome stays hidden until a new passcode
 * is set. An escape hatch signs out instead of trapping the wrong user.
 */
function MustChangePasscodeGate({
  onDone,
  onSignOut,
}: {
  onDone: () => Promise<void>;
  onSignOut: () => void;
}) {
  return (
    <div className="flex min-h-dvh items-center justify-center px-4 py-12">
      <div className="w-full max-w-sm space-y-4">
        <div className="space-y-1 text-center">
          <h1 className="text-lg font-semibold">Set a new passcode</h1>
          <p className="text-sm text-muted-foreground">
            You signed in with a temporary passcode. Choose a new one to
            continue using Camog.
          </p>
        </div>
        <ChangePasscodeForm onchanged={onDone} />
        <Button variant="ghost" size="sm" className="w-full" onClick={onSignOut}>
          Sign out instead
        </Button>
      </div>
    </div>
  );
}

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const { session, clinician, loading, refresh, clear } = useAuth();

  useEffect(() => {
    if (loading) return;
    if (!session) router.replace('/login');
  }, [loading, session, router]);

  // Interface scale (Settings → Profile): the root font-size drives every
  // rem-based size in the UI, so one percentage zooms the whole app. 100
  // clears the override; unmounting (sign-out) resets it so the auth pages
  // always render at the default.
  const uiScale = clinician?.preferences.uiScale ?? 100;

  useEffect(() => {
    document.documentElement.style.fontSize =
      uiScale === 100 ? '' : `${uiScale}%`;
    return () => {
      document.documentElement.style.fontSize = '';
    };
  }, [uiScale]);

  if (loading || !session) {
    return (
      <div className="flex min-h-dvh flex-col">
        <div className="h-14 border-b" />
        <div className="flex-1 space-y-4 p-8">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-4 w-72" />
          <Skeleton className="h-64 w-full" />
        </div>
      </div>
    );
  }

  if (clinician?.mustChangePasscode) {
    return (
      <MustChangePasscodeGate
        onDone={refresh}
        onSignOut={() => {
          void (async () => {
            await authService.logout();
            clear();
            router.replace('/login');
          })();
        }}
      />
    );
  }

  // Navigation layout is a per-user preference (Settings → Profile): sidebar
  // pinned left/right, or horizontal tabs along the top instead of a sidebar.
  const navLayout = clinician?.preferences.navLayout ?? 'left';

  return (
    <SidebarProvider className={navLayout === 'top' ? 'flex-col' : undefined}>
      {/* Capture above Companion: the companion toast opens capture; the
          dialog itself renders via CaptureHost inside CompanionProvider
          (its phone panel reads that context). */}
      <CaptureProvider>
        <CompanionProvider>
          {navLayout === 'top' ? null : <AppSidebar side={navLayout} />}
          {/* Horizontal containment lives on the inset, not the flex parent:
              Chromium collapses empty fixed-width flex items (the sidebar
              gap) when the flex container itself clips. With the inset
              clipping, nothing overflows the document sideways and the fixed
              sidebar can never be overlaid by horizontally-scrolled chrome.
              min-w-0 is load-bearing: with overflow-x: clip alone the
              automatic flex minimum stays content-based (measured at the
              900px window floor), so a wide child pushed the whole inset
              97px out of the window — silently clipped by the html rule.
              With min-w-0 the inset shrinks to the space it actually has,
              and main below becomes the horizontal fallback: content that
              cannot wrap or shrink (data-driven widths, zoomed UI) scrolls
              sideways inside main instead of leaving the window. The
              scrollbar is invisible (globals.css hides them all), vertical
              scrolling stays on the document (main's height is unconstrained,
              so it never overflows vertically), and the sticky top bar and
              banners sit above main in the inset, so they never slide. */}
          <SidebarInset className="min-w-0 overflow-x-clip">
            {/* Banner wrappers are display:contents on screen (invisible to
                the flex column) and print-hidden on paper. */}
            <div className="contents print-hidden">
              <LicenceBanner />
            </div>
            <div className="contents print-hidden">
              <DiskEncryptionBanner />
            </div>
            {navLayout === 'top' ? (
              <TopNavHeader />
            ) : (
              /* The collapse/expand trigger sits on the edge the sidebar is
                 docked to — spatially next to the panel it controls — with a
                 glyph pointing at that panel. */
              <header className="print-hidden sticky top-0 z-30 flex h-14 items-center gap-2 border-b bg-background/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/75">
                {navLayout === 'left' && (
                  <>
                    <SidebarTrigger />
                    <Separator orientation="vertical" className="mr-1 h-5" />
                  </>
                )}
                <div className="ml-auto flex items-center gap-1">
                  <ThemeToggle />
                  <UserMenu />
                </div>
                {navLayout === 'right' && (
                  <>
                    <Separator orientation="vertical" className="ml-1 h-5" />
                    <SidebarTrigger icon={PanelRight} />
                  </>
                )}
              </header>
            )}
            {/* A div, not a <main>: SidebarInset already renders the page's
                one main landmark, and this element carries the horizontal
                fallback scroller (tests hook [data-slot="page-scroll"]). */}
            <div data-slot="page-scroll" className="min-w-0 flex-1 overflow-x-auto">
              {children}
            </div>
          </SidebarInset>
          <CaptureHost />
        </CompanionProvider>
      </CaptureProvider>
      <AutoBackupKick />
      <UpdateCheckKick />
      <IdleLockGate />
      <ConfirmShortcut />
      <EscapeBack />
    </SidebarProvider>
  );
}
