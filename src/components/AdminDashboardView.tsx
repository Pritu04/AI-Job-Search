import React, { useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Play, Plus, RefreshCw } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { JobRecord, JobSourceRecord } from '../shared/types';

interface AdminDashboardViewProps {
  tab: 'admin-overview' | 'admin-sources' | 'admin-jobs' | 'admin-users' | 'admin-audit';
  onNotify: (type: 'success' | 'error', msg: string) => void;
}

interface AdminAnalytics {
  kpis: {
    totalUsers: number;
    activeCandidates: number;
    totalJobs: number;
    activeJobs: number;
    expiredJobs: number;
    aiTotalCalls: number;
    aiTotalCostUsd: number;
    aiFailedCalls: number;
  };
  jobsBySource: Array<{ name: string; count: number }>;
  jobsByState: Array<{ state: string; count: number }>;
  jobsByCategory: Array<{ category: string; count: number }>;
  recentRuns: Array<{
    id: string;
    source_name: string;
    status: string;
    jobs_fetched: number;
    jobs_inserted: number;
    jobs_duplicates: number;
    error_message: string | null;
    started_at: string;
  }>;
  aiLogs: Array<{
    id: string;
    provider: string;
    model: string;
    operation: string;
    prompt_tokens: number;
    completion_tokens: number;
    estimated_cost_usd: number;
    status: string;
    error_message: string | null;
    created_at: string;
  }>;
  auditLogs: Array<{
    id: string;
    action: string;
    entity_type: string;
    created_at: string;
  }>;
}

