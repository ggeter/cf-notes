import { Hono } from 'hono';
import type { AppContext } from './env';
import { auth } from './auth';
import { notes } from './notes';
import { share } from './share';
import { resolveUserId } from './session';

const app = new Hono<AppContext>();

app.route('/auth', auth);
app.route('/s', share);

app.use('/api/*', async (c, next) => {
  const userId = await resolveUserId(c);

  if (userId === null) {
    return c.json({ error: 'Unauthorized' }, 401);
  }

  c.set('userId', userId);
  await next();
});

app.route('/api', notes);

app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
