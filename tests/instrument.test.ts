import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { resolveSentrySettings } from '../src/instrument.ts';

describe('instrument (GlitchTip)', () => {
  it('désactive par défaut hors production', () => {
    const res = resolveSentrySettings({ NODE_ENV: 'development' });
    assert.equal(res.environment, 'development');
    assert.equal(res.enabled, false);
  });

  it('active en production', () => {
    const res = resolveSentrySettings({ NODE_ENV: 'production' });
    assert.equal(res.environment, 'production');
    assert.equal(res.enabled, true);
  });

  it("active quelle que soit la valeur si SENTRY_ENVIRONMENT est défini", () => {
    const res = resolveSentrySettings({ NODE_ENV: 'development', SENTRY_ENVIRONMENT: 'test-integration' });
    assert.equal(res.environment, 'test-integration');
    assert.equal(res.enabled, true);
  });
});
