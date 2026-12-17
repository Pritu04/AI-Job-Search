import crypto from 'node:crypto';
import { GoogleGenAI, Type } from '@google/genai';
import { getDb } from '../db/database.ts';
import type {
  CandidateProfile,
  CustomizedResumeVersion,
  InterviewQuestionItem,
  JobRecord,
  ParsedResumeData,
  ResumeAnalysisResult,
  ResumeRecord,
} from '../../shared/types.ts';

const GEMINI_MODEL = 'gemini-4-hydrogen';

export class AiConfigError extends Error {
  statusCode = 503;
  constructor(message: string) {
    super(message);
    this.name = 'AiConfigError';
  }
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new AiConfigError(
      'GEMINI_API_KEY is not configured. Add your Gemini API key in Settings > Secrets.',
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function logAiUsage(params: {
  userId: string | null;
  provider: string;
  model: string;
  operation: string;
  promptTokens?: number;
  completionTokens?: number;
  status: 'SUCCESS' | 'FAILED';
  errorMessage?: string;
}): Promise<void> {
  try {
    const db = getDb();
    const promptTokens = params.promptTokens ?? 0;
    const completionTokens = params.completionTokens ?? 0;
    const estimatedCostUsd =
      (promptTokens * 0.00000015) + (completionTokens * 0.0000006);
    await db.execute(
      `INSERT INTO ai_usage_logs (id, user_id, provider, model, operation, prompt_tokens, completion_tokens, estimated_cost_usd, status, error_message, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        crypto.randomUUID(),
        params.userId,
        params.provider,
        params.model,
        params.operation,
        promptTokens,
        completionTokens,
        estimatedCostUsd,
        params.status,
        params.errorMessage ?? null,
        new Date().toISOString(),
      ],
    );
  } catch (err) {
    console.error('[AI Usage Log] failed:', err);
  }
}

async function callStructuredAi<T>(opts: {
  userId: string | null;
  operation: string;
  systemInstruction: string;
  prompt: string;
  geminiSchema: Record<string, unknown>;
  jsonSchemaName: string;
}): Promise<T> {
  const preferOpenAi =
    process.env.AI_PROVIDER?.trim().toLowerCase() === 'openai' &&
    Boolean(process.env.OPENAI_API_KEY?.trim());

  if (preferOpenAi) {
    const model = process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini';
    try {
      const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${process.env.OPENAI_API_KEY!.trim()}`,
        },
        body: JSON.stringify({
          model,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content: `${opts.systemInstruction}\nReturn valid JSON matching ${opts.jsonSchemaName}.`,
            },
            { role: 'user', content: opts.prompt },
          ],
        }),
      });
      if (!response.ok) {
        const txt = await response.text();
        throw new Error(`OpenAI API error (${response.status}): ${txt}`);
      }
      const data = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const raw = data.choices?.[0]?.message?.content ?? '{}';
      const parsed = JSON.parse(raw) as T;
      await logAiUsage({
        userId: opts.userId,
        provider: 'openai',
        model,
        operation: opts.operation,
        promptTokens: data.usage?.prompt_tokens ?? 0,
        completionTokens: data.usage?.completion_tokens ?? 0,
        status: 'SUCCESS',
      });
      return parsed;
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'OpenAI call failed';
      await logAiUsage({
        userId: opts.userId,
        provider: 'openai',
        model,
        operation: opts.operation,
        status: 'FAILED',
        errorMessage: msg,
      });
      throw error;
    }
  }

  const ai = getGeminiClient();
  const maxAttempts = 3;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: opts.prompt,
        config: {
          systemInstruction: opts.systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: opts.geminiSchema,
        },
      });
      const text = (response.text ?? '{}').trim();
      const parsed = JSON.parse(text) as T;
      await logAiUsage({
        userId: opts.userId,
        provider: 'gemini',
        model: GEMINI_MODEL,
        operation: opts.operation,
        promptTokens: response.usageMetadata?.promptTokenCount ?? 0,
        completionTokens: response.usageMetadata?.candidatesTokenCount ?? 0,
        status: 'SUCCESS',
      });
      return parsed;
    } catch (error) {
      lastError = error;
      const rawMsg = error instanceof Error ? error.message : 'Gemini AI call failed';
      const isTransient =
        rawMsg.includes('503') ||
        rawMsg.includes('429') ||
        rawMsg.includes('UNAVAILABLE') ||
        rawMsg.includes('RESOURCE_EXHAUSTED');

      if (isTransient && attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, attempt * 1200));
        continue;
      }

      let cleanMsg = rawMsg;
      try {
        const parsedErr = JSON.parse(rawMsg) as { error?: { message?: string } };
        if (parsedErr?.error?.message) {
          cleanMsg = parsedErr.error.message;
        }
      } catch {
        // rawMsg is plain text
      }

      await logAiUsage({
        userId: opts.userId,
        provider: 'gemini',
        model: GEMINI_MODEL,
        operation: opts.operation,
        status: 'FAILED',
        errorMessage: cleanMsg,
      });
      throw new Error(cleanMsg);
    }
  }

  throw lastError instanceof Error ? lastError : new Error('AI service temporarily unavailable. Please try again.');
}

