import React, { useEffect, useState } from 'react';
import { Bell, Check, ExternalLink, MessageSquare, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type {
  ApplicationRecord,
  ApplicationStatus,
  CustomizedResumeVersion,
  InterviewPrepPack,
  JobWithMatch,
  NotificationRecord,
} from '../shared/types';

interface TrackerAndInterviewViewProps {
  mode: 'tracker' | 'interviews' | 'notifications';
  preselectedJobId: string | null;
  onNavigate: (view: string) => void;
  onNotify: (type: 'success' | 'error', msg: string) => void;
}

const ALL_STATUSES: ApplicationStatus[] = [
  'SAVED',
  'INTERESTED',
  'READY_TO_APPLY',
  'APPLIED',
  'SHORTLISTED',
  'INTERVIEW_SCHEDULED',
  'SELECTED',
  'REJECTED',
  'WITHDRAWN',
];

export const TrackerAndInterviewView: React.FC<TrackerAndInterviewViewProps> = ({
  mode,
  preselectedJobId,
  onNavigate,
  onNotify,
}) => {
  const [applications, setApplications] = useState<ApplicationRecord[]>([]);
  const [versions, setVersions] = useState<CustomizedResumeVersion[]>([]);
  const [jobs, setJobs] = useState<JobWithMatch[]>([]);
  const [packs, setPacks] = useState<InterviewPrepPack[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const [selectedJobId, setSelectedJobId] = useState(preselectedJobId ?? '');
  const [generatingPrep, setGeneratingPrep] = useState(false);
  const [revealedAnswers, setRevealedAnswers] = useState<Record<string, boolean>>({});
  const [practiceNotes, setPracticeNotes] = useState<Record<string, string>>({});

  useEffect(() => {
    setLoading(true);
    if (mode === 'tracker') {
      Promise.all([
        apiFetch<{ applications: ApplicationRecord[] }>('/api/applications'),
        apiFetch<{ versions: CustomizedResumeVersion[] }>('/api/studio/versions'),
        apiFetch<{ jobs: JobWithMatch[] }>('/api/jobs'),
      ])
        .then(([aRes, vRes, jRes]) => {
          setApplications(aRes.applications);
          setVersions(vRes.versions);
          setJobs(jRes.jobs);
          if (jRes.jobs[0] && !selectedJobId) setSelectedJobId(jRes.jobs[0].id);
        })
        .catch((err) => onNotify('error', err.message))
        .finally(() => setLoading(false));
    } else if (mode === 'interviews') {
      Promise.all([
        apiFetch<{ packs: InterviewPrepPack[] }>('/api/applications/interviews'),
        apiFetch<{ jobs: JobWithMatch[] }>('/api/jobs'),
      ])
        .then(([pRes, jRes]) => {
          setPacks(pRes.packs);
          setJobs(jRes.jobs);
          if (!selectedJobId && (preselectedJobId || jRes.jobs[0])) {
            setSelectedJobId(preselectedJobId || jRes.jobs[0].id);
          }
        })
        .catch((err) => onNotify('error', err.message))
        .finally(() => setLoading(false));
    } else {
      apiFetch<{ notifications: NotificationRecord[] }>('/api/candidate/notifications')
        .then((res) => setNotifications(res.notifications))
        .catch((err) => onNotify('error', err.message))
        .finally(() => setLoading(false));
    }
  }, [mode, preselectedJobId]);

  const handleUpdateApp = async (
    id: string,
    patch: Partial<Pick<ApplicationRecord, 'status' | 'notes' | 'appliedAt' | 'interviewAt' | 'resumeVersionId'>>,
  ) => {
    try {
      await apiFetch(`/api/applications/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      setApplications((prev) => prev.map((a) => (a.id === id ? { ...a, ...patch } : a)));
      onNotify('success', 'Application tracker updated');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Update failed');
    }
  };

  const handleAddTrackerJob = async () => {
    if (!selectedJobId) return;
    try {
      await apiFetch('/api/applications', {
        method: 'POST',
        body: JSON.stringify({ jobId: selectedJobId, status: 'READY_TO_APPLY', notes: '' }),
      });
      const res = await apiFetch<{ applications: ApplicationRecord[] }>('/api/applications');
      setApplications(res.applications);
      onNotify('success', 'Job added to Application Tracker');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to track job');
    }
  };

  const handleDeleteApp = async (id: string) => {
    await apiFetch(`/api/applications/${id}`, { method: 'DELETE' });
    setApplications((prev) => prev.filter((a) => a.id !== id));
    onNotify('success', 'Application record removed');
  };

  const handleGeneratePrep = async () => {
    if (!selectedJobId) return;
    setGeneratingPrep(true);
    try {
      const res = await apiFetch<{ pack: InterviewPrepPack }>('/api/applications/interviews/generate', {
        method: 'POST',
        body: JSON.stringify({ jobId: selectedJobId }),
      });
      setPacks((prev) => [res.pack, ...prev]);
      onNotify('success', 'Interview preparation questions generated');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to generate interview prep');
    } finally {
      setGeneratingPrep(false);
    }
  };

  if (loading) {
    return <div className="h-64 animate-pulse rounded-xl border border-slate-200 bg-white" />;
  }

  if (mode === 'tracker') {
    return (
      <div className="space-y-6">
        <div className="flex flex-col justify-between gap-4 rounded-xl border border-slate-200 bg-white p-5 sm:flex-row sm:items-center">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-900">Application Tracker</h2>
            <p className="text-sm text-slate-600">
              Track stages manually from Saved to Interview Scheduled and Selected. You remain in full control of every submission.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={selectedJobId}
              onChange={(e) => setSelectedJobId(e.target.value)}
              className="max-w-xs rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
            >
              {jobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.title} — {j.company}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleAddTrackerJob}
              className="rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Add to Tracker
            </button>
          </div>
        </div>

        {applications.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-600">
            No tracked applications yet. Save or add any job above to start tracking.
          </div>
        ) : (
          <div className="space-y-4">
            {applications.map((app) => (
              <div key={app.id} className="rounded-xl border border-slate-200 bg-white p-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <h3 className="font-display text-base font-semibold text-slate-900">
                      {app.jobTitle}
                    </h3>
                    <p className="text-xs text-slate-500">
                      {app.company} · {app.locationDisplay}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={app.status}
                      onChange={(e) =>
                        handleUpdateApp(app.id, { status: e.target.value as ApplicationStatus })
                      }
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800"
                    >
                      {ALL_STATUSES.map((st) => (
                        <option key={st} value={st}>
                          {st.replace(/_/g, ' ')}
                        </option>
                      ))}
                    </select>
                    <a
                      href={app.originalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Official Link
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                    <button
                      type="button"
                      onClick={() => handleDeleteApp(app.id)}
                      className="rounded-lg p-1.5 text-slate-400 hover:text-red-600 cursor-pointer"
                      aria-label="Remove tracked application"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <label className="block text-xs text-slate-500">Applied Date</label>
                    <input
                      type="date"
                      value={app.appliedAt ? app.appliedAt.slice(0, 10) : ''}
                      onChange={(e) =>
                        handleUpdateApp(app.id, { appliedAt: e.target.value || null })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-500">Interview Date</label>
                    <input
                      type="date"
                      value={app.interviewAt ? app.interviewAt.slice(0, 10) : ''}
                      onChange={(e) =>
                        handleUpdateApp(app.id, { interviewAt: e.target.value || null })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-500">Resume Version Linked</label>
                    <select
                      value={app.resumeVersionId ?? ''}
                      onChange={(e) =>
                        handleUpdateApp(app.id, { resumeVersionId: e.target.value || null })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    >
                      <option value="">Primary Resume</option>
                      {versions.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.versionName}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="mt-3">
                  <textarea
                    rows={2}
                    defaultValue={app.notes}
                    onBlur={(e) => {
                      if (e.target.value !== app.notes) {
                        handleUpdateApp(app.id, { notes: e.target.value });
                      }
                    }}
                    placeholder="Add recruiter contact, CTC discussion, or interview round notes..."
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700"
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (mode === 'interviews') {
    return (
      <div className="space-y-6">
        <div className="flex flex-col justify-between gap-4 rounded-xl border border-slate-200 bg-white p-6 sm:flex-row sm:items-center">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-900">
              AI Interview Preparation &amp; Practice Mode
            </h2>
            <p className="text-sm text-slate-600">
              Generate role-specific Technical, HR, Coding, and Scenario questions tailored to your resume.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedJobId}
              onChange={(e) => setSelectedJobId(e.target.value)}
              className="max-w-xs rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
            >
              {jobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.title} — {j.company}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleGeneratePrep}
              disabled={generatingPrep || !selectedJobId}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              {generatingPrep ? 'Generating...' : 'Generate Practice Pack'}
            </button>
          </div>
        </div>

        {packs.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-600">
            Select a job above and click Generate Practice Pack to start rehearsing.
          </div>
        ) : (
          packs.map((pack) => (
            <div key={pack.id} className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
              <div className="border-b border-slate-200 pb-3">
                <h3 className="font-display text-base font-bold text-slate-900">
                  {pack.jobTitle} — {pack.company}
                </h3>
                <p className="text-xs text-slate-500">
                  {pack.questions.length} tailored questions · Practice writing your response before revealing suggested answer
                </p>
              </div>
              <div className="space-y-4">
                {pack.questions.map((q, idx) => {
                  const key = `${pack.id}-${idx}`;
                  const revealed = Boolean(revealedAnswers[key]);
                  return (
                    <div key={key} className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                        <span className="font-semibold text-indigo-700">
                          {q.category} · {q.difficulty}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setRevealedAnswers((prev) => ({ ...prev, [key]: !prev[key] }))
                          }
                          className="font-semibold text-slate-800 hover:text-indigo-700 cursor-pointer"
                        >
                          {revealed ? 'Hide Suggested Answer' : 'Reveal Suggested Answer'}
                        </button>
                      </div>
                      <p className="mt-2 text-sm font-semibold text-slate-900">
                        {idx + 1}. {q.question}
                      </p>
                      <textarea
                        rows={2}
                        value={practiceNotes[key] ?? ''}
                        onChange={(e) =>
                          setPracticeNotes((prev) => ({ ...prev, [key]: e.target.value }))
                        }
                        placeholder="Practice mode: Draft your answer notes here..."
                        className="mt-3 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs"
                      />
                      {revealed && (
                        <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 text-xs text-slate-800">
                          <p className="font-semibold text-emerald-800">Suggested Answer:</p>
                          <p className="mt-1 leading-relaxed">{q.suggestedAnswer}</p>
                          {q.keyPointsToCover.length > 0 && (
                            <p className="mt-2 text-slate-600">
                              <strong>Key points:</strong> {q.keyPointsToCover.join(' · ')}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>
    );
  }

  // Notifications Mode
  return (
    <div className="max-w-3xl space-y-4">
      <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex items-center gap-2.5">
          <Bell className="h-5 w-5 text-indigo-600" />
          <h2 className="font-display text-lg font-bold text-slate-900">Notifications</h2>
        </div>
        <button
          type="button"
          onClick={() =>
            apiFetch('/api/candidate/notifications/read-all', { method: 'POST' })
              .then(() => setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true }))))
              .catch(() => {})
          }
          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
        >
          <Check className="h-3.5 w-3.5" />
          Mark All Read
        </button>
      </div>

      {notifications.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
          No notifications yet.
        </div>
      ) : (
        <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
          {notifications.map((n) => (
            <div
              key={n.id}
              className={`flex items-start justify-between gap-4 p-5 ${
                n.isRead ? 'bg-white' : 'bg-indigo-50/30'
              }`}
            >
              <div>
                <p className="text-sm font-semibold text-slate-900">{n.title}</p>
                <p className="mt-1 text-xs text-slate-600">{n.message}</p>
                <p className="mt-1.5 text-xs text-slate-400">
                  {n.type} · {new Date(n.createdAt).toLocaleString('en-IN')}
                </p>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                {n.linkView && (
                  <button
                    type="button"
                    onClick={() => onNavigate(n.linkView!)}
                    className="text-xs font-semibold text-indigo-700 hover:underline cursor-pointer"
                  >
                    Open
                  </button>
                )}
                {!n.isRead && (
                  <button
                    type="button"
                    onClick={() =>
                      apiFetch(`/api/candidate/notifications/${n.id}/read`, { method: 'POST' })
                        .then(() =>
                          setNotifications((prev) =>
                            prev.map((item) => (item.id === n.id ? { ...item, isRead: true } : item)),
                          ),
                        )
                        .catch(() => {})
                    }
                    className="text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                  >
                    Mark Read
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
