'use client';

/**
 * Settings page.
 *
 * Always shows: passcode change.
 * Admin-only: tabs for Users, Invitations, App settings.
 * Uses shadcn Tabs and Switch (replaces the prior hand-rolled tab bar and
 * native checkboxes).
 */

import { useAuth } from '@/lib/auth/auth-context';
import { authService } from '@/lib/services/auth-service';
import { toast } from 'sonner';
import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';

import type { Clinician } from '@/types/clinician';
import { UI_SCALE_MAX, UI_SCALE_MIN, UI_SCALE_STEP } from '@/types/clinician';
import type { BodyPart } from '@/types/body-part';
import { BodyPartLabels, BODY_PARTS as BodyPartValues } from '@/types/body-part';

import { ChangePasscodeForm } from '@/components/settings/change-passcode-form';
import { UsersPanel } from '@/components/settings/users-panel';
import { InvitationsPanel } from '@/components/settings/invitations-panel';
import { AppSettingsPanel } from '@/components/settings/app-settings-panel';
import { PatientAccessPanel } from '@/components/settings/patient-access-panel';
import { StoragePanel } from '@/components/settings/storage-panel';
import { BackupPanel } from '@/components/settings/backup-panel';
import { AuditLogPanel } from '@/components/settings/audit-log-panel';
import { LicencePanel } from '@/components/settings/licence-panel';
import { DiagnosticsPanel } from '@/components/settings/diagnostics-panel';
import { UpdatesCard } from '@/components/settings/updates-card';
import { NoteTemplatesPanel } from '@/components/settings/note-templates-panel';
import { DiagnosisTemplatesPanel } from '@/components/settings/diagnosis-templates-panel';
import { PageHeader } from '@/components/page-header';

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';

/** Personal auto-logout choices; `__org__` falls back to the admin's org-wide setting. */
const AUTO_LOGOUT_OPTIONS = [
  { value: '__org__', label: 'Use organisation default' },
  { value: String(15 * 60_000), label: '15 minutes' },
  { value: String(30 * 60_000), label: '30 minutes' },
  { value: String(60 * 60_000), label: '1 hour' },
  { value: String(4 * 60 * 60_000), label: '4 hours' },
  { value: String(8 * 60 * 60_000), label: '8 hours' },
  { value: String(24 * 60 * 60_000), label: '1 day' },
  { value: String(7 * 24 * 60 * 60_000), label: '1 week' },
  { value: '0', label: 'Never' },
];