export async function extractTextFromBinaryWithGemini(
  buffer: Buffer,
  mimeType: string,
  userId: string | null = null,
): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return '';
  }

  const ai = getGeminiClient();
  try {
    const response = await ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: [
        {
          inlineData: {
            mimeType,
            data: buffer.toString('base64'),
          },
        },
        {
          text: 'Transcribe and extract all readable resume text from this document/image verbatim in plain text. Preserve contact info, career summary, skills, education, projects, certifications, and work experience accurately without inventing any details.',
        },
      ],
    });

    const text = (response.text ?? '').trim();
    await logAiUsage({
      userId,
      provider: 'gemini',
      model: GEMINI_MODEL,
      operation: 'RESUME_MULTIMODAL_OCR',
      promptTokens: response.usageMetadata?.promptTokenCount ?? 0,
      completionTokens: response.usageMetadata?.candidatesTokenCount ?? 0,
      status: text ? 'SUCCESS' : 'FAILED',
      errorMessage: text ? undefined : 'Empty OCR output',
    });
    return text;
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Multimodal OCR extraction failed';
    await logAiUsage({
      userId,
      provider: 'gemini',
      model: GEMINI_MODEL,
      operation: 'RESUME_MULTIMODAL_OCR',
      status: 'FAILED',
      errorMessage: msg,
    });
    return '';
  }
}

export async function extractTextFromPdfWithGemini(
  pdfBuffer: Buffer,
  userId: string | null = null,
): Promise<string> {
  return extractTextFromBinaryWithGemini(pdfBuffer, 'application/pdf', userId);
}

