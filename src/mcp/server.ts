import * as http from 'node:http';

import Anthropic from '@anthropic-ai/sdk';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';

import { type Env, loadEnv } from '../config/env';
import { Base64Loader } from '../document/base64.loader';
import { CompositeDocumentLoader } from '../document/loader';
import { PdfRenderer } from '../document/pdf.renderer';
import { UrlLoader } from '../document/url.loader';
import { AnthropicVisionProvider } from '../providers/anthropic.provider';
import { IonosOcrProvider } from '../providers/ionos.provider';
import type { VisionProvider } from '../providers/vision.provider';
import { ExtractionService } from '../services/extraction.service';
import { MergeService } from '../services/merge.service';
import { ParserExtractionStrategy } from '../services/parser.strategy';
import { VisionExtractionStrategy } from '../services/vision.strategy';
import { createLogger } from '../utils/logger';
import {
  BearerAuthStrategy,
  createBearerAuthMiddleware,
  extractBearerToken,
} from './auth/bearer.middleware';
import { createMcpHttpTransport } from './transport/http.transport';
import { registerDemographicsTool } from './tools/demographics.tool';
import { registerInvoiceTool } from './tools/invoice.tool';

export interface AppOverrides {
  /** Injectable for tests, so they never need to hit the real Anthropic API. */
  readonly visionProvider?: VisionProvider;
}

function getHttpErrorStatus(err: unknown): number | undefined {
  if (err && typeof err === 'object') {
    const candidate = err as { status?: unknown; statusCode?: unknown };
    const status = candidate.statusCode ?? candidate.status;
    return typeof status === 'number' ? status : undefined;
  }
  return undefined;
}

/**
 * `loadEnv` already guaranteed (via its per-provider refinement) that the
 * variables the selected provider needs are present; this narrows the
 * optional type without silently substituting a default, so a future
 * refinement bug surfaces as a startup crash rather than an empty API key.
 */
function required(value: string | undefined, name: string): string {
  if (value === undefined) {
    throw new Error(`${name} is required for the selected OCR_PROVIDER`);
  }
  return value;
}

function createVisionProvider(env: Env): VisionProvider {
  if (env.OCR_PROVIDER === 'ionos') {
    return new IonosOcrProvider(
      required(env.IONOS_BASE_URL, 'IONOS_BASE_URL'),
      required(env.IONOS_API_TOKEN, 'IONOS_API_TOKEN'),
      required(env.IONOS_OCR_MODEL, 'IONOS_OCR_MODEL'),
      env.REQUEST_TIMEOUT_MS,
    );
  }
  return new AnthropicVisionProvider(
    new Anthropic({ apiKey: required(env.ANTHROPIC_API_KEY, 'ANTHROPIC_API_KEY') }),
    required(env.VISION_MODEL, 'VISION_MODEL'),
    env.REQUEST_TIMEOUT_MS,
  );
}

export function buildApp(env: Env, overrides: AppOverrides = {}): Express {
  const visionProvider = overrides.visionProvider ?? createVisionProvider(env);

  const maxFileSizeBytes = env.MAX_FILE_SIZE_MB * 1024 * 1024;
  const documentLoader = new CompositeDocumentLoader(
    new Base64Loader(maxFileSizeBytes),
    new UrlLoader(maxFileSizeBytes, env.REQUEST_TIMEOUT_MS),
  );
  const pdfRenderer = new PdfRenderer(env.PDF_RENDER_DPI, env.MAX_PDF_PAGES);
  const logger = createLogger(env.LOG_LEVEL);
  const visionStrategy = new VisionExtractionStrategy(pdfRenderer, visionProvider, env.MAX_RETRIES);
  const parserStrategy = new ParserExtractionStrategy();
  const extractionService = new ExtractionService(
    documentLoader,
    visionStrategy,
    parserStrategy,
    new MergeService(),
    env.MAX_DOCUMENT_PARTS,
    logger,
  );

  const authStrategy = new BearerAuthStrategy(env.MCP_AUTH_TOKEN);

  const app = express();

  // A single reverse proxy hop is the only supported topology (see README):
  // trusting exactly one hop, rather than blanket-trusting the whole
  // X-Forwarded-For chain, keeps a client from spoofing extra hops to
  // disguise its real IP for rate limiting.
  app.set('trust proxy', env.TRUST_PROXY ? 1 : false);
  app.use(helmet());

  app.get('/health', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  // Base64-encoded documents inflate size by ~1.33x; the extra margin
  // covers JSON-RPC/tool-call envelope overhead. Scaled by
  // MAX_DOCUMENT_PARTS because a single request MAY carry that many image
  // parts (e.g. fronte/retro), each up to MAX_FILE_SIZE_MB. Keep in sync
  // with nginx's client_max_body_size in the README.
  const bodyLimitBytes = Math.ceil(
    env.MAX_FILE_SIZE_MB * env.MAX_DOCUMENT_PARTS * 1.5 * 1024 * 1024,
  );

  const rateLimitOptions = {
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    max: env.RATE_LIMIT_MAX_REQUESTS,
    standardHeaders: true,
    legacyHeaders: false,
  } as const;

  const ipRateLimiter = rateLimit({
    ...rateLimitOptions,
    message: { error: 'rate_limit_exceeded' },
  });

  const tokenRateLimiter = rateLimit({
    ...rateLimitOptions,
    message: { error: 'rate_limit_exceeded' },
    keyGenerator: (req) => extractBearerToken(req) ?? 'anonymous',
  });

  app.use(
    '/mcp',
    express.json({ limit: bodyLimitBytes }),
    ipRateLimiter,
    createBearerAuthMiddleware(authStrategy),
    tokenRateLimiter,
    createMcpHttpTransport(() => {
      const mcpServer = new McpServer({ name: 'mcp-ocr-anagrafica', version: '0.1.0' });
      registerDemographicsTool(mcpServer, extractionService);
      registerInvoiceTool(mcpServer, extractionService);
      return mcpServer;
    }),
  );

  // Single top-level error handler: catches body-parser failures (413
  // payload too large, 400 malformed JSON) and any other unhandled error,
  // and never leaks internal details (stack trace, paths, versions).
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const status = getHttpErrorStatus(err) ?? 500;
    const body =
      status === 413
        ? { error: 'payload_too_large' }
        : status === 400
          ? { error: 'invalid_request' }
          : { error: 'internal_server_error' };
    res.status(status).json(body);
  });

  return app;
}

function main(): void {
  const env = loadEnv();
  const app = buildApp(env);

  const httpServer = http.createServer(app);
  httpServer.requestTimeout = env.REQUEST_TIMEOUT_MS;

  httpServer.listen(env.HTTP_PORT, () => {
    console.log(`mcp-ocr-anagrafica listening on port ${env.HTTP_PORT}`);
  });
}

if (require.main === module) {
  main();
}
