import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { GitHub, OAuth2RequestError } from 'arctic';
import type { AppContext, Env } from './env';
import {
  createSession,
  setSessionCookie,
  clearSession,
  signState,
  unsignState,
} from './session';

const STATE_COOKIE = 'gh_oauth_state';

type GitHubUser = {
  id: number;
  login: string;
  name: string | null;
  avatar_url: string | null;
};

function githubClient(env: Env, origin: string): GitHub {
  return new GitHub(
    env.GITHUB_CLIENT_ID,
    env.GITHUB_CLIENT_SECRET,
    `${origin}/auth/callback`
  );
}

async function upsertUser(env: Env, user: GitHubUser): Promise<number> {
  const now = Date.now();

  await env.DB.prepare(
    `INSERT INTO users (github_id, login, name, avatar_url, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(github_id) DO UPDATE SET
       login = excluded.login,
       name = excluded.name,
       avatar_url = excluded.avatar_url`
  )
    .bind(user.id, user.login, user.name, user.avatar_url, now)
    .run();

  const row = await env.DB.prepare('SELECT id FROM users WHERE github_id = ?')
    .bind(user.id)
    .first<{ id: number }>();

  if (!row) {
    throw new Error('Failed to persist user.');
  }

  return row.id;
}

export const auth = new Hono<AppContext>();

auth.get('/login', async (c) => {
  const origin = new URL(c.req.url).origin;
  const github = githubClient(c.env, origin);
  const state = crypto.randomUUID();
  const url = github.createAuthorizationURL(state, ['read:user']);

  setCookie(c, STATE_COOKIE, await signState(c.env, state), {
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: 600,
  });

  return c.redirect(url.toString());
});

auth.get('/callback', async (c) => {
  const origin = new URL(c.req.url).origin;
  const code = c.req.query('code');
  const state = c.req.query('state');
  const signedState = getCookie(c, STATE_COOKIE);
  deleteCookie(c, STATE_COOKIE, { path: '/' });

  if (!code || !state || !signedState) {
    return c.text('Invalid OAuth response.', 400);
  }

  const expectedState = await unsignState(c.env, signedState);

  if (!expectedState || expectedState !== state) {
    return c.text('OAuth state mismatch.', 400);
  }

  const github = githubClient(c.env, origin);

  try {
    const tokens = await github.validateAuthorizationCode(code);
    const accessToken = tokens.accessToken();

    const res = await fetch('https://api.github.com/user', {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'cf-notes',
      },
    });

    if (!res.ok) {
      return c.text('Failed to fetch GitHub profile.', 502);
    }

    const profile = (await res.json()) as GitHubUser;
    const userId = await upsertUser(c.env, profile);
    const sessionId = await createSession(c.env, userId);
    await setSessionCookie(c, sessionId);

    return c.redirect('/');
  } catch (err) {
    if (err instanceof OAuth2RequestError) {
      return c.text('OAuth authorization failed.', 400);
    }

    return c.text('Unexpected authentication error.', 500);
  }
});

auth.post('/logout', async (c) => {
  await clearSession(c);
  return c.body(null, 204);
});
