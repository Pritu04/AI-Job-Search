export type UserRole = 'SUPER_ADMIN' | 'CANDIDATE' | 'GUEST';

export type ApplicationStatus =
  | 'SAVED'
  | 'INTERESTED'
  | 'READY_TO_APPLY'
  | 'APPLIED'
  | 'SHORTLISTED'
  | 'INTERVIEW_SCHEDULED'
  | 'SELECTED'
  | 'REJECTED'
  | 'WITHDRAWN';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  isActive: boolean;
  aiConsentGiven: boolean;
  createdAt: string;
}

export interface EducationItem {
  institution: string;
  degree: string;
  fieldOfStudy: string;
  startYear: string;
  endYear: string;
  grade?: string;
}

export interface ExperienceItem {
  company: string;
  title: string;
  location?: string;
  startDate: string;
  endDate: string;
  isCurrent?: boolean;
  highlights: string[];
}

export interface ProjectItem {
  name: string;
  role?: string;
  technologies: string[];
  description: string;
  url?: string;
}

export interface ParsedResumeData {
  fullName: string;
  email: string;
  phone: string;
  location: string;
  careerSummary: string;
  education: EducationItem[];
  workExperience: ExperienceItem[];
  technicalSkills: string[];
  softSkills: string[];
  projects: ProjectItem[];
  certifications: string[];
  achievements: string[];
}

export interface AtsChecklistItem {
  check: string;
  passed: boolean;
  tip: string;
}

export interface AtsBreakdown {
  overallAtsScore: number;
  formattingScore: number;
  keywordScore: number;
  impactScore: number;
  completenessScore: number;
  atsGrade: 'EXCELLENT' | 'GOOD' | 'NEEDS_IMPROVEMENT';
  atsChecklist: AtsChecklistItem[];
  atsIssuesToFix: string[];
  recommendedKeywordsToAdd: string[];
}

export interface ResumeAnalysisResult {
  technicalSkills: string[];
  softSkills: string[];
  experienceSummary: string;
  totalYearsEstimated: number;
  educationSummary: string;
  projectsSummary: string[];
  certificationsFound: string[];
  strengths: string[];
  improvementAreas: string[];
  suggestedJobRoles: string[];
  missingProfileInformation: string[];
  atsReadabilityScore: number;
  atsBreakdown?: AtsBreakdown;
}

export interface PortalSearchSummary {
  searchedRoles: string[];
  searchedLocation: string;
  portalsQueried: string[];
  discoveredJobs: JobWithMatch[];
  portalQuickLinks: Array<{
    portal: string;
    label: string;
    url: string;
  }>;
  groundingSources: Array<{
    title: string;
    url: string;
  }>;
  note?: string;
}

export interface CandidateProfile {
  id: string;
  userId: string;
  headline: string;
  phone: string;
  city: string;
  state: string;
  currentRole: string;
  totalExperienceYears: number;
  highestEducation: string;
  preferredRoles: string[];
  preferredLocations: string[];
  preferredWorkModes: string[];
  expectedSalaryInrMin: number | null;
  expectedSalaryInrMax: number | null;
  careerGoal: 'FRESHER' | 'STUDENT' | 'EXPERIENCED' | 'GOVERNMENT_ASPIRANT';
  linkedinUrl: string;
  githubUrl: string;
  portfolioUrl: string;
  skills: string[];
  completionPercent: number;
  updatedAt: string;
}

export interface ResumeRecord {
  id: string;
  userId: string;
  title: string;
  originalFileName: string;
  fileMimeType: string;
  fileSizeBytes: number;
  rawText: string;
  parsedData: ParsedResumeData;
  aiAnalysis: ResumeAnalysisResult | null;
  isPrimary: boolean;
  completionPercent: number;
  createdAt: string;
  updatedAt: string;
}

export interface CustomizedResumeVersion {
  id: string;
  userId: string;
  resumeId: string;
  jobId: string | null;
  jobTitle: string;
  companyName: string;
  versionName: string;
  customizedData: ParsedResumeData;
  diffSummary: {
    reorderedProjects: string[];
    optimizedBulletPoints: Array<{ original: string; improved: string }>;
    highlightedMatchedSkills: string[];
    atsKeywordNotes: string[];
  };
  createdAt: string;
  updatedAt: string;
}

