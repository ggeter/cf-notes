export type Env = {
  DB: D1Database;
  ASSETS: Fetcher;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  SESSION_SECRET: string;
};

export type Variables = {
  userId: number;
};

export type AppContext = {
  Bindings: Env;
  Variables: Variables;
};
