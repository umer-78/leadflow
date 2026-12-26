import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { PLANS } from '../server/billing.ts';
import { LIBRARY } from '../server/knowledge/library.ts';
import { QA, SCRIPTS } from './eval/cases.ts';

/** What the README and the public page say, held against the code that would have to back it up. */

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const readme = read('README.md');
const page = read('docs/index.html');
const text = (html: string) => html.split(/<[^>]*>/).join('').replaceAll('&amp;', '&').trim();

describe('what we say about LeadFlow', () => {
  it('sells exactly the plans the app knows, at the same prices', () => {
    const cards = [...page.matchAll(/<h3>([^<]+)<\/h3>\s*<div class="fee">\$([\d,]+)<small> \/mo<\/small><\/div>\s*<p class="setup">\+ \$([\d,]+) one-time setup<\/p>[\s\S]*?<p class="desc">([^<]+)<\/p>\s*<ul>([\s\S]*?)<\/ul>/g)];
    const shown = cards.map(([, name, monthly, setup, description, list]) => ({
      name,
      monthlyFee: Number(monthly.replace(',', '')),
      setupFee: Number(setup.replace(',', '')),
      description: text(description),
      features: [...list.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => text(m[1])),
    }));
    assert.deepEqual(
      shown,
      Object.values(PLANS).map(({ name, monthlyFee, setupFee, description, features }) => ({ name, monthlyFee, setupFee, description, features })),
    );
  });

  it('counts the library and the quality bench as they are', () => {
    const policies = LIBRARY.filter((a) => a.category === 'POLICY').length;
    const articles = LIBRARY.length - policies;
    assert.ok(readme.includes(`${articles} patient articles with their sources, plus ${policies} policy templates`), `${articles} articles, ${policies} policies`);
    assert.ok(read('docs/features.md').includes(`${articles} patient-information articles plus ${policies} clinic-policy templates`));
    assert.ok(page.includes(`from ${articles} articles whose facts are checked`));
    const checks = QA.length + SCRIPTS.reduce((n, s) => n + s.turns.length, 0);
    assert.ok(readme.includes(`${QA.length} realistic patient questions and ${SCRIPTS.length} conversations`), `${QA.length} questions, ${SCRIPTS.length} conversations`);
    assert.ok(readme.includes(`That makes ${checks} checks`) && readme.includes(`quality report: ${checks} checks`), `${checks} checks`);
    assert.ok(read('docs/competitors.md').includes(`${checks}-case quality bench`));
  });

  it('gives a source for every clinical article', () => {
    assert.deepEqual(LIBRARY.filter((a) => a.category !== 'POLICY' && !a.references?.length).map((a) => a.slug), []);
  });

  it('never calls written test questions real patients, or promises an uptime', () => {
    for (const doc of [readme, page, read('docs/features.md'), read('docs/competitors.md'), read('DEPLOY.md')]) {
      assert.doesNotMatch(doc, /real patient (questions|messages)/i);
      assert.doesNotMatch(doc, /\d{2}(\.\d+)?% uptime|\bSLA\b/);
    }
  });

  it('links only to files that exist', () => {
    for (const file of ['README.md', 'docs/features.md', 'docs/competitors.md', 'DEPLOY.md']) {
      for (const [, target] of read(file).matchAll(/\]\((?!https?:|#|mailto:)([^)#\s]+)/g)) {
        const path = join(dirname(file), target);
        assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), `${file} links to ${target}`);
      }
    }
  });
});
