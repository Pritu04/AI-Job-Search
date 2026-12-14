import crypto from 'node:crypto';
import net from 'node:net';
import Parser from 'rss-parser';
import { getDb, toBool } from '../db/database.ts';

const rssParser = new Parser({ timeout: 10000 });

const KNOWN_SKILLS = [
  'JavaScript', 'TypeScript', 'React', 'Next.js', 'Node.js', 'Express', 'Python',
  'Django', 'FastAPI', 'Java', 'Spring Boot', 'SQL', 'PostgreSQL', 'MySQL', 'MongoDB',
  'Redis', 'Docker', 'Kubernetes', 'AWS', 'Azure', 'GCP', 'HTML', 'CSS', 'Tailwind CSS',
  'Git', 'REST API', 'GraphQL', 'Machine Learning', 'Data Analysis', 'Power BI',
  'Tableau', 'Excel', 'Pandas', 'NumPy', 'PyTorch', 'TensorFlow', 'C++', 'C#', '.NET',
  'Go', 'Linux', 'CI/CD', 'QA Testing', 'Selenium', 'Figma', 'Product Management',
  'Digital Marketing', 'Accounting', 'Tally', 'HR', 'Recruitment', 'Communication',
];

const INDIA_CITY_TO_STATE: Record<string, string> = {
  bengaluru: 'Karnataka',
  bangalore: 'Karnataka',
  mysuru: 'Karnataka',
  mumbai: 'Maharashtra',
  pune: 'Maharashtra',
  nagpur: 'Maharashtra',
  hyderabad: 'Telangana',
  chennai: 'Tamil Nadu',
  coimbatore: 'Tamil Nadu',
  delhi: 'Delhi NCR',
  'new delhi': 'Delhi NCR',
  gurugram: 'Haryana',
  gurgaon: 'Haryana',
  noida: 'Uttar Pradesh',
  lucknow: 'Uttar Pradesh',
  kolkata: 'West Bengal',
  ahmedabad: 'Gujarat',
  surat: 'Gujarat',
  jaipur: 'Rajasthan',
  chandigarh: 'Chandigarh',
  kochi: 'Kerala',
  thiruvananthapuram: 'Kerala',
  indore: 'Madhya Pradesh',
  bhubaneswar: 'Odisha',
};

export function validateExternalUrlSafe(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only HTTP/HTTPS URLs are allowed.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host === '169.254.169.254'
  ) {
    throw new Error('Private or loopback hosts are blocked.');
  }
  if (net.isIPv4(host)) {
    const [a, b] = host.split('.').map(Number);
    if (a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) {
      throw new Error('Private IP ranges are blocked.');
    }
  }
  return parsed;
}

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractSkillsFromText(text: string): string[] {
  const lower = text.toLowerCase();
  const found: string[] = [];
  for (const skill of KNOWN_SKILLS) {
    const escaped = skill.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i');
    if (regex.test(lower)) {
      found.push(skill);
    }
  }
  return Array.from(new Set(found));
}

export function classifyJobMetadata(title: string, desc: string, locationRaw: string) {
  const combined = `${title} ${desc}`.toLowerCase();
  const locLower = locationRaw.toLowerCase();

  let city = 'Remote (India)';
  let state = 'All India';
  for (const [cityKey, mappedState] of Object.entries(INDIA_CITY_TO_STATE)) {
    if (locLower.includes(cityKey)) {
      city = cityKey.replace(/\b\w/g, (c) => c.toUpperCase());
      state = mappedState;
      break;
    }
  }

  let workMode: 'ONSITE' | 'HYBRID' | 'REMOTE' | 'WFH' = 'ONSITE';
  if (combined.includes('work from home') || combined.includes('wfh')) workMode = 'WFH';
  else if (combined.includes('remote') || locLower.includes('remote') || locLower.includes('anywhere') || locLower.includes('worldwide')) workMode = 'REMOTE';
  else if (combined.includes('hybrid')) workMode = 'HYBRID';

  let experienceLevel: 'INTERNSHIP' | 'FRESHER' | 'EXPERIENCED' = 'EXPERIENCED';
  let experienceMinYears = 1;
  if (combined.includes('intern')) {
    experienceLevel = 'INTERNSHIP';
    experienceMinYears = 0;
  } else if (combined.includes('fresher') || combined.includes('entry level') || combined.includes('junior') || combined.includes('graduate')) {
    experienceLevel = 'FRESHER';
    experienceMinYears = 0;
  } else if (combined.includes('senior') || combined.includes('lead') || combined.includes('principal')) {
    experienceMinYears = 4;
  }

  const sector: 'GOVERNMENT' | 'PRIVATE' =
    combined.includes('government') ||
    combined.includes('sarkari') ||
    combined.includes('psu') ||
    combined.includes('ministry') ||
    combined.includes('national career service')
      ? 'GOVERNMENT'
      : 'PRIVATE';

  const isIt =
    /software|developer|engineer|data|python|java|react|node|cloud|devops|qa|ai|ml|full stack|frontend|backend|cyber|analyst/.test(
      combined,
    );
  const category: 'IT' | 'NON_IT' = isIt ? 'IT' : 'NON_IT';

  return {
    city,
    state,
    workMode,
    experienceLevel,
    experienceMinYears,
    sector,
    category,
    locationDisplay:
      workMode === 'REMOTE' || workMode === 'WFH'
        ? `${city === 'Remote (India)' ? 'Remote — India' : `${city}, ${state} (${workMode})`}`
        : `${city}, ${state}`,
  };
}