export async function extractAndAnalyzeResume(
  rawText: string,
  userId: string,
): Promise<{ parsedData: ParsedResumeData; aiAnalysis: ResumeAnalysisResult }> {
  const clipped = rawText.slice(0, 24000);
  const schema = {
    type: Type.OBJECT,
    properties: {
      parsedData: {
        type: Type.OBJECT,
        properties: {
          fullName: { type: Type.STRING },
          email: { type: Type.STRING },
          phone: { type: Type.STRING },
          location: { type: Type.STRING },
          careerSummary: { type: Type.STRING },
          education: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                institution: { type: Type.STRING },
                degree: { type: Type.STRING },
                fieldOfStudy: { type: Type.STRING },
                startYear: { type: Type.STRING },
                endYear: { type: Type.STRING },
                grade: { type: Type.STRING },
              },
            },
          },
          workExperience: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                company: { type: Type.STRING },
                title: { type: Type.STRING },
                location: { type: Type.STRING },
                startDate: { type: Type.STRING },
                endDate: { type: Type.STRING },
                highlights: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
            },
          },
          technicalSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
          softSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
          projects: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                name: { type: Type.STRING },
                role: { type: Type.STRING },
                technologies: { type: Type.ARRAY, items: { type: Type.STRING } },
                description: { type: Type.STRING },
              },
            },
          },
          certifications: { type: Type.ARRAY, items: { type: Type.STRING } },
          achievements: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
      },
      aiAnalysis: {
        type: Type.OBJECT,
        properties: {
          technicalSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
          softSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
          experienceSummary: { type: Type.STRING },
          totalYearsEstimated: { type: Type.NUMBER },
          educationSummary: { type: Type.STRING },
          projectsSummary: { type: Type.ARRAY, items: { type: Type.STRING } },
          certificationsFound: { type: Type.ARRAY, items: { type: Type.STRING } },
          strengths: { type: Type.ARRAY, items: { type: Type.STRING } },
          improvementAreas: { type: Type.ARRAY, items: { type: Type.STRING } },
          suggestedJobRoles: { type: Type.ARRAY, items: { type: Type.STRING } },
          missingProfileInformation: { type: Type.ARRAY, items: { type: Type.STRING } },
          atsReadabilityScore: { type: Type.INTEGER },
          atsBreakdown: {
            type: Type.OBJECT,
            properties: {
              overallAtsScore: { type: Type.INTEGER, description: '0-100 ATS compatibility percentage' },
              formattingScore: { type: Type.INTEGER, description: '0-100 section structure and parser friendliness' },
              keywordScore: { type: Type.INTEGER, description: '0-100 industry & role keyword density' },
              impactScore: { type: Type.INTEGER, description: '0-100 action verbs and measurable outcome clarity' },
              completenessScore: { type: Type.INTEGER, description: '0-100 contact, summary, skills, experience, education coverage' },
              atsGrade: { type: Type.STRING, description: 'EXCELLENT | GOOD | NEEDS_IMPROVEMENT' },
              atsChecklist: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    check: { type: Type.STRING },
                    passed: { type: Type.BOOLEAN },
                    tip: { type: Type.STRING },
                  },
                },
              },
              atsIssuesToFix: { type: Type.ARRAY, items: { type: Type.STRING } },
              recommendedKeywordsToAdd: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
          },
        },
      },
    },
  };

  const result = await callStructuredAi<{ parsedData: ParsedResumeData; aiAnalysis: ResumeAnalysisResult }>({
    userId,
    operation: 'RESUME_PARSE_AND_ANALYZE',
    systemInstruction:
      'You are an accurate Indian career & ATS resume auditor. Extract only facts explicitly present in the resume text. NEVER invent skills, dates, degrees, companies, or achievements. Leave missing fields as empty strings or empty arrays. Evaluate how ATS-friendly the resume is with an honest percentage (0-100) across formattingScore, keywordScore, impactScore, and completenessScore, provide 5-6 concrete atsChecklist checks, list specific atsIssuesToFix from the candidate resume, and suggest relevant industry keywords only as optional recommendations.',
    prompt: `Extract structured resume fields and perform a comprehensive ATS-friendliness audit on this resume:\n\n${clipped}`,
    geminiSchema: schema,
    jsonSchemaName: 'ResumeParseAndAnalysis',
  });

  if (result.aiAnalysis?.atsBreakdown) {
    const score = Math.max(0, Math.min(100, Math.round(result.aiAnalysis.atsBreakdown.overallAtsScore || result.aiAnalysis.atsReadabilityScore || 0)));
    result.aiAnalysis.atsReadabilityScore = score;
    result.aiAnalysis.atsBreakdown.overallAtsScore = score;
    if (!result.aiAnalysis.atsBreakdown.atsGrade) {
      result.aiAnalysis.atsBreakdown.atsGrade =
        score >= 82 ? 'EXCELLENT' : score >= 65 ? 'GOOD' : 'NEEDS_IMPROVEMENT';
    }
  }
  return result;
}

