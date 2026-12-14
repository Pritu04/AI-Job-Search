import React, { useEffect, useState } from 'react';
import {
  Bell,
  Bookmark,
  Briefcase,
  ClipboardCheck,
  Database,
  FileText,
  LayoutDashboard,
  LogOut,
  Mail,
  Menu,
  MessageSquare,
  Settings,
  Shield,
  Sparkles,
  Target,
  User,
  Users,
  X,
} from 'lucide-react';
import { apiFetch, setAccessToken } from './lib/api';
import type { AuthUser } from './shared/types';
import { AdminDashboardView } from './components/AdminDashboardView';
import { CandidateDashboardView } from './components/CandidateDashboardView';
import { GuestLanding } from './components/GuestLanding';
import { JobsAndMatchView } from './components/JobsAndMatchView';
import { ResumeManagerView } from './components/ResumeManagerView';
import { ResumeStudioAndCoverLetterView } from './components/ResumeStudioAndCoverLetterView';
import { TrackerAndInterviewView } from './components/TrackerAndInterviewView';

const CANDIDATE_NAV = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'profile', label: 'My Profile', icon: User },
  { id: 'resume', label: 'My Resume', icon: FileText },
  { id: 'jobs', label: 'Find Jobs', icon: Briefcase },
  { id: 'matches', label: 'AI Job Matches', icon: Target },
  { id: 'studio', label: 'AI Resume Studio', icon: Sparkles },
  { id: 'cover-letter', label: 'Cover Letter Generator', icon: Mail },
  { id: 'saved', label: 'Saved Jobs', icon: Bookmark },
  { id: 'tracker', label: 'Application Tracker', icon: ClipboardCheck },
  { id: 'interviews', label: 'Interview Preparation', icon: MessageSquare },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'settings', label: 'Settings', icon: Settings },
] as const;

