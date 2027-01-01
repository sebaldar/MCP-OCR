import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PdfRenderer } from '../../../src/document/pdf.renderer';

// Real child processes, with a stand-in `pdfinfo` that never finishes: a mock
// of `spawn` could not prove that the process is actually killed.
describe('PdfRenderer abort', () => {
  let binDir: string;

  beforeEach(() => {
    binDir = mkdtempSync(join(tmpdir(), 'fake-poppler-'));
    const script = join(binDir, 'pdfinfo');
    writeFileSync(script, `#!/bin/sh\necho $$ > "${binDir}/pid"\nexec sleep 30\n`);
    chmodSync(script, 0o755);
    vi.stubEnv('PATH', `${binDir}:/usr/bin:/bin`);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(binDir, { recursive: true, force: true });
  });

  function isRunning(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  it('kills the running poppler process', async () => {
    const controller = new AbortController();
    const rendering = new PdfRenderer(150, 10).render(Buffer.from('%PDF-'), controller.signal);
    const outcome = expect(rendering).rejects.toMatchObject({ code: 'render_failed' });

    const pidFile = join(binDir, 'pid');
    await vi.waitFor(() => {
      expect(existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim()).toMatch(/^\d+$/);
    });
    const pid = Number(readFileSync(pidFile, 'utf8'));
    expect(isRunning(pid)).toBe(true);

    controller.abort();
    await outcome;
    await vi.waitFor(() => {
      expect(isRunning(pid)).toBe(false);
    });
  });
});
