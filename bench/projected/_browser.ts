import crypto from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { test, type Browser, type Page, type Request } from '@playwright/test';

type Measure = 'url' | 'aria' | 'text' | 'network';
type Settings = {
  variables: Record<string, { kind: 'unique'; prefix: string }>;
  rules: { name: string; pattern: string; measures: string[] }[];
  screenWaitMs?: number;
};
type Observation = {
  url: string;
  aria: string[];
  text: string[];
  network: string[];
};
type Screen = Pick<Observation, 'url' | 'aria' | 'text'>;

export const browserOptions = {
  viewport: { width: 1100, height: 800 },
  locale: 'fr-FR',
  actionTimeout: 5000,
  navigationTimeout: 5000,
  trace: 'off',
  screenshot: 'off',
  video: 'off',
} as const;

const defaultScreenWaitMs = 5000;
const screenPollMs = 100;

function compare(actual: unknown, expected: unknown, label: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(label);
}

function sameScreen(actual: Screen, expected: Screen) {
  return (
    JSON.stringify(actual.url) === JSON.stringify(expected.url) &&
    JSON.stringify(actual.aria) === JSON.stringify(expected.aria) &&
    JSON.stringify(actual.text) === JSON.stringify(expected.text)
  );
}

async function runStep(title: string, body: () => Promise<void>) {
  try {
    test.info();
  } catch {
    return body();
  }
  return test.step(title, body);
}

export async function browserProjection(page: Page, browser: Browser, settings: Settings) {
  const variables = Object.fromEntries(Object.entries(settings.variables).map(([name, spec]) => [name, spec.prefix + '-' + crypto.randomBytes(6).toString('hex')]));
  // Comme au banc : un pas du parcours ne remplace que ${variable}, une action de connexion que {{ secret }}.
  const value = (text: string) => text.replace(/\$\{(\w+)\}/g, (match, name: string) => variables[name] ?? match);
  const secret = (text: string) => text.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_match, name: string) => {
    const resolved = process.env['CTB_SECRET_' + name];
    if (!resolved) throw new Error('Secret requis · ' + name);
    return resolved;
  });
  const masked = (text: string, measure: Measure) => {
    for (const [name, generated] of Object.entries(variables)) text = text.split(generated).join('$' + '{' + name + '}');
    for (const rule of settings.rules) {
      if (rule.measures.includes(measure)) text = text.replace(new RegExp(rule.pattern, 'g'), '⟨' + rule.name + '⟩');
    }
    return text;
  };

  const urls: string[] = [];
  let requests = new Map<Request, { status?: number; done: boolean }>();
  let errors = 0;
  let activity = 0;
  page.on('request', (request) => {
    requests.set(request, { done: false });
    activity = Date.now();
  });
  page.on('response', (response) => {
    const entry = requests.get(response.request());
    if (entry) entry.status = response.status();
  });
  const done = (request: Request) => {
    const entry = requests.get(request);
    if (entry) entry.done = true;
    activity = Date.now();
  };
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  page.on('pageerror', () => errors++);
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) errors++;
  });
  // Comme l'interception de requêtes du banc, la route désactive le cache HTTP.
  await page.route('**/*', (route) => route.continue());

  const screenWaitMs = settings.screenWaitMs ?? defaultScreenWaitMs;

  async function settle() {
    const deadline = Date.now() + 5000;
    await page.waitForLoadState('load', { timeout: 5000 }).catch(() => {});
    const endOfAction = Date.now();
    while (Date.now() - Math.max(activity, endOfAction) < 60 || [...requests.values()].some((entry) => !entry.done)) {
      if (Date.now() >= deadline) throw new Error('Réseau encore actif.');
      await sleep(15);
    }
  }

  async function measureScreen() {
    const body = page.locator('body');
    const aria = (await body.ariaSnapshot({ timeout: 3000 })).split('\n').filter((line) => line.trim());
    const text = (await body.innerText({ timeout: 3000 })).split('\n').map((line) => line.trim()).filter(Boolean);
    const url = page.url();
    return {
      rawUrl: url,
      url: masked(url, 'url'),
      aria: aria.map((line) => masked(line, 'aria')),
      text: text.map((line) => masked(line, 'text')),
    };
  }

  // Comme `awaitScreen` au banc : attend jusqu'à `screenWaitMs` qu'un rendu différé atteigne l'écran attendu.
  async function awaitScreen(expected: Screen) {
    const deadline = Date.now() + screenWaitMs;
    for (;;) {
      try {
        const screen = await measureScreen();
        if (sameScreen(screen, expected) || Date.now() >= deadline) return screen;
      } catch (error) {
        if (Date.now() >= deadline) throw error;
      }
      await sleep(Math.min(screenPollMs, Math.max(0, deadline - Date.now())));
      await settle();
    }
  }

  async function login(perform: (page: Page) => Promise<void>) {
    await runStep('Connexion du compte', async () => {
      const context = await browser.newContext({ viewport: browserOptions.viewport, locale: browserOptions.locale });
      try {
        const signIn = await context.newPage();
        signIn.setDefaultTimeout(browserOptions.actionTimeout);
        signIn.setDefaultNavigationTimeout(browserOptions.navigationTimeout);
        await perform(signIn);
        const cookies = await context.cookies();
        if (!cookies.length) throw new Error('Connexion refusée');
        await page.context().addCookies(cookies);
      } catch (error) {
        throw new Error('Connexion du compte · ' + (error instanceof Error && error.message.startsWith('Secret requis · ') ? error.message : 'connexion en échec.'));
      } finally {
        await context.close();
      }
    });
  }

  async function step(ordinal: number, perform: () => Promise<unknown>, expected: Observation) {
    await runStep('Pas ' + ordinal, async () => {
      requests = new Map();
      errors = 0;
      activity = Date.now();
      try {
        await perform();
        await page.waitForLoadState('load', { timeout: 5000 });
      } catch {
        throw new Error('Pas ' + ordinal + ' · Geste en échec.');
      }
      try {
        await settle();
        const screen = await awaitScreen(expected);
        const network = [...requests].map(([request, entry]) => {
          if (entry.status === undefined) throw new Error('Requête sans réponse.');
          const target = new URL(request.url());
          return request.method() + ' ' + masked(target.pathname + target.search, 'network') + ' → ' + entry.status;
        });
        compare(screen.url, expected.url, 'Adresse différente.');
        compare(screen.aria, expected.aria, 'Arbre d’accessibilité différent.');
        compare(screen.text, expected.text, 'Texte affiché différent.');
        compare(network.sort(), expected.network, 'Requêtes différentes.');
        compare(errors, 0, 'Erreur de navigateur.');
        urls.push(screen.rawUrl);
      } catch (error) {
        // Aucun contenu de la page ni argument d'action dans un rapport d'échec.
        const messages = new Set(['Réseau encore actif.', 'Requête sans réponse.', 'Adresse différente.', 'Arbre d’accessibilité différent.', 'Texte affiché différent.', 'Requêtes différentes.', 'Erreur de navigateur.']);
        throw new Error('Pas ' + ordinal + ' · ' + (error instanceof Error && messages.has(error.message) ? error.message : 'Observation en échec.'));
      }
    });
  }
  return { value, secret, login, step, visited: (ordinal: number) => urls[ordinal - 1] };
}
