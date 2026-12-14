import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Briefcase,
  CheckCircle2,
  ExternalLink,
  FileText,
  Lock,
  MapPin,
  Search,
  ShieldCheck,
  Target,
} from 'lucide-react';
import { apiFetch, setAccessToken } from '../lib/api';
import type { AuthUser, JobWithMatch } from '../shared/types';

interface GuestLandingProps {
  onAuthenticated: (user: AuthUser) => void;
  onNotify: (type: 'success' | 'error', msg: string) => void;
}

const INDIAN_STATES = [
  'ALL',
  'All India',
  'Karnataka',
  'Maharashtra',
  'Telangana',
  'Tamil Nadu',
  'Delhi NCR',
  'Haryana',
  'Uttar Pradesh',
  'West Bengal',
  'Gujarat',
  'Rajasthan',
  'Kerala',
];

export const GuestLanding: React.FC<GuestLandingProps> = ({ onAuthenticated, onNotify }) => {
  const [authMode, setAuthMode] = useState<'none' | 'login' | 'register' | 'admin-setup'>('none');
  const [hasSuperAdmin, setHasSuperAdmin] = useState(true);
  const [requiresAdminSecret, setRequiresAdminSecret] = useState(false);

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [careerGoal, setCareerGoal] = useState<'FRESHER' | 'STUDENT' | 'EXPERIENCED' | 'GOVERNMENT_ASPIRANT'>('FRESHER');
  const [aiConsent, setAiConsent] = useState(true);
  const [bootstrapSecret, setBootstrapSecret] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [jobs, setJobs] = useState<JobWithMatch[]>([]);
  const [loadingJobs, setLoadingJobs] = useState(true);
  const [query, setQuery] = useState('');
  const [stateFilter, setStateFilter] = useState('ALL');
  const [workModeFilter, setWorkModeFilter] = useState('ALL');
  const [sectorFilter, setSectorFilter] = useState('ALL');
  const [selectedJob, setSelectedJob] = useState<JobWithMatch | null>(null);

  useEffect(() => {
    apiFetch<{ hasSuperAdmin: boolean; requiresSecret: boolean }>('/api/auth/bootstrap-status')
      .then((res) => {
        setHasSuperAdmin(res.hasSuperAdmin);
        setRequiresAdminSecret(res.requiresSecret);
      })
      .catch(() => {});
  }, []);

  const loadPublicJobs = async () => {
    setLoadingJobs(true);
    try {
      const params = new URLSearchParams();
      if (query.trim()) params.set('q', query.trim());
      if (stateFilter !== 'ALL') params.set('state', stateFilter);
      if (workModeFilter !== 'ALL') params.set('workMode', workModeFilter);
      if (sectorFilter !== 'ALL') params.set('sector', sectorFilter);
      const data = await apiFetch<{ jobs: JobWithMatch[] }>(`/api/jobs?${params.toString()}`);
      setJobs(data.jobs);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to fetch jobs');
    } finally {
      setLoadingJobs(false);
    }
  };

  useEffect(() => {
    loadPublicJobs();
  }, [stateFilter, workModeFilter, sectorFilter]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      if (authMode === 'login') {
        const res = await apiFetch<{ accessToken: string; user: AuthUser }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        });
        setAccessToken(res.accessToken);
        onAuthenticated(res.user);
      } else if (authMode === 'register') {
        const res = await apiFetch<{ accessToken: string; user: AuthUser }>('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({
            fullName,
            email,
            password,
            careerGoal,
            aiConsentGiven: aiConsent,
          }),
        });
        setAccessToken(res.accessToken);
        onAuthenticated(res.user);
      } else if (authMode === 'admin-setup') {
        const res = await apiFetch<{ accessToken: string; user: AuthUser }>('/api/auth/bootstrap-admin', {
          method: 'POST',
          body: JSON.stringify({
            fullName,
            email,
            password,
            bootstrapSecret: bootstrapSecret || undefined,
          }),
        });
        setAccessToken(res.accessToken);
        onAuthenticated(res.user);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-8 px-6 py-4">
          <a
            href="#top"
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            AI JobSearch India
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <a href="#explore-jobs" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              Explore Jobs
            </a>
            <a href="#workflow" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              How It Works
            </a>
            <button
              type="button"
              onClick={() => setAuthMode('login')}
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Sign In
            </button>
            {!hasSuperAdmin && (
              <button
                type="button"
                onClick={() => setAuthMode('admin-setup')}
                className="text-indigo-700 hover:text-indigo-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Admin Setup
              </button>
            )}
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setAuthMode('register')}
              className="rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-indigo-700 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Create Account
            </button>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section id="top" className="mx-auto max-w-7xl px-6 pt-12 pb-16">
        <div className="grid grid-cols-1 items-stretch gap-10 lg:grid-cols-12">
          <div className="flex flex-col justify-center lg:col-span-7">
            <p className="text-sm font-medium text-indigo-700">
              Resume-Matched Job Finder &amp; ATS Resume Optimizer for India
            </p>
            <h1 className="mt-3 font-display text-4xl font-bold tracking-tight text-slate-900 sm:text-5xl [text-wrap:balance]">
              Find jobs from LinkedIn, Naukri &amp; top portals — tailored to your resume
            </h1>
            <p className="mt-5 max-w-2xl text-base leading-relaxed text-slate-600">
              Upload your previous resume once (PDF, DOCX, or image). AI JobSearch India checks your
              ATS-friendly percentage, upgrades your resume into an ATS-ready format without fabricating
              details, and finds matching jobs across LinkedIn, Naukri, Indeed, Internshala, Foundit, and NCS.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-4">
              <button
                type="button"
                onClick={() => setAuthMode('register')}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Upload Resume &amp; Start
                <ArrowRight className="h-4 w-4" />
              </button>
              <a
                href="#explore-jobs"
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                Browse Public Jobs
              </a>
            </div>

            <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-slate-500">
              <span>Zero-fabrication AI optimization</span>
              <span aria-hidden="true">·</span>
              <span>Manual candidate review before submission</span>
              <span aria-hidden="true">·</span>
              <span>PDF &amp; DOCX export</span>
            </div>
          </div>

          <div className="lg:col-span-5">
            <div className="relative h-full min-h-[280px] overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
              <img
                src="/src/assets/images/hero_career_workspace_1797228502002.jpg"
                alt="Indian software engineers and analysts collaborating in a bright Bengaluru office"
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
            </div>
          </div>
        </div>

        {/* Workflow Strip */}
        <div
          id="workflow"
          className="mt-12 grid grid-cols-1 gap-6 border-t border-slate-200 pt-10 sm:grid-cols-2 lg:grid-cols-4"
        >
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <FileText className="h-4 w-4 text-indigo-600" />
              <span>01. Analyze &amp; Score ATS %</span>
            </div>
            <p className="mt-2 text-sm text-slate-600">
              Analyze your previous resume, get an honest ATS-friendly percentage breakdown, and convert it into an ATS-ready PDF or DOCX in one click.
            </p>
          </div>
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <Target className="h-4 w-4 text-indigo-600" />
              <span>02. LinkedIn, Naukri &amp; Portals</span>
            </div>
            <p className="mt-2 text-sm text-slate-600">
              Search live openings across LinkedIn, Naukri, Indeed, Internshala, Foundit, and NCS based on your real resume skills and Indian city preferences.
            </p>
          </div>
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <CheckCircle2 className="h-4 w-4 text-indigo-600" />
              <span>03. Factual Resume Studio</span>
            </div>
            <p className="mt-2 text-sm text-slate-600">
              Tailor keywords and project order for every role without ever inventing skills, employers, or changing dates.
            </p>
          </div>
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <ShieldCheck className="h-4 w-4 text-indigo-600" />
              <span>04. Candidate-Controlled Apply</span>
            </div>
            <p className="mt-2 text-sm text-slate-600">
              Track every stage from Saved to Interview Scheduled and open the official employer link yourself.
            </p>
          </div>
        </div>
      </section>

      {/* Public India Job Explorer (Guest Role) */}
      <section id="explore-jobs" className="border-t border-slate-200 bg-white py-14">
        <div className="mx-auto max-w-7xl px-6">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
            <div>
              <h2 className="font-display text-2xl font-bold text-slate-900">
                Public Job Directory — India &amp; Remote
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                Search live opportunities collected from authorized feeds. Sign in to calculate AI resume match scores.
              </p>
            </div>
            <div className="text-xs font-mono tabular-nums text-slate-500">
              {jobs.length} active openings
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              loadPublicJobs();
            }}
            className="mt-6 grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 md:grid-cols-12"
          >
            <div className="relative md:col-span-5">
              <Search className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-slate-400" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search title, company, or skill (e.g., Python, React, Analyst)"
                className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pr-3 pl-9 text-sm focus:border-indigo-600 focus:outline-none"
              />
            </div>
            <select
              value={stateFilter}
              onChange={(e) => setStateFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm md:col-span-2"
            >
              {INDIAN_STATES.map((s) => (
                <option key={s} value={s}>
                  {s === 'ALL' ? 'All States' : s}
                </option>
              ))}
            </select>
            <select
              value={workModeFilter}
              onChange={(e) => setWorkModeFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm md:col-span-2"
            >
              <option value="ALL">All Work Modes</option>
              <option value="REMOTE">Remote</option>
              <option value="WFH">Work from Home</option>
              <option value="HYBRID">Hybrid</option>
              <option value="ONSITE">Onsite</option>
            </select>
            <select
              value={sectorFilter}
              onChange={(e) => setSectorFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm md:col-span-2"
            >
              <option value="ALL">All Sectors</option>
              <option value="PRIVATE">Private Sector</option>
              <option value="GOVERNMENT">Government / PSU</option>
            </select>
            <button
              type="submit"
              className="rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 md:col-span-1 cursor-pointer"
            >
              Search
            </button>
          </form>

          {loadingJobs ? (
            <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2">
              {[1, 2, 3, 4].map((n) => (
                <div key={n} className="h-36 animate-pulse rounded-xl border border-slate-200 bg-slate-100" />
              ))}
            </div>
          ) : jobs.length === 0 ? (
            <div className="mt-8 rounded-xl border border-slate-200 bg-slate-50 p-10 text-center">
              <Briefcase className="mx-auto h-8 w-8 text-slate-400" />
              <p className="mt-3 text-sm font-medium text-slate-700">
                No jobs matched your current filters.
              </p>
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setStateFilter('ALL');
                  setWorkModeFilter('ALL');
                  setSectorFilter('ALL');
                }}
                className="mt-4 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                Reset Filters
              </button>
            </div>
          ) : (
            <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2">
              {jobs.slice(0, 12).map((job) => (
                <div
                  key={job.id}
                  className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 transition-colors hover:border-slate-300"
                >
                  <div>
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <h3 className="font-display text-base font-semibold text-slate-900">
                          {job.title}
                        </h3>
                        <p className="mt-0.5 text-sm font-medium text-slate-700">{job.company}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedJob(job)}
                        className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        View Details
                      </button>
                    </div>
                    <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="h-3.5 w-3.5" />
                        {job.locationDisplay}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{job.workMode}</span>
                      <span aria-hidden="true">·</span>
                      <span>{job.experienceLevel}</span>
                      <span aria-hidden="true">·</span>
                      <span>{job.sourceName}</span>
                    </div>
                    {job.requiredSkills.length > 0 && (
                      <p className="mt-3 text-xs text-slate-600 line-clamp-1">
                        Skills: {job.requiredSkills.join(', ')}
                      </p>
                    )}
                  </div>

                  <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-xs">
                    <span className="font-mono tabular-nums text-slate-600">{job.salaryDisplay}</span>
                    <button
                      type="button"
                      onClick={() => setAuthMode('register')}
                      className="font-semibold text-indigo-700 hover:text-indigo-900 cursor-pointer"
                    >
                      Check AI Match →
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Job Details Modal */}
      {selectedJob && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <div className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="font-display text-xl font-bold text-slate-900">{selectedJob.title}</h3>
                <p className="mt-1 text-sm font-medium text-slate-700">
                  {selectedJob.company} · {selectedJob.locationDisplay}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedJob(null)}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                Close
              </button>
            </div>
            <div className="mt-4 flex flex-wrap gap-2 text-xs text-slate-500">
              <span>{selectedJob.sector}</span>
              <span aria-hidden="true">·</span>
              <span>{selectedJob.category}</span>
              <span aria-hidden="true">·</span>
              <span>{selectedJob.workMode}</span>
              <span aria-hidden="true">·</span>
              <span>{selectedJob.salaryDisplay}</span>
            </div>
            <p className="mt-4 whitespace-pre-line text-sm leading-relaxed text-slate-700">
              {selectedJob.description}
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
              <a
                href={selectedJob.originalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-indigo-700 hover:text-indigo-900"
              >
                Open Official Job Link
                <ExternalLink className="h-4 w-4" />
              </a>
              <button
                type="button"
                onClick={() => {
                  setSelectedJob(null);
                  setAuthMode('register');
                }}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 cursor-pointer"
              >
                Register to Optimize Resume
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Auth Modal (Sign In / Register / First-Run Super Admin Setup) */}
      {authMode !== 'none' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-xl font-bold text-slate-900">
                {authMode === 'login'
                  ? 'Sign In to AI JobSearch India'
                  : authMode === 'register'
                    ? 'Create Candidate Account'
                    : 'Claim Super Admin Account'}
              </h2>
              <button
                type="button"
                onClick={() => setAuthMode('none')}
                className="text-xs font-semibold text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                Cancel
              </button>
            </div>

            <div className="mt-4 flex gap-1 rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setAuthMode('login')}
                className={`flex-1 rounded-md py-1.5 text-xs font-semibold cursor-pointer ${
                  authMode === 'login' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => setAuthMode('register')}
                className={`flex-1 rounded-md py-1.5 text-xs font-semibold cursor-pointer ${
                  authMode === 'register' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Register
              </button>
              {!hasSuperAdmin && (
                <button
                  type="button"
                  onClick={() => setAuthMode('admin-setup')}
                  className={`flex-1 rounded-md py-1.5 text-xs font-semibold cursor-pointer ${
                    authMode === 'admin-setup' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  Admin Setup
                </button>
              )}
            </div>

            <form onSubmit={handleAuthSubmit} className="mt-5 space-y-4">
              {authMode !== 'login' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Full Name</label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Priya Sharma"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-600 focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700">Email Address</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">Password</label>
                <input
                  type="password"
                  required
                  minLength={authMode === 'admin-setup' ? 10 : authMode === 'register' ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={authMode === 'admin-setup' ? 'Minimum 10 characters' : 'Minimum 8 characters'}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-600 focus:outline-none"
                />
              </div>

              {authMode === 'register' && (
                <>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">Profile Track</label>
                    <select
                      value={careerGoal}
                      onChange={(e) => setCareerGoal(e.target.value as typeof careerGoal)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      <option value="FRESHER">Fresher / Graduate</option>
                      <option value="STUDENT">College Student / Internships</option>
                      <option value="EXPERIENCED">Experienced Professional</option>
                      <option value="GOVERNMENT_ASPIRANT">Government / PSU Aspirant</option>
                    </select>
                  </div>

                  <label className="flex items-start gap-2.5 text-xs text-slate-600">
                    <input
                      type="checkbox"
                      checked={aiConsent}
                      onChange={(e) => setAiConsent(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300"
                    />
                    <span>
                      I consent to private server-side AI processing of my uploaded resume for skill extraction,
                      matching, and resume optimization.
                    </span>
                  </label>
                </>
              )}

              {authMode === 'admin-setup' && requiresAdminSecret && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Admin Bootstrap Passcode
                  </label>
                  <input
                    type="password"
                    required
                    value={bootstrapSecret}
                    onChange={(e) => setBootstrapSecret(e.target.value)}
                    placeholder="Configured ADMIN_BOOTSTRAP_SECRET"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60 cursor-pointer"
              >
                <Lock className="h-4 w-4" />
                {submitting
                  ? 'Authenticating...'
                  : authMode === 'login'
                    ? 'Sign In'
                    : authMode === 'register'
                      ? 'Create Account'
                      : 'Initialize Super Admin'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