function formatDuration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} minutes`;
  const hours = minutes / 60;
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  const days = hours / 24;
  return `${days} ${days === 1 ? 'day' : 'days'}`;
}

export default function SettingsPage() {
  // useSearchParams needs a Suspense boundary for the static prerender.
  return (
    <Suspense fallback={null}>
      <SettingsContent />
    </Suspense>
  );
}

function SettingsContent() {
  const { clinician, refresh } = useAuth();
  // Deep link: /settings?tab=audit opens straight onto the Audit tab (the
  // dashboard "Full history" link). Controlled tab state so the tab follows
  // the param whenever it resolves — a hash read at mount was racy under
  // client-side navigation and left the page on Profile.
  const searchParams = useSearchParams();
  const [tab, setTab] = useState('profile');
  const isAdmin = clinician?.role === 'admin';

  useEffect(() => {
    if (isAdmin && searchParams.get('tab') === 'audit') setTab('audit');
  }, [isAdmin, searchParams]);

  if (!clinician) {
    return (
      <div className="container mx-auto max-w-3xl px-4 py-8 md:px-6 md:py-10">
        <Skeleton className="h-8 w-48" />
      </div>
    );
  }

  return (
    <div className="container mx-auto max-w-3xl px-4 py-8 md:px-6 md:py-10">
      <PageHeader
        title="Settings"
        description="Manage your profile and application preferences."
        actions={<Badge variant="secondary">{clinician.role}</Badge>}
      />

      <Tabs value={tab} onValueChange={setTab}>
        {/* Ten admin tabs: wrap to a second row on the 900px window floor
            instead of forcing the whole page 97px wider than the inset
            (the nowrap strip's min-content clipped every tab's right edge). */}
        <TabsList className="w-full flex-wrap">
          <TabsTrigger value="profile">Profile</TabsTrigger>
          <TabsTrigger value="templates">Templates</TabsTrigger>
          {isAdmin && <TabsTrigger value="users">Users</TabsTrigger>}
          {isAdmin && <TabsTrigger value="access">Access</TabsTrigger>}
          {isAdmin && <TabsTrigger value="invitations">Invitations</TabsTrigger>}
          {isAdmin && <TabsTrigger value="storage">Storage</TabsTrigger>}
          {isAdmin && <TabsTrigger value="audit">Audit</TabsTrigger>}
          {isAdmin && <TabsTrigger value="licence">Licence</TabsTrigger>}
          {isAdmin && <TabsTrigger value="app">App</TabsTrigger>}
          <TabsTrigger value="diagnostics">Diagnostics</TabsTrigger>
        </TabsList>

        <TabsContent value="profile" className="mt-6 space-y-4">
          <ProfileCard clinician={clinician} onchanged={refresh} />
          <ChangePasscodeForm onchanged={refresh} />
        </TabsContent>

        <TabsContent value="templates" className="mt-6">
          {/* Templates has its own two sections — note quick-text and the
              diagnosis vocabulary the photo detail's Presets picker offers. */}
          <Tabs defaultValue="notes">
            <TabsList>
              <TabsTrigger value="notes">Note templates</TabsTrigger>
              <TabsTrigger value="diagnoses">Diagnosis templates</TabsTrigger>
            </TabsList>
            <TabsContent value="notes" className="mt-4">
              <NoteTemplatesPanel />
            </TabsContent>
            <TabsContent value="diagnoses" className="mt-4">
              <DiagnosisTemplatesPanel />
            </TabsContent>
          </Tabs>
        </TabsContent>

        {isAdmin && (
          <TabsContent value="users" className="mt-6">
            <UsersPanel currentUserId={clinician.id} />
          </TabsContent>
        )}
        {isAdmin && (
          <TabsContent value="access" className="mt-6">
            <PatientAccessPanel />
          </TabsContent>
        )}
        {isAdmin && (
          <TabsContent value="invitations" className="mt-6">
            <InvitationsPanel />
          </TabsContent>
        )}
        {isAdmin && (
          <TabsContent value="storage" className="mt-6 space-y-4">
            <StoragePanel />
            <BackupPanel />
          </TabsContent>
        )}
        {isAdmin && (
          <TabsContent value="audit" className="mt-6">
            <AuditLogPanel />
          </TabsContent>
        )}
        {isAdmin && (
          <TabsContent value="licence" className="mt-6">
            <LicencePanel />
          </TabsContent>
        )}
        {isAdmin && (
          <TabsContent value="app" className="mt-6">
            <AppSettingsPanel />
          </TabsContent>
        )}
        <TabsContent value="diagnostics" className="mt-6 space-y-4">
          <UpdatesCard />
          <DiagnosticsPanel />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function ProfileCard({
  clinician,
  onchanged,
}: {
  clinician: Clinician;
  onchanged: () => void;
}) {
  // Org-wide default, shown so "Use organisation default" isn't a mystery box.
  const [orgDefault, setOrgDefault] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    authService
      .getSettings()
      .then((s) => {
        if (!cancelled) setOrgDefault(s.sessionTimeoutMs);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  async function updatePrefs(
    patch: Partial<Clinician['preferences']>,
  ): Promise<boolean> {
    try {
      await authService.updatePreferences(patch);
      await onchanged();
      toast.success('Preference saved');
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Save failed');
      return false;
    }
  }

  async function updateAutoLogout(value: string) {
    const ms = value === '__org__' ? null : Number(value);
    try {
      await authService.updatePreferences({ autoLogoutTimeoutMs: ms });
      // Re-derive the live session's expiry so the new timeout applies now,
      // not just at the next sign-in.
      await authService.refreshSession();
      await onchanged();
      toast.success('Auto sign-out updated');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Save failed');
    }
  }

  // Interface scale: dragging updates the readout locally; the preference
  // (and the live UI, via the dashboard layout) commits on release so one
  // drag is one save instead of one per tick. A failed save snaps the
  // readout back to the persisted value.
  const [scaleDraft, setScaleDraft] = useState(clinician.preferences.uiScale);
  useEffect(() => {
    setScaleDraft(clinician.preferences.uiScale);
  }, [clinician.preferences.uiScale]);

  async function commitScale() {
    if (scaleDraft === clinician.preferences.uiScale) return;
    const saved = await updatePrefs({ uiScale: scaleDraft });
    if (!saved) setScaleDraft(clinician.preferences.uiScale);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Profile</CardTitle>
        <CardDescription>{clinician.username}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <label className="text-sm font-medium">Navigation layout</label>
          <Select
            value={clinician.preferences.navLayout ?? 'left'}
            onValueChange={(v) =>
              updatePrefs({ navLayout: v as Clinician['preferences']['navLayout'] })
            }
          >
            <SelectTrigger className="w-full">
              <SelectValue placeholder="Sidebar on the left" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="left">Sidebar on the left</SelectItem>
              <SelectItem value="right">Sidebar on the right</SelectItem>
              <SelectItem value="top">Tabs at the top</SelectItem>
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            Where the main navigation lives. &ldquo;Tabs at the top&rdquo;
            replaces the sidebar with tabs along the header.
          </p>
        </div>

        <div className="space-y-2">
          <div className="flex items-baseline justify-between">
            <label htmlFor="ui-scale" className="text-sm font-medium">
              Interface scale
            </label>
            <span className="text-sm tabular-nums text-muted-foreground">
              {scaleDraft === 100 ? 'Default' : `${scaleDraft}%`}
            </span>
          </div>
          <input
            id="ui-scale"
            type="range"
            min={UI_SCALE_MIN}
            max={UI_SCALE_MAX}
            step={UI_SCALE_STEP}
            value={scaleDraft}
            onChange={(e) => setScaleDraft(Number(e.target.value))}
            onPointerUp={commitScale}
            onKeyUp={commitScale}
            onBlur={commitScale}
            className="w-full accent-primary"
            aria-valuetext={
              scaleDraft === 100 ? 'Default, 100%' : `${scaleDraft}%`
            }
            aria-describedby="ui-scale-help"
          />
          <p id="ui-scale-help" className="text-xs text-muted-foreground">
            Makes everything in the app larger or smaller. 100% is the default
            — try a lower scale if the interface feels too big for your
            screen.
          </p>
        </div>

        <div className="space-y-2">
          <label className="text-sm font-medium">Default body part</label>
          <Select
            value={clinician.preferences.defaultBodyPart ?? '__none__'}
            onValueChange={(v) =>
              updatePrefs({
                defaultBodyPart: v === '__none__' ? null : (v as BodyPart),
              })
            }
          >
            <SelectTrigger className="w-full">
              <SelectValue placeholder="No default" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">No default</SelectItem>
              {BodyPartValues.map((bp) => (
                <SelectItem key={bp} value={bp}>
                  {BodyPartLabels[bp]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-2">
          <label className="text-sm font-medium">Sign me out automatically after</label>
          <Select
            value={
              clinician.preferences.autoLogoutTimeoutMs === null
                ? '__org__'
                : String(clinician.preferences.autoLogoutTimeoutMs)
            }
            onValueChange={updateAutoLogout}
          >
            <SelectTrigger className="w-full">
              <SelectValue placeholder="Use organisation default" />
            </SelectTrigger>
            <SelectContent>
              {AUTO_LOGOUT_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            Applies while you&rsquo;re away — active use keeps you signed in. Tick
            &ldquo;Keep me signed in&rdquo; at sign-in to stay signed in after
            closing the app.
            {orgDefault !== null && (
              <> Organisation default: {formatDuration(orgDefault)}.</>
            )}
          </p>
        </div>

        <PreferenceRow
          title="Show deleted photos"
          description="Display soft-deleted records in timelines."
          checked={clinician.preferences.showDeletedPhotos}
          onCheckedChange={(v) => updatePrefs({ showDeletedPhotos: v })}
        />

        <PreferenceRow
          title="Auto-compress photos"
          description="On: downscale captures to a 1920px JPEG before saving. Off: store full-quality originals (larger files)."
          checked={clinician.preferences.autoCompressPhotos}
          onCheckedChange={(v) => updatePrefs({ autoCompressPhotos: v })}
        />
      </CardContent>
    </Card>
  );
}

function PreferenceRow({
  title,
  description,
  checked,
  onCheckedChange,
}: {
  title: string;
  description: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between rounded-md border p-3">
      <div className="pr-4">
        <p className="text-sm font-medium">{title}</p>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <Switch checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  );
}
