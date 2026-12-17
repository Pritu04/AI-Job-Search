import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';
import mammoth from 'mammoth';
import PDFDocument from 'pdfkit';
import { extractText } from 'unpdf';
import type { ParsedResumeData } from '../../shared/types.ts';
import { extractTextFromBinaryWithGemini, extractTextFromPdfWithGemini } from './aiService.ts';

const RESUME_STORAGE_DIR = path.resolve(process.cwd(), 'storage', 'resumes');

export type DetectedResumeFormat = 'pdf' | 'docx' | 'png' | 'jpeg' | 'webp' | 'txt' | 'html';

export function getCanonicalResumeMimeType(fileType: DetectedResumeFormat): string {
  switch (fileType) {
    case 'pdf':
      return 'application/pdf';
    case 'docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    case 'png':
      return 'image/png';
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'txt':
      return 'text/plain; charset=utf-8';
    case 'html':
      return 'text/html; charset=utf-8';
  }
}

export class ResumeValidationError extends Error {
  statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'ResumeValidationError';
  }
}

export function ensureResumeStorageDir(): string {
  fs.mkdirSync(RESUME_STORAGE_DIR, { recursive: true });
  return RESUME_STORAGE_DIR;
}

export function resolveSafeStoragePath(fileName: string): string {
  const baseDir = ensureResumeStorageDir();
  const safeName = path.basename(fileName);
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid storage path');
  }
  return resolved;
}

function isMostlyPrintableText(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, Math.min(buffer.length, 2048));
  if (sample.length < 40) return false;
  let controlCount = 0;
  for (let i = 0; i < sample.length; i++) {
    const b = sample[i];
    if (b === 0) return false; // binary file
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) {
      controlCount++;
    }
  }
  return controlCount / sample.length < 0.05;
}