const ADMIN_NAV = [
  { id: 'admin-overview', label: 'Admin Overview', icon: Shield },
  { id: 'admin-sources', label: 'Job Sources & Sync', icon: Database },
  { id: 'admin-jobs', label: 'Job Listings', icon: Briefcase },
  { id: 'admin-users', label: 'Users & Roles', icon: Users },
  { id: 'admin-audit', label: 'AI Usage & Settings', icon: Settings },
] as const;

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [bootstrapping, setBootstrapping] = useState(true);
  const [activeView, setActiveView] = useState<string>('dashboard');
  const [preselectedJobId, setPreselectedJobId] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const notify = (type: 'success' | 'error', message: string) => {
    setToast({ type, message });
    setTimeout(() => {
      setToast((prev) => (prev?.message === message ? null : prev));
    }, 4500);
  };

  useEffect(() => {
    fetch('/api/auth/refresh', { method: 'POST', credentials: 'include' })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as { accessToken?: string; user?: AuthUser };
      })
      .then((data) => {
        if (data?.accessToken && data.user) {
          setAccessToken(data.accessToken);
          setUser(data.user);
          setActiveView(data.user.role === 'SUPER_ADMIN' ? 'admin-overview' : 'dashboard');
        }
      })
      .catch(() => {})
      .finally(() => setBootstrapping(false));
  }, []);

  const handleAuthenticated = (loggedInUser: AuthUser) => {
    setUser(loggedInUser);
    setActiveView(loggedInUser.role === 'SUPER_ADMIN' ? 'admin-overview' : 'dashboard');
    notify('success', `Welcome back, ${loggedInUser.fullName}`);
  };

  const handleLogout = async () => {
    await apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setAccessToken(null);
    setUser(null);
  };

  if (bootstrapping) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-600">
        Loading AI JobSearch India...
      </div>
    );
  }

  if (!user) {
    return (
      <>
        <GuestLanding onAuthenticated={handleAuthenticated} onNotify={notify} />
        {toast && (
          <div
            className={`fixed right-5 bottom-5 z-50 rounded-lg border px-4 py-3 text-sm font-medium shadow-lg ${
              toast.type === 'success'
                ? 'border-emerald-200 bg-white text-emerald-800'
                : 'border-red-200 bg-white text-red-700'
            }`}
          >
            {toast.message}
          </div>
        )}
      </>
    );
  }

  const navItems = user.role === 'SUPER_ADMIN' ? ADMIN_NAV : CANDIDATE_NAV;
  const activeNavLabel =
    [...CANDIDATE_NAV, ...ADMIN_NAV].find((i) => i.id === activeView)?.label ?? 'Workspace';

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-white lg:flex">
        <div className="border-b border-slate-200 px-5 py-4">
          <span className="font-display text-base font-bold tracking-tight text-slate-900">
            AI JobSearch India
          </span>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveView(item.id)}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-indigo-50 text-indigo-700'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 p-4">
          <div className="flex items-center gap-3">
            <img
              src="/src/assets/images/avatar_candidate_default_1797228502466.jpg"
              alt={user.fullName}
              referrerPolicy="no-referrer"
              className="h-9 w-9 rounded-full object-cover border border-slate-200"
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold text-slate-900">{user.fullName}</p>
              <p className="truncate text-xs text-slate-500">
                {user.role === 'SUPER_ADMIN' ? 'Super Admin' : 'Candidate'}
              </p>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
              title="Sign Out"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-950/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 flex w-72 flex-col bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <span className="font-display text-base font-bold text-slate-900">
                AI JobSearch India
              </span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="rounded-lg p-1 text-slate-500"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeView === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveView(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium ${
                      active ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="border-t border-slate-200 p-4">
              <button
                type="button"
                onClick={handleLogout}
                className="flex w-full items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700"
              >
                <LogOut className="h-4 w-4" />
                Sign Out
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex items-center justify-between border-b border-slate-200 bg-white px-5 py-3.5">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-lg border border-slate-200 p-1.5 text-slate-700 lg:hidden"
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="text-sm font-medium text-slate-600">
              <span>{user.role === 'SUPER_ADMIN' ? 'Admin' : 'Candidate'}</span>
              <span className="mx-2 text-slate-400">/</span>
              <span className="font-semibold text-slate-900">{activeNavLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {user.role === 'CANDIDATE' && (
              <button
                type="button"
                onClick={() => setActiveView('jobs')}
                className="rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Explore India Jobs
              </button>
            )}
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 p-5 sm:p-8">
          {(activeView === 'dashboard' || activeView === 'profile' || activeView === 'settings') && (
            <CandidateDashboardView
              mode={activeView}
              user={user}
              onNavigate={setActiveView}
              onNotify={notify}
              onAccountDeleted={() => {
                setAccessToken(null);
                setUser(null);
              }}
            />
          )}

          {activeView === 'resume' && (
            <ResumeManagerView
              onNavigateToJobs={() => setActiveView('jobs')}
              onNotify={notify}
            />
          )}

          {(activeView === 'jobs' || activeView === 'matches' || activeView === 'saved') && (
            <JobsAndMatchView
              mode={activeView}
              onOpenStudioForJob={(jobId) => {
                setPreselectedJobId(jobId);
                setActiveView('studio');
              }}
              onOpenInterviewForJob={(jobId) => {
                setPreselectedJobId(jobId);
                setActiveView('interviews');
              }}
              onNotify={notify}
            />
          )}

          {(activeView === 'studio' || activeView === 'cover-letter') && (
            <ResumeStudioAndCoverLetterView
              mode={activeView}
              preselectedJobId={preselectedJobId}
              onNotify={notify}
            />
          )}

          {(activeView === 'tracker' ||
            activeView === 'interviews' ||
            activeView === 'notifications') && (
            <TrackerAndInterviewView
              mode={activeView}
              preselectedJobId={preselectedJobId}
              onNavigate={setActiveView}
              onNotify={notify}
            />
          )}

          {user.role === 'SUPER_ADMIN' && activeView.startsWith('admin-') && (
            <AdminDashboardView
              tab={activeView as 'admin-overview' | 'admin-sources' | 'admin-jobs' | 'admin-users' | 'admin-audit'}
              onNotify={notify}
            />
          )}
        </main>
      </div>

      {toast && (
        <div
          className={`fixed right-5 bottom-5 z-50 rounded-lg border px-4 py-3 text-sm font-medium shadow-lg ${
            toast.type === 'success'
              ? 'border-emerald-200 bg-white text-emerald-800'
              : 'border-red-200 bg-white text-red-700'
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}