interface NormalizedCollectedJob {
  externalJobId: string;
  title: string;
  company: string;
  description: string;
  originalUrl: string;
  postedAt: string;
  salaryDisplay: string;
  salaryMinInr: number | null;
  salaryMaxInr: number | null;
  locationRaw: string;
  employmentType: 'FULL_TIME' | 'PART_TIME' | 'INTERNSHIP' | 'CONTRACT';
}

async function fetchJobicyIndia(baseUrl: string): Promise<NormalizedCollectedJob[]> {
  const res = await fetch(baseUrl, { signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`Jobicy API returned ${res.status}`);
  const data = (await res.json()) as {
    jobs?: Array<{
      id: number | string;
      url: string;
      jobTitle: string;
      companyName: string;
      jobGeo?: string;
      jobType?: string[];
      pubDate?: string;
      jobDescription?: string;
      salaryMin?: number;
      salaryMax?: number;
      salaryCurrency?: string;
    }>;
  };
  return (data.jobs ?? []).map((j) => ({
    externalJobId: String(j.id),
    title: j.jobTitle,
    company: j.companyName,
    description: stripHtml(j.jobDescription || ''),
    originalUrl: j.url,
    postedAt: j.pubDate ? new Date(j.pubDate).toISOString() : new Date().toISOString(),
    salaryDisplay:
      j.salaryMin && j.salaryMax
        ? `${j.salaryCurrency || 'USD'} ${j.salaryMin.toLocaleString()} – ${j.salaryMax.toLocaleString()}`
        : 'Competitive / Not disclosed',
    salaryMinInr: null,
    salaryMaxInr: null,
    locationRaw: j.jobGeo || 'India Remote',
    employmentType: j.jobType?.some((t) => t.toLowerCase().includes('intern'))
      ? 'INTERNSHIP'
      : j.jobType?.some((t) => t.toLowerCase().includes('contract'))
        ? 'CONTRACT'
        : 'FULL_TIME',
  }));
}

async function fetchRemotiveJobs(baseUrl: string): Promise<NormalizedCollectedJob[]> {
  const res = await fetch(baseUrl, { signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`Remotive API returned ${res.status}`);
  const data = (await res.json()) as {
    jobs?: Array<{
      id: number;
      url: string;
      title: string;
      company_name: string;
      candidate_required_location?: string;
      job_type?: string;
      publication_date?: string;
      salary?: string;
      description?: string;
    }>;
  };
  const indiaEligible = (data.jobs ?? []).filter((j) => {
    const geo = (j.candidate_required_location || '').toLowerCase();
    return (
      !geo ||
      geo.includes('india') ||
      geo.includes('worldwide') ||
      geo.includes('anywhere') ||
      geo.includes('apac') ||
      geo.includes('asia')
    );
  });
  return indiaEligible.slice(0, 25).map((j) => ({
    externalJobId: String(j.id),
    title: j.title,
    company: j.company_name,
    description: stripHtml(j.description || ''),
    originalUrl: j.url,
    postedAt: j.publication_date ? new Date(j.publication_date).toISOString() : new Date().toISOString(),
    salaryDisplay: j.salary?.trim() || 'Competitive / Remote',
    salaryMinInr: null,
    salaryMaxInr: null,
    locationRaw: j.candidate_required_location || 'Remote — India Eligible',
    employmentType: j.job_type === 'contract' ? 'CONTRACT' : 'FULL_TIME',
  }));
}

async function fetchHimalayasJobs(baseUrl: string): Promise<NormalizedCollectedJob[]> {
  const res = await fetch(baseUrl, { signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`Himalayas API returned ${res.status}`);
  const data = (await res.json()) as {
    jobs?: Array<{
      guid?: string;
      title: string;
      companyName: string;
      applicationLink?: string;
      locationRestrictions?: string[];
      employmentType?: string;
      pubDate?: number;
      description?: string;
      minSalary?: number;
      maxSalary?: number;
      currency?: string;
    }>;
  };
  const eligible = (data.jobs ?? []).filter((j) => {
    const locs = j.locationRestrictions ?? [];
    if (locs.length === 0) return true;
    return locs.some((l) => /india|worldwide|anywhere|asia|apac/i.test(l));
  });
  return eligible.slice(0, 25).map((j) => ({
    externalJobId: j.guid || `${j.companyName}-${j.title}`,
    title: j.title,
    company: j.companyName,
    description: stripHtml(j.description || ''),
    originalUrl: j.applicationLink || 'https://himalayas.app/jobs',
    postedAt: j.pubDate ? new Date(j.pubDate * 1000).toISOString() : new Date().toISOString(),
    salaryDisplay:
      j.minSalary && j.maxSalary
        ? `${j.currency || 'USD'} ${j.minSalary.toLocaleString()} – ${j.maxSalary.toLocaleString()}`
        : 'Not disclosed',
    salaryMinInr: null,
    salaryMaxInr: null,
    locationRaw: (j.locationRestrictions ?? []).join(', ') || 'Remote — India Eligible',
    employmentType: 'FULL_TIME',
  }));
}

async function fetchAdzunaIndia(baseUrl: string): Promise<NormalizedCollectedJob[]> {
  const appId = process.env.ADZUNA_APP_ID?.trim();
  const appKey = process.env.ADZUNA_APP_KEY?.trim();
  if (!appId || !appKey) {
    throw new Error('ADZUNA_APP_ID and ADZUNA_APP_KEY are required in .env for Adzuna India API.');
  }
  const url = `${baseUrl}?app_id=${encodeURIComponent(appId)}&app_key=${encodeURIComponent(appKey)}&results_per_page=25&where=India`;
  const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`Adzuna India API returned ${res.status}`);
  const data = (await res.json()) as {
    results?: Array<{
      id: string;
      title: string;
      company?: { display_name?: string };
      description?: string;
      redirect_url: string;
      created?: string;
      salary_min?: number;
      salary_max?: number;
      location?: { display_name?: string };
      contract_time?: string;
    }>;
  };
  return (data.results ?? []).map((j) => ({
    externalJobId: String(j.id),
    title: stripHtml(j.title),
    company: j.company?.display_name || 'Verified Employer',
    description: stripHtml(j.description || ''),
    originalUrl: j.redirect_url,
    postedAt: j.created ? new Date(j.created).toISOString() : new Date().toISOString(),
    salaryDisplay:
      j.salary_min && j.salary_max
        ? `INR ${Math.round(j.salary_min).toLocaleString('en-IN')} – ${Math.round(j.salary_max).toLocaleString('en-IN')}`
        : 'As per industry norms',
    salaryMinInr: j.salary_min ? Math.round(j.salary_min) : null,
    salaryMaxInr: j.salary_max ? Math.round(j.salary_max) : null,
    locationRaw: j.location?.display_name || 'India',
    employmentType: j.contract_time === 'part_time' ? 'PART_TIME' : 'FULL_TIME',
  }));
}

async function fetchJoobleIndia(baseUrl: string): Promise<NormalizedCollectedJob[]> {
  const apiKey = process.env.JOOBLE_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('JOOBLE_API_KEY is required in .env for Jooble India API.');
  }
  const endpoint = `${baseUrl.replace(/\/$/, '')}/${encodeURIComponent(apiKey)}`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ keywords: 'software data analyst developer', location: 'India' }),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`Jooble India API returned ${res.status}`);
  const data = (await res.json()) as {
    jobs?: Array<{
      id?: string | number;
      title: string;
      company?: string;
      snippet?: string;
      link: string;
      updated?: string;
      salary?: string;
      location?: string;
    }>;
  };
  return (data.jobs ?? []).map((j, idx) => ({
    externalJobId: String(j.id ?? `${idx}-${j.link}`),
    title: stripHtml(j.title),
    company: j.company || 'Employer via Jooble',
    description: stripHtml(j.snippet || ''),
    originalUrl: j.link,
    postedAt: j.updated ? new Date(j.updated).toISOString() : new Date().toISOString(),
    salaryDisplay: j.salary?.trim() || 'Not disclosed',
    salaryMinInr: null,
    salaryMaxInr: null,
    locationRaw: j.location || 'India',
    employmentType: 'FULL_TIME',
  }));
}

