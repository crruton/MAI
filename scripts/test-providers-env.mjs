/**
 * Провайдеры из .env при каждом старте (ADR 0146).
 *
 * Раньше `bootstrapProviders` при непустом `settings.providers` полностью
 * игнорировал .env: `AGENTROUTER_*` работал только до первого сохранения
 * настроек, и второй шлюз через .env подключить было нельзя. Теперь
 * сохранённые провайдеры главнее, а недостающие добавляются из окружения.
 */
import { bootstrapProviders } from '../electron/lib/config.js';
import { check, pass, fail } from './lib/check.mjs';

const agentrouterEnv = {
  AGENTROUTER_BASE_URL: 'https://agentrouter.org/v1',
  AGENTROUTER_API_KEY: 'sk-from-env',
};

// 1. Пустые настройки: MAI плюс AgentRouter из .env.
{
  const providers = bootstrapProviders({}, agentrouterEnv);
  check('пустые настройки: MAI добавлен', Boolean(providers.mai), JSON.stringify(Object.keys(providers)));
  check(
    'пустые настройки: AgentRouter добавлен',
    providers.agentrouter?.baseURL === 'https://agentrouter.org/v1',
    providers.agentrouter?.baseURL,
  );
  check('пустые настройки: ключ AgentRouter из .env', providers.agentrouter?.apiKey === 'sk-from-env');
  check(
    'AgentRouter: User-Agent Claude Code',
    providers.agentrouter?.userAgent === 'claude-cli/1.0.0 (external, cli)',
    providers.agentrouter?.userAgent,
  );
  check(
    'AgentRouter: запасной каталог из STATIC_MODELS',
    (providers.agentrouter?.models || []).some((m) => m.id === 'gpt-6.2-astra'),
    JSON.stringify(providers.agentrouter?.models),
  );
}

// 2. Без AGENTROUTER_* в .env второго провайдера нет.
{
  const providers = bootstrapProviders({}, {});
  check('без AGENTROUTER_* нет AgentRouter', !providers.agentrouter, JSON.stringify(Object.keys(providers)));
}

// 3. Сохранённый MAI не перетирается .env, а AgentRouter добавляется.
{
  const saved = {
    providers: {
      mai: { name: 'MAI', baseURL: 'https://saved.example/v1', apiKey: 'enc:v1:saved-key' },
    },
  };
  const providers = bootstrapProviders(saved, {
    LLM_BASE_URL: 'https://env.example/v1',
    LLM_API_KEY: 'sk-mai-env',
    ...agentrouterEnv,
  });
  check('сохранённый MAI остался', providers.mai?.baseURL === 'https://saved.example/v1');
  check('сохранённый ключ MAI остался', providers.mai?.apiKey === 'enc:v1:saved-key');
  check('AgentRouter добавлен к сохранённым', Boolean(providers.agentrouter));
}

// 4. Сохранённый AgentRouter главнее .env (ключ пользователя не затирается).
{
  const saved = {
    providers: {
      agentrouter: {
        name: 'AgentRouter',
        baseURL: 'https://agentrouter.org/v1',
        apiKey: 'enc:v1:user-key',
      },
    },
  };
  const providers = bootstrapProviders(saved, agentrouterEnv);
  check('сохранённый AgentRouter не перетёрт .env', providers.agentrouter?.apiKey === 'enc:v1:user-key', providers.agentrouter?.apiKey);
  check('сохранённый AgentRouter остался единственным', Object.keys(providers).filter((id) => id === 'agentrouter').length === 1);
}

// 5. Старый формат настроек (baseURL/apiKey в корне) не ломает MAI.
{
  const providers = bootstrapProviders({ baseURL: 'https://legacy.example/v1', apiKey: 'legacy-key' }, {});
  check('старый формат: MAI из корня настроек', providers.mai?.baseURL === 'https://legacy.example/v1');
  check('старый формат: ключ сохранён', providers.mai?.apiKey === 'legacy-key');
}

// 6. Z.AI из ZAI_*: адрес по умолчанию — coding-эндпоинт, каталог из STATIC_MODELS.
{
  const providers = bootstrapProviders({}, { ZAI_API_KEY: 'zai-from-env' });
  check('ZAI_API_KEY без адреса: провайдер добавлен', Boolean(providers.zai), JSON.stringify(Object.keys(providers)));
  check(
    'Z.AI: coding-эндпоинт по умолчанию',
    providers.zai?.baseURL === 'https://api.z.ai/api/coding/paas/v4',
    providers.zai?.baseURL,
  );
  check('Z.AI: ключ из .env', providers.zai?.apiKey === 'zai-from-env');
  check(
    'Z.AI: запасной каталог из STATIC_MODELS',
    (providers.zai?.models || []).some((m) => m.id === 'glm-5.4'),
    JSON.stringify(providers.zai?.models),
  );
}

// 7. Сохранённый Z.AI главнее .env; без ZAI_* провайдера нет.
{
  const saved = {
    providers: {
      zai: { name: 'Z.AI GLM Coding Plan', baseURL: 'https://api.z.ai/api/coding/paas/v4', apiKey: 'enc:v1:user-key' },
    },
  };
  const providers = bootstrapProviders(saved, { ZAI_API_KEY: 'zai-from-env' });
  check('сохранённый Z.AI не перетёрт .env', providers.zai?.apiKey === 'enc:v1:user-key', providers.zai?.apiKey);
  const without = bootstrapProviders({}, {});
  check('без ZAI_* нет Z.AI', !without.zai, JSON.stringify(Object.keys(without)));
}

{
  const root = 'https://gateway.example.org';
  const env = { LITELLM_BASE_URL: root, LITELLM_API_KEY: 'test' };
  const { litellm } = bootstrapProviders({}, env);
  check('LiteLLM: адрес и ключ', litellm?.baseURL === `${root}/v1` && litellm.apiKey === 'test');
  check('LiteLLM: без ключа не добавляется', !bootstrapProviders({}, { LITELLM_BASE_URL: root }).litellm);
  env.LITELLM_BASE_URL = `${root}/v1/`;
  check('LiteLLM: один /v1', bootstrapProviders({}, env).litellm?.baseURL === `${root}/v1`);
  const saved = { providers: { litellm: { ...litellm, name: 'Local' } } };
  check('LiteLLM: приоритет настроек', bootstrapProviders(saved, env).litellm?.name === 'Local');
}

console.log(`\nИтог: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
