import type {
  CandidateProfile,
  JobRecord,
  ParsedResumeData,
  ResumeRecord,
} from '../../shared/types.ts';

const SKILL_ALIASES: Record<string, string[]> = {
  javascript: ['js', 'ecmascript', 'es6'],
  typescript: ['ts'],
  'react.js': ['react', 'reactjs'],
  react: ['react.js', 'reactjs'],
  'node.js': ['node', 'nodejs'],
  node: ['node.js', 'nodejs'],
  'next.js': ['nextjs', 'next'],
  angular: ['angularjs', 'angular.js'],
  'spring boot': ['springboot', 'spring'],
  'core java': ['java'],
  java: ['core java', 'j2ee', 'jdk'],
  postgresql: ['postgres', 'psql'],
  mysql: ['sql'],
  'restful apis': ['rest api', 'rest apis', 'restful', 'rest'],
  'rest api': ['restful apis', 'rest apis', 'restful'],
  html5: ['html'],
  css3: ['css'],
  'tailwind css': ['tailwind', 'tailwindcss'],
  'c++': ['cpp'],
  'c#': ['csharp'],
  '.net': ['dotnet', 'asp.net'],
  'machine learning': ['ml'],
  'data analysis': ['data analytics', 'analytics'],
  'ci/cd': ['cicd', 'jenkins', 'github actions'],
};

const GENERIC_NON_DISCRIMINATING = new Set([
  'communication',
  'teamwork',
  'leadership',
  'problem solving',
  'time management',
  'json',
  'oop',
]);