export async function analyzeJobMatchWithAI(params: {
  resume: ResumeRecord;
  profile: CandidateProfile | null;
  job: JobRecord;
  userId: string;
}): Promise<{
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
}> {
  const schema = {
    type: Type.OBJECT,
    properties: {
      skillsScore: { type: Type.INTEGER, description: '0-100 score for skill overlap' },
      experienceScore: { type: Type.INTEGER, description: '0-100 score for experience compatibility' },
      roleScore: { type: Type.INTEGER, description: '0-100 score for role title/domain alignment' },
      educationScore: { type: Type.INTEGER, description: '0-100 score for education alignment' },
      locationScore: { type: Type.INTEGER, description: '0-100 score for India location/remote compatibility' },
      salaryScore: { type: Type.INTEGER, description: '0-100 score for salary expectation compatibility' },
      matchingSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
      missingSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
      unverifiedSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
      experienceCompatibility: { type: Type.STRING },
      educationCompatibility: { type: Type.STRING },
      locationCompatibility: { type: Type.STRING },
      aiRecommendation: { type: Type.STRING },
    },
  };

  const candidateContext = {
    resumeSkills: [
      ...params.resume.parsedData.technicalSkills,
      ...params.resume.parsedData.softSkills,
    ],
    profileSkills: params.profile?.skills ?? [],
    experienceYears: params.profile?.totalExperienceYears ?? params.resume.aiAnalysis?.totalYearsEstimated ?? 0,
    workExperience: params.resume.parsedData.workExperience,
    education: params.resume.parsedData.education,
    location: params.profile?.city || params.resume.parsedData.location,
    preferredLocations: params.profile?.preferredLocations ?? [],
    preferredWorkModes: params.profile?.preferredWorkModes ?? [],
    preferredRoles: params.profile?.preferredRoles ?? [],
    expectedSalaryInrMin: params.profile?.expectedSalaryInrMin ?? null,
    expectedSalaryInrMax: params.profile?.expectedSalaryInrMax ?? null,
  };

  const jobContext = {
    title: params.job.title,
    company: params.job.company,
    description: params.job.description.slice(0, 5000),
    requiredSkills: params.job.requiredSkills,
    preferredSkills: params.job.preferredSkills,
    experienceMinYears: params.job.experienceMinYears,
    experienceLevel: params.job.experienceLevel,
    educationRequirement: params.job.educationRequirement,
    locationDisplay: params.job.locationDisplay,
    workMode: params.job.workMode,
    salaryDisplay: params.job.salaryDisplay,
    salaryMinInr: params.job.salaryMinInr,
    salaryMaxInr: params.job.salaryMaxInr,
  };

  const raw = await callStructuredAi<Omit<Awaited<ReturnType<typeof analyzeJobMatchWithAI>>, 'overallScore'>>({
    userId: params.userId,
    operation: 'JOB_MATCH_SCORING',
    systemInstruction:
      'You are a transparent job matching analyst for India. Compare candidate resume/profile with the job description. Never treat missing resume information as proof the candidate lacks a skill—place uncertain/implicit items in unverifiedSkills. Keep scores 0-100 and provide clear, honest explanations.',
    prompt: `Candidate:\n${JSON.stringify(candidateContext)}\n\nJob:\n${JSON.stringify(jobContext)}`,
    geminiSchema: schema,
    jsonSchemaName: 'JobMatchAnalysis',
  });

  const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n || 0)));
  const skillsScore = clamp(raw.skillsScore);
  const experienceScore = clamp(raw.experienceScore);
  const roleScore = clamp(raw.roleScore);
  const educationScore = clamp(raw.educationScore);
  const locationScore = clamp(raw.locationScore);
  const salaryScore = clamp(raw.salaryScore);

  // Configurable weighted scoring: 40% Skills, 20% Experience, 15% Role, 10% Education, 10% Location, 5% Salary
  const overallScore = Math.round(
    skillsScore * 0.4 +
      experienceScore * 0.2 +
      roleScore * 0.15 +
      educationScore * 0.1 +
      locationScore * 0.1 +
      salaryScore * 0.05,
  );

  return {
    ...raw,
    overallScore,
    skillsScore,
    experienceScore,
    roleScore,
    educationScore,
    locationScore,
    salaryScore,
  };
}