async function fetchRssFeed(baseUrl: string): Promise<NormalizedCollectedJob[]> {
  validateExternalUrlSafe(baseUrl);
  const feed = await rssParser.parseURL(baseUrl);
  return (feed.items ?? []).slice(0, 25).map((item, idx) => ({
    externalJobId: item.guid || item.link || `${idx}-${item.title}`,
    title: stripHtml(item.title || 'Job Opening'),
    company: feed.title || 'Authorized Career Feed',
    description: stripHtml(item.contentSnippet || item.content || item.summary || ''),
    originalUrl: item.link || baseUrl,
    postedAt: item.isoDate ? new Date(item.isoDate).toISOString() : new Date().toISOString(),
    salaryDisplay: 'As per notification',
    salaryMinInr: null,
    salaryMaxInr: null,
    locationRaw: 'India',
    employmentType: 'FULL_TIME',
  }));
}

export async function runJobCollectionForSource(sourceId: string): Promise<{
  sourceName: string;
  fetched: number;
  inserted: number;
  duplicates: number;
  status: 'SUCCESS' | 'SKIPPED_NO_CREDENTIALS' | 'FAILED';
  errorMessage?: string;
}> {
  const db = getDb();
  const source = await db.queryOne<{
    id: string;
    name: string;
    connector_type: string;
    base_url: string;
    is_enabled: unknown;
    requires_api_key: unknown;
  }>('SELECT * FROM job_sources WHERE id = $1', [sourceId]);

  if (!source) {
    throw new Error('Job source not found');
  }
  if (!toBool(source.is_enabled)) {
    return { sourceName: source.name, fetched: 0, inserted: 0, duplicates: 0, status: 'SKIPPED_NO_CREDENTIALS', errorMessage: 'Source disabled' };
  }

  const runId = crypto.randomUUID();
  const startedAt = new Date().toISOString();

  await db.execute(
    `INSERT INTO job_search_runs (id, source_id, status, started_at) VALUES ($1, $2, 'RUNNING', $3)`,
    [runId, source.id, startedAt],
  );

  try {
    let items: NormalizedCollectedJob[] = [];
    switch (source.connector_type) {
      case 'JOBICY_INDIA':
        items = await fetchJobicyIndia(source.base_url);
        break;
      case 'REMOTIVE':
        items = await fetchRemotiveJobs(source.base_url);
        break;
      case 'HIMALAYAS':
        items = await fetchHimalayasJobs(source.base_url);
        break;
      case 'ADZUNA_IN':
        items = await fetchAdzunaIndia(source.base_url);
        break;
      case 'JOOBLE_IN':
        items = await fetchJoobleIndia(source.base_url);
        break;
      case 'RSS_FEED':
        items = await fetchRssFeed(source.base_url);
        break;
      default:
        throw new Error(`Unsupported connector type: ${source.connector_type}`);
    }

    let inserted = 0;
    let duplicates = 0;
    const now = new Date().toISOString();

    for (const item of items) {
      if (!item.title || !item.originalUrl) continue;
      const dedupKey = `${item.title.toLowerCase().trim()}|${item.company.toLowerCase().trim()}|${item.locationRaw.toLowerCase().trim()}`;
      const dedupHash = crypto.createHash('sha256').update(dedupKey).digest('hex');

      const existing = await db.queryOne<{ id: string }>(
        'SELECT id FROM jobs WHERE (source_id = $1 AND external_job_id = $2) OR dedup_hash = $3',
        [source.id, item.externalJobId, dedupHash],
      );

      if (existing) {
        duplicates += 1;
        await db.execute(
          'UPDATE jobs SET last_verified_at = $1, is_active = $2, updated_at = $3 WHERE id = $4',
          [now, true, now, existing.id],
        );
        continue;
      }

      const meta = classifyJobMetadata(item.title, item.description, item.locationRaw);
      const skills = extractSkillsFromText(`${item.title} ${item.description}`);

      await db.execute(
        `INSERT INTO jobs (
          id, source_id, source_name, external_job_id, dedup_hash, title, company, description,
          required_skills, preferred_skills, experience_min_years, experience_level, education_requirement,
          salary_min_inr, salary_max_inr, salary_display, city, state, country, location_display,
          employment_type, work_mode, sector, category, posted_at, original_url, is_active,
          last_verified_at, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8,
          $9, $10, $11, $12, $13,
          $14, $15, $16, $17, $18, 'India', $19,
          $20, $21, $22, $23, $24, $25, $26,
          $27, $28, $29
        )`,
        [
          crypto.randomUUID(),
          source.id,
          source.name,
          item.externalJobId,
          dedupHash,
          item.title,
          item.company,
          item.description || 'View full job description on the original employer link.',
          JSON.stringify(skills.slice(0, 8)),
          JSON.stringify(skills.slice(8, 14)),
          meta.experienceMinYears,
          meta.experienceLevel,
          'Relevant Degree / Diploma or Equivalent Experience',
          item.salaryMinInr,
          item.salaryMaxInr,
          item.salaryDisplay,
          meta.city,
          meta.state,
          meta.locationDisplay,
          item.employmentType,
          meta.workMode,
          meta.sector,
          meta.category,
          item.postedAt,
          item.originalUrl,
          true,
          now,
          now,
          now,
        ],
      );
      inserted += 1;
    }

    // Mark jobs older than 45 days without verification as expired
    const cutoff = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString();
    await db.execute('UPDATE jobs SET is_active = $1 WHERE last_verified_at < $2', [false, cutoff]);

    const completedAt = new Date().toISOString();
    await db.execute(
      `UPDATE job_search_runs SET status = 'SUCCESS', jobs_fetched = $1, jobs_inserted = $2, jobs_duplicates = $3, completed_at = $4 WHERE id = $5`,
      [items.length, inserted, duplicates, completedAt, runId],
    );
    await db.execute(
      `UPDATE job_sources SET last_run_at = $1, last_status = 'SUCCESS', total_jobs_collected = total_jobs_collected + $2, updated_at = $3 WHERE id = $4`,
      [completedAt, inserted, completedAt, source.id],
    );

    return { sourceName: source.name, fetched: items.length, inserted, duplicates, status: 'SUCCESS' };
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Collection error';
    const isMissingCreds = msg.includes('required in .env');
    const finalStatus = isMissingCreds ? 'SKIPPED_NO_CREDENTIALS' : 'FAILED';
    const completedAt = new Date().toISOString();

    await db.execute(
      `UPDATE job_search_runs SET status = $1, error_message = $2, completed_at = $3 WHERE id = $4`,
      [finalStatus, msg, completedAt, runId],
    );
    await db.execute(
      `UPDATE job_sources SET last_run_at = $1, last_status = $2, updated_at = $3 WHERE id = $4`,
      [completedAt, finalStatus, completedAt, source.id],
    );

    return { sourceName: source.name, fetched: 0, inserted: 0, duplicates: 0, status: finalStatus, errorMessage: msg };
  }
}

