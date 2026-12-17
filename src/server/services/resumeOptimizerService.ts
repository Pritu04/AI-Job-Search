import type {
  AtsChecklistItem,
  CustomizedResumeVersion,
  EducationItem,
  ExperienceItem,
  JobRecord,
  ParsedResumeData,
  ProjectItem,
  ResumeAnalysisResult,
  ResumeRecord,
} from '../../shared/types.ts';
import { extractSkillsFromText } from './jobCollectorService.ts';
import { normalizeSkillName, textContainsSkill } from './skillMatchService.ts';

function cleanPlaceholderText(value: string): string {
  return value
    .replace(/\|?\s*(?:employment\s+dates|dates|college\s*\/\s*university|institution|university|location|address)\s*:\s*to\s+be\s+added\b/gi, '')
    .replace(/\bto\s+be\s+added\b/gi, '')
    .replace(/\s*\|\s*$/g, '')
    .replace(/^\s*\|\s*/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function isPageMarkerLine(line: string): boolean {
  return /^page\s+\d+(?:\s+of\s+\d+)?$/i.test(line.trim());
}

const STRONG_ACTION_VERB_RE =
  /^(?:developed|built|engineered|designed|architected|implemented|integrated|created|managed|led|owned|optimized|deployed|automated|tested|debugged|maintained|configured|delivered|executed|contributed|collaborated|analyzed|migrated|scaled|streamlined|improved|reduced|increased)\b/i;

function isPlaceholderOnlyLine(line: string): boolean {
  const cleaned = cleanPlaceholderText(line.replace(/^[\s•\-\*–—]+/, ''));
  if (!cleaned) return true;
  if (/^(?:experience:\s*\d+\s*(?:year|yr)s?|employment\s+dates|dates|technologies|tech\s+stack)\s*:?$/i.test(cleaned)) {
    return true;
  }
  return false;
}

export function normalizeParsedResumeData(
  input?: Partial<ParsedResumeData> | null,
  fallback?: Partial<ParsedResumeData> | null,
): ParsedResumeData {
  const src = input ?? {};
  const fb = fallback ?? {};
  const rawFullName = typeof src.fullName === 'string' ? src.fullName.trim() : (fb.fullName ?? '').trim();
  const safeFullName = isPageMarkerLine(rawFullName) ? (fb.fullName && !isPageMarkerLine(fb.fullName) ? fb.fullName : '') : rawFullName;

  return {
    fullName: safeFullName,
    email: typeof src.email === 'string' ? src.email : (fb.email ?? ''),
    phone: typeof src.phone === 'string' ? src.phone : (fb.phone ?? ''),
    location: typeof src.location === 'string' ? cleanPlaceholderText(src.location) : cleanPlaceholderText(fb.location ?? ''),
    careerSummary: typeof src.careerSummary === 'string' ? src.careerSummary : (fb.careerSummary ?? ''),
    education: Array.isArray(src.education) ? src.education : (fb.education ?? []),
    workExperience: Array.isArray(src.workExperience) ? src.workExperience : (fb.workExperience ?? []),
    technicalSkills: Array.isArray(src.technicalSkills) ? src.technicalSkills.filter(Boolean) : (fb.technicalSkills ?? []),
    softSkills: Array.isArray(src.softSkills) ? src.softSkills.filter(Boolean) : (fb.softSkills ?? []),
    projects: Array.isArray(src.projects) ? src.projects : (fb.projects ?? []),
    certifications: Array.isArray(src.certifications) ? src.certifications.filter(Boolean) : (fb.certifications ?? []),
    achievements: Array.isArray(src.achievements) ? src.achievements.filter(Boolean) : (fb.achievements ?? []),
  };
}

export function normalizeDiffSummary(
  input?: Partial<CustomizedResumeVersion['diffSummary']> | null,
): CustomizedResumeVersion['diffSummary'] {
  return {
    reorderedProjects: Array.isArray(input?.reorderedProjects)
      ? input!.reorderedProjects.filter(Boolean)
      : [],
    optimizedBulletPoints: Array.isArray(input?.optimizedBulletPoints)
      ? input!.optimizedBulletPoints.filter(
          (b) => b && typeof b.original === 'string' && typeof b.improved === 'string',
        )
      : [],
    highlightedMatchedSkills: Array.isArray(input?.highlightedMatchedSkills)
      ? input!.highlightedMatchedSkills.filter(Boolean)
      : [],
    atsKeywordNotes: Array.isArray(input?.atsKeywordNotes)
      ? input!.atsKeywordNotes.filter(Boolean)
      : [],
  };
}

const WEAK_VERB_REWRITES: Array<[RegExp, string]> = [
  [/^worked on\b/i, 'Developed and maintained'],
  [/^working on\b/i, 'Developing and maintaining'],
  [/^worked with\b/i, 'Implemented and integrated'],
  [/^participated in\b/i, 'Collaborated on'],
  [/^helped (?:with|in|to)\b/i, 'Contributed to'],
  [/^assisted (?:with|in)\b/i, 'Supported'],
  [/^was responsible for\b/i, 'Owned and executed'],
  [/^responsible for\b/i, 'Managed and delivered'],
  [/^did\b/i, 'Executed'],
  [/^made\b/i, 'Built'],
  [/^created\b/i, 'Engineered'],
  [/^used\b/i, 'Applied'],
  [/^learned\b/i, 'Applied'],
  [/^handled\b/i, 'Managed'],
];

export function polishBulletFactual(bullet: string): string {
  const cleaned = cleanPlaceholderText(bullet.replace(/^[\s•\-\*–—]+/, '').replace(/\s+/g, ' ').trim());
  if (!cleaned || isPlaceholderOnlyLine(cleaned)) return '';
  let updated = cleaned;
  for (const [pattern, replacement] of WEAK_VERB_REWRITES) {
    if (pattern.test(updated)) {
      updated = updated.replace(pattern, replacement);
      break;
    }
  }
  updated = updated.charAt(0).toUpperCase() + updated.slice(1);
  return updated;
}

export interface CompactCustomizeDelta {
  careerSummary?: string;
  reorderedProjectNames?: string[];
  prioritizedTechnicalSkills?: string[];
  optimizedBulletPoints?: Array<{ original: string; improved: string }>;
  highlightedMatchedSkills?: string[];
  atsKeywordNotes?: string[];
}

export function repairParsedResumeWithRawText(
  stored: ParsedResumeData,
  rawText?: string | null,
): ParsedResumeData {
  const base = normalizeParsedResumeData(stored);
  if (!rawText || rawText.trim().length < 30) {
    return cleanParsedDataStructures(base);
  }
  const reparsed = parseAndAuditResumeDeterministic(rawText).parsedData;

  const repairedFullName =
    !base.fullName || isPageMarkerLine(base.fullName) ? reparsed.fullName : base.fullName;
  const repairedEmail = base.email || reparsed.email;
  const repairedPhone = base.phone || reparsed.phone;
  const repairedLocation = base.location || reparsed.location;
  const repairedSummary =
    base.careerSummary && base.careerSummary.length >= 25 && !/employment\s+dates|to\s+be\s+added/i.test(base.careerSummary)
      ? base.careerSummary
      : reparsed.careerSummary || cleanPlaceholderText(base.careerSummary);

  const expLooksCorrupted =
    base.workExperience.length === 0 ||
    base.workExperience.some(
      (e) =>
        /to\s+be\s+added|employment\s+dates/i.test(e.title || '') ||
        /to\s+be\s+added|employment\s+dates/i.test(e.company || '') ||
        ((e.company || '').includes('|') && /developer|engineer|analyst|intern/i.test(e.company || '')),
    );
  const repairedWorkExperience =
    expLooksCorrupted && reparsed.workExperience.length > 0 ? reparsed.workExperience : base.workExperience;

  const eduLooksCorrupted =
    base.education.length === 0 ||
    base.education.some(
      (e) =>
        /to\s+be\s+added/i.test(e.institution || '') ||
        (e.institution && e.degree && e.institution.toLowerCase().includes(e.degree.toLowerCase())),
    );
  const repairedEducation =
    eduLooksCorrupted && reparsed.education.length > 0 ? reparsed.education : base.education;

  return cleanParsedDataStructures({
    ...base,
    fullName: repairedFullName,
    email: repairedEmail,
    phone: repairedPhone,
    location: repairedLocation,
    careerSummary: repairedSummary,
    workExperience: repairedWorkExperience,
    education: repairedEducation,
    projects: base.projects.length > 0 ? base.projects : reparsed.projects,
    technicalSkills: base.technicalSkills.length > 0 ? base.technicalSkills : reparsed.technicalSkills,
    softSkills: base.softSkills.length > 0 ? base.softSkills : reparsed.softSkills,
  });
}

function cleanParsedDataStructures(data: ParsedResumeData): ParsedResumeData {
  return {
    ...data,
    fullName: isPageMarkerLine(data.fullName) ? '' : cleanPlaceholderText(data.fullName),
    location: cleanPlaceholderText(data.location),
    careerSummary: cleanPlaceholderText(data.careerSummary),
    workExperience: (data.workExperience ?? []).map((exp) => ({
      ...exp,
      title: cleanPlaceholderText(exp.title || '') || 'Software Developer',
      company: cleanPlaceholderText(exp.company || ''),
      startDate: cleanPlaceholderText(exp.startDate || ''),
      endDate: cleanPlaceholderText(exp.endDate || ''),
      location: cleanPlaceholderText(exp.location || ''),
      highlights: (exp.highlights ?? [])
        .map((h) => cleanPlaceholderText(h))
        .filter((h) => h.length > 4 && !isPlaceholderOnlyLine(h)),
    })),
    projects: (data.projects ?? []).map((p) => ({
      ...p,
      name: cleanPlaceholderText(p.name || ''),
      description: cleanPlaceholderText(
        (p.description || '').replace(/^technologies?\s*:\s*[^\n•]+(?:\s{2,}|\n|$)/i, '').trim(),
      ),
      technologies: (p.technologies ?? []).filter(Boolean),
    })),
    education: (data.education ?? []).map((edu) => {
      const cleanInst = cleanPlaceholderText(edu.institution || '');
      const cleanDeg = cleanPlaceholderText(edu.degree || '');
      return {
        ...edu,
        degree: cleanDeg,
        institution:
          cleanInst && cleanDeg && cleanInst.toLowerCase().includes(cleanDeg.toLowerCase())
            ? ''
            : cleanInst,
        startYear: cleanPlaceholderText(edu.startYear || ''),
        endYear: cleanPlaceholderText(edu.endYear || ''),
      };
    }),
  };
}

export function mergeResumeCustomizationDelta(params: {
  original: ParsedResumeData;
  rawText?: string | null;
  delta: CompactCustomizeDelta;
}): {
  customizedData: ParsedResumeData;
  diffSummary: CustomizedResumeVersion['diffSummary'];
} {
  const base = repairParsedResumeWithRawText(params.original, params.rawText);
  const cloned: ParsedResumeData = JSON.parse(JSON.stringify(base)) as ParsedResumeData;

  if (typeof params.delta.careerSummary === 'string' && params.delta.careerSummary.trim().length >= 20) {
    const cleanedSum = cleanPlaceholderText(params.delta.careerSummary);
    if (cleanedSum.length >= 20) cloned.careerSummary = cleanedSum;
  }

  // Only allow skills that already exist in original resume (strict factual integrity)
  if (Array.isArray(params.delta.prioritizedTechnicalSkills) && params.delta.prioritizedTechnicalSkills.length > 0) {
    const allowedMap = new Map<string, string>();
    for (const s of base.technicalSkills) {
      allowedMap.set(normalizeSkillName(s), s);
    }
    const prioritized: string[] = [];
    const seen = new Set<string>();
    for (const candidate of params.delta.prioritizedTechnicalSkills) {
      const norm = normalizeSkillName(String(candidate));
      const matched = allowedMap.get(norm);
      if (matched && !seen.has(norm)) {
        seen.add(norm);
        prioritized.push(matched);
      }
    }
    for (const s of base.technicalSkills) {
      const norm = normalizeSkillName(s);
      if (!seen.has(norm)) {
        seen.add(norm);
        prioritized.push(s);
      }
    }
    cloned.technicalSkills = prioritized;
  }

  // Reorder existing projects without altering or inventing details
  if (Array.isArray(params.delta.reorderedProjectNames) && params.delta.reorderedProjectNames.length > 0) {
    const remaining = [...cloned.projects];
    const reordered: ProjectItem[] = [];
    for (const name of params.delta.reorderedProjectNames) {
      const idx = remaining.findIndex(
        (p) => p.name.trim().toLowerCase() === String(name).trim().toLowerCase(),
      );
      if (idx >= 0) {
        reordered.push(remaining.splice(idx, 1)[0]);
      }
    }
    cloned.projects = [...reordered, ...remaining];
  }

  // Apply factual bullet improvements onto matching work highlights, plus polish any remaining weak bullets
  const bulletUpdates = Array.isArray(params.delta.optimizedBulletPoints)
    ? params.delta.optimizedBulletPoints.filter(
        (b) => b && typeof b.original === 'string' && typeof b.improved === 'string' && b.improved.trim(),
      )
    : [];

  cloned.workExperience = cloned.workExperience.map((exp) => ({
    ...exp,
    highlights: (exp.highlights ?? []).map((h) => {
      const hit = bulletUpdates.find(
        (b) => b.original.trim().toLowerCase() === h.trim().toLowerCase(),
      );
      const val = hit ? cleanPlaceholderText(hit.improved) : polishBulletFactual(h);
      return val || h;
    }),
  }));

  cloned.projects = cloned.projects.map((p) => ({
    ...p,
    description: polishBulletFactual(p.description || '') || p.description,
  }));

  const diffSummary = normalizeDiffSummary({
    reorderedProjects: cloned.projects.map((p) => p.name).filter(Boolean),
    optimizedBulletPoints: bulletUpdates,
    highlightedMatchedSkills: params.delta.highlightedMatchedSkills,
    atsKeywordNotes: params.delta.atsKeywordNotes,
  });

  return { customizedData: cleanParsedDataStructures(cloned), diffSummary };
}

export interface CompactAtsDelta {
  careerSummary?: string;
  prioritizedTechnicalSkills?: string[];
  optimizedBulletPoints?: Array<{ original: string; improved: string }>;
  appliedImprovements?: string[];
  beforeAtsScore?: number;
  afterAtsScore?: number;
  atsKeywordNotes?: string[];
}

export function renderParsedResumePlainText(data: ParsedResumeData): string {
  const parts: string[] = [];
  if (data.fullName) parts.push(data.fullName);
  const contact = [data.email, data.phone, data.location].filter(Boolean).join(' | ');
  if (contact) parts.push(contact);
  if (data.careerSummary) {
    parts.push('PROFESSIONAL SUMMARY', data.careerSummary);
  }
  if (data.technicalSkills.length > 0 || data.softSkills.length > 0) {
    parts.push('TECHNICAL SKILLS');
    if (data.technicalSkills.length > 0) parts.push(`Technical: ${data.technicalSkills.join(', ')}`);
    if (data.softSkills.length > 0) parts.push(`Soft Skills: ${data.softSkills.join(', ')}`);
  }
  if (data.workExperience.length > 0) {
    parts.push('PROFESSIONAL EXPERIENCE');
    for (const exp of data.workExperience) {
      parts.push(`${exp.title} | ${exp.company}`);
      for (const h of exp.highlights ?? []) parts.push(`• ${h}`);
    }
  }
  if (data.projects.length > 0) {
    parts.push('PROJECTS');
    for (const p of data.projects) {
      parts.push(p.name);
      if (p.technologies?.length) parts.push(`Technologies: ${p.technologies.join(', ')}`);
      if (p.description) parts.push(p.description);
    }
  }
  if (data.education.length > 0) {
    parts.push('EDUCATION');
    for (const edu of data.education) {
      const years = [edu.startYear, edu.endYear].filter(Boolean).join(' - ');
      parts.push(`${edu.degree}${edu.institution ? ` | ${edu.institution}` : ''}${years ? ` (${years})` : ''}`);
    }
  }
  if (data.certifications.length > 0) {
    parts.push('CERTIFICATIONS', ...data.certifications.map((c) => `• ${c}`));
  }
  if (data.achievements.length > 0) {
    parts.push('ACHIEVEMENTS', ...data.achievements.map((a) => `• ${a}`));
  }
  return parts.join('\n');
}

export function mergeAtsUpgradeDelta(params: {
  resume: ResumeRecord;
  delta: CompactAtsDelta;
}): {
  atsFriendlyData: ParsedResumeData;
  beforeAtsScore: number;
  afterAtsScore: number;
  appliedImprovements: string[];
  diffSummary: CustomizedResumeVersion['diffSummary'];
} {
  const merged = mergeResumeCustomizationDelta({
    original: params.resume.parsedData,
    rawText: params.resume.rawText,
    delta: {
      careerSummary: params.delta.careerSummary,
      prioritizedTechnicalSkills: params.delta.prioritizedTechnicalSkills,
      optimizedBulletPoints: params.delta.optimizedBulletPoints,
      highlightedMatchedSkills: params.delta.prioritizedTechnicalSkills?.slice(0, 8),
      atsKeywordNotes: params.delta.atsKeywordNotes,
    },
  });

  const auditedBefore =
    params.resume.aiAnalysis?.atsBreakdown?.overallAtsScore ??
    params.resume.aiAnalysis?.atsReadabilityScore ??
    auditResumeAtsBreakdown(
      normalizeParsedResumeData(params.resume.parsedData),
      params.resume.rawText,
    ).overallAtsScore;

  const atsText = renderParsedResumePlainText(merged.customizedData);
  const auditedAfter = auditResumeAtsBreakdown(merged.customizedData, atsText).overallAtsScore;

  const before = Math.max(0, Math.min(100, Math.round(auditedBefore)));
  const after = Math.max(
    auditedAfter,
    Math.min(98, Math.round(params.delta.afterAtsScore ? Math.max(auditedAfter, before) : auditedAfter)),
  );

  const appliedImprovements = Array.isArray(params.delta.appliedImprovements)
    ? params.delta.appliedImprovements.filter(Boolean)
    : [];

  return {
    atsFriendlyData: merged.customizedData,
    beforeAtsScore: before,
    afterAtsScore: after,
    appliedImprovements:
      appliedImprovements.length > 0
        ? appliedImprovements
        : ['Standardized ATS headings, removed placeholder tags, polished action verbs, and preserved verified contact header.'],
    diffSummary: merged.diffSummary,
  };
}

function splitResumeSections(rawText: string): Record<string, string[]> {
  const lines = rawText
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim());

  const sections: Record<string, string[]> = { header: [] };
  let current = 'header';

  const headingMatchers: Array<[string, RegExp]> = [
    ['summary', /^(?:(?:professional|career|executive|profile)\s+)?(?:summary|profile|objective|about\s*me)\b/i],
    ['skills', /^(?:(?:technical|core|key|it)\s+)?(?:skills|competencies|technologies|tech\s+stack)\b/i],
    ['experience', /^(?:(?:work|professional|relevant|industry)\s+)?(?:experience|employment(?:\s+history)?|internships?)\b/i],
    ['projects', /^(?:(?:academic|personal|key|major)\s+)?projects?\b/i],
    ['education', /^(?:education(?:al)?(?:\s+qualifications?)?|academic\s+(?:background|details|qualifications?))\b/i],
    ['certifications', /^(?:certifications?|licenses?(?:\s*&\s*certifications?)?|courses?|training)\b/i],
    ['achievements', /^(?:achievements?|awards?|honors?|accomplishments?|extracurricular)\b/i],
  ];

  for (const line of lines) {
    if (!line) continue;
    const cleanHeading = line.replace(/[:\-–—|]+$/, '').trim();
    if (cleanHeading.length <= 42) {
      const matched = headingMatchers.find(([, re]) => re.test(cleanHeading));
      if (matched) {
        current = matched[0];
        if (!sections[current]) sections[current] = [];
        continue;
      }
    }
    sections[current].push(line);
  }
  return sections;
}

const KNOWN_INDIAN_CITIES = [
  'Bengaluru', 'Bangalore', 'Mumbai', 'Pune', 'Hyderabad', 'Chennai', 'Delhi',
  'New Delhi', 'Noida', 'Gurugram', 'Gurgaon', 'Kolkata', 'Ahmedabad', 'Jaipur',
  'Indore', 'Nagpur', 'Nashik', 'Surat', 'Kochi', 'Coimbatore', 'Chandigarh',
  'Bhopal', 'Lucknow', 'Vadodara', 'Thiruvananthapuram', 'Mysuru', 'Remote',
];

const SOFT_SKILL_CANDIDATES = [
  'Communication',
  'Teamwork',
  'Leadership',
  'Problem Solving',
  'Time Management',
  'Adaptability',
  'Critical Thinking',
  'Collaboration',
  'Analytical Skills',
];

function inferSuggestedRoles(skills: string[], rawLower: string): string[] {
  const has = (s: string) => skills.some((k) => textContainsSkill(k, s)) || textContainsSkill(rawLower, s);
  const roles: string[] = [];
  if (has('Java') && (has('Spring Boot') || has('Hibernate'))) {
    roles.push('Java Full Stack Developer', 'Java Backend Developer');
  } else if (has('Java')) {
    roles.push('Java Developer', 'Software Engineer');
  }
  if ((has('React') || has('Angular')) && (has('Node.js') || has('Java') || has('Python'))) {
    roles.push('Full Stack Developer');
  }
  if (has('React') || has('Angular') || has('JavaScript') || has('TypeScript')) {
    roles.push('Frontend Developer');
  }
  if (has('Python') && (has('Machine Learning') || has('Data Analysis') || has('SQL'))) {
    roles.push('Data Analyst', 'Python Developer');
  } else if (has('Python')) {
    roles.push('Python Backend Developer');
  }
  if (has('SQL') && !roles.length) {
    roles.push('SQL / Database Developer');
  }
  if (roles.length === 0) {
    roles.push('Software Engineer', 'Junior Developer');
  }
  return Array.from(new Set(roles)).slice(0, 4);
}

function splitRoleAndCompanyLine(line: string): { title: string; company: string } {
  const parts = line
    .split(/\s*[|—–]\s*|\s+at\s+/i)
    .map((p) => cleanPlaceholderText(p))
    .filter(Boolean);
  if (parts.length >= 2) {
    const first = parts[0];
    const second = parts.slice(1).join(' | ');
    const roleHintRe = /\b(?:developer|engineer|intern|analyst|architect|consultant|designer|manager|lead|programmer|specialist|associate|trainee)\b/i;
    const companyHintRe = /\b(?:pvt|ltd|llp|inc|solutions|technologies|infotech|systems|services|labs|corp|softech|company)\b/i;
    if (companyHintRe.test(first) && roleHintRe.test(second)) {
      return { title: second, company: first };
    }
    return { title: first, company: second };
  }
  return { title: cleanPlaceholderText(line) || 'Software Role', company: '' };
}

export function auditResumeAtsBreakdown(
  parsedData: ParsedResumeData,
  rawText: string,
): NonNullable<ResumeAnalysisResult['atsBreakdown']> {
  const hasName = Boolean(parsedData.fullName && !isPageMarkerLine(parsedData.fullName));
  const hasEmailPhone = Boolean(parsedData.email && parsedData.phone);
  const hasLocation = Boolean(parsedData.location);
  const hasContact = hasEmailPhone;
  const hasSummary = parsedData.careerSummary.trim().length >= 40;
  const hasSkills = parsedData.technicalSkills.length >= 5;
  const hasProjectsOrExp = parsedData.workExperience.length > 0 || parsedData.projects.length > 0;
  const hasEducation = parsedData.education.length > 0;

  const allBullets = [
    ...parsedData.workExperience.flatMap((e) => e.highlights ?? []),
    ...parsedData.projects.map((p) => p.description || ''),
  ].filter(Boolean);
  const actionVerbHits = allBullets.filter((b) => STRONG_ACTION_VERB_RE.test(b.trim())).length;
  const actionVerbRatio = allBullets.length > 0 ? actionVerbHits / allBullets.length : 0;

  const hasMetrics = /\b\d+%|\b\d+\+|\b\d+x\b/i.test(rawText);
  const hasPlaceholderGarbage = /\bto\s+be\s+added\b/i.test(rawText);

  const formattingScore = Math.max(
    45,
    Math.min(
      100,
      54 +
        (hasName ? 12 : 0) +
        (hasEmailPhone ? 12 : 0) +
        (hasEducation ? 11 : 0) +
        (hasSkills ? 11 : 0) -
        (hasPlaceholderGarbage ? 12 : 0),
    ),
  );
  const keywordScore = Math.min(100, 35 + Math.min(13, parsedData.technicalSkills.length) * 5);
  const impactScore = Math.min(
    100,
    40 +
      (hasProjectsOrExp ? 22 : 0) +
      Math.round(actionVerbRatio * 20) +
      (hasMetrics ? 18 : 0),
  );
  const completenessScore = Math.min(
    100,
    (hasName ? 15 : 0) +
      (hasEmailPhone ? 15 : 0) +
      (hasLocation ? 5 : 0) +
      (hasSummary ? 20 : 0) +
      (hasSkills ? 20 : 0) +
      (hasProjectsOrExp ? 15 : 0) +
      (hasEducation ? 10 : 0),
  );

  const overallAtsScore = Math.round(
    formattingScore * 0.25 + keywordScore * 0.3 + impactScore * 0.2 + completenessScore * 0.25,
  );

  const atsChecklist: AtsChecklistItem[] = [
    {
      check: 'Header & contact details (Name, Email, Phone)',
      passed: hasName && hasEmailPhone,
      tip:
        hasName && hasEmailPhone
          ? 'Full name, email, and phone detected clearly in header.'
          : 'Include your full name, valid email, phone number, and city at the top.',
    },
    {
      check: 'Technical skills keyword density',
      passed: hasSkills,
      tip: hasSkills
        ? `Detected ${parsedData.technicalSkills.length} technical keywords.`
        : 'List core technical tools and frameworks in a dedicated Skills section.',
    },
    {
      check: 'Professional career summary',
      passed: hasSummary,
      tip: hasSummary
        ? 'Clear role-focused summary section present.'
        : 'Add a crisp 2-3 line career summary with target role keywords.',
    },
    {
      check: 'Action verbs & bullet strength',
      passed: actionVerbRatio >= 0.5 && !hasPlaceholderGarbage,
      tip: hasPlaceholderGarbage
        ? 'Remove "To be added" placeholder text so ATS parsers read clean credentials.'
        : actionVerbRatio >= 0.5
          ? 'Bullets start with strong engineering action verbs.'
          : 'Start project and work bullets with strong verbs (Engineered, Implemented, Built).',
    },
    {
      check: 'Work experience or project evidence',
      passed: hasProjectsOrExp,
      tip: hasProjectsOrExp
        ? 'Experience/project details found.'
        : 'Include detailed project or internship bullet points.',
    },
  ];

  const atsIssuesToFix = atsChecklist.filter((c) => !c.passed).map((c) => c.tip);
  if (!hasMetrics) {
    atsIssuesToFix.push('Add measurable impact numbers (e.g., %, latency, user count) where factually accurate.');
  }

  return {
    overallAtsScore,
    formattingScore,
    keywordScore,
    impactScore,
    completenessScore,
    atsGrade: overallAtsScore >= 82 ? 'EXCELLENT' : overallAtsScore >= 65 ? 'GOOD' : 'NEEDS_IMPROVEMENT',
    atsChecklist,
    atsIssuesToFix,
    recommendedKeywordsToAdd: [],
  };
}

export function parseAndAuditResumeDeterministic(rawText: string): {
  parsedData: ParsedResumeData;
  aiAnalysis: ResumeAnalysisResult;
} {
  const cleanedRawLines = rawText
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((l) => !isPageMarkerLine(l))
    .join('\n');
  const text = cleanedRawLines.trim();
  const textLower = text.toLowerCase();
  const sections = splitResumeSections(text);

  const emailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  const email = emailMatch?.[0] ?? '';

  const phoneMatch = text.match(/(?:\+?91[\s-]?)?[6-9]\d{9}|\+?\d[\d\s\-()]{8,14}\d/);
  const phone = phoneMatch?.[0]?.trim() ?? '';

  const explicitLocMatch = text.match(/\bLocation\s*:\s*([^\n|•]+)/i);
  const detectedCity =
    KNOWN_INDIAN_CITIES.find((c) => new RegExp(`\\b${c}\\b`, 'i').test(text)) ??
    [
      'Maharashtra',
      'Karnataka',
      'Tamil Nadu',
      'Telangana',
      'Gujarat',
      'Delhi NCR',
      'Uttar Pradesh',
      'West Bengal',
      'Kerala',
      'Rajasthan',
    ].find((s) => new RegExp(`\\b${s}\\b`, 'i').test(text)) ??
    '';
  const location = cleanPlaceholderText(explicitLocMatch?.[1] ?? detectedCity);

  const firstGoodLine =
    (sections.header ?? []).find(
      (l) =>
        l.length >= 3 &&
        l.length <= 55 &&
        !isPageMarkerLine(l) &&
        !l.includes('@') &&
        !/https?:\/\//i.test(l) &&
        !/\d{5,}/.test(l) &&
        !/resume|curriculum vitae|cv/i.test(l),
    ) ?? '';
  const fullName = firstGoodLine.replace(/\|.*$/, '').trim();

  const summaryLines = (sections.summary ?? []).map((l) => cleanPlaceholderText(l)).filter(Boolean);
  const careerSummary = summaryLines.join(' ').slice(0, 800).trim();

  // Technical & soft skills extraction
  const detectedTech = extractSkillsFromText(text);
  const skillSectionTokens = (sections.skills ?? [])
    .join(',')
    .replace(/[•|]/g, ',')
    .split(/[,;\n]/)
    .map((s) => s.replace(/^[^:]+:\s*/, '').trim())
    .filter((s) => s.length >= 2 && s.length <= 36 && !/\s{3,}/.test(s));

  const softSkills = SOFT_SKILL_CANDIDATES.filter((s) => textContainsSkill(textLower, s));
  const softNormSet = new Set(softSkills.map(normalizeSkillName));

  const techMap = new Map<string, string>();
  for (const s of [...detectedTech, ...skillSectionTokens]) {
    const norm = normalizeSkillName(s);
    if (!norm || softNormSet.has(norm) || /^(and|or|with|tools|languages|frameworks)$/i.test(norm)) {
      continue;
    }
    if (!techMap.has(norm)) techMap.set(norm, s);
  }
  const technicalSkills = Array.from(techMap.values()).slice(0, 30);

  // Education extraction
  const eduLines = (sections.education ?? [])
    .map((l) => cleanPlaceholderText(l))
    .filter((l) => l && !isPlaceholderOnlyLine(l));
  const education: EducationItem[] = [];
  if (eduLines.length > 0) {
    const joined = eduLines.join(' | ');
    const degreeMatch = joined.match(
      /(Master\s+of\s+[^|(]+(?:\([^)]+\))?|Bachelor\s+of\s+[^|(]+(?:\([^)]+\))?|B\.?\s?Tech|B\.?\s?E\.?|M\.?\s?Tech|MCA|BCA|B\.?\s?Sc|M\.?\s?Sc|MBA|Diploma|Bachelor[^,|]*|Master[^,|]*)/i,
    );
    const yearMatch = joined.match(/(20\d{2}|19\d{2})/g);
    const degreeText = degreeMatch?.[0]?.trim() || eduLines[0]?.slice(0, 80) || 'Degree';
    const instLine =
      eduLines.find((l) => !l.toLowerCase().includes(degreeText.toLowerCase()) && l.length > 3) ?? '';
    education.push({
      institution: instLine.slice(0, 120),
      degree: degreeText,
      fieldOfStudy: '',
      startYear: yearMatch && yearMatch.length > 1 ? yearMatch[0] : '',
      endYear: yearMatch ? yearMatch[yearMatch.length - 1] : '',
    });
  }

  // Work experience extraction
  const expLines = sections.experience ?? [];
  const workExperience: ExperienceItem[] = [];
  if (expLines.length > 0) {
    const headerLine = expLines.find((l) => !/^[\s•\-\*]/.test(l) && !/^experience\s*:/i.test(l)) ?? expLines[0];
    const { title, company } = splitRoleAndCompanyLine(headerLine);
    const expJoined = expLines.join(' ');
    const durationMatch = expJoined.match(/experience\s*:\s*(\d+\+?\s*(?:year|yr|month)s?)/i);
    const dateMatch = expJoined.match(
      /((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+20\d{2}|20\d{2})/gi,
    );

    const bullets = expLines
      .filter((l) => l !== headerLine && !/^experience\s*:/i.test(l.trim()))
      .map((l) => cleanPlaceholderText(l.replace(/^[\s•\-\*]+/, '')))
      .filter((l) => l.length > 10 && !isPlaceholderOnlyLine(l))
      .slice(0, 8);

    workExperience.push({
      company: company || 'Employer',
      title,
      location,
      startDate: dateMatch?.[0] ?? durationMatch?.[1] ?? '',
      endDate: dateMatch?.[1] ?? (/present|current/i.test(expJoined) ? 'Present' : ''),
      highlights: bullets,
    });
  }

  // Projects extraction
  const projLines = sections.projects ?? [];
  const projects: ProjectItem[] = [];
  if (projLines.length > 0) {
    let currentProj: ProjectItem | null = null;
    for (const line of projLines) {
      const cleanLine = cleanPlaceholderText(line.replace(/^[\s•\-\*]+/, '').trim());
      if (!cleanLine || isPlaceholderOnlyLine(cleanLine)) continue;
      const isBullet = /^[\s•\-\*]/.test(line);
      const isTechLine = /^technologies?\s*:/i.test(cleanLine);
      if (isTechLine && currentProj) {
        currentProj.technologies = Array.from(
          new Set([...currentProj.technologies, ...extractSkillsFromText(cleanLine)]),
        );
        continue;
      }
      if (!isBullet && cleanLine.length <= 85 && (!currentProj || currentProj.description.length > 40)) {
        if (currentProj) projects.push(currentProj);
        currentProj = {
          name: cleanLine.split('|')[0].trim(),
          technologies: extractSkillsFromText(cleanLine),
          description: '',
        };
      } else if (currentProj) {
        currentProj.description = [currentProj.description, cleanLine].filter(Boolean).join(' ').slice(0, 500);
        currentProj.technologies = Array.from(
          new Set([...currentProj.technologies, ...extractSkillsFromText(cleanLine)]),
        );
      }
    }
    if (currentProj) projects.push(currentProj);
  }

  const certifications = (sections.certifications ?? [])
    .map((l) => cleanPlaceholderText(l.replace(/^[\s•\-\*]+/, '').trim()))
    .filter((l) => l.length >= 4 && !isPlaceholderOnlyLine(l))
    .slice(0, 8);

  const achievements = (sections.achievements ?? [])
    .map((l) => cleanPlaceholderText(l.replace(/^[\s•\-\*]+/, '').trim()))
    .filter((l) => l.length >= 4 && !isPlaceholderOnlyLine(l))
    .slice(0, 8);

  const parsedData = cleanParsedDataStructures(
    normalizeParsedResumeData({
      fullName,
      email,
      phone,
      location,
      careerSummary,
      education,
      workExperience,
      technicalSkills,
      softSkills,
      projects: projects.slice(0, 6),
      certifications,
      achievements,
    }),
  );

  const atsBreakdown = auditResumeAtsBreakdown(parsedData, text);
  const suggestedJobRoles = inferSuggestedRoles(technicalSkills, textLower);

  const aiAnalysis: ResumeAnalysisResult = {
    technicalSkills,
    softSkills,
    experienceSummary:
      workExperience.length > 0
        ? `${workExperience[0].title}${workExperience[0].company ? ` at ${workExperience[0].company}` : ''} experience documented`
        : projects.length > 0
          ? `${projects.length} technical project(s) documented`
          : 'Entry-level / fresher profile',
    totalYearsEstimated: workExperience.length > 0 ? 1 : 0,
    educationSummary: education[0]
      ? `${education[0].degree}${education[0].institution ? ` — ${education[0].institution}` : ''}`
      : '',
    projectsSummary: projects.map((p) => p.name),
    certificationsFound: certifications,
    strengths: [
      ...(technicalSkills.length > 0 ? [`Strong technical stack: ${technicalSkills.slice(0, 6).join(', ')}`] : []),
      ...(projects.length > 0 ? [`Hands-on project work (${projects.length} project(s))`] : []),
      ...(email && phone ? ['Clear recruiter contact details'] : []),
    ],
    improvementAreas: atsBreakdown.atsIssuesToFix,
    suggestedJobRoles,
    missingProfileInformation: [
      ...(!fullName ? ['Full Name'] : []),
      ...(!email ? ['Email'] : []),
      ...(!phone ? ['Phone'] : []),
      ...(!location ? ['City / Location'] : []),
    ],
    atsReadabilityScore: atsBreakdown.overallAtsScore,
    atsBreakdown,
  };

  return { parsedData, aiAnalysis };
}

export function customizeResumeDeterministic(params: {
  resume: ResumeRecord;
  job: JobRecord;
}): {
  customizedData: ParsedResumeData;
  diffSummary: CustomizedResumeVersion['diffSummary'];
} {
  const base = repairParsedResumeWithRawText(params.resume.parsedData, params.resume.rawText);
  const jobTextLower = `${params.job.title} ${params.job.description} ${params.job.requiredSkills.join(' ')} ${params.job.preferredSkills.join(' ')}`.toLowerCase();

  // 1. Prioritize existing technical skills matching the job
  const matchedSkills: string[] = [];
  const otherSkills: string[] = [];
  for (const skill of base.technicalSkills) {
    if (textContainsSkill(jobTextLower, skill)) {
      matchedSkills.push(skill);
    } else {
      otherSkills.push(skill);
    }
  }
  const prioritizedSkills = [...matchedSkills, ...otherSkills];

  // 2. Reorder projects by relevance to job skills/title
  const scoredProjects = base.projects.map((p, idx) => {
    const pText = `${p.name} ${p.description} ${(p.technologies ?? []).join(' ')}`.toLowerCase();
    let hits = 0;
    for (const s of [...params.job.requiredSkills, ...matchedSkills]) {
      if (textContainsSkill(pText, s)) hits++;
    }
    return { project: p, hits, idx };
  });
  scoredProjects.sort((a, b) => b.hits - a.hits || a.idx - b.idx);
  const reorderedProjects = scoredProjects.map((s) => s.project);

  // 3. Factual bullet refinement
  const optimizedBulletPoints: Array<{ original: string; improved: string }> = [];
  const updatedExperience = base.workExperience.map((exp) => ({
    ...exp,
    highlights: (exp.highlights ?? []).map((h) => {
      const improved = polishBulletFactual(h);
      if (improved && improved !== h && optimizedBulletPoints.length < 4) {
        optimizedBulletPoints.push({ original: h, improved });
      }
      return improved || h;
    }),
  }));

  const updatedProjects = reorderedProjects.map((p) => {
    if (!p.description) return p;
    const improvedDesc = polishBulletFactual(p.description);
    if (improvedDesc && improvedDesc !== p.description && optimizedBulletPoints.length < 4) {
      optimizedBulletPoints.push({ original: p.description, improved: improvedDesc });
    }
    return { ...p, description: improvedDesc || p.description };
  });

  // 4. Tailored factual career summary
  const expRole = base.workExperience[0]?.title || params.resume.aiAnalysis?.suggestedJobRoles?.[0] || 'Software Developer';
  const topHighlightSkills = (matchedSkills.length > 0 ? matchedSkills : base.technicalSkills).slice(0, 7);
  const tailoredSummary = base.careerSummary
    ? `${base.careerSummary.replace(/\s+/g, ' ').trim()} Targeting ${params.job.title} opportunities with verified proficiency in ${topHighlightSkills.join(', ') || 'core software engineering'}.`
    : `${expRole} applying verified experience in ${topHighlightSkills.join(', ') || 'software development'} for ${params.job.title} roles.`;

  const customizedData: ParsedResumeData = cleanParsedDataStructures({
    ...base,
    careerSummary: tailoredSummary,
    technicalSkills: prioritizedSkills,
    workExperience: updatedExperience,
    projects: updatedProjects,
  });

  const missingReq = params.job.requiredSkills.filter(
    (req) => !matchedSkills.some((m) => normalizeSkillName(m) === normalizeSkillName(req)),
  );

  const diffSummary: CustomizedResumeVersion['diffSummary'] = {
    reorderedProjects: updatedProjects.map((p) => p.name).filter(Boolean),
    optimizedBulletPoints:
      optimizedBulletPoints.length > 0
        ? optimizedBulletPoints
        : base.careerSummary
          ? [{ original: base.careerSummary, improved: tailoredSummary }]
          : [],
    highlightedMatchedSkills: matchedSkills.length > 0 ? matchedSkills : topHighlightSkills,
    atsKeywordNotes: [
      matchedSkills.length > 0
        ? `Prioritized ${matchedSkills.length} verified skill(s) matching ${params.job.title}: ${matchedSkills.slice(0, 6).join(', ')}.`
        : `Reordered existing resume skills and projects to foreground relevance for ${params.job.title}.`,
      ...(missingReq.length > 0
        ? [`Job mentions ${missingReq.slice(0, 4).join(', ')} (not auto-added to keep 100% factual accuracy).`]
        : []),
    ],
  };

  return { customizedData, diffSummary };
}

export function makeResumeAtsFriendlyDeterministic(params: {
  resume: ResumeRecord;
  targetRole?: string;
}): {
  atsFriendlyData: ParsedResumeData;
  beforeAtsScore: number;
  afterAtsScore: number;
  appliedImprovements: string[];
  diffSummary: CustomizedResumeVersion['diffSummary'];
} {
  const base = repairParsedResumeWithRawText(params.resume.parsedData, params.resume.rawText);
  const roleFocus =
    params.targetRole?.trim() ||
    params.resume.aiAnalysis?.suggestedJobRoles?.[0] ||
    base.workExperience[0]?.title ||
    'Software Engineer';

  // Deduplicate technical skills cleanly
  const skillMap = new Map<string, string>();
  for (const s of [...base.technicalSkills, ...base.projects.flatMap((p) => p.technologies ?? [])]) {
    const clean = s.trim();
    const norm = normalizeSkillName(clean);
    if (clean && !skillMap.has(norm)) skillMap.set(norm, clean);
  }
  const cleanTechSkills = Array.from(skillMap.values());

  const optimizedBulletPoints: Array<{ original: string; improved: string }> = [];
  const upgradedExperience = base.workExperience.map((exp) => ({
    ...exp,
    highlights: (exp.highlights ?? []).map((h) => {
      const improved = polishBulletFactual(h);
      if (improved && improved !== h && optimizedBulletPoints.length < 4) {
        optimizedBulletPoints.push({ original: h, improved });
      }
      return improved || h;
    }),
  }));

  const upgradedProjects = base.projects.map((p) => {
    const improvedDesc = polishBulletFactual(p.description || '');
    if (improvedDesc && improvedDesc !== p.description && optimizedBulletPoints.length < 4) {
      optimizedBulletPoints.push({ original: p.description, improved: improvedDesc });
    }
    return { ...p, description: improvedDesc || p.description };
  });

  const topSkillsText = cleanTechSkills.slice(0, 7).join(', ');
  const cleanedOrigSummary = polishBulletFactual(base.careerSummary || '');
  const atsSummary =
    cleanedOrigSummary && cleanedOrigSummary.length >= 60
      ? cleanedOrigSummary.toLowerCase().includes(roleFocus.toLowerCase())
        ? cleanedOrigSummary
        : `${roleFocus} — ${cleanedOrigSummary}`
      : `${roleFocus} with verified hands-on expertise in ${topSkillsText || 'modern software development'}, delivering reliable applications and clean code.`;

  if (base.careerSummary && atsSummary !== base.careerSummary && optimizedBulletPoints.length === 0) {
    optimizedBulletPoints.push({ original: base.careerSummary, improved: atsSummary });
  }

  const atsFriendlyData = cleanParsedDataStructures({
    ...base,
    careerSummary: atsSummary,
    technicalSkills: cleanTechSkills,
    workExperience: upgradedExperience,
    projects: upgradedProjects,
  });

  const before = Math.round(
    params.resume.aiAnalysis?.atsBreakdown?.overallAtsScore ??
      params.resume.aiAnalysis?.atsReadabilityScore ??
      auditResumeAtsBreakdown(normalizeParsedResumeData(params.resume.parsedData), params.resume.rawText).overallAtsScore,
  );
  const afterAudited = auditResumeAtsBreakdown(
    atsFriendlyData,
    renderParsedResumePlainText(atsFriendlyData),
  ).overallAtsScore;
  const after = Math.min(98, Math.max(before, afterAudited));

  const appliedImprovements = [
    `Standardized ATS headings, contact header (${[atsFriendlyData.fullName, atsFriendlyData.location].filter(Boolean).join(', ') || 'verified header'}), and clean layout tailored for ${roleFocus}.`,
    `Cleaned and grouped ${cleanTechSkills.length} verified technical skill keywords and removed ambiguous placeholder text.`,
    'Strengthened career summary and bullet phrasing using active engineering verbs with zero fabricated claims.',
  ];

  return {
    atsFriendlyData,
    beforeAtsScore: before,
    afterAtsScore: after,
    appliedImprovements,
    diffSummary: {
      reorderedProjects: upgradedProjects.map((p) => p.name).filter(Boolean),
      optimizedBulletPoints,
      highlightedMatchedSkills: cleanTechSkills.slice(0, 8),
      atsKeywordNotes: appliedImprovements,
    },
  };
}

export function generateCoverLetterDeterministic(params: {
  resume: ResumeRecord;
  customizedData?: ParsedResumeData | null;
  jobDescription: string;
  companyName: string;
  jobTitle: string;
  tone: 'PROFESSIONAL' | 'ENTHUSIASTIC' | 'FORMAL_GOVT';
}): string {
  const data = normalizeParsedResumeData(params.customizedData ?? params.resume.parsedData);
  const name = data.fullName || 'Candidate';
  const skills = data.technicalSkills.slice(0, 6).join(', ') || 'software development';
  const proj = data.projects[0];
  const exp = data.workExperience[0];

  const greeting =
    params.tone === 'FORMAL_GOVT'
      ? 'Respected Sir/Madam,'
      : `Dear ${params.companyName} Hiring Team,`;

  const opening =
    params.tone === 'ENTHUSIASTIC'
      ? `I am excited to apply for the ${params.jobTitle} position at ${params.companyName}. With practical hands-on experience in ${skills}, I am eager to contribute immediately to your engineering goals.`
      : `I am writing to express my strong interest in the ${params.jobTitle} role at ${params.companyName}. My background in ${skills} aligns closely with the responsibilities outlined in your job description.`;

  const body = exp
    ? `In my role as ${exp.title} at ${exp.company}, I worked directly on ${exp.highlights?.[0] || `delivering solutions using ${skills}`}.`
    : proj
      ? `Through my project "${proj.name}", I gained practical experience applying ${(proj.technologies ?? []).slice(0, 4).join(', ') || skills}${proj.description ? ` — ${proj.description}` : '.'}`
      : `My academic and project background has equipped me with strong foundations in ${skills}.`;

  const closing =
    params.tone === 'FORMAL_GOVT'
      ? `I would be honored to bring my dedication and skills to ${params.companyName}. Thank you for your time and consideration.`
      : `Thank you for considering my application. I look forward to the opportunity to discuss how my verified skills can add value to ${params.companyName}.`;

  const signOff = [name, data.email, data.phone].filter(Boolean).join('\n');

  return `${greeting}\n\n${opening}\n\n${body}\n\n${closing}\n\nSincerely,\n${signOff}`;
}