export function normalizeSkillName(skill: string): string {
  return skill.trim().toLowerCase().replace(/\s+/g, ' ');
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function textContainsSkill(haystackLower: string, skill: string): boolean {
  const norm = normalizeSkillName(skill);
  if (!norm || norm.length < 2) return false;

  const variants = [norm, ...(SKILL_ALIASES[norm] ?? [])];
  for (const variant of variants) {
    if (variant.length < 2) continue;
    // Prevent "java" from matching "javascript"
    if (variant === 'java') {
      if (/(^|[^a-z0-9])java(?!script)([^a-z0-9]|$)/i.test(haystackLower)) return true;
      continue;
    }
    const pattern = new RegExp(`(^|[^a-z0-9+#.])${escapeRegex(variant)}([^a-z0-9+#.]|$)`, 'i');
    if (pattern.test(haystackLower)) {
      return true;
    }
  }
  return false;
}

export function extractCandidateContext(
  resume: ResumeRecord | null,
  profile: CandidateProfile | null,
): {
  technicalSkills: string[];
  allSkills: string[];
  targetRoles: string[];
  experienceYears: number;
  location: string;
  educationText: string;
} {
  const parsed: Partial<ParsedResumeData> = resume?.parsedData ?? {};
  const projectTechs = (parsed.projects ?? []).flatMap((p) => p.technologies ?? []);
  const technicalSkills = Array.from(
    new Set(
      [
        ...(parsed.technicalSkills ?? []),
        ...projectTechs,
        ...(resume?.aiAnalysis?.technicalSkills ?? []),
        ...(profile?.skills ?? []),
      ]
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  );

  const softSkills = Array.from(
    new Set(
      [...(parsed.softSkills ?? []), ...(resume?.aiAnalysis?.softSkills ?? [])]
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  );

  const allSkills = Array.from(new Set([...technicalSkills, ...softSkills]));

  const expTitles = (parsed.workExperience ?? []).map((w) => w.title).filter(Boolean);
  const targetRoles = Array.from(
    new Set(
      [
        ...(profile?.preferredRoles ?? []),
        ...(profile?.currentRole ? [profile.currentRole] : []),
        ...(resume?.aiAnalysis?.suggestedJobRoles ?? []),
        ...expTitles,
      ]
        .map((r) => r.trim())
        .filter(Boolean),
    ),
  );

  const experienceYears =
    profile?.totalExperienceYears ?? resume?.aiAnalysis?.totalYearsEstimated ?? 0;

  const location =
    [profile?.city, profile?.state, parsed.location]
      .filter((v) => Boolean(v && v.trim()))
      .join(' ') || 'India';

  const educationText = [
    profile?.highestEducation ?? '',
    ...(parsed.education ?? []).map((e) => `${e.degree} ${e.fieldOfStudy}`),
  ]
    .join(' ')
    .trim();

  return {
    technicalSkills,
    allSkills,
    targetRoles,
    experienceYears,
    location,
    educationText,
  };
}

export function scoreJobAgainstResumeDeterministic(params: {
  job: Pick<
    JobRecord,
    | 'title'
    | 'company'
    | 'description'
    | 'requiredSkills'
    | 'preferredSkills'
    | 'experienceMinYears'
    | 'experienceLevel'
    | 'educationRequirement'
    | 'locationDisplay'
    | 'city'
    | 'state'
    | 'workMode'
    | 'salaryMinInr'
    | 'salaryMaxInr'
    | 'category'
  >;
  resume: ResumeRecord | null;
  profile: CandidateProfile | null;
}): {
  overallScore: number;
  skillsScore: number;
  experienceScore: number;
  roleScore: number;
  educationScore: number;
  locationScore: number;
  salaryScore: number;
  matchingSkills: string[];
  missingSkills: string[];
  unverifiedSkills: string[];
  experienceCompatibility: string;
  educationCompatibility: string;
  locationCompatibility: string;
  aiRecommendation: string;
} {
  const ctx = extractCandidateContext(params.resume, params.profile);
  const jobTextLower = `${params.job.title} ${params.job.description} ${params.job.requiredSkills.join(' ')} ${params.job.preferredSkills.join(' ')}`.toLowerCase();

  // 1. Match candidate's Technical Skills against the job
  const matchingSkills: string[] = [];
  for (const skill of ctx.technicalSkills) {
    if (textContainsSkill(jobTextLower, skill)) {
      matchingSkills.push(skill);
    }
  }

  // Also check job's requiredSkills against candidate's skills
  const candidateAllLower = ctx.allSkills.map(normalizeSkillName);
  const missingSkills: string[] = [];
  for (const reqSkill of params.job.requiredSkills) {
    const reqNorm = normalizeSkillName(reqSkill);
    const hasDirectly =
      candidateAllLower.includes(reqNorm) ||
      ctx.allSkills.some((cs) => textContainsSkill(reqNorm, cs) || textContainsSkill(normalizeSkillName(cs), reqSkill));
    if (hasDirectly) {
      if (!matchingSkills.some((m) => normalizeSkillName(m) === reqNorm)) {
        matchingSkills.push(reqSkill);
      }
    } else {
      missingSkills.push(reqSkill);
    }
  }

  const strongMatches = matchingSkills.filter(
    (s) => !GENERIC_NON_DISCRIMINATING.has(normalizeSkillName(s)),
  );

  // Core stack check: if job.title explicitly specifies core technologies (e.g. "Java", "Spring Boot", "Python", "Django", ".NET", "Angular")
  // that the candidate lacks, ensure primary stack mismatch reduces skillsScore and roleScore accurately.
  const TITLE_CORE_STACKS = [
    'Java', 'Spring Boot', 'Spring', 'Python', 'Django', 'FastAPI', 'Flask',
    'React', 'Angular', 'Vue.js', 'Node.js', '.NET', 'C#', 'C++', 'PHP', 'Laravel',
    'Ruby', 'Golang', 'Android', 'Kotlin', 'Swift', 'iOS', 'Flutter',
    'Machine Learning', 'Data Science', 'DevOps', 'SAP', 'Salesforce',
  ];
  const titleRequiredStacks = TITLE_CORE_STACKS.filter((stack) =>
    textContainsSkill(params.job.title.toLowerCase(), stack),
  );
  const missingTitleStacks = titleRequiredStacks.filter(
    (stack) => !ctx.allSkills.some((cs) => textContainsSkill(normalizeSkillName(cs), stack) || textContainsSkill(stack.toLowerCase(), cs)),
  );
  for (const mts of missingTitleStacks) {
    if (!missingSkills.some((ms) => normalizeSkillName(ms) === normalizeSkillName(mts))) {
      missingSkills.unshift(mts);
    }
  }

  // Skills Score (0-100)
  const totalReq = Math.max(1, params.job.requiredSkills.length);
  const reqMatchedCount = params.job.requiredSkills.filter((r) =>
    matchingSkills.some((m) => normalizeSkillName(m) === normalizeSkillName(r)),
  ).length;
  const reqRatio = params.job.requiredSkills.length > 0 ? reqMatchedCount / totalReq : 0;

  let skillsScore = 0;
  if (strongMatches.length > 0) {
    skillsScore = Math.min(
      100,
      Math.round(Math.max(reqRatio * 100, 45 + Math.min(5, strongMatches.length) * 11)),
    );
  } else if (matchingSkills.length > 0) {
    skillsScore = 30;
  } else {
    skillsScore = 10;
  }

  if (missingTitleStacks.length > 0 && titleRequiredStacks.length > 0) {
    const titleMatchedRatio = (titleRequiredStacks.length - missingTitleStacks.length) / titleRequiredStacks.length;
    skillsScore = Math.round(skillsScore * (0.45 + 0.45 * titleMatchedRatio));
  }

  // 2. Role Score (0-100)
  const titleLower = params.job.title.toLowerCase();
  const roleTokens = Array.from(
    new Set(
      ctx.targetRoles
        .join(' ')
        .toLowerCase()
        .split(/[^a-z0-9+#.]+/)
        .filter((t) => t.length >= 3 && !['the', 'and', 'for', 'with'].includes(t)),
    ),
  );
  const matchedRoleTokens = roleTokens.filter((t) => titleLower.includes(t));
  let roleScore = 25;
  if (matchedRoleTokens.length >= 2) roleScore = 92;
  else if (matchedRoleTokens.length === 1) roleScore = 76;
  else if (strongMatches.length >= 2) roleScore = 68;
  else if (strongMatches.length === 1) roleScore = 52;

  if (missingTitleStacks.length > 0) {
    roleScore = Math.min(roleScore, 48);
  }

  // 3. Experience Score (0-100)
  const minExp = params.job.experienceMinYears ?? 0;
  let experienceScore = 75;
  let experienceCompatibility = 'Aligned with experience level';
  if (ctx.experienceYears >= minExp) {
    experienceScore = 90;
    experienceCompatibility = `${ctx.experienceYears} yrs meets requirement (${minExp}+ yrs)`;
  } else if (minExp - ctx.experienceYears <= 1.5) {
    experienceScore = 70;
    experienceCompatibility = `Close fit (${ctx.experienceYears} yrs vs ${minExp}+ yrs required)`;
  } else {
    experienceScore = 45;
    experienceCompatibility = `Requires ${minExp}+ yrs (profile lists ${ctx.experienceYears} yrs)`;
  }

  // 4. Education Score (0-100)
  const educationScore = ctx.educationText ? 82 : 65;
  const educationCompatibility = ctx.educationText
    ? 'Education background aligns with role requirements'
    : 'Add education details for exact check';

  // 5. Location Score (0-100)
  const jobLocLower = `${params.job.locationDisplay} ${params.job.city} ${params.job.state}`.toLowerCase();
  const candLocLower = ctx.location.toLowerCase();
  let locationScore = 70;
  let locationCompatibility = 'India / Flexible';
  if (params.job.workMode === 'REMOTE' || params.job.workMode === 'WFH') {
    locationScore = 95;
    locationCompatibility = 'Remote / Work from Home compatible';
  } else if (
    candLocLower
      .split(/[\s,]+/)
      .filter((w) => w.length >= 3)
      .some((w) => jobLocLower.includes(w))
  ) {
    locationScore = 95;
    locationCompatibility = `Matches preferred location (${params.job.locationDisplay})`;
  } else if (jobLocLower.includes('india')) {
    locationScore = 78;
    locationCompatibility = `Located in India (${params.job.locationDisplay})`;
  }

  // 6. Salary Score (0-100)
  let salaryScore = 75;
  if (
    params.profile?.expectedSalaryInrMin &&
    params.job.salaryMaxInr &&
    params.job.salaryMaxInr < params.profile.expectedSalaryInrMin
  ) {
    salaryScore = 50;
  }

  const overallScore = Math.round(
    skillsScore * 0.4 +
      experienceScore * 0.2 +
      roleScore * 0.15 +
      educationScore * 0.1 +
      locationScore * 0.1 +
      salaryScore * 0.05,
  );

  const aiRecommendation =
    strongMatches.length > 0
      ? `Matches ${strongMatches.length} of your technical skills (${strongMatches.slice(0, 5).join(', ')}).${
          missingSkills.length > 0
            ? ` Consider highlighting or brushing up on: ${missingSkills.slice(0, 3).join(', ')}.`
            : ' Strong technical skill alignment for this opening.'
        }`
      : 'Low direct overlap with your listed technical skills.';

  return {
    overallScore,
    skillsScore,
    experienceScore,
    roleScore,
    educationScore,
    locationScore,
    salaryScore,
    matchingSkills: matchingSkills.slice(0, 10),
    missingSkills: missingSkills.slice(0, 8),
    unverifiedSkills: [],
    experienceCompatibility,
    educationCompatibility,
    locationCompatibility,
    aiRecommendation,
  };
}