export async function runAllEnabledJobCollectors(): Promise<Array<Awaited<ReturnType<typeof runJobCollectionForSource>>>> {
  const db = getDb();
  const sources = await db.queryAll<{ id: string; is_enabled: unknown }>('SELECT id, is_enabled FROM job_sources');
  const results = [];
  for (const s of sources) {
    if (toBool(s.is_enabled)) {
      results.push(await runJobCollectionForSource(s.id));
    }
  }
  return results;
}

export interface DirectPortalJob {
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

const PORTAL_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
};

async function fetchLinkedInIndiaJobs(keywords: string, location: string): Promise<DirectPortalJob[]> {
  const loc = location && location.toLowerCase() !== 'india' ? `${location}, India` : 'India';
  const url = `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=${encodeURIComponent(keywords)}&location=${encodeURIComponent(loc)}&start=0`;
  const res = await fetch(url, { headers: PORTAL_HEADERS, signal: AbortSignal.timeout(9000) });
  if (!res.ok) return [];
  const html = await res.text();
  const items = html.split('<li>');
  const out: DirectPortalJob[] = [];

  for (const block of items) {
    const hrefMatch = block.match(/href="(https:\/\/[a-z.]*linkedin\.com\/jobs\/view\/[^"?\s]+)/i);
    const titleMatch = block.match(/<h3[^>]*class="[^"]*base-search-card__title[^"]*"[^>]*>([\s\S]*?)<\/h3>/i);
    const companyMatch =
      block.match(/<h4[^>]*class="[^"]*base-search-card__subtitle[^"]*"[^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i) ||
      block.match(/<h4[^>]*class="[^"]*base-search-card__subtitle[^"]*"[^>]*>([\s\S]*?)<\/h4>/i);
    const locMatch = block.match(/<span[^>]*class="[^"]*job-search-card__location[^"]*"[^>]*>([\s\S]*?)<\/span>/i);

    const title = stripHtml(titleMatch?.[1] || '');
    const company = stripHtml(companyMatch?.[1] || '');
    const jobLoc = stripHtml(locMatch?.[1] || loc);
    const applyUrl = hrefMatch?.[1]?.trim() || '';

    if (!title || !applyUrl) continue;
    const meta = classifyJobMetadata(title, `${keywords} ${jobLoc}`, jobLoc);
    out.push({
      title,
      company: company || 'Employer via LinkedIn',
      portalName: 'LinkedIn',
      location: jobLoc || loc,
      workMode: meta.workMode,
      experienceLevel: meta.experienceLevel,
      salaryDisplay: 'View on LinkedIn',
      requiredSkills: extractSkillsFromText(`${title} ${keywords}`),
      description: `${title} opening at ${company || 'verified employer'} in ${jobLoc || loc}. Discovered on LinkedIn Jobs India matching your resume skills (${keywords}).`,
      applyUrl,
    });
    if (out.length >= 8) break;
  }
  return out;
}