export async function customizeResumeForJob(params: {
  resume: ResumeRecord;
  job: JobRecord;
  userId: string;
}): Promise<{
  customizedData: ParsedResumeData;
  diffSummary: CustomizedResumeVersion['diffSummary'];
}> {
  const schema = {
    type: Type.OBJECT,
    properties: {
      customizedData: {
        type: Type.OBJECT,
        properties: {
          fullName: { type: Type.STRING },
          email: { type: Type.STRING },
          phone: { type: Type.STRING },
          location: { type: Type.STRING },
          careerSummary: { type: Type.STRING },
          education: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                institution: { type: Type.STRING },
                degree: { type: Type.STRING },
                fieldOfStudy: { type: Type.STRING },
                startYear: { type: Type.STRING },
                endYear: { type: Type.STRING },
                grade: { type: Type.STRING },
              },
            },
          },
          workExperience: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                company: { type: Type.STRING },
                title: { type: Type.STRING },
                location: { type: Type.STRING },
                startDate: { type: Type.STRING },
                endDate: { type: Type.STRING },
                highlights: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
            },
          },
          technicalSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
          softSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
          projects: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                name: { type: Type.STRING },
                role: { type: Type.STRING },
                technologies: { type: Type.ARRAY, items: { type: Type.STRING } },
                description: { type: Type.STRING },
              },
            },
          },
          certifications: { type: Type.ARRAY, items: { type: Type.STRING } },
          achievements: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
      },
      diffSummary: {
        type: Type.OBJECT,
        properties: {
          reorderedProjects: { type: Type.ARRAY, items: { type: Type.STRING } },
          optimizedBulletPoints: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                original: { type: Type.STRING },
                improved: { type: Type.STRING },
              },
            },
          },
          highlightedMatchedSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
          atsKeywordNotes: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
      },
    },
  };

  return callStructuredAi<{
    customizedData: ParsedResumeData;
    diffSummary: CustomizedResumeVersion['diffSummary'];
  }>({
    userId: params.userId,
    operation: 'RESUME_CUSTOMIZE',
    systemInstruction:
      'You are an ethical Smart Resume Optimizer. STRICT RULES: NEVER invent work experience, NEVER invent skills or technologies not in the original resume, NEVER invent certifications or educational qualifications, NEVER alter employment dates or company/institution names. Only reorder existing projects/skills by relevance to the target job and polish existing wording for clarity and ATS alignment.',
    prompt: `Original Resume JSON:\n${JSON.stringify(params.resume.parsedData)}\n\nTarget Job:\nTitle: ${params.job.title}\nCompany: ${params.job.company}\nRequired Skills: ${params.job.requiredSkills.join(', ')}\nDescription: ${params.job.description.slice(0, 4500)}`,
    geminiSchema: schema,
    jsonSchemaName: 'CustomizedResume',
  });
}

export async function generateCoverLetterAI(params: {
  resume: ResumeRecord;
  customizedData?: ParsedResumeData | null;
  jobDescription: string;
  companyName: string;
  jobTitle: string;
  tone: 'PROFESSIONAL' | 'ENTHUSIASTIC' | 'FORMAL_GOVT';
  userId: string;
}): Promise<{ content: string }> {
  const schema = {
    type: Type.OBJECT,
    properties: {
      content: { type: Type.STRING },
    },
  };

  const sourceData = params.customizedData ?? params.resume.parsedData;
  return callStructuredAi<{ content: string }>({
    userId: params.userId,
    operation: 'COVER_LETTER_GENERATE',
    systemInstruction:
      'Write a concise, genuine, personalized cover letter tailored to an Indian hiring manager or recruitment board. Only reference experience, projects, and skills explicitly present in the candidate data. Never fabricate credentials.',
    prompt: `Tone: ${params.tone}\nCompany: ${params.companyName}\nRole: ${params.jobTitle}\nJob Description:\n${params.jobDescription.slice(0, 4000)}\n\nCandidate Resume Data:\n${JSON.stringify(sourceData)}`,
    geminiSchema: schema,
    jsonSchemaName: 'CoverLetterOutput',
  });
}

export async function generateInterviewPrepAI(params: {
  resume: ResumeRecord;
  job: JobRecord;
  userId: string;
}): Promise<{ questions: InterviewQuestionItem[] }> {
  const schema = {
    type: Type.OBJECT,
    properties: {
      questions: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            id: { type: Type.STRING },
            category: { type: Type.STRING, description: 'TECHNICAL | HR | CODING | SCENARIO' },
            difficulty: { type: Type.STRING, description: 'EASY | MEDIUM | HARD' },
            question: { type: Type.STRING },
            suggestedAnswer: { type: Type.STRING },
            keyPointsToCover: { type: Type.ARRAY, items: { type: Type.STRING } },
          },
        },
      },
    },
  };

  return callStructuredAi<{ questions: InterviewQuestionItem[] }>({
    userId: params.userId,
    operation: 'INTERVIEW_PREP',
    systemInstruction:
      'Generate 8 realistic interview questions tailored to the job description and the candidate resume (2 TECHNICAL, 2 HR, 2 CODING or DOMAIN, 2 SCENARIO). Include practical suggested answers grounded in the candidate background.',
    prompt: `Job: ${params.job.title} at ${params.job.company}\nLevel: ${params.job.experienceLevel}\nRequired Skills: ${params.job.requiredSkills.join(', ')}\nDescription: ${params.job.description.slice(0, 4000)}\n\nCandidate Resume:\n${JSON.stringify(params.resume.parsedData)}`,
    geminiSchema: schema,
    jsonSchemaName: 'InterviewPrepQuestions',
  });
}

