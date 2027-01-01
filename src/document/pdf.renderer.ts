import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { VisionImage } from '../providers/vision.provider';

export type PdfRenderErrorCode = 'empty_pdf' | 'too_many_pages' | 'render_failed';

export class PdfRenderError extends Error {
  readonly code: PdfRenderErrorCode;

  constructor(code: PdfRenderErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PdfRenderError';
    this.code = code;
  }
}

// pdfinfo reads the PDF from stdin ("-"): the source PDF is never written
// to disk. pdftoppm also accepts "-" for its input, but NOT for its output
// (verified experimentally: "-" as PPM-root is treated as a literal
// filename, not as a request to write to stdout). Each page is therefore
// rendered to a per-request temp directory and read back into memory (see
// PdfRenderer.render). That directory MUST be backed by tmpfs in
// production (see docker-compose.yml "tmpfs: /tmp") so rendered pages
// never actually reach persistent storage.
// Aborting `signal` kills the process. SIGKILL, because a poppler process
// stuck on a hostile PDF cannot be trusted to honour a polite request.
function runPopplerProcess(
  command: string,
  args: string[],
  input: Buffer,
  signal?: AbortSignal,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      signal,
      killSignal: 'SIGKILL',
    });

    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];

    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));

    child.on('error', (error) => {
      reject(new PdfRenderError('render_failed', `unable to start ${command}`, { cause: error }));
    });

    child.on('close', (code) => {
      if (code !== 0) {
        const details = Buffer.concat(stderr).toString('utf8').slice(0, 500);
        reject(
          new PdfRenderError(
            'render_failed',
            `${command} exited with code ${String(code)}: ${details}`,
          ),
        );
        return;
      }
      resolve(Buffer.concat(stdout));
    });

    child.stdin.on('error', () => {
      // A non-zero exit code is already surfaced via the 'close' handler;
      // avoid an unhandled EPIPE-style error when the process exits early.
    });
    child.stdin.end(input);
  });
}

async function countPages(pdf: Buffer, signal?: AbortSignal): Promise<number> {
  const output = await runPopplerProcess('pdfinfo', ['-'], pdf, signal);
  const match = /^Pages:\s*(\d+)$/m.exec(output.toString('utf8'));
  if (!match) {
    throw new PdfRenderError('render_failed', 'unable to determine PDF page count');
  }
  return Number(match[1]);
}

async function renderPage(
  pdf: Buffer,
  page: number,
  dpi: number,
  workDir: string,
  signal?: AbortSignal,
): Promise<Buffer> {
  const outputPrefix = join(workDir, `page-${String(page)}`);
  await runPopplerProcess(
    'pdftoppm',
    [
      '-f',
      String(page),
      '-l',
      String(page),
      '-singlefile',
      '-png',
      '-r',
      String(dpi),
      '-',
      outputPrefix,
    ],
    pdf,
    signal,
  );
  return readFile(`${outputPrefix}.png`);
}

export class PdfRenderer {
  constructor(
    private readonly dpi: number,
    private readonly maxPages: number,
  ) {}

  async render(pdf: Buffer, signal?: AbortSignal): Promise<VisionImage[]> {
    const pageCount = await countPages(pdf, signal);

    if (pageCount === 0) {
      throw new PdfRenderError('empty_pdf', 'PDF has no pages');
    }

    if (pageCount > this.maxPages) {
      throw new PdfRenderError(
        'too_many_pages',
        `PDF has ${String(pageCount)} pages, exceeding the limit of ${String(this.maxPages)}`,
      );
    }

    const workDir = await mkdtemp(join(tmpdir(), 'mcp-ocr-pdf-'));
    try {
      const pages: VisionImage[] = [];
      for (let page = 1; page <= pageCount; page += 1) {
        // Rendered sequentially on purpose, to bound concurrent child processes.
        const data = await renderPage(pdf, page, this.dpi, workDir, signal);
        pages.push({ data, mimeType: 'image/png' });
      }
      return pages;
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }
}
