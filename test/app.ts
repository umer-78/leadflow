/**
 * The real app on a throwaway PostgreSQL database, for the API tests.
 * Set TEST_DATABASE_URL to a server the tests may create databases on,
 * e.g. postgresql://postgres:postgres@localhost:5432/postgres
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { createApp } from '../server/app.ts';
import { loadConfig, type Config } from '../server/config.ts';
import { connect, runMigrations, type Database } from '../server/db/client.ts';
import type { MailMessage, Mailer } from '../server/mailer.ts';
import { ensureDemo } from '../server/orgs.ts';
import { fakeSite } from './fixtures/clinic-site.ts';

export const ADMIN_URL = process.env.TEST_DATABASE_URL;
export const needsDatabase = { skip: !ADMIN_URL && 'set TEST_DATABASE_URL to run the API tests' };

export type Call = (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: any; text: string }>;

export interface TestApp {
  database: Database;
  server: Server;
  base: string;
  config: Config;
  /** Every email the app sent, oldest first. */
  sent: MailMessage[];
  mailer: Mailer;
  /** A browser with its own cookie. A string or Buffer body is sent as it is. */
  client(): Call;
  close(): Promise<void>;
}

async function admin(query: string) {
  const client = new pg.Client({ connectionString: ADMIN_URL });
  await client.connect();
  await client.query(query);
  await client.end();
}

export async function startApp(overrides: Partial<Config> = {}): Promise<TestApp> {
  const name = `leadflow_test_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  await admin(`create database ${name}`);
  const url = new URL(ADMIN_URL!);
  url.pathname = `/${name}`;
  const database = connect(url.toString());
  await runMigrations(database.db);
  await ensureDemo(database.db);

  const sent: MailMessage[] = [];
  const mailer: Mailer = {
    live: true,
    async send(m) {
      sent.push(m);
      return { id: `test-${sent.length}` };
    },
  };
  const config = loadConfig({ env: 'test', publicUrl: 'https://app.test', seedDemo: false, ...overrides });
  const server = createApp({ db: database.db, config, mailer, fetchPage: fakeSite() }).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    database,
    server,
    base,
    config,
    sent,
    mailer,
    client() {
      let cookie = '';
      return async (method, path, body, headers = {}) => {
        const raw = typeof body === 'string' || Buffer.isBuffer(body);
        const res = await fetch(base + path, {
          method,
          headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
          body: body === undefined ? undefined : raw ? (body as string) : JSON.stringify(body),
        });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) cookie = setCookie.split(';')[0];
        const text = await res.text();
        let parsed: unknown = text;
        try {
          parsed = JSON.parse(text);
        } catch {
          /* html */
        }
        return { status: res.status, body: parsed, text };
      };
    },
    async close() {
      server.close();
      await database.close();
      await admin(`drop database if exists ${name} with (force)`);
    },
  };
}
