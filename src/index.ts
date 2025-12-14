import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

/**
 * Response from Claude CLI in JSON format
 */
export interface ClaudeResponse {
  type: 'result' | 'error';
  subtype?: 'success' | string;
  is_error?: boolean;
  result?: string;
  error?: string;
  duration_ms?: number;
  total_cost_usd?: number;
  session_id?: string;
  usage?: {
    input_tokens: number;
    output_tokens: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
  };
}

/**
 * Options for askClaude function
 */
export interface AskClaudeOptions {
  /** System prompt to set context/behavior */
  systemPrompt?: string;
  /** Model to use (default: uses CLI default, usually sonnet) */
  model?: 'sonnet' | 'opus' | 'haiku' | string;
  /** Timeout in milliseconds (default: 120000 = 2 minutes) */
  timeout?: number;
  /** Return full response object instead of just the text */
  fullResponse?: boolean;
}

/**
 * Error thrown when Claude CLI fails
 */
export class ClaudeError extends Error {
  constructor(
    message: string,
    public readonly code?: string,
    public readonly stderr?: string
  ) {
    super(message);
    this.name = 'ClaudeError';
  }
}

/**
 * Ask Claude a question using your Max/Pro subscription.
 *
 * Requires the Claude CLI to be installed and authenticated:
 * - Install: npm install -g @anthropic-ai/claude-code
 * - Auth: Run `claude` and log in with your Anthropic account
 *
 * @param prompt - The question or prompt to send to Claude
 * @param options - Optional configuration
 * @returns The response text (or full response object if fullResponse is true)
 *
 * @example
 * ```typescript
 * import { askClaude } from 'subclaude';
 *
 * // Simple usage
 * const answer = await askClaude('What is 2+2?');
 * console.log(answer); // "4" or "Four"
 *
 * // With system prompt
 * const poem = await askClaude('Write about the ocean', {
 *   systemPrompt: 'You are a poet. Respond only in haiku format.'
 * });
 *
 * // Get full response with token usage
 * const response = await askClaude('Hello', { fullResponse: true });
 * console.log(response.usage?.input_tokens);
 * ```
 */
export async function askClaude(prompt: string, options?: AskClaudeOptions & { fullResponse?: false }): Promise<string>;
export async function askClaude(prompt: string, options: AskClaudeOptions & { fullResponse: true }): Promise<ClaudeResponse>;
export async function askClaude(
  prompt: string,
  options: AskClaudeOptions = {}
): Promise<string | ClaudeResponse> {
  const {
    systemPrompt,
    model,
    timeout = 120000,
    fullResponse = false,
  } = options;

  // Build command flags
  const flags: string[] = ['--print', '--output-format', 'json'];

  if (systemPrompt) {
    flags.push('--system-prompt', JSON.stringify(systemPrompt));
  }

  if (model) {
    flags.push('--model', model);
  }

  // Pipe prompt through stdin to avoid TTY detection issues
  const command = `echo ${JSON.stringify(prompt)} | claude ${flags.join(' ')}`;

  try {
    const { stdout, stderr } = await execAsync(command, {
      timeout,
      env: { ...process.env },
      maxBuffer: 10 * 1024 * 1024, // 10MB buffer for long responses
    });

    const response: ClaudeResponse = JSON.parse(stdout.trim());

    if (response.type === 'error' || response.is_error) {
      throw new ClaudeError(
        response.error || response.result || 'Unknown error from Claude',
        'CLAUDE_ERROR',
        stderr
      );
    }

    return fullResponse ? response : (response.result || '');
  } catch (error: unknown) {
    if (error instanceof ClaudeError) {
      throw error;
    }

    if (error instanceof Error) {
      const execError = error as Error & { stdout?: string; stderr?: string; code?: string };

      // Try to parse stdout even on error
      if (execError.stdout) {
        try {
          const response: ClaudeResponse = JSON.parse(execError.stdout);
          if (response.result && !response.is_error) {
            return fullResponse ? response : response.result;
          }
        } catch {
          // Ignore parse error
        }
      }

      // Check for specific error conditions
      if (execError.code === 'ETIMEDOUT' || error.message.includes('timeout')) {
        throw new ClaudeError('Request timed out', 'TIMEOUT', execError.stderr);
      }

      if (execError.stderr?.includes('not found') || execError.stderr?.includes('command not found')) {
        throw new ClaudeError(
          'Claude CLI not found. Install it with: npm install -g @anthropic-ai/claude-code',
          'CLI_NOT_FOUND',
          execError.stderr
        );
      }

      if (execError.stderr?.includes('not authenticated') || execError.stderr?.includes('login')) {
        throw new ClaudeError(
          'Not authenticated. Run "claude" and log in with your Anthropic account.',
          'NOT_AUTHENTICATED',
          execError.stderr
        );
      }

      throw new ClaudeError(`Claude CLI error: ${error.message}`, 'EXEC_ERROR', execError.stderr);
    }

    throw error;
  }
}

/**
 * Check if Claude CLI is installed and authenticated
 *
 * @returns Object with installation and auth status
 *
 * @example
 * ```typescript
 * const status = await checkClaude();
 * if (!status.installed) {
 *   console.log('Please install Claude CLI');
 * } else if (!status.authenticated) {
 *   console.log('Please run "claude" to log in');
 * } else {
 *   console.log(`Ready! Subscription: ${status.subscriptionType}`);
 * }
 * ```
 */
export async function checkClaude(): Promise<{
  installed: boolean;
  authenticated: boolean;
  subscriptionType?: string;
  rateLimitTier?: string;
}> {
  try {
    // Check if CLI exists
    await execAsync('claude --version');
  } catch {
    return { installed: false, authenticated: false };
  }

  try {
    // Check credentials file
    const { readFile } = await import('fs/promises');
    const { homedir } = await import('os');
    const { join } = await import('path');

    const credentialsPath = join(homedir(), '.claude', '.credentials.json');
    const content = await readFile(credentialsPath, 'utf-8');
    const credentials = JSON.parse(content);

    if (credentials.claudeAiOauth?.accessToken) {
      return {
        installed: true,
        authenticated: true,
        subscriptionType: credentials.claudeAiOauth.subscriptionType,
        rateLimitTier: credentials.claudeAiOauth.rateLimitTier,
      };
    }

    return { installed: true, authenticated: false };
  } catch {
    return { installed: true, authenticated: false };
  }
}

export default askClaude;