export function extractReadableTextFromHtml(rawHtml: string): string {
  const cleaned = rawHtml
    .replace(/^\uFEFF/, '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<(?:br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|header|footer|blockquote)>/gi, '\n')
    .replace(/<\/(?:td|th)>/gi, ' | ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  return cleaned;
}

function isEmptyWebLoginOrErrorShell(visibleText: string): boolean {
  if (visibleText.length < 80) return true;
  const lower = visibleText.toLowerCase();
  const hasResumeSignal =
    /@|experience|education|skills|projects|summary|objective|university|b\.tech|b\.e\.|mba|b\.sc|developer|engineer|intern|phone|\+91/i.test(
      visibleText,
    );
  if (hasResumeSignal && visibleText.length >= 120) return false;
  return (
    lower.includes('enable javascript') ||
    lower.includes('please sign in') ||
    lower.includes('404 not found') ||
    lower.includes('access denied') ||
    lower.includes('just a moment') ||
    lower.includes('verify you are human')
  );
}

export function validateResumeFileSignature(
  buffer: Buffer,
  mimeType: string,
  originalName: string,
): DetectedResumeFormat {
  if (!buffer || buffer.length < 16) {
    throw new ResumeValidationError('Uploaded resume file is empty or corrupted.');
  }

  const ext = path.extname(originalName).toLowerCase();
  const normalizedMime = (mimeType || '').toLowerCase();

  // Reject executable / binary program headers immediately
  if (
    (buffer[0] === 0x4d && buffer[1] === 0x5a) || // PE/EXE
    (buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46) // ELF
  ) {
    throw new ResumeValidationError('Executable files are not allowed. Upload a PDF, DOCX, or resume image.');
  }

  // Scan first 8KB (and fallback check anywhere in file) for %PDF header or PDF structural markers
  const head8192 = buffer.subarray(0, Math.min(buffer.length, 8192));
  const hasPdfSignature =
    head8192.includes('%PDF-') ||
    head8192.includes('%PDF') ||
    buffer.includes('%PDF-') ||
    (buffer.includes('%%EOF') && buffer.includes('endobj'));

  const isZipHeader = buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
  const isDocxPackage =
    isZipHeader && (buffer.includes('word/') || buffer.includes('[Content_Types].xml'));

  // Detect image formats (screenshots/scans of resumes, even if saved/renamed as .pdf)
  const isPng =
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isWebp =
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP';

  if (hasPdfSignature) return 'pdf';
  if (isDocxPackage || (isZipHeader && (ext === '.docx' || ext === '.doc' || normalizedMime.includes('wordprocessingml')))) {
    return 'docx';
  }
  if (isPng) return 'png';
  if (isJpeg) return 'jpeg';
  if (isWebp) return 'webp';

  // Legacy binary OLE2 .doc check (only if actually binary OLE2 compound file)
  const isLegacyBinaryDoc =
    buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0;
  if (isLegacyBinaryDoc) {
    throw new ResumeValidationError(
      'Legacy binary .doc files are not supported. Please save or export your resume as a .pdf or .docx file, or paste your resume text.',
    );
  }

  const headText = buffer
    .subarray(0, Math.min(buffer.length, 512))
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase();

  if (headText.startsWith('{\\rtf')) {
    throw new ResumeValidationError(
      'RTF files are not supported. Please export your resume as a .pdf or .docx file, or paste your resume text.',
    );
  }

  // Handle HTML resumes (including HTML-saved .doc/.pdf/.html/.htm resumes)
  const looksLikeHtml =
    headText.startsWith('<!doctype') ||
    headText.startsWith('<html') ||
    headText.startsWith('<head') ||
    headText.startsWith('<body') ||
    headText.startsWith('<meta') ||
    headText.startsWith('<style') ||
    headText.startsWith('<div') ||
    headText.startsWith('<script') ||
    normalizedMime.includes('text/html') ||
    ext === '.html' ||
    ext === '.htm';

  if (looksLikeHtml) {
    const htmlStr = buffer.toString('utf8');
    // Check if HTML embeds a base64 PDF data URI
    const embeddedPdfMatch = htmlStr.match(/data:application\/pdf;base64,([A-Za-z0-9+/=\s]+)/i);
    if (embeddedPdfMatch?.[1]) {
      const decoded = Buffer.from(embeddedPdfMatch[1].replace(/\s+/g, ''), 'base64');
      if (decoded.includes('%PDF')) {
        return 'pdf';
      }
    }

    const visibleText = extractReadableTextFromHtml(htmlStr);
    if (!isEmptyWebLoginOrErrorShell(visibleText)) {
      return 'html';
    }
    throw new ResumeValidationError(
      'This file is an empty web/login page with no resume text inside (likely saved from a portal link instead of downloading the PDF). Please download the real PDF/DOCX or use Paste Resume Text.',
    );
  }

  // Plain-text UTF-8/ASCII resumes (including .txt, .doc, or plain-text resumes exported with .pdf/.docx extension)
  if (isMostlyPrintableText(buffer)) {
    return 'txt';
  }

  throw new ResumeValidationError(
    'Unrecognized resume format. Please upload a PDF, DOCX, TXT, HTML resume, clear resume image (PNG/JPG), or paste your resume text.',
  );
}

export async function saveOriginalResumeFile(buffer: Buffer, fileType: DetectedResumeFormat): Promise<string> {
  const fileName = `${crypto.randomUUID()}.${fileType}`;
  const fullPath = resolveSafeStoragePath(fileName);
  await fs.promises.writeFile(fullPath, buffer);
  return fileName;
}

export async function extractTextFromResumeBuffer(
  buffer: Buffer,
  fileType: DetectedResumeFormat,
  userId: string | null = null,
): Promise<string> {
  const pythonUrl = process.env.PYTHON_SERVICE_URL?.trim();
  if (pythonUrl && (fileType === 'pdf' || fileType === 'docx')) {
    try {
      const form = new FormData();
      const blob = new Blob([new Uint8Array(buffer)]);
      form.append('file', blob, `resume.${fileType}`);
      const res = await fetch(`${pythonUrl.replace(/\/$/, '')}/extract`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(2500),
      });
      if (res.ok) {
        const data = (await res.json()) as { text?: string };
        if (data.text && data.text.trim().length > 20) {
          return data.text.trim();
        }
      }
    } catch {
      // Fallback to built-in Node parser if Python service is unavailable
    }
  }

  if (fileType === 'html') {
    const htmlStr = buffer.toString('utf8');
    const embeddedPdfMatch = htmlStr.match(/data:application\/pdf;base64,([A-Za-z0-9+/=\s]+)/i);
    if (embeddedPdfMatch?.[1]) {
      const decoded = Buffer.from(embeddedPdfMatch[1].replace(/\s+/g, ''), 'base64');
      if (decoded.includes('%PDF')) {
        return extractTextFromResumeBuffer(decoded, 'pdf', userId);
      }
    }
    const text = extractReadableTextFromHtml(htmlStr);
    if (text.length < 40) {
      throw new ResumeValidationError('Could not find enough readable resume text inside this HTML file.');
    }
    return text;
  }

  if (fileType === 'txt') {
    const text = buffer.toString('utf8').replace(/^\uFEFF/, '').trim();
    if (text.length < 20) {
      throw new ResumeValidationError('Uploaded text resume does not contain enough readable content.');
    }
    return text;
  }

  if (fileType === 'png' || fileType === 'jpeg' || fileType === 'webp') {
    const text = await extractTextFromBinaryWithGemini(buffer, getCanonicalResumeMimeType(fileType), userId);
    if (text.length < 20) {
      throw new ResumeValidationError('Could not read text from this resume image. Upload a clearer image, PDF, or DOCX.');
    }
    return text;
  }

  if (fileType === 'pdf') {
    // Strip any leading preamble bytes before %PDF so PDF.js/unpdf parses BOM/preamble PDFs reliably
    const pdfStartIdx = buffer.indexOf('%PDF');
    const normalizedPdfBuffer = pdfStartIdx > 0 ? buffer.subarray(pdfStartIdx) : buffer;

    let extracted = '';
    try {
      const result = await extractText(new Uint8Array(normalizedPdfBuffer), { mergePages: true });
      extracted = (Array.isArray(result.text) ? result.text.join('\n') : String(result.text ?? '')).trim();
    } catch {
      extracted = '';
    }

    if (extracted.length < 25) {
      const ocrText = await extractTextFromPdfWithGemini(normalizedPdfBuffer, userId);
      if (ocrText.length >= 25) {
        return ocrText;
      }
    }

    if (!extracted) {
      throw new ResumeValidationError(
        'Could not extract readable text from this PDF. Please upload a text-selectable PDF, DOCX, or clear resume image.',
      );
    }
    return extracted;
  }

  try {
    const result = await mammoth.extractRawText({ buffer });
    if (!result.value.trim()) {
      throw new ResumeValidationError('Could not extract readable text from this DOCX file.');
    }
    return result.value.trim();
  } catch (err) {
    if (err instanceof ResumeValidationError) throw err;
    throw new ResumeValidationError('This DOCX file could not be read. Please re-save it or upload a PDF version.');
  }
}

export async function generateResumePdfBuffer(data: ParsedResumeData, title?: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 48, size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const displayName =
      data.fullName && !/^page\s+\d+$/i.test(data.fullName.trim())
        ? data.fullName.trim()
        : title || 'Candidate Resume';
    doc.font('Helvetica-Bold').fontSize(20).fillColor('#0F172A').text(displayName);
    const contactLine = [data.email, data.phone, data.location].filter(Boolean).join('  |  ');
    if (contactLine) {
      doc.moveDown(0.25).font('Helvetica').fontSize(10).fillColor('#475569').text(contactLine);
    }

    const addSectionHeading = (label: string) => {
      doc.moveDown(0.8);
      doc.font('Helvetica-Bold').fontSize(11).fillColor('#1E293B').text(label.toUpperCase());
      doc.moveTo(48, doc.y + 2).lineTo(547, doc.y + 2).strokeColor('#CBD5E1').lineWidth(0.75).stroke();
      doc.moveDown(0.4);
    };

    if (data.careerSummary) {
      addSectionHeading('Professional Summary');
      doc.font('Helvetica').fontSize(10).fillColor('#1E293B').text(data.careerSummary, { lineGap: 2 });
    }

    if (data.technicalSkills.length || data.softSkills.length) {
      addSectionHeading('Technical Skills');
      if (data.technicalSkills.length) {
        doc.font('Helvetica-Bold').fontSize(9.5).text('Technical: ', { continued: true });
        doc.font('Helvetica').text(data.technicalSkills.join(', '));
      }
      if (data.softSkills.length) {
        doc.moveDown(0.2).font('Helvetica-Bold').fontSize(9.5).text('Soft Skills: ', { continued: true });
        doc.font('Helvetica').text(data.softSkills.join(', '));
      }
    }

    if (data.workExperience.length) {
      addSectionHeading('Professional Experience');
      for (const exp of data.workExperience) {
        const headingText = [exp.title, exp.company].filter(Boolean).join(' | ');
        doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#0F172A').text(headingText);
        const dateRange = [exp.startDate, exp.endDate].filter(Boolean).join(' – ');
        const metaLine = [dateRange, exp.location].filter(Boolean).join(' · ');
        if (metaLine) {
          doc.font('Helvetica').fontSize(9).fillColor('#64748B').text(metaLine);
        }
        for (const h of exp.highlights ?? []) {
          if (!h.trim()) continue;
          doc.font('Helvetica').fontSize(9.5).fillColor('#1E293B').text(`• ${h}`, { indent: 10, lineGap: 1 });
        }
        doc.moveDown(0.4);
      }
    }

    if (data.projects.length) {
      addSectionHeading('Projects');
      for (const proj of data.projects) {
        doc.font('Helvetica-Bold').fontSize(10).fillColor('#0F172A').text(proj.name);
        if ((proj.technologies ?? []).length) {
          doc.font('Helvetica').fontSize(8.5).fillColor('#475569').text(`Technologies: ${proj.technologies.join(', ')}`);
        }
        if (proj.description) {
          doc.font('Helvetica').fontSize(9.5).fillColor('#1E293B').text(proj.description, { lineGap: 1 });
        }
        doc.moveDown(0.35);
      }
    }

    if (data.education.length) {
      addSectionHeading('Education');
      for (const edu of data.education) {
        const degreeTitle = `${edu.degree}${edu.fieldOfStudy && !edu.degree.toLowerCase().includes(edu.fieldOfStudy.toLowerCase()) ? ` in ${edu.fieldOfStudy}` : ''}`;
        doc.font('Helvetica-Bold').fontSize(10).fillColor('#0F172A').text(degreeTitle);
        const years = [edu.startYear, edu.endYear].filter(Boolean).join(' – ');
        const eduMeta = [edu.institution, years, edu.grade].filter(Boolean).join(' · ');
        if (eduMeta) {
          doc.font('Helvetica').fontSize(9).fillColor('#475569').text(eduMeta);
        }
        doc.moveDown(0.3);
      }
    }

    if (data.certifications.length || data.achievements.length) {
      addSectionHeading('Certifications & Achievements');
      for (const c of [...data.certifications, ...data.achievements]) {
        doc.font('Helvetica').fontSize(9.5).fillColor('#1E293B').text(`• ${c}`, { indent: 10 });
      }
    }

    doc.end();
  });
}