export async function makeResumeAtsFriendlyAI(params: {
  resume: ResumeRecord;
  targetRole?: string;
  userId: string;
}): Promise<{
  atsFriendlyData: ParsedResumeData;
  beforeAtsScore: number;
  afterAtsScore: number;
  appliedImprovements: string[];
  diffSummary: CustomizedResumeVersion['diffSummary'];
}> {
  const schema = {
    type: Type.OBJECT,
    properties: {
      atsFriendlyData: {
        type: Type.OBJECT,
        properties: {
          fullName: { type: Type.STRING },
          email: { type: Type.STRING },
          phone: { type: Type.STRING },
          location: { type: Type.STRING },
          careerSummary: { type: Type.STRING },
          education: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                institution: { type: Type.STRING },
                degree: { type: Type.STRING },
                fieldOfStudy: { type: Type.STRING },
                startYear: { type: Type.STRING },
                endYear: { type: Type.STRING },
                grade: { type: Type.STRING },
              },
            },
          },
          workExperience: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                company: { type: Type.STRING },
                title: { type: Type.STRING },
                location: { type: Type.STRING },
                startDate: { type: Type.STRING },
                endDate: { type: Type.STRING },
                highlights: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
            },
          },
          technicalSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
          softSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
          projects: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                name: { type: Type.STRING },
                role: { type: Type.STRING },
                technologies: { type: Type.ARRAY, items: { type: Type.STRING } },
                description: { type: Type.STRING },
              },
            },
          },
          certifications: { type: Type.ARRAY, items: { type: Type.STRING } },
          achievements: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
      },
      beforeAtsScore: { type: Type.INTEGER },
      afterAtsScore: { type: Type.INTEGER },
      appliedImprovements: { type: Type.ARRAY, items: { type: Type.STRING } },
      diffSummary: {
        type: Type.OBJECT,
        properties: {
          reorderedProjects: { type: Type.ARRAY, items: { type: Type.STRING } },
          optimizedBulletPoints: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                original: { type: Type.STRING },
                improved: { type: Type.STRING },
              },
            },
          },
          highlightedMatchedSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
          atsKeywordNotes: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
      },
    },
  };

  const targetHint =
    params.targetRole?.trim() ||
    params.resume.aiAnalysis?.suggestedJobRoles?.[0] ||
    'Best-fit role from candidate background';

  const result = await callStructuredAi<{
    atsFriendlyData: ParsedResumeData;
    beforeAtsScore: number;
    afterAtsScore: number;
    appliedImprovements: string[];
    diffSummary: CustomizedResumeVersion['diffSummary'];
  }>({
    userId: params.userId,
    operation: 'RESUME_ATS_UPGRADE',
    systemInstruction:
      'You are an ethical ATS Resume Optimizer for Indian job seekers. Transform the uploaded resume into a clean, single-column ATS-compliant format. STRICT RULES: NEVER fabricate work experience, NEVER invent skills/tools not present in the original resume, NEVER alter dates, company names, or degrees. Rewrite weak or passive bullets using strong action verbs and crisp ATS phrasing based strictly on existing facts, write a clear ATS-ready career summary, group technicalSkills cleanly, and score honest beforeAtsScore and afterAtsScore (0-100).',
    prompt: `Target Career Focus: ${targetHint}\nPrevious ATS Score: ${params.resume.aiAnalysis?.atsReadabilityScore ?? 60}%\nPrevious ATS Issues: ${JSON.stringify(params.resume.aiAnalysis?.atsBreakdown?.atsIssuesToFix ?? params.resume.aiAnalysis?.improvementAreas ?? [])}\n\nCandidate Previous Resume JSON:\n${JSON.stringify(params.resume.parsedData)}\n\nOriginal Extracted Text:\n${params.resume.rawText.slice(0, 8000)}`,
    geminiSchema: schema,
    jsonSchemaName: 'AtsFriendlyResumeUpgrade',
  });

  const before = Math.max(
    0,
    Math.min(100, Math.round(result.beforeAtsScore || params.resume.aiAnalysis?.atsReadabilityScore || 55)),
  );
  const after = Math.max(before, Math.min(100, Math.round(result.afterAtsScore || Math.min(96, before + 22))));
  return {
    ...result,
    beforeAtsScore: before,
    afterAtsScore: after,
  };
}