async function fetchInternshalaJobs(keywords: string): Promise<DirectPortalJob[]> {
  const slug = keywords.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'software';
  const url = `https://internshala.com/jobs/keywords-${encodeURIComponent(slug)}/`;
  const res = await fetch(url, { headers: PORTAL_HEADERS, signal: AbortSignal.timeout(9000) });
  if (!res.ok) return [];
  const html = await res.text();
  const matches = [...html.matchAll(/href="(\/job\/detail\/[^"]+)"[^>]*>([^<]+)<\/a>/gi)];
  const seen = new Set<string>();
  const out: DirectPortalJob[] = [];

  for (const m of matches) {
    const pathPart = m[1].trim();
    const title = stripHtml(m[2]);
    if (!title || title.length < 3 || seen.has(pathPart)) continue;
    seen.add(pathPart);

    const locMatch = pathPart.match(/job-in-([a-z-]+)-at-/i);
    const companyMatch = pathPart.match(/-at-([a-z0-9-]+?)\d*$/i);
    const loc = pathPart.includes('remote-')
      ? 'Remote — India'
      : locMatch?.[1]
        ? `${locMatch[1].replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())}, India`
        : 'India';
    const company = companyMatch?.[1]
      ? companyMatch[1].replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
      : 'Employer via Internshala';
    const meta = classifyJobMetadata(title, keywords, loc);

    out.push({
      title,
      company,
      portalName: 'Internshala',
      location: loc,
      workMode: pathPart.includes('remote-') ? 'REMOTE' : meta.workMode,
      experienceLevel: 'FRESHER',
      salaryDisplay: 'Listed on Internshala',
      requiredSkills: extractSkillsFromText(`${title} ${keywords}`),
      description: `${title} role at ${company} (${loc}) discovered on Internshala matching your resume profile.`,
      applyUrl: `https://internshala.com${pathPart}`,
    });
    if (out.length >= 5) break;
  }
  return out;
}

