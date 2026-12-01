// Mode dégradé : la lumière s'allume en local quand l'API ne répond plus.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadConfig } from '../src/config.ts';
import { FallbackLight } from '../src/fallback.ts';

const clock = () => {
  let t = 0;
  return { now: () => t, advance: (ms: number) => (t += ms) };
};

test("rien tant que l'API répond ou que le délai n'est pas dépassé", () => {
  const c = clock();
  const f = new FallbackLight(60_000, c.now);
  c.advance(30_000);
  assert.equal(f.failed(), null);
  assert.equal(f.ok(), null);
  c.advance(59_000);
  assert.equal(f.failed(), null);
  assert.equal(f.isActive, false);
});

test('bascule une seule fois après le délai, puis revient avec l’API', () => {
  const c = clock();
  const f = new FallbackLight(60_000, c.now);
  c.advance(60_000);
  assert.equal(f.failed(), 'activate');
  assert.equal(f.isActive, true);
  c.advance(30_000);
  assert.equal(f.failed(), null, 'pas de deuxième commande pendant la même coupure');
  assert.equal(f.ok(), 'restore');
  assert.equal(f.isActive, false);
  assert.equal(f.ok(), null);
});

test('un Pi qui démarre sans réseau bascule aussi', () => {
  const c = clock();
  const f = new FallbackLight(60_000, c.now);
  c.advance(61_000);
  assert.equal(f.failed(), 'activate');
});

test('configuration : lumière de secours optionnelle, délai par défaut 60 s', () => {
  const base = { API_URL: 'https://api', TERMINAL_ID: 'pi', TERMINAL_KEY: 'k' };
  assert.equal(loadConfig(base).fallbackLight, undefined);
  assert.equal(loadConfig(base).fallbackAfterMs, 60_000);
  const set = loadConfig({ ...base, FALLBACK_LIGHT: ' 0xA4C1 ', FALLBACK_AFTER_MS: '90000' });
  assert.equal(set.fallbackLight, '0xA4C1');
  assert.equal(set.fallbackAfterMs, 90_000);
});
