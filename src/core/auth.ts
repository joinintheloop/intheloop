import type { AuthProfile } from './config.js';
import { APP_ID } from './version.js';

const AUTH_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL'] as const;

/**
 * Builds the env for the Claude Code subprocess. `options.env` replaces process.env rather than
 * merging with it, so we always start from a copy.
 *
 * The bundled CLI resolves credentials as ANTHROPIC_API_KEY > apiKeyHelper >
 * CLAUDE_CODE_OAUTH_TOKEN > the user's own `claude /login`. `inherit-local-cli` therefore just
 * strips the API vars and lets the user's own install decide (ADR-002).
 */
export function authEnv(
  profile: AuthProfile,
  base: NodeJS.ProcessEnv = process.env,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...base, CLAUDE_AGENT_SDK_CLIENT_APP: APP_ID };
  switch (profile.mode) {
    case 'inherit-local-cli':
      for (const k of AUTH_VARS) delete env[k];
      return env;
    case 'api-key': {
      const key = base[profile.envVar];
      if (!key) throw new Error(`auth mode api-key: $${profile.envVar} is not set`);
      delete env.ANTHROPIC_AUTH_TOKEN;
      delete env.ANTHROPIC_BASE_URL;
      env.ANTHROPIC_API_KEY = key;
      return env;
    }
    case 'gateway': {
      const token = base[profile.tokenEnvVar];
      if (!token) throw new Error(`auth mode gateway: $${profile.tokenEnvVar} is not set`);
      delete env.ANTHROPIC_API_KEY;
      env.ANTHROPIC_BASE_URL = profile.baseUrl;
      env.ANTHROPIC_AUTH_TOKEN = token;
      return env;
    }
  }
}
