import React, { useEffect, useState } from 'react';
import { Download, FileCheck2, Sparkles } from 'lucide-react';
import { apiFetch, downloadAuthenticatedFile } from '../lib/api';
import type {
  CoverLetterRecord,
  CustomizedResumeVersion,
  JobWithMatch,
  ParsedResumeData,
  ResumeRecord,
} from '../shared/types';

interface ResumeStudioAndCoverLetterViewProps {
  mode: 'studio' | 'cover-letter';
  preselectedJobId: string | null;
  onNotify: (type: 'success' | 'error', msg: string) => void;
}

export const ResumeStudioAndCoverLetterView: React.FC<ResumeStudioAndCoverLetterViewProps> = ({
  mode,
  preselectedJobId,
  onNotify,
}) => {
  const [resumes, setResumes] = useState<ResumeRecord[]>([]);
  const [jobs, setJobs] = useState<JobWithMatch[]>([]);
  const [versions, setVersions] = useState<CustomizedResumeVersion[]>([]);
  const [coverLetters, setCoverLetters] = useState<CoverLetterRecord[]>([]);

  const [selectedResumeId, setSelectedResumeId] = useState('');
  const [selectedJobId, setSelectedJobId] = useState(preselectedJobId ?? '');
  const [activeVersion, setActiveVersion] = useState<CustomizedResumeVersion | null>(null);
  const [editCustomData, setEditCustomData] = useState<ParsedResumeData | null>(null);

  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);

  // Cover letter states
  const [clCompany, setClCompany] = useState('');
  const [clJobTitle, setClJobTitle] = useState('');
  const [clJobDesc, setClJobDesc] = useState('');
  const [clTone, setClTone] = useState<'PROFESSIONAL' | 'ENTHUSIASTIC' | 'FORMAL_GOVT'>('PROFESSIONAL');
  const [activeCoverLetter, setActiveCoverLetter] = useState<CoverLetterRecord | null>(null);

  useEffect(() => {
    Promise.all([
      apiFetch<{ resumes: ResumeRecord[] }>('/api/resumes'),
      apiFetch<{ jobs: JobWithMatch[] }>('/api/jobs?sort=match'),
      apiFetch<{ versions: CustomizedResumeVersion[] }>('/api/studio/versions'),
      apiFetch<{ coverLetters: CoverLetterRecord[] }>('/api/studio/cover-letters'),
    ])
      .then(([rRes, jRes, vRes, cRes]) => {
        setResumes(rRes.resumes);
        if (rRes.resumes[0]) setSelectedResumeId(rRes.resumes[0].id);
        setJobs(jRes.jobs);
        const initialJob =
          jRes.jobs.find((j) => j.id === preselectedJobId) ?? jRes.jobs[0] ?? null;
        if (initialJob) {
          setSelectedJobId(initialJob.id);
          setClCompany(initialJob.company);
          setClJobTitle(initialJob.title);
          setClJobDesc(initialJob.description);
        }
        setVersions(vRes.versions);
        if (vRes.versions[0]) {
          setActiveVersion(vRes.versions[0]);
          setEditCustomData(vRes.versions[0].customizedData);
        }
        setCoverLetters(cRes.coverLetters);
        if (cRes.coverLetters[0]) {
          setActiveCoverLetter(cRes.coverLetters[0]);
        }
      })
      .catch((err) => onNotify('error', err.message));
  }, [preselectedJobId]);

  const handleJobSelection = (jobId: string) => {
    setSelectedJobId(jobId);
    const j = jobs.find((item) => item.id === jobId);
    if (j) {
      setClCompany(j.company);
      setClJobTitle(j.title);
      setClJobDesc(j.description);
    }
  };

  const handleCustomizeResume = async () => {
    if (!selectedResumeId || !selectedJobId) {
      onNotify('error', 'Select both a resume and a target job first');
      return;
    }
    setGenerating(true);
    try {
      const res = await apiFetch<{ version: CustomizedResumeVersion }>('/api/studio/customize', {
        method: 'POST',
        body: JSON.stringify({ resumeId: selectedResumeId, jobId: selectedJobId }),
      });
      setVersions((prev) => [res.version, ...prev]);
      setActiveVersion(res.version);
      setEditCustomData(res.version.customizedData);
      onNotify('success', 'Factual job-specific resume version created');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Customization failed');
    } finally {
      setGenerating(false);
    }
  };

  const handleSaveCustomVersion = async () => {
    if (!activeVersion || !editCustomData) return;
    setSaving(true);
    try {
      await apiFetch(`/api/studio/versions/${activeVersion.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          versionName: activeVersion.versionName,
          customizedData: editCustomData,
        }),
      });
      setVersions((prev) =>
        prev.map((v) =>
          v.id === activeVersion.id ? { ...v, customizedData: editCustomData } : v,
        ),
      );
      onNotify('success', 'Customized resume edits saved');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleGenerateCoverLetter = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedResumeId) {
      onNotify('error', 'Please upload a resume first');
      return;
    }
    setGenerating(true);
    try {
      const res = await apiFetch<{ coverLetter: CoverLetterRecord }>(
        '/api/studio/cover-letters/generate',
        {
          method: 'POST',
          body: JSON.stringify({
            resumeId: selectedResumeId,
            resumeVersionId: activeVersion?.id ?? null,
            jobId: selectedJobId || null,
            companyName: clCompany,
            jobTitle: clJobTitle,
            jobDescription: clJobDesc,
            tone: clTone,
          }),
        },
      );
      setCoverLetters((prev) => [res.coverLetter, ...prev]);
      setActiveCoverLetter(res.coverLetter);
      onNotify('success', 'Personalized cover letter generated');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Cover letter generation failed');
    } finally {
      setGenerating(false);
    }
  };

  const handleSaveCoverLetter = async () => {
    if (!activeCoverLetter) return;
    setSaving(true);
    try {
      await apiFetch(`/api/studio/cover-letters/${activeCoverLetter.id}`, {
        method: 'PUT',
        body: JSON.stringify({ content: activeCoverLetter.content }),
      });
      setCoverLetters((prev) =>
        prev.map((c) => (c.id === activeCoverLetter.id ? activeCoverLetter : c)),
      );
      onNotify('success', 'Cover letter edits saved');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  if (mode === 'studio') {
    const baseResume = resumes.find((r) => r.id === (activeVersion?.resumeId ?? selectedResumeId));

    return (
      <div className="space-y-6">
        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <h2 className="font-display text-lg font-bold text-slate-900">
            AI Smart Resume Optimizer
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Reorders projects, aligns keywords, and refines bullet wording for a selected job while preserving 100% factual accuracy (zero invented skills or dates).
          </p>

          <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-12">
            <select
              value={selectedResumeId}
              onChange={(e) => setSelectedResumeId(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm md:col-span-4"
            >
              {resumes.length === 0 && <option value="">Upload a resume first</option>}
              {resumes.map((r) => (
                <option key={r.id} value={r.id}>
                  Base Resume: {r.title}
                </option>
              ))}
            </select>

            <select
              value={selectedJobId}
              onChange={(e) => handleJobSelection(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm md:col-span-5"
            >
              {jobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.title} — {j.company}{j.match ? ` (${j.match.overallScore}% match)` : ''}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={handleCustomizeResume}
              disabled={generating || resumes.length === 0 || jobs.length === 0}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60 md:col-span-3 cursor-pointer"
            >
              <Sparkles className="h-4 w-4" />
              {generating ? 'Optimizing...' : 'Generate Tailored Version'}
            </button>
          </div>
        </div>

        {/* Version Selector + Comparison */}
        {versions.length > 0 && activeVersion && editCustomData && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="space-y-2 lg:col-span-3">
              <p className="text-xs font-semibold text-slate-500">Saved Versions</p>
              {versions.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => {
                    setActiveVersion(v);
                    setEditCustomData(v.customizedData);
                  }}
                  className={`w-full rounded-xl border p-3.5 text-left transition-colors cursor-pointer ${
                    v.id === activeVersion.id
                      ? 'border-indigo-600 bg-indigo-50/40'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <p className="text-sm font-semibold text-slate-900">{v.jobTitle}</p>
                  <p className="text-xs text-slate-500">{v.companyName}</p>
                </button>
              ))}
            </div>

            <div className="space-y-6 lg:col-span-9">
              {/* Diff Summary & Export Actions */}
              <div className="rounded-xl border border-slate-200 bg-white p-6">
                <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
                  <div>
                    <h3 className="font-display text-base font-bold text-slate-900">
                      {activeVersion.versionName}
                    </h3>
                    <p className="text-xs text-slate-500">
                      Highlighted Matched Skills:{' '}
                      {(activeVersion.diffSummary?.highlightedMatchedSkills ?? []).join(', ') || 'Aligned'}
                    </p>
                    {(activeVersion.diffSummary?.atsKeywordNotes ?? []).length > 0 && (
                      <p className="mt-1 text-xs font-medium text-emerald-700">
                        {(activeVersion.diffSummary?.atsKeywordNotes ?? []).slice(-1)[0]}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        downloadAuthenticatedFile(
                          `/api/studio/versions/${activeVersion.id}/download?format=pdf`,
                          `${activeVersion.jobTitle}.pdf`,
                        ).catch((err) => onNotify('error', err.message))
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download PDF
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        downloadAuthenticatedFile(
                          `/api/studio/versions/${activeVersion.id}/download?format=docx`,
                          `${activeVersion.jobTitle}.docx`,
                        ).catch((err) => onNotify('error', err.message))
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download DOCX
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveCustomVersion}
                      disabled={saving}
                      className="rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
                    >
                      {saving ? 'Saving...' : 'Save Edits'}
                    </button>
                  </div>
                </div>

                {/* Original vs Customized Side-by-Side Comparison */}
                <div className="mt-5 grid grid-cols-1 gap-6 md:grid-cols-2">
                  <div>
                    <p className="text-xs font-semibold text-slate-500">
                      Original Career Summary
                    </p>
                    <p className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed text-slate-700">
                      {baseResume?.parsedData.careerSummary || 'Original summary'}
                    </p>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-indigo-700">
                      Tailored Career Summary (Editable)
                    </label>
                    <textarea
                      rows={4}
                      value={editCustomData.careerSummary}
                      onChange={(e) =>
                        setEditCustomData({ ...editCustomData, careerSummary: e.target.value })
                      }
                      className="mt-2 w-full rounded-lg border border-indigo-200 bg-white p-3 text-xs leading-relaxed text-slate-900 focus:border-indigo-600 focus:outline-none"
                    />
                  </div>
                </div>

                {/* Bullet improvements */}
                {(activeVersion.diffSummary?.optimizedBulletPoints ?? []).length > 0 && (
                  <div className="mt-5 border-t border-slate-200 pt-4">
                    <p className="text-xs font-semibold text-slate-700">
                      Refined Wording Comparison
                    </p>
                    <div className="mt-2 space-y-2">
                      {(activeVersion.diffSummary?.optimizedBulletPoints ?? []).slice(0, 4).map((b, idx) => (
                        <div
                          key={idx}
                          className="grid grid-cols-1 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs md:grid-cols-2"
                        >
                          <div className="text-slate-500">Before: {b.original}</div>
                          <div className="font-medium text-slate-900">After: {b.improved}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="mt-5 border-t border-slate-200 pt-4">
                  <label className="block text-xs font-semibold text-slate-700">
                    Prioritized Technical Skills (verified from original resume)
                  </label>
                  <input
                    type="text"
                    value={(editCustomData.technicalSkills ?? []).join(', ')}
                    onChange={(e) =>
                      setEditCustomData({
                        ...editCustomData,
                        technicalSkills: e.target.value.split(',').map((s) => s.trim()).filter(Boolean),
                      })
                    }
                    className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Cover Letter Generator Mode
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      <form
        onSubmit={handleGenerateCoverLetter}
        className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-5"
      >
        <h2 className="font-display text-lg font-bold text-slate-900">Cover Letter Generator</h2>
        <p className="text-xs text-slate-600">
          Generate a tailored cover letter grounded in your resume and target job description.
        </p>

        <div>
          <label className="block text-xs font-semibold text-slate-700">Source Resume</label>
          <select
            value={selectedResumeId}
            onChange={(e) => setSelectedResumeId(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            {resumes.length === 0 && <option value="">Upload a resume first</option>}
            {resumes.map((r) => (
              <option key={r.id} value={r.id}>
                {r.title}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700">Pre-fill From Job</label>
          <select
            value={selectedJobId}
            onChange={(e) => handleJobSelection(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            {jobs.map((j) => (
              <option key={j.id} value={j.id}>
                {j.title} — {j.company}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700">Company</label>
            <input
              type="text"
              required
              value={clCompany}
              onChange={(e) => setClCompany(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700">Job Title</label>
            <input
              type="text"
              required
              value={clJobTitle}
              onChange={(e) => setClJobTitle(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700">Tone</label>
          <select
            value={clTone}
            onChange={(e) => setClTone(e.target.value as typeof clTone)}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            <option value="PROFESSIONAL">Corporate Professional</option>
            <option value="ENTHUSIASTIC">Startup / Growth Enthusiastic</option>
            <option value="FORMAL_GOVT">Formal / Government &amp; PSU</option>
          </select>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700">Job Description</label>
          <textarea
            rows={5}
            required
            value={clJobDesc}
            onChange={(e) => setClJobDesc(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
          />
        </div>

        <button
          type="submit"
          disabled={generating || resumes.length === 0}
          className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60 cursor-pointer"
        >
          {generating ? 'Drafting Cover Letter...' : 'Generate Cover Letter'}
        </button>
      </form>

      <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-7">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
          <div className="flex items-center gap-2">
            <FileCheck2 className="h-4 w-4 text-indigo-600" />
            <h3 className="font-display text-base font-bold text-slate-900">
              {activeCoverLetter
                ? `${activeCoverLetter.jobTitle} — ${activeCoverLetter.companyName}`
                : 'Cover Letter Editor'}
            </h3>
          </div>
          {activeCoverLetter && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  downloadAuthenticatedFile(
                    `/api/studio/cover-letters/${activeCoverLetter.id}/download?format=pdf`,
                    `${activeCoverLetter.jobTitle}_Cover_Letter.pdf`,
                  ).catch((err) => onNotify('error', err.message))
                }
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                PDF
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadAuthenticatedFile(
                    `/api/studio/cover-letters/${activeCoverLetter.id}/download?format=docx`,
                    `${activeCoverLetter.jobTitle}_Cover_Letter.docx`,
                  ).catch((err) => onNotify('error', err.message))
                }
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                DOCX
              </button>
              <button
                type="button"
                onClick={handleSaveCoverLetter}
                disabled={saving}
                className="rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
              >
                {saving ? 'Saving...' : 'Save'}
              </button>
            </div>
          )}
        </div>

        {activeCoverLetter ? (
          <textarea
            rows={16}
            value={activeCoverLetter.content}
            onChange={(e) =>
              setActiveCoverLetter({ ...activeCoverLetter, content: e.target.value })
            }
            className="w-full rounded-lg border border-slate-300 p-4 text-sm leading-relaxed text-slate-800 focus:border-indigo-600 focus:outline-none"
          />
        ) : (
          <p className="py-12 text-center text-sm text-slate-500">
            Select a job and click Generate Cover Letter to draft a personalized letter.
          </p>
        )}

        {coverLetters.length > 1 && (
          <div className="border-t border-slate-200 pt-3">
            <p className="text-xs font-semibold text-slate-500">Previous Cover Letters</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {coverLetters.map((cl) => (
                <button
                  key={cl.id}
                  type="button"
                  onClick={() => setActiveCoverLetter(cl)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer ${
                    cl.id === activeCoverLetter?.id
                      ? 'border-indigo-600 bg-indigo-50 text-indigo-800'
                      : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {cl.jobTitle} · {cl.companyName}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
