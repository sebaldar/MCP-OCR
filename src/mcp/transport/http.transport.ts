import { Router } from 'express';
import type { Request, Response } from 'express';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

const JSONRPC_METHOD_NOT_ALLOWED = {
  jsonrpc: '2.0' as const,
  error: { code: -32000, message: 'method not allowed' },
  id: null,
};

const JSONRPC_INTERNAL_ERROR = {
  jsonrpc: '2.0' as const,
  error: { code: -32603, message: 'internal server error' },
  id: null,
};

/**
 * Mounts the single Streamable HTTP MCP endpoint (to be mounted at
 * POST /mcp by the composition root). A fresh McpServer + transport pair is
 * created for every request (`sessionIdGenerator: undefined`), so the
 * server never holds session state between requests, and
 * `enableJsonResponse: true` returns direct JSON responses instead of
 * opening an SSE stream, per docs/SPEC.md. Only Streamable HTTP is
 * implemented: no stdio, no legacy HTTP+SSE transport.
 */
async function handleMcpRequest(
  createServer: () => McpServer,
  req: Request,
  res: Response,
): Promise<void> {
  const server = createServer();
  try {
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
  } catch {
    if (!res.headersSent) {
      res.status(500).json(JSONRPC_INTERNAL_ERROR);
    }
  }
}

export function createMcpHttpTransport(createServer: () => McpServer): Router {
  const router = Router();

  router.post('/', (req, res) => {
    void handleMcpRequest(createServer, req, res);
  });

  router.get('/', (_req, res) => {
    res.status(405).json(JSONRPC_METHOD_NOT_ALLOWED);
  });

  router.delete('/', (_req, res) => {
    res.status(405).json(JSONRPC_METHOD_NOT_ALLOWED);
  });

  return router;
}