async function fetchRemotiveSearchJobs(keywords: string): Promise<DirectPortalJob[]> {
  const url = `https://remotive.com/api/remote-jobs?search=${encodeURIComponent(keywords)}&limit=10`;
  const res = await fetch(url, { headers: PORTAL_HEADERS, signal: AbortSignal.timeout(9000) });
  if (!res.ok) return [];
  const data = (await res.json()) as {
    jobs?: Array<{
      url: string;
      title: string;
      company_name: string;
      candidate_required_location?: string;
      salary?: string;
      description?: string;
    }>;
  };
  const out: DirectPortalJob[] = [];
  for (const j of data.jobs ?? []) {
    const geo = (j.candidate_required_location || '').toLowerCase();
    if (geo && !/india|worldwide|anywhere|apac|asia/i.test(geo)) continue;
    const desc = stripHtml(j.description || '');
    out.push({
      title: j.title,
      company: j.company_name,
      portalName: 'Remotive',
      location: j.candidate_required_location || 'Remote — India Eligible',
      workMode: 'REMOTE',
      experienceLevel: classifyJobMetadata(j.title, desc, 'Remote').experienceLevel,
      salaryDisplay: j.salary?.trim() || 'Competitive Remote Package',
      requiredSkills: extractSkillsFromText(`${j.title} ${desc}`),
      description: desc.slice(0, 600),
      applyUrl: j.url,
    });
    if (out.length >= 5) break;
  }
  return out;
}

