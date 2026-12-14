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
import { apiFetch } from '../lib/api';
import type {
  AuthUser,
  CandidateProfile,
  DashboardSummary,
  SearchPreferences,
} from '../shared/types';

interface CandidateDashboardViewProps {
  mode: 'dashboard' | 'profile' | 'settings';
  user: AuthUser;
  onNavigate: (view: string) => void;
  onNotify: (type: 'success' | 'error', msg: string) => void;
  onAccountDeleted: () => void;
}

export const CandidateDashboardView: React.FC<CandidateDashboardViewProps> = ({
  mode,
  user,
  onNavigate,
  onNotify,
  onAccountDeleted,
}) => {
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);

  const [profile, setProfile] = useState<CandidateProfile | null>(null);
  const [fullName, setFullName] = useState(user.fullName);
  const [skillsInput, setSkillsInput] = useState('');
  const [rolesInput, setRolesInput] = useState('');
  const [locationsInput, setLocationsInput] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

  const [prefs, setPrefs] = useState<SearchPreferences | null>(null);
  const [prefRoles, setPrefRoles] = useState('');
  const [prefStates, setPrefStates] = useState('');
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (mode === 'dashboard') {
      setLoading(true);
      apiFetch<DashboardSummary>('/api/candidate/dashboard')
        .then(setSummary)
        .catch((err) => onNotify('error', err.message))
        .finally(() => setLoading(false));
    } else if (mode === 'profile') {
      setLoading(true);
      apiFetch<{ profile: CandidateProfile }>('/api/candidate/profile')
        .then((res) => {
          setProfile(res.profile);
          setSkillsInput(res.profile.skills.join(', '));
          setRolesInput(res.profile.preferredRoles.join(', '));
          setLocationsInput(res.profile.preferredLocations.join(', '));
        })
        .catch((err) => onNotify('error', err.message))
        .finally(() => setLoading(false));
    } else if (mode === 'settings') {
      setLoading(true);
      apiFetch<{ preferences: SearchPreferences }>('/api/candidate/preferences')
        .then((res) => {
          setPrefs(res.preferences);
          setPrefRoles(res.preferences.targetRoles.join(', '));
          setPrefStates(res.preferences.preferredStates.join(', '));
        })
        .catch((err) => onNotify('error', err.message))
        .finally(() => setLoading(false));
    }
  }, [mode]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    setSavingProfile(true);
    try {
      const payload = {
        fullName,
        headline: profile.headline,
        phone: profile.phone,
        city: profile.city,
        state: profile.state,
        currentRole: profile.currentRole,
        totalExperienceYears: Number(profile.totalExperienceYears) || 0,
        highestEducation: profile.highestEducation,
        preferredRoles: rolesInput.split(',').map((s) => s.trim()).filter(Boolean),
        preferredLocations: locationsInput.split(',').map((s) => s.trim()).filter(Boolean),
        preferredWorkModes: profile.preferredWorkModes,
        expectedSalaryInrMin: profile.expectedSalaryInrMin,
        expectedSalaryInrMax: profile.expectedSalaryInrMax,
        careerGoal: profile.careerGoal,
        linkedinUrl: profile.linkedinUrl,
        githubUrl: profile.githubUrl,
        portfolioUrl: profile.portfolioUrl,
        skills: skillsInput.split(',').map((s) => s.trim()).filter(Boolean),
      };
      const res = await apiFetch<{ completionPercent: number }>('/api/candidate/profile', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      setProfile({ ...profile, completionPercent: res.completionPercent });
      onNotify('success', `Profile updated (${res.completionPercent}% complete)`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to update profile');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSavePrefs = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prefs) return;
    setSavingPrefs(true);
    try {
      await apiFetch('/api/candidate/preferences', {
        method: 'PUT',
        body: JSON.stringify({
          ...prefs,
          targetRoles: prefRoles.split(',').map((s) => s.trim()).filter(Boolean),
          preferredStates: prefStates.split(',').map((s) => s.trim()).filter(Boolean),
        }),
      });
      onNotify('success', 'Job alert and search preferences saved');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleDeleteAccount = async () => {
    try {
      await apiFetch('/api/auth/account', { method: 'DELETE' });
      onNotify('success', 'Your account and stored resumes have been permanently deleted');
      onAccountDeleted();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Delete failed');
    }
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-xl border border-slate-200 bg-white" />
          ))}
        </div>
        <div className="h-64 animate-pulse rounded-xl border border-slate-200 bg-white" />
      </div>
    );
  }

  if (mode === 'dashboard' && summary) {
    const kpis = [
      { label: 'Matching Jobs', value: summary.totalMatchingJobs, view: 'matches' },
      { label: 'New Jobs Today', value: summary.newJobsToday, view: 'jobs' },
      { label: 'High-Match Jobs (70%+)', value: summary.highMatchJobs, view: 'matches' },
      { label: 'Saved Jobs', value: summary.savedJobsCount, view: 'saved' },
      { label: 'Applied Jobs', value: summary.appliedJobsCount, view: 'tracker' },
      { label: 'Interviews Scheduled', value: summary.interviewCount, view: 'tracker' },
      { label: 'Resume Completion', value: `${summary.resumeCompletionPercent}%`, view: 'resume' },
      { label: 'Profile Completion', value: `${summary.profileCompletionPercent}%`, view: 'profile' },
    ];

    return (
      <div className="space-y-8">
        {/* Quick Onboarding Banner if no resume */}
        {summary.resumeCompletionPercent === 0 && (
          <div className="flex flex-col justify-between gap-4 rounded-xl border border-indigo-200 bg-indigo-50/70 p-5 sm:flex-row sm:items-center">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Upload your resume to activate AI job matching
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                Upload a PDF or DOCX resume to extract skills, analyze ATS readiness, and score jobs across India.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('resume')}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Upload Resume
            </button>
          </div>
        )}

        {/* KPI Grid */}
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {kpis.map((item) => (
            <button
              key={item.label}
              type="button"
              onClick={() => onNavigate(item.view)}
              className="rounded-xl border border-slate-200 bg-white p-5 text-left transition-colors hover:border-slate-300 cursor-pointer"
            >
              <p className="text-xs font-medium text-slate-500">{item.label}</p>
              <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-900">
                {item.value}
              </p>
            </button>
          ))}
        </div>

        {/* Chart + Notifications Split */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="rounded-xl border border-slate-200 bg-white p-6 lg:col-span-7">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Compatibility Score Distribution
              </h3>
              <button
                type="button"
                onClick={() => onNavigate('matches')}
                className="text-xs font-semibold text-indigo-700 hover:text-indigo-900 cursor-pointer"
              >
                Open AI Matches
              </button>
            </div>
            <div className="mt-4 h-60 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={summary.matchDistribution}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="bucket" tick={{ fontSize: 12, fill: '#475569' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: '#475569' }} />
                  <Tooltip />
                  <Bar dataKey="count" fill="#4F46E5" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6 lg:col-span-5">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Recent Notifications
              </h3>
              <button
                type="button"
                onClick={() => onNavigate('notifications')}
                className="text-xs font-semibold text-indigo-700 hover:text-indigo-900 cursor-pointer"
              >
                View All
              </button>
            </div>
            {summary.recentNotifications.length === 0 ? (
              <p className="mt-6 text-sm text-slate-500">No alerts yet.</p>
            ) : (
              <ul className="mt-4 divide-y divide-slate-100">
                {summary.recentNotifications.map((n) => (
                  <li key={n.id} className="py-3">
                    <p className="text-sm font-medium text-slate-900">{n.title}</p>
                    <p className="mt-0.5 text-xs text-slate-600">{n.message}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Recent Recommendations */}
        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-base font-semibold text-slate-900">
              Recent Job Recommendations
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('jobs')}
              className="text-xs font-semibold text-indigo-700 hover:text-indigo-900 cursor-pointer"
            >
              Browse All Jobs
            </button>
          </div>
          {summary.recentRecommendations.length === 0 ? (
            <div className="mt-6 text-sm text-slate-600">
              No scored matches yet. Upload your resume and run AI matching in{' '}
              <button
                type="button"
                onClick={() => onNavigate('matches')}
                className="font-semibold text-indigo-700 underline cursor-pointer"
              >
                AI Job Matches
              </button>
              .
            </div>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs text-slate-500">
                    <th className="py-2.5 pr-4 font-medium">Role</th>
                    <th className="py-2.5 pr-4 font-medium">Company</th>
                    <th className="py-2.5 pr-4 font-medium">Location</th>
                    <th className="py-2.5 text-right font-medium">Match</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {summary.recentRecommendations.map((job) => (
                    <tr key={job.id} className="hover:bg-slate-50">
                      <td className="py-3 pr-4 font-medium text-slate-900">{job.title}</td>
                      <td className="py-3 pr-4 text-slate-600">{job.company}</td>
                      <td className="py-3 pr-4 text-slate-600">{job.locationDisplay}</td>
                      <td className="py-3 text-right font-mono font-semibold tabular-nums text-indigo-700">
                        {job.match?.overallScore ?? 0}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (mode === 'profile' && profile) {
    return (
      <form onSubmit={handleSaveProfile} className="max-w-4xl space-y-6 rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-900">Candidate Profile</h2>
            <p className="text-sm text-slate-600">
              Keep your career track, Indian city/state, skills, and salary expectations updated for accurate job matching.
            </p>
          </div>
          <span className="font-mono text-sm font-semibold tabular-nums text-indigo-700">
            {profile.completionPercent}% Complete
          </span>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-semibold text-slate-700">Full Name</label>
            <input
              type="text"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700">Headline</label>
            <input
              type="text"
              value={profile.headline}
              onChange={(e) => setProfile({ ...profile, headline: e.target.value })}
              placeholder="Final Year B.Tech CSE | Python & React Developer"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700">Phone (+91)</label>
            <input
              type="text"
              value={profile.phone}
              onChange={(e) => setProfile({ ...profile, phone: e.target.value })}
              placeholder="+91 98765 43210"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700">Career Track</label>
            <select
              value={profile.careerGoal}
              onChange={(e) =>
                setProfile({ ...profile, careerGoal: e.target.value as CandidateProfile['careerGoal'] })
              }
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="STUDENT">College Student</option>
              <option value="FRESHER">Fresher / Entry-Level</option>
              <option value="EXPERIENCED">Experienced Professional</option>
              <option value="GOVERNMENT_ASPIRANT">Government / PSU Aspirant</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700">City</label>
            <input
              type="text"
              value={profile.city}
              onChange={(e) => setProfile({ ...profile, city: e.target.value })}
              placeholder="Bengaluru / Pune / Hyderabad"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700">State</label>
            <input
              type="text"
              value={profile.state}
              onChange={(e) => setProfile({ ...profile, state: e.target.value })}
              placeholder="Karnataka / Maharashtra"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700">Current / Target Role</label>
            <input
              type="text"
              value={profile.currentRole}
              onChange={(e) => setProfile({ ...profile, currentRole: e.target.value })}
              placeholder="Full Stack Developer"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700">Total Experience (Years)</label>
            <input
              type="number"
              step="0.5"
              min="0"
              value={profile.totalExperienceYears}
              onChange={(e) =>
                setProfile({ ...profile, totalExperienceYears: Number(e.target.value) })
              }
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-slate-700">Highest Education</label>
            <input
              type="text"
              value={profile.highestEducation}
              onChange={(e) => setProfile({ ...profile, highestEducation: e.target.value })}
              placeholder="B.E. / B.Tech in Computer Science"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-slate-700">
              Verified Skills (comma-separated)
            </label>
            <input
              type="text"
              value={skillsInput}
              onChange={(e) => setSkillsInput(e.target.value)}
              placeholder="Python, React, TypeScript, SQL, PostgreSQL"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700">
              Preferred Roles (comma-separated)
            </label>
            <input
              type="text"
              value={rolesInput}
              onChange={(e) => setRolesInput(e.target.value)}
              placeholder="Software Engineer, Data Analyst"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700">
              Preferred Cities / Remote (comma-separated)
            </label>
            <input
              type="text"
              value={locationsInput}
              onChange={(e) => setLocationsInput(e.target.value)}
              placeholder="Bengaluru, Remote, Pune"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700">Expected Min Salary (INR / Year)</label>
            <input
              type="number"
              value={profile.expectedSalaryInrMin ?? ''}
              onChange={(e) =>
                setProfile({
                  ...profile,
                  expectedSalaryInrMin: e.target.value ? Number(e.target.value) : null,
                })
              }
              placeholder="600000"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700">Expected Max Salary (INR / Year)</label>
            <input
              type="number"
              value={profile.expectedSalaryInrMax ?? ''}
              onChange={(e) =>
                setProfile({
                  ...profile,
                  expectedSalaryInrMax: e.target.value ? Number(e.target.value) : null,
                })
              }
              placeholder="1200000"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
            />
          </div>
        </div>

        <div className="flex justify-end border-t border-slate-200 pt-4">
          <button
            type="submit"
            disabled={savingProfile}
            className="rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60 cursor-pointer"
          >
            {savingProfile ? 'Saving...' : 'Save Profile'}
          </button>
        </div>
      </form>
    );
  }

  if (mode === 'settings' && prefs) {
    return (
      <div className="max-w-3xl space-y-6">
        <form onSubmit={handleSavePrefs} className="space-y-5 rounded-xl border border-slate-200 bg-white p-6">
          <h2 className="font-display text-lg font-bold text-slate-900">
            Job Discovery &amp; Notification Settings
          </h2>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold text-slate-700">
                Target Roles (comma-separated)
              </label>
              <input
                type="text"
                value={prefRoles}
                onChange={(e) => setPrefRoles(e.target.value)}
                placeholder="Java Developer, Data Analyst"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">
                Preferred Indian States (comma-separated)
              </label>
              <input
                type="text"
                value={prefStates}
                onChange={(e) => setPrefStates(e.target.value)}
                placeholder="Karnataka, Maharashtra, Delhi NCR"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">Alert Frequency</label>
              <select
                value={prefs.notifyFrequency}
                onChange={(e) =>
                  setPrefs({
                    ...prefs,
                    notifyFrequency: e.target.value as SearchPreferences['notifyFrequency'],
                  })
                }
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="INSTANT">Instant Alerts</option>
                <option value="DAILY">Daily Digest</option>
                <option value="WEEKLY">Weekly Summary</option>
                <option value="OFF">Muted</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">
                Minimum Match Score for Alerts (%)
              </label>
              <input
                type="number"
                min={30}
                max={95}
                value={prefs.minMatchAlertScore}
                onChange={(e) =>
                  setPrefs({ ...prefs, minMatchAlertScore: Number(e.target.value) })
                }
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
              />
            </div>
          </div>

          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={prefs.emailNotifications}
              onChange={(e) => setPrefs({ ...prefs, emailNotifications: e.target.checked })}
            />
            <span>Enable email notifications for high-match vacancies and interview reminders</span>
          </label>

          <div className="flex justify-end border-t border-slate-200 pt-4">
            <button
              type="submit"
              disabled={savingPrefs}
              className="rounded-lg bg-indigo-600 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-700 cursor-pointer"
            >
              {savingPrefs ? 'Saving...' : 'Save Preferences'}
            </button>
          </div>
        </form>

        {/* Privacy & Data Deletion */}
        <div className="rounded-xl border border-red-200 bg-white p-6">
          <h3 className="font-display text-base font-bold text-red-700">Privacy &amp; Data Deletion</h3>
          <p className="mt-1 text-sm text-slate-600">
            Permanently erase your account, original uploaded resume files, customized versions, cover letters, and application records.
          </p>
          {!confirmDelete ? (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="mt-4 rounded-lg border border-red-300 px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 cursor-pointer"
            >
              Delete My Account &amp; Data
            </button>
          ) : (
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={handleDeleteAccount}
                className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 cursor-pointer"
              >
                Confirm Permanent Deletion
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  return null;
};
