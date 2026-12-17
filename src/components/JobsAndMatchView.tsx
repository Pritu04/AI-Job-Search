import React, { useEffect, useState } from 'react';
import {
  Bookmark,
  Briefcase,
  ExternalLink,
  Globe,
  RefreshCw,
  Search,
  Sparkles,
  Target,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { JobWithMatch, PortalSearchSummary } from '../shared/types';

const PORTAL_OPTIONS = [
  'Naukri.com',
  'LinkedIn',
  'Indeed India',
  'Foundit',
  'Wellfound',
  'NCS',
  'Internshala',
];

interface JobsAndMatchViewProps {
  mode: 'jobs' | 'matches' | 'saved';
  onOpenStudioForJob: (jobId: string) => void;
  onOpenInterviewForJob: (jobId: string) => void;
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

export const JobsAndMatchView: React.FC<JobsAndMatchViewProps> = ({
  mode,
  onOpenStudioForJob,
  onOpenInterviewForJob,
  onNotify,
}) => {
  const [jobs, setJobs] = useState<JobWithMatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [collecting, setCollecting] = useState(false);
  const [discoveringPortals, setDiscoveringPortals] = useState(false);
  const [matchingBatch, setMatchingBatch] = useState(false);
  const [scoringJobId, setScoringJobId] = useState<string | null>(null);

  const [selectedPortals, setSelectedPortals] = useState<string[]>([
    'Naukri.com',
    'LinkedIn',
  ]);
  const [portalRole, setPortalRole] = useState('');
  const [portalCity, setPortalCity] = useState('');
  const [portalSummary, setPortalSummary] = useState<PortalSearchSummary | null>(null);

  const [query, setQuery] = useState('');
  const [stateFilter, setStateFilter] = useState('ALL');
  const [workModeFilter, setWorkModeFilter] = useState('ALL');
  const [sectorFilter, setSectorFilter] = useState('ALL');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [expFilter, setExpFilter] = useState('ALL');
  const [matchResumeOnly, setMatchResumeOnly] = useState(true);
  const [resumeSkillsSummary, setResumeSkillsSummary] = useState<{
    hasResume: boolean;
    technicalSkills: string[];
    suggestedRoles: string[];
  } | null>(null);

  const [selectedJob, setSelectedJob] = useState<JobWithMatch | null>(null);

  const loadJobs = async (overrideQuery?: string, overrideForResume?: boolean) => {
    setLoading(true);
    try {
      const effectiveQuery = overrideQuery !== undefined ? overrideQuery : query;
      const effectiveForResume =
        overrideForResume !== undefined ? overrideForResume : matchResumeOnly;

      const params = new URLSearchParams();
      if (effectiveQuery.trim()) params.set('q', effectiveQuery.trim());
      if (stateFilter !== 'ALL') params.set('state', stateFilter);
      if (workModeFilter !== 'ALL') params.set('workMode', workModeFilter);
      if (sectorFilter !== 'ALL') params.set('sector', sectorFilter);
      if (categoryFilter !== 'ALL') params.set('category', categoryFilter);
      if (expFilter !== 'ALL') params.set('experienceLevel', expFilter);
      if (mode !== 'saved' && effectiveForResume) {
        params.set('forResume', '1');
      }
      if (mode === 'matches' || effectiveForResume) {
        params.set('sort', 'match');
      }

      const res = await apiFetch<{
        jobs: JobWithMatch[];
        resumeSkillsSummary?: {
          hasResume: boolean;
          technicalSkills: string[];
          suggestedRoles: string[];
        };
      }>(`/api/jobs?${params.toString()}`);

      if (res.resumeSkillsSummary) {
        setResumeSkillsSummary(res.resumeSkillsSummary);
      }

      let list = res.jobs;
      if (mode === 'saved') {
        list = list.filter((j) => j.isSaved);
      }
      setJobs(list);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to load jobs');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadJobs();
  }, [mode, stateFilter, workModeFilter, sectorFilter, categoryFilter, expFilter, matchResumeOnly]);

  const handleCollectJobs = async () => {
    setCollecting(true);
    try {
      const res = await apiFetch<{ results: Array<{ sourceName: string; inserted: number }> }>(
        '/api/jobs/collect',
        { method: 'POST' },
      );
      const totalNew = res.results.reduce((sum, r) => sum + (r.inserted || 0), 0);
      onNotify('success', `Job sync complete (${totalNew} new openings added from authorized feeds)`);
      await loadJobs();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Job collection failed');
    } finally {
      setCollecting(false);
    }
  };

  const togglePortal = (portal: string) => {
    setSelectedPortals((prev) =>
      prev.includes(portal) ? prev.filter((p) => p !== portal) : [...prev, portal],
    );
  };

  const handleDiscoverFromResume = async () => {
    setDiscoveringPortals(true);
    try {
      const res = await apiFetch<PortalSearchSummary>('/api/jobs/discover-from-resume', {
        method: 'POST',
        body: JSON.stringify({
          portals: selectedPortals.length ? selectedPortals : PORTAL_OPTIONS,
          preferredRole: portalRole.trim() || undefined,
          preferredLocation: portalCity.trim() || undefined,
        }),
      });
      setPortalSummary(res);
      onNotify(
        'success',
        `Found ${res.discoveredJobs.length} matching jobs across ${res.portalsQueried.join(', ')}`,
      );
      if (!matchResumeOnly) {
        setMatchResumeOnly(true);
      } else {
        await loadJobs(undefined, true);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Portal discovery failed');
    } finally {
      setDiscoveringPortals(false);
    }
  };

  const handleBatchMatch = async () => {
    setMatchingBatch(true);
    try {
      const res = await apiFetch<{ count: number }>('/api/jobs/matches/refresh-batch', {
        method: 'POST',
      });
      onNotify('success', `AI scored ${res.count} active jobs against your primary resume`);
      await loadJobs();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Batch AI match failed');
    } finally {
      setMatchingBatch(false);
    }
  };

  const handleScoreSingleJob = async (jobId: string) => {
    setScoringJobId(jobId);
    try {
      const res = await apiFetch<{ match: JobWithMatch['match'] }>(`/api/jobs/${jobId}/match`, {
        method: 'POST',
      });
      setJobs((prev) =>
        prev.map((j) => (j.id === jobId ? { ...j, match: res.match } : j)),
      );
      if (selectedJob?.id === jobId) {
        setSelectedJob({ ...selectedJob, match: res.match });
      }
      onNotify('success', `Match score calculated: ${res.match?.overallScore ?? 0}%`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to score job');
    } finally {
      setScoringJobId(null);
    }
  };

  const handleToggleSave = async (jobId: string) => {
    try {
      const res = await apiFetch<{ saved: boolean }>(`/api/jobs/${jobId}/save`, {
        method: 'POST',
      });
      setJobs((prev) =>
        prev
          .map((j) =>
            j.id === jobId
              ? { ...j, isSaved: res.saved, applicationStatus: res.saved ? ('SAVED' as const) : null }
              : j,
          )
          .filter((j) => (mode === 'saved' ? j.isSaved : true)),
      );
      onNotify('success', res.saved ? 'Job saved to Application Tracker' : 'Removed from Saved Jobs');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save job');
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Controls */}
      <div className="flex flex-col justify-between gap-4 rounded-xl border border-slate-200 bg-white p-5 sm:flex-row sm:items-center">
        <div>
          <h2 className="font-display text-lg font-bold text-slate-900">
            {mode === 'matches'
              ? 'AI Job Compatibility Matches'
              : mode === 'saved'
                ? 'Saved Jobs'
                : 'AI JobSearch — India & Top Portals'}
          </h2>
          <p className="text-sm text-slate-600">
            {mode === 'matches'
              ? 'Weighted compatibility: 40% Skills · 20% Experience · 15% Role · 10% Education · 10% Location · 5% Salary'
              : 'Real, verified openings fetched directly from Naukri.com and LinkedIn matching your resume & technical skills.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleCollectJobs}
            disabled={collecting}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${collecting ? 'animate-spin' : ''}`} />
            {collecting ? 'Syncing Portals...' : 'Sync Naukri & LinkedIn'}
          </button>
          <button
            type="button"
            onClick={handleBatchMatch}
            disabled={matchingBatch}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Target className="h-3.5 w-3.5" />
            {matchingBatch ? 'Scoring Matches...' : 'Score Saved Jobs'}
          </button>
        </div>
      </div>

      {/* Live Job Portal Finder (Mostly Naukri.com & LinkedIn) */}
      {mode !== 'saved' && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-5">
          <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
            <div>
              <div className="flex items-center gap-2">
                <Globe className="h-4 w-4 text-indigo-700" />
                <h3 className="font-display text-sm font-bold text-slate-900">
                  Live Job Portal Finder (Naukri.com &amp; LinkedIn)
                </h3>
              </div>
              <p className="mt-1 text-xs text-slate-600">
                Fetches real, live job openings mostly from Naukri.com and LinkedIn matching your resume skills with direct apply links.
              </p>
            </div>
            <button
              type="button"
              onClick={handleDiscoverFromResume}
              disabled={discoveringPortals}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Sparkles className="h-4 w-4" />
              {discoveringPortals ? 'Searching Portals...' : 'Find Jobs From My Resume'}
            </button>
          </div>

          {resumeSkillsSummary && resumeSkillsSummary.technicalSkills.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-semibold text-slate-700">
                Detected Technical Skills:
              </span>
              {resumeSkillsSummary.technicalSkills.slice(0, 12).map((skill) => (
                <button
                  key={skill}
                  type="button"
                  onClick={() => {
                    const nextQ = query.trim().toLowerCase() === skill.toLowerCase() ? '' : skill;
                    setQuery(nextQ);
                    loadJobs(nextQ);
                  }}
                  title={`Filter jobs by ${skill}`}
                  className={`rounded-md border px-2 py-0.5 text-xs font-medium transition-colors cursor-pointer ${
                    query.trim().toLowerCase() === skill.toLowerCase()
                      ? 'border-indigo-600 bg-indigo-600 text-white'
                      : 'border-indigo-200 bg-white text-indigo-800 hover:border-indigo-400'
                  }`}
                >
                  {skill}
                </button>
              ))}
            </div>
          )}

          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-12">
            <input
              type="text"
              value={portalRole}
              onChange={(e) => setPortalRole(e.target.value)}
              placeholder="Target role (optional — auto-detected from your resume)"
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs md:col-span-4"
            />
            <input
              type="text"
              value={portalCity}
              onChange={(e) => setPortalCity(e.target.value)}
              placeholder="Preferred city (e.g., Bengaluru, Pune, Mumbai, Remote)"
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs md:col-span-3"
            />
            <div className="flex flex-wrap items-center gap-1.5 md:col-span-5">
              {PORTAL_OPTIONS.map((portal) => {
                const active = selectedPortals.includes(portal);
                return (
                  <button
                    key={portal}
                    type="button"
                    onClick={() => togglePortal(portal)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? 'border-indigo-600 bg-indigo-600 text-white'
                        : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {portal}
                  </button>
                );
              })}
            </div>
          </div>

          {portalSummary && (
            <div className="mt-4 space-y-3 border-t border-indigo-200 pt-4">
              <p className="text-xs font-medium text-slate-700">
                Searched for{' '}
                <span className="font-semibold text-slate-900">
                  {portalSummary.searchedRoles.join(', ')}
                </span>{' '}
                in{' '}
                <span className="font-semibold text-slate-900">
                  {portalSummary.searchedLocation}
                </span>{' '}
                · Added{' '}
                <span className="font-mono font-semibold text-indigo-700">
                  {portalSummary.discoveredJobs.length}
                </span>{' '}
                portal listings below.
              </p>
              {portalSummary.note && (
                <p className="text-xs text-slate-600">{portalSummary.note}</p>
              )}

              {portalSummary.portalQuickLinks.length > 0 && (
                <div>
                  <p className="text-xs font-semibold text-slate-700">
                    Direct Live Portal Search Links (Pre-filled from Resume):
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {portalSummary.portalQuickLinks.map((ql) => (
                      <a
                        key={ql.portal}
                        href={ql.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:border-indigo-400 hover:text-indigo-700"
                      >
                        <span>{ql.label}</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Filters */}
      {mode !== 'saved' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            loadJobs();
          }}
          className="space-y-3 rounded-xl border border-slate-200 bg-white p-4"
        >
          <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
            <div className="relative md:col-span-4">
              <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Role, skill, company (Java, Python, Data Analyst...)"
                className="w-full rounded-lg border border-slate-300 py-2 pr-3 pl-9 text-sm"
              />
            </div>
            <select
              value={stateFilter}
              onChange={(e) => setStateFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs md:col-span-2"
            >
              {INDIAN_STATES.map((s) => (
                <option key={s} value={s}>
                  {s === 'ALL' ? 'All India States' : s}
                </option>
              ))}
            </select>
            <select
              value={workModeFilter}
              onChange={(e) => setWorkModeFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs md:col-span-2"
            >
              <option value="ALL">All Work Modes</option>
              <option value="REMOTE">Remote</option>
              <option value="WFH">Work From Home</option>
              <option value="HYBRID">Hybrid</option>
              <option value="ONSITE">Onsite</option>
            </select>
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs md:col-span-1"
            >
              <option value="ALL">IT + Non-IT</option>
              <option value="IT">IT Jobs</option>
              <option value="NON_IT">Non-IT</option>
            </select>
            <select
              value={sectorFilter}
              onChange={(e) => setSectorFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs md:col-span-1"
            >
              <option value="ALL">Sector</option>
              <option value="PRIVATE">Private</option>
              <option value="GOVERNMENT">Govt</option>
            </select>
            <select
              value={expFilter}
              onChange={(e) => setExpFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs md:col-span-1"
            >
              <option value="ALL">Level</option>
              <option value="INTERNSHIP">Internship</option>
              <option value="FRESHER">Fresher</option>
              <option value="EXPERIENCED">Experienced</option>
            </select>
            <button
              type="submit"
              className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 md:col-span-1 cursor-pointer"
            >
              Filter
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5 text-xs">
            <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-slate-700">
              <input
                type="checkbox"
                checked={matchResumeOnly}
                onChange={(e) => setMatchResumeOnly(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-indigo-600"
              />
              <span>Only show jobs matching my Resume &amp; Technical Skills (sorted by best fit)</span>
            </label>
            {query.trim() && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  loadJobs('');
                }}
                className="font-semibold text-indigo-700 hover:underline cursor-pointer"
              >
                Clear Search
              </button>
            )}
          </div>
        </form>
      )}

      {/* Results */}
      {loading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-44 animate-pulse rounded-xl border border-slate-200 bg-white" />
          ))}
        </div>
      ) : jobs.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-12 text-center">
          <Briefcase className="mx-auto h-9 w-9 text-slate-400" />
          <p className="mt-3 text-sm font-medium text-slate-700">
            {mode === 'saved'
              ? 'You have not saved any jobs yet.'
              : 'No matching jobs found for these filters.'}
          </p>
          {mode !== 'saved' && matchResumeOnly && (
            <button
              type="button"
              onClick={() => setMatchResumeOnly(false)}
              className="mt-3 rounded-lg border border-slate-300 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Show All Active Jobs
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {jobs.map((job) => (
            <div
              key={job.id}
              className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5"
            >
              <div>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h3 className="font-display text-base font-semibold text-slate-900">
                      {job.title}
                    </h3>
                    <p className="mt-0.5 text-sm font-medium text-slate-700">{job.company}</p>
                  </div>
                  {job.match ? (
                    <div className="text-right shrink-0">
                      <span className="text-xs text-slate-500">AI Fit</span>
                      <p
                        className={`font-mono text-lg font-bold tabular-nums ${
                          job.match.overallScore >= 75
                            ? 'text-emerald-700'
                            : job.match.overallScore >= 55
                              ? 'text-indigo-700'
                              : 'text-amber-700'
                        }`}
                      >
                        {job.match.overallScore}%
                      </p>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleScoreSingleJob(job.id)}
                      disabled={scoringJobId === job.id}
                      className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {scoringJobId === job.id ? 'Scoring...' : 'Calculate Match'}
                    </button>
                  )}
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span>{job.locationDisplay}</span>
                  <span aria-hidden="true">·</span>
                  <span>{job.workMode}</span>
                  <span aria-hidden="true">·</span>
                  <span>{job.experienceLevel}</span>
                  <span aria-hidden="true">·</span>
                  <span>{job.sourceName}</span>
                </div>

                {job.match && (
                  <div className="mt-3 border-t border-slate-100 pt-3 text-xs">
                    <p className="text-slate-700">
                      <span className="font-semibold text-emerald-700">Matching:</span>{' '}
                      {job.match.matchingSkills.slice(0, 5).join(', ') || 'General alignment'}
                    </p>
                    {job.match.missingSkills.length > 0 && (
                      <p className="mt-1 text-slate-600">
                        <span className="font-semibold text-amber-700">Missing:</span>{' '}
                        {job.match.missingSkills.slice(0, 4).join(', ')}
                      </p>
                    )}
                  </div>
                )}
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs">
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setSelectedJob(job)}
                    className="font-semibold text-slate-800 hover:text-indigo-700 cursor-pointer"
                  >
                    Breakdown &amp; JD
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenStudioForJob(job.id)}
                    className="inline-flex items-center gap-1 font-semibold text-indigo-700 hover:text-indigo-900 cursor-pointer"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Customize Resume
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenInterviewForJob(job.id)}
                    className="font-semibold text-slate-700 hover:text-slate-900 cursor-pointer"
                  >
                    Interview Prep
                  </button>
                </div>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => handleToggleSave(job.id)}
                    className={`inline-flex items-center gap-1 font-semibold cursor-pointer ${
                      job.isSaved ? 'text-indigo-700' : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    <Bookmark className="h-3.5 w-3.5" />
                    {job.isSaved ? 'Saved' : 'Save'}
                  </button>
                  <a
                    href={job.originalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-semibold text-slate-800 hover:text-indigo-700"
                  >
                    Apply
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Detailed Match Breakdown & JD Modal */}
      {selectedJob && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <div className="max-h-[88vh] w-full max-w-3xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <h3 className="font-display text-xl font-bold text-slate-900">
                  {selectedJob.title}
                </h3>
                <p className="mt-1 text-sm text-slate-600">
                  {selectedJob.company} · {selectedJob.locationDisplay} · {selectedJob.salaryDisplay}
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

            {selectedJob.match ? (
              <div className="mt-5 space-y-4 rounded-xl border border-slate-200 bg-slate-50 p-5">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h4 className="font-display text-sm font-bold text-slate-900">
                      Explainable Compatibility Breakdown
                    </h4>
                    <p className="text-xs text-slate-600">{selectedJob.match.aiRecommendation}</p>
                  </div>
                  <div className="font-mono text-2xl font-bold tabular-nums text-indigo-700">
                    {selectedJob.match.overallScore}%
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 text-xs">
                  <div className="rounded-lg bg-white p-3 border border-slate-200">
                    <span className="text-slate-500">Skills (40%)</span>
                    <p className="mt-1 font-mono text-base font-semibold tabular-nums">
                      {selectedJob.match.skillsScore}%
                    </p>
                  </div>
                  <div className="rounded-lg bg-white p-3 border border-slate-200">
                    <span className="text-slate-500">Experience (20%)</span>
                    <p className="mt-1 font-mono text-base font-semibold tabular-nums">
                      {selectedJob.match.experienceScore}%
                    </p>
                  </div>
                  <div className="rounded-lg bg-white p-3 border border-slate-200">
                    <span className="text-slate-500">Job Role (15%)</span>
                    <p className="mt-1 font-mono text-base font-semibold tabular-nums">
                      {selectedJob.match.roleScore}%
                    </p>
                  </div>
                  <div className="rounded-lg bg-white p-3 border border-slate-200">
                    <span className="text-slate-500">Education (10%)</span>
                    <p className="mt-1 font-mono text-base font-semibold tabular-nums">
                      {selectedJob.match.educationScore}%
                    </p>
                  </div>
                  <div className="rounded-lg bg-white p-3 border border-slate-200">
                    <span className="text-slate-500">Location (10%)</span>
                    <p className="mt-1 font-mono text-base font-semibold tabular-nums">
                      {selectedJob.match.locationScore}%
                    </p>
                  </div>
                  <div className="rounded-lg bg-white p-3 border border-slate-200">
                    <span className="text-slate-500">Salary Fit (5%)</span>
                    <p className="mt-1 font-mono text-base font-semibold tabular-nums">
                      {selectedJob.match.salaryScore}%
                    </p>
                  </div>
                </div>

                <div className="space-y-2 text-xs text-slate-700">
                  <p>
                    <strong className="text-emerald-700">Matching Skills:</strong>{' '}
                    {selectedJob.match.matchingSkills.join(', ') || 'None explicitly matched'}
                  </p>
                  <p>
                    <strong className="text-amber-700">Missing Skills:</strong>{' '}
                    {selectedJob.match.missingSkills.join(', ') || 'None'}
                  </p>
                  <p>
                    <strong className="text-slate-800">Unverified Skills (not assumed absent):</strong>{' '}
                    {selectedJob.match.unverifiedSkills.join(', ') || 'None'}
                  </p>
                  <p>
                    <strong>Experience:</strong> {selectedJob.match.experienceCompatibility} ·{' '}
                    <strong>Education:</strong> {selectedJob.match.educationCompatibility} ·{' '}
                    <strong>Location:</strong> {selectedJob.match.locationCompatibility}
                  </p>
                </div>
              </div>
            ) : (
              <div className="mt-5 flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 p-4">
                <p className="text-sm text-slate-700">
                  Run AI compatibility scoring to compare your resume against this job description.
                </p>
                <button
                  type="button"
                  onClick={() => handleScoreSingleJob(selectedJob.id)}
                  className="rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
                >
                  Calculate Match
                </button>
              </div>
            )}

            <div className="mt-5">
              <h4 className="font-display text-sm font-bold text-slate-900">Job Description</h4>
              <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-slate-700">
                {selectedJob.description}
              </p>
            </div>

            <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
              <p className="text-xs text-slate-500">
                Candidate review required: AI JobSearch India never auto-submits applications.
              </p>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    const id = selectedJob.id;
                    setSelectedJob(null);
                    onOpenStudioForJob(id);
                  }}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 cursor-pointer"
                >
                  Optimize Resume for Role
                </button>
                <a
                  href={selectedJob.originalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                >
                  Apply on Source Site
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