export async function fetchDirectPortalJobsForResume(params: {
  roles: string[];
  skills: string[];
  location: string;
  portals: string[];
}): Promise<DirectPortalJob[]> {
  const roleQuery = params.roles[0] || params.skills[0] || 'Software Developer';
  const skillFallback = params.skills[0] || 'Software';
  const skillQuery = params.skills.slice(0, 2).join(' ');
  const combinedQuery = `${roleQuery} ${skillQuery}`.trim();
  const portalsLower = params.portals.map((p) => p.toLowerCase());

  const tasks: Array<Promise<DirectPortalJob[]>> = [];

  if (portalsLower.some((p) => p.includes('linkedin')) || portalsLower.length === 0) {
    tasks.push(
      fetchLinkedInIndiaJobs(roleQuery, params.location).then((res) =>
        res.length > 0 ? res : fetchLinkedInIndiaJobs(skillFallback, 'India'),
      ),
    );
  }
  if (portalsLower.some((p) => p.includes('internshala')) || portalsLower.length === 0) {
    tasks.push(
      fetchInternshalaJobs(skillFallback).then((res) =>
        res.length > 0 ? res : fetchInternshalaJobs(roleQuery),
      ),
    );
  }
  tasks.push(
    fetchRemotiveSearchJobs(skillFallback).then((res) =>
      res.length > 0 ? res : fetchRemotiveSearchJobs(roleQuery),
    ),
  );

  if (process.env.ADZUNA_APP_ID?.trim() && process.env.ADZUNA_APP_KEY?.trim()) {
    tasks.push(
      fetchAdzunaIndia('https://api.adzuna.com/v1/api/jobs/in/search/1').then((items) =>
        items.slice(0, 5).map((j) => ({
          title: j.title,
          company: j.company,
          portalName: 'Adzuna India',
          location: j.locationRaw,
          workMode: 'ONSITE' as const,
          experienceLevel: 'EXPERIENCED' as const,
          salaryDisplay: j.salaryDisplay,
          requiredSkills: extractSkillsFromText(`${j.title} ${j.description}`),
          description: j.description.slice(0, 500),
          applyUrl: j.originalUrl,
        })),
      ),
    );
  }
  if (process.env.JOOBLE_API_KEY?.trim()) {
    tasks.push(
      fetchJoobleIndia('https://jooble.org/api/').then((items) =>
        items.slice(0, 5).map((j) => ({
          title: j.title,
          company: j.company,
          portalName: 'Jooble India',
          location: j.locationRaw,
          workMode: 'ONSITE' as const,
          experienceLevel: 'EXPERIENCED' as const,
          salaryDisplay: j.salaryDisplay,
          requiredSkills: extractSkillsFromText(`${j.title} ${j.description} ${combinedQuery}`),
          description: j.description.slice(0, 500),
          applyUrl: j.originalUrl,
        })),
      ),
    );
  }

  const settled = await Promise.allSettled(tasks);
  const collected: DirectPortalJob[] = [];
  for (const res of settled) {
    if (res.status === 'fulfilled') {
      collected.push(...res.value);
    }
  }
  return collected;
}