export interface DiscoveredPortalJobItem {
  title: string;
  company: string;
  portalName: string;
  location: string;
  workMode: 'ONSITE' | 'HYBRID' | 'REMOTE' | 'WFH';
  experienceLevel: 'INTERNSHIP' | 'FRESHER' | 'EXPERIENCED';
  salaryDisplay: string;
  requiredSkills: string[];
  description: string;
  applyUrl: string;
}

export async function discoverJobsAcrossPortalsAI(params: {
  resume: ResumeRecord;
  profile: CandidateProfile | null;
  portals: string[];
  preferredRole?: string;
  preferredLocation?: string;
  userId: string;
}): Promise<{
  searchedRoles: string[];
  searchedLocation: string;
  jobs: DiscoveredPortalJobItem[];
  groundingSources: Array<{ title: string; url: string }>;
  groundingNote?: string;
}> {
  const roles = params.preferredRole?.trim()
    ? [params.preferredRole.trim()]
    : (
        params.profile?.preferredRoles?.length
          ? params.profile.preferredRoles
          : params.resume.aiAnalysis?.suggestedJobRoles ?? []
      ).slice(0, 3);

  const effectiveRoles = roles.length
    ? roles
    : [
        params.resume.parsedData.workExperience?.[0]?.title ||
          `${params.resume.parsedData.technicalSkills.slice(0, 2).join(' ')} Developer`.trim() ||
          'Software Engineer',
      ];

  const location =
    params.preferredLocation?.trim() ||
    params.profile?.city ||
    params.resume.parsedData.location ||
    'India';

  const topSkills = Array.from(
    new Set([
      ...params.resume.parsedData.technicalSkills,
      ...(params.profile?.skills ?? []),
    ]),
  ).slice(0, 10);

  const selectedPortals = params.portals.length
    ? params.portals
    : ['LinkedIn', 'Naukri.com', 'Indeed India', 'Internshala', 'Foundit', 'Wellfound', 'Company Career Pages'];

  let ai: GoogleGenAI;
  try {
    ai = getGeminiClient();
  } catch (err) {
    return {
      searchedRoles: effectiveRoles,
      searchedLocation: location,
      jobs: [],
      groundingSources: [],
      groundingNote: err instanceof Error ? err.message : 'AI key unavailable for web grounding.',
    };
  }

  const prompt = `Search the web using Google Search right now for CURRENT, ACTIVE job openings in India matching this candidate resume across these portals: ${selectedPortals.join(', ')}.

Candidate Profile:
- Target Roles: ${effectiveRoles.join(', ')}
- Skills: ${topSkills.join(', ')}
- Preferred Location: ${location} (and Remote India)
- Estimated Experience Years: ${params.profile?.totalExperienceYears ?? params.resume.aiAnalysis?.totalYearsEstimated ?? 0}

Instructions:
1. Search live listings on LinkedIn (linkedin.com/jobs), Naukri.com (naukri.com), Indeed India (in.indeed.com), Internshala, Foundit, Wellfound, NCS, and Indian company career portals.
2. Return 8 to 12 REAL job listings actually found in your Google Search results (never invent URLs, companies, or fake job IDs).
3. Respond ONLY with a JSON array wrapped in \`\`\`json ... \`\`\` where each item has exact keys:
   - "title": string
   - "company": string
   - "portalName": string (e.g. "LinkedIn", "Naukri.com", "Indeed India", "Internshala", "Foundit", "Wellfound", "NCS", "Company Career Page")
   - "location": string (city, India or Remote India)
   - "workMode": "ONSITE" | "HYBRID" | "REMOTE" | "WFH"
   - "experienceLevel": "INTERNSHIP" | "FRESHER" | "EXPERIENCED"
   - "salaryDisplay": string (INR LPA if found, else "As per company norms")
   - "requiredSkills": string[]
   - "description": string (concise 2-3 sentence summary of role requirements)
   - "applyUrl": string (the actual https:// URL from search results)`;

  const maxAttempts = 2;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: prompt,
        config: {
          tools: [{ googleSearch: {} }],
        },
      });

      const rawText = (response.text ?? '').trim();
      const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
      const groundingSources = chunks
        .map((c) => ({
          title: c.web?.title || 'Job Portal Source',
          url: c.web?.uri || '',
        }))
        .filter((s) => /^https?:\/\//i.test(s.url));

      let jsonPayload = rawText;
      const fenced = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i);
      if (fenced?.[1]) {
        jsonPayload = fenced[1].trim();
      } else {
        const arrayMatch = rawText.match(/\[[\s\S]*\]/);
        if (arrayMatch?.[0]) jsonPayload = arrayMatch[0];
      }

      let parsedList: DiscoveredPortalJobItem[] = [];
      try {
        const parsed = JSON.parse(jsonPayload);
        if (Array.isArray(parsed)) {
          parsedList = parsed as DiscoveredPortalJobItem[];
        }
      } catch {
        parsedList = [];
      }

      const validJobs = parsedList
        .filter((item) => item && typeof item.title === 'string' && item.title.trim())
        .map((item, idx) => {
          const rawUrl = typeof item.applyUrl === 'string' ? item.applyUrl.trim() : '';
          const fallbackUrl = groundingSources[idx % Math.max(1, groundingSources.length)]?.url || '';
          const applyUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : fallbackUrl;
          return {
            title: item.title.trim(),
            company: (item.company || 'Employer').trim(),
            portalName: (item.portalName || 'Job Portal').trim(),
            location: (item.location || location || 'India').trim(),
            workMode: (['ONSITE', 'HYBRID', 'REMOTE', 'WFH'].includes(item.workMode)
              ? item.workMode
              : 'ONSITE') as DiscoveredPortalJobItem['workMode'],
            experienceLevel: (['INTERNSHIP', 'FRESHER', 'EXPERIENCED'].includes(item.experienceLevel)
              ? item.experienceLevel
              : 'EXPERIENCED') as DiscoveredPortalJobItem['experienceLevel'],
            salaryDisplay: item.salaryDisplay?.trim() || 'As per company norms',
            requiredSkills: Array.isArray(item.requiredSkills) ? item.requiredSkills.map(String) : topSkills.slice(0, 5),
            description: item.description?.trim() || `Role discovered via ${item.portalName || 'job portal'} matching ${effectiveRoles[0]}.`,
            applyUrl,
          };
        })
        .filter((j) => /^https?:\/\//i.test(j.applyUrl));

      await logAiUsage({
        userId: params.userId,
        provider: 'gemini',
        model: GEMINI_MODEL,
        operation: 'PORTAL_JOB_DISCOVERY',
        promptTokens: response.usageMetadata?.promptTokenCount ?? 0,
        completionTokens: response.usageMetadata?.candidatesTokenCount ?? 0,
        status: 'SUCCESS',
      });

      return {
        searchedRoles: effectiveRoles,
        searchedLocation: location,
        jobs: validJobs,
        groundingSources,
      };
    } catch (error) {
      const rawMsg = error instanceof Error ? error.message : 'Portal discovery error';
      const isUnavailable = rawMsg.includes('503') || rawMsg.includes('UNAVAILABLE');
      if (isUnavailable && attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }

      let cleanMsg = rawMsg;
      try {
        const parsedErr = JSON.parse(rawMsg) as { error?: { message?: string } };
        if (parsedErr?.error?.message) {
          cleanMsg = parsedErr.error.message;
        }
      } catch {
        // plain string
      }

      await logAiUsage({
        userId: params.userId,
        provider: 'gemini',
        model: GEMINI_MODEL,
        operation: 'PORTAL_JOB_DISCOVERY',
        status: 'FAILED',
        errorMessage: cleanMsg,
      });

      return {
        searchedRoles: effectiveRoles,
        searchedLocation: location,
        jobs: [],
        groundingSources: [],
        groundingNote: cleanMsg,
      };
    }
  }

  return {
    searchedRoles: effectiveRoles,
    searchedLocation: location,
    jobs: [],
    groundingSources: [],
  };
}