export const AdminDashboardView: React.FC<AdminDashboardViewProps> = ({ tab, onNotify }) => {
  const [analytics, setAnalytics] = useState<AdminAnalytics | null>(null);
  const [sources, setSources] = useState<JobSourceRecord[]>([]);
  const [users, setUsers] = useState<
    Array<{ id: string; email: string; fullName: string; role: string; isActive: boolean; createdAt: string }>
  >([]);
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);

  const [newSourceName, setNewSourceName] = useState('');
  const [newSourceUrl, setNewSourceUrl] = useState('');
  const [runningAll, setRunningAll] = useState(false);

  const [broadcastTitle, setBroadcastTitle] = useState('');
  const [broadcastMsg, setBroadcastMsg] = useState('');

  const loadTabData = async () => {
    setLoading(true);
    try {
      if (tab === 'admin-overview' || tab === 'admin-audit') {
        const [aRes, sRes] = await Promise.all([
          apiFetch<AdminAnalytics>('/api/admin/analytics'),
          apiFetch<{ settings: Record<string, string> }>('/api/admin/settings'),
        ]);
        setAnalytics(aRes);
        setSettings(sRes.settings);
      } else if (tab === 'admin-sources') {
        const [srcRes, aRes] = await Promise.all([
          apiFetch<{ sources: JobSourceRecord[] }>('/api/admin/sources'),
          apiFetch<AdminAnalytics>('/api/admin/analytics'),
        ]);
        setSources(srcRes.sources);
        setAnalytics(aRes);
      } else if (tab === 'admin-users') {
        const uRes = await apiFetch<{
          users: Array<{
            id: string;
            email: string;
            fullName: string;
            role: string;
            isActive: boolean;
            createdAt: string;
          }>;
        }>('/api/admin/users');
        setUsers(uRes.users);
      } else if (tab === 'admin-jobs') {
        const jRes = await apiFetch<{ jobs: JobRecord[] }>('/api/jobs');
        setJobs(jRes.jobs);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to load admin data');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadTabData();
  }, [tab]);

  const handleRunAllSources = async () => {
    setRunningAll(true);
    try {
      await apiFetch('/api/admin/sources/run-all', { method: 'POST' });
      onNotify('success', 'All enabled job collectors finished running');
      await loadTabData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Collection failed');
    } finally {
      setRunningAll(false);
    }
  };

  const handleToggleSource = async (id: string, isEnabled: boolean) => {
    await apiFetch(`/api/admin/sources/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isEnabled }),
    });
    setSources((prev) => prev.map((s) => (s.id === id ? { ...s, isEnabled } : s)));
  };

  const handleRunSingleSource = async (id: string) => {
    try {
      const res = await apiFetch<{ result: { inserted: number; status: string; errorMessage?: string } }>(
        `/api/admin/sources/${id}/run`,
        { method: 'POST' },
      );
      if (res.result.status === 'SUCCESS') {
        onNotify('success', `Collected ${res.result.inserted} new jobs`);
      } else {
        onNotify('error', res.result.errorMessage || `Status: ${res.result.status}`);
      }
      await loadTabData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Run failed');
    }
  };

  const handleAddSource = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/admin/sources', {
        method: 'POST',
        body: JSON.stringify({ name: newSourceName, baseUrl: newSourceUrl }),
      });
      setNewSourceName('');
      setNewSourceUrl('');
      onNotify('success', 'Authorized RSS/Atom feed connector added');
      await loadTabData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to add source');
    }
  };

  const handleBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch<{ sentTo: number }>('/api/admin/notifications/broadcast', {
        method: 'POST',
        body: JSON.stringify({ title: broadcastTitle, message: broadcastMsg }),
      });
      setBroadcastTitle('');
      setBroadcastMsg('');
      onNotify('success', `Platform notification sent to ${res.sentTo} candidates`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Broadcast failed');
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify(settings),
      });
      onNotify('success', 'System settings updated');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to save settings');
    }
  };

  if (loading) {
    return <div className="h-64 animate-pulse rounded-xl border border-slate-200 bg-white" />;
  }

  if (tab === 'admin-overview' && analytics) {
    const cards = [
      { label: 'Total Users', value: analytics.kpis.totalUsers },
      { label: 'Active Candidates', value: analytics.kpis.activeCandidates },
      { label: 'Active Jobs', value: analytics.kpis.activeJobs },
      { label: 'Expired Jobs', value: analytics.kpis.expiredJobs },
      { label: 'AI API Calls', value: analytics.kpis.aiTotalCalls },
      { label: 'AI Cost (USD)', value: `$${analytics.kpis.aiTotalCostUsd}` },
      { label: 'Failed AI Calls', value: analytics.kpis.aiFailedCalls },
      { label: 'Total Collected', value: analytics.kpis.totalJobs },
    ];

    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {cards.map((c) => (
            <div key={c.label} className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-xs font-medium text-slate-500">{c.label}</p>
              <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-900">
                {c.value}
              </p>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h3 className="font-display text-base font-bold text-slate-900">Jobs by Source</h3>
            <div className="mt-4 h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={analytics.jobsBySource}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#475569' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} />
                  <Tooltip />
                  <Bar dataKey="count" fill="#4F46E5" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h3 className="font-display text-base font-bold text-slate-900">Jobs by Indian State</h3>
            <div className="mt-4 h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={analytics.jobsByState}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="state" tick={{ fontSize: 11, fill: '#475569' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} />
                  <Tooltip />
                  <Bar dataKey="count" fill="#0F172A" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (tab === 'admin-sources') {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-5">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-900">
              Authorized Job Connectors &amp; Sync Logs
            </h2>
            <p className="text-xs text-slate-600">
              Manage India &amp; Remote job feeds. Adzuna &amp; Jooble activate automatically once keys are set in .env.
            </p>
          </div>
          <button
            type="button"
            onClick={handleRunAllSources}
            disabled={runningAll}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${runningAll ? 'animate-spin' : ''}`} />
            {runningAll ? 'Running Sync...' : 'Run All Enabled Connectors'}
          </button>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                <th className="px-4 py-3 font-semibold">Connector</th>
                <th className="px-4 py-3 font-semibold">Type</th>
                <th className="px-4 py-3 font-semibold">Credentials</th>
                <th className="px-4 py-3 font-semibold">Last Status</th>
                <th className="px-4 py-3 text-right font-semibold">Collected</th>
                <th className="px-4 py-3 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sources.map((s) => (
                <tr key={s.id}>
                  <td className="px-4 py-3 font-medium text-slate-900">{s.name}</td>
                  <td className="px-4 py-3 font-mono text-slate-600">{s.connectorType}</td>
                  <td className="px-4 py-3">
                    {s.requiresApiKey
                      ? s.hasCredentials
                        ? 'Configured'
                        : 'Requires .env Key'
                      : 'Public Authorized API'}
                  </td>
                  <td className="px-4 py-3">{s.lastStatus || 'Pending'}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">
                    {s.totalJobsCollected}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => handleToggleSource(s.id, !s.isEnabled)}
                        className="font-semibold text-slate-700 hover:underline cursor-pointer"
                      >
                        {s.isEnabled ? 'Disable' : 'Enable'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRunSingleSource(s.id)}
                        className="inline-flex items-center gap-1 font-semibold text-indigo-700 hover:underline cursor-pointer"
                      >
                        <Play className="h-3 w-3" />
                        Run
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Add Authorized RSS Feed */}
        <form onSubmit={handleAddSource} className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="font-display text-sm font-bold text-slate-900">
            Add Authorized RSS / Atom Career Feed
          </h3>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-12">
            <input
              type="text"
              required
              value={newSourceName}
              onChange={(e) => setNewSourceName(e.target.value)}
              placeholder="Feed Name (e.g., Official PSU Career RSS)"
              className="rounded-lg border border-slate-300 px-3 py-2 text-xs sm:col-span-4"
            />
            <input
              type="url"
              required
              value={newSourceUrl}
              onChange={(e) => setNewSourceUrl(e.target.value)}
              placeholder="https://example.gov.in/jobs/feed.xml"
              className="rounded-lg border border-slate-300 px-3 py-2 text-xs sm:col-span-6"
            />
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-1 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 sm:col-span-2 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Feed
            </button>
          </div>
        </form>

        {/* Collection Runs Log */}
        {analytics && (
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h3 className="font-display text-sm font-bold text-slate-900">
              Recent Collection &amp; Worker Runs
            </h3>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3">Source</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3 text-right">Fetched</th>
                    <th className="py-2 pr-3 text-right">Inserted</th>
                    <th className="py-2 pr-3 text-right">Duplicates</th>
                    <th className="py-2">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {analytics.recentRuns.map((run) => (
                    <tr key={run.id}>
                      <td className="py-2 pr-3 font-medium">{run.source_name}</td>
                      <td className="py-2 pr-3">{run.status}</td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums">{run.jobs_fetched}</td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums">{run.jobs_inserted}</td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums">{run.jobs_duplicates}</td>
                      <td className="py-2 text-slate-500">{run.error_message || 'Completed'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (tab === 'admin-users') {
    return (
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
              <th className="px-4 py-3 font-semibold">Name</th>
              <th className="px-4 py-3 font-semibold">Email</th>
              <th className="px-4 py-3 font-semibold">Role</th>
              <th className="px-4 py-3 font-semibold">Status</th>
              <th className="px-4 py-3 text-right font-semibold">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {users.map((u) => (
              <tr key={u.id}>
                <td className="px-4 py-3 font-medium text-slate-900">{u.fullName}</td>
                <td className="px-4 py-3 text-slate-600">{u.email}</td>
                <td className="px-4 py-3 font-mono">{u.role}</td>
                <td className="px-4 py-3">{u.isActive ? 'Active' : 'Suspended'}</td>
                <td className="px-4 py-3 text-right">
                  <button
                    type="button"
                    onClick={() =>
                      apiFetch(`/api/admin/users/${u.id}`, {
                        method: 'PATCH',
                        body: JSON.stringify({ isActive: !u.isActive }),
                      })
                        .then(() => {
                          setUsers((prev) =>
                            prev.map((item) =>
                              item.id === u.id ? { ...item, isActive: !u.isActive } : item,
                            ),
                          );
                          onNotify('success', 'User status updated');
                        })
                        .catch((err) => onNotify('error', err.message))
                    }
                    className="font-semibold text-indigo-700 hover:underline cursor-pointer"
                  >
                    {u.isActive ? 'Deactivate' : 'Activate'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  if (tab === 'admin-jobs') {
    return (
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
              <th className="px-4 py-3 font-semibold">Job Title</th>
              <th className="px-4 py-3 font-semibold">Company</th>
              <th className="px-4 py-3 font-semibold">Location</th>
              <th className="px-4 py-3 font-semibold">Source</th>
              <th className="px-4 py-3 font-semibold">Status</th>
              <th className="px-4 py-3 text-right font-semibold">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {jobs.map((j) => (
              <tr key={j.id}>
                <td className="px-4 py-3 font-medium text-slate-900">{j.title}</td>
                <td className="px-4 py-3 text-slate-600">{j.company}</td>
                <td className="px-4 py-3 text-slate-600">{j.locationDisplay}</td>
                <td className="px-4 py-3 text-slate-500">{j.sourceName}</td>
                <td className="px-4 py-3">{j.isActive ? 'Active' : 'Expired'}</td>
                <td className="px-4 py-3 text-right">
                  <button
                    type="button"
                    onClick={() =>
                      apiFetch(`/api/admin/jobs/${j.id}/status`, {
                        method: 'PATCH',
                        body: JSON.stringify({ isActive: !j.isActive }),
                      }).then(() => {
                        setJobs((prev) =>
                          prev.map((item) =>
                            item.id === j.id ? { ...item, isActive: !j.isActive } : item,
                          ),
                        );
                      })
                    }
                    className="font-semibold text-indigo-700 hover:underline cursor-pointer"
                  >
                    {j.isActive ? 'Mark Expired' : 'Reactivate'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  // admin-audit tab
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <form onSubmit={handleBroadcast} className="space-y-3 rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="font-display text-base font-bold text-slate-900">
            Broadcast Platform Notification
          </h3>
          <input
            type="text"
            required
            value={broadcastTitle}
            onChange={(e) => setBroadcastTitle(e.target.value)}
            placeholder="Announcement title"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <textarea
            rows={3}
            required
            value={broadcastMsg}
            onChange={(e) => setBroadcastMsg(e.target.value)}
            placeholder="Message to all active candidates..."
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <button
            type="submit"
            className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 cursor-pointer"
          >
            Send Broadcast
          </button>
        </form>

        <form onSubmit={handleSaveSettings} className="space-y-3 rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="font-display text-base font-bold text-slate-900">
            Matching Weights &amp; Retention Settings
          </h3>
          <div className="grid grid-cols-2 gap-3 text-xs">
            {Object.entries(settings).map(([k, v]) => (
              <div key={k}>
                <label className="block font-medium text-slate-600">{k}</label>
                <input
                  type="text"
                  value={v}
                  onChange={(e) => setSettings({ ...settings, [k]: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                />
              </div>
            ))}
          </div>
          <button
            type="submit"
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
          >
            Save System Settings
          </button>
        </form>
      </div>

      {analytics && (
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="font-display text-sm font-bold text-slate-900">Recent AI API Usage Logs</h3>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-3">Provider / Model</th>
                  <th className="py-2 pr-3">Operation</th>
                  <th className="py-2 pr-3 text-right">Tokens</th>
                  <th className="py-2 pr-3 text-right">Est. Cost</th>
                  <th className="py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {analytics.aiLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="py-2 pr-3 font-mono">
                      {log.provider} / {log.model}
                    </td>
                    <td className="py-2 pr-3">{log.operation}</td>
                    <td className="py-2 pr-3 text-right font-mono tabular-nums">
                      {log.prompt_tokens + log.completion_tokens}
                    </td>
                    <td className="py-2 pr-3 text-right font-mono tabular-nums">
                      ${Number(log.estimated_cost_usd).toFixed(5)}
                    </td>
                    <td className="py-2">{log.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