export interface JobSourceRecord {
  id: string;
  name: string;
  connectorType:
    | 'NAUKRI_IN'
    | 'LINKEDIN_IN'
    | 'JOBICY_INDIA'
    | 'REMOTIVE'
    | 'HIMALAYAS'
    | 'ADZUNA_IN'
    | 'JOOBLE_IN'
    | 'RSS_FEED';
  baseUrl: string;
  isEnabled: boolean;
  scheduleCron: string;
  requiresApiKey: boolean;
  hasCredentials: boolean;
  lastRunAt: string | null;
  lastStatus: string | null;
  totalJobsCollected: number;
}

export interface JobRecord {
  id: string;
  sourceId: string;
  sourceName: string;
  externalJobId: string;
  title: string;
  company: string;
  description: string;
  requiredSkills: string[];
  preferredSkills: string[];
  experienceMinYears: number;
  experienceMaxYears: number | null;
  experienceLevel: 'INTERNSHIP' | 'FRESHER' | 'EXPERIENCED';
  educationRequirement: string;
  salaryMinInr: number | null;
  salaryMaxInr: number | null;
  salaryDisplay: string;
  city: string;
  state: string;
  country: string;
  locationDisplay: string;
  employmentType: 'FULL_TIME' | 'PART_TIME' | 'INTERNSHIP' | 'CONTRACT';
  workMode: 'ONSITE' | 'HYBRID' | 'REMOTE' | 'WFH';
  sector: 'PRIVATE' | 'GOVERNMENT';
  category: 'IT' | 'NON_IT';
  postedAt: string;
  applicationDeadline: string | null;
  originalUrl: string;
  isActive: boolean;
  lastVerifiedAt: string;
  createdAt: string;
}

export interface JobMatchRecord {
  id: string;
  userId: string;
  jobId: string;
  resumeId: string;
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
  calculatedAt: string;
}

export interface JobWithMatch extends JobRecord {
  match?: JobMatchRecord | null;
  isSaved?: boolean;
  applicationStatus?: ApplicationStatus | null;
}

export interface CoverLetterRecord {
  id: string;
  userId: string;
  jobId: string | null;
  resumeId: string;
  resumeVersionId: string | null;
  companyName: string;
  jobTitle: string;
  tone: 'PROFESSIONAL' | 'ENTHUSIASTIC' | 'FORMAL_GOVT';
  content: string;
  createdAt: string;
  updatedAt: string;
}

export interface ApplicationRecord {
  id: string;
  userId: string;
  jobId: string;
  jobTitle: string;
  company: string;
  locationDisplay: string;
  originalUrl: string;
  status: ApplicationStatus;
  notes: string;
  appliedAt: string | null;
  interviewAt: string | null;
  resumeVersionId: string | null;
  resumeVersionName?: string | null;
  coverLetterId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InterviewQuestionItem {
  id: string;
  category: 'TECHNICAL' | 'HR' | 'CODING' | 'SCENARIO';
  difficulty: 'EASY' | 'MEDIUM' | 'HARD';
  question: string;
  suggestedAnswer: string;
  keyPointsToCover: string[];
}

export interface InterviewPrepPack {
  id: string;
  userId: string;
  jobId: string;
  jobTitle: string;
  company: string;
  questions: InterviewQuestionItem[];
  createdAt: string;
}

export interface NotificationRecord {
  id: string;
  userId: string;
  type: 'NEW_MATCH' | 'HIGH_MATCH' | 'APPLICATION_REMINDER' | 'INTERVIEW_REMINDER' | 'RESUME_TIP' | 'SYSTEM';
  title: string;
  message: string;
  linkView?: string;
  isRead: boolean;
  createdAt: string;
}

export interface SearchPreferences {
  id: string;
  userId: string;
  targetRoles: string[];
  preferredStates: string[];
  preferredCities: string[];
  workModes: string[];
  sectors: string[];
  categories: string[];
  experienceLevels: string[];
  notifyFrequency: 'INSTANT' | 'DAILY' | 'WEEKLY' | 'OFF';
  emailNotifications: boolean;
  minMatchAlertScore: number;
}

export interface DashboardSummary {
  totalMatchingJobs: number;
  newJobsToday: number;
  highMatchJobs: number;
  savedJobsCount: number;
  appliedJobsCount: number;
  interviewCount: number;
  resumeCompletionPercent: number;
  profileCompletionPercent: number;
  recentRecommendations: JobWithMatch[];
  recentNotifications: NotificationRecord[];
  matchDistribution: Array<{ bucket: string; count: number }>;
}
