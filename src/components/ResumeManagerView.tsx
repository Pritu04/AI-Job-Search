import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Briefcase,
  CheckCircle2,
  Download,
  FileText,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiFetch, downloadAuthenticatedFile } from '../lib/api';
import type { CustomizedResumeVersion, ParsedResumeData, ResumeRecord } from '../shared/types';

interface AtsUpgradeResult {
  versionId: string;
  versionName: string;
  beforeAtsScore: number;
  afterAtsScore: number;
  appliedImprovements: string[];
  atsFriendlyData: ParsedResumeData;
  diffSummary: CustomizedResumeVersion['diffSummary'];
}

interface ResumeManagerViewProps {
  onNavigateToJobs?: () => void;
  onNotify: (type: 'success' | 'error', msg: string) => void;
}

export const ResumeManagerView: React.FC<ResumeManagerViewProps> = ({
  onNavigateToJobs,
  onNotify,
}) => {
  const [resumes, setResumes] = useState<ResumeRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [optimizingAts, setOptimizingAts] = useState(false);
  const [saving, setSaving] = useState(false);

  const [targetRoleInput, setTargetRoleInput] = useState('');
  const [atsUpgrade, setAtsUpgrade] = useState<AtsUpgradeResult | null>(null);
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pastedTitle, setPastedTitle] = useState('');
  const [pastedText, setPastedText] = useState('');

  const [editTitle, setEditTitle] = useState('');
  const [editData, setEditData] = useState<ParsedResumeData | null>(null);

  const loadResumes = async (focusId?: string) => {
    setLoading(true);
    try {
      const res = await apiFetch<{ resumes: ResumeRecord[] }>('/api/resumes');
      setResumes(res.resumes);
      const target =
        res.resumes.find((r) => r.id === (focusId ?? selectedId)) ?? res.resumes[0] ?? null;
      if (target) {
        setSelectedId(target.id);
        setEditTitle(target.title);
        setEditData(target.parsedData);
        setTargetRoleInput(target.aiAnalysis?.suggestedJobRoles?.[0] ?? '');
      } else {
        setSelectedId(null);
        setEditData(null);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to load resumes');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadResumes();
  }, []);

  const selectedResume = resumes.find((r) => r.id === selectedId) ?? null;

  const handleSelectResume = (r: ResumeRecord) => {
    setSelectedId(r.id);
    setEditTitle(r.title);
    setEditData(r.parsedData);
    setTargetRoleInput(r.aiAnalysis?.suggestedJobRoles?.[0] ?? '');
    setAtsUpgrade(null);
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      onNotify('error', 'Resume file exceeds the 5MB size limit.');
      e.target.value = '';
      return;
    }

    setUploading(true);
    setAtsUpgrade(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append(
        'title',
        file.name.replace(/\.(pdf|docx?|html?|png|jpe?g|webp|txt)$/i, ''),
      );

      const body = await apiFetch<{ resume?: ResumeRecord; error?: string }>('/api/resumes/upload', {
        method: 'POST',
        body: formData,
      });
      if (!body.resume) {
        throw new Error(body.error || 'Resume upload failed');
      }
      onNotify('success', 'Resume uploaded and audited for ATS friendliness');
      await loadResumes(body.resume.id);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handlePasteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pastedText.trim().length < 60) {
      onNotify('error', 'Please paste at least 60 characters of your resume text.');
      return;
    }
    setUploading(true);
    setAtsUpgrade(null);
    try {
      const body = await apiFetch<{ resume?: ResumeRecord; error?: string }>('/api/resumes/from-text', {
        method: 'POST',
        body: JSON.stringify({
          title: pastedTitle.trim() || undefined,
          rawText: pastedText.trim(),
        }),
      });
      if (!body.resume) {
        throw new Error(body.error || 'Failed to analyze pasted resume');
      }
      setShowPasteBox(false);
      setPastedTitle('');
      setPastedText('');
      onNotify('success', 'Pasted resume analyzed and audited for ATS friendliness');
      await loadResumes(body.resume.id);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to analyze pasted resume');
    } finally {
      setUploading(false);
    }
  };

  const handleSaveParsed = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedResume || !editData) return;
    setSaving(true);
    try {
      const res = await apiFetch<{ resume: ResumeRecord }>(`/api/resumes/${selectedResume.id}`, {
        method: 'PUT',
        body: JSON.stringify({ title: editTitle, parsedData: editData }),
      });
      setResumes((prev) => prev.map((r) => (r.id === res.resume.id ? res.resume : r)));
      onNotify('success', 'Edited resume details saved');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to save resume');
    } finally {
      setSaving(false);
    }
  };

  const handleReanalyze = async () => {
    if (!selectedResume) return;
    setAnalyzing(true);
    try {
      const res = await apiFetch<{
        aiAnalysis: ResumeRecord['aiAnalysis'];
        parsedData?: ParsedResumeData;
      }>(`/api/resumes/${selectedResume.id}/analyze`, { method: 'POST' });
      setResumes((prev) =>
        prev.map((r) =>
          r.id === selectedResume.id
            ? {
                ...r,
                aiAnalysis: res.aiAnalysis,
                parsedData: res.parsedData ?? r.parsedData,
              }
            : r,
        ),
      );
      if (res.parsedData) {
        setEditData(res.parsedData);
      }
      onNotify('success', 'ATS compatibility audit refreshed');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'AI analysis failed');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleMakeAtsFriendly = async () => {
    if (!selectedResume) return;
    setOptimizingAts(true);
    try {
      const res = await apiFetch<AtsUpgradeResult>(
        `/api/resumes/${selectedResume.id}/make-ats-friendly`,
        {
          method: 'POST',
          body: JSON.stringify({ targetRole: targetRoleInput.trim() || undefined }),
        },
      );
      setAtsUpgrade(res);
      onNotify(
        'success',
        `ATS-friendly resume ready (${res.beforeAtsScore}% → ${res.afterAtsScore}%)`,
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to optimize resume for ATS');
    } finally {
      setOptimizingAts(false);
    }
  };

  const handleSetPrimary = async (id: string) => {
    try {
      await apiFetch(`/api/resumes/${id}/primary`, { method: 'POST' });
      onNotify('success', 'Primary resume updated');
      await loadResumes(id);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to set primary');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiFetch(`/api/resumes/${id}`, { method: 'DELETE' });
      onNotify('success', 'Resume removed');
      await loadResumes();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const atsScore =
    selectedResume?.aiAnalysis?.atsBreakdown?.overallAtsScore ??
    selectedResume?.aiAnalysis?.atsReadabilityScore ??
    null;

  const breakdown = selectedResume?.aiAnalysis?.atsBreakdown;

  return (
    <div className="space-y-6">
      {/* Upload Bar */}
      <div className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-900">
              Previous Resume Analyzer &amp; ATS-Friendly Builder
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Upload your existing resume (PDF, DOCX, HTML, TXT, or resume photo/scan up to 5MB) or paste text to get an ATS percentage audit and convert it into an ATS-friendly format.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowPasteBox((v) => !v)}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap cursor-pointer"
            >
              <FileText className="h-4 w-4" />
              <span>{showPasteBox ? 'Close Text Box' : 'Paste Resume Text'}</span>
            </button>
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 whitespace-nowrap">
              <Upload className="h-4 w-4" />
              <span>{uploading ? 'Analyzing Resume...' : 'Upload Resume'}</span>
              <input
                type="file"
                accept=".pdf,.docx,.doc,.html,.htm,.txt,.png,.jpg,.jpeg,.webp,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/html,text/plain,image/png,image/jpeg,image/webp"
                disabled={uploading}
                onChange={handleFileUpload}
                className="hidden"
              />
            </label>
          </div>
        </div>

        {showPasteBox && (
          <form onSubmit={handlePasteSubmit} className="mt-4 space-y-3 border-t border-slate-200 pt-4">
            <input
              type="text"
              value={pastedTitle}
              onChange={(e) => setPastedTitle(e.target.value)}
              placeholder="Resume title (optional, e.g., Full Stack Developer Resume)"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <textarea
              rows={7}
              value={pastedText}
              onChange={(e) => setPastedText(e.target.value)}
              placeholder="Paste the full text of your resume here (contact details, summary, skills, experience, projects, education)..."
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="submit"
                disabled={uploading}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {uploading ? 'Analyzing...' : 'Analyze & Calculate ATS Score'}
              </button>
            </div>
          </form>
        )}
      </div>

      {loading ? (
        <div className="h-64 animate-pulse rounded-xl border border-slate-200 bg-white" />
      ) : resumes.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-12 text-center">
          <FileText className="mx-auto h-10 w-10 text-slate-400" />
          <h3 className="mt-3 font-display text-base font-semibold text-slate-900">
            No resumes uploaded yet
          </h3>
          <p className="mt-1 text-sm text-slate-600">
            Upload your previous PDF, DOCX, or image resume to calculate its ATS-friendly percentage and search matching jobs on LinkedIn, Naukri, and other portals.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Resume List */}
          <div className="space-y-3 lg:col-span-4">
            {resumes.map((r) => {
              const rAts =
                r.aiAnalysis?.atsBreakdown?.overallAtsScore ??
                r.aiAnalysis?.atsReadabilityScore ??
                null;
              return (
                <div
                  key={r.id}
                  onClick={() => handleSelectResume(r)}
                  className={`cursor-pointer rounded-xl border p-4 transition-colors ${
                    r.id === selectedId
                      ? 'border-indigo-600 bg-indigo-50/40'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-display text-sm font-semibold text-slate-900">{r.title}</p>
                    {r.isPrimary && (
                      <span className="text-xs font-semibold text-indigo-700">Primary</span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    {r.originalFileName} · {Math.round(r.fileSizeBytes / 1024)} KB ·{' '}
                    <span className="font-mono tabular-nums">
                      {rAts !== null ? `${rAts}% ATS` : `${r.completionPercent}% complete`}
                    </span>
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
                    {!r.isPrimary && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSetPrimary(r.id);
                        }}
                        className="font-semibold text-indigo-700 hover:underline cursor-pointer"
                      >
                        Set Primary
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        downloadAuthenticatedFile(
                          `/api/resumes/${r.id}/original`,
                          r.originalFileName,
                        ).catch((err) => onNotify('error', err.message));
                      }}
                      className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Original
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDelete(r.id);
                      }}
                      className="inline-flex items-center gap-1 font-medium text-red-600 hover:text-red-800 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete
                    </button>
                  </div>
                </div>
              );
            })}

            {onNavigateToJobs && (
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-4">
                <p className="font-display text-sm font-bold text-slate-900">
                  Ready to find matching jobs?
                </p>
                <p className="mt-1 text-xs text-slate-600">
                  Use your analyzed resume to discover matching openings across LinkedIn, Naukri, Indeed, Internshala &amp; more.
                </p>
                <button
                  type="button"
                  onClick={onNavigateToJobs}
                  className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
                >
                  <Briefcase className="h-3.5 w-3.5" />
                  Find Portal Jobs From Resume
                </button>
              </div>
            )}
          </div>

          {/* Selected Resume ATS Audit + ATS Upgrade + Editor */}
          {selectedResume && editData && (
            <div className="space-y-6 lg:col-span-8">
              {/* ATS Score & Audit Card */}
              <div className="rounded-xl border border-slate-200 bg-white p-6">
                <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
                  <div>
                    <h3 className="font-display text-base font-bold text-slate-900">
                      ATS-Friendly Resume Score &amp; Audit
                    </h3>
                    <p className="text-xs text-slate-500">
                      Evaluates parser structure, keyword density, measurable impact, and section completeness
                    </p>
                  </div>
                  <div className="flex items-center gap-4">
                    {atsScore !== null && (
                      <div className="text-right">
                        <span className="text-xs text-slate-500">ATS Friendly</span>
                        <p
                          className={`font-mono text-2xl font-bold tabular-nums ${
                            atsScore >= 80
                              ? 'text-emerald-700'
                              : atsScore >= 65
                                ? 'text-indigo-700'
                                : 'text-amber-700'
                          }`}
                        >
                          {atsScore}%
                        </p>
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={handleReanalyze}
                      disabled={analyzing}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${analyzing ? 'animate-spin' : ''}`} />
                      {analyzing ? 'Auditing...' : 'Re-Analyze ATS'}
                    </button>
                  </div>
                </div>

                {selectedResume.aiAnalysis ? (
                  <div className="mt-5 space-y-5">
                    {breakdown && (
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                        {[
                          { label: 'Formatting', value: breakdown.formattingScore },
                          { label: 'Keywords', value: breakdown.keywordScore },
                          { label: 'Impact & Verbs', value: breakdown.impactScore },
                          { label: 'Completeness', value: breakdown.completenessScore },
                        ].map((metric) => (
                          <div
                            key={metric.label}
                            className="rounded-lg border border-slate-200 bg-slate-50 p-3"
                          >
                            <div className="flex items-center justify-between text-xs">
                              <span className="text-slate-600">{metric.label}</span>
                              <span className="font-mono font-bold tabular-nums text-slate-900">
                                {metric.value}%
                              </span>
                            </div>
                            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                              <div
                                className={`h-full rounded-full ${
                                  metric.value >= 80
                                    ? 'bg-emerald-600'
                                    : metric.value >= 65
                                      ? 'bg-indigo-600'
                                      : 'bg-amber-600'
                                }`}
                                style={{ width: `${Math.min(100, Math.max(0, metric.value))}%` }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* ATS Checklist */}
                    {breakdown?.atsChecklist && breakdown.atsChecklist.length > 0 && (
                      <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4">
                        <p className="text-xs font-semibold text-slate-800">
                          ATS Parser Compatibility Checks
                        </p>
                        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                          {breakdown.atsChecklist.map((item, idx) => (
                            <div
                              key={idx}
                              className="flex items-start gap-2 rounded-lg border border-slate-200 bg-white p-2.5 text-xs"
                            >
                              {item.passed ? (
                                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                              ) : (
                                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                              )}
                              <div>
                                <p className="font-semibold text-slate-900">{item.check}</p>
                                <p className="mt-0.5 text-slate-600">{item.tip}</p>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 text-sm">
                      <div>
                        <p className="text-xs font-semibold text-slate-700">Key Strengths</p>
                        <ul className="mt-2 space-y-1.5 text-xs text-slate-600">
                          {selectedResume.aiAnalysis.strengths.map((s, i) => (
                            <li key={i} className="flex items-start gap-1.5">
                              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                              <span>{s}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div>
                        <p className="text-xs font-semibold text-slate-700">
                          ATS Issues &amp; Improvements Needed
                        </p>
                        <ul className="mt-2 space-y-1.5 text-xs text-slate-600">
                          {(breakdown?.atsIssuesToFix?.length
                            ? breakdown.atsIssuesToFix
                            : selectedResume.aiAnalysis.improvementAreas
                          ).map((s, i) => (
                            <li key={i} className="flex items-start gap-1.5">
                              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                              <span>{s}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div>
                        <p className="text-xs font-semibold text-slate-700">
                          Best-Fit Job Roles in India
                        </p>
                        <p className="mt-1.5 text-xs text-slate-700">
                          {selectedResume.aiAnalysis.suggestedJobRoles.join(' · ') ||
                            'Update skills to discover roles'}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs font-semibold text-slate-700">
                          {breakdown?.recommendedKeywordsToAdd?.length
                            ? 'Optional ATS Keywords (add only if you know them)'
                            : 'Missing Profile Info'}
                        </p>
                        <p className="mt-1.5 text-xs text-slate-600">
                          {breakdown?.recommendedKeywordsToAdd?.length
                            ? breakdown.recommendedKeywordsToAdd.join(', ')
                            : selectedResume.aiAnalysis.missingProfileInformation.join(' · ') ||
                              'All core sections present'}
                        </p>
                      </div>
                    </div>

                    {/* One-Click Make ATS-Friendly Converter */}
                    <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-5">
                      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
                        <div className="flex-1">
                          <h4 className="font-display text-sm font-bold text-slate-900">
                            Convert Previous Resume Into ATS-Friendly Version
                          </h4>
                          <p className="mt-1 text-xs text-slate-600">
                            Standardizes headings, turns passive lines into strong action bullets, and builds a clean single-column ATS PDF &amp; DOCX without inventing fake experience.
                          </p>
                          <div className="mt-3">
                            <label className="block text-xs font-semibold text-slate-700">
                              Target Job Role (optional)
                            </label>
                            <input
                              type="text"
                              value={targetRoleInput}
                              onChange={(e) => setTargetRoleInput(e.target.value)}
                              placeholder="e.g., Full Stack Developer, Data Analyst, Java Backend Engineer"
                              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                            />
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={handleMakeAtsFriendly}
                          disabled={optimizingAts}
                          className="inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Sparkles className="h-4 w-4" />
                          {optimizingAts ? 'Upgrading to ATS Format...' : 'Make Resume ATS-Friendly'}
                        </button>
                      </div>

                      {atsUpgrade && (
                        <div className="mt-5 space-y-4 border-t border-indigo-200 pt-4">
                          <div className="flex flex-wrap items-center justify-between gap-4">
                            <div className="flex items-center gap-3">
                              <div>
                                <span className="text-xs text-slate-500">Previous</span>
                                <p className="font-mono text-lg font-bold tabular-nums text-amber-700">
                                  {atsUpgrade.beforeAtsScore}%
                                </p>
                              </div>
                              <ArrowRight className="h-4 w-4 text-slate-400" />
                              <div>
                                <span className="text-xs text-slate-500">ATS-Friendly</span>
                                <p className="font-mono text-lg font-bold tabular-nums text-emerald-700">
                                  {atsUpgrade.afterAtsScore}%
                                </p>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  downloadAuthenticatedFile(
                                    `/api/studio/versions/${atsUpgrade.versionId}/download?format=pdf`,
                                    `${selectedResume.title}_ATS_Friendly.pdf`,
                                  ).catch((err) => onNotify('error', err.message))
                                }
                                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
                              >
                                <Download className="h-3.5 w-3.5" />
                                Download ATS PDF
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  downloadAuthenticatedFile(
                                    `/api/studio/versions/${atsUpgrade.versionId}/download?format=docx`,
                                    `${selectedResume.title}_ATS_Friendly.docx`,
                                  ).catch((err) => onNotify('error', err.message))
                                }
                                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
                              >
                                <Download className="h-3.5 w-3.5" />
                                Download ATS DOCX
                              </button>
                            </div>
                          </div>

                          <div className="rounded-lg border border-slate-200 bg-white p-3.5 text-xs">
                            <p className="font-semibold text-slate-800">
                              Improvements Applied ({(atsUpgrade.appliedImprovements ?? []).length})
                            </p>
                            <ul className="mt-1.5 space-y-1 text-slate-600">
                              {(atsUpgrade.appliedImprovements ?? []).map((imp, idx) => (
                                <li key={idx} className="flex items-start gap-1.5">
                                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                                  <span>{imp}</span>
                                </li>
                              ))}
                            </ul>
                          </div>

                          {(atsUpgrade.diffSummary?.optimizedBulletPoints ?? []).length > 0 && (
                            <div className="space-y-2">
                              <p className="text-xs font-semibold text-slate-800">
                                Bullet Upgrades (Previous vs ATS-Friendly)
                              </p>
                              {(atsUpgrade.diffSummary?.optimizedBulletPoints ?? []).slice(0, 3).map((b, i) => (
                                <div
                                  key={i}
                                  className="grid grid-cols-1 gap-2 rounded-lg border border-slate-200 bg-white p-3 text-xs md:grid-cols-2"
                                >
                                  <div className="text-slate-500">Before: {b.original}</div>
                                  <div className="font-medium text-slate-900">After: {b.improved}</div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <p className="mt-4 text-sm text-slate-500">
                    Click Re-Analyze ATS to run an ATS compatibility audit.
                  </p>
                )}
              </div>

              {/* Editable Extracted Fields */}
              <form
                onSubmit={handleSaveParsed}
                className="space-y-4 rounded-xl border border-slate-200 bg-white p-6"
              >
                <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                  <h3 className="font-display text-base font-bold text-slate-900">
                    Editable Extracted Information
                  </h3>
                  <button
                    type="submit"
                    disabled={saving}
                    className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
                  >
                    {saving ? 'Saving...' : 'Save Corrections'}
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      Resume Label
                    </label>
                    <input
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">Full Name</label>
                    <input
                      type="text"
                      value={editData.fullName}
                      onChange={(e) => setEditData({ ...editData, fullName: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">Email</label>
                    <input
                      type="text"
                      value={editData.email}
                      onChange={(e) => setEditData({ ...editData, email: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">Phone</label>
                    <input
                      type="text"
                      value={editData.phone}
                      onChange={(e) => setEditData({ ...editData, phone: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-slate-700">Location</label>
                    <input
                      type="text"
                      value={editData.location}
                      onChange={(e) => setEditData({ ...editData, location: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-slate-700">
                      Career Summary
                    </label>
                    <textarea
                      rows={3}
                      value={editData.careerSummary}
                      onChange={(e) => setEditData({ ...editData, careerSummary: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-slate-700">
                      Technical Skills (comma-separated)
                    </label>
                    <input
                      type="text"
                      value={(editData.technicalSkills ?? []).join(', ')}
                      onChange={(e) =>
                        setEditData({
                          ...editData,
                          technicalSkills: e.target.value
                            .split(',')
                            .map((s) => s.trim())
                            .filter(Boolean),
                        })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-slate-700">
                      Soft Skills (comma-separated)
                    </label>
                    <input
                      type="text"
                      value={(editData.softSkills ?? []).join(', ')}
                      onChange={(e) =>
                        setEditData({
                          ...editData,
                          softSkills: e.target.value
                            .split(',')
                            .map((s) => s.trim())
                            .filter(Boolean),
                        })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-slate-700">
                      Certifications (comma-separated)
                    </label>
                    <input
                      type="text"
                      value={(editData.certifications ?? []).join(', ')}
                      onChange={(e) =>
                        setEditData({
                          ...editData,
                          certifications: e.target.value
                            .split(',')
                            .map((s) => s.trim())
                            .filter(Boolean),
                        })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                </div>

                {/* Structured Preview of Experience, Projects, Education */}
                <div className="grid grid-cols-1 gap-4 border-t border-slate-200 pt-4 sm:grid-cols-2 text-xs">
                  <div>
                    <p className="font-semibold text-slate-800">
                      Work Experience ({(editData.workExperience ?? []).length})
                    </p>
                    <ul className="mt-2 space-y-2 text-slate-600">
                      {(editData.workExperience ?? []).map((exp, idx) => (
                        <li key={idx}>
                          <span className="font-semibold text-slate-800">{exp.title}</span> at{' '}
                          {exp.company} ({exp.startDate} – {exp.endDate})
                        </li>
                      ))}
                      {(editData.workExperience ?? []).length === 0 && <li>None extracted</li>}
                    </ul>
                  </div>
                  <div>
                    <p className="font-semibold text-slate-800">
                      Education ({(editData.education ?? []).length}) &amp; Projects (
                      {(editData.projects ?? []).length})
                    </p>
                    <ul className="mt-2 space-y-2 text-slate-600">
                      {(editData.education ?? []).map((edu, idx) => (
                        <li key={idx}>
                          <span className="font-semibold text-slate-800">{edu.degree}</span> —{' '}
                          {edu.institution} ({edu.endYear})
                        </li>
                      ))}
                      {(editData.projects ?? []).map((p, idx) => (
                        <li key={`p-${idx}`}>
                          Project: <span className="font-semibold text-slate-800">{p.name}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </form>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
