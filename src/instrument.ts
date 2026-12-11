// Initialisation de GlitchTip / Sentry (doit être importé en premier dans index.ts).

import * as Sentry from '@sentry/node';

const DEFAULT_DSN = 'https://965d68e3bfe84c4bbbdc9ce0fa96201a@monitor.theo-manya.fr/21';
const ALLOWED_HEADERS = new Set(['host', 'x-forwarded-host', 'user-agent']);

export interface SentrySettings {
  dsn: string;
  environment: string;
  enabled: boolean;
}

/** Détermine le DSN, l'environnement et l'activation selon les variables d'environnement. */
export function resolveSentrySettings(env: NodeJS.ProcessEnv = process.env): SentrySettings {
  const explicitEnv = env.SENTRY_ENVIRONMENT?.trim() ?? '';
  const isProd = env.NODE_ENV === 'production';
  return {
    dsn: env.SENTRY_DSN?.trim() || DEFAULT_DSN,
    environment: explicitEnv || (isProd ? 'production' : 'development'),
    enabled: Boolean(explicitEnv) || isProd,
  };
}

function sanitizeEvent<T extends Sentry.Event>(event: T): T {
  delete event.user;

  if (event.request) {
    delete event.request.cookies;
    delete event.request.data;
    delete event.request.query_string;
    delete event.request.env;

    if (event.request.headers) {
      const filtered: Record<string, string> = {};
      for (const [key, value] of Object.entries(event.request.headers)) {
        if (ALLOWED_HEADERS.has(key.toLowerCase())) filtered[key] = value;
      }
      event.request.headers = filtered;
    }
  }

  return event;
}

export function initSentry(): void {
  const { dsn, environment, enabled } = resolveSentrySettings();

  Sentry.init({
    dsn,
    environment,
    enabled,
    integrations: [Sentry.consoleLoggingIntegration({ levels: ['warn', 'error'] })],
    traceLifecycle: 'static',
    tracesSampleRate: 0.1,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: {
        request: { allow: ['host', 'x-forwarded-host', 'user-agent'] },
        response: false,
      },
      httpBodies: [],
      urlQueryParams: false,
      stackFrameVariables: false,
      databaseQueryData: false,
      queues: false,
    },
    beforeSend: (event) => sanitizeEvent(event),
    beforeSendTransaction: (event) => sanitizeEvent(event),
  });
}

// Évite d'initialiser Sentry lors d'imports unitaires sous node --test.
if (!process.env.NODE_TEST_CONTEXT) {
  initSentry();
}