export async function generateResumeDocxBuffer(data: ParsedResumeData, title?: string): Promise<Buffer> {
  const displayName =
    data.fullName && !/^page\s+\d+$/i.test(data.fullName.trim())
      ? data.fullName.trim()
      : title || 'Candidate Resume';
  const children: Paragraph[] = [
    new Paragraph({
      heading: HeadingLevel.TITLE,
      children: [new TextRun({ text: displayName, bold: true, size: 32 })],
    }),
    new Paragraph({
      children: [
        new TextRun({
          text: [data.email, data.phone, data.location].filter(Boolean).join('  |  '),
          size: 20,
          color: '475569',
        }),
      ],
    }),
  ];

  const pushHeading = (text: string) => {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 240, after: 80 },
        children: [new TextRun({ text, bold: true, size: 22 })],
      }),
    );
  };

  if (data.careerSummary) {
    pushHeading('Professional Summary');
    children.push(new Paragraph({ children: [new TextRun({ text: data.careerSummary, size: 20 })] }));
  }

  if (data.technicalSkills.length || data.softSkills.length) {
    pushHeading('Technical Skills');
    if (data.technicalSkills.length) {
      children.push(
        new Paragraph({
          children: [
            new TextRun({ text: 'Technical Skills: ', bold: true, size: 20 }),
            new TextRun({ text: data.technicalSkills.join(', '), size: 20 }),
          ],
        }),
      );
    }
    if (data.softSkills.length) {
      children.push(
        new Paragraph({
          children: [
            new TextRun({ text: 'Soft Skills: ', bold: true, size: 20 }),
            new TextRun({ text: data.softSkills.join(', '), size: 20 }),
          ],
        }),
      );
    }
  }

  if (data.workExperience.length) {
    pushHeading('Professional Experience');
    for (const exp of data.workExperience) {
      const dateRange = [exp.startDate, exp.endDate].filter(Boolean).join(' – ');
      children.push(
        new Paragraph({
          spacing: { before: 120 },
          children: [
            new TextRun({ text: [exp.title, exp.company].filter(Boolean).join(' | '), bold: true, size: 21 }),
            ...(dateRange ? [new TextRun({ text: ` (${dateRange})`, size: 19, color: '64748B' })] : []),
          ],
        }),
      );
      for (const h of exp.highlights ?? []) {
        if (!h.trim()) continue;
        children.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun({ text: h, size: 20 })] }));
      }
    }
  }

  if (data.projects.length) {
    pushHeading('Projects');
    for (const proj of data.projects) {
      children.push(
        new Paragraph({
          spacing: { before: 100 },
          children: [
            new TextRun({ text: proj.name, bold: true, size: 20 }),
            (proj.technologies ?? []).length
              ? new TextRun({ text: ` [Technologies: ${proj.technologies.join(', ')}]`, size: 18, color: '475569' })
              : new TextRun(''),
          ],
        }),
        new Paragraph({ children: [new TextRun({ text: proj.description, size: 20 })] }),
      );
    }
  }

  if (data.education.length) {
    pushHeading('Education');
    for (const edu of data.education) {
      const degreeTitle = `${edu.degree}${edu.fieldOfStudy && !edu.degree.toLowerCase().includes(edu.fieldOfStudy.toLowerCase()) ? ` in ${edu.fieldOfStudy}` : ''}`;
      const years = [edu.startYear, edu.endYear].filter(Boolean).join('–');
      const details = [edu.institution, years ? `(${years})` : '', edu.grade].filter(Boolean).join(' ');
      children.push(
        new Paragraph({
          children: [
            new TextRun({
              text: [degreeTitle, details].filter(Boolean).join(' — '),
              size: 20,
            }),
          ],
        }),
      );
    }
  }

  if (data.certifications.length || data.achievements.length) {
    pushHeading('Certifications & Achievements');
    for (const item of [...data.certifications, ...data.achievements]) {
      children.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun({ text: item, size: 20 })] }));
    }
  }

  const doc = new Document({ sections: [{ children }] });
  return Packer.toBuffer(doc);
}

export async function generateCoverLetterPdfBuffer(
  title: string,
  content: string,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 54, size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.font('Helvetica-Bold').fontSize(15).fillColor('#0F172A').text(title);
    doc.moveDown(1);
    doc.font('Helvetica').fontSize(10.5).fillColor('#1E293B').text(content, { lineGap: 4 });
    doc.end();
  });
}

export async function generateCoverLetterDocxBuffer(
  title: string,
  content: string,
): Promise<Buffer> {
  const paragraphs = content.split(/\n\s*\n/).map(
    (block) =>
      new Paragraph({
        spacing: { after: 180 },
        children: [new TextRun({ text: block.trim(), size: 22 })],
      }),
  );
  const doc = new Document({
    sections: [
      {
        children: [
          new Paragraph({
            heading: HeadingLevel.HEADING_1,
            spacing: { after: 240 },
            children: [new TextRun({ text: title, bold: true, size: 28 })],
          }),
          ...paragraphs,
        ],
      },
    ],
  });
  return Packer.toBuffer(doc);
}
